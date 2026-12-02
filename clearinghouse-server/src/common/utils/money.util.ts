import Decimal from 'decimal.js';

export const MONEY_SCALE = 3;
export const UNIT_PRICE_SCALE = 4;
export const RATE_SCALE = 6;
export const BANKERS_ROUNDING = Decimal.ROUND_HALF_EVEN;
export type FinancialDecimal = Decimal;

const FinancialDecimal = Decimal.clone({
  precision: 40,
  rounding: BANKERS_ROUNDING,
  minE: -9e15,
  maxE: 9e15,
});

export type DecimalLike = { toString(): string; toNumber?: () => number };
export type MoneyValue =
  | number
  | string
  | Decimal
  | DecimalLike
  | null
  | undefined;

export interface CurrencyConfig {
  code: string;
  nameAr: string;
  nameEn: string;
  symbol: string;
  decimals: number;
}

export const CURRENCIES: Readonly<Record<string, Readonly<CurrencyConfig>>> = {
  LYD: {
    code: 'LYD',
    nameAr: 'دينار ليبي',
    nameEn: 'Libyan Dinar',
    symbol: 'د.ل',
    decimals: 3,
  },
  USD: {
    code: 'USD',
    nameAr: 'دولار أمريكي',
    nameEn: 'US Dollar',
    symbol: '$',
    decimals: 2,
  },
  EUR: {
    code: 'EUR',
    nameAr: 'يورو',
    nameEn: 'Euro',
    symbol: '€',
    decimals: 2,
  },
  SAR: {
    code: 'SAR',
    nameAr: 'ريال سعودي',
    nameEn: 'Saudi Riyal',
    symbol: 'ر.س',
    decimals: 2,
  },
};

export const OFFICIAL_CURRENCY = CURRENCIES.LYD;

export function getCurrency(code: string = 'LYD'): Readonly<CurrencyConfig> {
  const normalized = code.trim().toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(CURRENCIES, normalized)) {
    throw new RangeError(`Unsupported currency: ${code}`);
  }
  return CURRENCIES[normalized];
}

function moneyDecimal(value: MoneyValue): Decimal {
  if (value === null || value === undefined || value === '') {
    return new FinancialDecimal(0);
  }
  if (
    typeof value === 'object' &&
    !(value instanceof Decimal) &&
    !(value instanceof FinancialDecimal)
  ) {
    if (
      typeof value.toString !== 'function' ||
      value.toString() === '[object Object]'
    ) {
      throw new TypeError('A valid decimal representation is required');
    }
    value = value.toString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return new FinancialDecimal(0);
    if (trimmed.length > 4096) {
      throw new RangeError('Financial input is too long');
    }
    value = trimmed;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new RangeError('Money requires a finite decimal value');
  }
  if (typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER) {
    throw new RangeError(
      'Pass large monetary values as decimal strings, not numbers',
    );
  }
  const result = new FinancialDecimal(value as number | string | Decimal);
  if (
    !result.isFinite() ||
    result.precision() > 40 ||
    Math.abs(result.e) > 1000
  ) {
    throw new RangeError(
      'Value exceeds the supported financial calculation range',
    );
  }
  return result;
}

function assertScale(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 40) {
    throw new RangeError('Financial scale must be an integer between 0 and 40');
  }
}

export class Money {
  static decimal(value: MoneyValue): Decimal {
    return moneyDecimal(value);
  }

  static addDecimal(a: MoneyValue, b: MoneyValue): Decimal {
    return moneyDecimal(a).plus(moneyDecimal(b));
  }

  static subtractDecimal(a: MoneyValue, b: MoneyValue): Decimal {
    return moneyDecimal(a).minus(moneyDecimal(b));
  }

  static multiply(a: MoneyValue, b: MoneyValue): Decimal {
    return moneyDecimal(a).times(moneyDecimal(b));
  }

  static divide(a: MoneyValue, b: MoneyValue): Decimal {
    const divisor = moneyDecimal(b);
    if (divisor.isZero()) {
      throw new Error('Division by zero in Money calculation');
    }
    return moneyDecimal(a).div(divisor);
  }

