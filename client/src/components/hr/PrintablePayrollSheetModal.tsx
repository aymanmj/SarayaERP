// client/src/components/hr/PrintablePayrollSheetModal.tsx
import { useRef } from "react";
import * as XLSX from "xlsx";
import { FileSpreadsheet, Printer, X } from "lucide-react";
import { Money, formatMoney, tafqeetArabic } from "../../utils/money";
import { normalizeTafqeetPhrase, printElement } from "../../utils/printElement";

export interface PayrollHospitalInfo {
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
  employee?: {
    employeeNo?: string;
    biometricId?: string | null;
    staffCategory?: string | null;
    fullName?: string;
    iban?: string | null;
    department?: { name?: string | null; nameAr?: string | null } | null;
  } | null;
  user?: {
    id?: number;
    fullName?: string;
    username?: string;
    department?: { name?: string | null; nameAr?: string | null } | null;
  } | null;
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
  hospital?: PayrollHospitalInfo | null;
  slips?: PayrollSheetSlip[];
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
  DRAFT: "مسودة قيد الإعداد",
  PENDING_FINANCE_REVIEW: "بانتظار مراجعة واعتماد الإدارة المالية",
  RETURNED_TO_HR: "مُرجع إلى إدارة الموارد البشرية",
  APPROVED: "معتمد رسميًا للصرف",
  PAID: "تم الصرف والترحيل المحاسبي",
  CLOSED: "مُقفل نهائيًا",
  REVERSED: "معكوس محاسبيًا",
};

function staffCategoryLabel(cat?: string | null): string {
  switch ((cat || "").toUpperCase()) {
    case "MEDICAL":
      return "كادر طبي";
    case "NURSING":
      return "تمريض";
    case "ALLIED_HEALTH":
      return "طبي مساعد";
    case "TECHNICAL":
      return "فني";
    case "SUPPORT":
      return "خدمات مساندة";
    case "ADMINISTRATIVE":
      return "إداري";
    default:
      return "موظف";
  }
}

