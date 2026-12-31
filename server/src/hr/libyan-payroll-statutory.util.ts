// server/src/hr/libyan-payroll-statutory.util.ts
import { MaritalStatus, Prisma } from '@prisma/client';
import { Money } from '../common/utils/money.util';

/**
 * Libyan Post-2025 Statutory Payroll Defaults.
 *
 * Legal References:
 * - Social Security Fund (SSSF): Employee 3.75%, Employer 10.50% (national entity default;
 *   11.75% configurable for foreign entities).
 * - Solidarity Fund: 1.00% (configurable toggle).
 * - Income Tax (Law No. 7 of 2010, Articles 36 & 58):
 *     * Single exemption: 150.000 LYD / month (1,800 LYD / year)
 *     * Married exemption: 200.000 LYD / month (2,400 LYD / year)
 *     * Dependent child exemption: 25.000 LYD / child / month
 *     * Bracket 1 (up to 1,000.000 LYD / month): 5%
 *     * Bracket 2 (above 1,000.000 LYD / month): 10%
 * - Jihad Tax: ABOLISHED (0.000 LYD / 0%) per Constitutional Court Ruling No. 5 of Judicial
 *   Year 64 (Feb 2025) and Ministry of Finance / Tax Authority Circular (Jul 2025).
 */
export const LIBYA_2025_STATUTORY_DEFAULTS = {
  name: 'القالب القانوني الليبي المحدّث (ما بعد 2025 — بدون ضريبة جهاد)',
  employeeSocialSecurityRate: '0.037500',
  employerSocialSecurityRate: '0.105000',
  solidarityEnabled: true,
  solidarityRate: '0.010000',
  taxEnabled: true,
  singleMonthlyExemption: '150.000',
  marriedMonthlyExemption: '200.000',
  childMonthlyExemption: '25.000',
  firstBracketLimit: '1000.000',
  firstBracketRate: '0.050000',
  excessBracketRate: '0.100000',
  enforceFourEyesApproval: true,
  jihadTaxRate: '0.000000',
  jihadTaxStatus: 'ABOLISHED_CONSTITUTIONAL_RULING_5_64Q_2025',
} as const;

export interface MonthlyProrationResult {
  activeDays: number;
  monthDays: number;
  prorationFactor: string;
  isEligible: boolean;
}

