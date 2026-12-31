import React, { useCallback, useEffect, useState } from "react";
import { Check, Eye, Landmark, X } from "lucide-react";
import { clhApi } from "../api/client";
import { Money } from "../utils/money";

interface PayerPreAuth {
  serviceLines?: Array<{
    sequence: number;
    serviceCode: string;
    requestedAmount: string;
    approvedAmount: string | null;
    allocatedAmount: string;
  }>;
  id: number;
  caseNumber: string;
  serviceCode: string;
  serviceDescription: string;
  icd10Code: string;
  clinicalJustification: string;
  requestedAmount: string;
  approvedAmount: string | null;
  status: string;
  provider: { code: string; nameAr: string; hisVendor: string };
  policy: {
    beneficiaryName: string;
    policyNumber: string;
    annualLimit: string;
    ledger?: { usedAmount: string; reservedAmount: string } | null;
  };
  fhirClaimPayload?: unknown;
  fhirResponsePayload?: unknown;
}

interface PayerBatch {
  id: number;
  batchNumber: string;
  status: string;
  claimCount: number;
  totalClaimedAmount: string;
  totalApprovedAmount: string;
  clearingFeeAmount?: string;
  provider: { code: string; nameAr: string; hisVendor: string };
  correction?: {
    correctionNumber: string;
    decision: string | null;
    history: { correctionNumber: string; clearingFeeAmount: string; netPayableAmount: string; decision: string | null }[];
    deliveryStatus: string;
    clearingFeeAmount: string;
    netPayableAmount: string;
  };
  settlement?: {
    disbursementNumber: string;
    bankTransferRef: string;
    paymentChannel: string;
    grossApprovedAmount: string;
    clearingFeeAmount: string;
    netPayableAmount: string;
    valueDate: string;
    fhirPaymentReconciliation?: unknown;
  } | null;
  claims: Array<{
    id: number;
    claimNumber: string;
    externalClaimId: string;
    claimedAmount: string;
    approvedAmount: string | null;
    adjudicationReason?: string | null;
    denialCode?: string | null;
    status: string;
    icd10Code: string;
  }>;
}

interface PayerAppeal {
  originalDisbursementNumber?: string | null;
  supplement?: { disbursementNumber: string; bankTransferRef: string; amount: string;
    results?: { sequence: number; action: "MATCHED" | "REVERSED" | "REFUNDED"; amount: string }[] } | null;
  id: number;
  appealNumber: string;
  externalAppealId: string;
  disputedAmount: string;
  approvedDeltaAmount: string | null;
  justification: string;
  decisionReason: string | null;
  status: string;
  provider: { code: string; nameAr: string; hisVendor: string };
  policy: {
    beneficiaryName: string;
    policyNumber: string;
    annualLimit: string;
    ledger?: { usedAmount: string; reservedAmount: string } | null;
  };
  claimEnvelope: {
    claimNumber: string;
    externalClaimId: string;
    claimedAmount: string;
    approvedAmount: string | null;
    status: string;
  };
  batch: { batchNumber: string };
}

interface PayerCommunication {
  id: number;
  communicationNumber: string;
  targetType: "PRE_AUTH" | "CLAIM" | "APPEAL";
  category: string;
  questionText: string;
  responseText: string | null;
  status: "OPEN" | "RESPONDED" | "CLOSED";
  attachments?: Array<{
    filename: string;
    contentType: string;
    sha256: string;
    sizeBytes: number;
    fileId?: string;
    referenceUrl?: string;
  }> | null;
  provider: { code: string; nameAr: string; hisVendor: string };
  preAuthCase?: { caseNumber: string } | null;
  claimEnvelope?: { claimNumber: string; externalClaimId: string } | null;
}

type ClaimReviewDraft = {
  status: "APPROVED" | "PARTIALLY_APPROVED" | "REJECTED";
  amount: string;
  reason: string;
  denialCode: string;
};

type BatchFilter = "ALL" | "PENDING" | "APPROVED" | "REJECTED";

const CLAIM_STATUS_LABEL: Record<string, string> = {
  RECEIVED: "قيد المراجعة",
  VALIDATED: "قيد المراجعة",
  APPROVED: "معتمدة",
  PARTIALLY_APPROVED: "معتمدة جزئيًا",
  REJECTED: "مرفوضة",
};

const isClaimReviewed = (status: string) =>
  status === "APPROVED" ||
  status === "PARTIALLY_APPROVED" ||
  status === "REJECTED";

