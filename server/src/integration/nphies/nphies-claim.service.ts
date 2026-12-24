import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { NphiesAuthService } from './nphies-auth.service';
import { NphiesService } from './nphies.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ClaimStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ConnectivityService } from '../../common/services/connectivity.service';
import { OutboundQueueService } from '../outbound-queue.service';
import { Money, type MoneyValue } from '../../common/utils/money.util';

function toFhirMoneyNumber(value: unknown): number {
  return Money.toNumber(Money.roundDecimal(value as MoneyValue, 3));
}

interface ClaimDiagnosisLike {
  type?: string | null;
  icdCode?: string | null;
  code?: string | null;
  name?: string | null;
  description?: string | null;
  diagnosisCode?: {
    code?: string | null;
    icd10Code?: string | null;
    nameEn?: string | null;
    nameAr?: string | null;
  } | null;
}

interface ClaimChargeLike {
  serviceItemId?: number | null;
  quantity?: unknown;
  unitPrice?: unknown;
  totalAmount?: unknown;
  serviceItem?: {
    code?: string | null;
    name?: string | null;
  } | null;
}

interface FhirAdjudicationItem {
  category?: { coding?: Array<{ code?: string }> };
  amount?: { value?: number; currency?: string };
  reason?: { coding?: Array<{ display?: string }> };
}

interface FhirClaimResponseResource {
  resourceType: 'ClaimResponse';
  id?: string;
  outcome?: string;
  disposition?: string;
  item?: Array<{ adjudication?: FhirAdjudicationItem[] }>;
}

interface FhirOperationOutcomeIssue {
  severity?: string;
  code?: string;
  diagnostics?: string;
  details?: { text?: string };
}

interface FhirOperationOutcomeResource {
  resourceType: 'OperationOutcome';
  issue?: FhirOperationOutcomeIssue[];
}

type FhirBundleResource =
  | FhirClaimResponseResource
  | FhirOperationOutcomeResource
  | { resourceType?: string; [key: string]: unknown };

interface FhirBundleResponse {
  entry?: Array<{ resource?: FhirBundleResource }>;
}

interface FhirClaimStatusResponse {
  status?: string;
  outcome?: string;
  disposition?: string;
  [key: string]: unknown;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * خدمة إرسال المطالبات الإلكترونية عبر NPHIES
 *
 * تدعم:
 * 1. إرسال مطالبة واحدة (Claim Submission)
 * 2. إرسال طلب موافقة مسبقة (Pre-Authorization)
 * 3. الاستعلام عن حالة مطالبة (Claim Status Inquiry)
 * 4. إلغاء مطالبة (Claim Cancellation)
 * 5. معالجة الردود (ERA - Remittance Advice)
 *
 * @see https://build.fhir.org/ig/nichetech/NPHIES-Implementation-Guide/
 */
@Injectable()
export class NphiesClaimService {
  private readonly logger = new Logger(NphiesClaimService.name);
  private activeSubmissions = new Set<number>();

  constructor(
    private authService: NphiesAuthService,
    private nphiesService: NphiesService,
    private prisma: PrismaService,
    private connectivityService: ConnectivityService,
    private outboundQueueService: OutboundQueueService,
  ) {}

  /**
   * إرسال مطالبة تأمينية إلى NPHIES
   *
   * @param claimId معرّف المطالبة في قاعدة بيانات السرايا
   * @returns نتيجة الإرسال مع رقم المطالبة في NPHIES
   */
  async submitClaim(
    hospitalId: number,
    claimId: number,
  ): Promise<NphiesClaimSubmissionResult> {
    if (this.activeSubmissions.has(claimId)) {
      throw new BadRequestException(
        'يتم إرسال هذه المطالبة حالياً، الرجاء الانتظار...',
      );
    }
    this.activeSubmissions.add(claimId);
    try {
      return await this._submitClaimInternal(hospitalId, claimId);
    } finally {
      this.activeSubmissions.delete(claimId);
    }
  }

