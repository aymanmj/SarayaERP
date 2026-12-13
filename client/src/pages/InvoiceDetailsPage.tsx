// src/pages/InvoiceDetailsPage.tsx

import { useMemo, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowRight,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CreditCard,
  ExternalLink,
  FileText,
  Printer,
  Receipt,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  User,
} from "lucide-react";
import { apiClient } from "../api/apiClient";
import { Money, formatMoney as formatMoneyUtil } from "../utils/money";
import { InvoiceAdjustmentsPanel } from "../components/InvoiceAdjustmentsPanel";
import { InvoiceRefundsPanel } from "../components/InvoiceRefundsPanel";
import type { InvoiceSettlementSummaryDto } from "./InvoicesListPage";

type InvoiceStatus =
  | "DRAFT"
  | "ISSUED"
  | "PARTIALLY_PAID"
  | "PAID"
  | "CANCELLED";

type PatientLite = {
  id: number;
  fullName: string;
  mrn: string;
};

type EncounterLite = {
  id: number;
  type: string;
  status: string;
  admissionDate?: string | null;
  dischargeDate?: string | null;
  wardName?: string | null;
};

type FinancialYearLite = {
  id: number;
  code: string;
  name: string;
};

type FinancialPeriodLite = {
  id: number;
  periodCode: string;
  periodIndex: number;
  monthStartDate: string;
  monthEndDate: string;
};

type ServiceItemLite = {
  id: number;
  name: string;
  code?: string | null;
  nameAr?: string | null;
};

type ChargeLine = {
  id: number;
  quantity: number | string;
  unitPrice: number | string | null;
  totalAmount: number | string | null;
  notes?: string | null;
  serviceItem: ServiceItemLite;
};

type PaymentLite = {
  id: number;
  amount: number | string;
  method: string;
  reference: string | null;
  paidAt: string | null;
  isDepositApplication?: boolean;
  isGatewayPayment?: boolean;
  cashier?: { id: number; fullName: string } | null;
};

type ClaimReceiptLite = {
  id: number;
  amount: string;
  netAmount: string;
  adjustmentAmount: string;
  reason?: string | null;
  createdAt: string;
  eraLineItem?: {
    id: number;
    eraId: number;
    paidAmount: string;
    adjustmentAmount: string;
  } | null;
};

type ClaimLite = {
  id: number;
  claimNumber: string;
  status: string;
  claimedAmount: string;
  paidAmount: string | null;
  adjustmentAmount: string | null;
  submittedAt: string | null;
  paidAt: string | null;
  batchNumber: string | null;
  providerName: string | null;
  receiptsTotal: string;
  receipts?: ClaimReceiptLite[];
};

type InsuranceSettlementLite = {
  id: number;
  settlementId: number;
  bankReference: string;
  settledAt: string;
  allocatedAmount: string;
  refundedAmount: string;
  netAllocatedAmount: string;
};

type InsuranceWriteOffLite = {
  id: number;
  amount: string;
  category: string;
  reason: string;
  createdAt: string;
  reviewedAt: string | null;
};

type InvoiceLite = {
  amountDue?: string;
  patientCredit?: string;
  refundedAmount?: string;
  netPaidAmount?: string;
  effectivePatientShare?: string;
  effectiveInsuranceShare?: string;
  adjustmentAmount?: string;
  claimStatus?: string | null;
  insuranceProviderId?: number | null;
  insuranceProvider?: { id: number; name: string } | null;
  insuranceShare?: number | string | null;
  patientShare?: number | string | null;
  id: number;
  status: InvoiceStatus;
  type?: string;
  originalInvoiceId?: number | null;
  totalAmount: number | string | null;
  discountAmount: number | string | null;
  paidAmount: number | string | null;
  currency: string;
  createdAt: string;
  financialYear: FinancialYearLite | null;
  financialPeriod: FinancialPeriodLite | null;
};

type InvoicePrintResponse = {
  invoice: InvoiceLite;
  encounter: EncounterLite;
  patient: PatientLite;
  charges: ChargeLine[];
  payments: PaymentLite[];
  creditNotes?: InvoiceLite[];
  settlementSummary?: InvoiceSettlementSummaryDto;
  claims?: ClaimLite[];
  insuranceSettlements?: InsuranceSettlementLite[];
  insuranceWriteOffs?: InsuranceWriteOffLite[];
};

