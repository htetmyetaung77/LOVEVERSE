import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { normalizeBotUrls } from './bot/bot-urls';
import { API_VERSION } from './common/version';
import { isApiRequest } from './common/web-routing';
import { isSwaggerEnabled } from './common/swagger';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { existsSync } from 'fs';
import { join, sep } from 'path';

/**
 * Single-service routing (one Render service):
 *   /                  Next.js website static export (apps/web/out)
 *   /app, /app/*       Telegram Mini App (apps/miniapp/dist, Vite base /app/)
 *   /health, /auth/*, /telegram/webhook, /docs, /profile/*, /discover,
 *   /swipes, /matches, /conversations/*, /blocks/*, /reports, /daily-picks/*, /stories/*, /quiz/*, /admin/*,
 *   /growth/*, /announcements/*, /maintenance/*  Nest API routes (unchanged)
 *   anything else      website 404.html (404 status)
 *
 * Static assets and SPA fallbacks are registered before Nest routes
 * (Nest's not-found handler is terminal), so API paths are first
 * rewritten behind a sentinel prefix that no static mount or fallback
 * matches, then restored before the Nest router sees them. That keeps
 * static files from ever shadowing an API route, even if the website
 * export later contains e.g. discover.html or an admin/ directory.
 */
const API_GUARD_PREFIX = '/__loveverse_api__';

interface GuardRequest {
  url: string;
  method: string;
  headers?: Record<string, string | string[] | undefined>;
}
interface GuardResponse {
  status(code: number): GuardResponse;
  sendFile(file: string): void;
  setHeader(name: string, value: string): void;
}
type Next = () => void;

function pathnameOf(url: string): string {
  const path = url.split('?')[0];
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Hashed build assets are immutable; HTML must revalidate after deploys. */
function cacheHeaders(hashedDir: string) {
  return (res: GuardResponse, filePath: string) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache');
    } else if (filePath.includes(`${sep}${hashedDir}${sep}`)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  };
}

/**
 * Build the Nest/Express app without listening. Used by the Render
 * entry below (listen) and by the Vercel serverless entry
 * (api/index.js at repo root: app.init() + Express handler).
 * Static paths are resolved from this file's compiled location
 * (services/api/dist/main.js), so they work identically on Render
 * and on Vercel (function bundle preserves the repo layout).
 */
