// src/commission/doctor-commission.util.ts
import { ChargeSource, CommissionBasisMode, ServiceType } from '@prisma/client';
import { Money, type MoneyValue } from '../common/utils/money.util';
import {
  computeInvoiceSettlementSummary,
  type ComputeInvoiceSettlementInput,
} from '../billing/invoice-settlement-summary.util';

export interface DoctorCommissionInvoiceAdjustmentInput {
  chargeId: number;
  status?: string | null;
  delta?: MoneyValue;
  insuranceDelta?: MoneyValue;
}

export interface DoctorCommissionInvoiceInput
  extends ComputeInvoiceSettlementInput {
  id: number;
  chargesTotal?: MoneyValue;
  adjustments?: DoctorCommissionInvoiceAdjustmentInput[];
}

export interface DoctorCommissionChargeInput {
  id: number;
  sourceType: ChargeSource;
  sourceId: number | null;
  totalAmount: MoneyValue;
  serviceType: ServiceType;
  serviceName?: string | null;
  invoice: DoctorCommissionInvoiceInput;
}

export interface DoctorCommissionSurgeryEntryInput {
  id: number;
  surgeryCaseId: number;
  surgeryName?: string | null;
  commissionAmount: MoneyValue;
}

export interface DoctorCommissionBreakdownLine {
  sourceKind: 'CHARGE' | 'SURGERY_TEAM';
  chargeId: number | null;
  surgeryTeamId: number | null;
  invoiceId: number | null;
  serviceType: ServiceType | null;
  description: string;
  grossAmount: string;
  eligibleAmount: string;
  commissionRate: string;
  commissionAmount: string;
}

export interface DoctorCommissionBreakdownResult {
  basisMode: CommissionBasisMode;
  grossBilled: string;
  refundsAndAdjustments: string;
  eligibleRevenue: string;
  totalCommission: string;
  lines: DoctorCommissionBreakdownLine[];
}

export interface ComputeDoctorCommissionInput {
  basisMode: CommissionBasisMode;
  charges: DoctorCommissionChargeInput[];
  surgeryTeamEntries: DoctorCommissionSurgeryEntryInput[];
  rateByServiceType: Partial<Record<ServiceType, number | string>>;
  fallbackConsultationRate?: number | string;
  userFractionRate?: MoneyValue;
  excludedChargeIds?: Set<number>;
  excludedSurgeryTeamIds?: Set<number>;
}

function clampZero(val: ReturnType<typeof Money.decimal>) {
  return val.isNegative() ? Money.decimal(0) : val;
}

