import { openCommunicationFile, sealCommunicationFile } from '../common/communication-files';
import { ClearinghouseRateLimits } from '../common/rate-limit';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  ActorType,
  AppealStatus,
  BatchStatus,
  ClaimEnvelopeStatus,
  CommunicationStatus,
  CommunicationTargetType,
  ContractStatus,
  PlatformInvoiceStatus,
  PolicyStatus,
  PreAuthStatus,
  Prisma,
  ReservationStatus,
  SettlementChannel,
  UserRole,
} from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AuditChainService } from '../audit/audit-chain.service';
import type { ClearinghouseJwtPayload } from '../auth/auth.types';
import { computeHmacSignature, sha256Hex, verifyHmacSignature } from '../common/utils/crypto.util';
import { adjudicateServices, requestedServices, type PendingAllocations } from './preauth-lines';
import { Money } from '../common/utils/money.util';
import { FhirR4Service } from '../fhir/fhir-r4.service';
import { OutboxService } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { MONEY_INPUT_PATTERN } from './clearing.dto';
import type {
  AdjudicateBatchDto,
  CheckEligibilityDto,
  CreateBeneficiaryPolicyDto,
  CreateCommunicationRequestDto,
  CreateIntegrationClientDto,
  CreateNetworkContractDto,
  CreatePayerOrgDto,
  CreatePortalUserDto,
  CreateProviderOrgDto,
  DecideClaimAppealDto,
  DecidePreAuthDto,
  GeneratePlatformInvoiceDto,
  RecordPlatformInvoicePaymentDto,
  RespondCommunicationDto,
  ReviewSingleClaimDto,
  SettleClaimBatchDto,
  SettlementCorrectionDto,
  SupplementResultDto,
  SettlementResultDto,
  SubmitClaimAppealDto,
  SubmitClaimBatchDto,
  SubmitPreAuthDto,
  TestWebhookDto,
  UpdateContractStatusDto,
  UpdateOrgSettingsDto,
} from './clearing.dto';

const ICD10_CODE_PATTERN = /^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$/i;

export type ScrubbingFinding = {
  externalClaimId: string;
  severity: 'ERROR' | 'WARNING';
  code: string;
  message: string;
};

