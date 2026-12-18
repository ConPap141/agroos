import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { SystemRole, UpdateMembershipInput } from '@agroos/shared';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { DbService } from '../db/db.service';

function toMember(r: Record<string, any>) {
  return {
    id: r.id,
    userId: r.user_id,
    email: r.email,
    fullName: r.full_name,
    role: r.role,
    status: r.status,
    joinedAt: r.joined_at,
  };
}

const MEMBER_SELECT = `
  SELECT m.id, m.user_id, m.status, m.joined_at, u.email, u.full_name, r.key AS role
  FROM memberships m
  JOIN users u ON u.id = m.user_id
  JOIN roles r ON r.id = m.role_id`;

export async function roleIdFor(c: PoolClient, role: SystemRole | string): Promise<string> {
  const { rows } = await c.query(
    `SELECT id FROM roles WHERE key = $1 AND (org_id IS NULL OR org_id = app_org_id())
     ORDER BY org_id NULLS FIRST LIMIT 1`,
    [role],
  );
  if (!rows[0]) throw new NotFoundException({ message: 'Role not found', code: 'role_not_found' });
  return rows[0].id;
}

/** Seats = members who are not revoked + invitations still pending and unexpired. */
export async function countSeats(c: PoolClient, orgId: string): Promise<number> {
  const { rows } = await c.query(
    `SELECT
       (SELECT count(*) FROM memberships WHERE org_id = $1 AND status <> 'revoked') +
       (SELECT count(*) FROM invitations WHERE org_id = $1 AND accepted_at IS NULL
          AND revoked_at IS NULL AND expires_at > now()) AS seats`,
    [orgId],
  );
  return Number(rows[0].seats);
}

@Injectable()
export class MembersService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  async list(userId: string, tenant: TenantContext) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { rows } = await c.query(`${MEMBER_SELECT} WHERE m.org_id = $1 AND m.status <> 'revoked' ORDER BY m.joined_at`, [
        tenant.orgId,
      ]);
      return rows.map(toMember);
    });
  }

  async update(actor: Actor, tenant: TenantContext, membershipId: string, input: UpdateMembershipInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const target = await this.lockTarget(c, tenant.orgId, membershipId);
      this.assertCanManage(tenant, target.role, input.role);

      const losesOwner =
        target.role === 'owner' && ((input.role !== undefined && input.role !== 'owner') || input.status === 'suspended');
      if (losesOwner) await this.assertAnotherOwner(c, tenant.orgId, membershipId);

      const params: unknown[] = [membershipId];
      const sets: string[] = [];
      if (input.role !== undefined) {
        params.push(await roleIdFor(c, input.role));
        sets.push(`role_id = $${params.length}`);
      }
      if (input.status !== undefined) {
        params.push(input.status);
        sets.push(`status = $${params.length}`);
      }
      await c.query(`UPDATE memberships SET ${sets.join(', ')} WHERE id = $1`, params);
      const after = toMember((await c.query(`${MEMBER_SELECT} WHERE m.id = $1`, [membershipId])).rows[0]);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'membership',
        entityId: membershipId,
        action: 'updated',
        before: toMember(target),
        after,
      });
      return after;
    });
  }

  /** Revocation keeps the row (history) and blocks access from the next request. */
  async revoke(actor: Actor, tenant: TenantContext, membershipId: string) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const target = await this.lockTarget(c, tenant.orgId, membershipId);
      this.assertCanManage(tenant, target.role);
      if (target.role === 'owner') await this.assertAnotherOwner(c, tenant.orgId, membershipId);

      await c.query(`UPDATE memberships SET status = 'revoked', revoked_at = now(), revoked_by = $2 WHERE id = $1`, [
        membershipId,
        actor.userId,
      ]);
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'membership',
        entityId: membershipId,
        action: 'revoked',
        before: toMember(target),
      });
    });
  }

  private async lockTarget(c: PoolClient, orgId: string, membershipId: string) {
    const { rows } = await c.query(
      `${MEMBER_SELECT} WHERE m.id = $1 AND m.org_id = $2 AND m.status <> 'revoked' FOR UPDATE OF m`,
      [membershipId, orgId],
    );
    if (!rows[0]) throw new NotFoundException({ message: 'Member not found', code: 'member_not_found' });
    return rows[0];
  }

  /** Only owners may change owners or grant the owner role. */
  private assertCanManage(tenant: TenantContext, targetRole: string, newRole?: string) {
    if ((targetRole === 'owner' || newRole === 'owner') && tenant.role !== 'owner') {
      throw new ForbiddenException({ message: 'Only an owner can manage owners', code: 'owner_required' });
    }
  }

  /** An organization must always keep at least one active owner. */
  private async assertAnotherOwner(c: PoolClient, orgId: string, excludingMembershipId: string) {
    const { rows } = await c.query(
      `SELECT m.id FROM memberships m JOIN roles r ON r.id = m.role_id
       WHERE m.org_id = $1 AND r.key = 'owner' AND m.status = 'active' AND m.id <> $2
       FOR UPDATE OF m`,
      [orgId, excludingMembershipId],
    );
    if (rows.length === 0) {
      throw new ConflictException({
        message: 'An organization must keep at least one active owner',
        code: 'last_owner',
      });
    }
  }
}
