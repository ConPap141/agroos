import {
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { CreateInvitationInput } from '@agroos/shared';
import { AuditService } from '../audit/audit.service';
import type { Actor, AuthUser, TenantContext } from '../auth/types';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { MAILER, Mailer } from '../mail/mailer';
import { countSeats, roleIdFor } from './members.service';

const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest();

function toInvitation(r: Record<string, any>) {
  return {
    id: r.id,
    email: r.email,
    role: r.role,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    expired: new Date(r.expires_at).getTime() <= Date.now(),
  };
}

@Injectable()
export class InvitationsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async create(actor: Actor, inviter: AuthUser, tenant: TenantContext, input: CreateInvitationInput) {
    if (input.role === 'owner' && tenant.role !== 'owner') {
      throw new ForbiddenException({ message: 'Only an owner can invite owners', code: 'owner_required' });
    }

    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const member = await c.query(
        `SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
         WHERE m.org_id = $1 AND u.email = $2 AND m.status <> 'revoked'`,
        [tenant.orgId, input.email],
      );
      if (member.rowCount) throw new ConflictException({ message: 'Already a member', code: 'already_member' });

      const pending = await c.query(
        `SELECT id, expires_at FROM invitations
         WHERE org_id = $1 AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL FOR UPDATE`,
        [tenant.orgId, input.email],
      );
      if (pending.rows[0]) {
        if (new Date(pending.rows[0].expires_at).getTime() > Date.now()) {
          throw new ConflictException({ message: 'An invitation is already pending', code: 'already_invited' });
        }
        // Expired invitation: retire it so a fresh one can be issued.
        await c.query('UPDATE invitations SET revoked_at = now() WHERE id = $1', [pending.rows[0].id]);
      }

      await this.entitlements.assertWithinLimit(c, tenant.orgId, 'max_members', await countSeats(c, tenant.orgId));

      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now() + this.config.INVITATION_TTL_HOURS * 3600_000);
      const { rows } = await c.query(
        `INSERT INTO invitations (org_id, email, role_id, token_hash, invited_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [tenant.orgId, input.email, await roleIdFor(c, input.role), hashToken(token), actor.userId, expiresAt],
      );
      const invitation = toInvitation({ ...rows[0], role: input.role });
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'invitation',
        entityId: invitation.id,
        action: 'created',
        after: { email: invitation.email, role: invitation.role, expiresAt: invitation.expiresAt },
      });

      const org = (await c.query('SELECT name FROM organizations WHERE id = $1', [tenant.orgId])).rows[0];
      // Sent before commit: if delivery fails, no orphaned invitation is left behind.
      await this.mailer.sendInvitation({
        to: input.email,
        organizationName: org.name,
        inviterEmail: inviter.email,
        role: input.role,
        acceptUrl: `${this.config.APP_BASE_URL}/invitations/accept#token=${token}`,
        expiresAt,
      });
      return invitation;
    });
  }

  async listPending(userId: string, tenant: TenantContext) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { rows } = await c.query(
        `SELECT i.*, r.key AS role FROM invitations i JOIN roles r ON r.id = i.role_id
         WHERE i.org_id = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL
         ORDER BY i.created_at DESC`,
        [tenant.orgId],
      );
      return rows.map(toInvitation);
    });
  }

  async revoke(actor: Actor, tenant: TenantContext, invitationId: string) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const pending = await c.query(
        `SELECT i.id, r.key AS role FROM invitations i JOIN roles r ON r.id = i.role_id
         WHERE i.id = $1 AND i.org_id = $2 AND i.accepted_at IS NULL AND i.revoked_at IS NULL
         FOR UPDATE OF i`,
        [invitationId, tenant.orgId],
      );
      if (!pending.rows[0]) throw new NotFoundException({ message: 'Invitation not found', code: 'invitation_not_found' });
      // Same rule as creating one: only an owner can cancel an invitation for a new owner.
      if (pending.rows[0].role === 'owner' && tenant.role !== 'owner') {
        throw new ForbiddenException({ message: 'Only an owner can cancel an owner invitation', code: 'owner_required' });
      }
      const { rows } = await c.query('UPDATE invitations SET revoked_at = now() WHERE id = $1 RETURNING id, email', [
        invitationId,
      ]);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'invitation',
        entityId: invitationId,
        action: 'revoked',
        before: { email: rows[0].email },
      });
    });
  }

  /** The signed-in user accepts an invitation addressed to their own email. */
  async accept(actor: Actor, user: AuthUser, token: string) {
    return this.db.tx({ userId: user.id }, async (c) => {
      const { rows } = await c.query('SELECT * FROM app_find_invitation($1)', [hashToken(token)]);
      const inv = rows[0];
      if (!inv) throw new NotFoundException({ message: 'Invitation not found', code: 'invitation_not_found' });
      if (inv.revoked_at) throw new GoneException({ message: 'Invitation was cancelled', code: 'invitation_revoked' });
      if (inv.accepted_at) throw new GoneException({ message: 'Invitation was already used', code: 'invitation_used' });
      if (new Date(inv.expires_at).getTime() <= Date.now()) {
        throw new GoneException({ message: 'Invitation has expired', code: 'invitation_expired' });
      }
      if (inv.email !== user.email) {
        throw new ForbiddenException({
          message: 'This invitation was sent to a different email address',
          code: 'invitation_email_mismatch',
        });
      }

      // Membership confirmed by a valid token for this email: enter the organization's scope.
      await this.db.setOrg(c, inv.org_id);
      const org = (await c.query('SELECT id, status FROM organizations WHERE id = $1', [inv.org_id])).rows[0];
      if (!org || org.status !== 'active') {
        throw new GoneException({ message: 'Organization is no longer active', code: 'organization_inactive' });
      }

      // This pending invitation already holds a seat, so accepting adds none.
      await this.entitlements.assertWithinLimit(c, inv.org_id, 'max_members', await countSeats(c, inv.org_id), 0);

      const existing = (
        await c.query('SELECT id, status FROM memberships WHERE org_id = $1 AND user_id = $2 FOR UPDATE', [
          inv.org_id,
          user.id,
        ])
      ).rows[0];
      let membershipId: string;
      if (existing && existing.status !== 'revoked') {
        throw new ConflictException({ message: 'Already a member', code: 'already_member' });
      } else if (existing) {
        await c.query(
          `UPDATE memberships SET status = 'active', role_id = $2, joined_at = now(),
                  invited_by = (SELECT invited_by FROM invitations WHERE id = $3),
                  revoked_at = NULL, revoked_by = NULL
           WHERE id = $1`,
          [existing.id, inv.role_id, inv.id],
        );
        membershipId = existing.id;
      } else {
        const ins = await c.query(
          `INSERT INTO memberships (org_id, user_id, role_id, invited_by)
           SELECT $1, $2, $3, invited_by FROM invitations WHERE id = $4
           RETURNING id`,
          [inv.org_id, user.id, inv.role_id, inv.id],
        );
        membershipId = ins.rows[0].id;
      }

      await c.query('UPDATE invitations SET accepted_at = now(), accepted_by = $2 WHERE id = $1', [inv.id, user.id]);
      const role = (await c.query('SELECT key FROM roles WHERE id = $1', [inv.role_id])).rows[0].key;

      await this.audit.record(c, actor, {
        orgId: inv.org_id,
        entityType: 'invitation',
        entityId: inv.id,
        action: 'accepted',
      });
      await this.audit.record(c, actor, {
        orgId: inv.org_id,
        entityType: 'membership',
        entityId: membershipId,
        action: existing ? 'reactivated' : 'created',
        after: { userId: user.id, role },
      });
      return { organizationId: inv.org_id, membershipId, role };
    });
  }
}
