import { execFileSync } from 'child_process';
import { randomBytes } from 'crypto';
import * as path from 'path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { TokenService } from '../src/auth/token.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddedPg, startEmbeddedPostgres } from './embedded-pg';

/**
 * Voice Intro backend: upload (M4A/MP3/AAC/OGG magic bytes, WebM
 * rejected), replace, delete, auth-only playback privacy
 * (block/ban/deleted/missing -> 404), profile/discover/daily-picks
 * payload fields, report + moderation queue, admin stats/reports/
 * playback/remove + audit, beta size cap, export + account deletion.
 * Ephemeral embedded PostgreSQL + real migrations (incl. voice_intro).
 * Note the 20/min upload throttle is per IP; this file stays under it.
 */

function makeM4a(padTo = 64): Buffer {
  const ftyp = Buffer.alloc(24);
  ftyp.writeUInt32BE(24, 0);
  ftyp.write('ftyp', 4, 'ascii');
  ftyp.write('M4A ', 8, 'ascii');
  ftyp.writeUInt32BE(0, 12);
  ftyp.write('M4A ', 16, 'ascii');
  ftyp.write('mp42', 20, 'ascii');
  return Buffer.concat([ftyp, Buffer.alloc(Math.max(0, padTo - 24), 0x11)]);
}

function makeMp3WithId3(): Buffer {
  const tag = Buffer.concat([
    Buffer.from('ID3', 'ascii'),
    Buffer.from([3, 0, 0, 0, 0, 0, 10]), // v2.3, syncsafe size 10
    Buffer.alloc(10, 0),
  ]);
  // MPEG1 Layer III frame header + payload.
  const frame = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(60, 0x22)]);
  return Buffer.concat([tag, frame]);
}

function makeAdtsAac(): Buffer {
  // ADTS header for a 32-byte frame (AAC LC, 44.1kHz, stereo).
  const header = Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x04, 0x1f, 0xfc]);
  return Buffer.concat([header, Buffer.alloc(25, 0x33)]);
}

function makeOggOpus(): Buffer {
  const page = Buffer.alloc(27);
  page.write('OggS', 0, 'ascii');
  return Buffer.concat([page, Buffer.from('OpusHead', 'ascii'), Buffer.alloc(32, 0x44)]);
}

const makeWebm = () => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(60, 0)]);
const b64 = (buf: Buffer) => buf.toString('base64');
const UNKNOWN_UUID = '00000000-0000-4000-8000-000000000000';

