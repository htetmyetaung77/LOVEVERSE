import { execFileSync } from 'child_process';
import * as path from 'path';
import { deflateSync } from 'zlib';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { TokenService } from '../src/auth/token.service';
import { publicProfile } from '../src/dating/dating.service';
import { processProfilePhoto } from '../src/dating/profile-photo';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddedPg, startEmbeddedPostgres } from './embedded-pg';

/**
 * Profile photo upload: POST/DELETE /profile/photo and
 * GET /profile/photos/:key. Ephemeral embedded PostgreSQL + real
 * migrations (incl. profile_photos). Note the 10/min upload throttle
 * is per IP, so this file keeps total upload requests under 10.
 */

// ---- Synthetic images ---------------------------------------------------------

function jpegSegment(marker: number, payload: Buffer): Buffer {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), length, payload]);
}

function makeJpeg(): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), // SOI
    jpegSegment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'binary')), // APP0
    jpegSegment(0xe1, Buffer.from('Exif\0\0GPS-SECRET-LOCATION', 'binary')), // APP1 EXIF
    jpegSegment(0xe2, Buffer.from('ICC_PROFILE\0secret', 'binary')), // APP2
    jpegSegment(0xfe, Buffer.from('a private comment')), // COM
    jpegSegment(0xdb, Buffer.alloc(64, 8)), // DQT (contents unchecked)
    jpegSegment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])), // SOF0 1x1
    jpegSegment(0xc4, Buffer.alloc(28, 0)), // DHT (contents unchecked)
    jpegSegment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), // SOS header
    Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56]), // scan data (FF00 = stuffed FF)
    Buffer.from([0xff, 0xd9]), // EOI
  ]);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function pngChunk(type: string, payload: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), payload]);
  let crc = 0xffffffff;
  for (const byte of typed) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, typed, crcBuf]);
}

function makePng(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('tEXt', Buffer.from('Comment\0GPS-SECRET-LOCATION', 'binary')),
    pngChunk('eXIf', Buffer.from('Exif\0\0secret', 'binary')),
    pngChunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0]))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function webpChunk(type: string, payload: Buffer): Buffer {
  const size = Buffer.alloc(4);
  size.writeUInt32LE(payload.length);
  const pad = payload.length % 2 ? Buffer.from([0]) : Buffer.alloc(0);
  return Buffer.concat([Buffer.from(type, 'ascii'), size, payload, pad]);
}

function makeWebp(): Buffer {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x08 | 0x04; // EXIF + XMP feature flags
  const body = Buffer.concat([
    webpChunk('VP8X', vp8x),
    webpChunk('VP8L', Buffer.from([0x2f, 0, 0, 0, 0])),
    webpChunk('EXIF', Buffer.from('GPS-SECRET-LOCATION')),
    webpChunk('XMP ', Buffer.from('<x:xmpmeta>secret</x:xmpmeta>')),
  ]);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]);
}

const b64 = (buf: Buffer) => buf.toString('base64');

