import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { Money } from '../common/utils/money.util';
import { ensureUnusedRefundBankReference } from '../insurance/refund-bank-reference';
import { PrismaService } from '../prisma/prisma.service';
import { reviewClaimReceiptRefund } from './claim-receipt-refund';
import { requireStatementAccount } from './clearing-bank';

export type AllocationInput = {
  requestId: string;
  refundIds: number[];
  note: string;
  confirmed: boolean;
};

export async function allocationCandidates(
  db: PrismaService,
  hospitalId: number,
  userId: number,
  lineId: number,
) {
  const line = await db.bankStatementLine.findFirst({
    where: { hospitalId, id: lineId, direction: 'DEBIT', status: 'UNMATCHED' },
  });
  if (!line) throw new NotFoundException('حركة الخصم غير متاحة للمطابقة');
  // Filter by the actual receiving journal, including deposits net of fees.
  const rows = await db.$queryRaw<
    Array<{
      id: number;
      receiptId: number;
      claimNumber: string;
      providerId: number;
      providerName: string;
      amount: string;
      reason: string;
    }>
  >`
    SELECT f.id, r.id AS "receiptId", c."claimNumber", b."providerId", p.name AS "providerName",
           f.amount::text AS amount, f.reason
    FROM "ClaimReceiptRefund" f
    JOIN "ClaimReceipt" r ON r.id=f."receiptId" AND r."hospitalId"=f."hospitalId"
    JOIN "Claim" c ON c.id=r."claimId" AND c."hospitalId"=f."hospitalId"
    JOIN "ClaimBatch" b ON b.id=c."batchId" AND b."hospitalId"=f."hospitalId" AND b.status='CLOSED'
    JOIN "InsuranceProvider" p ON p.id=b."providerId" AND p."hospitalId"=f."hospitalId"
    JOIN "ERALineItem" i ON i."receiptId"=r.id AND i."claimId"=c.id AND (i."eraId"=b."eraTransactionId"
      OR EXISTS (SELECT 1 FROM "NationalAppealSupplement" s JOIN "NationalClaimAppeal" a ON a."requestId"=s."requestId"
        WHERE s."eraId"=i."eraId" AND a."claimId"=c.id))
    JOIN "ERATransaction" e ON e.id=i."eraId" AND e."hospitalId"=f."hospitalId" AND e.status='RECONCILED'
    LEFT JOIN "NationalSettlementReceipt" n ON n."batchId"=b.id
    LEFT JOIN "GatewayClearingFeeEntry" g ON g."claimBatchId"=b.id AND g."hospitalId"=f."hospitalId"
    WHERE f."hospitalId"=${hospitalId} AND f.status='PENDING' AND f."requestedById"<>${userId}
      AND NOT EXISTS (SELECT 1 FROM "SupplementReversal" v WHERE v."refundId"=f.id)
      AND f.amount<${line.amount} AND (n.status IS NULL OR n.status='LINKED')
      AND EXISTS (SELECT 1 FROM "AccountingEntry" j JOIN "AccountingEntryLine" l ON l."entryId"=j.id
        WHERE j."hospitalId"=f."hospitalId" AND l."accountId"=${line.ledgerAccountId} AND l.debit>0
          AND CASE WHEN i."eraId"=b."eraTransactionId" AND n."feeAmount">0 THEN j.id=g."settlementEntryId"
                   ELSE j."postingKey"=concat('claim-receipt:',f."hospitalId",':',r.id) END)
    ORDER BY b."providerId", f.id`;
  return rows;
}

