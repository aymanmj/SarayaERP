import { BadRequestException } from '@nestjs/common';
import {
  IsInt,
  IsNumber,
  IsArray,
  IsOptional,
  Min,
  IsDateString,
  Matches,
  validateSync,
} from 'class-validator';

export class FollicleMonitoringEntry {
  @IsInt() @Min(1) day!: number;
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string | null;
  @IsOptional() @IsNumber() @Min(0) e2PgMl?: number | null;
  @IsOptional() @IsNumber() @Min(0) lhIuL?: number | null;
  @IsOptional() @IsNumber() @Min(0) p4NgMl?: number | null;
  @IsOptional() @IsNumber() @Min(0) endometrialMm?: number | null;
  @IsOptional() @IsNumber() @Min(0) rightMaxMm?: number | null;
  @IsOptional() @IsNumber() @Min(0) leftMaxMm?: number | null;
  @IsOptional()
  @IsArray()
  @IsNumber({}, { each: true })
  @Min(0, { each: true })
  rightFolliclesMm?: number[] | null;
  @IsOptional()
  @IsArray()
  @IsNumber({}, { each: true })
  @Min(0, { each: true })
  leftFolliclesMm?: number[] | null;
}

export function validateFollicleEntry(
  raw: unknown,
): asserts raw is FollicleMonitoringEntry {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).some((k) =>
      ['__proto__', 'prototype', 'constructor'].includes(k),
    ) ||
    validateSync(Object.assign(new FollicleMonitoringEntry(), raw), {
      whitelist: true,
      forbidNonWhitelisted: true,
    }).length
  ) {
    throw new BadRequestException('بيانات متابعة الجريبات غير صالحة');
  }
}
