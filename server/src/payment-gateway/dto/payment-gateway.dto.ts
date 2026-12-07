import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { PaymentGatewayMode, PaymentGatewayProvider } from '@prisma/client';

export class GatewayCredentialsDto {
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  apiKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  accessToken?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  secretKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  apiToken?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  webhookSecret?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  baseUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  merchantLabel?: string;
}

export class UpsertGatewayConfigDto {
  @IsEnum(PaymentGatewayMode)
  mode!: PaymentGatewayMode;

  @IsBoolean()
  isActive!: boolean;

  @IsArray()
  @IsString({ each: true })
  enabledMethods!: string[];

  @IsOptional()
  @IsInt()
  @Min(1)
  settlementBankAccountId?: number | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => GatewayCredentialsDto)
  credentials?: GatewayCredentialsDto;
}

export class InitiateGatewayPaymentDto {
  @IsInt()
  @Min(1)
  invoiceId!: number;

  @IsEnum(PaymentGatewayProvider)
  provider!: PaymentGatewayProvider;

  @IsString()
  @MinLength(2)
  @MaxLength(64)
  methodCode!: string;

  @IsOptional()
  @IsNumber()
  @IsPositive()
  amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  mobileNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  birthYear?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  idempotencyKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  returnUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  cancelUrl?: string;
}

export class PortalInitiatePaymentDto {
  @IsEnum(PaymentGatewayProvider)
  provider!: PaymentGatewayProvider;

  @IsString()
  @MinLength(2)
  @MaxLength(64)
  methodCode!: string;

  @IsOptional()
  @IsNumber()
  @IsPositive()
  amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  mobileNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  birthYear?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  idempotencyKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  returnUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  cancelUrl?: string;
}

export class ConfirmGatewayOtpDto {
  @IsString()
  @MinLength(4)
  @MaxLength(12)
  code!: string;
}

export class SandboxSimulateOutcomeDto {
  @IsEnum(['SUCCEEDED', 'FAILED'] as const)
  outcome!: 'SUCCEEDED' | 'FAILED';

  @IsOptional()
  @IsString()
  @MaxLength(250)
  failureReason?: string;
}

export class ReturnCallbackDto {
  @IsObject()
  params!: Record<string, string>;
}
