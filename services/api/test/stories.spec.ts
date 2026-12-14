import { execFileSync } from 'child_process';
import * as path from 'path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { TokenService } from '../src/auth/token.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { StoriesService } from '../src/stories/stories.service';
import { EmbeddedPg, startEmbeddedPostgres } from './embedded-pg';

/**
 * Stories backend: create/feed/view/react/viewers/report/delete,
 * media privacy, blocks both ways, expiry + cleanup, banned 403,
 * admin stats/remove + audit, export/account-deletion purge.
 * Ephemeral embedded PostgreSQL + real migrations (incl. stories).
 * Note the 20/min create throttle is per IP; this file stays under it.
 */

function jpegSegment(marker: number, payload: Buffer): Buffer {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), length, payload]);
}

function makeJpeg(): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    jpegSegment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'binary')),
    jpegSegment(0xe1, Buffer.from('Exif\0\0GPS-SECRET-LOCATION', 'binary')),
    jpegSegment(0xdb, Buffer.alloc(64, 8)),
    jpegSegment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
    jpegSegment(0xc4, Buffer.alloc(28, 0)),
    jpegSegment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56]),
    Buffer.from([0xff, 0xd9]),
  ]);
}
const jpegB64 = () => makeJpeg().toString('base64');
const UNKNOWN_UUID = '00000000-0000-4000-8000-000000000000';