  static percentDecimal(amount: MoneyValue, percent: MoneyValue): Decimal {
    return Money.multiply(amount, percent).div(100);
  }

  static rateDecimal(amount: MoneyValue, rate: MoneyValue): Decimal {
    return Money.multiply(amount, rate);
  }

  static sumDecimal(...values: MoneyValue[]): Decimal {
    return values.reduce<Decimal>(
      (total, value) => total.plus(moneyDecimal(value)),
      moneyDecimal(0),
    );
  }

  static roundDecimal(
    value: MoneyValue,
    decimals: number = MONEY_SCALE,
  ): Decimal {
    assertScale(decimals);
    return moneyDecimal(value).toDecimalPlaces(decimals, BANKERS_ROUNDING);
  }

  static toFixed(value: MoneyValue, decimals: number = MONEY_SCALE): string {
    assertScale(decimals);
    return moneyDecimal(value).toFixed(decimals, BANKERS_ROUNDING);
  }

  static toDbString(value: MoneyValue): string {
    const text = Money.toFixed(value, MONEY_SCALE);
    if (moneyDecimal(text).abs().gte('1000000000000000')) {
      throw new RangeError('Amount exceeds Decimal(19,3)');
    }
    return text;
  }

  static toRateDbString(value: MoneyValue): string {
    const text = Money.toFixed(value, RATE_SCALE);
    if (moneyDecimal(text).abs().gte('10000000000000')) {
      throw new RangeError('Rate exceeds Decimal(19,6)');
    }
    return text;
  }

  static toNumber(value: MoneyValue): number {
    const decimal = moneyDecimal(value);
    const num = decimal.toNumber();
    if (!Number.isFinite(num) || Math.abs(num) > Number.MAX_SAFE_INTEGER) {
      throw new RangeError('Value cannot be represented safely as a number');
    }
    if (!decimal.eq(String(num))) {
      throw new RangeError('Value cannot be represented exactly as a number');
    }
    return num;
  }

  static toFhirMoney(
    value: MoneyValue,
    currencyCode: string = OFFICIAL_CURRENCY.code,
  ): { value: number; currency: string } {
    const cfg = getCurrency(currencyCode);
    const rounded = Money.roundDecimal(value, cfg.decimals);
    return {
      value: Money.toNumber(rounded),
      currency: cfg.code,
    };
  }

  static splitShareDecimal(
    totalAmount: MoneyValue,
    patientRate: MoneyValue,
    decimals: number = MONEY_SCALE,
  ): { patientShare: FinancialDecimal; insuranceShare: FinancialDecimal } {
    const total = Money.roundDecimal(totalAmount, decimals);
    const rateDec = moneyDecimal(patientRate);
    if (rateDec.lte(0)) {
      return {
        patientShare: Money.roundDecimal(0, decimals),
        insuranceShare: total,
      };
    }
    const normalizedRate = rateDec.gt(1) ? rateDec.div(100) : rateDec;
    const clampedRate = normalizedRate.gt(1)
      ? new FinancialDecimal(1)
      : normalizedRate;
    const patientShare = Money.roundDecimal(total.mul(clampedRate), decimals);
    const insuranceShare = Money.subtractDecimal(total, patientShare);
    return { patientShare, insuranceShare };
  }

  static eq(a: MoneyValue, b: MoneyValue): boolean {
    return moneyDecimal(a).equals(moneyDecimal(b));
  }

  static gt(a: MoneyValue, b: MoneyValue): boolean {
    return moneyDecimal(a).greaterThan(moneyDecimal(b));
  }

  static gte(a: MoneyValue, b: MoneyValue): boolean {
    return moneyDecimal(a).greaterThanOrEqualTo(moneyDecimal(b));
  }

  static lt(a: MoneyValue, b: MoneyValue): boolean {
    return moneyDecimal(a).lessThan(moneyDecimal(b));
  }

  static lte(a: MoneyValue, b: MoneyValue): boolean {
    return moneyDecimal(a).lessThanOrEqualTo(moneyDecimal(b));
  }

  static isZero(value: MoneyValue): boolean {
    return moneyDecimal(value).isZero();
  }

  static isPositive(value: MoneyValue): boolean {
    return moneyDecimal(value).gt(0);
  }
}

export default Money;