export function computeDoctorCommissionBreakdown(
  input: ComputeDoctorCommissionInput,
): DoctorCommissionBreakdownResult {
  const excludedChargeIds = input.excludedChargeIds ?? new Set<number>();
  const excludedSurgeryTeamIds =
    input.excludedSurgeryTeamIds ?? new Set<number>();

  const includedSurgeries = input.surgeryTeamEntries.filter(
    (s) => !excludedSurgeryTeamIds.has(s.id),
  );
  const coveredSurgeryCaseIds = new Set(
    includedSurgeries.map((s) => s.surgeryCaseId),
  );
  // Also prevent double-counting surgery charges for cases whose SurgeryTeam row is already settled
  for (const s of input.surgeryTeamEntries) {
    coveredSurgeryCaseIds.add(s.surgeryCaseId);
  }

  let grossBilledDec = Money.decimal(0);
  let refundsAndAdjustmentsDec = Money.decimal(0);
  let eligibleRevenueDec = Money.decimal(0);
  let totalCommissionDec = Money.decimal(0);
  const lines: DoctorCommissionBreakdownLine[] = [];

  const fallbackPct = Money.decimal(input.fallbackConsultationRate ?? 0);
  const userFrac = Money.decimal(input.userFractionRate ?? 0);

  // Cache invoice settlement summaries & adjusted denominators per invoice ID
  const invoiceSummaryCache = new Map<
    number,
    {
      basisPool: ReturnType<typeof Money.decimal>;
      denominator: ReturnType<typeof Money.decimal>;
      refundAndAdjDelta: ReturnType<typeof Money.decimal>;
    }
  >();

  const getInvoiceStats = (inv: DoctorCommissionInvoiceInput) => {
    const cached = invoiceSummaryCache.get(inv.id);
    if (cached) return cached;

    const summary = computeInvoiceSettlementSummary(inv);
    let basisPool = Money.decimal(summary.effectiveNetTotal);
    if (input.basisMode === CommissionBasisMode.COLLECTED_CASH_ONLY) {
      basisPool = clampZero(Money.decimal(summary.patientNetPaid));
    } else if (input.basisMode === CommissionBasisMode.COLLECTED_TOTAL) {
      basisPool = clampZero(Money.decimal(summary.totalCollected));
    }

    const effectiveNet = Money.decimal(summary.effectiveNetTotal);
    const grossInv = Money.decimal(summary.grossTotal);
    const rawDenom =
      inv.chargesTotal !== undefined && Money.decimal(inv.chargesTotal).gt(0)
        ? Money.decimal(inv.chargesTotal)
        : effectiveNet.gt(0)
          ? effectiveNet
          : grossInv;

    const refundAndAdj = clampZero(
      Money.decimal(summary.patientRefunded).plus(
        clampZero(Money.decimal(summary.adjustmentTotal).negated()),
      ),
    );

    const computed = {
      basisPool: clampZero(basisPool),
      denominator: clampZero(rawDenom),
      refundAndAdjDelta: refundAndAdj,
    };
    invoiceSummaryCache.set(inv.id, computed);
    return computed;
  };

  for (const ch of input.charges) {
    if (excludedChargeIds.has(ch.id)) continue;
    if (ch.invoice.status === 'CANCELLED') continue;
    if (
      ch.sourceType === ChargeSource.SURGERY &&
      ch.sourceId !== null &&
      coveredSurgeryCaseIds.has(ch.sourceId)
    ) {
      continue;
    }

    const rawChargeDec = clampZero(Money.roundDecimal(ch.totalAmount, 3));
    if (rawChargeDec.lte(0)) continue;

    // Apply posted InvoiceAdjustment lines targeting this specific charge
    const postedChargeAdj = (ch.invoice.adjustments ?? []).filter(
      (adj) =>
        adj.chargeId === ch.id &&
        (adj.status === undefined ||
          adj.status === null ||
          adj.status === 'POSTED'),
    );
    const chargeAdjDelta = Money.sumDecimal(
      ...postedChargeAdj.map((a) =>
        Money.sumDecimal(a.delta ?? 0, a.insuranceDelta ?? 0),
      ),
    );
    const adjustedChargeDec = clampZero(
      Money.roundDecimal(rawChargeDec.plus(chargeAdjDelta), 3),
    );
    const chargeNegativeAdj = clampZero(
      Money.roundDecimal(rawChargeDec.minus(adjustedChargeDec), 3),
    );

    const invStats = getInvoiceStats(ch.invoice);
    let eligibleDec: ReturnType<typeof Money.decimal>;

    if (input.basisMode === CommissionBasisMode.BILLED_ISSUED) {
      // Proportional discount share if invoice net < invoice chargesTotal, otherwise exact adjusted charge
      const invNet = invStats.basisPool;
      if (
        invStats.denominator.gt(0) &&
        invNet.lt(invStats.denominator) &&
        postedChargeAdj.length === 0
      ) {
        eligibleDec = Money.roundDecimal(
          adjustedChargeDec.mul(invNet).div(invStats.denominator),
          3,
        );
      } else {
        eligibleDec = adjustedChargeDec;
      }
      if (eligibleDec.gt(adjustedChargeDec)) eligibleDec = adjustedChargeDec;
    } else {
      // COLLECTED_CASH_ONLY / COLLECTED_TOTAL: prorate invoice collected pool proportionally to charge
      if (invStats.denominator.gt(0) && invStats.basisPool.gt(0)) {
        const share = Money.roundDecimal(
          rawChargeDec.mul(invStats.basisPool).div(invStats.denominator),
          3,
        );
        eligibleDec = share.gt(adjustedChargeDec) ? adjustedChargeDec : share;
      } else {
        eligibleDec = Money.decimal(0);
      }
    }

    const effectiveNegativeDelta =
      input.basisMode === CommissionBasisMode.BILLED_ISSUED
        ? chargeNegativeAdj
        : clampZero(Money.roundDecimal(rawChargeDec.minus(eligibleDec), 3));

    // Rate resolution: service-specific rule -> fallback consultation rule -> legacy user fraction
    const specificRate = Money.decimal(
      input.rateByServiceType[ch.serviceType] ?? 0,
    );
    let ratePct = specificRate.gt(0) ? specificRate : fallbackPct;
    let commissionDec = Money.decimal(0);
    if (ratePct.gt(0)) {
      commissionDec = Money.roundDecimal(
        Money.percentDecimal(eligibleDec, ratePct),
        3,
      );
    } else if (userFrac.gt(0)) {
      ratePct = Money.roundDecimal(userFrac.mul(100), 6);
      commissionDec = Money.roundDecimal(
        Money.rateDecimal(eligibleDec, userFrac),
        3,
      );
    }

    grossBilledDec = Money.sumPosted(grossBilledDec, rawChargeDec);
    refundsAndAdjustmentsDec = Money.sumPosted(
      refundsAndAdjustmentsDec,
      effectiveNegativeDelta,
    );
    eligibleRevenueDec = Money.sumPosted(eligibleRevenueDec, eligibleDec);
    totalCommissionDec = Money.sumPosted(totalCommissionDec, commissionDec);

    lines.push({
      sourceKind: 'CHARGE',
      chargeId: ch.id,
      surgeryTeamId: null,
      invoiceId: ch.invoice.id,
      serviceType: ch.serviceType,
      description:
        ch.serviceName?.trim() ||
        `خدمة ${ch.serviceType} (فاتورة #${ch.invoice.id})`,
      grossAmount: Money.toDbString(rawChargeDec),
      eligibleAmount: Money.toDbString(eligibleDec),
      commissionRate: Money.toRateDbString(ratePct),
      commissionAmount: Money.toDbString(commissionDec),
    });
  }

  for (const st of includedSurgeries) {
    const commDec = clampZero(Money.roundDecimal(st.commissionAmount ?? 0, 3));
    if (commDec.lte(0)) continue;
    totalCommissionDec = Money.sumPosted(totalCommissionDec, commDec);
    lines.push({
      sourceKind: 'SURGERY_TEAM',
      chargeId: null,
      surgeryTeamId: st.id,
      invoiceId: null,
      serviceType: ServiceType.SURGERY,
      description:
        st.surgeryName?.trim() || `عمولة عملية جراحية (#${st.surgeryCaseId})`,
      grossAmount: Money.toDbString(commDec),
      eligibleAmount: Money.toDbString(commDec),
      commissionRate: '100.000000',
      commissionAmount: Money.toDbString(commDec),
    });
  }

  return {
    basisMode: input.basisMode,
    grossBilled: Money.toDbString(grossBilledDec),
    refundsAndAdjustments: Money.toDbString(refundsAndAdjustmentsDec),
    eligibleRevenue: Money.toDbString(eligibleRevenueDec),
    totalCommission: Money.toDbString(totalCommissionDec),
    lines,
  };
}
