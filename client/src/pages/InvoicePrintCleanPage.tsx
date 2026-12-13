import React from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { apiClient } from "../api/apiClient";
import { useQuery } from "@tanstack/react-query";
import { Money, formatMoney as formatOfficialMoney } from "../utils/money";
import { tafqeetArabic } from "../utils/tafqeet";
import { groupInvoiceCharges } from "../utils/invoiceGrouping";

// eslint-disable-next-line @typescript-eslint/no-unused-vars
type OrganizationSettings = {
  id: number;
  displayName: string;
  legalName: string;
  address: string;
  phone: string;
  email: string;
  logo?: string;
  taxNumber?: string;
  commercialRegister?: string;
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars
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
  remainingAmount: string;
  currency: string;
  createdAt: string;
  type: string;
  originalInvoiceId?: number;
  insuranceShare?: string;
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars
type InvoicePrintData = {
  invoice: InvoiceLite;
  patient: Patient;
  encounter: {
    id: number;
    type: EncounterType;
  } | null;
  charges: ChargeLite[];
  payments: BillingPayment[];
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

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function formatDate(iso?: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleDateString("ar-LY", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function formatMoney(val: number | string | null | undefined) {
  return formatOfficialMoney(val, false);
}


const statusKeys: Record<string, string> = {
  DRAFT: "treasury.common.draft",
  ISSUED: "treasury.common.issued",
  PARTIALLY_PAID: "treasury.common.partiallyPaid",
  PAID: "treasury.common.paid",
  CANCELLED: "treasury.common.cancelled",
};

export default function InvoicePrintCleanPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";

  const { id } = useParams();
  const invoiceId = Number(id);

  const { data: orgSettings, isLoading: orgLoading } = useQuery({
    queryKey: ["organizationSettings"],
    queryFn: async () => {
      try {
        const res = await apiClient.get("/settings/organization");
        console.log("Organization settings fetched:", res.data);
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
      if (!invoiceId) throw new Error(t("treasury.shifts.toast.loadError", "رقم الفاتورة غير صحيح"));
      const res = await apiClient.get(`/billing/invoices/${invoiceId}/print`);
      return res.data;
    },
    enabled: !!invoiceId,
    retry: 1,
  });

  React.useEffect(() => {
    if (isLoading || isError || !data) return;
    const timer = window.setTimeout(() => {
      window.print();
    }, 500);
    return () => window.clearTimeout(timer);
  }, [isLoading, isError, data]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-rose-500 font-bold">
        <div className="text-center">{t("treasury.print.loading", "جاري تحميل الفاتورة...")}</div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-rose-500 font-bold">
        { }
        {(error as any)?.message || t("treasury.print.error", "تعذر تحميل الفاتورة")}
      </div>
    );
  }

  if (!data) return null;

  const { invoice, patient, encounter, charges, payments, settlementSummary } = data;
   
  const pharmacyMap = (data as any).pharmacyMap || {};
  const isCreditNote = invoice.type === "CREDIT_NOTE";
  const isInpatient = encounter?.type === "IPD";
  const latestPayment = Array.isArray(payments) && payments.length > 0 ? payments[0] : null;
  const chargeGroups = isInpatient ? groupInvoiceCharges(charges as any[]) : [];

  // حساب المجاميع بدقة مكتبة الأموال (Money) دون فقدان عشري
  const subTotalDec = settlementSummary
    ? Money.decimal(settlementSummary.grossTotal ?? 0)
    : Money.sumDecimal(
        ...(charges as ChargeLite[]).map((c) => Money.decimal(c.totalAmount ?? 0)),
      );
  const discountDec = Money.decimal(
    settlementSummary?.discountAmount ?? invoice.discountAmount ?? 0,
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
  const netTotal = Money.toDbString(netTotalDec);
  const paid = Money.toDbString(paidDec);
  const insuranceSettled = Money.toDbString(insuranceSettledDec);
  const insuranceWrittenOff = Money.toDbString(insuranceWrittenOffDec);
  const insuranceShare = Money.toDbString(insuranceShareDec);
  const patientShare = Money.toDbString(patientShareDec);
  const remaining = Money.toDbString(remainingDec);
  const amountInWordsText =
    tafqeetArabic(netTotal, { currency: invoice.currency || "LYD" }) ||
    invoice.amountInWords ||
    "";

  return (
    <div className="saraya-print-canvas min-h-screen bg-gradient-to-br from-slate-50 to-slate-100 flex justify-center py-8 print:py-0">
      <div className="saraya-print-sheet w-[210mm] min-h-[297mm] print:min-h-0 bg-white shadow-2xl rounded-2xl overflow-hidden flex flex-col">
        {/* Watermark */}
        {isCreditNote && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-0 opacity-10">
            <div className="text-[120px] font-black text-rose-600 -rotate-45 border-8 border-rose-600 px-10 rounded-3xl">
              مرتجع / RETURN
            </div>
          </div>
        )}

        {/* Header */}
        <header className="print-header relative bg-gradient-to-r from-emerald-50 via-white to-slate-50 border-b-2 border-emerald-700 pb-6 mb-6">
          <div style={{ height: 5, width: "100%", background: "linear-gradient(90deg, #0f766e, #14b8a6, #0f172a)" }} />
          <div className="relative z-10 px-8 pt-6">
            <div className="flex justify-between items-start gap-6">
              {/* Organization Info */}
              <div className="text-right space-y-2">
                <h1
                  className="text-3xl font-extrabold text-emerald-900"
                  style={{ fontFamily: "'Cairo', sans-serif", letterSpacing: 0 }}
                >
                  {orgSettings?.displayNameAr ||
                    orgSettings?.legalNameAr ||
                    orgSettings?.displayName ||
                    orgSettings?.legalName ||
                    t("treasury.print.orgDefaultName", "المستشفى المركزي")}
                </h1>
                {orgSettings?.displayNameEn &&
                  orgSettings.displayNameEn.trim() !==
                    (orgSettings.displayNameAr || orgSettings.displayName || "").trim() && (
                    <div
                      className="text-xs font-bold text-slate-700 uppercase"
                      style={{ fontFamily: "'Cairo', sans-serif", letterSpacing: "0.5px" }}
                    >
                      {orgSettings.displayNameEn}
                    </div>
                  )}
                <div
                  className="text-sm text-slate-600 max-w-[400px] leading-relaxed"
                  style={{ fontFamily: "'Cairo', sans-serif", letterSpacing: 0 }}
                >
                  {orgSettings?.address || t("treasury.print.orgDefaultAddress", "العنوان الرئيسي للمنشأة")}
                </div>
                <div className="flex flex-wrap gap-4 text-sm text-slate-500">
                  <div className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 rounded-lg">
                    <span>📞</span>
                    <span className="font-medium">
                      {orgSettings?.phone || "123456789"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 rounded-lg">
                    <span>✉️</span>
                    <span className="font-medium">
                      {orgSettings?.email || "info@hospital.com"}
                    </span>
                  </div>
                  {orgSettings?.taxNumber && (
                    <div className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 rounded-lg">
                      <span>🏢</span>
                      <span className="font-medium">
                        {t("treasury.print.taxNumber", "الرقم الضريبي:")} {orgSettings.taxNumber}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Logo & Document Title */}
              <div className="text-left flex flex-col items-end">
                {orgSettings?.logo ? (
                  <img
                    src={orgSettings.logo}
                    alt="Logo"
                    className="w-20 h-20 object-contain mb-2"
                  />
                ) : (
                  <div className="w-20 h-20 bg-emerald-100 rounded-lg flex items-center justify-center mb-2">
                    <span className="text-2xl text-emerald-600">🏥</span>
                  </div>
                )}
                <div
                  className="text-3xl font-extrabold text-slate-900 mb-1"
                  style={{ fontFamily: "'Cairo', sans-serif", letterSpacing: 0 }}
                >
                  {isCreditNote
                    ? t("treasury.print.creditNote", "إشعار دائن")
                    : isInpatient
                      ? t("treasury.print.inpatientInvoice", "فاتورة إيواء")
                      : t("treasury.print.taxInvoice", "فاتورة")}
                </div>
                <div
                  className="text-xs text-emerald-700 font-bold uppercase tracking-wider mb-2"
                  style={{ fontFamily: "'Cairo', sans-serif" }}
                >
                  {isCreditNote
                    ? "CREDIT NOTE"
                    : isInpatient
                      ? "INPATIENT INVOICE"
                      : "INVOICE"}
                </div>
                <div className="text-xs text-slate-400 font-mono bg-slate-100 px-2 py-1 rounded inline-block">
                  {t("treasury.print.reference", "المرجع:")} #{invoice.id}
                </div>
              </div>
            </div>
          </div>
        </header>

        {/* Content */}
        <main className="flex-grow px-8 pb-8 relative z-10">
          {/* Grid Info */}
          <div className="grid grid-cols-2 gap-6 mb-8 text-sm">
            <div className="bg-slate-50/50 p-4 rounded-lg border border-slate-200">
              <div className="text-[10px] text-slate-400 uppercase font-bold tracking-wider mb-3 border-b border-slate-200 pb-1">
                {t("treasury.print.patientInfo", "بيانات المريض (Patient Info)")}
              </div>
              <div className="space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-500">{t("treasury.print.patientName", "الاسم:")}</span>
                  <span className="font-bold text-slate-900">
                    {patient?.fullName || "—"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">{t("treasury.print.mrn", "رقم الملف:")}</span>
                  <span className="font-mono text-slate-700 font-semibold">
                    {patient?.mrn || "—"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">{t("treasury.print.insuranceProvider", "الجهة الضامنة:")}</span>
                  <span className="text-slate-900">
                    {Money.decimal(invoice.insuranceShare ?? 0).gt(0)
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
                  <span className="text-slate-500">{t("treasury.print.date", "التاريخ:")}</span>
                  <span className="font-medium text-slate-900 font-mono">
                    {formatDateTime(invoice.createdAt)}
                  </span>
                </div>
                {encounter?.admissionDate && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">{t("treasury.print.admissionDate", "ت. الدخول:")}</span>
                    <span className="font-medium text-slate-900 font-mono">
                      {formatDateTime(encounter.admissionDate)}
                    </span>
                  </div>
                )}
                {encounter?.dischargeDate && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">{t("treasury.print.dischargeDate", "ت. الخروج:")}</span>
                    <span className="font-medium text-slate-900 font-mono">
                      {formatDateTime(encounter.dischargeDate)}
                    </span>
                  </div>
                )}
                {latestPayment && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">{t("treasury.print.latestReceipt", "إيصال رقم:")}</span>
                    <span className="font-mono font-bold text-slate-800">
                      #{latestPayment.id}
                    </span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-slate-500">{t("treasury.print.status", "الحالة:")}</span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                      invoice.status === "PAID"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : invoice.status === "DRAFT"
                          ? "bg-amber-50 text-amber-700 border-amber-200"
                          : "bg-slate-100 text-slate-700 border-slate-200"
                    }`}
                  >
                    {t(statusKeys[invoice.status] || invoice.status, invoice.status) as string}
                  </span>
                </div>
                {invoice.originalInvoiceId && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">{t("treasury.print.originalInvoice", "فاتورة أصلية:")}</span>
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
            <table
              dir={isRtl ? "rtl" : "ltr"}
              className="w-full text-sm border-collapse table-fixed"
            >
              <thead>
                <tr className="bg-slate-900 text-white">
                  <th className="py-2 px-4 text-right font-bold w-[48px] rounded-tr-md">
                    #
                  </th>
                  <th className="py-2 px-4 text-right font-bold">
                    {t("treasury.print.desc", "البيان / Description")}
                  </th>
                  <th className="py-2 px-4 text-center font-bold w-[88px]">
                    {t("treasury.print.qty", "الكمية")}
                  </th>
                  <th className="py-2 px-4 text-right font-bold w-[120px]">
                    {t("treasury.print.unitPrice", "سعر الوحدة")}
                  </th>
                  <th className="py-2 px-4 text-right font-bold w-[120px] rounded-tl-md">
                    {t("treasury.print.total", "الإجمالي")}
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100">
                {isInpatient && chargeGroups.length > 0 ? (
                  chargeGroups.map((group) => (
                    <React.Fragment key={group.type}>
                      <tr style={{ background: "#e6f4f1" }}>
                        <td
                          colSpan={4}
                          className="py-2 px-4 font-extrabold text-teal-900 border-y border-teal-200"
                        >
                          <div className="flex justify-between items-center">
                            <span>{group.labelAr}</span>
                            <span dir="ltr" className="text-[11px] font-bold opacity-80">
                              {group.labelEn}
                            </span>
                          </div>
                        </td>
                        <td className="py-2 px-4 text-right font-extrabold font-mono text-teal-900 border-y border-teal-200">
                          {formatMoney(group.groupTotal)}
                        </td>
                      </tr>
                      {group.items.map((c: any, idx: number) => {
                        const items = pharmacyMap[c.id] ?? [];
                        return (
                          <React.Fragment key={c.id}>
                            <tr className="odd:bg-white even:bg-slate-50/50">
                              <td className="py-2 px-4 text-right text-slate-500 border-l border-slate-100 font-mono">
                                {idx + 1}
                              </td>
                              <td className="py-2 px-4 text-right font-medium text-slate-800">
                                <div>{c.serviceItem.name}</div>
                                <div className="flex items-center gap-2 text-[11px] text-slate-400 font-mono mt-0.5">
                                  {c.createdAt && <span>{formatDateTime(c.createdAt)}</span>}
                                  {c.serviceItem.code && <span>• {c.serviceItem.code}</span>}
                                </div>
                              </td>
                              <td className="py-2 px-4 text-center text-slate-600 font-mono">
                                {c.quantity}
                              </td>
                              <td className="py-2 px-4 text-right text-slate-600 font-mono">
                                {formatMoney(c.unitPrice)}
                              </td>
                              <td className="py-2 px-4 text-right text-slate-900 font-bold font-mono border-r border-slate-100">
                                {formatMoney(c.totalAmount)}
                              </td>
                            </tr>
                            {items.length > 0 && (
                              <tr>
                                <td
                                  colSpan={5}
                                  className="bg-slate-50 p-0 border-x border-slate-100"
                                >
                                  {/* nested pharmacy table */}
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </React.Fragment>
                  ))
                ) : (
                  charges.map((c: any, idx: number) => {
                    const items = pharmacyMap[c.id] ?? [];
                    return (
                      <React.Fragment key={c.id}>
                        <tr className="odd:bg-white even:bg-slate-50/50">
                          <td className="py-2 px-4 text-right text-slate-500 border-l border-slate-100 font-mono">
                            {idx + 1}
                          </td>
                          <td className="py-2 px-4 text-right font-medium text-slate-800">
                            {c.serviceItem.name}
                            {c.serviceItem.code && (
                              <span className="text-xs text-slate-400 block mt-0.5 font-mono">
                                {c.serviceItem.code}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-4 text-center text-slate-600 font-mono">
                            {c.quantity}
                          </td>
                          <td className="py-2 px-4 text-right text-slate-600 font-mono">
                            {formatMoney(c.unitPrice)}
                          </td>
                          <td className="py-2 px-4 text-right text-slate-900 font-bold font-mono border-r border-slate-100">
                            {formatMoney(c.totalAmount)}
                          </td>
                        </tr>

                        {items.length > 0 && (
                          <tr>
                            <td
                              colSpan={5}
                              className="bg-slate-50 p-0 border-x border-slate-100"
                            >
                              {/* ...nested pharmacy table (كما في كودك) */}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>

              {/* ==> تذكّر: عدد الأعمدة هنا يجب أن يساوي عدد أعمدة ال thead (5 أعمدة) */}
              <tfoot className="border-t-2 border-slate-900">
                <tr className="bg-slate-50">
                  {/* نستخدم colSpan=3 ثم خانتين للمسمى والمبلغ => 3+1+1 = 5 أعمدة */}
                  <td colSpan={3}></td>
                  <td className="py-2 px-4 text-right font-bold text-slate-600">
                    {t("treasury.print.summaryTotal", "المجموع:")}
                  </td>
                  <td className="py-2 px-4 text-right font-bold font-mono text-slate-800">
                    {formatMoney(subTotal)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Totals & Tafqeet Section */}
          <div className="saraya-print-avoid-break flex flex-col md:flex-row justify-between items-stretch gap-4 mb-8 relative z-10">
            <div className="flex-1 bg-slate-50 border border-slate-200 rounded-lg p-4 flex flex-col justify-center">
              <div className="text-[11px] font-bold text-slate-500 mb-1">
                {t("treasury.print.amountInWordsLabel", "المبلغ بالحروف:")}
              </div>
              <div className="text-sm font-bold text-slate-900 leading-relaxed">
                {amountInWordsText}
              </div>
            </div>
            <div className="w-full md:w-[320px] bg-white border border-slate-200 rounded-lg p-4 shadow-sm">
              {discountDec.gt(0) && (
                <div className="flex justify-between text-sm text-rose-600 mb-2">
                  <span>{t("treasury.print.discount", "الخصم:")}</span>
                  <span className="font-mono font-bold">
                    -{formatMoney(discount)}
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

              {isInsuredInvoice && (
                <>
                  <div className="flex justify-between text-xs text-slate-600 py-0.5">
                    <span>حصة التأمين:</span>
                    <span className="font-mono font-bold">{formatMoney(insuranceShare)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-slate-600 py-0.5">
                    <span>حصة المريض:</span>
                    <span className="font-mono font-bold">{formatMoney(patientShare)}</span>
                  </div>
                </>
              )}

              <div className="flex justify-between text-sm text-emerald-600 pt-1">
                <span>
                  {isInsuredInvoice
                    ? "مدفوع المريض:"
                    : t("treasury.print.paid", "تم دفع:")}
                </span>
                <span className="font-mono font-bold">{formatMoney(paid)}</span>
              </div>

              {insuranceSettledDec.gt(0) && (
                <div className="flex justify-between text-sm text-emerald-700 pt-1">
                  <span>مسوّى التأمين:</span>
                  <span className="font-mono font-bold">
                    {formatMoney(insuranceSettled)}
                  </span>
                </div>
              )}

              {insuranceWrittenOffDec.gt(0) && (
                <div className="flex justify-between text-xs text-amber-700 pt-1">
                  <span>شطب تعاقدي:</span>
                  <span className="font-mono font-bold">
                    {formatMoney(insuranceWrittenOff)}
                  </span>
                </div>
              )}

              <div className="flex justify-between text-sm text-slate-900 pt-1 border-t border-slate-200 mt-2">
                <span>{t("treasury.print.remaining", "المتبقي:")}</span>
                <span
                  className={`font-mono font-bold ${remainingDec.gt("0.001") ? "text-rose-600" : "text-emerald-700"}`}
                >
                  {formatMoney(remaining)}
                </span>
              </div>
            </div>
          </div>

          {/* Signatures */}
          <div className="saraya-print-avoid-break flex justify-between items-end mt-auto pt-10 border-t border-slate-200 relative z-10">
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
        </main>

        {/* Footer */}
        <footer className="print-footer saraya-print-avoid-break mt-auto relative z-10 bg-gradient-to-r from-slate-50 to-emerald-50 border-t border-slate-200 text-center px-8 py-5">
          <div
            className="text-xs text-slate-600 mb-3 italic bg-white p-2.5 rounded-lg border border-slate-300"
            style={{ fontFamily: "'Cairo', sans-serif" }}
          >
            {t("treasury.print.certifiedVersion", "نسخة إلكترونية معتمدة")}
          </div>

          <div
            className="flex justify-between items-center text-[10px] text-slate-600"
            style={{ fontFamily: "'Cairo', sans-serif" }}
          >
            <div className="flex items-center gap-1.5">
              <span>صادر عن نظام السرايا الطبي •</span>
              <span className="font-bold text-emerald-700">Generated by Saraya Medical System</span>
            </div>
            <div className="flex items-center gap-4">
              <span>{new Date().toLocaleString("ar-LY")}</span>
              <span>•</span>
              <span>{t("treasury.print.pageCount", "صفحة 1 من 1")}</span>
            </div>
          </div>
        </footer>
      </div>

      <style>{`

        
        @media print {
          @page {
            size: A4;
            margin: 10mm;
          }
          body {
            background: white !important;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          .min-h-screen {
            min-height: auto !important;
            background: white !important;
          }
          .bg-gradient-to-br {
            background: white !important;
          }
          .shadow-2xl {
            box-shadow: none !important;
          }
          .rounded-2xl {
            border-radius: 0 !important;
          }
          .border {
            border-color: #e2e8f0 !important;
          }
          .border-b-2 {
            border-bottom: 2px solid #10b981 !important;
          }
          .border-t {
            border-top: 1px solid #e2e8f0 !important;
          }
        }
      `}</style>
    </div>
  );
}
