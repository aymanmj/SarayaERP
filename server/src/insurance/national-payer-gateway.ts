import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { Money, type MoneyValue } from '../common/utils/money.util';
import { readCoverageBalance } from './coverage-balance';

export const MONEY_INPUT_PATTERN = /^(0|[1-9]\d{0,14})(\.\d{1,3})?$/;
const UUID_V4_PATTERN =
  /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

export type NationalCoverageBalanceResult = {
  policyId: number;
  cap: string | null;
  usedAmount: string;
  remainingAmount: string | null;
  requiresReconciliation: boolean;
  mpiLinked: boolean;
  globalPatientId: number | null;
  linkedHospitalsCount: number;
  networkUsedAmount: string;
  networkReservedAmount: string;
  otherHospitalsUsedAmount: string;
  networkRemainingAmount: string | null;
};

export type NationalCoverageLockScope = {
  hospitalId: number;
  patientId: number;
  globalPatientId?: number | null;
  policyId: number;
  policyNumber?: string | null;
  insuranceMemberId?: string | null;
};

/**
 * Serializes PreAuthorization approvals and national cap checks across all
 * hospitals linked to the same national beneficiary & policy via MPI, avoiding
 * cross-tenant advisory lock collisions on hospitalId=27009.
 */
export async function lockNationalCoverageScope(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  scope: NationalCoverageLockScope,
): Promise<void> {
  const lockKey =
    scope.globalPatientId != null
      ? `national-coverage-cap:gp:${scope.globalPatientId}:${(scope.policyNumber?.trim() || scope.insuranceMemberId?.trim() || 'ALL').toUpperCase()}`
      : `local-coverage-cap:h:${scope.hospitalId}:p:${scope.patientId}:pol:${scope.policyId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
}

export type PayerPreAuthDecisionInput = {
  requestId: string;
  decision: 'APPROVED' | 'REJECTED';
  decisionReason: string;
  authCode?: string;
  approvedAmount?: number | string;
  expiresAt?: string;
};

type GatewayDb = Pick<
  Prisma.TransactionClient,
  'patient' | 'insuranceCoverageBalance' | 'invoice' | 'preAuthorization'
> & {
  $queryRaw: PrismaClient['$queryRaw'];
};

type LinkedCoverageRow = {
  hospitalId: number;
  insuranceMemberId: string | null;
  policyId: number | null;
  usedAmount: unknown;
  policyNumber: string | null;
};

function parseMoneyInput(
  value: number | string,
  fieldLabel: string,
): Prisma.Decimal {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!MONEY_INPUT_PATTERN.test(trimmed)) {
      throw new BadRequestException(`صيغة المبلغ غير صالحة في ${fieldLabel}`);
    }
    return Money.decimal(trimmed);
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new BadRequestException(`قيمة المبلغ غير صالحة في ${fieldLabel}`);
  }
  return Money.decimal(value);
}

type ReservedPreAuthRow = {
  patientId: number;
  policyId: number;
  insuranceMemberId: string | null;
  policyNumber: string | null;
  approvedAmount: unknown;
};

async function readActiveNetworkReservations(
  db: GatewayDb,
  params: {
    hospitalId: number;
    patientId: number;
    globalPatientId: number | null;
    policyId: number;
    policyNumber?: string | null;
    insuranceMemberId?: string | null;
  },
): Promise<Prisma.Decimal> {
  if (params.globalPatientId == null) {
    const rows = await db.$queryRaw<Array<{ approvedAmount: unknown }>>`
      SELECT pa."approvedAmount"
      FROM "PreAuthorization" pa
      LEFT JOIN "Prescription" pr ON pr."preAuthorizationId" = pa.id
      WHERE pa."hospitalId" = ${params.hospitalId}::integer
        AND pa."patientId" = ${params.patientId}::integer
        AND pa."policyId" = ${params.policyId}::integer
        AND pa.status = 'APPROVED'
        AND pa."approvedAmount" IS NOT NULL
        AND pa."approvedAmount" > 0
        AND (pa."expiresAt" IS NULL OR pa."expiresAt" > NOW())
        AND pr."prepaidInvoiceId" IS NULL
    `;
    return Money.sumDecimal(...rows.map((r) => r.approvedAmount as MoneyValue));
  }

  const rows = await db.$queryRaw<ReservedPreAuthRow[]>`
    SELECT
      pa."patientId",
      pa."policyId",
      p."insuranceMemberId",
      pol."policyNumber",
      pa."approvedAmount"
    FROM "PreAuthorization" pa
    INNER JOIN "Patient" p ON p.id = pa."patientId"
    INNER JOIN "InsurancePolicy" pol ON pol.id = pa."policyId"
    LEFT JOIN "Prescription" pr ON pr."preAuthorizationId" = pa.id
    WHERE p."globalPatientId" = ${params.globalPatientId}::integer
      AND p."isDeleted" = false
      AND pa.status = 'APPROVED'
      AND pa."approvedAmount" IS NOT NULL
      AND pa."approvedAmount" > 0
      AND (pa."expiresAt" IS NULL OR pa."expiresAt" > NOW())
      AND pr."prepaidInvoiceId" IS NULL
  `;

  const localPolicyNumber = params.policyNumber?.trim() || null;
  const localMemberId = params.insuranceMemberId?.trim() || null;
  const segments: MoneyValue[] = [];
  for (const row of rows) {
    const sameMember =
      localMemberId != null && row.insuranceMemberId?.trim() === localMemberId;
    const samePolicy = row.policyId === params.policyId;
    const samePolicyNumber =
      localPolicyNumber != null &&
      row.policyNumber?.trim() === localPolicyNumber;
    if (samePolicy || samePolicyNumber || sameMember) {
      segments.push(row.approvedAmount as MoneyValue);
    }
  }
  return Money.sumDecimal(...segments);
}

export async function readNationalPatientCoverage(
  db: GatewayDb,
  hospitalId: number,
  patientId: number,
): Promise<NationalCoverageBalanceResult | null> {
  const patient = await db.patient.findFirst({
    where: { id: patientId, hospitalId, isDeleted: false },
    select: {
      id: true,
      hospitalId: true,
      globalPatientId: true,
      insuranceMemberId: true,
      insurancePolicy: {
        select: {
          id: true,
          policyNumber: true,
          maxCoverageAmount: true,
          provider: { select: { id: true, hospitalId: true } },
        },
      },
    },
  });
  if (!patient) {
    throw new NotFoundException('المريض غير موجود');
  }
  const policy = patient.insurancePolicy;
  if (!policy || policy.provider.hospitalId !== hospitalId) {
    return null;
  }

  const localBalance = await readCoverageBalance(db, {
    hospitalId,
    patientId,
    policyId: policy.id,
    providerId: policy.provider.id,
    cap: policy.maxCoverageAmount,
  });

  const reservedDec = await readActiveNetworkReservations(db, {
    hospitalId,
    patientId,
    globalPatientId: patient.globalPatientId,
    policyId: policy.id,
    policyNumber: policy.policyNumber,
    insuranceMemberId: patient.insuranceMemberId,
  });

  if (patient.globalPatientId == null) {
    const localUsedPlusReserved = Money.addDecimal(
      localBalance.usedAmount,
      reservedDec,
    );
    const localRemaining =
      policy.maxCoverageAmount == null || localBalance.requiresReconciliation
        ? null
        : Money.toDbString(
            Money.decimalMax(
              0,
              Money.subtractDecimal(
                policy.maxCoverageAmount,
                localUsedPlusReserved,
              ),
            ),
          );
    return {
      ...localBalance,
      remainingAmount: localRemaining,
      mpiLinked: false,
      globalPatientId: null,
      linkedHospitalsCount: 1,
      networkUsedAmount: localBalance.usedAmount,
      networkReservedAmount: Money.toDbString(reservedDec),
      otherHospitalsUsedAmount: '0.000',
      networkRemainingAmount: localRemaining,
    };
  }

  const linkedRows = await db.$queryRaw<LinkedCoverageRow[]>`
    SELECT
      p."hospitalId",
      p."insuranceMemberId",
      cb."policyId",
      cb."usedAmount",
      pol."policyNumber"
    FROM "Patient" p
    LEFT JOIN "InsuranceCoverageBalance" cb ON cb."patientId" = p.id
    LEFT JOIN "InsurancePolicy" pol ON pol.id = cb."policyId"
    WHERE p."globalPatientId" = ${patient.globalPatientId}::integer
      AND p."isDeleted" = false
  `;

  const localPolicyNumber = policy.policyNumber?.trim() || null;
  const localMemberId = patient.insuranceMemberId?.trim() || null;
  const hospitalSet = new Set<number>([hospitalId]);
  const usedSegments: MoneyValue[] = [];

  for (const row of linkedRows) {
    hospitalSet.add(Number(row.hospitalId));
    if (row.policyId == null || row.usedAmount == null) {
      continue;
    }
    const sameMember =
      localMemberId != null && row.insuranceMemberId?.trim() === localMemberId;
    const samePolicy = row.policyId === policy.id;
    const samePolicyNumber =
      localPolicyNumber != null &&
      row.policyNumber?.trim() === localPolicyNumber;
    if (samePolicy || samePolicyNumber || sameMember) {
      usedSegments.push(row.usedAmount as MoneyValue);
    }
  }

  const summedNetworkDec = Money.sumDecimal(...usedSegments);
  const localUsedDec = Money.decimal(localBalance.usedAmount);
  const networkUsedDec = summedNetworkDec.gt(localUsedDec)
    ? summedNetworkDec
    : localUsedDec;
  const otherHospitalsDec = Money.decimalMax(
    0,
    Money.subtractDecimal(networkUsedDec, localUsedDec),
  );
  const totalCommittedDec = Money.addDecimal(networkUsedDec, reservedDec);
  const networkRemainingAmount =
    policy.maxCoverageAmount == null || localBalance.requiresReconciliation
      ? null
      : Money.toDbString(
          Money.decimalMax(
            0,
            Money.subtractDecimal(policy.maxCoverageAmount, totalCommittedDec),
          ),
        );

  return {
    ...localBalance,
    mpiLinked: true,
    globalPatientId: patient.globalPatientId,
    linkedHospitalsCount: hospitalSet.size,
    networkUsedAmount: Money.toDbString(networkUsedDec),
    networkReservedAmount: Money.toDbString(reservedDec),
    otherHospitalsUsedAmount: Money.toDbString(otherHospitalsDec),
    networkRemainingAmount,
  };
}

export async function listPayerPreAuthInbox(
  prisma: PrismaClient,
  hospitalId: number,
  filters?: { providerId?: number; status?: string },
) {
  const preAuths = await prisma.preAuthorization.findMany({
    where: {
      hospitalId,
      ...(filters?.status ? { status: filters.status } : {}),
      ...(filters?.providerId
        ? { policy: { insuranceProviderId: filters.providerId } }
        : {}),
    },
    include: {
      patient: {
        select: {
          id: true,
          mrn: true,
          fullName: true,
          globalPatientId: true,
          insuranceMemberId: true,
        },
      },
      policy: {
        include: {
          provider: { select: { id: true, name: true, code: true } },
        },
      },
      serviceItem: { select: { id: true, code: true, name: true, type: true } },
      reviewedBy: { select: { id: true, fullName: true, username: true } },
      attachments: {
        orderBy: [
          { retiredAt: { sort: 'asc', nulls: 'first' } },
          { createdAt: 'desc' },
          { id: 'desc' },
        ],
        select: {
          id: true,
          category: true,
          title: true,
          originalFileName: true,
          contentType: true,
          sizeBytes: true,
          sha256: true,
          createdAt: true,
          retiredAt: true,
        },
      },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });

  const coverageCache = new Map<number, NationalCoverageBalanceResult | null>();
  for (const auth of preAuths) {
    if (!coverageCache.has(auth.patientId)) {
      const cov = await readNationalPatientCoverage(
        prisma,
        hospitalId,
        auth.patientId,
      );
      coverageCache.set(auth.patientId, cov);
    }
  }

  return preAuths.map((auth) => ({
    ...auth,
    mpiCoverage: coverageCache.get(auth.patientId) ?? null,
  }));
}

export async function reviewPayerPreAuth(
  prisma: PrismaClient,
  ctx: { hospitalId: number; userId: number; preAuthId: number },
  input: PayerPreAuthDecisionInput,
) {
  if (!UUID_V4_PATTERN.test(input.requestId ?? '')) {
    throw new BadRequestException('يلزم معرف طلب بصيغة UUID v4 صالحة');
  }
  if (input.decision !== 'APPROVED' && input.decision !== 'REJECTED') {
    throw new BadRequestException('قرار البت يجب أن يكون APPROVED أو REJECTED');
  }
  const decisionReason = (input.decisionReason ?? '').trim();
  if (decisionReason.length < 5 || decisionReason.length > 1000) {
    throw new BadRequestException(
      'يلزم تدوين مبررات القرار الطبي أو التأميني (5 إلى 1000 حرف)',
    );
  }
  const authCode = (input.authCode ?? '').trim();
  if (
    input.decision === 'APPROVED' &&
    (authCode.length < 3 || authCode.length > 100)
  ) {
    throw new BadRequestException(
      'رقم اعتماد الجهة الضامنة مطلوب عند الموافقة (3 إلى 100 حرف)',
    );
  }
  const parsedApprovedInput =
    input.approvedAmount != null && input.approvedAmount !== ''
      ? parseMoneyInput(input.approvedAmount, 'approvedAmount')
      : null;
  const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
  if (expiresAt && Number.isNaN(expiresAt.getTime())) {
    throw new BadRequestException('تاريخ انتهاء الموافقة غير صالح');
  }

  const requestKey = `payer-preauth-review:${ctx.hospitalId}:${ctx.preAuthId}:${input.requestId.toLowerCase()}`;

  try {
    return await prisma.$transaction(
      async (tx) => {
        const activeUser = await tx.user.findFirst({
          where: {
            id: ctx.userId,
            hospitalId: ctx.hospitalId,
            isActive: true,
            isDeleted: false,
          },
          select: { id: true },
        });
        if (!activeUser) {
          throw new NotFoundException('المستخدم غير متاح ضمن المنشأة');
        }

        const preScope = await tx.preAuthorization.findFirst({
          where: { id: ctx.preAuthId, hospitalId: ctx.hospitalId },
          select: {
            patientId: true,
            policyId: true,
            patient: {
              select: { globalPatientId: true, insuranceMemberId: true },
            },
            policy: { select: { policyNumber: true } },
          },
        });
        if (!preScope) {
          throw new NotFoundException('طلب الموافقة المسبقة غير موجود');
        }

        await lockNationalCoverageScope(tx, {
          hospitalId: ctx.hospitalId,
          patientId: preScope.patientId,
          globalPatientId: preScope.patient.globalPatientId,
          policyId: preScope.policyId,
          policyNumber: preScope.policy.policyNumber,
          insuranceMemberId: preScope.patient.insuranceMemberId,
        });

        const lockedRows = await tx.$queryRaw<Array<{ id: number }>>`
          SELECT id FROM "PreAuthorization"
          WHERE id = ${ctx.preAuthId} AND "hospitalId" = ${ctx.hospitalId}
          FOR UPDATE
        `;
        if (lockedRows.length === 0) {
          throw new NotFoundException('طلب الموافقة المسبقة غير موجود');
        }

        const existing = await tx.preAuthorization.findFirstOrThrow({
          where: { id: ctx.preAuthId, hospitalId: ctx.hospitalId },
          include: {
            nationalLines: { select: { sequence: true }, take: 1 },
            serviceItem: { select: { id: true, type: true } },
            policy: {
              include: { provider: { select: { id: true, name: true } } },
            },
          },
        });

        if (existing.nationalLines?.length)
          throw new ConflictException(
            'يتطلب هذا الطلب قرار الخدمات من المنصة الوطنية',
          );
        if (existing.status !== 'PENDING') {
          if (
            existing.reviewRequestKey === requestKey &&
            existing.status === input.decision
          ) {
            return existing;
          }
          throw new ConflictException('تم البت في طلب الموافقة المسبقة مسبقًا');
        }

        let approvedAmountStr: string | null = null;
        if (input.decision === 'APPROVED') {
          const effectiveApproved =
            parsedApprovedInput ??
            (existing.serviceItem?.type === 'PHARMACY'
              ? null
              : existing.requestedAmount != null
                ? Money.decimal(existing.requestedAmount)
                : null);

          if (
            existing.requestedAmount != null &&
            effectiveApproved != null &&
            Money.gt(effectiveApproved, existing.requestedAmount)
          ) {
            throw new BadRequestException(
              'المبلغ المعتمد لا يمكن أن يتجاوز المبلغ المطلوب',
            );
          }

          if (
            (existing.requestedAmount != null &&
              Money.isPositive(existing.requestedAmount)) ||
            existing.serviceItem?.type === 'PHARMACY'
          ) {
            if (
              effectiveApproved == null ||
              !Money.isPositive(effectiveApproved)
            ) {
              throw new BadRequestException(
                'يلزم تحديد مبلغ اعتماد موجب لهذا الطلب',
              );
            }
          }

          if (effectiveApproved != null) {
            approvedAmountStr = Money.toDbString(effectiveApproved);
            const coverage = await readNationalPatientCoverage(
              tx,
              ctx.hospitalId,
              existing.patientId,
            );
            if (
              coverage &&
              coverage.policyId === existing.policyId &&
              coverage.networkRemainingAmount != null &&
              Money.gt(approvedAmountStr, coverage.networkRemainingAmount)
            ) {
              throw new BadRequestException(
                `المبلغ المعتمد يتجاوز سقف التغطية المتبقي عبر الشبكة الوطنية MPI (${coverage.networkRemainingAmount})`,
              );
            }
          }
        }

        const updated = await tx.preAuthorization.update({
          where: { id: existing.id },
          data: {
            status: input.decision,
            decisionReason,
            authCode: input.decision === 'APPROVED' ? authCode : null,
            approvedAmount:
              input.decision === 'APPROVED' ? approvedAmountStr : null,
            expiresAt: input.decision === 'APPROVED' ? expiresAt : null,
            reviewedById: ctx.userId,
            reviewedAt: new Date(),
            reviewRequestKey: requestKey,
          },
          include: {
            patient: {
              select: {
                id: true,
                mrn: true,
                fullName: true,
                globalPatientId: true,
                insuranceMemberId: true,
              },
            },
            policy: {
              include: {
                provider: { select: { id: true, name: true, code: true } },
              },
            },
            reviewedBy: {
              select: { id: true, fullName: true, username: true },
            },
          },
        });

        await appendChainedAuditInTransaction(tx, {
          hospitalId: ctx.hospitalId,
          userId: ctx.userId,
          entity: 'PreAuthorization',
          entityId: updated.id,
          action: 'PAYER_REVIEW_PREAUTH',
          details: {
            decision: input.decision,
            decisionReason,
            authCode: updated.authCode,
            approvedAmount: updated.approvedAmount
              ? Money.toDbString(updated.approvedAmount)
              : null,
            policyId: existing.policyId,
            providerId: existing.policy.insuranceProviderId,
          },
        });

        return updated;
      },
      { maxWait: 10000, timeout: 30000 },
    );
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002'
    ) {
      throw new ConflictException('تم استخدام معرف مراجعة الموافقة مسبقًا');
    }
    throw err;
  }
}
