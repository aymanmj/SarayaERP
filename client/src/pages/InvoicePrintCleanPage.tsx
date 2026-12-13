// src/pages/InvoicePrintCleanPage.tsx

import React from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Printer } from "lucide-react";
import { apiClient } from "../api/apiClient";
import { Money, formatMoney as formatOfficialMoney } from "../utils/money";
import { tafqeetArabic } from "../utils/tafqeet";
import { groupInvoiceCharges } from "../utils/invoiceGrouping";
import type { InvoiceSettlementSummaryDto } from "./InvoicesListPage";

type ChargeLite = {
  id: number;
  quantity: number | string;
  unitPrice: string | number;
  totalAmount: string | number;
  createdAt?: string | null;
  serviceItem: {
    id: number;
    name: string;
    code?: string | null;
    type?: string | null;
  };
};

function formatDate(iso?: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("ar-LY-u-nu-latn", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function formatDateTime(iso?: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("ar-LY-u-nu-latn", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatMoney(val: number | string | null | undefined) {
  return formatOfficialMoney(val ?? 0, false);
}

function formatQuantity(qty: number | string | null | undefined) {
  if (qty === null || qty === undefined || qty === "") return "0";
  const num = Number(qty);
  if (!Number.isFinite(num)) return String(qty);
  if (Number.isInteger(num)) return String(num);
  return num.toFixed(2).replace(/\.?0+$/, "");
}

const statusKeys: Record<string, string> = {
  DRAFT: "treasury.common.draft",
  ISSUED: "treasury.common.issued",
  PARTIALLY_PAID: "treasury.common.partiallyPaid",
  PAID: "treasury.common.paid",
  CANCELLED: "treasury.common.cancelled",
};

export default function InvoicePrintCleanPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { id } = useParams();
  const invoiceId = Number(id);

  const { data: orgSettings } = useQuery({
    queryKey: ["organizationSettings"],
    queryFn: async () => {
      try {
        const res = await apiClient.get("/settings/organization");
        return res.data;
      } catch (error) {
        console.error("Error fetching organization settings:", error);
        return null;
      }
    },
    staleTime: Infinity,
  });

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["invoicePrint", invoiceId],
    queryFn: async () => {
      if (!invoiceId) {
        throw new Error(
          t("treasury.shifts.toast.loadError", "رقم الفاتورة غير صحيح"),
        );
      }
      const res = await apiClient.get(`/billing/invoices/${invoiceId}/print`);
      return res.data;
    },
    enabled: !!invoiceId,
    retry: 1,
  });

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100 text-slate-700 font-bold">
        <div>{t("treasury.print.loading", "جاري تحميل الفاتورة...")}</div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100 text-rose-600 font-bold">
        {(error as any)?.message ||
          t("treasury.print.error", "تعذر تحميل الفاتورة")}
      </div>
    );
  }

  if (!data) return null;

  const { invoice, patient, encounter, charges, payments } = data;
  const settlementSummary = data.settlementSummary as
    | InvoiceSettlementSummaryDto
    | undefined;
  const pharmacyMap = (data as any).pharmacyMap || {};
  const isCreditNote = invoice.type === "CREDIT_NOTE";
  const isInpatient = encounter?.type === "IPD";
  const latestPayment =
    Array.isArray(payments) && payments.length > 0 ? payments[0] : null;
  const chargeGroups = isInpatient
    ? groupInvoiceCharges(charges as any[])
    : [];

  const subTotalDec = settlementSummary
    ? Money.decimal(settlementSummary.grossTotal ?? 0)
    : Money.sumDecimal(
        ...(charges as ChargeLite[]).map((c) => Money.decimal(c.totalAmount ?? 0)),
      );
  const discountDec = Money.decimal(
    settlementSummary?.discountAmount ?? invoice.discountAmount ?? 0,
  );
  const adjustmentDec = Money.decimal(
    settlementSummary?.adjustmentTotal ?? invoice.adjustmentAmount ?? 0,
  );
  const netTotalDec = settlementSummary
    ? Money.decimal(settlementSummary.effectiveNetTotal ?? 0)
    : subTotalDec.minus(discountDec);
  const paidDec = Money.decimal(
    settlementSummary?.patientNetPaid ?? invoice.paidAmount ?? 0,
  );
  const insuranceShareDec = Money.decimal(
    settlementSummary?.effectiveInsuranceShare ?? invoice.insuranceShare ?? 0,
  );
  const patientShareDec = Money.decimal(
    settlementSummary?.effectivePatientShare ?? invoice.patientShare ?? 0,
  );
  const insuranceSettledDec = settlementSummary
    ? Money.decimal(settlementSummary.insuranceSettled ?? 0)
    : insuranceShareDec.gt(0) && invoice.claimStatus === "PAID"
      ? insuranceShareDec
      : Money.decimal(0);
  const insuranceWrittenOffDec = Money.decimal(
    settlementSummary?.insuranceWrittenOff ?? 0,
  );
  const isInsuredInvoice =
    settlementSummary?.isInsured ?? insuranceShareDec.gt(0);
  const remainingDec = settlementSummary
    ? Money.decimal(settlementSummary.totalRemaining ?? 0)
    : netTotalDec.minus(paidDec).minus(insuranceSettledDec);

  const subTotal = Money.toDbString(subTotalDec);
  const discount = Money.toDbString(discountDec);
  const adjustment = Money.toDbString(adjustmentDec);
  const netTotal = Money.toDbString(netTotalDec);
  const paid = Money.toDbString(paidDec);
  const insuranceSettled = Money.toDbString(insuranceSettledDec);
  const insuranceWrittenOff = Money.toDbString(insuranceWrittenOffDec);
  const insuranceShare = Money.toDbString(insuranceShareDec);
  const patientShare = Money.toDbString(patientShareDec);
  const remaining = Money.toDbString(remainingDec);
  const currency = invoice.currency || "LYD";
  const amountInWordsText =
    tafqeetArabic(netTotal, { currency }) || invoice.amountInWords || "";

  const orgNameAr =
    orgSettings?.displayNameAr?.trim() ||
    orgSettings?.legalNameAr?.trim() ||
    orgSettings?.displayName?.trim() ||
    orgSettings?.legalName?.trim() ||
    t("treasury.print.orgDefaultName", "المستشفى المركزي");
  const orgNameEnRaw =
    orgSettings?.displayNameEn?.trim() ||
    orgSettings?.legalNameEn?.trim() ||
    "";
  const orgNameEn =
    orgNameEnRaw && orgNameEnRaw.trim() !== orgNameAr.trim() ? orgNameEnRaw : "";
  const logoSrc = orgSettings?.logoUrl || orgSettings?.logo || null;
  const insuranceProviderLabel = isInsuredInvoice
    ? invoice.insuranceProvider?.name ||
      t("treasury.print.insured", "تأمين صحي")
    : t("treasury.print.cashPatient", "نقدي (مريض)");

  const statusText = t(
    statusKeys[invoice.status] || invoice.status,
    invoice.status,
  ) as string;

  return (
    <div
      className={`saraya-print-canvas ${isCreditNote ? "ipc-credit" : ""}`}
      dir="rtl"
      style={{
        backgroundColor: "#e2e8f0",
        minHeight: "100vh",
        padding: "16px 12px 28px",
        color: "#0f172a",
        fontFamily: "'Cairo', 'Noto Sans Arabic', system-ui, -apple-system, sans-serif",
      }}
    >
      <style>{`
        @page {
          size: A4 portrait;
          margin: 8mm;
        }

        .ipc-actions {
          width: 210mm;
          max-width: 100%;
          margin: 0 auto 12px;
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 10px;
          padding: 10px 16px;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 12px;
          box-shadow: 0 2px 6px rgba(15, 23, 42, 0.06);
        }
        .ipc-btn-back {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 7px 14px;
          border-radius: 8px;
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #0f172a;
          font-size: 13px;
          font-weight: 700;
          cursor: pointer;
        }
        .ipc-btn-print {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 7px 18px;
          border-radius: 8px;
          border: none;
          background: #0f766e;
          color: #ffffff;
          font-size: 13px;
          font-weight: 800;
          cursor: pointer;
        }

        .ipc-sheet {
          width: 210mm;
          max-width: 100%;
          margin: 0 auto;
          background: #ffffff;
          color: #0f172a;
          padding: 18px 26px 14px;
          border-radius: 12px;
          box-shadow: 0 12px 30px rgba(15, 23, 42, 0.1);
          position: relative;
          font-size: 11px;
          line-height: 1.5;
        }

        .ipc-ribbon {
          height: 4px;
          width: 100%;
          background: linear-gradient(90deg, #0f766e 0%, #14b8a6 55%, #0f172a 100%);
          border-radius: 99px;
          margin-bottom: 10px;
        }
        .ipc-credit .ipc-ribbon {
          background: linear-gradient(90deg, #be123c 0%, #f43f5e 60%, #0f172a 100%);
        }

        .ipc-watermark {
          position: absolute;
          top: 42%;
          left: 50%;
          transform: translate(-50%, -50%) rotate(-28deg);
          font-size: 84px;
          font-weight: 800;
          color: rgba(190, 18, 60, 0.06);
          border: 5px solid rgba(190, 18, 60, 0.08);
          padding: 12px 48px;
          border-radius: 20px;
          pointer-events: none;
          z-index: 0;
        }

        .ipc-header {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          gap: 14px;
          padding-bottom: 10px;
          margin-bottom: 12px;
          border-bottom: 2px solid #e2e8f0;
          position: relative;
          z-index: 1;
        }
        .ipc-brand {
          display: flex;
          align-items: flex-start;
          gap: 11px;
        }
        .ipc-logo {
          width: 44px;
          height: 44px;
          border-radius: 10px;
          object-fit: contain;
          border: 1px solid #e2e8f0;
          background: #ffffff;
          padding: 2px;
          flex-shrink: 0;
        }
        .ipc-org-ar {
          font-size: 19px;
          font-weight: 800;
          color: #115e59;
          margin: 0;
          line-height: 1.25;
        }
        .ipc-credit .ipc-org-ar { color: #be123c; }
        .ipc-org-en {
          font-size: 10.5px;
          font-weight: 700;
          color: #1e293b;
          letter-spacing: 0.4px;
          text-transform: uppercase;
          margin: 2px 0 4px;
          text-align: right;
        }
        .ipc-org-contact {
          font-size: 10px;
          font-weight: 500;
          color: #475569;
          margin: 0;
        }

        .ipc-meta {
          text-align: left;
          display: flex;
          flex-direction: column;
          align-items: flex-end;
          gap: 4px;
          flex-shrink: 0;
        }
        .ipc-title-ar {
          font-size: 22px;
          font-weight: 800;
          color: #0f172a;
          margin: 0;
          line-height: 1.2;
        }
        .ipc-credit .ipc-title-ar { color: #be123c; }
        .ipc-title-en {
          font-size: 10px;
          font-weight: 700;
          color: #0f766e;
          letter-spacing: 1.3px;
          text-transform: uppercase;
        }
        .ipc-credit .ipc-title-en { color: #be123c; }
        .ipc-badges {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .ipc-doc-id {
          background: #0f172a;
          color: #ffffff;
          padding: 2.5px 10px;
          border-radius: 6px;
          font-size: 12px;
          font-weight: 700;
          direction: ltr;
        }
        .ipc-credit .ipc-doc-id { background: #be123c; }
        .ipc-status-pill {
          background: #f1f5f9;
          color: #1e293b;
          border: 1px solid #cbd5e1;
          padding: 2px 9px;
          border-radius: 99px;
          font-size: 10px;
          font-weight: 700;
        }
        .ipc-status-pill.paid {
          background: #dcfce7;
          color: #166534;
          border-color: #86efac;
        }

        .ipc-info-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 10px;
          margin-bottom: 12px;
          position: relative;
          z-index: 1;
        }
        .ipc-info-card {
          background: #f8fafc;
          border: 1px solid #cbd5e1;
          border-right: 4px solid #0f766e;
          border-radius: 8px;
          padding: 9px 12px;
        }
        .ipc-credit .ipc-info-card {
          background: #fff1f2;
          border-color: #fecdd3;
          border-right-color: #be123c;
        }
        .ipc-card-head {
          display: flex;
          justify-content: space-between;
          align-items: center;
          font-size: 10.5px;
          font-weight: 800;
          color: #115e59;
          padding-bottom: 4px;
          margin-bottom: 5px;
          border-bottom: 1px solid #e2e8f0;
        }
        .ipc-credit .ipc-card-head { color: #be123c; }
        .ipc-card-en {
          font-size: 9px;
          font-weight: 600;
          color: #475569;
        }
        .ipc-info-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 2px 0;
          font-size: 10px;
          gap: 8px;
        }
        .ipc-lbl { color: #475569; font-weight: 600; }
        .ipc-val { color: #0f172a; font-weight: 700; font-variant-numeric: tabular-nums; }

        .ipc-table {
          width: 100%;
          border-collapse: separate;
          border-spacing: 0;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          overflow: hidden;
          margin-bottom: 12px;
          position: relative;
          z-index: 1;
        }
        .ipc-table thead th {
          background: #0f766e;
          color: #ffffff;
          font-size: 10px;
          font-weight: 700;
          padding: 7px 9px;
        }
        .ipc-credit .ipc-table thead th { background: #be123c; }
        .ipc-table tbody td {
          padding: 5.5px 9px;
          font-size: 10px;
          border-bottom: 1px solid #e2e8f0;
          color: #1e293b;
          font-variant-numeric: tabular-nums;
          vertical-align: middle;
        }
        .ipc-table tbody tr:nth-child(even) td { background: #f8fafc; }
        .ipc-table tbody tr:last-child td { border-bottom: none; }
        .ipc-table tfoot td {
          background: #f8fafc;
          border-top: 1.5px solid #cbd5e1;
          padding: 6px 9px;
          font-size: 10px;
          font-weight: 700;
        }
        .ipc-group-row td {
          background: #e6f4f1 !important;
          color: #115e59 !important;
          font-weight: 800;
          border-top: 1px solid #99f6e4;
          border-bottom: 1px solid #99f6e4;
        }

        .ipc-summary {
          display: grid;
          grid-template-columns: 1.25fr 1fr;
          gap: 14px;
          align-items: start;
          margin-bottom: 10px;
        }
        .ipc-notes-box {
          background: #ffffff;
          border: 1px dashed #cbd5e1;
          border-radius: 8px;
          padding: 9px 12px;
        }
        .ipc-notes-title {
          font-size: 10.5px;
          font-weight: 800;
          color: #1e293b;
          margin-bottom: 4px;
        }
        .ipc-notes-list {
          margin: 0;
          padding: 0 14px 0 0;
          color: #475569;
          font-size: 9.5px;
          line-height: 1.6;
        }
        .ipc-totals-box {
          background: #f8fafc;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          padding: 10px 13px;
        }
        .ipc-tline {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 2.5px 0;
          font-size: 10px;
          font-weight: 600;
          color: #475569;
        }
        .ipc-tamt {
          font-weight: 700;
          color: #1e293b;
          font-variant-numeric: tabular-nums;
          direction: ltr;
        }
        .ipc-grand {
          margin-top: 7px;
          padding: 7px 10px;
          background: #f0fdfa;
          border: 1.5px solid #99f6e4;
          border-radius: 7px;
          display: flex;
          justify-content: space-between;
          align-items: center;
        }
        .ipc-credit .ipc-grand {
          background: #fff1f2;
          border-color: #fecdd3;
        }
        .ipc-tafqeet {
          margin-top: 6px;
          font-size: 9.5px;
          font-weight: 700;
          color: #1e293b;
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 6px;
          padding: 4px 8px;
          text-align: center;
        }
        .ipc-sigs {
          display: flex;
          justify-content: space-between;
          align-items: flex-end;
          padding-top: 8px;
          border-top: 1px solid #e2e8f0;
          margin-top: 6px;
        }
        .ipc-sig-box {
          width: 175px;
          text-align: center;
        }
        .ipc-sig-line {
          border-bottom: 1.5px dashed #cbd5e1;
          height: 22px;
          margin-bottom: 4px;
        }
        .ipc-sig-lbl {
          font-size: 9.5px;
          font-weight: 700;
          color: #475569;
        }
        .ipc-footer {
          margin-top: 8px;
          padding-top: 6px;
          border-top: 1px solid #cbd5e1;
          display: flex;
          justify-content: space-between;
          align-items: center;
          font-size: 9px;
          font-weight: 600;
          color: #475569;
        }

        @media print {
          .ipc-actions, .no-print { display: none !important; }
          .saraya-print-canvas {
            background: #ffffff !important;
            padding: 0 !important;
            margin: 0 !important;
            min-height: auto !important;
          }
          .ipc-sheet {
            width: 100% !important;
            padding: 4px 6px !important;
            box-shadow: none !important;
            border-radius: 0 !important;
          }
        }
      `}</style>

      {/* Screen-only Action Bar */}
      <div className="ipc-actions no-print print:hidden">
        <button
          type="button"
          className="ipc-btn-back"
          onClick={() => navigate(-1)}
        >
          <ArrowRight className="w-4 h-4" />
          <span>رجوع</span>
        </button>
        <button
          type="button"
          className="ipc-btn-print"
          onClick={() => window.print()}
        >
          <Printer className="w-4 h-4" />
          <span>طباعة الفاتورة</span>
        </button>
      </div>

      <div className="ipc-sheet saraya-print-sheet">
        {isCreditNote && <div className="ipc-watermark">إشعار دائن</div>}
        <div className="ipc-ribbon" />

        {/* Header */}
        <header className="print-header ipc-header">
          <div className="ipc-brand">
            {logoSrc ? (
              <img src={logoSrc} className="ipc-logo" alt="Logo" />
            ) : (
              <svg
                width="42"
                height="42"
                viewBox="0 0 44 44"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                style={{ flexShrink: 0 }}
              >
                <rect width="44" height="44" rx="11" fill="#0f766e" />
                <rect
                  x="4"
                  y="4"
                  width="36"
                  height="36"
                  rx="8"
                  stroke="rgba(255,255,255,0.28)"
                  strokeWidth="1.2"
                />
                <path
                  d="M19 11H25V19H33V25H25V33H19V25H11V19H19V11Z"
                  fill="#ffffff"
                />
              </svg>
            )}
            <div>
              <h1 className="ipc-org-ar">{orgNameAr}</h1>
              {orgNameEn && (
                <div className="ipc-org-en" dir="ltr">
                  {orgNameEn}
                </div>
              )}
              <p className="ipc-org-contact">
                {orgSettings?.address ||
                  t("treasury.print.orgDefaultAddress", "العنوان الرئيسي للمنشأة")}
                {orgSettings?.phone && (
                  <>
                    {" "}
                    &nbsp;|&nbsp;{" "}
                    <span dir="ltr" style={{ unicodeBidi: "isolate" }}>
                      {orgSettings.phone}
                    </span>
                  </>
                )}
                {orgSettings?.email && (
                  <>
                    {" "}
                    &nbsp;|&nbsp;{" "}
                    <span dir="ltr" style={{ unicodeBidi: "isolate" }}>
                      {orgSettings.email}
                    </span>
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="ipc-meta">
            <h2 className="ipc-title-ar">
              {isCreditNote
                ? t("treasury.print.creditNote", "إشعار دائن")
                : isInpatient
                  ? t("treasury.print.inpatientInvoice", "فاتورة إيواء")
                  : t("treasury.print.taxInvoice", "فاتورة")}
            </h2>
            <div className="ipc-title-en">
              {isCreditNote
                ? "CREDIT NOTE"
                : isInpatient
                  ? "INPATIENT INVOICE"
                  : "INVOICE"}
            </div>
            <div className="ipc-badges">
              <span
                className={`ipc-status-pill ${invoice.status === "PAID" ? "paid" : ""}`}
              >
                {statusText}
              </span>
              <span className="ipc-doc-id">#{invoice.id}</span>
            </div>
          </div>
        </header>

        {/* Info Cards */}
        <section className="ipc-info-grid">
          <div className="ipc-info-card">
            <div className="ipc-card-head">
              <span>تفاصيل المستند</span>
              <span className="ipc-card-en">Document Info</span>
            </div>
            <div className="ipc-info-row">
              <span className="ipc-lbl">تاريخ الإصدار</span>
              <span className="ipc-val" dir="ltr">
                {formatDate(invoice.createdAt)}
              </span>
            </div>
            {encounter?.admissionDate && (
              <div className="ipc-info-row">
                <span className="ipc-lbl">ت. الدخول</span>
                <span className="ipc-val" dir="ltr">
                  {formatDateTime(encounter.admissionDate)}
                </span>
              </div>
            )}
            {encounter?.dischargeDate && (
              <div className="ipc-info-row">
                <span className="ipc-lbl">ت. الخروج</span>
                <span className="ipc-val" dir="ltr">
                  {formatDateTime(encounter.dischargeDate)}
                </span>
              </div>
            )}
            {latestPayment && (
              <div className="ipc-info-row">
                <span className="ipc-lbl">إيصال رقم</span>
                <span className="ipc-val" dir="ltr">
                  #{latestPayment.id}
                </span>
              </div>
            )}
            <div className="ipc-info-row">
              <span className="ipc-lbl">حالة التسديد</span>
              <span className="ipc-val">{statusText}</span>
            </div>
            <div className="ipc-info-row">
              <span className="ipc-lbl">العملة المعتمدة</span>
              <span className="ipc-val" dir="ltr">
                {currency}
              </span>
            </div>
            {invoice.originalInvoiceId && (
              <div className="ipc-info-row">
                <span className="ipc-lbl">الفاتورة الأصلية</span>
                <span className="ipc-val" dir="ltr">
                  #{invoice.originalInvoiceId}
                </span>
              </div>
            )}
          </div>

          <div className="ipc-info-card">
            <div className="ipc-card-head">
              <span>بيانات المريض</span>
              <span className="ipc-card-en">Patient Details</span>
            </div>
            <div className="ipc-info-row">
              <span className="ipc-lbl">اسم المريض</span>
              <span className="ipc-val">{patient?.fullName || "—"}</span>
            </div>
            <div className="ipc-info-row">
              <span className="ipc-lbl">رقم الملف (MRN)</span>
              <span className="ipc-val" dir="ltr">
                {patient?.mrn || "—"}
              </span>
            </div>
            {encounter?.wardName && (
              <div className="ipc-info-row">
                <span className="ipc-lbl">الجناح / الإيواء</span>
                <span className="ipc-val">{encounter.wardName}</span>
              </div>
            )}
            <div className="ipc-info-row">
              <span className="ipc-lbl">الجهة الضامنة</span>
              <span className="ipc-val">{insuranceProviderLabel}</span>
            </div>
          </div>
        </section>

        {/* Items Table */}
        <table className="ipc-table">
          <thead>
            <tr>
              <th style={{ width: "6%", textAlign: "center" }}>#</th>
              <th style={{ width: "52%", textAlign: "right" }}>
                البيان والخدمة الطبية (Description)
              </th>
              <th style={{ width: "10%", textAlign: "center" }}>الكمية</th>
              <th style={{ width: "16%", textAlign: "left" }}>
                السعر ({currency})
              </th>
              <th style={{ width: "16%", textAlign: "left" }}>
                الإجمالي ({currency})
              </th>
            </tr>
          </thead>
          <tbody>
            {isInpatient && chargeGroups.length > 0
              ? chargeGroups.map((group) => (
                  <React.Fragment key={group.type}>
                    <tr className="ipc-group-row">
                      <td colSpan={4}>
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                          }}
                        >
                          <span>{group.labelAr}</span>
                          <span
                            dir="ltr"
                            style={{ fontSize: "9px", fontWeight: 700 }}
                          >
                            {group.labelEn}
                          </span>
                        </div>
                      </td>
                      <td style={{ textAlign: "left", direction: "ltr" }}>
                        {formatMoney(group.groupTotal)}
                      </td>
                    </tr>
                    {group.items.map((c: any, idx: number) => {
                      const subItems = pharmacyMap[c.id] ?? [];
                      return (
                        <React.Fragment key={c.id}>
                          <tr>
                            <td
                              style={{
                                textAlign: "center",
                                color: "#475569",
                                fontWeight: 600,
                              }}
                            >
                              {idx + 1}
                            </td>
                            <td style={{ fontWeight: 600 }}>
                              <div>{c.serviceItem.name}</div>
                              {(c.createdAt || c.serviceItem.code) && (
                                <div
                                  dir="ltr"
                                  style={{
                                    fontSize: "8.5px",
                                    color: "#475569",
                                    textAlign: "right",
                                  }}
                                >
                                  {c.createdAt ? formatDateTime(c.createdAt) : ""}
                                  {c.serviceItem.code
                                    ? ` · ${c.serviceItem.code}`
                                    : ""}
                                </div>
                              )}
                            </td>
                            <td style={{ textAlign: "center" }} dir="ltr">
                              {formatQuantity(c.quantity)}
                            </td>
                            <td style={{ textAlign: "left" }} dir="ltr">
                              {formatMoney(c.unitPrice)}
                            </td>
                            <td
                              style={{ textAlign: "left", fontWeight: 700 }}
                              dir="ltr"
                            >
                              {formatMoney(c.totalAmount)}
                            </td>
                          </tr>
                          {subItems.length > 0 && (
                            <tr>
                              <td colSpan={5} style={{ padding: 0 }} />
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </React.Fragment>
                ))
              : (charges as ChargeLite[]).map((c, idx) => (
                  <tr key={c.id}>
                    <td
                      style={{
                        textAlign: "center",
                        color: "#475569",
                        fontWeight: 600,
                      }}
                    >
                      {idx + 1}
                    </td>
                    <td style={{ fontWeight: 600 }}>
                      <span>{c.serviceItem.name}</span>
                      {c.serviceItem.code && (
                        <span
                          dir="ltr"
                          style={{
                            fontSize: "9px",
                            color: "#64748b",
                            marginRight: "6px",
                          }}
                        >
                          ({c.serviceItem.code})
                        </span>
                      )}
                    </td>
                    <td style={{ textAlign: "center" }} dir="ltr">
                      {formatQuantity(c.quantity)}
                    </td>
                    <td style={{ textAlign: "left" }} dir="ltr">
                      {formatMoney(c.unitPrice)}
                    </td>
                    <td
                      style={{ textAlign: "left", fontWeight: 700 }}
                      dir="ltr"
                    >
                      {formatMoney(c.totalAmount)}
                    </td>
                  </tr>
                ))}
          </tbody>
        </table>

        {/* Closing Block */}
        <div className="saraya-print-avoid-break">
          <section className="ipc-summary">
            <div className="ipc-notes-box">
              <div className="ipc-notes-title">
                الشروط والأحكام (Terms &amp; Conditions)
              </div>
              <ul className="ipc-notes-list">
                <li>تُعتبر هذه الفاتورة سندًا رسميًا صادرًا عن {orgNameAr}.</li>
                <li>
                  يرجى مراجعة قسم الحسابات خلال 3 أيام عمل في حال وجود أي ملاحظة.
                </li>
                <li>
                  يخضع استرداد المبالغ لسياسة الاسترجاع المعتمدة وخلال مدة أقصاها 14
                  يومًا.
                </li>
                <li>مستند إلكتروني معتمد صادر من نظام السرايا الطبي.</li>
              </ul>
              {amountInWordsText && (
                <div className="ipc-tafqeet">
                  <span style={{ color: "#475569", fontWeight: 600 }}>
                    {t("treasury.print.amountInWordsLabel", "المبلغ بالحروف:")}{" "}
                  </span>
                  {amountInWordsText}
                </div>
              )}
            </div>

            <div className="ipc-totals-box">
              <div className="ipc-tline">
                <span>المجموع الفرعي (Subtotal)</span>
                <span className="ipc-tamt">{formatMoney(subTotal)}</span>
              </div>

              {discountDec.gt(0) && (
                <div className="ipc-tline" style={{ color: "#be123c" }}>
                  <span>الخصم (Discount)</span>
                  <span className="ipc-tamt" style={{ color: "#be123c" }}>
                    -{formatMoney(discount)}
                  </span>
                </div>
              )}

              {!adjustmentDec.isZero() && (
                <div className="ipc-tline">
                  <span>التسويات والتصحيحات (Adjustments)</span>
                  <span className="ipc-tamt">{formatMoney(adjustment)}</span>
                </div>
              )}

              {isInsuredInvoice && (
                <>
                  <div className="ipc-tline">
                    <span>حصة التأمين (Insurance Share)</span>
                    <span className="ipc-tamt">
                      {formatMoney(insuranceShare)}
                    </span>
                  </div>
                  <div className="ipc-tline">
                    <span>حصة المريض (Patient Share)</span>
                    <span className="ipc-tamt">
                      {formatMoney(patientShare)}
                    </span>
                  </div>
                </>
              )}

              <div className="ipc-tline">
                <span>
                  {isInsuredInvoice
                    ? "مدفوع المريض (Patient Paid)"
                    : t("treasury.print.paid", "المبلغ المدفوع (Paid)")}
                </span>
                <span className="ipc-tamt" style={{ color: "#047857" }}>
                  {formatMoney(paid)}
                </span>
              </div>

              {insuranceSettledDec.gt(0) && (
                <div className="ipc-tline">
                  <span>مسوّى التأمين:</span>
                  <span className="ipc-tamt" style={{ color: "#047857" }}>
                    {formatMoney(insuranceSettled)}
                  </span>
                </div>
              )}

              {insuranceWrittenOffDec.gt(0) && (
                <div className="ipc-tline">
                  <span>شطب تعاقدي:</span>
                  <span className="ipc-tamt" style={{ color: "#b45309" }}>
                    {formatMoney(insuranceWrittenOff)}
                  </span>
                </div>
              )}

              <div className="ipc-tline">
                <span>المتبقي الفعلي (Remaining)</span>
                <span
                  className="ipc-tamt"
                  style={{
                    color: remainingDec.gt("0.001") ? "#b45309" : "#047857",
                  }}
                >
                  {formatMoney(remaining)}
                </span>
              </div>

              <div className="ipc-grand">
                <div>
                  <div
                    style={{
                      fontSize: "11.5px",
                      fontWeight: 800,
                      color: isCreditNote ? "#be123c" : "#115e59",
                    }}
                  >
                    الإجمالي الكلي
                  </div>
                  <div
                    style={{
                      fontSize: "8.5px",
                      fontWeight: 600,
                      color: isCreditNote ? "#be123c" : "#0f766e",
                    }}
                  >
                    Net Total ({currency})
                  </div>
                </div>
                <div
                  style={{
                    fontSize: "15px",
                    fontWeight: 800,
                    color: isCreditNote ? "#be123c" : "#115e59",
                    direction: "ltr",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {formatMoney(netTotal)}
                </div>
              </div>
            </div>
          </section>

          <div className="ipc-sigs">
            <div className="ipc-sig-box">
              <div className="ipc-sig-line" />
              <div className="ipc-sig-lbl">
                {t("treasury.print.cashier", "توقيع الخزينة / أمين الصندوق")}
              </div>
            </div>
            <div className="ipc-sig-box">
              <div className="ipc-sig-line" />
              <div className="ipc-sig-lbl">
                {t("treasury.print.receiver", "ختم المؤسسة المعتمد")}
              </div>
            </div>
          </div>

          <footer className="print-footer ipc-footer">
            <span>
              صادر عن نظام السرايا الطبي &nbsp;•&nbsp; Generated by Saraya Medical
              System
            </span>
            <span dir="ltr">{formatDateTime(new Date().toISOString())}</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
