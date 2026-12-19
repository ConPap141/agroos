import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  BulkPlantsInput,
  CreatePlantGroupInput,
  CreatePlantInput,
  HealthCheckInput,
  LockPlantsInput,
  MAX_BULK_PLANTS,
  PlantQuerySchema,
  RemovePlantInput,
  UpdatePlantInput,
} from '@agroos/shared';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { mapPgError } from '../common/pg-errors';
import { DbService } from '../db/db.service';
import { EntitlementsService } from '../entitlements/entitlements.service';

type PlantQuery = z.infer<typeof PlantQuerySchema>;

/** GPS is rarely better than a few metres: trees this close outside the boundary are accepted. */
export const BOUNDARY_TOLERANCE_M = 15;
/** Map layer cap per request; the client asks again for a smaller area when it is reached. */
const GEOJSON_LIMIT = 5000;
/**
 * One parcel's own map shows every tree, so that a tree that was just moved or edited never
 * drops out of the layer. This is well above one bulk operation (MAX_BULK_PLANTS).
 */
const PARCEL_GEOJSON_LIMIT = 50_000;

export const PLANT_SELECT = `
  SELECT pl.*, ST_X(pl.location) AS lon, ST_Y(pl.location) AS lat,
         p.name AS parcel_name, v.species_el, v.species_en, v.variety_name
  FROM plants pl
  JOIN parcels p ON p.id = pl.parcel_id
  LEFT JOIN crop_varieties v ON v.id = pl.variety_id`;

