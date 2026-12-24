import { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service';
import type { BackupService } from '../backup/backup.service';
import { HealthService } from './health.service';

describe('HealthService (Prometheus Metrics)', () => {
  const prevRedisMock = process.env.REDIS_MOCK;

  beforeEach(() => {
    process.env.REDIS_MOCK = 'true';
  });

  afterEach(() => {
    if (prevRedisMock === undefined) delete process.env.REDIS_MOCK;
    else process.env.REDIS_MOCK = prevRedisMock;
  });

  it('exports saraya_redis_up and offsite encrypted backup Prometheus gauges', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
      fhirSubscription: {
        count: jest.fn().mockResolvedValue(2),
      },
    } as unknown as PrismaService;

    const config = {
      get: jest.fn((key: string) =>
        key === 'REDIS_MOCK' ? 'true' : undefined,
      ),
    } as unknown as ConfigService;

    const backup = {
      getObservabilityMetrics: jest.fn().mockResolvedValue({
        workerUp: 1,
        lastResultOk: 1,
        lastSuccessTimestampSec: 1700000000,
        latestAgeSeconds: 120,
        rpoCompliant: 1,
        backupCount: 5,
        offsiteConfigured: 1,
        offsiteLastResultOk: 0,
        offsiteLatestAgeSeconds: 900,
        offsiteRpoCompliant: 1,
      }),
    } as unknown as BackupService;

    const service = new HealthService(prisma, config, backup);
    try {
      const output = await service.metrics();
      expect(output).toContain('saraya_database_up 1');
      expect(output).toContain('saraya_redis_up 1');
      expect(output).toContain('saraya_offsite_backup_configured 1');
      expect(output).toContain('saraya_offsite_backup_last_result_ok 0');
      expect(output).toContain('saraya_offsite_backup_age_seconds 900');
      expect(output).toContain('saraya_offsite_backup_rpo_compliant 1');
    } finally {
      service.onModuleDestroy();
    }
  });
});
