import { execFileSync } from 'child_process';
import * as path from 'path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Gender, UserRole } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { TokenService } from '../src/auth/token.service';
import { DailyPicksService, scoreCandidate } from '../src/daily-picks/daily-picks.service';
import {
  nextYangonMidnight,
  secondsUntilYangonMidnight,
  yangonDateKey,
} from '../src/daily-picks/yangon-date';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddedPg, startEmbeddedPostgres } from './embedded-pg';

/**
 * Daily Picks (V2): Yangon day boundary, generation exclusions/scoring,
 * idempotent actions delegating to swipe/match, admin stats + limit.
 * Ephemeral embedded PostgreSQL + real migrations (incl. daily_picks).
 */

describe('Yangon date helpers', () => {
  it('dateKey flips at 17:30 UTC (00:00 Asia/Yangon, UTC+06:30)', () => {
    expect(yangonDateKey(new Date('2026-12-15T17:29:59Z'))).toBe('2026-12-15');
    expect(yangonDateKey(new Date('2026-12-15T17:30:00Z'))).toBe('2026-12-16');
    // Early UTC morning is already the same Yangon calendar day.
    expect(yangonDateKey(new Date('2026-12-15T00:00:00Z'))).toBe('2026-12-15');
    expect(yangonDateKey(new Date('2026-12-14T18:00:00Z'))).toBe('2026-12-15');
  });

  it('nextYangonMidnight / secondsUntilYangonMidnight', () => {
    const before = new Date('2026-12-15T17:29:59Z');
    expect(nextYangonMidnight(before).toISOString()).toBe('2026-12-15T17:30:00.000Z');
    expect(secondsUntilYangonMidnight(before)).toBe(1);
    const atMidnight = new Date('2026-12-15T17:30:00Z');
    expect(nextYangonMidnight(atMidnight).toISOString()).toBe('2026-12-16T17:30:00.000Z');
    expect(secondsUntilYangonMidnight(atMidnight)).toBe(86_400);
    // Month/year rollover.
    expect(yangonDateKey(new Date('2026-12-31T17:30:00Z'))).toBe('2027-01-01');
    expect(nextYangonMidnight(new Date('2026-12-31T12:00:00Z')).toISOString()).toBe(
      '2026-12-31T17:30:00.000Z',
    );
  });

  it('scoring: shared interests outrank an otherwise identical candidate', () => {
    const base = {
      dateOfBirth: new Date('1998-01-15'),
      lastActiveAt: new Date(),
      preferences: { locale: 'my', lookingFor: 'FEMALE' as Gender, minAge: 18, maxAge: 40 },
    };
    const profile = (interests: string[]) =>
      ({
        displayName: 'X',
        bio: 'hi',
        gender: 'FEMALE',
        city: 'Yangon',
        countryCode: 'MM',
        interests,
        photoUrl: 'https://example.com/x.jpg',
        photos: [],
      }) as never;
    const viewer = { ...base, profile: profile(['music', 'travel', 'food']) } as never;
    const shared = { ...base, profile: profile(['Music', 'travel', 'food']) } as never;
    const none = { ...base, profile: profile(['cooking']) } as never;
    expect(scoreCandidate(viewer, shared, new Date())).toBeGreaterThan(
      scoreCandidate(viewer, none, new Date()),
    );
  });
});

