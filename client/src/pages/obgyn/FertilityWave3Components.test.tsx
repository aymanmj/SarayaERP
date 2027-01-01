import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { IvfCycleWorkspaceModal } from "./components/IvfCycleWorkspaceModal";
import { IvfCyclePrintModal } from "./components/IvfCyclePrintModal";
import { CryoBankPanel } from "./components/CryoBankPanel";

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockPatch = vi.fn();
const mockPrintElement = vi.fn();

vi.mock("@/api/apiClient", () => ({
  apiClient: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
  },
}));

vi.mock("@/utils/printElement", () => ({
  printElement: (...args: unknown[]) => mockPrintElement(...args),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

describe("OB-Wave 3 MedITEX IVF & Dual-Witness CryoBank Components", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockPatch.mockReset();
    mockPrintElement.mockReset();
  });

  it("renders IvfCycleWorkspaceModal with live ESHRE KPIs and OHSS High Risk banner", () => {
    render(
      <IvfCycleWorkspaceModal
        cycle={{
          id: 9,
          cycleNumber: 1,
          cycleType: "ICSI",
          eggsRetrieved: 18,
          eggsMatureMII: 15,
          eggsInjected: 15,
          eggsFertilized2PN: 12,
          embryosDay5: 6,
          ohssRiskLevel: "HIGH",
          pregnancyResult: "PENDING",
          embryos: [
            {
              id: 1,
              embryoNumber: 1,
              day: 5,
              gardnerGrade: "4AA",
              pgtResult: "EUPLOID",
              status: "FROZEN",
            },
          ],
          medications: [],
        }}
        onUpdated={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("83.3%")).toBeInTheDocument();
    expect(screen.getByText("80.0%")).toBeInTheDocument();
    expect(screen.getByText("50.0%")).toBeInTheDocument();
    expect(
      screen.getByText("تنبيه فرط تنشيط المبيض (OHSS مرتفع)"),
    ).toBeInTheDocument();
  });

  it("prints IvfCyclePrintModal via isolated printElement with Gardner/PGT embryo rows", () => {
    render(
      <IvfCyclePrintModal
        cycle={{
          id: 9,
          cycleNumber: 2,
          cycleType: "ICSI",
          ohssRiskLevel: "LOW",
          pregnancyResult: "PENDING",
          kpis: {
            maturationRatePct: 83.3,
            fertilizationRatePct: 80,
            blastulationRatePct: 50,
          },
          embryos: [
            {
              id: 1,
              embryoNumber: 1,
              day: 5,
              gardnerGrade: "4AA",
              pgtResult: "EUPLOID",
              biopsyDone: true,
              status: "FROZEN",
            },
          ],
          medications: [],
        }}
        hospitalName="مستشفى السرايا الدولي"
        femaleName="فاطمة سالم"
        femaleMrn="MRN-F-1"
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("4AA")).toBeInTheDocument();
    expect(screen.getByText("EUPLOID")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "طباعة التقرير" }));
    expect(mockPrintElement).toHaveBeenCalledTimes(1);
    expect(mockPrintElement.mock.calls[0][2]).toBe("portrait");
  });

  it("renders CryoBankPanel expiring strip and triggers +1 year renewal", async () => {
    mockGet.mockImplementation((url: string) => {
      if (url.includes("/cryo/tanks")) {
        return Promise.resolve({
          data: [
            {
              id: 1,
              code: "TANK-01",
              name: "خزان الأجنة الرئيسي",
              canisters: [
                {
                  id: 10,
                  code: "CAN-A",
                  items: [
                    {
                      id: 77,
                      itemType: "EMBRYO_D5",
                      status: "FROZEN",
                      strawCount: 2,
                      freezeDate: "2026-01-10T00:00:00.000Z",
                      storageExpiresAt: "2027-01-10T00:00:00.000Z",
                      witnessSignatureHash: "abc",
                      patient: { id: 5, fullName: "فاطمة سالم", mrn: "MRN-1" },
                    },
                  ],
                },
              ],
            },
          ],
        });
      }
      if (url.includes("/cryo/expiring")) {
        return Promise.resolve({
          data: [
            {
              id: 77,
              itemType: "EMBRYO_D5",
              status: "FROZEN",
              strawCount: 2,
              freezeDate: "2026-01-10T00:00:00.000Z",
              storageExpiresAt: "2027-01-10T00:00:00.000Z",
              patient: { id: 5, fullName: "فاطمة سالم", mrn: "MRN-1" },
              expiryInfo: { status: "EXPIRING_SOON", daysRemaining: 9 },
            },
          ],
        });
      }
      return Promise.resolve({
        data: [{ id: 99, fullName: "د. علي شاهد", jobTitle: "أخصائي أجنة" }],
      });
    });
    mockPatch.mockResolvedValueOnce({ data: {} });

    render(<CryoBankPanel />);
    await waitFor(() =>
      expect(
        screen.getByText(/متبقّي 9 يوم/),
      ).toBeInTheDocument(),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /تجديد التخزين/ }),
    );
    await waitFor(() =>
      expect(mockPatch).toHaveBeenCalledWith(
        "/obgyn/fertility/cryo/items/77/renew",
        { renewalYears: 1,expectedCount:0,requestId:"cryo-77-0-1" },
      ),
    );
    expect(screen.getByRole("button", { name: /ملصق ZPL/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /تجميد عيّنة بشاهدين/ })).toBeInTheDocument();
  });

  it("renders daily follicle and E2 hormone monitoring tab in IvfCycleWorkspaceModal", () => {
    render(
      <IvfCycleWorkspaceModal
        cycle={{
          id: 12,
          cycleNumber: 1,
          cycleType: "ICSI",
          pregnancyResult: "PENDING",
          embryos: [],
          medications: [],
          follicleMonitoringJson: {
            peakE2PgMl: 3600,
            entries: [
              { day: 5, e2PgMl: 1200, rightMaxMm: 14, leftMaxMm: 12 },
              { day: 9, e2PgMl: 3600, rightMaxMm: 19, leftMaxMm: 18 },
            ],
          },
        }}
        onUpdated={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /الجريبات والهرمونات/ }));
    expect(
      screen.getByRole("img", { name: /منحنى متابعة الإستراديول E2/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("3600")).toBeInTheDocument();
  });
});
