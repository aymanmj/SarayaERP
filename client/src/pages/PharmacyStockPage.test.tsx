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
import PharmacyStockPage from "./PharmacyStockPage";
import { apiClient } from "@/api/apiClient";
import { useLicenseStore } from "@/stores/licenseStore";

const navigateMock = vi.fn();

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>(
    "react-router-dom",
  );
  return { ...actual, useNavigate: () => navigateMock };
});

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 1, hospitalId: 1, permissions: ["pharmacy:view", "pharmacy:stock:adjust"] },
    hasPermission: () => true,
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback || _key,
    i18n: { language: "ar" },
  }),
}));

vi.mock("@/api/apiClient", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}));

describe("PharmacyStockPage", () => {
  let client: QueryClient;

  beforeEach(() => {
    vi.clearAllMocks();
    useLicenseStore.setState({
      licenseState: "active",
      edition: "HOSPITAL",
      features: ["PHARMACY", "INVENTORY_PROCUREMENT"],
    });
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });

    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === "/pharmacy/stock") {
        return {
          data: [
            {
              id: 101,
              code: "DRG-101",
              name: "Paracetamol 500mg",
              genericName: "Paracetamol",
              strength: "500mg",
              form: "Tablet",
              isControlled: false,
              unitPrice: 2.5,
              stockOnHand: 15,
              pharmacyStock: 20,
              dispensableStock: 15,
              restrictedStock: 5,
              expiredStock: 0,
              otherWarehousesStock: 200,
              minStock: 20,
              nearestExpiryDate: "2027-06-01T00:00:00.000Z",
              stockStatus: "LOW_STOCK",
              pharmacyWarehouseId: 4,
              pharmacyWarehouseName: "صيدلية العيادات",
              pharmacyPolicyConfigured: true,
              batches: [
                {
                  stockId: 11,
                  batchNumber: "B-100",
                  quantity: 15,
                  expiryDate: "2027-06-01T00:00:00.000Z",
                  isExpired: false,
                  isExpiringSoon: false,
                  daysRemaining: 170,
                  restrictionStatus: null,
                  restrictionReason: null,
                  unitCost: 1.2,
                },
              ],
            },
          ],
        };
      }
      if (url === "/pharmacy/source-policy") {
        return {
          data: {
            warehouseId: 4,
            warehouse: { id: 4, name: "صيدلية العيادات", isActive: true },
          },
        };
      }
      if (url === "/pharmacy/source-policy/warehouses") {
        return { data: [{ id: 4, name: "صيدلية العيادات" }] };
      }
      return { data: [] };
    });
  });

  afterEach(() => {
    cleanup();
    client.clear();
  });

  it("renders pharmacy-scoped dispensable balance separated from other warehouses and expands batches for quick adjustment", async () => {
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <PharmacyStockPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    await screen.findByText("Paracetamol 500mg");
    expect(screen.getByText("15.000")).toBeInTheDocument();
    expect(screen.getByText("200.000")).toBeInTheDocument();
    expect(screen.getByText(/محجور\/مسحوب: 5.000/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /التشغيلات \(1\)/ }));
    await screen.findByText("B-100");

    fireEvent.click(screen.getByRole("button", { name: "تسوية التشغيلة" }));
    await screen.findByText("تسوية مخزون الصيدلية");
    expect(screen.getByLabelText("التشغيلة الموجودة")).toHaveValue("B-100");

    fireEvent.click(screen.getByRole("button", { name: /طلب تموين/ }));
    expect(navigateMock).toHaveBeenCalledWith(
      "/inventory/material-requests/new?productId=101&warehouseId=4",
    );
  });

  it("navigates to report and alerts from header actions", async () => {
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <PharmacyStockPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    await screen.findByText("Paracetamol 500mg");
    fireEvent.click(screen.getByRole("button", { name: "تقرير الحركات" }));
    expect(navigateMock).toHaveBeenCalledWith("/pharmacy/stock-report");
    await waitFor(() => {
      fireEvent.click(screen.getByRole("button", { name: "التنبيهات والنواقص" }));
    });
    expect(navigateMock).toHaveBeenCalledWith("/inventory/alerts");
  });
});
