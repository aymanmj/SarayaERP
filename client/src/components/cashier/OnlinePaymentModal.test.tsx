import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OnlinePaymentModal } from "./OnlinePaymentModal";
import * as pgApi from "../../api/paymentGateway";
import { queryKeys } from "../../lib/queryKeys";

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

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

describe("OnlinePaymentModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("runs 2-step OTP flow, handles retryable error, settles on confirm, and invalidates cashier worklist", async () => {
    vi.mocked(pgApi.fetchAvailableGateways).mockResolvedValue({
      gateways: [
        {
          id: 1,
          provider: "SANDBOX_MOCK",
          mode: "SANDBOX",
          enabledMethods: ["SANDBOX_OTP", "SANDBOX_REDIRECT"],
          supportsActiveVerify: true,
        },
      ],
      invoiceAssist: {
        invoiceId: 501,
        dueAmount: "45.500",
        currency: "LYD",
        birthYear: "1991",
        mobileNumber: "0912345678",
      },
    });
    vi.mocked(pgApi.fetchInvoiceGatewayTransactions).mockResolvedValue([]);
    vi.mocked(pgApi.initiateGatewayPayment).mockResolvedValue({
      id: 71,
      hospitalId: 1,
      invoiceId: 501,
      paymentId: null,
      provider: "SANDBOX_MOCK",
      methodCode: "SANDBOX_OTP",
      flowType: "OTP_2STEP",
      amount: "45.500",
      currency: "LYD",
      status: "AWAITING_OTP",
      idempotencyKey: "gw_71",
      providerSessionId: "sbx_sess_71",
      gatewayReference: null,
      checkoutUrl: null,
      failureCode: null,
      failureReason: null,
      expiresAt: null,
      completedAt: null,
      createdAt: "2026-12-07T18:00:00.000Z",
      updatedAt: "2026-12-07T18:00:00.000Z",
    });

    vi.mocked(pgApi.confirmGatewayOtp)
      .mockResolvedValueOnce({
        succeeded: false,
        retryable: true,
        message: "رمز غير صحيح",
        transaction: {
          id: 71,
          hospitalId: 1,
          invoiceId: 501,
          paymentId: null,
          provider: "SANDBOX_MOCK",
          methodCode: "SANDBOX_OTP",
          flowType: "OTP_2STEP",
          amount: "45.500",
          currency: "LYD",
          status: "AWAITING_OTP",
          idempotencyKey: "gw_71",
          providerSessionId: "sbx_sess_71",
          gatewayReference: null,
          checkoutUrl: null,
          failureCode: "INVALID_OTP",
          failureReason: "رمز غير صحيح",
          expiresAt: null,
          completedAt: null,
          createdAt: "2026-12-07T18:00:00.000Z",
          updatedAt: "2026-12-07T18:00:10.000Z",
        },
      })
      .mockResolvedValueOnce({
        succeeded: true,
        retryable: false,
        paymentId: 901,
        transaction: {
          id: 71,
          hospitalId: 1,
          invoiceId: 501,
          paymentId: 901,
          provider: "SANDBOX_MOCK",
          methodCode: "SANDBOX_OTP",
          flowType: "OTP_2STEP",
          amount: "45.500",
          currency: "LYD",
          status: "SUCCEEDED",
          idempotencyKey: "gw_71",
          providerSessionId: "sbx_sess_71",
          gatewayReference: "SBX-OTP-71",
          checkoutUrl: null,
          failureCode: null,
          failureReason: null,
          expiresAt: null,
          completedAt: "2026-12-07T18:00:20.000Z",
          createdAt: "2026-12-07T18:00:00.000Z",
          updatedAt: "2026-12-07T18:00:20.000Z",
        },
      });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const onPaid = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <OnlinePaymentModal
          isOpen
          invoiceId={501}
          patientName="سالم محمد"
          dueAmount="45.500"
          onClose={vi.fn()}
          onPaid={onPaid}
        />
      </QueryClientProvider>,
    );

    const initBtn = await screen.findByTestId("online-initiate-btn");
    fireEvent.click(initBtn);

    const otpInput = await screen.findByTestId("online-otp-input");
    fireEvent.change(otpInput, { target: { value: "999999" } });
    fireEvent.click(screen.getByTestId("online-otp-confirm-btn"));

    await waitFor(() => {
      expect(screen.getByText("رمز غير صحيح")).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId("online-otp-input"), {
      target: { value: "111111" },
    });
    fireEvent.click(screen.getByTestId("online-otp-confirm-btn"));

    await waitFor(() => {
      expect(onPaid).toHaveBeenCalledTimes(1);
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.cashier.worklist,
    });
  });

  it("supports REDIRECT flow with verify button and sandbox simulation", async () => {
    vi.mocked(pgApi.fetchAvailableGateways).mockResolvedValue({
      gateways: [
        {
          id: 1,
          provider: "SANDBOX_MOCK",
          mode: "SANDBOX",
          enabledMethods: ["SANDBOX_REDIRECT"],
          supportsActiveVerify: true,
        },
      ],
      invoiceAssist: {
        invoiceId: 502,
        dueAmount: "100.000",
        currency: "LYD",
        birthYear: null,
        mobileNumber: null,
      },
    });
    vi.mocked(pgApi.fetchInvoiceGatewayTransactions).mockResolvedValue([]);
    vi.mocked(pgApi.initiateGatewayPayment).mockResolvedValue({
      id: 72,
      hospitalId: 1,
      invoiceId: 502,
      paymentId: null,
      provider: "SANDBOX_MOCK",
      methodCode: "SANDBOX_REDIRECT",
      flowType: "REDIRECT",
      amount: "100.000",
      currency: "LYD",
      status: "PROCESSING",
      idempotencyKey: "gw_72",
      providerSessionId: "sbx_sess_72",
      gatewayReference: null,
      checkoutUrl: "https://sandbox.local/checkout/72",
      failureCode: null,
      failureReason: null,
      expiresAt: null,
      completedAt: null,
      createdAt: "2026-12-07T18:00:00.000Z",
      updatedAt: "2026-12-07T18:00:00.000Z",
    });
    vi.mocked(pgApi.simulateSandboxOutcome).mockResolvedValue({
      succeeded: true,
      paymentId: 902,
      transaction: {
        id: 72,
        hospitalId: 1,
        invoiceId: 502,
        paymentId: 902,
        provider: "SANDBOX_MOCK",
        methodCode: "SANDBOX_REDIRECT",
        flowType: "REDIRECT",
        amount: "100.000",
        currency: "LYD",
        status: "SUCCEEDED",
        idempotencyKey: "gw_72",
        providerSessionId: "sbx_sess_72",
        gatewayReference: "SBX-SIM-72",
        checkoutUrl: null,
        failureCode: null,
        failureReason: null,
        expiresAt: null,
        completedAt: "2026-12-07T18:01:00.000Z",
        createdAt: "2026-12-07T18:00:00.000Z",
        updatedAt: "2026-12-07T18:01:00.000Z",
      },
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const onPaid = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <OnlinePaymentModal
          isOpen
          invoiceId={502}
          patientName="ليلى حسن"
          dueAmount="100.000"
          onClose={vi.fn()}
          onPaid={onPaid}
        />
      </QueryClientProvider>,
    );

    const initBtn = await screen.findByTestId("online-initiate-btn");
    fireEvent.click(initBtn);

    const simSuccess = await screen.findByTestId("sandbox-sim-success");
    fireEvent.click(simSuccess);

    await waitFor(() => {
      expect(pgApi.simulateSandboxOutcome).toHaveBeenCalledWith(72, "SUCCEEDED");
      expect(onPaid).toHaveBeenCalledTimes(1);
    });
  });

  it("uses passive status refresh button instead of direct verify alert for Plutu (supportsActiveVerify=false)", async () => {
    vi.mocked(pgApi.fetchAvailableGateways).mockResolvedValue({
      gateways: [
        {
          id: 2,
          provider: "PLUTU",
          mode: "SANDBOX",
          enabledMethods: ["LOCAL_CARD"],
          supportsActiveVerify: false,
        },
      ],
      invoiceAssist: {
        invoiceId: 503,
        dueAmount: "340.000",
        currency: "LYD",
        birthYear: null,
        mobileNumber: null,
      },
    });
    const processingTx: pgApi.PaymentTransactionDto = {
      id: 80,
      hospitalId: 1,
      invoiceId: 503,
      paymentId: null,
      provider: "PLUTU",
      methodCode: "LOCAL_CARD",
      flowType: "REDIRECT",
      amount: "340.000",
      currency: "LYD",
      status: "PROCESSING",
      idempotencyKey: "gw_1_503_abc",
      providerSessionId: "gw_1_503_abc",
      gatewayReference: null,
      checkoutUrl: "https://api.plutus.ly/checkout/localbankcards/xyz",
      failureCode: null,
      failureReason: null,
      expiresAt: null,
      completedAt: null,
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:00.000Z",
    };

    vi.mocked(pgApi.fetchInvoiceGatewayTransactions)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([processingTx])
      .mockResolvedValueOnce([
        {
          ...processingTx,
          status: "SUCCEEDED",
          paymentId: 910,
          gatewayReference: "PLT-340",
        },
      ]);
    vi.mocked(pgApi.initiateGatewayPayment).mockResolvedValue(processingTx);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const onPaid = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <OnlinePaymentModal
          isOpen
          invoiceId={503}
          patientName="محمد الفيتوري"
          dueAmount="340.000"
          onClose={vi.fn()}
          onPaid={onPaid}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByTestId("online-initiate-btn"));

    const refreshBtn = await screen.findByTestId("online-refresh-status-btn");
    expect(screen.queryByTestId("online-verify-btn")).toBeNull();
    fireEvent.click(refreshBtn);

    await waitFor(() => {
      expect(pgApi.verifyGatewayTransaction).not.toHaveBeenCalled();
      expect(onPaid).toHaveBeenCalledTimes(1);
    });
  });
});
