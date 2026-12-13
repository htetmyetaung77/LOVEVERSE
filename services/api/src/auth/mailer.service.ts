import { Injectable, Logger } from '@nestjs/common';

/**
 * Outbound auth email abstraction. SMTP provider is not configured yet
 * (blocker for production email delivery); the default implementation
 * only records that a message was queued. It NEVER logs the token.
 * Tests override this provider to capture tokens.
 */
@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  async sendVerificationEmail(email: string, _token: string): Promise<void> {
    this.logger.warn(`Verification email queued for ${mask(email)} (SMTP not configured)`);
  }
  async sendPasswordResetEmail(email: string, _token: string): Promise<void> {
    this.logger.warn(`Password reset email queued for ${mask(email)} (SMTP not configured)`);
  }
}
function mask(email: string): string {
  const [local, domain] = email.split('@');
  return `${(local ?? '').slice(0, 2)}***@${domain ?? ''}`;
}
