import { Global, Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { MessagingHubController } from './messaging-hub.controller';
import { MessagingHubService } from './messaging-hub.service';
import { PrismaModule } from '../prisma/prisma.module';
import { NotificationListener } from './notifications.listener';

@Global()
@Module({
  imports: [PrismaModule],
  controllers: [NotificationsController, MessagingHubController],
  providers: [NotificationsService, MessagingHubService, NotificationListener],
  exports: [NotificationsService, MessagingHubService],
})
export class NotificationsModule {}
