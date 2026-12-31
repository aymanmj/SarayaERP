// src/commission/doctor-commission.util.spec.ts
import { ChargeSource, CommissionBasisMode, ServiceType } from '@prisma/client';
import { computeDoctorCommissionBreakdown } from './doctor-commission.util';

describe('computeDoctorCommissionBreakdown (3-Mode Engine)', () => {
  const baseInvoice = {
    id: 101,
    status: 'PARTIALLY_PAID',
    totalAmount: '1000.000',
    discountAmount: '0.000',
    chargesTotal: '1000.000',
    patientShare: '400.000',
    insuranceShare: '600.000',
    paidAmount: '400.000',
    refunds: [{ status: 'EXECUTED', amount: '100.000' }], // patientNetPaid = 300.000
    insuranceSettlementAllocations: [
      { amount: '200.000', refunds: [] }, // insuranceSettled = 200.000 -> totalCollected = 500.000
    ],
    adjustments: [],
    claims: [],
    insuranceClaimWriteOffs: [],
  };

  it('computes BILLED_ISSUED using full billed charge amount regardless of collection', () => {
    const res = computeDoctorCommissionBreakdown({
      basisMode: CommissionBasisMode.BILLED_ISSUED,
      charges: [
        {
          id: 1,
          sourceType: ChargeSource.MANUAL,
          sourceId: null,
          totalAmount: '1000.000',
          serviceType: ServiceType.CONSULTATION,
          serviceName: 'كشف استشاري',
          invoice: baseInvoice,
        },
      ],
      surgeryTeamEntries: [],
      rateByServiceType: { [ServiceType.CONSULTATION]: 25 },
    });

    expect(res.grossBilled).toBe('1000.000');
    expect(res.eligibleRevenue).toBe('1000.000');
    expect(res.totalCommission).toBe('250.000');
  });

  it('computes COLLECTED_CASH_ONLY strictly from net patient cash paid (gross - executed refunds)', () => {
    const res = computeDoctorCommissionBreakdown({
      basisMode: CommissionBasisMode.COLLECTED_CASH_ONLY,
      charges: [
        {
          id: 1,
          sourceType: ChargeSource.MANUAL,
          sourceId: null,
          totalAmount: '1000.000',
          serviceType: ServiceType.CONSULTATION,
          invoice: baseInvoice,
        },
      ],
      surgeryTeamEntries: [],
      rateByServiceType: { [ServiceType.CONSULTATION]: 25 },
    });

    expect(res.eligibleRevenue).toBe('300.000');
    expect(res.refundsAndAdjustments).toBe('700.000');
    expect(res.totalCommission).toBe('75.000');
  });

  it('computes COLLECTED_TOTAL from net patient cash + net insurance settlement allocations', () => {
    const res = computeDoctorCommissionBreakdown({
      basisMode: CommissionBasisMode.COLLECTED_TOTAL,
      charges: [
        {
          id: 1,
          sourceType: ChargeSource.MANUAL,
          sourceId: null,
          totalAmount: '1000.000',
          serviceType: ServiceType.CONSULTATION,
          invoice: baseInvoice,
        },
      ],
      surgeryTeamEntries: [],
      rateByServiceType: { [ServiceType.CONSULTATION]: 25 },
    });

    expect(res.eligibleRevenue).toBe('500.000');
    expect(res.refundsAndAdjustments).toBe('500.000');
    expect(res.totalCommission).toBe('125.000');
  });

  it('deduplicates surgery charges covered by SurgeryTeam and honors excluded IDs & posted adjustments', () => {
    const res = computeDoctorCommissionBreakdown({
      basisMode: CommissionBasisMode.BILLED_ISSUED,
      charges: [
        {
          id: 10,
          sourceType: ChargeSource.SURGERY,
          sourceId: 55,
          totalAmount: '2000.000',
          serviceType: ServiceType.SURGERY,
          invoice: {
            id: 200,
            status: 'ISSUED',
            totalAmount: '2000.000',
            chargesTotal: '2000.000',
          },
        },
        {
          id: 11,
          sourceType: ChargeSource.MANUAL,
          sourceId: null,
          totalAmount: '400.000',
          serviceType: ServiceType.CONSULTATION,
          invoice: {
            id: 201,
            status: 'ISSUED',
            totalAmount: '400.000',
            chargesTotal: '400.000',
            adjustments: [
              {
                chargeId: 11,
                status: 'POSTED',
                delta: '-100.000',
                insuranceDelta: '0.000',
              },
            ],
          },
        },
        {
          id: 12,
          sourceType: ChargeSource.MANUAL,
          sourceId: null,
          totalAmount: '500.000',
          serviceType: ServiceType.CONSULTATION,
          invoice: {
            id: 202,
            status: 'ISSUED',
            totalAmount: '500.000',
            chargesTotal: '500.000',
          },
        },
      ],
      surgeryTeamEntries: [
        {
          id: 77,
          surgeryCaseId: 55,
          surgeryName: 'عملية منظار',
          commissionAmount: '150.000',
        },
      ],
      excludedChargeIds: new Set([12]),
      rateByServiceType: { [ServiceType.CONSULTATION]: 20 },
    });

    // Charge 10 skipped (surgery team 77 covers case 55), charge 12 excluded (already settled)
    // Charge 11 adjusted net = 300.000 * 20% = 60.000; surgery team 77 = 150.000 -> total 210.000
    expect(res.grossBilled).toBe('400.000');
    expect(res.refundsAndAdjustments).toBe('100.000');
    expect(res.eligibleRevenue).toBe('300.000');
    expect(res.totalCommission).toBe('210.000');
    expect(res.lines).toHaveLength(2);
  });

  it('returns zero commission under COLLECTED_CASH_ONLY when invoice has no collections', () => {
    const res = computeDoctorCommissionBreakdown({
      basisMode: CommissionBasisMode.COLLECTED_CASH_ONLY,
      charges: [
        {
          id: 21,
          sourceType: ChargeSource.MANUAL,
          sourceId: null,
          totalAmount: '600.000',
          serviceType: ServiceType.PROCEDURE,
          invoice: {
            id: 300,
            status: 'ISSUED',
            totalAmount: '600.000',
            chargesTotal: '600.000',
            paidAmount: '0.000',
          },
        },
      ],
      surgeryTeamEntries: [],
      rateByServiceType: { [ServiceType.PROCEDURE]: 30 },
    });

    expect(res.eligibleRevenue).toBe('0.000');
    expect(res.totalCommission).toBe('0.000');
  });
});
