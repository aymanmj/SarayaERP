// src/pages/RefundVoucherPrintPage.tsx
// سند استرداد نقدي / إشعار دائن للمريض — A4 Cairo معزول الألوان

import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { apiClient } from "../api/apiClient";
import type { OrganizationSettings } from "../types/organization";
import { Money, formatMoney } from "../utils/money";
import { tafqeetArabic } from "../utils/tafqeet";

type VoucherData = {
  id: number;
  invoiceId: number;
  adjustmentId: number;
  paymentId: number;
  status: string;
  method: string;
  amount: string;
  currency: string;
  dinarPart?: string;
  dirhamPart?: string;
  amountInWords?: string;
  reason: string;
  reviewReason: string | null;
  executionReference: string | null;
  executionEvidence: string | null;
  createdAt: string;
  approvedAt: string | null;
  executedAt: string | null;
  postingEntryId: number | null;
  requestedBy?: { id: number; fullName: string } | null;
  reviewedBy?: { id: number; fullName: string } | null;
  executedBy?: { id: number; fullName: string } | null;
  invoice: {
    id: number;
    status: string;
    currency: string;
    totalAmount: string;
    paidAmount: string;
    patient: { id: number; fullName: string; mrn: string; phone?: string | null };
    encounter?: { id: number; type: string; status: string } | null;
  };
  adjustment: {
    id: number;
    kind: string;
    delta: string;
    reason: string;
  };
  payment: {
    id: number;
    amount: string;
    method: string;
    paidAt: string;
    reference: string | null;
  };
};

const METHOD_AR: Record<string, string> = {
  CASH: "نقدي",
  CARD: "بطاقة مصرفية",
  TRANSFER: "تحويل مصرفي",
  INSURANCE: "تسوية تأمينية",
  OTHER: "أخرى",
};

const VISIT_AR: Record<string, string> = {
  OPD: "عيادات خارجية",
  ER: "طوارئ",
  IPD: "إيواء",
};

const STATUS_AR: Record<string, string> = {
  EXECUTED: "منفّذ ومثبت محاسبيًا",
  DISBURSING: "محجوز قيد الصرف",
  APPROVED: "معتمد",
  PENDING: "قيد المراجعة",
  REJECTED: "مرفوض",
  CANCELLED: "ملغى",
};

