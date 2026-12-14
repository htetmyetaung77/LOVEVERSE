import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { BetaSettingsModule } from '../beta/beta-settings.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { GoogleAuthService } from './google.service';
import { JwtAuthGuard, RolesGuard } from './guards';
import { MailerService } from './mailer.service';
import { TelegramAuthService } from './telegram.service';
import { TokenService } from './token.service';

@Module({
  imports: [JwtModule.register({}), BetaSettingsModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    TokenService,
    MailerService,
    GoogleAuthService,
    TelegramAuthService,
    JwtAuthGuard,
    RolesGuard,
  ],
  exports: [AuthService, TokenService, JwtAuthGuard, RolesGuard],
})
export class AuthModule {}
