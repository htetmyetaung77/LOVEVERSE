import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AdminController } from './admin.controller';
import { DatingController } from './dating.controller';
import { DatingService } from './dating.service';

@Module({
  imports: [AuthModule],
  controllers: [DatingController, AdminController],
  providers: [DatingService],
  exports: [DatingService],
})
export class DatingModule {}
