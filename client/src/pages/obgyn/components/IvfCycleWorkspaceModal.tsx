import { useState } from "react";
import { apiClient } from "@/api/apiClient";
import { toast } from "sonner";
import { AlertTriangle, Dna, FlaskConical, Pill, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export interface IvfWorkspaceEmbryo {
  id: number;
  embryoNumber: number;
  day: number;
  grade?: string | null;
  gardnerGrade?: string | null;
  pgtResult?: string | null;
  biopsyDone?: boolean;
  fragmentation?: string | null;
  status: string;
  notes?: string | null;
}

export interface IvfWorkspaceMedication {
  id: number;
  medicationName: string;
  dose: string;
  route?: string | null;
  startDate: string;
  durationDays?: number | null;
}

export interface IvfWorkspaceCycle {
  id: number;
  cycleNumber: number;
  cycleType: string;
  protocol?: string | null;
  startDate?: string | null;
  stimulationDays?: number | null;
  triggerDrug?: string | null;
  triggerDate?: string | null;
  monitoringVersion?:number;
  ohssRiskLevel?: string | null;
  eggRetrievalDate?: string | null;
  eggsRetrieved?: number | null;
  eggsMatureMII?: number | null;
  eggsMI?: number | null;
  eggsGV?: number | null;
  eggsInjected?: number | null;
  eggsFertilized2PN?: number | null;
  embryosDay3?: number | null;
  embryosDay5?: number | null;
  transferDate?: string | null;
  embryosTransferred?: number | null;
  embryosFrozen?: number | null;
  endometrialThickness?: number | string | null;
  betaHCGDate?: string | null;
  betaHCGResult?: number | string | null;
  pregnancyResult: string;
  clinicalPregnancyConfirmed?: boolean;
  fetalHeartbeatCount?: number | null;
  follicleMonitoringJson?: {
    peakE2PgMl?: number;
    entries?: Array<{
      day: number;
      e2PgMl?: number;
      lhIuL?: number;
      p4NgMl?: number;
      endometrialMm?: number;
      rightMaxMm?: number;
      leftMaxMm?: number;
    }>;
  } | null;
  notes?: string | null;
  embryos: IvfWorkspaceEmbryo[];
  medications: IvfWorkspaceMedication[];
  kpis?: {
    maturationRatePct: number | null;
    fertilizationRatePct: number | null;
    blastulationRatePct: number | null;
  };
}

interface Props {
  cycle: IvfWorkspaceCycle;
  onUpdated: () => void;
  onClose: () => void;
}

const safePct = (num: number | "", den: number | "") => {
  if (num === "" || den === "" || den <= 0 || num < 0) return "—";
  return `${((num / den) * 100).toFixed(1)}%`;
};

export function IvfCycleWorkspaceModal({ cycle, onUpdated, onClose }: Props) {
  const [tab, setTab] = useState<"LAB" | "FOLLICLES" | "EMBRYOS" | "MEDS">("LAB");
  const [monitoringVersion,setVersion]=useState(cycle.monitoringVersion??0);
  const [saving, setSaving] = useState(false);

  // Daily Follicle & Hormone Monitoring (MedITEX)
  const [follicleEntries, setFollicleEntries] = useState<
    Array<{
      day: number;
      e2PgMl?: number;
      lhIuL?: number;
      p4NgMl?: number;
      endometrialMm?: number;
      rightMaxMm?: number;
      leftMaxMm?: number;
    }>
  >(() =>
    Array.isArray(cycle.follicleMonitoringJson?.entries)
      ? cycle.follicleMonitoringJson.entries
      : [],
  );
  const [folDay, setFolDay] = useState<number>(
    (cycle.follicleMonitoringJson?.entries?.length ?? 0) + 1,
  );
  const [folE2, setFolE2] = useState<number | "">("");
  const [folLh, setFolLh] = useState<number | "">("");
  const [folP4, setFolP4] = useState<number | "">("");
  const [folEndo, setFolEndo] = useState<number | "">("");
  const [folR, setFolR] = useState<number | "">("");
  const [folL, setFolL] = useState<number | "">("");

  const handleAddFollicleDay = async () => {
    const next = [
      ...follicleEntries,
      {
        day: folDay,
        ...(folE2 !== "" ? { e2PgMl: folE2 } : {}),
        ...(folLh !== "" ? { lhIuL: folLh } : {}),
        ...(folP4 !== "" ? { p4NgMl: folP4 } : {}),
        ...(folEndo !== "" ? { endometrialMm: folEndo } : {}),
        ...(folR !== "" ? { rightMaxMm: folR } : {}),
        ...(folL !== "" ? { leftMaxMm: folL } : {}),
      },
    ].sort((a, b) => a.day - b.day);
    const peakE2Val = next.reduce(
      (max, e) => (e.e2PgMl != null ? Math.max(max, e.e2PgMl) : max),
      0,
    );
    try {
      setSaving(true);
      await apiClient.patch(`/obgyn/fertility/cycles/${cycle.id}`, {
        monitoringVersion,follicleMonitoringJson: {
          entries: next,
          ...(peakE2Val > 0 ? { peakE2PgMl: peakE2Val } : {}),
        },
      });
      setVersion(v=>v+1);setFollicleEntries(next);
      setFolDay((d) => d + 2);
      setFolE2("");
      setFolLh("");
      setFolP4("");
      setFolEndo("");
      setFolR("");
      setFolL("");
      toast.success("تم حفظ قراءة الجريبات والهرمونات اليومية");
      onUpdated();
    } catch {
      toast.error("تعذر حفظ قراءة الجريبات");
    } finally {
      setSaving(false);
    }
  };

  // Tab 1: Stimulation, OPU, Fertilization & KPIs
  const [stimulationDays, setStimulationDays] = useState<number | "">(
    cycle.stimulationDays ?? "",
  );
  const [triggerDrug, setTriggerDrug] = useState(cycle.triggerDrug ?? "");
  const [eggsRetrieved, setEggsRetrieved] = useState<number | "">(
    cycle.eggsRetrieved ?? "",
  );
  const [eggsMatureMII, setEggsMatureMII] = useState<number | "">(
    cycle.eggsMatureMII ?? "",
  );
  const [eggsInjected, setEggsInjected] = useState<number | "">(
    cycle.eggsInjected ?? "",
  );
  const [eggsFertilized2PN, setEggsFertilized2PN] = useState<number | "">(
    cycle.eggsFertilized2PN ?? "",
  );
  const [embryosDay3, setEmbryosDay3] = useState<number | "">(
    cycle.embryosDay3 ?? "",
  );
  const [embryosDay5, setEmbryosDay5] = useState<number | "">(
    cycle.embryosDay5 ?? "",
  );
  const [peakE2, setPeakE2] = useState<number | "">("");

  // Tab 3: Transfer & Outcome
  const [embryosTransferred, setEmbryosTransferred] = useState<number | "">(
    cycle.embryosTransferred ?? "",
  );
  const [embryosFrozen, setEmbryosFrozen] = useState<number | "">(
    cycle.embryosFrozen ?? "",
  );
  const [endometrialThickness, setEndometrialThickness] = useState<number | "">(
    cycle.endometrialThickness != null ? Number(cycle.endometrialThickness) : "",
  );
  const [betaHCGResult, setBetaHCGResult] = useState<number | "">(
    cycle.betaHCGResult != null ? Number(cycle.betaHCGResult) : "",
  );
  const [pregnancyResult, setPregnancyResult] = useState(
    cycle.pregnancyResult || "PENDING",
  );
  const [clinicalPregnancy, setClinicalPregnancy] = useState(
    Boolean(cycle.clinicalPregnancyConfirmed),
  );
  const [fetalHeartbeatCount, setFetalHeartbeatCount] = useState<number | "">(
    cycle.fetalHeartbeatCount ?? "",
  );

  // Tab 2: Add Embryo
  const [embNumber, setEmbNumber] = useState<number>(
    (cycle.embryos?.length ?? 0) + 1,
  );
  const [embDay, setEmbDay] = useState<number>(5);
  const [gardnerGrade, setGardnerGrade] = useState("4AA");
  const [pgtResult, setPgtResult] = useState("PENDING");
  const [biopsyDone, setBiopsyDone] = useState(false);

  // Tab 3: Add Medication
  const [medName, setMedName] = useState("");
  const [medDose, setMedDose] = useState("");
  const [medRoute, setMedRoute] = useState("SC");
  const [medDuration, setMedDuration] = useState<number | "">("");

  const liveOhssHigh =
    (eggsRetrieved !== "" && eggsRetrieved >= 15) ||
    (peakE2 !== "" && peakE2 >= 3500) ||
    follicleEntries.some(e=>(e.e2PgMl??0)>=3500)||cycle.ohssRiskLevel === "HIGH";

  const handleSaveCycle = async () => {
    try {
      setSaving(true);
      await apiClient.patch(`/obgyn/fertility/cycles/${cycle.id}`, {
        stimulationDays: stimulationDays !== "" ? stimulationDays : undefined,
        triggerDrug: triggerDrug.trim() || undefined,
        eggsRetrieved: eggsRetrieved !== "" ? eggsRetrieved : undefined,
        eggsMatureMII: eggsMatureMII !== "" ? eggsMatureMII : undefined,
        eggsInjected: eggsInjected !== "" ? eggsInjected : undefined,
        eggsFertilized2PN:
          eggsFertilized2PN !== "" ? eggsFertilized2PN : undefined,
        embryosDay3: embryosDay3 !== "" ? embryosDay3 : undefined,
        embryosDay5: embryosDay5 !== "" ? embryosDay5 : undefined,
        embryosTransferred:
          embryosTransferred !== "" ? embryosTransferred : undefined,
        embryosFrozen: embryosFrozen !== "" ? embryosFrozen : undefined,
        endometrialThickness:
          endometrialThickness !== "" ? endometrialThickness : undefined,
        betaHCGResult: betaHCGResult !== "" ? betaHCGResult : undefined,
        pregnancyResult,
        clinicalPregnancyConfirmed: clinicalPregnancy,
        fetalHeartbeatCount:
          fetalHeartbeatCount !== "" ? fetalHeartbeatCount : undefined,
        ...(peakE2 !== ""
          ? {monitoringVersion, follicleMonitoringJson: { peakE2PgMl: peakE2 } }
          : {}),
      });
      if(peakE2!==""){setVersion(v=>v+1);setPeakE2("")}
      toast.success("تم حفظ بيانات دورة الحقن المجهري وحساب مؤشرات ESHRE");
      onUpdated();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر حفظ بيانات الدورة";
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleAddEmbryo = async () => {
    try {
      setSaving(true);
      await apiClient.post("/obgyn/fertility/embryos", {
        ivfCycleId: cycle.id,
        embryoNumber: embNumber,
        day: embDay,
        grade: gardnerGrade,
        gardnerGrade,
        pgtResult,
        biopsyDone,
      });
      toast.success(`تم تسجيل الجنين #${embNumber}`);
      setEmbNumber((n) => n + 1);
      onUpdated();
    } catch {
      toast.error("تعذر إضافة سجل الجنين");
    } finally {
      setSaving(false);
    }
  };

  const handleEmbryoStatus = async (embryoId: number, status: string) => {
    try {
      await apiClient.patch(`/obgyn/fertility/embryos/${embryoId}/status`, {
        status,
      });
      toast.success("تم تحديث حالة الجنين");
      onUpdated();
    } catch {
      toast.error("تعذر تحديث حالة الجنين");
    }
  };

  const handleAddMedication = async () => {
    if (!medName.trim() || !medDose.trim()) {
      toast.error("أدخل اسم الدواء والجرعة");
      return;
    }
    try {
      setSaving(true);
      await apiClient.post("/obgyn/fertility/medications", {
        ivfCycleId: cycle.id,
        medicationName: medName.trim(),
        dose: medDose.trim(),
        route: medRoute,
        startDate: new Date().toISOString(),
        durationDays: medDuration !== "" ? medDuration : undefined,
      });
      toast.success("تم إضافة الدواء للدورة");
      setMedName("");
      setMedDose("");
      setMedDuration("");
      onUpdated();
    } catch {
      toast.error("تعذر إضافة الدواء");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-label="إدارة دورة الحقن المجهري ومختبر الأجنة"
    >
      <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden text-slate-100 shadow-2xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2">
            <Dna className="w-5 h-5 text-violet-400" />
            <div>
              <h3 className="font-bold text-base">
                مساحة عمل دورة #{cycle.cycleNumber} ({cycle.cycleType})
              </h3>
              <p className="text-xs text-slate-400">
                معايير ESHRE Vienna Consensus ومراقبة OHSS وتصنيف Gardner / PGT
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap gap-2 px-5 pt-3 border-b border-slate-800 pb-3 shrink-0">
          <Button
            type="button"
            size="sm"
            onClick={() => setTab("LAB")}
            className={
              tab === "LAB"
                ? "bg-violet-600 text-white text-xs"
                : "bg-slate-800 text-slate-300 text-xs"
            }
          >
            <FlaskConical className="w-3.5 h-3.5 ml-1" />
            1. التنشيط والسحب ومؤشرات ESHRE
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => setTab("EMBRYOS")}
            className={
              tab === "EMBRYOS"
                ? "bg-violet-600 text-white text-xs"
                : "bg-slate-800 text-slate-300 text-xs"
            }
          >
            <Dna className="w-3.5 h-3.5 ml-1" />
            2. مختبر الأجنة وPGT ({cycle.embryos?.length ?? 0})
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => setTab("FOLLICLES")}
            className={
              tab === "FOLLICLES"
                ? "bg-violet-600 text-white text-xs"
                : "bg-slate-800 text-slate-300 text-xs"
            }
          >
            3. الجريبات والهرمونات ({follicleEntries.length})
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => setTab("MEDS")}
            className={
              tab === "MEDS"
                ? "bg-violet-600 text-white text-xs"
                : "bg-slate-800 text-slate-300 text-xs"
            }
          >
            <Pill className="w-3.5 h-3.5 ml-1" />
            4. الأدوية والترجيع والنتيجة
          </Button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {/* OHSS Warning Banner */}
          {liveOhssHigh && (
            <div className="rounded-xl p-3 bg-rose-950/60 border border-rose-500/60 text-rose-200 text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">
                  تنبيه فرط تنشيط المبيض (OHSS مرتفع)
                </div>
                <div>
                  يُوصى باستراتيجية التجميد الكلي (Freeze-All) وتجنّب HCG واستخدام GnRH Agonist Trigger.
                </div>
              </div>
            </div>
          )}

          {tab === "LAB" && (
            <div className="space-y-4">
              {/* Live ESHRE KPIs */}
              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="rounded-xl border border-sky-500/30 bg-sky-950/20 p-3">
                  <div className="text-xl font-bold text-sky-400">
                    {safePct(eggsMatureMII, eggsRetrieved)}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    نسبة النضج (MII / Retrieved)
                  </div>
                </div>
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3">
                  <div className="text-xl font-bold text-emerald-400">
                    {safePct(eggsFertilized2PN, eggsInjected)}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    نسبة الإخصاب (2PN / Injected)
                  </div>
                </div>
                <div className="rounded-xl border border-violet-500/30 bg-violet-950/20 p-3">
                  <div className="text-xl font-bold text-violet-400">
                    {safePct(embryosDay5, eggsFertilized2PN)}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    نسبة التكيّس (D5 / 2PN)
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">أيام التنشيط</Label>
                  <Input
                    type="number"
                    value={stimulationDays}
                    onChange={(e) =>
                      setStimulationDays(e.target.value ? Number(e.target.value) : "")
                    }
                    className="bg-slate-950 border-slate-700 text-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">إبرة التفجير (Trigger)</Label>
                  <Input
                    value={triggerDrug}
                    onChange={(e) => setTriggerDrug(e.target.value)}
                    placeholder="Ovitrelle / Decapeptyl"
                    className="bg-slate-950 border-slate-700 text-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">ذروة الإستراديول E2 (pg/mL)</Label>
                  <Input
                    type="number"
                    value={peakE2}
                    onChange={(e) =>
                      setPeakE2(e.target.value ? Number(e.target.value) : "")
                    }
                    className="bg-slate-950 border-slate-700 text-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">البويضات المسحوبة</Label>
                  <Input
                    type="number"
                    value={eggsRetrieved}
                    onChange={(e) =>
                      setEggsRetrieved(e.target.value ? Number(e.target.value) : "")
                    }
                    className="bg-slate-950 border-slate-700 text-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">الناضجة (MII)</Label>
                  <Input
                    type="number"
                    value={eggsMatureMII}
                    onChange={(e) =>
                      setEggsMatureMII(e.target.value ? Number(e.target.value) : "")
                    }
                    className="bg-slate-950 border-slate-700 text-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">المحقونة (Injected)</Label>
                  <Input
                    type="number"
                    value={eggsInjected}
                    onChange={(e) =>
                      setEggsInjected(e.target.value ? Number(e.target.value) : "")
                    }
                    className="bg-slate-950 border-slate-700 text-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">المخصّبة (2PN)</Label>
                  <Input
                    type="number"
                    value={eggsFertilized2PN}
                    onChange={(e) =>
                      setEggsFertilized2PN(
                        e.target.value ? Number(e.target.value) : "",
                      )
                    }
                    className="bg-slate-950 border-slate-700 text-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">أجنة اليوم 3 / اليوم 5</Label>
                  <div className="flex gap-1.5">
                    <Input
                      type="number"
                      placeholder="D3"
                      value={embryosDay3}
                      onChange={(e) =>
                        setEmbryosDay3(e.target.value ? Number(e.target.value) : "")
                      }
                      className="bg-slate-950 border-slate-700 text-slate-100"
                    />
                    <Input
                      type="number"
                      placeholder="D5"
                      value={embryosDay5}
                      onChange={(e) =>
                        setEmbryosDay5(e.target.value ? Number(e.target.value) : "")
                      }
                      className="bg-slate-950 border-slate-700 text-slate-100"
                    />
                  </div>
                </div>
              </div>
              <div className="flex justify-end">
                <Button
                  type="button"
                  disabled={saving}
                  onClick={handleSaveCycle}
                  className="bg-violet-600 hover:bg-violet-500 text-white"
                >
                  {saving ? "جاري الحفظ..." : "حفظ بيانات المختبر وOHSS"}
                </Button>
              </div>
            </div>
          )}

          {tab === "EMBRYOS" && (
            <div className="space-y-4">
              <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3 grid grid-cols-2 md:grid-cols-5 gap-2.5 items-end">
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">رقم الجنين</Label>
                  <Input
                    type="number"
                    min={1}
                    value={embNumber}
                    onChange={(e) => setEmbNumber(Number(e.target.value))}
                    className="bg-slate-900 border-slate-700 text-slate-100 h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">اليوم</Label>
                  <Select
                    value={String(embDay)}
                    onValueChange={(v) => setEmbDay(Number(v))}
                  >
                    <SelectTrigger className="bg-slate-900 border-slate-700 h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                      <SelectItem value="3">Day 3</SelectItem>
                      <SelectItem value="5">Day 5 (Blastocyst)</SelectItem>
                      <SelectItem value="6">Day 6</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">تصنيف Gardner</Label>
                  <Input
                    value={gardnerGrade}
                    onChange={(e) => setGardnerGrade(e.target.value)}
                    placeholder="4AA / 3AB"
                    className="bg-slate-900 border-slate-700 text-slate-100 h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">فحص PGT</Label>
                  <Select value={pgtResult} onValueChange={setPgtResult}>
                    <SelectTrigger className="bg-slate-900 border-slate-700 h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                      <SelectItem value="PENDING">لم يُجرَ / انتظار</SelectItem>
                      <SelectItem value="EUPLOID">سليم (Euploid)</SelectItem>
                      <SelectItem value="ANEUPLOID">غير سليم (Aneuploid)</SelectItem>
                      <SelectItem value="MOSAIC">فسيفسائي (Mosaic)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-[11px] flex items-center gap-1.5 text-slate-300">
                    <input
                      type="checkbox"
                      checked={biopsyDone}
                      onChange={(e) => setBiopsyDone(e.target.checked)}
                    />
                    خزعة (Biopsy)
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    disabled={saving}
                    onClick={handleAddEmbryo}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white h-8 text-xs"
                  >
                    + إضافة جنين
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                {(cycle.embryos ?? []).map((emb) => (
                  <div
                    key={emb.id}
                    className="flex flex-wrap items-center justify-between gap-2 bg-slate-950/60 border border-slate-800 rounded-xl p-3 text-xs"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-violet-300">
                        جنين #{emb.embryoNumber}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200">
                        D{emb.day}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 font-mono">
                        {emb.gardnerGrade || emb.grade || "—"}
                      </span>
                      {emb.pgtResult && emb.pgtResult !== "PENDING" && (
                        <span
                          className={`px-2 py-0.5 rounded font-bold ${
                            emb.pgtResult === "EUPLOID"
                              ? "bg-emerald-500/20 text-emerald-300"
                              : emb.pgtResult === "ANEUPLOID"
                                ? "bg-rose-500/20 text-rose-300"
                                : "bg-amber-500/20 text-amber-300"
                          }`}
                        >
                          PGT: {emb.pgtResult}
                        </span>
                      )}
                    </div>
                    <Select
                      value={emb.status}
                      onValueChange={(v) => handleEmbryoStatus(emb.id, v)}
                    >
                      <SelectTrigger className="bg-slate-900 border-slate-700 w-36 h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                        <SelectItem value="DEVELOPING">قيد التطور</SelectItem>
                        <SelectItem value="TRANSFERRED">تم الترجيع</SelectItem>
                        <SelectItem value="FROZEN">مجمّد</SelectItem>
                        <SelectItem value="THAWED">مذاب</SelectItem>
                        <SelectItem value="DISCARDED">مُتلف</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === "FOLLICLES" && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-7 gap-2 bg-slate-950/60 border border-slate-800 rounded-xl p-3 items-end">
                <div className="space-y-1">
                  <Label className="text-[11px] text-slate-400">اليوم</Label>
                  <Input type="number" min={1} value={folDay} onChange={(e) => setFolDay(Number(e.target.value) || 1)} className="bg-slate-900 border-slate-700 h-8 text-xs" />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px] text-slate-400">E2 (pg/mL)</Label>
                  <Input type="number" value={folE2} onChange={(e) => setFolE2(e.target.value ? Number(e.target.value) : "")} className="bg-slate-900 border-slate-700 h-8 text-xs" />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px] text-slate-400">LH (IU/L)</Label>
                  <Input type="number" step="0.1" value={folLh} onChange={(e) => setFolLh(e.target.value ? Number(e.target.value) : "")} className="bg-slate-900 border-slate-700 h-8 text-xs" />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px] text-slate-400">P4 (ng/mL)</Label>
                  <Input type="number" step="0.1" value={folP4} onChange={(e) => setFolP4(e.target.value ? Number(e.target.value) : "")} className="bg-slate-900 border-slate-700 h-8 text-xs" />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px] text-slate-400">البطانة (مم)</Label>
                  <Input type="number" step="0.1" value={folEndo} onChange={(e) => setFolEndo(e.target.value ? Number(e.target.value) : "")} className="bg-slate-900 border-slate-700 h-8 text-xs" />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px] text-slate-400">أكبر جريب R/L (مم)</Label>
                  <div className="flex gap-1">
                    <Input type="number" placeholder="R" value={folR} onChange={(e) => setFolR(e.target.value ? Number(e.target.value) : "")} className="bg-slate-900 border-slate-700 h-8 text-xs" />
                    <Input type="number" placeholder="L" value={folL} onChange={(e) => setFolL(e.target.value ? Number(e.target.value) : "")} className="bg-slate-900 border-slate-700 h-8 text-xs" />
                  </div>
                </div>
                <Button type="button" size="sm" disabled={saving} onClick={handleAddFollicleDay} className="bg-emerald-600 hover:bg-emerald-500 text-white h-8 text-xs">
                  + حفظ اليوم
                </Button>
              </div>

              {follicleEntries.length > 0 && (
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-3">
                  <svg viewBox="0 0 520 150" className="w-full max-w-[560px] h-auto mx-auto" role="img" aria-label="منحنى متابعة الإستراديول E2 اليومي">
                    {[0, 1500, 3000, 4500].map((v) => {
                      const y = 12 + ((4500 - v) / 4500) * 116;
                      return (
                        <g key={v}>
                          <line x1={38} y1={y} x2={504} y2={y} stroke="#1e293b" strokeWidth="1" />
                          <text x={32} y={y + 3} textAnchor="end" fill="#94a3b8" fontSize="8">{v}</text>
                        </g>
                      );
                    })}
                    <line x1={38} y1={12 + ((4500 - 3500) / 4500) * 116} x2={504} y2={12 + ((4500 - 3500) / 4500) * 116} stroke="#f43f5e" strokeDasharray="4,3" strokeWidth="1.5" />
                    <polyline
                      fill="none"
                      stroke="#a78bfa"
                      strokeWidth="2.5"
                      points={follicleEntries
                        .filter((e) => e.e2PgMl != null)
                        .map((e, idx, arr) => {
                          const x = arr.length === 1 ? 260 : 38 + (idx / (arr.length - 1)) * 466;
                          const y = 12 + ((4500 - Math.min(4500, e.e2PgMl ?? 0)) / 4500) * 116;
                          return `${x},${y}`;
                        })
                        .join(" ")}
                    />
                  </svg>
                  <table className="w-full text-[11px] border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-1 px-2 text-center">اليوم</th>
                        <th className="py-1 px-2 text-center">E2</th>
                        <th className="py-1 px-2 text-center">LH</th>
                        <th className="py-1 px-2 text-center">P4</th>
                        <th className="py-1 px-2 text-center">البطانة</th>
                        <th className="py-1 px-2 text-center">جريب R / L</th>
                      </tr>
                    </thead>
                    <tbody>
                      {follicleEntries.map((fe, idx) => (
                        <tr key={`${fe.day}-${idx}`} className="border-b border-slate-800/50">
                          <td className="py-1 px-2 text-center font-bold text-violet-300">D{fe.day}</td>
                          <td className={`py-1 px-2 text-center ${(fe.e2PgMl ?? 0) >= 3500 ? "text-rose-400 font-bold" : ""}`}>{fe.e2PgMl ?? "—"}</td>
                          <td className="py-1 px-2 text-center">{fe.lhIuL ?? "—"}</td>
                          <td className="py-1 px-2 text-center">{fe.p4NgMl ?? "—"}</td>
                          <td className="py-1 px-2 text-center">{fe.endometrialMm ? `${fe.endometrialMm} مم` : "—"}</td>
                          <td className="py-1 px-2 text-center">{fe.rightMaxMm ?? "—"} / {fe.leftMaxMm ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {tab === "MEDS" && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 bg-slate-950/60 border border-slate-800 rounded-xl p-3">
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">الأجنة المرجّعة</Label>
                  <Input
                    type="number"
                    value={embryosTransferred}
                    onChange={(e) =>
                      setEmbryosTransferred(
                        e.target.value ? Number(e.target.value) : "",
                      )
                    }
                    className="bg-slate-900 border-slate-700 h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">الأجنة المجمّدة</Label>
                  <Input
                    type="number"
                    value={embryosFrozen}
                    onChange={(e) =>
                      setEmbryosFrozen(
                        e.target.value ? Number(e.target.value) : "",
                      )
                    }
                    className="bg-slate-900 border-slate-700 h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">سماكة البطانة (مم)</Label>
                  <Input
                    type="number"
                    step="0.1"
                    value={endometrialThickness}
                    onChange={(e) =>
                      setEndometrialThickness(
                        e.target.value ? Number(e.target.value) : "",
                      )
                    }
                    className="bg-slate-900 border-slate-700 h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">نتيجة Beta-HCG</Label>
                  <Input
                    type="number"
                    step="0.1"
                    value={betaHCGResult}
                    onChange={(e) =>
                      setBetaHCGResult(
                        e.target.value ? Number(e.target.value) : "",
                      )
                    }
                    className="bg-slate-900 border-slate-700 h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">النتيجة النهائية</Label>
                  <Select value={pregnancyResult} onValueChange={setPregnancyResult}>
                    <SelectTrigger className="bg-slate-900 border-slate-700 h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                      <SelectItem value="PENDING">انتظار</SelectItem>
                      <SelectItem value="POSITIVE">إيجابي (حمل)</SelectItem>
                      <SelectItem value="NEGATIVE">سلبي</SelectItem>
                      <SelectItem value="BIOCHEMICAL">حمل كيميائي</SelectItem>
                      <SelectItem value="ECTOPIC">خارج الرحم</SelectItem>
                      <SelectItem value="MISCARRIAGE">إجهاض</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">عدد النبضات الجنينية</Label>
                  <Input
                    type="number"
                    value={fetalHeartbeatCount}
                    onChange={(e) =>
                      setFetalHeartbeatCount(
                        e.target.value ? Number(e.target.value) : "",
                      )
                    }
                    className="bg-slate-900 border-slate-700 h-9"
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="text-xs flex items-center gap-2 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={clinicalPregnancy}
                      onChange={(e) => setClinicalPregnancy(e.target.checked)}
                    />
                    تأكيد حمل سريري (سونار)
                  </label>
                </div>
                <div className="flex items-end">
                  <Button
                    type="button"
                    disabled={saving}
                    onClick={handleSaveCycle}
                    className="bg-violet-600 hover:bg-violet-500 text-white w-full h-9 text-xs"
                  >
                    حفظ النتيجة
                  </Button>
                </div>
              </div>

              <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3 grid grid-cols-2 md:grid-cols-5 gap-2.5 items-end">
                <div className="space-y-1 md:col-span-2">
                  <Label className="text-xs text-slate-400">اسم الدواء</Label>
                  <Input
                    value={medName}
                    onChange={(e) => setMedName(e.target.value)}
                    placeholder="Gonal-F / Cetrotide"
                    className="bg-slate-900 border-slate-700 h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">الجرعة</Label>
                  <Input
                    value={medDose}
                    onChange={(e) => setMedDose(e.target.value)}
                    placeholder="225 IU"
                    className="bg-slate-900 border-slate-700 h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">الطريق / المدة (أيام)</Label>
                  <div className="flex gap-1">
                    <Input
                      value={medRoute}
                      onChange={(e) => setMedRoute(e.target.value)}
                      className="bg-slate-900 border-slate-700 h-9 w-16"
                    />
                    <Input
                      type="number"
                      value={medDuration}
                      onChange={(e) =>
                        setMedDuration(e.target.value ? Number(e.target.value) : "")
                      }
                      className="bg-slate-900 border-slate-700 h-9"
                    />
                  </div>
                </div>
                <Button
                  type="button"
                  disabled={saving}
                  onClick={handleAddMedication}
                  className="bg-amber-600 hover:bg-amber-500 text-white h-9 text-xs"
                >
                  + إضافة دواء
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
