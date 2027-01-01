import { useRef } from "react";
import { Printer, ShieldCheck, X } from "lucide-react";
import { printElement } from "@/utils/printElement";

export interface BirthNoticeBaby {
  id: number;
  gender: "MALE" | "FEMALE";
  weight?: number | string | null;
  length?: number | string | null;
  headCircumference?: number | string | null;
  birthTime: string;
  apgarScore1?: number | null;
  apgarScore5?: number | null;
  apgarScore10?: number | null;
  status?: string;
  vitaminKGiven?: boolean;
  bcgVaccineGiven?: boolean;
  nicuEncounterId?: number | null;
  generatedPatient?: {
    id: number;
    mrn: string;
    fullName: string;
  } | null;
}

export interface BirthNoticeData {
  id: number;
  encounterId: number;
  deliveryMethod: string;
  placentaDelivery?: string | null;
  perinealTear?: string | null;
  bloodLoss?: number | null;
  babyCount: number;
  pphAlertTriggered?: boolean;
  deliverySignedAt?: string | null;
  deliverySignatureHash?: string | null;
  deliverySignedBy?: { fullName?: string | null } | null;
  notes?: string | null;
  babies: BirthNoticeBaby[];
  encounter?: {
    admissionDate?: string | null;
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
      nationalId?: string | null;
      dateOfBirth?: string | null;
    } | null;
  } | null;
}

interface Props {
  delivery: BirthNoticeData;
  onClose: () => void;
}

const METHOD_AR: Record<string, string> = {
  NVD: "ولادة طبيعية (NVD)",
  ASSISTED_NVD: "ولادة طبيعية مساعدة",
  CS_ELECTIVE: "قيصرية اختيارية (Elective CS)",
  CS_EMERGENCY: "قيصرية طارئة (Emergency CS)",
  VBAC: "ولادة طبيعية بعد قيصرية (VBAC)",
};

const STATUS_AR: Record<string, string> = {
  ALIVE: "حي بصحة جيدة",
  NICU: "عناية مركزة لحديثي الولادة (NICU)",
  STILLBORN: "إملاص (Stillborn)",
};

