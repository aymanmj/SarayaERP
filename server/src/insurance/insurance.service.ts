import { randomUUID } from 'node:crypto';
import {
  allocateRefundDebit,
  allocationCandidates,
  type AllocationInput,
} from '../rcm/refund-debit-allocation';
import {
  Injectable,
  BadRequestException,
  NotFoundException,
  Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import {
  InvoiceStatus,
  CopayType,
  CoverageRuleType,
  ClaimStatus,
  Prisma,
} from '@prisma/client';
import { pendingSupplement } from '../rcm/pending-supplement';
import { NATIONAL_MAX_ATTEMPTS } from '../rcm/national-delivery';
import { Money } from '../common/utils/money.util';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { dispensedPrescriptionClaim } from '../pharmacy/prescription-prepayment';
import { PharmacyService } from '../pharmacy/pharmacy.service';
import {
  listPayerPreAuthInbox,
  lockNationalCoverageScope,
  readNationalPatientCoverage,
  reviewPayerPreAuth,
  type PayerPreAuthDecisionInput,
} from './national-payer-gateway';
import {
  settlementAllocationBalance,
  settlementNet,
} from './insurance-settlement-balance';
import {
  listInsuranceSettlements,
  postInsuranceSettlement,
  type InsuranceSettlementInput,
} from './insurance-settlement';
import {
  applyInsuranceSettlementCredit,
  type ApplySettlementCreditInput,
} from './insurance-settlement-application';
import {
  listSettlementRefunds,
  requestSettlementRefund,
  reviewSettlementRefund,
  type SettlementRefundInput,
  type SettlementRefundReview,
} from './insurance-settlement-refund';
import {
  listClaimWriteOffs,
  requestClaimWriteOff,
  reviewClaimWriteOff,
  type ClaimWriteOffInput,
  type ClaimWriteOffReview,
} from './insurance-claim-writeoff';
import {
  recordClaimWithdrawal,
  type ClaimWithdrawalInput,
} from './claim-withdrawal';
import {
  listClaimReceiptRefunds,
  requestClaimReceiptRefund,
  reviewClaimReceiptRefund,
  type RefundRequest,
  type RefundReview,
} from '../rcm/claim-receipt-refund';
import {
  listPreAuthAttachments,
  readPreAuthAttachment,
  retirePreAuthAttachment,
  uploadPreAuthAttachment,
  type PreAuthAttachmentRetireInput,
  type PreAuthAttachmentUploadInput,
  type UploadedAttachmentFile,
} from './preauth-attachments';

@Injectable()
export class InsuranceService {
  private readonly logger = new Logger(InsuranceService.name);

  constructor(
    private prisma: PrismaService,
    private pharmacy: PharmacyService,
    @Optional() private config?: ConfigService,
  ) {}

  private normalizeCopayFraction(value: unknown, fieldName: string): string {
    const raw = Money.decimal(value ?? 0);
    if (raw.lt(0) || raw.gt(100)) {
      throw new BadRequestException(
        `${fieldName} يجب أن تكون بين 0 و 100% (أو 0 إلى 1 كمعامل عشري)`,
      );
    }
    const fraction = raw.gt(1) ? raw.div(100) : raw;
    return Money.toRateDbString(fraction);
  }

  // 1. القائمة الكاملة لشركات التأمين
  async findAllProviders(hospitalId: number) {
    return this.prisma.insuranceProvider.findMany({
      where: {
        hospitalId,
      },
      include: {
        _count: {
          select: { policies: true, plans: true },
        },
      },
      orderBy: { name: 'asc' },
    });
  }

  // 1.5 جلب تفاصيل شركة معينة
  async getProviderDetails(hospitalId: number, id: number) {
    const provider = await this.prisma.insuranceProvider.findFirst({
      where: { hospitalId, id },
      include: {
        plans: {
          include: { _count: { select: { rules: true } } },
        },
        policies: {
          include: { plan: true },
          orderBy: { isActive: 'desc' },
        },
      },
    });

    if (!provider) throw new NotFoundException('الشركة غير موجودة');
    return provider;
  }

  // 2. إنشاء شركة تأمين جديدة
  async createProvider(
    hospitalId: number,
    data: {
      name: string;
      code: string;
      phone?: string;
      email?: string;
      address?: string;
    },
  ) {
    if (!data?.name?.trim()) {
      throw new BadRequestException('اسم شركة التأمين مطلوب');
    }
    if (!data?.code?.trim()) {
      throw new BadRequestException('كود شركة التأمين مطلوب');
    }
    return this.prisma.insuranceProvider.create({
      data: {
        hospitalId,
        name: data.name.trim(),
        code: data.code.trim(),
        phone: data.phone,
        email: data.email,
        address: data.address,
        isActive: true,
      },
    });
  }

  // 3. إنشاء بوليصة تأمين
  async createPolicy(
    hospitalId: number,
    providerId: number,
    data: {
      name: string;
      policyNumber: string;
      planId?: number | string;
      priceListId?: number | string;
      startDate?: string;
      endDate?: string;
      patientCopayRate?: number | string;
      maxCoverageAmount?: number | string | null;
      releaseCoverageOnPartialDispense?: boolean;
    },
  ) {
    const provider = await this.prisma.insuranceProvider.findFirst({
      where: { id: providerId, hospitalId },
    });
    if (!provider) {
      throw new NotFoundException('شركة التأمين غير موجودة');
    }

    let planId: number | undefined;
    if (data.planId) {
      planId = Number(data.planId);
      const plan = await this.prisma.insurancePlan.findFirst({
        where: { id: planId, providerId },
      });
      if (!plan) {
        throw new BadRequestException(
          'خطة التأمين غير تابعة لشركة التأمين المحددة',
        );
      }
    }

    let priceListId: number | undefined;
    if (data.priceListId) {
      priceListId = Number(data.priceListId);
      const priceList = await this.prisma.priceList.findFirst({
        where: { id: priceListId, hospitalId },
      });
      if (!priceList) {
        throw new BadRequestException('قائمة الأسعار غير موجودة');
      }
    }

    const startDate = data.startDate ? new Date(data.startDate) : undefined;
    const endDate = data.endDate ? new Date(data.endDate) : undefined;
    if (startDate && endDate && endDate < startDate) {
      throw new BadRequestException(
        'تاريخ انتهاء البوليصة يجب أن يكون بعد تاريخ البداية',
      );
    }

    const patientCopayRate = this.normalizeCopayFraction(
      data.patientCopayRate,
      'نسبة تحمل المريض',
    );

    let maxCoverageAmount: string | undefined;
    if (data.maxCoverageAmount != null && data.maxCoverageAmount !== '') {
      try {
        maxCoverageAmount = Money.toDbString(data.maxCoverageAmount);
      } catch {
        throw new BadRequestException('سقف التغطية غير صالح');
      }
      if (!Money.isPositive(maxCoverageAmount)) {
        throw new BadRequestException(
          'سقف التغطية الأقصى يجب أن يكون أكبر من صفر',
        );
      }
    }
    const { releaseCoverageOnPartialDispense } = data;
    if (
      releaseCoverageOnPartialDispense !== undefined &&
      typeof releaseCoverageOnPartialDispense !== 'boolean'
    )
      throw new BadRequestException(
        'خيار تحرير التغطية يجب أن يكون قيمة منطقية',
      );
    if (releaseCoverageOnPartialDispense && !maxCoverageAmount)
      throw new BadRequestException(
        'حدد سقف تغطية لتفعيل تحرير فرق الصرف الجزئي',
      );

    return this.prisma.insurancePolicy.create({
      data: {
        insuranceProviderId: providerId,
        name: data.name,
        policyNumber: data.policyNumber,
        startDate,
        endDate,
        planId,
        priceListId,
        patientCopayRate,
        maxCoverageAmount,
        releaseCoverageOnPartialDispense,
      },
    });
  }

  // 4. إنشاء خطة تأمين
  async createPlan(
    hospitalId: number,
    providerId: number,
    data: {
      name: string;
      defaultCopayRate?: number | string;
      maxCopayAmount?: number | string | null;
    },
  ) {
    const provider = await this.prisma.insuranceProvider.findFirst({
      where: { id: providerId, hospitalId },
    });
    if (!provider) {
      throw new NotFoundException('شركة التأمين غير موجودة');
    }

    const defaultCopayRate = this.normalizeCopayFraction(
      data.defaultCopayRate,
      'نسبة التحمل الافتراضية',
    );

    let maxCopayAmount: string | undefined;
    if (data.maxCopayAmount != null && data.maxCopayAmount !== '') {
      if (Money.lte(data.maxCopayAmount, 0)) {
        throw new BadRequestException(
          'الحد الأقصى للتحمل يجب أن يكون أكبر من صفر',
        );
      }
      maxCopayAmount = Money.toDbString(data.maxCopayAmount);
    }

    return this.prisma.insurancePlan.create({
      data: {
        providerId,
        name: data.name,
        defaultCopayRate,
        maxCopayAmount,
      },
    });
  }

  // 5. تفاصيل الخطة
  async getPlanDetails(hospitalId: number, planId: number) {
    const plan = await this.prisma.insurancePlan.findFirst({
      where: {
        id: planId,
        provider: { hospitalId },
      },
      include: {
        rules: {
          include: {
            serviceCategory: true,
            serviceItem: true,
          },
        },
      },
    });
    if (!plan) {
      throw new NotFoundException('خطة التأمين غير موجودة');
    }
    return plan;
  }

  // 6. إضافة قاعدة تغطية
  async addCoverageRule(
    hospitalId: number,
    planId: number,
    data: {
      serviceCategoryId?: number | string | null;
      serviceItemId?: number | string | null;
      ruleType?: CoverageRuleType;
      copayType?: CopayType;
      copayValue?: number | string | null;
      requiresApproval?: boolean;
    },
  ) {
    const plan = await this.prisma.insurancePlan.findFirst({
      where: {
        id: planId,
        provider: { hospitalId },
      },
    });
    if (!plan) {
      throw new NotFoundException('خطة التأمين غير موجودة');
    }

    let serviceCategoryId: number | undefined;
    if (data.serviceCategoryId) {
      serviceCategoryId = Number(data.serviceCategoryId);
      const category = await this.prisma.serviceCategory.findFirst({
        where: { id: serviceCategoryId, hospitalId },
      });
      if (!category) {
        throw new BadRequestException('فئة الخدمة غير موجودة');
      }
    }

    let serviceItemId: number | undefined;
    if (data.serviceItemId) {
      serviceItemId = Number(data.serviceItemId);
      const item = await this.prisma.serviceItem.findFirst({
        where: { id: serviceItemId, hospitalId },
      });
      if (!item) {
        throw new BadRequestException('الخدمة الطبية غير موجودة');
      }
    }

    const copayType: CopayType = data.copayType || CopayType.PERCENTAGE;
    const rawCopay = Money.decimal(data.copayValue ?? 0);
    if (rawCopay.lt(0)) {
      throw new BadRequestException('قيمة التحمل لا يمكن أن تكون سالبة');
    }
    let persistedCopayValue: string;
    if (copayType === CopayType.PERCENTAGE) {
      if (rawCopay.gt(100)) {
        throw new BadRequestException('نسبة التحمل لا يمكن أن تتجاوز 100%');
      }
      const normalizedRate = rawCopay.gt(1) ? rawCopay.div(100) : rawCopay;
      persistedCopayValue = Money.toRateDbString(normalizedRate);
    } else {
      persistedCopayValue = Money.toDbString(rawCopay);
    }

    return this.prisma.coverageRule.create({
      data: {
        planId,
        serviceCategoryId,
        serviceItemId,
        ruleType: data.ruleType || CoverageRuleType.INCLUSION,
        copayType,
        copayValue: persistedCopayValue,
        requiresApproval: Boolean(data.requiresApproval),
      },
    });
  }

  // 7. طلب موافقة مسبقة
  async createPreAuth(
    hospitalId: number,
    data: {
      patientId: number | string;
      policyId: number | string;
      serviceItemId?: number | string | null;
      diagnosisCodeId?: number | string | null;
      requestedAmount?: number | string | null;
      notes?: string;
    },
  ) {
    const patientId = Number(data.patientId);
    const policyId = Number(data.policyId);

    const [patient, policy] = await Promise.all([
      this.prisma.patient.findFirst({
        where: { id: patientId, hospitalId, isDeleted: false },
        select: {
          id: true,
          hospitalId: true,
          insurancePolicyId: true,
          globalPatientId: true,
          insuranceMemberId: true,
        },
      }),
      this.prisma.insurancePolicy.findFirst({
        where: {
          id: policyId,
          provider: { hospitalId },
        },
        select: {
          id: true,
          policyNumber: true,
          isActive: true,
          startDate: true,
          endDate: true,
          maxCoverageAmount: true,
          provider: { select: { id: true, hospitalId: true, isActive: true } },
        },
      }),
    ]);

    if (!patient) {
      throw new NotFoundException('المريض غير موجود');
    }
    if (!policy) {
      throw new NotFoundException('بوليصة التأمين غير موجودة');
    }
    if (patient.insurancePolicyId !== policyId) {
      throw new BadRequestException(
        'البوليصة المختارة ليست بوليصة التأمين السارية المسجلة لهذا المريض',
      );
    }
    if (!policy.isActive || !policy.provider.isActive) {
      throw new BadRequestException(
        'بوليصة التأمين أو الشركة الضامنة غير فعالة',
      );
    }
    const now = new Date();
    if (policy.startDate && policy.startDate.getTime() > now.getTime()) {
      throw new BadRequestException('لم يبدأ سريان بوليصة التأمين بعد');
    }
    if (policy.endDate && policy.endDate.getTime() < now.getTime()) {
      throw new BadRequestException('انتهت صلاحية بوليصة التأمين');
    }

    let serviceItemId: number | undefined;
    if (data.serviceItemId) {
      serviceItemId = Number(data.serviceItemId);
      const item = await this.prisma.serviceItem.findFirst({
        where: { id: serviceItemId, hospitalId },
      });
      if (!item) {
        throw new BadRequestException('الخدمة الطبية غير موجودة');
      }
    }

    let requestedAmount: string | undefined;
    if (data.requestedAmount != null && data.requestedAmount !== '') {
      if (Money.lte(data.requestedAmount, 0)) {
        throw new BadRequestException('المبلغ المطلوب يجب أن يكون أكبر من صفر');
      }
      requestedAmount = Money.toDbString(data.requestedAmount);
    }

    return this.prisma.$transaction(async (tx) => {
      await lockNationalCoverageScope(tx, {
        hospitalId,
        patientId,
        globalPatientId: patient.globalPatientId,
        policyId,
        policyNumber: policy.policyNumber,
        insuranceMemberId: patient.insuranceMemberId,
      });

      if (requestedAmount && policy.maxCoverageAmount != null) {
        const nationalCoverage = await readNationalPatientCoverage(
          tx,
          hospitalId,
          patientId,
        );
        if (
          nationalCoverage &&
          nationalCoverage.policyId === policyId &&
          nationalCoverage.networkRemainingAmount != null &&
          Money.gt(requestedAmount, nationalCoverage.networkRemainingAmount)
        ) {
          throw new BadRequestException(
            'المبلغ المطلوب يتجاوز الرصيد المتبقي من سقف التغطية عبر الشبكة الوطنية (MPI)',
          );
        }
      }

      return tx.preAuthorization.create({
        data: {
          hospitalId,
          patientId,
          policyId,
          serviceItemId,
          diagnosisCodeId: data.diagnosisCodeId
            ? Number(data.diagnosisCodeId)
            : undefined,
          requestedAmount,
          notes: data.notes,
          status: 'PENDING',
        },
      });
    });
  }

  // 8. جلب الموافقات وأرصدة الشبكة الوطنية (MPI)
  getPatientCoverageBalance(hospitalId: number, patientId: number) {
    return readNationalPatientCoverage(this.prisma, hospitalId, patientId);
  }

  listPayerPreAuthInbox(
    hospitalId: number,
    filters?: { providerId?: number; status?: string },
  ) {
    return listPayerPreAuthInbox(this.prisma, hospitalId, filters);
  }

  reviewPayerPreAuth(
    hospitalId: number,
    preAuthId: number,
    userId: number,
    input: PayerPreAuthDecisionInput,
  ) {
    return reviewPayerPreAuth(
      this.prisma,
      { hospitalId, userId, preAuthId },
      input,
    );
  }

  getPreAuthServices(hospitalId: number) {
    return this.prisma.serviceItem.findMany({
      where: { hospitalId, isActive: true, isBillable: true, isDeleted: false },
      select: { id: true, name: true, code: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  async getPreAuths(hospitalId: number, patientId?: number) {
    const where: Prisma.PreAuthorizationWhereInput = { hospitalId };
    if (patientId) where.patientId = patientId;

    return this.prisma.preAuthorization.findMany({
      where,
      include: {
        nationalLines: { orderBy: { sequence: 'asc' } },
        patient: true,
        policy: { include: { provider: true } },
        serviceItem: true,
        prescription: {
          select: {
            id: true,
            encounterId: true,
            status: true,
            prepaidInvoiceId: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  // 8.5 تحديث موافقة مسبقة
  async updatePreAuth(
    hospitalId: number,
    id: number,
    userId: number,
    data: {
      status?: string;
      authCode?: string;
      approvedAmount?: number | string | null;
      expiresAt?: string | Date | null;
      notes?: string;
      decisionReason?: string;
    },
  ) {
    const existing = await this.prisma.preAuthorization.findFirst({
      where: { id, hospitalId },
      include: { serviceItem: { select: { type: true } } },
    });
    if (!existing) {
      throw new NotFoundException('طلب الموافقة المسبقة غير موجود');
    }
    if (existing.isPrescriptionRequest) {
      return this.pharmacy.reviewPrescriptionAuthorization(
        hospitalId,
        id,
        userId,
        data as Parameters<
          PharmacyService['reviewPrescriptionAuthorization']
        >[3],
      );
    }

    if (data.status !== 'APPROVED' && data.status !== 'REJECTED') {
      throw new BadRequestException(
        'يرجى استخدام مسار قرار الجهة الضامنة المعتمد (APPROVED أو REJECTED)',
      );
    }

    if (
      data.approvedAmount != null &&
      data.approvedAmount !== '' &&
      Money.lt(data.approvedAmount, 0)
    ) {
      throw new BadRequestException('المبلغ المعتمد لا يمكن أن يكون سالباً');
    }

    return reviewPayerPreAuth(
      this.prisma,
      { hospitalId, userId, preAuthId: id },
      {
        requestId: randomUUID(),
        decision: data.status,
        decisionReason: data.decisionReason ?? '',
        authCode: data.authCode,
        approvedAmount: data.approvedAmount ?? undefined,
        expiresAt: data.expiresAt
          ? new Date(data.expiresAt).toISOString()
          : undefined,
      },
    );
  }

  listPreAuthAttachments(hospitalId: number, preAuthId: number) {
    return listPreAuthAttachments(this.prisma, hospitalId, preAuthId);
  }

  uploadPreAuthAttachment(
    hospitalId: number,
    preAuthId: number,
    userId: number,
    file: UploadedAttachmentFile | undefined,
    input: PreAuthAttachmentUploadInput,
  ) {
    return uploadPreAuthAttachment(
      this.prisma,
      {
        hospitalId,
        userId,
        preAuthId,
        configRoot: this.config?.get<string>('INSURANCE_ATTACHMENT_ROOT'),
      },
      file,
      input,
    );
  }

  downloadPreAuthAttachment(
    hospitalId: number,
    preAuthId: number,
    userId: number,
    attachmentId: number,
  ) {
    return readPreAuthAttachment(this.prisma, {
      hospitalId,
      userId,
      preAuthId,
      attachmentId,
      configRoot: this.config?.get<string>('INSURANCE_ATTACHMENT_ROOT'),
    });
  }

  retirePreAuthAttachment(
    hospitalId: number,
    preAuthId: number,
    userId: number,
    attachmentId: number,
    input: PreAuthAttachmentRetireInput,
  ) {
    return retirePreAuthAttachment(
      this.prisma,
      { hospitalId, userId, preAuthId },
      attachmentId,
      input,
    );
  }

  // 9. تقرير المطالبات
  recordClaimWithdrawal(
    hospitalId: number,
    invoiceId: number,
    userId: number,
    input: ClaimWithdrawalInput,
  ) {
    return this.prisma.$transaction(
      (tx) => recordClaimWithdrawal(tx, hospitalId, invoiceId, userId, input),
      { maxWait: 10000, timeout: 20000 },
    );
  }

  refundCandidates(hospitalId: number, userId: number, lineId: number) {
    return allocationCandidates(this.prisma, hospitalId, userId, lineId);
  }

  allocateDebit(
    hospitalId: number,
    userId: number,
    lineId: number,
    input: AllocationInput,
  ) {
    return allocateRefundDebit(this.prisma, hospitalId, userId, lineId, input);
  }

  listClaimReceiptRefunds(hospitalId: number, invoiceId: number) {
    return listClaimReceiptRefunds(this.prisma, hospitalId, invoiceId);
  }

  requestClaimReceiptRefund(
    hospitalId: number,
    invoiceId: number,
    userId: number,
    input: RefundRequest,
  ) {
    return this.prisma.$transaction(
      (tx) =>
        requestClaimReceiptRefund(tx, { hospitalId, invoiceId, userId }, input),
      { maxWait: 10000, timeout: 20000 },
    );
  }

  reviewClaimReceiptRefund(
    hospitalId: number,
    invoiceId: number,
    userId: number,
    refundId: number,
    input: RefundReview,
  ) {
    return this.prisma.$transaction(
      (tx) =>
        reviewClaimReceiptRefund(
          tx,
          { hospitalId, invoiceId, userId },
          refundId,
          input,
        ),
      { maxWait: 10000, timeout: 20000 },
    );
  }

  async getClaims(
    hospitalId: number,
    filters: {
      requestingUserId?: number;
      providerId?: number;
      status?: string;
      fromDate?: Date;
      toDate?: Date;
    },
  ) {
    const statusCondition: Prisma.InvoiceWhereInput | undefined =
      filters.status === 'PENDING'
        ? { OR: [{ claimStatus: 'PENDING' }, { claimStatus: null }] }
        : filters.status
          ? { claimStatus: filters.status as ClaimStatus }
          : undefined;

    const where: Prisma.InvoiceWhereInput = {
      hospitalId,
      insuranceShare: { gt: 0 },
      status: { not: InvoiceStatus.CANCELLED },
      AND: [
        filters.status === 'WITHDRAWN'
          ? { claimWithdrawal: { isNot: null } }
          : dispensedPrescriptionClaim,
        ...(statusCondition ? [statusCondition] : []),
      ],
    };

    if (filters.providerId) {
      where.insuranceProviderId = filters.providerId;
    }

    if (filters.fromDate || filters.toDate) {
      where.createdAt = {
        ...(filters.fromDate ? { gte: filters.fromDate } : {}),
        ...(filters.toDate ? { lte: filters.toDate } : {}),
      };
    }

    const invoices = await this.prisma.invoice.findMany({
      where,
      include: {
        insuranceProvider: true,
        patient: true,
        prepaidPrescription: { select: { id: true } },
        claims: {
          select: {
            id: true,
            claimNumber: true,
            status: true,
            batchId: true,
            claimedAmount: true,
            paidAmount: true,
            appealNotes: true,
            batch: {
              select: {
                hospitalId: true,
                status: true,
                nationalSettlement: {
                  select: { disbursementNumber: true, status: true },
                },
                eraTransaction: {
                  select: {
                    status: true,
                    matchedBankStatementLines: { select: { status: true } },
                  },
                },
              },
            },
            nationalAppeals: {
              where: {
                status: 'SENDING',
                requestedById: filters.requestingUserId ?? -1,
                OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date() } }],
              },
              select: {
                requestId: true,
                disputedAmount: true,
                attempts: true,
                originalDisbursementNumber: true,
                nextAttemptAt: true,
                justification: true,
                supportingDocRefs: true,
              },
              take: 1,
            },
            _count: {
              select: {
                receipts: true,
                nationalAppeals: { where: pendingSupplement },
              },
            },
            scrubResults: {
              where: { severity: 'ERROR' },
              select: { ruleCode: true, message: true, field: true },
            },
          },
        },
        claimWithdrawal: {
          select: { payerReference: true, reason: true, createdAt: true },
        },
        adjustments: {
          where: {
            OR: [{ insuranceOnly: true }, { partialDispense: true }],
            status: 'POSTED',
          },
          select: { insuranceDelta: true, delta: true },
        },
        insuranceSettlementAllocations: {
          orderBy: { id: 'desc' },
          select: {
            ...settlementAllocationBalance,
            settlement: { select: { id: true, bankReference: true } },
          },
        },
        insuranceClaimWriteOffs: {
          where: { status: { in: ['PENDING', 'POSTED'] } },
          select: { id: true, status: true, amount: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    const eligibleIds = invoices.flatMap((invoice) =>
      invoice.claims
        .filter(
          (claim) =>
            claim.batchId &&
            ['REJECTED', 'ACCEPTED', 'APPEAL_ACCEPTED'].includes(
              claim.status,
            ) &&
            !claim._count.receipts &&
            Money.eq(claim.paidAmount ?? 0, 0),
        )
        .map((claim) => claim.id),
    );
    const lines = eligibleIds.length
      ? await this.prisma.eRALineItem.findMany({
          where: {
            claimId: { in: eligibleIds },
            status: { in: ['DENIED', 'UNDERPAID'] },
            receiptId: null,
            era: {
              hospitalId,
              status: 'PROCESSING',
              postingRequestKey: null,
              rawPayload: { path: ['source'], equals: 'NCHIC' },
              claimBatch: {
                hospitalId,
                status: 'CLOSED',
                gatewayFeeEntry: null,
                nationalSettlement: null,
              },
            },
          },
          select: {
            claimId: true,
            adjustmentAmount: true,
            era: { select: { claimBatch: { select: { id: true } } } },
          },
        })
      : [];
    const available = new Map(lines.map((line) => [line.claimId, line]));
    return invoices.map(
      ({
        insuranceSettlementAllocations,
        insuranceClaimWriteOffs,
        adjustments,
        ...invoice
      }) => {
        const share = Money.sumDecimal(
          invoice.insuranceShare,
          ...adjustments.map((item) => item.insuranceDelta),
        );
        const writtenOffPosted = Money.sumDecimal(
          ...insuranceClaimWriteOffs
            .filter((item) => item.status === 'POSTED')
            .map((item) => item.amount),
        );
        const pendingWriteOffCount = insuranceClaimWriteOffs.filter(
          (item) => item.status === 'PENDING',
        ).length;
        const individual =
          invoice.claims.length === 1 && invoice.claims[0]._count.receipts > 0
            ? invoice.claims[0]
            : null;
        return {
          ...invoice,
          claims: invoice.claims.map(({ nationalAppeals, batch, ...claim }) => {
            const line = available.get(claim.id);
            const retry = nationalAppeals[0];
            const original =
              batch?.hospitalId === hospitalId &&
              batch.status === 'CLOSED' &&
              batch.nationalSettlement?.status === 'LINKED' &&
              batch.eraTransaction?.status === 'RECONCILED' &&
              batch.eraTransaction.matchedBankStatementLines[0]?.status ===
                'MATCHED' &&
              !insuranceClaimWriteOffs.length &&
              !claim._count.nationalAppeals &&
              ['PARTIALLY_PAID', 'REJECTED'].includes(claim.status)
                ? batch.nationalSettlement.disbursementNumber
                : null;
            const extra = Money.subtractDecimal(
              claim.claimedAmount,
              claim.paidAmount ?? 0,
            );
            return {
              ...claim,
              nationalSupplementPending: !!claim._count.nationalAppeals,
              nationalAppealOriginalDisbursement:
                retry?.originalDisbursementNumber ?? original,
              nationalAppealAvailableAmount:
                original && extra.gt(0)
                  ? Money.toDbString(extra)
                  : line?.era.claimBatch?.id === claim.batchId &&
                      line?.adjustmentAmount?.gt(0)
                    ? Money.toDbString(line.adjustmentAmount)
                    : null,
              nationalAppealRetry: retry
                ? {
                    ...retry,
                    retryRequired: retry.attempts >= NATIONAL_MAX_ATTEMPTS,
                    disputedAmount: Money.toDbString(retry.disputedAmount),
                  }
                : null,
            };
          }),
          claimStatus: invoice.claimStatus ?? 'PENDING',
          settlementEffectiveShare: Money.toDbString(share),
          settlementEffectivePatientShare: Money.toDbString(
            Money.sumDecimal(
              invoice.patientShare,
              ...adjustments.map((item) => item.delta),
            ),
          ),
          settlementWrittenOff: Money.toDbString(writtenOffPosted),
          pendingWriteOffCount,
          settlementOutstanding:
            insuranceSettlementAllocations.length || writtenOffPosted.gt(0)
              ? Money.toDbString(
                  share
                    .minus(settlementNet(insuranceSettlementAllocations))
                    .minus(writtenOffPosted),
                )
              : individual
                ? Money.toDbString(
                    share.minus(Money.decimal(individual.paidAmount)),
                  )
                : null,
          insuranceSettlementAllocations: insuranceSettlementAllocations.map(
            ({ settlement, amount }) => ({ settlement, amount }),
          ),
        };
      },
    );
  }

  // ✅ 11. تحديث حالة المطالبة (الذكي والذري)
  listInsuranceSettlements(
    hospitalId: number,
    filters: { providerId?: number; onlyUnallocated?: boolean },
  ) {
    return listInsuranceSettlements(this.prisma, hospitalId, filters);
  }

  postInsuranceSettlement(
    hospitalId: number,
    userId: number,
    input: InsuranceSettlementInput,
  ) {
    return this.prisma.$transaction(
      (tx) => postInsuranceSettlement(tx, hospitalId, userId, input),
      { maxWait: 10000, timeout: 30000 },
    );
  }

  applyInsuranceSettlementCredit(
    hospitalId: number,
    settlementId: number,
    userId: number,
    input: ApplySettlementCreditInput,
  ) {
    return this.prisma.$transaction(
      (tx) =>
        applyInsuranceSettlementCredit(
          tx,
          { hospitalId, settlementId, userId },
          input,
        ),
      { maxWait: 10000, timeout: 30000 },
    );
  }

  listSettlementRefunds(hospitalId: number, settlementId: number) {
    return listSettlementRefunds(this.prisma, hospitalId, settlementId);
  }

  requestSettlementRefund(
    hospitalId: number,
    settlementId: number,
    userId: number,
    input: SettlementRefundInput,
  ) {
    return this.prisma.$transaction(
      (tx) =>
        requestSettlementRefund(
          tx,
          { hospitalId, settlementId, userId },
          input,
        ),
      { maxWait: 10000, timeout: 30000 },
    );
  }

  reviewSettlementRefund(
    hospitalId: number,
    settlementId: number,
    userId: number,
    refundId: number,
    input: SettlementRefundReview,
  ) {
    return this.prisma.$transaction(
      (tx) =>
        reviewSettlementRefund(
          tx,
          { hospitalId, settlementId, userId },
          refundId,
          input,
        ),
      { maxWait: 10000, timeout: 30000 },
    );
  }

  listClaimWriteOffs(hospitalId: number, invoiceId: number) {
    return listClaimWriteOffs(this.prisma, hospitalId, invoiceId);
  }

  requestClaimWriteOff(
    hospitalId: number,
    invoiceId: number,
    userId: number,
    input: ClaimWriteOffInput,
  ) {
    return this.prisma.$transaction(
      (tx) =>
        requestClaimWriteOff(tx, { hospitalId, invoiceId, userId }, input),
      { maxWait: 10000, timeout: 30000 },
    );
  }

  reviewClaimWriteOff(
    hospitalId: number,
    invoiceId: number,
    userId: number,
    writeOffId: number,
    input: ClaimWriteOffReview,
  ) {
    return this.prisma.$transaction(
      (tx) =>
        reviewClaimWriteOff(
          tx,
          { hospitalId, invoiceId, userId },
          writeOffId,
          input,
        ),
      { maxWait: 10000, timeout: 30000 },
    );
  }

  async updateClaimsStatus(
    hospitalId: number,
    invoiceIds: number[],
    status: string,
    rejectionReason?: string,
    userId?: number,
  ) {
    const uniqueInvoiceIds = Array.from(
      new Set(
        (invoiceIds ?? [])
          .map((id) => Number(id))
          .filter((id) => Number.isInteger(id) && id > 0),
      ),
    ).sort((a, b) => a - b);

    if (uniqueInvoiceIds.length === 0) return { count: 0 };

    if (status === 'PAID')
      throw new BadRequestException(
        'يلزم تسجيل تحويل بنكي من مسار التسوية الجماعية',
      );
    const allowedStatuses = ['PENDING', 'SUBMITTED', 'REJECTED'];
    if (!allowedStatuses.includes(status)) {
      throw new BadRequestException(`حالة المطالبة غير صالحة: ${status}`);
    }
    if (status === 'REJECTED' && !rejectionReason?.trim()) {
      throw new BadRequestException('سبب الرفض مطلوب عند رفض المطالبات');
    }

    return this.prisma.$transaction(async (tx) => {
      // قفل استشاري لمنع تسوية نفس المطالبات مرتين بالتوازي
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27007, ${hospitalId}::int)`;

      // قفل صفوف الفواتير المستهدفة داخل المعاملة
      await tx.$queryRaw`
        SELECT id FROM "Invoice"
        WHERE "hospitalId" = ${hospitalId}
          AND id IN (${uniqueInvoiceIds[0]})
        FOR UPDATE
      `;
      for (const invId of uniqueInvoiceIds.slice(1)) {
        await tx.$queryRaw`
          SELECT id FROM "Invoice"
          WHERE "hospitalId" = ${hospitalId}
            AND id = ${invId}
          FOR UPDATE
        `;
      }

      const invoices = await tx.invoice.findMany({
        where: {
          hospitalId,
          id: { in: uniqueInvoiceIds },
          insuranceShare: { gt: 0 },
          ...dispensedPrescriptionClaim,
        },
        include: { insuranceProvider: true },
        orderBy: { id: 'asc' },
      });

      if (invoices.length !== uniqueInvoiceIds.length) {
        throw new BadRequestException(
          'بعض الفواتير غير مؤهلة للمطالبة؛ تحقق من التغطية وتنفيذ الصرف',
        );
      }

      if (invoices.some((inv) => inv.status === InvoiceStatus.CANCELLED)) {
        throw new BadRequestException(
          'لا يمكن تحديث مطالبة تأمينية لفاتورة ملغاة',
        );
      }

      if (invoices.some((inv) => inv.claimStatus === 'PAID')) {
        throw new BadRequestException(
          'إحدى المطالبات المحددة مسددة بالفعل ولا يمكن إعادة تسويتها أو تعديل حالتها',
        );
      }
      if (invoices.some((inv) => inv.claimStatus === 'WITHDRAWN'))
        throw new BadRequestException(
          'المطالبة مسحوبة ولا يمكن إعادة إرسالها أو تحصيلها',
        );

      if (
        await tx.insuranceSettlementAllocation.count({
          where: { invoiceId: { in: uniqueInvoiceIds } },
        })
      )
        throw new BadRequestException(
          'تحديث المطالبة المرتبطة بحوالة يتطلب مسار التسوية الموثق',
        );

      if (
        await tx.insuranceClaimWriteOff.count({
          where: {
            hospitalId,
            invoiceId: { in: uniqueInvoiceIds },
            status: { in: ['PENDING', 'POSTED'] },
          },
        })
      )
        throw new BadRequestException(
          'تحديث المطالبة المرتبطة بطلب شطب يتطلب مسار الشطب المعتمد',
        );

      if (
        status === 'SUBMITTED' &&
        (await tx.claim.count({
          where: {
            hospitalId,
            invoiceId: { in: uniqueInvoiceIds },
            status: { in: [ClaimStatus.DRAFT, ClaimStatus.SCRUB_FAILED] },
          },
        }))
      ) {
        throw new BadRequestException(
          'توجد مطالبة لم تجتز التدقيق. صحح الملاحظات وأعد التدقيق قبل الإرسال.',
        );
      }
      if (
        await tx.claimReceipt.count({
          where: { hospitalId, claim: { invoiceId: { in: uniqueInvoiceIds } } },
        })
      )
        throw new BadRequestException(
          'توجد تحصيلات RCM مثبتة؛استكمل التحصيل من دورة المطالبة بدل التسوية الجماعية',
        );
      if (
        await tx.claim.count({
          where: {
            hospitalId,
            invoiceId: { in: uniqueInvoiceIds },
            invoice: { prepaidPrescription: { isNot: null } },
          },
        })
      )
        throw new BadRequestException(
          'للفاتورة مطالبة قائمة في دورة الإيرادات؛ تابعها من المسار نفسه',
        );
      await tx.invoice.updateMany({
        where: { hospitalId, id: { in: uniqueInvoiceIds } },
        data: {
          claimStatus: status,
          rejectionReason:
            status === 'REJECTED' ? rejectionReason?.trim() : null,
        },
      });

      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: `INSURANCE_CLAIMS_${status}`,
        entity: 'Invoice',
        entityId: uniqueInvoiceIds[0],
        details: {
          invoiceIds: uniqueInvoiceIds,
          status,
          rejectionReason:
            status === 'REJECTED' ? rejectionReason?.trim() : null,
        },
      });

      return { count: invoices.length, status };
    });
  }

  // تحديث بيانات شركة التأمين
  async updateProvider(
    hospitalId: number,
    id: number,
    data: {
      name?: string;
      code?: string;
      phone?: string;
      email?: string;
      address?: string;
      isActive?: boolean;
    },
  ) {
    const existing = await this.prisma.insuranceProvider.findFirst({
      where: { id, hospitalId },
    });
    if (!existing) {
      throw new NotFoundException('شركة التأمين غير موجودة');
    }

    return this.prisma.insuranceProvider.update({
      where: { id },
      data: {
        name: data.name,
        code: data.code,
        phone: data.phone,
        email: data.email,
        address: data.address,
        isActive: data.isActive,
      },
    });
  }

  // الحذف الناعم (Soft Delete) - تحويل الحالة إلى غير نشط مع التحقق من المطالبات المعلقة
  async softDeleteProvider(hospitalId: number, id: number) {
    const existing = await this.prisma.insuranceProvider.findFirst({
      where: { id, hospitalId },
    });
    if (!existing) {
      throw new NotFoundException('شركة التأمين غير موجودة');
    }

    const pendingClaimsCount = await this.prisma.invoice.count({
      where: {
        hospitalId,
        insuranceProviderId: id,
        insuranceShare: { gt: 0 },
        status: { not: InvoiceStatus.CANCELLED },
        OR: [
          { claimStatus: { in: ['PENDING', 'SUBMITTED', 'PARTIALLY_PAID'] } },
          { claimStatus: null },
        ],
      },
    });
    if (pendingClaimsCount > 0) {
      throw new BadRequestException(
        `لا يمكن تعطيل شركة التأمين لوجود ${pendingClaimsCount} مطالبة معلقة أو قيد التحصيل`,
      );
    }

    return this.prisma.insuranceProvider.update({
      where: { id },
      data: { isActive: false },
    });
  }
}
