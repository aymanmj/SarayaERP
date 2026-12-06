import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { NphiesCryptoService } from './nphies-crypto.service';

export interface NphiesCoding {
  system: string;
  code: string;
  display?: string;
}

export interface NphiesOrganizationReference {
  type: 'Organization';
  identifier: {
    system: string;
    value: string;
  };
  display?: string;
}

export interface NphiesMessageHeader {
  resourceType: 'MessageHeader';
  id: string;
  meta: { profile: string[] };
  eventCoding: NphiesCoding;
  destination: Array<{
    endpoint: string;
    receiver: NphiesOrganizationReference;
  }>;
  sender: NphiesOrganizationReference;
  source: { endpoint: string };
  focus: Array<{ reference: string }>;
  extension: Array<{
    url: string;
    valueSignature: {
      type: NphiesCoding[];
      when: string;
      who: { reference: string };
      sigFormat: string;
      data: string;
    };
  }>;
}

export interface NphiesPatientResource {
  resourceType: 'Patient';
  id: string;
  meta: { profile: string[] };
  identifier: Array<{
    type: { coding: NphiesCoding[] };
    system: string;
    value: string;
  }>;
  name: Array<{
    text: string;
    family: string;
    given: string[];
  }>;
  gender: string;
  birthDate?: string;
  telecom: Array<{ system: string; value: string }>;
}

export interface NphiesCoverageResource {
  resourceType: 'Coverage';
  id: string;
  meta: { profile: string[] };
  identifier: Array<{ system: string; value: string }>;
  status: string;
  type: { coding: NphiesCoding[] };
  subscriber: { reference: string };
  beneficiary: { reference: string };
  relationship: { coding: NphiesCoding[] };
  payor: NphiesOrganizationReference[];
  class: Array<{
    type: { coding: NphiesCoding[] };
    value: string;
    name: string;
  }>;
}

export interface NphiesBundleEntry<T extends { id?: string }> {
  fullUrl: string;
  resource: T;
}

export interface NphiesBundle<T extends { id?: string } = { id?: string }> {
  resourceType: 'Bundle';
  id: string;
  type: 'message' | 'transaction';
  timestamp: string;
  entry: NphiesBundleEntry<T>[];
}

export interface NphiesAttachment {
  contentType: string;
  data: string;
  title: string;
  creation: string;
}

/**
 * خدمة بناء رسائل FHIR المتوافقة مع NPHIES
 *
 * NPHIES تستخدم FHIR R4 bundles لكل العمليات:
 * - Eligibility Request → CoverageEligibilityRequest
 * - Pre-Authorization → Claim (use=preauthorization)
 * - Claim Submission → Claim (use=claim)
 *
 * كل Bundle يحتوي:
 * 1. MessageHeader — يحدد نوع الرسالة والمُرسِل والمُستقبِل
 * 2. Resource entries — الموارد المطلوبة حسب نوع العملية
 *
 * @see https://build.fhir.org/ig/nichetech/NPHIES-Implementation-Guide/
 */
@Injectable()
export class NphiesService {
  private readonly logger = new Logger(NphiesService.name);

  /** معرّف المُرسِل (المستشفى/مقدم الخدمة) */
  private readonly senderId: string;
  /** معرّف المُستقبِل (NPHIES) */
  private readonly receiverId: string;
  /** Base URL لملفات التعريف (profiles) */
  private readonly profileBase: string;

  constructor(
    private configService: ConfigService,
    private cryptoService: NphiesCryptoService,
  ) {
    this.senderId = this.configService.get<string>(
      'NPHIES_SENDER_ID',
      'provider-org-001',
    );
    this.receiverId = this.configService.get<string>(
      'NPHIES_RECEIVER_ID',
      'payer-org-001',
    );
    this.profileBase =
      'http://nphies.sa/fhir/ksa/nphies-fs/StructureDefinition';
  }

