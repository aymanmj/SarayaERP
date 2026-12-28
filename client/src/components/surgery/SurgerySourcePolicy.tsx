import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { isAxiosError } from "axios";
import { AlertTriangle, CheckCircle2, Save, Warehouse } from "lucide-react";
import { apiClient } from "@/api/apiClient";
import { useAuth } from "@/hooks/useAuth";

type Policy = {
  warehouseId: number | null;
  warehouse: { id: number; name: string; isActive: boolean } | null;
};

const FIELD_CLS =
  "mt-1.5 block w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 transition disabled:opacity-60 disabled:cursor-not-allowed";

export function SurgerySourcePolicy() {
  const { user, hasPermission } = useAuth();
  const { i18n } = useTranslation();
  const ar = i18n.language.startsWith("ar");
  const cache = useQueryClient();
  const canManage =
    hasPermission("surgery:source:manage") ||
    user?.permissions?.includes("ADMIN_FULL_ACCESS") === true;
  const canRead = canManage || hasPermission("surgery:view");
  const key = ["surgery-source-policy", user?.id, user?.hospitalId];

  const [warehouseId, setWarehouseId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [isErrorMessage, setIsErrorMessage] = useState(false);

  const policy = useQuery({
    queryKey: key,
    enabled: canRead,
    queryFn: async () =>
      (await apiClient.get<Policy>("/surgery/source-policy")).data,
  });

  const warehouses = useQuery({
    queryKey: ["surgery-source-warehouses", user?.id, user?.hospitalId],
    enabled: canManage,
    queryFn: async () =>
      (
        await apiClient.get<{ id: number; name: string }[]>(
          "/surgery/source-policy/warehouses",
        )
      ).data,
  });

  async function save() {
    if (!canManage || busy) return;
    setBusy(true);
    setMessage("");
    setIsErrorMessage(false);
    try {
      await apiClient.put("/surgery/source-policy", {
        warehouseId: Number(warehouseId),
        reason: reason.trim(),
      });
      setWarehouseId("");
      setReason("");
      await cache.invalidateQueries({ queryKey: key });
      setMessage(
        ar
          ? "تم حفظ مصدر العمليات للحركات التالية."
          : "Surgery source saved for subsequent movements.",
      );
    } catch (error: unknown) {
      setIsErrorMessage(true);
      const detail = isAxiosError<{ message?: string | string[] }>(error)
        ? error.response?.data?.message
        : undefined;
      setMessage(
        Array.isArray(detail)
          ? detail.join("، ")
          : detail ||
              (ar ? "تعذر حفظ مصدر العمليات" : "Could not save surgery source"),
      );
    } finally {
      setBusy(false);
    }
  }

  if (!canRead) return null;

  const warehouse = policy.data?.warehouse;

  return (
    <aside className="saraya-card rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-sm space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-teal-500/15 text-teal-400 border border-teal-500/25">
            <Warehouse className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-bold text-base text-slate-100">
              {ar ? "مصدر مخزون العمليات" : "Surgery stock source"}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {ar
                ? "المخزن المعتمد لصرف مستلزمات غرف العمليات"
                : "Approved warehouse for operating room supply dispensing"}
            </p>
          </div>
        </div>

        <div className="shrink-0">
          {policy.isPending ? (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-300">
              {ar ? "جارٍ تحميل الإعداد" : "Loading configuration"}
            </span>
          ) : policy.isError ? (
            <span
              role="alert"
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-400"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              {ar ? "تعذر قراءة مصدر العمليات" : "Could not load surgery source"}
            </span>
          ) : warehouse ? (
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold ${
                  warehouse.isActive
                    ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-400"
                    : "border-rose-500/30 bg-rose-500/15 text-rose-400"
                }`}
              >
                {warehouse.isActive ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5" />
                )}
                {warehouse.name} (#{warehouse.id})
                {!warehouse.isActive && (
                  <span role="alert">
                    {" "}
                    —{" "}
                    {ar
                      ? "المخزن معطل؛الصرف والحركات متوقفة حتى اختيار مخزن نشط"
                      : "Warehouse inactive; dispensing and movements require an active source"}
                  </span>
                )}
              </span>
            </div>
          ) : (
            <span
              role="alert"
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-400"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {ar
                ? "لم يُعيّن مصدر العمليات؛لن يُختار مخزن تلقائيًا. يلزم ضبط المصدر قبل الصرف أو تسجيل حركة."
                : "Surgery source is not configured. Select a source before dispensing or recording movements; no warehouse is selected automatically."}
            </span>
          )}
        </div>
      </div>

      {message && (
        <p
          role="status"
          className={`rounded-xl border px-4 py-2.5 text-sm ${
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
          className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end pt-3 border-t border-slate-800"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="md:col-span-4 text-sm font-medium text-slate-300">
            <span>{ar ? "المخزن الجديد" : "New source warehouse"}</span>
            <select
              className={FIELD_CLS}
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

          <label className="md:col-span-5 text-sm font-medium text-slate-300">
            <span>
              {ar ? "سبب تغيير المصدر" : "Reason for changing source"}
            </span>
            <input
              className={FIELD_CLS}
              required
              minLength={10}
              maxLength={500}
              value={reason}
              disabled={busy}
              placeholder={
                ar
                  ? "سبب التعديل (10 أحرف على الأقل)..."
                  : "Reason (at least 10 characters)..."
              }
              onChange={(e) => setReason(e.target.value)}
            />
          </label>

          <div className="md:col-span-3">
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
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-sky-600 hover:bg-sky-500 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Save className="h-4 w-4" />
              {ar ? "حفظ مصدر العمليات" : "Save surgery source"}
            </button>
          </div>
        </form>
      )}

      {canManage && warehouses.isError && (
        <p
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-sm text-rose-300"
        >
          {ar ? "تعذر تحميل قائمة المخازن" : "Could not load warehouses"}
        </p>
      )}
    </aside>
  );
}
