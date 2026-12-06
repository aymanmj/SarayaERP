// src/pages/SurgerySchedulePage.tsx

import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import {
  Activity,
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  LayoutGrid,
  List,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react";
import { DatePicker } from "@/components/ui/date-picker";
import { useAuthStore } from "../stores/authStore";
import { SurgicalPackagesModal } from "../components/surgery/SurgicalPackagesModal";
import { formatMoney } from "../utils/money";
import { extractApiErrorMessage } from "../lib/queryClient";
import type { SurgeryCaseLite, SurgeryStatus, SurgeryTeamRole } from "../api/surgery";
import {
  useActiveInpatients,
  useCreateTheatre,
  useScheduleSurgery,
  useStaffList,
  useSurgeryCases,
  useSurgeryServiceItems,
  useSurgeryTheatres,
} from "../hooks/useSurgeryQueries";

type ViewMode = "list" | "board";
type StatusFilter = "ALL" | SurgeryStatus;

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

function formatTime(iso: string, locale: string = "ar") {
  return new Date(iso).toLocaleTimeString(locale === "ar" ? "ar-LY" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getStatusBadgeClass(s: SurgeryStatus) {
  switch (s) {
    case "SCHEDULED":
      return "bg-sky-900/40 text-sky-300 border-sky-500/30";
    case "IN_PROGRESS":
      return "bg-amber-900/40 text-amber-300 border-amber-500/40";
    case "RECOVERY":
      return "bg-violet-900/40 text-violet-300 border-violet-500/40";
    case "COMPLETED":
      return "bg-emerald-900/40 text-emerald-300 border-emerald-500/30";
    case "CANCELLED":
      return "bg-rose-900/40 text-rose-300 border-rose-500/30";
    default:
      return "bg-slate-800 text-slate-300 border-slate-700";
  }
}

export default function SurgerySchedulePage() {
  const { t, i18n } = useTranslation();
  const isRtl =
    typeof i18n?.dir === "function"
      ? i18n.dir() === "rtl"
      : i18n?.language !== "en";
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuthStore();

  const requestedEncounterId = searchParams.get("encounterId") ?? "";

  const [date, setDate] = useState(getTodayIso);
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [theatreFilter, setTheatreFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  // Modal State
  const [showModal, setShowModal] = useState(() => Boolean(requestedEncounterId));
  const [showOTModal, setShowOTModal] = useState(false);
  const [showPackagesModal, setShowPackagesModal] = useState(false);
  const [newOTName, setNewOTName] = useState("");

  // Booking Form
  const [form, setForm] = useState(() => ({
    encounterId: requestedEncounterId,
    theatreId: "",
    serviceItemId: "",
    startTime: "08:00",
    durationMinutes: 60,
    surgeonId: "",
    assistantId: "",
    anesthetistId: "",
    anesthesiaTechId: "",
    scrubNurseId: "",
    circulatingNurseId: "",
  }));

  // TanStack Query hooks
  const casesQuery = useSurgeryCases(date);
  const theatresQuery = useSurgeryTheatres();
  const serviceItemsQuery = useSurgeryServiceItems();
  const inpatientsQuery = useActiveInpatients();
  const staffQuery = useStaffList();

  const scheduleMutation = useScheduleSurgery();
  const createTheatreMutation = useCreateTheatre();

  const cases = useMemo(() => casesQuery.data ?? [], [casesQuery.data]);
  const theatres = useMemo(() => theatresQuery.data ?? [], [theatresQuery.data]);
  const surgeryItems = useMemo(
    () => serviceItemsQuery.data ?? [],
    [serviceItemsQuery.data],
  );
  const inpatients = useMemo(
    () => inpatientsQuery.data ?? [],
    [inpatientsQuery.data],
  );
  const users = useMemo(() => staffQuery.data ?? [], [staffQuery.data]);

  useEffect(() => {
    if (casesQuery.isError) {
      toast.error(t("surgery.toast.loadFailed", "فشل تحميل جدول العمليات"));
    }
  }, [casesQuery.isError, t]);

  const selectedSurgery = useMemo(
    () => surgeryItems.find((s) => s.id === Number(form.serviceItemId)),
    [surgeryItems, form.serviceItemId],
  );

  // KPI metrics (computed across all cases for the selected date)
  const kpis = useMemo(() => {
    let scheduled = 0;
    let inProgress = 0;
    let recovery = 0;
    let completed = 0;
    let cancelled = 0;

    for (const c of cases) {
      if (c.status === "SCHEDULED") scheduled += 1;
      else if (c.status === "IN_PROGRESS") inProgress += 1;
      else if (c.status === "RECOVERY") recovery += 1;
      else if (c.status === "COMPLETED") completed += 1;
      else if (c.status === "CANCELLED") cancelled += 1;
    }

    return {
      total: cases.length,
      scheduled,
      inProgress,
      recovery,
      completed,
      cancelled,
    };
  }, [cases]);

  // Client-side search & filters on the active date's OR schedule
  const filteredCases = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return cases.filter((c) => {
      if (statusFilter !== "ALL" && c.status !== statusFilter) return false;
      if (theatreFilter !== "ALL") {
        const matchesId =
          c.theatre.id !== undefined && String(c.theatre.id) === theatreFilter;
        const matchesName = c.theatre.name === theatreFilter;
        if (!matchesId && !matchesName) return false;
      }
      if (!q) return true;
      const teamText = c.team
        .map((m) => m.user.fullName.toLowerCase())
        .join(" ");
      return (
        c.surgeryName.toLowerCase().includes(q) ||
        c.encounter.patient.fullName.toLowerCase().includes(q) ||
        c.encounter.patient.mrn.toLowerCase().includes(q) ||
        c.theatre.name.toLowerCase().includes(q) ||
        (c.serviceItem?.code?.toLowerCase().includes(q) ?? false) ||
        teamText.includes(q)
      );
    });
  }, [cases, statusFilter, theatreFilter, searchQuery]);

  // OR Room-Board grouping
  const roomGroups = useMemo(() => {
    const groups: { id: string; name: string; theatreId?: number; items: SurgeryCaseLite[] }[] =
      [];
    const seen = new Map<string, number>();

    for (const th of theatres) {
      if (theatreFilter !== "ALL" && String(th.id) !== theatreFilter && th.name !== theatreFilter) {
        continue;
      }
      seen.set(th.name, groups.length);
      groups.push({
        id: String(th.id),
        theatreId: th.id,
        name: th.name,
        items: [],
      });
    }

    for (const c of filteredCases) {
      const idx = seen.get(c.theatre.name);
      if (idx !== undefined) {
        groups[idx].items.push(c);
      } else {
        seen.set(c.theatre.name, groups.length);
        groups.push({
          id: String(c.theatre.id ?? c.theatre.name),
          theatreId: c.theatre.id,
          name: c.theatre.name,
          items: [c],
        });
      }
    }

    return groups;
  }, [theatres, filteredCases, theatreFilter]);

  const getStatusLabel = (status: SurgeryStatus) => {
    switch (status) {
      case "SCHEDULED":
        return t("surgery.status.scheduled", "مجدولة");
      case "IN_PROGRESS":
        return t("surgery.status.inProgress", "جارية الآن");
      case "RECOVERY":
        return t("surgery.status.recovery", "إفاقة");
      case "COMPLETED":
        return t("surgery.status.completed", "مكتملة");
      case "CANCELLED":
        return t("surgery.status.cancelled", "ملغاة");
    }
  };

  const openBookingForTheatre = (theatreId?: number) => {
    setForm((prev) => ({
      ...prev,
      theatreId: theatreId ? String(theatreId) : prev.theatreId,
    }));
    setShowModal(true);
  };

  const handleBook = async () => {
    if (!form.encounterId || !form.theatreId || !form.serviceItemId) {
      toast.warning(
        t(
          "surgery.toast.selectRequired",
          "يرجى اختيار المريض وغرفة العمليات ونوع العملية",
        ),
      );
      return;
    }

    const start = new Date(`${date}T${form.startTime}`);
    const end = new Date(start.getTime() + form.durationMinutes * 60000);

    const teamMembers: { userId: number; role: SurgeryTeamRole }[] = [];
    if (form.surgeonId)
      teamMembers.push({ userId: Number(form.surgeonId), role: "SURGEON" });
    if (form.assistantId)
      teamMembers.push({
        userId: Number(form.assistantId),
        role: "ASSISTANT_SURGEON",
      });
    if (form.anesthetistId)
      teamMembers.push({
        userId: Number(form.anesthetistId),
        role: "ANESTHETIST",
      });
    if (form.anesthesiaTechId)
      teamMembers.push({
        userId: Number(form.anesthesiaTechId),
        role: "TECHNICIAN",
      });
    if (form.scrubNurseId)
      teamMembers.push({
        userId: Number(form.scrubNurseId),
        role: "SCRUB_NURSE",
      });
    if (form.circulatingNurseId)
      teamMembers.push({
        userId: Number(form.circulatingNurseId),
        role: "CIRCULATING_NURSE",
      });

    try {
      await scheduleMutation.mutateAsync({
        encounterId: Number(form.encounterId),
        theatreId: Number(form.theatreId),
        serviceItemId: Number(form.serviceItemId),
        scheduledStart: start.toISOString(),
        scheduledEnd: end.toISOString(),
        teamMembers,
      });
      toast.success(t("surgery.toast.bookSuccess", "تم حجز العملية بنجاح"));
      setShowModal(false);
    } catch (err: unknown) {
      toast.error(
        extractApiErrorMessage(err, t("surgery.toast.bookFailed", "فشل الحجز")),
      );
    }
  };

  const handleAddOT = async () => {
    if (!newOTName.trim()) return;
    try {
      await createTheatreMutation.mutateAsync(newOTName.trim());
      toast.success(
        t("surgery.toast.otAdded", "تم إضافة غرفة العمليات بنجاح"),
      );
      setShowOTModal(false);
      setNewOTName("");
    } catch (err: unknown) {
      toast.error(
        extractApiErrorMessage(
          err,
          t("surgery.toast.otAddFailed", "فشل إضافة الغرفة"),
        ),
      );
    }
  };

  const renderCaseCard = (c: SurgeryCaseLite, compact = false) => {
    const surgeons = c.team.filter((member) =>
      ["SURGEON", "ASSISTANT_SURGEON"].includes(member.role),
    );
    const anesthesia = c.team.filter((member) =>
      ["ANESTHETIST", "TECHNICIAN"].includes(member.role),
    );
    const nursing = c.team.filter((member) =>
      ["SCRUB_NURSE", "CIRCULATING_NURSE"].includes(member.role),
    );

    return (
      <div
        key={c.id}
        onClick={() => navigate(`/surgery/${c.id}`)}
        className="bg-slate-900/70 border border-slate-800 p-4 rounded-2xl hover:border-sky-500/40 hover:bg-slate-900 cursor-pointer transition group relative overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`px-3 py-1 rounded-full text-xs border font-semibold inline-flex items-center gap-1.5 ${getStatusBadgeClass(
                c.status,
              )}`}
            >
              {c.status === "IN_PROGRESS" && (
                <span className="h-2 w-2 rounded-full bg-amber-400 animate-ping" />
              )}
              {getStatusLabel(c.status)}
            </span>
            {c.serviceItem?.code && (
              <span className="text-[11px] text-slate-400 font-mono bg-slate-950 px-2 py-0.5 rounded border border-slate-800">
                {c.serviceItem.code}
              </span>
            )}
          </div>

          {c.serviceItem && (
            <span className="text-xs text-emerald-400 bg-emerald-950/30 px-2.5 py-1 rounded-lg border border-emerald-800/40 font-mono font-semibold">
              {formatMoney(c.serviceItem.defaultPrice)}
            </span>
          )}
        </div>

        <div className={`flex flex-col ${compact ? "gap-3" : "md:flex-row gap-5"}`}>
          {/* Time & Theatre Box */}
          <div
            className={`flex ${
              compact
                ? "flex-row items-center justify-between px-3 py-2"
                : "flex-col items-center justify-center p-4 min-w-[116px]"
            } bg-slate-950 rounded-xl border border-slate-800 text-center shrink-0`}
          >
            <div className="flex items-center gap-1.5 text-slate-200 font-bold text-base">
              <Clock className="w-3.5 h-3.5 text-sky-400" />
              <span>{formatTime(c.scheduledStart, i18n.language)}</span>
            </div>
            <span className="text-xs text-slate-500">
              {t("common.to", "إلى")} {formatTime(c.scheduledEnd, i18n.language)}
            </span>
            {!compact && (
              <span className="mt-2 text-[11px] text-sky-400 bg-sky-950/40 px-2.5 py-0.5 rounded-md border border-sky-900/50 font-medium">
                {c.theatre.name}
              </span>
            )}
          </div>

          {/* Case & Team Info */}
          <div className="flex-1 space-y-3 min-w-0">
            <div>
              <h3 className="text-lg font-bold text-slate-100 group-hover:text-sky-400 transition truncate">
                {c.surgeryName}
              </h3>
              <div className="text-sm text-slate-400 flex flex-wrap items-center gap-2 mt-1">
                <span>
                  {t("surgery.schedule.patient", "👤 المريض:")}{" "}
                  <strong className="text-slate-200 font-semibold">
                    {c.encounter.patient.fullName}
                  </strong>
                </span>
                <span className="text-slate-600">|</span>
                <span className="font-mono text-xs">
                  {t("surgery.schedule.mrn", "🔢 الملف:")} {c.encounter.patient.mrn}
                </span>
              </div>
            </div>

            {!compact ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 bg-slate-950/40 p-3 rounded-xl border border-slate-800/60">
                <div className="space-y-1">
                  <p className="text-[10px] text-sky-400 uppercase tracking-wider font-bold">
                    {t("surgery.team.surgeonTeam", "فريق الجراحة")}
                  </p>
                  {surgeons.length > 0 ? (
                    surgeons.map((member, idx) => (
                      <div key={idx} className="text-xs text-slate-300">
                        • {member.user.fullName}{" "}
                        <span className="text-[10px] text-slate-500">
                          (
                          {member.role === "SURGEON"
                            ? t("surgery.role.surgeon", "جراح رئيسي")
                            : t("surgery.role.assistantSurgeon", "مساعد جراح")}
                          )
                        </span>
                      </div>
                    ))
                  ) : (
                    <span className="text-[11px] text-slate-500 italic">
                      {t("common.unspecified", "-- غير محدد --")}
                    </span>
                  )}
                </div>

                <div className="space-y-1">
                  <p className="text-[10px] text-amber-400 uppercase tracking-wider font-bold">
                    {t("surgery.team.anesthesiaTeam", "فريق التخدير")}
                  </p>
                  {anesthesia.length > 0 ? (
                    anesthesia.map((member, idx) => (
                      <div key={idx} className="text-xs text-slate-300">
                        • {member.user.fullName}{" "}
                        <span className="text-[10px] text-slate-500">
                          (
                          {member.role === "ANESTHETIST"
                            ? t("surgery.role.anesthetist", "طبيب تخدير")
                            : t("surgery.role.anesthetistTech", "فني تخدير")}
                          )
                        </span>
                      </div>
                    ))
                  ) : (
                    <span className="text-[11px] text-slate-500 italic">
                      {t("common.unspecified", "-- غير محدد --")}
                    </span>
                  )}
                </div>

                <div className="space-y-1">
                  <p className="text-[10px] text-emerald-400 uppercase tracking-wider font-bold">
                    {t("surgery.team.nursingTeam", "فريق التمريض")}
                  </p>
                  {nursing.length > 0 ? (
                    nursing.map((member, idx) => (
                      <div key={idx} className="text-xs text-slate-300">
                        • {member.user.fullName}{" "}
                        <span className="text-[10px] text-slate-500">
                          (
                          {member.role === "SCRUB_NURSE"
                            ? t("surgery.role.scrubNurse", "تعقيم")
                            : t("surgery.role.circulatingNurse", "متجولة")}
                          )
                        </span>
                      </div>
                    ))
                  ) : (
                    <span className="text-[11px] text-slate-500 italic">
                      {t("common.unspecified", "-- غير محدد --")}
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {c.team.slice(0, 3).map((member, idx) => (
                  <span
                    key={idx}
                    className="text-[11px] text-slate-300 bg-slate-950 px-2 py-0.5 rounded border border-slate-800"
                  >
                    {member.user.fullName}
                  </span>
                ))}
                {c.team.length > 3 && (
                  <span className="text-[11px] text-slate-500 px-1.5 py-0.5">
                    +{c.team.length - 3}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div
      className="p-6 text-slate-100 h-full flex flex-col space-y-5 overflow-auto"
      dir={isRtl ? "rtl" : "ltr"}
    >
      {/* Top Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 mb-1">
            <h1 className="text-2xl font-bold text-slate-100">
              {t("surgery.schedule.title", "جدول العمليات الجراحية (OT)")}
            </h1>
            <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-sky-950/60 text-sky-400 border border-sky-800/60 inline-flex items-center gap-1">
              <Building2 className="w-3.5 h-3.5" />
              {t("surgery.schedule.activeTheatresCount", "{{count}} غرف عمليات", {
                count: theatres.length,
              })}
            </span>
          </div>
          <p className="text-sm text-slate-400">
            {t("surgery.schedule.subtitle", "إدارة الحجوزات وغرف العمليات.")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {user?.roles?.includes("ADMIN") && (
            <button
              type="button"
              onClick={() => setShowOTModal(true)}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-sm font-medium transition"
            >
              {t("surgery.schedule.manageOT", "⚙️ إدارة غرف العمليات")}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowPackagesModal(true)}
            data-testid="surgery-open-cap08-packages"
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-sm font-bold shadow-lg transition"
          >
            📦 {t("surgery.schedule.packagesBtn", "الحزم الجراحية DRG")}
          </button>
          <button
            type="button"
            onClick={() => openBookingForTheatre()}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-sm font-bold shadow-lg inline-flex items-center gap-1.5 transition"
          >
            <Plus className="w-4 h-4" />
            <span>{t("surgery.schedule.newBooking", "حجز عملية جديدة")}</span>
          </button>
        </div>
      </div>

      {/* KPI Command Strip */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-3.5">
          <div className="text-xs text-slate-400">
            {t("surgery.kpi.totalToday", "إجمالي عمليات اليوم")}
          </div>
          <div className="text-2xl font-bold text-slate-100 mt-1 font-mono">
            {kpis.total}
          </div>
        </div>

        <div className="bg-slate-900/70 border border-sky-900/40 rounded-2xl p-3.5">
          <div className="text-xs text-sky-400">
            {t("surgery.status.scheduled", "مجدولة")}
          </div>
          <div className="text-2xl font-bold text-sky-300 mt-1 font-mono">
            {kpis.scheduled}
          </div>
        </div>

        <div className="bg-slate-900/70 border border-amber-900/40 rounded-2xl p-3.5">
          <div className="text-xs text-amber-400 flex items-center gap-1.5">
            {kpis.inProgress > 0 && (
              <Activity className="w-3.5 h-3.5 animate-pulse" />
            )}
            <span>{t("surgery.status.inProgress", "جارية الآن")}</span>
          </div>
          <div className="text-2xl font-bold text-amber-300 mt-1 font-mono">
            {kpis.inProgress}
          </div>
        </div>

        <div className="bg-slate-900/70 border border-violet-900/40 rounded-2xl p-3.5">
          <div className="text-xs text-violet-400">
            {t("surgery.status.recovery", "إفاقة")}
          </div>
          <div className="text-2xl font-bold text-violet-300 mt-1 font-mono">
            {kpis.recovery}
          </div>
        </div>

        <div className="bg-slate-900/70 border border-emerald-900/40 rounded-2xl p-3.5 col-span-2 md:col-span-1">
          <div className="text-xs text-emerald-400">
            {t("surgery.status.completed", "مكتملة")}
          </div>
          <div className="text-2xl font-bold text-emerald-300 mt-1 font-mono">
            {kpis.completed}
          </div>
        </div>
      </div>

      {/* Filter & View Toolbar */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Date Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-400 inline-flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5" />
              {t("surgery.schedule.viewDate", "تاريخ العرض:")}
            </span>
            <button
              type="button"
              aria-label={t("surgery.schedule.prevDay", "اليوم السابق")}
              onClick={() => setDate((prev) => shiftIsoDate(prev, -1))}
              className="p-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-300 hover:bg-slate-800"
            >
              {isRtl ? (
                <ChevronRight className="w-4 h-4" />
              ) : (
                <ChevronLeft className="w-4 h-4" />
              )}
            </button>
            <DatePicker
              date={date ? new Date(`${date}T12:00:00Z`) : undefined}
              onChange={(d: Date | undefined) =>
                setDate(d ? d.toISOString().slice(0, 10) : getTodayIso())
              }
              className="bg-slate-950 border-slate-700 h-9 px-2 text-sm"
            />
            <button
              type="button"
              aria-label={t("surgery.schedule.nextDay", "اليوم التالي")}
              onClick={() => setDate((prev) => shiftIsoDate(prev, 1))}
              className="p-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-300 hover:bg-slate-800"
            >
              {isRtl ? (
                <ChevronLeft className="w-4 h-4" />
              ) : (
                <ChevronRight className="w-4 h-4" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setDate(getTodayIso())}
              className="px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-300 hover:bg-slate-800"
            >
              {t("surgery.schedule.today", "اليوم")}
            </button>
          </div>

          {/* Search, Theatre Filter, View Mode & Refresh */}
          <div className="flex flex-wrap items-center gap-2 flex-1 justify-end">
            <div className="relative min-w-[200px] flex-1 max-w-xs">
              <Search className="w-4 h-4 text-slate-500 absolute top-2.5 start-3 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t(
                  "surgery.schedule.searchPlaceholder",
                  "ابحث بالمريض، رقم الملف، العملية، أو الجراح...",
                )}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl ps-9 pe-3 py-1.5 text-sm text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
              />
            </div>

            <select
              aria-label={t("surgery.schedule.filterTheatre", "تصفية حسب غرفة العمليات")}
              value={theatreFilter}
              onChange={(e) => setTheatreFilter(e.target.value)}
              className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-sm text-slate-200"
            >
              <option value="ALL">
                {t("surgery.schedule.allTheatres", "كل غرف العمليات")}
              </option>
              {theatres.map((th) => (
                <option key={th.id} value={String(th.id)}>
                  {th.name}
                </option>
              ))}
            </select>

            <div className="inline-flex rounded-xl bg-slate-950 border border-slate-800 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("list")}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
                  viewMode === "list"
                    ? "bg-sky-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <List className="w-3.5 h-3.5" />
                <span>{t("surgery.schedule.listView", "قائمة")}</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("board")}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
                  viewMode === "board"
                    ? "bg-sky-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>{t("surgery.schedule.boardView", "لوحة الغرف")}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => void casesQuery.refetch()}
              disabled={casesQuery.isFetching}
              title={t("surgery.schedule.refresh", "تحديث الجدول")}
              className="p-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-300 hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw
                className={`w-4 h-4 ${casesQuery.isFetching ? "animate-spin text-sky-400" : ""}`}
              />
            </button>
          </div>
        </div>

        {/* Status Filter Pills */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-800/70">
          {(
            [
              { key: "ALL", label: t("common.all", "الكل"), count: kpis.total },
              {
                key: "SCHEDULED",
                label: t("surgery.status.scheduled", "مجدولة"),
                count: kpis.scheduled,
              },
              {
                key: "IN_PROGRESS",
                label: t("surgery.status.inProgress", "جارية الآن"),
                count: kpis.inProgress,
              },
              {
                key: "RECOVERY",
                label: t("surgery.status.recovery", "إفاقة"),
                count: kpis.recovery,
              },
              {
                key: "COMPLETED",
                label: t("surgery.status.completed", "مكتملة"),
                count: kpis.completed,
              },
              {
                key: "CANCELLED",
                label: t("surgery.status.cancelled", "ملغاة"),
                count: kpis.cancelled,
              },
            ] as { key: StatusFilter; label: string; count: number }[]
          ).map((pill) => {
            const active = statusFilter === pill.key;
            return (
              <button
                key={pill.key}
                type="button"
                onClick={() => setStatusFilter(pill.key)}
                className={`px-3 py-1 rounded-full text-xs font-medium transition border ${
                  active
                    ? "bg-sky-600 text-white border-sky-500"
                    : "bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200"
                }`}
              >
                {pill.label}{" "}
                <span className="font-mono opacity-80">({pill.count})</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-auto">
        {casesQuery.isLoading ? (
          <div className="text-center text-slate-400 py-12">
            {t("common.loading", "جارِ التحميل...")}
          </div>
        ) : viewMode === "board" ? (
          roomGroups.length === 0 ? (
            <div className="text-center text-slate-400 py-12 bg-slate-900/40 rounded-2xl border border-slate-800">
              {t("surgery.schedule.noCases", "لا توجد عمليات مجدولة لهذا اليوم.")}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {roomGroups.map((room) => (
                <div
                  key={room.id}
                  className="bg-slate-900/50 border border-slate-800 rounded-2xl p-4 flex flex-col gap-3"
                >
                  <div className="flex items-center justify-between pb-2.5 border-b border-slate-800">
                    <div>
                      <h2 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                        <Building2 className="w-4 h-4 text-sky-400" />
                        <span>{room.name}</span>
                      </h2>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {t("surgery.schedule.roomCasesCount", "{{count}} عمليات", {
                          count: room.items.length,
                        })}
                      </p>
                    </div>
                    {room.theatreId && (
                      <button
                        type="button"
                        onClick={() => openBookingForTheatre(room.theatreId)}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-sky-600 hover:text-white text-slate-300 text-xs font-medium transition inline-flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{t("surgery.schedule.bookInRoom", "حجز")}</span>
                      </button>
                    )}
                  </div>

                  {room.items.length === 0 ? (
                    <div className="text-center py-8 text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
                      <Sparkles className="w-4 h-4 mx-auto mb-1 text-emerald-500/70" />
                      {t("surgery.schedule.roomAvailable", "الغرفة متاحة للحجز")}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {room.items.map((c) => renderCaseCard(c, true))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )
        ) : filteredCases.length === 0 ? (
          <div className="text-center text-slate-400 py-12 bg-slate-900/40 rounded-2xl border border-slate-800">
            {cases.length === 0
              ? t("surgery.schedule.noCases", "لا توجد عمليات مجدولة لهذا اليوم.")
              : t(
                  "surgery.schedule.noFilteredCases",
                  "لا توجد عمليات مطابقة لمعايير التصفية الحالية.",
                )}
          </div>
        ) : (
          <div className="space-y-3">
            {filteredCases.map((c) => renderCaseCard(c, false))}
          </div>
        )}
      </div>

      {/* Booking Modal */}
      {showModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4 backdrop-blur-sm">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="book-surgery-title"
            className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-full max-w-lg space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <h2 id="book-surgery-title" className="text-lg font-bold text-slate-100">
              {t("surgery.booking.title", "حجز غرفة عمليات")}
            </h2>

            <div className="space-y-3">
              <div>
                <label className="text-xs text-slate-400 block mb-1">
                  {t("surgery.booking.patient", "المريض (من قائمة المنومين)")}
                </label>
                <select
                  aria-label={t("surgery.booking.patient", "المريض (من قائمة المنومين)")}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-slate-100"
                  value={form.encounterId}
                  onChange={(e) =>
                    setForm({ ...form, encounterId: e.target.value })
                  }
                >
                  <option value="">
                    {t("surgery.booking.selectPatient", "-- اختر مريضاً --")}
                  </option>
                  {inpatients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.type ? `[${p.type}] ` : ""}
                      {p.patient.fullName} ({p.patient.mrn})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-xs text-slate-400 block mb-1">
                  {t("surgery.booking.theatre", "غرفة العمليات")}
                </label>
                <select
                  aria-label={t("surgery.booking.theatre", "غرفة العمليات")}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-slate-100"
                  value={form.theatreId}
                  onChange={(e) =>
                    setForm({ ...form, theatreId: e.target.value })
                  }
                >
                  <option value="">
                    {t("surgery.booking.selectTheatre", "-- اختر الغرفة --")}
                  </option>
                  {theatres.map((th) => (
                    <option key={th.id} value={th.id}>
                      {th.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-xs text-slate-400 block mb-1">
                  {t("surgery.booking.surgeryType", "نوع العملية / الإجراء الجراحي")}
                </label>
                <select
                  aria-label={t(
                    "surgery.booking.surgeryType",
                    "نوع العملية / الإجراء الجراحي",
                  )}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-slate-100"
                  value={form.serviceItemId}
                  onChange={(e) =>
                    setForm({ ...form, serviceItemId: e.target.value })
                  }
                >
                  <option value="">
                    {t("surgery.booking.selectSurgery", "-- اختر العملية --")}
                  </option>
                  {surgeryItems.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code})
                    </option>
                  ))}
                </select>

                {selectedSurgery && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-emerald-400 bg-emerald-950/30 px-2.5 py-1 rounded border border-emerald-800/40 font-mono">
                      {formatMoney(selectedSurgery.defaultPrice)}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {t(
                        "surgery.booking.priceNote",
                        "(سيُضاف للفاتورة تلقائياً عند اكتمال العملية)",
                      )}
                    </span>
                  </div>
                )}
                {surgeryItems.length === 0 && (
                  <p className="text-[11px] text-amber-400 mt-1">
                    {t(
                      "surgery.booking.noServicesWarning",
                      '⚠️ لا توجد عمليات معرفة. أضف خدمات من نوع "عملية جراحية" في الإعدادات → الخدمات والأسعار',
                    )}
                  </p>
                )}
              </div>

              <div className="flex gap-4">
                <div className="flex-1">
                  <label className="text-xs text-slate-400 block mb-1">
                    {t("surgery.booking.startTime", "وقت البدء")}
                  </label>
                  <input
                    type="time"
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-slate-100"
                    value={form.startTime}
                    onChange={(e) =>
                      setForm({ ...form, startTime: e.target.value })
                    }
                  />
                </div>
                <div className="flex-1">
                  <label className="text-xs text-slate-400 block mb-1">
                    {t("surgery.booking.duration", "المدة المتوقعة (دقيقة)")}
                  </label>
                  <input
                    type="number"
                    min={10}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-slate-100"
                    value={form.durationMinutes}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        durationMinutes: Number(e.target.value),
                      })
                    }
                  />
                </div>
              </div>

              <div className="border-t border-slate-800 pt-3 space-y-3">
                <h3 className="text-sm font-semibold text-slate-300">
                  {t("surgery.booking.staffOptional", "الطاقم الطبي (اختياري)")}
                </h3>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] text-sky-400 block mb-1">
                      {t("surgery.role.surgeon", "جراح رئيسي")}
                    </label>
                    <select
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200"
                      value={form.surgeonId}
                      onChange={(e) =>
                        setForm({ ...form, surgeonId: e.target.value })
                      }
                    >
                      <option value="">-- {t("common.select", "اختر")} --</option>
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.fullName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] text-sky-400 block mb-1">
                      {t("surgery.role.assistantSurgeon", "مساعد جراح")}
                    </label>
                    <select
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200"
                      value={form.assistantId}
                      onChange={(e) =>
                        setForm({ ...form, assistantId: e.target.value })
                      }
                    >
                      <option value="">-- {t("common.select", "اختر")} --</option>
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.fullName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] text-amber-400 block mb-1">
                      {t("surgery.role.anesthetist", "طبيب تخدير")}
                    </label>
                    <select
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200"
                      value={form.anesthetistId}
                      onChange={(e) =>
                        setForm({ ...form, anesthetistId: e.target.value })
                      }
                    >
                      <option value="">-- {t("common.select", "اختر")} --</option>
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.fullName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] text-amber-400 block mb-1">
                      {t("surgery.role.anesthetistTech", "فني تخدير")}
                    </label>
                    <select
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200"
                      value={form.anesthesiaTechId}
                      onChange={(e) =>
                        setForm({ ...form, anesthesiaTechId: e.target.value })
                      }
                    >
                      <option value="">-- {t("common.select", "اختر")} --</option>
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.fullName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] text-emerald-400 block mb-1">
                      {t("surgery.role.scrubNurse", "ممرضة تعقيم (Scrub)")}
                    </label>
                    <select
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200"
                      value={form.scrubNurseId}
                      onChange={(e) =>
                        setForm({ ...form, scrubNurseId: e.target.value })
                      }
                    >
                      <option value="">-- {t("common.select", "اختر")} --</option>
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.fullName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] text-emerald-400 block mb-1">
                      {t(
                        "surgery.role.circulatingNurse",
                        "ممرضة متجولة (Circulating)",
                      )}
                    </label>
                    <select
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200"
                      value={form.circulatingNurseId}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          circulatingNurseId: e.target.value,
                        })
                      }
                    >
                      <option value="">-- {t("common.select", "اختر")} --</option>
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.fullName}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-4 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-sm hover:bg-slate-700"
              >
                {t("common.cancel", "إلغاء")}
              </button>
              <button
                type="button"
                disabled={scheduleMutation.isPending}
                onClick={() => void handleBook()}
                className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-500 disabled:opacity-50"
              >
                {scheduleMutation.isPending
                  ? t("common.saving", "جارِ الحفظ...")
                  : t("surgery.booking.confirm", "تأكيد الحجز")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* OT Management Modal */}
      {showOTModal && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="ot-modal-title"
            className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-sm p-6"
          >
            <h2 id="ot-modal-title" className="text-lg font-bold text-slate-100 mb-4">
              {t("surgery.ot.title", "إضافة غرفة عمليات (OT)")}
            </h2>
            <div className="space-y-4">
              <div>
                <label className="text-xs text-slate-400 mb-1 block">
                  {t("surgery.ot.name", "اسم الغرفة")}
                </label>
                <input
                  type="text"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-100"
                  placeholder={t(
                    "surgery.ot.namePlaceholder",
                    "مثال: الغرفة الرئيسية، Theatre A",
                  )}
                  value={newOTName}
                  onChange={(e) => setNewOTName(e.target.value)}
                />
              </div>
            </div>

            <div className="flex justify-end gap-3 mt-6 pt-4 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowOTModal(false)}
                className="px-6 py-2 bg-slate-800 text-slate-300 rounded-xl text-sm hover:bg-slate-700"
              >
                {t("common.cancel", "إلغاء")}
              </button>
              <button
                type="button"
                disabled={createTheatreMutation.isPending}
                onClick={() => void handleAddOT()}
                className="px-6 py-2 bg-sky-600 hover:bg-sky-500 text-white font-bold rounded-xl text-sm disabled:opacity-50"
              >
                {createTheatreMutation.isPending
                  ? t("common.saving", "جارِ الحفظ...")
                  : t("common.save", "حفظ")}
              </button>
            </div>
          </div>
        </div>
      )}

      {showPackagesModal && (
        <SurgicalPackagesModal onClose={() => setShowPackagesModal(false)} />
      )}
    </div>
  );
}
