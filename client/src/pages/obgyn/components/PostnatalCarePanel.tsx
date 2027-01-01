import { useEffect, useState } from "react";
import { apiClient } from "@/api/apiClient";
import { toast } from "sonner";
import { AlertTriangle, HeartPulse, Plus, X } from "lucide-react";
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

export interface PostnatalAlert {
  code: string;
  severity: "CRITICAL" | "HIGH" | "MEDIUM";
  titleAr: string;
  messageAr: string;
}

export interface PostnatalVisitRow {
  id: number;
  visitDate: string;
  daysPostpartum: number;
  bloodPressureSys?: number | null;
  bloodPressureDia?: number | null;
  temperatureC?: number | string | null;
  pulse?: number | null;
  uterineInvolution?: string | null;
  lochiaStatus?: string | null;
  incisionStatus?: string | null;
  breastfeedingStatus?: string | null;
  edinburghDepressionScore?: number | null;
  hemorrhageAlert: boolean;
  sepsisAlert: boolean;
  cdssAlertsJson?: PostnatalAlert[] | null;
  notes?: string | null;
  recordedBy?: { fullName?: string | null } | null;
}

interface Props {
  deliveryId: number;
  motherName?: string;
  onClose: () => void;
}

const INVOLUTION_LABELS: Record<string, string> = {
  FIRM: "متقلص وصلب (طبيعي)",
  SOFT: "لين نسبيًا",
  BOGGY: "مرتخي (خطر نزيف!)",
};

const LOCHIA_LABELS: Record<string, string> = {
  NORMAL_RUBRA: "طبيعي (Rubra)",
  NORMAL_SEROSA: "طبيعي (Serosa)",
  NORMAL_ALBA: "طبيعي (Alba)",
  HEAVY_CLOTS: "غزير مع جلطات!",
  FOUL_SMELLING: "ذو رائحة كريهة (إنتان!)",
};

const INCISION_LABELS: Record<string, string> = {
  NONE: "لا يوجد جرح",
  CLEAN: "نظيف ويلتئم",
  REDNESS: "احمرار خفيف",
  DISCHARGE: "إفرازات التهابية!",
  DEHISCENCE: "انفتاح الجرح!",
};

const BREASTFEEDING_LABELS: Record<string, string> = {
  EXCLUSIVE: "رضاعة طبيعية خالصة",
  MIXED: "مختلطة",
  FORMULA: "صناعية",
  DIFFICULTY: "صعوبات إرضاع",
};

