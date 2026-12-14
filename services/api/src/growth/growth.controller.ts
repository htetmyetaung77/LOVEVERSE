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
import { Throttle } from '@nestjs/throttler';
import { AuthenticatedUser, CurrentUser, JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { CreateFeedbackDto, InviteClickDto } from './dto';
import { GrowthService } from './growth.service';

@ApiTags('growth')
@Controller('growth')
export class GrowthController {
  constructor(private readonly growth: GrowthService) {}

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('invite')
  invite(@CurrentUser() user: AuthenticatedUser) {
    return this.growth.invite(user.id);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  @Post('invite/share')
  share(@CurrentUser() user: AuthenticatedUser) {
    return this.growth.recordShare(user.id);
  }

  /** Public: fired when an invite link is opened. Unknown codes -> 200. */
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(200)
  @Post('invite/click')
  click(@Body() dto: InviteClickDto) {
    return this.growth.recordClick(dto.code);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('referrals')
  referrals(@CurrentUser() user: AuthenticatedUser) {
    return this.growth.referrals(user.id);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  @Post('onboarding/complete')
  completeOnboarding(@CurrentUser() user: AuthenticatedUser) {
    return this.growth.completeOnboarding(user.id);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('feedback')
  submitFeedback(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateFeedbackDto) {
    return this.growth.submitFeedback(user.id, dto);
  }
}

@ApiTags('growth-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'SUPER_ADMIN')
@Controller('growth/admin')
export class GrowthAdminController {
  constructor(private readonly growth: GrowthService) {}

  @Get('feedback')
  feedback() {
    return this.growth.adminFeedback();
  }

  @HttpCode(200)
  @Post('feedback/:id/read')
  markFeedbackRead(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.growth.adminMarkFeedbackRead(id, user.id);
  }

  @Get('beta-stats')
  betaStats() {
    return this.growth.adminBetaStats();
  }
}
