import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { sendFile } from '../activities/activities.controller';
import { AttachmentsService } from '../activities/attachments.service';
import { DocumentsService } from '../documents/documents.service';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CreateShareInput, CreateShareSchema, UpdateShareInput, UpdateShareSchema } from '@agroos/shared';
import { z } from 'zod';
import { CurrentActor, CurrentUser, RequireConfirmedEmail, RequirePermission, Tenant } from '../auth/decorators';
import type { Actor, AuthUser, TenantContext } from '../auth/types';
import { ZodApiBody, ZodPipe } from '../common/zod';
import { PassportService } from './passport.service';
import { renderPassportPdf, type PdfLang } from './passport-pdf';

const PdfQuerySchema = z.object({ lang: z.enum(['el', 'en']).default('el') }).strict();

/** A passport as a downloadable PDF. Never cached: it reflects the live data. */
function sendPdf(res: Response, pdf: Buffer, name: string) {
  const safe = name.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 80) || 'passport';
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Length': String(pdf.length),
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safe)}.pdf`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.send(pdf);
}
import { SharesService } from './shares.service';

const ShareQuerySchema = z.object({ parcelId: z.uuid().optional() }).strict();

@ApiTags('passport')
@ApiBearerAuth()
@Controller('organizations/:orgId')
export class PassportController {
  constructor(
    private readonly passport: PassportService,
    private readonly shares: SharesService,
  ) {}

  /** The parcel's Digital Field Passport. Sections follow the caller's role permissions. */
  @Get('parcels/:parcelId/passport')
  @RequirePermission('passport:read')
  get(@CurrentUser() user: AuthUser, @Tenant() tenant: TenantContext, @Param('parcelId', ParseUUIDPipe) parcelId: string) {
    return this.passport.forMember(user.id, tenant, parcelId);
  }

  /** The same passport, as a PDF. Contains exactly the sections the caller may see. */
  @Get('parcels/:parcelId/passport.pdf')
  @RequirePermission('passport:read')
  async pdf(
    @CurrentUser() user: AuthUser,
    @Tenant() tenant: TenantContext,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Query(new ZodPipe(PdfQuerySchema)) q: z.infer<typeof PdfQuerySchema>,
    @Res() res: Response,
  ) {
    const passport = await this.passport.forMember(user.id, tenant, parcelId);
    sendPdf(res, await renderPassportPdf(passport, q.lang as PdfLang), `${passport.parcel.name} - passport`);
  }

  @Get('shares')
  @RequirePermission('passport:share')
  list(
    @CurrentUser() user: AuthUser,
    @Tenant() tenant: TenantContext,
    @Query(new ZodPipe(ShareQuerySchema)) q: z.infer<typeof ShareQuerySchema>,
  ) {
    return this.shares.list(user.id, tenant, q.parcelId);
  }

  @Post('parcels/:parcelId/shares')
  @RequirePermission('passport:share')
  @ZodApiBody(CreateShareSchema)
  create(
    @CurrentActor() actor: Actor,
    @CurrentUser() user: AuthUser,
    @Tenant() tenant: TenantContext,
    @Param('parcelId', ParseUUIDPipe) parcelId: string,
    @Body(new ZodPipe(CreateShareSchema)) body: CreateShareInput,
  ) {
    return this.shares.create(actor, user, tenant, parcelId, body);
  }

  @Patch('shares/:shareId')
  @RequirePermission('passport:share')
  @ZodApiBody(UpdateShareSchema)
  update(
    @CurrentActor() actor: Actor,
    @Tenant() tenant: TenantContext,
    @Param('shareId', ParseUUIDPipe) shareId: string,
    @Body(new ZodPipe(UpdateShareSchema)) body: UpdateShareInput,
  ) {
    return this.shares.update(actor, tenant, shareId, body);
  }

  @Post('shares/:shareId/revoke')
  @HttpCode(200)
  @RequirePermission('passport:share')
  revoke(@CurrentActor() actor: Actor, @Tenant() tenant: TenantContext, @Param('shareId', ParseUUIDPipe) shareId: string) {
    return this.shares.revoke(actor, tenant, shareId);
  }
}

/**
 * For recipients: passports other organizations have shared with the signed-in user. Shares are
 * addressed by email, so every route needs a confirmed email.
 */
@ApiTags('passport')
@ApiBearerAuth()
@RequireConfirmedEmail()
@Controller('shared')
export class SharedWithMeController {
  constructor(
    private readonly passport: PassportService,
    private readonly shares: SharesService,
    private readonly attachments: AttachmentsService,
    private readonly documents: DocumentsService,
  ) {}

  /** A document from a shared passport (needs the "documents" section; never ownership, cadastral or invoice documents). */
  @Get(':shareId/documents/:documentId/content')
  async document(
    @CurrentUser() user: AuthUser,
    @Param('shareId', ParseUUIDPipe) shareId: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Res() res: Response,
  ) {
    sendFile(res, await this.documents.sharedContent(user.id, shareId, documentId));
  }

  /** A photo from a shared passport (needs the "activities" section). */
  @Get(':shareId/attachments/:attachmentId/content')
  async attachment(
    @CurrentUser() user: AuthUser,
    @Param('shareId', ParseUUIDPipe) shareId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @Res() res: Response,
  ) {
    sendFile(res, await this.attachments.sharedContent(user.id, shareId, attachmentId));
  }

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.shares.sharedWithMe(user.id);
  }

  @Get(':shareId/passport.pdf')
  async pdf(
    @CurrentActor() actor: Actor,
    @Param('shareId', ParseUUIDPipe) shareId: string,
    @Query(new ZodPipe(PdfQuerySchema)) q: z.infer<typeof PdfQuerySchema>,
    @Res() res: Response,
  ) {
    const passport = await this.passport.forRecipient(actor, shareId);
    sendPdf(res, await renderPassportPdf(passport, q.lang as PdfLang, { sharedBy: passport.share.sharedBy }), `${passport.parcel.name} - passport`);
  }

  @Get(':shareId/passport')
  get(@CurrentActor() actor: Actor, @Param('shareId', ParseUUIDPipe) shareId: string) {
    return this.passport.forRecipient(actor, shareId);
  }
}
