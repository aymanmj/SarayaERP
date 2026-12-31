// client/src/components/hr/PayslipPrintModal.test.tsx
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { PayslipPrintModal } from "./PayslipPrintModal";

const getMock = vi.fn();
vi.mock("../../api/apiClient", () => ({
  apiClient: {
    get: (...args: unknown[]) => getMock(...args),
  },
}));

describe("PayslipPrintModal", () => {
  beforeEach(() => {
    getMock.mockReset();
  });

  it("renders theme-immune Libyan Post-2025 RTL payslip with gross total, clean tafqeet, and 3 signature blocks", async () => {
    getMock.mockResolvedValueOnce({
      data: {
        id: 10,
        payrollRunId: 5,
        basicSalary: "2000.000",
        housingAllowance: "0.000",
        transportAllowance: "0.000",
        otherAllowance: "150.000",
        nightShiftAllowance: "100.000",
        onCallAllowance: "50.000",
        overtimePay: "0.000",
        commissionAmount: "0.000",
        deductions: "431.913",
        netSalary: "1718.087",
        payBasis: "MONTHLY",
        nightShiftsCount: 1,
        onCallDaysCount: 1,
        prorationFactor: "1.000000",
        employeeSocialSecurity: "80.625",
        employerSocialSecurity: "225.750",
        solidarityDeduction: "21.500",
        familyExemptionAmount: "250.000",
        taxDeduction: "129.788",
        advanceDeduction: "200.000",
        unpaidLeaveDeduction: "0.000",
        recurringDeduction: "0.000",
        totalAllowances: "150.000",
        jihadTax: "0.000",
        payrollRun: {
          id: 5,
          month: 11,
          year: 2026,
          status: "PAID",
          hospital: { name: "مستشفى السرايا الطبي" },
        },
        employee: {
          employeeNo: "EMP-W1-001",
          fullName: "سالم الفزاني",
          currency: "LYD",
          iban: "LY83002012345678901234567",
          department: { nameAr: "الطوارئ والإسعاف" },
          jobTitle: { name: "ممرض طوارئ" },
        },
      },
    });

    render(<PayslipPrintModal runId={5} slipId={10} onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByText("سالم الفزاني")).toBeInTheDocument();
    });
    const paper = screen.getByTestId("printable-payslip-paper");
    expect(paper).toHaveStyle({ backgroundColor: "#ffffff" });
    expect(screen.getByText("EMP-W1-001")).toBeInTheDocument();
    expect(screen.getByText("الطوارئ والإسعاف")).toBeInTheDocument();
    expect(screen.getByText("نوفمبر 2026")).toBeInTheDocument();
    expect(screen.getByText("مصروف ومُرحّل")).toBeInTheDocument();
    expect(screen.getByText("2,150.000")).toBeInTheDocument();
    expect(screen.getByText(/ضريبة الجهاد \(ملغاة بحكم 5\/64ق 2025\)/)).toBeInTheDocument();
    expect(screen.getByText(/225\.750/)).toBeInTheDocument();
    expect(screen.getByText(/فقط وقدره:/)).toBeInTheDocument();
    expect(paper.textContent).not.toContain("فقط وقدره: فقط");
    expect(screen.getByText("قسيمة راتب واستحقاق موظف")).toBeInTheDocument();
    expect(
      screen.queryByText(/إدارة الموارد البشرية والشؤون المالية/),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("إعداد واحتساب: إدارة الموارد البشرية"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("مراجعة واعتماد وصرف: الإدارة المالية"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("توقيع الموظف بالاستلام"),
    ).toBeInTheDocument();
  });
});
