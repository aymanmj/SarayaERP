import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { FinancialYearStatus, Prisma } from '@prisma/client';
import * as auditChain from '../audit/audit-chain';
import * as siemLogger from '../audit/siem.logger';
import { PrismaService } from '../prisma/prisma.service';
import { FinancialYearsService } from './financial-years.service';

describe('FinancialYearsService', () => {
  let service: FinancialYearsService;
  let mockPrisma: {
    financialYear: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    financialPeriod: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
    invoice: { count: jest.Mock };
    purchaseInvoice: { count: jest.Mock };
    cashierSession: { count: jest.Mock };
    accountingEntry: { findMany: jest.Mock };
    $queryRaw: jest.Mock;
    $transaction: jest.Mock;
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    jest
      .spyOn(auditChain, 'appendChainedAuditInTransaction')
      .mockResolvedValue({
        id: 1,
        hospitalId: 1,
        hash: 'abc',
      } as never);
    jest
      .spyOn(siemLogger, 'publishCommittedCriticalAudit')
      .mockImplementation(() => undefined);

    mockPrisma = {
      financialYear: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      financialPeriod: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      invoice: { count: jest.fn().mockResolvedValue(0) },
      purchaseInvoice: { count: jest.fn().mockResolvedValue(0) },
      cashierSession: { count: jest.fn().mockResolvedValue(0) },
      accountingEntry: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: 1 }]),
      $transaction: jest.fn((fn: (tx: typeof mockPrisma) => unknown) =>
        fn(mockPrisma),
      ),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FinancialYearsService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<FinancialYearsService>(FinancialYearsService);
  });

  it('rejects direct status change to CLOSED and rejects reopening/activating a CLOSED year', async () => {
    mockPrisma.financialYear.findFirst.mockResolvedValueOnce({
      id: 2026,
      hospitalId: 1,
      status: FinancialYearStatus.OPEN,
      isCurrent: true,
    });

    await expect(
      service.updateYearStatus({
        hospitalId: 1,
        yearId: 2026,
        userId: 5,
        status: FinancialYearStatus.CLOSED,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    mockPrisma.financialYear.findFirst.mockResolvedValueOnce({
      id: 2025,
      hospitalId: 1,
      status: FinancialYearStatus.CLOSED,
      isCurrent: false,
    });

    await expect(
      service.updateYearStatus({
        hospitalId: 1,
        yearId: 2025,
        userId: 5,
        status: FinancialYearStatus.OPEN,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    mockPrisma.financialYear.findFirst.mockResolvedValueOnce({
      id: 2025,
      hospitalId: 1,
      status: FinancialYearStatus.CLOSED,
      isCurrent: false,
    });

    await expect(
      service.updateYearStatus({
        hospitalId: 1,
        yearId: 2025,
        userId: 5,
        isCurrent: true,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(mockPrisma.financialYear.update).not.toHaveBeenCalled();
  });

  it('allows setting an OPEN year as current and records chained audit', async () => {
    mockPrisma.financialYear.findFirst.mockResolvedValueOnce({
      id: 2026,
      hospitalId: 1,
      status: FinancialYearStatus.OPEN,
      isCurrent: false,
    });
    mockPrisma.financialYear.update.mockResolvedValueOnce({
      id: 2026,
      hospitalId: 1,
      status: FinancialYearStatus.OPEN,
      isCurrent: true,
    });

    const updated = await service.updateYearStatus({
      hospitalId: 1,
      yearId: 2026,
      userId: 5,
      isCurrent: true,
    });
    expect(updated.isCurrent).toBe(true);
    expect(mockPrisma.financialYear.updateMany).toHaveBeenCalled();
    expect(auditChain.appendChainedAuditInTransaction).toHaveBeenCalled();
    expect(siemLogger.publishCommittedCriticalAudit).toHaveBeenCalled();
  });

  it('evaluates period closing readiness with Money 3dp precision and blocks closePeriod on blockers', async () => {
    const period = {
      id: 10,
      periodCode: '2026-01',
      financialYearId: 2026,
      isOpen: true,
      monthStartDate: new Date('2026-01-01T00:00:00.000Z'),
      monthEndDate: new Date('2026-01-31T00:00:00.000Z'),
      financialYear: {
        hospitalId: 1,
        status: FinancialYearStatus.OPEN,
      },
    };
    mockPrisma.financialPeriod.findFirst.mockResolvedValue(period);
    mockPrisma.invoice.count.mockResolvedValue(2);
    mockPrisma.cashierSession.count.mockResolvedValue(1);
    mockPrisma.accountingEntry.findMany.mockResolvedValue([
      {
        id: 501,
        lines: [
          {
            debit: new Prisma.Decimal('10.125'),
            credit: new Prisma.Decimal('0.000'),
          },
          {
            debit: new Prisma.Decimal('0.000'),
            credit: new Prisma.Decimal('10.120'),
          },
        ],
      },
    ]);

    const readiness = await service.getPeriodClosingReadiness(1, 10);
    expect(readiness.canClose).toBe(false);
    expect(readiness.blockers).toEqual({
      draftSalesInvoices: 2,
      draftPurchaseInvoices: 0,
      openCashierSessions: 1,
      unbalancedEntries: 1,
      unbalancedEntryIds: [501],
    });
    expect(readiness.summary).toEqual({
      entriesCount: 1,
      totalDebit: '10.125',
      totalCredit: '10.120',
    });

    await expect(service.closePeriod(1, 10, 7)).rejects.toThrow(
      /فواتير مبيعات مسودة \(2\)/,
    );
    expect(mockPrisma.financialPeriod.update).not.toHaveBeenCalled();
  });

  it('closes a clean open period with chained audit and blocks reopening periods of a CLOSED year', async () => {
    const openPeriod = {
      id: 11,
      periodCode: '2026-02',
      financialYearId: 2026,
      isOpen: true,
      monthStartDate: new Date('2026-02-01T00:00:00.000Z'),
      monthEndDate: new Date('2026-02-28T00:00:00.000Z'),
      financialYear: {
        hospitalId: 1,
        status: FinancialYearStatus.OPEN,
      },
    };
    mockPrisma.financialPeriod.findFirst.mockResolvedValueOnce(openPeriod);
    mockPrisma.accountingEntry.findMany.mockResolvedValueOnce([
      {
        id: 601,
        lines: [
          {
            debit: new Prisma.Decimal('25.375'),
            credit: new Prisma.Decimal('0.000'),
          },
          {
            debit: new Prisma.Decimal('0.000'),
            credit: new Prisma.Decimal('25.375'),
          },
        ],
      },
    ]);
    mockPrisma.financialPeriod.update.mockResolvedValueOnce({
      ...openPeriod,
      isOpen: false,
    });

    const closed = await service.closePeriod(1, 11, 7);
    expect(closed.isOpen).toBe(false);
    expect(auditChain.appendChainedAuditInTransaction).toHaveBeenCalled();
    expect(siemLogger.publishCommittedCriticalAudit).toHaveBeenCalled();

    mockPrisma.financialPeriod.findFirst.mockResolvedValueOnce({
      ...openPeriod,
      isOpen: false,
      financialYear: {
        hospitalId: 1,
        status: FinancialYearStatus.CLOSED,
      },
    });
    await expect(service.openPeriod(1, 11, 7)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
