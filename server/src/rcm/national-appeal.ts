import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { NationalClaimAppeal, Prisma } from '@prisma/client';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { Money } from '../common/utils/money.util';
import { PrismaService } from '../prisma/prisma.service';
import { MONEY_INPUT_PATTERN } from './era-processing.service';
import type { ClearinghouseAppealDispatchInput } from './national-clearinghouse-connector.service';
import { pendingSupplement } from './pending-supplement';
import { linkNationalSettlement } from './national-settlement';
import { NATIONAL_MAX_ATTEMPTS, reserveAttempt } from './national-delivery';

export function appealExternalId(hospitalId: number, requestId: string) {
  return `SARAYA-APL-${hospitalId}-${requestId}`;
}

// Match settlement and posting lock order. Never hold a DB transaction across HTTP.
async function lockClaim(
  tx: Prisma.TransactionClient,
  hospitalId: number,
  claimId: number,
) {
  const target = await tx.claim.findFirst({
    where: { id: claimId, hospitalId },
    select: { batchId: true, invoiceId: true },
  });
  if (!target?.batchId)
    throw new NotFoundException('لا توجد مطالبة ضمن دفعة لهذه المنشأة');
  await tx.$queryRaw`SELECT id FROM "ClaimBatch" WHERE id=${target.batchId} AND "hospitalId"=${hospitalId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "ERATransaction" WHERE id=(SELECT "eraTransactionId" FROM "ClaimBatch" WHERE id=${target.batchId}) FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id=${target.invoiceId} AND "hospitalId"=${hospitalId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Claim" WHERE id=${claimId} AND "hospitalId"=${hospitalId} FOR UPDATE`;
  return tx.claim.findFirstOrThrow({
    where: {
      id: claimId,
      hospitalId,
      batchId: target.batchId,
      invoiceId: target.invoiceId,
    },
    include: {
      invoice: { select: { status: true, claimStatus: true } },
      batch: {
        include: {
          gatewayFeeEntry: { select: { id: true } },
          nationalSettlement: {
            include: {
              _count: { select: { reviews: true, corrections: true } },
            },
          },
          eraTransaction: {
            include: {
              lineItems: { where: { claimId } },
              matchedBankStatementLines: { select: { status: true } },
            },
          },
        },
      },
    },
  });
}

type LockedClaim = Awaited<ReturnType<typeof lockClaim>>;

function nationalSource(claim: LockedClaim) {
  const meta = claim.batch?.eraTransaction?.rawPayload;
  if (
    !meta ||
    typeof meta !== 'object' ||
    Array.isArray(meta) ||
    meta.source !== 'NCHIC' ||
    typeof meta.batchNumber !== 'string' ||
    typeof meta.payerCode !== 'string'
  )
    throw new ConflictException('تعذّر إثبات مصدر القرار الوطني');
  return meta;
}

function reviewableLine(claim: LockedClaim, deciding = false) {
  const batch = claim.batch;
  const era = batch?.eraTransaction;
  const line = era?.lineItems[0];
  const payment = batch?.nationalSettlement;
  if (
    !batch ||
    batch.hospitalId !== claim.hospitalId ||
    batch.status !== 'CLOSED' ||
    batch.gatewayFeeEntry ||
    (payment &&
      (!deciding || payment._count.reviews || payment._count.corrections)) ||
    !era ||
    era.hospitalId !== claim.hospitalId ||
    era.status !== 'PROCESSING' ||
    era.postingRequestKey ||
    !line ||
    era.lineItems.length !== 1 ||
    line.receiptId ||
    !['DENIED', 'UNDERPAID'].includes(line.status) ||
    !Money.eq(claim.paidAmount ?? 0, 0) ||
    claim.invoice.status === 'CANCELLED' ||
    ['PAID', 'PARTIALLY_PAID', 'WITHDRAWN'].includes(
      claim.invoice.claimStatus ?? '',
    ) ||
    !Money.eq(line.billedAmount, claim.claimedAmount) ||
    !Money.eq(line.allowedAmount ?? 0, line.paidAmount) ||
    !Money.eq(
      Money.addDecimal(line.paidAmount, line.adjustmentAmount ?? 0),
      claim.claimedAmount,
    )
  )
    throw new ConflictException('لا يوجد رصيد قابل للطعن قبل التسوية والترحيل');
  return { line, era, payment };
}

