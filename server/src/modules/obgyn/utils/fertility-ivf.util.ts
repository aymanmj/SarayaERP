import { createHash } from 'node:crypto';

export type OhssRiskLevel = 'LOW' | 'MODERATE' | 'HIGH';
export type CryoWitnessAction = 'FREEZE' | 'THAW' | 'DISCARD' | 'RENEW';
export type CryoExpiryStatus = 'EXPIRED' | 'EXPIRING_SOON' | 'ACTIVE' | 'UNSET';

export interface IvfKpiInput {
  eggsRetrieved?: number | null;
  eggsMatureMII?: number | null;
  eggsInjected?: number | null;
  eggsFertilized2PN?: number | null;
  embryosDay5?: number | null;
}

export interface IvfCycleKpis {
  maturationRatePct: number | null;
  fertilizationRatePct: number | null;
  blastulationRatePct: number | null;
}

export interface OhssRiskEvaluation {
  riskLevel: OhssRiskLevel;
  recommendationAr: string;
}

export interface CryoWitnessHashInput {
  hospitalId: number;
  itemId: number;
  action: CryoWitnessAction;
  patientId: number;
  canisterId: number;
  performerUserId: number;
  witnessUserId: number;
  timestampIso: string;
}

export interface CryoExpiryInfo {
  status: CryoExpiryStatus;
  daysRemaining: number | null;
}

function safePercent(num?: number | null, den?: number | null): number | null {
  if (
    num == null ||
    den == null ||
    !Number.isFinite(num) ||
    !Number.isFinite(den) ||
    den <= 0 ||
    num < 0
  ) {
    return null;
  }
  return Number(((num / den) * 100).toFixed(1));
}

/**
 * ESHRE Vienna Consensus IVF laboratory KPIs.
 */
export function computeIvfCycleKpis(input: IvfKpiInput): IvfCycleKpis {
  return {
    maturationRatePct: safePercent(input.eggsMatureMII, input.eggsRetrieved),
    fertilizationRatePct: safePercent(
      input.eggsFertilized2PN,
      input.eggsInjected,
    ),
    blastulationRatePct: safePercent(
      input.embryosDay5,
      input.eggsFertilized2PN,
    ),
  };
}

/**
 * Stratifies Ovarian Hyperstimulation Syndrome (OHSS) risk from OPU oocyte count & peak E2 (pg/mL).
 */
export function evaluateOhssRisk(input: {
  eggsRetrieved?: number | null;
  peakE2PgMl?: number | null;
}): OhssRiskEvaluation {
  const eggs = input.eggsRetrieved ?? 0;
  const e2 = input.peakE2PgMl ?? 0;

  if (eggs >= 15 || e2 >= 3500) {
    return {
      riskLevel: 'HIGH',
      recommendationAr:
        'خطر فرط تنشيط المبيض (OHSS) مرتفع — يُوصى باستراتيجية التجميد الكلي (Freeze-All) وتجنّب HCG واستخدام GnRH Agonist Trigger.',
    };
  }
  if (eggs >= 12 || e2 >= 2500) {
    return {
      riskLevel: 'MODERATE',
      recommendationAr:
        'خطر فرط تنشيط المبيض متوسط — يُنصح بمراقبة السوائل وقياس E2 ومناقشة خيار التجميد الكلي.',
    };
  }
  return {
    riskLevel: 'LOW',
    recommendationAr: 'خطر فرط تنشيط المبيض منخفض ضمن المعدلات الآمنة.',
  };
}

/**
 * Deterministic SHA-256 dual-witness custody digest for CryoBank operations.
 */