export function BirthNoticePrintModal({ delivery, onClose }: Props) {
  const paperRef = useRef<HTMLDivElement>(null);

  const hospital = delivery.encounter?.hospital;
  const mother = delivery.encounter?.patient;
  const hospitalName =
    hospital?.displayNameAr ||
    hospital?.nameAr ||
    hospital?.nameEn ||
    "المؤسسة الطبية";

  const handlePrint = () => {
    if (!paperRef.current) return;
    printElement(
      paperRef.current,
      `إخطار ولادة رسمي — #${delivery.id}`,
      "portrait",
    );
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-label="إخطار الولادة الرسمي"
    >
      <div
        className="rounded-2xl shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden"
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
            معاينة إخطار الولادة الرسمي (A4)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-bold cursor-pointer"
              style={{ backgroundColor: "#0284c7", color: "#ffffff" }}
            >
              <Printer className="w-3.5 h-3.5" />
              طباعة الإخطار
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
              padding: "28px",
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
                paddingBottom: "14px",
                marginBottom: "18px",
              }}
            >
              <div>
                <div style={{ fontSize: 21, fontWeight: 800, color: "#1B3A5C" }}>
                  {hospitalName}
                </div>
                <div style={{ fontSize: 14, fontWeight: 700, color: "#0f172a", marginTop: 4 }}>
                  إخطار ولادة رسمي — Official Birth Notice
                </div>
                {(hospital?.city || hospital?.phone) && (
                  <div style={{ fontSize: 11, color: "#64748b", marginTop: 2 }}>
                    {[hospital.addressLine1Ar, hospital.city, hospital.phone]
                      .filter(Boolean)
                      .join(" • ")}
                  </div>
                )}
              </div>
              <div style={{ textAlign: "left", fontSize: 11, color: "#475569" }}>
                <div>رقم الإخطار: <strong>OB-{delivery.id}</strong></div>
                <div>رقم الزيارة: #{delivery.encounterId}</div>
                <div>تاريخ الإصدار: {new Date().toLocaleDateString("ar-LY")}</div>
              </div>
            </div>

            {/* Mother & Delivery Details */}
            <div
              style={{
                backgroundColor: "#f8fafc",
                border: "1px solid #cbd5e1",
                borderRadius: 6,
                padding: "14px",
                marginBottom: "16px",
                fontSize: 12,
              }}
            >
              <div
                style={{
                  fontWeight: 800,
                  color: "#1B3A5C",
                  marginBottom: 8,
                  borderBottom: "1px solid #e2e8f0",
                  paddingBottom: 4,
                }}
              >
                أولًا: بيانات الأم وتفاصيل الولادة
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(2, 1fr)",
                  gap: "10px",
                }}
              >
                <div>
                  <span style={{ color: "#64748b" }}>اسم الأم: </span>
                  <strong style={{ color: "#0f172a" }}>{mother?.fullName || "—"}</strong>
                </div>
                <div>
                  <span style={{ color: "#64748b" }}>رقم ملف الأم (MRN): </span>
                  <strong style={{ color: "#0f172a", direction: "ltr", display: "inline-block" }}>
                    {mother?.mrn || "—"}
                  </strong>
                </div>
                <div>
                  <span style={{ color: "#64748b" }}>الرقم الوطني: </span>
                  <strong>{mother?.nationalId || "—"}</strong>
                </div>
                <div>
                  <span style={{ color: "#64748b" }}>طريقة الولادة: </span>
                  <strong>
                    {METHOD_AR[delivery.deliveryMethod] || delivery.deliveryMethod}
                  </strong>
                </div>
                <div>
                  <span style={{ color: "#64748b" }}>عدد المواليد: </span>
                  <strong>{delivery.babyCount}</strong>
                </div>
                <div>
                  <span style={{ color: "#64748b" }}>فقدان الدم: </span>
                  <strong
                    style={{
                      color: delivery.pphAlertTriggered ? "#b91c1c" : "#0f172a",
                    }}
                  >
                    {delivery.bloodLoss != null ? `${delivery.bloodLoss} مل` : "—"}
                    {delivery.pphAlertTriggered ? " (إنذار PPH)" : ""}
                  </strong>
                </div>
              </div>
            </div>

            {/* Newborns Table */}
            <div style={{ marginBottom: "16px" }}>
              <div
                style={{
                  fontWeight: 800,
                  color: "#1B3A5C",
                  fontSize: 12,
                  marginBottom: 8,
                }}
              >
                ثانيًا: بيانات المواليد
              </div>
              <table
                style={{
                  width: "100%",
                  borderCollapse: "collapse",
                  fontSize: 11,
                }}
              >
                <thead>
                  <tr style={{ backgroundColor: "#1B3A5C", color: "#ffffff" }}>
                    <th style={{ padding: "7px 6px", border: "1px solid #cbd5e1" }}>#</th>
                    <th style={{ padding: "7px 6px", border: "1px solid #cbd5e1" }}>MRN المولود</th>
                    <th style={{ padding: "7px 6px", border: "1px solid #cbd5e1" }}>الجنس</th>
                    <th style={{ padding: "7px 6px", border: "1px solid #cbd5e1" }}>تاريخ/وقت الولادة</th>
                    <th style={{ padding: "7px 6px", border: "1px solid #cbd5e1" }}>الوزن / الطول / الرأس</th>
                    <th style={{ padding: "7px 6px", border: "1px solid #cbd5e1" }}>Apgar (1/5/10)</th>
                    <th style={{ padding: "7px 6px", border: "1px solid #cbd5e1" }}>الوقاية</th>
                    <th style={{ padding: "7px 6px", border: "1px solid #cbd5e1" }}>الحالة</th>
                  </tr>
                </thead>
                <tbody>
                  {delivery.babies.map((b, idx) => (
                    <tr key={b.id} style={{ backgroundColor: "#ffffff" }}>
                      <td style={{ padding: "6px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        {idx + 1}
                      </td>
                      <td style={{ padding: "6px", border: "1px solid #cbd5e1", textAlign: "center", direction: "ltr", fontWeight: 700 }}>
                        {b.generatedPatient?.mrn || "—"}
                      </td>
                      <td style={{ padding: "6px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        {b.gender === "MALE" ? "ذكر" : "أنثى"}
                      </td>
                      <td style={{ padding: "6px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        {new Date(b.birthTime).toLocaleString("ar-LY")}
                      </td>
                      <td style={{ padding: "6px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        {b.weight ? `${b.weight} كجم` : "—"} /{" "}
                        {b.length ? `${b.length} سم` : "—"} /{" "}
                        {b.headCircumference ? `${b.headCircumference} سم` : "—"}
                      </td>
                      <td style={{ padding: "6px", border: "1px solid #cbd5e1", textAlign: "center", direction: "ltr" }}>
                        {b.apgarScore1 ?? "—"} / {b.apgarScore5 ?? "—"} /{" "}
                        {b.apgarScore10 ?? "—"}
                      </td>
                      <td style={{ padding: "6px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        VitK: {b.vitaminKGiven ? "✓" : "✗"} | BCG:{" "}
                        {b.bcgVaccineGiven ? "✓" : "✗"}
                      </td>
                      <td
                        style={{
                          padding: "6px",
                          border: "1px solid #cbd5e1",
                          textAlign: "center",
                          fontWeight: 700,
                          color:
                            b.status === "STILLBORN"
                              ? "#991b1b"
                              : b.status === "NICU"
                                ? "#92400e"
                                : "#166534",
                        }}
                      >
                        {STATUS_AR[b.status || "ALIVE"] || b.status}
                        {b.nicuEncounterId ? ` (#${b.nicuEncounterId})` : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Cryptographic Safety Signature */}
            {delivery.deliverySignedAt && delivery.deliverySignatureHash && (
              <div
                style={{
                  backgroundColor: "#ecfdf5",
                  border: "1px solid #6ee7b7",
                  borderRadius: 6,
                  padding: "10px 12px",
                  marginBottom: "18px",
                  fontSize: 11,
                  color: "#065f46",
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                }}
              >
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <div>
                  <div style={{ fontWeight: 700 }}>
                    موقّع إلكترونيًا وفق معيار سلامة الولادة — بواسطة:{" "}
                    {delivery.deliverySignedBy?.fullName || "طبيب معتمد"} (
                    {new Date(delivery.deliverySignedAt).toLocaleString("ar-LY")})
                  </div>
                  <div style={{ direction: "ltr", fontFamily: "monospace", fontSize: 10 }}>
                    SHA-256: {delivery.deliverySignatureHash}
                  </div>
                </div>
              </div>
            )}

            {/* Signatures */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, 1fr)",
                gap: "18px",
                marginTop: "28px",
                paddingTop: "12px",
                borderTop: "1px solid #cbd5e1",
                fontSize: 11,
                color: "#334155",
              }}
            >
              <div>
                <div style={{ fontWeight: 700, color: "#1B3A5C" }}>الطبيب المولّد</div>
                <div style={{ marginTop: 24, borderBottom: "1px dashed #64748b" }} />
              </div>
              <div>
                <div style={{ fontWeight: 700, color: "#1B3A5C" }}>القابلة / التمريض</div>
                <div style={{ marginTop: 24, borderBottom: "1px dashed #64748b" }} />
              </div>
              <div>
                <div style={{ fontWeight: 700, color: "#1B3A5C" }}>ختم المؤسسة</div>
                <div style={{ marginTop: 24, borderBottom: "1px dashed #64748b" }} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
