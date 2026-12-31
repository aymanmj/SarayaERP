// src/pages/PayrollPage.tsx

import { useEffect, useState } from "react";
import * as XLSX from "xlsx";
import { apiClient } from "../api/apiClient";
import { toast } from "sonner";
import { formatMoney as formatLydMoney } from "../utils/money";
import {
  BanknotesIcon,
  CheckBadgeIcon,
  TrashIcon,
  CalculatorIcon,
  DocumentTextIcon,
} from "@heroicons/react/24/outline";
import { useTranslation } from "react-i18next";
import {
  Banknote,
  Briefcase,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Printer,
  RotateCcw,
  Send,
  ShieldCheck,
  Undo2,
  Wallet,
} from "lucide-react";
import { useAuthStore } from "../stores/authStore";
import { HrFinancialModal } from "../components/hr/HrFinancialModal";
import { PayslipPrintModal } from "../components/hr/PayslipPrintModal";
import { PrintablePayrollSheetModal } from "../components/hr/PrintablePayrollSheetModal";
import {
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "../components/ui/SarayaPrimitives";

const formatMoney = (amount: number | string | null | undefined) =>
  formatLydMoney(amount, false);

interface StatutoryPolicyState {
  id?: number;
  name: string;
  effectiveFrom: string;
  employeeSocialSecurityRate: string;
  employerSocialSecurityRate: string;
  solidarityEnabled: boolean;
  solidarityRate: string;
  taxEnabled: boolean;
  singleMonthlyExemption: string;
  marriedMonthlyExemption: string;
  childMonthlyExemption: string;
  firstBracketLimit: string;
  firstBracketRate: string;
  excessBracketRate: string;
  enforceFourEyesApproval: boolean;
  enforceRegulatoryHolds?: boolean;
  enforceUnresolvedAbsenceGate?: boolean;
  commissionBasisMode?: "BILLED_ISSUED" | "COLLECTED_CASH_ONLY" | "COLLECTED_TOTAL";
}

const DEFAULT_POLICY_FORM: StatutoryPolicyState = {
  name: "القالب القانوني الليبي المحدّث (ما بعد 2025 — بدون ضريبة جهاد)",
  effectiveFrom: "2025-07-01",
  employeeSocialSecurityRate: "0.037500",
  employerSocialSecurityRate: "0.105000",
  solidarityEnabled: true,
  solidarityRate: "0.010000",
  taxEnabled: true,
  singleMonthlyExemption: "150.000",
  marriedMonthlyExemption: "200.000",
  childMonthlyExemption: "25.000",
  firstBracketLimit: "1000.000",
  firstBracketRate: "0.050000",
  excessBracketRate: "0.100000",
  enforceFourEyesApproval: true,
  enforceRegulatoryHolds: false,
  enforceUnresolvedAbsenceGate: false,
  commissionBasisMode: "BILLED_ISSUED",
};

interface BankExportJson {
  hospitalName: string;
  month: number;
  year: number;
  runId: number;
  totalNet: string;
  rows: Array<{
    seq: number;
    employeeNo: string;
    fullName: string;
    nationalId: string;
    bankName: string;
    bankAccountNo: string;
    iban: string;
    netSalary: string;
    currency: string;
    reference: string;
  }>;
}

export default function PayrollPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";
  const user = useAuthStore((s) => s.user);
  const isAdmin = Boolean(user?.roles?.includes("ADMIN"));
  const hasPerm = (perm: string) =>
    isAdmin || Boolean(user?.permissions?.includes(perm));
  const canPrepare = hasPerm("payroll:prepare") || hasPerm("payroll:manage");
  const canApprove = hasPerm("payroll:approve") || hasPerm("payroll:manage");
  const canDisburse = hasPerm("payroll:disburse") || hasPerm("payroll:manage");
  const canReverse = hasPerm("payroll:reverse") || hasPerm("payroll:manage");
  const canReleaseHold =
    hasPerm("payroll:hold:release") ||
    hasPerm("payroll:disburse") ||
    hasPerm("payroll:manage");
  const canClose =
    hasPerm("payroll:close") ||
    hasPerm("payroll:approve") ||
    hasPerm("payroll:manage");

  const [runs, setRuns] = useState<any[]>([]);
  const [selectedRun, setSelectedRun] = useState<any | null>(null);
  const [loading, setLoading] = useState(false);
  const [approving, setApproving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [year, setYear] = useState(new Date().getFullYear());
  const [showHrFinancialModal, setShowHrFinancialModal] = useState(false);
  const [printSlipId, setPrintSlipId] = useState<number | null>(null);
  const [showOfficialSheet, setShowOfficialSheet] = useState(false);

  // Return to HR modal
  const [showReturnModal, setShowReturnModal] = useState(false);
  const [returnReason, setReturnReason] = useState("");

  // Statutory policy modal
  const [showPolicyModal, setShowPolicyModal] = useState(false);
  const [policyForm, setPolicyForm] =
    useState<StatutoryPolicyState>(DEFAULT_POLICY_FORM);
  const [activePolicyExists, setActivePolicyExists] = useState(false);

  // Disburse modal
  const [showDisburseModal, setShowDisburseModal] = useState(false);
  const [payMethod, setPayMethod] = useState<"BANK" | "CASH" | "SPLIT">("BANK");
  const [bankAmount, setBankAmount] = useState("");
  const [cashAmount, setCashAmount] = useState("");
  const [payRef, setPayRef] = useState("");

  // Reverse modal
  const [showReverseModal, setShowReverseModal] = useState(false);
  const [reverseReason, setReverseReason] = useState("");

  const getStatusLabel = (s: string) => {
    if (s === "CLOSED") return "مقفل نهائيًا";
    if (s === "PAID") return t("hr.payroll.statusPaid", "مصروف");
    if (s === "APPROVED") return t("hr.payroll.statusApproved", "معتمد");
    if (s === "PENDING_FINANCE_REVIEW") return "بانتظار مراجعة الإدارة المالية";
    if (s === "RETURNED_TO_HR") return "مُرجع للموارد البشرية";
    if (s === "REVERSED") return t("hr.payroll.statusReversed", "معكوس");
    if (s === "DRAFT") return t("hr.payroll.statusDraft", "مسودة (الموارد البشرية)");
    return s;
  };

  const getStatusClass = (s: string) => {
    if (s === "CLOSED")
      return "bg-slate-600/25 text-slate-200 border-slate-500/50";
    if (s === "PAID")
      return "bg-sky-500/15 text-sky-300 border-sky-500/40";
    if (s === "APPROVED")
      return "bg-emerald-500/15 text-emerald-400 border-emerald-500/30";
    if (s === "PENDING_FINANCE_REVIEW")
      return "bg-indigo-500/15 text-indigo-300 border-indigo-500/40";
    if (s === "RETURNED_TO_HR")
      return "bg-orange-500/15 text-orange-300 border-orange-500/40";
    if (s === "REVERSED")
      return "bg-rose-500/15 text-rose-400 border-rose-500/30";
    return "bg-amber-500/15 text-amber-400 border-amber-500/30";
  };

  const loadRuns = async () => {
    setLoading(true);
    try {
      const res = await apiClient.get("/payroll");
      setRuns(Array.isArray(res.data) ? res.data : []);
    } finally {
      setLoading(false);
    }
  };

  const loadPolicy = async () => {
    try {
      const res = await apiClient.get<{ policy: StatutoryPolicyState | null }>(
        "/payroll/statutory-policy",
      );
      if (res.data?.policy) {
        const p = res.data.policy;
        setActivePolicyExists(true);
        setPolicyForm({
          ...p,
          effectiveFrom: String(p.effectiveFrom).slice(0, 10),
        });
      } else {
        setActivePolicyExists(false);
      }
    } catch {
      // ignore initial policy fetch failure if unauthorized
    }
  };

  const handleViewDetails = async (id: number) => {
    setLoading(true);
    try {
      const res = await apiClient.get(`/payroll/${id}`);
      setSelectedRun(res.data);
    } catch {
      toast.error(
        t("hr.payroll.loadDetailsFailed", "فشل تحميل تفاصيل كشف المرتبات"),
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRuns();
    void loadPolicy();
  }, []);

  const handleGenerate = async () => {
    try {
      await apiClient.post("/payroll/generate", { month, year });
      toast.success(
        t("hr.payroll.draftCreated", "تم إنشاء مسودة كشف المرتبات بنجاح"),
      );
      void loadRuns();
    } catch (e: any) {
      toast.error(
        e.response?.data?.message ||
          t("hr.payroll.createFailed", "فشل الإنشاء"),
      );
    }
  };

  const handleSubmitForReview = async () => {
    if (!selectedRun) return;
    if (
      !confirm(
        "هل أنت متأكد من إحالة كشف المرتبات إلى الإدارة المالية للمراجعة والتصديق؟",
      )
    )
      return;
    setSubmitting(true);
    try {
      await apiClient.post(`/payroll/${selectedRun.id}/submit`);
      toast.success("تمت إحالة كشف المرتبات إلى الإدارة المالية بنجاح");
      await loadRuns();
      await handleViewDetails(selectedRun.id);
    } catch (e: any) {
      toast.error(
        e?.response?.data?.message || "تعذّرت إحالة كشف المرتبات للمالية",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleReleaseHold = async (slipId: number) => {
    if (!selectedRun) return;
    try {
      await apiClient.post(
        `/payroll/${selectedRun.id}/slips/${slipId}/release-hold`,
        { paymentMethod: "BANK" },
      );
      toast.success("تم التحقق من سريان الترخيص وفك التجميد وصرف المستحق بنجاح");
      await loadRuns();
      await handleViewDetails(selectedRun.id);
    } catch (e: any) {
      toast.error(e?.response?.data?.message || "تعذّر فك التجميد");
    }
  };

  const handleCloseRun = async () => {
    if (!selectedRun) return;
    if (!confirm("هل أنت متأكد من الإقفال النهائي لكشف المرتبات؟")) return;
    try {
      await apiClient.post(`/payroll/${selectedRun.id}/close`);
      toast.success("تم الإقفال النهائي لكشف المرتبات بنجاح");
      await loadRuns();
      await handleViewDetails(selectedRun.id);
    } catch (e: any) {
      toast.error(e?.response?.data?.message || "تعذّر إقفال الكشف");
    }
  };

  const handleReturnToHr = async () => {
    if (!selectedRun) return;
    if (returnReason.trim().length < 5) {
      toast.error("أدخل سبب الإرجاع للموارد البشرية (5 أحرف على الأقل)");
      return;
    }
    try {
      await apiClient.post(`/payroll/${selectedRun.id}/return`, {
        reason: returnReason.trim(),
      });
      toast.success("تم إرجاع كشف المرتبات إلى إدارة الموارد البشرية للتعديل");
      setShowReturnModal(false);
      setReturnReason("");
      await loadRuns();
      await handleViewDetails(selectedRun.id);
    } catch (e: any) {
      toast.error(e?.response?.data?.message || "تعذّر إرجاع كشف المرتبات");
    }
  };

  const handleApprove = async () => {
    if (!selectedRun) return;
    if (
      !confirm(
        t(
          "hr.payroll.confirmApprove",
          "هل أنت متأكد من اعتماد كشف المرتبات وترحيل القيد المحاسبي؟",
        ),
      )
    )
      return;
    setApproving(true);
    try {
      await apiClient.post(`/payroll/${selectedRun.id}/approve`);
      toast.success(
        t(
          "hr.payroll.approveSuccess",
          "تم اعتماد كشف المرتبات والترحيل للمالية بنجاح",
        ),
      );
      await loadRuns();
      await handleViewDetails(selectedRun.id);
    } catch (e: any) {
      toast.error(
        e?.response?.data?.message ||
          t("hr.payroll.approveFailed", "فشل اعتماد كشف المرتبات"),
      );
    } finally {
      setApproving(false);
    }
  };

  const handleDisburse = async () => {
    if (!selectedRun) return;
    try {
      await apiClient.post(`/payroll/${selectedRun.id}/disburse`, {
        paymentMethod: payMethod,
        bankAmount: payMethod === "SPLIT" ? bankAmount : undefined,
        cashAmount: payMethod === "SPLIT" ? cashAmount : undefined,
        paymentReference: payRef.trim() || undefined,
      });
      toast.success("تم تسجيل صرف المرتبات وإقفال حساب الرواتب المستحقة بنجاح");
      setShowDisburseModal(false);
      await loadRuns();
      await handleViewDetails(selectedRun.id);
    } catch (e: any) {
      toast.error(e?.response?.data?.message || "فشل تنفيذ صرف المرتبات");
    }
  };

  const handleReverse = async () => {
    if (!selectedRun) return;
    if (reverseReason.trim().length < 5) {
      toast.error("أدخل سبب العكس (5 أحرف على الأقل)");
      return;
    }
    try {
      await apiClient.post(`/payroll/${selectedRun.id}/reverse`, {
        reason: reverseReason.trim(),
      });
      toast.success("تم عكس كشف المرتبات وإرجاع السلف والبنود بنجاح");
      setShowReverseModal(false);
      setReverseReason("");
      await loadRuns();
      await handleViewDetails(selectedRun.id);
    } catch (e: any) {
      toast.error(e?.response?.data?.message || "فشل عكس كشف المرتبات");
    }
  };

  const handleExportCsv = async () => {
    if (!selectedRun) return;
    try {
      const res = await apiClient.get(
        `/payroll/${selectedRun.id}/bank-export?format=csv`,
        { responseType: "blob" },
      );
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `saraya-bank-payroll-${selectedRun.year}-${String(selectedRun.month).padStart(2, "0")}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("تم تصدير حافظة المصرف بصيغة CSV");
    } catch {
      toast.error("تعذّر تصدير ملف المصرف");
    }
  };

  const handleExportXlsx = async () => {
    if (!selectedRun) return;
    try {
      const res = await apiClient.get<BankExportJson>(
        `/payroll/${selectedRun.id}/bank-export?format=json`,
      );
      const sheetRows = res.data.rows.map((r) => ({
        م: r.seq,
        "الرقم الوظيفي": r.employeeNo,
        "اسم الموظف": r.fullName,
        "الرقم الوطني": r.nationalId,
        المصرف: r.bankName,
        "رقم الحساب": r.bankAccountNo,
        IBAN: r.iban,
        "صافي المرتب": Number(r.netSalary),
        العملة: r.currency,
        المرجع: r.reference,
      }));
      const ws = XLSX.utils.json_to_sheet(sheetRows);
      ws["!cols"] = [
        { wch: 5 },
        { wch: 14 },
        { wch: 28 },
        { wch: 16 },
        { wch: 20 },
        { wch: 20 },
        { wch: 28 },
        { wch: 14 },
        { wch: 8 },
        { wch: 24 },
      ];
      const wb = XLSX.utils.book_new();
      wb.Workbook = { Views: [{ RTL: true }] };
      XLSX.utils.book_append_sheet(wb, ws, "حافظة المصرف");
      XLSX.writeFile(
        wb,
        `saraya-bank-payroll-${res.data.year}-${String(res.data.month).padStart(2, "0")}.xlsx`,
      );
      toast.success("تم تصدير حافظة المصرف بصيغة Excel (.xlsx)");
    } catch {
      toast.error("تعذّر تصدير حافظة Excel للمصرف");
    }
  };

  const handleSeedLibya2025 = async () => {
    try {
      await apiClient.post("/payroll/statutory-policy/seed-libya-2025");
      toast.success("تم تفعيل القالب القانوني الليبي المحدّث (2025 — 0% ضريبة جهاد)");
      await loadPolicy();
    } catch {
      toast.error("فشل تفعيل القالب القانوني الليبي");
    }
  };

  const handleSavePolicy = async () => {
    try {
      await apiClient.put("/payroll/statutory-policy", policyForm);
      toast.success("تم حفظ سياسة الضمان والضرائب بنجاح");
      setShowPolicyModal(false);
      await loadPolicy();
    } catch (e: any) {
      toast.error(e?.response?.data?.message || "فشل حفظ السياسة");
    }
  };

  const handleDelete = async (id: number) => {
    if (!confirm(t("hr.payroll.confirmDelete", "حذف المسودة نهائياً؟"))) return;
    try {
      await apiClient.delete(`/payroll/${id}`);
      toast.success(t("hr.payroll.deleteSuccess", "تم الحذف"));
      setSelectedRun(null);
      void loadRuns();
    } catch {
      toast.error(
        t("hr.payroll.deleteFailed", "لا يمكن حذف كشف مرتبات معتمد"),
      );
    }
  };

  return (
    <div
      className="h-full flex flex-col space-y-4 text-slate-100"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <SarayaPageHeader
        title={t("hr.payroll.pageTitle", "مسير الرواتب والأجور والاستقطاعات")}
        subtitle={t(
          "hr.payroll.pageSubtitle",
          "إصدار كشوف المرتبات الشهرية للكوادر والترحيل المحاسبي الآلي بدقة ثلاثية",
        )}
        icon={<Banknote className="w-6 h-6" />}
        actions={
          <div className="flex flex-wrap gap-2">
            {canApprove && (
              <button
                type="button"
                onClick={() => setShowPolicyModal(true)}
                data-testid="payroll-open-statutory-modal"
                className="px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold shadow-sm flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4" />
                {activePolicyExists
                  ? "الضمان والضرائب الليبية 2025 ✓"
                  : "إعداد الضمان والضرائب الليبية 2025"}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowHrFinancialModal(true)}
              data-testid="payroll-open-cap11-modal"
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-sm flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Briefcase className="w-4 h-4" />
              {t(
                "hr.payroll.cap11Governance",
                "تصنيفات الصرف والسلف والاستقطاعات ونهاية الخدمة",
              )}
            </button>
          </div>
        }
      />

      {/* Summary Row */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
        <SarayaKpiCard
          label={t("hr.payroll.lastTotalNetLabel", "إجمالي آخر كشف مرتبات")}
          value={`${formatMoney(runs[0]?.totalNet || 0)} ${t("common.lyd", "د.ل")}`}
          accent="emerald"
          ltrValue
          icon={<BanknotesIcon className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="إجمالي الدورات الصادرة"
          value={runs.length}
          accent="sky"
          ltrValue
          icon={<DocumentTextIcon className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="كشوف معتمدة / مصروفة"
          value={
            runs.filter((r) => r.status === "APPROVED" || r.status === "PAID")
              .length
          }
          accent="indigo"
          ltrValue
          icon={<CheckBadgeIcon className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="قيد الإعداد / المراجعة المالية"
          value={
            runs.filter(
              (r) =>
                r.status === "DRAFT" ||
                r.status === "PENDING_FINANCE_REVIEW" ||
                r.status === "RETURNED_TO_HR",
            ).length
          }
          accent="amber"
          ltrValue
          icon={<CalculatorIcon className="w-5 h-5" />}
        />
      </div>

      <div className="flex-1 flex flex-col lg:flex-row gap-4 overflow-hidden">
        {/* Sidebar */}
        <div className="w-full lg:w-72 flex flex-col gap-3 shrink-0">
          {canPrepare && (
            <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 space-y-3 shadow-sm">
              <h3 className="text-xs font-bold flex items-center gap-2 text-slate-200">
                <CalculatorIcon className="w-4 h-4 text-sky-400" />{" "}
                {t("hr.payroll.newPayrollTitle", "إعداد مسودة مرتبات جديدة")}
              </h3>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={month}
                  onChange={(e) => setMonth(+e.target.value)}
                  className="bg-slate-950 border border-slate-700 rounded-xl px-2 py-2 text-xs font-mono"
                >
                  {Array.from({ length: 12 }).map((_, i) => (
                    <option key={i} value={i + 1}>
                      {i + 1}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  value={year}
                  onChange={(e) => setYear(+e.target.value)}
                  className="bg-slate-950 border border-slate-700 rounded-xl px-2 py-2 text-xs text-center font-mono"
                />
              </div>
              <button
                onClick={handleGenerate}
                disabled={loading}
                className="w-full py-2.5 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-extrabold shadow-sm transition-colors cursor-pointer disabled:opacity-60"
              >
                {t("hr.payroll.generateBtn", "بدء التوليد")}
              </button>
            </div>
          )}

          <div className="flex-1 bg-slate-900/80 border border-slate-800 rounded-xl p-4 overflow-y-auto custom-scrollbar shadow-sm">
            <h3 className="text-xs font-bold text-slate-400 mb-3">
              {t("hr.payroll.historyTitle", "السجل التاريخي")}
            </h3>
            <div className="space-y-2">
              {runs.map((run) => (
                <div
                  key={run.id}
                  onClick={() => handleViewDetails(run.id)}
                  className={`p-3 rounded-xl border cursor-pointer transition-all ${selectedRun?.id === run.id ? "bg-sky-500/15 border-sky-500/50" : "bg-slate-950/60 border-slate-800 hover:bg-slate-800/40"}`}
                >
                  <div className="flex justify-between items-center mb-1">
                    <span
                      dir="ltr"
                      className="font-bold font-mono text-xs tabular-nums"
                    >
                      {run.month} / {run.year}
                    </span>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${getStatusClass(run.status)}`}
                    >
                      {getStatusLabel(run.status)}
                    </span>
                  </div>
                  <div
                    dir="ltr"
                    className={`text-xs text-slate-400 font-mono tabular-nums ${isRtl ? "text-right" : "text-left"}`}
                  >
                    {formatMoney(run.totalNet)} {t("common.lyd", "د.ل")}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Main Details */}
        <div className="flex-1 bg-slate-900/80 border border-slate-800 rounded-xl flex flex-col overflow-hidden shadow-sm">
          {!selectedRun ? (
            <div className="flex-1 flex flex-col items-center justify-center text-slate-500 py-16">
              <DocumentTextIcon className="w-12 h-12 opacity-20 mb-3" />
              <p className="text-sm">
                {t("hr.payroll.selectPayrollPrompt", "اختر كشف مرتبات للمراجعة")}
              </p>
            </div>
          ) : (
            <>
              <div className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap justify-between items-center gap-3 bg-slate-950/40">
                <div>
                  <h2 className="text-base md:text-lg font-extrabold">
                    {t(
                      "hr.payroll.detailsTitle",
                      "تفاصيل كشف المرتبات {{month}} / {{year}}",
                      { month: selectedRun.month, year: selectedRun.year },
                    )}
                  </h2>
                  <div className="text-xs text-slate-400 mt-0.5 flex flex-wrap gap-3">
                    <span>
                      {t(
                        "hr.payroll.detailsSubtitle",
                        "الحالة: {{status}} | إجمالي كشف المرتبات: {{total}}",
                        {
                          status: getStatusLabel(selectedRun.status),
                          total: `${formatMoney(selectedRun.totalNet)} ${t("common.lyd", "د.ل")}`,
                        },
                      )}
                    </span>
                    {Number(selectedRun.totalEmployerSocialSecurity || 0) > 0 && (
                      <span className="text-emerald-400">
                        حصة المستشفى (ضمان):{" "}
                        {formatMoney(selectedRun.totalEmployerSocialSecurity)}{" "}
                        د.ل
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setShowOfficialSheet(true)}
                    className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    طباعة الكشف الرسمي
                  </button>
                  {(selectedRun.status === "DRAFT" ||
                    selectedRun.status === "RETURNED_TO_HR") &&
                    canPrepare && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleDelete(selectedRun.id)}
                          title="حذف المسودة"
                          className="p-2 bg-rose-500/15 text-rose-400 border border-rose-500/30 rounded-xl hover:bg-rose-500/25 cursor-pointer"
                        >
                          <TrashIcon className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={handleSubmitForReview}
                          disabled={submitting}
                          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-extrabold shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          <Send className="w-3.5 h-3.5" />
                          إحالة للإدارة المالية
                        </button>
                      </>
                    )}
                  {selectedRun.status === "PENDING_FINANCE_REVIEW" &&
                    canApprove && (
                      <>
                        <button
                          type="button"
                          onClick={() => setShowReturnModal(true)}
                          className="px-3.5 py-2 bg-orange-600/20 hover:bg-orange-600/30 text-orange-300 border border-orange-500/40 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Undo2 className="w-3.5 h-3.5" />
                          إرجاع للموارد البشرية
                        </button>
                        <button
                          type="button"
                          onClick={handleApprove}
                          disabled={approving}
                          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-extrabold shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          تصديق واعتماد مالي
                        </button>
                      </>
                    )}
                  {(selectedRun.status === "APPROVED" ||
                    selectedRun.status === "PAID") &&
                    (canDisburse || canApprove) && (
                      <>
                        <button
                          type="button"
                          onClick={handleExportCsv}
                          className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          CSV للمصرف
                        </button>
                        <button
                          type="button"
                          onClick={handleExportXlsx}
                          className="px-3 py-2 bg-emerald-700/80 hover:bg-emerald-600 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <FileSpreadsheet className="w-3.5 h-3.5" />
                          Excel IBAN
                        </button>
                      </>
                    )}
                  {selectedRun.status === "APPROVED" && (
                    <>
                      {canDisburse && (
                        <button
                          type="button"
                          onClick={() => {
                            setBankAmount(String(selectedRun.totalNet));
                            setCashAmount("0.000");
                            setShowDisburseModal(true);
                          }}
                          className="px-3.5 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Wallet className="w-3.5 h-3.5" />
                          صرف المرتبات
                        </button>
                      )}
                      {canReverse && (
                        <button
                          type="button"
                          onClick={() => setShowReverseModal(true)}
                          className="px-3 py-2 bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/40 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          عكس المسير
                        </button>
                      )}
                    </>
                  )}
                  {selectedRun.status === "PAID" && (
                    <>
                      <div className="flex items-center gap-1.5 px-3 py-2 bg-sky-500/15 text-sky-300 border border-sky-500/40 rounded-xl text-xs font-bold">
                        <CheckBadgeIcon className="w-4 h-4" />
                        مصروف ({selectedRun.paymentMethod || "BANK"})
                      </div>
                      {canClose && (
                        <button
                          type="button"
                          onClick={() => void handleCloseRun()}
                          className="px-3.5 py-2 bg-emerald-700 hover:bg-emerald-600 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          إقفال الكشف نهائيًا
                        </button>
                      )}
                    </>
                  )}
                  {selectedRun.status === "CLOSED" && (
                    <div className="flex items-center gap-1.5 px-3 py-2 bg-slate-700/40 text-slate-200 border border-slate-500/50 rounded-xl text-xs font-bold">
                      <CheckBadgeIcon className="w-4 h-4" />
                      مقفل نهائيًا
                    </div>
                  )}
                </div>
              </div>

              {selectedRun.status === "RETURNED_TO_HR" &&
                selectedRun.returnReason && (
                  <div className="mx-5 mt-3 p-3 rounded-xl bg-orange-500/10 border border-orange-500/40 text-orange-200 text-xs">
                    <strong className="block mb-0.5">
                      ملاحظة الإرجاع من الإدارة المالية:
                    </strong>
                    {selectedRun.returnReason}
                  </div>
                )}

              <div className="flex-1 overflow-y-auto custom-scrollbar">
                <table className="w-full text-sm text-right">
                  <thead className="bg-slate-950/70 text-slate-400 sticky top-0 backdrop-blur z-10">
                    <tr className="text-xs border-b border-slate-800">
                      <th className="px-4 py-3 font-bold">
                        {t("hr.payroll.employeeHeader", "الموظف")}
                      </th>
                      <th className="px-4 py-3 font-bold">
                        {t("hr.payroll.basicHeader", "الأساسي")}
                      </th>
                      <th className="px-4 py-3 font-bold">
                        {t("hr.payroll.allowanceHeader", "علاوات/سهر/عمولات")}
                      </th>
                      <th className="px-4 py-3 font-bold text-rose-400">
                        {t("hr.payroll.deductionsHeader", "خصومات وضمان وضريبة")}
                      </th>
                      <th className="px-4 py-3 text-emerald-400 font-black">
                        {t("hr.payroll.netHeader", "الصافي")}
                      </th>
                      <th className="px-4 py-3 text-center font-bold">قسيمة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {selectedRun.slips &&
                      selectedRun.slips.map((slip: any) => (
                        <tr
                          key={slip.id}
                          className="hover:bg-white/[0.02] transition-colors"
                        >
                          <td className="px-4 py-3">
                            <div className="font-bold text-slate-100">
                              {slip.employee?.fullName ||
                                slip.user?.fullName ||
                                "—"}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 mt-1">
                              {slip.employee?.employeeNo && (
                                <SarayaLtrBadge className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-sky-400">
                                  {slip.employee.employeeNo}
                                </SarayaLtrBadge>
                              )}
                              {slip.user?.username ? (
                                <SarayaLtrBadge className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                                  @{slip.user.username}
                                </SarayaLtrBadge>
                              ) : (
                                <span className="text-amber-400 text-[11px]">
                                  بدون حساب نظام
                                </span>
                              )}
                              {slip.employee?.iban && (
                                <span
                                  className="text-[10px] font-mono text-slate-400"
                                  dir="ltr"
                                >
                                  {slip.employee.iban}
                                </span>
                              )}
                              {slip.isHold && (
                                <span className="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/40 text-[10px] font-bold">
                                  ⛔ مجمّد تنظيميًا: {slip.holdReason || "تحقق من الترخيص"}
                                </span>
                              )}
                              {!slip.isHold && slip.isPaid && (
                                <span className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30 text-[10px] font-bold">
                                  مصروف
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-slate-200">
                            <span dir="ltr" className="font-mono tabular-nums">
                              {formatMoney(slip.basicSalary)}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-sky-400">
                            <span dir="ltr" className="font-mono tabular-nums">
                              {formatMoney(
                                slip.totalAllowances ?? slip.otherAllowance,
                              )}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-rose-400">
                            <span dir="ltr" className="font-mono tabular-nums">
                              {formatMoney(slip.deductions)}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-emerald-400 font-black">
                            <span dir="ltr" className="font-mono tabular-nums">
                              {formatMoney(slip.netSalary)}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              {slip.isHold &&
                                canReleaseHold &&
                                (selectedRun.status === "APPROVED" ||
                                  selectedRun.status === "PAID") && (
                                  <button
                                    type="button"
                                    onClick={() => void handleReleaseHold(slip.id)}
                                    className="px-2.5 py-1.5 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 text-amber-200 border border-amber-500/40 text-[11px] font-bold cursor-pointer"
                                  >
                                    فك التجميد وصرف
                                  </button>
                                )}
                              <button
                                type="button"
                                onClick={() => setPrintSlipId(slip.id)}
                                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Printer className="w-3.5 h-3.5" />
                                طباعة
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Statutory Policy Modal (Post-2025 Libyan Law — 0% Jihad Tax) */}
      {showPolicyModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-2xl p-6 space-y-4">
            <div className="flex justify-between items-start">
              <div>
                <h3 className="text-base font-extrabold text-emerald-300">
                  السياسة القانونية الليبية للمرتبات (ما بعد 2025)
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  ضريبة الجهاد ملغاة نهائيًا (0.000 د.ل) وفق الحكم الدستوري 5/64ق (فبراير 2025) وتعميم وزارة المالية (يوليو 2025).
                </p>
              </div>
              <button
                type="button"
                onClick={handleSeedLibya2025}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
              >
                تفعيل الافتراضي 2025
              </button>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-slate-400">تاريخ السريان</span>
                <input
                  type="date"
                  value={policyForm.effectiveFrom}
                  onChange={(e) =>
                    setPolicyForm({ ...policyForm, effectiveFrom: e.target.value })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2"
                />
              </label>
              <label className="space-y-1 md:col-span-2">
                <span className="text-slate-400">أساس احتساب عمولات الأطباء</span>
                <select
                  value={policyForm.commissionBasisMode ?? "BILLED_ISSUED"}
                  onChange={(e) =>
                    setPolicyForm({
                      ...policyForm,
                      commissionBasisMode: e.target.value as
                        | "BILLED_ISSUED"
                        | "COLLECTED_CASH_ONLY"
                        | "COLLECTED_TOTAL",
                    })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2"
                >
                  <option value="BILLED_ISSUED">الفواتير الصادرة (BILLED_ISSUED)</option>
                  <option value="COLLECTED_CASH_ONLY">المحصّل النقدي فقط (COLLECTED_CASH_ONLY)</option>
                  <option value="COLLECTED_TOTAL">إجمالي المحصّل نقدي + تأمين (COLLECTED_TOTAL)</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">ضمان الموظف (نسبة عشرية)</span>
                <input
                  value={policyForm.employeeSocialSecurityRate}
                  onChange={(e) =>
                    setPolicyForm({
                      ...policyForm,
                      employeeSocialSecurityRate: e.target.value,
                    })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">ضمان المستشفى (نسبة عشرية)</span>
                <input
                  value={policyForm.employerSocialSecurityRate}
                  onChange={(e) =>
                    setPolicyForm({
                      ...policyForm,
                      employerSocialSecurityRate: e.target.value,
                    })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">التضامن الاجتماعي</span>
                <input
                  value={policyForm.solidarityRate}
                  onChange={(e) =>
                    setPolicyForm({
                      ...policyForm,
                      solidarityRate: e.target.value,
                    })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">إعفاء الأعزب (د.ل/شهر)</span>
                <input
                  value={policyForm.singleMonthlyExemption}
                  onChange={(e) =>
                    setPolicyForm({
                      ...policyForm,
                      singleMonthlyExemption: e.target.value,
                    })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">إعفاء المتزوج (د.ل/شهر)</span>
                <input
                  value={policyForm.marriedMonthlyExemption}
                  onChange={(e) =>
                    setPolicyForm({
                      ...policyForm,
                      marriedMonthlyExemption: e.target.value,
                    })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">إعفاء كل طفل (د.ل/شهر)</span>
                <input
                  value={policyForm.childMonthlyExemption}
                  onChange={(e) =>
                    setPolicyForm({
                      ...policyForm,
                      childMonthlyExemption: e.target.value,
                    })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">حد الشريحة الأولى (د.ل)</span>
                <input
                  value={policyForm.firstBracketLimit}
                  onChange={(e) =>
                    setPolicyForm({
                      ...policyForm,
                      firstBracketLimit: e.target.value,
                    })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">ضريبة الشريحة 1 / 2</span>
                <div className="flex gap-1">
                  <input
                    value={policyForm.firstBracketRate}
                    onChange={(e) =>
                      setPolicyForm({
                        ...policyForm,
                        firstBracketRate: e.target.value,
                      })
                    }
                    className="w-1/2 bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 font-mono"
                  />
                  <input
                    value={policyForm.excessBracketRate}
                    onChange={(e) =>
                      setPolicyForm({
                        ...policyForm,
                        excessBracketRate: e.target.value,
                      })
                    }
                    className="w-1/2 bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 font-mono"
                  />
                </div>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs pt-2 border-t border-slate-800">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(policyForm.enforceUnresolvedAbsenceGate)}
                  onChange={(e) =>
                    setPolicyForm({
                      ...policyForm,
                      enforceUnresolvedAbsenceGate: e.target.checked,
                    })
                  }
                  className="accent-emerald-500"
                />
                <span>بوابة منع التوليد عند وجود غياب غير مصنّف</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(policyForm.enforceRegulatoryHolds)}
                  onChange={(e) =>
                    setPolicyForm({
                      ...policyForm,
                      enforceRegulatoryHolds: e.target.checked,
                    })
                  }
                  className="accent-emerald-500"
                />
                <span>تجميد صرف الكادر الطبي عند انتهاء المزاولة/الشهادة الصحية</span>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowPolicyModal(false)}
                className="px-4 py-2 bg-slate-800 rounded-xl text-xs cursor-pointer"
              >
                إغلاق
              </button>
              <button
                type="button"
                onClick={handleSavePolicy}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                حفظ السياسة
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Disburse Modal */}
      {showDisburseModal && selectedRun && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-extrabold text-sky-300">
              صرف كشف مرتبات {selectedRun.month}/{selectedRun.year}
            </h3>
            <div className="text-xs text-slate-300">
              صافي الكشف: <strong className="font-mono">{formatMoney(selectedRun.totalNet)} د.ل</strong>
            </div>
            <select
              value={payMethod}
              onChange={(e) =>
                setPayMethod(e.target.value as "BANK" | "CASH" | "SPLIT")
              }
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs"
            >
              <option value="BANK">تحويل مصرفي بالكامل (BANK)</option>
              <option value="CASH">صرف نقدي من الخزينة (CASH)</option>
              <option value="SPLIT">صرف مختلط مصرفي + نقدي (SPLIT)</option>
            </select>
            {payMethod === "SPLIT" && (
              <div className="grid grid-cols-2 gap-2 text-xs">
                <input
                  placeholder="المبلغ المصرفي"
                  value={bankAmount}
                  onChange={(e) => setBankAmount(e.target.value)}
                  className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 font-mono"
                />
                <input
                  placeholder="المبلغ النقدي"
                  value={cashAmount}
                  onChange={(e) => setCashAmount(e.target.value)}
                  className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 font-mono"
                />
              </div>
            )}
            <input
              placeholder="رقم المرجع / الحافظة المصرفية (اختياري)"
              value={payRef}
              onChange={(e) => setPayRef(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDisburseModal(false)}
                className="px-4 py-2 bg-slate-800 rounded-xl text-xs cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleDisburse}
                className="px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                تأكيد الصرف وترحيل القيد
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reverse Modal */}
      {showReverseModal && selectedRun && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-extrabold text-rose-300">
              عكس كشف المرتبات {selectedRun.month}/{selectedRun.year}
            </h3>
            <p className="text-xs text-slate-400">
              سيتم إنشاء قيد عكسي متوازن واسترجاع أقساط السلف والبنود لمرة واحدة للسماح بإعادة إصدار المسير.
            </p>
            <textarea
              placeholder="سبب العكس (إلزامي، 5 أحرف على الأقل)..."
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              rows={3}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowReverseModal(false)}
                className="px-4 py-2 bg-slate-800 rounded-xl text-xs cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleReverse}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                تأكيد العكس
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Return to HR Modal */}
      {showReturnModal && selectedRun && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-extrabold text-orange-300">
              إرجاع كشف المرتبات {selectedRun.month}/{selectedRun.year} للموارد البشرية
            </h3>
            <p className="text-xs text-slate-400">
              أدخل ملاحظات المراجعة المالية لتمكين إدارة الموارد البشرية من تصحيح المسودة وإعادة إحالتها.
            </p>
            <textarea
              placeholder="سبب الإرجاع (إلزامي، 5 أحرف على الأقل)..."
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              rows={3}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowReturnModal(false)}
                className="px-4 py-2 bg-slate-800 rounded-xl text-xs cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleReturnToHr}
                className="px-4 py-2 bg-orange-600 hover:bg-orange-500 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                تأكيد الإرجاع
              </button>
            </div>
          </div>
        </div>
      )}

      {showHrFinancialModal && (
        <HrFinancialModal onClose={() => setShowHrFinancialModal(false)} />
      )}
      {printSlipId && selectedRun && (
        <PayslipPrintModal
          runId={selectedRun.id}
          slipId={printSlipId}
          onClose={() => setPrintSlipId(null)}
        />
      )}
      {showOfficialSheet && selectedRun && (
        <PrintablePayrollSheetModal
          run={selectedRun}
          onClose={() => setShowOfficialSheet(false)}
        />
      )}
    </div>
  );
}
