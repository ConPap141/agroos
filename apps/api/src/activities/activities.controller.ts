import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import {
  ActivityQuery,
  ActivityQuerySchema,
  CorrectActivityInput,
  CorrectActivitySchema,
  CreateActivityInput,
  CreateActivitySchema,
  CreateProductInput,
  CreateProductSchema,
  UpdateProductInput,
  UpdateProductSchema,
  UploadAttachmentSchema,
  VoidActivityInput,
  VoidActivitySchema,
} from '@agroos/shared';
import { z } from 'zod';
import { CurrentActor, CurrentUser, RequirePermission, Tenant } from '../auth/decorators';
import type { Actor, AuthUser, TenantContext } from '../auth/types';
import { ZodApiBody, ZodPipe } from '../common/zod';
import { ActivitiesService } from './activities.service';
import { AttachmentsService, StoredFile } from './attachments.service';
import { ProductsService } from './products.service';

// Multer's own cap is generous; the service applies the configured limit with a clear error.
// defParamCharset: file names are UTF-8 (Greek names would otherwise arrive garbled).
const upload = FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: ((Number(process.env.UPLOAD_MAX_MB) || 15) + 1) * 1024 * 1024, files: 1 }, defParamCharset: 'utf8' } as any);

export function sendFile(res: Response, f: StoredFile) {
  res.set({
    'Content-Type': f.contentType,
    'Content-Length': String(f.data.length),
    'Content-Disposition': `${f.contentType === 'application/pdf' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
    'Cache-Control': 'private, max-age=3600',
    // Uploaded files can never run scripts or load anything, even if opened directly.
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'X-Content-Type-Options': 'nosniff',
  });
  res.send(f.data);
}

@ApiTags('activities')
@ApiBearerAuth()
@Controller('organizations/:orgId')
export class ActivitiesController {
  constructor(
    private readonly activities: ActivitiesService,
    private readonly products: ProductsService,
    private readonly attachments: AttachmentsService,
  ) {}

  // ----- product catalogue -----

  @Get('products')
  @RequirePermission('activity:read')
  listProducts(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Query('includeArchived') all?: string) {
    return this.products.list(user.id, tenant, all === 'true');
  }

  @Post('products')
  @RequirePermission('activity:write')
  @ZodApiBody(CreateProductSchema)
  createProduct(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Body(new ZodPipe(CreateProductSchema)) body: CreateProductInput) {
    return this.products.create(actor, tenant, body);
  }

  @Patch('products/:productId')
  @RequirePermission('activity:write')
  @ZodApiBody(UpdateProductSchema)
  updateProduct(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body(new ZodPipe(UpdateProductSchema)) body: UpdateProductInput,
  ) {
    return this.products.update(actor, tenant, productId, body);
  }

  // ----- activities -----

  @Get('activities')
  @RequirePermission('activity:read')
  list(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Query(new ZodPipe(ActivityQuerySchema)) q: ActivityQuery) {
    return this.activities.list(user.id, tenant, q);
  }

  @Get('activity-people')
  @RequirePermission('activity:write')
  people(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext) {
    return this.activities.people(user.id, tenant);
  }

  @Get('activities/:activityId')
  @RequirePermission('activity:read')
  get(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Param('activityId', ParseUUIDPipe) id: string) {
    return this.activities.get(user.id, tenant, id);
  }

  @Post('parcels/:parcelId/activities')
  @RequirePermission('activity:write')
  @ZodApiBody(CreateActivitySchema)
  create(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Body(new ZodPipe(CreateActivitySchema)) body: CreateActivityInput,
  ) {
    return this.activities.create(actor, tenant, parcelId, body);
  }

  /** Corrects an activity: the current version is kept as history and a new version replaces it. */
  @Post('activities/:activityId/corrections')
  @RequirePermission('activity:write')
  @ZodApiBody(CorrectActivitySchema)
  correct(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('activityId', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CorrectActivitySchema)) body: CorrectActivityInput,
  ) {
    return this.activities.correct(actor, tenant, id, body);
  }

  @Post('activities/:activityId/void')
  @HttpCode(200)
  @RequirePermission('activity:write')
  @ZodApiBody(VoidActivitySchema)
  void(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('activityId', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(VoidActivitySchema)) body: VoidActivityInput,
  ) {
    return this.activities.void(actor, tenant, id, body.reason);
  }

  // ----- photos and documents -----

  @Post('activities/:activityId/attachments')
  @RequirePermission('activity:write')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(upload)
  uploadAttachment(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('activityId', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body(new ZodPipe(UploadAttachmentSchema)) body: z.infer<typeof UploadAttachmentSchema>,
  ) {
    return this.attachments.upload(actor, tenant, id, file, body.caption, body.id);
  }

  @Get('attachments/:attachmentId/content')
  @RequirePermission('activity:read')
  async content(
    @CurrentUser() user: AuthUser,
    @Tenant() tenant: TenantContext,
    @Param('attachmentId', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    sendFile(res, await this.attachments.content(user.id, tenant, id));
  }

  @Post('attachments/:attachmentId/remove')
  @HttpCode(204)
  @RequirePermission('activity:write')
  async remove(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Param('attachmentId', ParseUUIDPipe) id: string) {
    await this.attachments.remove(actor, tenant, id);
  }
}

