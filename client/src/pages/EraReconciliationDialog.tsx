import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { apiClient } from "../api/apiClient";
import { useIdempotentPost } from "../hooks/useIdempotentPost";
import { useAuth } from "../hooks/useAuth";
import { Money } from "../utils/money";

type EraLineItem = {
  id: number;
  claimId: number | null;
  receiptId: number | null;
  claimNumber: string;
  billedAmount: string | number;
  paidAmount: string | number;
  adjustmentAmount?: string | number | null;
  adjustmentCode?: string | null;
  denialCode?: string | null;
  denialReason?: string | null;
  status: "MATCHED" | "UNDERPAID" | "DENIED" | "UNMATCHED";
};

type EraTransaction = {
  supplementDelivery?: {
    total: number;
    status: "AWAITING_MATCH" | "PENDING" | "STALLED" | "DELIVERED";
    head: null | {
      id: string;
      action: "MATCHED" | "REVERSED" | "REFUNDED";
      amount: string;
      attempts: number;
      nextAttemptAt: string;
      sequence: number;
      blocked: number;
    };
  };
  rawPayload?: {
    source?: string;
    appealNumber?: string;
    originalDisbursementNumber?: string;
  };
  id: number;
  eraNumber: string;
  insuranceProvider?: { id: number; name: string; code: string };
  totalPaid: string | number;
  totalClaims: number;
  bankReference: string | null;
  checkNumber?: string | null;
  paymentDate?: string | null;
  notes?: string | null;
  status: "RECEIVED" | "PROCESSING" | "RECONCILED" | "DISCREPANCY";
  lineItems: EraLineItem[];
};

const field = "mt-1 w-full rounded border border-slate-700 bg-slate-950 p-2";
const button = "rounded bg-sky-700 px-3 py-2 disabled:opacity-50";

