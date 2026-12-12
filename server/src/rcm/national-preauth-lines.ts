import { BadRequestException, ConflictException } from '@nestjs/common';
import type { NationalPreAuthLine } from '@prisma/client';
import { Money } from '../common/utils/money.util';

const AMOUNT = /^\d+(?:\.\d{1,3})?$/;

export function validateNationalDecision(
  lines: NationalPreAuthLine[],
  payload: Record<string, unknown>,
  status: string,
) {
  const incoming: unknown = payload.serviceLines;
  const invalid = () =>
    new BadRequestException('قرار الخدمات لا يطابق طلب الموافقة الوطني');
  if (!lines.length) {
    if (incoming != null) throw invalid();
    return [];
  }
  if (!Array.isArray(incoming) || incoming.length !== lines.length)
    throw invalid();
  const decisions = lines.map((line) => {
    const entry: unknown = incoming.find(
      (item: unknown) =>
        item &&
        typeof item === 'object' &&
        'sequence' in item &&
        item.sequence === line.sequence,
    );
    if (
      !entry ||
      typeof entry !== 'object' ||
      !('serviceCode' in entry) ||
      entry.serviceCode !== line.serviceCode ||
      !('requestedAmount' in entry) ||
      typeof entry.requestedAmount !== 'string' ||
      !AMOUNT.test(entry.requestedAmount) ||
      !Money.eq(entry.requestedAmount, line.requestedAmount) ||
      !('approvedAmount' in entry) ||
      typeof entry.approvedAmount !== 'string' ||
      !AMOUNT.test(entry.approvedAmount) ||
      Money.gt(entry.approvedAmount, line.requestedAmount)
    )
      throw invalid();
    if (
      line.approvedAmount != null &&
      !Money.eq(line.approvedAmount, entry.approvedAmount)
    )
      throw new ConflictException('تغير قرار خدمة سبق اعتمادها');
    return {
      sequence: line.sequence,
      approvedAmount: Money.toDbString(entry.approvedAmount),
    };
  });
  const total = Money.sumDecimal(...decisions.map((d) => d.approvedAmount));
  const requested = Money.sumDecimal(...lines.map((l) => l.requestedAmount));
  const expected = total.isZero()
    ? 'REJECTED'
    : total.eq(requested)
      ? 'APPROVED'
      : 'PARTIALLY_APPROVED';
  if (
    expected !== status ||
    typeof payload.approvedAmount !== 'string' ||
    !AMOUNT.test(payload.approvedAmount) ||
    !Money.eq(total, payload.approvedAmount)
  )
    throw invalid();
  return decisions;
}
