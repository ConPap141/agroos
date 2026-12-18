import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import {
  DocumentQuery,
  DocumentQuerySchema,
  UpdateDocumentInput,
  UpdateDocumentSchema,
  UploadDocumentInput,
  UploadDocumentSchema,
} from '@agroos/shared';
import { sendFile } from '../activities/activities.controller';
import { CurrentActor, CurrentUser, RequirePermission, Tenant } from '../auth/decorators';
import type { Actor, AuthUser, TenantContext } from '../auth/types';
import { ZodApiBody, ZodPipe } from '../common/zod';
import { DocumentsService } from './documents.service';

const upload = FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: ((Number(process.env.UPLOAD_MAX_MB) || 15) + 1) * 1024 * 1024, files: 1 }, defParamCharset: 'utf8' } as any);

@ApiTags('documents')
@ApiBearerAuth()
@Controller('organizations/:orgId/documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get()
  @RequirePermission('document:read')
  list(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Query(new ZodPipe(DocumentQuerySchema)) q: DocumentQuery) {
    return this.documents.list(user.id, tenant, q);
  }

  @Post()
  @RequirePermission('document:write')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(upload)
  create(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body(new ZodPipe(UploadDocumentSchema)) body: UploadDocumentInput,
  ) {
    return this.documents.upload(actor, tenant, file, body);
  }

  @Get(':documentId')
  @RequirePermission('document:read')
  get(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Param('documentId', ParseUUIDPipe) id: string) {
    return this.documents.get(user.id, tenant, id);
  }

  @Patch(':documentId')
  @RequirePermission('document:write')
  @ZodApiBody(UpdateDocumentSchema)
  update(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('documentId', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(UpdateDocumentSchema)) body: UpdateDocumentInput,
  ) {
    return this.documents.update(actor, tenant, id, body);
  }

  /** A new version of the document's file; the earlier ones stay in its history. */
  @Post(':documentId/versions')
  @RequirePermission('document:write')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(upload)
  addVersion(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('documentId', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body(new ZodPipe(UploadDocumentSchema)) body: UploadDocumentInput,
  ) {
    return this.documents.upload(actor, tenant, file, { note: body.note }, id);
  }

  @Get(':documentId/content')
  @RequirePermission('document:read')
  async content(
    @CurrentUser() user: AuthUser,
    @Tenant() tenant: TenantContext,
    @Param('documentId', ParseUUIDPipe) id: string,
    @Query('version', new ParseIntPipe({ optional: true })) version: number | undefined,
    @Res() res: Response,
  ) {
    sendFile(res, await this.documents.content(user.id, tenant, id, version));
  }

  @Post(':documentId/remove')
  @HttpCode(204)
  @RequirePermission('document:write')
  async remove(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Param('documentId', ParseUUIDPipe) id: string) {
    await this.documents.remove(actor, tenant, id);
  }
}
