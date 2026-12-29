import { RequireFeature } from '../licensing/license.decorator';
import { SystemFeature } from '../licensing/enums/system-features.enum';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { MessageDeliveryStatus, MessagingChannel } from '@prisma/client';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Permissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import {
  MessagingHubService,
  type UpsertMessagingChannelDto,
} from './messaging-hub.service';

interface TestMessageBody {
  recipient: string;
  message?: string;
}

@RequireFeature(SystemFeature.DEVICE_INTEGRATION)
@Controller('notifications/messaging')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class MessagingHubController {
  constructor(private readonly messagingHub: MessagingHubService) {}

  private parseChannel(raw: string): MessagingChannel {
    const normalized = raw.trim().toUpperCase();
    if (!(normalized in MessagingChannel)) {
      throw new BadRequestException(`قناة الرسائل غير معروفة: ${raw}`);
    }
    return normalized as MessagingChannel;
  }

  private parseStatus(raw?: string): MessageDeliveryStatus | undefined {
    if (!raw?.trim()) {
      return undefined;
    }
    const normalized = raw.trim().toUpperCase();
    if (!(normalized in MessageDeliveryStatus)) {
      throw new BadRequestException(`حالة الإرسال غير معروفة: ${raw}`);
    }
    return normalized as MessageDeliveryStatus;
  }

  @Get('channels')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate')
  @Permissions('admin:view', 'admin:manage', 'integration:manage')
  async listChannels(@CurrentUser() user: JwtPayload) {
    return this.messagingHub.listChannelConfigs(user.hospitalId);
  }

  @Put('channels/:channel')
  @Permissions('admin:manage', 'integration:manage')
  async upsertChannel(
    @CurrentUser() user: JwtPayload,
    @Param('channel') channelParam: string,
    @Body() dto: UpsertMessagingChannelDto,
  ) {
    const channel = this.parseChannel(channelParam);
    return this.messagingHub.upsertChannelConfig(
      user.hospitalId,
      channel,
      dto,
      user.sub,
    );
  }

  @Post('channels/:channel/test')
  @Permissions('admin:manage', 'integration:manage')
  async testChannel(
    @CurrentUser() user: JwtPayload,
    @Param('channel') channelParam: string,
    @Body() body: TestMessageBody,
  ) {
    const channel = this.parseChannel(channelParam);
    if (!body?.recipient?.trim()) {
      throw new BadRequestException('المستلم (recipient) مطلوب للاختبار');
    }
    return this.messagingHub.sendTestMessage(
      user.hospitalId,
      channel,
      body.recipient,
      body.message,
    );
  }

  @Get('logs')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate')
  @Permissions('admin:view', 'admin:manage', 'integration:manage')
  async listLogs(
    @CurrentUser() user: JwtPayload,
    @Query('channel') channelParam?: string,
    @Query('status') statusParam?: string,
    @Query('limit') limitParam?: string,
  ) {
    const channel = channelParam?.trim()
      ? this.parseChannel(channelParam)
      : undefined;
    const status = this.parseStatus(statusParam);
    const limit = limitParam ? Number(limitParam) : undefined;
    return this.messagingHub.listDeliveryLogs(user.hospitalId, {
      channel,
      status,
      limit,
    });
  }

  @Post('logs/:id/retry')
  @Permissions('admin:manage', 'integration:manage')
  async retryLog(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.messagingHub.retryDelivery(user.hospitalId, id);
  }
}
