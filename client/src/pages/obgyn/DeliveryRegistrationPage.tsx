import {UnroutedAlerts} from './components/ObOperations';
import {ObAlerts} from './components/ObSafety';
// client/src/pages/obgyn/DeliveryRegistrationPage.tsx

import { useEffect, useState } from "react";
import { apiClient } from "../../api/apiClient";
import { toast } from "sonner";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Baby,
  ChevronLeft,
  ChevronRight,
  HeartPulse,
  Loader2,
  Printer,
  Search,
  ShieldCheck,
  Stethoscope,
  Tag,
} from "lucide-react";
import { ObstetricHistoryCard } from "./ObstetricHistoryCard";
import { LaborPartogramPanel } from "./components/LaborPartogramPanel";
import {
  BirthNoticePrintModal,
  type BirthNoticeData,
} from "./components/BirthNoticePrintModal";
import { PostnatalCarePanel } from "./components/PostnatalCarePanel";
import { ThermalLabelModal } from "@/components/print/ThermalLabelModal";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  SarayaLtrBadge,
  SarayaPageHeader,
} from "../../components/ui/SarayaPrimitives";

const ENCOUNTER_TYPE_BADGE: Record<string, string> = {
  IPD: "bg-indigo-500/15 text-indigo-400 border border-indigo-500/30",
  ER: "bg-rose-500/15 text-rose-400 border border-rose-500/30",
  OPD: "bg-sky-500/15 text-sky-400 border border-sky-500/30",
  ICU: "bg-amber-500/15 text-amber-400 border border-amber-500/30",
};

