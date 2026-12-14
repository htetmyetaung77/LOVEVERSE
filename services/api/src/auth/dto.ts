import { IsEmail, IsISO8601, IsOptional, IsString, Length, MaxLength } from 'class-validator';

export class RegisterDto {
  @IsEmail() email!: string;
  @IsString() @Length(8, 128) password!: string;
  @IsISO8601() dateOfBirth!: string;
  @IsOptional() @IsString() @MaxLength(80) displayName?: string;
  @IsOptional() @IsString() @MaxLength(64) referralCode?: string;
}
export class LoginDto {
  @IsEmail() email!: string;
  @IsString() @Length(1, 128) password!: string;
}
export class TokenDto {
  @IsString() @Length(10, 512) token!: string;
}
export class EmailDto {
  @IsEmail() email!: string;
}
export class ResetPasswordDto {
  @IsString() @Length(10, 512) token!: string;
  @IsString() @Length(8, 128) newPassword!: string;
}
export class RefreshDto {
  @IsString() @Length(10, 512) refreshToken!: string;
}
export class GoogleAuthDto {
  @IsString() @Length(10, 4096) idToken!: string;
  @IsOptional() @IsISO8601() dateOfBirth?: string;
  @IsOptional() @IsString() @MaxLength(80) displayName?: string;
  @IsOptional() @IsString() @MaxLength(64) referralCode?: string;
}
export class DeleteAccountDto {
  /** Required for accounts with a password. */
  @IsOptional() @IsString() @Length(1, 128) password?: string;
  /** Required (exactly "DELETE") for passwordless accounts. */
  @IsOptional() @IsString() @MaxLength(16) confirmation?: string;
}
export class TelegramAuthDto {
  @IsString() @Length(10, 8192) initData!: string;
  @IsOptional() @IsISO8601() dateOfBirth?: string;
  @IsOptional() @IsString() @MaxLength(64) referralCode?: string;
}
