import type { FhirR4Service } from './fhir-r4.service';

export const NCHIC_IG_VERSION = '1.0.0';
export const NCHIC_FHIR_VERSION = '4.0.1';
export const NCHIC_CANONICAL_BASE = 'https://nchic.gov.ly/fhir';
export const NCHIC_IG_CANONICAL = `${NCHIC_CANONICAL_BASE}/ImplementationGuide/libya-nchic-r4|${NCHIC_IG_VERSION}`;
export const NCHIC_ERROR_SYSTEM = `${NCHIC_CANONICAL_BASE}/CodeSystem/nchic-error-codes`;
export const NCHIC_DENIAL_SYSTEM = `${NCHIC_CANONICAL_BASE}/CodeSystem/nchic-denial-reasons`;
export const NCHIC_SERVICE_CATEGORY_SYSTEM = `${NCHIC_CANONICAL_BASE}/CodeSystem/nchic-service-categories`;
export const NCHIC_COMMUNICATION_CATEGORY_SYSTEM = `${NCHIC_CANONICAL_BASE}/CodeSystem/nchic-communication-categories`;
export const NCHIC_CURRENCY_POLICY_SYSTEM = `${NCHIC_CANONICAL_BASE}/CodeSystem/nchic-currency-policy`;
export const ICD10_PATTERN = /^[A-TV-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$/;

export interface FhirProfileElement {
  id: string;
  path: string;
  min: number;
  max: string;
  short: string;
  type?: Array<{ code: string; targetProfile?: string[] }>;
  binding?: { strength: 'required' | 'extensible' | 'preferred'; valueSet: string };
}

export interface LibyaStructureDefinition {
  resourceType: 'StructureDefinition';
  id: string;
  url: string;
  version: string;
  name: string;
  title: string;
  status: 'active';
  date: string;
  publisher: string;
  description: string;
  fhirVersion: '4.0.1';
  kind: 'resource';
  abstract: false;
  type: string;
  baseDefinition: string;
  derivation: 'constraint';
  differential: {
    element: FhirProfileElement[];
  };
}

export interface LibyaCodeSystemConcept {
  code: string;
  display: string;
  definition: string;
  designation: Array<{
    language: 'ar';
    value: string;
  }>;
  property?: Array<{
    code: string;
    valueString?: string;
    valueInteger?: number;
  }>;
}

export interface LibyaCodeSystem {
  resourceType: 'CodeSystem';
  id: string;
  url: string;
  version: string;
  name: string;
  title: string;
  status: 'active';
  date: string;
  publisher: string;
  description: string;
  content: 'complete';
  caseSensitive: true;
  concept: LibyaCodeSystemConcept[];
}

export interface CanonicalExampleEntry {
  name: string;
  resourceType: string;
  profileId: string;
  expectedValid: boolean;
  expectedErrorCodes: string[];
  descriptionAr: string;
  resource: Record<string, unknown>;
}

const IG_DATE = '2026-12-25';
const IG_PUBLISHER = 'Saraya National Health Insurance Clearinghouse (NCHIC)';

export const LIBYA_FHIR_PROFILES: LibyaStructureDefinition[] = [
  {
    resourceType: 'StructureDefinition',
    id: 'LibyaNationalClaim',
    url: `${NCHIC_CANONICAL_BASE}/StructureDefinition/LibyaNationalClaim`,
    version: NCHIC_IG_VERSION,
    name: 'LibyaNationalClaim',
    title: 'Libya National Health Insurance Claim Profile',
    status: 'active',
    date: IG_DATE,
    publisher: IG_PUBLISHER,
    description:
      'National FHIR R4 Claim profile for institutional and outpatient insurance claims submitted across NCHIC. Requires valid ICD-10 diagnosis, focal Coverage reference, and exact LYD Money line-item sums.',
    fhirVersion: NCHIC_FHIR_VERSION,
    kind: 'resource',
    abstract: false,
    type: 'Claim',
    baseDefinition: 'http://hl7.org/fhir/StructureDefinition/Claim',
    derivation: 'constraint',
    differential: {
      element: [
        { id: 'Claim.status', path: 'Claim.status', min: 1, max: '1', short: 'Must equal active' },
        { id: 'Claim.use', path: 'Claim.use', min: 1, max: '1', short: 'Must equal claim' },
        {
          id: 'Claim.patient',
          path: 'Claim.patient',
          min: 1,
          max: '1',
          short: 'Reference to Patient/<globalPatientId>',
          type: [{ code: 'Reference' }],
        },
        {
          id: 'Claim.insurer',
          path: 'Claim.insurer',
          min: 1,
          max: '1',
          short: 'Reference to Organization/<payerCode>',
          type: [{ code: 'Reference' }],
        },
        {
          id: 'Claim.provider',
          path: 'Claim.provider',
          min: 1,
          max: '1',
          short: 'Reference to Organization/<providerCode>',
          type: [{ code: 'Reference' }],
        },
        { id: 'Claim.priority', path: 'Claim.priority', min: 1, max: '1', short: 'Processing priority coding' },
        {
          id: 'Claim.insurance',
          path: 'Claim.insurance',
          min: 1,
          max: '*',
          short: 'Must include at least one focal=true entry referencing Coverage/<id>',
        },
        {
          id: 'Claim.diagnosis',
          path: 'Claim.diagnosis',
          min: 1,
          max: '*',
          short: 'At least one ICD-10 diagnosis code matching ICD10_PATTERN',
          binding: { strength: 'required', valueSet: 'http://hl7.org/fhir/sid/icd-10' },
        },
        {
          id: 'Claim.item',
          path: 'Claim.item',
          min: 1,
          max: '*',
          short: 'One or more billable service lines with positive numeric net Money',
        },
        {
          id: 'Claim.total',
          path: 'Claim.total',
          min: 1,
          max: '1',
          short: 'Positive numeric Money equal to exact sum of item.net (max 3 decimals for LYD)',
          binding: { strength: 'preferred', valueSet: NCHIC_CURRENCY_POLICY_SYSTEM },
        },
      ],
    },
  },
  {
    resourceType: 'StructureDefinition',
    id: 'LibyaNationalPreAuth',
    url: `${NCHIC_CANONICAL_BASE}/StructureDefinition/LibyaNationalPreAuth`,
    version: NCHIC_IG_VERSION,
    name: 'LibyaNationalPreAuth',
    title: 'Libya National Pre-Authorization Profile',
    status: 'active',
    date: IG_DATE,
    publisher: IG_PUBLISHER,
    description:
      'National FHIR R4 Claim profile with use=preauthorization for prior authorization requests and coverage reservation checks.',
    fhirVersion: NCHIC_FHIR_VERSION,
    kind: 'resource',
    abstract: false,
    type: 'Claim',
    baseDefinition: 'http://hl7.org/fhir/StructureDefinition/Claim',
    derivation: 'constraint',
    differential: {
      element: [
        { id: 'Claim.status', path: 'Claim.status', min: 1, max: '1', short: 'Must equal active' },
        { id: 'Claim.use', path: 'Claim.use', min: 1, max: '1', short: 'Must equal preauthorization' },
        { id: 'Claim.priority', path: 'Claim.priority', min: 1, max: '1', short: 'stat | normal | deferred' },
        { id: 'Claim.insurance', path: 'Claim.insurance', min: 1, max: '*', short: 'Focal Coverage reference' },
        { id: 'Claim.diagnosis', path: 'Claim.diagnosis', min: 1, max: '*', short: 'ICD-10 diagnosis code' },
        { id: 'Claim.item', path: 'Claim.item', min: 1, max: '*', short: 'Requested service lines with positive Money' },
        { id: 'Claim.total', path: 'Claim.total', min: 1, max: '1', short: 'Sum of requested service line nets' },
      ],
    },
  },
  {
    resourceType: 'StructureDefinition',
    id: 'LibyaNationalClaimResponse',
    url: `${NCHIC_CANONICAL_BASE}/StructureDefinition/LibyaNationalClaimResponse`,
    version: NCHIC_IG_VERSION,
    name: 'LibyaNationalClaimResponse',
    title: 'Libya National ClaimResponse Profile',
    status: 'active',
    date: IG_DATE,
    publisher: IG_PUBLISHER,
    description:
      'Payer adjudication response for claims and pre-authorizations, capturing outcome, line adjudication amounts, and standardized denial codes.',
    fhirVersion: NCHIC_FHIR_VERSION,
    kind: 'resource',
    abstract: false,
    type: 'ClaimResponse',
    baseDefinition: 'http://hl7.org/fhir/StructureDefinition/ClaimResponse',
    derivation: 'constraint',
    differential: {
      element: [
        { id: 'ClaimResponse.status', path: 'ClaimResponse.status', min: 1, max: '1', short: 'Must equal active' },
        { id: 'ClaimResponse.use', path: 'ClaimResponse.use', min: 1, max: '1', short: 'claim | preauthorization' },
        { id: 'ClaimResponse.outcome', path: 'ClaimResponse.outcome', min: 1, max: '1', short: 'complete | partial | error | queued' },
        { id: 'ClaimResponse.request', path: 'ClaimResponse.request', min: 1, max: '1', short: 'Reference to Claim/<id>' },
        { id: 'ClaimResponse.insurer', path: 'ClaimResponse.insurer', min: 1, max: '1', short: 'Reference to Organization/<payerCode>' },
        { id: 'ClaimResponse.item', path: 'ClaimResponse.item', min: 1, max: '*', short: 'Adjudication amounts per line or summary' },
        {
          id: 'ClaimResponse.error',
          path: 'ClaimResponse.error',
          min: 0,
          max: '*',
          short: 'Required when outcome=error using nchic-denial-reasons',
          binding: { strength: 'extensible', valueSet: NCHIC_DENIAL_SYSTEM },
        },
      ],
    },
  },
  {
    resourceType: 'StructureDefinition',
    id: 'LibyaNationalCoverage',
    url: `${NCHIC_CANONICAL_BASE}/StructureDefinition/LibyaNationalCoverage`,
    version: NCHIC_IG_VERSION,
    name: 'LibyaNationalCoverage',
    title: 'Libya National Coverage Profile',
    status: 'active',
    date: IG_DATE,
    publisher: IG_PUBLISHER,
    description: 'Beneficiary insurance policy and eligibility window representation for Libya NCHIC.',
    fhirVersion: NCHIC_FHIR_VERSION,
    kind: 'resource',
    abstract: false,
    type: 'Coverage',
    baseDefinition: 'http://hl7.org/fhir/StructureDefinition/Coverage',
    derivation: 'constraint',
    differential: {
      element: [
        { id: 'Coverage.status', path: 'Coverage.status', min: 1, max: '1', short: 'active | cancelled | draft | entered-in-error' },
        { id: 'Coverage.subscriberId', path: 'Coverage.subscriberId', min: 1, max: '1', short: 'National member identifier' },
        { id: 'Coverage.beneficiary', path: 'Coverage.beneficiary', min: 1, max: '1', short: 'Reference to Patient/<globalPatientId>' },
        { id: 'Coverage.payor', path: 'Coverage.payor', min: 1, max: '*', short: 'Reference to Organization/<payerCode>' },
        { id: 'Coverage.period', path: 'Coverage.period', min: 1, max: '1', short: 'Policy start and end ISO timestamps' },
      ],
    },
  },
  {
    resourceType: 'StructureDefinition',
    id: 'LibyaNationalPaymentReconciliation',
    url: `${NCHIC_CANONICAL_BASE}/StructureDefinition/LibyaNationalPaymentReconciliation`,
    version: NCHIC_IG_VERSION,
    name: 'LibyaNationalPaymentReconciliation',
    title: 'Libya National PaymentReconciliation (ERA) Profile',
    status: 'active',
    date: IG_DATE,
    publisher: IG_PUBLISHER,
    description:
      'Electronic remittance advice (ERA) tying bank transfer reference, gross approved total, clearing fee deduction, and exact net payable Money.',
    fhirVersion: NCHIC_FHIR_VERSION,
    kind: 'resource',
    abstract: false,
    type: 'PaymentReconciliation',
    baseDefinition: 'http://hl7.org/fhir/StructureDefinition/PaymentReconciliation',
    derivation: 'constraint',
    differential: {
      element: [
        { id: 'PaymentReconciliation.status', path: 'PaymentReconciliation.status', min: 1, max: '1', short: 'Must equal active' },
        { id: 'PaymentReconciliation.paymentDate', path: 'PaymentReconciliation.paymentDate', min: 1, max: '1', short: 'Settlement value date (YYYY-MM-DD)' },
        { id: 'PaymentReconciliation.paymentAmount', path: 'PaymentReconciliation.paymentAmount', min: 1, max: '1', short: 'Net payout equal to gross minus clearing fee' },
        { id: 'PaymentReconciliation.paymentIdentifier', path: 'PaymentReconciliation.paymentIdentifier', min: 1, max: '1', short: 'Bank transfer / RTGS reference' },
        { id: 'PaymentReconciliation.detail', path: 'PaymentReconciliation.detail', min: 1, max: '*', short: 'Gross approved and clearing fee breakdown items' },
      ],
    },
  },
  {
    resourceType: 'StructureDefinition',
    id: 'LibyaNationalCommunicationRequest',
    url: `${NCHIC_CANONICAL_BASE}/StructureDefinition/LibyaNationalCommunicationRequest`,
    version: NCHIC_IG_VERSION,
    name: 'LibyaNationalCommunicationRequest',
    title: 'Libya National Clarification Request Profile',
    status: 'active',
    date: IG_DATE,
    publisher: IG_PUBLISHER,
    description: 'Payer-to-provider request for clinical or billing clarification regarding a claim, pre-auth, or appeal.',
    fhirVersion: NCHIC_FHIR_VERSION,
    kind: 'resource',
    abstract: false,
    type: 'CommunicationRequest',
    baseDefinition: 'http://hl7.org/fhir/StructureDefinition/CommunicationRequest',
    derivation: 'constraint',
    differential: {
      element: [
        { id: 'CommunicationRequest.status', path: 'CommunicationRequest.status', min: 1, max: '1', short: 'active | completed | revoked' },
        {
          id: 'CommunicationRequest.category',
          path: 'CommunicationRequest.category',
          min: 1,
          max: '*',
          short: 'Standardized NCHIC communication category',
          binding: { strength: 'extensible', valueSet: NCHIC_COMMUNICATION_CATEGORY_SYSTEM },
        },
        { id: 'CommunicationRequest.about', path: 'CommunicationRequest.about', min: 1, max: '*', short: 'Target Claim/PreAuth/Appeal reference' },
        { id: 'CommunicationRequest.sender', path: 'CommunicationRequest.sender', min: 1, max: '1', short: 'Payer Organization reference' },
        { id: 'CommunicationRequest.recipient', path: 'CommunicationRequest.recipient', min: 1, max: '*', short: 'Provider Organization reference' },
        { id: 'CommunicationRequest.payload', path: 'CommunicationRequest.payload', min: 1, max: '*', short: 'Non-empty question text' },
      ],
    },
  },
  {
    resourceType: 'StructureDefinition',
    id: 'LibyaNationalCommunication',
    url: `${NCHIC_CANONICAL_BASE}/StructureDefinition/LibyaNationalCommunication`,
    version: NCHIC_IG_VERSION,
    name: 'LibyaNationalCommunication',
    title: 'Libya National Clarification Response Profile',
    status: 'active',
    date: IG_DATE,
    publisher: IG_PUBLISHER,
    description: 'Provider response to a payer clarification request including optional SHA-256-verified attachments.',
    fhirVersion: NCHIC_FHIR_VERSION,
    kind: 'resource',
    abstract: false,
    type: 'Communication',
    baseDefinition: 'http://hl7.org/fhir/StructureDefinition/Communication',
    derivation: 'constraint',
    differential: {
      element: [
        { id: 'Communication.status', path: 'Communication.status', min: 1, max: '1', short: 'Must equal completed' },
        { id: 'Communication.basedOn', path: 'Communication.basedOn', min: 1, max: '*', short: 'Reference to CommunicationRequest/<id>' },
        { id: 'Communication.about', path: 'Communication.about', min: 1, max: '*', short: 'Reference to target Claim/PreAuth/Appeal' },
        { id: 'Communication.sender', path: 'Communication.sender', min: 1, max: '1', short: 'Provider Organization reference' },
        { id: 'Communication.recipient', path: 'Communication.recipient', min: 1, max: '*', short: 'Payer Organization reference' },
        { id: 'Communication.payload', path: 'Communication.payload', min: 1, max: '*', short: 'Response text and optional SHA-256 verified attachments' },
      ],
    },
  },
];

export const LIBYA_CODE_SYSTEMS: LibyaCodeSystem[] = [
  {
    resourceType: 'CodeSystem',
    id: 'nchic-error-codes',
    url: NCHIC_ERROR_SYSTEM,
    version: NCHIC_IG_VERSION,
    name: 'NchicErrorCodes',
    title: 'NCHIC Standardized Validation & API Error Codes',
    status: 'active',
    date: IG_DATE,
    publisher: IG_PUBLISHER,
    description: 'Canonical bilingual error codes returned inside FHIR R4 OperationOutcome responses.',
    content: 'complete',
    caseSensitive: true,
    concept: [
      { code: 'NCHIC-ERR-001', display: 'Unsupported or missing resourceType', definition: 'Payload must be an object with a supported FHIR R4 resourceType.', designation: [{ language: 'ar', value: 'نوع المورد غير مدعوم أو مفقود' }], property: [{ code: 'httpStatus', valueInteger: 422 }] },
      { code: 'NCHIC-ERR-002', display: 'Missing required element or invalid reference', definition: 'A mandatory FHIR field is absent or a Reference does not follow <ResourceType>/<id>.', designation: [{ language: 'ar', value: 'حقل إلزامي مفقود أو مرجع غير صالح' }], property: [{ code: 'httpStatus', valueInteger: 422 }] },
      { code: 'NCHIC-ERR-003', display: 'Invalid ICD-10 diagnosis code', definition: 'Diagnosis coding must match standard ICD-10 syntax (e.g., E11.9, I20.9).', designation: [{ language: 'ar', value: 'رمز التشخيص ICD-10 غير صالح' }], property: [{ code: 'httpStatus', valueInteger: 422 }] },
      { code: 'NCHIC-ERR-004', display: 'Invalid Money precision or sign', definition: 'Money.value must be a finite numeric value with at most 3 decimals for LYD.', designation: [{ language: 'ar', value: 'قيمة مالية غير صالحة أو تتجاوز 3 خانات عشرية للدينار الليبي' }], property: [{ code: 'httpStatus', valueInteger: 422 }] },
      { code: 'NCHIC-ERR-005', display: 'Claim total does not equal sum of item nets', definition: 'Claim.total.value must exactly match the sum of Claim.item[].net.value using decimal arithmetic.', designation: [{ language: 'ar', value: 'إجمالي المطالبة لا يطابق مجموع صافي البنود' }], property: [{ code: 'httpStatus', valueInteger: 422 }] },
      { code: 'NCHIC-ERR-006', display: 'Missing or non-LYD currency code', definition: 'Currency is mandatory; non-LYD values emit a warning for national settlement review.', designation: [{ language: 'ar', value: 'رمز العملة مفقود أو مختلف عن الدينار الليبي LYD' }], property: [{ code: 'httpStatus', valueInteger: 422 }] },
      { code: 'NCHIC-ERR-007', display: 'Invalid attachment SHA-256 extension', definition: 'attachment-sha256 extension must decode from base64 to exactly 32 bytes.', designation: [{ language: 'ar', value: 'بصمة SHA-256 للمرفق غير صالحة' }], property: [{ code: 'httpStatus', valueInteger: 422 }] },
      { code: 'NCHIC-ERR-008', display: 'Invalid ClaimResponse adjudication or denial code', definition: 'ClaimResponse requires valid outcome, request ref, and adjudication items (and denial code when error).', designation: [{ language: 'ar', value: 'رد المطالبة يفتقر لبيانات البت أو رمز الرفض' }], property: [{ code: 'httpStatus', valueInteger: 422 }] },
      { code: 'NCHIC-ERR-009', display: 'PaymentReconciliation arithmetic mismatch', definition: 'Net paymentAmount must equal gross approved amount minus clearing fee.', designation: [{ language: 'ar', value: 'صافي التسوية لا يساوي الإجمالي المعتمد ناقص رسوم المقاصة' }], property: [{ code: 'httpStatus', valueInteger: 422 }] },
      { code: 'NCHIC-ERR-010', display: 'Incomplete Communication payload or target reference', definition: 'CommunicationRequest/Communication must include about reference and non-empty payload.', designation: [{ language: 'ar', value: 'بيانات المراسلة أو المرجع المرتبط غير مكتملة' }], property: [{ code: 'httpStatus', valueInteger: 422 }] },
      { code: 'NCHIC-ERR-011', display: 'Invalid Bundle structure', definition: 'Bundle must include a valid type and non-empty entry array with resource objects.', designation: [{ language: 'ar', value: 'بنية الحزمة Bundle غير صالحة' }], property: [{ code: 'httpStatus', valueInteger: 422 }] },
      { code: 'NCHIC-ERR-012', display: 'Unauthorized OAuth2 or mTLS identity', definition: 'Token expired, invalid client credentials, or certificate DN mismatch.', designation: [{ language: 'ar', value: 'فشل التحقق من الهوية OAuth2 أو شهادة mTLS' }], property: [{ code: 'httpStatus', valueInteger: 401 }] },
      { code: 'NCHIC-ERR-013', display: 'Cross-tenant access forbidden', definition: 'Actor is not authorized to access resources belonging to another provider or payer.', designation: [{ language: 'ar', value: 'محاولة وصول غير مصرح بها لبيانات جهة أخرى' }], property: [{ code: 'httpStatus', valueInteger: 403 }] },
      { code: 'NCHIC-ERR-014', display: 'Duplicate external reference or idempotency conflict', definition: 'External batch/claim identifier already exists with a different payload hash.', designation: [{ language: 'ar', value: 'معرّف خارجي مكرر أو تعارض في مفتاح منع التكرار' }], property: [{ code: 'httpStatus', valueInteger: 409 }] },
      { code: 'NCHIC-ERR-015', display: 'Coverage limit or reservation exceeded', definition: 'Requested amount exceeds available beneficiary annual policy limit or pre-auth reservation.', designation: [{ language: 'ar', value: 'المبلغ المطلوب يتجاوز السقف التأميني المتاح أو الحجز المعتمد' }], property: [{ code: 'httpStatus', valueInteger: 400 }] },
    ],
  },
  {
    resourceType: 'CodeSystem',
    id: 'nchic-denial-reasons',
    url: NCHIC_DENIAL_SYSTEM,
    version: NCHIC_IG_VERSION,
    name: 'NchicDenialReasons',
    title: 'NCHIC Standardized Claim Denial Reason Codes',
    status: 'active',
    date: IG_DATE,
    publisher: IG_PUBLISHER,
    description: 'Standardized payer denial reason codes used across adjudications, appeals, and national analytics.',
    content: 'complete',
    caseSensitive: true,
    concept: [
      { code: 'DENY-NOT-COVERED', display: 'Service not covered under policy', definition: 'Service is excluded by beneficiary plan terms.', designation: [{ language: 'ar', value: 'الخدمة غير مشمولة بالوثيقة' }] },
      { code: 'DENY-NO-PREAUTH', display: 'Missing required prior authorization', definition: 'Service requires approved pre-authorization prior to delivery.', designation: [{ language: 'ar', value: 'موافقة مسبقة مطلوبة وغير مرفقة' }] },
      { code: 'DENY-DUPLICATE', display: 'Duplicate claim or service', definition: 'Identical service already adjudicated for the same beneficiary and date.', designation: [{ language: 'ar', value: 'مطالبة أو خدمة مكررة' }] },
      { code: 'DENY-LIMIT-EXCEEDED', display: 'Benefit limit exceeded', definition: 'Annual or per-service policy cap reached.', designation: [{ language: 'ar', value: 'تجاوز سقف المنفعة أو الحد السنوي' }] },
      { code: 'DENY-CODING-MISMATCH', display: 'Diagnosis/procedure coding mismatch', definition: 'ICD-10 code does not clinically support the billed procedure.', designation: [{ language: 'ar', value: 'عدم توافق بين رمز التشخيص والخدمة' }] },
      { code: 'DENY-EXPIRED-POLICY', display: 'Policy expired or suspended on service date', definition: 'Beneficiary coverage was not active when care was rendered.', designation: [{ language: 'ar', value: 'انتهاء أو تعليق الوثيقة بتاريخ تقديم الخدمة' }] },
      { code: 'DENY-MEDICAL-NECESSITY', display: 'Insufficient medical necessity documentation', definition: 'Supporting clinical evidence did not establish medical necessity.', designation: [{ language: 'ar', value: 'توثيق الضرورة الطبية غير كافٍ' }] },
      { code: 'DENY-LATE-SUBMISSION', display: 'Claim submitted past contractual window', definition: 'Exceeded payer submission deadline after discharge/service.', designation: [{ language: 'ar', value: 'تجاوز المهلة التعاقدية لتقديم المطالبة' }] },
      { code: 'DENY-INVALID-BENEFICIARY', display: 'Beneficiary identity mismatch', definition: 'Member identifier or global MPI identity could not be verified.', designation: [{ language: 'ar', value: 'عدم تطابق بيانات هوية المستفيد' }] },
    ],
  },
  {
    resourceType: 'CodeSystem',
    id: 'nchic-service-categories',
    url: NCHIC_SERVICE_CATEGORY_SYSTEM,
    version: NCHIC_IG_VERSION,
    name: 'NchicServiceCategories',
    title: 'NCHIC Service Category Codes',
    status: 'active',
    date: IG_DATE,
    publisher: IG_PUBLISHER,
    description: 'High-level healthcare service categories for benefits, tariffs, and national utilization reporting.',
    content: 'complete',
    caseSensitive: true,
    concept: [
      { code: 'CONSULT', display: 'Consultation', definition: 'Outpatient or specialist physician consultation.', designation: [{ language: 'ar', value: 'كشف واستشارة طبية' }] },
      { code: 'LAB', display: 'Laboratory', definition: 'Clinical pathology and diagnostic laboratory tests.', designation: [{ language: 'ar', value: 'تحاليل ومختبر' }] },
      { code: 'RAD', display: 'Radiology & Imaging', definition: 'X-ray, ultrasound, CT, MRI, and interventional imaging.', designation: [{ language: 'ar', value: 'أشعة وتصوير طبي' }] },
      { code: 'PHARM', display: 'Pharmacy', definition: 'Dispensed prescription medications and consumables.', designation: [{ language: 'ar', value: 'صيدلية وأدوية' }] },
      { code: 'SURG', display: 'Surgery & Theatre', definition: 'Surgical procedures and operating theatre packages.', designation: [{ language: 'ar', value: 'عمليات وجراحة' }] },
      { code: 'IPD', display: 'Inpatient Stay', definition: 'Hospital ward accommodation and inpatient nursing.', designation: [{ language: 'ar', value: 'إيواء وتنويم' }] },
      { code: 'ER', display: 'Emergency Care', definition: 'Emergency department triage and stabilization.', designation: [{ language: 'ar', value: 'طوارئ وإسعاف' }] },
      { code: 'OBGYN', display: 'Obstetrics & Gynecology', definition: 'Maternity, delivery, and gynecological services.', designation: [{ language: 'ar', value: 'نساء وولادة' }] },
      { code: 'ICU', display: 'Intensive Care', definition: 'Adult, pediatric, or neonatal intensive care stay.', designation: [{ language: 'ar', value: 'عناية مركزة' }] },
      { code: 'DENTAL', display: 'Dental Care', definition: 'Preventive and restorative dental services.', designation: [{ language: 'ar', value: 'أسنان' }] },
      { code: 'PHYSIO', display: 'Physiotherapy', definition: 'Rehabilitation and physical therapy sessions.', designation: [{ language: 'ar', value: 'علاج طبيعي وتأهيل' }] },
    ],
  },
  {
    resourceType: 'CodeSystem',
    id: 'nchic-communication-categories',
    url: NCHIC_COMMUNICATION_CATEGORY_SYSTEM,
    version: NCHIC_IG_VERSION,
    name: 'NchicCommunicationCategories',
    title: 'NCHIC Clarification & Communication Categories',
    status: 'active',
    date: IG_DATE,
    publisher: IG_PUBLISHER,
    description: 'Categories classifying CommunicationRequest/Communication exchanges between payers and providers.',
    content: 'complete',
    caseSensitive: true,
    concept: [
      { code: 'CLINICAL_CLARIFICATION', display: 'Clinical Clarification', definition: 'Request for missing clinical notes, vitals, or diagnostic justification.', designation: [{ language: 'ar', value: 'استيضاح سريري' }] },
      { code: 'BILLING_CLARIFICATION', display: 'Billing Clarification', definition: 'Request explaining itemized charges, tariff, or copay split.', designation: [{ language: 'ar', value: 'استيضاح مالي وفوترة' }] },
      { code: 'PREAUTH_SUPPORT', display: 'Pre-Authorization Supporting Info', definition: 'Additional records requested prior to authorizing a procedure.', designation: [{ language: 'ar', value: 'مستندات داعمة للموافقة المسبقة' }] },
      { code: 'APPEAL_EVIDENCE', display: 'Appeal Evidence', definition: 'Supplemental clinical/financial evidence attached to an appeal.', designation: [{ language: 'ar', value: 'أدلة ومرفقات اعتراض' }] },
      { code: 'DOCUMENT_REQUEST', display: 'Document Request', definition: 'Request for lab/radiology reports or discharge summary.', designation: [{ language: 'ar', value: 'طلب مستند أو تقرير طبي' }] },
    ],
  },
  {
    resourceType: 'CodeSystem',
    id: 'nchic-currency-policy',
    url: NCHIC_CURRENCY_POLICY_SYSTEM,
    version: NCHIC_IG_VERSION,
    name: 'NchicCurrencyPolicy',
    title: 'NCHIC National Currency Precision Policy',
    status: 'active',
    date: IG_DATE,
    publisher: IG_PUBLISHER,
    description: 'Approved settlement currency precision and rounding policy for Libya NCHIC.',
    content: 'complete',
    caseSensitive: true,
    concept: [
      {
        code: 'LYD',
        display: 'Libyan Dinar (3 decimal places, ROUND_HALF_EVEN)',
        definition: 'Official national settlement currency with 1 LYD = 1000 Dirhams (0.001 precision) using Banker Rounding.',
        designation: [{ language: 'ar', value: 'الدينار الليبي (3 خانات عشرية — تقريب مصرفي ROUND_HALF_EVEN)' }],
        property: [
          { code: 'decimals', valueInteger: 3 },
          { code: 'roundingMode', valueString: 'ROUND_HALF_EVEN' },
        ],
      },
    ],
  },
];

export function getImplementationGuideSummary(baseUrl?: string) {
  const normalizedBase = baseUrl?.replace(/\/+$/, '');
  const apiBase = normalizedBase ? `${normalizedBase}/api/v1/fhir` : '/api/v1/fhir';
  return {
    resourceType: 'ImplementationGuide',
    id: 'libya-nchic-r4',
    url: `${NCHIC_CANONICAL_BASE}/ImplementationGuide/libya-nchic-r4`,
    version: NCHIC_IG_VERSION,
    name: 'LibyaNationalClearinghouseIG',
    title: 'Libya National Health Insurance Clearinghouse (NCHIC) Implementation Guide',
    status: 'active',
    date: IG_DATE,
    publisher: IG_PUBLISHER,
    fhirVersion: [NCHIC_FHIR_VERSION],
    responseHeader: 'X-NCHIC-IG-Version',
    deprecationPolicy: {
      breakingChangeNoticeDays: 180,
      versioningScheme: 'SemVer 2.0.0',
      supportedMajorVersions: ['1.x'],
    },
    endpoints: {
      metadata: `${apiBase}/metadata`,
      implementationGuide: `${apiBase}/ig`,
      profiles: `${apiBase}/profiles`,
      codeSystems: `${apiBase}/codesystems`,
      examples: `${apiBase}/examples`,
      validate: `${apiBase}/$validate`,
    },
    profiles: LIBYA_FHIR_PROFILES.map((p) => ({
      id: p.id,
      type: p.type,
      url: p.url,
      title: p.title,
    })),
    codeSystems: LIBYA_CODE_SYSTEMS.map((cs) => ({
      id: cs.id,
      url: cs.url,
      title: cs.title,
      conceptCount: cs.concept.length,
    })),
  };
}

export function buildCanonicalExamples(fhir: FhirR4Service): CanonicalExampleEntry[] {
  const claimValid = fhir.buildClaimResource({
    id: 'CLM-EX-2026-0001',
    use: 'claim',
    priority: 'normal',
    patientId: 'P-SYN-001',
    patientName: 'مريض اختباري — نموذج معياري',
    globalPatientId: 'GPI-LY-2026-0001',
    providerCode: 'HOSP-SARAYA-01',
    providerName: 'مستشفى السرايا التخصصي',
    payerCode: 'LY-PHIF',
    payerName: 'صندوق التأمين الصحي العام',
    coverageId: 'COV-EX-2026-0001',
    preAuthRef: 'PA-EX-2026-0001',
    icd10Code: 'E11.9',
    currency: 'LYD',
    createdIso: '2026-12-25T08:00:00.000Z',
    items: [
      { sequence: 1, serviceCode: 'LAB-A1C', serviceDisplay: 'HbA1c Test', unitPrice: '45.500', netAmount: '45.500' },
      { sequence: 2, serviceCode: 'CONSULT-INT', serviceDisplay: 'Internal Medicine Consultation', unitPrice: '80.250', netAmount: '80.250' },
    ],
    totalAmount: '125.750',
  });

  const claimInvalidSumMismatch = {
    ...claimValid,
    id: 'CLM-EX-INVALID-SUM',
    total: { value: 130.0, currency: 'LYD' },
  };

  const claimInvalidIcd10 = {
    ...claimValid,
    id: 'CLM-EX-INVALID-ICD',
    diagnosis: [
      {
        sequence: 1,
        diagnosisCodeableConcept: {
          coding: [{ system: 'http://hl7.org/fhir/sid/icd-10', code: 'BAD-CODE' }],
        },
      },
    ],
  };

  const preAuthValid = fhir.buildClaimResource({
    id: 'PA-EX-2026-0001',
    use: 'preauthorization',
    priority: 'stat',
    patientId: 'P-SYN-001',
    patientName: 'مريض اختباري — نموذج موافقة مسبقة',
    globalPatientId: 'GPI-LY-2026-0001',
    providerCode: 'HOSP-SARAYA-01',
    providerName: 'مستشفى السرايا التخصصي',
    payerCode: 'LY-PHIF',
    payerName: 'صندوق التأمين الصحي العام',
    coverageId: 'COV-EX-2026-0001',
    icd10Code: 'I20.9',
    currency: 'LYD',
    createdIso: '2026-12-25T07:30:00.000Z',
    items: [
      { sequence: 1, serviceCode: 'RAD-CT-CHEST', serviceDisplay: 'CT Chest Contrast', unitPrice: '350.000', netAmount: '350.000' },
    ],
    totalAmount: '350.000',
  });

  const coverageValid = fhir.buildCoverageResource({
    id: 'COV-EX-2026-0001',
    globalPatientId: 'GPI-LY-2026-0001',
    beneficiaryName: 'مريض اختباري',
    payerCode: 'LY-PHIF',
    payerName: 'صندوق التأمين الصحي العام',
    memberNumber: 'MEM-LY-88001122',
    policyNumber: 'POL-2026-01',
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    effectiveTo: new Date('2026-12-31T23:59:59.000Z'),
  });

  const claimResponseApproved = fhir.buildClaimResponseResource({
    id: 'CR-EX-2026-0001',
    requestClaimRef: 'CLM-EX-2026-0001',
    outcome: 'complete',
    disposition: 'Approved in full — تمت الموافقة الكاملة',
    payerCode: 'LY-PHIF',
    payerName: 'صندوق التأمين الصحي العام',
    patientId: 'GPI-LY-2026-0001',
    createdIso: '2026-12-25T09:00:00.000Z',
    currency: 'LYD',
    submittedAmount: '125.750',
    benefitAmount: '113.175',
    copayAmount: '12.575',
  });

  const claimResponseDenied = fhir.buildClaimResponseResource({
    id: 'CR-EX-2026-0002',
    requestClaimRef: 'CLM-EX-2026-0001',
    outcome: 'error',
    disposition: 'Denied — موافقة مسبقة مفقودة',
    payerCode: 'LY-PHIF',
    payerName: 'صندوق التأمين الصحي العام',
    patientId: 'GPI-LY-2026-0001',
    createdIso: '2026-12-25T09:10:00.000Z',
    currency: 'LYD',
    submittedAmount: '350.000',
    benefitAmount: '0.000',
    copayAmount: '0.000',
    denialCode: 'DENY-NO-PREAUTH',
  });

  const paymentReconciliationValid = fhir.buildPaymentReconciliationResource({
    id: 'ERA-EX-2026-0001',
    batchNumber: 'CLH-BTH-2026-01',
    payerCode: 'LY-PHIF',
    payerName: 'صندوق التأمين الصحي العام',
    providerCode: 'HOSP-SARAYA-01',
    providerName: 'مستشفى السرايا التخصصي',
    paymentChannel: 'RTGS',
    bankTransferRef: 'RTGS-LY-2026-00991',
    valueDateIso: '2026-12-25T00:00:00.000Z',
    currency: 'LYD',
    grossApprovedAmount: '1000.000',
    clearingFeeAmount: '15.000',
    netPayableAmount: '985.000',
  });

  const communicationRequestValid = fhir.buildCommunicationRequestResource({
    id: 'COM-REQ-EX-001',
    communicationNumber: 'COM-LY-2026-001',
    targetType: 'CLAIM',
    targetRef: 'Claim/CLM-EX-2026-0001',
    payerCode: 'LY-PHIF',
    payerName: 'صندوق التأمين الصحي العام',
    providerCode: 'HOSP-SARAYA-01',
    providerName: 'مستشفى السرايا التخصصي',
    category: 'CLINICAL_CLARIFICATION',
    questionText: 'يرجى إرفاق نتيجة التحليل المختبري الداعمة للتشخيص E11.9',
    dueAtIso: '2026-12-28T23:59:59.000Z',
    createdIso: '2026-12-25T10:00:00.000Z',
  });

  const communicationResponseValid = fhir.buildCommunicationResource({
    id: 'COM-RESP-EX-001',
    communicationNumber: 'COM-LY-2026-001',
    basedOnRequestRef: 'CommunicationRequest/COM-REQ-EX-001',
    aboutRef: 'Claim/CLM-EX-2026-0001',
    providerCode: 'HOSP-SARAYA-01',
    providerName: 'مستشفى السرايا التخصصي',
    payerCode: 'LY-PHIF',
    payerName: 'صندوق التأمين الصحي العام',
    responseText: 'تم إرفاق تقرير المختبر المعتمد والموقّع إلكترونيًا.',
    respondedIso: '2026-12-25T11:00:00.000Z',
    attachments: [
      {
        filename: 'hba1c-report.pdf',
        contentType: 'application/pdf',
        sha256: 'b'.repeat(64),
        sizeBytes: 2048,
      },
    ],
  });

  return [
    {
      name: 'claim-valid',
      resourceType: 'Claim',
      profileId: 'LibyaNationalClaim',
      expectedValid: true,
      expectedErrorCodes: [],
      descriptionAr: 'مطالبة تأمينية مطابقة للملف الوطني الليبي بدقة LYD ثلاث خانات عشرية.',
      resource: claimValid,
    },
    {
      name: 'claim-invalid-sum-mismatch',
      resourceType: 'Claim',
      profileId: 'LibyaNationalClaim',
      expectedValid: false,
      expectedErrorCodes: ['NCHIC-ERR-005'],
      descriptionAr: 'مثال مرفوض عمدًا: مجموع صافي البنود لا يطابق الإجمالي.',
      resource: claimInvalidSumMismatch,
    },
    {
      name: 'claim-invalid-icd10',
      resourceType: 'Claim',
      profileId: 'LibyaNationalClaim',
      expectedValid: false,
      expectedErrorCodes: ['NCHIC-ERR-003'],
      descriptionAr: 'مثال مرفوض عمدًا: رمز تشخيص ICD-10 غير مطابق للمعيار.',
      resource: claimInvalidIcd10,
    },
    {
      name: 'preauth-valid',
      resourceType: 'Claim',
      profileId: 'LibyaNationalPreAuth',
      expectedValid: true,
      expectedErrorCodes: [],
      descriptionAr: 'طلب موافقة مسبقة مطابق للملف الوطني الليبي.',
      resource: preAuthValid,
    },
    {
      name: 'coverage-valid',
      resourceType: 'Coverage',
      profileId: 'LibyaNationalCoverage',
      expectedValid: true,
      expectedErrorCodes: [],
      descriptionAr: 'وثيقة تغطية مستفيد صالحة.',
      resource: coverageValid,
    },
    {
      name: 'claim-response-approved',
      resourceType: 'ClaimResponse',
      profileId: 'LibyaNationalClaimResponse',
      expectedValid: true,
      expectedErrorCodes: [],
      descriptionAr: 'رد ضامن بالموافقة الكاملة.',
      resource: claimResponseApproved,
    },
    {
      name: 'claim-response-denied',
      resourceType: 'ClaimResponse',
      profileId: 'LibyaNationalClaimResponse',
      expectedValid: true,
      expectedErrorCodes: [],
      descriptionAr: 'رد ضامن بالرفض مع رمز رفض معياري DENY-NO-PREAUTH.',
      resource: claimResponseDenied,
    },
    {
      name: 'payment-reconciliation-valid',
      resourceType: 'PaymentReconciliation',
      profileId: 'LibyaNationalPaymentReconciliation',
      expectedValid: true,
      expectedErrorCodes: [],
      descriptionAr: 'إشعار تسوية مالية ERA متوازن (الإجمالي - رسوم المقاصة = الصافي).',
      resource: paymentReconciliationValid,
    },
    {
      name: 'communication-request-valid',
      resourceType: 'CommunicationRequest',
      profileId: 'LibyaNationalCommunicationRequest',
      expectedValid: true,
      expectedErrorCodes: [],
      descriptionAr: 'طلب استيضاح سريري من الضامن.',
      resource: communicationRequestValid,
    },
    {
      name: 'communication-response-valid',
      resourceType: 'Communication',
      profileId: 'LibyaNationalCommunication',
      expectedValid: true,
      expectedErrorCodes: [],
      descriptionAr: 'رد مقدم الخدمة على الاستيضاح مع مرفق محمي ببصمة SHA-256.',
      resource: communicationResponseValid,
    },
  ];
}
