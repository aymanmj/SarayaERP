import { ConflictException } from '@nestjs/common';
import {
  ERATransaction,
  NationalSettlementCorrection,
  NationalSettlementReceipt,
  Prisma,
} from '@prisma/client';
import * as financialPosting from '../accounting/financial-posting';
import { postClosedFee } from './closed-settlement';

interface MockEntry {
  id: number;
  hospitalId: number;
  postingKey: string;
  lines: Array<{
    accountId: number;
    debit: Prisma.Decimal;
    credit: Prisma.Decimal;
  }>;
}

describe('postClosedFee (Package 23.2 — full fee waiver, gross guard & reservation conflicts)', () => {
  const hospitalId = 1;
  const batchId = 42;
  const era = {
    id: 100,
    hospitalId,
    status: 'RECONCILED',
    reconciledAt: new Date('2026-12-20T00:00:00.000Z'),
    postingRequestKey: 'era-post-1',
    bankReference: 'BANK-REF-001',
    totalPaid: new Prisma.Decimal('140.000'),
  } as unknown as ERATransaction;

  const receipt = {
    batchId,
    bankReference: 'BANK-REF-001',
    grossAmount: new Prisma.Decimal('140.000'),
    feeAmount: new Prisma.Decimal('1.000'),
    netAmount: new Prisma.Decimal('139.000'),
  } as unknown as NationalSettlementReceipt;

  function buildTx(overrides?: {
    openNotesCount?: number;
    pendingOpsCount?: number;
    prior?: {
      id: number;
      correctionId: number;
      replacementEntryId: number | null;
    } | null;
    sourceEntry?: MockEntry | null;
  }) {
    let nextEntryId = 500;
    const createdEntries: Array<{
      id: number;
      postingKey: string;
      lines: Array<{ accountId: number; debit: string; credit: string }>;
    }> = [];

    const tx = {
      operatorFeeNote: {
        count: jest.fn().mockResolvedValue(overrides?.openNotesCount ?? 0),
      },
      operatorFeeOperation: {
        count: jest.fn().mockResolvedValue(overrides?.pendingOpsCount ?? 0),
      },
      gatewayClearingFeeEntry: {
        findFirst: jest.fn().mockResolvedValue({
          id: 7,
          accrualEntryId: 200,
          expenseAccountId: 511,
          payableAccountId: 207,
          totalFeeAmount: new Prisma.Decimal('1.000'),
          adjudicatedAmount: new Prisma.Decimal('140.000'),
          settlementRequestKey: 'withheld:1:88',
          settlementEntry: {
            postingKey: 'gateway-clearing-fee-settlement:1:7',
          },
          expenseAccount: {
            id: 511,
            hospitalId,
            type: 'EXPENSE',
            isActive: true,
          },
          payableAccount: {
            id: 207,
            hospitalId,
            type: 'LIABILITY',
            isActive: true,
          },
        }),
      },
      bankStatementLine: {
        findFirst: jest.fn().mockResolvedValue({ id: 88 }),
      },
      nationalSettlementReview: {
        findFirst: jest.fn().mockResolvedValue(overrides?.prior ?? null),
      },
      accountingEntry: {
        findFirst: jest.fn().mockResolvedValue(
          overrides?.sourceEntry ?? {
            id: 200,
            hospitalId,
            postingKey: `gateway-clearing-fee:${hospitalId}:${batchId}`,
            lines: [
              {
                accountId: 511,
                debit: new Prisma.Decimal('1.000'),
                credit: new Prisma.Decimal('0.000'),
              },
              {
                accountId: 207,
                debit: new Prisma.Decimal('0.000'),
                credit: new Prisma.Decimal('1.000'),
              },
            ],
          },
        ),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn(
          ({
            data,
          }: {
            data: {
              postingKey: string;
              lines: {
                create: Array<{
                  accountId: number;
                  debit: Prisma.Decimal | string;
                  credit: Prisma.Decimal | string;
                }>;
              };
            };
          }) => {
            const id = nextEntryId++;
            createdEntries.push({
              id,
              postingKey: data.postingKey,
              lines: data.lines.create.map((l) => ({
                accountId: l.accountId,
                debit: String(l.debit),
                credit: String(l.credit),
              })),
            });
            return Promise.resolve({ id });
          },
        ),
      },
    };

    return {
      tx: tx as unknown as Prisma.TransactionClient,
      createdEntries,
    };
  }

  beforeEach(() => {
    jest.spyOn(financialPosting, 'financialPeriod').mockResolvedValue({
      financialYear: { id: 1 },
      period: { id: 12 },
    } as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('posts reversal ONLY when waiving operator fee completely to 0.000', async () => {
    const { tx, createdEntries } = buildTx();
    const notice = {
      id: 9,
      correctionNumber: 'corr-waive-0',
      grossAmount: new Prisma.Decimal('140.000'),
      originalFee: new Prisma.Decimal('1.000'),
      feeAmount: new Prisma.Decimal('0.000'),
    } as unknown as NationalSettlementCorrection;

    const result = await postClosedFee(tx, 5, era, receipt, notice);
    expect(result).toEqual({ reversalEntryId: 500, replacementEntryId: null });
    expect(createdEntries).toHaveLength(1);
    expect(createdEntries[0].postingKey).toBe('gateway-clearing-fee:reverse:9');
    expect(createdEntries[0].lines).toEqual([
      { accountId: 511, debit: '0', credit: '1' },
      { accountId: 207, debit: '1', credit: '0' },
    ]);
  });

  it('posts replacement ONLY when re-imposing a fee after a prior full waiver', async () => {
    const { tx, createdEntries } = buildTx({
      prior: { id: 15, correctionId: 9, replacementEntryId: null },
    });
    const notice = {
      id: 10,
      correctionNumber: 'corr-reimpose',
      grossAmount: new Prisma.Decimal('140.000'),
      originalFee: new Prisma.Decimal('0.000'),
      feeAmount: new Prisma.Decimal('0.400'),
    } as unknown as NationalSettlementCorrection;

    const result = await postClosedFee(tx, 5, era, receipt, notice);
    expect(result).toEqual({ reversalEntryId: null, replacementEntryId: 500 });
    expect(createdEntries).toHaveLength(1);
    expect(createdEntries[0].postingKey).toBe(
      'gateway-clearing-fee:replace:10',
    );
    expect(createdEntries[0].lines).toEqual([
      { accountId: 511, debit: '0.400', credit: '0.000' },
      { accountId: 207, debit: '0.000', credit: '0.400' },
    ]);
  });

  it('rejects post-closing changes to gross decision amount with explicit RETURN/supplement guidance', async () => {
    const { tx } = buildTx();
    const notice = {
      id: 11,
      correctionNumber: 'corr-gross',
      grossAmount: new Prisma.Decimal('150.000'),
      originalFee: new Prisma.Decimal('1.000'),
      feeAmount: new Prisma.Decimal('0.800'),
    } as unknown as NationalSettlementCorrection;

    await expect(postClosedFee(tx, 5, era, receipt, notice)).rejects.toThrow(
      /RETURN/,
    );
  });

  it('blocks post-closing correction when unposted operator notes or pending operations exist', async () => {
    const notice = {
      id: 12,
      correctionNumber: 'corr-conflict',
      grossAmount: new Prisma.Decimal('140.000'),
      originalFee: new Prisma.Decimal('1.000'),
      feeAmount: new Prisma.Decimal('0.000'),
    } as unknown as NationalSettlementCorrection;

    const openNoteCtx = buildTx({ openNotesCount: 1 });
    await expect(
      postClosedFee(openNoteCtx.tx, 5, era, receipt, notice),
    ).rejects.toBeInstanceOf(ConflictException);

    const pendingOpCtx = buildTx({ pendingOpsCount: 1 });
    await expect(
      postClosedFee(pendingOpCtx.tx, 5, era, receipt, notice),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
