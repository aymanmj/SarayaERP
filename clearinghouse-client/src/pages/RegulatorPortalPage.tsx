import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  Clock,
  Eye,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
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

function getSeverityBadge(severity: string): string {
  switch (severity) {
    case "CRITICAL":
      return "bg-rose-500/15 text-rose-400 border-rose-500/30";
    case "HIGH":
      return "bg-amber-500/15 text-amber-400 border-amber-500/30";
    default:
      return "bg-sky-500/15 text-sky-400 border-sky-500/30";
  }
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
      .catch(() =>
        setError("تعذر تحميل المؤشرات الرقابية لهيئة الإشراف على التأمين"),
      );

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
      {/* Sovereign Supervisory Hero Card */}
      <div className="nchic-card rounded-2xl p-5 md:p-6 flex flex-wrap items-center justify-between gap-4 border-t-4 border-t-amber-500">
        <div className="flex items-center gap-3.5">
          <div className="p-3 rounded-2xl bg-amber-500/15 text-amber-400 border border-amber-500/30 shrink-0">
            <Eye className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-base md:text-lg font-extrabold text-slate-100">
              بوابة هيئة الإشراف على التأمين (LISA) — رقابة سيادية للقراءة فقط
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              رصد إحصائي ومالي فوري لأداء شركات التأمين وصندوق التأمين الصحي
              العام وسلامة سلسلة التدقيق
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-3.5 py-1.5 text-xs font-bold text-amber-400">
          <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
          للقراءة فقط (Read-Only)
        </span>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-4 py-3 text-xs text-rose-300 font-medium">
          {error}
        </div>
      )}

      {overview && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="nchic-card nchic-kpi-indigo rounded-2xl p-4">
              <div className="text-slate-400 font-medium">
                إجمالي المطالبات المقدمة
              </div>
              <div className="text-xl font-extrabold text-slate-100 mt-1.5 font-mono tabular-nums">
                {Money.formatLyd(
                  overview.financialTotals.claimsTotalSubmittedAmount,
                )}
              </div>
            </div>
            <div className="nchic-card nchic-kpi-emerald rounded-2xl p-4">
              <div className="text-slate-400 font-medium">
                إجمالي المبالغ المعتمدة
              </div>
              <div className="text-xl font-extrabold text-emerald-400 mt-1.5 font-mono tabular-nums">
                {Money.formatLyd(
                  overview.financialTotals.claimsTotalApprovedAmount,
                )}
              </div>
            </div>
            <div className="nchic-card nchic-kpi-sky rounded-2xl p-4">
              <div className="text-slate-400 font-medium">
                العقود الشبكية النشطة
              </div>
              <div className="text-xl font-extrabold text-sky-400 mt-1.5 tabular-nums">
                {overview.networkCounts.activeContracts} عقد
              </div>
            </div>
            <div className="nchic-card nchic-kpi-emerald rounded-2xl p-4">
              <div className="text-slate-400 font-medium">
                سلامة سلسلة التدقيق المشفرة
              </div>
              <div className="flex items-center gap-1.5 text-sm font-bold text-emerald-400 mt-2">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                {overview.auditIntegrity.valid
                  ? `سليمة (${overview.auditIntegrity.checkedEntries} قيد)`
                  : "تحذير سلامة"}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="nchic-card nchic-kpi-emerald rounded-2xl p-4">
              <div className="text-slate-400 font-medium">
                إجمالي التسويات البنكية المعتمدة
              </div>
              <div className="text-xl font-extrabold text-emerald-400 mt-1.5 font-mono tabular-nums">
                {Money.formatLyd(
                  overview.financialTotals.claimsTotalSettledAmount ?? "0.000",
                )}
              </div>
              {overview.financialTotals.supplementalSettledAmount != null && (
                <p className="mt-1.5 text-[11px] text-slate-400 leading-relaxed">
                  منها حوالات تكميلية{" "}
                  <span className="font-mono font-semibold text-slate-200">
                    {Money.formatLyd(
                      overview.financialTotals.supplementalSettledAmount,
                    )}
                  </span>{" "}
                  من أصل{" "}
                  <span className="font-mono font-semibold text-slate-200">
                    {Money.formatLyd(
                      overview.financialTotals.supplementalApprovedAmount,
                    )}
                  </span>{" "}
                  معتمدة
                </p>
              )}
            </div>
            <div className="nchic-card nchic-kpi-amber rounded-2xl p-4">
              <div className="text-slate-400 font-medium">
                عمولات المقاصة المستحقة
              </div>
              <div className="text-xl font-extrabold text-amber-400 mt-1.5 font-mono tabular-nums">
                {Money.formatLyd(
                  overview.financialTotals.clearingFeesAccruedAmount ?? "0.000",
                )}
              </div>
            </div>
            <div className="nchic-card nchic-kpi-sky rounded-2xl p-4">
              <div className="text-slate-400 font-medium">
                الطعون التأمينية (الإجمالي / المعلّق)
              </div>
              <div className="text-xl font-extrabold text-sky-400 mt-1.5 font-mono tabular-nums">
                {overview.appealsMetrics?.total ?? 0} /{" "}
                {overview.appealsMetrics?.pending ?? 0}
              </div>
            </div>
            <div className="nchic-card nchic-kpi-indigo rounded-2xl p-4">
              <div className="text-slate-400 font-medium">
                حجوزات السقف النشطة / المنتهية
              </div>
              <div className="text-xl font-extrabold text-indigo-400 mt-1.5 font-mono tabular-nums">
                {overview.reservationMetrics?.activeCount ?? 0} /{" "}
                {overview.reservationMetrics?.expiredCount ?? 0}
              </div>
            </div>
          </div>

          <div className="nchic-card rounded-2xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-sky-400" />
              <h3 className="text-sm font-bold text-slate-100">
                مؤشرات أداء الضامنين وصندوق التأمين العام
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="text-slate-400 border-b border-slate-800 bg-slate-950/60">
                  <tr>
                    <th className="py-2.5 px-3 font-semibold">الجهة الضامنة</th>
                    <th className="py-2.5 px-3 font-semibold">النوع</th>
                    <th className="py-2.5 px-3 font-semibold">
                      الموافقات المسبقة
                    </th>
                    <th className="py-2.5 px-3 font-semibold">الدفعات</th>
                    <th className="py-2.5 px-3 font-semibold">المطالب به</th>
                    <th className="py-2.5 px-3 font-semibold">المعتمد</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {overview.payerPerformance.map((row) => (
                    <tr key={row.id} className="transition-colors">
                      <td className="py-2.5 px-3 font-semibold text-slate-100">
                        {row.nameAr}
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="inline-flex items-center rounded-lg border border-slate-700 bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                          {row.payerType}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums">
                        {row.preAuthApprovedCount} / {row.preAuthTotal}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums">
                        {row.batchCount}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums">
                        {Money.formatLyd(row.totalClaimedAmount)}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-semibold text-emerald-400 tabular-nums">
                        {Money.formatLyd(row.totalApprovedAmount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {intelligence && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="nchic-card nchic-kpi-emerald rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between text-slate-400 font-medium">
                <span>نسبة القبول من المرة الأولى</span>
                <TrendingUp className="h-3.5 w-3.5 text-emerald-400" />
              </div>
              <div className="text-2xl font-extrabold text-emerald-400 font-mono tabular-nums">
                {intelligence.qualityMetrics.firstPassApprovalRatePct}%
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all"
                  style={{
                    width: `${Math.min(100, Math.max(0, intelligence.qualityMetrics.firstPassApprovalRatePct))}%`,
                  }}
                />
              </div>
            </div>
            <div className="nchic-card nchic-kpi-sky rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between text-slate-400 font-medium">
                <span>الالتزام بمهلة التسوية (SLA)</span>
                <Clock className="h-3.5 w-3.5 text-sky-400" />
              </div>
              <div className="text-2xl font-extrabold text-sky-400 font-mono tabular-nums">
                {intelligence.qualityMetrics.settlementSlaCompliancePct}%
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-sky-500 transition-all"
                  style={{
                    width: `${Math.min(100, Math.max(0, intelligence.qualityMetrics.settlementSlaCompliancePct))}%`,
                  }}
                />
              </div>
            </div>
            <div className="nchic-card nchic-kpi-amber rounded-2xl p-4 space-y-2">
              <div className="text-slate-400 font-medium">
                تنبيهات الاشتباه المفتوحة
              </div>
              <div className="text-2xl font-extrabold text-amber-400 font-mono tabular-nums">
                {(intelligence.fraudSummary.byStatus.OPEN ?? 0) +
                  (intelligence.fraudSummary.byStatus.UNDER_INVESTIGATION ?? 0)}
              </div>
            </div>
            <div className="nchic-card nchic-kpi-rose rounded-2xl p-4 space-y-2">
              <div className="text-slate-400 font-medium">
                إجمالي المبالغ محل الاشتباه
              </div>
              <div className="text-xl font-extrabold text-rose-400 font-mono tabular-nums">
                {Money.formatLyd(intelligence.fraudSummary.totalAmountAtRisk)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="nchic-card rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-bold text-slate-100">
                تحليل أسباب رفض المطالبات
              </h3>
              {intelligence.denialAnalytics.length === 0 ? (
                <p className="text-xs text-slate-400">
                  لا توجد مطالبات مرفوضة مسجلة حاليًا.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="text-slate-400 border-b border-slate-800 bg-slate-950/60">
                      <tr>
                        <th className="py-2.5 px-3 font-semibold">كود الرفض</th>
                        <th className="py-2.5 px-3 font-semibold">العدد</th>
                        <th className="py-2.5 px-3 font-semibold">النسبة</th>
                        <th className="py-2.5 px-3 font-semibold">القيمة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {intelligence.denialAnalytics.map((row) => (
                        <tr key={row.denialCode}>
                          <td
                            className="py-2.5 px-3 font-mono font-semibold text-rose-400"
                            dir="ltr"
                          >
                            {row.denialCode}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums">
                            {row.count}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-2">
                              <span className="font-mono tabular-nums w-10">
                                {row.sharePct}%
                              </span>
                              <div className="h-1.5 flex-1 max-w-[80px] rounded-full bg-slate-800 overflow-hidden">
                                <div
                                  className="h-full rounded-full bg-rose-500"
                                  style={{
                                    width: `${Math.min(100, Math.max(0, row.sharePct))}%`,
                                  }}
                                />
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums">
                            {Money.formatLyd(row.rejectedAmount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="nchic-card rounded-2xl p-5 space-y-4">
              <h3 className="text-sm font-bold text-slate-100">
                أعمار وتأخر التسويات المالية (SLA:{" "}
                {intelligence.settlementAging.slaDays} يومًا)
              </h3>
              <div className="grid grid-cols-2 gap-3 text-xs">
                {[
                  {
                    key: "0_7_DAYS" as const,
                    label: "0–7 أيام",
                    accent: "nchic-kpi-emerald",
                  },
                  {
                    key: "8_14_DAYS" as const,
                    label: "8–14 يومًا",
                    accent: "nchic-kpi-sky",
                  },
                  {
                    key: "15_30_DAYS" as const,
                    label: "15–30 يومًا",
                    accent: "nchic-kpi-amber",
                  },
                  {
                    key: "OVER_30_DAYS" as const,
                    label: "أكثر من 30 يومًا",
                    accent: "nchic-kpi-rose",
                  },
                ].map((bucket) => (
                  <div
                    key={bucket.key}
                    className={`rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 ${bucket.accent}`}
                  >
                    <div className="text-slate-400 font-medium">
                      {bucket.label}
                    </div>
                    <div className="text-base font-extrabold text-slate-100 mt-1 tabular-nums">
                      {intelligence.settlementAging.buckets[bucket.key].count}{" "}
                      دفعة
                    </div>
                    <div className="text-xs font-mono font-semibold text-amber-400 mt-0.5 tabular-nums">
                      {Money.formatLyd(
                        intelligence.settlementAging.buckets[bucket.key].amount,
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="nchic-card rounded-2xl p-5 space-y-4">
            <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
              تقييم مقدمي الخدمات وحالات الاشتباه الوطنية
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="text-slate-400 border-b border-slate-800 bg-slate-950/60">
                  <tr>
                    <th className="py-2.5 px-3 font-semibold">مقدم الخدمة</th>
                    <th className="py-2.5 px-3 font-semibold">النظام</th>
                    <th className="py-2.5 px-3 font-semibold">المطالبات</th>
                    <th className="py-2.5 px-3 font-semibold">القبول %</th>
                    <th className="py-2.5 px-3 font-semibold">الرفض %</th>
                    <th className="py-2.5 px-3 font-semibold">اشتباه مفتوح</th>
                    <th className="py-2.5 px-3 font-semibold">مؤكد</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {intelligence.providerScorecards.map((p) => (
                    <tr key={p.providerId}>
                      <td className="py-2.5 px-3 font-semibold text-slate-100">
                        {p.nameAr}
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="inline-flex items-center rounded-lg border border-slate-700 bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-sky-400">
                          {p.hisVendor}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums">
                        {p.submittedCount}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-semibold text-emerald-400 tabular-nums">
                        {p.approvalRatePct}%
                      </td>
                      <td className="py-2.5 px-3 font-mono font-semibold text-rose-400 tabular-nums">
                        {p.rejectionRatePct}%
                      </td>
                      <td className="py-2.5 px-3 font-mono font-semibold text-amber-400 tabular-nums">
                        {p.openFraudAlerts}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-semibold text-rose-400 tabular-nums">
                        {p.confirmedFraudAlerts}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {intelligence.fraudSummary.recentAlerts.length > 0 && (
              <div className="space-y-2.5 pt-3 border-t border-slate-800">
                <div className="text-xs font-bold text-slate-200">
                  أحدث حالات الاشتباه والتحقيق
                </div>
                {intelligence.fraudSummary.recentAlerts.map((alert) => (
                  <div
                    key={alert.id}
                    className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs flex flex-wrap items-center justify-between gap-2.5"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="font-mono font-bold text-amber-400"
                        dir="ltr"
                      >
                        {alert.alertCode}
                      </span>
                      <span
                        className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-bold ${getSeverityBadge(alert.severity)}`}
                      >
                        {alert.severity}
                      </span>
                      <span className="text-slate-200">{alert.summaryAr}</span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="px-2.5 py-0.5 rounded-lg border border-slate-700 bg-slate-800 text-slate-200 font-semibold">
                        {alert.status}
                      </span>
                      <span className="text-rose-400 font-mono font-bold tabular-nums">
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
