import React, { useCallback, useEffect, useState } from "react";
import { Building2, CheckCircle2, FileSpreadsheet, Send } from "lucide-react";
import { clhApi } from "../api/client";
import { Money } from "../utils/money";

interface EligibilityResult {
  eligible: boolean;
  contractCode: string;
  payer: { code: string; nameAr: string; payerType: string };
  beneficiary: {
    beneficiaryName: string;
    nationalId: string;
    memberNumber: string;
    policyNumber: string;
  };
  coverage: {
    annualLimit: string;
    usedAmount: string;
    reservedAmount: string;
    remainingAmount: string;
    copayPercent: string;
  };
}

interface ProviderPreAuth {
  id: number;
  caseNumber: string;
  serviceCode: string;
  serviceDescription: string;
  icd10Code: string;
  requestedAmount: string;
  approvedAmount: string | null;
  status: string;
  payer: { code: string; nameAr: string };
  policy: { beneficiaryName: string; policyNumber: string };
}

interface ProviderBatch {
  id: number;
  batchNumber: string;
  status: string;
  claimCount: number;
  totalClaimedAmount: string;
  totalApprovedAmount: string;
  payer: { code: string; nameAr: string };
}

export const ProviderPortalPage: React.FC = () => {
  const [preAuths, setPreAuths] = useState<ProviderPreAuth[]>([]);
  const [batches, setBatches] = useState<ProviderBatch[]>([]);
  const [payerCode, setPayerCode] = useState("LY-PHIF");
  const [policyNumber, setPolicyNumber] = useState("PHIF-2026-9001");
  const [memberNumber, setMemberNumber] = useState("MEM-LY-9001");
  const [nationalId, setNationalId] = useState("119900112233");
  const [eligibility, setEligibility] = useState<EligibilityResult | null>(null);
  const [serviceCode, setServiceCode] = useState("MRI-BRAIN");
  const [serviceDescription, setServiceDescription] = useState("تصوير بالرنين المغناطيسي للدماغ");
  const [icd10Code, setIcd10Code] = useState("G43.9");
  const [requestedAmount, setRequestedAmount] = useState("120.000");
  const [justification, setJustification] = useState("تقييم سريري لصداع نصفي مزمن ومستمر");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [paRes, batchRes] = await Promise.all([
        clhApi.get<ProviderPreAuth[]>("/provider/pre-auths"),
        clhApi.get<ProviderBatch[]>("/provider/claim-batches"),
      ]);
      setPreAuths(paRes.data);
      setBatches(batchRes.data);
    } catch {
      setError("تعذر تحميل بيانات بوابة مقدم الخدمة");
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCheckEligibility = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const res = await clhApi.post<EligibilityResult>("/provider/eligibility/check", {
        payerCode,
        policyNumber,
        memberNumber,
        nationalId,
      });
      setEligibility(res.data);
      setMessage("تم التحقق من الأهلية والسقف الوطني بنجاح");
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "فشل التحقق من الأهلية",
      );
    }
  };

  const handleSubmitPreAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const externalRequestId = `REQ-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await clhApi.post("/provider/pre-auths", {
        externalRequestId,
        payerCode,
        policyNumber,
        memberNumber,
        serviceCode,
        serviceDescription,
        icd10Code,
        requestedAmount,
        clinicalJustification: justification,
      });
      setMessage("تم إرسال طلب الموافقة المسبقة عبر المقاصة الوطنية بنجاح");
      await loadData();
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر إرسال طلب الموافقة المسبقة",
      );
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Building2 className="h-6 w-6 text-sky-400" />
          <div>
            <h2 className="text-base font-bold text-slate-100">
              بوابة مقدم الخدمة الصحية (Provider Portal)
            </h2>
            <p className="text-xs text-slate-400">
              فحص الأهلية اللحظي، تقديم طلبات الموافقة المسبقة، ومتابعة دفعات المطالبات عبر المنصة الوطنية
            </p>
          </div>
        </div>
      </div>

      {message && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/50 px-4 py-2.5 text-xs text-emerald-200">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-4 py-2.5 text-xs text-rose-200">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={handleCheckEligibility}
          className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            <span>فحص الأهلية اللحظي والسقف الوطني (Eligibility)</span>
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <input
              value={payerCode}
              onChange={(e) => setPayerCode(e.target.value)}
              placeholder="رمز الضامن (مثال LY-PHIF)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <input
              value={policyNumber}
              onChange={(e) => setPolicyNumber(e.target.value)}
              placeholder="رقم الوثيقة"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <input
              value={memberNumber}
              onChange={(e) => setMemberNumber(e.target.value)}
              placeholder="رقم العضوية"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <input
              value={nationalId}
              onChange={(e) => setNationalId(e.target.value)}
              placeholder="الرقم الوطني"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
          </div>
          <button
            type="submit"
            className="rounded-xl bg-sky-600 hover:bg-sky-500 px-4 py-2 text-xs font-semibold text-white"
          >
            فحص الأهلية الفوري
          </button>

          {eligibility && (
            <div className="rounded-xl border border-emerald-500/30 bg-slate-950 p-3 text-xs space-y-1">
              <div className="font-semibold text-emerald-300">
                المستفيد: {eligibility.beneficiary.beneficiaryName} ({eligibility.payer.nameAr})
              </div>
              <div className="text-slate-300">
                السقف السنوي: {Money.formatLyd(eligibility.coverage.annualLimit)} · المتبقي الفعلي:{" "}
                <span className="text-emerald-300 font-bold">
                  {Money.formatLyd(eligibility.coverage.remainingAmount)}
                </span>
              </div>
            </div>
          )}
        </form>

        <form
          onSubmit={handleSubmitPreAuth}
          className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <Send className="h-4 w-4 text-sky-400" />
            <span>إرسال طلب موافقة مسبقة (FHIR R4 PreAuth)</span>
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <input
              value={serviceCode}
              onChange={(e) => setServiceCode(e.target.value)}
              placeholder="رمز الخدمة"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <input
              value={icd10Code}
              onChange={(e) => setIcd10Code(e.target.value)}
              placeholder="رمز التشخيص ICD-10"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <input
              value={serviceDescription}
              onChange={(e) => setServiceDescription(e.target.value)}
              placeholder="وصف الخدمة"
              className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <input
              value={requestedAmount}
              onChange={(e) => setRequestedAmount(e.target.value)}
              placeholder="المبلغ المطلوب (د.ل)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <input
              value={justification}
              onChange={(e) => setJustification(e.target.value)}
              placeholder="المبرر السريري"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
          </div>
          <button
            type="submit"
            className="rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-2 text-xs font-semibold text-white"
          >
            إرسال الطلب إلى المقاصة
          </button>
        </form>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-200 mb-3">
          <FileSpreadsheet className="h-4 w-4 text-amber-400" />
          <span>سجل الموافقات المسبقة ({preAuths.length}) والدفعات ({batches.length})</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-2">رقم الطلب</th>
                <th className="py-2">المستفيد</th>
                <th className="py-2">الضامن</th>
                <th className="py-2">الخدمة / ICD-10</th>
                <th className="py-2">المطلوب</th>
                <th className="py-2">المعتمد</th>
                <th className="py-2">الحالة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {preAuths.map((pa) => (
                <tr key={pa.id}>
                  <td className="py-2 font-mono text-slate-200">{pa.caseNumber}</td>
                  <td className="py-2">{pa.policy?.beneficiaryName}</td>
                  <td className="py-2">{pa.payer?.nameAr}</td>
                  <td className="py-2">
                    {pa.serviceCode} ({pa.icd10Code})
                  </td>
                  <td className="py-2">{Money.formatLyd(pa.requestedAmount)}</td>
                  <td className="py-2">
                    {pa.approvedAmount ? Money.formatLyd(pa.approvedAmount) : "—"}
                  </td>
                  <td className="py-2">{pa.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
