import { ConflictException } from '@nestjs/common';
import {
  Prisma,
  NationalSettlementCorrection,
  NationalSettlementReceipt,
  ERATransaction,
} from '@prisma/client';
import { financialPeriod } from '../accounting/financial-posting';
import { Money } from '../common/utils/money.util';

// Reverse the accrual only. The historical cash, receipts and bank match never change.
export async function postClosedFee(
  tx: Prisma.TransactionClient,
  actorId: number,
  era: ERATransaction,
  receipt: NationalSettlementReceipt,
  notice: NationalSettlementCorrection,
) {
  const { hospitalId } = era;
  const { batchId } = receipt;
  if (
    era.status !== 'RECONCILED' ||
    !era.reconciledAt ||
    !era.postingRequestKey ||
    era.bankReference !== receipt.bankReference ||
    !Money.eq(era.totalPaid, notice.grossAmount) ||
    !Money.eq(era.totalPaid, receipt.grossAmount) ||
    !Money.isPositive(notice.feeAmount) ||
    !Money.isPositive(receipt.feeAmount) ||
    Money.eq(notice.feeAmount, notice.originalFee)
  )
    throw new ConflictException(
      'التصحيح بعد الإقفال يقتصر على تعديل رسم محتجز موجب دون تغيير قرار المطالبات',
    );
  const fee = await tx.gatewayClearingFeeEntry.findFirst({
    where: {
      hospitalId,
      claimBatchId: batchId,
      eraTransactionId: era.id,
      status: 'SETTLED',
      settlementBankReference: receipt.bankReference,
    },
    include: {
      expenseAccount: true,
      payableAccount: true,
      settlementEntry: true,
    },
  });
  const bank = await tx.bankStatementLine.findFirst({
    where: {
      hospitalId,
      matchedEraId: era.id,
      status: 'MATCHED',
      direction: 'CREDIT',
      bankReference: receipt.bankReference,
      amount: receipt.netAmount,
    },
  });
  if (
    !fee ||
    !bank ||
    fee.settlementRequestKey !== `withheld:${hospitalId}:${bank.id}` ||
    fee.settlementEntry?.postingKey !==
      `gateway-clearing-fee-settlement:${hospitalId}:${fee.id}` ||
    !Money.eq(fee.totalFeeAmount, receipt.feeAmount) ||
    !Money.eq(fee.adjudicatedAmount, era.totalPaid) ||
    fee.expenseAccount.type !== 'EXPENSE' ||
    fee.payableAccount.type !== 'LIABILITY' ||
    [fee.expenseAccount, fee.payableAccount].some(
      (a) => !a.isActive || a.hospitalId !== hospitalId,
    )
  )
    throw new ConflictException(
      'تعذر التحقق من قيد الرسوم وحركة البنك الأصلية',
    );
  const prior = await tx.nationalSettlementReview.findFirst({
    where: { batchId, action: 'POST_CLOSING' },
    orderBy: { id: 'desc' },
  });
  const sourceId = prior?.replacementEntryId ?? fee.accrualEntryId;
  const source = await tx.accountingEntry.findFirst({
    where: { hospitalId, id: sourceId },
    include: { lines: true },
  });
  if (
    !source ||
    source.postingKey !==
      (prior
        ? `gateway-clearing-fee:replace:${prior.correctionId}`
        : `gateway-clearing-fee:${hospitalId}:${batchId}`) ||
    source.lines.length !== 2 ||
    !source.lines.some(
      (l) =>
        l.accountId === fee.expenseAccountId &&
        Money.eq(l.debit, notice.originalFee) &&
        Money.isZero(l.credit),
    ) ||
    !source.lines.some(
      (l) =>
        l.accountId === fee.payableAccountId &&
        Money.eq(l.credit, notice.originalFee) &&
        Money.isZero(l.debit),
    ) ||
    (await tx.accountingEntry.count({
      where: { hospitalId, sourceModule: 'JOURNAL_REVERSAL', sourceId },
    }))
  )
    throw new ConflictException('قيد الاستحقاق السابق لا يطابق أساس التصحيح');
  const entryDate = new Date();
  const { financialYear, period } = await financialPeriod(
    tx,
    hospitalId,
    entryDate,
  );
  const common = {
    hospitalId,
    entryDate,
    financialYearId: financialYear.id,
    financialPeriodId: period.id,
    createdById: actorId,
    sourceModule: 'BILLING' as const,
  };
  const reversal = await tx.accountingEntry.create({
    data: {
      ...common,
      sourceId,
      postingKey: `gateway-clearing-fee:reverse:${notice.id}`,
      description: `عكس استحقاق رسوم المقاصة رقم ${sourceId} للإشعار ${notice.correctionNumber}`,
      lines: {
        create: source.lines.map((l) => ({
          accountId: l.accountId,
          debit: l.credit,
          credit: l.debit,
        })),
      },
    },
  });
  const amount = Money.toDbString(notice.feeAmount);
  const replacement = await tx.accountingEntry.create({
    data: {
      ...common,
      sourceId: batchId,
      postingKey: `gateway-clearing-fee:replace:${notice.id}`,
      description: `استحقاق رسوم المقاصة المصحح للإشعار ${notice.correctionNumber}`,
      lines: {
        create: [
          { accountId: fee.expenseAccountId, debit: amount, credit: '0.000' },
          { accountId: fee.payableAccountId, debit: '0.000', credit: amount },
        ],
      },
    },
  });
  return { reversalEntryId: reversal.id, replacementEntryId: replacement.id };
}
