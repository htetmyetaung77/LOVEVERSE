import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser, JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { API_VERSION } from '../common/version';
import { PrismaService } from '../prisma/prisma.service';
import { BetaSettingsService } from './beta-settings.service';
import { UpdateBetaSettingsDto } from './dto';

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'SUPER_ADMIN')
@Controller('admin')
export class AdminBetaController {
  constructor(
    private readonly beta: BetaSettingsService,
    private readonly prisma: PrismaService,
  ) {}

  /** Current beta access settings + live user count / spots remaining. */
  @Get('beta-settings')
  getBetaSettings() {
    return this.beta.view();
  }

  /** Partial update, e.g. { "maxUsers": 500, "inviteOnly": true }. */
  @HttpCode(200)
  @Put('beta-settings')
  updateBetaSettings(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateBetaSettingsDto) {
    return this.beta.update(user.id, dto);
  }

  /**
   * Admin health: DB ping (with latency), uptime, version and a beta
   * settings summary. 503 with the same body shape when the DB is down.
   * Never includes secrets, connection strings or user data.
   */
  @Get('health')
  async health() {
    const started = Date.now();
    let database: 'up' | 'down' = 'up';
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      database = 'down';
    }
    const body = {
      status: database === 'up' ? 'ok' : 'degraded',
      service: 'loveverse-api',
      version: API_VERSION,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      database,
      databaseLatencyMs: database === 'up' ? Date.now() - started : null,
      beta: database === 'up' ? await this.beta.view().catch(() => null) : null,
    };
    if (database === 'down') {
      throw new HttpException(body, HttpStatus.SERVICE_UNAVAILABLE);
    }
    return body;
  }
}
