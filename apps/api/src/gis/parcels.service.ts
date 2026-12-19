import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import type {
  AddCadastralReferenceInput,
  CreateBoundaryVersionInput,
  CreateParcelInput,
  ImportParcelsInput,
  PolygonGeometry,
  UpdateParcelInput,
} from '@agroos/shared';
import { z } from 'zod';
import { ParcelQuerySchema } from '@agroos/shared';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { mapPgError } from '../common/pg-errors';
import { DbService } from '../db/db.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { ExportFeature, parseBoundaryFile, toGeoJson, toKml } from './formats';

type ParcelQuery = z.infer<typeof ParcelQuerySchema>;

/** Largest single parcel accepted: 5,000 ha. Larger shapes are almost always a drawing mistake. */
export const MAX_PARCEL_AREA_M2 = 50_000_000;

/** Overlaps smaller than this (m²) are treated as drawing noise at shared edges. */
const OVERLAP_TOLERANCE_M2 = 1;

export const PARCEL_SELECT = `
  SELECT p.id, p.farm_id, f.name AS farm_name, p.code, p.name, p.notes, p.status, p.created_at, p.updated_at,
         v.id AS boundary_id, v.version, v.area_m2, v.perimeter_m, v.source, v.accuracy_m, v.verification_status,
         ST_X(ST_PointOnSurface(v.geom)) AS label_lon, ST_Y(ST_PointOnSurface(v.geom)) AS label_lat,
         ST_XMin(v.geom) AS min_lon, ST_YMin(v.geom) AS min_lat, ST_XMax(v.geom) AS max_lon, ST_YMax(v.geom) AS max_lat
  FROM parcels p
  JOIN farms f ON f.id = p.farm_id
  JOIN parcel_boundary_versions v ON v.id = p.current_boundary_version_id`;

