import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MainLayout } from "./MainLayout";
import { DashboardPage } from "../pages/DashboardPage";
import ReportsDashboardPage from "../pages/ReportsDashboardPage";
import { useAuthStore } from "../stores/authStore";
import { useLicenseStore } from "../stores/licenseStore";
import { apiClient } from "../api/apiClient";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: unknown) =>
      typeof fallback === "string" ? fallback : _key,
    i18n: { language: "ar", changeLanguage: vi.fn() },
  }),
}));

vi.mock("../stores/socketStore", () => ({
  useSocketStore: () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
    connected: false,
  }),
}));

vi.mock("../components/NotificationBell", () => ({
  NotificationBell: () => <div data-testid="notification-bell" />,
}));

vi.mock("../components/LanguageSwitcher", () => ({
  LanguageSwitcher: () => <div data-testid="language-switcher" />,
}));

vi.mock("../components/ThemeSwitcher", () => ({
  ThemeSwitcher: () => <div data-testid="theme-switcher" />,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  AreaChart: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PieChart: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  Area: () => null,
  Pie: () => null,
  Cell: () => null,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
  Legend: () => null,
}));

const CLINIC_FEATURES = ["RECEPTION", "BILLING", "LAB", "PHARMACY"];

describe("WP-PKG-4 Modular Silent UI Isolation (CLINIC plan)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({
      user: {
        id: 1,
        username: "admin",
        fullName: "مدير العيادة",
        hospitalId: 1,
        roles: ["ADMIN"],
        permissions: [],
      } as never,
      accessibleBranches: [],
      currentBranchId: 1,
    });
    useLicenseStore.setState({
      licenseState: "active",
      edition: "CLINIC",
      features: CLINIC_FEATURES,
      isReadOnly: false,
      details: {
        isValid: true,
        machineId: "hw-clinic",
        plan: "CLINIC",
        modules: CLINIC_FEATURES,
      } as never,
      fetchLicenseStatus: vi.fn().mockResolvedValue(undefined) as never,
    });
    vi.spyOn(apiClient, "get").mockImplementation((url: string) => {
      if (url === "/dashboard/stats") {
        return Promise.resolve({
          data: {
            activeInpatients: 0,
            occupiedBeds: 0,
            totalBeds: 0,
            occupancyRate: 0,
            appointmentsToday: 12,
            todayRevenue: 500,
            lowStockCount: 3,
            hasRevenueAccess: true,
          },
        });
      }
      if (url === "/license/info") {
        return Promise.resolve({ data: { details: null } });
      }
      return Promise.resolve({ data: [] });
    });
  });

  afterEach(() => {
    cleanup();
    useLicenseStore.getState().reset();
  });

  it("hides unlicensed sections in MainLayout sidebar for CLINIC edition", () => {
    render(
      <MemoryRouter>
        <MainLayout />
      </MemoryRouter>,
    );

    // Core allowed sections stay visible
    expect(screen.getByText("التشغيل السريري")).toBeInTheDocument();
    expect(screen.getByText("الإيرادات والخزينة")).toBeInTheDocument();

    // Unlicensed module sections are completely absent
    expect(screen.queryByText("العمليات الجراحية")).not.toBeInTheDocument();
    expect(screen.queryByText("الموارد البشرية")).not.toBeInTheDocument();
    expect(screen.queryByText("المحاسبة العامة")).not.toBeInTheDocument();
    expect(
      screen.queryByText("التأمين الصحي والمطالبات"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("الجودة وسلامة المريض"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("الأرشيف الإلكتروني")).not.toBeInTheDocument();
    expect(screen.queryByText("الأصول والصيانة")).not.toBeInTheDocument();
  });

  it("hides bed occupancy and unlicensed quick cards on DashboardPage for CLINIC", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <DashboardPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("مواعيد اليوم")).toBeInTheDocument();
    expect(screen.queryByText("المرضى المنومين")).not.toBeInTheDocument();
    expect(screen.queryByText("إدارة الأسرة")).not.toBeInTheDocument();
    expect(screen.queryByText("مكتب الدخول")).not.toBeInTheDocument();
    expect(
      screen.queryByText("لوحات تحكم متقدمة"),
    ).not.toBeInTheDocument();
  });

  it("hides bed occupancy and inventory hub cards on ReportsDashboardPage for CLINIC", async () => {
    render(
      <MemoryRouter>
        <ReportsDashboardPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText("إجمالي المرضى")).toBeInTheDocument();
    expect(screen.queryByText("إشغال الأسرة")).not.toBeInTheDocument();
    expect(
      screen.queryByText("تقارير المخزون والصيدلية (6 تقارير)"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("تقرير حركات مخزون الصيدلية"),
    ).toBeInTheDocument();
  });
});
