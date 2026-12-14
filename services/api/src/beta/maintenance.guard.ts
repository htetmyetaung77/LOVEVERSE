import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { TokenService } from '../auth/token.service';
import { PrismaService } from '../prisma/prisma.service';
import { BetaSettingsService, isAdminRole } from './beta-settings.service';

/**
 * Paths that stay reachable during maintenance:
 *  - /health (keep-alive / platform checks)
 *  - /maintenance/status (clients fetch the notice texts)
 *  - /telegram/webhook (the bot itself replies with the notice and
 *    lets admins through; enforcement lives in the bot middleware)
 *  - /admin/* + /growth/admin/* (route guards still enforce admin)
 *  - admin-capable auth: login / telegram / google / refresh /
 *    logout / me (AuthService/TokenService reject non-admins with
 *    503 MAINTENANCE; registration & password flows stay blocked)
 */
const ALLOWLIST: { method?: string; pattern: RegExp }[] = [
  { method: 'GET', pattern: /^\/health\/?$/ },
  { method: 'GET', pattern: /^\/maintenance\/status\/?$/ },
  { method: 'POST', pattern: /^\/telegram\/webhook\/?$/ },
  { pattern: /^\/admin(\/|$)/ },
  { pattern: /^\/growth\/admin(\/|$)/ },
  { method: 'POST', pattern: /^\/auth\/(login|telegram|google|refresh|logout)\/?$/ },
  { method: 'GET', pattern: /^\/auth\/me\/?$/ },
  { method: 'GET', pattern: /^\/auth\/admin\/ping\/?$/ },
];

interface ReqLike {
  method?: string;
  url?: string;
  headers?: Record<string, string | undefined>;
}

/**
 * Backend maintenance enforcement (global guard). When maintenance
 * mode is ON, every non-allowlisted API route returns 503
 * { code: 'MAINTENANCE', messageMy, messageEn } unless the caller
 * presents a valid access token for an active ADMIN/SUPER_ADMIN
 * account. Runs before per-route guards, so it verifies the token
 * itself instead of relying on req.user.
 */
@Injectable()
export class MaintenanceGuard implements CanActivate {
  constructor(
    private readonly beta: BetaSettingsService,
    private readonly tokens: TokenService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const req = ctx.switchToHttp().getRequest<ReqLike>();
    const path = (req.url ?? '').split('?')[0];
    const method = (req.method ?? 'GET').toUpperCase();
    if (
      ALLOWLIST.some(
        (entry) => (!entry.method || entry.method === method) && entry.pattern.test(path),
      )
    ) {
      return true;
    }
    const status = await this.beta.maintenanceStatus();
    if (!status.maintenanceMode) return true;
    if (await this.isAdminCaller(req)) return true;
    throw this.beta.maintenanceException(status);
  }

  private async isAdminCaller(req: ReqLike): Promise<boolean> {
    const header = req.headers?.authorization;
    if (!header?.startsWith('Bearer ')) return false;
    try {
      const payload = await this.tokens.verifyAccess(header.slice(7));
      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub },
        select: { role: true, deletedAt: true, isBanned: true },
      });
      return Boolean(user && !user.deletedAt && !user.isBanned && isAdminRole(user.role));
    } catch {
      return false;
    }
  }
}
