import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthenticatedUser, CurrentUser, JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { CreateQuizQuestionDto, QuizAnswersDto, UpdateQuizQuestionDto } from './dto';
import { QuizService } from './quiz.service';

/**
 * Compatibility Quiz (auth required; global maintenance guard
 * applies — /quiz is not allowlisted, /admin/* is).
 */
@ApiTags('quiz')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('quiz')
export class QuizController {
  constructor(private readonly quiz: QuizService) {}

  /** Active questions, sorted. */
  @Get('questions')
  questions() {
    return this.quiz.getQuestions();
  }

  /** Own answers + progress (never anyone else's). */
  @Get('me')
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.quiz.getMine(user.id);
  }

  /** Save partial progress; clears completedAt (retake in progress). */
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Put('me/progress')
  progress(@CurrentUser() user: AuthenticatedUser, @Body() dto: QuizAnswersDto) {
    return this.quiz.saveProgress(user.id, dto.answers);
  }

  /** Submit a complete answer set; sets completedAt. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(200)
  @Post('me/submit')
  submit(@CurrentUser() user: AuthenticatedUser, @Body() dto: QuizAnswersDto) {
    return this.quiz.submit(user.id, dto.answers);
  }

  @Delete('me')
  removeMine(@CurrentUser() user: AuthenticatedUser) {
    return this.quiz.deleteMine(user.id);
  }

  /** Aggregate compatibility summary only — never raw answers. */
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('compatibility/:userId')
  compatibility(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.quiz.compatibility(user.id, userId);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'SUPER_ADMIN')
@Controller('admin/quiz')
export class AdminQuizController {
  constructor(private readonly quiz: QuizService) {}

  @Get('questions')
  questions() {
    return this.quiz.adminListQuestions();
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('questions')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateQuizQuestionDto) {
    return this.quiz.adminCreateQuestion(user.id, dto);
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Put('questions/:id')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateQuizQuestionDto,
  ) {
    return this.quiz.adminUpdateQuestion(user.id, id, dto);
  }

  /** Soft-disable (active=false); answers referencing it keep resolving. */
  @Delete('questions/:id')
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.quiz.adminDeleteQuestion(user.id, id);
  }

  @Get('stats')
  stats() {
    return this.quiz.adminStats();
  }
}