export function allocateRefundDebit(
  db: PrismaService,
  hospitalId: number,
  userId: number,
  lineId: number,
  input: AllocationInput,
) {
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (
    !isUUID(input.requestId, '4') ||
    input.confirmed !== true ||
    note.length < 5 ||
    note.length > 1000 ||
    !Array.isArray(input.refundIds) ||
    input.refundIds.length < 2 ||
    input.refundIds.length > 50 ||
    input.refundIds.some((id) => !Number.isSafeInteger(id) || id < 1) ||
    new Set(input.refundIds).size !== input.refundIds.length
  )
    throw new BadRequestException(
      'يلزم اختيار طلبات رد مختلفة وتأكيد التوزيع وسببه',
    );
  const ids = [...input.refundIds].sort((a, b) => a - b);
  const key = `refund-allocation:${hospitalId}:${input.requestId.toLowerCase()}`;
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27010, ${hospitalId}::integer)`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27007, ${hospitalId}::integer)`;
      await tx.$queryRaw`SELECT id FROM "BankStatementLine" WHERE id=${lineId} AND "hospitalId"=${hospitalId} FOR UPDATE`;
      const line = await tx.bankStatementLine.findFirst({
        where: { hospitalId, id: lineId, direction: 'DEBIT' },
        include: {
          matchedRefunds: {
            select: { id: true, reviewNote: true },
            orderBy: { id: 'asc' },
          },
        },
      });
      if (
        !line ||
        !(await tx.user.findFirst({
          where: { id: userId, hospitalId, isActive: true, isDeleted: false },
          select: { id: true },
        }))
      )
        throw new NotFoundException(
          'حركة الخصم أو المستخدم غير متاح ضمن المنشأة',
        );
      const result = {
        lineId,
        refundIds: ids,
        amount: Money.toDbString(line.amount),
        status: 'MATCHED',
      };
      if (line.status === 'MATCHED') {
        if (
          line.matchRequestKey === key &&
          line.matchedById === userId &&
          line.matchedRefunds.length === ids.length &&
          line.matchedRefunds.every(
            (f, i) => f.id === ids[i] && f.reviewNote === note,
          )
        )
          return result;
        throw new ConflictException('حركة البنك مطابقة مسبقًا لطلب مختلف');
      }
      if (
        await tx.bankStatementLine.findUnique({
          where: { matchRequestKey: key },
        })
      )
        throw new ConflictException('معرّف التوزيع مستخدم لحركة أخرى');
      await requireStatementAccount(tx, hospitalId, line.ledgerAccountId, line);
      await ensureUnusedRefundBankReference(tx, hospitalId, line.bankReference);
      if (
        await tx.gatewayClearingFeeEntry.count({
          where: { hospitalId, settlementBankReference: line.bankReference },
        })
      )
        throw new ConflictException('مرجع الخصم مستخدم لسداد رسوم');
      const refunds = await tx.claimReceiptRefund.findMany({
        where: {
          hospitalId,
          id: { in: ids },
          receipt: { hospitalId, claim: { hospitalId } },
        },
        include: {
          receipt: {
            select: {
              claim: {
                select: {
                  invoiceId: true,
                  batch: { select: { providerId: true } },
                },
              },
            },
          },
        },
        orderBy: { id: 'asc' },
      });
      if (refunds.length !== ids.length)
        throw new NotFoundException('طلب رد غير متاح ضمن المنشأة');
      if (refunds.some((f) => f.requestedById === userId))
        throw new ForbiddenException('لا يمكن اعتماد طلب رد أنشأته بنفسك');
      const providerId = refunds[0].receipt.claim.batch?.providerId;
      if (
        !providerId ||
        refunds.some(
          (f) =>
            f.status !== 'PENDING' ||
            f.receipt.claim.batch?.providerId !== providerId,
        ) ||
        new Set(refunds.map((f) => f.receiptId)).size !== ids.length
      )
        throw new ConflictException(
          'يلزم اختيار طلبات معلقة لإيصالات مختلفة لضامن واحد',
        );
      if (
        !Money.eq(
          Money.sumDecimal(...refunds.map((f) => f.amount)),
          line.amount,
        )
      )
        throw new BadRequestException(
          'إجمالي طلبات الرد لا يساوي مبلغ حركة الخصم',
        );
      for (const f of refunds) {
        await reviewClaimReceiptRefund(
          tx,
          { hospitalId, userId, invoiceId: f.receipt.claim.invoiceId },
          f.id,
          {
            decision: 'POST',
            confirmed: true,
            note,
            bankReference: line.bankReference,
          },
          { lineId, ledgerAccountId: line.ledgerAccountId, providerId },
        );
      }
      await tx.bankStatementLine.update({
        where: { id: lineId, hospitalId, status: 'UNMATCHED' },
        data: {
          status: 'MATCHED',
          matchRequestKey: key,
          matchedAt: new Date(),
          matchedById: userId,
        },
      });
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        entity: 'BankStatementLine',
        entityId: lineId,
        action: 'ALLOCATE_REFUND_DEBIT',
        details: {
          providerId,
          requestId: input.requestId,
          total: result.amount,
          allocations: refunds.map((f) => ({
            refundId: f.id,
            receiptId: f.receiptId,
            amount: Money.toDbString(f.amount),
          })),
        },
      });
      return result;
    },
    { maxWait: 10000, timeout: 60000 },
  );
}
