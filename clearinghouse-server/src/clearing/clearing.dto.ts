import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  ActorType,
  ContractStatus,
  HisVendor,
  PayerType,
  SettlementChannel,
  UserRole,
} from '@prisma/client';

export const MONEY_INPUT_PATTERN = /^\d+(?:\.\d{1,3})?$/;
export const RATE_INPUT_PATTERN = /^\d+(?:\.\d{1,6})?$/;

const coerceDecimalString = ({ value }: { value: unknown }) =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : value;

export class CheckEligibilityDto {
  @IsString()
  @MinLength(2)
  payerCode!: string;

  @IsOptional()
  @IsString()
  nationalId?: string;

  @IsOptional()
  @IsString()
  globalPatientId?: string;

  @IsString()
  @MinLength(2)
  policyNumber!: string;

  @IsString()
  @MinLength(2)
  memberNumber!: string;
}

export class SubmitPreAuthDto {
  @IsString()
  @MinLength(4)
  externalRequestId!: string;

  @IsString()
  @MinLength(2)
  payerCode!: string;

  @IsString()
  @MinLength(2)
  policyNumber!: string;

  @IsString()
  @MinLength(2)
  memberNumber!: string;

  @IsOptional()
  @IsString()
  externalRefId?: string;

  @IsString()
  @MinLength(2)
  serviceCode!: string;

  @IsString()
  @MinLength(2)
  serviceDescription!: string;

  @IsString()
  @MinLength(2)
  icd10Code!: string;

  @IsString()
  @MinLength(5)
  clinicalJustification!: string;

  @Transform(coerceDecimalString)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  requestedAmount!: string;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsIn(['stat', 'normal', 'deferred'])
  priority?: 'stat' | 'normal' | 'deferred';

  @IsOptional()
  @IsObject()
  fhirClaim?: Record<string, unknown>;
}

export class ClaimSubmissionItemDto {
  @IsString()
  @MinLength(3)
  externalClaimId!: string;

  @IsString()
  @MinLength(2)
  policyNumber!: string;

  @IsString()
  @MinLength(2)
  memberNumber!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  preAuthCaseId?: number;

  @IsString()
  @MinLength(2)
  icd10Code!: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  serviceCodes!: string[];

  @Transform(coerceDecimalString)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  claimedAmount!: string;

  @IsOptional()
  @IsIn(['stat', 'normal', 'deferred'])
  priority?: 'stat' | 'normal' | 'deferred';
}

export class SubmitClaimBatchDto {
  @IsString()
  @MinLength(3)
  externalBatchId!: string;

  @IsString()
  @MinLength(2)
  payerCode!: string;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ClaimSubmissionItemDto)
  claims?: ClaimSubmissionItemDto[];

  @IsOptional()
  @IsObject()
  fhirBundle?: Record<string, unknown>;
}

export class DecidePreAuthDto {
  @IsIn(['APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'])
  decision!: 'APPROVED' | 'PARTIALLY_APPROVED' | 'REJECTED';

  @IsOptional()
  @Transform(coerceDecimalString)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  approvedAmount?: string;

  @IsString()
  @MinLength(5)
  decisionReason!: string;
}

export class BatchAdjudicationDecisionDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  claimId?: number;

  @IsOptional()
  @IsString()
  externalClaimId?: string;

  @IsIn(['APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'])
  status!: 'APPROVED' | 'PARTIALLY_APPROVED' | 'REJECTED';

  @IsOptional()
  @Transform(coerceDecimalString)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  approvedAmount?: string;

  @IsString()
  @MinLength(3)
  reason!: string;

  @IsOptional()
  @IsString()
  denialCode?: string;
}

export class ReviewSingleClaimDto {
  @IsIn(['VALIDATED', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'])
  status!: 'VALIDATED' | 'APPROVED' | 'PARTIALLY_APPROVED' | 'REJECTED';

  @IsOptional()
  @Transform(coerceDecimalString)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  approvedAmount?: string;

  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @IsString()
  denialCode?: string;
}

export class AdjudicateBatchDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BatchAdjudicationDecisionDto)
  decisions?: BatchAdjudicationDecisionDto[];
}

export class CreateProviderOrgDto {
  @IsString()
  @MinLength(2)
  code!: string;

  @IsString()
  @MinLength(2)
  nameAr!: string;

  @IsString()
  @MinLength(2)
  nameEn!: string;

  @IsEnum(HisVendor)
  hisVendor!: HisVendor;

  @IsString()
  @MinLength(2)
  licenseNumber!: string;

  @IsOptional()
  @IsString()
  webhookUrl?: string;

  @IsOptional()
  @IsString()
  mtlsSubjectDn?: string;
}

