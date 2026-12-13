import { execFileSync } from 'child_process';
import * as path from 'path';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../src/prisma/prisma.service';
import { PrismaModule } from '../src/prisma/prisma.module';
import { EmbeddedPg, startEmbeddedPostgres } from './embedded-pg';

/**
 * M2 Milestone 2 — Database Foundation integration tests.
 * Runs against an ephemeral embedded PostgreSQL with the real initial
 * migration applied via `prisma migrate deploy`. No shared/production DB.
 */
describe('Database foundation (M2 Milestone 2)', () => {
  let pg: EmbeddedPg;
  let moduleRef: TestingModule;
  let prisma: PrismaService;

  beforeAll(async () => {
    pg = await startEmbeddedPostgres();
    process.env.DATABASE_URL = pg.databaseUrl;

    const prismaBin = path.join(__dirname, '..', 'node_modules', '.bin', 'prisma');
    const env = {
      ...process.env,
      DATABASE_URL: pg.databaseUrl,
      // Default Prisma CDN fails with ECONNRESET in this environment.
      PRISMA_ENGINES_MIRROR:
        process.env.PRISMA_ENGINES_MIRROR ?? 'https://registry.npmmirror.com/-/binary/prisma',
    };
    let deployOut: string;
    try {
      deployOut = execFileSync(prismaBin, ['migrate', 'deploy'], {
        cwd: path.join(__dirname, '..'),
        env,
        encoding: 'utf-8',
      });
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string };
      throw new Error(`prisma migrate deploy failed:\n${err.stdout ?? ''}\n${err.stderr ?? ''}`);
    }
    expect(deployOut).toContain('20261213223000_init_core');
    const statusOut = execFileSync(prismaBin, ['migrate', 'status'], {
      cwd: path.join(__dirname, '..'),
      env,
      encoding: 'utf-8',
    });
    expect(statusOut).toContain('Database schema is up to date');

    moduleRef = await Test.createTestingModule({ imports: [PrismaModule] }).compile();
    await moduleRef.init(); // triggers PrismaService.onModuleInit -> $connect
    prisma = moduleRef.get(PrismaService);
  });

  afterAll(async () => {
    if (prisma) await prisma.user.deleteMany(); // isolated test data cleanup (cascades)
    if (moduleRef) await moduleRef.close(); // triggers onModuleDestroy -> $disconnect
    delete process.env.DATABASE_URL;
    if (pg) await pg.stop();
  });

  it('connects to PostgreSQL', async () => {
    const rows = await prisma.$queryRaw<Array<{ version: string }>>`SELECT version() AS version`;
    expect(rows[0].version).toContain('PostgreSQL');
  });

  it('creates and retrieves a user', async () => {
    const created = await prisma.user.create({
      data: { email: 'aung@example.com', dateOfBirth: new Date('2000-01-15') },
    });
    expect(created.id).toBeTruthy();
    expect(created.role).toBe('USER');

    const found = await prisma.user.findUnique({ where: { email: 'aung@example.com' } });
    expect(found?.id).toBe(created.id);
  });

  it('enforces unique constraints (email, auth provider identity)', async () => {
    await expect(
      prisma.user.create({
        data: { email: 'aung@example.com', dateOfBirth: new Date('1999-05-05') },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });

    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'aung@example.com' } });
    await prisma.authProvider.create({
      data: { userId: user.id, provider: 'TELEGRAM', providerUserId: 'tg-123' },
    });
    await expect(
      prisma.authProvider.create({
        data: { userId: user.id, provider: 'TELEGRAM', providerUserId: 'tg-123' },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('supports the User/Profile relationship with cascade delete', async () => {
    const user = await prisma.user.create({
      data: {
        email: 'may@example.com',
        dateOfBirth: new Date('2001-03-20'),
        profile: { create: { displayName: 'May', countryCode: 'MM', interests: ['music'] } },
        preferences: { create: { locale: 'my', countryCode: 'MM' } },
      },
      include: { profile: true, preferences: true },
    });
    expect(user.profile?.displayName).toBe('May');
    expect(user.preferences?.locale).toBe('my');

    await prisma.user.delete({ where: { id: user.id } });
    expect(await prisma.profile.findUnique({ where: { userId: user.id } })).toBeNull();
  });

  it('PrismaService lifecycle: explicit connect/disconnect works', async () => {
    const standalone = new PrismaService(pg.databaseUrl);
    await standalone.onModuleInit();
    const count = await standalone.user.count();
    expect(count).toBeGreaterThanOrEqual(1);
    await standalone.onModuleDestroy();
  });

  it('PrismaService error handling: unreachable database rejects on connect', async () => {
    const broken = new PrismaService(
      'postgresql://postgres:test-password@127.0.0.1:1/loveverse_test?connect_timeout=2',
    );
    await expect(broken.onModuleInit()).rejects.toThrow();
    await broken.onModuleDestroy();
  });
});
