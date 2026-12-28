import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Snowflake,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { apiClient } from "../../api/apiClient";
import { useAuthStore } from "../../stores/authStore";
import { Money } from "../../utils/money";

type WardStockReturnRow = {
  id: number;
  wardId: number | null;
  warehouseId: number;
  productId: number;
  batchNumber: string | null;
  expiryDate: string | null;
  quantity: string | number;
  reason: string;
  sealIntact: boolean;
  coldChainMaintained: boolean;
  status: "PENDING_PHARMACIST" | "APPROVED_RESTOCKED" | "REJECTED_DESTROY";
  requestedById: number;
  reviewedById: number | null;
  reviewNotes: string | null;
  createdAt: string;
  reviewedAt: string | null;
  ward?: { id: number; name: string } | null;
  warehouse?: { id: number; name: string } | null;
  product?: { id: number; code: string; name: string } | null;
  requestedBy?: { id: number; fullName: string } | null;
  reviewedBy?: { id: number; fullName: string } | null;
};

type WardReturnLookups = {
  warehouses: { id: number; code: string | null; name: string }[];
  products: {
    id: number;
    code: string;
    name: string;
    type: string;
    costPrice: string;
  }[];
  wards: { id: number; name: string }[];
};

const STATUS_META: Record<
  WardStockReturnRow["status"],
  { label: string; cls: string }
