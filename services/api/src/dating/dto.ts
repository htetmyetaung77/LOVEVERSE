import { Gender, SwipeAction } from '@prisma/client';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class UpdateProfileDto {
  @IsOptional() @IsString() @Length(1, 80) displayName?: string;
  @IsOptional() @IsString() @MaxLength(500) bio?: string;
  @IsOptional() @IsEnum(Gender) gender?: Gender;
  @IsOptional() @IsEnum(Gender) lookingFor?: Gender;
  @IsOptional() @IsInt() @Min(18) @Max(99) minAge?: number;
  @IsOptional() @IsInt() @Min(18) @Max(120) maxAge?: number;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  interests?: string[];
  @IsOptional() @IsString() @MaxLength(100) city?: string;
  @IsOptional()
  @IsString()
  @Length(2, 2)
  @Matches(/^[A-Za-z]{2}$/)
  countryCode?: string;
  @IsOptional() @IsString() @MaxLength(2048) photoUrl?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @IsString({ each: true })
  @MaxLength(2048, { each: true })
  photos?: string[];
}

export class CreateSwipeDto {
  @IsUUID() targetId!: string;
  @IsEnum(SwipeAction) action!: SwipeAction;
}

export class CreateMessageDto {
  @IsString() @Length(1, 2000) body!: string;
}

export class UserIdDto {
  @IsUUID() userId!: string;
}

export class CreateReportDto {
  @IsUUID() userId!: string;
  @IsString() @Length(1, 100) reason!: string;
  @IsOptional() @IsString() @MaxLength(2000) details?: string;
}
