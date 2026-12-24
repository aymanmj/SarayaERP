import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createReadStream } from 'node:fs';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { execFileSync } from 'child_process';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../audit/siem.logger';
import type {
  RetentionPolicyMode,
  ScheduleFrequency,
  UpdateBackupConfigDto,
} from './dto/backup.dto';

const readdir = promisify(fs.readdir);
const stat = promisify(fs.stat);
const unlink = promisify(fs.unlink);
const writeFile = promisify(fs.writeFile);
const readFile = promisify(fs.readFile);
const rename = promisify(fs.rename);

const WORKER_HEARTBEAT_MAX_AGE_MS = 20_000;
const BACKUP_STAMP_RE =
  /^saraya_backup_(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})\.sql\.gz$/;
const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export interface BackupVerificationInfo {
  status: 'passed' | 'failed';
  verifiedAt: string;
  sha256?: string;
  message?: string;
}

export interface BackupFile {
  filename: string;
  size: number;
  createdAt: Date;
  storagePath: string;
  sha256?: string | null;
  hasSha256File?: boolean;
  hasUploadsArchive?: boolean;
  uploadsFilename?: string | null;
  uploadsSize?: number | null;
  lastVerification?: BackupVerificationInfo | null;
}

export interface StoragePath {
  path: string;
  label: string;
  type: 'default' | 'usb' | 'disk' | 'network' | 'custom';
  totalSpace: number;
  freeSpace: number;
  usedPercent: number;
  isWritable: boolean;
  backupCount: number;
}

export interface BackupConfig {
  autoBackupEnabled: boolean;
  scheduleFrequency: ScheduleFrequency;
  scheduleTime: string;
  scheduleSecondaryTime: string | null;
  scheduleDayOfWeek: number;
  scheduleIntervalHours: number;
  timezone: string;
  retentionDays: number;
  maxBackupCount: number;
  minBackupCount: number;
  retentionPolicyMode: RetentionPolicyMode;
  rpoTargetHours: number;
  rtoTargetMinutes: number;
  verifyAfterBackup: boolean;
  includeUploads: boolean;
  preRestoreSafetyBackup: boolean;
  autoBackupPath: string;
  secondaryPath: string | null;
  dualBackupEnabled: boolean;
}

export interface BackupHistoryEntry {
  timestamp: string;
  operation: string;
  status: string;
  filename: string;
  targetPath: string;
  durationSec: number;
  message: string;
}

export interface PruneCandidate {
  filename: string;
  storagePath: string;
  size: number;
  uploadsSize: number;
  createdAt: string;
  reasons: ('AGE' | 'COUNT')[];
}

export interface PruneResult {
  dryRun: boolean;
  totalCount: number;
  keptCount: number;
  deletedCount: number;
  reclaimedBytes: number;
  minBackupCount: number;
  candidates: PruneCandidate[];
}

export interface OffsiteBackupStatus {
  configured: boolean;
  status: 'ok' | 'error' | 'unknown';
  transport: string | null;
  stamp: string | null;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  ageSeconds: number;
  rpoCompliant: boolean;
  includesUploads: boolean;
  encryptedArtifact: string | null;
  encryptedSha256: string | null;
  errorMessage: string | null;
}

export interface BackupHealthSummary {
  workerStatus: string;
  workerHealthy: boolean;
  heartbeatAgeMs: number | null;
  lastBackupResult: string | null;
  latestBackupAt: string | null;
  latestBackupFilename: string | null;
  latestBackupAgeHours: number | null;
  latestBackupSize: number | null;
  rpoTargetHours: number;
  rpoCompliant: boolean;
  rtoTargetMinutes: number;
  autoBackupEnabled: boolean;
  nextScheduledRunAt: string | null;
  totalBackupsCount: number;
  totalBackupsBytes: number;
  retentionPolicy: {
    mode: RetentionPolicyMode;
    retentionDays: number;
    maxBackupCount: number;
    minBackupCount: number;
  };
  offsiteBackup: OffsiteBackupStatus;
}

export interface BackupObservabilityMetrics {
  workerUp: 0 | 1;
  lastResultOk: 0 | 1;
  lastSuccessTimestampSec: number;
  latestAgeSeconds: number;
  rpoCompliant: 0 | 1;
  backupCount: number;
  offsiteConfigured: 0 | 1;
  offsiteLastResultOk: 0 | 1;
  offsiteLatestAgeSeconds: number;
  offsiteRpoCompliant: 0 | 1;
}

export const DEFAULT_BACKUP_CONFIG: BackupConfig = {
  autoBackupEnabled: true,
  scheduleFrequency: 'DAILY',
  scheduleTime: '02:00',
  scheduleSecondaryTime: '14:00',
  scheduleDayOfWeek: 0,
  scheduleIntervalHours: 12,
  timezone: 'Africa/Tripoli',
  retentionDays: 30,
  maxBackupCount: 30,
  minBackupCount: 3,
  retentionPolicyMode: 'BOTH',
  rpoTargetHours: 24,
  rtoTargetMinutes: 120,
  verifyAfterBackup: true,
  includeUploads: true,
  preRestoreSafetyBackup: true,
  autoBackupPath: '/backups',
  secondaryPath: null,
  dualBackupEnabled: false,
};

