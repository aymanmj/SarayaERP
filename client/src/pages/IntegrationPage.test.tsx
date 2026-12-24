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
    put: vi.fn(),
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
      if (url === "/notifications/messaging/channels") {
        return {
          data: [
            {
              channel: "SMTP",
              isEnabled: false,
              publicConfig: { host: "", port: 587 },
              hasCredentials: false,
              credentialKeys: [],
              envFallbackAvailable: false,
              updatedAt: null,
            },
            {
              channel: "TELEGRAM",
              isEnabled: true,
              publicConfig: { defaultChatId: "-100123" },
              hasCredentials: true,
              credentialKeys: ["botToken"],
              envFallbackAvailable: false,
              updatedAt: "2026-12-24T00:00:00.000Z",
            },
            {
              channel: "SMS_HTTP",
              isEnabled: false,
              publicConfig: {},
              hasCredentials: false,
              credentialKeys: [],
              envFallbackAvailable: false,
              updatedAt: null,
            },
            {
              channel: "WHATSAPP_CLOUD",
              isEnabled: false,
              publicConfig: {},
              hasCredentials: false,
              credentialKeys: [],
              envFallbackAvailable: false,
              updatedAt: null,
            },
          ],
        };
      }
      if (url === "/notifications/messaging/logs") {
        return {
          data: {
            items: [
              {
                id: 501,
                hospitalId: 1,
                channel: "TELEGRAM",
                recipient: "123456",
                subject: "Test",
                body: "Body",
                eventType: "MANUAL_TEST",
                status: "FAILED",
                providerMessageId: null,
                errorMessage: "Bad chat_id",
                attempts: 1,
                sentAt: null,
                createdAt: "2026-12-24T00:10:00.000Z",
                updatedAt: "2026-12-24T00:10:00.000Z",
              },
            ],
            summary: {
              total: 1,
              sent: 0,
              failed: 1,
              queued: 0,
              skipped: 0,
              pending: 0,
            },
          },
        };
      }
      return { data: [] };
    });

    vi.mocked(apiClient.put).mockImplementation(async (url) => {
      if (url === "/notifications/messaging/channels/TELEGRAM") {
        return {
          data: {
            channel: "TELEGRAM",
            isEnabled: true,
            publicConfig: { defaultChatId: "-100999" },
            hasCredentials: true,
            credentialKeys: ["botToken"],
            envFallbackAvailable: false,
            updatedAt: "2026-12-24T00:20:00.000Z",
          },
        };
      }
      return { data: {} };
    });

    vi.mocked(apiClient.post).mockImplementation(async (url) => {
      if (url === "/integration/devices/7/test-connection") {
        return { data: { reachable: true, latencyMs: 8 } };
      }
      if (url === "/integration/logs/99/retry") {
        return { data: { queued: true, logId: 99, protocol: "ASTM" } };
      }
      if (url === "/notifications/messaging/channels/TELEGRAM/test") {
        return { data: { id: 502, status: "SENT", providerMessageId: "88" } };
      }
      if (url === "/notifications/messaging/logs/501/retry") {
        return { data: { id: 501, status: "SENT", providerMessageId: "99" } };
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

  it("manages Messaging Hub channels, sends a test message, and retries failed delivery logs", async () => {
    render(
      <MemoryRouter>
        <IntegrationPage />
      </MemoryRouter>,
    );

    await screen.findByText("Cobas 6000");
    fireEvent.click(screen.getByRole("button", { name: "الرسائل والإشعارات" }));

    await screen.findByText("تيليجرام (Telegram Bot)");
    await screen.findByText("Bad chat_id");

    fireEvent.change(
      screen.getByLabelText("معرّف قناة العمليات الافتراضية (Default Chat ID)"),
      { target: { value: "-100999" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "حفظ Telegram" }));
    await waitFor(() =>
      expect(apiClient.put).toHaveBeenCalledWith(
        "/notifications/messaging/channels/TELEGRAM",
        expect.objectContaining({
          isEnabled: true,
          publicConfig: { defaultChatId: "-100999" },
        }),
      ),
    );

    fireEvent.change(screen.getByLabelText("مستلم اختبار TELEGRAM"), {
      target: { value: "777888" },
    });
    fireEvent.click(screen.getByRole("button", { name: "اختبار Telegram" }));
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        "/notifications/messaging/channels/TELEGRAM/test",
        { recipient: "777888", message: undefined },
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "إعادة إرسال" }));
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        "/notifications/messaging/logs/501/retry",
      ),
    );
  });
});
