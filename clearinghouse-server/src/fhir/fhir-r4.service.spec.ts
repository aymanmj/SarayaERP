import { UnprocessableEntityException } from '@nestjs/common';
import { FhirR4Service } from './fhir-r4.service';

describe('FhirR4Service', () => {
  const service = new FhirR4Service();

  it('builds valid HL7 FHIR R4 Claim with priority, insurance, diagnosis, items, and numeric Money', () => {
    const claim = service.buildClaimResource({
      id: 'CLM-1001',
      use: 'claim',
      priority: 'normal',
      patientId: 'P-1',
      patientName: 'Test Patient',
      globalPatientId: 'GPI-1',
      providerCode: 'HOSP-SARAYA-01',
      providerName: 'Al-Saraya',
      payerCode: 'LY-PHIF',
      payerName: 'PHIF',
      coverageId: 'COV-1',
      icd10Code: 'E11.9',
      items: [
        {
          serviceCode: 'LAB-A1C',
          serviceDisplay: 'HbA1c',
          unitPrice: '80.000',
          netAmount: '80.000',
        },
      ],
      totalAmount: '80.000',
    });

    expect(() => service.validateFhirClaim(claim)).not.toThrow();
    expect(typeof claim.total.value).toBe('number');
    expect(claim.total.value).toBe(80);
    expect(claim.priority.coding[0].code).toBe('normal');
    expect(claim.insurance[0].focal).toBe(true);
    expect(claim.diagnosis[0].diagnosisCodeableConcept.coding[0].code).toBe(
      'E11.9',
    );
  });

  it('throws 422 OperationOutcome when mandatory FHIR R4 elements are missing or total.value is a string', () => {
    try {
      service.validateFhirClaim({
        resourceType: 'Claim',
        status: 'active',
        use: 'claim',
        total: { value: '80.000', currency: 'LYD' },
      });
      fail('Expected validation failure');
    } catch (err) {
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      const body = (err as UnprocessableEntityException).getResponse() as any;
      expect(body.resourceType).toBe('OperationOutcome');
      expect(body.issue.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('builds HL7 FHIR R4 PaymentReconciliation with net payout and fee breakdown', () => {
    const reconciliation = service.buildPaymentReconciliationResource({
      id: 'STL-LY-1',
      batchNumber: 'CLH-BTH-1',
      payerCode: 'LY-PHIF',
      payerName: 'صندوق التأمين الصحي العام',
      providerCode: 'HOSP-SARAYA-01',
      providerName: 'مستشفى السرايا',
      paymentChannel: 'RTGS',
      bankTransferRef: 'RTGS-2026-0091',
      valueDateIso: '2026-12-03T00:00:00.000Z',
      currency: 'LYD',
      grossApprovedAmount: '1000.000',
      clearingFeeAmount: '15.000',
      netPayableAmount: '985.000',
    });

    expect(reconciliation.resourceType).toBe('PaymentReconciliation');
    expect(reconciliation.paymentAmount).toEqual({
      value: 985,
      currency: 'LYD',
    });
    expect(reconciliation.paymentIdentifier.value).toBe('RTGS-2026-0091');
    expect(reconciliation.paymentDate).toBe('2026-12-03');
    expect(reconciliation.detail).toHaveLength(2);
    expect(reconciliation.detail[0].amount.value).toBe(1000);
    expect(reconciliation.detail[1].amount.value).toBe(15);
  });
});
