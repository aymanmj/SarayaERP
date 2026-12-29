// src/pages/AccountingJournalPage.tsx
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Download,
  RefreshCw,
  RotateCcw,
  Filter,
  X,
  ChevronRight,
  ChevronLeft,
} from "lucide-react";
import { toast } from "sonner";
import { apiClient } from "../api/apiClient";
import type {
  JournalEntrySummary,
  JournalEntryDetail,
  JournalListResponse,
} from "../types/accountingJournal";
import { formatDate } from "@/lib/utils";
import { DatePicker } from "@/components/ui/date-picker";
import { formatMoney, Money } from "@/utils/money";

type ApiOk<T> = { success: true; data: T };
type ApiErr = { success: false; error: { code: string; message: string } };
type ApiResponse<T> = ApiOk<T> | ApiErr;

type JournalUserOption = {
  id: number;
  fullName: string;
  username: string;
  isActive: boolean;
};

type JournalFilters = {
  from: string;
  to: string;
  sourceModule: string;
  userId: string;
};

const EMPTY_FILTERS: JournalFilters = {
  from: "",
  to: "",
  sourceModule: "",
  userId: "",
};

const PAGE_SIZE = 50;

const SOURCE_MODULES = [
  "BILLING",
  "CASHIER",
  "VOUCHER",
  "PAYROLL",
  "INVENTORY",
  "INVENTORY_ADJUSTMENT",
  "PROCUREMENT_GRN",
  "PROCUREMENT_INV",
  "PURCHASE_RETURN",
  "SUPPLIER_PAYMENT",
  "PATIENT_REFUND",
  "BANK_RECONCILIATION",
  "MANUAL",
  "JOURNAL_REVERSAL",
  "OPENING",
  "CLOSING",
] as const;

const SOURCE_MODULE_LABELS: Record<string, { ar: string; en: string }> = {
  BILLING: { ar: "الفوترة", en: "Billing" },
  CASHIER: { ar: "الخزينة", en: "Cashier" },
  VOUCHER: { ar: "أذونات الصرف والقبض", en: "Vouchers" },
  PAYROLL: { ar: "الرواتب والأجور", en: "Payroll" },
  INVENTORY: { ar: "المخزون", en: "Inventory" },
  INVENTORY_ADJUSTMENT: { ar: "تسويات المخزون", en: "Inventory Adjustment" },
  PROCUREMENT_GRN: { ar: "استلام بضاعة (GRN)", en: "Goods Receipt (GRN)" },
  PROCUREMENT_INV: { ar: "فواتير المشتريات", en: "Purchase Invoice" },
  PURCHASE_RETURN: { ar: "مرتجعات المشتريات", en: "Purchase Return" },
  SUPPLIER_PAYMENT: { ar: "دفعات الموردين", en: "Supplier Payment" },
  PATIENT_REFUND: { ar: "استردادات المرضى", en: "Patient Refund" },
  BANK_RECONCILIATION: { ar: "التسوية البنكية", en: "Bank Reconciliation" },
  MANUAL: { ar: "قيود يدوية", en: "Manual Entry" },
  JOURNAL_REVERSAL: { ar: "عكس قيود", en: "Journal Reversal" },
  OPENING: { ar: "أرصدة افتتاحية", en: "Opening Balance" },
  CLOSING: { ar: "إقفال سنة مالية", en: "Year Closing" },
};

function getModuleLabel(code: string, isRtl: boolean): string {
  const entry = SOURCE_MODULE_LABELS[code];
  if (!entry) return code;
  return isRtl ? entry.ar : entry.en;
}

function getModuleBadgeClass(code: string): string {
  switch (code) {
    case "BILLING":
    case "CASHIER":
      return "bg-emerald-500/15 text-emerald-400 border-emerald-500/30";
    case "VOUCHER":
    case "SUPPLIER_PAYMENT":
    case "PATIENT_REFUND":
      return "bg-sky-500/15 text-sky-400 border-sky-500/30";
    case "PURCHASE_RETURN":
    case "JOURNAL_REVERSAL":
      return "bg-rose-500/15 text-rose-400 border-rose-500/30";
    case "MANUAL":
    case "OPENING":
    case "CLOSING":
      return "bg-amber-500/15 text-amber-400 border-amber-500/30";
    default:
      return "bg-slate-800 text-slate-300 border-slate-700";
  }
}

