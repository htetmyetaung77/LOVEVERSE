import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { AdminStoriesController, StoriesController } from './stories.controller';
import { StoriesAuthGuard } from './stories-auth.guard';
import { StoriesService } from './stories.service';

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [StoriesController, AdminStoriesController],
  providers: [StoriesService, StoriesAuthGuard],
  exports: [StoriesService],
})
export class StoriesModule {}
