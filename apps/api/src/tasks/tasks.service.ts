import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  CancelTaskInput,
  CompleteTaskInput,
  CreateTaskInput,
  nextDueDate,
  Recurrence,
  TaskQuery,
  UpdateTaskInput,
} from '@agroos/shared';
import type { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { mapPgError } from '../common/pg-errors';
import { DbService } from '../db/db.service';

/** Dates leave the database as plain text (YYYY-MM-DD), never as a JavaScript Date that shifts with time zones. */
export const TASK_SELECT = `
  SELECT t.*, t.due_date::text AS due_date_s, t.completed_on::text AS completed_on_s,
         p.name AS parcel_name, coalesce(nullif(u.full_name, ''), u.email) AS assignee_name
  FROM tasks t
  LEFT JOIN parcels p ON p.id = t.parcel_id
  LEFT JOIN users u ON u.id = t.assigned_to`;

export function toTask(r: Record<string, any>) {
  return {
    id: r.id,
    seriesId: r.series_id,
    title: r.title,
    parcelId: r.parcel_id,
    parcelName: r.parcel_name ?? null,
    activityType: r.activity_type,
    dueDate: r.due_date_s,
    notes: r.notes,
    assignedTo: r.assigned_to,
    assigneeName: r.assignee_name ?? null,
    remindDaysBefore: r.remind_days_before,
    recurrence: (r.recurrence ?? null) as Recurrence | null,
    status: r.status,
    completedOn: r.completed_on_s,
    completedAt: r.completed_at,
    completedActivityId: r.completed_activity_id,
    nextTaskId: r.next_task_id,
    cancelledReason: r.cancelled_reason,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class TasksService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private async row(c: PoolClient, orgId: string, id: string) {
    return (await c.query(`${TASK_SELECT} WHERE t.id = $1 AND t.org_id = $2`, [id, orgId])).rows[0];
  }

  private async mustGet(c: PoolClient, orgId: string, id: string) {
    const r = await this.row(c, orgId, id);
    if (!r) throw new NotFoundException({ message: 'Task not found', code: 'task_not_found' });
    return r;
  }

  async list(userId: string, tenant: TenantContext, q: TaskQuery) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const where = ['t.org_id = $1'];
      const params: unknown[] = [tenant.orgId];
      const add = (sql: string, v: unknown) => {
        params.push(v);
        where.push(sql.replace('?', `$${params.length}`));
      };
      if (q.status) add('t.status = ?', q.status);
      if (q.parcelId) add('t.parcel_id = ?', q.parcelId);
      if (q.assignedTo) add('t.assigned_to = ?', q.assignedTo === 'me' ? userId : q.assignedTo);
      if (q.from) add('t.due_date >= ?::date', q.from);
      if (q.to) add('t.due_date <= ?::date', q.to);
      const total = Number((await c.query(`SELECT count(*) AS n FROM tasks t WHERE ${where.join(' AND ')}`, params)).rows[0].n);
      params.push(q.limit, q.offset);
      const { rows } = await c.query(
        `${TASK_SELECT} WHERE ${where.join(' AND ')}
         ORDER BY (t.status = 'open') DESC, t.due_date ASC, t.created_at ASC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      return { items: rows.map(toTask), total };
    });
  }

  get(userId: string, tenant: TenantContext, id: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => toTask(await this.mustGet(c, tenant.orgId, id)));
  }

  /** `clientId`: id chosen by the phone, so a repeated send cannot create a second task. */
  create(actor: Actor, tenant: TenantContext, input: CreateTaskInput, clientId?: string) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const id = clientId ?? randomUUID();
      await this.insert(c, actor, tenant.orgId, id, id, input);
      const created = toTask(await this.row(c, tenant.orgId, id));
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'task', entityId: id, action: 'created', after: created });
      return created;
    });
  }

  /** Creates a task inside the caller's transaction (used by advice, which links the task to itself). */
  async createWithin(c: PoolClient, actor: Actor, orgId: string, input: CreateTaskInput) {
    const id = randomUUID();
    await this.insert(c, actor, orgId, id, id, input);
    const created = toTask(await this.row(c, orgId, id));
    await this.audit.record(c, actor, { orgId, entityType: 'task', entityId: id, action: 'created', after: created });
    return created;
  }

  private async insert(c: PoolClient, actor: Actor, orgId: string, id: string, seriesId: string, t: CreateTaskInput) {
    await c
      .query(
        `INSERT INTO tasks (id, org_id, parcel_id, title, activity_type, due_date, notes, assigned_to, remind_days_before, recurrence, series_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11, $12)`,
        [id, orgId, t.parcelId ?? null, t.title, t.activityType ?? null, t.dueDate, t.notes || null, t.assignedTo ?? null, t.remindDaysBefore ?? 1,
         t.recurrence ? JSON.stringify(t.recurrence) : null, seriesId, actor.userId],
      )
      .catch((e) => {
        if (e?.code === '42501') throw new NotFoundException({ message: 'Parcel or person not found', code: 'reference_not_found' });
        return mapPgError(e, 'task_exists');
      });
  }

  update(actor: Actor, tenant: TenantContext, id: string, input: UpdateTaskInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const cur = await this.mustGet(c, tenant.orgId, id);
      if (cur.status !== 'open') throw new ConflictException({ message: 'Only open tasks can be changed', code: 'task_not_open' });
      const sets: string[] = [];
      const params: unknown[] = [];
      const set = (col: string, v: unknown, cast = '') => {
        params.push(v);
        sets.push(`${col} = $${params.length}${cast}`);
      };
      if (input.title !== undefined) set('title', input.title);
      if (input.parcelId !== undefined) set('parcel_id', input.parcelId);
      if (input.activityType !== undefined) set('activity_type', input.activityType);
      if (input.dueDate !== undefined) set('due_date', input.dueDate, '::date');
      if (input.notes !== undefined) set('notes', input.notes || null);
      if (input.assignedTo !== undefined) set('assigned_to', input.assignedTo);
      if (input.remindDaysBefore !== undefined) set('remind_days_before', input.remindDaysBefore);
      if (input.recurrence !== undefined) set('recurrence', input.recurrence ? JSON.stringify(input.recurrence) : null);
      if (sets.length) {
        params.push(id, tenant.orgId);
        await c
          .query(`UPDATE tasks SET ${sets.join(', ')} WHERE id = $${params.length - 1} AND org_id = $${params.length}`, params)
          .catch((e) => {
            if (e?.code === '42501') throw new NotFoundException({ message: 'Parcel or person not found', code: 'reference_not_found' });
            return mapPgError(e, 'task_exists');
          });
      }
      const after = toTask(await this.row(c, tenant.orgId, id));
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'task', entityId: id, action: 'updated', before: toTask(cur), after });
      return after;
    });
  }

  /**
   * Marks the task done. A repeating task also gets its next occurrence (counted from the day the work was
   * really done). The row is locked first, so two phones completing the same task create one next occurrence.
   */
  complete(actor: Actor, tenant: TenantContext, id: string, input: CompleteTaskInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const locked = (await c.query('SELECT id, status FROM tasks WHERE id = $1 AND org_id = $2 FOR UPDATE', [id, tenant.orgId])).rows[0];
      if (!locked) throw new NotFoundException({ message: 'Task not found', code: 'task_not_found' });
      if (locked.status !== 'open') {
        throw new ConflictException({ message: 'The task is already closed', code: 'task_not_open', task: toTask(await this.mustGet(c, tenant.orgId, id)) });
      }
      const cur = toTask(await this.mustGet(c, tenant.orgId, id));
      const doneOn = input.completedOn ?? today();
      let nextId: string | null = null;
      if (cur.recurrence) {
        const due = nextDueDate(cur.dueDate, cur.recurrence, doneOn);
        if (due) {
          nextId = randomUUID();
          await this.insert(c, actor, tenant.orgId, nextId, cur.seriesId, {
            title: cur.title, parcelId: cur.parcelId ?? undefined, activityType: cur.activityType ?? undefined, dueDate: due,
            notes: cur.notes ?? undefined, assignedTo: cur.assignedTo ?? undefined, remindDaysBefore: cur.remindDaysBefore, recurrence: cur.recurrence,
          });
        }
      }
      await c
        .query(
          `UPDATE tasks SET status = 'done', completed_on = $3::date, completed_at = now(), completed_by = $4,
                  completed_activity_id = $5, next_task_id = $6
           WHERE id = $1 AND org_id = $2`,
          [id, tenant.orgId, doneOn, actor.userId, input.activityId ?? null, nextId],
        )
        .catch((e) => {
          if (e?.code === '42501') throw new NotFoundException({ message: 'Activity not found', code: 'reference_not_found' });
          throw e;
        });
      const task = toTask(await this.row(c, tenant.orgId, id));
      const next = nextId ? toTask(await this.row(c, tenant.orgId, nextId)) : null;
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'task', entityId: id, action: 'completed', after: { completedOn: doneOn, nextTaskId: nextId, activityId: input.activityId ?? null } });
      return { task, next };
    });
  }

  cancel(actor: Actor, tenant: TenantContext, id: string, input: CancelTaskInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const locked = (await c.query('SELECT status FROM tasks WHERE id = $1 AND org_id = $2 FOR UPDATE', [id, tenant.orgId])).rows[0];
      if (!locked) throw new NotFoundException({ message: 'Task not found', code: 'task_not_found' });
      if (locked.status !== 'open') {
        throw new ConflictException({ message: 'The task is already closed', code: 'task_not_open', task: toTask(await this.mustGet(c, tenant.orgId, id)) });
      }
      await c.query(`UPDATE tasks SET status = 'cancelled', cancelled_reason = $3 WHERE id = $1 AND org_id = $2`, [id, tenant.orgId, input.reason || null]);
      const task = toTask(await this.row(c, tenant.orgId, id));
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'task', entityId: id, action: 'cancelled', after: { reason: input.reason ?? null } });
      return task;
    });
  }
}
