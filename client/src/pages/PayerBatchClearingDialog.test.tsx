import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiClient } from "../api/apiClient";
import { PayerBatchClearingDialog } from "./PayerBatchClearingDialog";

vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: 77 }, hasPermission: () => true }),
}));

vi.mock("../api/apiClient", () => ({
  apiClient: { get: vi.fn(), post: vi.fn() },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { dir: () => "rtl" },
    t: (key: string, fallback?: unknown) =>
      typeof fallback === "string" ? fallback : key,
  }),
}));

let restoreDialog: () => void;

beforeEach(() => {
  const previous = Object.getOwnPropertyDescriptor(
    HTMLDialogElement.prototype,
    "showModal",
  );
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
  });
  restoreDialog = () => {
    if (previous) {
      Object.defineProperty(
        HTMLDialogElement.prototype,
        "showModal",
        previous,
      );
    } else {
      Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    }
  };
});

afterEach(() => {
  restoreDialog();
  vi.clearAllMocks();
});

it("selects only same-account credits and submits an exact supplemental total", async () => {
  const line = { direction: "CREDIT", bankAccountId: 8, bankName: "Bank", status: "UNMATCHED" };
  vi.mocked(apiClient.get).mockImplementation(async path => ({
    data: path === "/rcm/claims/bank-statements" ? [
      { ...line, id: 10, bankReference: "SUP-10", amount: "29.999" },
      { ...line, id: 11, bankReference: "SUP-11", amount: "20.001" },
      { ...line, id: 12, bankReference: "SUP-12", amount: "20.001", bankAccountId: 9 },
    ] : [],
  }));
  vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
  render(<PayerBatchClearingDialog providers={[]} onClose={vi.fn()} onChange={vi.fn()} />);
  fireEvent.click(screen.getByText("insuranceClaims.clearinghouse.bankStatementToggle"));
  const target = (await screen.findAllByRole("spinbutton", { name: /bankTargetLabel/ }))[0];
  const form = within(target.closest("form")!);
  fireEvent.change(target, { target: { value: "17" } });
  fireEvent.click(form.getByText(/extraCredits/));
  fireEvent.click(await form.findByRole("checkbox", { name: /SUP-11/ }));
  expect(form.queryByRole("checkbox", { name: /SUP-12/ })).toBeNull();
  expect(form.getByText(/50\.000/)).toBeTruthy();
  fireEvent.click(form.getByLabelText(/bankReconcileConfirmed/));
  fireEvent.click(form.getByText(/reconcileBankBtn/));
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith("/rcm/claims/bank-statements/10/reconcile", {
    targetType: "ERA", targetId: 17, requestId: expect.any(String), additionalLineIds: [11], confirmed: true,
  }));
});

it("posts a full debit only for distinct receipts of one insurer", async () => {
  const row = { providerName: "A", providerId: 7, reason: "Refund evidence" };
  vi.mocked(apiClient.get).mockImplementation(async (path) => ({
    data: path === "/rcm/claims/bank-statements" ? [{
      id: 83, bankName: "Bank A", bankReference: "REF-83", direction: "DEBIT", amount: "20.000", status: "UNMATCHED",
    }] : path === "/insurance/refund-debits/83/candidates" ? [
      { ...row, id: 1, receiptId: 10, claimNumber: "CL-1", amount: "12.125" },
      { ...row, id: 2, receiptId: 11, claimNumber: "CL-2", amount: "7.875" },
      { ...row, id: 3, receiptId: 10, claimNumber: "CL-3", amount: "7.875" },
      { ...row, id: 4, receiptId: 13, claimNumber: "CL-4", amount: "7.875", providerId: 8 },
    ] : [],
  }));
  vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
  render(<PayerBatchClearingDialog providers={[]} onClose={vi.fn()} onChange={vi.fn()} />);
  fireEvent.click(screen.getByText("insuranceClaims.clearinghouse.bankStatementToggle"));
  fireEvent.click(await screen.findByText("insuranceClaims.refund.distribute"));
  fireEvent.click(await screen.findByRole("checkbox", { name: /CL-1/ }));
  expect(screen.getByRole("checkbox", { name: /CL-3/ })).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: /CL-4/ })).toBeDisabled();
  const submit = screen.getByText("insuranceClaims.refund.postSplit");
  expect(submit).toBeDisabled();
  expect(screen.getByText("7.875 LYD")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: /CL-2/ }));
  expect(screen.getByText("0.000 LYD")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("insuranceClaims.refund.reviewNote"), { target: { value: "Checked evidence" } });
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByLabelText("insuranceClaims.refund.confirmSplit"));
  fireEvent.click(submit);
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith("/insurance/refund-debits/83/allocate", {
    requestId: expect.any(String), refundIds: [1, 2], note: "Checked evidence", confirmed: true,
  }));
});

