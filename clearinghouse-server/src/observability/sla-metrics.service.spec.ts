import type { ClearinghouseRateLimits } from '../common/rate-limit';
import type { PrismaService } from '../prisma/prisma.service';
import {
  computePercentile,
  SlaMetricsService,
} from './sla-metrics.service';

describe('SlaMetricsService (Phase 31 HA & SLA Telemetry)', () => {
  it('computes accurate percentiles and detects per-partner SLA breaches', async () => {
    expect(computePercentile([], 95)).toBe(0);
    expect(computePercentile([10, 20, 30, 40, 50], 50)).toBe(30);
    expect(computePercentile([10, 20, 30, 40, 50], 95)).toBe(50);

    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
      outboxDelivery: {
        groupBy: jest.fn().mockResolvedValue([
          { status: 'PENDING', _count: { _all: 2 } },
          { status: 'DEAD_LETTER', _count: { _all: 1 } },
        ]),
        findFirst: jest.fn().mockResolvedValue({
          createdAt: new Date(Date.now() - 120_000),
        }),
      },
      fraudAlert: {
        count: jest.fn().mockResolvedValue(3),
      },
      providerOrganization: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, code: 'HOSP-1', nameAr: 'مستشفى 1' },
          { id: 2, code: 'HOSP-2', nameAr: 'مستشفى 2' },
        ]),
      },
      payerOrganization: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    } as unknown as PrismaService;

    const rateLimits = {
      checkRedisHealth: jest
        .fn()
        .mockResolvedValue({ status: 'up', latencyMs: 2 }),
    } as unknown as ClearinghouseRateLimits;

    const svc = new SlaMetricsService(prisma, rateLimits);
    svc.recordRequest('PROVIDER:1', 45, 200);
    svc.recordRequest('PROVIDER:1', 80, 200);
    svc.recordRequest('PROVIDER:2', 1500, 503);

    const report = await svc.getOperatorSlaReport(1000, 2);
    expect(report.global.requests).toBe(3);
    expect(report.global.errors5xx).toBe(1);
    expect(report.global.slaStatus).toBe('BREACHED');

    const p1 = report.partners.find((p) => p.partnerKey === 'PROVIDER:1');
    const p2 = report.partners.find((p) => p.partnerKey === 'PROVIDER:2');
    expect(p1?.slaStatus).toBe('COMPLIANT');
    expect(p1?.partnerCode).toBe('HOSP-1');
    expect(p2?.slaStatus).toBe('BREACHED');

    const metrics = await svc.getPrometheusMetrics();
    expect(metrics).toContain('nchic_database_up');
    expect(metrics).toContain('nchic_redis_up');
    expect(metrics).toContain('nchic_outbox_dead_letter');
    expect(metrics).toContain('nchic_open_fraud_alerts');
    expect(metrics).toContain('partner="PROVIDER:1"');
  });

  it('reports ready=false when Redis health ping fails', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    } as unknown as PrismaService;
    const rateLimits = {
      checkRedisHealth: jest
        .fn()
        .mockResolvedValue({ status: 'down', latencyMs: 50 }),
    } as unknown as ClearinghouseRateLimits;

    const svc = new SlaMetricsService(prisma, rateLimits);
    const readiness = await svc.getReadiness();
    expect(readiness.ready).toBe(false);
    expect(readiness.checks.database.status).toBe('up');
    expect(readiness.checks.redis.status).toBe('down');
  });
});
