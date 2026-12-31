import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { MainLayout } from "./MainLayout";

const { authState, licenseState, socketState } = vi.hoisted(() => ({
  authState: {
    user: {
      id: 10,
      fullName: "د. هناء سالم",
      roles: ["DOCTOR"],
      permissions: ["obgyn:view", "obgyn:manage", "clinical:encounters:view"],
    },
    logout: vi.fn(),
    accessibleBranches: [],
    currentBranchId: 1,
    switchBranch: vi.fn(),
    refreshPermissions: vi.fn().mockResolvedValue(undefined),
    isSwitchingBranch: false,
  },
  licenseState: {
    fetchLicenseStatus: vi.fn(),
    isModuleEnabled: (mod: string) => mod.toUpperCase() === "OBGYN",
    details: null,
    licenseState: "active",
    features: ["OBGYN"],
  },
  socketState: {
    connect: vi.fn(),
    disconnect: vi.fn(),
  },
}));

vi.mock("../stores/authStore", () => ({
  useAuthStore: (selector: (s: typeof authState) => unknown) => selector(authState),
}));
vi.mock("../stores/licenseStore", () => ({
  useLicenseStore: (selector: (s: typeof licenseState) => unknown) => selector(licenseState),
}));
vi.mock("../stores/socketStore", () => ({
  useSocketStore: () => socketState,
}));
vi.mock("../components/NotificationBell", () => ({
  NotificationBell: () => <div data-testid="notification-bell" />,
}));
vi.mock("../components/LanguageSwitcher", () => ({
  LanguageSwitcher: () => <div data-testid="language-switcher" />,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback || _key,
    i18n: { language: "ar" },
  }),
}));