it("requires a registered account and submits its ID with the exact amount", async () => {
  vi.mocked(apiClient.get).mockImplementation(async (path) => ({
    data: path === "/rcm/claims/clearing-bank-accounts"
      ? [{ id: 61, bankName: "Bank A", accountNumber: "••••2026", ledgerCode: "101100" }]
      : [],
  }));
  vi.mocked(apiClient.post).mockResolvedValue({ data: [] });
  render(<PayerBatchClearingDialog providers={[]} onClose={vi.fn()} onChange={vi.fn()} />);
  fireEvent.click(screen.getByText("insuranceClaims.clearinghouse.bankStatementToggle"));
  const account = (await screen.findByRole("option", { name: /Bank A.*2026.*101100/ })).parentElement!;
  fireEvent.change(screen.getByLabelText("insuranceClaims.era.bankReference"), { target: { value: "BANK-0123" } });
  fireEvent.change(screen.getByLabelText("insuranceClaims.clearinghouse.bankAmountLabel"), { target: { value: "138.875" } });
  const submit = screen.getByText("insuranceClaims.clearinghouse.importBankBtn");
  expect(submit).toBeDisabled();
  fireEvent.change(account, { target: { value: "61" } });
  fireEvent.click(submit);
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith("/rcm/claims/bank-statements/import", {
    bankAccountId: 61, requestId: expect.any(String),
    lines: [{ bankReference: "BANK-0123", amount: "138.875", direction: "CREDIT" }],
  }));
});

it("blocks statement import when no eligible bank is registered", async () => {
  vi.mocked(apiClient.get).mockResolvedValue({ data: [] });
  render(<PayerBatchClearingDialog providers={[]} onClose={vi.fn()} onChange={vi.fn()} />);
  fireEvent.click(screen.getByText("insuranceClaims.clearinghouse.bankStatementToggle"));
  await screen.findByText("insuranceClaims.clearinghouse.noBanks");
  expect(screen.getByText("insuranceClaims.clearinghouse.importBankBtn")).toBeDisabled();
});

it("directs withheld fees to bank reconciliation and hides separate payment", async () => {
  vi.mocked(apiClient.get).mockImplementation(async (path) => ({
    data: path === "/rcm/claims/batches" ? [{
      id: 44, batchNumber: "BTH-044", status: "CLOSED", totalClaims: 1,
      totalAmount: "140.000", claims: [],
      nationalSettlement: {
        status: "LINKED", bankReference: "BANK-044",
        grossAmount: "140.000", feeAmount: "1.125", netAmount: "138.875",
      },
      gatewayFeeEntry: { id: 1, status: "ACCRUED", totalFeeAmount: "1.125", b2bInvoiceNumber: "FEE-044" },
    }] : [],
  }));
  render(<PayerBatchClearingDialog providers={[]} onClose={vi.fn()} onChange={vi.fn()} />);
  await screen.findByText("insuranceClaims.clearinghouse.transferFeeReview");
  expect(screen.getByText("FEE-044")).toBeTruthy();
  expect(screen.queryByText("insuranceClaims.clearinghouse.settleFeeBtn")).toBeNull();
});

