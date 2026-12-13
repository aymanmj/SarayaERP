import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Eye,
  FileText,
  Plus,
  Printer,
  RefreshCcw,
  Search,
  ShieldCheck,
} from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { apiClient as api } from "@/api/apiClient";
import {
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "@/components/ui/SarayaPrimitives";

interface InventoryCountRow {
  id: number;
  date: string;
  createdAt?: string;
  status: string;
  type: string;
  notes?: string | null;
  warehouse?: { id?: number; name: string } | null;
  assignedTo?: { id?: number; fullName: string } | null;
  _count?: { lines: number };
}

type StatusFilter =
  | "ALL"
  | "DRAFT"
  | "IN_PROGRESS"
  | "REVIEW"
  | "POSTED"
  | "CANCELLED";

export function InventoryCountListPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.dir() === "rtl";
  const navigate = useNavigate();
  const { user, hasPermission } = useAuth();
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");

  const canManage =
    hasPermission("inventory:manage") ||
    user?.permissions?.includes("ADMIN_FULL_ACCESS") === true;

  const {
    data: counts = [],
    isLoading: loading,
    isFetching,
    refetch: fetchCounts,
  } = useQuery<InventoryCountRow[]>({
    queryKey: ["inventoryCounts", user?.hospitalId],
    queryFn: async () => {
      const hospitalId = user?.hospitalId || 1;
      const res = await api.get(`/inventory/counts?hospitalId=${hospitalId}`);
      return res.data;
    },
    enabled: !!user?.hospitalId,
  });

  const kpis = useMemo(() => {
    const total = counts.length;
    const inProgress = counts.filter((c) =>
      ["DRAFT", "IN_PROGRESS"].includes(c.status),
    ).length;
    const review = counts.filter((c) => c.status === "REVIEW").length;
    const posted = counts.filter((c) => c.status === "POSTED").length;
    return { total, inProgress, review, posted };
  }, [counts]);

  const filteredCounts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return counts.filter((c) => {
      if (statusFilter !== "ALL" && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        (c.warehouse?.name ?? "").toLowerCase().includes(q) ||
        (c.assignedTo?.fullName ?? "").toLowerCase().includes(q) ||
        String(c.id).includes(q)
      );
    });
  }, [counts, searchTerm, statusFilter]);

  const getStatusLabel = (status: string) => {
    switch (status) {
      case "POSTED":
        return t("inventory.count.status.posted", "مرحل ومعتمد");
      case "DRAFT":
        return t("inventory.count.status.draft", "مسودة");
      case "REVIEW":
        return t("inventory.count.status.review", "بانتظار الاعتماد");
      case "IN_PROGRESS":
        return t("inventory.count.status.inProgress", "قيد الجرد");
      case "CANCELLED":
        return t("inventory.count.status.cancelled", "ملغى");
      default:
        return status;
    }
  };

  const getTypeLabel = (type: string) => {
    switch (type) {
      case "FULL":
        return t("inventory.count.type.full", "جرد شامل");
      case "QUARTERLY":
        return t("inventory.count.type.quarterly", "جرد دوري / ربع سنوي");
      case "SPOT_CHECK":
        return t("inventory.count.type.spotCheck", "جرد مفاجئ / جزئي");
      default:
        return type;
    }
  };

  const getStatusColorClass = (status: string) => {
    switch (status) {
      case "POSTED":
        return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
      case "DRAFT":
        return "bg-slate-800 text-slate-300 border-slate-700";
      case "REVIEW":
        return "bg-amber-500/15 text-amber-300 border-amber-500/30";
      case "IN_PROGRESS":
        return "bg-sky-500/15 text-sky-300 border-sky-500/30";
      case "CANCELLED":
        return "bg-rose-500/15 text-rose-300 border-rose-500/30";
      default:
        return "bg-slate-800 text-slate-300 border-slate-700";
    }
  };

  const fmtDate = (iso: string | undefined) => {
    if (!iso) return "—";
    return new Date(iso).toLocaleDateString(
      isRtl ? "ar-LY-u-nu-latn" : "en-US",
      { year: "numeric", month: "2-digit", day: "2-digit" },
    );
  };

  const filterBtn = (tab: StatusFilter) =>
    `px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
      statusFilter === tab
        ? "bg-sky-600 text-slate-50 shadow-sm"
        : "bg-slate-950/60 text-slate-400 border border-slate-800 hover:text-slate-100"
    }`;

  return (
    <div
      className="flex flex-col h-full text-slate-100 p-4 md:p-6 space-y-5 overflow-y-auto"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <SarayaPageHeader
        icon={<ClipboardCheck className="w-5 h-5" />}
        title={t("inventory.count.title", "عمليات الجرد الفعلي والتسويات")}
        subtitle={t(
          "inventory.count.subtitle",
          "إدارة الجرد الشامل والدوري والجزئي (Cycle Count) مع فصل صلاحيات العد والاعتماد والترحيل المحاسبي.",
        )}
        actions={
          <>
            <button
              type="button"
              onClick={() => void fetchCounts()}
              disabled={isFetching}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 bg-slate-950/60 hover:bg-slate-800 text-xs font-semibold text-slate-200 transition-colors"
            >
              <RefreshCcw
                className={`w-4 h-4 ${isFetching ? "animate-spin" : ""}`}
              />
              {t("common.refresh", "تحديث")}
            </button>
            {canManage && (
              <button
                type="button"
                onClick={() => navigate("/inventory/counts/new")}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-slate-50 text-xs md:text-sm font-bold shadow-sm transition-colors"
              >
                <Plus className="w-4 h-4" />
                {t("inventory.count.btn.new", "جرد جديد")}
              </button>
            )}
          </>
        }
      />

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <SarayaKpiCard
          label="إجمالي عمليات الجرد"
          value={kpis.total}
          subtext="جميع محاضر الجرد المسجلة"
          accent="sky"
          icon={<FileText className="w-5 h-5" />}
          loading={loading}
        />
        <SarayaKpiCard
          label="مسودات وقيد التنفيذ"
          value={kpis.inProgress}
          subtext="بانتظار إكمال العد الفعلي"
          accent="amber"
          icon={<Clock className="w-5 h-5" />}
          loading={loading}
        />
        <SarayaKpiCard
          label="بانتظار الاعتماد المستقل"
          value={kpis.review}
          subtext="جاهزة للمراجعة والترحيل (4-Eyes)"
          accent="purple"
          icon={<ShieldCheck className="w-5 h-5" />}
          loading={loading}
        />
        <SarayaKpiCard
          label="مرحّلة ومعتمدة"
          value={kpis.posted}
          subtext="تم تسوية الأرصدة والقيود"
          accent="emerald"
          icon={<CheckCircle2 className="w-5 h-5" />}
          loading={loading}
        />
      </div>

      {/* Filters & Search */}
      <div className="bg-slate-900/80 border border-slate-800 p-4 rounded-xl flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setStatusFilter("ALL")}
            className={filterBtn("ALL")}
          >
            الكل ({counts.length})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("DRAFT")}
            className={filterBtn("DRAFT")}
          >
            مسودة
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("IN_PROGRESS")}
            className={filterBtn("IN_PROGRESS")}
          >
            قيد الجرد
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("REVIEW")}
            className={filterBtn("REVIEW")}
          >
            بانتظار الاعتماد ({kpis.review})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("POSTED")}
            className={filterBtn("POSTED")}
          >
            مرحل
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("CANCELLED")}
            className={filterBtn("CANCELLED")}
          >
            ملغى
          </button>
        </div>

        <div className="relative w-full lg:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute top-2.5 right-3 pointer-events-none" />
          <input
            className="w-full bg-slate-950 border border-slate-700 rounded-lg pr-9 pl-3 py-2 text-xs md:text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
            placeholder={t(
              "inventory.count.searchPlaceholder",
              "بحث برقم الجرد أو المخزن أو المسؤول...",
            )}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
      </div>

      {/* Main Table */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table
            className={`w-full text-sm ${isRtl ? "text-right" : "text-left"}`}
          >
            <thead className="bg-slate-950/60 text-xs text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-4 py-3 font-semibold">
                  {t("common.id", "الرقم")}
                </th>
                <th className="px-4 py-3 font-semibold">
                  {t("common.date", "التاريخ")}
                </th>
                <th className="px-4 py-3 font-semibold">
                  {t("inventory.warehouse", "المخزن")}
                </th>
                <th className="px-4 py-3 font-semibold">
                  {t("common.type", "النوع")}
                </th>
                <th className="px-4 py-3 font-semibold text-center">
                  عدد البنود
                </th>
                <th className="px-4 py-3 font-semibold">
                  {t("common.assignedTo", "المسؤول")}
                </th>
                <th className="px-4 py-3 font-semibold text-center">
                  {t("common.status", "الحالة")}
                </th>
                <th className="px-4 py-3 font-semibold text-center">
                  {t("common.actions", "إجراءات")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 text-xs md:text-sm">
              {loading ? (
                <tr>
                  <td
                    colSpan={8}
                    className="text-center py-12 text-slate-400"
                  >
                    {t("common.loading", "جاري تحميل البيانات...")}
                  </td>
                </tr>
              ) : filteredCounts.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="text-center py-12 text-slate-400"
                  >
                    {t("inventory.count.empty", "لا توجد عمليات جرد مطابقة.")}
                  </td>
                </tr>
              ) : (
                filteredCounts.map((count) => (
                  <tr
                    key={count.id}
                    className="hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="px-4 py-3">
                      <SarayaLtrBadge className="text-sky-400 font-bold">
                        #{count.id}
                      </SarayaLtrBadge>
                    </td>
                    <td className="px-4 py-3 text-slate-300 font-mono">
                      {fmtDate(count.date || count.createdAt)}
                    </td>
                    <td className="px-4 py-3 font-bold text-slate-100">
                      {count.warehouse?.name || "—"}
                    </td>
                    <td className="px-4 py-3 text-slate-300">
                      {getTypeLabel(count.type)}
                    </td>
                    <td className="px-4 py-3 text-center font-mono text-slate-200">
                      {count._count?.lines ?? "—"}
                    </td>
                    <td className="px-4 py-3 text-slate-300">
                      {count.assignedTo?.fullName || "—"}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span
                        className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${getStatusColorClass(
                          count.status,
                        )}`}
                      >
                        {getStatusLabel(count.status)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-center">
                      <div className="flex justify-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            navigate(`/inventory/counts/${count.id}`)
                          }
                          className="inline-flex items-center gap-1 px-3 py-1.5 bg-slate-950/60 hover:bg-slate-800 text-slate-200 rounded-lg text-xs font-semibold border border-slate-700 transition-colors"
                        >
                          <Eye className="w-3.5 h-3.5 text-sky-400" />
                          {t("common.viewDetails", "عرض التفاصيل")}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            window.open(
                              `/inventory/counts/${count.id}/print`,
                              "_blank",
                            )
                          }
                          className="inline-flex items-center gap-1 px-3 py-1.5 bg-slate-950/60 hover:bg-slate-800 text-slate-200 rounded-lg text-xs font-semibold border border-slate-700 transition-colors"
                        >
                          <Printer className="w-3.5 h-3.5 text-emerald-400" />
                          طباعة
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
