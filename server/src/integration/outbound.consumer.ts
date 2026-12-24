// ============================================
// OutboundConsumer — Processes Queued Outbound Operations
// ============================================
// يعالج العمليات الخارجية المخزّنة في الطابور
// يتحقق من الاتصال قبل التنفيذ — إذا مقطوع يؤجل العملية

import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { OnEvent } from '@nestjs/event-emitter';
import { ConnectivityService } from '../common/services/connectivity.service';
import { Expo, ExpoPushMessage } from 'expo-server-sdk';
import { MessagingChannel } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { OutboundJobData } from './outbound-queue.service';
import { NphiesClaimService } from './nphies/nphies-claim.service';
import { MessagingHubService } from '../notifications/messaging-hub.service';

@Processor('outbound-queue')
@Injectable()
export class OutboundConsumer extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(OutboundConsumer.name);
  private expo: Expo;
  private nphiesClaimService?: NphiesClaimService;

  constructor(
    private connectivityService: ConnectivityService,
    private prisma: PrismaService,
    private moduleRef: ModuleRef,
  ) {
    super();
    this.expo = new Expo();
  }

  onModuleInit() {
    if (!this.connectivityService.isOnline()) {
      this.logger.warn('⏸️ Worker initialized offline. Pausing processing.');
      // قد يستغرق Worker بضعة أجزاء من الثانية للبدء، نعطيه وقتًا صغيرًا
      setTimeout(() => {
        if (this.worker && !this.connectivityService.isOnline()) {
          void this.worker.pause();
        }
      }, 1000);
    }
  }

  @OnEvent('connectivity.offline')
  async handleOffline() {
    this.logger.warn(
      '⏸️ Pausing outbound worker due to internet loss (prevent retry exhaustion)',
    );
    if (this.worker) {
      await this.worker.pause();
    }
  }

  @OnEvent('connectivity.online')
  handleOnline() {
    this.logger.log('▶️ Resuming outbound worker (Internet restored)');
    if (this.worker) {
      this.worker.resume();
    }
  }

  async process(job: Job<OutboundJobData>): Promise<any> {
    const { type, payload } = job.data;

    if (!this.connectivityService.isOnline()) {
      this.logger.warn(
        `Cannot process ${type} (job ${job.id}) because internet is offline. Will retry later.`,
      );
      throw new Error(
        'OFFLINE: Internet connectivity unavailable — will retry',
      );
    }

    this.logger.log(`Processing outbound: ${type} (job ${job.id})`);

    try {
      let result: any;

      switch (type) {
        case 'push-notification':
          result = await this.handlePushNotification(payload);
          break;

        case 'nphies-claim':
        case 'nphies-preauth':
          result = await this.handleNphiesOperation(type, payload);
          break;

        case 'external-api':
          result = await this.handleExternalApi(payload);
          break;

        case 'messaging-dispatch':
          result = await this.handleMessagingDispatch(job.data);
          break;

        case 'email':
          result = await this.handleLegacyMessagingChannel(
            MessagingChannel.SMTP,
            job.data,
          );
          break;

        case 'sms':
          result = await this.handleLegacyMessagingChannel(
            MessagingChannel.SMS_HTTP,
            job.data,
          );
          break;

        default:
          this.logger.warn(`Unknown outbound job type: ${String(type)}`);
          result = { status: 'skipped', reason: 'unknown type' };
      }

      await this.markOutboxProcessed(job);
      return result;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        `Failed to process ${type} (job ${job.id}): ${err.message}`,
      );
      await this.recordOutboxFailure(job, err);
      throw err;
    }
  }

  private async markOutboxProcessed(job: Job<OutboundJobData>) {
    const outboxEventId = job.data.sourceOutboxEventId;
    if (!outboxEventId) return;

    await this.prisma.outboxEvent.update({
      where: { id: outboxEventId },
      data: {
        status: 'PROCESSED',
        processedAt: new Date(),
        error: null,
      },
    });
  }

  private async recordOutboxFailure(job: Job<OutboundJobData>, error: Error) {
    const outboxEventId = job.data.sourceOutboxEventId;
    if (!outboxEventId) return;

    const attemptsMade = job.attemptsMade + 1;
    const maxAttempts =
      typeof job.opts.attempts === 'number' && job.opts.attempts > 0
        ? job.opts.attempts
        : 1;

    await this.prisma.outboxEvent.update({
      where: { id: outboxEventId },
      data: {
        attempts: { increment: 1 },
        error: error.message,
        status: attemptsMade >= maxAttempts ? 'FAILED' : 'QUEUED',
      },
    });
  }

  // ============================================
  // Push Notification Handler
  // ============================================
  private async handlePushNotification(payload: Record<string, unknown>) {
    const userId = Number(payload.userId);
    const title = typeof payload.title === 'string' ? payload.title : '';
    const body = typeof payload.body === 'string' ? payload.body : '';
    const data =
      payload.data && typeof payload.data === 'object'
        ? (payload.data as Record<string, unknown>)
        : undefined;

    const devices = await this.prisma.userDevice.findMany({
      where: { userId },
    });

    if (devices.length === 0) {
      return { status: 'skipped', reason: 'no devices registered' };
    }

    const messages: ExpoPushMessage[] = [];
    for (const device of devices) {
      if (!Expo.isExpoPushToken(device.token)) continue;
      messages.push({
        to: device.token,
        sound: 'default',
        title,
        body,
        data,
      });
    }

    if (messages.length === 0) {
      return { status: 'skipped', reason: 'no valid tokens' };
    }

    const chunks = this.expo.chunkPushNotifications(messages);
    let sentCount = 0;

    for (const chunk of chunks) {
      const tickets = await this.expo.sendPushNotificationsAsync(chunk);
      sentCount += tickets.length;
    }

    this.logger.log(
      `✅ Push sent to ${sentCount} device(s) for user #${userId}`,
    );
    return { status: 'sent', devicesReached: sentCount };
  }

  // ============================================
  // NPHIES Handler (Placeholder — يُربط بـ NphiesService لاحقاً)
  // ============================================
  private async handleNphiesOperation(
    type: string,
    payload: Record<string, unknown>,
  ) {
    if (!this.nphiesClaimService) {
      this.nphiesClaimService = this.moduleRef.get(NphiesClaimService, {
        strict: false,
      });
    }

    if (type === 'nphies-claim' && payload.claimId) {
      const claimId = Number(payload.claimId);
      this.logger.log(`📋 NPHIES: Processing queued claim #${claimId}`);
      const result = await this.nphiesClaimService.processQueuedClaim(claimId);

      return {
        status: 'processed',
        type,
        result,
      };
    }

    this.logger.warn(
      `📋 NPHIES ${type}: Unhandled operation or missing claimId. payload: ${JSON.stringify(payload)}`,
    );
    return {
      status: 'skipped',
      type,
      note: 'Unhandled NPHIES operation type or missing claimId',
    };
  }

  // ============================================
  // External API Handler
  // ============================================
  private async handleExternalApi(payload: Record<string, unknown>) {
    const url = typeof payload.url === 'string' ? payload.url : '';
    const method = typeof payload.method === 'string' ? payload.method : 'POST';
    const headers =
      payload.headers && typeof payload.headers === 'object'
        ? (payload.headers as Record<string, string>)
        : {};
    const body = payload.body;

    const response = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      throw new Error(
        `External API failed: ${response.status} ${response.statusText}`,
      );
    }

    return {
      status: 'sent',
      httpStatus: response.status,
    };
  }

  // ============================================
  // Multi-Channel Messaging Hub Handlers
  // ============================================
  private resolveMessagingHub(): MessagingHubService {
    return this.moduleRef.get(MessagingHubService, { strict: false });
  }

  private async handleMessagingDispatch(jobData: OutboundJobData) {
    const hospitalId = Number(
      jobData.payload.hospitalId ?? jobData.hospitalId ?? 0,
    );
    const deliveryLogId = Number(jobData.payload.deliveryLogId ?? 0);
    if (!hospitalId || !deliveryLogId) {
      return {
        status: 'skipped',
        reason: 'missing hospitalId or deliveryLogId',
      };
    }
    const messagingHub = this.resolveMessagingHub();
    return messagingHub.executeDeliveryLog(hospitalId, deliveryLogId, {
      rethrowOnError: true,
    });
  }

  private async handleLegacyMessagingChannel(
    channel: MessagingChannel,
    jobData: OutboundJobData,
  ) {
    const hospitalId = Number(
      jobData.payload.hospitalId ?? jobData.hospitalId ?? 0,
    );
    const recipient = String(jobData.payload.to ?? '').trim();
    const body = String(jobData.payload.body ?? '').trim();
    const subject =
      typeof jobData.payload.subject === 'string'
        ? jobData.payload.subject
        : undefined;
    if (!hospitalId || !recipient || !body) {
      return {
        status: 'skipped',
        reason: 'missing hospitalId, recipient, or body',
      };
    }
    const messagingHub = this.resolveMessagingHub();
    return messagingHub.dispatchMessage({
      hospitalId,
      channel,
      recipient,
      subject,
      body,
      eventType:
        channel === MessagingChannel.SMTP ? 'OUTBOUND_EMAIL' : 'OUTBOUND_SMS',
      queueIfOffline: false,
    });
  }
}
