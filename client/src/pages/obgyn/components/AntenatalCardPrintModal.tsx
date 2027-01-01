import { useRef } from "react";
import { Printer, X } from "lucide-react";
import { printElement } from "@/utils/printElement";

export interface AncCardAlert {
  code: string;
  severity: "CRITICAL" | "HIGH" | "MEDIUM";
  titleAr: string;
  messageAr: string;
}

export interface AncCardVisit {
  id: number;
  visitDate: string;
  gestationalWeek?: number;
  weight?: number | string | null;
  bloodPressureSys?: number | null;
  bloodPressureDia?: number | null;
  fundalHeight?: number | string | null;
  fetalHeartRate?: number | null;
  fetalMovement?: boolean | null;
  presentation?: string | null;
  urineProtein?: string | null;
  urineGlucose?: string | null;
  hemoglobin?: number | string | null;
  bpdMm?: number | string | null;
  hcMm?: number | string | null;
  acMm?: number | string | null;
  flMm?: number | string | null;
  efwGrams?: number | null;
  afiCm?: number | string | null;
  placentaPosition?: string | null;
  fastingGlucoseMgDl?: number | string | null;
  ogtt2hMgDl?: number | string | null;
  cdssAlertsJson?: AncCardAlert[] | null;
  notes?: string | null;
}

export interface AncCardData {
  id: number;
  lmpDate: string;
  eddDate: string;
  gravida: number;
  para: number;
  bloodGroup?: string | null;
  rhFactor?: string | null;
  partnerRhFactor?: string | null;
  rhIncompatible?: boolean | null;
  antiDWeek28Given?: boolean | null;
  antiDPostpartumGiven?: boolean | null;
  riskLevel: string;
  riskFactors?: string | null;
  status: string;
  currentGestationalWeek?: number;
  hospital?: {
    displayNameAr?: string | null;
    nameAr?: string | null;
    nameEn?: string | null;
    addressLine1Ar?: string | null;
    city?: string | null;
    phone?: string | null;
  } | null;
  patient?: {
    fullName?: string | null;
    mrn?: string | null;
    dateOfBirth?: string | null;
    nationalId?: string | null;
    phone?: string | null;
  } | null;
  doctor?: { fullName?: string | null } | null;
  visits: AncCardVisit[];
}

interface Props {
  care: AncCardData;
  onClose: () => void;
}

const RISK_AR: Record<string, string> = {
  LOW: "منخفض",
  MEDIUM: "متوسط",
  HIGH: "عالي الخطورة",
};

const PLACENTA_AR: Record<string, string> = {
  FUNDAL: "قمية (طبيعية)",
  ANTERIOR: "أمامية",
  POSTERIOR: "خلفية",
  LOW_LYING: "منخفضة",
  PREVIA: "متقدمة (Previa)",
};