  async processQueuedClaim(
    claimId: number,
  ): Promise<NphiesClaimSubmissionResult> {
    const claim = await this.prisma.claim.findUnique({
      where: { id: claimId },
    });
    if (!claim) throw new NotFoundException('المطالبة غير موجودة');
    return this._submitClaimInternal(claim.hospitalId, claimId, true);
  }

  private async _submitClaimInternal(
    hospitalId: number,
    claimId: number,
    fromQueue = false,
  ): Promise<NphiesClaimSubmissionResult> {
    // جلب بيانات المطالبة كاملة
    const claim = await this.prisma.claim.findFirst({
      where: { id: claimId, hospitalId },
      include: {
        invoice: {
          include: {
            patient: true,
            insuranceProvider: true,
            encounter: {
              include: {
                encounterDiagnoses: true,
                charges: {
                  include: { serviceItem: true },
                },
              },
            },
            charges: {
              include: { serviceItem: true },
            },
            prepaidPrescription: { select: { status: true } },
          },
        },
        hospital: true,
      },
    });

    if (!claim) throw new NotFoundException('المطالبة غير موجودة');
    if (claim.invoice.prepaidPrescription?.status === 'PARTIALLY_COMPLETED')
      throw new BadRequestException(
        'يتطلب إرسال الصرف الجزئي إلى نفيس مطابقة بنود الكميات والأسعار حسب عقد الجهة',
      );

    // Prevent double submissions via DB status check
    const completedStatuses: ClaimStatus[] = [
      ClaimStatus.SUBMITTED,
      ClaimStatus.ACCEPTED,
      ClaimStatus.PAID,
      ClaimStatus.PARTIALLY_PAID,
      ClaimStatus.REJECTED,
      ClaimStatus.APPEAL_ACCEPTED,
      ClaimStatus.VOID,
    ];
    if (
      claim.invoice.claimStatus === 'WITHDRAWN' ||
      completedStatuses.includes(claim.status)
    ) {
      throw new BadRequestException('لا يمكن إرسال مطالبة تمت معالجتها مسبقاً');
    }

    const invoice = claim.invoice;
    const patient = invoice.patient;
    const encounter = invoice.encounter;

    // بناء FHIR Resources
    const patientId = randomUUID();
    const coverageId = randomUUID();
    const fhirClaimId = randomUUID();
    const organizationId = randomUUID();

    // بناء Patient
    const patientResource = this.nphiesService.buildPatient({
      id: patientId,
      fullName: patient.fullName,
      nationalId: patient.nationalId || undefined,
      dateOfBirth: patient.dateOfBirth || undefined,
      gender: patient.gender || undefined,
      phone: patient.phone || undefined,
    });

    // بناء Coverage
    const coverageResource = this.nphiesService.buildCoverage({
      id: coverageId,
      memberId: patient.insuranceMemberId || `MEM-${patient.id}`,
      payerIdentifier:
        invoice.insuranceProvider?.code ||
        `PAYER-${invoice.insuranceProviderId}`,
      payerName: invoice.insuranceProvider?.name || 'Unknown Payer',
      patientRef: `Patient/${patientId}`,
    });

    // بناء Organization (مقدم الخدمة)
    const providerOrg = {
      resourceType: 'Organization',
      id: organizationId,
      identifier: [
        {
          system: 'http://nphies.sa/license/provider-license',
          value: claim.hospital?.code || 'SRY-001',
        },
      ],
      name: claim.hospital?.name || 'مستشفى السرايا',
    };

    // بناء FHIR Claim Resource
    const rawDiagnoses = (encounter?.encounterDiagnoses ||
      []) as ClaimDiagnosisLike[];
    const diagnosisEntries = rawDiagnoses.map((diag, idx) => ({
      sequence: idx + 1,
      diagnosisCodeableConcept: {
        coding: [
          {
            system: 'http://hl7.org/fhir/sid/icd-10',
            code:
              diag.icdCode ||
              diag.code ||
              diag.diagnosisCode?.icd10Code ||
              diag.diagnosisCode?.code ||
              'Z00.0',
            display:
              diag.name ||
              diag.description ||
              diag.diagnosisCode?.nameEn ||
              diag.diagnosisCode?.nameAr ||
              '',
          },
        ],
      },
      type: [
        {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/ex-diagnosistype',
              code: diag.type === 'PRIMARY' ? 'principal' : 'secondary',
            },
          ],
        },
      ],
    }));

