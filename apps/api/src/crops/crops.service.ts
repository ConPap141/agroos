import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  CreateCropCategoryInput,
  CreateCropSeasonInput,
  CreateCropVarietyInput,
  EndCropSeasonInput,
  UpdateCropSeasonInput,
} from '@agroos/shared';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { mapPgError } from '../common/pg-errors';
import { DbService } from '../db/db.service';

/** Rounding tolerance between the user's unit and m² (matches the database check). */
const AREA_TOLERANCE = 1.005;

export const SEASON_SELECT = `
  SELECT s.*, v.species_el, v.species_en, v.variety_name, v.scientific_name,
         c.id AS category_id, c.key AS category_key, c.name_el AS category_el, c.name_en AS category_en,
         p.name AS parcel_name, f.name AS farm_name
  FROM crop_seasons s
  JOIN crop_varieties v ON v.id = s.variety_id
  JOIN crop_categories c ON c.id = v.category_id
  JOIN parcels p ON p.id = s.parcel_id
  JOIN farms f ON f.id = p.farm_id`;

export function toSeason(r: Record<string, any>) {
  const num = (x: unknown) => (x === null || x === undefined ? null : Number(x));
  return {
    id: r.id,
    parcelId: r.parcel_id,
    parcelName: r.parcel_name,
    farmName: r.farm_name,
    variety: {
      id: r.variety_id,
      speciesEl: r.species_el,
      speciesEn: r.species_en,
      varietyName: r.variety_name,
      scientificName: r.scientific_name,
    },
    category: { id: r.category_id, key: r.category_key, nameEl: r.category_el, nameEn: r.category_en },
    cultivationModel: r.cultivation_model,
    startDate: r.start_date,
    endDate: r.end_date,
    productionSeason: r.production_season,
    cultivatedAreaM2: Number(r.cultivated_area_m2),
    plantingDensity: num(r.planting_density),
    densityUnit: r.density_unit,
    rowSpacingM: num(r.row_spacing_m),
    plantSpacingM: num(r.plant_spacing_m),
    irrigationMethod: r.irrigation_method,
    soil: r.soil,
    notes: r.notes,
    status: r.status,
    endReason: r.end_reason,
    createdAt: r.created_at,
  };
}