function toUtcDayMs(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Computes mid-month hire / termination proration using UTC calendar days.
 */
export function calculateMonthlyProration(
  hireDate: Date | null | undefined,
  terminationDate: Date | null | undefined,
  monthStart: Date,
  monthEnd: Date,
): MonthlyProrationResult {
  const startMs = toUtcDayMs(monthStart);
  const endMs = toUtcDayMs(monthEnd);
  const monthDays = Math.max(1, Math.floor((endMs - startMs) / 86_400_000) + 1);

  const effectiveStartMs = hireDate
    ? Math.max(startMs, toUtcDayMs(hireDate))
    : startMs;
  const effectiveEndMs = terminationDate
    ? Math.min(endMs, toUtcDayMs(terminationDate))
    : endMs;

  if (effectiveEndMs < effectiveStartMs) {
    return {
      activeDays: 0,
      monthDays,
      prorationFactor: '0.000000',
      isEligible: false,
    };
  }

  const activeDays =
    Math.floor((effectiveEndMs - effectiveStartMs) / 86_400_000) + 1;
  const factor = Money.decimal(activeDays).div(monthDays).toDecimalPlaces(6);
  return {
    activeDays,
    monthDays,
    prorationFactor: factor.toFixed(6),
    isEligible: true,
  };
}

export interface LibyanStatutoryPolicyConfig {
  id?: number;
  name: string;
  effectiveFrom?: Date | string;
  employeeSocialSecurityRate: Prisma.Decimal | string | number;
  employerSocialSecurityRate: Prisma.Decimal | string | number;
  solidarityEnabled: boolean;
  solidarityRate: Prisma.Decimal | string | number;
  taxEnabled: boolean;
  singleMonthlyExemption: Prisma.Decimal | string | number;
  marriedMonthlyExemption: Prisma.Decimal | string | number;
  childMonthlyExemption: Prisma.Decimal | string | number;
  firstBracketLimit: Prisma.Decimal | string | number;
  firstBracketRate: Prisma.Decimal | string | number;
  excessBracketRate: Prisma.Decimal | string | number;
}

export interface LibyanStatutoryInput {
  grossSalary: Prisma.Decimal | string | number;
  policy: LibyanStatutoryPolicyConfig;
  maritalStatus?: MaritalStatus | null;
  dependentsCount?: number | null;
  isTaxExempt?: boolean;
  isSocialInsuranceExempt?: boolean;
  customEmployeeSocialSecurityRate?: Prisma.Decimal | string | number | null;
}

export interface LibyanStatutoryBreakdown {
  policyId: number | null;
  policyName: string;
  effectiveFrom: string | null;
  legalFramework: 'LIBYA_POST_2025_LAW_7_2010';
  jihadTaxStatus: 'ABOLISHED_CONSTITUTIONAL_RULING_5_64Q_2025';
  jihadTax: '0.000';
  grossBase: string;
  employeeSocialSecurityRate: string;
  employeeSocialSecurity: string;
  employerSocialSecurityRate: string;
  employerSocialSecurity: string;
  solidarityEnabled: boolean;
  solidarityRate: string;
  solidarityDeduction: string;
  maritalStatus: MaritalStatus | null;
  dependentsCount: number;
  familyExemptionAmount: string;
  taxableIncome: string;
  firstBracketLimit: string;
  firstBracketRate: string;
  excessBracketRate: string;
  incomeTax: string;
  isTaxExempt: boolean;
  isSocialInsuranceExempt: boolean;
}

export interface LibyanStatutoryResult {
  employeeSocialSecurity: string;
  employerSocialSecurity: string;
  solidarityDeduction: string;
  familyExemptionAmount: string;
  taxableIncome: string;
  incomeTax: string;
  jihadTax: '0.000';
  statutoryBreakdownJson: LibyanStatutoryBreakdown;
}

/**
 * Pure Money-safe Post-2025 Libyan statutory payroll calculator.
 * Employer social security is NEVER deducted from employee net salary.
 * Jihad tax is structurally fixed to 0.000 LYD.
 */
export function calculateLibyanStatutoryPayroll(
  input: LibyanStatutoryInput,
): LibyanStatutoryResult {
  const grossDec = Money.roundDecimal(input.grossSalary, 3);
  const safeGrossDec = grossDec.gt(0) ? grossDec : Money.decimal(0);
  const { policy } = input;

  const isSsExempt = Boolean(input.isSocialInsuranceExempt);
  const isTaxExempt = Boolean(input.isTaxExempt);

  const empSsRateDec =
    input.customEmployeeSocialSecurityRate !== null &&
    input.customEmployeeSocialSecurityRate !== undefined
      ? Money.decimal(input.customEmployeeSocialSecurityRate)
      : Money.decimal(policy.employeeSocialSecurityRate);
  const employerSsRateDec = Money.decimal(policy.employerSocialSecurityRate);
  const solidarityRateDec = Money.decimal(policy.solidarityRate);

  const employeeSsDec =
    !isSsExempt && safeGrossDec.gt(0) && empSsRateDec.gt(0)
      ? Money.roundDecimal(Money.rateDecimal(safeGrossDec, empSsRateDec), 3)
      : Money.decimal(0);

  const employerSsDec =
    !isSsExempt && safeGrossDec.gt(0) && employerSsRateDec.gt(0)
      ? Money.roundDecimal(
          Money.rateDecimal(safeGrossDec, employerSsRateDec),
          3,
        )
      : Money.decimal(0);

  const solidarityDec =
    policy.solidarityEnabled &&
    !isSsExempt &&
    safeGrossDec.gt(0) &&
    solidarityRateDec.gt(0)
      ? Money.roundDecimal(
          Money.rateDecimal(safeGrossDec, solidarityRateDec),
          3,
        )
      : Money.decimal(0);

  const dependents = Math.max(
    0,
    Math.floor(Number(input.dependentsCount ?? 0)),
  );
  const marital = input.maritalStatus ?? MaritalStatus.SINGLE;

  let familyExemptionDec = Money.decimal(0);
  if (marital === MaritalStatus.MARRIED) {
    familyExemptionDec = Money.sumPosted(
      policy.marriedMonthlyExemption,
      Money.multiply(dependents, policy.childMonthlyExemption),
    );
  } else if (
    (marital === MaritalStatus.DIVORCED || marital === MaritalStatus.WIDOWED) &&
    dependents > 0
  ) {
    familyExemptionDec = Money.sumPosted(
      policy.marriedMonthlyExemption,
      Money.multiply(dependents, policy.childMonthlyExemption),
    );
  } else {
    familyExemptionDec = Money.roundDecimal(policy.singleMonthlyExemption, 3);
  }

  // Tax base = Gross - Employee Social Security - Solidarity - Family Exemption
  const preExemptionDec = Money.subtractDecimal(
    safeGrossDec,
    Money.sumPosted(employeeSsDec, solidarityDec),
  );
  const taxableDec =
    !isTaxExempt && policy.taxEnabled && preExemptionDec.gt(familyExemptionDec)
      ? Money.roundDecimal(
          Money.subtractDecimal(preExemptionDec, familyExemptionDec),
          3,
        )
      : Money.decimal(0);

  let incomeTaxDec = Money.decimal(0);
  const firstLimitDec = Money.roundDecimal(policy.firstBracketLimit, 3);
  const firstRateDec = Money.decimal(policy.firstBracketRate);
  const excessRateDec = Money.decimal(policy.excessBracketRate);

  if (!isTaxExempt && policy.taxEnabled && taxableDec.gt(0)) {
    if (taxableDec.lte(firstLimitDec)) {
      incomeTaxDec = Money.roundDecimal(
        Money.rateDecimal(taxableDec, firstRateDec),
        3,
      );
    } else {
      const firstSliceTax = Money.rateDecimal(firstLimitDec, firstRateDec);
      const excessSlice = Money.subtractDecimal(taxableDec, firstLimitDec);
      const excessTax = Money.rateDecimal(excessSlice, excessRateDec);
      incomeTaxDec = Money.roundDecimal(
        Money.addDecimal(firstSliceTax, excessTax),
        3,
      );
    }
  }

  const effectiveFromStr =
    policy.effectiveFrom instanceof Date
      ? policy.effectiveFrom.toISOString().slice(0, 10)
      : typeof policy.effectiveFrom === 'string'
        ? policy.effectiveFrom.slice(0, 10)
        : null;

  const breakdown: LibyanStatutoryBreakdown = {
    policyId: policy.id ?? null,
    policyName: policy.name,
    effectiveFrom: effectiveFromStr,
    legalFramework: 'LIBYA_POST_2025_LAW_7_2010',
    jihadTaxStatus: LIBYA_2025_STATUTORY_DEFAULTS.jihadTaxStatus,
    jihadTax: '0.000',
    grossBase: Money.toDbString(safeGrossDec),
    employeeSocialSecurityRate: Money.toRateDbString(empSsRateDec),
    employeeSocialSecurity: Money.toDbString(employeeSsDec),
    employerSocialSecurityRate: Money.toRateDbString(employerSsRateDec),
    employerSocialSecurity: Money.toDbString(employerSsDec),
    solidarityEnabled: policy.solidarityEnabled,
    solidarityRate: Money.toRateDbString(solidarityRateDec),
    solidarityDeduction: Money.toDbString(solidarityDec),
    maritalStatus: input.maritalStatus ?? null,
    dependentsCount: dependents,
    familyExemptionAmount: Money.toDbString(familyExemptionDec),
    taxableIncome: Money.toDbString(taxableDec),
    firstBracketLimit: Money.toDbString(firstLimitDec),
    firstBracketRate: Money.toRateDbString(firstRateDec),
    excessBracketRate: Money.toRateDbString(excessRateDec),
    incomeTax: Money.toDbString(incomeTaxDec),
    isTaxExempt,
    isSocialInsuranceExempt: isSsExempt,
  };

  return {
    employeeSocialSecurity: Money.toDbString(employeeSsDec),
    employerSocialSecurity: Money.toDbString(employerSsDec),
    solidarityDeduction: Money.toDbString(solidarityDec),
    familyExemptionAmount: Money.toDbString(familyExemptionDec),
    taxableIncome: Money.toDbString(taxableDec),
    incomeTax: Money.toDbString(incomeTaxDec),
    jihadTax: '0.000',
    statutoryBreakdownJson: breakdown,
  };
}
