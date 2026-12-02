// src/pages/insurance/PreAuthPage.tsx

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiClient } from "../api/apiClient";
import { toast } from "sonner";
import { formatDate } from "@/lib/utils";
import { FeatureGuard } from "@/components/FeatureGuard";
import { ShieldCheck, Upload, FileCheck, Loader2 } from "lucide-react";
import { PreAuthAttachmentsDialog } from "./PreAuthAttachmentsDialog";
import { Money } from "../utils/money";

type PreAuthorization = {
  id: number;
  hospitalId: number;
  patientId: number;
  policyId: number;
  serviceItemId: number | null;
  authCode: string | null;
  status: string;
  isPrescriptionRequest?: boolean;
  decisionReason?: string | null;
  prescription?: { id: number; encounterId: number; status: string; prepaidInvoiceId: number | null } | null;
  requestedAmount: number | null;
  approvedAmount: number | null;
  expiresAt: string | null;
  notes: string | null;
  createdAt: string;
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
    };
  };
  serviceItem?: {
    id: number;
    name: string;
    type: string;
  };
};

type PreAuthService = { id: number; name: string; code: string | null };
type CoverageBalance = {
  policyId: number;
  cap: string | null;
  remainingAmount: string | null;
  requiresReconciliation: boolean;
  mpiLinked?: boolean;
  linkedHospitalsCount?: number;
  otherHospitalsUsedAmount?: string;
  networkUsedAmount?: string;
  networkRemainingAmount?: string | null;
};

