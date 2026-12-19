import { Throttle } from '@nestjs/throttler';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  BulkPlantsInput,
  BulkPlantsSchema,
  LockPlantsInput,
  LockPlantsSchema,
  CreatePlantGroupInput,
  CreatePlantGroupSchema,
  CreatePlantInput,
  CreatePlantSchema,
  GroupMembersSchema,
  HealthCheckInput,
  HealthCheckSchema,
  PlantQuerySchema,
  RemovePlantInput,
  RemovePlantSchema,
  UpdatePlantInput,
  UpdatePlantSchema,
} from '@agroos/shared';
import { z } from 'zod';
import { CurrentActor, CurrentUser, RequirePermission, Tenant } from '../auth/decorators';
import type { Actor, AuthUser, TenantContext } from '../auth/types';
import { ZodApiBody, ZodPipe } from '../common/zod';
import { PlantsService } from './plants.service';

type Q = z.infer<typeof PlantQuerySchema>;

@ApiTags('plants')
@ApiBearerAuth()
@Controller('organizations/:orgId')
export class PlantsController {
  constructor(private readonly plants: PlantsService) {}

  /** Map layer: GeoJSON points in a viewport (bbox), at most 5,000; `truncated` says when there are more. */
  @Get('plants/geojson')
  @RequirePermission('plant:read')
  geojson(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Query(new ZodPipe(PlantQuerySchema)) q: Q) {
    return this.plants.featureCollection(user.id, tenant, q);
  }

  @Get('plants')
  @RequirePermission('plant:read')
  list(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Query(new ZodPipe(PlantQuerySchema)) q: Q) {
    return this.plants.list(user.id, tenant, q);
  }

  @Get('plants/:plantId')
  @RequirePermission('plant:read')
  get(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Param('plantId', ParseUUIDPipe) plantId: string) {
    return this.plants.get(user.id, tenant, plantId);
  }

  @Post('parcels/:parcelId/plants')
  @RequirePermission('plant:write')
  @ZodApiBody(CreatePlantSchema)
  create(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Body(new ZodPipe(CreatePlantSchema)) body: CreatePlantInput,
  ) {
    return this.plants.create(actor, tenant, parcelId, body);
  }

  @Post('parcels/:parcelId/plants/bulk')
  @HttpCode(200)
  @RequirePermission('plant:write')
  @ZodApiBody(BulkPlantsSchema)
  bulk(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Body(new ZodPipe(BulkPlantsSchema)) body: BulkPlantsInput,
  ) {
    return this.plants.bulk(actor, tenant, parcelId, body);
  }

  @Post('parcels/:parcelId/plants/lock')
  @HttpCode(200)
  @RequirePermission('plant:write')
  @ZodApiBody(LockPlantsSchema)
  lockAll(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Body(new ZodPipe(LockPlantsSchema)) body: LockPlantsInput,
  ) {
    return this.plants.lockAll(actor, tenant, parcelId, body);
  }

  @Patch('plants/:plantId')
  @RequirePermission('plant:write')
  @ZodApiBody(UpdatePlantSchema)
  update(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('plantId', ParseUUIDPipe) plantId: string,
    @Body(new ZodPipe(UpdatePlantSchema)) body: UpdatePlantInput,
  ) {
    return this.plants.update(actor, tenant, plantId, body);
  }

  @Post('plants/:plantId/health-checks')
  @RequirePermission('plant:write')
  @ZodApiBody(HealthCheckSchema)
  health(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('plantId', ParseUUIDPipe) plantId: string,
    @Body(new ZodPipe(HealthCheckSchema)) body: HealthCheckInput,
  ) {
    return this.plants.healthCheck(actor, tenant, plantId, body);
  }

  @Post('plants/:plantId/remove')
  @HttpCode(200)
  @RequirePermission('plant:write')
  @ZodApiBody(RemovePlantSchema)
  remove(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('plantId', ParseUUIDPipe) plantId: string,
    @Body(new ZodPipe(RemovePlantSchema)) body: RemovePlantInput,
  ) {
    return this.plants.remove(actor, tenant, plantId, body);
  }

  @Get('plant-groups')
  @RequirePermission('plant:read')
  groups(
    @CurrentUser() user: AuthUser,
    @Tenant() tenant: TenantContext,
    @Query(new ZodPipe(z.object({ parcelId: z.uuid().optional() }))) q: { parcelId?: string },
  ) {
    return this.plants.listGroups(user.id, tenant, q.parcelId);
  }

  @Post('plant-groups')
  @RequirePermission('plant:write')
  @ZodApiBody(CreatePlantGroupSchema)
  createGroup(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Body(new ZodPipe(CreatePlantGroupSchema)) body: CreatePlantGroupInput) {
    return this.plants.createGroup(actor, tenant, body);
  }

  @Patch('plant-groups/:groupId/members')
  @RequirePermission('plant:write')
  @ZodApiBody(GroupMembersSchema)
  members(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('groupId', ParseUUIDPipe) groupId: string,
    @Body(new ZodPipe(GroupMembersSchema)) body: z.infer<typeof GroupMembersSchema>,
  ) {
    return this.plants.updateMembers(actor, tenant, groupId, body.add, body.remove);
  }
}

/** QR labels: resolves a scanned token to the plant, for members of its organization. */
@ApiTags('plants')
@ApiBearerAuth()
@Controller('qr')
export class QrController {
  constructor(private readonly plants: PlantsService) {}

  @Throttle({ default: { limit: () => (process.env.NODE_ENV === 'test' ? 10_000 : 20), ttl: 60_000 } })
  @Get(':token')
  resolve(@CurrentUser() user: AuthUser, @Param('token') token: string) {
    return this.plants.resolveQr(user.id, String(token).slice(0, 64));
  }
}
