import type { Request } from 'express';
import type { Permission, SystemRole } from '@agroos/shared';

export interface AuthUser {
  /** users.id (internal). */
  id: string;
  /** Subject from the identity provider. */
  authUserId: string;
  email: string;
  /** Authenticator assurance level from the identity provider: aal1, or aal2 when MFA was used. */
  aal: string;
}

export interface TenantContext {
  orgId: string;
  membershipId: string;
  role: SystemRole | string;
  permissions: ReadonlySet<Permission>;
}

export interface Actor {
  userId: string;
  ip?: string;
  userAgent?: string;
}

export interface AppRequest extends Request {
  user?: AuthUser;
  /** The verified bearer token, for asking the identity provider about this user. */
  accessToken?: string;
  tenant?: TenantContext;
}

export function actorFrom(req: AppRequest): Actor {
  return {
    userId: req.user!.id,
    ip: req.ip,
    userAgent: req.get('user-agent')?.slice(0, 500),
  };
}
