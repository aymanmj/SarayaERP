import { BadRequestException } from '@nestjs/common';
import type { PreAuthServiceLine } from '@prisma/client';
import { Money } from '../common/utils/money.util';
import { DecidePreAuthDto, MONEY_INPUT_PATTERN, SubmitPreAuthDto } from './clearing.dto';

type FhirMoney = { value?: unknown; currency?: string };
type ServiceItem = {
  sequence?: number;
  productOrService?: { coding?: Array<{ code?: string }> };
  net?: FhirMoney;
  unitPrice?: FhirMoney;
  quantity?: { value?: unknown };
};

export function requestedServices(dto: SubmitPreAuthDto) {
  const items = dto.fhirClaim?.item as ServiceItem[] | undefined;
  if (!items || items.length < 2) return [];
  if (items.length > 50 || dto.fhirClaim?.use !== 'preauthorization')
    throw new BadRequestException('طلب الموافقة متعدد الخدمات يقبل حتى 50 بندًا');
  const currency = dto.currency || 'LYD';
  const codes = new Set<string>();
  const lines = items.map((item, index) => {
    const rawCode = item?.productOrService?.coding?.[0]?.code;
    const serviceCode = typeof rawCode === 'string' ? rawCode.trim() : '';
    const net = String(item?.net?.value);
    if (item?.sequence !== index + 1 || !serviceCode || codes.has(serviceCode) ||
        !MONEY_INPUT_PATTERN.test(net) || !Money.isPositive(net) || item.net?.currency !== currency)
      throw new BadRequestException('يلزم ترقيم متسلسل ورمز فريد ومبلغ موجب بعملة الطلب لكل بند');
    if (item.unitPrice || item.quantity) {
      const unit = String(item.unitPrice?.value);
      const qty = String(item.quantity?.value);
      if (!/^\d+(?:\.\d{1,4})?$/.test(unit) || item.unitPrice?.currency !== currency ||
          !/^\d+(?:\.\d+)?$/.test(qty) || !Money.isPositive(qty) ||
          !Money.eq(Money.roundDecimal(Money.multiply(unit, qty)), net))
        throw new BadRequestException('قيمة الخدمة لا تطابق الكمية وسعر الوحدة');
    }
    codes.add(serviceCode);
    return { sequence: index + 1, serviceCode, requestedAmount: Money.toDbString(net) };
  });
  const total = dto.fhirClaim?.total as FhirMoney;
  if (lines[0].serviceCode !== dto.serviceCode.trim() || total?.currency !== currency ||
      !MONEY_INPUT_PATTERN.test(String(total.value)) || !Money.eq(String(total.value), dto.requestedAmount) ||
      !Money.eq(Money.sumDecimal(...lines.map(l => l.requestedAmount)), dto.requestedAmount))
    throw new BadRequestException('بنود الموافقة لا تطابق الخدمة الأساسية أو الإجمالي');
  return lines;
}

export function adjudicateServices(lines: PreAuthServiceLine[], dto: DecidePreAuthDto) {
  if (!lines.length) {
    if (dto.serviceDecisions) throw new BadRequestException('الطلب لا يتضمن بنودًا منفصلة');
    return [];
  }
  const decisions = dto.serviceDecisions ?? (dto.decision === 'REJECTED'
    ? lines.map(({ sequence }) => ({ sequence, approvedAmount: '0' })) : []);
  const amounts = new Map(decisions.map(d => [d.sequence, d.approvedAmount]));
  if (amounts.size !== lines.length || decisions.length !== lines.length)
    throw new BadRequestException('يجب حسم جميع خدمات الموافقة مرة واحدة');
  const result = lines.map(({ sequence, serviceCode, requestedAmount }) => {
    const amount = amounts.get(sequence);
    if (!amount || !MONEY_INPUT_PATTERN.test(amount) || Money.decimal(amount).gt(requestedAmount))
      throw new BadRequestException('مبلغ البند غير صحيح أو يتجاوز المطلوب');
    return { sequence, serviceCode, requestedAmount: Money.toDbString(requestedAmount),
      approvedAmount: Money.toDbString(amount) };
  });
  const total = Money.sumDecimal(...result.map(l => l.approvedAmount));
  const status = total.isZero() ? 'REJECTED' :
    result.every(l => Money.eq(l.approvedAmount, l.requestedAmount)) ? 'APPROVED' : 'PARTIALLY_APPROVED';
  if (status !== dto.decision || (dto.approvedAmount != null && !Money.eq(total, dto.approvedAmount)))
    throw new BadRequestException('حالة القرار أو مبلغه لا تتوافق مع قرارات الخدمات');
  return result;
}

export type PendingAllocations = Map<string, { preAuthCaseId: number; sequence: number; amount: string }>;
