// client/src/components/hr/PayslipPrintModal.tsx
import { useEffect, useState } from "react";
import { apiClient } from "../../api/apiClient";
import { formatMoney, tafqeetArabic } from "../../utils/money";
import { Printer, X, ShieldCheck } from "lucide-react";

interface SlipDetail {
  id: number;
  payrollRunId: number;
  basicSalary: string;
  housingAllowance: string;
  transportAllowance: string;
  otherAllowance: string;
  nightShiftAllowance?: string;
  onCallAllowance?: string;
  overtimePay?: string;
  commissionAmount?: string;
  deductions: string;
  netSalary: string;
  payBasis: string;
  workedHours?: string;
  workedShiftsCount?: number;
  nightShiftsCount?: number;
  onCallDaysCount?: number;
  prorationFactor?: string;
  employeeSocialSecurity?: string;
  employerSocialSecurity?: string;
  solidarityDeduction?: string;
  familyExemptionAmount?: string;
  taxableIncome?: string;
  taxDeduction?: string;
  advanceDeduction?: string;
  recurringDeduction?: string;
  unpaidLeaveDeduction?: string;
  totalAllowances?: string;
  jihadTax?: string;
  statutoryBreakdownJson?: {
    legalFramework?: string;
    jihadTaxStatus?: string;
    jihadTax?: string;
    employeeSocialSecurityRate?: string;
    employerSocialSecurityRate?: string;
    solidarityRate?: string;
  } | null;
  payrollRun: {
    id: number;
    month: number;
    year: number;
    status: string;
    hospital?: { name?: string; address?: string | null; phone?: string | null };
  };
  user?: {
    fullName: string;
    username: string;
    department?: { name?: string; nameAr?: string | null } | null;
  } | null;
  employee?: {
    employeeNo?: string;
    fullName: string;
    nationalId?: string | null;
    currency?: string;
    bankName?: string | null;
    bankAccountNo?: string | null;
    iban?: string | null;
    maritalStatus?: string | null;
    dependentsCount?: number;
    socialInsuranceNo?: string | null;
    department?: { name?: string; nameAr?: string | null } | null;
    jobTitle?: { name?: string; nameEn?: string | null } | null;
  } | null;
}

