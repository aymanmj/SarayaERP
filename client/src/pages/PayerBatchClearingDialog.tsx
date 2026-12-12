import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { apiClient } from "../api/apiClient";
import { useIdempotentPost } from "../hooks/useIdempotentPost";
import { useAuth } from "../hooks/useAuth";
import { Money } from "../utils/money";

const MONEY_RE = /^(0|[1-9]\d{0,14})(\.\d{1,3})?$/;
const RATE_RE = /^0(\.\d{1,4})?$|^1(\.0{1,4})?$/;

type BatchClaim = {
  id: number;
  claimNumber: string;
  status: string;
  claimedAmount: string | number;
  denialCode?: string | null;
};

type GatewayFeeSummary = {
  id: number;
  b2bInvoiceNumber: string;
  totalFeeAmount: string | number;
  flatFeeTotal: string | number;
  percentageFeeTotal: string | number;
  status: "ACCRUED" | "SETTLED";
  settlementBankReference?: string | null;
};

type OperatorOperationKind = "VOID" | "OFFSET" | "REVERSE" | "REVERSE_OFFSET";
type OffsetMember = {
  noteId: number;
  note: { batchId: number; reference: string; amount: string; kind: OperatorNote["kind"] };
};
type OperatorOperation = {
  id: number;
  kind: OperatorOperationKind;
  counterpartId: number | null;
  members?: OffsetMember[];
  sourceOperation?: { id: number; members: OffsetMember[] } | null;
  reason: string;
  evidenceRef: string;
  requestedById: number;
};

type OperatorNote = {
  id: number;
  reviewId: number;
  kind: "DEBIT_NOTE" | "CREDIT_NOTE";
  reference: string;
  bankReference: string | null;
  amount: string;
  recordedById: number;
  postingEntryId: number | null;
  resolution?: OperatorOperationKind | null;
  resolutionOperation?: { id: number; postingEntryId: number | null; bankLineId: number | null; reason: string; evidenceRef: string; members?: OffsetMember[] };
  offsetReversalId?: number | null;
  offsetReversal?: { id: number; postingEntryId: number; reason: string; evidenceRef: string } | null;
  operations?: OperatorOperation[];
  bankLine?: { id: number } | null;
};

type Correction = {
  id: number; correctionNumber: string; reason: string; evidenceRef: string;
  revision: number;
  reviews?: { id?: number; action: string; reversalEntryId?: number; replacementEntryId?: number; resultDelivery?: { deliveredAt?: string; attempts: number; nextAttemptAt: string; retryRequired: boolean } }[];
  originalGross: string; originalFee: string; originalNet: string;
  grossAmount: string; feeAmount: string; netAmount: string;
};

type ClaimBatchItem = {
  id: number;
  batchNumber: string;
  clearingChannel: string;
  status: "OPEN" | "SUBMITTED" | "CLOSED";
  totalClaims: number;
  totalAmount: string | number;
  approvedAmount?: string | number | null;
  rejectedClaimsCount?: number;
  provider?: { id: number; name: string; code: string };
  eraTransaction?: {
    id: number;
    eraNumber: string;
    bankReference?: string | null;
    checkNumber?: string | null;
    status: string;
    totalPaid: string | number;
  } | null;
  gatewayFeeEntry?: GatewayFeeSummary | null;
  nationalSettlement?: {
    status: "PENDING_ERA" | "LINKED" | "DISCREPANCY";
    bankReference: string;
    grossAmount: string;
    feeAmount: string;
    netAmount: string;
    disbursementNumber?: string;
    corrections?: Correction[];
    operatorFeeNotes?: OperatorNote[];
    reviews?: { id: number; correctionId?: number | null; actorId: number; action: "ESCALATE" | "RETURN" | "LINK_REFERENCE" | "APPLY_CORRECTION" | "POST_CLOSING"; note: string }[];
  } | null;
  claims: BatchClaim[];
};

type ClearingBank = {
  id: number;
  bankName: string;
  accountNumber: string;
  ledgerCode: string;
};

type BankStatementLineItem = {
  bankAccountId: number;
  id: number;
  bankName: string;
  accountNumber: string;
  bankReference: string;
  direction: "CREDIT" | "DEBIT";
  amount: string | number;
  status: "UNMATCHED" | "MATCHED";
  matchedEra?: { id: number; eraNumber: string } | null;
  matchedFeeEntry?: { id: number; b2bInvoiceNumber: string } | null;
  matchedOperatorNote?: Pick<OperatorNote, "id" | "reference" | "kind"> | null;
  matchedRefunds?: { id: number; receiptId: number; amount: string }[];
};

type ClearinghouseConnectorStatus = {
  configured: boolean;
  baseUrl: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  hasHmacSecret: boolean;
  mtlsSubjectDn: string | null;
  webhookPath: string;
};

type RefundCandidate = {
  id: number;
  receiptId: number;
  claimNumber: string;
  providerId: number;
  providerName: string;
  amount: string;
  reason: string;
};