async function supplementalBalance(
  tx: Prisma.TransactionClient,
  claim: LockedClaim,
  reference: string,
) {
  const batch = claim.batch;
  const era = batch?.eraTransaction;
  const receipt = batch?.nationalSettlement;
  const line = era?.lineItems[0];
  if (
    !batch ||
    batch.status !== 'CLOSED' ||
    batch.hospitalId !== claim.hospitalId ||
    !receipt ||
    receipt.disbursementNumber !== reference ||
    receipt.status !== 'LINKED' ||
    !era ||
    era.hospitalId !== claim.hospitalId ||
    era.status !== 'RECONCILED' ||
    !era.postingRequestKey ||
    era.matchedBankStatementLines[0]?.status !== 'MATCHED' ||
    !Money.eq(era.totalPaid, receipt.grossAmount) ||
    !line ||
    era.lineItems.length !== 1 ||
    !['DENIED', 'UNDERPAID'].includes(line.status) ||
    (Money.isPositive(line.paidAmount) && !line.receiptId) ||
    !Money.eq(line.billedAmount, claim.claimedAmount) ||
    claim.invoice.status === 'CANCELLED' ||
    ['PAID', 'WITHDRAWN'].includes(claim.invoice.claimStatus ?? '')
  )
    throw new ConflictException(
      'يتطلب الطعن التكميلي حوالة أصلية مطابقة ومرحلة ورصيدًا غير معتمد',
    );
  const previous = await tx.nationalAppealSupplement.aggregate({
    where: { appeal: { claimId: claim.id }, era: { status: 'RECONCILED' } },
    _sum: { amount: true },
  });
  const approved = Money.addDecimal(line.paidAmount, previous._sum.amount ?? 0);
  if (
    !Money.eq(claim.paidAmount ?? 0, approved) ||
    !Money.eq(claim.adjustmentAmount ?? 0, 0) ||
    (await tx.claimReceiptRefund.count({
      where: { receipt: { claimId: claim.id }, status: 'PENDING' },
    })) ||
    (await tx.invoiceAdjustment.count({
      where: {
        invoiceId: claim.invoiceId,
        insuranceOnly: true,
        status: { in: ['PENDING', 'POSTED'] },
      },
    })) ||
    (await tx.insuranceClaimWriteOff.count({
      where: {
        invoiceId: claim.invoiceId,
        status: { in: ['PENDING', 'POSTED'] },
      },
    }))
  )
    throw new ConflictException(
      'الرصيد المحصل أو المشطوب لا يطابق سجل الحوالات الوطنية',
    );
  return approved;
}

