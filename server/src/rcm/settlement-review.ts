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
import { requireStatementAccount } from './clearing-bank';

export type ReviewInput = {
  action: 'ESCALATE' | 'RETURN' | 'LINK_REFERENCE';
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
    !['ESCALATE', 'RETURN', 'LINK_REFERENCE'].includes(input.action) ||
    note.length < 10 ||
    note.length > 500
  ) {
    throw new BadRequestException('يلزم قرار مؤكد وسبب موثق من 10 إلى 500 حرف');
  }
  const { action, previousId } = input;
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
        include: { reviews: { orderBy: { id: 'desc' }, take: 1 } },
      });
      if (!era || receipt?.status !== 'DISCREPANCY')
        throw new ConflictException('لا يوجد فرق مفتوح لهذه الدفعة');
      const last = receipt.reviews[0];
      if (
        (last?.id ?? 0) !== previousId ||
        (action === 'ESCALATE') === (last?.action === 'ESCALATE')
      )
        throw new ConflictException('تغيرت مرحلة المراجعة، أعد تحميل الدفعة');
      if (action !== 'ESCALATE' && last.actorId === actorId)
        throw new ForbiddenException('يلزم موظف آخر لمراجعة الإحالة');

      let bankLineId: number | null = null;
      if (action === 'LINK_REFERENCE') {
        const fee = await tx.gatewayClearingFeeEntry.findUnique({
          where: { claimBatchId: batchId },
        });
        if (
          era.status !== 'PROCESSING' ||
          era.postingRequestKey ||
          era.reconciledAt ||
          !era.bankReference ||
          last.eraReference !== era.bankReference ||
          era.bankReference.toUpperCase() === receipt.bankReference ||
          (era.checkNumber && era.checkNumber !== receipt.disbursementNumber) ||
          !Money.eq(era.totalPaid, receipt.grossAmount) ||
          !Money.isPositive(receipt.netAmount) ||
          (Money.isPositive(receipt.feeAmount) &&
            fee &&
            (fee.status !== 'ACCRUED' ||
              !Money.eq(fee.totalFeeAmount, receipt.feeAmount)))
        ) {
          throw new ConflictException(
            'التصحيح متاح لاختلاف المرجع البنكي وحده قبل الترحيل',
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
            amount: receipt.netAmount,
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
      const decision = await tx.nationalSettlementReview.create({
        data: {
          batchId,
          actorId,
          requestId,
          previousId,
          action,
          note,
          eraReference: era.bankReference,
          bankLineId,
        },
      });
      if (action === 'LINK_REFERENCE') {
        await tx.eRATransaction.update({
          where: { id: era.id },
          data: { bankReference: receipt.bankReference },
        });
        await tx.nationalSettlementReceipt.update({
          where: { batchId },
          data: { status: 'LINKED' },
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
