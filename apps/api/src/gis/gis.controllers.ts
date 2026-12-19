import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  AddCadastralReferenceInput,
  AddCadastralReferenceSchema,
  CreateBoundaryVersionInput,
  CreateBoundaryVersionSchema,
  CreateFarmInput,
  CreateFarmSchema,
  CreateParcelInput,
  CreateParcelSchema,
  ImportParcelsInput,
  ImportParcelsSchema,
  ParcelQuerySchema,
  UpdateFarmInput,
  UpdateFarmSchema,
  UpdateParcelInput,
  UpdateParcelSchema,
} from '@agroos/shared';
import { z } from 'zod';
import { CurrentActor, CurrentUser, RequirePermission, Tenant } from '../auth/decorators';
import type { Actor, AuthUser, TenantContext } from '../auth/types';
import { ZodApiBody, ZodPipe } from '../common/zod';
import { FarmsService } from './farms.service';
import { ParcelsService } from './parcels.service';

@ApiTags('farms')
@ApiBearerAuth()
@Controller('organizations/:orgId/farms')
export class FarmsController {
  constructor(private readonly farms: FarmsService) {}

  @Get()
  @RequirePermission('farm:read')
  list(
    @CurrentUser() user: AuthUser,
    @Tenant() tenant: TenantContext,
    @Query(new ZodPipe(z.object({ includeArchived: z.enum(['true', 'false']).default('false') })))
    q: { includeArchived: 'true' | 'false' },
  ) {
    return this.farms.list(user.id, tenant, q.includeArchived === 'true');
  }

  @Post()
  @RequirePermission('farm:write')
  @ZodApiBody(CreateFarmSchema)
  create(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Body(new ZodPipe(CreateFarmSchema)) body: CreateFarmInput) {
    return this.farms.create(actor, tenant, body);
  }

  @Patch(':farmId')
  @RequirePermission('farm:write')
  @ZodApiBody(UpdateFarmSchema)
  update(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('farmId', ParseUUIDPipe) farmId: string,
    @Body(new ZodPipe(UpdateFarmSchema)) body: UpdateFarmInput,
  ) {
    return this.farms.update(actor, tenant, farmId, body);
  }
}

@ApiTags('parcels')
@ApiBearerAuth()
@Controller('organizations/:orgId/parcels')
export class ParcelsController {
  constructor(private readonly parcels: ParcelsService) {}

  @Get()
  @RequirePermission('parcel:read')
  list(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Query(new ZodPipe(ParcelQuerySchema)) q: z.infer<typeof ParcelQuerySchema>) {
    return this.parcels.list(user.id, tenant, q);
  }

  /** Map layer: GeoJSON FeatureCollection of current boundaries, filtered by bbox. */
  @Get('geojson')
  @RequirePermission('parcel:read')
  geojson(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Query(new ZodPipe(ParcelQuerySchema)) q: z.infer<typeof ParcelQuerySchema>) {
    return this.parcels.featureCollection(user.id, tenant, q);
  }

  @Get('export')
  @RequirePermission('parcel:read')
  async export(
    @CurrentUser() user: AuthUser,
    @Tenant() tenant: TenantContext,
    @Query(new ZodPipe(z.object({ format: z.enum(['geojson', 'kml']), farmId: z.uuid().optional() })))
    q: { format: 'geojson' | 'kml'; farmId?: string },
    @Res() res: Response,
  ) {
    const body = await this.parcels.export(user.id, tenant, q.format, q.farmId);
    const stamp = new Date().toISOString().slice(0, 10);
    res
      .type(q.format === 'geojson' ? 'application/geo+json' : 'application/vnd.google-earth.kml+xml')
      .attachment(`agroos-parcels-${stamp}.${q.format === 'geojson' ? 'geojson' : 'kml'}`)
      .send(body);
  }

  @Post()
  @RequirePermission('parcel:write')
  @ZodApiBody(CreateParcelSchema)
  create(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Body(new ZodPipe(CreateParcelSchema)) body: CreateParcelInput) {
    return this.parcels.create(actor, tenant, body);
  }

  @Post('import')
  @HttpCode(200)
  @RequirePermission('parcel:write')
  @ZodApiBody(ImportParcelsSchema)
  import(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Body(new ZodPipe(ImportParcelsSchema)) body: ImportParcelsInput) {
    return this.parcels.import(actor, tenant, body);
  }

  @Get(':parcelId')
  @RequirePermission('parcel:read')
  get(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Param('parcelId', ParseUUIDPipe) parcelId: string) {
    return this.parcels.get(user.id, tenant, parcelId);
  }

  @Patch(':parcelId')
  @RequirePermission('parcel:write')
  @ZodApiBody(UpdateParcelSchema)
  update(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Body(new ZodPipe(UpdateParcelSchema)) body: UpdateParcelInput,
  ) {
    return this.parcels.update(actor, tenant, parcelId, body);
  }

  @Delete(':parcelId')
  @RequirePermission('parcel:write')
  remove(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Param('parcelId', ParseUUIDPipe) parcelId: string) {
    return this.parcels.remove(actor, tenant, parcelId);
  }

  @Get(':parcelId/boundary-versions')
  @RequirePermission('parcel:read')
  versions(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Param('parcelId', ParseUUIDPipe) parcelId: string) {
    return this.parcels.versions(user.id, tenant, parcelId);
  }

  @Post(':parcelId/boundary-versions')
  @RequirePermission('parcel:write')
  @ZodApiBody(CreateBoundaryVersionSchema)
  addVersion(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Body(new ZodPipe(CreateBoundaryVersionSchema)) body: CreateBoundaryVersionInput,
  ) {
    return this.parcels.addBoundaryVersion(actor, tenant, parcelId, body);
  }

  @Post(':parcelId/cadastral-references')
  @RequirePermission('parcel:write')
  @ZodApiBody(AddCadastralReferenceSchema)
  addCadastral(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Body(new ZodPipe(AddCadastralReferenceSchema)) body: AddCadastralReferenceInput,
  ) {
    return this.parcels.addCadastralReference(actor, tenant, parcelId, body);
  }

  @Delete(':parcelId/cadastral-references/:linkId')
  @HttpCode(204)
  @RequirePermission('parcel:write')
  endCadastral(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Param('linkId', ParseUUIDPipe) linkId: string,
  ) {
    return this.parcels.endCadastralLink(actor, tenant, parcelId, linkId);
  }
}

