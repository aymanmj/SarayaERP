import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Money } from '../common/utils/money.util';

// Call inside the posting transaction, under the hospital claims lock.
export async function queueSupplementResult(
  tx: Prisma.TransactionClient,
  supplementId: string,
  action: 'MATCHED' | 'REVERSED' | 'REFUNDED',
  amount: Prisma.Decimal,
) {
  const last = await tx.supplementResultDelivery.findFirst({
    where: { supplementId },
    orderBy: { sequence: 'desc' },
  });
  await tx.supplementResultDelivery.create({
    data: { supplementId, sequence: (last?.sequence ?? 0) + 1, action, amount },
  });
}

export async function supplementalReceipt(
  tx: Prisma.TransactionClient,
  receipt: {
    id: number;
    hospitalId: number;
    claimId: number;
    amount: Prisma.Decimal;
  },
  batchId: number,
  providerId: number,
  bankId: number,
) {
  const item = await tx.eRALineItem.findUnique({
    where: { receiptId: receipt.id },
    include: {
      era: {
        include: {
          supplement: {
            include: { appeal: { include: { originalSettlement: true } } },
          },
          matchedBankStatementLines: { orderBy: { id: 'asc' } },
        },
      },
    },
  });
  const era = item?.era;
  if (!item || !era?.supplement) return null;
  const { supplement, matchedBankStatementLines: lines } = era;
  const { appeal } = supplement;
  if (
    era.status !== 'RECONCILED' ||
    !era.postingRequestKey ||
    !era.reconciledAt ||
    !era.reconciledById ||
    item.claimId !== receipt.claimId ||
    era.hospitalId !== receipt.hospitalId ||
    era.insuranceProviderId !== providerId ||
    appeal.claimId !== receipt.claimId ||
    appeal.originalSettlement?.batchId !== batchId ||
    appeal.originalSettlement.status !== 'LINKED' ||
    !Money.eq(supplement.amount, receipt.amount) ||
    !Money.eq(
      Money.sumDecimal(...lines.map((line) => line.amount)),
      receipt.amount,
    ) ||
    !lines.some((line) => line.bankReference === supplement.bankReference) ||
    lines.some(
      (line) =>
        line.hospitalId !== receipt.hospitalId ||
        line.ledgerAccountId !== bankId ||
        line.bankAccountId !== lines[0].bankAccountId ||
        line.status !== 'MATCHED' ||
        line.direction !== 'CREDIT' ||
        line.matchedById !== era.reconciledById ||
        !line.matchRequestKey ||
        !line.matchedAt,
    )
  )
    throw new ConflictException('تعذر التحقق من مطابقة الحوالة التكميلية');
  return {
    appeal,
    eraId: era.id,
    itemId: item.id,
    snapshot: {
      supplementId: supplement.requestId,
      postingKey: era.postingRequestKey,
      matchedAt: era.reconciledAt,
      matchedById: era.reconciledById,
      matches: lines.map((line) => ({
        id: line.id,
        key: line.matchRequestKey!,
        reference: line.bankReference,
        amount: Money.toDbString(line.amount),
        matchedAt: line.matchedAt!.toISOString(),
      })),
    },
  };
}

export async function releaseSupplement(
  tx: Prisma.TransactionClient,
  current: NonNullable<Awaited<ReturnType<typeof supplementalReceipt>>>,
  receiptId: number,
) {
  const { eraId, itemId, snapshot } = current;
  const released = await tx.bankStatementLine.updateMany({
    where: {
      matchedEraId: eraId,
      status: 'MATCHED',
      matchRequestKey: { in: snapshot.matches.map((m) => m.key) },
    },
    data: {
      status: 'UNMATCHED',
      matchedEraId: null,
      matchRequestKey: null,
      matchedById: null,
      matchedAt: null,
    },
  });
  if (released.count !== snapshot.matches.length)
    throw new ConflictException('تغيرت حركات الحوالة التكميلية');
  await tx.eRATransaction.update({
    where: { id: eraId, postingRequestKey: snapshot.postingKey },
    data: {
      status: 'PROCESSING',
      postingRequestKey: null,
      reconciledAt: null,
      reconciledById: null,
    },
  });
  await tx.eRALineItem.update({
    where: { id: itemId, receiptId },
    data: { receiptId: null },
  });
}
