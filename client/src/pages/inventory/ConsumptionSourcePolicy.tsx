import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { isAxiosError } from "axios";
import { Warehouse, Save, CheckCircle2, AlertTriangle } from "lucide-react";
import { apiClient } from "@/api/apiClient";
import { useAuth } from "@/hooks/useAuth";

type WarehouseOption = {
  id: number;
  name: string;
};

export function ConsumptionSourcePolicy() {
  const { user, hasPermission } = useAuth();
  const { i18n } = useTranslation();
  const ar = i18n.language.startsWith("ar");
  const cache = useQueryClient();

  const [warehouseId, setWarehouseId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);

  const canManage = hasPermission("inventory:manage");

  const policy = useQuery({
    queryKey: ["consumption-source-policy", user?.id, user?.hospitalId],
    enabled: hasPermission("inventory:view"),
    queryFn: async () =>
      (
        await apiClient.get<{ warehouseId: number | null }>(
          "/inventory/consumption-operations/source-policy",
        )
      ).data,
  });

  const warehouses = useQuery({
    queryKey: ["consumption-source-warehouses", user?.id, user?.hospitalId],
    enabled: hasPermission("inventory:view") && canManage,
    queryFn: async () =>
      (await apiClient.get<WarehouseOption[]>("/inventory/warehouses")).data,
  });

  const configuredId = policy.data?.warehouseId ?? null;
  const matchedWarehouse =
    configuredId !== null
      ? warehouses.data?.find((w) => w.id === configuredId)
      : undefined;

  async function save() {
    setBusy(true);
    setMessage("");
    setIsError(false);
    try {
      await apiClient.put("/inventory/consumption-operations/source-policy", {
        warehouseId: Number(warehouseId),
        reason: reason.trim(),
      });
      setReason("");
      setWarehouseId("");
      await cache.invalidateQueries({
        queryKey: ["consumption-source-policy"],
      });
      setMessage(
        ar
          ? "تم حفظ المصدر؛ العمليات ذات المصدر المثبت لا تتغير"
          : "Source saved; operations with a frozen source remain unchanged",
      );
    } catch (err: unknown) {
      const text = isAxiosError<{ message?: string | string[] }>(err)
        ? err.response?.data?.message
        : undefined;
      setIsError(true);
      setMessage(
        Array.isArray(text)
          ? text.join("، ")
          : text || (ar ? "تعذر حفظ المصدر" : "Could not save source"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-teal-500/15 text-teal-400 border border-teal-500/25">
            <Warehouse className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-bold text-slate-100 text-base">
              {ar
                ? "مصدر مخزن الاستهلاك للمنشأة"
                : "Hospital consumption source warehouse"}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {ar
                ? "يُعتمد هذا المخزن لخصم المواد المرتبطة بالخدمات الطبية الجديدة"
                : "Default warehouse used for deducting materials linked to new clinical services"}
            </p>
          </div>
        </div>

        <div className="shrink-0">
          {policy.isPending ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-800 text-slate-300 border border-slate-700">
              {ar ? "جارٍ التحميل" : "Loading"}
            </span>
          ) : policy.isError ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-rose-500/15 text-rose-400 border border-rose-500/30">
              <AlertTriangle className="h-3.5 w-3.5" />
              {ar ? "تعذر قراءة الإعداد" : "Could not load policy"}
            </span>
          ) : configuredId !== null ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {matchedWarehouse
                ? `${matchedWarehouse.name} (#${configuredId})`
                : `#${configuredId}`}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-amber-500/15 text-amber-400 border border-amber-500/30">
              <AlertTriangle className="h-3.5 w-3.5" />
              {ar
                ? "المصدر غير معرّف؛ لن يتم اختيار مخزن تلقائيًا"
                : "Source not configured; no automatic warehouse selection"}
            </span>
          )}
        </div>
      </div>

      {message && (
        <p
          role="status"
          className={`text-sm rounded-xl px-4 py-2.5 border ${
            isError
              ? "bg-rose-500/10 border-rose-500/30 text-rose-300"
              : "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
          }`}
        >
          {message}
        </p>
      )}

      {canManage && (
        <form
          className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end pt-3 border-t border-slate-800"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="md:col-span-4 space-y-1.5 text-sm font-medium text-slate-300">
            <span>{ar ? "المخزن الجديد" : "New source warehouse"}</span>
            <select
              className="mt-1 block w-full bg-slate-800 border border-slate-700 text-slate-100 rounded-xl px-3 py-2.5 text-sm focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 outline-none transition disabled:opacity-60"
              required
              value={warehouseId}
              disabled={busy || warehouses.isError}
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

          <label className="md:col-span-5 space-y-1.5 text-sm font-medium text-slate-300">
            <span>{ar ? "سبب تعديل الإعداد" : "Configuration reason"}</span>
            <input
              className="mt-1 block w-full bg-slate-800 border border-slate-700 text-slate-100 rounded-xl px-3 py-2.5 text-sm focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 outline-none transition disabled:opacity-60"
              placeholder={
                ar
                  ? "اكتب سبب التعديل (10 أحرف على الأقل)..."
                  : "Enter reason (at least 10 characters)..."
              }
              value={reason}
              minLength={10}
              maxLength={500}
              required
              disabled={busy}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>

          <div className="md:col-span-3">
            <button
              disabled={busy || !warehouseId || reason.trim().length < 10}
              type="submit"
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-semibold shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Save className="h-4 w-4" />
              {ar ? "حفظ مصدر المخزن" : "Save source warehouse"}
            </button>
          </div>
        </form>
      )}

      {warehouses.isError && (
        <p
          role="alert"
          className="text-sm rounded-xl px-4 py-2.5 bg-rose-500/10 border border-rose-500/30 text-rose-300"
        >
          {ar ? "تعذر تحميل المخازن" : "Could not load warehouses"}
        </p>
      )}
    </aside>
  );
}