  /**
   * بناء MessageHeader — مطلوب في كل Bundle NPHIES
   *
   * @param eventType نوع الحدث: eligibility-request | preauthorization | claim
   * @param focusRef مرجع المورد الأساسي في الـ Bundle
   */
  buildMessageHeader(eventType: string, focusRef: string): NphiesMessageHeader {
    const messageHeader: NphiesMessageHeader = {
      resourceType: 'MessageHeader',
      id: randomUUID(),
      meta: {
        profile: [`${this.profileBase}/message-header|1.0.0`],
      },
      eventCoding: {
        system: 'http://nphies.sa/terminology/CodeSystem/ksa-message-events',
        code: eventType,
      },
      destination: [
        {
          endpoint: `http://nphies.sa/license/payer-license/${this.receiverId}`,
          receiver: {
            type: 'Organization',
            identifier: {
              system: 'http://nphies.sa/license/payer-license',
              value: this.receiverId,
            },
          },
        },
      ],
      sender: {
        type: 'Organization',
        identifier: {
          system: 'http://nphies.sa/license/provider-license',
          value: this.senderId,
        },
      },
      source: {
        endpoint: `http://nphies.sa/license/provider-license/${this.senderId}`,
      },
      focus: [{ reference: focusRef }],
      extension: [],
    };

    // NPHIES Requires MessageHeader to be digitally signed (JWS)
    // We sign the header fields required by the spec.
    const signaturePayload = {
      id: messageHeader.id,
      eventCoding: messageHeader.eventCoding,
      focus: messageHeader.focus,
    };

    const signature = this.cryptoService.signPayload(signaturePayload);

    // Attach signature extension
    messageHeader.extension = [
      {
        url: 'http://nphies.sa/fhir/ksa/nphies-fs/StructureDefinition/signature',
        valueSignature: {
          type: [
            {
              system: 'urn:iso-astm:E1762-95:2013',
              code: '1.2.840.10065.1.12.1.1',
              display: "Author's Signature",
            },
          ],
          when: new Date().toISOString(),
          who: {
            reference: `http://nphies.sa/license/provider-license/${this.senderId}`,
          },
          sigFormat: 'application/jose',
          data: Buffer.from(signature).toString('base64'),
        },
      },
    ];

    return messageHeader;
  }

  /**
   * بناء FHIR Patient Resource
   */
  buildPatient(patient: {
    id: string;
    fullName: string;
    nationalId?: string;
    dateOfBirth?: Date;
    gender?: string;
    phone?: string;
  }): NphiesPatientResource {
    return {
      resourceType: 'Patient',
      id: patient.id,
      meta: {
        profile: [`${this.profileBase}/patient|1.0.0`],
      },
      identifier: patient.nationalId
        ? [
            {
              type: {
                coding: [
                  {
                    system: 'http://terminology.hl7.org/CodeSystem/v2-0203',
                    code: 'NI',
                  },
                ],
              },
              system: 'http://nphies.sa/identifier/national-id',
              value: patient.nationalId,
            },
          ]
        : [],
      name: [
        {
          text: patient.fullName,
          family: patient.fullName.split(' ').pop() || '',
          given: [patient.fullName.split(' ')[0] || ''],
        },
      ],
      gender: this.mapGender(patient.gender),
      birthDate: patient.dateOfBirth
        ? patient.dateOfBirth.toISOString().split('T')[0]
        : undefined,
      telecom: patient.phone ? [{ system: 'phone', value: patient.phone }] : [],
    };
  }

