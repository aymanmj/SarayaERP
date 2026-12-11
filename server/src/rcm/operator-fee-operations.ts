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
  kind: 'OFFSET' | 'VOID' | 'REVERSE' | 'REVERSE_OFFSET';
  counterpartIds?: number[];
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

function operationResult(
  operation: OperatorFeeOperation,
  memberIds: number[] = [],
) {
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
    memberIds,
    sourceOperationId: operation.sourceOperationId,
    kind,
    approvedAt,
    postingEntryId,
    bankLineId,
  };
}

async function requireOffsetGroup(
  tx: Prisma.TransactionClient,
  note: OperatorFeeNote,
  memberIds: number[],
) {
  const notes = await tx.operatorFeeNote.findMany({
    where: {
      id: { in: memberIds },
      hospitalId: note.hospitalId,
      bankReference: null,
      resolution: null,
      postingEntryId: null,
    },
    orderBy: { id: 'asc' },
  });
  if (notes.length !== memberIds.length || !memberIds.includes(note.id))
    throw new ConflictException(
      'تعذر العثور على جميع الإشعارات غير المصرفية المتاحة ضمن المنشأة',
    );
  const totals = new Map<number, OperatorFeeNote[]>();
  for (const member of notes) {
    const group = totals.get(member.batchId) ?? [];
    group.push(member);
    totals.set(member.batchId, group);
  }
  const debit = Money.sumDecimal(
    ...notes
      .filter((item) => item.kind === 'DEBIT_NOTE')
      .map((item) => item.amount),
  );
  const credit = Money.sumDecimal(
    ...notes
      .filter((item) => item.kind === 'CREDIT_NOTE')
      .map((item) => item.amount),
  );
  if (totals.size < 2 || !debit.gt(0) || !debit.eq(credit))
    throw new ConflictException(
      'يلزم تساوي إجمالي الطرفين وتوزيع الإشعارات على دفعتين على الأقل',
    );
  const batchIds = [...totals.keys()].sort((a, b) => a - b);
  await tx.$queryRaw`SELECT id FROM "ClaimBatch" WHERE id IN (${Prisma.join(batchIds)}) ORDER BY id FOR UPDATE`;
  for (const [batchId, group] of totals) {
    const [first] = group;
    if (
      group.some(
        (item) => item.reviewId !== first.reviewId || item.kind !== first.kind,
      )
    )
      throw new ConflictException(
        'إشعارات الدفعة يجب أن ترتبط بقرار واحد واتجاه واحد',
      );
    await requireOutstanding(tx, note.hospitalId, batchId, {
      ...first,
      amount: Money.sumDecimal(...group.map((item) => item.amount)),
    });
  }
  const fees = await tx.gatewayClearingFeeEntry.findMany({
    where: {
      hospitalId: note.hospitalId,
      claimBatchId: { in: batchIds },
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
    fees.length !== batchIds.length ||
    new Set(fees.map((item) => item.payableAccountId)).size !== 1
  )
    throw new ConflictException('المقاصة تتطلب حساب مستحقات المشغّل نفسه');
  return {
    notes,
    payableAccountId: fees[0].payableAccountId,
    total: Money.toDbString(debit),
  };
}

function requireOpenNote(note: OperatorFeeNote, kind: string) {
  if (
    note.resolution ||
    (kind === 'REVERSE') !== (note.postingEntryId !== null)
  )
    throw new ConflictException('تغيّرت حالة الإشعار');
}

async function requireOffsetReversal(
  tx: Prisma.TransactionClient,
  note: OperatorFeeNote,
) {
  if (
    note.resolution !== 'OFFSET' ||
    note.offsetReversalId ||
    !note.resolutionId
  )
    throw new ConflictException('إشعار المشغّل غير مرتبط بمقاصة مرحّلة سارية');
  const source = await tx.operatorFeeOperation.findFirst({
    where: {
      id: note.resolutionId,
      kind: 'OFFSET',
      approvedAt: { not: null },
      postingEntry: { hospitalId: note.hospitalId },
    },
    include: {
      members: { include: { note: true } },
      postingEntry: { include: { lines: true } },
    },
  });
  if (
    !source?.postingEntry ||
    source.members.length < 2 ||
    source.postingEntry.lines.length !== source.members.length ||
    !source.members.some((member) => member.noteId === note.id) ||
    source.members.some(
      ({ note: member }) =>
        member.hospitalId !== note.hospitalId ||
        member.resolutionId !== source.id ||
        member.offsetReversalId,
    )
  )
    throw new ConflictException(
      'تعذر التحقق من المقاصة الأصلية وجميع إشعاراتها',
    );
  const batchIds = [
    ...new Set(source.members.map(({ note: member }) => member.batchId)),
  ].sort((a, b) => a - b);
  await tx.$queryRaw`SELECT id FROM "ClaimBatch" WHERE id IN (${Prisma.join(batchIds)}) ORDER BY id FOR UPDATE`;
  return { ...source, postingEntry: source.postingEntry };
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
  const counterparts =
    input.counterpartIds ?? (input.counterpartId ? [input.counterpartId] : []);
  const memberIds =
    kind === 'OFFSET' ? [noteId, ...counterparts].sort((a, b) => a - b) : [];
  const counterpartId = [...counterparts].sort((a, b) => a - b)[0] ?? null;
  const reason = input.reason.trim();
  const evidenceRef = input.evidenceRef.trim();
  if (
    input.confirmed !== true ||
    !isUUID(input.requestId, '4') ||
    !['OFFSET', 'VOID', 'REVERSE', 'REVERSE_OFFSET'].includes(kind) ||
    (input.counterpartIds != null && input.counterpartId != null) ||
    memberIds.length > 50 ||
    new Set(memberIds).size !== memberIds.length ||
    counterparts.some((id) => !Number.isSafeInteger(id) || id < 1) ||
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
        include: {
          members: { orderBy: { noteId: 'asc' }, select: { noteId: true } },
        },
      });
      if (existing) {
        if (
          existing.requestedById !== actorId ||
          existing.kind !== kind ||
          existing.counterpartId !== counterpartId ||
          existing.members.map((member) => member.noteId).join(',') !==
            memberIds.join(',') ||
          existing.reason !== reason ||
          existing.evidenceRef !== evidenceRef
        )
          throw new ConflictException('معرف الطلب مرتبط بإجراء مختلف');
        return operationResult(existing, memberIds);
      }
      let sourceOperationId: number | undefined;
      if (kind === 'REVERSE_OFFSET')
        sourceOperationId = (await requireOffsetReversal(tx, note)).id;
      else {
        requireOpenNote(note, kind);
        if (kind === 'OFFSET') await requireOffsetGroup(tx, note, memberIds);
      }
      const operation = await tx.operatorFeeOperation.create({
        data: {
          noteId,
          kind,
          counterpartId,
          sourceOperationId,
          ...(memberIds.length && {
            members: {
              createMany: { data: memberIds.map((noteId) => ({ noteId })) },
            },
          }),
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
        details: {
          noteId,
          memberIds,
          sourceOperationId,
          kind,
          reason,
          evidenceRef,
        },
      });
      return operationResult(operation, memberIds);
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
      sourceModule: ['OFFSET', 'REVERSE_OFFSET'].includes(operation.kind)
        ? 'BILLING'
        : 'BANK_RECONCILIATION',
      postingKey: `gateway-clearing-fee:operator-operation:${operation.id}`,
      financialYearId: financialYear.id,
      financialPeriodId: period.id,
      description:
        operation.kind === 'OFFSET'
          ? `مقاصة غير نقدية لإشعار المشغّل ${note.reference}`
          : operation.kind === 'REVERSE_OFFSET'
            ? `عكس المقاصة غير النقدية رقم ${operation.sourceOperationId}`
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
        include: {
          note: true,
          members: { orderBy: { noteId: 'asc' }, select: { noteId: true } },
        },
      });
      if (!operation)
        throw new NotFoundException('الإجراء غير متاح ضمن المنشأة');
      const memberIds = operation.members.map((member) => member.noteId);
      if (operation.approvedAt) {
        if (
          operation.approvedById !== actorId ||
          operation.approvalRequestId !== approvalRequestId
        )
          throw new ConflictException('سبق اعتماد الإجراء');
        return operationResult(operation, memberIds);
      }
      const { note, kind } = operation;
      if (
        actorId === operation.requestedById ||
        (kind !== 'VOID' && actorId === note.recordedById)
      )
        throw new ForbiddenException('يلزم موظف مستقل عن تسجيل العملية');
      if (kind !== 'REVERSE_OFFSET') requireOpenNote(note, kind);
      const offset =
        kind === 'OFFSET'
          ? await requireOffsetGroup(tx, note, memberIds)
          : null;
      const reversed =
        kind === 'REVERSE_OFFSET'
          ? await requireOffsetReversal(tx, note)
          : null;
      if (
        reversed &&
        (reversed.id !== operation.sourceOperationId ||
          reversed.approvedById === actorId ||
          reversed.members.some(
            ({ note: member }) => member.recordedById === actorId,
          ))
      )
        throw new ForbiddenException(
          'يلزم مراجع مستقل عن المقاصة الأصلية وإشعاراتها',
        );
      if (offset?.notes.some((member) => member.recordedById === actorId))
        throw new ForbiddenException('يلزم موظف مستقل عن تسجيل جميع الإشعارات');
      const approvedAt = new Date();
      let postingEntryId: number | undefined;
      let bankSnapshot:
        | Omit<Awaited<ReturnType<typeof reversalContext>>, 'journalLines'>
        | undefined;
      const amount = Money.toDbString(note.amount);
      if (offset) {
        postingEntryId = await postOperation(
          tx,
          operation,
          note,
          actorId,
          approvedAt,
          offset.notes.map((member) => ({
            accountId: offset.payableAccountId,
            debit:
              member.kind === 'DEBIT_NOTE'
                ? Money.toDbString(member.amount)
                : '0.000',
            credit:
              member.kind === 'CREDIT_NOTE'
                ? Money.toDbString(member.amount)
                : '0.000',
            description: `مقاصة إشعار ${member.id} للدفعة ${member.batchId}`,
          })),
        );
      }
      if (reversed) {
        postingEntryId = await postOperation(
          tx,
          operation,
          note,
          actorId,
          approvedAt,
          reversed.postingEntry.lines.map((line) => ({
            accountId: line.accountId,
            debit: line.credit,
            credit: line.debit,
            description: line.description,
          })),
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
      if (reversed)
        await tx.operatorFeeNote.updateMany({
          where: {
            id: { in: reversed.members.map((member) => member.noteId) },
          },
          data: { offsetReversalId: operation.id },
        });
      else
        await tx.operatorFeeNote.updateMany({
          where: { id: { in: offset ? memberIds : [note.id] } },
          data: { resolution: kind, resolutionId: operation.id },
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
          memberIds: reversed
            ? reversed.members.map((member) => member.noteId)
            : memberIds,
          sourceOperationId: operation.sourceOperationId,
          postingEntryId,
          amount:
            offset?.total ??
            (reversed
              ? Money.toDbString(
                  Money.sumDecimal(
                    ...reversed.postingEntry.lines.map((line) => line.debit),
                  ),
                )
              : amount),
          originalPostingEntryId: note.postingEntryId,
          bankLineId: bankSnapshot?.bankLineId,
        },
      });
      return operationResult(result, memberIds);
    },
    { maxWait: 10000, timeout: 30000 },
  );
}
