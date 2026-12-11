import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { Money } from '../common/utils/money.util';
import { PrismaService } from '../prisma/prisma.service';
import { mappedAccount } from '../purchases/purchase-return-posting';
import { postClosedFee } from './closed-settlement';
import { requireStatementAccount } from './clearing-bank';

export type ReviewInput = {
  action:
    | 'ESCALATE'
    | 'RETURN'
    | 'LINK_REFERENCE'
    | 'APPLY_CORRECTION'
    | 'POST_CLOSING';
  correctionId?: number;
  previousId: number;
  requestId: string;
  note: string;
  confirmed: boolean;
};

export function reviewSettlement(
  db: PrismaService,
  hospitalId: number,
  actorId: number,
  batchId: number,
  input: ReviewInput,
) {
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (
    input.confirmed !== true ||
    !isUUID(input.requestId, '4') ||
    !Number.isSafeInteger(input.previousId) ||
    input.previousId < 0 ||
    ![
      'ESCALATE',
      'RETURN',
      'LINK_REFERENCE',
      'APPLY_CORRECTION',
      'POST_CLOSING',
    ].includes(input.action) ||
    note.length < 10 ||
    note.length > 500
  ) {
    throw new BadRequestException('يلزم قرار مؤكد وسبب موثق من 10 إلى 500 حرف');
  }
  const { action, previousId } = input;
  const correctionId = input.correctionId ?? null;
  const requestId = input.requestId.toLowerCase();
  return db.$transaction(
    async (tx) => {
      // Same lock order as statement matching and fee accrual.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27010, ${hospitalId}::integer)`;
      const [batch] = await tx.$queryRaw<
        Array<{ eraTransactionId: number | null; providerId: number }>
      >`
      SELECT "eraTransactionId","providerId" FROM "ClaimBatch"
      WHERE id = ${batchId} AND "hospitalId" = ${hospitalId} FOR UPDATE`;
      if (
        !batch?.eraTransactionId ||
        !(await tx.user.findFirst({
          where: { id: actorId, hospitalId, isActive: true, isDeleted: false },
          select: { id: true },
        }))
      )
        throw new NotFoundException('الدفعة أو المستخدم غير متاح ضمن المنشأة');
      const prior = await tx.nationalSettlementReview.findUnique({
        where: { batchId_requestId: { batchId, requestId } },
      });
      if (prior) {
        if (
          prior.correctionId !== correctionId ||
          prior.actorId !== actorId ||
          prior.action !== action ||
          prior.previousId !== previousId ||
          prior.note !== note
        )
          throw new ConflictException('معرف الطلب مستخدم لقرار آخر');
        return prior;
      }
      await tx.$queryRaw`SELECT id FROM "ERATransaction" WHERE id = ${batch.eraTransactionId} AND "hospitalId" = ${hospitalId} FOR UPDATE`;
      const era = await tx.eRATransaction.findFirst({
        where: {
          id: batch.eraTransactionId,
          hospitalId,
          insuranceProviderId: batch.providerId,
        },
      });
      const receipt = await tx.nationalSettlementReceipt.findUnique({
        where: { batchId },
        include: {
          corrections: { orderBy: { revision: 'desc' }, take: 1 },
          reviews: { orderBy: { id: 'desc' }, take: 1 },
        },
      });
      if (!era || receipt?.status !== 'DISCREPANCY')
        throw new ConflictException('لا يوجد فرق مفتوح لهذه الدفعة');
      const last = receipt.reviews[0];
      const correction = receipt.corrections[0];
      if (
        (correction?.id ?? null) !== correctionId ||
        ((action === 'APPLY_CORRECTION' || action === 'POST_CLOSING') &&
          !correction) ||
        (action === 'LINK_REFERENCE' && correction)
      )
        throw new ConflictException('أعد تحميل إشعار التصحيح قبل المراجعة');
      const amounts = correction ?? receipt;
      const approving =
        action === 'LINK_REFERENCE' || action === 'APPLY_CORRECTION';
      if (
        (last?.id ?? 0) !== previousId ||
        (action === 'ESCALATE') ===
          (last?.action === 'ESCALATE' && last.correctionId === correctionId)
      )
        throw new ConflictException('تغيرت مرحلة المراجعة، أعد تحميل الدفعة');
      if (action !== 'ESCALATE' && last.actorId === actorId)
        throw new ForbiddenException('يلزم موظف آخر لمراجعة الإحالة');

      let bankLineId: number | null = null;
      if (approving) {
        const fee = await tx.gatewayClearingFeeEntry.findUnique({
          where: { claimBatchId: batchId },
        });
        if (
          era.status !== 'PROCESSING' ||
          era.postingRequestKey ||
          era.reconciledAt ||
          last.eraReference !== era.bankReference ||
          (correction
            ? !!era.bankReference &&
              era.bankReference.toUpperCase() !== receipt.bankReference
            : !era.bankReference ||
              era.bankReference.toUpperCase() === receipt.bankReference) ||
          (era.checkNumber && era.checkNumber !== receipt.disbursementNumber) ||
          !Money.eq(era.totalPaid, amounts.grossAmount) ||
          !Money.isPositive(amounts.netAmount) ||
          (Money.isPositive(amounts.feeAmount) &&
            fee &&
            (fee.status !== 'ACCRUED' ||
              !Money.eq(fee.totalFeeAmount, amounts.feeAmount)))
        ) {
          throw new ConflictException(
            'يلزم تطابق القرار والرسوم ومرجع التصحيح قبل الترحيل',
          );
        }
        const bank = await mappedAccount(tx, hospitalId, 'BANK_MAIN');
        const line = await tx.bankStatementLine.findFirst({
          where: {
            hospitalId,
            ledgerAccountId: bank.id,
            direction: 'CREDIT',
            status: 'UNMATCHED',
            bankReference: receipt.bankReference,
            amount: amounts.netAmount,
            settlementReviews: { none: {} },
          },
        });
        if (
          !line ||
          (await tx.eRATransaction.findFirst({
            where: {
              hospitalId,
              bankReference: receipt.bankReference,
              id: { not: era.id },
            },
          }))
        )
          throw new ConflictException(
            'يلزم إيداع مطابق غير مستخدم في كشف البنك',
          );
        await requireStatementAccount(tx, hospitalId, bank.id, line);
        bankLineId = line.id;
      }
      const journals =
        action === 'POST_CLOSING' && correction
          ? await postClosedFee(tx, actorId, era, receipt, correction)
          : {};
      const decision = await tx.nationalSettlementReview.create({
        data: {
          batchId,
          actorId,
          ...journals,
          requestId,
          correctionId,
          previousId,
          action,
          note,
          eraReference: era.bankReference,
          bankLineId,
        },
      });
      if (correction && action !== 'ESCALATE')
        await tx.settlementResultDelivery.create({
          data: { reviewId: decision.id },
        });
      if (action === 'POST_CLOSING')
        await tx.nationalSettlementReceipt.update({
          where: { batchId },
          data: { status: 'LINKED' },
        });
      if (approving) {
        await tx.eRATransaction.update({
          where: { id: era.id },
          data: {
            bankReference: receipt.bankReference,
            ...(correction && {
              checkNumber: receipt.disbursementNumber,
              paymentDate: receipt.valueDate,
            }),
          },
        });
        await tx.nationalSettlementReceipt.update({
          where: { batchId },
          data: {
            status: 'LINKED',
            ...(correction
              ? {
                  grossAmount: correction.grossAmount,
                  feeAmount: correction.feeAmount,
                  netAmount: correction.netAmount,
                }
              : {}),
          },
        });
      }
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId: actorId,
        entity: 'ClaimBatch',
        entityId: batchId,
        action: 'REVIEW_NATIONAL_SETTLEMENT',
        details: {
          decisionId: decision.id,
          ...journals,
          correctionId,
          action,
          previousId,
          eraId: era.id,
          bankLineId,
          deliveryId: receipt.deliveryId,
          oldReference: era.bankReference,
          transferReference: receipt.bankReference,
          oldCheckNumber: era.checkNumber,
          oldPaymentDate: era.paymentDate?.toISOString() ?? null,
        },
      });
      return decision;
    },
    { maxWait: 10000, timeout: 30000 },
  );
}