export function computeCryoWitnessHash(input: CryoWitnessHashInput): string {
  const canonical = JSON.stringify({
    hospitalId: input.hospitalId,
    itemId: input.itemId,
    action: input.action,
    patientId: input.patientId,
    canisterId: input.canisterId,
    performerUserId: input.performerUserId,
    witnessUserId: input.witnessUserId,
    timestampIso: input.timestampIso,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Evaluates annual cryopreservation storage expiry window.
 */
export function evaluateCryoExpiryStatus(
  storageExpiresAt?: Date | string | null,
  now: Date = new Date(),
): CryoExpiryInfo {
  if (!storageExpiresAt) {
    return { status: 'UNSET', daysRemaining: null };
  }
  const expMs = new Date(storageExpiresAt).getTime();
  if (!Number.isFinite(expMs)) {
    return { status: 'UNSET', daysRemaining: null };
  }
  const daysRemaining = Math.floor(
    (expMs - now.getTime()) / (1000 * 60 * 60 * 24),
  );
  if (daysRemaining < 0) {
    return { status: 'EXPIRED', daysRemaining };
  }
  if (daysRemaining <= 30) {
    return { status: 'EXPIRING_SOON', daysRemaining };
  }
  return { status: 'ACTIVE', daysRemaining };
}

export interface FollicleMonitoringEntry {
  day?: number | null;
  date?: string | null;
  e2PgMl?: number | null;
  lhIuL?: number | null;
  p4NgMl?: number | null;
  endometrialMm?: number | null;
  rightFolliclesMm?: number[] | null;
  leftFolliclesMm?: number[] | null;
}

/**
 * Extracts peak E2 (pg/mL) from either `{ peakE2PgMl }` or daily `{ entries: [...] }`.
 */
export function extractPeakE2FromFollicleLog(
  follicleMonitoringJson: unknown,
): number | null {
  if (!follicleMonitoringJson || typeof follicleMonitoringJson !== 'object') {
    return null;
  }
  const obj = follicleMonitoringJson as {
    peakE2PgMl?: unknown;
    entries?: unknown;
  };
  let peak: number | null =
    typeof obj.peakE2PgMl === 'number' && Number.isFinite(obj.peakE2PgMl)
      ? obj.peakE2PgMl
      : null;

  if (Array.isArray(obj.entries)) {
    for (const raw of obj.entries) {
      if (raw && typeof raw === 'object') {
        const e2 = (raw as { e2PgMl?: unknown }).e2PgMl;
        if (typeof e2 === 'number' && Number.isFinite(e2)) {
          peak = peak === null ? e2 : Math.max(peak, e2);
        }
      }
    }
  }
  return peak;
}

export interface InstitutionalLabKpiSummary {
  totalCycles: number;
  avgMaturationRatePct: number | null;
  avgFertilizationRatePct: number | null;
  avgBlastulationRatePct: number | null;
  clinicalPregnancyRatePct: number | null;
  freezeAllRatePct: number | null;
  highOhssCount: number;
  benchmarks: {
    maturationMet: boolean | null;
    fertilizationMet: boolean | null;
    blastulationMet: boolean | null;
  };
}

/**
 * Aggregates institutional ESHRE Vienna Consensus KPIs across all IVF cycles.
 */
export function aggregateLabKpis(
  cycles: Array<{
    eggsRetrieved?: number | null;
    eggsMatureMII?: number | null;
    eggsInjected?: number | null;
    eggsFertilized2PN?: number | null;
    embryosDay5?: number | null;
    embryosTransferred?: number | null;
    embryosFrozen?: number | null;
    pregnancyResult?: string;
    clinicalPregnancyConfirmed?: boolean | null;
    ohssRiskLevel?: string | null;
  }>,
): InstitutionalLabKpiSummary {
  let sumRet = 0;
  let sumMat = 0;
  let sumInj = 0;
  let sumFert = 0;
  let sumD5 = 0;
  let eligibleFert = 0;
  let transferCycles = 0;
  let clinicalPreg = 0;
  let freezeAllCount = 0;
  let completedDispositions = 0;
  let highOhssCount = 0;

  for (const c of cycles) {
    if (
      c.eggsRetrieved != null &&
      c.eggsRetrieved > 0 &&
      c.eggsMatureMII != null
    ) {
      sumRet += c.eggsRetrieved;
      sumMat += c.eggsMatureMII;
    }
    if (
      c.eggsInjected != null &&
      c.eggsInjected > 0 &&
      c.eggsFertilized2PN != null
    ) {
      sumInj += c.eggsInjected;
      sumFert += c.eggsFertilized2PN;
    }
    if (
      c.eggsFertilized2PN != null &&
      c.eggsFertilized2PN > 0 &&
      c.embryosDay5 != null
    ) {
      sumD5 += c.embryosDay5;
      eligibleFert += c.eggsFertilized2PN;
    }
    if (
      c.embryosTransferred != null &&
      c.embryosFrozen != null &&
      (c.embryosTransferred > 0 || c.embryosFrozen > 0)
    ) {
      completedDispositions++;
      if (c.embryosTransferred === 0) freezeAllCount++;
    } else if ((c.embryosTransferred ?? 0) > 0) completedDispositions++;
    if (
      (c.embryosTransferred ?? 0) > 0 &&
      (c.clinicalPregnancyConfirmed === true ||
        (c.pregnancyResult !== 'PENDING' &&
          c.clinicalPregnancyConfirmed === false))
    ) {
      transferCycles++;
      if (c.clinicalPregnancyConfirmed) clinicalPreg++;
    }
    if (c.ohssRiskLevel === 'HIGH') {
      highOhssCount += 1;
    }
  }

  const avgMaturationRatePct = safePercent(sumMat, sumRet);
  const avgFertilizationRatePct = safePercent(sumFert, sumInj);
  const avgBlastulationRatePct = safePercent(sumD5, eligibleFert);
  const clinicalPregnancyRatePct = safePercent(clinicalPreg, transferCycles);
  const freezeAllRatePct = safePercent(freezeAllCount, completedDispositions);

  return {
    totalCycles: cycles.length,
    avgMaturationRatePct,
    avgFertilizationRatePct,
    avgBlastulationRatePct,
    clinicalPregnancyRatePct,
    freezeAllRatePct,
    highOhssCount,
    benchmarks: {
      maturationMet:
        avgMaturationRatePct !== null ? avgMaturationRatePct >= 75 : null,
      fertilizationMet:
        avgFertilizationRatePct !== null ? avgFertilizationRatePct >= 65 : null,
      blastulationMet:
        avgBlastulationRatePct !== null ? avgBlastulationRatePct >= 40 : null,
    },
  };
}