describe('Stories (integration)', () => {
  let pg: EmbeddedPg;
  let app: INestApplication;
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  const tokens = new Map<string, string>();
  const ids = new Map<string, string>();
  let ownerTextId = '';
  let ownerPhotoId = '';
  let ownerPhotoUrl = '';
  let caraStoryId = '';
  let danStoryId = '';
  let danPhotoUrl = '';
  let eveStoryId = '';

  async function seedUser(
    key: string,
    opts: { role?: string; isBanned?: boolean; deletedAt?: Date; photoUrl?: string } = {},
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
        profile: {
          create: {
            displayName: key,
            gender: 'FEMALE',
            city: 'Yangon',
            photoUrl: opts.photoUrl ?? null,
            photos: opts.photoUrl ? [opts.photoUrl] : [],
          },
        },
      },
    });
    ids.set(key, user.id);
    const issued = await moduleRef.get(TokenService).issue(user);
    tokens.set(key, issued.accessToken);
    return user;
  }

  const auth = (key: string) => ({ Authorization: `Bearer ${tokens.get(key)}` });
  const http = () => request(app.getHttpServer());

  function getMedia(pathname: string, key?: string) {
    const req = http().get(pathname);
    if (key) req.set(auth(key));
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
    process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-0123456789';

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

    await seedUser('owner', { photoUrl: 'https://example.com/owner.jpg' });
    await seedUser('viewer');
    await seedUser('other');
    await seedUser('cara');
    await seedUser('dan');
    await seedUser('eve');
    await seedUser('banned', { isBanned: true });
    await seedUser('admin', { role: 'ADMIN' });
    await seedUser('gone');
    await seedUser('deletedAuthor', { deletedAt: new Date() });

    // owner blocks dan; eve blocks owner (both directions must hide).
    await prisma.block.create({
      data: { blockerId: ids.get('owner')!, blockedId: ids.get('dan')! },
    });
    await prisma.block.create({
      data: { blockerId: ids.get('eve')!, blockedId: ids.get('owner')! },
    });

    // Pre-seeded invisible stories: banned author + deleted author.
    const future = new Date(Date.now() + 3600_000);
    await prisma.story.create({
      data: {
        userId: ids.get('banned')!,
        type: 'TEXT',
        text: 'banned story',
        bgColor: '#111827',
        expiresAt: future,
      },
    });
    await prisma.story.create({
      data: {
        userId: ids.get('deletedAuthor')!,
        type: 'TEXT',
        text: 'deleted story',
        bgColor: '#111827',
        expiresAt: future,
      },
    });
  });

  afterAll(async () => {
    if (prisma) await prisma.user.deleteMany();
    if (app) await app.close();
    for (const k of ['DATABASE_URL', 'JWT_SECRET']) delete process.env[k];
    if (pg) await pg.stop();
  });

  it('create TEXT: exact shape, 24h expiry, bgColor normalized; validation rejects', async () => {
    const res = await http()
      .post('/stories')
      .set(auth('owner'))
      .send({ type: 'TEXT', text: '  hello stories  ', bgColor: '#DB2777' })
      .expect(201);
    ownerTextId = res.body.id;
    expect(Object.keys(res.body).sort()).toEqual(
      [
        'author',
        'bgColor',
        'createdAt',
        'expiresAt',
        'id',
        'photoUrl',
        'reactionCount',
        'reactedByMe',
        'text',
        'type',
        'viewCount',
        'viewedByMe',
      ].sort(),
    );
    expect(res.body).toMatchObject({
      type: 'TEXT',
      text: 'hello stories',
      bgColor: '#db2777',
      photoUrl: null,
      viewCount: 0,
      reactionCount: 0,
      reactedByMe: false,
      viewedByMe: true,
      author: {
        id: ids.get('owner'),
        displayName: 'owner',
        photoUrl: 'https://example.com/owner.jpg',
      },
    });
    const ttl = Date.parse(res.body.expiresAt) - Date.parse(res.body.createdAt);
    expect(ttl).toBe(24 * 3600_000);

    await http()
      .post('/stories')
      .set(auth('owner'))
      .send({ type: 'TEXT', text: 'x', bgColor: '#123456' })
      .expect(400);
    await http()
      .post('/stories')
      .set(auth('owner'))
      .send({ type: 'TEXT', text: '   ', bgColor: '#111827' })
      .expect(400);
    await http()
      .post('/stories')
      .set(auth('owner'))
      .send({ type: 'TEXT', text: 'a'.repeat(281), bgColor: '#111827' })
      .expect(400);
    await http()
      .post('/stories')
      .set(auth('owner'))
      .send({ type: 'PHOTO', imageBase64: Buffer.from('GIF89a nope').toString('base64') })
      .expect(400);
    await http().post('/stories').set(auth('owner')).send({ type: 'PHOTO' }).expect(400);
    await http().post('/stories').send({ type: 'TEXT', text: 'x', bgColor: '#111827' }).expect(401);
  });

  it('create PHOTO: caption in text, EXIF stripped, media auth/privacy headers', async () => {
    const res = await http()
      .post('/stories')
      .set(auth('owner'))
      .send({ type: 'PHOTO', imageBase64: jpegB64(), caption: 'sunset' })
      .expect(201);
    ownerPhotoId = res.body.id;
    ownerPhotoUrl = res.body.photoUrl;
    expect(res.body).toMatchObject({ type: 'PHOTO', text: 'sunset', bgColor: null });
    expect(ownerPhotoUrl).toMatch(/^\/stories\/media\/[A-Za-z0-9_-]+$/);
    const row = await prisma.story.findUniqueOrThrow({ where: { id: ownerPhotoId } });
    expect(Buffer.from(row.data!).includes('GPS-SECRET-LOCATION')).toBe(false);
    expect(row.contentType).toBe('image/jpeg');

    const media = await getMedia(ownerPhotoUrl, 'viewer').expect(200);
    expect(media.headers['content-type']).toContain('image/jpeg');
    expect(media.headers['cache-control']).toContain('private');
    expect(media.headers['x-content-type-options']).toBe('nosniff');
    expect((media.body as Buffer).includes('Exif')).toBe(false);
    await http()
      .get(ownerPhotoUrl)
      .set(auth('viewer'))
      .set('If-None-Match', media.headers.etag)
      .expect(304);
    await getMedia(ownerPhotoUrl).expect(401);
    await getMedia('/stories/media/unknownunknownunknown1', 'viewer').expect(404);
  });

  it('feed: own first, grouped, excludes blocked both ways + banned/deleted authors; pagination', async () => {
    const cara = await http()
      .post('/stories')
      .set(auth('cara'))
      .send({ type: 'TEXT', text: 'cara here', bgColor: '#ff4d8d' })
      .expect(201);
    caraStoryId = cara.body.id;
    const dan = await http()
      .post('/stories')
      .set(auth('dan'))
      .send({ type: 'PHOTO', imageBase64: jpegB64() })
      .expect(201);
    danStoryId = dan.body.id;
    danPhotoUrl = dan.body.photoUrl;
    const eve = await http()
      .post('/stories')
      .set(auth('eve'))
      .send({ type: 'TEXT', text: 'eve here', bgColor: '#16a34a' })
      .expect(201);
    eveStoryId = eve.body.id;

    const feed = await http().get('/stories/feed').set(auth('owner')).expect(200);
    expect(feed.body.nextCursor).toBeNull();
    expect(feed.body.groups).toHaveLength(2);
    expect(feed.body.groups[0]).toMatchObject({ isOwn: true, hasUnviewed: false });
    expect(feed.body.groups[0].author.id).toBe(ids.get('owner'));
    // Playback order: oldest first.
    expect(feed.body.groups[0].stories.map((s: { id: string }) => s.id)).toEqual([
      ownerTextId,
      ownerPhotoId,
    ]);
    expect(feed.body.groups[1]).toMatchObject({ isOwn: false, hasUnviewed: true });
    expect(feed.body.groups[1].author.id).toBe(ids.get('cara'));
    const authorIds = feed.body.groups.map((g: { author: { id: string } }) => g.author.id);
    expect(authorIds).not.toContain(ids.get('dan'));
    expect(authorIds).not.toContain(ids.get('eve'));
    expect(authorIds).not.toContain(ids.get('banned'));
    expect(authorIds).not.toContain(ids.get('deletedAuthor'));

    const page1 = await http().get('/stories/feed?limit=1').set(auth('owner')).expect(200);
    expect(page1.body.groups).toHaveLength(1);
    expect(page1.body.groups[0].isOwn).toBe(true);
    expect(page1.body.nextCursor).toBeTruthy();
    const page2 = await http()
      .get(`/stories/feed?limit=1&cursor=${encodeURIComponent(page1.body.nextCursor)}`)
      .set(auth('owner'))
      .expect(200);
    expect(page2.body.groups).toHaveLength(1);
    expect(page2.body.groups[0].author.id).toBe(ids.get('cara'));
    expect(page2.body.nextCursor).toBeNull();
    await http().get('/stories/feed?cursor=not-a-cursor').set(auth('owner')).expect(400);
    await http().get('/stories/feed?limit=0').set(auth('owner')).expect(400);

    // Blocked story is invisible to view/react/media too (404, no leak).
    await http().post(`/stories/${danStoryId}/view`).set(auth('owner')).expect(404);
    await http().post(`/stories/${eveStoryId}/react`).set(auth('owner')).expect(404);
    await getMedia(danPhotoUrl, 'owner').expect(404);
    await getMedia(danPhotoUrl, 'viewer').expect(200);
  });

  it('view: unique per viewer, own view not counted, hasUnviewed clears', async () => {
    await http()
      .post(`/stories/${ownerPhotoId}/view`)
      .set(auth('viewer'))
      .expect(200)
      .expect({ viewCount: 1 });
    await http()
      .post(`/stories/${ownerPhotoId}/view`)
      .set(auth('viewer'))
      .expect(200)
      .expect({ viewCount: 1 });
    await http()
      .post(`/stories/${ownerPhotoId}/view`)
      .set(auth('owner'))
      .expect(200)
      .expect({ viewCount: 1 });
    await http()
      .post(`/stories/${ownerPhotoId}/view`)
      .set(auth('other'))
      .expect(200)
      .expect({ viewCount: 2 });
    await http()
      .post(`/stories/${ownerPhotoId}/view`)
      .set(auth('cara'))
      .expect(200)
      .expect({ viewCount: 3 });
    await http().post(`/stories/${UNKNOWN_UUID}/view`).set(auth('viewer')).expect(404);

    let feed = await http().get('/stories/feed').set(auth('viewer')).expect(200);
    let ownerGroup = feed.body.groups.find(
      (g: { author: { id: string } }) => g.author.id === ids.get('owner'),
    );
    expect(ownerGroup.hasUnviewed).toBe(true); // text story still unviewed
    await http().post(`/stories/${ownerTextId}/view`).set(auth('viewer')).expect(200);
    feed = await http().get('/stories/feed').set(auth('viewer')).expect(200);
    ownerGroup = feed.body.groups.find(
      (g: { author: { id: string } }) => g.author.id === ids.get('owner'),
    );
    expect(ownerGroup.hasUnviewed).toBe(false);
    expect(ownerGroup.stories.every((s: { viewedByMe: boolean }) => s.viewedByMe)).toBe(true);
  });

  it('react: heart toggles, unique per user', async () => {
    await http()
      .post(`/stories/${ownerPhotoId}/react`)
      .set(auth('viewer'))
      .expect(200)
      .expect({ reacted: true, reactionCount: 1 });
    await http()
      .post(`/stories/${ownerPhotoId}/react`)
      .set(auth('viewer'))
      .expect(200)
      .expect({ reacted: false, reactionCount: 0 });
    await http()
      .post(`/stories/${ownerPhotoId}/react`)
      .set(auth('viewer'))
      .expect(200)
      .expect({ reacted: true, reactionCount: 1 });
    await http()
      .post(`/stories/${ownerPhotoId}/react`)
      .set(auth('other'))
      .expect(200)
      .expect({ reacted: true, reactionCount: 2 });
    expect(await prisma.storyReaction.count({ where: { storyId: ownerPhotoId } })).toBe(2);
  });

  it('viewers: owner only, with reacted flags', async () => {
    const res = await http().get(`/stories/${ownerPhotoId}/viewers`).set(auth('owner')).expect(200);
    expect(res.body.viewCount).toBe(3);
    const byId = new Map<string, { viewedAt?: string } & Record<string, unknown>>(
      res.body.viewers.map((v: { id: string }) => [v.id, v]),
    );
    expect(byId.get(ids.get('viewer')!)).toMatchObject({ displayName: 'viewer', reacted: true });
    expect(byId.get(ids.get('other')!)).toMatchObject({ reacted: true });
    expect(byId.get(ids.get('cara')!)).toMatchObject({ reacted: false });
    expect(byId.get(ids.get('viewer')!)?.viewedAt).toBeTruthy();
    await http().get(`/stories/${ownerPhotoId}/viewers`).set(auth('viewer')).expect(403);
    await http().get(`/stories/${UNKNOWN_UUID}/viewers`).set(auth('owner')).expect(404);
  });

  it('report: creates Report with storyId into moderation queue; own report 400', async () => {
    const res = await http()
      .post(`/stories/${caraStoryId}/report`)
      .set(auth('viewer'))
      .send({ reason: 'spam', details: 'looks like spam' })
      .expect(201);
    expect(res.body.report).toMatchObject({
      storyId: caraStoryId,
      reportedId: ids.get('cara'),
      reason: 'spam',
      status: 'OPEN',
    });
    const row = await prisma.report.findUniqueOrThrow({ where: { id: res.body.report.id } });
    expect(row.storyId).toBe(caraStoryId);

    const queue = await http().get('/admin/moderation/queue').set(auth('admin')).expect(200);
    expect(queue.body.reports).toContainEqual(
      expect.objectContaining({ id: row.id, storyId: caraStoryId }),
    );
    await http()
      .post(`/stories/${ownerPhotoId}/report`)
      .set(auth('owner'))
      .send({ reason: 'mine' })
      .expect(400);
    await http()
      .post(`/stories/${UNKNOWN_UUID}/report`)
      .set(auth('viewer'))
      .send({ reason: 'ghost' })
      .expect(404);
  });

  it('expiry: excluded from feed, media/view 404, cleanup hard-deletes, report survives nulled', async () => {
    const expired = await prisma.story.create({
      data: {
        userId: ids.get('cara')!,
        type: 'PHOTO',
        photoKey: 'expired-story-key-00001',
        contentType: 'image/jpeg',
        sizeBytes: 4,
        data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
        createdAt: new Date(Date.now() - 25 * 3600_000),
        expiresAt: new Date(Date.now() - 3600_000),
      },
    });
    const report = await prisma.report.create({
      data: {
        reporterId: ids.get('viewer')!,
        reportedId: ids.get('cara')!,
        storyId: expired.id,
        reason: 'old',
      },
    });

    const feed = await http().get('/stories/feed').set(auth('viewer')).expect(200);
    const caraGroup = feed.body.groups.find(
      (g: { author: { id: string } }) => g.author.id === ids.get('cara'),
    );
    expect(caraGroup.stories.map((s: { id: string }) => s.id)).toEqual([caraStoryId]);
    await getMedia('/stories/media/expired-story-key-00001', 'viewer').expect(404);
    await http().post(`/stories/${expired.id}/view`).set(auth('viewer')).expect(404);

    const result = await moduleRef.get(StoriesService).cleanupExpiredStories();
    expect(result.deleted).toBeGreaterThanOrEqual(1);
    expect(await prisma.story.findUnique({ where: { id: expired.id } })).toBeNull();
    const surviving = await prisma.report.findUniqueOrThrow({ where: { id: report.id } });
    expect(surviving.storyId).toBeNull();
  });

  it('banned: cannot post (403), other story routes 401', async () => {
    const before = await prisma.story.count({ where: { userId: ids.get('banned') } });
    await http()
      .post('/stories')
      .set(auth('banned'))
      .send({ type: 'TEXT', text: 'let me in', bgColor: '#111827' })
      .expect(403);
    expect(await prisma.story.count({ where: { userId: ids.get('banned') } })).toBe(before);
    await http().get('/stories/feed').set(auth('banned')).expect(401);
  });

  it('delete: other 403, own soft-deletes and leaves feed, repeat 404', async () => {
    await http().delete(`/stories/${ownerTextId}`).set(auth('viewer')).expect(403);
    await http()
      .delete(`/stories/${ownerTextId}`)
      .set(auth('owner'))
      .expect(200)
      .expect({ deleted: true, id: ownerTextId });
    const row = await prisma.story.findUniqueOrThrow({ where: { id: ownerTextId } });
    expect(row.deletedAt).toBeTruthy();
    const feed = await http().get('/stories/feed').set(auth('owner')).expect(200);
    expect(feed.body.groups[0].stories.map((s: { id: string }) => s.id)).toEqual([ownerPhotoId]);
    await http().delete(`/stories/${ownerTextId}`).set(auth('owner')).expect(404);
  });

  it('export + account deletion: stories/views/reactions purged, export has no bytes', async () => {
    const created = await http()
      .post('/stories')
      .set(auth('gone'))
      .send({ type: 'TEXT', text: 'gone soon', bgColor: '#475569' })
      .expect(201);
    await http().post(`/stories/${ownerPhotoId}/view`).set(auth('gone')).expect(200);
    await http().post(`/stories/${ownerPhotoId}/react`).set(auth('gone')).expect(200);

    const exported = await http().get('/auth/me/export').set(auth('gone')).expect(200);
    expect(exported.body.stories).toContainEqual(
      expect.objectContaining({ id: created.body.id, type: 'TEXT', text: 'gone soon' }),
    );
    expect(exported.body.storyViews).toContainEqual(
      expect.objectContaining({ storyId: ownerPhotoId }),
    );
    expect(exported.body.storyReactions).toContainEqual(
      expect.objectContaining({ storyId: ownerPhotoId, type: 'HEART' }),
    );

    await http().delete('/auth/me').set(auth('gone')).send({ confirmation: 'DELETE' }).expect(200);
    expect(await prisma.story.count({ where: { userId: ids.get('gone') } })).toBe(0);
    expect(await prisma.storyView.count({ where: { viewerId: ids.get('gone') } })).toBe(0);
    expect(await prisma.storyReaction.count({ where: { userId: ids.get('gone') } })).toBe(0);
  });

  it('admin: stats aggregated, remove + audit log, non-admin 403', async () => {
    await http().get('/admin/stories/stats').set(auth('viewer')).expect(403);
    await http().delete(`/admin/stories/${caraStoryId}`).set(auth('viewer')).expect(403);

    const stats = await http().get('/admin/stories/stats').set(auth('admin')).expect(200);
    expect(stats.body).toMatchObject({
      activeStories: expect.any(Number),
      totalViews: expect.any(Number),
      totalReactions: expect.any(Number),
      openStoryReports: 1,
    });
    expect(stats.body.activeStories).toBeGreaterThanOrEqual(3);
    expect(stats.body.photoStories).toBeGreaterThanOrEqual(2);
    expect(stats.body.textStories).toBeGreaterThanOrEqual(2);
    expect(stats.body.deletedStories).toBeGreaterThanOrEqual(1);

    await http()
      .delete(`/admin/stories/${caraStoryId}`)
      .set(auth('admin'))
      .expect(200)
      .expect({ deleted: true, id: caraStoryId });
    const feed = await http().get('/stories/feed').set(auth('viewer')).expect(200);
    expect(feed.body.groups.map((g: { author: { id: string } }) => g.author.id)).not.toContain(
      ids.get('cara'),
    );
    const audit = await prisma.adminAuditLog.findFirst({
      where: { action: 'story.delete', targetId: caraStoryId },
    });
    expect(audit).toMatchObject({ adminId: ids.get('admin'), targetType: 'story' });
    await http().delete(`/admin/stories/${caraStoryId}`).set(auth('admin')).expect(404);
  });
});