export function toParcel(r: Record<string, any>) {
  return {
    id: r.id,
    farmId: r.farm_id,
    farmName: r.farm_name,
    code: r.code,
    name: r.name,
    notes: r.notes,
    status: r.status,
    areaM2: Number(r.area_m2),
    perimeterM: Number(r.perimeter_m),
    boundary: {
      id: r.boundary_id,
      version: r.version,
      source: r.source,
      accuracyM: r.accuracy_m === null ? null : Number(r.accuracy_m),
      verificationStatus: r.verification_status,
    },
    labelPoint: [Number(r.label_lon), Number(r.label_lat)] as [number, number],
    bbox: [Number(r.min_lon), Number(r.min_lat), Number(r.max_lon), Number(r.max_lat)] as [number, number, number, number],
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

class Rollback<T> {
  constructor(readonly value: T) {}
}

@Injectable()
export class ParcelsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
  ) {}

  // ---------- queries ----------

  list(userId: string, tenant: TenantContext, q: ParcelQuery) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { where, params } = this.filters(tenant.orgId, q);
      const total = Number((await c.query(`SELECT count(*) FROM (${PARCEL_SELECT} WHERE ${where}) x`, params)).rows[0].count);
      params.push(q.limit, q.offset);
      const { rows } = await c.query(
        `${PARCEL_SELECT} WHERE ${where} ORDER BY lower(p.name), p.id LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      return { items: rows.map(toParcel), total };
    });
  }

  /** GeoJSON for the map. Viewport-bounded via bbox; geometry precision ~1 cm. */
  featureCollection(userId: string, tenant: TenantContext, q: ParcelQuery) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { where, params } = this.filters(tenant.orgId, q);
      params.push(Math.min(q.limit, 1000));
      const { rows } = await c.query(
        `SELECT p.id, p.name, p.code, p.farm_id, f.name AS farm_name, v.area_m2, v.verification_status,
                ST_AsGeoJSON(v.geom, 7)::json AS geometry
         FROM parcels p JOIN farms f ON f.id = p.farm_id
         JOIN parcel_boundary_versions v ON v.id = p.current_boundary_version_id
         WHERE ${where} ORDER BY p.id LIMIT $${params.length}`,
        params,
      );
      return {
        type: 'FeatureCollection' as const,
        features: rows.map((r) => ({
          type: 'Feature' as const,
          id: r.id,
          properties: {
            id: r.id,
            name: r.name,
            code: r.code,
            farmId: r.farm_id,
            farmName: r.farm_name,
            areaM2: Number(r.area_m2),
            verificationStatus: r.verification_status,
          },
          geometry: r.geometry,
        })),
      };
    });
  }

  get(userId: string, tenant: TenantContext, parcelId: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const r = (await c.query(`${PARCEL_SELECT} WHERE p.id = $1 AND p.org_id = $2`, [parcelId, tenant.orgId])).rows[0];
      if (!r) throw new NotFoundException({ message: 'Parcel not found', code: 'parcel_not_found' });
      const geom = (await c.query('SELECT ST_AsGeoJSON(geom, 7)::json AS g FROM parcel_boundary_versions WHERE id = $1', [r.boundary_id])).rows[0].g;
      return { ...toParcel(r), geometry: geom, cadastralReferences: await this.cadastralFor(c, parcelId) };
    });
  }

  versions(userId: string, tenant: TenantContext, parcelId: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      await this.requireParcel(c, tenant.orgId, parcelId);
      const { rows } = await c.query(
        `SELECT v.id, v.version, v.area_m2, v.perimeter_m, v.source, v.accuracy_m, v.verification_status, v.note,
                v.created_at, u.full_name, u.email, ST_AsGeoJSON(v.geom, 7)::json AS geometry,
                (v.id = p.current_boundary_version_id) AS is_current
         FROM parcel_boundary_versions v
         JOIN parcels p ON p.id = v.parcel_id
         LEFT JOIN users u ON u.id = v.created_by
         WHERE v.parcel_id = $1 ORDER BY v.version DESC`,
        [parcelId],
      );
      return rows.map((r) => ({
        id: r.id,
        version: r.version,
        isCurrent: r.is_current,
        areaM2: Number(r.area_m2),
        perimeterM: Number(r.perimeter_m),
        source: r.source,
        accuracyM: r.accuracy_m === null ? null : Number(r.accuracy_m),
        verificationStatus: r.verification_status,
        note: r.note,
        createdAt: r.created_at,
        createdBy: r.full_name || r.email,
        geometry: r.geometry,
      }));
    });
  }

  async export(userId: string, tenant: TenantContext, format: 'geojson' | 'kml', farmId?: string) {
    const features = await this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { rows } = await c.query(
        `SELECT p.id, p.name, p.code, f.name AS farm_name, v.area_m2, ST_AsGeoJSON(v.geom, 7)::json AS geometry
         FROM parcels p JOIN farms f ON f.id = p.farm_id
         JOIN parcel_boundary_versions v ON v.id = p.current_boundary_version_id
         WHERE p.org_id = $1 AND p.status = 'active' AND ($2::uuid IS NULL OR p.farm_id = $2)
         ORDER BY f.name, p.name`,
        [tenant.orgId, farmId ?? null],
      );
      return rows.map<ExportFeature>((r) => ({
        id: r.id,
        name: r.name,
        code: r.code,
        farmName: r.farm_name,
        areaM2: Number(r.area_m2),
        geometry: r.geometry,
      }));
    });
    return format === 'geojson' ? JSON.stringify(toGeoJson(features)) : toKml(features, 'AgroOS parcels');
  }

  // ---------- commands ----------

  create(actor: Actor, tenant: TenantContext, input: CreateParcelInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      await this.requireActiveFarm(c, tenant.orgId, input.farmId);
      await this.entitlements.assertWithinLimit(c, tenant.orgId, 'max_parcels', await this.activeParcelCount(c, tenant.orgId));
      const created = await this.insertParcel(c, actor, tenant.orgId, input);
      const overlaps = await this.overlaps(c, tenant.orgId, created.id);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'parcel',
        entityId: created.id,
        action: 'created',
        after: { name: input.name, code: input.code ?? null, farmId: input.farmId, areaM2: created.areaM2, source: input.source },
      });
      const r = (await c.query(`${PARCEL_SELECT} WHERE p.id = $1`, [created.id])).rows[0];
      return { ...toParcel(r), overlaps };
    });
  }

  update(actor: Actor, tenant: TenantContext, parcelId: string, input: UpdateParcelInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const before = await this.requireParcel(c, tenant.orgId, parcelId, true);
      if (input.farmId && input.farmId !== before.farm_id) await this.requireActiveFarm(c, tenant.orgId, input.farmId);
      if (input.status === 'active' && before.status === 'archived') {
        await this.entitlements.assertWithinLimit(c, tenant.orgId, 'max_parcels', await this.activeParcelCount(c, tenant.orgId));
      }
      const cols = { farmId: 'farm_id', name: 'name', code: 'code', notes: 'notes', status: 'status' } as const;
      const sets: string[] = [];
      const params: unknown[] = [parcelId];
      for (const [k, col] of Object.entries(cols) as [keyof UpdateParcelInput, string][]) {
        if (input[k] !== undefined) {
          params.push(input[k]);
          sets.push(`${col} = $${params.length}`);
        }
      }
      await c.query(`UPDATE parcels SET ${sets.join(', ')} WHERE id = $1`, params).catch((e) => mapPgError(e, 'parcel_code_taken'));
      const after = toParcel((await c.query(`${PARCEL_SELECT} WHERE p.id = $1`, [parcelId])).rows[0]);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'parcel',
        entityId: parcelId,
        action: input.status === 'archived' ? 'archived' : 'updated',
        before: { farmId: before.farm_id, name: before.name, code: before.code, notes: before.notes, status: before.status },
        after: { farmId: after.farmId, name: after.name, code: after.code, notes: after.notes, status: after.status },
      });
      return after;
    });
  }

  /**
   * Permanently removes a parcel created by mistake. Only a parcel with nothing recorded on it
   * (no trees, crops, activities, tasks, documents...) can go; any other parcel must be archived.
   * The audit log keeps a record of the deleted parcel.
   */
  remove(actor: Actor, tenant: TenantContext, parcelId: string) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const before = await this.requireParcel(c, tenant.orgId, parcelId, true);
      const versions = (await c.query('SELECT count(*)::int AS n FROM parcel_boundary_versions WHERE parcel_id = $1', [parcelId])).rows[0].n;
      const r = await c.query('SELECT app_delete_empty_parcel($1) AS ok', [parcelId]).catch((e) => {
        if ((e as { code?: string }).code === '23503') {
          throw new ConflictException({
            message: 'This parcel has records (trees, crops, activities or documents). Archive it instead.',
            code: 'parcel_not_empty',
          });
        }
        throw e;
      });
      if (!r.rows[0].ok) throw new NotFoundException({ message: 'Parcel not found', code: 'parcel_not_found' });
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'parcel',
        entityId: parcelId,
        action: 'deleted',
        before: { farmId: before.farm_id, name: before.name, code: before.code, status: before.status, boundaryVersions: versions },
      });
      return { deleted: true };
    });
  }

  /** A boundary change adds a version. Earlier versions are kept unchanged. */
  addBoundaryVersion(actor: Actor, tenant: TenantContext, parcelId: string, input: CreateBoundaryVersionInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const parcel = await this.requireParcel(c, tenant.orgId, parcelId, true);
      if (parcel.status !== 'active') throw new ConflictException({ message: 'Parcel is archived', code: 'parcel_archived' });
      const prev = (await c.query('SELECT id, version, area_m2 FROM parcel_boundary_versions WHERE id = $1', [parcel.current_boundary_version_id])).rows[0];
      const v = await this.insertVersion(c, actor, tenant.orgId, parcelId, prev.version + 1, input.geometry, input.source, input.accuracyM, input.note, prev.id);
      await c.query('UPDATE parcels SET current_boundary_version_id = $2 WHERE id = $1', [parcelId, v.id]);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'parcel_boundary',
        entityId: parcelId,
        action: 'version_added',
        before: { version: prev.version, areaM2: Number(prev.area_m2) },
        after: { version: v.version, areaM2: v.areaM2, source: input.source },
      });
      const r = (await c.query(`${PARCEL_SELECT} WHERE p.id = $1`, [parcelId])).rows[0];
      // A smaller boundary may leave recorded crops covering more than the parcel: warn, don't block.
      const peak = Number((await c.query('SELECT parcel_peak_cultivated_m2($1) AS m2', [parcelId])).rows[0].m2);
      const cropAreaExcessM2 = peak > v.areaM2 * 1.005 ? Math.round((peak - v.areaM2) * 100) / 100 : 0;
      return { ...toParcel(r), overlaps: await this.overlaps(c, tenant.orgId, parcelId), cropAreaExcessM2 };
    });
  }

  /**
   * Imports polygons from a GeoJSON or KML file. Every feature is validated by
   * PostGIS. The import is all-or-nothing: with any failure, nothing is saved.
   */
  async import(actor: Actor, tenant: TenantContext, input: ImportParcelsInput) {
    let parsed;
    try {
      parsed = parseBoundaryFile(input.format, input.content);
    } catch (e) {
      throw new BadRequestException({ message: (e as Error).message, code: 'invalid_file' });
    }
    if (parsed.accepted.length === 0) {
      throw new UnprocessableEntityException({ message: 'No polygons found in the file', code: 'no_polygons', skipped: parsed.skipped });
    }
    const source = input.format === 'geojson' ? 'imported_geojson' : 'imported_kml';

    try {
      return await this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
        await this.requireActiveFarm(c, tenant.orgId, input.farmId);
        const existing = await this.activeParcelCount(c, tenant.orgId);
        const results: { index: number; name: string; ok: boolean; areaM2?: number; parcelId?: string; reason?: string }[] = [];

        for (const f of parsed.accepted) {
          await c.query('SAVEPOINT feature');
          try {
            const created = await this.insertParcel(c, actor, tenant.orgId, {
              farmId: input.farmId,
              name: f.name,
              geometry: f.geometry,
              source,
            });
            await c.query('RELEASE SAVEPOINT feature');
            results.push({ index: f.index, name: f.name, ok: true, areaM2: created.areaM2, parcelId: created.id });
          } catch (e) {
            await c.query('ROLLBACK TO SAVEPOINT feature');
            const body = (e as { getResponse?: () => any }).getResponse?.();
            results.push({ index: f.index, name: f.name, ok: false, reason: body?.reason ?? body?.message ?? 'Rejected' });
          }
        }

        const okCount = results.filter((r) => r.ok).length;
        let limitError: string | undefined;
        try {
          await this.entitlements.assertWithinLimit(c, tenant.orgId, 'max_parcels', existing, okCount);
        } catch (e) {
          limitError = ((e as { getResponse?: () => any }).getResponse?.()?.message as string) ?? 'Plan limit reached';
        }
        const report = {
          dryRun: input.dryRun,
          imported: 0,
          valid: okCount,
          failed: results.filter((r) => !r.ok).length,
          results: results.map(({ parcelId: _ignored, ...r }) => r),
          skipped: parsed.skipped,
          ...(limitError ? { limitError } : {}),
        };
        if (input.dryRun || report.failed > 0 || limitError) throw new Rollback(report);

        await this.audit.record(c, actor, {
          orgId: tenant.orgId,
          entityType: 'parcel',
          action: 'imported',
          after: { count: okCount, format: input.format, farmId: input.farmId },
        });
        return { ...report, imported: okCount };
      });
    } catch (e) {
      if (e instanceof Rollback) {
        if (e.value.dryRun) return e.value;
        throw new UnprocessableEntityException({ message: 'Import rejected; nothing was saved', code: 'import_rejected', report: e.value });
      }
      throw e;
    }
  }

  addCadastralReference(actor: Actor, tenant: TenantContext, parcelId: string, input: AddCadastralReferenceInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      await this.requireParcel(c, tenant.orgId, parcelId);
      const ref =
        (await c.query('SELECT id FROM cadastral_references WHERE org_id = $1 AND national_ref = $2', [tenant.orgId, input.nationalRef])).rows[0] ??
        (
          await c.query(
            `INSERT INTO cadastral_references (org_id, national_ref, municipality, description, source, created_by)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [tenant.orgId, input.nationalRef, input.municipality ?? null, input.description ?? null, input.source, actor.userId],
          )
        ).rows[0];
      const link = await c
        .query(
          `INSERT INTO parcel_cadastral_links (org_id, parcel_id, cadastral_ref_id, created_by) VALUES ($1, $2, $3, $4) RETURNING id`,
          [tenant.orgId, parcelId, ref.id, actor.userId],
        )
        .catch((e) => mapPgError(e, 'already_linked'));
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'cadastral_link',
        entityId: link.rows[0].id,
        action: 'created',
        after: { parcelId, nationalRef: input.nationalRef, source: input.source },
      });
      return this.cadastralFor(c, parcelId);
    });
  }

  endCadastralLink(actor: Actor, tenant: TenantContext, parcelId: string, linkId: string) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const { rows } = await c.query(
        `UPDATE parcel_cadastral_links SET valid_to = current_date, ended_by = $3
         WHERE id = $1 AND parcel_id = $2 AND valid_to IS NULL RETURNING id`,
        [linkId, parcelId, actor.userId],
      );
      if (!rows[0]) throw new NotFoundException({ message: 'Link not found', code: 'link_not_found' });
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'cadastral_link', entityId: linkId, action: 'ended' });
    });
  }

  // ---------- helpers ----------

  private filters(orgId: string, q: ParcelQuery) {
    const params: unknown[] = [orgId, q.status];
    const where = ['p.org_id = $1', 'p.status = $2'];
    if (q.farmId) {
      params.push(q.farmId);
      where.push(`p.farm_id = $${params.length}`);
    }
    if (q.q) {
      params.push(`%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
      where.push(`(p.name ILIKE $${params.length} OR p.code ILIKE $${params.length})`);
    }
    if (q.bbox) {
      const [a, b, cc, d] = q.bbox.split(',').map(Number);
      params.push(a, b, cc, d);
      const n = params.length;
      where.push(`v.geom && ST_MakeEnvelope($${n - 3}, $${n - 2}, $${n - 1}, $${n}, 4326)`);
    }
    return { where: where.join(' AND '), params };
  }

  private async insertParcel(
    c: PoolClient,
    actor: Actor,
    orgId: string,
    input: Pick<CreateParcelInput, 'farmId' | 'name' | 'geometry' | 'source'> & Partial<CreateParcelInput>,
  ) {
    const p = await c
      .query(
        `INSERT INTO parcels (org_id, farm_id, code, name, notes, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [orgId, input.farmId, input.code ?? null, input.name, input.notes ?? null, actor.userId],
      )
      .catch((e) => mapPgError(e, 'parcel_code_taken'));
    const parcelId = p.rows[0].id;
    const v = await this.insertVersion(c, actor, orgId, parcelId, 1, input.geometry, input.source, input.accuracyM);
    await c.query('UPDATE parcels SET current_boundary_version_id = $2 WHERE id = $1', [parcelId, v.id]);
    return { id: parcelId as string, areaM2: v.areaM2 };
  }

  private async insertVersion(
    c: PoolClient,
    actor: Actor,
    orgId: string,
    parcelId: string,
    version: number,
    geometry: PolygonGeometry,
    source: string,
    accuracyM?: number,
    note?: string,
    supersedesId?: string,
  ) {
    const { rows } = await c
      .query(
        `INSERT INTO parcel_boundary_versions
           (org_id, parcel_id, version, geom, area_m2, perimeter_m, source, accuracy_m, note, supersedes_id, created_by)
         VALUES ($1, $2, $3, ST_Multi(ST_Force2D(ST_SetSRID(ST_GeomFromGeoJSON($4), 4326))), 0, 0, $5, $6, $7, $8, $9)
         RETURNING id, version, area_m2`,
        [orgId, parcelId, version, JSON.stringify(geometry), source, accuracyM ?? null, note ?? null, supersedesId ?? null, actor.userId],
      )
      .catch((e) => mapPgError(e));
    const areaM2 = Number(rows[0].area_m2);
    if (areaM2 > MAX_PARCEL_AREA_M2) {
      throw new UnprocessableEntityException({
        message: 'Parcel is larger than 5,000 ha; check the boundary',
        code: 'invalid_geometry',
        reason: 'area too large',
      });
    }
    return { id: rows[0].id as string, version: rows[0].version as number, areaM2 };
  }

  /** Other active parcels this one overlaps. Reported as a warning, not an error: shared or disputed edges are real. */
  private async overlaps(c: PoolClient, orgId: string, parcelId: string) {
    const { rows } = await c.query(
      `SELECT o.id, o.name, round(ST_Area(ST_Intersection(v.geom, ov.geom)::geography)::numeric, 1) AS overlap_m2
       FROM parcels p
       JOIN parcel_boundary_versions v ON v.id = p.current_boundary_version_id
       JOIN parcel_boundary_versions ov ON ov.geom && v.geom
       JOIN parcels o ON o.current_boundary_version_id = ov.id AND o.id <> p.id AND o.status = 'active'
       WHERE p.id = $1 AND p.org_id = $2 AND ST_Intersects(v.geom, ov.geom)`,
      [parcelId, orgId],
    );
    return rows
      .filter((r) => Number(r.overlap_m2) >= OVERLAP_TOLERANCE_M2)
      .map((r) => ({ parcelId: r.id, name: r.name, overlapM2: Number(r.overlap_m2) }));
  }

  private async cadastralFor(c: PoolClient, parcelId: string) {
    const { rows } = await c.query(
      `SELECT l.id AS link_id, r.id, r.national_ref, r.municipality, r.description, r.source, r.verification_status, l.valid_from
       FROM parcel_cadastral_links l JOIN cadastral_references r ON r.id = l.cadastral_ref_id
       WHERE l.parcel_id = $1 AND l.valid_to IS NULL ORDER BY r.national_ref`,
      [parcelId],
    );
    return rows.map((r) => ({
      linkId: r.link_id,
      id: r.id,
      nationalRef: r.national_ref,
      municipality: r.municipality,
      description: r.description,
      source: r.source,
      verificationStatus: r.verification_status,
      linkedSince: r.valid_from,
    }));
  }

  private async requireParcel(c: PoolClient, orgId: string, parcelId: string, lock = false) {
    const r = (await c.query(`SELECT * FROM parcels WHERE id = $1 AND org_id = $2 ${lock ? 'FOR UPDATE' : ''}`, [parcelId, orgId])).rows[0];
    if (!r) throw new NotFoundException({ message: 'Parcel not found', code: 'parcel_not_found' });
    return r;
  }

  private async requireActiveFarm(c: PoolClient, orgId: string, farmId: string) {
    const f = (await c.query('SELECT status FROM farms WHERE id = $1 AND org_id = $2', [farmId, orgId])).rows[0];
    if (!f) throw new NotFoundException({ message: 'Farm not found', code: 'farm_not_found' });
    if (f.status !== 'active') throw new ConflictException({ message: 'Farm is archived', code: 'farm_archived' });
  }

  private async activeParcelCount(c: PoolClient, orgId: string) {
    return Number((await c.query(`SELECT count(*) FROM parcels WHERE org_id = $1 AND status = 'active'`, [orgId])).rows[0].count);
  }
}