function CorrectionForm({ batch, reload }: { batch: PayerBatch; reload: () => Promise<void> }) {
  const [fee, setFee] = useState("");
  const [net, setNet] = useState("");
  const [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [requestId] = useState(() => crypto.randomUUID());
  const settlement = batch.settlement;
  if (!settlement) return null;
  const labels: Record<string, string> = {
    APPLY_CORRECTION: "اعتُمد قبل الترحيل", RETURN: "أُعيد لاستكمال الأدلة",
    POST_CLOSING: "صُحح الاستحقاق بعد الإقفال دون حركة نقدية",
  };
  const history = batch.correction && <div className="w-full space-y-1 text-amber-200">
    {batch.correction.history.map((item, index) => <p key={item.correctionNumber}>
      التصحيح <bdi>#{index + 1} · {item.correctionNumber}</bdi> · رسوم {Money.formatLyd(item.clearingFeeAmount)}
      {" "}· صافٍ {Money.formatLyd(item.netPayableAmount)} · {item.decision ? labels[item.decision] : "بانتظار المراجعة المالية"}
    </p>)}
    <p>حالة إرسال آخر إشعار <bdi>{batch.correction.deliveryStatus}</bdi></p>
  </div>;
  if (batch.correction && !batch.correction.decision) return history;
  const approved = batch.correction?.history.slice().reverse().find(item => item.decision && item.decision !== "RETURN");
  const amount = /^(0|[1-9]\d{0,14})(\.\d{1,3})?$/;
  const expected = amount.test(fee) ? Money.decimal(batch.totalApprovedAmount).minus(fee) : null;
  const valid = expected && expected.gt(0) && amount.test(net) && expected.eq(net) &&
    (!Money.decimal(approved?.clearingFeeAmount ?? settlement.clearingFeeAmount).eq(fee) ||
      !Money.decimal(settlement.grossApprovedAmount).eq(batch.totalApprovedAmount)) &&
    reason.trim().length >= 10 && evidence.trim();
  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setMessage("");
    try {
      await clhApi.post(`/payer/claim-batches/${batch.id}/settlement-corrections`, {
        ...(batch.correction && { previousCorrectionNumber: batch.correction.correctionNumber }),
        correctionNumber: requestId, reason: reason.trim(), evidenceRef: evidence.trim(),
        clearingFeeAmount: Money.toDbString(fee), netPayableAmount: Money.toDbString(net),
      });
      setMessage("سُجّل الإشعار للإرسال إلى المؤسسة.");
      await reload();
    } catch (error) {
      setMessage((error as { response?: { data?: { message?: string } } }).response?.data?.message ||
        "تعذّر تأكيد الإرسال. أعد تحميل الدفعة للتحقق من الإشعار.");
    } finally {
      setBusy(false);
    }
  };
  const style = "block w-full rounded border border-slate-600 bg-slate-900 p-2";
  return <>{history}<details className="w-full text-sm">
    <summary className="cursor-pointer text-sky-300">إصدار إشعار تصحيح المبالغ</summary>
    <form onSubmit={send} className="mt-2 space-y-2">
      <p>المعتمد {Money.formatLyd(batch.totalApprovedAmount)} · الرسوم الأصلية {Money.formatLyd(settlement.clearingFeeAmount)}</p>
      <fieldset disabled={busy} className="grid gap-2 sm:grid-cols-2">
        <label>الرسوم المصححة<input className={style} dir="ltr" inputMode="decimal" value={fee} onChange={e => setFee(e.target.value)} /></label>
        <label>صافي الإيداع من البنك<input className={style} dir="ltr" inputMode="decimal" value={net} onChange={e => setNet(e.target.value)} /></label>
        <label>مرجع المستند<input className={style} maxLength={200} value={evidence} onChange={e => setEvidence(e.target.value)} /></label>
        <label>سبب التصحيح دون بيانات مرضى<input className={style} maxLength={200} minLength={10} value={reason} onChange={e => setReason(e.target.value)} /></label>
      </fieldset>
      {expected && <p>الصافي المتوقع {Money.formatLyd(expected)}</p>}
      <label className="block"><input type="checkbox" key={JSON.stringify([fee, net, reason, evidence])} required /> أؤكد مطابقة المستند. يرتبط الإشعار بآخر إصدار ولا ينفذ تحويلًا مصرفيًا.</label>
      <button disabled={!valid || busy} className="rounded bg-sky-700 px-3 py-2 disabled:opacity-40">إرسال التصحيح للمراجعة</button>
      {message && <p role="status">{message}</p>}
    </form>
  </details></>;
}