const controlClass =
  "w-full bg-slate-800 border border-slate-700 text-slate-100 rounded-xl px-3 py-2 text-sm h-10 focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 outline-none transition";

const AccountingJournalPage = () => {
  const { t, i18n } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const isRtl = i18n.language.startsWith("ar");

  const [entries, setEntries] = useState<JournalEntrySummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);

  const [users, setUsers] = useState<JournalUserOption[]>([]);
  const [draftFilters, setDraftFilters] =
    useState<JournalFilters>(EMPTY_FILTERS);
  const [appliedFilters, setAppliedFilters] =
    useState<JournalFilters>(EMPTY_FILTERS);

  const [loading, setLoading] = useState(false);

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [selectedEntry, setSelectedEntry] = useState<JournalEntryDetail | null>(
    null,
  );

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil(total / PAGE_SIZE)),
    [total],
  );

  const pageDebitTotal = useMemo(
    () => Money.sumPosted(...entries.map((e) => e.totalDebit)).toString(),
    [entries],
  );
  const pageCreditTotal = useMemo(
    () => Money.sumPosted(...entries.map((e) => e.totalCredit)).toString(),
    [entries],
  );

  const selectedDebitTotal = useMemo(
    () =>
      selectedEntry
        ? Money.sumPosted(
            ...selectedEntry.lines.map((l) => l.debit),
          ).toString()
        : "0.000",
    [selectedEntry],
  );
  const selectedCreditTotal = useMemo(
    () =>
      selectedEntry
        ? Money.sumPosted(
            ...selectedEntry.lines.map((l) => l.credit),
          ).toString()
        : "0.000",
    [selectedEntry],
  );

  useEffect(() => {
    let active = true;
    apiClient
      .get<ApiResponse<JournalUserOption[]>>("/accounting/journal-users")
      .then((res) => {
        if (!active) return;
        if (res.data.success && Array.isArray(res.data.data)) {
          setUsers(res.data.data);
        }
      })
      .catch(() => {
        // Non-blocking: journal list remains usable even if user options fail to load
      });
    return () => {
      active = false;
    };
  }, []);

  const loadEntries = useCallback(
    async (targetPage: number, filters: JournalFilters) => {
      setLoading(true);
      try {
        const res = await apiClient.get<ApiResponse<JournalListResponse>>(
          "/accounting/journal",
          {
            params: {
              from: filters.from || undefined,
              to: filters.to || undefined,
              sourceModule: filters.sourceModule || undefined,
              userId: filters.userId || undefined,
              page: targetPage,
              pageSize: PAGE_SIZE,
            },
          },
        );

        if (res.data.success) {
          setEntries(res.data.data.items);
          setTotal(res.data.data.total);
        } else {
          const errData = res.data as ApiErr;
          toast.error(errData.error.message);
        }
      } catch (err) {
        console.error(err);
        toast.error(
          tRef.current(
            "accounting.journal.anErrorOccurredWhileLoadingTheJournal",
            "حدث خطأ أثناء تحميل دفتر اليومية.",
          ),
        );
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadEntries(page, appliedFilters);
  }, [page, appliedFilters, loadEntries]);

  const handleApplyFilter = () => {
    const nextFilters = { ...draftFilters };
    if (
      page === 1 &&
      nextFilters.from === appliedFilters.from &&
      nextFilters.to === appliedFilters.to &&
      nextFilters.sourceModule === appliedFilters.sourceModule &&
      nextFilters.userId === appliedFilters.userId
    ) {
      void loadEntries(1, nextFilters);
      return;
    }
    setPage(1);
    setAppliedFilters(nextFilters);
  };

  const handleResetFilters = () => {
    setDraftFilters(EMPTY_FILTERS);
    if (
      page === 1 &&
      appliedFilters.from === "" &&
      appliedFilters.to === "" &&
      appliedFilters.sourceModule === "" &&
      appliedFilters.userId === ""
    ) {
      void loadEntries(1, EMPTY_FILTERS);
      return;
    }
    setPage(1);
    setAppliedFilters(EMPTY_FILTERS);
  };

  const openEntryDetail = async (entryId: number) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setSelectedEntry(null);
    try {
      const res = await apiClient.get<ApiResponse<JournalEntryDetail>>(
        `/accounting/journal/${entryId}`,
      );
      if (res.data.success) {
        setSelectedEntry(res.data.data);
      } else {
        const errData = res.data as ApiErr;
        toast.error(errData.error.message);
      }
    } catch (err) {
      console.error(err);
      toast.error(
        t(
          "accounting.journal.anErrorOccurredWhileLoadingRegistrationD",
          "حدث خطأ أثناء تحميل تفاصيل القيد.",
        ),
      );
    } finally {
      setDetailLoading(false);
    }
  };

  const handleExportCsv = () => {
    if (!entries.length) {
      toast.info(
        t(
          "accounting.journal.thereIsNoDataToExport",
          "لا توجد بيانات لتصديرها.",
        ),
      );
      return;
    }

    const header = [
      t("accounting.journal.registrationNumber", "رقم القيد"),
      t("accounting.journal.theDate", "التاريخ"),
      t("accounting.journal.description", "الوصف"),
      t("accounting.journal.source", "المصدر"),
      t("accounting.journal.ref", "المرجع"),
      t("accounting.journal.totalDebit", "إجمالي مدين"),
      t("accounting.journal.totalCredit", "إجمالي دائن"),
      t("accounting.journal.user", "المستخدم"),
    ];

    const rows = entries.map((e) => [
      e.entryNo,
      formatDate(e.date),
      e.description ?? "",
      getModuleLabel(e.sourceModule, isRtl),
      e.reference ?? "",
      Money.toDbString(e.totalDebit),
      Money.toDbString(e.totalCredit),
      e.createdByName,
    ]);

    const csvContent =
      "\uFEFF" +
      [header, ...rows]
        .map((r) =>
          r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","),
        )
        .join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `journal_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="p-4 md:p-6 space-y-5 text-slate-100"
      dir={isRtl ? "rtl" : "ltr"}
    >
      {/* Unified Header Card */}
      <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="p-3 rounded-xl bg-emerald-500/15 text-emerald-400 border border-emerald-500/25">
            <BookOpen className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl md:text-2xl font-bold text-slate-100">
              {t("accounting.journal.generalJournal", "دفتر اليومية العامة")}
            </h1>
            <p className="text-xs md:text-sm text-slate-400 mt-0.5">
              {isRtl
                ? "استعراض وتدقيق كافة القيود المحاسبية المرحلة حسب التاريخ والمصدر والمستخدم"
                : "Review and audit all posted accounting entries by date, source module, and user"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadEntries(page, appliedFilters)}
            disabled={loading}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-sm font-medium transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
            />
            {isRtl ? "تحديث" : "Refresh"}
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-semibold shadow-sm transition cursor-pointer"
          >
            <Download className="h-4 w-4" />
            {t("accounting.journal.csvExport", "تصدير CSV")}
          </button>
        </div>
      </div>

      {/* Quick KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="saraya-card saraya-kpi-top-sky bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-xs font-medium text-slate-400">
            {isRtl ? "إجمالي القيود المطابقة" : "Matching Entries"}
          </div>
          <div className="mt-1.5 text-2xl font-bold text-slate-100 tabular-nums font-mono">
            {total.toLocaleString()}
          </div>
        </div>
        <div className="saraya-card saraya-kpi-top-emerald bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-xs font-medium text-slate-400">
            {isRtl ? "إجمالي مدين (الصفحة الحالية)" : "Page Total Debit"}
          </div>
          <div className="mt-1.5 text-2xl font-bold text-emerald-400 tabular-nums font-mono">
            {formatMoney(pageDebitTotal, false, 3)}{" "}
            <span className="text-xs font-normal text-slate-400">LYD</span>
          </div>
        </div>
        <div className="saraya-card saraya-kpi-top-amber bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-xs font-medium text-slate-400">
            {isRtl ? "إجمالي دائن (الصفحة الحالية)" : "Page Total Credit"}
          </div>
          <div className="mt-1.5 text-2xl font-bold text-amber-400 tabular-nums font-mono">
            {formatMoney(pageCreditTotal, false, 3)}{" "}
            <span className="text-xs font-normal text-slate-400">LYD</span>
          </div>
        </div>
      </div>

      {/* Filters Card */}
      <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl p-4 shadow-sm">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-4 items-end">
          <div className="lg:col-span-2">
            <label className="block text-xs font-semibold mb-1.5 text-slate-300">
              {t("accounting.journal.fromHistory", "من تاريخ")}
            </label>
            <DatePicker
              date={draftFilters.from ? new Date(draftFilters.from) : undefined}
              onChange={(d) => {
                if (d) {
                  const localDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
                  setDraftFilters((old) => ({ ...old, from: localDate }));
                } else {
                  setDraftFilters((old) => ({ ...old, from: "" }));
                }
              }}
              className="w-full bg-slate-800 border border-slate-700 text-slate-100 rounded-xl h-10"
            />
          </div>

          <div className="lg:col-span-2">
            <label className="block text-xs font-semibold mb-1.5 text-slate-300">
              {t("accounting.journal.toDate", "إلى تاريخ")}
            </label>
            <DatePicker
              date={draftFilters.to ? new Date(draftFilters.to) : undefined}
              onChange={(d) => {
                if (d) {
                  const localDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
                  setDraftFilters((old) => ({ ...old, to: localDate }));
                } else {
                  setDraftFilters((old) => ({ ...old, to: "" }));
                }
              }}
              className="w-full bg-slate-800 border border-slate-700 text-slate-100 rounded-xl h-10"
            />
          </div>

          <div className="lg:col-span-3">
            <label
              htmlFor="journal-source-filter"
              className="block text-xs font-semibold mb-1.5 text-slate-300"
            >
              {t("accounting.journal.source", "المصدر")}
            </label>
            <select
              id="journal-source-filter"
              aria-label={t("accounting.journal.source", "المصدر")}
              className={controlClass}
              value={draftFilters.sourceModule}
              onChange={(e) =>
                setDraftFilters((old) => ({
                  ...old,
                  sourceModule: e.target.value,
                }))
              }
            >
              <option value="">
                {t("accounting.journal.everyone", "الكل")}
              </option>
              {SOURCE_MODULES.map((code) => (
                <option key={code} value={code}>
                  {getModuleLabel(code, isRtl)}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-3">
            <label
              htmlFor="journal-user-filter"
              className="block text-xs font-semibold mb-1.5 text-slate-300"
            >
              {t("accounting.journal.userOptional", "المستخدم (اختياري)")}
            </label>
            <select
              id="journal-user-filter"
              aria-label={t(
                "accounting.journal.userOptional",
                "المستخدم (اختياري)",
              )}
              className={controlClass}
              value={draftFilters.userId}
              onChange={(e) =>
                setDraftFilters((old) => ({ ...old, userId: e.target.value }))
              }
            >
              <option value="">
                {t("accounting.journal.allUsers", "كل المستخدمين")}
              </option>
              {users.map((u) => (
                <option key={u.id} value={String(u.id)}>
                  {u.fullName} ({u.username})
                  {!u.isActive ? (isRtl ? " — غير نشط" : " (Inactive)") : ""}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2 flex items-center gap-2">
            <button
              type="button"
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 h-10 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold shadow-sm transition cursor-pointer disabled:opacity-50"
              onClick={handleApplyFilter}
              disabled={loading}
            >
              <Filter className="h-4 w-4" />
              {loading
                ? t("accounting.journal.loading", "جاري التحميل...")
                : t("accounting.journal.applyFilter", "تطبيق الفلتر")}
            </button>
            <button
              type="button"
              onClick={handleResetFilters}
              disabled={loading}
              title={isRtl ? "مسح الفلاتر" : "Reset filters"}
              aria-label={isRtl ? "مسح الفلاتر" : "Reset filters"}
              className="inline-flex items-center justify-center h-10 w-10 shrink-0 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 transition cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Table Card */}
      <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-start text-slate-200">
            <thead className="bg-slate-800/60 border-b border-slate-800 text-xs font-semibold text-slate-400 whitespace-nowrap">
              <tr>
                <th className="px-4 py-3.5 text-start">
                  {t("accounting.journal.registrationNumber", "رقم القيد")}
                </th>
                <th className="px-4 py-3.5 text-start">
                  {t("accounting.journal.theDate", "التاريخ")}
                </th>
                <th className="px-4 py-3.5 text-start">
                  {t("accounting.journal.description", "الوصف")}
                </th>
                <th className="px-4 py-3.5 text-start">
                  {t("accounting.journal.source", "المصدر")}
                </th>
                <th className="px-4 py-3.5 text-start">
                  {t("accounting.journal.ref", "المرجع")}
                </th>
                <th className="px-4 py-3.5 text-start">
                  {t("accounting.journal.totalDebit", "إجمالي مدين")}
                </th>
                <th className="px-4 py-3.5 text-start">
                  {t("accounting.journal.totalCredit", "إجمالي دائن")}
                </th>
                <th className="px-4 py-3.5 text-start">
                  {t("accounting.journal.user", "المستخدم")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {entries.length === 0 && !loading && (
                <tr>
                  <td
                    colSpan={8}
                    className="text-center text-slate-400 py-12 text-sm"
                  >
                    {t(
                      "accounting.journal.thereAreNoRestrictionsInTheSpecifiedPeri",
                      "لا توجد قيود في الفترة المحددة.",
                    )}
                  </td>
                </tr>
              )}

              {loading && (
                <tr>
                  <td colSpan={8} className="text-center py-10 text-slate-400">
                    {t("accounting.journal.loading", "جاري التحميل...")}
                  </td>
                </tr>
              )}

              {!loading &&
                entries.map((e) => (
                  <tr
                    key={e.id}
                    className="hover:bg-slate-800/40 cursor-pointer transition-colors"
                    onClick={() => void openEntryDetail(e.id)}
                  >
                    <td className="px-4 py-3 font-mono font-semibold text-emerald-400 tabular-nums whitespace-nowrap">
                      {e.entryNo}
                    </td>
                    <td className="px-4 py-3 text-slate-300 tabular-nums whitespace-nowrap">
                      {formatDate(e.date)}
                    </td>
                    <td className="px-4 py-3 text-slate-200 max-w-md">
                      {e.description || "—"}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-semibold border ${getModuleBadgeClass(e.sourceModule)}`}
                      >
                        {getModuleLabel(e.sourceModule, isRtl)}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-300 whitespace-nowrap">
                      {e.reference || "—"}
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-emerald-400 tabular-nums whitespace-nowrap">
                      {formatMoney(e.totalDebit, false, 3)}
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-amber-400 tabular-nums whitespace-nowrap">
                      {formatMoney(e.totalCredit, false, 3)}
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-slate-300 whitespace-nowrap">
                      {e.createdByName}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        <div className="px-4 py-3.5 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-400">
          <span className="tabular-nums">
            {t(
              "accounting.journal.pageOfTotal",
              "الصفحة {{page}} من {{totalPages}} (إجمالي {{total}} قيد)",
              { page, totalPages, total },
            )}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-sm font-medium transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              {isRtl ? (
                <ChevronRight className="h-4 w-4" />
              ) : (
                <ChevronLeft className="h-4 w-4" />
              )}
              {t("accounting.journal.thePrevious", "السابق")}
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-sm font-medium transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              {t("accounting.journal.theNext", "التالي")}
              {isRtl ? (
                <ChevronLeft className="h-4 w-4" />
              ) : (
                <ChevronRight className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Entry Detail Modal */}
      {detailOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-50"
          role="dialog"
          aria-modal="true"
          onClick={() => setDetailOpen(false)}
        >
          <div
            className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-3xl max-h-[85vh] overflow-hidden flex flex-col"
            dir={isRtl ? "rtl" : "ltr"}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Pinned Header */}
            <div className="shrink-0 flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-900">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-xl bg-emerald-500/15 text-emerald-400 border border-emerald-500/25">
                  <BookOpen className="h-5 w-5" />
                </div>
                <h2 className="text-lg font-bold text-slate-100">
                  {t("accounting.journal.registrationDetails", "تفاصيل القيد")}
                </h2>
              </div>
              <button
                type="button"
                aria-label={isRtl ? "إغلاق" : "Close"}
                className="text-slate-400 hover:text-slate-100 p-2 rounded-xl hover:bg-slate-800 transition cursor-pointer"
                onClick={() => setDetailOpen(false)}
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5 custom-scrollbar">
              {detailLoading && (
                <div className="text-center text-slate-400 py-8 text-sm">
                  {t(
                    "accounting.journal.loadingRegistrationDetails",
                    "جاري تحميل تفاصيل القيد...",
                  )}
                </div>
              )}

              {!detailLoading && selectedEntry && (
                <>
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-4 p-4 rounded-xl bg-slate-800/40 border border-slate-800 text-sm text-slate-200">
                    <div>
                      <div className="text-xs text-slate-400 mb-0.5">
                        {t("accounting.journal.registrationNumber", "رقم القيد")}
                      </div>
                      <div className="font-mono font-bold text-emerald-400 tabular-nums">
                        {selectedEntry.entryNo}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400 mb-0.5">
                        {t("accounting.journal.theDate", "التاريخ")}
                      </div>
                      <div className="tabular-nums">
                        {new Date(selectedEntry.date).toLocaleString(
                          isRtl ? "ar-LY" : "en-GB",
                        )}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400 mb-0.5">
                        {t("accounting.journal.source", "المصدر")}
                      </div>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold border ${getModuleBadgeClass(selectedEntry.sourceModule)}`}
                      >
                        {getModuleLabel(selectedEntry.sourceModule, isRtl)}
                      </span>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400 mb-0.5">
                        {t("accounting.journal.ref", "المرجع")}
                      </div>
                      <div className="font-mono text-xs">
                        {selectedEntry.reference || "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400 mb-0.5">
                        {t("accounting.journal.user", "المستخدم")}
                      </div>
                      <div>{selectedEntry.createdByName}</div>
                    </div>
                    <div className="col-span-2 md:col-span-3 pt-2 border-t border-slate-800">
                      <div className="text-xs text-slate-400 mb-0.5">
                        {t("accounting.journal.generalDescription", "الوصف العام")}
                      </div>
                      <div>{selectedEntry.description || "—"}</div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-800 overflow-x-auto">
                    <table className="w-full text-xs md:text-sm text-start text-slate-200">
                      <thead className="bg-slate-800/60 border-b border-slate-800 text-slate-400 font-semibold">
                        <tr>
                          <th className="px-3 py-2.5 text-start">#</th>
                          <th className="px-3 py-2.5 text-start">
                            {t("accounting.journal.accountNumber", "رقم الحساب")}
                          </th>
                          <th className="px-3 py-2.5 text-start">
                            {t("accounting.journal.accountName", "اسم الحساب")}
                          </th>
                          <th className="px-3 py-2.5 text-start">
                            {t("accounting.journal.debtor", "مدين")}
                          </th>
                          <th className="px-3 py-2.5 text-start">
                            {t("accounting.journal.creditor", "دائن")}
                          </th>
                          <th className="px-3 py-2.5 text-start">
                            {t("accounting.journal.note", "ملاحظة")}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {selectedEntry.lines.map((l, idx) => (
                          <tr key={`${l.lineNo ?? idx}-${l.accountId}`}>
                            <td className="px-3 py-2.5 tabular-nums text-slate-400">
                              {l.lineNo ?? idx + 1}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-sky-400">
                              {l.accountCode}
                            </td>
                            <td className="px-3 py-2.5 font-medium">
                              {l.accountName}
                            </td>
                            <td className="px-3 py-2.5 font-mono font-semibold text-emerald-400 tabular-nums whitespace-nowrap">
                              {formatMoney(l.debit, false, 3)}
                            </td>
                            <td className="px-3 py-2.5 font-mono font-semibold text-amber-400 tabular-nums whitespace-nowrap">
                              {formatMoney(l.credit, false, 3)}
                            </td>
                            <td className="px-3 py-2.5 text-slate-400">
                              {l.note || "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-slate-800/50 border-t border-slate-700 font-bold">
                        <tr>
                          <td colSpan={3} className="px-3 py-2.5 text-start">
                            {isRtl ? "الإجمالي" : "Totals"}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-emerald-400 tabular-nums whitespace-nowrap">
                            {formatMoney(selectedDebitTotal, false, 3)}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-amber-400 tabular-nums whitespace-nowrap">
                            {formatMoney(selectedCreditTotal, false, 3)}
                          </td>
                          <td />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </>
              )}
            </div>

            {/* Pinned Footer */}
            <div className="shrink-0 flex justify-end px-6 py-3.5 border-t border-slate-800 bg-slate-900">
              <button
                type="button"
                onClick={() => setDetailOpen(false)}
                className="px-5 py-2 rounded-xl border border-slate-700 bg-slate-800/60 hover:bg-slate-800 text-slate-200 text-sm font-semibold transition cursor-pointer"
              >
                {isRtl ? "إغلاق" : "Close"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AccountingJournalPage;