function EraCard({
  era,
  busy,
  onRun,
}: {
  era: EraTransaction;
  busy: boolean;
  onRun: (action: () => Promise<unknown>, onSuccess: () => void, successKey?: string) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const { hasPermission } = useAuth();
  const delivery = era.supplementDelivery;
  const head = delivery?.head;
  const [retryApproval, setRetryApproval] = useState("");
  const retryKey = head ? head.id + "|" + head.nextAttemptAt : "";
  const url = `/rcm/claims/era/${era.id}/post`;
  const postHook = useIdempotentPost(url);
  const [bankRefDraft, setBankRefDraft] = useState<string | null>(null);
  const bankReference = bankRefDraft ?? era.bankReference ?? "";
  const [confirmed, setConfirmed] = useState(false);

  const isNchicSettled = Boolean(
    era.bankReference &&
      (era.notes?.includes("[NCHIC-STL:") ||
        era.checkNumber?.startsWith("STL-LY-")),
  );

  const hasUnmatched = era.lineItems.some(
    (line) => !line.claimId || line.status === "UNMATCHED",
  );
  const canPost =
    era.status !== "RECONCILED" &&
    !hasUnmatched &&
    era.lineItems.length > 0 &&
    bankReference.trim().length >= 5 &&
    confirmed;

  return (
    <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-950/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-bold text-slate-100">
            {t("insuranceClaims.era.eraNumber")}: <bdi>{era.eraNumber}</bdi>
          </h3>
          <p className="text-xs text-slate-400">
            {era.insuranceProvider?.name ?? "-"} ·{" "}
            {t("insuranceClaims.era.totalPaid")}:{" "}
            <bdi>{Money.toFixed(era.totalPaid)}</bdi> ·{" "}
            {t("insuranceClaims.era.lineCount")}: <bdi>{era.totalClaims}</bdi>
          </p>
        </div>
        <span className="rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-xs font-bold">
          {t(`insuranceClaims.era.${era.status}`)}
        </span>
      </div>

      <ul className="space-y-1 text-xs">
        {era.lineItems.map((line) => (
          <li
            key={line.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/60 px-3 py-2"
          >
            <div>
              <bdi className="font-mono font-bold text-slate-200">
                {line.claimNumber}
              </bdi>{" "}
              · {t(`insuranceClaims.era.${line.status}`)}
              {line.adjustmentCode && ` (${line.adjustmentCode})`}
              {line.denialCode && ` (${line.denialCode})`}
            </div>
            <div className="flex items-center gap-3">
              <span>
                <bdi>{Money.toFixed(line.paidAmount)}</bdi> /{" "}
                <bdi>{Money.toFixed(line.billedAmount)}</bdi>
              </span>
              {line.receiptId != null && (
                <span className="text-emerald-300">
                  {t("insuranceClaims.era.receipt")} <bdi>#{line.receiptId}</bdi>
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>

      {isNchicSettled && (
        <div
          role="status"
          className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200"
        >
          <p className="font-semibold">
            {t(
              "insuranceClaims.era.nchicSettledBanner",
              "تمت التسوية البنكية عبر المنصة الوطنية (NCHIC) وتعبئة مرجع التحويل آليًا.",
            )}
          </p>
          <p className="mt-0.5 text-[11px] text-emerald-300">
            {era.checkNumber && (
              <>
                {t("insuranceClaims.era.disbursementNumber", "رقم الصرف")}:{" "}
                <bdi className="font-mono">{era.checkNumber}</bdi> ·{" "}
              </>
            )}
            {t("insuranceClaims.era.bankReference", "مرجع التحويل البنكي")}:{" "}
            <bdi className="font-mono">{era.bankReference}</bdi>
          </p>
        </div>
      )}

      {era.bankReference && era.status === "RECONCILED" && (
        <p className="text-xs text-emerald-300">
          {t("insuranceClaims.era.bankReference")}:{" "}
          <bdi>{era.bankReference}</bdi>
        </p>
      )}

      {era.status !== "RECONCILED" && hasUnmatched && (
        <p className="text-xs text-amber-300" role="alert">
          {t("insuranceClaims.era.unmatchedWarning")}
        </p>
      )}

      {era.rawPayload?.source === "NCHIC_SUPPLEMENT" && (
        <div role="status" className="rounded-lg border border-sky-800 bg-sky-950/40 p-3 text-xs text-sky-200">
          <p>{t("insuranceClaims.nchicAppeal.supplement", "طعن تكميلي بعد التحصيل")} · <bdi>{era.rawPayload.appealNumber}</bdi></p>
          <p><bdi>{era.rawPayload.originalDisbursementNumber}</bdi> · <bdi>{era.bankReference}</bdi> · <bdi>ERA #{era.id}</bdi></p>
          {era.status !== "RECONCILED" && <p>{t("insuranceClaims.nchicAppeal.matchSupplement", "ابدأ بالحركة الدائنة التي تحمل مرجع الحوالة ثم اختر بقية الحركات من الحساب نفسه. يلزم اعتماد مستقل عن مقدّم الطعن ومستوردي الحركات.")}</p>}
        </div>
      )}
      {delivery && (
        <div className={delivery.status === "STALLED" ? "rounded-lg border border-amber-700 p-3 text-amber-200" : "text-slate-300"}>
          <p className="text-sm font-medium">{t("insuranceClaims.supplementDelivery." + delivery.status)}</p>
          {head && <div className="mt-1 space-y-2 text-xs">
            <p>#{head.sequence} · {t("insuranceClaims.supplementDelivery." + head.action)} · <bdi>{Money.toFixed(head.amount)} LYD</bdi></p>
            <p>{t("insuranceClaims.supplementDelivery.attempts")} {head.attempts} · {t("insuranceClaims.supplementDelivery.blocked")} {head.blocked}</p>
            {delivery.status === "PENDING" && head.attempts > 0 && <p>
              {t("insuranceClaims.supplementDelivery.eligible")} <time dateTime={head.nextAttemptAt}>
                {new Date(head.nextAttemptAt).toLocaleString(i18n.language)}
              </time>
            </p>}
            <p>{t("insuranceClaims.supplementDelivery.reference")} <bdi className="break-all">{head.id}</bdi></p>
            {delivery.status === "STALLED" && hasPermission("insurance:manage") && <>
              <label className="flex gap-2">
                <input type="checkbox" checked={retryApproval === retryKey} disabled={busy}
                  onChange={event => setRetryApproval(event.target.checked ? retryKey : "")} />
                {t("insuranceClaims.supplementDelivery.confirm")}
              </label>
              <button type="button" className={button} disabled={busy || retryApproval !== retryKey}
                onClick={() => void onRun(
                  () => apiClient.post(`/rcm/claims/era/${era.id}/supplement-results/${head.id}/retry`, {
                    expectedNextAttemptAt: head.nextAttemptAt, confirmed: true,
                  }),
                  () => setRetryApproval(""),
                  "insuranceClaims.supplementDelivery.queued",
                )}>{t("insuranceClaims.supplementDelivery.retry")}</button>
            </>}
          </div>}
        </div>
      )}
      {era.rawPayload?.source !== "NCHIC_SUPPLEMENT" && era.status !== "RECONCILED" && !hasUnmatched && (
        <form
          className="space-y-2 border-t border-slate-800 pt-3 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canPost || postHook.pending) return;
            void onRun(
              () =>
                postHook.submit(url, {
                  bankReference: bankReference.trim(),
                  confirmed,
                }),
              () => setConfirmed(false),
            );
          }}
        >
          <fieldset
            disabled={busy || !!postHook.pending}
            className="space-y-2"
          >
            <label className="block">
              {t("insuranceClaims.era.bankReference")}
              <input
                className={field}
                dir="ltr"
                required
                minLength={5}
                maxLength={200}
                value={bankReference}
                onChange={(event) => setBankRefDraft(event.target.value)}
              />
            </label>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              {t("insuranceClaims.era.confirmed")}
            </label>
            <button className={button} disabled={!canPost}>
              {t("insuranceClaims.era.postBtn")}
            </button>
          </fieldset>
          {postHook.pending && (
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() =>
                void onRun(postHook.retry, () => setConfirmed(false))
              }
            >
              {t("insuranceClaims.era.retry")}
            </button>
          )}
        </form>
      )}
    </section>
  );
}

export function EraReconciliationDialog({
  providerId,
  onClose,
  onChange,
}: {
  providerId?: number;
  onClose: () => void;
  onChange: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [revision, setRevision] = useState(0);
  const [stalledOnly, setStalledOnly] = useState(false);
  const [eras, setEras] = useState<EraTransaction[]>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const queryParams = providerId ? { providerId: String(providerId) } : undefined;

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    setFailed(false);
    setEras(undefined);
    const abort = new AbortController();
    apiClient
      .get<EraTransaction[]>("/rcm/claims/era", {
        params: queryParams,
        signal: abort.signal,
      })
      .then(({ data }) => setEras(Array.isArray(data) ? data : []))
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => abort.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId, revision]);

  const handleRun = async (
    action: () => Promise<unknown>,
    onSuccess: () => void,
    successKey = "insuranceClaims.era.saved",
  ) => {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await action();
    } catch (error) {
      const message = (
        error as { response?: { data?: { message?: unknown } } }
      ).response?.data?.message;
      const text =
        typeof message === "string"
          ? message
          : Array.isArray(message)
            ? message.map(String).join("، ")
            : t("preAuth.toast.updateFailed");
      setFeedback({ kind: "error", text });
      toast.error(text);
      setBusy(false);
      return;
    }
    onSuccess();
    const successText = t(successKey);
    setFeedback({ kind: "success", text: successText });
    toast.success(successText);
    try {
      const { data } = await apiClient.get<EraTransaction[]>("/rcm/claims/era", {
        params: queryParams,
      });
      setEras(Array.isArray(data) ? data : []);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
      await onChange();
    }
  };

  const stalled = eras?.filter(era => era.supplementDelivery?.status === "STALLED") ?? [];
  const visible = stalledOnly && eras ? stalled : eras;

  return (
    <dialog
      ref={dialog}
      dir={i18n.dir()}
      aria-labelledby="era-reconciliation-title"
      className="m-auto max-h-[85vh] w-[min(94vw,52rem)] space-y-4 overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-5 text-slate-100 backdrop:bg-slate-950/80"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header className="flex items-center justify-between gap-3">
        <h2 id="era-reconciliation-title" className="text-lg font-bold">
          {t("insuranceClaims.era.title")}
        </h2>
        <button type="button" disabled={busy} onClick={onClose}>
          {t("common.close")}
        </button>
      </header>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <button type="button" className={button} disabled={busy || (!eras && !failed)}
          onClick={() => { setFeedback(null); setRevision(current => current + 1); }}>
          {t("insuranceClaims.supplementDelivery.refresh")}
        </button>
        {(stalledOnly || stalled.length > 0) && <label className="flex gap-2 text-amber-200">
          <input type="checkbox" checked={stalledOnly} onChange={event => setStalledOnly(event.target.checked)} />
          {t("insuranceClaims.supplementDelivery.filter")} ({stalled.length})
        </label>}
      </div>
      {feedback && (
        <div
          role={feedback.kind === "error" ? "alert" : "status"}
          className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-medium ${
            feedback.kind === "error"
              ? "border-rose-500/50 bg-rose-950/60 text-rose-200"
              : "border-emerald-500/50 bg-emerald-950/60 text-emerald-200"
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label={t("common.close")}
            className="rounded px-1.5 py-0.5 text-[11px] opacity-80 hover:opacity-100"
          >
            ✕
          </button>
        </div>
      )}
      {failed ? (
        <p role="alert">{t("insuranceClaims.toast.loadFailed")}</p>
      ) : visible ? (
        visible.length === 0 ? (
          <p className="text-sm text-slate-400">
            {t(stalledOnly ? "insuranceClaims.supplementDelivery.empty" : "insuranceClaims.era.empty")}
          </p>
        ) : (
          <div className="space-y-4">
            {visible.map((era) => (
              <EraCard key={era.id} era={era} busy={busy} onRun={handleRun} />
            ))}
          </div>
        )
      ) : (
        <p role="status">{t("common.loading")}</p>
      )}
    </dialog>
  );
}
