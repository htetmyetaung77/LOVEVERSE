import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { AdminQuizController, QuizController } from './quiz.controller';
import { QuizService } from './quiz.service';

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [QuizController, AdminQuizController],
  providers: [QuizService],
  exports: [QuizService],
})
export class QuizModule {}
