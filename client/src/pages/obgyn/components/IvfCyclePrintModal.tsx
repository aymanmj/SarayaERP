import { useRef } from "react";
import { Printer, X } from "lucide-react";
import { printElement } from "@/utils/printElement";
import type { IvfWorkspaceCycle } from "./IvfCycleWorkspaceModal";

interface Props {
  cycle: IvfWorkspaceCycle;
  hospitalName?: string;
  femaleName?: string;
  femaleMrn?: string;
  maleName?: string;
  maleMrn?: string;
  onClose: () => void;
}

export function IvfCyclePrintModal({
  cycle,
  hospitalName = "المؤسسة الطبية",
  femaleName = "—",
  femaleMrn = "—",
  maleName,
  maleMrn,
  onClose,
}: Props) {
  const paperRef = useRef<HTMLDivElement>(null);

  const handlePrint = () => {
    if (!paperRef.current) return;
    printElement(
      paperRef.current,
      `تقرير دورة الحقن المجهري — #${cycle.cycleNumber}`,
      "portrait",
    );
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-label="تقرير دورة الحقن المجهري"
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
            معاينة تقرير دورة الحقن المجهري ومختبر الأجنة (A4)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-bold cursor-pointer"
              style={{ backgroundColor: "#7c3aed", color: "#ffffff" }}
            >
              <Printer className="w-3.5 h-3.5" />
              طباعة التقرير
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
              padding: "26px",
              borderRadius: "6px",
              maxWidth: "794px",
              margin: "0 auto",
              fontFamily: "'Tajawal', 'Cairo', Arial, sans-serif",
            }}
          >
            <div
              style={{
                borderBottom: "3px solid #1B3A5C",
                paddingBottom: "12px",
                marginBottom: "16px",
                display: "flex",
                justifyContent: "space-between",
              }}
            >
              <div>
                <div style={{ fontSize: 20, fontWeight: 800, color: "#1B3A5C" }}>
                  {hospitalName}
                </div>
                <div style={{ fontSize: 13, fontWeight: 700, color: "#334155" }}>
                  تقرير دورة الحقن المجهري ومختبر الأجنة (ESHRE Report)
                </div>
              </div>
              <div style={{ textAlign: "left", fontSize: 11, color: "#475569" }}>
                <div>دورة رقم: #{cycle.cycleNumber}</div>
                <div>النوع: {cycle.cycleType}</div>
                <div>التاريخ: {new Date().toLocaleDateString("ar-LY")}</div>
              </div>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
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
                <span style={{ color: "#64748b" }}>الزوجة: </span>
                <strong>
                  {femaleName} ({femaleMrn})
                </strong>
              </div>
              <div>
                <span style={{ color: "#64748b" }}>الزوج: </span>
                <strong>
                  {maleName ? `${maleName} (${maleMrn || "—"})` : "غير مربوط"}
                </strong>
              </div>
              <div>
                <span style={{ color: "#64748b" }}>البروتوكول: </span>
                <strong>{cycle.protocol || "—"}</strong>
              </div>
              <div>
                <span style={{ color: "#64748b" }}>خطر OHSS: </span>
                <strong
                  style={{
                    color: cycle.ohssRiskLevel === "HIGH" ? "#b91c1c" : "#166534",
                  }}
                >
                  {cycle.ohssRiskLevel || "LOW"}
                </strong>
              </div>
            </div>

            {/* ESHRE KPIs */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(4, 1fr)",
                gap: "8px",
                marginBottom: "14px",
                textAlign: "center",
                fontSize: 11,
              }}
            >
              {[
                { label: "البويضات المسحوبة", val: cycle.eggsRetrieved ?? "—" },
                {
                  label: "نسبة النضج MII",
                  val:
                    cycle.kpis?.maturationRatePct != null
                      ? `${cycle.kpis.maturationRatePct}%`
                      : "—",
                },
                {
                  label: "نسبة الإخصاب 2PN",
                  val:
                    cycle.kpis?.fertilizationRatePct != null
                      ? `${cycle.kpis.fertilizationRatePct}%`
                      : "—",
                },
                {
                  label: "نسبة التكيّس D5",
                  val:
                    cycle.kpis?.blastulationRatePct != null
                      ? `${cycle.kpis.blastulationRatePct}%`
                      : "—",
                },
              ].map((k, idx) => (
                <div
                  key={idx}
                  style={{
                    border: "1px solid #cbd5e1",
                    borderRadius: 6,
                    padding: "8px",
                    backgroundColor: "#f1f5f9",
                  }}
                >
                  <div style={{ fontSize: 16, fontWeight: 800, color: "#1B3A5C" }}>
                    {k.val}
                  </div>
                  <div style={{ color: "#475569" }}>{k.label}</div>
                </div>
              ))}
            </div>

            {/* Embryos Table */}
            <table
              style={{
                width: "100%",
                borderCollapse: "collapse",
                fontSize: 11,
                marginBottom: "16px",
              }}
            >
              <thead>
                <tr style={{ backgroundColor: "#1B3A5C", color: "#ffffff" }}>
                  <th style={{ padding: "6px", border: "1px solid #cbd5e1" }}>#</th>
                  <th style={{ padding: "6px", border: "1px solid #cbd5e1" }}>اليوم</th>
                  <th style={{ padding: "6px", border: "1px solid #cbd5e1" }}>تصنيف Gardner</th>
                  <th style={{ padding: "6px", border: "1px solid #cbd5e1" }}>فحص PGT</th>
                  <th style={{ padding: "6px", border: "1px solid #cbd5e1" }}>خزعة</th>
                  <th style={{ padding: "6px", border: "1px solid #cbd5e1" }}>الحالة</th>
                </tr>
              </thead>
              <tbody>
                {(cycle.embryos ?? []).length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      style={{
                        textAlign: "center",
                        padding: "12px",
                        border: "1px solid #cbd5e1",
                        color: "#64748b",
                      }}
                    >
                      لا توجد أجنة مسجّلة في هذه الدورة.
                    </td>
                  </tr>
                ) : (
                  cycle.embryos.map((e) => (
                    <tr key={e.id}>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        {e.embryoNumber}
                      </td>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        D{e.day}
                      </td>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center", fontWeight: 700 }}>
                        {e.gardnerGrade || e.grade || "—"}
                      </td>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        {e.pgtResult || "—"}
                      </td>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        {e.biopsyDone ? "✓" : "—"}
                      </td>
                      <td style={{ padding: "5px", border: "1px solid #cbd5e1", textAlign: "center" }}>
                        {e.status}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: "24px",
                marginTop: "24px",
                paddingTop: "12px",
                borderTop: "1px solid #cbd5e1",
                fontSize: 11,
              }}
            >
              <div>
                <div style={{ fontWeight: 700, color: "#1B3A5C" }}>أخصائي الأجنة</div>
                <div style={{ marginTop: 22, borderBottom: "1px dashed #64748b" }} />
              </div>
              <div>
                <div style={{ fontWeight: 700, color: "#1B3A5C" }}>استشاري الخصوبة</div>
                <div style={{ marginTop: 22, borderBottom: "1px dashed #64748b" }} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
