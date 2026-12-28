import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import InvoiceDetailsPage from "./InvoiceDetailsPage";
import { apiClient } from "../api/apiClient";

vi.mock("../api/apiClient", () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock("../components/InvoiceAdjustmentsPanel", () => ({
  InvoiceAdjustmentsPanel: () => (
    <div data-testid="mock-adjustments-panel">Adjustments Panel</div>
  ),
}));

vi.mock("../components/InvoiceRefundsPanel", () => ({
  InvoiceRefundsPanel: () => (
    <div data-testid="mock-refunds-panel">Refunds Panel</div>
  ),
}));

describe("InvoiceDetailsPage (Multi-channel settlement ledger & governance accordion)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders full 5-card truth strip, patient payments with receipt button, insurance claims/ERA settlements, and collapses adjustments by default", async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({
      data: {
        invoice: {
          id: 7,
          status: "PAID",
          totalAmount: "360.000",
          discountAmount: "0.000",
          paidAmount: "36.000",
          insuranceShare: "324.000",
          patientShare: "36.000",
          claimStatus: "PAID",
          insuranceProvider: { id: 1, name: "شركة التكافل للتأمين" },
          currency: "LYD",
          createdAt: "2026-12-11T08:00:00.000Z",
          financialYear: { id: 1, code: "FY2026", name: "2026" },
          financialPeriod: {
            id: 12,
            periodCode: "2026-12",
            periodIndex: 12,
            monthStartDate: "2026-12-01",
            monthEndDate: "2026-12-31",
          },
        },
        encounter: { id: 7, type: "OPD", status: "CLOSED" },
        patient: {
          id: 4,
          fullName: "خالد عبد السلام الغرياني",
          mrn: "MRN-2026-1004",
        },
        charges: [
          {
            id: 1,
            quantity: 1,
            unitPrice: "360.000",
            totalAmount: "360.000",
            serviceItem: { id: 10, name: "باقة تحاليل شاملة", code: "LAB-ALL" },
          },
        ],
        payments: [
          {
            id: 14,
            amount: "36.000",
            method: "TRANSFER",
            reference: "sb_txn_5058d35b262f5debae8e75d8da8ed703",
            paidAt: "2026-12-11T08:15:00.000Z",
            isGatewayPayment: true,
            cashier: { id: 2, fullName: "أحمد الكاشير" },
          },
        ],
        claims: [
          {
            id: 5,
            claimNumber: "CLM-2026-005",
            status: "PAID",
            claimedAmount: "324.000",
            paidAmount: "324.000",
            adjustmentAmount: "0.000",
            submittedAt: "2026-12-11T09:00:00.000Z",
            paidAt: "2026-12-12T10:00:00.000Z",
            batchNumber: "BATCH-1",
            providerName: "شركة التكافل للتأمين",
            receiptsTotal: "324.000",
            receipts: [],
          },
        ],
        insuranceSettlements: [
          {
            id: 9,
            settlementId: 3,
            bankReference: "ERA-WIRE-991",
            settledAt: "2026-12-12T10:00:00.000Z",
            allocatedAmount: "324.000",
            refundedAmount: "0.000",
            netAllocatedAmount: "324.000",
          },
        ],
        insuranceWriteOffs: [],
        settlementSummary: {
          grossTotal: "360.000",
          discountAmount: "0.000",
          adjustmentTotal: "0.000",
          patientAdjustmentDelta: "0.000",
          insuranceAdjustmentDelta: "0.000",
          effectiveNetTotal: "360.000",
          effectivePatientShare: "36.000",
          effectiveInsuranceShare: "324.000",
          patientGrossPaid: "36.000",
          patientRefunded: "0.000",
          patientNetPaid: "36.000",
          patientDue: "0.000",
          patientCredit: "0.000",
          insuranceSettled: "324.000",
          insuranceWrittenOff: "0.000",
          insuranceDue: "0.000",
          totalCollected: "360.000",
          totalSettledOrWrittenOff: "360.000",
          totalRemaining: "0.000",
          isInsured: true,
        },
      },
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/billing/invoices/7"]}>
          <Routes>
            <Route
              path="/billing/invoices/:id"
              element={<InvoiceDetailsPage />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/تفاصيل الفاتورة #7/)).toBeInTheDocument();
    });

    expect(screen.getByText("خالد عبد السلام الغرياني")).toBeInTheDocument();
    expect(screen.getByText(/مسددة بالكامل عبر القنوات المعتمدة/)).toBeInTheDocument();
    expect(screen.getByText("CLM-2026-005")).toBeInTheDocument();
    expect(screen.getByText("ERA-WIRE-991")).toBeInTheDocument();
    expect(screen.getByText("أحمد الكاشير")).toBeInTheDocument();
    expect(screen.getByText("دفع إلكتروني")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /إيصال #14/ })).toBeInTheDocument();

    // Governance panels collapsed by default
    expect(screen.queryByTestId("mock-adjustments-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mock-refunds-panel")).not.toBeInTheDocument();

    // Expands on click
    fireEvent.click(
      screen.getByRole("button", {
        name: /إدارة التصحيحات المالية والاستردادات/,
      }),
    );

    expect(screen.getByTestId("mock-adjustments-panel")).toBeInTheDocument();
    expect(screen.getByTestId("mock-refunds-panel")).toBeInTheDocument();
  });

  it("opens governance adjustments and refunds panels when clicking the header button", async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({
      data: {
        invoice: {
          id: 8,
          status: "PAID",
          totalAmount: "100.000",
          discountAmount: "0.000",
          paidAmount: "100.000",
          insuranceShare: "0.000",
          patientShare: "100.000",
          currency: "LYD",
          createdAt: "2026-12-11T08:00:00.000Z",
        },
        encounter: { id: 8, type: "OPD", status: "CLOSED" },
        patient: { id: 5, fullName: "مريض تجريبي", mrn: "MRN-8" },
        charges: [],
        payments: [],
        claims: [],
        insuranceSettlements: [],
        insuranceWriteOffs: [],
        creditNotes: [],
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/billing/invoices/8"]}>
          <Routes>
            <Route
              path="/billing/invoices/:id"
              element={<InvoiceDetailsPage />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText(/تفاصيل الفاتورة #8/)).toBeInTheDocument(),
    );
    expect(
      screen.queryByTestId("mock-adjustments-panel"),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: /التصحيح والاسترداد \(4 عيون\)/ }),
    );
    expect(screen.getByTestId("mock-adjustments-panel")).toBeInTheDocument();
    expect(screen.getByTestId("mock-refunds-panel")).toBeInTheDocument();
  });
});
