import 'reflect-metadata';
import compression from 'compression';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule, AppModuleOptions } from './app.module';

/** Builds the configured application. Shared by main.ts and the tests. */
export async function createApp(options: AppModuleOptions): Promise<INestApplication> {
  const { config } = options;
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(options), {
    logger: config.NODE_ENV === 'test' ? ['error'] : ['log', 'warn', 'error'],
  });
  // Boundary files and detailed polygons exceed the 100 kB default.
  app.useBodyParser('json', { limit: '6mb' });
  if (config.TRUST_PROXY > 0) app.set('trust proxy', config.TRUST_PROXY);
  app.use(helmet());
  // Large map layers and passports (thousands of trees) shrink ~7x when compressed.
  app.use(compression({ threshold: 2048 }));
  app.enableCors({
    origin: config.CORS_ORIGINS.split(',').map((o) => o.trim()),
    credentials: false,
  });
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();

  // The interactive API documentation is for development only.
  if (config.NODE_ENV === 'production') return app;
  const doc = new DocumentBuilder()
    .setTitle('AgroOS API')
    .setDescription('AgroOS REST API. Every organization route is tenant-scoped and permission-checked.')
    .setVersion('0.1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, doc));
  return app;
}
