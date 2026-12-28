import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import PatientRefundsPage from "./PatientRefundsPage";
import { apiClient } from "../api/apiClient";

vi.mock("../api/apiClient", () => ({
  apiClient: { get: vi.fn() },
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const payload = {
  items: [
    {
      id: 12,
      invoiceId: 77,
      adjustmentId: 18,
      paymentId: 33,
      status: "EXECUTED",
      method: "CASH",
      amount: "450.250",
      currency: "LYD",
      reason: "إلغاء وصفة طبية",
      executionReference: "CASH-VOUCHER-12",
      postingEntryId: 501,
      createdAt: "2026-12-28T09:00:00.000Z",
      executedAt: "2026-12-28T10:00:00.000Z",
      invoice: {
        id: 77,
        currency: "LYD",
        patient: { id: 10, fullName: "عمر الطرابلسي", mrn: "MRN-2026-0077" },
      },
      requestedBy: { id: 1, fullName: "منى الكاشير" },
      reviewedBy: { id: 2, fullName: "سالم المراجع" },
      executedBy: { id: 3, fullName: "خالد الصندوق" },
    },
  ],
  meta: { totalCount: 1, page: 1, limit: 20, totalPages: 1 },
  summary: {
    totalCount: 1,
    reservedCount: 0,
    reservedAmount: "0.000",
    executedCount: 1,
    executedAmount: "450.250",
  },
};

let client: QueryClient;

beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  vi.mocked(apiClient.get).mockResolvedValue({ data: payload });
});

afterEach(() => {
  cleanup();
  client.clear();
});

describe("PatientRefundsPage", () => {
  it("renders KPI summary, table row, invoice and print links, and filters by status", async () => {
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <PatientRefundsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("عمر الطرابلسي")).toBeInTheDocument();
    expect(screen.getAllByText(/450\.250/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("link", { name: /طباعة السند/ })).toHaveAttribute(
      "href",
      "/invoices/77/refunds/12/print",
    );
    expect(screen.getByRole("link", { name: "#77" })).toHaveAttribute(
      "href",
      "/billing/invoices/77",
    );

    fireEvent.change(screen.getByLabelText("تصفية حسب الحالة"), {
      target: { value: "EXECUTED" },
    });
    await waitFor(() =>
      expect(apiClient.get).toHaveBeenCalledWith(
        expect.stringContaining("status=EXECUTED"),
      ),
    );
  });
});
