import { Fragment, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowLeftRight,
  Bell,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  PackageCheck,
  Pill,
  RefreshCcw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
} from "lucide-react";
import { apiClient } from "../api/apiClient";
import { PharmacyAdjustmentForm, type AdjustmentBatchOption } from "../components/pharmacy/PharmacyAdjustmentForm";
import { PharmacySourcePolicy } from "../components/pharmacy/PharmacySourcePolicy";
import {
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "../components/ui/SarayaPrimitives";
import { formatMoney } from "../utils/money";
import { useAuth } from "@/hooks/useAuth";
import { useLicenseFeatures } from "@/hooks/useLicenseFeatures";

export type PharmacyBatchItem = {
  stockId: number;
  batchNumber: string;
  quantity: number;
  expiryDate: string | null;
  isExpired: boolean;
  isExpiringSoon: boolean;
  daysRemaining: number | null;
  restrictionStatus: "QUARANTINED" | "RECALLED" | null;
  restrictionReason: string | null;
  unitCost: number;
};

export type ProductStockItem = {
  id: number;
  code: string | null;
  name: string;
  genericName: string | null;
  strength: string | null;
  form: string | null;
  isControlled?: boolean;
  controlledSchedule?: string | null;
  unitPrice: number;
  costPrice?: number;
  stockOnHand: number;
  pharmacyStock?: number;
  dispensableStock?: number;
  restrictedStock?: number;
  expiredStock?: number;
  otherWarehousesStock?: number;
  hospitalTotalStock?: number;
  minStock?: number;
  nearestExpiryDate?: string | null;
  stockStatus?: "OUT_OF_STOCK" | "LOW_STOCK" | "EXPIRING_SOON" | "OK";
  pharmacyWarehouseId?: number | null;
  pharmacyWarehouseName?: string | null;
  pharmacyPolicyConfigured?: boolean;
  batches?: PharmacyBatchItem[];
};

type StatusFilter = "ALL" | "OK" | "LOW_OR_OUT" | "EXPIRING_SOON" | "HAZARD";

export default function PharmacyStockPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";
  const navigate = useNavigate();
  const { user, hasPermission } = useAuth();
  const { hasFeature } = useLicenseFeatures();
  const canAdjust =
    hasPermission("pharmacy:stock:adjust") ||
    user?.permissions?.includes("ADMIN_FULL_ACCESS") === true;

  const [data, setData] = useState<ProductStockItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});
  const [showAdjustForm, setShowAdjustForm] = useState(false);
  const [selectedAdjustProductId, setSelectedAdjustProductId] = useState<number | null>(null);
  const [selectedAdjustBatch, setSelectedAdjustBatch] = useState<string | null>(null);

  async function loadData(queryText = search) {
    try {
      setLoading(true);
      const res = await apiClient.get<ProductStockItem[]>("/pharmacy/stock", {
        params: queryText.trim() ? { q: queryText.trim() } : undefined,
      });
      setData(res.data);
    } catch (err) {
      console.error(err);
      toast.error(
        t(
          "inventory.pharmacyStock.toast.loadError",
          "حدث خطأ أثناء جلب مخزون الأدوية.",
        ),
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const kpis = useMemo(() => {
    const totalDrugs = data.length;
    let dispensableProductsCount = 0;
    let lowOrOutCount = 0;
    let hazardBatchCount = 0;

    for (const d of data) {
      const disp = d.dispensableStock ?? d.stockOnHand ?? 0;
      if (disp > 0) dispensableProductsCount++;
      if (d.stockStatus === "OUT_OF_STOCK" || d.stockStatus === "LOW_STOCK") {
        lowOrOutCount++;
      }
      if ((d.batches?.length ?? 0) > 0) {
        for (const b of d.batches!) {
          if (b.isExpired || b.restrictionStatus) hazardBatchCount++;
        }
      } else if ((d.expiredStock ?? 0) > 0 || (d.restrictedStock ?? 0) > 0) {
        hazardBatchCount++;
      }
    }

    return {
      totalDrugs,
      dispensableProductsCount,
      lowOrOutCount,
      hazardBatchCount,
    };
  }, [data]);

  const filteredData = useMemo(() => {
    return data.filter((d) => {
      if (statusFilter === "ALL") return true;
      if (statusFilter === "OK") return d.stockStatus === "OK";
      if (statusFilter === "LOW_OR_OUT") {
        return d.stockStatus === "OUT_OF_STOCK" || d.stockStatus === "LOW_STOCK";
      }
      if (statusFilter === "EXPIRING_SOON") {
        return (
          d.stockStatus === "EXPIRING_SOON" ||
          (d.batches ?? []).some((b) => b.isExpiringSoon)
        );
      }
      if (statusFilter === "HAZARD") {
        return (
          (d.expiredStock ?? 0) > 0 ||
          (d.restrictedStock ?? 0) > 0 ||
          (d.batches ?? []).some((b) => b.isExpired || Boolean(b.restrictionStatus))
        );
      }
      return true;
    });
  }, [data, statusFilter]);

  const batchesByProductId = useMemo(() => {
    const map: Record<number, AdjustmentBatchOption[]> = {};
    for (const d of data) {
      if (d.batches && d.batches.length > 0) {
        map[d.id] = d.batches.map((b) => ({
          batchNumber: b.batchNumber,
          quantity: b.quantity,
          expiryDate: b.expiryDate,
          restrictionStatus: b.restrictionStatus,
        }));
      }
    }
    return map;
  }, [data]);

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const openAdjustFor = (productId: number, batchNumber?: string) => {
    setSelectedAdjustProductId(productId);
    setSelectedAdjustBatch(batchNumber ?? "");
    setShowAdjustForm(true);
  };

  const formatDate = (iso: string | null | undefined) => {
    if (!iso) return "—";
    return new Date(iso).toLocaleDateString(
      isRtl ? "ar-LY-u-nu-latn" : "en-US",
    );
  };

  const pharmacyName = data[0]?.pharmacyWarehouseName ?? null;
  const policyConfigured = data[0]?.pharmacyPolicyConfigured ?? false;

  const filterTabClass = (tab: StatusFilter) =>
    `px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
      statusFilter === tab
        ? "bg-sky-600 text-slate-50 shadow-sm"
        : "bg-slate-950/60 text-slate-400 border border-slate-800 hover:text-slate-100"
    }`;

  return (
    <div
      className="p-4 md:p-6 space-y-5 overflow-y-auto h-full text-slate-100"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <SarayaPageHeader
        icon={<Pill className="w-5 h-5" />}
        title={t("inventory.pharmacyStock.title", "مخزون الصيدلية التشغيلي")}
        subtitle={
          policyConfigured && pharmacyName
            ? `الأرصدة المعروضة مقيدة بمخزن الصيدلية المعتمد (${pharmacyName}) مع تتبع التشغيلات والصلاحية والربط مع باقي المستودعات.`
            : t(
                "inventory.pharmacyStock.subtitle",
                "إدارة رصيد الأدوية، التشغيلات الصالحة للصرف (FEFO)، والتموين من المخزن الرئيسي.",
              )
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => navigate("/pharmacy/stock-report")}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 bg-slate-950/60 hover:bg-slate-800 text-xs font-semibold text-slate-200 transition-colors"
            >
              <ClipboardList className="w-4 h-4 text-sky-400" />
              تقرير الحركات
            </button>
            <button
              type="button"
              onClick={() => navigate("/inventory/alerts")}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 bg-slate-950/60 hover:bg-slate-800 text-xs font-semibold text-slate-200 transition-colors"
            >
              <Bell className="w-4 h-4 text-amber-400" />
              التنبيهات والنواقص
            </button>
            {canAdjust && (
              <button
                type="button"
                onClick={() => setShowAdjustForm((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-bold text-slate-50 transition-colors"
              >
                <SlidersHorizontal className="w-4 h-4" />
                {showAdjustForm ? "إخفاء نموذج التسوية" : "تسوية يدوية"}
              </button>
            )}
          </>
        }
      />

      <PharmacySourcePolicy onSaved={() => void loadData()} />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <SarayaKpiCard
          label="إجمالي الأصناف الدوائية"
          value={kpis.totalDrugs}
          subtext="الأصناف الفعالة في الكتالوج"
          accent="sky"
          icon={<Pill className="w-5 h-5" />}
          loading={loading && data.length === 0}
        />
        <SarayaKpiCard
          label="متوفر للصرف بالصيدلية"
          value={kpis.dispensableProductsCount}
          subtext="أصناف برصيد صالح وقابل للصرف"
          accent="emerald"
          icon={<PackageCheck className="w-5 h-5" />}
          loading={loading && data.length === 0}
        />
        <SarayaKpiCard
          label="نواقص ونفاد بالصيدلية"
          value={kpis.lowOrOutCount}
          subtext="تحت حد الطلب أو برصيد صفري"
          accent={kpis.lowOrOutCount > 0 ? "amber" : "teal"}
          icon={<AlertTriangle className="w-5 h-5" />}
          loading={loading && data.length === 0}
        />
        <SarayaKpiCard
          label="تشغيلات منتهية أو محجورة"
          value={kpis.hazardBatchCount}
          subtext="تشغيلات مستبعدة من الصرف"
          accent={kpis.hazardBatchCount > 0 ? "rose" : "indigo"}
          icon={<ShieldAlert className="w-5 h-5" />}
          loading={loading && data.length === 0}
        />
      </div>

      {showAdjustForm && (
        <PharmacyAdjustmentForm
          products={data}
          batchesByProductId={batchesByProductId}
          preselectedProductId={selectedAdjustProductId}
          preselectedBatch={selectedAdjustBatch}
          onPosted={() => loadData()}
        />
      )}

      {/* Search & Filters */}
      <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setStatusFilter("ALL")}
            className={filterTabClass("ALL")}
          >
            الكل ({data.length})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("OK")}
            className={filterTabClass("OK")}
          >
            متوفر
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("LOW_OR_OUT")}
            className={filterTabClass("LOW_OR_OUT")}
          >
            نواقص ونفاد ({kpis.lowOrOutCount})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("EXPIRING_SOON")}
            className={filterTabClass("EXPIRING_SOON")}
          >
            قريبة الانتهاء
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("HAZARD")}
            className={filterTabClass("HAZARD")}
          >
            منتهي / محجور ({kpis.hazardBatchCount})
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute top-2.5 right-3 pointer-events-none" />
            <input
              type="text"
              placeholder={t(
                "inventory.pharmacyStock.searchPlaceholder",
                "بحث باسم الدواء أو العلمي أو الكود...",
              )}
              className="w-full pr-9 pl-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-slate-100 focus:outline-none focus:border-sky-500"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void loadData();
              }}
            />
          </div>
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs md:text-sm text-slate-50 font-bold disabled:opacity-60 transition-colors"
          >
            <RefreshCcw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            {loading ? "جارِ التحديث..." : "تحديث"}
          </button>
        </div>
      </div>

      {/* Stock Table */}
      <div className="rounded-xl bg-slate-900/80 border border-slate-800 overflow-hidden shadow-sm">
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
          <h2 className="font-bold text-sm text-slate-100">
            {t(
              "inventory.pharmacyStock.tableTitle",
              "أرصدة الأدوية والتشغيلات في مخزن الصيدلية",
            )}
          </h2>
          <span className="text-xs text-slate-400">
            عرض {filteredData.length} من أصل {data.length} صنف
          </span>
        </div>

        <div className="overflow-x-auto">
          <table
            className={`min-w-full text-sm ${isRtl ? "text-right" : "text-left"}`}
          >
            <thead className="bg-slate-950/60 border-b border-slate-800 text-xs text-slate-400">
              <tr>
                <th className="px-4 py-3 font-semibold">الدواء والمواصفات</th>
                <th className="px-4 py-3 font-semibold">رصيد الصيدلية (قابل للصرف)</th>
                <th className="px-4 py-3 font-semibold">رصيد باقي المخازن</th>
                <th className="px-4 py-3 font-semibold">حد الطلب والحالة</th>
                <th className="px-4 py-3 font-semibold">أقرب صلاحية</th>
                <th className="px-4 py-3 font-semibold">سعر البيع</th>
                <th className="px-4 py-3 font-semibold">الإجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filteredData.map((d) => {
                const disp = d.dispensableStock ?? d.stockOnHand ?? 0;
                const restricted = d.restrictedStock ?? 0;
                const expired = d.expiredStock ?? 0;
                const otherStock = d.otherWarehousesStock ?? 0;
                const minStock = d.minStock ?? 0;
                const batches = d.batches ?? [];
                const isExpanded = Boolean(expandedIds[d.id]);

                const statusBadge =
                  d.stockStatus === "OUT_OF_STOCK"
                    ? {
                        label: "نفد من الصيدلية",
                        cls: "bg-rose-500/15 text-rose-300 border-rose-500/30",
                      }
                    : d.stockStatus === "LOW_STOCK"
                      ? {
                          label: "منخفض",
                          cls: "bg-amber-500/15 text-amber-300 border-amber-500/30",
                        }
                      : d.stockStatus === "EXPIRING_SOON"
                        ? {
                            label: "قريب الانتهاء",
                            cls: "bg-sky-500/15 text-sky-300 border-sky-500/30",
                          }
                        : {
                            label: "متوفر",
                            cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
                          };

                return (
                  <Fragment key={d.id}>
                    <tr
                      className="hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-slate-100">
                            {d.name}
                          </span>
                          {d.code && (
                            <SarayaLtrBadge className="text-[11px] px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-400">
                              {d.code}
                            </SarayaLtrBadge>
                          )}
                          {d.isControlled && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30">
                              مقيّد {d.controlledSchedule ?? ""}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          {d.genericName ?? "—"}
                          {d.strength || d.form
                            ? ` • ${d.strength ?? ""} ${d.form ?? ""}`.trim()
                            : ""}
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <div className="font-mono font-bold text-base text-emerald-400 tabular-nums">
                          {disp.toFixed(3)}
                        </div>
                        {(restricted > 0 || expired > 0) && (
                          <div className="flex flex-wrap gap-1 mt-1 text-[10px]">
                            {expired > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/25">
                                منتهي: {expired.toFixed(3)}
                              </span>
                            )}
                            {restricted > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/25">
                                محجور/مسحوب: {restricted.toFixed(3)}
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3">
                        <span
                          className={`font-mono font-semibold tabular-nums ${
                            otherStock > 0 ? "text-sky-400" : "text-slate-500"
                          }`}
                        >
                          {otherStock.toFixed(3)}
                        </span>
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex flex-col items-start gap-1">
                          <span
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${statusBadge.cls}`}
                          >
                            {statusBadge.label}
                          </span>
                          <span className="text-[11px] text-slate-400 font-mono">
                            الحد: {minStock.toFixed(3)}
                          </span>
                        </div>
                      </td>

                      <td className="px-4 py-3 text-xs text-slate-300 font-mono">
                        {formatDate(d.nearestExpiryDate)}
                      </td>

                      <td className="px-4 py-3 font-mono font-semibold text-slate-200 tabular-nums">
                        {formatMoney(d.unitPrice)}
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => toggleExpand(d.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-950/60 hover:bg-slate-800 text-xs text-slate-200 transition-colors"
                          >
                            {isExpanded ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                            التشغيلات ({batches.length})
                          </button>

                          {hasFeature("INVENTORY_PROCUREMENT") &&
                            (d.stockStatus === "OUT_OF_STOCK" ||
                              d.stockStatus === "LOW_STOCK" ||
                              otherStock > 0) && (
                            <button
                              type="button"
                              onClick={() =>
                                navigate(
                                  `/inventory/material-requests/new?productId=${d.id}${
                                    d.pharmacyWarehouseId
                                      ? `&warehouseId=${d.pharmacyWarehouseId}`
                                      : ""
                                  }`,
                                )
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-xs font-semibold text-amber-300 transition-colors"
                            >
                              <ArrowLeftRight className="w-3.5 h-3.5" />
                              طلب تموين
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr className="bg-slate-950/60">
                        <td colSpan={7} className="px-6 py-3">
                          {batches.length === 0 ? (
                            <div className="text-xs text-slate-400 py-2 flex items-center justify-between">
                              <span>
                                لا توجد تشغيلات برصيد موجب لهذا الدواء داخل مخزن
                                الصيدلية.
                              </span>
                              {canAdjust && (
                                <button
                                  type="button"
                                  onClick={() => openAdjustFor(d.id, "")}
                                  className="px-2.5 py-1 rounded border border-sky-500/30 bg-sky-500/10 text-sky-300 font-semibold"
                                >
                                  تسوية يدوية
                                </button>
                              )}
                            </div>
                          ) : (
                            <div className="rounded-lg border border-slate-800 overflow-hidden">
                              <table className="w-full text-xs">
                                <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                                  <tr>
                                    <th className="px-3 py-2 font-semibold">
                                      رقم التشغيلة
                                    </th>
                                    <th className="px-3 py-2 font-semibold">
                                      الكمية
                                    </th>
                                    <th className="px-3 py-2 font-semibold">
                                      تاريخ الصلاحية
                                    </th>
                                    <th className="px-3 py-2 font-semibold">
                                      الحالة التشغيلية
                                    </th>
                                    <th className="px-3 py-2 font-semibold">
                                      تسوية سريعة
                                    </th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-800/60">
                                  {batches.map((b) => (
                                    <tr key={b.stockId}>
                                      <td className="px-3 py-2 font-mono text-slate-200">
                                        {b.batchNumber}
                                      </td>
                                      <td className="px-3 py-2 font-mono font-bold text-slate-100">
                                        {b.quantity.toFixed(3)}
                                      </td>
                                      <td className="px-3 py-2 font-mono text-slate-300">
                                        {formatDate(b.expiryDate)}
                                        {b.daysRemaining !== null && (
                                          <span className="mr-1.5 text-[10px] text-slate-400">
                                            (
                                            {b.daysRemaining < 0
                                              ? `منتهي منذ ${Math.abs(b.daysRemaining)} يوم`
                                              : `باقي ${b.daysRemaining} يوم`}
                                            )
                                          </span>
                                        )}
                                      </td>
                                      <td className="px-3 py-2">
                                        {b.restrictionStatus ? (
                                          <span className="px-2 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30 font-semibold">
                                            {b.restrictionStatus === "QUARANTINED"
                                              ? "محجورة"
                                              : "مسحوبة"}
                                          </span>
                                        ) : b.isExpired ? (
                                          <span className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 font-semibold">
                                            منتهية الصلاحية
                                          </span>
                                        ) : b.isExpiringSoon ? (
                                          <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-semibold">
                                            قريبة الانتهاء
                                          </span>
                                        ) : (
                                          <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
                                            صالحة للصرف
                                          </span>
                                        )}
                                      </td>
                                      <td className="px-3 py-2">
                                        {canAdjust ? (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              openAdjustFor(d.id, b.batchNumber)
                                            }
                                            className="px-2.5 py-1 rounded border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 font-semibold"
                                          >
                                            تسوية التشغيلة
                                          </button>
                                        ) : (
                                          <span className="text-slate-500">—</span>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}

              {filteredData.length === 0 && !loading && (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-10 text-center text-slate-400"
                  >
                    {t(
                      "inventory.pharmacyStock.table.empty",
                      "لا توجد منتجات مطابقة للفلاتر أو البحث الحالي.",
                    )}
                  </td>
                </tr>
              )}

              {loading && filteredData.length === 0 && (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-10 text-center text-slate-400"
                  >
                    {t(
                      "inventory.pharmacyStock.table.loading",
                      "جارِ تحميل بيانات مخزون الصيدلية...",
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
