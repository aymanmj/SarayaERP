import React, { useCallback, useEffect, useState } from "react";
import { Check, Landmark, X } from "lucide-react";
import { clhApi } from "../api/client";
import { Money } from "../utils/money";

interface PayerPreAuth {
  id: number;
  caseNumber: string;
  serviceCode: string;
  serviceDescription: string;
  icd10Code: string;
  clinicalJustification: string;
  requestedAmount: string;
  approvedAmount: string | null;
  status: string;
  provider: { code: string; nameAr: string; hisVendor: string };
  policy: {
    beneficiaryName: string;
    policyNumber: string;
    annualLimit: string;
    ledger?: { usedAmount: string; reservedAmount: string } | null;
  };
}

interface PayerBatch {
  id: number;
  batchNumber: string;
  status: string;
  claimCount: number;
  totalClaimedAmount: string;
  totalApprovedAmount: string;
  provider: { code: string; nameAr: string; hisVendor: string };
  claims: Array<{
    id: number;
    claimNumber: string;
    externalClaimId: string;
    claimedAmount: string;
    approvedAmount: string | null;
    status: string;
    icd10Code: string;
  }>;
}

export const PayerPortalPage: React.FC = () => {
  const [preAuths, setPreAuths] = useState<PayerPreAuth[]>([]);
  const [batches, setBatches] = useState<PayerBatch[]>([]);
  const [decisionReason, setDecisionReason] = useState(
    "مطابق للشروط السريرية والسقف الوطني المتاح",
  );
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadInbox = useCallback(async () => {
    try {
      const [paRes, batchRes] = await Promise.all([
        clhApi.get<PayerPreAuth[]>("/payer/pre-auths"),
        clhApi.get<PayerBatch[]>("/payer/claim-batches"),
      ]);
      setPreAuths(paRes.data);
      setBatches(batchRes.data);
    } catch {
      setError("تعذر تحميل صندوق وارد الجهة الضامنة");
    }
  }, []);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  const handleDecidePreAuth = async (
    id: number,
    decision: "APPROVED" | "REJECTED",
    requestedAmount?: string,
  ) => {
    setError(null);
    setMessage(null);
    try {
      await clhApi.post(`/payer/pre-auths/${id}/decision`, {
        decision,
        ...(decision === "APPROVED" ? { approvedAmount: requestedAmount } : {}),
        decisionReason,
      });
      setMessage("تم تسجيل القرار التأميني وتحديث حجز السقف الوطني");
      await loadInbox();
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر اعتماد القرار",
      );
    }
  };

  const handleAdjudicateBatchApproveAll = async (batch: PayerBatch) => {
    setError(null);
    setMessage(null);
    try {
      await clhApi.post(`/payer/claim-batches/${batch.id}/adjudicate`, {
        decisions: batch.claims.map((c) => ({
          claimId: c.id,
          status: "APPROVED",
          approvedAmount: Money.toDbString(c.claimedAmount),
          reason: "اعتماد كامل وفق التسعيرة والعقد الشبكي",
        })),
      });
      setMessage(`تمت تسوية الدفعة ${batch.batchNumber} وإصدار FHIR ClaimResponse`);
      await loadInbox();
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر تسوية الدفعة",
      );
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 flex items-center gap-3">
        <Landmark className="h-6 w-6 text-emerald-400" />
        <div>
          <h2 className="text-base font-bold text-slate-100">
            بوابة مراجعة الجهة الضامنة / صندوق التأمين الصحي العام (Payer / PHIF Portal)
          </h2>
          <p className="text-xs text-slate-400">
            عرض موحد للمطالبات والموافقات الواردة من جميع المستشفيات المتعاقدة مع عزل كامل لملفات الشركات الأخرى
          </p>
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

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-200">
            صندوق وارد الموافقات المسبقة العابر للمستشفيات ({preAuths.length})
          </h3>
          <input
            value={decisionReason}
            onChange={(e) => setDecisionReason(e.target.value)}
            placeholder="سبب القرار الإلزامي..."
            className="w-full md:w-96 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
          />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-2">رقم الحالة</th>
                <th className="py-2">المستشفى / النظام</th>
                <th className="py-2">المستفيد</th>
                <th className="py-2">المطلوب</th>
                <th className="py-2">الحالة</th>
                <th className="py-2">إجراء الضامن</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {preAuths.map((pa) => (
                <tr key={pa.id}>
                  <td className="py-2 font-mono">{pa.caseNumber}</td>
                  <td className="py-2">
                    {pa.provider?.nameAr}{" "}
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-sky-300">
                      {pa.provider?.hisVendor}
                    </span>
                  </td>
                  <td className="py-2">{pa.policy?.beneficiaryName}</td>
                  <td className="py-2">{Money.formatLyd(pa.requestedAmount)}</td>
                  <td className="py-2">{pa.status}</td>
                  <td className="py-2">
                    {pa.status === "PENDING" ? (
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() =>
                            handleDecidePreAuth(pa.id, "APPROVED", pa.requestedAmount)
                          }
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-white"
                        >
                          <Check className="h-3.5 w-3.5" /> اعتماد
                        </button>
                        <button
                          onClick={() => handleDecidePreAuth(pa.id, "REJECTED")}
                          className="inline-flex items-center gap-1 rounded-lg bg-rose-600 hover:bg-rose-500 px-2.5 py-1 text-white"
                        >
                          <X className="h-3.5 w-3.5" /> رفض
                        </button>
                      </div>
                    ) : (
                      <span className="text-slate-400">محسوم</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <h3 className="text-sm font-semibold text-slate-200">
          دفعات المطالبات الواردة للبت ({batches.length})
        </h3>
        {batches.map((b) => (
          <div
            key={b.id}
            className="rounded-xl border border-slate-800 bg-slate-950 p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
          >
            <div>
              <div className="font-bold text-slate-100">
                {b.batchNumber} · {b.provider.nameAr} ({b.provider.hisVendor})
              </div>
              <div className="text-slate-400">
                عدد المطالبات: {b.claimCount} · إجمالي المطالب:{" "}
                {Money.formatLyd(b.totalClaimedAmount)} · الحالة: {b.status}
              </div>
            </div>
            {b.status === "ROUTED_TO_PAYER" && (
              <button
                onClick={() => handleAdjudicateBatchApproveAll(b)}
                className="rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3.5 py-2 font-semibold text-white"
              >
                اعتماد وتسوية الدفعة
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
