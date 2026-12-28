import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
  within,
} from "@testing-library/react";
import VoucherModal from "./VoucherModal";
import { apiClient } from "../../api/apiClient";
import { VoucherType } from "../../services/vouchersService";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback ?? _key,
    i18n: { language: "ar" },
  }),
}));

vi.mock("../../api/apiClient", () => ({
  apiClient: { get: vi.fn() },
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe("VoucherModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockResolvedValue({
      data: [
        { id: 101, code: "100100", name: "الصندوق الرئيسي" },
        { id: 501, code: "500100", name: "مصروف كهرباء ومياه" },
      ],
    } as never);
  });

  afterEach(() => {
    cleanup();
  });

  it("pins footer buttons outside the scrollable body, borders all fields, and submits valid voucher", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    const { container } = render(
      <VoucherModal isOpen={true} onClose={onClose} onSave={onSave} />,
    );

    const submitBtn = await screen.findByRole("button", { name: /حفظ كمسودة/i });
    const cancelBtn = screen.getByRole("button", { name: /إلغاء الأمر/i });

    // Footer must be shrink-0 and outside the overflow-y-auto body
    const scrollableBody = container.querySelector(".overflow-y-auto");
    expect(scrollableBody).not.toBeNull();
    expect(scrollableBody?.contains(submitBtn)).toBe(false);
    expect(scrollableBody?.contains(cancelBtn)).toBe(false);
    expect(submitBtn.parentElement?.className).toContain("shrink-0");

    // Every input, select, textarea must have explicit border class
    const controls = container.querySelectorAll("input, select, textarea");
    expect(controls.length).toBeGreaterThanOrEqual(7);
    controls.forEach((el) => {
      expect(el.className.split(/\s+/)).toContain("border");
    });

    // Wait for account options and submit
    const cashSelect = screen.getByLabelText(/حساب الصندوق أو البنك/i);
    await within(cashSelect).findByRole("option", {
      name: "100100 - الصندوق الرئيسي",
    });
    fireEvent.change(screen.getByLabelText(/المبلغ/i), {
      target: { value: "250.500" },
    });
    fireEvent.change(cashSelect, {
      target: { value: "101" },
    });
    fireEvent.change(screen.getByLabelText(/حساب التسوية/i), {
      target: { value: "501" },
    });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          type: VoucherType.PAYMENT,
          amount: 250.5,
          cashAccountId: 101,
          accountId: 501,
        }),
      );
      expect(onClose).toHaveBeenCalled();
    });
  });
});
