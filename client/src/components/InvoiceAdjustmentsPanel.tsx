import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  RotateCcw,
  Scale,
  Send,
  XCircle,
} from "lucide-react";
import { apiClient } from "../api/apiClient";
import { useAuthStore } from "../stores/authStore";
import { Money } from "../utils/money";

type Adjustment = {
  id: number;
  chargeId: number;
  status: string;
  kind: string;
  previousAmount: string;
  correctedAmount: string;
  delta: string;
  insuranceDelta?: string;
  insuranceOnly?: boolean;
  partialDispense?: boolean;
  reason: string;
  requestedById: number;
  reviewedById: number | null;
  reviewReason: string | null;
  postingEntryId: number | null;
  snapshot?: { closureReason?: string };
};

type AdjustmentData = {
  items: Adjustment[];
  lines: { id: number; totalAmount: string; serviceItem: { name: string } }[];
  prescriptionId?: number | null;
  originalPrescriptionInvoiceId?: number | null;
  replacementPrescriptionInvoiceId?: number | null;
  eligible: boolean;
  eligibleInsuranceCredit?: boolean;
  insuranceNetCollected?: string | null;
  claimWithdrawn?: boolean;
  effectivePatientShare: string;
  insuredPrescription?: boolean;
  effectiveInsuranceShare?: string;
  amountDue: string;
  patientCredit: string;
  partialDispenseQuote?: {
    correctedAmount: string;
    patientShare: string;
    insurerShare: string;
    closureReason: string;
  } | null;
};

const FIELD_CLS =
  "mt-1.5 block w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 transition disabled:opacity-60";

function getStatusBadgeClass(status: string): string {
  switch (status) {
    case "POSTED":
      return "bg-emerald-500/15 text-emerald-400 border-emerald-500/30";
    case "PENDING":
      return "bg-amber-500/15 text-amber-400 border-amber-500/30";
    case "REJECTED":
    case "CANCELLED":
      return "bg-rose-500/15 text-rose-400 border-rose-500/30";
    default:
      return "bg-slate-800 text-slate-300 border-slate-700";
  }
}

