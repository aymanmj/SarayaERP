import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { OperatorFeeNote, OperatorFeeOperation, Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';
import { financialPeriod } from '../accounting/financial-posting';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { Money } from '../common/utils/money.util';
import { PrismaService } from '../prisma/prisma.service';
import { lockBatch, requireOutstanding } from './operator-fee-settlement';

export type OperatorOperationInput = {
  kind: 'OFFSET' | 'VOID' | 'REVERSE';
  counterpartId?: number;
  reason: string;
  evidenceRef: string;
  requestId: string;
  confirmed: boolean;
};
export type ApproveOperatorOperationInput = {
  requestId: string;
  confirmed: boolean;
};

function operationResult(operation: OperatorFeeOperation) {
  const {
    id,
    noteId,
    counterpartId,
    kind,
    approvedAt,
    postingEntryId,
    bankLineId,
  } = operation;
  return {
    id,
    noteId,
    counterpartId,
    kind,
    approvedAt,
    postingEntryId,
    bankLineId,
  };
}

async function requireOperationContext(
  tx: Prisma.TransactionClient,
  note: OperatorFeeNote,
  kind: string,
  counterpartId: number | null,
) {
  if (
    note.resolution ||
    (kind === 'REVERSE') !== (note.postingEntryId !== null)
  )
    throw new ConflictException('تغيّرت حالة الإشعار');
  if (kind !== 'OFFSET') return null;
  const counterpart = await tx.operatorFeeNote.findFirst({
    where: {
      id: counterpartId ?? 0,
      hospitalId: note.hospitalId,
      resolution: null,
      postingEntryId: null,
      bankReference: null,
    },
  });
  if (
    !counterpart ||
    note.bankReference !== null ||
    counterpart.batchId === note.batchId ||
    note.kind === counterpart.kind ||
    !Money.eq(note.amount, counterpart.amount)
  )
    throw new ConflictException(
      'يلزم إشعاران غير مصرفيين متقابلان ومتساويان من دفعتين ضمن المنشأة',
    );
  await tx.$queryRaw`SELECT id FROM "ClaimBatch" WHERE id=${counterpart.batchId} FOR UPDATE`;
  await requireOutstanding(tx, note.hospitalId, note.batchId, note);
  await requireOutstanding(
    tx,
    note.hospitalId,
    counterpart.batchId,
    counterpart,
  );
  const fees = await tx.gatewayClearingFeeEntry.findMany({
    where: {
      hospitalId: note.hospitalId,
      claimBatchId: { in: [note.batchId, counterpart.batchId] },
      status: 'SETTLED',
      payableAccount: {
        hospitalId: note.hospitalId,
        type: 'LIABILITY',
        isActive: true,
      },
    },
    select: { payableAccountId: true },
  });
  if (
    fees.length !== 2 ||
    fees[0].payableAccountId !== fees[1].payableAccountId
  )
    throw new ConflictException('المقاصة تتطلب حساب مستحقات المشغّل نفسه');
  return { counterpart, payableAccountId: fees[0].payableAccountId };
}

export async function requestOperatorOperation(
  db: PrismaService,
  hospitalId: number,
  actorId: number,
  batchId: number,
  noteId: number,
  input: OperatorOperationInput,
) {
  const { kind } = input;
  const counterpartId = input.counterpartId ?? null;
  const reason = input.reason.trim();
  const evidenceRef = input.evidenceRef.trim();
  if (
    input.confirmed !== true ||
    !isUUID(input.requestId, '4') ||
    !['OFFSET', 'VOID', 'REVERSE'].includes(kind) ||
    (kind === 'OFFSET') !== (counterpartId !== null) ||
    reason.length < 10 ||
    reason.length > 500 ||
    evidenceRef.length < 3 ||
    evidenceRef.length > 120
  )
    throw new BadRequestException('يلزم تأكيد القرار وتوثيق سببه ومرجع مستنده');
  const requestId = input.requestId.toLowerCase();
  return db.$transaction(
    async (tx) => {
      await lockBatch(tx, hospitalId, actorId, batchId);
      const note = await tx.operatorFeeNote.findFirst({
        where: { id: noteId, batchId, hospitalId },
      });
      if (!note)
        throw new NotFoundException('إشعار المشغّل غير متاح ضمن الدفعة');
      const existing = await tx.operatorFeeOperation.findUnique({
        where: { noteId_requestId: { noteId, requestId } },
      });
      if (existing) {
        if (
          existing.requestedById !== actorId ||
          existing.kind !== kind ||
          existing.counterpartId !== counterpartId ||
          existing.reason !== reason ||
          existing.evidenceRef !== evidenceRef
        )
          throw new ConflictException('معرف الطلب مرتبط بإجراء مختلف');
        return operationResult(existing);
      }
      await requireOperationContext(tx, note, kind, counterpartId);
      const operation = await tx.operatorFeeOperation.create({
        data: {
          noteId,
          kind,
          counterpartId,
          reason,
          evidenceRef,
          requestId,
          requestedById: actorId,
        },
      });
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId: actorId,
        entity: 'OperatorFeeOperation',
        entityId: operation.id,
        action: 'REQUEST_OPERATOR_FEE_OPERATION',
        details: { noteId, counterpartId, kind, reason, evidenceRef },
      });
      return operationResult(operation);
    },
    { maxWait: 10000, timeout: 30000 },
  );
}