describe('processProfilePhoto (unit)', () => {
  it('strips JPEG APP1/APP2/COM but keeps JFIF and scan data', () => {
    const { data, contentType } = processProfilePhoto(b64(makeJpeg()));
    expect(contentType).toBe('image/jpeg');
    expect(data.includes('Exif')).toBe(false);
    expect(data.includes('GPS-SECRET-LOCATION')).toBe(false);
    expect(data.includes('ICC_PROFILE')).toBe(false);
    expect(data.includes('private comment')).toBe(false);
    expect(data.includes('JFIF')).toBe(true);
    expect(data[0]).toBe(0xff);
    expect(data[data.length - 1]).toBe(0xd9);
  });

  it('strips PNG text/EXIF chunks and accepts a data: URL', () => {
    const { data, contentType } = processProfilePhoto(`data:image/png;base64,${b64(makePng())}`);
    expect(contentType).toBe('image/png');
    expect(data.includes('tEXt')).toBe(false);
    expect(data.includes('eXIf')).toBe(false);
    expect(data.includes('GPS-SECRET-LOCATION')).toBe(false);
    expect(data.includes('IDAT')).toBe(true);
    expect(data.includes('IEND')).toBe(true);
  });

  it('strips WebP EXIF/XMP chunks, clears VP8X flags, fixes RIFF size', () => {
    const { data, contentType } = processProfilePhoto(b64(makeWebp()));
    expect(contentType).toBe('image/webp');
    expect(data.includes('EXIF')).toBe(false);
    expect(data.includes('XMP')).toBe(false);
    expect(data.includes('GPS-SECRET-LOCATION')).toBe(false);
    expect(data.readUInt32LE(4) + 8).toBe(data.length);
    // VP8X payload starts at offset 20; feature flags cleared.
    expect(data[20] & (0x08 | 0x04)).toBe(0);
  });

  it('rejects bad magic bytes, invalid base64 and oversize images', () => {
    expect(() => processProfilePhoto(b64(Buffer.from('GIF89a not allowed')))).toThrow();
    expect(() => processProfilePhoto('!!!not-base64!!!')).toThrow();
    expect(() => processProfilePhoto('')).toThrow();
    const oversize = Buffer.alloc(5 * 1024 * 1024 + 1);
    makeJpeg().copy(oversize);
    expect(() => processProfilePhoto(b64(oversize))).toThrow(/5 MB/);
  });

  it('publicProfile exposes https + uploaded paths, never tg:', () => {
    const user = {
      id: 'u1',
      dateOfBirth: new Date('2000-01-15'),
      profile: {
        displayName: 'May',
        bio: null,
        gender: 'FEMALE',
        city: null,
        countryCode: null,
        interests: [],
        photoUrl: 'tg:file-id-1',
        photos: [
          'tg:file-id-1',
          '/profile/photos/abcdefghijklmnopqrstuv',
          'https://example.com/a.jpg',
          'http://example.com/b.jpg',
        ],
        isVerified: false,
      },
    } as never;
    const pub = publicProfile(user);
    expect(pub.photoUrl).toBe('/profile/photos/abcdefghijklmnopqrstuv');
    expect(pub.photos).toEqual([
      '/profile/photos/abcdefghijklmnopqrstuv',
      'https://example.com/a.jpg',
    ]);
  });
});

