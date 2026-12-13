// src/pages/DischargePaperPrintPage.tsx
// ورقة خروج طبية موحدة للطباعة — A4 معزولة الألوان عن الثيم الداكن

import { useParams, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "../api/apiClient";
import type { OrganizationSettings } from "../types/organization";
import { Loader2, Printer, ArrowRight } from "lucide-react";

type ProcedureItem = {
  name?: string;
  date?: string;
  notes?: string;
};

type MedicationItem = {
  text?: string;
  name?: string;
  dose?: string;
  frequency?: string;
  duration?: string;
};

type DischargeSummaryPrintData = {
  id?: number;
  isDraft?: boolean;
  admissionId: number;
  encounterId: number;
  admissionDate: string;
  dischargeDate: string;
  lengthOfStay: number;
  admissionDiagnosis?: string;
  dischargeDiagnosis?: string;
  consultantName?: string | null;
  doctorName?: string | null;
  hospitalCourse?: string;
  significantFindings?: string | null;
  proceduresPerformed?: ProcedureItem[] | null;
  dischargeMedications?: MedicationItem[] | null;
  followUpInstructions?: string | null;
  followUpDate?: string | null;
  followUpDoctor?: string | null;
  sickLeave?: string | null;
  activityRestrictions?: string | null;
  dietInstructions?: string | null;
  warningSignsToWatch?: string | null;
  completedAt?: string | null;
  createdBy?: { fullName?: string | null } | null;
  patient?: {
    fullName?: string | null;
    mrn?: string | null;
    gender?: string | null;
    dateOfBirth?: string | null;
  } | null;
  wardName?: string | null;
  departmentName?: string | null;
};

function formatDateDmy(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function computeAgeText(dobIso?: string | null): string {
  if (!dobIso) return "—";
  const dob = new Date(dobIso);
  if (Number.isNaN(dob.getTime())) return "—";
  const now = new Date();
  let age = now.getFullYear() - dob.getFullYear();
  const monthDiff = now.getMonth() - dob.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < dob.getDate())) {
    age--;
  }
  if (age <= 0) {
    const months = Math.max(
      1,
      (now.getFullYear() - dob.getFullYear()) * 12 +
        (now.getMonth() - dob.getMonth()),
    );
    return `${months} Months`;
  }
  return `${age} Years`;
}

function formatGenderCode(gender?: string | null): string {
  if (!gender) return "—";
  const normalized = gender.toUpperCase();
  if (normalized === "FEMALE") return "F · أنثى";
  if (normalized === "MALE") return "M · ذكر";
  return gender;
}

