import { Controller, DynamicModule, Get, Module, Provider, ServiceUnavailableException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ApiTags } from '@nestjs/swagger';
import { AuditService } from './audit/audit.service';
import { Public } from './auth/decorators';
import { AuthGuard, ConfirmedEmailGuard, PermissionGuard, TenantGuard } from './auth/guards';
import { EMAIL_CONFIRMATION, EmailConfirmation, SupabaseEmailConfirmation, TokenEmailConfirmation } from './auth/email-confirmation';
import { JwtVerifier } from './auth/jwt-verifier';
import { APP_CONFIG, AppConfig } from './config/config';
import { DbService } from './db/db.service';
import { EntitlementsService } from './entitlements/entitlements.service';
import { CaptureMailer, LogMailer, MAILER, Mailer } from './mail/mailer';
import { InvitationsService } from './tenancy/invitations.service';
import { MembersService } from './tenancy/members.service';
import { OrganizationsService } from './tenancy/organizations.service';
import {
  AuditController,
  InvitationsController,
  MembersController,
  OrganizationsController,
  RolesController,
} from './tenancy/tenancy.controllers';
import { MeController, UsersService } from './users/me.controller';
import { FarmsService } from './gis/farms.service';
import { FarmsController, ParcelsController } from './gis/gis.controllers';
import { ParcelsService } from './gis/parcels.service';
import { CropsController } from './crops/crops.controller';
import { CropsService } from './crops/crops.service';
import { PlantsController, QrController } from './plants/plants.controller';
import { PlantsService } from './plants/plants.service';
import { PassportController, SharedWithMeController } from './passport/passport.controller';
import { PassportService } from './passport/passport.service';
import { SharesService } from './passport/shares.service';
import { ActivitiesController } from './activities/activities.controller';
import { ActivitiesService } from './activities/activities.service';
import { AttachmentsService } from './activities/attachments.service';
import { ProductsService } from './activities/products.service';
import { FILE_STORAGE, FileStorage, LocalFileStorage } from './storage/storage';
import { InventoryController } from './inventory/inventory.controller';
import { InventoryService } from './inventory/inventory.service';
import { AdviceController } from './advice/advice.controller';
import { AdviceService } from './advice/advice.service';
import { DocumentsController } from './documents/documents.controller';
import { DocumentsService } from './documents/documents.service';
import { TasksController } from './tasks/tasks.controller';
import { TasksService } from './tasks/tasks.service';
import { SyncController } from './sync/sync.controller';
import { SyncService } from './sync/sync.service';
import { S3FileStorage } from './storage/s3-storage';
import { ResendMailer } from './mail/resend-mailer';

function makeMailer(config: AppConfig): Mailer {
  if (config.MAILER_DRIVER === 'resend') return new ResendMailer(config.RESEND_API_KEY!, config.MAIL_FROM!);
  return config.MAILER_DRIVER === 'capture' ? new CaptureMailer() : new LogMailer();
}

function makeEmailConfirmation(config: AppConfig): EmailConfirmation {
  if (!config.AUTH_API_KEY) return new TokenEmailConfirmation();
  return new SupabaseEmailConfirmation(`${config.AUTH_ISSUER.replace(/\/+$/, '')}/user`, config.AUTH_API_KEY);
}

function makeStorage(config: AppConfig): FileStorage {
  if (config.STORAGE_DRIVER === 's3') {
    return new S3FileStorage({
      bucket: config.S3_BUCKET!,
      region: config.S3_REGION,
      endpoint: config.S3_ENDPOINT,
      accessKeyId: config.S3_ACCESS_KEY_ID!,
      secretAccessKey: config.S3_SECRET_ACCESS_KEY!,
    });
  }
  return new LocalFileStorage(config.STORAGE_DIR);
}

@ApiTags('health')
@Controller('health')
class HealthController {
  constructor(private readonly db: DbService) {}

  @Public()
  @Get()
  async health() {
    const ok = await this.db.ping().catch(() => false);
    if (!ok) throw new ServiceUnavailableException({ status: 'error', database: 'unreachable' });
    return { status: 'ok', database: 'ok' };
  }
}

export interface AppModuleOptions {
  config: AppConfig;
  /** Override the mailer (tests). */
  mailer?: Mailer;
  /** Override file storage (tests). */
  storage?: FileStorage;
  /** Override the email confirmation check (tests). */
  emailConfirmation?: EmailConfirmation;
}

@Module({})
export class AppModule {
  static forRoot({ config, mailer, storage, emailConfirmation }: AppModuleOptions): DynamicModule {
    const providers: Provider[] = [
      { provide: APP_CONFIG, useValue: config },
      {
        provide: MAILER,
        useValue: mailer ?? makeMailer(config),
      },
      { provide: FILE_STORAGE, useValue: storage ?? makeStorage(config) },
      { provide: EMAIL_CONFIRMATION, useValue: emailConfirmation ?? makeEmailConfirmation(config) },
      DbService,
      JwtVerifier,
      AuditService,
      EntitlementsService,
      UsersService,
      OrganizationsService,
      MembersService,
      InvitationsService,
      FarmsService,
      ParcelsService,
      CropsService,
      PlantsService,
      PassportService,
      SharesService,
      ActivitiesService,
      ProductsService,
      AttachmentsService,
      SyncService,
      TasksService,
      InventoryService,
      DocumentsService,
      AdviceService,
      // Guard order matters: rate limit -> authenticate -> tenant scope -> permission -> confirmed email.
      { provide: APP_GUARD, useClass: ThrottlerGuard },
      { provide: APP_GUARD, useClass: AuthGuard },
      { provide: APP_GUARD, useClass: TenantGuard },
      { provide: APP_GUARD, useClass: PermissionGuard },
      { provide: APP_GUARD, useClass: ConfirmedEmailGuard },
    ];
    return {
      module: AppModule,
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: config.NODE_ENV === 'test' ? 10_000 : config.RATE_LIMIT_PER_MIN }])],
      controllers: [
        HealthController,
        MeController,
        OrganizationsController,
        MembersController,
        InvitationsController,
        AuditController,
        RolesController,
        FarmsController,
        ParcelsController,
        CropsController,
        PlantsController,
        QrController,
        PassportController,
        SharedWithMeController,
        ActivitiesController,
        TasksController,
        InventoryController,
        DocumentsController,
        AdviceController,
        SyncController,
      ],
      providers,
    };
  }
}
