import {
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ActorType, DeliveryMode, OutboxStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditChainService } from '../audit/audit-chain.service';
import { computeHmacSignature, sha256Hex } from '../common/utils/crypto.util';
import { PrismaService } from '../prisma/prisma.service';

export type EnqueueOutboxInput = {
  targetActorType: ActorType;
  targetOrgId: number;
  eventType: string;
  entityType: string;
  entityId: number;
  targetUrl?: string | null;
  payload: Record<string, unknown>;
  maxAttempts?: number;
};

@Injectable()
export class OutboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxService.name);
  private timer: NodeJS.Timeout | null = null;
  private isPolling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditChainService,
  ) {}

  onModuleInit() {
    if (
      process.env.NODE_ENV !== 'test' &&
      process.env.OUTBOX_WORKER_ENABLED !== 'false'
    ) {
      const intervalMs = Number(process.env.OUTBOX_POLL_INTERVAL_MS || 5000);
      this.timer = setInterval(() => {
        if (this.isPolling) return;
        this.isPolling = true;
        this.dispatchDueDeliveries()
          .catch((err) => {
            this.logger.warn(
              `Outbox polling error: ${err instanceof Error ? err.message : String(err)}`,
            );
          })
          .finally(() => {
            this.isPolling = false;
          });
      }, intervalMs);
    }
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async enqueueInTransaction(
    tx: Prisma.TransactionClient,
    input: EnqueueOutboxInput,
  ) {
    const client = await tx.integrationClient.findFirst({
      where: {
        actorType: input.targetActorType,
        ...(input.targetActorType === ActorType.PAYER
          ? { payerOrgId: input.targetOrgId }
          : { providerOrgId: input.targetOrgId }),
        isActive: true,
      },
      orderBy: { id: 'desc' },
      select: { hmacSigningSecret: true },
    });

    const signingSecret =
      client?.hmacSigningSecret ||
      process.env.CLEARINGHOUSE_FALLBACK_HMAC_SECRET ||
      'saraya_clearinghouse_fallback_hmac_2026';

    const deliveryId = randomUUID();
    const timestampIso = new Date().toISOString();
    const rawPayload = JSON.stringify(input.payload);
    const payloadSha256 = sha256Hex(rawPayload);
    const hmacSignature = computeHmacSignature(
      signingSecret,
      timestampIso,
      deliveryId,
      payloadSha256,
    );

    const payloadWithMeta = {
      ...input.payload,
      _deliveryMeta: {
        deliveryId,
        timestampIso,
        eventType: input.eventType,
      },
    };

    const resolvedTargetUrl = input.targetUrl?.trim() || null;
    const deliveryMode = resolvedTargetUrl
      ? DeliveryMode.WEBHOOK
      : DeliveryMode.POLL_ONLY;
    const initialStatus = resolvedTargetUrl
      ? OutboxStatus.PENDING
      : OutboxStatus.AWAITING_POLL;

    return tx.outboxDelivery.create({
      data: {
        deliveryId,
        targetActorType: input.targetActorType,
        targetOrgId: input.targetOrgId,
        deliveryMode,
        eventType: input.eventType,
        entityType: input.entityType,
        entityId: input.entityId,
        targetUrl: resolvedTargetUrl,
        hmacSignature,
        payloadSha256,
        payload: payloadWithMeta as Prisma.InputJsonValue,
        status: initialStatus,
        maxAttempts: input.maxAttempts ?? 5,
        nextAttemptAt: new Date(),
      },
    });
  }

  async dispatchDueDeliveries(options?: {
    limit?: number;
    baseRetryDelayMs?: number;
    timeoutMs?: number;
  }) {
    const limit = options?.limit ?? 20;
    const baseRetryDelayMs = options?.baseRetryDelayMs ?? 2000;
    const timeoutMs = options?.timeoutMs ?? 8000;

    const claimedIds = await this.prisma.$transaction(async (tx) => {
      const due = await tx.$queryRaw<Array<{ id: number }>>`
        SELECT id
        FROM "OutboxDelivery"
        WHERE "targetUrl" IS NOT NULL
          AND status IN ('PENDING'::"OutboxStatus", 'RETRY_SCHEDULED'::"OutboxStatus")
          AND "nextAttemptAt" <= NOW()
        ORDER BY "nextAttemptAt" ASC, id ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      `;
      if (!due.length) return [];
      const ids = due.map((row) => row.id);
      await tx.outboxDelivery.updateMany({
        where: { id: { in: ids } },
        data: { status: OutboxStatus.PROCESSING },
      });
      return ids;
    });

    if (!claimedIds.length) {
      return {
        processed: 0,
        delivered: 0,
        retryScheduled: 0,
        deadLettered: 0,
      };
    }

    const deliveries = await this.prisma.outboxDelivery.findMany({
      where: { id: { in: claimedIds } },
      orderBy: { id: 'asc' },
    });

    let delivered = 0;
    let retryScheduled = 0;
    let deadLettered = 0;

    for (const item of deliveries) {
      if (!item.targetUrl) {
        continue;
      }
      const payloadObj = item.payload as Record<string, unknown>;
      const meta = (payloadObj._deliveryMeta ?? {}) as Record<string, unknown>;
      const rawBodyObj = { ...payloadObj };
      delete rawBodyObj._deliveryMeta;
      const rawJson = JSON.stringify(rawBodyObj);
      const timestampIso =
        typeof meta.timestampIso === 'string'
          ? meta.timestampIso
          : item.createdAt.toISOString();

      // Recompute signature against current org signing secret & timestamp so recipient checks pass even across retries
      const client = await this.prisma.integrationClient.findFirst({
        where: {
          actorType: item.targetActorType,
          ...(item.targetActorType === ActorType.PAYER
            ? { payerOrgId: item.targetOrgId }
            : { providerOrgId: item.targetOrgId }),
          isActive: true,
        },
        orderBy: { id: 'desc' },
        select: { hmacSigningSecret: true },
      });
      const signingSecret =
        client?.hmacSigningSecret ||
        process.env.CLEARINGHOUSE_FALLBACK_HMAC_SECRET ||
        'saraya_clearinghouse_fallback_hmac_2026';
      const freshTimestamp = new Date().toISOString();
      const bodySha = sha256Hex(rawJson);
      const signature = computeHmacSignature(
        signingSecret,
        freshTimestamp,
        item.deliveryId,
        bodySha,
      );

      let httpStatus: number | null = null;
      let errMsg: string | null = null;
      let ok = false;

      try {
        const res = await fetch(item.targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/fhir+json',
            'X-Saraya-Delivery-Id': item.deliveryId,
            'X-Saraya-Timestamp': freshTimestamp,
            'X-Saraya-Payload-Sha256': bodySha,
            'X-Saraya-Signature': signature,
            'X-Saraya-Event-Type': item.eventType,
          },
          body: rawJson,
          signal: AbortSignal.timeout(timeoutMs),
        });
        httpStatus = res.status;
        if (res.ok) {
          ok = true;
        } else {
          errMsg = `HTTP ${res.status} ${res.statusText}`;
        }
      } catch (err) {
        errMsg = err instanceof Error ? err.message : String(err);
      }

      if (ok) {
        await this.prisma.outboxDelivery.update({
          where: { id: item.id },
          data: {
            status: OutboxStatus.DELIVERED,
            attemptCount: item.attemptCount + 1,
            hmacSignature: signature,
            payloadSha256: bodySha,
            lastHttpStatus: httpStatus,
            lastError: null,
            deliveredAt: new Date(),
          },
        });
        delivered++;
      } else {
        const nextAttemptCount = item.attemptCount + 1;
        const exhausted = nextAttemptCount >= item.maxAttempts;
        const delayMs =
          baseRetryDelayMs * Math.pow(2, Math.max(0, nextAttemptCount - 1));
        await this.prisma.outboxDelivery.update({
          where: { id: item.id },
          data: {
            status: exhausted
              ? OutboxStatus.DEAD_LETTER
              : OutboxStatus.RETRY_SCHEDULED,
            attemptCount: nextAttemptCount,
            lastHttpStatus: httpStatus,
            lastError: errMsg ?? `Delivery failed for ${timestampIso}`,
            nextAttemptAt: new Date(Date.now() + delayMs),
          },
        });
        if (exhausted) {
          deadLettered++;
        } else {
          retryScheduled++;
        }
      }
    }

    return {
      processed: deliveries.length,
      delivered,
      retryScheduled,
      deadLettered,
    };
  }

  async replayDeadLetter(id: number, operatorUserId: number) {
    const existing = await this.prisma.outboxDelivery.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException('سجل الإرسال غير موجود في صندوق الصادر');
    }

    const reset = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.outboxDelivery.update({
        where: { id },
        data: {
          status: OutboxStatus.PENDING,
          attemptCount: 0,
          nextAttemptAt: new Date(),
          lastError: null,
        },
      });
      await this.audit.appendInTransaction(tx, {
        actorType: ActorType.CLEARINGHOUSE_OPERATOR,
        actorUserId: operatorUserId,
        action: 'REPLAY_OUTBOX_DELIVERY',
        entityType: 'OutboxDelivery',
        entityId: updated.id,
        details: {
          deliveryId: updated.deliveryId,
          eventType: updated.eventType,
        },
      });
      return updated;
    });

    const dispatchResult = await this.dispatchDueDeliveries({
      limit: 5,
      baseRetryDelayMs: 100,
    });
    const refreshed = await this.prisma.outboxDelivery.findUnique({
      where: { id },
    });
    return {
      replayed: refreshed ?? reset,
      dispatchResult,
    };
  }

  listDeliveries(status?: OutboxStatus) {
    return this.prisma.outboxDelivery.findMany({
      where: status ? { status } : undefined,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
  }

  async pollDeliveriesForActor(
    targetActorType: ActorType,
    targetOrgId: number,
    options?: { limit?: number; includeAll?: boolean },
  ) {
    const take = Math.min(Math.max(Number(options?.limit || 25), 1), 100);
    const statuses: OutboxStatus[] = options?.includeAll
      ? [
          OutboxStatus.AWAITING_POLL,
          OutboxStatus.PENDING,
          OutboxStatus.RETRY_SCHEDULED,
          OutboxStatus.DEAD_LETTER,
        ]
      : [OutboxStatus.AWAITING_POLL];

    const rows = await this.prisma.outboxDelivery.findMany({
      where: {
        targetActorType,
        targetOrgId,
        status: { in: statuses },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take,
    });

    return {
      count: rows.length,
      events: rows.map((row) => {
        const rawObj = { ...(row.payload as Record<string, unknown>) };
        delete rawObj._deliveryMeta;
        return {
          deliveryId: row.deliveryId,
          eventType: row.eventType,
          entityType: row.entityType,
          entityId: row.entityId,
          deliveryMode: row.deliveryMode,
          status: row.status,
          payloadSha256: row.payloadSha256,
          hmacSignature: row.hmacSignature,
          createdAt: row.createdAt,
          payload: rawObj,
        };
      }),
    };
  }

  async acknowledgeDeliveryForActor(
    targetActorType: ActorType,
    targetOrgId: number,
    deliveryId: string,
    actorLabel: string,
  ) {
    const existing = await this.prisma.outboxDelivery.findFirst({
      where: {
        deliveryId: deliveryId.trim(),
        targetActorType,
        targetOrgId,
      },
    });
    if (!existing) {
      throw new NotFoundException(
        'الحدث المطلوب غير موجود أو لا يتبع لهذه المنشأة',
      );
    }

    if (existing.status === OutboxStatus.ACKNOWLEDGED) {
      return {
        alreadyAcknowledged: true,
        delivery: existing,
      };
    }

    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.outboxDelivery.update({
        where: { id: existing.id },
        data: {
          status: OutboxStatus.ACKNOWLEDGED,
          acknowledgedAt: now,
          acknowledgedBy: actorLabel,
          deliveredAt: existing.deliveredAt ?? now,
        },
      });
      await this.audit.appendInTransaction(tx, {
        actorType: targetActorType,
        ...(targetActorType === ActorType.PAYER
          ? { payerOrgId: targetOrgId }
          : { providerOrgId: targetOrgId }),
        action: 'ACKNOWLEDGE_POLL_DELIVERY',
        entityType: 'OutboxDelivery',
        entityId: next.id,
        details: {
          deliveryId: next.deliveryId,
          eventType: next.eventType,
          acknowledgedBy: actorLabel,
        },
      });
      return next;
    });

    return {
      alreadyAcknowledged: false,
      delivery: updated,
    };
  }
}
