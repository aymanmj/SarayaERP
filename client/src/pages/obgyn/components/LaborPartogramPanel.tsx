import { useEffect, useState } from "react";
import { apiClient } from "@/api/apiClient";
import { toast } from "sonner";
import { Activity, AlertTriangle, Plus } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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

export interface PartogramPoint {
  id?: number;
  recordedAtIso: string;
  cervicalDilationCm: number;
  fetalStation?: number | null;
  fetalHeartRate?: number | null;
  contractionsPer10Min?: number | null;
  contractionDurationSec?: number | null;
  amnioticFluid?: string | null;
  maternalBpSys?: number | null;
  maternalBpDia?: number | null;
  oxytocinMuPerMin?: number | null;
  hoursFromActiveStart: number | null;
  alertLineCm: number | null;
  actionLineCm: number | null;
  crossedAlertLine: boolean;
  crossedActionLine: boolean;
  notes?: string | null;
}

export interface PartogramAlert {
  code: string;
  severity: "CRITICAL" | "HIGH" | "MEDIUM";
  titleAr: string;
  messageAr: string;
}

export interface PartogramData {
  activePhaseStartIso: string | null;
  activePhaseStartDilationCm: number | null;
  points: PartogramPoint[];
  alerts: PartogramAlert[];
  highestSeverity: "CRITICAL" | "HIGH" | "MEDIUM" | null;
}

interface Props {
  encounterId: number;
}

const AMNIOTIC_LABELS: Record<string, string> = {
  INTACT: "سليمة (Intact)",
  CLEAR: "رائق (Clear)",
  MECONIUM_LIGHT: "عكر خفيف",
  MECONIUM_THICK: "عكر سميك (Meconium Thick)",
  BLOOD_STAINED: "مدمى",
};