async function reversalContext(
  tx: Prisma.TransactionClient,
  note: OperatorFeeNote,
  actorId: number,
) {
  const line = await tx.bankStatementLine.findUnique({
    where: { matchedOperatorNoteId: note.id },
  });
  if (
    !line ||
    line.status !== 'MATCHED' ||
    !line.matchedById ||
    !line.matchedAt ||
    !line.matchRequestKey
  )
    throw new ConflictException('المطابقة المصرفية غير متاحة للعكس');
  if (line.matchedById === actorId)
    throw new ForbiddenException(
      'يلزم اعتماد عكس المطابقة من موظف مستقل عن مرحّلها',
    );
  await tx.$queryRaw`SELECT id FROM "BankStatementLine" WHERE id=${line.id} FOR UPDATE`;
  const entry = await tx.accountingEntry.findFirst({
    where: {
      id: note.postingEntryId ?? 0,
      hospitalId: note.hospitalId,
      postingKey: `gateway-clearing-fee:operator-note:${note.id}`,
    },
    include: {
      lines: { include: { account: { select: { hospitalId: true } } } },
    },
  });
  if (
    !entry ||
    entry.lines.length !== 2 ||
    entry.lines.some((row) => row.account.hospitalId !== note.hospitalId)
  )
    throw new ConflictException('تعذر التحقق من سطور القيد الأصلي');
  return {
    journalLines: entry.lines.map((row) => ({
      accountId: row.accountId,
      debit: row.credit,
      credit: row.debit,
    })),
    bankLineId: line.id,
    originalMatchedById: line.matchedById,
    originalMatchedAt: line.matchedAt,
    originalMatchKey: line.matchRequestKey,
  };
}

async function postOperation(
  tx: Prisma.TransactionClient,
  operation: OperatorFeeOperation,
  note: OperatorFeeNote,
  actorId: number,
  entryDate: Date,
  lines: Prisma.AccountingEntryLineUncheckedCreateWithoutEntryInput[],
) {
  const { financialYear, period } = await financialPeriod(
    tx,
    note.hospitalId,
    entryDate,
  );
  const entry = await tx.accountingEntry.create({
    data: {
      hospitalId: note.hospitalId,
      entryDate,
      createdById: actorId,
      sourceId: operation.id,
      sourceModule:
        operation.kind === 'OFFSET' ? 'BILLING' : 'BANK_RECONCILIATION',
      postingKey: `gateway-clearing-fee:operator-operation:${operation.id}`,
      financialYearId: financialYear.id,
      financialPeriodId: period.id,
      description:
        operation.kind === 'OFFSET'
          ? `مقاصة غير نقدية لإشعار المشغّل ${note.reference}`
          : `عكس مطابقة إشعار المشغّل ${note.reference} للقيد ${note.postingEntryId}`,
      lines: { create: lines },
    },
  });
  return entry.id;
}

