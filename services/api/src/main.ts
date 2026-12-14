import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { existsSync } from 'fs';
import { join } from 'path';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableShutdownHooks();
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  const config = app.get(ConfigService);
  // CORS: same-origin Mini App needs none; allow WEBAPP_URL + CORS_ORIGINS.
  const origins = [
    config.get<string>('WEBAPP_URL'),
    ...(config.get<string>('CORS_ORIGINS') ?? '').split(','),
  ]
    .map((o) => o?.trim())
    .filter(Boolean) as string[];
  if (origins.length) app.enableCors({ origin: origins });
  // Serve Mini App static build (single-service staging) if present.
  const miniAppDist = join(__dirname, '../../../apps/miniapp/dist');
  if (existsSync(join(miniAppDist, 'index.html'))) {
    app.useStaticAssets(miniAppDist);
    const express = app.getHttpAdapter().getInstance();
    express.get(
      /^(?!\/(health|auth|telegram|docs|profile|discover|swipes|matches|conversations|blocks|reports|admin|growth)(\/|$)).*/,
      (_req: unknown, res: { sendFile: (f: string) => void }) =>
        res.sendFile(join(miniAppDist, 'index.html')),
    );
  }
  const port = config.get<number>('PORT') ?? 3000;

  const swagger = new DocumentBuilder()
    .setTitle('LOVEVERSE API')
    .setDescription('LOVEVERSE backend — Backend foundation + authentication')
    .setVersion('0.2.0')
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swagger));

  await app.listen(port);
  // No secrets in logs.
  console.log(`loveverse-api listening on port ${port}`);
}

void bootstrap();
