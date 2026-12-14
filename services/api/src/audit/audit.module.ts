import { Module } from '@nestjs/common';
import { AuditService } from './audit.service';
import { RateLimitCounterService } from './rate-limit-counter.service';

/**
 * Service-only module (like BetaSettingsModule) so Auth-adjacent
 * modules (Dating, Growth, Beta, Ops, the global error filter) can
 * share one audit writer and one 429 counter without circular imports.
 * Nest instantiates this module once, so the counter is a singleton.
 */
@Module({
  providers: [AuditService, RateLimitCounterService],
  exports: [AuditService, RateLimitCounterService],
})
export class AuditModule {}
