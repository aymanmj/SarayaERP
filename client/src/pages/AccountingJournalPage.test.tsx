import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";
import AccountingJournalPage from "./AccountingJournalPage";
import { apiClient } from "@/api/apiClient";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback ?? _key,
    i18n: { language: "ar" },
  }),
}));

vi.mock("@/api/apiClient", () => ({
  apiClient: { get: vi.fn() },
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

describe("AccountingJournalPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === "/accounting/journal-users") {
        return {
          data: {
            success: true,
            data: [
              {
                id: 1,
                fullName: "Admins",
                username: "admin",
                isActive: true,
              },
              {
                id: 12,
                fullName: "سمر (محاسب)",
                username: "samar",
                isActive: true,
              },
            ],
          },
        } as never;
      }
      if (url === "/accounting/journal") {
        return {
          data: {
            success: true,
            data: {
              total: 1,
              items: [
                {
                  id: 3,
                  entryNo: "000003",
                  date: "2026-11-30T00:00:00.000Z",
                  description: "إثبات مصروف الرواتب والأجور",
                  sourceModule: "PAYROLL",
                  reference: "PR-2026-11",
                  totalDebit: 18500,
                  totalCredit: 18500,
                  createdByName: "سمر (محاسب)",
                },
              ],
            },
          },
        } as never;
      }
      return { data: { success: true, data: {} } } as never;
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("replaces raw UserId numeric input with a hospital users dropdown and formats money", async () => {
    render(<AccountingJournalPage />);

    expect(screen.queryByPlaceholderText("UserId")).not.toBeInTheDocument();

    const userSelect = await screen.findByLabelText("المستخدم (اختياري)");
    await screen.findByRole("option", { name: "سمر (محاسب) (samar)" });

    // Formatted amounts with thousands separators and 3 decimals
    expect(await screen.findAllByText("18,500.000")).not.toHaveLength(0);

    // Real source module options (no invalid PHARMACY)
    expect(
      screen.getByRole("option", { name: "مرتجعات المشتريات" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "استردادات المرضى" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "PHARMACY" }),
    ).not.toBeInTheDocument();

    // Selecting a user and applying filter sends userId parameter
    const applyButton = await screen.findByRole("button", {
      name: /تطبيق الفلتر/i,
    });
    await waitFor(() => expect(applyButton).toBeEnabled());

    fireEvent.change(userSelect, { target: { value: "12" } });
    fireEvent.click(applyButton);

    await waitFor(() => {
      expect(apiClient.get).toHaveBeenCalledWith("/accounting/journal", {
        params: expect.objectContaining({
          userId: "12",
          page: 1,
          pageSize: 50,
        }),
      });
    });

    const journalCalls = vi
      .mocked(apiClient.get)
      .mock.calls.filter(([url]) => url === "/accounting/journal");
    expect(journalCalls).toHaveLength(2);
  });
});
