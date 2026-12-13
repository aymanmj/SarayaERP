import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight, Loader2, Printer } from "lucide-react";
import { apiClient } from "@/api/apiClient";
import type { OrganizationSettings } from "@/types/organization";
import { Money, formatMoney } from "@/utils/money";

interface InventoryLine {
  id: number;
  product: { name: string; code: string | null };
  batchNumber: string | null;
  expiryDate: string | null;
  systemQty: string | number;
  physicalQty: string | number | null;
  variance?: string | number | null;
  costPrice?: string | number | null;
}

interface InventoryCount {
  id: number;
  date?: string;
  createdAt?: string;
  status: string;
  type: string;
  warehouse: { name: string };
  assignedTo: { fullName: string } | null;
  notes: string | null;
  lines: InventoryLine[];
}

export default function InventoryCountPrintPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language !== "en";
  const navigate = useNavigate();
  const { id } = useParams();

  const [count, setCount] = useState<InventoryCount | null>(null);
  const [org, setOrg] = useState<OrganizationSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    async function load() {
      try {
        const [resCount, resOrg] = await Promise.all([
          apiClient.get<InventoryCount>(`/inventory/counts/${id}`),
          apiClient
            .get<OrganizationSettings>("/settings/organization")
            .catch(() => ({ data: null })),
        ]);
        if (!cancelled) {
          setCount(resCount.data);
          setOrg(resOrg.data);
        }
      } catch (err) {
        console.error(err);
        if (!cancelled) {
          setError(t("inventory.count.print.loadFailed", "فشل تحميل بيانات الجرد"));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [id, t]);

  const varianceSummary = useMemo(() => {
    const lines = count?.lines ?? [];
    let countedLines = 0;
    const surplusValues: string[] = [];
    const shortageValues: string[] = [];

    for (const line of lines) {
      if (line.physicalQty !== null && line.physicalQty !== undefined) {
        countedLines++;
        const sys = Money.decimal(line.systemQty ?? 0);
        const phy = Money.decimal(line.physicalQty);
        const diff =
          line.variance !== undefined && line.variance !== null
            ? Money.decimal(line.variance)
            : phy.minus(sys);
        const cost = Money.decimal(line.costPrice ?? 0);
        const val = Money.toDbString(diff.abs().times(cost));
        if (diff.gt(0)) surplusValues.push(val);
        else if (diff.lt(0)) shortageValues.push(val);
      }
    }

    const surplusDec = Money.sumPosted(...surplusValues);
    const shortageDec = Money.sumPosted(...shortageValues);
    const netDec = surplusDec.minus(shortageDec);

    return {
      totalLines: lines.length,
      countedLines,
      hasCounted: countedLines > 0,
      surplusText: Money.toFixed(surplusDec, 3),
      shortageText: Money.toFixed(shortageDec, 3),
      netText: Money.toFixed(netDec, 3),
    };
  }, [count?.lines]);

  if (loading) {
    return (
      <div
        className="flex h-screen items-center justify-center bg-slate-100 text-slate-700"
        style={{ fontFamily: "'Cairo', sans-serif" }}
      >
        <Loader2 className="h-8 w-8 animate-spin text-teal-700" />
      </div>
    );
  }

  if (error || !count) {
    return (
      <div
        className="flex h-screen items-center justify-center bg-slate-100 font-bold"
        style={{ color: "#be123c", fontFamily: "'Cairo', sans-serif" }}
      >
        {error || t("inventory.count.print.notFound", "محضر الجرد غير موجود")}
      </div>
    );
  }

  const orgNameAr =
    org?.displayNameAr?.trim() ||
    org?.legalNameAr?.trim() ||
    org?.displayName?.trim() ||
    "مستشفى السرايا الطبي";
  const orgNameEn =
    org?.displayNameEn?.trim() ||
    org?.legalNameEn?.trim() ||
    org?.displayName?.trim() ||
    "Saraya Medical Center";
  const showDistinctEn =
    Boolean(orgNameEn) && orgNameEn.trim() !== orgNameAr.trim();

  const fmtDate = (iso?: string | null) => {
    if (!iso) return "—";
    return new Date(iso).toLocaleDateString("ar-LY-u-nu-latn", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  };

  const getSubTitle = (type: string) => {
    switch (type) {
      case "FULL":
        return "جرد شامل للمستودع — FULL COUNT";
      case "SPOT_CHECK":
        return "جرد مفاجئ / جزئي — CYCLE / SPOT CHECK";
      case "QUARTERLY":
        return "جرد دوري / ربع سنوي — PERIODIC COUNT";
      default:
        return type;
    }
  };

  const getStatusLabel = (status: string) => {
    switch (status) {
      case "POSTED":
        return "مرحل ومعتمد (POSTED)";
      case "DRAFT":
        return "مسودة (DRAFT)";
      case "REVIEW":
        return "بانتظار الاعتماد (REVIEW)";
      case "IN_PROGRESS":
        return "قيد العد الفعلي (IN PROGRESS)";
      case "CANCELLED":
        return "ملغى (CANCELLED)";
      default:
        return status;
    }
  };

  return (
    <div
      className="saraya-print-canvas min-h-screen p-4 md:p-6 flex flex-col items-center overflow-auto print:bg-white print:p-0"
      style={{
        backgroundColor: "#e2e8f0",
        color: "#0f172a",
        fontFamily: "'Cairo', 'Noto Sans Arabic', system-ui, sans-serif",
      }}
    >
      {/* Screen-only Action Bar */}
      <div
        className="print:hidden w-[210mm] max-w-full mb-4 flex items-center justify-between gap-3 px-4 py-3 rounded-xl shadow-sm"
        dir="rtl"
        style={{
          backgroundColor: "#ffffff",
          border: "1px solid #cbd5e1",
          color: "#0f172a",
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
        >
          <Printer className="w-4 h-4" />
          <span>طباعة محضر الجرد</span>
        </button>
      </div>

      {/* A4 Sheet */}
      <div
        className="saraya-print-sheet w-[210mm] max-w-full min-h-[297mm] print:min-h-0 shadow-2xl print:shadow-none relative flex flex-col justify-between px-8 py-6 print:block print:w-full print:p-0"
        dir={isRtl ? "rtl" : "ltr"}
        style={{
          backgroundColor: "#ffffff",
          color: "#0f172a",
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

          {/* Bilingual Header */}
          <header
            className="print-header flex justify-between items-center gap-4 pb-3 mb-4"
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
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="#ffffff"
                    aria-hidden="true"
                  >
                    <path d="M10 4h4v6h6v4h-6v6h-4v-6H4v-4h6V4z" />
                  </svg>
                </div>
              )}

              <div className="min-w-0">
                <h1
                  style={{
                    fontSize: "17px",
                    fontWeight: 800,
                    color: "#115e59",
                    margin: 0,
                  }}
                >
                  {orgNameAr}
                </h1>
                {showDistinctEn && (
                  <div
                    style={{
                      fontSize: "12px",
                      fontWeight: 800,
                      color: "#0f172a",
                      letterSpacing: "0.3px",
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
                </div>
              </div>
            </div>

            <div className="text-left shrink-0" dir="ltr">
              <div
                style={{
                  fontSize: "15px",
                  fontWeight: 900,
                  color: "#0f172a",
                }}
              >
                محضر جرد مخزني
              </div>
              <div
                style={{
                  fontSize: "11px",
                  fontWeight: 700,
                  color: "#0f766e",
                  letterSpacing: "0.4px",
                }}
              >
                INVENTORY COUNT SHEET #{count.id}
              </div>
              <div
                style={{
                  fontSize: "10px",
                  fontWeight: 600,
                  color: "#475569",
                  marginTop: "2px",
                }}
              >
                {getSubTitle(count.type)}
              </div>
            </div>
          </header>

          {/* Metadata Cards */}
          <div className="grid grid-cols-2 gap-4 mb-4 text-xs">
            <div
              className="rounded-xl p-3 space-y-1.5"
              style={{
                backgroundColor: "#f8fafc",
                border: "1px solid #cbd5e1",
              }}
            >
              <div
                style={{
                  fontSize: "11px",
                  fontWeight: 800,
                  color: "#0f766e",
                  borderBottom: "1px solid #e2e8f0",
                  paddingBottom: "4px",
                }}
              >
                بيانات محضر الجرد • Count Details
              </div>
              <div className="flex justify-between">
                <span style={{ color: "#475569" }}>تاريخ اللقطة:</span>
                <span className="font-bold font-mono" style={{ color: "#0f172a" }}>
                  {fmtDate(count.date || count.createdAt)}
                </span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: "#475569" }}>الحالة:</span>
                <span className="font-bold" style={{ color: "#0f172a" }}>
                  {getStatusLabel(count.status)}
                </span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: "#475569" }}>مسؤول الجرد:</span>
                <span className="font-bold" style={{ color: "#0f172a" }}>
                  {count.assignedTo?.fullName || "—"}
                </span>
              </div>
            </div>

            <div
              className="rounded-xl p-3 space-y-1.5"
              style={{
                backgroundColor: "#f8fafc",
                border: "1px solid #cbd5e1",
              }}
            >
              <div
                style={{
                  fontSize: "11px",
                  fontWeight: 800,
                  color: "#0f766e",
                  borderBottom: "1px solid #e2e8f0",
                  paddingBottom: "4px",
                }}
              >
                الموقع ونطاق الجرد • Warehouse & Scope
              </div>
              <div className="flex justify-between">
                <span style={{ color: "#475569" }}>المستودع / المخزن:</span>
                <span className="font-extrabold" style={{ color: "#0f172a" }}>
                  {count.warehouse.name}
                </span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: "#475569" }}>عدد البنود:</span>
                <span className="font-bold font-mono" style={{ color: "#0f172a" }}>
                  {varianceSummary.countedLines} / {varianceSummary.totalLines}
                </span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: "#475569" }}>ملاحظات:</span>
                <span className="font-semibold truncate max-w-[200px]" style={{ color: "#334155" }}>
                  {count.notes || "—"}
                </span>
              </div>
            </div>
          </div>

          {/* Financial Variance Summary Strip (when lines counted) */}
          {varianceSummary.hasCounted && (
            <div
              className="grid grid-cols-3 gap-3 mb-4 text-xs saraya-print-avoid-break"
              style={{
                backgroundColor: "#f0fdfa",
                border: "1px solid #99f6e4",
                borderRadius: "10px",
                padding: "10px 14px",
              }}
            >
              <div>
                <div style={{ color: "#475569", fontWeight: 700 }}>قيمة الفائض الجردي</div>
                <div className="font-mono font-extrabold text-sm" style={{ color: "#047857" }}>
                  {formatMoney(varianceSummary.surplusText)}
                </div>
              </div>
              <div>
                <div style={{ color: "#475569", fontWeight: 700 }}>قيمة العجز الجردي</div>
                <div className="font-mono font-extrabold text-sm" style={{ color: "#be123c" }}>
                  {formatMoney(varianceSummary.shortageText)}
                </div>
              </div>
              <div>
                <div style={{ color: "#475569", fontWeight: 700 }}>صافي أثر التسوية</div>
                <div className="font-mono font-extrabold text-sm" style={{ color: "#0f172a" }}>
                  {formatMoney(varianceSummary.netText)}
                </div>
              </div>
            </div>
          )}

          {/* Lines Table */}
          <table
            className="w-full text-xs border-collapse mb-6"
            style={{ border: "1px solid #cbd5e1" }}
          >
            <thead>
              <tr style={{ backgroundColor: "#0f172a", color: "#ffffff" }}>
                <th className="py-2 px-2 text-center w-8">#</th>
                <th className="py-2 px-2 text-right">الكود</th>
                <th className="py-2 px-2 text-right">اسم الصنف</th>
                <th className="py-2 px-2 text-right">التشغيلة / الصلاحية</th>
                <th className="py-2 px-2 text-center">لقطة النظام</th>
                <th className="py-2 px-2 text-center w-24">العد الفعلي</th>
                <th className="py-2 px-2 text-center">الفرق</th>
                <th className="py-2 px-2 text-center">التكلفة</th>
              </tr>
            </thead>
            <tbody>
              {count.lines.map((line, idx) => {
                const counted =
                  line.physicalQty !== null && line.physicalQty !== undefined;
                return (
                  <tr
                    key={line.id}
                    style={{
                      backgroundColor: idx % 2 === 1 ? "#f8fafc" : "#ffffff",
                      borderBottom: "1px solid #e2e8f0",
                    }}
                  >
                    <td className="py-2 px-2 text-center font-mono" style={{ color: "#475569" }}>
                      {idx + 1}
                    </td>
                    <td className="py-2 px-2 font-mono font-bold" style={{ color: "#334155" }}>
                      {line.product.code || "—"}
                    </td>
                    <td className="py-2 px-2 font-bold" style={{ color: "#0f172a" }}>
                      {line.product.name}
                    </td>
                    <td className="py-2 px-2 font-mono" style={{ color: "#334155" }}>
                      <div>{line.batchNumber || "GENERAL"}</div>
                      {line.expiryDate && (
                        <div style={{ fontSize: "10px", color: "#475569" }}>
                          Exp: {fmtDate(line.expiryDate)}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-2 text-center font-mono font-bold" style={{ color: "#0f172a" }}>
                      {String(line.systemQty)}
                    </td>
                    <td className="py-2 px-2 text-center font-mono font-bold">
                      {counted ? (
                        <span style={{ color: "#0f766e" }}>{String(line.physicalQty)}</span>
                      ) : (
                        <div
                          className="h-5 w-full"
                          style={{ borderBottom: "1px dashed #64748b" }}
                        />
                      )}
                    </td>
                    <td className="py-2 px-2 text-center font-mono font-bold" style={{ color: "#334155" }}>
                      {counted ? String(line.variance ?? "0.000") : "—"}
                    </td>
                    <td className="py-2 px-2 text-center font-mono" style={{ color: "#334155" }}>
                      {formatMoney(line.costPrice ?? 0, false)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Closing Signatures & Footer */}
        <div className="saraya-print-avoid-break pt-4">
          <div
            className="grid grid-cols-3 gap-6 mb-5 text-center text-xs font-bold"
            style={{ color: "#0f172a" }}
          >
            <div className="pt-8" style={{ borderTop: "1px solid #94a3b8" }}>
              توقيع أمين المستودع
            </div>
            <div className="pt-8" style={{ borderTop: "1px solid #94a3b8" }}>
              توقيع لجنة الجرد
            </div>
            <div className="pt-8" style={{ borderTop: "1px solid #94a3b8" }}>
              اعتماد المدير المالي / المراقب
            </div>
          </div>

          <footer
            className="print-footer pt-2.5 flex items-center justify-between text-[10px]"
            style={{ borderTop: "1px solid #cbd5e1", color: "#475569" }}
          >
            <span>صادر عن نظام السرايا الطبي • Generated by Saraya Medical System</span>
            <span className="font-mono">
              Count #{count.id} • {fmtDate(new Date().toISOString())}
            </span>
          </footer>
        </div>
      </div>
    </div>
  );
}
