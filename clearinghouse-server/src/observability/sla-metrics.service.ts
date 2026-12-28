import { Injectable } from '@nestjs/common';
import { hostname } from 'node:os';
import { FraudAlertStatus, OutboxStatus } from '@prisma/client';
import { ClearinghouseRateLimits } from '../common/rate-limit';
import { PrismaService } from '../prisma/prisma.service';

const MAX_SAMPLES_PER_PARTNER = 500;

interface PartnerTelemetryBucket {
  requests: number;
  errors4xx: number;
  errors5xx: number;
  latenciesMs: number[];
}

export function computePercentile(samples: number[], p: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  const idx = Math.max(0, Math.min(sorted.length - 1, rank));
  return Number(sorted[idx].toFixed(2));
}

function escapePromLabel(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
}

@Injectable()
export class SlaMetricsService {
  private readonly startedAtMs = Date.now();
  private readonly instanceId =
    process.env.INSTANCE_ID?.trim() || hostname() || 'nchic-node-1';
  private readonly partnerBuckets = new Map<string, PartnerTelemetryBucket>();
  private globalRequests = 0;
  private globalErrors4xx = 0;
  private globalErrors5xx = 0;
  private globalLatenciesMs: number[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimits: ClearinghouseRateLimits,
  ) {}

  recordRequest(partnerKey: string, durationMs: number, statusCode: number) {
    const safeDuration =
      Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;

    this.globalRequests += 1;
    if (statusCode >= 500) this.globalErrors5xx += 1;
    else if (statusCode >= 400) this.globalErrors4xx += 1;
    this.globalLatenciesMs.push(safeDuration);
    if (this.globalLatenciesMs.length > MAX_SAMPLES_PER_PARTNER) {
      this.globalLatenciesMs.shift();
    }

    const bucket = this.partnerBuckets.get(partnerKey) ?? {
      requests: 0,
      errors4xx: 0,
      errors5xx: 0,
      latenciesMs: [],
    };
    bucket.requests += 1;
    if (statusCode >= 500) bucket.errors5xx += 1;
    else if (statusCode >= 400) bucket.errors4xx += 1;
    bucket.latenciesMs.push(safeDuration);
    if (bucket.latenciesMs.length > MAX_SAMPLES_PER_PARTNER) {
      bucket.latenciesMs.shift();
    }
    this.partnerBuckets.set(partnerKey, bucket);
  }

  getLiveness() {
    return {
      alive: true,
      service: 'saraya-national-clearinghouse',
      instanceId: this.instanceId,
      uptimeSeconds: Math.floor((Date.now() - this.startedAtMs) / 1000),
      timestamp: new Date().toISOString(),
    };
  }

  async getReadiness() {
    const checkDb = async (): Promise<{
      status: 'up' | 'down';
      latencyMs: number;
    }> => {
      const start = Date.now();
      try {
        await this.prisma.$queryRaw`SELECT 1`;
        return { status: 'up', latencyMs: Date.now() - start };
      } catch {
        return { status: 'down', latencyMs: Date.now() - start };
      }
    };

    const [database, redis] = await Promise.all([
      checkDb(),
      this.rateLimits.checkRedisHealth(),
    ]);

    return {
      ready: database.status === 'up' && redis.status === 'up',
      instanceId: this.instanceId,
      checks: {
        database,
        redis,
      },
      timestamp: new Date().toISOString(),
    };
  }

