import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { BetaSettingsModule } from '../beta/beta-settings.module';
import { GrowthAdminController, GrowthController } from './growth.controller';
import { GrowthService } from './growth.service';

@Module({
  imports: [AuthModule, BetaSettingsModule, AuditModule],
  controllers: [GrowthController, GrowthAdminController],
  providers: [GrowthService],
  exports: [GrowthService],
})
export class GrowthModule {}
