import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import { timingSafeEqual } from 'crypto';
import type { Update } from 'grammy/types';
import { BotService } from './bot.service';

/**
 * Telegram webhook receiver. Requests must carry the secret token
 * configured via setWebhook(secret_token=...) in the
 * X-Telegram-Bot-Api-Secret-Token header. Without a configured
 * TELEGRAM_WEBHOOK_SECRET the endpoint refuses all updates.
 */
@ApiExcludeController()
@Controller('telegram')
export class BotController {
  private readonly logger = new Logger(BotController.name);

  constructor(
    private readonly bot: BotService,
    private readonly config: ConfigService,
  ) {}

  @HttpCode(200)
  @Post('webhook')
  async webhook(
    @Headers('x-telegram-bot-api-secret-token') secret: string | undefined,
    @Body() update: Update,
  ): Promise<{ ok: true }> {
    const expected = this.config.get<string>('TELEGRAM_WEBHOOK_SECRET');
    if (!expected || !this.bot.isConfigured) {
      throw new ServiceUnavailableException('Telegram webhook is not configured');
    }
    const a = Buffer.from(secret ?? '');
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid webhook secret');
    }
    if (!update || typeof update.update_id !== 'number') {
      throw new UnauthorizedException('Invalid update');
    }
    try {
      await this.bot.handleUpdate(update);
    } catch (err) {
      // Ack anyway so Telegram does not retry-storm; log message only.
      this.logger.error(`webhook handling failed: ${(err as Error).message}`);
    }
    return { ok: true };
  }
}
