import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SyncPullQuery, SyncPullQuerySchema, SyncPushInput, SyncPushSchema } from '@agroos/shared';
import { CurrentActor, CurrentUser, RequirePermission, Tenant } from '../auth/decorators';
import { Actor, AuthUser, TenantContext } from '../auth/types';
import { ZodPipe } from '../common/zod';
import { SyncService } from './sync.service';

/**
 * Mobile sync. Both routes are open to every member; what each operation or entity needs is
 * checked inside (activity:write for a spraying, plant:read for trees, and so on).
 */
@ApiTags('sync')
@ApiBearerAuth()
@Controller('organizations/:orgId/sync')
export class SyncController {
  constructor(private readonly sync: SyncService) {}

  @Post('push')
  @HttpCode(200)
  @RequirePermission('org:read')
  push(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Body(new ZodPipe(SyncPushSchema)) body: SyncPushInput) {
    return this.sync.push(actor, tenant, body);
  }

  @Get('pull/:entity')
  @RequirePermission('org:read')
  pull(
    @CurrentUser() user: AuthUser,
    @Tenant() tenant: TenantContext,
    @Param('entity') entity: string,
    @Query(new ZodPipe(SyncPullQuerySchema)) q: SyncPullQuery,
  ) {
    return this.sync.pull(user.id, tenant, entity, q);
  }
}
