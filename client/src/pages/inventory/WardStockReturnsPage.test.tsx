import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WardStockReturnsPage } from "./WardStockReturnsPage";
import { apiClient } from "../../api/apiClient";

const { user, toast } = vi.hoisted(() => ({
  user: {
    id: 10,
    roles: [] as string[],
    permissions: ["inventory:view", "inventory:manage", "pharmacy:manage"],
  },
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("../../api/apiClient", () => ({
  apiClient: { get: vi.fn(), post: vi.fn() },
}));
vi.mock("../../stores/authStore", () => ({
  useAuthStore: (select: (state: { user: typeof user }) => unknown) =>
    select({ user }),
}));
vi.mock("sonner", () => ({ toast }));

const lookups = {
  warehouses: [{ id: 1, code: "PHARM", name: "الصيدلية الرئيسية" }],
  wards: [{ id: 2, name: "عنبر الجراحة" }],
  products: [
    {
      id: 5,
      code: "CEFT-1G",
      name: "سيفترياكسون 1 جم",
      type: "DRUG",
      costPrice: "8.2500",
    },
  ],
};

const sampleRows = [
  {
    id: 1,
    wardId: 2,
    warehouseId: 1,
    productId: 5,
    batchNumber: "LOT-INTACT",
    expiryDate: "2029-06-01T00:00:00.000Z",
    quantity: "6.000",
    reason: "تغيير الخطة العلاجية",
    sealIntact: true,
    coldChainMaintained: true,
    status: "PENDING_PHARMACIST",
    requestedById: 20,
    reviewedById: null,
    reviewNotes: null,
    createdAt: "2026-12-28T09:00:00.000Z",
    reviewedAt: null,
    ward: { id: 2, name: "عنبر الجراحة" },
    warehouse: { id: 1, name: "الصيدلية الرئيسية" },
    product: { id: 5, code: "CEFT-1G", name: "سيفترياكسون 1 جم" },
    requestedBy: { id: 20, fullName: "ممرضة العنبر" },
    reviewedBy: null,
  },
  {
    id: 2,
    wardId: 2,
    warehouseId: 1,
    productId: 5,
    batchNumber: "LOT-BROKEN",
    expiryDate: "2029-06-01T00:00:00.000Z",
    quantity: "2.000",
    reason: "عبوة مفتوحة",
    sealIntact: false,
    coldChainMaintained: true,
    status: "PENDING_PHARMACIST",
    requestedById: 10,
    reviewedById: null,
    reviewNotes: null,
    createdAt: "2026-12-28T10:00:00.000Z",
    reviewedAt: null,
    ward: { id: 2, name: "عنبر الجراحة" },
    warehouse: { id: 1, name: "الصيدلية الرئيسية" },
    product: { id: 5, code: "CEFT-1G", name: "سيفترياكسون 1 جم" },
    requestedBy: { id: 10, fullName: "الصيدلي نفسه" },
    reviewedBy: null,
  },
];

let client: QueryClient;

beforeEach(() => {
  vi.clearAllMocks();
  user.id = 10;
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
    if (url.includes("lookups")) return { data: lookups };
    return { data: sampleRows };
  });
  vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
});

afterEach(() => {
  cleanup();
  client.clear();
});

const open = () =>
  render(
    <QueryClientProvider client={client}>
      <WardStockReturnsPage />
    </QueryClientProvider>,
  );

describe("WardStockReturnsPage (JCI MMU.3)", () => {
  it("renders KPIs, JCI safety badges, and allows independent pharmacist restock approval", async () => {
    open();
    expect(await screen.findByText("LOT-INTACT")).toBeInTheDocument();
    expect(screen.getByText("ختم سليم")).toBeInTheDocument();
    expect(screen.getByText("ختم مفتوح")).toBeInTheDocument();

    const reviewButtons = screen.getAllByRole("button", {
      name: /مراجعة الصيدلي \(4 عيون\)/,
    });
    fireEvent.click(reviewButtons[0]);

    const approveBtn = await screen.findByRole("button", {
      name: "اعتماد وإعادة للمخزون",
    });
    expect(approveBtn).toBeEnabled();
    fireEvent.click(approveBtn);

    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        "/inventory/governance/ward-returns/1/review",
        { decision: "APPROVE_RESTOCK" },
      ),
    );
  });

  it("blocks self-review (4-eyes) and prevents restock on broken-seal items", async () => {
    open();
    await screen.findByText("LOT-BROKEN");
    const reviewButtons = screen.getAllByRole("button", {
      name: /مراجعة الصيدلي \(4 عيون\)/,
    });
    fireEvent.click(reviewButtons[1]);

    expect(
      await screen.findByText(/يشترط اعتماد صيدلي مستقل مختلف عن مقدم الطلب/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "اعتماد وإعادة للمخزون" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "رفض وتحويل للإتلاف الدوائي" }),
    ).toBeDisabled();
  });

  it("allows an independent pharmacist to reject a broken-seal return for destruction while blocking restock", async () => {
    user.id = 99;
    open();
    await screen.findByText("LOT-BROKEN");
    const reviewButtons = screen.getAllByRole("button", {
      name: /مراجعة الصيدلي \(4 عيون\)/,
    });
    fireEvent.click(reviewButtons[1]);

    expect(
      await screen.findByText(/حظر سلامة دوائية/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "اعتماد وإعادة للمخزون" }),
    ).toBeDisabled();

    fireEvent.click(
      screen.getByRole("button", { name: "رفض وتحويل للإتلاف الدوائي" }),
    );
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        "/inventory/governance/ward-returns/2/review",
        { decision: "REJECT_DESTROY" },
      ),
    );
  });

  it("submits a new ward return request cleanly", async () => {
    open();
    await screen.findByText("LOT-INTACT");
    fireEvent.click(
      screen.getByRole("button", { name: /طلب مرتجع دواء من العنبر/ }),
    );

    fireEvent.change(
      await screen.findByLabelText(/المخزن \/ الصيدلية المستلمة/),
      { target: { value: "1" } },
    );
    fireEvent.change(screen.getByLabelText(/الصنف الدوائي \/ المستلزم/), {
      target: { value: "5" },
    });
    fireEvent.change(screen.getByLabelText(/الكمية المرجعة/), {
      target: { value: "3.500" },
    });
    fireEvent.change(screen.getByLabelText(/سبب الإرجاع/), {
      target: { value: "خروج المريض مبكرًا" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "تسجيل طلب المرتجع" }),
    );

    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        "/inventory/governance/ward-returns",
        expect.objectContaining({
          warehouseId: 1,
          productId: 5,
          quantity: 3.5,
          sealIntact: true,
          coldChainMaintained: true,
        }),
      ),
    );
  });
});
