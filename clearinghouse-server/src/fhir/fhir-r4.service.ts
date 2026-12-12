import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { Money, type MoneyValue } from '../common/utils/money.util';

export type FhirMoney = {
  value: number;
  currency: string;
};

export type FhirClaimInput = {
  id: string;
  use: 'preauthorization' | 'claim';
  priority?: 'stat' | 'normal' | 'deferred';
  patientId: string;
  patientName: string;
  globalPatientId: string;
  providerCode: string;
  providerName: string;
  payerCode: string;
  payerName: string;
  coverageId: string;
  preAuthRef?: string;
  icd10Code: string;
  currency?: string;
  createdIso?: string;
  items: Array<{
    sequence?: number;
    serviceCode: string;
    serviceDisplay: string;
    quantity?: number;
    unitPrice: MoneyValue;
    netAmount: MoneyValue;
  }>;
  totalAmount: MoneyValue;
};

export type FhirClaimResponseInput = {
  id: string;
  requestClaimRef: string;
  outcome: 'complete' | 'partial' | 'error';
  disposition: string;
  payerCode: string;
  payerName: string;
  patientId: string;
  createdIso?: string;
  currency?: string;
  submittedAmount: MoneyValue;
  benefitAmount: MoneyValue;
  copayAmount: MoneyValue;
  preAuthorization?: boolean;
  services?: Array<{ sequence: number; requestedAmount: string; approvedAmount: string }>;
  denialCode?: string;
};

export type FhirPaymentReconciliationInput = {
  id: string;
  batchNumber: string;
  payerCode: string;
  payerName: string;
  providerCode: string;
  providerName: string;
  paymentChannel: string;
  bankTransferRef: string;
  valueDateIso: string;
  currency?: string;
  grossApprovedAmount: MoneyValue;
  clearingFeeAmount: MoneyValue;
  netPayableAmount: MoneyValue;
};

@Injectable()
export class FhirR4Service {
  buildCoverageResource(params: {
    id: string;
    globalPatientId: string;
    beneficiaryName: string;
    payerCode: string;
    payerName: string;
    memberNumber: string;
    policyNumber: string;
    effectiveFrom: Date;
    effectiveTo: Date;
  }) {
    return {
      resourceType: 'Coverage',
      id: params.id,
      status: 'active',
      subscriberId: params.memberNumber,
      beneficiary: {
        reference: `Patient/${params.globalPatientId}`,
        display: params.beneficiaryName,
      },
      payor: [
        {
          reference: `Organization/${params.payerCode}`,
          display: params.payerName,
        },
      ],
      period: {
        start: params.effectiveFrom.toISOString(),
        end: params.effectiveTo.toISOString(),
      },
      class: [
        {
          type: {
            coding: [
              {
                system: 'http://terminology.hl7.org/CodeSystem/coverage-class',
                code: 'policy',
              },
            ],
          },
          value: params.policyNumber,
        },
      ],
    };
  }