export default function DischargePaperPrintPage() {
  const { admissionId } = useParams();
  const navigate = useNavigate();
  const numericAdmissionId = Number(admissionId);

  const { data, isLoading, isError } = useQuery({
    queryKey: ["dischargeSummaryPrint", numericAdmissionId],
    queryFn: async () => {
      const res = await apiClient.get<DischargeSummaryPrintData>(
        `/discharge-summary/admission/${numericAdmissionId}`,
      );
      return res.data;
    },
    enabled: !!numericAdmissionId,
    retry: 1,
  });

  const { data: org } = useQuery({
    queryKey: ["organizationSettings"],
    queryFn: async () => {
      const res = await apiClient.get<OrganizationSettings>(
        "/settings/organization",
      );
      return res.data;
    },
    staleTime: Infinity,
  });

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-700">
        <Loader2 className="w-8 h-8 animate-spin text-teal-600" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 text-rose-700 font-bold gap-3">
        <span>تعذر تحميل ورقة الخروج الطبية</span>
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="px-4 py-2 rounded-lg bg-slate-800 text-white text-sm cursor-pointer"
        >
          رجوع
        </button>
      </div>
    );
  }

  const orgNameAr =
    org?.displayNameAr || org?.legalNameAr || org?.displayName || "المستشفى";
  const orgNameEn =
    org?.displayNameEn && org.displayNameEn.trim() !== orgNameAr.trim()
      ? org.displayNameEn.trim()
      : "";
  const procedures = Array.isArray(data.proceduresPerformed)
    ? data.proceduresPerformed.filter((p) => p && p.name)
    : [];
  const medications = Array.isArray(data.dischargeMedications)
    ? data.dischargeMedications
    : [];
  const nextAppointmentLines = [
    data.followUpDate ? formatDateDmy(data.followUpDate) : "",
    data.followUpDoctor || "",
    data.followUpInstructions || "",
  ].filter(Boolean);
  const doctorName =
    data.doctorName || data.createdBy?.fullName || "الطبيب المعالج";
  const refCode = data.id
    ? `DS-${data.id}`
    : `ADM-${data.admissionId || numericAdmissionId}`;

  return (
    <div
      className="saraya-print-canvas min-h-screen py-5 px-4 print:bg-white print:p-0"
      style={{ backgroundColor: "#e2e8f0", color: "#0f172a" }}
      dir="rtl"
    >
      <style>{`
        @page {
          size: A4 portrait;
          margin: 8mm;
        }
        @media print {
          .no-print { display: none !important; }
          body { background: #ffffff !important; margin: 0 !important; padding: 0 !important; }
        }
      `}</style>

      {/* Screen Action Bar */}
      <div
        className="no-print max-w-[210mm] mx-auto mb-4 flex items-center justify-between rounded-xl px-4 py-3 shadow-sm"
        style={{ backgroundColor: "#ffffff", border: "1px solid #cbd5e1", color: "#0f172a" }}
      >
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-bold cursor-pointer"
          style={{ backgroundColor: "#ffffff", color: "#0f172a", border: "1px solid #cbd5e1" }}
        >
          <ArrowRight className="w-4 h-4" />
          <span>عودة للنموذج</span>
        </button>
        <div className="flex items-center gap-3">
          {!data.completedAt && (
            <span
              className="text-xs font-bold px-2.5 py-1 rounded-full"
              style={{ backgroundColor: "#fef3c7", color: "#92400e", border: "1px solid #f59e0b" }}
            >
              مسودة غير موثقة
            </span>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 px-5 py-2 rounded-lg text-sm font-bold cursor-pointer"
            style={{ backgroundColor: "#0f766e", color: "#ffffff" }}
          >
            <Printer className="w-4 h-4" />
            <span>طباعة ورقة الخروج</span>
          </button>
        </div>
      </div>

      {/* Printable A4 Sheet */}
      <article className="saraya-print-sheet max-w-[210mm] mx-auto bg-white border border-slate-200 shadow-lg rounded-xl overflow-hidden flex flex-col print:min-h-0 print:shadow-none print:border-0 print:rounded-none">
        <div
          style={{
            height: 4,
            width: "100%",
            background: "linear-gradient(90deg, #0f766e, #14b8a6, #0f172a)",
          }}
        />

        <div className="p-6 print:px-2 print:py-1 flex-1 flex flex-col">
          {/* Header */}
          <header
            className="print-header flex items-start justify-between pb-3 mb-3 gap-4"
            style={{ borderBottom: "2px solid #0f766e" }}
          >
            <div className="flex items-center gap-3">
              {org?.logoUrl ? (
                <img
                  src={org.logoUrl}
                  alt="Logo"
                  className="w-14 h-14 object-contain border border-slate-200 rounded-lg p-1 bg-white"
                />
              ) : (
                <div
                  className="w-14 h-14 rounded-xl flex items-center justify-center font-extrabold text-xl"
                  style={{ backgroundColor: "#0f766e", color: "#ffffff" }}
                >
                  ✚
                </div>
              )}
              <div>
                <h1 className="text-xl font-extrabold" style={{ color: "#0f172a" }}>
                  {orgNameAr}
                </h1>
                {orgNameEn && (
                  <div
                    className="text-[11px] font-bold uppercase tracking-wide mt-0.5"
                    dir="ltr"
                    style={{ textAlign: "right", color: "#115e59" }}
                  >
                    {orgNameEn}
                  </div>
                )}
                <div className="text-[11px] mt-0.5 space-x-2 space-x-reverse" style={{ color: "#475569" }}>
                  {org?.address && <span>{org.address}</span>}
                  {org?.phone && (
                    <span dir="ltr" className="inline-block">
                      | {org.phone}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="text-left min-w-[175px]">
              <div className="text-[11px] space-y-0.5" style={{ color: "#475569" }}>
                <div>
                  <span className="font-semibold">التاريخ:</span>{" "}
                  <span dir="ltr" className="font-mono font-bold" style={{ color: "#0f172a" }}>
                    {formatDateDmy(data.dischargeDate)}
                  </span>
                </div>
                <div>
                  <span className="font-semibold">الرقم الإشاري:</span>{" "}
                  <span dir="ltr" className="font-mono font-bold" style={{ color: "#0f172a" }}>
                    {refCode}
                  </span>
                </div>
                {(data.departmentName || data.wardName) && (
                  <div>
                    <span className="font-semibold">القسم:</span>{" "}
                    <span className="font-semibold" style={{ color: "#0f172a" }}>
                      {[data.departmentName, data.wardName]
                        .filter(Boolean)
                        .join(" — ")}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </header>

          {/* Document Title */}
          <div className="text-center mb-3.5">
            <h2
              className="inline-block text-xl font-extrabold px-5 pb-1"
              style={{ color: "#0f172a", borderBottom: "2px solid #0f766e" }}
            >
              ورقـــــة خـــــروج &nbsp;·&nbsp; Discharge Paper
            </h2>
          </div>

          {/* Structured Patient & Stay Grid */}
          <section
            className="rounded-lg overflow-hidden mb-3.5 text-xs saraya-print-avoid-break"
            style={{ border: "1.5px solid #0f172a" }}
            dir="ltr"
          >
            <div className="grid grid-cols-12" style={{ borderBottom: "1px solid #94a3b8" }}>
              <div className="col-span-7 flex" style={{ borderRight: "1px solid #94a3b8" }}>
                <span
                  className="font-bold px-3 py-1.5 w-28 shrink-0"
                  style={{ backgroundColor: "#f1f5f9", color: "#1e293b", borderRight: "1px solid #cbd5e1" }}
                >
                  Name:
                </span>
                <span className="px-3 py-1.5 font-bold text-sm" style={{ color: "#0f172a" }}>
                  {data.patient?.fullName || "—"}
                </span>
              </div>
              <div className="col-span-5 flex">
                <span
                  className="font-bold px-3 py-1.5 w-32 shrink-0"
                  style={{ backgroundColor: "#f1f5f9", color: "#1e293b", borderRight: "1px solid #cbd5e1" }}
                >
                  Admission Date:
                </span>
                <span className="px-3 py-1.5 font-mono font-bold" style={{ color: "#0f172a" }}>
                  {formatDateDmy(data.admissionDate)}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-12" style={{ borderBottom: "1px solid #94a3b8" }}>
              <div className="col-span-7 flex" style={{ borderRight: "1px solid #94a3b8" }}>
                <span
                  className="font-bold px-3 py-1.5 w-28 shrink-0"
                  style={{ backgroundColor: "#f1f5f9", color: "#1e293b", borderRight: "1px solid #cbd5e1" }}
                >
                  Age / Gender:
                </span>
                <span className="px-3 py-1.5 font-semibold" style={{ color: "#0f172a" }}>
                  {computeAgeText(data.patient?.dateOfBirth)} &nbsp;|&nbsp;{" "}
                  {formatGenderCode(data.patient?.gender)}
                </span>
              </div>
              <div className="col-span-5 flex">
                <span
                  className="font-bold px-3 py-1.5 w-32 shrink-0"
                  style={{ backgroundColor: "#f1f5f9", color: "#1e293b", borderRight: "1px solid #cbd5e1" }}
                >
                  Discharge Date:
                </span>
                <span className="px-3 py-1.5 font-mono font-bold" style={{ color: "#0f172a" }}>
                  {formatDateDmy(data.dischargeDate)}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-12">
              <div className="col-span-7 flex" style={{ borderRight: "1px solid #94a3b8" }}>
                <span
                  className="font-bold px-3 py-1.5 w-28 shrink-0"
                  style={{ backgroundColor: "#f1f5f9", color: "#1e293b", borderRight: "1px solid #cbd5e1" }}
                >
                  Length of Stay:
                </span>
                <span className="px-3 py-1.5 font-semibold" style={{ color: "#0f172a" }}>
                  {data.lengthOfStay ?? 0} Day(s)
                </span>
              </div>
              <div className="col-span-5 flex">
                <span
                  className="font-bold px-3 py-1.5 w-32 shrink-0"
                  style={{ backgroundColor: "#f1f5f9", color: "#1e293b", borderRight: "1px solid #cbd5e1" }}
                >
                  File NO:
                </span>
                <span className="px-3 py-1.5 font-mono font-extrabold" style={{ color: "#115e59" }}>
                  {data.patient?.mrn || String(data.admissionId)}
                </span>
              </div>
            </div>
          </section>

          {/* Clinical Sections */}
          <div className="space-y-2.5 text-sm flex-1" style={{ color: "#0f172a" }} dir="ltr">
            <div className="flex items-baseline gap-2 pb-1.5" style={{ borderBottom: "1px solid #e2e8f0" }}>
              <span className="font-extrabold underline decoration-teal-700 underline-offset-4" style={{ color: "#0f172a" }}>
                Consultant:
              </span>
              <span className="font-bold" style={{ color: "#1e293b" }}>
                {data.consultantName || "—"}
              </span>
            </div>

            <div>
              <div className="font-extrabold underline decoration-teal-700 underline-offset-4 mb-1" style={{ color: "#0f172a" }}>
                Case Summary:
              </div>
              <div
                className="rounded-lg p-2.5 whitespace-pre-wrap leading-relaxed text-xs font-medium"
                style={{ backgroundColor: "#f8fafc", border: "1px solid #cbd5e1", color: "#0f172a" }}
              >
                {data.hospitalCourse || "—"}
                {data.significantFindings
                  ? `\n\nSignificant Findings:\n${data.significantFindings}`
                  : ""}
              </div>
            </div>

            <div>
              <div className="font-extrabold underline decoration-teal-700 underline-offset-4 mb-1" style={{ color: "#0f172a" }}>
                Diagnosis:
              </div>
              <div
                className="rounded-lg p-2.5 whitespace-pre-wrap leading-relaxed text-xs font-semibold"
                style={{ backgroundColor: "#f8fafc", border: "1px solid #cbd5e1", color: "#0f172a" }}
              >
                {data.dischargeDiagnosis || data.admissionDiagnosis || "—"}
              </div>
            </div>

            <div>
              <div className="font-extrabold underline decoration-teal-700 underline-offset-4 mb-1" style={{ color: "#0f172a" }}>
                Recommendation On Discharge:
              </div>
              <div
                className="rounded-lg p-2.5 text-xs space-y-1"
                style={{ backgroundColor: "#f8fafc", border: "1px solid #cbd5e1", color: "#0f172a" }}
              >
                {medications.length > 0 ? (
                  <ul className="list-disc pl-5 space-y-0.5">
                    {medications.map((med, idx) => (
                      <li key={idx} className="font-semibold">
                        {med.text ||
                          [med.name, med.dose, med.frequency, med.duration]
                            .filter(Boolean)
                            .join(" — ")}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div style={{ color: "#475569" }}>No discharge medications listed.</div>
                )}
                {data.dietInstructions && (
                  <div>
                    <strong>Diet:</strong> {data.dietInstructions}
                  </div>
                )}
                {data.activityRestrictions && (
                  <div>
                    <strong>Activity:</strong> {data.activityRestrictions}
                  </div>
                )}
                {data.warningSignsToWatch && (
                  <div style={{ color: "#9f1239" }}>
                    <strong>Warning Signs:</strong> {data.warningSignsToWatch}
                  </div>
                )}
              </div>
            </div>

            {/* Operations */}
            <div className="saraya-print-avoid-break">
              <div className="font-extrabold underline decoration-teal-700 underline-offset-4 mb-1" style={{ color: "#0f172a" }}>
                Operations:
              </div>
              {procedures.length > 0 ? (
                <table className="w-full text-xs border-collapse" style={{ border: "1px solid #64748b" }}>
                  <thead>
                    <tr style={{ backgroundColor: "#e6f4f1", color: "#0f172a" }}>
                      <th className="px-3 py-1.5 text-left w-14" style={{ border: "1px solid #cbd5e1" }}>
                        Op.
                      </th>
                      <th className="px-3 py-1.5 text-left" style={{ border: "1px solid #cbd5e1" }}>
                        Procedure / Operation
                      </th>
                      <th className="px-3 py-1.5 text-left w-28" style={{ border: "1px solid #cbd5e1" }}>
                        Date
                      </th>
                      <th className="px-3 py-1.5 text-left" style={{ border: "1px solid #cbd5e1" }}>
                        Notes
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {procedures.map((proc, idx) => (
                      <tr key={idx}>
                        <td className="px-3 py-1 font-mono" style={{ border: "1px solid #cbd5e1", color: "#0f172a" }}>
                          #{idx + 1}
                        </td>
                        <td className="px-3 py-1 font-bold" style={{ border: "1px solid #cbd5e1", color: "#0f172a" }}>
                          {proc.name}
                        </td>
                        <td className="px-3 py-1 font-mono" style={{ border: "1px solid #cbd5e1", color: "#0f172a" }}>
                          {formatDateDmy(proc.date)}
                        </td>
                        <td className="px-3 py-1" style={{ border: "1px solid #cbd5e1", color: "#334155" }}>
                          {proc.notes || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div
                  className="rounded px-3 py-1.5 text-xs font-medium"
                  style={{ border: "1px solid #cbd5e1", backgroundColor: "#f8fafc", color: "#475569" }}
                >
                  None recorded / لا توجد عمليات مسجلة
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-1.5 pt-1 text-xs saraya-print-avoid-break">
              <div className="flex items-baseline gap-2">
                <span className="font-extrabold underline decoration-teal-700 underline-offset-4 shrink-0" style={{ color: "#0f172a" }}>
                  Next Appointment:
                </span>
                <span className="font-semibold" style={{ color: "#1e293b" }}>
                  {nextAppointmentLines.length > 0
                    ? nextAppointmentLines.join(" — ")
                    : "—"}
                </span>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="font-extrabold underline decoration-teal-700 underline-offset-4 shrink-0" style={{ color: "#0f172a" }}>
                  Sick Leave:
                </span>
                <span className="font-bold" style={{ color: "#0f172a" }}>
                  {data.sickLeave || "—"}
                </span>
              </div>
            </div>
          </div>

          {/* Signatures */}
          <div
            className="mt-5 pt-4 grid grid-cols-3 gap-6 items-end text-xs saraya-print-avoid-break"
            style={{ borderTop: "1px solid #cbd5e1" }}
          >
            <div dir="ltr">
              <span className="font-extrabold" style={{ color: "#0f172a" }}>
                Doctor&apos;s Name:
              </span>{" "}
              <span className="font-bold" style={{ color: "#1e293b" }}>{doctorName}</span>
            </div>
            <div className="text-center">
              <div className="h-7 mb-1" style={{ borderBottom: "1px dashed #64748b" }} />
              <span className="font-semibold" style={{ color: "#475569" }}>
                Signature · توقيع الطبيب
              </span>
            </div>
            <div className="text-center">
              <div
                className="rounded-lg h-11 flex items-center justify-center text-[10px] font-semibold"
                style={{ border: "1px dashed #94a3b8", color: "#475569" }}
              >
                ختم المصحة / Hospital Stamp
              </div>
            </div>
          </div>

          {/* Footer */}
          <footer
            className="print-footer mt-4 pt-2 flex items-center justify-between text-[10px] saraya-print-avoid-break"
            style={{ borderTop: "1px solid #cbd5e1", color: "#475569" }}
          >
            <span>
              صادر عن نظام السرايا الطبي &nbsp;•&nbsp; Generated by Saraya
              Medical System
            </span>
            <span dir="ltr">{formatDateDmy(new Date().toISOString())}</span>
          </footer>
        </div>
      </article>
    </div>
  );
}
