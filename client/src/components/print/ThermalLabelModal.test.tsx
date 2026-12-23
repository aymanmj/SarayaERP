import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThermalLabelModal } from "./ThermalLabelModal";
import { apiClient } from "@/api/apiClient";

vi.mock("@/api/apiClient", () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

describe("ThermalLabelModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === "/integration/labels/specimen/5") {
        return {
          data: {
            kind: "SPECIMEN",
            sizeMm: { width: 50, height: 25 },
            title: "ملصق عينة مخبرية — SP-2026-005",
            zpl: "^XA\n^CI28\n^FDSP-2026-005^FS\n^XZ",
            qrDataUrl: "data:image/png;base64,AAA",
            barcodeValue: "SP-2026-005",
            fields: {
              hospitalName: "مستشفى السرايا",
              patientName: "سالم علي",
              mrn: "MRN-100",
              barcode: "SP-2026-005",
              specimenType: "BLOOD_EDTA",
              testName: "CBC",
              collectedAt: "2026-12-23 12:00",
            },
          },
        };
      }
      return { data: {} };
    });
    vi.mocked(apiClient.post).mockResolvedValue({
      data: { sent: true, printerIp: "192.168.1.200", port: 9100, bytesSent: 40 },
    });
  });

  afterEach(cleanup);

  it("renders high-contrast label preview, toggles raw ZPL, and dispatches to LAN printer", async () => {
    render(
      <ThermalLabelModal kind="SPECIMEN" entityId={5} onClose={() => {}} />,
    );

    await screen.findByText("سالم علي");
    expect(screen.getByText("SP-2026-005")).toBeInTheDocument();
    expect(screen.getByText(/BLOOD_EDTA • CBC/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "كود ZPL" }));
    expect(screen.getByText(/\^FDSP-2026-005\^FS/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "إرسال لطابعة TCP" }));
    fireEvent.change(screen.getByPlaceholderText("192.168.1.200"), {
      target: { value: "192.168.1.200" },
    });
    fireEvent.click(screen.getByRole("button", { name: "إرسال" }));

    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        "/integration/labels/send-raw",
        expect.objectContaining({
          printerIp: "192.168.1.200",
          port: 9100,
        }),
      ),
    );
  });
});
