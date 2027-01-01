// client/src/pages/obgyn/DeliveryRegistrationPage.tsx

import { useEffect, useState } from "react";
import { apiClient } from "../../api/apiClient";
import { toast } from "sonner";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ArrowRight,
  Baby,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Search,
  Stethoscope,
} from "lucide-react";
import { ObstetricHistoryCard } from "./ObstetricHistoryCard";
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

export default function DeliveryRegistrationPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const encounterId = searchParams.get("encounterId");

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
      birthTime: new Date().toISOString().slice(0, 16),
      apgarScore1: "",
      apgarScore5: "",
    },
  ]);

  // Clinical Details
  const [placentaDelivery, setPlacentaDelivery] = useState("SPONTANEOUS");
  const [episiotomy, setEpisiotomy] = useState(false);
  const [perinealTear, setPerinealTear] = useState("NONE");
  const [bloodLoss, setBloodLoss] = useState<number | "">("");
  const [notes, setNotes] = useState("");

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
      const res = await apiClient.get(`/encounters/${id}`);
      setEncounter(res.data);
    } catch {
      toast.error(t("obgyn.delivery.toast.loadEncounterError", "فشل تحميل بيانات الزيارة"));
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
          birthTime: new Date().toISOString().slice(0, 16),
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
        placentaDelivery,
        episiotomy,
        perinealTear,
        bloodLoss: bloodLoss ? Number(bloodLoss) : undefined,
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

      await apiClient.post("/obgyn/deliveries", payload);
      toast.success(t("obgyn.delivery.toast.success", "تم تسجيل الولادة بنجاح"));
      navigate(`/encounters/${encounterId}`);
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

  return (
    <div className="container mx-auto p-4 md:p-6 space-y-5" dir={isRtl ? "rtl" : "ltr"}>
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

        {/* Delivery Form */}
        <div className="lg:col-span-2">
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
