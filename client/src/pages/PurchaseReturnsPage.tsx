import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import {
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { apiClient } from "../api/apiClient";
import { Money, formatMoney } from "../utils/money";

type PurchaseReturnLineSummary = {
  id: number;
  productId: number;
  quantity: string;
  unitPrice: string;
  totalAmount: string;
  product?: { id: number; code: string; name: string } | null;
};

type PurchaseReturnItem = {
  id: number;
  supplierId: number;
  purchaseInvoiceId: number;
  returnDate: string;
  status: "DRAFT" | "COMPLETED" | "CANCELLED";
  reason: string | null;
  totalAmount: string;
  vatAmount: string;
  netAmount: string;
  currency: string;
  createdBy?: { id: number; fullName: string } | null;
  supplier: { id: number; name: string; code: string | null };
  purchaseInvoice: {
    id: number;
    invoiceNumber: string | null;
    currency: string;
    warehouse?: { id: number; name: string } | null;
  };
  accountingEntry?: { id: number; entryDate: string; postingKey: string | null } | null;
  lines: PurchaseReturnLineSummary[];
};

type PurchaseReturnsListResponse = {
  items: PurchaseReturnItem[];
  meta: {
    totalCount: number;
    page: number;
    limit: number;
    totalPages: number;
  };
  summary: {
    totalReturnsCount: number;
    completedCount: number;
    totalReturnedAmount: string;
  };
};

type PurchaseReturnDetail = Omit<
  PurchaseReturnItem,
  "accountingEntry" | "lines"
> & {
  amountInWords: string;
  dinarPart: string;
  dirhamPart: string;
  accountingEntry?: {
    id: number;
    entryDate: string;
    description: string | null;
    lines: {
      id: number;
      debit: string;
      credit: string;
      account: { id: number; code: string; name: string };
    }[];
  } | null;
  lines: {
    id: number;
    productId: number;
    quantity: string;
    unitPrice: string;
    totalAmount: string;
    description: string | null;
    product?: { id: number; code: string; name: string } | null;
    purchaseInvoiceLine?: {
      id: number;
      batchNumber: string | null;
      expiryDate: string | null;
    } | null;
    productStock?: {
      id: number;
      batchNumber: string | null;
      expiryDate: string | null;
    } | null;
  }[];
};

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  COMPLETED: {
    label: "مكتمل ومرحل",
    cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  DRAFT: {
    label: "مسودة",
    cls: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  },
  CANCELLED: {
    label: "ملغى",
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

export default function PurchaseReturnsPage() {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("ALL");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const listQuery = useQuery({
    queryKey: ["purchase-returns", { search, status, fromDate, toDate, page }],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (search.trim()) params.set("search", search.trim());
      if (status !== "ALL") params.set("status", status);
      if (fromDate) params.set("fromDate", fromDate);
      if (toDate) params.set("toDate", toDate);
      params.set("page", String(page));
      params.set("limit", "20");
      return (
        await apiClient.get<PurchaseReturnsListResponse>(
          `/purchases/returns?${params.toString()}`,
        )
      ).data;
    },
  });

  const detailQuery = useQuery({
    queryKey: ["purchase-return-detail", selectedId],
    enabled: selectedId !== null,
    queryFn: async () =>
      (await apiClient.get<PurchaseReturnDetail>(`/purchases/returns/${selectedId}`))
        .data,
  });

  const items = listQuery.data?.items ?? [];
  const summary = listQuery.data?.summary ?? {
    totalReturnsCount: 0,
    completedCount: 0,
    totalReturnedAmount: "0.000",
  };
  const meta = listQuery.data?.meta ?? {
    totalCount: 0,
    page: 1,
    limit: 20,
    totalPages: 1,
  };

  const exportCsv = () => {
    if (!items.length) {
      toast.info("لا توجد بيانات للتصدير");
      return;
    }
    const header = [
      "رقم المرتجع",
      "التاريخ",
      "المورد",
      "رقم الفاتورة",
      "المخزن",
      "عدد البنود",
      "صافي المرتجع (LYD)",
      "رقم القيد",
      "الحالة",
      "السبب",
    ];
    const rows = items.map((r) => [
      r.id,
      fmtDate(r.returnDate),
      r.supplier.name,
      r.purchaseInvoice.invoiceNumber || `#${r.purchaseInvoiceId}`,
      r.purchaseInvoice.warehouse?.name || "",
      r.lines.length,
      Money.toFixed(r.netAmount, 3),
      r.accountingEntry?.id ?? "",
      STATUS_BADGE[r.status]?.label || r.status,
      (r.reason ?? "").replace(/"/g, '""'),
    ]);
    const csv =
      "\uFEFF" +
      [header, ...rows]
        .map((row) => row.map((cell) => `"${String(cell)}"`).join(","))
        .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `purchase-returns-page-${meta.page}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section dir="rtl" className="p-4 md:p-6 space-y-5 text-slate-100">
      {/* Header */}
      <div className="saraya-card rounded-2xl border border-slate-800 bg-slate-900/80 p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
            <RotateCcw className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg md:text-xl font-extrabold text-slate-100">
              مرتجعات المشتريات وإشعارات الموردين
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              سجل الإشعارات المدينة المرتبطة بفواتير الشراء والتشغيلات والقيود
              المحاسبية المتوازنة
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void listQuery.refetch()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-xs font-bold text-slate-200 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            تحديث
          </button>
          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-xs font-bold text-slate-200 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            تصدير CSV
          </button>
          <button
            type="button"
            onClick={() => navigate("/purchases/invoices")}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-bold text-white cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            اختيار فاتورة شراء للمرتجع
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-slate-400">إجمالي المرتجعات</div>
            <div className="text-2xl font-extrabold text-slate-100 mt-1 font-mono">
              {summary.totalReturnsCount}
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-sky-500/10 border border-sky-500/20 flex items-center justify-center text-sky-400">
            <FileText className="w-5 h-5" />
          </div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-slate-400">المرتجعات المكتملة</div>
            <div className="text-2xl font-extrabold text-emerald-400 mt-1 font-mono">
              {summary.completedCount}
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
            <CheckCircle2 className="w-5 h-5" />
          </div>
        </div>
        <div className="rounded-2xl border border-rose-500/25 bg-slate-900/80 p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-slate-400">
              إجمالي قيمة المرتجعات المكتملة
            </div>
            <div
              className="text-2xl font-extrabold text-rose-300 mt-1 font-mono"
              dir="ltr"
            >
              {formatMoney(summary.totalReturnedAmount, true, 3)}
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-rose-500/10 border border-rose-500/20 flex items-center justify-center text-rose-400">
            <RotateCcw className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
        <label className="lg:col-span-2 relative block">
          <Search className="w-4 h-4 text-slate-500 absolute right-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="ابحث بالمورد أو رقم المرتجع أو رقم الفاتورة أو السبب..."
            className="w-full rounded-xl border border-slate-700 bg-slate-950 pr-9 pl-3 py-2 text-slate-100 outline-none focus:border-sky-500"
          />
        </label>
        <select
          aria-label="تصفية حسب الحالة"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
        >
          <option value="ALL">كل الحالات</option>
          <option value="COMPLETED">مكتمل ومرحل</option>
          <option value="DRAFT">مسودة</option>
          <option value="CANCELLED">ملغى</option>
        </select>
        <input
          aria-label="من تاريخ"
          type="date"
          value={fromDate}
          onChange={(e) => {
            setFromDate(e.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
        />
        <input
          aria-label="إلى تاريخ"
          type="date"
          value={toDate}
          onChange={(e) => {
            setToDate(e.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
        />
      </div>

      {/* Table */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 overflow-hidden">
        {listQuery.isPending ? (
          <div className="p-8 text-center text-sm text-slate-400">
            جارٍ تحميل سجل مرتجعات المشتريات...
          </div>
        ) : listQuery.isError ? (
          <div
            role="alert"
            className="p-6 text-center text-sm text-rose-300 space-y-3"
          >
            <p>تعذر تحميل سجل مرتجعات المشتريات.</p>
            <button
              type="button"
              onClick={() => void listQuery.refetch()}
              className="px-4 py-1.5 rounded-xl bg-slate-800 text-xs font-bold text-white cursor-pointer"
            >
              إعادة المحاولة
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center space-y-2 text-slate-400">
            <RotateCcw className="w-9 h-9 mx-auto text-slate-600" />
            <p className="text-sm font-semibold">
              لا توجد مرتجعات مشتريات مطابقة للبحث الحالي
            </p>
            <p className="text-xs text-slate-500">
              لإنشاء مرتجع جديد، افتح فاتورة شراء معتمدة واضغط على زر «مرتجع».
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-950/70 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-3 px-4 font-semibold">#</th>
                  <th className="py-3 px-4 font-semibold">التاريخ</th>
                  <th className="py-3 px-4 font-semibold">المورد</th>
                  <th className="py-3 px-4 font-semibold">فاتورة الشراء</th>
                  <th className="py-3 px-4 font-semibold">المخزن</th>
                  <th className="py-3 px-4 font-semibold">البنود</th>
                  <th className="py-3 px-4 font-semibold">صافي المرتجع</th>
                  <th className="py-3 px-4 font-semibold">القيد</th>
                  <th className="py-3 px-4 font-semibold">الحالة</th>
                  <th className="py-3 px-4 font-semibold">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {items.map((row) => {
                  const badge = STATUS_BADGE[row.status] ?? {
                    label: row.status,
                    cls: "bg-slate-800 text-slate-300 border-slate-700",
                  };
                  return (
                    <tr
                      key={row.id}
                      className="hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-4 font-mono font-bold text-slate-200">
                        #{row.id}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-300">
                        {fmtDate(row.returnDate)}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-100">
                          {row.supplier.name}
                        </div>
                        {row.supplier.code && (
                          <div className="text-[11px] font-mono text-slate-500">
                            {row.supplier.code}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <Link
                          to={`/purchases/invoices/${row.purchaseInvoiceId}`}
                          className="font-mono font-semibold text-sky-400 hover:underline"
                        >
                          {row.purchaseInvoice.invoiceNumber ||
                            `#${row.purchaseInvoiceId}`}
                        </Link>
                      </td>
                      <td className="py-3 px-4 text-slate-300">
                        {row.purchaseInvoice.warehouse?.name || "—"}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-300">
                        {row.lines.length}
                      </td>
                      <td
                        className="py-3 px-4 font-mono font-bold text-rose-300"
                        dir="ltr"
                      >
                        {formatMoney(row.netAmount, true, 3)}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-300">
                        {row.accountingEntry ? `#${row.accountingEntry.id}` : "—"}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full border text-[11px] font-bold ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedId(row.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            التفاصيل
                          </button>
                          <a
                            href={`/purchases/returns/${row.id}/print`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-teal-600/20 hover:bg-teal-600/30 border border-teal-500/30 text-teal-300 font-semibold"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            طباعة
                          </a>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        {meta.totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
            <span>
              صفحة {meta.page} من {meta.totalPages} (إجمالي {meta.totalCount})
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={meta.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
              >
                السابق
              </button>
              <button
                type="button"
                disabled={meta.page >= meta.totalPages}
                onClick={() => setPage((p) => Math.min(meta.totalPages, p + 1))}
                className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
              >
                التالي
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Details Modal */}
      {selectedId !== null && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl p-5 space-y-5 text-xs">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-base font-extrabold text-slate-100">
                  تفاصيل إشعار المرتجع #{selectedId}
                </h2>
                {detailQuery.data && (
                  <p className="text-slate-400 mt-0.5">
                    {detailQuery.data.supplier.name} ·{" "}
                    {fmtDate(detailQuery.data.returnDate)}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                {detailQuery.data && (
                  <a
                    href={`/purchases/returns/${detailQuery.data.id}/print`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    طباعة الإشعار
                  </a>
                )}
                <button
                  type="button"
                  aria-label="إغلاق"
                  onClick={() => setSelectedId(null)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {detailQuery.isPending ? (
              <div className="py-8 text-center text-slate-400">
                جارٍ تحميل التفاصيل...
              </div>
            ) : detailQuery.isError || !detailQuery.data ? (
              <div className="py-8 text-center text-rose-300">
                تعذر تحميل تفاصيل المرتجع.
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                    <div className="text-slate-400">صافي الإشعار الدائن</div>
                    <div
                      className="text-lg font-extrabold text-rose-300 font-mono mt-1"
                      dir="ltr"
                    >
                      {formatMoney(detailQuery.data.netAmount, true, 3)}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1">
                      {detailQuery.data.amountInWords}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                    <div className="text-slate-400">الفاتورة الأصلية والمخزن</div>
                    <div className="font-bold text-slate-100 mt-1">
                      {detailQuery.data.purchaseInvoice.invoiceNumber ||
                        `#${detailQuery.data.purchaseInvoiceId}`}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {detailQuery.data.purchaseInvoice.warehouse?.name || "—"}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                    <div className="text-slate-400">محرر المستند</div>
                    <div className="font-bold text-slate-100 mt-1">
                      {detailQuery.data.createdBy?.fullName || "—"}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      القيد:{" "}
                      {detailQuery.data.accountingEntry
                        ? `#${detailQuery.data.accountingEntry.id}`
                        : "—"}
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3.5">
                  <div className="text-slate-400 font-semibold mb-1">
                    سبب الإرجاع ومحضر التسليم
                  </div>
                  <p className="text-slate-200 leading-relaxed">
                    {detailQuery.data.reason || "—"}
                  </p>
                </div>

                <div>
                  <h3 className="font-bold text-slate-200 mb-2">
                    الأصناف المرجعة
                  </h3>
                  <div className="overflow-x-auto rounded-xl border border-slate-800">
                    <table className="w-full text-right">
                      <thead className="bg-slate-950/70 text-slate-400 border-b border-slate-800">
                        <tr>
                          <th className="py-2.5 px-3">الصنف</th>
                          <th className="py-2.5 px-3">التشغيلة / الصلاحية</th>
                          <th className="py-2.5 px-3">الكمية</th>
                          <th className="py-2.5 px-3">سعر الوحدة</th>
                          <th className="py-2.5 px-3">الإجمالي</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {detailQuery.data.lines.map((line) => (
                          <tr key={line.id}>
                            <td className="py-2.5 px-3 font-semibold text-slate-100">
                              {line.product?.name || line.description || "—"}
                              {line.product?.code && (
                                <span className="block text-[10px] font-mono text-slate-500">
                                  {line.product.code}
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-slate-300">
                              {line.productStock?.batchNumber ||
                                line.purchaseInvoiceLine?.batchNumber ||
                                "GENERAL"}
                              {(line.productStock?.expiryDate ||
                                line.purchaseInvoiceLine?.expiryDate) && (
                                <span className="block text-[10px] text-slate-500">
                                  {fmtDate(
                                    line.productStock?.expiryDate ||
                                      line.purchaseInvoiceLine?.expiryDate,
                                  )}
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-mono" dir="ltr">
                              {Money.toFixed(line.quantity, 3)}
                            </td>
                            <td className="py-2.5 px-3 font-mono" dir="ltr">
                              {formatMoney(line.unitPrice, false, 3)}
                            </td>
                            <td
                              className="py-2.5 px-3 font-mono font-bold text-rose-300"
                              dir="ltr"
                            >
                              {formatMoney(line.totalAmount, true, 3)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {detailQuery.data.accountingEntry && (
                  <div>
                    <h3 className="font-bold text-slate-200 mb-2">
                      القيد المحاسبي المتوازن (#
                      {detailQuery.data.accountingEntry.id})
                    </h3>
                    <div className="overflow-x-auto rounded-xl border border-slate-800">
                      <table className="w-full text-right">
                        <thead className="bg-slate-950/70 text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="py-2.5 px-3">الحساب</th>
                            <th className="py-2.5 px-3">مدين (LYD)</th>
                            <th className="py-2.5 px-3">دائن (LYD)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {detailQuery.data.accountingEntry.lines.map((jl) => (
                            <tr key={jl.id}>
                              <td className="py-2.5 px-3 text-slate-200">
                                <span className="font-mono text-slate-400 ml-2">
                                  {jl.account.code}
                                </span>
                                {jl.account.name}
                              </td>
                              <td
                                className="py-2.5 px-3 font-mono text-emerald-400"
                                dir="ltr"
                              >
                                {formatMoney(jl.debit, false, 3)}
                              </td>
                              <td
                                className="py-2.5 px-3 font-mono text-amber-300"
                                dir="ltr"
                              >
                                {formatMoney(jl.credit, false, 3)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
