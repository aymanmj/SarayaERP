// client/src/pages/clinical/icu/IcuDashboard.tsx

import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Activity,
  AlertCircle,
  Bed,
  FileSignature,
  HeartPulse,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Users,
} from "lucide-react";
import { apiClient } from "../../../api/apiClient";
import { HandoverNoteModal } from "../transfers/HandoverNoteModal";
import { useAuthStore } from "../../../stores/authStore";
import {
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "../../../components/ui/SarayaPrimitives";

export const IcuDashboard = () => {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";

  const [transfers, setTransfers] = useState<any[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [patients, setPatients] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();
  const canManageTransfers = useAuthStore(
    (state) => state.user?.permissions.includes("transfers:manage") ?? false,
  );
  const [cancellingId, setCancellingId] = useState<number | null>(null);

  const cancelTransfer = async (id: number) => {
    if (
      !window.confirm(
        t("icu.dashboard.cancelTransferConfirm", "هل تريد إلغاء طلب النقل وتحرير حجز الوجهة؟"),
      )
    )
      return;
    setCancellingId(id);
    try {
      await apiClient.patch(`/transfers/${id}/cancel`);
      await fetchData();
    } catch (error) {
      const message = (error as { response?: { data?: { message?: string } } }).response
        ?.data?.message;
      window.alert(message || t("icu.dashboard.cancelTransferFailed", "تعذر إلغاء طلب النقل."));
    } finally {
      setCancellingId(null);
    }
  };

  // Handover Modal State
  const [showHandoverModal, setShowHandoverModal] = useState(false);
  const [selectedTransfer, setSelectedTransfer] = useState<any>(null);

  // Bed Allocation State
  const [wardTree, setWardTree] = useState<any[]>([]);
  const [allocatingTransferId, setAllocatingTransferId] = useState<number | null>(null);
  const [selectedBedId, setSelectedBedId] = useState<string>("");

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    setLoading(true);

    try {
      const res = await apiClient.get("/transfers/pending");
      setTransfers(res.data);
    } catch (err) {
      console.error("Failed to load transfers:", err);
    }

    try {
      const res = await apiClient.get("/icu/dashboard/stats");
      setStats(res.data);
    } catch (err) {
      console.error("Failed to load ICU stats:", err);
    }

    try {
      const res = await apiClient.get("/icu/patients");
      setPatients(res.data);
    } catch (err) {
      console.error("Failed to load ICU patients:", err);
    }

    try {
      const res = await apiClient.get("/beds/tree");
      const icuTree = res.data.filter(
        (w: any) => w.type === "ICU" || w.name.includes("عناية") || w.name.includes("ICU"),
      );
      setWardTree(icuTree);
    } catch (err) {
      console.error("Failed to load ICU ward tree:", err);
    }

    setLoading(false);
  };

  const allocateBed = async (id: number, bedId: number) => {
    try {
      await apiClient.patch(`/transfers/${id}/allocate`, { toBedId: bedId });
      fetchData();
    } catch (err) {
      console.error(err);
      alert(t("icu.dashboard.transfers.allocateFailed", "فشل تعيين السرير"));
    }
  };

  const confirmArrival = async (id: number) => {
    try {
      await apiClient.patch(`/transfers/${id}/arrive`);
      fetchData();
    } catch (err) {
      console.error(err);
      alert(t("icu.dashboard.transfers.arrivalFailed", "فشل تأكيد الوصول"));
    }
  };

  if (loading)
    return (
      <div className="flex flex-col items-center justify-center h-[calc(100vh-200px)] text-slate-400">
        <Loader2 className="w-10 h-10 animate-spin text-sky-500 mb-4" />
        <span className="text-sm">
          {t("icu.dashboard.loading", "جارِ تحميل بيانات العناية المركزة...")}
        </span>
      </div>
    );

  return (
    <div
      className="flex flex-col h-full text-slate-100 p-4 lg:p-6 space-y-5 overflow-hidden max-w-7xl mx-auto"
      dir={isRtl ? "rtl" : "ltr"}
    >
      {/* 1. Header */}
      <SarayaPageHeader
        icon={<Activity className="w-5 h-5" />}
        title={t("icu.dashboard.title", "لوحة تحكم العناية المركزة (ICU)")}
        subtitle={t(
          "icu.dashboard.subtitle",
          "مراقبة حية للمرضى، الأسرة، والتحويلات القادمة للعناية الفائقة",
        )}
        actions={
          <button
            type="button"
            onClick={() => fetchData()}
            className="px-4 py-2 bg-slate-800 border border-slate-700 rounded-xl text-slate-200 hover:bg-slate-700 transition-colors inline-flex items-center gap-2 text-xs md:text-sm font-semibold shadow-sm cursor-pointer"
          >
            <RefreshCw className="w-4 h-4 text-sky-400" />
            {t("icu.dashboard.refresh", "تحديث البيانات")}
          </button>
        }
      />

      {/* 2. STATS CARDS */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 shrink-0">
        <SarayaKpiCard
          label={t("icu.dashboard.stats.admitted", "المرضى المنومين")}
          value={patients.length}
          accent="sky"
          icon={<Users className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label={t("icu.dashboard.stats.bedsAvailable", "الأسرة المتاحة")}
          value={stats?.beds?.available ?? 0}
          accent="emerald"
          icon={<Bed className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label={t("icu.dashboard.stats.activeVentilators", "أجهزة التنفس النشطة")}
          value={stats?.activeVentilators ?? 0}
          accent="purple"
          icon={<HeartPulse className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label={t("icu.dashboard.stats.pendingTransfers", "طلبات نقل معلقة")}
          value={transfers.length}
          accent="rose"
          icon={<ShieldAlert className="w-5 h-5" />}
        />
      </div>

      {/* 3. MAIN CONTENT GRID */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 flex-1 min-h-0">
        {/* RIGHT COLUMN (RTL) / MAIN AREA - PATIENTS */}
        <div className="lg:col-span-2 flex flex-col saraya-card bg-slate-900/60 border border-slate-800 rounded-2xl overflow-hidden shadow-sm h-[580px] lg:h-auto">
          <div className="px-5 py-3.5 border-b border-slate-800 bg-slate-950/60 shrink-0 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <Users className="w-4 h-4 text-sky-400" />
              {t("icu.dashboard.patients.title", "مرضى العناية المركزة حالياً")}
            </h2>
            <span className="text-xs text-slate-400 tabular-nums">{patients.length}</span>
          </div>

          <div className="flex-1 overflow-y-auto custom-scrollbar p-4 space-y-3">
            {patients.length === 0 ? (
              <div className="text-center text-slate-500 flex flex-col items-center justify-center h-full">
                <Bed className="w-14 h-14 mb-3 opacity-25" />
                <p className="text-sm">
                  {t("icu.dashboard.patients.empty", "لا يوجد مرضى منومين في العناية المركزة حالياً.")}
                </p>
              </div>
            ) : (
              patients.map((p) => (
                <div
                  key={p.id}
                  className="p-4 bg-slate-900 border border-slate-800 hover:border-sky-500/40 rounded-2xl transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4 group"
                >
                  <div className="flex items-center gap-3.5">
                    <div className="w-12 h-12 rounded-2xl bg-sky-500/10 border border-sky-500/25 flex items-center justify-center text-sky-400 font-bold text-lg shrink-0">
                      {p.patient?.fullName?.charAt(0) || "?"}
                    </div>
                    <div>
                      <h3 className="font-bold text-slate-100 text-sm leading-tight mb-1.5">
                        {p.patient?.fullName}
                      </h3>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {p.patient?.mrn && (
                          <SarayaLtrBadge className="text-slate-400">
                            #{p.patient.mrn}
                          </SarayaLtrBadge>
                        )}
                        {p.bed && (
                          <span className="bg-sky-900/30 text-sky-300 border border-sky-500/30 px-2.5 py-0.5 rounded-lg inline-flex items-center gap-1.5 font-medium text-[11px]">
                            <Bed className="w-3 h-3" />
                            {t("icu.dashboard.patients.bed", "سرير")} {p.bed.bedNumber} (
                            {p.bed.ward?.name})
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex gap-2 w-full sm:w-auto">
                    <button
                      type="button"
                      onClick={() => navigate(`/clinical/icu/patient/${p.encounterId}`)}
                      className="flex-1 sm:flex-none px-4 py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-xl text-xs font-bold transition-colors cursor-pointer"
                    >
                      {t("icu.dashboard.patients.medicalFile", "الملف الطبي")}
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate(`/clinical/icu/flowsheet/${p.encounterId}`)}
                      className="flex-1 sm:flex-none px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-bold transition-colors shadow-sm cursor-pointer"
                    >
                      {t("icu.dashboard.patients.flowsheet", "المخطط السريري")}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* LEFT COLUMN (RTL) - TRANSFERS & OVERVIEW */}
        <div className="flex flex-col gap-5 h-full overflow-hidden shrink-0">
          {/* PENDING TRANSFERS */}
          <div className="flex-1 flex flex-col saraya-card bg-slate-900/60 border border-slate-800 rounded-2xl overflow-hidden shadow-sm">
            <div className="px-5 py-3.5 border-b border-slate-800 bg-slate-950/60 flex justify-between items-center shrink-0">
              <h2 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-amber-400" />
                {t("icu.dashboard.transfers.title", "تحويلات قادمة")}
              </h2>
              {transfers.length > 0 && (
                <span className="bg-rose-500/15 text-rose-400 border border-rose-500/30 text-[11px] px-2 py-0.5 rounded-full font-bold tabular-nums">
                  {transfers.length} {t("icu.dashboard.transfers.pending", "معلق")}
                </span>
              )}
            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar p-4 space-y-3">
              {transfers.length === 0 ? (
                <div className="text-center py-8">
                  <AlertCircle className="w-8 h-8 text-slate-600 mx-auto mb-2.5 opacity-60" />
                  <p className="text-xs text-slate-500">
                    {t("icu.dashboard.transfers.empty", "لا توجد طلبات نقل معلقة حالياً.")}
                  </p>
                </div>
              ) : (
                transfers.map((tr) => (
                  <div
                    key={tr.id}
                    className="p-4 border border-slate-800 bg-slate-950/60 rounded-2xl shadow-sm relative overflow-hidden"
                  >
                    <div
                      className={`absolute top-0 ${isRtl ? "right-0" : "left-0"} w-1 h-full bg-amber-500`}
                    />
                    <div className="flex justify-between items-start mb-2.5">
                      <span className="font-bold text-slate-100 text-sm">
                        {tr.encounter?.patient?.fullName}
                      </span>
                    </div>

                    <div className="mb-3.5">
                      <span
                        className={`inline-block text-[11px] font-bold px-2.5 py-0.5 rounded-full mb-2 ${
                          tr.status === "REQUESTED"
                            ? "bg-amber-900/30 text-amber-400 border border-amber-500/30"
                            : tr.status === "BED_ALLOCATED"
                              ? "bg-purple-900/30 text-purple-400 border border-purple-500/30"
                              : "bg-sky-900/30 text-sky-400 border border-sky-500/30"
                        }`}
                      >
                        {tr.status === "REQUESTED"
                          ? t("icu.dashboard.transfers.statusRequested", "طلب جديد - في انتظار سرير")
                          : tr.status === "BED_ALLOCATED"
                            ? t("icu.dashboard.transfers.statusAllocated", "تم تعيين سرير - بانتظار المريض")
                            : tr.status === "HANDOVER_SIGNED"
                              ? t("icu.dashboard.transfers.statusHandover", "اكتمل تسليم الحالة")
                              : tr.status}
                      </span>
                      <p className="text-xs text-slate-400 bg-slate-900 p-3 rounded-xl border border-slate-800 leading-relaxed">
                        <span className="text-slate-500 block mb-1">
                          {t("icu.dashboard.transfers.reason", "سبب تحويل الحالة:")}
                        </span>
                        {tr.reason}
                      </p>
                    </div>

                    <div className="flex flex-col gap-2 w-full">
                      {tr.status === "REQUESTED" &&
                        (allocatingTransferId === tr.id ? (
                          <div className="flex flex-col gap-2 w-full p-3 bg-slate-950 border border-amber-500/30 rounded-xl">
                            <label className="text-xs font-bold text-amber-400 block">
                              {t("icu.dashboard.transfers.selectBed", "اختر سريراً متاحاً:")}
                            </label>
                            <select
                              className="w-full bg-slate-900 border border-slate-700 text-slate-100 text-xs p-2.5 rounded-lg outline-none focus:border-amber-500"
                              value={selectedBedId}
                              onChange={(e) => setSelectedBedId(e.target.value)}
                            >
                              <option value="">
                                {t("icu.dashboard.transfers.bedPlaceholder", "-- اختر السرير --")}
                              </option>
                              {wardTree.flatMap((w) =>
                                w.rooms.flatMap((r: any) =>
                                  r.beds
                                    .filter((b: any) => b.status === "AVAILABLE")
                                    .map((b: any) => (
                                      <option key={b.id} value={b.id}>
                                        {w.name} - {t("icu.dashboard.transfers.bedLabel", "السرير")}{" "}
                                        {b.bedNumber}{" "}
                                        {r.roomNumber
                                          ? `(${t("icu.dashboard.transfers.roomLabel", "غرفة")} ${r.roomNumber})`
                                          : ""}
                                      </option>
                                    )),
                                ),
                              )}
                            </select>
                            <div className="flex gap-2 mt-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setAllocatingTransferId(null);
                                  setSelectedBedId("");
                                }}
                                className="flex-1 bg-slate-800 border border-slate-700 text-slate-300 py-2 rounded-lg text-xs font-bold hover:bg-slate-700"
                              >
                                {t("icu.dashboard.transfers.cancel", "إلغاء")}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (!selectedBedId)
                                    return alert(
                                      t(
                                        "icu.dashboard.transfers.selectBedAlert",
                                        "يرجى اختيار السرير المتاح من القائمة",
                                      ),
                                    );
                                  allocateBed(tr.id, Number(selectedBedId));
                                  setAllocatingTransferId(null);
                                  setSelectedBedId("");
                                }}
                                className="flex-1 bg-amber-600 hover:bg-amber-500 text-white py-2 rounded-lg text-xs font-bold"
                              >
                                {t("icu.dashboard.transfers.confirmAllocation", "تأكيد الحجز")}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setAllocatingTransferId(tr.id)}
                            className="w-full py-2.5 bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-400 rounded-xl text-xs font-bold transition-colors cursor-pointer"
                          >
                            {t("icu.dashboard.transfers.allocateBed", "تخصيص سرير لاستقبال الحالة")}
                          </button>
                        ))}

                      {(tr.status === "BED_ALLOCATED" || tr.status === "HANDOVER_DRAFTED") && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedTransfer(tr);
                            setShowHandoverModal(true);
                          }}
                          className="w-full py-2.5 flex items-center justify-center gap-1.5 bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-indigo-400 rounded-xl text-xs font-bold transition-colors cursor-pointer"
                        >
                          <FileSignature className="w-3.5 h-3.5" />
                          {tr.status === "HANDOVER_DRAFTED"
                            ? t("icu.dashboard.transfers.handoverDrafted", "متابعة تقرير التسليم SBAR")
                            : t("icu.dashboard.transfers.handoverReview", "استلام المريض ومراجعة SBAR")}
                        </button>
                      )}

                      {tr.status === "HANDOVER_SIGNED" && (
                        <button
                          type="button"
                          onClick={() => confirmArrival(tr.id)}
                          className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold shadow-sm transition-colors cursor-pointer"
                        >
                          {t("icu.dashboard.transfers.confirmArrival", "تأكيد وصول المريض للعناية")}
                        </button>
                      )}

                      {canManageTransfers && (
                        <button
                          type="button"
                          onClick={() => cancelTransfer(tr.id as number)}
                          disabled={cancellingId !== null}
                          className="w-full py-2 text-xs text-rose-400 border border-rose-500/30 rounded-xl hover:bg-rose-500/10 disabled:opacity-50 cursor-pointer"
                        >
                          {t("icu.dashboard.cancelTransfer", "إلغاء طلب النقل")}
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* BED UTILIZATION COMPACT */}
          <div className="saraya-card bg-slate-900/60 border border-slate-800 rounded-2xl p-4 shadow-sm shrink-0">
            <h2 className="text-sm font-bold text-slate-100 mb-3 flex items-center gap-2">
              <Bed className="w-4 h-4 text-emerald-400" />
              {t("icu.dashboard.bedSummary.title", "ملخص الأسرة")}
            </h2>
            <div className="space-y-2.5">
              <div className="flex justify-between items-center bg-slate-950/60 px-3 py-2.5 rounded-xl border border-slate-800">
                <span className="text-xs text-slate-400">
                  {t("icu.dashboard.bedSummary.total", "إجمالي أسرة العناية")}
                </span>
                <span className="font-bold text-slate-100 tabular-nums">
                  {stats?.beds?.total ?? 0}
                </span>
              </div>
              <div className="flex justify-between items-center bg-slate-950/60 px-3 py-2.5 rounded-xl border border-slate-800">
                <span className="text-xs text-slate-400 flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-rose-500" />
                  {t("icu.dashboard.bedSummary.occupied", "مشغول")}
                </span>
                <span className="font-bold text-rose-400 tabular-nums">
                  {stats?.beds?.occupied ?? 0}
                </span>
              </div>
              <div className="flex justify-between items-center bg-emerald-500/10 px-3 py-2.5 rounded-xl border border-emerald-500/25">
                <span className="text-xs text-emerald-400 font-semibold flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  {t("icu.dashboard.bedSummary.available", "متاح (Available)")}
                </span>
                <span className="font-black text-emerald-400 text-base tabular-nums">
                  {stats?.beds?.available ?? 0}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <HandoverNoteModal
        key={selectedTransfer?.id ?? "none"}
        isOpen={showHandoverModal}
        onClose={() => setShowHandoverModal(false)}
        transferId={selectedTransfer?.id}
        patientName={selectedTransfer?.encounter?.patient?.fullName || ""}
        existingData={selectedTransfer?.handoverNote}
        onSuccess={() => {
          setShowHandoverModal(false);
          fetchData();
        }}
      />
    </div>
  );
};
