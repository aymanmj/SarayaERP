import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { isAxiosError } from "axios";
import {
  Activity,
  RefreshCw,
  RotateCcw,
  AlertCircle,
  Info,
  Clock,
  CheckCircle2,
  XCircle,
} from "lucide-react";
import { apiClient } from "@/api/apiClient";
import { useAuth } from "@/hooks/useAuth";
import { ConsumptionSourcePolicy } from "./ConsumptionSourcePolicy";
import { consumptionFailureMessage } from "./consumptionFailureMessage";

type Operation = {
  id: number;
  serviceItemId: number;
  referenceType: string;
  referenceId: number;
  warehouseId: number | null;
  status: "PENDING" | "FAILED" | "COMPLETED";
  attempts: number;
  nextRetryAt: string;
  error: string | null;
};

type Page = { items: Operation[]; nextCursor: number | null };

export function ConsumptionOperationsPage() {
  const { i18n } = useTranslation();
  const ar = i18n.language.startsWith("ar");
  const { user, hasPermission } = useAuth();
  const cache = useQueryClient();

  const [status, setStatus] = useState("FAILED");
  const [before, setBefore] = useState<number | undefined>();
  const [selected, setSelected] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const labels = ar
    ? {
        title: "متابعة استهلاك مواد الخدمات",
        failed: "فاشلة",
        pending: "بانتظار المعالجة",
        completed: "مكتملة",
        reload: "تحديث",
        next: "الأقدم",
        first: "الأحدث",
        retry: "إعادة جدولة",
        reason: "سبب إعادة المحاولة (10–500 حرف)",
        cancel: "إلغاء",
        save: "تأكيد إعادة الجدولة",
        empty: "لا توجد عمليات ضمن هذا الفلتر",
        denied: "لا تملك صلاحية عرض العمليات",
        note: "إعادة الجدولة لا تعني نجاح الاستهلاك. راجع سبب الفشل قبل إعادة المحاولة.",
        ref: "المرجع / الخدمة",
        state: "الحالة",
        attempts: "الإخفاقات",
        time: "المحاولة التالية",
        warehouse: "المخزن",
        actions: "الإجراءات",
        loading: "جارٍ التحميل",
        failure: "تعذر تنفيذ الطلب",
        exhausted: "توقفت المحاولات التلقائية",
      }
    : {
        title: "Service material consumption",
        failed: "Failed",
        pending: "Pending",
        completed: "Completed",
        reload: "Refresh",
        next: "Older",
        first: "Latest",
        retry: "Reschedule",
        reason: "Retry reason (10–500 characters)",
        cancel: "Cancel",
        save: "Confirm reschedule",
        empty: "No operations match this filter",
        denied: "You do not have permission to view operations",
        note: "Rescheduling does not confirm consumption. Review the failure before retrying.",
        ref: "Reference / service",
        state: "Status",
        attempts: "Failures",
        time: "Next attempt",
        warehouse: "Warehouse",
        actions: "Actions",
        loading: "Loading",
        failure: "Request failed",
        exhausted: "Automatic retries exhausted",
      };

  const canView = hasPermission("inventory:view");

  const query = useQuery({
    queryKey: [
      "consumption-operations",
      user?.id,
      user?.hospitalId,
      status,
      before,
    ],
    enabled: canView,
    queryFn: async () =>
      (
        await apiClient.get<Page>("/inventory/consumption-operations", {
          params: { status, before, limit: 50 },
        })
      ).data,
  });

  async function retry() {
    if (selected === null) return;
    setBusy(true);
    setError("");
    try {
      await apiClient.post(
        `/inventory/consumption-operations/${selected}/retry`,
        { reason: reason.trim() },
      );
      setSelected(null);
      setReason("");
      await cache.invalidateQueries({ queryKey: ["consumption-operations"] });
    } catch (err: unknown) {
      const message = isAxiosError<{ message?: string | string[] }>(err)
        ? err.response?.data?.message
        : undefined;
      setError(
        Array.isArray(message) ? message.join("، ") : message || labels.failure,
      );
    } finally {
      setBusy(false);
    }
  }

  if (!canView) {
    return (
      <section dir={ar ? "rtl" : "ltr"} className="p-6">
        <div
          role="alert"
          className="saraya-card bg-slate-900 border border-rose-500/30 rounded-2xl p-6 flex items-center gap-3 text-rose-400"
        >
          <AlertCircle className="h-5 w-5 shrink-0" />
          <p className="text-sm font-medium">{labels.denied}</p>
        </div>
      </section>
    );
  }

  const items = query.data?.items ?? [];

  return (
    <section
      dir={ar ? "rtl" : "ltr"}
      className="p-4 md:p-6 space-y-5 text-slate-100"
    >
      {/* Unified Header Card */}
      <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
        <div className="flex items-center gap-3.5">
          <div className="p-3 rounded-xl bg-sky-500/15 text-sky-400 border border-sky-500/25">
            <Activity className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl md:text-2xl font-bold text-slate-100">
              {labels.title}
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              {ar
                ? "مراقبة وإعادة جدولة عمليات خصم مستلزمات الخدمات الطبية"
                : "Monitor and reschedule clinical service material deduction operations"}
            </p>
          </div>
        </div>

        <div className="flex items-start gap-2.5 rounded-xl bg-sky-500/10 border border-sky-500/25 px-4 py-3 text-sm text-sky-300">
          <Info className="h-4 w-4 shrink-0 mt-0.5" />
          <p>{labels.note}</p>
        </div>
      </div>

      {/* Source Policy Card */}
      <ConsumptionSourcePolicy />

      {/* Filter Toolbar Card */}
      <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label={labels.state}
            className="bg-slate-800 border border-slate-700 text-slate-100 rounded-xl px-3.5 py-2 text-sm min-w-[180px] focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 outline-none transition"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setBefore(undefined);
            }}
          >
            {(["FAILED", "PENDING", "COMPLETED"] as const).map((s) => (
              <option key={s} value={s}>
                {s === "FAILED"
                  ? labels.failed
                  : s === "PENDING"
                    ? labels.pending
                    : labels.completed}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => void query.refetch()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-sm font-medium transition cursor-pointer"
          >
            <RefreshCw
              className={`h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`}
            />
            {labels.reload}
          </button>

          <button
            type="button"
            onClick={() => setBefore(undefined)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-sm font-medium transition cursor-pointer"
          >
            {labels.first}
          </button>
        </div>

        <span className="text-xs font-medium text-slate-400 tabular-nums">
          {items.length} {ar ? "عملية" : "operations"}
        </span>
      </div>

      {/* Error Alert */}
      {(query.isError || error) && (
        <div
          role="alert"
          className="flex items-center gap-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 px-4 py-3 text-sm text-rose-300"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <p>{error || labels.failure}</p>
        </div>
      )}

      {/* Operations Table Card */}
      <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-start text-sm">
            <thead className="bg-slate-800/60 border-b border-slate-800 text-xs font-semibold text-slate-400 whitespace-nowrap">
              <tr>
                <th className="text-start px-4 py-3.5">{labels.ref}</th>
                <th className="text-start px-4 py-3.5">{labels.state}</th>
                <th className="text-start px-4 py-3.5">{labels.warehouse}</th>
                <th className="text-start px-4 py-3.5">{labels.attempts}</th>
                <th className="text-start px-4 py-3.5">{labels.time}</th>
                <th className="text-center px-4 py-3.5">{labels.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {query.isPending ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-10 text-center text-slate-400 text-sm"
                  >
                    {labels.loading}
                  </td>
                </tr>
              ) : !query.isError && items.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-12 text-center text-slate-400 text-sm"
                  >
                    {labels.empty}
                  </td>
                </tr>
              ) : (
                items.map((o) => (
                  <tr
                    key={o.id}
                    className="hover:bg-slate-800/40 transition-colors align-top"
                  >
                    <td className="px-4 py-3.5 font-mono text-xs text-slate-200 whitespace-nowrap">
                      <span className="font-semibold text-sky-400">
                        #{o.id}
                      </span>{" "}
                      · {o.referenceType} #{o.referenceId} / #{o.serviceItemId}
                    </td>
                    <td className="px-4 py-3.5">
                      {o.status === "FAILED" ? (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-500/15 text-rose-400 border border-rose-500/30">
                          <XCircle className="h-3.5 w-3.5" />
                          {labels.failed}
                        </span>
                      ) : o.status === "PENDING" ? (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-500/15 text-amber-400 border border-amber-500/30">
                          <Clock className="h-3.5 w-3.5" />
                          {labels.pending}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {labels.completed}
                        </span>
                      )}
                      {o.error && (
                        <div className="mt-1.5 text-xs text-rose-300/90 max-w-md leading-relaxed">
                          {consumptionFailureMessage(o.error, ar)}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-slate-300 font-mono tabular-nums whitespace-nowrap">
                      {o.warehouseId !== null ? `#${o.warehouseId}` : "—"}
                    </td>
                    <td className="px-4 py-3.5 tabular-nums">
                      <span className="font-mono font-semibold text-slate-200">
                        {o.attempts}
                      </span>
                      {o.status === "FAILED" && o.attempts >= 10 && (
                        <div className="mt-1 text-xs font-medium text-amber-400">
                          {labels.exhausted}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-slate-300 tabular-nums whitespace-nowrap">
                      {o.status !== "COMPLETED" && o.attempts < 10
                        ? new Date(o.nextRetryAt).toLocaleString(i18n.language)
                        : "—"}
                    </td>
                    <td className="px-4 py-3.5 text-center whitespace-nowrap">
                      {o.status === "FAILED" &&
                        hasPermission("inventory:manage") && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setSelected(o.id);
                              setReason("");
                              setError("");
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600/15 text-amber-400 border border-amber-500/30 hover:bg-amber-600/25 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            {labels.retry}
                          </button>
                        )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {query.data?.nextCursor && (
          <div className="px-4 py-3 border-t border-slate-800 flex justify-end">
            <button
              type="button"
              onClick={() => setBefore(query.data?.nextCursor ?? undefined)}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-sm font-medium transition cursor-pointer"
            >
              {labels.next}
            </button>
          </div>
        )}
      </div>

      {/* Reschedule Reason Form Card */}
      {selected !== null && (
        <form
          className="saraya-card bg-slate-900 border border-amber-500/40 rounded-2xl p-5 shadow-sm space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void retry();
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="consumption-retry-reason"
              className="text-sm font-bold text-slate-100 flex items-center gap-2"
            >
              <RotateCcw className="h-4 w-4 text-amber-400" />
              #{selected} — {labels.reason}
            </label>
            <span className="text-xs text-slate-400 tabular-nums">
              {reason.trim().length} / 500
            </span>
          </div>

          <textarea
            id="consumption-retry-reason"
            className="block w-full bg-slate-800 border border-slate-700 text-slate-100 rounded-xl p-3 text-sm focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500 outline-none transition"
            rows={3}
            required
            minLength={10}
            maxLength={500}
            value={reason}
            disabled={busy}
            onChange={(e) => setReason(e.target.value)}
            placeholder={
              ar
                ? "اشرح الإجراء التصحيحي المتخذ قبل إعادة المحاولة..."
                : "Describe the corrective action taken before retrying..."
            }
          />

          <div className="flex items-center justify-end gap-3">
            <button
              disabled={busy}
              type="button"
              onClick={() => setSelected(null)}
              className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-800/60 hover:bg-slate-800 text-slate-200 text-sm font-semibold transition cursor-pointer disabled:opacity-50"
            >
              {labels.cancel}
            </button>
            <button
              disabled={busy || reason.trim().length < 10}
              type="submit"
              className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-sm font-semibold shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {labels.save}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
