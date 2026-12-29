import type { Prisma } from '@prisma/client';

export const ADVISORY_LOCK_SHADOW_LEDGER = 27029;

type ShadowLedgerModeProvider = () => boolean;

let modeProvider: ShadowLedgerModeProvider | null = null;

/**
 * Registers the runtime license predicate that decides whether automatic
 * shadow-ledger year/period rollover is enabled (true only when ACCOUNTS is
 * unlicensed). Keeping this callback decoupled avoids circular module imports
 * between LicensingModule and AccountingModule / financial-posting helpers.
 */
export function registerShadowLedgerModeProvider(
  provider: ShadowLedgerModeProvider,
): void {
  modeProvider = provider;
}

export function clearShadowLedgerModeProvider(): void {
  modeProvider = null;
}

export function isShadowLedgerActive(): boolean {
  return modeProvider ? modeProvider() : false;
}

function daysInUtcMonth(year: number, monthIndexZeroBased: number): number {
  return new Date(Date.UTC(year, monthIndexZeroBased + 1, 0)).getUTCDate();
}

/**
 * Lazily ensures a calendar FinancialYear and its 12 open FinancialPeriods exist
 * for `at` when a hospital runs in Shadow Ledger mode (ACCOUNTS unlicensed).
 *
 * Safety invariants:
 * - Protected by a hospital-scoped PostgreSQL advisory transaction lock.
 * - NEVER reopens an existing CLOSED/ARCHIVED year or closed period; if any
 *   FinancialYear already covers `at` or shares `FY-<year>`, it returns silently
 *   so strict fail-closed closing checks continue to apply.
 */
export async function ensureShadowCalendarYearAndPeriods(
  tx: Prisma.TransactionClient,
  hospitalId: number,
  at: Date,
): Promise<void> {
  const targetDate = new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()),
  );
  const yearNum = targetDate.getUTCFullYear();
  const code = `FY-${yearNum}`;

  await tx.$executeRaw`SELECT pg_advisory_xact_lock(27029, CAST(${hospitalId} AS INTEGER))`;

  // Check if any non-deleted FinancialYear already covers this date (OPEN or CLOSED).
  const covering = await tx.financialYear.findFirst({
    where: {
      hospitalId,
      deletedAt: null,
      startDate: { lte: targetDate },
      endDate: { gte: targetDate },
    },
    select: { id: true },
  });
  if (covering) {
    return;
  }

  // Also guard against the unique (hospitalId, code) constraint.
  const byCode = await tx.financialYear.findFirst({
    where: { hospitalId, code },
    select: { id: true },
  });
  if (byCode) {
    return;
  }

  const shouldSetCurrent = yearNum >= new Date().getUTCFullYear();
  if (shouldSetCurrent) {
    await tx.financialYear.updateMany({
      where: { hospitalId, isCurrent: true, deletedAt: null },
      data: { isCurrent: false },
    });
  }

  const startDate = new Date(Date.UTC(yearNum, 0, 1, 0, 0, 0, 0));
  const endDate = new Date(Date.UTC(yearNum, 11, 31, 0, 0, 0, 0));

  const year = await tx.financialYear.create({
    data: {
      hospitalId,
      name: `السنة المالية ${yearNum}`,
      code,
      startDate,
      endDate,
      status: 'OPEN',
      isCurrent: shouldSetCurrent,
    },
  });

  const periods = Array.from({ length: 12 }, (_, monthIdx) => {
    const numDays = daysInUtcMonth(yearNum, monthIdx);
    const monthStartDate = new Date(Date.UTC(yearNum, monthIdx, 1, 0, 0, 0, 0));
    const monthEndDate = new Date(
      Date.UTC(yearNum, monthIdx, numDays, 0, 0, 0, 0),
    );
    return {
      financialYearId: year.id,
      periodIndex: monthIdx + 1,
      periodCode: `${yearNum}-${String(monthIdx + 1).padStart(2, '0')}`,
      monthStartDate,
      monthEndDate,
      numberOfDays: numDays,
      isOpen: true,
    };
  });

  await tx.financialPeriod.createMany({ data: periods });
}