describe("MainLayout OB-GYN navigation and theme switcher", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows dedicated OB-GYN & Fertility section with all 4 routes for authorized OB-GYN doctors and mounts ThemeSwitcher", () => {
    render(
      <MemoryRouter initialEntries={["/obgyn/anc"]}>
        <Routes>
          <Route element={<MainLayout />}>
            <Route path="/obgyn/anc" element={<div>ANC Workspace</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("theme-switcher-trigger")).toBeInTheDocument();
    expect(screen.getByTestId("menu-section-obgyn")).toBeInTheDocument();

    expect(screen.getByText("متابعة الحمل (ANC)").closest("a")).toHaveAttribute(
      "href",
      "/obgyn/anc",
    );
    expect(screen.getByText("تسجيل ولادة (OB/GYN)").closest("a")).toHaveAttribute(
      "href",
      "/obgyn/deliveries/new",
    );
    expect(screen.getByText("الحقن المجهري (IVF)").closest("a")).toHaveAttribute(
      "href",
      "/obgyn/fertility",
    );
    expect(screen.getByText("أمراض الذكورة والعقم").closest("a")).toHaveAttribute(
      "href",
      "/andrology",
    );

    fireEvent.click(screen.getByTestId("theme-switcher-trigger"));
    expect(screen.getByTestId("theme-option-clinical-emerald")).toBeInTheDocument();
  });

  it("highlights only the active child report route and not parent /reports", () => {
    const prevUser = authState.user;
    const prevIsModuleEnabled = licenseState.isModuleEnabled;
    const prevFeatures = licenseState.features;
    authState.user = {
      id: 1,
      fullName: "مدير النظام",
      roles: ["ADMIN"],
      permissions: ["acc:reports:view", "inventory:view"],
    };
    licenseState.isModuleEnabled = (mod: string) =>
      ["OBGYN", "INVENTORY_PROCUREMENT"].includes(mod.toUpperCase());
    licenseState.features = ["OBGYN", "INVENTORY_PROCUREMENT"];

    try {
      render(
        <MemoryRouter initialEntries={["/reports/inventory-pharmacy"]}>
          <Routes>
            <Route element={<MainLayout />}>
              <Route
                path="/reports/inventory-pharmacy"
                element={<div>Inventory Reports</div>}
              />
            </Route>
          </Routes>
        </MemoryRouter>,
      );

      const parentLink = screen
        .getByText("لوحة التقارير والتحليلات")
        .closest("a");
      expect(parentLink).not.toHaveClass("saraya-sidebar-link-active");

      const childLinks = screen
        .getAllByText("تقارير المخزون والصيدلية")
        .map((el) => el.closest("a"));
      expect(
        childLinks.some((a) =>
          a?.classList.contains("saraya-sidebar-link-active"),
        ),
      ).toBe(true);
    } finally {
      authState.user = prevUser;
      licenseState.isModuleEnabled = prevIsModuleEnabled;
      licenseState.features = prevFeatures;
    }
  });

  it("separates HR and Accounting sidebars strictly and exposes standalone Payroll and Self-Service sections", () => {
    const prevUser = authState.user;
    const prevIsModuleEnabled = licenseState.isModuleEnabled;
    const prevFeatures = licenseState.features;

    licenseState.isModuleEnabled = (mod: string) =>
      ["ACCOUNTS", "HR"].includes(mod.toUpperCase());
    licenseState.features = ["ACCOUNTS", "HR"];

    try {
      // 1. ACCOUNTANT sees Payroll, Accounting, Self-Service — NEVER Human Resources
      authState.user = {
        id: 22,
        fullName: "محاسب المؤسسة",
        roles: ["ACCOUNTANT"],
        permissions: [
          "acc:dashboard:view",
          "payroll:view",
          "payroll:approve",
          "hr:self:view",
        ],
      };

      const { unmount } = render(
        <MemoryRouter initialEntries={["/payroll"]}>
          <Routes>
            <Route element={<MainLayout />}>
              <Route path="/payroll" element={<div>Payroll Workspace</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );

      expect(screen.getByTestId("menu-section-payroll")).toBeInTheDocument();
      expect(screen.getByTestId("menu-section-accounting")).toBeInTheDocument();
      expect(screen.getByTestId("menu-section-selfService")).toBeInTheDocument();
      expect(screen.queryByTestId("menu-section-humanResources")).not.toBeInTheDocument();
      expect(screen.getByText("كشوفات الرواتب والأجور").closest("a")).toHaveAttribute(
        "href",
        "/payroll",
      );
      unmount();

      // 2. HR_MANAGER sees Human Resources, Payroll, Self-Service — NEVER Accounting
      authState.user = {
        id: 23,
        fullName: "مدير الموارد البشرية",
        roles: ["HR_MANAGER"],
        permissions: [
          "hr:employees:view",
          "payroll:prepare",
          "payroll:view",
          "hr:self:view",
        ],
      };

      render(
        <MemoryRouter initialEntries={["/payroll"]}>
          <Routes>
            <Route element={<MainLayout />}>
              <Route path="/payroll" element={<div>Payroll Workspace</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );

      expect(screen.getByTestId("menu-section-humanResources")).toBeInTheDocument();
      expect(screen.getByTestId("menu-section-payroll")).toBeInTheDocument();
      expect(screen.getByTestId("menu-section-selfService")).toBeInTheDocument();
      expect(screen.queryByTestId("menu-section-accounting")).not.toBeInTheDocument();
    } finally {
      authState.user = prevUser;
      licenseState.isModuleEnabled = prevIsModuleEnabled;
      licenseState.features = prevFeatures;
    }
  });

  it("hides Self-Service (/my-hr) silently when HR module is not enabled (e.g. CLINIC tier)", () => {
    const prevUser = authState.user;
    const prevIsModuleEnabled = licenseState.isModuleEnabled;
    const prevFeatures = licenseState.features;

    authState.user = {
      id: 99,
      fullName: "مدير عيادة",
      roles: ["ADMIN"],
      permissions: ["hr:self:view", "dashboard:view"],
    };
    licenseState.isModuleEnabled = (mod: string) =>
      mod.toUpperCase() === "RECEPTION";
    licenseState.features = ["RECEPTION"];

    try {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route element={<MainLayout />}>
              <Route path="/" element={<div>Clinic Dashboard</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );

      expect(screen.queryByTestId("menu-section-selfService")).not.toBeInTheDocument();
      expect(screen.queryByTestId("menu-section-payroll")).not.toBeInTheDocument();
      expect(screen.queryByTestId("menu-section-humanResources")).not.toBeInTheDocument();
    } finally {
      authState.user = prevUser;
      licenseState.isModuleEnabled = prevIsModuleEnabled;
      licenseState.features = prevFeatures;
    }
  });
});
