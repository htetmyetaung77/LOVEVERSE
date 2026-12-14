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
import { CreateStoryDto, ReportStoryDto } from './dto';
import { StoriesAuthGuard } from './stories-auth.guard';
import { StoriesService } from './stories.service';

/** Minimal Express response surface used by the media route. */
interface MediaResponse {
  setHeader(name: string, value: string): void;
  status(code: number): MediaResponse;
  send(body: Uint8Array): void;
  end(): void;
}

@ApiTags('stories')
@ApiBearerAuth()
@UseGuards(StoriesAuthGuard)
@Controller('stories')
export class StoriesController {
  constructor(private readonly stories: StoriesService) {}

  /** Create a PHOTO (imageBase64, caption?) or TEXT (text, bgColor) story. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateStoryDto) {
    return this.stories.createStory(user.id, dto);
  }

  /** Grouped feed (own group first); ?limit=<groups>&cursor=<nextCursor>. */
  @Get('feed')
  feed(
    @CurrentUser() user: AuthenticatedUser,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.stories.feed(user.id, limit, cursor);
  }

  /**
   * Serve story photo bytes to a logged-in user who may see the story.
   * Private caching with revalidation only: expiry/block/ban changes
   * must take effect, so no long-lived cache.
   */
  @Get('media/:key')
  async media(
    @CurrentUser() user: AuthenticatedUser,
    @Param('key') key: string,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res() res: MediaResponse,
  ) {
    const story = await this.stories.getStoryMedia(user.id, key);
    const etag = `"${story.photoKey}"`;
    res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('ETag', etag);
    if (ifNoneMatch === etag) {
      res.status(304).end();
      return;
    }
    const extension =
      story.contentType === 'image/png'
        ? 'png'
        : story.contentType === 'image/webp'
          ? 'webp'
          : 'jpg';
    res.setHeader('Content-Type', story.contentType!);
    res.setHeader('Content-Length', String(story.data!.length));
    res.setHeader('Content-Disposition', `inline; filename="story.${extension}"`);
    res.status(200).send(story.data!);
  }

  @HttpCode(200)
  @Post(':id/view')
  view(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.stories.viewStory(user.id, id);
  }

  @HttpCode(200)
  @Post(':id/react')
  react(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.stories.reactStory(user.id, id);
  }

  @Get(':id/viewers')
  viewers(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.stories.listViewers(user.id, id);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/report')
  report(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReportStoryDto,
  ) {
    return this.stories.reportStory(user.id, id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.stories.deleteStory(user.id, id);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'SUPER_ADMIN')
@Controller('admin/stories')
export class AdminStoriesController {
  constructor(private readonly stories: StoriesService) {}

  @Get('stats')
  stats() {
    return this.stories.adminStats();
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.stories.adminDeleteStory(user.id, id);
  }
}
