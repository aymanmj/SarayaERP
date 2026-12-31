// client/src/components/hr/PrintablePayrollSheetModal.test.tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PrintablePayrollSheetModal } from "./PrintablePayrollSheetModal";

describe("PrintablePayrollSheetModal", () => {
  it("renders theme-immune official collective payroll sheet with department breakdown, clean tafqeet, and 4 signature blocks", () => {
    render(
      <PrintablePayrollSheetModal
        onClose={() => {}}
        run={{
          id: 9,
          month: 12,
          year: 2026,
          status: "PENDING_FINANCE_REVIEW",
          totalBasic: "3000.000",
          totalAllowances: "500.000",
          totalDeductions: "300.000",
          totalNet: "3200.000",
          totalEmployerSocialSecurity: "315.000",
          hospital: {
            nameAr: "مستشفى السرايا الدولي",
            city: "طرابلس",
          },
          slips: [
            {
              id: 1,
              basicSalary: "3000.000",
              totalAllowances: "500.000",
              deductions: "300.000",
              netSalary: "3200.000",
              isHold: true,
              holdReason: "إذن مزاولة المهنة منتهي",
              employee: {
                employeeNo: "EMP-100",
                biometricId: "402",
                staffCategory: "MEDICAL",
                fullName: "د. عمر سالم",
                department: { nameAr: "قسم الطوارئ" },
              },
            },
          ],
        }}
      />,
    );

    const paper = screen.getByTestId("printable-payroll-paper");
    expect(paper).toHaveStyle({ backgroundColor: "#ffffff" });
    expect(screen.getByText("كشف المرتبات والأجور الشهري الرسمي")).toBeInTheDocument();
    expect(screen.getByText("مستشفى السرايا الدولي")).toBeInTheDocument();
    expect(screen.getByText("ديسمبر 2026")).toBeInTheDocument();
    expect(screen.getByText("بانتظار مراجعة واعتماد الإدارة المالية")).toBeInTheDocument();
    expect(screen.getAllByText("قسم الطوارئ").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/مجمّد تنظيميًا/)).toBeInTheDocument();
    expect(screen.getByText(/فقط وقدره:/)).toBeInTheDocument();
    expect(paper.textContent).not.toContain("فقط وقدره: فقط");
    expect(screen.getByText("إعداد واحتساب: إدارة الموارد البشرية")).toBeInTheDocument();
    expect(screen.getByText("مراجعة واعتماد: الإدارة المالية")).toBeInTheDocument();
    expect(screen.getByText("المراجعة الداخلية: المدقق")).toBeInTheDocument();
    expect(screen.getByText("المصادقة النهائية: الإدارة العامة")).toBeInTheDocument();
  });
});
