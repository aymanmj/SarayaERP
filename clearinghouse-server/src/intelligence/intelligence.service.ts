import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import {
  AppealStatus,
  BatchStatus,
  ClaimEnvelopeStatus,
  FraudAlertStatus,
  FraudRuleType,
  FraudSeverity,
  Prisma,
} from '@prisma/client';
import { AuditChainService } from '../audit/audit-chain.service';
import type { ClearinghouseJwtPayload } from '../auth/auth.types';
import { Money } from '../common/utils/money.util';
import { PrismaService } from '../prisma/prisma.service';
import type {
  RunFraudScanDto,
  UpdateFraudAlertDto,
} from './intelligence.dto';

interface CandidateAlert {
  dedupeKey: string;
  ruleType: FraudRuleType;
  severity: FraudSeverity;
  riskScore: number;
  providerOrgId: number | null;
  payerOrgId: number | null;
  policyId: number | null;
  claimEnvelopeId: number | null;
  batchId: number | null;
  amountAtRisk: string;
  summaryAr: string;
  summaryEn: string;
  evidenceJson: Record<string, unknown>;
}

const TERMINAL_ALERT_STATUSES = new Set<FraudAlertStatus>([
  FraudAlertStatus.CONFIRMED_FRAUD,
  FraudAlertStatus.FALSE_POSITIVE,
  FraudAlertStatus.RESOLVED,
]);

function extractServiceCodes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => (typeof item === 'string' ? item.trim().toUpperCase() : ''))
    .filter(Boolean);
}

function pct(part: number, total: number): number {
  if (total <= 0) return 0;
  return Number(((part / total) * 100).toFixed(2));
}

