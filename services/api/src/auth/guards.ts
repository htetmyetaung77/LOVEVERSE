import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { TokenService } from './token.service';

export interface AuthenticatedUser {
  id: string;
  email: string | null;
  role: string;
  onboardingCompleted: boolean;
  /** Only set by Stories/VoiceIntro auth guards (banned users reach the create route for a 403). */
  isBanned?: boolean;
}
export const ROLES_KEY = 'roles';
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedUser =>
    ctx.switchToHttp().getRequest().user,
);

/** Verifies Bearer access token and loads the live user (ban/delete aware). */
@Injectable()
export class JwtAuthGuard implements CanActivate {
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
    if (!user || user.deletedAt || user.isBanned) {
      throw new UnauthorizedException('Account is not active');
    }
    req.user = {
      id: user.id,
      email: user.email,
      role: user.role,
      onboardingCompleted: Boolean(user.onboardingCompletedAt),
    } satisfies AuthenticatedUser;
    return true;
  }
}

/** RBAC: requires @Roles(...) metadata; SUPER_ADMIN passes any role check. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  canActivate(ctx: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    // QA-34 fail-closed: RolesGuard is only ever applied per-controller/
    // per-handler on admin routes, always together with @Roles(...).
    // Applied without roles metadata it is a misconfiguration, so deny
    // by default instead of silently allowing any authenticated user.
    if (!required?.length) throw new ForbiddenException('Insufficient role');
    const user: AuthenticatedUser | undefined = ctx.switchToHttp().getRequest().user;
    if (!user) throw new UnauthorizedException('Authentication required');
    if (user.role === 'SUPER_ADMIN' || required.includes(user.role)) return true;
    throw new ForbiddenException('Insufficient role');
  }
}