function localInputTime(){
 const now=new Date();
 return new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
export default function DeliveryRegistrationPage() {
  const [searchParams] = useSearchParams();
  const encounterId = searchParams.get("encounterId");
  return <DeliveryWorkspace key={encounterId} encounterId={encounterId} />;
}

function DeliveryWorkspace({encounterId}: {encounterId:string | null}) {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";
  const navigate = useNavigate();


  const [loading, setLoading] = useState(false);
  const [encounter, setEncounter] = useState<any>(null);
  const [openEncounters, setOpenEncounters] = useState<
    Array<{
      id: number;
      type: string;
      status: string;
      patient?: { id: number; fullName: string; mrn: string };
      doctor?: { fullName: string } | null;
    }>
  >([]);
  const [encounterSearch, setEncounterSearch] = useState("");
  const [encounterTypeFilter, setEncounterTypeFilter] = useState<string>("ALL");
  const [loadingEncounters, setLoadingEncounters] = useState(false);

  // Form State
  const [deliveryMethod, setDeliveryMethod] = useState("NVD");
  const [babyCount, setBabyCount] = useState(1);

  const [babies, setBabies] = useState<any[]>([
    {
      gender: "MALE",
      weight: "",
      birthTime: localInputTime(),
      apgarScore1: "",
      apgarScore5: "",
    },
  ]);

  // Clinical Details
  const [placentaDelivery, setPlacentaDelivery] = useState("SPONTANEOUS");
  const [episiotomy, setEpisiotomy] = useState(false);
  const [perinealTear, setPerinealTear] = useState("NONE");
  const [bloodLoss, setBloodLoss] = useState<number | "">("");
  const [isPreterm, setIsPreterm] = useState(false);
  const [epiduralGiven, setEpiduralGiven] = useState(false);
  const [exception,setException]=useState("");
  const [consentFormId, setConsentFormId] = useState<string>("");
  const [signedConsents, setSignedConsents] = useState<
    Array<{ id: number; formType: string; title: string }>
  >([]);
  const [ctgPoints, setCtgPoints] = useState<
    Array<{
      id: number;
      recordedAt: string;
      baselineFhrBpm: number;
      variabilityBpm?: number | null;
      decelerationType?: string | null;
      category: string;
    }>
  >([]);
  const [ctgFhr, setCtgFhr] = useState("");
  const [ctgVar, setCtgVar] = useState("");
  const [ctgDecel, setCtgDecel] = useState("UNKNOWN");
  const [savingCtg, setSavingCtg] = useState(false);
  const [notes, setNotes] = useState("");
  const [savedDelivery, setSavedDelivery] = useState<BirthNoticeData | null>(null);
  const [signingSafety, setSigningSafety] = useState(false);
  const [safetyIncidentMsg, setSafetyIncidentMsg] = useState<string | null>(null);
  const [showBirthNotice, setShowBirthNotice] = useState(false);
  const [showPostnatal, setShowPostnatal] = useState(false);
  const [wristbandPatientId, setWristbandPatientId] = useState<number | null>(null);

  const isCsMethod =
    deliveryMethod === "CS_ELECTIVE" || deliveryMethod === "CS_EMERGENCY";
  const pphThreshold = isCsMethod ? 1000 : 500;
  const pphLiveWarning =
    bloodLoss !== "" && Number(bloodLoss) >= pphThreshold;

  useEffect(() => {
    if (encounterId) {
      loadEncounter(encounterId);
    } else {
      loadOpenEncounters();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [encounterId]);

  const loadOpenEncounters = async () => {
    try {
      setLoadingEncounters(true);
      const res = await apiClient.get("/encounters", {
        params: { status: "OPEN", patientGender: "FEMALE" },
      });
      const items = Array.isArray(res.data)
        ? res.data
        : res.data?.items || res.data?.data || [];
      setOpenEncounters(items);
    } catch {
      setOpenEncounters([]);
    } finally {
      setLoadingEncounters(false);
    }
  };

  const loadEncounter = async (id: string) => {
    try {
      const [encRes, ctgRes] = await Promise.all([
        apiClient.get(`/encounters/${id}`),
        apiClient.get(`/obgyn/deliveries/ctg/${id}`).catch(() => ({ data: [] })),
      ]);
      setEncounter(encRes.data);
      setCtgPoints(Array.isArray(ctgRes.data) ? ctgRes.data : []);
      if (encRes.data?.patientId) {
        const consRes = await apiClient
          .get(`/obgyn/fertility/consents/patient/${encRes.data.patientId}`)
          .catch(() => ({ data: [] }));
        setSignedConsents(Array.isArray(consRes.data) ? consRes.data.filter((f:{formType:string;encounterId?:number})=>f.formType==="OB_DELIVERY"&&(!f.encounterId||f.encounterId===Number(id))) : []);
      }
    } catch {
      toast.error(t("obgyn.delivery.toast.loadEncounterError", "فشل تحميل بيانات الزيارة"));
    }
  };

  const handleAddCtgPoint = async () => {
    if (!encounterId || !ctgFhr || savingCtg) return;
    setSavingCtg(true);
    try {
      const res = await apiClient.post(`/obgyn/deliveries/ctg/${encounterId}`, {
        baselineFhrBpm: Number(ctgFhr),
        variabilityBpm: ctgVar !== "" ? Number(ctgVar) : undefined,
        decelerationType: ctgDecel === "UNKNOWN" ? undefined : ctgDecel,
      });
      setCtgPoints((prev) => [...prev, res.data]);
      setCtgFhr("");
      setCtgVar("");
      setCtgDecel("UNKNOWN");
      if (res.data?.evaluation?.category === "CATEGORY_III") {
        toast.warning("إنذار حرج: تخطيط CTG من الفئة الثالثة (Category III)!");
      } else if (res.data?.category === "INCOMPLETE") {
        toast.warning("سُجلت قراءة غير مكتملة، يلزم تقييم التخطيط");
      } else {
        toast.success("تم تسجيل قراءة CTG");
      }
    } catch {
      toast.error("تعذر حفظ قراءة CTG");
    } finally {
      setSavingCtg(false);
    }
  };

  const updateBaby = (index: number, field: string, value: any) => {
    const newBabies = [...babies];
    newBabies[index] = { ...newBabies[index], [field]: value };
    setBabies(newBabies);
  };

  const handleBabyCountChange = (count: number) => {
    setBabyCount(count);
    const newBabies = [...babies];
    if (count > babies.length) {
      for (let i = babies.length; i < count; i++) {
        newBabies.push({
          gender: "MALE",
          weight: "",
          birthTime: localInputTime(),
          apgarScore1: "",
          apgarScore5: "",
        });
      }
    } else {
      newBabies.splice(count);
    }
    setBabies(newBabies);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!encounterId)
      return toast.error(t("obgyn.delivery.toast.encounterIdMissing", "رقم الزيارة مفقود"));

    setLoading(true);
    try {
      const payload = {
        encounterId: Number(encounterId),
        deliveryMethod,
        babyCount,
        isPreterm,
        epiduralGiven,
        consentException:consentFormId?undefined:exception.trim(),consentFormId: consentFormId ? Number(consentFormId) : undefined,
        placentaDelivery,
        episiotomy,
        perinealTear,
        bloodLoss: bloodLoss !== "" ? Number(bloodLoss) : undefined,
        notes,
        babies: babies.map((b) => ({
          ...b,
          weight: b.weight ? Number(b.weight) : undefined,
          length: b.length ? Number(b.length) : undefined,
          headCircumference: b.headCircumference ? Number(b.headCircumference) : undefined,
          apgarScore1: b.apgarScore1 ? Number(b.apgarScore1) : undefined,
          apgarScore5: b.apgarScore5 ? Number(b.apgarScore5) : undefined,
          apgarScore10: b.apgarScore10 ? Number(b.apgarScore10) : undefined,
          birthTime: new Date(b.birthTime).toISOString(),
        })),
      };

      const res = await apiClient.post("/obgyn/deliveries", payload);
      if(res.data.billingIssue) toast.warning('حُفظت الولادة. الفوترة تحتاج مراجعة');
      const createdId = res.data?.id as number | undefined;
      if (createdId) {
        const detailRes = await apiClient.get<BirthNoticeData>(
          `/obgyn/deliveries/${createdId}`,
        );
        setSavedDelivery(detailRes.data);
      }
      toast.success(t("obgyn.delivery.toast.success", "تم تسجيل الولادة بنجاح"));
    } catch (err: any) {
      toast.error(
        err.response?.data?.message ||
          t("obgyn.delivery.toast.error", "فشل تسجيل الولادة"),
      );
    } finally {
      setLoading(false);
    }
  };

  if (!encounterId) {
    const query = encounterSearch.trim().toLowerCase();
    const filteredEncounters = openEncounters.filter((item) => {
      if (encounterTypeFilter !== "ALL" && item.type !== encounterTypeFilter) {
        return false;
      }
      if (!query) return true;
      return (
        String(item.id).includes(query) ||
        (item.patient?.fullName || "").toLowerCase().includes(query) ||
        (item.patient?.mrn || "").toLowerCase().includes(query)
      );
    });

    return (
      <div className="container mx-auto p-4 md:p-6 space-y-5" dir={isRtl ? "rtl" : "ltr"}>
        <UnroutedAlerts />
        <SarayaPageHeader
          icon={<Baby className="w-5 h-5" />}
          title={t("obgyn.delivery.selectEncounterTitle", "تسجيل ولادة جديدة")}
          subtitle={t(
            "obgyn.delivery.selectEncounterHint",
            "اختر الزيارة / الحالة النشطة للأم للمتابعة وتسجيل الولادة.",
          )}
          actions={
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {isRtl ? <ArrowRight className="w-4 h-4" /> : <ArrowLeft className="w-4 h-4" />}
              {t("obgyn.delivery.btn.back", "رجوع")}
            </button>
          }
        />

        <div className="saraya-card bg-slate-900/60 border border-slate-800 rounded-2xl p-4 md:p-5 space-y-4 shadow-sm">
          {/* Search + Type Filter Pills */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex-1 min-w-[240px] relative">
              <Search
                className={`w-4 h-4 absolute top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none ${
                  isRtl ? "right-3.5" : "left-3.5"
                }`}
              />
              <Input
                value={encounterSearch}
                onChange={(e) => setEncounterSearch(e.target.value)}
                placeholder={t(
                  "obgyn.delivery.searchEncounterPlaceholder",
                  "ابحث باسم المريضة أو رقم الملف (MRN) أو رقم الزيارة...",
                )}
                className={`bg-slate-950 border-slate-700 text-slate-100 ${
                  isRtl ? "pr-10 pl-4" : "pl-10 pr-4"
                }`}
              />
            </div>

            <div className="flex flex-wrap gap-1.5 bg-slate-950 border border-slate-800 p-1 rounded-xl">
              {(["ALL", "IPD", "ER", "OPD"] as const).map((typeKey) => (
                <button
                  key={typeKey}
                  type="button"
                  onClick={() => setEncounterTypeFilter(typeKey)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                    encounterTypeFilter === typeKey
                      ? "bg-sky-600 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {typeKey === "ALL" ? t("common.all", "الكل") : typeKey}
                </button>
              ))}
            </div>
          </div>

          {loadingEncounters ? (
            <div className="py-12 text-center text-slate-400 text-sm flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
              {t("obgyn.anc.loading", "جاري التحميل...")}
            </div>
          ) : filteredEncounters.length === 0 ? (
            <div className="py-12 text-center text-slate-500 text-sm">
              {t("obgyn.delivery.noOpenEncounters", "لا توجد زيارات مفتوحة مطابقة حالياً.")}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 max-h-[520px] overflow-y-auto custom-scrollbar">
              {filteredEncounters.map((enc) => {
                const name = enc.patient?.fullName || `#${enc.id}`;
                const badgeClass =
                  ENCOUNTER_TYPE_BADGE[enc.type] ||
                  "bg-slate-800 text-slate-300 border border-slate-700";
                return (
                  <button
                    key={enc.id}
                    type="button"
                    onClick={() => navigate(`/obgyn/deliveries/new?encounterId=${enc.id}`)}
                    className="w-full text-right p-4 rounded-2xl border border-slate-800 bg-slate-950/50 hover:border-sky-500/50 hover:bg-slate-800/40 transition-all flex items-center justify-between gap-3 cursor-pointer group"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-2xl bg-pink-500/15 border border-pink-500/25 text-pink-400 flex items-center justify-center font-bold text-base shrink-0">
                        {name.charAt(0)}
                      </div>
                      <div className="min-w-0">
                        <div className="font-bold text-slate-100 text-sm truncate group-hover:text-sky-400 transition-colors">
                          {name}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 mt-1">
                          {enc.patient?.mrn && (
                            <SarayaLtrBadge className="text-slate-400">
                              {enc.patient.mrn}
                            </SarayaLtrBadge>
                          )}
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeClass}`}>
                            {enc.type}
                          </span>
                          {enc.doctor?.fullName && (
                            <span className="inline-flex items-center gap-1 truncate max-w-[160px]">
                              <Stethoscope className="w-3 h-3 text-emerald-400 shrink-0" />
                              {enc.doctor.fullName}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <SarayaLtrBadge className="px-2.5 py-1 rounded-lg bg-sky-500/10 text-sky-400 border border-sky-500/25 text-xs font-bold">
                        #{enc.id}
                      </SarayaLtrBadge>
                      {isRtl ? (
                        <ChevronLeft className="w-4 h-4 text-slate-500 group-hover:text-sky-400" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-slate-500 group-hover:text-sky-400" />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  const handleSignSafety = async () => {
    if (!savedDelivery) return;
    try {
      setSigningSafety(true);
      const res = await apiClient.post(
        `/obgyn/deliveries/${savedDelivery.id}/safety-sign`,
        { notes: "توقيع السلامة من واجهة تسجيل الولادة" },
      );
      if (res.data?.incident?.incidentNumber) {
        setSafetyIncidentMsg(
          `تم فتح بلاغ سلامة سريرية تلقائيًا: ${res.data.incident.incidentNumber}`,
        );
      }
      const detailRes = await apiClient.get<BirthNoticeData>(
        `/obgyn/deliveries/${savedDelivery.id}`,
      );
      setSavedDelivery(detailRes.data);
      toast.success("تم توقيع سلامة الولادة إلكترونيًا بنجاح");
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر توقيع سلامة الولادة";
      toast.error(msg);
    } finally {
      setSigningSafety(false);
    }
  };

  if (savedDelivery) {
    return (
      <div className="container mx-auto p-4 md:p-6 space-y-5" dir={isRtl ? "rtl" : "ltr"}>
<ObAlerts key={encounterId} encounterId={encounterId}/>
        <Card className="bg-slate-900/80 border border-emerald-500/40 text-slate-100 rounded-2xl">
          <CardHeader>
            <CardTitle className="text-emerald-400 flex items-center gap-2">
              <Baby className="w-5 h-5" />
              تم تسجيل الولادة بنجاح — مركز إجراءات ما بعد الولادة (OB-{savedDelivery.id})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {savedDelivery.pphAlertTriggered && (
              <div className="rounded-xl p-3 bg-rose-950/50 border border-rose-500/60 text-rose-200 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                تم تفعيل إنذار نزيف ما بعد الولادة (PPH) — فقدان الدم: {savedDelivery.bloodLoss} مل. يُرجى تنفيذ توقيع السلامة فورًا.
              </div>
            )}
            {safetyIncidentMsg && (
              <div className="rounded-xl p-3 bg-amber-950/50 border border-amber-500/50 text-amber-200 text-xs">
                {safetyIncidentMsg}
              </div>
            )}

            <div className="space-y-2">
              <div className="text-xs font-bold text-slate-300">المواليد المسجّلون:</div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {savedDelivery.babies.map((b, idx) => (
                  <div
                    key={b.id}
                    className="rounded-xl border border-slate-700 bg-slate-950/70 p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="font-bold text-slate-100">
                        مولود #{idx + 1} ({b.gender === "MALE" ? "ذكر" : "أنثى"})
                      </div>
                      <div className="text-slate-400 font-mono">
                        MRN: {b.generatedPatient?.mrn || "—"}
                      </div>
                      {b.nicuEncounterId && (
                        <button
                          type="button"
                          onClick={() => navigate(`/encounters/${b.nicuEncounterId}`)}
                          className="mt-1 px-2 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300 font-bold cursor-pointer"
                        >
                          زيارة NICU التلقائية #{b.nicuEncounterId}
                        </button>
                      )}
                    </div>
                    {b.generatedPatient?.id && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => setWristbandPatientId(b.generatedPatient!.id)}
                        className="bg-slate-800 hover:bg-slate-700 text-sky-300 text-xs"
                      >
                        <Tag className="w-3.5 h-3.5 ml-1" />
                        سوار المولود
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {savedDelivery.deliverySignatureHash && (
              <div className="rounded-xl p-3 bg-emerald-950/40 border border-emerald-500/40 text-emerald-200 text-xs flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <div>
                  <div className="font-bold">تم التوقيع الإلكتروني لسلامة الولادة</div>
                  <div className="font-mono text-[10px]" dir="ltr">
                    SHA-256: {savedDelivery.deliverySignatureHash}
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2.5 pt-2 border-t border-slate-800">
              {!savedDelivery.deliverySignedAt && (
                <Button
                  type="button"
                  disabled={signingSafety}
                  onClick={handleSignSafety}
                  className="bg-rose-600 hover:bg-rose-500 text-white text-xs"
                >
                  <ShieldCheck className="w-4 h-4 ml-1" />
                  {signingSafety ? "جاري التوقيع..." : "توقيع السلامة وتأكيد PPH"}
                </Button>
              )}
              <Button
                type="button"
                onClick={() => setShowBirthNotice(true)}
                className="bg-sky-600 hover:bg-sky-500 text-white text-xs"
              >
                <Printer className="w-4 h-4 ml-1" />
                طباعة إخطار الولادة
              </Button>
              {savedDelivery.encounter?.patient && (
                <Button
                  type="button"
                  onClick={() => setWristbandPatientId(encounter?.patientId ?? null)}
                  className="bg-slate-800 hover:bg-slate-700 text-sky-300 text-xs"
                >
                  <Tag className="w-4 h-4 ml-1" />
                  سوار الأم (ZPL)
                </Button>
              )}
              <Button
                type="button"
                onClick={() => setShowPostnatal(true)}
                className="bg-pink-600 hover:bg-pink-500 text-white text-xs"
              >
                <HeartPulse className="w-4 h-4 ml-1" />
                متابعة النفاس (PNC)
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => navigate(`/encounters/${encounterId}`)}
                className="bg-slate-700 hover:bg-slate-600 text-white text-xs"
              >
                الانتقال لملف الزيارة
              </Button>
            </div>
          </CardContent>
        </Card>

        {showBirthNotice && (
          <BirthNoticePrintModal
            delivery={savedDelivery}
            onClose={() => setShowBirthNotice(false)}
          />
        )}
        {showPostnatal && (
          <PostnatalCarePanel
            deliveryId={savedDelivery.id}
            motherName={savedDelivery.encounter?.patient?.fullName ?? undefined}
            onClose={() => setShowPostnatal(false)}
          />
        )}
        {wristbandPatientId && (
          <ThermalLabelModal
            kind="WRISTBAND"
            entityId={wristbandPatientId}
            onClose={() => setWristbandPatientId(null)}
          />
        )}
      </div>
    );
  }

  return (
    <div className="container mx-auto p-4 md:p-6 space-y-5" dir={isRtl ? "rtl" : "ltr"}>
<ObAlerts key={encounterId} encounterId={encounterId}/>
      <SarayaPageHeader
        icon={<Baby className="w-5 h-5" />}
        title={t("obgyn.delivery.title", "تسجيل ولادة جديدة")}
        subtitle={encounter?.patient?.fullName}
        actions={
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            {isRtl ? <ArrowRight className="w-4 h-4" /> : <ArrowLeft className="w-4 h-4" />}
            {t("obgyn.delivery.btn.back", "رجوع")}
          </button>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Patient Info & History */}
        <div className="space-y-6">
          {encounter && (
            <Card className="saraya-card bg-slate-900/60 border border-slate-800 text-slate-100 rounded-2xl">
              <CardHeader>
                <CardTitle className="text-slate-100">
                  {t("obgyn.delivery.patientInfo", "بيانات المريضة")}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-1">
                <div className="text-lg font-bold text-sky-400">
                  {encounter.patient?.fullName}
                </div>
                <div className="text-sm text-slate-400">
                  {t("obgyn.delivery.mrn", "MRN: ")}
                  <SarayaLtrBadge>{encounter.patient?.mrn}</SarayaLtrBadge>
                </div>
              </CardContent>
            </Card>
          )}

          {encounter && (
            <ObstetricHistoryCard patientId={encounter.patientId} editable={true} />
          )}
        </div>

        {/* Delivery Form & WHO Partogram */}
        <div className="lg:col-span-2 space-y-5">
          {encounterId && (
            <>
              <LaborPartogramPanel encounterId={Number(encounterId)} />
              <Card className="bg-slate-900/60 border border-slate-800 text-slate-100 rounded-2xl">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-bold text-emerald-400">
                    تسجيل يدوي لخصائص التخطيط CTG • التصنيف المبدئي يحتاج مراجعة المختص
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="space-y-1">
                      <Label className="text-[11px] text-slate-400">النبض الأساسي (FHR)</Label>
                      <Input type="number" value={ctgFhr} onChange={(e) => setCtgFhr(e.target.value)} placeholder="110–160" className="bg-slate-950 border-slate-700 h-8 w-24 text-xs" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px] text-slate-400">التذبذب (bpm)</Label>
                      <Input type="number" value={ctgVar} onChange={(e) => setCtgVar(e.target.value)} placeholder="6–25" className="bg-slate-950 border-slate-700 h-8 w-24 text-xs" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px] text-slate-400">التباطؤات</Label>
                      <Select value={ctgDecel} onValueChange={setCtgDecel}>
                        <SelectTrigger className="bg-slate-950 border-slate-700 h-8 w-36 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                          <SelectItem value="UNKNOWN">غير محدد</SelectItem>
                          <SelectItem value="NONE">لا يوجد</SelectItem>
                          <SelectItem value="EARLY">مبكر (Early)</SelectItem>
                          <SelectItem value="VARIABLE">متغيّر (Variable)</SelectItem>
                          <SelectItem value="LATE">متأخر (Late)</SelectItem>
                          <SelectItem value="RECURRENT_LATE">متأخر متكرر</SelectItem>
                          <SelectItem value="RECURRENT_VARIABLE">متغير متكرر</SelectItem>
                          <SelectItem value="SINUSOIDAL">نمط جيبي</SelectItem>
                          <SelectItem value="PROLONGED">ممتد (Prolonged)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <Button type="button" size="sm" disabled={savingCtg} onClick={handleAddCtgPoint} className="bg-emerald-600 hover:bg-emerald-500 text-white h-8 text-xs">
                      + تسجيل CTG
                    </Button>
                  </div>
                  {ctgPoints.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {ctgPoints.slice(-6).map((pt) => (
                        <span
                          key={pt.id}
                          className={`px-2 py-1 rounded text-[10px] font-bold border ${
                            pt.category === "CATEGORY_III"
                              ? "bg-rose-950/60 border-rose-500/60 text-rose-200"
                              : pt.category !== "CATEGORY_I"
                                ? "bg-amber-950/50 border-amber-500/50 text-amber-200"
                                : "bg-emerald-950/40 border-emerald-500/40 text-emerald-200"
                          }`}
                        >
                          {pt.baselineFhrBpm} bpm • {pt.category === "INCOMPLETE" ? "بيانات ناقصة" : pt.category}
                        </span>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          )}
          <Card className="saraya-card bg-slate-900/60 border border-slate-800 text-slate-100 rounded-2xl">
            <CardHeader>
              <CardTitle className="text-slate-100">
                {t("obgyn.delivery.details", "تفاصيل الولادة")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubmit} className="space-y-6">
                {/* Delivery Method */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label className="text-slate-400">
                      {t("obgyn.delivery.method", "طريقة الولادة")}
                    </Label>
                    <Select value={deliveryMethod} onValueChange={setDeliveryMethod}>
                      <SelectTrigger className="bg-slate-900 border-slate-700 text-slate-100">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                        <SelectItem value="NVD">
                          {t("obgyn.delivery.methods.nvd", "ولادة طبيعية (NVD)")}
                        </SelectItem>
                        <SelectItem value="ASSISTED_NVD">
                          {t("obgyn.delivery.methods.assistedNvd", "ولادة مساعدة (Assisted)")}
                        </SelectItem>
                        <SelectItem value="CS_ELECTIVE">
                          {t("obgyn.delivery.methods.csElective", "قيصرية اختيارية")}
                        </SelectItem>
                        <SelectItem value="CS_EMERGENCY">
                          {t("obgyn.delivery.methods.csEmergency", "قيصرية طارئة")}
                        </SelectItem>
                        <SelectItem value="VBAC">
                          {t("obgyn.delivery.methods.vbac", "ولادة طبيعية بعد قيصرية (VBAC)")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2">
                    <Label className="text-slate-400">
                      {t("obgyn.delivery.placentaDelivery", "توصيل المشيمة")}
                    </Label>
                    <Select value={placentaDelivery} onValueChange={setPlacentaDelivery}>
                      <SelectTrigger className="bg-slate-900 border-slate-700 text-slate-100">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                        <SelectItem value="SPONTANEOUS">
                          {t("obgyn.delivery.placenta.spontaneous", "تلقائي")}
                        </SelectItem>
                        <SelectItem value="MANUAL">
                          {t("obgyn.delivery.placenta.manual", "يدوي")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="space-y-2">
                    <Label className="text-slate-400">
                      {t("obgyn.delivery.episiotomy", "شق العجان (Episiotomy)")}
                    </Label>
                    <Select
                      value={episiotomy ? "YES" : "NO"}
                      onValueChange={(v) => setEpisiotomy(v === "YES")}
                    >
                      <SelectTrigger className="bg-slate-900 border-slate-700 text-slate-100">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                        <SelectItem value="NO">{t("obgyn.delivery.no", "لا")}</SelectItem>
                        <SelectItem value="YES">{t("obgyn.delivery.yes", "نعم")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label className="text-slate-400">
                      {t("obgyn.delivery.perinealTear", "تمزق العجان (Perineal Tear)")}
                    </Label>
                    <Select value={perinealTear} onValueChange={setPerinealTear}>
                      <SelectTrigger className="bg-slate-900 border-slate-700 text-slate-100">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                        <SelectItem value="NONE">
                          {t("obgyn.delivery.tears.none", "لا يوجد")}
                        </SelectItem>
                        <SelectItem value="DEGREE_1">
                          {t("obgyn.delivery.tears.degree1", "درجة 1")}
                        </SelectItem>
                        <SelectItem value="DEGREE_2">
                          {t("obgyn.delivery.tears.degree2", "درجة 2")}
                        </SelectItem>
                        <SelectItem value="DEGREE_3">
                          {t("obgyn.delivery.tears.degree3", "درجة 3")}
                        </SelectItem>
                        <SelectItem value="DEGREE_4">
                          {t("obgyn.delivery.tears.degree4", "درجة 4")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label className="text-slate-400">
                      {t("obgyn.delivery.bloodLoss", "فقدان الدم (مل)")}
                    </Label>
                    <Input
                      type="number"
                      value={bloodLoss}
                      onChange={(e) =>
                        setBloodLoss(e.target.value === "" ? "" : Number(e.target.value))
                      }
                      placeholder={t("obgyn.delivery.bloodLossPlaceholder", "مثلاً 500")}
                      className="bg-slate-900 border-slate-700 text-slate-100 tabular-nums"
                    />
                  </div>
                </div>

                {/* Live PPH Alert, Preterm, Epidural & Signed Consent (OB-Wave 2 / 3B) */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap gap-4">
                      <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isPreterm}
                          onChange={(e) => setIsPreterm(e.target.checked)}
                          className="h-4 w-4 rounded border-slate-600"
                        />
                        ولادة مبكرة (Preterm — قبل الأسبوع 37)
                      </label>
                      <label className="flex items-center gap-2 text-xs text-sky-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={epiduralGiven}
                          onChange={(e) => setEpiduralGiven(e.target.checked)}
                          className="h-4 w-4 rounded border-slate-600"
                        />
                        إبرة الظهر (Epidural — تُسعّر آليًا بـ EPIDURAL_PKG)
                      </label>
                    </div>
                    {pphLiveWarning && (
                      <div className="rounded-lg px-3 py-1.5 bg-rose-950/60 border border-rose-500/60 text-rose-200 text-xs flex items-center gap-1.5 font-bold">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        تنبيه PPH: فقدان الدم ≥ {pphThreshold} مل ({isCsMethod ? "قيصرية" : "طبيعية"})
                      </div>
                    )}
                  </div>
                  {!consentFormId&&<label>في حال الطوارئ فقط، وثّق سبب تعذّر الموافقة (١٠ أحرف على الأقل). وإلا اختر موافقة الولادة الموقّعة.<Input value={exception} required minLength={10} onChange={e=>setException(e.target.value)}/></label>}
                  {signedConsents.length > 0 && (
                    <div className="space-y-1 max-w-md">
                      <Label className="text-xs text-slate-400">
                        الموافقة المستنيرة الموقّعة (ConsentForm)
                      </Label>
                      <Select
                        value={consentFormId || "none"}
                        onValueChange={(v) => setConsentFormId(v === "none" ? "" : v)}
                      >
                        <SelectTrigger className="bg-slate-900 border-slate-700 text-slate-100 h-9 text-xs">
                          <SelectValue placeholder="اختر موافقة موقّعة" />
                        </SelectTrigger>
                        <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                          <SelectItem value="none">استثناء طارئ موثّق</SelectItem>
                          {signedConsents.map((c) => (
                            <SelectItem key={c.id} value={String(c.id)}>
                              #{c.id} — {c.title} ({c.formType})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </div>

                {/* Babies Section */}
                <div className="border-t border-slate-800 pt-4">
                  <div className="flex justify-between items-center mb-4">
                    <h3 className="font-bold text-lg text-slate-100">
                      {t("obgyn.delivery.newbornsData", "بيانات المواليد")}
                    </h3>
                    <div className="flex items-center gap-2">
                      <Label className="text-slate-400">
                        {t("obgyn.delivery.babyCount", "عدد المواليد: ")}
                      </Label>
                      <Input
                        type="number"
                        min={1}
                        max={5}
                        value={babyCount}
                        onChange={(e) => handleBabyCountChange(Number(e.target.value))}
                        className="w-20 bg-slate-900 border-slate-700 text-slate-100 tabular-nums"
                      />
                    </div>
                  </div>

                  <div className="space-y-4">
                    {babies.map((baby, index) => (
                      <div
                        key={index}
                        className="bg-slate-950/50 p-4 rounded-xl border border-slate-800"
                      >
                        <h4 className="font-semibold mb-3 text-pink-400">
                          {t("obgyn.delivery.babyNumber", "مولود #")}
                          {index + 1}
                        </h4>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                          <div className="space-y-1">
                            <Label className="text-slate-400">
                              {t("obgyn.delivery.gender", "الجنس")}
                            </Label>
                            <Select
                              value={baby.gender}
                              onValueChange={(v) => updateBaby(index, "gender", v)}
                            >
                              <SelectTrigger className="bg-slate-950 border-slate-700 text-slate-100">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                                <SelectItem value="MALE">
                                  {t("obgyn.delivery.genderMale", "ذكر")}
                                </SelectItem>
                                <SelectItem value="FEMALE">
                                  {t("obgyn.delivery.genderFemale", "أنثى")}
                                </SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="space-y-1">
                            <Label className="text-slate-400">
                              {t("obgyn.delivery.weight", "الوزن (كجم)")}
                            </Label>
                            <Input
                              type="number"
                              step="0.01"
                              value={baby.weight}
                              onChange={(e) => updateBaby(index, "weight", e.target.value)}
                              className="bg-slate-950 border-slate-700 text-slate-100 tabular-nums"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-slate-400">
                              {t("obgyn.delivery.length", "الطول (سم)")}
                            </Label>
                            <Input
                              type="number"
                              step="0.1"
                              value={baby.length || ""}
                              onChange={(e) => updateBaby(index, "length", e.target.value)}
                              className="bg-slate-950 border-slate-700 text-slate-100 tabular-nums"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-slate-400">
                              {t("obgyn.delivery.headCircumference", "محيط الرأس (سم)")}
                            </Label>
                            <Input
                              type="number"
                              step="0.1"
                              value={baby.headCircumference || ""}
                              onChange={(e) =>
                                updateBaby(index, "headCircumference", e.target.value)
                              }
                              className="bg-slate-950 border-slate-700 text-slate-100 tabular-nums"
                            />
                          </div>
                          <div className="space-y-1 col-span-2 md:col-span-1">
                            <Label className="text-slate-400">
                              {t("obgyn.delivery.birthTime", "وقت الولادة")}
                            </Label>
                            <Input
                              type="datetime-local"
                              value={baby.birthTime}
                              onChange={(e) => updateBaby(index, "birthTime", e.target.value)}
                              className="bg-slate-950 border-slate-700 text-slate-100 tabular-nums"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-slate-400">
                              {t("obgyn.delivery.apgapScore1", "Apgar 1m")}
                            </Label>
                            <Input
                              type="number"
                              max={10}
                              value={baby.apgarScore1}
                              onChange={(e) => updateBaby(index, "apgarScore1", e.target.value)}
                              className="bg-slate-950 border-slate-700 text-slate-100 tabular-nums"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-slate-400">
                              {t("obgyn.delivery.apgarScore5", "Apgar 5m")}
                            </Label>
                            <Input
                              type="number"
                              max={10}
                              value={baby.apgarScore5}
                              onChange={(e) => updateBaby(index, "apgarScore5", e.target.value)}
                              className="bg-slate-950 border-slate-700 text-slate-100 tabular-nums"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-slate-400">
                              {t("obgyn.delivery.apgarScore10", "Apgar 10m")}
                            </Label>
                            <Input
                              type="number"
                              max={10}
                              value={baby.apgarScore10 || ""}
                              onChange={(e) =>
                                updateBaby(index, "apgarScore10", e.target.value)
                              }
                              className="bg-slate-950 border-slate-700 text-slate-100 tabular-nums"
                            />
                          </div>
                        </div>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3">
                          <div className="space-y-1">
                            <Label className="text-slate-400">
                              {t("obgyn.delivery.babyStatus", "حالة المولود")}
                            </Label>
                            <Select
                              value={baby.status || "ALIVE"}
                              onValueChange={(v) => updateBaby(index, "status", v)}
                            >
                              <SelectTrigger className="bg-slate-950 border-slate-700 text-slate-100">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                                <SelectItem value="ALIVE">
                                  {t("obgyn.delivery.status.alive", "حي")}
                                </SelectItem>
                                <SelectItem value="STILLBORN">
                                  {t("obgyn.delivery.status.stillborn", "ميت")}
                                </SelectItem>
                                <SelectItem value="NICU">
                                  {t("obgyn.delivery.status.nicu", "عناية مركزة (NICU)")}
                                </SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="flex items-center gap-2 pt-5">
                            <input
                              type="checkbox"
                              checked={baby.vitaminKGiven || false}
                              onChange={(e) =>
                                updateBaby(index, "vitaminKGiven", e.target.checked)
                              }
                              className="h-4 w-4 rounded border-slate-600"
                            />
                            <Label className="text-slate-300">
                              {t("obgyn.delivery.vitaminK", "فيتامين K")}
                            </Label>
                          </div>
                          <div className="flex items-center gap-2 pt-5">
                            <input
                              type="checkbox"
                              checked={baby.bcgVaccineGiven || false}
                              onChange={(e) =>
                                updateBaby(index, "bcgVaccineGiven", e.target.checked)
                              }
                              className="h-4 w-4 rounded border-slate-600"
                            />
                            <Label className="text-slate-300">
                              {t("obgyn.delivery.bcgVaccine", "تطعيم BCG")}
                            </Label>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <Label className="text-slate-400">
                    {t("obgyn.delivery.notes", "ملاحظات إضافية")}
                  </Label>
                  <Input
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder={t(
                      "obgyn.delivery.notesPlaceholder",
                      "أي مضاعفات أو ملاحظات أخرى...",
                    )}
                    className="bg-slate-900 border-slate-700 text-slate-100"
                  />
                </div>

                <div className="flex justify-end gap-3 pt-4 border-t border-slate-800">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => navigate(-1)}
                    className="text-slate-400 hover:bg-slate-800"
                  >
                    {t("obgyn.delivery.btn.cancel", "إلغاء")}
                  </Button>
                  <Button
                    type="submit"
                    disabled={loading}
                    className="px-6 bg-pink-600 hover:bg-pink-500 text-white font-bold"
                  >
                    {loading
                      ? t("obgyn.delivery.btn.saving", "جاري الحفظ...")
                      : t("obgyn.delivery.btn.save", "حفظ وتسجيل الولادة")}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
