import { BadRequestException } from '@nestjs/common';
import {
  AccountingSourceModule,
  ProductType,
  SystemAccountKey,
} from '@prisma/client';
import { ControlledConsignmentService } from './controlled-consignment.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { AccountingService } from '../accounting/accounting.service';
import {
  computeConsignmentLineTotal,
  computeControlledLogHash,
  evaluateWardReturnEligibility,
} from './controlled-consignment.util';

describe('CAP10 Controlled Substances, Consignment & Ward Returns Utilities', () => {
  it('computes tamper-evident SHA-256 chain hashes for controlled substance logs', () => {
    const createdAt = new Date('2026-11-24T16:00:00.000Z');
    const base = {
      previousHash: 'GENESIS',
      hospitalId: 1,
      warehouseId: 2,
      productId: 10,
      batchNumber: 'MOR-2026-01',
      patientId: 99,
      encounterId: 200,
      transactionType: 'DISPENSE' as const,
      quantityBefore: '20.000',
      quantityChange: '-2.000',
      quantityAfter: '18.000',
      wastedQuantity: '0.500',
      performedById: 3,
      witnessedById: 4,
      reason: 'Post-op analgesia; partial ampoule wasted with witness',
      createdAt,
    };

    const h1 = computeControlledLogHash(base);
    const h2 = computeControlledLogHash({ ...base });
    const hTampered = computeControlledLogHash({
      ...base,
      wastedQuantity: '0.000',
    });

    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(hTampered);
  });

  it('computes consignment consumption totals using Money ROUND_HALF_EVEN precision', () => {
    const exact = computeConsignmentLineTotal('1.500', '1250.3335');
    expect(exact.unitPriceStr).toBe('1250.3335');
    // 1.5 * 1250.3335 = 1875.50025 -> ROUND_HALF_EVEN to 3 decimals = 1875.500
    expect(exact.totalAmountStr).toBe('1875.500');

    const midpointEven = computeConsignmentLineTotal('1.000', '10.0025');
    // 10.0025 rounds to even -> 10.002
    expect(midpointEven.totalAmountStr).toBe('10.002');
  });

  it('enforces seal, cold-chain, and expiry safety on ward stock returns', () => {
    const ref = new Date('2026-11-24T12:00:00Z');
    expect(
      evaluateWardReturnEligibility({
        sealIntact: true,
        coldChainMaintained: true,
        expiryDate: new Date('2027-06-01T00:00:00Z'),
        referenceDate: ref,
      }),
    ).toEqual({ eligibleForRestock: true, reasons: [] });

    const unsafe = evaluateWardReturnEligibility({
      sealIntact: false,
      coldChainMaintained: false,
      expiryDate: new Date('2026-10-01T00:00:00Z'),
      referenceDate: ref,
    });
    expect(unsafe.eligibleForRestock).toBe(false);
    expect(unsafe.reasons).toHaveLength(3);
  });
});

describe('ControlledConsignmentService.reviewWardReturn accounting fail-closed guard', () => {
  const buildTxMock = (options: {
    hasFinancialYear: boolean;
    invMapping: { accountId: number } | null;
    cogsMapping: { accountId: number } | null;
  }) => {
    const expiryDate = new Date(Date.now() + 180 * 86_400_000);
    return {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      wardStockReturn: {
        findFirst: jest.fn().mockResolvedValue({
          id: 77,
          hospitalId: 1,
          warehouseId: 3,
          productId: 10,
          batchNumber: 'B-100',
          quantity: '2.000',
          reason: 'Unused floor stock',
          sealIntact: true,
          coldChainMaintained: true,
          expiryDate,
          status: 'PENDING_PHARMACIST',
          requestedById: 11,
          product: { id: 10, type: ProductType.DRUG, costPrice: '15.5000' },
        }),
        update: jest.fn().mockResolvedValue({
          id: 77,
          status: 'APPROVED_RESTOCKED',
          stockTransactionId: 501,
        }),
      },
      stockTransaction: {
        create: jest.fn().mockResolvedValue({ id: 501 }),
      },
      productStock: {
        findFirst: jest.fn().mockResolvedValue({ id: 80 }),
        update: jest.fn().mockResolvedValue({ id: 80 }),
        create: jest.fn(),
      },
      product: {
        update: jest.fn().mockResolvedValue({ id: 10 }),
      },
      financialYear: {
        count: jest.fn().mockResolvedValue(options.hasFinancialYear ? 1 : 0),
        findMany: jest.fn().mockResolvedValue([{ id: 1, status: 'OPEN' }]),
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue({ id: 1, status: 'OPEN' }),
      },
      financialPeriod: {
        findMany: jest.fn().mockResolvedValue([{ id: 12, isOpen: true }]),
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue({ id: 12, isOpen: true }),
      },
      systemAccountMapping: {
        findFirst: jest.fn(
          ({ where }: { where: { key: SystemAccountKey } }) => {
            if (where.key === SystemAccountKey.INVENTORY_DRUGS) {
              return Promise.resolve(options.invMapping);
            }
            if (where.key === SystemAccountKey.COGS_DRUGS) {
              return Promise.resolve(options.cogsMapping);
            }
            return Promise.resolve(null);
          },
        ),
      },
      accountingEntry: {
        create: jest.fn().mockResolvedValue({ id: 901 }),
      },
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 1001,
          entryHash: 'abc',
          createdAt: new Date(),
        }),
      },
    };
  };

  it('fails closed with BadRequestException when financial year exists and INVENTORY/COGS mapping is missing', async () => {
    const tx = buildTxMock({
      hasFinancialYear: true,
      invMapping: { accountId: 101 },
      cogsMapping: null,
    });
    const prismaMock = {
      $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    };
    const service = new ControlledConsignmentService(
      prismaMock as unknown as PrismaService,
      {} as AccountingService,
    );

    await expect(
      service.reviewWardReturn(1, 77, 22, { decision: 'APPROVE_RESTOCK' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.accountingEntry.create).not.toHaveBeenCalled();
    expect(tx.wardStockReturn.update).not.toHaveBeenCalled();
  });

  it('creates balanced Dr INVENTORY / Cr COGS journal entry when both mappings are active', async () => {
    const tx = buildTxMock({
      hasFinancialYear: true,
      invMapping: { accountId: 101 },
      cogsMapping: { accountId: 202 },
    });
    const prismaMock = {
      $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    };
    const service = new ControlledConsignmentService(
      prismaMock as unknown as PrismaService,
      {} as AccountingService,
    );

    const res = await service.reviewWardReturn(1, 77, 22, {
      decision: 'APPROVE_RESTOCK',
      reviewNotes: 'Floor stock verified',
    });

    expect(res.accountingEntryId).toBe(901);
    expect(tx.accountingEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          hospitalId: 1,
          postingKey: 'ward-return:1:77',
          sourceModule: AccountingSourceModule.INVENTORY,
          sourceId: 77,
          lines: {
            create: [
              { accountId: 101, debit: '31.000', credit: '0.000' },
              { accountId: 202, debit: '0.000', credit: '31.000' },
            ],
          },
        }) as unknown,
      }),
    );
  });
});
