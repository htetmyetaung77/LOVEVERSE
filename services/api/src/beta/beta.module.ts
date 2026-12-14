import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AdminBetaController } from './admin-beta.controller';
import { BetaSettingsModule } from './beta-settings.module';
import { MaintenanceController } from './maintenance.controller';

@Module({
  imports: [AuthModule, BetaSettingsModule],
  controllers: [AdminBetaController, MaintenanceController],
  exports: [BetaSettingsModule],
})
export class BetaModule {}
