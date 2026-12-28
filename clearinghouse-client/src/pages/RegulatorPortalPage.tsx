import React, { useEffect, useState } from "react";
import { AlertTriangle, Eye, ShieldCheck } from "lucide-react";
import { clhApi } from "../api/client";
import { Money } from "../utils/money";

interface NationalIntelligenceDashboard {
  generatedAt: string;
  qualityMetrics: {
    firstPassApprovalRatePct: number;
    rejectionRatePct: number;
    appealOverturnRatePct: number;
    avgPreAuthTurnaroundMinutes: number;
    settlementSlaCompliancePct: number;
  };
  denialAnalytics: Array<{
    denialCode: string;
    count: number;
    rejectedAmount: string;
    sharePct: number;
  }>;
  providerScorecards: Array<{
    providerId: number;
    code: string;
    nameAr: string;
    hisVendor: string;
    submittedCount: number;
    approvedCount: number;
    rejectedCount: number;
    approvalRatePct: number;
    rejectionRatePct: number;
    submittedAmount: string;
    openFraudAlerts: number;
    confirmedFraudAlerts: number;
  }>;
  settlementAging: {
    slaDays: number;
    totalUnsettledCount: number;
    totalUnsettledAmount: string;
    buckets: {
      "0_7_DAYS": { count: number; amount: string };
      "8_14_DAYS": { count: number; amount: string };
      "15_30_DAYS": { count: number; amount: string };
      OVER_30_DAYS: { count: number; amount: string };
    };
  };
  fraudSummary: {
    totalAlerts: number;
    byStatus: Record<string, number>;
    totalAmountAtRisk: string;
    confirmedFraudAmount: string;
    recentAlerts: Array<{
      id: number;
      alertCode: string;
      ruleType: string;
      severity: string;
      status: string;
      riskScore: number;
      amountAtRisk: string;
      summaryAr: string;
      providerNameAr: string | null;
      payerNameAr: string | null;
    }>;
  };
}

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
  const [intelligence, setIntelligence] =
    useState<NationalIntelligenceDashboard | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    clhApi
      .get<RegulatorOverview>("/regulator/overview")
      .then((res) => setOverview(res.data))
      .catch(() => setError("تعذر تحميل المؤشرات الرقابية لهيئة الإشراف على التأمين"));

    clhApi
      .get<NationalIntelligenceDashboard>("/intelligence/dashboard")
      .then((res) => {
        if (res?.data?.qualityMetrics) {
          setIntelligence(res.data);
        }
      })
      .catch(() => {
        // Optional progressive enhancement: preserve core regulator overview if unavailable
      });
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

      {intelligence && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="rounded-2xl border border-emerald-500/20 bg-slate-900/70 p-4">
              <div className="text-slate-400">نسبة القبول من المرة الأولى</div>
              <div className="text-lg font-bold text-emerald-400 mt-1">
                {intelligence.qualityMetrics.firstPassApprovalRatePct}%
              </div>
            </div>
            <div className="rounded-2xl border border-sky-500/20 bg-slate-900/70 p-4">
              <div className="text-slate-400">الالتزام بمهلة التسوية (SLA)</div>
              <div className="text-lg font-bold text-sky-400 mt-1">
                {intelligence.qualityMetrics.settlementSlaCompliancePct}%
              </div>
            </div>
            <div className="rounded-2xl border border-amber-500/20 bg-slate-900/70 p-4">
              <div className="text-slate-400">تنبيهات الاشتباه المفتوحة</div>
              <div className="text-lg font-bold text-amber-400 mt-1">
                {(intelligence.fraudSummary.byStatus.OPEN ?? 0) +
                  (intelligence.fraudSummary.byStatus.UNDER_INVESTIGATION ?? 0)}
              </div>
            </div>
            <div className="rounded-2xl border border-rose-500/20 bg-slate-900/70 p-4">
              <div className="text-slate-400">إجمالي المبالغ محل الاشتباه</div>
              <div className="text-lg font-bold text-rose-400 mt-1">
                {Money.formatLyd(intelligence.fraudSummary.totalAmountAtRisk)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
              <h3 className="text-sm font-semibold text-slate-200 mb-3">
                تحليل أسباب رفض المطالبات
              </h3>
              {intelligence.denialAnalytics.length === 0 ? (
                <p className="text-xs text-slate-400">لا توجد مطالبات مرفوضة مسجلة حاليًا.</p>
              ) : (
                <table className="w-full text-right text-xs">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-2">كود الرفض</th>
                      <th className="py-2">العدد</th>
                      <th className="py-2">النسبة</th>
                      <th className="py-2">القيمة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {intelligence.denialAnalytics.map((row) => (
                      <tr key={row.denialCode}>
                        <td className="py-2 font-mono text-rose-300" dir="ltr">
                          {row.denialCode}
                        </td>
                        <td className="py-2">{row.count}</td>
                        <td className="py-2">{row.sharePct}%</td>
                        <td className="py-2">{Money.formatLyd(row.rejectedAmount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
              <h3 className="text-sm font-semibold text-slate-200 mb-3">
                أعمار وتأخر التسويات المالية (SLA: {intelligence.settlementAging.slaDays} يومًا)
              </h3>
              <div className="grid grid-cols-2 gap-3 text-xs">
                {[
                  { key: "0_7_DAYS" as const, label: "0–7 أيام" },
                  { key: "8_14_DAYS" as const, label: "8–14 يومًا" },
                  { key: "15_30_DAYS" as const, label: "15–30 يومًا" },
                  { key: "OVER_30_DAYS" as const, label: "أكثر من 30 يومًا" },
                ].map((bucket) => (
                  <div
                    key={bucket.key}
                    className="rounded-xl border border-slate-800 bg-slate-950/70 p-3"
                  >
                    <div className="text-slate-400">{bucket.label}</div>
                    <div className="font-bold text-slate-100 mt-1">
                      {intelligence.settlementAging.buckets[bucket.key].count} دفعة
                    </div>
                    <div className="text-[11px] text-amber-300 mt-0.5">
                      {Money.formatLyd(intelligence.settlementAging.buckets[bucket.key].amount)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
              تقييم مقدمي الخدمات وحالات الاشتباه الوطنية
            </h3>
            <table className="w-full text-right text-xs">
              <thead className="text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2">مقدم الخدمة</th>
                  <th className="py-2">النظام</th>
                  <th className="py-2">المطالبات</th>
                  <th className="py-2">القبول %</th>
                  <th className="py-2">الرفض %</th>
                  <th className="py-2">اشتباه مفتوح</th>
                  <th className="py-2">مؤكد</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {intelligence.providerScorecards.map((p) => (
                  <tr key={p.providerId}>
                    <td className="py-2 font-semibold">{p.nameAr}</td>
                    <td className="py-2">{p.hisVendor}</td>
                    <td className="py-2">{p.submittedCount}</td>
                    <td className="py-2 text-emerald-300">{p.approvalRatePct}%</td>
                    <td className="py-2 text-rose-300">{p.rejectionRatePct}%</td>
                    <td className="py-2 text-amber-300">{p.openFraudAlerts}</td>
                    <td className="py-2 text-rose-400">{p.confirmedFraudAlerts}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {intelligence.fraudSummary.recentAlerts.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-800">
                <div className="text-xs font-semibold text-slate-300">
                  أحدث حالات الاشتباه والتحقيق
                </div>
                {intelligence.fraudSummary.recentAlerts.map((alert) => (
                  <div
                    key={alert.id}
                    className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs flex flex-wrap items-center justify-between gap-2"
                  >
                    <div>
                      <span className="font-mono text-amber-300 ml-2" dir="ltr">
                        {alert.alertCode}
                      </span>
                      <span className="text-slate-200">{alert.summaryAr}</span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200">
                        {alert.status}
                      </span>
                      <span className="text-rose-300 font-semibold">
                        {Money.formatLyd(alert.amountAtRisk)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
