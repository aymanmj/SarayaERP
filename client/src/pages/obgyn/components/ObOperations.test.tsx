import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi, it, expect, afterEach } from "vitest";
import { ObBillingReview, UnroutedAlerts } from "./ObOperations";
import { apiClient } from "@/api/apiClient";
const state = vi.hoisted(() => ({ granted: true }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 5, hospitalId: 1 },
    hasPermission: () => state.granted,
  }),
}));
vi.mock("@/hooks/useLicenseFeatures", () => ({
  useLicenseFeatures: () => ({ hasFeature: () => true }),
}));
vi.mock("@/api/apiClient", () => ({
  apiClient: { get: vi.fn(), post: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
function mount(element: React.ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      {element}
    </QueryClientProvider>,
  );
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  state.granted = true;
});
it("does not load billing or routing data for unauthorized users", () => {
  state.granted = false;
  mount(
    <>
      <ObBillingReview />
      <UnroutedAlerts />
    </>,
  );
  expect(apiClient.get).not.toHaveBeenCalled();
});
it("requires confirmation and refreshes a billed encounter", async () => {
  const prices = [{ code: "NVD_PKG", ready: true, price: "950.0000" }];
  vi.mocked(apiClient.get)
    .mockResolvedValueOnce({
      data: {
        prices,
        items: [
          {
            id: 6,
            encounterId: 7,
            billingAttempts: 1,
            billingPlan: [{ code: "NVD_PKG", price: null }],
          },
        ],
      },
    })
    .mockResolvedValue({ data: { prices, items: [] } });
  vi.mocked(apiClient.post).mockResolvedValue({
    data: { billingInvoiceId: 91 },
  });
  vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  mount(<ObBillingReview />);
  fireEvent.click(await screen.findByText(/تسوية فواتير/));
  const button = screen.getByText(/إعادة محاولة الفوترة/);
  fireEvent.click(button);
  expect(apiClient.post).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() =>
    expect(apiClient.post).toHaveBeenCalledWith(
      "/obgyn/deliveries/6/billing/retry",
    ),
  );
  await waitFor(() =>
    expect(screen.queryByText(/إعادة محاولة الفوترة/)).toBeNull(),
  );
});
it("blocks automatic billing when no original plan is available", async () => {
  vi.mocked(apiClient.get).mockResolvedValueOnce({
    data: {
      prices: [],
      items: [
        {
          id: 8,
          encounterId: 12,
          billingPlan: null,
          billingFailure: "LEGACY_REVIEW",
          billingAttempts: 1,
        },
      ],
    },
  });
  mount(<ObBillingReview />);
  fireEvent.click(await screen.findByText(/تسوية فواتير/));
  expect(screen.getByText(/إعادة محاولة الفوترة/)).toBeDisabled();
  expect(screen.getByText(/طابق المستندات/)).toBeInTheDocument();
});
it("shows missed recipients without patient names", async () => {
  vi.mocked(apiClient.get).mockResolvedValueOnce({
    data: [{ id: 1, encounterId: 7, kind: "PPH" }],
  });
  mount(<UnroutedAlerts />);
  expect(await screen.findByRole("alert")).toHaveTextContent("PPH");
});
