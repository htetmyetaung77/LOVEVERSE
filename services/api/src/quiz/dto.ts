import { QuizCategory, QuizQuestionType } from '@prisma/client';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
} from 'class-validator';

/**
 * PUT /quiz/me/progress and POST /quiz/me/submit body.
 * `answers` is { questionId: [optionIds] }; deep validation (ids
 * exist + active, option ids belong to the question, SINGLE = max 1)
 * happens in QuizService against the live question set.
 */
export class QuizAnswersDto {
  @IsObject() answers!: Record<string, unknown>;
}

/** POST /admin/quiz/questions body. `options` is validated in QuizService. */
export class CreateQuizQuestionDto {
  @IsEnum(QuizCategory) category!: QuizCategory;
  @IsString() @Length(1, 500) textMy!: string;
  @IsString() @Length(1, 500) textEn!: string;
  @IsOptional() @IsEnum(QuizQuestionType) type?: QuizQuestionType;
  @IsArray() options!: unknown[];
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(100_000) sortOrder?: number;
}

/** PUT /admin/quiz/questions/:id body — every field optional (partial). */
export class UpdateQuizQuestionDto {
  @IsOptional() @IsEnum(QuizCategory) category?: QuizCategory;
  @IsOptional() @IsString() @Length(1, 500) textMy?: string;
  @IsOptional() @IsString() @Length(1, 500) textEn?: string;
  @IsOptional() @IsEnum(QuizQuestionType) type?: QuizQuestionType;
  @IsOptional() @IsArray() options?: unknown[];
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(100_000) sortOrder?: number;
}
