import { getInvoiceShares } from '../utils/cashierInvoiceShares';
import { CashierSessionsPanel } from '../components/CashierSessionsPanel';
import { InvoiceRefundsPanel } from '../components/InvoiceRefundsPanel';
import { RefundWorklistPicker } from '../components/RefundWorklistPicker';
// src/pages/CashierPage.tsx

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiClient } from "../api/apiClient";
import { toast } from "sonner";
import { HasPermission } from "../components/HasPermission";
import { OnlinePaymentModal } from "../components/cashier/OnlinePaymentModal";
import { useLicenseFeatures } from "../hooks/useLicenseFeatures";
import { useSocketStore } from "../stores/socketStore";
import { Money } from "../utils/money";
import {
  extractApiErrorMessage,
  STALE_TIME,
} from "../lib/queryClient";
import { queryKeys } from "../lib/queryKeys";
import {
  Banknote,
  FileBarChart2,
  Receipt,
  RefreshCw,
  Shield,
} from "lucide-react";
import {
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "../components/ui/SarayaPrimitives";

type InvoiceStatus =
  | "DRAFT"
  | "ISSUED"
  | "PARTIALLY_PAID"
  | "PAID"
  | "CANCELLED";

type EncounterType = "OPD" | "ER" | "IPD";

type PaymentMethod = "CASH" | "CARD" | "TRANSFER" | "INSURANCE" | "OTHER";

type CashierInvoice = {
  id: number;
  prescriptionId?: number;
  status: InvoiceStatus;
  totalAmount: number;
  discountAmount: number;
  paidAmount: number;
  remainingAmount: number;

  patientShare: number;
  originalPatientShare?: number;
  adjustmentAmount?: number;
  refundedAmount?: number;
  insuranceShare: number;

  createdAt: string;
  patient: {
    id: number;
    fullName: string;
    mrn: string;
    insurancePolicy?: {
      name: string;
      provider: { name: string };
    } | null;
  };
  encounter: {
    id: number;
    type: EncounterType;
  } | null;
};

function formatMoney(val: number | string | null | undefined) {
  return Money.toFixed(val ?? 0, 3);
}

function isPaymentAmountZero(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    return Money.decimal(trimmed).eq(0);
  } catch {
    return false;
  }
}