export function toPlant(r: Record<string, any>) {
  return {
    id: r.id,
    code: r.code,
    qrToken: r.qr_token,
    parcelId: r.parcel_id,
    parcelName: r.parcel_name,
    cropSeasonId: r.crop_season_id,
    variety: r.variety_id ? { id: r.variety_id, speciesEl: r.species_el, speciesEn: r.species_en, varietyName: r.variety_name } : null,
    lon: Number(r.lon),
    lat: Number(r.lat),
    locationSource: r.location_source,
    locationAccuracyM: r.location_accuracy_m === null ? null : Number(r.location_accuracy_m),
    locationLocked: r.location_locked,
    reviewStatus: r.review_status,
    plantingDate: r.planting_date,
    estimatedAgeYears: r.estimated_age_years,
    healthStatus: r.health_status,
    status: r.status,
    removedOn: r.removed_on,
    removedReason: r.removed_reason,
    notes: r.notes,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const newToken = () => randomBytes(16).toString('base64url');

@Injectable()
export class PlantsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
  ) {}

  // ---------- queries ----------

  /** Map layer: points in the viewport, with a flag when the cap was reached. */
  featureCollection(userId: string, tenant: TenantContext, q: PlantQuery) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { where, params } = this.filters(tenant.orgId, q);
      const limit = q.parcelId && !q.bbox ? PARCEL_GEOJSON_LIMIT : GEOJSON_LIMIT;
      params.push(limit + 1);
      const { rows } = await c.query(
        `SELECT pl.id, pl.code, pl.health_status, pl.parcel_id, pl.location_locked,
                round(ST_X(pl.location)::numeric, 7) AS lon, round(ST_Y(pl.location)::numeric, 7) AS lat
         FROM plants pl ${q.groupId ? 'JOIN plant_group_members gm ON gm.plant_id = pl.id' : ''}
         WHERE ${where} ORDER BY pl.code LIMIT $${params.length}`,
        params,
      );
      // A fixed order: the same trees come back every time, even when the cap is reached.
      return {
        type: 'FeatureCollection' as const,
        truncated: rows.length > limit,
        features: rows.slice(0, limit).map((r) => ({
          type: 'Feature' as const,
          id: r.id,
          properties: { id: r.id, code: r.code, health: r.health_status, parcelId: r.parcel_id, locked: r.location_locked },
          geometry: { type: 'Point' as const, coordinates: [Number(r.lon), Number(r.lat)] },
        })),
      };
    });
  }

  list(userId: string, tenant: TenantContext, q: PlantQuery) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { where, params } = this.filters(tenant.orgId, q);
      const join = q.groupId ? 'JOIN plant_group_members gm ON gm.plant_id = pl.id' : '';
      const counts = (
        await c.query(`SELECT pl.health_status, count(*) AS n FROM plants pl ${join} WHERE ${where} GROUP BY pl.health_status`, params)
      ).rows;
      const healthCounts = Object.fromEntries(counts.map((r) => [r.health_status, Number(r.n)]));
      const total = counts.reduce((s, r) => s + Number(r.n), 0);
      params.push(q.limit, q.offset);
      const { rows } = await c.query(
        `${PLANT_SELECT} ${join} WHERE ${where} ORDER BY pl.code LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      // Health counts ignore the health filter itself, so the user can see the other categories.
      return { items: rows.map(toPlant), total, healthCounts };
    });
  }

  get(userId: string, tenant: TenantContext, plantId: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const r = (await c.query(`${PLANT_SELECT} WHERE pl.id = $1 AND pl.org_id = $2`, [plantId, tenant.orgId])).rows[0];
      if (!r) throw new NotFoundException({ message: 'Plant not found', code: 'plant_not_found' });
      const events = (
        await c.query(
          `SELECT e.*, u.full_name, u.email FROM plant_events e LEFT JOIN users u ON u.id = e.created_by
           WHERE e.plant_id = $1 ORDER BY e.recorded_on DESC, e.created_at DESC LIMIT 200`,
          [plantId],
        )
      ).rows.map((e) => ({
        id: e.id,
        type: e.type,
        healthStatus: e.health_status,
        note: e.note,
        data: e.data,
        recordedOn: e.recorded_on,
        createdBy: e.full_name || e.email,
        createdAt: e.created_at,
      }));
      const groups = (
        await c.query(`SELECT g.id, g.name FROM plant_groups g JOIN plant_group_members m ON m.group_id = g.id WHERE m.plant_id = $1 ORDER BY g.name`, [plantId])
      ).rows;
      // Work that reached this tree: on the tree itself, on the whole parcel, or on an area containing it.
      const activities = tenant.permissions.has('activity:read')
        ? (
            await c.query(
              `SELECT a.id, a.type, a.custom_type, a.started_at, a.target, a.harvest_quantity, a.harvest_unit,
                      coalesce(array_agg(ap.product_name ORDER BY ap.position) FILTER (WHERE ap.id IS NOT NULL), '{}') AS products
               FROM activities a
               JOIN plants pl ON pl.id = $1
               LEFT JOIN activity_products ap ON ap.activity_id = a.id
               WHERE a.parcel_id = pl.parcel_id AND a.status = 'recorded'
                 AND (a.target = 'whole_parcel'
                      OR (a.target = 'area' AND ST_Intersects(a.area_geom, pl.location))
                      OR (a.target = 'trees' AND EXISTS (SELECT 1 FROM activity_plants x WHERE x.activity_id = a.id AND x.plant_id = pl.id)))
               GROUP BY a.id ORDER BY a.started_at DESC LIMIT 50`,
              [plantId],
            )
          ).rows.map((a) => ({
            id: a.id,
            type: a.type,
            customType: a.custom_type,
            startedAt: a.started_at,
            target: a.target,
            products: a.products as string[],
            harvest: a.harvest_unit ? { quantity: Number(a.harvest_quantity), unit: a.harvest_unit } : null,
          }))
        : [];
      return { ...toPlant(r), events, groups, activities };
    });
  }

  /** Resolves a scanned QR label to the plant, for members of its organization only. */
  resolveQr(userId: string, token: string) {
    return this.db.tx({ userId }, async (c) => {
      const r = (await c.query('SELECT * FROM app_resolve_plant_qr($1, $2)', [token, userId])).rows[0];
      if (!r) throw new NotFoundException({ message: 'Plant not found', code: 'plant_not_found' });
      return { organizationId: r.org_id, plantId: r.plant_id };
    });
  }

  // ---------- commands ----------

  create(actor: Actor, tenant: TenantContext, parcelId: string, input: CreatePlantInput, clientId?: string) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      await this.requireActiveParcel(c, tenant.orgId, parcelId);
      await this.entitlements.assertFeature(c, tenant.orgId, 'tree_inventory');
      const details = await this.resolveDetails(c, parcelId, input);
      await this.assertInside(c, parcelId, [[input.lon, input.lat]]);
      const [code] = await this.allocateCodes(c, tenant.orgId, 1);
      const { rows } = await c
        .query(
          `INSERT INTO plants (id, org_id, parcel_id, crop_season_id, variety_id, code, qr_token, location, location_source,
                               location_accuracy_m, planting_date, estimated_age_years, health_status, notes, created_by)
           VALUES (coalesce($16::uuid, gen_random_uuid()),$1,$2,$3,$4,$5,$6, ST_SetSRID(ST_MakePoint($7,$8),4326), $9,$10,$11,$12,$13,$14,$15) RETURNING id`,
          [
            tenant.orgId, parcelId, details.cropSeasonId, details.varietyId, code, newToken(), input.lon, input.lat,
            input.source, input.accuracyM ?? null, input.plantingDate ?? null, input.estimatedAgeYears ?? null,
            input.healthStatus, input.notes ?? null, actor.userId, clientId ?? null,
          ],
        )
        .catch((e) => mapPgError(e, 'plant_code_taken'));
      const id = rows[0].id;
      await c.query(
        `INSERT INTO plant_events (org_id, plant_id, type, health_status, data, created_by) VALUES ($1, $2, 'registered', $3, $4, $5)`,
        [tenant.orgId, id, input.healthStatus, JSON.stringify({ source: input.source, accuracyM: input.accuracyM ?? null }), actor.userId],
      );
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'plant', entityId: id, action: 'created', after: { code, parcelId, source: input.source } });
      return toPlant((await c.query(`${PLANT_SELECT} WHERE pl.id = $1`, [id])).rows[0]);
    });
  }

  /**
   * Registers many plants at once: a regular planting grid computed inside the
   * parcel, or a list of coordinates (GPS survey, CSV). Dry run returns the
   * points without saving, so the user can check them on the map first.
   */
  bulk(actor: Actor, tenant: TenantContext, parcelId: string, input: BulkPlantsInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      await this.requireActiveParcel(c, tenant.orgId, parcelId);
      await this.entitlements.assertFeature(c, tenant.orgId, 'tree_inventory');
      const details = await this.resolveDetails(c, parcelId, input);

      let points: { lon: number; lat: number; code?: string }[];
      let source: 'generated' | 'imported';
      if (input.mode === 'grid') {
        points = await this.gridPoints(c, parcelId, input.rowSpacingM, input.plantSpacingM, input.angleDeg, input.marginM);
        source = 'generated';
      } else {
        await this.assertInside(c, parcelId, input.points.map((p) => [p.lon, p.lat]));
        points = input.points;
        source = 'imported';
      }

      if (input.dryRun || points.length === 0) {
        return { dryRun: true, count: points.length, points: points.slice(0, MAX_BULK_PLANTS).map((p) => [p.lon, p.lat]) };
      }

      const generated = await this.allocateCodes(c, tenant.orgId, points.length);
      const codes = points.map((p, i) => p.code ?? generated[i]);
      const { rows } = await c
        .query(
          `WITH ins AS (
             INSERT INTO plants (org_id, parcel_id, crop_season_id, variety_id, code, qr_token, location, location_source,
                                 planting_date, estimated_age_years, health_status, created_by)
             SELECT $1, $2, $3, $4, u.code, u.token, ST_SetSRID(ST_MakePoint(u.lon, u.lat), 4326), $5, $6, $7, $8, $9
             FROM unnest($10::float8[], $11::float8[], $12::text[], $13::text[]) AS u(lon, lat, code, token)
             RETURNING id, health_status
           )
           INSERT INTO plant_events (org_id, plant_id, type, health_status, data, created_by)
           SELECT $1, ins.id, 'registered', ins.health_status, jsonb_build_object('source', $5::text), $9 FROM ins
           RETURNING plant_id`,
          [
            tenant.orgId, parcelId, details.cropSeasonId, details.varietyId, source, input.plantingDate ?? null,
            input.estimatedAgeYears ?? null, input.healthStatus, actor.userId,
            points.map((p) => p.lon), points.map((p) => p.lat), codes, points.map(() => newToken()),
          ],
        )
        .catch((e) => mapPgError(e, 'plant_code_taken'));
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'plant',
        action: 'bulk_created',
        after: { parcelId, count: rows.length, mode: input.mode, source },
      });
      return { dryRun: false, count: rows.length };
    });
  }

  update(actor: Actor, tenant: TenantContext, plantId: string, input: UpdatePlantInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const before = await this.requirePlant(c, tenant.orgId, plantId);
      if (before.status !== 'active') throw new ConflictException({ message: 'Plant was removed', code: 'plant_removed' });

      const sets: string[] = [];
      const params: unknown[] = [plantId];
      const set = (col: string, v: unknown) => {
        params.push(v);
        sets.push(`${col} = $${params.length}`);
      };
      if (input.lon !== undefined && input.lat !== undefined) {
        // Unlocking and moving in one request is allowed: the person clearly meant to move it.
        if (before.locationLocked && input.locationLocked !== false) {
          throw new ConflictException({ message: 'The tree is locked in place. Unlock it first.', code: 'plant_locked' });
        }
        await this.assertInside(c, before.parcelId, [[input.lon, input.lat]]);
        params.push(input.lon, input.lat);
        sets.push(`location = ST_SetSRID(ST_MakePoint($${params.length - 1}, $${params.length}), 4326)`);
        set('location_source', input.source ?? 'map');
        set('location_accuracy_m', input.accuracyM ?? null);
      }
      if (input.cropSeasonId !== undefined) {
        if (input.cropSeasonId === null) set('crop_season_id', null);
        else {
          const d = await this.resolveDetails(c, before.parcelId, { cropSeasonId: input.cropSeasonId });
          set('crop_season_id', d.cropSeasonId);
          if (input.varietyId === undefined) set('variety_id', d.varietyId);
        }
      }
      if (input.varietyId !== undefined) set('variety_id', input.varietyId);
      if (input.plantingDate !== undefined) set('planting_date', input.plantingDate);
      if (input.estimatedAgeYears !== undefined) set('estimated_age_years', input.estimatedAgeYears);
      if (input.notes !== undefined) set('notes', input.notes);
      if (input.locationLocked !== undefined) set('location_locked', input.locationLocked);

      await c.query(`UPDATE plants SET ${sets.join(', ')} WHERE id = $1`, params).catch((e) => mapPgError(e));
      const after = toPlant((await c.query(`${PLANT_SELECT} WHERE pl.id = $1`, [plantId])).rows[0]);
      const moved = input.lon !== undefined;
      await c.query(
        `INSERT INTO plant_events (org_id, plant_id, type, data, created_by) VALUES ($1, $2, $3, $4, $5)`,
        [
          tenant.orgId,
          plantId,
          moved ? 'moved' : 'updated',
          JSON.stringify(moved ? { from: [before.lon, before.lat], to: [after.lon, after.lat] } : { fields: Object.keys(input) }),
          actor.userId,
        ],
      );
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'plant', entityId: plantId, action: moved ? 'moved' : 'updated', before, after });
      return after;
    });
  }

  /** Records a health check. A back-dated check is kept in history without replacing a newer status. */
  healthCheck(actor: Actor, tenant: TenantContext, plantId: string, input: HealthCheckInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const plant = await this.requirePlant(c, tenant.orgId, plantId);
      if (plant.status !== 'active') throw new ConflictException({ message: 'Plant was removed', code: 'plant_removed' });
      const on = input.recordedOn ?? new Date().toISOString().slice(0, 10);
      const latest = (
        await c.query(`SELECT max(recorded_on) AS d FROM plant_events WHERE plant_id = $1 AND type = 'health_check'`, [plantId])
      ).rows[0].d as string | null;
      await c.query(
        `INSERT INTO plant_events (org_id, plant_id, type, health_status, note, recorded_on, created_by) VALUES ($1, $2, 'health_check', $3, $4, $5, $6)`,
        [tenant.orgId, plantId, input.healthStatus, input.note ?? null, on, actor.userId],
      );
      const becomesCurrent = !latest || on >= latest;
      if (becomesCurrent) await c.query('UPDATE plants SET health_status = $2 WHERE id = $1', [plantId, input.healthStatus]);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'plant',
        entityId: plantId,
        action: 'health_check',
        before: { healthStatus: plant.healthStatus },
        after: { healthStatus: input.healthStatus, recordedOn: on, current: becomesCurrent },
      });
      return toPlant((await c.query(`${PLANT_SELECT} WHERE pl.id = $1`, [plantId])).rows[0]);
    });
  }

  remove(actor: Actor, tenant: TenantContext, plantId: string, input: RemovePlantInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const plant = await this.requirePlant(c, tenant.orgId, plantId);
      if (plant.status !== 'active') throw new ConflictException({ message: 'Plant was already removed', code: 'plant_removed' });
      await c.query(
        `UPDATE plants SET status = 'removed', removed_on = $2, removed_reason = $3, health_status = CASE WHEN $4 THEN 'dead' ELSE health_status END WHERE id = $1`,
        [plantId, input.removedOn, input.reason ?? null, input.dead],
      );
      await c.query(
        `INSERT INTO plant_events (org_id, plant_id, type, health_status, note, recorded_on, created_by) VALUES ($1, $2, 'removed', $3, $4, $5, $6)`,
        [tenant.orgId, plantId, input.dead ? 'dead' : null, input.reason ?? null, input.removedOn, actor.userId],
      );
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'plant', entityId: plantId, action: 'removed', after: input });
      return toPlant((await c.query(`${PLANT_SELECT} WHERE pl.id = $1`, [plantId])).rows[0]);
    });
  }

  // ---------- groups ----------

  listGroups(userId: string, tenant: TenantContext, parcelId?: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { rows } = await c.query(
        `SELECT g.id, g.name, g.parcel_id, count(pl.id) AS plants
         FROM plant_groups g
         LEFT JOIN plant_group_members m ON m.group_id = g.id
         LEFT JOIN plants pl ON pl.id = m.plant_id AND pl.status = 'active'
         WHERE g.org_id = $1 AND ($2::uuid IS NULL OR g.parcel_id = $2 OR g.parcel_id IS NULL)
         GROUP BY g.id ORDER BY g.name`,
        [tenant.orgId, parcelId ?? null],
      );
      return rows.map((r) => ({ id: r.id, name: r.name, parcelId: r.parcel_id, plants: Number(r.plants) }));
    });
  }

  createGroup(actor: Actor, tenant: TenantContext, input: CreatePlantGroupInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const { rows } = await c
        .query(`INSERT INTO plant_groups (org_id, parcel_id, name, created_by) VALUES ($1, $2, $3, $4) RETURNING id`, [
          tenant.orgId,
          input.parcelId ?? null,
          input.name,
          actor.userId,
        ])
        .catch((e) => mapPgError(e, 'group_name_taken'));
      const id = rows[0].id;
      if (input.plantIds.length) await this.addMembers(c, tenant.orgId, id, input.plantIds);
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'plant_group', entityId: id, action: 'created', after: { name: input.name, plants: input.plantIds.length } });
      return { id, name: input.name, parcelId: input.parcelId ?? null, plants: input.plantIds.length };
    });
  }

  updateMembers(actor: Actor, tenant: TenantContext, groupId: string, add: string[], remove: string[]) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const g = (await c.query('SELECT id FROM plant_groups WHERE id = $1 AND org_id = $2', [groupId, tenant.orgId])).rows[0];
      if (!g) throw new NotFoundException({ message: 'Group not found', code: 'group_not_found' });
      if (add.length) await this.addMembers(c, tenant.orgId, groupId, add);
      if (remove.length) await c.query('DELETE FROM plant_group_members WHERE group_id = $1 AND plant_id = ANY($2::uuid[])', [groupId, remove]);
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'plant_group', entityId: groupId, action: 'members_changed', after: { added: add.length, removed: remove.length } });
      const n = Number((await c.query('SELECT count(*) FROM plant_group_members WHERE group_id = $1', [groupId])).rows[0].count);
      return { id: groupId, plants: n };
    });
  }

  // ---------- helpers ----------

  private async addMembers(c: PoolClient, orgId: string, groupId: string, plantIds: string[]) {
    const found = (await c.query('SELECT id FROM plants WHERE org_id = $1 AND id = ANY($2::uuid[])', [orgId, plantIds])).rows;
    if (found.length !== new Set(plantIds).size) throw new NotFoundException({ message: 'Plant not found', code: 'plant_not_found' });
    await c.query(
      `INSERT INTO plant_group_members (group_id, plant_id, org_id) SELECT $1, unnest($2::uuid[]), $3 ON CONFLICT DO NOTHING`,
      [groupId, plantIds, orgId],
    );
  }

  private filters(orgId: string, q: PlantQuery) {
    const params: unknown[] = [orgId, q.status];
    const where = ['pl.org_id = $1', 'pl.status = $2', `pl.review_status = 'confirmed'`];
    if (q.parcelId) {
      params.push(q.parcelId);
      where.push(`pl.parcel_id = $${params.length}`);
    }
    if (q.groupId) {
      params.push(q.groupId);
      where.push(`gm.group_id = $${params.length}`);
    }
    if (q.health) {
      params.push(q.health);
      where.push(`pl.health_status = $${params.length}`);
    }
    if (q.q) {
      params.push(`%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
      where.push(`pl.code ILIKE $${params.length}`);
    }
    if (q.bbox) {
      const [a, b, cc, d] = q.bbox.split(',').map(Number);
      params.push(a, b, cc, d);
      const n = params.length;
      where.push(`pl.location && ST_MakeEnvelope($${n - 3}, $${n - 2}, $${n - 1}, $${n}, 4326)`);
    }
    return { where: where.join(' AND '), params };
  }

  /** Allocates sequential, human-readable codes (T-000123) for this organization. */
  private async allocateCodes(c: PoolClient, orgId: string, n: number): Promise<string[]> {
    await c.query('INSERT INTO org_plant_counters (org_id) VALUES ($1) ON CONFLICT DO NOTHING', [orgId]);
    const { rows } = await c.query(
      'UPDATE org_plant_counters SET next_value = next_value + $2 WHERE org_id = $1 RETURNING next_value - $2 AS first',
      [orgId, n],
    );
    const first = Number(rows[0].first);
    return Array.from({ length: n }, (_, i) => `T-${String(first + i).padStart(6, '0')}`);
  }

  /** Links new plants to the right crop: the one given, or the parcel's only tree/row crop. */
  private async resolveDetails(c: PoolClient, parcelId: string, input: { cropSeasonId?: string; varietyId?: string }) {
    if (input.cropSeasonId) {
      const s = (
        await c.query(`SELECT id, variety_id FROM crop_seasons WHERE id = $1 AND parcel_id = $2 AND status = 'active'`, [input.cropSeasonId, parcelId])
      ).rows[0];
      if (!s) throw new NotFoundException({ message: 'Crop not found on this parcel', code: 'season_not_found' });
      return { cropSeasonId: s.id as string, varietyId: (input.varietyId ?? s.variety_id) as string };
    }
    if (input.varietyId) {
      const v = (await c.query('SELECT id FROM crop_varieties WHERE id = $1', [input.varietyId])).rows[0];
      if (!v) throw new NotFoundException({ message: 'Crop variety not found', code: 'variety_not_found' });
      return { cropSeasonId: null, varietyId: input.varietyId };
    }
    const candidates = (
      await c.query(
        `SELECT id, variety_id FROM crop_seasons WHERE parcel_id = $1 AND status = 'active' AND cultivation_model IN ('individual', 'row')`,
        [parcelId],
      )
    ).rows;
    return candidates.length === 1
      ? { cropSeasonId: candidates[0].id as string, varietyId: candidates[0].variety_id as string }
      : { cropSeasonId: null, varietyId: null };
  }

  /** Lock or unlock every active tree on a parcel; each changed tree gets a history entry. */
  lockAll(actor: Actor, tenant: TenantContext, parcelId: string, input: LockPlantsInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const parcel = await c.query(`SELECT 1 FROM parcels WHERE id = $1 AND org_id = $2`, [parcelId, tenant.orgId]);
      if (!parcel.rowCount) throw new NotFoundException({ message: 'Parcel not found', code: 'not_found' });
      const { rows } = await c.query(
        `UPDATE plants SET location_locked = $3
         WHERE org_id = $1 AND parcel_id = $2 AND status = 'active' AND location_locked <> $3
         RETURNING id`,
        [tenant.orgId, parcelId, input.locked],
      );
      if (rows.length) {
        await c.query(
          `INSERT INTO plant_events (org_id, plant_id, type, data, created_by)
           SELECT $1, unnest($2::uuid[]), 'updated', $3, $4`,
          [tenant.orgId, rows.map((r) => r.id), JSON.stringify({ fields: ['locationLocked'], locationLocked: input.locked }), actor.userId],
        );
      }
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'parcel',
        entityId: parcelId,
        action: input.locked ? 'plants_locked' : 'plants_unlocked',
        after: { count: rows.length },
      });
      return { count: rows.length };
    });
  }

  private async assertInside(c: PoolClient, parcelId: string, coords: number[][]) {
    const { rows } = await c.query(
      `SELECT u.i FROM parcels p
       JOIN parcel_boundary_versions v ON v.id = p.current_boundary_version_id,
       unnest($2::float8[], $3::float8[]) WITH ORDINALITY AS u(lon, lat, i)
       WHERE p.id = $1 AND NOT ST_DWithin(v.geom::geography, ST_SetSRID(ST_MakePoint(u.lon, u.lat), 4326)::geography, $4)
       ORDER BY u.i LIMIT 20`,
      [parcelId, coords.map((p) => p[0]), coords.map((p) => p[1]), BOUNDARY_TOLERANCE_M],
    );
    if (rows.length) {
      throw new UnprocessableEntityException({
        message: `Outside the parcel boundary (more than ${BOUNDARY_TOLERANCE_M} m away)`,
        code: 'plant_outside_parcel',
        positions: rows.map((r) => Number(r.i)),
      });
    }
  }

  /**
   * A planting grid inside the parcel, computed in metres (UTM zone of the parcel):
   * the polygon is rotated so rows run north-south, the grid is laid out, and the
   * points are rotated back. Rows are `rowSpacingM` apart, plants `plantSpacingM` apart.
   */
  private async gridPoints(c: PoolClient, parcelId: string, rowSpacingM: number, plantSpacingM: number, angleDeg: number, marginM: number) {
    const area = Number(
      (await c.query(`SELECT v.area_m2 FROM parcels p JOIN parcel_boundary_versions v ON v.id = p.current_boundary_version_id WHERE p.id = $1`, [parcelId]))
        .rows[0].area_m2,
    );
    const estimate = area / (rowSpacingM * plantSpacingM);
    if (estimate > MAX_BULK_PLANTS * 1.1) {
      throw new UnprocessableEntityException({
        message: `That spacing gives about ${Math.round(estimate)} plants; at most ${MAX_BULK_PLANTS} per operation`,
        code: 'too_many_plants',
        estimate: Math.round(estimate),
      });
    }
    // The generated series makes the planner's cost estimate huge, which triggers JIT compilation
    // (~0.4 s) for a query that runs in milliseconds.
    await c.query(`SET LOCAL jit = off`);
    const { rows } = await c.query(
      `WITH g AS (
         SELECT v.geom FROM parcels p JOIN parcel_boundary_versions v ON v.id = p.current_boundary_version_id WHERE p.id = $1
       ), z AS (
         SELECT geom, (CASE WHEN ST_Y(ST_Centroid(geom)) >= 0 THEN 32600 ELSE 32700 END
                       + floor((ST_X(ST_Centroid(geom)) + 180) / 6)::int + 1) AS srid FROM g
       ), u AS (
         SELECT ST_Buffer(ST_Transform(geom, srid), -($5::float8)) AS ug, srid FROM z
       ), r AS (
         SELECT ST_Rotate(ug, radians($4::float8), ST_Centroid(ug)) AS rg, ST_Centroid(ug) AS c, srid FROM u WHERE NOT ST_IsEmpty(ug)
       ), pts AS (
         SELECT ST_SetSRID(ST_MakePoint(x::float8, y::float8), r.srid) AS pt, r.rg, r.c
         FROM r,
              generate_series((ST_XMin(r.rg) + $2::float8 / 2.0)::numeric, ST_XMax(r.rg)::numeric, $2::numeric) AS x,
              generate_series((ST_YMin(r.rg) + $3::float8 / 2.0)::numeric, ST_YMax(r.rg)::numeric, $3::numeric) AS y
       )
       SELECT ST_X(q.p) AS lon, ST_Y(q.p) AS lat FROM (
         SELECT ST_Transform(ST_Rotate(pt, -radians($4::float8), c), 4326) AS p FROM pts WHERE ST_Contains(rg, pt)
       ) q`,
      [parcelId, rowSpacingM, plantSpacingM, angleDeg, marginM],
    );
    if (rows.length > MAX_BULK_PLANTS) {
      throw new UnprocessableEntityException({ message: `At most ${MAX_BULK_PLANTS} plants per operation`, code: 'too_many_plants', estimate: rows.length });
    }
    return rows.map((r) => ({ lon: Math.round(Number(r.lon) * 1e7) / 1e7, lat: Math.round(Number(r.lat) * 1e7) / 1e7 }));
  }

  private async requireActiveParcel(c: PoolClient, orgId: string, parcelId: string) {
    const p = (await c.query('SELECT status FROM parcels WHERE id = $1 AND org_id = $2', [parcelId, orgId])).rows[0];
    if (!p) throw new NotFoundException({ message: 'Parcel not found', code: 'parcel_not_found' });
    if (p.status !== 'active') throw new ConflictException({ message: 'Parcel is archived', code: 'parcel_archived' });
  }

  private async requirePlant(c: PoolClient, orgId: string, plantId: string) {
    const r = (await c.query(`${PLANT_SELECT} WHERE pl.id = $1 AND pl.org_id = $2 FOR UPDATE OF pl`, [plantId, orgId])).rows[0];
    if (!r) throw new NotFoundException({ message: 'Plant not found', code: 'plant_not_found' });
    return toPlant(r);
  }
}

