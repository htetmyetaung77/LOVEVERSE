import { Body, Controller, Delete, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import {
  EmailDto,
  GoogleAuthDto,
  LoginDto,
  RefreshDto,
  DeleteAccountDto,
  RegisterDto,
  ResetPasswordDto,
  TelegramAuthDto,
  TokenDto,
} from './dto';
import { AuthenticatedUser, CurrentUser, JwtAuthGuard, Roles, RolesGuard } from './guards';
import { TokenService } from './token.service';

interface ReqLike {
  headers: Record<string, string | undefined>;
  ip?: string;
}
const meta = (req: ReqLike) => ({ userAgent: req.headers['user-agent'], ip: req.ip });

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
  ) {}

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('register')
  register(@Body() dto: RegisterDto, @Req() req: ReqLike) {
    return this.auth.register(
      dto.email,
      dto.password,
      dto.dateOfBirth,
      dto.displayName,
      meta(req),
      dto.referralCode,
    );
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('login')
  login(@Body() dto: LoginDto, @Req() req: ReqLike) {
    return this.auth.login(dto.email, dto.password, meta(req));
  }

  @HttpCode(200)
  @Post('verify-email')
  verifyEmail(@Body() dto: TokenDto) {
    return this.auth.verifyEmail(dto.token);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(200)
  @Post('resend-verification')
  resendVerification(@Body() dto: EmailDto) {
    return this.auth.resendVerification(dto.email);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(200)
  @Post('forgot-password')
  forgotPassword(@Body() dto: EmailDto) {
    return this.auth.forgotPassword(dto.email);
  }

  @HttpCode(200)
  @Post('reset-password')
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto.token, dto.newPassword);
  }

  @HttpCode(200)
  @Post('refresh')
  refresh(@Body() dto: RefreshDto, @Req() req: ReqLike) {
    return this.tokens.rotate(dto.refreshToken, meta(req));
  }

  @HttpCode(200)
  @Post('logout')
  async logout(@Body() dto: RefreshDto) {
    await this.tokens.revoke(dto.refreshToken);
    return { message: 'Signed out.' };
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  @Post('logout-all')
  async logoutAll(@CurrentUser() user: AuthenticatedUser) {
    await this.tokens.revokeAll(user.id);
    return { message: 'All sessions revoked.' };
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('google')
  google(@Body() dto: GoogleAuthDto, @Req() req: ReqLike) {
    return this.auth.googleLogin(
      dto.idToken,
      dto.dateOfBirth,
      dto.displayName,
      meta(req),
      dto.referralCode,
    );
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('telegram')
  telegram(@Body() dto: TelegramAuthDto, @Req() req: ReqLike) {
    return this.auth.telegramLogin(dto.initData, dto.dateOfBirth, meta(req), dto.referralCode);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('me')
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.me(user.id);
  }

  /** Own-data JSON export (see AuthService.exportData). */
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('me/export')
  exportMe(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.exportData(user.id);
  }

  /**
   * Delete own account. Body: { password } for password accounts,
   * { confirmation: "DELETE" } for passwordless accounts.
   * POST alias for clients/proxies that cannot send a DELETE body.
   */
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  @Delete('me')
  deleteMe(@CurrentUser() user: AuthenticatedUser, @Body() dto: DeleteAccountDto) {
    return this.auth.deleteAccount(user.id, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  @Post('me/delete')
  deleteMeAlias(@CurrentUser() user: AuthenticatedUser, @Body() dto: DeleteAccountDto) {
    return this.auth.deleteAccount(user.id, dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('admin/ping')
  adminPing(@CurrentUser() user: AuthenticatedUser) {
    return { ok: true, role: user.role };
  }
}
