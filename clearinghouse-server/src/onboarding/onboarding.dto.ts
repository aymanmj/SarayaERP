import {
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ActorType } from '@prisma/client';

export class WebhookHmacSampleDto {
  @IsString()
  @IsNotEmpty()
  payload!: string;

  @IsString()
  @IsNotEmpty()
  secret!: string;

  @IsString()
  @IsNotEmpty()
  signatureHex!: string;
}

export class SubmitOnboardingApplicationDto {
  @IsEnum(ActorType)
  partnerType!: ActorType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  organizationCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  nameAr!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  nameEn!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  hisVendorName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  licenseNumber!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  contactName!: string;

  @IsEmail()
  contactEmail!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  contactPhone!: string;

  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  webhookUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  mtlsSubjectDn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  targetIgVersion?: string;
}

export class RunConformanceSuiteDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  applicationNumber?: string;

  @IsOptional()
  @IsObject()
  claimPayload?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  preAuthPayload?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  coveragePayload?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  paymentReconciliationPayload?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  communicationPayload?: Record<string, unknown>;

  @IsOptional()
  @ValidateNested()
  @Type(() => WebhookHmacSampleDto)
  webhookHmacSample?: WebhookHmacSampleDto;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  mtlsSubjectDn?: string;
}

export class CertifyApplicationDto {
  @IsOptional()
  @IsInt()
  providerOrgId?: number;

  @IsOptional()
  @IsInt()
  payerOrgId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reviewNotes?: string;
}

export class RejectApplicationDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reviewNotes!: string;
}

export class TriggerRecertificationDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  newIgVersion!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}
