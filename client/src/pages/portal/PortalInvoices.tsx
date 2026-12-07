import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  CreditCard,
  ExternalLink,
  KeyRound,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  AvailableGatewayItem,
  ConfirmOtpResponse,
  PROVIDER_DISPLAY_NAMES,
  PaymentGatewayProvider,
  PaymentTransactionDto,
  VerifyTransactionResponse,
  getGatewayMethodMeta,
} from "../../api/paymentGateway";
import { portalApi } from "../../api/portalApi";
import { extractApiErrorMessage } from "../../lib/queryClient";
import { Money } from "../../utils/money";

interface PortalInvoice {
  id: number;
  status: string;
  totalAmount: number | string;
  patientShare?: number | string;
  paidAmount: number | string;
  currency?: string;
  createdAt: string;
}

interface PortalBalance {
  totalOutstanding: number | string;
  currency: string;
  invoiceCount: number;
}

interface PortalAvailableResponse {
  gateways: AvailableGatewayItem[];
}

function getInvoiceDue(invoice: PortalInvoice): string {
  const baseShare = Money.decimal(
    invoice.patientShare ?? invoice.totalAmount ?? 0,
  );
  const paid = Money.decimal(invoice.paidAmount ?? 0);
  const diff = baseShare.minus(paid);
  return Money.toDbString(diff.gt(0) ? diff : 0);
}

