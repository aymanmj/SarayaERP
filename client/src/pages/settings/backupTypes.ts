export type ScheduleFrequency =
  | "DAILY"
  | "TWICE_DAILY"
  | "WEEKLY"
  | "CUSTOM_HOURS";

export type RetentionPolicyMode = "DAYS" | "COUNT" | "BOTH";

export interface BackupVerificationInfo {
  status: "passed" | "failed";
  verifiedAt: string;
  sha256?: string;
  message?: string;
}

export interface BackupFile {
  filename: string;
  size: number;
  createdAt: string;
  storagePath: string;
  sha256?: string | null;
  hasSha256File?: boolean;
  hasUploadsArchive?: boolean;
  uploadsFilename?: string | null;
  uploadsSize?: number | null;
  lastVerification?: BackupVerificationInfo | null;
}

export interface WorkerStatus {
  status: "idle" | "busy" | "error" | "unknown";
  operation?: string;
  message?: string;
  lastResult?: "success" | "error";
  lastOperation?: string;
  lastBackupResult?: "success" | "error";
  lastBackupTimestamp?: string;
  lastBackupFilename?: string;
  timestamp?: string;
  targetPath?: string;
}

export interface StoragePath {
  path: string;
  label: string;
  type: "default" | "usb" | "disk" | "network" | "custom";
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

export interface PruneResult {
  dryRun: boolean;
  totalCount: number;
  keptCount: number;
  deletedCount: number;
  reclaimedBytes: number;
  minBackupCount: number;
  candidates: {
    filename: string;
    storagePath: string;
    size: number;
    uploadsSize: number;
    createdAt: string;
    reasons: ("AGE" | "COUNT")[];
  }[];
}

export const DEFAULT_BACKUP_CONFIG: BackupConfig = {
  autoBackupEnabled: true,
  scheduleFrequency: "DAILY",
  scheduleTime: "02:00",
  scheduleSecondaryTime: "14:00",
  scheduleDayOfWeek: 0,
  scheduleIntervalHours: 12,
  timezone: "Africa/Tripoli",
  retentionDays: 30,
  maxBackupCount: 30,
  minBackupCount: 3,
  retentionPolicyMode: "BOTH",
  rpoTargetHours: 24,
  rtoTargetMinutes: 120,
  verifyAfterBackup: true,
  includeUploads: true,
  preRestoreSafetyBackup: true,
  autoBackupPath: "/backups",
  secondaryPath: null,
  dualBackupEnabled: false,
};

export function formatBytesStatic(bytes: number): string {
  if (!bytes || bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

export function formatTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}