export function PrintablePayrollSheetModal({
  run,
  onClose,
}: {
  run: PayrollSheetRun;
  onClose: () => void;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const slips = run.slips ?? [];
  const monthName = ARABIC_MONTHS[(run.month || 1) - 1] || `شهر ${run.month}`;
  const statusAr = STATUS_LABELS_AR[run.status] || run.status;
  const runCode = `PR-${run.year}-${String(run.month).padStart(2, "0")}-${run.id}`;

  const hospitalNameAr =
    run.hospital?.displayNameAr ||
    run.hospital?.nameAr ||
    run.hospital?.displayName ||
    run.hospital?.name ||
    "نظام السرايا الطبي";
  const hospitalNameEn =
    run.hospital?.displayNameEn || run.hospital?.nameEn || "";
  const hospitalAddress = [
    run.hospital?.addressLine1Ar || run.hospital?.addressLine1,
    run.hospital?.city,
  ]
    .filter(Boolean)
    .join(" — ");

  const heldSlips = slips.filter((s) => s.isHold);
  const totalHeldDec = Money.sumDecimal(...heldSlips.map((s) => s.netSalary));
  const totalHeld = Money.toDbString(totalHeldDec);
  const hasHeldAmount = totalHeldDec.gt(0);
  const hasEmployerSs = Money.decimal(run.totalEmployerSocialSecurity ?? 0).gt(0);

  const deptMap = slips.reduce<
    Record<
      string,
      { count: number; totalBasic: ReturnType<typeof Money.decimal>; totalNet: ReturnType<typeof Money.decimal> }
    >
  >((acc, s) => {
    const deptName =
      s.employee?.department?.nameAr ||
      s.employee?.department?.name ||
      s.user?.department?.nameAr ||
      s.user?.department?.name ||
      "إدارة عامة / غير محدد";
    if (!acc[deptName]) {
      acc[deptName] = {
        count: 0,
        totalBasic: Money.decimal(0),
        totalNet: Money.decimal(0),
      };
    }
    acc[deptName].count += 1;
    acc[deptName].totalBasic = Money.sumDecimal(acc[deptName].totalBasic, s.basicSalary);
    acc[deptName].totalNet = Money.sumDecimal(acc[deptName].totalNet, s.netSalary);
    return acc;
  }, {});

  const tafqeetPhrase = normalizeTafqeetPhrase(
    tafqeetArabic(run.totalNet, { currency: "LYD" }),
  );
  const printedAt = new Date().toLocaleString("ar-LY", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  const handlePrint = () => {
    printElement(
      sheetRef.current,
      `كشف_مرتبات_${monthName}_${run.year}`,
      "landscape",
    );
  };

  const handleExportExcel = () => {
    const rows = slips.map((s, idx) => ({
      "م": idx + 1,
      "الرقم الوظيفي": s.employee?.employeeNo || (s.user?.id ? `USR-${s.user.id}` : `SLIP-${s.id}`),
      "كود البصمة": s.employee?.biometricId || "—",
      "اسم الموظف": s.employee?.fullName || s.user?.fullName || "—",
      "الإدارة / القسم":
        s.employee?.department?.nameAr ||
        s.employee?.department?.name ||
        s.user?.department?.nameAr ||
        s.user?.department?.name ||
        "—",
      "التصنيف": staffCategoryLabel(s.employee?.staffCategory),
      "الراتب الأساسي (LYD)": formatMoney(s.basicSalary, false),
      "البدلات والعمولات (LYD)": formatMoney(s.totalAllowances ?? s.otherAllowance ?? 0, false),
      "الاستقطاعات (LYD)": formatMoney(s.deductions, false),
      "صافي المستحق (LYD)": formatMoney(s.netSalary, false),
      "حالة الصرف": s.isHold ? "مجمّد تنظيميًا" : s.isPaid ? "مصروف" : "مستحق",
      "سبب التجميد": s.holdReason || "",
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, `رواتب_${monthName}_${run.year}`);
    XLSX.writeFile(wb, `saraya-payroll-${run.year}-${String(run.month).padStart(2, "0")}.xlsx`);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="كشف المرتبات الشهري الرسمي"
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
          backgroundColor: "#e2e8f0",
          borderRadius: "16px",
          boxShadow: "0 25px 50px -12px rgba(0, 0, 0, 0.45)",
          width: "100%",
          maxWidth: "1260px",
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
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", fontWeight: 700 }}>
            <FileSpreadsheet style={{ width: 18, height: 18, color: "#34d399" }} />
            <span>معاينة وطباعة كشف المرتبات الرسمي الشامل (A4 بالعرض — RTL)</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <button
              type="button"
              onClick={handleExportExcel}
              style={{
                padding: "7px 12px",
                borderRadius: "8px",
                backgroundColor: "#1e293b",
                border: "1px solid #334155",
                color: "#86efac",
                fontSize: "12px",
                fontWeight: 700,
                display: "flex",
                alignItems: "center",
                gap: "6px",
                cursor: "pointer",
              }}
            >
              <FileSpreadsheet style={{ width: 14, height: 14 }} />
              تصدير Excel
            </button>
            <button
              type="button"
              onClick={handlePrint}
              style={{
                padding: "7px 14px",
                borderRadius: "8px",
                backgroundColor: "#1B3A5C",
                border: "1px solid #2d5a8a",
                color: "#ffffff",
                fontSize: "12px",
                fontWeight: 700,
                display: "flex",
                alignItems: "center",
                gap: "6px",
                cursor: "pointer",
              }}
            >
              <Printer style={{ width: 14, height: 14 }} />
              طباعة الكشف الرسمي (A4 بالعرض)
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
          <div
            ref={sheetRef}
            data-testid="printable-payroll-paper"
            dir="rtl"
            style={{
              backgroundColor: "#ffffff",
              color: "#1e293b",
              padding: "24px 28px",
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
                marginBottom: "16px",
                gap: "16px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
                {run.hospital?.logoUrl && (
                  <img
                    src={run.hospital.logoUrl}
                    alt="شعار المؤسسة"
                    style={{ maxHeight: 62, maxWidth: 110, objectFit: "contain" }}
                  />
                )}
                <div>
                  <h2 style={{ margin: 0, fontSize: "20px", fontWeight: 800, color: "#1B3A5C" }}>
                    {hospitalNameAr}
                  </h2>
                  {hospitalNameEn && (
                    <div style={{ fontSize: "12.5px", fontWeight: 600, color: "#475569", marginTop: "2px" }}>
                      {hospitalNameEn}
                    </div>
                  )}
                  <div style={{ fontSize: "11px", color: "#475569", marginTop: "4px", lineHeight: 1.5 }}>
                    {hospitalAddress && <span>📍 {hospitalAddress}</span>}
                    {run.hospital?.phone && (
                      <span>
                        {hospitalAddress ? " | " : ""}📞 {run.hospital.phone}
                      </span>
                    )}
                    {run.hospital?.email && <span> | ✉️ {run.hospital.email}</span>}
                  </div>
                </div>
              </div>

              <div style={{ textAlign: "left", minWidth: "250px" }}>
                <div
                  style={{
                    border: "2px solid #1B3A5C",
                    backgroundColor: "#f0f5ff",
                    color: "#1B3A5C",
                    padding: "6px 14px",
                    borderRadius: "6px",
                    fontSize: "14px",
                    fontWeight: 800,
                    textAlign: "center",
                    marginBottom: "6px",
                  }}
                >
                  كشف المرتبات والأجور الشهري الرسمي
                </div>
                <div style={{ fontSize: "11.5px", color: "#334155", lineHeight: 1.65 }}>
                  <div>
                    الفترة: <strong style={{ color: "#0f172a" }}>{monthName} {run.year}</strong>
                  </div>
                  <div>
                    مرجع المسير:{" "}
                    <strong style={{ fontFamily: "monospace", direction: "ltr", display: "inline-block" }}>
                      {runCode}
                    </strong>
                  </div>
                  <div>
                    الحالة: <strong style={{ color: "#1B3A5C" }}>{statusAr}</strong>
                  </div>
                  <div style={{ fontSize: "10.5px", color: "#64748b" }}>
                    تاريخ الطباعة: {printedAt}
                  </div>
                </div>
              </div>
            </div>

            {/* 2. Financial KPI Strip (5 Cards) */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
                gap: "10px",
                marginBottom: "16px",
              }}
            >
              <div style={{ backgroundColor: "#f8fafc", border: "1px solid #cbd5e1", borderRadius: "6px", padding: "8px 10px", textAlign: "center" }}>
                <div style={{ fontSize: "10.5px", color: "#475569", fontWeight: 600 }}>إجمالي الرواتب الأساسية</div>
                <div style={{ fontSize: "14px", fontWeight: 800, color: "#0f172a", fontFamily: "monospace", direction: "ltr", marginTop: "2px" }}>
                  {formatMoney(run.totalBasic, false)}
                </div>
              </div>
              <div style={{ backgroundColor: "#f0fdf4", border: "1px solid #bbf7d0", borderRadius: "6px", padding: "8px 10px", textAlign: "center" }}>
                <div style={{ fontSize: "10.5px", color: "#166534", fontWeight: 600 }}>إجمالي البدلات والعمولات (+)</div>
                <div style={{ fontSize: "14px", fontWeight: 800, color: "#15803d", fontFamily: "monospace", direction: "ltr", marginTop: "2px" }}>
                  +{formatMoney(run.totalAllowances, false)}
                </div>
              </div>
              <div style={{ backgroundColor: "#fef2f2", border: "1px solid #fecaca", borderRadius: "6px", padding: "8px 10px", textAlign: "center" }}>
                <div style={{ fontSize: "10.5px", color: "#991b1b", fontWeight: 600 }}>إجمالي الاستقطاعات (-)</div>
                <div style={{ fontSize: "14px", fontWeight: 800, color: "#b91c1c", fontFamily: "monospace", direction: "ltr", marginTop: "2px" }}>
                  -{formatMoney(run.totalDeductions, false)}
                </div>
              </div>
              <div style={{ backgroundColor: "#eff6ff", border: "1px solid #93c5fd", borderRadius: "6px", padding: "8px 10px", textAlign: "center" }}>
                <div style={{ fontSize: "10.5px", color: "#1e40af", fontWeight: 700 }}>إجمالي صافي الرواتب المستحقة</div>
                <div style={{ fontSize: "15px", fontWeight: 900, color: "#1d4ed8", fontFamily: "monospace", direction: "ltr", marginTop: "2px" }}>
                  {formatMoney(run.totalNet, false)}
                </div>
              </div>
              <div
                style={{
                  backgroundColor: hasHeldAmount ? "#fff1f0" : "#f8fafc",
                  border: hasHeldAmount ? "1px solid #fca5a5" : "1px solid #cbd5e1",
                  borderRadius: "6px",
                  padding: "8px 10px",
                  textAlign: "center",
                }}
              >
                <div style={{ fontSize: "10.5px", color: hasHeldAmount ? "#991b1b" : "#475569", fontWeight: 600 }}>
                  {hasHeldAmount ? `مستحقات مجمّدة (${heldSlips.length})` : "عدد الموظفين المشمولين"}
                </div>
                <div
                  style={{
                    fontSize: "14px",
                    fontWeight: 800,
                    color: hasHeldAmount ? "#b91c1c" : "#0f172a",
                    fontFamily: hasHeldAmount ? "monospace" : "inherit",
                    direction: hasHeldAmount ? "ltr" : "rtl",
                    marginTop: "2px",
                  }}
                >
                  {hasHeldAmount ? formatMoney(totalHeld, false) : `${slips.length} موظف`}
                </div>
              </div>
            </div>

            {/* 3. Detailed Payroll Table */}
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11px", marginBottom: "14px" }}>
              <thead>
                <tr style={{ backgroundColor: "#1B3A5C", color: "#ffffff" }}>
                  <th style={{ border: "1px solid #1B3A5C", padding: "7px 6px", textAlign: "center", width: "30px" }}>م</th>
                  <th style={{ border: "1px solid #1B3A5C", padding: "7px 6px", textAlign: "center", width: "80px" }}>الرقم الوظيفي</th>
                  <th style={{ border: "1px solid #1B3A5C", padding: "7px 6px", textAlign: "center", width: "62px" }}>البصمة</th>
                  <th style={{ border: "1px solid #1B3A5C", padding: "7px 8px", textAlign: "right" }}>اسم الموظف</th>
                  <th style={{ border: "1px solid #1B3A5C", padding: "7px 6px", textAlign: "right", width: "120px" }}>الإدارة / القسم</th>
                  <th style={{ border: "1px solid #1B3A5C", padding: "7px 6px", textAlign: "center", width: "74px" }}>التصنيف</th>
                  <th style={{ border: "1px solid #1B3A5C", padding: "7px 6px", textAlign: "left", width: "88px" }}>الأساسي</th>
                  <th style={{ border: "1px solid #1B3A5C", padding: "7px 6px", textAlign: "left", width: "82px" }}>البدلات (+)</th>
                  <th style={{ border: "1px solid #1B3A5C", padding: "7px 6px", textAlign: "left", width: "84px" }}>الاستقطاع (-)</th>
                  <th style={{ border: "1px solid #1B3A5C", padding: "7px 6px", textAlign: "left", width: "92px" }}>صافي المستحق</th>
                  <th style={{ border: "1px solid #1B3A5C", padding: "7px 6px", textAlign: "center", width: "82px" }}>حالة الصرف</th>
                  <th style={{ border: "1px solid #1B3A5C", padding: "7px 6px", textAlign: "center", width: "92px" }}>توقيع الاستلام</th>
                </tr>
              </thead>
              <tbody>
                {slips.map((s, idx) => {
                  const rowBg = s.isHold
                    ? "#fff5f5"
                    : idx % 2 === 1
                      ? "#f8fafc"
                      : "#ffffff";
                  const deptLabel =
                    s.employee?.department?.nameAr ||
                    s.employee?.department?.name ||
                    s.user?.department?.nameAr ||
                    s.user?.department?.name ||
                    "—";
                  return (
                    <tr key={s.id} style={{ backgroundColor: rowBg }}>
                      <td style={{ border: "1px solid #cbd5e1", padding: "5px 6px", textAlign: "center", color: "#475569" }}>
                        {idx + 1}
                      </td>
                      <td style={{ border: "1px solid #cbd5e1", padding: "5px 6px", textAlign: "center", fontFamily: "monospace", direction: "ltr", fontWeight: 600, color: "#1e293b" }}>
                        {s.employee?.employeeNo || (s.user?.id ? `USR-${s.user.id}` : `SLIP-${s.id}`)}
                      </td>
                      <td style={{ border: "1px solid #cbd5e1", padding: "5px 6px", textAlign: "center", fontFamily: "monospace", direction: "ltr", color: "#0369a1" }}>
                        {s.employee?.biometricId || "—"}
                      </td>
                      <td style={{ border: "1px solid #cbd5e1", padding: "5px 8px", fontWeight: 700, color: s.isHold ? "#991b1b" : "#0f172a" }}>
                        <div>{s.employee?.fullName || s.user?.fullName || "—"}</div>
                        {s.isHold && s.holdReason && (
                          <div style={{ fontSize: "9.5px", color: "#dc2626", fontWeight: 500, marginTop: "1px" }}>
                            سبب التجميد: {s.holdReason}
                          </div>
                        )}
                      </td>
                      <td style={{ border: "1px solid #cbd5e1", padding: "5px 6px", color: "#334155" }}>
                        {deptLabel}
                      </td>
                      <td style={{ border: "1px solid #cbd5e1", padding: "5px 6px", textAlign: "center", color: "#475569", fontSize: "10px" }}>
                        {staffCategoryLabel(s.employee?.staffCategory)}
                      </td>
                      <td style={{ border: "1px solid #cbd5e1", padding: "5px 6px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#1e293b" }}>
                        {formatMoney(s.basicSalary, false)}
                      </td>
                      <td style={{ border: "1px solid #cbd5e1", padding: "5px 6px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#15803d" }}>
                        {formatMoney(s.totalAllowances ?? s.otherAllowance ?? 0, false)}
                      </td>
                      <td style={{ border: "1px solid #cbd5e1", padding: "5px 6px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#b91c1c" }}>
                        {formatMoney(s.deductions, false)}
                      </td>
                      <td style={{ border: "1px solid #cbd5e1", padding: "5px 6px", textAlign: "left", fontFamily: "monospace", direction: "ltr", fontWeight: 800, color: s.isHold ? "#991b1b" : "#1B3A5C" }}>
                        {formatMoney(s.netSalary, false)}
                      </td>
                      <td style={{ border: "1px solid #cbd5e1", padding: "5px 6px", textAlign: "center", fontWeight: 700, fontSize: "10px" }}>
                        {s.isHold ? (
                          <span style={{ color: "#b91c1c", backgroundColor: "#fee2e2", padding: "2px 6px", borderRadius: "4px" }}>
                            مجمّد تنظيميًا
                          </span>
                        ) : s.isPaid ? (
                          <span style={{ color: "#166534", backgroundColor: "#dcfce7", padding: "2px 6px", borderRadius: "4px" }}>
                            مصروف
                          </span>
                        ) : (
                          <span style={{ color: "#1e40af", backgroundColor: "#dbeafe", padding: "2px 6px", borderRadius: "4px" }}>
                            مستحق
                          </span>
                        )}
                      </td>
                      <td style={{ border: "1px solid #cbd5e1", padding: "5px 8px", textAlign: "center" }}>
                        <div style={{ height: "14px", borderBottom: "1px dotted #94a3b8" }} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr style={{ backgroundColor: "#f1f5f9", borderTop: "2px solid #1B3A5C", fontWeight: 800, color: "#0f172a" }}>
                  <td colSpan={6} style={{ border: "1px solid #94a3b8", padding: "8px 10px", textAlign: "center" }}>
                    الإجمالي العام لكشف المرتبات ({slips.length} موظف)
                  </td>
                  <td style={{ border: "1px solid #94a3b8", padding: "8px 6px", textAlign: "left", fontFamily: "monospace", direction: "ltr" }}>
                    {formatMoney(run.totalBasic, false)}
                  </td>
                  <td style={{ border: "1px solid #94a3b8", padding: "8px 6px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#15803d" }}>
                    +{formatMoney(run.totalAllowances, false)}
                  </td>
                  <td style={{ border: "1px solid #94a3b8", padding: "8px 6px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#b91c1c" }}>
                    -{formatMoney(run.totalDeductions, false)}
                  </td>
                  <td style={{ border: "1px solid #94a3b8", padding: "8px 6px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#1B3A5C", fontSize: "12px" }}>
                    {formatMoney(run.totalNet, false)}
                  </td>
                  <td colSpan={2} style={{ border: "1px solid #94a3b8", padding: "8px 6px", textAlign: "center", fontSize: "10.5px", color: "#334155" }}>
                    د.ل (LYD)
                  </td>
                </tr>
              </tfoot>
            </table>

            {/* 4. Arabic Tafqeet Bar */}
            <div
              style={{
                backgroundColor: "#f8fafc",
                border: "1px solid #cbd5e1",
                borderRight: "4px solid #1B3A5C",
                borderRadius: "6px",
                padding: "9px 14px",
                marginBottom: "14px",
                fontSize: "12px",
                color: "#0f172a",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "8px",
              }}
            >
              <span>
                فقط وقدره: <strong style={{ color: "#1B3A5C" }}>{tafqeetPhrase}</strong>
              </span>
              {hasEmployerSs && (
                <span style={{ fontSize: "11px", color: "#334155" }}>
                  مساهمة المؤسسة في الضمان الاجتماعي (لا تُخصم من الصافي):{" "}
                  <strong style={{ fontFamily: "monospace", direction: "ltr", display: "inline-block" }}>
                    {formatMoney(run.totalEmployerSocialSecurity, false)} LYD
                  </strong>
                </span>
              )}
            </div>

            {/* 5. Department Breakdown + Audit & Compliance Declaration */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1.2fr 1fr",
                gap: "14px",
                marginBottom: "16px",
              }}
            >
              <div style={{ border: "1px solid #cbd5e1", borderRadius: "6px", padding: "10px 12px", backgroundColor: "#fafafa" }}>
                <div style={{ fontSize: "11.5px", fontWeight: 800, color: "#1B3A5C", marginBottom: "6px" }}>
                  ملخص توزيع الرواتب حسب الإدارات والأقسام
                </div>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "10.5px" }}>
                  <thead>
                    <tr style={{ borderBottom: "1px solid #cbd5e1", color: "#475569" }}>
                      <th style={{ textAlign: "right", padding: "3px 4px" }}>الإدارة / القسم</th>
                      <th style={{ textAlign: "center", padding: "3px 4px", width: "52px" }}>العدد</th>
                      <th style={{ textAlign: "left", padding: "3px 4px", width: "90px" }}>الأساسي</th>
                      <th style={{ textAlign: "left", padding: "3px 4px", width: "95px" }}>الصافي</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(deptMap).map(([deptName, stats]) => (
                      <tr key={deptName} style={{ borderBottom: "1px solid #e2e8f0" }}>
                        <td style={{ padding: "3px 4px", color: "#1e293b", fontWeight: 600 }}>{deptName}</td>
                        <td style={{ padding: "3px 4px", textAlign: "center", color: "#475569" }}>{stats.count}</td>
                        <td style={{ padding: "3px 4px", textAlign: "left", fontFamily: "monospace", direction: "ltr", color: "#334155" }}>
                          {formatMoney(Money.toDbString(stats.totalBasic), false)}
                        </td>
                        <td style={{ padding: "3px 4px", textAlign: "left", fontFamily: "monospace", direction: "ltr", fontWeight: 700, color: "#1B3A5C" }}>
                          {formatMoney(Money.toDbString(stats.totalNet), false)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div style={{ border: "1px solid #cbd5e1", borderRadius: "6px", padding: "10px 12px", backgroundColor: "#fafafa" }}>
                <div style={{ fontSize: "11.5px", fontWeight: 800, color: "#1B3A5C", marginBottom: "6px" }}>
                  إقرار التدقيق والامتثال التشريعي
                </div>
                <ul style={{ margin: 0, paddingRight: "16px", fontSize: "10.5px", color: "#334155", lineHeight: 1.65 }}>
                  <li>متوافق مع التشريع الليبي ما بعد 2025 (ضريبة الجهاد ملغاة: 0.000 د.ل).</li>
                  <li>احتُسبت البدلات والاستقطاعات وأقساط السلف وفق السياسة المعتمدة بدقة عشرية كاملة.</li>
                  <li>تُحجز مستحقات الكوادر الطبية والتمريضية منتهية الترخيص تنظيميًا حتى التجديد وفك التجميد.</li>
                </ul>
              </div>
            </div>

            {/* 6. Four-Column Independent Signature Matrix */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                gap: "12px",
                paddingTop: "12px",
                borderTop: "1.5px dashed #94a3b8",
                fontSize: "11px",
              }}
            >
              <div style={{ border: "1px solid #cbd5e1", borderRadius: "6px", padding: "10px", backgroundColor: "#ffffff" }}>
                <div style={{ fontWeight: 800, color: "#1B3A5C", marginBottom: "28px" }}>
                  إعداد واحتساب: إدارة الموارد البشرية
                </div>
                <div style={{ borderTop: "1px dashed #94a3b8", paddingTop: "5px", fontSize: "10px", color: "#475569", display: "flex", justifyContent: "space-between" }}>
                  <span>التوقيع:</span>
                  <span>__ / __ / ____</span>
                </div>
              </div>
              <div style={{ border: "1px solid #cbd5e1", borderRadius: "6px", padding: "10px", backgroundColor: "#ffffff" }}>
                <div style={{ fontWeight: 800, color: "#1B3A5C", marginBottom: "28px" }}>
                  مراجعة واعتماد: الإدارة المالية
                </div>
                <div style={{ borderTop: "1px dashed #94a3b8", paddingTop: "5px", fontSize: "10px", color: "#475569", display: "flex", justifyContent: "space-between" }}>
                  <span>التوقيع:</span>
                  <span>__ / __ / ____</span>
                </div>
              </div>
              <div style={{ border: "1px solid #cbd5e1", borderRadius: "6px", padding: "10px", backgroundColor: "#ffffff" }}>
                <div style={{ fontWeight: 800, color: "#1B3A5C", marginBottom: "28px" }}>
                  المراجعة الداخلية: المدقق
                </div>
                <div style={{ borderTop: "1px dashed #94a3b8", paddingTop: "5px", fontSize: "10px", color: "#475569", display: "flex", justifyContent: "space-between" }}>
                  <span>التوقيع:</span>
                  <span>__ / __ / ____</span>
                </div>
              </div>
              <div style={{ border: "1px solid #cbd5e1", borderRadius: "6px", padding: "10px", backgroundColor: "#ffffff" }}>
                <div style={{ fontWeight: 800, color: "#1B3A5C", marginBottom: "28px" }}>
                  المصادقة النهائية: الإدارة العامة
                </div>
                <div style={{ borderTop: "1px dashed #94a3b8", paddingTop: "5px", fontSize: "10px", color: "#475569", display: "flex", justifyContent: "space-between" }}>
                  <span>التوقيع والختم:</span>
                  <span>__ / __ / ____</span>
                </div>
              </div>
            </div>

            <div style={{ textAlign: "center", marginTop: "14px", fontSize: "10px", color: "#64748b" }}>
              تم استخراج هذا الكشف رسميًا عبر نظام السرايا الطبي — {hospitalNameAr}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
