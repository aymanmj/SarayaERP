import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiClient } from "../api/apiClient";
import { EraReconciliationDialog } from "./EraReconciliationDialog";

const permissions = vi.hoisted(() => ({ manage: false }));
vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({ hasPermission: (key: string) => permissions.manage && key === "insurance:manage" }),
}));
vi.mock("../api/apiClient", () => ({ apiClient: { get: vi.fn(), post: vi.fn() } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { dir: () => "rtl", language: "ar" } }),
}));

const original = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const head = {
  id: "abbe4322-82f9-4f74-9c08-9e4d9c4a3046", sequence: 1, action: "MATCHED",
  amount: "19.001", attempts: 5, nextAttemptAt: "2026-12-12T15:00:00.000Z", blocked: 2,
};
const era = {
  id: 44, eraNumber: "ERA-SUP-44", totalPaid: head.amount, totalClaims: 1,
  bankReference: "SUP-44", status: "RECONCILED", lineItems: [],
  rawPayload: { source: "NCHIC_SUPPLEMENT" },
  supplementDelivery: { status: "STALLED", total: 3, head },
};
const delivered = {
  ...era, id: 45, eraNumber: "ERA-SUP-45", supplementDelivery: { status: "DELIVERED", total: 1, head: null },
};

beforeEach(() => {
  permissions.manage = false;
  vi.resetAllMocks();
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); },
  });
  vi.mocked(apiClient.get).mockResolvedValue({ data: [era, delivered] });
});
afterEach(() => {
  if (original) Object.defineProperty(HTMLDialogElement.prototype, "showModal", original);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
});

it("shows the blocked queue and allows filtering without granting retry access", async () => {
  render(<EraReconciliationDialog onClose={vi.fn()} onChange={vi.fn()} />);
  expect(await screen.findByText(head.id)).toBeTruthy();
  expect(screen.getByText(/supplementDelivery.blocked/)).toHaveTextContent("blocked 2");
  expect(screen.getByText("ERA-SUP-45")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: /supplementDelivery.filter/ }));
  expect(screen.queryByText("ERA-SUP-45")).toBeNull();
  expect(screen.queryByText(/supplementDelivery.retry/)).toBeNull();
  expect(screen.queryByText(/era.postBtn/)).toBeNull();
});

it("requires explicit confirmation and requeues only the displayed result version", async () => {
  permissions.manage = true;
  const onChange = vi.fn().mockResolvedValue(undefined);
  render(<EraReconciliationDialog onClose={vi.fn()} onChange={onChange} />);
  const retry = await screen.findByRole("button", { name: /supplementDelivery.retry/ });
  expect(retry).toBeDisabled();
  fireEvent.click(screen.getByLabelText(/supplementDelivery.confirm/));
  expect(retry).toBeEnabled();
  vi.mocked(apiClient.post).mockResolvedValue({ data: { queued: true } });
  vi.mocked(apiClient.get).mockResolvedValue({ data: [{
    ...era, supplementDelivery: { status: "PENDING", total: 3, head: { ...head, attempts: 0 } },
  }] });
  fireEvent.click(retry);
  await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
  expect(apiClient.post).toHaveBeenCalledTimes(1);
  expect(apiClient.post).toHaveBeenCalledWith(`/rcm/claims/era/44/supplement-results/${head.id}/retry`, {
    confirmed: true, expectedNextAttemptAt: head.nextAttemptAt,
  });
  expect(screen.getByText(/supplementDelivery.queued/)).toBeTruthy();
  expect(screen.getByText(/supplementDelivery.PENDING/)).toBeTruthy();
  expect(screen.queryByText(/supplementDelivery.retry/)).toBeNull();
  vi.mocked(apiClient.get).mockResolvedValue({ data: [delivered] });
  fireEvent.click(screen.getByText(/supplementDelivery.refresh/));
  expect(await screen.findByText(/supplementDelivery.DELIVERED/)).toBeTruthy();
});
