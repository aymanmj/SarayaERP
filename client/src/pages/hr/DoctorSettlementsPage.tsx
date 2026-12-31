// client/src/pages/hr/DoctorSettlementsPage.tsx
import { useCallback, useEffect, useState } from "react";
import { apiClient } from "../../api/apiClient";
import { toast } from "sonner";
import { formatMoney } from "../../utils/money";
import {
  CheckCircle2,
  Eye,
  FilePlus2,
  RotateCcw,
  Send,
  Stethoscope,
  Wallet,
} from "lucide-react";
import { useAuthStore } from "../../stores/authStore";
import { SarayaPageHeader } from "../../components/ui/SarayaPrimitives";

interface DoctorOption {
  id: number;
  fullName: string;
}

interface PreviewLine {
  sourceKind: string;
  chargeId: number | null;
  surgeryTeamId: number | null;
  invoiceId: number | null;
  serviceType: string | null;
  description: string;
  grossAmount: string;
  eligibleAmount: string;
  commissionRate: string;
  commissionAmount: string;
}

interface PreviewResponse {
  doctorId: number;
  doctorName: string;
  basisMode: string;
  grossBilled: string;
  refundsAndAdjustments: string;
  eligibleRevenue: string;
  totalCommission: string;
  withholdingTax: string;
  netPayable: string;
  lines: PreviewLine[];
}

interface SettlementRow {
  id: number;
  settlementNo: string;
  periodStart: string;
  periodEnd: string;
  basisMode: string;
  status: string;
  totalCommission: string;
  withholdingTax: string;
  netPayable: string;
  doctor: { id: number; fullName: string };
}

