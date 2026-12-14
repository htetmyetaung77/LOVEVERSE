import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { AdminOpsController, AnnouncementsController } from './ops.controller';
import { OpsService } from './ops.service';

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [AnnouncementsController, AdminOpsController],
  providers: [OpsService],
  exports: [OpsService],
})
export class OpsModule {}
