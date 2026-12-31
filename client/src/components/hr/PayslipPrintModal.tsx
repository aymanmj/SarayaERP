// client/src/components/hr/PayslipPrintModal.tsx
import { useEffect, useRef, useState } from "react";
import { Printer, ShieldCheck, X } from "lucide-react";
import { apiClient } from "../../api/apiClient";
import { Money, formatMoney, tafqeetArabic } from "../../utils/money";
import { normalizeTafqeetPhrase, printElement } from "../../utils/printElement";

interface SlipHospitalInfo {
  name?: string | null;
  nameAr?: string | null;
  nameEn?: string | null;
  displayName?: string | null;
  displayNameAr?: string | null;
  displayNameEn?: string | null;
  addressLine1?: string | null;
  addressLine1Ar?: string | null;
  city?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  logoUrl?: string | null;
}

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
  isHold?: boolean;
  holdReason?: string | null;
  payrollRun: {
    id: number;
    month: number;
    year: number;
    status: string;
    hospital?: SlipHospitalInfo | null;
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

const ARABIC_MONTHS = [
  "يناير",
  "فبراير",
  "مارس",
  "أبريل",
  "مايو",
  "يونيو",
  "يوليو",
  "أغسطس",
  "سبتمبر",
  "أكتوبر",
  "نوفمبر",
  "ديسمبر",
];

const STATUS_LABELS_AR: Record<string, string> = {
  DRAFT: "مسودة",
  PENDING_FINANCE_REVIEW: "بانتظار مراجعة المالية",
  RETURNED_TO_HR: "مُرجع للموارد البشرية",
  APPROVED: "معتمد للصرف",
  PAID: "مصروف ومُرحّل",
  CLOSED: "مُقفل نهائيًا",
  REVERSED: "معكوس",
};

const PAY_BASIS_LABELS_AR: Record<string, string> = {
  MONTHLY: "شهري",
  HOURLY: "بالساعة",
  FIXED_SHIFT: "بالمناوبة",
  SHIFT: "بالمناوبة",
  COMMISSION: "بالعمولة",
};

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
  const sheetRef = useRef<HTMLDivElement>(null);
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

  const hospitalNameAr =
    slip?.payrollRun.hospital?.displayNameAr ||
    slip?.payrollRun.hospital?.nameAr ||
    slip?.payrollRun.hospital?.displayName ||
    slip?.payrollRun.hospital?.name ||
    "نظام السرايا الطبي";
  const hospitalNameEn =
    slip?.payrollRun.hospital?.displayNameEn ||
    slip?.payrollRun.hospital?.nameEn ||
    "";
  const hospitalAddress = [
    slip?.payrollRun.hospital?.addressLine1Ar ||
      slip?.payrollRun.hospital?.addressLine1,
    slip?.payrollRun.hospital?.city,
  ]
    .filter(Boolean)
    .join(" — ");

  const monthName = slip
    ? ARABIC_MONTHS[(slip.payrollRun.month || 1) - 1] || `شهر ${slip.payrollRun.month}`
    : "";
  const statusAr = slip
    ? STATUS_LABELS_AR[slip.payrollRun.status] || slip.payrollRun.status
    : "";

  const totalAllowancesVal = slip
    ? Money.toDbString(slip.totalAllowances ?? slip.otherAllowance ?? 0)
    : "0.000";
  const grossEarningsVal = slip
    ? Money.toDbString(Money.sumDecimal(slip.basicSalary, totalAllowancesVal))
    : "0.000";
  const tafqeetPhrase = slip
    ? normalizeTafqeetPhrase(tafqeetArabic(slip.netSalary, { currency }))
    : "";

  const printedAt = new Date().toLocaleString("ar-LY", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  const handlePrint = () => {
    if (!slip) return;
    printElement(
      sheetRef.current,
      `قسيمة_راتب_${displayName}_${monthName}_${slip.payrollRun.year}`,
      "portrait",
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="قسيمة راتب موظف"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 60,
        backgroundColor: "rgba(2, 6, 23, 0.78)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
    >
      <div
        style={{
          backgroundColor: "#cbd5e1",
          borderRadius: "16px",
          boxShadow: "0 25px 50px -12px rgba(0, 0, 0, 0.45)",
          width: "100%",
          maxWidth: "880px",
          maxHeight: "92vh",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Sticky Top Toolbar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 20px",
            backgroundColor: "#0f172a",
            color: "#ffffff",
            flexShrink: 0,
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", fontWeight: 700 }}>
            <ShieldCheck style={{ width: 18, height: 18, color: "#34d399" }} />
            <span>معاينة وطباعة قسيمة المرتب الرسمية (A4 — RTL)</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <button
              type="button"
              onClick={handlePrint}
              disabled={!slip}
              style={{
                padding: "7px 14px",
                borderRadius: "8px",
                backgroundColor: slip ? "#1B3A5C" : "#475569",
                border: "1px solid #2d5a8a",
                color: "#ffffff",
                fontSize: "12px",
                fontWeight: 700,
                display: "flex",
                alignItems: "center",
                gap: "6px",
                cursor: slip ? "pointer" : "not-allowed",
                opacity: slip ? 1 : 0.6,
              }}
            >
              <Printer style={{ width: 14, height: 14 }} />
              طباعة القسيمة
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق"
              style={{
                padding: "7px",
                borderRadius: "8px",
                backgroundColor: "#1e293b",
                border: "1px solid #334155",
                color: "#e2e8f0",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
              }}
            >
              <X style={{ width: 16, height: 16 }} />
            </button>
          </div>
        </div>

        {/* Scrollable Paper Viewport */}
        <div
          style={{
            flex: 1,
            overflowY: "auto",
            padding: "20px",
            backgroundColor: "#cbd5e1",
          }}
        >
          {loading && (
            <div style={{ backgroundColor: "#ffffff", borderRadius: "8px", padding: "48px", textAlign: "center", color: "#475569", fontSize: "14px" }}>
              جاري تحميل قسيمة المرتب...
            </div>
          )}
          {error && (
            <div style={{ backgroundColor: "#fff1f0", border: "1px solid #fca5a5", borderRadius: "8px", padding: "32px", textAlign: "center", color: "#b91c1c", fontSize: "14px", fontWeight: 700 }}>
              {error}
            </div>
          )}
          {slip && (
            <div
              ref={sheetRef}
              data-testid="printable-payslip-paper"
              dir="rtl"
              style={{
                backgroundColor: "#ffffff",
                color: "#1e293b",
                padding: "26px 30px",
                borderRadius: "8px",
                border: "1px solid #cbd5e1",
                boxShadow: "0 4px 16px rgba(15, 23, 42, 0.12)",
                fontFamily: "'Cairo', 'Tajawal', sans-serif",
              }}
            >
              {/* 1. Official Header */}
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  borderBottom: "2.5px solid #1B3A5C",
                  paddingBottom: "14px",
                  marginBottom: "18px",
                  gap: "16px",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                  {slip.payrollRun.hospital?.logoUrl && (
                    <img
                      src={slip.payrollRun.hospital.logoUrl}
                      alt="شعار المؤسسة"
                      style={{ maxHeight: 58, maxWidth: 100, objectFit: "contain" }}
                    />
                  )}
                  <div>
                    <h2 style={{ margin: 0, fontSize: "20px", fontWeight: 800, color: "#1B3A5C" }}>
                      {hospitalNameAr}
                    </h2>
                    {hospitalNameEn && (
                      <div style={{ fontSize: "12px", fontWeight: 600, color: "#475569", marginTop: "2px" }}>
                        {hospitalNameEn}
                      </div>
                    )}
                    <div style={{ fontSize: "11px", color: "#64748b", marginTop: "3px" }}>
                      قسيمة راتب شهرية رسمية
                      {hospitalAddress ? ` | ${hospitalAddress}` : ""}
                      {slip.payrollRun.hospital?.phone ? ` | ${slip.payrollRun.hospital.phone}` : ""}
                    </div>
                  </div>
                </div>

                <div style={{ textAlign: "left", minWidth: "220px" }}>
                  <div
                    style={{
                      border: "2px solid #1B3A5C",
                      backgroundColor: "#f0f5ff",
                      color: "#1B3A5C",
                      padding: "5px 12px",
                      borderRadius: "6px",
                      fontSize: "13px",
                      fontWeight: 800,
                      textAlign: "center",
                      marginBottom: "6px",
                    }}
                  >
                    قسيمة راتب واستحقاق موظف
                  </div>
                  <div style={{ fontSize: "11px", color: "#334155", lineHeight: 1.6 }}>
                    <div>
                      الفترة: <strong style={{ color: "#0f172a" }}>{monthName} {slip.payrollRun.year}</strong>
                    </div>
                    <div>
                      مرجع القسيمة:{" "}
                      <strong style={{ fontFamily: "monospace", direction: "ltr", display: "inline-block" }}>
                        #{slip.payrollRunId}-{slip.id}
                      </strong>
                    </div>
                    <div>
                      الحالة: <strong style={{ color: "#1B3A5C" }}>{statusAr}</strong>
                    </div>
                    <div style={{ fontSize: "10px", color: "#64748b" }}>
                      تاريخ الطباعة: {printedAt}
                    </div>
                  </div>
                </div>
              </div>

              {/* Hold Warning Notice (if applicable) */}
              {slip.isHold && (
                <div
                  style={{
                    backgroundColor: "#fff1f0",
                    border: "1px solid #fca5a5",
                    borderRight: "4px solid #dc2626",
                    borderRadius: "6px",
                    padding: "8px 12px",
                    marginBottom: "14px",
                    fontSize: "11.5px",
                    color: "#991b1b",
                    fontWeight: 700,
                  }}
                >
                  مستحق مجمّد تنظيميًا: {slip.holdReason || "يرجى استيفاء تجديد التراخيص الطبية"}
                </div>
              )}

              {/* 2. Employee Identity Card */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                  gap: "12px",
                  backgroundColor: "#f8fafc",
                  border: "1px solid #cbd5e1",
                  borderRadius: "8px",
                  padding: "12px 14px",
                  marginBottom: "16px",
                  fontSize: "11.5px",
                }}
              >
                <div>
                  <span style={{ color: "#64748b", display: "block", fontSize: "10.5px" }}>اسم الموظف</span>
                  <strong style={{ color: "#0f172a", fontSize: "12.5px" }}>{displayName}</strong>
                </div>
                <div>
                  <span style={{ color: "#64748b", display: "block", fontSize: "10.5px" }}>الرقم الوظيفي</span>
                  <strong style={{ color: "#1B3A5C", fontFamily: "monospace", direction: "ltr", display: "inline-block" }}>
                    {slip.employee?.employeeNo || `USR-${slip.id}`}
                  </strong>
                </div>
                <div>
                  <span style={{ color: "#64748b", display: "block", fontSize: "10.5px" }}>القسم / الإدارة</span>
                  <strong style={{ color: "#0f172a" }}>{deptName}</strong>
                </div>
                <div>
                  <span style={{ color: "#64748b", display: "block", fontSize: "10.5px" }}>المسمى الوظيفي</span>
                  <strong style={{ color: "#0f172a" }}>{jobTitle}</strong>
                </div>
                <div>
                  <span style={{ color: "#64748b", display: "block", fontSize: "10.5px" }}>المصرف / IBAN</span>
                  <strong style={{ color: "#334155", fontFamily: "monospace", fontSize: "10.5px", direction: "ltr", display: "inline-block" }}>
                    {slip.employee?.iban || slip.employee?.bankAccountNo || "نقدي / غير مسجّل"}
                  </strong>
                </div>
                <div>
                  <span style={{ color: "#64748b", display: "block", fontSize: "10.5px" }}>نظام الأجر / التناسب</span>
                  <strong style={{ color: "#0f172a" }}>
                    {PAY_BASIS_LABELS_AR[slip.payBasis] || slip.payBasis} ({slip.prorationFactor ?? "1.000000"})
                  </strong>
                </div>
              </div>

              {/* 3. Side-by-Side Earnings & Deductions Tables */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                  gap: "14px",
                  marginBottom: "16px",
                }}
              >
                {/* Earnings */}
                <div style={{ border: "1px solid #86efac", borderRadius: "8px", overflow: "hidden", backgroundColor: "#ffffff" }}>
                  <div style={{ backgroundColor: "#f0fdf4", color: "#166534", fontWeight: 800, fontSize: "12px", padding: "8px 12px", borderBottom: "1px solid #bbf7d0" }}>
                    المستحقات والبدلات (+)
                  </div>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11.5px" }}>
                    <tbody>
                      <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "6px 12px", color: "#1e293b" }}>المرتب الأساسي</td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", fontWeight: 700, color: "#0f172a" }}>
                          {formatMoney(slip.basicSalary, false)}
                        </td>
                      </tr>
                      <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "6px 12px", color: "#334155" }}>بدل السكن</td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#334155" }}>
                          {formatMoney(slip.housingAllowance, false)}
                        </td>
                      </tr>
                      <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "6px 12px", color: "#334155" }}>بدل المواصلات</td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#334155" }}>
                          {formatMoney(slip.transportAllowance, false)}
                        </td>
                      </tr>
                      <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "6px 12px", color: "#334155" }}>بدل السهر ({slip.nightShiftsCount ?? 0} مناوبة)</td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#334155" }}>
                          {formatMoney(slip.nightShiftAllowance ?? 0, false)}
                        </td>
                      </tr>
                      <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "6px 12px", color: "#334155" }}>بدل الاستدعاء الطبي ({slip.onCallDaysCount ?? 0} يوم)</td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#334155" }}>
                          {formatMoney(slip.onCallAllowance ?? 0, false)}
                        </td>
                      </tr>
                      <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "6px 12px", color: "#334155" }}>العمل الإضافي</td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#334155" }}>
                          {formatMoney(slip.overtimePay ?? 0, false)}
                        </td>
                      </tr>
                      <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "6px 12px", color: "#334155" }}>عمولات الأطباء والعمليات</td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#334155" }}>
                          {formatMoney(slip.commissionAmount ?? 0, false)}
                        </td>
                      </tr>
                      <tr style={{ backgroundColor: "#f8fafc", borderBottom: "1px solid #cbd5e1", fontWeight: 700 }}>
                        <td style={{ padding: "6px 12px", color: "#166534" }}>إجمالي البدلات والإضافات</td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#15803d" }}>
                          {formatMoney(totalAllowancesVal, false)}
                        </td>
                      </tr>
                      <tr style={{ backgroundColor: "#dcfce7", fontWeight: 800 }}>
                        <td style={{ padding: "8px 12px", color: "#14532d" }}>إجمالي المستحقات (الأساسي + البدلات)</td>
                        <td style={{ padding: "8px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#14532d" }}>
                          {formatMoney(grossEarningsVal, false)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* Deductions */}
                <div style={{ border: "1px solid #fca5a5", borderRadius: "8px", overflow: "hidden", backgroundColor: "#ffffff" }}>
                  <div style={{ backgroundColor: "#fef2f2", color: "#991b1b", fontWeight: 800, fontSize: "12px", padding: "8px 12px", borderBottom: "1px solid #fecaca" }}>
                    الاستقطاعات والخصومات (-)
                  </div>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11.5px" }}>
                    <tbody>
                      <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "6px 12px", color: "#334155" }}>حصة الموظف في الضمان الاجتماعي</td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#334155" }}>
                          {formatMoney(slip.employeeSocialSecurity ?? 0, false)}
                        </td>
                      </tr>
                      <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "6px 12px", color: "#334155" }}>صندوق التضامن الاجتماعي</td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#334155" }}>
                          {formatMoney(slip.solidarityDeduction ?? 0, false)}
                        </td>
                      </tr>
                      <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "6px 12px", color: "#334155" }}>
                          ضريبة المرتبات (إعفاء عائلي: {formatMoney(slip.familyExemptionAmount ?? 0, false)})
                        </td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#334155" }}>
                          {formatMoney(slip.taxDeduction ?? 0, false)}
                        </td>
                      </tr>
                      <tr style={{ borderBottom: "1px solid #e2e8f0", backgroundColor: "#f0fdf4" }}>
                        <td style={{ padding: "6px 12px", color: "#15803d", fontWeight: 600 }}>
                          ضريبة الجهاد (ملغاة بحكم 5/64ق 2025)
                        </td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#15803d", fontWeight: 700 }}>
                          0.000
                        </td>
                      </tr>
                      <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "6px 12px", color: "#334155" }}>أقساط السلف والقروض</td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#334155" }}>
                          {formatMoney(slip.advanceDeduction ?? 0, false)}
                        </td>
                      </tr>
                      <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "6px 12px", color: "#334155" }}>إجازة بدون راتب</td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#334155" }}>
                          {formatMoney(slip.unpaidLeaveDeduction ?? 0, false)}
                        </td>
                      </tr>
                      <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "6px 12px", color: "#334155" }}>استقطاعات وغياب وتأخير أخرى</td>
                        <td style={{ padding: "6px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#334155" }}>
                          {formatMoney(slip.recurringDeduction ?? 0, false)}
                        </td>
                      </tr>
                      <tr style={{ backgroundColor: "#fee2e2", fontWeight: 800 }}>
                        <td style={{ padding: "8px 12px", color: "#7f1d1d" }}>إجمالي الاستقطاعات</td>
                        <td style={{ padding: "8px 12px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#991b1b" }}>
                          {formatMoney(slip.deductions, false)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 4. Net Payable Banner */}
              <div
                style={{
                  backgroundColor: "#eff6ff",
                  border: "2px solid #93c5fd",
                  borderRadius: "8px",
                  padding: "14px 18px",
                  marginBottom: "14px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
                  <div style={{ fontSize: "14px", fontWeight: 800, color: "#1e3a8a" }}>
                    صافي المرتب المستحق للصرف
                  </div>
                  <div style={{ fontSize: "22px", fontWeight: 900, color: "#1d4ed8", fontFamily: "monospace", direction: "ltr" }}>
                    {formatMoney(slip.netSalary, false)} {currency}
                  </div>
                </div>
                {tafqeetPhrase && (
                  <div style={{ marginTop: "8px", paddingTop: "8px", borderTop: "1px dashed #93c5fd", fontSize: "12px", color: "#1e3a8a", fontWeight: 700 }}>
                    فقط وقدره: {tafqeetPhrase}
                  </div>
                )}
              </div>

              {/* 5. Employer SS & Compliance Strip */}
              <div
                style={{
                  backgroundColor: "#f8fafc",
                  border: "1px solid #cbd5e1",
                  borderRadius: "6px",
                  padding: "8px 12px",
                  marginBottom: "18px",
                  fontSize: "11px",
                  color: "#334155",
                  display: "flex",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: "8px",
                }}
              >
                <span>
                  مساهمة جهة العمل (المؤسسة) في الضمان الاجتماعي (لا تُخصم من صافي الموظف):{" "}
                  <strong style={{ fontFamily: "monospace", direction: "ltr", display: "inline-block", color: "#0f172a" }}>
                    {formatMoney(slip.employerSocialSecurity ?? 0, false)} {currency}
                  </strong>
                </span>
                <span style={{ color: "#15803d", fontWeight: 700 }}>
                  متوافق مع التشريع الليبي ما بعد 2025 (ضريبة الجهاد: 0%)
                </span>
              </div>

              {/* 6. Three-Column Independent Signature Blocks */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                  gap: "12px",
                  paddingTop: "14px",
                  borderTop: "1.5px dashed #94a3b8",
                  fontSize: "11px",
                }}
              >
                <div style={{ border: "1px solid #cbd5e1", borderRadius: "6px", padding: "10px", backgroundColor: "#f8fafc" }}>
                  <div style={{ fontWeight: 800, color: "#1B3A5C", marginBottom: "28px" }}>
                    إعداد واحتساب: إدارة الموارد البشرية
                  </div>
                  <div style={{ borderTop: "1px dashed #94a3b8", paddingTop: "5px", fontSize: "10px", color: "#475569", display: "flex", justifyContent: "space-between" }}>
                    <span>التوقيع والختم:</span>
                    <span>__ / __ / ____</span>
                  </div>
                </div>
                <div style={{ border: "1px solid #cbd5e1", borderRadius: "6px", padding: "10px", backgroundColor: "#f8fafc" }}>
                  <div style={{ fontWeight: 800, color: "#1B3A5C", marginBottom: "28px" }}>
                    مراجعة واعتماد وصرف: الإدارة المالية
                  </div>
                  <div style={{ borderTop: "1px dashed #94a3b8", paddingTop: "5px", fontSize: "10px", color: "#475569", display: "flex", justifyContent: "space-between" }}>
                    <span>التوقيع والختم:</span>
                    <span>__ / __ / ____</span>
                  </div>
                </div>
                <div style={{ border: "1px solid #cbd5e1", borderRadius: "6px", padding: "10px", backgroundColor: "#f8fafc" }}>
                  <div style={{ fontWeight: 800, color: "#1B3A5C", marginBottom: "28px" }}>
                    توقيع الموظف بالاستلام
                  </div>
                  <div style={{ borderTop: "1px dashed #94a3b8", paddingTop: "5px", fontSize: "10px", color: "#475569", display: "flex", justifyContent: "space-between" }}>
                    <span>التوقيع:</span>
                    <span>__ / __ / ____</span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