it.each([false, true])("binds the one-mill adjustment to the reviewed notice, closed=%s", async (closed) => {
  vi.mocked(apiClient.get).mockImplementation(async path => ({
    data: path === "/rcm/claims/batches" ? [{
      id: 45, batchNumber: "BTH-045", status: "CLOSED", totalClaims: 1, totalAmount: "100", claims: [],
      eraTransaction: { id: 99, status: closed ? "RECONCILED" : "PROCESSING", totalPaid: "100", bankReference: "BANK-045" },
      gatewayFeeEntry: closed ? {id: 20, status: "SETTLED", totalFeeAmount: "0.125"} : undefined,
      nationalSettlement: {
        status: "DISCREPANCY", bankReference: "BANK-045", grossAmount: "100", feeAmount: "0.125", netAmount: "99.875",
        reviews: [{id: 4, action: "ESCALATE", actorId: 12, correctionId: 9, note: "Evidence checked"}],
        corrections: [{revision: 1, id: 9, correctionNumber: "C-09", reason: "Corrected fee", evidenceRef: "E-045",
          originalGross: "100", originalFee: "0.125", originalNet: "99.875",
          grossAmount: "100", feeAmount: "0.124", netAmount: "99.876"}],
      },
    }] : [],
  }));
  render(<PayerBatchClearingDialog providers={[]} onClose={vi.fn()} onChange={vi.fn()} />);
  expect(await screen.findByText("+0.001")).toBeTruthy();
  expect(screen.getByText("-0.001")).toBeTruthy();
  expect(screen.queryByText("insuranceClaims.clearinghouse.review_LINK_REFERENCE")).toBeNull();
  fireEvent.change(screen.getByLabelText("insuranceClaims.clearinghouse.reviewNote"), {target:{value:"Checked evidence 045"}});
  fireEvent.click(screen.getByLabelText(closed ? "insuranceClaims.clearinghouse.closedConfirm" : "insuranceClaims.clearinghouse.correctionConfirm"));
  vi.mocked(apiClient.post).mockResolvedValue({data:{}});
  const action = closed ? "POST_CLOSING" : "APPLY_CORRECTION";
  fireEvent.click(screen.getByText("insuranceClaims.clearinghouse.review_" + action));
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith("/rcm/claims/batches/45/settlement-review" + (closed ? "/closed" : ""),
    expect.objectContaining({action,previousId:4,correctionId:9})));
});

