import {
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { FraudAlertStatus } from '@prisma/client';

export class RunFraudScanDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  duplicateWindowDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1.5)
  @Max(20)
  outlierMultiplier?: number;

  @IsOptional()
  @IsString()
  highValueThresholdLyd?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(180)
  overutilizationWindowDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2)
  @Max(100)
  overutilizationClaimThreshold?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2)
  @Max(50)
  serviceFrequencyThreshold?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  settlementSlaDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  lookbackDays?: number;
}

export class UpdateFraudAlertDto {
  @IsEnum(FraudAlertStatus)
  status!: FraudAlertStatus;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  resolutionNotes?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  assignedToUserId?: number;
}
