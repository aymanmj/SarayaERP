import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import PortalInvoices from "./PortalInvoices";
import { portalApi } from "../../api/portalApi";

vi.mock("../../api/portalApi", () => ({
  portalApi: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

describe("PortalInvoices (Online Payment Gateways)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("initiates online OTP payment via portal endpoints and confirms settlement", async () => {
    vi.mocked(portalApi.get).mockImplementation(async (url: string) => {
      if (url === "/financial/invoices") {
        return {
          data: {
            items: [
              {
                id: 301,
                status: "ISSUED",
                totalAmount: "120.000",
                patientShare: "40.000",
                paidAmount: "0.000",
                currency: "LYD",
                createdAt: "2026-12-07T09:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/financial/balance") {
        return {
          data: {
            totalOutstanding: "40.000",
            currency: "LYD",
            invoiceCount: 1,
          },
        };
      }
      if (url === "/financial/payment-gateways/available") {
        return {
          data: {
            gateways: [
              {
                id: 1,
                provider: "SANDBOX_MOCK",
                mode: "SANDBOX",
                enabledMethods: ["SANDBOX_OTP"],
                supportsActiveVerify: true,
              },
            ],
          },
        };
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    vi.mocked(portalApi.post)
      .mockResolvedValueOnce({
        data: {
          id: 801,
          hospitalId: 1,
          invoiceId: 301,
          paymentId: null,
          provider: "SANDBOX_MOCK",
          methodCode: "SANDBOX_OTP",
          flowType: "OTP_2STEP",
          amount: "40.000",
          currency: "LYD",
          status: "AWAITING_OTP",
          idempotencyKey: "gw_p_801",
          providerSessionId: "sbx_801",
          gatewayReference: null,
          checkoutUrl: null,
          failureCode: null,
          failureReason: null,
          expiresAt: null,
          completedAt: null,
          createdAt: "2026-12-07T09:00:00.000Z",
          updatedAt: "2026-12-07T09:00:00.000Z",
        },
      })
      .mockResolvedValueOnce({
        data: {
          succeeded: true,
          paymentId: 990,
          transaction: {
            id: 801,
            status: "SUCCEEDED",
          },
        },
      });

    render(<PortalInvoices />);

    const payBtn = await screen.findByRole("button", { name: "دفع الآن" });
    fireEvent.click(payBtn);

    const continueBtn = await screen.findByRole("button", { name: "متابعة الدفع" });
    fireEvent.click(continueBtn);

    const otpField = await screen.findByPlaceholderText("أدخل الرمز");
    fireEvent.change(otpField, { target: { value: "111111" } });

    const confirmBtn = screen.getByRole("button", {
      name: "تأكيد وإتمام السداد",
    });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(portalApi.post).toHaveBeenNthCalledWith(
        1,
        "/financial/invoices/301/pay-online",
        expect.objectContaining({
          provider: "SANDBOX_MOCK",
          methodCode: "SANDBOX_OTP",
          amount: 40,
        }),
      );
      expect(portalApi.post).toHaveBeenNthCalledWith(
        2,
        "/financial/payment-transactions/801/confirm-otp",
        { code: "111111" },
      );
    });
  });

  it("shows graceful unavailable message when facility has no PAYMENT_GATEWAY license (403)", async () => {
    vi.mocked(portalApi.get).mockImplementation(async (url: string) => {
      if (url === "/financial/invoices") {
        return {
          data: [
            {
              id: 302,
              status: "ISSUED",
              totalAmount: "50.000",
              paidAmount: "0.000",
              currency: "LYD",
              createdAt: "2026-12-07T09:00:00.000Z",
            },
          ],
        };
      }
      if (url === "/financial/balance") {
        return {
          data: {
            totalOutstanding: "50.000",
            currency: "LYD",
            invoiceCount: 1,
          },
        };
      }
      if (url === "/financial/payment-gateways/available") {
        throw { response: { status: 403 } };
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    render(<PortalInvoices />);
    const payBtn = await screen.findByRole("button", { name: "دفع الآن" });
    fireEvent.click(payBtn);

    expect(
      await screen.findByText(/الدفع الإلكتروني غير متاح حالياً/i),
    ).toBeTruthy();
  });
});
