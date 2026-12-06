import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import {
  Encounter,
  Hospital,
  Patient,
  PatientAllergy,
  PatientProblem,
  Prisma,
  PrescriptionStatus,
  User,
} from '@prisma/client';
import type {
  CdsHooksCard,
  FhirAllergyIntoleranceResource,
  FhirBundle,
  FhirConditionResource,
  FhirDocumentReferenceResource,
  FhirEncounterResource,
  FhirMedicationDosageInstruction,
  FhirMedicationRequestResource,
  FhirNamedResource,
  FhirObservationComponent,
  FhirObservationResource,
  FhirOrganizationResource,
  FhirPatientResource,
  FhirPractitionerResource,
  FhirProcedureResource,
  FhirSubscriptionResource,
  FhirWebhookNotificationPayload,
} from './fhir.types';
import { APP_VERSION } from '../../common/version';

export type PatientDeviceHealthSource =
  | 'APPLE_HEALTHKIT'
  | 'GOOGLE_HEALTH_CONNECT';

export interface PatientDeviceReadingInput {
  externalId: string;
  source: PatientDeviceHealthSource;
  recordedAt: string;
  heartRate?: number;
  respRate?: number;
  temperature?: number;
  o2Sat?: number;
  bpSystolic?: number;
  bpDiastolic?: number;
  weightKg?: number;
  heightCm?: number;
  deviceName?: string;
  note?: string;
}

const medicationRequestInclude = {
  items: { include: { product: true } },
  dispenses: {
    where: { partialClosureReason: { not: null } },
    select: { partialClosureReason: true },
    take: 1,
  },
} satisfies Prisma.PrescriptionInclude;

type VitalSignWithEncounter = Prisma.VitalSignGetPayload<{
  include: { encounter: true };
}>;

type PrescriptionWithMedicationInclude = Prisma.PrescriptionGetPayload<{
  include: typeof medicationRequestInclude;
}>;

type SurgeryWithEncounter = Prisma.SurgeryCaseGetPayload<{
  include: { encounter: true };
}>;

type ClinicalNoteWithEncounter = Prisma.ClinicalNoteGetPayload<{
  include: { encounter: true };
}>;

type FhirSearchQuery = Record<string, unknown>;

/**
 * Enterprise FHIR R4 Service
 *
 * Provides full FHIR resource operations with:
 * - Patient context isolation (SMART on FHIR)
 * - Standard LOINC/SNOMED terminology coding
 * - Bidirectional data flow (read + write)
 * - Real Webhook dispatch (Subscriptions)
 * - Context-aware CDS Hooks
 * - Proper resource mappings per HL7 FHIR R4 spec
 */

// ============================================================
// Drug-Allergy Interaction Map (Enterprise CDS Knowledge Base)
// In production, this would be a comprehensive database or
// an external CDS service like First Databank or Medi-Span
// ============================================================
const DRUG_ALLERGY_INTERACTIONS: Record<string, string[]> = {
  // Drug class → allergens that interact
  penicillin: [
    'penicillin',
    'amoxicillin',
    'ampicillin',
    'piperacillin',
    'penicillin allergy',
    'beta-lactam',
  ],
  amoxicillin: [
    'penicillin',
    'amoxicillin',
    'ampicillin',
    'beta-lactam',
    'penicillin allergy',
  ],
  ampicillin: [
    'penicillin',
    'amoxicillin',
    'ampicillin',
    'beta-lactam',
    'penicillin allergy',
  ],
  cephalosporin: ['penicillin', 'cephalosporin', 'beta-lactam'],
  cefazolin: ['penicillin', 'cephalosporin', 'beta-lactam'],
  sulfa: [
    'sulfonamide',
    'sulfa',
    'sulfamethoxazole',
    'trimethoprim-sulfamethoxazole',
  ],
  sulfamethoxazole: ['sulfonamide', 'sulfa', 'sulfamethoxazole'],
  aspirin: ['aspirin', 'nsaid', 'salicylate'],
  ibuprofen: ['nsaid', 'ibuprofen', 'aspirin'],
  naproxen: ['nsaid', 'naproxen', 'aspirin'],
  morphine: ['opioid', 'morphine', 'codeine'],
  codeine: ['opioid', 'codeine', 'morphine'],
  metformin: ['metformin', 'biguanide'],
  insulin: ['insulin'],
  contrast: ['iodine', 'contrast dye', 'contrast'],
};

@Injectable()
export class FhirService {
  private readonly logger = new Logger(FhirService.name);

  constructor(private prisma: PrismaService) {}

