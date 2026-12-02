import React, { useCallback, useEffect, useState } from "react";
import { Check, Eye, Landmark, X } from "lucide-react";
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
  fhirClaimPayload?: unknown;
  fhirResponsePayload?: unknown;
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
  const [customAmounts, setCustomAmounts] = useState<Record<number, string>>({});
  const [claimDecisions, setClaimDecisions] = useState<
    Record<number, { status: "APPROVED" | "PARTIALLY_APPROVED" | "REJECTED"; amount: string; reason: string }>
  >({});
  const [fhirPreview, setFhirPreview] = useState<unknown | null>(null);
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
    pa: PayerPreAuth,
    decision: "APPROVED" | "PARTIALLY_APPROVED" | "REJECTED",
  ) => {
    setError(null);
    setMessage(null);
    const chosenAmount = customAmounts[pa.id] ?? Money.toDbString(pa.requestedAmount);
    try {
      await clhApi.post(`/payer/pre-auths/${pa.id}/decision`, {
        decision,
        ...(decision !== "REJECTED" ? { approvedAmount: chosenAmount } : {}),
        decisionReason,
      });
      setMessage("تم تسجيل القرار التأميني وتحديث حجز السقف الوطني عبر المنصة");
      await loadInbox();
    } catch (err: unknown) {
      setError(
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر اعتماد القرار",
      );
    }
  };

  const handleAdjudicateBatch = async (batch: PayerBatch) => {
    setError(null);
    setMessage(null);
    try {
      await clhApi.post(`/payer/claim-batches/${batch.id}/adjudicate`, {
        decisions: batch.claims.map((c) => {
          const entry = claimDecisions[c.id];
          return {
            claimId: c.id,
            status: entry?.status ?? "APPROVED",
            ...(entry?.status === "REJECTED"
              ? {}
              : { approvedAmount: entry?.amount || Money.toDbString(c.claimedAmount) }),
            reason: entry?.reason || "اعتماد وتسوية وفق العقد الشبكي والتسعيرة الوطنية",
          };
        }),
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
                <th className="py-2">المستفيد والسقف</th>
                <th className="py-2">المطلوب / المعتمد</th>
                <th className="py-2">الحالة</th>
                <th className="py-2">إجراء الضامن</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {preAuths.map((pa) => {
                const usedPlusReserved = Money.sumMoney(
                  pa.policy.ledger?.usedAmount ?? 0,
                  pa.policy.ledger?.reservedAmount ?? 0,
                );
                const remaining = Money.decimal(pa.policy.annualLimit).minus(usedPlusReserved);
                return (
                  <tr key={pa.id}>
                    <td className="py-2 font-mono">
                      <div>{pa.caseNumber}</div>
                      <button
                        onClick={() =>
                          setFhirPreview(pa.fhirResponsePayload || pa.fhirClaimPayload)
                        }
                        className="mt-1 inline-flex items-center gap-1 text-[10px] text-sky-400 hover:underline"
                      >
                        <Eye className="h-3 w-3" /> FHIR
                      </button>
                    </td>
                    <td className="py-2">
                      {pa.provider?.nameAr}{" "}
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-sky-300">
                        {pa.provider?.hisVendor}
                      </span>
                    </td>
                    <td className="py-2">
                      <div>{pa.policy?.beneficiaryName}</div>
                      <div className="text-[10px] text-slate-400">
                        السقف: {Money.formatLyd(pa.policy.annualLimit)} · المتاح:{" "}
                        {Money.formatLyd(remaining.lt(0) ? 0 : remaining)}
                      </div>
                    </td>
                    <td className="py-2">
                      <div>المطلوب: {Money.formatLyd(pa.requestedAmount)}</div>
                      {pa.status === "PENDING" && (
                        <input
                          value={customAmounts[pa.id] ?? Money.toDbString(pa.requestedAmount)}
                          onChange={(e) =>
                            setCustomAmounts((prev) => ({
                              ...prev,
                              [pa.id]: e.target.value,
                            }))
                          }
                          className="mt-1 w-24 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] font-mono"
                        />
                      )}
                    </td>
                    <td className="py-2">{pa.status}</td>
                    <td className="py-2">
                      {pa.status === "PENDING" ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            onClick={() => void handleDecidePreAuth(pa, "APPROVED")}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-white"
                          >
                            <Check className="h-3.5 w-3.5" /> اعتماد
                          </button>
                          <button
                            onClick={() => void handleDecidePreAuth(pa, "REJECTED")}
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
                );
              })}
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
            className="rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-3 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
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
                  onClick={() => void handleAdjudicateBatch(b)}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3.5 py-2 font-semibold text-white"
                >
                  اعتماد وتسوية الدفعة ({b.claims.length})
                </button>
              )}
            </div>

            {b.status === "ROUTED_TO_PAYER" && (
              <div className="space-y-1.5 border-t border-slate-800 pt-2">
                {b.claims.map((c) => {
                  const st = claimDecisions[c.id] ?? {
                    status: "APPROVED",
                    amount: Money.toDbString(c.claimedAmount),
                    reason: "اعتماد وفق العقد الشبكي",
                  };
                  return (
                    <div
                      key={c.id}
                      className="flex flex-wrap items-center gap-2 bg-slate-900/70 rounded-lg p-2"
                    >
                      <span className="font-mono text-slate-200">{c.externalClaimId}</span>
                      <span className="text-slate-400">
                        ({c.icd10Code}) — {Money.formatLyd(c.claimedAmount)}
                      </span>
                      <select
                        value={st.status}
                        onChange={(e) =>
                          setClaimDecisions((prev) => ({
                            ...prev,
                            [c.id]: {
                              ...st,
                              status: e.target.value as
                                | "APPROVED"
                                | "PARTIALLY_APPROVED"
                                | "REJECTED",
                            },
                          }))
                        }
                        className="rounded border border-slate-700 bg-slate-950 px-2 py-1"
                      >
                        <option value="APPROVED">APPROVED</option>
                        <option value="PARTIALLY_APPROVED">PARTIALLY_APPROVED</option>
                        <option value="REJECTED">REJECTED</option>
                      </select>
                      {st.status !== "REJECTED" && (
                        <input
                          value={st.amount}
                          onChange={(e) =>
                            setClaimDecisions((prev) => ({
                              ...prev,
                              [c.id]: { ...st, amount: e.target.value },
                            }))
                          }
                          className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono"
                        />
                      )}
                      <input
                        value={st.reason}
                        onChange={(e) =>
                          setClaimDecisions((prev) => ({
                            ...prev,
                            [c.id]: { ...st, reason: e.target.value },
                          }))
                        }
                        className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1"
                        placeholder="سبب البت..."
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </div>

      {Boolean(fhirPreview) && (
        <div className="rounded-2xl border border-sky-500/40 bg-slate-950 p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold text-sky-300">معاينة حمولة HL7 FHIR R4</span>
            <button
              onClick={() => setFhirPreview(null)}
              className="rounded border border-slate-700 px-2 py-0.5 text-slate-300"
            >
              إغلاق
            </button>
          </div>
          <pre dir="ltr" className="max-h-72 overflow-auto text-[11px] text-slate-200">
            {JSON.stringify(fhirPreview, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
};
