// src/pages/EncounterDetailsPage.tsx

import { Suspense, lazy, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { apiClient } from "../api/apiClient";
import { toast } from "sonner";
import { useAuthStore } from "../stores/authStore";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Ambulance,
  ArrowLeft,
  ArrowRight,
  Baby,
  BedDouble,
  ClipboardList,
  Clock,
  Dna,
  FileCheck2,
  FlaskConical,
  Globe,
  HeartHandshake,
  Lock,
  LogOut,
  Microscope,
  Pill,
  Receipt,
  Scale,
  ScanLine,
  Scissors,
  Sparkles,
  Stethoscope,
  UserCheck,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLicenseFeatures } from "../hooks/useLicenseFeatures";
import { SarayaLtrBadge } from "../components/ui/SarayaPrimitives";

// Components
import { AllergiesPane } from "../components/encounter/AllergiesPane";
import { StructuredSOAPNote } from "../components/clinical/StructuredSOAPNote";
import {
  ClinicalNoteCard,
  type ClinicalNoteRecord,
} from "../components/clinical/ClinicalNoteCard";

const loadVitalsPane = () =>
  import("../components/encounter/VitalsPane").then((module) => ({
    default: module.VitalsPane,
  }));
const loadDiagnosisPane = () =>
  import("../components/encounter/DiagnosisPane").then((module) => ({
    default: module.DiagnosisPane,
  }));
const loadRadiologyTab = () =>
  import("../components/encounter/RadiologyTab").then((module) => ({
    default: module.RadiologyTab,
  }));
const loadLabsTab = () =>
  import("../components/encounter/LabsTab").then((module) => ({
    default: module.LabsTab,
  }));
const loadPrescriptionsTab = () =>
  import("../components/encounter/PrescriptionsTab").then((module) => ({
    default: module.PrescriptionsTab,
  }));
const loadBillingTab = () =>
  import("../components/encounter/BillingTab").then((module) => ({
    default: module.BillingTab,
  }));
const loadObstetricHistoryCard = () =>
  import("./obgyn/ObstetricHistoryCard").then((module) => ({
    default: module.ObstetricHistoryCard,
  }));
const loadRequestTransferModal = () =>
  import("./clinical/transfers/RequestTransferModal").then((module) => ({
    default: module.RequestTransferModal,
  }));
const loadQuickSummaryCard = () =>
  import("../components/encounter/QuickSummaryCard");
const loadQuickProtocolsWidget = () =>
  import("../components/encounter/QuickProtocolsWidget");

const VitalsPane = lazy(loadVitalsPane);
const DiagnosisPane = lazy(loadDiagnosisPane);
const RadiologyTab = lazy(loadRadiologyTab);
const LabsTab = lazy(loadLabsTab);
const PrescriptionsTab = lazy(loadPrescriptionsTab);
const BillingTab = lazy(loadBillingTab);
const ObstetricHistoryCard = lazy(loadObstetricHistoryCard);
const RequestTransferModal = lazy(loadRequestTransferModal);
const QuickSummaryCard = lazy(loadQuickSummaryCard);
const QuickProtocolsWidget = lazy(loadQuickProtocolsWidget);

// --- Types ---
type EncounterStatus = "OPEN" | "CLOSED" | "CANCELLED";
type EncounterType = "OPD" | "ER" | "IPD";

type Patient = {
  id: number;
  fullName: string;
  mrn: string;
  gender?: "MALE" | "FEMALE" | "OTHER" | null;
  dateOfBirth?: string | null;
  globalPatient?: { id: number } | null;
};

type Visit = {
  id: number;
  encounterId: number;
  doctorId?: number | null;
  visitDate: string;
  notes?: string | null;
};

type Department = { id: number; name: string };

type EncounterDetail = {
  id: number;
  hospitalId: number;
  patientId: number;
  departmentId?: number | null;
  doctorId?: number | null;
  type: EncounterType;
  status: EncounterStatus;
  chiefComplaint?: string | null;
  admissionDate?: string | null;
  dischargeDate?: string | null;
  createdAt: string;
  patient?: Patient;
  visits?: Visit[];
  clinicalNotes?: ClinicalNoteRecord[];
  doctor?: { fullName: string };
  admission?: { id: number };
  department?: { name: string };
};

// ✅ إضافة ALLERGIES و OBGYN
type TabKey =
  | "VISITS"
  | "LABS"
  | "RADIOLOGY"
  | "PRESCRIPTIONS"
  | "BILLING"
  | "ALLERGIES"
  | "OBGYN"
  | "ANDROLOGY";

// ✅ إضافة التبويب للقائمة
const getTabs = (t: any): {
  key: TabKey;
  label: string;
  icon: React.ReactNode;
  alert?: boolean;
  gender?: "MALE" | "FEMALE";
  requiredFeature?: string;
}[] => [
  { key: "VISITS", label: t("encounter.tabs.visits", "التشخيص والزيارة"), icon: <Stethoscope className="w-4 h-4" /> },
  { key: "ALLERGIES", label: t("encounter.tabs.allergies", "الحساسية والمخاطر"), icon: <AlertTriangle className="w-4 h-4" />, alert: true },
  { key: "OBGYN", label: t("encounter.tabs.obgyn", "النساء والولادة"), icon: <Baby className="w-4 h-4" />, gender: "FEMALE", requiredFeature: "OBGYN" },
  { key: "ANDROLOGY", label: t("encounter.tabs.andrology", "أمراض الذكورة"), icon: <Dna className="w-4 h-4" />, gender: "MALE", requiredFeature: "OBGYN" },
  { key: "LABS", label: t("encounter.tabs.labs", "المختبر"), icon: <FlaskConical className="w-4 h-4" />, requiredFeature: "LAB" },
  { key: "RADIOLOGY", label: t("encounter.tabs.radiology", "الأشعة"), icon: <ScanLine className="w-4 h-4" />, requiredFeature: "RADIOLOGY" },
  { key: "PRESCRIPTIONS", label: t("encounter.tabs.prescriptions", "الأدوية"), icon: <Pill className="w-4 h-4" />, requiredFeature: "PHARMACY" },
  { key: "BILLING", label: t("encounter.tabs.billing", "الفوترة"), icon: <Receipt className="w-4 h-4" /> },
];

const tabPreloaders: Partial<Record<TabKey, () => Promise<unknown>>> = {
  VISITS: () => Promise.all([loadVitalsPane(), loadDiagnosisPane()]),
  LABS: loadLabsTab,
  RADIOLOGY: loadRadiologyTab,
  PRESCRIPTIONS: loadPrescriptionsTab,
  BILLING: loadBillingTab,
  OBGYN: loadObstetricHistoryCard,
};

function LazyPanelFallback({ label }: { label?: string }) {
  const { t } = useTranslation();
  const displayLabel = label || t("common.loading", "تحميل المحتوى...");
  return (
    <div className="min-h-[220px] rounded-2xl border border-slate-800 bg-slate-950/40 flex items-center justify-center text-sm text-slate-500">
      <div className="flex items-center gap-3">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-700 border-t-sky-500" />
        <span>{displayLabel}</span>
      </div>
    </div>
  );
}