function fmtDateTime(iso?: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("ar-LY-u-nu-latn", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function RefundVoucherPrintPage() {
  const { invoiceId, id } = useParams();
  const numericInvoiceId = Number(invoiceId);
  const numericRefundId = Number(id);

  const { data: org } = useQuery({
    queryKey: ["organizationSettings"],
    queryFn: async () =>
      (await apiClient.get<OrganizationSettings>("/settings/organization")).data,
    staleTime: 1000 * 60 * 30,
  });

  const { data, isLoading, isError } = useQuery({
    queryKey: ["refund-voucher-print", numericInvoiceId, numericRefundId],
    enabled:
      Number.isSafeInteger(numericInvoiceId) &&
      numericInvoiceId > 0 &&
      Number.isSafeInteger(numericRefundId) &&
      numericRefundId > 0,
    queryFn: async () =>
      (
        await apiClient.get<VoucherData>(
          `/billing/invoices/${numericInvoiceId}/refunds/${numericRefundId}/voucher`,
        )
      ).data,
  });

  if (isLoading) {
    return (
      <div
        dir="rtl"
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#f1f5f9",
          color: "#0f172a",
          fontFamily: "'Cairo', sans-serif",
          gap: 8,
        }}
      >
        <Loader2 className="w-5 h-5 animate-spin" />
        جارٍ تجهيز سند الاسترداد للطباعة...
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div
        dir="rtl"
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#f1f5f9",
          color: "#991b1b",
          fontFamily: "'Cairo', sans-serif",
          fontWeight: 700,
        }}
      >
        تعذر تحميل بيانات سند الاسترداد.
      </div>
    );
  }

  const fixedAmount = Money.toFixed(data.amount ?? 0, 3);
  const [rawDinar, fallbackDirham] = fixedAmount.split(".");
  const dinarPart =
    data.dinarPart || rawDinar.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const dirhamPart = data.dirhamPart || fallbackDirham;
  const currency = data.currency || data.invoice.currency || "LYD";
  const amountInWords =
    data.amountInWords || tafqeetArabic(fixedAmount, { currency });

  const displayName =
    org?.displayNameAr || org?.displayName || "نظام السرايا الطبي";
  const rawEn = org?.displayNameEn || org?.legalNameEn;
  const nameEn =
    rawEn && rawEn.trim() !== displayName.trim()
      ? rawEn
      : "Saraya Medical System";

  const isExecuted = data.status === "EXECUTED";

  return (
    <div
      className="saraya-print-canvas"
      dir="rtl"
      style={{
        background: "#f1f5f9",
        minHeight: "100vh",
        padding: "16px 12px",
        fontFamily: "'Cairo', 'Noto Sans Arabic', 'Segoe UI', Tahoma, sans-serif",
        color: "#0f172a",
      }}
    >
      <style>{`
        @page { size: A4 portrait; margin: 10mm; }
        .rv-sheet {
          max-width: 210mm;
          margin: 0 auto;
          padding: 20px 26px;
          background: #ffffff;
          color: #0f172a;
          border-radius: 12px;
          box-shadow: 0 10px 25px rgba(15, 23, 42, 0.08);
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }
        .rv-toolbar {
          max-width: 210mm;
          margin: 0 auto 12px;
          display: flex;
          justify-content: flex-end;
          gap: 8px;
        }
        .rv-sigs {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 18px;
          margin-top: 28px;
          break-inside: avoid;
        }
        @media print {
          .saraya-print-canvas { background: #ffffff !important; padding: 0 !important; }
          .rv-toolbar { display: none !important; }
          .rv-sheet { box-shadow: none !important; border-radius: 0 !important; padding: 0 !important; }
        }
      `}</style>

      {/* Action Bar */}
      <div className="rv-toolbar print:hidden">
        <button
          type="button"
          onClick={() => window.print()}
          style={{
            background: "#0f766e",
            color: "#ffffff",
            border: "none",
            borderRadius: 8,
            padding: "8px 18px",
            fontSize: 12.5,
            fontWeight: 700,
            cursor: "pointer",
          }}
        >
          طباعة سند الاسترداد
        </button>
        <button
          type="button"
          onClick={() => window.close()}
          style={{
            background: "#ffffff",
            color: "#0f172a",
            border: "1px solid #cbd5e1",
            borderRadius: 8,
            padding: "8px 16px",
            fontSize: 12.5,
            fontWeight: 700,
            cursor: "pointer",
          }}
        >
          إغلاق
        </button>
      </div>

      <article className="rv-sheet">
        {/* Header */}
        <header
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            borderBottom: "2.5px solid #0f766e",
            paddingBottom: 12,
            marginBottom: 14,
            gap: 16,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {org?.logoUrl && (
              <img
                src={org.logoUrl}
                alt={displayName}
                style={{ height: 50, width: "auto", objectFit: "contain" }}
              />
            )}
            <div>
              <div style={{ fontSize: 19, fontWeight: 800, color: "#0f172a" }}>
                {displayName}
              </div>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: "#0f766e" }}>
                {nameEn}
              </div>
              <div style={{ fontSize: 10.5, color: "#475569", marginTop: 2 }}>
                {[org?.address, org?.phone, org?.email]
                  .filter(Boolean)
                  .join(" • ")}
              </div>
            </div>
          </div>

          <div style={{ textAlign: "left" }}>
            <div style={{ fontSize: 18, fontWeight: 800, color: "#0f172a" }}>
              سند استرداد نقدي / إشعار دائن
            </div>
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: "#0f766e",
                letterSpacing: 0.9,
                textTransform: "uppercase",
              }}
            >
              PATIENT REFUND VOUCHER / CREDIT NOTE
            </div>
            <div
              style={{
                marginTop: 5,
                display: "flex",
                justifyContent: "flex-end",
                gap: 6,
                alignItems: "center",
              }}
            >
              <span
                style={{
                  background: isExecuted ? "#dcfce7" : "#fef3c7",
                  color: isExecuted ? "#166534" : "#92400e",
                  border: `1px solid ${isExecuted ? "#86efac" : "#fcd34d"}`,
                  borderRadius: 6,
                  padding: "2px 8px",
                  fontSize: 10.5,
                  fontWeight: 700,
                }}
              >
                {STATUS_AR[data.status] || data.status}
              </span>
              <span
                style={{
                  background: "#f1f5f9",
                  border: "1px solid #cbd5e1",
                  borderRadius: 6,
                  padding: "2px 10px",
                  fontFamily: "monospace",
                  fontWeight: 800,
                  fontSize: 12,
                }}
              >
                #{data.id}
              </span>
            </div>
          </div>
        </header>

        {/* Dinar/Dirham Amount Box */}
        <section
          style={{
            background: "#f8fafc",
            border: "1.5px solid #0f766e",
            borderRadius: 10,
            padding: "12px 16px",
            marginBottom: 14,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          {/* Left: Dinar | Right: Dirham */}
          <div
            data-testid="dinar-dirham-ledger"
            style={{
              display: "inline-flex",
              border: "1.5px solid #0f172a",
              borderRadius: 6,
              overflow: "hidden",
              background: "#ffffff",
              direction: "ltr",
            }}
          >
            <div
              data-testid="dinar-cell"
              style={{
                minWidth: 74,
                borderRight: "1px solid #0f172a",
                textAlign: "center",
              }}
            >
              <div
                style={{
                  fontSize: 9.5,
                  fontWeight: 700,
                  background: "#f1f5f9",
                  borderBottom: "1px solid #cbd5e1",
                  padding: "2px 8px",
                }}
              >
                دينار
              </div>
              <div
                style={{
                  fontSize: 16,
                  fontWeight: 800,
                  color: "#0f766e",
                  padding: "4px 10px",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {dinarPart}
              </div>
            </div>
            <div
              data-testid="dirham-cell"
              style={{ minWidth: 68, textAlign: "center" }}
            >
              <div
                style={{
                  fontSize: 9.5,
                  fontWeight: 700,
                  background: "#f1f5f9",
                  borderBottom: "1px solid #cbd5e1",
                  padding: "2px 8px",
                }}
              >
                درهم
              </div>
              <div
                style={{
                  fontSize: 16,
                  fontWeight: 800,
                  color: "#0f766e",
                  padding: "4px 10px",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {dirhamPart}
              </div>
            </div>
          </div>

          <div style={{ textAlign: "left" }}>
            <div style={{ fontSize: 10.5, color: "#475569", fontWeight: 700 }}>
              المبلغ المسترد ({METHOD_AR[data.method] || data.method})
            </div>
            <div
              dir="ltr"
              style={{
                fontSize: 22,
                fontWeight: 900,
                color: "#0f766e",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {formatMoney(fixedAmount, false, 3)} {currency}
            </div>
          </div>

          <div
            style={{
              width: "100%",
              borderTop: "1px dashed #cbd5e1",
              paddingTop: 6,
              fontSize: 11.5,
              color: "#1e293b",
              fontWeight: 700,
            }}
          >
            المبلغ كتابةً: {amountInWords}
          </div>
        </section>

        {/* Patient & Invoice Grid */}
        <section
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 12,
            marginBottom: 14,
            fontSize: 11.5,
          }}
        >
          <div
            style={{
              border: "1px solid #cbd5e1",
              borderRadius: 8,
              padding: "10px 12px",
            }}
          >
            <div
              style={{
                fontWeight: 800,
                color: "#0f766e",
                borderBottom: "1px solid #e2e8f0",
                paddingBottom: 4,
                marginBottom: 6,
              }}
            >
              بيانات المريض / المستفيد
            </div>
            <div>
              <strong>الاسم:</strong> {data.invoice.patient.fullName}
            </div>
            <div>
              <strong>رقم الملف (MRN):</strong>{" "}
              <span style={{ fontFamily: "monospace" }}>
                {data.invoice.patient.mrn}
              </span>
            </div>
            {data.invoice.patient.phone && (
              <div>
                <strong>الهاتف:</strong>{" "}
                <span dir="ltr">{data.invoice.patient.phone}</span>
              </div>
            )}
            {data.invoice.encounter?.type && (
              <div>
                <strong>نوع الزيارة:</strong>{" "}
                {VISIT_AR[data.invoice.encounter.type] ||
                  data.invoice.encounter.type}
              </div>
            )}
          </div>

          <div
            style={{
              border: "1px solid #cbd5e1",
              borderRadius: 8,
              padding: "10px 12px",
            }}
          >
            <div
              style={{
                fontWeight: 800,
                color: "#0f766e",
                borderBottom: "1px solid #e2e8f0",
                paddingBottom: 4,
                marginBottom: 6,
              }}
            >
              المرجع المالي والقيد
            </div>
            <div>
              <strong>الفاتورة الأصلية:</strong>{" "}
              <span style={{ fontFamily: "monospace" }}>#{data.invoiceId}</span>
            </div>
            <div>
              <strong>إيصال التحصيل الأصلي:</strong>{" "}
              <span style={{ fontFamily: "monospace" }}>
                #{data.paymentId} ({METHOD_AR[data.payment.method] || data.payment.method})
              </span>
            </div>
            <div>
              <strong>الإشعار الدائن المرتبط:</strong>{" "}
              <span style={{ fontFamily: "monospace" }}>
                #{data.adjustmentId}
              </span>
            </div>
            <div>
              <strong>رقم القيد المحاسبي:</strong>{" "}
              <span style={{ fontFamily: "monospace" }}>
                {data.postingEntryId ? `#${data.postingEntryId}` : "—"}
              </span>
            </div>
          </div>
        </section>

        {/* 4-Eyes Audit Trail & Payout Evidence */}
        <section
          style={{
            border: "1px solid #cbd5e1",
            borderRadius: 8,
            padding: "10px 14px",
            marginBottom: 14,
            background: "#f8fafc",
            fontSize: 11.5,
            lineHeight: 1.75,
          }}
        >
          <div
            style={{
              fontWeight: 800,
              color: "#0f766e",
              borderBottom: "1px solid #e2e8f0",
              paddingBottom: 4,
              marginBottom: 6,
            }}
          >
            سلسلة الاعتماد الرباعي (4 عيون) وإثبات الصرف
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(3, 1fr)",
              gap: 10,
              marginBottom: 8,
            }}
          >
            <div>
              <div style={{ fontSize: 10, color: "#475569" }}>مقدّم الطلب</div>
              <div style={{ fontWeight: 700 }}>
                {data.requestedBy?.fullName || "—"}
              </div>
              <div style={{ fontSize: 10, color: "#64748b" }} dir="ltr">
                {fmtDateTime(data.createdAt)}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 10, color: "#475569" }}>المعتمد المالي</div>
              <div style={{ fontWeight: 700 }}>
                {data.reviewedBy?.fullName || "—"}
              </div>
              <div style={{ fontSize: 10, color: "#64748b" }} dir="ltr">
                {fmtDateTime(data.approvedAt)}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 10, color: "#475569" }}>المنفّذ (الصرف)</div>
              <div style={{ fontWeight: 700 }}>
                {data.executedBy?.fullName || "—"}
              </div>
              <div style={{ fontSize: 10, color: "#64748b" }} dir="ltr">
                {fmtDateTime(data.executedAt)}
              </div>
            </div>
          </div>

          <div>
            <strong>سبب الاسترداد:</strong> {data.reason}
          </div>
          <div>
            <strong>مرجع الصرف / تأكيد البنك:</strong>{" "}
            <span style={{ fontFamily: "monospace" }}>
              {data.executionReference || "—"}
            </span>
          </div>
          <div>
            <strong>دليل استلام المستفيد:</strong>{" "}
            {data.executionEvidence || "—"}
          </div>
        </section>

        {/* Signatures */}
        <section className="rv-sigs">
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 32 }}>
              المستفيد / المريض (المستلم)
            </div>
            <div
              style={{
                borderTop: "1.5px dashed #64748b",
                paddingTop: 4,
                fontSize: 10,
                color: "#475569",
              }}
            >
              الاسم والتوقيع
            </div>
          </div>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 32 }}>
              أمين الصندوق / المنفّذ
            </div>
            <div
              style={{
                borderTop: "1.5px dashed #64748b",
                paddingTop: 4,
                fontSize: 10,
                color: "#475569",
              }}
            >
              التوقيع والختم
            </div>
          </div>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 32 }}>
              المراجعة والاعتماد المالي
            </div>
            <div
              style={{
                borderTop: "1.5px dashed #64748b",
                paddingTop: 4,
                fontSize: 10,
                color: "#475569",
              }}
            >
              التوقيع والتاريخ
            </div>
          </div>
        </section>

        {/* Footer */}
        <footer
          style={{
            marginTop: 26,
            paddingTop: 10,
            borderTop: "1px solid #cbd5e1",
            display: "flex",
            justifyContent: "space-between",
            fontSize: 10,
            color: "#475569",
          }}
        >
          <span>
            صادر عن نظام السرايا الطبي · Generated by Saraya Medical System
          </span>
          <span dir="ltr">{fmtDateTime(new Date().toISOString())}</span>
        </footer>
      </article>
    </div>
  );
}
