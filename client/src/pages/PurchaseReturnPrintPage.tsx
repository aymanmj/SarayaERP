// src/pages/PurchaseReturnPrintPage.tsx
// إشعار مدين / محضر مرتجع مشتريات رسمي للطباعة — A4 Cairo معزول الألوان

import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { apiClient } from "../api/apiClient";
import type { OrganizationSettings } from "../types/organization";
import { Money, formatMoney } from "../utils/money";
import { tafqeetArabic } from "../utils/tafqeet";

type ReturnPrintData = {
  id: number;
  returnDate: string;
  status: string;
  reason: string | null;
  totalAmount: string;
  vatAmount: string;
  netAmount: string;
  currency: string;
  amountInWords?: string;
  dinarPart?: string;
  dirhamPart?: string;
  createdBy?: { id: number; fullName: string } | null;
  supplier: {
    id: number;
    name: string;
    code: string | null;
    phone: string | null;
    email: string | null;
    address: string | null;
  };
  purchaseInvoice: {
    id: number;
    invoiceNumber: string | null;
    invoiceDate: string;
    currency: string;
    warehouse?: { id: number; name: string } | null;
  };
  accountingEntry?: {
    id: number;
    entryDate: string;
    description: string | null;
  } | null;
  lines: {
    id: number;
    quantity: string;
    unitPrice: string;
    totalAmount: string;
    description: string | null;
    product?: { id: number; code: string; name: string } | null;
    purchaseInvoiceLine?: {
      batchNumber: string | null;
      expiryDate: string | null;
    } | null;
    productStock?: {
      batchNumber: string | null;
      expiryDate: string | null;
    } | null;
  }[];
};

