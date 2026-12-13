// src/pages/PaymentReceiptPrintPage.tsx
// صفحة طباعة مباشرة لإيصال الدفع — تُفتح بدون MainLayout

import { useParams } from "react-router-dom";
import { apiClient } from "../api/apiClient";
import { useQuery } from "@tanstack/react-query";
import type { OrganizationSettings } from "../types/organization";
import { Loader2 } from "lucide-react";
import { Money, formatMoney as formatMoneyUtil } from "../utils/money";
import { tafqeetArabic } from "../utils/tafqeet";
import type { InvoiceSettlementSummaryDto } from "./InvoicesListPage";

type EncounterType = "OPD" | "ER" | "IPD";

type Payment = {
  id: number;
  amount: number | string;
  method: string;
  paidAt: string;
  reference: string | null;
  cashierName?: string | null;
  isDepositApplication?: boolean;
  isGatewayPayment?: boolean;
  amountInWords?: string;
  dinarPart?: string;
  dirhamPart?: string;
  purpose?: string;
};

type Invoice = {
  id: number;
  status: string;
  totalAmount: number | string;
  discountAmount: number | string;
  paidAmount: number | string;
  remainingAmount: number | string;
  insuranceShare?: number | string;
  patientShare?: number | string;
  insuranceSettledAmount?: number | string;
  insuranceWrittenOffAmount?: number | string;
  totalCollectedAmount?: number | string;
  insuranceProviderName?: string | null;
  claimStatus?: string | null;
  currency: string;
  createdAt: string;
};

type Patient = {
  id: number;
  fullName: string;
  mrn: string;
};

type PaymentReceiptData = {
  payment: Payment;
  invoice: Invoice;
  settlementSummary?: InvoiceSettlementSummaryDto;
  patient: Patient | null;
  encounter: { id: number; type: EncounterType } | null;
};

