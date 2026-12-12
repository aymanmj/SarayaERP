import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ERATransaction,
  NationalSettlementReceipt,
  Prisma,
} from '@prisma/client';
import { isISO8601, isUUID } from 'class-validator';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { Money } from '../common/utils/money.util';
import { PrismaService } from '../prisma/prisma.service';
import { MONEY_INPUT_PATTERN } from './era-processing.service';

function amount(value: unknown) {
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    !MONEY_INPUT_PATTERN.test(String(value))
  ) {
    throw new BadRequestException('مبلغ التسوية غير صالح');
  }
  return Money.toDbString(String(value));
}

function requiredText(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) {
    throw new BadRequestException('بيانات الحوالة الوطنية ناقصة أو غير صالحة');
  }
  return value.trim();
}

// Both callers hold the claim batch lock. A mismatch must not roll back
// adjudication when the payment arrived before the claim decision.
export async function linkNationalSettlement(
  tx: Prisma.TransactionClient,
  receipt: NationalSettlementReceipt,
  era: ERATransaction,
) {
  const fee = Money.isPositive(receipt.feeAmount)
    ? await tx.gatewayClearingFeeEntry.findUnique({
        where: { claimBatchId: receipt.batchId },
        select: { status: true, totalFeeAmount: true },
      })
    : null;
  const conflict =
    !Money.isPositive(receipt.netAmount) ||
    (fee &&
      (fee.status !== 'ACCRUED' ||
        !Money.eq(fee.totalFeeAmount, receipt.feeAmount))) ||
    !Money.eq(receipt.grossAmount, era.totalPaid) ||
    (era.status === 'RECONCILED' &&
      !Money.eq(receipt.netAmount, era.totalPaid)) ||
    (era.bankReference &&
      era.bankReference.toUpperCase() !== receipt.bankReference) ||
    (era.checkNumber && era.checkNumber !== receipt.disbursementNumber);
  const status = conflict ? 'DISCREPANCY' : 'LINKED';
  if (!conflict && era.status !== 'RECONCILED') {
    await tx.eRATransaction.update({
      where: { id: era.id },
      data: {
        bankReference: receipt.bankReference,
        checkNumber: receipt.disbursementNumber,
        paymentDate: receipt.valueDate,
      },
    });
  }
  await tx.nationalSettlementReceipt.update({
    where: { batchId: receipt.batchId },
    data: { status },
  });
  await appendChainedAuditInTransaction(tx, {
    hospitalId: era.hospitalId,
    userId: null,
    clientName: 'NCHIC',
    entity: 'ClaimBatch',
    entityId: receipt.batchId,
    action: 'LINK_NATIONAL_SETTLEMENT',
    details: { status, eraId: era.id, deliveryId: receipt.deliveryId },
  });
  return status;
}