export function LaborPartogramPanel({ encounterId }: Props) {
  const [data, setData] = useState<PartogramData | null>(null);
  const [loading, setLoading] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);

  const [dilation, setDilation] = useState("");
  const [station, setStation] = useState("");
  const [fhr, setFhr] = useState("");
  const [contractions, setContractions] = useState("");
  const [amnioticFluid, setAmnioticFluid] = useState("CLEAR");
  const [bpSys, setBpSys] = useState("");
  const [bpDia, setBpDia] = useState("");
  const [oxytocin, setOxytocin] = useState("");
  const [notes, setNotes] = useState("");

  const loadPartogram = async () => {
    try {
      setLoading(true);
      const res = await apiClient.get<PartogramData>(
        `/obgyn/deliveries/partogram/${encounterId}`,
      );
      setData(res.data);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (encounterId) loadPartogram();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [encounterId]);

  const handleAddEntry = async () => {
    const dilNum = Number(dilation);
    if (dilation === "" || Number.isNaN(dilNum) || dilNum < 0 || dilNum > 10) {
      toast.error("يرجى إدخال توسّع عنق الرحم بين 0 و 10 سم");
      return;
    }
    try {
      setSaving(true);
      await apiClient.post(`/obgyn/deliveries/partogram/${encounterId}`, {
        cervicalDilationCm: dilNum,
        fetalStation: station !== "" ? Number(station) : undefined,
        fetalHeartRate: fhr !== "" ? Number(fhr) : undefined,
        contractionsPer10Min:
          contractions !== "" ? Number(contractions) : undefined,
        amnioticFluid: amnioticFluid || undefined,
        maternalBpSys: bpSys !== "" ? Number(bpSys) : undefined,
        maternalBpDia: bpDia !== "" ? Number(bpDia) : undefined,
        oxytocinMuPerMin: oxytocin !== "" ? Number(oxytocin) : undefined,
        notes: notes.trim() || undefined,
      });
      toast.success("تم تسجيل قراءة مخطط المخاض");
      setDilation("");
      setStation("");
      setFhr("");
      setContractions("");
      setBpSys("");
      setBpDia("");
      setOxytocin("");
      setNotes("");
      setShowForm(false);
      await loadPartogram();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر حفظ قراءة مخطط المخاض";
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  // Build SVG coordinates for WHO Active Phase Partogram (0..12h x 0..10cm)
  const W = 560;
  const H = 200;
  const padL = 36;
  const padR = 16;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxHours = Math.max(
    12,
    ...(data?.points.map((p) => (p.hoursFromActiveStart ?? 0) + 1) ?? [12]),
  );
  const xOf = (h: number) => padL + (Math.min(h, maxHours) / maxHours) * plotW;
  const yOf = (cm: number) => padT + ((10 - Math.min(10, Math.max(0, cm))) / 10) * plotH;

  const startDil = data?.activePhaseStartDilationCm ?? 4;
  const alertHoursEnd = Math.min(maxHours, Math.max(0, 10 - startDil));
  const actionHoursStart = 4;
  const actionHoursEnd = Math.min(maxHours, actionHoursStart + Math.max(0, 10 - startDil));

  const dilationPoints = (data?.points ?? [])
    .filter((p) => p.hoursFromActiveStart !== null)
    .map((p) => `${xOf(p.hoursFromActiveStart ?? 0)},${yOf(p.cervicalDilationCm)}`)
    .join(" ");

  return (
    <Card className="bg-slate-900/60 border border-slate-800 text-slate-100">
      <CardHeader className="flex flex-row items-center justify-between pb-3">
        <CardTitle className="text-base font-bold text-sky-400 flex items-center gap-2">
          <Activity className="w-4 h-4" />
          مخطط المخاض القياسي (WHO Partogram)
        </CardTitle>
        <Button
          type="button"
          size="sm"
          onClick={() => setShowForm((v) => !v)}
          className="bg-sky-600 hover:bg-sky-500 text-white text-xs"
        >
          <Plus className="w-3.5 h-3.5 ml-1" />
          {showForm ? "إخفاء النموذج" : "إضافة قراءة مخاض"}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Live Alerts */}
        {data && data.alerts.length > 0 && (
          <div className="space-y-2">
            {data.alerts.map((alert) => (
              <div
                key={alert.code}
                className={`rounded-xl px-3 py-2 border text-xs flex items-start gap-2 ${
                  alert.severity === "CRITICAL"
                    ? "bg-rose-950/50 border-rose-500/60 text-rose-200"
                    : "bg-amber-950/40 border-amber-500/50 text-amber-200"
                }`}
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold">{alert.titleAr}</div>
                  <div>{alert.messageAr}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Quick Entry Form */}
        {showForm && (
          <div className="bg-slate-950/70 border border-slate-700 rounded-xl p-3 space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
              <div className="space-y-1">
                <Label className="text-xs text-slate-400">توسّع عنق الرحم (سم) *</Label>
                <Input
                  type="number"
                  step="0.5"
                  min={0}
                  max={10}
                  value={dilation}
                  onChange={(e) => setDilation(e.target.value)}
                  placeholder="مثال: 5"
                  className="bg-slate-900 border-slate-700 text-slate-100 h-8 text-xs"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-slate-400">نبض الجنين (FHR)</Label>
                <Input
                  type="number"
                  value={fhr}
                  onChange={(e) => setFhr(e.target.value)}
                  placeholder="110–160"
                  className="bg-slate-900 border-slate-700 text-slate-100 h-8 text-xs"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-slate-400">انقباضات / 10 د</Label>
                <Input
                  type="number"
                  min={0}
                  max={12}
                  value={contractions}
                  onChange={(e) => setContractions(e.target.value)}
                  placeholder="3–5"
                  className="bg-slate-900 border-slate-700 text-slate-100 h-8 text-xs"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-slate-400">السائل الأمنيوسي</Label>
                <Select value={amnioticFluid} onValueChange={setAmnioticFluid}>
                  <SelectTrigger className="bg-slate-900 border-slate-700 text-slate-100 h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                    {Object.entries(AMNIOTIC_LABELS).map(([k, lbl]) => (
                      <SelectItem key={k} value={k}>
                        {lbl}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-slate-400">نزول الرأس (Station)</Label>
                <Input
                  type="number"
                  min={-3}
                  max={3}
                  value={station}
                  onChange={(e) => setStation(e.target.value)}
                  placeholder="-3 .. +3"
                  className="bg-slate-900 border-slate-700 text-slate-100 h-8 text-xs"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-slate-400">ضغط الأم (انقباضي/انبساطي)</Label>
                <div className="flex gap-1">
                  <Input
                    type="number"
                    value={bpSys}
                    onChange={(e) => setBpSys(e.target.value)}
                    placeholder="120"
                    className="bg-slate-900 border-slate-700 text-slate-100 h-8 text-xs"
                  />
                  <Input
                    type="number"
                    value={bpDia}
                    onChange={(e) => setBpDia(e.target.value)}
                    placeholder="80"
                    className="bg-slate-900 border-slate-700 text-slate-100 h-8 text-xs"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-slate-400">الأوكسيتوسين (mU/min)</Label>
                <Input
                  type="number"
                  step="0.5"
                  value={oxytocin}
                  onChange={(e) => setOxytocin(e.target.value)}
                  className="bg-slate-900 border-slate-700 text-slate-100 h-8 text-xs"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-slate-400">ملاحظة سريرية</Label>
                <Input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="bg-slate-900 border-slate-700 text-slate-100 h-8 text-xs"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                disabled={saving}
                onClick={handleAddEntry}
                className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs"
              >
                {saving ? "جاري الحفظ..." : "حفظ القراءة"}
              </Button>
            </div>
          </div>
        )}

        {/* SVG Chart */}
        {loading ? (
          <div className="text-center text-xs text-slate-400 py-4">
            جاري تحميل مخطط المخاض...
          </div>
        ) : !data || data.points.length === 0 ? (
          <div className="text-center text-xs text-slate-500 py-4 border border-dashed border-slate-700 rounded-xl">
            لا توجد قراءات مخاض مسجّلة بعد — اضغط «إضافة قراءة مخاض» لبدء تتبع خط التنبيه والإجراء.
          </div>
        ) : (
          <div className="space-y-3">
            <div className="bg-slate-950 rounded-xl border border-slate-800 p-2 overflow-x-auto">
              <svg
                viewBox={`0 0 ${W} ${H}`}
                className="w-full max-w-[620px] h-auto mx-auto"
                role="img"
                aria-label="منحنى توسّع عنق الرحم وخطّي التنبيه والإجراء لمنظمة الصحة العالمية"
              >
                {/* Horizontal grid 0..10 cm */}
                {[0, 2, 4, 6, 8, 10].map((cm) => (
                  <g key={cm}>
                    <line
                      x1={padL}
                      y1={yOf(cm)}
                      x2={W - padR}
                      y2={yOf(cm)}
                      stroke="#1e293b"
                      strokeWidth="1"
                    />
                    <text
                      x={padL - 6}
                      y={yOf(cm) + 3}
                      textAnchor="end"
                      fill="#94a3b8"
                      fontSize="9"
                    >
                      {cm}
                    </text>
                  </g>
                ))}
                {/* Vertical hour grid */}
                {Array.from({ length: Math.min(13, maxHours + 1) }, (_, i) => i).map(
                  (hr) => (
                    <g key={hr}>
                      <line
                        x1={xOf(hr)}
                        y1={padT}
                        x2={xOf(hr)}
                        y2={H - padB}
                        stroke="#1e293b"
                        strokeWidth="1"
                      />
                      <text
                        x={xOf(hr)}
                        y={H - 8}
                        textAnchor="middle"
                        fill="#94a3b8"
                        fontSize="9"
                      >
                        {hr}h
                      </text>
                    </g>
                  ),
                )}
                {/* WHO Alert Line (amber dashed) */}
                {data.activePhaseStartIso && (
                  <line
                    x1={xOf(0)}
                    y1={yOf(startDil)}
                    x2={xOf(alertHoursEnd)}
                    y2={yOf(Math.min(10, startDil + alertHoursEnd))}
                    stroke="#f59e0b"
                    strokeWidth="2"
                    strokeDasharray="5,4"
                  />
                )}
                {/* WHO Action Line (red dashed) */}
                {data.activePhaseStartIso && actionHoursEnd > actionHoursStart && (
                  <line
                    x1={xOf(actionHoursStart)}
                    y1={yOf(startDil)}
                    x2={xOf(actionHoursEnd)}
                    y2={yOf(
                      Math.min(
                        10,
                        startDil + (actionHoursEnd - actionHoursStart),
                      ),
                    )}
                    stroke="#f43f5e"
                    strokeWidth="2"
                    strokeDasharray="5,4"
                  />
                )}
                {/* Measured Dilation Polyline */}
                {dilationPoints && (
                  <polyline
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="2.5"
                    points={dilationPoints}
                  />
                )}
                {/* Plotted Points */}
                {data.points
                  .filter((p) => p.hoursFromActiveStart !== null)
                  .map((p, idx) => (
                    <circle
                      key={p.id ?? idx}
                      cx={xOf(p.hoursFromActiveStart ?? 0)}
                      cy={yOf(p.cervicalDilationCm)}
                      r="4.5"
                      fill={
                        p.crossedActionLine
                          ? "#f43f5e"
                          : p.crossedAlertLine
                            ? "#f59e0b"
                            : "#38bdf8"
                      }
                      stroke="#0f172a"
                      strokeWidth="1.5"
                    />
                  ))}
              </svg>
              <div className="flex flex-wrap items-center justify-center gap-4 text-[10px] text-slate-400 mt-1">
                <span className="flex items-center gap-1">
                  <span className="inline-block w-3 h-0.5 bg-sky-400" /> توسّع عنق الرحم
                </span>
                <span className="flex items-center gap-1">
                  <span className="inline-block w-3 h-0.5 border-t-2 border-dashed border-amber-400" /> خط التنبيه (WHO Alert)
                </span>
                <span className="flex items-center gap-1">
                  <span className="inline-block w-3 h-0.5 border-t-2 border-dashed border-rose-400" /> خط الإجراء (WHO Action)
                </span>
              </div>
            </div>

            {/* Compact Readings Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-1.5 px-2 text-right">الوقت</th>
                    <th className="py-1.5 px-2 text-center">التوسّع</th>
                    <th className="py-1.5 px-2 text-center">FHR</th>
                    <th className="py-1.5 px-2 text-center">انقباضات/10د</th>
                    <th className="py-1.5 px-2 text-center">السائل</th>
                    <th className="py-1.5 px-2 text-center">الضغط</th>
                    <th className="py-1.5 px-2 text-center">الحالة</th>
                  </tr>
                </thead>
                <tbody>
                  {data.points.map((pt, idx) => (
                    <tr
                      key={pt.id ?? idx}
                      className="border-b border-slate-800/60 hover:bg-slate-800/30"
                    >
                      <td className="py-1.5 px-2">
                        {new Date(pt.recordedAtIso).toLocaleTimeString("ar-LY", {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>
                      <td className="py-1.5 px-2 text-center font-bold text-sky-300">
                        {pt.cervicalDilationCm} سم
                      </td>
                      <td className="py-1.5 px-2 text-center">
                        {pt.fetalHeartRate ?? "—"}
                      </td>
                      <td className="py-1.5 px-2 text-center">
                        {pt.contractionsPer10Min ?? "—"}
                      </td>
                      <td className="py-1.5 px-2 text-center">
                        {pt.amnioticFluid
                          ? AMNIOTIC_LABELS[pt.amnioticFluid] || pt.amnioticFluid
                          : "—"}
                      </td>
                      <td className="py-1.5 px-2 text-center" dir="ltr">
                        {pt.maternalBpSys && pt.maternalBpDia
                          ? `${pt.maternalBpSys}/${pt.maternalBpDia}`
                          : "—"}
                      </td>
                      <td className="py-1.5 px-2 text-center">
                        {pt.crossedActionLine ? (
                          <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 font-bold">
                            إجراء!
                          </span>
                        ) : pt.crossedAlertLine ? (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold">
                            تنبيه
                          </span>
                        ) : (
                          <span className="text-emerald-400">طبيعي</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
