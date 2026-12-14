import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthenticatedUser } from '../auth/guards';
import { TokenService } from '../auth/token.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * JwtAuthGuard variant for /stories: identical, except a banned user
 * is let through for POST /stories only, so StoriesService can reject
 * posting with 403 (the stories contract) instead of the guard's
 * generic 401. Every other stories route still 401s banned accounts.
 */
@Injectable()
export class StoriesAuthGuard implements CanActivate {
  constructor(
    private readonly tokens: TokenService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers?.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException('Missing access token');
    const payload = await this.tokens.verifyAccess(header.slice(7));
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.deletedAt) throw new UnauthorizedException('Account is not active');
    const path = (req.url ?? '').split('?')[0];
    const isCreate = (req.method ?? '').toUpperCase() === 'POST' && path === '/stories';
    if (user.isBanned && !isCreate) throw new UnauthorizedException('Account is not active');
    req.user = {
      id: user.id,
      email: user.email,
      role: user.role,
      onboardingCompleted: Boolean(user.onboardingCompletedAt),
      isBanned: user.isBanned,
    } satisfies AuthenticatedUser;
    return true;
  }
}
