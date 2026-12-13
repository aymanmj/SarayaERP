import { useMemo, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { isAxiosError } from "axios";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Printer,
  RefreshCcw,
  Save,
  Search,
  Send,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { apiClient as api } from "@/api/apiClient";
import { Money, formatMoney } from "@/utils/money";
import {
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "@/components/ui/SarayaPrimitives";

type Line = {
  id: number;
  productId: number;
  product: {
    name: string;
    code: string | null;
    barcode?: string | null;
    isControlled?: boolean;
  };
  batchNumber: string | null;
  expiryDate?: string | null;
  systemQty: string;
  physicalQty: string | null;
  variance: string;
  costPrice: string;
  revision: number;
  countedById: number | null;
};

type Count = {
  id: number;
  status: string;
  type?: string;
  date?: string;
  notes?: string | null;
  warehouse: { name: string };
  assignedToId: number | null;
  assignedTo?: { fullName: string } | null;
  lines: Line[];
};

type LineFilter = "ALL" | "UNCOUNTED" | "VARIANCE" | "MATCHED";

export function InventoryCountDetailsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user, hasPermission } = useAuth();
  const { i18n } = useTranslation();
  const ar = i18n.language.startsWith("ar");
  const isNew = id === "new";
  const cache = useQueryClient();

  const [warehouseId, setWarehouseId] = useState("");
  const [type, setType] = useState("FULL");
  const [notes, setNotes] = useState("");
  const [productTypeFilter, setProductTypeFilter] = useState("");
  const [onlyControlled, setOnlyControlled] = useState(false);

  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [search, setSearch] = useState("");
  const [lineFilter, setLineFilter] = useState<LineFilter>("ALL");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const admin = user?.permissions?.includes("ADMIN_FULL_ACCESS") === true;
  const canManage = admin || hasPermission("inventory:manage");
  const canPost = admin || hasPermission("inventory:counts:post");
  const key = ["inventory-count", user?.id, user?.hospitalId, id];

  const query = useQuery({
    queryKey: key,
    enabled: !isNew && !!id && !!user,
    refetchOnWindowFocus: false,
    queryFn: async () => (await api.get<Count>(`/inventory/counts/${id}`)).data,
  });

  const warehouses = useQuery({
    queryKey: ["count-warehouses", user?.id, user?.hospitalId],
    enabled: isNew && !!user,
    queryFn: async () =>
      (
        await api.get<{ id: number; name: string; isActive?: boolean }[]>(
          "/inventory/warehouses",
        )
      ).data,
  });

  function error(e: unknown) {
    const text = isAxiosError<{ message?: string | string[] }>(e)
      ? e.response?.data?.message
      : undefined;
    setMessage(
      Array.isArray(text)
        ? text.join("، ")
        : text || (ar ? "تعذر إتمام العملية" : "Operation failed"),
    );
  }

  async function create() {
    setBusy(true);
    setMessage("");
    try {
      const payload: {
        warehouseId: number;
        type: string;
        notes: string;
        productType?: string;
        onlyControlled?: boolean;
      } = {
        warehouseId: Number(warehouseId),
        type,
        notes: notes.trim(),
      };
      if (productTypeFilter) {
        payload.productType = productTypeFilter;
      }
      if (onlyControlled) {
        payload.onlyControlled = true;
      }
      const result = await api.post<{ id: number }>("/inventory/counts", payload);
      navigate(`/inventory/counts/${result.data.id}`);
    } catch (e) {
      error(e);
    } finally {
      setBusy(false);
    }
  }

  async function save(line: Line) {
    setBusy(true);
    setMessage("");
    try {
      const result = await api.put<Line>(
        `/inventory/counts/${id}/lines/${line.id}`,
        {
          physicalQty: drafts[line.id] ?? line.physicalQty ?? "",
          revision: line.revision,
        },
      );
      cache.setQueryData<Count>(key, (old) =>
        old
          ? {
              ...old,
              status: old.status === "DRAFT" ? "IN_PROGRESS" : old.status,
              lines: old.lines.map((l) =>
                l.id === line.id ? { ...l, ...result.data } : l,
              ),
            }
          : old,
      );
      setDrafts((old) => {
        const next = { ...old };
        delete next[line.id];
        return next;
      });
    } catch (e) {
      error(e);
    } finally {
      setBusy(false);
    }
  }

  async function transition(status: string) {
    setBusy(true);
    setMessage("");
    try {
      if (status === "POSTED") await api.post(`/inventory/counts/${id}/post`);
      else await api.put(`/inventory/counts/${id}/status`, { status });
      await query.refetch();
    } catch (e) {
      error(e);
    } finally {
      setBusy(false);
    }
  }

  const count = query.data;
  const editable =
    canManage && !!count && ["DRAFT", "IN_PROGRESS"].includes(count.status);
  const dirty = Object.keys(drafts).length > 0;
  const allCounted =
    !!count?.lines.length && count.lines.every((l) => l.physicalQty !== null);
  const independent =
    !!count &&
    count.assignedToId !== user?.id &&
    !count.lines.some((l) => l.countedById === user?.id);

  const metrics = useMemo(() => {
    const lines = count?.lines ?? [];
    const totalLines = lines.length;
    let countedLines = 0;
    let varianceLines = 0;
    const surplusValues: string[] = [];
    const shortageValues: string[] = [];

    for (const l of lines) {
      if (l.physicalQty !== null) {
        countedLines++;
        const varDec = Money.decimal(l.variance);
        if (!varDec.isZero()) {
          varianceLines++;
          const val = Money.toDbString(
            varDec.abs().times(Money.decimal(l.costPrice)),
          );
          if (varDec.gt(0)) surplusValues.push(val);
          else shortageValues.push(val);
        }
      }
    }

    const surplusValueText = Money.toFixed(Money.sumPosted(...surplusValues), 3);
    const shortageValueText = Money.toFixed(Money.sumPosted(...shortageValues), 3);

    return {
      totalLines,
      countedLines,
      uncountedLines: totalLines - countedLines,
      varianceLines,
      surplusValueText,
      shortageValueText,
    };
  }, [count?.lines]);

  const filteredLines = useMemo(() => {
    const lines = count?.lines ?? [];
    const q = search.trim().toLowerCase();
    return lines.filter((l) => {
      if (lineFilter === "UNCOUNTED" && l.physicalQty !== null) return false;
      if (lineFilter === "VARIANCE") {
        if (l.physicalQty === null || Money.decimal(l.variance).isZero()) {
          return false;
        }
      }
      if (lineFilter === "MATCHED") {
        if (l.physicalQty === null || !Money.decimal(l.variance).isZero()) {
          return false;
        }
      }
      if (!q) return true;
      return (
        l.product.name.toLowerCase().includes(q) ||
        (l.product.code ?? "").toLowerCase().includes(q) ||
        (l.product.barcode ?? "").toLowerCase().includes(q) ||
        (l.batchNumber ?? "").toLowerCase().includes(q)
      );
    });
  }, [count?.lines, search, lineFilter]);

  const filterBtn = (f: LineFilter) =>
    `px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
      lineFilter === f
        ? "bg-sky-600 text-slate-50"
        : "bg-slate-950/60 text-slate-400 border border-slate-800 hover:text-slate-100"
    }`;

  return (
    <div
      className="p-4 md:p-6 space-y-5 text-slate-100 h-full overflow-y-auto"
      dir={ar ? "rtl" : "ltr"}
    >
      <SarayaPageHeader
        icon={<ClipboardCheck className="w-5 h-5" />}
        title={
          isNew
            ? ar
              ? "جرد مخزني جديد"
              : "New inventory count"
            : `${ar ? "جرد" : "Count"} #${id}`
        }
        subtitle={
          ar
            ? "يجب عد كل بند صراحةً. حركة المخزون تستمر أثناء العد؛إذا تغيرت اللقطة يُرفض الترحيل ويلزم إلغاء الجرد وإعادة العد. يعتمد الجرد مستخدم مستقل عن منفذ العد."
            : "Confirm every line explicitly. Stock movements continue during counting; changed snapshots require cancellation and recounting. Posting requires an independent approver."
        }
        actions={
          <button
            type="button"
            onClick={() => navigate("/inventory/counts")}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 bg-slate-950/60 hover:bg-slate-800 text-xs font-semibold text-slate-200 transition-colors"
          >
            <ArrowRight className="w-4 h-4" />
            {ar ? "العودة لقائمة الجرد" : "Back to counts"}
          </button>
        }
      />

      {message && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm font-semibold text-rose-300 flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{message}</span>
        </div>
      )}

      {isNew ? (
        canManage ? (
          <form
            className="rounded-xl border border-slate-800 bg-slate-900/80 p-5 md:p-6 shadow-sm max-w-3xl space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="space-y-1.5 text-xs font-semibold text-slate-300">
                <span>{ar ? "المخزن" : "Warehouse"}</span>
                <select
                  required
                  disabled={busy || warehouses.isError}
                  value={warehouseId}
                  onChange={(e) => setWarehouseId(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm text-slate-100 focus:outline-none focus:border-sky-500"
                >
                  <option value="">
                    {ar ? "اختر المخزن" : "Select warehouse"}
                  </option>
                  {warehouses.data
                    ?.filter((w) => w.isActive !== false)
                    .map((w) => (
                      <option value={w.id} key={w.id}>
                        {w.name}
                      </option>
                    ))}
                </select>
              </label>

              <label className="space-y-1.5 text-xs font-semibold text-slate-300">
                <span>{ar ? "نوع الجرد" : "Count type"}</span>
                <select
                  value={type}
                  disabled={busy}
                  onChange={(e) => setType(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm text-slate-100 focus:outline-none focus:border-sky-500"
                >
                  <option value="FULL">{ar ? "شامل" : "Full"}</option>
                  <option value="QUARTERLY">
                    {ar ? "ربع سنوي" : "Quarterly"}
                  </option>
                  <option value="SPOT_CHECK">
                    {ar ? "مفاجئ" : "Spot check"}
                  </option>
                </select>
              </label>

              <label className="space-y-1.5 text-xs font-semibold text-slate-300">
                <span>
                  {ar ? "نطاق التصنيف (جرد دوري اختياري)" : "Product type scope"}
                </span>
                <select
                  value={productTypeFilter}
                  disabled={busy}
                  onChange={(e) => setProductTypeFilter(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm text-slate-100 focus:outline-none focus:border-sky-500"
                >
                  <option value="">
                    {ar ? "كافة الأصناف في المخزن" : "All products in warehouse"}
                  </option>
                  <option value="DRUG">{ar ? "الأدوية فقط" : "Drugs only"}</option>
                  <option value="SUPPLY">
                    {ar ? "المستلزمات الطبية فقط" : "Supplies only"}
                  </option>
                  <option value="LAB_REAGENT">
                    {ar ? "الكواشف المخبرية فقط" : "Lab reagents only"}
                  </option>
                </select>
              </label>

              <label className="space-y-1.5 text-xs font-semibold text-slate-300">
                <span>{ar ? "ملاحظات" : "Notes"}</span>
                <input
                  maxLength={500}
                  value={notes}
                  disabled={busy}
                  placeholder={
                    ar ? "ملاحظات اللجنة أو سبب الجرد..." : "Committee or reason..."
                  }
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2.5 text-sm text-slate-100 focus:outline-none focus:border-sky-500"
                />
              </label>
            </div>

            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyControlled}
                disabled={busy}
                onChange={(e) => setOnlyControlled(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950 text-sky-500"
              />
              <span>
                {ar
                  ? "حصر الجرد في الأدوية الخاضعة للرقابة والمخدرة فقط (Cycle Count)"
                  : "Controlled substances only"}
              </span>
            </label>

            <div className="pt-2 flex justify-end">
              <button
                type="submit"
                disabled={busy || !warehouseId || warehouses.isError}
                className="px-5 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-slate-50 text-sm font-bold disabled:opacity-50 transition-colors"
              >
                {ar ? "أخذ لقطة وبدء الجرد" : "Take snapshot and create count"}
              </button>
            </div>

            {warehouses.isError && (
              <p role="alert" className="text-xs text-rose-400">
                {ar ? "تعذر تحميل المخازن" : "Could not load warehouses"}
              </p>
            )}
          </form>
        ) : (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300">
            {ar
              ? "ليست لديك صلاحية إنشاء الجرد"
              : "Count management permission is required"}
          </div>
        )
      ) : query.isPending ? (
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-10 text-center text-slate-400">
          {ar ? "جارٍ التحميل" : "Loading"}
        </div>
      ) : query.isError ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-center text-rose-300 font-semibold"
        >
          {ar ? "تعذر تحميل الجرد" : "Could not load count"}
        </div>
      ) : (
        count && (
          <>
            {/* Status & Action Bar */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm font-bold text-slate-100">
                  {count.warehouse.name} — {count.status}
                </span>
                {count.assignedTo?.fullName && (
                  <span className="text-xs text-slate-400">
                    ({count.assignedTo.fullName})
                  </span>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                {dirty && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setDrafts({});
                      void query.refetch();
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs font-bold text-amber-300 hover:bg-amber-500/20"
                  >
                    {ar
                      ? "استبعاد التعديلات المحلية وإعادة التحميل"
                      : "Discard local edits and reload"}
                  </button>
                )}

                <button
                  type="button"
                  disabled={busy || dirty}
                  onClick={() => void query.refetch()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950/60 hover:bg-slate-800 text-xs font-semibold text-slate-200 disabled:opacity-50"
                >
                  <RefreshCcw className="w-3.5 h-3.5" />
                  {ar ? "تحديث البيانات" : "Reload"}
                </button>

                <button
                  type="button"
                  onClick={() =>
                    window.open(`/inventory/counts/${id}/print`, "_blank")
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950/60 hover:bg-slate-800 text-xs font-semibold text-slate-200"
                >
                  <Printer className="w-3.5 h-3.5 text-emerald-400" />
                  {ar ? "طباعة" : "Print"}
                </button>

                {canManage && count.status === "IN_PROGRESS" && (
                  <button
                    type="button"
                    disabled={busy || dirty || !allCounted}
                    onClick={() => void transition("REVIEW")}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-bold text-slate-50 disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {ar ? "إرسال للمراجعة" : "Submit for review"}
                  </button>
                )}

                {canManage && count.status === "REVIEW" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void transition("IN_PROGRESS")}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs font-bold text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                  >
                    {ar ? "إعادة للعد" : "Return to counting"}
                  </button>
                )}

                {canPost && count.status === "REVIEW" && (
                  <button
                    type="button"
                    disabled={busy || !independent}
                    onClick={() => void transition("POSTED")}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-slate-50 disabled:opacity-50"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    {ar ? "اعتماد وترحيل مستقل" : "Approve and post"}
                  </button>
                )}

                {canManage &&
                  !["POSTED", "CANCELLED"].includes(count.status) && (
                    <button
                      type="button"
                      disabled={busy || dirty}
                      onClick={() => void transition("CANCELLED")}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-xs font-bold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      {ar ? "إلغاء الجرد" : "Cancel count"}
                    </button>
                  )}
              </div>
            </div>

            {canPost && count.status === "REVIEW" && !independent && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-semibold text-amber-300">
                {ar
                  ? "لا يجوز اعتماد الجرد الذي شاركت في عده"
                  : "You cannot approve a count you participated in"}
              </div>
            )}

            {/* KPI Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <SarayaKpiCard
                label={ar ? "تقدم العد الفعلي" : "Count Progress"}
                value={`${metrics.countedLines} / ${metrics.totalLines}`}
                subtext={
                  ar
                    ? `متبقي ${metrics.uncountedLines} بند`
                    : `${metrics.uncountedLines} remaining`
                }
                accent="sky"
                icon={<CheckCircle2 className="w-5 h-5" />}
              />
              <SarayaKpiCard
                label={ar ? "بنود بها فروقات" : "Variance Lines"}
                value={metrics.varianceLines}
                subtext={
                  ar ? "بين لقطة النظام والفعلي" : "Between snapshot and count"
                }
                accent={metrics.varianceLines > 0 ? "amber" : "teal"}
                icon={<AlertTriangle className="w-5 h-5" />}
              />
              <SarayaKpiCard
                label={ar ? "إجمالي قيمة الفائض" : "Surplus Value"}
                value={formatMoney(metrics.surplusValueText)}
                subtext={ar ? "زيادة جردية بالتكلفة" : "Positive variance"}
                accent="emerald"
                icon={<TrendingUp className="w-5 h-5" />}
              />
              <SarayaKpiCard
                label={ar ? "إجمالي قيمة العجز" : "Shortage Value"}
                value={formatMoney(metrics.shortageValueText)}
                subtext={ar ? "نقص جردي بالتكلفة" : "Negative variance"}
                accent="rose"
                icon={<TrendingDown className="w-5 h-5" />}
              />
            </div>

            {/* Line Search & Filters */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setLineFilter("ALL")}
                  className={filterBtn("ALL")}
                >
                  {ar ? `الكل (${metrics.totalLines})` : `All (${metrics.totalLines})`}
                </button>
                <button
                  type="button"
                  onClick={() => setLineFilter("UNCOUNTED")}
                  className={filterBtn("UNCOUNTED")}
                >
                  {ar
                    ? `غير مجرود (${metrics.uncountedLines})`
                    : `Uncounted (${metrics.uncountedLines})`}
                </button>
                <button
                  type="button"
                  onClick={() => setLineFilter("VARIANCE")}
                  className={filterBtn("VARIANCE")}
                >
                  {ar
                    ? `فروقات فقط (${metrics.varianceLines})`
                    : `Variance (${metrics.varianceLines})`}
                </button>
                <button
                  type="button"
                  onClick={() => setLineFilter("MATCHED")}
                  className={filterBtn("MATCHED")}
                >
                  {ar ? "مطابق" : "Matched"}
                </button>
              </div>

              <div className="relative w-full md:w-72">
                <Search className="w-4 h-4 text-slate-400 absolute top-2.5 right-3 pointer-events-none" />
                <input
                  type="text"
                  placeholder={
                    ar
                      ? "بحث بالصنف أو الكود أو الباركود أو التشغيلة..."
                      : "Search product, code, barcode, batch..."
                  }
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 pr-9 pl-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-sky-500"
                />
              </div>
            </div>

            {/* Lines Table */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/80 overflow-hidden shadow-sm">
              <div className="overflow-x-auto">
                <table
                  className={`w-full text-sm ${ar ? "text-right" : "text-left"}`}
                >
                  <thead className="bg-slate-950/60 border-b border-slate-800 text-xs text-slate-400">
                    <tr>
                      <th className="p-3 font-semibold">
                        {ar ? "الصنف" : "Product"}
                      </th>
                      <th className="p-3 font-semibold">
                        {ar ? "التشغيلة" : "Batch"}
                      </th>
                      <th className="p-3 font-semibold">
                        {ar ? "لقطة النظام" : "Snapshot quantity"}
                      </th>
                      <th className="p-3 font-semibold">
                        {ar ? "العد الفعلي" : "Physical count"}
                      </th>
                      <th className="p-3 font-semibold">
                        {ar ? "الفرق" : "Variance"}
                      </th>
                      <th className="p-3 font-semibold">
                        {ar ? "تكلفة الوحدة" : "Unit cost"}
                      </th>
                      <th className="p-3 font-semibold">
                        {ar ? "الحفظ" : "Save"}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {filteredLines.map((line) => {
                      const isModified = drafts[line.id] !== undefined;
                      const varianceDec = Money.decimal(line.variance);
                      const varianceTone =
                        line.physicalQty === null
                          ? "text-slate-500"
                          : varianceDec.gt(0)
                            ? "text-emerald-400 font-bold"
                            : varianceDec.lt(0)
                              ? "text-rose-400 font-bold"
                              : "text-slate-400";

                      return (
                        <tr key={line.id} className="hover:bg-slate-800/35">
                          <td className="p-3">
                            <div className="font-bold text-slate-100">
                              {line.product.name}
                            </div>
                            <div className="flex items-center gap-1.5 mt-0.5">
                              {line.product.code && (
                                <SarayaLtrBadge className="text-[11px] text-slate-400">
                                  {line.product.code}
                                </SarayaLtrBadge>
                              )}
                              {line.product.isControlled && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30 font-bold">
                                  مقيّد
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="p-3 font-mono text-xs text-slate-300">
                            {line.batchNumber || "—"}
                          </td>
                          <td className="p-3 font-mono text-slate-200">
                            {line.systemQty}
                          </td>
                          <td className="p-3">
                            {editable ? (
                              <input
                                aria-label={`${ar ? "عد" : "Count"} ${line.id}`}
                                type="text"
                                inputMode="decimal"
                                value={drafts[line.id] ?? line.physicalQty ?? ""}
                                disabled={busy}
                                onChange={(e) =>
                                  setDrafts((old) => ({
                                    ...old,
                                    [line.id]: e.target.value,
                                  }))
                                }
                                className={`w-28 rounded-lg bg-slate-950 border px-2.5 py-1.5 text-sm font-mono text-slate-100 focus:outline-none focus:border-sky-500 ${
                                  isModified
                                    ? "border-amber-500"
                                    : "border-slate-700"
                                }`}
                              />
                            ) : (
                              <span className="font-mono text-slate-200">
                                {line.physicalQty ??
                                  (ar ? "لم يُعد" : "Not counted")}
                              </span>
                            )}
                          </td>
                          <td className={`p-3 font-mono ${varianceTone}`}>
                            {line.physicalQty === null ? "—" : line.variance}
                          </td>
                          <td className="p-3 font-mono text-slate-300">
                            {formatMoney(line.costPrice, false)}
                          </td>
                          <td className="p-3">
                            {editable && (
                              <button
                                type="button"
                                disabled={
                                  busy ||
                                  (drafts[line.id] ??
                                    line.physicalQty ??
                                    "") === ""
                                }
                                onClick={() => void save(line)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-bold text-slate-50 disabled:opacity-40 transition-colors"
                              >
                                <Save className="w-3.5 h-3.5" />
                                {ar ? "تأكيد العد" : "Confirm count"}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}

                    {filteredLines.length === 0 && (
                      <tr>
                        <td
                          colSpan={7}
                          className="p-8 text-center text-xs text-slate-400"
                        >
                          {ar
                            ? "لا توجد بنود مطابقة للبحث أو الفلتر الحالي."
                            : "No matching count lines."}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )
      )}
    </div>
  );
}
