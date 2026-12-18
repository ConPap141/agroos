import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { CreateFarmInput, UpdateFarmInput } from '@agroos/shared';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { mapPgError } from '../common/pg-errors';
import { DbService } from '../db/db.service';
import { EntitlementsService } from '../entitlements/entitlements.service';

function toFarm(r: Record<string, any>) {
  return {
    id: r.id,
    name: r.name,
    region: r.region,
    notes: r.notes,
    status: r.status,
    parcelCount: r.parcel_count !== undefined ? Number(r.parcel_count) : undefined,
    totalAreaM2: r.total_area_m2 !== undefined ? Number(r.total_area_m2) : undefined,
    createdAt: r.created_at,
  };
}

@Injectable()
export class FarmsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
  ) {}

  list(userId: string, tenant: TenantContext, includeArchived = false) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { rows } = await c.query(
        `SELECT f.*, count(p.id) AS parcel_count, coalesce(sum(v.area_m2), 0) AS total_area_m2
         FROM farms f
         LEFT JOIN parcels p ON p.farm_id = f.id AND p.status = 'active'
         LEFT JOIN parcel_boundary_versions v ON v.id = p.current_boundary_version_id
         WHERE f.org_id = $1 AND ($2 OR f.status = 'active')
         GROUP BY f.id ORDER BY f.status, f.name`,
        [tenant.orgId, includeArchived],
      );
      return rows.map(toFarm);
    });
  }

  create(actor: Actor, tenant: TenantContext, input: CreateFarmInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const count = Number((await c.query(`SELECT count(*) FROM farms WHERE org_id = $1 AND status = 'active'`, [tenant.orgId])).rows[0].count);
      await this.entitlements.assertWithinLimit(c, tenant.orgId, 'max_farms', count);
      const { rows } = await c
        .query(`INSERT INTO farms (org_id, name, region, notes, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *`, [
          tenant.orgId,
          input.name,
          input.region ?? null,
          input.notes ?? null,
          actor.userId,
        ])
        .catch((e) => mapPgError(e, 'farm_name_taken'));
      const farm = toFarm(rows[0]);
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'farm', entityId: farm.id, action: 'created', after: farm });
      return farm;
    });
  }

  update(actor: Actor, tenant: TenantContext, farmId: string, input: UpdateFarmInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const before = (await c.query('SELECT * FROM farms WHERE id = $1 AND org_id = $2 FOR UPDATE', [farmId, tenant.orgId])).rows[0];
      if (!before) throw new NotFoundException({ message: 'Farm not found', code: 'farm_not_found' });
      if (input.status === 'archived' && before.status === 'active') {
        const active = await c.query(`SELECT 1 FROM parcels WHERE farm_id = $1 AND status = 'active' LIMIT 1`, [farmId]);
        if (active.rowCount) {
          throw new ConflictException({ message: 'Move or archive its parcels first', code: 'farm_has_parcels' });
        }
      }
      if (input.status === 'active' && before.status === 'archived') {
        const count = Number((await c.query(`SELECT count(*) FROM farms WHERE org_id = $1 AND status = 'active'`, [tenant.orgId])).rows[0].count);
        await this.entitlements.assertWithinLimit(c, tenant.orgId, 'max_farms', count);
      }
      const cols = { name: 'name', region: 'region', notes: 'notes', status: 'status' } as const;
      const sets: string[] = [];
      const params: unknown[] = [farmId];
      for (const [k, col] of Object.entries(cols) as [keyof UpdateFarmInput, string][]) {
        if (input[k] !== undefined) {
          params.push(input[k]);
          sets.push(`${col} = $${params.length}`);
        }
      }
      const { rows } = await c
        .query(`UPDATE farms SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params)
        .catch((e) => mapPgError(e, 'farm_name_taken'));
      const after = toFarm(rows[0]);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'farm',
        entityId: farmId,
        action: input.status === 'archived' ? 'archived' : 'updated',
        before: toFarm(before),
        after,
      });
      return after;
    });
  }
}
