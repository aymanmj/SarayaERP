import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { LaborPartogramPanel } from "./components/LaborPartogramPanel";
import { BirthNoticePrintModal } from "./components/BirthNoticePrintModal";
import { PostnatalCarePanel } from "./components/PostnatalCarePanel";
import { AntenatalCardPrintModal } from "./components/AntenatalCardPrintModal";
import { FetalGrowthChart } from "./components/FetalGrowthChart";

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockPrintElement = vi.fn();

vi.mock("@/api/apiClient", () => ({
  apiClient: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

vi.mock("@/utils/printElement", () => ({
  printElement: (...args: unknown[]) => mockPrintElement(...args),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

describe("OB-Wave 2 Epic Stork Components", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockPrintElement.mockReset();
  });

  it("renders LaborPartogramPanel SVG with WHO alert/action line warnings", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        activePhaseStartIso: "2027-01-01T08:00:00.000Z",
        activePhaseStartDilationCm: 4,
        points: [
          {
            id: 1,
            recordedAtIso: "2027-01-01T08:00:00.000Z",
            cervicalDilationCm: 4,
            fetalHeartRate: 140,
            contractionsPer10Min: 3,
            amnioticFluid: "CLEAR",
            hoursFromActiveStart: 0,
            alertLineCm: 4,
            actionLineCm: 4,
            crossedAlertLine: false,
            crossedActionLine: false,
          },
          {
            id: 2,
            recordedAtIso: "2027-01-01T14:00:00.000Z",
            cervicalDilationCm: 5.5,
            fetalHeartRate: 95,
            contractionsPer10Min: 6,
            amnioticFluid: "MECONIUM_THICK",
            hoursFromActiveStart: 6,
            alertLineCm: 10,
            actionLineCm: 6,
            crossedAlertLine: true,
            crossedActionLine: true,
          },
        ],
        alerts: [
          {
            code: "CROSSED_ACTION_LINE",
            severity: "CRITICAL",
            titleAr: "تجاوز خط الإجراء (WHO Action Line)",
            messageAr: "يتطلب مراجعة استشاري عاجلة.",
          },
        ],
        highestSeverity: "CRITICAL",
      },
    });

    render(<LaborPartogramPanel encounterId={12} />);
    await waitFor(() =>
      expect(
        screen.getByText("تجاوز خط الإجراء (WHO Action Line)"),
      ).toBeInTheDocument(),
    );
    expect(
      screen.getByRole("img", {
        name: /منحنى توسّع عنق الرحم/,
      }),
    ).toBeInTheDocument();
  });

  it("prints BirthNoticePrintModal via isolated printElement with NICU & SHA-256 signature", () => {
    render(
      <BirthNoticePrintModal
        delivery={{
          id: 55,
          encounterId: 88,
          deliveryMethod: "CS_EMERGENCY",
          bloodLoss: 1100,
          babyCount: 1,
          pphAlertTriggered: true,
          deliverySignedAt: "2027-01-01T10:00:00.000Z",
          deliverySignatureHash: "abc123def456",
          deliverySignedBy: { fullName: "د. سارة علي" },
          babies: [
            {
              id: 10,
              gender: "MALE",
              weight: "2.400",
              birthTime: "2027-01-01T09:30:00.000Z",
              apgarScore1: 5,
              apgarScore5: 6,
              status: "NICU",
              nicuEncounterId: 199,
              vitaminKGiven: true,
              bcgVaccineGiven: false,
              generatedPatient: {
                id: 500,
                mrn: "NB-1-270101-55-1",
                fullName: "مولود فاطمة",
              },
            },
          ],
          encounter: {
            hospital: { nameAr: "مستشفى السرايا الدولي" },
            patient: { fullName: "فاطمة سالم", mrn: "MRN-100" },
          },
        }}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(/NB-1-270101-55-1/)).toBeInTheDocument();
    expect(screen.getByText(/SHA-256: abc123def456/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "طباعة الإخطار" }));
    expect(mockPrintElement).toHaveBeenCalledTimes(1);
    expect(mockPrintElement.mock.calls[0][2]).toBe("portrait");
  });

  it("prints AntenatalCardPrintModal via isolated printElement with ultrasound biometry", () => {
    render(
      <AntenatalCardPrintModal
        care={{
          id: 7,
          lmpDate: "2026-06-01T00:00:00.000Z",
          eddDate: "2027-03-08T00:00:00.000Z",
          gravida: 2,
          para: 1,
          riskLevel: "HIGH",
          status: "ACTIVE",
          currentGestationalWeek: 30,
          hospital: { nameAr: "مستشفى السرايا الدولي" },
          patient: { fullName: "مريم عمر", mrn: "MRN-200" },
          visits: [
            {
              id: 1,
              visitDate: "2027-01-01T00:00:00.000Z",
              gestationalWeek: 30,
              bloodPressureSys: 160,
              bloodPressureDia: 110,
              efwGrams: 1850,
              afiCm: 3.5,
              placentaPosition: "PREVIA",
              cdssAlertsJson: [
                {
                  code: "PLACENTA_PREVIA",
                  severity: "CRITICAL",
                  titleAr: "مشيمة متقدمة (Placenta Previa)",
                  messageAr: "يُحظر الفحص المهبلي.",
                },
              ],
            },
          ],
        }}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(/1850 g/)).toBeInTheDocument();
    expect(screen.getAllByText(/مشيمة متقدمة/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "طباعة البطاقة" }));
    expect(mockPrintElement).toHaveBeenCalledTimes(1);
  });

  it("loads and renders PostnatalCarePanel alerts", async () => {
    mockGet.mockResolvedValueOnce({
      data: [
        {
          id: 1,
          visitDate: "2027-01-03T00:00:00.000Z",
          daysPostpartum: 2,
          bloodPressureSys: 150,
          bloodPressureDia: 95,
          temperatureC: 38.6,
          uterineInvolution: "BOGGY",
          lochiaStatus: "HEAVY_CLOTS",
          edinburghDepressionScore: 15,
          hemorrhageAlert: true,
          sepsisAlert: true,
          cdssAlertsJson: [
            {
              code: "SECONDARY_PPH",
              severity: "CRITICAL",
              titleAr: "اشتباه نزيف نفاسي ثانوي (Secondary PPH)",
              messageAr: "يتطلب تدخلًا عاجلًا.",
            },
          ],
        },
      ],
    });

    render(
      <PostnatalCarePanel deliveryId={55} motherName="فاطمة سالم" onClose={vi.fn()} />,
    );
    await waitFor(() =>
      expect(screen.getByText("إنذار نزيف ثانوي!")).toBeInTheDocument(),
    );
    expect(screen.getByText("اشتباه إنتان نفاسي!")).toBeInTheDocument();
    expect(screen.getByText("EPDS: 15/30")).toBeInTheDocument();
  });

  it("renders FetalGrowthChart SVG against Hadlock P10/P50/P90 curves", () => {
    render(
      <FetalGrowthChart
        visits={[
          { id: 1, gestationalWeek: 24, efwGrams: 670 },
          { id: 2, gestationalWeek: 32, efwGrams: 1950 },
        ]}
      />,
    );
    expect(
      screen.getByRole("img", { name: /منحنى نمو الجنين/ }),
    ).toBeInTheDocument();
  });
});
