import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AuthContext } from "./context/AuthContext";
import { PayerPortalPage } from "./pages/PayerPortalPage";
import { ProviderPortalPage } from "./pages/ProviderPortalPage";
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

  it.each([false, true])("confirms a matching net for a fee correction, subsequent=%s", async (subsequent) => {
    vi.mocked(clhApi.get).mockImplementation(async url => ({
      data: url === "/payer/claim-batches" ? [{
        correction: subsequent ? { correctionNumber: "previous", decision: "POST_CLOSING", deliveryStatus: "DELIVERED",
          history: [{ correctionNumber: "previous", decision: "POST_CLOSING", clearingFeeAmount: "1.798", netPayableAmount: "113.202" }] } : null,
        id: 91, batchNumber: "B-91", status: "SETTLED", claimCount: 0, claims: [],
        totalApprovedAmount: "115.000", totalClaimedAmount: "120.000",
        provider: { code: "H1", nameAr: "المستشفى" },
        settlement: { disbursementNumber: "D-91", bankTransferRef: "REF-91",
          grossApprovedAmount: "115.000", clearingFeeAmount: "1.800", netPayableAmount: "113.200" },
      }] : [],
    }));
    vi.mocked(clhApi.post).mockResolvedValue({ data: {} });
    render(<PayerPortalPage />);
    fireEvent.click(await screen.findByText("إصدار إشعار تصحيح المبالغ"));
    const submit = screen.getByText("إرسال التصحيح للمراجعة");
    const enter = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    enter("مرجع المستند", "E-91");
    enter("سبب التصحيح دون بيانات مرضى", "Revised bank advice");
    enter("الرسوم المصححة", "1.799");
    enter("صافي الإيداع من البنك", "113.200");
    expect(submit).toBeDisabled();
    enter("صافي الإيداع من البنك", "113.201");
    fireEvent.click(submit);
    expect(clhApi.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/أؤكد مطابقة المستند/));
    fireEvent.click(submit);
    await waitFor(() => expect(clhApi.post).toHaveBeenCalledWith(
      "/payer/claim-batches/91/settlement-corrections",
      expect.objectContaining({ ...(subsequent && { previousCorrectionNumber: "previous" }), clearingFeeAmount: "1.799", netPayableAmount: "113.201", evidenceRef: "E-91" }),
    ));
  });

  it("offers only unpaid appeals and keeps the same id after a lost response", async () => {
    const batch = (id: number, status: string) => ({
      id, batchNumber: "N-" + id, status, payer: { nameAr: "ضامن" },
      totalClaimedAmount: "150.000", totalApprovedAmount: "130.001", clearingFeeAmount: "2.250",
      claims: [{ id, externalClaimId: "CL-" + id, claimedAmount: "150.000", approvedAmount: "130.001", status: "PARTIALLY_APPROVED" }],
    });
    vi.mocked(clhApi.get).mockImplementation(async (url: string) => ({
      data: url === "/provider/claim-batches" ? [batch(1, "SETTLED"), batch(2, "ADJUDICATED")] : [],
    }));
    vi.mocked(clhApi.post).mockRejectedValueOnce(new Error("Lost response")).mockResolvedValue({data:{}});
    render(<ProviderPortalPage />);
    fireEvent.click(await screen.findByRole("button", {name:/دفعات المطالبات \(2\)/}));
    expect(screen.queryByRole("button",{name:/تقديم طعن \(CL-1\)/})).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:/تقديم طعن \(CL-2\)/}));
    const amount = screen.getByPlaceholderText("المبلغ المتنازع عليه (د.ل)");
    expect((amount as HTMLInputElement).value).toBe("19.999");
    fireEvent.change(screen.getByPlaceholderText(/المبررات الطبية والفواتير/), {target:{value:"مرفقات المراجعة الطبية"}});
    const submit = screen.getByRole("button", {name:"إرسال الطعن للجهة الضامنة"});
    fireEvent.change(amount,{target:{value:"20.000"}});
    fireEvent.click(submit);
    expect(clhApi.post).not.toHaveBeenCalled();
    fireEvent.change(amount,{target:{value:"19.999"}});
    fireEvent.click(submit);
    await screen.findByText("تعذر إرسال الطعن");
    fireEvent.click(submit);
    await waitFor(()=>expect(clhApi.post).toHaveBeenCalledTimes(2));
    expect(vi.mocked(clhApi.post).mock.calls[1]).toEqual(vi.mocked(clhApi.post).mock.calls[0]);
  });

  it.each(["100.000", "19.999"])("supports Payer settlement and appeal decision for %s LYD", async (amount) => {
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

    fireEvent.change(screen.getByLabelText(/مبلغ قبول الطعن APL-LY-301/), {target:{value:amount}});
    fireEvent.click(screen.getByRole("button", { name: "قبول الطعن" }));
    await waitFor(() =>
      expect(clhApi.post).toHaveBeenCalledWith(
        "/payer/appeals/301/decision",
        expect.objectContaining({
          decision: amount === "100.000" ? "APPROVED" : "PARTIALLY_APPROVED",
          approvedDeltaAmount: amount,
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

  it("supports Provider communications reply and event polling acknowledgment in NCHIC Phase 3", async () => {
    vi.mocked(clhApi.get).mockImplementation((url: string) => {
      if (url === "/provider/communications") {
        return Promise.resolve({
          data: [
            {
              id: 41,
              communicationNumber: "COM-LY-41",
              targetType: "CLAIM",
              category: "CLINICAL_CLARIFICATION",
              questionText: "يرجى تزويدنا بتفصيل الجرعة وتقرير المختبر",
              responseText: null,
              status: "OPEN",
              payer: { code: "LY-PHIF", nameAr: "صندوق التأمين الصحي العام" },
              claimEnvelope: { claimNumber: "CLM-41", externalClaimId: "EXT-CLM-41" },
            },
          ],
        } as any);
      }
      if (url.startsWith("/provider/events/poll")) {
        return Promise.resolve({
          data: {
            count: 1,
            events: [
              {
                deliveryId: "deliv-poll-001-uuid",
                eventType: "COMMUNICATION_REQUESTED",
                entityType: "ClinicalCommunication",
                entityId: 41,
                deliveryMode: "POLL_ONLY",
                status: "AWAITING_POLL",
                payloadSha256: "a".repeat(64),
                createdAt: new Date().toISOString(),
                payload: {},
              },
            ],
          },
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
            id: 1,
            username: "ext_biller",
            fullName: "موظف مطالبات مستشفى خارجي",
            actorType: "PROVIDER",
            role: "PROVIDER_BILLER",
            providerOrgId: 2,
          },
        }}
      >
        <PortalRouter />
      </AuthContext.Provider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /الاستيضاحات والمرفقات/i }));
    expect(await screen.findByText(/COM-LY-41/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/رد الاستيضاح COM-LY-41/), {
      target: { value: "تم إرفاق تقرير المختبر الكامل" },
    });
    fireEvent.click(screen.getByRole("button", { name: "إرسال الرد الطبي" }));

    await waitFor(() =>
      expect(clhApi.post).toHaveBeenCalledWith(
        "/provider/communications/41/respond",
        expect.objectContaining({
          responseText: "تم إرفاق تقرير المختبر الكامل",
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: /صندوق الأحداث/i }));
    fireEvent.click(await screen.findByRole("button", { name: /تأكيد الاستلام/i }));
    await waitFor(() =>
      expect(clhApi.post).toHaveBeenCalledWith(
        "/provider/events/deliv-poll-001-uuid/ack",
        {},
      ),
    );
  });

  it("supports Operator Billing invoice generation and payment collection", async () => {
    vi.mocked(clhApi.get).mockImplementation((url: string) => {
      if (url === "/operator/dashboard") {
        return Promise.resolve({
          data: {
            counts: {
              providers: 1,
              payers: 1,
              activeContracts: 1,
              activePolicies: 1,
              integrationClients: 1,
              users: 2,
              preAuthCases: 1,
              claimBatches: 1,
            },
            auditIntegrity: { valid: true, checkedEntries: 5 },
          },
        } as any);
      }
      if (url === "/operator/payers") {
        return Promise.resolve({
          data: [
            {
              id: 10,
              code: "LY-PHIF",
              nameAr: "صندوق التأمين الصحي العام",
              nameEn: "PHIF",
              payerType: "PUBLIC_FUND",
              licenseNumber: "LISA-01",
              webhookUrl: null,
              mtlsSubjectDn: null,
              isActive: true,
            },
          ],
        } as any);
      }
      if (url === "/operator/billing/invoices") {
        return Promise.resolve({
          data: {
            summary: {
              invoiceCount: 1,
              totalBilled: "6150.000",
              totalCollected: "0.000",
              totalOutstanding: "6150.000",
            },
            items: [
              {
                id: 501,
                invoiceNumber: "NCHIC-INV-202612-001",
                billToActorType: "PAYER",
                periodStart: "2026-12-01T00:00:00.000Z",
                periodEnd: "2026-12-31T23:59:59.000Z",
                subscriptionFee: "6000.000",
                clearingFeeTotal: "150.000",
                batchCount: 2,
                claimCount: 10,
                totalDue: "6150.000",
                paidAmount: "0.000",
                balanceAmount: "6150.000",
                status: "ISSUED",
                payer: { id: 10, code: "LY-PHIF", nameAr: "صندوق التأمين الصحي العام" },
              },
            ],
          },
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

    fireEvent.click(await screen.findByRole("button", { name: /فوترة المشغّل/i }));
    expect(await screen.findByText(/NCHIC-INV-202612-001/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "إصدار فاتورة المشغّل" }));
    await waitFor(() =>
      expect(clhApi.post).toHaveBeenCalledWith(
        "/operator/billing/invoices/generate",
        expect.objectContaining({
          billToActorType: "PAYER",
          payerOrgId: 10,
          subscriptionFee: "6000.000",
        }),
      ),
    );

    fireEvent.change(screen.getByLabelText(/مرجع السداد NCHIC-INV-202612-001/), {
      target: { value: "BANK-SUB-2026-99" },
    });
    fireEvent.click(screen.getByRole("button", { name: "تسجيل التحصيل" }));

    await waitFor(() =>
      expect(clhApi.post).toHaveBeenCalledWith(
        "/operator/billing/invoices/501/payments",
        expect.objectContaining({
          amount: "6150.000",
          paymentChannel: "BANK_TRANSFER",
          paymentReference: "BANK-SUB-2026-99",
        }),
      ),
    );
  });

  it("records an approved supplemental transfer separately from the settled batch", async () => {
    vi.mocked(clhApi.get).mockImplementation(async (url: string) => ({
      data: url === "/payer/appeals" ? [{
        id: 74, appealNumber: "APL-74", status: "APPROVED", approvedDeltaAmount: "5.001",
        originalDisbursementNumber: "STL-74", disputedAmount: "5.001",
        provider: { nameAr: "مصحة" }, claimEnvelope: { externalClaimId: "C-74" },
      }] : [],
    }));
    vi.mocked(clhApi.post).mockResolvedValue({ data: {} });
    render(<PayerPortalPage />);
    fireEvent.change(await screen.findByLabelText("مرجع الحوالة التكميلية"), { target: { value: "SUP-BANK-74" } });
    fireEvent.change(screen.getByLabelText("تاريخ الحوالة التكميلية"), { target: { value: "2026-12-12" } });
    fireEvent.click(screen.getByLabelText("تحققت من تنفيذ التحويل البنكي"));
    fireEvent.click(screen.getByRole("button", { name: "تسجيل حوالة الطعن" }));
    await waitFor(() => expect(clhApi.post).toHaveBeenCalledWith("/payer/appeals/74/settle",
      { bankTransferRef: "SUP-BANK-74", valueDate: "2026-12-12" }));
  });

  it("validates service ceilings and submits an exact partial preauthorization", async () => {
    vi.mocked(clhApi.get).mockImplementation((url: string) => Promise.resolve({
      data: url === "/payer/pre-auths" ? [{
        id: 72, caseNumber: "PA-MULTI", status: "PENDING", requestedAmount: "7.016",
        policy: { annualLimit: "50.000" },
        serviceLines: [
          { sequence: 1, serviceCode: "A1", requestedAmount: "2.015" },
          { sequence: 2, serviceCode: "B1", requestedAmount: "5.001" },
        ],
      }] : [],
    } as any));
    vi.mocked(clhApi.post).mockResolvedValue({ data: {} } as any);
    render(
      <AuthContext.Provider value={{ loading: false, login: vi.fn(), logout: vi.fn(),
        user: { id: 2, username: "review", fullName: "Reviewer", actorType: "PAYER", role: "PAYER_REVIEWER", payerOrgId: 1 },
      }}>
        <PortalRouter />
      </AuthContext.Provider>,
    );
    const first = await screen.findByLabelText("المعتمد للخدمة A1");
    const accept = screen.getByRole("button", { name: "اعتماد البنود" });
    fireEvent.change(first, { target: { value: "2.016" } });
    expect(accept.hasAttribute("disabled")).toBe(true);
    fireEvent.change(first, { target: { value: "0" } });
    fireEvent.click(accept);
    await waitFor(() => expect(clhApi.post).toHaveBeenCalledWith("/payer/pre-auths/72/decision",
      expect.objectContaining({
        decision: "PARTIALLY_APPROVED", approvedAmount: "5.001",
        serviceDecisions: [{ sequence: 1, approvedAmount: "0.000" }, { sequence: 2, approvedAmount: "5.001" }],
      })));
  });

  it("supports Payer requesting clinical clarification and closing communication", async () => {
    vi.mocked(clhApi.get).mockImplementation((url: string) => {
      if (url === "/payer/pre-auths") {
        return Promise.resolve({
          data: [
            {
              id: 71,
              caseNumber: "PA-LY-71",
              serviceCode: "CT-CHEST",
              serviceDescription: "أشعة مقطعية للصدر",
              icd10Code: "J18.9",
              clinicalJustification: "اشتباه التهاب رئوي",
              requestedAmount: "200.000",
              approvedAmount: null,
              status: "PENDING",
              provider: {
                code: "EXT-HOSP-02",
                nameAr: "مصحة الشفاء",
                hisVendor: "EXTERNAL_HIS",
              },
              policy: {
                beneficiaryName: "علي سالم",
                policyNumber: "POL-71",
                annualLimit: "5000.000",
              },
            },
          ],
        } as any);
      }
      if (url === "/payer/communications") {
        return Promise.resolve({
          data: [
            {
              id: 72,
              communicationNumber: "COM-LY-72",
              targetType: "PRE_AUTH",
              category: "MISSING_ATTACHMENT",
              questionText: "يرجى إرفاق صورة الأشعة السابقة",
              responseText: "تم الإرفاق",
              status: "RESPONDED",
              provider: {
                code: "EXT-HOSP-02",
                nameAr: "مصحة الشفاء",
                hisVendor: "EXTERNAL_HIS",
              },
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
            username: "phif_reviewer",
            fullName: "مراجع PHIF",
            actorType: "PAYER",
            role: "PAYER_REVIEWER",
            payerOrgId: 1,
          },
        }}
      >
        <PortalRouter />
      </AuthContext.Provider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "طلب استيضاح" }));
    fireEvent.change(
      await screen.findByPlaceholderText(/نص السؤال أو المستند المطلوب/),
      { target: { value: "يرجى تزويدنا بتقرير الأشعة المعتمد" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "إرسال الاستيضاح للمستشفى" }));

    await waitFor(() =>
      expect(clhApi.post).toHaveBeenCalledWith(
        "/payer/communications",
        expect.objectContaining({
          targetType: "PRE_AUTH",
          preAuthCaseId: 71,
          questionText: "يرجى تزويدنا بتقرير الأشعة المعتمد",
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "إغلاق الاستيضاح" }));
    await waitFor(() =>
      expect(clhApi.post).toHaveBeenCalledWith("/payer/communications/72/close", {}),
    );
  });
});