export async function approveOperatorOperation(
  db: PrismaService,
  hospitalId: number,
  actorId: number,
  batchId: number,
  noteId: number,
  operationId: number,
  input: ApproveOperatorOperationInput,
) {
  if (input.confirmed !== true || !isUUID(input.requestId, '4'))
    throw new BadRequestException('يلزم تأكيد الاعتماد');
  const approvalRequestId = input.requestId.toLowerCase();
  return db.$transaction(
    async (tx) => {
      await lockBatch(tx, hospitalId, actorId, batchId);
      const operation = await tx.operatorFeeOperation.findFirst({
        where: { id: operationId, noteId, note: { hospitalId, batchId } },
        include: { note: true },
      });
      if (!operation)
        throw new NotFoundException('الإجراء غير متاح ضمن المنشأة');
      if (operation.approvedAt) {
        if (
          operation.approvedById !== actorId ||
          operation.approvalRequestId !== approvalRequestId
        )
          throw new ConflictException('سبق اعتماد الإجراء');
        return operationResult(operation);
      }
      const { note, kind } = operation;
      if (
        actorId === operation.requestedById ||
        (kind !== 'VOID' && actorId === note.recordedById)
      )
        throw new ForbiddenException('يلزم موظف مستقل عن تسجيل العملية');
      const offset = await requireOperationContext(
        tx,
        note,
        kind,
        operation.counterpartId,
      );
      if (offset?.counterpart.recordedById === actorId)
        throw new ForbiddenException(
          'يلزم موظف مستقل عن تسجيل الإشعار المقابل',
        );
      const approvedAt = new Date();
      let postingEntryId: number | undefined;
      let bankSnapshot:
        | Omit<Awaited<ReturnType<typeof reversalContext>>, 'journalLines'>
        | undefined;
      const amount = Money.toDbString(note.amount);
      if (offset) {
        const debitNote =
          note.kind === 'DEBIT_NOTE' ? note : offset.counterpart;
        const creditNote =
          note.kind === 'CREDIT_NOTE' ? note : offset.counterpart;
        postingEntryId = await postOperation(
          tx,
          operation,
          note,
          actorId,
          approvedAt,
          [
            {
              accountId: offset.payableAccountId,
              debit: amount,
              credit: '0.000',
              description: `مقاصة مستحقات الدفعة ${debitNote.batchId}`,
            },
            {
              accountId: offset.payableAccountId,
              debit: '0.000',
              credit: amount,
              description: `مقاصة حقوق الدفعة ${creditNote.batchId}`,
            },
          ],
        );
      }
      if (kind === 'REVERSE') {
        const { journalLines, ...snapshot } = await reversalContext(
          tx,
          note,
          actorId,
        );
        bankSnapshot = snapshot;
        postingEntryId = await postOperation(
          tx,
          operation,
          note,
          actorId,
          approvedAt,
          journalLines,
        );
      }
      const result = await tx.operatorFeeOperation.update({
        where: { id: operation.id },
        data: {
          approvedAt,
          approvedById: actorId,
          approvalRequestId,
          postingEntryId,
          ...bankSnapshot,
        },
      });
      const resolution = { resolution: kind, resolutionId: operation.id };
      await tx.operatorFeeNote.update({
        where: { id: note.id },
        data: resolution,
      });
      if (offset)
        await tx.operatorFeeNote.update({
          where: { id: offset.counterpart.id },
          data: resolution,
        });
      if (bankSnapshot)
        await tx.bankStatementLine.update({
          where: { id: bankSnapshot.bankLineId },
          data: {
            status: 'UNMATCHED',
            matchedOperatorNoteId: null,
            matchedById: null,
            matchedAt: null,
            matchRequestKey: null,
          },
        });
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId: actorId,
        entity: 'OperatorFeeOperation',
        entityId: operation.id,
        action: 'APPROVE_OPERATOR_FEE_OPERATION',
        details: {
          kind,
          noteId,
          counterpartId: operation.counterpartId,
          postingEntryId,
          amount,
          originalPostingEntryId: note.postingEntryId,
          bankLineId: bankSnapshot?.bankLineId,
        },
      });
      return operationResult(result);
    },
    { maxWait: 10000, timeout: 30000 },
  );
}
