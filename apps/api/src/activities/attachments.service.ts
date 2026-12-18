import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { FILE_STORAGE, FileStorage } from '../storage/storage';
import { toAttachment } from './activities.service';

/** Recognise the file from its first bytes; the name and the browser's claim are not trusted. */
export function sniff(buf: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf' | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length >= 5 && buf.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

/** Keeps a readable file name without path parts or control characters. */
export function cleanName(name: string, contentType: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(0, 200);
  if (base) return base;
  return contentType === 'application/pdf' ? 'document.pdf' : 'photo.jpg';
}

export interface StoredFile {
  data: Buffer;
  contentType: string;
  fileName: string;
}

/** Photos and documents attached to activities. Files are private: served only after a permission check. */
@Injectable()
export class AttachmentsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  upload(actor: Actor, tenant: TenantContext, activityId: string, file: { buffer: Buffer; originalname: string } | undefined, caption?: string, clientId?: string) {
    if (!file?.buffer?.length) throw new UnsupportedMediaTypeException({ message: 'No file', code: 'no_file' });
    if (file.buffer.length > this.config.UPLOAD_MAX_MB * 1024 * 1024) {
      throw new PayloadTooLargeException({ message: 'File too large', code: 'file_too_large', maxMb: this.config.UPLOAD_MAX_MB });
    }
    const contentType = sniff(file.buffer);
    if (!contentType) {
      throw new UnsupportedMediaTypeException({ message: 'Only JPEG, PNG, WebP photos and PDF documents', code: 'unsupported_file' });
    }
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const a = (await c.query('SELECT chain_id, parcel_id, status FROM activities WHERE id = $1 AND org_id = $2', [activityId, tenant.orgId])).rows[0];
      if (!a) throw new NotFoundException({ message: 'Activity not found', code: 'activity_not_found' });
      if (a.status === 'voided') throw new ConflictException({ message: 'Activity was voided', code: 'activity_voided' });

      if (clientId) {
        // The same upload again: answer with what is already stored.
        const again = (await c.query('SELECT * FROM attachments WHERE id = $1 AND org_id = $2', [clientId, tenant.orgId])).rows[0];
        if (again) return toAttachment(again);
      }
      const id = clientId ?? randomUUID();
      const key = `${tenant.orgId}/${id}`;
      const sha256 = createHash('sha256').update(file.buffer).digest('hex');
      // Stored before the row commits; if the row fails, an orphan file is harmless (never served).
      await this.storage.put(key, file.buffer, contentType);
      const { rows } = await c
        .query(
        `INSERT INTO attachments (id, org_id, entity_type, entity_id, parcel_id, kind, file_name, content_type, size_bytes,
                                  sha256, storage_key, caption, created_by)
         VALUES ($1, $2, 'activity', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
        [
          id,
          tenant.orgId,
          a.chain_id,
          a.parcel_id,
          contentType === 'application/pdf' ? 'document' : 'photo',
          cleanName(file.originalname, contentType),
          contentType,
          file.buffer.length,
          sha256,
          key,
          caption || null,
          actor.userId,
        ],
      )
        .catch((e) => {
          if (e?.code === '23505') throw new ConflictException({ message: 'This id cannot be used', code: 'id_unavailable' });
          throw e;
        });
      const att = toAttachment(rows[0]);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'attachment',
        entityId: id,
        action: 'created',
        after: { activityChainId: a.chain_id, fileName: att.fileName, kind: att.kind, sizeBytes: att.sizeBytes, sha256 },
      });
      return att;
    });
  }

  content(userId: string, tenant: TenantContext, attachmentId: string): Promise<StoredFile> {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const r = (await c.query(`SELECT * FROM attachments WHERE id = $1 AND org_id = $2 AND status = 'active'`, [attachmentId, tenant.orgId])).rows[0];
      return this.read(r);
    });
  }

  /** A photo of a shared passport, for its recipient: only with the "activities" section. */
  sharedContent(userId: string, shareId: string, attachmentId: string): Promise<StoredFile> {
    return this.db.tx({ userId }, async (c) => {
      const share = (await c.query('SELECT * FROM app_share_scope($1)', [shareId])).rows[0];
      if (!share || !share.sections.includes('activities')) throw new NotFoundException({ message: 'Not found', code: 'attachment_not_found' });
      await this.db.setOrg(c, share.org_id);
      const r = (
        await c.query(
          `SELECT t.* FROM attachments t
           WHERE t.id = $1 AND t.org_id = $2 AND t.parcel_id = $3 AND t.status = 'active' AND t.entity_type = 'activity'
             AND EXISTS (SELECT 1 FROM activities a WHERE a.chain_id = t.entity_id AND a.status = 'recorded')`,
          [attachmentId, share.org_id, share.parcel_id],
        )
      ).rows[0];
      return this.read(r);
    });
  }

  remove(actor: Actor, tenant: TenantContext, attachmentId: string) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const r = (await c.query(`SELECT * FROM attachments WHERE id = $1 AND org_id = $2 FOR UPDATE`, [attachmentId, tenant.orgId])).rows[0];
      if (!r) throw new NotFoundException({ message: 'Not found', code: 'attachment_not_found' });
      if (r.status === 'removed') return;
      // The file is kept: removing hides it from the activity but the record and file stay.
      await c.query(`UPDATE attachments SET status = 'removed', removed_by = $2, removed_at = now() WHERE id = $1`, [attachmentId, actor.userId]);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'attachment',
        entityId: attachmentId,
        action: 'removed',
        before: { fileName: r.file_name, sha256: r.sha256 },
      });
    });
  }

  private async read(r: Record<string, any> | undefined): Promise<StoredFile> {
    if (!r) throw new NotFoundException({ message: 'Not found', code: 'attachment_not_found' });
    const data = await this.storage.get(r.storage_key);
    if (createHash('sha256').update(data).digest('hex') !== r.sha256) {
      throw new ConflictException({ message: 'Stored file does not match its record', code: 'file_integrity' });
    }
    return { data, contentType: r.content_type, fileName: r.file_name };
  }
}

export async function recentPhotos(c: PoolClient, parcelId: string, limit = 12) {
  const { rows } = await c.query(
    `SELECT t.id, t.file_name, t.caption, t.created_at, a.type, a.started_at
     FROM attachments t JOIN activities a ON a.chain_id = t.entity_id AND a.status = 'recorded'
     WHERE t.parcel_id = $1 AND t.status = 'active' AND t.kind = 'photo'
     ORDER BY a.started_at DESC, t.created_at DESC LIMIT $2`,
    [parcelId, limit],
  );
  return rows.map((r) => ({ id: r.id, fileName: r.file_name, caption: r.caption, activityType: r.type, takenOn: r.started_at }));
}
