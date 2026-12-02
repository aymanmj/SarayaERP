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
});
