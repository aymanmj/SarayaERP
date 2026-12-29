import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Activity,
  ArrowLeft,
  BarChart3,
  BedDouble,
  Boxes,
  Building2,
  Download,
  Printer,
  Stethoscope,
  TrendingUp,
  Users,
} from "lucide-react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import { apiClient } from "../api/apiClient";
import { useLicenseFeatures } from "../hooks/useLicenseFeatures";
import { SarayaKpiCard, SarayaPageHeader } from "../components/ui/SarayaPrimitives";
import {
  SarayaReportPrintFooter,
  SarayaReportPrintHeader,
} from "../components/print/SarayaReportPrintChrome";
import { Money, formatMoney } from "../utils/money";

const COLORS = [
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#f43f5e",
  "#6366f1",
];

type FinancialMonth = {
  name: string;
  revenue: number;
  patientRevenue?: number;
  insuranceRevenue?: number;
  expense: number;
  profit: number;
  revenueText?: string;
  patientRevenueText?: string;
  insuranceRevenueText?: string;
  expenseText?: string;
  profitText?: string;
};

function csvCell(v: unknown): string {
  return `"${String(v ?? "").replace(/"/g, '""')}"`;
}

export default function ReportsDashboardPage() {
  const { t, i18n } = useTranslation();
  const { hasFeature } = useLicenseFeatures();
  const isRtl = i18n.language !== "en";
  const navigate = useNavigate();

  const currentYear = new Date().getFullYear();
  const yearOptions = [
    currentYear - 2,
    currentYear - 1,
    currentYear,
    currentYear + 1,
  ];
  const [selectedYear, setSelectedYear] = useState<number>(currentYear);

  const [financialData, setFinancialData] = useState<FinancialMonth[]>([]);
  const [operationalData, setOperationalData] = useState<any[]>([]);
  const [kpis, setKpis] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function loadData() {
      setLoading(true);
      try {
        const [finRes, opRes, kpiRes] = await Promise.all([
          apiClient.get<FinancialMonth[]>("/reports/financial-summary", {
            params: { year: selectedYear },
          }),
          apiClient.get("/reports/operational-stats"),
          apiClient.get("/reports/operational-kpis"),
        ]);
        if (!cancelled) {
          setFinancialData(finRes.data);
          setOperationalData(opRes.data.revenueByService ?? []);
          setKpis(kpiRes.data);
        }
      } catch {
        toast.error(
          t("reportsDashboard.toast.loadError", "فشل تحميل البيانات التحليلية"),
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadData();
    return () => {
      cancelled = true;
    };
  }, [selectedYear, t]);

  const financialTotals = useMemo(() => {
    const revDec = Money.sumPosted(
      ...financialData.map((m) => m.revenueText ?? m.revenue ?? 0),
    );
    const patientDec = Money.sumPosted(
      ...financialData.map((m) => m.patientRevenueText ?? m.patientRevenue ?? 0),
    );
    const insDec = Money.sumPosted(
      ...financialData.map(
        (m) => m.insuranceRevenueText ?? m.insuranceRevenue ?? 0,
      ),
    );
    const expDec = Money.sumPosted(
      ...financialData.map((m) => m.expenseText ?? m.expense ?? 0),
    );
    const profitDec = Money.sumPosted(
      ...financialData.map((m) => m.profitText ?? m.profit ?? 0),
    );

    return {
      revenueText: Money.toFixed(revDec, 3),
      patientText: Money.toFixed(patientDec, 3),
      insuranceText: Money.toFixed(insDec, 3),
      expenseText: Money.toFixed(expDec, 3),
      profitText: Money.toFixed(profitDec, 3),
    };
  }, [financialData]);

  function exportCsv() {
    const headers = [
      "الشهر",
      "إجمالي الإيراد المحصل (LYD)",
      "تحصيلات المرضى (LYD)",
      "تسويات التأمين (LYD)",
      "المصروفات (LYD)",
      "الصافي (LYD)",
    ];
    const rows = financialData.map((m) => [
      m.name,
      m.revenueText ?? Money.toFixed(m.revenue, 3),
      m.patientRevenueText ?? Money.toFixed(m.patientRevenue ?? 0, 3),
      m.insuranceRevenueText ?? Money.toFixed(m.insuranceRevenue ?? 0, 3),
      m.expenseText ?? Money.toFixed(m.expense, 3),
      m.profitText ?? Money.toFixed(m.profit, 3),
    ]);
    const csv =
      "\uFEFF" +
      [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `saraya-financial-summary-${selectedYear}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const operationalTotal = useMemo(
    () => operationalData.reduce((sum, row) => sum + Number(row?.value ?? 0), 0),
    [operationalData],
  );

  return (
    <div
      className="saraya-report-printable p-4 md:p-6 text-slate-100 space-y-5 h-full overflow-y-auto print:bg-white print:text-black"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <SarayaReportPrintHeader
        title={t(
          "reportsDashboard.title",
          "التحليلات الاستراتيجية والملخص المالي",
        )}
        subtitle={t(
          "reportsDashboard.subtitle",
          "التدفق المالي الفعلي (مرضى + تسويات التأمين الصحي) ومؤشرات الأداء السريري والتشغيلي.",
        )}
        metaItems={[{ label: "السنة المالية", value: String(selectedYear) }]}
      />

      <div className="print:hidden">
        <SarayaPageHeader
          icon={<BarChart3 className="w-5 h-5" />}
          title={t(
            "reportsDashboard.title",
            "مركز التحليلات والتقارير الاستراتيجية",
          )}
          subtitle={t(
            "reportsDashboard.subtitle",
            "التدفق المالي الفعلي (مرضى + تسويات التأمين الصحي) ومؤشرات الأداء السريري والتشغيلي.",
          )}
          actions={
            <>
              <select
                aria-label="السنة المالية"
                value={selectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-bold text-slate-100 focus:outline-none focus:border-sky-500"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    سنة {y}
                  </option>
                ))}
              </select>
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

      {/* KPIs Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 print:grid-cols-4 gap-4 print:gap-2 saraya-print-avoid-break">
        {hasFeature("INPATIENT_ADT") && (
          <SarayaKpiCard
            label={t("reportsDashboard.kpi.bedOccupancy", "إشغال الأسرة")}
            value={`${kpis?.occupancyRate ?? 0}%`}
            subtext={`${kpis?.occupiedBeds ?? 0} / ${kpis?.totalBeds ?? 0} سرير`}
            accent="sky"
            icon={<BedDouble className="w-5 h-5" />}
            loading={loading}
          />
        )}
        <SarayaKpiCard
          label={t("reportsDashboard.kpi.totalPatients", "إجمالي المرضى")}
          value={kpis?.totalPatients ?? 0}
          subtext={`${kpis?.activeCases ?? 0} حالة نشطة حالياً`}
          accent="indigo"
          icon={<Users className="w-5 h-5" />}
          loading={loading}
        />
        <SarayaKpiCard
          label="إجمالي الإيراد المحصل"
          value={formatMoney(financialTotals.revenueText)}
          subtext={`مرضى: ${formatMoney(financialTotals.patientText)} • تأمين: ${formatMoney(financialTotals.insuranceText)}`}
          accent="emerald"
          icon={<TrendingUp className="w-5 h-5" />}
          loading={loading}
        />
        <SarayaKpiCard
          label={t("reportsDashboard.kpi.netProfit", "صافي التدفق المالي")}
          value={formatMoney(financialTotals.profitText)}
          subtext={`المصروفات: ${formatMoney(financialTotals.expenseText)}`}
          accent={
            Money.decimal(financialTotals.profitText).lt(0) ? "rose" : "teal"
          }
          icon={<Activity className="w-5 h-5" />}
          loading={loading}
        />
      </div>

      {/* Quick Launch to Specialized Report Modules */}
      <div className="print:hidden grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          {
            title: "تقارير المخزون والصيدلية (6 تقارير)",
            desc: "التقييم، بطاقة الصنف، الراكد، خسائر الصلاحية، الاستهلاك، الجرد",
            path: "/reports/inventory-pharmacy",
            icon: <Boxes className="w-5 h-5 text-emerald-400" />,
            visible: hasFeature("INVENTORY_PROCUREMENT"),
          },
          {
            title: "تقرير حركات مخزون الصيدلية",
            desc: "سجل الوارد والصادر والتسويات بمخزن الصيدلية",
            path: "/pharmacy/stock-report",
            icon: <Activity className="w-5 h-5 text-sky-400" />,
            visible: hasFeature("PHARMACY"),
          },
          {
            title: "تقرير أداء الأطباء",
            desc: "الحالات والعمليات والإيرادات ونسب العمولات",
            path: "/reports/doctor-performance",
            icon: <Stethoscope className="w-5 h-5 text-indigo-400" />,
            visible: true,
          },
          {
            title: "إيرادات الأقسام والتخصصات",
            desc: "تحليل الإيرادات حسب نوع الخدمة والتخصص الطبي",
            path: "/reports/revenue-department",
            icon: <Building2 className="w-5 h-5 text-amber-400" />,
            visible: true,
          },
        ]
          .filter((card) => card.visible)
          .map((card) => (
          <button
            key={card.path}
            type="button"
            onClick={() => navigate(card.path)}
            className="text-right rounded-xl border border-slate-800 bg-slate-900/80 hover:border-sky-500/40 hover:bg-slate-800/50 p-4 transition-all flex items-start justify-between gap-3 group"
          >
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 font-bold text-xs md:text-sm text-slate-100">
                {card.icon}
                <span className="truncate">{card.title}</span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                {card.desc}
              </p>
            </div>
            <ArrowLeft className="w-4 h-4 text-slate-500 group-hover:text-sky-400 shrink-0 mt-1" />
          </button>
        ))}
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 print:grid-cols-1 gap-5">
        <div className="lg:col-span-2 bg-slate-900/80 border border-slate-800 rounded-xl p-5 saraya-print-avoid-break">
          <h2 className="text-sm font-bold text-slate-100 mb-5">
            {t(
              "reportsDashboard.charts.incomeExpenseGrowth",
              "تحليل نمو الدخل المحصل (مرضى + تأمين) والمصروفات",
            )}{" "}
            ({selectedYear})
          </h2>
          <div className="h-80" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={financialData}>
                <defs>
                  <linearGradient id="colorRev" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
                    <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip
                  formatter={(value: number, name: string) => [
                    formatMoney(value),
                    name,
                  ]}
                />
                <Legend />
                <Area
                  type="monotone"
                  dataKey="revenue"
                  name={t(
                    "reportsDashboard.charts.revenueReceived",
                    "إجمالي الإيراد (مرضى + تأمين)",
                  )}
                  stroke="#10b981"
                  fillOpacity={1}
                  fill="url(#colorRev)"
                  strokeWidth={3}
                />
                <Area
                  type="monotone"
                  dataKey="insuranceRevenue"
                  name="تسويات التأمين الصحي"
                  stroke="#0ea5e9"
                  fillOpacity={0}
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="expense"
                  name={t("reportsDashboard.charts.expenses", "المصروفات")}
                  stroke="#f43f5e"
                  fillOpacity={0}
                  strokeWidth={2}
                  strokeDasharray="5 5"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 saraya-print-avoid-break">
          <h2 className="text-sm font-bold text-slate-100 mb-5">
            {t(
              "reportsDashboard.charts.deptEfficiency",
              "توزيع الخدمات المفوترة",
            )}
          </h2>
          <div className="h-80" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={operationalData}
                  innerRadius={60}
                  outerRadius={90}
                  paddingAngle={5}
                  dataKey="value"
                >
                  {operationalData.map((_, index) => (
                    <Cell
                      key={`cell-${index}`}
                      fill={COLORS[index % COLORS.length]}
                    />
                  ))}
                </Pie>
                <Tooltip formatter={(val: number) => formatMoney(val)} />
                <Legend
                  verticalAlign="bottom"
                  wrapperStyle={{ fontSize: "11px" }}
                  formatter={(value: string) => {
                    const row = operationalData.find((d) => d.name === value);
                    const pct =
                      row && operationalTotal > 0
                        ? ((Number(row.value) / operationalTotal) * 100).toFixed(
                            1,
                          )
                        : "0.0";
                    return `${value} (${pct}%)`;
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
      <SarayaReportPrintFooter />
    </div>
  );
}
