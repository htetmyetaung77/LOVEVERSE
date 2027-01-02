import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Prisma database access for the LOVEVERSE API.
 *
 * Connection string comes from the DATABASE_URL environment variable
 * (see prisma/schema.prisma). Credentials are never hardcoded or logged.
 * An explicit URL may be passed in tests to point at an isolated database.
 *
 * If DATABASE_URL is not configured (e.g. Milestone 1 health-only runs),
 * startup logs a warning and skips connecting instead of crashing;
 * any actual query will then fail until the database is configured.
 * In production, env validation already requires DATABASE_URL.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly hasDatasourceUrl: boolean;

  constructor(@Optional() datasourceUrl?: string) {
    super(datasourceUrl ? { datasourceUrl } : undefined);
    this.hasDatasourceUrl = Boolean(datasourceUrl ?? process.env.DATABASE_URL);
  }

  async onModuleInit(): Promise<void> {
    if (!this.hasDatasourceUrl) {
      this.logger.warn('DATABASE_URL not configured; skipping database connection');
      return;
    }
    if (process.env.VERCEL) {
      // Serverless cold start: do not make the first response (often
      // static HTML) wait for Neon compute wake-up. Prisma connects
      // lazily on the first query anyway; warm the pool in background.
      void this.$connect()
        .then(() => this.logger.log('Database connected'))
        .catch((err: Error) => this.logger.warn(`database warm-up failed: ${err.message}`));
      return;
    }
    await this.$connect();
    this.logger.log('Database connected');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
