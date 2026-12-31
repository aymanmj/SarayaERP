import { ClaimPaymentDto } from './claim-payment.dto';
import type { JwtPayload } from '../auth/jwt-payload.type';
import {
  BadRequestException,
  Controller,
  Get,
  Headers,
  Post,
  Put,
  Param,
  Body,
  Query,
  UseGuards,
  ParseIntPipe,
  ParseUUIDPipe,
  Logger,
} from '@nestjs/common';
import { ClaimService } from './claim.service';
import { DenialManagementService } from './denials/denial-management.service';
import {
  EraProcessingService,
  MONEY_INPUT_PATTERN,
} from './era-processing.service';
import { BatchSubmissionService } from './batch-submission.service';
import { GatewayClearingLedgerService } from './gateway-clearing-ledger.service';
import { maskedAccountNumber } from './clearing-bank';
import { PayerFhirGatewayService } from './payer-fhir-gateway.service';
import {
  type ClearinghouseAdjudicationCallbackPayload,
  type ClearinghouseCommunicationStatus,
  NationalClearinghouseConnectorService,
} from './national-clearinghouse-connector.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Permissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequireFeature } from '../licensing/license.decorator';
import { SystemFeature } from '../licensing/enums/system-features.enum';
import { ClaimStatus, type Prisma } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';

const coerceMoneyInput = ({ value }: { value: unknown }) =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : value;

class EraLineItemInputDto {
  @IsString() @MinLength(1) @MaxLength(100) claimNumber!: string;
  @IsOptional() @IsString() @MaxLength(200) patientName?: string;
  @IsOptional() @IsDateString() serviceDate?: string;
  @Transform(coerceMoneyInput)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  billedAmount!: string;
  @IsOptional()
  @Transform(coerceMoneyInput)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  allowedAmount?: string;
  @Transform(coerceMoneyInput)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  paidAmount!: string;
  @IsOptional()
  @Transform(coerceMoneyInput)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  adjustmentAmount?: string;
  @IsOptional() @IsString() @MaxLength(100) adjustmentCode?: string;
  @IsOptional() @IsString() @MaxLength(500) adjustmentReason?: string;
  @IsOptional() @IsString() @MaxLength(100) denialCode?: string;
  @IsOptional() @IsString() @MaxLength(500) denialReason?: string;
}

class ProcessEraPayloadDto {
  @IsInt() @Min(1) insuranceProviderId!: number;
  @IsString() @MinLength(3) @MaxLength(100) eraNumber!: string;
  @IsOptional() @IsDateString() paymentDate?: string;
  @Transform(coerceMoneyInput)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  totalPaid!: string;
  @IsOptional() @IsString() @MaxLength(100) checkNumber?: string;
  @IsOptional() @IsString() @MaxLength(200) bankReference?: string;
  @IsOptional() @Allow() rawPayload?: Prisma.InputJsonValue;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => EraLineItemInputDto)
  lineItems!: EraLineItemInputDto[];
}

class PostEraFinancialDto {
  @IsUUID('4') requestId!: string;
  @IsString() @MinLength(5) @MaxLength(200) bankReference!: string;
  @Equals(true) confirmed!: boolean;
}

class RetrySettlementResultDto {
  @IsDateString() expectedNextAttemptAt!: string;
  @Equals(true) confirmed!: boolean;
}

class SettlementReviewDto {
  @IsUUID('4') requestId!: string;
  @IsInt() @Min(0) previousId!: number;
  @IsOptional() @IsInt() @Min(1) correctionId?: number;
  @IsIn(['ESCALATE', 'RETURN', 'LINK_REFERENCE', 'APPLY_CORRECTION']) action!:
    | 'ESCALATE'
    | 'RETURN'
    | 'LINK_REFERENCE'
    | 'APPLY_CORRECTION';
  @IsString() @MinLength(10) @MaxLength(500) note!: string;
  @Equals(true) confirmed!: boolean;
}

class RecordOperatorFeeNoteDto {
  @IsUUID('4') requestId!: string;
  @IsInt() @Min(1) reviewId!: number;
  @IsIn(['DEBIT_NOTE', 'CREDIT_NOTE']) kind!: 'DEBIT_NOTE' | 'CREDIT_NOTE';
  @IsString() @MinLength(3) @MaxLength(100) reference!: string;
  @IsOptional()
  @IsString()
  @MinLength(5)
  @MaxLength(120)
  bankReference?: string;
  @IsString() @Matches(MONEY_INPUT_PATTERN) amount!: string;
  @Equals(true) confirmed!: boolean;
}

class RequestOperatorOperationDto {
  @IsUUID('4') requestId!: string;
  @IsIn(['OFFSET', 'VOID', 'REVERSE', 'REVERSE_OFFSET']) kind!:
    | 'OFFSET'
    | 'VOID'
    | 'REVERSE'
    | 'REVERSE_OFFSET';
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(49)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  counterpartIds?: number[];
  @IsOptional() @IsInt() @Min(1) counterpartId?: number;
  @IsString() @MinLength(10) @MaxLength(500) reason!: string;
  @IsString() @MinLength(3) @MaxLength(120) evidenceRef!: string;
  @Equals(true) confirmed!: boolean;
}

