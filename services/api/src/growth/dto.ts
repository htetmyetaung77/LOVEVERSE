import { IsIn, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

export const FEEDBACK_CATEGORIES = ['general', 'bug', 'feature', 'other'] as const;
export type FeedbackCategoryInput = (typeof FEEDBACK_CATEGORIES)[number];

export class InviteClickDto {
  /** Referral code, with or without the `ref_` prefix. */
  @IsString() @Length(1, 64) code!: string;
}

export class CreateFeedbackDto {
  @IsOptional() @IsInt() @Min(1) @Max(5) rating?: number;
  @IsOptional() @IsIn(FEEDBACK_CATEGORIES) category?: FeedbackCategoryInput;
  @IsString() @Length(1, 1000) message!: string;
}
