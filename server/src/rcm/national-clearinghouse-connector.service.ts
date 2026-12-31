import {
  BadRequestException,
  ConflictException,
  Injectable,
  OnModuleDestroy,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { NATIONAL_LEASE_MS, NATIONAL_MAX_ATTEMPTS } from './national-delivery';
import { ClaimStatus, Prisma, NationalClaimAppeal } from '@prisma/client';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { validateNationalDecision } from './national-preauth-lines';
import { Money } from '../common/utils/money.util';
import { PrismaService } from '../prisma/prisma.service';
import { BatchSubmissionService } from './batch-submission.service';
import {
  computePayerWebhookHmac,
  sha256Hex,
} from './payer-fhir-gateway.service';
import {
  receiveNationalSettlement,
  receiveSettlementCorrection,
} from './national-settlement';
import {
  appealExternalId,
  confirmAppeal,
  receiveAppealDecision,
  receiveAppealSupplement,
  reserveAppeal,
  RemoteAppeal,
} from './national-appeal';
import { Interval } from '@nestjs/schedule';
import { Agent } from 'undici';
import { existsSync, readFileSync } from 'node:fs';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

class AppealRegistrationRejected extends BadRequestException {}

const MAX_CALLBACK_SKEW_MS = 5 * 60 * 1000;
const HMAC_SIG_PATTERN = /^sha256=[\da-f]{64}$/i;

export type ClearinghouseDispatchInput = {
  payerCode: string;
  requestId: string;
  approvals?: { claimId: number; caseNumber: string }[];
};

export type NationalEligibilityInput = {
  payerCode: string;
  policyNumber: string;
  memberNumber: string;
  nationalId?: string;
};

export type ClearinghousePreAuthServiceInput = {
  code: string;
  name: string;
  quantity: number;
  unitPrice: string;
};

export type ClearinghousePreAuthDiagnosisInput = {
  code: string;
  display?: string;
  isPrimary?: boolean;
};

export type ClearinghousePreAuthDispatchInput = {
  payerCode: string;
  requestId: string;
  icd10Code?: string;
  serviceCode?: string;
  priority?: 'stat' | 'normal' | 'deferred';
  clinicalJustification?: string;
  services?: ClearinghousePreAuthServiceInput[];
  diagnoses?: ClearinghousePreAuthDiagnosisInput[];
  attachmentIds?: number[];
};

export type ClearinghouseAppealDispatchInput = {
  originalDisbursementNumber?: string;
  requestId: string;
  disputedAmount?: string;
  justification: string;
  supportingDocRefs?: string[];
};

export type ClearinghouseCommunicationStatus = 'OPEN' | 'RESPONDED' | 'CLOSED';

export type ClearinghouseCommunicationAttachmentInput = {
  filename: string;
  contentType: 'application/pdf' | 'image/png' | 'image/jpeg';
  contentBase64: string;
};

export type ClearinghouseCommunicationItem = {
  id: number;
  communicationNumber: string;
  status: ClearinghouseCommunicationStatus;
  targetType: string;
  category: string;
  questionText: string;
  responseText?: string | null;
  dueAt?: string | null;
  respondedAt?: string | null;
  createdAt: string;
  payer?: { id: number; code: string; nameAr: string } | null;
  preAuthCase?: { id: number; caseNumber: string } | null;
  claimEnvelope?: {
    id: number;
    claimNumber: string;
    externalClaimId?: string | null;
  } | null;
  appeal?: { id: number; appealNumber: string } | null;
  attachmentsJson?: unknown;
  localMatch?: {
    entity: 'PreAuthorization' | 'Claim';
    entityId: number;
    reference: string;
  } | null;
};

const ALLOWED_COMM_ATTACHMENT_MIME = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
]);
const MAX_COMM_ATTACHMENT_BYTES = 2_097_152;
const MAX_COMM_ATTACHMENTS = 5;

export type ClearinghouseCallbackHeaders = {
  deliveryId: string;
  timestamp: string;
  signature: string;
  payloadSha256?: string;
};

export type ClearinghouseAdjudicationCallbackPayload = {
  resourceType: 'ClaimResponse';
  batchNumber?: string;
  externalBatchId: string;
  payerCode?: string;
  paymentDate?: string;
  decisions: Array<{
    externalClaimId: string;
    status: 'APPROVED' | 'PARTIALLY_APPROVED' | 'REJECTED';
    approvedAmount: string;
    reason?: string;
    denialCode?: string;
  }>;
};

