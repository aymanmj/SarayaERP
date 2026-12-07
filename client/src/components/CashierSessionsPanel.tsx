import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert, Vault } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { apiClient } from "../api/apiClient";
import { useAuthStore } from "../stores/authStore";

type Session = {
  id: number;
  cashierId: number;
  cashier: { fullName: string; isActive?: boolean; isDeleted?: boolean };
  countedById?: number | null;
  custodyReference?: string | null;
  countedBy?: { fullName: string } | null;
  closedBy?: { fullName: string } | null;
  status: string;
  openingAmount: string;
  received: string;
  refunded: string;
  handedOver: string;
  expected: string;
  available: string;
  countedAmount: string | null;
  handovers: { id: number; amount: string; status: string; reason: string }[];
};

const SESSION_STATUS_BADGE: Record<string, string> = {
  PENDING: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  OPEN: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  CLOSING: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  CLOSED: "bg-slate-800 text-slate-300 border-slate-700",
  REJECTED: "bg-rose-500/15 text-rose-300 border-rose-500/30",
};

const INPUT_CLS =
  "mt-1.5 block w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500";

export function CashierSessionsPanel({
  onChanged,
}: {
  onChanged?: () => void;
}) {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const client = useQueryClient();
  const full =
    !!user?.roles.includes("ADMIN") ||
    !!user?.permissions.includes("ADMIN_FULL_ACCESS");
  const canManage = full || !!user?.permissions.includes("cashier:manage");
  const canApprove =
    full || !!user?.permissions.includes("cashier:sessions:approve");

  const [amount, setAmount] = useState("0");
  const [reason, setReason] = useState("");
  const [reference, setReference] = useState("");
  const [custodyReference, setCustodyReference] = useState("");
  const [confirmedCustody, setConfirmedCustody] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  const path = "/cashier/cash-control";
  const query = useQuery({
    queryKey: ["cash-control"],
    queryFn: async () => (await apiClient.get<Session[]>(path)).data,
  });

  const mutation = useMutation({
    mutationFn: async (action: {
      type:
        | "request"
        | "approve"
        | "reject"
        | "handover"
        | "approveHandover"
        | "rejectHandover"
        | "custody-count"
        | "reject-count"
        | "count"
        | "close"
        | "withdraw";
      id?: number;
      handoverId?: number;
    }) => {
      if (action.type === "request")
        return apiClient.post(path, { amount, reason, requestId });
      if (action.type === "handover")
        return apiClient.post(`${path}/${action.id}/handovers`, {
          amount,
          reason,
          requestId,
        });
      if (action.type === "approveHandover" || action.type === "rejectHandover")
        return apiClient.post(
          `${path}/${action.id}/handovers/${action.handoverId}/${action.type === "approveHandover" ? "approve" : "reject"}`,
          { reason, reference },
        );
      if (action.type === "custody-count")
        return apiClient.post(`${path}/${action.id}/custody-count`, {
          amount,
          reason,
          reference: custodyReference,
          confirmedCustody,
        });
      return apiClient.post(
        `${path}/${action.id}/${action.type}`,
        action.type === "count" ? { amount, reason } : { reason, reference },
      );
    },
    onSuccess: async () => {
      setConfirmedCustody(false);
      setRequestId(crypto.randomUUID());
      await Promise.all([
        client.invalidateQueries({ queryKey: ["cash-control"] }),
        client.invalidateQueries({ queryKey: ["invoice-refunds"] }),
      ]);
      onChanged?.();
      toast.success(t("cashControl.saved", "تم حفظ إجراء الصندوق"));
    },
    onError: (error: unknown) => {
      const message = (error as { response?: { data?: { message?: string } } })
        .response?.data?.message;
      toast.error(message || t("cashControl.failed", "تعذر حفظ إجراء الصندوق"));
    },
  });

  if (query.isPending)
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6 text-sm text-slate-400">
        {t("cashControl.loading", "جارٍ تحميل جلسات الصندوق...")}
      </div>
    );
  if (query.isError || !query.data)
    return (
      <div
        role="alert"
        className="rounded-2xl border border-rose-500/30 bg-rose-950/30 p-5 text-sm text-rose-300 flex items-center justify-between"
      >
        <span>{t("cashControl.loadFailed", "تعذر تحميل جلسات الصندوق")}</span>
        <button
          type="button"
          onClick={() => void query.refetch()}
          className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-white cursor-pointer"
        >
          {t("cashControl.retry", "إعادة المحاولة")}
        </button>
      </div>
    );

  const rows = query.data;
  const busy = mutation.isPending;
  const validReason = reason.trim().length >= 5;
  const ownActive = rows.some(
    (row) =>
      row.cashierId === user?.id &&
      ["PENDING", "OPEN", "CLOSING"].includes(row.status),
  );

  const act = (
    type:
      | "approve"
      | "reject"
      | "handover"
      | "approveHandover"
      | "rejectHandover"
      | "custody-count"
      | "reject-count"
      | "count"
      | "close"
      | "withdraw",
    id: number,
    handoverId?: number,
  ) => {
    if (
      [
        "approve",
        "approveHandover",
        "count",
        "custody-count",
        "reject-count",
        "close",
      ].includes(type) &&
      !window.confirm(
        t("cashControl.confirm", "تأكيد الإجراء على جلسة الصندوق المحددة؟"),
      )
    )
      return;
    mutation.mutate({ type, id, handoverId });
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 space-y-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-sky-500/10 border border-sky-500/20 flex items-center justify-center text-sky-400">
            <Vault className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-100">
              {t("cashControl.title", "جلسة الصندوق والعد الفعلي")}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              إدارة العهدة الافتتاحية وتسليم الخزينة والإقفال المحاسبي المعتمد.
            </p>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-sky-500/20 bg-sky-950/20 px-4 py-2.5 text-xs text-slate-300 leading-relaxed">
        {t(
          "cashControl.formula",
          "المتوقع = الرصيد الافتتاحي المعتمد + التحصيل النقدي − الاسترداد النقدي − تسليم الخزينة. العد الفعلي والإقفال يعتمدهما موظف آخر.",
        )}
      </div>

      {(canManage || canApprove) && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <label className="text-slate-300 font-semibold">
            {t("cashControl.amount", "مبلغ الإجراء أو النقد المعدود")}
            <input
              inputMode="decimal"
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
                setRequestId(crypto.randomUUID());
              }}
              dir="ltr"
              className={`${INPUT_CLS} font-mono font-bold text-emerald-300`}
            />
          </label>
          <label className="text-slate-300 font-semibold">
            {t("cashControl.reason", "السبب أو دليل العد")}
            <input
              value={reason}
              maxLength={1000}
              placeholder="ملاحظة موثقة (5 أحرف على الأقل)..."
              onChange={(event) => {
                setReason(event.target.value);
                setRequestId(crypto.randomUUID());
              }}
              className={INPUT_CLS}
            />
          </label>
          {canApprove && (
            <label className="text-slate-300 font-semibold">
              {t(
                "cashControl.reference",
                "مرجع تمويل العهدة أو استلام الخزينة",
              )}
              <input
                value={reference}
                maxLength={200}
                placeholder="رقم إيصال أو محضر التسليم..."
                onChange={(event) => setReference(event.target.value)}
                className={INPUT_CLS}
              />
            </label>
          )}
        </div>
      )}

      {canApprove && (
        <fieldset className="rounded-xl border border-amber-500/30 bg-amber-950/15 p-4 space-y-3 text-xs">
          <legend className="px-2 text-amber-300 font-bold inline-flex items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>
              {t("cashControl.custodyTitle", "الجرد الاستثنائي لصندوق موظف معطل")}
            </span>
          </legend>
          <p className="text-slate-300 leading-relaxed">
            {t(
              "cashControl.custodyPolicy",
              "مشرف يسجل الجرد الفعلي ومحضر التسلم، ومشرف آخر يراجع العد ويعتمد الإقفال. تبقى حجوزات الصرف المعلقة واجبة الحسم قبل الجرد.",
            )}
          </p>
          <label className="block text-slate-300 font-semibold">
            {t("cashControl.custodyReference", "مرجع محضر تسلم العهدة")}
            <input
              className={INPUT_CLS}
              maxLength={200}
              value={custodyReference}
              onChange={(event) => {
                setCustodyReference(event.target.value);
                setConfirmedCustody(false);
              }}
            />
          </label>
          <label className="flex items-center gap-2 text-slate-200 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={confirmedCustody}
              onChange={(event) => setConfirmedCustody(event.target.checked)}
              className="rounded border-slate-600 bg-slate-950 text-amber-500"
            />
            <span>
              {t(
                "cashControl.confirmCustody",
                "أؤكد جرد النقد فعليًا وتسلم العهدة وفق المحضر",
              )}
            </span>
          </label>
        </fieldset>
      )}

      {canManage && !ownActive && (
        <button
          type="button"
          disabled={
            busy ||
            !validReason ||
            !/^(0|[1-9]\d{0,14})(\.\d{1,3})?$/.test(amount)
          }
          onClick={() => mutation.mutate({ type: "request" })}
          className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
        >
          {t("cashControl.request", "طلب فتح جلسة ورصيد افتتاحي")}
        </button>
      )}

      {!rows.length && (
        <p className="text-xs text-slate-400 py-2">
          {t("cashControl.empty", "لا توجد جلسات صندوق")}
        </p>
      )}

      <div className="space-y-3">
        {rows.map((row) => {
          const badgeCls =
            SESSION_STATUS_BADGE[row.status] ??
            "bg-slate-800 text-slate-300 border-slate-700";
          return (
            <article
              key={row.id}
              className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                <p className="font-bold text-slate-100">
                  #{row.id} · {row.cashier.fullName} ·{" "}
                  <span
                    className={`inline-block px-2 py-0.5 rounded-full border text-[10px] ${badgeCls}`}
                  >
                    {t(`cashControl.status.${row.status}`, row.status)}
                  </span>
                </p>
                {row.closedBy && (
                  <p className="text-slate-400">
                    {t("cashControl.closer", "اعتمد الإقفال")}:{" "}
                    {row.closedBy.fullName}
                  </p>
                )}
              </div>

              <p className="text-slate-300 font-mono" dir="ltr">
                {t("cashControl.opening", "الافتتاحي")}: {row.openingAmount} ·{" "}
                {t("cashControl.received", "التحصيل")}: {row.received} ·{" "}
                {t("cashControl.refunded", "الاسترداد")}: {row.refunded} ·{" "}
                {t("cashControl.handedOver", "تسليم الخزينة")}: {row.handedOver}
              </p>

              <p className="text-emerald-300 font-bold">
                {t("cashControl.expected", "النقد المتوقع")}: {row.expected} LYD ·{" "}
                {t("cashControl.available", "المتاح بعد حجوزات التسليم")}:{" "}
                {row.available} LYD
              </p>

              {row.countedAmount !== null && (
                <p className="text-sky-300 font-semibold">
                  {t("cashControl.counted", "النقد المعدود")}: {row.countedAmount}{" "}
                  LYD
                </p>
              )}

              {row.countedById && (
                <p className="text-slate-400">
                  {t("cashControl.counter", "سجل الجرد")}:{" "}
                  {row.countedBy?.fullName ?? `#${row.countedById}`}
                </p>
              )}

              {row.custodyReference && (
                <p className="text-amber-300">
                  {t("cashControl.custodyReference", "مرجع محضر تسلم العهدة")}:{" "}
                  {row.custodyReference}
                </p>
              )}

              <div className="flex flex-wrap gap-2">
                {row.status === "PENDING" &&
                  canApprove &&
                  row.cashierId !== user?.id && (
                    <>
                      <button
                        type="button"
                        disabled={
                          busy || !validReason || reference.trim().length < 5
                        }
                        onClick={() => act("approve", row.id)}
                        className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                      >
                        {t(
                          "cashControl.approveOpening",
                          "اعتماد العهدة وفتح الجلسة",
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={
                          busy || !validReason || reference.trim().length < 5
                        }
                        onClick={() => act("reject", row.id)}
                        className="px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-600 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                      >
                        {t("cashControl.reject", "رفض الطلب")}
                      </button>
                    </>
                  )}
                {row.status === "OPEN" &&
                  canManage &&
                  row.cashierId === user?.id && (
                    <>
                      <button
                        type="button"
                        disabled={busy || !validReason || Number(amount) <= 0}
                        onClick={() => act("handover", row.id)}
                        className="px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                      >
                        {t("cashControl.handover", "طلب تأكيد تسليم للخزينة")}
                      </button>
                      <button
                        type="button"
                        disabled={
                          busy ||
                          !validReason ||
                          !/^(0|[1-9]\d{0,14})(\.\d{1,3})?$/.test(amount)
                        }
                        onClick={() => act("count", row.id)}
                        className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                      >
                        {t("cashControl.count", "تثبيت العد وإيقاف الحركات")}
                      </button>
                    </>
                  )}
                {row.status === "OPEN" &&
                  canApprove &&
                  row.cashierId !== user?.id &&
                  (row.cashier.isActive === false ||
                    row.cashier.isDeleted === true) && (
                    <button
                      type="button"
                      disabled={
                        busy ||
                        !validReason ||
                        custodyReference.trim().length < 5 ||
                        !confirmedCustody ||
                        !/^(0|[1-9]\d{0,14})(\.\d{1,3})?$/.test(amount)
                      }
                      onClick={() => act("custody-count", row.id)}
                      className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                    >
                      {t(
                        "cashControl.custodyCount",
                        "تثبيت الجرد الاستثنائي ومحضر التسلم",
                      )}
                    </button>
                  )}
                {["PENDING", "CLOSING"].includes(row.status) &&
                  ((canManage &&
                    row.cashierId === user?.id &&
                    !row.custodyReference) ||
                    (canApprove &&
                      row.status === "CLOSING" &&
                      !!row.custodyReference &&
                      row.countedById === user?.id)) && (
                    <button
                      type="button"
                      disabled={busy || !validReason}
                      onClick={() => act("withdraw", row.id)}
                      className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 cursor-pointer disabled:opacity-50"
                    >
                      {t("cashControl.withdraw", "سحب طلبي للمراجعة")}
                    </button>
                  )}
                {row.status === "CLOSING" &&
                  canApprove &&
                  row.cashierId !== user?.id &&
                  row.countedById !== user?.id && (
                    <>
                      <button
                        type="button"
                        disabled={busy || !validReason}
                        onClick={() => act("close", row.id)}
                        className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                      >
                        {t("cashControl.close", "اعتماد العد وإقفال الجلسة")}
                      </button>
                      <button
                        type="button"
                        disabled={busy || !validReason}
                        onClick={() => act("reject-count", row.id)}
                        className="px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-600 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                      >
                        {t("cashControl.rejectCount", "رفض العد وإعادته للجرد")}
                      </button>
                    </>
                  )}
              </div>

              {row.handovers.map((handover) => (
                <div
                  key={handover.id}
                  className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 space-y-2"
                >
                  <p className="font-semibold text-slate-200">
                    {t("cashControl.handoverRecord", "سجل تسليم")}: #{handover.id} ·{" "}
                    {handover.amount} LYD ·{" "}
                    {t(
                      `cashControl.handoverStatus.${handover.status}`,
                      handover.status,
                    )}
                  </p>
                  <p className="text-slate-400">{handover.reason}</p>
                  {handover.status === "PENDING" &&
                    canApprove &&
                    row.cashierId !== user?.id && (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={
                            busy || !validReason || reference.trim().length < 5
                          }
                          onClick={() =>
                            act("approveHandover", row.id, handover.id)
                          }
                          className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                        >
                          {t("cashControl.acknowledge", "تأكيد استلام الخزينة")}
                        </button>
                        <button
                          type="button"
                          disabled={
                            busy || !validReason || reference.trim().length < 5
                          }
                          onClick={() =>
                            act("rejectHandover", row.id, handover.id)
                          }
                          className="px-3 py-1.5 rounded-xl bg-rose-700 hover:bg-rose-600 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                        >
                          {t("cashControl.reject", "رفض الطلب")}
                        </button>
                      </div>
                    )}
                </div>
              ))}
            </article>
          );
        })}
      </div>
    </section>
  );
}
