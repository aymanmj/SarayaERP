import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { apiClient } from "../../../api/apiClient";
import { printElement } from "../../../utils/printElement";
import {
  PatientInfo,
  SemenAnalysis,
  HormoneTest,
  AndrologySurgery,
  AndrologyMedication,
  AndrologyVisit,
} from "../types";

type OrgSettings = {
  displayName?: string;
  legalName?: string;
  address?: string;
  phone?: string;
  email?: string;
  logo?: string;
};

type Props = {
  patient: PatientInfo;
  analyses: SemenAnalysis[];
  hormones: HormoneTest[];
  surgeries: AndrologySurgery[];
  medications: AndrologyMedication[];
  visits: AndrologyVisit[];
  onClose: () => void;
};

export default function AndrologyReportPrint({
  patient,
  analyses,
  hormones,
  surgeries,
  medications,
  visits,
  onClose,
}: Props) {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";
  const paperRef = useRef<HTMLDivElement>(null);
  const [org, setOrg] = useState<OrgSettings | null>(null);

  useEffect(() => {
    apiClient
      .get("/settings/organization")
      .then((r) => setOrg(r.data))
      .catch(() => {});
  }, []);

  const fmtDate = (d?: string) =>
    d ? new Date(d).toLocaleDateString(isRtl ? "ar-LY" : "en-GB") : "—";
  const fmtNum = (n?: number | null) => (n != null ? Number(n).toFixed(1) : "—");

  const latestVisit = visits[0];
  const hospitalName =
    org?.displayName ||
    org?.legalName ||
    t("andrology.print.defaultHospitalName", "نظام السرايا الطبي");
  const hospitalAddress = org?.address || "";
  const hospitalPhone = org?.phone || "";
  const hospitalEmail = org?.email || "";
  const hospitalLogo = org?.logo || "/sarayalogo.png";

  const handlePrint = () => {
    printElement(
      paperRef.current,
      `تقرير_ذكورة_${patient.fullName}_${patient.mrn}`,
      "portrait",
    );
  };

  let sectionIdx = 1;
  const nextSectionNum = () => sectionIdx++;

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="تقرير أمراض الذكورة"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 100,
        backgroundColor: "rgba(2, 6, 23, 0.82)",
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
          width: "100%",
          maxWidth: "880px",
          maxHeight: "92vh",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          boxShadow: "0 25px 50px -12px rgba(0, 0, 0, 0.45)",
        }}
      >
        {/* Sticky Action Bar */}
        <div
          style={{
            backgroundColor: "#0f172a",
            borderBottom: "1px solid #334155",
            padding: "12px 20px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexShrink: 0,
          }}
        >
          <h2 style={{ margin: 0, color: "#ffffff", fontSize: "14px", fontWeight: 700 }}>
            {t("andrology.print.previewTitle", "معاينة التقرير الطبي لأمراض الذكورة (A4 — RTL)")}
          </h2>
          <div style={{ display: "flex", gap: "8px" }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: "7px 14px",
                backgroundColor: "#1e293b",
                color: "#e2e8f0",
                border: "1px solid #334155",
                borderRadius: "8px",
                fontSize: "12px",
                cursor: "pointer",
              }}
            >
              {t("andrology.common.cancel", "إغلاق")}
            </button>
            <button
              type="button"
              onClick={handlePrint}
              style={{
                padding: "7px 16px",
                backgroundColor: "#1B3A5C",
                color: "#ffffff",
                border: "1px solid #2d5a8a",
                borderRadius: "8px",
                fontWeight: 700,
                fontSize: "12px",
                cursor: "pointer",
              }}
            >
              {t("andrology.print.printButton", "طباعة التقرير الرسمي")}
            </button>
          </div>
        </div>

        {/* Scrollable Paper Viewport */}
        <div style={{ flex: 1, overflowY: "auto", padding: "20px", backgroundColor: "#cbd5e1" }}>
          <div
            ref={paperRef}
            data-testid="andrology-print-paper"
            dir={isRtl ? "rtl" : "ltr"}
            style={{
              backgroundColor: "#ffffff",
              color: "#1e293b",
              padding: "28px 32px",
              borderRadius: "8px",
              border: "1px solid #cbd5e1",
              boxShadow: "0 4px 16px rgba(15, 23, 42, 0.12)",
              fontFamily: "'Cairo', 'Tajawal', sans-serif",
              direction: isRtl ? "rtl" : "ltr",
            }}
          >
            {/* Header */}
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
              <div>
                <h1 style={{ margin: 0, fontSize: "20px", fontWeight: 900, color: "#1B3A5C" }}>
                  {t("andrology.print.reportTitle", "تقرير أمراض الذكورة والعقم")}
                </h1>
                <div style={{ fontSize: "11px", fontWeight: 700, color: "#475569", marginTop: "4px" }}>
                  {t("andrology.print.department", "DEPARTMENT OF ANDROLOGY & REPRODUCTIVE MEDICINE")}
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "flex-start", gap: "12px", textAlign: isRtl ? "left" : "right" }}>
                <div>
                  <div style={{ fontSize: "15px", fontWeight: 800, color: "#1B3A5C" }}>{hospitalName}</div>
                  {hospitalAddress && <div style={{ fontSize: "10.5px", color: "#475569" }}>{hospitalAddress}</div>}
                  {hospitalPhone && (
                    <div style={{ fontSize: "10.5px", color: "#475569" }}>
                      {t("andrology.print.tel", "هاتف: ")}{hospitalPhone}
                    </div>
                  )}
                  {hospitalEmail && <div style={{ fontSize: "10.5px", color: "#475569" }}>{hospitalEmail}</div>}
                  <div style={{ fontSize: "10px", color: "#64748b", marginTop: "3px" }}>
                    {t("andrology.print.dateLabel", "تاريخ التقرير: ")}
                    {new Date().toLocaleDateString(isRtl ? "ar-LY" : "en-GB")}
                  </div>
                </div>
                <img
                  src={hospitalLogo}
                  alt={t("andrology.print.logoAlt", "شعار المؤسسة")}
                  style={{ width: 52, height: 52, objectFit: "contain", borderRadius: "6px", border: "1px solid #cbd5e1" }}
                  onError={(e) => {
                    (e.target as HTMLImageElement).src = "/sarayalogo.png";
                  }}
                />
              </div>
            </div>

            {/* Patient Info */}
            <div
              style={{
                backgroundColor: "#f8fafc",
                border: "1px solid #cbd5e1",
                borderRadius: "8px",
                padding: "10px 14px",
                marginBottom: "16px",
                display: "grid",
                gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                gap: "8px 16px",
                fontSize: "11.5px",
              }}
            >
              <div>
                <span style={{ color: "#64748b", fontWeight: 700 }}>{t("andrology.print.patientName", "اسم المريض:")} </span>
                <strong style={{ color: "#0f172a" }}>{patient.fullName}</strong>
              </div>
              <div>
                <span style={{ color: "#64748b", fontWeight: 700 }}>{t("andrology.print.mrn", "الرقم الطبي (MRN):")} </span>
                <strong style={{ color: "#1B3A5C", fontFamily: "monospace", direction: "ltr", display: "inline-block" }}>
                  {patient.mrn}
                </strong>
              </div>
              <div>
                <span style={{ color: "#64748b", fontWeight: 700 }}>{t("andrology.print.phone", "الهاتف:")} </span>
                <strong style={{ color: "#0f172a" }}>{patient.phone || "—"}</strong>
              </div>
              <div>
                <span style={{ color: "#64748b", fontWeight: 700 }}>{t("andrology.print.reportDate", "التاريخ:")} </span>
                <strong style={{ color: "#0f172a" }}>{new Date().toLocaleDateString(isRtl ? "ar-LY" : "en-GB")}</strong>
              </div>
            </div>

            {/* Main Diagnosis */}
            {latestVisit && (
              <div style={{ marginBottom: "16px" }}>
                <h3 style={{ margin: "0 0 6px 0", fontSize: "12.5px", fontWeight: 800, color: "#1B3A5C", borderBottom: "1px solid #cbd5e1", paddingBottom: "4px" }}>
                  {nextSectionNum()}. {t("andrology.print.sections.clinicalOverview", "التقييم السريري العام")}
                </h3>
                <div style={{ backgroundColor: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: "6px", padding: "9px 12px", fontSize: "11.5px", color: "#1e293b", lineHeight: 1.6 }}>
                  <div style={{ marginBottom: "4px" }}>
                    <strong>{t("andrology.print.fields.primaryDiagnosis", "التشخيص المبدئي: ")}</strong>
                    {latestVisit.diagnosis || t("andrology.print.fields.underEvaluation", "قيد التقييم")}
                  </div>
                  {latestVisit.chiefComplaint && (
                    <div style={{ marginBottom: "4px" }}>
                      <strong>{t("andrology.print.fields.chiefComplaint", "الشكوى الرئيسية: ")}</strong>
                      {latestVisit.chiefComplaint}
                    </div>
                  )}
                  {latestVisit.treatmentPlan && (
                    <div>
                      <strong>{t("andrology.print.fields.proposedPlan", "الخطة العلاجية: ")}</strong>
                      {latestVisit.treatmentPlan}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Semen Analyses Summary */}
            {analyses.length > 0 && (
              <div style={{ marginBottom: "16px" }}>
                <h3 style={{ margin: "0 0 6px 0", fontSize: "12.5px", fontWeight: 800, color: "#1B3A5C", borderBottom: "1px solid #cbd5e1", paddingBottom: "4px" }}>
                  {nextSectionNum()}. {isRtl ? "سجل تحاليل السائل المنوي (WHO 6th)" : "Semen Analysis History (WHO 6th)"}
                </h3>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "10.5px", textAlign: isRtl ? "right" : "left" }}>
                  <thead>
                    <tr style={{ backgroundColor: "#1B3A5C", color: "#ffffff" }}>
                      <th style={{ padding: "6px", border: "1px solid #1B3A5C" }}>{t("andrology.print.table.date", "التاريخ")}</th>
                      <th style={{ padding: "6px", border: "1px solid #1B3A5C" }}>{t("andrology.print.table.volume", "الحجم (ml)")}</th>
                      <th style={{ padding: "6px", border: "1px solid #1B3A5C" }}>{t("andrology.print.table.concentration", "التركيز (M/ml)")}</th>
                      <th style={{ padding: "6px", border: "1px solid #1B3A5C" }}>{t("andrology.print.table.motility", "PR+NP (%)")}</th>
                      <th style={{ padding: "6px", border: "1px solid #1B3A5C" }}>{t("andrology.print.table.normalForms", "الطبيعي (%)")}</th>
                      <th style={{ padding: "6px", border: "1px solid #1B3A5C" }}>{t("andrology.print.table.classification", "التصنيف")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analyses.slice(0, 6).map((a, i) => (
                      <tr key={a.id || i} style={{ backgroundColor: i % 2 === 1 ? "#f8fafc" : "#ffffff" }}>
                        <td style={{ padding: "5px 6px", border: "1px solid #cbd5e1" }}>{fmtDate(a.sampleDate)}</td>
                        <td style={{ padding: "5px 6px", border: "1px solid #cbd5e1" }}>{fmtNum(a.volumeMl)}</td>
                        <td style={{ padding: "5px 6px", border: "1px solid #cbd5e1" }}>{fmtNum(a.countMilPerMl)}</td>
                        <td style={{ padding: "5px 6px", border: "1px solid #cbd5e1" }}>{fmtNum(a.totalMotility)}</td>
                        <td style={{ padding: "5px 6px", border: "1px solid #cbd5e1" }}>{fmtNum(a.normalForms)}</td>
                        <td style={{ padding: "5px 6px", border: "1px solid #cbd5e1", fontWeight: 700, color: "#1B3A5C" }}>
                          {a.autoClassification || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Hormonal Profile */}
            {hormones.length > 0 && (
              <div style={{ marginBottom: "16px" }}>
                <h3 style={{ margin: "0 0 6px 0", fontSize: "12.5px", fontWeight: 800, color: "#1B3A5C", borderBottom: "1px solid #cbd5e1", paddingBottom: "4px" }}>
                  {nextSectionNum()}. {isRtl ? "التتبع الهرموني" : "Hormonal Profile"}
                </h3>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "10.5px", textAlign: isRtl ? "right" : "left" }}>
                  <thead>
                    <tr style={{ backgroundColor: "#1B3A5C", color: "#ffffff" }}>
                      <th style={{ padding: "6px", border: "1px solid #1B3A5C" }}>{t("andrology.print.table.date", "التاريخ")}</th>
                      <th style={{ padding: "6px", border: "1px solid #1B3A5C" }}>{t("andrology.print.table.fsh", "FSH (mIU/mL)")}</th>
                      <th style={{ padding: "6px", border: "1px solid #1B3A5C" }}>{t("andrology.print.table.lh", "LH (mIU/mL)")}</th>
                      <th style={{ padding: "6px", border: "1px solid #1B3A5C" }}>{t("andrology.print.table.testosterone", "Testosterone (ng/dL)")}</th>
                      <th style={{ padding: "6px", border: "1px solid #1B3A5C" }}>{t("andrology.print.table.prolactin", "Prolactin (ng/mL)")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hormones.slice(0, 6).map((h, i) => (
                      <tr key={h.id || i} style={{ backgroundColor: i % 2 === 1 ? "#f8fafc" : "#ffffff" }}>
                        <td style={{ padding: "5px 6px", border: "1px solid #cbd5e1" }}>{fmtDate(h.testDate)}</td>
                        <td style={{ padding: "5px 6px", border: "1px solid #cbd5e1" }}>{fmtNum(h.fsh)}</td>
                        <td style={{ padding: "5px 6px", border: "1px solid #cbd5e1" }}>{fmtNum(h.lh)}</td>
                        <td style={{ padding: "5px 6px", border: "1px solid #cbd5e1" }}>{fmtNum(h.totalTestosterone)}</td>
                        <td style={{ padding: "5px 6px", border: "1px solid #cbd5e1" }}>{fmtNum(h.prolactin)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Surgical History */}
            {surgeries.length > 0 && (
              <div style={{ marginBottom: "16px" }}>
                <h3 style={{ margin: "0 0 6px 0", fontSize: "12.5px", fontWeight: 800, color: "#1B3A5C", borderBottom: "1px solid #cbd5e1", paddingBottom: "4px" }}>
                  {nextSectionNum()}. {t("andrology.print.sections.surgicalHistory", "السجل الجراحي")}
                </h3>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {surgeries.map((s) => (
                    <div key={s.id} style={{ backgroundColor: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: "6px", padding: "8px 10px", fontSize: "11px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, color: "#0f172a" }}>
                        <span>{s.procedure}</span>
                        <span style={{ color: "#64748b", fontWeight: 500, fontSize: "10px" }}>{fmtDate(s.surgeryDate)}</span>
                      </div>
                      {s.technique && (
                        <div style={{ fontSize: "10.5px", color: "#475569", marginTop: "2px" }}>
                          {t("andrology.print.fields.technique", "التقنية: ")}{s.technique}
                        </div>
                      )}
                      <div style={{ fontSize: "10.5px", fontWeight: 600, color: "#1B3A5C", marginTop: "2px" }}>
                        {t("andrology.print.fields.outcome", "النتيجة: ")}
                        {s.outcome ||
                          (s.spermRetrieved
                            ? t("andrology.print.fields.successfulRetrieval", "نجاح استخلاص الحيوانات المنوية")
                            : t("andrology.print.fields.noSpermRetrieved", "لم يتم الاستخلاص"))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Medications */}
            {medications.length > 0 && (
              <div style={{ marginBottom: "16px" }}>
                <h3 style={{ margin: "0 0 6px 0", fontSize: "12.5px", fontWeight: 800, color: "#1B3A5C", borderBottom: "1px solid #cbd5e1", paddingBottom: "4px" }}>
                  {nextSectionNum()}. {t("andrology.print.sections.pharmacologicalTherapy", "العلاج الدوائي")}
                </h3>
                <ul style={{ margin: 0, paddingRight: isRtl ? "18px" : 0, paddingLeft: isRtl ? 0 : "18px", fontSize: "11px", color: "#1e293b", lineHeight: 1.65 }}>
                  {medications.map((m) => (
                    <li key={m.id}>
                      <strong>{m.medication}</strong>
                      {m.dose ? ` — ${m.dose}` : ""}
                      {m.frequency ? ` (${m.frequency})` : ""}
                      <span style={{ color: "#64748b", marginInlineStart: "6px" }}>
                        {t("andrology.print.fields.started", "البدء: ")}{fmtDate(m.startDate)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Signature */}
            <div style={{ marginTop: "28px", paddingTop: "14px", borderTop: "1.5px dashed #94a3b8", display: "flex", justifyContent: "flex-end" }}>
              <div style={{ textAlign: "center", width: "220px" }}>
                <div style={{ borderBottom: "1px dashed #64748b", height: "24px", marginBottom: "6px" }} />
                <div style={{ fontSize: "11.5px", fontWeight: 800, color: "#1B3A5C" }}>
                  {t("andrology.print.consultantSignature", "توقيع الطبيب الاستشاري")}
                </div>
                <div style={{ fontSize: "10px", color: "#64748b" }}>
                  {t("andrology.print.deptSignature", "قسم أمراض الذكورة والإخصاب")}
                </div>
              </div>
            </div>

            <div style={{ marginTop: "14px", textAlign: "center", fontSize: "9.5px", color: "#64748b" }}>
              {t("andrology.print.footer", "تم استخراج هذا التقرير إلكترونيًا عبر نظام السرايا الطبي • ")}
              {new Date().toLocaleDateString(isRtl ? "ar-LY" : "en-GB")}
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(content, document.body);
}