export class CreatePayerOrgDto {
  @IsString()
  @MinLength(2)
  code!: string;

  @IsString()
  @MinLength(2)
  nameAr!: string;

  @IsString()
  @MinLength(2)
  nameEn!: string;

  @IsEnum(PayerType)
  payerType!: PayerType;

  @IsString()
  @MinLength(2)
  licenseNumber!: string;

  @IsOptional()
  @IsString()
  webhookUrl?: string;

  @IsOptional()
  @IsString()
  mtlsSubjectDn?: string;
}

export class CreateNetworkContractDto {
  @IsString()
  @MinLength(2)
  providerCode!: string;

  @IsString()
  @MinLength(2)
  payerCode!: string;

  @IsString()
  @MinLength(3)
  contractCode!: string;

  @IsDateString()
  effectiveFrom!: string;

  @IsDateString()
  effectiveTo!: string;

  @Transform(coerceDecimalString)
  @IsString()
  @Matches(RATE_INPUT_PATTERN)
  clearingFeeRate!: string;

  @Transform(coerceDecimalString)
  @IsString()
  @Matches(RATE_INPUT_PATTERN)
  defaultCopayRate!: string;

  @IsOptional()
  @IsEnum(ContractStatus)
  status?: ContractStatus;
}

export class CreateBeneficiaryPolicyDto {
  @IsString()
  @MinLength(2)
  payerCode!: string;

  @IsString()
  @MinLength(3)
  nationalId!: string;

  @IsString()
  @MinLength(3)
  globalPatientId!: string;

  @IsString()
  @MinLength(2)
  memberNumber!: string;

  @IsString()
  @MinLength(2)
  policyNumber!: string;

  @IsString()
  @MinLength(2)
  planCode!: string;

  @IsString()
  @MinLength(2)
  beneficiaryName!: string;

  @Transform(coerceDecimalString)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  annualLimit!: string;

  @Transform(coerceDecimalString)
  @IsString()
  @Matches(RATE_INPUT_PATTERN)
  copayPercent!: string;

  @IsDateString()
  effectiveFrom!: string;

  @IsDateString()
  effectiveTo!: string;
}

export class CreateIntegrationClientDto {
  @IsString()
  @MinLength(3)
  clientId!: string;

  @IsEnum(ActorType)
  actorType!: ActorType;

  @IsOptional()
  @IsString()
  orgCode?: string;

  @IsOptional()
  @IsString()
  mtlsSubjectDn?: string;

  @IsOptional()
  @IsString()
  allowedScopes?: string;

  @IsOptional()
  @IsEmail()
  contactEmail?: string;
}

export class UpdateOrgSettingsDto {
  @IsOptional()
  @IsString()
  webhookUrl?: string | null;

  @IsOptional()
  @IsString()
  mtlsSubjectDn?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateContractStatusDto {
  @IsEnum(ContractStatus)
  status!: ContractStatus;
}

export class CreatePortalUserDto {
  @IsString()
  @MinLength(3)
  username!: string;

  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(3)
  fullName!: string;

  @IsString()
  @MinLength(8)
  password!: string;

  @IsEnum(ActorType)
  actorType!: ActorType;

  @IsEnum(UserRole)
  role!: UserRole;

  @IsOptional()
  @IsString()
  orgCode?: string;
}

export class TestWebhookDto {
  @IsIn(['PROVIDER', 'PAYER'])
  actorType!: 'PROVIDER' | 'PAYER';

  @IsString()
  @MinLength(2)
  orgCode!: string;
}

export class SubmitClaimAppealDto {
  @IsString()
  @MinLength(3)
  externalAppealId!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  claimEnvelopeId?: number;

  @IsOptional()
  @IsString()
  @MinLength(2)
  externalClaimId?: string;

  @Transform(coerceDecimalString)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  disputedAmount!: string;

  @IsString()
  @MinLength(5)
  justification!: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  supportingDocRefs?: string[];
}

export class DecideClaimAppealDto {
  @IsIn(['APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'])
  decision!: 'APPROVED' | 'PARTIALLY_APPROVED' | 'REJECTED';

  @IsOptional()
  @Transform(coerceDecimalString)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  approvedDeltaAmount?: string;

  @IsString()
  @MinLength(5)
  decisionReason!: string;
}

export class SettleClaimBatchDto {
  @IsString()
  @MinLength(3)
  bankTransferRef!: string;

  @IsOptional()
  @IsEnum(SettlementChannel)
  paymentChannel?: SettlementChannel;

  @IsDateString()
  valueDate!: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class ValidateClaimBatchDto extends SubmitClaimBatchDto {}
