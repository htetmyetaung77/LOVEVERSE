import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class UpdateBetaSettingsDto {
  /** 0 = unlimited. Partial update: omit a field to leave it unchanged. */
  @IsOptional() @IsInt() @Min(0) @Max(10_000_000) maxUsers?: number;
  @IsOptional() @IsBoolean() inviteOnly?: boolean;
  /** false = pause all new registrations (existing users unaffected). */
  @IsOptional() @IsBoolean() registrationOpen?: boolean;
  /** Daily Picks per user per day. */
  @IsOptional() @IsInt() @Min(1) @Max(20) dailyPicksLimit?: number;
  /** Max decoded voice-intro upload size in bytes (default 2 MiB). */
  @IsOptional() @IsInt() @Min(1) @Max(6_000_000) voiceIntroMaxBytes?: number;
  /** Temporary maintenance notice ON/OFF (default OFF; admins bypass). */
  @IsOptional() @IsBoolean() maintenanceMode?: boolean;
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  @Matches(/\S/)
  maintenanceMessageMy?: string;
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  @Matches(/\S/)
  maintenanceMessageEn?: string;
}