describe('Voice Intro (integration)', () => {
  let pg: EmbeddedPg;
  let app: INestApplication;
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  const tokens = new Map<string, string>();
  const ids = new Map<string, string>();
  let ownerIntroId = '';
  let ownerEtag = '';

  async function seedUser(
    key: string,
    opts: { role?: string; isBanned?: boolean; deletedAt?: Date } = {},
  ) {
    const user = await prisma.user.create({
      data: {
        email: `${key}@example.com`,
        dateOfBirth: new Date('2000-01-15'),
        role: (opts.role ?? 'USER') as never,
        isBanned: opts.isBanned ?? false,
        deletedAt: opts.deletedAt ?? null,
        preferences: { create: {} },
        privacy: { create: {} },
        profile: { create: { displayName: key, gender: 'FEMALE', city: 'Yangon' } },
      },
    });
    ids.set(key, user.id);
    const issued = await moduleRef.get(TokenService).issue(user);
    tokens.set(key, issued.accessToken);
    return user;
  }

  const auth = (key: string) => ({ Authorization: `Bearer ${tokens.get(key)}` });
  const http = () => request(app.getHttpServer());
  const upload = (key: string, audio: Buffer, durationSec: number) =>
    http()
      .post('/profile/voice-intro')
      .set(auth(key))
      .send({ audioBase64: b64(audio), durationSec });

  function getAudio(pathname: string, key?: string, headers: Record<string, string> = {}) {
    const req = http().get(pathname);
    if (key) req.set(auth(key));
    for (const [name, value] of Object.entries(headers)) req.set(name, value);
    return req.buffer(true).parse((res, callback) => {
      const chunks: Buffer[] = [];
      const stream = res as unknown as NodeJS.ReadableStream;
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => callback(null, Buffer.concat(chunks)));
    });
  }

  beforeAll(async () => {
    pg = await startEmbeddedPostgres();
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = pg.databaseUrl;
    process.env.JWT_SECRET = randomBytes(32).toString('hex');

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
    const expressApp = moduleRef.createNestApplication<NestExpressApplication>({
      bodyParser: false,
    });
    expressApp.useBodyParser('json', { limit: '8mb' });
    expressApp.useBodyParser('urlencoded', { limit: '8mb', extended: true });
    app = expressApp;
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    prisma = moduleRef.get(PrismaService);

    await seedUser('owner');
    await seedUser('viewer');
    await seedUser('cara');
    await seedUser('dan');
    await seedUser('eve');
    await seedUser('nointro');
    await seedUser('banned', { isBanned: true });
    await seedUser('admin', { role: 'ADMIN' });
    await seedUser('gone', { deletedAt: new Date() });

    // owner blocks dan; eve blocks owner (both directions must hide).
    await prisma.block.create({
      data: { blockerId: ids.get('owner')!, blockedId: ids.get('dan')! },
    });
    await prisma.block.create({
      data: { blockerId: ids.get('eve')!, blockedId: ids.get('owner')! },
    });

    // Pre-seeded invisible intros: banned author + deleted author.
    for (const key of ['banned', 'gone']) {
      const data = makeM4a();
      await prisma.voiceIntro.create({
        data: {
          userId: ids.get(key)!,
          storageKey: randomBytes(24).toString('base64url'),
          contentType: 'audio/mp4',
          sizeBytes: data.length,
          durationSec: 20,
          data: new Uint8Array(data),
        },
      });
    }

    // Daily Picks: room for every candidate so owner is always picked.
    await prisma.betaSettings.upsert({
      where: { id: 1 },
      update: { dailyPicksLimit: 20 },
      create: { id: 1, dailyPicksLimit: 20 },
    });
  });

  afterAll(async () => {
    if (prisma) await prisma.user.deleteMany();
    if (app) await app.close();
    for (const k of ['DATABASE_URL', 'JWT_SECRET']) delete process.env[k];
    if (pg) await pg.stop();
  });

  it('auth required on every voice-intro route', async () => {
    await http().get('/profile/voice-intro/me').expect(401);
    await http()
      .post('/profile/voice-intro')
      .send({ audioBase64: b64(makeM4a()), durationSec: 20 })
      .expect(401);
    await getAudio(`/profile/voice-intro/${ids.get('owner')}/audio`).expect(401);
    await http().delete('/profile/voice-intro').expect(401);
  });

  it('upload M4A: shape, me, profile/me, playback bytes + headers + etag', async () => {
    const audio = makeM4a();
    const res = await upload('owner', audio, 20).expect(200);
    expect(res.body.hasVoiceIntro).toBe(true);
    expect(res.body.warning).toBeNull();
    expect(res.body.voiceIntro).toMatchObject({
      userId: ids.get('owner'),
      durationSec: 20,
      contentType: 'audio/mp4',
      sizeBytes: audio.length,
      playbackPath: `/profile/voice-intro/${ids.get('owner')}/audio`,
    });
    expect(res.body.voiceIntro.data).toBeUndefined();
    expect(res.body.voiceIntro.storageKey).toBeUndefined();
    ownerIntroId = res.body.voiceIntro.id;

    const me = await http().get('/profile/voice-intro/me').set(auth('owner')).expect(200);
    expect(me.body.hasVoiceIntro).toBe(true);
    expect(me.body.voiceIntro.id).toBe(ownerIntroId);

    const profile = await http().get('/profile/me').set(auth('owner')).expect(200);
    expect(profile.body.hasVoiceIntro).toBe(true);
    expect(profile.body.voiceIntro).toEqual({
      durationSec: 20,
      playbackPath: `/profile/voice-intro/${ids.get('owner')}/audio`,
    });

    const playback = await getAudio(res.body.voiceIntro.playbackPath, 'viewer').expect(200);
    expect(playback.headers['content-type']).toContain('audio/mp4');
    expect(playback.headers['cache-control']).toContain('private');
    expect(playback.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(playback.body as Buffer, audio)).toBe(0);
    ownerEtag = playback.headers.etag;
    expect(ownerEtag).toBeTruthy();
    await getAudio(res.body.voiceIntro.playbackPath, 'viewer', {
      'If-None-Match': ownerEtag,
    }).expect(304);
    // Own playback works too.
    await getAudio(res.body.voiceIntro.playbackPath, 'owner').expect(200);
  });

  it('discover + daily-picks embed hasVoiceIntro/voiceIntro', async () => {
    const discover = await http().get('/discover').set(auth('viewer')).expect(200);
    const ownerCard = discover.body.profiles.find((p: { id: string }) => p.id === ids.get('owner'));
    expect(ownerCard.hasVoiceIntro).toBe(true);
    expect(ownerCard.voiceIntro).toEqual({
      durationSec: 20,
      playbackPath: `/profile/voice-intro/${ids.get('owner')}/audio`,
    });
    const noIntroCard = discover.body.profiles.find(
      (p: { id: string }) => p.id === ids.get('nointro'),
    );
    expect(noIntroCard.hasVoiceIntro).toBe(false);
    expect(noIntroCard.voiceIntro).toBeNull();

    const picks = await http().get('/daily-picks').set(auth('viewer')).expect(200);
    const ownerPick = picks.body.picks.find(
      (p: { candidate: { id: string } }) => p.candidate.id === ids.get('owner'),
    );
    expect(ownerPick.candidate.hasVoiceIntro).toBe(true);
    expect(ownerPick.candidate.voiceIntro.durationSec).toBe(20);
    expect(ownerPick.candidate.voiceIntro.playbackPath).toBe(
      `/profile/voice-intro/${ids.get('owner')}/audio`,
    );
  });

  it('AAC + OGG accepted; short duration warns but is kept', async () => {
    const aac = await upload('viewer', makeAdtsAac(), 5).expect(200);
    expect(aac.body.voiceIntro.contentType).toBe('audio/aac');
    expect(aac.body.warning).toBe('SHORT_DURATION');

    const ogg = await upload('cara', makeOggOpus(), 15).expect(200);
    expect(ogg.body.voiceIntro.contentType).toBe('audio/ogg');
    expect(ogg.body.warning).toBeNull();
    const playback = await getAudio(ogg.body.voiceIntro.playbackPath, 'viewer').expect(200);
    expect(playback.headers['content-type']).toContain('audio/ogg');
  });

  it('invalid containers / base64 / durations are 400 (WebM called out)', async () => {
    const webm = await upload('owner', makeWebm(), 20).expect(400);
    expect(JSON.stringify(webm.body)).toContain('WebM');
    await upload('owner', Buffer.from('not audio at all, just text padding....'), 20).expect(400);
    await http()
      .post('/profile/voice-intro')
      .set(auth('owner'))
      .send({ audioBase64: '!!!not-base64!!!', durationSec: 20 })
      .expect(400);
    await upload('owner', makeM4a(), 31).expect(400);
    await upload('owner', makeM4a(), 0.5).expect(400);
    await upload('owner', makeM4a(), 0).expect(400);
    await http()
      .post('/profile/voice-intro')
      .set(auth('owner'))
      .send({ audioBase64: b64(makeM4a()) })
      .expect(400);
    // Failed uploads never clobber the existing intro.
    const me = await http().get('/profile/voice-intro/me').set(auth('owner')).expect(200);
    expect(me.body.voiceIntro.id).toBe(ownerIntroId);
  });

  it('beta voiceIntroMaxBytes caps uploads (413) and is admin-tunable', async () => {
    const before = await http().get('/admin/beta-settings').set(auth('admin')).expect(200);
    expect(before.body.voiceIntroMaxBytes).toBe(2097152);

    await http()
      .put('/admin/beta-settings')
      .set(auth('admin'))
      .send({ voiceIntroMaxBytes: 100 })
      .expect(200);
    await upload('owner', makeM4a(200), 20).expect(413);
    await http()
      .put('/admin/beta-settings')
      .set(auth('admin'))
      .send({ voiceIntroMaxBytes: 0 })
      .expect(400);
    await http()
      .put('/admin/beta-settings')
      .set(auth('admin'))
      .send({ voiceIntroMaxBytes: 6_000_001 })
      .expect(400);
    const restored = await http()
      .put('/admin/beta-settings')
      .set(auth('admin'))
      .send({ voiceIntroMaxBytes: 2097152 })
      .expect(200);
    expect(restored.body.voiceIntroMaxBytes).toBe(2097152);
  });

  it('banned upload is 403; other banned routes stay 401', async () => {
    await upload('banned', makeM4a(), 20).expect(403);
    await http().get('/profile/voice-intro/me').set(auth('banned')).expect(401);
  });

  it('playback privacy: blocked either way / banned / deleted / missing -> 404', async () => {
    const ownerPath = `/profile/voice-intro/${ids.get('owner')}/audio`;
    await getAudio(ownerPath, 'dan').expect(404); // owner blocked dan
    await getAudio(ownerPath, 'eve').expect(404); // eve blocked owner
    await getAudio(`/profile/voice-intro/${ids.get('banned')}/audio`, 'viewer').expect(404);
    await getAudio(`/profile/voice-intro/${ids.get('gone')}/audio`, 'viewer').expect(404);
    await getAudio(`/profile/voice-intro/${ids.get('nointro')}/audio`, 'viewer').expect(404);
    await getAudio(`/profile/voice-intro/${UNKNOWN_UUID}/audio`, 'viewer').expect(404);
  });

  it('report: self 400, missing 404, blocked reporter still allowed, queue carries ids', async () => {
    await http()
      .post(`/profile/voice-intro/${ids.get('owner')}/report`)
      .set(auth('owner'))
      .send({ reason: 'spam' })
      .expect(400);
    await http()
      .post(`/profile/voice-intro/${ids.get('nointro')}/report`)
      .set(auth('viewer'))
      .send({ reason: 'spam' })
      .expect(404);

    const res = await http()
      .post(`/profile/voice-intro/${ids.get('owner')}/report`)
      .set(auth('viewer'))
      .send({ reason: 'inappropriate', details: 'details here' })
      .expect(201);
    expect(res.body.reported).toBe(true);
    expect(res.body.report.voiceIntroId).toBe(ownerIntroId);
    expect(res.body.report.reportedId).toBe(ids.get('owner'));

    // dan is blocked by owner but can still report (safety flow).
    await http()
      .post(`/profile/voice-intro/${ids.get('owner')}/report`)
      .set(auth('dan'))
      .send({ reason: 'harassment' })
      .expect(201);

    const queue = await http().get('/admin/moderation/queue').set(auth('admin')).expect(200);
    const queued = queue.body.reports.filter(
      (r: { voiceIntroId: string | null }) => r.voiceIntroId === ownerIntroId,
    );
    expect(queued).toHaveLength(2);
    expect(queued[0].voiceIntroKey).toBeTruthy();
    await http().get('/admin/moderation/queue').set(auth('viewer')).expect(403);
  });

  it('replace: new id/key/bytes, one row, old reports survive unlinked', async () => {
    const mp3 = makeMp3WithId3();
    const res = await upload('owner', mp3, 25).expect(200);
    expect(res.body.voiceIntro.contentType).toBe('audio/mpeg');
    expect(res.body.voiceIntro.id).not.toBe(ownerIntroId);
    expect(await prisma.voiceIntro.count({ where: { userId: ids.get('owner') } })).toBe(1);

    const reports = await prisma.report.findMany({
      where: { reportedId: ids.get('owner') },
    });
    expect(reports).toHaveLength(2);
    for (const report of reports) {
      expect(report.voiceIntroId).toBeNull(); // SetNull on replace
      expect(report.voiceIntroKey).toBeTruthy(); // snapshot kept
    }

    const playback = await getAudio(res.body.voiceIntro.playbackPath, 'viewer').expect(200);
    expect(playback.headers['content-type']).toContain('audio/mpeg');
    expect(playback.headers.etag).not.toBe(ownerEtag);
    expect(Buffer.compare(playback.body as Buffer, mp3)).toBe(0);
    ownerIntroId = res.body.voiceIntro.id;
  });

  it('admin stats / reports / moderation playback / remove + audit', async () => {
    await http().get('/admin/voice-intros/stats').set(auth('viewer')).expect(403);
    const stats = await http().get('/admin/voice-intros/stats').set(auth('admin')).expect(200);
    expect(stats.body).toMatchObject({
      totalVoiceIntros: 5, // owner, viewer, cara, banned, gone
      usersWithVoiceIntro: 5,
      uploadsLast24h: 5,
      voiceIntroReports: 2,
      openVoiceIntroReports: 2,
      maxBytes: 2097152,
      byContentType: { 'audio/mpeg': 1, 'audio/aac': 1, 'audio/ogg': 1, 'audio/mp4': 2 },
    });
    expect(stats.body.totalSizeBytes).toBeGreaterThan(0);
    expect(stats.body.averageDurationSec).toBeCloseTo(17, 5);

    const reports = await http()
      .get('/admin/voice-intros/reports?status=OPEN')
      .set(auth('admin'))
      .expect(200);
    expect(reports.body.reports).toHaveLength(2);
    expect(reports.body.reports[0].voiceIntroId).toBeNull();
    expect(reports.body.reports[0].voiceIntroKey).toBeTruthy();
    expect(reports.body.reports[0].voiceIntro).toBeNull();
    expect(reports.body.reports[0].reported.id).toBe(ids.get('owner'));
    await http().get('/admin/voice-intros/reports?status=NOPE').set(auth('admin')).expect(400);
    await http().get('/admin/voice-intros/reports').set(auth('viewer')).expect(403);

    // Moderation playback bypasses the banned-owner 404.
    await getAudio(`/admin/voice-intros/${ids.get('banned')}/audio`, 'admin').expect(200);
    await getAudio(`/admin/voice-intros/${ids.get('banned')}/audio`, 'viewer').expect(403);

    await http()
      .delete(`/admin/voice-intros/${ids.get('cara')}`)
      .set(auth('viewer'))
      .expect(403);
    const removed = await http()
      .delete(`/admin/voice-intros/${ids.get('cara')}`)
      .set(auth('admin'))
      .expect(200);
    expect(removed.body.deleted).toBe(true);
    expect(removed.body.userId).toBe(ids.get('cara'));
    await getAudio(`/profile/voice-intro/${ids.get('cara')}/audio`, 'viewer').expect(404);
    await http()
      .delete(`/admin/voice-intros/${ids.get('cara')}`)
      .set(auth('admin'))
      .expect(404);

    const audit = await prisma.adminAuditLog.findFirst({
      where: { action: 'voice_intro.delete', adminId: ids.get('admin') },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).not.toBeNull();
    expect(audit!.targetType).toBe('voice_intro');
  });

  it('delete own: scoped to caller and idempotent', async () => {
    const res = await http().delete('/profile/voice-intro').set(auth('viewer')).expect(200);
    expect(res.body).toEqual({ deleted: true, hasVoiceIntro: false, voiceIntro: null });
    const again = await http().delete('/profile/voice-intro').set(auth('viewer')).expect(200);
    expect(again.body.deleted).toBe(false);
    const me = await http().get('/profile/voice-intro/me').set(auth('viewer')).expect(200);
    expect(me.body).toEqual({ hasVoiceIntro: false, voiceIntro: null });
    await getAudio(`/profile/voice-intro/${ids.get('viewer')}/audio`, 'owner').expect(404);
    // Owner's intro is untouched by viewer's delete.
    expect(await prisma.voiceIntro.count({ where: { userId: ids.get('owner') } })).toBe(1);
  });

  it('export carries voice-intro metadata only (no bytes/key)', async () => {
    const res = await http().get('/auth/me/export').set(auth('owner')).expect(200);
    expect(res.body.voiceIntro).toMatchObject({
      playbackPath: `/profile/voice-intro/${ids.get('owner')}/audio`,
      contentType: 'audio/mpeg',
      durationSec: 25,
    });
    expect(res.body.voiceIntro.data).toBeUndefined();
    expect(res.body.voiceIntro.storageKey).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(b64(makeMp3WithId3()));
  });

  it('account deletion purges the intro; reports about it survive', async () => {
    await upload('cara', makeM4a(), 18).expect(200);
    await http()
      .post(`/profile/voice-intro/${ids.get('cara')}/report`)
      .set(auth('viewer'))
      .send({ reason: 'spam' })
      .expect(201);

    await http().delete('/auth/me').set(auth('cara')).send({ confirmation: 'DELETE' }).expect(200);
    expect(await prisma.voiceIntro.count({ where: { userId: ids.get('cara') } })).toBe(0);
    const report = await prisma.report.findFirst({ where: { reportedId: ids.get('cara') } });
    expect(report).not.toBeNull();
    expect(report!.voiceIntroId).toBeNull();
    expect(report!.voiceIntroKey).toBeTruthy();
    await getAudio(`/profile/voice-intro/${ids.get('cara')}/audio`, 'viewer').expect(404);
  });
});
