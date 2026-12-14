import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BetaSettingsModule } from '../beta/beta-settings.module';
import { DatingModule } from '../dating/dating.module';
import { AdminDailyPicksController, DailyPicksController } from './daily-picks.controller';
import { DailyPicksService } from './daily-picks.service';

@Module({
  imports: [AuthModule, DatingModule, BetaSettingsModule],
  controllers: [DailyPicksController, AdminDailyPicksController],
  providers: [DailyPicksService],
  exports: [DailyPicksService],
})
export class DailyPicksModule {}
