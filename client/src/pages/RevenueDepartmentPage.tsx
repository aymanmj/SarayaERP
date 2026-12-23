import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Banknote, Building2, Download, Layers, Printer } from "lucide-react";
import {
  PieChart,
  Pie,
  Cell,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Legend,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { apiClient } from "../api/apiClient";
import { SarayaKpiCard, SarayaPageHeader } from "../components/ui/SarayaPrimitives";
import {
  SarayaReportPrintFooter,
  SarayaReportPrintHeader,
} from "../components/print/SarayaReportPrintChrome";
import { Money, formatMoney } from "../utils/money";

interface ServiceTypeData {
  type: string;
  label: string;
  revenue: number;
  count: number;
}

interface SpecialtyData {
  specialty: string;
  revenue: number;
  count: number;
}

interface RevenueReport {
  byServiceType: ServiceTypeData[];
  bySpecialty: SpecialtyData[];
  total: { revenue: number; count: number };
}

const COLORS = [
  "#10b981",
  "#38bdf8",
  "#818cf8",
  "#f59e0b",
  "#f43f5e",
  "#8b5cf6",
  "#06b6d4",
  "#ec4899",
];

const PRESETS = [
  { label: "اليوم", value: "today" },
  { label: "هذا الأسبوع", value: "week" },
  { label: "هذا الشهر", value: "month" },
  { label: "هذا العام", value: "year" },
];

function csvCell(v: unknown): string {
  return `"${String(v ?? "").replace(/"/g, '""')}"`;
}

export default function RevenueDepartmentPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.dir() === "rtl";
  const [data, setData] = useState<RevenueReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [preset, setPreset] = useState("month");

  const getDateRange = (p: string) => {
    const now = new Date();
    let from = new Date();
    if (p === "today") {
      from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    } else if (p === "week") {
      const day = now.getDay();
      from.setDate(now.getDate() - day);
      from.setHours(0, 0, 0, 0);
    } else if (p === "month") {
      from = new Date(now.getFullYear(), now.getMonth(), 1);
    } else if (p === "year") {
      from = new Date(now.getFullYear(), 0, 1);
    }
    return {
      from: from.toISOString().slice(0, 10),
      to: now.toISOString().slice(0, 10),
    };
  };

  useEffect(() => {
    let cancelled = false;
    async function loadData() {
      setLoading(true);
      try {
        const { from, to } = getDateRange(preset);
        const res = await apiClient.get<RevenueReport>(
          "/reports/revenue-by-department",
          { params: { from, to } },
        );
        if (!cancelled) setData(res.data);
      } catch {
        toast.error(
          t("treasury.revDept.toast.loadError", "فشل تحميل تقرير الإيرادات"),
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadData();
    return () => {
      cancelled = true;
    };
  }, [preset, t]);

  function exportCsv() {
    if (!data) return;
    const headers = ["الفئة", "البند", "العدد", "الإيراد (LYD)"];
    const rows = [
      ...data.byServiceType.map((s) => [
        "نوع الخدمة",
        s.label,
        s.count,
        Money.toFixed(s.revenue, 3),
      ]),
      ...data.bySpecialty.map((sp) => [
        "التخصص الطبي",
        sp.specialty,
        sp.count,
        Money.toFixed(sp.revenue, 3),
      ]),
    ];
    const csv =
      "\uFEFF" +
      [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `saraya-revenue-departments-${preset}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const currentRange = getDateRange(preset);
  const currentPresetLabel =
    PRESETS.find((p) => p.value === preset)?.label ?? preset;

  return (
    <div
      className="saraya-report-printable p-4 md:p-6 text-slate-100 space-y-5 h-full overflow-y-auto print:bg-white print:text-black"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <SarayaReportPrintHeader
        title={t("treasury.revDept.title", "تقرير الإيرادات حسب القسم والتخصص")}
        subtitle={t(
          "treasury.revDept.subtitle",
          "تفصيل الإيرادات بحسب نوع الخدمة والتخصص الطبي",
        )}
        metaItems={[
          {
            label: "النطاق الزمني",
            value: `${currentPresetLabel} (${currentRange.from} إلى ${currentRange.to})`,
          },
        ]}
      />

      <div className="print:hidden">
        <SarayaPageHeader
          icon={<Building2 className="w-5 h-5" />}
          title={t("treasury.revDept.title", "تقرير الإيرادات حسب القسم")}
          subtitle={t(
            "treasury.revDept.subtitle",
            "تفصيل الإيرادات بحسب نوع الخدمة والتخصص الطبي",
          )}
          actions={
            <>
              <div className="flex gap-1.5">
                {PRESETS.map((p) => (
                  <button
                    key={p.value}
                    type="button"
                    onClick={() => setPreset(p.value)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                      preset === p.value
                        ? "bg-sky-600 text-slate-50 shadow-sm"
                        : "bg-slate-950 border border-slate-800 text-slate-300 hover:bg-slate-800"
                    }`}
                  >
                    {t(`treasury.revDept.presets.${p.value}`, p.label)}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={exportCsv}
                disabled={!data}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 bg-slate-950/60 hover:bg-slate-800 text-xs font-semibold text-slate-200 transition-colors disabled:opacity-50"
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

      {loading ? (
        <div className="flex items-center justify-center py-20 text-slate-400 text-sm">
          {t("treasury.revDept.loading", "جاري تحميل البيانات...")}
        </div>
      ) : data ? (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 print:grid-cols-3 gap-4 print:gap-2 saraya-print-avoid-break">
            <SarayaKpiCard
              label={t("treasury.revDept.totalRevenue", "إجمالي الإيرادات")}
              value={formatMoney(data.total.revenue)}
              accent="emerald"
              icon={<Banknote className="w-5 h-5" />}
            />
            <SarayaKpiCard
              label={t("treasury.revDept.servicesCount", "عدد الخدمات")}
              value={data.total.count}
              accent="sky"
              icon={<Layers className="w-5 h-5" />}
            />
            <SarayaKpiCard
              label={t("treasury.revDept.specialtiesCount", "عدد التخصصات")}
              value={data.bySpecialty.length}
              accent="purple"
              icon={<Building2 className="w-5 h-5" />}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 print:grid-cols-1 gap-5">
            <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 saraya-print-avoid-break">
              <h3 className="text-sm font-bold mb-4 text-slate-100 border-b border-slate-800 pb-2">
                {t(
                  "treasury.revDept.serviceChart",
                  "توزيع الإيرادات حسب نوع الخدمة",
                )}
              </h3>
              {data.byServiceType.length > 0 ? (
                <div dir="ltr" style={{ direction: "ltr" }}>
                  <ResponsiveContainer width="100%" height={300}>
                    <PieChart>
                      <Pie
                        data={data.byServiceType}
                        dataKey="revenue"
                        nameKey="label"
                        cx="50%"
                        cy="46%"
                        innerRadius={62}
                        outerRadius={100}
                        paddingAngle={3}
                      >
                        {data.byServiceType.map((_, i) => (
                          <Cell
                            key={`cell-${i}`}
                            fill={COLORS[i % COLORS.length]}
                          />
                        ))}
                      </Pie>
                      <Tooltip formatter={(value: number) => formatMoney(value)} />
                      <Legend
                        verticalAlign="bottom"
                        wrapperStyle={{ fontSize: "12px", paddingTop: "8px" }}
                        formatter={(value: string) => {
                          const row = data.byServiceType.find(
                            (s) => s.label === value,
                          );
                          const pct =
                            row && data.total.revenue > 0
                              ? ((row.revenue / data.total.revenue) * 100).toFixed(
                                  1,
                                )
                              : "0.0";
                          return `${value} (${pct}%)`;
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="text-center text-slate-400 py-16 text-sm">
                  {t("treasury.revDept.noData", "لا توجد بيانات للفترة المحددة")}
                </div>
              )}
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 saraya-print-avoid-break">
              <h3 className="text-sm font-bold mb-4 text-slate-100 border-b border-slate-800 pb-2">
                {t(
                  "treasury.revDept.specialtyChart",
                  "الإيرادات حسب التخصص الطبي",
                )}
              </h3>
              {data.bySpecialty.length > 0 ? (
                <div dir="ltr" style={{ direction: "ltr" }}>
                  <ResponsiveContainer width="100%" height={300}>
                    <BarChart
                      data={data.bySpecialty.slice(0, 10)}
                      layout="vertical"
                      margin={{ top: 8, right: 24, left: 12, bottom: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                      <XAxis
                        type="number"
                        tick={{ fontSize: 11, fill: "#475569" }}
                      />
                      <YAxis
                        type="category"
                        dataKey="specialty"
                        width={145}
                        tick={{ fontSize: 11, fill: "#475569" }}
                      />
                      <Tooltip formatter={(value: number) => formatMoney(value)} />
                      <Bar
                        dataKey="revenue"
                        name={t("treasury.revDept.revenue", "الإيرادات")}
                        fill="#818cf8"
                        radius={[0, 6, 6, 0]}
                        barSize={24}
                        maxBarSize={28}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="text-center text-slate-400 py-16 text-sm">
                  {t("treasury.revDept.noData", "لا توجد بيانات للفترة المحددة")}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 print:grid-cols-1 gap-5">
            <div className="bg-slate-900/80 border border-slate-800 rounded-xl overflow-hidden saraya-print-avoid-break">
              <div className="px-5 py-3.5 border-b border-slate-800 font-bold text-sm text-slate-100">
                {t("treasury.revDept.serviceTable", "تفصيل حسب نوع الخدمة")}
              </div>
              <table className="w-full text-sm">
                <thead className="bg-slate-950/60 border-b border-slate-800 text-xs text-slate-400">
                  <tr>
                    <th className="px-4 py-3 text-right">نوع الخدمة</th>
                    <th className="px-4 py-3 text-center">العدد</th>
                    <th className="px-4 py-3 text-center">الإيرادات</th>
                    <th className="px-4 py-3 text-center">النسبة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {data.byServiceType.map((item, i) => (
                    <tr key={item.type} className="hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-bold flex items-center gap-2 text-slate-100">
                        <span
                          className="w-3 h-3 rounded-full inline-block shrink-0"
                          style={{
                            backgroundColor: COLORS[i % COLORS.length],
                          }}
                        />
                        {item.label}
                      </td>
                      <td className="px-4 py-3 text-center text-slate-300 font-mono">
                        {item.count}
                      </td>
                      <td className="px-4 py-3 text-center font-mono font-bold text-emerald-400 whitespace-nowrap">
                        {formatMoney(item.revenue)}
                      </td>
                      <td className="px-4 py-3 text-center text-slate-400 font-mono">
                        {data.total.revenue > 0
                          ? ((item.revenue / data.total.revenue) * 100).toFixed(
                              1,
                            )
                          : "0.0"}
                        %
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-xl overflow-hidden saraya-print-avoid-break">
              <div className="px-5 py-3.5 border-b border-slate-800 font-bold text-sm text-slate-100">
                {t("treasury.revDept.specialtyTable", "تفصيل حسب التخصص")}
              </div>
              <table className="w-full text-sm">
                <thead className="bg-slate-950/60 border-b border-slate-800 text-xs text-slate-400">
                  <tr>
                    <th className="px-4 py-3 text-right">التخصص</th>
                    <th className="px-4 py-3 text-center">العدد</th>
                    <th className="px-4 py-3 text-center">الإيرادات</th>
                    <th className="px-4 py-3 text-center">النسبة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {data.bySpecialty.map((item, i) => (
                    <tr key={item.specialty} className="hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-bold flex items-center gap-2 text-slate-100">
                        <span
                          className="w-3 h-3 rounded-full inline-block shrink-0"
                          style={{
                            backgroundColor: COLORS[i % COLORS.length],
                          }}
                        />
                        {item.specialty}
                      </td>
                      <td className="px-4 py-3 text-center text-slate-300 font-mono">
                        {item.count}
                      </td>
                      <td className="px-4 py-3 text-center font-mono font-bold text-emerald-400 whitespace-nowrap">
                        {formatMoney(item.revenue)}
                      </td>
                      <td className="px-4 py-3 text-center text-slate-400 font-mono">
                        {data.total.revenue > 0
                          ? ((item.revenue / data.total.revenue) * 100).toFixed(
                              1,
                            )
                          : "0.0"}
                        %
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : null}
      <SarayaReportPrintFooter />
    </div>
  );
}
