import { IsNumber, IsOptional, IsString, Matches } from 'class-validator';
import { Transform } from 'class-transformer';

export class CreateEquipmentUsageDto {
  @IsNumber()
  encounterId: number;

  @IsString()
  equipmentType: string;

  @IsString()
  @IsOptional()
  equipmentName?: string;

  @Transform(({ value }) => {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value === 'number') {
      return Number.isFinite(value) ? String(value) : 'invalid';
    }
    if (typeof value === 'string') return value.trim();
    return 'invalid';
  })
  @IsString()
  @Matches(/^(0|[1-9]\d{0,14})(\.\d{1,4})?$/)
  @IsOptional()
  dailyRate?: string | number;

  @IsString()
  @IsOptional()
  notes?: string;
}
