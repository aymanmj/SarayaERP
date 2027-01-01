import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { ConsentChoice, WitnessQueue, ObAlerts } from "./ObSafety";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConsentFormDialog } from "@/components/clinical/consent-forms/ConsentFormDialog";
import { toast } from "sonner";
import { apiClient } from "@/api/apiClient";
const identity = vi.hoisted(() => ({ id: 1, permissions: ["obgyn:witness"] }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: identity }) }));
vi.mock("@/api/apiClient", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

describe("OB Wave 4", () => {
  it("blocks blank signature canvases before submitting a signed procedure", () => {
    const spy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue({
        getImageData: () => ({ data: new Uint8ClampedArray(16) }),
      } as unknown as CanvasRenderingContext2D);
    try {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <ConsentFormDialog
            isOpen
            onClose={vi.fn()}
            patientId={26}
            hospitalId={1}
            existingForm={{
              id: 5,
              status: "DRAFT",
              formType: "IVF",
              signedByRef: "Patient",
            }}
          />
        </QueryClientProvider>,
      );
      fireEvent.click(
        screen.getByRole("button", {
          name: /اعتماد التوقيع|approveSignature|Approve Signature/i,
        }),
      );
      expect(toast.error).toHaveBeenCalledWith(
        "أدخل اسم الموقّع وارسم التوقيع أولاً",
      );
      expect(apiClient.put).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
  it("limits the consent choices to the selected procedure and patient", async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({
      data: [
        { id: 1, title: "wrong purpose", formType: "IVF" },
        { id: 2, title: "freeze consent", formType: "CRYO_FREEZE" },
      ],
    });
    const choose = vi.fn();
    render(
      <ConsentChoice
        purpose="CRYO_FREEZE"
        patientId={26}
        value=""
        onChange={choose}
      />,
    );
    expect(await screen.findByText(/freeze consent/)).toBeInTheDocument();
    expect(screen.queryByText(/wrong purpose/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "2" } });
    expect(choose).toHaveBeenCalledWith("2");
  });
  it("does not request or display the queue without explicit witness access", () => {
    vi.mocked(apiClient.get).mockClear();
    identity.permissions = [];
    try {
      render(<WitnessQueue onChange={vi.fn()} />);
      expect(apiClient.get).not.toHaveBeenCalled();
      expect(screen.queryByText(/تحديث طلبات/)).toBeNull();
    } finally {
      identity.permissions = ["obgyn:witness"];
    }
  });
  it("requires both independent patient and straw identifiers at confirmation", async () => {
    const refresh = vi.fn();
    vi.mocked(apiClient.get)
      .mockResolvedValueOnce({
        data: [
          {
            id: 33,
            action: "THAW",
            patientId: 42,
            itemId: 6,
            performerId: 50,
            consentId: 8,
            expiresAt: "2027-01-01T00:00:00Z",
          },
        ],
      })
      .mockResolvedValueOnce({ data: [] });
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: {} });
    render(<WitnessQueue onChange={refresh} />);
    fireEvent.click(await screen.findByText(/مراجعة إذابة/));
    const approve = screen.getByText(/أشهد بالمطابقة/);
    fireEvent.change(screen.getByPlaceholderText(/امسح باركود/), {
      target: { value: "STRAW1" },
    });
    expect(approve).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText(/رقم الملف الطبي/), {
      target: { value: "OB01" },
    });
    fireEvent.click(approve);
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(apiClient.post).toHaveBeenCalledWith(
      "/obgyn/fertility/cryo/requests/33/confirm",
      { patientMrn: "OB01", scannedBarcode: "STRAW1" },
    );
  });
  it("only dismisses a NICU exception after a successful acknowledgement", async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({
      data: [{ id: 9, kind: "NICU_UNASSIGNED" }],
    });
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: {} });
    render(<ObAlerts encounterId="13" />);
    fireEvent.click(await screen.findByText("تأكيد الاستلام"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(apiClient.post).toHaveBeenCalledWith(
      "/obgyn/deliveries/alerts/9/ack",
    );
  });
});
