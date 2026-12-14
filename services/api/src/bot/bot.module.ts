import { Module } from '@nestjs/common';
import { BetaSettingsModule } from '../beta/beta-settings.module';
import { DatingModule } from '../dating/dating.module';
import { GrowthModule } from '../growth/growth.module';
import { BotController } from './bot.controller';
import { BotFlowService } from './bot-flow.service';
import { BotService } from './bot.service';

@Module({
  imports: [DatingModule, GrowthModule, BetaSettingsModule],
  controllers: [BotController],
  providers: [BotService, BotFlowService],
  exports: [BotService],
})
export class BotModule {}