export default function PortalInvoices() {
  const [invoices, setInvoices] = useState<PortalInvoice[]>([]);
  const [balance, setBalance] = useState<PortalBalance | null>(null);
  const [gateways, setGateways] = useState<AvailableGatewayItem[]>([]);
  const [gatewaysUnavailable, setGatewaysUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);

  const [showPayment, setShowPayment] = useState(false);
  const [selectedInvoice, setSelectedInvoice] =
    useState<PortalInvoice | null>(null);
  const [provider, setProvider] =
    useState<PaymentGatewayProvider | "">("");
  const [methodCode, setMethodCode] = useState("");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [mobileNumber, setMobileNumber] = useState("");
  const [birthYear, setBirthYear] = useState("");
  const [activeTx, setActiveTx] = useState<PaymentTransactionDto | null>(null);
  const [otpCode, setOtpCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const processedReturnRef = useRef<string | null>(null);

  const fetchFinancials = async () => {
    setLoading(true);
    try {
      const [invRes, balRes, gwRes] = await Promise.allSettled([
        portalApi.get<{ items?: PortalInvoice[] } | PortalInvoice[]>(
          "/financial/invoices",
        ),
        portalApi.get<PortalBalance>("/financial/balance"),
        portalApi.get<PortalAvailableResponse>(
          "/financial/payment-gateways/available",
        ),
      ]);

      if (invRes.status === "fulfilled") {
        const raw = invRes.value.data;
        setInvoices(Array.isArray(raw) ? raw : raw?.items ?? []);
      }
      if (balRes.status === "fulfilled") {
        setBalance(balRes.value.data);
      }
      if (gwRes.status === "fulfilled") {
        const list = gwRes.value.data?.gateways ?? [];
        setGateways(list);
        setGatewaysUnavailable(false);
        if (list.length > 0 && !provider) {
          setProvider(list[0].provider);
          setMethodCode(list[0].enabledMethods[0] ?? "");
        }
      } else {
        setGateways([]);
        setGatewaysUnavailable(true);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const search = typeof window !== "undefined" ? window.location.search : "";
    if (!search || processedReturnRef.current === search) {
      void fetchFinancials();
      return;
    }
    const urlParams = new URLSearchParams(search);
    if (!urlParams.has("hashed") || !urlParams.has("invoice_no")) {
      void fetchFinancials();
      return;
    }
    processedReturnRef.current = search;
    const params: Record<string, string> = {};
    urlParams.forEach((value, key) => {
      params[key] = value;
    });
    window.history.replaceState({}, document.title, window.location.pathname);

    void (async () => {
      try {
        const res = await portalApi.post<{ settled?: boolean }>(
          "/financial/payment-gateways/return-callback/plutu",
          { params },
        );
        if (res.data?.settled) {
          toast.success("تم تأكيد الدفع الإلكتروني وتحديث حالة الفاتورة بنجاح.");
        } else {
          toast.warning("تم استلام رد البوابة دون تأكيد السداد.");
        }
      } catch (err) {
        toast.error(
          extractApiErrorMessage(err, "تعذر التحقق من توقيع بوابة الدفع"),
        );
      } finally {
        await fetchFinancials();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const currentGateway =
    gateways.find((g) => g.provider === provider) ?? gateways[0];
  const effectiveMethod =
    methodCode || currentGateway?.enabledMethods[0] || "";
  const methodMeta = effectiveMethod
    ? getGatewayMethodMeta(effectiveMethod)
    : null;

  const openPaymentModal = (invoice: PortalInvoice) => {
    setSelectedInvoice(invoice);
    setPaymentAmount(getInvoiceDue(invoice));
    setActiveTx(null);
    setOtpCode("");
    if (gateways.length > 0) {
      setProvider(gateways[0].provider);
      setMethodCode(gateways[0].enabledMethods[0] ?? "");
    }
    setShowPayment(true);
  };

  const closeModal = () => {
    setShowPayment(false);
    setActiveTx(null);
    setOtpCode("");
  };

  const handleInitiate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedInvoice || !currentGateway || !effectiveMethod) return;

    setSubmitting(true);
    try {
      const amt = Number(Money.toDbString(paymentAmount || "0"));
      const res = await portalApi.post<PaymentTransactionDto>(
        `/financial/invoices/${selectedInvoice.id}/pay-online`,
        {
          provider: currentGateway.provider,
          methodCode: effectiveMethod,
          amount: amt,
          mobileNumber: mobileNumber.trim() || undefined,
          birthYear: birthYear.trim() || undefined,
          returnUrl:
            typeof window !== "undefined"
              ? `${window.location.origin}${window.location.pathname}`
              : undefined,
        },
      );
      setActiveTx(res.data);
      setOtpCode("");
      toast.info(
        res.data.flowType === "OTP_2STEP"
          ? "تم إرسال رمز التحقق OTP إلى هاتفك"
          : "تم إنشاء رابط الدفع الإلكتروني",
      );
    } catch (err) {
      toast.error(extractApiErrorMessage(err, "فشلت تهيئة الدفع الإلكتروني"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTx || !otpCode.trim()) return;
    setSubmitting(true);
    try {
      const res = await portalApi.post<ConfirmOtpResponse>(
        `/financial/payment-transactions/${activeTx.id}/confirm-otp`,
        { code: otpCode.trim() },
      );
      setActiveTx(res.data.transaction);
      setOtpCode("");
      if (res.data.succeeded) {
        toast.success("تم سداد الفاتورة بنجاح!");
        closeModal();
        await fetchFinancials();
      } else {
        toast.error(
          res.data.message ||
            res.data.transaction.failureReason ||
            "تعذر تأكيد رمز التحقق",
        );
      }
    } catch (err) {
      setOtpCode("");
      toast.error(extractApiErrorMessage(err, "تعذر تأكيد رمز OTP"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyRedirect = async () => {
    if (!activeTx) return;
    setSubmitting(true);
    try {
      const res = await portalApi.post<VerifyTransactionResponse>(
        `/financial/payment-transactions/${activeTx.id}/verify`,
      );
      setActiveTx(res.data.transaction);
      if (res.data.status === "SUCCEEDED") {
        toast.success("تم تأكيد الدفع الإلكتروني بنجاح!");
        closeModal();
        await fetchFinancials();
      } else {
        toast.info(res.data.message || "العملية ما زالت قيد المعالجة");
      }
    } catch (err) {
      toast.error(extractApiErrorMessage(err, "تعذر التحقق من حالة العملية"));
    } finally {
      setSubmitting(false);
    }
  };

  const statusMap: Record<string, { label: string; cls: string }> = {
    DRAFT: { label: "مسودة", cls: "status-pending" },
    ISSUED: { label: "صادرة", cls: "status-active" },
    PARTIALLY_PAID: { label: "مدفوعة جزئياً", cls: "status-pending" },
    PAID: { label: "مدفوعة", cls: "status-completed" },
    CANCELLED: { label: "ملغاة", cls: "status-cancelled" },
  };

  return (
    <div className="portal-page">
      <div className="portal-page-header">
        <h1>
          <CreditCard size={28} /> الفواتير والمدفوعات
        </h1>
      </div>

      {balance && (
        <div className="portal-balance-card">
          <div>
            <span>الرصيد المستحق</span>
            <h2>
              {Money.toDbString(balance.totalOutstanding ?? 0)}{" "}
              {balance.currency}
            </h2>
          </div>
          <span>{balance.invoiceCount} فواتير</span>
        </div>
      )}

      {/* Payment Modal */}
      {showPayment && selectedInvoice && (
        <div className="portal-modal-overlay">
          <div className="portal-modal" style={{ maxWidth: "460px" }}>
            <div className="portal-modal-header">
              <h2>الدفع الإلكتروني للفاتورة #{selectedInvoice.id}</h2>
              <button type="button" onClick={closeModal} aria-label="إغلاق">
                <X size={20} />
              </button>
            </div>

            {gatewaysUnavailable || gateways.length === 0 ? (
              <div className="portal-form">
                <p className="text-sm text-amber-300">
                  الدفع الإلكتروني غير متاح حالياً لدى هذه المنشأة. يرجى السداد
                  في شباك الخزينة.
                </p>
              </div>
            ) : !activeTx ||
              activeTx.status === "FAILED" ||
              activeTx.status === "EXPIRED" ? (
              <form onSubmit={(e) => void handleInitiate(e)} className="portal-form">
                <div className="portal-input-group">
                  <label>بوابة الدفع</label>
                  <select
                    aria-label="بوابة الدفع"
                    value={currentGateway?.provider ?? ""}
                    onChange={(e) => {
                      const next = e.target.value as PaymentGatewayProvider;
                      setProvider(next);
                      const gw = gateways.find((g) => g.provider === next);
                      setMethodCode(gw?.enabledMethods[0] ?? "");
                    }}
                  >
                    {gateways.map((gw) => (
                      <option key={gw.provider} value={gw.provider}>
                        {PROVIDER_DISPLAY_NAMES[gw.provider]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="portal-input-group">
                  <label>وسيلة الدفع</label>
                  <select
                    aria-label="وسيلة الدفع"
                    value={effectiveMethod}
                    onChange={(e) => setMethodCode(e.target.value)}
                  >
                    {(currentGateway?.enabledMethods ?? []).map((code) => (
                      <option key={code} value={code}>
                        {getGatewayMethodMeta(code).labelAr}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="portal-input-group">
                  <label>المبلغ المراد دفعه (LYD)</label>
                  <input
                    type="number"
                    step="0.001"
                    max={getInvoiceDue(selectedInvoice)}
                    value={paymentAmount}
                    onChange={(e) => setPaymentAmount(e.target.value)}
                    required
                  />
                </div>

                {(methodMeta?.requiresMobile ||
                  effectiveMethod === "TLYNC" ||
                  currentGateway?.provider === "DPAY") && (
                  <div className="portal-input-group">
                    <label>رقم الهاتف</label>
                    <input
                      type="tel"
                      placeholder="091xxxxxxx"
                      value={mobileNumber}
                      onChange={(e) => setMobileNumber(e.target.value)}
                      required={Boolean(methodMeta?.requiresMobile)}
                    />
                  </div>
                )}

                {methodMeta?.requiresBirthYear && (
                  <div className="portal-input-group">
                    <label>سنة الميلاد (لخدمة سداد)</label>
                    <input
                      type="text"
                      maxLength={4}
                      placeholder="1990"
                      value={birthYear}
                      onChange={(e) => setBirthYear(e.target.value)}
                      required
                    />
                  </div>
                )}

                <button
                  type="submit"
                  className="portal-submit-btn mt-4"
                  disabled={submitting}
                >
                  {submitting ? (
                    <Loader2 className="animate-spin" size={18} />
                  ) : (
                    "متابعة الدفع"
                  )}
                </button>
              </form>
            ) : activeTx.status === "AWAITING_OTP" ? (
              <form
                onSubmit={(e) => void handleConfirmOtp(e)}
                className="portal-form"
              >
                <div className="portal-input-group">
                  <label className="flex items-center gap-1.5">
                    <KeyRound size={16} /> رمز التحقق OTP المرسل لهاتفك
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="أدخل الرمز"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value)}
                    required
                  />
                </div>
                <button
                  type="submit"
                  className="portal-submit-btn mt-4"
                  disabled={submitting}
                >
                  {submitting ? (
                    <Loader2 className="animate-spin" size={18} />
                  ) : (
                    "تأكيد وإتمام السداد"
                  )}
                </button>
              </form>
            ) : activeTx.status === "PROCESSING" ? (
              <div className="portal-form">
                {activeTx.checkoutUrl && (
                  <a
                    href={activeTx.checkoutUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="portal-submit-btn"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: "0.5rem",
                      textDecoration: "none",
                    }}
                  >
                    <ExternalLink size={16} /> الانتقال لصفحة الدفع
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => void handleVerifyRedirect()}
                  className="portal-primary-btn mt-3"
                  disabled={submitting}
                >
                  <RefreshCw size={16} /> التحقق من الدفع
                </button>
              </div>
            ) : (
              <div className="portal-form">
                <p className="flex items-center gap-2 text-emerald-400">
                  <CheckCircle2 size={18} /> تم السداد بنجاح
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {loading ? (
        <div className="portal-page-loader">
          <Loader2 className="animate-spin" size={30} />
        </div>
      ) : invoices.length === 0 ? (
        <div className="portal-empty">
          <CreditCard size={48} />
          <p>لا توجد فواتير</p>
        </div>
      ) : (
        <div className="portal-list">
          {invoices.map((inv) => {
            const st = statusMap[inv.status] || { label: inv.status, cls: "" };
            const canPay =
              ["ISSUED", "PARTIALLY_PAID"].includes(inv.status) &&
              Money.decimal(getInvoiceDue(inv)).gt(0);

            return (
              <div key={inv.id} className="portal-list-item">
                <div className="portal-list-item-content">
                  <div className="portal-list-item-top">
                    <span className={`portal-status ${st.cls}`}>
                      {st.label}
                    </span>
                    <span className="portal-list-date">
                      {new Date(inv.createdAt).toLocaleDateString("ar-LY")}
                    </span>
                  </div>
                  <div className="portal-invoice-amounts">
                    <span>
                      الإجمالي:{" "}
                      <strong>
                        {Money.toDbString(inv.totalAmount ?? 0)}{" "}
                        {inv.currency ?? "LYD"}
                      </strong>
                    </span>
                    <span>
                      المدفوع:{" "}
                      <strong>
                        {Money.toDbString(inv.paidAmount ?? 0)}{" "}
                        {inv.currency ?? "LYD"}
                      </strong>
                    </span>
                  </div>
                </div>
                {canPay && (
                  <button
                    type="button"
                    className="portal-primary-btn"
                    style={{ padding: "0.5rem 1rem" }}
                    onClick={() => openPaymentModal(inv)}
                  >
                    دفع الآن
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
