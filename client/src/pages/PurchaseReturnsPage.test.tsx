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
import PurchaseReturnsPage from "./PurchaseReturnsPage";
import { apiClient } from "../api/apiClient";

vi.mock("../api/apiClient", () => ({
  apiClient: { get: vi.fn() },
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const listPayload = {
  items: [
    {
      id: 42,
      supplierId: 7,
      purchaseInvoiceId: 19,
      returnDate: "2026-12-28T10:00:00.000Z",
      status: "COMPLETED",
      reason: "أصناف قريبة الانتهاء — محضر رقم 88",
      totalAmount: "125.500",
      vatAmount: "0.000",
      netAmount: "125.500",
      currency: "LYD",
      createdBy: { id: 1, fullName: "أحمد أمين المخزن" },
      supplier: { id: 7, name: "شركة الدواء الوطنية", code: "SUP-07" },
      purchaseInvoice: {
        id: 19,
        invoiceNumber: "PINV-0019",
        currency: "LYD",
        warehouse: { id: 2, name: "المخزن الرئيسي" },
      },
      accountingEntry: {
        id: 301,
        entryDate: "2026-12-28T10:00:00.000Z",
        postingKey: "purchase-return:1:42",
      },
      lines: [
        {
          id: 100,
          productId: 5,
          quantity: "2.500",
          unitPrice: "50.2000",
          totalAmount: "125.500",
          product: { id: 5, code: "MED-005", name: "أموكسيسيلين 500" },
        },
      ],
    },
  ],
  meta: { totalCount: 1, page: 1, limit: 20, totalPages: 1 },
  summary: {
    totalReturnsCount: 1,
    completedCount: 1,
    totalReturnedAmount: "125.500",
  },
};

const detailPayload = {
  ...listPayload.items[0],
  amountInWords: "مائة وخمسة وعشرون دينار ليبي وخمسمائة درهم",
  dinarPart: "125",
  dirhamPart: "500",
  accountingEntry: {
    id: 301,
    entryDate: "2026-12-28T10:00:00.000Z",
    description: "مرتجع مشتريات موثق #42",
    lines: [
      {
        id: 1,
        debit: "125.500",
        credit: "0.000",
        account: { id: 10, code: "2101", name: "الموردون" },
      },
      {
        id: 2,
        debit: "0.000",
        credit: "125.500",
        account: { id: 11, code: "1401", name: "مخزون الأدوية" },
      },
    ],
  },
  lines: [
    {
      ...listPayload.items[0].lines[0],
      description: null,
      productStock: {
        id: 9,
        batchNumber: "LOT-2026-A",
        expiryDate: "2027-01-31T00:00:00.000Z",
      },
      purchaseInvoiceLine: null,
    },
  ],
};

let client: QueryClient;

beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
    if (url.startsWith("/purchases/returns/42")) {
      return { data: detailPayload };
    }
    return { data: listPayload };
  });
});

afterEach(() => {
  cleanup();
  client.clear();
});

const open = () =>
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PurchaseReturnsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("PurchaseReturnsPage", () => {
  it("renders KPI summary, table rows, print link, and forwards search query", async () => {
    open();
    expect(await screen.findByText("شركة الدواء الوطنية")).toBeInTheDocument();
    expect(screen.getAllByText(/125\.500/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("link", { name: /طباعة/ })).toHaveAttribute(
      "href",
      "/purchases/returns/42/print",
    );

    const searchInput = screen.getByPlaceholderText(
      /ابحث بالمورد أو رقم المرتجع/,
    );
    fireEvent.change(searchInput, { target: { value: "الدواء" } });
    await waitFor(() =>
      expect(apiClient.get).toHaveBeenCalledWith(
        expect.stringContaining("search="),
      ),
    );
  });

  it("opens detail modal showing lines, tafqeet, and balanced journal entries", async () => {
    open();
    await screen.findByText("شركة الدواء الوطنية");
    fireEvent.click(screen.getByRole("button", { name: /التفاصيل/ }));

    expect(
      await screen.findByText("تفاصيل إشعار المرتجع #42"),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("مائة وخمسة وعشرون دينار ليبي وخمسمائة درهم"),
    ).toBeInTheDocument();
    expect(screen.getByText("LOT-2026-A")).toBeInTheDocument();
    expect(screen.getByText("الموردون")).toBeInTheDocument();
    expect(screen.getByText("مخزون الأدوية")).toBeInTheDocument();
  });
});
