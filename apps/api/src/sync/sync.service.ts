import { BadRequestException, ConflictException, NotFoundException, ForbiddenException, HttpException, Inject, Injectable } from '@nestjs/common';
import {
  SYNC_ENTITIES,
  SyncEntity,
  SyncOp,
  SyncOpSchema,
  SyncPullQuery,
  SyncPushInput,
  SyncStatus,
} from '@agroos/shared';
import type { Permission } from '@agroos/shared';
import type { PoolClient } from 'pg';
import { ACTIVITY_SELECT, ActivitiesService, toActivity } from '../activities/activities.service';
import { ProductsService, toProduct } from '../activities/products.service';
import { Actor, TenantContext } from '../auth/types';
import { APP_CONFIG, AppConfig } from '../config/config';
import { SEASON_SELECT, toSeason } from '../crops/crops.service';
import { DbService } from '../db/db.service';
import { PARCEL_SELECT, toParcel } from '../gis/parcels.service';
import { STOCK_SELECT, toBalance } from '../inventory/inventory.service';
import { TASK_SELECT, TasksService, toTask } from '../tasks/tasks.service';
import { PLANT_SELECT, PlantsService, toPlant } from '../plants/plants.service';

export interface SyncResult {
  opId: string;
  type: string;
  status: SyncStatus;
  /** The record as it now is on the server (applied or duplicate). */
  record?: unknown;
  /** On conflict: the server's current version, for the person to compare and decide. */
  serverRecord?: unknown;
  code?: string;
  message?: string;
}

const PERMISSION_FOR: Record<SyncOp['type'], Permission> = {
  'activity.create': 'activity:write',
  'activity.correct': 'activity:write',
  'activity.void': 'activity:write',
  'plant.create': 'plant:write',
  'plant.update': 'plant:write',
  'task.create': 'activity:write',
  'task.complete': 'activity:write',
  'task.cancel': 'activity:write',
};

const PULL: Record<
  SyncEntity,
  { permission: Permission; select: string; table: string; map: (r: Record<string, any>, extra: any) => unknown }
> = {
  parcels: { permission: 'parcel:read', // Geometry is delivered with parcels so the phone can draw and work offline.
    select: PARCEL_SELECT.replace('AS max_lat\n  FROM parcels p', 'AS max_lat, ST_AsGeoJSON(v.geom) AS geometry\n  FROM parcels p'), table: 'parcels', map: (r) => ({ ...toParcel(r), geometry: r.geometry ? JSON.parse(r.geometry) : null }) },
  plants: { permission: 'plant:read', select: PLANT_SELECT, table: 'plants', map: (r) => toPlant(r) },
  activities: { permission: 'activity:read', select: ACTIVITY_SELECT, table: 'activities', map: (r, lines) => toActivity(r, lines.get(r.id) ?? []) },
  products: { permission: 'activity:read', select: 'SELECT * FROM products', table: 'products', map: (r) => toProduct(r) },
  'crop-seasons': { permission: 'crop:read', select: SEASON_SELECT, table: 'crop_seasons', map: (r) => toSeason(r) },
  stock: { permission: 'activity:read', select: STOCK_SELECT, table: 'stock_balances', map: (r) => toBalance(r) },
  tasks: { permission: 'activity:read', select: TASK_SELECT, table: 'tasks', map: (r) => toTask(r) },
};

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

const sameNumber = (a: unknown, b: unknown) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-7;

/**
 * Offline sync. Push applies the phone's queued operations one by one and answers each:
 * applied, duplicate (already done, nothing repeated), conflict (someone changed it first; nothing
 * is overwritten) or rejected. Pull hands out what changed since the phone's cursor.
 */
