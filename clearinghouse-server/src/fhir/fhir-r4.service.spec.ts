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

  it('builds valid FHIR R4 CapabilityStatement, CommunicationRequest, and Communication resources', () => {
    const cap = service.buildCapabilityStatement(
      'https://clearinghouse.alsarayatech.ly',
    );
    expect(cap.resourceType).toBe('CapabilityStatement');
    expect(cap.fhirVersion).toBe('4.0.1');
    expect(cap.rest[0]).not.toHaveProperty('resource');
    expect(cap.rest[0].documentation).toContain('workflow APIs');

    const commReq = service.buildCommunicationRequestResource({
      id: 'COM-1',
      communicationNumber: 'COM-LY-1',
      targetType: 'CLAIM',
      targetRef: 'Claim/CLM-1',
      payerCode: 'LY-PHIF',
      payerName: 'PHIF',
      providerCode: 'HOSP-01',
      providerName: 'Hospital 1',
      category: 'CLINICAL_CLARIFICATION',
      questionText: 'يرجى إرفاق تقرير الأشعة',
    });
    expect(commReq.resourceType).toBe('CommunicationRequest');
    expect(commReq.status).toBe('active');
    expect(commReq.payload[0].contentString).toBe('يرجى إرفاق تقرير الأشعة');

    const comm = service.buildCommunicationResource({
      id: 'COM-1-RESP',
      communicationNumber: 'COM-LY-1',
      basedOnRequestRef: 'CommunicationRequest/COM-1',
      aboutRef: 'Claim/CLM-1',
      providerCode: 'HOSP-01',
      providerName: 'Hospital 1',
      payerCode: 'LY-PHIF',
      payerName: 'PHIF',
      responseText: 'مرفق التقرير المطلوب',
      attachments: [
        {
          filename: 'xray-report.pdf',
          contentType: 'application/pdf',
          sha256: 'a'.repeat(64),
          sizeBytes: 1024,
        },
      ],
    });
    expect(comm.resourceType).toBe('Communication');
    expect(comm.status).toBe('completed');
    expect(comm.payload).toHaveLength(2);
    expect(comm.payload[1]).toMatchObject({
      contentAttachment: {
        title: 'xray-report.pdf',
        extension: [{
          url: 'https://nchic.gov.ly/fhir/StructureDefinition/attachment-sha256',
          valueBase64Binary: Buffer.alloc(32, 0xaa).toString('base64'),
        }],
      },
    });
    expect(comm.payload[1]).not.toHaveProperty('contentAttachment.hash');
  });

  it('exposes 7 Libya national FHIR R4 profiles, 5 CodeSystems, IG summary, and CapabilityStatement validate operation', () => {
    const ig = service.getImplementationGuide('https://clearinghouse.alsarayatech.ly');
    expect(ig.version).toBe('1.0.0');
    expect(ig.deprecationPolicy.breakingChangeNoticeDays).toBe(180);
    expect(ig.profiles).toHaveLength(7);
    expect(ig.codeSystems).toHaveLength(5);

    const profiles = service.listProfiles();
    expect(profiles).toHaveLength(7);
    expect(profiles.map((p) => p.id)).toContain('LibyaNationalClaim');
    expect(profiles.map((p) => p.id)).toContain('LibyaNationalPreAuth');
    expect(service.getProfileById('LibyaNationalPaymentReconciliation')?.type).toBe(
      'PaymentReconciliation',
    );

    const codeSystems = service.listCodeSystems();
    expect(codeSystems).toHaveLength(5);
    expect(service.getCodeSystemById('nchic-error-codes')?.concept.length).toBe(15);
    expect(service.getCodeSystemById('nchic-denial-reasons')?.concept.length).toBeGreaterThanOrEqual(9);

    const cap = service.buildCapabilityStatement('https://clearinghouse.alsarayatech.ly');
    expect(cap.implementationGuide).toEqual([
      'https://nchic.gov.ly/fhir/ImplementationGuide/libya-nchic-r4|1.0.0',
    ]);
    expect(cap.rest[0].operation[0].name).toBe('validate');
  });

  it('validates all canonical golden examples accurately via validateResource()', () => {
    const examples = service.listExamples();
    expect(examples.length).toBeGreaterThanOrEqual(10);

    for (const ex of examples) {
      const outcome = service.validateResource(ex.resource);
      expect(outcome.resourceType).toBe('OperationOutcome');
      const errorIssues = outcome.issue.filter((i) => i.severity === 'error');
      const errorCodes = errorIssues.flatMap(
        (i) => i.details?.coding?.map((c) => c.code) ?? [],
      );
      if (ex.expectedValid) {
        expect(errorIssues).toEqual([]);
        expect(outcome.issue.some((i) => i.severity === 'information')).toBe(true);
      } else {
        for (const expectedCode of ex.expectedErrorCodes) {
          expect(errorCodes).toContain(expectedCode);
        }
      }
    }
  });

  it('rejects LYD >3 decimals, ERA mismatch, invalid attachment SHA-256, and validates Bundles recursively', () => {
    const badDecimals = service.getExampleByName('claim-valid')!.resource;
    const outcomeDecimals = service.validateResource({
      ...badDecimals,
      item: [
        {
          sequence: 1,
          productOrService: { coding: [{ code: 'LAB-A1C' }] },
          net: { value: 12.3456, currency: 'LYD' },
        },
      ],
      total: { value: 12.3456, currency: 'LYD' },
    });
    expect(
      outcomeDecimals.issue.flatMap((i) => i.details?.coding?.map((c) => c.code) ?? []),
    ).toContain('NCHIC-ERR-004');

    const validEra = service.getExampleByName('payment-reconciliation-valid')!.resource;
    const badEra = service.validateResource({
      ...validEra,
      paymentAmount: { value: 990, currency: 'LYD' },
    });
    expect(
      badEra.issue.flatMap((i) => i.details?.coding?.map((c) => c.code) ?? []),
    ).toContain('NCHIC-ERR-009');

    const validComm = service.getExampleByName('communication-response-valid')!.resource;
    const badComm = service.validateResource({
      ...validComm,
      payload: [
        { contentString: 'Attached' },
        {
          contentAttachment: {
            title: 'bad.pdf',
            extension: [
              {
                url: 'https://nchic.gov.ly/fhir/StructureDefinition/attachment-sha256',
                valueBase64Binary: Buffer.from('short').toString('base64'),
              },
            ],
          },
        },
      ],
    });
    expect(
      badComm.issue.flatMap((i) => i.details?.coding?.map((c) => c.code) ?? []),
    ).toContain('NCHIC-ERR-007');

    const bundleOutcome = service.validateResource({
      resourceType: 'Bundle',
      type: 'collection',
      entry: [
        { resource: service.getExampleByName('claim-valid')!.resource },
        { resource: service.getExampleByName('claim-invalid-sum-mismatch')!.resource },
      ],
    });
    expect(
      bundleOutcome.issue.flatMap((i) => i.details?.coding?.map((c) => c.code) ?? []),
    ).toContain('NCHIC-ERR-005');
  });
});