function getLocalParts(
  date: Date,
  timeZone: string,
): {
  dateKey: string;
  hour: number;
  minute: number;
  clock: string;
  dayOfWeek: number;
} {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  const pick = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? '';
  const year = pick('year');
  const month = pick('month');
  const day = pick('day');
  const hourNum = Number(pick('hour')) % 24;
  const minuteNum = Number(pick('minute'));
  const weekday = pick('weekday');
  return {
    dateKey: `${year}-${month}-${day}`,
    hour: hourNum,
    minute: minuteNum,
    clock: `${String(hourNum).padStart(2, '0')}:${String(minuteNum).padStart(2, '0')}`,
    dayOfWeek: WEEKDAY_INDEX[weekday] ?? 0,
  };
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

@Injectable()
export class BackupService implements OnModuleInit {
  private readonly logger = new Logger(BackupService.name);
  private readonly defaultBackupDir = '/backups';
  private readonly triggerBackupFile = path.join(
    this.defaultBackupDir,
    'trigger_backup',
  );
  private readonly triggerRestoreFile = path.join(
    this.defaultBackupDir,
    'trigger_restore',
  );
  private readonly triggerVerifyFile = path.join(
    this.defaultBackupDir,
    'trigger_verify',
  );
  private readonly statusFile = path.join(
    this.defaultBackupDir,
    'worker_status.json',
  );
  private readonly heartbeatFile = path.join(
    this.defaultBackupDir,
    'worker_heartbeat',
  );
  private readonly configFile = path.join(
    this.defaultBackupDir,
    'backup_config.json',
  );
  private readonly historyFile = path.join(
    this.defaultBackupDir,
    'backup_history.jsonl',
  );
  private readonly verifyResultsFile = path.join(
    this.defaultBackupDir,
    'verify_results.json',
  );
  private readonly scheduleCheckpointFile = path.join(
    this.defaultBackupDir,
    'schedule_checkpoint.json',
  );

  /** المسارات المسموح بها للنسخ الاحتياطي */
  private readonly ALLOWED_BASE_PATHS = ['/backups', '/mnt', '/media'];

  /** مسارات النظام المحظورة */
  private readonly BLOCKED_PATHS = [
    '/',
    '/etc',
    '/var',
    '/usr',
    '/bin',
    '/sbin',
    '/proc',
    '/sys',
    '/dev',
    '/root',
    '/boot',
    '/tmp',
  ];

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  onModuleInit() {
    this.ensureDir(this.defaultBackupDir);
  }

  private ensureDir(dir: string) {
    if (!fs.existsSync(dir)) {
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch (e) {
        this.logger.error(`فشل إنشاء المجلد: ${dir}`, e);
      }
    }
  }

  private async writeJsonAtomic(
    filePath: string,
    data: unknown,
  ): Promise<void> {
    const dir = path.dirname(filePath);
    const draft = path.join(
      dir,
      `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`,
    );
    await writeFile(draft, JSON.stringify(data, null, 2), 'utf8');
    await rename(draft, filePath);
  }

  private async logBackupAudit(
    user: JwtPayload | undefined,
    action: string,
    details: Prisma.InputJsonValue,
  ): Promise<void> {
    if (!this.prisma || !user?.sub) return;
    try {
      const audit = await this.prisma.$transaction((tx) =>
        appendChainedAuditInTransaction(tx, {
          hospitalId: user.hospitalId ?? null,
          userId: user.sub,
          action,
          entity: 'SystemBackup',
          details,
        }),
      );
      publishCommittedCriticalAudit(audit);
    } catch (e) {
      this.logger.warn(
        `تعذر تسجيل أثر التدقيق للعملية ${action}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  // ==========================================
  // التحقق من المسارات (أمان)
  // ==========================================

  private validatePath(targetPath: string): string {
    const resolved = path.resolve(targetPath);

    if (this.BLOCKED_PATHS.includes(resolved)) {
      throw new BadRequestException(
        `المسار "${resolved}" محظور — لا يمكن النسخ إلى مسارات النظام`,
      );
    }

    const isAllowed = this.ALLOWED_BASE_PATHS.some((base) => {
      const normalizedBase = path.resolve(base);
      return (
        resolved === normalizedBase ||
        resolved.startsWith(normalizedBase + path.sep)
      );
    });
    if (!isAllowed) {
      throw new BadRequestException(
        `المسار "${resolved}" غير مسموح. المسارات المسموحة: ${this.ALLOWED_BASE_PATHS.join(', ')}`,
      );
    }

    return resolved;
  }

  // ==========================================
  // اكتشاف أماكن التخزين
  // ==========================================

  async listStoragePaths(): Promise<StoragePath[]> {
    const paths: StoragePath[] = [];

    paths.push(
      await this.getStorageInfo(
        this.defaultBackupDir,
        'المسار الافتراضي',
        'default',
      ),
    );

    for (const baseDir of ['/mnt', '/media']) {
      try {
        if (!fs.existsSync(baseDir)) continue;

        const entries = await readdir(baseDir);
        for (const entry of entries) {
          const fullPath = path.join(baseDir, entry);
          try {
            const stats = await stat(fullPath);
            if (!stats.isDirectory()) continue;

            const type = this.detectStorageType(fullPath);
            const label = this.generateLabel(entry, type);
            paths.push(await this.getStorageInfo(fullPath, label, type));
          } catch {
            // تجاهل المسارات التي لا يمكن الوصول إليها
          }
        }
      } catch {
        // baseDir غير موجود أو لا يمكن الوصول إليه
      }
    }

    return paths;
  }

  private async getStorageInfo(
    dirPath: string,
    label: string,
    type: StoragePath['type'],
  ): Promise<StoragePath> {
    let totalSpace = 0;
    let freeSpace = 0;
    let usedPercent = 0;
    let isWritable = false;
    let backupCount = 0;

    try {
      const dfRaw = execFileSync('df', ['-B1', dirPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const dfLines = dfRaw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const dfOutput = dfLines[dfLines.length - 1] || '';
      const parts = dfOutput.split(/\s+/);
      if (parts.length >= 5) {
        totalSpace = parseInt(parts[1]) || 0;
        freeSpace = parseInt(parts[3]) || 0;
        usedPercent = parseInt(parts[4]?.replace('%', '')) || 0;
      }
    } catch {
      // في حالة فشل df (مثلاً على Windows أثناء التطوير)
    }

    try {
      const testFile = path.join(dirPath, '.saraya_write_test');
      fs.writeFileSync(testFile, 'test');
      fs.unlinkSync(testFile);
      isWritable = true;
    } catch {
      isWritable = false;
    }

    try {
      if (fs.existsSync(dirPath)) {
        const files = await readdir(dirPath);
        backupCount = files.filter((f) => BACKUP_STAMP_RE.test(f)).length;
      }
    } catch {
      backupCount = 0;
    }

    return {
      path: dirPath,
      label,
      type,
      totalSpace,
      freeSpace,
      usedPercent,
      isWritable,
      backupCount,
    };
  }

  private detectStorageType(mountPath: string): StoragePath['type'] {
    try {
      const mounts = fs.readFileSync('/proc/mounts', 'utf8');
      const line = mounts.split('\n').find((l) => l.includes(mountPath));
      if (line) {
        const fsType = line.split(/\s+/)[2] || '';
        if (['vfat', 'exfat', 'ntfs', 'fuseblk'].includes(fsType)) return 'usb';
        if (['nfs', 'cifs', 'smbfs', 'nfs4'].includes(fsType)) return 'network';
        if (['ext4', 'xfs', 'btrfs'].includes(fsType)) return 'disk';
      }
    } catch {
      // /proc/mounts غير متوفر
    }

    if (mountPath.startsWith('/media/')) return 'usb';
    if (mountPath.startsWith('/mnt/')) return 'disk';
    return 'custom';
  }

  private generateLabel(name: string, type: StoragePath['type']): string {
    const icons: Record<string, string> = {
      usb: '🔌 USB',
      disk: '💾 قرص',
      network: '🌐 شبكة',
      custom: '📁 مخصص',
    };
    const prefix = icons[type] || '📁';
    return `${prefix}: ${name}`;
  }

  // ==========================================
  // إعدادات النسخ الاحتياطي والجدولة والاحتفاظ
  // ==========================================

  async getConfig(): Promise<BackupConfig> {
    try {
      if (fs.existsSync(this.configFile)) {
        const content = await readFile(this.configFile, 'utf8');
        const parsed = JSON.parse(content) as Partial<BackupConfig>;
        return {
          ...DEFAULT_BACKUP_CONFIG,
          ...parsed,
          autoBackupPath: parsed.autoBackupPath || this.defaultBackupDir,
          secondaryPath: parsed.secondaryPath || null,
          dualBackupEnabled: parsed.dualBackupEnabled ?? false,
        };
      }
    } catch {
      this.logger.warn('فشل قراءة ملف الإعدادات، سيتم استخدام الافتراضي');
    }
    return {
      ...DEFAULT_BACKUP_CONFIG,
      autoBackupPath: this.defaultBackupDir,
    };
  }

  private validateConfigUpdate(merged: BackupConfig): void {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: merged.timezone }).format(
        new Date(),
      );
    } catch {
      throw new BadRequestException(
        `المنطقة الزمنية غير صالحة: ${merged.timezone}`,
      );
    }

    const timeRe = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if (!timeRe.test(merged.scheduleTime)) {
      throw new BadRequestException(
        'وقت الجدولة يجب أن يكون بصيغة HH:mm (مثال 02:00)',
      );
    }
    if (merged.scheduleFrequency === 'TWICE_DAILY') {
      if (
        !merged.scheduleSecondaryTime ||
        !timeRe.test(merged.scheduleSecondaryTime)
      ) {
        throw new BadRequestException(
          'النسخ مرتين يومياً يتطلب وقتاً ثانوياً صالحاً بصيغة HH:mm',
        );
      }
      if (merged.scheduleSecondaryTime === merged.scheduleTime) {
        throw new BadRequestException(
          'يجب أن يختلف الوقت الثانوي عن الوقت الأساسي عند تفعيل النسخ مرتين يومياً',
        );
      }
    } else if (
      merged.scheduleSecondaryTime !== null &&
      !timeRe.test(merged.scheduleSecondaryTime)
    ) {
      throw new BadRequestException('الوقت الثانوي للجدولة غير صالح');
    }

    if (
      !Number.isInteger(merged.scheduleDayOfWeek) ||
      merged.scheduleDayOfWeek < 0 ||
      merged.scheduleDayOfWeek > 6
    ) {
      throw new BadRequestException(
        'يوم الأسبوع للجدولة يجب أن يكون بين 0 و 6',
      );
    }
    if (
      !Number.isInteger(merged.scheduleIntervalHours) ||
      merged.scheduleIntervalHours < 1 ||
      merged.scheduleIntervalHours > 24
    ) {
      throw new BadRequestException(
        'الفاصل الزمني يجب أن يكون بين 1 و 24 ساعة',
      );
    }
    if (
      !Number.isInteger(merged.retentionDays) ||
      merged.retentionDays < 1 ||
      merged.retentionDays > 3650
    ) {
      throw new BadRequestException(
        'مدة الاحتفاظ يجب أن تكون بين 1 و 3650 يوماً',
      );
    }
    if (
      !Number.isInteger(merged.maxBackupCount) ||
      merged.maxBackupCount < 1 ||
      merged.maxBackupCount > 500
    ) {
      throw new BadRequestException(
        'الحد الأقصى للنسخ يجب أن يكون بين 1 و 500',
      );
    }
    if (
      !Number.isInteger(merged.minBackupCount) ||
      merged.minBackupCount < 1 ||
      merged.minBackupCount > 50
    ) {
      throw new BadRequestException('الحد الأدنى للنسخ يجب أن يكون بين 1 و 50');
    }
    if (
      (merged.retentionPolicyMode === 'COUNT' ||
        merged.retentionPolicyMode === 'BOTH') &&
      merged.minBackupCount > merged.maxBackupCount
    ) {
      throw new BadRequestException(
        'الحد الأدنى للنسخ المحفوظة لا يمكن أن يتجاوز الحد الأقصى',
      );
    }
    if (
      !Number.isInteger(merged.rpoTargetHours) ||
      merged.rpoTargetHours < 1 ||
      merged.rpoTargetHours > 168
    ) {
      throw new BadRequestException(
        'هدف نقطة الاستعادة (RPO) يجب أن يكون بين 1 و 168 ساعة',
      );
    }
    if (
      !Number.isInteger(merged.rtoTargetMinutes) ||
      merged.rtoTargetMinutes < 5 ||
      merged.rtoTargetMinutes > 1440
    ) {
      throw new BadRequestException(
        'هدف زمن التعافي (RTO) يجب أن يكون بين 5 و 1440 دقيقة',
      );
    }
  }

  async setConfig(
    update: UpdateBackupConfigDto,
    user?: JwtPayload,
  ): Promise<BackupConfig> {
    const current = await this.getConfig();

    const primaryPath = update.autoBackupPath ?? current.autoBackupPath;
    const validatedPrimary = this.validatePath(primaryPath);
    this.assertWritable(validatedPrimary);

    let validatedSecondary: string | null = null;
    if (update.secondaryPath !== undefined) {
      if (update.secondaryPath) {
        validatedSecondary = this.validatePath(update.secondaryPath);
        this.assertWritable(validatedSecondary);
      } else {
        validatedSecondary = null;
      }
    } else {
      validatedSecondary = current.secondaryPath;
    }

    const config: BackupConfig = {
      autoBackupEnabled: update.autoBackupEnabled ?? current.autoBackupEnabled,
      scheduleFrequency: update.scheduleFrequency ?? current.scheduleFrequency,
      scheduleTime: update.scheduleTime ?? current.scheduleTime,
      scheduleSecondaryTime:
        update.scheduleSecondaryTime !== undefined
          ? update.scheduleSecondaryTime
          : current.scheduleSecondaryTime,
      scheduleDayOfWeek: update.scheduleDayOfWeek ?? current.scheduleDayOfWeek,
      scheduleIntervalHours:
        update.scheduleIntervalHours ?? current.scheduleIntervalHours,
      timezone: update.timezone ?? current.timezone,
      retentionDays: update.retentionDays ?? current.retentionDays,
      maxBackupCount: update.maxBackupCount ?? current.maxBackupCount,
      minBackupCount: update.minBackupCount ?? current.minBackupCount,
      retentionPolicyMode:
        update.retentionPolicyMode ?? current.retentionPolicyMode,
      rpoTargetHours: update.rpoTargetHours ?? current.rpoTargetHours,
      rtoTargetMinutes: update.rtoTargetMinutes ?? current.rtoTargetMinutes,
      verifyAfterBackup: update.verifyAfterBackup ?? current.verifyAfterBackup,
      includeUploads: update.includeUploads ?? current.includeUploads,
      preRestoreSafetyBackup:
        update.preRestoreSafetyBackup ?? current.preRestoreSafetyBackup,
      autoBackupPath: validatedPrimary,
      secondaryPath: validatedSecondary,
      dualBackupEnabled: update.dualBackupEnabled ?? current.dualBackupEnabled,
    };

    this.validateConfigUpdate(config);
    await this.writeJsonAtomic(this.configFile, config);
    this.logger.log(
      `تم تحديث إعدادات النسخ الاحتياطي: ${JSON.stringify(config)}`,
    );
    await this.logBackupAudit(user, 'BACKUP_CONFIG_UPDATED', {
      autoBackupEnabled: config.autoBackupEnabled,
      scheduleFrequency: config.scheduleFrequency,
      scheduleTime: config.scheduleTime,
      retentionPolicyMode: config.retentionPolicyMode,
      retentionDays: config.retentionDays,
      maxBackupCount: config.maxBackupCount,
      minBackupCount: config.minBackupCount,
      rpoTargetHours: config.rpoTargetHours,
      rtoTargetMinutes: config.rtoTargetMinutes,
    });
    return config;
  }

  async setAutoBackupPath(newPath: string, user?: JwtPayload) {
    return this.setConfig({ autoBackupPath: newPath }, user);
  }

  private assertWritable(dirPath: string): void {
    if (!fs.existsSync(dirPath)) {
      throw new BadRequestException(`المسار "${dirPath}" غير موجود`);
    }
    try {
      const testFile = path.join(dirPath, '.saraya_write_test');
      fs.writeFileSync(testFile, 'test');
      fs.unlinkSync(testFile);
    } catch {
      throw new BadRequestException(`المسار "${dirPath}" غير قابل للكتابة`);
    }
  }

  // ==========================================
  // قائمة النسخ الاحتياطية ونتائج الفحص
  // ==========================================

  private async readVerifyResults(): Promise<
    Record<string, BackupVerificationInfo>
  > {
    try {
      if (!fs.existsSync(this.verifyResultsFile)) return {};
      const content = await readFile(this.verifyResultsFile, 'utf8');
      const parsed = JSON.parse(content) as Record<
        string,
        BackupVerificationInfo
      >;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private async readSha256Sidecar(filePath: string): Promise<string | null> {
    const shaPath = `${filePath}.sha256`;
    try {
      if (!fs.existsSync(shaPath)) return null;
      const content = await readFile(shaPath, 'utf8');
      const token = content.trim().split(/\s+/)[0];
      return token && /^[a-f0-9]{64}$/i.test(token) ? token : null;
    } catch {
      return null;
    }
  }

  async getBackups(searchPath?: string): Promise<BackupFile[]> {
    const allBackups: BackupFile[] = [];
    const verifyResults = await this.readVerifyResults();

    if (searchPath) {
      const validated = this.validatePath(searchPath);
      const files = await this.scanDirForBackups(validated, verifyResults);
      allBackups.push(...files);
    } else {
      const defaultFiles = await this.scanDirForBackups(
        this.defaultBackupDir,
        verifyResults,
      );
      allBackups.push(...defaultFiles);

      const config = await this.getConfig();
      if (config.autoBackupPath !== this.defaultBackupDir) {
        try {
          const autoFiles = await this.scanDirForBackups(
            config.autoBackupPath,
            verifyResults,
          );
          allBackups.push(...autoFiles);
        } catch {
          // المسار قد لا يكون متاحاً
        }
      }
    }

    return allBackups.sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    );
  }

  private async scanDirForBackups(
    dir: string,
    verifyResults?: Record<string, BackupVerificationInfo>,
  ): Promise<BackupFile[]> {
    const backups: BackupFile[] = [];
    const verificationMap = verifyResults ?? (await this.readVerifyResults());
    try {
      if (!fs.existsSync(dir)) return [];

      const files = await readdir(dir);
      const backupFiles = files.filter((f) => BACKUP_STAMP_RE.test(f));

      for (const file of backupFiles) {
        try {
          const filePath = path.join(dir, file);
          const stats = await stat(filePath);
          const match = BACKUP_STAMP_RE.exec(file);
          const stamp = match?.[1];
          const uploadsFilename = stamp
            ? `saraya_uploads_${stamp}.tar.gz`
            : null;
          let hasUploadsArchive = false;
          let uploadsSize: number | null = null;
          if (uploadsFilename) {
            const uploadsPath = path.join(dir, uploadsFilename);
            if (fs.existsSync(uploadsPath)) {
              const upStat = await stat(uploadsPath);
              hasUploadsArchive = upStat.isFile();
              uploadsSize = upStat.size;
            }
          }
          const sha256 = await this.readSha256Sidecar(filePath);
          backups.push({
            filename: file,
            size: stats.size,
            createdAt: stats.mtime,
            storagePath: dir,
            sha256,
            hasSha256File: sha256 !== null,
            hasUploadsArchive,
            uploadsFilename: hasUploadsArchive ? uploadsFilename : null,
            uploadsSize,
            lastVerification: verificationMap[file] ?? null,
          });
        } catch {
          // تجاهل الملفات التي لا يمكن قراءتها
        }
      }
    } catch (e) {
      this.logger.error(`خطأ في فحص المجلد ${dir}`, e);
    }
    return backups;
  }

  async scanAllPaths(): Promise<BackupFile[]> {
    const allBackups: BackupFile[] = [];
    const verifyResults = await this.readVerifyResults();

    allBackups.push(
      ...(await this.scanDirForBackups(this.defaultBackupDir, verifyResults)),
    );

    for (const baseDir of ['/mnt', '/media']) {
      try {
        if (!fs.existsSync(baseDir)) continue;
        const entries = await readdir(baseDir);
        for (const entry of entries) {
          const fullPath = path.join(baseDir, entry);
          try {
            const stats = await stat(fullPath);
            if (stats.isDirectory()) {
              allBackups.push(
                ...(await this.scanDirForBackups(fullPath, verifyResults)),
              );
            }
          } catch {
            /* تجاهل */
          }
        }
      } catch {
        /* تجاهل */
      }
    }

    return allBackups.sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    );
  }

  // ==========================================
  // إنشاء النسخ الاحتياطية
  // ==========================================

  async createBackup(
    targetPath?: string,
    secondaryPath?: string,
    options?: {
      includeUploads?: boolean;
      verifyAfterBackup?: boolean;
      config?: BackupConfig;
    },
    user?: JwtPayload,
  ): Promise<{ message: string }> {
    await this.assertWorkerCanQueue();
    try {
      if (fs.existsSync(this.triggerBackupFile)) {
        return { message: 'هناك عملية نسخ احتياطي في قائمة الانتظار بالفعل' };
      }

      const config = options?.config ?? (await this.getConfig());
      let primaryDir = this.defaultBackupDir;
      if (targetPath) {
        primaryDir = this.validatePath(targetPath);
        this.ensureDir(primaryDir);
      }

      let secondaryDir: string | null = null;
      if (secondaryPath) {
        secondaryDir = this.validatePath(secondaryPath);
        this.ensureDir(secondaryDir);
      }

      const triggerData = JSON.stringify({
        primaryPath: primaryDir,
        secondaryPath: secondaryDir,
        retentionDays: config.retentionDays,
        maxBackupCount: config.maxBackupCount,
        minBackupCount: config.minBackupCount,
        retentionPolicyMode: config.retentionPolicyMode,
        includeUploads: options?.includeUploads ?? config.includeUploads,
        verifyAfterBackup:
          options?.verifyAfterBackup ?? config.verifyAfterBackup,
      });
      await writeFile(this.triggerBackupFile, triggerData);

      const msg = secondaryDir
        ? `أُرسل طلب النسخ المزدوج: ${primaryDir} + ${secondaryDir}`
        : `أُرسل طلب النسخ الاحتياطي إلى: ${primaryDir}`;

      this.logger.log(msg);
      await this.logBackupAudit(user, 'BACKUP_TRIGGERED', {
        primaryDir,
        secondaryDir,
        includeUploads: options?.includeUploads ?? config.includeUploads,
      });
      return { message: msg };
    } catch (e) {
      if (
        e instanceof BadRequestException ||
        e instanceof ConflictException ||
        e instanceof ServiceUnavailableException
      ) {
        throw e;
      }
      this.logger.error('فشل تفعيل النسخ الاحتياطي', e);
      throw new InternalServerErrorException('فشل بدء النسخ الاحتياطي');
    }
  }

  // ==========================================
  // الفحص والتنزيل والاستعادة والحذف والتنظيف
  // ==========================================

  async verifyBackup(
    filename: string,
    storagePath?: string,
    user?: JwtPayload,
  ): Promise<{ message: string }> {
    await this.assertWorkerCanQueue();
    const dir = storagePath
      ? this.validatePath(storagePath)
      : this.defaultBackupDir;
    const safeFilename = path.basename(filename);
    const filePath = path.join(dir, safeFilename);

    if (!fs.existsSync(filePath)) {
      throw new NotFoundException(`ملف النسخة غير موجود: ${filePath}`);
    }

    await writeFile(
      this.triggerVerifyFile,
      JSON.stringify({ filePath, filename: safeFilename }),
    );
    await this.logBackupAudit(user, 'BACKUP_VERIFY_TRIGGERED', {
      filename: safeFilename,
      storagePath: dir,
    });
    return { message: `أُرسل طلب فحص سلامة النسخة: ${safeFilename}` };
  }

  async getBackupDownloadStream(
    filename: string,
    storagePath?: string,
    user?: JwtPayload,
  ): Promise<{ stream: StreamableFile; filename: string }> {
    const dir = storagePath
      ? this.validatePath(storagePath)
      : this.defaultBackupDir;
    const safeFilename = path.basename(filename);
    const filePath = path.join(dir, safeFilename);

    if (!fs.existsSync(filePath)) {
      throw new NotFoundException(`ملف النسخة غير موجود: ${safeFilename}`);
    }

    const stats = await stat(filePath);
    if (!stats.isFile()) {
      throw new NotFoundException(`ملف النسخة غير صالح: ${safeFilename}`);
    }

    await this.logBackupAudit(user, 'BACKUP_DOWNLOADED', {
      filename: safeFilename,
      storagePath: dir,
      size: stats.size,
    });

    const stream = new StreamableFile(createReadStream(filePath), {
      type: 'application/gzip',
      disposition: `attachment; filename="${safeFilename}"`,
    });
    return { stream, filename: safeFilename };
  }

  async restoreBackup(
    filename: string,
    storagePathOrOptions?:
      | string
      | {
          storagePath?: string;
          preRestoreBackup?: boolean;
          confirmText?: string;
        },
    user?: JwtPayload,
  ): Promise<{ message: string }> {
    const options =
      typeof storagePathOrOptions === 'string'
        ? { storagePath: storagePathOrOptions }
        : (storagePathOrOptions ?? {});

    if (
      options.confirmText !== undefined &&
      options.confirmText.trim() !== 'RESTORE'
    ) {
      throw new BadRequestException(
        'يلزم إدخال كلمة التأكيد RESTORE لتنفيذ الاستعادة',
      );
    }

    await this.assertWorkerCanQueue();
    const config = await this.getConfig();
    const dir = options.storagePath
      ? this.validatePath(options.storagePath)
      : this.defaultBackupDir;
    const safeFilename = path.basename(filename);
    const filePath = path.join(dir, safeFilename);

    if (!fs.existsSync(filePath)) {
      throw new NotFoundException(`ملف النسخة غير موجود: ${filePath}`);
    }

    const preRestoreBackup =
      options.preRestoreBackup ?? config.preRestoreSafetyBackup;

    try {
      await writeFile(
        this.triggerRestoreFile,
        JSON.stringify({ filePath, preRestoreBackup }),
      );
      this.logger.warn(`تم تفعيل الاستعادة من: ${filePath}`);
      await this.logBackupAudit(user, 'BACKUP_RESTORE_TRIGGERED', {
        filename: safeFilename,
        storagePath: dir,
        preRestoreBackup,
      });
      return { message: `أُرسل طلب استعادة النسخة: ${safeFilename}` };
    } catch (e) {
      this.logger.error('فشل تفعيل الاستعادة', e);
      throw new InternalServerErrorException('فشل بدء عملية الاستعادة');
    }
  }

  private async removeBackupSetFiles(
    dir: string,
    safeFilename: string,
  ): Promise<void> {
    const match = BACKUP_STAMP_RE.exec(safeFilename);
    const targets = [
      path.join(dir, safeFilename),
      path.join(dir, `${safeFilename}.sha256`),
    ];
    if (match?.[1]) {
      const uploads = `saraya_uploads_${match[1]}.tar.gz`;
      targets.push(
        path.join(dir, uploads),
        path.join(dir, `${uploads}.sha256`),
      );
    }
    for (const target of targets) {
      if (fs.existsSync(target)) {
        await unlink(target);
      }
    }
  }

  async deleteBackup(
    filename: string,
    storagePath?: string,
    user?: JwtPayload,
  ): Promise<void> {
    const dir = storagePath
      ? this.validatePath(storagePath)
      : this.defaultBackupDir;
    const safeFilename = path.basename(filename);

    try {
      await this.removeBackupSetFiles(dir, safeFilename);
      this.logger.log(`تم حذف مجموعة النسخة: ${path.join(dir, safeFilename)}`);
      await this.logBackupAudit(user, 'BACKUP_DELETED', {
        filename: safeFilename,
        storagePath: dir,
      });
    } catch (e) {
      this.logger.error('فشل حذف النسخة', e);
      throw new InternalServerErrorException('فشل حذف النسخة الاحتياطية');
    }
  }

  async pruneBackups(
    options: { dryRun?: boolean; storagePath?: string } = {},
    user?: JwtPayload,
  ): Promise<PruneResult> {
    const config = await this.getConfig();
    const dryRun = Boolean(options.dryRun);
    const targetDirs = options.storagePath
      ? [this.validatePath(options.storagePath)]
      : Array.from(
          new Set(
            [this.defaultBackupDir, config.autoBackupPath].filter(Boolean),
          ),
        );

    const cutoffMs = Date.now() - config.retentionDays * 86_400_000;
    const candidates: PruneCandidate[] = [];
    let totalCount = 0;

    for (const dir of targetDirs) {
      const files = (await this.scanDirForBackups(dir)).sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() ||
          b.filename.localeCompare(a.filename),
      );
      totalCount += files.length;

      files.forEach((file, idx) => {
        if (idx < config.minBackupCount) return;
        const rank = idx + 1;
        const reasons: ('AGE' | 'COUNT')[] = [];
        if (
          (config.retentionPolicyMode === 'COUNT' ||
            config.retentionPolicyMode === 'BOTH') &&
          config.maxBackupCount > 0 &&
          rank > config.maxBackupCount
        ) {
          reasons.push('COUNT');
        }
        if (
          (config.retentionPolicyMode === 'DAYS' ||
            config.retentionPolicyMode === 'BOTH') &&
          config.retentionDays > 0 &&
          file.createdAt.getTime() < cutoffMs
        ) {
          reasons.push('AGE');
        }
        if (reasons.length > 0) {
          candidates.push({
            filename: file.filename,
            storagePath: file.storagePath,
            size: file.size,
            uploadsSize: file.uploadsSize ?? 0,
            createdAt: file.createdAt.toISOString(),
            reasons,
          });
        }
      });
    }

    const reclaimedBytes = candidates.reduce(
      (sum, item) => sum + item.size + item.uploadsSize,
      0,
    );

    if (!dryRun && candidates.length > 0) {
      for (const item of candidates) {
        await this.removeBackupSetFiles(item.storagePath, item.filename);
      }
      await this.appendServerHistory({
        timestamp: new Date().toISOString(),
        operation: 'prune',
        status: 'success',
        filename: `${candidates.length} files`,
        targetPath: targetDirs.join(', '),
        durationSec: 0,
        message: `تم تنظيف ${candidates.length} نسخة وفق سياسة الاحتفاظ`,
      });
      await this.logBackupAudit(user, 'BACKUP_RETENTION_PRUNED', {
        deletedCount: candidates.length,
        reclaimedBytes,
        retentionPolicyMode: config.retentionPolicyMode,
        retentionDays: config.retentionDays,
        maxBackupCount: config.maxBackupCount,
        minBackupCount: config.minBackupCount,
      });
    }

    return {
      dryRun,
      totalCount,
      keptCount: totalCount - candidates.length,
      deletedCount: dryRun ? 0 : candidates.length,
      reclaimedBytes,
      minBackupCount: config.minBackupCount,
      candidates,
    };
  }

  private async appendServerHistory(entry: BackupHistoryEntry): Promise<void> {
    try {
      const existing = fs.existsSync(this.historyFile)
        ? (await readFile(this.historyFile, 'utf8'))
            .split(/\r?\n/)
            .filter(Boolean)
            .slice(-199)
        : [];
      existing.push(JSON.stringify(entry));
      const draft = path.join(
        path.dirname(this.historyFile),
        `.history.${process.pid}.${Date.now()}.tmp`,
      );
      await writeFile(draft, existing.join('\n') + '\n', 'utf8');
      await rename(draft, this.historyFile);
    } catch {
      // سجل التشغيل اختياري ولا يوقف العملية
    }
  }

  async getHistory(limit = 50): Promise<BackupHistoryEntry[]> {
    try {
      if (!fs.existsSync(this.historyFile)) return [];
      const content = await readFile(this.historyFile, 'utf8');
      const entries: BackupHistoryEntry[] = [];
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          entries.push(JSON.parse(trimmed) as BackupHistoryEntry);
        } catch {
          // تجاهل الأسطر التالفة
        }
      }
      return entries.reverse().slice(0, Math.max(1, Math.min(200, limit)));
    } catch {
      return [];
    }
  }

  // ==========================================
  // حالة العامل والمراقبة والجدولة الديناميكية
  // ==========================================

  private async assertWorkerCanQueue() {
    const { status } = await this.getStatus();
    if (status === 'busy') {
      throw new ConflictException('هناك عملية نسخ أو استعادة جارية بالفعل');
    }
    if (status !== 'idle') {
      throw new ServiceUnavailableException(
        'خدمة النسخ الاحتياطي غير متاحة حاليًا.',
      );
    }
  }

  async getStatus(): Promise<{
    status: string;
    heartbeatAgeMs?: number | null;
    [key: string]: unknown;
  }> {
    try {
      const heartbeat = await stat(this.heartbeatFile);
      const age = Date.now() - heartbeat.mtimeMs;
      if (
        !heartbeat.isFile() ||
        age < -1_000 ||
        age > WORKER_HEARTBEAT_MAX_AGE_MS
      ) {
        return { status: 'unknown' };
      }
      const content = await readFile(this.statusFile, 'utf8');
      const result = JSON.parse(content) as { status?: unknown } | null;
      if (result?.status === 'idle' || result?.status === 'busy') {
        return {
          ...result,
          status: result.status,
          heartbeatAgeMs: Math.max(0, Math.round(age)),
        };
      }
      return { status: 'unknown' };
    } catch {
      return { status: 'unknown' };
    }
  }

  computeScheduleSlot(config: BackupConfig, now: Date): string | null {
    if (!config.autoBackupEnabled) return null;

    if (config.scheduleFrequency === 'CUSTOM_HOURS') {
      const interval = Math.max(1, Math.min(24, config.scheduleIntervalHours));
      const bucket = Math.floor(now.getTime() / (interval * 3_600_000));
      return `interval:${interval}:${bucket}`;
    }

    const local = getLocalParts(now, config.timezone);

    if (config.scheduleFrequency === 'TWICE_DAILY') {
      const times = [
        config.scheduleTime,
        config.scheduleSecondaryTime || '14:00',
      ].sort();
      const [first, second] = times;
      if (local.clock >= second) return `twice:${local.dateKey}@${second}`;
      if (local.clock >= first) return `twice:${local.dateKey}@${first}`;
      return `twice:${shiftDateKey(local.dateKey, -1)}@${second}`;
    }

    if (config.scheduleFrequency === 'WEEKLY') {
      if (
        local.dayOfWeek === config.scheduleDayOfWeek &&
        local.clock >= config.scheduleTime
      ) {
        return `weekly:${local.dateKey}@${config.scheduleTime}`;
      }
      const diff = (local.dayOfWeek - config.scheduleDayOfWeek + 7) % 7 || 7;
      return `weekly:${shiftDateKey(local.dateKey, -diff)}@${config.scheduleTime}`;
    }

    const dueDate =
      local.clock >= config.scheduleTime
        ? local.dateKey
        : shiftDateKey(local.dateKey, -1);
    return `daily:${dueDate}@${config.scheduleTime}`;
  }

  computeNextScheduledRun(
    config: BackupConfig,
    now = new Date(),
  ): string | null {
    if (!config.autoBackupEnabled) return null;

    if (config.scheduleFrequency === 'CUSTOM_HOURS') {
      const intervalMs =
        Math.max(1, Math.min(24, config.scheduleIntervalHours)) * 3_600_000;
      const nextBucket = Math.floor(now.getTime() / intervalMs) + 1;
      return new Date(nextBucket * intervalMs).toISOString();
    }

    const targetTimes =
      config.scheduleFrequency === 'TWICE_DAILY'
        ? [config.scheduleTime, config.scheduleSecondaryTime || '14:00'].sort()
        : [config.scheduleTime];

    const startMinuteMs = Math.ceil((now.getTime() + 1_000) / 60_000) * 60_000;
    const maxMinutes = 8 * 24 * 60;
    for (let offsetMin = 0; offsetMin <= maxMinutes; offsetMin++) {
      const candidate = new Date(startMinuteMs + offsetMin * 60_000);
      const local = getLocalParts(candidate, config.timezone);
      if (
        config.scheduleFrequency === 'WEEKLY' &&
        local.dayOfWeek !== config.scheduleDayOfWeek
      ) {
        continue;
      }
      if (targetTimes.includes(local.clock)) {
        return candidate.toISOString();
      }
    }
    return null;
  }

  private async readOffsiteSyncStatus(
    rpoTargetHours: number,
  ): Promise<OffsiteBackupStatus> {
    const receiptPath = path.join(
      this.defaultBackupDir,
      'last-offsite-sync.json',
    );
    const expected = process.env.OFFSITE_BACKUP_EXPECTED === 'true';

    if (!fs.existsSync(receiptPath)) {
      if (!expected) {
        return {
          configured: false,
          status: 'unknown',
          transport: null,
          stamp: null,
          lastSuccessAt: null,
          lastAttemptAt: null,
          ageSeconds: -1,
          rpoCompliant: true,
          includesUploads: false,
          encryptedArtifact: null,
          encryptedSha256: null,
          errorMessage: null,
        };
      }
      return {
        configured: true,
        status: 'error',
        transport: null,
        stamp: null,
        lastSuccessAt: null,
        lastAttemptAt: null,
        ageSeconds: -1,
        rpoCompliant: false,
        includesUploads: false,
        encryptedArtifact: null,
        encryptedSha256: null,
        errorMessage: 'Missing offsite sync receipt (last-offsite-sync.json)',
      };
    }

    try {
      const raw = await readFile(receiptPath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Receipt JSON must be an object');
      }
      const receipt = parsed as Record<string, unknown>;
      const status: 'ok' | 'error' | 'unknown' =
        receipt.status === 'ok'
          ? 'ok'
          : receipt.status === 'error'
            ? 'error'
            : 'unknown';
      const timestampStr =
        typeof receipt.timestamp === 'string' && receipt.timestamp.trim()
          ? receipt.timestamp.trim()
          : null;
      const lastAttemptAt =
        typeof receipt.lastAttemptTimestamp === 'string' &&
        receipt.lastAttemptTimestamp.trim()
          ? receipt.lastAttemptTimestamp.trim()
          : timestampStr;
      const lastSuccessAt =
        typeof receipt.lastSuccessTimestamp === 'string' &&
        receipt.lastSuccessTimestamp.trim()
          ? receipt.lastSuccessTimestamp.trim()
          : status === 'ok'
            ? timestampStr
            : null;
      const successMs = lastSuccessAt ? Date.parse(lastSuccessAt) : Number.NaN;
      const ageSeconds = Number.isFinite(successMs)
        ? Math.max(0, Math.floor((Date.now() - successMs) / 1000))
        : -1;
      const rpoCompliant =
        ageSeconds >= 0 && ageSeconds <= rpoTargetHours * 3600;

      return {
        configured: true,
        status,
        transport:
          typeof receipt.transport === 'string' ? receipt.transport : null,
        stamp: typeof receipt.stamp === 'string' ? receipt.stamp : null,
        lastSuccessAt,
        lastAttemptAt,
        ageSeconds,
        rpoCompliant,
        includesUploads: receipt.includesUploads === true,
        encryptedArtifact:
          typeof receipt.encryptedArtifact === 'string'
            ? receipt.encryptedArtifact
            : null,
        encryptedSha256:
          typeof receipt.encryptedSha256 === 'string'
            ? receipt.encryptedSha256
            : null,
        errorMessage:
          typeof receipt.errorMessage === 'string'
            ? receipt.errorMessage
            : null,
      };
    } catch {
      return {
        configured: true,
        status: 'error',
        transport: null,
        stamp: null,
        lastSuccessAt: null,
        lastAttemptAt: null,
        ageSeconds: -1,
        rpoCompliant: false,
        includesUploads: false,
        encryptedArtifact: null,
        encryptedSha256: null,
        errorMessage: 'Corrupt offsite sync receipt (last-offsite-sync.json)',
      };
    }
  }

  async getHealthSummary(): Promise<BackupHealthSummary> {
    const [status, config, backups] = await Promise.all([
      this.getStatus(),
      this.getConfig(),
      this.getBackups(),
    ]);
    const offsiteBackup = await this.readOffsiteSyncStatus(
      config.rpoTargetHours,
    );
    const latest = backups[0] ?? null;
    const nowMs = Date.now();
    const latestAgeHours = latest
      ? Number(((nowMs - latest.createdAt.getTime()) / 3_600_000).toFixed(2))
      : null;
    const rpoCompliant =
      latestAgeHours !== null && latestAgeHours <= config.rpoTargetHours;
    const totalBackupsBytes = backups.reduce(
      (sum, item) => sum + item.size + (item.uploadsSize ?? 0),
      0,
    );
    const lastBackupResult =
      typeof status.lastBackupResult === 'string'
        ? status.lastBackupResult
        : status.lastOperation === 'backup' &&
            typeof status.lastResult === 'string'
          ? status.lastResult
          : null;

    return {
      workerStatus: status.status,
      workerHealthy: status.status === 'idle' || status.status === 'busy',
      heartbeatAgeMs:
        typeof status.heartbeatAgeMs === 'number'
          ? status.heartbeatAgeMs
          : null,
      lastBackupResult,
      latestBackupAt: latest ? latest.createdAt.toISOString() : null,
      latestBackupFilename: latest ? latest.filename : null,
      latestBackupAgeHours: latestAgeHours,
      latestBackupSize: latest ? latest.size : null,
      rpoTargetHours: config.rpoTargetHours,
      rpoCompliant,
      rtoTargetMinutes: config.rtoTargetMinutes,
      autoBackupEnabled: config.autoBackupEnabled,
      nextScheduledRunAt: this.computeNextScheduledRun(config),
      totalBackupsCount: backups.length,
      totalBackupsBytes,
      retentionPolicy: {
        mode: config.retentionPolicyMode,
        retentionDays: config.retentionDays,
        maxBackupCount: config.maxBackupCount,
        minBackupCount: config.minBackupCount,
      },
      offsiteBackup,
    };
  }

  async getObservabilityMetrics(): Promise<BackupObservabilityMetrics> {
    const [status, config, backups] = await Promise.all([
      this.getStatus(),
      this.getConfig(),
      this.getBackups(),
    ]);
    const offsiteBackup = await this.readOffsiteSyncStatus(
      config.rpoTargetHours,
    );
    const workerUp: 0 | 1 =
      status.status === 'idle' || status.status === 'busy' ? 1 : 0;

    const lastBackupResult =
      typeof status.lastBackupResult === 'string'
        ? status.lastBackupResult
        : status.lastOperation === 'backup' &&
            typeof status.lastResult === 'string'
          ? status.lastResult
          : null;
    const lastResultOk: 0 | 1 = lastBackupResult === 'error' ? 0 : 1;

    const latest = backups[0] ?? null;
    const workerSuccessTs =
      lastBackupResult === 'success' &&
      typeof status.lastBackupTimestamp === 'string'
        ? Number(status.lastBackupTimestamp) || 0
        : 0;
    const archiveSuccessTs = latest
      ? Math.floor(latest.createdAt.getTime() / 1000)
      : 0;
    const lastSuccessTimestampSec = Math.max(archiveSuccessTs, workerSuccessTs);
    const nowSec = Math.floor(Date.now() / 1000);
    const latestAgeSeconds =
      lastSuccessTimestampSec > 0
        ? Math.max(0, nowSec - lastSuccessTimestampSec)
        : -1;
    const rpoCompliant: 0 | 1 =
      lastSuccessTimestampSec > 0 &&
      latestAgeSeconds <= config.rpoTargetHours * 3600
        ? 1
        : 0;

    const offsiteConfigured: 0 | 1 = offsiteBackup.configured ? 1 : 0;
    const offsiteLastResultOk: 0 | 1 =
      !offsiteBackup.configured || offsiteBackup.status === 'ok' ? 1 : 0;
    const offsiteRpoCompliant: 0 | 1 = offsiteBackup.rpoCompliant ? 1 : 0;

    return {
      workerUp,
      lastResultOk,
      lastSuccessTimestampSec,
      latestAgeSeconds,
      rpoCompliant,
      backupCount: backups.length,
      offsiteConfigured,
      offsiteLastResultOk,
      offsiteLatestAgeSeconds: offsiteBackup.ageSeconds,
      offsiteRpoCompliant,
    };
  }

  private async readScheduleCheckpoint(): Promise<{
    slot?: string;
    triggeredAt?: string;
  }> {
    try {
      if (!fs.existsSync(this.scheduleCheckpointFile)) return {};
      const content = await readFile(this.scheduleCheckpointFile, 'utf8');
      return JSON.parse(content) as { slot?: string; triggeredAt?: string };
    } catch {
      return {};
    }
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async handleScheduledBackupTick(): Promise<void> {
    const now = new Date();
    const config = await this.getConfig();
    const slot = this.computeScheduleSlot(config, now);
    if (!slot) return;

    const initialCheckpoint = await this.readScheduleCheckpoint();
    if (initialCheckpoint.slot === slot) return;

    const runSlot = async () => {
      const latestCheckpoint = await this.readScheduleCheckpoint();
      if (latestCheckpoint.slot === slot) return;

      const primaryPath = config.autoBackupPath || this.defaultBackupDir;
      const secondaryPath = config.dualBackupEnabled
        ? config.secondaryPath
        : null;

      this.logger.log(
        `بدء النسخ الاحتياطي المجدول (${slot}) — أساسي: ${primaryPath}${secondaryPath ? ` | ثانوي: ${secondaryPath}` : ''}`,
      );
      await this.createBackup(primaryPath, secondaryPath || undefined, {
        includeUploads: config.includeUploads,
        verifyAfterBackup: config.verifyAfterBackup,
        config,
      });
      await this.writeJsonAtomic(this.scheduleCheckpointFile, {
        slot,
        triggeredAt: now.toISOString(),
      });
    };

    try {
      if (this.prisma) {
        await this.prisma.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<
            { locked: boolean }[]
          >`SELECT pg_try_advisory_xact_lock(hashtextextended('saraya.backup.scheduler', 0)) AS locked`;
          if (!rows?.[0]?.locked) return;
          await runSlot();
        });
      } else {
        await runSlot();
      }
    } catch (e) {
      if (
        e instanceof ConflictException ||
        e instanceof ServiceUnavailableException
      ) {
        this.logger.warn(
          `تأجيل النسخ المجدول (${slot}): ${e instanceof Error ? e.message : String(e)}`,
        );
        return;
      }
      this.logger.error(
        `فشل تشغيل النسخ المجدول (${slot}): ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}
