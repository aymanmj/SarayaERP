import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { Money, type MoneyValue } from '../common/utils/money.util';
import {
  buildCanonicalExamples,
  getImplementationGuideSummary,
  ICD10_PATTERN,
  LIBYA_CODE_SYSTEMS,
  LIBYA_FHIR_PROFILES,
  NCHIC_ERROR_SYSTEM,
  NCHIC_IG_CANONICAL,
  type CanonicalExampleEntry,
  type LibyaCodeSystem,
  type LibyaStructureDefinition,
} from './libya-national-profiles';

export interface OperationOutcomeIssue {
  severity: 'error' | 'warning' | 'information';
  code: string;
  details?: {
    coding: Array<{ system: string; code: string; display: string }>;
  };
  diagnostics: string;
  expression?: string[];
}

export interface FhirOperationOutcome {
  resourceType: 'OperationOutcome';
  issue: OperationOutcomeIssue[];
}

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
      implementationGuide: [NCHIC_IG_CANONICAL],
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
          operation: [
            {
              name: 'validate',
              definition:
                'http://hl7.org/fhir/OperationDefinition/Resource-validate',
              documentation:
                'Validate FHIR R4 payloads against Libya NCHIC national profiles via POST /api/v1/fhir/$validate',
            },
          ],
          documentation: 'FHIR R4 payloads are exchanged through the provider and payer workflow APIs. The FHIR endpoint provides capability discovery only.',
        },
      ],
    };
  }

  getImplementationGuide(baseUrl?: string) {
    return getImplementationGuideSummary(baseUrl);
  }

  listProfiles(): LibyaStructureDefinition[] {
    return LIBYA_FHIR_PROFILES;
  }

  getProfileById(id: string): LibyaStructureDefinition | undefined {
    return LIBYA_FHIR_PROFILES.find((p) => p.id === id);
  }

  listCodeSystems(): LibyaCodeSystem[] {
    return LIBYA_CODE_SYSTEMS;
  }

  getCodeSystemById(id: string): LibyaCodeSystem | undefined {
    return LIBYA_CODE_SYSTEMS.find((cs) => cs.id === id);
  }

  listExamples(): CanonicalExampleEntry[] {
    return buildCanonicalExamples(this);
  }

  getExampleByName(name: string): CanonicalExampleEntry | undefined {
    return buildCanonicalExamples(this).find((ex) => ex.name === name);
  }

  /**
   * Standard FHIR R4 `$validate` operation against Libya NCHIC national profiles.
   * Always returns an OperationOutcome (never throws for validation issues).
   */
  validateResource(payload: unknown): FhirOperationOutcome {
    const issues: OperationOutcomeIssue[] = [];
    const pushIssue = (
      severity: 'error' | 'warning' | 'information',
      code: string,
      nchicCode: string,
      display: string,
      diagnostics: string,
      expression: string,
    ) => {
      issues.push({
        severity,
        code,
        details: {
          coding: [{ system: NCHIC_ERROR_SYSTEM, code: nchicCode, display }],
        },
        diagnostics,
        expression: [expression],
      });
    };

    const isRef = (val: unknown, allowedPrefix?: string): boolean => {
      if (!val || typeof val !== 'object') return false;
      const ref = (val as Record<string, unknown>).reference;
      if (typeof ref !== 'string' || !ref.trim()) return false;
      if (allowedPrefix) return ref.startsWith(`${allowedPrefix}/`) && ref.length > allowedPrefix.length + 1;
      return /^[A-Z][A-Za-z]+\/.+/.test(ref);
    };

    const validateMoney = (
      raw: unknown,
      path: string,
      requirePositive: boolean,
    ): { valid: boolean; value?: number; currency?: string } => {
      if (!raw || typeof raw !== 'object') {
        pushIssue('error', 'required', 'NCHIC-ERR-002', 'Missing Money object', `${path} must be a Money object — المبلغ مطلوب`, path);
        return { valid: false };
      }
      const m = raw as Record<string, unknown>;
      const val = m.value;
      const curr = m.currency;
      let ok = true;
      if (typeof curr !== 'string' || !curr.trim()) {
        pushIssue('error', 'required', 'NCHIC-ERR-006', 'Missing currency code', `${path}.currency is required — رمز العملة مطلوب`, `${path}.currency`);
        ok = false;
      } else if (curr.trim().toUpperCase() !== 'LYD') {
        pushIssue('warning', 'business-rule', 'NCHIC-ERR-006', 'Non-LYD currency', `${path}.currency "${curr}" differs from national settlement currency LYD — العملة تختلف عن الدينار الليبي LYD`, `${path}.currency`);
      }
      if (
        typeof val !== 'number' ||
        !Number.isFinite(val) ||
        (requirePositive ? val <= 0 : val < 0)
      ) {
        pushIssue(
          'error',
          'value',
          'NCHIC-ERR-004',
          'Invalid Money value',
          `${path}.value must be a finite ${requirePositive ? 'positive' : 'non-negative'} numeric Money value — قيمة مالية غير صالحة`,
          `${path}.value`,
        );
        return { valid: false, currency: typeof curr === 'string' ? curr : undefined };
      }
      if (typeof curr === 'string' && curr.trim().toUpperCase() === 'LYD') {
        const dp = Money.decimal(val).decimalPlaces();
        if (dp > 3) {
          pushIssue(
            'error',
            'value',
            'NCHIC-ERR-004',
            'LYD exceeds 3 decimals',
            `${path}.value (${val}) exceeds 3 decimal places for LYD — الدينار الليبي يقبل 3 خانات عشرية كحد أقصى`,
            `${path}.value`,
          );
          ok = false;
        }
      }
      return { valid: ok, value: val, currency: typeof curr === 'string' ? curr : undefined };
    };

    const validateOne = (raw: unknown, prefix: string): string => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        pushIssue('error', 'structure', 'NCHIC-ERR-001', 'Invalid FHIR resource object', `${prefix} must be a JSON object — يجب أن يكون المورد كائن JSON`, prefix);
        return 'Unknown';
      }
      const res = raw as Record<string, unknown>;
      const rt = res.resourceType;
      if (typeof rt !== 'string' || !rt.trim()) {
        pushIssue('error', 'required', 'NCHIC-ERR-001', 'Missing resourceType', `${prefix}.resourceType is required — حقل resourceType مطلوب`, `${prefix}.resourceType`);
        return 'Unknown';
      }

      if (rt === 'Bundle') {
        if (typeof res.type !== 'string' || !res.type.trim()) {
          pushIssue('error', 'required', 'NCHIC-ERR-011', 'Missing Bundle.type', `${prefix}.type is required — نوع الحزمة مطلوب`, `${prefix}.type`);
        }
        const entries = Array.isArray(res.entry) ? res.entry : [];
        if (entries.length === 0) {
          pushIssue('error', 'structure', 'NCHIC-ERR-011', 'Empty Bundle.entry', `${prefix}.entry must contain at least one resource — الحزمة فارغة`, `${prefix}.entry`);
        } else {
          entries.forEach((entry, idx) => {
            const entryObj = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
            validateOne(entryObj?.resource, `${prefix}.entry[${idx}].resource`);
          });
        }
        return 'Bundle';
      }

      if (rt === 'Claim') {
        const use = res.use;
        const profile = use === 'preauthorization' ? 'LibyaNationalPreAuth' : 'LibyaNationalClaim';
        if (res.status !== 'active') {
          pushIssue('error', 'value', 'NCHIC-ERR-002', 'Claim.status must be active', `${prefix}.status must equal "active" — الحالة يجب أن تكون active`, `${prefix}.status`);
        }
        if (use !== 'claim' && use !== 'preauthorization') {
          pushIssue('error', 'value', 'NCHIC-ERR-002', 'Invalid Claim.use', `${prefix}.use must be "claim" or "preauthorization"`, `${prefix}.use`);
        }
        if (!isRef(res.patient, 'Patient')) {
          pushIssue('error', 'required', 'NCHIC-ERR-002', 'Invalid Claim.patient ref', `${prefix}.patient.reference must start with "Patient/"`, `${prefix}.patient.reference`);
        }
        if (!isRef(res.insurer, 'Organization')) {
          pushIssue('error', 'required', 'NCHIC-ERR-002', 'Invalid Claim.insurer ref', `${prefix}.insurer.reference must start with "Organization/"`, `${prefix}.insurer.reference`);
        }
        if (!isRef(res.provider, 'Organization')) {
          pushIssue('error', 'required', 'NCHIC-ERR-002', 'Invalid Claim.provider ref', `${prefix}.provider.reference must start with "Organization/"`, `${prefix}.provider.reference`);
        }
        const priority = res.priority as { coding?: Array<{ code?: string }> } | undefined;
        if (!priority?.coding?.[0]?.code) {
          pushIssue('error', 'required', 'NCHIC-ERR-002', 'Missing Claim.priority', `${prefix}.priority.coding[0].code is required`, `${prefix}.priority`);
        }
        const insurance = Array.isArray(res.insurance) ? res.insurance : [];
        const hasFocal = insurance.some(
          (ins: unknown) =>
            ins &&
            typeof ins === 'object' &&
            (ins as Record<string, unknown>).focal === true &&
            isRef((ins as Record<string, unknown>).coverage, 'Coverage'),
        );
        if (!hasFocal) {
          pushIssue('error', 'required', 'NCHIC-ERR-002', 'Missing focal Coverage', `${prefix}.insurance must include a focal=true Coverage reference`, `${prefix}.insurance`);
        }
        const diagnoses = Array.isArray(res.diagnosis) ? res.diagnosis : [];
        if (diagnoses.length === 0) {
          pushIssue('error', 'required', 'NCHIC-ERR-003', 'Missing ICD-10 diagnosis', `${prefix}.diagnosis must include at least one ICD-10 diagnosis`, `${prefix}.diagnosis`);
        } else {
          diagnoses.forEach((diag, idx) => {
            const dObj = diag && typeof diag === 'object' ? (diag as { diagnosisCodeableConcept?: { coding?: Array<{ code?: string }> } }) : null;
            const code = dObj?.diagnosisCodeableConcept?.coding?.[0]?.code;
            if (typeof code !== 'string' || !ICD10_PATTERN.test(code)) {
              pushIssue(
                'error',
                'code-invalid',
                'NCHIC-ERR-003',
                'Invalid ICD-10 code',
                `${prefix}.diagnosis[${idx}] code "${String(code ?? '')}" does not match ICD-10 format — رمز التشخيص غير صالح`,
                `${prefix}.diagnosis[${idx}].diagnosisCodeableConcept.coding[0].code`,
              );
            }
          });
        }
        const items = Array.isArray(res.item) ? res.item : [];
        let lineSum = Money.decimal(0);
        let allLinesNumeric = true;
        if (items.length === 0) {
          pushIssue('error', 'required', 'NCHIC-ERR-002', 'Missing Claim.item', `${prefix}.item must include at least one service line`, `${prefix}.item`);
          allLinesNumeric = false;
        } else {
          items.forEach((it, idx) => {
            const itemObj = it && typeof it === 'object' ? (it as Record<string, unknown>) : null;
            const svc = itemObj?.productOrService as { coding?: Array<{ code?: string }> } | undefined;
            if (!svc?.coding?.[0]?.code) {
              pushIssue('error', 'required', 'NCHIC-ERR-002', 'Missing service code', `${prefix}.item[${idx}].productOrService.coding[0].code is required`, `${prefix}.item[${idx}].productOrService`);
            }
            const netCheck = validateMoney(itemObj?.net, `${prefix}.item[${idx}].net`, true);
            if (netCheck.valid && netCheck.value !== undefined) {
              lineSum = lineSum.plus(Money.decimal(netCheck.value));
            } else {
              allLinesNumeric = false;
            }
          });
        }
        const totalCheck = validateMoney(res.total, `${prefix}.total`, true);
        if (allLinesNumeric && totalCheck.valid && totalCheck.value !== undefined) {
          const totalDec = Money.decimal(totalCheck.value);
          if (!lineSum.eq(totalDec)) {
            pushIssue(
              'error',
              'business-rule',
              'NCHIC-ERR-005',
              'Claim total mismatch',
              `${prefix}.total (${totalDec.toFixed(3)}) does not equal sum of item nets (${lineSum.toFixed(3)}) — إجمالي المطالبة لا يطابق مجموع البنود`,
              `${prefix}.total.value`,
            );
          }
        }
        return profile;
      }

      if (rt === 'ClaimResponse') {
        const outcome = res.outcome;
        if (outcome !== 'complete' && outcome !== 'partial' && outcome !== 'error' && outcome !== 'queued') {
          pushIssue('error', 'value', 'NCHIC-ERR-008', 'Invalid ClaimResponse.outcome', `${prefix}.outcome must be complete | partial | error | queued`, `${prefix}.outcome`);
        }
        if (!isRef(res.request, 'Claim')) {
          pushIssue('error', 'required', 'NCHIC-ERR-008', 'Missing ClaimResponse.request ref', `${prefix}.request.reference must start with "Claim/"`, `${prefix}.request.reference`);
        }
        if (!isRef(res.insurer, 'Organization')) {
          pushIssue('error', 'required', 'NCHIC-ERR-008', 'Missing ClaimResponse.insurer ref', `${prefix}.insurer.reference must start with "Organization/"`, `${prefix}.insurer.reference`);
        }
        const items = Array.isArray(res.item) ? res.item : [];
        if (items.length === 0) {
          pushIssue('error', 'required', 'NCHIC-ERR-008', 'Missing ClaimResponse.item', `${prefix}.item must include at least one adjudication entry`, `${prefix}.item`);
        }
        if (outcome === 'error') {
          const errs = Array.isArray(res.error) ? res.error : [];
          const hasCode = errs.some((e: unknown) => {
            const c = e && typeof e === 'object' ? (e as { code?: { coding?: Array<{ code?: string }> } }).code?.coding?.[0]?.code : undefined;
            return typeof c === 'string' && c.trim().length > 0;
          });
          if (!hasCode) {
            pushIssue('error', 'required', 'NCHIC-ERR-008', 'Missing denial code', `${prefix}.error[0].code.coding[0].code is required when outcome=error — رمز الرفض مطلوب`, `${prefix}.error`);
          }
        }
        return 'LibyaNationalClaimResponse';
      }

      if (rt === 'Coverage') {
        if (typeof res.status !== 'string' || !res.status.trim()) {
          pushIssue('error', 'required', 'NCHIC-ERR-002', 'Missing Coverage.status', `${prefix}.status is required`, `${prefix}.status`);
        }
        if (typeof res.subscriberId !== 'string' || !res.subscriberId.trim()) {
          pushIssue('error', 'required', 'NCHIC-ERR-002', 'Missing Coverage.subscriberId', `${prefix}.subscriberId is required`, `${prefix}.subscriberId`);
        }
        if (!isRef(res.beneficiary, 'Patient')) {
          pushIssue('error', 'required', 'NCHIC-ERR-002', 'Invalid Coverage.beneficiary ref', `${prefix}.beneficiary.reference must start with "Patient/"`, `${prefix}.beneficiary.reference`);
        }
        const payors = Array.isArray(res.payor) ? res.payor : [];
        if (!payors.some((p) => isRef(p, 'Organization'))) {
          pushIssue('error', 'required', 'NCHIC-ERR-002', 'Invalid Coverage.payor ref', `${prefix}.payor must contain an Organization reference`, `${prefix}.payor`);
        }
        const period = res.period as { start?: unknown; end?: unknown } | undefined;
        if (typeof period?.start !== 'string' || typeof period?.end !== 'string') {
          pushIssue('error', 'required', 'NCHIC-ERR-002', 'Missing Coverage.period', `${prefix}.period.start and end are required`, `${prefix}.period`);
        }
        return 'LibyaNationalCoverage';
      }

      if (rt === 'PaymentReconciliation') {
        if (res.status !== 'active') {
          pushIssue('error', 'value', 'NCHIC-ERR-002', 'PaymentReconciliation.status must be active', `${prefix}.status must equal "active"`, `${prefix}.status`);
        }
        if (typeof res.paymentDate !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(res.paymentDate)) {
          pushIssue('error', 'required', 'NCHIC-ERR-002', 'Missing PaymentReconciliation.paymentDate', `${prefix}.paymentDate must be ISO YYYY-MM-DD`, `${prefix}.paymentDate`);
        }
        const paymentId = res.paymentIdentifier as { value?: unknown } | undefined;
        if (typeof paymentId?.value !== 'string' || !paymentId.value.trim()) {
          pushIssue('error', 'required', 'NCHIC-ERR-002', 'Missing paymentIdentifier', `${prefix}.paymentIdentifier.value is required`, `${prefix}.paymentIdentifier`);
        }
        const netCheck = validateMoney(res.paymentAmount, `${prefix}.paymentAmount`, false);
        const details = Array.isArray(res.detail) ? res.detail : [];
        if (details.length === 0) {
          pushIssue('error', 'required', 'NCHIC-ERR-009', 'Missing PaymentReconciliation.detail', `${prefix}.detail must include gross approved and fee breakdown`, `${prefix}.detail`);
        } else {
          let gross: ReturnType<typeof Money.decimal> | null = null;
          let fee = Money.decimal(0);
          details.forEach((det, idx) => {
            const dObj = det && typeof det === 'object' ? (det as Record<string, unknown>) : null;
            const code = (dObj?.type as { coding?: Array<{ code?: string }> } | undefined)?.coding?.[0]?.code;
            const amtCheck = validateMoney(dObj?.amount, `${prefix}.detail[${idx}].amount`, false);
            if (amtCheck.valid && amtCheck.value !== undefined) {
              if (code === 'payment') {
                gross = (gross ?? Money.decimal(0)).plus(Money.decimal(amtCheck.value));
              } else if (
                code === 'adjustment' ||
                code === 'advance' ||
                code === 'fee' ||
                code === 'clearing-fee'
              ) {
                fee = fee.plus(Money.decimal(amtCheck.value));
              }
            }
          });
          if (gross !== null && netCheck.valid && netCheck.value !== undefined) {
            const expectedNet = (gross as ReturnType<typeof Money.decimal>).minus(fee);
            const actualNet = Money.decimal(netCheck.value);
            if (!expectedNet.eq(actualNet)) {
              pushIssue(
                'error',
                'business-rule',
                'NCHIC-ERR-009',
                'ERA net payout mismatch',
                `${prefix}.paymentAmount (${actualNet.toFixed(3)}) must equal gross - fee (${expectedNet.toFixed(3)}) — صافي التسوية غير متوازن`,
                `${prefix}.paymentAmount.value`,
              );
            }
          }
        }
        return 'LibyaNationalPaymentReconciliation';
      }

      if (rt === 'CommunicationRequest' || rt === 'Communication') {
        const about = Array.isArray(res.about) ? res.about : [];
        if (about.length === 0 || !about.some((a) => isRef(a))) {
          pushIssue('error', 'required', 'NCHIC-ERR-010', 'Missing about reference', `${prefix}.about must reference target Claim/PreAuth/Appeal`, `${prefix}.about`);
        }
        if (rt === 'Communication') {
          const basedOn = Array.isArray(res.basedOn) ? res.basedOn : [];
          if (!basedOn.some((b) => isRef(b, 'CommunicationRequest'))) {
            pushIssue('error', 'required', 'NCHIC-ERR-010', 'Missing basedOn reference', `${prefix}.basedOn must reference CommunicationRequest/<id>`, `${prefix}.basedOn`);
          }
        }
        const payloads = Array.isArray(res.payload) ? res.payload : [];
        if (payloads.length === 0) {
          pushIssue('error', 'required', 'NCHIC-ERR-010', 'Empty communication payload', `${prefix}.payload must contain at least one text or attachment entry`, `${prefix}.payload`);
        } else {
          payloads.forEach((entry, idx) => {
            const att = entry && typeof entry === 'object' ? (entry as { contentAttachment?: { extension?: Array<{ url?: string; valueBase64Binary?: unknown }> } }).contentAttachment : undefined;
            const shaExt = att?.extension?.find((ext) => ext.url === 'https://nchic.gov.ly/fhir/StructureDefinition/attachment-sha256');
            if (shaExt) {
              const rawB64 = shaExt.valueBase64Binary;
              const decoded = typeof rawB64 === 'string' && rawB64.trim() ? Buffer.from(rawB64, 'base64') : null;
              if (!decoded || decoded.length !== 32) {
                pushIssue(
                  'error',
                  'value',
                  'NCHIC-ERR-007',
                  'Invalid attachment SHA-256',
                  `${prefix}.payload[${idx}] attachment-sha256 must decode to exactly 32 bytes — بصمة SHA-256 للمرفق غير صالحة`,
                  `${prefix}.payload[${idx}].contentAttachment.extension`,
                );
              }
            }
          });
        }
        return rt === 'CommunicationRequest'
          ? 'LibyaNationalCommunicationRequest'
          : 'LibyaNationalCommunication';
      }

      pushIssue(
        'error',
        'not-supported',
        'NCHIC-ERR-001',
        'Unsupported resourceType',
        `${prefix}.resourceType "${rt}" is not supported by Libya NCHIC IG v1.0.0 — نوع المورد غير مدعوم`,
        `${prefix}.resourceType`,
      );
      return rt;
    };

    const profileName = validateOne(payload, 'Resource');
    const hasError = issues.some((i) => i.severity === 'error');
    if (!hasError) {
      issues.push({
        severity: 'information',
        code: 'informational',
        diagnostics: `Resource conforms to Libya NCHIC FHIR R4 profile (${profileName}) — المورد مطابق للملف الوطني الليبي`,
      });
    }

    return {
      resourceType: 'OperationOutcome',
      issue: issues,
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