class ApproveOperatorOperationDto {
  @IsUUID('4') requestId!: string;
  @Equals(true) confirmed!: boolean;
}

class MatchOperatorFeeNoteDto {
  @IsUUID('4') requestId!: string;
  @IsInt() @Min(1) bankLineId!: number;
  @Equals(true) confirmed!: boolean;
}

class ClosedCorrectionDto {
  @IsUUID('4') requestId!: string;
  @IsInt() @Min(1) previousId!: number;
  @IsInt() @Min(1) correctionId!: number;
  @Equals('POST_CLOSING') action!: 'POST_CLOSING';
  @IsString() @MinLength(10) @MaxLength(500) note!: string;
  @Equals(true) confirmed!: boolean;
}

class CreateClaimBatchDto {
  @IsInt() @Min(1) providerId!: number;
  @IsOptional() @IsInt() @Min(1) @Max(200) maxClaims?: number;
}

class ClearinghouseCommunicationAttachmentDto {
  @IsString() @MinLength(1) @MaxLength(200) filename!: string;
  @IsIn(['application/pdf', 'image/png', 'image/jpeg'])
  contentType!: 'application/pdf' | 'image/png' | 'image/jpeg';
  @IsString() @MinLength(4) @MaxLength(3_000_000) contentBase64!: string;
}

class RespondClearinghouseCommunicationDto {
  @IsString() @MinLength(3) @MaxLength(4000) responseText!: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => ClearinghouseCommunicationAttachmentDto)
  attachments?: ClearinghouseCommunicationAttachmentDto[];
}

class SubmitClaimBatchDto {
  @IsOptional() @IsUUID('4') requestId?: string;
  @IsOptional()
  @IsIn(['LOCAL_CLEARINGHOUSE', 'NPHIES'])
  channel?: 'LOCAL_CLEARINGHOUSE' | 'NPHIES';
}

class AdjudicateClaimDecisionDto {
  @IsInt() @Min(1) claimId!: number;
  @Transform(coerceMoneyInput)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  approvedAmount!: string;
  @IsOptional() @IsString() @MaxLength(100) denialCode?: string;
  @IsOptional() @IsString() @MaxLength(500) denialReason?: string;
  @IsOptional() @IsString() @MaxLength(500) adjustmentReason?: string;
}

class AdjudicateClaimBatchDto {
  @IsUUID('4') requestId!: string;
  @IsOptional() @IsDateString() paymentDate?: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => AdjudicateClaimDecisionDto)
  decisions!: AdjudicateClaimDecisionDto[];
}

const RATE_INPUT_PATTERN = /^0(\.\d{1,4})?$|^1(\.0{1,4})?$/;

class AccrueGatewayFeeDto {
  @IsUUID('4') requestId!: string;
  @Equals(true) confirmed!: boolean;
  @IsOptional()
  @Transform(coerceMoneyInput)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  flatFeePerClaim?: string;
  @IsOptional()
  @Transform(coerceMoneyInput)
  @IsString()
  @Matches(RATE_INPUT_PATTERN)
  feeRate?: string;
}

class SettleGatewayFeeDto {
  @IsUUID('4') requestId!: string;
  @Equals(true) confirmed!: boolean;
  @IsString() @MinLength(5) @MaxLength(200) bankReference!: string;
}

class BankStatementLineInputDto {
  @IsString() @MinLength(5) @MaxLength(200) bankReference!: string;
  @IsOptional() @IsDateString() transactionDate?: string;
  @IsIn(['CREDIT', 'DEBIT']) direction!: 'CREDIT' | 'DEBIT';
  @Transform(coerceMoneyInput)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  amount!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}

class ImportBankStatementDto {
  @IsUUID('4') requestId!: string;
  @IsInt() @Min(1) bankAccountId!: number;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => BankStatementLineInputDto)
  lines!: BankStatementLineInputDto[];
}

class ReconcileBankStatementDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(49)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  additionalLineIds?: number[];
  @IsUUID('4') requestId!: string;
  @Equals(true) confirmed!: boolean;
  @IsIn(['ERA', 'GATEWAY_FEE']) targetType!: 'ERA' | 'GATEWAY_FEE';
  @IsInt() @Min(1) targetId!: number;
}

class UpsertPayerIntegrationProfileDto {
  @IsInt() @Min(1) providerId!: number;
  @IsOptional() @IsString() @MaxLength(500) webhookUrl?: string;
  @IsOptional() @IsString() @MaxLength(300) mtlsSubjectDn?: string;
  @IsOptional() @IsString() @MaxLength(300) allowedScopes?: string;
}

class ExportFhirBatchBundleDto {
  @IsUUID('4') requestId!: string;
}

