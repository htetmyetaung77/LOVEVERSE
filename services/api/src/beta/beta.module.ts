import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AdminBetaController } from './admin-beta.controller';
import { BetaSettingsModule } from './beta-settings.module';

@Module({
  imports: [AuthModule, BetaSettingsModule],
  controllers: [AdminBetaController],
})
export class BetaModule {}
