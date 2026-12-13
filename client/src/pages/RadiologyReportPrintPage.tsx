// src/pages/RadiologyReportPrintPage.tsx

import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { apiClient } from "../api/apiClient";
import { Printer, ArrowRight } from "lucide-react";
import type { OrganizationSettings } from "../types/organization";
import { formatDate } from "@/lib/utils";

type RadiologyOrderData = {
  id: number;
  status: string;
  reportStatus?: string | null;
  reportText: string | null;
  indicationText?: string | null;
  techniqueText?: string | null;
  findingsText?: string | null;
  impressionText?: string | null;
  biradsScore?: string | null;
  isCriticalFinding?: boolean;
  dicomAccessionNumber?: string | null;
  reportedAt: string | null;
  signedAt?: string | null;
  signatureHash?: string | null;
  signedBy?: { fullName: string } | null;
  reportedBy?: { fullName: string } | null;
  addenda?: Array<{
    id: number;
    addendumNumber: number;
    reason: string;
    addendumText: string;
    signedAt: string;
    author?: { fullName: string } | null;
  }>;
  study: { name: string; bodyPart: string | null; modality: string | null };
  order: {
    id: number;
    createdAt: string;
    patient: {
      fullName: string;
      mrn: string;
      dateOfBirth: string | null;
      gender: string | null;
    };
    orderedBy: { fullName: string };
  };
};

function calculateAge(dob: string | null) {
  if (!dob) return "";
  const diff = Date.now() - new Date(dob).getTime();
  const ageDate = new Date(diff);
  return Math.abs(ageDate.getUTCFullYear() - 1970);
}

// Local formatDate removed