export function PostnatalCarePanel({ deliveryId, motherName, onClose }: Props) {
  const [visits, setVisits] = useState<PostnatalVisitRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [showForm, setShowForm] = useState(true);
  const [saving, setSaving] = useState(false);

  const [bpSys, setBpSys] = useState("");
  const [bpDia, setBpDia] = useState("");
  const [tempC, setTempC] = useState("");
  const [pulse, setPulse] = useState("");
  const [involution, setInvolution] = useState("FIRM");
  const [lochia, setLochia] = useState("NORMAL_RUBRA");
  const [incision, setIncision] = useState("CLEAN");
  const [breastfeeding, setBreastfeeding] = useState("EXCLUSIVE");
  const [epds, setEpds] = useState("");
  const [notes, setNotes] = useState("");

  const loadVisits = async () => {
    try {
      setLoading(true);
      const res = await apiClient.get<PostnatalVisitRow[]>(
        `/obgyn/deliveries/${deliveryId}/postnatal`,
      );
      setVisits(Array.isArray(res.data) ? res.data : []);
    } catch {
      toast.error("تعذر تحميل زيارات النفاس");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadVisits();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deliveryId]);

  const handleSave = async () => {
    try {
      setSaving(true);
      const res = await apiClient.post(
        `/obgyn/deliveries/${deliveryId}/postnatal`,
        {
          bloodPressureSys: bpSys !== "" ? Number(bpSys) : undefined,
          bloodPressureDia: bpDia !== "" ? Number(bpDia) : undefined,
          temperatureC: tempC !== "" ? Number(tempC) : undefined,
          pulse: pulse !== "" ? Number(pulse) : undefined,
          uterineInvolution: involution,
          lochiaStatus: lochia,
          incisionStatus: incision,
          breastfeedingStatus: breastfeeding,
          edinburghDepressionScore: epds !== "" ? Number(epds) : undefined,
          notes: notes.trim() || undefined,
        },
      );
      const alertsCount =
        (res.data?.cdssEvaluation?.alerts as unknown[] | undefined)?.length ?? 0;
      if (alertsCount > 0) {
        toast.warning(`تم حفظ الزيارة مع رصد ${alertsCount} تنبيه سريري!`);
      } else {
        toast.success("تم حفظ زيارة متابعة النفاس بنجاح");
      }
      setBpSys("");
      setBpDia("");
      setTempC("");
      setPulse("");
      setEpds("");
      setNotes("");
      setShowForm(false);
      await loadVisits();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر حفظ زيارة النفاس";
      toast.error(msg);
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
      aria-label="متابعة النفاس (PNC)"
    >
      <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden text-slate-100 shadow-2xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2">
            <HeartPulse className="w-5 h-5 text-pink-400" />
            <div>
              <h3 className="font-bold text-base">
                متابعة النفاس (Postnatal Care — PNC)
              </h3>
              <p className="text-xs text-slate-400">
                ملف الولادة #{deliveryId}
                {motherName ? ` — ${motherName}` : ""}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => setShowForm((v) => !v)}
              className="bg-pink-600 hover:bg-pink-500 text-white text-xs"
            >
              <Plus className="w-3.5 h-3.5 ml-1" />
              {showForm ? "إخفاء النموذج" : "زيارة جديدة"}
            </Button>
            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {showForm && (
            <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 space-y-3">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">الضغط الانقباضي</Label>
                  <Input
                    type="number"
                    value={bpSys}
                    onChange={(e) => setBpSys(e.target.value)}
                    placeholder="120"
                    className="bg-slate-900 border-slate-700 text-slate-100 h-9 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">الضغط الانبساطي</Label>
                  <Input
                    type="number"
                    value={bpDia}
                    onChange={(e) => setBpDia(e.target.value)}
                    placeholder="80"
                    className="bg-slate-900 border-slate-700 text-slate-100 h-9 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">الحرارة (°م)</Label>
                  <Input
                    type="number"
                    step="0.1"
                    value={tempC}
                    onChange={(e) => setTempC(e.target.value)}
                    placeholder="37.0"
                    className="bg-slate-900 border-slate-700 text-slate-100 h-9 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">النبض (bpm)</Label>
                  <Input
                    type="number"
                    value={pulse}
                    onChange={(e) => setPulse(e.target.value)}
                    placeholder="80"
                    className="bg-slate-900 border-slate-700 text-slate-100 h-9 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">تقلص الرحم</Label>
                  <Select value={involution} onValueChange={setInvolution}>
                    <SelectTrigger className="bg-slate-900 border-slate-700 text-slate-100 h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                      {Object.entries(INVOLUTION_LABELS).map(([k, lbl]) => (
                        <SelectItem key={k} value={k}>
                          {lbl}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">إفرازات النفاس (Lochia)</Label>
                  <Select value={lochia} onValueChange={setLochia}>
                    <SelectTrigger className="bg-slate-900 border-slate-700 text-slate-100 h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                      {Object.entries(LOCHIA_LABELS).map(([k, lbl]) => (
                        <SelectItem key={k} value={k}>
                          {lbl}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">حالة الجرح / العجان</Label>
                  <Select value={incision} onValueChange={setIncision}>
                    <SelectTrigger className="bg-slate-900 border-slate-700 text-slate-100 h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                      {Object.entries(INCISION_LABELS).map(([k, lbl]) => (
                        <SelectItem key={k} value={k}>
                          {lbl}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">مقياس إدنبرة (EPDS 0–30)</Label>
                  <Input
                    type="number"
                    min={0}
                    max={30}
                    value={epds}
                    onChange={(e) => setEpds(e.target.value)}
                    placeholder="≥ 13 خطر اكتئاب"
                    className="bg-slate-900 border-slate-700 text-slate-100 h-9 text-xs"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">الرضاعة</Label>
                  <Select value={breastfeeding} onValueChange={setBreastfeeding}>
                    <SelectTrigger className="bg-slate-900 border-slate-700 text-slate-100 h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                      {Object.entries(BREASTFEEDING_LABELS).map(([k, lbl]) => (
                        <SelectItem key={k} value={k}>
                          {lbl}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">ملاحظات سريرية</Label>
                  <Input
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="bg-slate-900 border-slate-700 text-slate-100 h-9 text-xs"
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <Button
                  type="button"
                  disabled={saving}
                  onClick={handleSave}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
                >
                  {saving ? "جاري الحفظ..." : "حفظ زيارة النفاس"}
                </Button>
              </div>
            </div>
          )}

          {loading ? (
            <div className="text-center text-xs text-slate-400 py-6">
              جاري التحميل...
            </div>
          ) : visits.length === 0 ? (
            <div className="text-center text-xs text-slate-500 py-6 border border-dashed border-slate-800 rounded-xl">
              لا توجد زيارات نفاس مسجّلة بعد.
            </div>
          ) : (
            <div className="space-y-3">
              {visits.map((v) => {
                const alerts = Array.isArray(v.cdssAlertsJson)
                  ? v.cdssAlertsJson
                  : [];
                return (
                  <div
                    key={v.id}
                    className="bg-slate-950/60 border border-slate-800 rounded-xl p-3.5 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="font-bold text-slate-200">
                        اليوم {v.daysPostpartum} بعد الولادة —{" "}
                        {new Date(v.visitDate).toLocaleDateString("ar-LY")}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {v.hemorrhageAlert && (
                          <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 font-bold text-[10px]">
                            إنذار نزيف ثانوي!
                          </span>
                        )}
                        {v.sepsisAlert && (
                          <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 font-bold text-[10px]">
                            اشتباه إنتان نفاسي!
                          </span>
                        )}
                        {v.edinburghDepressionScore != null && (
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              v.edinburghDepressionScore >= 13
                                ? "bg-amber-500/20 text-amber-300"
                                : "bg-slate-800 text-slate-300"
                            }`}
                          >
                            EPDS: {v.edinburghDepressionScore}/30
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px] text-slate-300">
                      <div>
                        الضغط:{" "}
                        <span dir="ltr">
                          {v.bloodPressureSys ?? "—"}/{v.bloodPressureDia ?? "—"}
                        </span>
                      </div>
                      <div>الحرارة: {v.temperatureC ?? "—"}°م</div>
                      <div>
                        الرحم:{" "}
                        {v.uterineInvolution
                          ? INVOLUTION_LABELS[v.uterineInvolution] ||
                            v.uterineInvolution
                          : "—"}
                      </div>
                      <div>
                        الإفرازات:{" "}
                        {v.lochiaStatus
                          ? LOCHIA_LABELS[v.lochiaStatus] || v.lochiaStatus
                          : "—"}
                      </div>
                    </div>
                    {alerts.length > 0 && (
                      <div className="space-y-1 pt-1">
                        {alerts.map((a, idx) => (
                          <div
                            key={`${a.code}-${idx}`}
                            className="flex items-start gap-1.5 text-[11px] text-rose-300"
                          >
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span>
                              <strong>{a.titleAr}:</strong> {a.messageAr}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    {v.notes && (
                      <div className="text-[11px] text-slate-400 italic">
                        {v.notes}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
