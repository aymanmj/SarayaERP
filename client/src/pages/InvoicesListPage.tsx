import { ObBillingReview } from './obgyn/components/ObOperations';
// src/pages/InvoicesListPage.tsx

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  CheckCircle2,
  Eye,
  FileText,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Wallet,
} from "lucide-react";
import { apiClient } from "../api/apiClient";
import { formatDate } from "@/lib/utils";
import { Money, formatMoney } from "../utils/money";
import {
  SarayaFilterSelect,
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "../components/ui/SarayaPrimitives";

// --- Types ---
export interface InvoiceSettlementSummaryDto {
  grossTotal: string;
  discountAmount: string;
  adjustmentTotal: string;
  effectiveNetTotal: string;
  effectivePatientShare: string;
  effectiveInsuranceShare: string;
  patientGrossPaid: string;
  patientRefunded: string;
  patientNetPaid: string;
  patientDue: string;
  patientCredit: string;
  insuranceSettled: string;
  insuranceWrittenOff: string;
  insuranceDue: string;
  totalCollected: string;
  totalSettledOrWrittenOff: string;
  totalRemaining: string;
  isInsured: boolean;
}

interface InvoiceListItem {
  id: number;
  status: string;
  totalAmount: string;
  discountAmount: string;
  paidAmount: string;
  insuranceShare: string;
  patientShare: string;
  claimStatus: string | null;
  currency: string;
  createdAt: string;
  patient: { id: number; fullName: string; mrn: string };
  encounter: { id: number; type: string };
  insuranceProvider?: { id: number; name: string } | null;
  settlementSummary?: InvoiceSettlementSummaryDto;
  returns?: { id: number }[];
}

function resolveRowFinancials(inv: InvoiceListItem) {
  if (inv.settlementSummary) {
    return {
      isInsured: inv.settlementSummary.isInsured,
      patientNetPaid: Money.decimal(inv.settlementSummary.patientNetPaid || 0),
      effectiveInsuranceShare: Money.decimal(
        inv.settlementSummary.effectiveInsuranceShare || 0,
      ),
      insuranceSettled: Money.decimal(inv.settlementSummary.insuranceSettled || 0),
      insuranceWrittenOff: Money.decimal(
        inv.settlementSummary.insuranceWrittenOff || 0,
      ),
      patientDue: Money.decimal(inv.settlementSummary.patientDue || 0),
      insuranceDue: Money.decimal(inv.settlementSummary.insuranceDue || 0),
      totalCollected: Money.decimal(inv.settlementSummary.totalCollected || 0),
      totalRemaining: Money.decimal(inv.settlementSummary.totalRemaining || 0),
    };
  }

  const netRaw = Money.decimal(inv.totalAmount || 0).minus(
    Money.decimal(inv.discountAmount || 0),
  );
  const net = netRaw.gt(0) ? netRaw : Money.decimal(0);
  const insShare = Money.decimal(inv.insuranceShare || 0);
  const rawPatShare = Money.decimal(inv.patientShare || 0);
  const patShare =
    insShare.isZero() && rawPatShare.isZero() && net.gt(0) ? net : rawPatShare;
  const patPaid = Money.decimal(inv.paidAmount || 0);
  const insSettled =
    insShare.gt(0) && inv.claimStatus === "PAID" ? insShare : Money.decimal(0);
  const patDueRaw = patShare.minus(patPaid);
  const insDueRaw = insShare.minus(insSettled);
  const isCancelled = inv.status === "CANCELLED";
  const patientDue =
    isCancelled || !patDueRaw.gt(0) ? Money.decimal(0) : patDueRaw;
  const insuranceDue =
    isCancelled || !insDueRaw.gt(0) ? Money.decimal(0) : insDueRaw;
  const totalCollected = patPaid.plus(insSettled);
  const totalRemaining = isCancelled ? Money.decimal(0) : patientDue.plus(insuranceDue);

  return {
    isInsured: insShare.gt(0),
    patientNetPaid: patPaid,
    effectiveInsuranceShare: insShare,
    insuranceSettled: insSettled,
    insuranceWrittenOff: Money.decimal(0),
    patientDue,
    insuranceDue,
    totalCollected,
    totalRemaining,
  };
}

interface PaginationMeta {
  totalCount: number;
  page: number;
  limit: number;
  totalPages: number;
}

interface InvoiceListResponse {
  items: InvoiceListItem[];
  meta: PaginationMeta;
}

const statusKeys: Record<string, string> = {
  DRAFT: "treasury.common.draft",
  ISSUED: "treasury.common.issued",
  PARTIALLY_PAID: "treasury.common.partiallyPaid",
  PAID: "treasury.common.paid",
  CANCELLED: "treasury.common.cancelled",
};

export default function InvoicesListPage() {
  const { t, i18n } = useTranslation();
  const isRtl =
    (typeof i18n?.dir === "function" ? i18n.dir() : "rtl") === "rtl";
  const navigate = useNavigate();

  // دالة طباعة PDF بطريقة تتجنب حظر النوافذ المنبثقة
  const handlePrintPdf = async (invoiceId: number) => {
    const printWindow = window.open("", "_blank");
    if (printWindow) {
      printWindow.document.write(
        '<html dir="rtl"><body style="font-family: sans-serif; padding: 2rem; text-align: center;">جاري تجهيز الفاتورة...</body></html>',
      );
    }

    try {
      const response = await apiClient.get(`/billing/invoices/${invoiceId}/pdf`, {
        responseType: "blob",
      });

      const url = window.URL.createObjectURL(
        new Blob([response.data], { type: "application/pdf" }),
      );

      if (printWindow) {
        printWindow.location.href = url;
      } else {
        const link = document.createElement("a");
        link.href = url;
        link.setAttribute("target", "_blank");
        document.body.appendChild(link);
        link.click();
        link.remove();
      }

      setTimeout(() => window.URL.revokeObjectURL(url), 60000);
    } catch (err) {
      console.error("Error generating PDF:", err);
      if (printWindow) printWindow.close();
      toast.error(
        t("treasury.invoicesList.toast.pdfLoadError", "فشل تحميل ملف الـ PDF. تأكد من إعدادات السيرفر."),
      );
    }
  };

  // --- Search & Pagination ---
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 500);
    return () => clearTimeout(timer);
  }, [search]);

  const { data, isLoading: loading, isError, refetch } = useQuery<InvoiceListResponse>({
    queryKey: ["invoices", page, debouncedSearch, statusFilter],
    queryFn: async () => {
      const res = await apiClient.get<InvoiceListResponse>("/billing/invoices", {
        params: {
          page,
          limit: 15,
          search: debouncedSearch || undefined,
          status: statusFilter || undefined,
        },
      });
      return res.data;
    },
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    if (isError) {
      toast.error(t("treasury.invoicesList.toast.loadError", "فشل تحميل قائمة الفواتير"));
    }
  }, [isError, t]);

  const invoices = useMemo(() => data?.items || [], [data?.items]);
  const meta = data?.meta;

  const pageKpis = useMemo(() => {
    const pageTotal = Money.sumPosted(...invoices.map((inv) => inv.totalAmount || 0));
    const pagePaid = Money.sumPosted(
      ...invoices.map((inv) => resolveRowFinancials(inv).totalCollected),
    );
    return {
      pageTotal: pageTotal.toFixed(3),
      pagePaid: pagePaid.toFixed(3),
    };
  }, [invoices]);

  return (
    <div
      className="flex flex-col h-full text-slate-100 p-4 md:p-6 space-y-5"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <ObBillingReview />
      {/* Header */}
      <SarayaPageHeader
        icon={<Receipt className="w-5 h-5" />}
        title={t("treasury.invoicesList.title", "سجل الفواتير")}
        subtitle={t(
          "treasury.invoicesList.subtitle",
          "إدارة المطالبات المالية، التحصيل، وحالات التأمين.",
        )}
      />

      {/* 3 KPI Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <SarayaKpiCard
          label={t("treasury.invoicesList.table.total", "إجمالي الفواتير")}
          value={meta?.totalCount ?? 0}
          accent="sky"
          icon={<FileText className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label={t("treasury.invoicesList.kpiPageTotal", "إجمالي الصفحة الحالية")}
          value={formatMoney(pageKpis.pageTotal)}
          accent="indigo"
          icon={<Wallet className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label={t("treasury.invoicesList.table.paid", "تم دفعه")}
          value={formatMoney(pageKpis.pagePaid)}
          accent="emerald"
          icon={<CheckCircle2 className="w-5 h-5" />}
        />
      </div>

      {/* Filters Bar */}
      <div className="saraya-card bg-slate-900/60 border border-slate-800 p-4 rounded-2xl flex flex-wrap gap-3 items-center shadow-sm">
        <div className="flex-1 min-w-[250px] relative group">
          <Search
            className={`w-4 h-4 absolute top-1/2 -translate-y-1/2 text-slate-500 group-focus-within:text-sky-400 pointer-events-none ${
              isRtl ? "right-3.5" : "left-3.5"
            }`}
          />
          <input
            className={`w-full bg-slate-950 border border-slate-800 rounded-xl py-2.5 text-sm focus:border-sky-500 outline-none transition-all ${
              isRtl ? "pr-10 pl-4" : "pl-10 pr-4"
            }`}
            placeholder={t(
              "treasury.invoicesList.placeholder",
              "البحث باسم المريض أو رقم الملف أو رقم الفاتورة...",
            )}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>

        <div className="w-52">
          <SarayaFilterSelect
            value={statusFilter}
            onChange={(val) => {
              setStatusFilter(val);
              setPage(1);
            }}
            placeholder={t("treasury.invoicesList.filterStatus", "الحالة: الكل")}
            allLabel={t("treasury.invoicesList.filterStatus", "الحالة: الكل")}
            options={[
              { value: "ISSUED", label: t("treasury.common.issued", "صادرة") },
              {
                value: "PARTIALLY_PAID",
                label: t("treasury.common.partiallyPaid", "مدفوعة جزئياً"),
              },
              { value: "PAID", label: t("treasury.common.paid", "مدفوعة") },
              { value: "CANCELLED", label: t("treasury.common.cancelled", "ملغاة") },
            ]}
          />
        </div>

        <button
          type="button"
          onClick={() => refetch()}
          className="px-5 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-xl text-sm font-bold border border-slate-700 transition-all inline-flex items-center gap-2"
        >
          <RefreshCw className="w-4 h-4" />
          {t("treasury.invoicesList.updateBtn", "تحديث")}
        </button>
      </div>

      {/* Main Table */}
      <div className="flex-1 saraya-card bg-slate-900/50 border border-slate-800 rounded-2xl overflow-hidden flex flex-col shadow-sm">
        <div className="overflow-x-auto flex-1 custom-scrollbar">
          <table className={`w-full text-sm ${isRtl ? "text-right" : "text-left"}`}>
            <thead className="bg-slate-950/60 text-slate-400 sticky top-0 z-10 border-b border-slate-800 text-xs">
              <tr>
                <th className="px-5 py-3.5 font-semibold">
                  {t("treasury.invoicesList.table.id", "رقم الفاتورة")}
                </th>
                <th className="px-5 py-3.5 font-semibold">
                  {t("treasury.invoicesList.table.patient", "المريض")}
                </th>
                <th className="px-5 py-3.5 font-semibold">
                  {t("treasury.invoicesList.table.date", "تاريخ الإصدار")}
                </th>
                <th className="px-5 py-3.5 font-semibold">
                  {t("treasury.invoicesList.table.total", "إجمالي الفاتورة")}
                </th>
                <th className="px-5 py-3.5 font-semibold text-center">
                  {t("treasury.invoicesList.table.typeStatus", "النوع / الحالة")}
                </th>
                <th className="px-5 py-3.5 font-semibold text-center">
                  {t("treasury.invoicesList.table.paid", "تم دفعه")}
                </th>
                <th className="px-5 py-3.5 font-semibold text-center">
                  {t("treasury.invoicesList.table.remaining", "المتبقي")}
                </th>
                <th className="px-5 py-3.5 font-semibold text-center">
                  {t("treasury.invoicesList.table.actions", "الإجراءات")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/50 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={8} className="text-center py-16 text-slate-500">
                    {t("treasury.invoicesList.loading", "جارِ تحميل الفواتير...")}
                  </td>
                </tr>
              ) : invoices.length === 0 ? (
                <tr>
                  <td colSpan={8} className="text-center py-16 text-slate-500">
                    {t("treasury.invoicesList.empty", "لا توجد فواتير مطابقة للبحث.")}
                  </td>
                </tr>
              ) : (
                invoices.map((inv) => {
                  const hasReturns = Boolean(inv.returns && inv.returns.length > 0);
                  const fin = resolveRowFinancials(inv);
                  const hasInsurance = fin.isInsured;
                  const due = fin.totalRemaining;

                  return (
                    <tr key={inv.id} className="hover:bg-white/[0.02] transition-colors">
                      <td className="px-5 py-3.5">
                        <SarayaLtrBadge className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-400 border border-sky-500/25 text-xs font-semibold">
                          #{inv.id}
                        </SarayaLtrBadge>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex flex-col items-start gap-1">
                          <span className="font-semibold text-slate-100">
                            {inv.patient?.fullName}
                          </span>
                          {inv.patient?.mrn && (
                            <SarayaLtrBadge className="text-[11px] text-slate-400">
                              {inv.patient.mrn}
                            </SarayaLtrBadge>
                          )}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-slate-400 tabular-nums">
                        {formatDate(inv.createdAt)}
                      </td>
                      <td
                        dir="ltr"
                        className="px-5 py-3.5 font-mono tabular-nums text-slate-100 font-semibold"
                      >
                        {formatMoney(inv.totalAmount, false)}
                      </td>
                      <td className="px-5 py-3.5 text-center">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                            hasReturns
                              ? "bg-rose-900/30 text-rose-400 border-rose-500/30 line-through"
                              : inv.status === "PAID"
                                ? "bg-emerald-900/30 text-emerald-400 border-emerald-500/30"
                                : inv.status === "PARTIALLY_PAID"
                                  ? "bg-amber-900/20 text-amber-400 border-amber-500/30"
                                  : "bg-slate-800 text-slate-300 border-slate-700"
                          }`}
                        >
                          {hasReturns
                            ? t("treasury.invoicesList.creditNote", "MERGED / REFUNDED")
                            : t(statusKeys[inv.status] || inv.status, inv.status)}
                        </span>
                        {hasReturns && (
                          <div className="text-[10px] text-rose-400 font-bold mt-1">
                            {t("treasury.invoicesList.creditNote", "تم الإرجاع")}
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-center">
                        <div
                          dir="ltr"
                          className={`font-mono tabular-nums font-semibold ${
                            fin.totalCollected.gt(0)
                              ? "text-emerald-400"
                              : "text-slate-400"
                          }`}
                        >
                          {formatMoney(fin.totalCollected.toFixed(3), false)}
                        </div>
                        {hasInsurance && (
                          <div className="mt-1 flex flex-wrap justify-center gap-1 text-[10px]">
                            <span
                              dir="ltr"
                              className="px-1.5 py-0.5 rounded bg-slate-800/80 text-slate-300 border border-slate-700 font-mono tabular-nums"
                              title="مدفوع المريض"
                            >
                              مريض: {formatMoney(fin.patientNetPaid.toFixed(3), false)}
                            </span>
                            <span
                              dir="ltr"
                              className={`px-1.5 py-0.5 rounded border font-mono tabular-nums ${
                                fin.insuranceDue.lte("0.001")
                                  ? "bg-emerald-900/25 text-emerald-300 border-emerald-500/30"
                                  : "bg-purple-900/30 text-purple-300 border-purple-500/30"
                              }`}
                              title={inv.insuranceProvider?.name || "التأمين الصحي"}
                            >
                              تأمين: {formatMoney(fin.effectiveInsuranceShare.toFixed(3), false)} (
                              {fin.insuranceDue.lte("0.001")
                                ? "مسوّى"
                                : inv.claimStatus || "PENDING"}
                              )
                            </span>
                          </div>
                        )}
                      </td>
                      <td
                        dir="ltr"
                        className={`px-5 py-3.5 text-center font-mono tabular-nums font-bold ${
                          due.gt("0.001") ? "text-amber-400" : "text-emerald-400"
                        }`}
                      >
                        <div>{formatMoney(due.toFixed(3), false)}</div>
                        {due.gt("0.001") && hasInsurance && (
                          <div className="text-[10px] font-normal text-slate-400 mt-0.5">
                            مريض {formatMoney(fin.patientDue.toFixed(3), false)} · تأمين{" "}
                            {formatMoney(fin.insuranceDue.toFixed(3), false)}
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-center">
                        <div className="flex justify-center gap-2">
                          <button
                            type="button"
                            onClick={() => navigate(`/billing/invoices/${inv.id}`)}
                            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg text-[11px] font-semibold transition-all border border-slate-700 inline-flex items-center gap-1"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            {t("treasury.invoicesList.detailsBtn", "التفاصيل")}
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePrintPdf(inv.id)}
                            className="px-3 py-1.5 bg-sky-600 hover:bg-sky-500 text-white rounded-lg text-[11px] font-bold shadow-sm transition-all inline-flex items-center gap-1"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            {t("treasury.invoicesList.printBtn", "طباعة")}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Footer & Pagination */}
        <div className="bg-slate-950/60 border-t border-slate-800 px-5 py-3.5 flex justify-between items-center text-xs">
          <div className="text-slate-400">
            {t("treasury.invoicesList.table.total", "إجمالي الفواتير")}:{" "}
            <span className="text-slate-100 font-bold tabular-nums">{meta?.totalCount ?? 0}</span>
          </div>
          <div className="flex gap-2 items-center">
            <button
              type="button"
              disabled={page === 1 || loading}
              onClick={() => setPage((p) => p - 1)}
              className="px-3.5 py-1.5 bg-slate-900 border border-slate-800 rounded-xl disabled:opacity-30 hover:border-sky-500/40 transition-colors"
            >
              {t("treasury.common.previous", "السابق")}
            </button>

            <div className="flex items-center px-3 text-slate-400 tabular-nums">
              {t("patients.paginationPage", "صفحة")}{" "}
              <span className="text-sky-400 font-bold mx-1">{page}</span>{" "}
              {t("patients.paginationOf", "من")}{" "}
              <span className="text-slate-100 font-bold mx-1">{meta?.totalPages || 1}</span>
            </div>

            <button
              type="button"
              disabled={page >= (meta?.totalPages || 1) || loading}
              onClick={() => setPage((p) => p + 1)}
              className="px-3.5 py-1.5 bg-slate-900 border border-slate-800 rounded-xl disabled:opacity-30 hover:border-sky-500/40 transition-colors"
            >
              {t("treasury.common.next", "التالي")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