export default function RadiologyReportPrintPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<RadiologyOrderData | null>(null);
  const [org, setOrg] = useState<OrganizationSettings | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      try {
        const [resOrder, resOrg] = await Promise.all([
          apiClient.get<RadiologyOrderData>(`/radiology/orders/${id}`),
          apiClient.get<OrganizationSettings>("/settings/organization"),
        ]);
        setData(resOrder.data);
        setOrg(resOrg.data);
      } catch (err) {
        console.error(err);
        alert("فشل تحميل التقرير.");
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [id]);

  if (loading) return <div className="p-10 text-center">Loading Report...</div>;
  if (!data)
    return (
      <div className="p-10 text-center text-red-500">Report Not Found</div>
    );

  const orgNameAr =
    org?.displayNameAr?.trim() ||
    org?.legalNameAr?.trim() ||
    org?.displayName?.trim() ||
    "";
  const orgNameEn =
    org?.displayNameEn?.trim() ||
    org?.legalNameEn?.trim() ||
    org?.displayName?.trim() ||
    "";
  const showDistinctEn =
    Boolean(orgNameEn) && orgNameEn.trim() !== orgNameAr.trim();

  return (
    <div
      className="saraya-print-canvas min-h-screen p-4 md:p-6 flex flex-col items-center overflow-auto print:bg-white print:p-0"
      style={{ backgroundColor: "#e2e8f0", color: "#0f172a" }}
    >
      {/* Top Action Bar */}
      <div
        className="print:hidden w-[210mm] max-w-full mb-4 flex items-center justify-between gap-3 px-4 py-3 rounded-xl shadow-sm"
        dir="rtl"
        style={{
          backgroundColor: "#ffffff",
          border: "1px solid #cbd5e1",
          color: "#0f172a",
          fontFamily: "'Cairo', 'Noto Sans Arabic', system-ui, sans-serif",
        }}
      >
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-bold cursor-pointer"
          style={{
            backgroundColor: "#ffffff",
            color: "#0f172a",
            border: "1px solid #cbd5e1",
          }}
        >
          <ArrowRight className="w-4 h-4" />
          <span>رجوع</span>
        </button>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-2 px-5 py-2 rounded-lg text-sm font-bold shadow-sm cursor-pointer"
          style={{ backgroundColor: "#0f766e", color: "#ffffff" }}
          title="Print Report"
        >
          <Printer className="w-4 h-4" />
          <span>طباعة التقرير</span>
        </button>
      </div>

      <div
        className="saraya-print-sheet w-[210mm] max-w-full min-h-[297mm] print:block print:w-full print:min-h-0 p-[15mm] print:p-0 shadow-2xl print:shadow-none relative flex flex-col"
        style={{
          backgroundColor: "#ffffff",
          color: "#0f172a",
          direction: "ltr",
          fontFamily: "'Cairo', 'Noto Sans Arabic', system-ui, sans-serif",
        }}
      >
        <div
          style={{
            height: "5px",
            width: "100%",
            background: "linear-gradient(90deg, #0f172a 0%, #0f766e 60%, #14b8a6 100%)",
            borderRadius: "9999px",
            marginBottom: "16px",
          }}
        />
        {/* Header (conditionally rendered) */}
        {org?.printHeaderFooter !== false ? (
          <header
            className="print-header flex justify-between items-center pb-4 mb-6"
            style={{ borderBottom: "2px solid #0f766e" }}
          >
            <div className="flex items-center gap-3">
              {org?.logoUrl && (
                <img
                  src={org.logoUrl}
                  alt="Logo"
                  className="h-14 w-14 object-contain rounded-lg p-1"
                  style={{ border: "1px solid #cbd5e1", backgroundColor: "#ffffff" }}
                />
              )}
              <div className="flex flex-col">
                {orgNameAr && (
                  <h1
                    dir="rtl"
                    style={{
                      fontSize: "18px",
                      fontWeight: 800,
                      color: "#115e59",
                      margin: 0,
                      textAlign: "left",
                      letterSpacing: 0,
                    }}
                  >
                    {orgNameAr}
                  </h1>
                )}
                {showDistinctEn && (
                  <div
                    style={{
                      fontSize: "13px",
                      fontWeight: 800,
                      color: "#0f172a",
                      letterSpacing: "0.4px",
                      textTransform: "uppercase",
                    }}
                  >
                    {orgNameEn}
                  </div>
                )}
                <span style={{ fontSize: "11px", color: "#334155" }}>
                  {org?.address}
                  {org?.address && org?.phone ? " • " : ""}
                  {org?.phone && <bdi dir="ltr">{org.phone}</bdi>}
                </span>
              </div>
            </div>
            <div className="text-right">
              <div style={{ fontSize: "18px", fontWeight: 800, color: "#115e59" }}>
                RADIOLOGY REPORT
              </div>
              <div dir="rtl" style={{ fontSize: "13px", fontWeight: 700, color: "#1e293b", letterSpacing: 0 }}>
                تقرير الأشعة والتصوير الطبي
              </div>
            </div>
          </header>
        ) : (
          <div style={{ height: "130px" }} />
        )}

        {/* Title */}
        <div className="hidden" />

        {/* Patient Info */}
        <section className="grid grid-cols-2 gap-x-8 gap-y-4 text-sm mb-8 border border-gray-300 p-4 rounded">
          <div>
            <span className="font-bold block text-gray-500 text-xs uppercase">
              Patient Name
            </span>
            <span className="text-lg">{data.order.patient.fullName}</span>
          </div>
          <div>
            <span className="font-bold block text-gray-500 text-xs uppercase">
              MRN / ID
            </span>
            <span className="text-lg">{data.order.patient.mrn}</span>
          </div>
          <div>
            <span className="font-bold block text-gray-500 text-xs uppercase">
              Age / Gender
            </span>
            <span>
              {calculateAge(data.order.patient.dateOfBirth)} Y /{" "}
              {data.order.patient.gender}
            </span>
          </div>
          <div>
            <span className="font-bold block text-gray-500 text-xs uppercase">
              Date
            </span>
            <span>{formatDate(data.reportedAt || data.order.createdAt)}</span>
          </div>
          <div>
            <span className="font-bold block text-gray-500 text-xs uppercase">
              Referring Doctor
            </span>
            <span>{data.order.orderedBy?.fullName || "—"}</span>
          </div>
          <div>
            <span className="font-bold block text-gray-500 text-xs uppercase">
              Accession No.
            </span>
            <span className="font-mono">
              {data.dicomAccessionNumber || `RAD-${data.id}`}
            </span>
          </div>
        </section>

        {/* Study Name */}
        <div
          className="mb-6 p-3 rounded flex items-center justify-between"
          style={{
            backgroundColor: "#e6f4f1",
            borderLeft: "4px solid #0f766e",
            color: "#115e59",
          }}
        >
          <div>
            <span className="font-bold text-lg">{data.study.name}</span>
            {data.study.bodyPart && (
              <span className="ml-2 text-gray-600">({data.study.bodyPart})</span>
            )}
          </div>
          {data.reportStatus && (
            <span className="text-xs font-bold uppercase px-2 py-0.5 border border-black rounded">
              {data.reportStatus}
            </span>
          )}
        </div>

        {/* Report Body */}
        <div className="flex-1 text-base leading-relaxed whitespace-pre-wrap font-serif space-y-4">
          {data.reportText || "No report text available."}

          {data.addenda && data.addenda.length > 0 && (
            <div className="mt-6 pt-4 border-t border-gray-400 space-y-3">
              <h3 className="font-bold text-sm uppercase tracking-wide">
                Signed Addenda
              </h3>
              {data.addenda.map((add) => (
                <div key={add.id} className="border-l-2 border-gray-700 pl-3 text-sm">
                  <div className="font-bold">
                    Addendum #{add.addendumNumber} ({add.reason}) —{" "}
                    {add.author?.fullName || "Radiologist"} (
                    {formatDate(add.signedAt)})
                  </div>
                  <div className="mt-1">{add.addendumText}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <footer
          className="print-footer saraya-print-avoid-break mt-12 pt-4 flex justify-between items-end"
          style={{ borderTop: "1.5px solid #cbd5e1" }}
        >
          <div className="text-xs space-y-1" style={{ color: "#334155" }}>
            <div>
              <strong style={{ color: "#0f172a" }}>صادر عن نظام السرايا الطبي</strong>
              {" • "}Generated by Saraya Medical System • {new Date().toLocaleString()}
            </div>
            {data.signatureHash && (
              <div className="font-mono text-[10px]" style={{ color: "#475569" }}>
                SHA-256: {data.signatureHash.slice(0, 32)}…
              </div>
            )}
          </div>
          <div className="text-center">
            <div className="text-sm font-semibold mb-1">
              {data.signedBy?.fullName || data.reportedBy?.fullName || ""}
            </div>
            <div className="h-8 w-56 border-b border-black mb-1"></div>
            <div className="text-sm font-bold">
              {data.signedAt
                ? `Electronically Signed (${formatDate(data.signedAt)})`
                : "Radiologist Signature"}
            </div>
          </div>
        </footer>
      </div>

      <style>{`
        @media print {
            html, body { background: white !important; margin: 0 !important; padding: 0 !important; }
            .print\\:hidden { display: none !important; }
            .saraya-print-canvas { display: block !important; background: white !important; padding: 0 !important; overflow: visible !important; }
            .saraya-print-sheet { display: block !important; width: 100% !important; min-height: 0 !important; padding: 0 !important; box-shadow: none !important; }
            @page { size: A4 portrait; margin: 8mm; }
        }
      `}</style>
    </div>
  );
}
