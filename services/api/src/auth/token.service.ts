import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'crypto';
import { BetaSettingsService } from '../beta/beta-settings.service';
import { PrismaService } from '../prisma/prisma.service';

export interface AccessPayload {
  sub: string;
  role: string;
  type: 'access';
}
export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
}

export const hashToken = (raw: string): string => createHash('sha256').update(raw).digest('hex');

/** JWT access tokens + rotating, hashed, revocable refresh sessions. */
@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly beta: BetaSettingsService,
  ) {}

  private secret(): string {
    const s = this.config.get<string>('JWT_SECRET');
    if (!s) throw new Error('JWT_SECRET is not configured');
    return s;
  }
  private accessTtl(): number {
    return this.config.get<number>('JWT_ACCESS_TTL_SECONDS') ?? 900;
  }
  private refreshTtlMs(): number {
    return (this.config.get<number>('JWT_REFRESH_TTL_DAYS') ?? 30) * 24 * 3600 * 1000;
  }

  async issue(
    user: { id: string; role: string },
    meta?: { userAgent?: string; ip?: string },
  ): Promise<IssuedTokens> {
    const refreshToken = randomBytes(48).toString('base64url');
    await this.prisma.session.create({
      data: {
        userId: user.id,
        refreshTokenHash: hashToken(refreshToken),
        userAgent: meta?.userAgent?.slice(0, 512),
        ipAddress: meta?.ip,
        expiresAt: new Date(Date.now() + this.refreshTtlMs()),
      },
    });
    const accessToken = await this.jwt.signAsync(
      { sub: user.id, role: user.role, type: 'access' } satisfies AccessPayload,
      { secret: this.secret(), expiresIn: this.accessTtl() },
    );
    return { accessToken, refreshToken, tokenType: 'Bearer', expiresIn: this.accessTtl() };
  }

  async verifyAccess(token: string): Promise<AccessPayload> {
    try {
      const payload = await this.jwt.verifyAsync<AccessPayload>(token, { secret: this.secret() });
      if (payload.type !== 'access' || !payload.sub) throw new Error('bad payload');
      return payload;
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }
  }

  /** Rotate: old refresh token is revoked, a fresh pair is issued.
   *  Reuse of an already-revoked token revokes every session (theft signal). */
  async rotate(
    refreshToken: string,
    meta?: { userAgent?: string; ip?: string },
  ): Promise<IssuedTokens> {
    const session = await this.prisma.session.findUnique({
      where: { refreshTokenHash: hashToken(refreshToken) },
      include: { user: true },
    });
    if (!session) throw new UnauthorizedException('Invalid refresh token');
    if (session.revokedAt) {
      await this.revokeAll(session.userId);
      throw new UnauthorizedException('Refresh token reuse detected; all sessions revoked');
    }
    if (session.expiresAt < new Date()) throw new UnauthorizedException('Refresh token expired');
    if (session.user.deletedAt || session.user.isBanned) {
      throw new UnauthorizedException('Account is not active');
    }
    // Maintenance: non-admin sessions cannot refresh (503); the
    // refresh token is left unrevoked so it works again afterwards.
    await this.beta.assertNotMaintenance(session.user.role);
    await this.prisma.session.update({
      where: { id: session.id },
      data: { revokedAt: new Date() },
    });
    return this.issue(session.user, meta);
  }

  async revoke(refreshToken: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { refreshTokenHash: hashToken(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async revokeAll(userId: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
