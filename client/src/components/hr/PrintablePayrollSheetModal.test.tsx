// client/src/components/hr/PrintablePayrollSheetModal.test.tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PrintablePayrollSheetModal } from "./PrintablePayrollSheetModal";

describe("PrintablePayrollSheetModal", () => {
  it("renders official collective payroll sheet with regulatory hold notice, tafqeet, and 3 separate signature blocks", () => {
    render(
      <PrintablePayrollSheetModal
        onClose={() => {}}
        run={{
          id: 9,
          month: 11,
          year: 2026,
          status: "APPROVED",
          totalBasic: "3000.000",
          totalAllowances: "500.000",
          totalDeductions: "300.000",
          totalNet: "3200.000",
          totalEmployerSocialSecurity: "315.000",
          slips: [
            {
              id: 1,
              basicSalary: "3000.000",
              totalAllowances: "500.000",
              deductions: "300.000",
              netSalary: "3200.000",
              isHold: true,
              holdReason: "إذن مزاولة المهنة منتهي",
              employee: { employeeNo: "EMP-100", fullName: "د. عمر سالم" },
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("كشف المرتبات والأجور الشهري الرسمي")).toBeInTheDocument();
    expect(screen.getByText(/مجمّد تنظيميًا/)).toBeInTheDocument();
    expect(screen.getByText(/فقط وقدره:/)).toBeInTheDocument();
    expect(screen.getByText("إعداد واحتساب: إدارة الموارد البشرية")).toBeInTheDocument();
    expect(screen.getByText("مراجعة واعتماد: الإدارة المالية")).toBeInTheDocument();
    expect(screen.getByText("المصادقة النهائية: الإدارة العامة")).toBeInTheDocument();
  });
});