  buildClaimResource(input: FhirClaimInput) {
    const currency = input.currency || 'LYD';
    return {
      resourceType: 'Claim',
      id: input.id,
      meta: {
        profile: [
          'https://nchic.gov.ly/fhir/StructureDefinition/LibyaNationalClaim',
        ],
      },
      identifier: [
        {
          system: 'https://nchic.gov.ly/fhir/claim-id',
          value: input.id,
        },
      ],
      status: 'active',
      type: {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/claim-type',
            code: 'institutional',
          },
        ],
      },
      use: input.use,
      patient: {
        reference: `Patient/${input.globalPatientId}`,
        display: input.patientName,
        identifier: {
          system: 'https://nchic.gov.ly/fhir/mpi-global-id',
          value: input.globalPatientId,
        },
      },
      created: input.createdIso || new Date().toISOString(),
      insurer: {
        reference: `Organization/${input.payerCode}`,
        display: input.payerName,
      },
      provider: {
        reference: `Organization/${input.providerCode}`,
        display: input.providerName,
      },
      priority: {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/processpriority',
            code: input.priority || 'normal',
          },
        ],
      },
      insurance: [
        {
          sequence: 1,
          focal: true,
          coverage: {
            reference: `Coverage/${input.coverageId}`,
          },
          ...(input.preAuthRef ? { preAuthRef: [input.preAuthRef] } : {}),
        },
      ],
      diagnosis: [
        {
          sequence: 1,
          diagnosisCodeableConcept: {
            coding: [
              {
                system: 'http://hl7.org/fhir/sid/icd-10',
                code: input.icd10Code,
              },
            ],
          },
        },
      ],
      item: input.items.map((item, idx) => ({
        sequence: item.sequence ?? idx + 1,
        productOrService: {
          coding: [
            {
              system: 'https://nchic.gov.ly/fhir/service-code',
              code: item.serviceCode,
              display: item.serviceDisplay,
            },
          ],
        },
        quantity: { value: item.quantity ?? 1 },
        unitPrice: Money.toFhirMoney(item.unitPrice, currency),
        net: Money.toFhirMoney(item.netAmount, currency),
      })),
      total: Money.toFhirMoney(input.totalAmount, currency),
    };
  }

  buildClaimResponseResource(input: FhirClaimResponseInput) {
    const currency = input.currency || 'LYD';
    return {
      resourceType: 'ClaimResponse',
      id: input.id,
      status: 'active',
      type: {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/claim-type',
            code: 'institutional',
          },
        ],
      },
      use: input.preAuthorization ? 'preauthorization' : 'claim',
      patient: {
        reference: `Patient/${input.patientId}`,
      },
      created: input.createdIso || new Date().toISOString(),
      insurer: {
        reference: `Organization/${input.payerCode}`,
        display: input.payerName,
      },
      request: {
        reference: `Claim/${input.requestClaimRef}`,
      },
      outcome: input.outcome,
      disposition: input.disposition,
      item: input.services?.length ? input.services.map(line => ({
        itemSequence: line.sequence,
        adjudication: [
          { code: 'submitted', value: line.requestedAmount },
          { code: 'benefit', value: line.approvedAmount },
        ].map(({ code, value }) => ({
          category: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/adjudication', code }] },
          amount: Money.toFhirMoney(value, currency),
        })),
      })) : [
        {
          itemSequence: 1,
          adjudication: [
            {
              category: {
                coding: [
                  {
                    system:
                      'http://terminology.hl7.org/CodeSystem/adjudication',
                    code: 'submitted',
                  },
                ],
              },
              amount: Money.toFhirMoney(input.submittedAmount, currency),
            },
            {
              category: {
                coding: [
                  {
                    system:
                      'http://terminology.hl7.org/CodeSystem/adjudication',
                    code: 'benefit',
                  },
                ],
              },
              amount: Money.toFhirMoney(input.benefitAmount, currency),
            },
            {
              category: {
                coding: [
                  {
                    system:
                      'http://terminology.hl7.org/CodeSystem/adjudication',
                    code: 'copay',
                  },
                ],
              },
              amount: Money.toFhirMoney(input.copayAmount, currency),
            },
          ],
        },
      ],
      ...(input.denialCode
        ? {
            error: [
              {
                code: {
                  coding: [
                    {
                      system:
                        'https://nchic.gov.ly/fhir/CodeSystem/denial-code',
                      code: input.denialCode,
                    },
                  ],
                },
              },
            ],
          }
        : {}),
      total: [
        {
          category: {
            coding: [
              {
                system: 'http://terminology.hl7.org/CodeSystem/adjudication',
                code: 'submitted',
              },
            ],
          },
          amount: Money.toFhirMoney(input.submittedAmount, currency),
        },
        {
          category: {
            coding: [
              {
                system: 'http://terminology.hl7.org/CodeSystem/adjudication',
                code: 'benefit',
              },
            ],
          },
          amount: Money.toFhirMoney(input.benefitAmount, currency),
        },
      ],
    };
  }

  buildClaimBatchBundle(params: {
    batchNumber: string;
    providerCode: string;
    providerName: string;
    payerCode: string;
    payerName: string;
    coverages: Array<Record<string, unknown>>;
    claims: Array<Record<string, unknown>>;
  }) {
    return {
      resourceType: 'Bundle',
      id: params.batchNumber,
      type: 'collection',
      timestamp: new Date().toISOString(),
      meta: {
        profile: [
          'https://nchic.gov.ly/fhir/StructureDefinition/LibyaNationalClearingBatch',
        ],
      },
      entry: [
        {
          fullUrl: `urn:uuid:org-provider-${params.providerCode}`,
          resource: {
            resourceType: 'Organization',
            id: params.providerCode,
            identifier: [
              {
                system: 'https://nchic.gov.ly/fhir/provider-code',
                value: params.providerCode,
              },
            ],
            name: params.providerName,
          },
        },
        {
          fullUrl: `urn:uuid:org-payer-${params.payerCode}`,
          resource: {
            resourceType: 'Organization',
            id: params.payerCode,
            identifier: [
              {
                system: 'https://nchic.gov.ly/fhir/payer-code',
                value: params.payerCode,
              },
            ],
            name: params.payerName,
          },
        },
        ...params.coverages.map((coverage, idx) => ({
          fullUrl: `urn:uuid:coverage-${idx + 1}`,
          resource: coverage,
        })),
        ...params.claims.map((claim, idx) => ({
          fullUrl: `urn:uuid:claim-${idx + 1}`,
          resource: claim,
        })),
      ],
    };
  }

  buildPaymentReconciliationResource(input: FhirPaymentReconciliationInput) {
    const currency = input.currency || 'LYD';
    return {
      resourceType: 'PaymentReconciliation',
      id: input.id,
      meta: {
        profile: [
          'https://nchic.gov.ly/fhir/StructureDefinition/LibyaNationalPaymentReconciliation',
        ],
      },
      status: 'active',
      created: new Date().toISOString(),
      paymentIssuer: {
        reference: `Organization/${input.payerCode}`,
        display: input.payerName,
      },
      request: {
        identifier: {
          system: 'https://nchic.gov.ly/fhir/claim-batch',
          value: input.batchNumber,
        },
      },
      requestor: {
        reference: `Organization/${input.providerCode}`,
        display: input.providerName,
      },
      outcome: 'complete',
      paymentDate: input.valueDateIso.slice(0, 10),
      paymentAmount: Money.toFhirMoney(input.netPayableAmount, currency),
      paymentIdentifier: {
        system: `https://nchic.gov.ly/fhir/payment-channel/${input.paymentChannel}`,
        value: input.bankTransferRef,
      },
      detail: [
        {
          identifier: {
            system: 'https://nchic.gov.ly/fhir/reconciliation-component',
            value: 'GROSS_APPROVED',
          },
          type: {
            coding: [
              {
                system: 'http://terminology.hl7.org/CodeSystem/payment-type',
                code: 'payment',
              },
            ],
          },
          amount: Money.toFhirMoney(input.grossApprovedAmount, currency),
        },
        {
          identifier: {
            system: 'https://nchic.gov.ly/fhir/reconciliation-component',
            value: 'CLEARINGHOUSE_FEE',
          },
          type: {
            coding: [
              {
                system: 'http://terminology.hl7.org/CodeSystem/payment-type',
                code: 'adjustment',
              },
            ],
          },
          amount: Money.toFhirMoney(input.clearingFeeAmount, currency),
        },
      ],
    };
  }

  validateFhirClaim(raw: unknown): void {
    const errors = this.collectClaimValidationErrors(raw, 'Claim');
    if (errors.length > 0) {
      throw new UnprocessableEntityException({
        resourceType: 'OperationOutcome',
        issue: errors.map((details) => ({
          severity: 'error',
          code: 'structure',
          diagnostics: details,
        })),
      });
    }
  }

  validateFhirBundle(raw: unknown): Array<Record<string, unknown>> {
    const issues: string[] = [];
    if (!raw || typeof raw !== 'object') {
      throw new UnprocessableEntityException({
        resourceType: 'OperationOutcome',
        issue: [
          {
            severity: 'error',
            code: 'structure',
            diagnostics: 'FHIR Bundle must be an object',
          },
        ],
      });
    }
    const bundle = raw as Record<string, unknown>;
    if (bundle.resourceType !== 'Bundle') {
      issues.push('Bundle.resourceType must equal "Bundle"');
    }
    const entries = Array.isArray(bundle.entry) ? bundle.entry : [];
    const claims: Array<Record<string, unknown>> = [];
    entries.forEach((entry, idx) => {
      const rec =
        entry && typeof entry === 'object'
          ? ((entry as Record<string, unknown>).resource as Record<
              string,
              unknown
            >)
          : null;
      if (rec?.resourceType === 'Claim') {
        claims.push(rec);
        issues.push(
          ...this.collectClaimValidationErrors(rec, `Bundle.entry[${idx}]`),
        );
      }
    });
    if (claims.length === 0) {
      issues.push('FHIR Bundle must contain at least one Claim resource');
    }
    if (issues.length > 0) {
      throw new UnprocessableEntityException({
        resourceType: 'OperationOutcome',
        issue: issues.map((diagnostics) => ({
          severity: 'error',
          code: 'structure',
          diagnostics,
        })),
      });
    }
    return claims;
  }

  private collectClaimValidationErrors(
    raw: unknown,
    prefix: string,
  ): string[] {
    const errors: string[] = [];
    if (!raw || typeof raw !== 'object') {
      return [`${prefix}: Claim must be an object`];
    }
    const claim = raw as Record<string, unknown>;
    if (claim.resourceType !== 'Claim') {
      errors.push(`${prefix}.resourceType must be "Claim"`);
    }
    if (claim.status !== 'active') {
      errors.push(`${prefix}.status must be "active"`);
    }
    if (claim.use !== 'claim' && claim.use !== 'preauthorization') {
      errors.push(`${prefix}.use must be "claim" or "preauthorization"`);
    }
    const priority = claim.priority as
      | { coding?: Array<{ code?: string }> }
      | undefined;
    if (!priority?.coding?.[0]?.code) {
      errors.push(`${prefix}.priority.coding[0].code is required`);
    }
    const insurance = Array.isArray(claim.insurance) ? claim.insurance : [];
    const hasFocalCoverage = insurance.some(
      (ins: any) => ins?.focal === true && ins?.coverage?.reference,
    );
    if (!hasFocalCoverage) {
      errors.push(
        `${prefix}.insurance must include at least one focal=true item with coverage.reference`,
      );
    }
    const diagnosis = Array.isArray(claim.diagnosis) ? claim.diagnosis : [];
    const hasIcd10 = diagnosis.some(
      (diag: any) => diag?.diagnosisCodeableConcept?.coding?.[0]?.code,
    );
    if (!hasIcd10) {
      errors.push(
        `${prefix}.diagnosis[0].diagnosisCodeableConcept.coding[0].code is required`,
      );
    }
    const items = Array.isArray(claim.item) ? claim.item : [];
    if (items.length === 0) {
      errors.push(`${prefix}.item must include at least one service line`);
    } else {
      items.forEach((it: any, idx: number) => {
        if (!it?.productOrService?.coding?.[0]?.code) {
          errors.push(
            `${prefix}.item[${idx}].productOrService.coding[0].code is required`,
          );
        }
        if (
          typeof it?.net?.value !== 'number' ||
          !Number.isFinite(it.net.value) ||
          it.net.value <= 0
        ) {
          errors.push(
            `${prefix}.item[${idx}].net.value must be a positive numeric Money value`,
          );
        }
      });
    }
    const total = claim.total as
      | { value?: unknown; currency?: unknown }
      | undefined;
    if (
      typeof total?.value !== 'number' ||
      !Number.isFinite(total.value) ||
      total.value <= 0
    ) {
      errors.push(
        `${prefix}.total.value must be a positive numeric Money value`,
      );
    }
    if (typeof total?.currency !== 'string' || !total.currency.trim()) {
      errors.push(`${prefix}.total.currency is required`);
    }
    return errors;
  }

  buildCapabilityStatement(baseUrl?: string) {
    const normalizedBase = baseUrl?.replace(/\/+$/, '');
    return {
      resourceType: 'CapabilityStatement',
      id: 'saraya-nchic-r4',
      ...(normalizedBase ? { url: `${normalizedBase}/api/v1/fhir/metadata` } : {}),
      version: '3.0.0',
      name: 'SarayaNationalClearinghouseCapabilityStatement',
      title: 'Saraya National Health Insurance Clearinghouse (NCHIC) FHIR R4',
      status: 'active',
      experimental: false,
      date: '2026-12-04',
      publisher: 'Saraya Health Clearinghouse Operator',
      kind: 'instance',
      software: {
        name: 'Saraya NCHIC',
        version: '3.0.0',
      },
      implementation: {
        description:
          'Neutral Libya National Health Insurance Clearinghouse — Providers (SARAYA_ERP & EXTERNAL_HIS), Payers, PHIF & LISA Supervision',
        ...(normalizedBase ? { url: `${normalizedBase}/api/v1/fhir` } : {}),
      },
      fhirVersion: '4.0.1',
      format: ['application/fhir+json', 'json'],
      rest: [
        {
          mode: 'server',
          security: {
            cors: true,
            service: [
              {
                coding: [
                  {
                    system:
                      'http://terminology.hl7.org/CodeSystem/restful-security-service',
                    code: 'OAuth',
                    display: 'OAuth2 client_credentials + mTLS + HMAC-SHA256',
                  },
                ],
              },
            ],
            description:
              'Authenticate via POST /api/v1/oauth/token with client_credentials with client TLS certificates for certificate-bound credentials; verify webhook payloads via X-Saraya-Signature (HMAC-SHA256).',
          },
          documentation: 'FHIR R4 payloads are exchanged through the provider and payer workflow APIs. The FHIR endpoint provides capability discovery only.',
        },
      ],
    };
  }

  buildCommunicationRequestResource(input: {
    id: string;
    communicationNumber: string;
    targetType: 'PRE_AUTH' | 'CLAIM' | 'APPEAL';
    targetRef: string;
    payerCode: string;
    payerName: string;
    providerCode: string;
    providerName: string;
    category: string;
    questionText: string;
    dueAtIso?: string | null;
    createdIso?: string;
  }) {
    return {
      resourceType: 'CommunicationRequest',
      id: input.id,
      identifier: [
        {
          system: 'https://nchic.gov.ly/fhir/communication-number',
          value: input.communicationNumber,
        },
      ],
      status: 'active',
      category: [
        {
          coding: [
            {
              system: 'https://nchic.gov.ly/fhir/communication-category',
              code: input.category,
            },
          ],
        },
      ],
      about: [
        {
          reference: input.targetRef,
          display: input.targetType,
        },
      ],
      sender: {
        reference: `Organization/${input.payerCode}`,
        display: input.payerName,
      },
      recipient: [
        {
          reference: `Organization/${input.providerCode}`,
          display: input.providerName,
        },
      ],
      authoredOn: input.createdIso || new Date().toISOString(),
      ...(input.dueAtIso ? { occurrenceDateTime: input.dueAtIso } : {}),
      payload: [
        {
          contentString: input.questionText,
        },
      ],
    };
  }

  buildCommunicationResource(input: {
    id: string;
    communicationNumber: string;
    basedOnRequestRef: string;
    aboutRef: string;
    providerCode: string;
    providerName: string;
    payerCode: string;
    payerName: string;
    responseText: string;
    respondedIso?: string;
    attachments?: Array<{
      filename: string;
      contentType: string;
      sha256: string;
      sizeBytes: number;
      referenceUrl?: string;
    }>;
  }) {
    return {
      resourceType: 'Communication',
      id: input.id,
      identifier: [
        {
          system: 'https://nchic.gov.ly/fhir/communication-number',
          value: input.communicationNumber,
        },
      ],
      basedOn: [{ reference: input.basedOnRequestRef }],
      about: [{ reference: input.aboutRef }],
      status: 'completed',
      sent: input.respondedIso || new Date().toISOString(),
      sender: {
        reference: `Organization/${input.providerCode}`,
        display: input.providerName,
      },
      recipient: [
        {
          reference: `Organization/${input.payerCode}`,
          display: input.payerName,
        },
      ],
      payload: [
        {
          contentString: input.responseText,
        },
        ...(input.attachments ?? []).map((att) => ({
          contentAttachment: {
            contentType: att.contentType,
            title: att.filename,
            size: att.sizeBytes,
            extension: [{
              url: 'https://nchic.gov.ly/fhir/StructureDefinition/attachment-sha256',
              valueBase64Binary: Buffer.from(att.sha256, 'hex').toString('base64'),
            }],
            ...(att.referenceUrl ? { url: att.referenceUrl } : {}),
          },
        })),
      ],
    };
  }
}