function fmtDateTime(iso?: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("ar-LY-u-nu-latn", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtDate(iso?: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("ar-LY-u-nu-latn", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function fmtMoney(val: number | string | null | undefined) {
  return formatMoneyUtil(val, false);
}

function methodLabel(
  m: string,
  isDepositApplication?: boolean,
  isGatewayPayment?: boolean,
  reference?: string | null,
) {
  if (isDepositApplication) return "تطبيق أمانة";
  if (isGatewayPayment || reference?.startsWith("sb_txn_")) {
    return "دفع إلكتروني";
  }
  const map: Record<string, string> = {
    cash: "نقدي",
    card: "بطاقة مصرفية",
    credit_card: "بطاقة مصرفية",
    transfer: "تحويل بنكي",
    bank_transfer: "تحويل بنكي",
    online: "دفع إلكتروني",
    gateway: "دفع إلكتروني",
    insurance: "تسوية تأمينية",
    check: "شيك",
  };
  return map[m.toLowerCase()] || m;
}

function visitLabel(t: EncounterType) {
  const map: Record<EncounterType, string> = {
    OPD: "عيادات خارجية",
    ER: "طوارئ",
    IPD: "إيواء",
  };
  return map[t] || t;
}

export default function PaymentReceiptPrintPage() {
  const { id } = useParams();
  const paymentId = Number(id);

  const { data, isLoading, isError } = useQuery({
    queryKey: ["paymentReceipt", paymentId],
    queryFn: async () => {
      const res = await apiClient.get(`/cashier/payments/${paymentId}/receipt`);
      return res.data as PaymentReceiptData;
    },
    enabled: !!paymentId,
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
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "white",
        }}
      >
        <Loader2
          style={{ width: 40, height: 40, animation: "spin 1s linear infinite" }}
        />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "#e11d48",
          fontWeight: 700,
        }}
      >
        تعذر تحميل بيانات الإيصال
      </div>
    );
  }

  const { payment, invoice, settlementSummary, patient, encounter } = data;
  const remainingDec = Money.decimal(
    settlementSummary?.totalRemaining ?? invoice.remainingAmount ?? 0,
  );
  const insuranceShareDec = Money.decimal(
    settlementSummary?.effectiveInsuranceShare ?? invoice.insuranceShare ?? 0,
  );
  const insuranceSettledDec = Money.decimal(
    settlementSummary?.insuranceSettled ?? invoice.insuranceSettledAmount ?? 0,
  );
  const insuranceWrittenOffDec = Money.decimal(
    settlementSummary?.insuranceWrittenOff ??
      invoice.insuranceWrittenOffAmount ??
      0,
  );
  const patientPaidDec = Money.decimal(
    settlementSummary?.patientNetPaid ?? invoice.paidAmount ?? 0,
  );
  const isInsured = settlementSummary?.isInsured ?? insuranceShareDec.gt(0);
  const isFullyPaid =
    invoice.status === "PAID" || remainingDec.lte("0.001");
  const net = settlementSummary
    ? settlementSummary.effectiveNetTotal
    : Money.decimal(invoice.totalAmount ?? 0)
        .minus(Money.decimal(invoice.discountAmount ?? 0))
        .toFixed(3);
  const fixedPayment = Money.toFixed(payment.amount ?? 0, 3);
  const [rawDinar, fallbackDirham] = fixedPayment.split(".");
  const dinarPart =
    payment.dinarPart || rawDinar.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const dirhamPart = payment.dirhamPart || fallbackDirham;
  const amountInWords =
    payment.amountInWords ||
    tafqeetArabic(fixedPayment, { currency: invoice.currency || "LYD" });
  const purpose =
    payment.purpose ||
    (encounter?.type === "IPD"
      ? `فاتورة إيواء #${invoice.id}`
      : `فاتورة خدمات طبية #${invoice.id}`);
  const resolvedMethodLabel = methodLabel(
    payment.method,
    payment.isDepositApplication,
    payment.isGatewayPayment,
    payment.reference,
  );

  return (
    <div
      className="saraya-print-canvas"
      dir="rtl"
      style={{ background: "#f1f5f9", minHeight: "100vh", padding: "16px 12px" }}
    >
      <style>{`
        * { box-sizing: border-box; margin: 0; padding: 0; }

        body {
          font-family: 'Cairo', 'Noto Sans Arabic', 'Segoe UI', Tahoma, sans-serif;
          font-size: 12px;
          color: #1e293b;
          background: white;
          direction: rtl;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }

        @page {
          size: A4 portrait;
          margin: 8mm;
        }

        .receipt-page {
          max-width: 210mm;
          margin: 0 auto;
          padding: 18px 24px;
          background: #ffffff;
          border-radius: 12px;
          box-shadow: 0 10px 25px rgba(15, 23, 42, 0.08);
        }

        /* ── Header ── */
        .r-header {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          border-bottom: 2.5px solid #0f766e;
          padding-bottom: 10px;
          margin-bottom: 12px;
        }
        .r-org-name { font-size: 21px; font-weight: 800; color: #0f172a; margin-bottom: 2px; }
        .r-org-addr { font-size: 11px; color: #475569; max-width: 320px; line-height: 1.5; }
        .r-org-contacts { font-size: 10.5px; color: #475569; margin-top: 4px; display: flex; gap: 12px; }
        .r-doc-title { font-size: 22px; font-weight: 800; color: #064e3b; text-align: left; }
        .r-doc-sub { font-size: 10.5px; color: #0f766e; font-weight: 700; letter-spacing: 1.5px; text-transform: uppercase; text-align: left; }
        .r-doc-ref { font-size: 10.5px; color: #334155; font-family: monospace; font-weight: 700; background: #f1f5f9; padding: 2px 8px; border-radius: 4px; display: inline-block; margin-top: 4px; }
        .r-logo { height: 48px; width: auto; object-fit: contain; margin-bottom: 4px; }

        /* ── Success Banner ── */
        .r-success { text-align: center; margin-bottom: 10px; }
        .r-success-icon {
          display: inline-flex; align-items: center; justify-content: center;
          width: 38px; height: 38px; background: #dcfce7; border-radius: 50%; margin-bottom: 4px;
        }
        .r-success-icon svg { width: 20px; height: 20px; stroke: #16a34a; fill: none; stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; }
        .r-success-title { font-size: 17px; font-weight: 800; color: #15803d; }
        .r-success-sub { font-size: 11px; color: #475569; }

        /* ── Amount Box ── */
        .r-amount-box {
          background: linear-gradient(135deg, #ecfdf5, #f0f9ff);
          border: 1.5px solid #10b981;
          border-radius: 10px;
          padding: 12px 16px;
          text-align: center;
          margin-bottom: 12px;
        }
        .r-amount { font-size: 26px; font-weight: 900; color: #047857; font-variant-numeric: tabular-nums; }
        .r-currency { font-size: 14px; font-weight: 700; color: #475569; margin-right: 4px; }
        .r-method-badge {
          display: inline-flex; align-items: center; gap: 6px;
          background: white; border: 1px solid #cbd5e1; border-radius: 20px;
          padding: 3px 12px; font-size: 11px; font-weight: 700; color: #334155;
        }

        /* ── Info Grid ── */
        .r-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px; }
        .r-box { border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; }
        .r-box-header {
          background: #f8fafc; padding: 6px 12px;
          font-weight: 800; font-size: 12px; color: #0f172a;
          border-bottom: 1px solid #cbd5e1;
        }
        .r-box table { width: 100%; border-collapse: collapse; }
        .r-box th, .r-box td { padding: 5.5px 12px; text-align: right; font-size: 11.5px; border-bottom: 1px solid #f1f5f9; }
        .r-box th { color: #475569; font-weight: 600; white-space: nowrap; }
        .r-box td { color: #0f172a; font-weight: 700; }
        .r-box tr:last-child th, .r-box tr:last-child td { border-bottom: none; }

        /* ── Summary ── */
        .r-summary { border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; margin-bottom: 12px; }
        .r-summary-row { display: flex; justify-content: space-between; align-items: center; padding: 5.5px 14px; font-size: 12px; border-bottom: 1px solid #f1f5f9; }
        .r-summary-row:last-child { border-bottom: none; }
        .r-summary-label { color: #475569; font-weight: 600; }
        .r-summary-value { font-weight: 800; color: #0f172a; font-variant-numeric: tabular-nums; }
        .r-summary-hl { background: #f8fafc; }

        /* ── Status Badge ── */
        .r-badge { display: inline-block; padding: 2px 9px; border-radius: 6px; font-size: 10.5px; font-weight: 700; }
        .r-badge-paid { background: #dcfce7; color: #166534; border: 1px solid #bbf7d0; }
        .r-badge-partial { background: #fef3c7; color: #92400e; border: 1px solid #fde68a; }

        /* ── Notes ── */
        .r-notes {
          text-align: center; font-size: 10.5px; color: #475569;
          background: #f8fafc; border-radius: 8px; padding: 8px 12px;
          border: 1px solid #cbd5e1; line-height: 1.6; margin-bottom: 10px;
        }

        /* ── Signatures ── */
        .r-sigs { display: flex; justify-content: space-between; margin-top: 16px; padding-top: 8px; }
        .r-sig { text-align: center; width: 35%; }
        .r-sig-line { border-top: 1.5px dashed #94a3b8; margin-bottom: 5px; }
        .r-sig-label { font-size: 10.5px; color: #475569; font-weight: 700; }
        .r-sig-name { font-size: 10.5px; color: #0f172a; font-weight: 700; margin-top: 2px; }

        /* ── Footer ── */
        .r-footer {
          margin-top: 10px; padding-top: 8px; border-top: 1px solid #cbd5e1;
          display: flex; justify-content: space-between; align-items: center;
          font-size: 9.5px; color: #475569; font-weight: 600;
        }

        /* ── Screen-only action bar ── */
        .r-actions {
          max-width: 210mm; margin: 0 auto 12px;
          display: flex; justify-content: flex-end; gap: 8px;
          padding: 10px 18px; background: #ffffff; border-radius: 10px;
          border: 1px solid #cbd5e1;
        }
        .r-btn {
          padding: 7px 16px; border: none; border-radius: 8px;
          font-size: 12.5px; font-weight: 700; cursor: pointer;
          font-family: inherit; display: flex; align-items: center; gap: 6px;
        }
        .r-btn-primary { background: #0f766e; color: white; }
        .r-btn-secondary { background: white; color: #0f172a; border: 1px solid #cbd5e1; }

        @media print {
          .r-actions, .no-print { display: none !important; }
          .saraya-print-canvas { background: white !important; padding: 0 !important; margin: 0 !important; min-height: auto !important; }
          .receipt-page { padding: 0 !important; max-width: 100% !important; box-shadow: none !important; border-radius: 0 !important; }
        }
      `}</style>

      {/* ── Action Bar ── */}
      <div className="r-actions no-print print:hidden">
        <button
          type="button"
          className="r-btn r-btn-secondary"
          onClick={() => window.history.back()}
        >
          إغلاق
        </button>
        <button
          type="button"
          className="r-btn r-btn-primary"
          onClick={() => window.print()}
        >
          طباعة الإيصال
        </button>
      </div>

      <div className="receipt-page saraya-print-sheet">
        {/* ── Header ── */}
        <header className="print-header r-header">
          <div>
            <div className="r-org-name">
              {org?.displayNameAr || org?.displayName || "المستشفى"}
            </div>
            {org?.displayNameEn &&
              org.displayNameEn.trim() !==
                (org.displayNameAr || org.displayName || "").trim() && (
                <div
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    color: "#0f766e",
                    letterSpacing: "0.4px",
                    textTransform: "uppercase",
                    marginBottom: 3,
                  }}
                >
                  {org.displayNameEn}
                </div>
              )}
            <div className="r-org-addr">{org?.address || ""}</div>
            <div className="r-org-contacts">
              {org?.phone && <span dir="ltr">{org.phone}</span>}
              {org?.email && <span dir="ltr">{org.email}</span>}
            </div>
          </div>
          <div style={{ textAlign: "left" }}>
            {org?.logoUrl && <img src={org.logoUrl} alt="" className="r-logo" />}
            <div className="r-doc-title">إيصال قبض</div>
            <div className="r-doc-sub">PAYMENT RECEIPT</div>
            <div className="r-doc-ref" dir="ltr">
              #{payment.id}
            </div>
          </div>
        </header>

        {/* ── Success ── */}
        <div className="r-success">
          <div className="r-success-icon">
            <svg viewBox="0 0 24 24">
              <path d="M20 6 9 17l-5-5" />
            </svg>
          </div>
          <div className="r-success-title">تم استلام الدفعة بنجاح</div>
          <div className="r-success-sub">نشكركم لثقتكم بنا</div>
        </div>

        {/* ── Amount & Dinar/Dirham Ledger ── */}
        <div className="r-amount-box">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div
              data-testid="dinar-dirham-ledger"
              style={{
                display: "inline-flex",
                border: "1.5px solid #0f172a",
                borderRadius: 6,
                overflow: "hidden",
                background: "white",
                direction: "ltr",
              }}
            >
              <div
                style={{
                  minWidth: 68,
                  borderRight: "1px solid #0f172a",
                  textAlign: "center",
                }}
              >
                <div
                  style={{
                    fontSize: 9.5,
                    fontWeight: 700,
                    background: "#f8fafc",
                    borderBottom: "1px solid #cbd5e1",
                    padding: "2px 8px",
                  }}
                >
                  دينار
                </div>
                <div
                  style={{
                    fontSize: 15,
                    fontWeight: 800,
                    color: "#0f766e",
                    padding: "3px 8px",
                  }}
                >
                  {dinarPart}
                </div>
              </div>
              <div style={{ minWidth: 68, textAlign: "center" }}>
                <div
                  style={{
                    fontSize: 9.5,
                    fontWeight: 700,
                    background: "#f8fafc",
                    borderBottom: "1px solid #cbd5e1",
                    padding: "2px 8px",
                  }}
                >
                  درهم
                </div>
                <div
                  style={{
                    fontSize: 15,
                    fontWeight: 800,
                    color: "#0f766e",
                    padding: "3px 8px",
                  }}
                >
                  {dirhamPart}
                </div>
              </div>
            </div>

            <div>
              <span className="r-amount">
                <span dir="ltr">{fmtMoney(payment.amount)}</span>
              </span>
              <span className="r-currency" dir="ltr">
                &nbsp;{invoice.currency}
              </span>
            </div>

            <div>
              <span className="r-method-badge">
                <span>{resolvedMethodLabel}</span>
                <span>•</span>
                <span dir="ltr">{fmtDateTime(payment.paidAt)}</span>
              </span>
            </div>
          </div>

          {payment.reference && (
            <div style={{ marginTop: 6, fontSize: 10.5, color: "#475569" }}>
              رقم المرجع:{" "}
              <strong dir="ltr" style={{ fontFamily: "monospace" }}>
                {payment.reference}
              </strong>
            </div>
          )}
        </div>

        {/* ── Libyan Voucher Ledger Rows ── */}
        <div className="r-box" style={{ marginBottom: 12 }}>
          <table>
            <tbody>
              <tr>
                <th>رقم الملف (MRN)</th>
                <td dir="ltr" style={{ fontFamily: "monospace", textAlign: "right" }}>
                  {patient?.mrn || "—"}
                </td>
              </tr>
              <tr>
                <th>استلمت من</th>
                <td>{patient?.fullName || "—"}</td>
              </tr>
              <tr>
                <th>بالحروف</th>
                <td>{amountInWords}</td>
              </tr>
              <tr>
                <th>وذلك عن</th>
                <td>{purpose}</td>
              </tr>
              <tr>
                <th>اسم المستلم وتوقيعه</th>
                <td>{payment.cashierName || "أمين الخزينة"}</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* ── Info Grid ── */}
        <div className="r-grid">
          <div className="r-box">
            <div className="r-box-header">بيانات المريض</div>
            <table>
              <tbody>
                <tr>
                  <th>الاسم</th>
                  <td>{patient?.fullName || "—"}</td>
                </tr>
                <tr>
                  <th>رقم الملف</th>
                  <td dir="ltr" style={{ fontFamily: "monospace", textAlign: "right" }}>
                    {patient?.mrn || "—"}
                  </td>
                </tr>
                {encounter && (
                  <tr>
                    <th>نوع الزيارة</th>
                    <td>{visitLabel(encounter.type)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="r-box">
            <div className="r-box-header">بيانات الفاتورة</div>
            <table>
              <tbody>
                <tr>
                  <th>رقم الفاتورة</th>
                  <td dir="ltr" style={{ fontFamily: "monospace", textAlign: "right" }}>
                    #{invoice.id}
                  </td>
                </tr>
                <tr>
                  <th>التاريخ</th>
                  <td>{fmtDate(invoice.createdAt)}</td>
                </tr>
                <tr>
                  <th>الحالة</th>
                  <td>
                    <span
                      className={`r-badge ${isFullyPaid ? "r-badge-paid" : "r-badge-partial"}`}
                    >
                      {isFullyPaid ? "مدفوعة بالكامل" : "مدفوعة جزئياً"}
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* ── Summary ── */}
        <div className="r-summary">
          <div className="r-box-header">ملخص الفاتورة والتسويات</div>
          <div className="r-summary-row">
            <span className="r-summary-label">المبلغ الإجمالي:</span>
            <span className="r-summary-value">
              <span dir="ltr">
                {fmtMoney(invoice.totalAmount)}&nbsp;{invoice.currency}
              </span>
            </span>
          </div>
          {Money.decimal(invoice.discountAmount ?? 0).gt(0) && (
            <div className="r-summary-row">
              <span className="r-summary-label">الخصم:</span>
              <span className="r-summary-value" style={{ color: "#dc2626" }}>
                <span dir="ltr">
                  -{fmtMoney(invoice.discountAmount)}&nbsp;{invoice.currency}
                </span>
              </span>
            </div>
          )}
          <div className="r-summary-row r-summary-hl">
            <span className="r-summary-label">الصافي:</span>
            <span className="r-summary-value">
              <span dir="ltr">
                {fmtMoney(net)}&nbsp;{invoice.currency}
              </span>
            </span>
          </div>
          <div className="r-summary-row">
            <span className="r-summary-label">
              {isInsured ? "مدفوع المريض:" : "إجمالي المدفوع:"}
            </span>
            <span className="r-summary-value" style={{ color: "#047857" }}>
              <span dir="ltr">
                {fmtMoney(Money.toDbString(patientPaidDec))}&nbsp;{invoice.currency}
              </span>
            </span>
          </div>
          {insuranceSettledDec.gt(0) && (
            <div className="r-summary-row">
              <span className="r-summary-label">
                مسوّى التأمين
                {invoice.insuranceProviderName
                  ? ` (${invoice.insuranceProviderName})`
                  : ""}
                :
              </span>
              <span className="r-summary-value" style={{ color: "#047857" }}>
                <span dir="ltr">
                  {fmtMoney(Money.toDbString(insuranceSettledDec))}&nbsp;
                  {invoice.currency}
                </span>
              </span>
            </div>
          )}
          {insuranceWrittenOffDec.gt(0) && (
            <div className="r-summary-row">
              <span className="r-summary-label">شطب تعاقدي:</span>
              <span className="r-summary-value" style={{ color: "#b45309" }}>
                <span dir="ltr">
                  {fmtMoney(Money.toDbString(insuranceWrittenOffDec))}&nbsp;
                  {invoice.currency}
                </span>
              </span>
            </div>
          )}
          <div className="r-summary-row r-summary-hl">
            <span className="r-summary-label" style={{ fontWeight: 800 }}>
              المبلغ المتبقي:
            </span>
            <span
              className="r-summary-value"
              style={{
                fontSize: 16,
                color: remainingDec.gt("0.001") ? "#dc2626" : "#047857",
              }}
            >
              <span dir="ltr">
                {fmtMoney(Money.toDbString(remainingDec))}&nbsp;{invoice.currency}
              </span>
            </span>
          </div>
        </div>

        {/* ── Closing Block (Keep notes + signatures + footer on page 1) ── */}
        <div className="saraya-print-avoid-break">
          <div className="r-notes">
            <div>• هذا الإيصال دليل مالي على استلام الدفعة المذكورة ولا يُعتبر فاتورة خدمات</div>
            <div>• يرجى الاحتفاظ به للمراجعة والمطالبة</div>
          </div>

          <div className="r-sigs">
            <div className="r-sig">
              <div className="r-sig-line" />
              <div className="r-sig-label">توقيع المستلم (الكاشير)</div>
              {payment.cashierName && (
                <div className="r-sig-name">{payment.cashierName}</div>
              )}
            </div>
            <div className="r-sig">
              <div className="r-sig-line" />
              <div className="r-sig-label">توقيع الدافع (المريض)</div>
            </div>
          </div>

          <footer className="print-footer r-footer">
            <span>
              صادر عن نظام السرايا الطبي • Generated by Saraya Medical System
            </span>
            <span dir="ltr">{fmtDateTime(new Date().toISOString())}</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
