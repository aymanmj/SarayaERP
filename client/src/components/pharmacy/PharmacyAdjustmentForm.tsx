import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { isAxiosError } from "axios";
import { SlidersHorizontal } from "lucide-react";
import { apiClient } from "@/api/apiClient";
import { useAuth } from "@/hooks/useAuth";

export type AdjustmentBatchOption = {
  batchNumber: string;
  quantity: number;
  expiryDate: string | null;
  restrictionStatus?: string | null;
};

export function PharmacyAdjustmentForm({
  products,
  batchesByProductId,
  preselectedProductId,
  preselectedBatch,
  onPosted,
}: {
  products: { id: number; name: string }[];
  batchesByProductId?: Record<number, AdjustmentBatchOption[]>;
  preselectedProductId?: number | null;
  preselectedBatch?: string | null;
  onPosted: () => Promise<void>;
}) {
  const { user, hasPermission } = useAuth();
  const { i18n } = useTranslation();
  const ar = i18n.language.startsWith("ar");
  const [product, setProduct] = useState("");
  const [batch, setBatch] = useState("");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [message, setMessage] = useState("");
  const [isErrorMessage, setIsErrorMessage] = useState(false);

  const canAdjust =
    hasPermission("pharmacy:stock:adjust") ||
    user?.permissions?.includes("ADMIN_FULL_ACCESS") === true;

  useEffect(() => {
    if (busy || uncertain) return;
    if (preselectedProductId) {
      setProduct(String(preselectedProductId));
      setRequestId(crypto.randomUUID());
      setMessage("");
    }
    if (preselectedBatch !== undefined && preselectedBatch !== null) {
      setBatch(preselectedBatch);
      setRequestId(crypto.randomUUID());
      setMessage("");
    }
  }, [preselectedProductId, preselectedBatch, busy, uncertain]);

  const availableBatches = useMemo(() => {
    const pid = Number(product);
    if (!pid || !batchesByProductId) return [];
    return batchesByProductId[pid] ?? [];
  }, [product, batchesByProductId]);

  const selectedBatchMeta = useMemo(() => {
    const trimmed = batch.trim();
    if (!trimmed) return null;
    return availableBatches.find((b) => b.batchNumber === trimmed) ?? null;
  }, [batch, availableBatches]);

  function changed() {
    setRequestId(crypto.randomUUID());
    setMessage("");
    setIsErrorMessage(false);
  }

  async function save() {
    if (!canAdjust || busy) return;
    setBusy(true);
    setMessage("");
    setIsErrorMessage(false);
    try {
      await apiClient.post("/pharmacy/stock/transactions", {
        drugItemId: Number(product),
        type: "ADJUST",
        quantity,
        batchNumber: batch.trim(),
        reason: reason.trim(),
        requestId,
      });
      // Retain the same request identity on an uncertain network failure.
      setUncertain(false);
      setMessage(ar ? "تم تسجيل التسوية" : "Adjustment posted");
      setQuantity("");
      setReason("");
      setRequestId(crypto.randomUUID());
      try {
        await onPosted();
      } catch {
        setMessage(
          ar
            ? "تمت التسوية؛تعذر تحديث القائمة،حدّث الصفحة"
            : "Adjustment posted; could not refresh the list",
        );
      }
    } catch (error: unknown) {
      setIsErrorMessage(true);
      const status = isAxiosError(error) ? error.response?.status : undefined;
      setUncertain(!status || status >= 500);
      const detail = isAxiosError<{ message?: string | string[] }>(error)
        ? error.response?.data?.message
        : undefined;
      setMessage(
        Array.isArray(detail)
          ? detail.join("، ")
          : detail ||
              (ar
                ? "تعذر تأكيد التسوية؛يمكن إعادة المحاولة بنفس البيانات"
                : "Could not confirm adjustment; retry with the same details"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-xl bg-slate-900/80 border border-slate-800 p-4 md:p-5 shadow-sm space-y-4">
      <div className="flex items-start gap-3">
        <div className="p-2 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-400 shrink-0">
          <SlidersHorizontal className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h2 className="font-bold text-sm md:text-base text-slate-100">
            {ar ? "تسوية مخزون الصيدلية" : "Pharmacy stock adjustment"}
          </h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            {ar
              ? "التوريد يتم عبر مستندات المشتريات والاستلام. التسوية لتشغيلة موجودة وبالوحدة الأساسية وتكلفة التقييم المعتمدة؛الموجب زيادة والسالب نقص،وليس الرصيد النهائي."
              : "Use purchasing and receiving documents for receipts. Adjust an existing batch in base units at its approved valuation cost. Positive adds, negative removes; this is a change, not the final balance."}
          </p>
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

      {!canAdjust ? (
        <p className="text-xs text-amber-400 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-2">
          {ar
            ? "يلزم امتياز تسوية مخزون الصيدلية لتسجيل تعديل"
            : "Pharmacy stock adjustment permission is required"}
        </p>
      ) : (
        <form
          className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="md:col-span-3 space-y-1 text-xs font-medium text-slate-300">
            <span>{ar ? "الدواء" : "Drug"}</span>
            <select
              required
              value={product}
              disabled={busy || uncertain}
              onChange={(e) => {
                setProduct(e.target.value);
                setBatch("");
                changed();
              }}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-sky-500"
            >
              <option value="">{ar ? "اختر الدواء" : "Select drug"}</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>

          <label className="md:col-span-3 space-y-1 text-xs font-medium text-slate-300">
            <span>{ar ? "التشغيلة الموجودة" : "Existing batch"}</span>
            <input
              required
              list="pharmacy-existing-batches"
              maxLength={100}
              value={batch}
              disabled={busy || uncertain}
              placeholder={
                availableBatches.length > 0
                  ? ar
                    ? "اختر أو اكتب رقم التشغيلة..."
                    : "Select or enter batch..."
                  : undefined
              }
              onChange={(e) => {
                setBatch(e.target.value);
                changed();
              }}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-sky-500"
            />
          </label>
          {availableBatches.length > 0 && (
            <datalist id="pharmacy-existing-batches">
              {availableBatches.map((b) => (
                <option key={b.batchNumber} value={b.batchNumber}>
                  {`${b.batchNumber} (${b.quantity.toFixed(3)})`}
                </option>
              ))}
            </datalist>
          )}

          <label className="md:col-span-2 space-y-1 text-xs font-medium text-slate-300">
            <span>{ar ? "التغير في الكمية" : "Quantity change"}</span>
            <input
              required
              type="text"
              inputMode="decimal"
              pattern="-?(0|[1-9][0-9]{0,14})(\.[0-9]{1,3})?"
              placeholder="-5 أو +10"
              value={quantity}
              disabled={busy || uncertain}
              onChange={(e) => {
                setQuantity(e.target.value);
                changed();
              }}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-sky-500"
            />
          </label>

          <label className="md:col-span-2 space-y-1 text-xs font-medium text-slate-300">
            <span>{ar ? "سبب التسوية" : "Adjustment reason"}</span>
            <input
              required
              minLength={10}
              maxLength={500}
              placeholder={ar ? "10 أحرف فأكثر..." : "Min 10 chars..."}
              value={reason}
              disabled={busy || uncertain}
              onChange={(e) => {
                setReason(e.target.value);
                changed();
              }}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-sky-500"
            />
          </label>

          <div className="md:col-span-2 flex justify-end">
            <button
              type="submit"
              disabled={
                busy ||
                !product ||
                !batch.trim() ||
                !quantity ||
                reason.trim().length < 10
              }
              className="w-full px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-slate-50 text-xs md:text-sm font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {ar ? "تسجيل التسوية" : "Post adjustment"}
            </button>
          </div>
        </form>
      )}

      {selectedBatchMeta && (
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300 bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2">
          <span>
            {ar ? "الرصيد الحالي للتشغيلة:" : "Batch balance:"}{" "}
            <strong className="font-mono text-sky-400">
              {selectedBatchMeta.quantity.toFixed(3)}
            </strong>
          </span>
          {selectedBatchMeta.expiryDate && (
            <span>
              {ar ? "الصلاحية:" : "Expiry:"}{" "}
              <strong className="font-mono text-slate-200">
                {new Date(selectedBatchMeta.expiryDate).toLocaleDateString(
                  ar ? "ar-LY-u-nu-latn" : "en-US",
                )}
              </strong>
            </span>
          )}
          {selectedBatchMeta.restrictionStatus && (
            <span className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 font-semibold">
              {selectedBatchMeta.restrictionStatus}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
