import { computeInvoiceSettlementSummary } from './invoice-settlement-summary.util';

describe('computeInvoiceSettlementSummary', () => {
  it('computes cash invoice partially paid and fully paid accurately', () => {
    const partial = computeInvoiceSettlementSummary({
      totalAmount: '315.000',
      discountAmount: '15.000',
      paidAmount: '100.000',
      patientShare: '0.000',
      insuranceShare: '0.000',
      status: 'PARTIALLY_PAID',
    });

    expect(partial).toEqual({
      grossTotal: '315.000',
      discountAmount: '15.000',
      adjustmentTotal: '0.000',
      patientAdjustmentDelta: '0.000',
      insuranceAdjustmentDelta: '0.000',
      effectiveNetTotal: '300.000',
      effectivePatientShare: '300.000',
      effectiveInsuranceShare: '0.000',
      patientGrossPaid: '100.000',
      patientRefunded: '0.000',
      patientNetPaid: '100.000',
      patientDue: '200.000',
      patientCredit: '0.000',
      insuranceSettled: '0.000',
      insuranceWrittenOff: '0.000',
      insuranceDue: '0.000',
      totalCollected: '100.000',
      totalSettledOrWrittenOff: '100.000',
      totalRemaining: '200.000',
      isInsured: false,
    });

    const full = computeInvoiceSettlementSummary({
      totalAmount: '315.000',
      discountAmount: '0.000',
      paidAmount: '315.000',
      patientShare: '315.000',
      insuranceShare: '0.000',
      status: 'PAID',
    });

    expect(full.totalCollected).toBe('315.000');
    expect(full.totalRemaining).toBe('0.000');
    expect(full.patientDue).toBe('0.000');
  });

  it('handles insured invoice marked claimStatus PAID without separate allocation rows', () => {
    const summary = computeInvoiceSettlementSummary({
      totalAmount: '360.000',
      discountAmount: '0.000',
      paidAmount: '36.000',
      patientShare: '36.000',
      insuranceShare: '324.000',
      claimStatus: 'PAID',
      status: 'PAID',
    });

    expect(summary.isInsured).toBe(true);
    expect(summary.patientNetPaid).toBe('36.000');
    expect(summary.patientDue).toBe('0.000');
    expect(summary.insuranceSettled).toBe('324.000');
    expect(summary.insuranceDue).toBe('0.000');
    expect(summary.totalCollected).toBe('360.000');
    expect(summary.totalRemaining).toBe('0.000');
  });

  it('handles unsettled insured invoice with both patient and insurer balances due', () => {
    const summary = computeInvoiceSettlementSummary({
      totalAmount: '30.000',
      discountAmount: '0.000',
      paidAmount: '0.000',
      patientShare: '3.000',
      insuranceShare: '27.000',
      claimStatus: 'PENDING',
      status: 'ISSUED',
    });

    expect(summary.patientDue).toBe('3.000');
    expect(summary.insuranceSettled).toBe('0.000');
    expect(summary.insuranceDue).toBe('27.000');
    expect(summary.totalCollected).toBe('0.000');
    expect(summary.totalRemaining).toBe('30.000');
  });

  it('handles InsuranceSettlementAllocation net of posted refunds and contractual write-offs', () => {
    const summary = computeInvoiceSettlementSummary({
      totalAmount: '1000.000',
      discountAmount: '0.000',
      paidAmount: '100.000',
      patientShare: '100.000',
      insuranceShare: '900.000',
      claimStatus: 'PARTIALLY_PAID',
      status: 'PARTIALLY_PAID',
      insuranceSettlementAllocations: [
        {
          amount: '750.000',
          refunds: [
            { amount: '50.000', refund: { status: 'POSTED' } },
            { amount: '25.000', refund: { status: 'PENDING' } },
          ],
        },
      ],
      insuranceClaimWriteOffs: [
        { amount: '200.000', status: 'POSTED' },
        { amount: '40.000', status: 'PENDING' },
      ],
    });

    expect(summary.insuranceSettled).toBe('700.000');
    expect(summary.insuranceWrittenOff).toBe('200.000');
    expect(summary.insuranceDue).toBe('0.000');
    expect(summary.totalCollected).toBe('800.000');
    expect(summary.totalSettledOrWrittenOff).toBe('1000.000');
    expect(summary.totalRemaining).toBe('0.000');
  });

  it('handles ERA/NCHIC ClaimReceipts minus posted ClaimReceiptRefunds', () => {
    const summary = computeInvoiceSettlementSummary({
      totalAmount: '500.000',
      discountAmount: '0.000',
      paidAmount: '50.000',
      patientShare: '50.000',
      insuranceShare: '450.000',
      claimStatus: 'PAID',
      status: 'PAID',
      claims: [
        {
          paidAmount: '450.000',
          status: 'PAID',
          receipts: [
            {
              amount: '450.000',
              refunds: [{ status: 'POSTED', amount: '50.000' }],
            },
          ],
        },
      ],
    });

    expect(summary.insuranceSettled).toBe('400.000');
    expect(summary.insuranceDue).toBe('50.000');
    expect(summary.totalCollected).toBe('450.000');
    expect(summary.totalRemaining).toBe('50.000');
  });

  it('handles posted invoice adjustments and executed patient refunds accurately', () => {
    const summary = computeInvoiceSettlementSummary({
      totalAmount: '400.000',
      discountAmount: '0.000',
      paidAmount: '100.000',
      patientShare: '100.000',
      insuranceShare: '300.000',
      claimStatus: 'PAID',
      status: 'PAID',
      adjustments: [
        { status: 'POSTED', delta: '-30.000', insuranceDelta: '-50.000' },
        { status: 'PENDING', delta: '20.000', insuranceDelta: '0.000' },
      ],
      refunds: [
        { status: 'EXECUTED', amount: '20.000' },
        { status: 'APPROVED', amount: '10.000' },
      ],
    });

    expect(summary.effectiveNetTotal).toBe('320.000');
    expect(summary.effectivePatientShare).toBe('70.000');
    expect(summary.effectiveInsuranceShare).toBe('250.000');
    expect(summary.patientRefunded).toBe('20.000');
    expect(summary.patientNetPaid).toBe('80.000');
    expect(summary.patientDue).toBe('0.000');
    expect(summary.patientCredit).toBe('10.000');
    expect(summary.insuranceSettled).toBe('250.000');
    expect(summary.insuranceDue).toBe('0.000');
    expect(summary.totalRemaining).toBe('0.000');
  });
});
