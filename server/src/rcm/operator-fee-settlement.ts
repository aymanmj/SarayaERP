import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';
import { financialPeriod } from '../accounting/financial-posting';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { Money } from '../common/utils/money.util';
import { PrismaService } from '../prisma/prisma.service';
import { requireStatementAccount } from './clearing-bank';
import { MONEY_INPUT_PATTERN } from './era-processing.service';

export type OperatorFeeNoteInput = {
  requestId: string;
  reviewId: number;
  kind: 'DEBIT_NOTE' | 'CREDIT_NOTE';
  reference: string;
  bankReference?: string;
  amount: string;
  confirmed: boolean;
};

export type OperatorFeeMatchInput = {
  requestId: string;
  bankLineId: number;
  confirmed: boolean;
};

export async function lockBatch(
  tx: Prisma.TransactionClient,
  hospitalId: number,
  actorId: number,
  batchId: number,
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(27010, ${hospitalId}::integer)`;
  const [batch] = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM "ClaimBatch" WHERE id=${batchId} AND "hospitalId"=${hospitalId} FOR UPDATE`;
  const actor = await tx.user.findFirst({
    where: { id: actorId, hospitalId, isActive: true, isDeleted: false },
    select: { id: true },
  });
  if (!batch || !actor)
    throw new NotFoundException('الدفعة أو المستخدم غير متاح ضمن المنشأة');
}

export async function requireOutstanding(
  tx: Prisma.TransactionClient,
  hospitalId: number,
  batchId: number,
  note: {
    reviewId: number;
    kind: string;
    amount: string | Prisma.Decimal;
    bankReference: string | null;
  },
) {
  const receipt = await tx.nationalSettlementReceipt.findFirst({
    where: {
      batchId,
      status: 'LINKED',
      batch: {
        hospitalId,
        status: 'CLOSED',
        eraTransaction: { status: 'RECONCILED' },
      },
    },
    include: {
      reviews: {
        where: { action: 'POST_CLOSING' },
        orderBy: { id: 'desc' },
        take: 1,
        include: { correction: true },
      },
      operatorFeeNotes: {
        where: {
          OR: [
            { postingEntryId: { not: null }, resolution: null },
            { resolution: 'OFFSET', offsetReversalId: null },
          ],
        },
        select: { kind: true, amount: true },
      },
    },
  });
  const approved = receipt?.reviews[0];
  if (
    !receipt ||
    approved?.id !== note.reviewId ||
    !approved.correction ||
    receipt.bankReference === note.bankReference
  )
    throw new ConflictException(
      'يلزم اعتماد أحدث تصحيح للرسوم ومرجع مستقل عن الحوالة الأصلية',
    );
  const applied = Money.sumDecimal(
    ...receipt.operatorFeeNotes.map((n) =>
      n.kind === 'DEBIT_NOTE'
        ? Money.decimal(n.amount)
        : Money.decimal(n.amount).negated(),
    ),
  );
  const balance = Money.subtractDecimal(
    approved.correction.feeAmount,
    receipt.feeAmount,
  ).minus(applied);
  if (
    balance.isZero() ||
    balance.isPositive() !== (note.kind === 'DEBIT_NOTE') ||
    !Money.isPositive(note.amount) ||
    balance.abs().lt(note.amount)
  )
    throw new ConflictException(
      'اتجاه الإشعار أو مبلغه لا يطابق الرصيد المتاح للمشغّل',
    );
  return receipt;
}

export async function recordOperatorFeeNote(
  db: PrismaService,
  hospitalId: number,
  actorId: number,
  batchId: number,
  input: OperatorFeeNoteInput,
) {
  const { kind, reviewId } = input;
  const reference = input.reference.trim().toUpperCase();
  const bankReference = input.bankReference?.trim().toUpperCase() ?? null;
  if (
    input.confirmed !== true ||
    !isUUID(input.requestId, '4') ||
    !['DEBIT_NOTE', 'CREDIT_NOTE'].includes(kind) ||
    !MONEY_INPUT_PATTERN.test(input.amount) ||
    reference.length < 3 ||
    reference.length > 100 ||
    (bankReference !== null &&
      (bankReference.length < 5 || bankReference.length > 120))
  )
    throw new BadRequestException('بيانات إشعار المشغّل غير صالحة');
  const amount = Money.toDbString(input.amount);
  const requestId = input.requestId.toLowerCase();
  return db.$transaction(async (tx) => {
    await lockBatch(tx, hospitalId, actorId, batchId);
    const existing = await tx.operatorFeeNote.findUnique({
      where: { batchId_requestId: { batchId, requestId } },
    });
    if (existing) {
      if (
        existing.recordedById !== actorId ||
        existing.reviewId !== reviewId ||
        existing.kind !== kind ||
        existing.reference !== reference ||
        existing.bankReference !== bankReference ||
        !Money.eq(existing.amount, amount)
      )
        throw new ConflictException('معرف الطلب مستخدم بإشعار آخر');
      return existing;
    }
    const document = {
      hospitalId,
      batchId,
      reviewId,
      kind,
      reference,
      bankReference,
      amount,
      requestId,
      recordedById: actorId,
    };
    await requireOutstanding(tx, hospitalId, batchId, document);
    const created = await tx.operatorFeeNote.createMany({
      data: [document],
      skipDuplicates: true,
    });
    if (!created.count)
      throw new ConflictException('مرجع إشعار المشغّل مستخدم مسبقًا');
    const note = await tx.operatorFeeNote.findUniqueOrThrow({
      where: { batchId_requestId: { batchId, requestId } },
    });
    await appendChainedAuditInTransaction(tx, {
      hospitalId,
      userId: actorId,
      entity: 'OperatorFeeNote',
      entityId: note.id,
      action: 'RECORD_OPERATOR_FEE_NOTE',
      details: document,
    });
    return note;
  });
}

