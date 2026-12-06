import { type ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BloodBankModal } from "./BloodBankModal";
import { apiClient } from "../../api/apiClient";

const auth = vi.hoisted(() => ({ userId: 7, manage: true }));
const transfusion = vi.hoisted(() => ({
  status: "ISSUED",
  hasReaction: false,
}));
vi.mock("../../hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: auth.userId, hospitalId: 1 },
    hasPermission: (permission: string) =>
      permission === "blood-bank:view" || auth.manage,
  }),
}));

vi.mock("../../api/apiClient", () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

function renderModal(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const rendered = render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
  return {
    ...rendered,
    rerender: (nextUi: ReactElement) =>
      rendered.rerender(
        <QueryClientProvider client={client}>{nextUi}</QueryClientProvider>,
      ),
  };
}

describe("BloodBankModal (CAP04)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.userId = 7;
    auth.manage = true;
    transfusion.status = "ISSUED";
    transfusion.hasReaction = false;
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === "/blood-bank/inventory") {
        return {
          data: {
            units: [
              {
                id: 11,
                unitNumber: "ISBT-2026-0001",
                componentType: "PRBC",
                bloodGroup: "O-",
                volumeMl: 350,
                donorReference: "DON-1",
                collectedAt: "2026-11-22T00:00:00.000Z",
                expiresAt: "2026-12-27T00:00:00.000Z",
                storageLocation: "FRIDGE-A1",
                screeningStatus: "PENDING",
                status: "QUARANTINED",
              },
              {
                id: 12,
                unitNumber: "SYN-AVAILABLE-BAG",
                componentType: "PRBC",
                bloodGroup: "O-",
                expiresAt: "2099-12-27T00:00:00.000Z",
                volumeMl: 350,
                screeningStatus: "CLEARED",
                screeningReportReference: "SYN-SEROLOGY-012",
                status: "AVAILABLE",
              },
            ],
            summary: {
              totalUnits: 1,
              availableUnits: 0,
              expiringSoonUnits: 0,
              expiredAvailableUnits: 0,
              quarantinedUnits: 1,
              crossmatchedUnits: 0,
              issuedUnits: 0,
            },
          },
        } as never;
      }
      if (url === "/blood-bank/crossmatches") {
        return {
          data: [
            {
              id: 21,
              patientBloodGroup: "O-",
              antibodyScreen: "NEGATIVE",
              crossmatchResult: "COMPATIBLE",
              status: "ACTIVE",
              validUntil: "2026-11-27T00:00:00.000Z",
              verifiedById: null,
              performedById: 5,
              crossmatchReportReference: "SYN-CROSSMATCH-001",
              patient: { id: 5, fullName: "سالم عمر", mrn: "MRN-1001" },
              bloodUnit: {
                id: 11,
                unitNumber: "ISBT-2026-0001",
                componentType: "PRBC",
                bloodGroup: "O-",
              },
            },
          ],
        } as never;
      }
      if (url === "/blood-bank/crossmatch-encounters/23") {
        return {
          data: {
            id: 23,
            patient: { id: 5, fullName: "سالم عمر", mrn: "MRN-1001" },
          },
        } as never;
      }
      if (url === "/blood-bank/transfusions?encounterId=23") {
        return {
          data: [
            {
              id: 49,
              status: transfusion.status,
              hasReaction: transfusion.hasReaction,
              bedsideVerifier1Id: 7,
              bedsideVerifier2Id: null,
              patient: { fullName: "سالم عمر", mrn: "MRN-1001" },
              bloodUnit: { unitNumber: "SYN-BEDSIDE-BAG", bloodGroup: "O-" },
            },
          ],
        } as never;
      }
      if (url === "/blood-bank/transfusions") {
        return {
          data: [
            {
              id: 31,
              status: "STOPPED_REACTION",
              bedsideVerifier1Id: 2,
              bedsideVerifier2Id: 3,
              hasReaction: true,
              reactionType: "FEBRILE_NON_HEMOLYTIC",
              reactionSeverity: "MODERATE",
              patient: { id: 5, fullName: "سالم عمر", mrn: "MRN-1001" },
              bloodUnit: {
                id: 11,
                unitNumber: "ISBT-2026-0001",
                componentType: "PRBC",
                bloodGroup: "O-",
              },
              clinicalIncident: {
                id: 99,
                incidentNumber: "HEMO-2026-31-1001",
                severity: "MODERATE",
              },
            },
          ],
        } as never;
      }
      return { data: [] } as never;
    });
    vi.mocked(apiClient.post).mockResolvedValue({
      data: { ok: true },
    } as never);
  });

  it("renders quarantined blood units and clears serology screening", async () => {
    renderModal(<BloodBankModal open={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("ISBT-2026-0001")).toBeInTheDocument();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "تسجيل نتيجة الفحص المصلي" }),
    );
    const save = screen.getByRole("button", { name: "حفظ نتيجة الفحص" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("مرجع تقرير الفحص المعتمد"), {
      target: { value: " SYN-SEROLOGY-001 " },
    });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("قرار الفحص المصلي"), {
      target: { value: "CLEARED" },
    });
    fireEvent.click(save);

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith(
        "/blood-bank/units/11/screen",
        {
          screeningStatus: "CLEARED",
          screeningReportReference: "SYN-SEROLOGY-001",
        },
      );
    });
  });

  it("records a reactive result without submitting a clearance", async () => {
    renderModal(<BloodBankModal open={true} onClose={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "تسجيل نتيجة الفحص المصلي" }),
    );
    fireEvent.change(screen.getByLabelText("مرجع تقرير الفحص المعتمد"), {
      target: { value: "SYN-REACTIVE-001" },
    });
    fireEvent.change(screen.getByLabelText("قرار الفحص المصلي"), {
      target: { value: "REACTIVE_QUARANTINED" },
    });
    fireEvent.click(screen.getByRole("button", { name: "حفظ نتيجة الفحص" }));
    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledExactlyOnceWith(
        "/blood-bank/units/11/screen",
        {
          screeningStatus: "REACTIVE_QUARANTINED",
          screeningReportReference: "SYN-REACTIVE-001",
        },
      );
    });
  });

  it("submits only an explicitly reviewed match for the loaded encounter", async () => {
    renderModal(<BloodBankModal open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /التوافق \(/ }));
    fireEvent.change(screen.getByLabelText("رقم الزيارة"), {
      target: { value: "23" },
    });
    fireEvent.click(screen.getByRole("button", { name: "جلب هوية المريض" }));
    const save = await screen.findByRole("button", { name: "تسجيل المطابقة" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("وحدة الدم"), {
      target: { value: "12" },
    });
    fireEvent.change(screen.getByLabelText("فصيلة المريض بحسب التقرير"), {
      target: { value: "O-" },
    });
    fireEvent.change(screen.getByLabelText("فحص الأجسام المضادة"), {
      target: { value: "NEGATIVE" },
    });
    fireEvent.change(screen.getByLabelText("مرجع تقرير المطابقة المعتمد"), {
      target: { value: "SYN-REPORT-023" },
    });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(save);
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith("/blood-bank/crossmatches", {
        encounterId: 23,
        patientId: 5,
        bloodUnitId: 12,
        patientBloodGroup: "O-",
        antibodyScreen: "NEGATIVE",
        crossmatchResult: "COMPATIBLE",
        crossmatchReportReference: "SYN-REPORT-023",
      }),
    );
  });

  it("requires fresh scans from a distinct second verifier in the patient encounter", async () => {
    const modal = (
      <BloodBankModal open onClose={vi.fn()} bedsideEncounterId={23} />
    );
    const { rerender } = renderModal(modal);
    await screen.findByText("التحقق الأول مكتمل — بانتظار الممرض الثاني");
    expect(
      screen.queryByRole("button", { name: "إجراء التحقق الثاني" }),
    ).not.toBeInTheDocument();
    expect(apiClient.get).toHaveBeenCalledExactlyOnceWith(
      "/blood-bank/transfusions?encounterId=23",
    );
    auth.userId = 8;
    rerender(<BloodBankModal open onClose={vi.fn()} bedsideEncounterId={23} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "إجراء التحقق الثاني" }),
    );
    const mrn = screen.getByLabelText("رمز إسوارة المريض");
    const bag = screen.getByLabelText("رمز كيس الدم");
    expect(mrn).toHaveValue("");
    expect(bag).toHaveValue("");
    fireEvent.change(mrn, { target: { value: "MRN-1001" } });
    fireEvent.keyDown(mrn, { key: "Enter" });
    expect(bag).toHaveFocus();
    expect(
      screen.getByRole("button", { name: "تأكيد الرمزين" }),
    ).toBeDisabled();
    fireEvent.change(bag, { target: { value: "SYN-BEDSIDE-BAG" } });
    fireEvent.keyDown(bag, { key: "Enter" });
    expect(apiClient.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "تأكيد الرمزين" }));
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        "/blood-bank/transfusions/49/bedside-verify",
        {
          scannedPatientMrn: "MRN-1001",
          scannedUnitNumber: "SYN-BEDSIDE-BAG",
          patientBandScanned: true,
          bagBarcodeScanned: true,
        },
      ),
    );
  });

  it("lists only the applicable monitoring phases and rejects an empty observation", async () => {
    transfusion.status = "VERIFIED_BEDSIDE";
    renderModal(<BloodBankModal open onClose={vi.fn()} bedsideEncounterId={23} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "تسجيل المراقبة" }),
    );
    expect(
      screen.queryByRole("option", { name: "قياس 15 دقيقة" }),
    ).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("مرحلة القياس"), {
      target: { value: "PRE_TRANSFUSION_VITALS" },
    });
    const save = screen.getByRole("button", { name: "حفظ القياس" });
    fireEvent.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "أدخل قراءة واحدة",
    );
    expect(apiClient.post).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("الحرارة (°م)"), {
      target: { value: "36.8" },
    });
    fireEvent.click(save);
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        "/blood-bank/transfusions/49/vitals",
        {
          eventType: "PRE_TRANSFUSION_VITALS",
          temperatureC: 36.8,
          requestId: expect.any(String),
        },
      ),
    );
  });

  it("retries the same measurement after a lost response while keeping reaction reporting available", async () => {
    transfusion.status = "IN_PROGRESS";
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error("no response"));
    renderModal(<BloodBankModal open onClose={vi.fn()} bedsideEncounterId={23} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "تسجيل المراقبة" }),
    );
    fireEvent.change(screen.getByLabelText("مرحلة القياس"), {
      target: { value: "FIFTEEN_MIN_VITALS" },
    });
    const temperature = screen.getByLabelText("الحرارة (°م)");
    fireEvent.change(temperature, { target: { value: "36.8" } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ القياس" }));

    const retry = await screen.findByRole("button", {
      name: "إعادة إرسال القياس نفسه",
    });
    await waitFor(() => expect(retry).toBeEnabled());
    expect(temperature).toBeDisabled();
    expect(screen.getByRole("button", { name: "إغلاق" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "الإبلاغ عن تفاعل" }),
    ).toBeEnabled();
    fireEvent.click(retry);
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiClient.post).mock.calls[1]).toEqual(
      vi.mocked(apiClient.post).mock.calls[0],
    );
    await waitFor(() => expect(retry).not.toBeInTheDocument());
  });

  it("records completion volume and reloads the current transfusion", async () => {
    transfusion.status = "IN_PROGRESS";
    renderModal(<BloodBankModal open onClose={vi.fn()} bedsideEncounterId={23} />);
    fireEvent.click(await screen.findByRole("button", { name: "إنهاء النقل" }));
    fireEvent.change(screen.getByLabelText("الحجم المنقول (مل)"), {
      target: { value: "200" },
    });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد إنهاء النقل" }));
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        "/blood-bank/transfusions/49/complete",
        { volumeTransfusedMl: 200 },
      ),
    );
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledTimes(2));
  });

  it("reports a late reaction without offering to change the completed volume", async () => {
    transfusion.status = "COMPLETED";
    renderModal(<BloodBankModal open onClose={vi.fn()} bedsideEncounterId={23} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "الإبلاغ عن تفاعل" }),
    );
    expect(
      screen.queryByLabelText("الحجم المنقول (مل)"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "إنهاء النقل" }),
    ).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("نوع التفاعل"), {
      target: { value: "SYNTHETIC" },
    });
    fireEvent.change(screen.getByLabelText("الشدة المسجلة"), {
      target: { value: "MINOR" },
    });
    fireEvent.change(screen.getByLabelText("الأعراض"), {
      target: { value: "أعراض اختبار" },
    });
    fireEvent.change(screen.getByLabelText("الإجراء المتخذ"), {
      target: { value: "إجراء اختبار" },
    });
    fireEvent.click(screen.getByRole("button", { name: "حفظ بلاغ التفاعل" }));
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        "/blood-bank/transfusions/49/reaction",
        {
          reactionType: "SYNTHETIC",
          severity: "MINOR",
          reactionSymptoms: "أعراض اختبار",
          actionTaken: "إجراء اختبار",
        },
      ),
    );
  });

  it("supports 4-eyes crossmatch verification and displays linked hemovigilance incidents", async () => {
    renderModal(<BloodBankModal open={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(/التوافق \(1\)/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /التوافق \(1\)/ }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "اعتماد التوافق (4 عيون)" }),
      ).toBeInTheDocument();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "اعتماد التوافق (4 عيون)" }),
    );
    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith(
        "/blood-bank/crossmatches/21/verify",
      );
    });

    fireEvent.click(
      screen.getByRole("button", { name: /نقل الدم واليقظة \(1\)/ }),
    );
    await waitFor(() => {
      expect(screen.getByText(/HEMO-2026-31-1001/)).toBeInTheDocument();
    });
  });
});
