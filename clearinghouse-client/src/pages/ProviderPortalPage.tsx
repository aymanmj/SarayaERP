import React, { useCallback, useEffect, useState } from "react";
import { Building2, CheckCircle2, Eye, FileSpreadsheet, Send } from "lucide-react";
import { clhApi } from "../api/client";
import { Money } from "../utils/money";

interface EligibilityResult {
  eligible: boolean;
  contractCode: string;
  payer: { code: string; nameAr: string; payerType: string };
  beneficiary: {
    beneficiaryName: string;
    nationalId: string;
    memberNumber: string;
    policyNumber: string;
  };
  coverage: {
    annualLimit: string;
    usedAmount: string;
    reservedAmount: string;
    remainingAmount: string;
    copayPercent: string;
  };
}

interface ProviderPreAuth {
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
  requestedAmount: string;
  approvedAmount: string | null;
  status: string;
  payer: { code: string; nameAr: string };
  policy: { beneficiaryName: string; policyNumber: string; memberNumber: string };
  fhirClaimPayload?: unknown;
  fhirResponsePayload?: unknown;
}

interface ProviderBatch {
  id: number;
  batchNumber: string;
  externalBatchId: string;
  status: string;
  claimCount: number;
  totalClaimedAmount: string;
  totalApprovedAmount: string;
  clearingFeeAmount: string;
  payer: { code: string; nameAr: string };
  claims?: Array<{
    id: number;
    claimNumber: string;
    externalClaimId: string;
    claimedAmount: string;
    approvedAmount: string | null;
    status: string;
    icd10Code: string;
  }>;
  settlement?: {
    disbursementNumber: string;
    bankTransferRef: string;
    paymentChannel: string;
    netPayableAmount: string;
    valueDate: string;
    fhirPaymentReconciliation?: unknown;
  } | null;
}

interface ProviderAppeal {
  originalDisbursementNumber?: string | null;
  supplement?: { disbursementNumber: string; bankTransferRef: string; amount: string } | null;
  id: number;
  appealNumber: string;
  externalAppealId: string;
  disputedAmount: string;
  approvedDeltaAmount: string | null;
  justification: string;
  decisionReason: string | null;
  status: string;
  payer: { code: string; nameAr: string };
  claimEnvelope: {
    claimNumber: string;
    externalClaimId: string;
    claimedAmount: string;
    approvedAmount: string | null;
    status: string;
  };
  batch: { batchNumber: string };
}

interface ScrubResult {
  valid: boolean;
  errorCount: number;
  warningCount: number;
  estimatedClearingFee: string;
  findings: Array<{
    externalClaimId: string;
    severity: "ERROR" | "WARNING";
    code: string;
    message: string;
  }>;
}

interface ProviderContract {
  id: number;
  contractCode: string;
  status: string;
  clearingFeeRate: string;
  defaultCopayRate: string;
  effectiveFrom: string;
  effectiveTo: string;
  payer: { id: number; code: string; nameAr: string; payerType: string };
}

interface ProviderCommunication {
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
  }> | null;
  payer: { code: string; nameAr: string };
  preAuthCase?: { caseNumber: string } | null;
  claimEnvelope?: { claimNumber: string; externalClaimId: string } | null;
  appeal?: { appealNumber: string } | null;
}

interface PolledEvent {
  deliveryId: string;
  eventType: string;
  entityType: string;
  entityId: number;
  deliveryMode: "WEBHOOK" | "POLL_ONLY";
  status: string;
  payloadSha256: string;
  createdAt: string;
  payload: unknown;
}

