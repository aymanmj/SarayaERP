import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { NphiesAuthService } from './nphies-auth.service';
import { NphiesService } from './nphies.service';
import { PrismaService } from '../../prisma/prisma.service';

interface FhirCoding {
  system?: string;
  code?: string;
  display?: string;
}

interface FhirOperationOutcomeIssue {
  diagnostics?: string;
  details?: { text?: string };
}

interface FhirEligibilityBenefitEntry {
  type?: { coding?: FhirCoding[] };
  allowedMoney?: { value?: number; currency?: string };
  allowedUnsignedInt?: number;
  usedMoney?: { value?: number; currency?: string };
  usedUnsignedInt?: number;
}

interface FhirEligibilityInsuranceItem {
  category?: { coding?: FhirCoding[] };
  benefit?: FhirEligibilityBenefitEntry[];
}

export interface FhirCoverageEligibilityResponse {
  resourceType: 'CoverageEligibilityResponse';
  outcome?: string;
  disposition?: string;
  insurance?: Array<{ item?: FhirEligibilityInsuranceItem[] }>;
  [key: string]: unknown;
}

interface FhirOperationOutcomeResource {
  resourceType: 'OperationOutcome';
  issue?: FhirOperationOutcomeIssue[];
}

type FhirEligibilityBundleEntryResource =
  | FhirCoverageEligibilityResponse
  | FhirOperationOutcomeResource
  | { resourceType?: string };

interface FhirEligibilityBundleResponse {
  resourceType?: string;
  entry?: Array<{ resource?: FhirEligibilityBundleEntryResource }>;
}

interface CoverageEligibilityRequestResource {
  resourceType: 'CoverageEligibilityRequest';
  id: string;
  status: 'active';
  purpose: string[];
  patient: { reference: string };
  created: string;
  insurer: {
    type: 'Organization';
    identifier: { system: string; value: string };
  };
  insurance: Array<{
    focal: boolean;
    coverage: { reference: string };
  }>;
}

/**
 * التحقق من أهلية المريض التأمينية عبر NPHIES
 *
 * يرسل CoverageEligibilityRequest ويستقبل CoverageEligibilityResponse
 *
 * الأهلية تشمل:
 * - هل البوليصة فعالة؟
 * - ما هي التغطيات المتاحة (استشارات، أدوية، عمليات)؟
 * - ما هي نسبة التحمل (deductible/copay)؟
 * - هل هناك حدود قصوى (benefit limits)؟
 */
@Injectable()
export class NphiesEligibilityService {
  private readonly logger = new Logger(NphiesEligibilityService.name);

  constructor(
    private authService: NphiesAuthService,
    private nphiesService: NphiesService,
    private prisma: PrismaService,
  ) {}

