import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import * as pgApi from "../../api/paymentGateway";
import {
  ManualPaymentMethod,
  UnifiedPaymentTerminal,
} from "./UnifiedPaymentTerminal";

vi.mock("../../api/paymentGateway", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/paymentGateway")>();
  return {
    ...actual,
    fetchAvailableGateways: vi.fn(),
    fetchInvoiceGatewayTransactions: vi.fn(),
    initiateGatewayPayment: vi.fn(),
    confirmGatewayOtp: vi.fn(),
    verifyGatewayTransaction: vi.fn(),
    simulateSandboxOutcome: vi.fn(),
  };
});

vi.mock("../HasPermission", () => ({
  HasPermission: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

function TestHarness({
  onSubmitManualPay,
  onOnlinePaid,
}: {
  onSubmitManualPay: () => void;
  onOnlinePaid: () => void;
}) {
  const [amount, setAmount] = useState("150.000");
  const [method, setMethod] = useState<ManualPaymentMethod>("CASH");
  const [reference, setReference] = useState("");

  return (
    <UnifiedPaymentTerminal
      invoice={{
        id: 12,
        paidAmount: 0,
        patient: {
          id: 5,
          fullName: "أحمد محمد",
          mrn: "MRN-12",
          insurancePolicy: null,
        },
      }}
      values={{
        total: 150,
        insurance: 0,
        patient: 150,
        paid: 0,
        dueNow: 150,
        isInsurance: false,
      }}
      amount={amount}
      onAmountChange={setAmount}
      method={method}
      onMethodChange={setMethod}
      reference={reference}
      onReferenceChange={setReference}
      canUsePaymentGateway
      paying={false}
      cancelling={false}
      onSubmitManualPay={onSubmitManualPay}
      onOpenRefunds={vi.fn()}
      onCancelInvoice={vi.fn()}
      onOnlinePaid={onOnlinePaid}
    />
  );
}

describe("UnifiedPaymentTerminal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("switches manual visual tiles (CASH -> CARD -> TRANSFER) with dynamic submit and reference labels", async () => {
    vi.mocked(pgApi.fetchAvailableGateways).mockResolvedValue({
      gateways: [],
      invoiceAssist: null,
    });
    vi.mocked(pgApi.fetchInvoiceGatewayTransactions).mockResolvedValue([]);

    const submitManual = vi.fn();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <TestHarness onSubmitManualPay={submitManual} onOnlinePaid={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("cashier-submit-payment").textContent).toContain(
      "تأكيد واستلام النقدية",
    );

    fireEvent.click(screen.getByTestId("cashier-channel-manual-CARD"));
    expect(screen.getByTestId("cashier-submit-payment").textContent).toContain(
      "تأكيد تحصيل البطاقة (ماكينة POS)",
    );
    expect(screen.getByText("رقم إيصال ماكينة POS")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("cashier-channel-manual-TRANSFER"));
    expect(screen.getByTestId("cashier-submit-payment").textContent).toContain(
      "تأكيد استلام التحويل المصرفي",
    );
    expect(screen.getByText("رقم الحوالة المصرفية")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("cashier-submit-payment"));
    expect(submitManual).toHaveBeenCalledTimes(1);
  });

  it("supports inline gateway tiles for Plutu passive status refresh and Sandbox OTP settlement without modal", async () => {
    vi.mocked(pgApi.fetchAvailableGateways).mockResolvedValue({
      gateways: [
        {
          id: 1,
          provider: "PLUTU",
          mode: "SANDBOX",
          enabledMethods: ["LOCAL_CARD"],
          supportsActiveVerify: false,
        },
        {
          id: 2,
          provider: "SANDBOX_MOCK",
          mode: "SANDBOX",
          enabledMethods: ["SANDBOX_OTP"],
          supportsActiveVerify: true,
        },
      ],
      invoiceAssist: {
        invoiceId: 12,
        dueAmount: "150.000",
        currency: "LYD",
        birthYear: "1990",
        mobileNumber: "0911111111",
      },
    });
    vi.mocked(pgApi.fetchInvoiceGatewayTransactions).mockResolvedValue([]);

    const plutuTx: pgApi.PaymentTransactionDto = {
      id: 90,
      hospitalId: 1,
      invoiceId: 12,
      paymentId: null,
      provider: "PLUTU",
      methodCode: "LOCAL_CARD",
      flowType: "REDIRECT",
      amount: "150.000",
      currency: "LYD",
      status: "PROCESSING",
      idempotencyKey: "gw_plutu_90",
      providerSessionId: "gw_plutu_90",
      gatewayReference: null,
      checkoutUrl: "https://api.plutus.ly/checkout/localbankcards/demo",
      failureCode: null,
      failureReason: null,
      expiresAt: null,
      completedAt: null,
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:00.000Z",
    };
    const sandboxOtpTx: pgApi.PaymentTransactionDto = {
      id: 91,
      hospitalId: 1,
      invoiceId: 12,
      paymentId: null,
      provider: "SANDBOX_MOCK",
      methodCode: "SANDBOX_OTP",
      flowType: "OTP_2STEP",
      amount: "150.000",
      currency: "LYD",
      status: "AWAITING_OTP",
      idempotencyKey: "gw_sbx_91",
      providerSessionId: "sbx_sess_91",
      gatewayReference: null,
      checkoutUrl: null,
      failureCode: null,
      failureReason: null,
      expiresAt: null,
      completedAt: null,
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:00.000Z",
    };

    vi.mocked(pgApi.initiateGatewayPayment)
      .mockResolvedValueOnce(plutuTx)
      .mockResolvedValueOnce(sandboxOtpTx);

    vi.mocked(pgApi.confirmGatewayOtp).mockResolvedValueOnce({
      succeeded: true,
      retryable: false,
      paymentId: 500,
      transaction: {
        ...sandboxOtpTx,
        status: "SUCCEEDED",
        paymentId: 500,
        gatewayReference: "SBX-OTP-91",
      },
    });

    const onOnlinePaid = vi.fn();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <TestHarness onSubmitManualPay={vi.fn()} onOnlinePaid={onOnlinePaid} />
      </QueryClientProvider>,
    );

    const plutuTile = await screen.findByTestId(
      "cashier-channel-gateway-PLUTU-LOCAL_CARD",
    );
    fireEvent.click(plutuTile);

    fireEvent.click(screen.getByTestId("cashier-online-initiate-btn"));
    expect(
      await screen.findByTestId("cashier-online-refresh-status-btn"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("cashier-online-verify-btn")).toBeNull();

    fireEvent.click(
      screen.getByTestId("cashier-channel-gateway-SANDBOX_MOCK-SANDBOX_OTP"),
    );
    fireEvent.click(screen.getByTestId("cashier-online-initiate-btn"));

    const otpInput = await screen.findByTestId("cashier-online-otp-input");
    fireEvent.change(otpInput, { target: { value: "111111" } });
    fireEvent.click(screen.getByTestId("cashier-online-otp-confirm-btn"));

    await waitFor(() => {
      expect(pgApi.confirmGatewayOtp).toHaveBeenCalledWith(91, "111111");
      expect(onOnlinePaid).toHaveBeenCalledTimes(1);
    });
  });
});
