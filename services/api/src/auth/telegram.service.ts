import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';

export interface TelegramProfile {
  id: number;
  firstName?: string;
  lastName?: string;
  username?: string;
}

/**
 * Server-side Telegram Mini App initData validation (official algorithm):
 * secret = HMAC_SHA256(key="WebAppData", message=bot token);
 * hash   = HMAC_SHA256(key=secret, message=data-check-string).
 * The bot token is read from env (BOT_TOKEN, existing bot) and is
 * never logged or returned. auth_date freshness blocks replay.
 */
@Injectable()
export class TelegramAuthService {
  constructor(private readonly config: ConfigService) {}

  verifyInitData(initData: string): TelegramProfile {
    const botToken = this.config.get<string>('BOT_TOKEN');
    if (!botToken) throw new ServiceUnavailableException('Telegram sign-in is not configured');
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) throw new UnauthorizedException('Invalid Telegram auth data');
    params.delete('hash');
    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
    const expected = createHmac('sha256', secret).update(dataCheckString).digest('hex');
    const a = Buffer.from(expected);
    const b = Buffer.from(hash);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid Telegram auth data');
    }
    const authDate = Number(params.get('auth_date'));
    const maxAge = this.config.get<number>('TELEGRAM_AUTH_MAX_AGE_SECONDS') ?? 86400;
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(authDate) || authDate > now + 60 || now - authDate > maxAge) {
      throw new UnauthorizedException('Telegram auth data expired');
    }
    let user: { id?: number; first_name?: string; last_name?: string; username?: string };
    try {
      user = JSON.parse(params.get('user') ?? '{}');
    } catch {
      throw new UnauthorizedException('Invalid Telegram user data');
    }
    if (!user.id) throw new UnauthorizedException('Invalid Telegram user data');
    return {
      id: user.id,
      firstName: user.first_name,
      lastName: user.last_name,
      username: user.username,
    };
  }
}
