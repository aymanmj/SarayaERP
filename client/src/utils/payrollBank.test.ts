import { expect, it } from "vitest";
import * as XLSX from "xlsx";
import { bankSalarySheet, payableSalary } from "./payrollBank";

const value = "12345678901234.125";
const batch = {
  hospitalName: "Test",
  month: 1,
  year: 2027,
  runId: 1,
  totalNet: value,
  rows: [
    {
      seq: 1,
      employeeNo: "001",
      fullName: "Test",
      nationalId: "001",
      bankName: "Test",
      bankAccountNo: "00001",
      iban: "LY00",
      netSalary: value,
      currency: "LYD",
      reference: "SAL-1",
    },
  ],
};

it("preserves all three salary decimals and leading zeros in the written Excel workbook", () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, bankSalarySheet(batch), "Bank");
  const file = XLSX.write(wb, { bookType: "xlsx", type: "array" });
  const sheet = XLSX.read(file, { type: "array" }).Sheets.Bank;
  expect(sheet.H2).toMatchObject({ v: value, t: "s" });
  expect(sheet.F2.v).toBe("00001");
});
it("refuses an inconsistent bank export", () => {
  expect(() =>
    bankSalarySheet({ ...batch, totalNet: "12345678901234.126" }),
  ).toThrow(/total mismatch/);
});
it("excludes holds and already paid salaries from the default disbursement", () => {
  expect(
    payableSalary([
      { isPaid: false, isHold: false, netSalary: value },
      { isPaid: false, isHold: true, netSalary: "10.125" },
      { isPaid: true, isHold: false, netSalary: "15.555" },
    ]),
  ).toBe(value);
  expect(payableSalary([])).toBe("0.000");
});
