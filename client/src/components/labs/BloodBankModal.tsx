import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../api/apiClient";
import { toast } from "sonner";
import { useAuth } from "../../hooks/useAuth";
import { useIdempotentPost } from "../../hooks/useIdempotentPost";
import { STALE_TIME } from "../../lib/queryClient";
import { queryKeys } from "../../lib/queryKeys";
import { BedsideScanForm, CrossmatchForm } from "./BloodBankForms";
import { BLOOD_GROUPS } from "./blood-bank.constants";
import {
  TransfusionEventHistory,
  TransfusionMonitoringForm,
  type MonitoringAction,
  type TransfusionEvent,
} from "./TransfusionMonitoring";

interface BloodUnitRow {
  id: number;
  unitNumber: string;
  componentType: string;
  bloodGroup: string;
  volumeMl: number;
  donorReference: string | null;
  collectedAt: string;
  expiresAt: string;
  storageLocation: string | null;
  screeningStatus: string;
  screeningReportReference?: string | null;
  status: string;
}

interface InventorySummary {
  totalUnits: number;
  availableUnits: number;
  expiringSoonUnits: number;
  expiredAvailableUnits: number;
  quarantinedUnits: number;
  crossmatchedUnits: number;
  issuedUnits: number;
}

interface CrossmatchRow {
  id: number;
  patientBloodGroup: string;
  antibodyScreen: string;
  crossmatchResult: string;
  status: string;
  validUntil: string;
  verifiedById: number | null;
  performedById?: number;
  crossmatchReportReference?: string | null;
  patient: { id: number; fullName: string; mrn: string };
  bloodUnit: {
    id: number;
    unitNumber: string;
    componentType: string;
    bloodGroup: string;
  };
}

interface TransfusionRow {
  id: number;
  status: string;
  volumeTransfusedMl?: number | null;
  events?: TransfusionEvent[];
  bedsideVerifier1Id: number | null;
  bedsideVerifier2Id: number | null;
  hasReaction: boolean;
  reactionType: string | null;
  reactionSeverity: string | null;
  patient: { id: number; fullName: string; mrn: string };
  bloodUnit: {
    id: number;
    unitNumber: string;
    componentType: string;
    bloodGroup: string;
  };
  clinicalIncident: {
    id: number;
    incidentNumber: string;
    severity: string;
  } | null;
}

interface BloodBankModalProps {
  open: boolean;
  onClose: () => void;
  bedsideEncounterId?: number;
  onPendingChange?: (pending: boolean) => void;
}

const COMPONENT_LABELS: Record<string, string> = {
  PRBC: "كريات دم حمراء مكدّسة (PRBC)",
  WHOLE_BLOOD: "دم كامل",
  FFP: "بلازما طازجة مجمدة (FFP)",
  PLATELETS: "صفائح دموية",
  CRYOPRECIPITATE: "راسب قري",
};

export function BloodBankModal(props: BloodBankModalProps) {
  const { user, hasPermission } = useAuth();
  if (!props.open || !user || !hasPermission("blood-bank:view")) return null;
  return (
    <BloodBankContents
      key={`${user.id}:${user.hospitalId}:${props.bedsideEncounterId ?? "lab"}`}
      {...props}
    />
  );
}