class FhirClaimResponseWebhookPayloadDto {
  @IsIn(['ClaimResponse']) resourceType!: 'ClaimResponse';
  @IsInt() @Min(1) batchId!: number;
  @IsOptional() @IsDateString() paymentDate?: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => AdjudicateClaimDecisionDto)
  decisions!: AdjudicateClaimDecisionDto[];
}

class InboundSignedClaimResponseWebhookDto {
  @IsString() @MinLength(5) @MaxLength(150) clientId!: string;
  @IsString() @MinLength(10) @MaxLength(200) apiKey!: string;
  @IsUUID('4') deliveryId!: string;
  @IsDateString() timestamp!: string;
  @IsString() @MinLength(71) @MaxLength(71) signature!: string;
  @IsOptional() @IsString() @MaxLength(300) mtlsClientSubjectDn?: string;
  @ValidateNested()
  @Type(() => FhirClaimResponseWebhookPayloadDto)
  fhirClaimResponse!: FhirClaimResponseWebhookPayloadDto;
}

class NationalClaimApprovalDto {
  @IsInt() @Min(1) claimId!: number;
  @IsString() @MinLength(1) @MaxLength(100) caseNumber!: string;
}

class DispatchBatchToClearinghouseDto {
  @IsString() @MinLength(2) @MaxLength(100) payerCode!: string;
  @IsUUID('4') requestId!: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => NationalClaimApprovalDto)
  approvals?: NationalClaimApprovalDto[];
}

class CheckNationalEligibilityDto {
  @IsString() @MinLength(2) @MaxLength(100) payerCode!: string;
  @IsString() @MinLength(2) @MaxLength(100) policyNumber!: string;
  @IsString() @MinLength(2) @MaxLength(100) memberNumber!: string;
  @IsOptional() @IsString() @MaxLength(50) nationalId?: string;
}

class DispatchPreAuthServiceItemDto {
  @IsString() @MinLength(1) @MaxLength(80) code!: string;
  @IsString() @MinLength(1) @MaxLength(200) name!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(999) quantity!: number;
  @Transform(coerceMoneyInput)
  @IsString()
  @Matches(/^(0|[1-9]\d{0,14})(\.\d{1,4})?$/)
  unitPrice!: string;
}

