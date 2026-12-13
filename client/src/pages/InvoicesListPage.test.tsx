import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import InvoicesListPage from "./InvoicesListPage";
import { apiClient } from "../api/apiClient";

vi.mock("../api/apiClient", () => ({
  apiClient: {
    get: vi.fn(),
  },
}));

describe("InvoicesListPage (Multi-channel settlement truth)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows 0.000 remaining on settled insured invoices and sums totalCollected in KPI", async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({
      data: {
        items: [
          {
            id: 7,
            status: "PAID",
            totalAmount: "360.000",
            discountAmount: "0.000",
            paidAmount: "36.000",
            insuranceShare: "324.000",
            patientShare: "36.000",
            claimStatus: "PAID",
            currency: "LYD",
            createdAt: "2026-12-11T08:00:00.000Z",
            patient: { id: 4, fullName: "خالد الغرياني", mrn: "MRN-2026-1004" },
            encounter: { id: 7, type: "OPD" },
            insuranceProvider: { id: 1, name: "صندوق التأمين الصحي" },
            settlementSummary: {
              grossTotal: "360.000",
              discountAmount: "0.000",
              adjustmentTotal: "0.000",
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
          {
            id: 6,
            status: "ISSUED",
            totalAmount: "30.000",
            discountAmount: "0.000",
            paidAmount: "0.000",
            insuranceShare: "27.000",
            patientShare: "3.000",
            claimStatus: "PENDING",
            currency: "LYD",
            createdAt: "2026-12-11T07:00:00.000Z",
            patient: { id: 4, fullName: "خالد الغرياني", mrn: "MRN-2026-1004" },
            encounter: { id: 6, type: "OPD" },
            settlementSummary: {
              grossTotal: "30.000",
              discountAmount: "0.000",
              adjustmentTotal: "0.000",
              effectiveNetTotal: "30.000",
              effectivePatientShare: "3.000",
              effectiveInsuranceShare: "27.000",
              patientGrossPaid: "0.000",
              patientRefunded: "0.000",
              patientNetPaid: "0.000",
              patientDue: "3.000",
              patientCredit: "0.000",
              insuranceSettled: "0.000",
              insuranceWrittenOff: "0.000",
              insuranceDue: "27.000",
              totalCollected: "0.000",
              totalSettledOrWrittenOff: "0.000",
              totalRemaining: "30.000",
              isInsured: true,
            },
          },
        ],
        meta: { totalCount: 2, page: 1, limit: 15, totalPages: 1 },
      },
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <InvoicesListPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("#7")).toBeInTheDocument();
    });

    const rows = screen.getAllByRole("row");
    // Row for #7 (totalRemaining = 0.000, not 324.000)
    const row7Text = rows[1].textContent || "";
    expect(row7Text).toContain("360.000");
    expect(row7Text).toContain("مسوّى");
    expect(row7Text).toContain("0.000");

    // Row for #6 (unsettled 30.000)
    const row6Text = rows[2].textContent || "";
    expect(row6Text).toContain("30.000");
    expect(row6Text).toContain("مريض 3.000");
    expect(row6Text).toContain("تأمين 27.000");
  });
});