function RefundAllocation({ line, busy, onRun }: {
  line: BankStatementLineItem;
  busy: boolean;
  onRun: (action: () => Promise<unknown>, message: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { hasPermission } = useAuth();
  const base = `/insurance/refund-debits/${line.id}`;
  const post = useIdempotentPost(base);
  const [rows, setRows] = useState<RefundCandidate[]>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ids, setIds] = useState<number[]>([]);
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  if (!hasPermission("insurance:manage")) return null;

  async function load() {
    setFailed(false);
    setLoading(true);
    setRows(undefined);
    setIds([]);
    setConfirmed(false);
    setNote("");
    try {
      const response = await apiClient.get<RefundCandidate[]>(base + "/candidates");
      setRows(response.data);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  const selected = rows?.filter(row => ids.includes(row.id)) ?? [];
  const sum = Money.sumDecimal(...selected.map(row => row.amount));
  const remaining = Money.decimal(line.amount).minus(sum);
  const valid = selected.length >= 2 && selected.length <= 50 &&
    remaining.isZero() && note.trim().length >= 5 && confirmed;
  const locked = busy || post.busy || !!post.pending;
  return (
    <section className="space-y-2 rounded border border-slate-700 p-2">
      <button type="button" disabled={loading || locked} onClick={() => void load()}
        className="font-semibold text-sky-300 underline disabled:opacity-50">
        {t(rows ? "insuranceClaims.refund.refresh" : "insuranceClaims.refund.distribute")}
      </button>
      {failed && <p role="alert">{t("insuranceClaims.toast.loadFailed")}</p>}
      {rows?.length === 0 && <p>{t("insuranceClaims.refund.noCandidates")}</p>}
      {!!rows?.length && <>
        <p>{t("insuranceClaims.refund.rules")}</p>
        <div className="max-h-60 space-y-1 overflow-y-auto">
          {rows.map(row => {
            const checked = ids.includes(row.id);
            const incompatible = !checked && (ids.length >= 50 ||
              selected.some(s => s.providerId !== row.providerId || s.receiptId === row.receiptId));
            return (
              <label key={row.id} className="flex items-start gap-2 rounded bg-slate-900 p-2">
                <input type="checkbox" checked={checked} disabled={locked || incompatible}
                  onChange={() => {
                    setConfirmed(false);
                    setIds(checked ? ids.filter(id => id !== row.id) : [...ids, row.id]);
                  }} />
                <span className="flex-1">
                  <bdi>{row.providerName}</bdi> · <bdi>{row.claimNumber}</bdi> · {t("insuranceClaims.refund.receipt")} <bdi>#{row.receiptId}</bdi>
                  <span className="block text-slate-300"><bdi>#{row.id}</bdi> · {row.reason}</span>
                </span>
                <bdi>{Money.toFixed(row.amount)}</bdi>
              </label>
            );
          })}
        </div>
        <p aria-live="polite" className={remaining.isZero() ? "text-emerald-300" : "text-amber-300"}>
          {t("insuranceClaims.refund.selectedTotal")} <bdi>{Money.toFixed(sum)}</bdi>
          {" · "}{t("insuranceClaims.refund.remaining")} <bdi>{Money.toFixed(remaining)} LYD</bdi>
        </p>
        <label className="block">{t("insuranceClaims.refund.reviewNote")}
          <textarea value={note} maxLength={1000} disabled={locked}
            onChange={e => { setNote(e.target.value); setConfirmed(false); }}
            className="block w-full rounded bg-slate-900 p-2" />
        </label>
        <label className="flex gap-2">
          <input type="checkbox" checked={confirmed} disabled={locked || !remaining.isZero() || selected.length < 2}
            onChange={e => setConfirmed(e.target.checked)} />
          {t("insuranceClaims.refund.confirmSplit")}
        </label>
        <button type="button" className="rounded bg-emerald-700 px-3 py-2 font-semibold disabled:opacity-50"
          disabled={busy || post.busy || (!valid && !post.pending)}
          onClick={() => void onRun(() => post.submit(base + "/allocate", {
            refundIds: ids, note: note.trim(), confirmed,
          }), t("insuranceClaims.refund.saved"))}>
          {t(post.pending ? "insuranceClaims.refund.retry" : "insuranceClaims.refund.postSplit")}
        </button>
      </>}
    </section>
  );
}

function BankLineCard({
  candidates,
  line,
  busy,
  onRun,
}: {
  candidates: BankStatementLineItem[];
  line: BankStatementLineItem;
  busy: boolean;
  onRun: (action: () => Promise<unknown>, message: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const reconcileUrl = `/rcm/claims/bank-statements/${line.id}/reconcile`;
  const reconcileHook = useIdempotentPost(reconcileUrl);
  const [targetId, setTargetId] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  const targetType = line.direction === "CREDIT" ? "ERA" : "GATEWAY_FEE";
  const [showParts, setShowParts] = useState(false);
  const [parts, setParts] = useState<number[]>([]);
  const options = candidates.filter(item => item.id !== line.id && item.status === "UNMATCHED" &&
    item.direction === "CREDIT" && item.bankAccountId === line.bankAccountId);
  const selected = options.filter(item => parts.includes(item.id));
  const total = selected.reduce((sum, item) => sum.plus(item.amount), Money.decimal(line.amount));
  const parsedTargetId = Number(targetId);
  const canReconcile = selected.length === parts.length &&
    line.status === "UNMATCHED" &&
    Number.isInteger(parsedTargetId) &&
    parsedTargetId > 0 &&
    confirmed;

  return (
    <div className="space-y-2 rounded border border-slate-800 bg-slate-900/60 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <bdi className="font-mono font-bold text-slate-200">
            {line.bankReference}
          </bdi> <bdi>#{line.id}</bdi>{" "}
          · {line.bankName} <bdi>{line.accountNumber}</bdi> ·{" "}
          <bdi className="font-bold">{Money.toFixed(line.amount)}</bdi> (
          {line.direction})
        </div>
        <span className="rounded-full border border-slate-700 bg-slate-950 px-2.5 py-0.5 font-bold">
          {t(`insuranceClaims.clearinghouse.bankStatus_${line.status}`)}
        </span>
      </div>

      {line.matchedOperatorNote && (
        <p>{t("insuranceClaims.clearinghouse." + line.matchedOperatorNote.kind)} <bdi>{line.matchedOperatorNote.reference}</bdi></p>
      )}
      {line.matchedRefunds?.map(refund => (
        <p key={refund.id}>{t("insuranceClaims.refund.title")} <bdi>#{refund.id}</bdi>
          {" · "}{t("insuranceClaims.refund.receipt")} <bdi>#{refund.receiptId}</bdi>
          {" · "}<bdi>{Money.toFixed(refund.amount)} LYD</bdi></p>
      ))}
      {line.status === "UNMATCHED" && line.direction === "DEBIT" && (
        <>
          <RefundAllocation line={line} busy={busy} onRun={onRun} />
          <p className="text-sky-200">{t("insuranceClaims.refund.debitHint")}</p>
        </>
      )}
      {line.status === "UNMATCHED" && (
        <form
          className="flex flex-wrap items-end gap-2 pt-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canReconcile || reconcileHook.pending) return;
            void onRun(
              () =>
                reconcileHook.submit(reconcileUrl, {
                  targetType,
                  targetId: parsedTargetId,
                  ...(parts.length > 0 && { additionalLineIds: parts }),
                  confirmed,
                }),
              t("insuranceClaims.clearinghouse.bankReconciledMsg"),
            );
          }}
        >
          {targetType === "ERA" && options.length > 0 && (
            <details onToggle={e => setShowParts(e.currentTarget.open)} className="w-full rounded border border-slate-700 p-2">
              <summary>{t("insuranceClaims.clearinghouse.extraCredits")} · <bdi>{selected.length + 1} / 50 · {Money.toFixed(total)}</bdi></summary>
              <div className="max-h-36 overflow-y-auto">
                {showParts && options.map(item => <label className="flex items-center gap-2 p-1" key={item.id}>
                  <input type="checkbox" checked={parts.includes(item.id)}
                    disabled={busy || !!reconcileHook.pending || (parts.length >= 49 && !parts.includes(item.id))}
                    onChange={event => {
                      setParts(event.target.checked ? [...parts, item.id] : parts.filter(id => id !== item.id));
                      setConfirmed(false);
                    }} />
                  <bdi>#{item.id} · {item.bankReference} · {Money.toFixed(item.amount)}</bdi>
                </label>)}
              </div>
            </details>
          )}
          <label className="flex flex-col gap-1">
            {t("insuranceClaims.clearinghouse.bankTargetLabel")} ({targetType})
            <input
              dir="ltr"
              type="number"
              min={1}
              value={targetId}
              onChange={(e) => { setTargetId(e.target.value); setConfirmed(false); }}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1"
            />
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            {t("insuranceClaims.clearinghouse.bankReconcileConfirmed")}
          </label>
          <button
            disabled={busy || !canReconcile || !!reconcileHook.pending}
            className="rounded bg-emerald-700 px-3 py-1.5 font-bold text-white disabled:opacity-50"
          >
            {t("insuranceClaims.clearinghouse.reconcileBankBtn")}
          </button>
        </form>
      )}
    </div>
  );
}

function CorrectionDetails({ notice, batchId, busy, onRun }: {
  notice: Correction;
  batchId: number;
  busy: boolean;
  onRun: (action: () => Promise<unknown>, message: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const prefix = "insuranceClaims.clearinghouse.";
  const decision = notice.reviews?.[0];
  const delivery = decision?.resultDelivery;
  const rows = [
    ["approvedAmount", notice.originalGross, notice.grossAmount],
    ["transferFee", notice.originalFee, notice.feeAmount],
    ["transferNet", notice.originalNet, notice.netAmount],
  ];
  return <div className="mt-2 space-y-1 overflow-x-auto">
    <strong>{t(prefix + "correctionNotice")} <bdi>#{notice.revision} · {notice.correctionNumber}</bdi></strong>
    {decision && <p>
      {t(prefix + "decision_" + decision.action)} · {t(prefix + (delivery?.deliveredAt ? "resultSent" : delivery?.retryRequired ? "resultStopped" : "resultPending"))}
      {delivery && !delivery.deliveredAt && <> · {t(prefix + "deliveryAttempts")} <bdi>{delivery.attempts}</bdi></>}
      {delivery?.retryRequired && decision.id && (
        <button type="button" disabled={busy} className="mx-2 rounded border border-amber-500 px-2 py-1 text-amber-300"
          onClick={() => void onRun(() => apiClient.post(
            `/rcm/claims/batches/${batchId}/settlement-results/${decision.id}/retry`,
            { expectedNextAttemptAt: delivery.nextAttemptAt, confirmed: true },
          ), t(prefix + "resultQueued"))}>
          {t(prefix + "retryResult")}
        </button>
      )}
      {decision.reversalEntryId && <> · {t(prefix + "adjustmentEntries")} <bdi>{decision.reversalEntryId} / {decision.replacementEntryId}</bdi></>}
    </p>}
    <p className="break-words"><bdi>{notice.reason}</bdi> · <bdi>{notice.evidenceRef}</bdi></p>
    <table className="w-full text-start tabular-nums">
      <thead><tr>{["LYD", "originalAmount", "noticeAmount", "difference"].map(k =>
        <th key={k} className="text-start">{k === "LYD" ? k : t(prefix + k)}</th>)}</tr></thead>
      <tbody>{rows.map(([label, before, after]) => {
        const delta = Money.decimal(after).minus(before);
        return <tr key={label}>
          <th className="text-start">{t(prefix + label)}</th>
          <td><bdi>{Money.toFixed(before)}</bdi></td>
          <td><bdi>{Money.toFixed(after)}</bdi></td>
          <td><bdi dir="ltr">{delta.gt(0) ? "+" : ""}{Money.toFixed(delta)}</bdi></td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

function SettlementReview({ batch, busy, onRun }: {
  batch: ClaimBatchItem;
  busy: boolean;
  onRun: (action: () => Promise<unknown>, message: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { user, hasPermission } = useAuth();
  const url = `/rcm/claims/batches/${batch.id}/settlement-review`;
  const review = useIdempotentPost(url);
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const transfer = batch.nationalSettlement;
  const era = batch.eraTransaction;
  if (!transfer || !hasPermission("insurance:manage")) return null;
  const last = transfer.reviews?.[0];
  const notice = transfer.corrections?.[0];
  const amounts = notice ?? transfer;
  const waiting = last?.action === "ESCALATE" && (last.correctionId ?? null) === (notice?.id ?? null);
  const isAuthor = waiting && last.actorId === user?.id;
  const fee = batch.gatewayFeeEntry;
  const canCorrect = era?.status === "PROCESSING" &&
    (notice ? (!era.bankReference || era.bankReference.toUpperCase() === transfer.bankReference)
      : (!!era.bankReference && era.bankReference.toUpperCase() !== transfer.bankReference)) &&
    (!era.checkNumber || era.checkNumber === transfer.disbursementNumber) &&
    Money.decimal(era.totalPaid).eq(amounts.grossAmount) &&
    Money.decimal(amounts.netAmount).gt(0) &&
    (!fee || Money.decimal(amounts.feeAmount).isZero() ||
      (fee.status === "ACCRUED" && Money.decimal(fee.totalFeeAmount).eq(amounts.feeAmount)));
  const prefix = "insuranceClaims.clearinghouse.";
  const closed = notice && era?.status === "RECONCILED";
  const canPost = closed && hasPermission("accounting:manage") && fee?.status === "SETTLED" &&
    Money.decimal(transfer.feeAmount).gt(0) && Money.decimal(notice.feeAmount).gt(0) &&
    Money.decimal(era.totalPaid).eq(notice.grossAmount) && era.bankReference === transfer.bankReference;
  const button = (action: "ESCALATE" | "RETURN" | "LINK_REFERENCE" | "APPLY_CORRECTION" | "POST_CLOSING") => (
    <button type="button" className="rounded bg-sky-800 px-3 py-2 disabled:opacity-50"
      disabled={busy || review.busy || !confirmed || note.trim().length < 10 ||
        (!!review.pending && review.pending.body.action !== action)}
      onClick={() => void onRun(() => review.submit(action === "POST_CLOSING" ? url + "/closed" : url, {
        previousId: last?.id ?? 0, ...(notice && { correctionId: notice.id }), action, confirmed, note: note.trim(),
      }), t(prefix + "reviewSaved"))}>
      {t(prefix + "review_" + action)}
    </button>
  );
  return (
    <div className="mt-3 space-y-2 border-t border-amber-800 pt-2">
      <p>{t(prefix + "reviewEraRef")} <bdi>{era?.bankReference || "—"}</bdi></p>
      {last && <p>{t(prefix + "reviewLatest")} <bdi>{last.note}</bdi></p>}
      {isAuthor ? <p>{t(prefix + "reviewIndependent")}</p> : (
        <>
          <label className="block">{t(prefix + "reviewNote")}
            <textarea className="block w-full rounded bg-slate-900 p-2" maxLength={500}
              disabled={!!review.pending || busy} value={note} onChange={e => setNote(e.target.value)} />
          </label>
          <label className="flex gap-2">
            <input type="checkbox" checked={confirmed} disabled={!!review.pending || busy}
              onChange={e => setConfirmed(e.target.checked)} />
            {t(prefix + (closed ? "closedConfirm" : notice ? "correctionConfirm" : "reviewConfirm"))}
          </label>
          <div className="flex flex-wrap gap-2">
            {waiting ? <>{button("RETURN")}{canPost && button("POST_CLOSING")}{canCorrect && button(notice ? "APPLY_CORRECTION" : "LINK_REFERENCE")}</> : button("ESCALATE")}
          </div>
        </>
      )}
    </div>
  );
}

function OperatorNoteMatch({ note, baseUrl, lines, busy, onRun }: {
  note: OperatorNote;
  baseUrl: string;
  lines: BankStatementLineItem[];
  busy: boolean;
  onRun: (action: () => Promise<unknown>, message: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const prefix = "insuranceClaims.clearinghouse.";
  const url = `${baseUrl}/${note.id}/match`;
  const post = useIdempotentPost(url);
  const [selected, setSelected] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const valid = confirmed && lines.some(line => String(line.id) === selected);
  return <div className="flex flex-wrap items-center gap-2">
    <label>{t(prefix + "operatorMovement")}
      <select className="ms-2 rounded bg-slate-800 p-1" value={selected} disabled={busy || !!post.pending}
        onChange={event => { setSelected(event.target.value); setConfirmed(false); }}>
        <option value="">{t(prefix + "chooseOperatorMovement")}</option>
        {lines.map(line => <option key={line.id} value={line.id}>{line.bankName} {line.accountNumber} · #{line.id}</option>)}
      </select>
    </label>
    <label><input type="checkbox" checked={confirmed} disabled={busy || !!post.pending}
      onChange={event => setConfirmed(event.target.checked)} /> {t(prefix + "confirmOperatorMatch")}</label>
    <button type="button" className="rounded bg-sky-800 px-2 py-1 disabled:opacity-50"
      disabled={busy || post.busy || (!valid && !post.pending)}
      onClick={() => void onRun(() => post.submit(url, {bankLineId: Number(selected), confirmed: true}), t(prefix + "operatorMatchSaved"))}>
      {t(prefix + "matchOperatorMovement")}
    </button>
  </div>;
}

function OffsetMembers({ members }: { members?: OffsetMember[] }) {
  const { t } = useTranslation();
  const prefix = "insuranceClaims.clearinghouse.";
  if (!members?.length) return null;
  const debit = Money.sumDecimal(...members.filter(item => item.note.kind === "DEBIT_NOTE").map(item => item.note.amount));
  const credit = Money.sumDecimal(...members.filter(item => item.note.kind === "CREDIT_NOTE").map(item => item.note.amount));
  return <div>
    <p>{t(prefix + "offsetDebitTotal")} <bdi>{Money.toFixed(debit)}</bdi>
      {" · "}{t(prefix + "offsetCreditTotal")} <bdi>{Money.toFixed(credit)} LYD</bdi></p>
    <ul className="ms-4 list-disc">
      {members.map(({noteId, note}) => <li key={noteId}>
        {t(prefix + note.kind)} <bdi>#{noteId} · {note.reference} · {Money.toFixed(note.amount)} LYD</bdi>
        {" · "}{t(prefix + "batchNumber")} <bdi>#{note.batchId}</bdi>
      </li>)}
    </ul>
  </div>;
}

function OperatorOperationApproval({ operation, baseUrl, busy, onRun }: {
  operation: OperatorOperation;
  baseUrl: string;
  busy: boolean;
  onRun: (action: () => Promise<unknown>, message: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const prefix = "insuranceClaims.clearinghouse.";
  const url = `${baseUrl}/${operation.id}/approve`;
  const post = useIdempotentPost(url);
  const [confirmed, setConfirmed] = useState(false);
  return <div className="space-y-1 border-t border-slate-700 py-2">
    <p>{t(prefix + "operation_" + operation.kind)} <bdi>#{operation.id}</bdi>
      {operation.sourceOperation && <> · {t(prefix + "sourceOffset")} <bdi>#{operation.sourceOperation.id}</bdi></>}
    </p>
    <OffsetMembers members={operation.sourceOperation?.members ?? operation.members} />
    <p className="break-words"><bdi>{operation.reason}</bdi> · <bdi>{operation.evidenceRef}</bdi></p>
    {operation.requestedById === user?.id ? <p>{t(prefix + "reviewIndependent")}</p> : (
      <div className="flex flex-wrap items-center gap-2">
        <label><input type="checkbox" checked={confirmed} disabled={busy || !!post.pending}
          onChange={event => setConfirmed(event.target.checked)} /> {t(prefix + "confirmOperatorDecision")}</label>
        <button type="button" disabled={busy || post.busy || (!confirmed && !post.pending)}
          className="rounded bg-sky-800 px-2 py-1 disabled:opacity-50"
          onClick={() => void onRun(() => post.submit(url, {confirmed: true}), t(prefix + "operatorOperationApproved"))}>
          {t(prefix + "approveOperatorOperation")}
        </button>
      </div>
    )}
  </div>;
}

function OperatorOperationForm({ note, baseUrl, canOffset, busy, onRun }: {
  note: OperatorNote;
  baseUrl: string;
  canOffset: boolean;
  busy: boolean;
  onRun: (action: () => Promise<unknown>, message: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const prefix = "insuranceClaims.clearinghouse.";
  const url = `${baseUrl}/${note.id}/operations`;
  const post = useIdempotentPost(url);
  const [selected, setSelected] = useState<OperatorOperationKind | "">("");
  const [counterpart, setCounterpart] = useState("");
  const [reason, setReason] = useState("");
  const [evidenceRef, setEvidenceRef] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const counterpartParts = counterpart.trim().split(/[\s,،]+/).filter(Boolean);
  const counterpartIds = counterpartParts.map(Number);
  const validIds = counterpartIds.length >= 1 && counterpartIds.length <= 49 &&
    new Set(counterpartIds).size === counterpartIds.length &&
    counterpartParts.every((part, index) => /^\d+$/.test(part) && Number.isSafeInteger(counterpartIds[index]) &&
      counterpartIds[index] > 0 && counterpartIds[index] !== note.id);
  const actionKinds = note.resolution === "OFFSET" ? ["REVERSE_OFFSET"]
    : note.postingEntryId ? ["REVERSE"] : canOffset ? ["VOID", "OFFSET"] : ["VOID"];
  const valid = selected && reason.trim().length >= 10 && evidenceRef.trim().length >= 3 &&
    (selected !== "OFFSET" || (canOffset && validIds)) &&
    confirmed;
  return <div className="mt-2 space-y-2">
    {note.operations?.map(operation =>
      <OperatorOperationApproval key={operation.id} operation={operation} baseUrl={url} busy={busy} onRun={onRun} />
    )}
    <details>
      <summary className="cursor-pointer text-sky-300">{t(prefix + "operatorOperations")}</summary>
      <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        if (valid || post.pending) void onRun(async () => {
          await post.submit(url, {kind: selected, ...(selected === "OFFSET" && {counterpartIds}),
            reason: reason.trim(), evidenceRef: evidenceRef.trim(), confirmed: true});
          setSelected(""); setCounterpart(""); setReason(""); setEvidenceRef(""); setConfirmed(false);
        }, t(prefix + "operatorOperationRequested"));
      }}>
        <fieldset disabled={busy || post.busy || !!post.pending} className="flex flex-wrap gap-2">
          <label>{t(prefix + "operatorOperationType")}
            <select className="block rounded bg-slate-800 p-1" value={selected} onChange={event => {
              setSelected(event.target.value as OperatorOperationKind | ""); setConfirmed(false);
            }}>
              <option value="">{t(prefix + "chooseOperatorOperation")}</option>
              {actionKinds.map(kind =>
                <option key={kind} value={kind}>{t(prefix + "operation_" + kind)}</option>
              )}
            </select>
          </label>
          {selected === "OFFSET" && <label>{t(prefix + "counterpartNotes")}
            <input className="block rounded bg-slate-800 p-1" maxLength={600} value={counterpart}
              onChange={event => setCounterpart(event.target.value)} />
          </label>}
          <label>{t(prefix + "operatorDecisionReason")}
            <input className="block rounded bg-slate-800 p-1" maxLength={500} value={reason}
              onChange={event => setReason(event.target.value)} />
          </label>
          <label>{t(prefix + "operatorDecisionEvidence")}
            <input className="block rounded bg-slate-800 p-1" maxLength={120} value={evidenceRef}
              onChange={event => setEvidenceRef(event.target.value)} />
          </label>
          <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
            {t(prefix + "confirmOperatorDecision")}</label>
        </fieldset>
        <button type="submit" disabled={busy || post.busy || (!valid && !post.pending)}
          className="rounded bg-sky-800 px-2 py-1 disabled:opacity-50">{t(prefix + "requestOperatorOperation")}</button>
      </form>
    </details>
  </div>;
}

function OperatorNotes({ batch, reviewId, outstanding, bankLines, busy, onRun }: {
  batch: ClaimBatchItem;
  reviewId: number;
  outstanding: ReturnType<typeof Money.decimal>;
  bankLines: BankStatementLineItem[];
  busy: boolean;
  onRun: (action: () => Promise<unknown>, message: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { user, hasPermission } = useAuth();
  const prefix = "insuranceClaims.clearinghouse.";
  const receipt = batch.nationalSettlement!;
  const url = `/rcm/claims/batches/${batch.id}/operator-fee-notes`;
  const post = useIdempotentPost(url);
  const [reference, setReference] = useState("");
  const [bankReference, setBankReference] = useState("");
  const [nonCash, setNonCash] = useState(false);
  const [amount, setAmount] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const canManage = hasPermission("accounting:manage");
  const kind = outstanding.gt(0) ? "DEBIT_NOTE" : "CREDIT_NOTE";
  const live = canManage && receipt.status === "LINKED" && !outstanding.isZero();
  const disabled = busy || post.busy || !!post.pending;
  const valid = confirmed && reference.trim().length >= 3 &&
    (nonCash || (bankReference.trim().length >= 5 && bankReference.trim().toUpperCase() !== receipt.bankReference)) &&
    MONEY_RE.test(amount.trim()) && Money.decimal(amount.trim()).gt(0) && Money.decimal(amount.trim()).lte(outstanding.abs());
  const notes = receipt.operatorFeeNotes ?? [];
  if (!live && !notes.length) return null;
  return <div className="mt-3 space-y-2">
    <strong>{t(prefix + "operatorNotes")}</strong>
    {live && (
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        if (valid || post.pending) void onRun(async () => {
          await post.submit(url, {reviewId, kind, reference: reference.trim(), ...(!nonCash && {bankReference: bankReference.trim()}),
            amount: amount.trim(), confirmed: true});
          setReference(""); setBankReference(""); setNonCash(false); setAmount(""); setConfirmed(false);
        }, t(prefix + "operatorNoteSaved"));
      }}>
        <fieldset disabled={disabled} className="flex flex-wrap gap-2">
          <legend>{t(prefix + kind)}</legend>
          <label>{t(prefix + "operatorDocumentReference")}
            <input className="block rounded bg-slate-800 p-1" maxLength={100} value={reference} onChange={e => setReference(e.target.value)} />
          </label>
          <label><input type="checkbox" checked={nonCash} onChange={event => {
            setNonCash(event.target.checked); setConfirmed(false);
          }} /> {t(prefix + "nonCashOperatorNote")}</label>
          {!nonCash && <label>{t(prefix + "operatorBankReference")}
            <input className="block rounded bg-slate-800 p-1" maxLength={120} value={bankReference} onChange={e => setBankReference(e.target.value)} />
          </label>}
          <label>{t(prefix + "operatorNoteAmount")}
            <input className="block rounded bg-slate-800 p-1" dir="ltr" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} />
          </label>
          <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> {t(prefix + "confirmOperatorDocument")}</label>
        </fieldset>
        <button type="submit" disabled={busy || post.busy || (!valid && !post.pending)}
          className="rounded bg-sky-800 px-2 py-1 disabled:opacity-50">{t(prefix + "recordOperatorNote")}</button>
      </form>
    )}
    {notes.map(note => {
      const eligible = live && note.reviewId === reviewId && note.kind === kind && outstanding.abs().gte(note.amount);
      const candidates = bankLines.filter(line => line.status === "UNMATCHED" && line.bankReference === note.bankReference &&
        line.direction === (note.kind === "DEBIT_NOTE" ? "DEBIT" : "CREDIT") && Money.decimal(line.amount).eq(note.amount));
      return <div key={note.id} className="rounded border border-slate-700 p-2">
        <p>{t(prefix + note.kind)} <bdi>#{note.id} · {note.reference} · {Money.toFixed(note.amount)} LYD</bdi></p>
        <p>{note.bankReference ? <bdi>{note.bankReference}</bdi> : t(prefix + "nonCashOperatorNote")}</p>
        {note.resolution ? <p>
          {t(prefix + "resolved_" + note.resolution)} <bdi>#{note.resolutionOperation?.id}</bdi>
          {note.resolutionOperation?.postingEntryId && <> · {t(prefix + "operationJournal")} <bdi>#{note.resolutionOperation.postingEntryId}</bdi></>}
          {" · "}<bdi>{note.resolutionOperation?.reason} · {note.resolutionOperation?.evidenceRef}</bdi>
        </p> : note.postingEntryId ? <p>{t(prefix + "operatorPosted")} <bdi>#{note.postingEntryId} · #{note.bankLine?.id}</bdi></p> :
          eligible && note.bankReference && user?.id !== note.recordedById ?
            <OperatorNoteMatch note={note} lines={candidates} busy={busy} onRun={onRun} baseUrl={url} /> :
            <p>{t(prefix + (eligible && note.bankReference ? "reviewIndependent" : "operatorNotePending"))}</p>}
        {note.resolutionOperation?.members && <OffsetMembers members={note.resolutionOperation.members} />}
        {note.offsetReversal && <p>
          {t(prefix + "resolved_REVERSE_OFFSET")} <bdi>#{note.offsetReversal.id}</bdi>
          {" · "}{t(prefix + "operationJournal")} <bdi>#{note.offsetReversal.postingEntryId}</bdi>
          {" · "}<bdi>{note.offsetReversal.reason} · {note.offsetReversal.evidenceRef}</bdi>
        </p>}
        {canManage && (!note.resolution || (note.resolution === "OFFSET" && !note.offsetReversalId)) &&
          <OperatorOperationForm note={note} baseUrl={url}
          canOffset={eligible && !note.bankReference} busy={busy} onRun={onRun} />}
      </div>;
    })}
  </div>;
}

function BatchCard({
  batch,
  bankLines,
  busy,
  onRun,
}: {
  batch: ClaimBatchItem;
  bankLines: BankStatementLineItem[];
  busy: boolean;
  onRun: (action: () => Promise<unknown>, message: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const submitUrl = `/rcm/claims/batches/${batch.id}/submit`;
  const adjudicateUrl = `/rcm/claims/batches/${batch.id}/adjudicate`;
  const accrueFeeUrl = `/rcm/claims/batches/${batch.id}/gateway-fee`;
  const settleFeeUrl = `/rcm/claims/gateway-fees/${batch.gatewayFeeEntry?.id ?? 0}/settle`;
  const exportFhirUrl = `/rcm/claims/batches/${batch.id}/fhir-bundle`;

  const submitHook = useIdempotentPost(submitUrl);
  const adjudicateHook = useIdempotentPost(adjudicateUrl);
  const accrueFeeHook = useIdempotentPost(accrueFeeUrl);
  const settleFeeHook = useIdempotentPost(settleFeeUrl);
  const exportFhirHook = useIdempotentPost(exportFhirUrl);
  const dispatchNchicUrl = `/rcm/claims/batches/${batch.id}/clearinghouse-dispatch`;
  const dispatchNchicHook = useIdempotentPost(dispatchNchicUrl);

  const [fhirSignature, setFhirSignature] = useState<string | null>(null);
  const [nchicPayerCode, setNchicPayerCode] = useState(
    batch.provider?.code ?? "",
  );
  const [nchicReceipt, setNchicReceipt] = useState<string | null>(null);
  const [approvalRefs, setApprovalRefs] = useState<Record<number, string>>({});
  const approvals = batch.claims.flatMap(({ id }) => {
    const caseNumber = approvalRefs[id]?.trim();
    return caseNumber ? [{ claimId: id, caseNumber }] : [];
  });
  const duplicateApproval = new Set(approvals.map((entry) => entry.caseNumber)).size !== approvals.length;

  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [denialCodes, setDenialCodes] = useState<Record<number, string>>({});
  const [denialReasons, setDenialReasons] = useState<Record<number, string>>({});

  const [flatFeePerClaim, setFlatFeePerClaim] = useState("2.000");
  const [feeRate, setFeeRate] = useState("0.0050");
  const [feeConfirmed, setFeeConfirmed] = useState(false);

  const [feeBankRef, setFeeBankRef] = useState("");
  const [feeSettleConfirmed, setFeeSettleConfirmed] = useState(false);

  const amountValue = (claim: BatchClaim) =>
    amounts[claim.id] ?? Money.toFixed(claim.claimedAmount);

  const validDecisions = batch.claims.every((claim) => {
    const val = amountValue(claim).trim();
    if (!MONEY_RE.test(val)) return false;
    const dec = Money.decimal(val);
    if (dec.gt(Money.decimal(claim.claimedAmount))) return false;
    if (dec.isZero() && (denialCodes[claim.id] ?? "").trim().length < 2) {
      return false;
    }
    return true;
  });

  const hasWithheldFee = !!batch.nationalSettlement &&
    Money.decimal(batch.nationalSettlement.feeAmount).gt(0);
  const disputed = batch.nationalSettlement?.status === "DISCREPANCY";
  const approvedFee = batch.nationalSettlement?.corrections?.find(
    notice => notice.reviews?.[0]?.action === "POST_CLOSING",
  );
  const applied = Money.sumDecimal(...(batch.nationalSettlement?.operatorFeeNotes ?? [])
    .filter(note => (!note.resolution && note.postingEntryId) || (note.resolution === "OFFSET" && !note.offsetReversalId))
    .map(note => note.kind === "DEBIT_NOTE" ? Money.decimal(note.amount) : Money.decimal(note.amount).negated()));
  const approvedReviewId = approvedFee?.reviews?.[0]?.id;
  const outstanding = approvedFee && batch.nationalSettlement
    ? Money.decimal(approvedFee.feeAmount).minus(batch.nationalSettlement.feeAmount).minus(applied)
    : null;
  const canAccrueFee = !disputed &&
    (!hasWithheldFee || batch.nationalSettlement?.status === "LINKED") &&
    batch.status === "CLOSED" &&
    !batch.gatewayFeeEntry &&
    MONEY_RE.test(flatFeePerClaim.trim()) &&
    RATE_RE.test(feeRate.trim()) &&
    !Money.decimal(feeRate.trim()).gt(Money.decimal("0.2500")) &&
    feeConfirmed;

  const canSettleFee = !disputed &&
    !hasWithheldFee &&
    batch.gatewayFeeEntry?.status === "ACCRUED" &&
    feeBankRef.trim().length >= 5 &&
    feeSettleConfirmed;

  return (
    <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-950/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-bold text-slate-100">
            {t("insuranceClaims.clearinghouse.batchNumber")}:{" "}
            <bdi>{batch.batchNumber}</bdi>
          </h3>
          <p className="text-xs text-slate-400">
            {batch.provider?.name ?? "-"} ·{" "}
            {t("insuranceClaims.clearinghouse.totalAmount")}:{" "}
            <bdi>{Money.toFixed(batch.totalAmount)}</bdi> ·{" "}
            {t("insuranceClaims.era.lineCount")}: <bdi>{batch.totalClaims}</bdi>{" "}
            · <bdi>{batch.clearingChannel}</bdi>
          </p>
        </div>
        <span className="rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-xs font-bold">
          {t(`insuranceClaims.clearinghouse.status_${batch.status}`)}
        </span>
      </div>

      {batch.eraTransaction && (
        <p className="rounded border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-300">
          {t("insuranceClaims.clearinghouse.generatedEra")}:{" "}
          <bdi className="font-bold">{batch.eraTransaction.eraNumber}</bdi> (
          <bdi>{Money.toFixed(batch.eraTransaction.totalPaid)}</bdi>)
        </p>
      )}

      {batch.nationalSettlement && (
        <div
          className="rounded border border-slate-700 px-3 py-2 text-sm"
          role={batch.nationalSettlement.status === "DISCREPANCY" ? "alert" : undefined}
        >
          <strong>
            {t(`insuranceClaims.clearinghouse.transfer_${batch.nationalSettlement.status}`)}
          </strong>{" "}
          <bdi>{batch.nationalSettlement.bankReference}</bdi>
          <p>
            {t("insuranceClaims.clearinghouse.approvedAmount")}{" "}
            <bdi>{Money.toFixed(batch.nationalSettlement.grossAmount)}</bdi>
            {" · "}{t("insuranceClaims.clearinghouse.transferFee")}{" "}
            <bdi>{Money.toFixed(batch.nationalSettlement.feeAmount)}</bdi>
            {" · "}{t("insuranceClaims.clearinghouse.transferNet")}{" "}
            <bdi>{Money.toFixed(batch.nationalSettlement.netAmount)} LYD</bdi>
          </p>
          {approvedFee && outstanding && (
            <p className="mt-2 rounded bg-sky-950 p-2 text-sky-100">
              {t("insuranceClaims.clearinghouse.activeAccrual")} <bdi>{Money.toFixed(approvedFee.feeAmount)} LYD</bdi>
              {" · "}{t("insuranceClaims.clearinghouse." + (outstanding.isZero() ? "operatorBalanced" :
                outstanding.gt(0) ? "operatorPayable" : "operatorReceivable"))}
              {!outstanding.isZero() && <> <bdi>{Money.toFixed(outstanding.abs())} LYD</bdi></>}
            </p>
          )}
          {approvedReviewId && outstanding && (
            <OperatorNotes key={approvedReviewId} batch={batch} reviewId={approvedReviewId}
              outstanding={outstanding} bankLines={bankLines} busy={busy} onRun={onRun} />
          )}
          {batch.nationalSettlement.corrections?.map((notice, index) =>
            index === 0 ? <CorrectionDetails key={notice.id} notice={notice} batchId={batch.id} busy={busy} onRun={onRun} /> :
              <details key={notice.id} className="mt-2">
                <summary>{t("insuranceClaims.clearinghouse.correctionNotice")} #{notice.revision}</summary>
                <CorrectionDetails notice={notice} batchId={batch.id} busy={busy} onRun={onRun} />
              </details>)}
          {disputed && (
            <SettlementReview key={`${batch.nationalSettlement.corrections?.[0]?.id ?? 0}-${batch.nationalSettlement.reviews?.[0]?.id ?? 0}`}
              batch={batch} busy={busy} onRun={onRun} />
          )}
          {batch.nationalSettlement.status === "LINKED" &&
            batch.eraTransaction?.status !== "RECONCILED" &&
            hasWithheldFee && (
              <p className="font-semibold text-amber-300">
                {t("insuranceClaims.clearinghouse.transferFeeReview")}
              </p>
            )}
        </div>
      )}

      {(batch.status === "SUBMITTED" || batch.status === "CLOSED") && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/40 px-3 py-2 text-xs">
          <button
            type="button"
            disabled={busy || !!exportFhirHook.pending}
            onClick={() =>
              void onRun(async () => {
                const res = (await exportFhirHook.submit(exportFhirUrl, {})) as {
                  data?: { hmacSignature?: string };
                };
                if (res?.data?.hmacSignature) {
                  setFhirSignature(res.data.hmacSignature);
                }
              }, t("insuranceClaims.clearinghouse.fhirExportedMsg"))
            }
            className="rounded border border-sky-500/40 bg-sky-950/50 px-3 py-1.5 font-bold text-sky-200 disabled:opacity-50"
          >
            {t("insuranceClaims.clearinghouse.exportFhirBtn")}
          </button>
          {fhirSignature && (
            <span className="font-mono text-[11px] text-sky-300">
              {t("insuranceClaims.clearinghouse.fhirSignatureLabel")}:{" "}
              <bdi>{fhirSignature.slice(0, 23)}…</bdi>
            </span>
          )}
        </div>
      )}

      {(batch.status === "OPEN" || batch.status === "SUBMITTED") && (
        <div className="flex flex-wrap items-end justify-between gap-2 rounded border border-indigo-500/30 bg-indigo-950/20 px-3 py-2 text-xs">
          <details className="w-full">
            <summary className="cursor-pointer text-indigo-200">
              {t("insuranceClaims.clearinghouse.nationalApprovals")}
            </summary>
            <div className="mt-2 grid max-h-48 gap-2 overflow-y-auto sm:grid-cols-2">
              {batch.claims.map((claim) => (
                <label key={claim.id} className="flex flex-col gap-1">
                  <span>{t("insuranceClaims.clearinghouse.approvalReference")} <bdi>{claim.claimNumber}</bdi></span>
                  <input
                    dir="ltr"
                    maxLength={100}
                    disabled={busy || !!dispatchNchicHook.pending}
                    value={approvalRefs[claim.id] ?? ""}
                    onChange={(event) => {
                      const value = event.target.value;
                      setApprovalRefs((prev) => ({ ...prev, [claim.id]: value }));
                    }}
                    className="rounded border border-indigo-500/40 bg-slate-950 px-2 py-1 text-slate-100"
                  />
                </label>
              ))}
            </div>
          </details>
          {duplicateApproval && (
            <p role="status" className="text-indigo-200">{t("insuranceClaims.clearinghouse.sharedApproval")}</p>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-indigo-200">
                {t("insuranceClaims.clearinghouse.nchicPayerCodeLabel")}
              </span>
              <input
                dir="ltr"
                value={nchicPayerCode}
                onChange={(e) => setNchicPayerCode(e.target.value)}
                placeholder="LY-PHIF"
                className="w-40 rounded border border-indigo-500/40 bg-slate-950 px-2 py-1 text-xs text-slate-100"
              />
            </label>
            <button
              type="button"
              disabled={
                busy ||
                !!dispatchNchicHook.pending ||
                nchicPayerCode.trim().length < 2
              }
              onClick={() =>
                void onRun(async () => {
                  const res = (await dispatchNchicHook.submit(
                    dispatchNchicUrl,
                    { payerCode: nchicPayerCode.trim(), ...(approvals.length ? { approvals } : {}) },
                  )) as {
                    data?: {
                      clearinghouseReceipt?: { batchNumber?: string };
                    };
                  };
                  const remoteNumber =
                    res?.data?.clearinghouseReceipt?.batchNumber;
                  if (remoteNumber) {
                    setNchicReceipt(remoteNumber);
                  }
                }, t("insuranceClaims.clearinghouse.nchicDispatchedMsg"))
              }
              className="rounded border border-indigo-400/50 bg-indigo-700 px-3 py-1.5 font-bold text-white disabled:opacity-50"
            >
              {t("insuranceClaims.clearinghouse.nchicDispatchBtn")}
            </button>
          </div>
          {nchicReceipt && (
            <span className="font-mono text-[11px] text-emerald-300">
              {t("insuranceClaims.clearinghouse.nchicReceiptLabel")}:{" "}
              <bdi>{nchicReceipt}</bdi>
            </span>
          )}
        </div>
      )}

      {batch.status === "OPEN" && (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 pt-3 text-xs">
          <button
            type="button"
            disabled={busy || !!submitHook.pending}
            onClick={() =>
              void onRun(
                () =>
                  submitHook.submit(submitUrl, {
                    channel: "LOCAL_CLEARINGHOUSE",
                  }),
                t("insuranceClaims.clearinghouse.submittedMsg"),
              )
            }
            className="rounded bg-sky-700 px-3 py-2 font-bold text-white disabled:opacity-50"
          >
            {t("insuranceClaims.clearinghouse.submitBtn")}
          </button>
          {submitHook.pending && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void onRun(
                  submitHook.retry,
                  t("insuranceClaims.clearinghouse.submittedMsg"),
                )
              }
              className="rounded bg-amber-700 px-3 py-2 font-bold text-white disabled:opacity-50"
            >
              {t("insuranceClaims.clearinghouse.retry")}
            </button>
          )}
        </div>
      )}

      {batch.status === "SUBMITTED" && (
        <form
          className="space-y-3 border-t border-slate-800 pt-3 text-xs"
          onSubmit={(event) => {
            event.preventDefault();
            if (!validDecisions || adjudicateHook.pending) return;
            const decisions = batch.claims.map((claim) => {
              const approvedAmount = amountValue(claim).trim();
              const isZero = Money.decimal(approvedAmount).isZero();
              return {
                claimId: claim.id,
                approvedAmount,
                ...(isZero
                  ? {
                      denialCode: (denialCodes[claim.id] ?? "").trim(),
                      denialReason:
                        (denialReasons[claim.id] ?? "").trim() || undefined,
                    }
                  : {}),
              };
            });
            void onRun(
              () => adjudicateHook.submit(adjudicateUrl, { decisions }),
              t("insuranceClaims.clearinghouse.adjudicatedMsg"),
            );
          }}
        >
          <fieldset
            disabled={busy || !!adjudicateHook.pending}
            className="space-y-2"
          >
            {batch.claims.map((claim) => {
              const rawVal = amountValue(claim);
              const val = rawVal.trim();
              const isZero = MONEY_RE.test(val) && Money.decimal(val).isZero();
              return (
                <div
                  key={claim.id}
                  className="grid gap-2 rounded border border-slate-800 bg-slate-900/60 p-2 md:grid-cols-3"
                >
                  <div>
                    <div className="font-mono font-bold text-slate-200">
                      <bdi>{claim.claimNumber}</bdi>
                    </div>
                    <div className="text-slate-400">
                      <bdi>{Money.toFixed(claim.claimedAmount)}</bdi>
                    </div>
                  </div>
                  <label className="block">
                    {t("insuranceClaims.clearinghouse.approvedAmount")}
                    <input
                      aria-label={`${t("insuranceClaims.clearinghouse.approvedAmount")} ${claim.claimNumber}`}
                      dir="ltr"
                      className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-1.5"
                      value={rawVal}
                      onChange={(e) =>
                        setAmounts((prev) => ({
                          ...prev,
                          [claim.id]: e.target.value,
                        }))
                      }
                    />
                  </label>
                  {isZero && (
                    <div className="space-y-1">
                      <label className="block">
                        {t("insuranceClaims.clearinghouse.denialCode")}
                        <input
                          aria-label={`${t("insuranceClaims.clearinghouse.denialCode")} ${claim.claimNumber}`}
                          dir="ltr"
                          required
                          minLength={2}
                          className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-1.5"
                          value={denialCodes[claim.id] ?? ""}
                          onChange={(e) =>
                            setDenialCodes((prev) => ({
                              ...prev,
                              [claim.id]: e.target.value,
                            }))
                          }
                        />
                      </label>
                      <input
                        placeholder={t(
                          "insuranceClaims.clearinghouse.denialReason",
                        )}
                        className="w-full rounded border border-slate-700 bg-slate-950 p-1.5"
                        value={denialReasons[claim.id] ?? ""}
                        onChange={(e) =>
                          setDenialReasons((prev) => ({
                            ...prev,
                            [claim.id]: e.target.value,
                          }))
                        }
                      />
                    </div>
                  )}
                </div>
              );
            })}
            <button
              className="rounded bg-emerald-700 px-3 py-2 font-bold text-white disabled:opacity-50"
              disabled={!validDecisions}
            >
              {t("insuranceClaims.clearinghouse.adjudicateBtn")}
            </button>
          </fieldset>
          {adjudicateHook.pending && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void onRun(
                  adjudicateHook.retry,
                  t("insuranceClaims.clearinghouse.adjudicatedMsg"),
                )
              }
              className="rounded bg-amber-700 px-3 py-2 font-bold text-white disabled:opacity-50"
            >
              {t("insuranceClaims.clearinghouse.retry")}
            </button>
          )}
        </form>
      )}

      {batch.status === "CLOSED" && !batch.gatewayFeeEntry && (
        <form
          className="space-y-2 border-t border-slate-800 pt-3 text-xs"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canAccrueFee || accrueFeeHook.pending) return;
            void onRun(
              () =>
                accrueFeeHook.submit(accrueFeeUrl, {
                  flatFeePerClaim: flatFeePerClaim.trim(),
                  feeRate: feeRate.trim(),
                  confirmed: feeConfirmed,
                }),
              t("insuranceClaims.clearinghouse.feeAccruedMsg"),
            );
          }}
        >
          <fieldset
            disabled={busy || !!accrueFeeHook.pending}
            className="space-y-2"
          >
            <div className="grid gap-2 md:grid-cols-2">
              <label className="block">
                {t("insuranceClaims.clearinghouse.flatFeeLabel")}
                <input
                  dir="ltr"
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-1.5"
                  value={flatFeePerClaim}
                  onChange={(e) => setFlatFeePerClaim(e.target.value)}
                />
              </label>
              <label className="block">
                {t("insuranceClaims.clearinghouse.feeRateLabel")}
                <input
                  dir="ltr"
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-1.5"
                  value={feeRate}
                  onChange={(e) => setFeeRate(e.target.value)}
                />
              </label>
            </div>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={feeConfirmed}
                onChange={(e) => setFeeConfirmed(e.target.checked)}
              />
              {t("insuranceClaims.clearinghouse.feeConfirmed")}
            </label>
            <button
              disabled={!canAccrueFee}
              className="rounded bg-indigo-700 px-3 py-2 font-bold text-white disabled:opacity-50"
            >
              {t("insuranceClaims.clearinghouse.accrueFeeBtn")}
            </button>
          </fieldset>
        </form>
      )}

      {batch.gatewayFeeEntry && (
        <div className="space-y-2 border-t border-slate-800 pt-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-indigo-500/30 bg-indigo-950/30 px-3 py-2 text-indigo-200">
            <div>
              {t("insuranceClaims.clearinghouse.b2bInvoiceLabel")}:{" "}
              <bdi className="font-mono font-bold">
                {batch.gatewayFeeEntry.b2bInvoiceNumber}
              </bdi>{" "}
              ·{" "}
              <bdi className="font-bold">
                {Money.toFixed(batch.gatewayFeeEntry.totalFeeAmount)}
              </bdi>
              {batch.gatewayFeeEntry.settlementBankReference && (
                <>
                  {" "}
                  ·{" "}
                  <bdi className="font-mono">
                    {batch.gatewayFeeEntry.settlementBankReference}
                  </bdi>
                </>
              )}
            </div>
            <span className="rounded-full border border-indigo-500/40 bg-indigo-950 px-2.5 py-0.5 font-bold">
              {t(
                `insuranceClaims.clearinghouse.feeStatus_${batch.gatewayFeeEntry.status}`,
              )}
            </span>
          </div>

          {!disputed && !hasWithheldFee && batch.gatewayFeeEntry.status === "ACCRUED" && (
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!canSettleFee || settleFeeHook.pending) return;
                void onRun(
                  () =>
                    settleFeeHook.submit(settleFeeUrl, {
                      bankReference: feeBankRef.trim(),
                      confirmed: feeSettleConfirmed,
                    }),
                  t("insuranceClaims.clearinghouse.feeSettledMsg"),
                );
              }}
            >
              <fieldset
                disabled={busy || !!settleFeeHook.pending}
                className="space-y-2"
              >
                <label className="block">
                  {t("insuranceClaims.clearinghouse.feeBankReference")}
                  <input
                    dir="ltr"
                    minLength={5}
                    maxLength={200}
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-1.5"
                    value={feeBankRef}
                    onChange={(e) => setFeeBankRef(e.target.value)}
                  />
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={feeSettleConfirmed}
                    onChange={(e) => setFeeSettleConfirmed(e.target.checked)}
                  />
                  {t("insuranceClaims.clearinghouse.feeSettleConfirmed")}
                </label>
                <button
                  disabled={!canSettleFee}
                  className="rounded bg-emerald-700 px-3 py-2 font-bold text-white disabled:opacity-50"
                >
                  {t("insuranceClaims.clearinghouse.settleFeeBtn")}
                </button>
              </fieldset>
            </form>
          )}
        </div>
      )}
    </section>
  );
}

export function PayerBatchClearingDialog({
  providers,
  initialProviderId,
  onClose,
  onChange,
}: {
  providers: Array<{ id: number; name: string }>;
  initialProviderId?: number;
  onClose: () => void;
  onChange: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [batches, setBatches] = useState<ClaimBatchItem[]>();
  const [bankLines, setBankLines] = useState<BankStatementLineItem[]>([]);
  const [connectorStatus, setConnectorStatus] =
    useState<ClearinghouseConnectorStatus | null>(null);
  const [showBankPanel, setShowBankPanel] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const [createProviderId, setCreateProviderId] = useState<string>(() =>
    String(initialProviderId ?? providers[0]?.id ?? ""),
  );

  const importBankUrl = "/rcm/claims/bank-statements/import";
  const importBankHook = useIdempotentPost(importBankUrl);
  const [banks, setBanks] = useState<ClearingBank[]>([]);
  const [bankId, setBankId] = useState("");
  const [bankLoad, setBankLoad] = useState<"loading" | "ready" | "failed">("loading");
  const [bankReference, setBankReference] = useState("");
  const [bankDirection, setBankDirection] = useState<"CREDIT" | "DEBIT">(
    "CREDIT",
  );
  const [bankAmount, setBankAmount] = useState("");

  const queryParams = initialProviderId
    ? { providerId: String(initialProviderId) }
    : undefined;

  const reloadBatches = async () => {
    const [batchRes, bankRes] = await Promise.all([
      apiClient.get<ClaimBatchItem[]>("/rcm/claims/batches", {
        params: queryParams,
      }),
      apiClient
        .get<BankStatementLineItem[]>("/rcm/claims/bank-statements")
        .catch(() => ({ data: [] as BankStatementLineItem[] })),
    ]);
    setBatches(Array.isArray(batchRes?.data) ? batchRes.data : []);
    setBankLines(Array.isArray(bankRes?.data) ? bankRes.data : []);
  };

  useEffect(() => {
    dialog.current?.showModal();
    const abort = new AbortController();
    apiClient
      .get<ClaimBatchItem[]>("/rcm/claims/batches", {
        params: queryParams,
        signal: abort.signal,
      })
      .then(({ data }) => setBatches(Array.isArray(data) ? data : []))
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    void apiClient.get<BankStatementLineItem[]>("/rcm/claims/bank-statements", { signal: abort.signal })
      .then(({ data }) => {
        if (!abort.signal.aborted) setBankLines(Array.isArray(data) ? data : []);
      }).catch(() => {});
    apiClient
      .get<ClearinghouseConnectorStatus>("/rcm/claims/clearinghouse/status", {
        signal: abort.signal,
      })
      .then(({ data }) => {
        if (
          data &&
          typeof data === "object" &&
          typeof (data as { configured?: unknown }).configured === "boolean"
        ) {
          setConnectorStatus(data);
        }
      })
      .catch(() => {});
    return () => abort.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialProviderId]);

  const handleRun = async (action: () => Promise<unknown>, message: string) => {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await action();
      setFeedback({ kind: "success", text: message });
      toast.success(message);
      await reloadBatches();
      await onChange();
    } catch (error) {
      const errMsg = (
        error as { response?: { data?: { message?: unknown } } }
      ).response?.data?.message;
      const text =
        typeof errMsg === "string"
          ? errMsg
          : Array.isArray(errMsg)
            ? errMsg.map(String).join("، ")
            : t("preAuth.toast.updateFailed");
      setFeedback({ kind: "error", text });
      toast.error(text);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!showBankPanel) return;
    const abort = new AbortController();
    void apiClient.get<ClearingBank[]>("/rcm/claims/clearing-bank-accounts", { signal: abort.signal })
      .then(({ data }) => {
        if (abort.signal.aborted) return;
        setBanks(Array.isArray(data) ? data : []);
        setBankLoad("ready");
      })
      .catch(() => { if (!abort.signal.aborted) setBankLoad("failed"); });
    return () => abort.abort();
  }, [showBankPanel]);

  const selectedBank = banks.find(bank => String(bank.id) === bankId);
  const canImportBankLine =
    bankLoad === "ready" && !!selectedBank &&
    bankReference.trim().length >= 5 &&
    MONEY_RE.test(bankAmount.trim()) &&
    Money.decimal(bankAmount.trim()).gt(0);

  return (
    <dialog
      ref={dialog}
      dir={i18n.dir()}
      aria-labelledby="payer-clearinghouse-title"
      className="m-auto max-h-[85vh] w-[min(94vw,54rem)] space-y-4 overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-5 text-slate-100 backdrop:bg-slate-950/80"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header className="flex items-center justify-between gap-3">
        <div>
          <h2 id="payer-clearinghouse-title" className="text-lg font-bold">
            {t("insuranceClaims.clearinghouse.title")}
          </h2>
          <p className="mt-0.5 text-[11px] text-amber-300/90">
            {t(
              "insuranceClaims.clearinghouse.roleNotice",
              "نطاق المستشفى (مقدم الخدمة): تجميع الدفعات، الإرسال، وتصدير FHIR. إجراءات البت المالي للضامن ورسوم المشغّل تنتقل لمنصة المقاصة الوطنية المستقلة.",
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              const next = !showBankPanel;
              setShowBankPanel(next);
              if (next) {
                setBankLoad("loading");
                setBanks([]);
                if (!importBankHook.pending) setBankId("");
                void apiClient
                  .get<BankStatementLineItem[]>("/rcm/claims/bank-statements")
                  .then((res) =>
                    setBankLines(Array.isArray(res?.data) ? res.data : []),
                  )
                  .catch(() => {});
              }
            }}
            className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-bold"
          >
            {t("insuranceClaims.clearinghouse.bankStatementToggle")}
          </button>
          <button type="button" disabled={busy} onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      </header>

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

      {connectorStatus && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
            connectorStatus.configured
              ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
              : "border-slate-700 bg-slate-950/70 text-slate-300"
          }`}
        >
          <div className="space-y-0.5">
            <div className="font-bold">
              {connectorStatus.configured
                ? t("insuranceClaims.clearinghouse.nchicConnectedTitle")
                : t("insuranceClaims.clearinghouse.nchicUnconfiguredTitle")}
            </div>
            <div className="text-[11px] opacity-85">
              {connectorStatus.baseUrl && (
                <>
                  <bdi dir="ltr" className="font-mono">
                    {connectorStatus.baseUrl}
                  </bdi>{" "}
                  ·{" "}
                </>
              )}
              {connectorStatus.clientId && (
                <>
                  {t("insuranceClaims.clearinghouse.nchicClientIdLabel")}:{" "}
                  <bdi dir="ltr" className="font-mono">
                    {connectorStatus.clientId}
                  </bdi>{" "}
                  ·{" "}
                </>
              )}
              {t("insuranceClaims.clearinghouse.nchicWebhookUrlLabel")}:{" "}
              <bdi dir="ltr" className="font-mono">
                {`${typeof window !== "undefined" ? window.location.origin : ""}${connectorStatus.webhookPath}`}
              </bdi>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              const url = `${typeof window !== "undefined" ? window.location.origin : ""}${connectorStatus.webhookPath}`;
              void navigator.clipboard?.writeText(url);
              toast.success(
                t("insuranceClaims.clearinghouse.nchicWebhookCopiedMsg"),
              );
            }}
            className="rounded border border-slate-600 bg-slate-800 px-2.5 py-1 text-[11px] font-bold text-slate-100 hover:bg-slate-700"
          >
            {t("insuranceClaims.clearinghouse.nchicCopyWebhookBtn")}
          </button>
        </div>
      )}

      {showBankPanel && (
        <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-950/70 p-4 text-xs">
          <form
            className="grid gap-2 md:grid-cols-5"
            onSubmit={(e) => {
              e.preventDefault();
              if (importBankHook.pending) {
                void handleRun(importBankHook.retry, t("insuranceClaims.clearinghouse.bankImportedMsg"));
                return;
              }
              if (!canImportBankLine || !selectedBank) return;
              void handleRun(
                () =>
                  importBankHook.submit(importBankUrl, {
                    bankAccountId: selectedBank.id,
                    lines: [
                      {
                        bankReference: bankReference.trim(),
                        direction: bankDirection,
                        amount: bankAmount.trim(),
                      },
                    ],
                  }),
                t("insuranceClaims.clearinghouse.bankImportedMsg"),
              );
            }}
          >
            <label className="flex flex-col gap-1">
              {t("insuranceClaims.clearinghouse.bankAccountLabel")}
              <select
                value={bankId}
                disabled={busy || !!importBankHook.pending || bankLoad !== "ready" || !banks.length}
                onChange={(e) => setBankId(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5"
              >
                <option value="">{t("insuranceClaims.clearinghouse.chooseBank")}</option>
                {banks.map(bank => (
                  <option key={bank.id} value={bank.id}>{bank.bankName} · {bank.accountNumber} · {bank.ledgerCode}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              {t("insuranceClaims.era.bankReference")}
              <input
                dir="ltr"
                value={bankReference}
                disabled={busy || !!importBankHook.pending}
                onChange={(e) => setBankReference(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5"
              />
            </label>
            <label className="flex flex-col gap-1">
              {t("insuranceClaims.clearinghouse.bankDirection")}
              <select
                value={bankDirection}
                disabled={busy || !!importBankHook.pending}
                onChange={(e) =>
                  setBankDirection(e.target.value as "CREDIT" | "DEBIT")
                }
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5"
              >
                <option value="CREDIT">
                  {t("insuranceClaims.clearinghouse.bankDirectionCredit")}
                </option>
                <option value="DEBIT">
                  {t("insuranceClaims.clearinghouse.bankDirectionDebit")}
                </option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              {t("insuranceClaims.clearinghouse.bankAmountLabel")}
              <input
                dir="ltr"
                value={bankAmount}
                disabled={busy || !!importBankHook.pending}
                onChange={(e) => setBankAmount(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5"
              />
            </label>
            <div className="flex items-end">
              <button
                disabled={busy || (!importBankHook.pending && !canImportBankLine)}
                className="w-full rounded bg-sky-700 px-3 py-1.5 font-bold text-white disabled:opacity-50"
              >
                {t(importBankHook.pending ? "insuranceClaims.refund.retry" : "insuranceClaims.clearinghouse.importBankBtn")}
              </button>
            </div>
          </form>

          {bankLoad === "failed" && <p role="alert">{t("insuranceClaims.toast.loadFailed")}</p>}
          {bankLoad === "ready" && !banks.length && <p role="status">{t("insuranceClaims.clearinghouse.noBanks")}</p>}
          {bankLines.length > 0 && (
            <div className="space-y-2">
              {bankLines.map((line) => (
                <BankLineCard
                  candidates={bankLines}
                  key={line.id}
                  line={line}
                  busy={busy}
                  onRun={handleRun}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {providers.length > 0 && (
        <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs">
          <label className="flex flex-col gap-1">
            {t("insuranceClaims.clearinghouse.providerSelect")}
            <select
              value={createProviderId}
              onChange={(e) => setCreateProviderId(e.target.value)}
              className="rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-slate-100"
            >
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={busy || !createProviderId}
            onClick={() =>
              void handleRun(
                () =>
                  apiClient.post("/rcm/claims/batches", {
                    providerId: Number(createProviderId),
                  }),
                t("insuranceClaims.clearinghouse.createdMsg"),
              )
            }
            className="rounded bg-sky-700 px-3 py-2 font-bold text-white disabled:opacity-50"
          >
            {t("insuranceClaims.clearinghouse.createBtn")}
          </button>
        </div>
      )}

      {failed ? (
        <p role="alert">{t("insuranceClaims.toast.loadFailed")}</p>
      ) : batches ? (
        batches.length === 0 ? (
          <p className="text-sm text-slate-400">
            {t("insuranceClaims.clearinghouse.empty")}
          </p>
        ) : (
          <div className="space-y-4">
            {batches.map((batch) => (
              <BatchCard
                key={batch.id}
                batch={batch}
                bankLines={bankLines}
                busy={busy}
                onRun={handleRun}
              />
            ))}
          </div>
        )
      ) : (
        <p role="status">{t("common.loading")}</p>
      )}
    </dialog>
  );
}