export async function createApp(): Promise<NestExpressApplication> {
  // bodyParser: false + explicit parsers so the JSON limit can cover
  // base64 profile-photo uploads (5 MB image ≈ 6.7 MB base64).
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  app.useBodyParser('json', { limit: '8mb' });
  app.useBodyParser('urlencoded', { limit: '8mb', extended: true });
  // Shutdown hooks are for the long-lived Render process; serverless
  // instances are frozen/killed by the platform instead.
  if (!process.env.VERCEL) app.enableShutdownHooks();
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  const config = app.get(ConfigService);
  // CORS: same-origin website/Mini App need none; allow the WEBAPP_URL
  // origin (normalized, so a trailing /app never breaks matching) +
  // CORS_ORIGINS.
  const origins = [
    normalizeBotUrls(config.get<string>('WEBAPP_URL'))?.baseUrl,
    ...(config.get<string>('CORS_ORIGINS') ?? '').split(','),
  ]
    .map((o) => o?.trim().replace(/\/+$/, ''))
    .filter(Boolean) as string[];
  if (origins.length) app.enableCors({ origin: origins });

  // Compiled entry is services/api/dist/main.js, so ../../.. is repo root.
  const webOut = join(__dirname, '../../../apps/web/out');
  const miniAppDist = join(__dirname, '../../../apps/miniapp/dist');
  const webIndex = join(webOut, 'index.html');
  // Next.js export emits 404.html (trailing-slash exports may nest it).
  const web404 = [join(webOut, '404.html'), join(webOut, '404', 'index.html')].find((f) =>
    existsSync(f),
  );
  const miniAppIndex = join(miniAppDist, 'index.html');
  const hasWeb = existsSync(webIndex);
  const hasMiniApp = existsSync(miniAppIndex);

  if (hasWeb || hasMiniApp) {
    // 1. Shield API paths from every static mount / fallback below.
    app.use((req: GuardRequest, _res: GuardResponse, next: Next) => {
      const path = pathnameOf(req.url);
      if (path === API_GUARD_PREFIX || path.startsWith(`${API_GUARD_PREFIX}/`)) {
        // The sentinel is internal only; never expose it as an API alias.
        req.url = '/__loveverse_not_found__';
      } else if (
        isApiRequest(
          req.method,
          path,
          typeof req.headers?.accept === 'string' ? req.headers.accept : undefined,
          Boolean(req.headers?.authorization),
        )
      ) {
        req.url = `${API_GUARD_PREFIX}${req.url}`;
      }
      next();
    });

    // 2. Mini App under /app (assets are built with Vite base /app/).
    if (hasMiniApp) {
      // Exact /app serves the shell directly (no 301 to /app/ for the
      // Telegram webview); /app/* assets + SPA fallback follow below.
      app.use((req: GuardRequest, res: GuardResponse, next: Next) => {
        if ((req.method === 'GET' || req.method === 'HEAD') && pathnameOf(req.url) === '/app') {
          res.sendFile(miniAppIndex);
          return;
        }
        next();
      });
      app.useStaticAssets(miniAppDist, {
        prefix: '/app',
        setHeaders: cacheHeaders('assets'),
      });
      app.use((req: GuardRequest, res: GuardResponse, next: Next) => {
        const path = pathnameOf(req.url);
        if ((req.method === 'GET' || req.method === 'HEAD') && /^\/app(\/|$)/.test(path)) {
          res.sendFile(miniAppIndex);
          return;
        }
        next();
      });
    }

    // 3. Website at /. extensions:['html'] serves clean URLs from the
    // Next.js static export (about.html at /about) and is harmless when
    // the export uses trailing-slash directories instead.
    if (hasWeb) {
      app.useStaticAssets(webOut, {
        extensions: ['html'],
        setHeaders: cacheHeaders(join('_next', 'static')),
      });
    }

    // 4. Unknown non-API GET/HEAD: website 404 page. Without a website
    // build (e.g. local Mini-App-only dev) keep the legacy behavior of
    // serving the Mini App at /.
    app.use((req: GuardRequest, res: GuardResponse, next: Next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      // Shielded API paths continue to the restore step + Nest router.
      if (pathnameOf(req.url).startsWith(`${API_GUARD_PREFIX}/`)) return next();
      if (hasWeb && web404) {
        res.status(404).sendFile(web404);
        return;
      }
      if (!hasWeb && hasMiniApp) {
        res.sendFile(miniAppIndex);
        return;
      }
      next();
    });

    // 5. Restore shielded API paths for Swagger + the Nest router.
    app.use((req: GuardRequest, _res: GuardResponse, next: Next) => {
      if (req.url.startsWith(`${API_GUARD_PREFIX}/`)) {
        req.url = req.url.slice(API_GUARD_PREFIX.length);
      }
      next();
    });
  }

  // QA-34: /docs is OFF by default (staging/production included).
  // Mounted only on explicit ENABLE_SWAGGER=true; otherwise /docs
  // falls through to the Nest router and returns a generic 404.
  if (isSwaggerEnabled()) {
    const swagger = new DocumentBuilder()
      .setTitle('LOVEVERSE API')
      .setDescription('LOVEVERSE backend — Backend foundation + authentication')
      .setVersion(API_VERSION)
      .build();
    SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swagger));
  }

  return app;
}

async function bootstrap() {
  const app = await createApp();
  const port = app.get(ConfigService).get<number>('PORT') ?? 3000;
  await app.listen(port);
  // No secrets in logs.
  console.log(`loveverse-api listening on port ${port}`);
}

// Only auto-start when run directly (`node dist/main.js`, Render/Docker).
// The Vercel entry imports createApp() and must not open a port.
if (require.main === module) {
  void bootstrap();
}
