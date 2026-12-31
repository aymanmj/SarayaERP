// client/src/components/hr/PrintablePayrollSheetModal.tsx
import { Printer, X, FileSpreadsheet } from "lucide-react";
import { formatMoney, tafqeetArabic } from "../../utils/money";

export interface PayrollSheetSlip {
  id: number;
  basicSalary: string;
  housingAllowance?: string;
  transportAllowance?: string;
  otherAllowance?: string;
  totalAllowances?: string;
  deductions: string;
  netSalary: string;
  isHold?: boolean;
  holdReason?: string | null;
  isPaid?: boolean;
  employee?: { employeeNo?: string; fullName?: string; iban?: string | null } | null;
  user?: { fullName?: string; username?: string } | null;
}

export interface PayrollSheetRun {
  id: number;
  month: number;
  year: number;
  status: string;
  totalBasic: string;
  totalAllowances: string;
  totalDeductions: string;
  totalNet: string;
  totalEmployerSocialSecurity?: string;
  slips?: PayrollSheetSlip[];
}

export function PrintablePayrollSheetModal({
  run,
  onClose,
}: {
  run: PayrollSheetRun;
  onClose: () => void;
}) {
  const slips = run.slips ?? [];
  const heldCount = slips.filter((s) => s.isHold).length;
  const words = tafqeetArabic(run.totalNet, { currency: "LYD" });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="كشف المرتبات الشهري الرسمي"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto print:static print:bg-white print:p-0"
    >
      <div className="bg-white text-slate-900 rounded-2xl shadow-2xl w-full max-w-6xl overflow-hidden print:shadow-none print:rounded-none print:max-w-none">
        <div className="flex items-center justify-between px-5 py-3 bg-slate-900 text-white print:hidden">
          <div className="text-sm font-bold flex items-center gap-2">
            <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
            معاينة وطباعة كشف المرتبات الجماعي الرسمي (A4 Landscape — Cairo RTL)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              طباعة الكشف الرسمي
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-6 space-y-5 font-sans" dir="rtl">
          <div className="flex justify-between items-start border-b-2 border-slate-900 pb-4">
            <div>
              <h2 className="text-xl font-black text-slate-900">
                كشف المرتبات والأجور الشهري الرسمي
              </h2>
              <p className="text-xs text-slate-600 mt-1">
                نظام السرايا الطبي — متوافق مع التشريع الليبي ما بعد 2025 (ضريبة الجهاد: 0.000 د.ل)
              </p>
            </div>
            <div className="text-left text-xs">
              <div className="text-base font-black font-mono" dir="ltr">
                {String(run.month).padStart(2, "0")} / {run.year}
              </div>
              <div className="text-slate-600">
                رقم المسير: #{run.id} | الحالة: {run.status}
              </div>
              {heldCount > 0 && (
                <div className="text-rose-700 font-bold mt-0.5">
                  عدد المستحقات المجمّدة تنظيميًا: {heldCount}
                </div>
              )}
            </div>
          </div>

          <table className="w-full text-[11px] border border-slate-300 border-collapse">
            <thead>
              <tr className="bg-slate-100 text-slate-800">
                <th className="border border-slate-300 px-2 py-2">م</th>
                <th className="border border-slate-300 px-2 py-2">الرقم الوظيفي</th>
                <th className="border border-slate-300 px-2 py-2 text-right">اسم الموظف</th>
                <th className="border border-slate-300 px-2 py-2">الأساسي</th>
                <th className="border border-slate-300 px-2 py-2">البدلات</th>
                <th className="border border-slate-300 px-2 py-2">الاستقطاعات</th>
                <th className="border border-slate-300 px-2 py-2">الصافي</th>
                <th className="border border-slate-300 px-2 py-2">حالة الصرف</th>
              </tr>
            </thead>
            <tbody>
              {slips.map((s, idx) => (
                <tr key={s.id} className={s.isHold ? "bg-rose-50" : ""}>
                  <td className="border border-slate-300 px-2 py-1.5 text-center">{idx + 1}</td>
                  <td className="border border-slate-300 px-2 py-1.5 text-center font-mono" dir="ltr">
                    {s.employee?.employeeNo || `USR-${s.id}`}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 font-semibold">
                    {s.employee?.fullName || s.user?.fullName || "—"}
                    {s.isHold && s.holdReason && (
                      <div className="text-[10px] text-rose-700 font-normal">
                        مجمّد: {s.holdReason}
                      </div>
                    )}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 text-left font-mono" dir="ltr">
                    {formatMoney(s.basicSalary, false)}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 text-left font-mono" dir="ltr">
                    {formatMoney(s.totalAllowances ?? s.otherAllowance ?? 0, false)}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 text-left font-mono" dir="ltr">
                    {formatMoney(s.deductions, false)}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 text-left font-mono font-bold" dir="ltr">
                    {formatMoney(s.netSalary, false)}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 text-center font-bold">
                    {s.isHold ? "مجمّد تنظيميًا" : s.isPaid ? "مصروف" : "مستحق"}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-slate-100 font-black">
                <td colSpan={3} className="border border-slate-300 px-2 py-2 text-right">
                  الإجمالي العام ({slips.length} موظف)
                </td>
                <td className="border border-slate-300 px-2 py-2 text-left font-mono" dir="ltr">
                  {formatMoney(run.totalBasic, false)}
                </td>
                <td className="border border-slate-300 px-2 py-2 text-left font-mono" dir="ltr">
                  {formatMoney(run.totalAllowances, false)}
                </td>
                <td className="border border-slate-300 px-2 py-2 text-left font-mono" dir="ltr">
                  {formatMoney(run.totalDeductions, false)}
                </td>
                <td className="border border-slate-300 px-2 py-2 text-left font-mono text-emerald-800" dir="ltr">
                  {formatMoney(run.totalNet, false)}
                </td>
                <td className="border border-slate-300 px-2 py-2 text-center">LYD</td>
              </tr>
            </tfoot>
          </table>

          <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-xs flex flex-wrap justify-between gap-2">
            <span>
              فقط وقدره: <strong>{words}</strong>
            </span>
            {Number(run.totalEmployerSocialSecurity || 0) > 0 && (
              <span>
                مساهمة المؤسسة في الضمان الاجتماعي:{" "}
                <strong className="font-mono" dir="ltr">
                  {formatMoney(run.totalEmployerSocialSecurity, false)} LYD
                </strong>
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 text-xs">
            <div className="border border-slate-300 rounded-xl p-3 space-y-6">
              <div className="font-bold text-slate-900">
                إعداد واحتساب: إدارة الموارد البشرية
              </div>
              <div className="flex justify-between text-[11px] text-slate-500 border-t border-dashed border-slate-300 pt-2">
                <span>التوقيع:</span>
                <span>التاريخ: ____ / ____ / ______</span>
              </div>
            </div>
            <div className="border border-slate-300 rounded-xl p-3 space-y-6">
              <div className="font-bold text-slate-900">
                مراجعة واعتماد: الإدارة المالية
              </div>
              <div className="flex justify-between text-[11px] text-slate-500 border-t border-dashed border-slate-300 pt-2">
                <span>التوقيع:</span>
                <span>التاريخ: ____ / ____ / ______</span>
              </div>
            </div>
            <div className="border border-slate-300 rounded-xl p-3 space-y-6">
              <div className="font-bold text-slate-900">
                المصادقة النهائية: الإدارة العامة
              </div>
              <div className="flex justify-between text-[11px] text-slate-500 border-t border-dashed border-slate-300 pt-2">
                <span>التوقيع والختم:</span>
                <span>التاريخ: ____ / ____ / ______</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
