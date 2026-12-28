import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { isAxiosError } from "axios";
import {
  PackageCheck,
  RefreshCw,
  Info,
  AlertCircle,
  AlertTriangle,
  ShieldAlert,
  CheckCircle2,
} from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { procurementApi, type GoodsReceiptData } from "@/api/procurementApi";
import { apiClient } from "@/api/apiClient";

type Order = {
  id: number;
  poNumber: string | null;
  status: string;
  items: {
    id: number;
    productId: number;
    uomId: number | null;
    remainingQuantity: string;
    product: { name: string };
    uom: { name: string } | null;
  }[];
};

type Edit = { quantity: string; batchNumber: string; expiryDate: string };

const controlClass =
  "mt-1.5 block w-full bg-slate-800 border border-slate-700 text-slate-100 rounded-xl px-3.5 py-2.5 text-sm focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 outline-none transition disabled:opacity-60 disabled:cursor-not-allowed";

const cellInputClass =
  "w-full min-w-[120px] bg-slate-800 border border-slate-700 text-slate-100 rounded-lg px-3 py-2 text-sm tabular-nums focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 outline-none transition disabled:opacity-60 disabled:cursor-not-allowed";

export function CreateGoodsReceiptPage() {
  const { i18n } = useTranslation();
  const ar = i18n.language.startsWith("ar");
  const navigate = useNavigate();
  const { user, hasPermission } = useAuth();
  const canReceive =
    hasPermission("inventory:manage") ||
    user?.permissions?.includes("ADMIN_FULL_ACCESS") === true;

  const [poId, setPoId] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [notes, setNotes] = useState("");
  const [edits, setEdits] = useState<Record<number, Edit>>({});
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [retryPayload, setRetryPayload] = useState<GoodsReceiptData | null>(
    null,
  );
  const [message, setMessage] = useState("");

  const scope = [user?.id, user?.hospitalId];

  const orders = useQuery({
    queryKey: ["receipt-orders", ...scope],
    enabled: !!user,
    queryFn: async () =>
      (await apiClient.get<Order[]>("/procurement/orders")).data,
  });

  const warehouses = useQuery({
    queryKey: ["receipt-warehouses", ...scope],
    enabled: !!user,
    queryFn: async () =>
      (
        await apiClient.get<{ id: number; name: string; isActive?: boolean }[]>(
          "/inventory/warehouses",
        )
      ).data,
  });

  const order = useQuery({
    queryKey: ["receipt-order", ...scope, poId],
    enabled: !!poId && !!user,
    refetchOnWindowFocus: false,
    queryFn: async () =>
      (await apiClient.get<Order>(`/procurement/orders/${poId}`)).data,
  });

  const locked = busy || uncertain;

  function changed() {
    setRequestId(crypto.randomUUID());
    setMessage("");
  }

  function edit(id: number, key: keyof Edit, value: string) {
    setEdits((old) => ({
      ...old,
      [id]: {
        quantity: "",
        batchNumber: "",
        expiryDate: "",
        ...old[id],
        [key]: value,
      },
    }));
    changed();
  }

  const rows = order.data?.items ?? [];
  const selected = rows.filter((i) => edits[i.id]?.quantity);
  const ready =
    !!poId &&
    !!warehouseId &&
    selected.length > 0 &&
    !order.isError &&
    !!order.data &&
    ["SENT", "PARTIALLY_RECEIVED"].includes(order.data.status) &&
    selected.every(
      (i) =>
        !!i.uomId &&
        !!edits[i.id].batchNumber.trim() &&
        !!edits[i.id].expiryDate,
    );

  async function save() {
    if (!canReceive || busy || (!retryPayload && !ready)) return;
    setBusy(true);
    setMessage("");
    const payload: GoodsReceiptData = retryPayload ?? {
      poId: Number(poId),
      warehouseId: Number(warehouseId),
      requestId,
      notes: notes.trim() || undefined,
      items: selected.map((i) => ({
        purchaseOrderItemId: i.id,
        productId: i.productId,
        uomId: i.uomId!,
        quantity: edits[i.id].quantity,
        batchNumber: edits[i.id].batchNumber.trim(),
        expiryDate: new Date(edits[i.id].expiryDate).toISOString(),
      })),
    };
    try {
      await procurementApi.createGRN(payload);
      setRetryPayload(null);
      setUncertain(false);
      navigate("/inventory/dashboard");
    } catch (error: unknown) {
      const status = isAxiosError(error) ? error.response?.status : undefined;
      setUncertain(!status || status >= 500);
      setRetryPayload(!status || status >= 500 ? payload : null);
      const text = isAxiosError<{ message?: string | string[] }>(error)
        ? error.response?.data?.message
        : undefined;
      setMessage(
        Array.isArray(text)
          ? text.join("، ")
          : text ||
              (ar
                ? "تعذر تأكيد الاستلام؛أعد المحاولة بنفس البيانات"
                : "Could not confirm receipt; retry with the same details"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="p-4 md:p-6 space-y-5 text-slate-100"
      dir={ar ? "rtl" : "ltr"}
    >
      {/* Unified Header Card */}
      <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
        <div className="flex items-center gap-3.5">
          <div className="p-3 rounded-xl bg-emerald-500/15 text-emerald-400 border border-emerald-500/25">
            <PackageCheck className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl md:text-2xl font-bold text-slate-100">
              {ar ? "استلام أمر شراء" : "Receive a purchase order"}
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              {ar
                ? "إثبات استلام بضاعة (GRN) مرتبط بأمر شراء معتمد"
                : "Record a goods receipt note (GRN) against an approved purchase order"}
            </p>
          </div>
        </div>

        <div className="flex items-start gap-2.5 rounded-xl bg-sky-500/10 border border-sky-500/25 px-4 py-3 text-sm text-sky-300">
          <Info className="h-4 w-4 shrink-0 mt-0.5" />
          <p>
            {ar
              ? "استلم من بنود الطلب المعتمدة وبوحدتها فقط. اترك كمية البند فارغة إذا لم يصل؛ لا تضاف أصناف خارج أمر الشراء."
              : "Receive only ordered lines in their ordered unit. Leave a quantity empty when a line was not delivered; unrelated products cannot be added."}
          </p>
        </div>
      </div>

      {message && (
        <div
          role="alert"
          className="flex items-center gap-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 px-4 py-3 text-sm text-rose-300"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <p>{message}</p>
        </div>
      )}

      {!canReceive ? (
        <div className="saraya-card bg-slate-900 border border-amber-500/30 rounded-2xl p-6 flex items-center gap-3 text-amber-400">
          <ShieldAlert className="h-5 w-5 shrink-0" />
          <p className="text-sm font-medium">
            {ar
              ? "صلاحية إدارة المخزون مطلوبة للاستلام"
              : "Inventory management permission is required"}
          </p>
        </div>
      ) : (
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {/* Order & Warehouse Selector Card */}
          <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="block text-sm font-medium text-slate-300">
                <span>{ar ? "أمر الشراء" : "Purchase order"}</span>
                <select
                  required
                  value={poId}
                  disabled={locked || orders.isError}
                  onChange={(e) => {
                    setPoId(e.target.value);
                    setEdits({});
                    changed();
                  }}
                  className={controlClass}
                >
                  <option value="">{ar ? "اختر الطلب" : "Select order"}</option>
                  {orders.data
                    ?.filter((p) =>
                      ["SENT", "PARTIALLY_RECEIVED"].includes(p.status),
                    )
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.poNumber || `#${p.id}`}
                      </option>
                    ))}
                </select>
              </label>

              <label className="block text-sm font-medium text-slate-300">
                <span>{ar ? "المخزن المستلم" : "Receiving warehouse"}</span>
                <select
                  required
                  value={warehouseId}
                  disabled={locked || warehouses.isError}
                  onChange={(e) => {
                    setWarehouseId(e.target.value);
                    changed();
                  }}
                  className={controlClass}
                >
                  <option value="">
                    {ar ? "اختر المخزن" : "Select warehouse"}
                  </option>
                  {warehouses.data
                    ?.filter((w) => w.isActive !== false)
                    .map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                </select>
              </label>
            </div>

            {(order.isFetching || poId) && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800">
                <div className="text-xs text-slate-400">
                  {order.isFetching ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-800 border border-slate-700 text-slate-300">
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      {ar ? "جارٍ تحميل الطلب" : "Loading order"}
                    </span>
                  ) : (
                    <span>
                      {ar
                        ? `عدد البنود: ${rows.length} — المحدد للاستلام: ${selected.length}`
                        : `Lines: ${rows.length} — Selected to receive: ${selected.length}`}
                    </span>
                  )}
                </div>

                {poId && (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => {
                      changed();
                      void order.refetch();
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {ar ? "تحديث متبقي الطلب" : "Refresh remaining quantities"}
                  </button>
                )}
              </div>
            )}

            {(orders.isError || order.isError || warehouses.isError) && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-xl bg-rose-500/10 border border-rose-500/30 px-4 py-2.5 text-sm text-rose-300"
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <p>
                  {ar
                    ? "تعذر تحميل بيانات الاستلام"
                    : "Could not load receiving data"}
                </p>
              </div>
            )}
          </div>

          {/* Items Receiving Table Card */}
          <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-start">
                <thead className="bg-slate-800/60 border-b border-slate-800 text-xs font-semibold text-slate-400 whitespace-nowrap">
                  <tr>
                    {(ar
                      ? [
                          "الصنف",
                          "الوحدة المعتمدة",
                          "المتبقي",
                          "الكمية الواصلة",
                          "التشغيلة",
                          "الصلاحية",
                        ]
                      : [
                          "Product",
                          "Ordered unit",
                          "Remaining",
                          "Received quantity",
                          "Batch",
                          "Expiry",
                        ]
                    ).map((h) => (
                      <th className="px-4 py-3.5 text-start" key={h}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-4 py-12 text-center text-slate-400 text-sm"
                      >
                        {poId
                          ? order.isFetching
                            ? ar
                              ? "جارٍ تحميل بنود أمر الشراء..."
                              : "Loading purchase order lines..."
                            : ar
                              ? "لا توجد بنود متاحة للاستلام في هذا الطلب"
                              : "No items available to receive on this order"
                          : ar
                            ? "اختر أمر الشراء أعلاه لعرض البنود المعتمدة للاستلام"
                            : "Select a purchase order above to display approved lines for receiving"}
                      </td>
                    </tr>
                  ) : (
                    rows.map((i) => (
                      <tr
                        key={i.id}
                        className="hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="px-4 py-3.5 font-medium text-slate-100">
                          {i.product.name}
                        </td>
                        <td className="px-4 py-3.5 text-slate-300 whitespace-nowrap">
                          {i.uom?.name || "—"}
                        </td>
                        <td className="px-4 py-3.5 font-mono font-semibold text-sky-400 tabular-nums whitespace-nowrap">
                          {i.remainingQuantity}
                        </td>
                        <td className="px-4 py-3.5">
                          <input
                            aria-label={`Quantity ${i.id}`}
                            type="text"
                            inputMode="decimal"
                            pattern="(0|[1-9][0-9]{0,14})(\.[0-9]{1,3})?"
                            disabled={locked}
                            value={edits[i.id]?.quantity ?? ""}
                            onChange={(e) =>
                              edit(i.id, "quantity", e.target.value)
                            }
                            placeholder="0.000"
                            className={cellInputClass}
                          />
                        </td>
                        <td className="px-4 py-3.5">
                          <input
                            aria-label={`Batch ${i.id}`}
                            maxLength={100}
                            disabled={locked}
                            value={edits[i.id]?.batchNumber ?? ""}
                            onChange={(e) =>
                              edit(i.id, "batchNumber", e.target.value)
                            }
                            placeholder={ar ? "رقم التشغيلة" : "Batch no."}
                            className={cellInputClass}
                          />
                        </td>
                        <td className="px-4 py-3.5">
                          <input
                            aria-label={`Expiry ${i.id}`}
                            type="date"
                            disabled={locked}
                            value={edits[i.id]?.expiryDate ?? ""}
                            onChange={(e) =>
                              edit(i.id, "expiryDate", e.target.value)
                            }
                            className={cellInputClass}
                          />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Notes & Confirmation Card */}
          <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
            <label className="block text-sm font-medium text-slate-300">
              <span>{ar ? "ملاحظات" : "Notes"}</span>
              <input
                maxLength={500}
                value={notes}
                disabled={locked}
                onChange={(e) => {
                  setNotes(e.target.value);
                  changed();
                }}
                placeholder={
                  ar
                    ? "ملاحظات اختيارية حول الاستلام أو حالة الشحنة..."
                    : "Optional notes about the delivery..."
                }
                className={controlClass}
              />
            </label>

            {uncertain && (
              <div className="flex items-start gap-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 px-4 py-3 text-sm text-amber-300">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <p>
                  {ar
                    ? "لم تتأكد النتيجة؛ مرجع العملية"
                    : "Uncertain result; operation reference"}
                  : <span className="font-mono font-semibold">{requestId}</span>
                </p>
              </div>
            )}

            <div className="flex justify-end pt-2 border-t border-slate-800">
              <button
                type="submit"
                disabled={busy || (!retryPayload && !ready)}
                className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <CheckCircle2 className="h-4 w-4" />
                {ar ? "تأكيد الاستلام" : "Confirm receipt"}
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
