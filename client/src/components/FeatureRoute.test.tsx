import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { FeatureRoute } from "./FeatureRoute";
import { normalizeFeatureName, useLicenseStore } from "../stores/licenseStore";
import { apiClient } from "../api/apiClient";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback || _key,
    i18n: { language: "ar" },
  }),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe("FeatureRoute & licenseStore live module sync", () => {
  beforeEach(() => {
    useLicenseStore.getState().reset();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    useLicenseStore.getState().reset();
  });

  it("renders loading indicator while license state is idle/loading", () => {
    useLicenseStore.setState({ licenseState: "loading" });

    render(
      <MemoryRouter>
        <FeatureRoute feature="HR" moduleLabel="الموارد البشرية">
          <div data-testid="protected-hr-page">HR Workspace</div>
        </FeatureRoute>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("feature-route-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("protected-hr-page")).not.toBeInTheDocument();
    expect(screen.queryByTestId("feature-not-licensed")).not.toBeInTheDocument();
  });

  it("silently redirects direct URL access to '/' without revealing unlicensed module names", () => {
    useLicenseStore.setState({
      licenseState: "active",
      edition: "CLINIC",
      features: ["RECEPTION", "BILLING"],
    });

    render(
      <MemoryRouter initialEntries={["/obgyn/anc"]}>
        <Routes>
          <Route
            path="/"
            element={<div data-testid="dashboard-home">Dashboard Home</div>}
          />
          <Route
            path="/obgyn/anc"
            element={
              <FeatureRoute feature="OBGYN" moduleLabel="النساء والولادة">
                <div data-testid="protected-obgyn-page">OBGYN Page</div>
              </FeatureRoute>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("dashboard-home")).toBeInTheDocument();
    expect(screen.queryByTestId("feature-not-licensed")).not.toBeInTheDocument();
    expect(screen.queryByText(/النساء والولادة/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("protected-obgyn-page")).not.toBeInTheDocument();
  });

  it("renders protected page when feature is active (including CDSS -> CDSS_ENGINE alias)", () => {
    useLicenseStore.setState({
      licenseState: "active",
      edition: "HOSPITAL",
      features: ["RECEPTION", "BILLING", "CDSS_ENGINE", "HR"],
    });

    render(
      <MemoryRouter>
        <FeatureRoute feature="CDSS">
          <div data-testid="protected-cdss-page">CDSS Active</div>
        </FeatureRoute>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("protected-cdss-page")).toBeInTheDocument();
    expect(screen.queryByTestId("feature-not-licensed")).not.toBeInTheDocument();
  });

  it("updates store features during refetchLicenseStatus when only modules/features change", async () => {
    useLicenseStore.setState({
      licenseState: "active",
      edition: "CLINIC",
      features: ["RECEPTION", "BILLING"],
      isReadOnly: false,
      details: {
        subscriptionState: "ACTIVE",
        modules: ["RECEPTION", "BILLING"],
      },
    });

    const getSpy = vi.spyOn(apiClient, "get").mockImplementation((url: string) => {
      if (url === "/license/status") {
        return Promise.resolve({
          data: {
            isValid: true,
            machineId: "hw-1",
            subscriptionState: "ACTIVE",
            enforcementMode: "FULL",
            isReadOnly: false,
            modules: ["RECEPTION", "BILLING", "LAB"],
          },
        });
      }
      if (url === "/license/features") {
        return Promise.resolve({
          data: {
            edition: "CLINIC",
            features: ["RECEPTION", "BILLING", "LAB"],
          },
        });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    await useLicenseStore.getState().refetchLicenseStatus();

    expect(getSpy).toHaveBeenCalledWith("/license/status");
    expect(getSpy).toHaveBeenCalledWith("/license/features");
    expect(useLicenseStore.getState().features).toContain("LAB");
    expect(useLicenseStore.getState().hasFeature("LAB")).toBe(true);
    expect(normalizeFeatureName("cdss")).toBe("CDSS_ENGINE");
  });
});
