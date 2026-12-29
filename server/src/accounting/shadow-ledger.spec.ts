import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { financialPeriod } from './financial-posting';
import {
  clearShadowLedgerModeProvider,
  ensureShadowCalendarYearAndPeriods,
  registerShadowLedgerModeProvider,
} from './shadow-ledger';

interface FakeYear {
  id: number;
  hospitalId: number;
  name: string;
  code: string;
  startDate: Date;
  endDate: Date;
  status: 'OPEN' | 'CLOSED' | 'ARCHIVED';
  isCurrent: boolean;
  deletedAt: Date | null;
}

interface FakePeriod {
  id: number;
  financialYearId: number;
  periodIndex: number;
  periodCode: string;
  monthStartDate: Date;
  monthEndDate: Date;
  numberOfDays: number;
  isOpen: boolean;
}

function createFakeTx(
  initialYears: FakeYear[] = [],
  initialPeriods: FakePeriod[] = [],
) {
  const years: FakeYear[] = [...initialYears];
  const periods: FakePeriod[] = [...initialPeriods];
  let nextYearId = 10;
  let nextPeriodId = 100;

  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([]),
    financialYear: {
      findMany: jest.fn(
        ({
          where,
        }: {
          where: {
            hospitalId: number;
            status: 'OPEN';
            startDate: { lte: Date };
            endDate: { gte: Date };
          };
        }) =>
          Promise.resolve(
            years.filter(
              (y) =>
                y.hospitalId === where.hospitalId &&
                y.status === where.status &&
                y.deletedAt === null &&
                y.startDate <= where.startDate.lte &&
                y.endDate >= where.endDate.gte,
            ),
          ),
      ),
      findFirst: jest.fn(
        ({
          where,
        }: {
          where: {
            hospitalId: number;
            code?: string;
            deletedAt?: null;
            startDate?: { lte: Date };
            endDate?: { gte: Date };
          };
        }) =>
          Promise.resolve(
            years.find(
              (y) =>
                y.hospitalId === where.hospitalId &&
                (where.code === undefined || y.code === where.code) &&
                (where.deletedAt === undefined ||
                  y.deletedAt === where.deletedAt) &&
                (where.startDate === undefined ||
                  y.startDate <= where.startDate.lte) &&
                (where.endDate === undefined || y.endDate >= where.endDate.gte),
            ) ?? null,
          ),
      ),
      findUniqueOrThrow: jest.fn(({ where }: { where: { id: number } }) => {
        const found = years.find((y) => y.id === where.id);
        if (!found) throw new Error('Year not found');
        return Promise.resolve(found);
      }),
      updateMany: jest.fn(() => {
        for (const y of years) y.isCurrent = false;
        return Promise.resolve({ count: years.length });
      }),
      create: jest.fn(
        ({ data }: { data: Omit<FakeYear, 'id' | 'deletedAt'> }) => {
          const created: FakeYear = {
            id: nextYearId++,
            deletedAt: null,
            ...data,
          };
          years.push(created);
          return Promise.resolve(created);
        },
      ),
    },
    financialPeriod: {
      findMany: jest.fn(
        ({
          where,
        }: {
          where: {
            financialYearId: number;
            isOpen: boolean;
            monthStartDate: { lte: Date };
            monthEndDate: { gte: Date };
          };
        }) =>
          Promise.resolve(
            periods.filter(
              (p) =>
                p.financialYearId === where.financialYearId &&
                p.isOpen === where.isOpen &&
                p.monthStartDate <= where.monthStartDate.lte &&
                p.monthEndDate >= where.monthEndDate.gte,
            ),
          ),
      ),
      findUniqueOrThrow: jest.fn(({ where }: { where: { id: number } }) => {
        const found = periods.find((p) => p.id === where.id);
        if (!found) throw new Error('Period not found');
        return Promise.resolve(found);
      }),
      createMany: jest.fn(
        ({ data }: { data: Array<Omit<FakePeriod, 'id'>> }) => {
          for (const row of data) {
            periods.push({ id: nextPeriodId++, ...row });
          }
          return Promise.resolve({ count: data.length });
        },
      ),
    },
  };

  return { tx, years, periods };
}

describe('Auto-Managed Shadow Ledger (WP-PKG-3)', () => {
  afterEach(() => {
    clearShadowLedgerModeProvider();
  });

  it('stays strictly fail-closed when ACCOUNTS is licensed (shadow ledger disabled)', async () => {
    registerShadowLedgerModeProvider(() => false);
    const { tx, years, periods } = createFakeTx();

    await expect(
      financialPeriod(
        tx as unknown as Prisma.TransactionClient,
        1,
        new Date('2027-01-01T10:00:00.000Z'),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(years).toHaveLength(0);
    expect(periods).toHaveLength(0);
    expect(tx.financialYear.create).not.toHaveBeenCalled();
  });

  it('lazily rolls over FY-2027 and 12 open periods under advisory lock on Jan 1st when ACCOUNTS is unlicensed', async () => {
    registerShadowLedgerModeProvider(() => true);
    const { tx, years, periods } = createFakeTx();

    const result = await financialPeriod(
      tx as unknown as Prisma.TransactionClient,
      7,
      new Date('2027-01-01T08:30:00.000Z'),
    );

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(years).toHaveLength(1);
    expect(years[0].code).toBe('FY-2027');
    expect(years[0].status).toBe('OPEN');
    expect(periods).toHaveLength(12);
    expect(periods[0].periodCode).toBe('2027-01');
    expect(periods[1].numberOfDays).toBe(28);
    expect(periods[11].periodCode).toBe('2027-12');
    expect(result.financialYear.code).toBe('FY-2027');
    expect(result.period.periodCode).toBe('2027-01');
  });

  it('NEVER reopens an existing CLOSED financial year even in shadow ledger mode', async () => {
    registerShadowLedgerModeProvider(() => true);
    const closedYear: FakeYear = {
      id: 1,
      hospitalId: 7,
      name: 'السنة المالية 2026',
      code: 'FY-2026',
      startDate: new Date(Date.UTC(2026, 0, 1)),
      endDate: new Date(Date.UTC(2026, 11, 31)),
      status: 'CLOSED',
      isCurrent: false,
      deletedAt: null,
    };
    const { tx, years } = createFakeTx([closedYear]);

    await ensureShadowCalendarYearAndPeriods(
      tx as unknown as Prisma.TransactionClient,
      7,
      new Date('2026-06-15T00:00:00.000Z'),
    );
    expect(tx.financialYear.create).not.toHaveBeenCalled();
    expect(years[0].status).toBe('CLOSED');

    await expect(
      financialPeriod(
        tx as unknown as Prisma.TransactionClient,
        7,
        new Date('2026-06-15T00:00:00.000Z'),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
