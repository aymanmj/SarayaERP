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
      className="min-h-screen bg-slate-100 py-6 px-4 print:bg-white print:p-0"
      dir="rtl"
    >
      <style>{`
        @page {
          size: A4;
          margin: 10mm;
        }
        @media print {
          .no-print { display: none !important; }
          body { background: #ffffff !important; }
        }
      `}</style>

      {/* Screen Action Bar */}
      <div className="no-print max-w-[210mm] mx-auto mb-4 flex items-center justify-between bg-white border border-slate-200 rounded-xl px-4 py-3 shadow-sm">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 text-sm font-semibold hover:bg-slate-50 cursor-pointer"
        >
          <ArrowRight className="w-4 h-4" />
          <span>عودة للنموذج</span>
        </button>
        <div className="flex items-center gap-3">
          {!data.completedAt && (
            <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
              مسودة غير موثقة
            </span>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-teal-700 text-white text-sm font-bold hover:bg-teal-800 cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>طباعة ورقة الخروج</span>
          </button>
        </div>
      </div>

      {/* Printable A4 Sheet */}
      <article className="saraya-print-sheet max-w-[210mm] min-h-[285mm] mx-auto bg-white border border-slate-200 shadow-lg rounded-xl overflow-hidden flex flex-col print:shadow-none print:border-0 print:rounded-none">
        <div
          style={{
            height: 5,
            width: "100%",
            background: "linear-gradient(90deg, #0f766e, #14b8a6, #0f172a)",
          }}
        />

        <div className="p-8 flex-1 flex flex-col">
          {/* Header */}
          <header className="flex items-start justify-between border-b-2 border-teal-700 pb-4 mb-5 gap-6">
            <div className="flex items-center gap-4">
              {org?.logoUrl ? (
                <img
                  src={org.logoUrl}
                  alt="Logo"
                  className="w-16 h-16 object-contain border border-slate-200 rounded-lg p-1 bg-white"
                />
              ) : (
                <div className="w-16 h-16 rounded-xl bg-teal-700 text-white flex items-center justify-center font-extrabold text-2xl">
                  ✚
                </div>
              )}
              <div>
                <h1 className="text-2xl font-extrabold text-slate-900">
                  {orgNameAr}
                </h1>
                {orgNameEn && (
                  <div
                    className="text-xs font-bold text-teal-800 uppercase tracking-wide mt-0.5"
                    dir="ltr"
                    style={{ textAlign: "right" }}
                  >
                    {orgNameEn}
                  </div>
                )}
                <div className="text-xs text-slate-600 mt-1 space-x-2 space-x-reverse">
                  {org?.address && <span>{org.address}</span>}
                  {org?.phone && (
                    <span dir="ltr" className="inline-block">
                      | {org.phone}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="text-left min-w-[180px]">
              <div className="text-xs text-slate-500 space-y-1">
                <div>
                  <span className="font-semibold">التاريخ:</span>{" "}
                  <span dir="ltr" className="font-mono font-bold text-slate-800">
                    {formatDateDmy(data.dischargeDate)}
                  </span>
                </div>
                <div>
                  <span className="font-semibold">الرقم الإشاري:</span>{" "}
                  <span dir="ltr" className="font-mono font-bold text-slate-800">
                    {refCode}
                  </span>
                </div>
                {(data.departmentName || data.wardName) && (
                  <div>
                    <span className="font-semibold">القسم:</span>{" "}
                    <span className="font-semibold text-slate-800">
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
          <div className="text-center mb-5">
            <h2 className="inline-block text-2xl font-extrabold text-slate-900 border-b-2 border-teal-700 px-6 pb-1">
              ورقـــــة خـــــروج &nbsp;·&nbsp; Discharge Paper
            </h2>
          </div>

          {/* Structured Patient & Stay Grid */}
          <section
            className="border-2 border-slate-800 rounded-lg overflow-hidden mb-5 text-xs"
            dir="ltr"
          >
            <div className="grid grid-cols-12 border-b border-slate-400">
              <div className="col-span-7 flex border-r border-slate-400">
                <span className="bg-slate-100 font-bold text-slate-800 px-3 py-2 w-28 border-r border-slate-300 shrink-0">
                  Name:
                </span>
                <span className="px-3 py-2 font-bold text-slate-900 text-sm">
                  {data.patient?.fullName || "—"}
                </span>
              </div>
              <div className="col-span-5 flex">
                <span className="bg-slate-100 font-bold text-slate-800 px-3 py-2 w-32 border-r border-slate-300 shrink-0">
                  Admission Date:
                </span>
                <span className="px-3 py-2 font-mono font-bold text-slate-900">
                  {formatDateDmy(data.admissionDate)}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-12 border-b border-slate-400">
              <div className="col-span-7 flex border-r border-slate-400">
                <span className="bg-slate-100 font-bold text-slate-800 px-3 py-2 w-28 border-r border-slate-300 shrink-0">
                  Age / Gender:
                </span>
                <span className="px-3 py-2 font-semibold text-slate-900">
                  {computeAgeText(data.patient?.dateOfBirth)} &nbsp;|&nbsp;{" "}
                  {formatGenderCode(data.patient?.gender)}
                </span>
              </div>
              <div className="col-span-5 flex">
                <span className="bg-slate-100 font-bold text-slate-800 px-3 py-2 w-32 border-r border-slate-300 shrink-0">
                  Discharge Date:
                </span>
                <span className="px-3 py-2 font-mono font-bold text-slate-900">
                  {formatDateDmy(data.dischargeDate)}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-12">
              <div className="col-span-7 flex border-r border-slate-400">
                <span className="bg-slate-100 font-bold text-slate-800 px-3 py-2 w-28 border-r border-slate-300 shrink-0">
                  Length of Stay:
                </span>
                <span className="px-3 py-2 font-semibold text-slate-900">
                  {data.lengthOfStay ?? 0} Day(s)
                </span>
              </div>
              <div className="col-span-5 flex">
                <span className="bg-slate-100 font-bold text-slate-800 px-3 py-2 w-32 border-r border-slate-300 shrink-0">
                  File NO:
                </span>
                <span className="px-3 py-2 font-mono font-extrabold text-teal-900">
                  {data.patient?.mrn || String(data.admissionId)}
                </span>
              </div>
            </div>
          </section>

          {/* Clinical Sections */}
          <div className="space-y-4 text-sm text-slate-900 flex-1" dir="ltr">
            <div className="flex items-baseline gap-2 border-b border-slate-200 pb-2">
              <span className="font-extrabold text-slate-900 underline decoration-teal-700 underline-offset-4">
                Consultant:
              </span>
              <span className="font-bold text-slate-800">
                {data.consultantName || "—"}
              </span>
            </div>

            <div>
              <div className="font-extrabold text-slate-900 underline decoration-teal-700 underline-offset-4 mb-1.5">
                Case Summary:
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 whitespace-pre-wrap leading-relaxed text-xs font-medium text-slate-800">
                {data.hospitalCourse || "—"}
                {data.significantFindings
                  ? `\n\nSignificant Findings:\n${data.significantFindings}`
                  : ""}
              </div>
            </div>

            <div>
              <div className="font-extrabold text-slate-900 underline decoration-teal-700 underline-offset-4 mb-1.5">
                Diagnosis:
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 whitespace-pre-wrap leading-relaxed text-xs font-semibold text-slate-900">
                {data.dischargeDiagnosis || data.admissionDiagnosis || "—"}
              </div>
            </div>

            <div>
              <div className="font-extrabold text-slate-900 underline decoration-teal-700 underline-offset-4 mb-1.5">
                Recommendation On Discharge:
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1.5 text-slate-800">
                {medications.length > 0 ? (
                  <ul className="list-disc pl-5 space-y-1">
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
                  <div>No discharge medications listed.</div>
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
                  <div className="text-rose-800">
                    <strong>Warning Signs:</strong> {data.warningSignsToWatch}
                  </div>
                )}
              </div>
            </div>

            {/* Operations */}
            <div>
              <div className="font-extrabold text-slate-900 underline decoration-teal-700 underline-offset-4 mb-1.5">
                Operations:
              </div>
              {procedures.length > 0 ? (
                <table className="w-full border border-slate-400 text-xs border-collapse">
                  <thead>
                    <tr className="bg-teal-50 text-teal-900">
                      <th className="border border-slate-300 px-3 py-1.5 text-left w-16">
                        Op.
                      </th>
                      <th className="border border-slate-300 px-3 py-1.5 text-left">
                        Procedure / Operation
                      </th>
                      <th className="border border-slate-300 px-3 py-1.5 text-left w-32">
                        Date
                      </th>
                      <th className="border border-slate-300 px-3 py-1.5 text-left">
                        Notes
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {procedures.map((proc, idx) => (
                      <tr key={idx}>
                        <td className="border border-slate-300 px-3 py-1.5 font-mono">
                          #{idx + 1}
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 font-bold">
                          {proc.name}
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 font-mono">
                          {formatDateDmy(proc.date)}
                        </td>
                        <td className="border border-slate-300 px-3 py-1.5 text-slate-700">
                          {proc.notes || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="border border-slate-300 rounded px-3 py-2 text-xs text-slate-500">
                  None recorded / لا توجد عمليات مسجلة
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2 pt-1 text-xs">
              <div className="flex items-baseline gap-2">
                <span className="font-extrabold text-slate-900 underline decoration-teal-700 underline-offset-4 shrink-0">
                  Next Appointment:
                </span>
                <span className="font-semibold text-slate-800">
                  {nextAppointmentLines.length > 0
                    ? nextAppointmentLines.join(" — ")
                    : "—"}
                </span>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="font-extrabold text-slate-900 underline decoration-teal-700 underline-offset-4 shrink-0">
                  Sick Leave:
                </span>
                <span className="font-bold text-slate-900">
                  {data.sickLeave || "—"}
                </span>
              </div>
            </div>
          </div>

          {/* Signatures */}
          <div className="mt-8 pt-6 border-t border-slate-300 grid grid-cols-3 gap-6 items-end text-xs">
            <div dir="ltr">
              <span className="font-extrabold text-slate-900">
                Doctor&apos;s Name:
              </span>{" "}
              <span className="font-bold text-slate-800">{doctorName}</span>
            </div>
            <div className="text-center">
              <div className="border-b border-dashed border-slate-500 h-8 mb-1" />
              <span className="font-semibold text-slate-600">
                Signature · توقيع الطبيب
              </span>
            </div>
            <div className="text-center">
              <div className="border border-dashed border-slate-400 rounded-lg h-12 flex items-center justify-center text-[10px] text-slate-500 font-semibold">
                ختم المصحة / Hospital Stamp
              </div>
            </div>
          </div>

          {/* Footer */}
          <footer className="mt-6 pt-3 border-t border-slate-200 flex items-center justify-between text-[10px] text-slate-500">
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
