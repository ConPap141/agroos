import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  CreateCropCategoryInput,
  CreateCropCategorySchema,
  CreateCropSeasonInput,
  CreateCropSeasonSchema,
  CreateCropVarietyInput,
  CreateCropVarietySchema,
  EndCropSeasonInput,
  EndCropSeasonSchema,
  UpdateCropSeasonInput,
  UpdateCropSeasonSchema,
} from '@agroos/shared';
import { z } from 'zod';
import { CurrentActor, CurrentUser, RequirePermission, Tenant } from '../auth/decorators';
import type { Actor, AuthUser, TenantContext } from '../auth/types';
import { ZodApiBody, ZodPipe } from '../common/zod';
import { CropsService } from './crops.service';

@ApiTags('crops')
@ApiBearerAuth()
@Controller('organizations/:orgId')
export class CropsController {
  constructor(private readonly crops: CropsService) {}

  /** Categories (with cultivation model) and varieties: the system catalogue plus this organization's own. */
  @Get('crop-catalog')
  @RequirePermission('crop:read')
  catalog(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext) {
    return this.crops.catalog(user.id, tenant);
  }

  @Post('crop-categories')
  @RequirePermission('crop:write')
  @ZodApiBody(CreateCropCategorySchema)
  createCategory(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Body(new ZodPipe(CreateCropCategorySchema)) body: CreateCropCategoryInput) {
    return this.crops.createCategory(actor, tenant, body);
  }

  @Post('crop-varieties')
  @RequirePermission('crop:write')
  @ZodApiBody(CreateCropVarietySchema)
  createVariety(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Body(new ZodPipe(CreateCropVarietySchema)) body: CreateCropVarietyInput) {
    return this.crops.createVariety(actor, tenant, body);
  }

  @Get('crops/summary')
  @RequirePermission('crop:read')
  summary(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext) {
    return this.crops.summary(user.id, tenant);
  }

  @Get('crop-seasons')
  @RequirePermission('crop:read')
  list(
    @CurrentUser() user: AuthUser,
    @Tenant() tenant: TenantContext,
    @Query(new ZodPipe(z.object({ status: z.enum(['active', 'ended']).default('active') }))) q: { status: 'active' | 'ended' },
  ) {
    return this.crops.list(user.id, tenant, q.status);
  }

  /** Current crops and rotation history of one parcel, with its free area. */
  @Get('parcels/:parcelId/crop-seasons')
  @RequirePermission('crop:read')
  forParcel(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Param('parcelId', ParseUUIDPipe) parcelId: string) {
    return this.crops.forParcel(user.id, tenant, parcelId);
  }

  @Post('parcels/:parcelId/crop-seasons')
  @RequirePermission('crop:write')
  @ZodApiBody(CreateCropSeasonSchema)
  create(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Body(new ZodPipe(CreateCropSeasonSchema)) body: CreateCropSeasonInput,
  ) {
    return this.crops.create(actor, tenant, parcelId, body);
  }

  @Patch('crop-seasons/:seasonId')
  @RequirePermission('crop:write')
  @ZodApiBody(UpdateCropSeasonSchema)
  update(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('seasonId', ParseUUIDPipe) seasonId: string,
    @Body(new ZodPipe(UpdateCropSeasonSchema)) body: UpdateCropSeasonInput,
  ) {
    return this.crops.update(actor, tenant, seasonId, body);
  }

  @Post('crop-seasons/:seasonId/end')
  @RequirePermission('crop:write')
  @ZodApiBody(EndCropSeasonSchema)
  end(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('seasonId', ParseUUIDPipe) seasonId: string,
    @Body(new ZodPipe(EndCropSeasonSchema)) body: EndCropSeasonInput,
  ) {
    return this.crops.end(actor, tenant, seasonId, body);
  }
}