describe('Profile photo upload (integration)', () => {
  let pg: EmbeddedPg;
  let app: INestApplication;
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  const tokens = new Map<string, string>();
  const ids = new Map<string, string>();
  let ownerPhotoPath = '';
  let otherPhotoPath = '';

  async function seedUser(key: string, photos: string[] = [], photoUrl: string | null = null) {
    const user = await prisma.user.create({
      data: {
        email: `${key}@example.com`,
        dateOfBirth: new Date('2000-01-15'),
        preferences: { create: {} },
        privacy: { create: {} },
        profile: {
          create: { displayName: key, gender: 'FEMALE', city: 'Yangon', photos, photoUrl },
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

  function getPhoto(pathname: string, key?: string) {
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
    process.env.JWT_SECRET = 'test-jwt-secret-for-profile-photo-spec';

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
    // Mirror main.ts body-parser limits (8 MB JSON for base64 photos).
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

    await seedUser(
      'owner',
      ['tg:bot-file-id', 'https://example.com/old.jpg'],
      'https://example.com/old.jpg',
    );
    await seedUser('other');
    await seedUser('cap');
    await seedUser('gone');
  });

  afterAll(async () => {
    if (prisma) await prisma.user.deleteMany();
    if (app) await app.close();
    for (const k of ['DATABASE_URL', 'JWT_SECRET']) delete process.env[k];
    if (pg) await pg.stop();
  });

  it('upload: valid JPEG returns profile shape, prepends path, preserves https/tg:', async () => {
    const res = await http()
      .post('/profile/photo')
      .set(auth('owner'))
      .send({ imageBase64: b64(makeJpeg()) })
      .expect(200);
    expect(res.body.photoUrl).toMatch(/^\/profile\/photos\/[A-Za-z0-9_-]+$/);
    ownerPhotoPath = res.body.photoUrl;
    expect(res.body.photos[0]).toBe(ownerPhotoPath);
    expect(res.body.photos).toContain('https://example.com/old.jpg');
    expect(res.body.photos).not.toContain('tg:bot-file-id');
    expect(res.body.displayName).toBe('owner');

    const profile = await prisma.profile.findUniqueOrThrow({ where: { userId: ids.get('owner') } });
    expect(profile.photos).toEqual([
      ownerPhotoPath,
      'tg:bot-file-id',
      'https://example.com/old.jpg',
    ]);
    const row = await prisma.profilePhoto.findFirstOrThrow({ where: { userId: ids.get('owner') } });
    expect(row.contentType).toBe('image/jpeg');
    expect(row.sizeBytes).toBe(row.data.length);
    expect(Buffer.from(row.data).includes('GPS-SECRET-LOCATION')).toBe(false);
  });

  it('serve: logged-in users get bytes + private cache + nosniff; anon 401; unknown 404', async () => {
    const res = await getPhoto(ownerPhotoPath, 'other').expect(200);
    expect(res.headers['content-type']).toContain('image/jpeg');
    expect(res.headers['cache-control']).toContain('private');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    const body = res.body as Buffer;
    expect(body[0]).toBe(0xff);
    expect(body[1]).toBe(0xd8);
    expect(body.includes('Exif')).toBe(false);

    const etag = res.headers.etag as string;
    expect(etag).toBeTruthy();
    await http().get(ownerPhotoPath).set(auth('other')).set('If-None-Match', etag).expect(304);

    await getPhoto(ownerPhotoPath).expect(401);
    await getPhoto('/profile/photos/unknownunknownunknown1', 'other').expect(404);
    await http()
      .post('/profile/photo')
      .send({ imageBase64: b64(makeJpeg()) })
      .expect(401);
  });

  it('upload: PNG works; bad magic / invalid base64 / oversize rejected', async () => {
    const res = await http()
      .post('/profile/photo')
      .set(auth('owner'))
      .send({ imageBase64: b64(makePng()) })
      .expect(200);
    const pngPath = res.body.photoUrl as string;
    const served = await getPhoto(pngPath, 'owner').expect(200);
    expect(served.headers['content-type']).toContain('image/png');
    expect((served.body as Buffer).includes('GPS-SECRET-LOCATION')).toBe(false);

    await http()
      .post('/profile/photo')
      .set(auth('owner'))
      .send({ imageBase64: b64(Buffer.from('GIF89a not allowed')) })
      .expect(400);
    await http()
      .post('/profile/photo')
      .set(auth('owner'))
      .send({ imageBase64: '!!!not-base64!!!' })
      .expect(400);
    const oversize = Buffer.alloc(5 * 1024 * 1024 + 1);
    makeJpeg().copy(oversize);
    await http()
      .post('/profile/photo')
      .set(auth('owner'))
      .send({ imageBase64: b64(oversize) })
      .expect(413);
    // Only the two valid uploads were stored.
    expect(await prisma.profilePhoto.count({ where: { userId: ids.get('owner') } })).toBe(2);
  });

  it('PATCH: cannot set another user uploaded path, tg: or http; tg: preserved', async () => {
    const otherUpload = await http()
      .post('/profile/photo')
      .set(auth('other'))
      .send({ imageBase64: b64(makeWebp()) })
      .expect(200);
    otherPhotoPath = otherUpload.body.photoUrl;
    const served = await getPhoto(otherPhotoPath, 'owner').expect(200);
    expect(served.headers['content-type']).toContain('image/webp');

    await http()
      .patch('/profile/me')
      .set(auth('owner'))
      .send({ photoUrl: otherPhotoPath })
      .expect(400);
    await http()
      .patch('/profile/me')
      .set(auth('owner'))
      .send({ photos: ['tg:forged-file-id'] })
      .expect(400);
    await http()
      .patch('/profile/me')
      .set(auth('owner'))
      .send({ photoUrl: 'http://example.com/a.jpg' })
      .expect(400);

    // Own uploaded path + https are fine; omitting tg: keeps it in DB.
    const res = await http()
      .patch('/profile/me')
      .set(auth('owner'))
      .send({ photoUrl: ownerPhotoPath, photos: [ownerPhotoPath, 'https://example.com/old.jpg'] })
      .expect(200);
    expect(res.body.photoUrl).toBe(ownerPhotoPath);
    const profile = await prisma.profile.findUniqueOrThrow({ where: { userId: ids.get('owner') } });
    expect(profile.photos).toContain('tg:bot-file-id');
  });

  it('delete: removes only caller uploaded photos, preserves https/tg:', async () => {
    const res = await http().delete('/profile/photo').set(auth('owner')).expect(200);
    expect(res.body.photos).toEqual(['https://example.com/old.jpg']);
    expect(res.body.photoUrl).toBe('https://example.com/old.jpg');
    expect(await prisma.profilePhoto.count({ where: { userId: ids.get('owner') } })).toBe(0);
    const profile = await prisma.profile.findUniqueOrThrow({ where: { userId: ids.get('owner') } });
    expect(profile.photos).toEqual(['https://example.com/old.jpg', 'tg:bot-file-id']);

    await getPhoto(ownerPhotoPath, 'other').expect(404);
    // The other user's photo is untouched by owner's delete.
    await getPhoto(otherPhotoPath, 'owner').expect(200);
    expect(await prisma.profilePhoto.count({ where: { userId: ids.get('other') } })).toBe(1);
  });

  it('cap: 7th uploaded photo deletes the oldest; total photos capped at 6', async () => {
    const capId = ids.get('cap')!;
    const seededPaths: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const storageKey = `cap-seeded-key-00000${i}`;
      await prisma.profilePhoto.create({
        data: {
          userId: capId,
          storageKey,
          contentType: 'image/jpeg',
          sizeBytes: 4,
          data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
          createdAt: new Date(Date.now() - (6 - i) * 60_000),
        },
      });
      seededPaths.push(`/profile/photos/${storageKey}`);
    }
    await prisma.profile.update({
      where: { userId: capId },
      data: { photos: seededPaths, photoUrl: seededPaths[0] },
    });

    const res = await http()
      .post('/profile/photo')
      .set(auth('cap'))
      .send({ imageBase64: b64(makeJpeg()) })
      .expect(200);
    expect(res.body.photos).toHaveLength(6);
    expect(res.body.photos[0]).toBe(res.body.photoUrl);
    expect(res.body.photos).not.toContain(seededPaths[0]);
    expect(await prisma.profilePhoto.count({ where: { userId: capId } })).toBe(6);
    expect(
      await prisma.profilePhoto.findUnique({ where: { storageKey: 'cap-seeded-key-000000' } }),
    ).toBeNull();
  });

  it('export has photo metadata without bytes; account deletion removes rows', async () => {
    const goneId = ids.get('gone')!;
    await prisma.profilePhoto.create({
      data: {
        userId: goneId,
        storageKey: 'gone-seeded-key-000001',
        contentType: 'image/png',
        sizeBytes: 4,
        data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      },
    });
    const exported = await http().get('/auth/me/export').set(auth('gone')).expect(200);
    expect(exported.body.profilePhotos).toEqual([
      expect.objectContaining({
        path: '/profile/photos/gone-seeded-key-000001',
        contentType: 'image/png',
        sizeBytes: 4,
      }),
    ]);
    expect(JSON.stringify(exported.body)).not.toContain('iVBORw==');

    await http().delete('/auth/me').set(auth('gone')).send({ confirmation: 'DELETE' }).expect(200);
    expect(await prisma.profilePhoto.count({ where: { userId: goneId } })).toBe(0);
  });
});
