import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../src/auth/guards';
import { isSwaggerEnabled } from '../src/common/swagger';
import {
  STORY_GENERIC_ERROR_MESSAGE,
  STORY_PHOTO_INVALID_MESSAGE,
  StoriesService,
} from '../src/stories/stories.service';

/**
 * QA-34 (2026-12-30): Swagger /docs off by default, RolesGuard
 * fail-closed without @Roles metadata, and story errors never leak
 * raw provider/internal messages to the client. Unit-level only —
 * no database, no network.
 */

function guardContext(user: { role: string } | undefined): ExecutionContext {
  return {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

function rolesGuard(required: string[] | undefined): RolesGuard {
  const reflector = {
    getAllAndOverride: () => required,
  } as unknown as Reflector;
  return new RolesGuard(reflector);
}

describe('QA-34 RolesGuard fail-closed', () => {
  it('denies when applied without @Roles metadata, even for ADMIN', () => {
    expect(() => rolesGuard(undefined).canActivate(guardContext({ role: 'ADMIN' }))).toThrow(
      ForbiddenException,
    );
    expect(() => rolesGuard([]).canActivate(guardContext({ role: 'SUPER_ADMIN' }))).toThrow(
      ForbiddenException,
    );
    expect(() => rolesGuard(undefined).canActivate(guardContext(undefined))).toThrow(
      ForbiddenException,
    );
  });

  it('still allows the required role and SUPER_ADMIN with metadata', () => {
    expect(rolesGuard(['ADMIN']).canActivate(guardContext({ role: 'ADMIN' }))).toBe(true);
    expect(rolesGuard(['ADMIN']).canActivate(guardContext({ role: 'SUPER_ADMIN' }))).toBe(true);
  });

  it('still denies a non-admin with metadata', () => {
    expect(() => rolesGuard(['ADMIN']).canActivate(guardContext({ role: 'USER' }))).toThrow(
      ForbiddenException,
    );
  });
});

describe('QA-34 Swagger gate', () => {
  it('is off by default and for non-true values', () => {
    expect(isSwaggerEnabled({})).toBe(false);
    expect(isSwaggerEnabled({ ENABLE_SWAGGER: '' })).toBe(false);
    expect(isSwaggerEnabled({ ENABLE_SWAGGER: 'false' })).toBe(false);
    expect(isSwaggerEnabled({ ENABLE_SWAGGER: '1' })).toBe(false);
    expect(isSwaggerEnabled({ ENABLE_SWAGGER: 'yes' })).toBe(false);
  });

  it('is on only for explicit ENABLE_SWAGGER=true', () => {
    expect(isSwaggerEnabled({ ENABLE_SWAGGER: 'true' })).toBe(true);
    expect(isSwaggerEnabled({ ENABLE_SWAGGER: ' TRUE ' })).toBe(true);
  });
});

describe('QA-34 story errors are friendly, never raw', () => {
  function serviceWith(prisma: Record<string, unknown>): StoriesService {
    return new StoriesService(prisma as never, {} as never);
  }

  it('invalid story photo -> friendly Burmese 400, no raw detail', async () => {
    const service = serviceWith({
      user: {
        findUnique: async () => ({ id: 'u1', deletedAt: null, isBanned: false }),
      },
    });
    const err = await service
      .createStory('u1', { type: 'PHOTO', imageBase64: '!!!not-valid!!!' } as never)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as Error).message).toBe(STORY_PHOTO_INVALID_MESSAGE);
    expect((err as Error).message).not.toContain('base64');
  });

  it('reaction DB failure -> friendly Burmese 500, provider detail hidden', async () => {
    const service = serviceWith({
      story: {
        findUnique: async () => ({
          id: 's1',
          userId: 'u1',
          deletedAt: null,
          expiresAt: new Date(Date.now() + 60_000),
          user: { id: 'u1', deletedAt: null, isBanned: false },
        }),
      },
      storyReaction: {
        findUnique: async () => null,
        create: async () => {
          throw new Error('provider detail: connection to db.internal:5432 refused');
        },
      },
    });
    const err = await service.reactStory('u1', 's1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InternalServerErrorException);
    expect((err as Error).message).toBe(STORY_GENERIC_ERROR_MESSAGE);
    expect((err as Error).message).not.toContain('db.internal');
  });
});
