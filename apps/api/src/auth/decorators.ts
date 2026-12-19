import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Permission } from '@agroos/shared';
import { actorFrom, AppRequest } from './types';

export const IS_PUBLIC = 'agroos:isPublic';
export const REQUIRED_PERMISSIONS = 'agroos:requiredPermissions';
export const REQUIRE_CONFIRMED_EMAIL = 'agroos:requireConfirmedEmail';

/** Route needs no authentication (health check, public pages). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Caller must hold every listed permission in the organization from the URL. */
export const RequirePermission = (...permissions: Permission[]) => SetMetadata(REQUIRED_PERMISSIONS, permissions);

/**
 * The caller acts on something addressed to their email (an invitation, a shared passport), so the
 * identity provider must confirm they really own that email.
 */
export const RequireConfirmedEmail = () => SetMetadata(REQUIRE_CONFIRMED_EMAIL, true);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest<AppRequest>().user!;
});

export const Tenant = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest<AppRequest>().tenant!;
});

export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  return actorFrom(ctx.switchToHttp().getRequest<AppRequest>());
});
