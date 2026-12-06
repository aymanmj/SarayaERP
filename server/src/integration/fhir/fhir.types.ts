export interface FhirCoding {
  system?: string;
  code?: string;
  display?: string;
}

export interface FhirCodeableConcept {
  coding?: FhirCoding[];
  text?: string;
}

export interface FhirReference {
  reference?: string;
  display?: string;
}

export interface FhirQuantity {
  value?: number;
  unit?: string;
  system?: string;
  code?: string;
}

export interface FhirBundleEntry<T = FhirNamedResource> {
  fullUrl: string;
  resource: T;
  search?: { mode: 'match' };
}

export interface FhirBundle<T = FhirNamedResource> {
  resourceType: 'Bundle';
  type: 'searchset' | 'collection';
  total: number;
  timestamp?: string;
  link?: Array<{ relation: string; url: string }>;
  entry: FhirBundleEntry<T>[];
}

export interface FhirPatientResource {
  resourceType: 'Patient';
  id: string;
  meta: { lastUpdated?: string };
  active: boolean;
  identifier: Array<{
    use?: string;
    type: FhirCodeableConcept;
    system: string;
    value: string;
  }>;
  name: Array<{
    use: string;
    family: string;
    given: string[];
    text: string;
  }>;
  telecom: Array<{
    system: string;
    value: string;
    use?: string;
  }>;
  gender: string;
  birthDate?: string;
  address?: Array<{ text: string; use: string }>;
}

export interface FhirPractitionerResource {
  resourceType: 'Practitioner';
  id: string;
  active: boolean;
  name: Array<{ use: string; text: string }>;
  telecom: Array<{ system: string; value: string }>;
}

export interface FhirOrganizationResource {
  resourceType: 'Organization';
  id: string;
  active: boolean;
  name: string;
  telecom: Array<{ system: string; value: string }>;
  address?: Array<{ text: string }>;
}

export interface FhirEncounterResource {
  resourceType: 'Encounter';
  id: string;
  status: string;
  class: {
    system: string;
    code: string;
    display: string;
  };
  subject: FhirReference;
  period: {
    start: string;
    end?: string;
  };
}

export interface FhirObservationComponent {
  code: FhirCodeableConcept;
  valueQuantity: {
    value: number;
    unit: string;
    system: string;
    code: string;
  };
}

export interface FhirObservationResource {
  resourceType: 'Observation';
  id: string;
  meta: {
    lastUpdated?: string;
    profile: string[];
  };
  status: string;
  category: FhirCodeableConcept[];
  code: FhirCodeableConcept;
  subject: FhirReference;
  encounter?: FhirReference;
  effectiveDateTime: string;
  component?: FhirObservationComponent[];
}

export interface FhirObservationInputComponent {
  code?: FhirCodeableConcept;
  valueQuantity?: { value?: number | string | null };
  component?: FhirObservationInputComponent[];
}

export interface FhirConditionResource {
  resourceType: 'Condition';
  id: string;
  clinicalStatus: FhirCodeableConcept;
  verificationStatus: FhirCodeableConcept;
  category: FhirCodeableConcept[];
  code: FhirCodeableConcept;
  subject: FhirReference;
  onsetDateTime: string;
  abatementDateTime?: string;
  recordedDate: string;
}

export interface FhirAllergyIntoleranceResource {
  resourceType: 'AllergyIntolerance';
  id: string;
  clinicalStatus: FhirCodeableConcept;
  verificationStatus: FhirCodeableConcept;
  type: 'allergy';
  category: string[];
  code: FhirCodeableConcept;
  patient: FhirReference;
  reaction?: Array<{
    manifestation: FhirCodeableConcept[];
    severity: string;
  }>;
  recordedDate: string;
}

export interface FhirMedicationDosageInstruction {
  text?: string;
  timing?: {
    code?: { text: string };
    repeat?: { boundsPeriod: { start: string } };
  };
  route?: { text: string };
  doseAndRate?: Array<{
    doseQuantity: { value: number; unit: string };
  }>;
}

export interface FhirMedicationRequestResource {
  resourceType: 'MedicationRequest';
  id: string;
  meta?: { lastUpdated?: string };
  status: string;
  statusReason?: { text: string };
  intent: string;
  subject: FhirReference;
  encounter: FhirReference;
  requester: FhirReference;
  authoredOn: string;
  groupIdentifier: { system: string; value: string };
  medicationCodeableConcept: FhirCodeableConcept;
  dosageInstruction?: FhirMedicationDosageInstruction[];
  dispenseRequest?: {
    quantity: { value: number; unit: string };
  };
  note?: Array<{ text: string }>;
}

export interface FhirProcedureResource {
  resourceType: 'Procedure';
  id: string;
  status: string;
  category: FhirCodeableConcept;
  code: FhirCodeableConcept;
  subject: FhirReference;
  encounter: FhirReference;
  performedPeriod: {
    start: string;
    end?: string;
  };
  note?: Array<{ text: string }>;
}

export interface FhirSubscriptionResource {
  resourceType: 'Subscription';
  id: string;
  status: string;
  reason: string;
  criteria: string;
  channel: {
    type: 'rest-hook';
    endpoint: string;
    payload: string;
    header: string[];
  };
  end?: string;
}

export interface FhirDocumentReferenceResource {
  resourceType: 'DocumentReference';
  id: string;
  status: 'current';
  type: FhirCodeableConcept;
  subject: FhirReference;
  context?: { encounter: FhirReference[] };
  author?: FhirReference[];
  date: string;
  content: Array<{
    attachment: {
      contentType: string;
      data: string;
      title: string;
    };
  }>;
}

export interface FhirWebhookNotificationPayload {
  resourceType: 'Bundle';
  type: 'history';
  timestamp: string;
  entry: Array<{
    fullUrl: string;
    resource: {
      resourceType: string;
      id: string;
    };
    request: {
      method: 'POST';
      url: string;
    };
  }>;
}

export interface CdsHooksCard {
  uuid: string;
  summary: string;
  detail: string;
  indicator: 'critical' | 'warning' | 'info';
  source: {
    label: string;
    url?: string;
  };
  suggestions?: Array<{
    label: string;
    uuid: string;
    actions: Array<{
      type: 'delete' | 'create' | 'update';
      description: string;
    }>;
  }>;
  links?: Array<{
    label: string;
    url: string;
    type: 'absolute' | 'smart';
  }>;
}

export interface CdsHooksMedicationItem {
  name?: string;
  text?: string;
}

export interface CdsHooksDraftOrderEntry {
  resource?: {
    resourceType?: string;
    medicationCodeableConcept?: FhirCodeableConcept;
    medicationReference?: FhirReference;
  };
}

export interface CdsHooksContext {
  patientId?: string | number;
  patient?: string | number;
  draftOrders?: {
    entry?: CdsHooksDraftOrderEntry[];
  };
  medications?: Array<string | CdsHooksMedicationItem>;
}

export interface CdsHooksRequestPayload {
  context?: CdsHooksContext;
  prefetch?: {
    medications?: {
      entry?: CdsHooksDraftOrderEntry[];
    };
  };
}

export type FhirNamedResource =
  | FhirPatientResource
  | FhirPractitionerResource
  | FhirOrganizationResource
  | FhirEncounterResource
  | FhirObservationResource
  | FhirConditionResource
  | FhirAllergyIntoleranceResource
  | FhirMedicationRequestResource
  | FhirProcedureResource
  | FhirSubscriptionResource
  | FhirDocumentReferenceResource;