  // ==========================================
  // Capability Statement (Metadata)
  // ==========================================
  getCapabilityStatement() {
    return {
      resourceType: 'CapabilityStatement',
      status: 'active',
      date: new Date().toISOString(),
      publisher: 'Saraya Medical ERP',
      kind: 'instance',
      software: {
        name: 'Saraya HIS',
        version: APP_VERSION,
      },
      implementation: {
        description:
          'Saraya HIS FHIR R4 API — Enterprise Interoperability Platform',
      },
      fhirVersion: '4.0.1',
      format: ['application/fhir+json'],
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
                    code: 'SMART-on-FHIR',
                    display: 'SMART-on-FHIR',
                  },
                ],
                text: 'OAuth2 using SMART-on-FHIR profile (v2)',
              },
            ],
            extension: [
              {
                url: 'http://fhir-registry.smarthealthit.org/StructureDefinition/oauth-uris',
                extension: [
                  { url: 'authorize', valueUri: '/api/fhir/oauth/authorize' },
                  { url: 'token', valueUri: '/api/fhir/oauth/token' },
                ],
              },
            ],
          },
          resource: [
            {
              type: 'Patient',
              interaction: [{ code: 'read' }, { code: 'search-type' }],
              searchParam: [
                { name: 'name', type: 'string' },
                { name: 'identifier', type: 'token' },
                { name: 'phone', type: 'token' },
              ],
            },
            {
              type: 'Encounter',
              interaction: [{ code: 'read' }, { code: 'search-type' }],
              searchParam: [{ name: 'patient', type: 'reference' }],
            },
            {
              type: 'Observation',
              interaction: [
                { code: 'read' },
                { code: 'search-type' },
                { code: 'create' },
              ],
              searchParam: [
                { name: 'patient', type: 'reference' },
                { name: 'category', type: 'token' },
                { name: 'code', type: 'token' },
              ],
            },
            {
              type: 'Practitioner',
              interaction: [{ code: 'read' }, { code: 'search-type' }],
              searchParam: [{ name: 'name', type: 'string' }],
            },
            {
              type: 'Organization',
              interaction: [{ code: 'read' }],
            },
            {
              type: 'Condition',
              interaction: [{ code: 'read' }, { code: 'search-type' }],
              searchParam: [
                { name: 'patient', type: 'reference' },
                { name: 'clinical-status', type: 'token' },
              ],
            },
            {
              type: 'AllergyIntolerance',
              interaction: [{ code: 'read' }, { code: 'search-type' }],
              searchParam: [{ name: 'patient', type: 'reference' }],
            },
            {
              type: 'MedicationRequest',
              interaction: [{ code: 'read' }, { code: 'search-type' }],
              searchParam: [
                { name: 'patient', type: 'reference' },
                { name: 'status', type: 'token' },
              ],
            },
            {
              type: 'Procedure',
              interaction: [{ code: 'read' }, { code: 'search-type' }],
              searchParam: [{ name: 'patient', type: 'reference' }],
            },
            {
              type: 'Subscription',
              interaction: [{ code: 'read' }, { code: 'create' }],
            },
          ],
        },
      ],
    };
  }

  // ==========================================
  // Query & Payload Helpers
  // ==========================================
  private asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  }

  private getQueryString(
    query: FhirSearchQuery | undefined,
    key: string,
  ): string | undefined {
    const val = query?.[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val;
    }
    if (Array.isArray(val) && typeof val[0] === 'string' && val[0].trim()) {
      return val[0];
    }
    return undefined;
  }

  private resolvePatientFilter(
    query: FhirSearchQuery | undefined,
    patientContext?: number,
  ): number | undefined {
    if (patientContext !== undefined) {
      return patientContext;
    }
    const patientParam = this.getQueryString(query, 'patient');
    if (!patientParam) {
      return undefined;
    }
    const rawId = patientParam.startsWith('Patient/')
      ? patientParam.split('/')[1]
      : patientParam;
    return Number(rawId);
  }

  // ==========================================
  // Bundle Generator
  // ==========================================
  private createBundle<T extends FhirNamedResource>(
    resources: T[],
    total: number,
    url: string,
  ): FhirBundle<T> {
    return {
      resourceType: 'Bundle',
      type: 'searchset',
      total,
      timestamp: new Date().toISOString(),
      link: [{ relation: 'self', url }],
      entry: resources.map((resource) => ({
        fullUrl: `${url}/${resource.id}`,
        resource,
        search: { mode: 'match' },
      })),
    };
  }

  // ==========================================
  // PATIENT
  // ==========================================
  async getPatient(id: number): Promise<FhirPatientResource> {
    const patient = await this.prisma.patient.findUnique({ where: { id } });
    if (!patient)
      throw new NotFoundException(`Patient with ID ${id} not found`);
    return this.mapToFhirPatient(patient);
  }

  async searchPatients(
    query: FhirSearchQuery,
    baseUrl: string,
    patientContext?: number,
  ): Promise<FhirBundle<FhirPatientResource>> {
    const where: Prisma.PatientWhereInput = {};

    // SMART Patient Context Isolation: force filter to the scoped patient
    if (patientContext !== undefined) {
      where.id = patientContext;
    }

    const nameQuery = this.getQueryString(query, 'name');
    if (nameQuery) {
      where.fullName = { contains: nameQuery, mode: 'insensitive' };
    }
    const identifierQuery = this.getQueryString(query, 'identifier');
    if (identifierQuery) {
      where.OR = [
        { mrn: { equals: identifierQuery } },
        { nationalId: { equals: identifierQuery } },
      ];
    }
    const phoneQuery = this.getQueryString(query, 'phone');
    if (phoneQuery) {
      where.phone = { contains: phoneQuery };
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.patient.findMany({ where, take: 50 }),
      this.prisma.patient.count({ where }),
    ]);

    const resources = items.map((p) => this.mapToFhirPatient(p));
    return this.createBundle(resources, total, `${baseUrl}/Patient`);
  }

  private mapToFhirPatient(patient: Patient): FhirPatientResource {
    const nameParts = patient.fullName.split(' ');
    const family = nameParts.pop() || '';
    const given = nameParts;

    return {
      resourceType: 'Patient',
      id: patient.id.toString(),
      meta: {
        lastUpdated:
          patient.updatedAt?.toISOString() || patient.createdAt?.toISOString(),
      },
      active: patient.isActive,
      identifier: [
        {
          use: 'official',
          type: {
            coding: [
              {
                system: 'http://terminology.hl7.org/CodeSystem/v2-0203',
                code: 'MR',
                display: 'Medical Record Number',
              },
            ],
          },
          system: 'http://saraya-erp.com/mrn',
          value: patient.mrn,
        },
        ...(patient.nationalId
          ? [
              {
                type: {
                  coding: [
                    {
                      system: 'http://terminology.hl7.org/CodeSystem/v2-0203',
                      code: 'NI',
                      display: 'National Identifier',
                    },
                  ],
                },
                system: 'http://saraya-erp.com/national-id',
                value: patient.nationalId,
              },
            ]
          : []),
      ],
      name: [{ use: 'official', family, given, text: patient.fullName }],
      telecom: [
        ...(patient.phone
          ? [{ system: 'phone', value: patient.phone, use: 'mobile' }]
          : []),
        ...(patient.email ? [{ system: 'email', value: patient.email }] : []),
      ],
      gender: this.mapGender(patient.gender),
      birthDate: patient.dateOfBirth
        ? patient.dateOfBirth.toISOString().split('T')[0]
        : undefined,
      address: patient.address
        ? [{ text: patient.address, use: 'home' }]
        : undefined,
    };
  }

  private mapGender(gender?: string | null): string {
    if (!gender) return 'unknown';
    const g = gender.toLowerCase();
    if (g === 'male' || g === 'm') return 'male';
    if (g === 'female' || g === 'f') return 'female';
    return 'other';
  }

  // ==========================================
  // PRACTITIONER (User)
  // ==========================================
  async getPractitioner(id: number): Promise<FhirPractitionerResource> {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException(`Practitioner not found`);
    return this.mapToFhirPractitioner(user);
  }

  async searchPractitioners(
    query: FhirSearchQuery,
    baseUrl: string,
  ): Promise<FhirBundle<FhirPractitionerResource>> {
    const where: Prisma.UserWhereInput = { isActive: true };
    const nameQuery = this.getQueryString(query, 'name');
    if (nameQuery) {
      where.fullName = { contains: nameQuery, mode: 'insensitive' };
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({ where, take: 50 }),
      this.prisma.user.count({ where }),
    ]);

    const resources = items.map((u) => this.mapToFhirPractitioner(u));
    return this.createBundle(resources, total, `${baseUrl}/Practitioner`);
  }

  private mapToFhirPractitioner(user: User): FhirPractitionerResource {
    return {
      resourceType: 'Practitioner',
      id: user.id.toString(),
      active: user.isActive,
      name: [{ use: 'usual', text: user.fullName }],
      telecom: [
        ...(user.phone ? [{ system: 'phone', value: user.phone }] : []),
        ...(user.email ? [{ system: 'email', value: user.email }] : []),
      ],
    };
  }

  // ==========================================
  // ORGANIZATION (Hospital)
  // ==========================================
  async getOrganization(id: number): Promise<FhirOrganizationResource> {
    const hospital = await this.prisma.hospital.findUnique({ where: { id } });
    if (!hospital) throw new NotFoundException('Organization not found');
    return this.mapToFhirOrganization(hospital);
  }

  private mapToFhirOrganization(hospital: Hospital): FhirOrganizationResource {
    const addressParts = [
      hospital.addressLine1,
      hospital.addressLine2,
      hospital.city,
    ].filter((part): part is string => Boolean(part));

    return {
      resourceType: 'Organization',
      id: hospital.id.toString(),
      active: hospital.isActive,
      name: hospital.name,
      telecom: [
        ...(hospital.phone ? [{ system: 'phone', value: hospital.phone }] : []),
        ...(hospital.email ? [{ system: 'email', value: hospital.email }] : []),
      ],
      address:
        addressParts.length > 0
          ? [{ text: addressParts.join(', ') }]
          : undefined,
    };
  }

  // ==========================================
  // ENCOUNTER (with patient context isolation)
  // ==========================================
  async getEncounter(
    id: number,
    patientContext?: number,
  ): Promise<FhirEncounterResource> {
    const encounter = await this.prisma.encounter.findUnique({ where: { id } });
    if (!encounter) throw new NotFoundException('Encounter not found');

    // Enforce patient context isolation
    if (
      patientContext !== undefined &&
      encounter.patientId !== patientContext
    ) {
      throw new ForbiddenException(
        `Access denied. Encounter/${id} belongs to Patient/${encounter.patientId}, ` +
          `but your token is scoped to Patient/${patientContext}.`,
      );
    }

    return this.mapToFhirEncounter(encounter);
  }

  async searchEncounters(
    query: FhirSearchQuery,
    baseUrl: string,
    patientContext?: number,
  ): Promise<FhirBundle<FhirEncounterResource>> {
    const where: Prisma.EncounterWhereInput = {};

    // SMART Patient Context Isolation
    const scopedPatientId = this.resolvePatientFilter(query, patientContext);
    if (scopedPatientId !== undefined) {
      where.patientId = scopedPatientId;
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.encounter.findMany({
        where,
        take: 50,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.encounter.count({ where }),
    ]);

    const resources = items.map((e) => this.mapToFhirEncounter(e));
    return this.createBundle(resources, total, `${baseUrl}/Encounter`);
  }

  private mapToFhirEncounter(encounter: Encounter): FhirEncounterResource {
    const statusMap: Record<string, string> = {
      OPEN: 'in-progress',
      COMPLETED: 'finished',
      CANCELLED: 'cancelled',
      ADMITTED: 'in-progress',
      DISCHARGED: 'finished',
    };
    return {
      resourceType: 'Encounter',
      id: encounter.id.toString(),
      status: statusMap[encounter.status] || 'unknown',
      class: {
        system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode',
        code:
          encounter.type === 'IPD'
            ? 'IMP'
            : encounter.type === 'ER'
              ? 'EMER'
              : 'AMB',
        display: encounter.type,
      },
      subject: { reference: `Patient/${encounter.patientId}` },
      period: {
        start: encounter.createdAt.toISOString(),
        ...(encounter.dischargeDate
          ? { end: encounter.dischargeDate.toISOString() }
          : {}),
      },
    };
  }

  // ==========================================
  // OBSERVATION (Vitals/Labs) — with patient isolation
  // ==========================================
  async getObservation(
    id: number,
    patientContext?: number,
  ): Promise<FhirObservationResource> {
    const vital = await this.prisma.vitalSign.findUnique({
      where: { id },
      include: { encounter: true },
    });
    if (!vital) throw new NotFoundException('Observation not found');

    // Enforce patient context isolation
    if (
      patientContext !== undefined &&
      vital.encounter?.patientId !== patientContext
    ) {
      throw new ForbiddenException(
        `Access denied. Observation/${id} belongs to Patient/${vital.encounter?.patientId}, ` +
          `but your token is scoped to Patient/${patientContext}.`,
      );
    }

    return this.mapToFhirObservation(vital);
  }

  async searchObservations(
    query: FhirSearchQuery,
    baseUrl: string,
    patientContext?: number,
  ): Promise<FhirBundle<FhirObservationResource>> {
    const where: Prisma.VitalSignWhereInput = {};

    // SMART Patient Context Isolation
    const scopedPatientId = this.resolvePatientFilter(query, patientContext);
    if (scopedPatientId !== undefined) {
      where.encounter = { patientId: scopedPatientId };
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.vitalSign.findMany({
        where,
        take: 50,
        orderBy: { createdAt: 'desc' },
        include: { encounter: true },
      }),
      this.prisma.vitalSign.count({ where }),
    ]);

    const resources = items.map((v) => this.mapToFhirObservation(v));
    return this.createBundle(resources, total, `${baseUrl}/Observation`);
  }

  /**
   * Maps a VitalSign record to a FHIR Observation resource.
   *
   * Blood Pressure is mapped as proper FHIR components per the
   * US Core Blood Pressure Profile, using standard LOINC codes:
   *  - 85354-9: Blood pressure panel (parent)
   *  - 8480-6: Systolic blood pressure
   *  - 8462-4: Diastolic blood pressure
   */
  private mapToFhirObservation(
    vital: VitalSignWithEncounter,
  ): FhirObservationResource {
    const components: FhirObservationComponent[] = [];

    if (vital.pulse) {
      components.push({
        code: {
          coding: [
            {
              system: 'http://loinc.org',
              code: '8867-4',
              display: 'Heart rate',
            },
          ],
          text: 'Heart rate',
        },
        valueQuantity: {
          value: vital.pulse,
          unit: 'beats/min',
          system: 'http://unitsofmeasure.org',
          code: '/min',
        },
      });
    }
    if (vital.respRate) {
      components.push({
        code: {
          coding: [
            {
              system: 'http://loinc.org',
              code: '9279-1',
              display: 'Respiratory rate',
            },
          ],
          text: 'Respiratory rate',
        },
        valueQuantity: {
          value: vital.respRate,
          unit: 'breaths/min',
          system: 'http://unitsofmeasure.org',
          code: '/min',
        },
      });
    }
    if (vital.temperature) {
      components.push({
        code: {
          coding: [
            {
              system: 'http://loinc.org',
              code: '8310-5',
              display: 'Body temperature',
            },
          ],
          text: 'Body temperature',
        },
        valueQuantity: {
          value: Number(vital.temperature),
          unit: 'Cel',
          system: 'http://unitsofmeasure.org',
          code: 'Cel',
        },
      });
    }
    if (vital.o2Sat) {
      components.push({
        code: {
          coding: [
            {
              system: 'http://loinc.org',
              code: '2708-6',
              display: 'Oxygen saturation',
            },
          ],
          text: 'SpO2',
        },
        valueQuantity: {
          value: Number(vital.o2Sat),
          unit: '%',
          system: 'http://unitsofmeasure.org',
          code: '%',
        },
      });
    }

    // Blood Pressure: proper FHIR component structure per US Core BP Profile
    if (vital.bpSystolic && vital.bpDiastolic) {
      components.push({
        code: {
          coding: [
            {
              system: 'http://loinc.org',
              code: '8480-6',
              display: 'Systolic blood pressure',
            },
          ],
          text: 'Systolic BP',
        },
        valueQuantity: {
          value: vital.bpSystolic,
          unit: 'mmHg',
          system: 'http://unitsofmeasure.org',
          code: 'mm[Hg]',
        },
      });
      components.push({
        code: {
          coding: [
            {
              system: 'http://loinc.org',
              code: '8462-4',
              display: 'Diastolic blood pressure',
            },
          ],
          text: 'Diastolic BP',
        },
        valueQuantity: {
          value: vital.bpDiastolic,
          unit: 'mmHg',
          system: 'http://unitsofmeasure.org',
          code: 'mm[Hg]',
        },
      });
    }

    const patientRef =
      vital.encounter && vital.encounter.patientId
        ? `Patient/${vital.encounter.patientId}`
        : 'Patient/unknown';

    return {
      resourceType: 'Observation',
      id: vital.id.toString(),
      meta: {
        lastUpdated: vital.createdAt?.toISOString(),
        profile: [
          'http://hl7.org/fhir/us/core/StructureDefinition/us-core-vital-signs',
        ],
      },
      status: 'final',
      category: [
        {
          coding: [
            {
              system:
                'http://terminology.hl7.org/CodeSystem/observation-category',
              code: 'vital-signs',
              display: 'Vital Signs',
            },
          ],
        },
      ],
      code: {
        coding: [
          {
            system: 'http://loinc.org',
            code: '85353-1',
            display:
              'Vital signs, weight, height, head circumference, oxygen saturation and BMI panel',
          },
        ],
        text: 'Vital Signs Panel',
      },
      subject: { reference: patientRef },
      encounter: vital.encounterId
        ? { reference: `Encounter/${vital.encounterId}` }
        : undefined,
      effectiveDateTime: vital.createdAt.toISOString(),
      component: components.length > 0 ? components : undefined,
    };
  }

  // ==========================================
  // BIDIRECTIONAL WRITE: POST Observation
  // with Blood Pressure LOINC parsing
  // ==========================================

  async createObservation(
    payload: Record<string, unknown>,
    patientContext?: number,
  ): Promise<FhirObservationResource> {
    if (payload.resourceType !== 'Observation') {
      throw new BadRequestException(
        'Invalid resourceType, expected Observation',
      );
    }

    // Extract Patient ID from reference "Patient/123"
    const subject = this.asRecord(payload.subject);
    const subjectRef =
      typeof subject?.reference === 'string' ? subject.reference : undefined;
    if (!subjectRef || !subjectRef.startsWith('Patient/')) {
      throw new BadRequestException(
        'Observation requires a valid subject reference (Patient/id)',
      );
    }
    const patientId = parseInt(subjectRef.split('/')[1], 10);

    // Enforce patient context isolation on writes
    if (patientContext !== undefined && patientContext !== patientId) {
      throw new ForbiddenException(
        `Access denied. Your token is scoped to Patient/${patientContext}, ` +
          `but the Observation targets Patient/${patientId}. ` +
          `Cross-patient writes are prohibited.`,
      );
    }

    // Find the active encounter for this patient
    const encounter = await this.prisma.encounter.findFirst({
      where: { patientId, status: { in: ['OPEN'] } },
      orderBy: { createdAt: 'desc' },
    });

    if (!encounter) {
      throw new BadRequestException(
        'Patient must have an active Encounter to post vitals via FHIR',
      );
    }

    // Map FHIR components back to our DB schema
    let pulse: number | undefined;
    let respRate: number | undefined;
    let temperature: number | undefined;
    let o2Sat: number | undefined;
    let bpSystolic: number | undefined;
    let bpDiastolic: number | undefined;

    const getLoincCode = (
      node: Record<string, unknown> | undefined,
    ): string | undefined => {
      const codeObj = this.asRecord(node?.code);
      if (!Array.isArray(codeObj?.coding)) return undefined;
      const firstCoding = this.asRecord(codeObj.coding[0]);
      return typeof firstCoding?.code === 'string'
        ? firstCoding.code
        : undefined;
    };

    const getQuantityValue = (
      node: Record<string, unknown> | undefined,
    ): number | undefined => {
      const vq = this.asRecord(node?.valueQuantity);
      if (vq?.value === undefined || vq?.value === null) return undefined;
      const num = Number(vq.value);
      return Number.isFinite(num) ? num : undefined;
    };

    if (Array.isArray(payload.component)) {
      for (const rawComp of payload.component) {
        const comp = this.asRecord(rawComp);
        if (!comp) continue;
        const code = getLoincCode(comp);
        const value = getQuantityValue(comp);

        if (code === '85354-9' && Array.isArray(comp.component)) {
          // Blood pressure panel (legacy support): parse sub-components
          for (const rawSub of comp.component) {
            const sub = this.asRecord(rawSub);
            if (!sub) continue;
            const subCode = getLoincCode(sub);
            const subVal = getQuantityValue(sub);
            if (subVal === undefined) continue;
            if (subCode === '8480-6') bpSystolic = subVal;
            if (subCode === '8462-4') bpDiastolic = subVal;
          }
          continue;
        }

        if (value === undefined) continue;

        switch (code) {
          case '8867-4': // Heart rate
            pulse = value;
            break;
          case '9279-1': // Respiratory rate
            respRate = value;
            break;
          case '8310-5': // Body temperature
            temperature = value;
            break;
          case '2708-6': // Oxygen saturation (SpO2)
            o2Sat = value;
            break;
          case '8480-6': // Systolic blood pressure
            bpSystolic = value;
            break;
          case '8462-4': // Diastolic blood pressure
            bpDiastolic = value;
            break;
        }
      }
    }

    // Direct mapping for simple single-value Observations
    const singleVal = getQuantityValue(payload);
    if (singleVal !== undefined) {
      const code = getLoincCode(payload);
      if (code === '8867-4' && pulse === undefined) pulse = singleVal;
      if (code === '9279-1' && respRate === undefined) respRate = singleVal;
      if (code === '8310-5' && temperature === undefined) {
        temperature = singleVal;
      }
      if (code === '2708-6' && o2Sat === undefined) o2Sat = singleVal;
      if (code === '8480-6' && bpSystolic === undefined) {
        bpSystolic = singleVal;
      }
      if (code === '8462-4' && bpDiastolic === undefined) {
        bpDiastolic = singleVal;
      }
    }

    const vital = await this.prisma.vitalSign.create({
      data: {
        encounterId: encounter.id,
        pulse,
        respRate,
        temperature,
        o2Sat,
        bpSystolic,
        bpDiastolic,
        note: 'Imported via FHIR R4 API',
      },
    });

    this.logger.log(
      `📊 FHIR Observation created: ID=${vital.id} for Patient/${patientId} via Encounter/${encounter.id}`,
    );

    // Fire webhook notifications for this event
    await this.emitFhirEvent('Observation', vital.id, patientId);

    return this.mapToFhirObservation({ ...vital, encounter });
  }

  async syncPatientDeviceVitals(
    patientId: number,
    hospitalId: number,
    readings: PatientDeviceReadingInput[],
  ) {
    if (
      !Array.isArray(readings) ||
      readings.length < 1 ||
      readings.length > 50
    ) {
      throw new BadRequestException(
        'يجب إرسال ما بين 1 و50 قراءة حيوية في كل دفعة مزامنة',
      );
    }

    const futureCutoffMs = Date.now() + 24 * 60 * 60 * 1000;
    const assertBound = (
      val: number | undefined,
      min: number,
      max: number,
      label: string,
    ): number | undefined => {
      if (val === undefined || val === null) return undefined;
      const num = Number(val);
      if (!Number.isFinite(num) || num < min || num > max) {
        throw new BadRequestException(
          `قيمة ${label} خارج النطاق الفسيولوجي المسموح (${min}..${max})`,
        );
      }
      return num;
    };

    const encounter =
      (await this.prisma.encounter.findFirst({
        where: { patientId, hospitalId, isDeleted: false, status: 'OPEN' },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      })) ??
      (await this.prisma.encounter.findFirst({
        where: { patientId, hospitalId, isDeleted: false },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      }));

    if (!encounter) {
      throw new BadRequestException(
        'لا توجد زيارة مسجلة للمريض لربط قراءات الجهاز بها',
      );
    }

    let syncedCount = 0;
    let deduplicatedCount = 0;
    const items: Array<{
      id: number;
      externalId: string;
      source: PatientDeviceHealthSource;
      status: 'created' | 'deduplicated';
    }> = [];

    for (const raw of readings) {
      if (
        raw.source !== 'APPLE_HEALTHKIT' &&
        raw.source !== 'GOOGLE_HEALTH_CONNECT'
      ) {
        throw new BadRequestException('مصدر القراءة الصحية غير مدعوم');
      }
      const externalId =
        typeof raw.externalId === 'string' ? raw.externalId.trim() : '';
      if (!externalId || externalId.length > 128) {
        throw new BadRequestException(
          'معرّف القراءة الخارجي (externalId) غير صالح',
        );
      }
      const recordedDate = new Date(raw.recordedAt);
      if (
        Number.isNaN(recordedDate.getTime()) ||
        recordedDate.getTime() > futureCutoffMs
      ) {
        throw new BadRequestException('تاريخ تسجيل القراءة غير صالح');
      }

      const pulse = assertBound(raw.heartRate, 20, 260, 'النبض');
      const respRate = assertBound(raw.respRate, 4, 80, 'معدل التنفس');
      const temperature = assertBound(raw.temperature, 30, 45, 'الحرارة');
      const o2Sat = assertBound(raw.o2Sat, 50, 100, 'تشبع الأكسجين');
      const bpSystolic = assertBound(
        raw.bpSystolic,
        40,
        300,
        'الضغط الانقباضي',
      );
      const bpDiastolic = assertBound(
        raw.bpDiastolic,
        20,
        200,
        'الضغط الانبساطي',
      );
      const weight = assertBound(raw.weightKg, 0.3, 500, 'الوزن');
      const height = assertBound(raw.heightCm, 20, 260, 'الطول');

      if (
        bpSystolic !== undefined &&
        bpDiastolic !== undefined &&
        bpSystolic <= bpDiastolic
      ) {
        throw new BadRequestException(
          'الضغط الانقباضي يجب أن يكون أكبر من الانبساطي',
        );
      }

      if (
        pulse === undefined &&
        respRate === undefined &&
        temperature === undefined &&
        o2Sat === undefined &&
        bpSystolic === undefined &&
        bpDiastolic === undefined &&
        weight === undefined &&
        height === undefined
      ) {
        throw new BadRequestException(
          'يجب أن تحتوي القراءة على مؤشر حيوي واحد على الأقل',
        );
      }

      const requestKey = `health-sync:${patientId}:${raw.source}:${externalId}`;
      const existing = await this.prisma.vitalSign.findUnique({
        where: { requestKey },
        select: { id: true },
      });
      if (existing) {
        deduplicatedCount++;
        items.push({
          id: existing.id,
          externalId,
          source: raw.source,
          status: 'deduplicated',
        });
        continue;
      }

      const requestFingerprint = createHash('sha256')
        .update(
          JSON.stringify({
            patientId,
            source: raw.source,
            externalId,
            recordedAt: recordedDate.toISOString(),
            pulse,
            respRate,
            temperature,
            o2Sat,
            bpSystolic,
            bpDiastolic,
            weight,
            height,
          }),
        )
        .digest('hex');

      const bmi =
        weight !== undefined && height !== undefined
          ? Number((weight / Math.pow(height / 100, 2)).toFixed(2))
          : undefined;

      const deviceSuffix = raw.deviceName?.trim()
        ? ` / ${raw.deviceName.trim().slice(0, 60)}`
        : '';
      const safetyTag = `[PATIENT_DEVICE:${raw.source}${deviceSuffix}]`;
      const noteText = raw.note?.trim() || 'مزامنة تلقائية من جهاز المريض';

      const created = await this.prisma.vitalSign.create({
        data: {
          requestKey,
          requestFingerprint,
          encounterId: encounter.id,
          pulse: pulse !== undefined ? Math.round(pulse) : undefined,
          respRate: respRate !== undefined ? Math.round(respRate) : undefined,
          temperature,
          o2Sat: o2Sat !== undefined ? Math.round(o2Sat) : undefined,
          bpSystolic:
            bpSystolic !== undefined ? Math.round(bpSystolic) : undefined,
          bpDiastolic:
            bpDiastolic !== undefined ? Math.round(bpDiastolic) : undefined,
          weight,
          height,
          bmi,
          note: `${safetyTag} ${noteText}`,
          createdAt: recordedDate,
          createdById: null,
        },
        select: { id: true },
      });

      syncedCount++;
      items.push({
        id: created.id,
        externalId,
        source: raw.source,
        status: 'created',
      });
    }

    return {
      syncedCount,
      deduplicatedCount,
      encounterId: encounter.id,
      items,
    };
  }

  // ==========================================
  // CONDITION (Problems/Diagnoses) — with patient isolation
  // ==========================================
  async getCondition(
    id: number,
    patientContext?: number,
  ): Promise<FhirConditionResource> {
    const problem = await this.prisma.patientProblem.findUnique({
      where: { id },
    });
    if (!problem) throw new NotFoundException('Condition not found');

    if (patientContext !== undefined && problem.patientId !== patientContext) {
      throw new ForbiddenException(
        `Access denied. Condition/${id} belongs to Patient/${problem.patientId}, ` +
          `but your token is scoped to Patient/${patientContext}.`,
      );
    }

    return this.mapToFhirCondition(problem);
  }

  async searchConditions(
    query: FhirSearchQuery,
    baseUrl: string,
    patientContext?: number,
  ): Promise<FhirBundle<FhirConditionResource>> {
    const where: Prisma.PatientProblemWhereInput = {};

    const scopedPatientId = this.resolvePatientFilter(query, patientContext);
    if (scopedPatientId !== undefined) {
      where.patientId = scopedPatientId;
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.patientProblem.findMany({
        where,
        take: 50,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.patientProblem.count({ where }),
    ]);
    const resources = items.map((p) => this.mapToFhirCondition(p));
    return this.createBundle(resources, total, `${baseUrl}/Condition`);
  }

  private mapToFhirCondition(problem: PatientProblem): FhirConditionResource {
    const clinicalStatus = problem.resolvedDate ? 'resolved' : 'active';
    return {
      resourceType: 'Condition',
      id: problem.id.toString(),
      clinicalStatus: {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/condition-clinical',
            code: clinicalStatus,
            display: clinicalStatus,
          },
        ],
      },
      verificationStatus: {
        coding: [
          {
            system:
              'http://terminology.hl7.org/CodeSystem/condition-ver-status',
            code: 'confirmed',
            display: 'Confirmed',
          },
        ],
      },
      category: [
        {
          coding: [
            {
              system:
                'http://terminology.hl7.org/CodeSystem/condition-category',
              code: 'problem-list-item',
              display: 'Problem List Item',
            },
          ],
        },
      ],
      code: {
        coding: [
          { system: 'http://snomed.info/sct', display: problem.description },
        ],
        text: problem.description,
      },
      subject: { reference: `Patient/${problem.patientId}` },
      onsetDateTime: problem.onsetDate
        ? problem.onsetDate.toISOString()
        : problem.createdAt.toISOString(),
      abatementDateTime: problem.resolvedDate
        ? problem.resolvedDate.toISOString()
        : undefined,
      recordedDate: problem.createdAt.toISOString(),
    };
  }

  // ==========================================
  // ALLERGY INTOLERANCE — with patient isolation
  // ==========================================
  async getAllergy(
    id: number,
    patientContext?: number,
  ): Promise<FhirAllergyIntoleranceResource> {
    const allergy = await this.prisma.patientAllergy.findUnique({
      where: { id },
    });
    if (!allergy) throw new NotFoundException('Allergy not found');

    if (patientContext !== undefined && allergy.patientId !== patientContext) {
      throw new ForbiddenException(
        `Access denied. AllergyIntolerance/${id} belongs to Patient/${allergy.patientId}, ` +
          `but your token is scoped to Patient/${patientContext}.`,
      );
    }

    return this.mapToFhirAllergy(allergy);
  }

  async searchAllergies(
    query: FhirSearchQuery,
    baseUrl: string,
    patientContext?: number,
  ): Promise<FhirBundle<FhirAllergyIntoleranceResource>> {
    const where: Prisma.PatientAllergyWhereInput = {};

    const scopedPatientId = this.resolvePatientFilter(query, patientContext);
    if (scopedPatientId !== undefined) {
      where.patientId = scopedPatientId;
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.patientAllergy.findMany({
        where,
        take: 50,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.patientAllergy.count({ where }),
    ]);
    const resources = items.map((a) => this.mapToFhirAllergy(a));
    return this.createBundle(resources, total, `${baseUrl}/AllergyIntolerance`);
  }

  private mapToFhirAllergy(
    allergy: PatientAllergy,
  ): FhirAllergyIntoleranceResource {
    // Map severity to FHIR ValueSet
    const severityMap: Record<string, string> = {
      MILD: 'mild',
      MODERATE: 'moderate',
      SEVERE: 'severe',
      mild: 'mild',
      moderate: 'moderate',
      severe: 'severe',
    };

    return {
      resourceType: 'AllergyIntolerance',
      id: allergy.id.toString(),
      clinicalStatus: {
        coding: [
          {
            system:
              'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
            code: 'active',
            display: 'Active',
          },
        ],
      },
      verificationStatus: {
        coding: [
          {
            system:
              'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification',
            code: 'confirmed',
            display: 'Confirmed',
          },
        ],
      },
      type: 'allergy',
      category: ['medication'],
      code: {
        coding: [
          { system: 'http://snomed.info/sct', display: allergy.allergen },
        ],
        text: allergy.allergen,
      },
      patient: { reference: `Patient/${allergy.patientId}` },
      reaction: allergy.reaction
        ? [
            {
              manifestation: [
                {
                  coding: [{ display: allergy.reaction }],
                  text: allergy.reaction,
                },
              ],
              severity:
                (allergy.severity && severityMap[allergy.severity]) ||
                'moderate',
            },
          ]
        : undefined,
      recordedDate: allergy.createdAt.toISOString(),
    };
  }

  // ==========================================
  // MEDICATION REQUEST — Individual resources per item
  // ==========================================

  /**
   * GET /MedicationRequest/:id
   *
   * Returns a Bundle of MedicationRequest resources — one per PrescriptionItem.
   * This follows the FHIR R4 specification which recommends one MedicationRequest
   * per medication, rather than bundling them into a single resource.
   */
  async getMedicationRequest(
    id: number,
    patientContext?: number,
  ): Promise<
    FhirMedicationRequestResource | FhirBundle<FhirMedicationRequestResource>
  > {
    const prescription = await this.prisma.prescription.findUnique({
      where: { id },
      include: medicationRequestInclude,
    });
    if (!prescription)
      throw new NotFoundException('MedicationRequest not found');

    if (
      patientContext !== undefined &&
      prescription.patientId !== patientContext
    ) {
      throw new ForbiddenException(
        `Access denied. MedicationRequest (Prescription/${id}) belongs to Patient/${prescription.patientId}, ` +
          `but your token is scoped to Patient/${patientContext}.`,
      );
    }

    // Map each PrescriptionItem to a separate MedicationRequest
    const resources = this.mapPrescriptionToMedicationRequests(
      prescription,
      prescription.dispenses[0]?.partialClosureReason,
    );

    if (resources.length === 1) {
      return resources[0]; // Single medication — return directly
    }

    // Multiple medications — return as a Bundle
    return {
      resourceType: 'Bundle',
      type: 'collection',
      total: resources.length,
      entry: resources.map((r) => ({
        fullUrl: `MedicationRequest/${r.id}`,
        resource: r,
      })),
    };
  }

  async searchMedicationRequests(
    query: FhirSearchQuery,
    baseUrl: string,
    patientContext?: number,
  ): Promise<FhirBundle<FhirMedicationRequestResource>> {
    const where: Prisma.PrescriptionWhereInput = {};

    const scopedPatientId = this.resolvePatientFilter(query, patientContext);
    if (scopedPatientId !== undefined) {
      where.patientId = scopedPatientId;
    }

    const requestedStatus = this.getQueryString(query, 'status');
    if (requestedStatus && requestedStatus.toLowerCase() === 'stopped') {
      where.status = 'PARTIALLY_COMPLETED';
      where.dispenses = { some: { partialClosureReason: { not: null } } };
    } else if (requestedStatus) {
      where.status = requestedStatus.toUpperCase() as PrescriptionStatus;
    }

    const [items] = await this.prisma.$transaction([
      this.prisma.prescription.findMany({
        where,
        include: medicationRequestInclude,
        take: 50,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.prescription.count({ where }),
    ]);

    // Flatten: each PrescriptionItem becomes its own MedicationRequest
    const resources: FhirMedicationRequestResource[] = [];
    for (const prescription of items) {
      resources.push(
        ...this.mapPrescriptionToMedicationRequests(
          prescription,
          prescription.dispenses[0]?.partialClosureReason,
        ),
      );
    }

    return this.createBundle(
      resources,
      resources.length,
      `${baseUrl}/MedicationRequest`,
    );
  }

  /**
   * Maps a Prescription (with items) to individual MedicationRequest resources.
   * Each PrescriptionItem generates a separate MedicationRequest with its own
   * dosageInstruction, making it compliant with the FHIR R4 standard.
   */
  private mapPrescriptionToMedicationRequests(
    prescription: PrescriptionWithMedicationInclude,
    closureReason?: string | null,
  ): FhirMedicationRequestResource[] {
    const sourceStatus: string = prescription.status;
    const finalPartial =
      sourceStatus === 'PARTIALLY_COMPLETED' && Boolean(closureReason);
    const status = finalPartial
      ? 'stopped'
      : sourceStatus === 'DRAFT'
        ? 'draft'
        : sourceStatus === 'CANCELLED'
          ? 'cancelled'
          : sourceStatus === 'ACTIVE'
            ? 'active'
            : 'completed';
    if (!prescription.items || prescription.items.length === 0) {
      // Prescription with no items — return a single placeholder
      return [
        {
          resourceType: 'MedicationRequest',
          id: `${prescription.id}-0`,
          status,
          intent: 'order',
          subject: { reference: `Patient/${prescription.patientId}` },
          encounter: { reference: `Encounter/${prescription.encounterId}` },
          requester: { reference: `Practitioner/${prescription.doctorId}` },
          authoredOn: prescription.createdAt.toISOString(),
          medicationCodeableConcept: { text: 'Unspecified Medication' },
          groupIdentifier: {
            system: 'http://saraya-erp.com/prescription',
            value: prescription.id.toString(),
          },
        },
      ];
    }

    return prescription.items.map((item, index: number) => {
      const resource: FhirMedicationRequestResource = {
        resourceType: 'MedicationRequest',
        id: `${prescription.id}-${index}`,
        meta: {
          lastUpdated: prescription.createdAt?.toISOString(),
        },
        status,
        ...(sourceStatus === 'PARTIALLY_COMPLETED' &&
          closureReason && {
            statusReason: { text: closureReason },
          }),
        intent: 'order',
        subject: { reference: `Patient/${prescription.patientId}` },
        encounter: { reference: `Encounter/${prescription.encounterId}` },
        requester: { reference: `Practitioner/${prescription.doctorId}` },
        authoredOn: prescription.createdAt.toISOString(),
        // Group identifier links all MedicationRequests from the same Prescription
        groupIdentifier: {
          system: 'http://saraya-erp.com/prescription',
          value: prescription.id.toString(),
        },
        medicationCodeableConcept: {
          coding: [
            ...(item.product?.barcode
              ? [
                  {
                    system: 'http://saraya-erp.com/product',
                    code: item.product.barcode,
                    display: item.product.name,
                  },
                ]
              : []),
          ],
          text: item.product?.name || 'Unknown Medication',
        },
      };

      // Dosage instructions
      const dosageInstruction: FhirMedicationDosageInstruction = {};
      if (item.dose) dosageInstruction.text = item.dose;
      if (item.frequency)
        dosageInstruction.timing = { code: { text: item.frequency } };
      if (item.durationDays)
        dosageInstruction.timing = {
          ...(dosageInstruction.timing || {}),
          repeat: {
            boundsPeriod: { start: prescription.createdAt.toISOString() },
          },
        };
      if (item.route) dosageInstruction.route = { text: item.route };
      if (item.quantity) {
        dosageInstruction.doseAndRate = [
          {
            doseQuantity: {
              value: Number(item.quantity),
              unit: 'dose',
            },
          },
        ];
      }

      if (Object.keys(dosageInstruction).length > 0) {
        resource.dosageInstruction = [dosageInstruction];
      }

      // Dispense request
      if (item.quantity) {
        resource.dispenseRequest = {
          quantity: { value: Number(item.quantity), unit: 'dose' },
        };
      }

      if (prescription.notes) {
        resource.note = [{ text: prescription.notes }];
      }

      return resource;
    });
  }

  // ==========================================
  // PROCEDURE (SurgeryCase) — with patient isolation
  // ==========================================
  async getProcedure(
    id: number,
    patientContext?: number,
  ): Promise<FhirProcedureResource> {
    const surgery = await this.prisma.surgeryCase.findUnique({
      where: { id },
      include: { encounter: true },
    });
    if (!surgery) throw new NotFoundException('Procedure not found');

    const surgeryPatientId = surgery.encounter?.patientId;
    if (patientContext !== undefined && surgeryPatientId !== patientContext) {
      throw new ForbiddenException(
        `Access denied. Procedure/${id} belongs to Patient/${surgeryPatientId}, ` +
          `but your token is scoped to Patient/${patientContext}.`,
      );
    }

    return this.mapToFhirProcedure(surgery);
  }

  async searchProcedures(
    query: FhirSearchQuery,
    baseUrl: string,
    patientContext?: number,
  ): Promise<FhirBundle<FhirProcedureResource>> {
    const where: Prisma.SurgeryCaseWhereInput = {};

    const scopedPatientId = this.resolvePatientFilter(query, patientContext);
    if (scopedPatientId !== undefined) {
      where.encounter = { patientId: scopedPatientId };
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.surgeryCase.findMany({
        where,
        include: { encounter: true },
        take: 50,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.surgeryCase.count({ where }),
    ]);
    const resources = items.map((s) => this.mapToFhirProcedure(s));
    return this.createBundle(resources, total, `${baseUrl}/Procedure`);
  }

  private mapToFhirProcedure(
    surgery: SurgeryWithEncounter,
  ): FhirProcedureResource {
    const statusMap: Record<string, string> = {
      COMPLETED: 'completed',
      SCHEDULED: 'preparation',
      IN_PROGRESS: 'in-progress',
      CANCELLED: 'stopped',
    };

    const patientRef =
      surgery.encounter && surgery.encounter.patientId
        ? `Patient/${surgery.encounter.patientId}`
        : 'Patient/unknown';

    return {
      resourceType: 'Procedure',
      id: surgery.id.toString(),
      status: statusMap[surgery.status] || 'unknown',
      category: {
        coding: [
          {
            system: 'http://snomed.info/sct',
            code: '387713003',
            display: 'Surgical procedure',
          },
        ],
      },
      code: {
        text: surgery.surgeryName,
      },
      subject: { reference: patientRef },
      encounter: { reference: `Encounter/${surgery.encounterId}` },
      performedPeriod: {
        start: surgery.actualStart
          ? surgery.actualStart.toISOString()
          : surgery.scheduledStart.toISOString(),
        end: surgery.actualEnd ? surgery.actualEnd.toISOString() : undefined,
      },
      note: surgery.surgeonNotes ? [{ text: surgery.surgeonNotes }] : undefined,
    };
  }

  // ==========================================
  // SUBSCRIPTIONS — Real Webhook Dispatch
  // ==========================================

  async createSubscription(
    payload: Record<string, unknown>,
  ): Promise<FhirSubscriptionResource> {
    if (payload.resourceType !== 'Subscription') {
      throw new BadRequestException(
        'Invalid resourceType, expected Subscription',
      );
    }

    // Validate required fields
    const criteria =
      typeof payload.criteria === 'string' && payload.criteria.trim()
        ? payload.criteria
        : undefined;
    if (!criteria) {
      throw new BadRequestException(
        'Subscription requires a criteria field (e.g., "Observation?patient=Patient/1")',
      );
    }
    const channel = this.asRecord(payload.channel);
    if (channel?.type !== 'rest-hook') {
      throw new BadRequestException(
        'Only rest-hook channel type is currently supported',
      );
    }
    const endpoint =
      typeof channel.endpoint === 'string' && channel.endpoint.trim()
        ? channel.endpoint
        : undefined;
    if (!endpoint) {
      throw new BadRequestException(
        'Subscription channel requires an endpoint URL',
      );
    }

    const reason =
      typeof payload.reason === 'string' && payload.reason
        ? payload.reason
        : 'FHIR event notification';
    const channelPayload =
      typeof channel.payload === 'string' && channel.payload
        ? channel.payload
        : 'application/fhir+json';
    const headers = Array.isArray(channel.header)
      ? channel.header.map((h) => String(h))
      : [];
    const endDate =
      typeof payload.end === 'string' || payload.end instanceof Date
        ? new Date(payload.end)
        : undefined;

    const id = `sub_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

    await this.prisma.fhirSubscription.create({
      data: {
        id,
        status: 'active',
        reason,
        criteria,
        endpoint,
        payload: channelPayload,
        headers,
        end: endDate ?? null,
      },
    });

    this.logger.log(
      `📡 FHIR Subscription created: ${id} | criteria: ${criteria} | endpoint: ${endpoint}`,
    );

    return this.mapToFhirSubscription(
      id,
      'active',
      reason,
      criteria,
      endpoint,
      channelPayload,
      headers,
      endDate,
    );
  }

  private mapToFhirSubscription(
    id: string,
    status: string,
    reason: string,
    criteria: string,
    endpoint: string,
    payloadStr: string,
    headers: Prisma.JsonValue | string[] | null | undefined,
    end?: Date,
  ): FhirSubscriptionResource {
    const rawHeaders: unknown[] = Array.isArray(headers) ? headers : [];
    const normalizedHeaders = rawHeaders.filter(
      (h): h is string => typeof h === 'string',
    );
    return {
      resourceType: 'Subscription',
      id,
      status,
      reason,
      criteria,
      channel: {
        type: 'rest-hook',
        endpoint,
        payload: payloadStr,
        header: normalizedHeaders,
      },
      end: end ? end.toISOString() : undefined,
    };
  }

  async getSubscription(id: string) {
    const sub = await this.prisma.fhirSubscription.findUnique({
      where: { id },
    });
    if (!sub) throw new NotFoundException('Subscription not found');
    return this.mapToFhirSubscription(
      sub.id,
      sub.status,
      sub.reason,
      sub.criteria,
      sub.endpoint,
      sub.payload,
      sub.headers,
      sub.end || undefined,
    );
  }

  /**
   * List all active subscriptions.
   */
  async listSubscriptions(baseUrl: string) {
    const subs = await this.prisma.fhirSubscription.findMany({
      where: { status: 'active' },
    });
    const resources = subs.map((sub) =>
      this.mapToFhirSubscription(
        sub.id,
        sub.status,
        sub.reason,
        sub.criteria,
        sub.endpoint,
        sub.payload,
        sub.headers,
        sub.end || undefined,
      ),
    );
    return this.createBundle(
      resources,
      resources.length,
      `${baseUrl}/Subscription`,
    );
  }

  /**
   * Real FHIR Event Dispatcher.
   *
   * When a clinical event occurs (e.g., Observation created),
   * this method iterates over active subscriptions, matches the criteria,
   * and dispatches HTTP POST webhooks to the registered endpoints.
   *
   * This replaces the previous stub (console.log-only) implementation.
   */
  async emitFhirEvent(
    resourceType: string,
    resourceId: number,
    patientId?: number,
  ) {
    const subscriptions = await this.prisma.fhirSubscription.findMany({
      where: { status: 'active' },
    });
    if (subscriptions.length === 0) return;

    this.logger.log(
      `🔔 FHIR Event: ${resourceType}/${resourceId} — checking ${subscriptions.length} active subscriptions`,
    );

    for (const sub of subscriptions) {
      // Check if subscription has expired
      if (sub.end && new Date(sub.end) < new Date()) {
        await this.prisma.fhirSubscription.update({
          where: { id: sub.id },
          data: { status: 'off' },
        });
        this.logger.log(`⏰ Subscription ${sub.id} expired, deactivating`);
        continue;
      }

      // Match criteria: "Observation?patient=Patient/1" or just "Observation"
      const criteriaMatch = this.matchesCriteria(
        sub.criteria,
        resourceType,
        patientId,
      );
      if (!criteriaMatch) continue;

      // Dispatch the webhook
      const endpoint = sub.endpoint;
      const notificationPayload: FhirWebhookNotificationPayload = {
        resourceType: 'Bundle',
        type: 'history',
        timestamp: new Date().toISOString(),
        entry: [
          {
            fullUrl: `${resourceType}/${resourceId}`,
            resource: {
              resourceType,
              id: resourceId.toString(),
            },
            request: {
              method: 'POST',
              url: `${resourceType}/${resourceId}`,
            },
          },
        ],
      };

      const normalizedHeaders = Array.isArray(sub.headers)
        ? sub.headers.filter((h): h is string => typeof h === 'string')
        : [];

      // Non-blocking HTTP dispatch using native fetch
      void this.dispatchWebhook(
        sub.id,
        endpoint,
        notificationPayload,
        normalizedHeaders,
      );
    }
  }

  /**
   * Matches subscription criteria against a triggered event.
   *
   * Criteria format: "ResourceType" or "ResourceType?param=value"
   * Examples:
   * - "Observation" → matches any Observation event
   * - "Observation?patient=Patient/5" → matches Observation events for Patient/5
   */
  private matchesCriteria(
    criteria: string,
    resourceType: string,
    patientId?: number,
  ): boolean {
    if (!criteria) return false;

    const [critResource, critParams] = criteria.split('?');

    // Resource type must match
    if (critResource !== resourceType) return false;

    // If no query params in criteria, any event of this type matches
    if (!critParams) return true;

    // Parse and check query parameters
    const params = new URLSearchParams(critParams);
    const patientFilter = params.get('patient');

    if (patientFilter && patientId) {
      const filteredId = patientFilter.startsWith('Patient/')
        ? parseInt(patientFilter.split('/')[1])
        : parseInt(patientFilter);
      return filteredId === patientId;
    }

    return true;
  }

  /**
   * Dispatches a webhook POST to the subscription endpoint.
   * Runs asynchronously and logs results without blocking the main flow.
   */
  private async dispatchWebhook(
    subId: string,
    endpoint: string,
    payload: FhirWebhookNotificationPayload,
    headers?: string[],
  ) {
    try {
      const fetchHeaders: Record<string, string> = {
        'Content-Type': 'application/fhir+json',
      };

      // Parse custom headers (format: "Key: Value")
      if (headers && Array.isArray(headers)) {
        for (const h of headers) {
          const colonIdx = h.indexOf(':');
          if (colonIdx > 0) {
            fetchHeaders[h.substring(0, colonIdx).trim()] = h
              .substring(colonIdx + 1)
              .trim();
          }
        }
      }

      this.logger.log(`📤 Dispatching webhook ${subId} → ${endpoint}`);

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: fetchHeaders,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000), // 10 second timeout
      });

      if (response.ok) {
        this.logger.log(
          `✅ Webhook ${subId} delivered successfully (${response.status})`,
        );
      } else {
        this.logger.warn(
          `⚠️ Webhook ${subId} returned ${response.status}: ${response.statusText}`,
        );
      }
    } catch (error: unknown) {
      // Network errors are logged but don't crash the system
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `❌ Webhook ${subId} dispatch failed to ${endpoint}: ${message}`,
      );
    }
  }

  // ==========================================
  // BULK DATA EXPORT (Patient-Level)
  // ==========================================

  /**
   * Generates a synchronous NDJSON stream of all patient clinical data.
   * Format: One JSON FHIR resource per line.
   * This is part of the FHIR Bulk Data Access specification.
   */
  async exportPatientData(patientId: number): Promise<string> {
    const ndjsonLines: string[] = [];

    // 1. Patient Resource
    const patientResponse = await this.getPatient(patientId);
    ndjsonLines.push(JSON.stringify(patientResponse));

    // 2. Encounters
    const encounters = await this.prisma.encounter.findMany({
      where: { patientId },
    });
    encounters.forEach((e) =>
      ndjsonLines.push(JSON.stringify(this.mapToFhirEncounter(e))),
    );

    // 3. Observations (Vitals)
    const vitals = await this.prisma.vitalSign.findMany({
      where: { encounter: { patientId } },
      include: { encounter: true },
    });
    vitals.forEach((v) =>
      ndjsonLines.push(JSON.stringify(this.mapToFhirObservation(v))),
    );

    // 4. Conditions (Problems)
    const problems = await this.prisma.patientProblem.findMany({
      where: { patientId },
    });
    problems.forEach((p) =>
      ndjsonLines.push(JSON.stringify(this.mapToFhirCondition(p))),
    );

    // 5. Allergies
    const allergies = await this.prisma.patientAllergy.findMany({
      where: { patientId },
    });
    allergies.forEach((a) =>
      ndjsonLines.push(JSON.stringify(this.mapToFhirAllergy(a))),
    );

    // 6. MedicationRequests (Prescriptions)
    const prescriptions = await this.prisma.prescription.findMany({
      where: { patientId },
      include: medicationRequestInclude,
    });
    prescriptions.forEach((p) => {
      const mappedItems = this.mapPrescriptionToMedicationRequests(
        p,
        p.dispenses[0]?.partialClosureReason,
      );
      mappedItems.forEach((reqItem) =>
        ndjsonLines.push(JSON.stringify(reqItem)),
      );
    });

    this.logger.log(
      `📦 Bulk Data Export generated for Patient/${patientId}: ${ndjsonLines.length} resources`,
    );
    return ndjsonLines.join('\n') + '\n';
  }

  // ==========================================
  // DOCUMENT REFERENCE (IHE XDS.b Profile)
  // ==========================================

  async getDocumentReference(id: string, patientContext?: number) {
    const docId = parseInt(id);
    if (isNaN(docId)) throw new BadRequestException('Invalid Document ID');

    const clinicalNote = await this.prisma.clinicalNote.findUnique({
      where: { id: docId },
      include: { encounter: true },
    });

    if (!clinicalNote)
      throw new NotFoundException('DocumentReference not found');

    if (
      patientContext !== undefined &&
      clinicalNote.encounter?.patientId !== patientContext
    ) {
      throw new ForbiddenException(
        `Access denied. DocumentReference belongs to Patient/${clinicalNote.encounter?.patientId}.`,
      );
    }

    return this.mapToFhirDocumentReference(clinicalNote);
  }

  async searchDocumentReferences(
    query: FhirSearchQuery,
    baseUrl: string,
    patientContext?: number,
  ): Promise<FhirBundle<FhirDocumentReferenceResource>> {
    const where: Prisma.ClinicalNoteWhereInput = {};

    const scopedPatientId = this.resolvePatientFilter(query, patientContext);
    if (scopedPatientId !== undefined) {
      where.encounter = { patientId: scopedPatientId };
    }

    // Optional query.type (e.g., http://loinc.org|11488-4 Consultation Note)
    // reserved for future LOINC-to-note-type mapping.

    const [items, total] = await this.prisma.$transaction([
      this.prisma.clinicalNote.findMany({
        where,
        take: 50,
        orderBy: { createdAt: 'desc' },
        include: { encounter: true },
      }),
      this.prisma.clinicalNote.count({ where }),
    ]);

    const resources = items.map((n) => this.mapToFhirDocumentReference(n));
    return this.createBundle(resources, total, `${baseUrl}/DocumentReference`);
  }

  private mapToFhirDocumentReference(
    note: ClinicalNoteWithEncounter,
  ): FhirDocumentReferenceResource {
    const patientRef = note.encounter?.patientId
      ? `Patient/${note.encounter.patientId}`
      : 'Patient/unknown';

    return {
      resourceType: 'DocumentReference',
      id: note.id.toString(),
      status: 'current',
      type: {
        coding: [
          {
            system: 'http://loinc.org',
            code: '11488-4',
            display: 'Consultation note',
          },
        ],
        text: 'Clinical Note',
      },
      subject: { reference: patientRef },
      context: note.encounterId
        ? { encounter: [{ reference: `Encounter/${note.encounterId}` }] }
        : undefined,
      author: note.createdById
        ? [{ reference: `Practitioner/${note.createdById}` }]
        : undefined,
      date: note.createdAt.toISOString(),
      content: [
        {
          attachment: {
            contentType: 'text/plain',
            data: Buffer.from(note.content ?? '').toString('base64'),
            title: 'Clinical Note Details',
          },
        },
      ],
    };
  }

  // ==========================================
  // CDS HOOKS — Context-Aware Decision Support
  // ==========================================
  getCdsServices() {
    return {
      services: [
        {
          hook: 'order-select',
          title: 'Saraya Drug Allergy Interaction Checker',
          description:
            "Checks for drug-allergy interactions when prescribing medications. Evaluates the patient's recorded allergies against the selected medication using a comprehensive interaction database.",
          id: 'medication-advisor-1',
          prefetch: {
            patient: 'Patient/{{context.patientId}}',
            allergies: 'AllergyIntolerance?patient={{context.patientId}}',
          },
        },
        {
          hook: 'patient-view',
          title: 'Saraya Patient Safety Alerts',
          description:
            'Displays critical safety alerts when viewing a patient chart, including active allergy warnings and medication alerts.',
          id: 'patient-alerts-1',
          prefetch: {
            patient: 'Patient/{{context.patientId}}',
            allergies: 'AllergyIntolerance?patient={{context.patientId}}',
          },
        },
      ],
    };
  }

  /**
   * Enterprise CDS Hooks Handler
   *
   * Evaluates clinical context in real-time:
   * 1. Extracts patient ID and selected medications from the CDS request
   * 2. Queries the patient's actual allergies from the database
   * 3. Checks for drug-allergy interactions using the interaction map
   * 4. Returns warning cards ONLY when real interactions are detected
   *
   * @param serviceId - The CDS service to invoke (e.g., 'medication-advisor-1')
   * @param payload - The CDS Hooks request payload with context and prefetch data
   */
  async handleCdsHook(
    serviceId: string,
    payload: Record<string, unknown>,
  ): Promise<{ cards: CdsHooksCard[] }> {
    const context = this.asRecord(payload?.context);
    const rawPatientId = context?.patientId;
    const patientId =
      typeof rawPatientId === 'string' || typeof rawPatientId === 'number'
        ? Number(rawPatientId)
        : NaN;
    if (
      !Number.isSafeInteger(patientId) ||
      patientId <= 0 ||
      !(await this.prisma.patient.findFirst({ where: { id: patientId } }))
    ) {
      throw new NotFoundException(
        'Patient not found in the authorized context',
      );
    }
    if (serviceId === 'medication-advisor-1') {
      return this.handleMedicationAdvisor(payload);
    }

    if (serviceId === 'patient-alerts-1') {
      return this.handlePatientAlerts(payload);
    }

    throw new NotFoundException(`CDS service '${serviceId}' not found`);
  }

  private parseCdsPatientId(
    context: Record<string, unknown> | undefined,
    includeFallbackPatientKey: boolean = false,
  ): number | null {
    const raw =
      context?.patientId ??
      (includeFallbackPatientKey ? context?.patient : undefined);
    if (typeof raw !== 'string' && typeof raw !== 'number') {
      return null;
    }
    const parsed = parseInt(String(raw), 10);
    return Number.isNaN(parsed) ? null : parsed;
  }

  /**
   * Medication Advisor CDS Hook — Drug-Allergy Interaction Checker
   *
   * Expected payload structure (per CDS Hooks spec):
   * {
   *   context: {
   *     patientId: "123",
   *     selections: ["MedicationRequest/abc"],
   *     draftOrders: {
   *       resourceType: "Bundle",
   *       entry: [{ resource: { resourceType: "MedicationRequest", medicationCodeableConcept: { text: "Amoxicillin" } } }]
   *     }
   *   },
   *   prefetch: { ... }
   * }
   */
  private async handleMedicationAdvisor(
    payload: Record<string, unknown>,
  ): Promise<{ cards: CdsHooksCard[] }> {
    const cards: CdsHooksCard[] = [];

    // Extract patient ID from context
    const patientId = this.parseCdsPatientId(
      this.asRecord(payload?.context),
      true,
    );

    if (!patientId) {
      return { cards: [] }; // No patient context — can't evaluate
    }

    // Query the patient's actual allergies from database
    const allergies = await this.prisma.patientAllergy.findMany({
      where: { patientId },
    });

    if (allergies.length === 0) {
      return { cards: [] }; // No allergies recorded — no interactions possible
    }

    // Extract the medications being ordered from the CDS context
    const medications = this.extractMedicationsFromContext(payload);

    if (medications.length === 0) {
      return { cards: [] }; // No medications to evaluate
    }

    // Check each medication against each allergy
    for (const medication of medications) {
      const medNameLower = medication.toLowerCase();

      for (const allergy of allergies) {
        const allergenLower = (allergy.allergen || '').toLowerCase();

        // Check the drug-allergy interaction map
        const interactions = this.findInteractions(medNameLower, allergenLower);

        if (interactions) {
          cards.push({
            uuid: `alert-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            summary: `⚠️ Drug-Allergy Interaction: ${medication} ↔ ${allergy.allergen}`,
            detail:
              `Patient has a recorded allergy to **${allergy.allergen}** ` +
              `(severity: ${allergy.severity || 'unknown'})` +
              `${allergy.reaction ? `, reaction: ${allergy.reaction}` : ''}. ` +
              `The prescribed medication **${medication}** has a known interaction ` +
              `with this allergen class. Please review and consider alternatives.`,
            indicator: allergy.severity === 'SEVERE' ? 'critical' : 'warning',
            source: {
              label: 'Saraya CDS Rules Engine',
              url: 'https://saraya-erp.com/cds/drug-interactions',
            },
            suggestions: [
              {
                label: 'Remove this medication',
                uuid: `remove-${Date.now()}`,
                actions: [
                  {
                    type: 'delete',
                    description: `Remove ${medication} from the prescription due to allergy interaction`,
                  },
                ],
              },
            ],
            links: [
              {
                label: 'View patient allergy record',
                url: `https://saraya-erp.com/patients/${patientId}/chart`,
                type: 'absolute',
              },
            ],
          });
        }
      }
    }

    this.logger.log(
      `🧠 CDS medication-advisor: Patient/${patientId} | ` +
        `${medications.length} medication(s) checked | ` +
        `${allergies.length} allergy(ies) | ` +
        `${cards.length} interaction(s) found`,
    );

    return { cards };
  }

  /**
   * Patient Alerts CDS Hook — Shows active safety alerts
   */
  private async handlePatientAlerts(
    payload: Record<string, unknown>,
  ): Promise<{ cards: CdsHooksCard[] }> {
    const cards: CdsHooksCard[] = [];

    const patientId = this.parseCdsPatientId(this.asRecord(payload?.context));

    if (!patientId) {
      return { cards: [] };
    }

    // Check for severe allergies
    const severeAllergies = await this.prisma.patientAllergy.findMany({
      where: { patientId, severity: 'SEVERE' },
    });

    if (severeAllergies.length > 0) {
      cards.push({
        uuid: `safety-allergy-${Date.now()}`,
        summary: `🚨 ${severeAllergies.length} SEVERE allergy/allergies on record`,
        detail:
          `This patient has severe allergies to: **${severeAllergies.map((a) => a.allergen).join(', ')}**. ` +
          `Exercise extreme caution when prescribing or administering medications.`,
        indicator: 'critical',
        source: { label: 'Saraya Patient Safety System' },
      });
    }

    return { cards };
  }

  /**
   * Extracts medication names from the CDS Hooks payload.
   * Supports multiple formats used by different EHR systems.
   */
  private extractMedicationsFromContext(
    payload: Record<string, unknown>,
  ): string[] {
    const medications: string[] = [];
    const context = this.asRecord(payload?.context);
    const draftOrders = this.asRecord(context?.draftOrders);

    // Format 1: draftOrders Bundle (standard CDS Hooks)
    if (Array.isArray(draftOrders?.entry)) {
      for (const rawEntry of draftOrders.entry) {
        const entry = this.asRecord(rawEntry);
        const resource = this.asRecord(entry?.resource);
        if (resource?.resourceType === 'MedicationRequest') {
          const medConcept = this.asRecord(resource.medicationCodeableConcept);
          const firstCoding = Array.isArray(medConcept?.coding)
            ? this.asRecord(medConcept.coding[0])
            : undefined;
          const medRef = this.asRecord(resource.medicationReference);
          const medName =
            (typeof medConcept?.text === 'string' && medConcept.text) ||
            (typeof firstCoding?.display === 'string' && firstCoding.display) ||
            (typeof medRef?.display === 'string' && medRef.display) ||
            undefined;
          if (medName) medications.push(medName);
        }
      }
    }

    // Format 2: Simple medications array (custom format)
    if (Array.isArray(context?.medications)) {
      for (const rawMed of context.medications) {
        if (typeof rawMed === 'string') {
          medications.push(rawMed);
          continue;
        }
        const med = this.asRecord(rawMed);
        if (typeof med?.name === 'string' && med.name) {
          medications.push(med.name);
        } else if (typeof med?.text === 'string' && med.text) {
          medications.push(med.text);
        }
      }
    }

    // Format 3: Prefetch data (if medications were prefetched)
    const prefetch = this.asRecord(payload?.prefetch);
    const prefetchMeds = this.asRecord(prefetch?.medications);
    if (Array.isArray(prefetchMeds?.entry)) {
      for (const rawEntry of prefetchMeds.entry) {
        const entry = this.asRecord(rawEntry);
        const resource = this.asRecord(entry?.resource);
        const medConcept = this.asRecord(resource?.medicationCodeableConcept);
        if (typeof medConcept?.text === 'string' && medConcept.text) {
          medications.push(medConcept.text);
        }
      }
    }

    return medications;
  }

  /**
   * Checks if a medication has a known interaction with an allergen.
   * Uses the drug-allergy interaction knowledge base.
   */
  private findInteractions(medicationName: string, allergen: string): boolean {
    // Direct match check
    for (const [drug, allergyClasses] of Object.entries(
      DRUG_ALLERGY_INTERACTIONS,
    )) {
      // Check if the medication name contains or matches the drug key
      if (medicationName.includes(drug) || drug.includes(medicationName)) {
        // Check if the patient's allergen is in the interaction class
        if (
          allergyClasses.some(
            (a) => allergen.includes(a) || a.includes(allergen),
          )
        ) {
          return true;
        }
      }
    }

    // Fuzzy match: if the medication name directly matches the allergen
    if (
      medicationName.includes(allergen) ||
      allergen.includes(medicationName)
    ) {
      return true;
    }

    return false;
  }
}