  private async getOutboxBacklog() {
    const [grouped, oldestPending] = await Promise.all([
      this.prisma.outboxDelivery.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.outboxDelivery.findFirst({
        where: {
          status: {
            in: [OutboxStatus.PENDING, OutboxStatus.RETRY_SCHEDULED],
          },
        },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
    ]);

    const countOf = (status: OutboxStatus) =>
      grouped.find((g) => g.status === status)?._count._all ?? 0;

    const oldestPendingAgeSeconds = oldestPending
      ? Math.max(
          0,
          Math.floor((Date.now() - oldestPending.createdAt.getTime()) / 1000),
        )
      : 0;

    return {
      pending: countOf(OutboxStatus.PENDING),
      retrying: countOf(OutboxStatus.RETRY_SCHEDULED),
      deadLetter: countOf(OutboxStatus.DEAD_LETTER),
      awaitingPoll: countOf(OutboxStatus.AWAITING_POLL),
      oldestPendingAgeSeconds,
    };
  }

  async getPrometheusMetrics(): Promise<string> {
    const [readiness, outbox, openFraudAlerts] = await Promise.all([
      this.getReadiness(),
      this.getOutboxBacklog(),
      this.prisma.fraudAlert.count({
        where: {
          status: {
            in: [FraudAlertStatus.OPEN, FraudAlertStatus.UNDER_INVESTIGATION],
          },
        },
      }),
    ]);

    const uptimeSeconds = Math.floor((Date.now() - this.startedAtMs) / 1000);
    const globalP95 = computePercentile(this.globalLatenciesMs, 95);
    const safeInstance = escapePromLabel(this.instanceId);

    const lines = [
      '# HELP nchic_uptime_seconds Process uptime in seconds',
      '# TYPE nchic_uptime_seconds gauge',
      `nchic_uptime_seconds{instance_id="${safeInstance}"} ${uptimeSeconds}`,
      '# HELP nchic_database_up PostgreSQL database health (1=up, 0=down)',
      '# TYPE nchic_database_up gauge',
      `nchic_database_up{instance_id="${safeInstance}"} ${readiness.checks.database.status === 'up' ? 1 : 0}`,
      '# HELP nchic_database_latency_ms PostgreSQL ping latency in milliseconds',
      '# TYPE nchic_database_latency_ms gauge',
      `nchic_database_latency_ms{instance_id="${safeInstance}"} ${readiness.checks.database.latencyMs}`,
      '# HELP nchic_redis_up Redis rate-limit store health (1=up, 0=down)',
      '# TYPE nchic_redis_up gauge',
      `nchic_redis_up{instance_id="${safeInstance}"} ${readiness.checks.redis.status === 'up' ? 1 : 0}`,
      '# HELP nchic_redis_latency_ms Redis ping latency in milliseconds',
      '# TYPE nchic_redis_latency_ms gauge',
      `nchic_redis_latency_ms{instance_id="${safeInstance}"} ${readiness.checks.redis.latencyMs}`,
      '# HELP nchic_outbox_pending Pending outbox webhook deliveries',
      '# TYPE nchic_outbox_pending gauge',
      `nchic_outbox_pending{instance_id="${safeInstance}"} ${outbox.pending}`,
      '# HELP nchic_outbox_retrying Retrying outbox webhook deliveries',
      '# TYPE nchic_outbox_retrying gauge',
      `nchic_outbox_retrying{instance_id="${safeInstance}"} ${outbox.retrying}`,
      '# HELP nchic_outbox_dead_letter Dead-lettered outbox deliveries',
      '# TYPE nchic_outbox_dead_letter gauge',
      `nchic_outbox_dead_letter{instance_id="${safeInstance}"} ${outbox.deadLetter}`,
      '# HELP nchic_outbox_awaiting_poll Poll-only outbox deliveries awaiting pickup',
      '# TYPE nchic_outbox_awaiting_poll gauge',
      `nchic_outbox_awaiting_poll{instance_id="${safeInstance}"} ${outbox.awaitingPoll}`,
      '# HELP nchic_outbox_oldest_pending_age_seconds Age in seconds of oldest pending/retrying outbox delivery',
      '# TYPE nchic_outbox_oldest_pending_age_seconds gauge',
      `nchic_outbox_oldest_pending_age_seconds{instance_id="${safeInstance}"} ${outbox.oldestPendingAgeSeconds}`,
      '# HELP nchic_open_fraud_alerts Open or under-investigation national fraud alerts',
      '# TYPE nchic_open_fraud_alerts gauge',
      `nchic_open_fraud_alerts{instance_id="${safeInstance}"} ${openFraudAlerts}`,
      '# HELP nchic_http_requests_total Total HTTP requests handled by this node',
      '# TYPE nchic_http_requests_total counter',
      `nchic_http_requests_total{instance_id="${safeInstance}"} ${this.globalRequests}`,
      '# HELP nchic_http_errors_5xx_total Total HTTP 5xx responses returned by this node',
      '# TYPE nchic_http_errors_5xx_total counter',
      `nchic_http_errors_5xx_total{instance_id="${safeInstance}"} ${this.globalErrors5xx}`,
      '# HELP nchic_http_latency_p95_ms Rolling P95 HTTP request latency in milliseconds',
      '# TYPE nchic_http_latency_p95_ms gauge',
      `nchic_http_latency_p95_ms{instance_id="${safeInstance}"} ${globalP95}`,
    ];

    lines.push(
      '# HELP nchic_partner_requests_total Total HTTP requests attributed per partner',
      '# TYPE nchic_partner_requests_total counter',
    );
    for (const [partner, bucket] of this.partnerBuckets.entries()) {
      lines.push(
        `nchic_partner_requests_total{instance_id="${safeInstance}",partner="${escapePromLabel(partner)}"} ${bucket.requests}`,
      );
    }

    lines.push(
      '# HELP nchic_partner_p95_ms Rolling P95 latency per partner in milliseconds',
      '# TYPE nchic_partner_p95_ms gauge',
    );
    for (const [partner, bucket] of this.partnerBuckets.entries()) {
      lines.push(
        `nchic_partner_p95_ms{instance_id="${safeInstance}",partner="${escapePromLabel(partner)}"} ${computePercentile(bucket.latenciesMs, 95)}`,
      );
    }

    return `${lines.join('\n')}\n`;
  }

  async getOperatorSlaReport(p95TargetMs = 1000, maxErrorRatePct = 2) {
    const [outbox, providers, payers] = await Promise.all([
      this.getOutboxBacklog(),
      this.prisma.providerOrganization.findMany({
        select: { id: true, code: true, nameAr: true },
      }),
      this.prisma.payerOrganization.findMany({
        select: { id: true, code: true, nameAr: true },
      }),
    ]);

    const providerMap = new Map(providers.map((p) => [p.id, p]));
    const payerMap = new Map(payers.map((p) => [p.id, p]));

    const globalErrorRatePct =
      this.globalRequests > 0
        ? Number(((this.globalErrors5xx / this.globalRequests) * 100).toFixed(2))
        : 0;
    const globalP95 = computePercentile(this.globalLatenciesMs, 95);

    const partners = Array.from(this.partnerBuckets.entries()).map(
      ([partnerKey, bucket]) => {
        const errorRatePct =
          bucket.requests > 0
            ? Number(((bucket.errors5xx / bucket.requests) * 100).toFixed(2))
            : 0;
        const p95LatencyMs = computePercentile(bucket.latenciesMs, 95);

        let partnerCode: string | null = null;
        let partnerNameAr: string | null = null;
        if (partnerKey.startsWith('PROVIDER:')) {
          const org = providerMap.get(Number(partnerKey.split(':')[1]));
          partnerCode = org?.code ?? null;
          partnerNameAr = org?.nameAr ?? null;
        } else if (partnerKey.startsWith('PAYER:')) {
          const org = payerMap.get(Number(partnerKey.split(':')[1]));
          partnerCode = org?.code ?? null;
          partnerNameAr = org?.nameAr ?? null;
        }

        const slaStatus: 'COMPLIANT' | 'BREACHED' =
          p95LatencyMs <= p95TargetMs && errorRatePct <= maxErrorRatePct
            ? 'COMPLIANT'
            : 'BREACHED';

        return {
          partnerKey,
          partnerCode,
          partnerNameAr,
          requests: bucket.requests,
          errors4xx: bucket.errors4xx,
          errors5xx: bucket.errors5xx,
          errorRatePct,
          p50LatencyMs: computePercentile(bucket.latenciesMs, 50),
          p95LatencyMs,
          p99LatencyMs: computePercentile(bucket.latenciesMs, 99),
          slaStatus,
        };
      },
    );

    return {
      instanceId: this.instanceId,
      generatedAt: new Date().toISOString(),
      slaTargets: {
        p95TargetMs,
        maxErrorRatePct,
      },
      global: {
        requests: this.globalRequests,
        errors4xx: this.globalErrors4xx,
        errors5xx: this.globalErrors5xx,
        errorRatePct: globalErrorRatePct,
        p50LatencyMs: computePercentile(this.globalLatenciesMs, 50),
        p95LatencyMs: globalP95,
        p99LatencyMs: computePercentile(this.globalLatenciesMs, 99),
        slaStatus:
          globalP95 <= p95TargetMs && globalErrorRatePct <= maxErrorRatePct
            ? 'COMPLIANT'
            : 'BREACHED',
      },
      outboxBacklog: outbox,
      partners: partners.sort((a, b) => b.requests - a.requests),
    };
  }
}
