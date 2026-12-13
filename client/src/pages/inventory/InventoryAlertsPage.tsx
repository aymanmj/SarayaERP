import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { isAxiosError } from "axios";
import {
  AlertTriangle,
  ArrowLeftRight,
  Clock,
  Download,
  Lock,
  RefreshCcw,
  Search,
  ShieldAlert,
  ShoppingCart,
  XCircle,
} from "lucide-react";
import {
  inventoryApi,
  type ExpiredAlertItem,
  type ExpiringSoonAlertItem,
  type LowStockAlertItem,
  type RestrictedAlertItem,
} from "../../api/inventoryApi";
import {
  SarayaFilterSelect,
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "../../components/ui/SarayaPrimitives";
import { formatMoney } from "../../utils/money";
import { useAuth } from "@/hooks/useAuth";

type AlertTab = "lowStock" | "expiringSoon" | "expired" | "restricted";
type ProductTypeFilter = "ALL" | "DRUG" | "SUPPLY" | "LAB_REAGENT";

function csvCell(value: unknown): string {
  const s = String(value ?? "");
  return `"${s.replace(/"/g, '""')}"`;
}

export function InventoryAlertsPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, hasPermission } = useAuth();

  const canManageInventory =
    hasPermission("inventory:manage") ||
    user?.permissions?.includes("ADMIN_FULL_ACCESS") === true;

  const [activeTab, setActiveTab] = useState<AlertTab>("lowStock");
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>("");
  const [expiryDays, setExpiryDays] = useState<number>(90);
  const [productType, setProductType] = useState<ProductTypeFilter>("ALL");
  const [search, setSearch] = useState<string>("");

  const [quarantineTarget, setQuarantineTarget] = useState<{
    stockId: number;
    productName: string;
    batchNumber: string | null;
    warehouseName: string;
  } | null>(null);
  const [quarantineReason, setQuarantineReason] = useState<string>("");
  const [quarantineBusy, setQuarantineBusy] = useState<boolean>(false);

  const warehouseNum = selectedWarehouseId
    ? Number(selectedWarehouseId)
    : undefined;

  const { data: warehouses = [] } = useQuery<{ id: number; name: string }[]>({
    queryKey: ["inventory-warehouses", user?.hospitalId],
    queryFn: () => inventoryApi.getWarehouses(),
  });

  const {
    data: alerts,
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: [
      "stock-alerts",
      warehouseNum ?? "all",
      expiryDays,
      productType,
    ],
    queryFn: () =>
      inventoryApi.getStockAlerts({
        warehouseId: warehouseNum,
        expiryDays,
        productType,
      }),
    refetchInterval: 30000,
  });

  const q = search.trim().toLowerCase();

  const lowStock = useMemo(() => {
    const rows = alerts?.lowStock ?? [];
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.productName.toLowerCase().includes(q) ||
        (r.productCode ?? "").toLowerCase().includes(q) ||
        r.warehouseName.toLowerCase().includes(q),
    );
  }, [alerts?.lowStock, q]);

  const expiringSoon = useMemo(() => {
    const rows = alerts?.expiringSoon ?? [];
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.productName.toLowerCase().includes(q) ||
        (r.productCode ?? "").toLowerCase().includes(q) ||
        (r.batchNumber ?? "").toLowerCase().includes(q) ||
        r.warehouseName.toLowerCase().includes(q),
    );
  }, [alerts?.expiringSoon, q]);

  const expired = useMemo(() => {
    const rows = alerts?.expired ?? [];
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.productName.toLowerCase().includes(q) ||
        (r.productCode ?? "").toLowerCase().includes(q) ||
        (r.batchNumber ?? "").toLowerCase().includes(q) ||
        r.warehouseName.toLowerCase().includes(q),
    );
  }, [alerts?.expired, q]);

  const restricted = useMemo(() => {
    const rows = alerts?.restricted ?? [];
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.productName.toLowerCase().includes(q) ||
        (r.productCode ?? "").toLowerCase().includes(q) ||
        (r.batchNumber ?? "").toLowerCase().includes(q) ||
        r.warehouseName.toLowerCase().includes(q),
    );
  }, [alerts?.restricted, q]);

  const summary = alerts?.summary;

  const formatDate = (iso: string | null | undefined) => {
    if (!iso) return "—";
    return new Date(iso).toLocaleDateString(
      isRtl ? "ar-LY-u-nu-latn" : "en-US",
    );
  };

  async function handleQuarantineConfirm() {
    if (!quarantineTarget || quarantineReason.trim().length < 5 || quarantineBusy) {
      return;
    }
    setQuarantineBusy(true);
    try {
      await inventoryApi.changeBatchRestriction(
        quarantineTarget.stockId,
        "QUARANTINED",
        quarantineReason.trim(),
      );
      toast.success("تم حجر التشغيلة ومنع صرفها بنجاح.");
      setQuarantineTarget(null);
      setQuarantineReason("");
      await queryClient.invalidateQueries({ queryKey: ["stock-alerts"] });
      await queryClient.invalidateQueries({ queryKey: ["inventoryStats"] });
    } catch (err: unknown) {
      const msg = isAxiosError<{ message?: string | string[] }>(err)
        ? err.response?.data?.message
        : undefined;
      toast.error(
        Array.isArray(msg) ? msg.join("، ") : msg || "تعذر تنفيذ حجر التشغيلة.",
      );
    } finally {
      setQuarantineBusy(false);
    }
  }

  function exportActiveTabCsv() {
    let headers: string[] = [];
    let rows: unknown[][] = [];

    if (activeTab === "lowStock") {
      headers = [
        "الصنف",
        "الكود",
        "المستودع",
        "الرصيد المتاح",
        "حد الطلب",
        "رصيد باقي المخازن",
        "الخطورة",
        "الإجراء المقترح",
      ];
      rows = lowStock.map((r: LowStockAlertItem) => [
        r.productName,
        r.productCode ?? "",
        r.warehouseName,
        r.currentStock.toFixed(3),
        r.minStock.toFixed(3),
        r.otherWarehousesStock.toFixed(3),
        r.severity,
        r.suggestedAction,
      ]);
    } else if (activeTab === "expiringSoon") {
      headers = [
        "الصنف",
        "التشغيلة",
        "المستودع",
        "الكمية",
        "القيمة المعرضة للخطر (LYD)",
        "تاريخ الانتهاء",
        "الأيام المتبقية",
      ];
      rows = expiringSoon.map((r: ExpiringSoonAlertItem) => [
        r.productName,
        r.batchNumber ?? "GENERAL",
        r.warehouseName,
        r.quantity.toFixed(3),
        r.atRiskValueText,
        formatDate(r.expiryDate),
        r.daysRemaining,
      ]);
    } else if (activeTab === "expired") {
      headers = [
        "الصنف",
        "التشغيلة",
        "المستودع",
        "الكمية",
        "قيمة الخسارة (LYD)",
        "تاريخ الانتهاء",
        "الحالة",
      ];
      rows = expired.map((r: ExpiredAlertItem) => [
        r.productName,
        r.batchNumber ?? "GENERAL",
        r.warehouseName,
        r.quantity.toFixed(3),
        r.atRiskValueText,
        formatDate(r.expiryDate),
        r.restrictionStatus ?? "غير محجورة",
      ]);
    } else {
      headers = [
        "الصنف",
        "التشغيلة",
        "المستودع",
        "الكمية",
        "القيمة (LYD)",
        "الحالة",
        "السبب",
      ];
      rows = restricted.map((r: RestrictedAlertItem) => [
        r.productName,
        r.batchNumber ?? "GENERAL",
        r.warehouseName,
        r.quantity.toFixed(3),
        r.atRiskValueText,
        r.restrictionStatus,
        r.restrictionReason,
      ]);
    }

    const csv =
      "\uFEFF" +
      [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `saraya-inventory-alerts-${activeTab}-${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const tabClass = (tab: AlertTab) =>
    `px-3.5 py-2 text-xs md:text-sm font-semibold rounded-lg transition-all ${
      activeTab === tab
        ? "bg-sky-600 text-slate-50 shadow-sm"
        : "text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 border border-slate-800"
    }`;

  return (
    <div
      className="space-y-5 p-4 md:p-6 h-full overflow-y-auto text-slate-100"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <SarayaPageHeader
        icon={<AlertTriangle className="w-5 h-5" />}
        title={t("inventory.alerts.title", "مركز تنبيهات المخزون والنواقص")}
        subtitle={t(
          "inventory.alerts.subtitle",
          "مراقبة موحّدة للنفاد على مستوى كل مخزن، القيم المالية المعرضة لانتهاء الصلاحية، والتشغيلات المحجورة أو المسحوبة مع إجراءات فورية.",
        )}
        actions={
          <>
            <button
              type="button"
              onClick={exportActiveTabCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 bg-slate-950/60 hover:bg-slate-800 text-xs font-semibold text-slate-200 transition-colors"
            >
              <Download className="w-4 h-4 text-emerald-400" />
              تصدير CSV
            </button>
            <button
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-bold text-slate-50 disabled:opacity-60 transition-colors"
            >
              <RefreshCcw
                className={`w-4 h-4 ${isFetching ? "animate-spin" : ""}`}
              />
              تحديث
            </button>
          </>
        }
      />

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <SarayaKpiCard
          label="نواقص ونفاد المخزون"
          value={summary?.lowStockCount ?? lowStock.length}
          subtext={`منها ${summary?.outOfStockCount ?? 0} صنف نافد كلياً`}
          accent={(summary?.outOfStockCount ?? 0) > 0 ? "rose" : "amber"}
          icon={<AlertTriangle className="w-5 h-5" />}
          loading={isLoading}
        />
        <SarayaKpiCard
          label={`قريبة الانتهاء (${expiryDays} يوم)`}
          value={summary?.expiringSoonCount ?? expiringSoon.length}
          subtext={`قيمة معرضة: ${formatMoney(summary?.expiringValueText ?? "0.000")}`}
          accent="sky"
          icon={<Clock className="w-5 h-5" />}
          loading={isLoading}
        />
        <SarayaKpiCard
          label="تشغيلات منتهية الصلاحية"
          value={summary?.expiredCount ?? expired.length}
          subtext={`قيمة خسارة: ${formatMoney(summary?.expiredValueText ?? "0.000")}`}
          accent="rose"
          icon={<XCircle className="w-5 h-5" />}
          loading={isLoading}
        />
        <SarayaKpiCard
          label="محجورة ومسحوبة"
          value={summary?.restrictedCount ?? restricted.length}
          subtext={`إجمالي المعرض للخطر: ${formatMoney(summary?.totalAtRiskValueText ?? "0.000")}`}
          accent="purple"
          icon={<ShieldAlert className="w-5 h-5" />}
          loading={isLoading}
        />
      </div>

      {/* Filter Toolbar */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
        <div className="md:col-span-3">
          <SarayaFilterSelect
            value={selectedWarehouseId}
            onChange={setSelectedWarehouseId}
            placeholder="كل المستودعات"
            allLabel="كل المستودعات"
            options={warehouses.map((w) => ({
              value: String(w.id),
              label: w.name,
            }))}
          />
        </div>

        <div className="md:col-span-3 flex items-center gap-1.5 flex-wrap">
          <span className="text-xs text-slate-400 font-medium">نافذة الصلاحية:</span>
          {[30, 60, 90, 180].map((days) => (
            <button
              key={days}
              type="button"
              onClick={() => setExpiryDays(days)}
              className={`px-2.5 py-1 rounded-md text-xs font-mono font-bold transition-colors ${
                expiryDays === days
                  ? "bg-sky-600 text-slate-50"
                  : "bg-slate-950 border border-slate-800 text-slate-400 hover:text-slate-100"
              }`}
            >
              {days} يوم
            </button>
          ))}
        </div>

        <div className="md:col-span-3">
          <select
            aria-label="نوع الصنف"
            value={productType}
            onChange={(e) => setProductType(e.target.value as ProductTypeFilter)}
            className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs md:text-sm text-slate-100 focus:outline-none focus:border-sky-500"
          >
            <option value="ALL">كل أنواع الأصناف</option>
            <option value="DRUG">الأدوية (DRUG)</option>
            <option value="SUPPLY">المستلزمات الطبية (SUPPLY)</option>
            <option value="LAB_REAGENT">الكواشف المخبرية (LAB_REAGENT)</option>
          </select>
        </div>

        <div className="md:col-span-3 relative">
          <Search className="w-4 h-4 text-slate-400 absolute top-2.5 right-3 pointer-events-none" />
          <input
            type="text"
            placeholder="بحث بالصنف أو التشغيلة أو المخزن..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pr-9 pl-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs md:text-sm text-slate-100 focus:outline-none focus:border-sky-500"
          />
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setActiveTab("lowStock")}
          className={tabClass("lowStock")}
        >
          {t("inventory.alerts.lowStockTab", "نواقص ونفاد المخزون ({{count}})", {
            count: lowStock.length,
          })}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("expiringSoon")}
          className={tabClass("expiringSoon")}
        >
          {t(
            "inventory.alerts.expiringSoonTab",
            "صلاحيات تقترب على الانتهاء ({{count}})",
            { count: expiringSoon.length },
          )}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("expired")}
          className={tabClass("expired")}
        >
          {t("inventory.alerts.expiredTab", "مواد منتهية الصلاحية ({{count}})", {
            count: expired.length,
          })}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("restricted")}
          className={tabClass("restricted")}
        >
          تشغيلات محجورة ومسحوبة ({restricted.length})
        </button>
      </div>

      {/* Content Table */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl overflow-hidden shadow-sm">
        {isLoading ? (
          <div className="p-12 text-center text-slate-400 text-sm">
            {t(
              "inventory.alerts.loading",
              "جاري تحميل التنبيهات من قاعدة البيانات...",
            )}
          </div>
        ) : error ? (
          <div className="p-12 text-center text-rose-400 text-sm">
            {t("inventory.alerts.error", "حدث خطأ أثناء جلب التنبيهات.")}
          </div>
        ) : (
          <div className="overflow-x-auto">
            {activeTab === "lowStock" && (
              <table
                className={`w-full text-sm ${isRtl ? "text-right" : "text-left"}`}
              >
                <thead className="border-b border-slate-800 text-xs text-slate-400 bg-slate-950/60">
                  <tr>
                    <th className="py-3 px-4 font-semibold">الصنف</th>
                    <th className="py-3 px-4 font-semibold">المستودع</th>
                    <th className="py-3 px-4 font-semibold text-center">
                      الرصيد القابل للصرف
                    </th>
                    <th className="py-3 px-4 font-semibold text-center">
                      حد الطلب (Min)
                    </th>
                    <th className="py-3 px-4 font-semibold text-center">
                      متاح بباقي المخازن
                    </th>
                    <th className="py-3 px-4 font-semibold">الخطورة والتشخيص</th>
                    <th className="py-3 px-4 font-semibold">إجراء فوري</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {lowStock.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="py-12 text-center text-slate-400"
                      >
                        {t(
                          "inventory.alerts.noLowStock",
                          "لا توجد أصناف تحت حد الطلب أو نافدة ضمن النطاق المحدد.",
                        )}
                      </td>
                    </tr>
                  ) : (
                    lowStock.map((item) => (
                      <tr
                        key={`${item.warehouseId}-${item.productId}`}
                        className="hover:bg-slate-800/40"
                      >
                        <td className="py-3 px-4">
                          <div className="font-bold text-slate-100">
                            {item.productName}
                          </div>
                          {item.productCode && (
                            <SarayaLtrBadge className="text-[11px] text-slate-400">
                              {item.productCode}
                            </SarayaLtrBadge>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-300">
                          {item.warehouseName}
                        </td>
                        <td className="py-3 px-4 text-center font-mono font-bold text-rose-400 tabular-nums">
                          {item.currentStock.toFixed(3)}
                        </td>
                        <td className="py-3 px-4 text-center font-mono text-slate-300 tabular-nums">
                          {item.minStock.toFixed(3)}
                        </td>
                        <td className="py-3 px-4 text-center font-mono font-semibold text-sky-400 tabular-nums">
                          {item.otherWarehousesStock.toFixed(3)}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full border mb-1 ${
                              item.severity === "OUT_OF_STOCK"
                                ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                                : "bg-amber-500/15 text-amber-300 border-amber-500/30"
                            }`}
                          >
                            {item.severity === "OUT_OF_STOCK"
                              ? "نفد كلياً"
                              : "تحت حد الطلب"}
                          </span>
                          <div className="text-xs text-slate-400">
                            {item.message}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          {item.suggestedAction === "MATERIAL_REQUEST" ? (
                            <button
                              type="button"
                              onClick={() =>
                                navigate(
                                  `/inventory/material-requests/new?productId=${item.productId}&warehouseId=${item.warehouseId}`,
                                )
                              }
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-xs font-bold text-amber-300 transition-colors"
                            >
                              <ArrowLeftRight className="w-3.5 h-3.5" />
                              طلب تموين داخلي
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                navigate(
                                  `/inventory/procurement/pr/new?productId=${item.productId}`,
                                )
                              }
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-xs font-bold text-sky-300 transition-colors"
                            >
                              <ShoppingCart className="w-3.5 h-3.5" />
                              طلب شراء
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {activeTab === "expiringSoon" && (
              <table
                className={`w-full text-sm ${isRtl ? "text-right" : "text-left"}`}
              >
                <thead className="border-b border-slate-800 text-xs text-slate-400 bg-slate-950/60">
                  <tr>
                    <th className="py-3 px-4 font-semibold">الصنف</th>
                    <th className="py-3 px-4 font-semibold">التشغيلة</th>
                    <th className="py-3 px-4 font-semibold">المستودع</th>
                    <th className="py-3 px-4 font-semibold text-center">الكمية</th>
                    <th className="py-3 px-4 font-semibold">القيمة المعرضة للخطر</th>
                    <th className="py-3 px-4 font-semibold text-center">
                      تاريخ الانتهاء
                    </th>
                    <th className="py-3 px-4 font-semibold">الأيام المتبقية</th>
                    <th className="py-3 px-4 font-semibold">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {expiringSoon.length === 0 ? (
                    <tr>
                      <td
                        colSpan={8}
                        className="py-12 text-center text-slate-400"
                      >
                        لا توجد تشغيلات تقترب صلاحيتها على الانتهاء خلال{" "}
                        {expiryDays} يوماً.
                      </td>
                    </tr>
                  ) : (
                    expiringSoon.map((item) => (
                      <tr key={item.stockId} className="hover:bg-slate-800/40">
                        <td className="py-3 px-4 font-bold text-slate-100">
                          {item.productName}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-300">
                          {item.batchNumber || "GENERAL"}
                        </td>
                        <td className="py-3 px-4 text-slate-300">
                          {item.warehouseName}
                        </td>
                        <td className="py-3 px-4 text-center font-mono text-slate-200 tabular-nums">
                          {item.quantity.toFixed(3)}
                        </td>
                        <td className="py-3 px-4 font-mono font-bold text-amber-400 tabular-nums">
                          {formatMoney(item.atRiskValueText)}
                        </td>
                        <td className="py-3 px-4 text-center font-mono text-slate-300">
                          {formatDate(item.expiryDate)}
                        </td>
                        <td className="py-3 px-4 font-mono font-bold text-amber-400">
                          باقي {item.daysRemaining} يوم
                        </td>
                        <td className="py-3 px-4">
                          {item.restrictionStatus ? (
                            <span className="px-2 py-1 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30 text-xs font-semibold">
                              {item.restrictionStatus === "QUARANTINED"
                                ? "محجورة"
                                : "مسحوبة"}
                            </span>
                          ) : canManageInventory &&
                            item.batchNumber &&
                            item.batchNumber !== "GENERAL" ? (
                            <button
                              type="button"
                              onClick={() =>
                                setQuarantineTarget({
                                  stockId: item.stockId,
                                  productName: item.productName,
                                  batchNumber: item.batchNumber,
                                  warehouseName: item.warehouseName,
                                })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs font-bold text-rose-300 transition-colors"
                            >
                              <Lock className="w-3.5 h-3.5" />
                              حجر التشغيلة
                            </button>
                          ) : (
                            <span className="text-xs text-slate-500">—</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {activeTab === "expired" && (
              <table
                className={`w-full text-sm ${isRtl ? "text-right" : "text-left"}`}
              >
                <thead className="border-b border-slate-800 text-xs text-slate-400 bg-slate-950/60">
                  <tr>
                    <th className="py-3 px-4 font-semibold">الصنف</th>
                    <th className="py-3 px-4 font-semibold">التشغيلة</th>
                    <th className="py-3 px-4 font-semibold">المستودع</th>
                    <th className="py-3 px-4 font-semibold text-center">الكمية</th>
                    <th className="py-3 px-4 font-semibold">قيمة الخسارة</th>
                    <th className="py-3 px-4 font-semibold text-center">
                      تاريخ الانتهاء
                    </th>
                    <th className="py-3 px-4 font-semibold">إجراء فوري</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {expired.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="py-12 text-center text-slate-400"
                      >
                        ممتاز! لا توجد تشغيلات منتهية الصلاحية برصيد موجب في
                        المستودعات.
                      </td>
                    </tr>
                  ) : (
                    expired.map((item) => (
                      <tr key={item.stockId} className="hover:bg-slate-800/40">
                        <td className="py-3 px-4 font-bold text-slate-100">
                          {item.productName}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-300">
                          {item.batchNumber || "GENERAL"}
                        </td>
                        <td className="py-3 px-4 text-slate-300">
                          {item.warehouseName}
                        </td>
                        <td className="py-3 px-4 text-center font-mono text-slate-200 tabular-nums">
                          {item.quantity.toFixed(3)}
                        </td>
                        <td className="py-3 px-4 font-mono font-bold text-rose-400 tabular-nums">
                          {formatMoney(item.atRiskValueText)}
                        </td>
                        <td className="py-3 px-4 text-center font-mono text-rose-400">
                          {formatDate(item.expiryDate)}
                          <div className="text-[11px] text-slate-400">
                            منذ {item.daysExpired} يوم
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          {item.restrictionStatus ? (
                            <span className="px-2 py-1 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30 text-xs font-semibold">
                              {item.restrictionStatus === "QUARANTINED"
                                ? "تم الحجر"
                                : "مسحوبة"}
                            </span>
                          ) : canManageInventory &&
                            item.batchNumber &&
                            item.batchNumber !== "GENERAL" ? (
                            <button
                              type="button"
                              onClick={() =>
                                setQuarantineTarget({
                                  stockId: item.stockId,
                                  productName: item.productName,
                                  batchNumber: item.batchNumber,
                                  warehouseName: item.warehouseName,
                                })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-bold text-slate-50 transition-colors"
                            >
                              <Lock className="w-3.5 h-3.5" />
                              حجر التشغيلة
                            </button>
                          ) : (
                            <span className="text-xs text-rose-400 font-semibold">
                              يلزم التسوية / الإتلاف
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {activeTab === "restricted" && (
              <table
                className={`w-full text-sm ${isRtl ? "text-right" : "text-left"}`}
              >
                <thead className="border-b border-slate-800 text-xs text-slate-400 bg-slate-950/60">
                  <tr>
                    <th className="py-3 px-4 font-semibold">الصنف</th>
                    <th className="py-3 px-4 font-semibold">التشغيلة</th>
                    <th className="py-3 px-4 font-semibold">المستودع</th>
                    <th className="py-3 px-4 font-semibold text-center">الكمية</th>
                    <th className="py-3 px-4 font-semibold">القيمة المقيدة</th>
                    <th className="py-3 px-4 font-semibold">الحالة</th>
                    <th className="py-3 px-4 font-semibold">السبب الموثق</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {restricted.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="py-12 text-center text-slate-400"
                      >
                        لا توجد تشغيلات محجورة أو مسحوبة برصيد موجب حالياً.
                      </td>
                    </tr>
                  ) : (
                    restricted.map((item) => (
                      <tr key={item.stockId} className="hover:bg-slate-800/40">
                        <td className="py-3 px-4 font-bold text-slate-100">
                          {item.productName}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-300">
                          {item.batchNumber || "GENERAL"}
                        </td>
                        <td className="py-3 px-4 text-slate-300">
                          {item.warehouseName}
                        </td>
                        <td className="py-3 px-4 text-center font-mono text-slate-200 tabular-nums">
                          {item.quantity.toFixed(3)}
                        </td>
                        <td className="py-3 px-4 font-mono font-bold text-purple-300 tabular-nums">
                          {formatMoney(item.atRiskValueText)}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`px-2 py-0.5 rounded-full text-xs font-bold border ${
                              item.restrictionStatus === "RECALLED"
                                ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                                : "bg-purple-500/15 text-purple-300 border-purple-500/30"
                            }`}
                          >
                            {item.restrictionStatus === "RECALLED"
                              ? "مسحوبة (RECALLED)"
                              : "محجورة (QUARANTINED)"}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-300">
                          {item.restrictionReason}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>

      {/* Quarantine Confirmation Modal */}
      {quarantineTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-xl space-y-4">
            <div className="flex items-center gap-2 text-rose-400 font-bold text-base">
              <Lock className="w-5 h-5" />
              <span>تأكيد حجر التشغيلة ومنع صرفها</span>
            </div>
            <div className="text-xs text-slate-300 space-y-1 bg-slate-950/60 border border-slate-800 rounded-lg p-3">
              <div>
                الصنف: <strong className="text-slate-100">{quarantineTarget.productName}</strong>
              </div>
              <div>
                التشغيلة:{" "}
                <strong className="font-mono text-slate-100">
                  {quarantineTarget.batchNumber}
                </strong>
              </div>
              <div>
                المستودع:{" "}
                <strong className="text-slate-100">{quarantineTarget.warehouseName}</strong>
              </div>
            </div>

            <label className="block space-y-1 text-xs font-semibold text-slate-300">
              <span>سبب الحجر (5 أحرف على الأقل — يُوثق في سجل التدقيق)</span>
              <textarea
                rows={3}
                value={quarantineReason}
                onChange={(e) => setQuarantineReason(e.target.value)}
                placeholder="مثال: تشغيلة منتهية الصلاحية وتم عزلها للإتلاف..."
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-rose-500"
              />
            </label>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={quarantineBusy}
                onClick={() => {
                  setQuarantineTarget(null);
                  setQuarantineReason("");
                }}
                className="px-4 py-2 rounded-lg border border-slate-700 text-xs font-semibold text-slate-300 hover:bg-slate-800"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={quarantineBusy || quarantineReason.trim().length < 5}
                onClick={() => void handleQuarantineConfirm()}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-bold text-slate-50 disabled:opacity-50"
              >
                {quarantineBusy ? "جارِ الحجر..." : "تأكيد الحجر"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