export async function matchOperatorFeeNote(
  db: PrismaService,
  hospitalId: number,
  actorId: number,
  batchId: number,
  noteId: number,
  input: OperatorFeeMatchInput,
) {
  if (input.confirmed !== true || !isUUID(input.requestId, '4'))
    throw new BadRequestException('يلزم تأكيد مراجعة الإشعار والحركة المصرفية');
  const requestKey = `operator-fee-note:${noteId}:${input.requestId.toLowerCase()}`;
  return db.$transaction(
    async (tx) => {
      await lockBatch(tx, hospitalId, actorId, batchId);
      const note = await tx.operatorFeeNote.findFirst({
        where: { id: noteId, batchId, hospitalId },
        include: {
          bankLine: {
            select: { id: true, matchedById: true, matchRequestKey: true },
          },
        },
      });
      if (!note)
        throw new NotFoundException('إشعار المشغّل غير متاح ضمن الدفعة');
      if (note.recordedById === actorId)
        throw new ForbiddenException('يلزم اعتماد موظف آخر');
      if (note.postingEntryId) {
        if (
          note.bankLine?.id !== input.bankLineId ||
          note.bankLine.matchedById !== actorId ||
          note.bankLine.matchRequestKey !== requestKey
        )
          throw new ConflictException('سبق تسوية الإشعار');
        return {
          noteId,
          bankLineId: input.bankLineId,
          postingEntryId: note.postingEntryId,
        };
      }
      if (note.resolution || !note.bankReference)
        throw new ConflictException('الإشعار غير متاح للمطابقة المصرفية');
      const receipt = await requireOutstanding(tx, hospitalId, batchId, note);
      await tx.$queryRaw`SELECT id FROM "BankStatementLine" WHERE id=${input.bankLineId} AND "hospitalId"=${hospitalId} FOR UPDATE`;
      const line = await tx.bankStatementLine.findFirst({
        where: {
          id: input.bankLineId,
          hospitalId,
          status: 'UNMATCHED',
          bankReference: note.bankReference,
          amount: note.amount,
          direction: note.kind === 'DEBIT_NOTE' ? 'DEBIT' : 'CREDIT',
          settlementReviews: { none: {} },
          matchedRefunds: { none: {} },
        },
      });
      const fee = await tx.gatewayClearingFeeEntry.findFirst({
        where: {
          hospitalId,
          claimBatchId: batchId,
          status: 'SETTLED',
          settlementBankReference: receipt.bankReference,
          payableAccount: { hospitalId, type: 'LIABILITY', isActive: true },
        },
      });
      if (!line || !fee || line.ledgerAccountId === fee.payableAccountId)
        throw new ConflictException(
          'يلزم توفر حركة مصرفية مستقلة تطابق مبلغ الإشعار واتجاهه ومرجعه',
        );
      const duplicate = await tx.bankStatementLine.findFirst({
        where: {
          hospitalId,
          status: 'MATCHED',
          bankReference: line.bankReference,
          direction: line.direction,
        },
        select: { id: true },
      });
      if (duplicate)
        throw new ConflictException('سبق مطابقة مرجع الحركة المصرفية');
      await requireStatementAccount(tx, hospitalId, line.ledgerAccountId, line);
      const postedAt = new Date();
      const { financialYear, period } = await financialPeriod(
        tx,
        hospitalId,
        postedAt,
      );
      const amount = Money.toDbString(note.amount);
      const outgoing = note.kind === 'DEBIT_NOTE';
      const entry = await tx.accountingEntry.create({
        data: {
          hospitalId,
          entryDate: postedAt,
          createdById: actorId,
          financialYearId: financialYear.id,
          financialPeriodId: period.id,
          sourceModule: 'BANK_RECONCILIATION',
          sourceId: note.id,
          postingKey: `gateway-clearing-fee:operator-note:${note.id}`,
          description: `تسوية فرق رسوم المشغّل بإشعار ${note.reference}`,
          lines: {
            create: [
              {
                accountId: line.ledgerAccountId,
                debit: outgoing ? '0.000' : amount,
                credit: outgoing ? amount : '0.000',
              },
              {
                accountId: fee.payableAccountId,
                debit: outgoing ? amount : '0.000',
                credit: outgoing ? '0.000' : amount,
              },
            ],
          },
        },
      });
      await tx.operatorFeeNote.update({
        where: { id: note.id },
        data: { postingEntryId: entry.id },
      });
      await tx.bankStatementLine.update({
        where: { id: line.id },
        data: {
          status: 'MATCHED',
          matchedOperatorNoteId: note.id,
          matchedById: actorId,
          matchedAt: postedAt,
          matchRequestKey: requestKey,
        },
      });
      const result = { noteId, bankLineId: line.id, postingEntryId: entry.id };
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId: actorId,
        entity: 'OperatorFeeNote',
        entityId: note.id,
        action: 'SETTLE_OPERATOR_FEE_NOTE',
        details: {
          ...result,
          batchId,
          reference: note.reference,
          amount,
          direction: line.direction,
        },
      });
      return result;
    },
    { maxWait: 10000, timeout: 30000 },
  );
}
