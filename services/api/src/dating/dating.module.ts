import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { AdminController } from './admin.controller';
import { DatingController } from './dating.controller';
import { DatingService } from './dating.service';

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [DatingController, AdminController],
  providers: [DatingService],
  exports: [DatingService],
})
export class DatingModule {}
