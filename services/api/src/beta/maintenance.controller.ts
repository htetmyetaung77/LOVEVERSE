import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { BetaSettingsService } from './beta-settings.service';

/**
 * Public maintenance status so the Mini App / website can show the
 * notice screen (and admins can still sign in to turn it off).
 * Only the flag + notice texts are exposed — no settings internals.
 */
@ApiTags('maintenance')
@Controller('maintenance')
export class MaintenanceController {
  constructor(private readonly beta: BetaSettingsService) {}

  @Get('status')
  status() {
    return this.beta.maintenanceStatus();
  }
}
