// client/src/pages/hr/MyHrPortalPage.tsx
import { useCallback, useEffect, useState } from "react";
import { apiClient } from "../../api/apiClient";
import { toast } from "sonner";
import { formatMoney } from "../../utils/money";
import {
  BadgeCheck,
  CalendarDays,
  Clock,
  FileText,
  Printer,
  Send,
  UserCircle2,
  Wallet,
} from "lucide-react";
import { PayslipPrintModal } from "../../components/hr/PayslipPrintModal";
import {
  SarayaKpiCard,
  SarayaPageHeader,
} from "../../components/ui/SarayaPrimitives";

type TabKey = "profile" | "payslips" | "leaves" | "attendance" | "commissions";

interface MyProfileData {
  user: {
    id: number;
    fullName: string;
    username: string;
    email?: string | null;
    phone?: string | null;
    isDoctor?: boolean;
    employeeNo?: string | null;
    contractType?: string | null;
    hireDate?: string | null;
    status?: string | null;
    payBasis?: string | null;
    department?: { name?: string; nameAr?: string | null } | null;
    jobTitle?: { name?: string; nameEn?: string | null } | null;
    bankName?: string | null;
    iban?: string | null;
  };
  annualLeaveBalance: number;
  pendingLeavesCount: number;
  activeAdvances: Array<{
    id: number;
    advanceNumber: string;
    amount: string;
    monthlyDeduction: string;
    remainingAmount: string;
  }>;
}

interface MyPayslipRow {
  id: number;
  payrollRunId: number;
  month: number;
  year: number;
  status: string;
  paidAt?: string | null;
  paymentMethod?: string | null;
  basicSalary: string;
  totalAllowances: string;
  deductions: string;
  netSalary: string;
}

interface MyLeaveRow {
  id: number;
  type: string;
  startDate: string;
  endDate: string;
  daysCount: number;
  status: string;
  reason?: string | null;
}

interface MyRosterItem {
  id: number;
  date: string;
  dayType: string;
  shiftName?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  nightAllowance: string;
}

interface MyAttendanceRow {
  id: number;
  date: string;
  checkIn?: string | null;
  checkOut?: string | null;
  status: string;
  lateMinutes: number;
  overtimeMinutes: number;
}

interface MyCommissionsData {
  rules: Array<{ id: number; serviceType: string; doctorRate: string }>;
  settlements: Array<{
    id: number;
    settlementNo: string;
    periodStart: string;
    periodEnd: string;
    basisMode: string;
    status: string;
    eligibleRevenue: string;
    totalCommission: string;
    withholdingTax: string;
    netPayable: string;
  }>;
}

