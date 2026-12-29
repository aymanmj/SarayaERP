import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  AlertCircle,
  FileCheck,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { apiClient } from "../api/apiClient";
import { Money } from "../utils/money";

export type NchicDispatchPreAuth = {
  id: number;
  hospitalId: number;
  patientId: number;
  policyId: number;
  serviceItemId: number | null;
  authCode: string | null;
  status: string;
  requestedAmount: number | string | null;
  notes: string | null;
  patient: {
    id: number;
    fullName: string;
    mrn: string;
    insuranceMemberId: string | null;
  };
  policy: {
    id: number;
    name: string;
    policyNumber: string | null;
    provider: {
      id: number;
      name: string;
      code?: string | null;
    };
  };
  serviceItem?: {
    id: number;
    name: string;
    code?: string | null;
    cptCode?: string | null;
    type?: string;
  };
};

type ServiceLine = {
  code: string;
  name: string;
  quantity: number;
  unitPrice: string;
};

type DiagnosisLine = {
  code: string;
  display: string;
  isPrimary: boolean;
};

type PreAuthAttachmentSummary = {
  id: number;
  category: string;
  title: string | null;
  originalFileName: string;
  sizeBytes: number;
};

type NchicEligibilityResult = {
  eligible: boolean;
  contractCode?: string;
  payer?: { nameAr?: string; code?: string };
  beneficiary?: {
    beneficiaryName?: string;
    policyNumber?: string;
    memberNumber?: string;
  };
  coverage?: {
    annualLimit: string;
    usedAmount: string;
    reservedAmount: string;
    remainingAmount: string;
    copayPercent?: string;
  };
};

type Props = {
  auth: NchicDispatchPreAuth;
  onClose: () => void;
  onDispatched: () => Promise<void> | void;
};

const QUICK_PAYERS = [
  { code: "LY-PHIF", labelAr: "صندوق التأمين الصحي", labelEn: "PHIF" },
  { code: "LY-LIBYA-INS", labelAr: "ليبيا للتأمين", labelEn: "Libya Ins." },
  { code: "LY-SAHARA-INS", labelAr: "الصحارى للتأمين", labelEn: "Sahara Ins." },
] as const;

const COMMON_ICD10_PRESETS = [
  { code: "R69", label: "حالة غير محددة" },
  { code: "J06.9", label: "التهاب تنفسي حاد" },
  { code: "E11.9", label: "السكري النوع الثاني" },
  { code: "I10", label: "ارتفاع ضغط الدم" },
  { code: "M54.5", label: "آلام أسفل الظهر" },
  { code: "Z00.0", label: "فحص سريري عام" },
] as const;

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME_TYPES = ["application/pdf", "image/jpeg", "image/png"];

function inferNationalPayerCode(provider?: {
  name?: string | null;
  code?: string | null;
}): string {
  const explicit = provider?.code?.trim();
  if (explicit && explicit.length >= 2) return explicit;
  const raw = (provider?.name ?? "").toLowerCase();
  if (raw.includes("ليبيا") || raw.includes("libya")) return "LY-LIBYA-INS";
  if (raw.includes("الصحارى") || raw.includes("sahara")) return "LY-SAHARA-INS";
  return "LY-PHIF";
}

function safeLineTotal(unitPrice: string, quantity: number): string {
  try {
    const qty = Number.isInteger(quantity) && quantity > 0 ? quantity : 0;
    if (!qty || !unitPrice.trim()) return "0.000";
    const dec = Money.decimal(unitPrice);
    if (dec.isNegative()) return "0.000";
    return Money.postedUnitLine(dec, qty).totalPriceDb;
  } catch {
    return "0.000";
  }
}

