import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, utimes, writeFile, readFile } from 'node:fs/promises';
import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { BackupService } from './backup.service';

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

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'saraya-backup-status-'));
    heartbeatFile = path.join(dir, 'worker_heartbeat');
    statusFile = path.join(dir, 'worker_status.json');
    triggerBackupFile = path.join(dir, 'trigger_backup');
    triggerRestoreFile = path.join(dir, 'trigger_restore');
    service = Object.assign(new BackupService(), {
      heartbeatFile,
      statusFile,
      triggerBackupFile,
      triggerRestoreFile,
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
      '"primaryPath":"/backups"',
    );
  });
});