it("only requeues the exhausted result with the observed version", async () => {
  const nextAttemptAt = "2026-12-12T01:00:00.000Z";
  vi.mocked(apiClient.get).mockImplementation(async path => ({
    data: path === "/rcm/claims/batches" ? [{
      id: 54, batchNumber: "BTH-054", status: "CLOSED", totalClaims: 1, totalAmount: "140", claims: [],
      nationalSettlement: {
        status: "LINKED", bankReference: "BANK-054", grossAmount: "140", feeAmount: "1.125", netAmount: "138.875",
        corrections: [{ revision: 1, id: 22, correctionNumber: "C-22", reason: "Fee correction", evidenceRef: "E-22",
          originalGross: "140", originalFee: "1.125", originalNet: "138.875",
          grossAmount: "140", feeAmount: "1.130", netAmount: "138.870",
          reviews: [{ id: 41, action: "RETURN", resultDelivery: { attempts: 5, nextAttemptAt, retryRequired: true } }],
        }],
      },
    }] : [],
  }));
  vi.mocked(apiClient.post).mockResolvedValue({data:{queued:true}});
  render(<PayerBatchClearingDialog providers={[]} onClose={vi.fn()} onChange={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", {name:"insuranceClaims.clearinghouse.retryResult"}));
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith("/rcm/claims/batches/54/settlement-results/41/retry",
    {expectedNextAttemptAt:nextAttemptAt,confirmed:true}));
  expect(apiClient.post).toHaveBeenCalledTimes(1);
});

it("shows cumulative operator exposure against the cash settlement, not the previous accrual", async () => {
  vi.mocked(apiClient.get).mockImplementation(async path => ({
    data: path === "/rcm/claims/batches" ? [{
      id: 54, batchNumber: "BTH-054", status: "CLOSED", totalClaims: 1, totalAmount: "140", claims: [],
      eraTransaction: { id: 90, status: "RECONCILED", totalPaid: "140" },
      nationalSettlement: {
        status: "LINKED", bankReference: "BANK-054", grossAmount: "140", feeAmount: "1.125", netAmount: "138.875",
        corrections: [{ revision: 3, id: 22, correctionNumber: "C-22", reason: "Third fee", evidenceRef: "E-22",
          originalGross: "140", originalFee: "1.100", originalNet: "138.900",
          grossAmount: "140", feeAmount: "1.130", netAmount: "138.870",
          reviews: [{ action: "POST_CLOSING", reversalEntryId: 57, replacementEntryId: 58, resultDelivery: { deliveredAt: "2026-12-11" } }],
        }],
      },
    }] : [],
  }));
  render(<PayerBatchClearingDialog providers={[]} onClose={vi.fn()} onChange={vi.fn()} />);
  expect((await screen.findByText("0.005 LYD")).parentElement).toHaveTextContent("insuranceClaims.clearinghouse.operatorPayable");
  expect(screen.getByText("138.875 LYD")).toBeTruthy();
  expect(screen.getByText("57 / 58")).toBeTruthy();
  expect(screen.queryByRole("button", {name:"insuranceClaims.clearinghouse.retryResult"})).toBeNull();
});

it("uses posted notes to calculate the balance and matches only a compatible bank line", async () => {
  const prefix = "insuranceClaims.clearinghouse.";
  const line = { id: 90, bankName: "Selected bank", accountNumber: "••••2026",
    bankReference: "OP-NEW", direction: "DEBIT", amount: "0.003", status: "UNMATCHED" };
  vi.mocked(apiClient.get).mockImplementation(async path => ({
    data: path === "/rcm/claims/bank-statements" ? [line, { ...line, id: 91, direction: "CREDIT" }] :
      path === "/rcm/claims/batches" ? [{
        id: 54, batchNumber: "BTH-054", status: "CLOSED", totalClaims: 1, totalAmount: "140", claims: [],
        nationalSettlement: {
          status: "LINKED", bankReference: "BANK-054", grossAmount: "140", feeAmount: "1.125", netAmount: "138.875",
          corrections: [{ revision: 3, id: 22, correctionNumber: "C-22", reason: "Fee correction", evidenceRef: "E-22",
            originalGross: "140", originalFee: "1.100", originalNet: "138.900",
            grossAmount: "140", feeAmount: "1.130", netAmount: "138.870",
            reviews: [{ id: 41, action: "POST_CLOSING" }],
          }],
          operatorFeeNotes: [
            { id: 1, reviewId: 41, kind: "DEBIT_NOTE", reference: "N-OLD", bankReference: "OP-OLD",
              amount: "0.002", recordedById: 80, postingEntryId: 505, bankLine: { id: 55 } },
            { id: 2, reviewId: 41, kind: "DEBIT_NOTE", reference: "N-NEW", bankReference: "OP-NEW",
              amount: "0.003", recordedById: 80, postingEntryId: null },
            { id: 3, reviewId: 41, kind: "DEBIT_NOTE", reference: "N-OFFSET", bankReference: null,
              amount: "0.003", recordedById: 80, postingEntryId: null },
          ],
        },
      }] : [],
  }));
  vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
  render(<PayerBatchClearingDialog providers={[]} onClose={vi.fn()} onChange={vi.fn()} />);
  const movement = await screen.findByLabelText(prefix + "operatorMovement");
  expect((await screen.findByText("0.003 LYD")).parentElement).toHaveTextContent(prefix + "operatorPayable");
  expect(movement).toHaveTextContent("#90");
  expect(movement).not.toHaveTextContent("#91");
  fireEvent.change(movement, { target: { value: "90" } });
  fireEvent.click(screen.getByLabelText(prefix + "confirmOperatorMatch"));
  fireEvent.click(screen.getByText(prefix + "matchOperatorMovement"));
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith("/rcm/claims/batches/54/operator-fee-notes/2/match",
    expect.objectContaining({ bankLineId: 90, confirmed: true })));

  const nonCash = screen.getByLabelText(prefix + "nonCashOperatorNote");
  await waitFor(() => expect(nonCash).toBeEnabled());
  fireEvent.click(nonCash);
  expect(screen.queryByLabelText(prefix + "operatorBankReference")).toBeNull();
  fireEvent.change(screen.getByLabelText(prefix + "operatorDocumentReference"), { target: { value: "OFFSET-NOTE" } });
  fireEvent.change(screen.getByLabelText(prefix + "operatorNoteAmount"), { target: { value: "0.003" } });
  fireEvent.click(screen.getByLabelText(prefix + "confirmOperatorDocument"));
  fireEvent.click(screen.getByText(prefix + "recordOperatorNote"));
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith("/rcm/claims/batches/54/operator-fee-notes",
    expect.objectContaining({ kind: "DEBIT_NOTE", amount: "0.003", reference: "OFFSET-NOTE" })));
  const card = screen.getByText(/N-OFFSET/).closest("p")!.parentElement!;
  const form = within(card);
  await waitFor(() => expect(form.getByLabelText(prefix + "operatorOperationType")).toBeEnabled());
  fireEvent.change(form.getByLabelText(prefix + "operatorOperationType"), { target: { value: "OFFSET" } });
  fireEvent.change(form.getByLabelText(prefix + "counterpartNotes"), { target: { value: "41، 42" } });
  fireEvent.change(form.getByLabelText(prefix + "operatorDecisionReason"), { target: { value: "Verified the statement" } });
  fireEvent.change(form.getByLabelText(prefix + "operatorDecisionEvidence"), { target: { value: "STATEMENT-3" } });
  fireEvent.click(form.getByLabelText(prefix + "confirmOperatorDecision"));
  fireEvent.click(form.getByText(prefix + "requestOperatorOperation"));
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith("/rcm/claims/batches/54/operator-fee-notes/3/operations",
    expect.objectContaining({ kind: "OFFSET", counterpartIds: [41, 42], confirmed: true })));
});