export async function receiveSettlementCorrection(
  prisma: PrismaService,
  deliveryId: string,
  payload: Record<string, unknown>,
) {
  const externalBatchId = requiredText(payload.externalBatchId);
  const correctionNumber = requiredText(payload.correctionNumber).toLowerCase();
  const previousCorrectionNumber =
    payload.previousCorrectionNumber == null
      ? null
      : requiredText(payload.previousCorrectionNumber).toLowerCase();
  const reason = requiredText(payload.reason);
  const evidenceRef = requiredText(payload.evidenceRef);
  const original = requiredText(payload.originalDeliveryId);
  const reference = requiredText(payload.bankTransferRef).toUpperCase();
  const disbursement = requiredText(payload.disbursementNumber);
  const grossAmount = amount(requiredText(payload.grossApprovedAmount));
  const feeAmount = amount(requiredText(payload.clearingFeeAmount));
  const netAmount = amount(requiredText(payload.netPayableAmount));
  if (
    payload.currency !== 'LYD' ||
    !isUUID(correctionNumber, '4') ||
    reason.length < 10 ||
    requiredText(deliveryId) === original ||
    !Money.isPositive(netAmount) ||
    !Money.eq(netAmount, Money.subtractDecimal(grossAmount, feeAmount))
  )
    throw new BadRequestException('بيانات التصحيح أو معادلة الصافي غير صالحة');

  return prisma.$transaction(async (tx) => {
    const [batch] = await tx.$queryRaw<
      Array<{ id: number; hospitalId: number; eraTransactionId: number | null }>
    >`
      SELECT id,"hospitalId","eraTransactionId" FROM "ClaimBatch" WHERE "batchNumber"=${externalBatchId} FOR UPDATE`;
    if (!batch?.eraTransactionId)
      throw new ServiceUnavailableException('بانتظار قرار الدفعة');
    const batchId = batch.id;
    await tx.$queryRaw`SELECT id FROM "ERATransaction" WHERE id=${batch.eraTransactionId} FOR UPDATE`;
    const receipt = await tx.nationalSettlementReceipt.findUnique({
      where: { batchId },
      include: {
        corrections: { orderBy: { revision: 'desc' }, take: 1 },
        reviews: {
          where: { action: 'POST_CLOSING' },
          include: { correction: true },
          orderBy: { id: 'desc' },
          take: 1,
        },
      },
    });
    if (!receipt)
      throw new ServiceUnavailableException('بانتظار الإشعار الأصلي');
    if (
      receipt.deliveryId !== original ||
      receipt.bankReference !== reference ||
      receipt.disbursementNumber !== disbursement
    )
      throw new ConflictException('هوية الحوالة لا تطابق الإشعار الأصلي');
    const latest = receipt.corrections[0];
    const prior = await tx.nationalSettlementCorrection.findFirst({
      where: { batchId, correctionNumber },
    });
    if (prior) {
      if (
        prior.previousCorrectionNumber !== previousCorrectionNumber ||
        prior.deliveryId !== deliveryId ||
        prior.correctionNumber !== correctionNumber ||
        prior.reason !== reason ||
        prior.evidenceRef !== evidenceRef ||
        !Money.eq(prior.grossAmount, grossAmount) ||
        !Money.eq(prior.feeAmount, feeAmount) ||
        !Money.eq(prior.netAmount, netAmount)
      )
        throw new ConflictException('يوجد إشعار تصحيح مختلف لهذه الحوالة');
      return {
        ok: true,
        acknowledged: true,
        alreadyProcessed: true,
        correctionId: prior.id,
        status: receipt.status,
      };
    }
    if ((latest?.correctionNumber ?? null) !== previousCorrectionNumber) {
      if (
        previousCorrectionNumber &&
        !(await tx.nationalSettlementCorrection.findFirst({
          where: { batchId, correctionNumber: previousCorrectionNumber },
        }))
      )
        throw new ServiceUnavailableException('الإصدار السابق لم يصل بعد');
      throw new ConflictException('مرجع الإصدار السابق غير صالح');
    }
    const revision = (latest?.revision ?? 0) + 1;
    const baseline = receipt.reviews[0]?.correction ?? receipt;
    if (
      Money.eq(baseline.grossAmount, grossAmount) &&
      Money.eq(baseline.feeAmount, feeAmount)
    )
      throw new BadRequestException('لا يوجد فرق في المبالغ');
    const data = {
      batchId,
      revision,
      previousCorrectionNumber,
      deliveryId,
      correctionNumber,
      reason,
      evidenceRef,
      grossAmount,
      feeAmount,
      netAmount,
      originalGross: baseline.grossAmount,
      originalFee: baseline.feeAmount,
      originalNet: baseline.netAmount,
    };
    const created = await tx.nationalSettlementCorrection.createMany({
      data: [data],
      skipDuplicates: true,
    });
    if (!created.count) throw new ConflictException('معرف التصحيح مستخدم');
    const correction = await tx.nationalSettlementCorrection.findUniqueOrThrow({
      where: { correctionNumber },
    });
    await tx.nationalSettlementReceipt.update({
      where: { batchId },
      data: { status: 'DISCREPANCY' },
    });
    await appendChainedAuditInTransaction(tx, {
      hospitalId: batch.hospitalId,
      userId: null,
      clientName: 'NCHIC',
      entity: 'ClaimBatch',
      entityId: batchId,
      action: 'INGEST_SETTLEMENT_CORRECTION',
      details: {
        originalDeliveryId: original,
        deliveryId,
        correctionId: correction.id,
        correctionNumber,
        grossAmount,
        feeAmount,
        netAmount,
      },
    });
    return {
      ok: true,
      acknowledged: true,
      alreadyProcessed: false,
      correctionId: correction.id,
      status: 'DISCREPANCY',
    };
  });
}

