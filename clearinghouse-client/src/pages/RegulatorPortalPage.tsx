import React, { useEffect, useState } from "react";
import { Eye, ShieldCheck } from "lucide-react";
import { clhApi } from "../api/client";
import { Money } from "../utils/money";

interface RegulatorOverview {
  generatedAt: string;
  networkCounts: {
    providers: number;
    payers: number;
    activeContracts: number;
    preAuthCases: number;
    claimBatches: number;
  };
  financialTotals: {
    preAuthRequestedAmount: string;
    preAuthApprovedAmount: string;
    claimsTotalSubmittedAmount: string;
    claimsTotalApprovedAmount: string;
    claimsTotalRejectedAmount: string;
    clearingFeesAccruedAmount: string;
    claimsTotalSettledAmount?: string;
    supplementalApprovedAmount?: string;
    supplementalSettledAmount?: string;
    claimsTotalNetDisbursedAmount?: string;
  };
  slaMetrics: {
    decidedPreAuthCount: number;
    avgPreAuthTurnaroundMinutes: number;
  };
  appealsMetrics?: {
    total: number;
    pending: number;
    approved: number;
    partiallyApproved: number;
    rejected: number;
    totalDisputedAmount: string;
    totalApprovedDeltaAmount: string;
  };
  reservationMetrics?: {
    activeCount: number;
    activeAmount: string;
    expiredCount: number;
    consumedCount: number;
  };
  auditIntegrity: {
    valid: boolean;
    checkedEntries: number;
  };
  payerPerformance: Array<{
    id: number;
    code: string;
    nameAr: string;
    payerType: string;
    preAuthTotal: number;
    preAuthApprovedCount: number;
    batchCount: number;
    totalClaimedAmount: string;
    totalApprovedAmount: string;
  }>;
}

export const RegulatorPortalPage: React.FC = () => {
  const [overview, setOverview] = useState<RegulatorOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    clhApi
      .get<RegulatorOverview>("/regulator/overview")
      .then((res) => setOverview(res.data))
      .catch(() => setError("تعذر تحميل المؤشرات الرقابية لهيئة الإشراف على التأمين"));
  }, []);

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-amber-500/30 bg-slate-900/80 p-5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Eye className="h-6 w-6 text-amber-400" />
          <div>
            <h2 className="text-base font-bold text-slate-100">
              بوابة هيئة الإشراف على التأمين (LISA) — رقابة سيادية للقراءة فقط
            </h2>
            <p className="text-xs text-slate-400">
              رصد إحصائي ومالي فوري لأداء شركات التأمين وصندوق التأمين الصحي العام وسلامة سلسلة التدقيق
            </p>
          </div>
        </div>
        <span className="rounded-lg border border-amber-500/40 bg-amber-950/50 px-3 py-1 text-xs text-amber-300">
          للقراءة فقط (Read-Only)
        </span>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-4 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {overview && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-slate-400">إجمالي المطالبات المقدمة</div>
              <div className="text-lg font-bold text-slate-100 mt-1">
                {Money.formatLyd(overview.financialTotals.claimsTotalSubmittedAmount)}
              </div>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-slate-400">إجمالي المبالغ المعتمدة</div>
              <div className="text-lg font-bold text-emerald-400 mt-1">
                {Money.formatLyd(overview.financialTotals.claimsTotalApprovedAmount)}
              </div>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-slate-400">العقود الشبكية النشطة</div>
              <div className="text-lg font-bold text-sky-400 mt-1">
                {overview.networkCounts.activeContracts} عقد
              </div>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-slate-400">سلامة سلسلة التدقيق المشفرة</div>
              <div className="flex items-center gap-1.5 text-sm font-bold text-emerald-400 mt-1">
                <ShieldCheck className="h-4 w-4" />
                {overview.auditIntegrity.valid
                  ? `سليمة (${overview.auditIntegrity.checkedEntries} قيد)`
                  : "تحذير سلامة"}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-slate-400">إجمالي التسويات البنكية المعتمدة</div>
              <div className="text-lg font-bold text-emerald-300 mt-1">
                {Money.formatLyd(overview.financialTotals.claimsTotalSettledAmount ?? "0.000")}
              </div>
              {overview.financialTotals.supplementalSettledAmount != null && (
                <p className="mt-1 text-slate-300">
                  منها حوالات تكميلية {Money.formatLyd(overview.financialTotals.supplementalSettledAmount)}
                  {" "}من أصل {Money.formatLyd(overview.financialTotals.supplementalApprovedAmount)} معتمدة
                </p>
              )}
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-slate-400">عمولات المقاصة المستحقة</div>
              <div className="text-lg font-bold text-amber-300 mt-1">
                {Money.formatLyd(overview.financialTotals.clearingFeesAccruedAmount ?? "0.000")}
              </div>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-slate-400">الطعون التأمينية (الإجمالي / المعلّق)</div>
              <div className="text-lg font-bold text-sky-300 mt-1">
                {overview.appealsMetrics?.total ?? 0} / {overview.appealsMetrics?.pending ?? 0}
              </div>
            </div>
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-slate-400">حجوزات السقف النشطة / المنتهية</div>
              <div className="text-lg font-bold text-indigo-300 mt-1">
                {overview.reservationMetrics?.activeCount ?? 0} /{" "}
                {overview.reservationMetrics?.expiredCount ?? 0}
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <h3 className="text-sm font-semibold text-slate-200 mb-3">
              مؤشرات أداء الضامنين وصندوق التأمين العام
            </h3>
            <table className="w-full text-right text-xs">
              <thead className="text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2">الجهة الضامنة</th>
                  <th className="py-2">النوع</th>
                  <th className="py-2">الموافقات المسبقة</th>
                  <th className="py-2">الدفعات</th>
                  <th className="py-2">المطالب به</th>
                  <th className="py-2">المعتمد</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {overview.payerPerformance.map((row) => (
                  <tr key={row.id}>
                    <td className="py-2 font-semibold">{row.nameAr}</td>
                    <td className="py-2">{row.payerType}</td>
                    <td className="py-2">
                      {row.preAuthApprovedCount} / {row.preAuthTotal}
                    </td>
                    <td className="py-2">{row.batchCount}</td>
                    <td className="py-2">{Money.formatLyd(row.totalClaimedAmount)}</td>
                    <td className="py-2">{Money.formatLyd(row.totalApprovedAmount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