export async function reserveAppeal(
  prisma: PrismaService,
  hospitalId: number,
  userId: number,
  claimId: number,
  input: ClearinghouseAppealDispatchInput,
  automatic = false,
) {
  const requestId = input.requestId.toLowerCase();
  const justification = input.justification.trim();
  const supportingDocRefs = input.supportingDocRefs ?? [];
  if (
    justification.length < 5 ||
    (input.disputedAmount != null &&
      !MONEY_INPUT_PATTERN.test(input.disputedAmount))
  )
    throw new BadRequestException('بيانات الطعن غير صالحة');
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('national-appeal'),hashtext(${requestId}))::text`;
    const claim = await lockClaim(tx, hospitalId, claimId);
    const prior = await tx.nationalClaimAppeal.findUnique({
      where: { requestId },
    });
    const claimNumber = claim.claimNumber;
    const now = new Date();
    if (prior) {
      if (
        (prior.originalDisbursementNumber ?? null) !==
          (input.originalDisbursementNumber ?? null) ||
        prior.claimId !== claimId ||
        prior.requestedById !== userId ||
        prior.justification !== justification ||
        JSON.stringify(prior.supportingDocRefs) !==
          JSON.stringify(supportingDocRefs) ||
        !Money.eq(
          prior.disputedAmount,
          input.disputedAmount ??
            Money.subtractDecimal(claim.claimedAmount, prior.approvedBefore),
        )
      )
        throw new ConflictException('معرّف الطعن مستخدم لطلب مختلف');
      if (prior.status !== 'SENDING') return { appeal: prior, claimNumber };
      if (
        claim.status !==
          (prior.originalDisbursementNumber
            ? prior.previousStatus
            : 'APPEALED') ||
        (prior.leaseUntil && prior.leaseUntil > now) ||
        (automatic &&
          (prior.attempts >= NATIONAL_MAX_ATTEMPTS ||
            prior.nextAttemptAt > now))
      ) {
        throw new ConflictException(
          'الطعن قيد الإرسال أو لم يحن موعد إعادة المحاولة',
        );
      }
      const appeal = await tx.nationalClaimAppeal.update({
        where: { requestId, status: 'SENDING', attempts: prior.attempts },
        data: reserveAttempt(prior.attempts, now),
      });
      if (!automatic)
        await appendChainedAuditInTransaction(tx, {
          hospitalId,
          userId,
          entity: 'Claim',
          entityId: claimId,
          action: 'RETRY_NATIONAL_APPEAL',
          details: { requestId, attempt: appeal.attempts },
        });
      return { appeal, claimNumber };
    }
    if (automatic) throw new ConflictException('لم يعد طلب الطعن معلقًا');
    const original = input.originalDisbursementNumber;
    if (
      original &&
      (await tx.nationalClaimAppeal.count({
        where: { claimId, ...pendingSupplement },
      }))
    )
      throw new ConflictException('توجد مطالبة تكميلية معلّقة لهذه الخدمة');
    if (
      !(
        original
          ? ['PARTIALLY_PAID', 'REJECTED']
          : ['ACCEPTED', 'REJECTED', 'APPEAL_ACCEPTED']
      ).includes(claim.status)
    )
      throw new ConflictException('لا تسمح حالة المطالبة بتقديم طعن جديد');
    nationalSource(claim);
    const approvedBefore = original
      ? await supplementalBalance(tx, claim, original)
      : reviewableLine(claim).line.paidAmount;
    const available = Money.subtractDecimal(
      claim.claimedAmount,
      approvedBefore,
    );
    const disputedAmount = Money.decimal(input.disputedAmount ?? available);
    if (!disputedAmount.gt(0) || disputedAmount.gt(available))
      throw new BadRequestException(
        `المبلغ يتجاوز الرصيد غير المعتمد (${Money.toDbString(available)}) أو غير صالح`,
      );
    const appeal = await tx.nationalClaimAppeal.create({
      data: {
        requestId,
        claimId,
        requestedById: userId,
        previousStatus: claim.status,
        ...reserveAttempt(0, now),
        approvedBefore: Money.toDbString(approvedBefore),
        originalDisbursementNumber: original ?? null,
        disputedAmount: Money.toDbString(disputedAmount),
        justification,
        supportingDocRefs,
      },
    });
    if (!original)
      await tx.claim.update({
        where: { id: claimId },
        data: { status: 'APPEALED' },
      });
    await tx.claimHistory.create({
      data: {
        claimId,
        fromStatus: claim.status,
        toStatus: original ? claim.status : 'APPEALED',
        changedById: userId,
        notes: `حجز الطعن الوطني ${requestId}`,
      },
    });
    return { appeal, claimNumber };
  });
}

export type RemoteAppeal = { id: number; appealNumber: string; status: string };

export async function confirmAppeal(
  prisma: PrismaService,
  hospitalId: number,
  reservation: NationalClaimAppeal,
  remote: RemoteAppeal | null,
) {
  const { claimId, requestId, requestedById: userId } = reservation;
  return prisma.$transaction(async (tx) => {
    const claim = await lockClaim(tx, hospitalId, claimId);
    const current = await tx.nationalClaimAppeal.findUniqueOrThrow({
      where: { requestId },
    });
    if (current.status !== 'SENDING') {
      if (
        remote &&
        (current.appealNumber !== remote.appealNumber ||
          current.remoteId !== remote.id)
      )
        throw new ConflictException('تعارض رقم الطعن');
      return current;
    }
    if (
      claim.status !==
      (current.originalDisbursementNumber ? current.previousStatus : 'APPEALED')
    )
      throw new ConflictException('تغيرت حالة المطالبة قبل تأكيد إرسال الطعن');
    if (current.attempts !== reservation.attempts)
      throw new ConflictException('بدأت محاولة أحدث لتسجيل الطعن');
    if (!remote) {
      await tx.nationalClaimAppeal.delete({ where: { requestId } });
      await tx.claim.update({
        where: { id: claimId },
        data: { status: current.previousStatus },
      });
      await tx.claimHistory.create({
        data: {
          claimId,
          fromStatus: claim.status,
          toStatus: current.previousStatus,
          changedById: userId,
          notes: `رفض تسجيل الطعن الوطني ${requestId}`,
        },
      });
      return null;
    }
    const saved = await tx.nationalClaimAppeal.update({
      where: { requestId },
      data: {
        appealNumber: remote.appealNumber,
        remoteId: remote.id,
        status: 'SUBMITTED',
        leaseUntil: null,
      },
    });
    const appealNotes = [
      claim.appealNotes,
      `${current.justification} [NCHIC:${remote.appealNumber}]`,
    ]
      .filter(Boolean)
      .join(' | ');
    await tx.claim.update({ where: { id: claimId }, data: { appealNotes } });
    await appendChainedAuditInTransaction(tx, {
      hospitalId,
      userId,
      entity: 'Claim',
      entityId: claimId,
      action: 'DISPATCH_CLAIM_APPEAL_TO_CLEARINGHOUSE',
      details: {
        requestId,
        claimNumber: claim.claimNumber,
        appealNumber: remote.appealNumber,
        disputedAmount: Money.toDbString(current.disputedAmount),
      },
    });
    return saved;
  });
}

export async function receiveAppealDecision(
  prisma: PrismaService,
  deliveryId: string,
  payload: Record<string, unknown>,
) {
  const {
    externalClaimId,
    appealNumber,
    externalAppealId,
    externalBatchId,
    status,
    approvedDeltaAmount,
    newClaimApprovedAmount,
    decisionReason,
  } = payload;
  if (
    typeof externalClaimId !== 'string' ||
    !externalClaimId ||
    typeof appealNumber !== 'string' ||
    !appealNumber ||
    typeof decisionReason !== 'string' ||
    !decisionReason.trim() ||
    typeof approvedDeltaAmount !== 'string' ||
    !MONEY_INPUT_PATTERN.test(approvedDeltaAmount) ||
    typeof newClaimApprovedAmount !== 'string' ||
    !MONEY_INPUT_PATTERN.test(newClaimApprovedAmount) ||
    (status !== 'REJECTED' &&
      status !== 'APPROVED' &&
      status !== 'PARTIALLY_APPROVED')
  )
    throw new BadRequestException('بيانات قرار الطعن غير صالحة');
  const target = await prisma.claim.findUnique({
    where: { claimNumber: externalClaimId },
    select: { id: true, hospitalId: true },
  });
  if (!target) throw new NotFoundException('المطالبة الوطنية غير موجودة');
  const { id: claimId, hospitalId } = target;
  return prisma.$transaction(async (tx) => {
    const claim = await lockClaim(tx, hospitalId, claimId);
    const prefix = appealExternalId(hospitalId, '');
    if (
      typeof externalAppealId !== 'string' ||
      !externalAppealId.startsWith(prefix)
    )
      throw new ConflictException('مرجع الطعن لا يطابق المنشأة');
    const appeal = await tx.nationalClaimAppeal.findUnique({
      where: { requestId: externalAppealId.slice(prefix.length) },
    });
    const source = nationalSource(claim);
    if (
      source.batchNumber !== payload.batchNumber ||
      source.payerCode !== payload.payerCode
    )
      throw new ConflictException(
        'هوية الدفعة أو الضامن لا تطابق القرار الأصلي',
      );
    if (
      !appeal ||
      (appeal.originalDisbursementNumber ?? null) !==
        (payload.originalDisbursementNumber ?? null) ||
      appeal.claimId !== claimId ||
      (appeal.appealNumber !== null && appeal.appealNumber !== appealNumber) ||
      (payload.appealId !== undefined &&
        appeal.remoteId !== null &&
        appeal.remoteId !== payload.appealId) ||
      externalBatchId !== claim.batch?.batchNumber ||
      externalAppealId !== appealExternalId(hospitalId, appeal.requestId)
    )
      throw new ConflictException(
        'قرار الطعن لا يطابق مطالبة ودفعة وطعنًا مؤكدًا',
      );
    // A signed decision can arrive before the registration response. Bind it
    // only to the existing reservation and exact disputed amount.
    const early = appeal.status === 'SENDING';
    const remoteId = payload.appealId;
    if (
      (early || payload.disputedAmount !== undefined) &&
      (typeof payload.disputedAmount !== 'string' ||
        !MONEY_INPUT_PATTERN.test(payload.disputedAmount) ||
        !Money.eq(appeal.disputedAmount, payload.disputedAmount))
    )
      throw new ConflictException('قيمة الطعن لا تطابق الطلب المحجوز');
    if (
      early &&
      (typeof remoteId !== 'number' ||
        !Number.isSafeInteger(remoteId) ||
        remoteId <= 0)
    )
      throw new ConflictException('بانتظار تأكيد رقم الطعن');
    const delta = Money.decimal(approvedDeltaAmount);
    const approved = Money.addDecimal(appeal.approvedBefore, delta);
    if (
      !Money.eq(approved, newClaimApprovedAmount) ||
      approved.gt(claim.claimedAmount) ||
      (status === 'REJECTED'
        ? !delta.isZero()
        : status === 'APPROVED'
          ? !delta.eq(appeal.disputedAmount)
          : !delta.gt(0) || !delta.lt(appeal.disputedAmount))
    )
      throw new BadRequestException(
        'الزيادة أو المبلغ النهائي لا يطابق قرار الطعن',
      );
    const result = {
      ok: true,
      acknowledged: true,
      matched: true,
      claimId,
      claimNumber: externalClaimId,
      deliveryId,
    };
    if (appeal.decidedAt) {
      if (
        appeal.status !== status ||
        !Money.eq(appeal.approvedDelta, delta) ||
        appeal.decisionReason !== decisionReason
      )
        throw new ConflictException('ورد قرار مختلف لطعن محسوم');
      return { ...result, status: claim.status, alreadyProcessed: true };
    }
    if (
      claim.status !==
        (appeal.originalDisbursementNumber
          ? appeal.previousStatus
          : 'APPEALED') ||
      (!early && appeal.status !== 'SUBMITTED')
    )
      throw new ConflictException('الطعن ليس قيد المراجعة');
    const original = appeal.originalDisbursementNumber;
    const beforePayment = original ? null : reviewableLine(claim, true);
    const current = original
      ? await supplementalBalance(tx, claim, original)
      : beforePayment?.line.paidAmount;
    if (
      current == null ||
      !Money.eq(current, appeal.approvedBefore) ||
      (beforePayment && delta.gt(beforePayment.era.totalAdjustments ?? 0))
    )
      throw new ConflictException('تغيّر رصيد الإشعار أثناء مراجعة الطعن');
    const nextStatus =
      delta.isZero() || original ? appeal.previousStatus : 'APPEAL_ACCEPTED';
    const remaining = Money.subtractDecimal(claim.claimedAmount, approved);
    const notes = `[${appealNumber}] ${status} (+${Money.toDbString(delta)} LYD): ${decisionReason}`;
    await tx.nationalClaimAppeal.update({
      where: { requestId: appeal.requestId, decidedAt: null },
      data: {
        ...(early && typeof remoteId === 'number'
          ? { appealNumber, remoteId, leaseUntil: null }
          : {}),
        deliveryId,
        status,
        decisionReason,
        approvedDelta: Money.toDbString(delta),
        decidedAt: new Date(),
      },
    });
    if (delta.gt(0) && beforePayment) {
      const { line, era, payment } = beforePayment;
      await tx.eRALineItem.update({
        where: { id: line.id },
        data: {
          allowedAmount: Money.toDbString(approved),
          paidAmount: Money.toDbString(approved),
          adjustmentAmount: remaining.gt(0)
            ? Money.toDbString(remaining)
            : null,
          adjustmentCode: remaining.gt(0) ? 'CO-45' : null,
          adjustmentReason: remaining.gt(0) ? decisionReason : null,
          denialCode: null,
          denialReason: null,
          status: remaining.gt(0) ? 'UNDERPAID' : 'MATCHED',
        },
      });
      const updated = await tx.eRATransaction.update({
        where: { id: era.id },
        data: {
          totalPaid: Money.toDbString(Money.addDecimal(era.totalPaid, delta)),
          totalAdjustments: Money.toDbString(
            Money.subtractDecimal(era.totalAdjustments, delta),
          ),
        },
      });
      if (payment) await linkNationalSettlement(tx, payment, updated);
      if (claim.invoice.claimStatus === 'REJECTED')
        await tx.invoice.update({
          where: { id: claim.invoiceId },
          data: { claimStatus: 'SUBMITTED' },
        });
    }
    await tx.claim.update({
      where: { id: claimId },
      data: {
        status: nextStatus,
        appealNotes: [
          claim.appealNotes,
          early ? appeal.justification : null,
          notes,
        ]
          .filter(Boolean)
          .join(' | '),
        ...(delta.gt(0) && !original
          ? {
              denialCode: null,
              denialReason: null,
              adjustmentReason: remaining.gt(0) ? decisionReason : null,
            }
          : {}),
      },
    });
    await tx.claimHistory.create({
      data: { claimId, fromStatus: claim.status, toStatus: nextStatus, notes },
    });
    await appendChainedAuditInTransaction(tx, {
      hospitalId,
      userId: null,
      clientName: 'NCHIC',
      entity: 'Claim',
      entityId: claimId,
      action: 'INGEST_CLEARINGHOUSE_APPEAL_DECISION_WEBHOOK',
      details: {
        requestId: appeal.requestId,
        confirmedByDecision: early,
        appealNumber,
        deliveryId,
        status,
        nextStatus,
        approvedDeltaAmount,
        newClaimApprovedAmount,
        eraId: claim.batch?.eraTransactionId,
        originalDisbursementNumber: original,
      },
    });
    return { ...result, status: nextStatus };
  });
}

export async function receiveAppealSupplement(
  prisma: PrismaService,
  deliveryId: string,
  payload: Record<string, unknown>,
) {
  const {
    externalClaimId,
    externalAppealId,
    disbursementNumber,
    bankTransferRef,
    valueDate,
    amount,
  } = payload;
  if (
    typeof externalClaimId !== 'string' ||
    typeof externalAppealId !== 'string' ||
    typeof disbursementNumber !== 'string' ||
    !disbursementNumber.startsWith('SUP-LY-') ||
    typeof bankTransferRef !== 'string' ||
    bankTransferRef.trim().length < 5 ||
    bankTransferRef !== bankTransferRef.trim().toUpperCase() ||
    typeof valueDate !== 'string' ||
    Number.isNaN(Date.parse(valueDate)) ||
    payload.currency !== 'LYD' ||
    typeof amount !== 'string' ||
    !MONEY_INPUT_PATTERN.test(amount) ||
    !Money.isPositive(amount)
  )
    throw new BadRequestException('حوالة الطعن التكميلي غير صالحة');
  const target = await prisma.claim.findUnique({
    where: { claimNumber: externalClaimId },
    select: { id: true, hospitalId: true },
  });
  if (!target) throw new NotFoundException('المطالبة الوطنية غير موجودة');
  const { id: claimId, hospitalId } = target;
  return prisma.$transaction(async (tx) => {
    const claim = await lockClaim(tx, hospitalId, claimId);
    const source = nationalSource(claim);
    const requestId = externalAppealId.slice(
      appealExternalId(hospitalId, '').length,
    );
    const appeal = await tx.nationalClaimAppeal.findUnique({
      where: { requestId },
      include: { supplement: true },
    });
    const original = claim.batch?.nationalSettlement;
    if (
      !appeal ||
      !original ||
      !claim.batch?.eraTransaction ||
      appeal.claimId !== claimId ||
      externalAppealId !== appealExternalId(hospitalId, requestId) ||
      original.disbursementNumber !== appeal.originalDisbursementNumber ||
      payload.originalDisbursementNumber !== original.disbursementNumber ||
      source.batchNumber !== payload.batchNumber ||
      source.payerCode !== payload.payerCode ||
      payload.externalBatchId !== claim.batch.batchNumber ||
      bankTransferRef === original.bankReference ||
      new Date(valueDate) < original.valueDate
    )
      throw new ConflictException(
        'لا تطابق الحوالة التكميلية الطعن أو الحوالة الأصلية',
      );
    if (!appeal.decidedAt)
      throw new ServiceUnavailableException('بانتظار قرار الطعن الموقّع');
    if (
      appeal.appealNumber !== payload.appealNumber ||
      appeal.remoteId !== payload.appealId ||
      !Money.eq(appeal.approvedDelta, amount)
    )
      throw new ConflictException('الحوالة لا تطابق الزيادة المعتمدة');
    const prior = appeal.supplement;
    if (prior) {
      if (
        prior.disbursementNumber !== disbursementNumber ||
        prior.bankReference !== bankTransferRef ||
        prior.valueDate.getTime() !== Date.parse(valueDate) ||
        !Money.eq(prior.amount, amount)
      )
        throw new ConflictException('وردت حوالة مختلفة للطعن نفسه');
      return {
        ok: true,
        acknowledged: true,
        alreadyProcessed: true,
        deliveryId,
        eraId: prior.eraId,
      };
    }
    if (
      claim.status !== appeal.previousStatus ||
      !Money.eq(
        await supplementalBalance(tx, claim, original.disbursementNumber),
        appeal.approvedBefore,
      )
    )
      throw new ConflictException('تغيرت المطالبة قبل وصول الحوالة');
    const era = await tx.eRATransaction.create({
      data: {
        hospitalId,
        insuranceProviderId: claim.batch.eraTransaction.insuranceProviderId,
        eraNumber: 'ERA-' + disbursementNumber,
        totalPaid: amount,
        totalClaims: 1,
        paymentDate: new Date(valueDate),
        bankReference: bankTransferRef,
        status: 'PROCESSING',
        rawPayload: {
          source: 'NCHIC_SUPPLEMENT',
          appealNumber: appeal.appealNumber,
          disbursementNumber,
          originalDisbursementNumber: original.disbursementNumber,
        },
        lineItems: {
          create: {
            claimId,
            claimNumber: externalClaimId,
            billedAmount: amount,
            allowedAmount: amount,
            paidAmount: amount,
            status: 'MATCHED',
          },
        },
      },
    });
    await tx.nationalAppealSupplement.create({
      data: {
        requestId,
        deliveryId,
        disbursementNumber,
        eraId: era.id,
        bankReference: bankTransferRef,
        valueDate: new Date(valueDate),
        amount,
      },
    });
    await appendChainedAuditInTransaction(tx, {
      hospitalId,
      userId: null,
      clientName: 'NCHIC',
      entity: 'Claim',
      entityId: claimId,
      action: 'RECEIVE_NATIONAL_APPEAL_SUPPLEMENT',
      details: {
        requestId,
        deliveryId,
        disbursementNumber,
        eraId: era.id,
        amount,
      },
    });
    return { ok: true, acknowledged: true, deliveryId, eraId: era.id };
  });
}