export async function receiveNationalSettlement(
  prisma: PrismaService,
  deliveryId: string,
  payload: Record<string, unknown>,
) {
  const externalBatchId = requiredText(payload.externalBatchId);
  const valueDate = requiredText(payload.valueDate);
  if (
    !isISO8601(valueDate, { strict: true }) ||
    (payload.currency ?? 'LYD') !== 'LYD'
  ) {
    throw new BadRequestException('تاريخ الحوالة أو عملتها غير صالح');
  }
  const netAmount = amount(payload.netPayableAmount);
  const feeAmount = amount(payload.clearingFeeAmount ?? '0');
  const grossAmount = amount(payload.grossApprovedAmount ?? netAmount);
  if (
    !Money.isPositive(grossAmount) ||
    !Money.eq(
      netAmount,
      Money.maxDecimal(0, Money.subtractDecimal(grossAmount, feeAmount)),
    )
  ) {
    throw new BadRequestException(
      'صافي الحوالة لا يطابق المبلغ المعتمد والرسوم',
    );
  }
  const data = {
    deliveryId: requiredText(deliveryId),
    disbursementNumber: requiredText(payload.disbursementNumber),
    bankReference: requiredText(payload.bankTransferRef).toUpperCase(),
    paymentChannel: requiredText(payload.paymentChannel ?? 'BANK_TRANSFER'),
    valueDate: new Date(valueDate),
    grossAmount,
    feeAmount,
    netAmount,
  };
  return prisma.$transaction(async (tx) => {
    const [batch] = await tx.$queryRaw<
      Array<{
        id: number;
        hospitalId: number;
        providerId: number;
        eraTransactionId: number | null;
      }>
    >`SELECT id, "hospitalId", "providerId", "eraTransactionId" FROM "ClaimBatch"
        WHERE "batchNumber" = ${externalBatchId} FOR UPDATE`;
    if (!batch)
      throw new ServiceUnavailableException('دفعة الحوالة غير متاحة بعد');
    const batchId = batch.id;
    // The payer can finalize and transfer before its appeal callback reaches us.
    // Leave the transfer retryable until the remittance reflects every decision.
    if (
      await tx.nationalClaimAppeal.findFirst({
        where: {
          decidedAt: null,
          claim: { batchId, hospitalId: batch.hospitalId },
        },
        select: { requestId: true },
      })
    )
      throw new ServiceUnavailableException(
        'بانتظار استلام قرار الطعن قبل ربط الحوالة',
      );
    if (batch.eraTransactionId) {
      await tx.$queryRaw`SELECT id FROM "ERATransaction" WHERE id = ${batch.eraTransactionId} FOR UPDATE`;
    }
    const inserted = await tx.nationalSettlementReceipt.createMany({
      data: [{ ...data, batchId }],
      skipDuplicates: true,
    });
    const receipt = await tx.nationalSettlementReceipt.findUnique({
      where: { batchId },
      include: { corrections: { orderBy: { revision: 'asc' }, take: 1 } },
    });
    if (
      !receipt ||
      receipt.deliveryId !== data.deliveryId ||
      receipt.disbursementNumber !== data.disbursementNumber ||
      receipt.bankReference !== data.bankReference ||
      receipt.paymentChannel !== data.paymentChannel ||
      receipt.valueDate.getTime() !== data.valueDate.getTime() ||
      !Money.eq(
        receipt.corrections?.[0]?.originalGross ?? receipt.grossAmount,
        grossAmount,
      ) ||
      !Money.eq(
        receipt.corrections?.[0]?.originalFee ?? receipt.feeAmount,
        feeAmount,
      ) ||
      !Money.eq(
        receipt.corrections?.[0]?.originalNet ?? receipt.netAmount,
        netAmount,
      )
    ) {
      throw new ConflictException('الحوالة تتعارض مع إشعار محفوظ مسبقًا');
    }
    let status = receipt.status;
    if (inserted.count) {
      await appendChainedAuditInTransaction(tx, {
        hospitalId: batch.hospitalId,
        userId: null,
        clientName: 'NCHIC',
        entity: 'ClaimBatch',
        entityId: batchId,
        action: 'INGEST_CLEARINGHOUSE_BATCH_SETTLED_WEBHOOK',
        details: { ...data, valueDate: data.valueDate.toISOString() },
      });
      if (batch.eraTransactionId) {
        const era = await tx.eRATransaction.findFirstOrThrow({
          where: {
            id: batch.eraTransactionId,
            hospitalId: batch.hospitalId,
            insuranceProviderId: batch.providerId,
          },
        });
        status = await linkNationalSettlement(tx, receipt, era);
      }
    }
    return {
      ok: true,
      acknowledged: true,
      matched: true,
      alreadyProcessed: !inserted.count,
      batchId,
      status,
      eraUpdated: status === 'LINKED',
      bankTransferRef: receipt.bankReference,
      disbursementNumber: receipt.disbursementNumber,
      deliveryId,
      receivedAt: receipt.receivedAt.toISOString(),
    };
  });
}