export function NchicPreAuthDispatchModal({
  auth,
  onClose,
  onDispatched,
}: Props) {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.dir?.() === "rtl" || i18n.language === "ar";
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [payerCode, setPayerCode] = useState(() =>
    inferNationalPayerCode(auth.policy?.provider),
  );
  const [priority, setPriority] = useState<"normal" | "stat" | "deferred">(
    "normal",
  );
  const [services, setServices] = useState<ServiceLine[]>(() => [
    {
      code:
        auth.serviceItem?.cptCode?.trim() ||
        auth.serviceItem?.code?.trim() ||
        "GEN-PROC",
      name:
        auth.serviceItem?.name?.trim() ||
        auth.notes?.trim() ||
        "إجراء / باقة خدمات طبية",
      quantity: 1,
      unitPrice: Money.toFixed(auth.requestedAmount ?? 0),
    },
  ]);
  const [diagnoses, setDiagnoses] = useState<DiagnosisLine[]>([
    { code: "R69", display: "سبب مرضي قيد التقييم", isPrimary: true },
  ]);
  const [clinicalJustification, setClinicalJustification] = useState(
    () => auth.notes?.trim() ?? "",
  );

  const [existingAttachments, setExistingAttachments] = useState<
    PreAuthAttachmentSummary[]
  >([]);
  const [attachmentsLoading, setAttachmentsLoading] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);

  const [eligLoading, setEligLoading] = useState(false);
  const [eligError, setEligError] = useState<string | null>(null);
  const [eligResult, setEligResult] = useState<NchicEligibilityResult | null>(
    null,
  );

  const [dispatchLoading, setDispatchLoading] = useState(false);
  const [dispatchError, setDispatchError] = useState<string | null>(null);

  const loadExistingAttachments = useCallback(async () => {
    setAttachmentsLoading(true);
    try {
      const res = await apiClient.get<PreAuthAttachmentSummary[]>(
        `/insurance/pre-auth/${auth.id}/attachments`,
      );
      const validItems = Array.isArray(res.data)
        ? res.data.filter(
            (item): item is PreAuthAttachmentSummary =>
              Boolean(item) && typeof item.originalFileName === "string",
          )
        : [];
      setExistingAttachments(validItems);
    } catch {
      setExistingAttachments([]);
    } finally {
      setAttachmentsLoading(false);
    }
  }, [auth.id]);

  useEffect(() => {
    void loadExistingAttachments();
  }, [loadExistingAttachments]);

  const computedTotalDb = useMemo(() => {
    try {
      const lineTotals = services.map((s) => safeLineTotal(s.unitPrice, s.quantity));
      return Money.toFixed(Money.sumPosted(...lineTotals));
    } catch {
      return "0.000";
    }
  }, [services]);

  const remainingCeilingExceedsWarning = useMemo(() => {
    if (!eligResult?.coverage?.remainingAmount) return false;
    try {
      return Money.decimal(computedTotalDb).gt(
        Money.decimal(eligResult.coverage.remainingAmount),
      );
    } catch {
      return false;
    }
  }, [computedTotalDb, eligResult]);

  const handleCheckPatientEligibility = async () => {
    const policyNumber =
      auth.policy?.policyNumber?.trim() || `POL-${auth.policyId}`;
    const memberNumber =
      auth.patient.insuranceMemberId?.trim() ||
      auth.patient.mrn?.trim() ||
      `MEM-${auth.patient.id}`;

    setEligError(null);
    setEligResult(null);
    setEligLoading(true);
    try {
      const { data } = await apiClient.post<NchicEligibilityResult>(
        "/rcm/claims/clearinghouse/eligibility",
        {
          payerCode: payerCode.trim(),
          policyNumber,
          memberNumber,
        },
      );
      setEligResult(data);
      toast.success(
        t(
          "preAuth.nchic.eligibilitySuccess",
          "✅ المستفيد مؤهل في المنصة الوطنية والسقف نشط.",
        ),
      );
    } catch (error) {
      const msg = (error as { response?: { data?: { message?: unknown } } })
        .response?.data?.message;
      const text =
        typeof msg === "string"
          ? msg
          : t(
              "preAuth.nchic.eligibilityFailed",
              "تعذر التحقق من الأهلية في المنصة الوطنية",
            );
      setEligError(text);
      toast.error(text);
    } finally {
      setEligLoading(false);
    }
  };

  const handleSelectFiles = (fileList: FileList | null) => {
    if (!fileList?.length) return;
    const accepted: File[] = [];
    for (const file of Array.from(fileList)) {
      if (!ALLOWED_MIME_TYPES.includes(file.type)) {
        toast.error(
          t(
            "preAuth.attachments.invalidType",
            "نوع الملف غير مدعوم (يُسمح فقط بـ PDF أو JPEG أو PNG)",
          ),
        );
        continue;
      }
      if (file.size <= 0 || file.size > MAX_FILE_BYTES) {
        toast.error(
          t(
            "preAuth.attachments.fileTooLarge",
            "حجم الملف غير صالح أو يتجاوز 10 ميجابايت",
          ),
        );
        continue;
      }
      accepted.push(file);
    }
    if (accepted.length > 0) {
      setPendingFiles((prev) => [...prev, ...accepted]);
    }
  };

  const handleSubmitDispatch = async () => {
    setDispatchError(null);

    if (payerCode.trim().length < 2) {
      setDispatchError(
        t(
          "preAuth.nchic.payerRequired",
          "يرجى إدخال رمز الضامن في المنصة الوطنية (مثل LY-LIBYA-INS أو LY-PHIF).",
        ),
      );
      return;
    }

    const sanitizedServices: Array<{
      code: string;
      name: string;
      quantity: number;
      unitPrice: string;
    }> = [];

    for (const svc of services) {
      const code = svc.code.trim();
      const name = svc.name.trim();
      const qty = svc.quantity;
      if (!code || !name) {
        setDispatchError(
          t(
            "preAuth.nchic.serviceFieldsRequired",
            "يرجى إكمال رمز الخدمة واسمها لكل سطر.",
          ),
        );
        return;
      }
      if (!Number.isInteger(qty) || qty < 1 || qty > 999) {
        setDispatchError(
          t("preAuth.nchic.quantityPositive", "أدخل كمية صحيحة من 1 إلى 999."),
        );
        return;
      }
      let unitPriceDb: string;
      try {
        const unitDec = Money.decimal(svc.unitPrice || "0");
        const line = Money.postedUnitLine(unitDec, qty);
        if (Money.decimal(line.totalPriceDb).lte(0)) {
          setDispatchError(
            t(
              "preAuth.nchic.unitPricePositive",
              "سعر الوحدة لكل خدمة يجب أن يكون أكبر من صفر.",
            ),
          );
          return;
        }
        unitPriceDb = line.unitPriceDb;
      } catch {
        setDispatchError(
          t("preAuth.nchic.unitPriceInvalid", "صيغة سعر الوحدة غير صالحة."),
        );
        return;
      }
      sanitizedServices.push({ code, name, quantity: qty, unitPrice: unitPriceDb });
    }

    if (sanitizedServices.length > 50 || new Set(sanitizedServices.map((s) => s.code)).size !== sanitizedServices.length) {
      setDispatchError(t("preAuth.uniqueServiceCodes"));
      return;
    }

    const sanitizedDiagnoses = diagnoses
      .map((d) => ({
        code: d.code.trim(),
        display: d.display.trim(),
        isPrimary: d.isPrimary,
      }))
      .filter((d) => d.code.length > 0);

    if (
      sanitizedDiagnoses.length === 0 ||
      diagnoses.some((d) => d.code.trim().length < 2)
    ) {
      setDispatchError(
        t(
          "preAuth.nchic.icd10Required",
          "يرجى إدخال رمز تشخيص (ICD-10) صالح من حرفين على الأقل لكل تشخيص.",
        ),
      );
      return;
    }

    if (!sanitizedDiagnoses.some((d) => d.isPrimary)) {
      sanitizedDiagnoses[0].isPrimary = true;
    }

    const primaryDiagnosis =
      sanitizedDiagnoses.find((d) => d.isPrimary) ?? sanitizedDiagnoses[0];

    setDispatchLoading(true);
    try {
      // Upload any newly staged attachments to Saraya's governed attachment store first
      const uploadedAttachmentIds: number[] = [];
      for (const file of pendingFiles) {
        const formData = new FormData();
        formData.append("category", "MEDICAL_REPORT");
        formData.append("title", file.name);
        formData.append("file", file);
        const uploadRes = await apiClient.post<{ id?: number }>(
          `/insurance/pre-auth/${auth.id}/attachments`,
          formData,
        );
        if (typeof uploadRes?.data?.id === "number") {
          uploadedAttachmentIds.push(uploadRes.data.id);
        }
      }
      const attachmentIds = Array.from(
        new Set([
          ...existingAttachments
            .map((att) => att.id)
            .filter((attId): attId is number => typeof attId === "number"),
          ...uploadedAttachmentIds,
        ]),
      );

      const { data } = await apiClient.post<{ caseNumber?: string }>(
        `/rcm/claims/clearinghouse/pre-auths/${auth.id}/dispatch`,
        {
          payerCode: payerCode.trim(),
          requestId: crypto.randomUUID(),
          icd10Code: primaryDiagnosis.code,
          serviceCode: sanitizedServices[0]?.code || "GEN-PROC",
          priority,
          ...(clinicalJustification.trim()
            ? { clinicalJustification: clinicalJustification.trim() }
            : {}),
          services: sanitizedServices,
          diagnoses: sanitizedDiagnoses.map((d) => ({
            code: d.code,
            ...(d.display ? { display: d.display } : {}),
            isPrimary: d.isPrimary,
          })),
          ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
        },
      );

      toast.success(
        t("preAuth.nchic.dispatchedSuccess", {
          caseNumber: data?.caseNumber ?? "",
          defaultValue: `✅ تم إرسال الموافقة للمنصة الوطنية — رقم الحالة: ${data?.caseNumber ?? ""}`,
        }),
      );
      await onDispatched();
      onClose();
    } catch (error) {
      const msg = (error as { response?: { data?: { message?: unknown } } })
        .response?.data?.message;
      const text =
        typeof msg === "string"
          ? msg
          : Array.isArray(msg) && msg.length > 0
            ? msg.map((m) => String(m)).join(" · ")
            : t("preAuth.toast.updateFailed", "فشل الإرسال إلى المنصة الوطنية");
      setDispatchError(text);
      toast.error(text);
    } finally {
      setDispatchLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4 backdrop-blur-sm animate-in fade-in"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <div className="bg-slate-950 border border-indigo-500/40 rounded-2xl w-full max-w-3xl max-h-[92vh] overflow-y-auto shadow-2xl p-6 space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h3 className="text-xl font-bold text-indigo-300 flex items-center gap-2">
              <Upload className="w-5 h-5" />
              {t(
                "preAuth.nchic.dispatchModalTitle",
                "إرسال الموافقة المسبقة للمنصة الوطنية (NCHIC)",
              )}
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              {t(
                "preAuth.nchic.dispatchSubtitle",
                "حزمة HL7 FHIR R4 موقّعة ومؤمّنة لحجز السقف الوطني والتحقق عبر المنشآت",
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close", "إغلاق")}
            className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-slate-100 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Error Banner */}
        {dispatchError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/50 bg-rose-950/50 px-4 py-3 text-xs text-rose-200 flex items-start gap-2.5 leading-relaxed"
          >
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{dispatchError}</span>
          </div>
        )}

        {/* Patient / Payer Summary Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-3.5 text-xs">
          <div>
            <div className="text-slate-400 mb-0.5">
              {t("preAuth.nchic.summaryPatient", "المريض")}
            </div>
            <div className="font-bold text-slate-100">
              {auth.patient.fullName}
            </div>
            <div className="text-[11px] text-slate-400 font-mono">
              <bdi>{auth.patient.mrn}</bdi>
              {auth.patient.insuranceMemberId
                ? ` · ${auth.patient.insuranceMemberId}`
                : ""}
            </div>
          </div>
          <div>
            <div className="text-slate-400 mb-0.5">
              {t("preAuth.nchic.summaryPayerPolicy", "شركة التأمين والوثيقة")}
            </div>
            <div className="font-bold text-slate-100">
              {auth.policy?.provider?.name ?? "—"}
            </div>
            <div className="text-[11px] text-slate-400">
              {auth.policy?.name ?? "—"}{" "}
              {auth.policy?.policyNumber ? (
                <bdi className="font-mono">({auth.policy.policyNumber})</bdi>
              ) : null}
            </div>
          </div>
          <div>
            <div className="text-slate-400 mb-0.5">
              {t("preAuth.nchic.summaryService", "الخدمة المسجلة")}
            </div>
            <div className="font-semibold text-slate-200">
              {auth.serviceItem?.name ||
                t("preAuth.add.generalRequest", "طلب تغطية مسبقة")}
            </div>
          </div>
          <div>
            <div className="text-slate-400 mb-0.5">
              {t("preAuth.nchic.summaryTotal", "إجمالي حصة المطالبة")}
            </div>
            <div className="text-base font-extrabold text-indigo-300 font-mono">
              <bdi>{computedTotalDb}</bdi>{" "}
              <span className="text-xs font-normal">د.ل</span>
            </div>
          </div>
        </div>

        {/* Payer Code + Priority + Inline National Eligibility Check */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 space-y-3 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-2 space-y-1.5">
              <label
                htmlFor="nchic-dispatch-payer-code"
                className="block font-bold text-slate-300"
              >
                {t(
                  "preAuth.nchic.payerCodeLabel",
                  "رمز الضامن في المنصة الوطنية",
                )}
              </label>
              <input
                id="nchic-dispatch-payer-code"
                dir="ltr"
                value={payerCode}
                onChange={(e) => setPayerCode(e.target.value)}
                placeholder="LY-LIBYA-INS"
                className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono focus:border-indigo-500 outline-none"
              />
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {QUICK_PAYERS.map((p) => (
                  <button
                    key={p.code}
                    type="button"
                    onClick={() => setPayerCode(p.code)}
                    className={`px-2 py-0.5 rounded-md border text-[11px] transition ${
                      payerCode.trim() === p.code
                        ? "border-indigo-500 bg-indigo-500/20 text-indigo-200 font-bold"
                        : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {p.labelAr} (<span className="font-mono">{p.code}</span>)
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="nchic-dispatch-priority"
                className="block font-bold text-slate-300"
              >
                {t("preAuth.nchic.priorityLabel", "أولوية المعالجة (FHIR)")}
              </label>
              <select
                id="nchic-dispatch-priority"
                value={priority}
                onChange={(e) =>
                  setPriority(e.target.value as "normal" | "stat" | "deferred")
                }
                className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 focus:border-indigo-500 outline-none"
              >
                <option value="normal">
                  {t("preAuth.nchic.priorityNormal", "عادي (Normal)")}
                </option>
                <option value="stat">
                  {t("preAuth.nchic.priorityStat", "عاجل / طارئ (STAT)")}
                </option>
                <option value="deferred">
                  {t("preAuth.nchic.priorityDeferred", "مؤجّل / مجدول (Deferred)")}
                </option>
              </select>

              <button
                type="button"
                disabled={eligLoading || payerCode.trim().length < 2}
                onClick={() => void handleCheckPatientEligibility()}
                className="w-full mt-1 px-3 py-2 rounded-xl border border-emerald-500/40 bg-emerald-950/40 hover:bg-emerald-900/50 text-emerald-300 font-bold flex items-center justify-center gap-1.5 transition disabled:opacity-50"
              >
                {eligLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5" />
                )}
                {t(
                  "preAuth.nchic.inlineEligBtn",
                  "تحقق فوري من سقف المريض الوطني",
                )}
              </button>
            </div>
          </div>

          {eligError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-rose-200">
              {eligError}
            </div>
          )}

          {eligResult?.coverage && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3 space-y-1.5">
              <div className="flex items-center justify-between font-bold text-emerald-300">
                <span>
                  {eligResult.beneficiary?.beneficiaryName ??
                    auth.patient.fullName}{" "}
                  · {eligResult.payer?.nameAr ?? payerCode}
                </span>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/20">
                  {eligResult.eligible
                    ? t("preAuth.nchic.eligibleBadge", "أهلية سارية")
                    : t("preAuth.nchic.ineligibleBadge", "غير مؤهل")}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-slate-200">
                <div>
                  {t("preAuth.nchic.annualLimitLabel", "السقف السنوي")}:{" "}
                  <bdi className="font-mono font-bold">
                    {Money.toFixed(eligResult.coverage.annualLimit)}
                  </bdi>
                </div>
                <div>
                  {t("preAuth.nchic.usedLabel", "المستهلك")}:{" "}
                  <bdi className="font-mono">
                    {Money.toFixed(eligResult.coverage.usedAmount)}
                  </bdi>
                </div>
                <div>
                  {t("preAuth.nchic.reservedLabel", "المحجوز (عابر للمنشآت)")}:{" "}
                  <bdi className="font-mono text-amber-300">
                    {Money.toFixed(eligResult.coverage.reservedAmount)}
                  </bdi>
                </div>
                <div>
                  {t("preAuth.nchic.remainingLabel", "المتبقي المتاح")}:{" "}
                  <bdi className="font-mono font-bold text-emerald-300">
                    {Money.toFixed(eligResult.coverage.remainingAmount)}
                  </bdi>
                </div>
              </div>
              {remainingCeilingExceedsWarning && (
                <p className="text-amber-300 text-[11px] pt-1">
                  {t(
                    "preAuth.nchic.ceilingExceededWarn",
                    "تنبيه: المبلغ المطلوب يتجاوز الرصيد المتاح حاليًا في السقف الوطني للمستفيد.",
                  )}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Services Table (CPT / Procedural Lines) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-bold text-slate-300">
              {t(
                "preAuth.nchic.servicesSectionTitle",
                "الخدمات والإجراءات المطلوبة (CPT / Service Codes)",
              )}
            </label>
            <button
              type="button"
              onClick={() =>
                setServices((prev) => [
                  ...prev,
                  { code: "", name: "", quantity: 1, unitPrice: "0.000" },
                ])
              }
              className="text-xs text-indigo-400 hover:text-indigo-300 font-semibold flex items-center gap-1 transition"
            >
              <Plus className="w-3.5 h-3.5" />
              {t("preAuth.nchic.addServiceBtn", "إضافة خدمة")}
            </button>
          </div>

          <div className="space-y-2">
            {services.map((svc, idx) => (
              <div
                key={idx}
                className="grid grid-cols-12 gap-2 items-center bg-slate-900/50 border border-slate-800 rounded-xl p-2"
              >
                <div className="col-span-12 sm:col-span-3">
                  <input
                    dir="ltr"
                    aria-label={t(
                      "preAuth.nchic.serviceCodeCol",
                      "رمز الخدمة (CPT)",
                    )}
                    value={svc.code}
                    onChange={(e) => {
                      const next = [...services];
                      next[idx] = { ...next[idx], code: e.target.value };
                      setServices(next);
                    }}
                    placeholder={t(
                      "preAuth.nchic.serviceCodePlaceholder",
                      "رمز الخدمة (CPT)",
                    )}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-100 focus:border-indigo-500 outline-none"
                  />
                </div>
                <div className="col-span-12 sm:col-span-4">
                  <input
                    aria-label={t("preAuth.nchic.serviceNameCol", "وصف الخدمة")}
                    value={svc.name}
                    onChange={(e) => {
                      const next = [...services];
                      next[idx] = { ...next[idx], name: e.target.value };
                      setServices(next);
                    }}
                    placeholder={t(
                      "preAuth.nchic.serviceNamePlaceholder",
                      "اسم ووصف الخدمة الطبية",
                    )}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 outline-none"
                  />
                </div>
                <div className="col-span-4 sm:col-span-2">
                  <input
                    dir="ltr"
                    type="number"
                    min={1}
                    max={999}
                    aria-label={t("preAuth.nchic.qtyCol", "الكمية")}
                    value={svc.quantity || ""}
                    onChange={(e) => {
                      const next = [...services];
                      next[idx] = {
                        ...next[idx],
                        quantity: Number(e.target.value),
                      };
                      setServices(next);
                    }}
                    placeholder={t("preAuth.placeholder.quantity", "الكمية")}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-100 focus:border-indigo-500 outline-none"
                  />
                </div>
                <div className="col-span-6 sm:col-span-2">
                  <input
                    dir="ltr"
                    type="number"
                    step="0.0001"
                    min="0.0001"
                    aria-label={t("preAuth.nchic.unitPriceCol", "سعر الوحدة")}
                    value={svc.unitPrice}
                    onChange={(e) => {
                      const next = [...services];
                      next[idx] = { ...next[idx], unitPrice: e.target.value };
                      setServices(next);
                    }}
                    placeholder={t("preAuth.placeholder.price", "السعر")}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-100 focus:border-indigo-500 outline-none"
                  />
                </div>
                <div className="col-span-2 sm:col-span-1 flex items-center justify-end gap-1">
                  {services.length > 1 && (
                    <button
                      type="button"
                      aria-label={t("common.delete", "حذف")}
                      onClick={() =>
                        setServices((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-950/60 transition"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Diagnoses Table (ICD-10) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-bold text-slate-300">
              {t(
                "preAuth.nchic.diagnosesSectionTitle",
                "التشخيصات الطبية (ICD-10)",
              )}
            </label>
            <button
              type="button"
              onClick={() =>
                setDiagnoses((prev) => [
                  ...prev,
                  { code: "", display: "", isPrimary: false },
                ])
              }
              className="text-xs text-indigo-400 hover:text-indigo-300 font-semibold flex items-center gap-1 transition"
            >
              <Plus className="w-3.5 h-3.5" />
              {t("preAuth.nchic.addDiagnosisBtn", "إضافة تشخيص")}
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {COMMON_ICD10_PRESETS.map((preset) => (
              <button
                key={preset.code}
                type="button"
                onClick={() =>
                  setDiagnoses((prev) => {
                    const next = [...prev];
                    if (next.length > 0) {
                      next[0] = {
                        ...next[0],
                        code: preset.code,
                        display: preset.label,
                      };
                    }
                    return next;
                  })
                }
                className="px-2 py-0.5 rounded-md border border-slate-700 bg-slate-900 text-[11px] text-slate-300 hover:border-indigo-500/60 transition"
              >
                <span className="font-mono text-indigo-300">{preset.code}</span>{" "}
                · {preset.label}
              </button>
            ))}
          </div>

          <div className="space-y-2">
            {diagnoses.map((diag, idx) => (
              <div
                key={idx}
                className="grid grid-cols-12 gap-2 items-center bg-slate-900/50 border border-slate-800 rounded-xl p-2"
              >
                <div className="col-span-4 sm:col-span-3">
                  <input
                    dir="ltr"
                    aria-label={t("preAuth.nchic.icd10Label", "رمز التشخيص (ICD-10)")}
                    value={diag.code}
                    onChange={(e) => {
                      const next = [...diagnoses];
                      next[idx] = { ...next[idx], code: e.target.value };
                      setDiagnoses(next);
                    }}
                    placeholder={t(
                      "preAuth.nchic.icdCodePlaceholder",
                      "رمز التشخيص (ICD-10)",
                    )}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-100 focus:border-indigo-500 outline-none"
                  />
                </div>
                <div className="col-span-8 sm:col-span-6">
                  <input
                    aria-label={t("preAuth.nchic.diagDisplayCol", "وصف التشخيص")}
                    value={diag.display}
                    onChange={(e) => {
                      const next = [...diagnoses];
                      next[idx] = { ...next[idx], display: e.target.value };
                      setDiagnoses(next);
                    }}
                    placeholder={t(
                      "preAuth.placeholder.diagnosisDesc",
                      "وصف التشخيص",
                    )}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 outline-none"
                  />
                </div>
                <div className="col-span-12 sm:col-span-3 flex items-center justify-between gap-2 text-xs">
                  <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={diag.isPrimary}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setDiagnoses((prev) =>
                          prev.map((item, i) => ({
                            ...item,
                            isPrimary:
                              i === idx
                                ? checked
                                : checked
                                  ? false
                                  : item.isPrimary,
                          })),
                        );
                      }}
                      className="rounded border-slate-700"
                    />
                    {t("preAuth.nphies.isPrimary", "رئيسي")}
                  </label>
                  {diagnoses.length > 1 && (
                    <button
                      type="button"
                      aria-label={t("common.delete", "حذف")}
                      onClick={() =>
                        setDiagnoses((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-950/60 transition"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Clinical Justification */}
        <div className="space-y-1.5 text-xs">
          <label
            htmlFor="nchic-clinical-justification"
            className="block font-bold text-slate-300"
          >
            {t(
              "preAuth.nchic.clinicalJustificationLabel",
              "المبرر السريري وملاحظات الطبيب",
            )}
          </label>
          <textarea
            id="nchic-clinical-justification"
            rows={2}
            maxLength={1000}
            value={clinicalJustification}
            onChange={(e) => setClinicalJustification(e.target.value)}
            placeholder={t(
              "preAuth.nchic.clinicalJustificationPlaceholder",
              "أدخل الأعراض، نتائج المختبر/الأشعة المبدئية، ومبرر الحاجة الطبية للإجراء...",
            )}
            className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 outline-none"
          />
        </div>

        {/* Clinical Attachments (existing + new upload) */}
        <div className="space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <label className="font-bold text-slate-300">
              {t(
                "preAuth.nchic.attachmentsLabel",
                "المرفقات السريرية الداعمة (تقارير / تحاليل / أشعة)",
              )}
            </label>
            {attachmentsLoading && (
              <span className="text-[11px] text-slate-400">
                {t("common.loading", "جارٍ التحميل...")}
              </span>
            )}
          </div>

          {existingAttachments.length > 0 && (
            <div className="space-y-1">
              {existingAttachments.map((att) => (
                <div
                  key={att.id}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-slate-300"
                >
                  <span className="flex items-center gap-1.5">
                    <FileCheck className="w-3.5 h-3.5 text-emerald-400" />
                    {att.title || att.originalFileName}
                  </span>
                  <span className="text-slate-400 font-mono text-[11px]">
                    {(att.sizeBytes / 1024).toFixed(0)} KB
                  </span>
                </div>
              ))}
            </div>
          )}

          <div
            onClick={() => fileInputRef.current?.click()}
            className="border-2 border-dashed border-slate-700 hover:border-indigo-500/60 rounded-xl p-4 text-center cursor-pointer transition bg-slate-900/30"
          >
            <FileCheck className="w-7 h-7 mx-auto text-slate-500 mb-1.5" />
            <p className="text-xs text-slate-400">
              {t(
                "preAuth.nchic.uploadHint",
                "اضغط لإرفاق تقارير طبية أو نتائج تحاليل أو صور أشعة (PDF, JPG, PNG — حتى 10MB)",
              )}
            </p>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.jpg,.jpeg,.png"
              aria-label={t(
                "preAuth.nchic.uploadInputLabel",
                "إرفاق ملفات سريرية",
              )}
              className="hidden"
              onChange={(e) => {
                handleSelectFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </div>

          {pendingFiles.length > 0 && (
            <div className="space-y-1">
              {pendingFiles.map((file, idx) => (
                <div
                  key={`${file.name}-${idx}`}
                  className="flex items-center justify-between rounded-lg border border-indigo-500/30 bg-indigo-950/30 px-3 py-1.5 text-slate-200"
                >
                  <span>
                    {file.name}{" "}
                    <span className="text-slate-400 font-mono text-[11px]">
                      ({(file.size / 1024).toFixed(0)} KB)
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingFiles((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="text-rose-400 hover:text-rose-300"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
          <div className="text-xs text-slate-400">
            {t("preAuth.nchic.totalSummary", "الإجمالي المرسل لحجز السقف")}:{" "}
            <strong className="text-slate-100 font-mono">
              <bdi>{computedTotalDb}</bdi> د.ل
            </strong>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold rounded-xl transition"
            >
              {t("common.cancel", "إلغاء")}
            </button>
            <button
              type="button"
              disabled={dispatchLoading || payerCode.trim().length < 2}
              onClick={() => void handleSubmitDispatch()}
              className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold rounded-xl shadow-lg flex items-center gap-2 transition"
            >
              {dispatchLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              {t("preAuth.nchic.dispatchSubmitBtn", "إرسال وحجز السقف الوطني")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
