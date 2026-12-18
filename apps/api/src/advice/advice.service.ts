import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  AdviceMessageInput,
  AdviceQuery,
  AdviceStatusInput,
  AdviceToTaskInput,
  CreateAdviceInput,
  UpdateAdviceInput,
} from '@agroos/shared';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { DbService } from '../db/db.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { TasksService } from '../tasks/tasks.service';

const SELECT = `
  SELECT a.*, a.due_date::text AS due_date_s, p.name AS parcel_name, coalesce(nullif(u.full_name, ''), u.email) AS author_name,
         (SELECT count(*) FROM advice_messages m WHERE m.advice_id = a.id AND m.kind = 'comment') AS comments
  FROM advice a
  JOIN parcels p ON p.id = a.parcel_id
  LEFT JOIN users u ON u.id = a.created_by`;

const PRIORITY_ORDER = `CASE a.priority WHEN 'urgent' THEN 0 WHEN 'important' THEN 1 ELSE 2 END`;

export function toAdvice(r: Record<string, any>) {
  return {
    id: r.id,
    parcelId: r.parcel_id,
    parcelName: r.parcel_name,
    title: r.title,
    body: r.body,
    priority: r.priority,
    status: r.status,
    dueDate: r.due_date_s ?? null,
    taskId: r.task_id,
    authorId: r.created_by,
    authorName: r.author_name,
    comments: Number(r.comments ?? 0),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    closedAt: r.closed_at,
  };
}

