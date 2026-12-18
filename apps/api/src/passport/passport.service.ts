import { Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { PASSPORT_SECTIONS, type PassportSection, type Permission } from '@agroos/shared';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { DbService } from '../db/db.service';
import { recentPhotos } from '../activities/attachments.service';
import { DocumentsService } from '../documents/documents.service';

/** Most entries a passport timeline returns (newest first). */
export const TIMELINE_LIMIT = 300;
/** Most tree positions a passport returns. */
export const TREE_POSITION_LIMIT = 25_000;

const num = (x: unknown) => (x === null || x === undefined ? null : Number(x));
const athensDay = (d: Date | string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens' }).format(new Date(d));
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** What a member may see follows their role's permissions. */
export function sectionsForMember(permissions: ReadonlySet<Permission>): PassportSection[] {
  const out: PassportSection[] = [];
  if (permissions.has('parcel:read')) out.push('location', 'cadastre', 'notes', 'timeline');
  if (permissions.has('crop:read')) out.push('crops');
  if (permissions.has('plant:read')) out.push('trees', 'tree_positions');
  if (permissions.has('activity:read')) out.push('activities', 'production', 'costs');
  if (permissions.has('document:read')) out.push('documents');
  return PASSPORT_SECTIONS.filter((s) => out.includes(s));
}

export interface TimelineEntry {
  type: string;
  day: string;
  at: string;
  data: Record<string, unknown>;
}

/**
 * The Digital Field Passport is a read model: it is assembled from the live records
 * (parcel, boundary versions, cadastral links, crop seasons, trees, tree history) on every
 * request. Nothing is copied, so the passport can never disagree with the source data.
 * Sections not in `sections` are not queried at all, so withheld data never leaves the database.
 */
@Injectable()
export class PassportService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  forMember(userId: string, tenant: TenantContext, parcelId: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, (c) =>
      this.build(c, tenant.orgId, parcelId, sectionsForMember(tenant.permissions), tenant.permissions.has('document:sensitive')),
    );
  }

  /** A share opened by its recipient. Not found unless the share is live and addressed to them. */
  forRecipient(actor: Actor, shareId: string) {
    return this.db.tx({ userId: actor.userId }, async (c) => {
      const share = (await c.query('SELECT * FROM app_open_share($1)', [shareId])).rows[0];
      if (!share) throw new NotFoundException({ message: 'Share not found', code: 'share_not_found' });
      // Read the owner organization's records for this one parcel, limited to the shared sections.
      await this.db.setOrg(c, share.org_id);
      const passport = await this.build(c, share.org_id, share.parcel_id, share.sections);
      await this.audit.record(c, actor, {
        orgId: share.org_id,
        entityType: 'passport_share',
        entityId: shareId,
        action: 'viewed',
      });
      return {
        ...passport,
        share: { id: shareId, sharedBy: share.shared_by, message: share.message, expiresAt: share.expires_at },
      };
    });
  }

  /** `sensitiveDocuments`: include ownership, cadastral and invoice documents (members with that permission only; never recipients). */
  async build(c: PoolClient, orgId: string, parcelId: string, sections: readonly string[], sensitiveDocuments = false) {
    const has = (s: PassportSection) => sections.includes(s);
    const p = (
      await c.query(
        `SELECT p.id, p.code, p.name, p.notes, p.status, p.created_at, p.updated_at, f.name AS farm_name,
                o.name AS org_name, v.id AS boundary_id, v.version, v.area_m2, v.perimeter_m, v.source,
                v.accuracy_m, v.verification_status, v.created_at AS boundary_at
         FROM parcels p
         JOIN farms f ON f.id = p.farm_id
         JOIN organizations o ON o.id = p.org_id
         JOIN parcel_boundary_versions v ON v.id = p.current_boundary_version_id
         WHERE p.id = $1 AND p.org_id = $2`,
        [parcelId, orgId],
      )
    ).rows[0];
    if (!p) throw new NotFoundException({ message: 'Parcel not found', code: 'parcel_not_found' });

    const included = PASSPORT_SECTIONS.filter((s) => has(s));
    return {
      generatedAt: new Date().toISOString(),
      sections: included,
      organization: { name: p.org_name },
      parcel: {
        id: p.id,
        code: p.code,
        name: p.name,
        farmName: p.farm_name,
        status: p.status,
        areaM2: Number(p.area_m2),
        perimeterM: Number(p.perimeter_m),
        createdAt: p.created_at,
        updatedAt: p.updated_at,
      },
      notes: has('notes') ? (p.notes ?? null) : undefined,
      location: has('location') ? await this.location(c, p.boundary_id) : undefined,
      cadastre: has('cadastre') ? await this.cadastre(c, parcelId, p) : undefined,
      crops: has('crops') ? await this.crops(c, parcelId, Number(p.area_m2), has('notes')) : undefined,
      trees: has('trees') ? await this.trees(c, parcelId) : undefined,
      treePositions: has('tree_positions') ? await this.treePositions(c, parcelId) : undefined,
      activities: has('activities') ? await this.activities(c, parcelId, has('notes')) : undefined,
      production: has('production') ? await this.production(c, parcelId) : undefined,
      costs: has('costs') ? await this.costs(c, parcelId) : undefined,
      documents: has('documents') ? await DocumentsService.forPassport(c, orgId, parcelId, sensitiveDocuments) : undefined,
      timeline: has('timeline') ? await this.timeline(c, parcelId, p, has) : undefined,
    };
  }

  /** Recorded work: latest activities, active pre-harvest intervals, counts by type, recent photos. */
  private async activities(c: PoolClient, parcelId: string, withNotes: boolean) {
    const { rows } = await c.query(
      `SELECT a.*, v.species_el, v.species_en, v.variety_name,
              (SELECT count(*) FROM attachments t WHERE t.entity_type = 'activity' AND t.entity_id = a.chain_id
                 AND t.status = 'active' AND t.kind = 'photo') AS photo_count
       FROM activities a
       LEFT JOIN crop_seasons s ON s.id = a.crop_season_id LEFT JOIN crop_varieties v ON v.id = s.variety_id
       WHERE a.parcel_id = $1 AND a.status = 'recorded' ORDER BY a.started_at DESC LIMIT 20`,
      [parcelId],
    );
    const lines = rows.length
      ? (await c.query('SELECT * FROM activity_products WHERE activity_id = ANY($1) ORDER BY position', [rows.map((r) => r.id)])).rows
      : [];
    const byType = await c.query(
      `SELECT type, count(*) AS n, max(started_at) AS last FROM activities WHERE parcel_id = $1 AND status = 'recorded' GROUP BY type ORDER BY n DESC`,
      [parcelId],
    );
    const today = athensDay(new Date());
    const phi = await c.query(
      `SELECT a.id, a.started_at, ap.product_name, ap.authorization_number, ap.phi_days
       FROM activities a JOIN activity_products ap ON ap.activity_id = a.id
       WHERE a.parcel_id = $1 AND a.status = 'recorded' AND ap.phi_days > 0 AND a.started_at > now() - interval '366 days'`,
      [parcelId],
    );
    return {
      total: byType.rows.reduce((sum, r) => sum + Number(r.n), 0),
      byType: byType.rows.map((r) => ({ type: r.type, count: Number(r.n), last: r.last })),
      phiActive: phi.rows
        .map((r) => ({ activityId: r.id, productName: r.product_name, authorizationNumber: r.authorization_number, appliedOn: athensDay(r.started_at), until: addDays(athensDay(r.started_at), r.phi_days) }))
        .filter((x) => x.until > today)
        .sort((a, b) => b.until.localeCompare(a.until)),
      recent: rows.map((r) => ({
        id: r.id,
        type: r.type,
        customType: r.custom_type,
        startedAt: r.started_at,
        endedAt: r.ended_at,
        target: r.target,
        areaM2: Number(r.area_m2),
        plantCount: r.plant_count,
        crop: r.crop_season_id ? { speciesEl: r.species_el, speciesEn: r.species_en, varietyName: r.variety_name } : null,
        products: lines
          .filter((l) => l.activity_id === r.id)
          .map((l) => ({
            productName: l.product_name,
            productKind: l.product_kind,
            activeIngredient: l.active_ingredient,
            authorizationNumber: l.authorization_number,
            phiDays: l.phi_days,
            quantity: Number(l.quantity),
            unit: l.unit,
            rate: num(l.rate),
            rateUnit: l.rate_unit,
          })),
        weather: r.weather,
        harvest: r.harvest_unit ? { quantity: Number(r.harvest_quantity), unit: r.harvest_unit, quality: r.harvest_quality } : null,
        notes: withNotes ? r.notes : null,
        photoCount: Number(r.photo_count),
      })),
      photos: await recentPhotos(c, parcelId),
    };
  }

  /** Harvests per year and crop, plus each harvest. */
  private async production(c: PoolClient, parcelId: string) {
    const { rows } = await c.query(
      `SELECT a.id, a.started_at, a.harvest_quantity, a.harvest_unit, a.harvest_quality, a.plant_count, a.target,
              extract(year FROM a.started_at AT TIME ZONE 'Europe/Athens')::int AS year,
              v.species_el, v.species_en, v.variety_name
       FROM activities a LEFT JOIN crop_seasons s ON s.id = a.crop_season_id LEFT JOIN crop_varieties v ON v.id = s.variety_id
       WHERE a.parcel_id = $1 AND a.status = 'recorded' AND a.type = 'harvesting' AND a.harvest_unit IS NOT NULL
       ORDER BY a.started_at DESC`,
      [parcelId],
    );
    const trees = Number((await c.query(`SELECT count(*) FROM plants WHERE parcel_id = $1 AND status = 'active' AND review_status = 'confirmed'`, [parcelId])).rows[0].count);
    const groups = new Map<string, { year: number; speciesEl: string | null; speciesEn: string | null; varietyName: string | null; unit: string; quantity: number; harvests: number }>();
    for (const r of rows) {
      const key = `${r.year}|${r.species_el}|${r.variety_name}|${r.harvest_unit}`;
      const g = groups.get(key) ?? { year: r.year, speciesEl: r.species_el, speciesEn: r.species_en, varietyName: r.variety_name, unit: r.harvest_unit, quantity: 0, harvests: 0 };
      g.quantity += Number(r.harvest_quantity);
      g.harvests += 1;
      groups.set(key, g);
    }
    return {
      byYear: [...groups.values()].map((g) => ({
        ...g,
        quantity: Math.round(g.quantity * 1000) / 1000,
        // Average per registered tree, for weight units, when the parcel has a tree registry.
        perTree: trees > 0 && (g.unit === 'kg' || g.unit === 't') ? Math.round(((g.unit === 't' ? g.quantity * 1000 : g.quantity) / trees) * 10) / 10 : null,
      })),
      treeCount: trees,
      harvests: rows.slice(0, 50).map((r) => ({
        id: r.id,
        day: athensDay(r.started_at),
        quantity: Number(r.harvest_quantity),
        unit: r.harvest_unit,
        quality: r.harvest_quality,
        plantCount: r.target === 'trees' ? r.plant_count : null,
      })),
    };
  }

  /** Recorded costs per year: work (labour, machinery, contractors) and products. */
  private async costs(c: PoolClient, parcelId: string) {
    const { rows } = await c.query(
      `SELECT extract(year FROM a.started_at AT TIME ZONE 'Europe/Athens')::int AS year, a.type, a.currency,
              sum(coalesce(a.cost_minor, 0)) AS work,
              sum(coalesce((SELECT sum(ap.cost_minor) FROM activity_products ap WHERE ap.activity_id = a.id), 0)) AS products
       FROM activities a WHERE a.parcel_id = $1 AND a.status = 'recorded'
       GROUP BY 1, 2, 3 ORDER BY 1 DESC, 2`,
      [parcelId],
    );
    const years = new Map<string, { year: number; currency: string; workMinor: number; productsMinor: number; totalMinor: number; byType: { type: string; totalMinor: number }[] }>();
    for (const r of rows) {
      const key = `${r.year}|${r.currency}`;
      const y = years.get(key) ?? { year: r.year, currency: r.currency, workMinor: 0, productsMinor: 0, totalMinor: 0, byType: [] as { type: string; totalMinor: number }[] };
      const work = Number(r.work);
      const prod = Number(r.products);
      if (work + prod === 0) continue;
      y.workMinor += work;
      y.productsMinor += prod;
      y.totalMinor += work + prod;
      y.byType.push({ type: r.type, totalMinor: work + prod });
      years.set(key, y);
    }
    return { byYear: [...years.values()].map((y) => ({ ...y, byType: y.byType.sort((a, b) => b.totalMinor - a.totalMinor) })) };
  }

  private async location(c: PoolClient, boundaryId: string) {
    const r = (
      await c.query(
        `SELECT ST_AsGeoJSON(geom, 7)::json AS geometry,
                ST_X(ST_PointOnSurface(geom)) AS lon, ST_Y(ST_PointOnSurface(geom)) AS lat,
                ST_XMin(geom) AS x1, ST_YMin(geom) AS y1, ST_XMax(geom) AS x2, ST_YMax(geom) AS y2
         FROM parcel_boundary_versions WHERE id = $1`,
        [boundaryId],
      )
    ).rows[0];
    return {
      geometry: r.geometry,
      labelPoint: [Number(r.lon), Number(r.lat)] as [number, number],
      bbox: [Number(r.x1), Number(r.y1), Number(r.x2), Number(r.y2)] as [number, number, number, number],
    };
  }

  private async cadastre(c: PoolClient, parcelId: string, p: Record<string, any>) {
    const refs = await c.query(
      `SELECT r.national_ref, r.municipality, r.description, r.source, r.verification_status, l.valid_from
       FROM parcel_cadastral_links l JOIN cadastral_references r ON r.id = l.cadastral_ref_id
       WHERE l.parcel_id = $1 AND l.valid_to IS NULL ORDER BY r.national_ref`,
      [parcelId],
    );
    const versions = Number(
      (await c.query('SELECT count(*) FROM parcel_boundary_versions WHERE parcel_id = $1', [parcelId])).rows[0].count,
    );
    return {
      references: refs.rows.map((r) => ({
        nationalRef: r.national_ref,
        municipality: r.municipality,
        description: r.description,
        source: r.source,
        verificationStatus: r.verification_status,
        linkedSince: r.valid_from,
      })),
      boundary: {
        version: p.version,
        versionCount: versions,
        source: p.source,
        accuracyM: num(p.accuracy_m),
        verificationStatus: p.verification_status,
        updatedAt: p.boundary_at,
      },
    };
  }

  private async crops(c: PoolClient, parcelId: string, parcelAreaM2: number, withNotes: boolean) {
    const { rows } = await c.query(
      `SELECT s.*, v.species_el, v.species_en, v.variety_name, v.scientific_name,
              cat.name_el AS category_el, cat.name_en AS category_en
       FROM crop_seasons s
       JOIN crop_varieties v ON v.id = s.variety_id
       JOIN crop_categories cat ON cat.id = v.category_id
       WHERE s.parcel_id = $1 AND s.status <> 'cancelled'
       ORDER BY s.start_date DESC, s.created_at DESC`,
      [parcelId],
    );
    const seasons = rows.map((r) => ({
      id: r.id,
      speciesEl: r.species_el,
      speciesEn: r.species_en,
      varietyName: r.variety_name,
      scientificName: r.scientific_name,
      categoryEl: r.category_el,
      categoryEn: r.category_en,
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
      status: r.status,
      endReason: r.end_reason,
      notes: withNotes ? r.notes : null,
    }));
    const current = seasons.filter((s) => s.status === 'active');
    return {
      parcelAreaM2: parcelAreaM2,
      cultivatedNowM2: current.reduce((sum, s) => sum + s.cultivatedAreaM2, 0),
      current,
      history: seasons.filter((s) => s.status === 'ended'),
    };
  }

  private async trees(c: PoolClient, parcelId: string) {
    const totals = (
      await c.query(
        `SELECT count(*) FILTER (WHERE status = 'active') AS active,
                count(*) FILTER (WHERE status = 'removed') AS removed,
                count(*) FILTER (WHERE status = 'active' AND health_status = 'healthy') AS healthy,
                count(*) FILTER (WHERE status = 'active' AND health_status = 'attention') AS attention,
                count(*) FILTER (WHERE status = 'active' AND health_status = 'sick') AS sick,
                count(*) FILTER (WHERE status = 'active' AND health_status = 'dead') AS dead,
                count(*) FILTER (WHERE status = 'active' AND health_status = 'unknown') AS unknown,
                min(planting_date) FILTER (WHERE status = 'active') AS first_planted,
                max(planting_date) FILTER (WHERE status = 'active') AS last_planted,
                count(planting_date) FILTER (WHERE status = 'active') AS with_planting_date
         FROM plants WHERE parcel_id = $1 AND review_status = 'confirmed'`,
        [parcelId],
      )
    ).rows[0];
    const varieties = await c.query(
      `SELECT v.species_el, v.species_en, v.variety_name, count(*) AS n
       FROM plants pl LEFT JOIN crop_varieties v ON v.id = pl.variety_id
       WHERE pl.parcel_id = $1 AND pl.status = 'active' AND pl.review_status = 'confirmed'
       GROUP BY v.species_el, v.species_en, v.variety_name ORDER BY n DESC`,
      [parcelId],
    );
    const lastCheck = (
      await c.query(
        `SELECT max(e.recorded_on) AS d FROM plant_events e JOIN plants pl ON pl.id = e.plant_id
         WHERE pl.parcel_id = $1 AND e.type = 'health_check'`,
        [parcelId],
      )
    ).rows[0].d;
    return {
      total: Number(totals.active),
      removed: Number(totals.removed),
      health: {
        healthy: Number(totals.healthy),
        attention: Number(totals.attention),
        sick: Number(totals.sick),
        dead: Number(totals.dead),
        unknown: Number(totals.unknown),
      },
      varieties: varieties.rows.map((r) => ({
        speciesEl: r.species_el,
        speciesEn: r.species_en,
        varietyName: r.variety_name,
        count: Number(r.n),
      })),
      plantingDates: {
        first: totals.first_planted,
        last: totals.last_planted,
        recorded: Number(totals.with_planting_date),
      },
      lastHealthCheck: lastCheck,
    };
  }

  private async treePositions(c: PoolClient, parcelId: string) {
    const { rows } = await c.query(
      `SELECT id, code, health_status, round(ST_X(location)::numeric, 7) AS lon, round(ST_Y(location)::numeric, 7) AS lat
       FROM plants WHERE parcel_id = $1 AND status = 'active' AND review_status = 'confirmed'
       ORDER BY code LIMIT $2`,
      [parcelId, TREE_POSITION_LIMIT + 1],
    );
    return {
      type: 'FeatureCollection' as const,
      truncated: rows.length > TREE_POSITION_LIMIT,
      features: rows.slice(0, TREE_POSITION_LIMIT).map((r) => ({
        type: 'Feature' as const,
        id: r.id,
        properties: { id: r.id, code: r.code, health: r.health_status, parcelId },
        geometry: { type: 'Point' as const, coordinates: [Number(r.lon), Number(r.lat)] },
      })),
    };
  }

  /**
   * Chronological history, newest first. Only events from included sections appear.
   * Tree events are summarised per day (one line for 1,600 trees registered, not 1,600 lines).
   */
  private async timeline(c: PoolClient, parcelId: string, p: Record<string, any>, has: (s: PassportSection) => boolean) {
    const items: TimelineEntry[] = [];
    const day = (d: unknown) => (typeof d === 'string' ? d.slice(0, 10) : (d as Date).toISOString().slice(0, 10));
    const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d));

    items.push({ type: 'parcel_created', day: day(p.created_at), at: iso(p.created_at), data: { name: p.name } });

    if (has('location') || has('cadastre')) {
      const { rows } = await c.query(
        `SELECT version, area_m2, source, verification_status, created_at
         FROM parcel_boundary_versions WHERE parcel_id = $1 ORDER BY version`,
        [parcelId],
      );
      for (const r of rows) {
        items.push({
          type: r.version === 1 ? 'boundary_created' : 'boundary_changed',
          day: day(r.created_at),
          at: iso(r.created_at),
          data: { version: r.version, areaM2: Number(r.area_m2), source: r.source, verificationStatus: r.verification_status },
        });
      }
    }

    if (has('cadastre')) {
      const { rows } = await c.query(
        `SELECT r.national_ref, l.valid_from, l.valid_to, l.created_at
         FROM parcel_cadastral_links l JOIN cadastral_references r ON r.id = l.cadastral_ref_id
         WHERE l.parcel_id = $1`,
        [parcelId],
      );
      for (const r of rows) {
        items.push({ type: 'cadastre_linked', day: r.valid_from, at: iso(r.created_at), data: { nationalRef: r.national_ref } });
        if (r.valid_to) {
          items.push({ type: 'cadastre_ended', day: r.valid_to, at: `${r.valid_to}T23:59:59Z`, data: { nationalRef: r.national_ref } });
        }
      }
    }

    if (has('crops')) {
      const { rows } = await c.query(
        `SELECT s.start_date, s.end_date, s.status, s.end_reason, s.cultivated_area_m2, s.created_at,
                v.species_el, v.species_en, v.variety_name
         FROM crop_seasons s JOIN crop_varieties v ON v.id = s.variety_id
         WHERE s.parcel_id = $1 AND s.status <> 'cancelled'`,
        [parcelId],
      );
      for (const r of rows) {
        const crop = { speciesEl: r.species_el, speciesEn: r.species_en, varietyName: r.variety_name };
        items.push({
          type: 'crop_started',
          day: r.start_date,
          at: `${r.start_date}T00:00:00Z`,
          data: { ...crop, areaM2: Number(r.cultivated_area_m2) },
        });
        if (r.end_date) {
          items.push({ type: 'crop_ended', day: r.end_date, at: `${r.end_date}T23:59:59Z`, data: { ...crop, reason: r.end_reason } });
        }
      }
    }

    if (has('trees')) {
      const { rows } = await c.query(
        `SELECT e.type, e.recorded_on, e.health_status, count(*) AS n, max(e.created_at) AS at
         FROM plant_events e JOIN plants pl ON pl.id = e.plant_id
         WHERE pl.parcel_id = $1 AND pl.review_status = 'confirmed'
           AND e.type IN ('registered', 'health_check', 'moved', 'removed')
         GROUP BY e.type, e.recorded_on, e.health_status`,
        [parcelId],
      );
      const byDay = new Map<string, TimelineEntry & { data: { count: number; health: Record<string, number> } }>();
      for (const r of rows) {
        const key = `${r.type}|${r.recorded_on}`;
        let entry = byDay.get(key);
        if (!entry) {
          entry = { type: `trees_${r.type}`, day: r.recorded_on, at: iso(r.at), data: { count: 0, health: {} } };
          byDay.set(key, entry);
        }
        entry.data.count += Number(r.n);
        if (iso(r.at) > entry.at) entry.at = iso(r.at);
        if (r.type === 'health_check' && r.health_status) {
          entry.data.health[r.health_status] = (entry.data.health[r.health_status] ?? 0) + Number(r.n);
        }
      }
      items.push(...byDay.values());
    }

    // Newest first. Records made in the same moment (a parcel and its first boundary) keep
    // their natural order: the parcel is listed as the earliest.
    const rank = (x: TimelineEntry) => (x.type === 'parcel_created' ? 0 : x.type === 'boundary_created' ? 1 : 2);
    if (has('activities')) {
      const { rows } = await c.query(
        `SELECT a.id, a.type, a.custom_type, a.started_at, a.target, a.area_m2, a.plant_count, a.harvest_quantity, a.harvest_unit,
                coalesce(array_agg(ap.product_name ORDER BY ap.position) FILTER (WHERE ap.id IS NOT NULL), '{}') AS products
         FROM activities a LEFT JOIN activity_products ap ON ap.activity_id = a.id
         WHERE a.parcel_id = $1 AND a.status = 'recorded'
         GROUP BY a.id ORDER BY a.started_at DESC LIMIT $2`,
        [parcelId, TIMELINE_LIMIT],
      );
      for (const r of rows) {
        items.push({
          type: 'activity',
          day: athensDay(r.started_at),
          at: iso(r.started_at),
          data: {
            activityId: r.id,
            activityType: r.type,
            customType: r.custom_type,
            target: r.target,
            areaM2: Number(r.area_m2),
            plantCount: r.plant_count,
            products: r.products,
            harvest: r.harvest_unit ? { quantity: Number(r.harvest_quantity), unit: r.harvest_unit } : null,
          },
        });
      }
    }

    items.sort((a, b) => b.day.localeCompare(a.day) || b.at.localeCompare(a.at) || rank(b) - rank(a));
    return { truncated: items.length > TIMELINE_LIMIT, items: items.slice(0, TIMELINE_LIMIT) };
  }
}
