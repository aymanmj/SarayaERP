import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { toast } from "sonner";
import FinancialYearsPage from "./FinancialYearsPage";
import { apiClient } from "@/api/apiClient";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_k: string, fallback?: string) => fallback || _k,
    i18n: { language: "ar" },
  }),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/api/apiClient", () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
  },
}));

describe("FinancialYearsPage closing governance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === "/financial-years") {
        return {
          data: [
            {
              id: 2026,
              name: "السنة المالية 2026",
              code: "FY-2026",
              startDate: "2026-01-01T00:00:00.000Z",
              endDate: "2026-12-31T00:00:00.000Z",
              status: "OPEN",
              isCurrent: true,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        };
      }
      if (url === "/financial-years/2026/periods") {
        return {
          data: [
            {
              id: 1,
              financialYearId: 2026,
              periodIndex: 1,
              periodCode: "2026-01",
              monthStartDate: "2026-01-01T00:00:00.000Z",
              monthEndDate: "2026-01-31T00:00:00.000Z",
              numberOfDays: 31,
              isOpen: true,
            },
          ],
        };
      }
      if (url === "/financial-years/periods/1/readiness") {
        return {
          data: {
            periodId: 1,
            periodCode: "2026-01",
            financialYearId: 2026,
            isOpen: true,
            canClose: false,
            blockers: {
              draftSalesInvoices: 2,
              draftPurchaseInvoices: 0,
              openCashierSessions: 1,
              unbalancedEntries: 0,
              unbalancedEntryIds: [],
            },
          },
        };
      }
      return { data: [] };
    });
    vi.mocked(apiClient.patch).mockResolvedValue({ data: {} });
  });

  afterEach(cleanup);

  it("navigates to /accounting/year-closing instead of calling direct PATCH CLOSED", async () => {
    render(
      <MemoryRouter initialEntries={["/financial-years"]}>
        <Routes>
          <Route path="/financial-years" element={<FinancialYearsPage />} />
          <Route
            path="/accounting/year-closing"
            element={<div>صفحة الإقفال الرسمي</div>}
          />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByText("السنة المالية 2026");
    fireEvent.click(screen.getByRole("button", { name: "إغلاق السنة" }));

    await screen.findByText("صفحة الإقفال الرسمي");
    expect(apiClient.patch).not.toHaveBeenCalledWith(
      "/financial-years/2026/status",
      expect.objectContaining({ status: "CLOSED" }),
    );
  });

  it("checks readiness before closing a period, blocks on blockers, and closes when clean", async () => {
    render(
      <MemoryRouter initialEntries={["/financial-years"]}>
        <FinancialYearsPage />
      </MemoryRouter>,
    );

    await screen.findByText("2026-01");
    const periodCloseBtn = screen.getByRole("button", { name: "إغلاق الفترة" });
    fireEvent.click(periodCloseBtn);

    await waitFor(() =>
      expect(apiClient.get).toHaveBeenCalledWith(
        "/financial-years/periods/1/readiness",
      ),
    );
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("فواتير مبيعات مسودة (2)"),
    );
    expect(apiClient.patch).not.toHaveBeenCalledWith(
      "/financial-years/periods/1/close",
    );

    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === "/financial-years/periods/1/readiness") {
        return {
          data: {
            canClose: true,
            blockers: {
              draftSalesInvoices: 0,
              draftPurchaseInvoices: 0,
              openCashierSessions: 0,
              unbalancedEntries: 0,
              unbalancedEntryIds: [],
            },
          },
        };
      }
      if (url === "/financial-years/2026/periods") {
        return {
          data: [
            {
              id: 1,
              financialYearId: 2026,
              periodIndex: 1,
              periodCode: "2026-01",
              monthStartDate: "2026-01-01T00:00:00.000Z",
              monthEndDate: "2026-01-31T00:00:00.000Z",
              numberOfDays: 31,
              isOpen: false,
            },
          ],
        };
      }
      return { data: [] };
    });

    fireEvent.click(periodCloseBtn);
    await waitFor(() =>
      expect(apiClient.patch).toHaveBeenCalledWith(
        "/financial-years/periods/1/close",
      ),
    );
  });
});
