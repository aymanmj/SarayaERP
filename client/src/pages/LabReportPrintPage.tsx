// src/pages/LabReportPrintPage.tsx

import { Fragment, useEffect, useMemo, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { apiClient } from "../api/apiClient";
import type { OrganizationSettings } from "../types/organization";
import { formatDate } from "@/lib/utils";
import { Printer, ArrowRight } from "lucide-react";

type LabReportData = {
  encounter: {
    id: number;
    createdAt: string;
    patient: {
      fullName: string;
      mrn: string;
      dateOfBirth: string | null;
      gender: string | null;
    };
    doctor?: { fullName: string };
    department?: { name: string };
  };
  labOrders: {
    id: number;
    resultValue: string | null;
    resultUnit: string | null;
    referenceRange: string | null;
    resultDate: string | null;
    test: {
      name: string;
      code: string;
      category: string | null;
    };
    results?: {
      id: number;
      parameterName: string;
      value: string;
      unit: string;
      range: string;
    }[];
  }[];
};

const CATEGORY_AR_MAP: Record<string, string> = {
  HEMATOLOGY: "أمراض الدم",
  BIOCHEMISTRY: "الكيمياء الحيوية",
  MICROBIOLOGY: "الأحياء الدقيقة والمزارع",
  SEROLOGY: "المصليات والمناعة",
  IMMUNOLOGY: "المناعة",
  ENDOCRINOLOGY: "الغدد الصماء والهرمونات",
  URINALYSIS: "تحليل البول",
  COAGULATION: "تخثر الدم",
  PARASITOLOGY: "الطفيليات",
  GENERAL: "التحاليل العامة",
};

function calculateAge(dob: string | null) {
  if (!dob) return "";
  const diff = Date.now() - new Date(dob).getTime();
  const ageDate = new Date(diff);
  return Math.abs(ageDate.getUTCFullYear() - 1970);
}

type FlagStatus = "HIGH" | "LOW" | "NORMAL" | "UNKNOWN";

function evaluateRangeFlag(
  valueStr: string | null | undefined,
  rangeStr: string | null | undefined,
): FlagStatus {
  if (!valueStr || !rangeStr) return "UNKNOWN";
  const val = Number.parseFloat(String(valueStr).trim());
  if (!Number.isFinite(val)) return "UNKNOWN";

  const match = String(rangeStr).match(
    /(-?\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(-?\d+(?:\.\d+)?)/i,
  );
  if (!match) return "UNKNOWN";

  const min = Number.parseFloat(match[1]);
  const max = Number.parseFloat(match[2]);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
    return "UNKNOWN";
  }
  if (val > max) return "HIGH";
  if (val < min) return "LOW";
  return "NORMAL";
}

function StatusBadge({ flag }: { flag: FlagStatus }) {
  if (flag === "HIGH") {
    return (
      <span
        style={{
          display: "inline-block",
          backgroundColor: "#fff1f2",
          color: "#be123c",
          border: "1px solid #fecdd3",
          padding: "1px 8px",
          borderRadius: "9999px",
          fontSize: "9.5px",
          fontWeight: 800,
        }}
      >
        HIGH (H)
      </span>
    );
  }
  if (flag === "LOW") {
    return (
      <span
        style={{
          display: "inline-block",
          backgroundColor: "#fffbeb",
          color: "#b45309",
          border: "1px solid #fde68a",
          padding: "1px 8px",
          borderRadius: "9999px",
          fontSize: "9.5px",
          fontWeight: 800,
        }}
      >
        LOW (L)
      </span>
    );
  }
  if (flag === "NORMAL") {
    return (
      <span
        style={{
          display: "inline-block",
          backgroundColor: "#f0fdf4",
          color: "#166534",
          border: "1px solid #bbf7d0",
          padding: "1px 8px",
          borderRadius: "9999px",
          fontSize: "9.5px",
          fontWeight: 700,
        }}
      >
        Normal
      </span>
    );
  }
  return <span style={{ color: "#64748b", fontSize: "10px" }}>—</span>;
}

export default function LabReportPrintPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [data, setData] = useState<LabReportData | null>(null);
  const [org, setOrg] = useState<OrganizationSettings | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      try {
        const [resRep, resOrg] = await Promise.all([
          apiClient.get<LabReportData>(`/lab/encounters/${id}/print`),
          apiClient.get<OrganizationSettings>("/settings/organization"),
        ]);
        setData(resRep.data);
        setOrg(resOrg.data);
      } catch (err) {
        console.error(err);
        alert("فشل تحميل التقرير.");
      } finally {
        setLoading(false);
      }
    }
    void load();
  }, [id]);

  const groupedOrders = useMemo(() => {
    if (!data) return {};
    const groups: Record<string, typeof data.labOrders> = {};
    data.labOrders.forEach((order) => {
      const cat = order.test.category || "General";
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(order);
    });
    return groups;
  }, [data]);

  if (loading) {
    return (
      <div className="p-10 text-center" style={{ fontFamily: "'Cairo', sans-serif" }}>
        جاري تحميل التقرير المخبري...
      </div>
    );
  }

  if (!data) {
    return (
      <div
        className="p-10 text-center"
        style={{ color: "#be123c", fontFamily: "'Cairo', sans-serif" }}
      >
        Report Not Found or No Completed Tests.
      </div>
    );
  }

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
      {/* Top Action Bar — visible above the report, never hidden behind sidebar */}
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
        className="saraya-print-sheet w-[210mm] max-w-full min-h-[297mm] print:min-h-0 shadow-2xl print:shadow-none relative flex flex-col justify-between px-8 py-6 print:block print:w-full print:p-0"
        style={{
          backgroundColor: "#ffffff",
          color: "#0f172a",
          direction: "ltr",
          fontFamily: "'Cairo', 'Noto Sans Arabic', system-ui, sans-serif",
        }}
      >
        <div>
          {/* Top Brand Ribbon */}
          <div
            className="mb-3 print:mb-2"
            style={{
              height: "5px",
              width: "100%",
              background:
                "linear-gradient(90deg, #0f172a 0%, #0f766e 60%, #14b8a6 100%)",
              borderRadius: "9999px",
            }}
          />

          {/* Bilingual Clinical Header */}
          {org?.printHeaderFooter !== false ? (
            <header
              className="print-header flex justify-between items-center gap-4 pb-3 mb-3 print:pb-2 print:mb-2.5"
              style={{ borderBottom: "2px solid #0f766e" }}
            >
              <div className="flex items-center gap-3 min-w-0">
                {org?.logoUrl ? (
                  <img
                    src={org.logoUrl}
                    alt="Organization Logo"
                    className="h-14 w-14 object-contain rounded-lg p-1 shrink-0"
                    style={{ border: "1px solid #cbd5e1", backgroundColor: "#ffffff" }}
                  />
                ) : (
                  <div
                    className="h-12 w-12 rounded-xl flex items-center justify-center shrink-0"
                    style={{ backgroundColor: "#0f766e" }}
                  >
                    <svg
                      width="26"
                      height="26"
                      viewBox="0 0 24 24"
                      fill="#ffffff"
                      aria-hidden="true"
                    >
                      <path d="M10 4h4v6h6v4h-6v6h-4v-6H4v-4h6V4z" />
                    </svg>
                  </div>
                )}

                <div className="min-w-0">
                  {orgNameAr && (
                    <h1
                      dir="rtl"
                      style={{
                        fontSize: "17px",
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
                  <div
                    style={{
                      fontSize: "10px",
                      fontWeight: 500,
                      color: "#334155",
                      marginTop: "2px",
                    }}
                  >
                    {org?.address && <bdi>{org.address}</bdi>}
                    {org?.address && org?.phone ? " • " : ""}
                    {org?.phone && <bdi dir="ltr">{org.phone}</bdi>}
                    {org?.email ? ` • ${org.email}` : ""}
                  </div>
                </div>
              </div>

              <div className="text-right shrink-0">
                <div
                  style={{
                    fontSize: "17px",
                    fontWeight: 800,
                    color: "#115e59",
                    letterSpacing: "0.5px",
                  }}
                >
                  LABORATORY REPORT
                </div>
                <div
                  dir="rtl"
                  style={{
                    fontSize: "13px",
                    fontWeight: 700,
                    color: "#1e293b",
                    letterSpacing: 0,
                  }}
                >
                  تقرير مختبر التحاليل الطبية
                </div>
                <span
                  style={{
                    display: "inline-block",
                    marginTop: "4px",
                    backgroundColor: "#e6f4f1",
                    color: "#115e59",
                    border: "1px solid #99f6e4",
                    padding: "2px 9px",
                    borderRadius: "9999px",
                    fontSize: "9.5px",
                    fontWeight: 700,
                  }}
                >
                  Encounter #{data.encounter.id} • Verified
                </span>
              </div>
            </header>
          ) : (
            <div style={{ height: "130px" }} />
          )}

          {/* Patient Metadata Card */}
          <section
            className="grid grid-cols-2 gap-x-7 gap-y-1.5 mb-4 rounded-lg"
            style={{
              backgroundColor: "#f8fafc",
              border: "1px solid #cbd5e1",
              borderLeft: "4px solid #0f766e",
              padding: "12px 16px",
              fontSize: "11px",
            }}
          >
            <div className="flex justify-between items-center py-0.5 border-b border-dashed border-[#e2e8f0]">
              <span style={{ fontWeight: 700, color: "#475569" }}>Patient Name:</span>
              <span style={{ fontWeight: 700, color: "#0f172a" }}>
                {data.encounter.patient.fullName}
              </span>
            </div>
            <div className="flex justify-between items-center py-0.5 border-b border-dashed border-[#e2e8f0]">
              <span style={{ fontWeight: 700, color: "#475569" }}>MRN / ID:</span>
              <span style={{ fontWeight: 700, color: "#0f172a" }}>
                {data.encounter.patient.mrn}
              </span>
            </div>
            <div className="flex justify-between items-center py-0.5 border-b border-dashed border-[#e2e8f0]">
              <span style={{ fontWeight: 700, color: "#475569" }}>Age / Sex:</span>
              <span style={{ fontWeight: 700, color: "#0f172a" }}>
                {calculateAge(data.encounter.patient.dateOfBirth)} Y /{" "}
                {data.encounter.patient.gender || "—"}
              </span>
            </div>
            <div className="flex justify-between items-center py-0.5 border-b border-dashed border-[#e2e8f0]">
              <span style={{ fontWeight: 700, color: "#475569" }}>Ref. Doctor:</span>
              <span style={{ fontWeight: 700, color: "#0f172a" }}>
                {data.encounter.doctor?.fullName || "—"}
              </span>
            </div>
            <div className="flex justify-between items-center py-0.5">
              <span style={{ fontWeight: 700, color: "#475569" }}>Sample Date:</span>
              <span style={{ fontWeight: 700, color: "#0f172a" }}>
                {formatDate(data.encounter.createdAt)}
              </span>
            </div>
            <div className="flex justify-between items-center py-0.5">
              <span style={{ fontWeight: 700, color: "#475569" }}>Print Date:</span>
              <span style={{ fontWeight: 700, color: "#0f172a" }}>
                {formatDate(new Date())}
              </span>
            </div>
          </section>

          {/* Grouped Results */}
          <div>
            {Object.keys(groupedOrders).map((category) => {
              const catAr = CATEGORY_AR_MAP[category.toUpperCase()] || "";
              return (
                <div key={category} className="mb-4">
                  <div
                    className="flex justify-between items-center rounded px-3 py-1.5 mb-1.5"
                    style={{
                      backgroundColor: "#e6f4f1",
                      color: "#115e59",
                      borderLeft: "4px solid #0f766e",
                    }}
                  >
                    <span
                      style={{
                        fontSize: "12px",
                        fontWeight: 800,
                        letterSpacing: "0.6px",
                        textTransform: "uppercase",
                      }}
                    >
                      {category}
                    </span>
                    {catAr && (
                      <span
                        dir="rtl"
                        style={{
                          fontSize: "11px",
                          fontWeight: 700,
                          letterSpacing: 0,
                        }}
                      >
                        {catAr}
                      </span>
                    )}
                  </div>

                  <table
                    className="w-full border-collapse rounded-md overflow-hidden"
                    style={{ border: "1px solid #cbd5e1", fontSize: "10.5px" }}
                  >
                    <thead>
                      <tr
                        style={{
                          backgroundColor: "#f1f5f9",
                          borderBottom: "1.5px solid #cbd5e1",
                          color: "#0f172a",
                        }}
                      >
                        <th className="text-left py-2 px-2.5 w-[39%] font-extrabold">
                          Test Name
                        </th>
                        <th className="text-center py-2 px-2 w-[13%] font-extrabold">
                          Result
                        </th>
                        <th className="text-center py-2 px-2 w-[14%] font-extrabold">
                          Unit
                        </th>
                        <th className="text-center py-2 px-2 w-[22%] font-extrabold">
                          Reference Range
                        </th>
                        <th className="text-center py-2 px-2 w-[12%] font-extrabold">
                          Status
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {groupedOrders[category].map((order) => (
                        <Fragment key={order.id}>
                          {order.results && order.results.length > 0 ? (
                            <>
                              <tr
                                style={{
                                  backgroundColor: "#e2e8f0",
                                  borderBottom: "1px solid #cbd5e1",
                                }}
                              >
                                <td
                                  colSpan={5}
                                  className="py-1.5 px-2.5 font-extrabold"
                                  style={{ color: "#0f172a", fontSize: "11px" }}
                                >
                                  {order.test.name}
                                </td>
                              </tr>
                              {order.results.map((res, idx) => {
                                const flag = evaluateRangeFlag(res.value, res.range);
                                const isAbnormal =
                                  flag === "HIGH" || flag === "LOW";
                                return (
                                  <tr
                                    key={res.id}
                                    style={{
                                      backgroundColor:
                                        idx % 2 === 1 ? "#fafcfb" : "#ffffff",
                                      borderBottom: "1px solid #e2e8f0",
                                    }}
                                  >
                                    <td
                                      className="py-1.5 pl-4 pr-2 font-semibold"
                                      style={{ color: "#1e293b" }}
                                    >
                                      {res.parameterName}
                                    </td>
                                    <td
                                      className="py-1.5 px-2 text-center font-extrabold tabular-nums"
                                      style={{
                                        color:
                                          flag === "HIGH"
                                            ? "#be123c"
                                            : flag === "LOW"
                                              ? "#b45309"
                                              : "#0f172a",
                                        fontSize: isAbnormal ? "11.5px" : "10.5px",
                                      }}
                                    >
                                      {res.value}
                                    </td>
                                    <td
                                      className="py-1.5 px-2 text-center font-semibold"
                                      style={{ color: "#334155" }}
                                    >
                                      {res.unit || "—"}
                                    </td>
                                    <td
                                      className="py-1.5 px-2 text-center font-semibold"
                                      style={{ color: "#334155" }}
                                    >
                                      {res.range || "—"}
                                    </td>
                                    <td className="py-1.5 px-2 text-center">
                                      <StatusBadge flag={flag} />
                                    </td>
                                  </tr>
                                );
                              })}
                            </>
                          ) : (
                            (() => {
                              const flag = evaluateRangeFlag(
                                order.resultValue,
                                order.referenceRange,
                              );
                              return (
                                <tr
                                  style={{
                                    backgroundColor: "#ffffff",
                                    borderBottom: "1px solid #e2e8f0",
                                  }}
                                >
                                  <td
                                    className="py-2 px-2.5 font-bold"
                                    style={{ color: "#0f172a" }}
                                  >
                                    {order.test.name}
                                  </td>
                                  <td
                                    className="py-2 px-2 text-center font-extrabold tabular-nums"
                                    style={{
                                      color:
                                        flag === "HIGH"
                                          ? "#be123c"
                                          : flag === "LOW"
                                            ? "#b45309"
                                            : "#0f172a",
                                      fontSize: "12px",
                                    }}
                                  >
                                    {order.resultValue ?? "—"}
                                  </td>
                                  <td
                                    className="py-2 px-2 text-center font-semibold"
                                    style={{ color: "#334155" }}
                                  >
                                    {order.resultUnit || "—"}
                                  </td>
                                  <td
                                    className="py-2 px-2 text-center font-semibold"
                                    style={{ color: "#334155" }}
                                  >
                                    {order.referenceRange || "—"}
                                  </td>
                                  <td className="py-2 px-2 text-center">
                                    <StatusBadge flag={flag} />
                                  </td>
                                </tr>
                              );
                            })()
                          )}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer & Signature */}
        <footer
          className="print-footer saraya-print-avoid-break mt-5 pt-3 print:mt-3 print:pt-2 flex justify-between items-end"
          style={{ borderTop: "1.5px solid #cbd5e1" }}
        >
          <div style={{ fontSize: "9.5px", color: "#334155", lineHeight: 1.6 }}>
            <div>
              <strong style={{ color: "#0f172a" }}>صادر عن نظام السرايا الطبي</strong>
              {" • "}Generated by Saraya Medical System
            </div>
            <div>
              Encounter ID: #{data.encounter.id} | Electronically Validated Laboratory Document
            </div>
          </div>

          <div className="text-center" style={{ width: "210px" }}>
            <div
              style={{
                height: "28px",
                borderBottom: "1.5px solid #0f172a",
                marginBottom: "4px",
              }}
            />
            <div style={{ fontSize: "10.5px", fontWeight: 800, color: "#0f172a" }}>
              Lab Technician / Pathologist
            </div>
            <div
              dir="rtl"
              style={{ fontSize: "9.5px", fontWeight: 600, color: "#475569", letterSpacing: 0 }}
            >
              أخصائي / استشاري المختبر الطبي
            </div>
          </div>
        </footer>
      </div>

      <style>{`
        @media print {
          html, body { background: #ffffff !important; margin: 0 !important; padding: 0 !important; }
          .print\\:hidden { display: none !important; }
          .saraya-print-canvas { display: block !important; background: #ffffff !important; padding: 0 !important; overflow: visible !important; }
          .saraya-print-sheet { display: block !important; width: 100% !important; min-height: 0 !important; box-shadow: none !important; padding: 0 !important; }
          @page { size: A4 portrait; margin: 8mm; }
        }
      `}</style>
    </div>
  );
}