function formatDateTime(iso?: string | null, isRtl: boolean = true) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString(isRtl ? "ar-LY" : "en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function calculateAge(dob: string | null | undefined) {
  if (!dob) return "";
  const diff = Date.now() - new Date(dob).getTime();
  const ageDate = new Date(diff);
  return Math.abs(ageDate.getUTCFullYear() - 1970);
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function LegacyQuickSummaryCard({
  encounterId,
  status,
}: {
  encounterId: number;
  status: EncounterStatus;
}) {
  const { t } = useTranslation();
  const [vitals, setVitals] = useState<any[]>([]);
   
  const [diagnoses, setDiagnoses] = useState<any[]>([]);

  useEffect(() => {
    apiClient
      .get(`/vitals/encounter/${encounterId}`)
      .then((r) => setVitals(r.data))
      .catch(() => {});
    apiClient
      .get(`/diagnosis/encounter/${encounterId}`)
      .then((r) => setDiagnoses(r.data))
      .catch(() => {});
  }, [encounterId]);

  const latestVital = vitals.length > 0 ? vitals[0] : null;
   
  const primaryDx = diagnoses.find((d: any) => d.type === "PRIMARY");

  return (
    <div className="bg-slate-900/60 border border-slate-800 p-4 rounded-2xl">
      <h3 className="text-xs font-bold text-slate-300 mb-3 border-b border-slate-800 pb-2">
        ملخص سريع
      </h3>
      <div className="space-y-3 text-xs">
        <div className="flex justify-between">
          <span className="text-slate-500">{t("encounter.quickSummary.vitals", "العلامات الحيوية:")}</span>
          {latestVital ? (
            <span className="text-emerald-400 font-mono">
              {latestVital.bpSystolic &&
                `${latestVital.bpSystolic}/${latestVital.bpDiastolic}`}
              {latestVital.pulse && ` | HR ${latestVital.pulse}`}
              {latestVital.temperature && ` | ${latestVital.temperature}°`}
              {latestVital.o2Sat && ` | O₂ ${latestVital.o2Sat}%`}
              {!latestVital.bpSystolic &&
                !latestVital.pulse &&
                !latestVital.temperature &&
                !latestVital.o2Sat &&
                t("encounter.quickSummary.recorded", "مسجلة")}
            </span>
          ) : (
            <span className="text-red-400">{t("encounter.quickSummary.noReadings", "لا توجد قراءات")}</span>
          )}
        </div>
        <div className="flex justify-between">
          <span className="text-slate-500">{t("encounter.quickSummary.primaryDiagnosis", "التشخيص المبدئي:")}</span>
          {primaryDx ? (
            <span
              className="text-emerald-400 truncate max-w-[180px]"
              title={primaryDx.diagnosisCode?.nameEn}
            >
              {primaryDx.diagnosisCode?.code} —{" "}
              {primaryDx.diagnosisCode?.nameAr ||
                primaryDx.diagnosisCode?.nameEn}
            </span>
          ) : (
            <span className="text-red-400">{t("encounter.quickSummary.notAvailable", "غير متوفر")}</span>
          )}
        </div>
        <div className="flex justify-between">
          <span className="text-slate-500">{t("encounter.quickSummary.fileStatus", "حالة الملف:")}</span>
          <span
            className={
              status === "OPEN"
                ? "text-emerald-400"
                : status === "CLOSED"
                  ? "text-slate-500"
                  : "text-red-400"
            }
          >
            {status === "OPEN"
              ? t("encounter.status.open", "🟢 مفتوح")
              : status === "CLOSED"
                ? t("encounter.status.closed", "🔒 مغلق")
                : t("encounter.status.cancelled", "❌ ملغي")}
          </span>
        </div>
      </div>
    </div>
  );
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function LegacyQuickProtocolsWidget({ encounterId }: { encounterId: number }) {
  const { t } = useTranslation();
  const [orderSets, setOrderSets] = useState<any[]>([]);
   
  const [pathways, setPathways] = useState<any[]>([]);
  const [executingId, setExecutingId] = useState<number | null>(null);
  const [enrollingId, setEnrollingId] = useState<number | null>(null);

  useEffect(() => {
    apiClient
      .get("/order-sets")
      .then((r) => setOrderSets(r.data))
      .catch(() => {});
    apiClient
      .get("/clinical-pathways")
      .then((r) => setPathways(r.data))
      .catch(() => {});
  }, []);

  const executeOrderSet = async (setId: number, name: string) => {
    if (
      !confirm(
        t("encounter.protocols.confirmExecute", { name, defaultValue: `تأكيد تنفيذ بروتوكول "${name}" بجميع طلباته السريرية لهذه الحالة؟` }),
      )
    )
      return;
    setExecutingId(setId);
    try {
      await apiClient.post(`/order-sets/${setId}/execute`, { encounterId });
      toast.success(t("encounter.protocols.executeSuccess", "تم الاعتماد وإرسال الطلبات بنجاح"));
       
    } catch (err: any) {
      toast.error(err?.response?.data?.message || t("encounter.protocols.executeFailed", "تعذر تنفيذ البروتوكول"));
    } finally {
      setExecutingId(null);
    }
  };

  const enrollPathway = async (pathwayId: number, name: string) => {
    if (!confirm(t("encounter.protocols.confirmEnroll", { name, defaultValue: `تأكيد إدراج الحالة في المسار العلاجي "${name}"؟` }))) return;
    setEnrollingId(pathwayId);
    try {
      await apiClient.post(`/clinical-pathways/${pathwayId}/enroll`, {
        encounterId,
      });
      toast.success(t("encounter.protocols.enrollSuccess", "تم إدراج المريض وبدء المسار العلاجي"));
       
    } catch (err: any) {
      toast.error(err?.response?.data?.message || t("encounter.protocols.enrollFailed", "تعذر الإدراج في المسار"));
    } finally {
      setEnrollingId(null);
    }
  };

  if (orderSets.length === 0 && pathways.length === 0) return null;

  return (
    <div className="bg-slate-900/80 border border-sky-900/40 p-4 rounded-2xl shadow-[0_0_30px_-5px_rgba(14,165,233,0.15)] relative overflow-hidden mt-4">
      <div className="absolute top-0 right-0 w-32 h-32 bg-sky-500/10 rounded-full blur-3xl -mx-10 -my-10 pointer-events-none" />

      {orderSets.length > 0 && (
        <div className="mb-4">
          <h3 className="text-xs font-black text-sky-400 mb-3 border-b border-slate-800 pb-2 flex items-center gap-1.5 relative z-10">
            ⚡ أوامر المجموعات (Order Sets)
          </h3>
          <div className="space-y-2 relative z-10 max-h-48 overflow-y-auto custom-scrollbar pr-1">
            {orderSets.map((set) => (
              <button
                key={set.id}
                onClick={() => executeOrderSet(set.id, set.nameAr || set.name)}
                disabled={executingId !== null || enrollingId !== null}
                className="w-full relative group bg-slate-950 border border-slate-800 hover:border-sky-500/50 p-3 rounded-xl transition-all text-right disabled:opacity-50"
              >
                <div className="flex justify-between items-center mb-1">
                  <div className="text-xs font-bold text-slate-200">
                    {set.nameAr || set.name}
                  </div>
                  <span className="text-[9px] px-1.5 py-0.5 rounded border border-slate-700 text-slate-400">
                    {set.category || t("encounter.protocols.general", "عام")}
                  </span>
                </div>
                <div className="text-[10px] text-slate-500 truncate max-w-[85%]">
                  {set.description || t("encounter.protocols.defaultOrderDesc", "تنفيذ الإجراءات المرفقة تلقائياً")}
                </div>

                <div className="absolute left-3 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 transition-opacity">
                  {executingId === set.id ? (
                    <span className="animate-pulse">⏳</span>
                  ) : (
                    "🚀"
                  )}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {pathways.length > 0 && (
        <div>
          <h3 className="text-xs font-black text-pink-400 mb-3 border-b border-slate-800 pb-2 flex items-center gap-1.5 relative z-10">
            🛤️ مسارات العلاج (Pathways)
          </h3>
          <div className="space-y-2 relative z-10 max-h-48 overflow-y-auto custom-scrollbar pr-1">
            {pathways.map((pw) => (
              <button
                key={pw.id}
                onClick={() => enrollPathway(pw.id, pw.nameAr || pw.name)}
                disabled={executingId !== null || enrollingId !== null}
                className="w-full relative group bg-slate-950 border border-slate-800 hover:border-pink-500/50 p-3 rounded-xl transition-all text-right disabled:opacity-50"
              >
                <div className="flex justify-between items-center mb-1">
                  <div className="text-xs font-bold text-slate-200">
                    {pw.nameAr || pw.name}
                  </div>
                  <span className="text-[9px] px-1.5 py-0.5 rounded border border-slate-700 text-slate-400">
                    LOS: {pw.expectedLOSDays || "-"}
                  </span>
                </div>
                <div className="text-[10px] text-slate-500 truncate max-w-[85%]">
                  {pw.targetDiagnosis || t("encounter.protocols.defaultPathwayDesc", "خطة علاجية مقسمة على الأيام")}
                </div>

                <div className="absolute left-3 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 transition-opacity">
                  {enrollingId === pw.id ? (
                    <span className="animate-pulse">⏳</span>
                  ) : (
                    "➕"
                  )}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="text-center mt-3 pt-2 border-t border-slate-800 relative z-10 flex flex-col gap-1.5">
        <Link
          to="/order-sets"
          className="text-[10px] text-sky-500 hover:text-sky-400 font-bold transition-colors"
        >
          إدارة محتوى البروتوكولات ←
        </Link>
        <Link
          to="/clinical-pathways"
          className="text-[10px] text-pink-500 hover:text-pink-400 font-bold transition-colors"
        >
          إدارة المسارات السريرية ←
        </Link>
      </div>
    </div>
  );
}

export default function EncounterDetailsPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";
  const { id } = useParams();
  const navigate = useNavigate();
  const encId = Number(id);
  const { user } = useAuthStore();
  const { hasFeature } = useLicenseFeatures();
  const queryClient = useQueryClient();

  // UI State
  const [formKey, setFormKey] = useState(() => Date.now());
  const [activeTab, setActiveTab] = useState<TabKey>("VISITS");

  const tabFeatureMap: Partial<Record<TabKey, string>> = {
    OBGYN: "OBGYN",
    ANDROLOGY: "OBGYN",
    LABS: "LAB",
    RADIOLOGY: "RADIOLOGY",
    PRESCRIPTIONS: "PHARMACY",
  };
  const requiredTabFeature = tabFeatureMap[activeTab];
  const effectiveTab: TabKey =
    requiredTabFeature && !hasFeature(requiredTabFeature) ? "VISITS" : activeTab;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [noteTemplates, setNoteTemplates] = useState<
    { id: number; name: string; content: string }[]
  >([]);

  // Admission Modal
  const [showAdmitModal, setShowAdmitModal] = useState(false);
  const [selectedDept, setSelectedDept] = useState("");
  const [selectedWardId, setSelectedWardId] = useState("");
  const [selectedBedId, setSelectedBedId] = useState("");
  const [wardTree, setWardTree] = useState<
    {
      id: number;
      name: string;
      rooms: {
        id: number;
        roomNumber: string;
        beds: { id: number; bedNumber: string; status: string }[];
      }[];
    }[]
  >([]);

  // Transfer Modal
  const [showTransferModal, setShowTransferModal] = useState(false);

  // AI Coding Modal
  const [showAiModal, setShowAiModal] = useState(false);
   
  const [aiSuggestions, setAiSuggestions] = useState<any>(null);
  const [selectedDxCodes, setSelectedDxCodes] = useState<Set<number>>(
    new Set(),
  );
  const [selectedPxCodes, setSelectedPxCodes] = useState<Set<number>>(
    new Set(),
  );
  const [dxTypes, setDxTypes] = useState<
    Record<number, "PRIMARY" | "SECONDARY">
  >({});

  // Load ward tree for bed selection
  useEffect(() => {
    apiClient
      .get("/beds/tree")
      .then((res) => setWardTree(res.data))
      .catch(() => {});
    apiClient
      .get("/note-templates")
      .then((res) => setNoteTemplates(res.data))
      .catch(() => {});
  }, []);

  // 1. Fetch Encounter Details
  const {
    data: encounter,
    isLoading: loading,
    error,
  } = useQuery({
    queryKey: ["encounter", encId],
    queryFn: async () => {
      const res = await apiClient.get<EncounterDetail>(`/encounters/${encId}`);
      return res.data;
    },
    enabled: !!encId,
  });

  // 2. Fetch Departments
  const { data: departments = [] } = useQuery({
    queryKey: ["departments"],
    queryFn: async () => {
      const res = await apiClient.get<Department[]>("/departments");
      return res.data;
    },
    staleTime: Infinity, // Departments rarely change
  });

  // 3. Fetch Active Transfers for this Encounter
  const { data: pendingTransfers = [] } = useQuery({
    queryKey: ["transfers", encId],
    queryFn: async () => {
       
      const res = await apiClient.get<any[]>("/transfers/pending");
       
      return res.data.filter((t: any) => t.encounterId === encId);
    },
    enabled: !!encId,
  });

  const activeTransfer =
    pendingTransfers.length > 0 ? pendingTransfers[0] : null;

  // --- Mutations ---

  const assignDoctorMutation = useMutation({
    mutationFn: async () => {
      await apiClient.patch(`/encounters/${encId}/assign-doctor`, {
        doctorId: user?.id,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["encounter", encId] });
      toast.success(t("encounter.success.doctorAssigned", "تم تعيينك طبيباً للحالة."));
    },
    onError: () => toast.error(t("encounter.error.assignFailed", "فشل التعيين.")),
  });

  const addVisitNoteMutation = useMutation({
     
    mutationFn: async (data: any) => {
      const res = await apiClient.post("/clinical-notes", {
        ...data,
        encounterId: encId,
        type: encounter?.type === "IPD" ? "DOCTOR_ROUND" : "CONSULTATION",
      });
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["encounter", encId] });
      setFormKey(Date.now());
      toast.success(t("encounter.success.noteSaved", "تم حفظ الملاحظة السريرية."));
    },
    onError: () => toast.error(t("encounter.error.saveFailed", "فشل الحفظ.")),
  });

  const dischargeMutation = useMutation({
    mutationFn: async () => {
      await apiClient.patch(`/encounters/${encId}/discharge`);
    },
    onSuccess: () => {
      toast.success(t("encounter.success.discharged", "تم تسجيل خروج المريض وإغلاق الملف."));
      navigate("/triage");
    },
     
    onError: (err: any) =>
      toast.error(err.response?.data?.message || t("encounter.error.dischargeFailed", "فشل تسجيل الخروج")),
  });

  const admitMutation = useMutation({
    mutationFn: async ({
      deptId,
      bedId,
    }: {
      deptId: number;
      bedId?: number;
    }) => {
      await apiClient.post(`/admissions`, {
        patientId: encounter?.patientId,
        encounterId: encId,
        departmentId: deptId,
        admissionType: "EMERGENCY",
        priority: "HIGH",
        admissionReason: t("encounter.admission.erReason", "دخول من قسم الطوارئ"),
        isEmergency: true,
        admittingDoctorId: encounter?.doctorId || user?.id,
        primaryPhysicianId: encounter?.doctorId || user?.id,
        bedId: bedId || undefined,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["encounter", encId] });
      toast.success(
        t("encounter.success.admitted", "تم تحويل المريض للإيواء بنجاح وأُضيف لجدول التنويم النشط.")
      );
      setShowAdmitModal(false);
    },
     
    onError: (err: any) =>
      toast.error(err.response?.data?.message || t("encounter.error.admitFailed", "فشل الإيواء")),
  });

  const aiCodingMutation = useMutation({
     
    mutationFn: async (data: any) => {
      if (!data?.note) return null;
      const clinicalNote =
        typeof data.note === "string"
          ? data.note
          : JSON.stringify(data.note);
      const response = await apiClient.post("/clinical/ai-coding/suggest", {
        clinicalNote,
      });
      return response.data;
    },
    onSuccess: (data) => {
      setAiSuggestions(data);
      // Require explicit physician opt-in before applying suggested codes
      setSelectedDxCodes(new Set());
      setSelectedPxCodes(new Set());
      if (data?.diagnoses) {
        const types: Record<number, "PRIMARY" | "SECONDARY"> = {};
         
        data.diagnoses.forEach((_: any, i: number) => {
          types[i] = i === 0 ? "PRIMARY" : "SECONDARY";
        });
        setDxTypes(types);
      }
    },
    onError: () =>
      toast.error(t("encounter.error.aiCodingFailed", "فشل تحليل الملاحظة السريرية بواسطة الذكاء الاصطناعي")),
  });

  const applyCodesMutation = useMutation({
    mutationFn: async () => {
      const selectedDiagnoses = aiSuggestions.diagnoses
         
        .filter((_: any, i: number) => selectedDxCodes.has(i))
         
        .map((dx: any, i: number) => ({
          code: dx.code,
          nameEn: dx.nameEn,
          nameAr: dx.nameAr || "",
          type:
            dxTypes[aiSuggestions.diagnoses.indexOf(dx)] ||
            (i === 0 ? "PRIMARY" : "SECONDARY"),
        }));
      const selectedProcedures = aiSuggestions.procedures
         
        .filter((_: any, i: number) => selectedPxCodes.has(i))
         
        .map((px: any) => ({
          code: px.code,
          nameEn: px.nameEn,
          nameAr: px.nameAr || "",
          modifier: px.modifier || undefined,
        }));
      const { data } = await apiClient.post("/clinical/ai-coding/apply", {
        encounterId: encId,
        selectedDiagnoses,
        selectedProcedures,
      });
      return data;
    },
    onSuccess: (result) => {
      const msgs: string[] = [];
      if (result.diagnosesSaved > 0)
        msgs.push(`${result.diagnosesSaved} ${t("encounter.ai.diagnosisCount", "تشخيص")}`);
      if (result.proceduresSaved > 0)
        msgs.push(`${result.proceduresSaved} ${t("encounter.ai.procedureCount", "إجراء")}`);
      toast.success(`${t("encounter.success.codesApplied", "✅ تم اعتماد")} ${msgs.join(" & ")}`);
      if (result.warnings?.length) {
        result.warnings.forEach((w: string) =>
          toast.warning(w, { duration: 6000 }),
        );
      }
      // Refresh diagnosis and billing data
      queryClient.invalidateQueries({ queryKey: ["encounter", encId] });
      setShowAiModal(false);
      setAiSuggestions(null);
    },
    onError: () => toast.error(t("encounter.error.applyCodesFailed", "فشل اعتماد الأكواد الطبية")),
  });

  // --- Handlers ---

  const handleAssignToMe = () => {
    if (!user) return;
    assignDoctorMutation.mutate();
  };

   
  const handleAddVisitNote = async (data: any) => {
    if (!encounter) return;
    await addVisitNoteMutation.mutateAsync(data);
  };

   
  const handleAiCoding = (data: any) => {
    if (!data?.note) {
      toast.warning(t("encounter.warning.writeNotesFirst", "يرجى كتابة ملاحظات سريرية أولاً ليتم تحليلها."));
      return;
    }
    setShowAiModal(true);
    aiCodingMutation.mutate(data);
  };

  const handleDischarge = () => {
    if (!confirm(t("encounter.confirm.discharge", "هل أنت متأكد من قرار خروج المريض (Discharge) وإغلاق الملف؟")))
      return;
    dischargeMutation.mutate();
  };

  const handleAdmit = () => {
    if (!selectedDept) {
      toast.warning(t("encounter.warning.selectDepartment", "يرجى اختيار القسم المحول إليه"));
      return;
    }
    admitMutation.mutate({
      deptId: Number(selectedDept),
      bedId: selectedBedId ? Number(selectedBedId) : undefined,
    });
  };

  // Loading States aliases for UI
  const assigning = assignDoctorMutation.isPending;
  const savingVisit = addVisitNoteMutation.isPending;
  const processingDecision =
    dischargeMutation.isPending || admitMutation.isPending;

  if (loading)
    return (
      <div className="p-8 text-center text-slate-400">
        {t("encounter.loading.medicalFile", "جارِ تحميل الملف الطبي...")}
      </div>
    );
  if (error || !encounter)
    return (
      <div className="p-8 text-center text-rose-400">
        {t("encounter.error.notFound", "الملف غير موجود.")}
      </div>
    );

  const isClosed = encounter.status !== "OPEN";

  return (
    <div dir={isRtl ? "rtl" : "ltr"} className="flex flex-col h-full text-slate-100 p-4 md:p-6 space-y-6 overflow-hidden">
      {/* 1. Header */}
      {activeTransfer && (
        <div className="bg-amber-900/20 border border-amber-500/50 rounded-2xl p-4 flex items-center gap-4 shadow-sm animate-pulse">
          <div className="p-2 bg-amber-500/20 text-amber-400 rounded-full">
            <Clock className="w-6 h-6" />
          </div>
          <div className="flex-1">
            <h3 className="text-amber-400 font-bold text-sm">
              {t("encounter.transfer.pendingTitle", "يوجد طلب نقل قيد المعالجة (Transfer Pending)")}
            </h3>
            <p className="text-amber-200/70 text-xs mt-1">
              {activeTransfer.status === "REQUESTED"
                ? t("encounter.transfer.statusRequested", "بانتظار طبيب/تمريض القسم المستقبل لتخصيص سرير للمريض.")
                : activeTransfer.status === "BED_ALLOCATED"
                  ? t("encounter.transfer.statusBedAllocated", "تم تخصيص السرير بنجاح! يرجى التواصل مع فريق التمريض لتسليم الحالة (SBAR Handover) قبل نقل المريض فعلياً.")
                  : activeTransfer.status === "HANDOVER_SIGNED"
                    ? t("encounter.transfer.statusHandoverSigned", "تم تسليم الحالة. بانتظار تأكيد وصول المريض للقسم المستقبل.")
                    : t("encounter.transfer.statusDefault", "الطلب قيد المعالجة.")}
            </p>
          </div>
          <div className="text-left shrink-0">
            <span className="bg-amber-950/50 text-amber-500 border border-amber-500/30 px-3 py-1 rounded-xl text-xs font-bold">
              {t("encounter.transfer.statusLabel", "الحالة:")} {activeTransfer.status}
            </span>
          </div>
        </div>
      )}

      <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 shadow-sm">
        <div>
          <div className="flex flex-wrap items-center gap-2.5 mb-1.5">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="text-slate-300 hover:text-sky-400 text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {isRtl ? <ArrowRight className="w-3.5 h-3.5" /> : <ArrowLeft className="w-3.5 h-3.5" />}
              {t("common.back", "رجوع")}
            </button>
            <h1 className="text-xl md:text-2xl font-bold text-slate-100 tracking-tight">
              {encounter.patient?.fullName}
            </h1>
            {encounter.patient?.mrn && (
              <SarayaLtrBadge className="bg-sky-500/15 text-sky-400 border border-sky-500/30 px-2.5 py-0.5 rounded-lg text-xs font-semibold">
                {encounter.patient.mrn}
              </SarayaLtrBadge>
            )}
            {encounter.patient?.globalPatient && (
              <span className="bg-violet-500/15 text-violet-400 border border-violet-500/30 px-2 py-0.5 rounded-lg text-[11px] font-bold inline-flex items-center gap-1">
                <Globe className="w-3 h-3" />
                {t("encounter.header.mpiBadge", "MPI")}
              </span>
            )}
            <Link
              to={`/patients/${encounter.patientId}/chart`}
              className="bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 px-2.5 py-1 rounded-lg text-xs font-bold hover:bg-emerald-500/25 transition-colors inline-flex items-center gap-1.5"
            >
              <ClipboardList className="w-3.5 h-3.5" />
              {t("encounter.header.medicalRecord", "السجل الطبي")}
            </Link>

            {encounter.type === "IPD" &&
              encounter.admission?.id &&
              hasFeature("INPATIENT_ADT") && (
              <Link
                to={`/discharge-summary/${encounter.admission.id}`}
                className="bg-amber-500/15 text-amber-400 border border-amber-500/30 px-2.5 py-1 rounded-lg text-xs font-bold hover:bg-amber-500/25 transition-colors inline-flex items-center gap-1.5"
              >
                <FileCheck2 className="w-3.5 h-3.5" />
                {t("encounter.header.dischargeSummary", "ملخص الخروج (Discharge Summary)")}
              </Link>
            )}

            <span
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                encounter.type === "ER"
                  ? "bg-rose-500/15 text-rose-400 border-rose-500/30"
                  : "bg-indigo-500/15 text-indigo-400 border-indigo-500/30"
              }`}
            >
              {encounter.type === "ER"
                ? t("encounter.type.er", "طوارئ")
                : encounter.type === "IPD"
                  ? t("encounter.type.ipd", "دخول / إيواء")
                  : t("encounter.type.opd", "عيادة")}
            </span>
          </div>
          <div className="text-xs text-slate-400 flex flex-wrap items-center gap-3 mt-2">
            <span>
              {encounter.patient?.gender === "MALE"
                ? t("common.gender.male", "ذكر")
                : t("common.gender.female", "أنثى")}
            </span>
            <span className="text-slate-600">|</span>
            <span className="tabular-nums">
              {calculateAge(encounter.patient?.dateOfBirth)} {t("common.age.years", "سنة")}
            </span>
            <span className="text-slate-600">|</span>
            <span className="text-slate-300 tabular-nums">
              {t("encounter.header.admissionDate", "دخول:")} {formatDateTime(encounter.createdAt, isRtl)}
            </span>
            {encounter.chiefComplaint && (
              <>
                <span className="text-slate-600">|</span>
                <span className="text-amber-400 font-medium">
                  {t("encounter.header.chiefComplaint", "الشكوى:")} {encounter.chiefComplaint}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className={`${isRtl ? "text-right" : "text-left"} hidden lg:block`}>
            <div className="text-[11px] text-slate-500">
              {t("encounter.header.attendingDoctor", "الطبيب المعالج")}
            </div>
            <div className="text-sm font-bold text-emerald-400">
              {encounter.doctor?.fullName ?? "---"}
            </div>
          </div>

          {!encounter.doctorId && !isClosed && (
            <button
              type="button"
              onClick={handleAssignToMe}
              disabled={assigning}
              className="bg-amber-600 hover:bg-amber-500 text-white px-4 py-2 rounded-xl text-xs font-bold shadow-sm inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <UserCheck className="w-4 h-4" />
              {assigning ? "..." : t("encounter.header.assignToMe", "تولي الحالة")}
            </button>
          )}

          {isClosed && (
            <div className="bg-slate-800 text-slate-300 px-3.5 py-2 rounded-xl text-xs font-bold border border-slate-700 inline-flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5" />
              {t("encounter.header.fileClosed", "ملف مغلق")}
            </div>
          )}
        </div>
      </div>

      {/* 2. Main Layout */}
      <div className="flex flex-col xl:flex-row gap-5 flex-1 overflow-hidden">
        {/* Left Side: Tabs */}
        <div className="flex-1 flex flex-col gap-3 overflow-hidden">
          {/* Custom Tab Navigation */}
          <div className="flex flex-wrap gap-1.5 bg-slate-900/70 border border-slate-800 p-1.5 rounded-2xl w-full overflow-x-auto">
            {getTabs(t)
              .filter(
                (tab) =>
                  (!tab.gender || tab.gender === encounter.patient?.gender) &&
                  (!tab.requiredFeature || hasFeature(tab.requiredFeature)),
              )
              .map((tab) => {
                const isActive = effectiveTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActiveTab(tab.key as any)}
                    onMouseEnter={() => tabPreloaders[tab.key]?.()}
                    onFocus={() => tabPreloaders[tab.key]?.()}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-2 whitespace-nowrap cursor-pointer ${
                      isActive
                        ? "bg-sky-600 text-white shadow-sm"
                        : tab.alert
                          ? "text-amber-400 hover:bg-amber-500/10"
                          : tab.key === "OBGYN"
                            ? "text-pink-400 hover:bg-pink-500/10"
                            : "text-slate-400 hover:text-slate-100 hover:bg-slate-800/70"
                    }`}
                  >
                    {tab.icon}
                    <span>{tab.label}</span>
                  </button>
                );
              })}
          </div>

          {/* Tab Content */}
          <div className="flex-1 saraya-card bg-slate-900/50 border border-slate-800 rounded-2xl p-5 overflow-y-auto custom-scrollbar">
            {effectiveTab === "VISITS" && (
              <div className="grid grid-cols-1 gap-6">
                {/* Add New Clinical Note Section */}
                <StructuredSOAPNote
                  key={formKey}
                  note={{}}
                  onSave={handleAddVisitNote}
                  isSaving={savingVisit}
                  onAiAnalyze={handleAiCoding}
                  isAnalyzing={aiCodingMutation.isPending}
                />

                {/* Previous Clinical Notes Section */}
                {encounter.clinicalNotes && encounter.clinicalNotes.length > 0 && (
                  <div className="space-y-4">
                    <h4 className="text-lg font-bold text-slate-100 border-b border-slate-700 pb-2">
                      {t("encounter.previousNotes", "الملاحظات السريرية السابقة")}
                    </h4>
                    {encounter.clinicalNotes.map((note) => (
                      <ClinicalNoteCard
                        key={note.id}
                        note={note}
                        encounterId={encounter.id}
                        currentUserId={user?.id}
                        canManageNotes={Boolean(
                          user?.roles?.includes("ADMIN") ||
                            user?.permissions?.includes("clinical-notes:manage"),
                        )}
                        canCoSignNotes={Boolean(
                          user?.roles?.includes("ADMIN") ||
                            user?.permissions?.includes("clinical-notes:cosign"),
                        )}
                        onChanged={() =>
                          queryClient.invalidateQueries({
                            queryKey: ["encounter", encId],
                          })
                        }
                      />
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <Suspense
                    fallback={
                      <LazyPanelFallback
                        label={t("encounter.loading.vitals", "تحميل لوحة العلامات الحيوية...")}
                      />
                    }
                  >
                    <VitalsPane encounterId={encounter.id} />
                  </Suspense>
                  <Suspense
                    fallback={
                      <LazyPanelFallback
                        label={t("encounter.loading.diagnosis", "تحميل لوحة التشخيص...")}
                      />
                    }
                  >
                    <DiagnosisPane encounterId={encounter.id} />
                  </Suspense>
                </div>
              </div>
            )}

            {/* Allergies & Risks Tab */}
            {effectiveTab === "ALLERGIES" && (
              <Suspense
                fallback={
                  <LazyPanelFallback
                    label={t("encounter.loading.allergies", "تحميل لوحة الحساسية والمخاطر...")}
                  />
                }
              >
                <AllergiesPane patientId={encounter.patientId} />
              </Suspense>
            )}

            {/* OBGYN Tab */}
            {effectiveTab === "OBGYN" && (
              <div className="max-w-3xl space-y-6">
                <Suspense
                  fallback={
                    <LazyPanelFallback
                      label={t("encounter.loading.obgyn", "تحميل ملف النساء والولادة...")}
                    />
                  }
                >
                  <ObstetricHistoryCard patientId={encounter.patientId} editable={true} />
                </Suspense>
                <div className="flex justify-end gap-3 flex-wrap">
                  <button
                    type="button"
                    onClick={() => navigate(`/obgyn/anc?patientId=${encounter.patientId}`)}
                    className="bg-violet-600 hover:bg-violet-500 text-white px-5 py-2.5 rounded-xl text-xs font-bold inline-flex items-center gap-2 shadow-sm cursor-pointer"
                  >
                    <Baby className="w-4 h-4" />
                    {t("encounter.obgyn.anc", "متابعة الحمل (ANC)")}
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/obgyn/fertility?patientId=${encounter.patientId}`)}
                    className="bg-indigo-600 hover:bg-indigo-500 text-white px-5 py-2.5 rounded-xl text-xs font-bold inline-flex items-center gap-2 shadow-sm cursor-pointer"
                  >
                    <Dna className="w-4 h-4" />
                    {t("encounter.obgyn.ivf", "الحقن المجهري (IVF)")}
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/obgyn/deliveries/new?encounterId=${encId}`)}
                    className="bg-pink-600 hover:bg-pink-500 text-white px-5 py-2.5 rounded-xl text-xs font-bold inline-flex items-center gap-2 shadow-sm cursor-pointer"
                  >
                    <Baby className="w-4 h-4" />
                    {t("encounter.obgyn.newDelivery", "تسجيل ولادة جديدة")}
                  </button>
                </div>
              </div>
            )}

            {/* Andrology Tab */}
            {effectiveTab === "ANDROLOGY" && (
              <div className="max-w-3xl space-y-6">
                <div className="saraya-card bg-slate-900/80 border border-slate-800 rounded-2xl p-6">
                  <h3 className="text-lg font-bold text-cyan-400 mb-3 flex items-center gap-2">
                    <Dna className="w-5 h-5" />
                    {t("encounter.andrology.title", "ملف أمراض الذكورة والعقم")}
                  </h3>
                  <p className="text-slate-400 text-sm mb-6">
                    {t(
                      "encounter.andrology.description",
                      "يمكنك من هنا الوصول لملف المريض في عيادة أمراض الذكورة وتحاليل السائل المنوي وملفات العقم المشتركة.",
                    )}
                  </p>
                  <div className="flex justify-end gap-3 flex-wrap">
                    <button
                      type="button"
                      onClick={() => navigate(`/andrology?patientId=${encounter.patientId}`)}
                      className="bg-cyan-600 hover:bg-cyan-500 text-white px-5 py-2.5 rounded-xl text-xs font-bold inline-flex items-center gap-2 shadow-sm cursor-pointer"
                    >
                      <Microscope className="w-4 h-4" />
                      {t("encounter.andrology.semenAnalysis", "تحليل السائل المنوي")}
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate(`/obgyn/fertility?patientId=${encounter.patientId}`)}
                      className="bg-indigo-600 hover:bg-indigo-500 text-white px-5 py-2.5 rounded-xl text-xs font-bold inline-flex items-center gap-2 shadow-sm cursor-pointer"
                    >
                      <HeartHandshake className="w-4 h-4" />
                      {t("encounter.andrology.sharedIvf", "ملف العقم المشترك (IVF)")}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {effectiveTab === "LABS" && (
              <Suspense
                fallback={
                  <LazyPanelFallback label={t("encounter.loading.labs", "تحميل تبويب المختبر...")} />
                }
              >
                <LabsTab
                  encounterId={encounter.id}
                  hospitalId={encounter.hospitalId}
                  doctorId={encounter.doctorId}
                />
              </Suspense>
            )}
            {effectiveTab === "RADIOLOGY" && (
              <Suspense
                fallback={
                  <LazyPanelFallback
                    label={t("encounter.loading.radiology", "تحميل تبويب الأشعة...")}
                  />
                }
              >
                <RadiologyTab
                  encounterId={encounter.id}
                  hospitalId={encounter.hospitalId}
                  doctorId={encounter.doctorId}
                />
              </Suspense>
            )}
            {effectiveTab === "PRESCRIPTIONS" && (
              <Suspense
                fallback={
                  <LazyPanelFallback
                    label={t("encounter.loading.prescriptions", "تحميل تبويب الأدوية...")}
                  />
                }
              >
                <PrescriptionsTab
                  key={encounter.id}
                  encounterId={encounter.id}
                  hospitalId={encounter.hospitalId}
                  doctorId={encounter.doctorId}
                  patientId={encounter.patientId}
                />
              </Suspense>
            )}
            {effectiveTab === "BILLING" && (
              <Suspense
                fallback={
                  <LazyPanelFallback
                    label={t("encounter.loading.billing", "تحميل تبويب الفوترة...")}
                  />
                }
              >
                <BillingTab encounterId={encounter.id} hospitalId={encounter.hospitalId} />
              </Suspense>
            )}
          </div>
        </div>

        {/* Right Side: Actions */}
        <div className="xl:w-80 flex flex-col gap-4 flex-shrink-0">
          {!isClosed && encounter.type === "ER" && (
            <div className="saraya-card bg-slate-900 border border-slate-800 p-4 rounded-2xl shadow-sm">
              <h2 className="text-sm font-bold text-slate-100 mb-1.5 flex items-center gap-2">
                <Scale className="w-4 h-4 text-sky-400" />
                {t("encounter.decision.title", "القرار الطبي")}
              </h2>
              <p className="text-xs text-slate-400 mb-4">
                {t(
                  "encounter.decision.subtitle",
                  "بناءً على التقييم، يرجى اتخاذ القرار المناسب للحالة:",
                )}
              </p>

              <div className="flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={handleDischarge}
                  disabled={processingDecision}
                  className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold shadow-sm transition flex justify-center items-center gap-2 cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                  {t("encounter.decision.discharge", "خروج (Discharge)")}
                </button>

                {hasFeature("INPATIENT_ADT") && (
                <button
                  type="button"
                  onClick={() => setShowAdmitModal(true)}
                  disabled={processingDecision}
                  className="w-full py-2.5 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-bold shadow-sm transition flex justify-center items-center gap-2 cursor-pointer"
                >
                  <BedDouble className="w-4 h-4" />
                  {t("encounter.decision.admission", "دخول (Admission)")}
                </button>
                )}

                {hasFeature("SURGERY") && (
                <button
                  type="button"
                  onClick={() => navigate(`/surgery?encounterId=${encId}`)}
                  className="w-full py-2.5 bg-amber-600/15 hover:bg-amber-600/25 border border-amber-500/35 text-amber-300 rounded-xl text-xs font-bold transition flex justify-center items-center gap-2 cursor-pointer"
                >
                  <Scissors className="w-4 h-4" />
                  {t("encounter.decision.emergencySurgery", "حجز عملية طارئة")}
                </button>
                )}

                {encounter.patient?.gender === "FEMALE" && hasFeature("OBGYN") && (
                  <button
                    type="button"
                    onClick={() => navigate(`/obgyn/deliveries/new?encounterId=${encId}`)}
                    className="w-full py-2.5 bg-pink-600/15 hover:bg-pink-600/25 border border-pink-500/35 text-pink-400 rounded-xl text-xs font-bold transition flex justify-center items-center gap-2 cursor-pointer"
                  >
                    <Baby className="w-4 h-4" />
                    {t("encounter.decision.delivery", "تسجيل ولادة (Delivery)")}
                  </button>
                )}
              </div>
            </div>
          )}

          {!isClosed && encounter.type === "IPD" && hasFeature("INPATIENT_ADT") && (
            <div className="saraya-card bg-slate-900 border border-slate-800 p-4 rounded-2xl shadow-sm">
              <h2 className="text-sm font-bold text-slate-100 mb-3 flex items-center gap-2">
                <Ambulance className="w-4 h-4 text-indigo-400" />
                {t("encounter.transferOrders.title", "أوامر النقل")}
              </h2>
              {activeTransfer ? (
                <div className="w-full py-2.5 bg-slate-800/60 border border-slate-700 text-slate-400 rounded-xl text-xs font-bold flex flex-col justify-center items-center gap-1.5 cursor-not-allowed">
                  <span className="inline-flex items-center gap-1.5 text-amber-400">
                    <Clock className="w-3.5 h-3.5" />
                    {t("encounter.transferOrders.pending", "طلب النقل قيد الانتظار")}
                  </span>
                  <span className="text-[11px] text-slate-500 font-normal">
                    {t("encounter.transferOrders.cannotRequest", "لا يمكنك طلب نقل جديد حالياً")}
                  </span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowTransferModal(true)}
                  className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold shadow-sm transition flex justify-center items-center gap-2 cursor-pointer"
                >
                  <Ambulance className="w-4 h-4" />
                  {t("encounter.transferOrders.requestTransfer", "طلب نقل (عناية/قسم)")}
                </button>
              )}
            </div>
          )}

          <Suspense
            fallback={<LazyPanelFallback label={t("encounter.loading.quickSummary", "تحميل الملخص السريع...")} />}
          >
            <QuickSummaryCard encounterId={encId} status={encounter.status} />
          </Suspense>
          <Suspense
            fallback={
              <LazyPanelFallback label={t("encounter.loading.quickProtocols", "تحميل البروتوكولات السريعة...")} />
            }
          >
            <QuickProtocolsWidget encounterId={encId} />
          </Suspense>
        </div>
      </div>

      {/* Admission Modal */}
      {showAdmitModal && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4 backdrop-blur-sm">
          <div className="bg-slate-950 border border-slate-700 rounded-2xl w-full max-w-md p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-white mb-4">
              {t("encounter.admitModal.title", "قرار إيواء المريض")}
            </h3>
            <div className="space-y-4 mb-6">
              {/* Department Selection */}
              <div>
                <label className="text-xs text-slate-400 mb-1 block">
                  {t("encounter.admitModal.departmentLabel", "إلى أي قسم؟")}
                </label>
                <select
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm outline-none focus:border-purple-500"
                  value={selectedDept}
                  onChange={(e) => setSelectedDept(e.target.value)}
                >
                  <option value="">{t("encounter.admitModal.selectDepartment", "-- اختر القسم --")}</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Ward Selection */}
              <div>
                <label className="text-xs text-slate-400 mb-1 block">
                  {t("encounter.admitModal.wardLabel", "العنبر (اختياري)")}
                </label>
                <select
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm outline-none focus:border-purple-500"
                  value={selectedWardId}
                  onChange={(e) => {
                    setSelectedWardId(e.target.value);
                    setSelectedBedId("");
                  }}
                >
                  <option value="">{t("encounter.admitModal.selectWard", "-- اختر العنبر --")}</option>
                  {wardTree.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} (
                      {
                        w.rooms.flatMap((r) =>
                          r.beds.filter((b) => b.status === "AVAILABLE"),
                        ).length
                      }{" "}
                      {t("encounter.admitModal.bedsAvailable", "سرير متاح)")}
                    </option>
                  ))}
                </select>
              </div>

              {/* Bed Selection */}
              {selectedWardId &&
                (() => {
                  const ward = wardTree.find(
                    (w) => w.id === Number(selectedWardId),
                  );
                  const beds =
                    ward?.rooms.flatMap((room) =>
                      room.beds
                        .filter((b) => b.status === "AVAILABLE")
                        .map((b) => ({ ...b, roomNumber: room.roomNumber })),
                    ) || [];
                  return (
                    <div>
                      <label className="text-xs text-slate-400 mb-1 block">
                        {t("encounter.admitModal.bedLabel", "السرير")}
                      </label>
                      {beds.length === 0 ? (
                        <p className="text-xs text-rose-400 bg-rose-950/30 border border-rose-800/30 rounded-xl p-2">
                          {t("encounter.admitModal.noBedsAvailable", "⚠️ لا توجد أسرّة متاحة في هذا العنبر.")}
                        </p>
                      ) : (
                        <select
                          className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm outline-none focus:border-purple-500"
                          value={selectedBedId}
                          onChange={(e) => setSelectedBedId(e.target.value)}
                        >
                          <option value="">{t("encounter.admitModal.selectBed", "-- اختر السرير --")}</option>
                          {beds.map((b) => (
                            <option key={b.id} value={b.id}>
                              {t("encounter.admitModal.roomBedOption", { roomNumber: b.roomNumber, bedNumber: b.bedNumber, defaultValue: "غرفة {{roomNumber}} — سرير {{bedNumber}}" })}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  );
                })()}

              <p className="text-[10px] text-slate-500">
                {t("encounter.admitModal.bedOptionalNote", "* اختيار السرير اختياري. يمكن تعيين السرير لاحقاً من صفحة حالات الإيواء.")}
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowAdmitModal(false)}
                className="px-4 py-2 bg-slate-800 rounded-xl text-xs text-slate-300"
              >
                {t("common.cancel", "إلغاء")}
              </button>
              <button
                onClick={handleAdmit}
                className="px-4 py-2 bg-purple-600 hover:bg-purple-500 rounded-xl text-xs text-white font-bold"
              >
                {t("encounter.admitModal.confirm", "تأكيد الدخول")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Transfer Request Modal */}
      {encounter.patient && (
        <Suspense fallback={null}>
          <RequestTransferModal
            isOpen={showTransferModal}
            onClose={() => setShowTransferModal(false)}
            encounterId={encId}
            patientName={encounter.patient.fullName}
            fromBedId={null} // Can't easily grab bed from pure encounter query here, backend will figure it out if it exists
            onSuccess={() => {
              // Can show a toast or refresh
            }}
          />
        </Suspense>
      )}

      {/* AI Coding Suggestions Modal */}
      {showAiModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-3xl rounded-2xl shadow-2xl flex flex-col overflow-hidden animate-in fade-in zoom-in duration-200">
            <div className="bg-gradient-to-r from-slate-800/80 to-indigo-900/30 p-4 border-b border-slate-700 flex justify-between items-center">
              <h2 className="text-lg font-bold text-sky-400 flex items-center gap-2">
                <Sparkles className="w-5 h-5" />
                {t("encounter.ai.modalTitle", "المساعد الذكي — تحليل واعتماد الأكواد الطبية")}
              </h2>
              <button
                onClick={() => {
                  setShowAiModal(false);
                  setAiSuggestions(null);
                }}
                className="text-slate-400 hover:text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 flex-1 overflow-y-auto max-h-[70vh] custom-scrollbar">
              {aiCodingMutation.isPending ? (
                <div className="flex flex-col items-center justify-center py-16 space-y-4">
                  <div className="relative">
                    <span className="h-14 w-14 animate-spin rounded-full border-4 border-slate-700 border-t-sky-500 block" />
                    <span className="absolute inset-0 flex items-center justify-center text-xl">
                      🧠
                    </span>
                  </div>
                  <p className="text-sm text-slate-400">
                    {t("encounter.ai.analyzing", "يقوم الذكاء الاصطناعي بتحليل الملاحظات واستخراج الأكواد...")}
                  </p>
                  <p className="text-[10px] text-slate-600">
                    {t("encounter.ai.evaluationTypes", "ICD-10 + CPT + E&M Evaluation")}
                  </p>
                </div>
              ) : aiSuggestions ? (
                <div className="space-y-6">
                  {/* AI Reasoning (collapsible) */}
                  {aiSuggestions.reasoning && (
                    <details className="bg-indigo-950/30 border border-indigo-900/40 rounded-xl overflow-hidden">
                      <summary className="px-4 py-3 text-xs font-bold text-indigo-300 cursor-pointer hover:bg-indigo-900/20 transition-colors flex items-center gap-2">
                        {t("encounter.ai.reasoningTitle", "🧠 التحليل المنطقي للذكاء الاصطناعي (Reasoning)")}
                      </summary>
                      <div className="px-4 pb-3 text-xs text-indigo-200/70 leading-relaxed whitespace-pre-wrap border-t border-indigo-900/30 pt-3">
                        {aiSuggestions.reasoning}
                      </div>
                    </details>
                  )}

                  {/* ICD-10 Diagnoses */}
                  {aiSuggestions.diagnoses &&
                    aiSuggestions.diagnoses.length > 0 && (
                      <div>
                        <div className="flex justify-between items-center mb-3 border-b border-slate-800 pb-2">
                          <h3 className="text-sm font-bold text-emerald-400">
                            {t("encounter.ai.suggestedDiagnoses", "تشخيصات ICD-10 المقترحة")}
                          </h3>
                          <button
                            onClick={() => {
                              if (
                                selectedDxCodes.size ===
                                aiSuggestions.diagnoses.length
                              )
                                setSelectedDxCodes(new Set());
                              else
                                setSelectedDxCodes(
                                  new Set(
                                    aiSuggestions.diagnoses.map(
                                      (_: any, i: number) => i,
                                    ),
                                  ),
                                );
                            }}
                            className="text-[10px] text-emerald-500 hover:text-emerald-300 font-bold transition-colors"
                          >
                            {selectedDxCodes.size ===
                            aiSuggestions.diagnoses.length
                              ? t("common.deselectAll", "إلغاء الكل")
                              : t("common.selectAll", "تحديد الكل")}
                          </button>
                        </div>
                        <div className="space-y-2">
                          {aiSuggestions.diagnoses.map((dx: any, i: number) => (
                            <label
                              key={i}
                              className={`flex items-start gap-3 bg-slate-950 border rounded-xl p-3 cursor-pointer transition-all ${
                                selectedDxCodes.has(i)
                                  ? "border-emerald-500/60 ring-1 ring-emerald-500/20"
                                  : "border-slate-800 hover:border-slate-700"
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={selectedDxCodes.has(i)}
                                onChange={() => {
                                  const next = new Set(selectedDxCodes);
                                  if (next.has(i)) {
                                    next.delete(i);
                                  } else {
                                    next.add(i);
                                  }
                                  setSelectedDxCodes(next);
                                }}
                                className="mt-1 accent-emerald-500 w-4 h-4 shrink-0"
                              />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-mono text-emerald-300 font-bold bg-emerald-900/30 px-2 py-0.5 rounded text-sm">
                                    {dx.code}
                                  </span>
                                  <span className="text-sm text-slate-200 truncate">
                                    {dx.nameEn}
                                  </span>
                                  {dx.nameAr && (
                                    <span className="text-xs text-slate-500">
                                      ({dx.nameAr})
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-3 mt-2">
                                  <div className="flex-1 max-w-[120px]">
                                    <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                                      <div
                                        className={`h-full rounded-full transition-all ${dx.confidence >= 0.8 ? "bg-emerald-500" : dx.confidence >= 0.5 ? "bg-amber-500" : "bg-red-500"}`}
                                        style={{
                                          width: `${dx.confidence * 100}%`,
                                        }}
                                      />
                                    </div>
                                    <span className="text-[9px] text-slate-600 mt-0.5 block">
                                      {Math.round(dx.confidence * 100)}{t("encounter.ai.confidence", "% ثقة")}
                                    </span>
                                  </div>
                                  <select
                                    value={dxTypes[i] || "SECONDARY"}
                                    onChange={(e) =>
                                      setDxTypes({
                                        ...dxTypes,
                                        [i]: e.target.value as
                                          | "PRIMARY"
                                          | "SECONDARY",
                                      })
                                    }
                                    className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-[10px] text-slate-300 outline-none focus:border-emerald-500"
                                  >
                                    <option value="PRIMARY">
                                      {t("encounter.ai.typePrimary", "رئيسي (Primary)")}
                                    </option>
                                    <option value="SECONDARY">
                                      {t("encounter.ai.typeSecondary", "ثانوي (Secondary)")}
                                    </option>
                                  </select>
                                </div>
                              </div>
                            </label>
                          ))}
                        </div>
                      </div>
                    )}

                  {/* CPT Procedures */}
                  {aiSuggestions.procedures &&
                    aiSuggestions.procedures.length > 0 && (
                      <div>
                        <div className="flex justify-between items-center mb-3 border-b border-slate-800 pb-2">
                          <h3 className="text-sm font-bold text-amber-400">
                            {t("encounter.ai.suggestedProcedures", "إجراءات CPT المقترحة")}
                          </h3>
                          <button
                            onClick={() => {
                              if (
                                selectedPxCodes.size ===
                                aiSuggestions.procedures.length
                              )
                                setSelectedPxCodes(new Set());
                              else
                                setSelectedPxCodes(
                                  new Set(
                                    aiSuggestions.procedures.map(
                                      (_: any, i: number) => i,
                                    ),
                                  ),
                                );
                            }}
                            className="text-[10px] text-amber-500 hover:text-amber-300 font-bold transition-colors"
                          >
                            {selectedPxCodes.size ===
                            aiSuggestions.procedures.length
                              ? t("common.deselectAll", "إلغاء الكل")
                              : t("common.selectAll", "تحديد الكل")}
                          </button>
                        </div>
                        <div className="space-y-2">
                          {aiSuggestions.procedures.map(
                            (px: any, i: number) => (
                              <label
                                key={i}
                                className={`flex items-start gap-3 bg-slate-950 border rounded-xl p-3 cursor-pointer transition-all ${
                                  selectedPxCodes.has(i)
                                    ? "border-amber-500/60 ring-1 ring-amber-500/20"
                                    : "border-slate-800 hover:border-slate-700"
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={selectedPxCodes.has(i)}
                                  onChange={() => {
                                    const next = new Set(selectedPxCodes);
                                    if (next.has(i)) {
                                      next.delete(i);
                                    } else {
                                      next.add(i);
                                    }
                                    setSelectedPxCodes(next);
                                  }}
                                  className="mt-1 accent-amber-500 w-4 h-4 shrink-0"
                                />
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-mono text-amber-300 font-bold bg-amber-900/30 px-2 py-0.5 rounded text-sm">
                                      {px.code}
                                    </span>
                                    {px.modifier && (
                                      <span className="text-[10px] text-amber-500 bg-amber-950/50 px-1.5 py-0.5 rounded font-mono">
                                        -{px.modifier}
                                      </span>
                                    )}
                                    <span className="text-sm text-slate-200 truncate">
                                      {px.nameEn}
                                    </span>
                                  </div>
                                  {px.nameAr && (
                                    <div className="text-xs text-slate-500 mt-1">
                                      {px.nameAr}
                                    </div>
                                  )}
                                  <div className="mt-2 max-w-[120px]">
                                    <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                                      <div
                                        className={`h-full rounded-full transition-all ${px.confidence >= 0.8 ? "bg-amber-500" : px.confidence >= 0.5 ? "bg-yellow-500" : "bg-red-500"}`}
                                        style={{
                                          width: `${px.confidence * 100}%`,
                                        }}
                                      />
                                    </div>
                                    <span className="text-[9px] text-slate-600 mt-0.5 block">
                                      {Math.round(px.confidence * 100)}{t("encounter.ai.confidence", "% ثقة")}
                                    </span>
                                  </div>
                                </div>
                              </label>
                            ),
                          )}
                        </div>
                      </div>
                    )}

                  {!aiSuggestions.diagnoses?.length &&
                    !aiSuggestions.procedures?.length && (
                      <div className="text-center text-slate-500 py-8">
                        {t("encounter.ai.noCodesFound", "لم يتعرف الذكاء الاصطناعي على أية أكواد طبية دقيقة من الملاحظات المكتوبة.")}
                      </div>
                    )}

                  <div className="bg-sky-950/30 border border-sky-900/50 rounded-xl p-4 text-xs text-sky-200/70 leading-relaxed">
                    <strong className="text-sky-400">{t("common.note", "ملاحظة:")}</strong> {t("encounter.ai.instructionNote", "اختر الأكواد المناسبة واضغط \"اعتماد\" لحفظها تلقائياً في التشخيص والفوترة. الأكواد غير المرتبطة بخدمات في النظام ستظهر كتنبيهات.")}
                  </div>
                </div>
              ) : (
                <div className="text-center text-slate-500 py-8">
                  {t("encounter.ai.loadError", "حدث خطأ أثناء تحميل الاقتراحات.")}
                </div>
              )}
            </div>

            <div className="bg-slate-800/50 p-4 border-t border-slate-700 flex justify-between items-center">
              <div className="text-[10px] text-slate-500">
                {aiSuggestions && (
                  <span>
                    {selectedDxCodes.size + selectedPxCodes.size} {t("encounter.ai.selectedCodes", "كود مُختار")}
                  </span>
                )}
              </div>
              <div className="flex gap-3">
                <button
                  onClick={() => {
                    setShowAiModal(false);
                    setAiSuggestions(null);
                  }}
                  className="bg-slate-700 hover:bg-slate-600 text-white px-5 py-2 rounded-xl text-sm font-bold transition-colors"
                >
                  {t("common.close", "إغلاق")}
                </button>
                {aiSuggestions &&
                  (selectedDxCodes.size > 0 || selectedPxCodes.size > 0) && (
                    <button
                      onClick={() => applyCodesMutation.mutate()}
                      disabled={applyCodesMutation.isPending}
                      className="bg-gradient-to-r from-emerald-600 to-sky-600 hover:from-emerald-500 hover:to-sky-500 text-white px-6 py-2 rounded-xl text-sm font-bold transition-all shadow-lg shadow-emerald-500/20 disabled:opacity-50 flex items-center gap-2"
                    >
                      {applyCodesMutation.isPending ? (
                        <>
                          <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />{" "}
                          {t("encounter.ai.applying", "جاري الاعتماد...")}
                        </>
                      ) : (
                        <>
                          {t("encounter.ai.applySelected", "✅ اعتماد المختار")} ({selectedDxCodes.size + selectedPxCodes.size})
                        </>
                      )}
                    </button>
                  )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