function formatDateTime(iso?: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("ar-LY-u-nu-latn", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatMoney(val: number | string | null | undefined) {
  return formatMoneyUtil(val, false);
}

function formatQuantity(qty: number | string | null | undefined) {
  if (qty === null || qty === undefined || qty === "") return "0";
  const num = Number(qty);
  if (!Number.isFinite(num)) return String(qty);
  if (Number.isInteger(num)) return String(num);
  return num.toFixed(2).replace(/\.?0+$/, "");
}

function statusLabel(status: InvoiceStatus) {
  switch (status) {
    case "DRAFT":
      return "مسودة";
    case "ISSUED":
      return "صادرة";
    case "PARTIALLY_PAID":
      return "مدفوعة جزئياً";
    case "PAID":
      return "مدفوعة";
    case "CANCELLED":
      return "ملغاة";
    default:
      return status;
  }
}

function paymentMethodLabel(
  method: string,
  isDepositApplication?: boolean,
  isGatewayPayment?: boolean,
  reference?: string | null,
) {
  if (isDepositApplication) return "تطبيق أمانة";
  if (isGatewayPayment || reference?.startsWith("sb_txn_")) {
    return "دفع إلكتروني";
  }
  switch (method) {
    case "CASH":
      return "نقدي";
    case "CARD":
      return "بطاقة مصرفية";
    case "TRANSFER":
      return "تحويل بنكي";
    case "INSURANCE":
      return "تسوية تأمينية";
    case "ONLINE":
    case "GATEWAY":
      return "دفع إلكتروني";
    default:
      return method || "أخرى";
  }
}

function encounterTypeLabel(type?: string | null) {
  switch (type) {
    case "IPD":
      return "إيواء (IPD)";
    case "ER":
      return "طوارئ (ER)";
    case "OPD":
      return "عيادات خارجية (OPD)";
    default:
      return type || "—";
  }
}

const statusKeys: Record<string, string> = {
  DRAFT: "treasury.common.draft",
  ISSUED: "treasury.common.issued",
  PARTIALLY_PAID: "treasury.common.partiallyPaid",
  PAID: "treasury.common.paid",
  CANCELLED: "treasury.common.cancelled",
};

export default function InvoiceDetailsPage() {
  const { t, i18n } = useTranslation();
  const isRtl =
    (typeof i18n?.dir === "function" ? i18n.dir() : "rtl") === "rtl";
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [isReturnModalOpen, setIsReturnModalOpen] = useState(false);
  const [returnReason, setReturnReason] = useState("");
  const [showGovernancePanels, setShowGovernancePanels] = useState(false);

  const {
    data,
    isLoading: loading,
    refetch,
  } = useQuery({
    queryKey: ["invoice", id],
    queryFn: async () => {
      if (!id) throw new Error("No ID");
      const res = await apiClient.get<InvoicePrintResponse>(
        `/billing/invoices/${id}/print`,
      );
      return res.data;
    },
    enabled: !!id,
  });

  const createReturnMutation = useMutation({
    mutationFn: async () => {
      await apiClient.post(`/billing/invoices/${id}/return`, {
        reason: returnReason,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["invoice", id] });
      toast.success(
        t("treasury.invoiceDetails.toast.returnSuccess", "تم إنشاء المرتجع بنجاح"),
      );
      setIsReturnModalOpen(false);
      setReturnReason("");
    },
    onError: (err: any) => {
      console.error(err);
      toast.error(
        err.response?.data?.message ||
          t("treasury.invoiceDetails.toast.returnError", "فشل إنشاء المرتجع"),
      );
    },
  });

  const summary = useMemo(() => {
    if (!data) return null;
    if (data.settlementSummary) return data.settlementSummary;

    const inv = data.invoice;
    const gross = Money.decimal(inv.totalAmount ?? 0);
    const disc = Money.decimal(inv.discountAmount ?? 0);
    const adj = Money.decimal(inv.adjustmentAmount ?? 0);
    const baseNet = gross.minus(disc);
    const netRaw = baseNet.plus(adj);
    const net = netRaw.gt(0) ? netRaw : Money.decimal(0);
    const insShare = Money.decimal(
      inv.effectiveInsuranceShare ?? inv.insuranceShare ?? 0,
    );
    const patShareRaw = Money.decimal(
      inv.effectivePatientShare ?? inv.patientShare ?? 0,
    );
    const patShare =
      insShare.isZero() && patShareRaw.isZero() && net.gt(0) ? net : patShareRaw;
    const patGrossPaid = Money.decimal(inv.paidAmount ?? 0);
    const patRefunded = Money.decimal(inv.refundedAmount ?? 0);
    const patNetPaid = Money.decimal(
      inv.netPaidAmount ?? patGrossPaid.minus(patRefunded),
    );
    const insSettled =
      insShare.gt(0) && inv.claimStatus === "PAID"
        ? insShare
        : Money.decimal(0);
    const patBalance = patShare.minus(patNetPaid);
    const patDue =
      inv.status === "CANCELLED" || !patBalance.gt(0)
        ? Money.decimal(0)
        : patBalance;
    const patCredit = patBalance.lt(0) ? patBalance.negated() : Money.decimal(0);
    const insDueRaw = insShare.minus(insSettled);
    const insDue =
      inv.status === "CANCELLED" || !insDueRaw.gt(0)
        ? Money.decimal(0)
        : insDueRaw;
    const collected = patNetPaid.plus(insSettled);
    const remaining =
      inv.status === "CANCELLED" ? Money.decimal(0) : patDue.plus(insDue);

    return {
      grossTotal: Money.toDbString(gross),
      discountAmount: Money.toDbString(disc),
      adjustmentTotal: Money.toDbString(adj),
      effectiveNetTotal: Money.toDbString(net),
      effectivePatientShare: Money.toDbString(patShare),
      effectiveInsuranceShare: Money.toDbString(insShare),
      patientGrossPaid: Money.toDbString(patGrossPaid),
      patientRefunded: Money.toDbString(patRefunded),
      patientNetPaid: Money.toDbString(patNetPaid),
      patientDue: Money.toDbString(patDue),
      patientCredit: Money.toDbString(patCredit),
      insuranceSettled: Money.toDbString(insSettled),
      insuranceWrittenOff: "0.000",
      insuranceDue: Money.toDbString(insDue),
      totalCollected: Money.toDbString(collected),
      totalSettledOrWrittenOff: Money.toDbString(collected),
      totalRemaining: Money.toDbString(remaining),
      isInsured: insShare.gt(0),
    };
  }, [data]);

  const handleCreateReturn = () => {
    if (!id || !returnReason) return;
    createReturnMutation.mutate();
  };

  const handleDownloadPdf = async () => {
    if (!id) return;

    try {
      const response = await apiClient.get(`/billing/invoices/${id}/pdf`, {
        responseType: "blob",
      });

      const url = window.URL.createObjectURL(
        new Blob([response.data], { type: "application/pdf" }),
      );

      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("target", "_blank");
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => window.URL.revokeObjectURL(url), 60000);
    } catch (err) {
      console.error(err);
      toast.error(
        t(
          "treasury.invoicesList.toast.pdfLoadError",
          "فشل تحميل ملف الـ PDF. تأكد من إعدادات السيرفر.",
        ),
      );
    }
  };

  if (!id) {
    return (
      <div className="p-6 text-sm text-rose-400">
        {t("treasury.invoiceDetails.toast.noInvoiceId", "لم يتم تمرير رقم الفاتورة في الرابط.")}
      </div>
    );
  }

  if (!data && loading) {
    return (
      <div className="p-6 text-sm text-slate-300">
        {t("treasury.invoiceDetails.loading", "جارِ تحميل بيانات الفاتورة...")}
      </div>
    );
  }

  if (!data && !loading) {
    return (
      <div className="p-6 text-sm text-slate-300">
        {t("treasury.invoiceDetails.notFound", "لم يتم العثور على بيانات هذه الفاتورة.")}
      </div>
    );
  }

  const {
    invoice,
    patient,
    encounter,
    charges,
    payments,
    creditNotes = [],
    claims = [],
    insuranceSettlements = [],
    insuranceWriteOffs = [],
  } = data!;

  const currency = invoice.currency || "LYD";
  const netDec = Money.decimal(summary?.effectiveNetTotal ?? 0);
  const collectedDec = Money.decimal(summary?.totalCollected ?? 0);
  const remainingDec = Money.decimal(summary?.totalRemaining ?? 0);
  const patDueDec = Money.decimal(summary?.patientDue ?? 0);
  const patCreditDec = Money.decimal(summary?.patientCredit ?? 0);
  const insSettledDec = Money.decimal(summary?.insuranceSettled ?? 0);
  const insWrittenOffDec = Money.decimal(summary?.insuranceWrittenOff ?? 0);
  const insDueDec = Money.decimal(summary?.insuranceDue ?? 0);
  const patRefundedDec = Money.decimal(summary?.patientRefunded ?? 0);
  const collectionPercent = netDec.gt(0)
    ? Math.min(
        100,
        Math.max(
          0,
          Number(
            collectedDec
              .plus(insWrittenOffDec)
              .div(netDec)
              .mul(100)
              .toFixed(1),
          ),
        ),
      )
    : 100;
  const showInsuranceSection =
    Boolean(summary?.isInsured) ||
    claims.length > 0 ||
    insuranceSettlements.length > 0 ||
    insuranceWriteOffs.length > 0;

  return (
    <div
      className="flex flex-col gap-5 p-4 md:p-6 text-slate-100"
      dir={isRtl ? "rtl" : "ltr"}
    >
      {/* Top Hero Header */}
      <div className="saraya-card bg-slate-900/70 border border-slate-800 rounded-2xl p-4 md:p-5 flex flex-wrap items-center justify-between gap-4 shadow-sm">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
              <Receipt className="w-5 h-5" />
            </div>
            <h1 className="text-xl md:text-2xl font-extrabold text-slate-100">
              {t("treasury.invoiceDetails.title", "تفاصيل الفاتورة")} #{invoice.id}
            </h1>
            <span
              className={`px-3 py-0.5 rounded-full text-xs font-bold border ${
                invoice.status === "PAID"
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                  : invoice.status === "PARTIALLY_PAID"
                    ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                    : invoice.status === "CANCELLED"
                      ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                      : "bg-slate-800 text-slate-200 border-slate-700"
              }`}
            >
              {t(statusKeys[invoice.status] || "", statusLabel(invoice.status))}
            </span>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-800 text-slate-300 border border-slate-700">
              {encounterTypeLabel(encounter.type)}
            </span>
            {summary?.isInsured ? (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-purple-500/15 text-purple-300 border border-purple-500/30 inline-flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5" />
                {invoice.insuranceProvider?.name || "تأمين صحي"}
              </span>
            ) : (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-teal-500/15 text-teal-300 border border-teal-500/30">
                دفع مباشر
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400">
            {t(
              "treasury.invoiceDetails.subtitle",
              "بيان شامل لحصة المريض، تسويات التأمين الصحي، قنوات التحصيل، والبنود المسعرة.",
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 inline-flex items-center gap-1.5"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            رجوع
          </button>
          <button
            type="button"
            onClick={() => refetch()}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-emerald-500/30 inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            تحديث
          </button>

          {creditNotes.length > 0 && (
            <span className="px-3 py-2 rounded-xl text-xs font-semibold bg-rose-600/20 text-rose-300 border border-rose-600/30">
              {t("treasury.invoiceDetails.returnSuccess", {
                id: creditNotes[0].id,
                defaultValue: `مرتجع #${creditNotes[0].id}`,
              })}
            </span>
          )}

          {(invoice.status === "PAID" ||
            invoice.status === "ISSUED" ||
            invoice.status === "PARTIALLY_PAID") &&
            creditNotes.length === 0 && (
              <button
                type="button"
                disabled
                title={t(
                  "treasury.invoiceDetails.legacyReturnDisabled",
                  "مسار المرتجع القديم موقوف لحين استكمال التسوية والاسترداد المعتمدين",
                )}
                className="px-3 py-2 rounded-xl text-xs font-semibold bg-slate-800/60 text-slate-400 border border-slate-700/60 cursor-not-allowed"
              >
                {t("treasury.invoiceDetails.returnUnavailable", "المرتجع موقوف مؤقتًا")}
              </button>
            )}

          <button
            type="button"
            onClick={() => navigate(`/invoices/${invoice.id}/print`)}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-sky-300 border border-sky-500/30 inline-flex items-center gap-1.5"
          >
            <FileText className="w-3.5 h-3.5" />
            معاينة الطباعة
          </button>

          <button
            type="button"
            onClick={handleDownloadPdf}
            className="px-4 py-2 rounded-xl text-xs font-extrabold bg-sky-600 hover:bg-sky-500 text-white shadow-sm inline-flex items-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" />
            طباعة PDF
          </button>
        </div>
      </div>

      {/* 5-Card Financial Truth Strip */}
      {summary && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3.5">
          {/* 1. Net Total */}
          <div className="saraya-card bg-slate-900/70 border border-slate-800 rounded-2xl p-4 space-y-1.5">
            <div className="text-[11px] font-bold text-slate-400">
              صافي قيمة الفاتورة
            </div>
            <div
              dir="ltr"
              className="text-xl font-black text-slate-100 font-mono tabular-nums"
            >
              {formatMoney(summary.effectiveNetTotal)}{" "}
              <span className="text-xs font-semibold text-slate-400">
                {currency}
              </span>
            </div>
            <div className="text-[11px] text-slate-400 flex flex-wrap gap-2">
              <span>الإجمالي: {formatMoney(summary.grossTotal)}</span>
              {Money.decimal(summary.discountAmount).gt(0) && (
                <span className="text-rose-400">
                  خصم: -{formatMoney(summary.discountAmount)}
                </span>
              )}
              {!Money.decimal(summary.adjustmentTotal).isZero() && (
                <span className="text-sky-300">
                  تعديل: {formatMoney(summary.adjustmentTotal)}
                </span>
              )}
            </div>
          </div>

          {/* 2. Patient Account */}
          <div className="saraya-card bg-slate-900/70 border border-slate-800 rounded-2xl p-4 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-400">
              <span>حساب المريض</span>
              <User className="w-3.5 h-3.5 text-sky-400" />
            </div>
            <div
              dir="ltr"
              className="text-xl font-black text-emerald-400 font-mono tabular-nums"
            >
              {formatMoney(summary.patientNetPaid)}{" "}
              <span className="text-xs font-semibold text-slate-400">
                {currency}
              </span>
            </div>
            <div className="text-[11px] text-slate-400 space-y-0.5">
              <div className="flex justify-between">
                <span>الحصة المستحقة:</span>
                <span className="font-mono font-semibold text-slate-200">
                  {formatMoney(summary.effectivePatientShare)}
                </span>
              </div>
              {patCreditDec.gt("0.001") ? (
                <div className="flex justify-between text-sky-300 font-semibold">
                  <span>رصيد دائن للمريض:</span>
                  <span className="font-mono">
                    {formatMoney(summary.patientCredit)}
                  </span>
                </div>
              ) : (
                <div className="flex justify-between">
                  <span>متبقي على المريض:</span>
                  <span
                    className={`font-mono font-semibold ${
                      patDueDec.gt("0.001") ? "text-amber-300" : "text-emerald-300"
                    }`}
                  >
                    {formatMoney(summary.patientDue)}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* 3. Insurance Account */}
          <div className="saraya-card bg-slate-900/70 border border-slate-800 rounded-2xl p-4 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-400">
              <span>حساب التأمين الصحي</span>
              <ShieldCheck className="w-3.5 h-3.5 text-purple-400" />
            </div>
            {summary.isInsured ? (
              <>
                <div
                  dir="ltr"
                  className="text-xl font-black text-purple-300 font-mono tabular-nums"
                >
                  {formatMoney(summary.insuranceSettled)}{" "}
                  <span className="text-xs font-semibold text-slate-400">
                    {currency}
                  </span>
                </div>
                <div className="text-[11px] text-slate-400 space-y-0.5">
                  <div className="flex justify-between">
                    <span>حصة التأمين:</span>
                    <span className="font-mono font-semibold text-slate-200">
                      {formatMoney(summary.effectiveInsuranceShare)}
                    </span>
                  </div>
                  {insWrittenOffDec.gt(0) && (
                    <div className="flex justify-between text-amber-300">
                      <span>شطب تعاقدي:</span>
                      <span className="font-mono">
                        {formatMoney(summary.insuranceWrittenOff)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>متبقي على التأمين:</span>
                    <span
                      className={`font-mono font-semibold ${
                        insDueDec.gt("0.001")
                          ? "text-amber-300"
                          : "text-emerald-300"
                      }`}
                    >
                      {formatMoney(summary.insuranceDue)}
                    </span>
                  </div>
                </div>
              </>
            ) : (
              <div className="pt-2 text-xs text-slate-400">
                فاتورة نقدية مباشرة (بدون تغطية تأمينية)
              </div>
            )}
          </div>

          {/* 4. Total Collected Across All Channels */}
          <div className="saraya-card bg-slate-900/70 border border-slate-800 rounded-2xl p-4 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-400">
              <span>إجمالي المحصّل الفعلي</span>
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
            </div>
            <div
              dir="ltr"
              className="text-xl font-black text-emerald-400 font-mono tabular-nums"
            >
              {formatMoney(summary.totalCollected)}{" "}
              <span className="text-xs font-semibold text-slate-400">
                {currency}
              </span>
            </div>
            <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-500 transition-all"
                style={{ width: `${collectionPercent}%` }}
              />
            </div>
            <div className="text-[11px] text-slate-400 flex justify-between">
              <span>نسبة التحصيل والتسوية</span>
              <span className="font-mono font-bold text-emerald-300">
                {collectionPercent}%
              </span>
            </div>
          </div>

          {/* 5. True Remaining Balance */}
          <div
            className={`saraya-card rounded-2xl p-4 space-y-1.5 border ${
              remainingDec.gt("0.001")
                ? "bg-amber-950/20 border-amber-500/35"
                : "bg-emerald-950/20 border-emerald-500/35"
            }`}
          >
            <div className="text-[11px] font-bold text-slate-300">
              المتبقي الفعلي غير المسدد
            </div>
            <div
              dir="ltr"
              className={`text-xl font-black font-mono tabular-nums ${
                remainingDec.gt("0.001") ? "text-amber-300" : "text-emerald-300"
              }`}
            >
              {formatMoney(summary.totalRemaining)}{" "}
              <span className="text-xs font-semibold opacity-80">{currency}</span>
            </div>
            <div className="text-[11px]">
              {remainingDec.lte("0.001") ? (
                <span className="text-emerald-300 font-semibold">
                  مسددة بالكامل عبر القنوات المعتمدة
                </span>
              ) : (
                <span className="text-amber-200/90">
                  مريض {formatMoney(summary.patientDue)} · تأمين{" "}
                  {formatMoney(summary.insuranceDue)}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Patient, Encounter & Fiscal Metadata Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="saraya-card bg-slate-900/60 border border-slate-800 rounded-2xl p-4 text-xs space-y-2.5">
          <div className="flex items-center gap-2 text-slate-300 font-bold border-b border-slate-800 pb-2">
            <User className="w-4 h-4 text-sky-400" />
            <span>{t("treasury.invoiceDetails.patientData", "بيانات المريض")}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">الاسم:</span>
            <span className="font-bold text-slate-100">{patient.fullName}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">رقم الملف (MRN):</span>
            <span dir="ltr" className="font-mono font-bold text-sky-300">
              {patient.mrn}
            </span>
          </div>
          {invoice.insuranceProvider?.name && (
            <div className="flex justify-between">
              <span className="text-slate-400">الضامن / شركة التأمين:</span>
              <span className="font-semibold text-purple-300">
                {invoice.insuranceProvider.name}
              </span>
            </div>
          )}
        </div>

        <div className="saraya-card bg-slate-900/60 border border-slate-800 rounded-2xl p-4 text-xs space-y-2.5">
          <div className="flex items-center gap-2 text-slate-300 font-bold border-b border-slate-800 pb-2">
            <Building2 className="w-4 h-4 text-teal-400" />
            <span>{t("treasury.invoiceDetails.encounterData", "بيانات الحالة الطبية")}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">رقم الحالة:</span>
            <span dir="ltr" className="font-mono font-bold text-slate-100">
              #{encounter.id}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">نوع الحالة:</span>
            <span className="font-semibold text-slate-200">
              {encounterTypeLabel(encounter.type)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">حالة الزيارة:</span>
            <span className="font-semibold text-slate-200">{encounter.status}</span>
          </div>
          {encounter.wardName && (
            <div className="flex justify-between">
              <span className="text-slate-400">الجناح / القسم:</span>
              <span className="font-semibold text-slate-200">{encounter.wardName}</span>
            </div>
          )}
        </div>

        <div className="saraya-card bg-slate-900/60 border border-slate-800 rounded-2xl p-4 text-xs space-y-2.5">
          <div className="flex items-center gap-2 text-slate-300 font-bold border-b border-slate-800 pb-2">
            <Calendar className="w-4 h-4 text-indigo-400" />
            <span>{t("treasury.invoiceDetails.invoiceMeta", "البيانات المحاسبية والفترة")}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">تاريخ الإصدار:</span>
            <span dir="ltr" className="font-mono text-slate-200">
              {formatDateTime(invoice.createdAt)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">السنة المالية:</span>
            <span className="font-semibold text-slate-200">
              {invoice.financialYear
                ? `${invoice.financialYear.code} – ${invoice.financialYear.name}`
                : "—"}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">الفترة المحاسبية:</span>
            <span dir="ltr" className="font-mono text-slate-200">
              {invoice.financialPeriod ? invoice.financialPeriod.periodCode : "—"}
            </span>
          </div>
          {summary?.isInsured && (
            <div className="flex justify-between">
              <span className="text-slate-400">حالة مطالبة التأمين:</span>
              <span className="font-mono font-bold text-purple-300">
                {invoice.claimStatus || "PENDING"}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Return Modal */}
      {isReturnModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="w-[400px] bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl p-6">
            <h2 className="text-xl font-bold mb-4 text-rose-400">
              {t("treasury.invoiceDetails.returnModalTitle", "إنشاء مرتجع / استرداد")}
            </h2>
            <p className="text-sm text-slate-400 mb-4">
              سيتم إنشاء فاتورة مرتجع (Credit Note) وعكس القيود المحاسبية بالكامل. يرجى إدخال سبب
              المرتجع أدناه.
            </p>
            <textarea
              className="w-full h-24 bg-slate-950 border border-slate-800 rounded-xl p-3 text-sm focus:outline-none focus:border-rose-500/50 mb-4"
              placeholder={t("treasury.invoiceDetails.returnReasonPlaceholder", "سبب المرتجع...")}
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsReturnModalOpen(false)}
                className="px-4 py-2 rounded-xl text-sm bg-slate-800 hover:bg-slate-700 text-slate-300"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleCreateReturn}
                disabled={!returnReason}
                className="px-4 py-2 rounded-xl text-sm bg-rose-600 hover:bg-rose-500 text-white disabled:opacity-50"
              >
                تأكيد المرتجع
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Line Items Table */}
      <div className="saraya-card bg-slate-900/60 border border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-extrabold text-slate-100">
            بنود الفاتورة والخدمات الطبية ({charges.length})
          </h2>
          <span className="text-xs text-slate-400">العملة: {currency}</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-950/60 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-4 py-3 font-semibold w-12 text-center">#</th>
                <th className="px-4 py-3 font-semibold">الخدمة / البيان</th>
                <th className="px-4 py-3 font-semibold text-center">الكمية</th>
                <th className="px-4 py-3 font-semibold text-left">سعر الوحدة</th>
                <th className="px-4 py-3 font-semibold text-left">الإجمالي</th>
                <th className="px-4 py-3 font-semibold">ملاحظات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {charges.map((c, idx) => (
                <tr key={c.id} className="hover:bg-white/[0.02]">
                  <td className="px-4 py-3 text-center text-slate-500 font-mono">
                    {idx + 1}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-100">
                      {c.serviceItem?.name ?? "—"}
                    </div>
                    {c.serviceItem?.code && (
                      <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                        {c.serviceItem.code}
                      </div>
                    )}
                  </td>
                  <td dir="ltr" className="px-4 py-3 text-center font-mono text-slate-200">
                    {formatQuantity(c.quantity)}
                  </td>
                  <td dir="ltr" className="px-4 py-3 text-left font-mono text-slate-300">
                    {c.unitPrice != null ? `${formatMoney(c.unitPrice)} ${currency}` : "—"}
                  </td>
                  <td dir="ltr" className="px-4 py-3 text-left font-mono font-bold text-slate-100">
                    {c.totalAmount != null ? `${formatMoney(c.totalAmount)} ${currency}` : "—"}
                  </td>
                  <td className="px-4 py-3 text-slate-400">{c.notes ?? "—"}</td>
                </tr>
              ))}
              {charges.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    {t("treasury.invoiceDetails.noLines", "لا توجد بنود لهذه الفاتورة.")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Unified Multi-Channel Settlement Ledger */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Channel A: Patient Payments & Refunds */}
        <div className="saraya-card bg-slate-900/60 border border-slate-800 rounded-2xl overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-extrabold text-slate-100">
                مدفوعات المريض عبر الخزينة والقنوات ({payments.length})
              </h2>
            </div>
            <span dir="ltr" className="text-xs font-mono font-bold text-emerald-300">
              {formatMoney(summary?.patientNetPaid ?? invoice.paidAmount)} {currency}
            </span>
          </div>

          {patRefundedDec.gt(0) && (
            <div className="mx-4 mt-3 px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-300 flex justify-between">
              <span>إجمالي المبالغ المستردة للمريض:</span>
              <span dir="ltr" className="font-mono font-bold">
                -{formatMoney(summary?.patientRefunded)} {currency}
              </span>
            </div>
          )}

          <div className="overflow-x-auto flex-1">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-950/60 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">التاريخ</th>
                  <th className="px-4 py-2.5 font-semibold">الوسيلة</th>
                  <th className="px-4 py-2.5 font-semibold">المستلم / المرجع</th>
                  <th className="px-4 py-2.5 font-semibold text-left">المبلغ</th>
                  <th className="px-4 py-2.5 font-semibold text-center">إيصال</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {payments.map((p) => (
                  <tr key={p.id} className="hover:bg-white/[0.02]">
                    <td dir="ltr" className="px-4 py-2.5 font-mono text-slate-300">
                      {formatDateTime(p.paidAt)}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="inline-block whitespace-nowrap px-2.5 py-0.5 rounded-md bg-slate-800 text-slate-200 border border-slate-700 text-[11px] font-semibold">
                        {paymentMethodLabel(
                          p.method,
                          p.isDepositApplication,
                          p.isGatewayPayment,
                          p.reference,
                        )}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-300">
                      <div>{p.cashier?.fullName || "النظام"}</div>
                      {p.reference && (
                        <div className="text-[10px] font-mono text-slate-400">
                          {p.reference}
                        </div>
                      )}
                    </td>
                    <td dir="ltr" className="px-4 py-2.5 text-left font-mono font-bold text-emerald-300">
                      {formatMoney(p.amount)} {currency}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <button
                        type="button"
                        onClick={() => navigate(`/payments/${p.id}/receipt/print`)}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 text-[11px] font-semibold inline-flex items-center gap-1"
                      >
                        <ExternalLink className="w-3 h-3" />
                        إيصال #{p.id}
                      </button>
                    </td>
                  </tr>
                ))}
                {payments.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      {t("treasury.invoiceDetails.noPayments", "لا توجد مدفوعات مباشرة من المريض على هذه الفاتورة.")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Channel B: Insurance Claims, Remittances, Settlements & Write-offs */}
        <div className="saraya-card bg-slate-900/60 border border-slate-800 rounded-2xl overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-purple-400" />
              <h2 className="text-sm font-extrabold text-slate-100">
                المطالبات وتسويات التأمين الصحي
              </h2>
            </div>
            {summary?.isInsured && (
              <span dir="ltr" className="text-xs font-mono font-bold text-purple-300">
                {formatMoney(summary.insuranceSettled)} / {formatMoney(summary.effectiveInsuranceShare)}{" "}
                {currency}
              </span>
            )}
          </div>

          {!showInsuranceSection ? (
            <div className="p-6 text-center text-xs text-slate-500">
              هذه الفاتورة غير مشمولة بمطالبة تأمين صحي.
            </div>
          ) : (
            <div className="p-4 space-y-3 text-xs">
              {insSettledDec.gt(0) && claims.length === 0 && insuranceSettlements.length === 0 && (
                <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 flex items-center justify-between">
                  <span>تمت التسوية التأمينية المباشرة للفاتورة</span>
                  <span dir="ltr" className="font-mono font-bold">
                    {formatMoney(summary?.insuranceSettled)} {currency}
                  </span>
                </div>
              )}

              {claims.length > 0 && (
                <div className="overflow-x-auto border border-slate-800 rounded-xl">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-950/60 text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="px-3 py-2 font-semibold">رقم المطالبة</th>
                        <th className="px-3 py-2 font-semibold">الدفعة / الحالة</th>
                        <th className="px-3 py-2 font-semibold text-left">المطالب به</th>
                        <th className="px-3 py-2 font-semibold text-left">المسوّى</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {claims.map((claim) => (
                        <tr key={claim.id} className="hover:bg-white/[0.02]">
                          <td dir="ltr" className="px-3 py-2 font-mono font-semibold text-slate-200">
                            <div>{claim.claimNumber}</div>
                            {claim.providerName && (
                              <div className="text-[10px] text-slate-400 font-sans">
                                {claim.providerName}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <span className="px-2 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30 text-[10px] font-bold">
                              {claim.status}
                            </span>
                            {claim.batchNumber && (
                              <div dir="ltr" className="text-[10px] font-mono text-slate-400 mt-0.5">
                                {claim.batchNumber}
                              </div>
                            )}
                          </td>
                          <td dir="ltr" className="px-3 py-2 text-left font-mono text-slate-300">
                            {formatMoney(claim.claimedAmount)} {currency}
                          </td>
                          <td dir="ltr" className="px-3 py-2 text-left font-mono font-bold text-emerald-300">
                            {formatMoney(
                              Money.decimal(claim.receiptsTotal).gt(0)
                                ? claim.receiptsTotal
                                : claim.paidAmount ?? 0,
                            )}{" "}
                            {currency}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {insuranceSettlements.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-bold text-slate-400">
                    توزيعات التسويات البنكية (ERA / Remittance)
                  </div>
                  {insuranceSettlements.map((st) => (
                    <div
                      key={st.id}
                      className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-950/60 border border-slate-800"
                    >
                      <div>
                        <span dir="ltr" className="font-mono font-semibold text-slate-200">
                          {st.bankReference}
                        </span>
                        <span className="text-slate-500 mx-2">•</span>
                        <span dir="ltr" className="text-[11px] text-slate-400">
                          {formatDateTime(st.settledAt)}
                        </span>
                      </div>
                      <span dir="ltr" className="font-mono font-bold text-emerald-300">
                        {formatMoney(st.netAllocatedAmount)} {currency}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {insuranceWriteOffs.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-bold text-amber-300">
                    الشطب التعاقدي المعتمد (Write-offs)
                  </div>
                  {insuranceWriteOffs.map((wo) => (
                    <div
                      key={wo.id}
                      className="flex items-center justify-between px-3 py-2 rounded-xl bg-amber-950/20 border border-amber-500/25"
                    >
                      <div>
                        <span className="font-semibold text-amber-200">{wo.category}</span>
                        <span className="text-slate-400 mx-2">— {wo.reason}</span>
                      </div>
                      <span dir="ltr" className="font-mono font-bold text-amber-300">
                        {formatMoney(wo.amount)} {currency}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Collapsible Governance Section: Adjustments & Refunds (Collapsed by default to keep detail view uncluttered) */}
      <div className="saraya-card bg-slate-900/50 border border-slate-800 rounded-2xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowGovernancePanels((prev) => !prev)}
          aria-expanded={showGovernancePanels}
          className="w-full px-5 py-3.5 flex items-center justify-between text-right hover:bg-white/[0.02] transition-colors"
        >
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal className="w-4 h-4 text-sky-400" />
            <div>
              <div className="text-sm font-bold text-slate-100">
                إدارة التصحيحات المالية والاستردادات المرتبطة بالفاتورة
              </div>
              <div className="text-[11px] text-slate-400">
                تصحيح رسوم الإقامة والتسويات • إشعارات الاسترداد المرتبطة بالإيصالات
              </div>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold border border-slate-700">
            {showGovernancePanels ? (
              <>
                إخفاء الأدوات
                <ChevronUp className="w-4 h-4" />
              </>
            ) : (
              <>
                فتح أدوات التصحيح والاسترداد
                <ChevronDown className="w-4 h-4" />
              </>
            )}
          </span>
        </button>

        {showGovernancePanels && (
          <div className="p-4 pt-0 space-y-4 border-t border-slate-800">
            <InvoiceAdjustmentsPanel
              key={`adj-${id}`}
              invoiceId={Number(id)}
              onChanged={() => void refetch()}
            />
            <InvoiceRefundsPanel
              key={`ref-${id}`}
              invoiceId={Number(id)}
              onChanged={() => void refetch()}
            />
          </div>
        )}
      </div>
    </div>
  );
}
