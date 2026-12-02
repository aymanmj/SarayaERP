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
      baseUrl: (
        process.env.CLEARINGHOUSE_BASE_URL || 'http://localhost:4100/api/v1'
      ).replace(/\/+$/, ''),
      clientId: process.env.CLEARINGHOUSE_CLIENT_ID || 'saraya-hosp-01-client',
      clientSecret: process.env.CLEARINGHOUSE_CLIENT_SECRET || '',
      hmacSecret:
        process.env.CLEARINGHOUSE_HMAC_SECRET ||
        'saraya_clearinghouse_fallback_hmac_2026',
      mtlsSubjectDn: process.env.CLEARINGHOUSE_MTLS_SUBJECT_DN || '',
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
    if (!cfg.clientSecret) {
      throw new BadRequestException(
        'إعدادات عميل المقاصة الوطنية (CLEARINGHOUSE_CLIENT_SECRET) غير مضبوطة',
      );
    }

    const { batch, bundle } = await this.buildCompliantFhirBatchBundle(
      hospitalId,
      batchId,
    );

    // Step 1: OAuth2 client_credentials exchange with standalone Clearinghouse
    const tokenRes = await fetch(`${cfg.baseUrl}/oauth/token`, {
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
    });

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
    const signature = computePayerWebhookHmac(
      cfg.hmacSecret,
      timestampIso,
      input.requestId,
      payloadSha,
    );

    const dispatchRes = await fetch(`${cfg.baseUrl}/provider/claim-batches`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenData.access_token}`,
        'X-Saraya-Delivery-Id': input.requestId,
        'X-Saraya-Timestamp': timestampIso,
        'X-Saraya-Signature': signature,
      },
      body: rawBody,
    });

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

  async ingestClearinghouseAdjudicationCallback(
    hospitalId: number,
    userId: number,
    headers: ClearinghouseCallbackHeaders,
    payload: ClearinghouseAdjudicationCallbackPayload,
  ) {
    const cfg = this.getConfig();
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

    const claimDecisions = payload.decisions.map((dec) => {
      const matched = batch.claims.find(
        (c) => c.claimNumber === dec.externalClaimId.trim(),
      );
      if (!matched) {
        throw new BadRequestException(
          `المطالبة (${dec.externalClaimId}) غير موجودة داخل الدفعة`,
        );
      }
      return {
        claimId: matched.id,
        approvedAmount:
          dec.status === 'REJECTED' ? '0.000' : dec.approvedAmount,
        denialCode: dec.denialCode,
        denialReason: dec.status === 'REJECTED' ? dec.reason : undefined,
        adjustmentReason: dec.status !== 'REJECTED' ? dec.reason : undefined,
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
        action: 'INGEST_CLEARINGHOUSE_ADJUDICATION_CALLBACK',
        details: {
          batchNumber: batch.batchNumber,
          deliveryId: headers.deliveryId,
          clearinghouseBatchNumber: payload.batchNumber ?? null,
        },
      });
    });

    return {
      verified: true,
      adjudication,
    };
  }
}