/** Agronomist advice for a parcel, with a conversation. Collaboration is a Business-plan feature for writing; reading is always open. */
@Injectable()
export class AdviceService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
    private readonly tasks: TasksService,
  ) {}

  list(userId: string, tenant: TenantContext, q: AdviceQuery) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const where = ['a.org_id = $1'];
      const params: unknown[] = [tenant.orgId];
      if (q.parcelId) {
        params.push(q.parcelId);
        where.push(`a.parcel_id = $${params.length}`);
      }
      if (q.status) {
        params.push(q.status);
        where.push(`a.status = $${params.length}`);
      }
      if (q.active === 'true') where.push(`a.status IN ('open', 'acknowledged')`);
      if (q.active === 'false') where.push(`a.status NOT IN ('open', 'acknowledged')`);
      params.push(q.limit);
      const { rows } = await c.query(
        `${SELECT} WHERE ${where.join(' AND ')}
         ORDER BY (a.status IN ('open', 'acknowledged')) DESC, ${PRIORITY_ORDER}, a.created_at DESC LIMIT $${params.length}`,
        params,
      );
      return { items: rows.map(toAdvice) };
    });
  }

  get(userId: string, tenant: TenantContext, id: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => ({
      ...toAdvice(await this.mustGet(c, tenant.orgId, id)),
      messages: await this.messages(c, tenant.orgId, id),
    }));
  }

  create(actor: Actor, tenant: TenantContext, input: CreateAdviceInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      await this.entitlements.assertFeature(c, tenant.orgId, 'collaboration');
      const parcel = (await c.query(`SELECT 1 FROM parcels WHERE id = $1 AND org_id = $2 AND status = 'active'`, [input.parcelId, tenant.orgId])).rowCount;
      if (!parcel) throw new NotFoundException({ message: 'Parcel not found', code: 'parcel_not_found' });
      const id = randomUUID();
      await c.query(
        `INSERT INTO advice (id, org_id, parcel_id, title, body, priority, due_date, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8)`,
        [id, tenant.orgId, input.parcelId, input.title, input.body, input.priority, input.dueDate ?? null, actor.userId],
      );
      const created = toAdvice(await this.mustGet(c, tenant.orgId, id));
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'advice', entityId: id, action: 'created', after: created });
      return created;
    });
  }

  update(actor: Actor, tenant: TenantContext, id: string, input: UpdateAdviceInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const cur = await this.lock(c, tenant.orgId, id);
      this.assertMayManage(actor, tenant, cur);
      if (!['open', 'acknowledged'].includes(cur.status)) throw new ConflictException({ message: 'Closed advice cannot be changed', code: 'advice_closed' });
      const before = toAdvice(await this.mustGet(c, tenant.orgId, id));
      const sets: string[] = [];
      const params: unknown[] = [id, tenant.orgId];
      const set = (col: string, v: unknown, cast = '') => {
        params.push(v);
        sets.push(`${col} = $${params.length}${cast}`);
      };
      if (input.title !== undefined) set('title', input.title);
      if (input.body !== undefined) set('body', input.body);
      if (input.priority !== undefined) set('priority', input.priority);
      if (input.dueDate !== undefined) set('due_date', input.dueDate, '::date');
      await c.query(`UPDATE advice SET ${sets.join(', ')} WHERE id = $1 AND org_id = $2`, params);
      const after = toAdvice(await this.mustGet(c, tenant.orgId, id));
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'advice', entityId: id, action: 'updated', before, after });
      return after;
    });
  }

  /** The farm acknowledges, completes or declines; the author (or a manager) withdraws. Recorded in the conversation. */
  setStatus(actor: Actor, tenant: TenantContext, id: string, input: AdviceStatusInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const cur = await this.lock(c, tenant.orgId, id);
      if (input.status === 'withdrawn') this.assertMayManage(actor, tenant, cur);
      if (!['open', 'acknowledged'].includes(cur.status) || (input.status === 'acknowledged' && cur.status !== 'open')) {
        throw new ConflictException({ message: 'The advice is already ' + cur.status, code: 'advice_closed', status: cur.status });
      }
      await this.moveTo(c, actor, tenant.orgId, id, input.status, input.note);
      const after = toAdvice(await this.mustGet(c, tenant.orgId, id));
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'advice', entityId: id, action: input.status, before: { status: cur.status }, after: { status: after.status } });
      return { ...after, messages: await this.messages(c, tenant.orgId, id) };
    });
  }

  addMessage(actor: Actor, tenant: TenantContext, id: string, input: AdviceMessageInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const cur = await this.lock(c, tenant.orgId, id);
      if (cur.status === 'withdrawn') throw new ConflictException({ message: 'The advice was withdrawn', code: 'advice_closed' });
      await c.query(`INSERT INTO advice_messages (id, org_id, advice_id, kind, body, created_by) VALUES ($1, $2, $3, 'comment', $4, $5)`, [randomUUID(), tenant.orgId, id, input.body, actor.userId]);
      return { messages: await this.messages(c, tenant.orgId, id) };
    });
  }

  /** Plans the advised work: creates a task for the parcel and links it to the advice. */
  toTask(actor: Actor, tenant: TenantContext, id: string, input: AdviceToTaskInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const cur = await this.lock(c, tenant.orgId, id);
      if (!['open', 'acknowledged'].includes(cur.status)) throw new ConflictException({ message: 'Closed advice cannot become a task', code: 'advice_closed' });
      if (cur.task_id) throw new ConflictException({ message: 'A task was already made from this advice', code: 'advice_has_task', taskId: cur.task_id });
      const dueDate = input.dueDate ?? (cur.due_date_s as string | null);
      if (!dueDate) throw new BadRequestException({ message: 'Choose a due date', code: 'due_date_required' });
      const task = await this.tasks.createWithin(c, actor, tenant.orgId, {
        title: cur.title,
        parcelId: cur.parcel_id,
        dueDate,
        notes: String(cur.body).slice(0, 2000),
        assignedTo: input.assignedTo,
        remindDaysBefore: input.remindDaysBefore,
      });
      await c.query('UPDATE advice SET task_id = $2 WHERE id = $1', [id, task.id]);
      if (cur.status === 'open') await this.moveTo(c, actor, tenant.orgId, id, 'acknowledged');
      await c.query(`INSERT INTO advice_messages (id, org_id, advice_id, kind, body, created_by) VALUES ($1, $2, $3, 'comment', $4, $5)`, [randomUUID(), tenant.orgId, id, `Planned as a task for ${dueDate}`, actor.userId]);
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'advice', entityId: id, action: 'task_created', after: { taskId: task.id, dueDate } });
      return { advice: toAdvice(await this.mustGet(c, tenant.orgId, id)), task };
    });
  }

  // ----- helpers -----

  private async moveTo(c: PoolClient, actor: Actor, orgId: string, id: string, status: string, note?: string) {
    const closes = ['done', 'declined', 'withdrawn'].includes(status);
    await c.query(`UPDATE advice SET status = $2, closed_at = ${closes ? 'now()' : 'NULL'} WHERE id = $1 AND org_id = $3`, [id, status, orgId]);
    await c.query(`INSERT INTO advice_messages (id, org_id, advice_id, kind, status, body, created_by) VALUES ($1, $2, $3, 'status', $4, $5, $6)`, [randomUUID(), orgId, id, status, note || null, actor.userId]);
  }

  private async messages(c: PoolClient, orgId: string, id: string) {
    const { rows } = await c.query(
      `SELECT m.*, coalesce(nullif(u.full_name, ''), u.email) AS author_name
       FROM advice_messages m LEFT JOIN users u ON u.id = m.created_by
       WHERE m.advice_id = $1 AND m.org_id = $2 ORDER BY m.created_at, m.id`,
      [id, orgId],
    );
    return rows.map((m) => ({ id: m.id, kind: m.kind, status: m.status, body: m.body, authorId: m.created_by, authorName: m.author_name, createdAt: m.created_at }));
  }

  private async mustGet(c: PoolClient, orgId: string, id: string) {
    const r = (await c.query(`${SELECT} WHERE a.id = $1 AND a.org_id = $2`, [id, orgId])).rows[0];
    if (!r) throw new NotFoundException({ message: 'Advice not found', code: 'advice_not_found' });
    return r;
  }

  private async lock(c: PoolClient, orgId: string, id: string) {
    const r = (await c.query(`SELECT a.*, a.due_date::text AS due_date_s FROM advice a WHERE a.id = $1 AND a.org_id = $2 FOR UPDATE`, [id, orgId])).rows[0];
    if (!r) throw new NotFoundException({ message: 'Advice not found', code: 'advice_not_found' });
    return r;
  }

  /** Editing and withdrawing belong to the author, or to someone who manages the organization. */
  private assertMayManage(actor: Actor, tenant: TenantContext, cur: Record<string, any>) {
    if (!tenant.permissions.has('advice:write') || (cur.created_by !== actor.userId && !tenant.permissions.has('org:manage'))) {
      throw new ForbiddenException({ message: 'Only the author can change this advice', code: 'advice_not_yours' });
    }
  }
}