it("shows settlement discrepancies with the bank reference and exact net transfer", async () => {
  vi.mocked(apiClient.get).mockImplementation(async (path) => ({
    data: path === "/rcm/claims/batches" ? [{
      id: 43, batchNumber: "BTH-043", status: "CLOSED", totalClaims: 1,
      totalAmount: "105.000", claims: [],
      nationalSettlement: {
        status: "DISCREPANCY", bankReference: "BANK-043",
        grossAmount: "100.000", feeAmount: "0.125", netAmount: "99.875",
      },
    }] : [],
  }));
  render(<PayerBatchClearingDialog providers={[]} onClose={vi.fn()} onChange={vi.fn()} />);
  const warning = await screen.findByText("insuranceClaims.clearinghouse.transfer_DISCREPANCY");
  expect(warning.closest('[role="alert"]')).toHaveTextContent("BANK-043");
  expect(screen.getByText("99.875 LYD")).toBeTruthy();
  const refer = screen.getByText("insuranceClaims.clearinghouse.review_ESCALATE");
  expect(refer).toBeDisabled();
  fireEvent.change(screen.getByLabelText("insuranceClaims.clearinghouse.reviewNote"), {target:{value:"Evidence transfer 043"}});
  fireEvent.click(screen.getByLabelText("insuranceClaims.clearinghouse.reviewConfirm"));
  vi.mocked(apiClient.post).mockResolvedValue({data:{}});
  fireEvent.click(refer);
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith(
    "/rcm/claims/batches/43/settlement-review",
    expect.objectContaining({action:"ESCALATE",previousId:0,confirmed:true,note:"Evidence transfer 043"}),
  ));
});

