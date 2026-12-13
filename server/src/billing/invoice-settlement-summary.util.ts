import { Prisma } from '@prisma/client';
import { Money, type MoneyValue } from '../common/utils/money.util';

export interface SettlementAdjustmentInput {
  status?: string | null;
  delta?: MoneyValue;
  insuranceDelta?: MoneyValue;
}

export interface SettlementRefundInput {
  status?: string | null;
  amount?: MoneyValue;
}

export interface SettlementAllocationRefundInput {
  amount?: MoneyValue;
  refund?: { status?: string | null } | null;
}

export interface SettlementAllocationInput {
  amount?: MoneyValue;
  refunds?: SettlementAllocationRefundInput[];
}

export interface ClaimReceiptRefundInput {
  status?: string | null;
  amount?: MoneyValue;
}

export interface ClaimReceiptInput {
  amount?: MoneyValue;
  refunds?: ClaimReceiptRefundInput[];
}

export interface ClaimSettlementInput {
  paidAmount?: MoneyValue;
  status?: string | null;
  receipts?: ClaimReceiptInput[];
}

export interface InsuranceWriteOffInput {
  status?: string | null;
  amount?: MoneyValue;
}

export interface ComputeInvoiceSettlementInput {
  totalAmount?: MoneyValue;
  discountAmount?: MoneyValue;
  paidAmount?: MoneyValue;
  patientShare?: MoneyValue;
  insuranceShare?: MoneyValue;
  claimStatus?: string | null;
  status?: string | null;
  adjustments?: SettlementAdjustmentInput[];
  refunds?: SettlementRefundInput[];
  insuranceSettlementAllocations?: SettlementAllocationInput[];
  claims?: ClaimSettlementInput[];
  insuranceClaimWriteOffs?: InsuranceWriteOffInput[];
}

export interface InvoiceSettlementSummary {
  grossTotal: string;
  discountAmount: string;
  adjustmentTotal: string;
  patientAdjustmentDelta: string;
  insuranceAdjustmentDelta: string;
  effectiveNetTotal: string;
  effectivePatientShare: string;
  effectiveInsuranceShare: string;
  patientGrossPaid: string;
  patientRefunded: string;
  patientNetPaid: string;
  patientDue: string;
  patientCredit: string;
  insuranceSettled: string;
  insuranceWrittenOff: string;
  insuranceDue: string;
  totalCollected: string;
  totalSettledOrWrittenOff: string;
  totalRemaining: string;
  isInsured: boolean;
}

function clampZero(value: Prisma.Decimal): Prisma.Decimal {
  return value.isNegative() ? Money.decimal(0) : value;
}