export function AntenatalCardPrintModal({ care, onClose }: Props) {
  const paperRef = useRef<HTMLDivElement>(null);

  const hospitalName =
    care.hospital?.displayNameAr ||
    care.hospital?.nameAr ||
    care.hospital?.nameEn ||
    "المؤسسة الطبية";

  const activeAlerts = care.visits.flatMap((v) =>
    Array.isArray(v.cdssAlertsJson) ? v.cdssAlertsJson : [],
  );

  const handlePrint = () => {
    if (!paperRef.current) return;
    printElement(
      paperRef.current,
      `بطاقة متابعة الحمل — ${care.patient?.fullName || ""}`,
      "portrait",
    );
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-label="بطاقة متابعة الحمل الرسمية"
    >
      <div
        className="rounded-2xl shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden"
        style={{ backgroundColor: "#0f172a", border: "1px solid #334155" }}
      >
        <div
          className="flex items-center justify-between px-5 py-3 shrink-0"
          style={{
            backgroundColor: "#1e293b",
            borderBottom: "1px solid #334155",
          }}
        >
          <div style={{ color: "#f8fafc", fontWeight: 700, fontSize: 14 }}>
            معاينة بطاقة متابعة الحمل الرسمية (A4)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-bold cursor-pointer"
              style={{ backgroundColor: "#0284c7", color: "#ffffff" }}
            >
              <Printer className="w-3.5 h-3.5" />
              طباعة البطاقة
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق"
              className="p-1.5 rounded-lg cursor-pointer"
              style={{ backgroundColor: "#334155", color: "#e2e8f0" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="overflow-y-auto p-6" style={{ backgroundColor: "#cbd5e1" }}>
          <div
            ref={paperRef}
            dir="rtl"
            style={{
              backgroundColor: "#ffffff",
              color: "#1e293b",
              padding: "24px",
              borderRadius: "6px",
              maxWidth: "794px",
              margin: "0 auto",
              fontFamily: "'Tajawal', 'Cairo', Arial, sans-serif",
              boxShadow: "0 2px 12px rgba(15,23,42,0.12)",
            }}
          >
            {/* Header */}
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                borderBottom: "3px solid #1B3A5C",
                paddingBottom: "12px",
                marginBottom: "16px",
              }}
            >
              <div>
                <div style={{ fontSize: 20, fontWeight: 800, color: "#1B3A5C" }}>
                  {hospitalName}
                </div>
                <div style={{ fontSize: 12, color: "#475569", marginTop: 2 }}>
                  قسم النساء والولادة — بطاقة متابعة الحمل الرسمية (ANC Record)
                </div>
                {(care.hospital?.city || care.hospital?.phone) && (
                  <div style={{ fontSize: 11, color: "#64748b", marginTop: 2 }}>
                    {[care.hospital.addressLine1Ar, care.hospital.city, care.hospital.phone]
                      .filter(Boolean)
                      .join(" • ")}
                  </div>
                )}
              </div>
              <div style={{ textAlign: "left", fontSize: 11, color: "#475569" }}>
                <div>رقم السجل: #{care.id}</div>
                <div>
                  تاريخ الإصدار: {new Date().toLocaleDateString("ar-LY")}
                </div>
                <div
                  style={{
                    marginTop: 4,
                    display: "inline-block",
                    padding: "2px 8px",
                    borderRadius: 4,
                    backgroundColor:
                      care.riskLevel === "HIGH"
                        ? "#fee2e2"
                        : care.riskLevel === "MEDIUM"
                          ? "#fef3c7"
                          : "#dcfce7",
                    color:
                      care.riskLevel === "HIGH"
                        ? "#991b1b"
                        : care.riskLevel === "MEDIUM"
                          ? "#92400e"
                          : "#166534",
                    fontWeight: 700,
                  }}
                >
                  مستوى الخطورة: {RISK_AR[care.riskLevel] || care.riskLevel}
                </div>
              </div>
            </div>

            {/* Patient & Pregnancy Summary */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, 1fr)",
                gap: "10px",
                backgroundColor: "#f8fafc",
                border: "1px solid #cbd5e1",
                borderRadius: 6,
                padding: "12px",
                marginBottom: "14px",
                fontSize: 12,
              }}
            >
              <div>
                <div style={{ color: "#64748b", fontSize: 10 }}>اسم المريضة</div>
                <div style={{ fontWeight: 700, color: "#0f172a" }}>
                  {care.patient?.fullName || "—"}
                </div>
              </div>
              <div>
                <div style={{ color: "#64748b", fontSize: 10 }}>رقم الملف (MRN)</div>
                <div style={{ fontWeight: 700, color: "#0f172a", direction: "ltr", textAlign: "right" }}>
                  {care.patient?.mrn || "—"}
                </div>
              </div>
              <div>
                <div style={{ color: "#64748b", fontSize: 10 }}>الطبيب المتابع</div>
                <div style={{ fontWeight: 700, color: "#0f172a" }}>
                  {care.doctor?.fullName || "—"}
                </div>
              </div>
              <div>
                <div style={{ color: "#64748b", fontSize: 10 }}>تاريخ آخر دورة (LMP)</div>
                <div style={{ fontWeight: 700, color: "#0f172a" }}>
                  {new Date(care.lmpDate).toLocaleDateString("ar-LY")}
                </div>
              </div>
              <div>
                <div style={{ color: "#64748b", fontSize: 10 }}>موعد الولادة المتوقع (EDD)</div>
                <div style={{ fontWeight: 700, color: "#1B3A5C" }}>
                  {new Date(care.eddDate).toLocaleDateString("ar-LY")}
                </div>
              </div>
              <div>
                <div style={{ color: "#64748b", fontSize: 10 }}>التاريخ التوليدي / الأسبوع</div>
                <div style={{ fontWeight: 700, color: "#0f172a" }}>
                  G{care.gravida} P{care.para} — W{care.currentGestationalWeek ?? "—"}
                </div>
              </div>
              <div>
                <div style={{ color: "#64748b", fontSize: 10 }}>فصيلة الدم / Rh الأم</div>
                <div style={{ fontWeight: 700, color: care.rhFactor === "Negative" ? "#b91c1c" : "#0f172a" }}>
                  {care.bloodGroup || "—"} ({care.rhFactor || "—"})
                </div>
              </div>
              <div>
                <div style={{ color: "#64748b", fontSize: 10 }}>Rh الزوج / التوافق</div>
                <div style={{ fontWeight: 700, color: care.rhIncompatible ? "#b91c1c" : "#166534" }}>
                  {care.partnerRhFactor || "—"}{" "}
                  {care.rhIncompatible ? "(غير متوافق)" : "(آمن/غير محدد)"}
                </div>
              </div>
              <div>
                <div style={{ color: "#64748b", fontSize: 10 }}>وقاية Anti-D</div>
                <div style={{ fontWeight: 700, color: "#0f172a" }}>
                  الأسبوع 28: {care.antiDWeek28Given ? "✓ أُعطيت" : "—"} | بعد الولادة:{" "}
                  {care.antiDPostpartumGiven ? "✓ أُعطيت" : "—"}
                </div>
              </div>
            </div>

            {/* Active CDSS Alerts */}
            {activeAlerts.length > 0 && (
              <div
                style={{
                  backgroundColor: "#fef2f2",
                  border: "1px solid #fecaca",
                  borderRadius: 6,
                  padding: "10px 12px",
                  marginBottom: "14px",
                  fontSize: 11,
                }}
              >
                <div style={{ fontWeight: 800, color: "#991b1b", marginBottom: 4 }}>
                  إنذارات السلامة السريرية المسجّلة ({activeAlerts.length})
                </div>
                {activeAlerts.slice(-6).map((a, idx) => (
                  <div key={`${a.code}-${idx}`} style={{ color: "#7f1d1d", marginTop: 2 }}>
                    • <strong>{a.titleAr}:</strong> {a.messageAr}
                  </div>
                ))}
              </div>
            )}

            {/* Visits & Ultrasound Biometry Table */}
            <table
              style={{
                width: "100%",
                borderCollapse: "collapse",
                fontSize: 10.5,
                marginBottom: "18px",
              }}
            >
              <thead>
                <tr style={{ backgroundColor: "#1B3A5C", color: "#ffffff" }}>
                  <th style={{ padding: "6px 5px", border: "1px solid #cbd5e1" }}>التاريخ</th>
                  <th style={{ padding: "6px 5px", border: "1px solid #cbd5e1" }}>الأسبوع</th>
                  <th style={{ padding: "6px 5px", border: "1px solid #cbd5e1" }}>الضغط</th>
                  <th style={{ padding: "6px 5px", border: "1px solid #cbd5e1" }}>الوزن</th>
                  <th style={{ padding: "6px 5px", border: "1px solid #cbd5e1" }}>النبض (FHR)</th>
                  <th style={{ padding: "6px 5px", border: "1px solid #cbd5e1" }}>EFW (جم)</th>
                  <th style={{ padding: "6px 5px", border: "1px solid #cbd5e1" }}>AFI / المشيمة</th>
                  <th style={{ padding: "6px 5px", border: "1px solid #cbd5e1" }}>البول / Hb</th>
                  <th style={{ padding: "6px 5px", border: "1px solid #cbd5e1" }}>السكر (ص/2س)</th>
                </tr>
              </thead>
              <tbody>
                {care.visits.length === 0 ? (
                  <tr>
                    <td
                      colSpan={9}
                      style={{
                        textAlign: "center",
                        padding: "14px",
                        border: "1px solid #cbd5e1",
                        color: "#64748b",
                      }}
                    >
                      لا توجد زيارات مسجّلة بعد.
                    </td>
                  </tr>
                ) : (
                  care.visits.map((v) => (
                    <tr key={v.id} style={{ backgroundColor: "#ffffff" }}>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        {new Date(v.visitDate).toLocaleDateString("ar-LY")}
                      </td>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center", fontWeight: 700 }}>
                        W{v.gestationalWeek ?? "—"}
                      </td>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center", direction: "ltr" }}>
                        {v.bloodPressureSys && v.bloodPressureDia
                          ? `${v.bloodPressureSys}/${v.bloodPressureDia}`
                          : "—"}
                      </td>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        {v.weight ? `${v.weight} kg` : "—"}
                      </td>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        {v.fetalHeartRate ?? "—"}
                      </td>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center", fontWeight: 700 }}>
                        {v.efwGrams ? `${v.efwGrams} g` : "—"}
                      </td>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        {v.afiCm ? `${v.afiCm} cm` : "—"}
                        {v.placentaPosition
                          ? ` • ${PLACENTA_AR[v.placentaPosition] || v.placentaPosition}`
                          : ""}
                      </td>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        P:{v.urineProtein || "—"} / G:{v.urineGlucose || "—"}
                        {v.hemoglobin ? ` • Hb:${v.hemoglobin}` : ""}
                      </td>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center", direction: "ltr" }}>
                        {v.fastingGlucoseMgDl || "—"} / {v.ogtt2hMgDl || "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>

            {/* Signature Block */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: "24px",
                marginTop: "24px",
                paddingTop: "12px",
                borderTop: "1px solid #cbd5e1",
                fontSize: 11,
                color: "#334155",
              }}
            >
              <div>
                <div style={{ fontWeight: 700, color: "#1B3A5C" }}>
                  توقيع استشاري / طبيب النساء والولادة
                </div>
                <div style={{ marginTop: 22, borderBottom: "1px dashed #64748b" }} />
              </div>
              <div>
                <div style={{ fontWeight: 700, color: "#1B3A5C" }}>
                  ختم المؤسسة / القسم
                </div>
                <div style={{ marginTop: 22, borderBottom: "1px dashed #64748b" }} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
