import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NchicClarificationsDrawer } from "./NchicClarificationsDrawer";

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockToastSuccess = vi.fn();
const mockToastWarning = vi.fn();
const mockToastError = vi.fn();

vi.mock("../api/apiClient", () => ({
  apiClient: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    warning: (...args: unknown[]) => mockToastWarning(...args),
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

describe("NchicClarificationsDrawer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders open clarifications, validates min response length, submits reply, and reloads list", async () => {
    mockGet
      .mockResolvedValueOnce({
        data: {
          configured: true,
          items: [
            {
              id: 12,
              communicationNumber: "COM-2026-0012",
              status: "OPEN",
              targetType: "PRE_AUTH",
              category: "CLINICAL_CLARIFICATION",
              questionText: "يرجى إرفاق تقرير الأشعة الموقّع",
              dueAt: "2027-01-10T00:00:00.000Z",
              createdAt: "2026-12-30T10:00:00.000Z",
              payer: { id: 2, code: "LY-PHIF", nameAr: "صندوق التأمين الصحي العام" },
              preAuthCase: { id: 5, caseNumber: "PA-2026-0050" },
              localMatch: {
                entity: "PreAuthorization",
                entityId: 50,
                reference: "PA-2026-0050",
              },
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        data: { configured: true, items: [] },
      });
    mockPost.mockResolvedValueOnce({ data: { ok: true } });

    const onCountChange = vi.fn();
    render(
      <NchicClarificationsDrawer
        open
        onClose={() => {}}
        onCountChange={onCountChange}
      />,
    );

    expect(await screen.findByText("COM-2026-0012")).toBeInTheDocument();
    expect(screen.getByText("يرجى إرفاق تقرير الأشعة الموقّع")).toBeInTheDocument();
    expect(screen.getByText(/PA-2026-0050/)).toBeInTheDocument();
    expect(onCountChange).toHaveBeenCalledWith(1);

    // Block short reply (< 3 chars)
    const replyBox = screen.getByTestId("nchic-comm-reply-12");
    fireEvent.change(replyBox, { target: { value: "لا" } });
    fireEvent.click(screen.getByTestId("nchic-comm-send-12"));
    expect(mockToastWarning).toHaveBeenCalled();
    expect(mockPost).not.toHaveBeenCalled();

    // Valid reply posts and refreshes
    fireEvent.change(replyBox, {
      target: { value: "تم إرفاق تقرير الأشعة الموقّع من الاستشاري." },
    });
    fireEvent.click(screen.getByTestId("nchic-comm-send-12"));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/claims/clearinghouse/communications/12/respond",
        { responseText: "تم إرفاق تقرير الأشعة الموقّع من الاستشاري." },
      );
    });
    expect(mockToastSuccess).toHaveBeenCalled();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it("shows graceful notice when NCHIC is not configured", async () => {
    mockGet.mockResolvedValueOnce({
      data: { configured: false, items: [] },
    });

    render(<NchicClarificationsDrawer open onClose={() => {}} />);

    expect(
      await screen.findByText(/ربط المنصة الوطنية.*غير مفعّل/),
    ).toBeInTheDocument();
  });

  it("switches status filter tab and queries matching status param", async () => {
    mockGet.mockResolvedValue({ data: { configured: true, items: [] } });
    render(<NchicClarificationsDrawer open onClose={() => {}} />);
    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith("/claims/clearinghouse/communications", {
        params: { status: "OPEN" },
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "الكل" }));
    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith("/claims/clearinghouse/communications", {
        params: undefined,
      });
    });
  });
});
