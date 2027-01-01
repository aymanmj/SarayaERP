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