function BloodBankContents({
  onClose,
  bedsideEncounterId,
  onPendingChange,
}: BloodBankModalProps) {
  const { user, hasPermission } = useAuth();
  const vitalsRequest = useIdempotentPost(
    `transfusion-vitals:${user?.hospitalId}:${user?.id}:${bedsideEncounterId ?? "lab"}`,
    onPendingChange,
  );
  const pendingRequest = vitalsRequest.pending;
  const pendingVitals = pendingRequest !== null;
  useEffect(() => () => onPendingChange?.(false), [onPendingChange]);
  const canInventory = hasPermission("blood-bank:inventory:manage");
  const canCrossmatch = hasPermission("blood-bank:crossmatch:manage");
  const canTransfuse = hasPermission("blood-bank:transfusion:manage");
  const bedsideOnly = bedsideEncounterId !== undefined;
  const [scanningId, setScanningId] = useState<number | null>(null);
  const [monitoring, setMonitoring] = useState<{
    transfusionId: number;
    action: MonitoringAction;
  } | null>(null);
  const [screeningUnitId, setScreeningUnitId] = useState<number | null>(null);
  const [screeningReportReference, setScreeningReportReference] = useState("");
  const [screeningStatus, setScreeningStatus] = useState("");
  const [activeTab, setActiveTab] = useState<
    "inventory" | "crossmatch" | "transfusion"
  >(bedsideOnly ? "transfusion" : "inventory");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Register Unit form
  const [unitNumber, setUnitNumber] = useState("");
  const [componentType, setComponentType] = useState("PRBC");
  const [bloodGroup, setBloodGroup] = useState("O-");
  const [volumeMl, setVolumeMl] = useState(350);
  const [collectedDate, setCollectedDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [expiryDate, setExpiryDate] = useState(() =>
    new Date(Date.now() + 35 * 86_400_000).toISOString().slice(0, 10),
  );
  const [storageLocation, setStorageLocation] = useState("FRIDGE-A1 (2-6°C)");

  const queryClient = useQueryClient();
  const isBedside = bedsideEncounterId !== undefined;

  const bloodBankQuery = useQuery({
    queryKey: isBedside
      ? queryKeys.bloodBank.bedsideTransfusions(bedsideEncounterId)
      : queryKeys.bloodBank.overview,
    staleTime: STALE_TIME.CLINICAL_LIVE_MS,
    retry: false,
    queryFn: async () => {
      try {
        if (isBedside) {
          const { data } = await apiClient.get<TransfusionRow[]>(
            `/blood-bank/transfusions?encounterId=${bedsideEncounterId}`,
          );
          return {
            units: [] as BloodUnitRow[],
            summary: null as InventorySummary | null,
            crossmatches: [] as CrossmatchRow[],
            transfusions: data,
          };
        }

        const [invRes, cmRes, trRes] = await Promise.all([
          apiClient.get<{ units: BloodUnitRow[]; summary: InventorySummary }>(
            "/blood-bank/inventory",
          ),
          apiClient.get<CrossmatchRow[]>("/blood-bank/crossmatches"),
          apiClient.get<TransfusionRow[]>("/blood-bank/transfusions"),
        ]);
        return {
          units: invRes.data?.units || [],
          summary: invRes.data?.summary || null,
          crossmatches: cmRes.data || [],
          transfusions: trRes.data || [],
        };
      } catch (err) {
        toast.error("تعذر تحميل بيانات بنك الدم");
        throw err;
      }
    },
  });

  const loading = bloodBankQuery.isPending || bloodBankQuery.isFetching;
  const units = bloodBankQuery.data?.units ?? [];
  const summary = bloodBankQuery.data?.summary ?? null;
  const crossmatches = bloodBankQuery.data?.crossmatches ?? [];
  const transfusions = bloodBankQuery.data?.transfusions ?? [];

  const reloadData = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.bloodBank.all });
  };

  const handleBedsideScan = async (id: number, mrn: string, bag: string) => {
    setBusyAction(`bedside-${id}`);
    try {
      await apiClient.post(`/blood-bank/transfusions/${id}/bedside-verify`, {
        scannedPatientMrn: mrn,
        scannedUnitNumber: bag,
        patientBandScanned: true,
        bagBarcodeScanned: true,
      });
      toast.success("تم تسجيل التحقق لهذا المستخدم");
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })
        ?.response?.data?.message;
      toast.error(
        msg || "تعذر تأكيد النتيجة. تحقق من حالة السجل قبل المسح مجددًا.",
      );
    } finally {
      setScanningId(null);
      await reloadData();
      setBusyAction(null);
    }
  };

  const handleRegisterUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction("register-unit");
    try {
      await apiClient.post("/blood-bank/units", {
        unitNumber: unitNumber.trim().toUpperCase(),
        componentType,
        bloodGroup,
        volumeMl: Number(volumeMl),
        collectedAt: `${collectedDate}T08:00:00.000Z`,
        expiresAt: `${expiryDate}T23:59:59.000Z`,
        storageLocation: storageLocation.trim() || undefined,
      });
      toast.success("تم تسجيل وحدة الدم تحت الحجر لحين إتمام الفحص المصلي");
      setUnitNumber("");
      await reloadData();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر تسجيل وحدة الدم";
      toast.error(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleScreening = async (e: React.FormEvent, unitId: number) => {
    e.preventDefault();
    const reportReference = screeningReportReference.trim();
    if (!reportReference || !screeningStatus) return;
    setBusyAction(`screen-${unitId}`);
    try {
      await apiClient.post(`/blood-bank/units/${unitId}/screen`, {
        screeningStatus,
        screeningReportReference: reportReference,
      });
      toast.success(
        screeningStatus === "CLEARED"
          ? "تمت إجازة وحدة الدم وإتاحتها للصرف"
          : "تم تسجيل النتيجة والإبقاء على الوحدة في الحجر",
      );
      setScreeningUnitId(null);
      await reloadData();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر اعتماد الفحص المصلي";
      toast.error(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyCrossmatch = async (cmId: number) => {
    setBusyAction(`verify-cm-${cmId}`);
    try {
      await apiClient.post(`/blood-bank/crossmatches/${cmId}/verify`);
      toast.success("تم اعتماد فحص التوافق برقابة 4 عيون");
      await reloadData();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر اعتماد فحص التوافق";
      toast.error(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleIssueUnit = async (cmId: number) => {
    setBusyAction(`issue-cm-${cmId}`);
    try {
      await apiClient.post(`/blood-bank/crossmatches/${cmId}/issue`);
      toast.success(
        "تم صرف وحدة الدم إلى القسم؛ يلزم التحقق المزدوج بجانب السرير",
      );
      await reloadData();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر صرف وحدة الدم";
      toast.error(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartTransfusion = async (trId: number) => {
    setBusyAction(`start-tr-${trId}`);
    try {
      await apiClient.post(`/blood-bank/transfusions/${trId}/start`);
      toast.success("تم بدء نقل الدم بعد اكتمال التحقق المزدوج");
      await reloadData();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر بدء نقل الدم";
      toast.error(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const saveMonitoring = async (
    endpoint: string,
    action: MonitoringAction,
    payload: Record<string, string | number>,
    retry = false,
  ) => {
    if (busyAction !== null || (action === "vitals" && pendingVitals && !retry))
      return;
    setBusyAction(action);
    let refresh = true;
    try {
      if (retry) await vitalsRequest.retry();
      else if (action === "vitals")
        await vitalsRequest.submit(endpoint, payload);
      else await apiClient.post(endpoint, payload);
      toast.success(
        action === "reaction"
          ? "حُفظ بلاغ التفاعل وحادثة اليقظة"
          : action === "complete"
            ? "حُفظ إنهاء النقل"
            : "حُفظ قياس المراقبة",
      );
    } catch (error: unknown) {
      const response = (
        error as {
          response?: { status?: number; data?: { message?: unknown } };
        }
      )?.response;
      const message = response?.data?.message;
      if (retry && response?.status === 409) {
        vitalsRequest.clearPending();
      } else if (
        action === "vitals" &&
        (retry ||
          !response?.status ||
          ![400, 401, 403, 404, 409, 422].includes(response.status))
      ) {
        refresh = false;
        toast.error("تعذر تأكيد حفظ القياس. أعد إرسال القياس نفسه.");
        return;
      }
      if (response?.status === 400 || response?.status === 422) {
        refresh = false;
        toast.error(
          typeof message === "string"
            ? message
            : "راجع القيم المدخلة في النموذج.",
        );
        return;
      }
      toast.error(
        response?.status && response.status < 500 && typeof message === "string"
          ? message
          : "تعذر تأكيد الحفظ. راجع حالة السجل وسجل المراقبة قبل إعادة الإدخال.",
      );
    } finally {
      if (refresh) {
        setMonitoring(null);
        await reloadData();
      }
      setBusyAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      dir="rtl"
      role="dialog"
      aria-label="بنك الدم وسلامة نقل الدم"
    >
      <div className="w-full max-w-6xl max-h-[90vh] overflow-y-auto rounded-3xl border border-rose-900/50 bg-slate-950 p-6 text-slate-100 shadow-2xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-xl font-black text-white">
              بنك الدم وسلامة نقل الدم واليقظة الدموية (CAP04)
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              مخزون الفصائل (ABO/Rh)، الفحص المصلي، فحص التوافق (4 عيون)،
              والتحقق المزدوج بجانب السرير وتصعيد تفاعلات النقل
            </p>
          </div>
          <div className="flex items-center gap-2">
            {!bedsideOnly && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setScanningId(null);
                    setActiveTab("inventory");
                  }}
                  disabled={busyAction !== null}
                  className={`px-3 py-2 rounded-xl text-xs font-bold border ${
                    activeTab === "inventory"
                      ? "bg-rose-700 border-rose-500 text-white"
                      : "bg-slate-900 border-slate-700 text-slate-300"
                  }`}
                >
                  المخزون ({units.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScanningId(null);
                    setActiveTab("crossmatch");
                  }}
                  disabled={busyAction !== null}
                  className={`px-3 py-2 rounded-xl text-xs font-bold border ${
                    activeTab === "crossmatch"
                      ? "bg-sky-700 border-sky-500 text-white"
                      : "bg-slate-900 border-slate-700 text-slate-300"
                  }`}
                >
                  التوافق ({crossmatches.length})
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setActiveTab("transfusion")}
              disabled={busyAction !== null}
              className={`px-3 py-2 rounded-xl text-xs font-bold border ${
                activeTab === "transfusion"
                  ? "bg-emerald-700 border-emerald-500 text-white"
                  : "bg-slate-900 border-slate-700 text-slate-300"
              }`}
            >
              نقل الدم واليقظة ({transfusions.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setScanningId(null);
                void reloadData();
              }}
              disabled={loading || busyAction !== null}
              className="px-3 py-2 rounded-xl bg-slate-800 text-xs"
            >
              تحديث القائمة
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={busyAction !== null || pendingVitals}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-300"
            >
              إغلاق
            </button>
          </div>
        </div>

        {pendingRequest && (
          <div className="flex flex-wrap items-center gap-3 rounded border border-amber-700 bg-amber-950/40 p-3">
            <span role="status">لم يُؤكَّد حفظ قياس المراقبة.</span>
            <button
              type="button"
              disabled={busyAction !== null}
              className="rounded border border-amber-600 px-3 py-1"
              onClick={() =>
                void saveMonitoring(pendingRequest.url, "vitals", {}, true)
              }
            >
              إعادة إرسال القياس نفسه
            </button>
          </div>
        )}

        {/* KPI Cards */}
        {summary && (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-950/30 p-3">
              <div className="text-slate-400">وحدات متاحة</div>
              <div className="text-2xl font-black text-emerald-400">
                {summary.availableUnits}
              </div>
            </div>
            <div className="rounded-2xl border border-amber-500/30 bg-amber-950/30 p-3">
              <div className="text-slate-400">قارب انتهاؤها</div>
              <div className="text-2xl font-black text-amber-400">
                {summary.expiringSoonUnits}
              </div>
            </div>
            <div className="rounded-2xl border border-rose-500/30 bg-rose-950/30 p-3">
              <div className="text-slate-400">تحت الحجر المصلي/تفاعل</div>
              <div className="text-2xl font-black text-rose-400">
                {summary.quarantinedUnits}
              </div>
            </div>
            <div className="rounded-2xl border border-sky-500/30 bg-sky-950/30 p-3">
              <div className="text-slate-400">محجوزة بالتوافق</div>
              <div className="text-2xl font-black text-sky-400">
                {summary.crossmatchedUnits}
              </div>
            </div>
            <div className="rounded-2xl border border-indigo-500/30 bg-indigo-950/30 p-3">
              <div className="text-slate-400">مصروفة للأقسام</div>
              <div className="text-2xl font-black text-indigo-400">
                {summary.issuedUnits}
              </div>
            </div>
          </div>
        )}

        {loading && (
          <div className="text-center py-6 text-sm text-slate-400">
            جاري تحميل بيانات بنك الدم...
          </div>
        )}

        {!loading && activeTab === "inventory" && (
          <div className="space-y-5">
            {canInventory && (
              <form
                onSubmit={handleRegisterUnit}
                className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs"
              >
                <input
                  value={unitNumber}
                  onChange={(e) => setUnitNumber(e.target.value)}
                  placeholder="رقم/باركود الوحدة (ISBT-128)"
                  required
                  className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 font-mono"
                />
                <select
                  value={componentType}
                  onChange={(e) => setComponentType(e.target.value)}
                  className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-2"
                >
                  {Object.entries(COMPONENT_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <select
                  value={bloodGroup}
                  onChange={(e) => setBloodGroup(e.target.value)}
                  className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 font-mono font-bold"
                >
                  {BLOOD_GROUPS.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={10}
                  max={2000}
                  value={volumeMl}
                  onChange={(e) => setVolumeMl(Number(e.target.value))}
                  placeholder="الحجم (مل)"
                  className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 font-mono"
                />
                <input
                  type="date"
                  value={collectedDate}
                  onChange={(e) => setCollectedDate(e.target.value)}
                  title="تاريخ السحب"
                  className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-2"
                />
                <input
                  type="date"
                  value={expiryDate}
                  onChange={(e) => setExpiryDate(e.target.value)}
                  title="تاريخ الانتهاء"
                  className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-2"
                />
                <input
                  value={storageLocation}
                  onChange={(e) => setStorageLocation(e.target.value)}
                  placeholder="موقع الحفظ (ثلاجة)"
                  className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-2"
                />
                <button
                  type="submit"
                  disabled={busyAction === "register-unit"}
                  className="px-4 py-2 rounded-xl bg-rose-700 hover:bg-rose-600 text-white font-bold"
                >
                  + استلام وحدة دم جديدة
                </button>
              </form>
            )}

            <div className="overflow-x-auto rounded-2xl border border-slate-800">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-900 text-slate-400">
                  <tr>
                    <th className="p-3">رقم الوحدة</th>
                    <th className="p-3">المكوّن</th>
                    <th className="p-3">الفصيلة</th>
                    <th className="p-3">الحجم</th>
                    <th className="p-3">الانتهاء</th>
                    <th className="p-3">الفحص المصلي</th>
                    <th className="p-3">الحالة</th>
                    <th className="p-3">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {units.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-900/50">
                      <td className="p-3 font-mono font-bold text-white">
                        {u.unitNumber}
                      </td>
                      <td className="p-3">
                        {COMPONENT_LABELS[u.componentType] || u.componentType}
                      </td>
                      <td className="p-3 font-mono font-black text-rose-400">
                        {u.bloodGroup}
                      </td>
                      <td className="p-3 font-mono">{u.volumeMl} ml</td>
                      <td className="p-3 font-mono">
                        {u.expiresAt.slice(0, 10)}
                      </td>
                      <td className="p-3">
                        {u.screeningStatus}
                        {u.screeningReportReference && (
                          <div className="text-xs">
                            {u.screeningReportReference}
                          </div>
                        )}
                      </td>
                      <td className="p-3">{u.status}</td>
                      <td className="p-3">
                        {canInventory &&
                          (screeningUnitId === u.id ? (
                            <form
                              onSubmit={(e) => void handleScreening(e, u.id)}
                            >
                              <fieldset
                                disabled={busyAction === `screen-${u.id}`}
                                className="grid gap-2"
                              >
                                <label className="grid gap-1">
                                  مرجع تقرير الفحص المعتمد
                                  <input
                                    required
                                    maxLength={100}
                                    value={screeningReportReference}
                                    onChange={(e) =>
                                      setScreeningReportReference(
                                        e.target.value,
                                      )
                                    }
                                    className="rounded border px-2 py-1"
                                  />
                                </label>
                                <label className="grid gap-1">
                                  قرار الفحص المصلي
                                  <select
                                    required
                                    value={screeningStatus}
                                    onChange={(e) =>
                                      setScreeningStatus(e.target.value)
                                    }
                                    className="rounded border px-2 py-1"
                                  >
                                    <option value="">اختر قرار التقرير</option>
                                    <option value="CLEARED">
                                      إجازة الوحدة
                                    </option>
                                    <option value="REACTIVE_QUARANTINED">
                                      نتيجة تفاعلية · إبقاء في الحجر
                                    </option>
                                  </select>
                                </label>
                                <button
                                  type="submit"
                                  disabled={
                                    !screeningReportReference.trim() ||
                                    !screeningStatus
                                  }
                                  className="rounded bg-indigo-600 px-2 py-1 text-white disabled:opacity-50"
                                >
                                  حفظ نتيجة الفحص
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setScreeningUnitId(null)}
                                >
                                  إلغاء
                                </button>
                              </fieldset>
                            </form>
                          ) : (
                            u.status === "QUARANTINED" &&
                            u.screeningStatus === "PENDING" && (
                              <button
                                type="button"
                                onClick={() => {
                                  setScreeningReportReference("");
                                  setScreeningStatus("");
                                  setScreeningUnitId(u.id);
                                }}
                                disabled={busyAction === `screen-${u.id}`}
                                className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold"
                              >
                                تسجيل نتيجة الفحص المصلي
                              </button>
                            )
                          ))}
                      </td>
                    </tr>
                  ))}
                  {units.length === 0 && (
                    <tr>
                      <td
                        colSpan={8}
                        className="p-6 text-center text-slate-500"
                      >
                        لا توجد وحدات دم مسجلة في المخزون بعد
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {!loading && activeTab === "crossmatch" && (
          <div className="space-y-3">
            {canCrossmatch && (
              <CrossmatchForm
                units={units.filter(
                  (unit) =>
                    unit.status === "AVAILABLE" &&
                    unit.screeningStatus === "CLEARED" &&
                    !!unit.screeningReportReference &&
                    Date.parse(unit.expiresAt) > Date.now(),
                )}
                onSaved={reloadData}
              />
            )}
            <div className="overflow-x-auto rounded-2xl border border-slate-800">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-900 text-slate-400">
                  <tr>
                    <th className="p-3">المريض</th>
                    <th className="p-3">فصيلة المريض</th>
                    <th className="p-3">الوحدة / الفصيلة</th>
                    <th className="p-3">النتيجة</th>
                    <th className="p-3">الحالة</th>
                    <th className="p-3">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {crossmatches.map((cm) => (
                    <tr key={cm.id}>
                      <td className="p-3 font-bold text-white">
                        {cm.patient.fullName} ({cm.patient.mrn})
                      </td>
                      <td className="p-3 font-mono text-rose-300">
                        {cm.patientBloodGroup}
                      </td>
                      <td className="p-3 font-mono">
                        {cm.bloodUnit.unitNumber} ({cm.bloodUnit.bloodGroup})
                      </td>
                      <td className="p-3 text-emerald-400">
                        {cm.crossmatchResult}
                        <div>
                          {cm.crossmatchReportReference ||
                            "مرجع المطابقة غير مسجل"}
                        </div>
                      </td>
                      <td className="p-3">{cm.status}</td>
                      <td className="p-3 flex gap-2">
                        {canCrossmatch &&
                          cm.crossmatchReportReference &&
                          cm.status === "ACTIVE" &&
                          !cm.verifiedById &&
                          cm.performedById !== user?.id && (
                            <button
                              type="button"
                              onClick={() => handleVerifyCrossmatch(cm.id)}
                              disabled={busyAction !== null}
                              className="px-3 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold"
                            >
                              اعتماد التوافق (4 عيون)
                            </button>
                          )}
                        {canCrossmatch &&
                          cm.crossmatchReportReference &&
                          cm.status === "ACTIVE" &&
                          cm.verifiedById && (
                            <button
                              type="button"
                              onClick={() => handleIssueUnit(cm.id)}
                              disabled={busyAction !== null}
                              className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold"
                            >
                              صرف للقسم
                            </button>
                          )}
                      </td>
                    </tr>
                  ))}
                  {crossmatches.length === 0 && (
                    <tr>
                      <td
                        colSpan={6}
                        className="p-6 text-center text-slate-500"
                      >
                        لا توجد فحوصات توافق مسجلة
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {!loading && activeTab === "transfusion" && (
          <div className="overflow-x-auto rounded-2xl border border-slate-800">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-900 text-slate-400">
                <tr>
                  <th className="p-3">المريض</th>
                  <th className="p-3">الوحدة</th>
                  <th className="p-3">التحقق المزدوج بجانب السرير</th>
                  <th className="p-3">الحالة</th>
                  <th className="p-3">اليقظة الدموية</th>
                  <th className="p-3">إجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {transfusions.map((tr) => (
                  <tr key={tr.id}>
                    <td className="p-3 font-bold text-white">
                      {tr.patient.fullName} ({tr.patient.mrn})
                    </td>
                    <td className="p-3 font-mono">
                      {tr.bloodUnit.unitNumber} ({tr.bloodUnit.bloodGroup})
                    </td>
                    <td className="p-3">
                      {tr.bedsideVerifier1Id && tr.bedsideVerifier2Id
                        ? "مكتمل (2 ممرضين + باركود)"
                        : tr.bedsideVerifier1Id
                          ? "التحقق الأول مكتمل — بانتظار الممرض الثاني"
                          : "بانتظار التحقق المزدوج"}
                    </td>
                    <td className="p-3">
                      {tr.status}
                      {tr.volumeTransfusedMl != null && (
                        <div>الحجم المنقول {tr.volumeTransfusedMl} مل</div>
                      )}
                      <TransfusionEventHistory events={tr.events ?? []} />
                    </td>
                    <td className="p-3">
                      {tr.hasReaction ? (
                        <span className="px-2 py-0.5 rounded-lg bg-rose-950/70 text-rose-300 border border-rose-500/50">
                          تفاعل ({tr.reactionSeverity}) — حادثة{" "}
                          {tr.clinicalIncident?.incidentNumber || "مسجلة"}
                        </span>
                      ) : (
                        <span className="text-slate-400">لا توجد تفاعلات</span>
                      )}
                    </td>
                    <td className="p-3">
                      {canTransfuse &&
                        tr.status === "ISSUED" &&
                        tr.bedsideVerifier1Id !== user?.id &&
                        (scanningId === tr.id ? (
                          <BedsideScanForm
                            disabled={busyAction !== null}
                            onVerify={(mrn, bag) =>
                              void handleBedsideScan(tr.id, mrn, bag)
                            }
                            onCancel={() => setScanningId(null)}
                          />
                        ) : (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            className="rounded-lg bg-sky-700 px-3 py-1"
                            onClick={() => setScanningId(tr.id)}
                          >
                            {tr.bedsideVerifier1Id
                              ? "إجراء التحقق الثاني"
                              : "إجراء التحقق الأول"}
                          </button>
                        ))}
                      {canTransfuse && tr.status === "VERIFIED_BEDSIDE" && (
                        <button
                          type="button"
                          onClick={() => handleStartTransfusion(tr.id)}
                          disabled={busyAction !== null}
                          className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold"
                        >
                          بدء نقل الدم
                        </button>
                      )}
                      {canTransfuse && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {[
                            "VERIFIED_BEDSIDE",
                            "IN_PROGRESS",
                            "COMPLETED",
                            "STOPPED_REACTION",
                          ].includes(tr.status) && (
                            <button
                              type="button"
                              disabled={busyAction !== null || pendingVitals}
                              className="rounded border border-slate-600 px-2 py-1"
                              onClick={() =>
                                setMonitoring({
                                  transfusionId: tr.id,
                                  action: "vitals",
                                })
                              }
                            >
                              تسجيل المراقبة
                            </button>
                          )}
                          {tr.status === "IN_PROGRESS" && (
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              className="rounded border border-emerald-600 px-2 py-1"
                              onClick={() =>
                                setMonitoring({
                                  transfusionId: tr.id,
                                  action: "complete",
                                })
                              }
                            >
                              إنهاء النقل
                            </button>
                          )}
                          {["IN_PROGRESS", "COMPLETED"].includes(tr.status) &&
                            !tr.hasReaction && (
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                className="rounded border border-rose-500 px-2 py-1 text-rose-300"
                                onClick={() =>
                                  setMonitoring({
                                    transfusionId: tr.id,
                                    action: "reaction",
                                  })
                                }
                              >
                                الإبلاغ عن تفاعل
                              </button>
                            )}
                        </div>
                      )}
                      {canTransfuse && monitoring?.transfusionId === tr.id && (
                        <TransfusionMonitoringForm
                          key={`${tr.id}:${tr.status}:${monitoring.action}`}
                          action={monitoring.action}
                          status={tr.status}
                          disabled={
                            busyAction !== null ||
                            (pendingVitals && monitoring.action === "vitals")
                          }
                          onSave={(payload) =>
                            void saveMonitoring(
                              `/blood-bank/transfusions/${tr.id}/${monitoring.action}`,
                              monitoring.action,
                              payload,
                            )
                          }
                          onCancel={() => setMonitoring(null)}
                        />
                      )}
                    </td>
                  </tr>
                ))}
                {transfusions.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-6 text-center text-slate-500">
                      لا توجد عمليات نقل دم مسجلة
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
