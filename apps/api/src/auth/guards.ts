import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Permission } from '@agroos/shared';
import { DbService } from '../db/db.service';
import { IS_PUBLIC, REQUIRE_CONFIRMED_EMAIL, REQUIRED_PERMISSIONS } from './decorators';
import { EMAIL_CONFIRMATION, EmailConfirmation } from './email-confirmation';
import { JwtVerifier } from './jwt-verifier';
import { AppRequest } from './types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 1. Authentication: verifies the bearer token and maps it to a users row. A user who has turned
 * on two-step verification is refused with password-only (aal1) tokens, on every route.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly verifier: JwtVerifier,
    private readonly db: DbService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const header = req.get('authorization') ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) throw new UnauthorizedException('Missing bearer token');

    let identity;
    try {
      identity = await this.verifier.verify(match[1]);
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }

    const user = await this.db.tx({}, async (c) => {
      const { rows } = await c.query('SELECT * FROM app_resolve_user($1, $2)', [identity.sub, identity.email]);
      return rows[0];
    });
    if (user.mfa_enabled && identity.aal !== 'aal2') {
      throw new UnauthorizedException({ message: 'Two-step verification required', code: 'mfa_required' });
    }
    req.accessToken = match[1];
    req.user = { id: user.id, authUserId: identity.sub, email: user.email, aal: identity.aal };
    return true;
  }
}

/**
 * 2. Tenant scope: for any route with :orgId, the caller must have an ACTIVE
 * membership in an ACTIVE organization. Anything else is reported as 404 so
 * the existence of other tenants' organizations is never revealed.
 */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly db: DbService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const raw = req.params?.orgId as string | string[] | undefined;
    if (raw === undefined || !req.user) return true;
    const orgId = Array.isArray(raw) ? raw[0] : raw;
    if (!orgId || !UUID_RE.test(orgId)) throw new NotFoundException('Organization not found');

    const row = await this.db.tx<Record<string, any> | undefined>({ userId: req.user.id, orgId }, async (c) => {
      const { rows } = await c.query(
        `SELECT m.id AS membership_id, r.key AS role,
                coalesce(array_agg(rp.permission_key) FILTER (WHERE rp.permission_key IS NOT NULL), '{}') AS permissions
         FROM memberships m
         JOIN organizations o ON o.id = m.org_id AND o.status = 'active'
         JOIN roles r ON r.id = m.role_id
         LEFT JOIN role_permissions rp ON rp.role_id = r.id
         WHERE m.org_id = $1 AND m.user_id = $2 AND m.status = 'active'
         GROUP BY m.id, r.key`,
        [orgId, req.user!.id],
      );
      return rows[0];
    });
    if (!row) throw new NotFoundException('Organization not found');

    req.tenant = {
      orgId,
      membershipId: row.membership_id,
      role: row.role,
      permissions: new Set(row.permissions as Permission[]),
    };
    return true;
  }
}

/** 3. Authorization: default deny for routes that declare required permissions. */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Permission[]>(REQUIRED_PERMISSIONS, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!required || required.length === 0) return true;

    const req = ctx.switchToHttp().getRequest<AppRequest>();
    if (!req.tenant) {
      // A permission-protected route without :orgId is a programming error.
      throw new InternalServerErrorException('Permission check without organization scope');
    }
    const missing = required.filter((p) => !req.tenant!.permissions.has(p));
    if (missing.length > 0) {
      throw new ForbiddenException({ message: 'Missing permission', code: 'forbidden', missing });
    }
    return true;
  }
}

/**
 * 4. Confirmed email: for routes marked RequireConfirmedEmail, the identity provider must confirm
 * that the caller owns the email in their token. Otherwise 403 email_unconfirmed.
 */
@Injectable()
export class ConfirmedEmailGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(EMAIL_CONFIRMATION) private readonly emails: EmailConfirmation,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<boolean>(REQUIRE_CONFIRMED_EMAIL, [ctx.getHandler(), ctx.getClass()]);
    if (!required) return true;
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    if (!req.user || !req.accessToken || !(await this.emails.isConfirmed(req.accessToken, req.user.email))) {
      throw new ForbiddenException({ message: 'Confirm your email address first', code: 'email_unconfirmed' });
    }
    return true;
  }
}