export function computeInvoiceSettlementSummary(
  input: ComputeInvoiceSettlementInput,
): InvoiceSettlementSummary {
  const grossTotal = Money.decimal(input.totalAmount ?? 0);
  const discount = Money.decimal(input.discountAmount ?? 0);

  const postedAdjustments = (input.adjustments ?? []).filter((adj) =>
    adj.status !== undefined && adj.status !== null
      ? adj.status === 'POSTED'
      : true,
  );
  const patientAdjustmentDelta = Money.sumDecimal(
    ...postedAdjustments.map((adj) => adj.delta ?? 0),
  );
  const insuranceAdjustmentDelta = Money.sumDecimal(
    ...postedAdjustments.map((adj) => adj.insuranceDelta ?? 0),
  );
  const adjustmentTotal = Money.sumDecimal(
    patientAdjustmentDelta,
    insuranceAdjustmentDelta,
  );

  const baseNetTotal = clampZero(grossTotal.minus(discount));
  const effectiveNetTotal = clampZero(baseNetTotal.plus(adjustmentTotal));

  const rawInsuranceShare = Money.decimal(input.insuranceShare ?? 0);
  const rawPatientShare = Money.decimal(input.patientShare ?? 0);
  const basePatientShare =
    rawInsuranceShare.isZero() && rawPatientShare.isZero() && baseNetTotal.gt(0)
      ? baseNetTotal
      : rawPatientShare;

  const effectivePatientShare = clampZero(
    basePatientShare.plus(patientAdjustmentDelta),
  );
  const effectiveInsuranceShare = clampZero(
    rawInsuranceShare.plus(insuranceAdjustmentDelta),
  );

  const patientGrossPaid = Money.decimal(input.paidAmount ?? 0);
  const executedRefunds = (input.refunds ?? []).filter((ref) =>
    ref.status !== undefined && ref.status !== null
      ? ref.status === 'EXECUTED'
      : true,
  );
  const patientRefunded = Money.sumDecimal(
    ...executedRefunds.map((ref) => ref.amount ?? 0),
  );
  const patientNetPaid = patientGrossPaid.minus(patientRefunded);

  const isCancelled = input.status === 'CANCELLED';

  const patientBalance = effectivePatientShare.minus(patientNetPaid);
  const patientDue = isCancelled ? Money.decimal(0) : clampZero(patientBalance);
  const patientCredit = patientBalance.isNegative()
    ? patientBalance.negated()
    : Money.decimal(0);

  const insuranceAllocationSettled = Money.sumDecimal(
    ...(input.insuranceSettlementAllocations ?? []).map((allocation) => {
      const allocationRefunded = Money.sumDecimal(
        ...(allocation.refunds ?? [])
          .filter((line) =>
            line.refund &&
            line.refund.status !== undefined &&
            line.refund.status !== null
              ? line.refund.status === 'POSTED'
              : true,
          )
          .map((line) => line.amount ?? 0),
      );
      return clampZero(
        Money.decimal(allocation.amount ?? 0).minus(allocationRefunded),
      );
    }),
  );

  const insuranceClaimReceiptSettled = Money.sumDecimal(
    ...(input.claims ?? []).map((claim) => {
      const receipts = claim.receipts ?? [];
      if (receipts.length > 0) {
        return Money.sumDecimal(
          ...receipts.map((receipt) => {
            const refunded = Money.sumDecimal(
              ...(receipt.refunds ?? [])
                .filter((ref) =>
                  ref.status !== undefined && ref.status !== null
                    ? ref.status === 'POSTED'
                    : true,
                )
                .map((ref) => ref.amount ?? 0),
            );
            return clampZero(
              Money.decimal(receipt.amount ?? 0).minus(refunded),
            );
          }),
        );
      }
      return clampZero(Money.decimal(claim.paidAmount ?? 0));
    }),
  );

  const postedWriteOffs = (input.insuranceClaimWriteOffs ?? []).filter((wo) =>
    wo.status !== undefined && wo.status !== null
      ? wo.status === 'POSTED'
      : true,
  );
  const insuranceWrittenOff = Money.sumDecimal(
    ...postedWriteOffs.map((wo) => wo.amount ?? 0),
  );

  const recordedInsuranceSettled = clampZero(
    insuranceAllocationSettled.plus(insuranceClaimReceiptSettled),
  );

  let insuranceSettled: Prisma.Decimal;
  if (recordedInsuranceSettled.gt(0)) {
    insuranceSettled = recordedInsuranceSettled;
  } else if (
    effectiveInsuranceShare.gt(0) &&
    input.claimStatus === 'PAID' &&
    insuranceWrittenOff.isZero()
  ) {
    insuranceSettled = effectiveInsuranceShare;
  } else {
    insuranceSettled = Money.decimal(0);
  }

  const insuranceDue = isCancelled
    ? Money.decimal(0)
    : clampZero(
        effectiveInsuranceShare
          .minus(insuranceSettled)
          .minus(insuranceWrittenOff),
      );

  const totalCollected = clampZero(patientNetPaid.plus(insuranceSettled));
  const totalSettledOrWrittenOff = clampZero(
    totalCollected.plus(insuranceWrittenOff),
  );
  const totalRemaining = isCancelled
    ? Money.decimal(0)
    : clampZero(patientDue.plus(insuranceDue));

  return {
    grossTotal: Money.toDbString(grossTotal),
    discountAmount: Money.toDbString(discount),
    adjustmentTotal: Money.toDbString(adjustmentTotal),
    patientAdjustmentDelta: Money.toDbString(patientAdjustmentDelta),
    insuranceAdjustmentDelta: Money.toDbString(insuranceAdjustmentDelta),
    effectiveNetTotal: Money.toDbString(effectiveNetTotal),
    effectivePatientShare: Money.toDbString(effectivePatientShare),
    effectiveInsuranceShare: Money.toDbString(effectiveInsuranceShare),
    patientGrossPaid: Money.toDbString(patientGrossPaid),
    patientRefunded: Money.toDbString(patientRefunded),
    patientNetPaid: Money.toDbString(patientNetPaid),
    patientDue: Money.toDbString(patientDue),
    patientCredit: Money.toDbString(patientCredit),
    insuranceSettled: Money.toDbString(insuranceSettled),
    insuranceWrittenOff: Money.toDbString(insuranceWrittenOff),
    insuranceDue: Money.toDbString(insuranceDue),
    totalCollected: Money.toDbString(totalCollected),
    totalSettledOrWrittenOff: Money.toDbString(totalSettledOrWrittenOff),
    totalRemaining: Money.toDbString(totalRemaining),
    isInsured: effectiveInsuranceShare.gt(0),
  };
}