export const PayerPortalPage: React.FC = () => {
  const [preAuths, setPreAuths] = useState<PayerPreAuth[]>([]);
  const [batches, setBatches] = useState<PayerBatch[]>([]);
  const [appeals, setAppeals] = useState<PayerAppeal[]>([]);
  const [communications, setCommunications] = useState<PayerCommunication[]>([]);
  const [commTarget, setCommTarget] = useState<{
    targetType: "PRE_AUTH" | "CLAIM";
    preAuthCaseId?: number;
    claimEnvelopeId?: number;
    label: string;
  } | null>(null);
  const [commCategory, setCommCategory] = useState("CLINICAL_CLARIFICATION");
  const [commQuestion, setCommQuestion] = useState("");
  const [decisionReason, setDecisionReason] = useState(
    "مطابق للشروط السريرية والسقف الوطني المتاح",
  );
  const [serviceAmounts, setServiceAmounts] = useState<Record<string, string>>({});
  const [customAmounts, setCustomAmounts] = useState<Record<number, string>>({});
  const [savingSupplement, setSavingSupplement] = useState<number | null>(null);
  const [appealAmounts, setAppealAmounts] = useState<Record<number, string>>({});
  const [appealReason, setAppealReason] = useState(
    "اعتماد بعد مراجعة المستندات السريرية المرفقة",
  );
  const [settlementDrafts, setSettlementDrafts] = useState<
    Record<
      number,
      {
        bankTransferRef: string;
        paymentChannel: "BANK_TRANSFER" | "RTGS" | "SWIFT" | "LOCAL_CLEARING";
        valueDate: string;
        notes: string;
      }
    >
  >({});
  const [claimDecisions, setClaimDecisions] = useState<
    Record<number, ClaimReviewDraft>
  >({});
  const [batchFilters, setBatchFilters] = useState<Record<number, BatchFilter>>({});
  const [selectedClaimIds, setSelectedClaimIds] = useState<
    Record<number, boolean>
  >({});
  const [busyBatchId, setBusyBatchId] = useState<number | null>(null);
  const [fhirPreview, setFhirPreview] = useState<unknown | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadInbox = useCallback(async () => {
    try {
      const [paRes, batchRes, aplRes, commRes] = await Promise.all([
        clhApi.get<PayerPreAuth[]>("/payer/pre-auths"),
        clhApi.get<PayerBatch[]>("/payer/claim-batches"),
        clhApi.get<PayerAppeal[]>("/payer/appeals"),
        clhApi.get<PayerCommunication[]>("/payer/communications"),
      ]);
      setPreAuths(Array.isArray(paRes.data) ? paRes.data : []);
      setBatches(Array.isArray(batchRes.data) ? batchRes.data : []);
      setAppeals(Array.isArray(aplRes.data) ? aplRes.data : []);
      setCommunications(Array.isArray(commRes.data) ? commRes.data : []);
    } catch {
      setError("تعذر تحميل صندوق وارد الجهة الضامنة");
    }
  }, []);

  const handleSubmitCommunicationRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commTarget) return;
    setError(null);
    setMessage(null);
    try {
      await clhApi.post("/payer/communications", {
        targetType: commTarget.targetType,
        ...(commTarget.preAuthCaseId ? { preAuthCaseId: commTarget.preAuthCaseId } : {}),
        ...(commTarget.claimEnvelopeId ? { claimEnvelopeId: commTarget.claimEnvelopeId } : {}),
        category: commCategory,
        questionText: commQuestion,
      });
      setMessage(`تم إرسال طلب الاستيضاح الطبي لـ ${commTarget.label} وإشعار المستشفى`);
      setCommTarget(null);
      setCommQuestion("");
      await loadInbox();
    } catch {
      setError("تعذر إرسال طلب الاستيضاح");
    }
  };

  const downloadAttachment = async (id: number, fileId: string, filename: string) => {
    try {
      const res = await clhApi.get<Blob>(`/payer/communications/${id}/attachments/${fileId}`, { responseType: "blob" });
      const url = URL.createObjectURL(res.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError("تعذر تنزيل المرفق الطبي");
    }
  };

  const handleCloseCommunication = async (id: number) => {
    setError(null);
    setMessage(null);
    try {
      await clhApi.post(`/payer/communications/${id}/close`, {});
      setMessage(`تم إغلاق الاستيضاح #${id}`);
      await loadInbox();
    } catch {
      setError("تعذر إغلاق الاستيضاح");
    }
  };

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  const draftForClaim = (c: PayerBatch["claims"][number]): ClaimReviewDraft => {
    const existingDraft = claimDecisions[c.id];
    if (existingDraft) return existingDraft;
    const savedStatus: ClaimReviewDraft["status"] =
      c.status === "REJECTED"
        ? "REJECTED"
        : c.status === "PARTIALLY_APPROVED"
          ? "PARTIALLY_APPROVED"
          : "APPROVED";
    return {
      status: savedStatus,
      amount:
        c.approvedAmount != null
          ? Money.toDbString(c.approvedAmount)
          : Money.toDbString(c.claimedAmount),
      reason: c.adjudicationReason || "اعتماد وفق العقد الشبكي",
      denialCode: c.denialCode || "",
    };
  };

  const serviceDraft = (pa: PayerPreAuth) => {
    const rows = (pa.serviceLines ?? []).map((line) => {
      const key = `${pa.id}-${line.sequence}`;
      const value = serviceAmounts[key] ?? Money.toDbString(line.requestedAmount);
      const valid = /^\d+(?:\.\d{1,3})?$/.test(value) && Money.decimal(value).lte(line.requestedAmount);
      return { ...line, key, value, valid };
    });
    const total = rows.every((r) => r.valid) ? Money.sumMoney(...rows.map((r) => r.value)) : null;
    return { rows, total };
  };

  const handleDecidePreAuth = async (
    pa: PayerPreAuth,
    decision: "APPROVED" | "PARTIALLY_APPROVED" | "REJECTED",
  ) => {
    setError(null);
    setMessage(null);
    const { rows, total } = serviceDraft(pa);
    const chosenAmount = rows.length ? total : customAmounts[pa.id] ?? Money.toDbString(pa.requestedAmount);
    if (decisionReason.trim().length < 5) return setError("اكتب سبب القرار بخمسة أحرف على الأقل");
    if (decision !== "REJECTED") {
      if (!chosenAmount || !/^\d+(?:\.\d{1,3})?$/.test(chosenAmount) ||
          Money.decimal(chosenAmount).gt(pa.requestedAmount) || Money.decimal(chosenAmount).isZero())
        return setError("تحقق من مبالغ البنود أو اختر رفض الطلب بالكامل");
      decision = Money.decimal(chosenAmount).lt(pa.requestedAmount) ? "PARTIALLY_APPROVED" : "APPROVED";
    }
    try {
      await clhApi.post(`/payer/pre-auths/${pa.id}/decision`, {
        decision,
        ...(rows.length ? { serviceDecisions: rows.map(({ sequence, value }) => ({
          sequence, approvedAmount: decision === "REJECTED" ? "0.000" : Money.toDbString(value),
        })) } : {}),
        ...(decision !== "REJECTED" ? { approvedAmount: chosenAmount } : {}),
        decisionReason,
      });
      setMessage("تم تسجيل القرار التأميني وتحديث حجز السقف الوطني عبر المنصة");
      await loadInbox();
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر اعتماد القرار",
      );
    }
  };

  const handleReviewSingleClaim = async (
    batch: PayerBatch,
    claim: PayerBatch["claims"][number],
    override?: Partial<ClaimReviewDraft> & { resetToPending?: boolean },
  ) => {
    setError(null);
    setMessage(null);
    setBusyBatchId(batch.id);
    try {
      const draft = { ...draftForClaim(claim), ...override };
      const payload = override?.resetToPending
        ? { status: "VALIDATED" }
        : {
            status: draft.status,
            ...(draft.status === "REJECTED"
              ? { denialCode: draft.denialCode.trim() || undefined }
              : { approvedAmount: draft.amount || Money.toDbString(claim.claimedAmount) }),
            reason: draft.reason.trim() || "اعتماد وفق العقد الشبكي",
          };
      await clhApi.post(
        `/payer/claim-batches/${batch.id}/claims/${claim.id}/review`,
        payload,
      );
      setMessage(
        override?.resetToPending
          ? `تمت إعادة المطالبة ${claim.externalClaimId} لقيد المراجعة`
          : `تم حفظ قرار المطالبة ${claim.externalClaimId} داخل الدفعة دون إغلاقها`,
      );
      await loadInbox();
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر حفظ قرار المطالبة",
      );
    } finally {
      setBusyBatchId(null);
    }
  };

  const handleBulkReviewSelected = async (
    batch: PayerBatch,
    targetStatus: "APPROVED" | "REJECTED",
  ) => {
    const selected = batch.claims.filter((c) => selectedClaimIds[c.id]);
    if (selected.length === 0) {
      setError("يرجى تحديد مطالبة واحدة على الأقل أولًا");
      return;
    }
    setError(null);
    setMessage(null);
    setBusyBatchId(batch.id);
    try {
      for (const claim of selected) {
        const draft = draftForClaim(claim);
        await clhApi.post(
          `/payer/claim-batches/${batch.id}/claims/${claim.id}/review`,
          targetStatus === "REJECTED"
            ? {
                status: "REJECTED",
                reason:
                  draft.reason === "اعتماد وفق العقد الشبكي"
                    ? "مرفوضة بعد المراجعة الطبية"
                    : draft.reason,
                denialCode: draft.denialCode.trim() || "CLINICAL_DENIAL",
              }
            : {
                status: "APPROVED",
                approvedAmount: Money.toDbString(claim.claimedAmount),
                reason: draft.reason || "اعتماد وفق العقد الشبكي",
              },
        );
      }
      setSelectedClaimIds((prev) => {
        const next = { ...prev };
        for (const c of selected) delete next[c.id];
        return next;
      });
      setMessage(
        `تم حفظ قرار (${selected.length}) مطالبة محددة بنجاح — يمكنك متابعة بقية المطالبات قبل الإقفال النهائي`,
      );
      await loadInbox();
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر حفظ المراجعة الجماعية للمطالبات المحددة",
      );
    } finally {
      setBusyBatchId(null);
    }
  };

  const settleSupplement = async (event: React.FormEvent<HTMLFormElement>, ap: PayerAppeal) => {
    event.preventDefault();
    if (savingSupplement !== null) return;
    const form = new FormData(event.currentTarget);
    const bankTransferRef = String(form.get("bankTransferRef") ?? "").trim();
    const valueDate = String(form.get("valueDate") ?? "");
    setError(null);
    setMessage(null);
    setSavingSupplement(ap.id);
    try {
      await clhApi.post(`/payer/appeals/${ap.id}/settle`, { bankTransferRef, valueDate });
      setMessage("سُجّلت حوالة الطعن المستقلة وأُرسلت للمطابقة");
      await loadInbox();
    } catch (err: unknown) {
      setError((err as { response?: { data?: { message?: string } } })?.response?.data?.message ||
        "تعذر تسجيل الحوالة التكميلية. راجع المرجع وأعد المحاولة بالبيانات نفسها.");
    } finally {
      setSavingSupplement(null);
    }
  };

  const handleDecideAppeal = async (
    ap: PayerAppeal,
    decision: "APPROVED" | "PARTIALLY_APPROVED" | "REJECTED",
  ) => {
    setError(null);
    setMessage(null);
    const chosenDelta = appealAmounts[ap.id] ?? Money.toDbString(ap.disputedAmount);
    if (decision !== "REJECTED") {
      if (!/^(0|[1-9]\d{0,14})(\.\d{1,3})?$/.test(chosenDelta) ||
          !Money.decimal(chosenDelta).gt(0) || Money.decimal(chosenDelta).gt(ap.disputedAmount)) {
        setError("أدخل مبلغًا موجبًا لا يتجاوز المبلغ المتنازع عليه بثلاث خانات عشرية كحد أقصى");
        return;
      }
      decision = Money.decimal(chosenDelta).lt(ap.disputedAmount) ? "PARTIALLY_APPROVED" : "APPROVED";
    }
    try {
      await clhApi.post(`/payer/appeals/${ap.id}/decision`, {
        decision,
        ...(decision !== "REJECTED" ? { approvedDeltaAmount: chosenDelta } : {}),
        decisionReason: appealReason,
      });
      setMessage(`تم البت في الطعن ${ap.appealNumber} وتحديث رصيد السقف الوطني`);
      await loadInbox();
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر اعتماد قرار الطعن",
      );
    }
  };

  const handleSettleBatch = async (batch: PayerBatch) => {
    const draft = settlementDrafts[batch.id] ?? {
      bankTransferRef: `TR-${batch.id}-${Date.now()}`,
      paymentChannel: "BANK_TRANSFER" as const,
      valueDate: new Date().toISOString().slice(0, 10),
      notes: "",
    };
    setError(null);
    setMessage(null);
    setBusyBatchId(batch.id);
    try {
      await clhApi.post(`/payer/claim-batches/${batch.id}/settle`, {
        bankTransferRef: draft.bankTransferRef,
        paymentChannel: draft.paymentChannel,
        valueDate: draft.valueDate,
        ...(draft.notes.trim() ? { notes: draft.notes.trim() } : {}),
      });
      setMessage(
        `تمت التسوية البنكية للدفعة ${batch.batchNumber} وإصدار FHIR PaymentReconciliation`,
      );
      await loadInbox();
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر تنفيذ التسوية البنكية للدفعة",
      );
    } finally {
      setBusyBatchId(null);
    }
  };

  const handleAdjudicateBatch = async (batch: PayerBatch) => {
    setError(null);
    setMessage(null);
    setBusyBatchId(batch.id);
    try {
      await clhApi.post(`/payer/claim-batches/${batch.id}/adjudicate`, {
        decisions: batch.claims.map((c) => {
          const entry = draftForClaim(c);
          return {
            claimId: c.id,
            status: entry.status,
            ...(entry.status === "REJECTED"
              ? { denialCode: entry.denialCode.trim() || undefined }
              : { approvedAmount: entry.amount || Money.toDbString(c.claimedAmount) }),
            reason: entry.reason || "اعتماد وتسوية وفق العقد الشبكي والتسعيرة الوطنية",
          };
        }),
      });
      setMessage(`تمت تسوية الدفعة ${batch.batchNumber} وإصدار FHIR ClaimResponse وإرسال الإشعار للمستشفى`);
      await loadInbox();
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر تسوية الدفعة",
      );
    } finally {
      setBusyBatchId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="nchic-card rounded-2xl p-5 md:p-6 space-y-5 border-t-4 border-t-emerald-500">
        <div className="flex flex-wrap items-center gap-3.5">
          <div className="p-3 rounded-2xl bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 shrink-0">
            <Landmark className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-base md:text-lg font-extrabold text-slate-100">
              بوابة مراجعة الجهة الضامنة / صندوق التأمين الصحي العام (Payer / PHIF Portal)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              عرض موحد للمطالبات والموافقات الواردة من جميع المستشفيات المتعاقدة مع عزل كامل لملفات الشركات الأخرى
            </p>
          </div>
        </div>

        {/* Live Payer Inbox KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 nchic-kpi-sky">
            <div className="text-slate-400">الموافقات المسبقة الواردة</div>
            <div className="text-xl font-extrabold text-sky-400 font-mono tabular-nums mt-0.5">
              {preAuths.length}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 nchic-kpi-emerald">
            <div className="text-slate-400">دفعات المطالبات</div>
            <div className="text-xl font-extrabold text-emerald-400 font-mono tabular-nums mt-0.5">
              {batches.length}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 nchic-kpi-amber">
            <div className="text-slate-400">الطعون التأمينية</div>
            <div className="text-xl font-extrabold text-amber-400 font-mono tabular-nums mt-0.5">
              {appeals.length}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 nchic-kpi-indigo">
            <div className="text-slate-400">الاستيضاحات والمراسلات</div>
            <div className="text-xl font-extrabold text-indigo-400 font-mono tabular-nums mt-0.5">
              {communications.length}
            </div>
          </div>
        </div>
      </div>

      {message && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/50 px-4 py-3 text-xs text-emerald-300 font-medium">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-4 py-3 text-xs text-rose-300 font-medium">
          {error}
        </div>
      )}

      <div className="nchic-card rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-200">
            صندوق وارد الموافقات المسبقة العابر للمستشفيات ({preAuths.length})
          </h3>
          <input
            value={decisionReason}
            onChange={(e) => setDecisionReason(e.target.value)}
            placeholder="سبب القرار الإلزامي..."
            className="w-full md:w-96 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
          />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-2">رقم الحالة</th>
                <th className="py-2">المستشفى / النظام</th>
                <th className="py-2">المستفيد والسقف</th>
                <th className="py-2">المطلوب / المعتمد</th>
                <th className="py-2">الحالة</th>
                <th className="py-2">إجراء الضامن</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {preAuths.map((pa) => {
                const { rows, total } = serviceDraft(pa);
                const usedPlusReserved = Money.sumMoney(
                  pa.policy.ledger?.usedAmount ?? 0,
                  pa.policy.ledger?.reservedAmount ?? 0,
                );
                const remaining = Money.decimal(pa.policy.annualLimit).minus(usedPlusReserved);
                return (
                  <tr key={pa.id}>
                    <td className="py-2 font-mono">
                      <div>{pa.caseNumber}</div>
                      <button
                        onClick={() =>
                          setFhirPreview(pa.fhirResponsePayload || pa.fhirClaimPayload)
                        }
                        className="mt-1 inline-flex items-center gap-1 text-[10px] text-sky-400 hover:underline"
                      >
                        <Eye className="h-3 w-3" /> FHIR
                      </button>
                    </td>
                    <td className="py-2">
                      {pa.provider?.nameAr}{" "}
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-sky-300">
                        {pa.provider?.hisVendor}
                      </span>
                    </td>
                    <td className="py-2">
                      <div>{pa.policy?.beneficiaryName}</div>
                      <div className="text-[10px] text-slate-400">
                        السقف: {Money.formatLyd(pa.policy.annualLimit)} · المتاح:{" "}
                        {Money.formatLyd(remaining.lt(0) ? 0 : remaining)}
                      </div>
                    </td>
                    <td className="py-2">
                      <div>المطلوب: {Money.formatLyd(pa.requestedAmount)}</div>
                      {rows.length > 0 && (
                        <div className="mt-2 space-y-2">
                          {pa.status === "PENDING" && <p className="text-slate-400">أدخل صفرًا لرفض خدمة</p>}
                          {rows.map((row) => (
                            <label key={row.key} className="flex flex-wrap items-center gap-2">
                              <bdi>{row.serviceCode}</bdi>
                              <span>{Money.formatLyd(row.requestedAmount)}</span>
                              {pa.status === "PENDING" ? (
                                <input aria-label={`المعتمد للخدمة ${row.serviceCode}`} dir="ltr"
                                  inputMode="decimal" aria-invalid={!row.valid} value={row.value}
                                  onChange={(e) => setServiceAmounts((prev) => ({ ...prev, [row.key]: e.target.value }))}
                                  className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono aria-invalid:border-rose-400" />
                              ) : (
                                <span>اعتمد {Money.formatLyd(row.approvedAmount)} · خُصص {Money.formatLyd(row.allocatedAmount)}</span>
                              )}
                            </label>
                          ))}
                          {pa.status === "PENDING" && <p aria-live="polite">{total === null
                            ? "راجع الحد الأقصى لكل بند ودقة المبلغ" : `مجموع الاعتماد ${Money.formatLyd(total)}`}</p>}
                        </div>
                      )}
                      {!rows.length && pa.status === "PENDING" && (
                        <input
                          value={customAmounts[pa.id] ?? Money.toDbString(pa.requestedAmount)}
                          onChange={(e) =>
                            setCustomAmounts((prev) => ({
                              ...prev,
                              [pa.id]: e.target.value,
                            }))
                          }
                          className="mt-1 w-24 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] font-mono"
                        />
                      )}
                    </td>
                    <td className="py-2">{pa.status}</td>
                    <td className="py-2">
                      {pa.status === "PENDING" ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            disabled={!!rows.length && (!total || Money.decimal(total).isZero())}
                            onClick={() => void handleDecidePreAuth(pa, "APPROVED")}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-white"
                          >
                            <Check className="h-3.5 w-3.5" /> {rows.length ? "اعتماد البنود" : "اعتماد"}
                          </button>
                          <button
                            onClick={() => void handleDecidePreAuth(pa, "REJECTED")}
                            className="inline-flex items-center gap-1 rounded-lg bg-rose-600 hover:bg-rose-500 px-2.5 py-1 text-white"
                          >
                            <X className="h-3.5 w-3.5" /> {rows.length ? "رفض الكل" : "رفض"}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setCommTarget({
                                targetType: "PRE_AUTH",
                                preAuthCaseId: pa.id,
                                label: pa.caseNumber,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-950/50 px-2 py-1 text-amber-200"
                          >
                            طلب استيضاح
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            setCommTarget({
                              targetType: "PRE_AUTH",
                              preAuthCaseId: pa.id,
                              label: pa.caseNumber,
                            })
                          }
                          className="text-[11px] text-amber-300 hover:underline"
                        >
                          طلب استيضاح
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <h3 className="text-sm font-semibold text-slate-200">
          دفعات المطالبات الواردة للبت ({batches.length})
        </h3>
        {batches.map((b) => {
          const pendingAppeal = appeals.some((a) => a.batch.batchNumber === b.batchNumber &&
            ["SUBMITTED", "UNDER_REVIEW"].includes(a.status));
          const activeFilter = batchFilters[b.id] ?? "ALL";
          const reviewedCount = b.claims.filter((c) => isClaimReviewed(c.status)).length;
          const approvedCount = b.claims.filter((c) => c.status === "APPROVED").length;
          const partialCount = b.claims.filter((c) => c.status === "PARTIALLY_APPROVED").length;
          const rejectedCount = b.claims.filter((c) => c.status === "REJECTED").length;
          const pendingCount = b.claims.length - reviewedCount;
          const projectedApprovedTotal = b.claims.reduce((acc, c) => {
            const st = draftForClaim(c);
            if (st.status === "REJECTED") return acc;
            return Money.sumMoney(acc, st.amount || "0");
          }, "0.000");

          const visibleClaims = b.claims.filter((c) => {
            if (activeFilter === "PENDING") return !isClaimReviewed(c.status);
            if (activeFilter === "APPROVED") {
              return c.status === "APPROVED" || c.status === "PARTIALLY_APPROVED";
            }
            if (activeFilter === "REJECTED") return c.status === "REJECTED";
            return true;
          });

          const allVisibleSelected =
            visibleClaims.length > 0 &&
            visibleClaims.every((c) => selectedClaimIds[c.id]);

          return (
            <div
              key={b.id}
              className="rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="font-bold text-slate-100">
                    {b.batchNumber} · {b.provider.nameAr} ({b.provider.hisVendor})
                  </div>
                  <div className="text-slate-400">
                    عدد المطالبات: {b.claimCount} · إجمالي المطالب:{" "}
                    {Money.formatLyd(b.totalClaimedAmount)} · المعتمد المحتسب:{" "}
                    <span className="text-emerald-300 font-semibold">
                      {Money.formatLyd(projectedApprovedTotal)}
                    </span>{" "}
                    · الحالة: {b.status}
                  </div>
                  {b.status === "ROUTED_TO_PAYER" && (
                    <div className="flex flex-wrap gap-2 text-[11px] pt-0.5">
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200">
                        محسوم: {reviewedCount} / {b.claims.length}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-emerald-950/70 text-emerald-300">
                        معتمدة: {approvedCount}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-amber-950/70 text-amber-300">
                        جزئية: {partialCount}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-rose-950/70 text-rose-300">
                        مرفوضة: {rejectedCount}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-sky-950/70 text-sky-300">
                        قيد المراجعة: {pendingCount}
                      </span>
                    </div>
                  )}
                </div>
                {b.status === "ROUTED_TO_PAYER" && (
                  <button
                    type="button"
                    disabled={busyBatchId === b.id}
                    onClick={() => void handleAdjudicateBatch(b)}
                    className="rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-3.5 py-2 font-semibold text-white"
                  >
                    إقفال واعتماد التسوية النهائية وإرسال ERA ({b.claims.length})
                  </button>
                )}
              </div>

              {pendingAppeal && <p className="text-amber-300">التسوية معلّقة حتى البت في طعون الدفعة.</p>}
              {b.status === "ADJUDICATED" && !pendingAppeal &&
                Money.decimal(b.totalApprovedAmount).gt(0) &&
                !b.settlement && (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3 space-y-2">
                    <div className="font-semibold text-emerald-300">
                      التسوية البنكية (إجمالي المعتمد: {Money.formatLyd(b.totalApprovedAmount)}{" "}
                      · عمولة المقاصة: {Money.formatLyd(b.clearingFeeAmount ?? 0)} · الصافي
                      للتحويل:{" "}
                      {Money.formatLyd(
                        Money.decimal(b.totalApprovedAmount)
                          .minus(Money.decimal(b.clearingFeeAmount ?? 0))
                          .lt(0)
                          ? 0
                          : Money.decimal(b.totalApprovedAmount).minus(
                              Money.decimal(b.clearingFeeAmount ?? 0),
                            ),
                      )}
                      )
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label={`قناة التحويل ${b.batchNumber}`}
                        value={settlementDrafts[b.id]?.paymentChannel ?? "BANK_TRANSFER"}
                        onChange={(e) =>
                          setSettlementDrafts((prev) => ({
                            ...prev,
                            [b.id]: {
                              bankTransferRef:
                                prev[b.id]?.bankTransferRef ?? `TR-${b.id}-01`,
                              valueDate:
                                prev[b.id]?.valueDate ??
                                new Date().toISOString().slice(0, 10),
                              notes: prev[b.id]?.notes ?? "",
                              paymentChannel: e.target.value as
                                | "BANK_TRANSFER"
                                | "RTGS"
                                | "SWIFT"
                                | "LOCAL_CLEARING",
                            },
                          }))
                        }
                        className="rounded border border-slate-700 bg-slate-950 px-2 py-1"
                      >
                        <option value="BANK_TRANSFER">BANK_TRANSFER</option>
                        <option value="RTGS">RTGS</option>
                        <option value="SWIFT">SWIFT</option>
                        <option value="LOCAL_CLEARING">LOCAL_CLEARING</option>
                      </select>
                      <input
                        aria-label={`مرجع الحوالة البنكية ${b.batchNumber}`}
                        value={
                          settlementDrafts[b.id]?.bankTransferRef ?? `TR-${b.id}-01`
                        }
                        onChange={(e) =>
                          setSettlementDrafts((prev) => ({
                            ...prev,
                            [b.id]: {
                              paymentChannel:
                                prev[b.id]?.paymentChannel ?? "BANK_TRANSFER",
                              valueDate:
                                prev[b.id]?.valueDate ??
                                new Date().toISOString().slice(0, 10),
                              notes: prev[b.id]?.notes ?? "",
                              bankTransferRef: e.target.value,
                            },
                          }))
                        }
                        placeholder="مرجع الحوالة البنكية"
                        className="w-44 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono"
                      />
                      <input
                        type="date"
                        aria-label={`تاريخ الاستحقاق ${b.batchNumber}`}
                        value={
                          settlementDrafts[b.id]?.valueDate ??
                          new Date().toISOString().slice(0, 10)
                        }
                        onChange={(e) =>
                          setSettlementDrafts((prev) => ({
                            ...prev,
                            [b.id]: {
                              paymentChannel:
                                prev[b.id]?.paymentChannel ?? "BANK_TRANSFER",
                              bankTransferRef:
                                prev[b.id]?.bankTransferRef ?? `TR-${b.id}-01`,
                              notes: prev[b.id]?.notes ?? "",
                              valueDate: e.target.value,
                            },
                          }))
                        }
                        className="rounded border border-slate-700 bg-slate-950 px-2 py-1"
                      />
                      <button
                        type="button"
                        disabled={busyBatchId === b.id}
                        onClick={() => void handleSettleBatch(b)}
                        className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1 font-semibold text-white"
                      >
                        تنفيذ التسوية البنكية
                      </button>
                    </div>
                  </div>
                )}

              {b.settlement && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/30 bg-sky-950/20 px-3 py-2 text-[11px]">
                  <span className="text-sky-200">
                    مسوّاة بنكيًا: {b.settlement.disbursementNumber} ·{" "}
                    {b.settlement.paymentChannel} · المرجع{" "}
                    <span className="font-mono">{b.settlement.bankTransferRef}</span> · الصافي:{" "}
                    {Money.formatLyd(b.settlement.netPayableAmount)}
                  </span>
                  <CorrectionForm key={b.correction?.correctionNumber ?? b.id} batch={b} reload={loadInbox} />
                  {Boolean(b.settlement.fhirPaymentReconciliation) && (
                    <button
                      type="button"
                      onClick={() =>
                        setFhirPreview(b.settlement?.fhirPaymentReconciliation ?? null)
                      }
                      className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                    >
                      <Eye className="h-3 w-3" /> FHIR PaymentReconciliation
                    </button>
                  )}
                </div>
              )}

              {b.status === "ROUTED_TO_PAYER" && (
                <div className="space-y-2 border-t border-slate-800 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          ["ALL", "الكل"],
                          ["PENDING", `قيد المراجعة (${pendingCount})`],
                          ["APPROVED", `المعتمدة (${approvedCount + partialCount})`],
                          ["REJECTED", `المرفوضة (${rejectedCount})`],
                        ] as Array<[BatchFilter, string]>
                      ).map(([filterKey, label]) => (
                        <button
                          key={filterKey}
                          type="button"
                          onClick={() =>
                            setBatchFilters((prev) => ({ ...prev, [b.id]: filterKey }))
                          }
                          className={`rounded-lg px-2.5 py-1 text-[11px] border ${
                            activeFilter === filterKey
                              ? "border-indigo-400 bg-indigo-950/60 text-indigo-200 font-semibold"
                              : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedClaimIds((prev) => {
                            const next = { ...prev };
                            for (const c of visibleClaims) {
                              next[c.id] = !allVisibleSelected;
                            }
                            return next;
                          });
                        }}
                        className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                      >
                        {allVisibleSelected ? "إلغاء تحديد الظاهر" : "تحديد الظاهر"}
                      </button>
                      <button
                        type="button"
                        disabled={busyBatchId === b.id}
                        onClick={() => void handleBulkReviewSelected(b, "APPROVED")}
                        className="rounded border border-emerald-500/40 bg-emerald-950/60 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-900/60 disabled:opacity-50"
                      >
                        اعتماد المحددة (حفظ)
                      </button>
                      <button
                        type="button"
                        disabled={busyBatchId === b.id}
                        onClick={() => void handleBulkReviewSelected(b, "REJECTED")}
                        className="rounded border border-rose-500/40 bg-rose-950/60 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-900/60 disabled:opacity-50"
                      >
                        رفض المحددة (حفظ)
                      </button>
                    </div>
                  </div>

                  {visibleClaims.map((c) => {
                    const st = draftForClaim(c);
                    const savedBadge = CLAIM_STATUS_LABEL[c.status] ?? c.status;
                    return (
                      <div
                        key={c.id}
                        className="flex flex-wrap items-center gap-2 bg-slate-900/70 rounded-lg p-2.5 border border-slate-800/80"
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(selectedClaimIds[c.id])}
                          onChange={(e) =>
                            setSelectedClaimIds((prev) => ({
                              ...prev,
                              [c.id]: e.target.checked,
                            }))
                          }
                          aria-label={`تحديد المطالبة ${c.externalClaimId}`}
                        />
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                            c.status === "APPROVED"
                              ? "bg-emerald-950 text-emerald-300 border border-emerald-500/30"
                              : c.status === "PARTIALLY_APPROVED"
                                ? "bg-amber-950 text-amber-300 border border-amber-500/30"
                                : c.status === "REJECTED"
                                  ? "bg-rose-950 text-rose-300 border border-rose-500/30"
                                  : "bg-slate-800 text-slate-300"
                          }`}
                        >
                          {savedBadge}
                        </span>
                        <span className="font-mono text-slate-200">{c.externalClaimId}</span>
                        <span className="text-slate-400">
                          ({c.icd10Code}) — {Money.formatLyd(c.claimedAmount)}
                        </span>
                        <select
                          value={st.status}
                          onChange={(e) =>
                            setClaimDecisions((prev) => ({
                              ...prev,
                              [c.id]: {
                                ...st,
                                status: e.target.value as ClaimReviewDraft["status"],
                              },
                            }))
                          }
                          className="rounded border border-slate-700 bg-slate-950 px-2 py-1"
                        >
                          <option value="APPROVED">APPROVED</option>
                          <option value="PARTIALLY_APPROVED">PARTIALLY_APPROVED</option>
                          <option value="REJECTED">REJECTED</option>
                        </select>
                        {st.status !== "REJECTED" ? (
                          <input
                            value={st.amount}
                            onChange={(e) =>
                              setClaimDecisions((prev) => ({
                                ...prev,
                                [c.id]: { ...st, amount: e.target.value },
                              }))
                            }
                            aria-label={`المبلغ المعتمد ${c.externalClaimId}`}
                            className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono"
                          />
                        ) : (
                          <input
                            value={st.denialCode}
                            onChange={(e) =>
                              setClaimDecisions((prev) => ({
                                ...prev,
                                [c.id]: { ...st, denialCode: e.target.value },
                              }))
                            }
                            placeholder="رمز الرفض (مثال: NCOV)"
                            className="w-32 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono"
                          />
                        )}
                        <input
                          value={st.reason}
                          onChange={(e) =>
                            setClaimDecisions((prev) => ({
                              ...prev,
                              [c.id]: { ...st, reason: e.target.value },
                            }))
                          }
                          className="min-w-44 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1"
                          placeholder="سبب البت..."
                        />
                        <button
                          type="button"
                          disabled={busyBatchId === b.id}
                          onClick={() => void handleReviewSingleClaim(b, c)}
                          className="rounded border border-sky-500/40 bg-sky-950/60 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-900/60 disabled:opacity-50"
                        >
                          حفظ القرار
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCommTarget({
                              targetType: "CLAIM",
                              claimEnvelopeId: c.id,
                              label: c.externalClaimId,
                            })
                          }
                          className="rounded border border-amber-500/40 bg-amber-950/40 px-2 py-1 text-[11px] text-amber-200 hover:bg-amber-900/40"
                        >
                          طلب استيضاح
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-200">
            صندوق الطعون الواردة ({appeals.length})
          </h3>
          <input
            value={appealReason}
            onChange={(e) => setAppealReason(e.target.value)}
            placeholder="سبب البت في الطعن..."
            className="w-full md:w-96 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
          />
        </div>
        {appeals.length === 0 ? (
          <div className="text-xs text-slate-400">لا توجد طعون واردة حاليًا.</div>
        ) : (
          <div className="space-y-2">
            {appeals.map((ap) => (
              <div
                key={ap.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs"
              >
                <div className="space-y-1">
                  <div className="font-bold text-slate-100">
                    {ap.appealNumber} · {ap.claimEnvelope.externalClaimId} · {ap.provider.nameAr}
                  </div>
                  <div className="text-slate-400">
                    المتنازع عليه: {Money.formatLyd(ap.disputedAmount)} · المبرر: {ap.justification} ·
                    الحالة: {ap.status}
                  </div>
                </div>
                {ap.originalDisbursementNumber && (
                  <div className="w-full space-y-2 rounded-lg border border-sky-800 p-3">
                    <p>طعن تكميلي على الحوالة <bdi>{ap.originalDisbursementNumber}</bdi></p>
                    {ap.supplement ? (
                      <div>
                        <p>حوالة تكميلية مسجلة · <bdi>{ap.supplement.bankTransferRef}</bdi> · {Money.formatLyd(ap.supplement.amount)}</p>
                        {ap.supplement.results?.length ? (
                          <ol className="mt-2 space-y-1 text-xs">
                            {ap.supplement.results.map(result => (
                              <li key={result.sequence}>#{result.sequence} · {({
                                MATCHED: "طابقت المؤسسة الحوالة", REVERSED: "عكست المؤسسة المطابقة", REFUNDED: "ردّت المؤسسة مبلغًا",
                              })[result.action]} · {Money.formatLyd(result.amount)}</li>
                            ))}
                          </ol>
                        ) : <p>بانتظار نتيجة المطابقة من المؤسسة</p>}
                      </div>
                    ) : (ap.status === "APPROVED" || ap.status === "PARTIALLY_APPROVED") && (
                      <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => void settleSupplement(event, ap)}>
                        <span>الزيادة المعتمدة {Money.formatLyd(ap.approvedDeltaAmount)}</span>
                        <input required dir="ltr" name="bankTransferRef" minLength={5} maxLength={200}
                          aria-label="مرجع الحوالة التكميلية" placeholder="مرجع تحويل مستقل"
                          className="rounded border border-slate-700 bg-slate-900 p-2" />
                        <input required type="date" name="valueDate" aria-label="تاريخ الحوالة التكميلية"
                          className="rounded border border-slate-700 bg-slate-900 p-2" />
                        <label><input type="checkbox" required /> تحققت من تنفيذ التحويل البنكي</label>
                        <button disabled={savingSupplement !== null} className="rounded bg-sky-700 p-2">تسجيل حوالة الطعن</button>
                      </form>
                    )}
                  </div>
                )}
                {(ap.status === "SUBMITTED" || ap.status === "UNDER_REVIEW") && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      aria-label={`مبلغ قبول الطعن ${ap.appealNumber}`}
                      value={appealAmounts[ap.id] ?? Money.toDbString(ap.disputedAmount)}
                      onChange={(e) =>
                        setAppealAmounts((prev) => ({
                          ...prev,
                          [ap.id]: e.target.value,
                        }))
                      }
                      className="w-24 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => void handleDecideAppeal(ap, "APPROVED")}
                      className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-white"
                    >
                      قبول الطعن
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDecideAppeal(ap, "REJECTED")}
                      className="rounded-lg bg-rose-600 hover:bg-rose-500 px-2.5 py-1 text-white"
                    >
                      رفض الطعن
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {commTarget && (
        <form
          onSubmit={handleSubmitCommunicationRequest}
          className="rounded-2xl border border-amber-500/40 bg-slate-900/90 p-5 space-y-3 text-xs"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-amber-200">
              إرسال طلب استيضاح طبي (FHIR CommunicationRequest) — {commTarget.label}
            </h3>
            <button
              type="button"
              onClick={() => setCommTarget(null)}
              className="rounded border border-slate-700 px-2 py-0.5 text-slate-300"
            >
              إلغاء
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <select
              value={commCategory}
              onChange={(e) => setCommCategory(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            >
              <option value="CLINICAL_CLARIFICATION">توضيح سريري (CLINICAL_CLARIFICATION)</option>
              <option value="MISSING_ATTACHMENT">مرفق طبي ناقص (MISSING_ATTACHMENT)</option>
              <option value="CODING_VERIFY">تحقق من الترميز ICD-10 (CODING_VERIFY)</option>
            </select>
            <input
              required
              value={commQuestion}
              onChange={(e) => setCommQuestion(e.target.value)}
              placeholder="نص السؤال أو المستند المطلوب من المستشفى..."
              className="md:col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
          </div>
          <button
            type="submit"
            className="rounded-lg bg-amber-600 hover:bg-amber-500 px-4 py-1.5 font-semibold text-white"
          >
            إرسال الاستيضاح للمستشفى
          </button>
        </form>
      )}

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <h3 className="text-sm font-semibold text-slate-200">
          صندوق الاستيضاحات والمرفقات الطبية ({communications.length})
        </h3>
        {communications.length === 0 ? (
          <div className="text-xs text-slate-400">لا توجد استيضاحات مسجلة حاليًا.</div>
        ) : (
          <div className="space-y-2 text-xs">
            {communications.map((cm) => (
              <div
                key={cm.id}
                className="rounded-xl border border-slate-800 bg-slate-950 p-3 space-y-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-slate-100">
                    {cm.communicationNumber} · {cm.provider.nameAr} · {cm.category}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-amber-200">
                      {cm.status}
                    </span>
                    {cm.status !== "CLOSED" && (
                      <button
                        type="button"
                        onClick={() => void handleCloseCommunication(cm.id)}
                        className="rounded bg-slate-800 hover:bg-slate-700 px-2.5 py-0.5 text-slate-200"
                      >
                        إغلاق الاستيضاح
                      </button>
                    )}
                  </div>
                </div>
                <div className="text-slate-300">السؤال: {cm.questionText}</div>
                {cm.responseText && (
                  <div className="text-emerald-300">
                    رد المستشفى: {cm.responseText}
                    {cm.attachments?.length ? (
                      <span className="mr-2 font-mono text-[11px] text-sky-300">
                        {cm.attachments.map((a, index) => a.fileId ? (
                          <button key={index} type="button" className="mx-1 underline"
                            onClick={() => void downloadAttachment(cm.id, a.fileId!, a.filename)}>
                            {a.filename}
                          </button>
                        ) : a.referenceUrl?.startsWith("https://") ? (
                          <a key={index} className="mx-1 underline" href={a.referenceUrl}
                            target="_blank" rel="noopener noreferrer">{a.filename}</a>
                        ) : <span key={index}>{a.filename} (المحتوى غير متاح) </span>)}
                      </span>
                    ) : null}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {Boolean(fhirPreview) && (
        <div className="rounded-2xl border border-sky-500/40 bg-slate-950 p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold text-sky-300">معاينة حمولة HL7 FHIR R4</span>
            <button
              onClick={() => setFhirPreview(null)}
              className="rounded border border-slate-700 px-2 py-0.5 text-slate-300"
            >
              إغلاق
            </button>
          </div>
          <pre dir="ltr" className="max-h-72 overflow-auto text-[11px] text-slate-200">
            {JSON.stringify(fhirPreview, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
};
