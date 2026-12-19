import { Throttle } from '@nestjs/throttler';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AcceptInvitationSchema,
  AuditQuerySchema,
  CreateInvitationInput,
  CreateInvitationSchema,
  CreateOrganizationInput,
  CreateOrganizationSchema,
  ROLE_LABELS,
  ROLE_PERMISSIONS,
  SYSTEM_ROLES,
  UpdateMembershipInput,
  UpdateMembershipSchema,
  UpdateOrganizationInput,
  UpdateOrganizationSchema,
} from '@agroos/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentActor, CurrentUser, RequireConfirmedEmail, RequirePermission, Tenant } from '../auth/decorators';
import type { Actor, AuthUser, TenantContext } from '../auth/types';
import { ZodApiBody, ZodPipe } from '../common/zod';
import { DbService } from '../db/db.service';
import { InvitationsService } from './invitations.service';
import { MembersService } from './members.service';
import { OrganizationsService } from './organizations.service';

@ApiTags('organizations')
@ApiBearerAuth()
@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly orgs: OrganizationsService) {}

  @Post()
  @ZodApiBody(CreateOrganizationSchema)
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(CreateOrganizationSchema)) body: CreateOrganizationInput) {
    return this.orgs.create(actor, body);
  }

  /** Organizations the caller is an active member of. */
  @Get()
  listMine(@CurrentUser() user: AuthUser) {
    return this.orgs.listMine(user.id);
  }

  @Get(':orgId')
  @RequirePermission('org:read')
  get(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext) {
    return this.orgs.get(user.id, tenant);
  }

  @Patch(':orgId')
  @RequirePermission('org:manage')
  @ZodApiBody(UpdateOrganizationSchema)
  update(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Body(new ZodPipe(UpdateOrganizationSchema)) body: UpdateOrganizationInput,
  ) {
    return this.orgs.update(actor, tenant, body);
  }

  @Get(':orgId/entitlements')
  @RequirePermission('org:read')
  entitlements(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext) {
    return this.orgs.getEntitlements(user.id, tenant);
  }
}

@ApiTags('members')
@ApiBearerAuth()
@Controller('organizations/:orgId/members')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @RequirePermission('members:read')
  list(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext) {
    return this.members.list(user.id, tenant);
  }

  @Patch(':membershipId')
  @RequirePermission('members:manage')
  @ZodApiBody(UpdateMembershipSchema)
  update(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
    @Body(new ZodPipe(UpdateMembershipSchema)) body: UpdateMembershipInput,
  ) {
    return this.members.update(actor, tenant, membershipId, body);
  }

  @Delete(':membershipId')
  @HttpCode(204)
  @RequirePermission('members:manage')
  revoke(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
  ) {
    return this.members.revoke(actor, tenant, membershipId);
  }
}

@ApiTags('invitations')
@ApiBearerAuth()
@Controller()
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Post('organizations/:orgId/invitations')
  @RequirePermission('members:manage')
  @ZodApiBody(CreateInvitationSchema)
  create(
    @CurrentActor() actor: Actor,
    @CurrentUser() user: AuthUser,
    @Tenant() tenant: TenantContext,
    @Body(new ZodPipe(CreateInvitationSchema)) body: CreateInvitationInput,
  ) {
    return this.invitations.create(actor, user, tenant, body);
  }

  @Get('organizations/:orgId/invitations')
  @RequirePermission('members:manage')
  list(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext) {
    return this.invitations.listPending(user.id, tenant);
  }

  @Delete('organizations/:orgId/invitations/:invitationId')
  @HttpCode(204)
  @RequirePermission('members:manage')
  revoke(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('invitationId', ParseUUIDPipe) invitationId: string,
  ) {
    return this.invitations.revoke(actor, tenant, invitationId);
  }

  // Tokens are random, but guessing is still slowed down.
  @Throttle({ default: { limit: () => (process.env.NODE_ENV === 'test' ? 10_000 : 20), ttl: 60_000 } })
  @Post('invitations/accept')
  @RequireConfirmedEmail()
  @HttpCode(200)
  @ZodApiBody(AcceptInvitationSchema)
  accept(
    @CurrentActor() actor: Actor,
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(AcceptInvitationSchema)) body: z.infer<typeof AcceptInvitationSchema>,
  ) {
    return this.invitations.accept(actor, user, body.token);
  }
}

@ApiTags('audit')
@ApiBearerAuth()
@Controller('organizations/:orgId/audit-events')
export class AuditController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('audit:read')
  list(
    @CurrentUser() user: AuthUser,
    @Tenant() tenant: TenantContext,
    @Query(new ZodPipe(AuditQuerySchema)) query: z.infer<typeof AuditQuerySchema>,
  ) {
    return this.db.tx({ userId: user.id, orgId: tenant.orgId }, (c) => this.audit.list(c, query));
  }
}

@ApiTags('roles')
@ApiBearerAuth()
@Controller('roles')
export class RolesController {
  /** System roles with their labels and permissions, for invitation and member screens. */
  @Get()
  list() {
    return SYSTEM_ROLES.map((key) => ({ key, labels: ROLE_LABELS[key], permissions: ROLE_PERMISSIONS[key] }));
  }
}
