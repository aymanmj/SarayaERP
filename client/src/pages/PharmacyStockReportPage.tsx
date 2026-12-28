import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Activity,
  ClipboardList,
  Download,
  Printer,
  RefreshCcw,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { apiClient } from "../api/apiClient";
import { DatePicker } from "@/components/ui/date-picker";
import {
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "@/components/ui/SarayaPrimitives";
import {
  SarayaReportPrintFooter,
  SarayaReportPrintHeader,
} from "@/components/print/SarayaReportPrintChrome";
import { Money, formatMoney } from "@/utils/money";

type StockTxnType = "IN" | "OUT" | "ADJUST";
type StockTxnFilterType = "ALL" | StockTxnType;
type ReportScope = "PHARMACY" | "ALL";

type ProductOption = {
  id: number;
  name: string;
  code: string | null;
  strength: string | null;
  form: string | null;
};

type StockTxnRow = {
  id: number;
  createdAt: string;
  type: StockTxnType;
  quantity: number;
  signedQuantity?: number;
  unitCost: number;
  totalCost: number;
  totalCostText?: string;
  batchNumber?: string | null;
  warehouse?: { id: number; name: string } | null;
  drug: {
    id: number;
    code: string | null;
    name: string;
    strength: string | null;
    form: string | null;
  };
  createdBy: {
    id: number;
    fullName: string;
  };
  dispenseRecordId: number | null;
};

function formatDateTime(dt: string, isRtl: boolean) {
  const d = new Date(dt);
  return d.toLocaleString(isRtl ? "ar-LY-u-nu-latn" : "en-US");
}

function csvCell(v: unknown): string {
  return `"${String(v ?? "").replace(/"/g, '""')}"`;
}

export default function PharmacyStockReportPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language !== "en";

  const [txns, setTxns] = useState<StockTxnRow[]>([]);
  const [loading, setLoading] = useState(false);

  const [products, setProducts] = useState<ProductOption[]>([]);
  const [searchProduct, setSearchProduct] = useState("");

  const [fromDate, setFromDate] = useState<string>("");
  const [toDate, setToDate] = useState<string>("");
  const [selectedProductId, setSelectedProductId] = useState<number | null>(
    null,
  );
  const [typeFilter, setTypeFilter] = useState<StockTxnFilterType>("ALL");
  const [scope, setScope] = useState<ReportScope>("PHARMACY");

  async function loadProducts() {
    try {
      const res = await apiClient.get<ProductOption[]>("/pharmacy/stock", {
        params: searchProduct.trim() ? { q: searchProduct.trim() } : undefined,
      });
      setProducts(
        res.data.map((d) => ({
          id: d.id,
          name: d.name,
          code: d.code,
          strength: d.strength,
          form: d.form,
        })),
      );
    } catch (err) {
      console.error(err);
      toast.error(
        t(
          "inventory.pharmacyStockReport.toast.productsLoadError",
          "حدث خطأ أثناء جلب قائمة المنتجات.",
        ),
      );
    }
  }

  async function loadReport(
    overrideScope: ReportScope = scope,
    overrideFrom: string = fromDate,
    overrideTo: string = toDate,
  ) {
    try {
      setLoading(true);
      const params: Record<string, string | number> = { scope: overrideScope };
      if (overrideFrom) params.from = overrideFrom;
      if (overrideTo) params.to = overrideTo;
      if (selectedProductId) params.drugItemId = selectedProductId;
      if (typeFilter !== "ALL") params.type = typeFilter;

      const res = await apiClient.get<StockTxnRow[]>(
        "/pharmacy/stock/transactions",
        { params },
      );
      setTxns(res.data);
    } catch (err: any) {
      console.error(err);
      const msg =
        err?.response?.data?.message ??
        t(
          "inventory.pharmacyStockReport.toast.reportLoadError",
          "حدث خطأ أثناء جلب تقرير حركات المخزون.",
        );
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const today = new Date();
    const isoToday = today.toISOString().slice(0, 10);
    const d2 = new Date();
    d2.setDate(d2.getDate() - 7);
    const isoFrom = d2.toISOString().slice(0, 10);
    setFromDate(isoFrom);
    setToDate(isoToday);

    void loadProducts();
    void loadReport("PHARMACY", isoFrom, isoToday);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const summary = useMemo(() => {
    let totalInDec = Money.decimal(0);
    let totalOutDec = Money.decimal(0);
    let totalAdjustDec = Money.decimal(0);
    let netQtyDec = Money.decimal(0);
    const costInVals: string[] = [];
    const costOutVals: string[] = [];

    for (const row of txns) {
      const rawQty = Money.decimal(row.quantity);
      const signed =
        row.signedQuantity !== undefined
          ? Money.decimal(row.signedQuantity)
          : row.type === "OUT"
            ? rawQty.abs().negated()
            : row.type === "IN"
              ? rawQty.abs()
              : rawQty;

      netQtyDec = netQtyDec.plus(signed);
      const costStr = row.totalCostText ?? Money.toFixed(row.totalCost, 3);

      if (row.type === "IN") {
        totalInDec = totalInDec.plus(rawQty.abs());
        costInVals.push(costStr);
      } else if (row.type === "OUT") {
        totalOutDec = totalOutDec.plus(rawQty.abs());
        costOutVals.push(costStr);
      } else {
        totalAdjustDec = totalAdjustDec.plus(rawQty);
      }
    }

    return {
      totalInQty: Number(Money.toFixed(totalInDec, 3)),
      totalOutQty: Number(Money.toFixed(totalOutDec, 3)),
      totalAdjustQty: Number(Money.toFixed(totalAdjustDec, 3)),
      netQty: Number(Money.toFixed(netQtyDec, 3)),
      totalCostInText: Money.toFixed(Money.sumPosted(...costInVals), 3),
      totalCostOutText: Money.toFixed(Money.sumPosted(...costOutVals), 3),
    };
  }, [txns]);

  function exportCsv() {
    const headers = [
      "التاريخ",
      "المخزن",
      "النوع",
      "الدواء",
      "الكمية الموقعة",
      "التكلفة الإجمالية (LYD)",
      "التشغيلة",
      "المسؤول",
      "المصدر",
    ];
    const rows = txns.map((r) => [
      formatDateTime(r.createdAt, isRtl),
      r.warehouse?.name ?? "—",
      r.type,
      r.drug.name,
      (
        r.signedQuantity ??
        (r.type === "OUT" ? -Math.abs(r.quantity) : r.quantity)
      ).toFixed(3),
      r.totalCostText ?? Money.toFixed(r.totalCost, 3),
      r.batchNumber ?? "—",
      r.createdBy?.fullName ?? "—",
      r.dispenseRecordId ? "وصفة طبية" : "حركة يدوية / مخزنية",
    ]);
    const csv =
      "\uFEFF" +
      [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `saraya-pharmacy-movements-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div
      className="saraya-report-printable p-4 md:p-6 space-y-5 h-full overflow-y-auto text-slate-100 print:bg-white print:text-black"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <SarayaReportPrintHeader
        title={t(
          "inventory.pharmacyStockReport.title",
          "تقرير حركات مخزون الصيدلية",
        )}
        subtitle={t(
          "inventory.pharmacyStockReport.subtitle",
          "عرض وتحليل حركات توريد وصرف وتسويات الأدوية.",
        )}
        metaItems={[
          {
            label: "النطاق",
            value:
              scope === "PHARMACY"
                ? "مخزن الصيدلية المعتمد فقط"
                : "جميع مخازن المستشفى (للأدوية)",
          },
          {
            label: "نوع الحركة",
            value: typeFilter === "ALL" ? "الكل" : typeFilter,
          },
          ...(fromDate || toDate
            ? [
                {
                  label: "الفترة",
                  value: `${fromDate || "البداية"} إلى ${toDate || "اليوم"}`,
                },
              ]
            : []),
        ]}
      />

      <div className="print:hidden">
        <SarayaPageHeader
          icon={<ClipboardList className="w-5 h-5" />}
          title={t(
            "inventory.pharmacyStockReport.title",
            "تقرير حركات مخزون الصيدلية",
          )}
          subtitle={t(
            "inventory.pharmacyStockReport.subtitle",
            "عرض وتحليل حركات توريد وصرف وتسويات الأدوية مقيدة بمخزن الصيدلية أو عبر كل المستودعات.",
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

      {/* Filters */}
      <div className="print:hidden rounded-xl bg-slate-900/80 border border-slate-800 p-4 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
          <div className="space-y-1">
            <label className="block text-xs font-semibold text-slate-400">
              {t("inventory.pharmacyStockReport.filters.from", "من تاريخ")}
            </label>
            <DatePicker
              date={fromDate ? new Date(fromDate) : undefined}
              onChange={(d) =>
                setFromDate(d ? d.toISOString().slice(0, 10) : "")
              }
              className="bg-slate-950 border-slate-700 h-9 text-sm text-slate-100"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-xs font-semibold text-slate-400">
              {t("inventory.pharmacyStockReport.filters.to", "إلى تاريخ")}
            </label>
            <DatePicker
              date={toDate ? new Date(toDate) : undefined}
              onChange={(d) => setToDate(d ? d.toISOString().slice(0, 10) : "")}
              className="bg-slate-950 border-slate-700 h-9 text-sm text-slate-100"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-xs font-semibold text-slate-400">
              نطاق المستودع
            </label>
            <select
              aria-label="نطاق المستودع"
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-sm text-slate-100"
              value={scope}
              onChange={(e) => {
                const next = e.target.value as ReportScope;
                setScope(next);
                void loadReport(next);
              }}
            >
              <option value="PHARMACY">مخزن الصيدلية المعتمد فقط</option>
              <option value="ALL">جميع مخازن المستشفى (للأدوية)</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-xs font-semibold text-slate-400">
              {t("inventory.pharmacyStockReport.filters.type", "نوع الحركة")}
            </label>
            <select
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-sm text-slate-100"
              value={typeFilter}
              onChange={(e) =>
                setTypeFilter(e.target.value as StockTxnFilterType)
              }
            >
              <option value="ALL">
                {t("inventory.pharmacyStockReport.filters.typeAll", "الكل")}
              </option>
              <option value="IN">
                {t("inventory.pharmacyStockReport.filters.typeIn", "توريد (IN)")}
              </option>
              <option value="OUT">
                {t("inventory.pharmacyStockReport.filters.typeOut", "صرف (OUT)")}
              </option>
              <option value="ADJUST">
                {t(
                  "inventory.pharmacyStockReport.filters.typeAdjust",
                  "تسوية (ADJUST)",
                )}
              </option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-xs font-semibold text-slate-400">
              {t(
                "inventory.pharmacyStockReport.filters.product",
                "دواء محدد (اختياري)",
              )}
            </label>
            <select
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-sm text-slate-100"
              value={selectedProductId ?? ""}
              onChange={(e) =>
                setSelectedProductId(
                  e.target.value ? Number(e.target.value) : null,
                )
              }
            >
              <option value="">
                {t(
                  "inventory.pharmacyStockReport.filters.allProducts",
                  "كل الأدوية",
                )}
              </option>
              {products.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.strength ? ` (${d.strength})` : ""}{" "}
                  {d.code ? ` - [${d.code}]` : ""}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end pt-2 border-t border-slate-800/70">
          <div className="space-y-1 md:col-span-2">
            <label className="block text-xs font-semibold text-slate-400">
              {t(
                "inventory.pharmacyStockReport.filters.searchProduct",
                "تصفية قائمة الأدوية",
              )}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100"
                placeholder="اكتب جزءاً من اسم الدواء..."
                value={searchProduct}
                onChange={(e) => setSearchProduct(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void loadProducts();
                }}
              />
              <button
                type="button"
                onClick={() => void loadProducts()}
                className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 border border-slate-700"
              >
                تحديث القائمة
              </button>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void loadReport()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs md:text-sm text-slate-50 disabled:opacity-60 font-bold"
            >
              <RefreshCcw
                className={`w-4 h-4 ${loading ? "animate-spin" : ""}`}
              />
              {loading ? "جارِ تحميل التقرير..." : "عرض التقرير"}
            </button>
          </div>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 print:grid-cols-4 gap-4 print:gap-2 saraya-print-avoid-break">
        <SarayaKpiCard
          label="إجمالي الوارد (IN)"
          value={summary.totalInQty.toFixed(3)}
          subtext={`التكلفة: ${formatMoney(summary.totalCostInText)}`}
          accent="emerald"
          icon={<TrendingUp className="w-5 h-5" />}
          loading={loading}
        />
        <SarayaKpiCard
          label="إجمالي الصرف (OUT)"
          value={summary.totalOutQty.toFixed(3)}
          subtext={`التكلفة: ${formatMoney(summary.totalCostOutText)}`}
          accent="rose"
          icon={<TrendingDown className="w-5 h-5" />}
          loading={loading}
        />
        <SarayaKpiCard
          label="صافي التسويات (ADJUST)"
          value={summary.totalAdjustQty.toFixed(3)}
          subtext="تعديلات الجرد والتسويات"
          accent="sky"
          icon={<Activity className="w-5 h-5" />}
          loading={loading}
        />
        <SarayaKpiCard
          label="صافي التغير في الكمية"
          value={summary.netQty.toFixed(3)}
          subtext={`${txns.length} حركة مسجلة`}
          accent={summary.netQty < 0 ? "amber" : "teal"}
          icon={<ClipboardList className="w-5 h-5" />}
          loading={loading}
        />
      </div>

      {/* Table */}
      <div className="rounded-xl bg-slate-900/80 border border-slate-800 overflow-hidden shadow-sm">
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
          <h2 className="font-bold text-sm text-slate-100">
            {t(
              "inventory.pharmacyStockReport.tableTitle",
              "سجل حركات مخزون الأدوية",
            )}
          </h2>
          <span className="text-xs text-slate-400">
            عدد الحركات: {txns.length}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table
            className={`min-w-full text-sm ${isRtl ? "text-right" : "text-left"}`}
          >
            <thead className="bg-slate-950/60 border-b border-slate-800 text-xs text-slate-400">
              <tr>
                <th className="px-4 py-3 font-semibold">التاريخ / الوقت</th>
                <th className="px-4 py-3 font-semibold">المخزن</th>
                <th className="px-4 py-3 font-semibold">النوع</th>
                <th className="px-4 py-3 font-semibold">الدواء</th>
                <th className="px-4 py-3 font-semibold text-center">الكمية</th>
                <th className="px-4 py-3 font-semibold">تكلفة الوحدة</th>
                <th className="px-4 py-3 font-semibold">إجمالي التكلفة</th>
                <th className="px-4 py-3 font-semibold">المسؤول / المصدر</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {txns.map((tRow) => {
                const signed =
                  tRow.signedQuantity ??
                  (tRow.type === "OUT"
                    ? -Math.abs(tRow.quantity)
                    : tRow.type === "IN"
                      ? Math.abs(tRow.quantity)
                      : tRow.quantity);

                const typeBadge =
                  tRow.type === "IN"
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                    : tRow.type === "OUT"
                      ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                      : "bg-sky-500/15 text-sky-300 border-sky-500/30";

                return (
                  <tr
                    key={tRow.id}
                    className="hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="px-4 py-2.5 text-xs text-slate-300 font-mono whitespace-nowrap">
                      {formatDateTime(tRow.createdAt, isRtl)}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-300">
                      {tRow.warehouse?.name ?? "—"}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${typeBadge}`}
                      >
                        {tRow.type}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-slate-100">
                      {tRow.drug.name}
                      {tRow.drug.code && (
                        <SarayaLtrBadge className="text-[11px] text-slate-400 mr-1.5">
                          [{tRow.drug.code}]
                        </SarayaLtrBadge>
                      )}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-center font-mono font-bold whitespace-nowrap ${
                        signed < 0 ? "text-rose-400" : "text-emerald-400"
                      }`}
                    >
                      {signed > 0
                        ? `+${signed.toFixed(3)}`
                        : signed.toFixed(3)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-300 whitespace-nowrap">
                      {Money.toUnitDbString(tRow.unitCost ?? 0)}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-bold text-slate-100 whitespace-nowrap">
                      {formatMoney(tRow.totalCostText ?? tRow.totalCost)}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-300">
                      <div>{tRow.createdBy?.fullName ?? "—"}</div>
                      <div className="text-[11px] text-slate-400">
                        {tRow.dispenseRecordId ? "وصفة طبية" : "حركة مخزنية / يدوية"}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {txns.length === 0 && !loading && (
                <tr>
                  <td
                    colSpan={8}
                    className="px-4 py-10 text-center text-slate-400"
                  >
                    لا توجد حركات مخزون ضمن نطاق الفلاتر المحدد.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <SarayaReportPrintFooter />
    </div>
  );
}