export function InvoiceAdjustmentsPanel({
  invoiceId,
  onChanged,
}: {
  invoiceId: number;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const user = useAuthStore((state) => state.user);
  const full =
    !!user?.roles.includes("ADMIN") ||
    !!user?.permissions.includes("ADMIN_FULL_ACCESS");
  const canRequest =
    full || !!user?.permissions.includes("billing:adjustments:request");
  const canApprove =
    full || !!user?.permissions.includes("billing:adjustments:approve");

  const [chargeId, setChargeId] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [reviewReason, setReviewReason] = useState("");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  const path = `/billing/invoices/${invoiceId}/adjustments`;
  const query = useQuery({
    queryKey: ["invoice-adjustments", invoiceId],
    queryFn: async () => (await apiClient.get<AdjustmentData>(path)).data,
  });

  const prescriptionId = query.data?.prescriptionId;
  const selectedCharge =
    prescriptionId == null ? chargeId : query.data?.lines[0]?.id;
  const insuranceOnly = query.data?.eligibleInsuranceCredit === true;
  const partial = query.data?.partialDispenseQuote;

  const mutation = useMutation({
    mutationFn: async (action: {
      type: "request" | "approve" | "reject" | "cancel";
      id?: number;
    }) => {
      if (action.type === "request") {
        return apiClient.post(path, {
          chargeId: Number(selectedCharge),
          correctedAmount:
            partial?.correctedAmount ??
            (insuranceOnly || prescriptionId == null ? amount : "0.000"),
          reason,
          requestId,
          ...(insuranceOnly && { insuranceOnly: true }),
          ...(partial && { partialDispense: true }),
        });
      }
      return apiClient.post(`${path}/${action.id}/${action.type}`, {
        reason: reviewReason,
      });
    },
    onSuccess: async () => {
      setRequestId(crypto.randomUUID());
      await Promise.all([
        client.invalidateQueries({
          queryKey: ["invoice-adjustments", invoiceId],
        }),
        client.invalidateQueries({ queryKey: ["invoice-refunds", invoiceId] }),
      ]);
      onChanged();
      toast.success(t("invoiceAdjustments.saved", "تم حفظ إجراء التسوية"));
    },
    onError: (error: unknown) => {
      const message = (error as { response?: { data?: { message?: string } } })
        .response?.data?.message;
      toast.error(
        message ||
          t(
            "invoiceAdjustments.failed",
            "تعذر حفظ التسوية؛ راجع البيانات وحاول مجددًا",
          ),
      );
    },
  });

  const resetKey = () => setRequestId(crypto.randomUUID());

  if (query.isPending) {
    return (
      <section className="saraya-card rounded-2xl border border-slate-800 bg-slate-900 p-5 text-sm text-slate-400">
        <p>{t("invoiceAdjustments.loading", "جارٍ تحميل التسويات...")}</p>
      </section>
    );
  }

  if (query.isError || !query.data) {
    return (
      <div
        role="alert"
        className="saraya-card rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 flex flex-wrap items-center justify-between gap-3 text-sm text-rose-300"
      >
        <div className="flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{t("invoiceAdjustments.loadFailed", "تعذر تحميل التسويات")}</span>
        </div>
        <button
          type="button"
          onClick={() => void query.refetch()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/15 transition cursor-pointer"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {t("invoiceAdjustments.retry", "إعادة المحاولة")}
        </button>
      </div>
    );
  }

  const data = query.data;
  const busy = mutation.isPending;
  const hasPartialClosure =
    partial || data.items.some((item) => item.partialDispense);
  const validAmount = /^(0|[1-9]\d{0,14})(\.\d{1,3})?$/.test(amount);
  const validCredit =
    validAmount &&
    Money.decimal(amount).lt(data.effectiveInsuranceShare ?? "0") &&
    Money.decimal(amount).gte(data.insuranceNetCollected ?? "0") &&
    (!data.claimWithdrawn || Money.decimal(amount).isZero());

  return (
    <section className="saraya-card rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-sm space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-sky-500/15 text-sky-400 border border-sky-500/25 shrink-0">
            <Scale className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-slate-100">
              {prescriptionId == null
                ? t("invoiceAdjustments.title")
                : t("invoiceAdjustments.prescriptionTitle", {
                    id: prescriptionId,
                  })}
            </h2>
            <p className="text-xs md:text-sm text-slate-400 leading-relaxed">
              {hasPartialClosure
                ? t("invoiceAdjustments.partialDispenseScope")
                : data.insuranceNetCollected != null
                  ? t("invoiceAdjustments.insuranceCreditScope")
                  : prescriptionId == null
                    ? t("invoiceAdjustments.scope")
                    : data.insuredPrescription
                      ? t("invoiceAdjustments.insuredPrescriptionScope")
                      : t("invoiceAdjustments.prescriptionScope")}
            </p>
          </div>
        </div>

        {(data.originalPrescriptionInvoiceId != null ||
          data.replacementPrescriptionInvoiceId != null) && (
          <div className="flex flex-wrap gap-2 shrink-0">
            {data.originalPrescriptionInvoiceId != null && (
              <Link
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-400 hover:bg-sky-500/20 transition"
                to={`/billing/invoices/${data.originalPrescriptionInvoiceId}`}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {t("invoiceAdjustments.originalPrescriptionInvoice", {
                  id: data.originalPrescriptionInvoiceId,
                })}
              </Link>
            )}
            {data.replacementPrescriptionInvoiceId != null && (
              <Link
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-400 hover:bg-sky-500/20 transition"
                to={`/billing/invoices/${data.replacementPrescriptionInvoiceId}`}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {t("invoiceAdjustments.replacementPrescriptionInvoice", {
                  id: data.replacementPrescriptionInvoiceId,
                })}
              </Link>
            )}
          </div>
        )}
      </div>

      {/* KPI Summary Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-3.5">
          <p className="text-xs font-semibold text-slate-200 tabular-nums">
            {t("invoiceAdjustments.due", "المستحق بعد التسويات")}:{" "}
            <span className="font-mono text-sky-400">
              {data.amountDue} LYD
            </span>
          </p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-3.5">
          <p className="text-xs font-semibold text-slate-200 tabular-nums">
            {t(
              "invoiceAdjustments.credit",
              "رصيد مستحق للمريض — دون افتراض استرداده",
            )}
            :{" "}
            <span className="font-mono text-emerald-400">
              {data.patientCredit} LYD
            </span>
          </p>
        </div>
        {data.insuredPrescription && (
          <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-3.5">
            <p className="text-xs font-semibold text-slate-200 tabular-nums">
              {t("invoiceAdjustments.insurerDue")}:{" "}
              <span className="font-mono text-amber-400">
                {data.effectiveInsuranceShare} LYD
              </span>
            </p>
          </div>
        )}
        {data.insuranceNetCollected != null && (
          <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-3.5">
            <p className="text-xs font-semibold text-slate-200 tabular-nums">
              {t("invoiceAdjustments.insuranceCollected")}{" "}
              <bdi className="font-mono text-emerald-400">
                {data.insuranceNetCollected}
              </bdi>{" "}
              LYD
            </p>
          </div>
        )}
      </div>

      {/* Partial Dispense Quote */}
      {partial && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 space-y-1 text-sm text-amber-200">
          <p className="font-medium">
            {t("invoiceAdjustments.partialQuote", partial)}
          </p>
          <p className="text-xs text-amber-300/90">
            {t("pharmacy.partialClosureReason")}{" "}
            <bdi>{partial.closureReason}</bdi>
          </p>
        </div>
      )}

      {/* Request Form */}
      {canRequest && (data.eligible || insuranceOnly || partial) && (
        <form
          className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end rounded-xl border border-slate-800 bg-slate-950/40 p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (
              selectedCharge &&
              reason.trim().length >= 5 &&
              (!insuranceOnly || validCredit)
            ) {
              mutation.mutate({ type: "request" });
            }
          }}
        >
          {prescriptionId == null && (
            <>
              <label className="md:col-span-4 text-xs font-medium text-slate-300">
                {t("invoiceAdjustments.line", "البند الأصلي")}
                <select
                  required
                  value={chargeId}
                  onChange={(event) => {
                    setChargeId(event.target.value);
                    resetKey();
                  }}
                  className={FIELD_CLS}
                >
                  <option value="">—</option>
                  {data.lines.map((line) => (
                    <option key={line.id} value={line.id}>
                      {line.serviceItem.name} · #{line.id} · {line.totalAmount}
                    </option>
                  ))}
                </select>
              </label>

              <label className="md:col-span-3 text-xs font-medium text-slate-300">
                {t("invoiceAdjustments.amount", "المبلغ الصحيح للبند")}
                <input
                  required
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value);
                    resetKey();
                  }}
                  placeholder="0.000"
                  className={`${FIELD_CLS} font-mono tabular-nums`}
                />
              </label>
            </>
          )}

          {insuranceOnly && (
            <label className="md:col-span-4 text-xs font-medium text-slate-300">
              {t("invoiceAdjustments.correctedInsuranceShare")}
              <input
                required
                inputMode="decimal"
                dir="ltr"
                value={amount}
                onChange={(event) => {
                  setAmount(event.target.value);
                  resetKey();
                }}
                placeholder="0.000"
                className={`${FIELD_CLS} font-mono tabular-nums`}
              />
            </label>
          )}

          <label
            className={`${
              prescriptionId == null
                ? "md:col-span-5"
                : insuranceOnly
                  ? "md:col-span-5"
                  : "md:col-span-8"
            } text-xs font-medium text-slate-300`}
          >
            {t("invoiceAdjustments.reason", "سبب التصحيح")}
            <input
              required
              minLength={5}
              maxLength={1000}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                resetKey();
              }}
              className={FIELD_CLS}
            />
          </label>

          <div
            className={`${
              prescriptionId == null
                ? "md:col-span-12 flex justify-end"
                : insuranceOnly
                  ? "md:col-span-3"
                  : "md:col-span-4"
            }`}
          >
            <button
              type="submit"
              disabled={
                busy ||
                !selectedCharge ||
                (insuranceOnly
                  ? !validCredit
                  : prescriptionId == null && !validAmount) ||
                reason.trim().length < 5
              }
              className="w-full md:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-sky-600 hover:bg-sky-500 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Send className="h-4 w-4" />
              {partial
                ? t("invoiceAdjustments.requestPartialCredit")
                : insuranceOnly
                  ? t("invoiceAdjustments.requestInsuranceCredit")
                  : prescriptionId == null
                    ? t("invoiceAdjustments.request", "إرسال طلب التصحيح")
                    : t("invoiceAdjustments.requestPrescriptionCancellation")}
            </button>
          </div>
        </form>
      )}

      {!data.eligible && !insuranceOnly && !hasPartialClosure && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-300">
          {t(
            "invoiceAdjustments.ineligible",
            "هذه الفاتورة تحتاج مراجعة أصل البنود أو نطاق التسوية قبل طلب التصحيح.",
          )}
        </div>
      )}

      {(canRequest || canApprove) && (
        <label className="block text-xs font-medium text-slate-300">
          {t(
            "invoiceAdjustments.reviewReason",
            "سبب الاعتماد أو الرفض أو الإلغاء",
          )}
          <input
            minLength={5}
            maxLength={1000}
            value={reviewReason}
            onChange={(event) => setReviewReason(event.target.value)}
            className={FIELD_CLS}
          />
        </label>
      )}

      {/* Items List */}
      {!data.items.length ? (
        <div className="rounded-xl border border-dashed border-slate-700 px-4 py-8 text-center text-sm text-slate-400">
          {t("invoiceAdjustments.empty", "لا توجد طلبات تسوية")}
        </div>
      ) : (
        <div className="space-y-3">
          {data.items.map((item) => (
            <article
              key={item.id}
              className="rounded-xl border border-slate-800 bg-slate-950/40 p-4 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-slate-100">
                  #{item.id} ·{" "}
                  {item.insuranceOnly
                    ? t("invoiceAdjustments.insuranceCredit")
                    : t(`invoiceAdjustments.kind.${item.kind}`, item.kind)}{" "}
                  ·{" "}
                  <span
                    className={`inline-flex items-center px-2.5 py-0.5 rounded-lg text-xs font-semibold border ${getStatusBadgeClass(item.status)}`}
                  >
                    {t(`invoiceAdjustments.status.${item.status}`, item.status)}
                  </span>
                </p>

                <p className="text-sm font-mono tabular-nums text-slate-200">
                  {item.previousAmount} → {item.correctedAmount} LYD{" "}
                  {!data.insuredPrescription && `(${item.delta})`}
                </p>
              </div>

              {data.insuredPrescription && (
                <p className="text-xs text-slate-300 font-mono tabular-nums">
                  {t("invoiceAdjustments.patientAdjustment")}{" "}
                  <bdi>{item.delta}</bdi> LYD ·{" "}
                  {t("invoiceAdjustments.insurerAdjustment")}{" "}
                  <bdi>{item.insuranceDelta}</bdi> LYD
                </p>
              )}

              {item.partialDispense && item.snapshot?.closureReason && (
                <p className="text-xs text-amber-300">
                  {t("pharmacy.partialClosureReason")}{" "}
                  <bdi>{item.snapshot.closureReason}</bdi>
                </p>
              )}

              <p className="text-sm text-slate-300">{item.reason}</p>
              {item.reviewReason && (
                <p className="text-xs text-slate-400 border-t border-slate-800 pt-2">
                  {item.reviewReason}
                </p>
              )}
              {item.postingEntryId && (
                <p className="text-xs font-mono text-emerald-400">
                  {t("invoiceAdjustments.entry", "القيد المحاسبي")}: #
                  {item.postingEntryId}
                </p>
              )}

              {item.status === "PENDING" && (
                <div className="flex flex-wrap gap-2.5 pt-2 border-t border-slate-800">
                  {canApprove && user?.id !== item.requestedById && (
                    <>
                      <button
                        type="button"
                        disabled={busy || reviewReason.trim().length < 5}
                        onClick={() => {
                          if (
                            window.confirm(
                              t(
                                "invoiceAdjustments.confirm",
                                "سيتم ترحيل إشعار مالي وقيد محاسبي دون تغيير أصل الفاتورة. هل تؤكد الاعتماد؟",
                              ),
                            )
                          ) {
                            mutation.mutate({ type: "approve", id: item.id });
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-white transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {t("invoiceAdjustments.approve", "اعتماد وترحيل")}
                      </button>
                      <button
                        type="button"
                        disabled={busy || reviewReason.trim().length < 5}
                        onClick={() =>
                          mutation.mutate({ type: "reject", id: item.id })
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-600/15 hover:bg-rose-600/25 px-3.5 py-1.5 text-xs font-semibold text-rose-400 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        {t("invoiceAdjustments.reject", "رفض الطلب")}
                      </button>
                    </>
                  )}
                  {canRequest && user?.id === item.requestedById && (
                    <button
                      type="button"
                      disabled={busy || reviewReason.trim().length < 5}
                      onClick={() =>
                        mutation.mutate({ type: "cancel", id: item.id })
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3.5 py-1.5 text-xs font-semibold text-slate-200 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {t("invoiceAdjustments.cancel", "إلغاء طلبي")}
                    </button>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
