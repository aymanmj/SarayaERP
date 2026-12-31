// client/src/pages/hr/MyHrPortalPage.test.tsx
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MyHrPortalPage from "./MyHrPortalPage";

const getMock = vi.fn();
const postMock = vi.fn();

vi.mock("../../api/apiClient", () => ({
  apiClient: {
    get: (...args: unknown[]) => getMock(...args),
    post: (...args: unknown[]) => postMock(...args),
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

describe("MyHrPortalPage (Employee Self-Service)", () => {
  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
    getMock.mockImplementation((url: string) => {
      if (url === "/hr/my/profile") {
        return Promise.resolve({
          data: {
            user: {
              id: 7,
              fullName: "د. خالد العبيدي",
              username: "dr.khaled",
              employeeNo: "EMP-700",
              department: { nameAr: "الباطنية" },
              jobTitle: { name: "أخصائي باطنية" },
              bankName: "مصرف الجمهورية",
              iban: "LY11002000000000000000007",
            },
            annualLeaveBalance: 18,
            pendingLeavesCount: 1,
            activeAdvances: [],
          },
        });
      }
      if (url === "/hr/my/payslips") {
        return Promise.resolve({
          data: [
            {
              id: 92,
              payrollRunId: 5,
              month: 12,
              year: 2026,
              status: "CLOSED",
              basicSalary: "3000.000",
              totalAllowances: "400.000",
              deductions: "100.000",
              netSalary: "3300.000",
            },
            {
              id: 91,
              payrollRunId: 4,
              month: 11,
              year: 2026,
              status: "PAID",
              basicSalary: "3000.000",
              totalAllowances: "500.000",
              deductions: "200.000",
              netSalary: "3300.000",
            },
          ],
        });
      }
      if (url === "/hr/my/leaves") return Promise.resolve({ data: [] });
      if (url === "/hr/my/commissions") {
        return Promise.resolve({
          data: {
            rules: [{ id: 1, serviceType: "CONSULTATION", doctorRate: "25.000000" }],
            settlements: [],
          },
        });
      }
      if (url === "/hr/my/roster") return Promise.resolve({ data: { items: [] } });
      if (url === "/hr/my/attendance") return Promise.resolve({ data: { records: [] } });
      return Promise.resolve({ data: {} });
    });
  });

  it("renders profile, leave balance, approved payslips tab, and commission rules", async () => {
    render(<MyHrPortalPage />);

    await waitFor(() => {
      expect(screen.getByText("د. خالد العبيدي")).toBeInTheDocument();
    });
    expect(screen.getByText("18 يوم")).toBeInTheDocument();
    expect(screen.getByText("EMP-700")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "قسائم مرتباتي" }));
    await waitFor(() => {
      expect(screen.getAllByText("3,300.000")).toHaveLength(2);
    });
    expect(screen.getByText("مُقفل / مصروف")).toBeInTheDocument();
    expect(screen.getByText("مصروف")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "عمولاتي وتسوياتي" }));
    await waitFor(() => {
      expect(screen.getByText("25.000000%")).toBeInTheDocument();
    });
  });
});
