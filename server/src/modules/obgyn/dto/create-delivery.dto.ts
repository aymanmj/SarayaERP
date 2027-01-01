import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsBoolean,
  IsNumber,
  IsString,
  ValidateNested,
  IsDateString,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';

export enum DeliveryMethod {
  NVD = 'NVD',
  ASSISTED_NVD = 'ASSISTED_NVD',
  CS_ELECTIVE = 'CS_ELECTIVE',
  CS_EMERGENCY = 'CS_EMERGENCY',
  VBAC = 'VBAC',
}

export enum InductionMethod {
  NONE = 'NONE',
  OXYTOCIN = 'OXYTOCIN',
  PROSTAGLANDIN = 'PROSTAGLANDIN',
  MECHANICAL = 'MECHANICAL',
}

export enum PlacentaDelivery {
  SPONTANEOUS = 'SPONTANEOUS',
  MANUAL = 'MANUAL',
}

export enum PerinealTear {
  NONE = 'NONE',
  DEGREE_1 = 'DEGREE_1',
  DEGREE_2 = 'DEGREE_2',
  DEGREE_3 = 'DEGREE_3',
  DEGREE_4 = 'DEGREE_4',
}

export enum Gender {
  MALE = 'MALE',
  FEMALE = 'FEMALE',
}

export enum BabyStatus {
  ALIVE = 'ALIVE',
  STILLBORN = 'STILLBORN',
  NICU = 'NICU',
}

export class CreateBabyProfileDto {
  @IsEnum(Gender)
  gender: Gender;

  @IsNumber()
  @IsOptional()
  weight?: number; // kg

  @IsNumber()
  @IsOptional()
  length?: number; // cm

  @IsNumber()
  @IsOptional()
  headCircumference?: number; // cm

  @IsDateString()
  birthTime: string; // ISO Date

  @IsInt()
  @IsOptional()
  apgarScore1?: number;

  @IsInt()
  @IsOptional()
  apgarScore5?: number;

  @IsInt()
  @IsOptional()
  apgarScore10?: number;

  @IsEnum(BabyStatus)
  @IsOptional()
  status?: BabyStatus;

  @IsBoolean()
  @IsOptional()
  vitaminKGiven?: boolean;

  @IsBoolean()
  @IsOptional()
  bcgVaccineGiven?: boolean;

  @IsOptional()
  notes?: string;
}

export class CreateDeliveryDto {
  @IsString() @IsOptional() consentException?: string;

  @IsInt()
  encounterId: number;

  @IsEnum(DeliveryMethod)
  deliveryMethod: DeliveryMethod;

  @IsEnum(InductionMethod)
  @IsOptional()
  inductionMethod?: InductionMethod;

  @IsEnum(PlacentaDelivery)
  @IsOptional()
  placentaDelivery?: PlacentaDelivery;

  @IsBoolean()
  @IsOptional()
  episiotomy?: boolean;

  @IsBoolean()
  @IsOptional()
  epiduralGiven?: boolean;

  @IsInt()
  @IsOptional()
  consentFormId?: number;

  @IsEnum(PerinealTear)
  @IsOptional()
  perinealTear?: PerinealTear;

  @IsInt()
  @IsOptional()
  bloodLoss?: number;

  @IsInt()
  @Min(1)
  babyCount: number;

  @IsBoolean()
  @IsOptional()
  isPreterm?: boolean;

  @IsOptional()
  notes?: string;

  @ValidateNested({ each: true })
  @Type(() => CreateBabyProfileDto)
  babies: CreateBabyProfileDto[];
}

export class CreatePartogramEntryDto {
  @IsNumber()
  @Min(0)
  @Max(10)
  cervicalDilationCm: number;

  @IsInt()
  @IsOptional()
  @Min(-3)
  @Max(3)
  fetalStation?: number;

  @IsInt()
  @IsOptional()
  @Min(40)
  @Max(240)
  fetalHeartRate?: number;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(12)
  contractionsPer10Min?: number;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(300)
  contractionDurationSec?: number;

  @IsString()
  @IsOptional()
  amnioticFluid?: string;

  @IsString()
  @IsOptional()
  molding?: string;

  @IsInt()
  @IsOptional()
  @Min(40)
  @Max(300)
  maternalBpSys?: number;

  @IsInt()
  @IsOptional()
  @Min(20)
  @Max(200)
  maternalBpDia?: number;

  @IsInt()
  @IsOptional()
  @Min(30)
  @Max(220)
  maternalPulse?: number;

  @IsNumber()
  @IsOptional()
  @Min(32)
  @Max(44)
  maternalTempC?: number;

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(60)
  oxytocinMuPerMin?: number;

  @IsString()
  @IsOptional()
  notes?: string;

  @IsDateString()
  @IsOptional()
  recordedAt?: string;
}

export class CreatePostnatalVisitDto {
  @IsInt()
  @IsOptional()
  @Min(40)
  @Max(300)
  bloodPressureSys?: number;

  @IsInt()
  @IsOptional()
  @Min(20)
  @Max(200)
  bloodPressureDia?: number;

  @IsNumber()
  @IsOptional()
  @Min(32)
  @Max(44)
  temperatureC?: number;

  @IsInt()
  @IsOptional()
  @Min(30)
  @Max(220)
  pulse?: number;

  @IsString()
  @IsOptional()
  uterineInvolution?: string;

  @IsString()
  @IsOptional()
  lochiaStatus?: string;

  @IsString()
  @IsOptional()
  incisionStatus?: string;

  @IsString()
  @IsOptional()
  breastfeedingStatus?: string;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(30)
  edinburghDepressionScore?: number;

  @IsString()
  @IsOptional()
  notes?: string;

  @IsDateString()
  @IsOptional()
  visitDate?: string;
}

export class SignObDeliverySafetyDto {
  @IsString()
  @IsOptional()
  notes?: string;
}

export class CreateCtgPointDto {
  @IsInt()
  @Min(40)
  @Max(240)
  baselineFhrBpm: number;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(60)
  variabilityBpm?: number;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(30)
  accelerations?: number;

  @IsIn([
    'NONE',
    'EARLY',
    'LATE',
    'VARIABLE',
    'PROLONGED',
    'RECURRENT_LATE',
    'RECURRENT_VARIABLE',
    'SINUSOIDAL',
  ])
  @IsOptional()
  decelerationType?: string;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(100)
  uterineTocometry?: number;

  @IsString()
  @IsOptional()
  deviceSource?: string;

  @IsDateString()
  @IsOptional()
  recordedAt?: string;
}
