import { ConflictException } from '@nestjs/common';
import { NationalSettlementReceipt, Prisma } from '@prisma/client';
import { financialPeriod } from '../accounting/financial-posting';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { Money } from '../common/utils/money.util';
import { mappedAccount } from '../purchases/purchase-return-posting';

// Called only inside bank reconciliation, with the statement and ERA locked.
// Individual receipts debit the transit account in the same transaction.
export async function postWithheldFee(
  tx: Prisma.TransactionClient,
  hospitalId: number,
  userId: number,
  eraId: number,
  lineId: number,
  receipt: NationalSettlementReceipt,
) {
  const line = await tx.bankStatementLine.findFirst({
    where: {
      id: lineId,
      hospitalId,
      status: 'UNMATCHED',
      direction: 'CREDIT',
      bankReference: receipt.bankReference,
    },
  });
  const fee = await tx.gatewayClearingFeeEntry.findFirst({
    where: {
      hospitalId,
      claimBatchId: receipt.batchId,
      eraTransactionId: eraId,
      status: 'ACCRUED',
    },
  });
  if (
    !line ||
    !fee ||
    !Money.isPositive(receipt.netAmount) ||
    !Money.eq(line.amount, receipt.netAmount) ||
    !Money.eq(fee.totalFeeAmount, receipt.feeAmount) ||
    !Money.eq(fee.adjudicatedAmount, receipt.grossAmount) ||
    !Money.eq(
      Money.addDecimal(line.amount, fee.totalFeeAmount),
      receipt.grossAmount,
    )
  ) {
    throw new ConflictException(
      'يلزم تطابق صافي كشف البنك ورسوم الدفعة المستحقة مع الحوالة الوطنية',
    );
  }
  const bank = await mappedAccount(tx, hospitalId, 'BANK_MAIN');
  const clearing = await mappedAccount(
    tx,
    hospitalId,
    'NATIONAL_CLEARING_RECEIVABLE',
  );
  const payable = await tx.account.findFirst({
    where: {
      hospitalId,
      id: fee.payableAccountId,
      type: 'LIABILITY',
      isActive: true,
    },
  });
  if (
    !payable ||
    bank.type !== 'ASSET' ||
    clearing.type !== 'ASSET' ||
    bank.id === clearing.id
  ) {
    throw new ConflictException(
      'يلزم فصل حساب المقاصة عن البنك والتحقق من حساب مستحقات المشغّل',
    );
  }
  const settledAt = new Date();
  const { financialYear, period } = await financialPeriod(
    tx,
    hospitalId,
    settledAt,
  );
  const gross = Money.toDbString(receipt.grossAmount);
  const net = Money.toDbString(line.amount);
  const withheld = Money.toDbString(fee.totalFeeAmount);
  const entry = await tx.accountingEntry.create({
    data: {
      hospitalId,
      createdById: userId,
      entryDate: settledAt,
      financialYearId: financialYear.id,
      financialPeriodId: period.id,
      sourceModule: 'CASHIER',
      sourceId: fee.id,
      postingKey: `gateway-clearing-fee-settlement:${hospitalId}:${fee.id}`,
      description: `تسوية صافي الحوالة الوطنية والرسوم المحتجزة (${receipt.bankReference})`,
      lines: {
        create: [
          { accountId: bank.id, debit: net, credit: '0.000' },
          { accountId: payable.id, debit: withheld, credit: '0.000' },
          { accountId: clearing.id, debit: '0.000', credit: gross },
        ],
      },
    },
  });
  await tx.gatewayClearingFeeEntry.update({
    where: { id: fee.id, status: 'ACCRUED' },
    data: {
      status: 'SETTLED',
      settlementEntryId: entry.id,
      settledAt,
      settledById: userId,
      settlementBankReference: receipt.bankReference,
      settlementRequestKey: `withheld:${hospitalId}:${line.id}`,
    },
  });
  await appendChainedAuditInTransaction(tx, {
    hospitalId,
    userId,
    entity: 'GatewayClearingFeeEntry',
    entityId: fee.id,
    action: 'SETTLE_WITHHELD_CLEARING_FEE',
    details: {
      eraId,
      lineId,
      settlementEntryId: entry.id,
      gross,
      net,
      withheld,
      bankReference: receipt.bankReference,
      deliveryId: receipt.deliveryId,
    },
  });
}
