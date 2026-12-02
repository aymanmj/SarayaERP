import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { Money } from '../common/utils/money.util';
import { PrismaService } from '../prisma/prisma.service';
import { BatchSubmissionService } from './batch-submission.service';
import {
  computePayerWebhookHmac,
  sha256Hex,
} from './payer-fhir-gateway.service';
import { timingSafeEqual } from 'node:crypto';

const MAX_CALLBACK_SKEW_MS = 5 * 60 * 1000;
const HMAC_SIG_PATTERN = /^sha256=[\da-f]{64}$/i;

export type ClearinghouseDispatchInput = {
  payerCode: string;
  requestId: string;
};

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
export class NationalClearinghouseConnectorService {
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

  getConnectorStatus() {
    const cfg = this.getConfig();
    return {
      configured: Boolean(cfg.baseUrl && cfg.clientId && cfg.clientSecret),
      baseUrl: cfg.baseUrl || null,
      clientId: cfg.clientId || null,
      hasClientSecret: Boolean(cfg.clientSecret),
      hasHmacSecret: Boolean(cfg.hmacSecret),
      mtlsSubjectDn: cfg.mtlsSubjectDn || null,
      webhookPath: '/api/webhooks/clearinghouse/inbound',
    };
  }

  async buildCompliantFhirBatchBundle(hospitalId: number, batchId: number) {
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
              value: Money.toNumber(Money.roundDecimal(ch.unitPrice)),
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

  async submitBatchToClearinghouse(
    hospitalId: number,
    userId: number,
    batchId: number,
    input: ClearinghouseDispatchInput,
  ) {
    const cfg = this.getConfig();
    if (!cfg.baseUrl || !cfg.clientId || !cfg.clientSecret) {
      throw new BadRequestException(
        'إعدادات ربط المنصة الوطنية (CLEARINGHOUSE_BASE_URL وCLEARINGHOUSE_CLIENT_ID وCLEARINGHOUSE_CLIENT_SECRET) غير مكتملة',
      );
    }

    const { batch, bundle } = await this.buildCompliantFhirBatchBundle(
      hospitalId,
      batchId,
    );

    // Step 1: OAuth2 client_credentials exchange with standalone Clearinghouse
    let tokenRes: Response;
    try {
      tokenRes = await fetch(`${cfg.baseUrl}/oauth/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(cfg.mtlsSubjectDn
            ? {
                'X-SSL-Client-Verify': 'SUCCESS',
                'X-SSL-Client-S-DN': cfg.mtlsSubjectDn,
              }
            : {}),
        },
        body: JSON.stringify({
          grant_type: 'client_credentials',
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
        }),
        signal: AbortSignal.timeout(10000),
      });
    } catch (err) {
      throw new BadRequestException(
        `تعذر الوصول إلى خادم المنصة الوطنية (${cfg.baseUrl}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!tokenRes.ok) {
      throw new UnauthorizedException(
        `فشل الحصول على رمز OAuth2 من غرفة المقاصة (HTTP ${tokenRes.status})`,
      );
    }
    const tokenData = (await tokenRes.json()) as { access_token?: string };
    if (!tokenData.access_token) {
      throw new UnauthorizedException('استجابة OAuth2 لم تتضمن access_token');
    }

    // Step 2: Dispatch signed FHIR R4 Bundle to standalone Clearinghouse
    const requestPayload = {
      externalBatchId: batch.batchNumber,
      payerCode: input.payerCode.trim(),
      currency: 'LYD',
      fhirBundle: bundle,
    };
    const rawBody = JSON.stringify(requestPayload);
    const payloadSha = sha256Hex(rawBody);
    const timestampIso = new Date().toISOString();
    const signature = cfg.hmacSecret
      ? computePayerWebhookHmac(
          cfg.hmacSecret,
          timestampIso,
          input.requestId,
          payloadSha,
        )
      : '';

    let dispatchRes: Response;
    try {
      dispatchRes = await fetch(`${cfg.baseUrl}/provider/claim-batches`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenData.access_token}`,
          'X-Saraya-Delivery-Id': input.requestId,
          'X-Saraya-Timestamp': timestampIso,
          ...(signature ? { 'X-Saraya-Signature': signature } : {}),
        },
        body: rawBody,
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      throw new BadRequestException(
        `تعذر إرسال الدفعة إلى المنصة الوطنية (${cfg.baseUrl}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!dispatchRes.ok) {
      const errText = await dispatchRes.text().catch(() => '');
      throw new BadRequestException(
        `رفضت غرفة المقاصة استلام الدفعة (HTTP ${dispatchRes.status}): ${errText}`,
      );
    }

    const clearinghouseReceipt = (await dispatchRes.json()) as Record<
      string,
      unknown
    >;

    await this.prisma.$transaction(async (tx) => {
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
    userId: number,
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
          paymentDate: payload.paymentDate,
          decisions: claimDecisions,
        },
      );

    await this.prisma.$transaction(async (tx) => {
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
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
      return {
        ok: true,
        acknowledged: true,
        eventType: 'PREAUTH_DECISION',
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
      const actingUser = await this.prisma.user.findFirst({
        where: { hospitalId: batch.hospitalId, isActive: true },
        orderBy: { id: 'asc' },
        select: { id: true },
      });
      if (!actingUser) {
        throw new BadRequestException(
          `لا يوجد مستخدم نشط داخل المنشأة (${batch.hospitalId}) لتقييد إشعار المقاصة`,
        );
      }

      return this.applyClearinghouseAdjudication(
        batch.hospitalId,
        actingUser.id,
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

    throw new BadRequestException(
      `نوع حدث المقاصة غير مدعوم: ${normalizedEvent || 'UNKNOWN'}`,
    );
  }
}
