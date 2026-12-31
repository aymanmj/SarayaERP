// client/src/pages/hr/DoctorSettlementsPage.test.tsx
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DoctorSettlementsPage from "./DoctorSettlementsPage";

const getMock = vi.fn();
const postMock = vi.fn();

vi.mock("../../api/apiClient", () => ({
  apiClient: {
    get: (...args: unknown[]) => getMock(...args),
    post: (...args: unknown[]) => postMock(...args),
  },
}));

vi.mock("../../stores/authStore", () => ({
  useAuthStore: (selector: (s: { user: { roles: string[]; permissions: string[] } }) => unknown) =>
    selector({
      user: {
        roles: ["ACCOUNTANT"],
        permissions: ["payroll:view", "payroll:approve", "payroll:disburse"],
      },
    }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

describe("DoctorSettlementsPage (Finance SoD view)", () => {
  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
    getMock.mockImplementation((url: string) => {
      if (url === "/users/doctors-list") {
        return Promise.resolve({
          data: [{ id: 12, fullName: "د. سارة المقريف" }],
        });
      }
      if (url === "/doctor-settlements") {
        return Promise.resolve({
          data: [
            {
              id: 5,
              settlementNo: "DOCSET-2026-0005",
              periodStart: "2026-11-01T00:00:00.000Z",
              periodEnd: "2026-11-30T23:59:59.999Z",
              basisMode: "COLLECTED_TOTAL",
              status: "PENDING_FINANCE_REVIEW",
              totalCommission: "125.000",
              withholdingTax: "0.000",
              netPayable: "125.000",
              doctor: { id: 12, fullName: "د. سارة المقريف" },
            },
          ],
        });
      }
      return Promise.resolve({ data: [] });
    });
  });

  it("hides prepare form for Finance-only role and shows Finance approval button", async () => {
    render(<DoctorSettlementsPage />);

    await waitFor(() => {
      expect(screen.getByText("DOCSET-2026-0005")).toBeInTheDocument();
    });
    expect(screen.queryByText("معاينة وإعداد مسودة تسوية طبيب")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /اعتماد مالي/ })).toBeInTheDocument();
  });
});