export default function PreAuthPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.dir?.() === "rtl" || i18n.language === "ar";
  const [auths, setAuths] = useState<PreAuthorization[]>([]);
  const [loading, setLoading] = useState(false);

  // Modals state
  const [showAddModal, setShowAddModal] = useState(false);
  const [showActionModal, setShowActionModal] = useState(false);
  const [selectedAuth, setSelectedAuth] = useState<PreAuthorization | null>(null);

  // Add Request State
  const [searchMrn, setSearchMrn] = useState("");
   
  const [foundPatient, setFoundPatient] = useState<any>(null);
  const [requestedAmount, setRequestedAmount] = useState("");
  const [services, setServices] = useState<PreAuthService[]>([]);
  const [serviceItemId, setServiceItemId] = useState("");
  const [loadingServices, setLoadingServices] = useState(false);
  const [coverageBalance, setCoverageBalance] = useState<CoverageBalance | null>(null);
  const [requestNotes, setRequestNotes] = useState("");

  // Action State (Approve/Reject)
  const [actionType, setActionType] = useState<"APPROVED" | "REJECTED">("APPROVED");
  const [authCode, setAuthCode] = useState("");
  const [decisionReason, setDecisionReason] = useState("");
  const [approvedAmount, setApprovedAmount] = useState("");
  const [expiresAt, setExpiresAt] = useState("");

  // NPHIES State
  const [showNphiesModal, setShowNphiesModal] = useState(false);
  const [nphiesAuth, setNphiesAuth] = useState<PreAuthorization | null>(null);
  const [attachmentsAuth, setAttachmentsAuth] = useState<PreAuthorization | null>(null);
  const [nphiesServices, setNphiesServices] = useState([{ code: "", name: "", quantity: 1, unitPrice: 0 }]);
  const [nphiesDiagnoses, setNphiesDiagnoses] = useState([{ code: "", display: "", isPrimary: true }]);
  const [nphiesFiles, setNphiesFiles] = useState<File[]>([]);
  const [nphiesLoading, setNphiesLoading] = useState(false);
  const [eligibilityLoading, setEligibilityLoading] = useState(false);

  // National Clearinghouse (NCHIC) Eligibility & Pre-Auth Dispatch State
  const [showNchicEligModal, setShowNchicEligModal] = useState(false);
  const [nchicEligPayerCode, setNchicEligPayerCode] = useState("LY-PHIF");
  const [nchicEligPolicyNumber, setNchicEligPolicyNumber] = useState("PHIF-2026-9001");
  const [nchicEligMemberNumber, setNchicEligMemberNumber] = useState("MEM-LY-9001");
  const [nchicEligNationalId, setNchicEligNationalId] = useState("");
  const [nchicEligLoading, setNchicEligLoading] = useState(false);
  const [nchicEligError, setNchicEligError] = useState<string | null>(null);
  const [nchicEligResult, setNchicEligResult] = useState<{
    eligible: boolean;
    contractCode?: string;
    payer?: { nameAr?: string; code?: string };
    beneficiary?: { beneficiaryName?: string; policyNumber?: string; memberNumber?: string };
    coverage?: {
      annualLimit: string;
      usedAmount: string;
      reservedAmount: string;
      remainingAmount: string;
      copayPercent?: string;
    };
  } | null>(null);

  const [nchicDispatchAuth, setNchicDispatchAuth] = useState<PreAuthorization | null>(null);
  const [nchicDispatchPayerCode, setNchicDispatchPayerCode] = useState("LY-PHIF");
  const [nchicDispatchIcd10, setNchicDispatchIcd10] = useState("R69");
  const [nchicDispatchServiceCode, setNchicDispatchServiceCode] = useState("");
  const [nchicDispatchLoading, setNchicDispatchLoading] = useState(false);
  const [nchicDispatchError, setNchicDispatchError] = useState<string | null>(null);

  const inferNationalPayerCode = (name?: string) => {
    const raw = (name ?? "").toLowerCase();
    if (raw.includes("ليبيا") || raw.includes("libya")) return "LY-LIBYA-INS";
    if (raw.includes("الصحارى") || raw.includes("sahara")) return "LY-SAHARA-INS";
    return "LY-PHIF";
  };

  const openNchicDispatchModal = (auth: PreAuthorization) => {
    setNchicDispatchAuth(auth);
    setNchicDispatchPayerCode(inferNationalPayerCode(auth.policy?.provider?.name));
    setNchicDispatchIcd10("R69");
    setNchicDispatchServiceCode("");
    setNchicDispatchError(null);
  };

  const handleCheckNchicEligibility = async () => {
    setNchicEligError(null);
    setNchicEligResult(null);
    setNchicEligLoading(true);
    try {
      const { data } = await apiClient.post("/rcm/claims/clearinghouse/eligibility", {
        payerCode: nchicEligPayerCode.trim(),
        policyNumber: nchicEligPolicyNumber.trim(),
        memberNumber: nchicEligMemberNumber.trim(),
        ...(nchicEligNationalId.trim() ? { nationalId: nchicEligNationalId.trim() } : {}),
      });
      setNchicEligResult(data);
      toast.success(
        t("preAuth.nchic.eligibilitySuccess", "✅ المستفيد مؤهل في المنصة الوطنية والسقف نشط."),
      );
    } catch (error) {
      const msg = (error as { response?: { data?: { message?: unknown } } }).response?.data?.message;
      const text =
        typeof msg === "string"
          ? msg
          : t("preAuth.nchic.eligibilityFailed", "تعذر التحقق من الأهلية في المنصة الوطنية");
      setNchicEligError(text);
      toast.error(text);
    } finally {
      setNchicEligLoading(false);
    }
  };

  const handleDispatchPreAuthToNchic = async () => {
    if (!nchicDispatchAuth) return;
    setNchicDispatchError(null);
    setNchicDispatchLoading(true);
    try {
      const { data } = await apiClient.post<{ caseNumber?: string }>(
        `/rcm/claims/clearinghouse/pre-auths/${nchicDispatchAuth.id}/dispatch`,
        {
          payerCode: nchicDispatchPayerCode.trim(),
          requestId: crypto.randomUUID(),
          icd10Code: nchicDispatchIcd10.trim() || "R69",
          ...(nchicDispatchServiceCode.trim()
            ? { serviceCode: nchicDispatchServiceCode.trim() }
            : {}),
        },
      );
      toast.success(
        t("preAuth.nchic.dispatchedSuccess", {
          caseNumber: data?.caseNumber ?? "",
        }),
      );
      setNchicDispatchAuth(null);
      await loadData();
    } catch (error) {
      const msg = (error as { response?: { data?: { message?: unknown } } }).response?.data?.message;
      const text =
        typeof msg === "string"
          ? msg
          : t("preAuth.toast.updateFailed", "فشل التحديث");
      setNchicDispatchError(text);
      toast.error(text);
    } finally {
      setNchicDispatchLoading(false);
    }
  };

  const loadData = async () => {
    setLoading(true);
    try {
      const res = await apiClient.get<PreAuthorization[]>("/insurance/pre-auth");
      setAuths(res.data);
    } catch {
      toast.error(t("common.loadFailed", "فشل التحميل"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const patientIdForBalance = foundPatient?.id;
  useEffect(() => {
    setCoverageBalance(null);
    if (!showAddModal || !patientIdForBalance) return;
    const controller = new AbortController();
    apiClient.get<CoverageBalance | null>(`/insurance/coverage-balance/${patientIdForBalance}`, {
      signal: controller.signal,
    }).then(({ data }) => {
      if (!controller.signal.aborted) setCoverageBalance(data);
    }).catch(() => {
      if (!controller.signal.aborted)
        toast.error(t("preAuth.coverage.loadFailed", "تعذر قراءة رصيد التغطية."));
    });
    return () => controller.abort();
  }, [showAddModal, patientIdForBalance, t]);

  useEffect(() => {
    if (!showAddModal) return;
    let active = true;
    setLoadingServices(true);
    setServices([]);
    setServiceItemId("");
    apiClient.get<PreAuthService[]>("/insurance/pre-auth/services")
      .then(({ data }) => { if (active) setServices(data); })
      .catch(() => {
        if (active) toast.error(t("preAuth.add.serviceLoadFailed", "تعذر تحميل خدمات الموافقة."));
      })
      .finally(() => { if (active) setLoadingServices(false); });
    return () => { active = false; };
  }, [showAddModal, t]);

  const searchPatient = async () => {
    if (!searchMrn) return;
    try {
      const res = await apiClient.get(`/patients/search?query=${searchMrn}`);
      if (res.data.length > 0) {
        // Need to check if patient has active policy
        const patientId = res.data[0].id;
        const patRes = await apiClient.get(`/patients/${patientId}`);
        if (!patRes.data.insurancePolicy) {
          toast.warning(t("preAuth.toast.noActivePolicy", "هذا المريض ليس لديه بوليصة تأمين فعالة."));
          setFoundPatient(null);
        } else {
          setFoundPatient(patRes.data);
          toast.success(t("common.patientFound", "تم العثور على المريض"));
        }
      } else {
        toast.error(t("common.patientNotFound", "لم يتم العثور على المريض"));
      }
    } catch {
      toast.error(t("common.searchError", "خطأ في البحث"));
    }
  };

  const handleAddSubmit = async () => {
    if (!foundPatient) return;
    try {
      await apiClient.post("/insurance/pre-auth", {
        patientId: foundPatient.id,
        policyId: foundPatient.insurancePolicy.id,
        serviceItemId: serviceItemId ? Number(serviceItemId) : undefined,
        requestedAmount: requestedAmount || undefined,
        notes: requestNotes,
      });
      toast.success(t("preAuth.toast.createdSuccess", "تم تسجيل طلب الموافقة بنجاح"));
      setShowAddModal(false);
      setFoundPatient(null);
      setSearchMrn("");
      setRequestedAmount("");
      setRequestNotes("");
      loadData();
    } catch {
      toast.error(t("common.addFailed", "فشل الإضافة"));
    }
  };

  const openActionModal = (auth: PreAuthorization, type: "APPROVED" | "REJECTED") => {
    setSelectedAuth(auth);
    setActionType(type);
    setAuthCode(auth.authCode || "");
    setDecisionReason("");
    setApprovedAmount(auth.approvedAmount ? String(auth.approvedAmount) : "");
    // Default expiry 30 days from now if not set
    const defaultExpiry = new Date();
    defaultExpiry.setDate(defaultExpiry.getDate() + 30);
    setExpiresAt(auth.expiresAt ? auth.expiresAt.substring(0, 10) : defaultExpiry.toISOString().substring(0, 10));
    setShowActionModal(true);
  };

  // === NPHIES: Eligibility Check ===
  const checkEligibility = async () => {
    if (!foundPatient || !foundPatient.insurancePolicy) return;
    setEligibilityLoading(true);
    try {
      const res = await apiClient.post("/integration/nphies/eligibility/check", {
        patient: {
          id: String(foundPatient.id),
          fullName: foundPatient.fullName,
          nationalId: foundPatient.nationalId,
          dateOfBirth: foundPatient.dateOfBirth,
          gender: foundPatient.gender,
          phone: foundPatient.phone,
        },
        insurance: {
          memberId: foundPatient.insuranceMemberId || "",
          payerIdentifier: foundPatient.insurancePolicy.provider?.code || "",
          payerName: foundPatient.insurancePolicy.provider?.name || "",
        },
      });
      if (res.data?.eligible) {
        toast.success(t("preAuth.toast.nphiesEligible", "✅ المريض مؤهل تأمينياً عبر NPHIES"));
      } else {
        toast.error(`❌ غير مؤهل: ${res.data?.errorMessage || res.data?.status || "سبب غير محدد"}`);
      }
    } catch {
      toast.error(t("preAuth.toast.nphiesEligibilityFailed", "فشل التحقق من الأهلية عبر NPHIES"));
    } finally {
      setEligibilityLoading(false);
    }
  };

  // === NPHIES: Open Pre-Auth Submission Modal ===
  const openNphiesModal = (auth: PreAuthorization) => {
    setNphiesAuth(auth);
    setNphiesServices([{ code: "", name: "", quantity: 1, unitPrice: Number(auth.requestedAmount || 0) }]);
    setNphiesDiagnoses([{ code: "", display: "", isPrimary: true }]);
    setNphiesFiles([]);
    setShowNphiesModal(true);
  };

  // === NPHIES: Submit Pre-Auth ===
  const handleNphiesSubmit = async () => {
    if (!nphiesAuth) return;
    if (nphiesServices.some(s => !s.code)) {
      toast.warning(t("preAuth.toast.cptCodeRequired", "يرجى إدخال رمز الخدمة (CPT Code) لكل خدمة"));
      return;
    }
    if (nphiesDiagnoses.some(d => !d.code)) {
      toast.warning(t("preAuth.toast.icdCodeRequired", "يرجى إدخال رمز التشخيص (ICD-10) لكل تشخيص"));
      return;
    }
    setNphiesLoading(true);
    try {
      const res = await apiClient.post("/integration/nphies/preauth/submit", {
        patient: {
          id: String(nphiesAuth.patient.id),
          fullName: nphiesAuth.patient.fullName,
          nationalId: undefined,
          gender: undefined,
        },
        insurance: {
          memberId: nphiesAuth.patient.insuranceMemberId || "",
          payerIdentifier: nphiesAuth.policy.provider?.name || "",
          payerName: nphiesAuth.policy.provider?.name || "",
        },
        services: nphiesServices,
        diagnoses: nphiesDiagnoses,
      });
      if (res.data?.accepted) {
        toast.success(t("preAuth.toast.nphiesAccepted", { claimId: res.data.nphiesClaimId || "—", defaultValue: `✅ تم قبول الموافقة المسبقة — رقم NPHIES: ${res.data.nphiesClaimId || "—"}` }));
        // Route NPHIES electronic approval through the unified governed decision pipeline
        if (res.data.nphiesClaimId) {
          await apiClient.post(`/insurance/payer-portal/pre-auths/${nphiesAuth.id}/decision`, {
            requestId: crypto.randomUUID(),
            decision: "APPROVED",
            decisionReason: "اعتماد إلكتروني فوري عبر منصة نفيس (NPHIES)",
            authCode: res.data.nphiesClaimId,
            ...(nphiesAuth.requestedAmount ? { approvedAmount: String(nphiesAuth.requestedAmount) } : {}),
          }).catch(() => {});
        }
        setShowNphiesModal(false);
        loadData();
      } else {
        toast.error(`❌ {t("common.reject", "رفض")} NPHIES: ${res.data?.errorMessage || "سبب غير محدد"}`);
      }
    } catch {
      toast.error(t("preAuth.toast.nphiesSubmitFailed", "فشل الإرسال إلى منصة نفيس (NPHIES)"));
    } finally {
      setNphiesLoading(false);
    }
  };

  const handleActionSubmit = async () => {
    if (!selectedAuth) return;
    if (decisionReason.trim().length < 5) {
      toast.warning(t("preAuth.prescription.reasonRequired", "أدخل سبب القرار بخمسة أحرف على الأقل."));
      return;
    }
    if (actionType === "APPROVED" && !authCode.trim()) {
      toast.warning(t("preAuth.toast.authCodeRequired", "رقم الموافقة (Auth Code) إجباري عند القبول"));
      return;
    }
    if (actionType === "APPROVED" && selectedAuth.serviceItem?.type === "PHARMACY" && !approvedAmount) {
      toast.warning(t("preAuth.action.pharmacyAmountRequired", "أدخل المبلغ المعتمد الذي يغطي حصة التأمين."));
      return;
    }

    try {
      if (selectedAuth.isPrescriptionRequest) {
        await apiClient.patch(`/insurance/pre-auth/${selectedAuth.id}`, {
          status: actionType,
          authCode: actionType === "APPROVED" ? authCode.trim() : null,
          approvedAmount: actionType === "APPROVED" && approvedAmount ? approvedAmount : null,
          expiresAt: actionType === "APPROVED" && expiresAt ? new Date(expiresAt).toISOString() : null,
          decisionReason: decisionReason.trim(),
        });
      } else {
        await apiClient.post(`/insurance/payer-portal/pre-auths/${selectedAuth.id}/decision`, {
          requestId: crypto.randomUUID(),
          decision: actionType,
          decisionReason: decisionReason.trim(),
          authCode: actionType === "APPROVED" ? authCode.trim() : undefined,
          approvedAmount: actionType === "APPROVED" && approvedAmount ? approvedAmount : undefined,
          expiresAt: actionType === "APPROVED" && expiresAt ? new Date(expiresAt).toISOString() : undefined,
        });
      }
      toast.success(t("preAuth.toast.updatedSuccess", "تم تحديث حالة الموافقة بنجاح"));
      setShowActionModal(false);
      loadData();
    } catch (error) {
      const message = (error as { response?: { data?: { message?: unknown } } }).response?.data?.message;
      toast.error(typeof message === "string" ? message : t("preAuth.toast.updateFailed", "فشل التحديث"));
    }
  };

  return (
    <div className="p-6 text-slate-100 h-full flex flex-col space-y-6" dir={isRtl ? "rtl" : "ltr"}>
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold mb-1">{t("preAuth.title", "الموافقات المسبقة (Pre-Auth)")}</h1>
          <p className="text-sm text-slate-400">{t("preAuth.subtitle", "متابعة طلبات الموافقة الواردة والصادرة لشركات التأمين.")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setNchicEligError(null);
              setShowNchicEligModal(true);
            }}
            className="px-4 py-2 bg-emerald-700 hover:bg-emerald-600 rounded-xl text-sm font-bold flex items-center gap-1.5 transition"
          >
            <ShieldCheck className="w-4 h-4" />
            {t("preAuth.nchic.eligibilityOpenBtn", "فحص الأهلية الوطنية (NCHIC)")}
          </button>
          <button
            onClick={loadData}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-700 rounded-xl text-sm transition"
          >
            {t("common.refresh", "تحديث")} 🔄
          </button>
          <button
            onClick={() => setShowAddModal(true)}
            className="px-4 py-2 bg-sky-600 hover:bg-sky-500 rounded-xl text-sm font-bold shadow-lg transition"
          >
            {t("preAuth.btn.newRequest", "+ طلب موافقة جديد")}
          </button>
        </div>
      </div>

      <div className="flex-1 bg-slate-900/50 border border-slate-800 rounded-2xl overflow-auto p-4">
        <table className="w-full text-sm text-start">
          <thead className="text-slate-400 border-b border-slate-800">
            <tr>
              <th className="px-4 py-3">التاريخ</th>
              <th className="px-4 py-3">المريض</th>
              <th className="px-4 py-3">الشركة و الوثيقة</th>
              <th className="px-4 py-3">المبلغ المطلوب</th>
              <th className="px-4 py-3">حالة الطلب</th>
              <th className="px-4 py-3">رقم الموافقة</th>
              <th className="px-4 py-3 text-center">إجراءات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {loading && (
              <tr>
                <td colSpan={7} className="text-center py-10 text-slate-500">
                  جارِ التحميل...
                </td>
              </tr>
            )}
            {!loading && auths.length === 0 && (
              <tr>
                <td colSpan={7} className="text-center py-10 text-slate-500">
                  {t("preAuth.empty", "لا توجد طلبات جارية.")}
                </td>
              </tr>
            )}
            {!loading &&
              auths.map((auth) => (
                <tr key={auth.id} className="hover:bg-slate-800/40">
                  <td className="px-4 py-3 text-slate-300">
                    {formatDate(auth.createdAt)}
                  </td>
                  <td className="px-4 py-3 font-medium">
                    {auth.patient.fullName}
                    <div className="text-xs text-slate-500">
                      {auth.patient.mrn} | {auth.patient.insuranceMemberId || t("preAuth.noMemberId", "بدون رقم أجنبي")}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-slate-300">
                    <div className="font-bold text-sky-400">{auth.policy.provider.name}</div>
                    <div className="text-xs">{auth.policy.name}</div>
                    {auth.prescription && (
                      <div className="text-xs text-slate-400">
                        {t("preAuth.prescription.reference", { id: auth.prescription.id })}
                        {auth.prescription.prepaidInvoiceId != null && (
                          <span className="ms-2">{t("preAuth.prescription.invoice", { id: auth.prescription.prepaidInvoiceId })}</span>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-orange-300 font-bold">
                    {auth.requestedAmount ? `${auth.requestedAmount} دينار` : "—"}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`px-2 py-1 rounded text-[10px] font-bold ${
                        auth.status === "APPROVED"
                          ? "bg-emerald-900/40 text-emerald-400"
                          : auth.status === "REJECTED"
                          ? "bg-rose-900/40 text-rose-400"
                          : "bg-amber-900/40 text-amber-400"
                      }`}
                    >
                      {auth.status === "PENDING" ? t("preAuth.status.pending", "قيد الانتظار") : auth.status === "APPROVED" ? t("preAuth.status.approved", "موافق عليه") : t("preAuth.status.rejected", "مرفوض")}
                    </span>
                    {auth.decisionReason && <p className="mt-1 text-xs text-slate-400">{auth.decisionReason}</p>}
                    {auth.isPrescriptionRequest && auth.status === "APPROVED" && auth.expiresAt &&
                      new Date(auth.expiresAt).getTime() <= Date.now() && (
                        <p className="mt-1 text-xs text-amber-300">{t("preAuth.prescription.expired")}</p>
                      )}
                  </td>
                  <td className="px-4 py-3">
                    {auth.authCode ? (
                      <span className="font-mono text-emerald-400 font-bold bg-emerald-950/50 px-2 py-1 rounded">
                        {auth.authCode}
                      </span>
                    ) : (
                      <span className="text-slate-500 text-xs">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-center">
                    <div className="flex items-center justify-center gap-2 flex-wrap">
                      {(auth.status === "PENDING" || (auth.status === "REJECTED" && auth.prescription?.status === "DRAFT")) && (
                        <>
                          <button
                            onClick={() => openActionModal(auth, "APPROVED")}
                            className="px-3 py-1 bg-emerald-600/20 hover:bg-emerald-600/40 text-emerald-400 border border-emerald-500/30 rounded text-xs transition"
                          >
                            {t("common.confirm", "تأكيد")}
                          </button>
                          {auth.status === "PENDING" && <button
                            onClick={() => openActionModal(auth, "REJECTED")}
                            className="px-3 py-1 bg-rose-600/20 hover:bg-rose-600/40 text-rose-400 border border-rose-500/30 rounded text-xs transition"
                          >
                            رفض
                          </button>}
                          {!auth.isPrescriptionRequest && auth.status === "PENDING" && (
                            <button
                              type="button"
                              onClick={() => openNchicDispatchModal(auth)}
                              className="px-3 py-1 bg-indigo-600/20 hover:bg-indigo-600/40 text-indigo-300 border border-indigo-500/30 rounded text-xs transition flex items-center gap-1"
                            >
                              <Upload className="w-3 h-3" />{" "}
                              {t("preAuth.nchic.dispatchRowBtn", "إرسال لـ NCHIC")}
                            </button>
                          )}
                          {!auth.isPrescriptionRequest && <FeatureGuard feature="INSURANCE_INTEGRATION">
                            <button
                              onClick={() => openNphiesModal(auth)}
                              className="px-3 py-1 bg-violet-600/20 hover:bg-violet-600/40 text-violet-400 border border-violet-500/30 rounded text-xs transition flex items-center gap-1"
                            >
                              <Upload className="w-3 h-3" /> {t("preAuth.btn.nphies", "نفيس")}
                            </button>
                          </FeatureGuard>}
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => setAttachmentsAuth(auth)}
                        className="px-3 py-1 bg-sky-600/20 hover:bg-sky-600/40 text-sky-300 border border-sky-500/30 rounded text-xs transition"
                      >
                        {t("preAuth.attachments.open", "المرفقات")}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      {/* Add Request Modal */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4 backdrop-blur-sm animate-in fade-in">
          <div className="bg-slate-950 border border-slate-700 rounded-2xl p-6 w-full max-w-lg shadow-2xl animate-in zoom-in-95">
            <h3 className="text-xl font-bold text-sky-400 mb-4">{t("preAuth.add.modalTitle", "إنشاء طلب موافقة مسبقة")}</h3>
            
            <div className="space-y-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1">{t("preAuth.add.searchLabel", "البحث عن مريض (الاسم، رقم الملف، الهاتف)")} <span className="text-rose-500">*</span></label>
                <div className="flex gap-2">
                  <input
                    value={searchMrn}
                    onChange={(e) => setSearchMrn(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && searchPatient()}
                    placeholder="مثال: أحمد، MRN-0001، 09..."
                    className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm focus:border-sky-500 outline-none"
                  />
                  <button onClick={searchPatient} className="px-4 py-2 bg-slate-800 hover:bg-slate-700 rounded-xl text-sm">{t("common.search", "بحث")}</button>
                  <FeatureGuard feature="INSURANCE_INTEGRATION">
                    <button
                      onClick={checkEligibility}
                      disabled={!foundPatient || eligibilityLoading}
                      className="px-4 py-2 bg-violet-700 hover:bg-violet-600 disabled:opacity-40 rounded-xl text-sm flex items-center gap-1 whitespace-nowrap transition"
                    >
                      {eligibilityLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldCheck className="w-3 h-3" />}
                      {t("preAuth.add.nphiesEligibility", "أهلية NPHIES")}
                    </button>
                  </FeatureGuard>
                </div>
              </div>

              {foundPatient && (
                <div className="bg-sky-900/10 border border-sky-500/30 rounded-xl p-3 text-sm flex justify-between items-center">
                  <div>
                    <div className="font-bold text-white">{foundPatient.fullName}</div>
                    <div className="text-xs text-sky-300 mt-1">البوليصة: {foundPatient.insurancePolicy?.name}</div>
                  </div>
                  <div className="text-xs bg-slate-800 px-2 py-1 rounded">{t("preAuth.add.insuranceMemberId", "رقم التأمين:")} {foundPatient.insuranceMemberId || t("common.notAvailable", "غير متوفر")}</div>
                </div>
              )}

              {coverageBalance?.cap != null && (
                <p className="text-sm text-slate-300">
                  {coverageBalance.requiresReconciliation
                    ? t("preAuth.coverage.reconciliation", "تحتاج الفواتير السابقة إلى مطابقة قبل عرض الرصيد.")
                    : <>
                        {t("preAuth.coverage.remaining", "رصيد التغطية المتبقي")}{" "}
                        <bdi>{coverageBalance.remainingAmount}</bdi>{" "}
                        {t("preAuth.coverage.currency", "د.ل.")}
                        {coverageBalance.mpiLinked && coverageBalance.networkRemainingAmount != null && (
                          <span className="ms-2 text-xs text-sky-300">
                            ({t("preAuth.coverage.networkRemaining", "المتبقي بالشبكة الوطنية MPI")}: <bdi>{coverageBalance.networkRemainingAmount}</bdi>
                            {coverageBalance.otherHospitalsUsedAmount && Money.decimal(coverageBalance.otherHospitalsUsedAmount).gt(0) && (
                              <> · {t("preAuth.coverage.otherHospitalsUsed", "مستهلك بمستشفيات أخرى")}: <bdi>{coverageBalance.otherHospitalsUsedAmount}</bdi></>
                            )})
                          </span>
                        )}
                      </>}
                </p>
              )}

              <label className="block text-xs text-slate-400">
                {t("preAuth.add.serviceLabel", "الخدمة المطلوب اعتمادها")}
                <select
                  className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm"
                  value={serviceItemId}
                  disabled={loadingServices}
                  onChange={(event) => setServiceItemId(event.target.value)}
                >
                  <option value="">{t("preAuth.add.generalRequest", "طلب عام")}</option>
                  {services.map((service) => (
                    <option key={service.id} value={service.id}>
                      {service.name}{service.code ? ` · ${service.code}` : ""}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <label className="block text-xs text-slate-400 mb-1">{t("preAuth.add.requestedAmountLabel", "المبلغ المطلوب (اختياري)")}</label>
                <input
                  type="number"
                  value={requestedAmount}
                  onChange={(e) => setRequestedAmount(e.target.value)}
                  placeholder="مثال: 500"
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm focus:border-sky-500 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1">{t("preAuth.add.notesLabel", "ملاحظات / وصف الخدمة المطلوبة")}</label>
                <textarea
                  value={requestNotes}
                  onChange={(e) => setRequestNotes(e.target.value)}
                  placeholder={t("preAuth.placeholder.notes", "تفاصيل التقرير الطبي واسم الطبيب المعالج...")}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm focus:border-sky-500 outline-none h-24"
                />
              </div>
            </div>

            <div className="flex justify-end gap-3 mt-6">
              <button onClick={() => setShowAddModal(false)} className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-sm rounded-xl">{t("common.cancel", "إلغاء")}</button>
              <button disabled={!foundPatient} onClick={handleAddSubmit} className="disabled:opacity-50 px-6 py-2 bg-sky-600 hover:bg-sky-500 text-white text-sm font-bold rounded-xl shadow-lg">{t("common.save", "حفظ الطلب")}</button>
            </div>
          </div>
        </div>
      )}

      {/* Action Modal (Approve/Reject) */}
      {showActionModal && selectedAuth && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4 backdrop-blur-sm animate-in fade-in">
          <div className="bg-slate-950 border border-slate-700 rounded-2xl p-6 w-full max-w-md shadow-2xl animate-in zoom-in-95">
            <h3 className={`text-xl font-bold mb-4 ${actionType === "APPROVED" ? "text-emerald-400" : "text-rose-400"}`}>
              {actionType === "APPROVED" ? t("preAuth.action.approveTitle", "تسجيل الموافقة") : t("preAuth.action.rejectTitle", "تسجيل الرفض")}
            </h3>
            
            <div className="bg-slate-900 border border-slate-800 p-3 rounded-lg mb-4 text-xs space-y-1">
              <div><span className="text-slate-400">المريض:</span> {selectedAuth.patient.fullName}</div>
              <div><span className="text-slate-400">الشركة:</span> {selectedAuth.policy.provider.name}</div>
              {selectedAuth.requestedAmount && <div><span className="text-slate-400">المبلغ المطلوب:</span> {selectedAuth.requestedAmount}</div>}
            </div>

            {actionType === "APPROVED" && (
              <div className="space-y-4">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">{t("preAuth.action.authCodeLabel", "رقم الموافقة الممنوح (Auth Code)")} <span className="text-rose-500">*</span></label>
                  <input
                    value={authCode}
                    onChange={(e) => setAuthCode(e.target.value)}
                    placeholder="مثال: AUTH-987654321"
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm focus:border-emerald-500 outline-none font-mono"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">
                      {selectedAuth.isPrescriptionRequest || selectedAuth.serviceItem?.type === "PHARMACY"
                        ? t("preAuth.prescription.approvedAmount", "المبلغ الذي وافق التأمين على تغطيته")
                        : t("preAuth.action.approvedAmountLabel", "المبلغ الموافق عليه (اختياري)")}
                    </label>
                    <input
                      type="number"
                      step="0.001"
                      value={approvedAmount}
                      onChange={(e) => setApprovedAmount(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm focus:border-emerald-500 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">{t("preAuth.action.endDateLabel", "تاريخ الانتهاء")}</label>
                    <input
                      type="date"
                      value={expiresAt}
                      onChange={(e) => setExpiresAt(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm focus:border-emerald-500 outline-none [&::-webkit-calendar-picker-indicator]:invert"
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="mt-3">
              <div className="flex items-center gap-1 text-sm text-slate-300">
                <label htmlFor="preauth-decision-reason">
                  {t("preAuth.prescription.reason", "سبب القرار")}
                </label>
                <span aria-hidden="true" className="text-rose-500">*</span>
              </div>
              <textarea
                id="preauth-decision-reason"
                value={decisionReason}
                maxLength={1000}
                placeholder={t("preAuth.action.reasonPlaceholder", "اذكر المبرر الطبي أو التأميني للقرار (5 أحرف على الأقل)...")}
                onChange={(event) => setDecisionReason(event.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-900 p-2 text-xs"
              />
            </div>

            <div className="flex justify-end gap-3 mt-6">
              <button onClick={() => setShowActionModal(false)} className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-sm rounded-xl">{t("common.cancel", "إلغاء")}</button>
              <button 
                onClick={handleActionSubmit} 
                className={`px-6 py-2 text-white text-sm font-bold rounded-xl shadow-lg transition ${
                  actionType === "APPROVED" ? "bg-emerald-600 hover:bg-emerald-500" : "bg-rose-600 hover:bg-rose-500"
                }`}
              >
                {actionType === "APPROVED" ? t("preAuth.action.confirmApprove", "تأكيد الموافقة") : t("preAuth.action.confirmReject", "تأكيد الرفض")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* NPHIES Submission Modal */}
      {showNphiesModal && nphiesAuth && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4 backdrop-blur-sm animate-in fade-in">
          <div className="bg-slate-950 border border-violet-500/30 rounded-2xl p-6 w-full max-w-2xl shadow-2xl animate-in zoom-in-95 max-h-[90vh] overflow-y-auto">
            <h3 className="text-xl font-bold text-violet-400 mb-1 flex items-center gap-2">
              <Upload className="w-5 h-5" /> {t("preAuth.nphies.modalTitle", "إرسال إلى منصة نفيس (NPHIES)")}
            </h3>
            <p className="text-xs text-slate-500 mb-4">{t("preAuth.nphies.subtitle", "موافقة مسبقة")} — {nphiesAuth.patient.fullName} — {nphiesAuth.policy.provider.name}</p>

            {/* Services */}
            <div className="mb-4">
              <label className="block text-xs font-bold text-slate-400 mb-2">{t("preAuth.nphies.servicesLabel", "الخدمات المطلوبة (CPT Codes)")}</label>
              {nphiesServices.map((svc, idx) => (
                <div key={idx} className="grid grid-cols-4 gap-2 mb-2">
                  <input value={svc.code} onChange={e => { const n = [...nphiesServices]; n[idx].code = e.target.value; setNphiesServices(n); }}
                    placeholder={t("preAuth.placeholder.cptCode", "رمز CPT")} className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs focus:border-violet-500 outline-none" />
                  <input value={svc.name} onChange={e => { const n = [...nphiesServices]; n[idx].name = e.target.value; setNphiesServices(n); }}
                    placeholder={t("preAuth.placeholder.serviceName", "اسم الخدمة")} className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs focus:border-violet-500 outline-none" />
                  <input type="number" value={svc.quantity} onChange={e => { const n = [...nphiesServices]; n[idx].quantity = Number(e.target.value); setNphiesServices(n); }}
                    placeholder={t("preAuth.placeholder.quantity", "الكمية")} className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs focus:border-violet-500 outline-none" />
                  <input type="number" value={svc.unitPrice} onChange={e => { const n = [...nphiesServices]; n[idx].unitPrice = Number(e.target.value); setNphiesServices(n); }}
                    placeholder={t("preAuth.placeholder.price", "السعر")} className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs focus:border-violet-500 outline-none" />
                </div>
              ))}
              <button onClick={() => setNphiesServices([...nphiesServices, { code: "", name: "", quantity: 1, unitPrice: 0 }])}
                className="text-xs text-violet-400 hover:text-violet-300 transition">{t("preAuth.nphies.addServiceBtn", "+ إضافة خدمة")}</button>
            </div>

            {/* Diagnoses */}
            <div className="mb-4">
              <label className="block text-xs font-bold text-slate-400 mb-2">{t("preAuth.nphies.diagnosesLabel", "التشخيصات (ICD-10)")}</label>
              {nphiesDiagnoses.map((diag, idx) => (
                <div key={idx} className="grid grid-cols-3 gap-2 mb-2">
                  <input value={diag.code} onChange={e => { const n = [...nphiesDiagnoses]; n[idx].code = e.target.value; setNphiesDiagnoses(n); }}
                    placeholder={t("preAuth.placeholder.icdCode", "رمز ICD-10")} className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs focus:border-violet-500 outline-none" />
                  <input value={diag.display} onChange={e => { const n = [...nphiesDiagnoses]; n[idx].display = e.target.value; setNphiesDiagnoses(n); }}
                    placeholder={t("preAuth.placeholder.diagnosisDesc", "وصف التشخيص")} className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs focus:border-violet-500 outline-none" />
                  <label className="flex items-center gap-1 text-xs text-slate-400">
                    <input type="checkbox" checked={diag.isPrimary} onChange={e => { const n = [...nphiesDiagnoses]; n[idx].isPrimary = e.target.checked; setNphiesDiagnoses(n); }}
                      className="rounded border-slate-700" /> {t("preAuth.nphies.isPrimary", "رئيسي")}
                  </label>
                </div>
              ))}
              <button onClick={() => setNphiesDiagnoses([...nphiesDiagnoses, { code: "", display: "", isPrimary: false }])}
                className="text-xs text-violet-400 hover:text-violet-300 transition">{t("preAuth.nphies.addDiagnosisBtn", "+ إضافة تشخيص")}</button>
            </div>

            {/* Attachments */}
            <div className="mb-5">
              <label className="block text-xs font-bold text-slate-400 mb-2">{t("preAuth.nphies.attachmentsLabel", "المرفقات السريرية (اختياري)")}</label>
              <div className="border-2 border-dashed border-slate-700 hover:border-violet-500/50 rounded-xl p-4 text-center transition cursor-pointer"
                onClick={() => document.getElementById('nphies-file-input')?.click()}>
                <FileCheck className="w-8 h-8 mx-auto text-slate-600 mb-2" />
                <p className="text-xs text-slate-500">{t("preAuth.nphies.uploadHint", "اضغط لرفع تقارير طبية أو صور أشعة (PDF, JPG, PNG)")}</p>
                <input id="nphies-file-input" type="file" multiple accept=".pdf,.jpg,.jpeg,.png" className="hidden"
                  onChange={e => setNphiesFiles(Array.from(e.target.files || []))} />
              </div>
              {nphiesFiles.length > 0 && (
                <div className="mt-2 space-y-1">
                  {nphiesFiles.map((f, i) => (
                    <div key={i} className="text-xs text-slate-400 bg-slate-900 rounded-lg px-3 py-1.5 flex justify-between">
                      <span>{f.name}</span>
                      <span className="text-slate-600">{(f.size / 1024).toFixed(0)} KB</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-3">
              <button onClick={() => setShowNphiesModal(false)} className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-sm rounded-xl">{t("common.cancel", "إلغاء")}</button>
              <button onClick={handleNphiesSubmit} disabled={nphiesLoading}
                className="px-6 py-2 bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white text-sm font-bold rounded-xl shadow-lg transition flex items-center gap-2">
                {nphiesLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                <span>{t("preAuth.nphies.submitBtn", "إرسال إلى نفيس")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {showNchicEligModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4 backdrop-blur-sm">
          <div className="bg-slate-950 border border-emerald-500/40 rounded-2xl p-6 w-full max-w-lg shadow-2xl space-y-4">
            <div>
              <h3 className="text-lg font-bold text-emerald-400 flex items-center gap-2">
                <ShieldCheck className="w-5 h-5" />
                {t("preAuth.nchic.eligibilityModalTitle", "فحص الأهلية والسقف الوطني (NCHIC)")}
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                {t("preAuth.nchic.eligibilitySubtitle", "تحقق فوري عبر الخوادم من سريان الوثيقة والرصيد المتبقي العابر للمستشفيات")}
              </p>
            </div>

            {nchicEligError && (
              <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-xs text-rose-200">
                {nchicEligError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="block space-y-1">
                <span className="text-slate-400">{t("preAuth.nchic.payerCodeLabel", "رمز الضامن في المنصة الوطنية")}</span>
                <input
                  dir="ltr"
                  value={nchicEligPayerCode}
                  onChange={(e) => setNchicEligPayerCode(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-slate-400">{t("preAuth.nchic.policyNumberLabel", "رقم الوثيقة")}</span>
                <input
                  dir="ltr"
                  value={nchicEligPolicyNumber}
                  onChange={(e) => setNchicEligPolicyNumber(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-slate-400">{t("preAuth.nchic.memberNumberLabel", "رقم العضوية")}</span>
                <input
                  dir="ltr"
                  value={nchicEligMemberNumber}
                  onChange={(e) => setNchicEligMemberNumber(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-slate-400">{t("preAuth.nchic.nationalIdLabel", "الرقم الوطني (اختياري)")}</span>
                <input
                  dir="ltr"
                  value={nchicEligNationalId}
                  onChange={(e) => setNchicEligNationalId(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono"
                />
              </label>
            </div>

            {nchicEligResult?.coverage && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3 text-xs space-y-1.5">
                <div className="font-bold text-emerald-300">
                  {nchicEligResult.beneficiary?.beneficiaryName ?? "-"} · {nchicEligResult.payer?.nameAr ?? ""}
                </div>
                <div className="grid grid-cols-2 gap-2 text-slate-200">
                  <div>
                    {t("preAuth.nchic.annualLimitLabel", "السقف السنوي")}:{" "}
                    <bdi className="font-mono font-bold">{Money.toFixed(nchicEligResult.coverage.annualLimit)}</bdi>
                  </div>
                  <div>
                    {t("preAuth.nchic.usedLabel", "المستهلك")}:{" "}
                    <bdi className="font-mono">{Money.toFixed(nchicEligResult.coverage.usedAmount)}</bdi>
                  </div>
                  <div>
                    {t("preAuth.nchic.reservedLabel", "المحجوز (عابر للمنشآت)")}:{" "}
                    <bdi className="font-mono text-amber-300">{Money.toFixed(nchicEligResult.coverage.reservedAmount)}</bdi>
                  </div>
                  <div>
                    {t("preAuth.nchic.remainingLabel", "المتبقي المتاح")}:{" "}
                    <bdi className="font-mono font-bold text-emerald-300">{Money.toFixed(nchicEligResult.coverage.remainingAmount)}</bdi>
                  </div>
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNchicEligModal(false)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs rounded-xl"
              >
                {t("common.cancel", "إلغاء")}
              </button>
              <button
                type="button"
                disabled={
                  nchicEligLoading ||
                  nchicEligPayerCode.trim().length < 2 ||
                  nchicEligPolicyNumber.trim().length < 2 ||
                  nchicEligMemberNumber.trim().length < 2
                }
                onClick={() => void handleCheckNchicEligibility()}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold rounded-xl flex items-center gap-1.5"
              >
                {nchicEligLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {t("preAuth.nchic.checkBtn", "فحص الأهلية الآن")}
              </button>
            </div>
          </div>
        </div>
      )}

      {nchicDispatchAuth && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4 backdrop-blur-sm">
          <div className="bg-slate-950 border border-indigo-500/40 rounded-2xl p-6 w-full max-w-md shadow-2xl space-y-4">
            <div>
              <h3 className="text-lg font-bold text-indigo-300 flex items-center gap-2">
                <Upload className="w-5 h-5" />
                {t("preAuth.nchic.dispatchModalTitle", "إرسال الموافقة المسبقة للمنصة الوطنية (NCHIC)")}
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                {nchicDispatchAuth.patient.fullName} · {nchicDispatchAuth.policy.provider.name}
              </p>
            </div>

            {nchicDispatchError && (
              <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-xs text-rose-200">
                {nchicDispatchError}
              </div>
            )}

            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="text-slate-400">{t("preAuth.nchic.payerCodeLabel", "رمز الضامن في المنصة الوطنية")}</span>
                <input
                  dir="ltr"
                  value={nchicDispatchPayerCode}
                  onChange={(e) => setNchicDispatchPayerCode(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-slate-400">{t("preAuth.nchic.icd10Label", "رمز التشخيص (ICD-10)")}</span>
                <input
                  dir="ltr"
                  value={nchicDispatchIcd10}
                  onChange={(e) => setNchicDispatchIcd10(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-slate-400">{t("preAuth.nchic.serviceCodeLabel", "رمز الخدمة (اختياري)")}</span>
                <input
                  dir="ltr"
                  value={nchicDispatchServiceCode}
                  onChange={(e) => setNchicDispatchServiceCode(e.target.value)}
                  placeholder={nchicDispatchAuth.serviceItem?.name || "GEN-PROC"}
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono"
                />
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setNchicDispatchAuth(null)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs rounded-xl"
              >
                {t("common.cancel", "إلغاء")}
              </button>
              <button
                type="button"
                disabled={nchicDispatchLoading || nchicDispatchPayerCode.trim().length < 2}
                onClick={() => void handleDispatchPreAuthToNchic()}
                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold rounded-xl flex items-center gap-1.5"
              >
                {nchicDispatchLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {t("preAuth.nchic.dispatchSubmitBtn", "إرسال وحجز السقف الوطني")}
              </button>
            </div>
          </div>
        </div>
      )}

      {attachmentsAuth && (
        <PreAuthAttachmentsDialog
          auth={attachmentsAuth}
          onClose={() => setAttachmentsAuth(null)}
        />
      )}
    </div>
  );
}