    const rawCharges = (invoice.charges ||
      encounter?.charges ||
      []) as ClaimChargeLike[];
    const chargeItems = rawCharges.map((charge, idx) => ({
      sequence: idx + 1,
      productOrService: {
        coding: [
          {
            system: 'http://nphies.sa/terminology/CodeSystem/procedures',
            code:
              charge.serviceItem?.code ||
              `SVC-${String(charge.serviceItemId ?? idx + 1)}`,
            display: charge.serviceItem?.name || '',
          },
        ],
      },
      quantity: { value: Number(charge.quantity ?? 1) },
      unitPrice: {
        value: toFhirMoneyNumber(charge.unitPrice ?? charge.totalAmount ?? 0),
        currency: 'SAR',
      },
      net: {
        value: toFhirMoneyNumber(charge.totalAmount ?? 0),
        currency: 'SAR',
      },
    }));

    const fhirClaim = {
      resourceType: 'Claim',
      id: fhirClaimId,
      status: 'active',
      type: {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/claim-type',
            code: this.mapEncounterTypeToClaim(encounter?.type),
          },
        ],
      },
      use: 'claim',
      patient: { reference: `Patient/${patientId}` },
      created: new Date().toISOString().split('T')[0],
      insurer: {
        type: 'Organization',
        identifier: {
          system: 'http://nphies.sa/license/payer-license',
          value:
            invoice.insuranceProvider?.code ||
            `PAYER-${invoice.insuranceProviderId}`,
        },
      },
      provider: { reference: `Organization/${organizationId}` },
      priority: {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/processpriority',
            code: 'normal',
          },
        ],
      },
      insurance: [
        {
          sequence: 1,
          focal: true,
          coverage: { reference: `Coverage/${coverageId}` },
        },
      ],
      diagnosis:
        diagnosisEntries.length > 0
          ? diagnosisEntries
          : [
              {
                sequence: 1,
                diagnosisCodeableConcept: {
                  coding: [
                    {
                      system: 'http://hl7.org/fhir/sid/icd-10',
                      code: 'Z00.0',
                      display: 'General examination',
                    },
                  ],
                },
              },
            ],
      item:
        chargeItems.length > 0
          ? chargeItems
          : [
              {
                sequence: 1,
                productOrService: {
                  coding: [
                    {
                      system:
                        'http://nphies.sa/terminology/CodeSystem/procedures',
                      code: 'CONSULT',
                      display: 'Consultation',
                    },
                  ],
                },
                unitPrice: {
                  value: toFhirMoneyNumber(claim.claimedAmount),
                  currency: 'SAR',
                },
                net: {
                  value: toFhirMoneyNumber(claim.claimedAmount),
                  currency: 'SAR',
                },
              },
            ],
      total: {
        value: toFhirMoneyNumber(claim.claimedAmount),
        currency: 'SAR',
      },
    };

    // بناء MessageHeader
    const messageHeader = this.nphiesService.buildMessageHeader(
      'claim-request',
      `Claim/${fhirClaimId}`,
    );

    // بناء الـ Bundle النهائي
    const bundle = this.nphiesService.buildBundle('message', [
      messageHeader,
      fhirClaim,
      patientResource,
      coverageResource,
      providerOrg,
    ]);

    if (!this.connectivityService.isOnline()) {
      if (fromQueue) {
        throw new Error(
          'System is offline. Retrying queued NPHIES claim later.',
        );
      }
      // Offline mode: Queue for later
      await this.outboundQueueService.enqueue({
        type: 'nphies-claim',
        hospitalId: claim.hospitalId,
        payload: { claimId: claim.id },
        createdAt: new Date().toISOString(),
      });

      await this.prisma.claim.update({
        where: { id: claimId },
        data: { status: ClaimStatus.QUEUED },
      });

      await this.prisma.claimHistory.create({
        data: {
          claimId,
          fromStatus: claim.status,
          toStatus: ClaimStatus.QUEUED,
          notes: 'System offline. Claim queued for background sync.',
        },
      });

      this.logger.warn(
        `🔴 System offline. Claim ${claim.claimNumber} queued for NPHIES synchronization.`,
      );

      return {
        accepted: true,
        status: 'queued',
        nphiesClaimId: 'PENDING_SYNC',
        dispositionMessage: 'System offline. Claim queued for background sync.',
      };
    }

    try {
      // إرسال المطالبة
      const response =
        await this.authService.sendFhirRequest<FhirBundleResponse>(
          '/nphies-fs/Claim/$submit',
          bundle,
        );

      // تحديث المطالبة في قاعدة البيانات
      const result = this.parseClaimResponse(response);

      await this.prisma.claim.update({
        where: { id: claimId },
        data: {
          status: result.accepted
            ? ClaimStatus.SUBMITTED
            : ClaimStatus.SCRUB_FAILED,
          submittedAt: result.accepted ? new Date() : undefined,
          externalClaimId: result.nphiesClaimId || null,
        },
      });

      // تسجيل التاريخ
      await this.prisma.claimHistory.create({
        data: {
          claimId,
          fromStatus: claim.status,
          toStatus: result.accepted
            ? ClaimStatus.SUBMITTED
            : ClaimStatus.SCRUB_FAILED,
          notes: `NPHIES: ${result.dispositionMessage || result.status}`,
        },
      });

      this.logger.log(
        `📤 NPHIES مطالبة ${claim.claimNumber}: ${result.accepted ? '✅ مقبولة' : '❌ مرفوضة'} — ${result.dispositionMessage || ''}`,
      );

      return result;
    } catch (error: unknown) {
      const errorMessage = getErrorMessage(error);
      this.logger.error(
        `❌ فشل إرسال المطالبة ${claim.claimNumber} إلى NPHIES: ${errorMessage}`,
      );

      await this.prisma.claimHistory.create({
        data: {
          claimId,
          fromStatus: claim.status,
          toStatus: claim.status,
          notes: `NPHIES Error: ${errorMessage}`,
        },
      });

      return {
        accepted: false,
        status: 'error',
        errorMessage,
      };
    }
  }

  /**
   * إرسال طلب موافقة مسبقة (Pre-Authorization)
   */
  async submitPreAuthorization(
    hospitalId: number,
    patientData: {
      id: string;
      fullName: string;
      nationalId?: string;
      dateOfBirth?: Date;
      gender?: string;
    },
    insuranceData: {
      memberId: string;
      payerIdentifier: string;
      payerName: string;
    },
    serviceItems: Array<{
      code: string;
      name: string;
      quantity: number;
      unitPrice: number;
    }>,
    diagnosisCodes: Array<{
      code: string;
      display: string;
      isPrimary: boolean;
    }>,
    attachments?: Array<{
      localFilePath: string;
      title: string;
      contentType?: string;
    }>,
  ): Promise<NphiesClaimSubmissionResult> {
    if (patientData.id) {
      const patientIdInt = parseInt(patientData.id, 10);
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
    const claimId = randomUUID();

    const patientResource = this.nphiesService.buildPatient({
      ...patientData,
      id: patientId,
    });
    const coverageResource = this.nphiesService.buildCoverage({
      id: coverageId,
      ...insuranceData,
      patientRef: `Patient/${patientId}`,
    });

    const preAuthClaim = {
      resourceType: 'Claim',
      id: claimId,
      status: 'active',
      type: {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/claim-type',
            code: 'institutional',
          },
        ],
      },
      use: 'preauthorization',
      patient: { reference: `Patient/${patientId}` },
      created: new Date().toISOString().split('T')[0],
      insurer: {
        type: 'Organization',
        identifier: {
          system: 'http://nphies.sa/license/payer-license',
          value: insuranceData.payerIdentifier,
        },
      },
      priority: {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/processpriority',
            code: 'normal',
          },
        ],
      },
      insurance: [
        {
          sequence: 1,
          focal: true,
          coverage: { reference: `Coverage/${coverageId}` },
        },
      ],
      diagnosis: diagnosisCodes.map((d, idx) => ({
        sequence: idx + 1,
        diagnosisCodeableConcept: {
          coding: [
            {
              system: 'http://hl7.org/fhir/sid/icd-10',
              code: d.code,
              display: d.display,
            },
          ],
        },
        type: [
          {
            coding: [
              {
                system:
                  'http://terminology.hl7.org/CodeSystem/ex-diagnosistype',
                code: d.isPrimary ? 'principal' : 'secondary',
              },
            ],
          },
        ],
      })),
      item: serviceItems.map((svc, idx) => ({
        sequence: idx + 1,
        productOrService: {
          coding: [
            {
              system: 'http://nphies.sa/terminology/CodeSystem/procedures',
              code: svc.code,
              display: svc.name,
            },
          ],
        },
        quantity: { value: svc.quantity },
        unitPrice: { value: svc.unitPrice, currency: 'SAR' },
        net: { value: svc.unitPrice * svc.quantity, currency: 'SAR' },
      })),
      supportingInfo: attachments
        ? attachments
            .map((att, idx) => {
              const attachmentData = this.nphiesService.buildAttachment(
                att.localFilePath,
                att.title,
                att.contentType,
                hospitalId,
              );
              if (!attachmentData) return null;
              return {
                sequence: idx + 1,
                category: {
                  coding: [
                    {
                      system:
                        'http://terminology.hl7.org/CodeSystem/claiminformationcategory',
                      code: 'attachment',
                    },
                  ],
                },
                valueAttachment: attachmentData,
              };
            })
            .filter((info) => info !== null)
        : undefined,
    };

    const messageHeader = this.nphiesService.buildMessageHeader(
      'preauthorization-request',
      `Claim/${claimId}`,
    );
    const bundle = this.nphiesService.buildBundle('message', [
      messageHeader,
      preAuthClaim,
      patientResource,
      coverageResource,
    ]);

    try {
      const response =
        await this.authService.sendFhirRequest<FhirBundleResponse>(
          '/nphies-fs/Claim/$submit',
          bundle,
        );
      return this.parseClaimResponse(response);
    } catch (error: unknown) {
      const errorMessage = getErrorMessage(error);
      this.logger.error(`❌ فشل إرسال Pre-Auth: ${errorMessage}`);
      return { accepted: false, status: 'error', errorMessage };
    }
  }

  /**
   * الاستعلام عن حالة مطالبة في NPHIES
   */
  async checkClaimStatus(
    hospitalId: number,
    externalClaimId: string,
  ): Promise<NphiesClaimStatusResult> {
    const claim = await this.prisma.claim.findFirst({
      where: {
        externalClaimId,
        hospitalId,
      },
    });

    if (!claim) {
      throw new NotFoundException(
        'المطالبة غير موجودة أو لا تنتمي لهذه المنشأة',
      );
    }

    try {
      const response =
        await this.authService.sendFhirRequest<FhirClaimStatusResponse>(
          `/nphies-fs/Claim/${externalClaimId}`,
          null,
          'GET',
        );

      return {
        found: true,
        status: response.status || 'unknown',
        outcome: response.outcome,
        disposition: response.disposition,
        rawResponse: response,
      };
    } catch (error: unknown) {
      return {
        found: false,
        status: 'error',
        errorMessage: getErrorMessage(error),
      };
    }
  }

  /**
   * تحليل استجابة NPHIES للمطالبة
   */
  private parseClaimResponse(
    fhirResponse: FhirBundleResponse,
  ): NphiesClaimSubmissionResult {
    try {
      const entries = fhirResponse?.entry || [];

      // البحث عن ClaimResponse
      const claimResponseEntry = entries.find(
        (e): e is { resource: FhirClaimResponseResource } =>
          e.resource?.resourceType === 'ClaimResponse',
      );
      const claimResponse = claimResponseEntry?.resource;

      if (claimResponse) {
        return {
          accepted: claimResponse.outcome === 'complete',
          status: claimResponse.outcome || 'unknown',
          nphiesClaimId: claimResponse.id,
          dispositionMessage: claimResponse.disposition,
          adjudicationItems: this.extractAdjudication(claimResponse),
          rawResponse: claimResponse,
        };
      }

      // التحقق من OperationOutcome
      const outcomeEntry = entries.find(
        (e): e is { resource: FhirOperationOutcomeResource } =>
          e.resource?.resourceType === 'OperationOutcome',
      );
      const outcome = outcomeEntry?.resource;

      if (outcome) {
        const issues = outcome.issue || [];
        return {
          accepted: false,
          status: 'error',
          errorMessage: issues
            .map((i) =>
              this.translateNphiesError(
                i.code || 'unknown',
                i.diagnostics || i.details?.text || '',
              ),
            )
            .join(' | '),
          errors: issues.map((i) => ({
            severity: i.severity || 'error',
            code: i.code || 'unknown',
            message: this.translateNphiesError(
              i.code || 'unknown',
              i.diagnostics || i.details?.text || '',
            ),
          })),
        };
      }

      return {
        accepted: false,
        status: 'unknown',
        errorMessage: 'لم يتم العثور على ClaimResponse في رد NPHIES',
      };
    } catch (error: unknown) {
      return {
        accepted: false,
        status: 'parse-error',
        errorMessage: `فشل تحليل الاستجابة: ${getErrorMessage(error)}`,
      };
    }
  }

  /**
   * ترجمة رموز أخطاء NPHIES الشائعة لتجربة مستخدم أفضل
   */
  private translateNphiesError(code: string, originalMessage: string): string {
    const arabicMessages: Record<string, string> = {
      security: 'مشكلة أمنية أو عدم صلاحية الشهادات (mTLS/JWS).',
      invalid: 'البيانات المرسلة غير صحيحة أو غير مكتملة.',
      'not-found': 'لم يتم العثور على المريض أو البوليصة في سجلات التأمين.',
      expired: 'بوليصة التأمين منتهية الصلاحية.',
      'business-rule': 'تم رفض الطلب بناءً على قواعد التأمين (Business Rule).',
      timeout: 'انتهى وقت الاتصال بمنصة نفيس.',
    };

    const translated = arabicMessages[code];
    return translated
      ? `${translated} (${originalMessage || code})`
      : originalMessage || code;
  }

  /**
   * استخراج تفاصيل التسوية (Adjudication)
   */
  private extractAdjudication(
    claimResponse: FhirClaimResponseResource,
  ): AdjudicationItem[] {
    const items: AdjudicationItem[] = [];

    for (const item of claimResponse.item || []) {
      for (const adj of item.adjudication || []) {
        items.push({
          category: adj.category?.coding?.[0]?.code || 'unknown',
          amount: adj.amount?.value || 0,
          currency: adj.amount?.currency || 'SAR',
          reason: adj.reason?.coding?.[0]?.display || '',
        });
      }
    }

    return items;
  }

  /**
   * تحويل نوع الزيارة إلى نوع المطالبة في FHIR
   */
  private mapEncounterTypeToClaim(encounterType?: string): string {
    switch (encounterType) {
      case 'INPATIENT':
      case 'SURGERY':
      case 'DAY_CASE':
        return 'institutional';
      case 'OUTPATIENT':
      case 'FOLLOW_UP':
        return 'professional';
      case 'EMERGENCY':
        return 'professional';
      default:
        return 'professional';
    }
  }
}

// ============================================
// Interfaces
// ============================================
export interface NphiesClaimSubmissionResult {
  accepted: boolean;
  status: string;
  nphiesClaimId?: string;
  dispositionMessage?: string;
  errorMessage?: string;
  adjudicationItems?: AdjudicationItem[];
  errors?: Array<{ severity: string; code: string; message: string }>;
  rawResponse?: unknown;
}

export interface AdjudicationItem {
  category: string;
  amount: number;
  currency: string;
  reason: string;
}

export interface NphiesClaimStatusResult {
  found: boolean;
  status: string;
  outcome?: string;
  disposition?: string;
  errorMessage?: string;
  rawResponse?: unknown;
}
