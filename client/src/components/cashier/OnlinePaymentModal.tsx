import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  CreditCard,
  ExternalLink,
  FlaskConical,
  KeyRound,
  Loader2,
  RefreshCw,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  AvailableGatewayItem,
  PROVIDER_DISPLAY_NAMES,
  PaymentGatewayProvider,
  PaymentTransactionDto,
  confirmGatewayOtp,
  fetchAvailableGateways,
  fetchInvoiceGatewayTransactions,
  getGatewayMethodMeta,
  initiateGatewayPayment,
  simulateSandboxOutcome,
  verifyGatewayTransaction,
} from "../../api/paymentGateway";
import { extractApiErrorMessage, STALE_TIME } from "../../lib/queryClient";
import { queryKeys } from "../../lib/queryKeys";
import { Money } from "../../utils/money";

interface OnlinePaymentModalProps {
  isOpen: boolean;
  invoiceId: number;
  patientName: string;
  dueAmount: string;
  onClose: () => void;
  onPaid: () => void;
}

const STATUS_BADGE_MAP: Record<string, { label: string; cls: string }> = {
  SUCCEEDED: {
    label: "ناجحة",
    cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  AWAITING_OTP: {
    label: "بانتظار رمز OTP",
    cls: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  },
  PROCESSING: {
    label: "قيد الدفع عبر البوابة",
    cls: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  },
  FAILED: {
    label: "فشلت",
    cls: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  },
  EXPIRED: {
    label: "منتهية الصلاحية",
    cls: "bg-slate-700/60 text-slate-300 border-slate-600",
  },
  PENDING: {
    label: "مبدئية",
    cls: "bg-slate-700/60 text-slate-300 border-slate-600",
  },
  CANCELLED: {
    label: "ملغاة",
    cls: "bg-slate-700/60 text-slate-300 border-slate-600",
  },
};

export function OnlinePaymentModal({
  isOpen,
  invoiceId,
  patientName,
  dueAmount,
  onClose,
  onPaid,
}: OnlinePaymentModalProps) {
  const queryClient = useQueryClient();

  const [selectedProvider, setSelectedProvider] =
    useState<PaymentGatewayProvider | null>(null);
  const [selectedMethod, setSelectedMethod] = useState<string>("");
  const [amountInput, setAmountInput] = useState<string>("");
  const [mobileInput, setMobileInput] = useState<string>("");
  const [birthYearInput, setBirthYearInput] = useState<string>("");
  const [activeTx, setActiveTx] = useState<PaymentTransactionDto | null>(null);
  const [otpCode, setOtpCode] = useState<string>("");
  const [inlineError, setInlineError] = useState<string | null>(null);

  const availableQuery = useQuery({
    queryKey: queryKeys.paymentGateways.available(invoiceId),
    enabled: isOpen,
    staleTime: STALE_TIME.OPERATIONAL_MS,
    queryFn: () => fetchAvailableGateways(invoiceId),
  });

  const transactionsQuery = useQuery({
    queryKey: queryKeys.paymentGateways.invoiceTransactions(invoiceId),
    enabled: isOpen,
    staleTime: STALE_TIME.CLINICAL_LIVE_MS,
    queryFn: () => fetchInvoiceGatewayTransactions(invoiceId),
  });

  const gateways: AvailableGatewayItem[] = availableQuery.data?.gateways ?? [];
  const assist = availableQuery.data?.invoiceAssist;

  const effectiveProvider =
    selectedProvider ?? (gateways.length > 0 ? gateways[0].provider : null);
  const currentGateway =
    gateways.find((g) => g.provider === effectiveProvider) ?? gateways[0];
  const effectiveMethod =
    selectedMethod ||
    (currentGateway?.enabledMethods.length
      ? currentGateway.enabledMethods[0]
      : "");
  const methodMeta = effectiveMethod
    ? getGatewayMethodMeta(effectiveMethod)
    : null;

  const resolvedAmount =
    amountInput || Money.toFixed(assist?.dueAmount ?? dueAmount, 3);
  const resolvedMobile = mobileInput || assist?.mobileNumber || "";
  const resolvedBirthYear = birthYearInput || assist?.birthYear || "";

  const invalidateCashierCaches = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.cashier.worklist }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.paymentGateways.invoiceTransactions(invoiceId),
      }),
    ]);
  };

  const handleClose = () => {
    setOtpCode("");
    setInlineError(null);
    setActiveTx(null);
    onClose();
  };

  const initiateMutation = useMutation({
    mutationFn: () => {
      if (!currentGateway || !effectiveMethod) {
        throw new Error("اختر بوابة ووسيلة دفع مفعّلة أولاً");
      }
      const decimalAmt = Money.decimal(resolvedAmount || "0");
      if (!decimalAmt.gt(0)) {
        throw new Error("مبلغ الدفع الإلكتروني يجب أن يكون أكبر من 0");
      }
      return initiateGatewayPayment({
        invoiceId,
        provider: currentGateway.provider,
        methodCode: effectiveMethod,
        amount: Number(Money.toFixed(decimalAmt, 3)),
        mobileNumber: resolvedMobile.trim() || undefined,
        birthYear: resolvedBirthYear.trim() || undefined,
        returnUrl:
          typeof window !== "undefined"
            ? `${window.location.origin}${window.location.pathname}`
            : undefined,
      });
    },
    onSuccess: async (tx) => {
      setInlineError(null);
      setOtpCode("");
      setActiveTx(tx);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.paymentGateways.invoiceTransactions(invoiceId),
      });
      if (tx.flowType === "OTP_2STEP") {
        toast.info("تم إرسال رمز التحقق OTP؛ أدخله لإتمام السداد.");
      } else {
        toast.info("تم إنشاء رابط الدفع الإلكتروني.");
      }
    },
    onError: (err) => {
      const msg = extractApiErrorMessage(err, "تعذر بدء عملية الدفع الإلكتروني");
      setInlineError(msg);
      toast.error(msg);
    },
  });

  const confirmOtpMutation = useMutation({
    mutationFn: () => {
      if (!activeTx) throw new Error("لا توجد معاملة نشطة");
      return confirmGatewayOtp(activeTx.id, otpCode.trim());
    },
    onSuccess: async (res) => {
      setActiveTx(res.transaction);
      setOtpCode("");
      if (res.succeeded) {
        setInlineError(null);
        toast.success("تم تأكيد الدفع الإلكتروني وترحيل القيد المحاسبي بنجاح.");
        await invalidateCashierCaches();
        onPaid();
        return;
      }
      const errMsg = res.message || res.transaction.failureReason || "رفض الرمز";
      setInlineError(errMsg);
      if (res.retryable) {
        toast.warning(errMsg);
      } else {
        toast.error(errMsg);
      }
      await queryClient.invalidateQueries({
        queryKey: queryKeys.paymentGateways.invoiceTransactions(invoiceId),
      });
    },
    onError: (err) => {
      setOtpCode("");
      const msg = extractApiErrorMessage(err, "فشل تأكيد رمز التحقق OTP");
      setInlineError(msg);
      toast.error(msg);
    },
  });

  const verifyMutation = useMutation({
    mutationFn: (txId: number) => verifyGatewayTransaction(txId),
    onSuccess: async (res) => {
      setActiveTx(res.transaction);
      if (res.status === "SUCCEEDED") {
        setInlineError(null);
        toast.success("تم تأكيد سداد المعاملة بنجاح!");
        await invalidateCashierCaches();
        onPaid();
      } else if (res.status === "FAILED" || res.status === "EXPIRED") {
        const msg =
          res.transaction.failureReason || "فشل أو انتهت صلاحية العملية";
        setInlineError(msg);
        toast.error(msg);
      } else {
        toast.info(res.message || "العملية ما زالت بانتظار إتمام الدفع.");
      }
      await queryClient.invalidateQueries({
        queryKey: queryKeys.paymentGateways.invoiceTransactions(invoiceId),
      });
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "تعذر التحقق من حالة المعاملة"));
    },
  });

  const [refreshingPassive, setRefreshingPassive] = useState(false);

  const handleRefreshPassiveStatus = async (txId: number) => {
    setRefreshingPassive(true);
    try {
      const [{ data: updatedList }] = await Promise.all([
        transactionsQuery.refetch(),
        queryClient.invalidateQueries({ queryKey: queryKeys.cashier.worklist }),
      ]);
      const matched = (updatedList ?? []).find((t) => t.id === txId);
      if (matched) {
        setActiveTx(matched);
        if (matched.status === "SUCCEEDED") {
          setInlineError(null);
          toast.success("تم تأكيد سداد المعاملة بنجاح!");
          onPaid();
          return;
        }
        if (matched.status === "FAILED" || matched.status === "EXPIRED") {
          const msg =
            matched.failureReason || "فشل أو انتهت صلاحية العملية";
          setInlineError(msg);
          toast.error(msg);
          return;
        }
      }
      toast.info(
        "بانتظار وصول إشعار التأكيد من بوابة بلوتو (أكمل الدفع في صفحة البوابة ليتم التحديث تلقائياً عند العودة).",
      );
    } finally {
      setRefreshingPassive(false);
    }
  };

  useEffect(() => {
    if (!isOpen || !activeTx || activeTx.status !== "PROCESSING") return;
    const latest = (transactionsQuery.data ?? []).find(
      (t) => t.id === activeTx.id,
    );
    if (!latest || latest.status === activeTx.status) return;
    setActiveTx(latest);
    if (latest.status === "SUCCEEDED") {
      setInlineError(null);
      toast.success("تم تأكيد سداد المعاملة بنجاح!");
      void queryClient.invalidateQueries({
        queryKey: queryKeys.cashier.worklist,
      });
      onPaid();
    }
  }, [isOpen, activeTx, transactionsQuery.data, queryClient, onPaid]);

  const simulateMutation = useMutation({
    mutationFn: (outcome: "SUCCEEDED" | "FAILED") => {
      if (!activeTx) throw new Error("لا توجد معاملة نشطة");
      return simulateSandboxOutcome(activeTx.id, outcome);
    },
    onSuccess: async (res) => {
      setActiveTx(res.transaction);
      if (res.succeeded) {
        setInlineError(null);
        toast.success("تمت محاكاة نجاح الدفع وترحيل القيد في Sandbox!");
        await invalidateCashierCaches();
        onPaid();
      } else {
        const msg =
          res.transaction.failureReason || "تمت محاكاة فشل الدفع في Sandbox";
        setInlineError(msg);
        toast.error(msg);
      }
      await queryClient.invalidateQueries({
        queryKey: queryKeys.paymentGateways.invoiceTransactions(invoiceId),
      });
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "تعذر تنفيذ محاكاة Sandbox"));
    },
  });

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      data-testid="online-payment-modal"
    >
      <div className="w-full max-w-2xl rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 bg-slate-950/60">
          <div className="flex items-center gap-2.5">
            <CreditCard className="w-5 h-5 text-sky-400" />
            <div>
              <h2 className="text-sm font-bold">
                التحصيل الإلكتروني للفاتورة #{invoiceId}
              </h2>
              <p className="text-[11px] text-slate-400">
                المريض: {patientName} — المستحق الحالي:{" "}
                <span className="font-mono text-emerald-400">
                  {Money.toFixed(assist?.dueAmount ?? dueAmount, 3)} LYD
                </span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="إغلاق"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {availableQuery.isPending ? (
            <div className="py-8 flex items-center justify-center gap-2 text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>جارِ تحميل البوابات المفعّلة...</span>
            </div>
          ) : gateways.length === 0 ? (
            <div className="rounded-xl border border-amber-500/30 bg-amber-950/30 p-4 text-amber-200">
              لا توجد بوابات دفع إلكتروني مفعّلة حالياً لهذه المنشأة. فعّل
              إحداها من صفحة «إعدادات بوابات الدفع الإلكتروني».
            </div>
          ) : (
            <>
              {inlineError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-3.5 py-2.5 text-rose-200 flex items-center gap-2">
                  <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{inlineError}</span>
                </div>
              )}

              {/* Step 1: Select gateway + initiate OR Step 2: OTP / Redirect */}
              {!activeTx ||
              activeTx.status === "FAILED" ||
              activeTx.status === "EXPIRED" ? (
                <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/50 p-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="flex flex-col gap-1">
                      <span className="text-slate-400 font-semibold">
                        بوابة الدفع
                      </span>
                      <select
                        data-testid="online-provider-select"
                        value={currentGateway?.provider ?? ""}
                        onChange={(e) => {
                          const next = e.target.value as PaymentGatewayProvider;
                          setSelectedProvider(next);
                          const gw = gateways.find((g) => g.provider === next);
                          setSelectedMethod(gw?.enabledMethods[0] ?? "");
                        }}
                        className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-slate-100"
                      >
                        {gateways.map((gw) => (
                          <option key={gw.provider} value={gw.provider}>
                            {PROVIDER_DISPLAY_NAMES[gw.provider]} ({gw.mode})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="flex flex-col gap-1">
                      <span className="text-slate-400 font-semibold">
                        وسيلة التحصيل
                      </span>
                      <select
                        data-testid="online-method-select"
                        value={effectiveMethod}
                        onChange={(e) => setSelectedMethod(e.target.value)}
                        className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-slate-100"
                      >
                        {(currentGateway?.enabledMethods ?? []).map((code) => (
                          <option key={code} value={code}>
                            {getGatewayMethodMeta(code).labelAr}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <label className="flex flex-col gap-1">
                      <span className="text-slate-400 font-semibold">
                        المبلغ (LYD)
                      </span>
                      <input
                        type="number"
                        step="0.001"
                        min="0.001"
                        data-testid="online-amount-input"
                        value={resolvedAmount}
                        onChange={(e) => setAmountInput(e.target.value)}
                        className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 font-mono text-emerald-300 font-bold"
                        dir="ltr"
                      />
                    </label>

                    {(methodMeta?.requiresMobile ||
                      effectiveMethod === "TLYNC" ||
                      currentGateway?.provider === "DPAY") && (
                      <label className="flex flex-col gap-1">
                        <span className="text-slate-400 font-semibold">
                          رقم الهاتف (09xxxxxxxx)
                        </span>
                        <input
                          type="tel"
                          placeholder="091xxxxxxx"
                          value={resolvedMobile}
                          onChange={(e) => setMobileInput(e.target.value)}
                          className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 font-mono"
                          dir="ltr"
                        />
                      </label>
                    )}

                    {methodMeta?.requiresBirthYear && (
                      <label className="flex flex-col gap-1">
                        <span className="text-slate-400 font-semibold">
                          سنة الميلاد (سداد)
                        </span>
                        <input
                          type="text"
                          maxLength={4}
                          placeholder="1990"
                          value={resolvedBirthYear}
                          onChange={(e) => setBirthYearInput(e.target.value)}
                          className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 font-mono"
                          dir="ltr"
                        />
                      </label>
                    )}
                  </div>

                  <button
                    type="button"
                    data-testid="online-initiate-btn"
                    disabled={initiateMutation.isPending}
                    onClick={() => initiateMutation.mutate()}
                    className="w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {initiateMutation.isPending ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>جارِ تهيئة العملية...</span>
                      </>
                    ) : methodMeta?.flowType === "OTP_2STEP" ? (
                      <span>بدء التحقق وإرسال رمز OTP</span>
                    ) : (
                      <span>توليد رابط الدفع الإلكتروني</span>
                    )}
                  </button>
                </div>
              ) : activeTx.status === "AWAITING_OTP" ? (
                <div className="space-y-3 rounded-xl border border-amber-500/40 bg-amber-950/20 p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 font-bold text-amber-300">
                      <KeyRound className="w-4 h-4" />
                      <span>
                        أدخل رمز التحقق OTP ({activeTx.methodCode} —{" "}
                        {activeTx.amount} {activeTx.currency})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTx(null);
                        setOtpCode("");
                      }}
                      className="text-[11px] text-slate-400 hover:text-white underline cursor-pointer"
                    >
                      محاولة أخرى
                    </button>
                  </div>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      data-testid="online-otp-input"
                      placeholder="أدخل رمز OTP المرسل للمريض"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-center font-mono text-base tracking-widest"
                      dir="ltr"
                    />
                    <button
                      type="button"
                      data-testid="online-otp-confirm-btn"
                      disabled={
                        confirmOtpMutation.isPending ||
                        otpCode.trim().length < 4
                      }
                      onClick={() => confirmOtpMutation.mutate()}
                      className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer disabled:opacity-50"
                    >
                      {confirmOtpMutation.isPending ? "جاري التأكيد..." : "تأكيد الدفع"}
                    </button>
                  </div>
                </div>
              ) : activeTx.status === "PROCESSING" ? (
                <div className="space-y-3 rounded-xl border border-sky-500/40 bg-sky-950/20 p-4">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-sky-300">
                      جلسة الدفع جاهزة ({activeTx.provider} — {activeTx.amount}{" "}
                      {activeTx.currency})
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveTx(null)}
                      className="text-[11px] text-slate-400 hover:text-white underline cursor-pointer"
                    >
                      إنشاء جلسة جديدة
                    </button>
                  </div>

                  {activeTx.checkoutUrl && (
                    <a
                      href={activeTx.checkoutUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center justify-center gap-2 w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold"
                    >
                      <ExternalLink className="w-4 h-4" />
                      <span>فتح صفحة الدفع الآمنة</span>
                    </a>
                  )}

                  <div className="flex flex-wrap gap-2">
                    {gateways.find((g) => g.provider === activeTx.provider)
                      ?.supportsActiveVerify === false ? (
                      <button
                        type="button"
                        data-testid="online-refresh-status-btn"
                        disabled={refreshingPassive || transactionsQuery.isFetching}
                        onClick={() => void handleRefreshPassiveStatus(activeTx.id)}
                        className="flex-1 py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${
                            refreshingPassive || transactionsQuery.isFetching
                              ? "animate-spin"
                              : ""
                          }`}
                        />
                        <span>تحديث حالة المعاملة</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid="online-verify-btn"
                        disabled={verifyMutation.isPending}
                        onClick={() => verifyMutation.mutate(activeTx.id)}
                        className="flex-1 py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${verifyMutation.isPending ? "animate-spin" : ""}`}
                        />
                        <span>تحقق من حالة العملية</span>
                      </button>
                    )}

                    {activeTx.provider === "SANDBOX_MOCK" && (
                      <>
                        <button
                          type="button"
                          data-testid="sandbox-sim-success"
                          disabled={simulateMutation.isPending}
                          onClick={() => simulateMutation.mutate("SUCCEEDED")}
                          className="py-2 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <FlaskConical className="w-3.5 h-3.5" />
                          <span>محاكاة نجاح الدفع</span>
                        </button>
                        <button
                          type="button"
                          data-testid="sandbox-sim-fail"
                          disabled={simulateMutation.isPending}
                          onClick={() => simulateMutation.mutate("FAILED")}
                          className="py-2 px-3 rounded-xl bg-rose-700 hover:bg-rose-600 text-white font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <span>محاكاة رفض</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/30 p-4 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-emerald-300 font-bold">
                    <CheckCircle2 className="w-5 h-5" />
                    <span>
                      تم سداد العملية بنجاح (مرجع: {activeTx.gatewayReference ?? `#${activeTx.id}`})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleClose}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold cursor-pointer"
                  >
                    تم
                  </button>
                </div>
              )}

              {/* History */}
              {(transactionsQuery.data?.length ?? 0) > 0 && (
                <div className="space-y-2 pt-2 border-t border-slate-800">
                  <div className="text-[11px] font-bold text-slate-400">
                    سجل محاولات الدفع الإلكتروني لهذه الفاتورة
                  </div>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {transactionsQuery.data?.map((item) => {
                      const badge = STATUS_BADGE_MAP[item.status] ?? {
                        label: item.status,
                        cls: "bg-slate-800 text-slate-300 border-slate-700",
                      };
                      return (
                        <div
                          key={item.id}
                          className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                            <span className="font-semibold text-slate-200">
                              {item.provider} / {item.methodCode}
                            </span>
                            {item.gatewayReference && (
                              <span className="font-mono text-[10px] text-slate-400">
                                {item.gatewayReference}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-slate-200">
                              {item.amount} {item.currency}
                            </span>
                            {item.status === "PROCESSING" &&
                              (gateways.find((g) => g.provider === item.provider)
                                ?.supportsActiveVerify === false ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleRefreshPassiveStatus(item.id)
                                  }
                                  className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[10px] font-bold cursor-pointer"
                                >
                                  تحديث
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => verifyMutation.mutate(item.id)}
                                  className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[10px] font-bold cursor-pointer"
                                >
                                  تحقق
                                </button>
                              ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
