import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthenticatedUser, CurrentUser, JwtAuthGuard } from '../auth/guards';

/** Minimal Express response surface used by the photo route. */
interface PhotoResponse {
  setHeader(name: string, value: string): void;
  status(code: number): PhotoResponse;
  send(body: Uint8Array): void;
  end(): void;
}
import { DatingService } from './dating.service';
import {
  CreateMessageDto,
  CreateReportDto,
  CreateSwipeDto,
  UpdateProfileDto,
  UploadProfilePhotoDto,
  UserIdDto,
} from './dto';

@ApiTags('dating')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller()
export class DatingController {
  constructor(private readonly dating: DatingService) {}

  @Get('profile/me')
  getMyProfile(@CurrentUser() user: AuthenticatedUser) {
    return this.dating.getMyProfile(user.id);
  }

  @Patch('profile/me')
  updateMyProfile(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateProfileDto) {
    return this.dating.updateMyProfile(user.id, dto);
  }

  /** Upload a profile photo (base64 JPEG/PNG/WebP, max 5 MB). */
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('profile/photo')
  uploadProfilePhoto(@CurrentUser() user: AuthenticatedUser, @Body() dto: UploadProfilePhotoDto) {
    return this.dating.uploadProfilePhoto(user.id, dto.imageBase64);
  }

  /** Remove the caller's uploaded profile photo(s). */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Delete('profile/photo')
  deleteProfilePhoto(@CurrentUser() user: AuthenticatedUser) {
    return this.dating.deleteProfilePhoto(user.id);
  }

  /**
   * Serve an uploaded profile photo to any logged-in user. Keys are
   * unguessable and content never changes under a key, so private
   * caching + ETag revalidation are safe.
   */
  @Get('profile/photos/:key')
  async getProfilePhoto(
    @Param('key') key: string,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res() res: PhotoResponse,
  ) {
    const photo = await this.dating.getProfilePhoto(key);
    const etag = `"${photo.storageKey}"`;
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('ETag', etag);
    if (ifNoneMatch === etag) {
      res.status(304).end();
      return;
    }
    const extension =
      photo.contentType === 'image/png'
        ? 'png'
        : photo.contentType === 'image/webp'
          ? 'webp'
          : 'jpg';
    res.setHeader('Content-Type', photo.contentType);
    res.setHeader('Content-Length', String(photo.data.length));
    res.setHeader('Content-Disposition', `inline; filename="profile-photo.${extension}"`);
    res.status(200).send(photo.data);
  }

  @Get('discover')
  discover(@CurrentUser() user: AuthenticatedUser, @Query('limit') limit?: string) {
    return this.dating.discover(user.id, limit);
  }

  @HttpCode(200)
  @Post('swipes')
  swipe(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateSwipeDto) {
    return this.dating.swipe(user.id, dto);
  }

  @Get('matches')
  matches(@CurrentUser() user: AuthenticatedUser) {
    return this.dating.listMatches(user.id);
  }

  @Get('conversations')
  conversations(@CurrentUser() user: AuthenticatedUser) {
    return this.dating.listConversations(user.id);
  }

  @Get('conversations/:id/messages')
  messages(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('after') after?: string,
  ) {
    return this.dating.listMessages(user.id, id, after);
  }

  @Post('conversations/:id/messages')
  sendMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateMessageDto,
  ) {
    return this.dating.sendMessage(user.id, id, dto.body);
  }

  @HttpCode(200)
  @Post('blocks')
  block(@CurrentUser() user: AuthenticatedUser, @Body() dto: UserIdDto) {
    return this.dating.block(user.id, dto.userId);
  }

  @Delete('blocks/:userId')
  unblock(@CurrentUser() user: AuthenticatedUser, @Param('userId', ParseUUIDPipe) userId: string) {
    return this.dating.unblock(user.id, userId);
  }

  @Post('reports')
  report(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateReportDto) {
    return this.dating.report(user.id, dto);
  }
}
