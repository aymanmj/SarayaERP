import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { inventoryApi } from "../../api/inventoryApi";
import { formatMoney } from "../../utils/money";

export function InventoryAlertsWidget({
  warehouseId,
}: {
  warehouseId?: number;
}) {
  const { data: alerts, isLoading } = useQuery({
    queryKey: ["stock-alerts-widget", warehouseId ?? "all"],
    queryFn: () => inventoryApi.getStockAlerts({ warehouseId }),
    staleTime: 60 * 1000,
  });

  if (isLoading) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-xs text-slate-400">
        جاري تحميل تنبيهات المخزون...
      </div>
    );
  }
  if (!alerts) return null;

  const restricted = alerts.restricted ?? [];
  const totalAlerts =
    alerts.lowStock.length +
    alerts.expiringSoon.length +
    alerts.expired.length +
    restricted.length;

  if (totalAlerts === 0) {
    return (
      <div className="bg-emerald-500/10 border border-emerald-500/25 p-4 rounded-xl text-center space-y-1">
        <div className="inline-flex items-center justify-center gap-1.5 text-emerald-400 text-sm font-bold">
          <CheckCircle2 className="w-4 h-4" />
          <span>حالة المخزون سليمة</span>
        </div>
        <p className="text-slate-400 text-xs">
          لا توجد نواقص أو تشغيلات منتهية أو محجورة ضمن النطاق المحدد.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-slate-100">
            تنبيهات المخزون الحرجة
          </h3>
          {alerts.summary && (
            <p className="text-[11px] text-slate-400 mt-0.5">
              إجمالي القيمة المعرضة:{" "}
              <span className="font-mono font-bold text-amber-400">
                {formatMoney(alerts.summary.totalAtRiskValueText)}
              </span>
            </p>
          )}
        </div>
        <Link
          to="/inventory/alerts"
          className="inline-flex items-center gap-1 text-xs font-semibold text-sky-400 hover:text-sky-300"
        >
          <span>مركز التنبيهات</span>
          <ArrowLeft className="w-3.5 h-3.5" />
        </Link>
      </div>

      {/* Expired */}
      {alerts.expired.length > 0 && (
        <div className="bg-rose-500/10 border border-rose-500/25 rounded-xl p-3 space-y-2">
          <h4 className="text-rose-400 text-xs font-bold flex items-center gap-1.5">
            <XCircle className="w-4 h-4 shrink-0" />
            منتهية الصلاحية ({alerts.expired.length})
          </h4>
          {alerts.expired.slice(0, 3).map((item) => (
            <div
              key={item.stockId}
              className="bg-slate-950/60 p-2 rounded-lg flex justify-between items-center text-xs gap-2"
            >
              <div className="min-w-0">
                <span className="text-slate-100 block font-bold truncate">
                  {item.productName}
                </span>
                <span className="text-slate-400 font-mono">
                  {item.batchNumber || "GENERAL"} • {item.warehouseName}
                </span>
              </div>
              <div className="text-left shrink-0">
                <span className="text-rose-400 block font-mono font-bold">
                  {formatMoney(item.atRiskValueText)}
                </span>
                <span className="text-slate-400 font-mono">
                  {item.expiryDate
                    ? new Date(item.expiryDate).toLocaleDateString("ar-LY-u-nu-latn")
                    : "—"}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Low Stock */}
      {alerts.lowStock.length > 0 && (
        <div className="bg-amber-500/10 border border-amber-500/25 rounded-xl p-3 space-y-2">
          <h4 className="text-amber-400 text-xs font-bold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            النواقص والنفاد ({alerts.lowStock.length})
          </h4>
          {alerts.lowStock.slice(0, 3).map((item) => (
            <div
              key={`${item.warehouseId}-${item.productId}`}
              className="bg-slate-950/60 p-2 rounded-lg flex justify-between items-center text-xs gap-2"
            >
              <div className="min-w-0">
                <span className="text-slate-100 block font-bold truncate">
                  {item.productName}
                </span>
                <span className="text-slate-400">
                  {item.warehouseName} • متاح: {item.currentStock.toFixed(3)}
                </span>
              </div>
              <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-mono font-bold shrink-0">
                Min: {item.minStock.toFixed(3)}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Expiring Soon */}
      {alerts.expiringSoon.length > 0 && (
        <div className="bg-sky-500/10 border border-sky-500/25 rounded-xl p-3 space-y-2">
          <h4 className="text-sky-400 text-xs font-bold flex items-center gap-1.5">
            <Clock className="w-4 h-4 shrink-0" />
            قريبة الانتهاء ({alerts.expiringSoon.length})
          </h4>
          {alerts.expiringSoon.slice(0, 3).map((item) => (
            <div
              key={item.stockId}
              className="bg-slate-950/60 p-2 rounded-lg flex justify-between items-center text-xs gap-2"
            >
              <div className="min-w-0">
                <span className="text-slate-100 block font-bold truncate">
                  {item.productName}
                </span>
                <span className="text-slate-400">{item.warehouseName}</span>
              </div>
              <div className="text-left shrink-0">
                <span className="text-amber-400 block font-bold">
                  باقي {item.daysRemaining} يوم
                </span>
                <span className="text-slate-400 font-mono">
                  {item.expiryDate
                    ? new Date(item.expiryDate).toLocaleDateString("ar-LY-u-nu-latn")
                    : "—"}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Restricted */}
      {restricted.length > 0 && (
        <div className="bg-purple-500/10 border border-purple-500/25 rounded-xl p-3 space-y-1.5">
          <h4 className="text-purple-300 text-xs font-bold flex items-center gap-1.5">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            تشغيلات محجورة أو مسحوبة ({restricted.length})
          </h4>
          <p className="text-[11px] text-slate-300">
            قيمة إجمالية مقيدة:{" "}
            <strong className="font-mono text-purple-300">
              {formatMoney(alerts.summary?.restrictedValueText ?? "0.000")}
            </strong>
          </p>
        </div>
      )}
    </div>
  );
}