export const ProviderPortalPage: React.FC = () => {
  const [tab, setTab] = useState<
    "preauth" | "batches" | "appeals" | "communications" | "events" | "contracts"
  >("preauth");
  const [preAuths, setPreAuths] = useState<ProviderPreAuth[]>([]);
  const [batches, setBatches] = useState<ProviderBatch[]>([]);
  const [appeals, setAppeals] = useState<ProviderAppeal[]>([]);
  const [communications, setCommunications] = useState<ProviderCommunication[]>([]);
  const [polledEvents, setPolledEvents] = useState<PolledEvent[]>([]);
  const [contracts, setContracts] = useState<ProviderContract[]>([]);
  const [commReplyDrafts, setCommReplyDrafts] = useState<Record<number, string>>({});
  const [commFiles, setCommFiles] = useState<
    Record<
      number,
      {
        filename: string;
        contentType: string;
        sha256: string;
        sizeBytes: number;
        contentBase64?: string;
      }
    >
  >({});

  const [payerCode, setPayerCode] = useState("LY-PHIF");
  const [policyNumber, setPolicyNumber] = useState("PHIF-2026-9001");
  const [memberNumber, setMemberNumber] = useState("MEM-LY-9001");
  const [nationalId, setNationalId] = useState("119900112233");
  const [eligibility, setEligibility] = useState<EligibilityResult | null>(null);

  const [serviceCode, setServiceCode] = useState("MRI-BRAIN");
  const [serviceDescription, setServiceDescription] = useState("تصوير بالرنين المغناطيسي للدماغ");
  const [icd10Code, setIcd10Code] = useState("G43.9");
  const [requestedAmount, setRequestedAmount] = useState("120.000");
  const [justification, setJustification] = useState("تقييم سريري لصداع نصفي مزمن ومستمر");

  const [batchPayerCode, setBatchPayerCode] = useState("LY-PHIF");
  const [batchPolicyNumber, setBatchPolicyNumber] = useState("PHIF-2026-9001");
  const [batchMemberNumber, setBatchMemberNumber] = useState("MEM-LY-9001");
  const [batchIcd10, setBatchIcd10] = useState("G43.9");
  const [batchServiceCode, setBatchServiceCode] = useState("MRI-BRAIN");
  const [batchAmount, setBatchAmount] = useState("120.000");
  const [batchPreAuthId, setBatchPreAuthId] = useState("");
  const selectedApproval = preAuths.find((p) => String(p.id) === batchPreAuthId);
  const availableServices = selectedApproval?.serviceLines?.filter((line) =>
    Money.decimal(line.approvedAmount ?? 0).gt(line.allocatedAmount)) ?? [];
  const [scrubResult, setScrubResult] = useState<ScrubResult | null>(null);

  const [appealTargetClaimId, setAppealTargetClaimId] = useState<number | null>(null);
  const [appealDisputedAmount, setAppealDisputedAmount] = useState("");
  const [appealJustification, setAppealJustification] = useState("");
  const [appealKey, setAppealKey] = useState("");
  const [sendingAppeal, setSendingAppeal] = useState(false);
  const pendingClaims = new Set(appeals
    .filter((a) => ["SUBMITTED", "UNDER_REVIEW"].includes(a.status))
    .map((a) => a.claimEnvelope.externalClaimId));
  const appealable = (batch: ProviderBatch) =>
    batch.status === "ADJUDICATED"
      ? (batch.claims ?? []).filter((c) =>
          ["REJECTED", "PARTIALLY_APPROVED"].includes(c.status) &&
          !pendingClaims.has(c.externalClaimId))
      : [];
  const candidates = batches.flatMap(appealable);
  const selectAppeal = (id: number | null) => {
    const claim = candidates.find((c) => c.id === id);
    setAppealTargetClaimId(id);
    setAppealKey(crypto.randomUUID());
    setAppealDisputedAmount(claim
      ? Money.toDbString(Money.decimal(claim.claimedAmount).minus(claim.approvedAmount ?? 0))
      : "");
    setAppealJustification("");
  };

  const [fhirPreview, setFhirPreview] = useState<unknown | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [paRes, batchRes, aplRes, commRes, evtRes, ctrRes] = await Promise.all([
        clhApi.get<ProviderPreAuth[]>("/provider/pre-auths"),
        clhApi.get<ProviderBatch[]>("/provider/claim-batches"),
        clhApi.get<ProviderAppeal[]>("/provider/appeals"),
        clhApi.get<ProviderCommunication[]>("/provider/communications"),
        clhApi.get<{ events?: PolledEvent[] }>("/provider/events/poll?includeAll=true"),
        clhApi.get<ProviderContract[]>("/provider/contracts"),
      ]);
      setPreAuths(Array.isArray(paRes.data) ? paRes.data : []);
      setBatches(Array.isArray(batchRes.data) ? batchRes.data : []);
      setAppeals(Array.isArray(aplRes.data) ? aplRes.data : []);
      setCommunications(Array.isArray(commRes.data) ? commRes.data : []);
      setPolledEvents(Array.isArray(evtRes.data?.events) ? evtRes.data.events : []);
      setContracts(Array.isArray(ctrRes.data) ? ctrRes.data : []);
      if (ctrRes.data.length) {
        const firstPayer = ctrRes.data[0].payer.code;
        setPayerCode((prev) => prev || firstPayer);
        setBatchPayerCode((prev) => prev || firstPayer);
      }
    } catch {
      setError("تعذر تحميل بيانات بوابة مقدم الخدمة");
    }
  }, []);

  const handleAttachFile = async (commId: number, file: File | null) => {
    if (!file) return;
    if (file.size === 0 || file.size > 2_097_152) {
      setError("يجب أن يكون حجم المرفق بين بايت واحد و2 ميبيبايت");
      return;
    }
    const buffer = await file.arrayBuffer();
    const hashBuf = await crypto.subtle.digest("SHA-256", buffer);
    const sha256 = Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    const contentBase64 = btoa(binary);
    const contentType = [
      "application/pdf",
      "image/png",
      "image/jpeg",
      "application/dicom",
      "text/plain",
    ].includes(file.type)
      ? file.type
      : file.name.toLowerCase().endsWith(".dcm") ? "application/dicom" : "";
    if (!contentType) {
      setError("نوع الملف غير مدعوم");
      return;
    }
    setCommFiles((prev) => ({
      ...prev,
      [commId]: {
        filename: file.name,
        contentType,
        sha256,
        sizeBytes: file.size,
        contentBase64,
      },
    }));
  };

  const handleRespondCommunication = async (commId: number) => {
    setError(null);
    setMessage(null);
    try {
      const responseText = (commReplyDrafts[commId] || "").trim();
      const att = commFiles[commId];
      await clhApi.post(`/provider/communications/${commId}/respond`, {
        responseText,
        ...(att ? { attachments: [att] } : {}),
      });
      setMessage(`تم إرسال الرد على الاستيضاح #${commId} وتحديث مورد FHIR Communication`);
      await loadData();
    } catch {
      setError("تعذر إرسال الرد على الاستيضاح");
    }
  };

  const handleAckPolledEvent = async (deliveryId: string) => {
    setError(null);
    setMessage(null);
    try {
      await clhApi.post(`/provider/events/${deliveryId}/ack`, {});
      setMessage(`تم تأكيد استلام الحدث (${deliveryId.slice(0, 8)}...) بنجاح`);
      await loadData();
    } catch {
      setError("تعذر تأكيد استلام الحدث");
    }
  };

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCheckEligibility = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const res = await clhApi.post<EligibilityResult>("/provider/eligibility/check", {
        payerCode,
        policyNumber,
        memberNumber,
        nationalId,
      });
      setEligibility(res.data);
      setMessage("تم التحقق من الأهلية والسقف الوطني بنجاح");
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "فشل التحقق من الأهلية",
      );
    }
  };

  const handleSubmitPreAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const externalRequestId = `REQ-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await clhApi.post("/provider/pre-auths", {
        externalRequestId,
        payerCode,
        policyNumber,
        memberNumber,
        serviceCode,
        serviceDescription,
        icd10Code,
        requestedAmount,
        clinicalJustification: justification,
      });
      setMessage("تم إرسال طلب الموافقة المسبقة عبر المقاصة الوطنية بنجاح");
      await loadData();
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر إرسال طلب الموافقة المسبقة",
      );
    }
  };

  const handleValidateBatch = async () => {
    setError(null);
    setMessage(null);
    setScrubResult(null);
    try {
      const res = await clhApi.post<ScrubResult>("/provider/claim-batches/validate", {
        externalBatchId: `SCRUB-${Date.now()}`,
        payerCode: batchPayerCode,
        claims: [
          {
            externalClaimId: `CLM-SCRUB-${Date.now()}`,
            policyNumber: batchPolicyNumber,
            memberNumber: batchMemberNumber,
            ...(batchPreAuthId ? { preAuthCaseId: Number(batchPreAuthId) } : {}),
            icd10Code: batchIcd10,
            serviceCodes: [batchServiceCode],
            claimedAmount: batchAmount,
          },
        ],
      });
      setScrubResult(res.data);
      setMessage(
        res.data.valid
          ? `الفحص المسبق سليم (تنبيهات: ${res.data.warningCount})`
          : `رصد الفحص المسبق ${res.data.errorCount} أخطاء قبل الإرسال`,
      );
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر تشغيل الفحص المسبق للدفعة",
      );
    }
  };

  const handleSubmitAppeal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!appealTargetClaimId || sendingAppeal) return;
    const claim = candidates.find((c) => c.id === appealTargetClaimId);
    if (!claim || !/^(0|[1-9]\d{0,14})(\.\d{1,3})?$/.test(appealDisputedAmount) ||
        !Money.decimal(appealDisputedAmount).gt(0) ||
        Money.decimal(appealDisputedAmount).gt(Money.decimal(claim.claimedAmount).minus(claim.approvedAmount ?? 0))) {
      setError("أدخل مبلغًا موجبًا لا يتجاوز الجزء غير المعتمد بثلاث خانات عشرية كحد أقصى");
      return;
    }
    setSendingAppeal(true);
    setError(null);
    setMessage(null);
    try {
      await clhApi.post("/provider/appeals", {
        externalAppealId: `APL-UI-${appealKey}`,
        claimEnvelopeId: appealTargetClaimId,
        disputedAmount: appealDisputedAmount,
        justification: appealJustification,
      });
      setMessage("تم تقديم الطعن التأميني للضامن عبر المنصة الوطنية بنجاح");
      setAppealTargetClaimId(null);
      setAppealJustification("");
      await loadData();
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر إرسال الطعن",
      );
    } finally {
      setSendingAppeal(false);
    }
  };

  const handleSubmitBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const externalBatchId = `BTH-UI-${Date.now()}`;
      const externalClaimId = `CLM-UI-${Date.now()}`;
      await clhApi.post("/provider/claim-batches", {
        externalBatchId,
        payerCode: batchPayerCode,
        claims: [
          {
            externalClaimId,
            policyNumber: batchPolicyNumber,
            memberNumber: batchMemberNumber,
            ...(batchPreAuthId ? { preAuthCaseId: Number(batchPreAuthId) } : {}),
            icd10Code: batchIcd10,
            serviceCodes: [batchServiceCode],
            claimedAmount: batchAmount,
          },
        ],
      });
      setMessage(`تم إرسال الدفعة ${externalBatchId} بصيغة HL7 FHIR R4 بنجاح`);
      await loadData();
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر إرسال دفعة المطالبات",
      );
    }
  };

  return (
    <div className="space-y-6">
      {/* Executive Portal Header */}
      <div className="nchic-card rounded-2xl p-5 md:p-6 space-y-5 border-t-4 border-t-sky-500">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="p-3 rounded-2xl bg-sky-500/15 text-sky-400 border border-sky-500/30 shrink-0">
              <Building2 className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-base md:text-lg font-extrabold text-slate-100">
                بوابة مقدم الخدمة الصحية (Provider Portal)
              </h2>
              <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                فحص الأهلية اللحظي، الموافقات المسبقة، إرسال دفعات المطالبات FHIR R4، ومتابعة العقود الشبكية
              </p>
            </div>
          </div>
        </div>

        {/* Live Status Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 nchic-kpi-sky">
            <div className="text-slate-400">الموافقات المسبقة</div>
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
            <div className="text-slate-400">الطعون المقدمة</div>
            <div className="text-xl font-extrabold text-amber-400 font-mono tabular-nums mt-0.5">
              {appeals.length}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 nchic-kpi-indigo">
            <div className="text-slate-400">الاستيضاحات والمرفقات</div>
            <div className="text-xl font-extrabold text-indigo-400 font-mono tabular-nums mt-0.5">
              {communications.length}
            </div>
          </div>
        </div>
      </div>

      {/* Segmented Tab Rail */}
      <div className="nchic-card rounded-2xl p-2 flex flex-wrap gap-1.5 text-xs">
        <button
          onClick={() => setTab("preauth")}
          className={`rounded-xl px-3.5 py-2 font-bold transition cursor-pointer ${
            tab === "preauth"
              ? "bg-sky-600 text-white shadow-sm"
              : "text-slate-300 hover:bg-slate-800"
          }`}
        >
          الأهلية والموافقات ({preAuths.length})
        </button>
        <button
          onClick={() => setTab("batches")}
          className={`rounded-xl px-3.5 py-2 font-bold transition cursor-pointer ${
            tab === "batches"
              ? "bg-sky-600 text-white shadow-sm"
              : "text-slate-300 hover:bg-slate-800"
          }`}
        >
          دفعات المطالبات ({batches.length})
        </button>
        <button
          onClick={() => setTab("appeals")}
          className={`rounded-xl px-3.5 py-2 font-bold transition cursor-pointer ${
            tab === "appeals"
              ? "bg-sky-600 text-white shadow-sm"
              : "text-slate-300 hover:bg-slate-800"
          }`}
        >
          الطعون ({appeals.length})
        </button>
        <button
          onClick={() => setTab("communications")}
          className={`rounded-xl px-3.5 py-2 font-bold transition cursor-pointer ${
            tab === "communications"
              ? "bg-sky-600 text-white shadow-sm"
              : "text-slate-300 hover:bg-slate-800"
          }`}
        >
          الاستيضاحات والمرفقات ({communications.length})
        </button>
        <button
          onClick={() => setTab("events")}
          className={`rounded-xl px-3.5 py-2 font-bold transition cursor-pointer ${
            tab === "events"
              ? "bg-sky-600 text-white shadow-sm"
              : "text-slate-300 hover:bg-slate-800"
          }`}
        >
          صندوق الأحداث (Polling: {polledEvents.length})
        </button>
        <button
          onClick={() => setTab("contracts")}
          className={`rounded-xl px-3.5 py-2 font-bold transition cursor-pointer ${
            tab === "contracts"
              ? "bg-sky-600 text-white shadow-sm"
              : "text-slate-300 hover:bg-slate-800"
          }`}
        >
          العقود ({contracts.length})
        </button>
      </div>

      {message && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/50 px-4 py-2.5 text-xs text-emerald-200">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-4 py-2.5 text-xs text-rose-200">
          {error}
        </div>
      )}

      {tab === "preauth" && (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <form
              onSubmit={handleCheckEligibility}
              className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span>فحص الأهلية اللحظي والسقف الوطني (Eligibility)</span>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <select
                  value={payerCode}
                  onChange={(e) => setPayerCode(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                >
                  {contracts.map((c) => (
                    <option key={c.id} value={c.payer.code}>
                      {c.payer.nameAr} ({c.payer.code})
                    </option>
                  ))}
                  {!contracts.length && <option value="LY-PHIF">LY-PHIF</option>}
                </select>
                <input
                  value={policyNumber}
                  onChange={(e) => setPolicyNumber(e.target.value)}
                  placeholder="رقم الوثيقة"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
                <input
                  value={memberNumber}
                  onChange={(e) => setMemberNumber(e.target.value)}
                  placeholder="رقم العضوية"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
                <input
                  value={nationalId}
                  onChange={(e) => setNationalId(e.target.value)}
                  placeholder="الرقم الوطني"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </div>
              <button
                type="submit"
                className="rounded-xl bg-sky-600 hover:bg-sky-500 px-4 py-2 text-xs font-semibold text-white"
              >
                فحص الأهلية الفوري
              </button>

              {eligibility && (
                <div className="rounded-xl border border-emerald-500/30 bg-slate-950 p-3 text-xs space-y-1">
                  <div className="font-semibold text-emerald-300">
                    المستفيد: {eligibility.beneficiary.beneficiaryName} ({eligibility.payer.nameAr})
                  </div>
                  <div className="text-slate-300">
                    السقف السنوي: {Money.formatLyd(eligibility.coverage.annualLimit)} · المحجوز:{" "}
                    {Money.formatLyd(eligibility.coverage.reservedAmount)} · المتبقي الفعلي:{" "}
                    <span className="text-emerald-300 font-bold">
                      {Money.formatLyd(eligibility.coverage.remainingAmount)}
                    </span>
                  </div>
                </div>
              )}
            </form>

            <form
              onSubmit={handleSubmitPreAuth}
              className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                <Send className="h-4 w-4 text-sky-400" />
                <span>إرسال طلب موافقة مسبقة (FHIR R4 PreAuth)</span>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <input
                  value={serviceCode}
                  onChange={(e) => setServiceCode(e.target.value)}
                  placeholder="رمز الخدمة"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
                <input
                  value={icd10Code}
                  onChange={(e) => setIcd10Code(e.target.value)}
                  placeholder="رمز التشخيص ICD-10"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
                <input
                  value={serviceDescription}
                  onChange={(e) => setServiceDescription(e.target.value)}
                  placeholder="وصف الخدمة"
                  className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
                <input
                  value={requestedAmount}
                  onChange={(e) => setRequestedAmount(e.target.value)}
                  placeholder="المبلغ المطلوب (د.ل)"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
                <input
                  value={justification}
                  onChange={(e) => setJustification(e.target.value)}
                  placeholder="المبرر السريري"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </div>
              <button
                type="submit"
                className="rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-2 text-xs font-semibold text-white"
              >
                إرسال الطلب إلى المقاصة
              </button>
            </form>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-200 mb-3">
              <FileSpreadsheet className="h-4 w-4 text-amber-400" />
              <span>سجل الموافقات المسبقة ({preAuths.length})</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-2">رقم الطلب</th>
                    <th className="py-2">المستفيد</th>
                    <th className="py-2">الضامن</th>
                    <th className="py-2">الخدمة / ICD-10</th>
                    <th className="py-2">المطلوب</th>
                    <th className="py-2">المعتمد</th>
                    <th className="py-2">الحالة</th>
                    <th className="py-2">FHIR R4</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {preAuths.map((pa) => (
                    <tr key={pa.id}>
                      <td className="py-2 font-mono text-slate-200">{pa.caseNumber}</td>
                      <td className="py-2">{pa.policy?.beneficiaryName}</td>
                      <td className="py-2">{pa.payer?.nameAr}</td>
                      <td className="py-2">
                        {pa.serviceCode} ({pa.icd10Code})
                        {pa.serviceLines?.map((line) => (
                          <div key={line.sequence} className="mt-1 text-xs text-slate-300">
                            <bdi>{line.serviceCode}</bdi> · طلب {Money.formatLyd(line.requestedAmount)}
                            {line.approvedAmount != null && (
                              <> · اعتمد {Money.formatLyd(line.approvedAmount)} · خُصص {Money.formatLyd(line.allocatedAmount)}</>
                            )}
                          </div>
                        ))}
                      </td>
                      <td className="py-2">{Money.formatLyd(pa.requestedAmount)}</td>
                      <td className="py-2">
                        {pa.approvedAmount ? Money.formatLyd(pa.approvedAmount) : "—"}
                      </td>
                      <td className="py-2">{pa.status}</td>
                      <td className="py-2">
                        <button
                          onClick={() =>
                            setFhirPreview(pa.fhirResponsePayload || pa.fhirClaimPayload)
                          }
                          className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-0.5 hover:bg-slate-800"
                        >
                          <Eye className="h-3 w-3" /> عرض FHIR
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {tab === "batches" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 text-xs">
          <form
            onSubmit={handleSubmitBatch}
            className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3"
          >
            <h3 className="text-sm font-bold text-slate-100">
              تقديم دفعة مطالبات جديدة (FHIR Bundle)
            </h3>
            <select
              value={batchPayerCode}
              onChange={(e) => setBatchPayerCode(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            >
              {contracts.map((c) => (
                <option key={c.id} value={c.payer.code}>
                  {c.payer.nameAr} ({c.payer.code})
                </option>
              ))}
            </select>
            <input
              value={batchPolicyNumber}
              onChange={(e) => setBatchPolicyNumber(e.target.value)}
              placeholder="رقم الوثيقة"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <input
              value={batchMemberNumber}
              onChange={(e) => setBatchMemberNumber(e.target.value)}
              placeholder="رقم العضوية"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <select
              value={batchPreAuthId}
              onChange={(e) => {
                setBatchPreAuthId(e.target.value);
                const pa = preAuths.find((p) => String(p.id) === e.target.value);
                if (pa) {
                  const first = pa.serviceLines?.find((l) => Money.decimal(l.approvedAmount ?? 0).gt(l.allocatedAmount));
                  setBatchServiceCode(first?.serviceCode ?? pa.serviceCode);
                }
              }}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            >
              <option value="">بدون ربط بموافقة مسبقة (اختياري)</option>
              {preAuths
                .filter((p) => (p.status === "APPROVED" || p.status === "PARTIALLY_APPROVED") &&
                  (!p.serviceLines?.length || p.serviceLines.some((l) => Money.decimal(l.approvedAmount ?? 0).gt(l.allocatedAmount))))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.caseNumber} — {Money.formatLyd(p.approvedAmount)}
                  </option>
                ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              {selectedApproval?.serviceLines?.length ? (
                <select aria-label="خدمة الموافقة" value={batchServiceCode}
                  onChange={(e) => setBatchServiceCode(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100">
                  {availableServices.map((line) => (
                    <option key={line.sequence} value={line.serviceCode}>
                      {line.serviceCode} · المتاح {Money.formatLyd(Money.decimal(line.approvedAmount ?? 0).minus(line.allocatedAmount))}
                    </option>
                  ))}
                </select>
              ) : <input
                value={batchServiceCode}
                onChange={(e) => setBatchServiceCode(e.target.value)}
                placeholder="رمز الخدمة"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              />}
              <input
                value={batchIcd10}
                onChange={(e) => setBatchIcd10(e.target.value)}
                placeholder="ICD-10"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              />
            </div>
            <input
              value={batchAmount}
              onChange={(e) => setBatchAmount(e.target.value)}
              placeholder="قيمة المطالبة (د.ل)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleValidateBatch()}
                className="rounded-xl border border-sky-500/40 bg-sky-950/50 hover:bg-sky-900/50 py-2 font-semibold text-sky-200"
              >
                فحص مسبق (Scrub)
              </button>
              <button
                type="submit"
                className="rounded-xl bg-emerald-600 hover:bg-emerald-500 py-2 font-semibold text-white"
              >
                إرسال الدفعة إلى المقاصة
              </button>
            </div>
            {scrubResult && (
              <div className="rounded-xl border border-slate-700 bg-slate-950 p-3 space-y-1 text-[11px]">
                <div className="font-semibold text-slate-200">
                  نتيجة الفحص: أخطاء {scrubResult.errorCount} · تنبيهات {scrubResult.warningCount}
                </div>
                {scrubResult.findings.map((f, idx) => (
                  <div
                    key={idx}
                    className={f.severity === "ERROR" ? "text-rose-300" : "text-amber-300"}
                  >
                    [{f.code}] {f.message}
                  </div>
                ))}
              </div>
            )}
          </form>

          <div className="lg:col-span-2 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-100">دفعات المطالبات ({batches.length})</h3>
            <table className="w-full text-right">
              <thead className="text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2">رقم الدفعة</th>
                  <th className="py-2">الضامن</th>
                  <th className="py-2">المطالب</th>
                  <th className="py-2">المعتمد</th>
                  <th className="py-2">عمولة المقاصة</th>
                  <th className="py-2">الحالة والتسوية</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td className="py-2 font-mono">{b.batchNumber}</td>
                    <td className="py-2">{b.payer.nameAr}</td>
                    <td className="py-2">{Money.formatLyd(b.totalClaimedAmount)}</td>
                    <td className="py-2 text-emerald-300">
                      {Money.formatLyd(b.totalApprovedAmount)}
                    </td>
                    <td className="py-2">{Money.formatLyd(b.clearingFeeAmount)}</td>
                    <td className="py-2 space-y-1">
                      <div>{b.status}</div>
                      {b.settlement && (
                        <div className="text-[10px] text-emerald-300">
                          مرجع التحويل: {b.settlement.bankTransferRef} · الصافي:{" "}
                          {Money.formatLyd(b.settlement.netPayableAmount)}{" "}
                          {Boolean(b.settlement.fhirPaymentReconciliation) && (
                            <button
                              type="button"
                              onClick={() =>
                                setFhirPreview(b.settlement?.fhirPaymentReconciliation ?? null)
                              }
                              className="text-sky-400 underline mr-1"
                            >
                              FHIR
                            </button>
                          )}
                        </div>
                      )}
                      {appealable(b)
                          .map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => {
                                selectAppeal(c.id);
                                setTab("appeals");
                              }}
                              className="block text-[10px] text-amber-300 hover:underline"
                            >
                              تقديم طعن ({c.externalClaimId})
                            </button>
                          ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "appeals" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 text-xs">
          <form
            onSubmit={handleSubmitAppeal}
            className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3"
          >
            <h3 className="text-sm font-bold text-slate-100">تقديم طعن تأميني</h3>
            <p>للمطالبات المرسلة من السرايا، قدّم الطعن من شاشة المطالبات في السرايا لربط القرار بإشعار التسوية.</p>
            <select
              disabled={sendingAppeal}
              value={appealTargetClaimId ?? ""}
              onChange={(e) =>
                selectAppeal(e.target.value ? Number(e.target.value) : null)
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              required
            >
              <option value="">اختر مطالبة مرفوضة أو معتمدة جزئيًا...</option>
              {batches
                .flatMap((b) =>
                  appealable(b)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.externalClaimId} — {b.batchNumber} ({c.status})
                      </option>
                    )),
                )}
            </select>
            <input
              value={appealDisputedAmount}
              disabled={sendingAppeal}
              onChange={(e) => setAppealDisputedAmount(e.target.value)}
              placeholder="المبلغ المتنازع عليه (د.ل)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              required
            />
            <textarea
              value={appealJustification}
              disabled={sendingAppeal}
              minLength={5}
              onChange={(e) => setAppealJustification(e.target.value)}
              placeholder="المبررات الطبية والفواتير المساندة للطعن..."
              rows={3}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              required
            />
            <button
              type="submit"
              disabled={sendingAppeal || !appealTargetClaimId || appealJustification.trim().length < 5}
              className="w-full rounded-xl bg-amber-600 hover:bg-amber-500 py-2 font-semibold text-white"
            >
              إرسال الطعن للجهة الضامنة
            </button>
          </form>

          <div className="lg:col-span-2 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-100">سجل الطعون ({appeals.length})</h3>
            <table className="w-full text-right">
              <thead className="text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2">رقم الطعن</th>
                  <th className="py-2">المطالبة</th>
                  <th className="py-2">المتنازع عليه</th>
                  <th className="py-2">الإضافة المعتمدة</th>
                  <th className="py-2">الحالة والقرار</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {appeals.map((ap) => (
                  <tr key={ap.id}>
                    <td className="py-2 font-mono">
                      {ap.appealNumber}
                      {ap.originalDisbursementNumber && <div>حوالة أصلية <bdi>{ap.originalDisbursementNumber}</bdi></div>}
                      {ap.supplement && <div>إضافة <bdi>{ap.supplement.bankTransferRef}</bdi> · {Money.formatLyd(ap.supplement.amount)}</div>}
                    </td>
                    <td className="py-2">{ap.claimEnvelope.externalClaimId}</td>
                    <td className="py-2">{Money.formatLyd(ap.disputedAmount)}</td>
                    <td className="py-2 text-emerald-300">
                      {ap.approvedDeltaAmount
                        ? Money.formatLyd(ap.approvedDeltaAmount)
                        : "-"}
                    </td>
                    <td className="py-2">
                      <div>{ap.status}</div>
                      {ap.decisionReason && (
                        <div className="text-[10px] text-slate-400">{ap.decisionReason}</div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "communications" && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4 text-xs">
          <h3 className="text-sm font-bold text-slate-100">
            طلبات الاستيضاح السريري والمرفقات الطبية (FHIR CommunicationRequest / Communication)
          </h3>
          {communications.length === 0 ? (
            <div className="text-slate-400">لا توجد طلبات استيضاح واردة حاليًا.</div>
          ) : (
            <div className="space-y-3">
              {communications.map((cm) => (
                <div
                  key={cm.id}
                  className="rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-slate-100">
                      <span className="font-mono text-sky-300">{cm.communicationNumber}</span> ·{" "}
                      {cm.payer.nameAr} · {cm.targetType} (
                      {cm.claimEnvelope?.externalClaimId ||
                        cm.preAuthCase?.caseNumber ||
                        cm.appeal?.appealNumber}
                      )
                    </div>
                    <span className="rounded bg-slate-800 px-2 py-0.5 font-semibold text-amber-200">
                      {cm.status}
                    </span>
                  </div>
                  <div className="text-slate-300">
                    <span className="text-slate-400">الفئة:</span> {cm.category} — {cm.questionText}
                  </div>
                  {cm.responseText && (
                    <div className="rounded bg-emerald-950/40 border border-emerald-500/30 p-2 text-emerald-200">
                      الرد المرسل: {cm.responseText}
                      {cm.attachments?.length ? (
                        <div className="mt-1 text-[11px] font-mono">
                          المرفقات:{" "}
                          {cm.attachments
                            .map((a) => `${a.filename} (${a.sizeBytes}B · ${a.sha256.slice(0, 12)}...)`)
                            .join("، ")}
                        </div>
                      ) : null}
                    </div>
                  )}
                  {cm.status !== "CLOSED" && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        aria-label={`رد الاستيضاح ${cm.communicationNumber}`}
                        value={commReplyDrafts[cm.id] ?? ""}
                        onChange={(e) =>
                          setCommReplyDrafts((prev) => ({ ...prev, [cm.id]: e.target.value }))
                        }
                        placeholder="أدخل التوضيح السريري للرد..."
                        className="min-w-60 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-100"
                      />
                      <input
                        type="file"
                        aria-label={`مرفق الاستيضاح ${cm.communicationNumber}`}
                        accept=".pdf,.png,.jpg,.jpeg,.dcm,.txt"
                        onChange={(e) => void handleAttachFile(cm.id, e.target.files?.[0] ?? null)}
                        className="text-[11px] text-slate-300"
                      />
                      {commFiles[cm.id] && (
                        <span className="font-mono text-[10px] text-emerald-300">
                          ✓ {commFiles[cm.id].filename} ({commFiles[cm.id].sha256.slice(0, 10)}...)
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleRespondCommunication(cm.id)}
                        className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 font-semibold text-white"
                      >
                        إرسال الرد الطبي
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "events" && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3 text-xs">
          <h3 className="text-sm font-bold text-slate-100">
            صندوق سحب الأحداث (Event Polling Queue — بديل/مكمّل Webhook)
          </h3>
          {polledEvents.length === 0 ? (
            <div className="text-slate-400">لا توجد أحداث معلقة للسحب حاليًا.</div>
          ) : (
            <div className="space-y-2">
              {polledEvents.map((ev) => (
                <div
                  key={ev.deliveryId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950 p-3"
                >
                  <div>
                    <div className="font-bold text-slate-100">
                      {ev.eventType}{" "}
                      <span className="font-mono text-[11px] text-sky-300">
                        ({ev.deliveryId.slice(0, 12)}...)
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400">
                      الوضع: {ev.deliveryMode} · الحالة: {ev.status} · الكيان: {ev.entityType} #
                      {ev.entityId}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleAckPolledEvent(ev.deliveryId)}
                    className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 font-semibold text-white"
                  >
                    تأكيد الاستلام (Ack)
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "contracts" && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 text-xs">
          <h3 className="text-sm font-bold text-slate-100 mb-3">
            العقود الشبكية المتعاقد عليها ({contracts.length})
          </h3>
          <table className="w-full text-right">
            <thead className="text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-2">رقم العقد</th>
                <th className="py-2">الجهة الضامنة</th>
                <th className="py-2">النوع</th>
                <th className="py-2">عمولة المقاصة</th>
                <th className="py-2">التحمّل الافتراضي</th>
                <th className="py-2">الحالة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {contracts.map((c) => (
                <tr key={c.id}>
                  <td className="py-2 font-mono">{c.contractCode}</td>
                  <td className="py-2">{c.payer.nameAr}</td>
                  <td className="py-2">{c.payer.payerType}</td>
                  <td className="py-2 font-mono">{c.clearingFeeRate}</td>
                  <td className="py-2 font-mono">{c.defaultCopayRate}%</td>
                  <td className="py-2">{c.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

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