  /**
   * بناء FHIR Coverage Resource (بوليصة التأمين)
   */
  buildCoverage(coverage: {
    id: string;
    memberId: string;
    payerIdentifier: string;
    payerName: string;
    patientRef: string;
    relationship?: string;
    classValue?: string;
    className?: string;
  }): NphiesCoverageResource {
    return {
      resourceType: 'Coverage',
      id: coverage.id,
      meta: {
        profile: [`${this.profileBase}/coverage|1.0.0`],
      },
      identifier: [
        {
          system: `http://nphies.sa/license/payer-license/${coverage.payerIdentifier}`,
          value: coverage.memberId,
        },
      ],
      status: 'active',
      type: {
        coding: [
          {
            system: 'http://nphies.sa/terminology/CodeSystem/coverage-type',
            code: 'EHCPOL',
            display: 'extended healthcare',
          },
        ],
      },
      subscriber: { reference: coverage.patientRef },
      beneficiary: { reference: coverage.patientRef },
      relationship: {
        coding: [
          {
            system:
              'http://terminology.hl7.org/CodeSystem/subscriber-relationship',
            code: coverage.relationship || 'self',
          },
        ],
      },
      payor: [
        {
          type: 'Organization',
          identifier: {
            system: 'http://nphies.sa/license/payer-license',
            value: coverage.payerIdentifier,
          },
          display: coverage.payerName,
        },
      ],
      class: coverage.classValue
        ? [
            {
              type: {
                coding: [
                  {
                    system:
                      'http://terminology.hl7.org/CodeSystem/coverage-class',
                    code: 'group',
                  },
                ],
              },
              value: coverage.classValue,
              name: coverage.className || coverage.classValue,
            },
          ]
        : [],
    };
  }

  /**
   * بناء FHIR Bundle كامل (الغلاف المشترك)
   *
   * @param type نوع البوندل (message)
   * @param entries مصفوفة الموارد
   */
  buildBundle<T extends { id?: string }>(
    type: 'message' | 'transaction',
    entries: T[],
  ): NphiesBundle<T> {
    return {
      resourceType: 'Bundle',
      id: randomUUID(),
      type,
      timestamp: new Date().toISOString(),
      entry: entries.map((resource) => ({
        fullUrl: `urn:uuid:${resource.id || randomUUID()}`,
        resource,
      })),
    };
  }

  /**
   * تحويل جنس المريض من النظام إلى FHIR
   */
  private mapGender(gender?: string): string {
    switch (gender?.toUpperCase()) {
      case 'MALE':
        return 'male';
      case 'FEMALE':
        return 'female';
      default:
        return 'unknown';
    }
  }

  /**
   * بناء FHIR Attachment (مرفقات المطالبة أو الموافقة المسبقة)
   *
   * @param localFilePath مسار الملف على القرص المحلي
   * @param title عنوان المرفق (مثال: تقرير مختبر، أشعة)
   * @param contentType نوع الملف (مثال: application/pdf, image/jpeg)
   */
  buildAttachment(
    localFilePath: string,
    title: string,
    contentType: string = 'application/pdf',
    hospitalId?: number,
  ): NphiesAttachment | null {
    if (!Number.isSafeInteger(hospitalId) || !hospitalId || hospitalId <= 0) {
      throw new BadRequestException('A hospital-scoped attachment is required');
    }
    const uploadRoot = path.resolve(
      this.configService.get<string>('NPHIES_ATTACHMENT_ROOT') ||
        'uploads/nphies',
      String(hospitalId),
    );
    const target = path.resolve(localFilePath);
    if (!target.startsWith(uploadRoot + path.sep) || !fs.existsSync(target)) {
      throw new BadRequestException(
        'Attachment is outside the hospital upload directory or missing',
      );
    }
    const realRoot = fs.realpathSync(uploadRoot);
    const realTarget = fs.realpathSync(target);
    const stat = fs.statSync(realTarget);
    if (
      !realTarget.startsWith(realRoot + path.sep) ||
      !stat.isFile() ||
      stat.size > 10 * 1024 * 1024 ||
      !['application/pdf', 'image/jpeg', 'image/png'].includes(contentType)
    ) {
      throw new BadRequestException('Invalid attachment');
    }
    if (!fs.existsSync(localFilePath)) {
      this.logger.warn(`⚠️ المرفق غير موجود في المسار: ${localFilePath}`);
      return null;
    }

    try {
      const fileBuffer = fs.readFileSync(localFilePath);
      const base64Data = fileBuffer.toString('base64');

      return {
        contentType,
        data: base64Data,
        title,
        creation: new Date().toISOString(),
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`❌ فشل قراءة المرفق: ${message}`);
      return null;
    }
  }
}
