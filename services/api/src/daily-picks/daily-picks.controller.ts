import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser, JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { DailyPicksService } from './daily-picks.service';
import { DailyPickActionDto } from './dto';

@ApiTags('daily-picks')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('daily-picks')
export class DailyPicksController {
  constructor(private readonly dailyPicks: DailyPicksService) {}

  /** Today's picks (Asia/Yangon day), generated on first read. */
  @Get()
  getDailyPicks(@CurrentUser() user: AuthenticatedUser) {
    return this.dailyPicks.getDailyPicks(user.id);
  }

  /** Act on a pick: records the action and runs the normal swipe/match logic. */
  @HttpCode(200)
  @Post(':id/action')
  act(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DailyPickActionDto,
  ) {
    return this.dailyPicks.act(user.id, id, dto.action);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'SUPER_ADMIN')
@Controller('admin/daily-picks')
export class AdminDailyPicksController {
  constructor(private readonly dailyPicks: DailyPicksService) {}

  /** Aggregate Daily Picks stats (no user/candidate data). */
  @Get('stats')
  stats() {
    return this.dailyPicks.adminStats();
  }
}
