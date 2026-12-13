import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import InventoryReportsHubPage from "./InventoryReportsHubPage";
import { apiClient } from "@/api/apiClient";
import { inventoryApi } from "@/api/inventoryApi";

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 1, hospitalId: 1, permissions: ["reports:manage", "inventory:view"] },
    hasPermission: () => true,
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_k: string, fallback?: string) => fallback || _k,
    i18n: { language: "ar" },
  }),
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: any) => <div>{children}</div>,
  BarChart: ({ children }: any) => <div>{children}</div>,
  Bar: () => null,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
  Cell: () => null,
}));

vi.mock("@/api/apiClient", () => ({
  apiClient: { get: vi.fn() },
}));

vi.mock("@/api/inventoryApi", () => ({
  inventoryApi: {
    getWarehouses: vi.fn(),
    getProductsWithUoms: vi.fn(),
  },
}));

describe("InventoryReportsHubPage", () => {
  let client: QueryClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });

    vi.mocked(inventoryApi.getWarehouses).mockResolvedValue([
      { id: 1, name: "المخزن الرئيسي" },
    ]);
    vi.mocked(inventoryApi.getProductsWithUoms).mockResolvedValue([
      { id: 10, name: "Paracetamol 500mg", code: "DRG-10" },
    ]);

    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === "/reports/inventory/valuation") {
        return {
          data: {
            rows: [
              {
                warehouseId: 1,
                warehouseName: "المخزن الرئيسي",
                productId: 10,
                productCode: "DRG-10",
                productName: "Paracetamol 500mg",
                productType: "DRUG",
                quantity: 100,
                avgUnitCost: 1.5,
                sellPrice: 2.5,
                costValue: 150,
                costValueText: "150.000",
                retailValue: 250,
                retailValueText: "250.000",
                potentialMargin: 100,
                potentialMarginText: "100.000",
              },
            ],
            byWarehouse: [{ warehouseId: 1, warehouseName: "المخزن الرئيسي", costValue: 150 }],
            byProductType: [],
            summary: {
              totalSkus: 1,
              totalUnits: 100,
              totalCostValueText: "150.000",
              totalRetailValueText: "250.000",
              potentialMarginText: "100.000",
            },
          },
        };
      }
      if (url === "/reports/inventory/slow-moving") {
        return {
          data: {
            rows: [
              {
                warehouseId: 1,
                warehouseName: "المخزن الرئيسي",
                productId: 99,
                productCode: "DRG-99",
                productName: "Dead Stock Drug",
                classification: "DEAD_STOCK",
                currentStock: 10,
                outQtyInWindow: 0,
                lastMovementDate: null,
                tiedUpValue: 75,
                tiedUpValueText: "75.000",
              },
            ],
            summary: {
              days: 90,
              deadStockCount: 1,
              slowMovingCount: 0,
              deadStockValueText: "75.000",
              slowMovingValueText: "0.000",
              totalTiedUpValueText: "75.000",
            },
          },
        };
      }
      return { data: {} };
    });
  });

  afterEach(() => {
    cleanup();
    client.clear();
  });

  it("renders valuation KPIs and switches cleanly to slow-moving report", async () => {
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <InventoryReportsHubPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    await screen.findByText("Paracetamol 500mg");
    expect(screen.getAllByText(/150.000 د\.ل/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/250.000 د\.ل/).length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole("button", { name: "الراكد وبطيء الحركة" }));
    await screen.findByText("Dead Stock Drug");
    expect(screen.getAllByText(/75.000 د\.ل/).length).toBeGreaterThanOrEqual(1);
  });
});
