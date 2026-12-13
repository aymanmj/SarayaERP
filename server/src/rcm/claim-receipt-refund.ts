import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import {
  queueSupplementResult,
  releaseSupplement,
  supplementalReceipt,
} from './supplement-reconciliation';
import { pendingSupplement } from './pending-supplement';
import { Prisma } from '@prisma/client';
import {
  financialPeriod,
  lockFinancialInvoice,
} from '../accounting/financial-posting';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { Money } from '../common/utils/money.util';
import { ensureUnusedRefundBankReference } from '../insurance/refund-bank-reference';
import {
  initialTrackedInsuranceShare,
  trackedInsuranceShare,
} from '../insurance/insurance-settlement-balance';
import { claimCollectionBalance } from './claim-collection-balance';
import { requireStatementAccount } from './clearing-bank';

export type RefundRequest = {
  reverseMatch?: boolean;
  receiptId: number;
  requestId: string;
  amount: string;
  reason: string;
};
export type RefundReview = {
  decision: 'POST' | 'REJECT';
  note: string;
  bankReference?: string;
  confirmed?: boolean;
};
type Context = { hospitalId: number; invoiceId: number; userId: number };

async function lockRefundContext(
  tx: Prisma.TransactionClient,
  { hospitalId, invoiceId, userId }: Context,
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(27007, ${hospitalId}::integer)`;
  const invoice = await lockFinancialInvoice(tx, hospitalId, invoiceId);
  if (invoice.type !== 'INVOICE' || !invoice.insuranceProviderId)
    throw new BadRequestException('الفاتورة لا تسمح بردّ تحصيل التأمين');
  if (
    !(await tx.user.findFirst({
      where: { id: userId, hospitalId, isActive: true, isDeleted: false },
      select: { id: true },
    }))
  )
    throw new NotFoundException('المستخدم غير متاح ضمن المنشأة');
  await tx.$queryRaw`SELECT id FROM "Claim" WHERE "hospitalId" = ${hospitalId} AND "invoiceId" = ${invoiceId} ORDER BY id FOR UPDATE`;
  const claims = await tx.claim.findMany({ where: { hospitalId, invoiceId } });
  const claim = claims[0];
  if (
    claims.length !== 1 ||
    !Money.eq(
      claim.claimedAmount,
      await initialTrackedInsuranceShare(tx, invoice),
    ) ||
    !Money.isZero(claim.adjustmentAmount)
  )
    throw new BadRequestException('يلزم أصل مطالبة واحدة متطابقة مع الفاتورة');
  return { invoice, claim };
}

async function ensureRefundable(
  tx: Prisma.TransactionClient,
  { invoice, claim }: Awaited<ReturnType<typeof lockRefundContext>>,
) {
  if (
    await tx.nationalClaimAppeal.count({
      where: { claimId: claim.id, ...pendingSupplement },
    })
  )
    throw new ConflictException(
      'يلزم حسم الطعن التكميلي ومطابقة حوالته قبل الرد',
    );
  if (
    ['DRAFT', 'CANCELLED'].includes(invoice.status) ||
    !['PAID', 'PARTIALLY_PAID'].includes(invoice.claimStatus ?? '') ||
    !['PAID', 'PARTIALLY_PAID'].includes(claim.status)
  )
    throw new BadRequestException('حالة المطالبة لا تسمح بردّ التحصيل');
  if (
    await tx.invoiceAdjustment.count({
      where: {
        hospitalId: invoice.hospitalId,
        invoiceId: invoice.id,
        insuranceOnly: true,
        status: 'PENDING',
      },
    })
  )
    throw new BadRequestException('يلزم حسم طلب تصحيح حصة التأمين قبل الرد');
}

export async function listClaimReceiptRefunds(
  db: Pick<Prisma.TransactionClient, 'claim' | 'claimReceipt'>,
  hospitalId: number,
  invoiceId: number,
) {
  const claims = await db.claim.findMany({
    where: { hospitalId, invoiceId, invoice: { hospitalId } },
    select: { id: true, batchId: true, status: true },
    take: 2,
  });
  if (claims.length !== 1)
    throw new NotFoundException('يلزم وجود مطالبة واحدة للفاتورة');
  const claim = claims[0];
  const receipts = await db.claimReceipt.findMany({
    where: { hospitalId, claimId: claim.id },
    select: {
      id: true,
      amount: true,
      createdAt: true,
      eraLineItem: {
        select: {
          era: {
            select: { supplement: { select: { disbursementNumber: true } } },
          },
        },
      },
      refunds: {
        where: { hospitalId },
        include: {
          reversal: {
            select: { refundId: true, matchedById: true, matches: true },
          },
        },
        orderBy: { id: 'desc' },
      },
    },
    orderBy: { id: 'desc' },
  });
  const refunds = receipts.flatMap((receipt) => receipt.refunds);
  const gross = Money.sumDecimal(...receipts.map((receipt) => receipt.amount));
  const refunded = Money.sumDecimal(
    ...refunds
      .filter((refund) => refund.status === 'POSTED')
      .map((refund) => refund.amount),
  );
  const reversed = Money.sumDecimal(
    ...refunds
      .filter((r) => r.status === 'POSTED' && r.reversal)
      .map((r) => r.amount),
  );
  return {
    batchId: claim.batchId,
    grossAmount: Money.toDbString(gross),
    refundedAmount: Money.toDbString(refunded.minus(reversed)),
    reversedAmount: Money.toDbString(reversed),
    netAmount: Money.toDbString(gross.minus(refunded)),
    receipts: receipts.map(
      ({ id, amount, createdAt, refunds, eraLineItem }) => ({
        supplement: eraLineItem?.era.supplement?.disbursementNumber,
        id,
        createdAt,
        amount: Money.toDbString(amount),
        availableAmount: Money.toDbString(
          amount.minus(
            Money.sumDecimal(
              ...refunds
                .filter((refund) => refund.status !== 'REJECTED')
                .map((refund) => refund.amount),
            ),
          ),
        ),
      }),
    ),
    refunds,
  };
}

async function originalReceiptJournal(
  tx: Prisma.TransactionClient,
  hospitalId: number,
  receiptId: number,
  { claim, invoice }: Awaited<ReturnType<typeof lockRefundContext>>,
) {
  const claimId = claim.id;
  const receipt = await tx.claimReceipt.findFirst({
    where: { id: receiptId, hospitalId, claimId },
  });
  if (!receipt) throw new NotFoundException('إيصال تحصيل المطالبة غير موجود');
  const posting = await tx.accountingEntry.findFirst({
    where: {
      hospitalId,
      postingKey: `claim-receipt:${hospitalId}:${receipt.id}`,
    },
    include: { lines: { include: { account: true } } },
  });
  const bank = posting?.lines.find(({ debit }) => Money.isPositive(debit));
  const receivable = posting?.lines.find(({ credit }) =>
    Money.isPositive(credit),
  );
  if (
    !posting ||
    posting.lines.length !== 2 ||
    !bank ||
    !receivable ||
    bank.accountId === receivable.accountId ||
    !Money.eq(bank.debit, receipt.amount) ||
    !Money.isZero(bank.credit) ||
    !Money.eq(receivable.credit, receipt.amount) ||
    !Money.isZero(receivable.debit) ||
    [bank, receivable].some(
      ({ account }) =>
        !account.isActive ||
        account.hospitalId !== hospitalId ||
        account.type !== 'ASSET',
    ) ||
    (await tx.accountingEntry.count({
      where: {
        hospitalId,
        sourceModule: 'JOURNAL_REVERSAL',
        sourceId: posting.id,
      },
    }))
  )
    throw new BadRequestException(
      'قيد الإيصال الأصلي يحتاج إلى مطابقة قبل الرد',
    );
  let bankId = bank.accountId;
  const supplement =
    claim.batchId === null
      ? null
      : await supplementalReceipt(
          tx,
          receipt,
          claim.batchId,
          invoice.insuranceProviderId!,
          bankId,
        );
  if (claim.batchId !== null && !supplement) {
    bankId = await batchRefundBank(tx, {
      hospitalId,
      batchId: claim.batchId,
      providerId: invoice.insuranceProviderId!,
      claimId,
      receiptId,
      amount: receipt.amount,
      debitId: bank.accountId,
      receivableId: receivable.accountId,
    });
  }
  return {
    receipt,
    supplement,
    bankId,
    receivableId: receivable.accountId,
  };
}

// The receipt debits the clearing account when fees were withheld. The actual
// bank is the asset debited in the settlement journal, not today's mapping.
async function batchRefundBank(
  tx: Prisma.TransactionClient,
  input: {
    hospitalId: number;
    batchId: number;
    providerId: number;
    claimId: number;
    receiptId: number;
    amount: Prisma.Decimal;
    debitId: number;
    receivableId: number;
  },
) {
  const { hospitalId, batchId, providerId, claimId, receiptId, debitId } =
    input;
  await tx.$queryRaw`SELECT id FROM "ClaimBatch" WHERE id = ${batchId} AND "hospitalId" = ${hospitalId} FOR UPDATE`;
  const batch = await tx.claimBatch.findFirst({
    where: { id: batchId, hospitalId, providerId, status: 'CLOSED' },
    select: {
      nationalSettlement: true,
      eraTransaction: {
        select: {
          id: true,
          status: true,
          hospitalId: true,
          insuranceProviderId: true,
          totalPaid: true,
          bankReference: true,
          lineItems: {
            where: { receiptId, claimId },
            select: { paidAmount: true },
          },
        },
      },
      gatewayFeeEntry: {
        include: {
          settlementEntry: {
            include: { lines: { include: { account: true } } },
          },
        },
      },
    },
  });
  const era = batch?.eraTransaction;
  const transfer = batch?.nationalSettlement;
  if (
    !era ||
    era.hospitalId !== hospitalId ||
    era.insuranceProviderId !== providerId ||
    era.status !== 'RECONCILED' ||
    !era.bankReference ||
    era.lineItems.length !== 1 ||
    !Money.eq(era.lineItems[0].paidAmount, input.amount) ||
    (transfer &&
      (transfer.status !== 'LINKED' ||
        transfer.bankReference !== era.bankReference ||
        !Money.eq(transfer.grossAmount, era.totalPaid)))
  ) {
    throw new ConflictException(
      'يلزم إيصال مطابق لبند تسوية مقفلة دون فروق معلّقة',
    );
  }
  if (!transfer || !Money.isPositive(transfer.feeAmount)) return debitId;
  const fee = batch?.gatewayFeeEntry;
  const journal = fee?.settlementEntry;
  const bank = journal?.lines.find(
    (l) => l.account.type === 'ASSET' && Money.isPositive(l.debit),
  );
  if (
    !fee ||
    fee.hospitalId !== hospitalId ||
    fee.eraTransactionId !== era.id ||
    fee.status !== 'SETTLED' ||
    fee.settlementBankReference !== transfer.bankReference ||
    !Money.eq(fee.totalFeeAmount, transfer.feeAmount) ||
    !journal ||
    journal.hospitalId !== hospitalId ||
    journal.postingKey !==
      `gateway-clearing-fee-settlement:${hospitalId}:${fee.id}` ||
    journal.lines.length !== 3 ||
    !bank ||
    !bank.account.isActive ||
    bank.account.hospitalId !== hospitalId ||
    bank.accountId === debitId ||
    bank.accountId === input.receivableId ||
    !Money.eq(bank.debit, transfer.netAmount) ||
    !Money.isZero(bank.credit) ||
    !journal.lines.some(
      (l) =>
        l.accountId === debitId &&
        Money.eq(l.credit, transfer.grossAmount) &&
        Money.isZero(l.debit),
    ) ||
    !journal.lines.some(
      (l) =>
        l.accountId === fee.payableAccountId &&
        Money.eq(l.debit, transfer.feeAmount) &&
        Money.isZero(l.credit),
    ) ||
    (await tx.accountingEntry.count({
      where: {
        hospitalId,
        sourceModule: 'JOURNAL_REVERSAL',
        sourceId: journal.id,
      },
    }))
  )
    throw new ConflictException(
      'تعذر التحقق من حساب البنك الأصلي لتسوية المقاصة',
    );
  return bank.accountId;
}

export async function requestClaimReceiptRefund(
  tx: Prisma.TransactionClient,
  context: Context,
  input: RefundRequest,
) {
  const { hospitalId, invoiceId, userId } = context;
  const locked = await lockRefundContext(tx, context);
  const { claim } = locked;
  const reason = input.reason.trim();
  if (
    !/^(0|[1-9]\d{0,14})(\.\d{1,3})?$/.test(input.amount) ||
    !Money.isPositive(input.amount) ||
    !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(
      input.requestId,
    ) ||
    reason.length < 5 ||
    reason.length > 1000
  )
    throw new BadRequestException('مبلغ الرد أو سببه أو معرفه غير صالح');
  const requestKey = `claim-refund:${hospitalId}:${invoiceId}:${input.requestId.toLowerCase()}`;
  const existing = await tx.claimReceiptRefund.findUnique({
    where: { requestKey },
    include: { reversal: { select: { refundId: true } } },
  });
  if (existing) {
    // Reversal evidence is for validation only. Replay the same scalar fields as create/update.
    const { reversal, ...previous } = existing;
    if (
      Boolean(reversal) !== Boolean(input.reverseMatch) ||
      previous.requestedById !== userId ||
      previous.receiptId !== input.receiptId ||
      previous.reason !== reason ||
      !Money.eq(previous.amount, input.amount)
    )
      throw new ConflictException('معرف الرد مستخدم لطلب مختلف');
    return previous;
  }
  await ensureRefundable(tx, locked);
  const { receipt, supplement } = await originalReceiptJournal(
    tx,
    hospitalId,
    input.receiptId,
    locked,
  );
  const { net } = await claimCollectionBalance(tx, hospitalId, claim.id);
  const reserved = await tx.claimReceiptRefund.aggregate({
    where: {
      hospitalId,
      receiptId: receipt.id,
      status: { in: ['PENDING', 'POSTED'] },
    },
    _sum: { amount: true },
  });
  if (
    !Money.eq(net, claim.paidAmount) ||
    Money.gt(input.amount, net) ||
    Money.gt(
      input.amount,
      Money.subtractDecimal(receipt.amount, reserved._sum.amount),
    )
  )
    throw new BadRequestException(
      'مبلغ الرد يتجاوز رصيد الإيصال أو توجد حاجة إلى المطابقة',
    );
  if (
    input.reverseMatch &&
    (!supplement ||
      !Money.eq(receipt.amount, input.amount) ||
      !Money.eq(net.minus(receipt.amount), supplement.appeal.approvedBefore))
  )
    throw new ConflictException(
      'العكس متاح لكامل الحوالة التكميلية قبل أي رد يغير الرصيد',
    );
  const refund = await tx.claimReceiptRefund.create({
    data: {
      hospitalId,
      receiptId: receipt.id,
      requestKey,
      amount: Money.toDbString(input.amount),
      reason,
      requestedById: userId,
      reversal:
        input.reverseMatch && supplement
          ? { create: supplement.snapshot }
          : undefined,
    },
  });
  await appendChainedAuditInTransaction(tx, {
    hospitalId,
    userId,
    entity: 'ClaimReceiptRefund',
    entityId: refund.id,
    action: input.reverseMatch
      ? 'REQUEST_SUPPLEMENT_REVERSAL'
      : 'REQUEST_CLAIM_RECEIPT_REFUND',
    details: {
      invoiceId,
      batchId: claim.batchId,
      receiptId: receipt.id,
      amount: input.amount,
      reason,
    },
  });
  return refund;
}

export async function reviewClaimReceiptRefund(
  tx: Prisma.TransactionClient,
  context: Context,
  refundId: number,
  input: RefundReview,
  allocation?: { lineId: number; ledgerAccountId: number; providerId: number },
) {
  const { hospitalId, invoiceId, userId } = context;
  // Acquire the bank reconciliation lock before the claims lock, like ERA posting.
  if (input.decision === 'POST')
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(27010, ${hospitalId}::integer)`;
  const locked = await lockRefundContext(tx, context);
  const { claim } = locked;
  const existing = await tx.claimReceiptRefund.findFirst({
    where: {
      id: refundId,
      hospitalId,
      receipt: { hospitalId, claimId: claim.id },
    },
    include: { reversal: true },
  });
  if (!existing) throw new NotFoundException('طلب رد تحصيل التأمين غير موجود');
  const { reversal: reverse, ...refund } = existing;
  if (refund.requestedById === userId)
    throw new ForbiddenException('مراجعة الرد تتطلب موظفًا آخر');
  const note = input.note.trim();
  const post = input.decision === 'POST';
  const rawReference = input.bankReference?.trim() ?? '';
  if (reverse && (allocation || rawReference))
    throw new BadRequestException('العكس لا يتضمن تحويلاً مصرفيًا');
  if (reverse && post && reverse.matchedById === userId)
    throw new ForbiddenException('يلزم اعتماد مستقل عن منفذ المطابقة');
  const reference =
    post && !reverse
      ? claim.batchId === null
        ? rawReference
        : rawReference.toUpperCase()
      : null;
  if (
    !['POST', 'REJECT'].includes(input.decision) ||
    note.length < 5 ||
    note.length > 1000 ||
    (post &&
      (input.confirmed !== true ||
        (!reverse && (reference!.length < 5 || reference!.length > 200))))
  )
    throw new BadRequestException(
      'يلزم سبب المراجعة وإثبات التحويل البنكي عند الاعتماد',
    );
  const status = post ? 'POSTED' : 'REJECTED';
  if (refund.status !== 'PENDING') {
    if (
      refund.status === status &&
      refund.reviewedById === userId &&
      refund.reviewNote === note &&
      refund.bankReference === reference
    )
      return refund;
    throw new ConflictException('حُسم طلب الرد بالفعل');
  }
  const reviewedAt = new Date();
  let postingEntryId: number | undefined;
  let debitLineId: number | undefined;
  let nextNet: Prisma.Decimal | undefined;
  let supplement: Awaited<ReturnType<typeof supplementalReceipt>> = null;
  if (post) {
    await ensureRefundable(tx, locked);
    if (!allocation && !reverse)
      await ensureUnusedRefundBankReference(tx, hospitalId, reference!);
    const { net } = await claimCollectionBalance(tx, hospitalId, claim.id);
    if (
      !Money.eq(net, claim.paidAmount) ||
      net.lt(refund.amount) ||
      net.gt(await trackedInsuranceShare(tx, locked.invoice))
    )
      throw new BadRequestException(
        'رصيد المطالبة لا يطابق المدفوعات أو لا يكفي للرد',
      );
    nextNet = net.minus(refund.amount);
    const {
      bankId,
      receivableId,
      supplement: current,
    } = await originalReceiptJournal(tx, hospitalId, refund.receiptId, locked);
    supplement = current;
    if (reverse) {
      const { refundId: sourceId, ...saved } = reverse;
      if (
        !current ||
        sourceId !== refundId ||
        !isDeepStrictEqual(saved, current.snapshot) ||
        !Money.eq(nextNet, current.appeal.approvedBefore)
      )
        throw new ConflictException('تغيرت المطابقة أو الرصيد بعد طلب العكس');
    } else if (allocation) {
      if (
        claim.batchId === null ||
        locked.invoice.insuranceProviderId !== allocation.providerId ||
        bankId !== allocation.ledgerAccountId
      ) {
        throw new ConflictException(
          'يجب أن تتبع الإيصالات الضامن وحساب البنك نفسيهما',
        );
      }
      debitLineId = allocation.lineId;
    } else if (claim.batchId !== null) {
      const debit = await tx.bankStatementLine.findFirst({
        where: {
          hospitalId,
          bankReference: reference!,
          ledgerAccountId: bankId,
          direction: 'DEBIT',
          status: 'UNMATCHED',
          amount: refund.amount,
        },
        select: {
          id: true,
          bankAccountId: true,
          ledgerAccountId: true,
          accountNumber: true,
        },
      });
      if (
        !debit ||
        (await tx.gatewayClearingFeeEntry.count({
          where: { hospitalId, settlementBankReference: reference! },
        }))
      )
        throw new ConflictException(
          'يلزم خصم مصرفي غير مستخدم يطابق مرجع الرد ومبلغه',
        );
      await requireStatementAccount(tx, hospitalId, bankId, debit);
      debitLineId = debit.id;
    }
    const { financialYear, period } = await financialPeriod(
      tx,
      hospitalId,
      reviewedAt,
    );
    const entry = await tx.accountingEntry.create({
      data: {
        hospitalId,
        postingKey: `claim-refund:${hospitalId}:${refund.id}`,
        sourceModule: 'CASHIER',
        sourceId: refund.id,
        entryDate: reviewedAt,
        financialYearId: financialYear.id,
        financialPeriodId: period.id,
        createdById: userId,
        description: reverse
          ? `عكس مطابقة حوالة تكميلية — إيصال #${refund.receiptId}`
          : `ردّ تحصيل مطالبة #${claim.id} — إيصال #${refund.receiptId}`,
        lines: {
          create: [
            { accountId: receivableId, debit: refund.amount, credit: '0.000' },
            { accountId: bankId, debit: '0.000', credit: refund.amount },
          ],
        },
      },
    });
    postingEntryId = entry.id;
  }
  const result = await tx.claimReceiptRefund.update({
    where: { id: refund.id },
    data: {
      status,
      reviewedById: userId,
      reviewedAt,
      reviewNote: note,
      bankReference: reference,
      bankLineId: debitLineId,
      postingEntryId,
    },
  });
  if (!allocation && debitLineId !== undefined) {
    await tx.bankStatementLine.update({
      where: { id: debitLineId, hospitalId, status: 'UNMATCHED' },
      data: {
        status: 'MATCHED',
        matchedById: userId,
        matchedAt: reviewedAt,
        matchRequestKey: `batch-refund:${hospitalId}:${refund.id}`,
      },
    });
  }
  if (nextNet !== undefined) {
    if (supplement) {
      if (reverse) await releaseSupplement(tx, supplement, refund.receiptId);
      await queueSupplementResult(
        tx,
        supplement.snapshot.supplementId,
        reverse ? 'REVERSED' : 'REFUNDED',
        refund.amount,
      );
    }
    const invoiceClaimStatus =
      reverse && supplement?.appeal.previousStatus === 'REJECTED'
        ? 'REJECTED'
        : nextNet.isZero()
          ? 'SUBMITTED'
          : 'PARTIALLY_PAID';
    const claimStatus =
      reverse && supplement
        ? supplement.appeal.previousStatus
        : nextNet.isZero() && claim.batchId !== null
          ? 'ACCEPTED'
          : invoiceClaimStatus;
    await tx.claim.update({
      where: { id: claim.id },
      data: {
        paidAmount: Money.toDbString(nextNet),
        status: claimStatus,
        paidAt: null,
      },
    });
    await tx.invoice.update({
      where: { id: invoiceId },
      data: { claimStatus: invoiceClaimStatus, status: 'PARTIALLY_PAID' },
    });
    await tx.claimHistory.create({
      data: {
        claimId: claim.id,
        fromStatus: claim.status,
        toStatus: claimStatus,
        changedById: userId,
        notes: reverse
          ? `عكس مطابقة حوالة تكميلية #${refund.id}`
          : `ردّ تحصيل مثبت #${refund.id}`,
      },
    });
  }
  await appendChainedAuditInTransaction(tx, {
    hospitalId,
    userId,
    entity: 'ClaimReceiptRefund',
    entityId: refund.id,
    action: reverse
      ? post
        ? 'POST_SUPPLEMENT_REVERSAL'
        : 'REJECT_SUPPLEMENT_REVERSAL'
      : post
        ? 'POST_CLAIM_RECEIPT_REFUND'
        : 'REJECT_CLAIM_RECEIPT_REFUND',
    details: {
      invoiceId,
      postingEntryId,
      batchId: claim.batchId,
      debitLineId,
      receiptId: refund.receiptId,
      reference,
      note,
      amount: Money.toDbString(refund.amount),
    },
  });
  return result;
}
