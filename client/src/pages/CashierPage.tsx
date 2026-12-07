import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  Banknote,
  FileBarChart2,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  Vault,
} from "lucide-react";
import { toast } from "sonner";
import { apiClient } from "../api/apiClient";
import { submitGatewayReturnCallback } from "../api/paymentGateway";
import { CashierSessionsPanel } from "../components/CashierSessionsPanel";
import { InvoiceRefundsPanel } from "../components/InvoiceRefundsPanel";
import { RefundWorklistPicker } from "../components/RefundWorklistPicker";
import { UnifiedPaymentTerminal } from "../components/cashier/UnifiedPaymentTerminal";
import {
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "../components/ui/SarayaPrimitives";
import { useLicenseFeatures } from "../hooks/useLicenseFeatures";
import { extractApiErrorMessage, STALE_TIME } from "../lib/queryClient";
import { queryKeys } from "../lib/queryKeys";
import { useSocketStore } from "../stores/socketStore";
import { getInvoiceShares } from "../utils/cashierInvoiceShares";
import { Money } from "../utils/money";

type InvoiceStatus =
  | "DRAFT"
  | "ISSUED"
  | "PARTIALLY_PAID"
  | "PAID"
  | "CANCELLED";

type EncounterType = "OPD" | "ER" | "IPD";
type PaymentMethod = "CASH" | "CARD" | "TRANSFER" | "INSURANCE" | "OTHER";
type CashierWorkspaceTab = "pos" | "sessions" | "refunds";
type InvoiceTypeFilter = "ALL" | "CASH" | "INSURANCE";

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

export default function CashierPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.dir() === "rtl";
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<CashierWorkspaceTab>("pos");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [typeFilter, setTypeFilter] = useState<InvoiceTypeFilter>("ALL");

  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("CASH");
  const [reference, setReference] = useState("");

  const processedReturnRef = useRef<string | null>(null);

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

  // Automatic verification & settlement when returning from Plutu Checkout redirect
  useEffect(() => {
    if (typeof window === "undefined") return;
    const search = window.location.search;
    if (!search || processedReturnRef.current === search) return;

    const urlParams = new URLSearchParams(search);
    if (!urlParams.has("hashed") || !urlParams.has("invoice_no")) return;

    processedReturnRef.current = search;
    const params: Record<string, string> = {};
    urlParams.forEach((value, key) => {
      params[key] = value;
    });

    window.history.replaceState({}, document.title, window.location.pathname);

    void (async () => {
      try {
        const result = await submitGatewayReturnCallback("PLUTU", params);
        if (result.settled) {
          toast.success(
            "تم تأكيد وتسوية الدفع الإلكتروني عبر بلوتو وتحديث حالة الفاتورة بنجاح.",
          );
          setSelectedId(null);
          setAmount("");
        } else {
          toast.warning("تم استلام رد بوابة الدفع ولم يكتمل السداد.");
        }
      } catch (err) {
        toast.error(
          extractApiErrorMessage(
            err,
            "تعذر التحقق من توقيع عودة بوابة الدفع الإلكتروني.",
          ),
        );
      } finally {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.cashier.worklist }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.paymentGateways.all,
          }),
        ]);
      }
    })();
  }, [queryClient]);

  useEffect(() => {
    if (!socket) return;
    const handleGatewayUpdate = () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.cashier.worklist,
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.paymentGateways.all,
      });
    };
    socket.on("payment:gateway_update", handleGatewayUpdate);
    return () => {
      socket.off("payment:gateway_update", handleGatewayUpdate);
    };
  }, [socket, queryClient]);

  const filteredInvoices = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    return invoices.filter((inv) => {
      const vals = getInvoiceShares(inv);
      if (typeFilter === "CASH" && vals.isInsurance) return false;
      if (typeFilter === "INSURANCE" && !vals.isInsurance) return false;
      if (!query) return true;
      const name = inv.patient?.fullName?.toLowerCase() ?? "";
      const mrn = inv.patient?.mrn?.toLowerCase() ?? "";
      const idStr = String(inv.id);
      return name.includes(query) || mrn.includes(query) || idStr.includes(query);
    });
  }, [invoices, searchTerm, typeFilter]);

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
      setAmount(vals.dueNow.toFixed(3));
    }
  };

  const handlePrintPdf = async (invoiceId: number) => {
    try {
      const response = await apiClient.get(`/billing/invoices/${invoiceId}/pdf`, {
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
      window.URL.revokeObjectURL(url);
    } catch (err) {
      console.error("Error generating PDF:", err);
      toast.error(
        t(
          "treasury.cashier.toast.pdfLoadError",
          "فشل تحميل ملف الـ PDF. تأكد من إعدادات السيرفر.",
        ),
      );
    }
  };

  const handlePay = async () => {
    if (!selectedInvoice) {
      toast.warning(
        t("treasury.cashier.toast.selectFirst", "اختر فاتورة أولاً."),
      );
      return;
    }

    const trimmedAmount = amount.trim();
    if (!trimmedAmount) {
      toast.warning(
        t(
          "treasury.cashier.toast.positiveValue",
          "أدخل قيمة دفع صحيحة (المبلغ المستحق أكبر من 0).",
        ),
      );
      return;
    }

    let parsedAmount: ReturnType<typeof Money.decimal>;
    try {
      parsedAmount = Money.decimal(trimmedAmount);
    } catch {
      toast.warning(
        t(
          "treasury.cashier.toast.positiveValue",
          "أدخل قيمة دفع صحيحة (المبلغ المستحق أكبر من 0).",
        ),
      );
      return;
    }

    if (parsedAmount.lt(0)) {
      toast.warning(
        t("treasury.cashier.toast.negativeValue", "القيمة لا يمكن أن تكون سالبة."),
      );
      return;
    }

    if (
      parsedAmount.eq(0) &&
      selectedValues &&
      Money.decimal(selectedValues.dueNow).gt(0)
    ) {
      toast.warning(
        t(
          "treasury.cashier.toast.positiveValue",
          "أدخل قيمة دفع صحيحة (المبلغ المستحق أكبر من 0).",
        ),
      );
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
      className="flex flex-col h-full text-slate-100 space-y-5"
      dir={isRtl ? "rtl" : "ltr"}
      data-testid="cashier-page"
    >
      {/* 1. Header */}
      <SarayaPageHeader
        title={t("treasury.cashier.title", "خزينة / الكاشير")}
        subtitle={t(
          "treasury.cashier.subtitle",
          "تحصيل الفواتير والخدمات (كشف، مختبر، أشعة).",
        )}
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

      {/* 2. KPIs */}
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

      {/* 3. Workspace Navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="أقسام محطة الخزينة"
          className="inline-flex flex-wrap items-center gap-1.5 rounded-2xl border border-slate-800 bg-slate-900/90 p-1.5 shadow-sm"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "pos"}
            data-testid="cashier-tab-pos"
            onClick={() => setActiveTab("pos")}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
              activeTab === "pos"
                ? "bg-sky-600 text-white shadow-sm"
                : "text-slate-300 hover:bg-slate-800"
            }`}
          >
            <Receipt className="w-4 h-4" />
            <span>نقطة التحصيل (POS)</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-mono ${
                activeTab === "pos"
                  ? "bg-white/20 text-white"
                  : "bg-slate-800 text-slate-300"
              }`}
            >
              {invoices.length}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "sessions"}
            data-testid="cashier-tab-sessions"
            onClick={() => setActiveTab("sessions")}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
              activeTab === "sessions"
                ? "bg-sky-600 text-white shadow-sm"
                : "text-slate-300 hover:bg-slate-800"
            }`}
          >
            <Vault className="w-4 h-4" />
            <span>جلسة الصندوق والعد الفعلي</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "refunds"}
            data-testid="cashier-tab-refunds"
            onClick={() => setActiveTab("refunds")}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
              activeTab === "refunds"
                ? "bg-sky-600 text-white shadow-sm"
                : "text-slate-300 hover:bg-slate-800"
            }`}
          >
            <RotateCcw className="w-4 h-4" />
            <span>الاستردادات والمرتجعات</span>
          </button>
        </div>
      </div>

      {/* 4. Active Workspace Content */}
      {activeTab === "pos" && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 flex-1 min-h-0 items-start">
          {/* Invoice Queue */}
          <div className="xl:col-span-8 rounded-2xl border border-slate-800 bg-slate-900/80 p-4 flex flex-col overflow-hidden shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-slate-100">
                  {t("treasury.cashier.invoicesDue", "الفواتير المستحقة للدفع")}
                </h2>
                {loading && (
                  <span className="text-[11px] text-slate-400">
                    {t("treasury.common.loading", "جارِ التحميل...")}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="بحث بالاسم، MRN، أو رقم الفاتورة..."
                    className="w-56 rounded-xl border border-slate-700 bg-slate-950 pr-8 pl-3 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>

                <div className="inline-flex rounded-xl border border-slate-800 bg-slate-950 p-0.5 text-[11px] font-bold">
                  {(
                    [
                      { key: "ALL", label: "الكل" },
                      { key: "CASH", label: "نقدي" },
                      { key: "INSURANCE", label: "تأمين" },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setTypeFilter(item.key)}
                      className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                        typeFilter === item.key
                          ? "bg-sky-600 text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-auto rounded-xl border border-slate-800 custom-scrollbar">
              <table className="min-w-full text-xs text-right">
                <thead className="bg-slate-950/80 text-slate-400 sticky top-0 border-b border-slate-800">
                  <tr>
                    <th className="px-3 py-3 font-bold">
                      {t("treasury.cashier.table.id", "#")}
                    </th>
                    <th className="px-3 py-3 font-bold">
                      {t("treasury.cashier.table.patient", "المريض")}
                    </th>
                    <th className="px-3 py-3 font-bold text-center">
                      {t("treasury.cashier.table.type", "النوع")}
                    </th>
                    <th className="px-3 py-3 font-bold">
                      {t("treasury.cashier.table.total", "الإجمالي")}
                    </th>
                    <th className="px-3 py-3 font-bold text-sky-400">
                      {t("treasury.cashier.table.insuranceShare", "حصة التأمين")}
                    </th>
                    <th className="px-3 py-3 font-bold text-emerald-400">
                      {t("treasury.cashier.table.patientShare", "حصة المريض")}
                    </th>
                    <th className="px-3 py-3 font-bold text-rose-400">
                      {t("treasury.cashier.table.dueNow", "المطلوب الآن")}
                    </th>
                    <th className="px-3 py-3 font-bold">
                      {t("treasury.cashier.table.action", "إجراء")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {filteredInvoices.length === 0 && !loading && (
                    <tr>
                      <td colSpan={8} className="text-center py-10 text-slate-500">
                        {t("treasury.cashier.noPending", "لا توجد فواتير معلقة.")}
                      </td>
                    </tr>
                  )}
                  {filteredInvoices.map((inv) => {
                    const vals = getInvoiceShares(inv);
                    const isSelected = selectedId === inv.id;

                    return (
                      <tr
                        key={inv.id}
                        onClick={() => handleSelect(inv.id)}
                        data-testid={`cashier-invoice-row-${inv.id}`}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? "bg-sky-500/15 ring-1 ring-inset ring-sky-500/40"
                            : "hover:bg-slate-800/40"
                        }`}
                      >
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-1.5">
                            <SarayaLtrBadge className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-sky-400 font-bold">
                              #{inv.id}
                            </SarayaLtrBadge>
                            {inv.encounter?.type && (
                              <SarayaLtrBadge className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-[10px] text-slate-400">
                                {inv.encounter.type}
                              </SarayaLtrBadge>
                            )}
                          </div>
                          {inv.prescriptionId != null && (
                            <div className="text-[11px] text-slate-400 mt-1">
                              {t("treasury.cashier.prescription", "وصفة صيدلية")} #
                              {inv.prescriptionId}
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
                            <span className="px-2.5 py-0.5 rounded-full bg-purple-500/15 text-purple-300 border border-purple-500/30 text-[10px] font-bold">
                              {t("treasury.cashier.insurance", "تأمين")}
                            </span>
                          ) : (
                            <span className="px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 text-[10px] font-semibold">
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
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handlePrintPdf(inv.id);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sky-400 font-semibold cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>{t("treasury.common.print", "طباعة")}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Sticky Unified POS Collection Terminal */}
          <div className="xl:col-span-4 xl:sticky xl:top-4">
            <UnifiedPaymentTerminal
              key={selectedInvoice?.id ?? "none"}
              invoice={selectedInvoice}
              values={selectedValues}
              amount={amount}
              onAmountChange={setAmount}
              method={method}
              onMethodChange={setMethod}
              reference={reference}
              onReferenceChange={setReference}
              canUsePaymentGateway={canUsePaymentGateway}
              paying={payMutation.isPending}
              cancelling={cancelling}
              onSubmitManualPay={() => void handlePay()}
              onOpenRefunds={() => setActiveTab("refunds")}
              onCancelInvoice={() => void handleCancelInvoice()}
              onOnlinePaid={() => {
                setSelectedId(null);
                setAmount("");
                void refreshWorklist();
              }}
            />
          </div>
        </div>
      )}

      {activeTab === "sessions" && (
        <CashierSessionsPanel onChanged={() => void refreshWorklist()} />
      )}

      {activeTab === "refunds" && (
        <div className="space-y-4">
          <RefundWorklistPicker
            onSelect={(id) => {
              setSelectedId(id);
            }}
          />
          {selectedId !== null ? (
            <InvoiceRefundsPanel
              invoiceId={selectedId}
              onChanged={() => void refreshWorklist()}
            />
          ) : (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-8 text-center space-y-2">
              <p className="text-sm font-semibold text-slate-300">
                اختر طلباً من قائمة متابعة الاستردادات أعلاه أو حدد فاتورة من تبويب نقطة التحصيل.
              </p>
              <button
                type="button"
                onClick={() => setActiveTab("pos")}
                className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold cursor-pointer"
              >
                العودة إلى قائمة الفواتير
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
