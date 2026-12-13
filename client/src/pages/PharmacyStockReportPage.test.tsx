import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import PharmacyStockReportPage from "./PharmacyStockReportPage";
import { apiClient } from "@/api/apiClient";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_k: string, fallback?: string) => fallback || _k,
    i18n: { language: "ar" },
  }),
}));

vi.mock("@/api/apiClient", () => ({
  apiClient: { get: vi.fn() },
}));

describe("PharmacyStockReportPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === "/pharmacy/stock") {
        return { data: [{ id: 101, name: "Paracetamol", code: "DRG-101" }] };
      }
      if (url === "/pharmacy/stock/transactions") {
        return {
          data: [
            {
              id: 1,
              createdAt: "2026-12-10T10:00:00.000Z",
              type: "IN",
              quantity: 10,
              signedQuantity: 10,
              unitCost: 2,
              totalCost: 20,
              totalCostText: "20.000",
              warehouse: { id: 4, name: "صيدلية العيادات" },
              drug: { id: 101, code: "DRG-101", name: "Paracetamol", strength: null, form: null },
              createdBy: { id: 1, fullName: "Admins" },
              dispenseRecordId: null,
            },
            {
              id: 2,
              createdAt: "2026-12-11T10:00:00.000Z",
              type: "OUT",
              quantity: 3,
              signedQuantity: -3,
              unitCost: 2,
              totalCost: 6,
              totalCostText: "6.000",
              warehouse: { id: 4, name: "صيدلية العيادات" },
              drug: { id: 101, code: "DRG-101", name: "Paracetamol", strength: null, form: null },
              createdBy: { id: 1, fullName: "Admins" },
              dispenseRecordId: 8,
            },
          ],
        };
      }
      return { data: [] };
    });
  });

  afterEach(cleanup);

  it("computes signed net quantity (10 - 3 = 7.000) and Money costs while supporting scope switching", async () => {
    render(
      <MemoryRouter>
        <PharmacyStockReportPage />
      </MemoryRouter>,
    );

    await screen.findByText("10.000");
    expect(screen.getByText("7.000")).toBeInTheDocument();
    expect(screen.getAllByText(/20.000 د\.ل/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/6.000 د\.ل/).length).toBeGreaterThanOrEqual(1);

    fireEvent.change(screen.getByLabelText("نطاق المستودع"), {
      target: { value: "ALL" },
    });

    await waitFor(() =>
      expect(apiClient.get).toHaveBeenCalledWith(
        "/pharmacy/stock/transactions",
        expect.objectContaining({
          params: expect.objectContaining({ scope: "ALL" }),
        }),
      ),
    );
  });
});