it("displays NCHIC connection status banner and dispatches a claim batch idempotently", async () => {
  vi.mocked(apiClient.get).mockImplementation(async (path) => {
    if (path === "/rcm/claims/clearinghouse/status") {
      return {
        data: {
          configured: true,
          baseUrl: "https://clearinghouse.alsarayatech.ly/api/v1",
          clientId: "saraya-hosp-01-client",
          hasClientSecret: true,
          hasHmacSecret: true,
          mtlsSubjectDn: null,
          webhookPath: "/api/webhooks/clearinghouse/inbound",
        },
      };
    }
    if (path === "/rcm/claims/batches") {
      return {
        data: [
          {
            id: 42,
            batchNumber: "BTH-2026-042",
            clearingChannel: "NATIONAL_CLEARINGHOUSE",
            status: "SUBMITTED",
            totalClaims: 1,
            totalAmount: "80.000",
            provider: { id: 2, name: "صندوق التأمين العام", code: "LY-PHIF" },
            claims: [
              {
                id: 101,
                claimNumber: "CLM-101",
                status: "SUBMITTED",
                claimedAmount: "80.000",
              },
            ],
          },
        ],
      };
    }
    return { data: [] };
  });

  vi.mocked(apiClient.post).mockResolvedValue({
    data: {
      success: true,
      batchId: 42,
      batchNumber: "BTH-2026-042",
      clearinghouseReceipt: { batchNumber: "CLH-2026-9901" },
    },
  });

  render(
    <PayerBatchClearingDialog
      providers={[{ id: 2, name: "صندوق التأمين العام" }]}
      onClose={vi.fn()}
      onChange={vi.fn().mockResolvedValue(undefined)}
    />,
  );

  expect(
    await screen.findByText("insuranceClaims.clearinghouse.nchicConnectedTitle"),
  ).toBeTruthy();
  expect(
    screen.getByText("https://clearinghouse.alsarayatech.ly/api/v1"),
  ).toBeTruthy();
  expect(screen.getByText("saraya-hosp-01-client")).toBeTruthy();

  const payerInput = await screen.findByPlaceholderText("LY-PHIF");
  fireEvent.change(payerInput, { target: { value: "LY-LIBYA-INS" } });
  fireEvent.click(screen.getByText("insuranceClaims.clearinghouse.nationalApprovals"));
  fireEvent.change(
    screen.getByLabelText(/approvalReference.*CLM-101/),
    { target: { value: " PA-LY-TEST " } },
  );

  fireEvent.click(
    screen.getByRole("button", {
      name: "insuranceClaims.clearinghouse.nchicDispatchBtn",
    }),
  );

  await waitFor(() =>
    expect(apiClient.post).toHaveBeenCalledWith(
      "/rcm/claims/batches/42/clearinghouse-dispatch",
      expect.objectContaining({
        payerCode: "LY-LIBYA-INS",
        approvals: [{ claimId: 101, caseNumber: "PA-LY-TEST" }],
        requestId: expect.stringMatching(
          /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i,
        ),
      }),
    ),
  );

  expect(await screen.findByText("CLH-2026-9901")).toBeTruthy();
  expect(await screen.findByRole("status")).toHaveTextContent(
    "insuranceClaims.clearinghouse.nchicDispatchedMsg",
  );
});
