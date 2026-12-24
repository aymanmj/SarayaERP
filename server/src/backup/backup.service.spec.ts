import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import { BackupService, DEFAULT_BACKUP_CONFIG } from './backup.service';

describe('BackupService security hardening', () => {
  let service: BackupService;

  beforeEach(() => {
    service = new BackupService();
  });

  it('should reject sibling prefix paths like /backups_evil via validatePath', async () => {
    await expect(
      service.setConfig({ autoBackupPath: '/backups_evil' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.setConfig({ autoBackupPath: '/etc/passwd' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.setConfig({ autoBackupPath: '/backups/../../etc/shadow' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('should accept subdirectories cleanly inside /backups', () => {
    const validatePath = Reflect.get(service, 'validatePath') as (
      targetPath: string,
    ) => string;

    expect(validatePath.call(service, '/backups')).toBe(
      path.resolve('/backups'),
    );
    expect(validatePath.call(service, '/backups/daily')).toBe(
      path.resolve('/backups/daily'),
    );
  });
});

describe('BackupService worker availability', () => {
  let service: BackupService;
  let dir: string;
  let heartbeatFile: string;
  let statusFile: string;
  let triggerBackupFile: string;
  let triggerRestoreFile: string;
  let triggerVerifyFile: string;
  let configFile: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'saraya-backup-status-'));
    heartbeatFile = path.join(dir, 'worker_heartbeat');
    statusFile = path.join(dir, 'worker_status.json');
    triggerBackupFile = path.join(dir, 'trigger_backup');
    triggerRestoreFile = path.join(dir, 'trigger_restore');
    triggerVerifyFile = path.join(dir, 'trigger_verify');
    configFile = path.join(dir, 'backup_config.json');
    service = Object.assign(new BackupService(), {
      defaultBackupDir: dir,
      ALLOWED_BASE_PATHS: [dir],
      heartbeatFile,
      statusFile,
      triggerBackupFile,
      triggerRestoreFile,
      triggerVerifyFile,
      configFile,
    });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('refuses to queue either operation when the idle status outlives the heartbeat', async () => {
    await writeFile(statusFile, '{"status":"idle"}');
    const old = new Date(Date.now() - 30_000);
    await writeFile(heartbeatFile, '');
    await utimes(heartbeatFile, old, old);

    await expect(service.getStatus()).resolves.toEqual({ status: 'unknown' });
    await expect(service.createBackup()).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(service.restoreBackup('archive.sql.gz')).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(readFile(triggerBackupFile)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(readFile(triggerRestoreFile)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('reports unavailable when the heartbeat is missing or status is invalid', async () => {
    await writeFile(statusFile, '{"status":"idle"}');
    await expect(service.getStatus()).resolves.toEqual({ status: 'unknown' });
    await writeFile(heartbeatFile, '');
    await writeFile(statusFile, '{');
    await expect(service.getStatus()).resolves.toEqual({ status: 'unknown' });
  });

  it('reports busy while the heartbeat is fresh and accepts new requests when idle again', async () => {
    await writeFile(heartbeatFile, '');
    await writeFile(statusFile, '{"status":"busy","operation":"backup"}');
    await expect(service.getStatus()).resolves.toMatchObject({
      status: 'busy',
    });
    await expect(service.createBackup()).rejects.toThrow(ConflictException);
    await writeFile(statusFile, '{"status":"idle","lastResult":"success"}');
    await expect(service.getStatus()).resolves.toMatchObject({
      lastResult: 'success',
    });
    await service.createBackup();
    await expect(readFile(triggerBackupFile, 'utf8')).resolves.toContain(
      `"primaryPath":${JSON.stringify(path.resolve(dir))}`,
    );
  });
});

describe('BackupService enterprise scheduling, retention, verification & observability', () => {
  let service: BackupService;
  let dir: string;
  let heartbeatFile: string;
  let statusFile: string;
  let triggerBackupFile: string;
  let triggerRestoreFile: string;
  let triggerVerifyFile: string;
  let configFile: string;
  let historyFile: string;
  let verifyResultsFile: string;
  let scheduleCheckpointFile: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'saraya-backup-ent-'));
    heartbeatFile = path.join(dir, 'worker_heartbeat');
    statusFile = path.join(dir, 'worker_status.json');
    triggerBackupFile = path.join(dir, 'trigger_backup');
    triggerRestoreFile = path.join(dir, 'trigger_restore');
    triggerVerifyFile = path.join(dir, 'trigger_verify');
    configFile = path.join(dir, 'backup_config.json');
    historyFile = path.join(dir, 'backup_history.jsonl');
    verifyResultsFile = path.join(dir, 'verify_results.json');
    scheduleCheckpointFile = path.join(dir, 'schedule_checkpoint.json');
    service = Object.assign(new BackupService(), {
      defaultBackupDir: dir,
      ALLOWED_BASE_PATHS: [dir],
      heartbeatFile,
      statusFile,
      triggerBackupFile,
      triggerRestoreFile,
      triggerVerifyFile,
      configFile,
      historyFile,
      verifyResultsFile,
      scheduleCheckpointFile,
    });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('merges legacy 3-field config cleanly and validates bounds & timezone', async () => {
    await writeFile(
      configFile,
      JSON.stringify({
        autoBackupPath: dir,
        secondaryPath: null,
        dualBackupEnabled: false,
      }),
    );
    const loaded = await service.getConfig();
    expect(loaded.retentionDays).toBe(30);
    expect(loaded.minBackupCount).toBe(3);

    await expect(
      service.setConfig({ timezone: 'Invalid/Zone_XYZ' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.setConfig({
        retentionPolicyMode: 'COUNT',
        maxBackupCount: 2,
        minBackupCount: 5,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.setConfig({
        scheduleFrequency: 'TWICE_DAILY',
        scheduleTime: '02:00',
        scheduleSecondaryTime: '02:00',
      }),
    ).rejects.toThrow(BadRequestException);

    const saved = await service.setConfig({
      autoBackupPath: dir,
      scheduleFrequency: 'TWICE_DAILY',
      scheduleTime: '02:00',
      scheduleSecondaryTime: '14:00',
      retentionDays: 45,
      maxBackupCount: 20,
      minBackupCount: 3,
      rpoTargetHours: 12,
      rtoTargetMinutes: 60,
    });
    expect(saved.retentionDays).toBe(45);
    expect(saved.rpoTargetHours).toBe(12);
  });

  it('computes schedule slots across DAILY, TWICE_DAILY, WEEKLY, and CUSTOM_HOURS and avoids duplicate triggers', async () => {
    const daily = {
      ...DEFAULT_BACKUP_CONFIG,
      autoBackupPath: dir,
      timezone: 'UTC',
      scheduleTime: '02:00',
    };
    expect(
      service.computeScheduleSlot(daily, new Date('2026-12-01T02:05:00Z')),
    ).toBe('daily:2026-12-01@02:00');
    expect(
      service.computeScheduleSlot(daily, new Date('2026-12-01T01:55:00Z')),
    ).toBe('daily:2026-11-30@02:00');

    const twice = {
      ...daily,
      scheduleFrequency: 'TWICE_DAILY' as const,
      scheduleSecondaryTime: '14:00',
    };
    expect(
      service.computeScheduleSlot(twice, new Date('2026-12-01T15:00:00Z')),
    ).toBe('twice:2026-12-01@14:00');

    const weekly = {
      ...daily,
      scheduleFrequency: 'WEEKLY' as const,
      scheduleDayOfWeek: 2, // Tuesday 2026-12-01
    };
    expect(
      service.computeScheduleSlot(weekly, new Date('2026-12-01T03:00:00Z')),
    ).toBe('weekly:2026-12-01@02:00');

    await writeFile(heartbeatFile, '');
    await writeFile(statusFile, '{"status":"idle"}');
    await service.setConfig({
      autoBackupPath: dir,
      scheduleFrequency: 'CUSTOM_HOURS',
      scheduleIntervalHours: 6,
    });
    await service.handleScheduledBackupTick();
    const firstTrigger = await readFile(triggerBackupFile, 'utf8');
    expect(firstTrigger).toContain('"verifyAfterBackup":true');

    // Clear trigger file and tick again in same 6h window: checkpoint must prevent duplicate run
    await rm(triggerBackupFile, { force: true });
    await service.handleScheduledBackupTick();
    await expect(readFile(triggerBackupFile)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('prunes backups respecting minBackupCount safety floor and removes paired sidecars', async () => {
    await service.setConfig({
      autoBackupPath: dir,
      retentionPolicyMode: 'DAYS',
      retentionDays: 1,
      maxBackupCount: 10,
      minBackupCount: 3,
    });

    const stamps = [
      '2026-11-01_01-00-00',
      '2026-11-02_02-00-00',
      '2026-11-03_03-00-00',
      '2026-11-04_04-00-00',
      '2026-11-05_05-00-00',
    ];
    for (let i = 0; i < stamps.length; i++) {
      const s = stamps[i];
      const dbFile = path.join(dir, `saraya_backup_${s}.sql.gz`);
      const dbSha = `${dbFile}.sha256`;
      const upFile = path.join(dir, `saraya_uploads_${s}.tar.gz`);
      const upSha = `${upFile}.sha256`;
      await writeFile(dbFile, `db-${i}`);
      await writeFile(dbSha, `${'a'.repeat(64)}  saraya_backup_${s}.sql.gz`);
      await writeFile(upFile, `up-${i}`);
      await writeFile(upSha, `${'b'.repeat(64)}  saraya_uploads_${s}.tar.gz`);
      // Make all 5 archives older than retentionDays (1 day)
      const mtime = new Date(Date.now() - (10 - i) * 86_400_000);
      await utimes(dbFile, mtime, mtime);
    }

    const dry = await service.pruneBackups({ dryRun: true });
    expect(dry.totalCount).toBe(5);
    // All 5 are expired by age, yet minBackupCount=3 protects newest 3 -> only 2 candidates!
    expect(dry.candidates).toHaveLength(2);
    expect(dry.keptCount).toBe(3);

    const exec = await service.pruneBackups({ dryRun: false });
    expect(exec.deletedCount).toBe(2);
    // Verify oldest two sets (including uploads + sha256) were removed and newest 3 kept
    await expect(
      readFile(path.join(dir, `saraya_uploads_${stamps[0]}.tar.gz`)),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(
      readFile(path.join(dir, `saraya_backup_${stamps[2]}.sql.gz`), 'utf8'),
    ).resolves.toBe('db-2');
  });

  it('queues verify, validates restore confirmation, streams download, and reports observability metrics', async () => {
    const filename = 'saraya_backup_2026-12-01_10-00-00.sql.gz';
    const filePath = path.join(dir, filename);
    await writeFile(filePath, 'synthetic-gz');
    await writeFile(`${filePath}.sha256`, `${'c'.repeat(64)}  ${filename}`);
    await writeFile(heartbeatFile, '');
    await writeFile(
      statusFile,
      JSON.stringify({
        status: 'idle',
        lastOperation: 'backup',
        lastResult: 'error',
        lastBackupResult: 'error',
      }),
    );

    await service.verifyBackup(filename, dir);
    await expect(readFile(triggerVerifyFile, 'utf8')).resolves.toContain(
      filename,
    );

    await expect(
      service.restoreBackup(filename, { storagePath: dir, confirmText: 'NO' }),
    ).rejects.toThrow(BadRequestException);

    await service.restoreBackup(filename, {
      storagePath: dir,
      confirmText: 'RESTORE',
      preRestoreBackup: true,
    });
    const restoreTrigger = JSON.parse(
      await readFile(triggerRestoreFile, 'utf8'),
    ) as { filePath: string; preRestoreBackup: boolean };
    expect(restoreTrigger.filePath).toBe(
      path.join(path.resolve(dir), filename),
    );
    expect(restoreTrigger.preRestoreBackup).toBe(true);

    const { stream } = await service.getBackupDownloadStream(filename, dir);
    expect(stream).toBeInstanceOf(StreamableFile);
    await expect(
      service.getBackupDownloadStream(
        'saraya_backup_2026-12-01_99-99-99.sql.gz',
        dir,
      ),
    ).rejects.toThrow(NotFoundException);

    const metrics = await service.getObservabilityMetrics();
    expect(metrics.workerUp).toBe(1);
    expect(metrics.lastResultOk).toBe(0);
    expect(metrics.backupCount).toBe(1);
    expect(metrics.rpoCompliant).toBe(1);

    const oldTime = new Date(Date.now() - 48 * 3_600_000);
    await utimes(filePath, oldTime, oldTime);
    const staleMetrics = await service.getObservabilityMetrics();
    expect(staleMetrics.rpoCompliant).toBe(0);

    const summary = await service.getHealthSummary();
    expect(summary.rpoCompliant).toBe(false);
    expect(summary.lastBackupResult).toBe('error');
    expect(summary.offsiteBackup.configured).toBe(false);
    expect(metrics.offsiteConfigured).toBe(0);
    expect(metrics.offsiteLastResultOk).toBe(1);
    expect(metrics.offsiteLatestAgeSeconds).toBe(-1);
    expect(metrics.offsiteRpoCompliant).toBe(1);
  });

  it('tracks offsite encrypted backup sync health, failure preservation, RPO staleness, and OFFSITE_BACKUP_EXPECTED', async () => {
    const prevExpected = process.env.OFFSITE_BACKUP_EXPECTED;
    const receiptFile = path.join(dir, 'last-offsite-sync.json');

    try {
      // 1) Missing receipt when OFFSITE_BACKUP_EXPECTED=true fails closed
      process.env.OFFSITE_BACKUP_EXPECTED = 'true';
      const missingMetrics = await service.getObservabilityMetrics();
      expect(missingMetrics.offsiteConfigured).toBe(1);
      expect(missingMetrics.offsiteLastResultOk).toBe(0);
      expect(missingMetrics.offsiteLatestAgeSeconds).toBe(-1);
      expect(missingMetrics.offsiteRpoCompliant).toBe(0);
      const missingSummary = await service.getHealthSummary();
      expect(missingSummary.offsiteBackup.status).toBe('error');
      expect(missingSummary.offsiteBackup.errorMessage).toContain('Missing');

      // 2) Healthy fresh receipt within RPO
      delete process.env.OFFSITE_BACKUP_EXPECTED;
      const freshIso = new Date().toISOString();
      await writeFile(
        receiptFile,
        JSON.stringify({
          status: 'ok',
          transport: 'rclone',
          stamp: '2026-12-24_03-15-00',
          timestamp: freshIso,
          lastAttemptTimestamp: freshIso,
          lastSuccessTimestamp: freshIso,
          includesUploads: true,
          encryptedArtifact: 'saraya_offsite_2026-12-24_03-15-00.tar.enc',
          encryptedSha256: 'd'.repeat(64),
          errorMessage: null,
        }),
      );
      const okMetrics = await service.getObservabilityMetrics();
      expect(okMetrics.offsiteConfigured).toBe(1);
      expect(okMetrics.offsiteLastResultOk).toBe(1);
      expect(okMetrics.offsiteRpoCompliant).toBe(1);
      expect(okMetrics.offsiteLatestAgeSeconds).toBeGreaterThanOrEqual(0);

      // 3) Failed latest attempt while prior success is still within RPO
      await writeFile(
        receiptFile,
        JSON.stringify({
          status: 'error',
          transport: 'rclone',
          stamp: '2026-12-24_03-15-00',
          timestamp: new Date().toISOString(),
          lastAttemptTimestamp: new Date().toISOString(),
          lastSuccessTimestamp: freshIso,
          includesUploads: true,
          errorMessage: 'Network timeout',
        }),
      );
      const errMetrics = await service.getObservabilityMetrics();
      expect(errMetrics.offsiteConfigured).toBe(1);
      expect(errMetrics.offsiteLastResultOk).toBe(0);
      expect(errMetrics.offsiteRpoCompliant).toBe(1);
      const errSummary = await service.getHealthSummary();
      expect(errSummary.offsiteBackup.errorMessage).toBe('Network timeout');
      expect(errSummary.offsiteBackup.lastSuccessAt).toBe(freshIso);

      // 4) Stale receipt older than 24h default RPO
      const staleIso = new Date(Date.now() - 36 * 3_600_000).toISOString();
      await writeFile(
        receiptFile,
        JSON.stringify({
          status: 'ok',
          transport: 'ssh',
          timestamp: staleIso,
          lastSuccessTimestamp: staleIso,
        }),
      );
      const staleOffsite = await service.getObservabilityMetrics();
      expect(staleOffsite.offsiteConfigured).toBe(1);
      expect(staleOffsite.offsiteLastResultOk).toBe(1);
      expect(staleOffsite.offsiteRpoCompliant).toBe(0);
    } finally {
      if (prevExpected === undefined)
        delete process.env.OFFSITE_BACKUP_EXPECTED;
      else process.env.OFFSITE_BACKUP_EXPECTED = prevExpected;
    }
  });
});
