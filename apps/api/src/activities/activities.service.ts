import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { PROTECTION_TYPES, type ActivityQuery, type CorrectActivityInput, type CreateActivityInput } from '@agroos/shared';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { mapPgError } from '../common/pg-errors';
import { InventoryService } from '../inventory/inventory.service';
import { DbService } from '../db/db.service';

const num = (x: unknown) => (x === null || x === undefined ? null : Number(x));
const toMinor = (euros: number | undefined) => (euros === undefined ? null : Math.round(euros * 100));
const DAY = 86_400_000;

/** Local calendar day (Greece) of a timestamp: pre-harvest intervals count in days. */
function athensDay(d: Date | string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens' }).format(new Date(d));
}
function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
}

export const ACTIVITY_SELECT = `
  SELECT a.*, p.name AS parcel_name, f.name AS farm_name,
         v.species_el, v.species_en, v.variety_name,
         coalesce(nullif(ru.full_name, ''), ru.email) AS responsible_name,
         coalesce(nullif(cu.full_name, ''), cu.email) AS created_by_name,
         (SELECT count(*) FROM attachments t WHERE t.entity_type = 'activity' AND t.entity_id = a.chain_id
            AND t.status = 'active' AND t.kind = 'photo') AS photo_count,
         (SELECT count(*) FROM attachments t WHERE t.entity_type = 'activity' AND t.entity_id = a.chain_id
            AND t.status = 'active' AND t.kind = 'document') AS document_count
  FROM activities a
  JOIN parcels p ON p.id = a.parcel_id
  JOIN farms f ON f.id = p.farm_id
  LEFT JOIN crop_seasons s ON s.id = a.crop_season_id
  LEFT JOIN crop_varieties v ON v.id = s.variety_id
  LEFT JOIN users ru ON ru.id = a.responsible_user_id
  LEFT JOIN users cu ON cu.id = a.created_by`;

export function toLine(r: Record<string, any>) {
  return {
    productId: r.product_id,
    productName: r.product_name,
    productKind: r.product_kind,
    activeIngredient: r.active_ingredient,
    authorizationNumber: r.authorization_number,
    phiDays: r.phi_days,
    reentryHours: r.reentry_hours,
    quantity: Number(r.quantity),
    unit: r.unit,
    rate: num(r.rate),
    rateUnit: r.rate_unit,
    costMinor: num(r.cost_minor),
  };
}
type Line = ReturnType<typeof toLine>;

export function toActivity(r: Record<string, any>, lines: Line[]) {
  const productCost = lines.reduce((s, l) => s + (l.costMinor ?? 0), 0);
  const ownCost = num(r.cost_minor);
  const day = athensDay(r.started_at);
  const phiDays = Math.max(-1, ...lines.map((l) => l.phiDays ?? -1));
  return {
    id: r.id,
    chainId: r.chain_id,
    version: r.version,
    status: r.status as 'recorded' | 'superseded' | 'voided',
    type: r.type,
    customType: r.custom_type,
    parcel: { id: r.parcel_id, name: r.parcel_name, farmName: r.farm_name },
    cropSeasonId: r.crop_season_id,
    crop: r.crop_season_id ? { speciesEl: r.species_el, speciesEn: r.species_en, varietyName: r.variety_name } : null,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    target: r.target,
    areaM2: Number(r.area_m2),
    plantCount: r.plant_count,
    responsible: r.responsible_user_id ? { id: r.responsible_user_id, name: r.responsible_name } : null,
    performedBy: r.performed_by,
    costMinor: ownCost,
    totalCostMinor: ownCost === null && lines.every((l) => l.costMinor === null) ? null : (ownCost ?? 0) + productCost,
    currency: r.currency,
    weather: r.weather,
    harvest: r.harvest_unit ? { quantity: Number(r.harvest_quantity), unit: r.harvest_unit, quality: r.harvest_quality } : null,
    notes: r.notes,
    products: lines,
    /** Last day before harvest is allowed again (pre-harvest interval of the products used). */
    phiUntil: phiDays > 0 && r.status === 'recorded' ? addDays(day, phiDays) : null,
    photoCount: Number(r.photo_count ?? 0),
    documentCount: Number(r.document_count ?? 0),
    correctionReason: r.correction_reason,
    voided: r.status === 'voided' ? { reason: r.voided_reason, at: r.voided_at } : null,
    createdAt: r.created_at,
    createdBy: r.created_by_name,
  };
}

/**
 * Agricultural activities. Records are append-only: a correction adds a new version and marks
 * the old one superseded; voiding keeps the record with a reason. Lists show current versions.
 */
