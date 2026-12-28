import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Printer, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { apiClient } from "../api/apiClient";
import { useAuthStore } from "../stores/authStore";

type Refund = {
  id: number;
  paymentId: number;
  adjustmentId: number;
  amount: string;
  method: string;
  status: string;
  requestedById: number;
  reviewedById: number | null;
  assignedExecutorId: number | null;
  reason: string;
  executionReference: string | null;
  executionEvidence: string | null;
  postingEntryId: number | null;
};

type RefundData = {
  items: Refund[];
  payments: { id: number; amount: string; method: string }[];
  credits: { id: number; delta: string }[];
  patientCredit: string;
  reservedAmount: string;
  availableAmount: string;
  refundedAmount: string;
};

type Action = {
  type:
    | "request"
    | "approve"
    | "reject"
    | "cancel"
    | "prepare"
    | "release"
    | "execute";
  id?: number;
};

const FIELD_CLS =
  "mt-1.5 block w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500";

export function InvoiceRefundsPanel({
  invoiceId,
  onChanged,
}: {
  invoiceId: number;
  onChanged?: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const user = useAuthStore((state) => state.user);
  const full =
    !!user?.roles.includes("ADMIN") ||
    !!user?.permissions.includes("ADMIN_FULL_ACCESS");
  const canRequest =
    full || !!user?.permissions.includes("cashier:refunds:request");
  const canApprove =
    full || !!user?.permissions.includes("cashier:refunds:approve");
  const canExecute =
    full || !!user?.permissions.includes("cashier:refunds:execute");

  const [paymentId, setPaymentId] = useState("");
  const [adjustmentId, setAdjustmentId] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [reviewReason, setReviewReason] = useState("");
  const [reference, setReference] = useState("");
  const [proof, setProof] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [confirmedNotPaid, setConfirmedNotPaid] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const executionIds = useRef<Record<number, string>>({});

  const resetRequest = () => setRequestId(crypto.randomUUID());
  const resetExecution = () => {
    executionIds.current = {};
    setConfirmed(false);
  };

  const path = `/billing/invoices/${invoiceId}/refunds`;
  const query = useQuery({
    queryKey: ["invoice-refunds", invoiceId],
    queryFn: async () => (await apiClient.get<RefundData>(path)).data,
  });

  const mutation = useMutation({
    mutationFn: async (action: Action) => {
      if (action.type === "request")
        return apiClient.post(path, {
          paymentId: Number(paymentId),
          adjustmentId: Number(adjustmentId),
          amount,
          reason,
          requestId,
        });
      if (action.type === "prepare")
        return apiClient.post(`${path}/${action.id}/prepare`, {
          requestId: crypto.randomUUID(),
        });
      if (action.type === "release")
        return apiClient.post(`${path}/${action.id}/release`, {
          reason: reviewReason,
          confirmedNotPaid,
        });
      if (action.type === "execute") {
        const id = action.id!;
        executionIds.current[id] ??= crypto.randomUUID();
        return apiClient.post(`${path}/${id}/execute`, {
          reference,
          evidence: proof,
          confirmedPaid: confirmed,
          requestId: executionIds.current[id],
        });
      }
      return apiClient.post(`${path}/${action.id}/${action.type}`, {
        reason: reviewReason,
      });
    },
    onSuccess: async () => {
      resetRequest();
      resetExecution();
      setConfirmedNotPaid(false);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["invoice-refunds", invoiceId] }),
        client.invalidateQueries({
          queryKey: ["invoice-adjustments", invoiceId],
        }),
        client.invalidateQueries({ queryKey: ["cash-control"] }),
        client.invalidateQueries({ queryKey: ["refund-worklist"] }),
      ]);
      onChanged?.();
      toast.success(t("refunds.saved", "تم حفظ إجراء الاسترداد"));
    },
    onError: (error: unknown) => {
      const message = (error as { response?: { data?: { message?: string } } })
        .response?.data?.message;
      toast.error(
        message ||
          t("refunds.failed", "تعذر حفظ الإجراء؛ تحقق من الرصيد والدليل"),
      );
    },
  });

  if (query.isPending)
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6 text-sm text-slate-400">
        {t("refunds.loading", "جارٍ تحميل الاستردادات...")}
      </div>
    );
  if (query.isError || !query.data)
    return (
      <div
        role="alert"
        className="rounded-2xl border border-rose-500/30 bg-rose-950/30 p-5 text-sm text-rose-300 flex items-center justify-between"
      >
        <span>{t("refunds.loadFailed", "تعذر تحميل الاستردادات")}</span>
        <button
          type="button"
          onClick={() => void query.refetch()}
          className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-white cursor-pointer"
        >
          {t("refunds.retry", "إعادة المحاولة")}
        </button>
      </div>
    );

  const data = query.data;
  const busy = mutation.isPending;

  const act = (type: Action["type"], id: number) => {
    if (
      (type === "approve" ||
        type === "prepare" ||
        type === "release" ||
        type === "execute") &&
      !window.confirm(
        t(
          "refunds.confirmAction",
          "تأكيد الإجراء المالي على طلب الاسترداد المحدد؟",
        ),
      )
    )
      return;
    mutation.mutate({ type, id });
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 space-y-5 shadow-sm">
      <div className="flex items-center gap-2.5 border-b border-slate-800 pb-4">
        <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
          <RotateCcw className="w-5 h-5" />
        </div>
        <div>
          <h2 className="text-base font-bold text-slate-100">
            {t("refunds.title", "الاستردادات المرتبطة بالإشعار والإيصال")}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            فاتورة #{invoiceId}
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 px-4 py-2.5 text-xs text-amber-300 leading-relaxed">
        {t(
          "refunds.scope",
          "الموافقة تحجز الرصيد ولا تصرفه. تسجيل التنفيذ يتطلب مرجعًا وإثبات دفع فعلي؛ لا تنفذ هذه الشاشة تحويلًا مصرفيًا أو رد بطاقة آليًا.",
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
          <div className="text-slate-400">
            {t("refunds.credit", "المستحق للمريض")}
          </div>
          <div className="font-mono font-bold text-slate-100 mt-1" dir="ltr">
            {data.patientCredit} LYD
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
          <div className="text-slate-400">
            {t("refunds.reserved", "المحجوز للطلبات")}
          </div>
          <div className="font-mono font-bold text-amber-300 mt-1" dir="ltr">
            {data.reservedAmount} LYD
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
          <div className="text-slate-400">
            {t("refunds.available", "المتاح لطلب جديد")}
          </div>
          <div className="font-mono font-bold text-emerald-400 mt-1" dir="ltr">
            {data.availableAmount} LYD
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
          <div className="text-slate-400">
            {t("refunds.executed", "الاسترداد المثبت")}
          </div>
          <div className="font-mono font-bold text-sky-400 mt-1" dir="ltr">
            {data.refundedAmount} LYD
          </div>
        </div>
      </div>

      {canRequest && data.credits.length > 0 && (
        <form
          className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3 items-end rounded-xl border border-slate-800 bg-slate-950/50 p-4 text-xs"
          onSubmit={(event) => {
            event.preventDefault();
            mutation.mutate({ type: "request" });
          }}
        >
          <label className="text-slate-300 font-semibold">
            {t("refunds.creditNote", "الإشعار الدائن")}
            <select
              required
              value={adjustmentId}
              onChange={(event) => {
                setAdjustmentId(event.target.value);
                resetRequest();
              }}
              className={FIELD_CLS}
            >
              <option value="">—</option>
              {data.credits.map((credit) => (
                <option key={credit.id} value={credit.id}>
                  #{credit.id} · {credit.delta}
                </option>
              ))}
            </select>
          </label>
          <label className="text-slate-300 font-semibold">
            {t("refunds.payment", "إيصال التحصيل الأصلي")}
            <select
              required
              value={paymentId}
              onChange={(event) => {
                setPaymentId(event.target.value);
                resetRequest();
              }}
              className={FIELD_CLS}
            >
              <option value="">—</option>
              {data.payments.map((payment) => (
                <option key={payment.id} value={payment.id}>
                  #{payment.id} · {payment.method} · {payment.amount}
                </option>
              ))}
            </select>
          </label>
          <label className="text-slate-300 font-semibold">
            {t("refunds.amount", "مبلغ الاسترداد")}
            <input
              required
              inputMode="decimal"
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
                resetRequest();
              }}
              dir="ltr"
              className={`${FIELD_CLS} font-mono`}
            />
          </label>
          <label className="text-slate-300 font-semibold">
            {t("refunds.reason", "سبب الاسترداد")}
            <input
              required
              minLength={5}
              maxLength={1000}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                resetRequest();
              }}
              className={FIELD_CLS}
            />
          </label>
          <button
            disabled={
              busy ||
              !paymentId ||
              !adjustmentId ||
              !/^(0|[1-9]\d{0,14})(\.\d{1,3})?$/.test(amount) ||
              Number(amount) <= 0 ||
              reason.trim().length < 5
            }
            className="w-full py-2 px-4 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
          >
            {t("refunds.request", "إرسال طلب استرداد")}
          </button>
        </form>
      )}

      {(canRequest || canApprove) && (
        <label className="block text-xs text-slate-300 font-semibold">
          {t("refunds.reviewReason", "سبب الموافقة أو الرفض أو الإلغاء")}
          <input
            minLength={5}
            maxLength={1000}
            value={reviewReason}
            onChange={(event) => setReviewReason(event.target.value)}
            className={FIELD_CLS}
          />
        </label>
      )}

      {canApprove && (
        <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={confirmedNotPaid}
            onChange={(event) => setConfirmedNotPaid(event.target.checked)}
            className="rounded border-slate-600 bg-slate-950 text-amber-500"
          />
          <span>
            {t(
              "refunds.confirmNotPaid",
              "تحققت من عدم صرف المبلغ؛ يمكن تحرير الحجز بأمان",
            )}
          </span>
        </label>
      )}

      {canExecute && (
        <fieldset className="rounded-xl border border-rose-500/30 bg-rose-950/15 p-4 space-y-3 text-xs">
          <legend className="px-2 text-rose-300 font-bold">
            {t("refunds.proofTitle", "إثبات استرداد تم تنفيذه")}
          </legend>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="block text-slate-300 font-semibold">
              {t("refunds.reference", "مرجع الصرف أو تأكيد البنك")}
              <input
                value={reference}
                maxLength={200}
                onChange={(event) => {
                  setReference(event.target.value);
                  resetExecution();
                }}
                className={FIELD_CLS}
              />
            </label>
            <label className="block text-slate-300 font-semibold">
              {t("refunds.proof", "دليل استلام المستفيد أو تأكيد العملية")}
              <input
                value={proof}
                maxLength={1000}
                onChange={(event) => {
                  setProof(event.target.value);
                  resetExecution();
                }}
                className={FIELD_CLS}
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-slate-200 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              className="rounded border-slate-600 bg-slate-950 text-rose-500"
            />
            <span>
              {t(
                "refunds.confirmPaid",
                "أؤكد دفع المبلغ والتحقق من استلام المستفيد",
              )}
            </span>
          </label>
        </fieldset>
      )}

      {!data.items.length && (
        <p className="text-xs text-slate-400 py-2">
          {t("refunds.empty", "لا توجد طلبات استرداد")}
        </p>
      )}

      <div className="space-y-3">
        {data.items.map((row) => (
          <article
            key={row.id}
            className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-bold text-slate-100">
                #{row.id} · {row.method} · {row.amount} LYD ·{" "}
                {t(`refunds.status.${row.status}`, row.status)}
              </p>
              <p className="text-slate-400">
                {t("refunds.source", "الإشعار / الإيصال")}: #{row.adjustmentId} / #
                {row.paymentId}
              </p>
            </div>
            <p className="text-slate-300">{row.reason}</p>
            {row.executionReference && (
              <p className="text-sky-300">
                {t("refunds.reference", "مرجع الصرف أو تأكيد البنك")}:{" "}
                {row.executionReference} · {t("refunds.entry", "القيد")}: #
                {row.postingEntryId}
              </p>
            )}
            <div className="flex flex-wrap gap-2 pt-1">
              {row.status === "PENDING" &&
                canApprove &&
                row.requestedById !== user?.id && (
                  <>
                    <button
                      type="button"
                      disabled={busy || reviewReason.trim().length < 5}
                      onClick={() => act("approve", row.id)}
                      className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                    >
                      {t("refunds.approve", "اعتماد الطلب")}
                    </button>
                    <button
                      type="button"
                      disabled={busy || reviewReason.trim().length < 5}
                      onClick={() => act("reject", row.id)}
                      className="px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-600 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                    >
                      {t("refunds.reject", "رفض الطلب")}
                    </button>
                  </>
                )}
              {["PENDING", "APPROVED"].includes(row.status) &&
                canRequest &&
                row.requestedById === user?.id && (
                  <button
                    type="button"
                    disabled={busy || reviewReason.trim().length < 5}
                    onClick={() => act("cancel", row.id)}
                    className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    {t("refunds.cancel", "إلغاء طلبي")}
                  </button>
                )}
              {row.status === "APPROVED" &&
                canExecute &&
                row.reviewedById !== user?.id && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => act("prepare", row.id)}
                    className="px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                  >
                    {t("refunds.prepare", "حجز النقد وبدء الصرف")}
                  </button>
                )}
              {row.status === "DISBURSING" &&
                canApprove &&
                row.reviewedById === user?.id && (
                  <button
                    type="button"
                    disabled={
                      busy || !confirmedNotPaid || reviewReason.trim().length < 5
                    }
                    onClick={() => act("release", row.id)}
                    className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                  >
                    {t("refunds.release", "تحرير الحجز بعد التحقق من عدم الصرف")}
                  </button>
                )}
              {row.status === "DISBURSING" &&
                canExecute &&
                row.assignedExecutorId === user?.id && (
                  <button
                    type="button"
                    disabled={
                      busy ||
                      !confirmed ||
                      reference.trim().length < 5 ||
                      proof.trim().length < 5
                    }
                    onClick={() => act("execute", row.id)}
                    className="px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-600 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                  >
                    {t("refunds.execute", "تسجيل استرداد منفذ")}
                  </button>
                )}
              {row.status === "EXECUTED" && (
                <a
                  href={`/invoices/${invoiceId}/refunds/${row.id}/print`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-600/20 hover:bg-teal-600/30 border border-teal-500/30 text-xs font-bold text-teal-300"
                >
                  <Printer className="w-3.5 h-3.5" />
                  {t("refunds.printVoucher", "طباعة سند الاسترداد")}
                </a>
              )}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
