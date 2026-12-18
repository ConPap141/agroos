import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { CreateShareInput, UpdateShareInput } from '@agroos/shared';
import { AuditService } from '../audit/audit.service';
import type { Actor, AuthUser, TenantContext } from '../auth/types';
import { mapPgError } from '../common/pg-errors';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { MAILER, Mailer } from '../mail/mailer';

function toShare(r: Record<string, any>) {
  // A share that ran out before it was closed counts as expired, not revoked.
  const end = r.revoked_at ? new Date(r.revoked_at).getTime() : Date.now();
  const expired = r.expires_at !== null && new Date(r.expires_at).getTime() <= end;
  return {
    id: r.id,
    parcelId: r.parcel_id,
    parcelName: r.parcel_name,
    email: r.grantee_email,
    sections: r.sections as string[],
    message: r.message,
    expiresAt: r.expires_at,
    status: expired ? 'expired' : r.revoked_at ? 'revoked' : 'active',
    createdAt: r.created_at,
    createdBy: r.created_by_name,
    revokedAt: r.revoked_at,
    viewCount: r.view_count,
    lastViewedAt: r.last_viewed_at,
  };
}

const SHARE_SELECT = `
  SELECT s.*, p.name AS parcel_name, coalesce(nullif(u.full_name, ''), u.email) AS created_by_name
  FROM passport_shares s
  JOIN parcels p ON p.id = s.parcel_id
  LEFT JOIN users u ON u.id = s.created_by`;

/**
 * Sharing a parcel's passport with someone outside the organization. The recipient is named
 * by email, sees only the chosen sections, and gets read-only access until the share expires
 * or is revoked. Requires the plan's "collaboration" feature.
 */
@Injectable()
export class SharesService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  list(userId: string, tenant: TenantContext, parcelId?: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const params: unknown[] = [tenant.orgId];
      let where = 's.org_id = $1';
      if (parcelId) {
        params.push(parcelId);
        where += ` AND s.parcel_id = $2`;
      }
      const { rows } = await c.query(
        `${SHARE_SELECT} WHERE ${where}
         ORDER BY (s.revoked_at IS NULL) DESC, s.created_at DESC LIMIT 200`,
        params,
      );
      return rows.map(toShare);
    });
  }

  create(actor: Actor, sharer: AuthUser, tenant: TenantContext, parcelId: string, input: CreateShareInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const parcel = (
        await c.query(`SELECT id, name, status FROM parcels WHERE id = $1 AND org_id = $2`, [parcelId, tenant.orgId])
      ).rows[0];
      if (!parcel) throw new NotFoundException({ message: 'Parcel not found', code: 'parcel_not_found' });
      if (parcel.status !== 'active') {
        throw new ConflictException({ message: 'Parcel is archived', code: 'parcel_archived' });
      }
      await this.entitlements.assertFeature(c, tenant.orgId, 'collaboration');

      const member = await c.query(
        `SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
         WHERE m.org_id = $1 AND u.email = $2 AND m.status = 'active'`,
        [tenant.orgId, input.email],
      );
      if (member.rowCount) {
        throw new ConflictException({ message: 'This person is already a member', code: 'already_member' });
      }

      const live = (
        await c.query(
          `SELECT id, expires_at FROM passport_shares
           WHERE parcel_id = $1 AND grantee_email = $2 AND revoked_at IS NULL FOR UPDATE`,
          [parcelId, input.email],
        )
      ).rows[0];
      if (live) {
        if (live.expires_at === null || new Date(live.expires_at).getTime() > Date.now()) {
          throw new ConflictException({ message: 'Already shared with this person', code: 'already_shared', shareId: live.id });
        }
        // Expired share: close it so a new one can start; the old one stays in the record.
        await c.query('UPDATE passport_shares SET revoked_at = now(), revoked_by = $2 WHERE id = $1', [live.id, actor.userId]);
      }

      const { rows } = await c
        .query(
          `INSERT INTO passport_shares (org_id, parcel_id, grantee_email, sections, message, expires_at, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [tenant.orgId, parcelId, input.email, input.sections, input.message ?? null, input.expiresAt ?? null, actor.userId],
        )
        .catch((e) => mapPgError(e, 'already_shared'));
      const share = await this.requireShare(c, tenant.orgId, rows[0].id);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'passport_share',
        entityId: share.id,
        action: 'created',
        after: { parcelId, email: share.email, sections: share.sections, expiresAt: share.expiresAt },
      });

      const org = (await c.query('SELECT name FROM organizations WHERE id = $1', [tenant.orgId])).rows[0];
      // Sent before commit: if delivery fails, no share is left that the recipient never heard of.
      await this.mailer.sendPassportShare({
        to: input.email,
        organizationName: org.name,
        sharedBy: sharer.email,
        parcelName: parcel.name,
        viewUrl: `${this.config.APP_BASE_URL}/shared/${share.id}`,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        message: input.message ?? null,
      });
      return share;
    });
  }

  update(actor: Actor, tenant: TenantContext, shareId: string, input: UpdateShareInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const before = await this.requireShare(c, tenant.orgId, shareId, true);
      if (before.revokedAt) throw new ConflictException({ message: 'Share was revoked', code: 'share_revoked' });
      await this.entitlements.assertFeature(c, tenant.orgId, 'collaboration');
      await c.query(
        `UPDATE passport_shares
         SET sections = coalesce($2, sections),
             expires_at = CASE WHEN $3::boolean THEN $4::timestamptz ELSE expires_at END
         WHERE id = $1`,
        [shareId, input.sections ?? null, input.expiresAt !== undefined, input.expiresAt ?? null],
      );
      const after = await this.requireShare(c, tenant.orgId, shareId);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'passport_share',
        entityId: shareId,
        action: 'updated',
        before: { sections: before.sections, expiresAt: before.expiresAt },
        after: { sections: after.sections, expiresAt: after.expiresAt },
      });
      return after;
    });
  }

  revoke(actor: Actor, tenant: TenantContext, shareId: string) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const before = await this.requireShare(c, tenant.orgId, shareId, true);
      if (before.revokedAt) return before;
      await c.query('UPDATE passport_shares SET revoked_at = now(), revoked_by = $2 WHERE id = $1', [shareId, actor.userId]);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'passport_share',
        entityId: shareId,
        action: 'revoked',
        before: { email: before.email, sections: before.sections },
      });
      return this.requireShare(c, tenant.orgId, shareId);
    });
  }

  /** Live shares addressed to the signed-in user, from any organization. */
  sharedWithMe(userId: string) {
    return this.db.tx({ userId }, async (c) => {
      const { rows } = await c.query('SELECT * FROM app_my_shares()');
      return rows.map((r) => ({
        id: r.id,
        organizationName: r.org_name,
        parcelId: r.parcel_id,
        parcelName: r.parcel_name,
        parcelCode: r.parcel_code,
        farmName: r.farm_name,
        sharedBy: r.shared_by,
        sections: r.sections as string[],
        message: r.message,
        expiresAt: r.expires_at,
        createdAt: r.created_at,
      }));
    });
  }

  private async requireShare(c: PoolClient, orgId: string, shareId: string, lock = false) {
    if (lock) await c.query('SELECT 1 FROM passport_shares WHERE id = $1 AND org_id = $2 FOR UPDATE', [shareId, orgId]);
    const r = (await c.query(`${SHARE_SELECT} WHERE s.id = $1 AND s.org_id = $2`, [shareId, orgId])).rows[0];
    if (!r) throw new NotFoundException({ message: 'Share not found', code: 'share_not_found' });
    return toShare(r);
  }
}