@Injectable()
export class ClearingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ClearingService.name);
  private reservationSweepTimer: NodeJS.Timeout | null = null;
  private isSweepingReservations = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly fhir: FhirR4Service,
    private readonly outbox: OutboxService,
    private readonly audit: AuditChainService,
    private readonly limits: ClearinghouseRateLimits,
  ) {}

  onModuleInit() {
    if (
      process.env.NODE_ENV !== 'test' &&
      process.env.RESERVATION_SWEEP_ENABLED !== 'false'
    ) {
      const intervalMs = Number(
        process.env.RESERVATION_SWEEP_INTERVAL_MS || 300000,
      );
      this.reservationSweepTimer = setInterval(() => {
        if (this.isSweepingReservations) return;
        this.isSweepingReservations = true;
        this.expireStaleReservations({
          actorType: ActorType.CLEARINGHOUSE_OPERATOR,
          sub: 'system-reservation-sweeper',
        } as unknown as ClearinghouseJwtPayload)
          .catch((err) => {
            this.logger.warn(
              `Reservation sweep error: ${err instanceof Error ? err.message : String(err)}`,
            );
          })
          .finally(() => {
            this.isSweepingReservations = false;
          });
      }, intervalMs);
    }
  }

  onModuleDestroy() {
    if (this.reservationSweepTimer) {
      clearInterval(this.reservationSweepTimer);
      this.reservationSweepTimer = null;
    }
  }

  private async lockPolicyCoverage(
    tx: Prisma.TransactionClient,
    policyId: number,
  ) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clh-policy-cap:${policyId}`}, 0))`;
  }

  private assertProviderOrg(actor: ClearinghouseJwtPayload): number {
    if (actor.actorType !== ActorType.PROVIDER || !actor.providerOrgId) {
      throw new ForbiddenException('رمز الطرف لا يحمل هوية مقدم خدمة معتمد');
    }
    return actor.providerOrgId;
  }

  private assertPayerOrg(actor: ClearinghouseJwtPayload): number {
    if (actor.actorType !== ActorType.PAYER || !actor.payerOrgId) {
      throw new ForbiddenException('رمز الطرف لا يحمل هوية جهة ضامنة معتمدة');
    }
    return actor.payerOrgId;
  }

  private async resolveActiveContractAndPolicy(
    tx: Prisma.TransactionClient,
    providerOrgId: number,
    payerCode: string,
    policyNumber: string,
    memberNumber: string,
  ) {
    const now = new Date();
    const payer = await tx.payerOrganization.findFirst({
      where: { code: payerCode.trim(), isActive: true },
    });
    if (!payer) {
      throw new NotFoundException(`الجهة الضامنة (${payerCode}) غير مسجلة أو غير نشطة`);
    }

    const contract = await tx.networkContract.findFirst({
      where: {
        providerOrgId,
        payerOrgId: payer.id,
        status: ContractStatus.ACTIVE,
        effectiveFrom: { lte: now },
        effectiveTo: { gte: now },
      },
    });
    if (!contract) {
      throw new ForbiddenException(
        'لا يوجد عقد شبكي نشط وساري بين هذه المؤسسة والجهة الضامنة',
      );
    }

    const policy = await tx.nationalBeneficiaryPolicy.findFirst({
      where: {
        payerOrgId: payer.id,
        policyNumber: policyNumber.trim(),
        memberNumber: memberNumber.trim(),
      },
      include: { ledger: true },
    });
    if (!policy) {
      throw new NotFoundException('وثيقة المستفيد غير مسجلة في المنصة الوطنية');
    }

    if (
      policy.status !== PolicyStatus.ACTIVE ||
      policy.effectiveFrom > now ||
      policy.effectiveTo < now
    ) {
      throw new BadRequestException('وثيقة المستفيد غير سارية أو معلّقة');
    }

    return { payer, contract, policy };
  }

  private computeLedgerSummary(policy: {
    id: number;
    annualLimit: Prisma.Decimal;
    copayPercent: Prisma.Decimal;
    currency: string;
    ledger?: {
      usedAmount: Prisma.Decimal;
      reservedAmount: Prisma.Decimal;
      settledAmount: Prisma.Decimal;
    } | null;
  }) {
    const annualLimit = Money.decimal(policy.annualLimit);
    const usedAmount = Money.decimal(policy.ledger?.usedAmount ?? 0);
    const reservedAmount = Money.decimal(policy.ledger?.reservedAmount ?? 0);
    const settledAmount = Money.decimal(policy.ledger?.settledAmount ?? 0);
    const consumedTotal = Money.addDecimal(usedAmount, reservedAmount);
    const remainingRaw = Money.subtractDecimal(annualLimit, consumedTotal);
    const remainingAmount = remainingRaw.lt(0) ? Money.decimal(0) : remainingRaw;

    return {
      policyId: policy.id,
      currency: policy.currency,
      annualLimit: Money.toDbString(annualLimit),
      usedAmount: Money.toDbString(usedAmount),
      reservedAmount: Money.toDbString(reservedAmount),
      settledAmount: Money.toDbString(settledAmount),
      remainingAmount: Money.toDbString(remainingAmount),
      copayPercent: Money.toRateDbString(policy.copayPercent),
    };
  }

  // =====================================================
  // PROVIDER PORTAL SERVICES
  // =====================================================

  async checkEligibility(
    actor: ClearinghouseJwtPayload,
    dto: CheckEligibilityDto,
  ) {
    const providerOrgId = this.assertProviderOrg(actor);
    return this.prisma.$transaction(async (tx) => {
      const { payer, contract, policy } =
        await this.resolveActiveContractAndPolicy(
          tx,
          providerOrgId,
          dto.payerCode,
          dto.policyNumber,
          dto.memberNumber,
        );

      if (dto.nationalId && dto.nationalId.trim() !== policy.nationalId) {
        throw new BadRequestException('الرقم الوطني لا يطابق الوثيقة المسجلة');
      }

      const ledgerSummary = this.computeLedgerSummary(policy);
      const coverage = this.fhir.buildCoverageResource({
        id: `cov-${policy.id}`,
        globalPatientId: policy.globalPatientId,
        beneficiaryName: policy.beneficiaryName,
        payerCode: payer.code,
        payerName: payer.nameAr,
        memberNumber: policy.memberNumber,
        policyNumber: policy.policyNumber,
        effectiveFrom: policy.effectiveFrom,
        effectiveTo: policy.effectiveTo,
      });

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId,
        payerOrgId: payer.id,
        action: 'ELIGIBILITY_CHECK',
        entityType: 'NationalBeneficiaryPolicy',
        entityId: policy.id,
        details: {
          contractCode: contract.contractCode,
          remainingAmount: ledgerSummary.remainingAmount,
        },
      });

      return {
        eligible: true,
        contractCode: contract.contractCode,
        payer: {
          id: payer.id,
          code: payer.code,
          nameAr: payer.nameAr,
          payerType: payer.payerType,
        },
        beneficiary: {
          beneficiaryName: policy.beneficiaryName,
          nationalId: policy.nationalId,
          globalPatientId: policy.globalPatientId,
          memberNumber: policy.memberNumber,
          policyNumber: policy.policyNumber,
          planCode: policy.planCode,
        },
        coverage: ledgerSummary,
        fhirCoverage: coverage,
      };
    });
  }

  async submitPreAuth(actor: ClearinghouseJwtPayload, dto: SubmitPreAuthDto) {
    const providerOrgId = this.assertProviderOrg(actor);
    if (!Money.isPositive(dto.requestedAmount)) {
      throw new BadRequestException('المبلغ المطلوب يجب أن يكون أكبر من صفر');
    }

    if (dto.fhirClaim) {
      this.fhir.validateFhirClaim(dto.fhirClaim);
    }

    const lines = requestedServices(dto);
    return this.prisma.$transaction(async (tx) => {
      const externalRequestId = dto.externalRequestId.trim();
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${externalRequestId}, 0))`;
      const existing = await tx.preAuthCase.findUnique({
        where: { externalRequestId },
        include: {
          serviceLines: { orderBy: { sequence: 'asc' } },
          payer: { select: { code: true } },
          policy: { select: { policyNumber: true, memberNumber: true } },
        },
      });
      if (existing) {
        if (existing.providerOrgId !== providerOrgId) {
          throw new ConflictException('معرّف الطلب مستخدم لمنشأة أخرى');
        }
        if (existing.payer.code !== dto.payerCode.trim() || existing.policy.policyNumber !== dto.policyNumber.trim() ||
            existing.policy.memberNumber !== dto.memberNumber.trim() || existing.serviceCode !== dto.serviceCode.trim() ||
            existing.currency !== (dto.currency || 'LYD') || !Money.eq(existing.requestedAmount, dto.requestedAmount) ||
            existing.serviceLines.length !== lines.length || lines.some((line, i) =>
              line.serviceCode !== existing.serviceLines[i].serviceCode ||
              !Money.eq(line.requestedAmount, existing.serviceLines[i].requestedAmount)))
          throw new ConflictException('تغيرت هوية الموافقة أو بنودها بعد الإرسال');
        return existing;
      }

      const provider = await tx.providerOrganization.findUniqueOrThrow({
        where: { id: providerOrgId },
      });
      const { payer, contract, policy } =
        await this.resolveActiveContractAndPolicy(
          tx,
          providerOrgId,
          dto.payerCode,
          dto.policyNumber,
          dto.memberNumber,
        );

      if (dto.currency && dto.currency !== policy.currency)
        throw new BadRequestException('عملة الموافقة لا تطابق الوثيقة');
      const caseNumber = `PA-LY-${Date.now()}-${randomBytes(3).toString('hex').toUpperCase()}`;
      const baseFhirClaim =
        dto.fhirClaim ??
        this.fhir.buildClaimResource({
          id: caseNumber,
          use: 'preauthorization',
          priority: dto.priority ?? 'normal',
          patientId: policy.globalPatientId,
          patientName: policy.beneficiaryName,
          globalPatientId: policy.globalPatientId,
          providerCode: provider.code,
          providerName: provider.nameAr,
          payerCode: payer.code,
          payerName: payer.nameAr,
          coverageId: `cov-${policy.id}`,
          icd10Code: dto.icd10Code.trim(),
          currency: dto.currency || policy.currency,
          items: [
            {
              serviceCode: dto.serviceCode.trim(),
              serviceDisplay: dto.serviceDescription.trim(),
              quantity: 1,
              unitPrice: dto.requestedAmount,
              netAmount: dto.requestedAmount,
            },
          ],
          totalAmount: dto.requestedAmount,
        });

      const attachmentRefs = (dto.attachments ?? []).map((att) => ({
        ...(att.attachmentId !== undefined
          ? { attachmentId: att.attachmentId }
          : {}),
        category: att.category?.trim() || 'MEDICAL_REPORT',
        filename: att.filename.trim(),
        contentType: att.contentType.trim(),
        sizeBytes: att.sizeBytes,
        sha256: att.sha256.toLowerCase(),
      }));

      const existingSupportingInfo = Array.isArray(
        (baseFhirClaim as Record<string, unknown>).supportingInfo,
      )
        ? ((baseFhirClaim as Record<string, unknown>)
            .supportingInfo as unknown[])
        : [];

      const fhirClaimPayload: Record<string, unknown> =
        attachmentRefs.length > 0 && existingSupportingInfo.length === 0
          ? {
              ...baseFhirClaim,
              supportingInfo: attachmentRefs.map((att, idx) => ({
                sequence: idx + 1,
                category: {
                  coding: [
                    {
                      system:
                        'http://terminology.hl7.org/CodeSystem/claiminformationcategory',
                      code: 'attachment',
                    },
                  ],
                },
                valueAttachment: {
                  contentType: att.contentType,
                  title: att.filename,
                  size: att.sizeBytes,
                  hash: Buffer.from(att.sha256, 'hex').toString('base64'),
                },
                extension: [
                  {
                    url: 'https://nchic.gov.ly/fhir/StructureDefinition/attachment-sha256',
                    valueString: att.sha256,
                  },
                ],
              })),
            }
          : baseFhirClaim;

      const created = await tx.preAuthCase.create({
        data: {
          caseNumber,
          externalRequestId: dto.externalRequestId.trim(),
          providerOrgId,
          payerOrgId: payer.id,
          contractId: contract.id,
          policyId: policy.id,
          sourceSystem: provider.hisVendor,
          externalRefId: dto.externalRefId?.trim() || null,
          serviceCode: dto.serviceCode.trim(),
          serviceDescription: dto.serviceDescription.trim(),
          icd10Code: dto.icd10Code.trim(),
          clinicalJustification: dto.clinicalJustification.trim(),
          requestedAmount: Money.toDbString(dto.requestedAmount),
          currency: dto.currency || policy.currency,
          status: PreAuthStatus.PENDING,
          ...(lines.length ? { serviceLines: { create: lines } } : {}),
          fhirClaimPayload: fhirClaimPayload as Prisma.InputJsonValue,
        },
        include: {
          serviceLines: { orderBy: { sequence: 'asc' } },
          provider: { select: { id: true, code: true, nameAr: true, hisVendor: true } },
          payer: { select: { id: true, code: true, nameAr: true, payerType: true } },
          policy: {
            select: {
              id: true,
              beneficiaryName: true,
              policyNumber: true,
              memberNumber: true,
              annualLimit: true,
            },
          },
        },
      });

      await this.outbox.enqueueInTransaction(tx, {
        targetActorType: ActorType.PAYER,
        targetOrgId: payer.id,
        eventType: 'PREAUTH_REQUESTED',
        entityType: 'PreAuthCase',
        entityId: created.id,
        targetUrl: payer.webhookUrl,
        payload: {
          caseNumber: created.caseNumber,
          providerCode: provider.code,
          payerCode: payer.code,
          fhirClaim: fhirClaimPayload,
        },
      });

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId,
        payerOrgId: payer.id,
        action: 'SUBMIT_PREAUTH_TO_CLEARINGHOUSE',
        entityType: 'PreAuthCase',
        entityId: created.id,
        details: {
          caseNumber: created.caseNumber,
          requestedAmount: Money.toDbString(created.requestedAmount),
          sourceSystem: created.sourceSystem,
          attachmentCount: attachmentRefs.length,
          ...(attachmentRefs.length > 0
            ? { attachmentSha256s: attachmentRefs.map((a) => a.sha256) }
            : {}),
        },
      });

      return created;
    });
  }

  listProviderPreAuths(actor: ClearinghouseJwtPayload) {
    const providerOrgId = this.assertProviderOrg(actor);
    return this.prisma.preAuthCase.findMany({
      where: { providerOrgId },
      include: {
        serviceLines: { orderBy: { sequence: 'asc' } },
        payer: { select: { id: true, code: true, nameAr: true, payerType: true } },
        policy: {
          select: {
            id: true,
            beneficiaryName: true,
            policyNumber: true,
            memberNumber: true,
          },
        },
      },
      orderBy: { id: 'desc' },
    });
  }

  listProviderContracts(actor: ClearinghouseJwtPayload) {
    const providerOrgId = this.assertProviderOrg(actor);
    return this.prisma.networkContract.findMany({
      where: { providerOrgId },
      include: {
        payer: { select: { id: true, code: true, nameAr: true, payerType: true } },
      },
      orderBy: { id: 'desc' },
    });
  }

  private async extractStructuredClaims(
    dto: SubmitClaimBatchDto,
    providerOrgId: number,
    tx: Prisma.TransactionClient,
  ) {
    let structuredClaims = dto.claims?.map((claim) => ({ ...claim })) ?? [];
    this.limits.assertBatchSize(structuredClaims.length);
    if (dto.fhirBundle) {
      const validatedClaims = this.fhir.validateFhirBundle(dto.fhirBundle);
      this.limits.assertBatchSize(validatedClaims.length);
      if (structuredClaims.length && structuredClaims.length !== validatedClaims.length) {
        throw new BadRequestException('عدد المطالبات لا يطابق حزمة FHIR');
      }
      const references = validatedClaims.map((claim) => {
        const insurance = claim.insurance as Array<{ preAuthRef?: unknown }>;
        if (!insurance.some((entry) => entry?.preAuthRef !== undefined)) return null;
        const refs = insurance[0]?.preAuthRef;
        if (insurance.length !== 1 || !Array.isArray(refs) || refs.length !== 1 ||
            typeof refs[0] !== 'string' || !refs[0].trim()) {
          throw new BadRequestException('يلزم مرجع موافقة واحد واضح لكل مطالبة');
        }
        return refs[0].trim();
      });
      const fhirClaims = validatedClaims.map((fc, idx) => {
        const totalObj = fc.total as { value: number; currency: string };
        if (references[idx] && (totalObj.currency !== (dto.currency || 'LYD') ||
            !MONEY_INPUT_PATTERN.test(String(totalObj.value))))
          throw new BadRequestException('تختلف عملة المطالبة المرتبطة أو دقة مبلغها عن عقد الموافقة');
        const diagArr = fc.diagnosis as Array<{
          diagnosisCodeableConcept?: { coding?: Array<{ code?: string }> };
        }>;
        const itemsArr = fc.item as Array<{
          productOrService?: { coding?: Array<{ code?: string }> };
        }>;
        const insArr = fc.insurance as Array<{
          coverage?: { reference?: string };
          preAuthRef?: string[];
        }>;
        const patientIdent = (fc.patient as { identifier?: { value?: string } })
          ?.identifier?.value;
        const extId =
          (fc.identifier as Array<{ value?: string }> | undefined)?.[0]
            ?.value || `${dto.externalBatchId}-C-${idx + 1}`;
        return {
          externalClaimId: extId,
          policyNumber:
            insArr?.[0]?.coverage?.reference?.replace('Coverage/', '') || '',
          memberNumber: patientIdent || '',
          icd10Code:
            diagArr?.[0]?.diagnosisCodeableConcept?.coding?.[0]?.code || 'R69',
          serviceCodes: itemsArr.map(
            (it) => it.productOrService?.coding?.[0]?.code || 'SRV-1',
          ),
          claimedAmount: Money.toDbString(totalObj.value),
        };
      });
      if (!structuredClaims.length) structuredClaims = fhirClaims;
      else if (structuredClaims.some((item, i) => {
        const fc = fhirClaims[i];
        return (item.preAuthCaseId && !references[i]) || item.externalClaimId !== fc.externalClaimId ||
          item.policyNumber !== fc.policyNumber || item.memberNumber !== fc.memberNumber ||
          item.icd10Code !== fc.icd10Code ||
          !Money.eq(item.claimedAmount, fc.claimedAmount) ||
          JSON.stringify(item.serviceCodes) !== JSON.stringify(fc.serviceCodes);
      })) throw new BadRequestException('بيانات المطالبة لا تطابق حزمة FHIR');
      const numbers = references.filter((ref): ref is string => ref !== null);
      if (numbers.length) {
        const cases = await tx.preAuthCase.findMany({
          where: { providerOrgId, caseNumber: { in: numbers } },
          select: { id: true, caseNumber: true },
        });
        references.forEach((ref, index) => {
          if (!ref) return;
          const id = cases.find((pa) => pa.caseNumber === ref)?.id;
          const claim = structuredClaims[index];
          const identifiers = validatedClaims[index].identifier as Array<{ value?: string }> | undefined;
          if (!id || (claim.preAuthCaseId && claim.preAuthCaseId !== id) ||
              (dto.claims?.length && identifiers?.[0]?.value !== claim.externalClaimId))
            throw new BadRequestException('مرجع الموافقة الوطنية لا يطابق المطالبة أو المؤسسة');
          claim.preAuthCaseId = id;
        });
      }
    }

    if (!structuredClaims.length) {
      throw new BadRequestException(
        'يلزم إرسال مطالبة واحدة على الأقل أو حزمة FHIR R4 صالحة',
      );
    }
    if (structuredClaims.some((claim) => typeof claim.externalClaimId !== 'string' || !claim.externalClaimId.trim()))
      throw new BadRequestException('رقم المطالبة مطلوب');
    if (new Set(structuredClaims.map((claim) => claim.externalClaimId.trim())).size !== structuredClaims.length)
      throw new BadRequestException('تكرر رقم المطالبة داخل الدفعة');
    return structuredClaims;
  }

  // Called after the ordered case locks on submission. Preview takes no locks and never writes.
  private async readBatchApprovals(
    tx: Prisma.TransactionClient, providerOrgId: number, payerOrgId: number,
    currency: string, claims: Array<{ preAuthCaseId?: number }>,
  ) {
    const ids = [...new Set(claims.flatMap(c => c.preAuthCaseId ? [c.preAuthCaseId] : []))];
    const rows = ids.length ? await tx.preAuthCase.findMany({
      where: {
        id: { in: ids }, providerOrgId, payerOrgId, currency,
        status: { in: [PreAuthStatus.APPROVED, PreAuthStatus.PARTIALLY_APPROVED] },
        reservation: { is: { status: ReservationStatus.ACTIVE, providerOrgId, payerOrgId } },
      },
      select: {
        id: true, policyId: true, caseNumber: true, serviceCode: true, status: true,
        approvedAmount: true, expiresAt: true,
        reservation: { select: { policyId: true, expiresAt: true } },
        serviceLines: { select: { sequence: true, serviceCode: true, approvedAmount: true, allocatedAmount: true } },
        _count: { select: { claimEnvelopes: true } },
      },
    }) : [];
    return new Map(rows.map(row => [row.id, row]));
  }

  private findClaimApproval(
    approvals: Awaited<ReturnType<ClearingService['readBatchApprovals']>>,
    id: number, policyId: number, serviceCodes: string[], claimedAmount: string, allocations: PendingAllocations,
  ) {
    const now = new Date();
    const approval = approvals.get(id);
    if (!approval?.approvedAmount || new Set(serviceCodes).size !== 1 || approval.policyId !== policyId ||
        approval.reservation?.policyId !== policyId || approval.reservation.expiresAt <= now ||
        (approval.expiresAt && approval.expiresAt <= now)) return null;
    // The claim contract carries one payable total. Never guess its split between distinct services.
    if (!approval.serviceLines.length) {
      const key = `${id}:0`;
      if (approval._count.claimEnvelopes || allocations.has(key) || serviceCodes[0] !== approval.serviceCode)
        return null;
      allocations.set(key, { preAuthCaseId: id, sequence: 0, amount: claimedAmount });
      return approval;
    }
    const line = approval.serviceLines.find(l => l.serviceCode === serviceCodes[0]);
    if (!line?.approvedAmount) return null;
    const key = `${id}:${line.sequence}`;
    const amount = Money.addDecimal(allocations.get(key)?.amount ?? '0', claimedAmount);
    if (Money.addDecimal(line.allocatedAmount, amount).gt(line.approvedAmount)) return null;
    allocations.set(key, { preAuthCaseId: id, sequence: line.sequence, amount: Money.toDbString(amount) });
    return approval;
  }

  private async evaluateClaimScrubbing(
    tx: Prisma.TransactionClient,
    params: {
      providerOrgId: number;
      payerId: number;
      policy: Awaited<
        ReturnType<typeof this.resolveActiveContractAndPolicy>
      >['policy'];
      item: SubmitClaimBatchDto['claims'] extends Array<infer T> | undefined
        ? T
        : never;
      preAuth: {
        id: number;
        status: PreAuthStatus;
        approvedAmount: Prisma.Decimal | null;
        expiresAt: Date | null;
      } | null;
    },
  ): Promise<ScrubbingFinding[]> {
    const findings: ScrubbingFinding[] = [];
    const { item, policy, preAuth } = params;
    const cleanIcd = (item.icd10Code || '').trim();

    if (!ICD10_CODE_PATTERN.test(cleanIcd)) {
      findings.push({
        externalClaimId: item.externalClaimId,
        severity: 'ERROR',
        code: 'INVALID_ICD10_CODE',
        message: `رمز التشخيص (${cleanIcd || 'EMPTY'}) لا يطابق صيغة ICD-10 القياسية`,
      });
    }

    if (!Array.isArray(item.serviceCodes) || item.serviceCodes.length === 0) {
      findings.push({
        externalClaimId: item.externalClaimId,
        severity: 'ERROR',
        code: 'MISSING_SERVICE_CODES',
        message: 'يلزم تضمين رمز خدمة طبية واحد على الأقل داخل المطالبة',
      });
    }

    if (preAuth) {
      if (
        preAuth.status === PreAuthStatus.REJECTED ||
        preAuth.status === PreAuthStatus.EXPIRED ||
        preAuth.status === PreAuthStatus.CANCELLED
      ) {
        findings.push({
          externalClaimId: item.externalClaimId,
          severity: 'ERROR',
          code: 'INVALID_PREAUTH_STATUS',
          message: `الموافقة المسبقة #${preAuth.id} بحالة (${preAuth.status}) غير صالحة للصرف`,
        });
      } else if (
        preAuth.expiresAt &&
        preAuth.expiresAt.getTime() <= Date.now()
      ) {
        findings.push({
          externalClaimId: item.externalClaimId,
          severity: 'ERROR',
          code: 'PREAUTH_EXPIRED',
          message: `الموافقة المسبقة #${preAuth.id} منتهية الصلاحية`,
        });
      } else if (
        preAuth.approvedAmount != null &&
        Money.decimal(item.claimedAmount).gt(
          Money.decimal(preAuth.approvedAmount),
        )
      ) {
        findings.push({
          externalClaimId: item.externalClaimId,
          severity: 'ERROR',
          code: 'EXCEEDS_PREAUTH_APPROVED_AMOUNT',
          message: `المبلغ المطالب به (${Money.toDbString(item.claimedAmount)}) يتجاوز سقف الموافقة المسبقة (${Money.toDbString(preAuth.approvedAmount)})`,
        });
      }
    }

    const summary = this.computeLedgerSummary(policy);
    const available = Money.addDecimal(summary.remainingAmount, preAuth?.approvedAmount ?? '0');
    if (Money.decimal(item.claimedAmount).gt(available)) {
      findings.push({
        externalClaimId: item.externalClaimId,
        severity: 'WARNING',
        code: 'EXCEEDS_REMAINING_CEILING',
        message: `المبلغ المطالب به (${Money.toDbString(item.claimedAmount)}) يتجاوز المتبقي من السقف الوطني (${Money.toDbString(available)})`,
      });
    }

    // Detect potential 24h duplicate claims across hospitals for same beneficiary policy & ICD-10 & service code
    const windowStart = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recentClaims = await tx.claimEnvelope.findMany({
      where: {
        policyId: policy.id,
        icd10Code: cleanIcd,
        claimedAmount: Money.toDbString(item.claimedAmount),
        status: { not: ClaimEnvelopeStatus.REJECTED },
        createdAt: { gte: windowStart },
      },
      select: {
        id: true,
        claimNumber: true,
        externalClaimId: true,
        serviceCodes: true,
      },
      take: 10,
    });

    const requestedServices = new Set(
      (item.serviceCodes ?? []).map((s) => s.trim().toUpperCase()),
    );
    const dup = recentClaims.find((rc) => {
      if (rc.externalClaimId === item.externalClaimId.trim()) return false;
      const existingServices = Array.isArray(rc.serviceCodes)
        ? rc.serviceCodes.map((s) => String(s).trim().toUpperCase())
        : [];
      return existingServices.some((s) => requestedServices.has(s));
    });

    if (dup) {
      findings.push({
        externalClaimId: item.externalClaimId,
        severity: 'WARNING',
        code: 'DUPLICATE_SERVICE_24H',
        message: `تنبيه تكرار محتمل خلال 24 ساعة مع المطالبة (${dup.claimNumber}) لنفس المستفيد والتشخيص والخدمة`,
      });
    }

    return findings;
  }

  async validateClaimBatch(
    actor: ClearinghouseJwtPayload,
    dto: SubmitClaimBatchDto,
  ) {
    const providerOrgId = this.assertProviderOrg(actor);
    const structuredClaims = await this.extractStructuredClaims(dto, providerOrgId, this.prisma);
    await this.limits.claims(providerOrgId, 'validate', structuredClaims.length);

    return this.prisma.$transaction(async (tx) => {
      const payer = await tx.payerOrganization.findFirst({
        where: { code: dto.payerCode.trim(), isActive: true },
      });
      if (!payer) {
        throw new NotFoundException(`الجهة الضامنة (${dto.payerCode}) غير موجودة`);
      }

      const now = new Date();
      const contract = await tx.networkContract.findFirst({
        where: {
          providerOrgId,
          payerOrgId: payer.id,
          status: ContractStatus.ACTIVE,
          effectiveFrom: { lte: now },
          effectiveTo: { gte: now },
        },
      });
      if (!contract) {
        throw new ForbiddenException(
          'لا يوجد عقد شبكي نشط بين مقدم الخدمة والجهة الضامنة',
        );
      }

      const findings: ScrubbingFinding[] = [];
      let totalClaimedDec = Money.decimal(0);

      const approvals = await this.readBatchApprovals(tx, providerOrgId, payer.id, dto.currency || 'LYD', structuredClaims);
      const allocations: PendingAllocations = new Map();
      for (const item of structuredClaims) {
        if (!Money.isPositive(item.claimedAmount)) {
          findings.push({
            externalClaimId: item.externalClaimId,
            severity: 'ERROR',
            code: 'NON_POSITIVE_AMOUNT',
            message: `قيمة المطالبة ${item.externalClaimId} يجب أن تكون موجبة`,
          });
          continue;
        }
        totalClaimedDec = Money.addDecimal(totalClaimedDec, item.claimedAmount);

        const { policy } = await this.resolveActiveContractAndPolicy(
          tx,
          providerOrgId,
          payer.code,
          item.policyNumber,
          item.memberNumber,
        );

        let preAuth: {
          id: number;
          status: PreAuthStatus;
          approvedAmount: Prisma.Decimal | null;
          expiresAt: Date | null;
        } | null = null;

        if (item.preAuthCaseId) {
          const pa = this.findClaimApproval(approvals, item.preAuthCaseId, policy.id,
            item.serviceCodes, item.claimedAmount, allocations);
          if (!pa) {
            findings.push({
              externalClaimId: item.externalClaimId,
              severity: 'ERROR',
              code: 'PREAUTH_MISMATCH',
              message: 'الموافقة المسبقة غير متاحة أو لا تطابق الخدمة أو المبلغ أو المستفيد',
            });
            continue;
          }
          preAuth = pa;
        }

        const claimFindings = await this.evaluateClaimScrubbing(tx, {
          providerOrgId,
          payerId: payer.id,
          policy,
          item,
          preAuth,
        });
        findings.push(...claimFindings);
      }

      const errorCount = findings.filter((f) => f.severity === 'ERROR').length;
      const warningCount = findings.filter(
        (f) => f.severity === 'WARNING',
      ).length;
      const estimatedClearingFee = Money.roundDecimal(
        Money.rateDecimal(totalClaimedDec, contract.clearingFeeRate),
      );

      return {
        valid: errorCount === 0,
        payerCode: payer.code,
        contractCode: contract.contractCode,
        claimCount: structuredClaims.length,
        totalClaimedAmount: Money.toDbString(totalClaimedDec),
        estimatedClearingFee: Money.toDbString(estimatedClearingFee),
        errorCount,
        warningCount,
        findings,
      };
    });
  }

  async submitClaimBatch(
    actor: ClearinghouseJwtPayload,
    dto: SubmitClaimBatchDto,
  ) {
    const providerOrgId = this.assertProviderOrg(actor);

    return this.prisma.$transaction(async (tx) => {
      // Serialize retries of the same provider batch before charging its admission budget.
      const batchKey = JSON.stringify([providerOrgId, dto.externalBatchId.trim()]);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${batchKey}, 0))`;
      const existingBatch = await tx.claimBatchEnvelope.findUnique({
        where: {
          providerOrgId_externalBatchId: {
            providerOrgId,
            externalBatchId: dto.externalBatchId.trim(),
          },
        },
        include: { claims: { include: { policy: { select: { policyNumber: true, memberNumber: true } } } },
          payer: { select: { code: true } } },
      });
      const structuredClaims = await this.extractStructuredClaims(dto, providerOrgId, tx);
      if (existingBatch) {
        const prior = new Map(existingBatch.claims.map((claim) => [claim.externalClaimId, claim]));
        if (existingBatch.payer.code !== dto.payerCode.trim() ||
            existingBatch.currency !== (dto.currency || 'LYD') ||
            prior.size !== structuredClaims.length || structuredClaims.some((item) => {
              const claim = prior.get(item.externalClaimId.trim());
              return !claim || claim.preAuthCaseId !== (item.preAuthCaseId ?? null) ||
                claim.policy.policyNumber !== item.policyNumber.trim() || claim.policy.memberNumber !== item.memberNumber.trim() ||
                JSON.stringify(claim.serviceCodes) !== JSON.stringify(item.serviceCodes) ||
                !Money.eq(claim.claimedAmount, item.claimedAmount);
            })) {
          throw new ConflictException('تغيرت المطالبات أو مراجع الموافقات في دفعة مستلمة');
        }
        return existingBatch;
      }
      await this.limits.claims(providerOrgId, 'submit', structuredClaims.length);
      // Distinct batches can race for the same reservation. Lock in a stable order
      // before checking for an earlier claim against the approval.
      const approvalIds = structuredClaims.flatMap((item) => item.preAuthCaseId ? [item.preAuthCaseId] : []);
      if (approvalIds.length) {
        await tx.$queryRaw`SELECT id FROM "PreAuthCase"
          WHERE "providerOrgId" = ${providerOrgId} AND id IN (${Prisma.join(approvalIds)})
          ORDER BY id FOR UPDATE`;
      }

      const provider = await tx.providerOrganization.findUniqueOrThrow({
        where: { id: providerOrgId },
      });
      const payer = await tx.payerOrganization.findFirst({
        where: { code: dto.payerCode.trim(), isActive: true },
      });
      if (!payer) {
        throw new NotFoundException(`الجهة الضامنة (${dto.payerCode}) غير موجودة`);
      }

      const now = new Date();
      const contract = await tx.networkContract.findFirst({
        where: {
          providerOrgId,
          payerOrgId: payer.id,
          status: ContractStatus.ACTIVE,
          effectiveFrom: { lte: now },
          effectiveTo: { gte: now },
        },
      });
      if (!contract) {
        throw new ForbiddenException(
          'لا يوجد عقد شبكي نشط بين مقدم الخدمة والجهة الضامنة',
        );
      }

      const resolvedClaims: Array<{
        item: (typeof structuredClaims)[number];
        policy: Awaited<
          ReturnType<typeof this.resolveActiveContractAndPolicy>
        >['policy'];
        preAuthCaseId: number | null;
        preAuthNumber?: string;
      }> = [];

      let totalClaimedDec = Money.decimal(0);
      const coverages: Array<Record<string, unknown>> = [];
      const fhirClaims: Array<Record<string, unknown>> = [];

      const approvals = await this.readBatchApprovals(tx, providerOrgId, payer.id, dto.currency || 'LYD', structuredClaims);
      const allocations: PendingAllocations = new Map();
      for (const item of structuredClaims) {
        if (!Money.isPositive(item.claimedAmount)) {
          throw new BadRequestException(
            `قيمة المطالبة ${item.externalClaimId} يجب أن تكون موجبة`,
          );
        }

        const { policy } = await this.resolveActiveContractAndPolicy(
          tx,
          providerOrgId,
          payer.code,
          item.policyNumber,
          item.memberNumber,
        );

        let preAuthCaseId: number | null = null;
        let preAuthNumber: string | undefined;
        let preAuthRecord: {
          id: number;
          status: PreAuthStatus;
          approvedAmount: Prisma.Decimal | null;
          expiresAt: Date | null;
        } | null = null;

        if (item.preAuthCaseId) {
          const pa = this.findClaimApproval(approvals, item.preAuthCaseId, policy.id,
            item.serviceCodes, item.claimedAmount, allocations);
          if (!pa) {
            throw new BadRequestException(
              'الموافقة المسبقة غير متاحة أو لا تطابق الخدمة أو المبلغ أو المستفيد',
            );
          }
          preAuthCaseId = pa.id;
          preAuthNumber = pa.caseNumber;
          preAuthRecord = {
            id: pa.id,
            status: pa.status,
            approvedAmount: pa.approvedAmount,
            expiresAt: pa.expiresAt,
          };
        }

        const claimFindings = await this.evaluateClaimScrubbing(tx, {
          providerOrgId,
          payerId: payer.id,
          policy,
          item,
          preAuth: preAuthRecord,
        });
        const hardErrors = claimFindings.filter((f) => f.severity === 'ERROR');
        if (hardErrors.length > 0) {
          throw new BadRequestException(hardErrors[0].message);
        }

        totalClaimedDec = Money.addDecimal(totalClaimedDec, item.claimedAmount);

        coverages.push(
          this.fhir.buildCoverageResource({
            id: `cov-${policy.id}`,
            globalPatientId: policy.globalPatientId,
            beneficiaryName: policy.beneficiaryName,
            payerCode: payer.code,
            payerName: payer.nameAr,
            memberNumber: policy.memberNumber,
            policyNumber: policy.policyNumber,
            effectiveFrom: policy.effectiveFrom,
            effectiveTo: policy.effectiveTo,
          }),
        );

        const fhirClaim = this.fhir.buildClaimResource({
          id: item.externalClaimId,
          use: 'claim',
          priority: item.priority ?? 'normal',
          patientId: policy.globalPatientId,
          patientName: policy.beneficiaryName,
          globalPatientId: policy.globalPatientId,
          providerCode: provider.code,
          providerName: provider.nameAr,
          payerCode: payer.code,
          payerName: payer.nameAr,
          coverageId: `cov-${policy.id}`,
          preAuthRef: preAuthNumber,
          icd10Code: item.icd10Code,
          currency: dto.currency || policy.currency,
          items: [
            {
              serviceCode: item.serviceCodes[0],
              serviceDisplay: item.serviceCodes.join(', '),
              quantity: 1,
              unitPrice: item.claimedAmount,
              netAmount: item.claimedAmount,
            },
          ],
          totalAmount: item.claimedAmount,
        });
        this.fhir.validateFhirClaim(fhirClaim);
        fhirClaims.push(fhirClaim);
        resolvedClaims.push({ item, policy, preAuthCaseId, preAuthNumber });
      }

      const serviceAllocations = [...allocations.values()].filter(row => row.sequence > 0);
      if (serviceAllocations.length) {
        const values = serviceAllocations.map(row =>
          Prisma.sql`(${row.preAuthCaseId}::int, ${row.sequence}::int, ${row.amount}::numeric)`);
        const count = await tx.$executeRaw`
          UPDATE "PreAuthServiceLine" AS l
          SET "allocatedAmount" = l."allocatedAmount" + v.amount
          FROM (VALUES ${Prisma.join(values)}) AS v(id, seq, amount)
          WHERE l."preAuthCaseId" = v.id AND l.sequence = v.seq
            AND l."allocatedAmount" + v.amount <= l."approvedAmount"`;
        if (count !== serviceAllocations.length)
          throw new ConflictException('تغير الرصيد المتاح لإحدى خدمات الموافقة');
      }

      const batchNumber = `CLH-BTH-${Date.now()}-${randomBytes(3).toString('hex').toUpperCase()}`;
      const bundle =
        dto.fhirBundle ??
        this.fhir.buildClaimBatchBundle({
          batchNumber,
          providerCode: provider.code,
          providerName: provider.nameAr,
          payerCode: payer.code,
          payerName: payer.nameAr,
          coverages,
          claims: fhirClaims,
        });

      const bundleSha = sha256Hex(JSON.stringify(bundle));
      const clearingFeeDec = Money.roundDecimal(
        Money.rateDecimal(totalClaimedDec, contract.clearingFeeRate),
      );

      const createdBatch = await tx.claimBatchEnvelope.create({
        data: {
          batchNumber,
          externalBatchId: dto.externalBatchId.trim(),
          providerOrgId,
          payerOrgId: payer.id,
          contractId: contract.id,
          status: BatchStatus.ROUTED_TO_PAYER,
          claimCount: resolvedClaims.length,
          totalClaimedAmount: Money.toDbString(totalClaimedDec),
          clearingFeeAmount: Money.toDbString(clearingFeeDec),
          currency: dto.currency || 'LYD',
          fhirBundlePayload: bundle as Prisma.InputJsonValue,
          fhirBundleSha256: bundleSha,
          claims: {
            create: resolvedClaims.map((rc, idx) => ({
              claimNumber: `CLH-CLM-${Date.now()}-${idx + 1}-${randomBytes(2).toString('hex').toUpperCase()}`,
              externalClaimId: rc.item.externalClaimId.trim(),
              providerOrgId,
              payerOrgId: payer.id,
              policyId: rc.policy.id,
              preAuthCaseId: rc.preAuthCaseId,
              icd10Code: rc.item.icd10Code.trim(),
              serviceCodes: rc.item.serviceCodes as Prisma.InputJsonValue,
              claimedAmount: Money.toDbString(rc.item.claimedAmount),
              status: ClaimEnvelopeStatus.VALIDATED,
              fhirClaimResource: fhirClaims[idx] as Prisma.InputJsonValue,
            })),
          },
        },
        include: {
          claims: true,
          provider: { select: { id: true, code: true, nameAr: true, hisVendor: true } },
          payer: { select: { id: true, code: true, nameAr: true, payerType: true } },
        },
      });

      await this.outbox.enqueueInTransaction(tx, {
        targetActorType: ActorType.PAYER,
        targetOrgId: payer.id,
        eventType: 'CLAIM_BATCH_ROUTED',
        entityType: 'ClaimBatchEnvelope',
        entityId: createdBatch.id,
        targetUrl: payer.webhookUrl,
        payload: {
          batchNumber: createdBatch.batchNumber,
          providerCode: provider.code,
          payerCode: payer.code,
          fhirBundle: bundle,
        },
      });

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId,
        payerOrgId: payer.id,
        action: 'SUBMIT_CLAIM_BATCH_TO_CLEARINGHOUSE',
        entityType: 'ClaimBatchEnvelope',
        entityId: createdBatch.id,
        details: {
          batchNumber: createdBatch.batchNumber,
          claimCount: createdBatch.claimCount,
          serviceAllocations,
          totalClaimedAmount: Money.toDbString(createdBatch.totalClaimedAmount),
          clearingFeeAmount: Money.toDbString(createdBatch.clearingFeeAmount),
        },
      });

      return createdBatch;
    });
  }

  listProviderClaimBatches(actor: ClearinghouseJwtPayload) {
    const providerOrgId = this.assertProviderOrg(actor);
    return this.prisma.claimBatchEnvelope.findMany({
      where: { providerOrgId },
      include: {
        payer: { select: { id: true, code: true, nameAr: true, payerType: true } },
        claims: {
          orderBy: { id: 'asc' },
          include: { appeals: { orderBy: { id: 'desc' } } },
        },
        settlement: true,
      },
      orderBy: { id: 'desc' },
    });
  }

  async submitClaimAppeal(
    actor: ClearinghouseJwtPayload,
    dto: SubmitClaimAppealDto,
  ) {
    const providerOrgId = this.assertProviderOrg(actor);
    if (!Money.isPositive(dto.disputedAmount)) {
      throw new BadRequestException('المبلغ المتنازع عليه يجب أن يكون أكبر من صفر');
    }
    if (!dto.claimEnvelopeId && !dto.externalClaimId?.trim()) {
      throw new BadRequestException(
        'يلزم تحديد معرّف المطالبة (claimEnvelopeId أو externalClaimId)',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const cleanExtAppealId = dto.externalAppealId.trim();
      if (cleanExtAppealId.length < 3 || dto.justification.trim().length < 5) {
        throw new BadRequestException('رقم الطعن أو مبرراته غير صالحة');
      }
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('claim-appeal'), hashtext(${providerOrgId + ':' + cleanExtAppealId}))::text`;
      const existingAppeal = await tx.claimAppeal.findUnique({
        where: {
          providerOrgId_externalAppealId: {
            providerOrgId,
            externalAppealId: cleanExtAppealId,
          },
        },
        include: {
          claimEnvelope: true,
          batch: true,
          payer: { select: { id: true, code: true, nameAr: true } },
        },
      });
      if (existingAppeal) {
        if (
          (dto.originalDisbursementNumber?.trim() ?? null) !== existingAppeal.originalDisbursementNumber ||
          (dto.claimEnvelopeId != null && dto.claimEnvelopeId !== existingAppeal.claimEnvelopeId) ||
          (dto.externalClaimId != null && dto.externalClaimId.trim() !== existingAppeal.claimEnvelope.externalClaimId) ||
          !Money.eq(existingAppeal.disputedAmount, dto.disputedAmount) ||
          existingAppeal.justification !== dto.justification.trim() ||
          JSON.stringify(existingAppeal.supportingDocRefs ?? []) !== JSON.stringify(dto.supportingDocRefs ?? [])
        ) {
          throw new ConflictException('معرّف الطعن مستخدم بطلب مختلف');
        }
        return existingAppeal;
      }

      const target = dto.claimEnvelopeId
        ? await tx.claimEnvelope.findUnique({
            where: { id: dto.claimEnvelopeId },
            include: { batch: true, payer: true, provider: true },
          })
        : await tx.claimEnvelope.findUnique({
            where: {
              providerOrgId_externalClaimId: {
                providerOrgId,
                externalClaimId: dto.externalClaimId!.trim(),
              },
            },
            include: { batch: true, payer: true, provider: true },
          });

      if (!target) {
        throw new NotFoundException('المطالبة المستهدفة للطعن غير موجودة');
      }
      if (target.providerOrgId !== providerOrgId) {
        throw new ForbiddenException(
          'عزل المنشآت: لا تملك صلاحية تقديم طعن لمطالبة تخص منشأة أخرى',
        );
      }
      await tx.$queryRaw`SELECT id FROM "ClaimBatchEnvelope" WHERE id=${target.batchId} FOR UPDATE`;
      const claim = await tx.claimEnvelope.findUniqueOrThrow({
        where: { id: target.id },
        include: { batch: { include: { settlement: true } }, payer: true, provider: true },
      });
      if (dto.externalClaimId && claim.externalClaimId !== dto.externalClaimId.trim()) {
        throw new BadRequestException('مرجعا المطالبة غير متطابقين');
      }
      const original = dto.originalDisbursementNumber?.trim();
      if (original ? (claim.batch.status !== BatchStatus.SETTLED ||
            claim.batch.settlement?.disbursementNumber !== original || claim.batch.currency !== 'LYD')
          : claim.batch.status !== BatchStatus.ADJUDICATED) {
        throw new ConflictException('تتطلب الدفعة المسوّاة مرجع الحوالة الأصلية المطابق لطعن تكميلي');
      }
      if (
        claim.status !== ClaimEnvelopeStatus.REJECTED &&
        claim.status !== ClaimEnvelopeStatus.PARTIALLY_APPROVED
      ) {
        throw new BadRequestException(
          'لا يقبل الطعن إلا على مطالبة مرفوضة أو معتمدة جزئيًا',
        );
      }

      const activeAppeal = await tx.claimAppeal.findFirst({
        where: {
          claimEnvelopeId: claim.id,
          status: { in: [AppealStatus.SUBMITTED, AppealStatus.UNDER_REVIEW] },
        },
      });
      if (activeAppeal) {
        throw new ConflictException(
          `يوجد طعن نشط حاليًا برقم (${activeAppeal.appealNumber}) قيد المراجعة لهذه المطالبة`,
        );
      }

      const disputedDec = Money.roundDecimal(dto.disputedAmount);
      const previous = original ? await tx.claimAppeal.findMany({
        where: { claimEnvelopeId: claim.id, originalDisbursementNumber: original,
          status: { in: [AppealStatus.APPROVED, AppealStatus.PARTIALLY_APPROVED] } },
        select: { approvedDeltaAmount: true, supplement: { select: { appealId: true } } },
      }) : [];
      if (previous.some(p => !p.supplement))
        throw new ConflictException('توجد زيادة معتمدة لم تُسوّ بعد');
      const maxDisputableDec = Money.subtractDecimal(claim.claimedAmount,
        Money.sumDecimal(claim.approvedAmount ?? 0, ...previous.map(p => p.approvedDeltaAmount ?? 0)));
      if (disputedDec.gt(maxDisputableDec)) {
        throw new BadRequestException(
          `المبلغ المتنازع عليه (${Money.toDbString(disputedDec)}) يتجاوز الرصيد غير المعتمد (${Money.toDbString(maxDisputableDec)})`,
        );
      }

      const appealNumber = `APL-LY-${Date.now()}-${randomBytes(3).toString('hex').toUpperCase()}`;
      const createdAppeal = await tx.claimAppeal.create({
        data: {
          appealNumber,
          originalDisbursementNumber: original || null,
          externalAppealId: cleanExtAppealId,
          claimEnvelopeId: claim.id,
          batchId: claim.batchId,
          providerOrgId,
          payerOrgId: claim.payerOrgId,
          policyId: claim.policyId,
          disputedAmount: Money.toDbString(disputedDec),
          justification: dto.justification.trim(),
          supportingDocRefs: (dto.supportingDocRefs ?? []) as Prisma.InputJsonValue,
          status: AppealStatus.SUBMITTED,
        },
        include: {
          claimEnvelope: true,
          batch: true,
          payer: { select: { id: true, code: true, nameAr: true } },
        },
      });

      await this.outbox.enqueueInTransaction(tx, {
        targetActorType: ActorType.PAYER,
        targetOrgId: claim.payerOrgId,
        eventType: 'CLAIM_APPEAL_SUBMITTED',
        entityType: 'ClaimAppeal',
        entityId: createdAppeal.id,
        targetUrl: claim.payer.webhookUrl,
        payload: {
          appealNumber: createdAppeal.appealNumber,
          externalAppealId: createdAppeal.externalAppealId,
          externalClaimId: claim.externalClaimId,
          batchNumber: claim.batch.batchNumber,
          providerCode: claim.provider.code,
          payerCode: claim.payer.code,
          disputedAmount: Money.toDbString(disputedDec),
          justification: createdAppeal.justification,
        },
      });

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId,
        payerOrgId: claim.payerOrgId,
        action: 'SUBMIT_CLAIM_APPEAL',
        entityType: 'ClaimAppeal',
        entityId: createdAppeal.id,
        details: {
          appealNumber: createdAppeal.appealNumber,
          claimNumber: claim.claimNumber,
          disputedAmount: Money.toDbString(disputedDec),
        },
      });

      return createdAppeal;
    });
  }

  listProviderAppeals(actor: ClearinghouseJwtPayload) {
    const providerOrgId = this.assertProviderOrg(actor);
    return this.prisma.claimAppeal.findMany({
      where: { providerOrgId },
      include: {
        supplement: true,
        payer: { select: { id: true, code: true, nameAr: true } },
        claimEnvelope: {
          select: {
            id: true,
            claimNumber: true,
            externalClaimId: true,
            claimedAmount: true,
            approvedAmount: true,
            status: true,
          },
        },
        batch: {
          select: { id: true, batchNumber: true, externalBatchId: true, status: true },
        },
      },
      orderBy: { id: 'desc' },
    });
  }

  listProviderSettlements(actor: ClearinghouseJwtPayload) {
    const providerOrgId = this.assertProviderOrg(actor);
    return this.prisma.settlementDisbursement.findMany({
      where: { providerOrgId },
      include: {
        payer: { select: { id: true, code: true, nameAr: true } },
        batch: {
          select: {
            id: true,
            batchNumber: true,
            externalBatchId: true,
            claimCount: true,
            status: true,
          },
        },
      },
      orderBy: { id: 'desc' },
    });
  }

  // =====================================================
  // PAYER / PHIF PORTAL SERVICES (STRICT CROSS-PAYER ISOLATION)
  // =====================================================

  listPayerPreAuths(
    actor: ClearinghouseJwtPayload,
    filters?: { providerCode?: string; status?: PreAuthStatus },
  ) {
    const payerOrgId = this.assertPayerOrg(actor);
    return this.prisma.preAuthCase.findMany({
      where: {
        payerOrgId,
        ...(filters?.status ? { status: filters.status } : {}),
        ...(filters?.providerCode
          ? { provider: { code: filters.providerCode.trim() } }
          : {}),
      },
      include: {
        serviceLines: { orderBy: { sequence: 'asc' } },
        provider: { select: { id: true, code: true, nameAr: true, hisVendor: true } },
        policy: {
          include: { ledger: true },
        },
      },
      orderBy: { id: 'desc' },
    });
  }

  async getPayerPreAuthById(actor: ClearinghouseJwtPayload, id: number) {
    const payerOrgId = this.assertPayerOrg(actor);
    const record = await this.prisma.preAuthCase.findUnique({
      where: { id },
      include: {
        provider: { select: { id: true, code: true, nameAr: true, hisVendor: true } },
        payer: { select: { id: true, code: true, nameAr: true } },
        policy: { include: { ledger: true } },
        reservation: true,
      },
    });
    if (!record) {
      throw new NotFoundException('طلب الموافقة المسبقة غير موجود');
    }
    if (record.payerOrgId !== payerOrgId) {
      throw new ForbiddenException(
        'عزل الضامنين: لا تملك صلاحية الاطلاع على ملف جهة ضامنة أخرى',
      );
    }
    return {
      ...record,
      coverageBalance: this.computeLedgerSummary(record.policy),
    };
  }

  async decidePreAuth(
    actor: ClearinghouseJwtPayload,
    id: number,
    dto: DecidePreAuthDto,
  ) {
    const payerOrgId = this.assertPayerOrg(actor);
    return this.prisma.$transaction(async (tx) => {
      const preAuthHeader = await tx.preAuthCase.findUnique({
        where: { id },
        select: { id: true, payerOrgId: true, policyId: true },
      });
      if (!preAuthHeader) {
        throw new NotFoundException('طلب الموافقة المسبقة غير موجود');
      }
      if (preAuthHeader.payerOrgId !== payerOrgId) {
        throw new ForbiddenException(
          'عزل الضامنين: لا يمكن البت في موافقة تخص جهة ضامنة أخرى',
        );
      }

      // Lock beneficiary's national coverage cap across ALL connected hospitals (Saraya & external HIS)
      await this.lockPolicyCoverage(tx, preAuthHeader.policyId);

      const preAuth = await tx.preAuthCase.findUniqueOrThrow({
        where: { id },
        include: {
          serviceLines: { orderBy: { sequence: 'asc' } },
          provider: true,
          payer: true,
          policy: { include: { ledger: true } },
        },
      });

      if (preAuth.status !== PreAuthStatus.PENDING) {
        throw new ConflictException(
          `تم حسم طلب الموافقة مسبقًا بحالة (${preAuth.status})`,
        );
      }

      const ledger =
        preAuth.policy.ledger ??
        (await tx.nationalCoverageLedger.create({
          data: { policyId: preAuth.policyId },
        }));

      const services = adjudicateServices(preAuth.serviceLines, dto);
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      const requested = Money.decimal(preAuth.requestedAmount);
      let approved = Money.decimal(0);
      let patientCopay = Money.decimal(0);
      let nextStatus: PreAuthStatus = PreAuthStatus.REJECTED;

      if (
        dto.decision === 'APPROVED' ||
        dto.decision === 'PARTIALLY_APPROVED'
      ) {
        const targetAmount = services.length ? Money.sumDecimal(...services.map(s => s.approvedAmount))
          : dto.approvedAmount ?? preAuth.requestedAmount;
        approved = Money.roundDecimal(targetAmount);
        if (!Money.isPositive(approved)) {
          throw new BadRequestException(
            'المبلغ المعتمد يجب أن يكون أكبر من صفر',
          );
        }
        if (approved.gt(requested)) {
          throw new BadRequestException(
            'لا يمكن اعتماد مبلغ أكبر من المبلغ المطلوب',
          );
        }

        const remaining = Money.subtractDecimal(
          preAuth.policy.annualLimit,
          Money.addDecimal(ledger.usedAmount, ledger.reservedAmount),
        );
        if (approved.gt(remaining)) {
          throw new BadRequestException(
            `يتجاوز السقف الوطني المتاح للمستفيد (المتبقي: ${Money.toDbString(remaining)} د.ل، المطلوب: ${Money.toDbString(approved)} د.ل)`,
          );
        }

        const split = Money.splitShareDecimal(
          approved,
          preAuth.policy.copayPercent,
        );
        patientCopay = split.patientShare;
        nextStatus =
          dto.decision === 'PARTIALLY_APPROVED' || approved.lt(requested)
            ? PreAuthStatus.PARTIALLY_APPROVED
            : PreAuthStatus.APPROVED;

        const nextReserved = Money.addDecimal(ledger.reservedAmount, approved);
        await tx.nationalCoverageLedger.update({
          where: { policyId: preAuth.policyId },
          data: { reservedAmount: Money.toDbString(nextReserved) },
        });

        await tx.coverageReservation.create({
          data: {
            policyId: preAuth.policyId,
            preAuthCaseId: preAuth.id,
            providerOrgId: preAuth.providerOrgId,
            payerOrgId: preAuth.payerOrgId,
            amount: Money.toDbString(approved),
            status: ReservationStatus.ACTIVE,
            expiresAt,
          },
        });
      }

      if (services.length) {
        const values = services.map(row => Prisma.sql`(${row.sequence}::int, ${row.approvedAmount}::numeric)`);
        const count = await tx.$executeRaw`
          UPDATE "PreAuthServiceLine" AS l SET "approvedAmount" = v.amount
          FROM (VALUES ${Prisma.join(values)}) AS v(seq, amount)
          WHERE l."preAuthCaseId" = ${id} AND l.sequence = v.seq AND l."approvedAmount" IS NULL`;
        if (count !== services.length)
          throw new ConflictException('تغيرت بنود الموافقة أثناء المراجعة');
      }
      const fhirResponse = this.fhir.buildClaimResponseResource({
        preAuthorization: true,
        services,
        id: `PARESP-${preAuth.caseNumber}`,
        requestClaimRef: preAuth.caseNumber,
        outcome:
          nextStatus === PreAuthStatus.APPROVED
            ? 'complete'
            : nextStatus === PreAuthStatus.PARTIALLY_APPROVED
              ? 'partial'
              : 'error',
        disposition: dto.decisionReason.trim(),
        payerCode: preAuth.payer.code,
        payerName: preAuth.payer.nameAr,
        patientId: preAuth.policy.globalPatientId,
        currency: preAuth.currency,
        submittedAmount: requested,
        benefitAmount: approved,
        copayAmount: patientCopay,
      });

      const updated = await tx.preAuthCase.update({
        where: { id: preAuth.id },
        data: {
          status: nextStatus,
          approvedAmount: Money.toDbString(approved),
          patientCopayAmount: Money.toDbString(patientCopay),
          decisionReason: dto.decisionReason.trim(),
          decidedByUserId: typeof actor.sub === 'number' ? actor.sub : null,
          decidedAt: new Date(),
          expiresAt: nextStatus === PreAuthStatus.REJECTED ? null : expiresAt,
          fhirResponsePayload: fhirResponse as Prisma.InputJsonValue,
        },
        include: {
          serviceLines: { orderBy: { sequence: 'asc' } },
          provider: { select: { id: true, code: true, nameAr: true } },
          payer: { select: { id: true, code: true, nameAr: true } },
          policy: { include: { ledger: true } },
        },
      });

      await this.outbox.enqueueInTransaction(tx, {
        targetActorType: ActorType.PROVIDER,
        targetOrgId: preAuth.providerOrgId,
        eventType: 'PREAUTH_DECISION',
        entityType: 'PreAuthCase',
        entityId: preAuth.id,
        targetUrl: preAuth.provider.webhookUrl,
        payload: {
          caseNumber: preAuth.caseNumber,
          externalRequestId: preAuth.externalRequestId,
          status: updated.status,
          ...(services.length ? { serviceLines: services } : {}),
          approvedAmount: Money.toDbString(approved),
          decisionReason: dto.decisionReason.trim(),
          expiresAt: updated.expiresAt ? updated.expiresAt.toISOString() : null,
          fhirClaimResponse: fhirResponse,
        },
      });

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId: preAuth.providerOrgId,
        payerOrgId: preAuth.payerOrgId,
        action: 'DECIDE_PREAUTH_CASE',
        entityType: 'PreAuthCase',
        entityId: preAuth.id,
        details: {
          caseNumber: preAuth.caseNumber,
          decision: updated.status,
          ...(services.length ? { serviceLines: services } : {}),
          approvedAmount: Money.toDbString(approved),
          reason: dto.decisionReason.trim(),
        },
      });

      return {
        ...updated,
        coverageBalance: this.computeLedgerSummary(updated.policy),
      };
    });
  }

  async listPayerClaimBatches(actor: ClearinghouseJwtPayload) {
    const payerOrgId = this.assertPayerOrg(actor);
    const batches = await this.prisma.claimBatchEnvelope.findMany({
      where: { payerOrgId },
      include: {
        provider: { select: { id: true, code: true, nameAr: true, hisVendor: true } },
        claims: {
          orderBy: { id: 'asc' },
          include: { appeals: { orderBy: { id: 'desc' } } },
        },
        settlement: true,
      },
      orderBy: { id: 'desc' },
    });
    const ids = batches.flatMap(b => b.settlement ? [b.settlement.id] : []);
    if (!ids.length) return batches;
    const notices = await this.prisma.outboxDelivery.findMany({
      where: {
        eventType: 'CLAIM_BATCH_SETTLEMENT_CORRECTED',
        entityType: 'SettlementDisbursement',
        entityId: { in: ids },
        targetActorType: ActorType.PROVIDER,
      },
      select: { entityId: true, targetOrgId: true, payload: true, status: true },
      orderBy: { id: 'asc' },
    });
    const results = await this.prisma.outboxDelivery.findMany({
      where: { eventType: 'SETTLEMENT_REVIEW_RESULT', targetActorType: ActorType.PAYER,
        targetOrgId: payerOrgId, entityId: { in: ids } },
      select: { payload: true },
    });
    const decisions = new Map<string, { reviewId: number; decision: string }>();
    for (const result of results) {
      const data = result.payload as { correctionNumber: string; reviewId: number; decision: string };
      if ((decisions.get(data.correctionNumber)?.reviewId ?? 0) < data.reviewId) {
        decisions.set(data.correctionNumber, { reviewId: data.reviewId, decision: data.decision });
      }
    }
    const bySettlement = new Map(notices.map(n => [n.entityId, n]));
    return batches.map(batch => {
      const notice = batch.settlement && bySettlement.get(batch.settlement.id);
      if (!notice || notice.targetOrgId !== batch.providerOrgId) return batch;
      const payload = notice.payload as Record<string, unknown>;
      return {
        ...batch,
        correction: {
          correctionNumber: payload.correctionNumber,
          decision: decisions.get(String(payload.correctionNumber))?.decision ?? null,
          history: notices.filter(n => n.entityId === notice.entityId && n.targetOrgId === batch.providerOrgId).map(n => {
            const p = n.payload as Record<string, string>;
            return { correctionNumber: p.correctionNumber, clearingFeeAmount: p.clearingFeeAmount,
              netPayableAmount: p.netPayableAmount, decision: decisions.get(p.correctionNumber)?.decision ?? null };
          }),
          clearingFeeAmount: payload.clearingFeeAmount,
          netPayableAmount: payload.netPayableAmount,
          deliveryStatus: notice.status,
        },
      };
    });
  }

  async getPayerClaimBatchById(actor: ClearinghouseJwtPayload, id: number) {
    const payerOrgId = this.assertPayerOrg(actor);
    const batch = await this.prisma.claimBatchEnvelope.findUnique({
      where: { id },
      include: {
        provider: { select: { id: true, code: true, nameAr: true, hisVendor: true } },
        payer: { select: { id: true, code: true, nameAr: true } },
        claims: {
          orderBy: { id: 'asc' },
          include: { appeals: { orderBy: { id: 'desc' } } },
        },
        settlement: true,
      },
    });
    if (!batch) {
      throw new NotFoundException('دفعة المطالبات غير موجودة');
    }
    if (batch.payerOrgId !== payerOrgId) {
      throw new ForbiddenException(
        'عزل الضامنين: لا تملك صلاحية الاطلاع على دفعة تخص جهة ضامنة أخرى',
      );
    }
    return batch;
  }

  private summarizeBatchReviewProgress(
    claims: Array<{
      status: ClaimEnvelopeStatus;
      approvedAmount: Prisma.Decimal | null;
    }>,
  ) {
    let approvedCount = 0;
    let partialCount = 0;
    let rejectedCount = 0;
    let pendingCount = 0;
    let projectedApprovedDec = Money.decimal(0);

    for (const c of claims) {
      if (c.status === ClaimEnvelopeStatus.APPROVED) {
        approvedCount++;
        projectedApprovedDec = Money.addDecimal(
          projectedApprovedDec,
          c.approvedAmount ?? 0,
        );
      } else if (c.status === ClaimEnvelopeStatus.PARTIALLY_APPROVED) {
        partialCount++;
        projectedApprovedDec = Money.addDecimal(
          projectedApprovedDec,
          c.approvedAmount ?? 0,
        );
      } else if (c.status === ClaimEnvelopeStatus.REJECTED) {
        rejectedCount++;
      } else {
        pendingCount++;
      }
    }

    const totalClaims = claims.length;
    const reviewedClaims = totalClaims - pendingCount;
    return {
      totalClaims,
      reviewedClaims,
      pendingClaims: pendingCount,
      approvedCount,
      partialCount,
      rejectedCount,
      projectedApprovedTotal: Money.toDbString(projectedApprovedDec),
      readyToFinalize: totalClaims > 0 && pendingCount === 0,
    };
  }

  async reviewSingleClaimInBatch(
    actor: ClearinghouseJwtPayload,
    batchId: number,
    claimId: number,
    dto: ReviewSingleClaimDto,
  ) {
    const payerOrgId = this.assertPayerOrg(actor);

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ClaimBatchEnvelope" WHERE id=${batchId} AND "payerOrgId"=${payerOrgId} FOR UPDATE`;
      const batch = await tx.claimBatchEnvelope.findUnique({
        where: { id: batchId },
        include: {
          claims: {
            orderBy: { id: 'asc' },
            include: { policy: { include: { ledger: true } } },
          },
        },
      });
      if (!batch) {
        throw new NotFoundException('دفعة المطالبات غير موجودة');
      }
      if (batch.payerOrgId !== payerOrgId) {
        throw new ForbiddenException(
          'عزل الضامنين: لا تملك صلاحية مراجعة مطالبة ضمن دفعة تخص جهة ضامنة أخرى',
        );
      }
      if (
        batch.status === BatchStatus.ADJUDICATED ||
        batch.status === BatchStatus.SETTLED
      ) {
        throw new ConflictException(
          'تمت تسوية هذه الدفعة وإغلاقها مسبقًا ولا يمكن تعديل سطورها',
        );
      }

      const targetClaim = batch.claims.find((c) => c.id === claimId);
      if (!targetClaim) {
        throw new NotFoundException(
          `المطالبة #${claimId} غير موجودة ضمن الدفعة #${batchId}`,
        );
      }

      let nextStatus: ClaimEnvelopeStatus;
      let nextApproved: string | null = null;
      let nextReason: string | null = null;
      let nextDenialCode: string | null = null;

      if (dto.status === 'VALIDATED') {
        nextStatus = ClaimEnvelopeStatus.VALIDATED;
      } else {
        const cleanReason = (dto.reason ?? '').trim();
        if (cleanReason.length < 3) {
          throw new BadRequestException(
            'يلزم إدخال سبب واضح (3 أحرف على الأقل) لقرار المطالبة',
          );
        }
        nextReason = cleanReason;

        if (dto.status === 'REJECTED') {
          nextStatus = ClaimEnvelopeStatus.REJECTED;
          nextApproved = Money.toDbString(0);
          nextDenialCode = dto.denialCode?.trim() || null;
        } else {
          const claimedDec = Money.decimal(targetClaim.claimedAmount);
          const approvedDec = Money.roundDecimal(
            dto.approvedAmount ?? targetClaim.claimedAmount,
          );
          if (!Money.isPositive(approvedDec) || approvedDec.gt(claimedDec)) {
            throw new BadRequestException(
              `المبلغ المعتمد للمطالبة ${targetClaim.claimNumber} غير صالح أو يتجاوز المبلغ المطالب به`,
            );
          }
          nextApproved = Money.toDbString(approvedDec);
          nextStatus =
            dto.status === 'PARTIALLY_APPROVED' || approvedDec.lt(claimedDec)
              ? ClaimEnvelopeStatus.PARTIALLY_APPROVED
              : ClaimEnvelopeStatus.APPROVED;
        }
      }

      const updatedClaim = await tx.claimEnvelope.update({
        where: { id: targetClaim.id },
        data: {
          status: nextStatus,
          approvedAmount: nextApproved,
          adjudicationReason: nextReason,
          denialCode: nextDenialCode,
        },
      });

      const updatedClaims = batch.claims.map((c) =>
        c.id === updatedClaim.id ? updatedClaim : c,
      );
      const progress = this.summarizeBatchReviewProgress(updatedClaims);

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId: batch.providerOrgId,
        payerOrgId: batch.payerOrgId,
        action: 'REVIEW_CLAIM_ENVELOPE',
        entityType: 'ClaimEnvelope',
        entityId: updatedClaim.id,
        details: {
          batchId: batch.id,
          batchNumber: batch.batchNumber,
          claimNumber: updatedClaim.claimNumber,
          status: nextStatus,
          approvedAmount: nextApproved,
        },
      });

      return {
        claim: updatedClaim,
        progress,
      };
    });
  }

  async adjudicateClaimBatch(
    actor: ClearinghouseJwtPayload,
    batchId: number,
    dto: AdjudicateBatchDto,
  ) {
    const payerOrgId = this.assertPayerOrg(actor);

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ClaimBatchEnvelope" WHERE id=${batchId} AND "payerOrgId"=${payerOrgId} FOR UPDATE`;
      const batch = await tx.claimBatchEnvelope.findUnique({
        where: { id: batchId },
        include: {
          provider: true,
          payer: true,
          claims: {
            orderBy: { id: 'asc' },
            include: {
              policy: { include: { ledger: true } },
            },
          },
        },
      });
      if (!batch) {
        throw new NotFoundException('دفعة المطالبات غير موجودة');
      }
      if (batch.payerOrgId !== payerOrgId) {
        throw new ForbiddenException(
          'عزل الضامنين: لا تملك صلاحية البت في دفعة تخص جهة ضامنة أخرى',
        );
      }
      if (
        batch.status === BatchStatus.ADJUDICATED ||
        batch.status === BatchStatus.SETTLED
      ) {
        throw new ConflictException('تمت تسوية/بت هذه الدفعة مسبقًا');
      }

      // Lock all affected beneficiary policies in ascending order to prevent deadlocks
      const uniquePolicyIds = [
        ...new Set(batch.claims.map((c) => c.policyId)),
      ].sort((a, b) => a - b);
      for (const policyId of uniquePolicyIds) {
        await this.lockPolicyCoverage(tx, policyId);
      }

      type NormalizedBatchDecision = {
        claimId?: number;
        externalClaimId?: string;
        status: 'APPROVED' | 'PARTIALLY_APPROVED' | 'REJECTED';
        approvedAmount?: string;
        reason: string;
        denialCode?: string;
      };

      const decisionByClaimId = new Map<number, NormalizedBatchDecision>();

      // Pre-populate from incremental per-claim review selections saved earlier
      for (const claim of batch.claims) {
        if (
          claim.status === ClaimEnvelopeStatus.APPROVED ||
          claim.status === ClaimEnvelopeStatus.PARTIALLY_APPROVED ||
          claim.status === ClaimEnvelopeStatus.REJECTED
        ) {
          decisionByClaimId.set(claim.id, {
            claimId: claim.id,
            externalClaimId: claim.externalClaimId,
            status: claim.status,
            approvedAmount:
              claim.approvedAmount != null
                ? Money.toDbString(claim.approvedAmount)
                : undefined,
            reason:
              claim.adjudicationReason?.trim() || 'اعتماد وفق العقد الشبكي',
            denialCode: claim.denialCode ?? undefined,
          });
        }
      }

      for (const dec of dto.decisions ?? []) {
        const matched = batch.claims.find(
          (c) =>
            (dec.claimId && c.id === dec.claimId) ||
            (dec.externalClaimId &&
              c.externalClaimId === dec.externalClaimId.trim()),
        );
        if (!matched) {
          throw new BadRequestException(
            `القرار يشير إلى مطالبة غير موجودة ضمن الدفعة #${batchId}`,
          );
        }
        decisionByClaimId.set(matched.id, dec);
      }

      if (decisionByClaimId.size !== batch.claims.length) {
        throw new BadRequestException(
          'يلزم استكمال قرار جميع المطالبات داخل الدفعة قبل التسوية النهائية',
        );
      }

      let batchApprovedDec = Money.decimal(0);
      let batchRejectedDec = Money.decimal(0);
      const claimResponses: Array<Record<string, unknown>> = [];

      for (const claim of batch.claims) {
        const decision = decisionByClaimId.get(claim.id)!;
        const claimedDec = Money.decimal(claim.claimedAmount);
        let approvedDec = Money.decimal(0);
        let copayDec = Money.decimal(0);
        let status: ClaimEnvelopeStatus = ClaimEnvelopeStatus.REJECTED;

        const ledger =
          (await tx.nationalCoverageLedger.findUnique({
            where: { policyId: claim.policyId },
          })) ??
          (await tx.nationalCoverageLedger.create({
            data: { policyId: claim.policyId },
          }));

        let currentUsed = Money.decimal(ledger.usedAmount);
        let currentReserved = Money.decimal(ledger.reservedAmount);
        let currentSettled = Money.decimal(ledger.settledAmount);

        if (claim.preAuthCaseId) {
          const reservation = await tx.coverageReservation.findFirst({
            where: {
              preAuthCaseId: claim.preAuthCaseId,
              status: ReservationStatus.ACTIVE,
            },
            include: { preAuthCase: { select: { _count: { select: { serviceLines: true } } } } },
          });
          if (decision.status !== 'REJECTED' && (!reservation || reservation.expiresAt <= new Date() ||
              Money.decimal(decision.approvedAmount ?? claim.claimedAmount).gt(reservation.amount))) {
            throw new ConflictException('الحجز الوطني للمطالبة غير صالح أو لا يغطي المبلغ المعتمد');
          }
          if (reservation) {
            const multi = reservation.preAuthCase._count.serviceLines > 0;
            const reservationDelta = multi ? claimedDec : Money.decimal(reservation.amount);
            const remaining = Money.subtractDecimal(reservation.amount, reservationDelta);
            currentReserved = Money.subtractDecimal(currentReserved, reservationDelta);
            if (remaining.lt(0) || currentReserved.lt(0))
              throw new ConflictException('رصيد الحجز لا يطابق دفتر التغطية');
            await tx.coverageReservation.update({
              where: { id: reservation.id },
              data: {
                ...(multi ? { amount: Money.toDbString(remaining) } : {}),
                ...(remaining.isZero() ? {
                  status: decision.status === 'REJECTED' ? ReservationStatus.RELEASED : ReservationStatus.CONSUMED,
                  releasedAt: new Date(),
                } : {}),
              },
            });
          }
        }

        if (decision.status !== 'REJECTED') {
          approvedDec = Money.roundDecimal(
            decision.approvedAmount ?? claim.claimedAmount,
          );
          if (!Money.isPositive(approvedDec) || approvedDec.gt(claimedDec)) {
            throw new BadRequestException(
              `المبلغ المعتمد للمطالبة ${claim.claimNumber} غير صالح`,
            );
          }

          const availableWithReleasedReservation = Money.subtractDecimal(
            claim.policy.annualLimit,
            Money.addDecimal(currentUsed, currentReserved),
          );
          if (approvedDec.gt(availableWithReleasedReservation)) {
            throw new BadRequestException(
              `تجاوز السقف الوطني المتاح للمطالبة ${claim.claimNumber}`,
            );
          }

          copayDec = Money.splitShareDecimal(
            approvedDec,
            claim.policy.copayPercent,
          ).patientShare;
          currentUsed = Money.addDecimal(currentUsed, approvedDec);
          currentSettled = Money.addDecimal(currentSettled, approvedDec);

          status =
            decision.status === 'PARTIALLY_APPROVED' ||
            approvedDec.lt(claimedDec)
              ? ClaimEnvelopeStatus.PARTIALLY_APPROVED
              : ClaimEnvelopeStatus.APPROVED;
        }

        await tx.nationalCoverageLedger.update({
          where: { policyId: claim.policyId },
          data: {
            usedAmount: Money.toDbString(currentUsed),
            reservedAmount: Money.toDbString(currentReserved),
            settledAmount: Money.toDbString(currentSettled),
          },
        });

        const rejectedPortion = Money.subtractDecimal(claimedDec, approvedDec);
        batchApprovedDec = Money.addDecimal(batchApprovedDec, approvedDec);
        batchRejectedDec = Money.addDecimal(batchRejectedDec, rejectedPortion);

        const fhirResp = this.fhir.buildClaimResponseResource({
          id: `CLMRESP-${claim.claimNumber}`,
          requestClaimRef: claim.externalClaimId,
          outcome:
            status === ClaimEnvelopeStatus.APPROVED
              ? 'complete'
              : status === ClaimEnvelopeStatus.PARTIALLY_APPROVED
                ? 'partial'
                : 'error',
          disposition: decision.reason.trim(),
          payerCode: batch.payer.code,
          payerName: batch.payer.nameAr,
          patientId: claim.policy.globalPatientId,
          currency: batch.currency,
          submittedAmount: claimedDec,
          benefitAmount: approvedDec,
          copayAmount: copayDec,
          denialCode: decision.denialCode,
        });
        claimResponses.push(fhirResp);

        await tx.claimEnvelope.update({
          where: { id: claim.id },
          data: {
            approvedAmount: Money.toDbString(approvedDec),
            patientCopayAmount: Money.toDbString(copayDec),
            status,
            adjudicationReason: decision.reason.trim(),
            denialCode: decision.denialCode?.trim() || null,
            fhirClaimResponseResource: fhirResp as Prisma.InputJsonValue,
          },
        });
      }

      const updatedBatch = await tx.claimBatchEnvelope.update({
        where: { id: batch.id },
        data: {
          status: BatchStatus.ADJUDICATED,
          totalApprovedAmount: Money.toDbString(batchApprovedDec),
          totalRejectedAmount: Money.toDbString(batchRejectedDec),
          adjudicatedAt: new Date(),
        },
        include: {
          provider: { select: { id: true, code: true, nameAr: true } },
          payer: { select: { id: true, code: true, nameAr: true } },
          claims: { orderBy: { id: 'asc' } },
        },
      });

      await this.outbox.enqueueInTransaction(tx, {
        targetActorType: ActorType.PROVIDER,
        targetOrgId: batch.providerOrgId,
        eventType: 'CLAIM_BATCH_ADJUDICATED',
        entityType: 'ClaimBatchEnvelope',
        entityId: batch.id,
        targetUrl: batch.provider.webhookUrl,
        payload: {
          resourceType: 'ClaimResponse',
          batchNumber: batch.batchNumber,
          externalBatchId: batch.externalBatchId,
          payerCode: batch.payer.code,
          totalApprovedAmount: Money.toDbString(batchApprovedDec),
          totalRejectedAmount: Money.toDbString(batchRejectedDec),
          decisions: updatedBatch.claims.map((c) => ({
            externalClaimId: c.externalClaimId,
            status: c.status,
            approvedAmount: Money.toDbString(c.approvedAmount ?? 0),
            reason: c.adjudicationReason,
            denialCode: c.denialCode,
          })),
          fhirClaimResponses: claimResponses,
        },
      });

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId: batch.providerOrgId,
        payerOrgId: batch.payerOrgId,
        action: 'ADJUDICATE_CLAIM_BATCH',
        entityType: 'ClaimBatchEnvelope',
        entityId: batch.id,
        details: {
          batchNumber: batch.batchNumber,
          totalApprovedAmount: Money.toDbString(batchApprovedDec),
          totalRejectedAmount: Money.toDbString(batchRejectedDec),
        },
      });

      return updatedBatch;
    });
  }

  listPayerAppeals(
    actor: ClearinghouseJwtPayload,
    status?: AppealStatus,
  ) {
    const payerOrgId = this.assertPayerOrg(actor);
    return this.prisma.claimAppeal.findMany({
      where: {
        payerOrgId,
        ...(status ? { status } : {}),
      },
      include: {
        supplement: { include: { results: { orderBy: { sequence: 'asc' }, select: { sequence: true, action: true, amount: true, receivedAt: true } } } },
        provider: { select: { id: true, code: true, nameAr: true, hisVendor: true } },
        policy: {
          select: {
            id: true,
            beneficiaryName: true,
            policyNumber: true,
            annualLimit: true,
            ledger: true,
          },
        },
        claimEnvelope: {
          select: {
            id: true,
            claimNumber: true,
            externalClaimId: true,
            claimedAmount: true,
            approvedAmount: true,
            status: true,
            denialCode: true,
            adjudicationReason: true,
          },
        },
        batch: {
          select: { id: true, batchNumber: true, externalBatchId: true, status: true },
        },
      },
      orderBy: { id: 'desc' },
    });
  }

  async decideClaimAppeal(
    actor: ClearinghouseJwtPayload,
    appealId: number,
    dto: DecideClaimAppealDto,
  ) {
    const payerOrgId = this.assertPayerOrg(actor);

    return this.prisma.$transaction(async (tx) => {
      const header = await tx.claimAppeal.findUnique({
        where: { id: appealId },
        select: { id: true, payerOrgId: true, policyId: true, batchId: true },
      });
      if (!header) {
        throw new NotFoundException('طلب الطعن غير موجود');
      }
      if (header.payerOrgId !== payerOrgId) {
        throw new ForbiddenException(
          'عزل الضامنين: لا يمكن البت في طعن يخص جهة ضامنة أخرى',
        );
      }

      await tx.$queryRaw`SELECT id FROM "ClaimBatchEnvelope" WHERE id=${header.batchId} FOR UPDATE`;
      await this.lockPolicyCoverage(tx, header.policyId);

      const appeal = await tx.claimAppeal.findUniqueOrThrow({
        where: { id: appealId },
        include: {
          claimEnvelope: true,
          batch: true,
          provider: true,
          payer: true,
          policy: { include: { ledger: true } },
        },
      });

      if (
        appeal.status !== AppealStatus.SUBMITTED &&
        appeal.status !== AppealStatus.UNDER_REVIEW
      ) {
        throw new ConflictException(
          `تم البت في الطعن (${appeal.appealNumber}) مسبقًا بحالة (${appeal.status})`,
        );
      }

      const original = appeal.originalDisbursementNumber;
      if (appeal.batch.status !== (original ? BatchStatus.SETTLED : BatchStatus.ADJUDICATED))
        throw new ConflictException('حالة الدفعة لا تطابق نوع الطعن');
      const prior = original ? await tx.claimAppeal.aggregate({
        where: { claimEnvelopeId: appeal.claimEnvelopeId, originalDisbursementNumber: original },
        _sum: { approvedDeltaAmount: true },
      }) : null;
      if (dto.decision === 'REJECTED' && !Money.eq(dto.approvedDeltaAmount ?? 0, 0)) {
        throw new BadRequestException('قرار الرفض لا يجيز زيادة المبلغ');
      }
      const disputedDec = Money.decimal(appeal.disputedAmount);
      let approvedDeltaDec = Money.decimal(0);
      let nextAppealStatus: AppealStatus = AppealStatus.REJECTED;
      let newClaimApprovedDec = Money.addDecimal(
        appeal.claimEnvelope.approvedAmount ?? 0, prior?._sum.approvedDeltaAmount ?? 0,
      );
      let nextClaimStatus = appeal.claimEnvelope.status;
      let nextCopayDec = original ? Money.splitShareDecimal(newClaimApprovedDec, appeal.policy.copayPercent).patientShare
        : Money.decimal(appeal.claimEnvelope.patientCopayAmount ?? 0);

      if (
        dto.decision === 'APPROVED' ||
        dto.decision === 'PARTIALLY_APPROVED'
      ) {
        approvedDeltaDec = Money.roundDecimal(
          dto.approvedDeltaAmount ?? appeal.disputedAmount,
        );
        if (!Money.isPositive(approvedDeltaDec)) {
          throw new BadRequestException(
            'المبلغ المعتمد في الطعن يجب أن يكون أكبر من صفر',
          );
        }
        if (
          approvedDeltaDec.gt(disputedDec) ||
          (dto.decision === 'PARTIALLY_APPROVED' && approvedDeltaDec.eq(disputedDec)) ||
          Money.addDecimal(newClaimApprovedDec, approvedDeltaDec).gt(appeal.claimEnvelope.claimedAmount) ||
          approvedDeltaDec.gt(appeal.batch.totalRejectedAmount)
        ) {
          throw new BadRequestException(
            'مبلغ الاعتماد لا يطابق القرار أو يتجاوز الرصيد المرفوض',
          );
        }

        const ledger =
          appeal.policy.ledger ??
          (await tx.nationalCoverageLedger.create({
            data: { policyId: appeal.policyId },
          }));

        const remaining = Money.subtractDecimal(
          appeal.policy.annualLimit,
          Money.addDecimal(ledger.usedAmount, ledger.reservedAmount),
        );
        if (approvedDeltaDec.gt(remaining)) {
          throw new BadRequestException(
            `يتجاوز اعتماد الطعن السقف الوطني المتاح للمستفيد (${Money.toDbString(remaining)} د.ل)`,
          );
        }

        const nextUsed = Money.addDecimal(ledger.usedAmount, approvedDeltaDec);
        const nextSettled = Money.addDecimal(
          ledger.settledAmount,
          approvedDeltaDec,
        );
        await tx.nationalCoverageLedger.update({
          where: { policyId: appeal.policyId },
          data: {
            usedAmount: Money.toDbString(nextUsed),
            settledAmount: Money.toDbString(nextSettled),
          },
        });

        newClaimApprovedDec = Money.addDecimal(
          newClaimApprovedDec,
          approvedDeltaDec,
        );
        nextCopayDec = Money.splitShareDecimal(
          newClaimApprovedDec,
          appeal.policy.copayPercent,
        ).patientShare;
        nextClaimStatus = newClaimApprovedDec.gte(
          Money.decimal(appeal.claimEnvelope.claimedAmount),
        )
          ? ClaimEnvelopeStatus.APPROVED
          : ClaimEnvelopeStatus.PARTIALLY_APPROVED;

        // Settled claims and batches retain their original adjudication.
        if (!original) {
          await tx.claimEnvelope.update({
            where: { id: appeal.claimEnvelopeId },
            data: {
              approvedAmount: Money.toDbString(newClaimApprovedDec),
              patientCopayAmount: Money.toDbString(nextCopayDec),
              status: nextClaimStatus,
              denialCode: null,
              adjudicationReason: dto.decisionReason.trim(),
            },
          });

          const nextBatchApproved = Money.addDecimal(
            appeal.batch.totalApprovedAmount,
            approvedDeltaDec,
          );
          const nextBatchRejected = Money.subtractDecimal(
            appeal.batch.totalRejectedAmount,
            approvedDeltaDec,
          );

          await tx.claimBatchEnvelope.update({
            where: { id: appeal.batchId },
            data: {
              totalApprovedAmount: Money.toDbString(nextBatchApproved),
              totalRejectedAmount: Money.toDbString(nextBatchRejected),
            },
          });
        }

        nextAppealStatus =
          dto.decision === 'PARTIALLY_APPROVED' ||
          approvedDeltaDec.lt(disputedDec)
            ? AppealStatus.PARTIALLY_APPROVED
            : AppealStatus.APPROVED;
      }

      const fhirResp = this.fhir.buildClaimResponseResource({
        id: `APLRESP-${appeal.appealNumber}`,
        requestClaimRef: appeal.claimEnvelope.externalClaimId,
        outcome:
          nextAppealStatus === AppealStatus.APPROVED
            ? 'complete'
            : nextAppealStatus === AppealStatus.PARTIALLY_APPROVED
              ? 'partial'
              : 'error',
        disposition: dto.decisionReason.trim(),
        payerCode: appeal.payer.code,
        payerName: appeal.payer.nameAr,
        patientId: appeal.policy.globalPatientId,
        currency: appeal.batch.currency,
        submittedAmount: disputedDec,
        benefitAmount: approvedDeltaDec,
        copayAmount: original ? Money.subtractDecimal(nextCopayDec, Money.splitShareDecimal(
          Money.subtractDecimal(newClaimApprovedDec, approvedDeltaDec), appeal.policy.copayPercent,
        ).patientShare) : nextCopayDec,
      });

      const updatedAppeal = await tx.claimAppeal.update({
        where: { id: appeal.id },
        data: {
          status: nextAppealStatus,
          approvedDeltaAmount: Money.toDbString(approvedDeltaDec),
          decisionReason: dto.decisionReason.trim(),
          decidedByUserId: typeof actor.sub === 'number' ? actor.sub : null,
          decidedAt: new Date(),
          fhirResponsePayload: fhirResp as Prisma.InputJsonValue,
        },
        include: {
          claimEnvelope: true,
          batch: true,
          provider: { select: { id: true, code: true, nameAr: true } },
          payer: { select: { id: true, code: true, nameAr: true } },
          policy: { include: { ledger: true } },
        },
      });

      await this.outbox.enqueueInTransaction(tx, {
        targetActorType: ActorType.PROVIDER,
        targetOrgId: appeal.providerOrgId,
        eventType: 'CLAIM_APPEAL_DECIDED',
        entityType: 'ClaimAppeal',
        entityId: appeal.id,
        targetUrl: appeal.provider.webhookUrl,
        payload: {
          appealNumber: updatedAppeal.appealNumber,
          appealId: updatedAppeal.id,
          ...(original ? { originalDisbursementNumber: original } : {}),
          disputedAmount: Money.toDbString(disputedDec),
          externalAppealId: updatedAppeal.externalAppealId,
          externalClaimId: appeal.claimEnvelope.externalClaimId,
          batchNumber: appeal.batch.batchNumber,
          externalBatchId: appeal.batch.externalBatchId,
          payerCode: appeal.payer.code,
          status: updatedAppeal.status,
          approvedDeltaAmount: Money.toDbString(approvedDeltaDec),
          newClaimApprovedAmount: Money.toDbString(newClaimApprovedDec),
          decisionReason: dto.decisionReason.trim(),
          fhirClaimResponse: fhirResp,
        },
      });

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId: appeal.providerOrgId,
        payerOrgId: appeal.payerOrgId,
        action: 'DECIDE_CLAIM_APPEAL',
        entityType: 'ClaimAppeal',
        entityId: appeal.id,
        details: {
          appealNumber: updatedAppeal.appealNumber,
          decision: updatedAppeal.status,
          approvedDeltaAmount: Money.toDbString(approvedDeltaDec),
          reason: dto.decisionReason.trim(),
        },
      });

      return updatedAppeal;
    });
  }

  async settleAppeal(actor: ClearinghouseJwtPayload, appealId: number, dto: SettleClaimBatchDto) {
    const payerOrgId = this.assertPayerOrg(actor);
    const bankTransferRef = dto.bankTransferRef.trim().toUpperCase();
    const valueDate = new Date(dto.valueDate);
    if (bankTransferRef.length < 5 || bankTransferRef.length > 200 ||
        (dto.paymentChannel && dto.paymentChannel !== SettlementChannel.BANK_TRANSFER))
      throw new BadRequestException('يلزم مرجع تحويل مصرفي مستقل للطعن');
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ClaimAppeal" WHERE id=${appealId} AND "payerOrgId"=${payerOrgId} FOR UPDATE`;
      const appeal = await tx.claimAppeal.findFirst({
        where: { id: appealId, payerOrgId },
        include: { originalSettlement: true, supplement: true, batch: true, claimEnvelope: true,
          payer: { select: { code: true } }, provider: { select: { webhookUrl: true } } },
      });
      if (!appeal) throw new NotFoundException('الطعن غير موجود لدى الضامن');
      if (appeal.supplement) {
        if (appeal.supplement.bankTransferRef !== bankTransferRef ||
            appeal.supplement.valueDate.getTime() !== valueDate.getTime())
          throw new ConflictException('سبق تسجيل حوالة أخرى لهذا الطعن');
        return appeal.supplement;
      }
      const original = appeal.originalSettlement;
      if (!original || original.batchId !== appeal.batchId || original.payerOrgId !== payerOrgId ||
          appeal.batch.status !== BatchStatus.SETTLED || valueDate < original.valueDate ||
          (appeal.status !== AppealStatus.APPROVED && appeal.status !== AppealStatus.PARTIALLY_APPROVED) ||
          !appeal.approvedDeltaAmount || !Money.isPositive(appeal.approvedDeltaAmount))
        throw new ConflictException('لا توجد زيادة تكميلية معتمدة قابلة للتحويل في هذا التاريخ');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'payment:' + payerOrgId + ':' + bankTransferRef}, 0))`;
      if (await tx.settlementDisbursement.findFirst({
        where: { payerOrgId, bankTransferRef: { equals: bankTransferRef, mode: 'insensitive' } },
      }) || await tx.appealDisbursement.findFirst({ where: { payerOrgId, bankTransferRef } }))
        throw new ConflictException('استُخدم المرجع المصرفي لحوالة أخرى');
      const amount = Money.toDbString(appeal.approvedDeltaAmount);
      const payment = await tx.appealDisbursement.create({
        data: { appealId, payerOrgId, bankTransferRef, valueDate, amount,
          disbursementNumber: 'SUP-LY-' + randomUUID(),
          settledByUserId: typeof actor.sub === 'number' ? actor.sub : null },
      });
      const payload = {
        appealId, appealNumber: appeal.appealNumber, externalAppealId: appeal.externalAppealId,
        externalClaimId: appeal.claimEnvelope.externalClaimId, batchNumber: appeal.batch.batchNumber,
        externalBatchId: appeal.batch.externalBatchId, payerCode: appeal.payer.code,
        originalDisbursementNumber: original.disbursementNumber, disbursementNumber: payment.disbursementNumber,
        bankTransferRef, valueDate: valueDate.toISOString(), amount, currency: original.currency,
      };
      await this.outbox.enqueueInTransaction(tx, {
        targetActorType: ActorType.PROVIDER, targetOrgId: appeal.providerOrgId,
        eventType: 'CLAIM_APPEAL_SETTLED', entityType: 'ClaimAppeal', entityId: appealId,
        targetUrl: appeal.provider.webhookUrl, payload,
      });
      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType, actorUserId: payment.settledByUserId, actorClientId: actor.clientId ?? null,
        providerOrgId: appeal.providerOrgId, payerOrgId, action: 'SETTLE_NATIONAL_APPEAL',
        entityType: 'ClaimAppeal', entityId: appealId, details: payload,
      });
      return payment;
    });
  }

  async recordSupplementResult(actor: ClearinghouseJwtPayload, dto: SupplementResultDto,
    deliveryId: string, signature: string, timestampIso: string) {
    const providerOrgId = this.assertProviderOrg(actor);
    if (actor.authKind !== 'OAUTH_CLIENT' || !actor.clientId || deliveryId !== dto.requestId)
      throw new ForbiddenException('يلزم عميل المؤسسة الموقّع');
    const client = await this.prisma.integrationClient.findFirst({
      where: { actorType: ActorType.PROVIDER, clientId: actor.clientId, providerOrgId, isActive: true },
    });
    const { disbursementNumber, noticeDeliveryId, sequence, action, amount, requestId } = dto;
    const payload = { disbursementNumber, noticeDeliveryId, sequence, action, amount, requestId };
    if (!client?.hmacSigningSecret || !verifyHmacSignature({ signingSecret: client.hmacSigningSecret,
      timestampIso, deliveryId, signature, rawPayload: JSON.stringify(payload) }).ok)
      throw new ForbiddenException('تعذر التحقق من توقيع النتيجة');
    return this.prisma.$transaction(async tx => {
      const notice = await tx.outboxDelivery.findFirst({ where: { deliveryId: noticeDeliveryId,
        targetActorType: ActorType.PROVIDER, targetOrgId: providerOrgId,
        eventType: 'CLAIM_APPEAL_SETTLED', entityType: 'ClaimAppeal',
        payload: { path: ['disbursementNumber'], equals: disbursementNumber } } });
      if (!notice) throw new NotFoundException('الحوالة غير متاحة لهذه المؤسسة');
      const appealId = notice.entityId;
      await tx.$queryRaw`SELECT "appealId" FROM "AppealDisbursement" WHERE "appealId"=${appealId} FOR UPDATE`;
      const payment = await tx.appealDisbursement.findFirstOrThrow({
        where: { appealId, disbursementNumber, appeal: { providerOrgId } },
        include: { results: { orderBy: { sequence: 'desc' } }, appeal: { select: { payer: { select: { webhookUrl: true } } } } },
      });
      const previous = await tx.appealReconciliationResult.findUnique({ where: { id: requestId } });
      if (previous) {
        if (previous.appealId !== appealId || previous.sequence !== sequence || previous.action !== action ||
          !Money.decimal(previous.amount).eq(amount)) throw new ConflictException('نتيجة مطابقة متعارضة');
        return { acknowledged: true, requestId };
      }
      const last = payment.results[0];
      const refunded = payment.results.filter(r => r.action === 'REFUNDED')
        .reduce((sum, r) => Money.addDecimal(sum, r.amount), Money.decimal(0));
      if (sequence !== (last?.sequence ?? 0) + 1 ||
          (action === 'MATCHED') !== (!last || last.action === 'REVERSED') ||
          (action === 'REVERSED' && last?.action !== 'MATCHED') ||
          (action === 'REFUNDED' ? !Money.decimal(amount).isPositive() || Money.decimal(amount).isZero() ||
            Money.addDecimal(refunded, amount).gt(payment.amount) : !Money.decimal(payment.amount).eq(amount)))
        throw new ConflictException('تسلسل النتيجة أو المبلغ غير صحيح');
      await tx.appealReconciliationResult.create({ data: { id: requestId, appealId, sequence, action, amount } });
      const eventType = 'SUPPLEMENT_RECONCILIATION_RESULT';
      const payerOrgId = payment.payerOrgId;
      await this.outbox.enqueueInTransaction(tx, { eventType, targetActorType: ActorType.PAYER, targetOrgId: payerOrgId,
        entityId: appealId, entityType: 'ClaimAppeal', targetUrl: payment.appeal.payer.webhookUrl,
        payload: { ...payload, eventType } });
      await this.audit.appendInTransaction(tx, { actorType: actor.actorType, actorClientId: actor.clientId,
        providerOrgId, payerOrgId, entityId: appealId, entityType: 'ClaimAppeal',
        action: 'RECORD_SUPPLEMENT_RESULT', details: payload });
      return { acknowledged: true, requestId };
    });
  }

  async recordSettlementResult(actor: ClearinghouseJwtPayload, dto: SettlementResultDto,
    deliveryId: string, signature: string, timestampIso: string) {
    const providerOrgId = this.assertProviderOrg(actor);
    if (actor.authKind !== 'OAUTH_CLIENT' || !actor.clientId || deliveryId !== dto.requestId)
      throw new ForbiddenException('يلزم عميل المؤسسة الموقّع');
    const client = await this.prisma.integrationClient.findFirst({
      where: { actorType: ActorType.PROVIDER, clientId: actor.clientId, providerOrgId, isActive: true },
    });
    const { correctionNumber, noticeDeliveryId, reviewId, decision, requestId } = dto;
    const payload = { correctionNumber, noticeDeliveryId, reviewId, decision, requestId };
    if (!client?.hmacSigningSecret || !verifyHmacSignature({ signingSecret: client.hmacSigningSecret,
      timestampIso, deliveryId, signature, rawPayload: JSON.stringify(payload) }).ok)
      throw new ForbiddenException('تعذر التحقق من توقيع النتيجة');
    return this.prisma.$transaction(async tx => {
      const notice = await tx.outboxDelivery.findFirst({ where: { deliveryId: noticeDeliveryId,
        targetActorType: ActorType.PROVIDER, targetOrgId: providerOrgId,
        eventType: 'CLAIM_BATCH_SETTLEMENT_CORRECTED', entityType: 'SettlementDisbursement',
        payload: { path: ['correctionNumber'], equals: correctionNumber } } });
      if (!notice) throw new NotFoundException('إشعار التصحيح غير متاح لهذه المؤسسة');
      const source = await tx.settlementDisbursement.findFirstOrThrow({
        where: { id: notice.entityId, providerOrgId }, include: { payer: true },
      });
      await tx.$queryRaw`SELECT id FROM "ClaimBatchEnvelope" WHERE id=${source.batchId} FOR UPDATE`;
      const eventType = 'SETTLEMENT_REVIEW_RESULT';
      const target = { eventType, targetActorType: ActorType.PAYER, targetOrgId: source.payerOrgId,
        entityId: source.id, entityType: 'SettlementDisbursement' };
      const prior = await tx.outboxDelivery.findFirst({ where: { ...target, OR: [
        { payload: { path: ['requestId'], equals: requestId } },
        { payload: { path: ['reviewId'], equals: reviewId } },
      ] } });
      if (prior) {
        const saved = prior.payload as Record<string, unknown>;
        if (Object.entries(payload).some(([key, value]) => saved[key] !== value))
          throw new ConflictException('نتيجة المراجعة متعارضة');
        return { acknowledged: true, requestId };
      }
      const item = await this.outbox.enqueueInTransaction(tx, { ...target, targetUrl: source.payer.webhookUrl,
        payload: { ...payload, eventType, disbursementNumber: source.disbursementNumber } });
      await this.audit.appendInTransaction(tx, { actorType: actor.actorType, actorClientId: actor.clientId,
        providerOrgId, payerOrgId: source.payerOrgId, entityId: source.id, entityType: target.entityType,
        action: 'RECORD_SETTLEMENT_RESULT', details: { ...payload, resultDeliveryId: item.deliveryId } });
      return { acknowledged: true, requestId };
    });
  }

  async issueCorrection(
    actor: ClearinghouseJwtPayload,
    batchId: number,
    dto: SettlementCorrectionDto,
  ) {
    const payerOrgId = this.assertPayerOrg(actor);
    const eventType = 'CLAIM_BATCH_SETTLEMENT_CORRECTED';
    const correctionNumber = dto.correctionNumber.toLowerCase();
    const reason = dto.reason.trim();
    const evidenceRef = dto.evidenceRef.trim();
    if (reason.length < 10 || !evidenceRef)
      throw new BadRequestException('يلزم توثيق التصحيح');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ClaimBatchEnvelope" WHERE id=${batchId} FOR UPDATE`;
      const batch = await tx.claimBatchEnvelope.findUnique({
        where: { id: batchId },
        include: { settlement: true, provider: true },
      });
      if (!batch) throw new NotFoundException('الدفعة غير موجودة');
      if (batch.payerOrgId !== payerOrgId)
        throw new ForbiddenException('الدفعة تخص جهة أخرى');
      const source = batch.settlement;
      if (
        !source ||
        batch.status !== BatchStatus.SETTLED ||
        source.currency !== 'LYD'
      )
        throw new ConflictException('يلزم وجود تسوية محلية مكتملة');
      const target = {
        targetActorType: ActorType.PROVIDER,
        targetOrgId: batch.providerOrgId,
        entityType: 'SettlementDisbursement',
        entityId: source.id,
      };
      const original = await tx.outboxDelivery.findFirst({
        where: { ...target, eventType: 'CLAIM_BATCH_SETTLED' },
      });
      if (!original) throw new ConflictException('إشعار التسوية غير موجود');
      const grossApprovedAmount = Money.toDbString(batch.totalApprovedAmount);
      const clearingFeeAmount = Money.toDbString(dto.clearingFeeAmount);
      const netPayableAmount = Money.toDbString(dto.netPayableAmount);
      if (
        !Money.isPositive(netPayableAmount) ||
        !Money.eq(
          Money.subtractDecimal(grossApprovedAmount, clearingFeeAmount),
          netPayableAmount,
        )
      )
        throw new BadRequestException('لا يوجد فرق صالح يطابق قرار الضامن');
      const previousCorrectionNumber = dto.previousCorrectionNumber?.toLowerCase();
      const payload: Record<string, string> = {
        ...(previousCorrectionNumber && { previousCorrectionNumber }),
        eventType,
        correctionNumber,
        reason,
        evidenceRef,
        originalDeliveryId: original.deliveryId,
        externalBatchId: batch.externalBatchId,
        disbursementNumber: source.disbursementNumber,
        bankTransferRef: source.bankTransferRef,
        currency: source.currency,
        grossApprovedAmount,
        clearingFeeAmount,
        netPayableAmount,
      };
      const previous = await tx.outboxDelivery.findFirst({
        where: { ...target, eventType, payload: { path: ['correctionNumber'], equals: correctionNumber } },
      });
      if (previous) {
        const saved = previous.payload as Record<string, unknown>;
        if (saved.previousCorrectionNumber !== previousCorrectionNumber || Object.keys(payload).some((k) => saved[k] !== payload[k]))
          throw new ConflictException('سبق إصدار إشعار تصحيح مختلف');
        return {
          deliveryId: previous.deliveryId,
          correctionNumber,
          alreadyProcessed: true,
        };
      }
      const latest = await tx.outboxDelivery.findFirst({ where: { ...target, eventType }, orderBy: { id: 'desc' } });
      const last = latest?.payload as Record<string, string> | undefined;
      if (last?.correctionNumber !== previousCorrectionNumber) throw new ConflictException('تغير آخر إصدار للتصحيح');
      const decisions = await tx.outboxDelivery.findMany({
        where: { entityId: source.id, eventType: 'SETTLEMENT_REVIEW_RESULT', targetOrgId: payerOrgId },
        select: { payload: true },
      });
      const approved = decisions.map(row => row.payload as { reviewId: number; noticeDeliveryId: string; decision: string })
        .filter(row => row.decision !== 'RETURN').sort((a, b) => b.reviewId - a.reviewId)[0];
      if (latest && !decisions.some(row => (row.payload as Record<string, unknown>).noticeDeliveryId === latest.deliveryId))
        throw new ConflictException('بانتظار نتيجة مراجعة الإصدار السابق');
      const active = approved && await tx.outboxDelivery.findUnique({ where: { deliveryId: approved.noticeDeliveryId } });
      const baseline = active?.payload as Record<string, string> | undefined;
      if (Money.eq(baseline?.clearingFeeAmount ?? source.clearingFeeAmount, clearingFeeAmount) &&
          Money.eq(baseline?.grossApprovedAmount ?? source.grossApprovedAmount, grossApprovedAmount))
        throw new BadRequestException('لا يوجد فرق عن آخر مبلغ معتمد');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27011,hashtext(${correctionNumber}))`;
      if (
        await tx.outboxDelivery.findFirst({
          where: {
            eventType,
            payload: { path: ['correctionNumber'], equals: correctionNumber },
          },
        })
      )
        throw new ConflictException('معرف التصحيح مستخدم');
      const item = await this.outbox.enqueueInTransaction(tx, {
        ...target,
        eventType,
        targetUrl: batch.provider.webhookUrl,
        payload,
      });
      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId: batch.providerOrgId,
        payerOrgId,
        action: 'ISSUE_SETTLEMENT_CORRECTION',
        entityType: target.entityType,
        entityId: source.id,
        details: { ...payload, deliveryId: item.deliveryId },
      });
      return {
        deliveryId: item.deliveryId,
        correctionNumber,
        alreadyProcessed: false,
      };
    });
  }

  async settleClaimBatch(
    actor: ClearinghouseJwtPayload,
    batchId: number,
    dto: SettleClaimBatchDto,
  ) {
    const payerOrgId = this.assertPayerOrg(actor);

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ClaimBatchEnvelope" WHERE id=${batchId} AND "payerOrgId"=${payerOrgId} FOR UPDATE`;
      const batch = await tx.claimBatchEnvelope.findUnique({
        where: { id: batchId },
        include: {
          provider: true,
          payer: true,
          settlement: true,
        },
      });
      if (!batch) {
        throw new NotFoundException('دفعة المطالبات غير موجودة');
      }
      if (batch.payerOrgId !== payerOrgId) {
        throw new ForbiddenException(
          'عزل الضامنين: لا تملك صلاحية تسوية دفعة تخص جهة ضامنة أخرى',
        );
      }
      if (batch.status === BatchStatus.SETTLED || batch.settlement) {
        throw new ConflictException('تمت التسوية البنكية لهذه الدفعة مسبقًا');
      }
      if (batch.status !== BatchStatus.ADJUDICATED) {
        throw new BadRequestException(
          'لا يمكن تنفيذ التسوية البنكية قبل اعتماد البت النهائي للدفعة',
        );
      }

      if (await tx.claimAppeal.findFirst({
        where: { batchId, status: { in: [AppealStatus.SUBMITTED, AppealStatus.UNDER_REVIEW] } },
        select: { id: true },
      })) {
        throw new ConflictException('يتعين البت في الطعون المعلقة قبل التسوية');
      }
      const grossApprovedDec = Money.roundDecimal(batch.totalApprovedAmount);
      if (!Money.isPositive(grossApprovedDec)) {
        throw new BadRequestException(
          'لا يوجد رصيد معتمد موجب لتسويته بنكيًا لهذه الدفعة',
        );
      }
      const feeDec = Money.roundDecimal(batch.clearingFeeAmount);
      const netRaw = Money.subtractDecimal(grossApprovedDec, feeDec);
      const netPayableDec = netRaw.lt(0) ? Money.decimal(0) : netRaw;

      const valueDate = new Date(dto.valueDate);
      const paymentChannel =
        dto.paymentChannel ?? SettlementChannel.BANK_TRANSFER;
      const disbursementNumber = `STL-LY-${Date.now()}-${randomBytes(3).toString('hex').toUpperCase()}`;

      const fhirPaymentReconciliation =
        this.fhir.buildPaymentReconciliationResource({
          id: disbursementNumber,
          batchNumber: batch.batchNumber,
          payerCode: batch.payer.code,
          payerName: batch.payer.nameAr,
          providerCode: batch.provider.code,
          providerName: batch.provider.nameAr,
          paymentChannel,
          bankTransferRef: dto.bankTransferRef.trim(),
          valueDateIso: valueDate.toISOString(),
          currency: batch.currency,
          grossApprovedAmount: grossApprovedDec,
          clearingFeeAmount: feeDec,
          netPayableAmount: netPayableDec,
        });

      const transferRef = dto.bankTransferRef.trim().toUpperCase();
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'payment:' + payerOrgId + ':' + transferRef}, 0))`;
      if (await tx.appealDisbursement.findFirst({ where: { payerOrgId, bankTransferRef: transferRef } }))
        throw new ConflictException('المرجع مستخدم لحوالة تكميلية');
      const disbursement = await tx.settlementDisbursement.create({
        data: {
          disbursementNumber,
          batchId: batch.id,
          providerOrgId: batch.providerOrgId,
          payerOrgId: batch.payerOrgId,
          grossApprovedAmount: Money.toDbString(grossApprovedDec),
          clearingFeeAmount: Money.toDbString(feeDec),
          netPayableAmount: Money.toDbString(netPayableDec),
          currency: batch.currency,
          paymentChannel,
          bankTransferRef: dto.bankTransferRef.trim(),
          valueDate,
          notes: dto.notes?.trim() || null,
          settledByUserId: typeof actor.sub === 'number' ? actor.sub : null,
          fhirPaymentReconciliation:
            fhirPaymentReconciliation as Prisma.InputJsonValue,
        },
      });

      await tx.claimBatchEnvelope.update({
        where: { id: batch.id },
        data: { status: BatchStatus.SETTLED },
      });

      await this.outbox.enqueueInTransaction(tx, {
        targetActorType: ActorType.PROVIDER,
        targetOrgId: batch.providerOrgId,
        eventType: 'CLAIM_BATCH_SETTLED',
        entityType: 'SettlementDisbursement',
        entityId: disbursement.id,
        targetUrl: batch.provider.webhookUrl,
        payload: {
          disbursementNumber: disbursement.disbursementNumber,
          batchNumber: batch.batchNumber,
          externalBatchId: batch.externalBatchId,
          payerCode: batch.payer.code,
          grossApprovedAmount: Money.toDbString(grossApprovedDec),
          clearingFeeAmount: Money.toDbString(feeDec),
          netPayableAmount: Money.toDbString(netPayableDec),
          currency: batch.currency,
          paymentChannel,
          bankTransferRef: disbursement.bankTransferRef,
          valueDate: valueDate.toISOString(),
          fhirPaymentReconciliation,
        },
      });

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId: batch.providerOrgId,
        payerOrgId: batch.payerOrgId,
        action: 'SETTLE_CLAIM_BATCH',
        entityType: 'SettlementDisbursement',
        entityId: disbursement.id,
        details: {
          disbursementNumber: disbursement.disbursementNumber,
          batchNumber: batch.batchNumber,
          netPayableAmount: Money.toDbString(netPayableDec),
          bankTransferRef: disbursement.bankTransferRef,
          paymentChannel,
        },
      });

      return disbursement;
    });
  }

  listPayerSettlements(actor: ClearinghouseJwtPayload) {
    const payerOrgId = this.assertPayerOrg(actor);
    return this.prisma.settlementDisbursement.findMany({
      where: { payerOrgId },
      include: {
        provider: { select: { id: true, code: true, nameAr: true } },
        batch: {
          select: {
            id: true,
            batchNumber: true,
            externalBatchId: true,
            claimCount: true,
            status: true,
          },
        },
      },
      orderBy: { id: 'desc' },
    });
  }

  async expireStaleReservations(actor: ClearinghouseJwtPayload) {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const stale = await tx.coverageReservation.findMany({
        where: {
          status: ReservationStatus.ACTIVE,
          expiresAt: { lte: now },
        },
        include: {
          provider: true,
          payer: true,
          preAuthCase: true,
        },
        orderBy: { id: 'asc' },
      });

      if (stale.length === 0) {
        return {
          expiredCount: 0,
          releasedAmountTotal: Money.toDbString(0),
          reservationIds: [] as number[],
        };
      }

      const uniquePolicyIds = [...new Set(stale.map((r) => r.policyId))].sort(
        (a, b) => a - b,
      );
      for (const policyId of uniquePolicyIds) {
        await this.lockPolicyCoverage(tx, policyId);
      }

      let releasedTotalDec = Money.decimal(0);
      const expiredIds: number[] = [];

      for (const reservation of stale) {
        await tx.$queryRaw`SELECT id FROM "PreAuthCase" WHERE id = ${reservation.preAuthCaseId} FOR UPDATE`;
        // A partial adjudication can have changed the outstanding amount while waiting.
        const fresh = await tx.coverageReservation.findUnique({
          where: { id: reservation.id },
        });
        if (!fresh || fresh.status !== ReservationStatus.ACTIVE || fresh.expiresAt > now) {
          continue;
        }

        const ledger = await tx.nationalCoverageLedger.findUnique({
          where: { policyId: reservation.policyId },
        });
        if (!ledger || Money.decimal(ledger.reservedAmount).lt(fresh.amount))
          throw new ConflictException('رصيد الحجز لا يطابق دفتر التغطية');
        const nextReserved = Money.subtractDecimal(ledger.reservedAmount, fresh.amount);
        await tx.nationalCoverageLedger.update({
          where: { policyId: reservation.policyId },
          data: { reservedAmount: Money.toDbString(nextReserved) },
        });

        await tx.coverageReservation.update({
          where: { id: reservation.id },
          data: {
            status: ReservationStatus.EXPIRED,
            releasedAt: now,
          },
        });

        if (
          reservation.preAuthCase.status === PreAuthStatus.APPROVED ||
          reservation.preAuthCase.status === PreAuthStatus.PARTIALLY_APPROVED
        ) {
          await tx.preAuthCase.update({
            where: { id: reservation.preAuthCaseId },
            data: { status: PreAuthStatus.EXPIRED },
          });
        }

        await this.outbox.enqueueInTransaction(tx, {
          targetActorType: ActorType.PROVIDER,
          targetOrgId: reservation.providerOrgId,
          eventType: 'PREAUTH_EXPIRED',
          entityType: 'PreAuthCase',
          entityId: reservation.preAuthCaseId,
          targetUrl: reservation.provider.webhookUrl,
          payload: {
            caseNumber: reservation.preAuthCase.caseNumber,
            externalRequestId: reservation.preAuthCase.externalRequestId,
            releasedAmount: Money.toDbString(fresh.amount),
            expiredAt: now.toISOString(),
          },
        });

        await this.audit.appendInTransaction(tx, {
          actorType: actor.actorType,
          actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
          providerOrgId: reservation.providerOrgId,
          payerOrgId: reservation.payerOrgId,
          action: 'EXPIRE_COVERAGE_RESERVATION',
          entityType: 'CoverageReservation',
          entityId: reservation.id,
          details: {
            caseNumber: reservation.preAuthCase.caseNumber,
            releasedAmount: Money.toDbString(fresh.amount),
          },
        });

        releasedTotalDec = Money.addDecimal(
          releasedTotalDec,
          fresh.amount,
        );
        expiredIds.push(reservation.id);
      }

      return {
        expiredCount: expiredIds.length,
        releasedAmountTotal: Money.toDbString(releasedTotalDec),
        reservationIds: expiredIds,
      };
    });
  }

  // =====================================================
  // CLEARINGHOUSE OPERATOR CONSOLE SERVICES
  // =====================================================

  listProviders() {
    return this.prisma.providerOrganization.findMany({
      orderBy: { id: 'asc' },
    });
  }

  async createProvider(
    actor: ClearinghouseJwtPayload,
    dto: CreateProviderOrgDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.providerOrganization.create({
        data: {
          code: dto.code.trim(),
          nameAr: dto.nameAr.trim(),
          nameEn: dto.nameEn.trim(),
          hisVendor: dto.hisVendor,
          licenseNumber: dto.licenseNumber.trim(),
          webhookUrl: dto.webhookUrl?.trim() || null,
          mtlsSubjectDn: dto.mtlsSubjectDn?.trim() || null,
        },
      });
      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        action: 'CREATE_PROVIDER_ORG',
        entityType: 'ProviderOrganization',
        entityId: created.id,
        details: { code: created.code, hisVendor: created.hisVendor },
      });
      return created;
    });
  }

  listPayers() {
    return this.prisma.payerOrganization.findMany({
      orderBy: { id: 'asc' },
    });
  }

  async createPayer(actor: ClearinghouseJwtPayload, dto: CreatePayerOrgDto) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.payerOrganization.create({
        data: {
          code: dto.code.trim(),
          nameAr: dto.nameAr.trim(),
          nameEn: dto.nameEn.trim(),
          payerType: dto.payerType,
          licenseNumber: dto.licenseNumber.trim(),
          webhookUrl: dto.webhookUrl?.trim() || null,
          mtlsSubjectDn: dto.mtlsSubjectDn?.trim() || null,
        },
      });
      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        action: 'CREATE_PAYER_ORG',
        entityType: 'PayerOrganization',
        entityId: created.id,
        details: { code: created.code, payerType: created.payerType },
      });
      return created;
    });
  }

  listContracts() {
    return this.prisma.networkContract.findMany({
      include: {
        provider: { select: { id: true, code: true, nameAr: true, hisVendor: true } },
        payer: { select: { id: true, code: true, nameAr: true, payerType: true } },
      },
      orderBy: { id: 'desc' },
    });
  }

  async createContract(
    actor: ClearinghouseJwtPayload,
    dto: CreateNetworkContractDto,
  ) {
    const provider = await this.prisma.providerOrganization.findUnique({
      where: { code: dto.providerCode.trim() },
    });
    const payer = await this.prisma.payerOrganization.findUnique({
      where: { code: dto.payerCode.trim() },
    });
    if (!provider || !payer) {
      throw new NotFoundException('مقدم الخدمة أو الجهة الضامنة غير موجود');
    }

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.networkContract.create({
        data: {
          providerOrgId: provider.id,
          payerOrgId: payer.id,
          contractCode: dto.contractCode.trim(),
          effectiveFrom: new Date(dto.effectiveFrom),
          effectiveTo: new Date(dto.effectiveTo),
          clearingFeeRate: Money.toRateDbString(dto.clearingFeeRate),
          defaultCopayRate: Money.toRateDbString(dto.defaultCopayRate),
          status: dto.status ?? ContractStatus.ACTIVE,
        },
      });
      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        providerOrgId: provider.id,
        payerOrgId: payer.id,
        action: 'CREATE_NETWORK_CONTRACT',
        entityType: 'NetworkContract',
        entityId: created.id,
        details: { contractCode: created.contractCode },
      });
      return created;
    });
  }

  listPolicies() {
    return this.prisma.nationalBeneficiaryPolicy.findMany({
      include: {
        payer: { select: { id: true, code: true, nameAr: true } },
        ledger: true,
      },
      orderBy: { id: 'desc' },
      take: 100,
    });
  }

  async createPolicy(
    actor: ClearinghouseJwtPayload,
    dto: CreateBeneficiaryPolicyDto,
  ) {
    const payer = await this.prisma.payerOrganization.findUnique({
      where: { code: dto.payerCode.trim() },
    });
    if (!payer) {
      throw new NotFoundException('الجهة الضامنة غير موجودة');
    }

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.nationalBeneficiaryPolicy.create({
        data: {
          payerOrgId: payer.id,
          nationalId: dto.nationalId.trim(),
          globalPatientId: dto.globalPatientId.trim(),
          memberNumber: dto.memberNumber.trim(),
          policyNumber: dto.policyNumber.trim(),
          planCode: dto.planCode.trim(),
          beneficiaryName: dto.beneficiaryName.trim(),
          annualLimit: Money.toDbString(dto.annualLimit),
          copayPercent: Money.toRateDbString(dto.copayPercent),
          effectiveFrom: new Date(dto.effectiveFrom),
          effectiveTo: new Date(dto.effectiveTo),
          ledger: { create: {} },
        },
        include: { ledger: true },
      });
      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        payerOrgId: payer.id,
        action: 'CREATE_BENEFICIARY_POLICY',
        entityType: 'NationalBeneficiaryPolicy',
        entityId: created.id,
        details: { policyNumber: created.policyNumber, annualLimit: Money.toDbString(created.annualLimit) },
      });
      return created;
    });
  }

  async createIntegrationClient(
    actor: ClearinghouseJwtPayload,
    dto: CreateIntegrationClientDto,
  ) {
    let providerOrgId: number | null = null;
    let payerOrgId: number | null = null;
    if (dto.actorType === ActorType.PROVIDER) {
      const org = await this.prisma.providerOrganization.findUnique({
        where: { code: (dto.orgCode ?? '').trim() },
      });
      if (!org) throw new NotFoundException('مقدم الخدمة غير موجود');
      providerOrgId = org.id;
    } else if (dto.actorType === ActorType.PAYER) {
      const org = await this.prisma.payerOrganization.findUnique({
        where: { code: (dto.orgCode ?? '').trim() },
      });
      if (!org) throw new NotFoundException('الجهة الضامنة غير موجودة');
      payerOrgId = org.id;
    }

    const rawSecret = `clh_sec_${randomBytes(24).toString('hex')}`;
    const hmacSigningSecret = randomBytes(32).toString('hex');

    const created = await this.prisma.$transaction(async (tx) => {
      const client = await tx.integrationClient.create({
        data: {
          clientId: dto.clientId.trim(),
          actorType: dto.actorType,
          providerOrgId,
          payerOrgId,
          clientSecretHash: sha256Hex(rawSecret),
          hmacSigningSecret,
          mtlsSubjectDn: dto.mtlsSubjectDn?.trim() || null,
          allowedScopes:
            dto.allowedScopes?.trim() ||
            'Eligibility.read PreAuth.write ClaimBatch.write',
        },
      });
      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        providerOrgId,
        payerOrgId,
        action: 'PROVISION_INTEGRATION_CLIENT',
        entityType: 'IntegrationClient',
        entityId: client.id,
        details: {
          clientId: client.clientId,
          mtlsBound: Boolean(client.mtlsSubjectDn),
        },
      });
      return client;
    });

    return {
      id: created.id,
      clientId: created.clientId,
      clientSecret: rawSecret,
      hmacSigningSecret,
      actorType: created.actorType,
      mtlsSubjectDn: created.mtlsSubjectDn,
      allowedScopes: created.allowedScopes,
    };
  }

  async getOperatorDashboard() {
    const [
      providersCount,
      payersCount,
      activeContractsCount,
      policiesCount,
      clientsCount,
      usersCount,
      preAuthsCount,
      batchesCount,
      outboxByStatus,
      auditIntegrity,
    ] = await Promise.all([
      this.prisma.providerOrganization.count({ where: { isActive: true } }),
      this.prisma.payerOrganization.count({ where: { isActive: true } }),
      this.prisma.networkContract.count({
        where: { status: ContractStatus.ACTIVE },
      }),
      this.prisma.nationalBeneficiaryPolicy.count({
        where: { status: PolicyStatus.ACTIVE },
      }),
      this.prisma.integrationClient.count({ where: { isActive: true } }),
      this.prisma.clearinghouseUser.count({ where: { isActive: true } }),
      this.prisma.preAuthCase.count(),
      this.prisma.claimBatchEnvelope.count(),
      this.prisma.outboxDelivery.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.audit.verifyChainIntegrity(),
    ]);

    return {
      counts: {
        providers: providersCount,
        payers: payersCount,
        activeContracts: activeContractsCount,
        activePolicies: policiesCount,
        integrationClients: clientsCount,
        users: usersCount,
        preAuthCases: preAuthsCount,
        claimBatches: batchesCount,
      },
      outboxByStatus: outboxByStatus.map((row) => ({
        status: row.status,
        count: row._count._all,
      })),
      auditIntegrity,
    };
  }

  async updateProvider(
    actor: ClearinghouseJwtPayload,
    id: number,
    dto: UpdateOrgSettingsDto,
  ) {
    const existing = await this.prisma.providerOrganization.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('مقدم الخدمة غير موجود');

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.providerOrganization.update({
        where: { id },
        data: {
          ...(dto.webhookUrl !== undefined
            ? { webhookUrl: dto.webhookUrl?.trim() || null }
            : {}),
          ...(dto.mtlsSubjectDn !== undefined
            ? { mtlsSubjectDn: dto.mtlsSubjectDn?.trim() || null }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        providerOrgId: updated.id,
        action: 'UPDATE_PROVIDER_ORG',
        entityType: 'ProviderOrganization',
        entityId: updated.id,
        details: {
          code: updated.code,
          webhookUrl: updated.webhookUrl,
          isActive: updated.isActive,
        },
      });
      return updated;
    });
  }

  async updatePayer(
    actor: ClearinghouseJwtPayload,
    id: number,
    dto: UpdateOrgSettingsDto,
  ) {
    const existing = await this.prisma.payerOrganization.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('الجهة الضامنة غير موجودة');

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.payerOrganization.update({
        where: { id },
        data: {
          ...(dto.webhookUrl !== undefined
            ? { webhookUrl: dto.webhookUrl?.trim() || null }
            : {}),
          ...(dto.mtlsSubjectDn !== undefined
            ? { mtlsSubjectDn: dto.mtlsSubjectDn?.trim() || null }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        payerOrgId: updated.id,
        action: 'UPDATE_PAYER_ORG',
        entityType: 'PayerOrganization',
        entityId: updated.id,
        details: {
          code: updated.code,
          webhookUrl: updated.webhookUrl,
          isActive: updated.isActive,
        },
      });
      return updated;
    });
  }

  async updateContractStatus(
    actor: ClearinghouseJwtPayload,
    id: number,
    dto: UpdateContractStatusDto,
  ) {
    const existing = await this.prisma.networkContract.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('العقد الشبكي غير موجود');

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.networkContract.update({
        where: { id },
        data: { status: dto.status },
      });
      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        providerOrgId: updated.providerOrgId,
        payerOrgId: updated.payerOrgId,
        action: 'UPDATE_CONTRACT_STATUS',
        entityType: 'NetworkContract',
        entityId: updated.id,
        details: { contractCode: updated.contractCode, status: updated.status },
      });
      return updated;
    });
  }

  async listIntegrationClients() {
    const clients = await this.prisma.integrationClient.findMany({
      include: {
        provider: { select: { id: true, code: true, nameAr: true } },
        payer: { select: { id: true, code: true, nameAr: true } },
      },
      orderBy: { id: 'desc' },
    });

    return clients.map((c) => ({
      id: c.id,
      clientId: c.clientId,
      actorType: c.actorType,
      providerOrgId: c.providerOrgId,
      payerOrgId: c.payerOrgId,
      provider: c.provider,
      payer: c.payer,
      mtlsSubjectDn: c.mtlsSubjectDn,
      allowedScopes: c.allowedScopes,
      isActive: c.isActive,
      rotatedAt: c.rotatedAt,
      createdAt: c.createdAt,
      hmacHint: `...${c.hmacSigningSecret.slice(-6)}`,
    }));
  }

  async rotateIntegrationClient(actor: ClearinghouseJwtPayload, id: number) {
    const existing = await this.prisma.integrationClient.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('عميل التكامل غير موجود');

    const rawSecret = `clh_sec_${randomBytes(24).toString('hex')}`;
    const hmacSigningSecret = randomBytes(32).toString('hex');

    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.integrationClient.update({
        where: { id },
        data: {
          clientSecretHash: sha256Hex(rawSecret),
          hmacSigningSecret,
          rotatedAt: new Date(),
        },
      });
      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        providerOrgId: next.providerOrgId,
        payerOrgId: next.payerOrgId,
        action: 'ROTATE_INTEGRATION_CLIENT',
        entityType: 'IntegrationClient',
        entityId: next.id,
        details: { clientId: next.clientId },
      });
      return next;
    });

    return {
      id: updated.id,
      clientId: updated.clientId,
      clientSecret: rawSecret,
      hmacSigningSecret,
      actorType: updated.actorType,
      mtlsSubjectDn: updated.mtlsSubjectDn,
      allowedScopes: updated.allowedScopes,
    };
  }

  async listPortalUsers() {
    return this.prisma.clearinghouseUser.findMany({
      select: {
        id: true,
        username: true,
        email: true,
        fullName: true,
        actorType: true,
        role: true,
        providerOrgId: true,
        payerOrgId: true,
        isActive: true,
        createdAt: true,
        provider: { select: { id: true, code: true, nameAr: true } },
        payer: { select: { id: true, code: true, nameAr: true } },
      },
      orderBy: { id: 'desc' },
    });
  }

  async createPortalUser(
    actor: ClearinghouseJwtPayload,
    dto: CreatePortalUserDto,
  ) {
    const allowedRolesByActor: Record<ActorType, UserRole[]> = {
      [ActorType.PROVIDER]: [UserRole.PROVIDER_ADMIN, UserRole.PROVIDER_BILLER],
      [ActorType.PAYER]: [UserRole.PAYER_REVIEWER, UserRole.PAYER_DIRECTOR],
      [ActorType.CLEARINGHOUSE_OPERATOR]: [UserRole.OPERATOR_ADMIN],
      [ActorType.REGULATOR]: [UserRole.REGULATOR_AUDITOR],
    };
    if (!allowedRolesByActor[dto.actorType].includes(dto.role)) {
      throw new BadRequestException(
        `الدور (${dto.role}) لا يتطابق مع نوع الطرف (${dto.actorType})`,
      );
    }

    let providerOrgId: number | null = null;
    let payerOrgId: number | null = null;
    if (dto.actorType === ActorType.PROVIDER) {
      const org = await this.prisma.providerOrganization.findUnique({
        where: { code: (dto.orgCode ?? '').trim() },
      });
      if (!org) throw new NotFoundException('مقدم الخدمة المحدد غير موجود');
      providerOrgId = org.id;
    } else if (dto.actorType === ActorType.PAYER) {
      const org = await this.prisma.payerOrganization.findUnique({
        where: { code: (dto.orgCode ?? '').trim() },
      });
      if (!org) throw new NotFoundException('الجهة الضامنة المحددة غير موجودة');
      payerOrgId = org.id;
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.clearinghouseUser.create({
        data: {
          username: dto.username.trim(),
          email: dto.email.trim().toLowerCase(),
          fullName: dto.fullName.trim(),
          passwordHash,
          actorType: dto.actorType,
          role: dto.role,
          providerOrgId,
          payerOrgId,
        },
        select: {
          id: true,
          username: true,
          email: true,
          fullName: true,
          actorType: true,
          role: true,
          providerOrgId: true,
          payerOrgId: true,
          isActive: true,
          createdAt: true,
          provider: { select: { id: true, code: true, nameAr: true } },
          payer: { select: { id: true, code: true, nameAr: true } },
        },
      });
      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        providerOrgId,
        payerOrgId,
        action: 'CREATE_PORTAL_USER',
        entityType: 'ClearinghouseUser',
        entityId: created.id,
        details: {
          username: created.username,
          actorType: created.actorType,
          role: created.role,
        },
      });
      return created;
    });
  }

  async testOrgWebhook(actor: ClearinghouseJwtPayload, dto: TestWebhookDto) {
    let targetUrl: string | null = null;
    let orgId = 0;
    if (dto.actorType === 'PROVIDER') {
      const org = await this.prisma.providerOrganization.findUnique({
        where: { code: dto.orgCode.trim() },
      });
      if (!org) throw new NotFoundException('مقدم الخدمة غير موجود');
      targetUrl = org.webhookUrl;
      orgId = org.id;
    } else {
      const org = await this.prisma.payerOrganization.findUnique({
        where: { code: dto.orgCode.trim() },
      });
      if (!org) throw new NotFoundException('الجهة الضامنة غير موجودة');
      targetUrl = org.webhookUrl;
      orgId = org.id;
    }

    if (!targetUrl) {
      return {
        reachable: false,
        targetUrl: null,
        httpStatus: null,
        latencyMs: 0,
        error: 'لم يُضبط رابط Webhook لهذه الجهة',
      };
    }

    const client = await this.prisma.integrationClient.findFirst({
      where: {
        actorType:
          dto.actorType === 'PROVIDER' ? ActorType.PROVIDER : ActorType.PAYER,
        ...(dto.actorType === 'PROVIDER'
          ? { providerOrgId: orgId }
          : { payerOrgId: orgId }),
        isActive: true,
      },
      orderBy: { id: 'desc' },
    });
    const signingSecret =
      client?.hmacSigningSecret ||
      process.env.CLEARINGHOUSE_FALLBACK_HMAC_SECRET ||
      'saraya_clearinghouse_fallback_hmac_2026';

    const deliveryId = randomUUID();
    const timestampIso = new Date().toISOString();
    const payload = JSON.stringify({
      eventType: 'PING_HEALTHCHECK',
      orgCode: dto.orgCode.trim(),
      timestamp: timestampIso,
    });
    const payloadSha = sha256Hex(payload);
    const signature = computeHmacSignature(
      signingSecret,
      timestampIso,
      deliveryId,
      payloadSha,
    );

    const started = Date.now();
    try {
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Saraya-Delivery-Id': deliveryId,
          'X-Saraya-Timestamp': timestampIso,
          'X-Saraya-Payload-Sha256': payloadSha,
          'X-Saraya-Signature': signature,
          'X-Saraya-Event-Type': 'PING_HEALTHCHECK',
        },
        body: payload,
        signal: AbortSignal.timeout(5000),
      });
      return {
        reachable: res.ok,
        targetUrl,
        httpStatus: res.status,
        latencyMs: Date.now() - started,
        error: res.ok ? null : `HTTP ${res.status} ${res.statusText}`,
      };
    } catch (err) {
      return {
        reachable: false,
        targetUrl,
        httpStatus: null,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      await this.prisma.$transaction(async (tx) => {
        await this.audit.appendInTransaction(tx, {
          actorType: actor.actorType,
          actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
          action: 'PING_ORG_WEBHOOK',
          entityType:
            dto.actorType === 'PROVIDER'
              ? 'ProviderOrganization'
              : 'PayerOrganization',
          entityId: orgId,
          details: { orgCode: dto.orgCode.trim(), targetUrl },
        });
      });
    }
  }

  // =====================================================
  // LISA REGULATOR SUPERVISORY READ-ONLY SERVICES
  // =====================================================

  async getRegulatorOverview() {
    const [
      providers,
      payers,
      activeContractsCount,
      preAuths,
      originalBatches,
      outboxCounts,
      auditIntegrity,
      appeals,
      settlements,
      reservations,
      communications,
      platformInvoices,
    ] = await Promise.all([
      this.prisma.providerOrganization.findMany({ orderBy: { id: 'asc' } }),
      this.prisma.payerOrganization.findMany({ orderBy: { id: 'asc' } }),
      this.prisma.networkContract.count({
        where: { status: ContractStatus.ACTIVE },
      }),
      this.prisma.preAuthCase.findMany({
        select: {
          id: true,
          payerOrgId: true,
          providerOrgId: true,
          status: true,
          requestedAmount: true,
          approvedAmount: true,
          createdAt: true,
          decidedAt: true,
        },
      }),
      this.prisma.claimBatchEnvelope.findMany({
        select: {
          id: true,
          payerOrgId: true,
          providerOrgId: true,
          status: true,
          claimCount: true,
          totalClaimedAmount: true,
          totalApprovedAmount: true,
          totalRejectedAmount: true,
          clearingFeeAmount: true,
        },
      }),
      this.prisma.outboxDelivery.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.audit.verifyChainIntegrity(),
      this.prisma.claimAppeal.findMany({
        select: {
          status: true,
          disputedAmount: true,
          approvedDeltaAmount: true,
          batchId: true,
          originalDisbursementNumber: true,
          supplement: { select: { amount: true } },
        },
      }),
      this.prisma.settlementDisbursement.findMany({
        select: {
          grossApprovedAmount: true,
          netPayableAmount: true,
        },
      }),
      this.prisma.coverageReservation.findMany({
        select: {
          status: true,
          amount: true,
        },
      }),
      this.prisma.clinicalCommunication.findMany({
        select: { status: true },
      }),
      this.prisma.platformBillingInvoice.findMany({
        select: {
          status: true,
          totalDue: true,
          paidAmount: true,
          balanceAmount: true,
        },
      }),
    ]);

    // Pre-settlement decisions already changed the batch. Add only subsequent deltas.
    const deltas = new Map<number, string>();
    let supplementsPaid = Money.decimal(0);
    let supplementsApproved = Money.decimal(0);
    for (const appeal of appeals) {
      if (!appeal.originalDisbursementNumber || !appeal.approvedDeltaAmount) continue;
      supplementsApproved = Money.addDecimal(supplementsApproved, appeal.approvedDeltaAmount);
      supplementsPaid = Money.addDecimal(supplementsPaid, appeal.supplement?.amount ?? 0);
      deltas.set(appeal.batchId, Money.toDbString(Money.addDecimal(
        deltas.get(appeal.batchId) ?? '0', appeal.approvedDeltaAmount,
      )));
    }
    const batches = originalBatches.map(batch => ({
      ...batch,
      totalApprovedAmount: Money.addDecimal(batch.totalApprovedAmount, deltas.get(batch.id) ?? '0'),
      totalRejectedAmount: Money.subtractDecimal(batch.totalRejectedAmount, deltas.get(batch.id) ?? '0'),
    }));

    let totalRequestedDec = Money.decimal(0);
    let totalPreAuthApprovedDec = Money.decimal(0);
    let totalTurnaroundMs = 0;
    let decidedCount = 0;

    for (const pa of preAuths) {
      totalRequestedDec = Money.addDecimal(totalRequestedDec, pa.requestedAmount);
      if (pa.approvedAmount) {
        totalPreAuthApprovedDec = Money.addDecimal(
          totalPreAuthApprovedDec,
          pa.approvedAmount,
        );
      }
      if (pa.decidedAt) {
        decidedCount++;
        totalTurnaroundMs += pa.decidedAt.getTime() - pa.createdAt.getTime();
      }
    }

    let totalClaimedDec = Money.decimal(0);
    let totalBatchApprovedDec = Money.decimal(0);
    let totalBatchRejectedDec = Money.decimal(0);
    let totalClearingFeesDec = Money.decimal(0);

    for (const b of batches) {
      totalClaimedDec = Money.addDecimal(totalClaimedDec, b.totalClaimedAmount);
      totalBatchApprovedDec = Money.addDecimal(
        totalBatchApprovedDec,
        b.totalApprovedAmount,
      );
      totalBatchRejectedDec = Money.addDecimal(
        totalBatchRejectedDec,
        b.totalRejectedAmount,
      );
      totalClearingFeesDec = Money.addDecimal(
        totalClearingFeesDec,
        b.clearingFeeAmount,
      );
    }

    const payerPerformance = payers.map((payer) => {
      const pPreAuths = preAuths.filter((pa) => pa.payerOrgId === payer.id);
      const pBatches = batches.filter((b) => b.payerOrgId === payer.id);
      const approvedCount = pPreAuths.filter(
        (pa) =>
          pa.status === PreAuthStatus.APPROVED ||
          pa.status === PreAuthStatus.PARTIALLY_APPROVED,
      ).length;
      const pClaimed = Money.sumDecimal(
        ...pBatches.map((b) => b.totalClaimedAmount),
      );
      const pApproved = Money.sumDecimal(
        ...pBatches.map((b) => b.totalApprovedAmount),
      );
      return {
        id: payer.id,
        code: payer.code,
        nameAr: payer.nameAr,
        payerType: payer.payerType,
        preAuthTotal: pPreAuths.length,
        preAuthApprovedCount: approvedCount,
        batchCount: pBatches.length,
        totalClaimedAmount: Money.toDbString(pClaimed),
        totalApprovedAmount: Money.toDbString(pApproved),
      };
    });

    const providerBreakdown = providers.map((prov) => {
      const hPreAuths = preAuths.filter((pa) => pa.providerOrgId === prov.id);
      const hBatches = batches.filter((b) => b.providerOrgId === prov.id);
      return {
        id: prov.id,
        code: prov.code,
        nameAr: prov.nameAr,
        hisVendor: prov.hisVendor,
        preAuthTotal: hPreAuths.length,
        batchCount: hBatches.length,
        totalClaimedAmount: Money.toDbString(
          Money.sumDecimal(...hBatches.map((b) => b.totalClaimedAmount)),
        ),
        totalApprovedAmount: Money.toDbString(
          Money.sumDecimal(...hBatches.map((b) => b.totalApprovedAmount)),
        ),
      };
    });

    let totalSettledGrossDec = supplementsPaid;
    let totalSettledNetDec = supplementsPaid;
    for (const st of settlements) {
      totalSettledGrossDec = Money.addDecimal(
        totalSettledGrossDec,
        st.grossApprovedAmount,
      );
      totalSettledNetDec = Money.addDecimal(
        totalSettledNetDec,
        st.netPayableAmount,
      );
    }

    let appealsPending = 0;
    let appealsApproved = 0;
    let appealsPartiallyApproved = 0;
    let appealsRejected = 0;
    let totalDisputedDec = Money.decimal(0);
    let totalAppealApprovedDeltaDec = Money.decimal(0);
    for (const ap of appeals) {
      totalDisputedDec = Money.addDecimal(totalDisputedDec, ap.disputedAmount);
      if (ap.approvedDeltaAmount) {
        totalAppealApprovedDeltaDec = Money.addDecimal(
          totalAppealApprovedDeltaDec,
          ap.approvedDeltaAmount,
        );
      }
      if (
        ap.status === AppealStatus.SUBMITTED ||
        ap.status === AppealStatus.UNDER_REVIEW
      ) {
        appealsPending++;
      } else if (ap.status === AppealStatus.APPROVED) {
        appealsApproved++;
      } else if (ap.status === AppealStatus.PARTIALLY_APPROVED) {
        appealsPartiallyApproved++;
      } else if (ap.status === AppealStatus.REJECTED) {
        appealsRejected++;
      }
    }

    let activeResCount = 0;
    let expiredResCount = 0;
    let consumedResCount = 0;
    let activeResAmountDec = Money.decimal(0);
    for (const res of reservations) {
      if (res.status === ReservationStatus.ACTIVE) {
        activeResCount++;
        activeResAmountDec = Money.addDecimal(activeResAmountDec, res.amount);
      } else if (res.status === ReservationStatus.EXPIRED) {
        expiredResCount++;
      } else if (res.status === ReservationStatus.CONSUMED) {
        consumedResCount++;
      }
    }

    return {
      generatedAt: new Date().toISOString(),
      currency: 'LYD',
      networkCounts: {
        providers: providers.length,
        payers: payers.length,
        activeContracts: activeContractsCount,
        preAuthCases: preAuths.length,
        claimBatches: batches.length,
      },
      financialTotals: {
        preAuthRequestedAmount: Money.toDbString(totalRequestedDec),
        preAuthApprovedAmount: Money.toDbString(totalPreAuthApprovedDec),
        claimsTotalSubmittedAmount: Money.toDbString(totalClaimedDec),
        claimsTotalApprovedAmount: Money.toDbString(totalBatchApprovedDec),
        claimsTotalRejectedAmount: Money.toDbString(totalBatchRejectedDec),
        clearingFeesAccruedAmount: Money.toDbString(totalClearingFeesDec),
        supplementalApprovedAmount: Money.toDbString(supplementsApproved),
        supplementalSettledAmount: Money.toDbString(supplementsPaid),
        claimsTotalSettledAmount: Money.toDbString(totalSettledGrossDec),
        claimsTotalNetDisbursedAmount: Money.toDbString(totalSettledNetDec),
      },
      slaMetrics: {
        decidedPreAuthCount: decidedCount,
        avgPreAuthTurnaroundMinutes:
          decidedCount > 0
            ? Number((totalTurnaroundMs / decidedCount / 60000).toFixed(2))
            : 0,
      },
      appealsMetrics: {
        total: appeals.length,
        pending: appealsPending,
        approved: appealsApproved,
        partiallyApproved: appealsPartiallyApproved,
        rejected: appealsRejected,
        totalDisputedAmount: Money.toDbString(totalDisputedDec),
        totalApprovedDeltaAmount: Money.toDbString(totalAppealApprovedDeltaDec),
      },
      reservationMetrics: {
        activeCount: activeResCount,
        activeAmount: Money.toDbString(activeResAmountDec),
        expiredCount: expiredResCount,
        consumedCount: consumedResCount,
      },
      communicationsMetrics: {
        total: communications.length,
        open: communications.filter(
          (c) => c.status === CommunicationStatus.OPEN,
        ).length,
        responded: communications.filter(
          (c) => c.status === CommunicationStatus.RESPONDED,
        ).length,
        closed: communications.filter(
          (c) => c.status === CommunicationStatus.CLOSED,
        ).length,
      },
      platformBillingMetrics: (() => {
        const nonVoid = platformInvoices.filter(
          (i) => i.status !== PlatformInvoiceStatus.VOID,
        );
        return {
          invoiceCount: nonVoid.length,
          totalBilledAmount: Money.toDbString(
            Money.sumDecimal(...nonVoid.map((i) => i.totalDue)),
          ),
          totalCollectedAmount: Money.toDbString(
            Money.sumDecimal(...nonVoid.map((i) => i.paidAmount)),
          ),
          totalOutstandingAmount: Money.toDbString(
            Money.sumDecimal(...nonVoid.map((i) => i.balanceAmount)),
          ),
        };
      })(),
      outboxHealth: outboxCounts.map((row) => ({
        status: row.status,
        count: row._count._all,
      })),
      auditIntegrity,
      payerPerformance,
      providerBreakdown,
    };
  }

  async getRegulatorAuditLog(limit = 50) {
    const [integrity, entries] = await Promise.all([
      this.audit.verifyChainIntegrity(),
      this.prisma.chainedAuditLog.findMany({
        orderBy: { id: 'desc' },
        take: Math.min(Math.max(limit, 1), 200),
      }),
    ]);

    return {
      integrity,
      entries,
    };
  }

  // =====================================================
  // INTERACTIVE CLINICAL COMMUNICATIONS (FHIR R4)
  // =====================================================

  async createPayerCommunicationRequest(
    actor: ClearinghouseJwtPayload,
    dto: CreateCommunicationRequestDto,
  ) {
    const payerOrgId = this.assertPayerOrg(actor);

    return this.prisma.$transaction(async (tx) => {
      let providerOrgId: number;
      let providerCode: string;
      let providerName: string;
      let providerWebhook: string | null;
      let payerCode: string;
      let payerName: string;
      let targetRef: string;
      let preAuthCaseId: number | null = null;
      let claimEnvelopeId: number | null = null;
      let appealId: number | null = null;

      if (dto.targetType === CommunicationTargetType.PRE_AUTH) {
        if (!dto.preAuthCaseId) {
          throw new BadRequestException(
            'معرف الموافقة المسبقة (preAuthCaseId) مطلوب لهذا النوع',
          );
        }
        const pa = await tx.preAuthCase.findUnique({
          where: { id: dto.preAuthCaseId },
          include: { provider: true, payer: true },
        });
        if (!pa) throw new NotFoundException('الموافقة المسبقة غير موجودة');
        if (pa.payerOrgId !== payerOrgId) {
          throw new ForbiddenException(
            'عزل الضامنين: لا تملك صلاحية طلب استيضاح لجهة ضامنة أخرى',
          );
        }
        preAuthCaseId = pa.id;
        providerOrgId = pa.providerOrgId;
        providerCode = pa.provider.code;
        providerName = pa.provider.nameAr;
        providerWebhook = pa.provider.webhookUrl;
        payerCode = pa.payer.code;
        payerName = pa.payer.nameAr;
        targetRef = `Claim/${pa.caseNumber}`;
      } else if (dto.targetType === CommunicationTargetType.CLAIM) {
        if (!dto.claimEnvelopeId) {
          throw new BadRequestException(
            'معرف المطالبة (claimEnvelopeId) مطلوب لهذا النوع',
          );
        }
        const claim = await tx.claimEnvelope.findUnique({
          where: { id: dto.claimEnvelopeId },
          include: { provider: true, payer: true },
        });
        if (!claim) throw new NotFoundException('المطالبة غير موجودة');
        if (claim.payerOrgId !== payerOrgId) {
          throw new ForbiddenException(
            'عزل الضامنين: لا تملك صلاحية طلب استيضاح لمطالبة تخص ضامنًا آخر',
          );
        }
        claimEnvelopeId = claim.id;
        providerOrgId = claim.providerOrgId;
        providerCode = claim.provider.code;
        providerName = claim.provider.nameAr;
        providerWebhook = claim.provider.webhookUrl;
        payerCode = claim.payer.code;
        payerName = claim.payer.nameAr;
        targetRef = `Claim/${claim.claimNumber}`;
      } else {
        if (!dto.appealId) {
          throw new BadRequestException(
            'معرف الطعن (appealId) مطلوب لهذا النوع',
          );
        }
        const appeal = await tx.claimAppeal.findUnique({
          where: { id: dto.appealId },
          include: { claimEnvelope: true, provider: true, payer: true },
        });
        if (!appeal) throw new NotFoundException('الطعن التأميني غير موجود');
        if (appeal.payerOrgId !== payerOrgId) {
          throw new ForbiddenException(
            'عزل الضامنين: لا تملك صلاحية طلب استيضاح لطعن يخص ضامنًا آخر',
          );
        }
        appealId = appeal.id;
        claimEnvelopeId = appeal.claimEnvelopeId;
        providerOrgId = appeal.providerOrgId;
        providerCode = appeal.provider.code;
        providerName = appeal.provider.nameAr;
        providerWebhook = appeal.provider.webhookUrl;
        payerCode = appeal.payer.code;
        payerName = appeal.payer.nameAr;
        targetRef = `Claim/${appeal.claimEnvelope.claimNumber}`;
      }

      const communicationNumber = `COM-LY-${Date.now()}-${randomBytes(3)
        .toString('hex')
        .toUpperCase()}`;
      const dueAt = dto.dueAt ? new Date(dto.dueAt) : null;
      const fhirRequestResource = this.fhir.buildCommunicationRequestResource({
        id: communicationNumber,
        communicationNumber,
        targetType: dto.targetType,
        targetRef,
        payerCode,
        payerName,
        providerCode,
        providerName,
        category: dto.category.trim(),
        questionText: dto.questionText.trim(),
        dueAtIso: dueAt ? dueAt.toISOString() : null,
      });

      const created = await tx.clinicalCommunication.create({
        data: {
          communicationNumber,
          targetType: dto.targetType,
          preAuthCaseId,
          claimEnvelopeId,
          appealId,
          providerOrgId,
          payerOrgId,
          category: dto.category.trim(),
          questionText: dto.questionText.trim(),
          status: CommunicationStatus.OPEN,
          requestedByUserId: typeof actor.sub === 'number' ? actor.sub : null,
          dueAt,
          fhirRequestResource: fhirRequestResource as Prisma.InputJsonValue,
        },
        include: {
          provider: { select: { id: true, code: true, nameAr: true } },
          payer: { select: { id: true, code: true, nameAr: true } },
          preAuthCase: { select: { id: true, caseNumber: true } },
          claimEnvelope: {
            select: { id: true, claimNumber: true, externalClaimId: true },
          },
          appeal: { select: { id: true, appealNumber: true } },
        },
      });

      await this.outbox.enqueueInTransaction(tx, {
        targetActorType: ActorType.PROVIDER,
        targetOrgId: providerOrgId,
        eventType: 'COMMUNICATION_REQUESTED',
        entityType: 'ClinicalCommunication',
        entityId: created.id,
        targetUrl: providerWebhook,
        payload: {
          communicationId: created.id,
          communicationNumber: created.communicationNumber,
          targetType: created.targetType,
          payerCode,
          category: created.category,
          questionText: created.questionText,
          dueAt: dueAt ? dueAt.toISOString() : null,
          ...(created.preAuthCase?.caseNumber
            ? { caseNumber: created.preAuthCase.caseNumber }
            : {}),
          ...(created.claimEnvelope?.claimNumber
            ? { claimNumber: created.claimEnvelope.claimNumber }
            : {}),
          ...(created.claimEnvelope?.externalClaimId
            ? { externalClaimId: created.claimEnvelope.externalClaimId }
            : {}),
          ...(created.appeal?.appealNumber
            ? { appealNumber: created.appeal.appealNumber }
            : {}),
          fhirCommunicationRequest: fhirRequestResource,
        },
      });

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId,
        payerOrgId,
        action: 'CREATE_COMMUNICATION_REQUEST',
        entityType: 'ClinicalCommunication',
        entityId: created.id,
        details: {
          communicationNumber: created.communicationNumber,
          targetType: created.targetType,
          category: created.category,
        },
      });

      return created;
    });
  }

  listPayerCommunications(
    actor: ClearinghouseJwtPayload,
    status?: CommunicationStatus,
  ) {
    const payerOrgId = this.assertPayerOrg(actor);
    return this.prisma.clinicalCommunication.findMany({
      where: {
        payerOrgId,
        ...(status ? { status } : {}),
      },
      include: {
        provider: {
          select: { id: true, code: true, nameAr: true, hisVendor: true },
        },
        preAuthCase: { select: { id: true, caseNumber: true } },
        claimEnvelope: {
          select: { id: true, claimNumber: true, externalClaimId: true },
        },
        appeal: { select: { id: true, appealNumber: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
  }

  listProviderCommunications(
    actor: ClearinghouseJwtPayload,
    status?: CommunicationStatus,
  ) {
    const providerOrgId = this.assertProviderOrg(actor);
    return this.prisma.clinicalCommunication.findMany({
      where: {
        providerOrgId,
        ...(status ? { status } : {}),
      },
      include: {
        payer: { select: { id: true, code: true, nameAr: true } },
        preAuthCase: { select: { id: true, caseNumber: true } },
        claimEnvelope: {
          select: { id: true, claimNumber: true, externalClaimId: true },
        },
        appeal: { select: { id: true, appealNumber: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
  }

  async getPayerCommunicationFile(actor: ClearinghouseJwtPayload, communicationId: number, id: string) {
    const payerOrgId = this.assertPayerOrg(actor);
    return this.prisma.$transaction(async (tx) => {
      const file = await tx.communicationFile.findFirst({
        where: { id, communicationId, communication: { payerOrgId } },
        select: { sealedContent: true },
      });
      if (!file) throw new NotFoundException('المرفق غير متاح');
      const bytes = openCommunicationFile(id, Buffer.from(file.sealedContent));
      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        payerOrgId,
        action: 'DOWNLOAD_COMMUNICATION_ATTACHMENT',
        entityType: 'ClinicalCommunication',
        entityId: communicationId,
        details: { fileId: id },
      });
      return bytes;
    });
  }

  async respondToCommunication(
    actor: ClearinghouseJwtPayload,
    id: number,
    dto: RespondCommunicationDto,
  ) {
    const providerOrgId = this.assertProviderOrg(actor);

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "ClinicalCommunication" WHERE id = ${id} AND "providerOrgId" = ${providerOrgId} FOR UPDATE`;
      const comm = await tx.clinicalCommunication.findUnique({
        where: { id },
        include: {
          provider: true,
          payer: true,
          preAuthCase: { select: { caseNumber: true } },
          claimEnvelope: { select: { claimNumber: true } },
        },
      });
      if (!comm) {
        throw new NotFoundException('طلب الاستيضاح غير موجود');
      }
      if (comm.providerOrgId !== providerOrgId) {
        throw new ForbiddenException(
          'عزل المنشآت: لا تملك صلاحية الرد على استيضاح يخص منشأة أخرى',
        );
      }
      if (comm.status === CommunicationStatus.CLOSED) {
        throw new ConflictException(
          'تم إغلاق هذا الاستيضاح مسبقًا ولا يقبل ردودًا إضافية',
        );
      }

      const files: Prisma.CommunicationFileCreateWithoutCommunicationInput[] = [];
      const validatedAttachments = (dto.attachments ?? []).map((att) => {
        if (Boolean(att.contentBase64) === Boolean(att.referenceUrl)) {
          throw new BadRequestException('حدد محتوى المرفق أو رابط HTTPS واحدًا');
        }
        let fileId: string | undefined;
        if (att.referenceUrl) {
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(att.referenceUrl.trim());
          } catch {
            throw new BadRequestException(
              `رابط المرفق غير صالح (${att.filename})`,
            );
          }
          if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) {
            throw new BadRequestException(
              `يجب أن يستخدم رابط المرفق HTTPS (${att.filename})`,
            );
          }
        }
        if (att.contentBase64) {
          const decoded = Buffer.from(att.contentBase64, 'base64');
          if (decoded.length === 0 || decoded.length > 2_097_152) {
            throw new BadRequestException(
              `حجم المرفق يتجاوز الحد المسموح 2MB (${att.filename})`,
            );
          }
          if (decoded.toString('base64') !== att.contentBase64 || decoded.length !== att.sizeBytes) {
            throw new BadRequestException(
              `حجم المرفق الفعلي لا يطابق sizeBytes (${att.filename})`,
            );
          }
          const actualSha = createHash('sha256')
            .update(decoded)
            .digest('hex')
            .toLowerCase();
          if (actualSha !== att.sha256.toLowerCase()) {
            throw new BadRequestException(
              `بصمة SHA-256 للمرفق غير متطابقة (${att.filename})`,
            );
          }
          fileId = randomUUID();
          files.push({ id: fileId, sealedContent: new Uint8Array(sealCommunicationFile(fileId, decoded)) });
        }
        return {
          ...(fileId ? { fileId, referenceUrl: `/api/v1/payer/communications/${comm.id}/attachments/${fileId}` } : {}),
          filename: att.filename.trim(),
          contentType: att.contentType,
          sha256: att.sha256.toLowerCase(),
          sizeBytes: att.sizeBytes,
          ...(att.referenceUrl
            ? { referenceUrl: att.referenceUrl.trim() }
            : {}),
          inlineVerified: Boolean(att.contentBase64),
        };
      });

      const respondedAt = new Date();
      const aboutRef = comm.claimEnvelope
        ? `Claim/${comm.claimEnvelope.claimNumber}`
        : `Claim/${comm.preAuthCase?.caseNumber ?? comm.communicationNumber}`;

      const fhirResponseResource = this.fhir.buildCommunicationResource({
        id: `${comm.communicationNumber}-RESP`,
        communicationNumber: comm.communicationNumber,
        basedOnRequestRef: `CommunicationRequest/${comm.communicationNumber}`,
        aboutRef,
        providerCode: comm.provider.code,
        providerName: comm.provider.nameAr,
        payerCode: comm.payer.code,
        payerName: comm.payer.nameAr,
        responseText: dto.responseText.trim(),
        respondedIso: respondedAt.toISOString(),
        attachments: validatedAttachments,
      });

      const updated = await tx.clinicalCommunication.update({
        where: { id: comm.id },
        data: {
          responseText: dto.responseText.trim(),
          files: { create: files },
          attachments: validatedAttachments as Prisma.InputJsonValue,
          status: CommunicationStatus.RESPONDED,
          respondedByUserId: typeof actor.sub === 'number' ? actor.sub : null,
          respondedAt,
          fhirResponseResource: fhirResponseResource as Prisma.InputJsonValue,
        },
        include: {
          payer: { select: { id: true, code: true, nameAr: true } },
          preAuthCase: { select: { id: true, caseNumber: true } },
          claimEnvelope: {
            select: { id: true, claimNumber: true, externalClaimId: true },
          },
          appeal: { select: { id: true, appealNumber: true } },
        },
      });

      await this.outbox.enqueueInTransaction(tx, {
        targetActorType: ActorType.PAYER,
        targetOrgId: comm.payerOrgId,
        eventType: 'COMMUNICATION_RESPONDED',
        entityType: 'ClinicalCommunication',
        entityId: comm.id,
        targetUrl: comm.payer.webhookUrl,
        payload: {
          communicationId: comm.id,
          communicationNumber: comm.communicationNumber,
          providerCode: comm.provider.code,
          responseText: updated.responseText,
          attachments: validatedAttachments,
          respondedAt: respondedAt.toISOString(),
          fhirCommunication: fhirResponseResource,
        },
      });

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId,
        payerOrgId: comm.payerOrgId,
        action: 'RESPOND_COMMUNICATION',
        entityType: 'ClinicalCommunication',
        entityId: comm.id,
        details: {
          communicationNumber: comm.communicationNumber,
          attachmentCount: validatedAttachments.length,
        },
      });

      return updated;
    });
  }

  async closePayerCommunication(actor: ClearinghouseJwtPayload, id: number) {
    const payerOrgId = this.assertPayerOrg(actor);

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "ClinicalCommunication" WHERE id = ${id} AND "payerOrgId" = ${payerOrgId} FOR UPDATE`;
      const comm = await tx.clinicalCommunication.findUnique({ where: { id } });
      if (!comm) {
        throw new NotFoundException('طلب الاستيضاح غير موجود');
      }
      if (comm.payerOrgId !== payerOrgId) {
        throw new ForbiddenException(
          'عزل الضامنين: لا تملك صلاحية إغلاق استيضاح يخص ضامنًا آخر',
        );
      }
      if (comm.status === CommunicationStatus.CLOSED) {
        throw new ConflictException('تم إغلاق هذا الاستيضاح مسبقًا');
      }

      const updated = await tx.clinicalCommunication.update({
        where: { id: comm.id },
        data: { status: CommunicationStatus.CLOSED },
      });

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId: comm.providerOrgId,
        payerOrgId,
        action: 'CLOSE_COMMUNICATION',
        entityType: 'ClinicalCommunication',
        entityId: comm.id,
        details: { communicationNumber: comm.communicationNumber },
      });

      return updated;
    });
  }

  // =====================================================
  // OPERATOR BILLING & FEE COLLECTION (MONEY PRECISION)
  // =====================================================

  async listPlatformBillingInvoices(status?: PlatformInvoiceStatus) {
    const [items, totals] = await this.prisma.$transaction([
      this.prisma.platformBillingInvoice.findMany({
        where: status ? { status } : undefined,
        include: {
          payer: { select: { id: true, code: true, nameAr: true, payerType: true } },
          provider: {
            select: { id: true, code: true, nameAr: true, hisVendor: true },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 100,
      }),
      this.prisma.platformBillingInvoice.aggregate({
        where: { AND: [{ status: { not: PlatformInvoiceStatus.VOID } }, status ? { status } : {}] },
        _count: true,
        _sum: { totalDue: true, paidAmount: true, balanceAmount: true },
      }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return {
      summary: {
        invoiceCount: totals._count,
        totalBilled: Money.toDbString(totals._sum.totalDue ?? 0),
        totalCollected: Money.toDbString(totals._sum.paidAmount ?? 0),
        totalOutstanding: Money.toDbString(totals._sum.balanceAmount ?? 0),
      },
      items,
    };
  }

  async generatePlatformBillingInvoice(
    actor: ClearinghouseJwtPayload,
    dto: GeneratePlatformInvoiceDto,
  ) {
    const periodStart = new Date(dto.periodStart);
    const periodEnd = new Date(dto.periodEnd);
    if (
      Number.isNaN(periodStart.getTime()) ||
      Number.isNaN(periodEnd.getTime()) ||
      periodEnd <= periodStart
    ) {
      throw new BadRequestException(
        'نطاق الفترة غير صالح: يجب أن يكون تاريخ النهاية بعد البداية',
      );
    }

    if (dto.billToActorType === 'PAYER' && (!dto.payerOrgId || dto.providerOrgId)) {
      throw new BadRequestException(
        'عند فوترة ضامن يلزم تحديد payerOrgId فقط',
      );
    }
    if (dto.billToActorType === 'PROVIDER' && (!dto.providerOrgId || dto.payerOrgId)) {
      throw new BadRequestException(
        'عند فوترة مقدم خدمة يلزم تحديد providerOrgId فقط',
      );
    }

    const billToActorType =
      dto.billToActorType === 'PAYER' ? ActorType.PAYER : ActorType.PROVIDER;

    return this.prisma.$transaction(async (tx) => {
      const orgKey = 'clh-invoice:' + billToActorType + ':' + (dto.payerOrgId ?? dto.providerOrgId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${orgKey}, 0))`;
      let targetLabel = '';
      if (billToActorType === ActorType.PAYER) {
        const payer = await tx.payerOrganization.findUnique({
          where: { id: dto.payerOrgId },
        });
        if (!payer) throw new NotFoundException('الجهة الضامنة غير موجودة');
        targetLabel = payer.code;
      } else {
        const provider = await tx.providerOrganization.findUnique({
          where: { id: dto.providerOrgId },
        });
        if (!provider) throw new NotFoundException('مقدم الخدمة غير موجود');
        targetLabel = provider.code;
      }

      const duplicate = await tx.platformBillingInvoice.findFirst({
        where: {
          billToActorType,
          payerOrgId: dto.payerOrgId ?? null,
          providerOrgId: dto.providerOrgId ?? null,
          status: { not: PlatformInvoiceStatus.VOID },
          periodStart: { lte: periodEnd },
          periodEnd: { gte: periodStart },
        },
      });
      if (duplicate) {
        throw new ConflictException(
          `توجد فاتورة مشغّل مصدرة مسبقًا لنفس الجهة ضمن فترة متداخلة (${duplicate.invoiceNumber})`,
        );
      }

      const batches = await tx.claimBatchEnvelope.findMany({
        where: {
          ...(billToActorType === ActorType.PAYER
            ? { payerOrgId: dto.payerOrgId }
            : { providerOrgId: dto.providerOrgId }),
          createdAt: { gte: periodStart, lte: periodEnd },
          status: { not: BatchStatus.REJECTED },
        },
        select: {
          id: true,
          batchNumber: true,
          claimCount: true,
          clearingFeeAmount: true,
          createdAt: true,
        },
        orderBy: { id: 'asc' },
      });

      const subscriptionFeeDec = Money.roundDecimal(dto.subscriptionFee ?? 0);
      const clearingFeeDec = Money.roundDecimal(
        Money.sumDecimal(...batches.map((b) => b.clearingFeeAmount)),
      );
      const totalDueDec = Money.addDecimal(subscriptionFeeDec, clearingFeeDec);

      if (!Money.isPositive(totalDueDec)) {
        throw new BadRequestException(
          'لا توجد رسوم اشتراك أو مقاصة موجبة لإصدار الفاتورة لهذه الفترة',
        );
      }

      const totalClaims = batches.reduce((acc, b) => acc + b.claimCount, 0);
      const yyyymm = periodStart.toISOString().slice(0, 7).replace('-', '');
      const invoiceNumber = `NCHIC-INV-${yyyymm}-${randomBytes(3)
        .toString('hex')
        .toUpperCase()}`;

      const lineBreakdown = {
        targetCode: targetLabel,
        subscriptionFee: Money.toDbString(subscriptionFeeDec),
        clearingFeeTotal: Money.toDbString(clearingFeeDec),
        batchCount: batches.length,
        claimCount: totalClaims,
        batches: batches.map((b) => ({
          batchId: b.id,
          batchNumber: b.batchNumber,
          claimCount: b.claimCount,
          clearingFeeAmount: Money.toDbString(b.clearingFeeAmount),
        })),
      };

      const created = await tx.platformBillingInvoice.create({
        data: {
          invoiceNumber,
          billToActorType,
          payerOrgId: dto.payerOrgId ?? null,
          providerOrgId: dto.providerOrgId ?? null,
          periodStart,
          periodEnd,
          subscriptionFee: subscriptionFeeDec,
          clearingFeeTotal: clearingFeeDec,
          batchCount: batches.length,
          claimCount: totalClaims,
          totalDue: totalDueDec,
          paidAmount: Money.decimal(0),
          balanceAmount: totalDueDec,
          currency: 'LYD',
          status: PlatformInvoiceStatus.ISSUED,
          notes: dto.notes?.trim() || null,
          lineBreakdown: lineBreakdown as Prisma.InputJsonValue,
          issuedByUserId: typeof actor.sub === 'number' ? actor.sub : null,
        },
        include: {
          payer: { select: { id: true, code: true, nameAr: true } },
          provider: { select: { id: true, code: true, nameAr: true } },
        },
      });

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        payerOrgId: dto.payerOrgId ?? null,
        providerOrgId: dto.providerOrgId ?? null,
        action: 'ISSUE_PLATFORM_BILLING_INVOICE',
        entityType: 'PlatformBillingInvoice',
        entityId: created.id,
        details: {
          invoiceNumber: created.invoiceNumber,
          totalDue: Money.toDbString(totalDueDec),
          subscriptionFee: Money.toDbString(subscriptionFeeDec),
          clearingFeeTotal: Money.toDbString(clearingFeeDec),
          batchCount: batches.length,
        },
      });

      return created;
    });
  }

  async recordPlatformBillingPayment(
    actor: ClearinghouseJwtPayload,
    invoiceId: number,
    dto: RecordPlatformInvoicePaymentDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "PlatformBillingInvoice" WHERE id = ${invoiceId} FOR UPDATE`;
      const invoice = await tx.platformBillingInvoice.findUnique({
        where: { id: invoiceId },
      });
      if (!invoice) {
        throw new NotFoundException('فاتورة المشغّل غير موجودة');
      }
      const reference = dto.paymentReference.trim();
      if (reference.length < 3) throw new BadRequestException('مرجع الدفع غير صالح');
      const payDec = Money.roundDecimal(dto.amount);
      const previous = await tx.platformInvoicePayment.findUnique({
        where: { invoiceId_paymentReference: { invoiceId, paymentReference: reference } },
      });
      if (previous) {
        if (!Money.eq(previous.amount, payDec) || previous.paymentChannel !== dto.paymentChannel) {
          throw new ConflictException('استُخدم مرجع الدفع بمبلغ أو قناة مختلفة');
        }
        return tx.platformBillingInvoice.findUniqueOrThrow({
          where: { id: invoiceId },
          include: {
            payer: { select: { id: true, code: true, nameAr: true } },
            provider: { select: { id: true, code: true, nameAr: true } },
          },
        });
      }
      if (invoice.status === PlatformInvoiceStatus.VOID) {
        throw new ConflictException('لا يمكن التحصيل على فاتورة ملغاة');
      }
      if (
        invoice.status === PlatformInvoiceStatus.PAID ||
        Money.isZero(invoice.balanceAmount)
      ) {
        throw new ConflictException('الفاتورة مسددة بالكامل مسبقًا');
      }

      if (!Money.isPositive(payDec)) {
        throw new BadRequestException('مبلغ التحصيل يجب أن يكون أكبر من الصفر');
      }
      if (Money.gt(payDec, invoice.balanceAmount)) {
        throw new BadRequestException(
          `مبلغ التحصيل (${Money.toDbString(payDec)}) يتجاوز الرصيد المتبقي (${Money.toDbString(invoice.balanceAmount)})`,
        );
      }

      const newPaidDec = Money.addDecimal(invoice.paidAmount, payDec);
      const newBalanceDec = Money.subtractDecimal(invoice.totalDue, newPaidDec);
      const fullyPaid = Money.isZero(newBalanceDec);
      const nextStatus = fullyPaid
        ? PlatformInvoiceStatus.PAID
        : PlatformInvoiceStatus.PARTIALLY_PAID;
      const paidAt = new Date();

      await tx.platformInvoicePayment.create({
        data: { invoiceId, paymentReference: reference, paymentChannel: dto.paymentChannel, amount: payDec, paidAt },
      });
      const updated = await tx.platformBillingInvoice.update({
        where: { id: invoice.id },
        data: {
          paidAmount: newPaidDec,
          balanceAmount: newBalanceDec,
          status: nextStatus,
          paymentChannel: dto.paymentChannel,
          paymentReference: dto.paymentReference.trim(),
          paidAt,
          ...(dto.notes?.trim() ? { notes: dto.notes.trim() } : {}),
        },
        include: {
          payer: { select: { id: true, code: true, nameAr: true } },
          provider: { select: { id: true, code: true, nameAr: true } },
        },
      });

      await this.audit.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        payerOrgId: invoice.payerOrgId,
        providerOrgId: invoice.providerOrgId,
        action: 'RECORD_PLATFORM_BILLING_PAYMENT',
        entityType: 'PlatformBillingInvoice',
        entityId: updated.id,
        details: {
          invoiceNumber: updated.invoiceNumber,
          paymentAmount: Money.toDbString(payDec),
          newPaidAmount: Money.toDbString(newPaidDec),
          newBalanceAmount: Money.toDbString(newBalanceDec),
          status: nextStatus,
          paymentChannel: dto.paymentChannel,
          paymentReference: dto.paymentReference.trim(),
        },
      });

      return updated;
    });
  }
}
