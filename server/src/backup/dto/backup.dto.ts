import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export const SCHEDULE_FREQUENCIES = [
  'DAILY',
  'TWICE_DAILY',
  'WEEKLY',
  'CUSTOM_HOURS',
] as const;

export const RETENTION_POLICY_MODES = ['DAYS', 'COUNT', 'BOTH'] as const;

export type ScheduleFrequency = (typeof SCHEDULE_FREQUENCIES)[number];
export type RetentionPolicyMode = (typeof RETENTION_POLICY_MODES)[number];

export class CreateBackupDto {
  @IsOptional()
  @IsString()
  @MaxLength(512)
  targetPath?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  secondaryPath?: string;

  @IsOptional()
  @IsBoolean()
  includeUploads?: boolean;
}

export class RestoreBackupDto {
  @IsOptional()
  @IsString()
  @MaxLength(512)
  storagePath?: string;

  @IsOptional()
  @IsBoolean()
  preRestoreBackup?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  confirmText?: string;
}

export class VerifyBackupDto {
  @IsOptional()
  @IsString()
  @MaxLength(512)
  storagePath?: string;
}

export class PruneBackupsDto {
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  storagePath?: string;
}

export class UpdateBackupConfigDto {
  @IsOptional()
  @IsBoolean()
  autoBackupEnabled?: boolean;

  @IsOptional()
  @IsIn(SCHEDULE_FREQUENCIES)
  scheduleFrequency?: ScheduleFrequency;

  @IsOptional()
  @IsString()
  @Matches(/^(?:[01]\d|2[0-3]):[0-5]\d$/, {
    message: 'وقت الجدولة يجب أن يكون بصيغة HH:mm (مثال 02:00)',
  })
  scheduleTime?: string;

  @IsOptional()
  @ValidateIf(
    (o: UpdateBackupConfigDto) =>
      o.scheduleSecondaryTime !== null && o.scheduleSecondaryTime !== undefined,
  )
  @IsString()
  @Matches(/^(?:[01]\d|2[0-3]):[0-5]\d$/, {
    message: 'الوقت الثانوي للجدولة يجب أن يكون بصيغة HH:mm',
  })
  scheduleSecondaryTime?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(6)
  scheduleDayOfWeek?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24)
  scheduleIntervalHours?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  retentionDays?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  maxBackupCount?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  minBackupCount?: number;

  @IsOptional()
  @IsIn(RETENTION_POLICY_MODES)
  retentionPolicyMode?: RetentionPolicyMode;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(168)
  rpoTargetHours?: number;

  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(1440)
  rtoTargetMinutes?: number;

  @IsOptional()
  @IsBoolean()
  verifyAfterBackup?: boolean;

  @IsOptional()
  @IsBoolean()
  includeUploads?: boolean;

  @IsOptional()
  @IsBoolean()
  preRestoreSafetyBackup?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  autoBackupPath?: string;

  @IsOptional()
  @ValidateIf(
    (o: UpdateBackupConfigDto) =>
      o.secondaryPath !== null && o.secondaryPath !== undefined,
  )
  @IsString()
  @MaxLength(512)
  secondaryPath?: string | null;

  @IsOptional()
  @IsBoolean()
  dualBackupEnabled?: boolean;
}