export function PayslipPrintModal({
  runId,
  slipId,
  apiUrl,
  onClose,
}: {
  runId?: number;
  slipId: number;
  apiUrl?: string;
  onClose: () => void;
}) {
  const [slip, setSlip] = useState<SlipDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const endpoint = apiUrl ?? `/payroll/${runId}/slips/${slipId}`;
    apiClient
      .get<SlipDetail>(endpoint)
      .then((res) => {
        if (active) setSlip(res.data);
      })
      .catch(() => {
        if (active) setError("تعذّر تحميل بيانات قسيمة المرتب.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiUrl, runId, slipId]);

  const currency = slip?.employee?.currency || "LYD";
  const displayName = slip?.employee?.fullName || slip?.user?.fullName || "—";
  const deptName =
    slip?.employee?.department?.nameAr ||
    slip?.employee?.department?.name ||
    slip?.user?.department?.nameAr ||
    slip?.user?.department?.name ||
    "—";
  const jobTitle =
    slip?.employee?.jobTitle?.name || slip?.employee?.jobTitle?.nameEn || "—";

  const words = slip ? tafqeetArabic(slip.netSalary, { currency }) : "";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="قسيمة راتب موظف"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto print:static print:bg-white print:p-0"
    >
      <div className="bg-white text-slate-900 rounded-2xl shadow-2xl w-full max-w-3xl overflow-hidden print:shadow-none print:rounded-none print:max-w-none">
        <div className="flex items-center justify-between px-5 py-3 bg-slate-900 text-white print:hidden">
          <div className="text-sm font-bold flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            معاينة وطباعة قسيمة المرتب (A4 / A5 — Cairo RTL)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              disabled={!slip}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Printer className="w-3.5 h-3.5" />
              طباعة القسيمة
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
          {loading && (
            <div className="py-12 text-center text-slate-500 text-sm">
              جاري تحميل قسيمة المرتب...
            </div>
          )}
          {error && (
            <div className="py-8 text-center text-rose-600 text-sm font-semibold">
              {error}
            </div>
          )}
          {slip && (
            <>
              <div className="flex items-start justify-between border-b-2 border-slate-900 pb-4">
                <div>
                  <h2 className="text-xl font-extrabold text-slate-900">
                    {slip.payrollRun.hospital?.name || "نظام السرايا الطبي"}
                  </h2>
                  <p className="text-xs text-slate-600 mt-1">
                    قسيمة راتب شهرية رسمية
                  </p>
                </div>
                <div className="text-left">
                  <div className="text-sm font-extrabold text-slate-900 font-mono" dir="ltr">
                    {String(slip.payrollRun.month).padStart(2, "0")} / {slip.payrollRun.year}
                  </div>
                  <div className="text-[11px] text-slate-600">
                    مرجع القسيمة: #{slip.payrollRunId}-{slip.id}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs">
                <div>
                  <span className="text-slate-500 block">اسم الموظف</span>
                  <strong className="text-slate-900">{displayName}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">الرقم الوظيفي</span>
                  <strong className="font-mono" dir="ltr">
                    {slip.employee?.employeeNo || `USR-${slip.id}`}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block">القسم / الإدارة</span>
                  <strong>{deptName}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">المسمى الوظيفي</span>
                  <strong>{jobTitle}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">المصرف / IBAN</span>
                  <strong className="font-mono text-[11px]" dir="ltr">
                    {slip.employee?.iban || slip.employee?.bankAccountNo || "نقدي / غير مسجّل"}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block">نظام الأجر / التناسب</span>
                  <strong>
                    {slip.payBasis} ({slip.prorationFactor ?? "1.000000"})
                  </strong>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="bg-emerald-50 text-emerald-900 font-bold text-xs px-3 py-2 border-b border-emerald-200">
                    المستحقات والبدلات
                  </div>
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-100">
                      <tr>
                        <td className="px-3 py-1.5">المرتب الأساسي</td>
                        <td className="px-3 py-1.5 text-left font-mono" dir="ltr">
                          {formatMoney(slip.basicSalary, false)}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5">بدل السكن</td>
                        <td className="px-3 py-1.5 text-left font-mono" dir="ltr">
                          {formatMoney(slip.housingAllowance, false)}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5">بدل المواصلات</td>
                        <td className="px-3 py-1.5 text-left font-mono" dir="ltr">
                          {formatMoney(slip.transportAllowance, false)}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5">
                          بدل السهر ({slip.nightShiftsCount ?? 0} مناوبة)
                        </td>
                        <td className="px-3 py-1.5 text-left font-mono" dir="ltr">
                          {formatMoney(slip.nightShiftAllowance ?? 0, false)}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5">
                          بدل الاستدعاء الطبي ({slip.onCallDaysCount ?? 0} يوم)
                        </td>
                        <td className="px-3 py-1.5 text-left font-mono" dir="ltr">
                          {formatMoney(slip.onCallAllowance ?? 0, false)}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5">العمل الإضافي</td>
                        <td className="px-3 py-1.5 text-left font-mono" dir="ltr">
                          {formatMoney(slip.overtimePay ?? 0, false)}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5">عمولات الأطباء والعمليات</td>
                        <td className="px-3 py-1.5 text-left font-mono" dir="ltr">
                          {formatMoney(slip.commissionAmount ?? 0, false)}
                        </td>
                      </tr>
                      <tr className="bg-slate-50 font-bold">
                        <td className="px-3 py-2">إجمالي البدلات والإضافات</td>
                        <td className="px-3 py-2 text-left font-mono" dir="ltr">
                          {formatMoney(slip.totalAllowances ?? slip.otherAllowance, false)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="bg-rose-50 text-rose-900 font-bold text-xs px-3 py-2 border-b border-rose-200">
                    الاستقطاعات والخصومات
                  </div>
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-100">
                      <tr>
                        <td className="px-3 py-1.5">حصة الموظف في الضمان الاجتماعي</td>
                        <td className="px-3 py-1.5 text-left font-mono" dir="ltr">
                          {formatMoney(slip.employeeSocialSecurity ?? 0, false)}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5">صندوق التضامن الاجتماعي</td>
                        <td className="px-3 py-1.5 text-left font-mono" dir="ltr">
                          {formatMoney(slip.solidarityDeduction ?? 0, false)}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5">
                          ضريبة المرتبات (إعفاء عائلي: {formatMoney(slip.familyExemptionAmount ?? 0, false)})
                        </td>
                        <td className="px-3 py-1.5 text-left font-mono" dir="ltr">
                          {formatMoney(slip.taxDeduction ?? 0, false)}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5 text-emerald-700">
                          ضريبة الجهاد (ملغاة بحكم 5/64ق 2025)
                        </td>
                        <td className="px-3 py-1.5 text-left font-mono text-emerald-700" dir="ltr">
                          0.000
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5">أقساط السلف والقروض</td>
                        <td className="px-3 py-1.5 text-left font-mono" dir="ltr">
                          {formatMoney(slip.advanceDeduction ?? 0, false)}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5">إجازة بدون راتب</td>
                        <td className="px-3 py-1.5 text-left font-mono" dir="ltr">
                          {formatMoney(slip.unpaidLeaveDeduction ?? 0, false)}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-1.5">استقطاعات وغياب وتأخير أخرى</td>
                        <td className="px-3 py-1.5 text-left font-mono" dir="ltr">
                          {formatMoney(slip.recurringDeduction ?? 0, false)}
                        </td>
                      </tr>
                      <tr className="bg-slate-50 font-bold">
                        <td className="px-3 py-2">إجمالي الاستقطاعات</td>
                        <td className="px-3 py-2 text-left font-mono text-rose-700" dir="ltr">
                          {formatMoney(slip.deductions, false)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="bg-emerald-50 border-2 border-emerald-600 rounded-xl p-4 flex flex-col md:flex-row justify-between items-start md:items-center gap-2">
                <div>
                  <div className="text-xs font-bold text-emerald-900">
                    صافي المرتب المستحق للصرف
                  </div>
                  {words && (
                    <div className="text-xs text-emerald-800 mt-1">
                      فقط وقدره: <strong>{words}</strong>
                    </div>
                  )}
                </div>
                <div className="text-2xl font-black text-emerald-900 font-mono" dir="ltr">
                  {formatMoney(slip.netSalary, false)} {currency}
                </div>
              </div>

              <div className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 flex flex-wrap justify-between gap-2">
                <span>
                  مساهمة جهة العمل (المؤسسة) في الضمان الاجتماعي (لا تُخصم من صافي الموظف):{" "}
                  <strong className="font-mono" dir="ltr">
                    {formatMoney(slip.employerSocialSecurity ?? 0, false)} {currency}
                  </strong>
                </span>
                <span className="text-emerald-700 font-semibold">
                  متوافق مع التشريع الليبي ما بعد 2025 (ضريبة الجهاد: 0%)
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-slate-200 text-xs">
                <div className="border border-slate-200 rounded-xl p-3 bg-slate-50/70 space-y-5">
                  <div className="font-bold text-slate-800">
                    إعداد واحتساب: إدارة الموارد البشرية
                  </div>
                  <div className="flex justify-between text-[11px] text-slate-500 border-t border-dashed border-slate-300 pt-2">
                    <span>التوقيع والختم:</span>
                    <span>التاريخ: ____ / ____ / ______</span>
                  </div>
                </div>
                <div className="border border-slate-200 rounded-xl p-3 bg-slate-50/70 space-y-5">
                  <div className="font-bold text-slate-800">
                    مراجعة واعتماد وصرف: الإدارة المالية
                  </div>
                  <div className="flex justify-between text-[11px] text-slate-500 border-t border-dashed border-slate-300 pt-2">
                    <span>التوقيع والختم:</span>
                    <span>التاريخ: ____ / ____ / ______</span>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
