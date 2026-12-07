import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  Banknote,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  FlaskConical,
  KeyRound,
  Landmark,
  Loader2,
  MoreHorizontal,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import { useTranslation } from "react-i18next";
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
import { HasPermission } from "../HasPermission";
import { SarayaLtrBadge } from "../ui/SarayaPrimitives";
import { extractApiErrorMessage, STALE_TIME } from "../../lib/queryClient";
import { queryKeys } from "../../lib/queryKeys";
import { Money } from "../../utils/money";

export type ManualPaymentMethod =
  | "CASH"
  | "CARD"
  | "TRANSFER"
  | "INSURANCE"
  | "OTHER";

export interface UnifiedTerminalInvoice {
  id: number;
  paidAmount: number;
  patient: {
    id: number;
    fullName: string;
    mrn: string;
    insurancePolicy?: {
      name: string;
      provider: { name: string };
    } | null;
  };
}

export interface UnifiedTerminalShares {
  total: number;
  insurance: number;
  patient: number;
  paid: number;
  dueNow: number;
  isInsurance: boolean;
}

type SelectedChannel =
  | { kind: "manual"; method: "CASH" | "CARD" | "TRANSFER" | "OTHER" }
  | {
      kind: "gateway";
      provider: PaymentGatewayProvider;
      methodCode: string;
    };

interface UnifiedPaymentTerminalProps {
  invoice: UnifiedTerminalInvoice | null;
  values: UnifiedTerminalShares | null;
  amount: string;
  onAmountChange: (value: string) => void;
  method: ManualPaymentMethod;
  onMethodChange: (method: ManualPaymentMethod) => void;
  reference: string;
  onReferenceChange: (value: string) => void;
  canUsePaymentGateway: boolean;
  paying: boolean;
  cancelling: boolean;
  onSubmitManualPay: () => void;
  onOpenRefunds: () => void;
  onCancelInvoice: () => void;
  onOnlinePaid: () => void;
}

const MANUAL_TILES: Array<{
  method: "CASH" | "CARD" | "TRANSFER" | "OTHER";
  label: string;
  hint: string;
  referenceLabel: string;
  referencePlaceholder: string;
  submitLabel: string;
  icon: typeof Banknote;
}> = [
  {
    method: "CASH",
    label: "نقداً",
    hint: "عهدة الصندوق",
    referenceLabel: "مرجع / ملاحظات الإيصال",
    referencePlaceholder: "ملاحظة اختيارية...",
    submitLabel: "تأكيد واستلام النقدية",
    icon: Banknote,
  },
  {
    method: "CARD",
    label: "ماكينة بطاقة (POS)",
    hint: "إيصال الماكينة للبنك",
    referenceLabel: "رقم إيصال ماكينة POS",
    referencePlaceholder: "رقم المرجع / RRN على إيصال الماكينة...",
    submitLabel: "تأكيد تحصيل البطاقة (ماكينة POS)",
    icon: CreditCard,
  },
  {
    method: "TRANSFER",
    label: "تحويل مصرفي",
    hint: "حوالة بنكية مباشرة",
    referenceLabel: "رقم الحوالة المصرفية",
    referencePlaceholder: "رقم المرجع المصرفي للحوالة...",
    submitLabel: "تأكيد استلام التحويل المصرفي",
    icon: ArrowLeftRight,
  },
  {
    method: "OTHER",
    label: "أخرى",
    hint: "تسوية يدوية",
    referenceLabel: "مرجع / بيان التسوية",
    referencePlaceholder: "أدخل رقم المرجع أو البيان...",
    submitLabel: "تأكيد تسجيل الدفعة",
    icon: MoreHorizontal,
  },
];

const TX_STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  SUCCEEDED: {
    label: "ناجحة",
    cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  AWAITING_OTP: {
    label: "بانتظار OTP",
    cls: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  },
  PROCESSING: {
    label: "قيد الدفع",
    cls: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  },
  FAILED: {
    label: "فشلت",
    cls: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  },
  EXPIRED: {
    label: "منتهية",
    cls: "bg-slate-800 text-slate-300 border-slate-700",
  },
};

