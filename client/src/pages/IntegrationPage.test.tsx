import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import IntegrationPage from "./IntegrationPage";
import { apiClient } from "@/api/apiClient";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_k: string, fallback?: string) => fallback || _k,
    i18n: { language: "ar" },
  }),
}));

vi.mock("@/api/apiClient", () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

describe("IntegrationPage (ASTM E1381/E1394 & HL7 v2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === "/integration/devices") {
        return {
          data: [
            {
              id: 7,
              name: "Cobas 6000",
              type: "LAB",
              protocol: "ASTM_E1394",
              ipAddress: "192.168.1.50",
              port: 6662,
              isActive: true,
              _count: { mappings: 3 },
            },
          ],
        };
      }
      if (url === "/integration/listener-status") {
        return {
          data: {
            listeners: {
              hl7Port: 6661,
              hl7Listening: true,
              astmPort: 6662,
              astmListening: true,
            },
            queue: { waiting: 0, delayed: 0, failed: 0 },
          },
        };
      }
      if (url === "/integration/logs") {
        return {
          data: [
            {
              id: 99,
              direction: "INBOUND",
              messageType: "ASTM_RESULT",
              rawMessage: "H|\\^&|||COBAS6000",
              status: "ERROR",
              errorMessage: "No matching specimen",
              createdAt: "2026-12-23T12:00:00.000Z",
              device: { name: "Cobas 6000", protocol: "ASTM_E1394" },
            },
          ],
        };
      }
      return { data: [] };
    });

    vi.mocked(apiClient.post).mockImplementation(async (url) => {
      if (url === "/integration/devices/7/test-connection") {
        return { data: { reachable: true, latencyMs: 8 } };
      }
      if (url === "/integration/logs/99/retry") {
        return { data: { queued: true, logId: 99, protocol: "ASTM" } };
      }
      return { data: {} };
    });
  });

  afterEach(cleanup);

  it("displays ASTM listener status, tests device TCP reachability, and retries failed inbound logs", async () => {
    render(
      <MemoryRouter>
        <IntegrationPage />
      </MemoryRouter>,
    );

    await screen.findByText("Cobas 6000");
    expect(screen.getByText(":6662")).toBeInTheDocument();
    expect(screen.getByText("ASTM E1381/E1394")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "اختبار" }));
    await screen.findByText(/متاح \(8ms\)/);

    fireEvent.click(screen.getByRole("button", { name: "سجل الرسائل" }));
    await screen.findByText("No matching specimen");

    fireEvent.click(screen.getByRole("button", { name: "إعادة" }));
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith("/integration/logs/99/retry"),
    );
  });
});
