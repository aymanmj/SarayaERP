import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { clhApi } from "../api/client";
import { RegulatorPortalPage } from "./RegulatorPortalPage";

vi.mock("../api/client", () => ({
  clhApi: {
    get: vi.fn(),
  },
}));

describe("RegulatorPortalPage (Phase 30 National Intelligence)", () => {
  it("renders regulator overview alongside quality KPIs, denial analytics, settlement aging, and fraud alerts", async () => {
    vi.mocked(clhApi.get).mockImplementation((url: string) => {
      if (url === "/regulator/overview") {
        return Promise.resolve({
          data: {
            generatedAt: "2026-12-27T18:00:00Z",
            networkCounts: {
              providers: 2,
              payers: 1,
              activeContracts: 2,
              preAuthCases: 4,
              claimBatches: 3,
            },
            financialTotals: {
              preAuthRequestedAmount: "1000.000",
              preAuthApprovedAmount: "900.000",
              claimsTotalSubmittedAmount: "5000.000",
              claimsTotalApprovedAmount: "4200.000",
              claimsTotalRejectedAmount: "800.000",
              clearingFeesAccruedAmount: "50.000",
            },
            slaMetrics: {
              decidedPreAuthCount: 4,
              avgPreAuthTurnaroundMinutes: 15,
            },
            auditIntegrity: { valid: true, checkedEntries: 25 },
            payerPerformance: [],
          },
        });
      }
      if (url === "/intelligence/dashboard") {
        return Promise.resolve({
          data: {
            generatedAt: "2026-12-27T18:00:00Z",
            qualityMetrics: {
              firstPassApprovalRatePct: 84,
              rejectionRatePct: 16,
              appealOverturnRatePct: 25,
              avgPreAuthTurnaroundMinutes: 15,
              settlementSlaCompliancePct: 92,
            },
            denialAnalytics: [
              {
                denialCode: "DENY-NO-PREAUTH",
                count: 2,
                rejectedAmount: "800.000",
                sharePct: 100,
              },
            ],
            providerScorecards: [
              {
                providerId: 1,
                code: "HOSP-01",
                nameAr: "مستشفى السرايا",
                hisVendor: "SARAYA_ERP",
                submittedCount: 10,
                approvedCount: 8,
                rejectedCount: 2,
                approvalRatePct: 80,
                rejectionRatePct: 20,
                submittedAmount: "5000.000",
                openFraudAlerts: 1,
                confirmedFraudAlerts: 0,
              },
            ],
            settlementAging: {
              slaDays: 14,
              totalUnsettledCount: 1,
              totalUnsettledAmount: "1200.000",
              buckets: {
                "0_7_DAYS": { count: 1, amount: "1200.000" },
                "8_14_DAYS": { count: 0, amount: "0.000" },
                "15_30_DAYS": { count: 0, amount: "0.000" },
                OVER_30_DAYS: { count: 0, amount: "0.000" },
              },
            },
            fraudSummary: {
              totalAlerts: 1,
              byStatus: { OPEN: 1 },
              totalAmountAtRisk: "6200.000",
              confirmedFraudAmount: "0.000",
              recentAlerts: [
                {
                  id: 1,
                  alertCode: "FRD-2026-AB12",
                  ruleType: "DUPLICATE_CLAIM",
                  severity: "CRITICAL",
                  status: "OPEN",
                  riskScore: 90,
                  amountAtRisk: "6200.000",
                  summaryAr: "اشتباه مطالبة مكررة",
                  providerNameAr: "مستشفى السرايا",
                  payerNameAr: "PHIF",
                },
              ],
            },
          },
        });
      }
      return Promise.reject(new Error(`Unexpected URL ${url}`));
    });

    render(<RegulatorPortalPage />);

    await waitFor(() => {
      expect(screen.getByText("84%")).toBeInTheDocument();
      expect(screen.getByText("92%")).toBeInTheDocument();
      expect(screen.getByText("DENY-NO-PREAUTH")).toBeInTheDocument();
      expect(screen.getByText("FRD-2026-AB12")).toBeInTheDocument();
      expect(screen.getByText("مستشفى السرايا")).toBeInTheDocument();
    });
  });
});