function formatMoney(val: number | string | null | undefined) {
  return Money.toFixed(val ?? 0, 3);
}

function isAmountZero(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    return Money.decimal(trimmed).eq(0);
  } catch {
    return false;
  }
}

function getProviderShortName(provider: PaymentGatewayProvider): string {
  if (provider === "PLUTU") return "Plutu";
  if (provider === "DPAY") return "DPay v2";
  if (provider === "SANDBOX_MOCK") return "Sandbox";
  return provider;
}

export function UnifiedPaymentTerminal({
  invoice,
  values,
  amount,
  onAmountChange,
  method,
  onMethodChange,
  reference,
  onReferenceChange,
  canUsePaymentGateway,
  paying,
  cancelling,
  onSubmitManualPay,
  onOpenRefunds,
  onCancelInvoice,
  onOnlinePaid,
}: UnifiedPaymentTerminalProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [channel, setChannel] = useState<SelectedChannel>(() => ({
    kind: "manual",
    method:
      method === "CARD" || method === "TRANSFER" || method === "OTHER"
        ? method
        : "CASH",
  }));
  const [mobileInput, setMobileInput] = useState("");
  const [birthYearInput, setBirthYearInput] = useState("");
  const [activeTx, setActiveTx] = useState<PaymentTransactionDto | null>(null);
  const [otpCode, setOtpCode] = useState("");
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [refreshingPassive, setRefreshingPassive] = useState(false);

  const onlineEligible =
    Boolean(invoice && values && canUsePaymentGateway) &&
    Money.decimal(values?.dueNow ?? 0).gt(0);

  const availableQuery = useQuery({
    queryKey: queryKeys.paymentGateways.available(invoice?.id ?? 0),
    enabled: Boolean(invoice && canUsePaymentGateway),
    staleTime: STALE_TIME.OPERATIONAL_MS,
    queryFn: () => fetchAvailableGateways(invoice!.id),
  });

  const transactionsQuery = useQuery({
    queryKey: queryKeys.paymentGateways.invoiceTransactions(invoice?.id ?? 0),
    enabled: Boolean(invoice && canUsePaymentGateway),
    staleTime: STALE_TIME.CLINICAL_LIVE_MS,
    queryFn: () => fetchInvoiceGatewayTransactions(invoice!.id),
  });

  const gateways: AvailableGatewayItem[] = availableQuery.data?.gateways ?? [];
  const assist = availableQuery.data?.invoiceAssist;

  const gatewayTiles = gateways.flatMap((gw) =>
    gw.enabledMethods.map((methodCode) => ({
      gateway: gw,
      methodCode,
      meta: getGatewayMethodMeta(methodCode),
    })),
  );

  const resolvedMobile = mobileInput || assist?.mobileNumber || "";
  const resolvedBirthYear = birthYearInput || assist?.birthYear || "";

  const invalidateCashierCaches = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.cashier.worklist }),
      ...(invoice
        ? [
            queryClient.invalidateQueries({
              queryKey: queryKeys.paymentGateways.invoiceTransactions(
                invoice.id,
              ),
            }),
          ]
        : []),
    ]);
  };

  useEffect(() => {
    if (!invoice || !activeTx || activeTx.status !== "PROCESSING") return;
    const latest = (transactionsQuery.data ?? []).find(
      (item) => item.id === activeTx.id,
    );
    if (!latest || latest.status === activeTx.status) return;
    setActiveTx(latest);
    if (latest.status === "SUCCEEDED") {
      setInlineError(null);
      toast.success("تم تأكيد سداد المعاملة بنجاح!");
      void queryClient.invalidateQueries({
        queryKey: queryKeys.cashier.worklist,
      });
      onOnlinePaid();
    }
  }, [invoice, activeTx, transactionsQuery.data, queryClient, onOnlinePaid]);

  const initiateMutation = useMutation({
    mutationFn: () => {
      if (!invoice || channel.kind !== "gateway") {
        throw new Error("اختر بوابة ووسيلة دفع إلكترونية أولاً");
      }
      const amtDecimal = Money.decimal(
        amount.trim() || Money.toFixed(values?.dueNow ?? 0, 3),
      );
      if (!amtDecimal.gt(0)) {
        throw new Error("مبلغ الدفع الإلكتروني يجب أن يكون أكبر من 0");
      }
      return initiateGatewayPayment({
        invoiceId: invoice.id,
        provider: channel.provider,
        methodCode: channel.methodCode,
        amount: Number(Money.toFixed(amtDecimal, 3)),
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
      if (invoice) {
        await queryClient.invalidateQueries({
          queryKey: queryKeys.paymentGateways.invoiceTransactions(invoice.id),
        });
      }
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
        onOnlinePaid();
        return;
      }
      const errMsg = res.message || res.transaction.failureReason || "رفض الرمز";
      setInlineError(errMsg);
      if (res.retryable) {
        toast.warning(errMsg);
      } else {
        toast.error(errMsg);
      }
      if (invoice) {
        await queryClient.invalidateQueries({
          queryKey: queryKeys.paymentGateways.invoiceTransactions(invoice.id),
        });
      }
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
        onOnlinePaid();
      } else if (res.status === "FAILED" || res.status === "EXPIRED") {
        const msg =
          res.transaction.failureReason || "فشل أو انتهت صلاحية العملية";
        setInlineError(msg);
        toast.error(msg);
      } else {
        toast.info(res.message || "العملية ما زالت بانتظار إتمام الدفع.");
      }
      if (invoice) {
        await queryClient.invalidateQueries({
          queryKey: queryKeys.paymentGateways.invoiceTransactions(invoice.id),
        });
      }
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "تعذر التحقق من حالة المعاملة"));
    },
  });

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
          onOnlinePaid();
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
        "بانتظار وصول إشعار التأكيد من البوابة (أكمل الدفع في صفحة البوابة ليتم التحديث تلقائياً عند العودة).",
      );
    } finally {
      setRefreshingPassive(false);
    }
  };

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
        onOnlinePaid();
      } else {
        const msg =
          res.transaction.failureReason || "تمت محاكاة فشل الدفع في Sandbox";
        setInlineError(msg);
        toast.error(msg);
      }
      if (invoice) {
        await queryClient.invalidateQueries({
          queryKey: queryKeys.paymentGateways.invoiceTransactions(invoice.id),
        });
      }
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "تعذر تنفيذ محاكاة Sandbox"));
    },
  });

  const selectedManualTile =
    channel.kind === "manual"
      ? (MANUAL_TILES.find((m) => m.method === channel.method) ??
        MANUAL_TILES[0])
      : null;

  const selectedGatewayMeta =
    channel.kind === "gateway"
      ? getGatewayMethodMeta(channel.methodCode)
      : null;

  const activeGatewayItem =
    channel.kind === "gateway"
      ? gateways.find((g) => g.provider === channel.provider)
      : undefined;

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-sm space-y-4">
      <div className="flex items-center justify-between border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
            <Banknote className="w-4 h-4" />
          </div>
          <h2 className="text-sm font-bold text-slate-100">
            {t("treasury.cashier.collectPayment", "تحصيل دفعة")}
          </h2>
        </div>
        {invoice && (
          <SarayaLtrBadge className="px-2.5 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/30 text-sky-300 text-xs font-bold">
            #{invoice.id}
          </SarayaLtrBadge>
        )}
      </div>

      {!values || !invoice ? (
        <div className="py-12 px-4 text-center space-y-2">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-slate-950 border border-slate-800 flex items-center justify-center text-slate-500">
            <Receipt className="w-6 h-6" />
          </div>
          <p className="text-sm font-semibold text-slate-400">
            {t("treasury.cashier.selectInvoicePrompt", "اختر فاتورة.")}
          </p>
          <p className="text-xs text-slate-500">
            انقر على أي فاتورة من القائمة لبدء التحصيل النقدي أو الإلكتروني.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Patient Banner */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="font-bold text-xs text-slate-100 truncate">
                {invoice.patient.fullName}
              </div>
              <SarayaLtrBadge className="text-[11px] text-slate-400">
                {invoice.patient.mrn}
              </SarayaLtrBadge>
            </div>
            {invoice.patient.insurancePolicy && (
              <span className="px-2 py-0.5 rounded-lg bg-purple-500/15 border border-purple-500/30 text-[10px] font-bold text-purple-300 shrink-0">
                {invoice.patient.insurancePolicy.provider.name}
              </span>
            )}
          </div>

          {/* Financial Summary */}
          <div className="bg-slate-950/60 p-3.5 rounded-xl border border-slate-800 text-xs space-y-2">
            <div className="flex justify-between">
              <span className="text-slate-400">
                {t("treasury.cashier.invoiceTotal", "إجمالي الفاتورة:")}
              </span>
              <span dir="ltr" className="text-slate-200 font-mono tabular-nums">
                {formatMoney(values.total)}
              </span>
            </div>
            {values.isInsurance && (
              <div className="flex justify-between">
                <span className="text-slate-400">
                  {t("treasury.cashier.coveredByInsurance", "يغطيه التأمين:")}
                </span>
                <span dir="ltr" className="text-sky-400 font-mono tabular-nums">
                  {formatMoney(values.insurance)}
                </span>
              </div>
            )}
            <div className="flex justify-between border-t border-slate-800 pt-2">
              <span className="text-slate-400 font-semibold">
                {t("treasury.cashier.patientShareLabel", "حصة المريض (المطلوب):")}
              </span>
              <span
                dir="ltr"
                className="text-emerald-400 font-bold text-sm font-mono tabular-nums"
              >
                {formatMoney(values.patient)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">
                {t("treasury.cashier.previouslyPaid", "تم دفعه سابقاً:")}
              </span>
              <span dir="ltr" className="text-slate-200 font-mono tabular-nums">
                {formatMoney(values.paid)}
              </span>
            </div>
            <div className="flex justify-between items-center border-t border-slate-800 pt-2 font-black text-rose-400 text-sm">
              <span>{t("treasury.cashier.table.dueNow", "المطلوب الآن:")}</span>
              <span dir="ltr" className="font-mono tabular-nums">
                {formatMoney(values.dueNow)}
              </span>
            </div>
          </div>

          {/* Unified Payment Amount */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <label className="text-slate-300 text-xs font-semibold">
                {t("treasury.cashier.paymentAmountLabel", "قيمة الدفعة (LYD)")}
              </label>
              {Money.decimal(values.dueNow).gt(0) && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onAmountChange(Money.toFixed(values.dueNow, 3))}
                    className="px-2 py-0.5 rounded-md bg-slate-800 hover:bg-slate-700 text-[10px] font-bold text-emerald-300 cursor-pointer"
                  >
                    المبلغ كاملاً
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onAmountChange(
                        Money.toFixed(Money.decimal(values.dueNow).div(2), 3),
                      )
                    }
                    className="px-2 py-0.5 rounded-md bg-slate-800 hover:bg-slate-700 text-[10px] font-bold text-slate-300 cursor-pointer"
                  >
                    نصف المبلغ
                  </button>
                </div>
              )}
            </div>
            <input
              type="number"
              min="0"
              step="0.001"
              value={amount}
              onChange={(e) => onAmountChange(e.target.value)}
              data-testid="cashier-payment-amount"
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 outline-none focus:border-emerald-500 font-bold font-mono text-emerald-400 text-center text-lg"
              dir="ltr"
            />
          </div>

          {/* Unified Visual Payment-Tile Selector */}
          <div className="space-y-3">
            {/* Group 1: Counter Direct Channels */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-bold text-slate-400">
                1. تحصيل مباشر في الشباك (تسوية فورية)
              </div>
              <div className="grid grid-cols-2 gap-2">
                {MANUAL_TILES.map((tile) => {
                  const Icon = tile.icon;
                  const active =
                    channel.kind === "manual" &&
                    channel.method === tile.method;
                  return (
                    <button
                      key={tile.method}
                      type="button"
                      data-testid={`cashier-channel-manual-${tile.method}`}
                      onClick={() => {
                        setChannel({ kind: "manual", method: tile.method });
                        onMethodChange(tile.method);
                        setInlineError(null);
                      }}
                      className={`text-right rounded-xl border p-2.5 transition-all cursor-pointer flex items-start gap-2 ${
                        active
                          ? "border-emerald-500 bg-emerald-500/12 text-slate-100 ring-1 ring-emerald-500/40"
                          : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700"
                      }`}
                    >
                      <Icon
                        className={`w-4 h-4 mt-0.5 shrink-0 ${
                          active ? "text-emerald-400" : "text-slate-400"
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-bold leading-tight">
                          {tile.label}
                        </div>
                        <div className="text-[10px] text-slate-400 mt-0.5 truncate">
                          {tile.hint}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Group 2: Online Gateway Channels */}
            {onlineEligible && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-slate-400">
                    2. دفع إلكتروني عبر البوابات (تأكيد آلي)
                  </span>
                  {availableQuery.isFetching && (
                    <Loader2 className="w-3 h-3 animate-spin text-sky-400" />
                  )}
                </div>

                {availableQuery.isPending ? (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-2.5 text-[11px] text-slate-400 flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                    <span>جارِ تحميل القنوات الإلكترونية...</span>
                  </div>
                ) : gatewayTiles.length === 0 ? (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2 text-[11px] text-slate-500">
                    لا توجد بوابات دفع إلكتروني مفعّلة حالياً من صفحة الإعدادات.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {gatewayTiles.map(({ gateway, methodCode, meta }) => {
                      const active =
                        channel.kind === "gateway" &&
                        channel.provider === gateway.provider &&
                        channel.methodCode === methodCode;
                      return (
                        <button
                          key={`${gateway.provider}-${methodCode}`}
                          type="button"
                          data-testid={`cashier-channel-gateway-${gateway.provider}-${methodCode}`}
                          onClick={() => {
                            setChannel({
                              kind: "gateway",
                              provider: gateway.provider,
                              methodCode,
                            });
                            setActiveTx(null);
                            setOtpCode("");
                            setInlineError(null);
                          }}
                          className={`text-right rounded-xl border p-2.5 transition-all cursor-pointer flex items-start gap-2 ${
                            active
                              ? "border-sky-500 bg-sky-500/12 text-slate-100 ring-1 ring-sky-500/40"
                              : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700"
                          }`}
                        >
                          <ShieldCheck
                            className={`w-4 h-4 mt-0.5 shrink-0 ${
                              active ? "text-sky-400" : "text-slate-400"
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold leading-tight truncate">
                              {meta.labelAr}
                            </div>
                            <div className="flex items-center gap-1 mt-1">
                              <span className="text-[10px] text-slate-400 font-mono">
                                {getProviderShortName(gateway.provider)}
                              </span>
                              {gateway.mode === "SANDBOX" && (
                                <span className="px-1.5 py-0 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[9px] font-bold">
                                  SANDBOX
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Contextual Action Panel */}
          {channel.kind === "manual" && selectedManualTile ? (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-3">
              {(selectedManualTile.method === "CARD" ||
                selectedManualTile.method === "TRANSFER") && (
                <div className="flex items-center gap-2 text-[11px] text-sky-300 bg-sky-950/30 border border-sky-500/20 rounded-lg px-2.5 py-1.5">
                  <Landmark className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    يُقيَّد تلقائياً لحساب البنك دون إضافة نقد فعلي لدرج الكاشير.
                  </span>
                </div>
              )}

              <div className="flex flex-col gap-1">
                <label className="text-slate-300 text-xs font-semibold">
                  {selectedManualTile.referenceLabel}
                </label>
                <input
                  type="text"
                  value={reference}
                  onChange={(e) => onReferenceChange(e.target.value)}
                  placeholder={selectedManualTile.referencePlaceholder}
                  data-testid="cashier-payment-reference"
                  className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>

              <button
                type="button"
                disabled={paying}
                onClick={onSubmitManualPay}
                data-testid="cashier-submit-payment"
                className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
              >
                <selectedManualTile.icon className="w-4 h-4" />
                <span>
                  {isAmountZero(amount)
                    ? t(
                        "treasury.cashier.confirmFullCoverage",
                        "تأكيد (تغطية كاملة)",
                      )
                    : selectedManualTile.submitLabel}
                </span>
              </button>
            </div>
          ) : channel.kind === "gateway" && selectedGatewayMeta ? (
            <div className="rounded-xl border border-sky-500/30 bg-sky-950/15 p-3.5 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-sky-300 truncate">
                  {PROVIDER_DISPLAY_NAMES[channel.provider]} —{" "}
                  {selectedGatewayMeta.labelAr}
                </span>
                {activeTx && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTx(null);
                      setOtpCode("");
                      setInlineError(null);
                    }}
                    className="text-[11px] text-slate-400 hover:text-white underline cursor-pointer shrink-0"
                  >
                    محاولة جديدة
                  </button>
                )}
              </div>

              <div className="text-[11px] text-emerald-300 bg-emerald-950/30 border border-emerald-500/20 rounded-lg px-2.5 py-1.5">
                تأكيد آلي — يُرحّل تلقائياً لحساب التسوية البنكي للبوابة دون مساس
                بعهدة الصندوق النقدي.
              </div>

              {inlineError && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-rose-200 flex items-center gap-2">
                  <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{inlineError}</span>
                </div>
              )}

              {!activeTx ||
              activeTx.status === "FAILED" ||
              activeTx.status === "EXPIRED" ? (
                <div className="space-y-2.5">
                  {(selectedGatewayMeta.requiresMobile ||
                    channel.methodCode === "TLYNC" ||
                    channel.provider === "DPAY") && (
                    <label className="flex flex-col gap-1">
                      <span className="text-slate-300 font-semibold">
                        رقم الهاتف (09xxxxxxxx)
                      </span>
                      <input
                        type="tel"
                        placeholder="091xxxxxxx"
                        value={resolvedMobile}
                        onChange={(e) => setMobileInput(e.target.value)}
                        className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 font-mono text-slate-100"
                        dir="ltr"
                      />
                    </label>
                  )}

                  {selectedGatewayMeta.requiresBirthYear && (
                    <label className="flex flex-col gap-1">
                      <span className="text-slate-300 font-semibold">
                        سنة الميلاد (سداد)
                      </span>
                      <input
                        type="text"
                        maxLength={4}
                        placeholder="1990"
                        value={resolvedBirthYear}
                        onChange={(e) => setBirthYearInput(e.target.value)}
                        className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 font-mono text-slate-100"
                        dir="ltr"
                      />
                    </label>
                  )}

                  <button
                    type="button"
                    data-testid="cashier-online-initiate-btn"
                    disabled={initiateMutation.isPending}
                    onClick={() => initiateMutation.mutate()}
                    className="w-full py-2.5 px-4 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {initiateMutation.isPending ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>جارِ تهيئة العملية...</span>
                      </>
                    ) : selectedGatewayMeta.flowType === "OTP_2STEP" ? (
                      <>
                        <KeyRound className="w-4 h-4" />
                        <span>بدء التحقق وإرسال رمز OTP</span>
                      </>
                    ) : (
                      <>
                        <CreditCard className="w-4 h-4" />
                        <span>توليد رابط الدفع الإلكتروني</span>
                      </>
                    )}
                  </button>
                </div>
              ) : activeTx.status === "AWAITING_OTP" ? (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-1.5 font-bold text-amber-300">
                    <KeyRound className="w-4 h-4" />
                    <span>
                      أدخل رمز التحقق OTP ({activeTx.amount} {activeTx.currency})
                    </span>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      data-testid="cashier-online-otp-input"
                      placeholder="رمز OTP"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-center font-mono text-base tracking-widest text-slate-100"
                      dir="ltr"
                    />
                    <button
                      type="button"
                      data-testid="cashier-online-otp-confirm-btn"
                      disabled={
                        confirmOtpMutation.isPending ||
                        otpCode.trim().length < 4
                      }
                      onClick={() => confirmOtpMutation.mutate()}
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer disabled:opacity-50"
                    >
                      {confirmOtpMutation.isPending ? "جاري التأكيد..." : "تأكيد"}
                    </button>
                  </div>
                </div>
              ) : activeTx.status === "PROCESSING" ? (
                <div className="space-y-2.5">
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

                  {activeGatewayItem?.supportsActiveVerify === false ? (
                    <button
                      type="button"
                      data-testid="cashier-online-refresh-status-btn"
                      disabled={refreshingPassive || transactionsQuery.isFetching}
                      onClick={() => void handleRefreshPassiveStatus(activeTx.id)}
                      className="w-full py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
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
                      data-testid="cashier-online-verify-btn"
                      disabled={verifyMutation.isPending}
                      onClick={() => verifyMutation.mutate(activeTx.id)}
                      className="w-full py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${verifyMutation.isPending ? "animate-spin" : ""}`}
                      />
                      <span>تحقق من حالة العملية</span>
                    </button>
                  )}

                  {activeTx.provider === "SANDBOX_MOCK" && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        data-testid="cashier-sandbox-sim-success"
                        disabled={simulateMutation.isPending}
                        onClick={() => simulateMutation.mutate("SUCCEEDED")}
                        className="flex-1 py-2 px-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white font-bold flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <FlaskConical className="w-3.5 h-3.5" />
                        <span>محاكاة نجاح</span>
                      </button>
                      <button
                        type="button"
                        data-testid="cashier-sandbox-sim-fail"
                        disabled={simulateMutation.isPending}
                        onClick={() => simulateMutation.mutate("FAILED")}
                        className="flex-1 py-2 px-2.5 rounded-xl bg-rose-700 hover:bg-rose-600 text-white font-bold flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <span>محاكاة رفض</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 p-2.5 flex items-center gap-2 text-emerald-300 font-bold">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>
                    تم السداد بنجاح (مرجع:{" "}
                    {activeTx.gatewayReference ?? `#${activeTx.id}`})
                  </span>
                </div>
              )}

              {(transactionsQuery.data?.length ?? 0) > 0 && (
                <div className="pt-2 border-t border-slate-800 space-y-1.5">
                  <div className="text-[10px] font-bold text-slate-400">
                    محاولات الدفع الإلكتروني السابقة
                  </div>
                  <div className="space-y-1 max-h-32 overflow-y-auto">
                    {transactionsQuery.data?.map((item) => {
                      const badge = TX_STATUS_BADGE[item.status] ?? {
                        label: item.status,
                        cls: "bg-slate-800 text-slate-300 border-slate-700",
                      };
                      const itemGw = gateways.find(
                        (g) => g.provider === item.provider,
                      );
                      return (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`px-1.5 py-0.5 rounded-full border text-[9px] font-bold shrink-0 ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                            <span className="truncate text-slate-300">
                              {item.provider} / {item.methodCode}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span dir="ltr" className="font-mono text-slate-200">
                              {item.amount}
                            </span>
                            {item.status === "PROCESSING" &&
                              (itemGw?.supportsActiveVerify === false ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleRefreshPassiveStatus(item.id)
                                  }
                                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-bold cursor-pointer"
                                >
                                  تحديث
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => verifyMutation.mutate(item.id)}
                                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-bold cursor-pointer"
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
            </div>
          ) : null}

          {/* Secondary Actions */}
          <div className="space-y-2 pt-1 border-t border-slate-800">
            <button
              type="button"
              onClick={onOpenRefunds}
              className="w-full py-2 px-3 rounded-xl border border-slate-700 bg-slate-800/70 hover:bg-slate-800 text-slate-200 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
              <span>استردادات وإشعارات الفاتورة</span>
            </button>

            <HasPermission access="billing:manage">
              {invoice.paidAmount === 0 && (
                <button
                  type="button"
                  onClick={onCancelInvoice}
                  disabled={cancelling}
                  className="w-full py-2 px-3 rounded-xl border border-rose-500/30 bg-rose-950/20 hover:bg-rose-950/40 text-rose-400 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>
                    {cancelling
                      ? t(
                          "treasury.cashier.cancellingInvoice",
                          "جارِ إلغاء الفاتورة...",
                        )
                      : t(
                          "treasury.cashier.cancelInvoiceFull",
                          "إلغاء الفاتورة بالكامل",
                        )}
                  </span>
                </button>
              )}
            </HasPermission>
          </div>
        </div>
      )}
    </div>
  );
}