export default function CashierPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.dir() === "rtl";
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("CASH");
  const [reference, setReference] = useState("");
  const [onlineModalOpen, setOnlineModalOpen] = useState(false);

  const { hasFeature } = useLicenseFeatures();
  const socket = useSocketStore((s) => s.socket);
  const canUsePaymentGateway = hasFeature("PAYMENT_GATEWAY");

  const worklistQuery = useQuery({
    queryKey: queryKeys.cashier.worklist,
    staleTime: STALE_TIME.CLINICAL_LIVE_MS,
    queryFn: async () => {
      try {
        const res = await apiClient.get<CashierInvoice[]>("/cashier/worklist");
        return Array.isArray(res.data) ? res.data : [];
      } catch (err) {
        console.error(err);
        toast.error(
          t(
            "treasury.cashier.toast.loadError",
            "حدث خطأ أثناء تحميل قائمة الفواتير للكاشير.",
          ),
        );
        throw err;
      }
    },
  });

  const invoices = useMemo(
    () => worklistQuery.data ?? [],
    [worklistQuery.data],
  );
  const loading = worklistQuery.isPending || worklistQuery.isFetching;

  const refreshWorklist = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.cashier.worklist });

  useEffect(() => {
    if (!socket) return;
    const handleGatewayUpdate = () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.cashier.worklist,
      });
    };
    socket.on("payment:gateway_update", handleGatewayUpdate);
    return () => {
      socket.off("payment:gateway_update", handleGatewayUpdate);
    };
  }, [socket, queryClient]);

  const selectedInvoice = invoices.find((x) => x.id === selectedId) || null;
  const selectedValues = selectedInvoice
    ? getInvoiceShares(selectedInvoice)
    : null;

  const { totalDueNow, totalInsuranceShare } = useMemo(() => {
    const dueList = invoices.map((inv) => getInvoiceShares(inv).dueNow);
    const insList = invoices.map((inv) => getInvoiceShares(inv).insurance);
    return {
      totalDueNow: Money.toFixed(Money.sumPosted(...dueList), 3),
      totalInsuranceShare: Money.toFixed(Money.sumPosted(...insList), 3),
    };
  }, [invoices]);

  const cancelInvoiceMutation = useMutation({
    mutationFn: async (invoiceId: number) => {
      await apiClient.post(`/billing/invoices/${invoiceId}/cancel`);
    },
    onSuccess: async () => {
      toast.success(
        t(
          "treasury.cashier.toast.cancelSuccess",
          "تم إلغاء الفاتورة بنجاح وتحرير الخدمات للفوترة مجدداً.",
        ),
      );
      setSelectedId(null);
      await refreshWorklist();
    },
    onError: (err) => {
      console.error(err);
      toast.error(
        extractApiErrorMessage(
          err,
          t("treasury.cashier.toast.cancelError", "حدث خطأ أثناء إلغاء الفاتورة."),
        ),
      );
    },
  });

  const payMutation = useMutation({
    mutationFn: async (vars: {
      invoiceId: number;
      value: number;
      method: PaymentMethod;
      reference?: string;
    }) => {
      const res = await apiClient.post<{
        id?: number;
        paymentId?: number | null;
      }>(`/cashier/invoices/${vars.invoiceId}/payments`, {
        amount: vars.value,
        method: vars.method,
        reference: vars.reference,
      });
      return { data: res.data, value: vars.value };
    },
    onSuccess: async ({ data, value }) => {
      const paymentId = data?.paymentId;

      if (value === 0) {
        toast.success(
          t(
            "treasury.cashier.toast.confirmedInsurance",
            "تم تأكيد الفاتورة (مغطاة بالتأمين).",
          ),
        );
      } else {
        toast.success(
          t("treasury.cashier.toast.paymentSuccess", "تم تسجيل الدفعة بنجاح."),
        );
      }

      if (paymentId) {
        window.open(
          `/payments/${paymentId}/receipt`,
          "_blank",
          "noopener,noreferrer",
        );
      }

      setAmount("");
      setReference("");
      setSelectedId(null);
      await refreshWorklist();
    },
    onError: (err) => {
      console.error(err);
      toast.error(
        extractApiErrorMessage(
          err,
          t("treasury.cashier.toast.paymentError", "حدث خطأ أثناء تسجيل الدفعة."),
        ),
      );
    },
  });

  const cancelling = cancelInvoiceMutation.isPending;

  const handleCancelInvoice = async () => {
    if (!selectedInvoice) return;
    if (selectedInvoice.paidAmount > 0) {
      toast.error(
        t(
          "treasury.cashier.toast.cannotCancelPaid",
          "لا يمكن إلغاء فاتورة تم دفع جزء منها أو كاملة. يرجى استخدام المرتجعات.",
        ),
      );
      return;
    }

    if (
      !window.confirm(
        t("treasury.cashier.toast.confirmCancel", {
          id: selectedInvoice.id,
          defaultValue: `هل أنت متأكد من إلغاء الفاتورة #${selectedInvoice.id}؟`,
        }),
      )
    ) {
      return;
    }

    await cancelInvoiceMutation.mutateAsync(selectedInvoice.id);
  };

  const handleSelect = (id: number) => {
    setSelectedId(id);
    const inv = invoices.find((x) => x.id === id);
    if (inv) {
      const vals = getInvoiceShares(inv);
      // تعبئة الحقل بالمطلوب من المريض فقط
      setAmount(vals.dueNow.toFixed(3));
    }
  };

  const handlePrintPdf = async (invoiceId: number) => {
    try {
      const response = await apiClient.get(`/billing/invoices/${invoiceId}/pdf`, {
        responseType: "blob",
      });
      const url = window.URL.createObjectURL(new Blob([response.data], { type: 'application/pdf' }));
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("target", "_blank");
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Error generating PDF:', err);
      toast.error(t("treasury.cashier.toast.pdfLoadError", "فشل تحميل ملف الـ PDF. تأكد من إعدادات السيرفر."));
    }
  };

  const handlePay = async () => {
    if (!selectedInvoice) {
      toast.warning(t("treasury.cashier.toast.selectFirst", "اختر فاتورة أولاً."));
      return;
    }

    const trimmedAmount = amount.trim();
    if (!trimmedAmount) {
      toast.warning(t("treasury.cashier.toast.positiveValue", "أدخل قيمة دفع صحيحة (المبلغ المستحق أكبر من 0)."));
      return;
    }

    let parsedAmount: ReturnType<typeof Money.decimal>;
    try {
      parsedAmount = Money.decimal(trimmedAmount);
    } catch {
      toast.warning(t("treasury.cashier.toast.positiveValue", "أدخل قيمة دفع صحيحة (المبلغ المستحق أكبر من 0)."));
      return;
    }

    if (parsedAmount.lt(0)) {
      toast.warning(t("treasury.cashier.toast.negativeValue", "القيمة لا يمكن أن تكون سالبة."));
      return;
    }

    // إذا كان هناك مبلغ مستحق، لا نسمح بـ 0
    // أما إذا كان المستحق 0 (تأمين كامل)، نسمح بـ 0 للتأكيد
    if (
      parsedAmount.eq(0) &&
      selectedValues &&
      Money.decimal(selectedValues.dueNow).gt(0)
    ) {
      toast.warning(t("treasury.cashier.toast.positiveValue", "أدخل قيمة دفع صحيحة (المبلغ المستحق أكبر من 0)."));
      return;
    }

    const value = Number(Money.toFixed(parsedAmount, 3));

    await payMutation.mutateAsync({
      invoiceId: selectedInvoice.id,
      value,
      method,
      reference: reference || undefined,
    });
  };

  return (
    <div
      className="flex flex-col h-full text-slate-100 space-y-4"
      dir={isRtl ? "rtl" : "ltr"}
      data-testid="cashier-page"
    >
      <CashierSessionsPanel onChanged={() => void refreshWorklist()} />
      <RefundWorklistPicker onSelect={setSelectedId} />
      {selectedId !== null && <InvoiceRefundsPanel invoiceId={selectedId} onChanged={() => void refreshWorklist()} />}
      {/* الهيدر */}
      <SarayaPageHeader
        title={t("treasury.cashier.title", "خزينة / الكاشير")}
        subtitle={t("treasury.cashier.subtitle", "تحصيل الفواتير والخدمات (كشف، مختبر، أشعة).")}
        icon={<Banknote className="w-6 h-6" />}
        actions={
          <>
            <button
              type="button"
              onClick={() => void refreshWorklist()}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              {t("treasury.common.refresh", "تحديث")}
            </button>
            <button
              type="button"
              onClick={() => window.open("/cashier/reports/daily", "_blank")}
              className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs text-white font-bold flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer"
            >
              <FileBarChart2 className="w-4 h-4" />
              {t("treasury.cashier.dailyReportBtn", "التقرير اليومي")}
            </button>
          </>
        }
      />

      {/* KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <SarayaKpiCard
          label="فواتير بانتظار التحصيل"
          value={invoices.length}
          accent="sky"
          ltrValue
          icon={<Receipt className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="إجمالي المطلوب من المرضى"
          value={`${totalDueNow} ${t("common.currency.lyd", "د.ل")}`}
          accent="rose"
          ltrValue
          icon={<Banknote className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="إجمالي حصص التأمين"
          value={`${totalInsuranceShare} ${t("common.currency.lyd", "د.ل")}`}
          accent="emerald"
          ltrValue
          icon={<Shield className="w-5 h-5" />}
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 flex-1 min-h-0">
        {/* القائمة */}
        <div className="xl:col-span-2 rounded-xl border border-slate-800 bg-slate-900/80 p-4 flex flex-col overflow-hidden shadow-sm">
          <div className="flex justify-between items-center mb-3">
            <h2 className="text-sm font-bold text-slate-200">
              {t("treasury.cashier.invoicesDue", "الفواتير المستحقة للدفع")}
            </h2>
            {loading && (
              <span className="text-[11px] text-slate-400">
                {t("treasury.common.loading", "جارِ التحميل...")}
              </span>
            )}
          </div>

          <div className="flex-1 overflow-auto rounded-xl border border-slate-800 custom-scrollbar">
            <table className="min-w-full text-xs text-right">
              <thead className="bg-slate-950/70 text-slate-400 sticky top-0 border-b border-slate-800">
                <tr>
                  <th className="px-3 py-3 font-bold">{t("treasury.cashier.table.id", "#")}</th>
                  <th className="px-3 py-3 font-bold">{t("treasury.cashier.table.patient", "المريض")}</th>
                  <th className="px-3 py-3 font-bold text-center">{t("treasury.cashier.table.type", "النوع")}</th>
                  <th className="px-3 py-3 font-bold">{t("treasury.cashier.table.total", "الإجمالي")}</th>
                  <th className="px-3 py-3 font-bold text-sky-400">{t("treasury.cashier.table.insuranceShare", "حصة التأمين")}</th>
                  <th className="px-3 py-3 font-bold text-emerald-400">{t("treasury.cashier.table.patientShare", "حصة المريض")}</th>
                  <th className="px-3 py-3 font-bold text-rose-400">{t("treasury.cashier.table.dueNow", "المطلوب الآن")}</th>
                  <th className="px-3 py-3 font-bold">{t("treasury.cashier.table.action", "إجراء")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {invoices.length === 0 && !loading && (
                  <tr>
                    <td colSpan={8} className="text-center py-8 text-slate-500">
                      {t("treasury.cashier.noPending", "لا توجد فواتير معلقة.")}
                    </td>
                  </tr>
                )}
                {invoices.map((inv) => {
                  const vals = getInvoiceShares(inv);

                  return (
                    <tr
                      key={inv.id}
                      onClick={() => handleSelect(inv.id)}
                      data-testid={`cashier-invoice-row-${inv.id}`}
                      className={`cursor-pointer transition-colors ${
                        selectedId === inv.id
                          ? "bg-sky-500/12"
                          : "hover:bg-slate-800/30"
                      }`}
                    >
                      <td className="px-3 py-3">
                        <SarayaLtrBadge className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-sky-400 font-bold">
                          #{inv.id}
                        </SarayaLtrBadge>
                        {inv.prescriptionId != null && (
                          <div className="text-[11px] text-slate-400 mt-1">
                            {t("treasury.cashier.prescription", "وصفة صيدلية")} #{inv.prescriptionId}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-bold text-slate-100">
                          {inv.patient?.fullName}
                        </div>
                        <SarayaLtrBadge className="text-[11px] text-slate-400 mt-0.5">
                          {inv.patient?.mrn}
                        </SarayaLtrBadge>
                      </td>
                      <td className="px-3 py-3 text-center">
                        {vals.isInsurance ? (
                          <span className="px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-400 border border-purple-500/30 text-[10px] font-bold">
                            {t("treasury.cashier.insurance", "تأمين")}
                          </span>
                        ) : (
                          <span className="text-slate-400 text-[11px]">
                            {t("treasury.cashier.cash", "نقدي")}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <span dir="ltr" className="font-mono tabular-nums">
                          {formatMoney(vals.total)}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-sky-400">
                        <span dir="ltr" className="font-mono tabular-nums">
                          {vals.insurance > 0 ? formatMoney(vals.insurance) : "-"}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-emerald-400 font-semibold">
                        <span dir="ltr" className="font-mono tabular-nums">
                          {formatMoney(vals.patient)}
                        </span>
                      </td>
                      <td className="px-3 py-3 font-black text-rose-400">
                        <span dir="ltr" className="font-mono tabular-nums">
                          {formatMoney(vals.dueNow)}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handlePrintPdf(inv.id);
                          }}
                          className="text-sky-400 hover:underline font-semibold cursor-pointer"
                        >
                          {t("treasury.common.print", "طباعة")}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* نموذج الدفع */}
        <div className="xl:col-span-1 rounded-xl border border-slate-800 bg-slate-900/80 p-4 h-fit shadow-sm">
          <h2 className="text-base font-bold text-slate-100 mb-4 border-b border-slate-800 pb-2">
            {t("treasury.cashier.collectPayment", "تحصيل دفعة")}
          </h2>

          {!selectedValues ? (
            <div className="text-sm text-slate-500 py-10 text-center">
              {t("treasury.cashier.selectInvoicePrompt", "اختر فاتورة.")}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="bg-slate-950/50 p-3 rounded-xl border border-slate-800 text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-400">{t("treasury.cashier.invoiceTotal", "إجمالي الفاتورة:")}</span>
                  <span className="text-slate-200 font-mono">
                    {formatMoney(selectedValues.total)}
                  </span>
                </div>
                {selectedValues.isInsurance && (
                  <div className="flex justify-between">
                    <span className="text-slate-400">{t("treasury.cashier.coveredByInsurance", "يغطيه التأمين:")}</span>
                    <span className="text-sky-400 font-mono">
                      {formatMoney(selectedValues.insurance)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between border-t border-slate-800 pt-2">
                  <span className="text-slate-400 font-semibold">
                    {t("treasury.cashier.patientShareLabel", "حصة المريض (المطلوب):")}
                  </span>
                  <span className="text-emerald-400 font-bold text-sm font-mono">
                    {formatMoney(selectedValues.patient)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">{t("treasury.cashier.previouslyPaid", "تم دفعه سابقاً:")}</span>
                  <span className="text-slate-200 font-mono">
                    {formatMoney(selectedValues.paid)}
                  </span>
                </div>
                {/* عرض المتبقي على المريض بوضوح */}
                <div className="flex justify-between font-bold text-rose-400 pt-1">
                  <span>{t("treasury.cashier.table.dueNow", "المطلوب الآن:")}</span>
                  <span>{formatMoney(selectedValues.dueNow)}</span>
                </div>

                {selectedInvoice.patient.insurancePolicy && (
                  <div className="pt-2 mt-2 border-t border-slate-800 text-[10px] text-purple-300 text-center">
                    {t("treasury.cashier.insuredUnder", "مؤمن لدى:")}{" "}
                    {selectedInvoice.patient.insurancePolicy.provider.name}
                    <br />({selectedInvoice.patient.insurancePolicy.name})
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-3 text-sm">
                <div className="flex flex-col gap-1">
                  <label className="text-slate-300 text-xs">
                    {t("treasury.cashier.paymentAmountLabel", "قيمة الدفعة (LYD)")}
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.001"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    data-testid="cashier-payment-amount"
                    className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 outline-none focus:border-emerald-500 font-bold text-emerald-400 text-center text-lg"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-slate-300 text-xs">{t("treasury.cashier.paymentMethod", "طريقة الدفع")}</label>
                  <select
                    value={method}
                    onChange={(e) => setMethod(e.target.value as PaymentMethod)}
                    data-testid="cashier-payment-method"
                    className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 outline-none focus:border-emerald-500"
                  >
                    <option value="CASH">{t("treasury.methods.CASH", "نقداً")}</option>
                    <option value="CARD">{t("treasury.methods.CARD", "بطاقة")}</option>
                    <option value="TRANSFER">{t("treasury.methods.TRANSFER", "تحويل")}</option>
                    <option value="OTHER">{t("treasury.methods.OTHER", "أخرى")}</option>
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-slate-300 text-xs">
                    {t("treasury.cashier.referenceNotesLabel", "مرجع / ملاحظات")}
                  </label>
                  <input
                    type="text"
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    data-testid="cashier-payment-reference"
                    className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 outline-none"
                  />
                </div>
              </div>

              <button
                onClick={handlePay}
                data-testid="cashier-submit-payment"
                className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm shadow-lg shadow-emerald-500/20 transition-all mt-2"
              >
                {isPaymentAmountZero(amount)
                  ? t("treasury.cashier.confirmFullCoverage", "تأكيد (تغطية كاملة)")
                  : t("treasury.cashier.confirmAndReceive", "تأكيد واستلام النقدية")}
              </button>

              {canUsePaymentGateway &&
                Money.decimal(selectedValues.dueNow).gt(0) && (
                  <button
                    type="button"
                    data-testid="cashier-open-online-payment"
                    onClick={() => setOnlineModalOpen(true)}
                    className="w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold text-sm shadow-lg shadow-sky-500/20 transition-all mt-2 cursor-pointer"
                  >
                    تحصيل إلكتروني (سداد / ادفع لي / بطاقات)
                  </button>
                )}

              <HasPermission access="billing:manage">
                {selectedInvoice.paidAmount === 0 && (
                  <button
                    onClick={handleCancelInvoice}
                    disabled={cancelling}
                    className="w-full py-2.5 rounded-xl border border-rose-500/30 bg-rose-950/20 hover:bg-rose-950/40 text-rose-400 font-bold text-sm transition-all mt-2"
                  >
                    {cancelling ? t("treasury.cashier.cancellingInvoice", "جارِ إلغاء الفاتورة...") : t("treasury.cashier.cancelInvoiceFull", "إلغاء الفاتورة بالكامل")}
                  </button>
                )}
              </HasPermission>
            </div>
          )}
        </div>
      </div>

      {selectedInvoice && selectedValues && (
        <OnlinePaymentModal
          isOpen={onlineModalOpen}
          invoiceId={selectedInvoice.id}
          patientName={selectedInvoice.patient.fullName}
          dueAmount={Money.toFixed(selectedValues.dueNow, 3)}
          onClose={() => setOnlineModalOpen(false)}
          onPaid={() => {
            setOnlineModalOpen(false);
            setSelectedId(null);
            setAmount("");
          }}
        />
      )}
    </div>
  );
}
