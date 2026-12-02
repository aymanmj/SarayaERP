import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AuthContext } from "./context/AuthContext";
import { PortalRouter } from "./App";
import { clhApi } from "./api/client";

vi.mock("./api/client", () => ({
  clhApi: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

describe("Clearinghouse Isolated Actor Portals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("mounts ONLY the Payer/PHIF portal when logged in as PAYER and excludes Provider/Regulator/Operator views", async () => {
    vi.mocked(clhApi.get).mockResolvedValue({ data: [] } as any);

    render(
      <AuthContext.Provider
        value={{
          loading: false,
          login: vi.fn(),
          logout: vi.fn(),
          user: {
            id: 2,
            username: "phif_reviewer",
            fullName: "مراجع صندوق التأمين الصحي العام",
            actorType: "PAYER",
            role: "PAYER_REVIEWER",
            payerOrgId: 1,
          },
        }}
      >
        <PortalRouter />
      </AuthContext.Provider>,
    );

    expect(
      await screen.findByText(/بوابة مراجعة الجهة الضامنة/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/بوابة مقدم الخدمة الصحية/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/هيئة الإشراف على التأمين \(LISA\)/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/مشغّل غرفة المقاصة الوطنية/i)).not.toBeInTheDocument();
  });

  it("mounts ONLY the read-only LISA Supervisory portal when logged in as REGULATOR", async () => {
    vi.mocked(clhApi.get).mockResolvedValue({
      data: {
        generatedAt: new Date().toISOString(),
        networkCounts: {
          providers: 2,
          payers: 3,
          activeContracts: 4,
          preAuthCases: 5,
          claimBatches: 2,
        },
        financialTotals: {
          preAuthRequestedAmount: "500.000",
          preAuthApprovedAmount: "300.000",
          claimsTotalSubmittedAmount: "400.000",
          claimsTotalApprovedAmount: "350.000",
          claimsTotalRejectedAmount: "50.000",
          clearingFeesAccruedAmount: "6.000",
        },
        slaMetrics: { decidedPreAuthCount: 4, avgPreAuthTurnaroundMinutes: 3.5 },
        auditIntegrity: { valid: true, checkedEntries: 12 },
        payerPerformance: [],
      },
    } as any);

    render(
      <AuthContext.Provider
        value={{
          loading: false,
          login: vi.fn(),
          logout: vi.fn(),
          user: {
            id: 5,
            username: "lisa_regulator",
            fullName: "مفتش هيئة الإشراف على التأمين",
            actorType: "REGULATOR",
            role: "REGULATOR_AUDITOR",
          },
        }}
      >
        <PortalRouter />
      </AuthContext.Provider>,
    );

    expect(
      await screen.findByText(/بوابة هيئة الإشراف على التأمين \(LISA\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/للقراءة فقط \(Read-Only\)/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/إرسال الطلب إلى المقاصة/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/تشغيل الإرسال الآن/i)).not.toBeInTheDocument();
  });

  it("mounts ONLY the Provider portal when logged in as PROVIDER", async () => {
    vi.mocked(clhApi.get).mockResolvedValue({ data: [] } as any);

    render(
      <AuthContext.Provider
        value={{
          loading: false,
          login: vi.fn(),
          logout: vi.fn(),
          user: {
            id: 1,
            username: "provider_admin",
            fullName: "مسؤول مطالبات السرايا",
            actorType: "PROVIDER",
            role: "PROVIDER_ADMIN",
            providerOrgId: 1,
          },
        }}
      >
        <PortalRouter />
      </AuthContext.Provider>,
    );

    expect(
      await screen.findByText(/بوابة مقدم الخدمة الصحية/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/بوابة مراجعة الجهة الضامنة/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/هيئة الإشراف على التأمين/i)).not.toBeInTheDocument();
  });

  it("mounts interactive Operator Command Center tabs when logged in as CLEARINGHOUSE_OPERATOR", async () => {
    vi.mocked(clhApi.get).mockImplementation((url: string) => {
      if (url === "/operator/dashboard") {
        return Promise.resolve({
          data: {
            counts: {
              providers: 2,
              payers: 3,
              activeContracts: 4,
              activePolicies: 1,
              integrationClients: 1,
              users: 5,
              preAuthCases: 0,
              claimBatches: 0,
            },
            auditIntegrity: { valid: true, checkedEntries: 5 },
          },
        } as any);
      }
      return Promise.resolve({ data: [] } as any);
    });

    render(
      <AuthContext.Provider
        value={{
          loading: false,
          login: vi.fn(),
          logout: vi.fn(),
          user: {
            id: 4,
            username: "clh_operator",
            fullName: "مدير تشغيل المقاصة",
            actorType: "CLEARINGHOUSE_OPERATOR",
            role: "OPERATOR_ADMIN",
          },
        }}
      >
        <PortalRouter />
      </AuthContext.Provider>,
    );

    expect(
      await screen.findByText(/مركز قيادة مشغّل المنصة الوطنية للتأمين الصحي/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/النظرة العامة وخريطة الربط/i)).toBeInTheDocument();
    expect(screen.getByText(/مفاتيح الربط والحسابات/i)).toBeInTheDocument();
  });

  it("supports per-claim review saving without finalizing the entire Payer batch", async () => {
    vi.mocked(clhApi.get).mockImplementation((url: string) => {
      if (url === "/payer/claim-batches") {
        return Promise.resolve({
          data: [
            {
              id: 77,
              batchNumber: "CLH-BTH-77",
              status: "ROUTED_TO_PAYER",
              claimCount: 2,
              totalClaimedAmount: "150.000",
              totalApprovedAmount: "0.000",
              provider: {
                code: "HOSP-SARAYA-01",
                nameAr: "مستشفى السرايا",
                hisVendor: "SARAYA_ERP",
              },
              claims: [
                {
                  id: 1001,
                  claimNumber: "CLM-1",
                  externalClaimId: "EXT-CLM-1",
                  claimedAmount: "100.000",
                  approvedAmount: null,
                  status: "VALIDATED",
                  icd10Code: "E11.9",
                },
                {
                  id: 1002,
                  claimNumber: "CLM-2",
                  externalClaimId: "EXT-CLM-2",
                  claimedAmount: "50.000",
                  approvedAmount: null,
                  status: "VALIDATED",
                  icd10Code: "J06.9",
                },
              ],
            },
          ],
        } as any);
      }
      return Promise.resolve({ data: [] } as any);
    });
    vi.mocked(clhApi.post).mockResolvedValue({ data: {} } as any);

    render(
      <AuthContext.Provider
        value={{
          loading: false,
          login: vi.fn(),
          logout: vi.fn(),
          user: {
            id: 2,
            username: "libya_reviewer",
            fullName: "مراجع شركة ليبيا للتأمين",
            actorType: "PAYER",
            role: "PAYER_REVIEWER",
            payerOrgId: 2,
          },
        }}
      >
        <PortalRouter />
      </AuthContext.Provider>,
    );

    expect(await screen.findByText(/EXT-CLM-1/)).toBeInTheDocument();
    expect(screen.getByText(/محسوم: 0 \/ 2/)).toBeInTheDocument();

    const saveButtons = screen.getAllByRole("button", { name: "حفظ القرار" });
    fireEvent.click(saveButtons[0]);

    await waitFor(() =>
      expect(clhApi.post).toHaveBeenCalledWith(
        "/payer/claim-batches/77/claims/1001/review",
        expect.objectContaining({
          status: "APPROVED",
          approvedAmount: "100.000",
        }),
      ),
    );
  });

  it("supports Payer bank settlement dispatch and appeal decision in NCHIC Phase 2", async () => {
    vi.mocked(clhApi.get).mockImplementation((url: string) => {
      if (url === "/payer/claim-batches") {
        return Promise.resolve({
          data: [
            {
              id: 88,
              batchNumber: "CLH-BTH-88",
              status: "ADJUDICATED",
              claimCount: 1,
              totalClaimedAmount: "500.000",
              totalApprovedAmount: "500.000",
              clearingFeeAmount: "7.500",
              provider: {
                code: "HOSP-SARAYA-01",
                nameAr: "مستشفى السرايا",
                hisVendor: "SARAYA_ERP",
              },
              claims: [
                {
                  id: 2001,
                  claimNumber: "CLM-88",
                  externalClaimId: "EXT-CLM-88",
                  claimedAmount: "500.000",
                  approvedAmount: "500.000",
                  status: "APPROVED",
                  icd10Code: "I10",
                },
              ],
            },
          ],
        } as any);
      }
      if (url === "/payer/appeals") {
        return Promise.resolve({
          data: [
            {
              id: 301,
              appealNumber: "APL-LY-301",
              externalAppealId: "EXT-APL-301",
              disputedAmount: "100.000",
              approvedDeltaAmount: null,
              justification: "مستند إضافي للأشعة",
              decisionReason: null,
              status: "SUBMITTED",
              provider: { code: "HOSP-SARAYA-01", nameAr: "مستشفى السرايا", hisVendor: "SARAYA_ERP" },
              policy: { beneficiaryName: "خالد", policyNumber: "POL-1", annualLimit: "10000.000" },
              claimEnvelope: {
                claimNumber: "CLM-87",
                externalClaimId: "EXT-CLM-87",
                claimedAmount: "300.000",
                approvedAmount: "200.000",
                status: "PARTIALLY_APPROVED",
              },
              batch: { batchNumber: "CLH-BTH-87" },
            },
          ],
        } as any);
      }
      return Promise.resolve({ data: [] } as any);
    });
    vi.mocked(clhApi.post).mockResolvedValue({ data: {} } as any);

    render(
      <AuthContext.Provider
        value={{
          loading: false,
          login: vi.fn(),
          logout: vi.fn(),
          user: {
            id: 2,
            username: "libya_reviewer",
            fullName: "مراجع شركة ليبيا",
            actorType: "PAYER",
            role: "PAYER_REVIEWER",
            payerOrgId: 2,
          },
        }}
      >
        <PortalRouter />
      </AuthContext.Provider>,
    );

    expect(await screen.findByText(/CLH-BTH-88/)).toBeInTheDocument();
    expect(screen.getByText(/APL-LY-301/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/مرجع الحوالة البنكية CLH-BTH-88/), {
      target: { value: "RTGS-2026-8801" },
    });
    fireEvent.click(screen.getByRole("button", { name: "تنفيذ التسوية البنكية" }));

    await waitFor(() =>
      expect(clhApi.post).toHaveBeenCalledWith(
        "/payer/claim-batches/88/settle",
        expect.objectContaining({
          bankTransferRef: "RTGS-2026-8801",
          paymentChannel: "BANK_TRANSFER",
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "قبول الطعن" }));
    await waitFor(() =>
      expect(clhApi.post).toHaveBeenCalledWith(
        "/payer/appeals/301/decision",
        expect.objectContaining({
          decision: "APPROVED",
          approvedDeltaAmount: "100.000",
        }),
      ),
    );
  });

  it("renders Regulator Phase 2 financial settlement, appeals, and reservation KPIs", async () => {
    vi.mocked(clhApi.get).mockResolvedValue({
      data: {
        generatedAt: new Date().toISOString(),
        networkCounts: {
          providers: 2,
          payers: 3,
          activeContracts: 4,
          preAuthCases: 5,
          claimBatches: 2,
        },
        financialTotals: {
          preAuthRequestedAmount: "500.000",
          preAuthApprovedAmount: "300.000",
          claimsTotalSubmittedAmount: "400.000",
          claimsTotalApprovedAmount: "350.000",
          claimsTotalRejectedAmount: "50.000",
          clearingFeesAccruedAmount: "6.000",
          claimsTotalSettledAmount: "350.000",
          claimsTotalNetDisbursedAmount: "344.000",
        },
        slaMetrics: { decidedPreAuthCount: 4, avgPreAuthTurnaroundMinutes: 3.5 },
        appealsMetrics: {
          total: 3,
          pending: 1,
          approved: 2,
          partiallyApproved: 0,
          rejected: 0,
          totalDisputedAmount: "120.000",
          totalApprovedDeltaAmount: "90.000",
        },
        reservationMetrics: {
          activeCount: 2,
          activeAmount: "200.000",
          expiredCount: 1,
          consumedCount: 4,
        },
        auditIntegrity: { valid: true, checkedEntries: 20 },
        payerPerformance: [],
      },
    } as any);

    render(
      <AuthContext.Provider
        value={{
          loading: false,
          login: vi.fn(),
          logout: vi.fn(),
          user: {
            id: 5,
            username: "lisa_regulator",
            fullName: "مفتش LISA",
            actorType: "REGULATOR",
            role: "REGULATOR_AUDITOR",
          },
        }}
      >
        <PortalRouter />
      </AuthContext.Provider>,
    );

    expect(
      await screen.findByText(/إجمالي التسويات البنكية المعتمدة/i),
    ).toBeInTheDocument();
    expect(screen.getByText("3 / 1")).toBeInTheDocument();
    expect(screen.getByText("2 / 1")).toBeInTheDocument();
  });
});