@Injectable()
export class SyncService {
  constructor(
    private readonly db: DbService,
    private readonly activities: ActivitiesService,
    private readonly plants: PlantsService,
    private readonly tasks: TasksService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async push(actor: Actor, tenant: TenantContext, input: SyncPushInput): Promise<{ results: SyncResult[] }> {
    const results: SyncResult[] = [];
    for (const raw of input.ops) {
      const rawId = typeof raw.opId === 'string' ? raw.opId : '';
      const rawType = typeof raw.type === 'string' ? raw.type : 'unknown';
      const parsed = SyncOpSchema.safeParse(raw);
      if (!parsed.success) {
        results.push({
          opId: rawId,
          type: rawType,
          status: 'rejected',
          code: 'invalid_operation',
          message: parsed.error.issues.map((i) => `${i.path.join('.') || 'op'}: ${i.message}`).join('; ').slice(0, 500),
        });
        continue;
      }
      const op = parsed.data;
      try {
        if (!tenant.permissions.has(PERMISSION_FOR[op.type])) throw new ForbiddenException({ message: 'Missing permission', code: 'forbidden' });
        results.push(await this.apply(actor, tenant, op));
      } catch (e) {
        if (e instanceof HttpException && e.getStatus() < 500) {
          const body = e.getResponse() as Record<string, any>;
          results.push({
            opId: op.opId,
            type: op.type,
            status: 'rejected',
            code: body?.code ?? 'rejected',
            message: typeof body?.message === 'string' ? body.message : e.message,
          });
        } else {
          // Unexpected failure: fail the whole request so the phone retries; nothing is half-recorded
          // and a retry cannot duplicate anything.
          throw e;
        }
      }
    }
    return { results };
  }

  private async apply(actor: Actor, tenant: TenantContext, op: SyncOp): Promise<SyncResult> {
    const base = { opId: op.opId, type: op.type };
    switch (op.type) {
      case 'activity.create':
      case 'activity.correct': {
        const existing = await this.activityRecord(actor.userId, tenant, op.opId);
        if (existing) return { ...base, status: 'duplicate', record: existing };
        try {
          const record =
            op.type === 'activity.create'
              ? await this.activities.create(actor, tenant, op.parcelId, op.data, op.opId)
              : await this.activities.correct(actor, tenant, op.targetId, op.data, op.opId);
          return { ...base, status: 'applied', record };
        } catch (e) {
          return this.activityFailure(e, actor, tenant, base, op.opId, op.type === 'activity.correct' ? op.targetId : null);
        }
      }
      case 'activity.void': {
        const target = await this.activityRow(actor.userId, tenant, op.targetId);
        if (!target) return { ...base, status: 'rejected', code: 'activity_not_found', message: 'Activity not found' };
        if (target.status === 'voided') return { ...base, status: 'duplicate', record: await this.activityRecord(actor.userId, tenant, op.targetId) };
        try {
          return { ...base, status: 'applied', record: await this.activities.void(actor, tenant, op.targetId, op.reason) };
        } catch (e) {
          return this.activityFailure(e, actor, tenant, base, null, op.targetId);
        }
      }
      case 'plant.create': {
        const existing = await this.plantRecord(actor.userId, tenant, op.opId);
        if (existing) return { ...base, status: 'duplicate', record: existing };
        try {
          return { ...base, status: 'applied', record: await this.plants.create(actor, tenant, op.parcelId, op.data, op.opId) };
        } catch (e) {
          if (this.isUniqueViolation(e)) {
            // The id may belong to another organization: never reveal that, never treat it as ours.
            const mine = await this.plantRecord(actor.userId, tenant, op.opId);
            if (mine) return { ...base, status: 'duplicate', record: mine };
            return { ...base, status: 'rejected', code: 'id_unavailable', message: 'This id cannot be used' };
          }
          throw e;
        }
      }
      case 'plant.update': {
        const current = await this.plantRecord(actor.userId, tenant, op.targetId);
        if (!current) return { ...base, status: 'rejected', code: 'plant_not_found', message: 'Plant not found' };
        if (current.status !== 'active') return { ...base, status: 'conflict', code: 'plant_removed', serverRecord: current };
        if (new Date(current.updatedAt as any).getTime() !== new Date(op.baseUpdatedAt).getTime()) {
          // Changed since the phone last looked. If it already has what the phone wants, nothing to do.
          if (this.alreadyHas(current, op.data)) return { ...base, status: 'duplicate', record: current };
          return { ...base, status: 'conflict', code: 'changed_on_server', serverRecord: current };
        }
        return { ...base, status: 'applied', record: await this.plants.update(actor, tenant, op.targetId, op.data) };
      }
      case 'task.create': {
        const existing = await this.taskRecord(actor.userId, tenant, op.opId);
        if (existing) return { ...base, status: 'duplicate', record: existing };
        try {
          return { ...base, status: 'applied', record: await this.tasks.create(actor, tenant, op.data, op.opId) };
        } catch (e) {
          if (this.isUniqueViolation(e) || (e instanceof ConflictException && (e.getResponse() as any)?.code === 'task_exists')) {
            const mine = await this.taskRecord(actor.userId, tenant, op.opId);
            if (mine) return { ...base, status: 'duplicate', record: mine };
            return { ...base, status: 'rejected', code: 'id_unavailable', message: 'This id cannot be used' };
          }
          throw e;
        }
      }
      case 'task.complete':
      case 'task.cancel': {
        const current = await this.taskRecord(actor.userId, tenant, op.targetId);
        if (!current) return { ...base, status: 'rejected', code: 'task_not_found', message: 'Task not found' };
        const wanted = op.type === 'task.complete' ? 'done' : 'cancelled';
        // Already closed: the same way means nothing to repeat; the other way is a decision for the person.
        if (current.status !== 'open') return current.status === wanted ? { ...base, status: 'duplicate', record: current } : { ...base, status: 'conflict', code: 'task_closed', serverRecord: current };
        if (op.type === 'task.cancel') return { ...base, status: 'applied', record: await this.tasks.cancel(actor, tenant, op.targetId, op.data) };
        // The link to the recorded activity is only a note: if that activity did not arrive, complete without it.
        const linked = op.data.activityId && (await this.activityRow(actor.userId, tenant, op.data.activityId)) ? op.data.activityId : undefined;
        const done = await this.tasks.complete(actor, tenant, op.targetId, { ...op.data, activityId: linked });
        return { ...base, status: 'applied', record: done.task };
      }
    }
  }

  /** Does the plant already show every value in the change? (A repeated upload of the same edit.) */
  private alreadyHas(plant: Record<string, any>, data: Record<string, any>): boolean {
    return Object.entries(data).every(([k, v]) => {
      switch (k) {
        case 'lon':
        case 'lat':
          return sameNumber(plant[k], v);
        case 'source':
          return plant.locationSource === v;
        case 'accuracyM':
          return plant.locationAccuracyM === v;
        case 'cropSeasonId':
          return (plant.cropSeasonId ?? null) === v;
        case 'varietyId':
          return (plant.variety?.id ?? null) === v;
        default:
          return (plant[k] ?? null) === v;
      }
    });
  }

  /** A clash on the record's own id (not, say, a tree code). */
  private isUniqueViolation(e: unknown): boolean {
    const constraint = (e as { constraint?: string })?.constraint ?? (e instanceof ConflictException ? (e.getResponse() as any)?.constraint : undefined);
    const isUnique = (e as { code?: string })?.code === '23505' || e instanceof ConflictException;
    return isUnique && typeof constraint === 'string' && constraint.endsWith('_pkey');
  }

  private async activityFailure(e: unknown, actor: Actor, tenant: TenantContext, base: { opId: string; type: string }, newId: string | null, targetId: string | null): Promise<SyncResult> {
    if (this.isUniqueViolation(e) && newId) {
      const mine = await this.activityRecord(actor.userId, tenant, newId);
      if (mine) return { ...base, status: 'duplicate', record: mine };
      return { ...base, status: 'rejected', code: 'id_unavailable', message: 'This id cannot be used' };
    }
    if (e instanceof ConflictException) {
      const body = e.getResponse() as Record<string, any>;
      if (body.code === 'activity_superseded' || body.code === 'activity_voided') {
        let serverRecord: unknown = null;
        if (body.currentId) serverRecord = await this.activityRecord(actor.userId, tenant, body.currentId);
        else if (targetId) serverRecord = await this.activityRecord(actor.userId, tenant, targetId);
        return { ...base, status: 'conflict', code: body.code, serverRecord };
      }
    }
    throw e;
  }

  private activityRow(userId: string, tenant: TenantContext, id: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => (await c.query('SELECT id, status FROM activities WHERE id = $1', [id])).rows[0]);
  }

