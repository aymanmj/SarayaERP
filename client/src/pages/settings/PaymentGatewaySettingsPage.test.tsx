import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import PaymentGatewaySettingsPage from "./PaymentGatewaySettingsPage";
import * as pgApi from "../../api/paymentGateway";

vi.mock("../../api/paymentGateway", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/paymentGateway")>();
  return {
    ...actual,
    fetchGatewayConfigs: vi.fn(),
    upsertGatewayConfig: vi.fn(),
    testGatewayConfig: vi.fn(),
    fetchHospitalGatewayTransactions: vi.fn(),
    verifyPendingGatewayTransactions: vi.fn(),
    verifyGatewayTransaction: vi.fn(),
  };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

function renderPage() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <PaymentGatewaySettingsPage />
    </QueryClientProvider>,
  );
}

describe("PaymentGatewaySettingsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders masked credentials, locks SANDBOX_MOCK to SANDBOX, saves Plutu config, and runs test", async () => {
    vi.mocked(pgApi.fetchGatewayConfigs).mockResolvedValue({
      configs: [
        {
          id: 1,
          hospitalId: 1,
          provider: "PLUTU",
          mode: "SANDBOX",
          isActive: true,
          credentialsMask: "********9876",
          publicConfig: {
            baseUrl: "https://api.plutus.ly/api/v1/transaction",
            merchantLabel: null,
          },
          configuredSecrets: {
            apiKey: "********9876",
            accessToken: "********4321",
          },
          enabledMethods: ["SADAD", "EDFALI"],
          settlementBankAccountId: 10,
          settlementBankAccount: {
            id: 10,
            bankName: "مصرف التجارة والتنمية",
            accountNumber: "011-9988",
            accountId: 405,
            isActive: true,
          },
          webhookUrl: "https://demo.alsarayatech.ly/api/webhooks/payments/plutu/1",
          updatedAt: "2026-12-07T18:00:00.000Z",
        },
        {
          id: 2,
          hospitalId: 1,
          provider: "SANDBOX_MOCK",
          mode: "SANDBOX",
          isActive: true,
          credentialsMask: "dbox********",
          publicConfig: {
            baseUrl: null,
            merchantLabel: "مستشفى السرايا - اختبار",
          },
          configuredSecrets: {
            webhookSecret: "********7788",
          },
          enabledMethods: ["SANDBOX_OTP"],
          settlementBankAccountId: null,
          settlementBankAccount: null,
          webhookUrl: "https://demo.alsarayatech.ly/api/webhooks/payments/sandbox_mock/1",
          updatedAt: "2026-12-07T18:00:00.000Z",
        },
      ],
      bankAccounts: [
        {
          id: 10,
          bankName: "مصرف التجارة والتنمية",
          accountNumber: "011-9988",
          accountId: 405,
        },
      ],
    });

    vi.mocked(pgApi.upsertGatewayConfig).mockResolvedValue({
      id: 1,
      hospitalId: 1,
      provider: "PLUTU",
      mode: "LIVE",
      isActive: true,
      credentialsMask: "********1234",
      publicConfig: {
        baseUrl: "https://api.plutus.ly/api/v1/transaction",
        merchantLabel: null,
      },
      configuredSecrets: {
        apiKey: "********1234",
        accessToken: "********4321",
      },
      enabledMethods: ["SADAD", "EDFALI"],
      settlementBankAccountId: 10,
      settlementBankAccount: null,
      webhookUrl: "https://demo.alsarayatech.ly/api/webhooks/payments/plutu/1",
      updatedAt: "2026-12-07T18:05:00.000Z",
    });

    vi.mocked(pgApi.testGatewayConfig).mockResolvedValue({
      ok: true,
      message: "صيغة مفاتيح بلوتو (Plutu) صالحة ومكتملة",
      checkedAt: "2026-12-07T18:05:00.000Z",
    });

    renderPage();

    const plutuCard = await screen.findByTestId("gateway-card-PLUTU");
    expect(within(plutuCard).getByText("********4321")).toBeTruthy();

    // Non-secret fields & custom method selection persist across load / refresh
    const plutuBaseUrlInput = within(plutuCard).getByPlaceholderText(
      "https://api.plutus.ly/api/v1/transaction",
    ) as HTMLInputElement;
    expect(plutuBaseUrlInput.value).toBe(
      "https://api.plutus.ly/api/v1/transaction",
    );

    const sandboxCard = screen.getByTestId("gateway-card-SANDBOX_MOCK");
    const merchantInput = within(sandboxCard).getByPlaceholderText(
      "مثال: مستشفى السرايا - Sandbox",
    ) as HTMLInputElement;
    expect(merchantInput.value).toBe("مستشفى السرايا - اختبار");
    expect(within(sandboxCard).getByText("********7788")).toBeTruthy();

    const sandboxModeSelect = screen.getByLabelText(
      "وضع التشغيل لمزود SANDBOX_MOCK",
    ) as HTMLSelectElement;
    expect(sandboxModeSelect.disabled).toBe(true);
    expect(sandboxModeSelect.querySelector('option[value="LIVE"]')).toBeNull();

    const testBtn = within(plutuCard).getByRole("button", {
      name: /فحص الإعدادات/i,
    });
    fireEvent.click(testBtn);
    await waitFor(() => {
      expect(pgApi.testGatewayConfig).toHaveBeenCalledWith("PLUTU");
    });

    const plutuModeSelect = screen.getByLabelText(
      "وضع التشغيل لمزود PLUTU",
    ) as HTMLSelectElement;
    fireEvent.change(plutuModeSelect, { target: { value: "LIVE" } });

    const apiKeyInput = within(plutuCard).getByLabelText(
      /API Key \(X-API-KEY\)/i,
    ) as HTMLInputElement;
    fireEvent.change(apiKeyInput, { target: { value: "live_plutu_key_1234" } });

    const saveButtons = screen.getAllByRole("button", { name: /حفظ الإعدادات/i });
    fireEvent.click(saveButtons[1]);

    await waitFor(() => {
      expect(pgApi.upsertGatewayConfig).toHaveBeenCalledWith(
        "PLUTU",
        expect.objectContaining({
          mode: "LIVE",
          isActive: true,
          settlementBankAccountId: 10,
          credentials: {
            apiKey: "live_plutu_key_1234",
            baseUrl: "https://api.plutus.ly/api/v1/transaction",
          },
        }),
      );
    });
  });

  it("opens reconciliation tab, renders summary KPIs and exception badges, and runs bulk verify", async () => {
    vi.mocked(pgApi.fetchGatewayConfigs).mockResolvedValue({
      configs: [],
      bankAccounts: [],
    });
    vi.mocked(pgApi.fetchHospitalGatewayTransactions).mockResolvedValue({
      transactions: [
        {
          id: 501,
          hospitalId: 1,
          invoiceId: 7,
          paymentId: null,
          provider: "SANDBOX_MOCK",
          methodCode: "SANDBOX_OTP",
          flowType: "OTP_2STEP",
          amount: "45.500",
          currency: "LYD",
          status: "FAILED",
          idempotencyKey: "k-501",
          providerSessionId: "s-501",
          gatewayReference: null,
          checkoutUrl: null,
          failureCode: "OVERPAYMENT_BLOCKED",
          failureReason: "Overpayment blocked",
          expiresAt: null,
          completedAt: null,
          createdAt: "2026-12-23T12:00:00.000Z",
          updatedAt: "2026-12-23T12:00:00.000Z",
          invoice: {
            id: 7,
            totalAmount: "45.500",
            status: "PAID",
            patientName: "خالد سالم",
            patientMrn: "MRN-7",
          },
        },
      ],
      summary: {
        totalCount: 1,
        succeededCount: 0,
        pendingCount: 1,
        failedCount: 1,
        exceptionCount: 1,
        succeededTotalText: "0.000",
        pendingTotalText: "45.500",
      },
    });
    vi.mocked(pgApi.verifyPendingGatewayTransactions).mockResolvedValue({
      checked: 1,
      settled: 1,
      stillPending: 0,
      failed: 0,
      results: [{ txId: 502, status: "SUCCEEDED" }],
    });

    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "المصالحة ومتابعة المعاملات" }),
    );
    await screen.findByText("OVERPAYMENT_BLOCKED");
    expect(screen.getAllByText(/45.500 د\.ل/).length).toBeGreaterThanOrEqual(1);

    fireEvent.click(
      screen.getByRole("button", { name: "التحقق الجماعي من المعلّق" }),
    );
    await waitFor(() =>
      expect(pgApi.verifyPendingGatewayTransactions).toHaveBeenCalledWith(20),
    );
  });
});
