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
});