function fmtDate(iso?: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("ar-LY-u-nu-latn", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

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

export default function PurchaseReturnPrintPage() {
  const { id } = useParams();
  const returnId = Number(id);

  const { data: org } = useQuery({
    queryKey: ["organizationSettings"],
    queryFn: async () =>
      (await apiClient.get<OrganizationSettings>("/settings/organization")).data,
    staleTime: 1000 * 60 * 30,
  });

  const { data, isLoading, isError } = useQuery({
    queryKey: ["purchase-return-print", returnId],
    enabled: Number.isSafeInteger(returnId) && returnId > 0,
    queryFn: async () =>
      (await apiClient.get<ReturnPrintData>(`/purchases/returns/${returnId}`))
        .data,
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
        جارٍ تجهيز إشعار مرتجع المشتريات للطباعة...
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
        تعذر تحميل بيانات إشعار مرتجع المشتريات.
      </div>
    );
  }

  const fixedNet = Money.toFixed(data.netAmount ?? 0, 3);
  const [rawDinar, fallbackDirham] = fixedNet.split(".");
  const dinarPart =
    data.dinarPart || rawDinar.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const dirhamPart = data.dirhamPart || fallbackDirham;
  const currency = data.currency || data.purchaseInvoice.currency || "LYD";
  const amountInWords =
    data.amountInWords || tafqeetArabic(fixedNet, { currency });

  const displayName =
    org?.displayNameAr || org?.displayName || "نظام السرايا الطبي";
  const rawEn = org?.displayNameEn || org?.legalNameEn;
  const nameEn =
    rawEn && rawEn.trim() !== displayName.trim()
      ? rawEn
      : "Saraya Medical System";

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
        .pr-sheet {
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
        .pr-toolbar {
          max-width: 210mm;
          margin: 0 auto 12px;
          display: flex;
          justify-content: flex-end;
          gap: 8px;
        }
        .pr-table { width: 100%; border-collapse: collapse; }
        .pr-table th, .pr-table td {
          border: 1px solid #cbd5e1;
          padding: 7px 10px;
          font-size: 11.5px;
          text-align: right;
        }
        .pr-table th {
          background: #0f766e;
          color: #ffffff;
          font-weight: 700;
        }
        .pr-sigs {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 18px;
          margin-top: 26px;
          break-inside: avoid;
        }
        @media print {
          .saraya-print-canvas { background: #ffffff !important; padding: 0 !important; }
          .pr-toolbar { display: none !important; }
          .pr-sheet { box-shadow: none !important; border-radius: 0 !important; padding: 0 !important; }
        }
      `}</style>

      {/* Action Bar */}
      <div className="pr-toolbar print:hidden">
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
          طباعة إشعار المرتجع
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

      <article className="pr-sheet">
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
              <div
                style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: "#0f766e",
                }}
              >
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
              إشعار مدين — مرتجع مشتريات
            </div>
            <div
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                color: "#0f766e",
                letterSpacing: 1,
                textTransform: "uppercase",
              }}
            >
              PURCHASE RETURN / DEBIT NOTE
            </div>
            <div
              style={{
                display: "inline-block",
                marginTop: 5,
                background: "#f1f5f9",
                border: "1px solid #cbd5e1",
                borderRadius: 6,
                padding: "2px 10px",
                fontFamily: "monospace",
                fontWeight: 800,
                fontSize: 12,
                color: "#0f172a",
              }}
            >
              #{data.id}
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
              صافي قيمة الإشعار المدين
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
              {formatMoney(fixedNet, false, 3)} {currency}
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

        {/* Info Grid */}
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
              بيانات المورد
            </div>
            <div>
              <strong>الاسم:</strong> {data.supplier.name}
            </div>
            {data.supplier.code && (
              <div>
                <strong>الكود:</strong>{" "}
                <span style={{ fontFamily: "monospace" }}>
                  {data.supplier.code}
                </span>
              </div>
            )}
            {data.supplier.phone && (
              <div>
                <strong>الهاتف:</strong>{" "}
                <span dir="ltr">{data.supplier.phone}</span>
              </div>
            )}
            {data.supplier.address && (
              <div>
                <strong>العنوان:</strong> {data.supplier.address}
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
              بيانات المستند والقيد
            </div>
            <div>
              <strong>تاريخ المرتجع:</strong> {fmtDate(data.returnDate)}
            </div>
            <div>
              <strong>فاتورة الشراء الأصلية:</strong>{" "}
              <span style={{ fontFamily: "monospace" }}>
                {data.purchaseInvoice.invoiceNumber ||
                  `#${data.purchaseInvoice.id}`}
              </span>
            </div>
            <div>
              <strong>المخزن:</strong>{" "}
              {data.purchaseInvoice.warehouse?.name || "—"}
            </div>
            <div>
              <strong>القيد المحاسبي:</strong>{" "}
              <span style={{ fontFamily: "monospace" }}>
                {data.accountingEntry ? `#${data.accountingEntry.id}` : "—"}
              </span>
            </div>
            <div>
              <strong>محرر المستند:</strong> {data.createdBy?.fullName || "—"}
            </div>
          </div>
        </section>

        {/* Reason */}
        <section
          style={{
            border: "1px solid #cbd5e1",
            borderRadius: 8,
            padding: "8px 12px",
            marginBottom: 14,
            fontSize: 11.5,
            background: "#f8fafc",
          }}
        >
          <strong>سبب الإرجاع ومحضر تسليم البضاعة:</strong>{" "}
          {data.reason || "—"}
        </section>

        {/* Lines Table */}
        <table className="pr-table">
          <thead>
            <tr>
              <th style={{ width: 38, textAlign: "center" }}>#</th>
              <th>الصنف والكود</th>
              <th>التشغيلة / الصلاحية</th>
              <th style={{ textAlign: "center" }}>الكمية</th>
              <th style={{ textAlign: "left" }}>سعر الوحدة</th>
              <th style={{ textAlign: "left" }}>الإجمالي ({currency})</th>
            </tr>
          </thead>
          <tbody>
            {data.lines.map((line, index) => (
              <tr key={line.id}>
                <td style={{ textAlign: "center", fontFamily: "monospace" }}>
                  {index + 1}
                </td>
                <td>
                  <div style={{ fontWeight: 700 }}>
                    {line.product?.name || line.description || "—"}
                  </div>
                  {line.product?.code && (
                    <div
                      style={{
                        fontSize: 10,
                        color: "#475569",
                        fontFamily: "monospace",
                      }}
                    >
                      {line.product.code}
                    </div>
                  )}
                </td>
                <td style={{ fontFamily: "monospace", fontSize: 11 }}>
                  <div>
                    {line.productStock?.batchNumber ||
                      line.purchaseInvoiceLine?.batchNumber ||
                      "GENERAL"}
                  </div>
                  {(line.productStock?.expiryDate ||
                    line.purchaseInvoiceLine?.expiryDate) && (
                    <div style={{ fontSize: 10, color: "#475569" }}>
                      {fmtDate(
                        line.productStock?.expiryDate ||
                          line.purchaseInvoiceLine?.expiryDate,
                      )}
                    </div>
                  )}
                </td>
                <td
                  dir="ltr"
                  style={{ textAlign: "center", fontFamily: "monospace" }}
                >
                  {Money.toFixed(line.quantity, 3)}
                </td>
                <td
                  dir="ltr"
                  style={{ textAlign: "left", fontFamily: "monospace" }}
                >
                  {formatMoney(line.unitPrice, false, 3)}
                </td>
                <td
                  dir="ltr"
                  style={{
                    textAlign: "left",
                    fontFamily: "monospace",
                    fontWeight: 800,
                  }}
                >
                  {formatMoney(line.totalAmount, false, 3)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {/* 3-Column Signatures */}
        <section className="pr-sigs">
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 30 }}>
              أمين المخزن (المسلّم)
            </div>
            <div style={{ borderTop: "1.5px dashed #64748b", paddingTop: 4, fontSize: 10, color: "#475569" }}>
              الاسم والتوقيع
            </div>
          </div>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 30 }}>
              مندوب المورد (المستلم)
            </div>
            <div style={{ borderTop: "1.5px dashed #64748b", paddingTop: 4, fontSize: 10, color: "#475569" }}>
              الاسم والتوقيع والختم
            </div>
          </div>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 30 }}>
              الاعتماد المحاسبي والمالي
            </div>
            <div style={{ borderTop: "1.5px dashed #64748b", paddingTop: 4, fontSize: 10, color: "#475569" }}>
              التوقيع والتاريخ
            </div>
          </div>
        </section>

        {/* Footer */}
        <footer
          style={{
            marginTop: 24,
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