export default function DoctorSettlementsPage() {
  const user = useAuthStore((s) => s.user);
  const isAdmin = Boolean(user?.roles?.includes("ADMIN"));
  const hasPerm = (p: string) =>
    isAdmin || Boolean(user?.permissions?.includes(p));
  const canPrepare =
    hasPerm("commission:manage") ||
    hasPerm("payroll:prepare") ||
    hasPerm("payroll:manage");
  const canApprove = hasPerm("payroll:approve") || hasPerm("payroll:manage");
  const canDisburse = hasPerm("payroll:disburse") || hasPerm("payroll:manage");
  const canReverse = hasPerm("payroll:reverse") || hasPerm("payroll:manage");

  const [doctors, setDoctors] = useState<DoctorOption[]>([]);
  const [settlements, setSettlements] = useState<SettlementRow[]>([]);

  const [doctorId, setDoctorId] = useState("");
  const [from, setFrom] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
  });
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [basisMode, setBasisMode] = useState<
    "BILLED_ISSUED" | "COLLECTED_CASH_ONLY" | "COLLECTED_TOTAL"
  >("BILLED_ISSUED");
  const [whtRate, setWhtRate] = useState("0");
  const [notes, setNotes] = useState("");
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [busy, setBusy] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [docRes, setRes] = await Promise.all([
        apiClient.get<DoctorOption[]>("/users/doctors-list"),
        apiClient.get<SettlementRow[]>("/doctor-settlements"),
      ]);
      setDoctors(Array.isArray(docRes.data) ? docRes.data : []);
      setSettlements(Array.isArray(setRes.data) ? setRes.data : []);
    } catch {
      toast.error("تعذّر تحميل بيانات تسويات الأطباء المتعاونين");
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handlePreview = async () => {
    if (!doctorId) {
      toast.error("يرجى اختيار الطبيب أولاً");
      return;
    }
    setBusy(true);
    try {
      const res = await apiClient.get<PreviewResponse>(
        "/doctor-settlements/preview",
        {
          params: {
            doctorId,
            from,
            to,
            basisMode,
            withholdingTaxRate: whtRate || "0",
          },
        },
      );
      setPreview(res.data);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })
        ?.response?.data?.message;
      toast.error(msg || "تعذّر احتساب معاينة التسوية");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateDraft = async () => {
    if (!doctorId) return;
    setBusy(true);
    try {
      await apiClient.post("/doctor-settlements", {
        doctorId: Number(doctorId),
        from,
        to,
        basisMode,
        withholdingTaxRate: whtRate || "0",
        notes: notes.trim() || undefined,
      });
      toast.success("تم إنشاء مسودة تسوية الطبيب بنجاح");
      setPreview(null);
      setNotes("");
      await loadData();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })
        ?.response?.data?.message;
      toast.error(msg || "تعذّر إنشاء المسودة");
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (
    url: string,
    payload: Record<string, unknown>,
    successMsg: string,
  ) => {
    try {
      await apiClient.post(url, payload);
      toast.success(successMsg);
      await loadData();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })
        ?.response?.data?.message;
      toast.error(msg || "تعذّر تنفيذ الإجراء");
    }
  };

  const statusBadge = (status: string) => {
    if (status === "PAID") return "bg-sky-500/15 text-sky-300 border-sky-500/40";
    if (status === "APPROVED")
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
    if (status === "PENDING_FINANCE_REVIEW")
      return "bg-indigo-500/15 text-indigo-300 border-indigo-500/40";
    if (status === "REVERSED")
      return "bg-rose-500/15 text-rose-300 border-rose-500/30";
    return "bg-amber-500/15 text-amber-300 border-amber-500/30";
  };

  return (
    <div className="space-y-5 text-slate-100" dir="rtl">
      <SarayaPageHeader
        title="تسويات الأطباء الزائرين والمتعاونين"
        subtitle="إعداد ومراجعة واعتماد وصرف عمولات الأطباء وفق الأوضاع الثلاثة (الفوترة / التحصيل النقدي / إجمالي التحصيل)"
        icon={<Stethoscope className="w-6 h-6" />}
      />

      {canPrepare && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 space-y-4">
          <h2 className="text-sm font-bold text-sky-300">
            معاينة وإعداد مسودة تسوية طبيب
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-6 gap-3 text-xs items-end">
            <label className="space-y-1 md:col-span-2">
              <span className="text-slate-400">الطبيب</span>
              <select
                value={doctorId}
                onChange={(e) => setDoctorId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2"
              >
                <option value="">-- اختر الطبيب --</option>
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.fullName}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">من</span>
              <input
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">إلى</span>
              <input
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">أساس الاحتساب</span>
              <select
                value={basisMode}
                onChange={(e) =>
                  setBasisMode(
                    e.target.value as
                      | "BILLED_ISSUED"
                      | "COLLECTED_CASH_ONLY"
                      | "COLLECTED_TOTAL",
                  )
                }
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2"
              >
                <option value="BILLED_ISSUED">الفواتير الصادرة</option>
                <option value="COLLECTED_CASH_ONLY">المحصّل النقدي فقط</option>
                <option value="COLLECTED_TOTAL">إجمالي المحصّل (نقدي + تأمين)</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">استقطاع ضريبي %</span>
              <input
                value={whtRate}
                onChange={(e) => setWhtRate(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 font-mono"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            <input
              placeholder="ملاحظات التسوية (اختياري)..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="flex-1 min-w-[220px] bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs"
            />
            <button
              type="button"
              onClick={handlePreview}
              disabled={busy}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              معاينة المستحقات
            </button>
            <button
              type="button"
              onClick={handleCreateDraft}
              disabled={busy || !doctorId}
              className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              إنشاء مسودة تسوية
            </button>
          </div>

          {preview && (
            <div className="border border-slate-800 rounded-xl overflow-hidden text-xs">
              <div className="grid grid-cols-2 md:grid-cols-5 gap-2 bg-slate-950 p-3 border-b border-slate-800">
                <div>
                  <span className="text-slate-400 block">إجمالي الفوترة</span>
                  <strong className="font-mono" dir="ltr">
                    {formatMoney(preview.grossBilled, false)}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-400 block">الإيراد المؤهل</span>
                  <strong className="font-mono text-sky-300" dir="ltr">
                    {formatMoney(preview.eligibleRevenue, false)}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-400 block">إجمالي العمولة</span>
                  <strong className="font-mono text-emerald-300" dir="ltr">
                    {formatMoney(preview.totalCommission, false)}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-400 block">استقطاع ضريبي</span>
                  <strong className="font-mono text-rose-300" dir="ltr">
                    {formatMoney(preview.withholdingTax, false)}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-400 block">صافي المستحق</span>
                  <strong className="font-mono text-emerald-400 font-black" dir="ltr">
                    {formatMoney(preview.netPayable, false)} د.ل
                  </strong>
                </div>
              </div>
              <table className="w-full text-right">
                <thead className="bg-slate-950/60 text-slate-400">
                  <tr>
                    <th className="px-3 py-2">البيان</th>
                    <th className="px-3 py-2">المصدر</th>
                    <th className="px-3 py-2">المؤهل</th>
                    <th className="px-3 py-2">النسبة</th>
                    <th className="px-3 py-2">العمولة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {preview.lines.map((l, idx) => (
                    <tr key={`${l.sourceKind}-${l.chargeId ?? l.surgeryTeamId ?? idx}`}>
                      <td className="px-3 py-2">{l.description}</td>
                      <td className="px-3 py-2">{l.sourceKind}</td>
                      <td className="px-3 py-2 font-mono" dir="ltr">
                        {formatMoney(l.eligibleAmount, false)}
                      </td>
                      <td className="px-3 py-2 font-mono" dir="ltr">
                        {l.commissionRate}%
                      </td>
                      <td className="px-3 py-2 font-mono text-emerald-300" dir="ltr">
                        {formatMoney(l.commissionAmount, false)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-3 bg-slate-950/60 border-b border-slate-800 text-xs font-bold text-slate-200">
          سجل تسويات الأطباء ({settlements.length})
        </div>
        <table className="w-full text-xs text-right">
          <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
            <tr>
              <th className="px-4 py-3">رقم التسوية</th>
              <th className="px-4 py-3">الطبيب</th>
              <th className="px-4 py-3">الفترة</th>
              <th className="px-4 py-3">الأساس</th>
              <th className="px-4 py-3">الصافي</th>
              <th className="px-4 py-3">الحالة</th>
              <th className="px-4 py-3">إجراءات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {settlements.map((s) => (
              <tr key={s.id} className="hover:bg-white/[0.02]">
                <td className="px-4 py-3 font-mono font-bold" dir="ltr">
                  {s.settlementNo}
                </td>
                <td className="px-4 py-3 font-bold">{s.doctor.fullName}</td>
                <td className="px-4 py-3 font-mono" dir="ltr">
                  {String(s.periodStart).slice(0, 10)} →{" "}
                  {String(s.periodEnd).slice(0, 10)}
                </td>
                <td className="px-4 py-3">{s.basisMode}</td>
                <td className="px-4 py-3 font-mono font-black text-emerald-400" dir="ltr">
                  {formatMoney(s.netPayable, false)}
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`px-2 py-0.5 rounded-full border font-bold ${statusBadge(s.status)}`}
                  >
                    {s.status}
                  </span>
                </td>
                <td className="px-4 py-3 flex flex-wrap gap-1.5">
                  {s.status === "DRAFT" && canPrepare && (
                    <button
                      type="button"
                      onClick={() =>
                        void runAction(
                          `/doctor-settlements/${s.id}/submit`,
                          {},
                          "تمت إحالة التسوية للإدارة المالية",
                        )
                      }
                      className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Send className="w-3 h-3" />
                      إحالة للمالية
                    </button>
                  )}
                  {s.status === "PENDING_FINANCE_REVIEW" && canApprove && (
                    <button
                      type="button"
                      onClick={() =>
                        void runAction(
                          `/doctor-settlements/${s.id}/approve`,
                          {},
                          "تم التصديق والاعتماد المالي لتسوية الطبيب",
                        )
                      }
                      className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      اعتماد مالي
                    </button>
                  )}
                  {s.status === "APPROVED" && canDisburse && (
                    <button
                      type="button"
                      onClick={() =>
                        void runAction(
                          `/doctor-settlements/${s.id}/disburse`,
                          { paymentMethod: "BANK" },
                          "تم تسجيل صرف تسوية الطبيب مصرفياً",
                        )
                      }
                      className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Wallet className="w-3 h-3" />
                      صرف مصرفي
                    </button>
                  )}
                  {s.status === "APPROVED" && canReverse && (
                    <button
                      type="button"
                      onClick={() => {
                        const reason = window.prompt(
                          "أدخل سبب عكس تسوية الطبيب (5 أحرف على الأقل):",
                        );
                        if (reason && reason.trim().length >= 5) {
                          void runAction(
                            `/doctor-settlements/${s.id}/reverse`,
                            { reason: reason.trim() },
                            "تم عكس التسوية وإتاحة إعادة احتساب البنود",
                          );
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/40 font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      عكس
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {settlements.length === 0 && (
              <tr>
                <td colSpan={7} className="py-10 text-center text-slate-400">
                  لا توجد كشوف تسويات أطباء مسجلة بعد.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
