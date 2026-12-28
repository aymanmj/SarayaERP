import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Activity,
  Archive,
  BarChart3,
  Clock,
  Download,
  FileSpreadsheet,
  Pill,
  Printer,
  Scale,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { apiClient } from "@/api/apiClient";
import { inventoryApi } from "@/api/inventoryApi";
import {
  SarayaFilterSelect,
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "@/components/ui/SarayaPrimitives";
import {
  SarayaReportPrintFooter,
  SarayaReportPrintHeader,
} from "@/components/print/SarayaReportPrintChrome";
import { Money, formatMoney } from "@/utils/money";
import { useAuth } from "@/hooks/useAuth";

type ReportTab =
  | "valuation"
  | "stockCard"
  | "slowMoving"
  | "expiryForecast"
  | "drugConsumption"
  | "countVariances";

const BUCKET_LABELS: Record<string, string> = {
  EXPIRED: "منتهية الصلاحية",
  DAYS_0_30: "0 - 30 يوم",
  DAYS_31_60: "31 - 60 يوم",
  DAYS_61_90: "61 - 90 يوم",
  DAYS_91_180: "91 - 180 يوم",
};

const BUCKET_COLORS = ["#f43f5e", "#f59e0b", "#fb923c", "#0ea5e9", "#10b981"];

function csvCell(val: unknown): string {
  return `"${String(val ?? "").replace(/"/g, '""')}"`;
}

export default function InventoryReportsHubPage() {
  const { i18n } = useTranslation();
  const isRtl = i18n.language !== "en";
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialTab = (searchParams.get("tab") as ReportTab) || "valuation";
  const [activeTab, setActiveTab] = useState<ReportTab>(initialTab);

  // Shared filters
  const [warehouseId, setWarehouseId] = useState<string>("");
  const [productType, setProductType] = useState<string>("ALL");
  const [selectedProductId, setSelectedProductId] = useState<string>("");
  const [slowDays, setSlowDays] = useState<number>(90);

  const [fromDate, setFromDate] = useState<string>(() =>
    new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  );
  const [toDate, setToDate] = useState<string>(() =>
    new Date().toISOString().slice(0, 10),
  );

  const { data: warehouses = [] } = useQuery<{ id: number; name: string }[]>({
    queryKey: ["reports-warehouses", user?.hospitalId],
    queryFn: () => inventoryApi.getWarehouses(),
    enabled: !!user?.hospitalId,
  });

  const { data: products = [] } = useQuery<
    { id: number; name: string; code: string | null }[]
  >({
    queryKey: ["reports-products", user?.hospitalId],
    queryFn: () => inventoryApi.getProductsWithUoms(),
    enabled: !!user?.hospitalId,
  });

  const warehouseNum = warehouseId ? Number(warehouseId) : undefined;
  const prodTypeParam = productType !== "ALL" ? productType : undefined;

  const valuationQuery = useQuery({
    queryKey: ["report-inv-valuation", warehouseNum ?? "all", productType],
    enabled: activeTab === "valuation" && !!user?.hospitalId,
    queryFn: async () => {
      const { data } = await apiClient.get("/reports/inventory/valuation", {
        params: { warehouseId: warehouseNum, productType: prodTypeParam },
      });
      return data;
    },
  });

  const stockCardQuery = useQuery({
    queryKey: [
      "report-inv-stock-card",
      selectedProductId,
      warehouseNum ?? "all",
      fromDate,
      toDate,
    ],
    enabled:
      activeTab === "stockCard" && !!selectedProductId && !!user?.hospitalId,
    queryFn: async () => {
      const { data } = await apiClient.get("/reports/inventory/stock-card", {
        params: {
          productId: Number(selectedProductId),
          warehouseId: warehouseNum,
          from: fromDate || undefined,
          to: toDate || undefined,
        },
      });
      return data;
    },
  });

  const slowMovingQuery = useQuery({
    queryKey: [
      "report-inv-slow-moving",
      slowDays,
      warehouseNum ?? "all",
      productType,
    ],
    enabled: activeTab === "slowMoving" && !!user?.hospitalId,
    queryFn: async () => {
      const { data } = await apiClient.get("/reports/inventory/slow-moving", {
        params: {
          days: slowDays,
          warehouseId: warehouseNum,
          productType: prodTypeParam,
        },
      });
      return data;
    },
  });

  const expiryForecastQuery = useQuery({
    queryKey: ["report-inv-expiry-forecast", warehouseNum ?? "all", productType],
    enabled: activeTab === "expiryForecast" && !!user?.hospitalId,
    queryFn: async () => {
      const { data } = await apiClient.get(
        "/reports/inventory/expiry-forecast",
        {
          params: { warehouseId: warehouseNum, productType: prodTypeParam },
        },
      );
      return data;
    },
  });

  const consumptionQuery = useQuery({
    queryKey: ["report-inv-drug-consumption", fromDate, toDate],
    enabled: activeTab === "drugConsumption" && !!user?.hospitalId,
    queryFn: async () => {
      const { data } = await apiClient.get(
        "/reports/inventory/drug-consumption",
        {
          params: {
            from: fromDate || undefined,
            to: toDate || undefined,
          },
        },
      );
      return data;
    },
  });

  const variancesQuery = useQuery({
    queryKey: [
      "report-inv-count-variances",
      fromDate,
      toDate,
      warehouseNum ?? "all",
    ],
    enabled: activeTab === "countVariances" && !!user?.hospitalId,
    queryFn: async () => {
      const { data } = await apiClient.get(
        "/reports/inventory/count-variances",
        {
          params: {
            from: fromDate || undefined,
            to: toDate || undefined,
            warehouseId: warehouseNum,
          },
        },
      );
      return data;
    },
  });

  const switchTab = (tab: ReportTab) => {
    setActiveTab(tab);
    setSearchParams({ tab });
  };

  const fmtDate = (iso?: string | null) => {
    if (!iso) return "—";
    return new Date(iso).toLocaleDateString("ar-LY-u-nu-latn");
  };

  function handleExportCsv() {
    let headers: string[] = [];
    let rows: unknown[][] = [];

    if (activeTab === "valuation" && valuationQuery.data?.rows) {
      headers = [
        "المستودع",
        "الصنف",
        "الكود",
        "التصنيف",
        "الكمية",
        "متوسط التكلفة",
        "إجمالي التكلفة (LYD)",
        "القيمة البيعية (LYD)",
        "الهامش المتوقع (LYD)",
      ];
      rows = valuationQuery.data.rows.map((r: any) => [
        r.warehouseName,
        r.productName,
        r.productCode ?? "",
        r.productType,
        Number(r.quantity).toFixed(3),
        Money.toUnitDbString(r.avgUnitCost ?? 0),
        r.costValueText,
        r.retailValueText,
        r.potentialMarginText,
      ]);
    } else if (activeTab === "stockCard" && stockCardQuery.data?.movements) {
      headers = [
        "التاريخ",
        "المستودع",
        "نوع الحركة",
        "الكمية الموقعة",
        "الرصيد بعد الحركة",
        "التكلفة (LYD)",
        "التشغيلة",
        "المسؤول",
      ];
      rows = stockCardQuery.data.movements.map((m: any) => [
        fmtDate(m.createdAt),
        m.warehouseName,
        m.type,
        Number(m.signedQuantity).toFixed(3),
        Number(m.balanceAfter).toFixed(3),
        m.totalCostText,
        m.batchNumber ?? "",
        m.createdByName ?? "",
      ]);
    } else if (activeTab === "slowMoving" && slowMovingQuery.data?.rows) {
      headers = [
        "المستودع",
        "الصنف",
        "الكود",
        "التصنيف",
        "الرصيد الحالي",
        "المنصرف خلال الفترة",
        "آخر صرف",
        "القيمة المجمدة (LYD)",
      ];
      rows = slowMovingQuery.data.rows.map((r: any) => [
        r.warehouseName,
        r.productName,
        r.productCode ?? "",
        r.classification,
        Number(r.currentStock).toFixed(3),
        Number(r.outQtyInWindow).toFixed(3),
        fmtDate(r.lastMovementDate),
        r.tiedUpValueText,
      ]);
    } else if (
      activeTab === "expiryForecast" &&
      expiryForecastQuery.data?.rows
    ) {
      headers = [
        "الصنف",
        "التشغيلة",
        "المستودع",
        "النطاق الزمني",
        "الأيام المتبقية",
        "الكمية",
        "القيمة المعرضة (LYD)",
        "تاريخ الانتهاء",
      ];
      rows = expiryForecastQuery.data.rows.map((r: any) => [
        r.productName,
        r.batchNumber,
        r.warehouseName,
        BUCKET_LABELS[r.bucket] ?? r.bucket,
        r.daysRemaining,
        Number(r.quantity).toFixed(3),
        r.atRiskValueText,
        fmtDate(r.expiryDate),
      ]);
    } else if (
      activeTab === "drugConsumption" &&
      consumptionQuery.data?.topDrugs
    ) {
      headers = [
        "الدواء",
        "الكود",
        "الكمية المصروفة",
        "عدد مرات الصرف",
        "التكلفة التقديرية (LYD)",
        "إيراد الصرف (LYD)",
      ];
      rows = consumptionQuery.data.topDrugs.map((d: any) => [
        d.name,
        d.code ?? "",
        Number(d.totalQty).toFixed(3),
        d.dispenseCount,
        d.costValueText,
        d.revenueValueText,
      ]);
    } else if (activeTab === "countVariances" && variancesQuery.data?.counts) {
      headers = [
        "رقم الجرد",
        "التاريخ",
        "المستودع",
        "بنود الفروقات",
        "الفائض (LYD)",
        "العجز (LYD)",
        "الصافي (LYD)",
      ];
      rows = variancesQuery.data.counts.map((c: any) => [
        c.id,
        fmtDate(c.date),
        c.warehouseName,
        c.varianceLinesCount,
        c.surplusValueText,
        c.shortageValueText,
        c.netVarianceText,
      ]);
    }

    if (headers.length === 0) return;

    const csv =
      "\uFEFF" +
      [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `saraya-report-${activeTab}-${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const tabs: { key: ReportTab; label: string; icon: React.ReactNode }[] = [
    {
      key: "valuation",
      label: "تقييم المخزون",
      icon: <Scale className="w-4 h-4" />,
    },
    {
      key: "stockCard",
      label: "بطاقة الصنف (Stock Card)",
      icon: <FileSpreadsheet className="w-4 h-4" />,
    },
    {
      key: "slowMoving",
      label: "الراكد وبطيء الحركة",
      icon: <Archive className="w-4 h-4" />,
    },
    {
      key: "expiryForecast",
      label: "توقع خسائر الصلاحية",
      icon: <Clock className="w-4 h-4" />,
    },
    {
      key: "drugConsumption",
      label: "استهلاك وصرف الأدوية",
      icon: <Pill className="w-4 h-4" />,
    },
    {
      key: "countVariances",
      label: "فروقات الجرد والتسويات",
      icon: <Activity className="w-4 h-4" />,
    },
  ];

  const expiryChartData = useMemo(() => {
    const buckets = expiryForecastQuery.data?.buckets ?? [];
    return buckets.map((b: any) => ({
      name: BUCKET_LABELS[b.bucket] ?? b.bucket,
      value: b.atRiskValue,
      count: b.count,
    }));
  }, [expiryForecastQuery.data?.buckets]);

  const activeTabLabel =
    tabs.find((tabItem) => tabItem.key === activeTab)?.label ?? "تقييم المخزون";
  const selectedWarehouseName =
    warehouses.find((w) => String(w.id) === warehouseId)?.name ??
    "كل المستودعات";
  const productTypeLabelMap: Record<string, string> = {
    ALL: "كل التصنيفات",
    DRUG: "الأدوية (DRUG)",
    SUPPLY: "المستلزمات الطبية (SUPPLY)",
    LAB_REAGENT: "الكواشف المخبرية (LAB_REAGENT)",
  };
  const printMetaItems = [
    ...(activeTab !== "drugConsumption"
      ? [{ label: "المستودع", value: selectedWarehouseName }]
      : []),
    ...(activeTab === "valuation" ||
    activeTab === "slowMoving" ||
    activeTab === "expiryForecast"
      ? [
          {
            label: "التصنيف",
            value: productTypeLabelMap[productType] ?? productType,
          },
        ]
      : []),
    ...(activeTab === "slowMoving"
      ? [{ label: "نافذة الركود", value: `آخر ${slowDays} يوماً` }]
      : []),
    ...(activeTab === "stockCard" ||
    activeTab === "drugConsumption" ||
    activeTab === "countVariances"
      ? [{ label: "الفترة", value: `${fromDate} إلى ${toDate}` }]
      : []),
  ];

  return (
    <div
      className="saraya-report-printable p-4 md:p-6 space-y-5 h-full overflow-y-auto text-slate-100 print:text-black print:bg-white print:p-0"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <SarayaReportPrintHeader
        title={`تقرير ${activeTabLabel}`}
        subtitle="مركز تقارير المخزون وسلاسل الإمداد والصيدلية"
        metaItems={printMetaItems}
      />

      <div className="print:hidden">
        <SarayaPageHeader
          icon={<BarChart3 className="w-5 h-5" />}
          title="مركز تقارير المخزون وسلاسل الإمداد والصيدلية"
          subtitle="تقارير تشغيلية ومالية دقيقة بالدينار الليبي (3 خانات عشرية) قابلة للتصدير والطباعة."
          actions={
            <>
              <button
                type="button"
                onClick={handleExportCsv}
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
                طباعة التقرير
              </button>
            </>
          }
        />
      </div>

      {/* Tabs Bar */}
      <div className="print:hidden flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => switchTab(t.key)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs md:text-sm font-semibold transition-all ${
              activeTab === t.key
                ? "bg-sky-600 text-slate-50 shadow-sm"
                : "bg-slate-900/80 border border-slate-800 text-slate-300 hover:text-slate-100 hover:bg-slate-800"
            }`}
          >
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      {/* Shared Context Filters */}
      <div className="print:hidden rounded-xl border border-slate-800 bg-slate-900/80 p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        {activeTab !== "drugConsumption" && (
          <div className="md:col-span-3 space-y-1">
            <span className="text-xs font-semibold text-slate-400 block">
              المستودع / المخزن
            </span>
            <SarayaFilterSelect
              value={warehouseId}
              onChange={setWarehouseId}
              placeholder="كل المستودعات"
              allLabel="كل المستودعات"
              options={warehouses.map((w) => ({
                value: String(w.id),
                label: w.name,
              }))}
            />
          </div>
        )}

        {(activeTab === "valuation" ||
          activeTab === "slowMoving" ||
          activeTab === "expiryForecast") && (
          <div className="md:col-span-3 space-y-1">
            <span className="text-xs font-semibold text-slate-400 block">
              تصنيف الصنف
            </span>
            <SarayaFilterSelect
              ariaLabel="تصنيف الصنف"
              value={productType === "ALL" ? "" : productType}
              onChange={(v) => setProductType(v || "ALL")}
              placeholder="كل التصنيفات"
              allLabel="كل التصنيفات"
              options={[
                { value: "DRUG", label: "الأدوية (DRUG)" },
                { value: "SUPPLY", label: "المستلزمات الطبية (SUPPLY)" },
                {
                  value: "LAB_REAGENT",
                  label: "الكواشف المخبرية (LAB_REAGENT)",
                },
              ]}
            />
          </div>
        )}

        {activeTab === "stockCard" && (
          <div className="md:col-span-4 space-y-1">
            <span className="text-xs font-semibold text-slate-400 block">
              الصنف المطلوب تتبعه
            </span>
            <SarayaFilterSelect
              value={selectedProductId}
              onChange={setSelectedProductId}
              placeholder="اختر الصنف..."
              allLabel="اختر الصنف..."
              options={products.map((p) => ({
                value: String(p.id),
                label: p.code ? `${p.name} [${p.code}]` : p.name,
              }))}
            />
          </div>
        )}

        {activeTab === "slowMoving" && (
          <div className="md:col-span-3 space-y-1">
            <span className="text-xs font-semibold text-slate-400 block">
              فترة قياس الركود
            </span>
            <SarayaFilterSelect
              ariaLabel="فترة قياس الركود"
              value={slowDays === 90 ? "" : String(slowDays)}
              onChange={(v) => setSlowDays(v ? Number(v) : 90)}
              placeholder="آخر 90 يوماً"
              allLabel="آخر 90 يوماً (الافتراضي)"
              options={[
                { value: "30", label: "آخر 30 يوماً" },
                { value: "60", label: "آخر 60 يوماً" },
                { value: "180", label: "آخر 180 يوماً" },
                { value: "365", label: "آخر سنة (365 يوماً)" },
              ]}
            />
          </div>
        )}

        {(activeTab === "stockCard" ||
          activeTab === "drugConsumption" ||
          activeTab === "countVariances") && (
          <>
            <div className="md:col-span-2 space-y-1">
              <label className="text-xs font-semibold text-slate-400 block">
                من تاريخ
              </label>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div className="md:col-span-2 space-y-1">
              <label className="text-xs font-semibold text-slate-400 block">
                إلى تاريخ
              </label>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-slate-100"
              />
            </div>
          </>
        )}
      </div>

      {/* TAB 1: VALUATION */}
      {activeTab === "valuation" && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 print:grid-cols-4 gap-4 print:gap-2 saraya-print-avoid-break">
            <SarayaKpiCard
              label="الأصناف النشطة"
              value={valuationQuery.data?.summary?.totalSkus ?? 0}
              accent="sky"
              loading={valuationQuery.isLoading}
            />
            <SarayaKpiCard
              label="إجمالي التكلفة المخزنية"
              value={formatMoney(
                valuationQuery.data?.summary?.totalCostValueText ?? "0.000",
              )}
              accent="emerald"
              loading={valuationQuery.isLoading}
            />
            <SarayaKpiCard
              label="القيمة البيعية المقدرة"
              value={formatMoney(
                valuationQuery.data?.summary?.totalRetailValueText ?? "0.000",
              )}
              accent="indigo"
              loading={valuationQuery.isLoading}
            />
            <SarayaKpiCard
              label="هامش الربح الكامن"
              value={formatMoney(
                valuationQuery.data?.summary?.potentialMarginText ?? "0.000",
              )}
              accent="teal"
              loading={valuationQuery.isLoading}
            />
          </div>

          {(valuationQuery.data?.byWarehouse?.length ?? 0) > 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5 saraya-print-avoid-break">
              <h3 className="text-sm font-bold text-slate-100 mb-4">
                توزيع قيمة المخزون بالتكلفة حسب المستودع
              </h3>
              <div className="h-64 w-full" dir="ltr" style={{ direction: "ltr" }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={valuationQuery.data.byWarehouse}
                    margin={{ top: 8, right: 20, left: 12, bottom: 8 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="warehouseName"
                      tick={{ fontSize: 11, fill: "#475569" }}
                    />
                    <YAxis tick={{ fontSize: 11, fill: "#475569" }} />
                    <Tooltip
                      formatter={(val: number) => [
                        formatMoney(val),
                        "القيمة بالتكلفة",
                      ]}
                    />
                    <Bar
                      dataKey="costValue"
                      fill="#10b981"
                      radius={[4, 4, 0, 0]}
                      maxBarSize={72}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-800 bg-slate-900/80 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-right">
                <thead className="bg-slate-950/60 border-b border-slate-800 text-xs text-slate-400">
                  <tr>
                    <th className="p-3 font-semibold">المستودع</th>
                    <th className="p-3 font-semibold">الصنف</th>
                    <th className="p-3 font-semibold text-center">الكمية</th>
                    <th className="p-3 font-semibold">متوسط التكلفة</th>
                    <th className="p-3 font-semibold">قيمة التكلفة</th>
                    <th className="p-3 font-semibold">القيمة البيعية</th>
                    <th className="p-3 font-semibold">الهامش المتوقع</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {(valuationQuery.data?.rows ?? []).map((r: any) => (
                    <tr
                      key={`${r.warehouseId}-${r.productId}`}
                      className="hover:bg-slate-800/40"
                    >
                      <td className="p-3 text-slate-300">{r.warehouseName}</td>
                      <td className="p-3 font-bold text-slate-100">
                        {r.productName}{" "}
                        {r.productCode && (
                          <SarayaLtrBadge className="text-[11px] text-slate-400">
                            [{r.productCode}]
                          </SarayaLtrBadge>
                        )}
                      </td>
                      <td className="p-3 text-center font-mono whitespace-nowrap">
                        {Number(r.quantity).toFixed(3)}
                      </td>
                      <td className="p-3 font-mono text-slate-300 whitespace-nowrap">
                        {Money.toUnitDbString(r.avgUnitCost ?? 0)}
                      </td>
                      <td className="p-3 font-mono font-bold text-emerald-400 whitespace-nowrap">
                        {formatMoney(r.costValueText)}
                      </td>
                      <td className="p-3 font-mono text-sky-400 whitespace-nowrap">
                        {formatMoney(r.retailValueText)}
                      </td>
                      <td className="p-3 font-mono text-slate-200 whitespace-nowrap">
                        {formatMoney(r.potentialMarginText)}
                      </td>
                    </tr>
                  ))}
                  {!valuationQuery.isLoading &&
                    (valuationQuery.data?.rows?.length ?? 0) === 0 && (
                      <tr>
                        <td
                          colSpan={7}
                          className="p-8 text-center text-slate-400"
                        >
                          لا توجد أرصدة موجبة في النطاق المحدد.
                        </td>
                      </tr>
                    )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: STOCK CARD */}
      {activeTab === "stockCard" && (
        <div className="space-y-5">
          {!selectedProductId ? (
            <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/50 p-10 text-center text-slate-400 text-sm">
              اختر الصنف من شريط الفلاتر أعلاه لعرض بطاقة حركته التفصيلية والرصيد
              التراكمي.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 print:grid-cols-4 gap-4 print:gap-2 saraya-print-avoid-break">
                <SarayaKpiCard
                  label="الرصيد الافتتاحي للفترة"
                  value={Number(
                    stockCardQuery.data?.openingBalance ?? 0,
                  ).toFixed(3)}
                  accent="sky"
                  loading={stockCardQuery.isLoading}
                />
                <SarayaKpiCard
                  label="إجمالي الوارد (IN)"
                  value={Number(stockCardQuery.data?.totalInQty ?? 0).toFixed(
                    3,
                  )}
                  subtext={formatMoney(
                    stockCardQuery.data?.totalCostInText ?? "0.000",
                  )}
                  accent="emerald"
                  icon={<TrendingUp className="w-5 h-5" />}
                  loading={stockCardQuery.isLoading}
                />
                <SarayaKpiCard
                  label="إجمالي المنصرف (OUT)"
                  value={Number(stockCardQuery.data?.totalOutQty ?? 0).toFixed(
                    3,
                  )}
                  subtext={formatMoney(
                    stockCardQuery.data?.totalCostOutText ?? "0.000",
                  )}
                  accent="rose"
                  icon={<TrendingDown className="w-5 h-5" />}
                  loading={stockCardQuery.isLoading}
                />
                <SarayaKpiCard
                  label="الرصيد الختامي التراكمي"
                  value={Number(
                    stockCardQuery.data?.closingBalance ?? 0,
                  ).toFixed(3)}
                  accent="indigo"
                  loading={stockCardQuery.isLoading}
                />
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-900/80 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-right">
                    <thead className="bg-slate-950/60 border-b border-slate-800 text-xs text-slate-400">
                      <tr>
                        <th className="p-3 font-semibold">التاريخ</th>
                        <th className="p-3 font-semibold">المستودع</th>
                        <th className="p-3 font-semibold">النوع</th>
                        <th className="p-3 font-semibold text-center">
                          الحركة
                        </th>
                        <th className="p-3 font-semibold text-center">
                          الرصيد بعد
                        </th>
                        <th className="p-3 font-semibold">التكلفة</th>
                        <th className="p-3 font-semibold">التشغيلة</th>
                        <th className="p-3 font-semibold">المرجع / المسؤول</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {(stockCardQuery.data?.movements ?? []).map((m: any) => (
                        <tr key={m.id} className="hover:bg-slate-800/40">
                          <td className="p-3 font-mono text-xs text-slate-300">
                            {fmtDate(m.createdAt)}
                          </td>
                          <td className="p-3 text-slate-300">
                            {m.warehouseName}
                          </td>
                          <td className="p-3 font-bold text-xs">{m.type}</td>
                          <td
                            className={`p-3 text-center font-mono font-bold whitespace-nowrap ${
                              m.signedQuantity > 0
                                ? "text-emerald-400"
                                : "text-rose-400"
                            }`}
                          >
                            {m.signedQuantity > 0
                              ? `+${Number(m.signedQuantity).toFixed(3)}`
                              : Number(m.signedQuantity).toFixed(3)}
                          </td>
                          <td className="p-3 text-center font-mono font-extrabold text-sky-400 whitespace-nowrap">
                            {Number(m.balanceAfter).toFixed(3)}
                          </td>
                          <td className="p-3 font-mono text-slate-200 whitespace-nowrap">
                            {formatMoney(m.totalCostText)}
                          </td>
                          <td className="p-3 font-mono text-xs text-slate-300">
                            {m.batchNumber || "—"}
                          </td>
                          <td className="p-3 text-xs text-slate-400">
                            {m.referenceType || "—"} • {m.createdByName || "—"}
                          </td>
                        </tr>
                      ))}
                      {!stockCardQuery.isLoading &&
                        (stockCardQuery.data?.movements?.length ?? 0) === 0 && (
                          <tr>
                            <td
                              colSpan={8}
                              className="p-8 text-center text-slate-400"
                            >
                              لا توجد حركات مسجلة لهذا الصنف خلال الفترة.
                            </td>
                          </tr>
                        )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 3: SLOW MOVING */}
      {activeTab === "slowMoving" && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 print:grid-cols-3 gap-4 print:gap-2 saraya-print-avoid-break">
            <SarayaKpiCard
              label="أصناف راكدة كلياً (Dead Stock)"
              value={slowMovingQuery.data?.summary?.deadStockCount ?? 0}
              subtext={formatMoney(
                slowMovingQuery.data?.summary?.deadStockValueText ?? "0.000",
              )}
              accent="rose"
              loading={slowMovingQuery.isLoading}
            />
            <SarayaKpiCard
              label="أصناف بطيئة الحركة (Slow-Moving)"
              value={slowMovingQuery.data?.summary?.slowMovingCount ?? 0}
              subtext={formatMoney(
                slowMovingQuery.data?.summary?.slowMovingValueText ?? "0.000",
              )}
              accent="amber"
              loading={slowMovingQuery.isLoading}
            />
            <SarayaKpiCard
              label="إجمالي رأس المال المجمد"
              value={formatMoney(
                slowMovingQuery.data?.summary?.totalTiedUpValueText ?? "0.000",
              )}
              subtext={`نافذة التحليل: ${slowDays} يوماً`}
              accent="purple"
              loading={slowMovingQuery.isLoading}
            />
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/80 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-right">
                <thead className="bg-slate-950/60 border-b border-slate-800 text-xs text-slate-400">
                  <tr>
                    <th className="p-3 font-semibold">المستودع</th>
                    <th className="p-3 font-semibold">الصنف</th>
                    <th className="p-3 font-semibold">التصنيف</th>
                    <th className="p-3 font-semibold text-center">
                      الرصيد الحالي
                    </th>
                    <th className="p-3 font-semibold text-center">
                      المنصرف بالنافذة
                    </th>
                    <th className="p-3 font-semibold text-center">آخر حركة صرف</th>
                    <th className="p-3 font-semibold">القيمة المجمدة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {(slowMovingQuery.data?.rows ?? []).map((r: any) => (
                    <tr
                      key={`${r.warehouseId}-${r.productId}`}
                      className="hover:bg-slate-800/40"
                    >
                      <td className="p-3 text-slate-300">{r.warehouseName}</td>
                      <td className="p-3 font-bold text-slate-100">
                        {r.productName}
                      </td>
                      <td className="p-3">
                        <span
                          className={`text-xs font-bold px-2 py-0.5 rounded-full border ${
                            r.classification === "DEAD_STOCK"
                              ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                              : "bg-amber-500/15 text-amber-300 border-amber-500/30"
                          }`}
                        >
                          {r.classification === "DEAD_STOCK"
                            ? "راكد كلياً"
                            : "بطيء الحركة"}
                        </span>
                      </td>
                      <td className="p-3 text-center font-mono whitespace-nowrap">
                        {Number(r.currentStock).toFixed(3)}
                      </td>
                      <td className="p-3 text-center font-mono text-slate-300 whitespace-nowrap">
                        {Number(r.outQtyInWindow).toFixed(3)}
                      </td>
                      <td className="p-3 text-center font-mono text-xs text-slate-400 whitespace-nowrap">
                        {fmtDate(r.lastMovementDate)}
                      </td>
                      <td className="p-3 font-mono font-bold text-amber-400 whitespace-nowrap">
                        {formatMoney(r.tiedUpValueText)}
                      </td>
                    </tr>
                  ))}
                  {!slowMovingQuery.isLoading &&
                    (slowMovingQuery.data?.rows?.length ?? 0) === 0 && (
                      <tr>
                        <td
                          colSpan={7}
                          className="p-8 text-center text-slate-400"
                        >
                          ممتاز! لا توجد أصناف راكدة أو بطيئة الحركة ضمن النافذة.
                        </td>
                      </tr>
                    )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: EXPIRY FORECAST */}
      {activeTab === "expiryForecast" && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 print:grid-cols-3 gap-4 print:gap-2 saraya-print-avoid-break">
            <SarayaKpiCard
              label="التشغيلات المعرضة (حتى 180 يوم)"
              value={expiryForecastQuery.data?.summary?.totalBatches ?? 0}
              accent="sky"
              loading={expiryForecastQuery.isLoading}
            />
            <SarayaKpiCard
              label="خسارة محققة (منتهي الصلاحية)"
              value={formatMoney(
                expiryForecastQuery.data?.summary?.expiredValueText ?? "0.000",
              )}
              accent="rose"
              loading={expiryForecastQuery.isLoading}
            />
            <SarayaKpiCard
              label="إجمالي الخطر التراكمي (180 يوم)"
              value={formatMoney(
                expiryForecastQuery.data?.summary?.totalAtRiskValueText ??
                  "0.000",
              )}
              accent="amber"
              loading={expiryForecastQuery.isLoading}
            />
          </div>

          {expiryChartData.length > 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5 saraya-print-avoid-break">
              <h3 className="text-sm font-bold text-slate-100 mb-4">
                منحنى الخسائر المتوقعة حسب نافذة الانتهاء
              </h3>
              <div className="h-64 w-full" dir="ltr" style={{ direction: "ltr" }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={expiryChartData}
                    margin={{ top: 8, right: 20, left: 12, bottom: 8 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="name"
                      tick={{ fontSize: 11, fill: "#475569" }}
                    />
                    <YAxis tick={{ fontSize: 11, fill: "#475569" }} />
                    <Tooltip
                      formatter={(val: number) => [
                        formatMoney(val),
                        "القيمة المعرضة",
                      ]}
                    />
                    <Bar
                      dataKey="value"
                      radius={[4, 4, 0, 0]}
                      maxBarSize={72}
                    >
                      {expiryChartData.map((_: unknown, idx: number) => (
                        <Cell
                          key={idx}
                          fill={BUCKET_COLORS[idx % BUCKET_COLORS.length]}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-800 bg-slate-900/80 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-right">
                <thead className="bg-slate-950/60 border-b border-slate-800 text-xs text-slate-400">
                  <tr>
                    <th className="p-3 font-semibold">الصنف</th>
                    <th className="p-3 font-semibold">التشغيلة</th>
                    <th className="p-3 font-semibold">المستودع</th>
                    <th className="p-3 font-semibold">النطاق</th>
                    <th className="p-3 font-semibold text-center">الكمية</th>
                    <th className="p-3 font-semibold">القيمة المعرضة</th>
                    <th className="p-3 font-semibold text-center">
                      تاريخ الانتهاء
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {(expiryForecastQuery.data?.rows ?? []).map((r: any) => (
                    <tr key={r.stockId} className="hover:bg-slate-800/40">
                      <td className="p-3 font-bold text-slate-100">
                        {r.productName}
                      </td>
                      <td className="p-3 font-mono text-xs text-slate-300">
                        {r.batchNumber}
                      </td>
                      <td className="p-3 text-slate-300">{r.warehouseName}</td>
                      <td className="p-3 text-xs font-bold">
                        {BUCKET_LABELS[r.bucket] ?? r.bucket}
                      </td>
                      <td className="p-3 text-center font-mono whitespace-nowrap">
                        {Number(r.quantity).toFixed(3)}
                      </td>
                      <td className="p-3 font-mono font-bold text-amber-400 whitespace-nowrap">
                        {formatMoney(r.atRiskValueText)}
                      </td>
                      <td className="p-3 text-center font-mono text-xs whitespace-nowrap">
                        {fmtDate(r.expiryDate)}
                      </td>
                    </tr>
                  ))}
                  {!expiryForecastQuery.isLoading &&
                    (expiryForecastQuery.data?.rows?.length ?? 0) === 0 && (
                      <tr>
                        <td
                          colSpan={7}
                          className="p-8 text-center text-slate-400"
                        >
                          لا توجد تشغيلات مقتربة الصلاحية خلال 180 يوماً.
                        </td>
                      </tr>
                    )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: DRUG CONSUMPTION */}
      {activeTab === "drugConsumption" && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 print:grid-cols-4 gap-4 print:gap-2 saraya-print-avoid-break">
            <SarayaKpiCard
              label="عدد الأصناف المصروفة"
              value={consumptionQuery.data?.summary?.distinctDrugsCount ?? 0}
              accent="sky"
              loading={consumptionQuery.isLoading}
            />
            <SarayaKpiCard
              label="إجمالي الوحدات المصروفة"
              value={Number(
                consumptionQuery.data?.summary?.totalDispensedQty ?? 0,
              ).toFixed(3)}
              accent="indigo"
              loading={consumptionQuery.isLoading}
            />
            <SarayaKpiCard
              label="تكلفة الأدوية المصروفة"
              value={formatMoney(
                consumptionQuery.data?.summary?.totalCostValueText ?? "0.000",
              )}
              accent="amber"
              loading={consumptionQuery.isLoading}
            />
            <SarayaKpiCard
              label="إيراد صرف الصيدلية"
              value={formatMoney(
                consumptionQuery.data?.summary?.totalRevenueValueText ?? "0.000",
              )}
              accent="emerald"
              loading={consumptionQuery.isLoading}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="rounded-xl border border-slate-800 bg-slate-900/80 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800 font-bold text-sm text-slate-100">
                أكثر الأدوية استهلاكاً
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-right">
                  <thead className="bg-slate-950/60 border-b border-slate-800 text-xs text-slate-400">
                    <tr>
                      <th className="p-3 font-semibold">الدواء</th>
                      <th className="p-3 font-semibold text-center">الكمية</th>
                      <th className="p-3 font-semibold">التكلفة</th>
                      <th className="p-3 font-semibold">الإيراد</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {(consumptionQuery.data?.topDrugs ?? [])
                      .slice(0, 15)
                      .map((d: any) => (
                        <tr key={d.productId} className="hover:bg-slate-800/40">
                          <td className="p-3 font-bold text-slate-100">
                            {d.name}
                          </td>
                          <td className="p-3 text-center font-mono whitespace-nowrap">
                            {Number(d.totalQty).toFixed(3)}
                          </td>
                          <td className="p-3 font-mono text-amber-400 whitespace-nowrap">
                            {formatMoney(d.costValueText)}
                          </td>
                          <td className="p-3 font-mono text-emerald-400 whitespace-nowrap">
                            {formatMoney(d.revenueValueText)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/80 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800 font-bold text-sm text-slate-100">
                الاستهلاك حسب القسم والطبيب
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-right">
                  <thead className="bg-slate-950/60 border-b border-slate-800 text-xs text-slate-400">
                    <tr>
                      <th className="p-3 font-semibold">القسم / الطبيب</th>
                      <th className="p-3 font-semibold text-center">الكمية</th>
                      <th className="p-3 font-semibold">الإيراد</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {(consumptionQuery.data?.byDepartment ?? []).map(
                      (dept: any, i: number) => (
                        <tr key={`dept-${i}`} className="bg-slate-950/30">
                          <td className="p-3 font-bold text-sky-300">
                            قسم: {dept.departmentName}
                          </td>
                          <td className="p-3 text-center font-mono whitespace-nowrap">
                            {Number(dept.totalQty).toFixed(3)}
                          </td>
                          <td className="p-3 font-mono text-emerald-400 whitespace-nowrap">
                            {formatMoney(dept.revenueValueText)}
                          </td>
                        </tr>
                      ),
                    )}
                    {(consumptionQuery.data?.byDoctor ?? []).map(
                      (doc: any, i: number) => (
                        <tr key={`doc-${i}`} className="hover:bg-slate-800/40">
                          <td className="p-3 text-slate-200">
                            د. {doc.doctorName} ({doc.prescriptionCount} وصفة)
                          </td>
                          <td className="p-3 text-center font-mono whitespace-nowrap">
                            {Number(doc.totalQty).toFixed(3)}
                          </td>
                          <td className="p-3 font-mono text-slate-200 whitespace-nowrap">
                            {formatMoney(doc.revenueValueText)}
                          </td>
                        </tr>
                      ),
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 6: COUNT VARIANCES */}
      {activeTab === "countVariances" && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 print:grid-cols-4 gap-4 print:gap-2 saraya-print-avoid-break">
            <SarayaKpiCard
              label="عمليات الجرد المرحلة"
              value={variancesQuery.data?.summary?.postedCountsCount ?? 0}
              accent="sky"
              loading={variancesQuery.isLoading}
            />
            <SarayaKpiCard
              label="إجمالي الفائض الجردي"
              value={formatMoney(
                variancesQuery.data?.summary?.totalSurplusValueText ?? "0.000",
              )}
              accent="emerald"
              loading={variancesQuery.isLoading}
            />
            <SarayaKpiCard
              label="إجمالي العجز الجردي"
              value={formatMoney(
                variancesQuery.data?.summary?.totalShortageValueText ?? "0.000",
              )}
              accent="rose"
              loading={variancesQuery.isLoading}
            />
            <SarayaKpiCard
              label="صافي التسويات اليدوية"
              value={formatMoney(
                variancesQuery.data?.summary?.manualAdjustmentNetValueText ??
                  "0.000",
              )}
              subtext={`${
                variancesQuery.data?.summary?.manualAdjustmentsCount ?? 0
              } تسوية يدوية`}
              accent="amber"
              loading={variancesQuery.isLoading}
            />
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/80 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 font-bold text-sm text-slate-100">
              محاضر الجرد المعتمدة وفروقاتها
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-right">
                <thead className="bg-slate-950/60 border-b border-slate-800 text-xs text-slate-400">
                  <tr>
                    <th className="p-3 font-semibold">#</th>
                    <th className="p-3 font-semibold">التاريخ</th>
                    <th className="p-3 font-semibold">المستودع</th>
                    <th className="p-3 font-semibold text-center">
                      بنود الفروقات
                    </th>
                    <th className="p-3 font-semibold">الفائض</th>
                    <th className="p-3 font-semibold">العجز</th>
                    <th className="p-3 font-semibold">الصافي</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {(variancesQuery.data?.counts ?? []).map((c: any) => (
                    <tr key={c.id} className="hover:bg-slate-800/40">
                      <td className="p-3 font-mono font-bold text-sky-400">
                        #{c.id}
                      </td>
                      <td className="p-3 font-mono text-xs text-slate-300">
                        {fmtDate(c.date)}
                      </td>
                      <td className="p-3 text-slate-200">{c.warehouseName}</td>
                      <td className="p-3 text-center font-mono">
                        {c.varianceLinesCount} / {c.totalLines}
                      </td>
                      <td className="p-3 font-mono text-emerald-400 whitespace-nowrap">
                        {formatMoney(c.surplusValueText)}
                      </td>
                      <td className="p-3 font-mono text-rose-400 whitespace-nowrap">
                        {formatMoney(c.shortageValueText)}
                      </td>
                      <td className="p-3 font-mono font-bold text-slate-100 whitespace-nowrap">
                        {formatMoney(c.netVarianceText)}
                      </td>
                    </tr>
                  ))}
                  {!variancesQuery.isLoading &&
                    (variancesQuery.data?.counts?.length ?? 0) === 0 && (
                      <tr>
                        <td
                          colSpan={7}
                          className="p-8 text-center text-slate-400"
                        >
                          لا توجد محاضر جرد مرحّلة خلال هذه الفترة.
                        </td>
                      </tr>
                    )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      <SarayaReportPrintFooter />
    </div>
  );
}
