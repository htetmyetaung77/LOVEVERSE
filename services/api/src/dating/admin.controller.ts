import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser, JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { DatingService } from './dating.service';

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'SUPER_ADMIN')
@Controller('admin')
export class AdminController {
  constructor(private readonly dating: DatingService) {}

  @Get('stats')
  stats() {
    return this.dating.adminStats();
  }

  @Get('users')
  users(@Query('limit') limit?: string) {
    return this.dating.adminUsers(limit);
  }

  @HttpCode(200)
  @Post('users/:id/ban')
  ban(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.dating.adminSetBanned(user.id, id, true);
  }

  @HttpCode(200)
  @Post('users/:id/unban')
  unban(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.dating.adminSetBanned(user.id, id, false);
  }

  @Get('reports')
  reports(@Query('status') status?: string) {
    return this.dating.adminReports(status);
  }
}