export default function MyHrPortalPage() {
  const [tab, setTab] = useState<TabKey>("profile");
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [loading, setLoading] = useState(false);

  const [profile, setProfile] = useState<MyProfileData | null>(null);
  const [payslips, setPayslips] = useState<MyPayslipRow[]>([]);
  const [leaves, setLeaves] = useState<MyLeaveRow[]>([]);
  const [roster, setRoster] = useState<MyRosterItem[]>([]);
  const [attendance, setAttendance] = useState<MyAttendanceRow[]>([]);
  const [commissions, setCommissions] = useState<MyCommissionsData>({
    rules: [],
    settlements: [],
  });
  const [printSlipId, setPrintSlipId] = useState<number | null>(null);

  // Leave request form
  const [leaveType, setLeaveType] = useState("ANNUAL");
  const [leaveStart, setLeaveStart] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [leaveEnd, setLeaveEnd] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [leaveReason, setLeaveReason] = useState("");
  const [submittingLeave, setSubmittingLeave] = useState(false);

  const loadCore = useCallback(async () => {
    setLoading(true);
    try {
      const [pRes, sRes, lRes, cRes] = await Promise.all([
        apiClient.get<MyProfileData>("/hr/my/profile"),
        apiClient.get<MyPayslipRow[]>("/hr/my/payslips"),
        apiClient.get<MyLeaveRow[]>("/hr/my/leaves"),
        apiClient.get<MyCommissionsData>("/hr/my/commissions"),
      ]);
      setProfile(pRes.data);
      setPayslips(Array.isArray(sRes.data) ? sRes.data : []);
      setLeaves(Array.isArray(lRes.data) ? lRes.data : []);
      setCommissions(cRes.data ?? { rules: [], settlements: [] });
    } catch {
      toast.error("تعذّر تحميل بيانات بوابة الخدمة الذاتية");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSchedule = useCallback(async (targetMonth: string) => {
    try {
      const [rRes, aRes] = await Promise.all([
        apiClient.get<{ items: MyRosterItem[] }>("/hr/my/roster", {
          params: { month: targetMonth },
        }),
        apiClient.get<{ records: MyAttendanceRow[] }>("/hr/my/attendance", {
          params: { month: targetMonth },
        }),
      ]);
      setRoster(Array.isArray(rRes.data?.items) ? rRes.data.items : []);
      setAttendance(Array.isArray(aRes.data?.records) ? aRes.data.records : []);
    } catch {
      // ignore if schedule empty
    }
  }, []);

  useEffect(() => {
    void loadCore();
  }, [loadCore]);

  useEffect(() => {
    void loadSchedule(month);
  }, [month, loadSchedule]);

  const handleSubmitLeave = async () => {
    if (!leaveStart || !leaveEnd) {
      toast.error("يرجى تحديد تاريخ بداية ونهاية الإجازة");
      return;
    }
    setSubmittingLeave(true);
    try {
      await apiClient.post("/hr/my/leaves", {
        type: leaveType,
        startDate: leaveStart,
        endDate: leaveEnd,
        reason: leaveReason.trim() || undefined,
      });
      toast.success("تم إرسال طلب الإجازة بنجاح للمراجعة والاعتماد");
      setLeaveReason("");
      await loadCore();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })
        ?.response?.data?.message;
      toast.error(msg || "تعذّر تقديم طلب الإجازة");
    } finally {
      setSubmittingLeave(false);
    }
  };

  const leaveStatusBadge = (status: string) => {
    if (status === "APPROVED")
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
    if (status === "REJECTED")
      return "bg-rose-500/15 text-rose-300 border-rose-500/30";
    return "bg-amber-500/15 text-amber-300 border-amber-500/30";
  };

  const deptName =
    profile?.user.department?.nameAr || profile?.user.department?.name || "—";

  return (
    <div className="space-y-4 text-slate-100" dir="rtl">
      <SarayaPageHeader
        title="بوابتي الذاتية (My HR)"
        subtitle="الاطلاع على رصيد الإجازات وقسائم المرتبات المعتمدة والمناوبات والحضور والعمولات الشخصية"
        icon={<UserCircle2 className="w-6 h-6" />}
      />

      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
        <SarayaKpiCard
          label="رصيد الإجازة السنوية"
          value={`${profile?.annualLeaveBalance ?? 0} يوم`}
          accent="emerald"
          icon={<CalendarDays className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="طلبات إجازة قيد المراجعة"
          value={profile?.pendingLeavesCount ?? 0}
          accent="amber"
          ltrValue
          icon={<Clock className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="قسائم مرتبات معتمدة"
          value={payslips.length}
          accent="sky"
          ltrValue
          icon={<FileText className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="سلف نشطة قيد الاسترداد"
          value={profile?.activeAdvances.length ?? 0}
          accent="indigo"
          ltrValue
          icon={<Wallet className="w-5 h-5" />}
        />
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-2">
        {(
          [
            ["profile", "ملفي ورصيدي"],
            ["payslips", "قسائم مرتباتي"],
            ["leaves", "إجازاتي"],
            ["attendance", "مناوباتي وحضوري"],
            ["commissions", "عمولاتي وتسوياتي"],
          ] as Array<[TabKey, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
              tab === key
                ? "bg-sky-600 text-white"
                : "bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading && !profile && (
        <div className="py-12 text-center text-slate-400 text-sm">
          جاري تحميل بيانات البوابة الذاتية...
        </div>
      )}

      {tab === "profile" && profile && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 space-y-3 text-sm">
            <h3 className="font-bold text-sky-300 flex items-center gap-2">
              <BadgeCheck className="w-4 h-4" />
              البيانات الوظيفية
            </h3>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <span className="text-slate-400 block">الاسم الكامل</span>
                <strong className="text-slate-100">{profile.user.fullName}</strong>
              </div>
              <div>
                <span className="text-slate-400 block">الرقم الوظيفي</span>
                <strong className="font-mono" dir="ltr">
                  {profile.user.employeeNo || `USR-${profile.user.id}`}
                </strong>
              </div>
              <div>
                <span className="text-slate-400 block">القسم</span>
                <strong>{deptName}</strong>
              </div>
              <div>
                <span className="text-slate-400 block">المسمى الوظيفي</span>
                <strong>{profile.user.jobTitle?.name || "—"}</strong>
              </div>
              <div>
                <span className="text-slate-400 block">المصرف</span>
                <strong>{profile.user.bankName || "—"}</strong>
              </div>
              <div>
                <span className="text-slate-400 block">IBAN</span>
                <strong className="font-mono text-[11px]" dir="ltr">
                  {profile.user.iban || "غير مسجّل"}
                </strong>
              </div>
            </div>
          </div>

          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 space-y-3 text-xs">
            <h3 className="text-sm font-bold text-amber-300">
              السلف النشطة
            </h3>
            {profile.activeAdvances.length === 0 ? (
              <p className="text-slate-400">لا توجد سلف نشطة حالياً.</p>
            ) : (
              <div className="space-y-2">
                {profile.activeAdvances.map((adv) => (
                  <div
                    key={adv.id}
                    className="flex justify-between items-center bg-slate-950/60 border border-slate-800 rounded-xl px-3 py-2"
                  >
                    <div>
                      <div className="font-mono font-bold text-slate-200" dir="ltr">
                        {adv.advanceNumber}
                      </div>
                      <div className="text-slate-400">
                        القسط الشهري: {formatMoney(adv.monthlyDeduction, false)} د.ل
                      </div>
                    </div>
                    <div className="text-left">
                      <span className="text-slate-400 block text-[11px]">المتبقي</span>
                      <strong className="font-mono text-amber-300" dir="ltr">
                        {formatMoney(adv.remainingAmount, false)} د.ل
                      </strong>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === "payslips" && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl overflow-hidden">
          {payslips.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-sm">
              لا توجد قسائم مرتبات معتمدة أو مصروفة متاحة للعرض بعد.
            </div>
          ) : (
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3">الشهر / السنة</th>
                  <th className="px-4 py-3">الحالة</th>
                  <th className="px-4 py-3">الأساسي</th>
                  <th className="px-4 py-3">البدلات</th>
                  <th className="px-4 py-3">الاستقطاعات</th>
                  <th className="px-4 py-3 text-emerald-400">الصافي</th>
                  <th className="px-4 py-3 text-center">طباعة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {payslips.map((s) => (
                  <tr key={s.id} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-3 font-mono font-bold" dir="ltr">
                      {String(s.month).padStart(2, "0")} / {s.year}
                    </td>
                    <td className="px-4 py-3">
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold">
                        {s.status === "CLOSED"
                          ? "مُقفل / مصروف"
                          : s.status === "PAID"
                            ? "مصروف"
                            : "معتمد"}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono" dir="ltr">
                      {formatMoney(s.basicSalary, false)}
                    </td>
                    <td className="px-4 py-3 font-mono text-sky-300" dir="ltr">
                      {formatMoney(s.totalAllowances, false)}
                    </td>
                    <td className="px-4 py-3 font-mono text-rose-300" dir="ltr">
                      {formatMoney(s.deductions, false)}
                    </td>
                    <td className="px-4 py-3 font-mono font-black text-emerald-400" dir="ltr">
                      {formatMoney(s.netSalary, false)}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => setPrintSlipId(s.id)}
                        className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        عرض وطباعة
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "leaves" && (
        <div className="space-y-4">
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 grid grid-cols-1 md:grid-cols-5 gap-3 text-xs items-end">
            <label className="space-y-1">
              <span className="text-slate-400">نوع الإجازة</span>
              <select
                value={leaveType}
                onChange={(e) => setLeaveType(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2"
              >
                <option value="ANNUAL">سنوية</option>
                <option value="SICK">مرضية</option>
                <option value="EMERGENCY">طارئة</option>
                <option value="UNPAID">بدون راتب</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">من تاريخ</span>
              <input
                type="date"
                value={leaveStart}
                onChange={(e) => setLeaveStart(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">إلى تاريخ</span>
              <input
                type="date"
                value={leaveEnd}
                onChange={(e) => setLeaveEnd(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">السبب</span>
              <input
                placeholder="سبب طلب الإجازة..."
                value={leaveReason}
                onChange={(e) => setLeaveReason(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2"
              />
            </label>
            <button
              type="button"
              onClick={handleSubmitLeave}
              disabled={submittingLeave}
              className="py-2 px-4 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <Send className="w-3.5 h-3.5" />
              تقديم طلب
            </button>
          </div>

          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl overflow-hidden">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3">النوع</th>
                  <th className="px-4 py-3">من</th>
                  <th className="px-4 py-3">إلى</th>
                  <th className="px-4 py-3">الأيام</th>
                  <th className="px-4 py-3">الحالة</th>
                  <th className="px-4 py-3">السبب</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {leaves.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-2.5 font-bold">{l.type}</td>
                    <td className="px-4 py-2.5 font-mono" dir="ltr">
                      {String(l.startDate).slice(0, 10)}
                    </td>
                    <td className="px-4 py-2.5 font-mono" dir="ltr">
                      {String(l.endDate).slice(0, 10)}
                    </td>
                    <td className="px-4 py-2.5">{l.daysCount}</td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`px-2 py-0.5 rounded-full border font-bold ${leaveStatusBadge(l.status)}`}
                      >
                        {l.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-400">
                      {l.reason || "—"}
                    </td>
                  </tr>
                ))}
                {leaves.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      لا توجد طلبات إجازة سابقة.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "attendance" && (
        <div className="space-y-4">
          <div className="flex items-center gap-3 text-xs">
            <span className="text-slate-400">الشهر:</span>
            <input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 font-mono"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="px-4 py-3 bg-slate-950/60 border-b border-slate-800 text-xs font-bold text-sky-300">
                جدول المناوبات ({month})
              </div>
              <table className="w-full text-xs text-right">
                <tbody className="divide-y divide-slate-800/60">
                  {roster.map((r) => (
                    <tr key={r.id}>
                      <td className="px-4 py-2 font-mono" dir="ltr">{r.date}</td>
                      <td className="px-4 py-2">{r.dayType}</td>
                      <td className="px-4 py-2">{r.shiftName || "—"}</td>
                      <td className="px-4 py-2 font-mono" dir="ltr">
                        {r.startTime && r.endTime ? `${r.startTime} - ${r.endTime}` : "—"}
                      </td>
                    </tr>
                  ))}
                  {roster.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-400">
                        لا توجد مناوبات مسجّلة لهذا الشهر.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="px-4 py-3 bg-slate-950/60 border-b border-slate-800 text-xs font-bold text-emerald-300">
                سجل البصمة والحضور ({month})
              </div>
              <table className="w-full text-xs text-right">
                <tbody className="divide-y divide-slate-800/60">
                  {attendance.map((a) => (
                    <tr key={a.id}>
                      <td className="px-4 py-2 font-mono" dir="ltr">{a.date}</td>
                      <td className="px-4 py-2">{a.status}</td>
                      <td className="px-4 py-2 text-amber-300">
                        تأخير: {a.lateMinutes} د
                      </td>
                      <td className="px-4 py-2 text-emerald-300">
                        إضافي: {a.overtimeMinutes} د
                      </td>
                    </tr>
                  ))}
                  {attendance.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-400">
                        لا توجد سجلات حضور لهذا الشهر.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === "commissions" && (
        <div className="space-y-4">
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
            <h3 className="text-xs font-bold text-sky-300 mb-3">
              نسب العمولات المخصّصة لك
            </h3>
            {commissions.rules.length === 0 ? (
              <p className="text-xs text-slate-400">
                لا توجد قواعد عمولة مخصّصة مسجلة (تُطبق النسب الافتراضية للمؤسسة إن وجدت).
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {commissions.rules.map((r) => (
                  <div
                    key={r.id}
                    className="px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs"
                  >
                    <span className="text-slate-300">{r.serviceType}: </span>
                    <strong className="font-mono text-emerald-400" dir="ltr">
                      {r.doctorRate}%
                    </strong>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-4 py-3 bg-slate-950/60 border-b border-slate-800 text-xs font-bold text-emerald-300">
              كشوف تسوية العمولات المعتمدة
            </div>
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3">رقم التسوية</th>
                  <th className="px-4 py-3">الفترة</th>
                  <th className="px-4 py-3">الأساس</th>
                  <th className="px-4 py-3">الحالة</th>
                  <th className="px-4 py-3">إجمالي العمولة</th>
                  <th className="px-4 py-3">الصافي</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {commissions.settlements.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-2.5 font-mono" dir="ltr">
                      {s.settlementNo}
                    </td>
                    <td className="px-4 py-2.5 font-mono" dir="ltr">
                      {String(s.periodStart).slice(0, 10)} →{" "}
                      {String(s.periodEnd).slice(0, 10)}
                    </td>
                    <td className="px-4 py-2.5">{s.basisMode}</td>
                    <td className="px-4 py-2.5">{s.status}</td>
                    <td className="px-4 py-2.5 font-mono" dir="ltr">
                      {formatMoney(s.totalCommission, false)}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-bold text-emerald-400" dir="ltr">
                      {formatMoney(s.netPayable, false)}
                    </td>
                  </tr>
                ))}
                {commissions.settlements.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      لا توجد تسويات عمولات مسجّلة حتى الآن.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {printSlipId !== null && (
        <PayslipPrintModal
          slipId={printSlipId}
          apiUrl={`/hr/my/payslips/${printSlipId}`}
          onClose={() => setPrintSlipId(null)}
        />
      )}
    </div>
  );
}
