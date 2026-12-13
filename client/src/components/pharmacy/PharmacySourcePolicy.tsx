import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { isAxiosError } from "axios";
import { AlertTriangle, Building2, CheckCircle2, Warehouse } from "lucide-react";
import { apiClient } from "@/api/apiClient";
import { useAuth } from "@/hooks/useAuth";

type Policy = {
  warehouseId: number | null;
  warehouse: { id: number; name: string; isActive: boolean } | null;
};

export function PharmacySourcePolicy({ onSaved }: { onSaved?: () => void }) {
  const { user, hasPermission } = useAuth();
  const { i18n } = useTranslation();
  const ar = i18n.language.startsWith("ar");
  const cache = useQueryClient();
  const canManage =
    hasPermission("pharmacy:source:manage") ||
    user?.permissions?.includes("ADMIN_FULL_ACCESS") === true;
  const canRead = canManage || hasPermission("pharmacy:view");
  const key = ["pharmacy-source-policy", user?.id, user?.hospitalId];
  const [warehouseId, setWarehouseId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [isErrorMessage, setIsErrorMessage] = useState(false);

  const policy = useQuery({
    queryKey: key,
    enabled: canRead,
    queryFn: async () =>
      (await apiClient.get<Policy>("/pharmacy/source-policy")).data,
  });

  const warehouses = useQuery({
    queryKey: ["pharmacy-source-warehouses", user?.id, user?.hospitalId],
    enabled: canManage,
    queryFn: async () =>
      (
        await apiClient.get<{ id: number; name: string }[]>(
          "/pharmacy/source-policy/warehouses",
        )
      ).data,
  });

  async function save() {
    if (!canManage || busy) return;
    setBusy(true);
    setMessage("");
    setIsErrorMessage(false);
    try {
      await apiClient.put("/pharmacy/source-policy", {
        warehouseId: Number(warehouseId),
        reason: reason.trim(),
      });
      setWarehouseId("");
      setReason("");
      await cache.invalidateQueries({ queryKey: key });
      setMessage(
        ar
          ? "تم حفظ مصدر الصيدلية للحركات التالية."
          : "Pharmacy source saved for subsequent movements.",
      );
      onSaved?.();
    } catch (error: unknown) {
      setIsErrorMessage(true);
      const detail = isAxiosError<{ message?: string | string[] }>(error)
        ? error.response?.data?.message
        : undefined;
      setMessage(
        Array.isArray(detail)
          ? detail.join("، ")
          : detail ||
              (ar
                ? "تعذر حفظ مصدر الصيدلية"
                : "Could not save pharmacy source"),
      );
    } finally {
      setBusy(false);
    }
  }

  if (!canRead) return null;

  const currentWarehouse = policy.data?.warehouse;
  const statusTone = policy.isError
    ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
    : currentWarehouse
      ? currentWarehouse.isActive
        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
        : "border-rose-500/30 bg-rose-500/10 text-rose-300"
      : "border-amber-500/30 bg-amber-500/10 text-amber-300";

  return (
    <aside className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 md:p-5 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-xl bg-teal-500/15 border border-teal-500/30 text-teal-400 shrink-0">
            <Warehouse className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-bold text-sm md:text-base text-slate-100">
              {ar ? "مصدر مخزون الصيدلية" : "Pharmacy stock source"}
            </h2>
            <p className="text-xs text-slate-400">
              {ar
                ? "المخزن المعتمد للصرف الدوائي (FEFO) وتسويات الصيدلية."
                : "Designated warehouse for pharmacy FEFO dispensing and stock adjustments."}
            </p>
          </div>
        </div>

        <div
          className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-semibold ${statusTone}`}
        >
          {policy.isPending ? (
            <span>{ar ? "جارٍ تحميل الإعداد" : "Loading configuration"}</span>
          ) : policy.isError ? (
            <span role="alert" className="inline-flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {ar ? "تعذر قراءة مصدر الصيدلية" : "Could not load pharmacy source"}
            </span>
          ) : currentWarehouse ? (
            <span className="inline-flex items-center gap-1.5">
              {currentWarehouse.isActive ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
              )}
              <span>
                {currentWarehouse.name} (#{currentWarehouse.id})
                {!currentWarehouse.isActive && (
                  <span role="alert">
                    {" "}
                    —{" "}
                    {ar
                      ? "المخزن معطل؛الصرف والحركات متوقفة حتى اختيار مخزن نشط"
                      : "Warehouse inactive; dispensing and movements require an active source"}
                  </span>
                )}
              </span>
            </span>
          ) : (
            <span role="alert" className="inline-flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {ar
                ? "لم يُعيّن مصدر الصيدلية؛لن يُختار مخزن تلقائيًا. يلزم ضبط المصدر قبل الصرف أو تسجيل حركة."
                : "Pharmacy source is not configured. Select a source before dispensing or recording movements; no warehouse is selected automatically."}
            </span>
          )}
        </div>
      </div>

      {message && (
        <p
          role="status"
          className={`text-xs font-semibold px-3 py-2 rounded-lg border ${
            isErrorMessage
              ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
              : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
          }`}
        >
          {message}
        </p>
      )}

      {canManage && (
        <form
          className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end pt-2 border-t border-slate-800/80"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="md:col-span-4 space-y-1 text-xs font-medium text-slate-300">
            <span className="flex items-center gap-1.5">
              <Building2 className="w-3.5 h-3.5 text-slate-400" />
              {ar ? "المخزن الجديد" : "New source warehouse"}
            </span>
            <select
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-sky-500"
              required
              value={warehouseId}
              disabled={busy || warehouses.isPending || warehouses.isError}
              onChange={(e) => setWarehouseId(e.target.value)}
            >
              <option value="">
                {ar ? "اختر مخزنًا نشطًا" : "Select an active warehouse"}
              </option>
              {warehouses.data?.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>

          <label className="md:col-span-5 space-y-1 text-xs font-medium text-slate-300">
            <span>{ar ? "سبب تغيير المصدر" : "Reason for changing source"}</span>
            <input
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-sky-500"
              required
              minLength={10}
              maxLength={500}
              placeholder={ar ? "اذكر سبب الربط أو التغيير (10 أحرف فأكثر)..." : "Minimum 10 characters..."}
              value={reason}
              disabled={busy}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>

          <div className="md:col-span-3 flex justify-end">
            <button
              type="submit"
              disabled={
                busy ||
                !warehouseId ||
                reason.trim().length < 10 ||
                warehouses.isError ||
                policy.isError ||
                policy.isPending
              }
              className="w-full px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 text-slate-50 text-xs md:text-sm font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {ar ? "حفظ مصدر الصيدلية" : "Save pharmacy source"}
            </button>
          </div>
        </form>
      )}

      {canManage && warehouses.isError && (
        <p role="alert" className="text-xs text-rose-400">
          {ar ? "تعذر تحميل قائمة المخازن" : "Could not load warehouses"}
        </p>
      )}
    </aside>
  );
}