  /**
   * التحقق من أهلية التأمين لمريض
   *
   * @param patient بيانات المريض
   * @param insurance بيانات التأمين
   * @returns نتيجة التحقق مع التغطيات المتاحة
   */
  async checkEligibility(
    hospitalId: number,
    patient: {
      id: string;
      fullName: string;
      nationalId?: string;
      dateOfBirth?: Date;
      gender?: string;
      phone?: string;
    },
    insurance: {
      memberId: string;
      payerIdentifier: string;
      payerName: string;
    },
  ): Promise<NphiesEligibilityResponse> {
    if (patient.id) {
      const patientIdInt = parseInt(patient.id, 10);
      if (!isNaN(patientIdInt)) {
        const localPatient = await this.prisma.patient.findFirst({
          where: { id: patientIdInt, hospitalId },
        });
        if (!localPatient) {
          throw new NotFoundException('المريض غير موجود في هذه المنشأة');
        }
      }
    }

    const patientId = randomUUID();
    const coverageId = randomUUID();
    const requestId = randomUUID();

    // بناء الموارد
    const patientResource = this.nphiesService.buildPatient({
      ...patient,
      id: patientId,
    });

    const coverageResource = this.nphiesService.buildCoverage({
      id: coverageId,
      memberId: insurance.memberId,
      payerIdentifier: insurance.payerIdentifier,
      payerName: insurance.payerName,
      patientRef: `Patient/${patientId}`,
    });

    // بناء CoverageEligibilityRequest
    const eligibilityRequest: CoverageEligibilityRequestResource = {
      resourceType: 'CoverageEligibilityRequest',
      id: requestId,
      status: 'active',
      purpose: ['benefits', 'validation'],
      patient: { reference: `Patient/${patientId}` },
      created: new Date().toISOString().split('T')[0],
      insurer: {
        type: 'Organization',
        identifier: {
          system: 'http://nphies.sa/license/payer-license',
          value: insurance.payerIdentifier,
        },
      },
      insurance: [
        {
          focal: true,
          coverage: { reference: `Coverage/${coverageId}` },
        },
      ],
    };

    // بناء MessageHeader
    const messageHeader = this.nphiesService.buildMessageHeader(
      'eligibility-request',
      `CoverageEligibilityRequest/${requestId}`,
    );

    // بناء الـ Bundle
    const bundle = this.nphiesService.buildBundle('message', [
      messageHeader,
      eligibilityRequest,
      patientResource,
      coverageResource,
    ]);

    try {
      // إرسال الطلب
      const response =
        await this.authService.sendFhirRequest<FhirEligibilityBundleResponse>(
          '/nphies-fs/CoverageEligibility/$submit',
          bundle,
        );

      return this.parseEligibilityResponse(response);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`❌ فشل التحقق من الأهلية: ${message}`);
      return {
        eligible: false,
        status: 'error',
        errorMessage: message,
        benefits: [],
      };
    }
  }

  /**
   * تحليل استجابة NPHIES وتحويلها لصيغة مبسطة
   */
  private parseEligibilityResponse(
    fhirResponse: FhirEligibilityBundleResponse,
  ): NphiesEligibilityResponse {
    try {
      // البحث عن CoverageEligibilityResponse في الـ Bundle
      const entries = fhirResponse?.entry || [];
      const eligibilityResource = entries.find(
        (e): e is { resource: FhirCoverageEligibilityResponse } =>
          e.resource?.resourceType === 'CoverageEligibilityResponse',
      )?.resource;

      if (!eligibilityResource) {
        // التحقق من وجود OperationOutcome (أخطاء)
        const operationOutcome = entries.find(
          (e): e is { resource: FhirOperationOutcomeResource } =>
            e.resource?.resourceType === 'OperationOutcome',
        )?.resource;

        if (operationOutcome) {
          const issues = operationOutcome.issue || [];
          return {
            eligible: false,
            status: 'rejected',
            errorMessage: issues
              .map((i) => i.diagnostics || i.details?.text || '')
              .filter(Boolean)
              .join('; '),
            benefits: [],
          };
        }

        return {
          eligible: false,
          status: 'error',
          errorMessage: 'لم يتم العثور على استجابة أهلية في رد NPHIES',
          benefits: [],
        };
      }

      // تحليل التغطيات
      const insuranceItems = eligibilityResource.insurance || [];
      const benefits: EligibilityBenefit[] = [];

      for (const ins of insuranceItems) {
        const items = ins.item || [];
        for (const item of items) {
          const category = item.category?.coding?.[0];
          const benefitEntries = item.benefit || [];

          for (const ben of benefitEntries) {
            benefits.push({
              category: category?.code || 'unknown',
              categoryDisplay: category?.display || '',
              type: ben.type?.coding?.[0]?.code || '',
              allowedValue:
                ben.allowedMoney?.value || ben.allowedUnsignedInt || 0,
              usedValue: ben.usedMoney?.value || ben.usedUnsignedInt || 0,
              currency: ben.allowedMoney?.currency || 'SAR',
            });
          }
        }
      }

      return {
        eligible: eligibilityResource.outcome === 'complete',
        status: eligibilityResource.outcome || 'unknown',
        dispositionMessage: eligibilityResource.disposition,
        benefits,
        rawResponse: eligibilityResource,
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`❌ خطأ في تحليل استجابة الأهلية: ${message}`);
      return {
        eligible: false,
        status: 'parse-error',
        errorMessage: `فشل تحليل الاستجابة: ${message}`,
        benefits: [],
      };
    }
  }
}

// ============================================
// Interfaces
// ============================================
export interface NphiesEligibilityResponse {
  eligible: boolean;
  status: string;
  dispositionMessage?: string;
  errorMessage?: string;
  benefits: EligibilityBenefit[];
  rawResponse?: FhirCoverageEligibilityResponse;
}

export interface EligibilityBenefit {
  category: string;
  categoryDisplay: string;
  type: string;
  allowedValue: number;
  usedValue: number;
  currency: string;
}
