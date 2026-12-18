import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  DOCUMENT_CATEGORIES,
  SENSITIVE_DOCUMENT_CATEGORIES,
  isSensitiveCategory,
  type DocumentQuery,
  type UpdateDocumentInput,
  type UploadDocumentInput,
} from '@agroos/shared';
import { cleanName, sniff, type StoredFile } from '../activities/attachments.service';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { FILE_STORAGE, FileStorage } from '../storage/storage';

/** A document row joined with its current version. */
const SELECT = `
  SELECT d.*, v.file_name, v.content_type, v.size_bytes, v.sha256, v.created_at AS version_at, v.created_by AS version_by,
         coalesce(nullif(u.full_name, ''), u.email) AS uploaded_by, pc.name AS parcel_name, pl.code AS plant_code
  FROM documents d
  JOIN document_versions v ON v.document_id = d.id AND v.version = d.current_version
  LEFT JOIN users u ON u.id = v.created_by
  LEFT JOIN parcels pc ON pc.id = d.parcel_id
  LEFT JOIN plants pl ON pl.id = d.plant_id`;

export function toDocument(r: Record<string, any>) {
  return {
    id: r.id,
    category: r.category,
    title: r.title,
    description: r.description,
    tags: r.tags,
    parcelId: r.parcel_id,
    parcelName: r.parcel_name ?? null,
    plantId: r.plant_id,
    plantCode: r.plant_code ?? null,
    sensitive: isSensitiveCategory(r.category),
    version: r.current_version,
    fileName: r.file_name,
    contentType: r.content_type,
    sizeBytes: Number(r.size_bytes),
    uploadedBy: r.uploaded_by,
    uploadedAt: r.version_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** Secure document storage: categories, tags, search, versions, and access that follows the category's sensitivity. */
@Injectable()
export class DocumentsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private canSeeSensitive = (t: TenantContext) => t.permissions.has('document:sensitive');

  /** Categories the caller may not see, as a SQL parameter. */
  private hidden = (t: TenantContext): string[] => (this.canSeeSensitive(t) ? [] : [...SENSITIVE_DOCUMENT_CATEGORIES]);

  list(userId: string, tenant: TenantContext, q: DocumentQuery) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const where = [`d.org_id = $1`, `d.status = 'active'`, `NOT (d.category = ANY($2::text[]))`];
      const params: unknown[] = [tenant.orgId, this.hidden(tenant)];
      const add = (sql: string, v: unknown) => {
        params.push(v);
        where.push(sql.replace('?', `$${params.length}`));
      };
      if (q.category) add('d.category = ?', q.category);
      if (q.tag) add('? = ANY(d.tags)', q.tag);
      if (q.parcelId) add('d.parcel_id = ?', q.parcelId);
      if (q.plantId) add('d.plant_id = ?', q.plantId);
      if (q.q) {
        const like = `%${escapeLike(q.q)}%`;
        params.push(like);
        const n = params.length;
        where.push(`(d.title ILIKE $${n} OR d.description ILIKE $${n} OR v.file_name ILIKE $${n} OR EXISTS (SELECT 1 FROM unnest(d.tags) t WHERE t ILIKE $${n}))`);
      }
      const total = Number(
        (await c.query(`SELECT count(*) FROM documents d JOIN document_versions v ON v.document_id = d.id AND v.version = d.current_version WHERE ${where.join(' AND ')}`, params)).rows[0].count,
      );
      params.push(q.limit, q.offset);
      const { rows } = await c.query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY d.updated_at DESC, d.id LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
      return { items: rows.map(toDocument), total };
    });
  }

  get(userId: string, tenant: TenantContext, id: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const r = await this.mustGet(c, tenant, id);
      const versions = (
        await c.query(
          `SELECT v.version, v.file_name, v.content_type, v.size_bytes, v.sha256, v.note, v.created_at,
                  coalesce(nullif(u.full_name, ''), u.email) AS uploaded_by
           FROM document_versions v LEFT JOIN users u ON u.id = v.created_by
           WHERE v.document_id = $1 AND v.org_id = $2 ORDER BY v.version DESC`,
          [id, tenant.orgId],
        )
      ).rows;
      return {
        ...toDocument(r),
        versions: versions.map((v) => ({
          version: v.version,
          fileName: v.file_name,
          contentType: v.content_type,
          sizeBytes: Number(v.size_bytes),
          sha256: v.sha256,
          note: v.note,
          uploadedBy: v.uploaded_by,
          uploadedAt: v.created_at,
        })),
      };
    });
  }

  /** New document, or (with `documentId`) a new version of an existing one. */
  upload(actor: Actor, tenant: TenantContext, file: { buffer: Buffer; originalname: string } | undefined, input: UploadDocumentInput, documentId?: string) {
    if (!file?.buffer?.length) throw new UnsupportedMediaTypeException({ message: 'No file', code: 'no_file' });
    if (file.buffer.length > this.config.UPLOAD_MAX_MB * 1024 * 1024) {
      throw new PayloadTooLargeException({ message: 'File too large', code: 'file_too_large', maxMb: this.config.UPLOAD_MAX_MB });
    }
    const contentType = sniff(file.buffer);
    if (!contentType) throw new UnsupportedMediaTypeException({ message: 'Only PDF documents and JPEG, PNG or WebP images', code: 'unsupported_file' });
    const fileName = cleanName(file.originalname, contentType);

    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      let docId = documentId;
      let version = 1;
      if (documentId) {
        const cur = await this.lock(c, tenant, documentId);
        if (cur.status === 'removed') throw new ConflictException({ message: 'Document was removed', code: 'document_removed' });
        version = cur.current_version + 1;
      } else {
        const category = input.category ?? 'other';
        this.assertMaySet(tenant, category);
        const { parcelId } = await this.resolveLinks(c, tenant.orgId, input.parcelId ?? null, input.plantId ?? null);
        docId = randomUUID();
        await c
          .query(
            `INSERT INTO documents (id, org_id, category, title, description, tags, parcel_id, plant_id, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [docId, tenant.orgId, category, input.title ?? fileName.replace(/\.[^.]+$/, '').slice(0, 200), input.description || null, input.tags ?? [], parcelId, input.plantId ?? null, actor.userId],
          )
          .catch((e) => {
            if (e?.code === '42501') throw new NotFoundException({ message: 'Parcel or tree not found', code: 'reference_not_found' });
            throw e;
          });
      }
      const versionId = randomUUID();
      const key = `${tenant.orgId}/documents/${versionId}`;
      const sha256 = createHash('sha256').update(file.buffer).digest('hex');
      // Stored before the row commits; an orphan file after a failure is never served.
      await this.storage.put(key, file.buffer, contentType);
      await c.query(
        `INSERT INTO document_versions (id, org_id, document_id, version, file_name, content_type, size_bytes, sha256, storage_key, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [versionId, tenant.orgId, docId, version, fileName, contentType, file.buffer.length, sha256, key, input.note || null, actor.userId],
      );
      if (documentId) await c.query('UPDATE documents SET current_version = $2 WHERE id = $1', [documentId, version]);
      const created = toDocument(await this.mustGet(c, tenant, docId!));
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'document',
        entityId: docId!,
        action: documentId ? 'version_added' : 'created',
        after: { title: created.title, category: created.category, version, fileName, sizeBytes: file.buffer.length, sha256 },
      });
      return created;
    });
  }

  update(actor: Actor, tenant: TenantContext, id: string, input: UpdateDocumentInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const cur = await this.mustGet(c, tenant, id);
      if (input.category) this.assertMaySet(tenant, input.category);
      const sets: string[] = [];
      const params: unknown[] = [id, tenant.orgId];
      const set = (col: string, v: unknown) => {
        params.push(v);
        sets.push(`${col} = $${params.length}`);
      };
      if (input.category !== undefined) set('category', input.category);
      if (input.title !== undefined) set('title', input.title);
      if (input.description !== undefined) set('description', input.description || null);
      if (input.tags !== undefined) set('tags', input.tags);
      if (input.parcelId !== undefined) {
        if (cur.plant_id && input.parcelId !== cur.parcel_id) {
          throw new ConflictException({ message: 'A tree document stays with the tree\'s parcel', code: 'document_tied_to_tree' });
        }
        await this.resolveLinks(c, tenant.orgId, input.parcelId, null);
        set('parcel_id', input.parcelId);
      }
      await c.query(`UPDATE documents SET ${sets.join(', ')} WHERE id = $1 AND org_id = $2`, params);
      const after = toDocument(await this.mustGet(c, tenant, id));
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'document', entityId: id, action: 'updated', before: toDocument(cur), after });
      return after;
    });
  }

  remove(actor: Actor, tenant: TenantContext, id: string) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const cur = await this.lock(c, tenant, id);
      if (cur.status === 'removed') return;
      // The record and every file stay; removing only hides the document.
      await c.query(`UPDATE documents SET status = 'removed', removed_by = $2, removed_at = now() WHERE id = $1`, [id, actor.userId]);
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'document', entityId: id, action: 'removed', before: { title: cur.title, category: cur.category } });
    });
  }

  /** The file of a version (default: the current one). */
  content(userId: string, tenant: TenantContext, id: string, version?: number): Promise<StoredFile> {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const d = await this.mustGet(c, tenant, id);
      return this.readVersion(c, tenant.orgId, id, version ?? d.current_version);
    });
  }

  /** A document of a shared passport, for its recipient: needs the "documents" section; never a sensitive category. */
  sharedContent(userId: string, shareId: string, documentId: string): Promise<StoredFile> {
    return this.db.tx({ userId }, async (c) => {
      const share = (await c.query('SELECT * FROM app_share_scope($1)', [shareId])).rows[0];
      if (!share || !share.sections.includes('documents')) throw new NotFoundException({ message: 'Not found', code: 'document_not_found' });
      await this.db.setOrg(c, share.org_id);
      const d = (
        await c.query(
          `SELECT id, current_version FROM documents
           WHERE id = $1 AND org_id = $2 AND parcel_id = $3 AND status = 'active' AND NOT (category = ANY($4::text[]))`,
          [documentId, share.org_id, share.parcel_id, [...SENSITIVE_DOCUMENT_CATEGORIES]],
        )
      ).rows[0];
      if (!d) throw new NotFoundException({ message: 'Not found', code: 'document_not_found' });
      return this.readVersion(c, share.org_id, d.id, d.current_version);
    });
  }

  /** Documents of one parcel for a passport. Sensitive categories only when `sensitive` is true (members who may see them). */
  static async forPassport(c: PoolClient, orgId: string, parcelId: string, sensitive: boolean) {
    const hidden = sensitive ? [] : [...SENSITIVE_DOCUMENT_CATEGORIES];
    const { rows } = await c.query(
      `${SELECT} WHERE d.org_id = $1 AND d.parcel_id = $2 AND d.status = 'active' AND NOT (d.category = ANY($3::text[]))
       ORDER BY d.updated_at DESC LIMIT 200`,
      [orgId, parcelId, hidden],
    );
    return rows.map(toDocument);
  }

  // ----- helpers -----

  private async readVersion(c: PoolClient, orgId: string, docId: string, version: number): Promise<StoredFile> {
    const v = (await c.query('SELECT * FROM document_versions WHERE document_id = $1 AND org_id = $2 AND version = $3', [docId, orgId, version])).rows[0];
    if (!v) throw new NotFoundException({ message: 'Not found', code: 'document_not_found' });
    const data = await this.storage.get(v.storage_key);
    if (createHash('sha256').update(data).digest('hex') !== v.sha256) {
      throw new ConflictException({ message: 'Stored file does not match its record', code: 'file_integrity' });
    }
    return { data, contentType: v.content_type, fileName: v.file_name };
  }

  /** Not found for a document the caller may not see, so its existence is not revealed. */
  private async mustGet(c: PoolClient, tenant: TenantContext, id: string) {
    const r = (await c.query(`${SELECT} WHERE d.id = $1 AND d.org_id = $2 AND d.status = 'active' AND NOT (d.category = ANY($3::text[]))`, [id, tenant.orgId, this.hidden(tenant)])).rows[0];
    if (!r) throw new NotFoundException({ message: 'Document not found', code: 'document_not_found' });
    return r;
  }

  private async lock(c: PoolClient, tenant: TenantContext, id: string) {
    const r = (await c.query('SELECT * FROM documents WHERE id = $1 AND org_id = $2 FOR UPDATE', [id, tenant.orgId])).rows[0];
    if (!r || (isSensitiveCategory(r.category) && !this.canSeeSensitive(tenant))) {
      throw new NotFoundException({ message: 'Document not found', code: 'document_not_found' });
    }
    return r;
  }

  private assertMaySet(tenant: TenantContext, category: string) {
    if (!(DOCUMENT_CATEGORIES as readonly string[]).includes(category)) throw new BadRequestException({ message: 'Unknown category', code: 'invalid_category' });
    if (isSensitiveCategory(category) && !this.canSeeSensitive(tenant)) {
      throw new ForbiddenException({ message: 'You may not handle ownership, cadastral or invoice documents', code: 'sensitive_document' });
    }
  }

  /** A tree's document belongs to the tree's parcel. */
  private async resolveLinks(c: PoolClient, orgId: string, parcelId: string | null, plantId: string | null) {
    if (plantId) {
      const p = (await c.query(`SELECT parcel_id FROM plants WHERE id = $1 AND org_id = $2 AND status = 'active'`, [plantId, orgId])).rows[0];
      if (!p) throw new NotFoundException({ message: 'Parcel or tree not found', code: 'reference_not_found' });
      if (parcelId && parcelId !== p.parcel_id) throw new BadRequestException({ message: 'The tree is not on this parcel', code: 'plant_parcel_mismatch' });
      return { parcelId: p.parcel_id as string };
    }
    if (parcelId) {
      const ok = (await c.query(`SELECT 1 FROM parcels WHERE id = $1 AND org_id = $2`, [parcelId, orgId])).rowCount;
      if (!ok) throw new NotFoundException({ message: 'Parcel or tree not found', code: 'reference_not_found' });
    }
    return { parcelId };
  }
}
