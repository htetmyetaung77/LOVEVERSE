import { IsBoolean, IsOptional, IsString, Length } from 'class-validator';

export class CreateAnnouncementDto {
  @IsString() @Length(1, 200) titleMy!: string;
  @IsString() @Length(1, 2000) bodyMy!: string;
  @IsString() @Length(1, 200) titleEn!: string;
  @IsString() @Length(1, 2000) bodyEn!: string;
  @IsOptional() @IsBoolean() published?: boolean;
}

/** Partial update: omit a field to leave it unchanged. */
export class UpdateAnnouncementDto {
  @IsOptional() @IsString() @Length(1, 200) titleMy?: string;
  @IsOptional() @IsString() @Length(1, 2000) bodyMy?: string;
  @IsOptional() @IsString() @Length(1, 200) titleEn?: string;
  @IsOptional() @IsString() @Length(1, 2000) bodyEn?: string;
  @IsOptional() @IsBoolean() published?: boolean;
}