@Injectable()
export class ActivitiesService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly inventory: InventoryService,
  ) {}

  list(userId: string, tenant: TenantContext, q: ActivityQuery) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const params: unknown[] = [tenant.orgId];
      const where = ['a.org_id = $1', q.includeVoided === 'true' ? `a.status <> 'superseded'` : `a.status = 'recorded'`];
      const add = (sql: string, v: unknown) => {
        params.push(v);
        where.push(sql.replace('?', `$${params.length}`));
      };
      if (q.parcelId) add('a.parcel_id = ?', q.parcelId);
      if (q.type) add('a.type = ?', q.type);
      if (q.cropSeasonId) add('a.crop_season_id = ?', q.cropSeasonId);
      if (q.plantId) add('EXISTS (SELECT 1 FROM activity_plants ap WHERE ap.activity_id = a.id AND ap.plant_id = ?)', q.plantId);
      if (q.from) add(`a.started_at >= (?::date)::timestamp AT TIME ZONE 'Europe/Athens'`, q.from);
      if (q.to) add(`a.started_at < ((?::date + 1)::timestamp AT TIME ZONE 'Europe/Athens')`, q.to);
      const total = Number((await c.query(`SELECT count(*) FROM activities a WHERE ${where.join(' AND ')}`, params)).rows[0].count);
      params.push(q.limit, q.offset);
      const { rows } = await c.query(
        `${ACTIVITY_SELECT} WHERE ${where.join(' AND ')}
         ORDER BY a.started_at DESC, a.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      const lines = await this.linesFor(c, rows.map((r) => r.id));
      return { total, items: rows.map((r) => toActivity(r, lines.get(r.id) ?? [])) };
    });
  }

  get(userId: string, tenant: TenantContext, activityId: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const r = (await c.query(`${ACTIVITY_SELECT} WHERE a.id = $1 AND a.org_id = $2`, [activityId, tenant.orgId])).rows[0];
      if (!r) throw new NotFoundException({ message: 'Activity not found', code: 'activity_not_found' });
      const lines = (await this.linesFor(c, [r.id])).get(r.id) ?? [];
      const activity = toActivity(r, lines);
      const area = r.area_geom
        ? (await c.query('SELECT ST_AsGeoJSON($1::geometry, 7)::json AS g', [r.area_geom])).rows[0].g
        : null;
      const plantIds = (await c.query('SELECT plant_id FROM activity_plants WHERE activity_id = $1', [r.id])).rows.map((x) => x.plant_id);
      const versions = (
        await c.query(
          `SELECT a.id, a.version, a.status, a.created_at, a.correction_reason, a.voided_reason, a.voided_at,
                  coalesce(nullif(u.full_name, ''), u.email) AS by_name,
                  coalesce(nullif(vu.full_name, ''), vu.email) AS voided_by_name
           FROM activities a LEFT JOIN users u ON u.id = a.created_by LEFT JOIN users vu ON vu.id = a.voided_by
           WHERE a.chain_id = $1 ORDER BY a.version DESC`,
          [r.chain_id],
        )
      ).rows.map((v) => ({
        id: v.id,
        version: v.version,
        status: v.status,
        createdAt: v.created_at,
        createdBy: v.by_name,
        correctionReason: v.correction_reason,
        voided: v.voided_at ? { reason: v.voided_reason, at: v.voided_at, by: v.voided_by_name } : null,
      }));
      const attachments = (
        await c.query(
          `SELECT t.*, coalesce(nullif(u.full_name, ''), u.email) AS by_name FROM attachments t
           LEFT JOIN users u ON u.id = t.created_by
           WHERE t.entity_type = 'activity' AND t.entity_id = $1 AND t.status = 'active' ORDER BY t.created_at`,
          [r.chain_id],
        )
      ).rows.map(toAttachment);
      return {
        ...activity,
        area,
        plantIds,
        versions,
        attachments,
        currentVersionId: versions.find((v) => v.status !== 'superseded')?.id ?? null,
        warnings: r.status === 'recorded' ? await this.warnings(c, r) : [],
      };
    });
  }

  /** Active members, to choose who was responsible. */
  people(userId: string, tenant: TenantContext) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { rows } = await c.query(
        `SELECT u.id, coalesce(nullif(u.full_name, ''), u.email) AS name FROM memberships m JOIN users u ON u.id = m.user_id
         WHERE m.org_id = $1 AND m.status = 'active' ORDER BY 2`,
        [tenant.orgId],
      );
      return rows.map((r) => ({ id: r.id, name: r.name }));
    });
  }

  /** `clientId`: id chosen by the phone, so a repeated upload cannot create a second record. */
  create(actor: Actor, tenant: TenantContext, parcelId: string, input: CreateActivityInput, clientId?: string) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const id = clientId ?? randomUUID();
      await this.insertVersion(c, actor, tenant, parcelId, input, { id, chainId: id, version: 1, supersedesId: null, reason: null });
      await this.inventory.applyUsage(c, actor, tenant.orgId, id, athensDay(input.startedAt));
      const created = await this.summary(c, tenant.orgId, id);
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'activity', entityId: id, action: 'created', after: created });
      return { ...created, warnings: await this.warnings(c, (await c.query('SELECT * FROM activities WHERE id = $1', [id])).rows[0]) };
    });
  }

  correct(actor: Actor, tenant: TenantContext, activityId: string, input: CorrectActivityInput, clientId?: string) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const old = await this.requireCurrent(c, tenant.orgId, activityId);
      const before = await this.summary(c, tenant.orgId, old.id);
      // Retire the old version first: only one current version per activity.
      await c.query(`UPDATE activities SET status = 'superseded' WHERE id = $1`, [old.id]);
      await this.inventory.reverseUsage(c, actor, tenant.orgId, old.id, athensDay(old.started_at));
      const id = clientId ?? randomUUID();
      const { reason, ...body } = input;
      await this.insertVersion(c, actor, tenant, old.parcel_id, body, {
        id,
        chainId: old.chain_id,
        version: old.version + 1,
        supersedesId: old.id,
        reason,
      });
      await this.inventory.applyUsage(c, actor, tenant.orgId, id, athensDay(body.startedAt));
      const after = await this.summary(c, tenant.orgId, id);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'activity',
        entityId: old.chain_id,
        action: 'corrected',
        before,
        after: { ...after, reason },
      });
      return { ...after, warnings: await this.warnings(c, (await c.query('SELECT * FROM activities WHERE id = $1', [id])).rows[0]) };
    });
  }

  void(actor: Actor, tenant: TenantContext, activityId: string, reason: string) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const old = await this.requireCurrent(c, tenant.orgId, activityId);
      await c.query(
        `UPDATE activities SET status = 'voided', voided_reason = $2, voided_by = $3, voided_at = now() WHERE id = $1`,
        [old.id, reason, actor.userId],
      );
      await this.inventory.reverseUsage(c, actor, tenant.orgId, old.id, athensDay(old.started_at));
      const after = await this.summary(c, tenant.orgId, old.id);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'activity',
        entityId: old.chain_id,
        action: 'voided',
        after: { reason, type: after.type, startedAt: after.startedAt },
      });
      return after;
    });
  }

  // ---------- internals ----------

  private async summary(c: PoolClient, orgId: string, id: string) {
    const r = (await c.query(`${ACTIVITY_SELECT} WHERE a.id = $1 AND a.org_id = $2`, [id, orgId])).rows[0];
    return toActivity(r, (await this.linesFor(c, [id])).get(id) ?? []);
  }

  async linesFor(c: PoolClient, ids: string[]) {
    const out = new Map<string, Line[]>();
    if (ids.length === 0) return out;
    const { rows } = await c.query('SELECT * FROM activity_products WHERE activity_id = ANY($1) ORDER BY position', [ids]);
    for (const r of rows) {
      if (!out.has(r.activity_id)) out.set(r.activity_id, []);
      out.get(r.activity_id)!.push(toLine(r));
    }
    return out;
  }

  /** The current version (recorded) of the activity, locked. Older or voided versions cannot be changed. */
  private async requireCurrent(c: PoolClient, orgId: string, activityId: string) {
    const r = (await c.query('SELECT * FROM activities WHERE id = $1 AND org_id = $2 FOR UPDATE', [activityId, orgId])).rows[0];
    if (!r) throw new NotFoundException({ message: 'Activity not found', code: 'activity_not_found' });
    if (r.status === 'superseded') {
      const current = (await c.query(`SELECT id FROM activities WHERE chain_id = $1 AND status <> 'superseded'`, [r.chain_id])).rows[0];
      throw new ConflictException({ message: 'A newer version exists', code: 'activity_superseded', currentId: current?.id });
    }
    if (r.status === 'voided') throw new ConflictException({ message: 'Activity was voided', code: 'activity_voided' });
    return r;
  }

  private async insertVersion(
    c: PoolClient,
    actor: Actor,
    tenant: TenantContext,
    parcelId: string,
    input: CreateActivityInput,
    v: { id: string; chainId: string; version: number; supersedesId: string | null; reason: string | null },
  ) {
    const parcel = (
      await c.query(
        `SELECT p.id, p.status, b.area_m2 FROM parcels p JOIN parcel_boundary_versions b ON b.id = p.current_boundary_version_id
         WHERE p.id = $1 AND p.org_id = $2`,
        [parcelId, tenant.orgId],
      )
    ).rows[0];
    if (!parcel) throw new NotFoundException({ message: 'Parcel not found', code: 'parcel_not_found' });
    if (parcel.status !== 'active') throw new ConflictException({ message: 'Parcel is archived', code: 'parcel_archived' });

    // Crop: the one given, or the parcel's only crop active on that day.
    let cropSeasonId = input.cropSeasonId ?? null;
    if (cropSeasonId) {
      const s = (await c.query('SELECT 1 FROM crop_seasons WHERE id = $1 AND parcel_id = $2 AND org_id = $3', [cropSeasonId, parcelId, tenant.orgId])).rows[0];
      if (!s) throw new UnprocessableEntityException({ message: 'That crop is not on this parcel', code: 'crop_not_on_parcel' });
    } else {
      const day = athensDay(input.startedAt);
      const s = await c.query(
        `SELECT id FROM crop_seasons WHERE parcel_id = $1 AND status <> 'cancelled'
           AND start_date <= $2::date AND (end_date IS NULL OR end_date >= $2::date)`,
        [parcelId, day],
      );
      if (s.rowCount === 1) cropSeasonId = s.rows[0].id;
    }

    if (input.responsibleUserId) {
      const m = await c.query(
        `SELECT 1 FROM memberships WHERE org_id = $1 AND user_id = $2 AND status = 'active'`,
        [tenant.orgId, input.responsibleUserId],
      );
      if (!m.rowCount) throw new UnprocessableEntityException({ message: 'Responsible person is not a member', code: 'not_a_member' });
    }

    // What was treated.
    let areaGeom: string | null = null;
    let areaM2 = Number(parcel.area_m2);
    let plantIds: string[] = [];
    if (input.target === 'area') {
      const r = (
        await c.query(
          `WITH clip AS (
             SELECT ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Intersection(b.geom, ST_SetSRID(ST_GeomFromGeoJSON($2), 4326))), 3)) AS g
             FROM parcels p JOIN parcel_boundary_versions b ON b.id = p.current_boundary_version_id WHERE p.id = $1)
           SELECT g, CASE WHEN ST_IsEmpty(g) THEN 0 ELSE ST_Area(g::geography) END AS m2 FROM clip`,
          [parcelId, JSON.stringify(input.area)],
        )
      ).rows[0];
      if (!r || Number(r.m2) < 1) {
        throw new UnprocessableEntityException({ message: 'The area is outside the parcel', code: 'area_outside_parcel' });
      }
      areaGeom = r.g;
      areaM2 = Math.round(Number(r.m2) * 100) / 100;
    } else if (input.target === 'trees') {
      plantIds = [...new Set(input.plantIds ?? [])];
      const ok = Number(
        (
          await c.query(`SELECT count(*) FROM plants WHERE id = ANY($1) AND parcel_id = $2 AND status = 'active'`, [plantIds, parcelId])
        ).rows[0].count,
      );
      if (ok !== plantIds.length) {
        throw new UnprocessableEntityException({ message: 'Some trees are not active trees of this parcel', code: 'plants_not_on_parcel' });
      }
      areaM2 = 0;
    }

    // Products, with a snapshot of how they are defined today.
    const productIds = [...new Set(input.products.map((l) => l.productId))];
    const products = new Map<string, Record<string, any>>();
    if (productIds.length) {
      const { rows } = await c.query(`SELECT * FROM products WHERE id = ANY($1) AND org_id = $2 AND status = 'active'`, [productIds, tenant.orgId]);
      for (const p of rows) products.set(p.id, p);
      if (products.size !== productIds.length) {
        throw new UnprocessableEntityException({ message: 'Unknown or archived product', code: 'product_not_found' });
      }
    }

    await c
      .query(
        `INSERT INTO activities (id, chain_id, version, supersedes_id, org_id, parcel_id, crop_season_id, type, custom_type,
           started_at, ended_at, target, area_geom, area_m2, plant_count, responsible_user_id, performed_by, cost_minor,
           weather, weather_source, harvest_quantity, harvest_unit, harvest_quality, notes, correction_reason, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26)`,
        [
          v.id,
          v.chainId,
          v.version,
          v.supersedesId,
          tenant.orgId,
          parcelId,
          cropSeasonId,
          input.type,
          input.type === 'other' ? input.customType : input.customType || null,
          input.startedAt,
          input.endedAt ?? null,
          input.target,
          areaGeom,
          areaM2,
          plantIds.length,
          input.responsibleUserId ?? null,
          input.performedBy || null,
          toMinor(input.cost),
          input.weather && Object.keys(input.weather).length ? JSON.stringify(input.weather) : null,
          input.weather && Object.keys(input.weather).length ? 'manual' : null,
          input.harvestQuantity ?? null,
          input.harvestUnit ?? null,
          input.harvestQuality || null,
          input.notes || null,
          v.reason,
          actor.userId,
        ],
      )
      .catch((e) => mapPgError(e));

    if (input.products.length) {
      const L = input.products;
      const snap = L.map((l) => products.get(l.productId)!);
      await c.query(
        `INSERT INTO activity_products (org_id, activity_id, product_id, position, quantity, unit, rate, rate_unit, cost_minor,
           product_name, product_kind, active_ingredient, authorization_number, phi_days, reentry_hours)
         SELECT $1, $2, u.product_id, u.pos, u.quantity, u.unit, u.rate, u.rate_unit, u.cost_minor,
                u.name, u.kind, u.ai, u.auth, u.phi, u.rei
         FROM unnest($3::uuid[], $4::int[], $5::numeric[], $6::text[], $7::numeric[], $8::text[], $9::bigint[],
                     $10::text[], $11::text[], $12::text[], $13::text[], $14::int[], $15::int[])
           AS u(product_id, pos, quantity, unit, rate, rate_unit, cost_minor, name, kind, ai, auth, phi, rei)`,
        [
          tenant.orgId,
          v.id,
          L.map((l) => l.productId),
          L.map((_, i) => i + 1),
          L.map((l) => l.quantity),
          L.map((l) => l.unit),
          L.map((l) => l.rate ?? null),
          L.map((l) => l.rateUnit ?? null),
          L.map((l) => toMinor(l.cost)),
          snap.map((p) => p.name),
          snap.map((p) => p.kind),
          snap.map((p) => p.active_ingredient),
          snap.map((p) => p.authorization_number),
          snap.map((p) => p.phi_days),
          snap.map((p) => p.reentry_hours),
        ],
      );
    }
    if (plantIds.length) {
      await c.query(
        `INSERT INTO activity_plants (activity_id, plant_id, org_id) SELECT $1, unnest($2::uuid[]), $3`,
        [v.id, plantIds, tenant.orgId],
      );
    }
  }

  /**
   * Safety warnings, computed from the live records:
   * - a harvest inside the pre-harvest interval of a plant protection product used on the parcel
   * - plant protection product without an authorization number
   */
  private async warnings(c: PoolClient, a: Record<string, any>) {
    const out: { code: string; [k: string]: unknown }[] = [];
    const lines = (await c.query('SELECT * FROM activity_products WHERE activity_id = $1', [a.id])).rows;
    if (PROTECTION_TYPES.includes(a.type)) {
      for (const l of lines) {
        if (l.product_kind === 'crop_protection' && !l.authorization_number) {
          out.push({ code: 'missing_authorization', productName: l.product_name });
        }
      }
    }
    if (a.type === 'harvesting') {
      const day = athensDay(a.started_at);
      const { rows } = await c.query(
        `SELECT x.id, x.started_at, ap.product_name, ap.phi_days
         FROM activities x JOIN activity_products ap ON ap.activity_id = x.id
         WHERE x.parcel_id = $1 AND x.status = 'recorded' AND x.id <> $2 AND ap.phi_days > 0
           AND x.started_at <= $3 AND x.started_at > $3::timestamptz - interval '366 days'
           AND ($4::uuid IS NULL OR x.crop_season_id IS NULL OR x.crop_season_id = $4)`,
        [a.parcel_id, a.id, a.started_at, a.crop_season_id],
      );
      for (const r of rows) {
        const until = addDays(athensDay(r.started_at), r.phi_days);
        if (until > day) {
          out.push({ code: 'phi_not_elapsed', productName: r.product_name, appliedOn: athensDay(r.started_at), until, activityId: r.id });
        }
      }
    }
    return out;
  }
}

export function toAttachment(r: Record<string, any>) {
  return {
    id: r.id,
    kind: r.kind as 'photo' | 'document',
    fileName: r.file_name,
    contentType: r.content_type,
    sizeBytes: Number(r.size_bytes),
    caption: r.caption,
    createdAt: r.created_at,
    createdBy: r.by_name,
  };
}
