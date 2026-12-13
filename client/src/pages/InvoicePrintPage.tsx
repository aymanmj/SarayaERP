// src/pages/InvoicePrintPage.tsx

// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { useEffect, useState, useMemo, Fragment } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { apiClient } from "../api/apiClient";
import PrintLayout from "../components/print/PrintLayout";
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import type { OrganizationSettings } from "../types/organization";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Money, formatMoney as formatOfficialMoney } from "../utils/money";
import { tafqeetArabic } from "../utils/tafqeet";
import { groupInvoiceCharges } from "../utils/invoiceGrouping";

type EncounterStatus = "OPEN" | "CLOSED" | "CANCELLED";
type EncounterType = "OPD" | "ER" | "IPD";

type Patient = {
  id: number;
  fullName: string;
  mrn: string;
  gender?: "MALE" | "FEMALE" | "OTHER" | null;
  dateOfBirth?: string | null;
};

type BillingPayment = {
  id: number;
  amount: string;
  method: string;
  paidAt: string;
  reference?: string | null;
};

type ServiceItemLite = {
  id: number;
  name: string;
  code?: string | null;
  type?: string | null;
};

type ChargeLite = {
  id: number;
  quantity: number;
  unitPrice: string;
  totalAmount: string;
  createdAt: string;
  serviceItem: ServiceItemLite;
};

