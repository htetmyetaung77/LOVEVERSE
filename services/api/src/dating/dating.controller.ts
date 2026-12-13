import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser, JwtAuthGuard } from '../auth/guards';
import { DatingService } from './dating.service';
import {
  CreateMessageDto,
  CreateReportDto,
  CreateSwipeDto,
  UpdateProfileDto,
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
