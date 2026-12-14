import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { BetaSettingsService } from './beta-settings.service';

/** Service-only module so Auth/Growth can enforce/read settings
 *  without a circular import through the admin controller. */
@Module({
  imports: [AuditModule],
  providers: [BetaSettingsService],
  exports: [BetaSettingsService],
})
export class BetaSettingsModule {}