describe('Daily Picks API', () => {
  let pg: EmbeddedPg;
  let app: INestApplication;
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  const tokens = new Map<string, string>();
  const ids = new Map<string, string>();
  let todayPicks: {
    id: string;
    candidate: { id: string };
    score: number;
    action: string | null;
  }[] = [];
  let refreshAt = '';

  async function seedUser(
    key: string,
    opts: {
      dob?: string;
      gender?: Gender;
      displayName?: string | null;
      interests?: string[];
      city?: string;
      locale?: string;
      lookingFor?: Gender;
      minAge?: number;
      maxAge?: number;
      isBanned?: boolean;
      deletedAt?: Date;
      lastActiveAt?: Date;
      bio?: string;
      photoUrl?: string;
      role?: UserRole;
    } = {},
  ) {
    const user = await prisma.user.create({
      data: {
        email: `${key}@example.com`,
        dateOfBirth: new Date(opts.dob ?? '2000-01-15'),
        role: opts.role ?? 'USER',
        isBanned: opts.isBanned ?? false,
        deletedAt: opts.deletedAt,
        lastActiveAt: opts.lastActiveAt ?? new Date(),
        preferences: {
          create: {
            locale: opts.locale ?? 'my',
            lookingFor: opts.lookingFor,
            minAge: opts.minAge ?? 18,
            maxAge: opts.maxAge ?? 99,
          },
        },
        privacy: { create: {} },
        ...(opts.displayName !== null
          ? {
              profile: {
                create: {
                  displayName: opts.displayName ?? key,
                  gender: opts.gender ?? 'FEMALE',
                  bio: opts.bio,
                  city: opts.city ?? 'Yangon',
                  countryCode: 'MM',
                  interests: opts.interests ?? [],
                  photoUrl: opts.photoUrl,
                },
              },
            }
          : {}),
      },
    });
    ids.set(key, user.id);
    const issued = await moduleRef.get(TokenService).issue(user);
    tokens.set(key, issued.accessToken);
    return user;
  }

  const auth = (key: string) => ({ Authorization: `Bearer ${tokens.get(key)}` });
  const http = () => request(app.getHttpServer());
  const pickFor = (key: string) => todayPicks.find((p) => p.candidate.id === ids.get(key))!;

  beforeAll(async () => {
    pg = await startEmbeddedPostgres();
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = pg.databaseUrl;
    process.env.JWT_SECRET = 'daily-picks-test-jwt-secret-0123456789';
    process.env.BOT_TOKEN = '123456:daily-picks-test-bot-token';

    const prismaBin = path.join(__dirname, '..', 'node_modules', '.bin', 'prisma');
    execFileSync(prismaBin, ['migrate', 'deploy'], {
      cwd: path.join(__dirname, '..'),
      env: {
        ...process.env,
        PRISMA_ENGINES_MIRROR:
          process.env.PRISMA_ENGINES_MIRROR ?? 'https://registry.npmmirror.com/-/binary/prisma',
      },
      encoding: 'utf-8',
    });

    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    prisma = moduleRef.get(PrismaService);

    await seedUser('admin', { gender: 'MALE', displayName: 'Admin', role: 'ADMIN' });
    await seedUser('me', {
      dob: '1998-01-15',
      gender: 'MALE',
      displayName: 'Me',
      interests: ['music', 'travel', 'food'],
      lookingFor: 'FEMALE',
      minAge: 18,
      maxAge: 40,
    });
    // Looks for OTHER (nobody seeded) -> empty state; also ownership actor.
    await seedUser('other', { dob: '1998-01-15', gender: 'MALE', lookingFor: 'OTHER' });
    await seedUser('fresh', { dob: '1998-01-15', gender: 'MALE', lookingFor: 'FEMALE' });

    // Eligible, ranked: best > mid > low > extra1..3 (limit 5 drops one).
    await seedUser('best', {
      dob: '1999-01-15',
      interests: ['music', 'travel', 'food'],
      bio: 'hello',
      photoUrl: 'https://example.com/best.jpg',
      lookingFor: 'MALE',
    });
    await seedUser('mid', { dob: '2000-01-15', interests: ['music'], bio: 'hi' });
    await seedUser('low', {
      dob: '2001-01-15',
      interests: ['cooking'],
      city: 'Mandalay',
      locale: 'en',
      lastActiveAt: new Date(Date.now() - 60 * 86_400_000),
    });
    for (const [key, dob] of [
      ['extra1', '2002-01-15'],
      ['extra2', '2003-01-15'],
      ['extra3', '2004-01-15'],
    ] as const) {
      await seedUser(key, {
        dob,
        city: 'Mandalay',
        locale: 'en',
        lastActiveAt: new Date(Date.now() - 100 * 86_400_000),
      });
    }

    // Excluded clones: otherwise top-scoring, each failing one rule.
    const clone = { interests: ['music', 'travel', 'food'], bio: 'x' };
    await seedUser('banned', { ...clone, isBanned: true });
    await seedUser('deleted', { ...clone, deletedAt: new Date() });
    await seedUser('emptyname', { ...clone, displayName: '' });
    await seedUser('spacename', { ...clone, displayName: '   ' });
    await seedUser('noprofile', { displayName: null });
    await seedUser('wronggender', { ...clone, gender: 'MALE' });
    await seedUser('tooold', { ...clone, dob: '1970-01-15' });
    await seedUser('tooyoung', { ...clone, dob: '2012-01-15' });
    await seedUser('blockedbyme', clone);
    await seedUser('blockedme', clone);
    await seedUser('swiped', clone);
    await seedUser('matched', clone);

    const me = ids.get('me')!;
    await prisma.block.create({ data: { blockerId: me, blockedId: ids.get('blockedbyme')! } });
    await prisma.block.create({ data: { blockerId: ids.get('blockedme')!, blockedId: me } });
    await prisma.swipe.create({
      data: { swiperId: me, targetId: ids.get('swiped')!, action: 'PASS' },
    });
    const [userAId, userBId] = [me, ids.get('matched')!].sort();
    await prisma.match.create({ data: { userAId, userBId } });
    // Reciprocal like so acting LIKE on 'best' creates a match.
    await prisma.swipe.create({
      data: { swiperId: ids.get('best')!, targetId: me, action: 'LIKE' },
    });
  });

  afterAll(async () => {
    if (app) await app.close();
    for (const k of ['DATABASE_URL', 'JWT_SECRET', 'BOT_TOKEN']) delete process.env[k];
    if (pg) await pg.stop();
  });

  it('auth required for picks, action and admin stats', async () => {
    await http().get('/daily-picks').expect(401);
    await http()
      .post('/daily-picks/00000000-0000-4000-8000-000000000000/action')
      .send({ action: 'LIKE' })
      .expect(401);
    await http().get('/admin/daily-picks/stats').expect(401);
    await http().get('/admin/daily-picks/stats').set(auth('me')).expect(403);
  });

  it('generation: exclusions, scoring order, response shape', async () => {
    const res = await http().get('/daily-picks').set(auth('me')).expect(200);
    expect(res.body.dateKey).toBe(yangonDateKey());
    expect(res.body.limit).toBe(5);
    refreshAt = res.body.refreshAt;
    expect(new Date(refreshAt).getTime()).toBeGreaterThan(Date.now());
    expect(res.body.secondsUntilRefresh).toBeGreaterThan(0);
    expect(res.body.secondsUntilRefresh).toBeLessThanOrEqual(86_400);

    todayPicks = res.body.picks;
    expect(todayPicks).toHaveLength(5);
    expect(todayPicks[0].candidate.id).toBe(ids.get('best'));
    expect(todayPicks[1].candidate.id).toBe(ids.get('mid'));
    expect(todayPicks[2].candidate.id).toBe(ids.get('low'));
    const scores = todayPicks.map((p) => p.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(todayPicks.every((p) => p.action === null)).toBe(true);
    // Public profile only: no email / DOB leakage.
    expect(todayPicks[0].candidate).not.toHaveProperty('email');
    expect(todayPicks[0].candidate).not.toHaveProperty('dateOfBirth');

    const candidateIds = todayPicks.map((p) => p.candidate.id);
    for (const key of [
      'me',
      'banned',
      'deleted',
      'emptyname',
      'spacename',
      'noprofile',
      'wronggender',
      'tooold',
      'tooyoung',
      'blockedbyme',
      'blockedme',
      'swiped',
      'matched',
    ]) {
      expect(candidateIds).not.toContain(ids.get(key));
    }
    expect(new Set(candidateIds).size).toBe(candidateIds.length);
  });

  it('same day: returns persisted picks, no duplicates', async () => {
    const res = await http().get('/daily-picks').set(auth('me')).expect(200);
    expect(res.body.picks.map((p: { id: string }) => p.id)).toEqual(todayPicks.map((p) => p.id));
    const rows = await prisma.dailyPick.findMany({
      where: { userId: ids.get('me'), dateKey: yangonDateKey() },
    });
    expect(rows).toHaveLength(5);
  });

  it('action LIKE delegates to swipe and creates match; repeat is idempotent', async () => {
    const pick = pickFor('best');
    const res = await http()
      .post(`/daily-picks/${pick.id}/action`)
      .set(auth('me'))
      .send({ action: 'LIKE' })
      .expect(200);
    expect(res.body.alreadyActed).toBe(false);
    expect(res.body.matched).toBe(true);
    expect(res.body.matchId).toBeTruthy();
    expect(res.body.conversationId).toBeTruthy();
    expect(res.body.pick.action).toBe('LIKE');
    expect(res.body.pick.actedAt).toBeTruthy();

    const swipes = await prisma.swipe.findMany({
      where: { swiperId: ids.get('me'), targetId: ids.get('best') },
    });
    expect(swipes).toHaveLength(1);
    expect(swipes[0].action).toBe('LIKE');
    expect(await prisma.match.count()).toBe(2); // seeded 'matched' + this one

    // Idempotent: a different action returns the recorded one, no re-swipe.
    const again = await http()
      .post(`/daily-picks/${pick.id}/action`)
      .set(auth('me'))
      .send({ action: 'PASS' })
      .expect(200);
    expect(again.body.alreadyActed).toBe(true);
    expect(again.body.pick.action).toBe('LIKE');
    expect(again.body.matched).toBe(true);
    expect(again.body.matchId).toBe(res.body.matchId);
    const after = await prisma.swipe.findMany({
      where: { swiperId: ids.get('me'), targetId: ids.get('best') },
    });
    expect(after).toHaveLength(1);
    expect(after[0].action).toBe('LIKE');
  });

  it('ownership 403, unknown pick 404, invalid action 400, PASS swipes', async () => {
    const low = pickFor('low');
    await http()
      .post(`/daily-picks/${low.id}/action`)
      .set(auth('other'))
      .send({ action: 'LIKE' })
      .expect(403);
    await http()
      .post('/daily-picks/00000000-0000-4000-8000-000000000000/action')
      .set(auth('me'))
      .send({ action: 'LIKE' })
      .expect(404);
    await http()
      .post(`/daily-picks/${low.id}/action`)
      .set(auth('me'))
      .send({ action: 'NOPE' })
      .expect(400);

    const mid = pickFor('mid');
    const res = await http()
      .post(`/daily-picks/${mid.id}/action`)
      .set(auth('me'))
      .send({ action: 'PASS' })
      .expect(200);
    expect(res.body.matched).toBe(false);
    expect(res.body.pick.action).toBe('PASS');
    const swipe = await prisma.swipe.findUnique({
      where: { swiperId_targetId: { swiperId: ids.get('me')!, targetId: ids.get('mid')! } },
    });
    expect(swipe?.action).toBe('PASS');
  });

  it('next Yangon day: fresh picks, swiped/matched candidates excluded', async () => {
    const service = moduleRef.get(DailyPicksService);
    const tomorrow = new Date(new Date(refreshAt).getTime() + 60_000);
    const res = await service.getDailyPicks(ids.get('me')!, tomorrow);
    expect(res.dateKey).toBe(yangonDateKey(tomorrow));
    expect(res.dateKey).not.toBe(yangonDateKey());
    // best (liked/matched) and mid (passed) are now swiped -> excluded;
    // low + the three extras remain eligible.
    expect(res.picks.map((p) => p.candidate.id).sort()).toEqual(
      ['low', 'extra1', 'extra2', 'extra3'].map((k) => ids.get(k)).sort(),
    );
    expect(res.picks.every((p) => p.action === null)).toBe(true);

    const again = await service.getDailyPicks(ids.get('me')!, tomorrow);
    expect(again.picks.map((p) => p.id)).toEqual(res.picks.map((p) => p.id));
    expect(
      await prisma.dailyPick.count({ where: { userId: ids.get('me'), dateKey: res.dateKey } }),
    ).toBe(4);
  });

  it('empty state: no eligible candidates returns fewer (zero) picks', async () => {
    const res = await http().get('/daily-picks').set(auth('other')).expect(200);
    expect(res.body.limit).toBe(5);
    expect(res.body.picks).toEqual([]);
  });

  it('admin stats: aggregates only', async () => {
    const res = await http().get('/admin/daily-picks/stats').set(auth('admin')).expect(200);
    expect(res.body.dateKey).toBe(yangonDateKey());
    expect(res.body.limit).toBe(5);
    expect(res.body.totalPicksToday).toBe(5);
    expect(res.body.totalPicks).toBe(9); // 5 today + 4 generated for tomorrow
    expect(res.body.uniqueUsersToday).toBe(1);
    expect(res.body.actionsToday).toEqual({ LIKE: 1, SUPER_LIKE: 0, PASS: 1, pending: 3 });
    expect(res.body.matchesFromPicks).toBe(1);
    expect(res.body.matchRate).toBe(1);
    expect(JSON.stringify(res.body)).not.toContain(ids.get('me'));
    expect(JSON.stringify(res.body)).not.toContain(ids.get('best'));
  });

  it('admin limit config: beta-settings GET/PUT validation, applies to new picks', async () => {
    const before = await http().get('/admin/beta-settings').set(auth('admin')).expect(200);
    expect(before.body.dailyPicksLimit).toBe(5);

    await http()
      .put('/admin/beta-settings')
      .set(auth('me'))
      .send({ dailyPicksLimit: 3 })
      .expect(403);
    for (const dailyPicksLimit of [0, 21, 2.5]) {
      await http()
        .put('/admin/beta-settings')
        .set(auth('admin'))
        .send({ dailyPicksLimit })
        .expect(400);
    }
    const updated = await http()
      .put('/admin/beta-settings')
      .set(auth('admin'))
      .send({ dailyPicksLimit: 3 })
      .expect(200);
    expect(updated.body.dailyPicksLimit).toBe(3);
    const after = await http().get('/admin/beta-settings').set(auth('admin')).expect(200);
    expect(after.body.dailyPicksLimit).toBe(3);

    const res = await http().get('/daily-picks').set(auth('fresh')).expect(200);
    expect(res.body.limit).toBe(3);
    expect(res.body.picks).toHaveLength(3);

    // SUPER_LIKE maps to SwipeAction.SUPERLIKE.
    const target = res.body.picks[0];
    const acted = await http()
      .post(`/daily-picks/${target.id}/action`)
      .set(auth('fresh'))
      .send({ action: 'SUPER_LIKE' })
      .expect(200);
    expect(acted.body.pick.action).toBe('SUPER_LIKE');
    const swipe = await prisma.swipe.findUnique({
      where: {
        swiperId_targetId: { swiperId: ids.get('fresh')!, targetId: target.candidate.id },
      },
    });
    expect(swipe?.action).toBe('SUPERLIKE');

    await http()
      .put('/admin/beta-settings')
      .set(auth('admin'))
      .send({ dailyPicksLimit: 5 })
      .expect(200);
  });
});
