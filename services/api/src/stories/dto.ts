import { StoryType } from '@prisma/client';
import { IsEnum, IsOptional, IsString, Length, MaxLength } from 'class-validator';

/**
 * POST /stories body. PHOTO: { type:'PHOTO', imageBase64, caption? }.
 * TEXT: { type:'TEXT', text, bgColor }. Cross-field requirements
 * (image present for PHOTO, text/bgColor allowlist for TEXT) are
 * enforced in StoriesService.
 */
export class CreateStoryDto {
  @IsEnum(StoryType) type!: StoryType;
  // Base64 image (JPEG/PNG/WebP, max 5 MB decoded; see profile-photo.ts).
  @IsOptional() @IsString() @Length(1, 8_000_000) imageBase64?: string;
  @IsOptional() @IsString() @MaxLength(280) caption?: string;
  @IsOptional() @IsString() @MaxLength(280) text?: string;
  @IsOptional() @IsString() @MaxLength(32) bgColor?: string;
}

export class ReportStoryDto {
  @IsString() @Length(1, 100) reason!: string;
  @IsOptional() @IsString() @MaxLength(2000) details?: string;
}
