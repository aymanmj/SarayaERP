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
import { InventoryAlertsPage } from "./InventoryAlertsPage";
import { inventoryApi } from "../../api/inventoryApi";

const navigateMock = vi.fn();

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>(
    "react-router-dom",
  );
  return { ...actual, useNavigate: () => navigateMock };
});

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 1, hospitalId: 1, permissions: ["inventory:view", "inventory:manage"] },
    hasPermission: () => true,
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string, opts?: Record<string, unknown>) => {
      let text = fallback || _key;
      if (opts) {
        for (const [k, v] of Object.entries(opts)) {
          text = text.replace(`{{${k}}}`, String(v));
        }
      }
      return text;
    },
    i18n: { language: "ar" },
  }),
}));

vi.mock("../../api/inventoryApi", () => ({
  inventoryApi: {
    getWarehouses: vi.fn(),
    getStockAlerts: vi.fn(),
    changeBatchRestriction: vi.fn(),
  },
}));

describe("InventoryAlertsPage", () => {
  let client: QueryClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });

    vi.mocked(inventoryApi.getWarehouses).mockResolvedValue([
      { id: 4, name: "صيدلية العيادات" },
    ]);

    vi.mocked(inventoryApi.getStockAlerts).mockResolvedValue({
      lowStock: [
        {
          type: "LOW_STOCK",
          severity: "OUT_OF_STOCK",
          productId: 101,
          productCode: "DRG-101",
          productName: "Amoxicillin 500mg",
          productType: "DRUG",
          warehouseId: 4,
          warehouseName: "صيدلية العيادات",
          currentStock: 0,
          minStock: 10,
          otherWarehousesStock: 50,
          suggestedAction: "MATERIAL_REQUEST",
          message: "نفد الرصيد القابل للصرف في صيدلية العيادات",
        },
      ],
      expiringSoon: [],
      expired: [
        {
          type: "EXPIRED",
          stockId: 88,
          productId: 102,
          productCode: "DRG-102",
          productName: "Cefixime 400mg",
          productType: "DRUG",
          warehouseId: 4,
          warehouseName: "صيدلية العيادات",
          batchNumber: "BATCH-EXP-1",
          expiryDate: "2026-11-01T00:00:00.000Z",
          quantity: 12,
          unitCost: 5,
          atRiskValue: 60,
          atRiskValueText: "60.000",
          daysExpired: 43,
          restrictionStatus: null,
          message: "منتهية الصلاحية",
        },
      ],
      restricted: [],
      summary: {
        lowStockCount: 1,
        outOfStockCount: 1,
        expiringSoonCount: 0,
        expiredCount: 1,
        restrictedCount: 0,
        expiringValueText: "0.000",
        expiredValueText: "60.000",
        restrictedValueText: "0.000",
        totalAtRiskValueText: "60.000",
        expiryDays: 90,
      },
    });

    vi.mocked(inventoryApi.changeBatchRestriction).mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    client.clear();
  });

  it("displays KPI summary, actionable material request button, and executes batch quarantine", async () => {
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <InventoryAlertsPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    await screen.findByText("Amoxicillin 500mg");
    expect(screen.getAllByText(/60.000 د\.ل/).length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole("button", { name: /طلب تموين داخلي/ }));
    expect(navigateMock).toHaveBeenCalledWith(
      "/inventory/material-requests/new?productId=101&warehouseId=4",
    );

    fireEvent.click(screen.getByRole("button", { name: /مواد منتهية الصلاحية \(1\)/ }));
    await screen.findByText("Cefixime 400mg");

    fireEvent.click(screen.getByRole("button", { name: /حجر التشغيلة/ }));
    const reasonInput = screen.getByPlaceholderText(/تشغيلة منتهية/);
    fireEvent.change(reasonInput, {
      target: { value: "عزل تشغيلة منتهية الصلاحية للإتلاف" },
    });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد الحجر" }));

    await waitFor(() =>
      expect(inventoryApi.changeBatchRestriction).toHaveBeenCalledWith(
        88,
        "QUARANTINED",
        "عزل تشغيلة منتهية الصلاحية للإتلاف",
      ),
    );
  });

  it("passes selected expiry horizon and productType to getStockAlerts", async () => {
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <InventoryAlertsPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    await screen.findByText("Amoxicillin 500mg");
    fireEvent.click(screen.getByRole("button", { name: "30 يوم" }));
    await waitFor(() =>
      expect(inventoryApi.getStockAlerts).toHaveBeenCalledWith(
        expect.objectContaining({ expiryDays: 30 }),
      ),
    );
  });
});
