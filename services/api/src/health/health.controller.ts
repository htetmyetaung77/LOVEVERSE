import { Controller, Get, Optional } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { BotService } from '../bot/bot.service';
import { API_VERSION } from '../common/version';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(@Optional() private readonly bot?: BotService) {}

  @Get()
  @ApiOkResponse({ description: 'API health status' })
  async getHealth() {
    return {
      status: 'ok',
      service: 'loveverse-api',
      version: API_VERSION,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      // Bot/webhook diagnostics so a silently broken /start is visible
      // from /health (configured, last setup results, webhook pending /
      // last error). Never includes secrets.
      bot: this.bot
        ? await this.bot.botHealth().catch(() => ({ configured: false }))
        : { configured: false },
    };
  }
}