  private activityRecord(userId: string, tenant: TenantContext, id: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const r = (await c.query(`${ACTIVITY_SELECT} WHERE a.id = $1`, [id])).rows[0];
      if (!r) return null;
      return toActivity(r, (await this.activities.linesFor(c, [id])).get(id) ?? []);
    });
  }

  private taskRecord(userId: string, tenant: TenantContext, id: string): Promise<Record<string, any> | null> {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const r = (await c.query(`${TASK_SELECT} WHERE t.id = $1`, [id])).rows[0];
      return r ? toTask(r) : null;
    });
  }

  private plantRecord(userId: string, tenant: TenantContext, id: string): Promise<Record<string, any> | null> {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const r = (await c.query(`${PLANT_SELECT} WHERE pl.id = $1`, [id])).rows[0];
      return r ? toPlant(r) : null;
    });
  }

  /**
   * One page of records changed since the cursor, oldest first. The cursor is opaque: keep the
   * `nextCursor` of the last page and send it next time. Records from the last moments are held back
   * briefly (SYNC_SAFETY_LAG_MS) so a slow transaction can never be skipped.
   */
  async pull(userId: string, tenant: TenantContext, entity: string, q: SyncPullQuery) {
    if (!(SYNC_ENTITIES as readonly string[]).includes(entity)) throw new NotFoundException({ message: 'Unknown entity', code: 'unknown_entity' });
    const spec = PULL[entity as SyncEntity];
    if (!tenant.permissions.has(spec.permission)) throw new ForbiddenException({ message: 'Missing permission', code: 'forbidden', missing: [spec.permission] });

    let afterTs = '-infinity';
    let afterId = ZERO_UUID;
    if (q.cursor) {
      const [ts, id] = Buffer.from(q.cursor, 'base64url').toString('utf8').split('|');
      if (!ts || !id || !/^[0-9a-f-]{36}$/i.test(id) || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?[+-]\d\d(:?\d\d)?$/.test(ts)) {
        throw new BadRequestException({ message: 'Invalid cursor', code: 'invalid_cursor' });
      }
      afterTs = ts;
      afterId = id;
    }

    return this.db.tx({ userId, orgId: tenant.orgId }, async (c: PoolClient) => {
      const alias = { parcels: 'p', plants: 'pl', activities: 'a', products: 'products', 'crop-seasons': 's', tasks: 't', stock: 's' }[entity as SyncEntity];
      const { rows } = await c.query(
        `SELECT q.*, q.updated_at::text AS _ts FROM (${spec.select} WHERE ${alias}.org_id = $1) q
         WHERE (q.updated_at, q.id) > ($2::timestamptz, $3::uuid)
           AND q.updated_at <= now() - ($4::int * interval '1 millisecond')
         ORDER BY q.updated_at, q.id LIMIT $5`,
        [tenant.orgId, afterTs, afterId, this.config.SYNC_SAFETY_LAG_MS, q.limit],
      );
      const extra = entity === 'activities' ? await this.activities.linesFor(c, rows.map((r) => r.id)) : undefined;
      const last = rows[rows.length - 1];
      return {
        entity,
        items: rows.map((r) => spec.map(r, extra)),
        nextCursor: last ? Buffer.from(`${last._ts}|${last.id}`).toString('base64url') : null,
        hasMore: rows.length === q.limit,
        serverTime: new Date().toISOString(),
      };
    });
  }
}
