import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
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
  IsUUID,
  MaxLength,
  Matches,
  Max,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  ActorType,
  CommunicationTargetType,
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

export class PreAuthAttachmentRefDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  attachmentId?: number;

  @IsOptional()
  @IsString()
  @MinLength(1)
  category?: string;

  @IsString()
  @MinLength(1)
  filename!: string;

  @IsString()
  @MinLength(3)
  contentType!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  sizeBytes!: number;

  @IsString()
  @Matches(/^[a-fA-F0-9]{64}$/)
  sha256!: string;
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

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => PreAuthAttachmentRefDto)
  attachments?: PreAuthAttachmentRefDto[];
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

export class PreAuthServiceDecisionDto {
  @IsInt()
  @Min(1)
  sequence!: number;

  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  approvedAmount!: string;
}

export class DecidePreAuthDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PreAuthServiceDecisionDto)
  serviceDecisions?: PreAuthServiceDecisionDto[];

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
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(120)
  originalDisbursementNumber?: string;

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

export class SupplementResultDto {
  @IsString() @MaxLength(64) disbursementNumber!: string;
  @IsUUID('4') noticeDeliveryId!: string;
  @IsInt() @Min(1) sequence!: number;
  @IsIn(['MATCHED', 'REVERSED', 'REFUNDED']) action!: string;
  @IsString() @Matches(/^(0|[1-9]\d{0,14})\.\d{3}$/) amount!: string;
  @IsUUID('4') requestId!: string;
}

export class SettlementResultDto {
  @IsUUID('4') correctionNumber!: string;
  @IsUUID('4') noticeDeliveryId!: string;
  @IsInt() @Min(1) reviewId!: number;
  @IsIn(['APPLY_CORRECTION', 'POST_CLOSING', 'RETURN']) decision!: string;
  @IsUUID('4') requestId!: string;
}

export class SettlementCorrectionDto {
  @IsOptional() @IsUUID('4') previousCorrectionNumber?: string;
  @IsUUID('4') correctionNumber!: string;
  @IsString() @MinLength(10) @MaxLength(200) reason!: string;
  @IsString() @MinLength(1) @MaxLength(200) evidenceRef!: string;
  @IsString()
  @Matches(/^(0|[1-9]\d{0,14})(\.\d{1,3})?$/)
  clearingFeeAmount!: string;
  @IsString()
  @Matches(/^(0|[1-9]\d{0,14})(\.\d{1,3})?$/)
  netPayableAmount!: string;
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

export const ALLOWED_ATTACHMENT_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'application/dicom',
  'text/plain',
] as const;

export class CommunicationAttachmentDto {
  @IsString()
  @MinLength(1)
  filename!: string;

  @IsIn([...ALLOWED_ATTACHMENT_MIME_TYPES])
  contentType!: (typeof ALLOWED_ATTACHMENT_MIME_TYPES)[number];

  @IsString()
  @Matches(/^[0-9a-f]{64}$/i)
  sha256!: string;

  @IsInt()
  @Min(1)
  @Max(2_097_152)
  sizeBytes!: number;

  @IsOptional()
  @IsString()
  referenceUrl?: string;

  @IsOptional()
  @IsString()
  contentBase64?: string;
}

export class CreateCommunicationRequestDto {
  @IsEnum(CommunicationTargetType)
  targetType!: CommunicationTargetType;

  @IsOptional()
  @IsInt()
  @Min(1)
  preAuthCaseId?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  claimEnvelopeId?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  appealId?: number;

  @IsString()
  @MinLength(2)
  category!: string;

  @IsString()
  @MinLength(5)
  questionText!: string;

  @IsOptional()
  @IsDateString()
  dueAt?: string;
}

export class RespondCommunicationDto {
  @IsString()
  @MinLength(3)
  responseText!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => CommunicationAttachmentDto)
  attachments?: CommunicationAttachmentDto[];
}

export class GeneratePlatformInvoiceDto {
  @IsIn(['PAYER', 'PROVIDER'])
  billToActorType!: 'PAYER' | 'PROVIDER';

  @IsOptional()
  @IsInt()
  @Min(1)
  payerOrgId?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  providerOrgId?: number;

  @IsDateString()
  periodStart!: string;

  @IsDateString()
  periodEnd!: string;

  @IsOptional()
  @Transform(coerceDecimalString)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  subscriptionFee?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class RecordPlatformInvoicePaymentDto {
  @Transform(coerceDecimalString)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  amount!: string;

  @IsEnum(SettlementChannel)
  paymentChannel!: SettlementChannel;

  @IsString()
  @MinLength(3)
  paymentReference!: string;

  @IsOptional()
  @IsString()
  notes?: string;
}
