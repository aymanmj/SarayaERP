// server/src/hr/libyan-payroll-statutory.util.spec.ts
import { MaritalStatus } from '@prisma/client';
import {
  calculateLibyanStatutoryPayroll,
  calculateMonthlyProration,
  LIBYA_2025_STATUTORY_DEFAULTS,
} from './libyan-payroll-statutory.util';

const DEFAULT_POLICY = {
  id: 1,
  name: LIBYA_2025_STATUTORY_DEFAULTS.name,
  effectiveFrom: new Date('2025-07-01T00:00:00.000Z'),
  employeeSocialSecurityRate:
    LIBYA_2025_STATUTORY_DEFAULTS.employeeSocialSecurityRate,
  employerSocialSecurityRate:
    LIBYA_2025_STATUTORY_DEFAULTS.employerSocialSecurityRate,
  solidarityEnabled: true,
  solidarityRate: LIBYA_2025_STATUTORY_DEFAULTS.solidarityRate,
  taxEnabled: true,
  singleMonthlyExemption: LIBYA_2025_STATUTORY_DEFAULTS.singleMonthlyExemption,
  marriedMonthlyExemption:
    LIBYA_2025_STATUTORY_DEFAULTS.marriedMonthlyExemption,
  childMonthlyExemption: LIBYA_2025_STATUTORY_DEFAULTS.childMonthlyExemption,
  firstBracketLimit: LIBYA_2025_STATUTORY_DEFAULTS.firstBracketLimit,
  firstBracketRate: LIBYA_2025_STATUTORY_DEFAULTS.firstBracketRate,
  excessBracketRate: LIBYA_2025_STATUTORY_DEFAULTS.excessBracketRate,
};

describe('libyan-payroll-statutory.util (Post-2025, 0% Jihad Tax)', () => {
  it('computes single employee below 1,000 LYD taxable bracket with 0.000 Jihad tax', () => {
    const res = calculateLibyanStatutoryPayroll({
      grossSalary: '1000.000',
      policy: DEFAULT_POLICY,
      maritalStatus: MaritalStatus.SINGLE,
      dependentsCount: 0,
    });

    // Employee SS: 1000 * 0.0375 = 37.500
    // Employer SS: 1000 * 0.1050 = 105.000
    // Solidarity: 1000 * 0.0100 = 10.000
    // Exemption (single): 150.000
    // Taxable: 1000 - 37.5 - 10 - 150 = 802.500
    // Income tax: 802.500 * 0.05 = 40.125
    expect(res.employeeSocialSecurity).toBe('37.500');
    expect(res.employerSocialSecurity).toBe('105.000');
    expect(res.solidarityDeduction).toBe('10.000');
    expect(res.familyExemptionAmount).toBe('150.000');
    expect(res.taxableIncome).toBe('802.500');
    expect(res.incomeTax).toBe('40.125');
    expect(res.jihadTax).toBe('0.000');
    expect(res.statutoryBreakdownJson.jihadTax).toBe('0.000');
    expect(res.statutoryBreakdownJson.jihadTaxStatus).toBe(
      'ABOLISHED_CONSTITUTIONAL_RULING_5_64Q_2025',
    );
  });

  it('computes married employee with 2 children across both 5% and 10% tax brackets', () => {
    const res = calculateLibyanStatutoryPayroll({
      grossSalary: '2000.000',
      policy: DEFAULT_POLICY,
      maritalStatus: MaritalStatus.MARRIED,
      dependentsCount: 2,
    });

    // Employee SS: 2000 * 0.0375 = 75.000
    // Employer SS: 2000 * 0.1050 = 210.000
    // Solidarity: 2000 * 0.0100 = 20.000
    // Family Exemption: 200 + 2 * 25 = 250.000
    // Taxable: 2000 - 75 - 20 - 250 = 1655.000
    // Income tax: (1000 * 0.05) + (655 * 0.10) = 50.000 + 65.500 = 115.500
    expect(res.employeeSocialSecurity).toBe('75.000');
    expect(res.employerSocialSecurity).toBe('210.000');
    expect(res.solidarityDeduction).toBe('20.000');
    expect(res.familyExemptionAmount).toBe('250.000');
    expect(res.taxableIncome).toBe('1655.000');
    expect(res.incomeTax).toBe('115.500');
    expect(res.jihadTax).toBe('0.000');
  });

  it('grants married exemption to divorced/widowed employees supporting children and respects exemptions/custom SS rate', () => {
    const exemptRes = calculateLibyanStatutoryPayroll({
      grossSalary: '3000.000',
      policy: DEFAULT_POLICY,
      maritalStatus: MaritalStatus.DIVORCED,
      dependentsCount: 3,
      isTaxExempt: true,
      isSocialInsuranceExempt: true,
    });

    expect(exemptRes.employeeSocialSecurity).toBe('0.000');
    expect(exemptRes.employerSocialSecurity).toBe('0.000');
    expect(exemptRes.solidarityDeduction).toBe('0.000');
    expect(exemptRes.familyExemptionAmount).toBe('275.000');
    expect(exemptRes.taxableIncome).toBe('0.000');
    expect(exemptRes.incomeTax).toBe('0.000');
    expect(exemptRes.jihadTax).toBe('0.000');

    const customRateRes = calculateLibyanStatutoryPayroll({
      grossSalary: '1000.000',
      policy: DEFAULT_POLICY,
      maritalStatus: MaritalStatus.MARRIED,
      dependentsCount: 0,
      customEmployeeSocialSecurityRate: '0.050000',
    });
    expect(customRateRes.employeeSocialSecurity).toBe('50.000');
    expect(customRateRes.employerSocialSecurity).toBe('105.000');
    expect(customRateRes.familyExemptionAmount).toBe('200.000');
  });

  it('calculates mid-month hire, termination, and ineligible proration accurately', () => {
    const monthStart = new Date('2026-11-01T00:00:00.000Z');
    const monthEnd = new Date('2026-11-30T23:59:59.999Z');

    const hiredMid = calculateMonthlyProration(
      new Date('2026-11-16T00:00:00.000Z'),
      null,
      monthStart,
      monthEnd,
    );
    expect(hiredMid).toEqual({
      activeDays: 15,
      monthDays: 30,
      prorationFactor: '0.500000',
      isEligible: true,
    });

    const terminatedEarly = calculateMonthlyProration(
      new Date('2020-01-01T00:00:00.000Z'),
      new Date('2026-11-10T00:00:00.000Z'),
      monthStart,
      monthEnd,
    );
    expect(terminatedEarly.activeDays).toBe(10);
    expect(terminatedEarly.isEligible).toBe(true);

    const hiredFuture = calculateMonthlyProration(
      new Date('2026-12-01T00:00:00.000Z'),
      null,
      monthStart,
      monthEnd,
    );
    expect(hiredFuture).toEqual({
      activeDays: 0,
      monthDays: 30,
      prorationFactor: '0.000000',
      isEligible: false,
    });
  });
});
