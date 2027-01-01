import * as XLSX from "xlsx";
import { Money } from "./money";

export interface BankExportJson {
  hospitalName: string;
  month: number;
  year: number;
  runId: number;
  totalNet: string;
  rows: Array<{
    seq: number;
    employeeNo: string;
    fullName: string;
    nationalId: string;
    bankName: string;
    bankAccountNo: string;
    iban: string;
    netSalary: string;
    currency: string;
    reference: string;
  }>;
}

export function payableSalary(
  slips: { isHold: boolean; isPaid: boolean; netSalary: string }[],
) {
  return Money.toDbString(
    Money.sumPosted(
      ...slips.filter((s) => !s.isHold && !s.isPaid).map((s) => s.netSalary),
    ),
  );
}

export function bankSalarySheet(batch: BankExportJson) {
  const total = Money.sumPosted(...batch.rows.map((r) => r.netSalary));
  if (!total.eq(Money.decimal(batch.totalNet)))
    throw new Error("Bank export total mismatch");
  const sheetRows = batch.rows.map((r) => ({
    م: r.seq,
    "الرقم الوظيفي": r.employeeNo,
    "اسم الموظف": r.fullName,
    "الرقم الوطني": r.nationalId,
    المصرف: r.bankName,
    "رقم الحساب": r.bankAccountNo,
    IBAN: r.iban,
    "صافي المرتب": Money.toDbString(r.netSalary),
    العملة: r.currency,
    المرجع: r.reference,
  }));
  const ws = XLSX.utils.json_to_sheet(sheetRows);
  ws["!cols"] = [
    { wch: 5 },
    { wch: 14 },
    { wch: 28 },
    { wch: 16 },
    { wch: 20 },
    { wch: 20 },
    { wch: 28 },
    { wch: 14 },
    { wch: 8 },
    { wch: 24 },
  ];
  return ws;
}
