import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useSearchParams, useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  PackageX,
  RotateCcw,
  Save,
} from "lucide-react";
import { toast } from "sonner";
import { apiClient } from "../api/apiClient";
import { Money, formatMoney } from "../utils/money";

type Line = {
  id: number;
  productId: number | null;
  product?: { name: string; code: string } | null;
  quantity: number | string;
  remainingReturnQuantity: number | string;
  unitPrice: number | string;
  batchNumber: string | null;
  description: string;
};

type Invoice = {
  id: number;
  invoiceNumber: string | null;
  currency: string;
  status: string;
  discountAmount: number | string;
  vatAmount: number | string;
  supplier: { name: string; code?: string | null };
  warehouse?: { name: string } | null;
  lines: Line[];
};

const QTY_REGEX = /^(0|[1-9]\d{0,14})(\.\d{1,3})?$/;
const MAX_QTY = "999999999999.999";

export default function NewPurchaseReturnPage() {
  const { t, i18n } = useTranslation();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const invoiceId = Number(params.get("invoiceId"));
  const [reason, setReason] = useState("");
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const requestId = useRef(crypto.randomUUID());

  const query = useQuery({
    queryKey: ["purchase-return-source", invoiceId],
    enabled: Number.isSafeInteger(invoiceId) && invoiceId > 0,
    queryFn: async () =>
      (await apiClient.get<Invoice>(`/purchases/invoices/${invoiceId}`)).data,
  });

  const invoice = query.data;

  const eligible = useMemo(() => {
    if (!invoice) return false;
    return (
      invoice.currency === "LYD" &&
      Money.decimal(invoice.vatAmount ?? 0).isZero() &&
      Money.decimal(invoice.discountAmount ?? 0).isZero() &&
      ["APPROVED", "PARTIALLY_PAID", "PAID"].includes(invoice.status)
    );
  }, [invoice]);

  const { selected, valid, lineTotals, estimatedTotal } = useMemo(() => {
    if (!invoice) {
      return {
        selected: [] as Line[],
        valid: false,
        lineTotals: {} as Record<number, string>,
        estimatedTotal: "0.000",
      };
    }

    const totals: Record<number, string> = {};
    let runningTotal = Money.decimal(0);

    const allInputsValid = invoice.lines.every((l) => {
      const q = (quantities[l.id] ?? "").trim();
      if (q === "") return true;
      if (!QTY_REGEX.test(q)) return false;
      try {
        const qtyDec = Money.decimal(q);
        const remDec = Money.decimal(l.remainingReturnQuantity ?? 0);
        const maxAllowed = remDec.lt(MAX_QTY) ? remDec : Money.decimal(MAX_QTY);
        if (qtyDec.gt(maxAllowed)) return false;
        if (qtyDec.gt(0)) {
          const lineAmt = Money.toDbString(
            qtyDec.times(Money.decimal(l.unitPrice ?? 0)),
          );
          totals[l.id] = lineAmt;
          runningTotal = runningTotal.plus(lineAmt);
        }
        return true;
      } catch {
        return false;
      }
    });

    const chosen = invoice.lines.filter((l) => {
      const q = (quantities[l.id] ?? "").trim();
      if (!l.productId || !q || !QTY_REGEX.test(q)) return false;
      try {
        return Money.decimal(q).gt(0);
      } catch {
        return false;
      }
    });

    return {
      selected: chosen,
      valid: allInputsValid && chosen.length > 0,
      lineTotals: totals,
      estimatedTotal: Money.toDbString(runningTotal),
    };
  }, [invoice, quantities]);

  if (!Number.isSafeInteger(invoiceId) || invoiceId <= 0) {
    return (
      <div
        dir={i18n.dir()}
        className="p-6 max-w-2xl mx-auto text-center space-y-4 text-slate-200"
      >
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-8 space-y-3">
          <PackageX className="w-10 h-10 text-amber-400 mx-auto" />
          <p className="text-sm font-semibold">
            {t(
              "inventory.newPurchaseReturn.noInvoice",
              "يرجى تحديد فاتورة للبدء.",
            )}
          </p>
          <button
            type="button"
            onClick={() => navigate("/purchases/invoices")}
            className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-bold text-white cursor-pointer"
          >
            الذهاب إلى فواتير المشتريات
          </button>
        </div>
      </div>
    );
  }

  if (query.isPending) {
    return (
      <div
        dir={i18n.dir()}
        className="p-6 text-sm text-slate-400 text-center"
      >
        {t(
          "inventory.newPurchaseReturn.loadingInvoice",
          "جارِ تحميل الفاتورة...",
        )}
      </div>
    );
  }

  if (query.isError || !invoice) {
    return (
      <div dir={i18n.dir()} className="p-6 max-w-xl mx-auto">
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/30 bg-rose-950/30 p-5 text-sm text-rose-200 flex items-center justify-between gap-4"
        >
          <span>
            {t(
              "inventory.newPurchaseReturn.toast.loadError",
              "فشل تحميل بيانات الفاتورة.",
            )}
          </span>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-white cursor-pointer"
          >
            {t("refunds.retry", "إعادة المحاولة")}
          </button>
        </div>
      </div>
    );
  }

  const submit = async () => {
    if (busy || !eligible || !valid || reason.trim().length < 5) return;
    if (
      !window.confirm(
        t(
          "purchaseReturns.confirm",
          "تأكيد إخراج الأصناف المحددة من التشغيلات الأصلية وتسجيل إشعار دائن للمورد؟",
        ),
      )
    )
      return;
    setBusy(true);
    try {
      await apiClient.post("/purchases/returns", {
        purchaseInvoiceId: invoice.id,
        reason: reason.trim(),
        requestId: requestId.current,
        items: selected.map((l) => ({
          productId: l.productId,
          purchaseInvoiceLineId: l.id,
          quantity: Number(quantities[l.id]),
          description: l.description,
        })),
      });
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["purchase-returns"] }),
        cache.invalidateQueries({
          queryKey: ["purchase-return-source", invoice.id],
        }),
        cache.invalidateQueries({ queryKey: ["purchase-invoices"] }),
      ]);
      toast.success(
        t(
          "inventory.newPurchaseReturn.toast.success",
          "تم إنشاء مرتجع المشتريات بنجاح",
        ),
      );
      navigate("/purchases/returns");
    } catch (error: unknown) {
      toast.error(
        (error as { response?: { data?: { message?: string } } }).response?.data
          ?.message ||
          t("inventory.newPurchaseReturn.toast.error", "فشل إنشاء المرتجع"),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      dir={i18n.dir()}
      className="p-4 md:p-6 max-w-6xl mx-auto text-slate-100 space-y-5"
    >
      {/* Header */}
      <div className="saraya-card rounded-2xl border border-slate-800 bg-slate-900/80 p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
            <RotateCcw className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg md:text-xl font-extrabold text-slate-100">
              {t("inventory.newPurchaseReturn.title", "مرتجع مشتريات جديد")} #
              {invoice.invoiceNumber || invoice.id} — {invoice.supplier.name}
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              إصدار إشعار مدين ومرتجع تشغيلي موثق مرتبط بفاتورة الشراء الأصلية
              والتشغيلات
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-xs font-bold text-slate-200 cursor-pointer disabled:opacity-50"
        >
          <ArrowRight className="w-3.5 h-3.5" />
          {t("inventory.newPurchaseReturn.btn.cancel", "إلغاء")}
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-slate-400">المورد</div>
          <div className="font-bold text-slate-100 mt-1 text-sm">
            {invoice.supplier.name}
          </div>
          {invoice.supplier.code && (
            <div className="text-[11px] font-mono text-slate-500 mt-0.5">
              {invoice.supplier.code}
            </div>
          )}
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-slate-400">العملة / الحالة</div>
          <div className="font-bold text-sky-400 mt-1 text-sm font-mono">
            {invoice.currency} · {invoice.status}
          </div>
          {invoice.warehouse?.name && (
            <div className="text-[11px] text-slate-400 mt-0.5">
              {invoice.warehouse.name}
            </div>
          )}
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-slate-400">البنود المحددة للإرجاع</div>
          <div className="font-extrabold text-amber-400 mt-1 text-lg font-mono">
            {selected.length} / {invoice.lines.length}
          </div>
        </div>
        <div className="rounded-2xl border border-rose-500/30 bg-rose-950/20 p-4">
          <div className="text-rose-300/90">إجمالي المرتجع التقديري</div>
          <div
            data-testid="estimated-return-total"
            className="font-extrabold text-rose-300 mt-1 text-lg font-mono"
            dir="ltr"
          >
            {formatMoney(estimatedTotal, true, 3)}
          </div>
        </div>
      </div>

      {/* Policy Banner */}
      <div className="rounded-2xl border border-amber-500/30 bg-amber-950/20 px-4 py-3 text-xs text-amber-200 flex items-start gap-2.5 leading-relaxed">
        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
        <p>
          {t(
            "purchaseReturns.scope",
            "هذا المسار لفاتورة مخزنية معتمدة بعملة LYD دون خصم أو ضريبة. يخرج المخزون ويسجل رصيد المورد مع القيد داخل معاملة واحدة؛لا يسجل استردادًا نقديًا من المورد.",
          )}
        </p>
      </div>

      {!eligible && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs font-semibold text-rose-200"
        >
          {t(
            "purchaseReturns.unsupported",
            "هذه الفاتورة تحتاج مسار مطابقة أو توزيع خصم وضريبة قبل الإرجاع.",
          )}
        </div>
      )}

      {/* Handover Reason */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 space-y-2">
        <label className="block text-xs font-bold text-slate-200">
          {t(
            "inventory.newPurchaseReturn.reason",
            "سبب الإرجاع ومحضر تسليم البضاعة",
          )}
          <textarea
            rows={3}
            disabled={busy}
            minLength={5}
            maxLength={1000}
            placeholder="مثال: أصناف منتهية الصلاحية أو تالفة — رقم محضر التسليم واسم مندوب المورد..."
            className="mt-2 block w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-xs text-slate-100 outline-none focus:border-sky-500 disabled:opacity-60"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              requestId.current = crypto.randomUUID();
            }}
          />
        </label>
        <div className="flex justify-between text-[11px] text-slate-500">
          <span>يلزم 5 أحرف على الأقل مع توثيق مرجع تسليم البضاعة.</span>
          <span className="font-mono">{reason.trim().length} / 1000</span>
        </div>
      </div>

      {/* Lines Table */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-100">
            بنود فاتورة الشراء الأصلية
          </h2>
          <span className="text-[11px] text-slate-400">
            دقة الكمية والمبلغ: 3 منازل عشرية (LYD)
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-950/70 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-3 px-4 font-semibold">
                  {t("inventory.newPurchaseReturn.table.product", "المنتج")}
                </th>
                <th className="py-3 px-4 font-semibold">
                  {t("purchaseReturns.batch", "التشغيلة الأصلية")}
                </th>
                <th className="py-3 px-4 font-semibold">
                  {t("purchaseReturns.remaining", "الكمية المتاحة للإرجاع")}
                </th>
                <th className="py-3 px-4 font-semibold">
                  {t("inventory.newPurchaseReturn.table.price", "السعر")}
                </th>
                <th className="py-3 px-4 font-semibold w-44">
                  {t(
                    "inventory.newPurchaseReturn.table.returnedQty",
                    "الكمية المرجعة",
                  )}
                </th>
                <th className="py-3 px-4 font-semibold">قيمة المرتجع</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {invoice.lines.map((l) => {
                const lineVal = lineTotals[l.id] ?? "0.000";
                const isSelected = Money.decimal(lineVal).gt(0);
                return (
                  <tr
                    key={l.id}
                    className={
                      isSelected
                        ? "bg-rose-950/15 transition-colors"
                        : "hover:bg-slate-800/30 transition-colors"
                    }
                  >
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-100">
                        {l.product?.name || l.description}
                      </div>
                      {l.product?.code && (
                        <div className="text-[11px] font-mono text-slate-500">
                          {l.product.code}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-300">
                      <span className="px-2 py-0.5 rounded-lg bg-slate-800 border border-slate-700">
                        {l.batchNumber || "GENERAL"}
                      </span>
                    </td>
                    <td
                      className="py-3 px-4 font-mono font-bold text-emerald-400"
                      dir="ltr"
                    >
                      {Money.toFixed(l.remainingReturnQuantity ?? 0, 3)}
                    </td>
                    <td
                      className="py-3 px-4 font-mono text-slate-300"
                      dir="ltr"
                    >
                      {formatMoney(l.unitPrice, false, 3)}
                    </td>
                    <td className="py-3 px-4">
                      <input
                        aria-label={`${t("inventory.newPurchaseReturn.table.returnedQty", "الكمية المرجعة")} #${l.id}`}
                        type="number"
                        min="0"
                        max={Money.toFixed(
                          Money.decimal(l.remainingReturnQuantity ?? 0).lt(
                            MAX_QTY,
                          )
                            ? (l.remainingReturnQuantity ?? 0)
                            : MAX_QTY,
                          3,
                        )}
                        step="0.001"
                        placeholder="0.000"
                        disabled={busy || !eligible || !l.productId}
                        value={quantities[l.id] ?? ""}
                        onChange={(e) => {
                          setQuantities({
                            ...quantities,
                            [l.id]: e.target.value,
                          });
                          requestId.current = crypto.randomUUID();
                        }}
                        className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-rose-500 disabled:opacity-50"
                        dir="ltr"
                      />
                    </td>
                    <td
                      className={`py-3 px-4 font-mono font-bold ${
                        isSelected ? "text-rose-300" : "text-slate-500"
                      }`}
                      dir="ltr"
                    >
                      {formatMoney(lineVal, true, 3)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Footer Actions */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-400">
          صافي الإشعار الدائن للمورد:{" "}
          <span className="font-mono font-extrabold text-rose-300" dir="ltr">
            {formatMoney(estimatedTotal, true, 3)}
          </span>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => navigate(-1)}
            className="px-4 py-2.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 cursor-pointer disabled:opacity-50"
          >
            {t("inventory.newPurchaseReturn.btn.cancel", "إلغاء")}
          </button>
          <button
            type="button"
            disabled={busy || !eligible || !valid || reason.trim().length < 5}
            onClick={() => void submit()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-bold text-white shadow-lg shadow-rose-900/30 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Save className="w-4 h-4" />
            {t("inventory.newPurchaseReturn.btn.save", "حفظ وإصدار المرتجع")}
          </button>
        </div>
      </div>
    </section>
  );
}