function safeEqualAscii(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

@Injectable()
export class NationalClearinghouseConnectorService implements OnModuleDestroy {
  private tlsAgent?: Agent;

  async onModuleDestroy() {
    await this.tlsAgent?.close();
  }

  private request(url: string, init: RequestInit) {
    const cert = process.env.CLEARINGHOUSE_MTLS_CERT_FILE?.trim();
    const key = process.env.CLEARINGHOUSE_MTLS_KEY_FILE?.trim();
    const ca = process.env.CLEARINGHOUSE_MTLS_CA_FILE?.trim();
    const options: RequestInit & { dispatcher?: Agent } = {
      ...init,
      redirect: 'error',
    };
    if (
      cert ||
      key ||
      ca ||
      process.env.CLEARINGHOUSE_MTLS_SUBJECT_DN?.trim()
    ) {
      if (!cert || !key || new URL(url).protocol !== 'https:') {
        throw new BadRequestException(
          'ربط mTLS يتطلب عنوان HTTPS وشهادة عميل ومفتاحًا',
        );
      }
      const missingPaths = [cert, key, ...(ca ? [ca] : [])].filter(
        (filePath) => !existsSync(filePath),
      );
      if (missingPaths.length > 0) {
        throw new BadRequestException(
          `ملف شهادة الربط المشفّر (mTLS) مع المنصة الوطنية غير موجود داخل حاوية الخادم (${missingPaths[0]}). تحقّق من ربط مجلد الشهادات (site-mtls) والشبكة المشتركة في ملف Docker Compose الإضافي عند تشغيل أو ترقية الخادم.`,
        );
      }
      this.tlsAgent ??= new Agent({
        connect: {
          cert: readFileSync(cert),
          key: readFileSync(key),
          ...(ca ? { ca: readFileSync(ca) } : {}),
          rejectUnauthorized: true,
        },
      });
      options.dispatcher = this.tlsAgent;
    }
    return fetch(url, options);
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly batchSubmissionService: BatchSubmissionService,
  ) {}

  private getConfig() {
    return {
      baseUrl: (process.env.CLEARINGHOUSE_BASE_URL || '')
        .trim()
        .replace(/\/+$/, ''),
      clientId: (process.env.CLEARINGHOUSE_CLIENT_ID || '').trim(),
      clientSecret: (process.env.CLEARINGHOUSE_CLIENT_SECRET || '').trim(),
      hmacSecret: (process.env.CLEARINGHOUSE_HMAC_SECRET || '').trim(),
      mtlsSubjectDn: (process.env.CLEARINGHOUSE_MTLS_SUBJECT_DN || '').trim(),
    };
  }

  private sendingResults = false;
  private recoveringAppeals = false;

  @Interval('national-appeal-recovery', 5000)
  async recoverPendingAppeals() {
    const cfg = this.getConfig();
    if (
      this.recoveringAppeals ||
      !cfg.baseUrl ||
      !cfg.clientId ||
      !cfg.clientSecret ||
      !cfg.hmacSecret
    )
      return;
    this.recoveringAppeals = true;
    try {
      const now = new Date();
      const pending = await this.prisma.nationalClaimAppeal.findMany({
        where: {
          status: 'SENDING',
          attempts: { lt: NATIONAL_MAX_ATTEMPTS },
          nextAttemptAt: { lte: now },
          OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
        },
        orderBy: [{ nextAttemptAt: 'asc' }, { requestId: 'asc' }],
        take: 20,
        include: { claim: { select: { hospitalId: true } } },
      });
      for (const row of pending) {
        const hospitalId = row.claim.hospitalId;
        try {
          const { appeal, claimNumber } = await reserveAppeal(
            this.prisma,
            hospitalId,
            row.requestedById,
            row.claimId,
            {
              requestId: row.requestId,
              originalDisbursementNumber:
                row.originalDisbursementNumber ?? undefined,
              disputedAmount: Money.toDbString(row.disputedAmount),
              justification: row.justification,
              supportingDocRefs: row.supportingDocRefs,
            },
            true,
          );
          if (appeal.status === 'SENDING')
            await this.sendReservedAppeal(hospitalId, appeal, claimNumber);
        } catch (error) {
          // A concurrent reservation or an unavailable partner must not discard a pending appeal.
          if (error instanceof UnauthorizedException) break;
          if (
            !(
              error instanceof BadRequestException ||
              error instanceof ConflictException
            )
          )
            throw error;
        }
      }
    } finally {
      this.recoveringAppeals = false;
    }
  }

  @Interval('national-supplement-results', 60000)
  async deliverSupplementResults() {
    const cfg = this.getConfig();
    if (!cfg.hmacSecret || !cfg.clientSecret || !cfg.clientId || !cfg.baseUrl)
      return;
    // One head per supplement. A failed delivery must never let a later result overtake it.
    const heads = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT d.id FROM "SupplementResultDelivery" d
      WHERE d."deliveredAt" IS NULL AND d.attempts < ${NATIONAL_MAX_ATTEMPTS}
        AND d."nextAttemptAt" <= ${new Date()}
        AND NOT EXISTS (SELECT 1 FROM "SupplementResultDelivery" older
          WHERE older."supplementId"=d."supplementId" AND older.sequence<d.sequence AND older."deliveredAt" IS NULL)
      ORDER BY d."nextAttemptAt",d.id LIMIT 20`;
    const queue = this.prisma.supplementResultDelivery;
    const pending = await queue.findMany({
      where: {
        id: { in: heads.map((row) => row.id) },
        deliveredAt: null,
        attempts: { lt: NATIONAL_MAX_ATTEMPTS },
        nextAttemptAt: { lte: new Date() },
      },
      include: { supplement: true },
    });
    for (const row of pending) {
      const nextAttemptAt = new Date(
        Date.now() + Math.max(NATIONAL_LEASE_MS, 60000 * 2 ** row.attempts),
      );
      const lease = await queue.updateMany({
        where: {
          id: row.id,
          deliveredAt: null,
          attempts: row.attempts,
          nextAttemptAt: { lte: new Date() },
        },
        data: { attempts: { increment: 1 }, nextAttemptAt },
      });
      if (!lease.count) continue;
      try {
        const token = await this.acquireOAuthToken(cfg);
        const payload = {
          disbursementNumber: row.supplement.disbursementNumber,
          noticeDeliveryId: row.supplement.deliveryId,
          sequence: row.sequence,
          action: row.action,
          amount: Money.toDbString(row.amount),
          requestId: row.id,
        };
        const { data } = await this.postSignedProviderJson<{
          acknowledged: boolean;
          requestId: string;
        }>(cfg, token, '/provider/supplement-results', row.id, payload);
        if (data.acknowledged === true && data.requestId === row.id)
          await queue.updateMany({
            where: {
              id: row.id,
              deliveredAt: null,
              attempts: row.attempts + 1,
              nextAttemptAt,
            },
            data: { deliveredAt: new Date() },
          });
      } catch (error) {
        if (error instanceof UnauthorizedException) break;
        if (!(error instanceof BadRequestException)) throw error;
      }
    }
  }

  @Interval('national-settlement-results', 60000)
  async deliverSettlementResults() {
    const cfg = this.getConfig();
    if (
      this.sendingResults ||
      !cfg.hmacSecret ||
      !cfg.clientSecret ||
      !cfg.clientId ||
      !cfg.baseUrl
    )
      return;
    this.sendingResults = true;
    try {
      const pending = await this.prisma.settlementResultDelivery.findMany({
        where: {
          deliveredAt: null,
          attempts: { lt: NATIONAL_MAX_ATTEMPTS },
          nextAttemptAt: { lte: new Date() },
        },
        orderBy: [{ nextAttemptAt: 'asc' }, { reviewId: 'asc' }],
        take: 20,
        include: { review: { include: { correction: true } } },
      });
      for (const row of pending) {
        const { review } = row;
        if (!review.correction) continue;
        const nextAttemptAt = new Date(
          Date.now() +
            (row.attempts + 1 >= NATIONAL_MAX_ATTEMPTS
              ? NATIONAL_LEASE_MS
              : Math.max(NATIONAL_LEASE_MS, 60000 * 2 ** row.attempts)),
        );
        const lease = await this.prisma.settlementResultDelivery.updateMany({
          where: {
            reviewId: review.id,
            deliveredAt: null,
            attempts: row.attempts,
            nextAttemptAt: { lte: new Date() },
          },
          data: {
            attempts: { increment: 1 },
            nextAttemptAt,
          },
        });
        if (!lease.count) continue;
        try {
          const token = await this.acquireOAuthToken(cfg);
          const payload = {
            correctionNumber: review.correction.correctionNumber,
            noticeDeliveryId: review.correction.deliveryId,
            reviewId: review.id,
            decision: review.action,
            requestId: review.requestId,
          };
          const { data } = await this.postSignedProviderJson<{
            requestId: string;
            acknowledged: boolean;
          }>(
            cfg,
            token,
            '/provider/settlement-results',
            review.requestId,
            payload,
          );
          if (
            data.acknowledged === true &&
            data.requestId === review.requestId
          ) {
            await this.prisma.settlementResultDelivery.updateMany({
              where: {
                reviewId: review.id,
                deliveredAt: null,
                attempts: row.attempts + 1,
                nextAttemptAt,
              },
              data: { deliveredAt: new Date() },
            });
          }
        } catch (error) {
          if (error instanceof UnauthorizedException) break;
          if (!(error instanceof BadRequestException)) throw error;
        }
      }
    } finally {
      this.sendingResults = false;
    }
  }

  getConnectorStatus() {
    const cfg = this.getConfig();
    const cert = process.env.CLEARINGHOUSE_MTLS_CERT_FILE?.trim();
    const key = process.env.CLEARINGHOUSE_MTLS_KEY_FILE?.trim();
    const ca = process.env.CLEARINGHOUSE_MTLS_CA_FILE?.trim();
    const mtlsConfigured = Boolean(cert || key || ca || cfg.mtlsSubjectDn);
    const mtlsFilesPresent =
      mtlsConfigured &&
      Boolean(cert && key) &&
      existsSync(cert!) &&
      existsSync(key!) &&
      (!ca || existsSync(ca));
    return {
      configured: Boolean(cfg.baseUrl && cfg.clientId && cfg.clientSecret),
      baseUrl: cfg.baseUrl || null,
      clientId: cfg.clientId || null,
      hasClientSecret: Boolean(cfg.clientSecret),
      hasHmacSecret: Boolean(cfg.hmacSecret),
      mtlsSubjectDn: cfg.mtlsSubjectDn || null,
      mtlsConfigured,
      mtlsFilesPresent,
      webhookPath: '/api/webhooks/clearinghouse/inbound',
    };
  }

  async buildCompliantFhirBatchBundle(
    hospitalId: number,
    batchId: number,
    approvals: ClearinghouseDispatchInput['approvals'] = [],
  ) {
    const batch = await this.prisma.claimBatch.findFirst({
      where: { id: batchId, hospitalId },
      include: {
        hospital: { select: { id: true, name: true, code: true } },
        provider: { select: { id: true, name: true, code: true } },
        claims: {
          orderBy: { id: 'asc' },
          include: {
            invoice: {
              include: {
                patient: {
                  select: {
                    id: true,
                    mrn: true,
                    fullName: true,
                    globalPatientId: true,
                    insuranceMemberId: true,
                    insurancePolicy: {
                      select: { id: true, policyNumber: true, name: true },
                    },
                  },
                },
                coveragePolicy: {
                  select: { id: true, policyNumber: true, name: true },
                },
                charges: {
                  include: {
                    serviceItem: {
                      select: {
                        id: true,
                        code: true,
                        cptCode: true,
                        name: true,
                      },
                    },
                  },
                },
                encounter: {
                  select: {
                    id: true,
                    encounterDiagnoses: {
                      include: {
                        diagnosisCode: {
                          select: { code: true, icd10Code: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!batch) {
      throw new NotFoundException('دفعة المطالبات غير موجودة ضمن المنشأة');
    }

    const hospitalCode = batch.hospital.code || `HOSP-${batch.hospital.id}`;
    const references = new Map<number, string>();
    if (approvals.length) {
      const codes = approvals.map((entry) => entry.caseNumber.trim());
      if (codes.includes(''))
        throw new BadRequestException('مرجع الموافقة فارغ');
      const proposed = new Map<string, string>();
      const records = await this.prisma.preAuthorization.findMany({
        where: { hospitalId, authCode: { in: codes }, status: 'APPROVED' },
        select: {
          authCode: true,
          nationalLines: true,
          patientId: true,
          policyId: true,
          serviceItemId: true,
          expiresAt: true,
          approvedAmount: true,
        },
      });
      for (const { claimId, caseNumber } of approvals) {
        const claim = batch.claims.find((row) => row.id === claimId);
        const code = caseNumber.trim();
        const matches = records.filter((row) => row.authCode === code);
        const approval = matches[0];
        if (
          !claim ||
          references.has(claimId) ||
          matches.length !== 1 ||
          approval.patientId !== claim.invoice.patient.id ||
          approval.policyId !==
            (claim.invoice.coveragePolicy?.id ??
              claim.invoice.patient.insurancePolicy?.id) ||
          !claim.invoice.charges.length ||
          !approval.approvedAmount ||
          approval.approvedAmount.lt(claim.claimedAmount) ||
          (approval.expiresAt && approval.expiresAt <= new Date())
        )
          throw new BadRequestException(
            'الموافقة الوطنية لا تطابق المطالبة أو تجاوزت صلاحيتها أو مبلغها',
          );
        if (approval.nationalLines?.length) {
          const services = new Set(
            claim.invoice.charges.map(
              ({ serviceItem }) =>
                serviceItem.cptCode ||
                serviceItem.code ||
                `SRV-${serviceItem.id}`,
            ),
          );
          const line = approval.nationalLines.find((l) =>
            services.has(l.serviceCode),
          );
          if (services.size !== 1 || !line?.approvedAmount)
            throw new BadRequestException(
              'يلزم ربط كل مطالبة بخدمة واحدة معتمدة',
            );
          const key = JSON.stringify([code, line.sequence]);
          const total = Money.addDecimal(
            proposed.get(key) ?? '0',
            claim.claimedAmount,
          );
          if (total.gt(line.approvedAmount))
            throw new BadRequestException(
              'تجاوز مجموع المطالبات مبلغ الخدمة المعتمد',
            );
          proposed.set(key, Money.toDbString(total));
        } else if (
          !approval.serviceItemId ||
          [...references.values()].includes(code) ||
          claim.invoice.charges.some(
            (line) => line.serviceItem.id !== approval.serviceItemId,
          )
        ) {
          throw new BadRequestException(
            'موافقة أحادية الخدمة مكررة أو غير مطابقة',
          );
        }
        references.set(claimId, code);
      }
    }
    const payerCode = batch.provider.code || `PAYER-${batch.provider.id}`;
    const timestampIso = new Date().toISOString();

    const coverages: Array<Record<string, unknown>> = [];
    const fhirClaims: Array<Record<string, unknown>> = [];

    for (const claim of batch.claims) {
      const patient = claim.invoice.patient;
      const memberNumber =
        patient.insuranceMemberId || patient.mrn || `MEM-${patient.id}`;
      const policyNumber =
        claim.invoice.coveragePolicy?.policyNumber ||
        patient.insurancePolicy?.policyNumber ||
        `POL-${batch.provider.id}`;
      const globalPatientId = String(patient.globalPatientId ?? patient.mrn);
      const coverageRef = `Coverage/${policyNumber}`;

      coverages.push({
        resourceType: 'Coverage',
        id: policyNumber,
        status: 'active',
        subscriberId: memberNumber,
        beneficiary: {
          reference: `Patient/${globalPatientId}`,
          display: patient.fullName,
        },
        payor: [
          {
            reference: `Organization/${payerCode}`,
            display: batch.provider.name,
          },
        ],
      });

      const primaryDiag =
        claim.invoice.encounter?.encounterDiagnoses?.[0]?.diagnosisCode;
      const icd10 = primaryDiag?.icd10Code || primaryDiag?.code || 'R69';

      const lineItems = claim.invoice.charges?.length
        ? claim.invoice.charges.map((ch, idx) => ({
            sequence: idx + 1,
            productOrService: {
              coding: [
                {
                  system: 'https://nchic.gov.ly/fhir/service-code',
                  code:
                    ch.serviceItem.cptCode ||
                    ch.serviceItem.code ||
                    `SRV-${ch.serviceItem.id}`,
                  display: ch.serviceItem.name,
                },
              ],
            },
            quantity: { value: ch.quantity },
            unitPrice: {
              value: Money.toNumber(Money.toUnitDb(ch.unitPrice)),
              currency: claim.invoice.currency || 'LYD',
            },
            net: {
              value: Money.toNumber(Money.roundDecimal(ch.totalAmount)),
              currency: claim.invoice.currency || 'LYD',
            },
          }))
        : [
            {
              sequence: 1,
              productOrService: {
                coding: [
                  {
                    system: 'https://nchic.gov.ly/fhir/service-code',
                    code: claim.claimNumber,
                    display: 'Consolidated Clinical Claim',
                  },
                ],
              },
              quantity: { value: 1 },
              unitPrice: {
                value: Money.toNumber(Money.roundDecimal(claim.claimedAmount)),
                currency: claim.invoice.currency || 'LYD',
              },
              net: {
                value: Money.toNumber(Money.roundDecimal(claim.claimedAmount)),
                currency: claim.invoice.currency || 'LYD',
              },
            },
          ];

      fhirClaims.push({
        resourceType: 'Claim',
        id: claim.claimNumber,
        identifier: [
          {
            system: 'https://nchic.gov.ly/fhir/claim-number',
            value: claim.claimNumber,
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
        use: 'claim',
        priority: {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/processpriority',
              code: 'normal',
            },
          ],
        },
        patient: {
          reference: `Patient/${globalPatientId}`,
          display: patient.fullName,
          identifier: {
            system: 'https://nchic.gov.ly/fhir/member-number',
            value: memberNumber,
          },
        },
        created: claim.createdAt.toISOString(),
        insurer: {
          reference: `Organization/${payerCode}`,
          display: batch.provider.name,
        },
        provider: {
          reference: `Organization/${hospitalCode}`,
          display: batch.hospital.name,
        },
        insurance: [
          {
            sequence: 1,
            focal: true,
            ...(references.has(claim.id)
              ? { preAuthRef: [references.get(claim.id)] }
              : {}),
            coverage: {
              reference: coverageRef,
            },
          },
        ],
        diagnosis: [
          {
            sequence: 1,
            diagnosisCodeableConcept: {
              coding: [
                {
                  system: 'http://hl7.org/fhir/sid/icd-10',
                  code: icd10,
                },
              ],
            },
          },
        ],
        item: lineItems,
        total: {
          value: Money.toNumber(Money.roundDecimal(claim.claimedAmount)),
          currency: claim.invoice.currency || 'LYD',
        },
      });
    }

    const bundle = {
      resourceType: 'Bundle',
      id: batch.batchNumber,
      type: 'collection',
      timestamp: timestampIso,
      meta: {
        profile: [
          'https://nchic.gov.ly/fhir/StructureDefinition/LibyaNationalClearingBatch',
        ],
      },
      entry: [
        {
          fullUrl: `urn:uuid:org-hospital-${batch.hospital.id}`,
          resource: {
            resourceType: 'Organization',
            id: hospitalCode,
            name: batch.hospital.name,
          },
        },
        {
          fullUrl: `urn:uuid:org-payer-${batch.provider.id}`,
          resource: {
            resourceType: 'Organization',
            id: payerCode,
            name: batch.provider.name,
          },
        },
        ...coverages.map((cov, idx) => ({
          fullUrl: `urn:uuid:coverage-${idx + 1}`,
          resource: cov,
        })),
        ...fhirClaims.map((clm, idx) => ({
          fullUrl: `urn:uuid:claim-${idx + 1}`,
          resource: clm,
        })),
      ],
    };

    return { batch, bundle, fhirClaims };
  }

  private async extractRemoteErrorMessage(res: Response): Promise<string> {
    const raw = await res.text().catch(() => '');
    if (!raw.trim()) return `HTTP ${res.status} ${res.statusText}`;
    try {
      const parsed = JSON.parse(raw) as { message?: unknown; error?: unknown };
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return parsed.message.trim().slice(0, 220);
      }
      if (Array.isArray(parsed.message) && parsed.message.length > 0) {
        return parsed.message
          .map((item) => String(item))
          .join('، ')
          .slice(0, 220);
      }
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim().slice(0, 220);
      }
    } catch {
      // Fallback to bounded raw body below
    }
    return raw.trim().slice(0, 220);
  }

  private oauth?: { key: string; token: string; validUntil: number };
  private granting?: { key: string; result: Promise<string> };

  private async acquireOAuthToken(
    cfg: ReturnType<NationalClearinghouseConnectorService['getConfig']>,
  ): Promise<string> {
    const key = sha256Hex(JSON.stringify(cfg));
    if (this.oauth?.key === key && this.oauth.validUntil > Date.now())
      return this.oauth.token;
    if (this.granting?.key === key) return this.granting.result;
    const result = this.requestOAuthToken(cfg, key);
    this.granting = { key, result };
    try {
      return await result;
    } finally {
      if (this.granting?.result === result) this.granting = undefined;
    }
  }

  private async requestOAuthToken(
    cfg: ReturnType<NationalClearinghouseConnectorService['getConfig']>,
    key: string,
  ): Promise<string> {
    if (!cfg.baseUrl || !cfg.clientId || !cfg.clientSecret) {
      throw new BadRequestException(
        'إعدادات ربط المنصة الوطنية (CLEARINGHOUSE_BASE_URL وCLEARINGHOUSE_CLIENT_ID وCLEARINGHOUSE_CLIENT_SECRET) غير مكتملة',
      );
    }

    let tokenRes: Response;
    try {
      tokenRes = await this.request(`${cfg.baseUrl}/oauth/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          grant_type: 'client_credentials',
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
        }),
        signal: AbortSignal.timeout(10000),
      });
    } catch (err) {
      if (err instanceof BadRequestException) {
        throw err;
      }
      throw new BadRequestException(
        `تعذر الوصول إلى خادم المنصة الوطنية (${cfg.baseUrl}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!tokenRes.ok) {
      const detail = await this.extractRemoteErrorMessage(tokenRes);
      throw new UnauthorizedException(
        `فشل الحصول على رمز OAuth2 من غرفة المقاصة (HTTP ${tokenRes.status}): ${detail}`,
      );
    }

    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!tokenData.access_token) {
      throw new UnauthorizedException('استجابة OAuth2 لم تتضمن access_token');
    }
    if (typeof tokenData.expires_in === 'number' && tokenData.expires_in > 30) {
      this.oauth = {
        key,
        token: tokenData.access_token,
        validUntil:
          Date.now() + Math.min(300, tokenData.expires_in - 30) * 1000,
      };
    }
    return tokenData.access_token;
  }

  private async postSignedProviderJson<T>(
    cfg: ReturnType<NationalClearinghouseConnectorService['getConfig']>,
    accessToken: string,
    path: string,
    requestId: string,
    payload: Record<string, unknown>,
    allowRefresh = true,
  ): Promise<{
    data: T;
    payloadSha: string;
    signature: string;
    timestampIso: string;
  }> {
    const rawBody = JSON.stringify(payload);
    const payloadSha = sha256Hex(rawBody);
    const timestampIso = new Date().toISOString();
    const signature = cfg.hmacSecret
      ? computePayerWebhookHmac(
          cfg.hmacSecret,
          timestampIso,
          requestId,
          payloadSha,
        )
      : '';

    let res: Response;
    try {
      res = await this.request(`${cfg.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
          'X-Saraya-Delivery-Id': requestId,
          'X-Saraya-Timestamp': timestampIso,
          ...(signature ? { 'X-Saraya-Signature': signature } : {}),
        },
        body: rawBody,
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      if (err instanceof BadRequestException) {
        throw err;
      }
      throw new BadRequestException(
        `تعذر التواصل مع المنصة الوطنية (${cfg.baseUrl}${path}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!res.ok) {
      if (res.status === 401) {
        if (this.oauth?.token === accessToken) this.oauth = undefined;
        if (allowRefresh) {
          await res.body?.cancel();
          const freshToken = await this.acquireOAuthToken(cfg);
          return this.postSignedProviderJson<T>(
            cfg,
            freshToken,
            path,
            requestId,
            payload,
            false,
          );
        }
        throw new UnauthorizedException('رفضت المنصة الهوية بعد تجديد الرمز');
      }
      const detail = await this.extractRemoteErrorMessage(res);
      if (
        path === '/provider/appeals' &&
        [400, 403, 404, 409, 422].includes(res.status)
      )
        throw new AppealRegistrationRejected(detail);
      throw new BadRequestException(
        `رفضت غرفة المقاصة الطلب (HTTP ${res.status}): ${detail}`,
      );
    }

    const data = (await res.json()) as T;
    return { data, payloadSha, signature, timestampIso };
  }

  private async getSignedProviderJson<T>(
    cfg: ReturnType<NationalClearinghouseConnectorService['getConfig']>,
    accessToken: string,
    path: string,
    allowRefresh = true,
  ): Promise<T> {
    let res: Response;
    try {
      res = await this.request(`${cfg.baseUrl}${path}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      if (err instanceof BadRequestException) {
        throw err;
      }
      throw new BadRequestException(
        `تعذر التواصل مع المنصة الوطنية (${cfg.baseUrl}${path}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!res.ok) {
      if (res.status === 401) {
        if (this.oauth?.token === accessToken) this.oauth = undefined;
        if (allowRefresh) {
          await res.body?.cancel();
          const freshToken = await this.acquireOAuthToken(cfg);
          return this.getSignedProviderJson<T>(cfg, freshToken, path, false);
        }
        throw new UnauthorizedException('رفضت المنصة الهوية بعد تجديد الرمز');
      }
      const detail = await this.extractRemoteErrorMessage(res);
      throw new BadRequestException(
        `رفضت غرفة المقاصة الطلب (HTTP ${res.status}): ${detail}`,
      );
    }

    return (await res.json()) as T;
  }

  async listClearinghouseCommunications(
    hospitalId: number,
    status?: ClearinghouseCommunicationStatus,
  ): Promise<{ configured: boolean; items: ClearinghouseCommunicationItem[] }> {
    const cfg = this.getConfig();
    if (!cfg.baseUrl || !cfg.clientId || !cfg.clientSecret) {
      return { configured: false, items: [] };
    }

    const accessToken = await this.acquireOAuthToken(cfg);
    const query = status ? `?status=${encodeURIComponent(status)}` : '';
    const remoteItems = await this.getSignedProviderJson<
      ClearinghouseCommunicationItem[]
    >(cfg, accessToken, `/provider/communications${query}`);
    const list = Array.isArray(remoteItems) ? remoteItems : [];

    const caseNumbers = Array.from(
      new Set(
        list
          .map((item) => item.preAuthCase?.caseNumber?.trim() || '')
          .filter(Boolean),
      ),
    );
    const claimNumbers = Array.from(
      new Set(
        list
          .map((item) => item.claimEnvelope?.claimNumber?.trim() || '')
          .filter(Boolean),
      ),
    );

    const preAuthMap = new Map<string, number>();
    if (
      caseNumbers.length > 0 &&
      typeof this.prisma.preAuthorization?.findMany === 'function'
    ) {
      const rows = await this.prisma.preAuthorization.findMany({
        where: { hospitalId, authCode: { in: caseNumbers } },
        select: { id: true, authCode: true },
      });
      for (const r of rows) {
        if (r.authCode) preAuthMap.set(r.authCode, r.id);
      }
    }

    const claimMap = new Map<string, number>();
    if (
      claimNumbers.length > 0 &&
      typeof this.prisma.claim?.findMany === 'function'
    ) {
      const rows = await this.prisma.claim.findMany({
        where: { hospitalId, claimNumber: { in: claimNumbers } },
        select: { id: true, claimNumber: true },
      });
      for (const r of rows) {
        if (r.claimNumber) claimMap.set(r.claimNumber, r.id);
      }
    }

    const enriched: ClearinghouseCommunicationItem[] = list.map((item) => {
      const paRef = item.preAuthCase?.caseNumber?.trim() || '';
      const clmRef = item.claimEnvelope?.claimNumber?.trim() || '';
      let localMatch: ClearinghouseCommunicationItem['localMatch'] = null;
      if (paRef && preAuthMap.has(paRef)) {
        localMatch = {
          entity: 'PreAuthorization',
          entityId: preAuthMap.get(paRef)!,
          reference: paRef,
        };
      } else if (clmRef && claimMap.has(clmRef)) {
        localMatch = {
          entity: 'Claim',
          entityId: claimMap.get(clmRef)!,
          reference: clmRef,
        };
      }
      return { ...item, localMatch };
    });

    return { configured: true, items: enriched };
  }

  async respondToClearinghouseCommunication(
    hospitalId: number,
    userId: number,
    communicationId: number,
    input: {
      responseText: string;
      attachments?: ClearinghouseCommunicationAttachmentInput[];
    },
  ): Promise<{ ok: true; communication: ClearinghouseCommunicationItem }> {
    if (!Number.isInteger(communicationId) || communicationId < 1) {
      throw new BadRequestException('معرّف طلب الاستيضاح غير صالح');
    }
    const trimmed = String(input.responseText || '').trim();
    if (trimmed.length < 3 || trimmed.length > 4000) {
      throw new BadRequestException(
        'نص الرد يجب أن يكون بين 3 و4000 حرف على الأقل',
      );
    }

    const rawAttachments = input.attachments ?? [];
    if (
      !Array.isArray(rawAttachments) ||
      rawAttachments.length > MAX_COMM_ATTACHMENTS
    ) {
      throw new BadRequestException(
        `الحد الأقصى للمرفقات هو ${MAX_COMM_ATTACHMENTS} ملفات`,
      );
    }

    const validatedAttachments = rawAttachments.map((att) => {
      const filename = String(att.filename || '').trim();
      const contentType = String(att.contentType || '').trim();
      const contentBase64 = String(att.contentBase64 || '').trim();
      if (!filename || filename.length > 200) {
        throw new BadRequestException('اسم الملف المرفق غير صالح');
      }
      if (!ALLOWED_COMM_ATTACHMENT_MIME.has(contentType)) {
        throw new BadRequestException(
          `نوع الملف غير مدعوم (${filename}) — المسموح فقط PDF أو PNG أو JPEG`,
        );
      }
      if (!contentBase64) {
        throw new BadRequestException(`محتوى المرفق فارغ (${filename})`);
      }
      const decoded = Buffer.from(contentBase64, 'base64');
      if (
        decoded.length === 0 ||
        decoded.length > MAX_COMM_ATTACHMENT_BYTES ||
        decoded.toString('base64') !== contentBase64
      ) {
        throw new BadRequestException(
          `حجم أو ترميز المرفق غير صالح أو يتجاوز 2MB (${filename})`,
        );
      }
      const sha256 = createHash('sha256')
        .update(decoded)
        .digest('hex')
        .toLowerCase();
      return {
        filename,
        contentType,
        sha256,
        sizeBytes: decoded.length,
        contentBase64,
      };
    });

    const cfg = this.getConfig();
    const accessToken = await this.acquireOAuthToken(cfg);
    const requestId = `SARAYA-COM-RESP-${hospitalId}-${communicationId}-${randomUUID()}`;
    const payload: Record<string, unknown> = {
      responseText: trimmed,
      ...(validatedAttachments.length > 0
        ? { attachments: validatedAttachments }
        : {}),
    };

    const { data: remoteResult } =
      await this.postSignedProviderJson<ClearinghouseCommunicationItem>(
        cfg,
        accessToken,
        `/provider/communications/${communicationId}/respond`,
        requestId,
        payload,
      );

    await this.prisma.$transaction(async (tx) => {
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        entity: 'ClearinghouseCommunication',
        entityId: communicationId,
        action: 'RESPOND_CLEARINGHOUSE_COMMUNICATION',
        details: {
          communicationId,
          communicationNumber: remoteResult?.communicationNumber ?? null,
          attachmentCount: validatedAttachments.length,
          attachmentSha256s: validatedAttachments.map((a) => a.sha256),
          responsePreview: trimmed.slice(0, 160),
        },
      });
    });

    return { ok: true, communication: remoteResult };
  }

  async checkNationalEligibility(
    hospitalId: number,
    userId: number,
    input: NationalEligibilityInput,
  ) {
    const cfg = this.getConfig();
    const accessToken = await this.acquireOAuthToken(cfg);
    const requestId = `elig-${hospitalId}-${Date.now()}`;

    const { data } = await this.postSignedProviderJson<Record<string, unknown>>(
      cfg,
      accessToken,
      '/provider/eligibility/check',
      requestId,
      {
        payerCode: input.payerCode.trim(),
        policyNumber: input.policyNumber.trim(),
        memberNumber: input.memberNumber.trim(),
        ...(input.nationalId?.trim()
          ? { nationalId: input.nationalId.trim() }
          : {}),
      },
    );

    await this.prisma.$transaction(async (tx) => {
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        entity: 'NationalEligibility',
        entityId: hospitalId,
        action: 'CHECK_NATIONAL_ELIGIBILITY',
        details: {
          payerCode: input.payerCode.trim(),
          policyNumber: input.policyNumber.trim(),
          memberNumber: input.memberNumber.trim(),
          eligible: Boolean(data.eligible),
        },
      });
    });

    return data;
  }

  async dispatchPreAuthToClearinghouse(
    hospitalId: number,
    userId: number,
    preAuthId: number,
    input: ClearinghousePreAuthDispatchInput,
  ) {
    const preAuth = await this.prisma.preAuthorization.findFirst({
      where: { id: preAuthId, hospitalId },
      include: {
        hospital: { select: { id: true, code: true, name: true } },
        patient: {
          select: {
            id: true,
            mrn: true,
            fullName: true,
            globalPatientId: true,
            insuranceMemberId: true,
          },
        },
        policy: {
          select: {
            id: true,
            policyNumber: true,
            insuranceProviderId: true,
            provider: { select: { id: true, code: true, name: true } },
          },
        },
        serviceItem: {
          select: { id: true, code: true, cptCode: true, name: true },
        },
      },
    });
    if (!preAuth) {
      throw new NotFoundException('طلب الموافقة المسبقة غير موجود ضمن المنشأة');
    }
    if (preAuth.status !== 'PENDING') {
      throw new BadRequestException(
        'لا يمكن إرسال إلا طلبات الموافقة المسبقة بحالة قيد الانتظار (PENDING)',
      );
    }

    const inputServices = (input.services ?? [])
      .map((svc) => ({
        code: svc.code.trim(),
        name: svc.name.trim(),
        quantity: svc.quantity,
        unitPrice: svc.unitPrice,
      }))
      .filter((svc) => svc.code && svc.name);

    if (
      inputServices.length !== (input.services?.length ?? 0) ||
      inputServices.length > 50 ||
      new Set(inputServices.map((s) => s.code)).size !== inputServices.length
    )
      throw new BadRequestException(
        'أدخل حتى 50 خدمة برموز فريدة واستخدم الكمية للتكرار',
      );

    const inputDiagnoses = (input.diagnoses ?? [])
      .map((diag) => ({
        code: diag.code.trim(),
        display: diag.display?.trim(),
        isPrimary: Boolean(diag.isPrimary),
      }))
      .filter((diag) => diag.code);

    let totalAmountDec = preAuth.requestedAmount
      ? Money.roundDecimal(preAuth.requestedAmount)
      : Money.decimal(0);

    const normalizedItems = inputServices.length
      ? inputServices.map((svc, idx) => {
          const line = Money.postedUnitLine(svc.unitPrice, svc.quantity);
          if (!Money.isPositive(line.totalPrice)) {
            throw new BadRequestException(
              `قيمة الخدمة (${svc.name}) يجب أن تكون موجبة`,
            );
          }
          return {
            sequence: idx + 1,
            code: svc.code,
            display: svc.name,
            quantity: svc.quantity,
            unitPriceDec: Money.decimal(line.unitPrice),
            netDec: Money.decimal(line.totalPrice),
          };
        })
      : [];

    if (normalizedItems.length > 0) {
      totalAmountDec = normalizedItems.reduce(
        (acc, item) => Money.addDecimal(acc, item.netDec),
        Money.decimal(0),
      );
    }

    if (!Money.isPositive(totalAmountDec)) {
      throw new BadRequestException(
        'يلزم تحديد مبلغ مطلوب موجب لإرسال الموافقة المسبقة للمنصة الوطنية',
      );
    }

    const orderedDiagnoses = inputDiagnoses.length
      ? [
          ...inputDiagnoses.filter((d) => d.isPrimary),
          ...inputDiagnoses.filter((d) => !d.isPrimary),
        ]
      : [
          {
            code: input.icd10Code?.trim() || 'R69',
            display: undefined,
            isPrimary: true,
          },
        ];

    const primaryDiagnosis = orderedDiagnoses[0];
    const priority = input.priority ?? 'normal';
    const clinicalJustification =
      input.clinicalJustification?.trim() ||
      preAuth.notes?.trim() ||
      'طلب اعتماد مسبق صادر عن نظام السرايا الطبي';

    const defaultServiceCode =
      input.serviceCode?.trim() ||
      preAuth.serviceItem?.cptCode ||
      preAuth.serviceItem?.code ||
      'GEN-PROC';
    const defaultServiceDescription =
      preAuth.serviceItem?.name ||
      preAuth.notes ||
      'خدمة طبية تتطلب موافقة مسبقة';

    const primaryServiceCode = normalizedItems[0]?.code || defaultServiceCode;
    const primaryServiceDescription =
      normalizedItems[0]?.display || defaultServiceDescription;

    const cfg = this.getConfig();
    const accessToken = await this.acquireOAuthToken(cfg);
    const payerCode = input.payerCode.trim();
    const policyNumber =
      preAuth.policy.policyNumber?.trim() ||
      `POL-${preAuth.policy.insuranceProviderId}`;
    const memberNumber =
      preAuth.patient.insuranceMemberId?.trim() ||
      preAuth.patient.mrn ||
      `MEM-${preAuth.patient.id}`;
    const hospitalCode = preAuth.hospital?.code?.trim() || `HOSP-${hospitalId}`;
    const hospitalName =
      preAuth.hospital?.name?.trim() || `Hospital #${hospitalId}`;
    const globalPatientId = String(
      preAuth.patient.globalPatientId ??
        preAuth.patient.mrn ??
        `PAT-${preAuth.patient.id}`,
    );
    const externalRequestId = `SARAYA-PA-${hospitalId}-${preAuth.id}`;

    const fhirItems = normalizedItems.length
      ? normalizedItems
      : [
          {
            sequence: 1,
            code: primaryServiceCode,
            display: primaryServiceDescription,
            quantity: 1,
            unitPriceDec: totalAmountDec,
            netDec: totalAmountDec,
          },
        ];

    const requestedAttachmentIds = input.attachmentIds
      ? Array.from(new Set(input.attachmentIds))
      : undefined;
    const attachmentRecords =
      typeof this.prisma.preAuthorizationAttachment?.findMany === 'function'
        ? await this.prisma.preAuthorizationAttachment.findMany({
            where: {
              hospitalId,
              preAuthId,
              retiredAt: null,
              ...(requestedAttachmentIds?.length
                ? { id: { in: requestedAttachmentIds } }
                : {}),
            },
            orderBy: { id: 'asc' },
            select: {
              id: true,
              category: true,
              originalFileName: true,
              contentType: true,
              sizeBytes: true,
              sha256: true,
            },
          })
        : [];
    if (
      requestedAttachmentIds?.length &&
      attachmentRecords.length !== requestedAttachmentIds.length
    ) {
      throw new BadRequestException(
        'أحد المرفقات المحددة غير موجود أو محذوف أو لا ينتمي لهذا الطلب ضمن المنشأة',
      );
    }
    const attachmentRefs = attachmentRecords.map((att) => ({
      attachmentId: att.id,
      category: att.category,
      filename: att.originalFileName,
      contentType: att.contentType,
      sizeBytes: att.sizeBytes,
      sha256: att.sha256.toLowerCase(),
    }));

    const shouldAttachRichFhir = Boolean(
      input.services?.length ||
        input.diagnoses?.length ||
        input.priority ||
        attachmentRefs.length > 0,
    );

    const fhirClaim = shouldAttachRichFhir
      ? {
          resourceType: 'Claim',
          id: externalRequestId,
          meta: {
            profile: [
              'https://nchic.gov.ly/fhir/StructureDefinition/LibyaNationalClaim',
            ],
          },
          identifier: [
            {
              system: 'https://nchic.gov.ly/fhir/claim-id',
              value: externalRequestId,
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
          use: 'preauthorization',
          patient: {
            reference: `Patient/${globalPatientId}`,
            display: preAuth.patient.fullName,
            identifier: {
              system: 'https://nchic.gov.ly/fhir/mpi-global-id',
              value: globalPatientId,
            },
          },
          created: new Date().toISOString(),
          insurer: {
            reference: `Organization/${payerCode}`,
            display: preAuth.policy.provider?.name || payerCode,
          },
          provider: {
            reference: `Organization/${hospitalCode}`,
            display: hospitalName,
          },
          priority: {
            coding: [
              {
                system: 'http://terminology.hl7.org/CodeSystem/processpriority',
                code: priority,
              },
            ],
          },
          insurance: [
            {
              sequence: 1,
              focal: true,
              coverage: {
                reference: `Coverage/${policyNumber}`,
              },
            },
          ],
          diagnosis: orderedDiagnoses.map((diag, idx) => ({
            sequence: idx + 1,
            diagnosisCodeableConcept: {
              coding: [
                {
                  system: 'http://hl7.org/fhir/sid/icd-10',
                  code: diag.code,
                  ...(diag.display ? { display: diag.display } : {}),
                },
              ],
            },
          })),
          item: fhirItems.map((it) => ({
            sequence: it.sequence,
            productOrService: {
              coding: [
                {
                  system: 'https://nchic.gov.ly/fhir/service-code',
                  code: it.code,
                  display: it.display,
                },
              ],
            },
            quantity: { value: it.quantity },
            unitPrice: {
              value: Money.toNumber(it.unitPriceDec),
              currency: 'LYD',
            },
            net: {
              value: Money.toNumber(Money.roundDecimal(it.netDec)),
              currency: 'LYD',
            },
          })),
          total: {
            value: Money.toNumber(Money.roundDecimal(totalAmountDec)),
            currency: 'LYD',
          },
          ...(attachmentRefs.length > 0
            ? {
                supportingInfo: attachmentRefs.map((att, idx) => ({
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
                  valueAttachment: {
                    contentType: att.contentType,
                    title: att.filename,
                    size: att.sizeBytes,
                    hash: Buffer.from(att.sha256, 'hex').toString('base64'),
                  },
                  extension: [
                    {
                      url: 'https://nchic.gov.ly/fhir/StructureDefinition/attachment-sha256',
                      valueString: att.sha256,
                    },
                  ],
                })),
              }
            : {}),
        }
      : undefined;

    const { data: remoteCase } = await this.postSignedProviderJson<{
      id: number;
      caseNumber: string;
      status: string;
      serviceLines?: {
        sequence: number;
        serviceCode: string;
        requestedAmount: string;
      }[];
    }>(cfg, accessToken, '/provider/pre-auths', input.requestId, {
      externalRequestId,
      payerCode,
      policyNumber,
      memberNumber,
      serviceCode: primaryServiceCode,
      serviceDescription: primaryServiceDescription,
      icd10Code: primaryDiagnosis.code,
      clinicalJustification,
      requestedAmount: Money.toDbString(totalAmountDec),
      currency: 'LYD',
      priority,
      ...(attachmentRefs.length > 0 ? { attachments: attachmentRefs } : {}),
      ...(fhirClaim ? { fhirClaim } : {}),
    });

    if (fhirItems.length > 1) {
      const remoteLines = remoteCase.serviceLines;
      if (
        !Array.isArray(remoteLines) ||
        remoteLines.length !== fhirItems.length ||
        fhirItems.some((item, idx) => {
          const row = remoteLines[idx];
          return (
            !row ||
            row.sequence !== item.sequence ||
            row.serviceCode !== item.code ||
            typeof row.requestedAmount !== 'string' ||
            !/^\d+(?:\.\d{1,3})?$/.test(row.requestedAmount) ||
            !Money.eq(row.requestedAmount, item.netDec)
          );
        })
      )
        throw new ConflictException(
          'لم تؤكد المنصة بنود الموافقة. تحقق من إصدار الطرفين وحالة الطلب قبل إعادة الإرسال',
        );
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.preAuthorization.update({
        where: { id: preAuth.id, status: 'PENDING' },
        data: {
          ...(fhirItems.length > 1
            ? {
                requestedAmount: Money.toDbString(totalAmountDec),
                nationalLines: {
                  createMany: {
                    skipDuplicates: true,
                    data: fhirItems.map((item) => ({
                      sequence: item.sequence,
                      serviceCode: item.code,
                      requestedAmount: Money.toDbString(item.netDec),
                    })),
                  },
                },
              }
            : {}),
          authCode: remoteCase.caseNumber,
        },
      });
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        entity: 'PreAuthorization',
        entityId: preAuth.id,
        action: 'DISPATCH_PREAUTH_TO_NATIONAL_CLEARINGHOUSE',
        details: {
          preAuthId: preAuth.id,
          payerCode,
          caseNumber: remoteCase.caseNumber,
          externalRequestId,
          priority,
          servicesCount: fhirItems.length,
          diagnosesCount: orderedDiagnoses.length,
        },
      });
      return next;
    });

    return {
      success: true,
      preAuthId: updated.id,
      caseNumber: remoteCase.caseNumber,
      remoteCase,
    };
  }

  async dispatchClaimAppealToClearinghouse(
    hospitalId: number,
    userId: number,
    claimId: number,
    input: ClearinghouseAppealDispatchInput,
  ) {
    const { appeal, claimNumber } = await reserveAppeal(
      this.prisma,
      hospitalId,
      userId,
      claimId,
      input,
    );
    const result = { success: true, claimId, claimNumber };
    if (appeal.appealNumber) {
      return {
        ...result,
        alreadyProcessed: true,
        appealNumber: appeal.appealNumber,
        remoteAppeal: {
          id: appeal.remoteId,
          appealNumber: appeal.appealNumber,
          status: appeal.status,
        },
      };
    }
    return this.sendReservedAppeal(hospitalId, appeal, claimNumber);
  }

  private async sendReservedAppeal(
    hospitalId: number,
    appeal: NationalClaimAppeal,
    claimNumber: string,
  ) {
    const cfg = this.getConfig();
    const result = { success: true, claimId: appeal.claimId, claimNumber };
    let remoteAppeal: RemoteAppeal;
    try {
      const accessToken = await this.acquireOAuthToken(cfg);
      const response = await this.postSignedProviderJson<RemoteAppeal>(
        cfg,
        accessToken,
        '/provider/appeals',
        appeal.requestId,
        {
          externalAppealId: appealExternalId(hospitalId, appeal.requestId),
          externalClaimId: claimNumber,
          ...(appeal.originalDisbursementNumber
            ? { originalDisbursementNumber: appeal.originalDisbursementNumber }
            : {}),
          disputedAmount: Money.toDbString(appeal.disputedAmount),
          justification: appeal.justification,
          supportingDocRefs: appeal.supportingDocRefs,
        },
      );
      remoteAppeal = response.data;
      if (
        !remoteAppeal?.appealNumber?.trim() ||
        !Number.isSafeInteger(remoteAppeal.id)
      )
        throw new BadRequestException('تعذر تأكيد رقم الطعن الوطني');
    } catch (error) {
      if (
        error instanceof AppealRegistrationRejected &&
        appeal.attempts === 1
      ) {
        await confirmAppeal(this.prisma, hospitalId, appeal, null);
      } else {
        // An earlier POST may have succeeded. Keep the original identity for reconciliation.
        await this.prisma.nationalClaimAppeal.updateMany({
          where: {
            requestId: appeal.requestId,
            status: 'SENDING',
            attempts: appeal.attempts,
          },
          data: { leaseUntil: null },
        });
      }
      throw error;
    }
    await confirmAppeal(this.prisma, hospitalId, appeal, remoteAppeal);
    return {
      ...result,
      appealNumber: remoteAppeal.appealNumber,
      remoteAppeal: {
        id: remoteAppeal.id,
        appealNumber: remoteAppeal.appealNumber,
        status: remoteAppeal.status,
      },
    };
  }

  async submitBatchToClearinghouse(
    hospitalId: number,
    userId: number,
    batchId: number,
    input: ClearinghouseDispatchInput,
  ) {
    const cfg = this.getConfig();
    const { batch, bundle } = await this.buildCompliantFhirBatchBundle(
      hospitalId,
      batchId,
      input.approvals ?? [],
    );
    const accessToken = await this.acquireOAuthToken(cfg);

    // Step 2: Dispatch signed FHIR R4 Bundle to standalone Clearinghouse
    const requestPayload = {
      externalBatchId: batch.batchNumber,
      payerCode: input.payerCode.trim(),
      currency: 'LYD',
      fhirBundle: bundle,
    };
    const {
      data: clearinghouseReceipt,
      payloadSha,
      signature,
      timestampIso,
    } = await this.postSignedProviderJson<Record<string, unknown>>(
      cfg,
      accessToken,
      '/provider/claim-batches',
      input.requestId,
      requestPayload,
    );

    await this.prisma.$transaction(async (tx) => {
      if (batch.status === 'OPEN') {
        const submittedAt = new Date();
        await tx.claimBatch.update({
          where: { id: batch.id },
          data: {
            status: 'SUBMITTED',
            submittedAt,
            clearingChannel: 'LOCAL_CLEARINGHOUSE',
          },
        });
        await tx.claim.updateMany({
          where: {
            hospitalId,
            batchId: batch.id,
            status: { in: [ClaimStatus.SCRUBBED, ClaimStatus.DRAFT] },
          },
          data: {
            status: ClaimStatus.SUBMITTED,
            submittedAt,
          },
        });
        const invoiceIds = Array.from(
          new Set(
            batch.claims
              .map(
                (c) => c.invoice?.id ?? (c as { invoiceId?: number }).invoiceId,
              )
              .filter((id): id is number => typeof id === 'number' && id > 0),
          ),
        );
        if (invoiceIds.length > 0) {
          await tx.invoice.updateMany({
            where: {
              hospitalId,
              id: { in: invoiceIds },
              OR: [
                { claimStatus: null },
                {
                  claimStatus: {
                    notIn: ['PAID', 'PARTIALLY_PAID', 'WITHDRAWN'],
                  },
                },
              ],
            },
            data: { claimStatus: 'SUBMITTED' },
          });
        }
      }

      const profile = await tx.payerIntegrationProfile.findFirst({
        where: { hospitalId, providerId: batch.providerId, isActive: true },
        select: { id: true },
      });

      if (profile) {
        await tx.payerWebhookEvent.upsert({
          where: { deliveryId: input.requestId.toLowerCase() },
          update: {},
          create: {
            hospitalId,
            providerId: batch.providerId,
            profileId: profile.id,
            direction: 'OUTBOUND',
            eventType: 'CLEARINGHOUSE_BATCH_DISPATCH',
            deliveryId: input.requestId.toLowerCase(),
            payloadSha256: payloadSha,
            hmacSignature: signature,
            signatureTimestamp: new Date(timestampIso),
            fhirResourceType: 'Bundle',
            claimBatchId: batch.id,
            status: 'DISPATCHED',
            fhirPayload: bundle as Prisma.InputJsonValue,
          },
        });
      }

      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        entity: 'ClaimBatch',
        entityId: batch.id,
        action: 'DISPATCH_BATCH_TO_NATIONAL_CLEARINGHOUSE',
        details: {
          batchNumber: batch.batchNumber,
          payerCode: input.payerCode,
          requestId: input.requestId,
          clearinghouseBatchNumber: clearinghouseReceipt.batchNumber ?? null,
        },
      });
    });

    return {
      success: true,
      batchId: batch.id,
      batchNumber: batch.batchNumber,
      clearinghouseReceipt,
    };
  }

  private async applyClearinghouseAdjudication(
    hospitalId: number,
    userId: number | null,
    batch: {
      id: number;
      batchNumber: string;
      status: string;
      claims: Array<{
        id: number;
        claimNumber: string;
        claimedAmount: unknown;
      }>;
    },
    headers: Pick<ClearinghouseCallbackHeaders, 'deliveryId'>,
    payload: ClearinghouseAdjudicationCallbackPayload,
    auditAction: string,
  ) {
    if (batch.status === 'CLOSED') {
      return {
        ok: true,
        verified: true,
        alreadyProcessed: true,
        batchNumber: batch.batchNumber,
        deliveryId: headers.deliveryId,
      };
    }

    if (batch.status === 'OPEN') {
      const promotedAt = new Date();
      await this.prisma.$transaction(async (tx) => {
        await tx.claimBatch.update({
          where: { id: batch.id },
          data: {
            status: 'SUBMITTED',
            submittedAt: promotedAt,
            clearingChannel: 'LOCAL_CLEARINGHOUSE',
          },
        });
        await tx.claim.updateMany({
          where: {
            hospitalId,
            batchId: batch.id,
            status: { in: [ClaimStatus.SCRUBBED, ClaimStatus.DRAFT] },
          },
          data: {
            status: ClaimStatus.SUBMITTED,
            submittedAt: promotedAt,
          },
        });
      });
    }

    const claimDecisions = payload.decisions.map((dec) => {
      const matched = batch.claims.find(
        (c) => c.claimNumber === String(dec.externalClaimId ?? '').trim(),
      );
      if (!matched) {
        throw new BadRequestException(
          `المطالبة (${dec.externalClaimId}) غير موجودة داخل الدفعة`,
        );
      }
      const cleanReason =
        typeof dec.reason === 'string' && dec.reason.trim().length > 0
          ? dec.reason.trim()
          : undefined;
      const cleanDenialCode =
        typeof dec.denialCode === 'string' && dec.denialCode.trim().length > 0
          ? dec.denialCode.trim()
          : undefined;

      return {
        claimId: matched.id,
        approvedAmount:
          dec.status === 'REJECTED' ? '0.000' : String(dec.approvedAmount),
        denialCode: cleanDenialCode,
        denialReason: dec.status === 'REJECTED' ? cleanReason : undefined,
        adjustmentReason: dec.status !== 'REJECTED' ? cleanReason : undefined,
      };
    });

    const adjudication =
      await this.batchSubmissionService.adjudicateBatchInClearinghouse(
        hospitalId,
        userId,
        batch.id,
        {
          requestId: headers.deliveryId.toLowerCase(),
          nationalDecision:
            payload.batchNumber && payload.payerCode
              ? {
                  source: 'NCHIC',
                  batchNumber: payload.batchNumber,
                  payerCode: payload.payerCode,
                }
              : undefined,
          paymentDate: payload.paymentDate,
          decisions: claimDecisions,
        },
      );

    await this.prisma.$transaction(async (tx) => {
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        ...(userId === null ? { clientName: 'NCHIC' } : {}),
        entity: 'ClaimBatch',
        entityId: batch.id,
        action: auditAction,
        details: {
          batchNumber: batch.batchNumber,
          deliveryId: headers.deliveryId,
          clearinghouseBatchNumber: payload.batchNumber ?? null,
        },
      });
    });

    return {
      ok: true,
      verified: true,
      batchNumber: batch.batchNumber,
      adjudication,
    };
  }

  async ingestClearinghouseAdjudicationCallback(
    hospitalId: number,
    userId: number,
    headers: ClearinghouseCallbackHeaders,
    payload: ClearinghouseAdjudicationCallbackPayload,
  ) {
    const cfg = this.getConfig();
    if (!cfg.hmacSecret) {
      throw new UnauthorizedException(
        'مفتاح توقيع المقاصة الوطنية (CLEARINGHOUSE_HMAC_SECRET) غير مهيأ',
      );
    }
    if (!headers.deliveryId || !headers.timestamp || !headers.signature) {
      throw new UnauthorizedException('ترويسات التحقق الأمني للمقاصة مفقودة');
    }
    if (!HMAC_SIG_PATTERN.test(headers.signature)) {
      throw new UnauthorizedException('صيغة توقيع HMAC غير صالحة');
    }
    const sigTime = new Date(headers.timestamp);
    if (
      Number.isNaN(sigTime.getTime()) ||
      Math.abs(Date.now() - sigTime.getTime()) > MAX_CALLBACK_SKEW_MS
    ) {
      throw new BadRequestException(
        'الطابع الزمني لرد المقاصة خارج النافذة المسموحة',
      );
    }

    const rawJson = JSON.stringify(payload);
    const computedSha = sha256Hex(rawJson);
    const expectedHmac = computePayerWebhookHmac(
      cfg.hmacSecret,
      headers.timestamp,
      headers.deliveryId,
      computedSha,
    );
    if (
      !safeEqualAscii(
        expectedHmac.toLowerCase(),
        headers.signature.trim().toLowerCase(),
      )
    ) {
      throw new UnauthorizedException(
        'فشل التحقق من توقيع HMAC-SHA256 لرسالة المقاصة الوطنية',
      );
    }

    const batch = await this.prisma.claimBatch.findFirst({
      where: {
        hospitalId,
        batchNumber: payload.externalBatchId.trim(),
      },
      include: {
        claims: {
          select: { id: true, claimNumber: true, claimedAmount: true },
        },
      },
    });
    if (!batch) {
      throw new NotFoundException(
        `الدفعة (${payload.externalBatchId}) غير موجودة ضمن المنشأة`,
      );
    }

    return this.applyClearinghouseAdjudication(
      hospitalId,
      userId,
      batch,
      headers,
      payload,
      'INGEST_CLEARINGHOUSE_ADJUDICATION_CALLBACK',
    );
  }

  async ingestMachineWebhookEvent(
    eventType: string | undefined,
    headers: ClearinghouseCallbackHeaders,
    payload: Record<string, unknown>,
  ) {
    const rawEvent =
      typeof eventType === 'string' && eventType.trim()
        ? eventType
        : typeof payload?.eventType === 'string'
          ? payload.eventType
          : '';
    const normalizedEvent = rawEvent.trim().toUpperCase();

    if (
      payload?.eventType === 'CLAIM_BATCH_SETTLEMENT_CORRECTED' ||
      normalizedEvent === 'CLAIM_BATCH_SETTLEMENT_CORRECTED'
    ) {
      if (payload.eventType !== normalizedEvent)
        throw new BadRequestException(
          'نوع إشعار التصحيح لا يطابق المحتوى الموقع',
        );
      return receiveSettlementCorrection(
        this.prisma,
        headers.deliveryId,
        payload,
      );
    }

    if (normalizedEvent === 'PING_HEALTHCHECK') {
      return {
        ok: true,
        service: 'saraya-erp',
        eventType: 'PING_HEALTHCHECK',
        orgCode: typeof payload?.orgCode === 'string' ? payload.orgCode : null,
        deliveryId: headers.deliveryId,
        receivedAt: new Date().toISOString(),
      };
    }

    if (normalizedEvent === 'PREAUTH_DECISION') {
      const caseNumber =
        typeof payload?.caseNumber === 'string'
          ? payload.caseNumber.trim()
          : '';
      if (!caseNumber) {
        return {
          ok: true,
          acknowledged: true,
          matched: false,
          eventType: 'PREAUTH_DECISION',
          deliveryId: headers.deliveryId,
          receivedAt: new Date().toISOString(),
        };
      }

      const matches = await this.prisma.preAuthorization.findMany({
        where: { authCode: caseNumber },
        include: { nationalLines: true },
        take: 2,
      });
      if (matches.length === 0) {
        if (
          typeof payload.externalRequestId === 'string' &&
          /^SARAYA-PA-\d+-\d+$/.test(payload.externalRequestId)
        )
          throw new ConflictException('لم يكتمل ربط طلب الموافقة الوطني بعد');
        return {
          ok: true,
          acknowledged: true,
          matched: false,
          caseNumber,
          eventType: 'PREAUTH_DECISION',
          deliveryId: headers.deliveryId,
          receivedAt: new Date().toISOString(),
        };
      }
      if (matches.length > 1) {
        throw new BadRequestException(
          `تطابق رمز الموافقة الوطنية (${caseNumber}) مع أكثر من سجل`,
        );
      }

      const preAuth = matches[0];
      const remoteStatus =
        typeof payload?.status === 'string'
          ? payload.status.trim().toUpperCase()
          : '';
      const nextStatus =
        remoteStatus === 'REJECTED'
          ? 'REJECTED'
          : remoteStatus === 'APPROVED' || remoteStatus === 'PARTIALLY_APPROVED'
            ? 'APPROVED'
            : null;
      if (!nextStatus) {
        throw new BadRequestException(
          `حالة قرار الموافقة المسبقة غير صالحة: ${remoteStatus || 'EMPTY'}`,
        );
      }

      const decisions = validateNationalDecision(
        preAuth.nationalLines ?? [],
        payload,
        remoteStatus,
      );
      if (
        decisions.length &&
        payload.externalRequestId !==
          `SARAYA-PA-${preAuth.hospitalId}-${preAuth.id}`
      )
        throw new BadRequestException('رقم الطلب الوطني غير مطابق');
      if (preAuth.status === nextStatus) {
        return {
          ok: true,
          acknowledged: true,
          matched: true,
          alreadyProcessed: true,
          preAuthId: preAuth.id,
          caseNumber,
          deliveryId: headers.deliveryId,
        };
      }

      const approvedRaw =
        typeof payload?.approvedAmount === 'string' ||
        typeof payload?.approvedAmount === 'number'
          ? String(payload.approvedAmount)
          : null;
      const nextApprovedDb =
        nextStatus === 'REJECTED'
          ? Money.toDbString(0)
          : approvedRaw && Money.isPositive(approvedRaw)
            ? Money.toDbString(approvedRaw)
            : preAuth.requestedAmount
              ? Money.toDbString(preAuth.requestedAmount)
              : null;
      const decisionReason =
        typeof payload?.decisionReason === 'string' &&
        payload.decisionReason.trim()
          ? payload.decisionReason.trim()
          : 'قرار صادر عن المنصة الوطنية للتأمين الصحي';
      const parsedExpiresAt =
        typeof payload?.expiresAt === 'string' &&
        !Number.isNaN(new Date(payload.expiresAt).getTime())
          ? new Date(payload.expiresAt)
          : null;

      if (
        preAuth.status !== 'PENDING' ||
        (decisions.length && nextStatus === 'APPROVED' && !parsedExpiresAt)
      )
        throw new ConflictException('قرار متأخر أو صلاحية الموافقة غير محددة');
      await this.prisma.$transaction(async (tx) => {
        await tx.preAuthorization.update({
          where: { id: preAuth.id, status: 'PENDING', authCode: caseNumber },
          data: {
            ...(decisions.length
              ? {
                  nationalLines: {
                    update: decisions.map(({ sequence, approvedAmount }) => ({
                      where: {
                        preAuthorizationId_sequence: {
                          preAuthorizationId: preAuth.id,
                          sequence,
                        },
                      },
                      data: { approvedAmount },
                    })),
                  },
                }
              : {}),
            status: nextStatus,
            approvedAmount: nextApprovedDb,
            decisionReason,
            expiresAt: nextStatus === 'REJECTED' ? null : parsedExpiresAt,
            reviewedAt: new Date(),
            reviewedById: null,
          },
        });
        await appendChainedAuditInTransaction(tx, {
          hospitalId: preAuth.hospitalId,
          userId: null,
          clientName: 'NCHIC',
          entity: 'PreAuthorization',
          entityId: preAuth.id,
          action: 'INGEST_CLEARINGHOUSE_PREAUTH_DECISION_WEBHOOK',
          details: {
            preAuthId: preAuth.id,
            caseNumber,
            remoteStatus,
            nextStatus,
            ...(decisions.length ? { serviceDecisions: decisions } : {}),
            approvedAmount: nextApprovedDb,
            deliveryId: headers.deliveryId,
          },
        });
      });

      return {
        ok: true,
        acknowledged: true,
        matched: true,
        preAuthId: preAuth.id,
        caseNumber,
        status: nextStatus,
        deliveryId: headers.deliveryId,
        receivedAt: new Date().toISOString(),
      };
    }

    if (normalizedEvent === 'CLAIM_BATCH_ADJUDICATED') {
      const externalBatchId =
        typeof payload?.externalBatchId === 'string'
          ? payload.externalBatchId.trim()
          : '';
      if (!externalBatchId) {
        throw new BadRequestException(
          'رقم الدفعة الخارجية (externalBatchId) مفقود في إشعار المقاصة',
        );
      }
      const decisions = Array.isArray(payload?.decisions)
        ? (payload.decisions as ClearinghouseAdjudicationCallbackPayload['decisions'])
        : [];
      if (decisions.length === 0) {
        throw new BadRequestException(
          'قائمة قرارات المطالبات (decisions) مفقودة أو فارغة في إشعار المقاصة',
        );
      }

      const matches = await this.prisma.claimBatch.findMany({
        where: { batchNumber: externalBatchId },
        include: {
          claims: {
            select: { id: true, claimNumber: true, claimedAmount: true },
          },
        },
        take: 2,
      });

      if (matches.length === 0) {
        throw new NotFoundException(
          `الدفعة (${externalBatchId}) غير موجودة في نظام المستشفى`,
        );
      }
      if (matches.length > 1) {
        throw new BadRequestException(
          `تطابقت الدفعة (${externalBatchId}) مع أكثر من منشأة`,
        );
      }

      const batch = matches[0];

      return this.applyClearinghouseAdjudication(
        batch.hospitalId,
        null,
        batch,
        headers,
        {
          resourceType: 'ClaimResponse',
          batchNumber:
            typeof payload.batchNumber === 'string'
              ? payload.batchNumber
              : undefined,
          externalBatchId,
          payerCode:
            typeof payload.payerCode === 'string'
              ? payload.payerCode
              : undefined,
          paymentDate:
            typeof payload.paymentDate === 'string'
              ? payload.paymentDate
              : undefined,
          decisions,
        },
        'INGEST_CLEARINGHOUSE_ADJUDICATION_WEBHOOK',
      );
    }

    if (normalizedEvent === 'CLAIM_APPEAL_DECIDED') {
      return receiveAppealDecision(this.prisma, headers.deliveryId, payload);
    }

    if (normalizedEvent === 'CLAIM_APPEAL_SETTLED') {
      return receiveAppealSupplement(this.prisma, headers.deliveryId, payload);
    }

    if (normalizedEvent === 'CLAIM_BATCH_SETTLED') {
      return receiveNationalSettlement(
        this.prisma,
        headers.deliveryId,
        payload,
      );
    }

    if (normalizedEvent === 'PREAUTH_EXPIRED') {
      const caseNumber =
        typeof payload?.caseNumber === 'string'
          ? payload.caseNumber.trim()
          : '';
      if (!caseNumber) {
        return {
          ok: true,
          acknowledged: true,
          matched: false,
          eventType: 'PREAUTH_EXPIRED',
          deliveryId: headers.deliveryId,
          receivedAt: new Date().toISOString(),
        };
      }

      const matches = await this.prisma.preAuthorization.findMany({
        where: { authCode: caseNumber },
        take: 2,
      });
      if (matches.length === 0) {
        return {
          ok: true,
          acknowledged: true,
          matched: false,
          caseNumber,
          eventType: 'PREAUTH_EXPIRED',
          deliveryId: headers.deliveryId,
          receivedAt: new Date().toISOString(),
        };
      }
      if (matches.length > 1) {
        throw new BadRequestException(
          `تطابق رمز الموافقة الوطنية (${caseNumber}) مع أكثر من سجل`,
        );
      }

      const preAuth = matches[0];
      if (preAuth.status === 'EXPIRED') {
        return {
          ok: true,
          acknowledged: true,
          matched: true,
          alreadyProcessed: true,
          preAuthId: preAuth.id,
          caseNumber,
          status: 'EXPIRED',
          deliveryId: headers.deliveryId,
        };
      }

      await this.prisma.$transaction(async (tx) => {
        await tx.preAuthorization.update({
          where: { id: preAuth.id },
          data: {
            status: 'EXPIRED',
            decisionReason:
              preAuth.decisionReason ||
              'انتهت صلاحية حجز السقف الوطني في المنصة الوطنية للتأمين الصحي',
          },
        });
        await appendChainedAuditInTransaction(tx, {
          hospitalId: preAuth.hospitalId,
          userId: null,
          clientName: 'NCHIC',
          entity: 'PreAuthorization',
          entityId: preAuth.id,
          action: 'INGEST_CLEARINGHOUSE_PREAUTH_EXPIRED_WEBHOOK',
          details: {
            preAuthId: preAuth.id,
            caseNumber,
            deliveryId: headers.deliveryId,
          },
        });
      });

      return {
        ok: true,
        acknowledged: true,
        matched: true,
        preAuthId: preAuth.id,
        caseNumber,
        status: 'EXPIRED',
        deliveryId: headers.deliveryId,
        receivedAt: new Date().toISOString(),
      };
    }

    if (normalizedEvent === 'COMMUNICATION_REQUESTED') {
      const communicationNumber =
        typeof payload?.communicationNumber === 'string'
          ? payload.communicationNumber.trim()
          : '';
      const questionText =
        typeof payload?.questionText === 'string'
          ? payload.questionText.trim()
          : '';
      const category =
        typeof payload?.category === 'string' && payload.category.trim()
          ? payload.category.trim()
          : 'GENERAL';
      const payerCode =
        typeof payload?.payerCode === 'string' && payload.payerCode.trim()
          ? payload.payerCode.trim()
          : null;
      const dueAt =
        typeof payload?.dueAt === 'string' && payload.dueAt.trim()
          ? payload.dueAt.trim()
          : null;
      const communicationId =
        typeof payload?.communicationId === 'number'
          ? payload.communicationId
          : null;

      if (!communicationNumber || !questionText) {
        return {
          ok: true,
          acknowledged: true,
          matched: false,
          eventType: 'COMMUNICATION_REQUESTED',
          deliveryId: headers.deliveryId,
          receivedAt: new Date().toISOString(),
        };
      }

      const fhirReq =
        payload?.fhirCommunicationRequest &&
        typeof payload.fhirCommunicationRequest === 'object'
          ? (payload.fhirCommunicationRequest as {
              about?: Array<{ reference?: unknown }>;
            })
          : undefined;
      const aboutRefs = Array.isArray(fhirReq?.about)
        ? fhirReq.about
            .map((a) => (typeof a?.reference === 'string' ? a.reference : ''))
            .filter(Boolean)
        : [];
      const extractRefValue = (prefix: string) => {
        const hit = aboutRefs.find((ref) => ref.startsWith(prefix));
        return hit ? hit.slice(prefix.length).trim() : '';
      };

      const caseNumber =
        (typeof payload?.caseNumber === 'string'
          ? payload.caseNumber.trim()
          : '') ||
        extractRefValue('Claim/') ||
        extractRefValue('PreAuth/');
      const externalRequestId =
        typeof payload?.externalRequestId === 'string'
          ? payload.externalRequestId.trim()
          : '';
      const claimNumber =
        (typeof payload?.claimNumber === 'string'
          ? payload.claimNumber.trim()
          : '') || extractRefValue('Claim/');

      let targetHospitalId: number | null = null;
      let targetEntity: 'PreAuthorization' | 'Claim' | null = null;
      let targetEntityId: number | null = null;

      if (
        (caseNumber || externalRequestId) &&
        typeof this.prisma.preAuthorization?.findFirst === 'function'
      ) {
        const extMatch = /^SARAYA-PA-(\d+)-(\d+)$/.exec(externalRequestId);
        const preAuthWhere = caseNumber
          ? { authCode: caseNumber }
          : extMatch
            ? {
                hospitalId: Number(extMatch[1]),
                id: Number(extMatch[2]),
              }
            : null;
        if (preAuthWhere) {
          const preAuthMatch = await this.prisma.preAuthorization.findFirst({
            where: preAuthWhere,
            select: { id: true, hospitalId: true },
          });
          if (preAuthMatch) {
            targetHospitalId = preAuthMatch.hospitalId;
            targetEntity = 'PreAuthorization';
            targetEntityId = preAuthMatch.id;
          }
        }
      }

      if (
        !targetEntity &&
        claimNumber &&
        typeof this.prisma.claim?.findFirst === 'function'
      ) {
        const claimMatch = await this.prisma.claim.findFirst({
          where: { claimNumber },
          select: { id: true, hospitalId: true },
        });
        if (claimMatch) {
          targetHospitalId = claimMatch.hospitalId;
          targetEntity = 'Claim';
          targetEntityId = claimMatch.id;
        }
      }

      if (
        targetHospitalId !== null &&
        targetEntity &&
        targetEntityId !== null
      ) {
        await this.prisma.$transaction(async (tx) => {
          await appendChainedAuditInTransaction(tx, {
            hospitalId: targetHospitalId,
            userId: null,
            clientName: 'NCHIC',
            entity: targetEntity,
            entityId: targetEntityId,
            action: 'INGEST_CLEARINGHOUSE_COMMUNICATION_REQUESTED',
            details: {
              communicationId,
              communicationNumber,
              category,
              questionText,
              dueAt,
              payerCode,
              deliveryId: headers.deliveryId,
            },
          });
        });

        return {
          ok: true,
          acknowledged: true,
          matched: true,
          eventType: 'COMMUNICATION_REQUESTED',
          communicationNumber,
          entity: targetEntity,
          entityId: targetEntityId,
          deliveryId: headers.deliveryId,
          receivedAt: new Date().toISOString(),
        };
      }

      return {
        ok: true,
        acknowledged: true,
        matched: false,
        eventType: 'COMMUNICATION_REQUESTED',
        communicationNumber,
        deliveryId: headers.deliveryId,
        receivedAt: new Date().toISOString(),
      };
    }

    throw new BadRequestException(
      `نوع حدث المقاصة غير مدعوم: ${normalizedEvent || 'UNKNOWN'}`,
    );
  }
}
