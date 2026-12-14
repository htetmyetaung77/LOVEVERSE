import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';

export class UpdateBetaSettingsDto {
  /** 0 = unlimited. Partial update: omit a field to leave it unchanged. */
  @IsOptional() @IsInt() @Min(0) @Max(10_000_000) maxUsers?: number;
  @IsOptional() @IsBoolean() inviteOnly?: boolean;
  /** false = pause all new registrations (existing users unaffected). */
  @IsOptional() @IsBoolean() registrationOpen?: boolean;
}
