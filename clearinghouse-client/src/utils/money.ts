import Decimal from "decimal.js";

const FinancialDecimal = Decimal.clone({
  precision: 40,
  rounding: Decimal.ROUND_HALF_EVEN,
});

export const MONEY_SCALE = 3;

export class Money {
  static decimal(value: Decimal.Value): Decimal {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new RangeError("Money requires a finite value");
    }
    return new FinancialDecimal(value);
  }

  static toFixed(value: Decimal.Value | null | undefined, decimals = MONEY_SCALE): string {
    return this.decimal(value ?? 0).toFixed(decimals, Decimal.ROUND_HALF_EVEN);
  }

  static toDbString(value: Decimal.Value | null | undefined): string {
    return this.toFixed(value ?? 0, MONEY_SCALE);
  }

  static sumMoney(...values: Array<Decimal.Value | null | undefined>): string {
    const total = values.reduce<Decimal>(
      (acc, v) => acc.plus(this.decimal(v ?? 0)),
      new FinancialDecimal(0),
    );
    return this.toDbString(total);
  }

  static formatLyd(value: Decimal.Value | null | undefined): string {
    const fixed = this.toFixed(value ?? 0, MONEY_SCALE);
    const [whole, frac] = fixed.split(".");
    const formattedWhole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return `${formattedWhole}.${frac} د.ل`;
  }
}
