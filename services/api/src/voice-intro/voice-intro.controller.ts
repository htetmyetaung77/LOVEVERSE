import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthenticatedUser, CurrentUser, JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { ReportVoiceIntroDto, UploadVoiceIntroDto } from './dto';
import { VoiceIntroAuthGuard } from './voice-intro-auth.guard';
import { VoiceIntroService } from './voice-intro.service';
import { voiceIntroExtension } from './voice-intro-audio';

/** Minimal Express response surface used by the audio route. */
interface AudioResponse {
  setHeader(name: string, value: string): void;
  status(code: number): AudioResponse;
  send(body: Uint8Array): void;
  end(): void;
}

interface AudioRow {
  storageKey: string;
  contentType: string;
  data: Uint8Array;
}

/**
 * Serve intro bytes. Private caching with revalidation only (like
 * story media): block/ban/replace changes must take effect, so no
 * long-lived cache even though bytes never change under a key.
 */
function sendAudio(res: AudioResponse, intro: AudioRow, ifNoneMatch: string | undefined): void {
  const etag = `"${intro.storageKey}"`;
  res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('ETag', etag);
  if (ifNoneMatch === etag) {
    res.status(304).end();
    return;
  }
  res.setHeader('Content-Type', intro.contentType);
  res.setHeader('Content-Length', String(intro.data.length));
  res.setHeader(
    'Content-Disposition',
    `inline; filename="voice-intro.${voiceIntroExtension(intro.contentType)}"`,
  );
  res.status(200).send(intro.data);
}

@ApiTags('profile')
@ApiBearerAuth()
@UseGuards(VoiceIntroAuthGuard)
@Controller('profile/voice-intro')
export class VoiceIntroController {
  constructor(private readonly voiceIntros: VoiceIntroService) {}

  /** Upload/replace own voice intro (M4A/MP3/AAC/OGG, 1-30s). */
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post()
  upload(@CurrentUser() user: AuthenticatedUser, @Body() dto: UploadVoiceIntroDto) {
    return this.voiceIntros.uploadVoiceIntro(user.id, dto);
  }

  /** Own voice-intro metadata: { hasVoiceIntro, voiceIntro|null }. */
  @Get('me')
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.voiceIntros.getMyVoiceIntro(user.id);
  }

  /** Remove own voice intro (idempotent). */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Delete()
  remove(@CurrentUser() user: AuthenticatedUser) {
    return this.voiceIntros.deleteMyVoiceIntro(user.id);
  }

  /** Auth-only playback; blocked/banned/deleted/missing -> 404. */
  @Get(':userId/audio')
  async audio(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res() res: AudioResponse,
  ) {
    const intro = await this.voiceIntros.getVoiceIntroAudio(user.id, userId);
    sendAudio(res, intro, ifNoneMatch);
  }

  /** Report another user's voice intro (allowed even if blocked). */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':userId/report')
  report(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: ReportVoiceIntroDto,
  ) {
    return this.voiceIntros.reportVoiceIntro(user.id, userId, dto);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'SUPER_ADMIN')
@Controller('admin/voice-intros')
export class AdminVoiceIntrosController {
  constructor(private readonly voiceIntros: VoiceIntroService) {}

  @Get('stats')
  stats() {
    return this.voiceIntros.adminStats();
  }

  /** Voice-intro reports, newest first; ?status=OPEN|REVIEWED|... */
  @Get('reports')
  reports(@Query('status') status?: string) {
    return this.voiceIntros.adminReports(status);
  }

  /** Moderation playback (bypasses block/ban visibility). */
  @Get(':userId/audio')
  async audio(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res() res: AudioResponse,
  ) {
    const intro = await this.voiceIntros.adminGetVoiceIntroAudio(userId);
    sendAudio(res, intro, ifNoneMatch);
  }

  /** Remove a user's voice intro (audited). */
  @Delete(':userId')
  remove(@CurrentUser() user: AuthenticatedUser, @Param('userId', ParseUUIDPipe) userId: string) {
    return this.voiceIntros.adminDeleteVoiceIntro(user.id, userId);
  }
}