function makeAlertCode(): string {
  return `FRD-${new Date().getUTCFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
}

@Injectable()
export class IntelligenceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditChain: AuditChainService,
  ) {}

  async runFraudScan(actor: ClearinghouseJwtPayload, dto: RunFraudScanDto = {}) {
    const duplicateWindowDays = dto.duplicateWindowDays ?? 7;
    const outlierMultiplier = dto.outlierMultiplier ?? 3;
    const highValueThresholdDec = Money.decimal(
      dto.highValueThresholdLyd ?? '5000.000',
    );
    const overutilizationWindowDays = dto.overutilizationWindowDays ?? 30;
    const overutilizationClaimThreshold =
      dto.overutilizationClaimThreshold ?? 5;
    const serviceFrequencyThreshold = dto.serviceFrequencyThreshold ?? 3;
    const settlementSlaDays = dto.settlementSlaDays ?? 14;
    const effectiveLookbackDays = Math.max(
      dto.lookbackDays ?? 90,
      duplicateWindowDays,
      overutilizationWindowDays,
    );
    const lookbackFrom = new Date(
      Date.now() - effectiveLookbackDays * 86_400_000,
    );

    const [claims, unsettledBatches] = await Promise.all([
      this.prisma.claimEnvelope.findMany({
        where: {
          createdAt: { gte: lookbackFrom },
        },
        select: {
          id: true,
          claimNumber: true,
          batchId: true,
          providerOrgId: true,
          payerOrgId: true,
          policyId: true,
          icd10Code: true,
          serviceCodes: true,
          claimedAmount: true,
          status: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.claimBatchEnvelope.findMany({
        where: {
          status: BatchStatus.ADJUDICATED,
          settlement: null,
          adjudicatedAt: { not: null },
        },
        select: {
          id: true,
          batchNumber: true,
          providerOrgId: true,
          payerOrgId: true,
          totalApprovedAmount: true,
          adjudicatedAt: true,
        },
      }),
    ]);

    const candidates: CandidateAlert[] = [];
    const nowMs = Date.now();
    const dupWindowMs = duplicateWindowDays * 86_400_000;
    const utilWindowMs = overutilizationWindowDays * 86_400_000;

    // 1) Duplicate claims (same policy + ICD-10 + overlapping service code within window)
    const byPolicyIcd = new Map<string, typeof claims>();
    for (const c of claims) {
      const key = `${c.policyId}:${c.icd10Code.trim().toUpperCase()}`;
      const list = byPolicyIcd.get(key) ?? [];
      list.push(c);
      byPolicyIcd.set(key, list);
    }

    for (const group of byPolicyIcd.values()) {
      for (let i = 0; i < group.length; i++) {
        const a = group[i];
        const aCodes = new Set(extractServiceCodes(a.serviceCodes));
        for (let j = i + 1; j < group.length; j++) {
          const b = group[j];
          const deltaMs = b.createdAt.getTime() - a.createdAt.getTime();
          if (deltaMs > dupWindowMs) break;
          const bCodes = extractServiceCodes(b.serviceCodes);
          const shared = bCodes.filter((code) => aCodes.has(code));
          if (shared.length === 0) continue;

          const riskDec = Money.decimal(b.claimedAmount);
          candidates.push({
            dedupeKey: `DUP:${a.id}:${b.id}`,
            ruleType: FraudRuleType.DUPLICATE_CLAIM,
            severity: riskDec.gte('1000.000')
              ? FraudSeverity.CRITICAL
              : FraudSeverity.HIGH,
            riskScore: 90,
            providerOrgId: b.providerOrgId,
            payerOrgId: b.payerOrgId,
            policyId: b.policyId,
            claimEnvelopeId: b.id,
            batchId: b.batchId,
            amountAtRisk: Money.toDbString(riskDec),
            summaryAr: `اشتباه مطالبة مكررة للمستفيد نفسه (${b.claimNumber} مطابقة لـ ${a.claimNumber})`,
            summaryEn: `Suspected duplicate claim ${b.claimNumber} matching ${a.claimNumber} within ${duplicateWindowDays} days`,
            evidenceJson: {
              earlierClaimId: a.id,
              earlierClaimNumber: a.claimNumber,
              laterClaimId: b.id,
              laterClaimNumber: b.claimNumber,
              icd10Code: b.icd10Code,
              sharedServices: shared,
              daysApart: Number((deltaMs / 86_400_000).toFixed(2)),
            },
          });
        }
      }
    }

    // 2) Financial outliers (high value OR >= multiplier * peer mean for same ICD-10)
    const amountsByIcd = new Map<string, ReturnType<typeof Money.decimal>[]>();
    for (const c of claims) {
      const key = c.icd10Code.trim().toUpperCase();
      const arr = amountsByIcd.get(key) ?? [];
      arr.push(Money.decimal(c.claimedAmount));
      amountsByIcd.set(key, arr);
    }

    for (const c of claims) {
      const amtDec = Money.decimal(c.claimedAmount);
      const icdKey = c.icd10Code.trim().toUpperCase();
      const peers = amountsByIcd.get(icdKey) ?? [];
      let isStatisticalOutlier = false;
      let peerMeanStr: string | null = null;
      if (peers.length >= 2) {
        const peerSum = peers.reduce(
          (acc, v) => acc.plus(v),
          Money.decimal(0),
        );
        const peerMean = peerSum.div(peers.length);
        peerMeanStr = Money.toDbString(peerMean);
        if (
          peerMean.gt(0) &&
          amtDec.gte(peerMean.mul(outlierMultiplier))
        ) {
          isStatisticalOutlier = true;
        }
      }
      const isHighValue = amtDec.gte(highValueThresholdDec);
      if (isStatisticalOutlier || isHighValue) {
        candidates.push({
          dedupeKey: `OUTLIER:${c.id}`,
          ruleType: FraudRuleType.AMOUNT_OUTLIER,
          severity: isHighValue ? FraudSeverity.HIGH : FraudSeverity.MEDIUM,
          riskScore: isHighValue ? 82 : 76,
          providerOrgId: c.providerOrgId,
          payerOrgId: c.payerOrgId,
          policyId: c.policyId,
          claimEnvelopeId: c.id,
          batchId: c.batchId,
          amountAtRisk: Money.toDbString(amtDec),
          summaryAr: `قيمة مالية غير معتادة في المطالبة ${c.claimNumber} (${Money.toDbString(amtDec)} د.ل)`,
          summaryEn: `Unusual financial amount on claim ${c.claimNumber} (${Money.toDbString(amtDec)} LYD)`,
          evidenceJson: {
            claimNumber: c.claimNumber,
            icd10Code: c.icd10Code,
            claimedAmount: Money.toDbString(amtDec),
            peerMean: peerMeanStr,
            peerCount: peers.length,
            outlierMultiplier,
            highValueThresholdLyd: Money.toDbString(highValueThresholdDec),
            reason: isHighValue ? 'HIGH_VALUE_THRESHOLD' : 'PEER_MEAN_OUTLIER',
          },
        });
      }
    }

    // 3) Overutilization & 4) Repeated Service Frequency within window
    const recentClaims = claims.filter(
      (c) => nowMs - c.createdAt.getTime() <= utilWindowMs,
    );
    const claimsByPolicy = new Map<number, typeof claims>();
    const svcByPolicy = new Map<string, typeof claims>();
    for (const c of recentClaims) {
      const pList = claimsByPolicy.get(c.policyId) ?? [];
      pList.push(c);
      claimsByPolicy.set(c.policyId, pList);

      for (const code of extractServiceCodes(c.serviceCodes)) {
        const sKey = `${c.policyId}:${code}`;
        const sList = svcByPolicy.get(sKey) ?? [];
        sList.push(c);
        svcByPolicy.set(sKey, sList);
      }
    }

    const windowBucket = new Date(nowMs).toISOString().slice(0, 10);
    for (const [policyId, pClaims] of claimsByPolicy.entries()) {
      if (pClaims.length >= overutilizationClaimThreshold) {
        const totalRisk = pClaims.reduce(
          (acc, c) => acc.plus(Money.decimal(c.claimedAmount)),
          Money.decimal(0),
        );
        const last = pClaims[pClaims.length - 1];
        candidates.push({
          dedupeKey: `OVERUTIL:${policyId}:${windowBucket}`,
          ruleType: FraudRuleType.OVERUTILIZATION,
          severity: FraudSeverity.HIGH,
          riskScore: 75,
          providerOrgId: last.providerOrgId,
          payerOrgId: last.payerOrgId,
          policyId,
          claimEnvelopeId: last.id,
          batchId: last.batchId,
          amountAtRisk: Money.toDbString(totalRisk),
          summaryAr: `إفراط في استخدام الخدمات: ${pClaims.length} مطالبات خلال ${overutilizationWindowDays} يومًا`,
          summaryEn: `High utilization: ${pClaims.length} claims for policy #${policyId} within ${overutilizationWindowDays} days`,
          evidenceJson: {
            policyId,
            claimCount: pClaims.length,
            windowDays: overutilizationWindowDays,
            claimNumbers: pClaims.slice(-10).map((c) => c.claimNumber),
          },
        });
      }
    }

    for (const [key, sClaims] of svcByPolicy.entries()) {
      if (sClaims.length >= serviceFrequencyThreshold) {
        const [policyIdStr, serviceCode] = key.split(':');
        const policyId = Number(policyIdStr);
        const totalRisk = sClaims.reduce(
          (acc, c) => acc.plus(Money.decimal(c.claimedAmount)),
          Money.decimal(0),
        );
        const last = sClaims[sClaims.length - 1];
        candidates.push({
          dedupeKey: `SVCFREQ:${policyId}:${serviceCode}:${windowBucket}`,
          ruleType: FraudRuleType.SERVICE_FREQUENCY,
          severity:
            sClaims.length >= serviceFrequencyThreshold + 2
              ? FraudSeverity.HIGH
              : FraudSeverity.MEDIUM,
          riskScore: 70,
          providerOrgId: last.providerOrgId,
          payerOrgId: last.payerOrgId,
          policyId,
          claimEnvelopeId: last.id,
          batchId: last.batchId,
          amountAtRisk: Money.toDbString(totalRisk),
          summaryAr: `تكرار مرتفع للخدمة ${serviceCode} (${sClaims.length} مرات خلال ${overutilizationWindowDays} يومًا)`,
          summaryEn: `Repeated service ${serviceCode} (${sClaims.length}x within ${overutilizationWindowDays} days)`,
          evidenceJson: {
            policyId,
            serviceCode,
            occurrences: sClaims.length,
            windowDays: overutilizationWindowDays,
            claimNumbers: sClaims.slice(-10).map((c) => c.claimNumber),
          },
        });
      }
    }

    // 5) Delayed settlements exceeding SLA
    const slaMs = settlementSlaDays * 86_400_000;
    for (const batch of unsettledBatches) {
      if (!batch.adjudicatedAt) continue;
      const ageMs = nowMs - batch.adjudicatedAt.getTime();
      if (ageMs <= slaMs) continue;
      const ageDays = Math.floor(ageMs / 86_400_000);
      const riskDec = Money.decimal(batch.totalApprovedAmount);
      candidates.push({
        dedupeKey: `DELAY:${batch.id}`,
        ruleType: FraudRuleType.SETTLEMENT_DELAY,
        severity: ageDays >= 30 ? FraudSeverity.HIGH : FraudSeverity.MEDIUM,
        riskScore: ageDays >= 30 ? 78 : 65,
        providerOrgId: batch.providerOrgId,
        payerOrgId: batch.payerOrgId,
        policyId: null,
        claimEnvelopeId: null,
        batchId: batch.id,
        amountAtRisk: Money.toDbString(riskDec),
        summaryAr: `تأخر تسوية الدفعة ${batch.batchNumber} (${ageDays} يومًا بدون حوالة بنكية)`,
        summaryEn: `Settlement delayed on batch ${batch.batchNumber} (${ageDays} days unsettled)`,
        evidenceJson: {
          batchNumber: batch.batchNumber,
          ageDays,
          slaDays: settlementSlaDays,
          approvedAmount: Money.toDbString(riskDec),
        },
      });
    }

    const dedupeKeys = candidates.map((c) => c.dedupeKey);
    const existingRows =
      dedupeKeys.length > 0
        ? await this.prisma.fraudAlert.findMany({
            where: { dedupeKey: { in: dedupeKeys } },
            select: { dedupeKey: true },
          })
        : [];
    const existingSet = new Set(existingRows.map((r) => r.dedupeKey));
    const freshCandidates = candidates.filter(
      (c) => !existingSet.has(c.dedupeKey),
    );

    const alertsByRule: Record<string, number> = {};
    for (const c of freshCandidates) {
      alertsByRule[c.ruleType] = (alertsByRule[c.ruleType] ?? 0) + 1;
    }

    await this.prisma.$transaction(async (tx) => {
      if (freshCandidates.length > 0) {
        await tx.fraudAlert.createMany({
          data: freshCandidates.map((c) => ({
            alertCode: makeAlertCode(),
            dedupeKey: c.dedupeKey,
            ruleType: c.ruleType,
            severity: c.severity,
            status: FraudAlertStatus.OPEN,
            riskScore: c.riskScore,
            providerOrgId: c.providerOrgId,
            payerOrgId: c.payerOrgId,
            policyId: c.policyId,
            claimEnvelopeId: c.claimEnvelopeId,
            batchId: c.batchId,
            amountAtRisk: c.amountAtRisk,
            summaryAr: c.summaryAr,
            summaryEn: c.summaryEn,
            evidenceJson: c.evidenceJson as Prisma.InputJsonValue,
          })),
          skipDuplicates: true,
        });
      }

      await this.auditChain.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        action: 'FRAUD_SCAN_EXECUTED',
        entityType: 'FraudAlert',
        entityId: 0,
        details: {
          lookbackDays: effectiveLookbackDays,
          lookbackFrom: lookbackFrom.toISOString(),
          scannedClaims: claims.length,
          scannedBatches: unsettledBatches.length,
          newAlertsCreated: freshCandidates.length,
          existingAlertsMatched: existingSet.size,
          alertsByRule,
        },
      });
    });

    return {
      lookbackDays: effectiveLookbackDays,
      lookbackFrom: lookbackFrom.toISOString(),
      scannedClaims: claims.length,
      scannedBatches: unsettledBatches.length,
      newAlertsCreated: freshCandidates.length,
      existingAlertsMatched: existingSet.size,
      alertsByRule,
    };
  }

  async listFraudAlerts(filters: {
    status?: FraudAlertStatus;
    ruleType?: FraudRuleType;
    severity?: FraudSeverity;
    providerOrgId?: number;
    payerOrgId?: number;
    limit?: number;
  }) {
    const take = Math.min(Math.max(filters.limit ?? 100, 1), 250);
    const alerts = await this.prisma.fraudAlert.findMany({
      where: {
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.ruleType ? { ruleType: filters.ruleType } : {}),
        ...(filters.severity ? { severity: filters.severity } : {}),
        ...(filters.providerOrgId
          ? { providerOrgId: filters.providerOrgId }
          : {}),
        ...(filters.payerOrgId ? { payerOrgId: filters.payerOrgId } : {}),
      },
      include: {
        provider: { select: { id: true, code: true, nameAr: true } },
        payer: { select: { id: true, code: true, nameAr: true } },
      },
      orderBy: [{ riskScore: 'desc' }, { createdAt: 'desc' }],
      take,
    });

    const totalAmountAtRisk = alerts.reduce(
      (acc, a) => acc.plus(Money.decimal(a.amountAtRisk)),
      Money.decimal(0),
    );

    const byStatus: Record<string, number> = {};
    for (const a of alerts) {
      byStatus[a.status] = (byStatus[a.status] ?? 0) + 1;
    }

    return {
      total: alerts.length,
      totalAmountAtRisk: Money.toDbString(totalAmountAtRisk),
      byStatus,
      alerts: alerts.map((a) => ({
        ...a,
        amountAtRisk: Money.toDbString(a.amountAtRisk),
      })),
    };
  }

  async updateFraudAlert(
    actor: ClearinghouseJwtPayload,
    alertId: number,
    dto: UpdateFraudAlertDto,
  ) {
    const existing = await this.prisma.fraudAlert.findUnique({
      where: { id: alertId },
    });
    if (!existing) {
      throw new NotFoundException(`Fraud alert #${alertId} not found`);
    }

    if (
      TERMINAL_ALERT_STATUSES.has(dto.status) &&
      (!dto.resolutionNotes || !dto.resolutionNotes.trim())
    ) {
      throw new BadRequestException(
        'resolutionNotes is required when closing or confirming a fraud alert — ملاحظات القرار مطلوبة عند إغلاق أو تأكيد حالة الاشتباه',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.fraudAlert.update({
        where: { id: alertId },
        data: {
          status: dto.status,
          resolutionNotes:
            dto.resolutionNotes !== undefined
              ? dto.resolutionNotes.trim()
              : existing.resolutionNotes,
          assignedToUserId: dto.assignedToUserId ?? existing.assignedToUserId,
          reviewedAt: new Date(),
        },
      });

      await this.auditChain.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId: updated.providerOrgId,
        payerOrgId: updated.payerOrgId,
        action: 'FRAUD_ALERT_REVIEWED',
        entityType: 'FraudAlert',
        entityId: updated.id,
        details: {
          alertCode: updated.alertCode,
          previousStatus: existing.status,
          newStatus: updated.status,
          resolutionNotes: updated.resolutionNotes,
        },
      });

      return {
        ...updated,
        amountAtRisk: Money.toDbString(updated.amountAtRisk),
      };
    });
  }

  async getNationalIntelligenceDashboard(settlementSlaDays = 14) {
    const [
      providers,
      payers,
      claims,
      preAuths,
      appeals,
      batches,
      settlements,
      alerts,
    ] = await Promise.all([
      this.prisma.providerOrganization.findMany({
        select: { id: true, code: true, nameAr: true, hisVendor: true },
        orderBy: { code: 'asc' },
      }),
      this.prisma.payerOrganization.findMany({
        select: { id: true, code: true, nameAr: true, payerType: true },
        orderBy: { code: 'asc' },
      }),
      this.prisma.claimEnvelope.findMany({
        select: {
          id: true,
          providerOrgId: true,
          payerOrgId: true,
          status: true,
          denialCode: true,
          claimedAmount: true,
          approvedAmount: true,
        },
      }),
      this.prisma.preAuthCase.findMany({
        select: {
          id: true,
          payerOrgId: true,
          status: true,
          createdAt: true,
          decidedAt: true,
        },
      }),
      this.prisma.claimAppeal.findMany({
        select: {
          id: true,
          status: true,
        },
      }),
      this.prisma.claimBatchEnvelope.findMany({
        select: {
          id: true,
          batchNumber: true,
          providerOrgId: true,
          payerOrgId: true,
          status: true,
          totalApprovedAmount: true,
          adjudicatedAt: true,
          settlement: {
            select: {
              id: true,
              valueDate: true,
              netPayableAmount: true,
            },
          },
        },
      }),
      this.prisma.settlementDisbursement.findMany({
        select: {
          payerOrgId: true,
          netPayableAmount: true,
          valueDate: true,
        },
      }),
      this.prisma.fraudAlert.findMany({
        include: {
          provider: { select: { code: true, nameAr: true } },
          payer: { select: { code: true, nameAr: true } },
        },
        orderBy: [{ riskScore: 'desc' }, { createdAt: 'desc' }],
      }),
    ]);

    const approvedClaims = claims.filter(
      (c) =>
        c.status === ClaimEnvelopeStatus.APPROVED ||
        c.status === ClaimEnvelopeStatus.PARTIALLY_APPROVED,
    );
    const rejectedClaims = claims.filter(
      (c) => c.status === ClaimEnvelopeStatus.REJECTED,
    );
    const decidedAppeals = appeals.filter(
      (a) =>
        a.status === AppealStatus.APPROVED ||
        a.status === AppealStatus.PARTIALLY_APPROVED ||
        a.status === AppealStatus.REJECTED,
    );
    const overturnedAppeals = decidedAppeals.filter(
      (a) =>
        a.status === AppealStatus.APPROVED ||
        a.status === AppealStatus.PARTIALLY_APPROVED,
    );

    const decidedPreAuths = preAuths.filter((p) => p.decidedAt !== null);
    const avgPreAuthTurnaroundMinutes =
      decidedPreAuths.length > 0
        ? Math.round(
            decidedPreAuths.reduce(
              (sum, p) =>
                sum + (p.decidedAt!.getTime() - p.createdAt.getTime()) / 60_000,
              0,
            ) / decidedPreAuths.length,
          )
        : 0;

    // Denial analytics
    const denialMap = new Map<
      string,
      { count: number; amount: ReturnType<typeof Money.decimal> }
    >();
    for (const c of rejectedClaims) {
      const code = c.denialCode?.trim() || 'UNSPECIFIED';
      const cur = denialMap.get(code) ?? {
        count: 0,
        amount: Money.decimal(0),
      };
      cur.count += 1;
      cur.amount = cur.amount.plus(Money.decimal(c.claimedAmount));
      denialMap.set(code, cur);
    }
    const denialAnalytics = Array.from(denialMap.entries())
      .map(([denialCode, data]) => ({
        denialCode,
        count: data.count,
        rejectedAmount: Money.toDbString(data.amount),
        sharePct: pct(data.count, rejectedClaims.length),
      }))
      .sort((a, b) => b.count - a.count);

    // Settlement aging & SLA
    const nowMs = Date.now();
    const buckets = {
      '0_7_DAYS': { count: 0, amount: Money.decimal(0) },
      '8_14_DAYS': { count: 0, amount: Money.decimal(0) },
      '15_30_DAYS': { count: 0, amount: Money.decimal(0) },
      OVER_30_DAYS: { count: 0, amount: Money.decimal(0) },
    };
    const delayedBatches: Array<{
      batchId: number;
      batchNumber: string;
      payerOrgId: number;
      providerOrgId: number;
      ageDays: number;
      approvedAmount: string;
    }> = [];
    let totalUnsettledAmount = Money.decimal(0);
    let slaCompliantCount = 0;

    const adjudicatedOrSettled = batches.filter((b) => b.adjudicatedAt !== null);
    for (const b of adjudicatedOrSettled) {
      if (b.settlement) {
        const settleDays =
          (b.settlement.valueDate.getTime() - b.adjudicatedAt!.getTime()) /
          86_400_000;
        if (settleDays <= settlementSlaDays) slaCompliantCount += 1;
        continue;
      }
      const ageDays = Math.max(
        0,
        Math.floor((nowMs - b.adjudicatedAt!.getTime()) / 86_400_000),
      );
      const amtDec = Money.decimal(b.totalApprovedAmount);
      totalUnsettledAmount = totalUnsettledAmount.plus(amtDec);
      if (ageDays <= 7) {
        buckets['0_7_DAYS'].count += 1;
        buckets['0_7_DAYS'].amount = buckets['0_7_DAYS'].amount.plus(amtDec);
      } else if (ageDays <= 14) {
        buckets['8_14_DAYS'].count += 1;
        buckets['8_14_DAYS'].amount = buckets['8_14_DAYS'].amount.plus(amtDec);
      } else if (ageDays <= 30) {
        buckets['15_30_DAYS'].count += 1;
        buckets['15_30_DAYS'].amount =
          buckets['15_30_DAYS'].amount.plus(amtDec);
      } else {
        buckets.OVER_30_DAYS.count += 1;
        buckets.OVER_30_DAYS.amount = buckets.OVER_30_DAYS.amount.plus(amtDec);
      }
      if (ageDays <= settlementSlaDays) {
        slaCompliantCount += 1;
      } else {
        delayedBatches.push({
          batchId: b.id,
          batchNumber: b.batchNumber,
          payerOrgId: b.payerOrgId,
          providerOrgId: b.providerOrgId,
          ageDays,
          approvedAmount: Money.toDbString(amtDec),
        });
      }
    }

    // Provider scorecards
    const providerScorecards = providers.map((p) => {
      const pClaims = claims.filter((c) => c.providerOrgId === p.id);
      const pApproved = pClaims.filter(
        (c) =>
          c.status === ClaimEnvelopeStatus.APPROVED ||
          c.status === ClaimEnvelopeStatus.PARTIALLY_APPROVED,
      );
      const pRejected = pClaims.filter(
        (c) => c.status === ClaimEnvelopeStatus.REJECTED,
      );
      const pAlerts = alerts.filter((a) => a.providerOrgId === p.id);
      return {
        providerId: p.id,
        code: p.code,
        nameAr: p.nameAr,
        hisVendor: p.hisVendor,
        submittedCount: pClaims.length,
        approvedCount: pApproved.length,
        rejectedCount: pRejected.length,
        approvalRatePct: pct(pApproved.length, pClaims.length),
        rejectionRatePct: pct(pRejected.length, pClaims.length),
        submittedAmount: Money.toDbString(
          pClaims.reduce(
            (acc, c) => acc.plus(Money.decimal(c.claimedAmount)),
            Money.decimal(0),
          ),
        ),
        approvedAmount: Money.toDbString(
          pApproved.reduce(
            (acc, c) => acc.plus(Money.decimal(c.approvedAmount ?? 0)),
            Money.decimal(0),
          ),
        ),
        rejectedAmount: Money.toDbString(
          pRejected.reduce(
            (acc, c) => acc.plus(Money.decimal(c.claimedAmount)),
            Money.decimal(0),
          ),
        ),
        openFraudAlerts: pAlerts.filter(
          (a) =>
            a.status === FraudAlertStatus.OPEN ||
            a.status === FraudAlertStatus.UNDER_INVESTIGATION,
        ).length,
        confirmedFraudAlerts: pAlerts.filter(
          (a) => a.status === FraudAlertStatus.CONFIRMED_FRAUD,
        ).length,
      };
    });

    // Payer scorecards
    const payerScorecards = payers.map((p) => {
      const pPre = preAuths.filter((x) => x.payerOrgId === p.id);
      const pPreDecided = pPre.filter((x) => x.decidedAt !== null);
      const pClaims = claims.filter((c) => c.payerOrgId === p.id);
      const pApproved = pClaims.filter(
        (c) =>
          c.status === ClaimEnvelopeStatus.APPROVED ||
          c.status === ClaimEnvelopeStatus.PARTIALLY_APPROVED,
      );
      const pRejected = pClaims.filter(
        (c) => c.status === ClaimEnvelopeStatus.REJECTED,
      );
      const pSettled = settlements.filter((s) => s.payerOrgId === p.id);
      const pDelayed = delayedBatches.filter((b) => b.payerOrgId === p.id);
      return {
        payerId: p.id,
        code: p.code,
        nameAr: p.nameAr,
        payerType: p.payerType,
        preAuthTotal: pPre.length,
        preAuthApprovedCount: pPre.filter(
          (x) =>
            x.status === 'APPROVED' || x.status === 'PARTIALLY_APPROVED',
        ).length,
        avgPreAuthTurnaroundMinutes:
          pPreDecided.length > 0
            ? Math.round(
                pPreDecided.reduce(
                  (sum, x) =>
                    sum +
                    (x.decidedAt!.getTime() - x.createdAt.getTime()) / 60_000,
                  0,
                ) / pPreDecided.length,
              )
            : 0,
        claimSubmittedCount: pClaims.length,
        approvalRatePct: pct(pApproved.length, pClaims.length),
        rejectionRatePct: pct(pRejected.length, pClaims.length),
        settledAmount: Money.toDbString(
          pSettled.reduce(
            (acc, s) => acc.plus(Money.decimal(s.netPayableAmount)),
            Money.decimal(0),
          ),
        ),
        delayedBatchCount: pDelayed.length,
      };
    });

    const fraudByStatus: Record<string, number> = {};
    let totalAmountAtRisk = Money.decimal(0);
    let confirmedFraudAmount = Money.decimal(0);
    for (const a of alerts) {
      fraudByStatus[a.status] = (fraudByStatus[a.status] ?? 0) + 1;
      if (
        a.status === FraudAlertStatus.OPEN ||
        a.status === FraudAlertStatus.UNDER_INVESTIGATION
      ) {
        totalAmountAtRisk = totalAmountAtRisk.plus(
          Money.decimal(a.amountAtRisk),
        );
      }
      if (a.status === FraudAlertStatus.CONFIRMED_FRAUD) {
        confirmedFraudAmount = confirmedFraudAmount.plus(
          Money.decimal(a.amountAtRisk),
        );
      }
    }

    return {
      generatedAt: new Date().toISOString(),
      qualityMetrics: {
        firstPassApprovalRatePct: pct(approvedClaims.length, claims.length),
        rejectionRatePct: pct(rejectedClaims.length, claims.length),
        appealOverturnRatePct: pct(
          overturnedAppeals.length,
          decidedAppeals.length,
        ),
        avgPreAuthTurnaroundMinutes,
        settlementSlaCompliancePct: pct(
          slaCompliantCount,
          adjudicatedOrSettled.length,
        ),
      },
      denialAnalytics,
      providerScorecards,
      payerScorecards,
      settlementAging: {
        slaDays: settlementSlaDays,
        totalUnsettledCount:
          buckets['0_7_DAYS'].count +
          buckets['8_14_DAYS'].count +
          buckets['15_30_DAYS'].count +
          buckets.OVER_30_DAYS.count,
        totalUnsettledAmount: Money.toDbString(totalUnsettledAmount),
        buckets: {
          '0_7_DAYS': {
            count: buckets['0_7_DAYS'].count,
            amount: Money.toDbString(buckets['0_7_DAYS'].amount),
          },
          '8_14_DAYS': {
            count: buckets['8_14_DAYS'].count,
            amount: Money.toDbString(buckets['8_14_DAYS'].amount),
          },
          '15_30_DAYS': {
            count: buckets['15_30_DAYS'].count,
            amount: Money.toDbString(buckets['15_30_DAYS'].amount),
          },
          OVER_30_DAYS: {
            count: buckets.OVER_30_DAYS.count,
            amount: Money.toDbString(buckets.OVER_30_DAYS.amount),
          },
        },
        delayedBatches,
      },
      fraudSummary: {
        totalAlerts: alerts.length,
        byStatus: fraudByStatus,
        totalAmountAtRisk: Money.toDbString(totalAmountAtRisk),
        confirmedFraudAmount: Money.toDbString(confirmedFraudAmount),
        recentAlerts: alerts.slice(0, 10).map((a) => ({
          id: a.id,
          alertCode: a.alertCode,
          ruleType: a.ruleType,
          severity: a.severity,
          status: a.status,
          riskScore: a.riskScore,
          amountAtRisk: Money.toDbString(a.amountAtRisk),
          summaryAr: a.summaryAr,
          providerNameAr: a.provider?.nameAr ?? null,
          payerNameAr: a.payer?.nameAr ?? null,
          createdAt: a.createdAt,
        })),
      },
    };
  }
}