> = {
  PENDING_PHARMACIST: {
    label: "بانتظار اعتماد الصيدلي",
    cls: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  },
  APPROVED_RESTOCKED: {
    label: "معتمد ومُعاد للمخزون",
    cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  REJECTED_DESTROY: {
    label: "مرفوض ومحوّل للإتلاف",
    cls: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  },
};

function fmtDate(iso?: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("ar-LY-u-nu-latn", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function evaluateSafety(input: {
  sealIntact: boolean;
  coldChainMaintained: boolean;
  expiryDate?: string | null;
}) {
  const reasons: string[] = [];
  if (!input.sealIntact) {
    reasons.push("الختم الأصلي مفتوح أو تالف");
  }
  if (!input.coldChainMaintained) {
    reasons.push("انقطاع سلسلة التبريد أو ظروف الحفظ");
  }
  if (input.expiryDate) {
    const exp = new Date(input.expiryDate);
    if (!Number.isNaN(exp.getTime()) && exp.getTime() <= Date.now()) {
      reasons.push("تاريخ الصلاحية منتهٍ");
    }
  }
  return { eligible: reasons.length === 0, reasons };
}

export function WardStockReturnsPage() {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const canManage =
    !!user?.roles.includes("ADMIN") ||
    !!user?.permissions.some((p) =>
      [
        "ADMIN_FULL_ACCESS",
        "inventory:manage",
        "pharmacy:manage",
      ].includes(p),
    );

  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [reviewRow, setReviewRow] = useState<WardStockReturnRow | null>(null);

  // Create form state
  const [warehouseId, setWarehouseId] = useState("");
  const [wardId, setWardId] = useState("");
  const [productId, setProductId] = useState("");
  const [batchNumber, setBatchNumber] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [sealIntact, setSealIntact] = useState(true);
  const [coldChainMaintained, setColdChainMaintained] = useState(true);

  // Review modal state
  const [reviewNotes, setReviewNotes] = useState("");

  const returnsQuery = useQuery({
    queryKey: ["ward-stock-returns"],
    queryFn: async () =>
      (
        await apiClient.get<WardStockReturnRow[]>(
          "/inventory/governance/ward-returns",
        )
      ).data,
  });

  const lookupsQuery = useQuery({
    queryKey: ["ward-stock-return-lookups"],
    queryFn: async () =>
      (
        await apiClient.get<WardReturnLookups>(
          "/inventory/governance/ward-returns/lookups",
        )
      ).data,
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      return apiClient.post("/inventory/governance/ward-returns", {
        warehouseId: Number(warehouseId),
        ...(wardId ? { wardId: Number(wardId) } : {}),
        productId: Number(productId),
        ...(batchNumber.trim() ? { batchNumber: batchNumber.trim() } : {}),
        ...(expiryDate ? { expiryDate: `${expiryDate}T00:00:00.000Z` } : {}),
        quantity: Number(quantity),
        reason: reason.trim(),
        sealIntact,
        coldChainMaintained,
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["ward-stock-returns"] });
      toast.success("تم تسجيل طلب مرتجع العنبر بنجاح");
      setCreateOpen(false);
      setWarehouseId("");
      setWardId("");
      setProductId("");
      setBatchNumber("");
      setExpiryDate("");
      setQuantity("");
      setReason("");
      setSealIntact(true);
      setColdChainMaintained(true);
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { message?: string } } })
        .response?.data?.message;
      toast.error(msg || "تعذر تسجيل طلب مرتجع العنبر");
    },
  });

  const reviewMutation = useMutation({
    mutationFn: async (input: {
      id: number;
      decision: "APPROVE_RESTOCK" | "REJECT_DESTROY";
    }) =>
      apiClient.post(`/inventory/governance/ward-returns/${input.id}/review`, {
        decision: input.decision,
        ...(reviewNotes.trim() ? { reviewNotes: reviewNotes.trim() } : {}),
      }),
    onSuccess: async (_res, vars) => {
      await queryClient.invalidateQueries({ queryKey: ["ward-stock-returns"] });
      toast.success(
        vars.decision === "APPROVE_RESTOCK"
          ? "تم اعتماد المرتجع وإعادة الصنف للمخزون"
          : "تم رفض المرتجع وتحويله للإتلاف الدوائي",
      );
      setReviewRow(null);
      setReviewNotes("");
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { message?: string } } })
        .response?.data?.message;
      toast.error(msg || "تعذر تنفيذ قرار المراجعة");
    },
  });

  const allRows = useMemo(() => returnsQuery.data ?? [], [returnsQuery.data]);
  const counts = useMemo(
    () => ({
      total: allRows.length,
      pending: allRows.filter((r) => r.status === "PENDING_PHARMACIST").length,
      restocked: allRows.filter((r) => r.status === "APPROVED_RESTOCKED")
        .length,
      destroyed: allRows.filter((r) => r.status === "REJECTED_DESTROY").length,
    }),
    [allRows],
  );

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRows.filter((row) => {
      if (statusFilter !== "ALL" && row.status !== statusFilter) return false;
      if (!q) return true;
      return [
        String(row.id),
        row.product?.name ?? "",
        row.product?.code ?? "",
        row.batchNumber ?? "",
        row.ward?.name ?? "",
        row.warehouse?.name ?? "",
        row.reason ?? "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [allRows, statusFilter, search]);

  const draftSafety = evaluateSafety({
    sealIntact,
    coldChainMaintained,
    expiryDate: expiryDate || null,
  });

  const createValid =
    Number(warehouseId) > 0 &&
    Number(productId) > 0 &&
    /^(0|[1-9]\d{0,14})(\.\d{1,3})?$/.test(quantity.trim()) &&
    Number(quantity) > 0 &&
    reason.trim().length >= 3;

  const reviewIsSelf =
    reviewRow !== null && user?.id !== undefined && reviewRow.requestedById === user.id;
  const reviewSafety = reviewRow
    ? evaluateSafety({
        sealIntact: reviewRow.sealIntact,
        coldChainMaintained: reviewRow.coldChainMaintained,
        expiryDate: reviewRow.expiryDate,
      })
    : { eligible: false, reasons: [] as string[] };

  return (
    <section dir="rtl" className="p-4 md:p-6 space-y-5 text-slate-100">
      {/* Header */}
      <div className="saraya-card rounded-2xl border border-slate-800 bg-slate-900/80 p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-teal-500/15 border border-teal-500/30 flex items-center justify-center text-teal-400">
            <RotateCcw className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg md:text-xl font-extrabold text-slate-100">
              مرتجعات العنابر والأدوية للصيدلية (JCI MMU.3)
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              دورة إرجاع الأدوية والمستلزمات من العنابر مع فحص الختم وسلسلة
              التبريد واعتماد الصيدلي المستقل (4 عيون) والقيد المحاسبي
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void returnsQuery.refetch()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-xs font-bold text-slate-200 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            تحديث
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-xs font-bold text-white cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              طلب مرتجع دواء من العنبر
            </button>
          )}
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-slate-400">إجمالي الطلبات</div>
            <div className="text-2xl font-extrabold font-mono mt-1">
              {counts.total}
            </div>
          </div>
          <ClipboardCheck className="w-5 h-5 text-sky-400" />
        </div>
        <div className="rounded-2xl border border-amber-500/25 bg-slate-900/80 p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-slate-400">بانتظار اعتماد الصيدلي</div>
            <div className="text-2xl font-extrabold font-mono text-amber-300 mt-1">
              {counts.pending}
            </div>
          </div>
          <Clock className="w-5 h-5 text-amber-400" />
        </div>
        <div className="rounded-2xl border border-emerald-500/25 bg-slate-900/80 p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-slate-400">معتمد ومُعاد للمخزون</div>
            <div className="text-2xl font-extrabold font-mono text-emerald-400 mt-1">
              {counts.restocked}
            </div>
          </div>
          <CheckCircle2 className="w-5 h-5 text-emerald-400" />
        </div>
        <div className="rounded-2xl border border-rose-500/25 bg-slate-900/80 p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-slate-400">مرفوض ومحوّل للإتلاف</div>
            <div className="text-2xl font-extrabold font-mono text-rose-300 mt-1">
              {counts.destroyed}
            </div>
          </div>
          <Trash2 className="w-5 h-5 text-rose-400" />
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap gap-1.5">
          {[
            { key: "ALL", label: "الكل" },
            { key: "PENDING_PHARMACIST", label: "بانتظار الصيدلي" },
            { key: "APPROVED_RESTOCKED", label: "مُعاد للمخزون" },
            { key: "REJECTED_DESTROY", label: "محوّل للإتلاف" },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key)}
              className={`px-3 py-1.5 rounded-xl border font-bold cursor-pointer transition-colors ${
                statusFilter === tab.key
                  ? "bg-teal-600/25 border-teal-500/50 text-teal-200"
                  : "bg-slate-950/60 border-slate-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <label className="relative block w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-500 absolute right-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث بالصنف أو التشغيلة أو العنبر أو السبب..."
            className="w-full rounded-xl border border-slate-700 bg-slate-950 pr-9 pl-3 py-2 text-slate-100 outline-none focus:border-teal-500"
          />
        </label>
      </div>

      {/* Table */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 overflow-hidden">
        {returnsQuery.isPending ? (
          <div className="p-8 text-center text-sm text-slate-400">
            جارٍ تحميل مرتجعات العنابر...
          </div>
        ) : returnsQuery.isError ? (
          <div role="alert" className="p-6 text-center text-sm text-rose-300">
            تعذر تحميل مرتجعات العنابر.
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-400">
            لا توجد طلبات مرتجعات عنابر مطابقة للبحث الحالي.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-950/70 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-3 px-4 font-semibold">#</th>
                  <th className="py-3 px-4 font-semibold">التاريخ</th>
                  <th className="py-3 px-4 font-semibold">العنبر / المخزن</th>
                  <th className="py-3 px-4 font-semibold">الصنف</th>
                  <th className="py-3 px-4 font-semibold">التشغيلة / الصلاحية</th>
                  <th className="py-3 px-4 font-semibold">الكمية</th>
                  <th className="py-3 px-4 font-semibold">فحص السلامة</th>
                  <th className="py-3 px-4 font-semibold">مقدّم الطلب / المراجع</th>
                  <th className="py-3 px-4 font-semibold">الحالة</th>
                  <th className="py-3 px-4 font-semibold">الإجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredRows.map((row) => {
                  const meta = STATUS_META[row.status];
                  const safety = evaluateSafety({
                    sealIntact: row.sealIntact,
                    coldChainMaintained: row.coldChainMaintained,
                    expiryDate: row.expiryDate,
                  });
                  return (
                    <tr
                      key={row.id}
                      className="hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-4 font-mono font-bold">
                        #{row.id}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-300">
                        {fmtDate(row.createdAt)}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-100">
                          {row.ward?.name || "غير محدد"}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {row.warehouse?.name || "—"}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-100">
                          {row.product?.name || "—"}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">
                          {row.product?.code}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-300">
                        <div>{row.batchNumber || "—"}</div>
                        <div className="text-[10px] text-slate-500">
                          {fmtDate(row.expiryDate)}
                        </div>
                      </td>
                      <td
                        className="py-3 px-4 font-mono font-bold text-teal-300"
                        dir="ltr"
                      >
                        {Money.toFixed(row.quantity ?? 0, 3)}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-col gap-1">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold w-fit ${
                              row.sealIntact
                                ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30"
                                : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                            }`}
                          >
                            {row.sealIntact ? "ختم سليم" : "ختم مفتوح"}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold w-fit ${
                              row.coldChainMaintained
                                ? "bg-sky-500/10 text-sky-300 border-sky-500/30"
                                : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                            }`}
                          >
                            <Snowflake className="w-2.5 h-2.5" />
                            {row.coldChainMaintained
                              ? "تبريد سليم"
                              : "تبريد مختل"}
                          </span>
                          {!safety.eligible && row.expiryDate && (
                            <span className="text-[10px] text-rose-300 font-semibold">
                              غير مؤهل للإرجاع
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-[11px]">
                        <div className="text-slate-200">
                          {row.requestedBy?.fullName || "—"}
                        </div>
                        <div className="text-slate-500">
                          {row.reviewedBy?.fullName || "بانتظار المراجعة"}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full border text-[11px] font-bold ${meta.cls}`}
                        >
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        {row.status === "PENDING_PHARMACIST" && canManage ? (
                          <button
                            type="button"
                            onClick={() => {
                              setReviewRow(row);
                              setReviewNotes("");
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 text-amber-200 font-bold cursor-pointer"
                          >
                            مراجعة الصيدلي (4 عيون)
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-500">
                            {row.reviewNotes || "مكتمل"}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Request Modal */}
      {createOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (createValid) createMutation.mutate();
            }}
            className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-4 text-xs shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="text-base font-extrabold text-slate-100">
                طلب مرتجع دواء من العنبر
              </h2>
              <button
                type="button"
                aria-label="إغلاق"
                onClick={() => setCreateOpen(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="block font-semibold text-slate-300">
                المخزن / الصيدلية المستلمة *
                <select
                  required
                  value={warehouseId}
                  onChange={(e) => setWarehouseId(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-teal-500"
                >
                  <option value="">— اختر المخزن —</option>
                  {(lookupsQuery.data?.warehouses ?? []).map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block font-semibold text-slate-300">
                العنبر (اختياري)
                <select
                  value={wardId}
                  onChange={(e) => setWardId(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-teal-500"
                >
                  <option value="">— اختر العنبر —</option>
                  {(lookupsQuery.data?.wards ?? []).map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="md:col-span-2 block font-semibold text-slate-300">
                الصنف الدوائي / المستلزم *
                <select
                  required
                  value={productId}
                  onChange={(e) => setProductId(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-teal-500"
                >
                  <option value="">— اختر الصنف —</option>
                  {(lookupsQuery.data?.products ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.code})
                    </option>
                  ))}
                </select>
              </label>

              <label className="block font-semibold text-slate-300">
                رقم التشغيلة (Batch)
                <input
                  type="text"
                  maxLength={80}
                  value={batchNumber}
                  onChange={(e) => setBatchNumber(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-slate-100 outline-none focus:border-teal-500"
                />
              </label>

              <label className="block font-semibold text-slate-300">
                تاريخ الصلاحية
                <input
                  type="date"
                  value={expiryDate}
                  onChange={(e) => setExpiryDate(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-teal-500"
                />
              </label>

              <label className="block font-semibold text-slate-300">
                الكمية المرجعة (3 خانات) *
                <input
                  required
                  type="number"
                  min="0.001"
                  step="0.001"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  dir="ltr"
                  className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-slate-100 outline-none focus:border-teal-500"
                />
              </label>

              <label className="block font-semibold text-slate-300">
                سبب الإرجاع *
                <input
                  required
                  minLength={3}
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="مثال: تغيير الخطة العلاجية أو خروج المريض"
                  className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-teal-500"
                />
              </label>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-2.5">
              <div className="font-bold text-slate-200">
                قائمة فحص السلامة الدوائية (JCI MMU.3)
              </div>
              <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sealIntact}
                  onChange={(e) => setSealIntact(e.target.checked)}
                />
                <span>الختم الأصلي سليم ولم يُفتح</span>
              </label>
              <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={coldChainMaintained}
                  onChange={(e) => setColdChainMaintained(e.target.checked)}
                />
                <span>سلسلة التبريد وظروف الحفظ سليمة</span>
              </label>
              {!draftSafety.eligible && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-rose-200 flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>
                    تنبيه سلامة: لن يُسمح بإعادة الصنف للمخزون وسيتحول للإتلاف —{" "}
                    {draftSafety.reasons.join("، ")}.
                  </span>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 font-bold text-slate-200 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={!createValid || createMutation.isPending}
                className="px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 font-bold text-white cursor-pointer disabled:opacity-40"
              >
                تسجيل طلب المرتجع
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Pharmacist 4-Eyes Review Modal */}
      {reviewRow && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-xl rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-4 text-xs shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-base font-extrabold text-slate-100">
                  مراجعة الصيدلي (4 عيون) — مرتجع #{reviewRow.id}
                </h2>
                <p className="text-slate-400 mt-0.5">
                  {reviewRow.product?.name} ·{" "}
                  {Money.toFixed(reviewRow.quantity, 3)} وحدة
                </p>
              </div>
              <button
                type="button"
                aria-label="إغلاق"
                onClick={() => setReviewRow(null)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-1">
              <div>
                <strong>مقدّم الطلب:</strong>{" "}
                {reviewRow.requestedBy?.fullName || `#${reviewRow.requestedById}`}
              </div>
              <div>
                <strong>السبب:</strong> {reviewRow.reason}
              </div>
              <div>
                <strong>التشغيلة / الصلاحية:</strong>{" "}
                {reviewRow.batchNumber || "—"} / {fmtDate(reviewRow.expiryDate)}
              </div>
            </div>

            {reviewIsSelf && (
              <div
                role="alert"
                className="rounded-xl border border-amber-500/40 bg-amber-950/30 p-3 text-amber-200 flex items-start gap-2"
              >
                <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  يشترط اعتماد صيدلي مستقل مختلف عن مقدم الطلب (4 عيون). لا
                  يمكنك البتّ في طلب أنشأته بنفسك.
                </span>
              </div>
            )}

            {!reviewSafety.eligible && (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-3 text-rose-200 flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>
                  حظر سلامة دوائية (JCI MMU.3): لا يمكن إعادة الصنف للمخزون —{" "}
                  {reviewSafety.reasons.join("، ")}. يجب رفضه وتحويله للإتلاف.
                </span>
              </div>
            )}

            <label className="block font-semibold text-slate-300">
              ملاحظات الصيدلي المراجع
              <textarea
                rows={3}
                maxLength={1000}
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                placeholder="توثيق حالة العبوة أو مسار الإتلاف الدوائي..."
                className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-teal-500"
              />
            </label>

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={reviewIsSelf || reviewMutation.isPending}
                onClick={() =>
                  reviewMutation.mutate({
                    id: reviewRow.id,
                    decision: "REJECT_DESTROY",
                  })
                }
                className="px-4 py-2 rounded-xl bg-rose-700 hover:bg-rose-600 font-bold text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                رفض وتحويل للإتلاف الدوائي
              </button>
              <button
                type="button"
                disabled={
                  reviewIsSelf ||
                  !reviewSafety.eligible ||
                  reviewMutation.isPending
                }
                onClick={() =>
                  reviewMutation.mutate({
                    id: reviewRow.id,
                    decision: "APPROVE_RESTOCK",
                  })
                }
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 font-bold text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                اعتماد وإعادة للمخزون
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
export default WardStockReturnsPage;
