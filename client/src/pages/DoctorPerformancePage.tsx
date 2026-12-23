import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "../api/apiClient";
import {
  BarChart3,
  Users,
  Banknote,
  Scissors,
  Stethoscope,
  Download,
  Printer,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";
import { SarayaKpiCard, SarayaPageHeader } from "../components/ui/SarayaPrimitives";
import {
  SarayaReportPrintFooter,
  SarayaReportPrintHeader,
} from "../components/print/SarayaReportPrintChrome";
import { Money, formatMoney } from "../utils/money";

type DoctorRow = {
  id: number;
  fullName: string;
  specialty: string;
  totalEncounters: number;
  totalAdmissions: number;
  totalSurgeries: number;
  totalRevenue: number;
  commissionRate: number;
  doctorCommission: number;
  avgConsultationMins: number;
};

type PerformanceData = {
  doctors: DoctorRow[];
  summary: {
    totalEncounters: number;
    totalRevenue: number;
    totalSurgeries: number;
    activeDoctors: number;
  };
};

type SortKey = keyof Pick<
  DoctorRow,
  | "totalEncounters"
  | "totalAdmissions"
  | "totalSurgeries"
  | "totalRevenue"
  | "doctorCommission"
  | "avgConsultationMins"
>;

const CHART_COLORS = [
  "#6366f1",
  "#8b5cf6",
  "#a78bfa",
  "#c084fc",
  "#d8b4fe",
  "#818cf8",
  "#7c3aed",
  "#5b21b6",
  "#4f46e5",
  "#3b82f6",
];

function csvCell(v: unknown): string {
  return `"${String(v ?? "").replace(/"/g, '""')}"`;
}

export default function DoctorPerformancePage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.dir() === "rtl";

  const today = new Date();
  const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  const [dateFrom, setDateFrom] = useState(
    firstOfMonth.toISOString().slice(0, 10),
  );
  const [dateTo, setDateTo] = useState(today.toISOString().slice(0, 10));
  const [sortKey, setSortKey] = useState<SortKey>("totalEncounters");
  const [sortAsc, setSortAsc] = useState(false);

  const { data, isLoading } = useQuery<PerformanceData>({
    queryKey: ["doctor-performance", dateFrom, dateTo],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (dateFrom) params.set("from", dateFrom);
      if (dateTo) params.set("to", dateTo);
      const res = await apiClient.get(`/reports/doctor-performance?${params}`);
      return res.data;
    },
  });

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortAsc(!sortAsc);
    } else {
      setSortKey(key);
      setSortAsc(false);
    }
  };

  const sortedDoctors = [...(data?.doctors || [])].sort((a, b) => {
    const diff = (a[sortKey] as number) - (b[sortKey] as number);
    return sortAsc ? diff : -diff;
  });

  const chartData = sortedDoctors.slice(0, 10).map((d) => ({
    name: d.fullName.length > 18 ? d.fullName.slice(0, 17) + "…" : d.fullName,
    value: d[sortKey],
    fullName: d.fullName,
  }));

  const sortLabel: Record<SortKey, string> = {
    totalEncounters: t("doctorPerformance.sort.encounters", "الحالات"),
    totalAdmissions: t("doctorPerformance.sort.admissions", "الإيواء"),
    totalSurgeries: t("doctorPerformance.sort.surgeries", "العمليات"),
    totalRevenue: t("doctorPerformance.sort.revenue", "الإيرادات"),
    doctorCommission: t("doctorPerformance.sort.commission", "حصة الطبيب"),
    avgConsultationMins: t(
      "doctorPerformance.sort.avgConsultation",
      "متوسط الاستشارة",
    ),
  };

  const setPreset = (preset: "today" | "week" | "month" | "year") => {
    const now = new Date();
    let from: Date;
    switch (preset) {
      case "today":
        from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        break;
      case "week":
        from = new Date(now);
        from.setDate(now.getDate() - 7);
        break;
      case "month":
        from = new Date(now.getFullYear(), now.getMonth(), 1);
        break;
      case "year":
        from = new Date(now.getFullYear(), 0, 1);
        break;
    }
    setDateFrom(from.toISOString().slice(0, 10));
    setDateTo(now.toISOString().slice(0, 10));
  };

  const summary = data?.summary;

  function exportCsv() {
    const headers = [
      "الطبيب",
      "التخصص",
      "الحالات",
      "الإيواء",
      "العمليات",
      "الإيرادات (LYD)",
      "نسبة العمولة %",
      "حصة الطبيب (LYD)",
      "متوسط الاستشارة (دقيقة)",
    ];
    const rows = sortedDoctors.map((doc) => [
      doc.fullName,
      doc.specialty,
      doc.totalEncounters,
      doc.totalAdmissions,
      doc.totalSurgeries,
      Money.toFixed(doc.totalRevenue, 3),
      doc.commissionRate,
      Money.toFixed(doc.doctorCommission, 3),
      doc.avgConsultationMins,
    ]);
    const csv =
      "\uFEFF" +
      [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `saraya-doctor-performance-${dateFrom}-to-${dateTo}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div
      className="saraya-report-printable flex flex-col gap-5 p-4 md:p-6 h-full overflow-y-auto text-slate-100 print:bg-white print:text-black"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <SarayaReportPrintHeader
        title={t("doctorPerformance.title", "تقرير أداء الأطباء")}
        subtitle={t(
          "doctorPerformance.subtitle",
          "تحليل شامل لإنتاجية وإيرادات وحصص الطاقم الطبي حسب الفترة الزمنية",
        )}
        metaItems={[
          { label: "الفترة", value: `${dateFrom} إلى ${dateTo}` },
          { label: "معيار الترتيب", value: sortLabel[sortKey] },
        ]}
      />

      <div className="print:hidden">
        <SarayaPageHeader
          icon={<BarChart3 className="w-5 h-5" />}
          title={t("doctorPerformance.title", "تقرير أداء الأطباء")}
          subtitle={t(
            "doctorPerformance.subtitle",
            "تحليل شامل لإنتاجية وإيرادات وحصص الطاقم الطبي حسب الفترة الزمنية",
          )}
          actions={
            <>
              <button
                type="button"
                onClick={exportCsv}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 bg-slate-950/60 hover:bg-slate-800 text-xs font-semibold text-slate-200 transition-colors"
              >
                <Download className="w-4 h-4 text-emerald-400" />
                تصدير CSV
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-bold text-slate-50 transition-colors"
              >
                <Printer className="w-4 h-4" />
                طباعة
              </button>
            </>
          }
        />
      </div>

      {/* Date Filters */}
      <div className="print:hidden flex flex-wrap items-center gap-3 bg-slate-900/80 border border-slate-800 rounded-xl p-4">
        <div className="flex items-center gap-2">
          <label className="text-xs text-slate-400 font-bold">
            {t("common.from", "من:")}
          </label>
          <input
            type="date"
            className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-sky-500"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
          />
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs text-slate-400 font-bold">
            {t("common.to", "إلى:")}
          </label>
          <input
            type="date"
            className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-sky-500"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
          />
        </div>
        <div className="flex gap-1.5 mr-auto">
          {(
            [
              ["today", t("common.today", "اليوم")],
              ["week", t("common.week", "أسبوع")],
              ["month", t("common.month", "شهر")],
              ["year", t("common.year", "سنة")],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setPreset(key)}
              className="px-3 py-1.5 text-xs font-bold rounded-lg bg-slate-950 hover:bg-slate-800 text-slate-300 border border-slate-800 transition-colors"
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <div className="text-center py-20 text-slate-400 text-sm">
          {t("common.analyzing", "جارِ تحليل البيانات...")}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 print:grid-cols-4 gap-4 print:gap-2 saraya-print-avoid-break">
            <SarayaKpiCard
              label={t("doctorPerformance.kpis.totalEncounters", "إجمالي الحالات")}
              value={summary?.totalEncounters ?? 0}
              accent="sky"
              icon={<Users className="w-5 h-5" />}
            />
            <SarayaKpiCard
              label={t(
                "doctorPerformance.kpis.totalRevenue",
                "الإيرادات المُولّدة",
              )}
              value={formatMoney(summary?.totalRevenue ?? 0)}
              accent="emerald"
              icon={<Banknote className="w-5 h-5" />}
            />
            <SarayaKpiCard
              label={t(
                "doctorPerformance.kpis.totalSurgeries",
                "العمليات الجراحية",
              )}
              value={summary?.totalSurgeries ?? 0}
              accent="purple"
              icon={<Scissors className="w-5 h-5" />}
            />
            <SarayaKpiCard
              label={t("doctorPerformance.kpis.activeDoctors", "الأطباء النشطين")}
              value={summary?.activeDoctors ?? 0}
              accent="amber"
              icon={<Stethoscope className="w-5 h-5" />}
            />
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-5 print:grid-cols-1 gap-5">
            <div className="xl:col-span-2 bg-slate-900/80 border border-slate-800 rounded-xl p-5 saraya-print-avoid-break">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-sky-400" />
                  <span>
                    {t("doctorPerformance.chart.compare", "مقارنة الأطباء")} —{" "}
                    {sortLabel[sortKey]}
                  </span>
                </h3>
                <select
                  className="print:hidden bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-300 outline-none"
                  value={sortKey}
                  onChange={(e) => setSortKey(e.target.value as SortKey)}
                >
                  {Object.entries(sortLabel).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              {chartData.length > 0 ? (
                <div dir="ltr" style={{ direction: "ltr" }}>
                  <ResponsiveContainer width="100%" height={320}>
                    <BarChart
                      data={chartData}
                      layout="vertical"
                      margin={{ top: 8, right: 24, left: 12, bottom: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis
                        type="number"
                        allowDecimals={
                          sortKey === "totalRevenue" ||
                          sortKey === "doctorCommission"
                        }
                        tick={{ fontSize: 11, fill: "#475569" }}
                      />
                      <YAxis
                        type="category"
                        dataKey="name"
                        width={145}
                        tick={{ fontSize: 11, fill: "#475569" }}
                      />
                      <Tooltip
                        formatter={(value: number) => [
                          sortKey === "totalRevenue" ||
                          sortKey === "doctorCommission"
                            ? formatMoney(value)
                            : sortKey === "avgConsultationMins"
                              ? `${value} دقيقة`
                              : value,
                          sortLabel[sortKey],
                        ]}
                        labelFormatter={(label) => {
                          const item = chartData.find((c) => c.name === label);
                          return item?.fullName || label;
                        }}
                      />
                      <Bar
                        dataKey="value"
                        radius={[0, 6, 6, 0]}
                        barSize={22}
                        maxBarSize={28}
                      >
                        {chartData.map((_, i) => (
                          <Cell
                            key={i}
                            fill={CHART_COLORS[i % CHART_COLORS.length]}
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="text-center py-16 text-slate-400">
                  {t("common.noData", "لا توجد بيانات في الفترة المحددة")}
                </div>
              )}
            </div>

            <div className="xl:col-span-3 bg-slate-900/80 border border-slate-800 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-right">
                  <thead className="bg-slate-950/60 text-slate-400 text-xs border-b border-slate-800">
                    <tr>
                      <th className="px-4 py-3 font-semibold">#</th>
                      <th className="px-4 py-3 font-semibold min-w-[140px]">
                        {t("common.doctor", "الطبيب")}
                      </th>
                      <th className="px-4 py-3 font-semibold">
                        {t("common.specialty", "التخصص")}
                      </th>
                      <th
                        className="px-4 py-3 font-semibold cursor-pointer hover:text-sky-400"
                        onClick={() => handleSort("totalEncounters")}
                      >
                        الحالات{" "}
                        {sortKey === "totalEncounters"
                          ? sortAsc
                            ? "↑"
                            : "↓"
                          : ""}
                      </th>
                      <th
                        className="px-4 py-3 font-semibold cursor-pointer hover:text-sky-400"
                        onClick={() => handleSort("totalAdmissions")}
                      >
                        الإيواء{" "}
                        {sortKey === "totalAdmissions"
                          ? sortAsc
                            ? "↑"
                            : "↓"
                          : ""}
                      </th>
                      <th
                        className="px-4 py-3 font-semibold cursor-pointer hover:text-sky-400"
                        onClick={() => handleSort("totalSurgeries")}
                      >
                        العمليات{" "}
                        {sortKey === "totalSurgeries"
                          ? sortAsc
                            ? "↑"
                            : "↓"
                          : ""}
                      </th>
                      <th
                        className="px-4 py-3 font-semibold cursor-pointer hover:text-sky-400"
                        onClick={() => handleSort("totalRevenue")}
                      >
                        الإيرادات{" "}
                        {sortKey === "totalRevenue" ? (sortAsc ? "↑" : "↓") : ""}
                      </th>
                      <th className="px-4 py-3 font-semibold">نسبة العمولة</th>
                      <th
                        className="px-4 py-3 font-semibold cursor-pointer hover:text-sky-400"
                        onClick={() => handleSort("doctorCommission")}
                      >
                        حصة الطبيب{" "}
                        {sortKey === "doctorCommission"
                          ? sortAsc
                            ? "↑"
                            : "↓"
                          : ""}
                      </th>
                      <th
                        className="px-4 py-3 font-semibold cursor-pointer hover:text-sky-400"
                        onClick={() => handleSort("avgConsultationMins")}
                      >
                        متوسط الاستشارة{" "}
                        {sortKey === "avgConsultationMins"
                          ? sortAsc
                            ? "↑"
                            : "↓"
                          : ""}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {sortedDoctors.length === 0 ? (
                      <tr>
                        <td
                          colSpan={10}
                          className="text-center py-12 text-slate-400"
                        >
                          {t("common.noData", "لا توجد بيانات في الفترة المحددة")}
                        </td>
                      </tr>
                    ) : (
                      sortedDoctors.map((doc, i) => (
                        <tr
                          key={doc.id}
                          className="hover:bg-slate-800/40 transition-colors"
                        >
                          <td className="px-4 py-3 text-slate-400 font-mono text-xs">
                            {i + 1}
                          </td>
                          <td className="px-4 py-3 font-bold text-slate-100 text-xs">
                            {doc.fullName}
                          </td>
                          <td className="px-4 py-3 text-slate-400 text-xs">
                            {doc.specialty}
                          </td>
                          <td className="px-4 py-3 text-center font-bold text-sky-400">
                            {doc.totalEncounters}
                          </td>
                          <td className="px-4 py-3 text-center font-mono text-xs text-slate-300">
                            {doc.totalAdmissions}
                          </td>
                          <td className="px-4 py-3 text-center font-mono text-xs text-purple-400">
                            {doc.totalSurgeries}
                          </td>
                          <td className="px-4 py-3 text-center font-mono tabular-nums text-xs text-emerald-400 font-bold whitespace-nowrap">
                            {formatMoney(doc.totalRevenue)}
                          </td>
                          <td className="px-4 py-3 text-center font-mono tabular-nums text-xs text-slate-300 whitespace-nowrap">
                            {doc.commissionRate > 0
                              ? `${doc.commissionRate}%`
                              : "—"}
                          </td>
                          <td className="px-4 py-3 text-center font-mono tabular-nums text-xs text-cyan-400 font-semibold whitespace-nowrap">
                            {doc.doctorCommission > 0
                              ? formatMoney(doc.doctorCommission)
                              : "—"}
                          </td>
                          <td className="px-4 py-3 text-center font-mono text-xs text-amber-400 whitespace-nowrap">
                            {doc.avgConsultationMins > 0
                              ? `${doc.avgConsultationMins} دقيقة`
                              : "—"}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
      <SarayaReportPrintFooter />
    </div>
  );
}
