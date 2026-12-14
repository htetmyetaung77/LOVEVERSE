import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { BetaModule } from './beta/beta.module';
import { MaintenanceGuard } from './beta/maintenance.guard';
import { BotModule } from './bot/bot.module';
import { StructuredErrorFilter } from './common/structured-error.filter';
import { DailyPicksModule } from './daily-picks/daily-picks.module';
import { DatingModule } from './dating/dating.module';
import { GrowthModule } from './growth/growth.module';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './common/env.validation';
import { HealthController } from './health/health.controller';
import { OpsModule } from './ops/ops.module';
import { PrismaModule } from './prisma/prisma.module';
import { QuizModule } from './quiz/quiz.module';
import { StoriesModule } from './stories/stories.module';
import { VoiceIntroModule } from './voice-intro/voice-intro.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../../.env'],
      validate: validateEnv,
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    PrismaModule,
    AuditModule,
    AuthModule,
    BotModule,
    DatingModule,
    DailyPicksModule,
    GrowthModule,
    BetaModule,
    OpsModule,
    StoriesModule,
    QuizModule,
    VoiceIntroModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: MaintenanceGuard },
    { provide: APP_FILTER, useClass: StructuredErrorFilter },
  ],
  controllers: [HealthController],
})
export class AppModule {}