class DispatchPreAuthDiagnosisItemDto {
  @IsString() @MinLength(2) @MaxLength(40) code!: string;
  @IsOptional() @IsString() @MaxLength(200) display?: string;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

class DispatchPreAuthToClearinghouseDto {
  @IsString() @MinLength(2) @MaxLength(100) payerCode!: string;
  @IsUUID('4') requestId!: string;
  @IsOptional() @IsString() @MaxLength(40) icd10Code?: string;
  @IsOptional() @IsString() @MaxLength(80) serviceCode?: string;
  @IsOptional()
  @IsIn(['stat', 'normal', 'deferred'])
  priority?: 'stat' | 'normal' | 'deferred';
  @IsOptional() @IsString() @MaxLength(1000) clinicalJustification?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => DispatchPreAuthServiceItemDto)
  services?: DispatchPreAuthServiceItemDto[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => DispatchPreAuthDiagnosisItemDto)
  diagnoses?: DispatchPreAuthDiagnosisItemDto[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  attachmentIds?: number[];
}

class DispatchClaimAppealToClearinghouseDto {
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(120)
  originalDisbursementNumber?: string;
  @IsUUID('4') requestId!: string;
  @IsOptional()
  @Transform(coerceMoneyInput)
  @IsString()
  @Matches(MONEY_INPUT_PATTERN)
  disputedAmount?: string;
  @IsString() @MinLength(5) @MaxLength(1000) justification!: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  supportingDocRefs?: string[];
}

/**
 * واجهة تحكم دورة الإيرادات (Revenue Cycle Management)
 *
 * تشمل:
 * - إنشاء وإدارة المطالبات التأمينية
 * - فحص المطالبات قبل الإرسال
 * - تتبع المدفوعات والمرفوضات
 * - لوحة تحكم وتحليلات
 */
@ApiTags('rcm-claims')
@ApiBearerAuth()
@RequireFeature(SystemFeature.INSURANCE_INTEGRATION)
@Controller('rcm/claims')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ClaimController {
  private readonly logger = new Logger(ClaimController.name);

  constructor(
    private claimService: ClaimService,
    private denialService: DenialManagementService,
    private eraService: EraProcessingService,
    private batchService: BatchSubmissionService,
    private gatewayLedgerService: GatewayClearingLedgerService,
    private payerFhirGatewayService: PayerFhirGatewayService,
    private nationalClearinghouseConnector: NationalClearinghouseConnectorService,
  ) {}

  // ============================================
  // Claims CRUD
  // ============================================

  /**
   * إنشاء مطالبة من فاتورة
   */
  @ApiOperation({ summary: 'Create an insurance claim from an invoice' })
  @ApiResponse({ status: 201, description: 'Claim created successfully.' })
  @Post('claims')
  @Permissions('claims:create')
  async createClaim(
    @CurrentUser() user: JwtPayload,
    @Body() data: { invoiceId: number },
  ) {
    return this.claimService.createClaim(user.hospitalId, data.invoiceId);
  }

  /**
   * إنشاء مطالبات جماعية
   */
  @ApiOperation({ summary: 'Create multiple claims from multiple invoices' })
  @ApiResponse({
    status: 201,
    description: 'Batch claims created successfully.',
  })
  @Post('claims/batch')
  @Permissions('claims:create')
  async createBatchClaims(
    @CurrentUser() user: JwtPayload,
    @Body() data: { invoiceIds: number[] },
  ) {
    return this.claimService.createBatchClaims(
      user.hospitalId,
      data.invoiceIds,
    );
  }

  /**
   * قائمة المطالبات مع الفلترة
   */
  @ApiOperation({
    summary: 'Get a paginated list of claims with optional filters',
  })
  @ApiResponse({
    status: 200,
    description: 'List of claims retrieved successfully.',
  })
  @Get('claims')
  @Permissions('claims:read')
  async findClaims(
    @CurrentUser() user: JwtPayload,
    @Query('status') status?: ClaimStatus,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.claimService.findClaims(user.hospitalId, {
      status,
      fromDate: fromDate ? new Date(fromDate) : undefined,
      toDate: toDate ? new Date(toDate) : undefined,
      page: page ? parseInt(page) : undefined,
      limit: limit ? parseInt(limit) : undefined,
    });
  }

  /**
   * تفاصيل مطالبة
   */
  @ApiOperation({ summary: 'Get claim details by ID' })
  @ApiParam({ name: 'id', description: 'Claim ID' })
  @ApiResponse({
    status: 200,
    description: 'Claim details retrieved successfully.',
  })
  @Get('claims/:id')
  @Permissions('claims:read')
  async getClaimById(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.claimService.getClaimById(id, user?.hospitalId);
  }

  // ============================================
  // Scrubbing
  // ============================================

  /**
   * فحص مطالبة (Scrub)
   */
  @ApiOperation({ summary: 'Scrub a claim for coding and clinical errors' })
  @ApiParam({ name: 'id', description: 'Claim ID' })
  @ApiResponse({
    status: 200,
    description: 'Claim scrubbed successfully and results returned.',
  })
  @Post('claims/:id/scrub')
  @Permissions('claims:update')
  async scrubClaim(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.claimService.scrubClaim(id, user?.hospitalId);
  }

  // ============================================
  // Status Management
  // ============================================

  /**
   * تحديث حالة المطالبة (إرسال، قبول، إلخ)
   */
  @ApiOperation({ summary: 'Update claim status' })
  @ApiParam({ name: 'id', description: 'Claim ID' })
  @ApiResponse({
    status: 200,
    description: 'Claim status updated successfully.',
  })
  @Put('claims/:id/status')
  @Permissions('claims:update')
  async updateStatus(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtPayload,
    @Body() data: { status: ClaimStatus; notes?: string },
  ) {
    return this.claimService.updateClaimStatus(
      id,
      data.status,
      data.notes,
      user.sub,
      user?.hospitalId,
    );
  }

  /**
   * ترحيل دفعة على مطالبة
   */
  @ApiOperation({ summary: 'Post a payment to a claim' })
  @ApiParam({ name: 'id', description: 'Claim ID' })
  @ApiResponse({ status: 201, description: 'Payment posted successfully.' })
  @Post('claims/:id/payment')
  @Permissions('claims:update')
  async postPayment(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() data: ClaimPaymentDto,
  ) {
    return this.claimService.postPayment(id, data, user.hospitalId, user.sub);
  }

  /**
   * رفض مطالبة
   */
  @ApiOperation({ summary: 'Deny a claim with denial code and reason' })
  @ApiParam({ name: 'id', description: 'Claim ID' })
  @ApiResponse({ status: 201, description: 'Claim denied successfully.' })
  @Post('claims/:id/deny')
  @Permissions('claims:update')
  async denyClaim(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body()
    data: {
      denialCode: string;
      denialReason: string;
      appealDeadline?: string;
    },
  ) {
    return this.claimService.denyClaim(
      id,
      {
        ...data,
        appealDeadline: data.appealDeadline
          ? new Date(data.appealDeadline)
          : undefined,
      },
      user?.hospitalId,
    );
  }

  /**
   * تقديم استئناف
   */
  @ApiOperation({ summary: 'Submit an appeal for a denied claim' })
  @ApiParam({ name: 'id', description: 'Claim ID' })
  @ApiResponse({ status: 201, description: 'Appeal submitted successfully.' })
  @Post('claims/:id/appeal')
  @Permissions('claims:update')
  async appealClaim(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtPayload,
    @Body() data: { notes: string },
  ) {
    return this.claimService.appealClaim(
      id,
      data.notes,
      user.sub,
      user?.hospitalId,
    );
  }

  // ============================================
  // Dashboard & Analytics
  // ============================================

  /**
   * لوحة تحكم المطالبات
   */
  @ApiOperation({ summary: 'Get RCM dashboard statistics' })
  @ApiResponse({
    status: 200,
    description: 'RCM dashboard statistics retrieved successfully.',
  })
  @Get('dashboard')
  @Permissions('claims:read')
  async getDashboard(@CurrentUser() user: JwtPayload) {
    return this.claimService.getClaimsDashboard(user.hospitalId);
  }

  /**
   * تحليلات المرفوضات
   */
  @ApiOperation({ summary: 'Get analytics for claim denials' })
  @ApiResponse({
    status: 200,
    description: 'Denials analytics retrieved successfully.',
  })
  @Get('denials/analytics')
  @Permissions('claims:read')
  async getDenialAnalytics(
    @CurrentUser() user: JwtPayload,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
  ) {
    return this.denialService.getDenialAnalytics(
      user.hospitalId,
      fromDate ? new Date(fromDate) : undefined,
      toDate ? new Date(toDate) : undefined,
    );
  }

  /**
   * مواعيد الاستئناف القادمة
   */
  @ApiOperation({ summary: 'Get upcoming appeal deadlines' })
  @ApiQuery({ name: 'days', required: false, type: String })
  @ApiResponse({
    status: 200,
    description: 'Upcoming appeal deadlines retrieved successfully.',
  })
  @Get('denials/deadlines')
  @Permissions('claims:read')
  async getUpcomingDeadlines(
    @CurrentUser() user: JwtPayload,
    @Query('days') days?: string,
  ) {
    return this.denialService.getUpcomingAppealDeadlines(
      user.hospitalId,
      days ? parseInt(days) : 7,
    );
  }

  /**
   * معدل القبول من أول مرة
   */
  @ApiOperation({ summary: 'Get First Pass Rate KPI' })
  @ApiResponse({
    status: 200,
    description: 'First Pass Rate retrieved successfully.',
  })
  @Get('kpi/first-pass-rate')
  @Permissions('claims:read')
  async getFirstPassRate(
    @CurrentUser() user: JwtPayload,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
  ) {
    return this.denialService.getFirstPassRate(
      user.hospitalId,
      fromDate ? new Date(fromDate) : undefined,
      toDate ? new Date(toDate) : undefined,
    );
  }

  // ============================================
  // Electronic Remittance Advice (ERA)
  // ============================================

  @ApiOperation({ summary: 'List Electronic Remittance Advice files (ERA)' })
  @Get('era')
  @Permissions('claims:read')
  listEras(
    @CurrentUser() user: JwtPayload,
    @Query('providerId') providerId?: string,
    @Query('status') status?: string,
  ) {
    const parsedProviderId =
      providerId &&
      Number.isInteger(Number(providerId)) &&
      Number(providerId) > 0
        ? Number(providerId)
        : undefined;
    return this.eraService.listEras(user.hospitalId, {
      providerId: parsedProviderId,
      status: status || undefined,
    });
  }

  @Post('era/:id/supplement-results/:resultId/retry')
  @Permissions('insurance:manage')
  retrySupplementResult(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Param('resultId', new ParseUUIDPipe({ version: '4' })) resultId: string,
    @Body() input: RetrySettlementResultDto,
  ) {
    return this.eraService.requeueSupplementResult(
      user.hospitalId,
      user.sub,
      id,
      resultId,
      input.expectedNextAttemptAt,
    );
  }

  @ApiOperation({ summary: 'Get ERA details by ID' })
  @Get('era/:id')
  @Permissions('claims:read')
  getEraById(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.eraService.getEraById(user.hospitalId, id);
  }

  @ApiOperation({ summary: 'Ingest ERA payload and match internal claims' })
  @Post('era')
  @Permissions('claims:update')
  ingestEra(
    @CurrentUser() user: JwtPayload,
    @Body() data: ProcessEraPayloadDto,
  ) {
    return this.eraService.processEraPayload(data, user.hospitalId);
  }

  @ApiOperation({
    summary:
      'Atomically post ERA receipts and rejections into claim ledger and accounting',
  })
  @Post('era/:id/post')
  @Permissions('claims:update')
  postEraFinancialSettlement(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() data: PostEraFinancialDto,
  ) {
    return this.eraService.postEraFinancialSettlement(
      user.hospitalId,
      user.sub,
      id,
      data,
    );
  }

  // ============================================
  // National Clearinghouse Claim Batches
  // ============================================

  @ApiOperation({ summary: 'List clearinghouse claim batches' })
  @Get('batches')
  @Permissions('claims:read')
  listBatches(
    @CurrentUser() user: JwtPayload,
    @Query('providerId') providerId?: string,
    @Query('status') status?: string,
  ) {
    const parsedProviderId =
      providerId &&
      Number.isInteger(Number(providerId)) &&
      Number(providerId) > 0
        ? Number(providerId)
        : undefined;
    return this.batchService.listBatches(user.hospitalId, {
      providerId: parsedProviderId,
      status: status || undefined,
    });
  }

  @Post('batches/:id/operator-fee-notes')
  @Permissions('accounting:manage')
  recordOperatorFeeNote(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() input: RecordOperatorFeeNoteDto,
  ) {
    return this.batchService.recordOperatorFeeNote(
      user.hospitalId,
      user.sub,
      id,
      input,
    );
  }

  @Post('batches/:id/operator-fee-notes/:noteId/operations')
  @Permissions('accounting:manage')
  requestOperatorOperation(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Param('noteId', ParseIntPipe) noteId: number,
    @Body() input: RequestOperatorOperationDto,
  ) {
    return this.batchService.requestOperatorOperation(
      user.hospitalId,
      user.sub,
      id,
      noteId,
      input,
    );
  }

  @Post(
    'batches/:id/operator-fee-notes/:noteId/operations/:operationId/approve',
  )
  @Permissions('accounting:manage')
  approveOperatorOperation(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Param('noteId', ParseIntPipe) noteId: number,
    @Param('operationId', ParseIntPipe) operationId: number,
    @Body() input: ApproveOperatorOperationDto,
  ) {
    return this.batchService.approveOperatorOperation(
      user.hospitalId,
      user.sub,
      id,
      noteId,
      operationId,
      input,
    );
  }

  @Post('batches/:id/operator-fee-notes/:noteId/match')
  @Permissions('accounting:manage')
  matchOperatorFeeNote(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Param('noteId', ParseIntPipe) noteId: number,
    @Body() input: MatchOperatorFeeNoteDto,
  ) {
    return this.batchService.matchOperatorFeeNote(
      user.hospitalId,
      user.sub,
      id,
      noteId,
      input,
    );
  }

  @Post('batches/:id/settlement-review/closed')
  @Permissions('accounting:manage')
  postClosedCorrection(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() input: ClosedCorrectionDto,
  ) {
    return this.batchService.reviewSettlement(
      user.hospitalId,
      user.sub,
      id,
      input,
    );
  }

  @Post('batches/:id/settlement-results/:reviewId/retry')
  @Permissions('insurance:manage')
  retrySettlementResult(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Param('reviewId', ParseIntPipe) reviewId: number,
    @Body() input: RetrySettlementResultDto,
  ) {
    return this.batchService.requeueSettlementResult(
      user.hospitalId,
      user.sub,
      id,
      reviewId,
      input.expectedNextAttemptAt,
    );
  }

  @Post('batches/:id/settlement-review')
  @Permissions('insurance:manage')
  reviewSettlement(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() input: SettlementReviewDto,
  ) {
    return this.batchService.reviewSettlement(
      user.hospitalId,
      user.sub,
      id,
      input,
    );
  }

  @ApiOperation({ summary: 'Get clearinghouse claim batch by ID' })
  @Get('batches/:id')
  @Permissions('claims:read')
  getBatchById(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.batchService.getBatchById(user.hospitalId, id);
  }

  @ApiOperation({ summary: 'Create a claim batch for scrubbed claims' })
  @Post('batches')
  @Permissions('claims:update')
  createBatch(
    @CurrentUser() user: JwtPayload,
    @Body() data: CreateClaimBatchDto,
  ) {
    return this.batchService.createBatch(
      data.providerId,
      data.maxClaims ?? 100,
      user.hospitalId,
    );
  }

  @ApiOperation({
    summary: 'Submit claim batch through the national clearinghouse',
  })
  @Post('batches/:id/submit')
  @Permissions('claims:update')
  submitBatchToClearinghouse(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() data: SubmitClaimBatchDto,
  ) {
    return this.batchService.submitBatchToClearinghouse(
      id,
      user.sub,
      user.hospitalId,
      data,
    );
  }

  @ApiOperation({
    summary:
      'Adjudicate submitted claim batch in Payer Portal and generate ERA',
  })
  @Post('batches/:id/adjudicate')
  @Permissions('claims:update')
  adjudicateBatchInClearinghouse(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() data: AdjudicateClaimBatchDto,
  ) {
    return this.batchService.adjudicateBatchInClearinghouse(
      user.hospitalId,
      user.sub,
      id,
      {
        requestId: data.requestId,
        paymentDate: data.paymentDate,
        decisions: data.decisions,
      },
    );
  }

  // ============================================
  // National Gateway Clearing Fees (B2B) & Bank Statement Reconciliation
  // ============================================

  @ApiOperation({ summary: 'List B2B gateway clearing fee ledger entries' })
  @Get('gateway-fees')
  @Permissions('claims:read')
  listGatewayFeeLedger(
    @CurrentUser() user: JwtPayload,
    @Query('providerId') providerId?: string,
    @Query('status') status?: string,
  ) {
    const parsedProviderId =
      providerId &&
      Number.isInteger(Number(providerId)) &&
      Number(providerId) > 0
        ? Number(providerId)
        : undefined;
    return this.gatewayLedgerService.listFeeLedger(user.hospitalId, {
      providerId: parsedProviderId,
      status: status || undefined,
    });
  }

  @ApiOperation({
    summary: 'Accrue B2B gateway clearing fee for a closed clearinghouse batch',
  })
  @Post('batches/:id/gateway-fee')
  @Permissions('claims:update')
  accrueBatchClearingFee(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() data: AccrueGatewayFeeDto,
  ) {
    return this.gatewayLedgerService.accrueBatchClearingFee(
      user.hospitalId,
      user.sub,
      id,
      data,
    );
  }

  @ApiOperation({ summary: 'Settle accrued B2B gateway clearing fee entry' })
  @Post('gateway-fees/:id/settle')
  @Permissions('claims:update')
  settleGatewayClearingFee(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() data: SettleGatewayFeeDto,
  ) {
    return this.gatewayLedgerService.settleGatewayClearingFee(
      user.hospitalId,
      user.sub,
      id,
      data,
    );
  }

  @Get('clearing-bank-accounts')
  @Permissions('claims:read')
  clearingBanks(@CurrentUser() user: JwtPayload) {
    return this.gatewayLedgerService.listClearingBanks(user.hospitalId);
  }

  @ApiOperation({ summary: 'List imported bank statement lines' })
  @Get('bank-statements')
  @Permissions('claims:read')
  async listBankStatementLines(
    @CurrentUser() user: JwtPayload,
    @Query('direction') direction?: string,
    @Query('status') status?: string,
  ) {
    const lines = await this.gatewayLedgerService.listBankStatementLines(
      user.hospitalId,
      {
        direction: direction || undefined,
        status: status || undefined,
      },
    );
    return lines.map((line) => ({
      ...line,
      accountNumber: maskedAccountNumber(line.accountNumber),
    }));
  }

  @ApiOperation({
    summary: 'Import bank statement lines for clearing reconciliation',
  })
  @Post('bank-statements/import')
  @Permissions('claims:update')
  async importBankStatementLines(
    @CurrentUser() user: JwtPayload,
    @Body() data: ImportBankStatementDto,
  ) {
    const lines = await this.gatewayLedgerService.importBankStatementLines(
      user.hospitalId,
      user.sub,
      data,
    );
    return lines.map((line) => ({
      ...line,
      accountNumber: maskedAccountNumber(line.accountNumber),
    }));
  }

  @ApiOperation({
    summary:
      'Reconcile a bank statement line against an ERA or a B2B gateway fee entry',
  })
  @Post('bank-statements/:id/reconcile')
  @Permissions('claims:update')
  async reconcileBankStatementLine(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() data: ReconcileBankStatementDto,
  ) {
    const line = await this.gatewayLedgerService.reconcileBankStatementLine(
      user.hospitalId,
      user.sub,
      id,
      data,
    );
    return { ...line, accountNumber: maskedAccountNumber(line.accountNumber) };
  }

  // ============================================
  // Layer 5: Payer FHIR R4 & HMAC-SHA256 Signed Webhooks
  // ============================================

  @ApiOperation({
    summary: 'List external payer FHIR/webhook integration profiles',
  })
  @Get('payer-gateway/profiles')
  @Permissions('claims:read')
  listPayerIntegrationProfiles(@CurrentUser() user: JwtPayload) {
    return this.payerFhirGatewayService.listIntegrationProfiles(
      user.hospitalId,
    );
  }

  @ApiOperation({
    summary: 'Configure or rotate external payer FHIR/webhook credentials',
  })
  @Post('payer-gateway/profiles')
  @Permissions('claims:update')
  upsertPayerIntegrationProfile(
    @CurrentUser() user: JwtPayload,
    @Body() data: UpsertPayerIntegrationProfileDto,
  ) {
    return this.payerFhirGatewayService.upsertIntegrationProfile(
      user.hospitalId,
      user.sub,
      data,
    );
  }

  @ApiOperation({
    summary:
      'Export a submitted or closed claim batch as an HMAC-signed HL7 FHIR R4 Bundle',
  })
  @Post('batches/:id/fhir-bundle')
  @Permissions('claims:update')
  exportBatchAsSignedFhirBundle(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() data: ExportFhirBatchBundleDto,
  ) {
    return this.payerFhirGatewayService.exportBatchAsSignedFhirBundle(
      user.hospitalId,
      user.sub,
      id,
      data,
    );
  }

  @ApiOperation({
    summary: 'List outbound/inbound signed payer FHIR webhook events',
  })
  @Get('payer-gateway/webhooks')
  @Permissions('claims:read')
  listPayerWebhookEvents(
    @CurrentUser() user: JwtPayload,
    @Query('providerId') providerId?: string,
  ) {
    const parsedProviderId =
      providerId &&
      Number.isInteger(Number(providerId)) &&
      Number(providerId) > 0
        ? Number(providerId)
        : undefined;
    return this.payerFhirGatewayService.listWebhookEvents(
      user.hospitalId,
      parsedProviderId,
    );
  }

  @ApiOperation({
    summary:
      'Process an inbound HMAC-SHA256 signed FHIR R4 ClaimResponse webhook from a payer',
  })
  @Post('payer-gateway/webhooks/claim-response')
  @Permissions('claims:update')
  processInboundSignedClaimResponseWebhook(
    @CurrentUser() user: JwtPayload,
    @Body() data: InboundSignedClaimResponseWebhookDto,
  ) {
    return this.payerFhirGatewayService.processInboundSignedClaimResponseWebhook(
      user.hospitalId,
      user.sub,
      data,
    );
  }

  @ApiOperation({
    summary:
      'Inspect standalone National Clearinghouse connector configuration status (redacted secrets)',
  })
  @Get('clearinghouse/status')
  @Permissions('claims:read')
  getClearinghouseConnectorStatus() {
    return this.nationalClearinghouseConnector.getConnectorStatus();
  }

  @ApiOperation({
    summary:
      'Check live beneficiary eligibility & cross-hospital annual ceiling against the National Clearinghouse',
  })
  @Post('clearinghouse/eligibility')
  @Permissions('claims:read')
  checkNationalEligibility(
    @CurrentUser() user: JwtPayload,
    @Body() data: CheckNationalEligibilityDto,
  ) {
    return this.nationalClearinghouseConnector.checkNationalEligibility(
      user.hospitalId,
      user.sub,
      data,
    );
  }

  @ApiOperation({
    summary:
      'Dispatch a SarayaERP PreAuthorization request to the standalone National Health Insurance Clearinghouse',
  })
  @Post('clearinghouse/pre-auths/:id/dispatch')
  @Permissions('claims:update')
  dispatchPreAuthToNationalClearinghouse(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() data: DispatchPreAuthToClearinghouseDto,
  ) {
    return this.nationalClearinghouseConnector.dispatchPreAuthToClearinghouse(
      user.hospitalId,
      user.sub,
      id,
      data,
    );
  }

  @ApiOperation({
    summary:
      'Dispatch a SarayaERP claim batch to the standalone National Health Insurance Clearinghouse (HL7 FHIR R4)',
  })
  @Post('batches/:id/clearinghouse-dispatch')
  @Permissions('claims:update')
  dispatchBatchToNationalClearinghouse(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() data: DispatchBatchToClearinghouseDto,
  ) {
    return this.nationalClearinghouseConnector.submitBatchToClearinghouse(
      user.hospitalId,
      user.sub,
      id,
      data,
    );
  }

  @ApiOperation({
    summary:
      'Appeal a national claim before settlement or request a supplement against its posted disbursement',
  })
  @Post(':id/clearinghouse/appeal')
  @Permissions('claims:update')
  dispatchClaimAppealToNationalClearinghouse(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() data: DispatchClaimAppealToClearinghouseDto,
  ) {
    return this.nationalClearinghouseConnector.dispatchClaimAppealToClearinghouse(
      user.hospitalId,
      user.sub,
      id,
      data,
    );
  }

  @ApiOperation({
    summary:
      'List clinical/billing clarification requests (COMMUNICATION_REQUESTED) from the National Clearinghouse',
  })
  @Get('clearinghouse/communications')
  @Permissions('claims:read')
  listClearinghouseCommunications(
    @CurrentUser() user: JwtPayload,
    @Query('status') status?: string,
  ) {
    const raw = (status || '').trim().toUpperCase();
    let normalizedStatus: ClearinghouseCommunicationStatus | undefined;
    if (raw && raw !== 'ALL') {
      if (raw !== 'OPEN' && raw !== 'RESPONDED' && raw !== 'CLOSED') {
        throw new BadRequestException(
          'قيمة status غير صالحة (المسموح: OPEN أو RESPONDED أو CLOSED)',
        );
      }
      normalizedStatus = raw;
    }
    return this.nationalClearinghouseConnector.listClearinghouseCommunications(
      user.hospitalId,
      normalizedStatus,
    );
  }

  @ApiOperation({
    summary:
      'Submit a hospital response (with optional PDF/PNG/JPEG attachments) to a National Clearinghouse clarification request',
  })
  @Post('clearinghouse/communications/:id/respond')
  @Permissions('claims:update')
  respondToClearinghouseCommunication(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() data: RespondClearinghouseCommunicationDto,
  ) {
    return this.nationalClearinghouseConnector.respondToClearinghouseCommunication(
      user.hospitalId,
      user.sub,
      id,
      data,
    );
  }

  @ApiOperation({
    summary:
      'Ingest an HMAC-SHA256 signed ClaimResponse adjudication callback from the standalone National Clearinghouse',
  })
  @Post('clearinghouse/callback')
  @Permissions('claims:update')
  ingestClearinghouseCallback(
    @CurrentUser() user: JwtPayload,
    @Headers('x-saraya-delivery-id') deliveryId: string,
    @Headers('x-saraya-timestamp') timestamp: string,
    @Headers('x-saraya-signature') signature: string,
    @Body() payload: ClearinghouseAdjudicationCallbackPayload,
  ) {
    return this.nationalClearinghouseConnector.ingestClearinghouseAdjudicationCallback(
      user.hospitalId,
      user.sub,
      { deliveryId, timestamp, signature },
      payload,
    );
  }
}