type InvoiceLite = {
  id: number;
  status: string;
  totalAmount: string;
  discountAmount: string;
  paidAmount: string;
  currency: string;
  createdAt: string;
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars
type InvoicePrintData = {
  invoice: InvoiceLite;
  encounter: {
    id: number;
    type: EncounterType;
    status: EncounterStatus;
    admissionDate?: string | null;
    dischargeDate?: string | null;
  } | null;
  patient: Patient | null;
  charges: ChargeLite[];
  payments: BillingPayment[];
};

// ==== أنواع بيانات الـ breakdown من /cashier/invoices/:id/details ====

type PharmacyInvoiceItem = {
  id: number;
  quantity: number;
  unitPrice: number;
  totalAmount: number;
  isSubstitute: boolean;
  dispensedDrug: {
    id: number;
    code: string | null;
    name: string;
    strength: string | null;
    form: string | null;
  } | null;
  originalDrug: {
    id: number;
    code: string | null;
    name: string;
    strength: string | null;
    form: string | null;
  } | null;
};

type CashierInvoiceLine = {
  id: number;
  description: string;
  serviceCode: string | null;
  serviceType: string | null;
  quantity: number;
  unitPrice: number;
  totalAmount: number;
  pharmacyItems?: PharmacyInvoiceItem[];
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars
type CashierInvoiceDetails = {
  invoice: {
    id: number;
    status: string;
    totalAmount: number;
    discountAmount: number;
    paidAmount: number;
    remainingAmount: number;
    currency: string;
    createdAt: string;
    patient?: Patient | null;
    encounter?: { id: number; type: EncounterType } | null;
  };
  lines: CashierInvoiceLine[];
};

function formatDateTime(iso?: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("ar-LY", {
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

const statusKeys: Record<string, string> = {
  DRAFT: "treasury.common.draft",
  ISSUED: "treasury.common.issued",
  PARTIALLY_PAID: "treasury.common.partiallyPaid",
  PAID: "treasury.common.paid",
  CANCELLED: "treasury.common.cancelled",
};

export default function InvoicePrintPage() {
  const { t } = useTranslation();
  const { id } = useParams();
  const invoiceId = Number(id);

  // ✅ استخدام React Query لجلب البيانات مرة واحدة وتخزينها
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["invoicePrintData", invoiceId],
    queryFn: async () => {
      if (!invoiceId || isNaN(invoiceId))
        throw new Error("رقم الفاتورة غير صحيح");

      const [invoiceRes, detailsRes] = await Promise.all([
        apiClient.get(`/billing/invoices/${invoiceId}/print`),
        apiClient.get(`/cashier/invoices/${invoiceId}/details`),
      ]);

      const pharmacyMap: Record<number, any[]> = {};
      for (const line of detailsRes.data.lines) {
        if (line.pharmacyItems && line.pharmacyItems.length > 0) {
          pharmacyMap[line.id] = line.pharmacyItems;
        }
      }

      return {
        ...invoiceRes.data,
        encounter: invoiceRes.data.encounter ?? null,
        patient: invoiceRes.data.patient ?? null,
        pharmacyMap,
      };
    },
    enabled: !!invoiceId,
    retry: 1,
  });

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="flex flex-col items-center gap-2 text-slate-500">
          <Loader2 className="w-8 h-8 animate-spin text-emerald-600" />
          <span className="font-medium">
            {t("treasury.print.loading", "جارِ إعداد الفاتورة...")}
          </span>
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-rose-500 font-bold">
        {t("common.error", "خطأ")}:{" "}
        {(error as any)?.message ||
          t("treasury.print.error", "تعذر تحميل الفاتورة")}
      </div>
    );
  }

  if (!data) return null;

  const { invoice, patient, encounter, charges, payments, pharmacyMap, settlementSummary } = data;
  const isCreditNote = invoice.type === "CREDIT_NOTE";
  const isInpatient = encounter?.type === "IPD";
  const latestPayment =
    Array.isArray(payments) && payments.length > 0 ? payments[0] : null;
  const chargeGroups = isInpatient ? groupInvoiceCharges(charges as any[]) : [];

  // حساب المجاميع بدقة Money
  const subTotalDec = settlementSummary
    ? Money.decimal(settlementSummary.grossTotal ?? 0)
    : Money.sumDecimal(
        ...charges.map(
          (c: { totalAmount?: string | number | null }) => c.totalAmount ?? 0,
        ),
      );
  const subTotal = Money.toDbString(subTotalDec);
  const discountDec = Money.decimal(
    settlementSummary?.discountAmount ?? invoice.discountAmount ?? 0,
  );
  const discount = Money.toDbString(discountDec);
  const hasDiscount = discountDec.gt(0);
  const netTotalDec = settlementSummary
    ? Money.decimal(settlementSummary.effectiveNetTotal ?? 0)
    : subTotalDec.minus(discountDec);
  const netTotal = Money.toDbString(netTotalDec);
  const paidDec = Money.decimal(
    settlementSummary?.patientNetPaid ?? invoice.paidAmount ?? 0,
  );
  const paid = Money.toDbString(paidDec);
  const insuranceShareDec = Money.decimal(
    settlementSummary?.effectiveInsuranceShare ?? invoice.insuranceShare ?? 0,
  );
  const insuranceSettledDec = settlementSummary
    ? Money.decimal(settlementSummary.insuranceSettled ?? 0)
    : insuranceShareDec.gt(0) && invoice.claimStatus === "PAID"
      ? insuranceShareDec
      : Money.decimal(0);
  const insuranceWrittenOffDec = Money.decimal(
    settlementSummary?.insuranceWrittenOff ?? 0,
  );
  const remainingDec = settlementSummary
    ? Money.decimal(settlementSummary.totalRemaining ?? 0)
    : netTotalDec.minus(paidDec).minus(insuranceSettledDec);
  const remaining = Money.toDbString(remainingDec);
  const hasRemaining = remainingDec.gt("0.001");
  const hasInsurance =
    settlementSummary?.isInsured ?? insuranceShareDec.gt(0);
  const amountInWordsText =
    tafqeetArabic(netTotal, { currency: invoice.currency || "LYD" }) ||
    invoice.amountInWords ||
    "";

  const renderPharmacySubTable = (items: any[]) => (
    <tr>
      <td colSpan={5} className="bg-slate-50 p-0 border-x border-slate-100">
        <div className="px-12 py-2">
          <table className="w-full text-[10px] text-slate-500 mb-2 border border-slate-200 rounded">
            <thead className="bg-slate-100">
              <tr>
                <th className="py-1 px-2 text-right font-normal">
                  {t("treasury.print.drugName", "اسم الدواء")}
                </th>
                <th className="py-1 px-2 text-center font-normal">
                  {t("treasury.print.qty", "الكمية")}
                </th>
                <th className="py-1 px-2 text-right font-normal">
                  {t("treasury.print.unitPrice", "سعر الوحدة")}
                </th>
                <th className="py-1 px-2 text-right font-normal">
                  {t("treasury.print.total", "إجمالي")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {items.map((item: any) => (
                <tr key={item.id}>
                  <td className="py-1 px-2">{item.dispensedDrug?.name}</td>
                  <td className="py-1 px-2 text-center font-mono">
                    {item.quantity}
                  </td>
                  <td className="py-1 px-2 text-right font-mono">
                    {formatMoney(item.unitPrice)}
                  </td>
                  <td className="py-1 px-2 text-right font-mono">
                    {formatMoney(item.totalAmount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </td>
    </tr>
  );

  return (
    <PrintLayout
      title={
        isCreditNote
          ? t("treasury.print.creditNote", "إشعار دائن (مرتجع)")
          : isInpatient
            ? t("treasury.print.inpatientInvoice", "فاتورة إيواء")
            : t("treasury.print.taxInvoice", "فاتورة")
      }
      subtitle={
        isCreditNote
          ? "CREDIT NOTE"
          : isInpatient
            ? "INPATIENT INVOICE"
            : "INVOICE"
      }
      documentId={invoice.id}
      footerNotes={t("treasury.print.certifiedVersion", "نسخة إلكترونية معتمدة.")}
    >
      {/* Watermark */}
      {isCreditNote && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-0 opacity-10">
          <div className="text-[120px] font-black text-rose-600 -rotate-45 border-8 border-rose-600 px-10 rounded-3xl">
            {t("treasury.print.watermarkReturn", "مرتجع / RETURN")}
          </div>
        </div>
      )}

      {/* Grid Info */}
      <div className="grid grid-cols-2 gap-6 mb-8 text-sm relative z-10">
        <div className="bg-slate-50/50 p-4 rounded-lg border border-slate-200">
          <div className="text-[10px] text-slate-400 uppercase font-bold tracking-wider mb-3 border-b border-slate-200 pb-1">
            {t("treasury.print.patientInfo", "بيانات المريض (Patient Info)")}
          </div>
          <div className="space-y-2">
            <div className="flex justify-between">
              <span className="text-slate-500">
                {t("treasury.print.patientName", "الاسم:")}
              </span>
              <span className="font-bold text-slate-900">
                {patient?.fullName || "—"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">
                {t("treasury.print.mrn", "رقم الملف:")}
              </span>
              <span className="font-mono text-slate-700 font-semibold">
                {patient?.mrn || "—"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">
                {t("treasury.print.insuranceProvider", "الجهة الضامنة:")}
              </span>
              <span className="text-slate-900">
                {hasInsurance
                  ? t("treasury.print.insured", "تأمين")
                  : t("treasury.print.cashPatient", "نقدي (مريض)")}
              </span>
            </div>
          </div>
        </div>

        <div className="bg-slate-50/50 p-4 rounded-lg border border-slate-200">
          <div className="text-[10px] text-slate-400 uppercase font-bold tracking-wider mb-3 border-b border-slate-200 pb-1">
            {t("treasury.print.invoiceDetails", "تفاصيل الفاتورة (Invoice Details)")}
          </div>
          <div className="space-y-2">
            <div className="flex justify-between">
              <span className="text-slate-500">
                {t("treasury.print.date", "التاريخ:")}
              </span>
              <span className="font-medium text-slate-900 font-mono">
                {formatDateTime(invoice.createdAt)}
              </span>
            </div>
            {encounter?.admissionDate && (
              <div className="flex justify-between">
                <span className="text-slate-500">
                  {t("treasury.print.admissionDate", "ت. الدخول:")}
                </span>
                <span className="font-medium text-slate-900 font-mono">
                  {formatDateTime(encounter.admissionDate)}
                </span>
              </div>
            )}
            {encounter?.dischargeDate && (
              <div className="flex justify-between">
                <span className="text-slate-500">
                  {t("treasury.print.dischargeDate", "ت. الخروج:")}
                </span>
                <span className="font-medium text-slate-900 font-mono">
                  {formatDateTime(encounter.dischargeDate)}
                </span>
              </div>
            )}
            {latestPayment && (
              <div className="flex justify-between">
                <span className="text-slate-500">
                  {t("treasury.print.latestReceipt", "إيصال رقم:")}
                </span>
                <span className="font-mono font-bold text-slate-800">
                  #{latestPayment.id}
                </span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-slate-500">
                {t("treasury.print.status", "الحالة:")}
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                  invoice.status === "PAID"
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                    : invoice.status === "DRAFT"
                      ? "bg-amber-50 text-amber-700 border-amber-200"
                      : "bg-slate-100 text-slate-700 border-slate-200"
                }`}
              >
                {
                  t(
                    statusKeys[invoice.status] || invoice.status,
                    invoice.status,
                  ) as string
                }
              </span>
            </div>
            {invoice.originalInvoiceId && (
              <div className="flex justify-between">
                <span className="text-slate-500">
                  {t("treasury.print.originalInvoice", "فاتورة أصلية:")}
                </span>
                <span className="font-mono font-bold text-slate-700">
                  #{invoice.originalInvoiceId}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Main Table */}
      <div className="mb-8 relative z-10">
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className="bg-slate-900 text-white">
              <th className="py-2 px-3 text-right font-bold w-12 rounded-tr-md">
                #
              </th>
              <th className="py-2 px-3 text-right font-bold">
                {t("treasury.print.desc", "البيان / Description")}
              </th>
              <th className="py-2 px-3 text-center font-bold w-20">
                {t("treasury.print.qty", "الكمية")}
              </th>
              <th className="py-2 px-3 text-right font-bold w-28">
                {t("treasury.print.unitPrice", "سعر الوحدة")}
              </th>
              <th className="py-2 px-3 text-right font-bold w-28 rounded-tl-md">
                {t("treasury.print.total", "الإجمالي")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {isInpatient && chargeGroups.length > 0
              ? chargeGroups.map((group) => (
                  <Fragment key={group.type}>
                    <tr style={{ background: "#e6f4f1" }}>
                      <td
                        colSpan={4}
                        className="py-2 px-3 font-extrabold text-teal-900 border-y border-teal-200"
                      >
                        <div className="flex justify-between items-center">
                          <span>{group.labelAr}</span>
                          <span
                            dir="ltr"
                            className="text-[11px] font-bold opacity-80"
                          >
                            {group.labelEn}
                          </span>
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right font-extrabold font-mono text-teal-900 border-y border-teal-200">
                        {formatMoney(group.groupTotal)}
                      </td>
                    </tr>
                    {group.items.map((c: any, idx: number) => {
                      const items = pharmacyMap[c.id] ?? [];
                      return (
                        <Fragment key={c.id}>
                          <tr className="odd:bg-white even:bg-slate-50/50">
                            <td className="py-3 px-3 text-right text-slate-500 border-l border-slate-100 font-mono">
                              {idx + 1}
                            </td>
                            <td className="py-3 px-3 text-right font-medium text-slate-800">
                              <div>{c.serviceItem.name}</div>
                              <div className="flex items-center gap-2 text-[11px] text-slate-400 font-mono mt-0.5">
                                {c.createdAt && (
                                  <span>{formatDateTime(c.createdAt)}</span>
                                )}
                                {c.serviceItem.code && (
                                  <span>• {c.serviceItem.code}</span>
                                )}
                              </div>
                            </td>
                            <td className="py-3 px-3 text-center text-slate-600 font-mono">
                              {c.quantity}
                            </td>
                            <td className="py-3 px-3 text-right text-slate-600 font-mono">
                              {formatMoney(c.unitPrice)}
                            </td>
                            <td className="py-3 px-3 text-right text-slate-900 font-bold font-mono border-r border-slate-100">
                              {formatMoney(c.totalAmount)}
                            </td>
                          </tr>
                          {items.length > 0 && renderPharmacySubTable(items)}
                        </Fragment>
                      );
                    })}
                  </Fragment>
                ))
              : charges.map((c: any, idx: number) => {
                  const items = pharmacyMap[c.id] ?? [];
                  return (
                    <Fragment key={c.id}>
                      <tr className="odd:bg-white even:bg-slate-50/50">
                        <td className="py-3 px-3 text-right text-slate-500 border-l border-slate-100 font-mono">
                          {idx + 1}
                        </td>
                        <td className="py-3 px-3 text-right font-medium text-slate-800">
                          {c.serviceItem.name}
                          {c.serviceItem.code && (
                            <span className="text-xs text-slate-400 block mt-0.5 font-mono">
                              {c.serviceItem.code}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-center text-slate-600 font-mono">
                          {c.quantity}
                        </td>
                        <td className="py-3 px-3 text-right text-slate-600 font-mono">
                          {formatMoney(c.unitPrice)}
                        </td>
                        <td className="py-3 px-3 text-right text-slate-900 font-bold font-mono border-r border-slate-100">
                          {formatMoney(c.totalAmount)}
                        </td>
                      </tr>
                      {items.length > 0 && renderPharmacySubTable(items)}
                    </Fragment>
                  );
                })}
          </tbody>
          <tfoot className="border-t-2 border-slate-900">
            <tr className="bg-slate-50">
              <td colSpan={3}></td>
              <td className="py-2 px-3 text-right font-bold text-slate-600">
                {t("treasury.print.summaryTotal", "المجموع:")}
              </td>
              <td className="py-2 px-3 text-right font-bold font-mono text-slate-800">
                {formatMoney(subTotal)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Totals & Tafqeet Section */}
      <div className="flex flex-col md:flex-row justify-between items-stretch gap-4 mb-8 relative z-10">
        <div className="flex-1 bg-slate-50 border border-slate-200 rounded-lg p-4 flex flex-col justify-center">
          <div className="text-[11px] font-bold text-slate-500 mb-1">
            {t("treasury.print.amountInWordsLabel", "المبلغ بالحروف:")}
          </div>
          <div className="text-sm font-bold text-slate-900 leading-relaxed">
            {amountInWordsText}
          </div>
        </div>
        <div className="w-full md:w-[300px] bg-white border border-slate-200 rounded-lg p-4 shadow-sm">
          {hasDiscount && (
            <div className="flex justify-between text-sm text-rose-600 mb-2">
              <span>{t("treasury.print.discount", "الخصم:")}</span>
              <span className="font-mono font-bold">
                - {formatMoney(discount)}
              </span>
            </div>
          )}

          <div className="flex justify-between text-base font-black text-slate-900 border-b-2 border-slate-900 pb-2 mb-2">
            <span>{t("treasury.print.netTotal", "الصـافـي:")}</span>
            <span className="font-mono">
              {formatMoney(netTotal)}{" "}
              <span className="text-xs font-normal text-slate-500">
                {invoice.currency}
              </span>
            </span>
          </div>

          <div className="flex justify-between text-sm text-emerald-600 pt-1">
            <span>
              {hasInsurance
                ? "مدفوع المريض:"
                : t("treasury.print.paid", "تم دفع:")}
            </span>
            <span className="font-mono font-bold">{formatMoney(paid)}</span>
          </div>

          {insuranceSettledDec.gt(0) && (
            <div className="flex justify-between text-sm text-emerald-700 pt-1">
              <span>مسوّى التأمين:</span>
              <span className="font-mono font-bold">
                {formatMoney(Money.toDbString(insuranceSettledDec))}
              </span>
            </div>
          )}

          {insuranceWrittenOffDec.gt(0) && (
            <div className="flex justify-between text-xs text-amber-700 pt-1">
              <span>شطب تعاقدي:</span>
              <span className="font-mono font-bold">
                {formatMoney(Money.toDbString(insuranceWrittenOffDec))}
              </span>
            </div>
          )}

          <div className="flex justify-between text-sm text-slate-900 pt-1 border-t border-slate-200 mt-2">
            <span>{t("treasury.print.remaining", "المتبقي:")}</span>
            <span
              className={`font-mono font-bold ${hasRemaining ? "text-rose-600" : "text-emerald-700"}`}
            >
              {formatMoney(remaining)}
            </span>
          </div>
        </div>
      </div>

      {/* Signatures */}
      <div className="flex justify-between items-end mt-auto pt-10 border-t border-slate-200 relative z-10">
        <div className="text-center w-1/3">
          <div className="h-px bg-slate-400 mb-2 w-32 mx-auto"></div>
          <div className="text-[10px] text-slate-500 font-bold uppercase">
            {t("treasury.print.cashier", "المحاسب (Cashier)")}
          </div>
        </div>
        <div className="text-center w-1/3">
          <div className="h-px bg-slate-400 mb-2 w-32 mx-auto"></div>
          <div className="text-[10px] text-slate-500 font-bold uppercase">
            {t("treasury.print.receiver", "المستلم (Receiver)")}
          </div>
        </div>
      </div>
    </PrintLayout>
  );
}