/** Dates come back from pg as Date objects at local midnight; keep them as YYYY-MM-DD. */
function isoDay(d: unknown): string | null {
  if (d === null || d === undefined) return null;
  if (typeof d === 'string') return d.slice(0, 10);
  const x = d as Date;
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

@Injectable()
export class CropsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  // ---------- catalogue ----------

  catalog(userId: string, tenant: TenantContext) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const cats = (await c.query(`SELECT * FROM crop_categories ORDER BY sort_order, name_en`)).rows;
      const vars = (await c.query(`SELECT * FROM crop_varieties ORDER BY species_el, variety_name NULLS FIRST`)).rows;
      return cats.map((cat) => ({
        id: cat.id,
        key: cat.key,
        nameEl: cat.name_el,
        nameEn: cat.name_en,
        cultivationModel: cat.cultivation_model,
        isPerennial: cat.is_perennial,
        custom: cat.org_id !== null,
        varieties: vars
          .filter((v) => v.category_id === cat.id)
          .map((v) => ({
            id: v.id,
            speciesEl: v.species_el,
            speciesEn: v.species_en,
            scientificName: v.scientific_name,
            varietyName: v.variety_name,
            custom: v.org_id !== null,
          })),
      }));
    });
  }

  createCategory(actor: Actor, tenant: TenantContext, input: CreateCropCategoryInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const key = `custom_${randomBytes(4).toString('hex')}`;
      const { rows } = await c.query(
        `INSERT INTO crop_categories (org_id, key, name_el, name_en, cultivation_model, is_perennial, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, 500) RETURNING id, key`,
        [tenant.orgId, key, input.nameEl, input.nameEn, input.cultivationModel, input.isPerennial],
      );
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'crop_category', entityId: rows[0].id, action: 'created', after: input });
      return { id: rows[0].id, key: rows[0].key, ...input };
    });
  }

  createVariety(actor: Actor, tenant: TenantContext, input: CreateCropVarietyInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const cat = (await c.query('SELECT id FROM crop_categories WHERE id = $1', [input.categoryId])).rows[0];
      if (!cat) throw new NotFoundException({ message: 'Crop category not found', code: 'category_not_found' });
      const { rows } = await c
        .query(
          `INSERT INTO crop_varieties (org_id, category_id, species_el, species_en, scientific_name, variety_name, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [tenant.orgId, input.categoryId, input.speciesEl, input.speciesEn, input.scientificName ?? null, input.varietyName ?? null, actor.userId],
        )
        .catch((e) => mapPgError(e, 'variety_exists'));
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'crop_variety', entityId: rows[0].id, action: 'created', after: input });
      return { id: rows[0].id, ...input };
    });
  }

  // ---------- crop seasons ----------

  forParcel(userId: string, tenant: TenantContext, parcelId: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const parcelArea = await this.parcelArea(c, tenant.orgId, parcelId);
      const { rows } = await c.query(
        `${SEASON_SELECT} WHERE s.parcel_id = $1 AND s.status <> 'cancelled' ORDER BY s.start_date DESC, s.created_at DESC`,
        [parcelId],
      );
      const seasons = rows.map(toSeason);
      const current = seasons.filter((s) => s.status === 'active');
      const cultivatedNowM2 = current.reduce((sum, s) => sum + s.cultivatedAreaM2, 0);
      return {
        parcelAreaM2: parcelArea,
        cultivatedNowM2,
        availableNowM2: Math.max(0, Math.round((parcelArea - cultivatedNowM2) * 100) / 100),
        current,
        history: seasons.filter((s) => s.status === 'ended'),
      };
    });
  }

  list(userId: string, tenant: TenantContext, status: 'active' | 'ended') {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { rows } = await c.query(
        `${SEASON_SELECT} WHERE s.org_id = $1 AND s.status = $2 AND p.status = 'active'
         ORDER BY c.sort_order, v.species_el, p.name LIMIT 2000`,
        [tenant.orgId, status],
      );
      return rows.map(toSeason);
    });
  }

  /** Crop distribution of the organization's active parcels, for dashboards. */
  summary(userId: string, tenant: TenantContext) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const total = Number(
        (
          await c.query(
            `SELECT coalesce(sum(v.area_m2), 0) AS a FROM parcels p
             JOIN parcel_boundary_versions v ON v.id = p.current_boundary_version_id
             WHERE p.org_id = $1 AND p.status = 'active'`,
            [tenant.orgId],
          )
        ).rows[0].a,
      );
      const { rows } = await c.query(
        `SELECT c.key, c.name_el, c.name_en, v.species_el, v.species_en, v.variety_name,
                sum(s.cultivated_area_m2) AS area_m2, count(DISTINCT s.parcel_id) AS parcels
         FROM crop_seasons s
         JOIN parcels p ON p.id = s.parcel_id AND p.status = 'active'
         JOIN crop_varieties v ON v.id = s.variety_id
         JOIN crop_categories c ON c.id = v.category_id
         WHERE s.org_id = $1 AND s.status = 'active'
         GROUP BY c.key, c.name_el, c.name_en, c.sort_order, v.species_el, v.species_en, v.variety_name
         ORDER BY c.sort_order, area_m2 DESC`,
        [tenant.orgId],
      );
      const byCategory = new Map<string, { key: string; nameEl: string; nameEn: string; areaM2: number; parcels: number }>();
      for (const r of rows) {
        const cur = byCategory.get(r.key) ?? { key: r.key, nameEl: r.name_el, nameEn: r.name_en, areaM2: 0, parcels: 0 };
        cur.areaM2 += Number(r.area_m2);
        cur.parcels += Number(r.parcels);
        byCategory.set(r.key, cur);
      }
      const cultivated = rows.reduce((s, r) => s + Number(r.area_m2), 0);
      return {
        totalParcelAreaM2: total,
        cultivatedM2: cultivated,
        uncultivatedM2: Math.max(0, total - cultivated),
        byCategory: [...byCategory.values()].sort((a, b) => b.areaM2 - a.areaM2),
        byVariety: rows.map((r) => ({
          categoryKey: r.key,
          speciesEl: r.species_el,
          speciesEn: r.species_en,
          varietyName: r.variety_name,
          areaM2: Number(r.area_m2),
          parcels: Number(r.parcels),
        })),
      };
    });
  }

  create(actor: Actor, tenant: TenantContext, parcelId: string, input: CreateCropSeasonInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const parcel = (await c.query(`SELECT status FROM parcels WHERE id = $1 AND org_id = $2 FOR UPDATE`, [parcelId, tenant.orgId])).rows[0];
      if (!parcel) throw new NotFoundException({ message: 'Parcel not found', code: 'parcel_not_found' });
      if (parcel.status !== 'active') throw new ConflictException({ message: 'Parcel is archived', code: 'parcel_archived' });

      const variety = (
        await c.query(
          `SELECT v.id, c.cultivation_model FROM crop_varieties v JOIN crop_categories c ON c.id = v.category_id WHERE v.id = $1`,
          [input.varietyId],
        )
      ).rows[0];
      if (!variety) throw new NotFoundException({ message: 'Crop variety not found', code: 'variety_not_found' });

      await this.assertAreaFits(c, tenant.orgId, parcelId, input.startDate, null, input.cultivatedAreaM2);

      const { rows } = await c
        .query(
          `INSERT INTO crop_seasons
             (org_id, parcel_id, variety_id, cultivation_model, start_date, production_season, cultivated_area_m2,
              planting_density, density_unit, row_spacing_m, plant_spacing_m, irrigation_method, soil, notes, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
          [
            tenant.orgId,
            parcelId,
            input.varietyId,
            input.cultivationModel ?? variety.cultivation_model,
            input.startDate,
            input.productionSeason ?? null,
            input.cultivatedAreaM2,
            input.plantingDensity ?? null,
            input.densityUnit ?? null,
            input.rowSpacingM ?? null,
            input.plantSpacingM ?? null,
            input.irrigationMethod,
            JSON.stringify(input.soil ?? {}),
            input.notes ?? null,
            actor.userId,
          ],
        )
        .catch((e) => this.mapAreaError(e));
      const season = toSeason((await c.query(`${SEASON_SELECT} WHERE s.id = $1`, [rows[0].id])).rows[0]);
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'crop_season', entityId: season.id, action: 'created', after: season });
      return season;
    });
  }

  update(actor: Actor, tenant: TenantContext, seasonId: string, input: UpdateCropSeasonInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const before = await this.requireSeason(c, tenant.orgId, seasonId);
      if (before.status === 'cancelled') throw new ConflictException({ message: 'Crop entry was cancelled', code: 'season_cancelled' });

      const density = input.plantingDensity !== undefined ? input.plantingDensity : before.plantingDensity;
      const unit = input.densityUnit !== undefined ? input.densityUnit : before.densityUnit;
      if ((density === null) !== (unit === null)) {
        throw new UnprocessableEntityException({ message: 'plantingDensity and densityUnit go together', code: 'validation_failed' });
      }
      const start = input.startDate ?? isoDay(before.startDate)!;
      const end = isoDay(before.endDate);
      if (end && start >= end) throw new UnprocessableEntityException({ message: 'Start must be before end', code: 'invalid_dates' });
      if (input.cultivatedAreaM2 !== undefined || input.startDate !== undefined) {
        await this.assertAreaFits(c, tenant.orgId, before.parcelId, start, end, input.cultivatedAreaM2 ?? before.cultivatedAreaM2, seasonId);
      }

      const cols: Record<string, string> = {
        startDate: 'start_date',
        productionSeason: 'production_season',
        cultivatedAreaM2: 'cultivated_area_m2',
        plantingDensity: 'planting_density',
        densityUnit: 'density_unit',
        rowSpacingM: 'row_spacing_m',
        plantSpacingM: 'plant_spacing_m',
        irrigationMethod: 'irrigation_method',
        soil: 'soil',
        notes: 'notes',
      };
      const sets: string[] = [];
      const params: unknown[] = [seasonId];
      for (const [k, col] of Object.entries(cols)) {
        const v = (input as Record<string, unknown>)[k];
        if (v !== undefined) {
          params.push(k === 'soil' ? JSON.stringify(v) : v);
          sets.push(`${col} = $${params.length}`);
        }
      }
      await c.query(`UPDATE crop_seasons SET ${sets.join(', ')} WHERE id = $1`, params).catch((e) => this.mapAreaError(e));
      const after = toSeason((await c.query(`${SEASON_SELECT} WHERE s.id = $1`, [seasonId])).rows[0]);
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'crop_season', entityId: seasonId, action: 'updated', before, after });
      return after;
    });
  }

  /** Ends a crop (harvested, removed, replanted) or cancels an entry made by mistake. Nothing is deleted. */
  end(actor: Actor, tenant: TenantContext, seasonId: string, input: EndCropSeasonInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const before = await this.requireSeason(c, tenant.orgId, seasonId);
      if (before.status !== 'active') throw new ConflictException({ message: 'Crop is not active', code: 'season_not_active' });
      if (input.outcome === 'ended' && input.endDate <= isoDay(before.startDate)!) {
        throw new UnprocessableEntityException({ message: 'End date must be after the start date', code: 'invalid_dates' });
      }
      await c.query(
        `UPDATE crop_seasons SET status = $2, end_date = $3, end_reason = $4 WHERE id = $1`,
        [seasonId, input.outcome, input.outcome === 'ended' ? input.endDate : null, input.reason ?? null],
      );
      const after = toSeason((await c.query(`${SEASON_SELECT} WHERE s.id = $1`, [seasonId])).rows[0]);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'crop_season',
        entityId: seasonId,
        action: input.outcome,
        before: { status: before.status },
        after: { status: after.status, endDate: after.endDate, reason: after.endReason },
      });
      return after;
    });
  }

  // ---------- helpers ----------

  /**
   * Explains, before saving, whether the crop fits: the parcel area minus the
   * largest area already cultivated at any time during the new crop's period.
   */
  private async assertAreaFits(
    c: PoolClient,
    orgId: string,
    parcelId: string,
    start: string,
    end: string | null,
    areaM2: number,
    excludeId?: string,
  ) {
    const parcelArea = await this.parcelArea(c, orgId, parcelId);
    const { rows } = await c.query(
      `WITH others AS (
         SELECT start_date, end_date, cultivated_area_m2 FROM crop_seasons
         WHERE parcel_id = $1 AND status <> 'cancelled' AND id IS DISTINCT FROM $4::uuid
           AND start_date < coalesce($3::date, 'infinity') AND (end_date IS NULL OR end_date > $2::date)
       ),
       points AS (SELECT $2::date AS d UNION SELECT start_date FROM others WHERE start_date > $2::date)
       SELECT coalesce(max(t.total), 0) AS occupied FROM (
         SELECT p.d, sum(o.cultivated_area_m2) AS total FROM points p
         JOIN others o ON o.start_date <= p.d AND (o.end_date IS NULL OR o.end_date > p.d)
         GROUP BY p.d
       ) t`,
      [parcelId, start, end, excludeId ?? null],
    );
    const occupied = Number(rows[0].occupied);
    const available = Math.max(0, parcelArea - occupied);
    if (areaM2 + occupied > parcelArea * AREA_TOLERANCE) {
      throw new UnprocessableEntityException({
        message: 'The crops on this parcel would cover more than its area',
        code: 'area_exceeds_parcel',
        parcelAreaM2: parcelArea,
        occupiedM2: occupied,
        availableM2: Math.round(available * 100) / 100,
      });
    }
  }

  private mapAreaError(e: unknown): never {
    const err = e as { code?: string; message?: string };
    if (err?.code === '23514' && err.message?.includes('area_exceeds_parcel')) {
      throw new UnprocessableEntityException({ message: 'The crops on this parcel would cover more than its area', code: 'area_exceeds_parcel' });
    }
    return mapPgError(e);
  }

  private async parcelArea(c: PoolClient, orgId: string, parcelId: string): Promise<number> {
    const r = (
      await c.query(
        `SELECT v.area_m2 FROM parcels p JOIN parcel_boundary_versions v ON v.id = p.current_boundary_version_id
         WHERE p.id = $1 AND p.org_id = $2`,
        [parcelId, orgId],
      )
    ).rows[0];
    if (!r) throw new NotFoundException({ message: 'Parcel not found', code: 'parcel_not_found' });
    return Number(r.area_m2);
  }

  private async requireSeason(c: PoolClient, orgId: string, seasonId: string) {
    const r = (await c.query(`${SEASON_SELECT} WHERE s.id = $1 AND s.org_id = $2 FOR UPDATE OF s`, [seasonId, orgId])).rows[0];
    if (!r) throw new NotFoundException({ message: 'Crop not found', code: 'season_not_found' });
    return toSeason(r);
  }
}
