import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { BetaSettingsModule } from '../beta/beta-settings.module';
import { AdminVoiceIntrosController, VoiceIntroController } from './voice-intro.controller';
import { VoiceIntroAuthGuard } from './voice-intro-auth.guard';
import { VoiceIntroService } from './voice-intro.service';

@Module({
  imports: [AuthModule, AuditModule, BetaSettingsModule],
  controllers: [VoiceIntroController, AdminVoiceIntrosController],
  providers: [VoiceIntroService, VoiceIntroAuthGuard],
  exports: [VoiceIntroService],
})
export class VoiceIntroModule {}
