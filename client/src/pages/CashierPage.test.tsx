import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import CashierPage from "./CashierPage";
import { apiClient } from "../api/apiClient";
import * as pgApi from "../api/paymentGateway";
import { toast } from "sonner";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string | { defaultValue?: string }) =>
      typeof fallback === "string"
        ? fallback
        : fallback?.defaultValue || _key,
    i18n: { dir: () => "rtl" },
  }),
}));

vi.mock("../api/apiClient", () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock("../api/paymentGateway", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/paymentGateway")>();
  return {
    ...actual,
    submitGatewayReturnCallback: vi.fn(),
  };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("../components/HasPermission", () => ({
  HasPermission: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("../components/CashierSessionsPanel", () => ({
  CashierSessionsPanel: () => <div data-testid="cashier-sessions-panel" />,
}));

vi.mock("../components/InvoiceRefundsPanel", () => ({
  InvoiceRefundsPanel: () => <div data-testid="invoice-refunds-panel" />,
}));

vi.mock("../components/RefundWorklistPicker", () => ({
  RefundWorklistPicker: () => <div data-testid="refund-worklist-picker" />,
}));

function renderCashier() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <CashierPage />
    </QueryClientProvider>,
  );
}

describe("CashierPage (TanStack Query & Money precision)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(window, "open").mockImplementation(() => null);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("loads worklist, formats Money totals, submits payment, and invalidates worklist", async () => {
    let worklistCalls = 0;
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === "/cashier/worklist") {
        worklistCalls += 1;
        return {
          data: [
            {
              id: 501,
              status: "ISSUED",
              totalAmount: 100,
              discountAmount: 0,
              paidAmount: 0,
              remainingAmount: 25.5,
              patientShare: 25.5,
              insuranceShare: 74.5,
              createdAt: "2026-12-07T08:00:00.000Z",
              patient: { id: 1, fullName: "أحمد علي", mrn: "MRN-501" },
              encounter: { id: 701, type: "OPD" },
            },
          ],
        };
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    vi.mocked(apiClient.post).mockResolvedValue({
      data: { id: 501, paymentId: 901 },
    });

    renderCashier();

    expect(await screen.findByText("أحمد علي")).toBeInTheDocument();
    expect(screen.getAllByText(/25\.500/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/74\.500/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId("cashier-invoice-row-501"));
    const amountInput = screen.getByTestId(
      "cashier-payment-amount",
    ) as HTMLInputElement;
    expect(amountInput.value).toBe("25.500");

    fireEvent.click(screen.getByTestId("cashier-submit-payment"));

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith(
        "/cashier/invoices/501/payments",
        expect.objectContaining({
          amount: 25.5,
          method: "CASH",
        }),
      );
      expect(worklistCalls).toBeGreaterThanOrEqual(2);
    });
    expect(toast.success).toHaveBeenCalled();
  });

  it("blocks zero payment when patient balance due is positive", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: [
        {
          id: 502,
          status: "PARTIALLY_PAID",
          totalAmount: 50,
          discountAmount: 0,
          paidAmount: 10,
          remainingAmount: 40,
          patientShare: 50,
          insuranceShare: 0,
          createdAt: "2026-12-07T08:00:00.000Z",
          patient: { id: 2, fullName: "سالمة عمر", mrn: "MRN-502" },
          encounter: { id: 702, type: "ER" },
        },
      ],
    });

    renderCashier();
    expect(await screen.findByText("سالمة عمر")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("cashier-invoice-row-502"));
    fireEvent.change(screen.getByTestId("cashier-payment-amount"), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByTestId("cashier-submit-payment"));

    expect(apiClient.post).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalled();
  });

  it("processes Plutu return-callback query parameters automatically on mount and supports switching POS/Sessions/Refunds tabs", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: [] });
    vi.mocked(pgApi.submitGatewayReturnCallback).mockResolvedValue({
      received: true,
      settled: true,
      transactionId: 3,
      paymentId: 88,
    });

    const replaceSpy = vi.spyOn(window.history, "replaceState");
    window.history.pushState(
      {},
      "",
      "/cashier?gateway=localbankcards&approved=1&invoice_no=gw_1_3&amount=340.00&transaction_id=PLT-1&hashed=ABCDEF",
    );

    renderCashier();

    await waitFor(() => {
      expect(pgApi.submitGatewayReturnCallback).toHaveBeenCalledWith("PLUTU", {
        gateway: "localbankcards",
        approved: "1",
        invoice_no: "gw_1_3",
        amount: "340.00",
        transaction_id: "PLT-1",
        hashed: "ABCDEF",
      });
    });
    expect(replaceSpy).toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("cashier-tab-sessions"));
    expect(screen.getByTestId("cashier-sessions-panel")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("cashier-tab-refunds"));
    expect(screen.getByTestId("refund-worklist-picker")).toBeInTheDocument();
  });
});
