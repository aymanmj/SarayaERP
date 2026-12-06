import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "../api/apiClient";
import SurgeryCaseDetailsPage from "./SurgeryCaseDetailsPage";

vi.mock("../api/apiClient", () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("../components/surgery/SurgerySourcePolicy", () => ({
  SurgerySourcePolicy: () => <div data-testid="mock-source-policy" />,
}));

vi.mock("../components/surgery/SurgeryConsumableForm", () => ({
  SurgeryConsumableForm: () => <div data-testid="mock-consumable-form" />,
}));

vi.mock("../components/surgery/SurgicalSafetyModal", () => ({
  SurgicalSafetyModal: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="mock-safety-modal">
      <button onClick={onClose}>Close Safety Modal</button>
    </div>
  ),
}));

function renderCaseDetails() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/surgery/42"]}>
        <Routes>
          <Route path="/surgery/:id" element={<SurgeryCaseDetailsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("SurgeryCaseDetailsPage (Perioperative Command Console)", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/surgery/cases/42") {
        return Promise.resolve({
          data: {
            id: 42,
            surgeryName: "استئصال المرارة بالمنظار",
            status: "IN_PROGRESS",
            scheduledStart: "2026-12-06T08:00:00.000Z",
            actualStart: "2026-12-06T08:10:00.000Z",
            serviceItem: {
              id: 5,
              code: "SUR-LC",
              name: "Laparoscopic Cholecystectomy",
              defaultPrice: "3200.000",
            },
            encounter: {
              patient: { fullName: "فاطمة عمر", mrn: "MRN-2026" },
              department: { name: "قسم الجراحة العامة" },
              bedAssignments: [],
            },
            theatre: { id: 1, name: "OR-Main" },
            team: [
              {
                id: 77,
                role: "SURGEON",
                user: { fullName: "د. طارق" },
              },
            ],
            financialPreview: {
              cataloguePrice: "3200.000",
              consumables: "150.500",
              estimatedTotal: "3350.500",
              teamCommissions: "400.000",
            },
            consumables: [
              {
                id: 9,
                quantity: "2",
                product: { name: "Surgical Trocar" },
                totalPrice: "150.500",
              },
            ],
          },
        } as never);
      }

      if (url === "/surgery/safety/cases/42/summary") {
        return Promise.resolve({
          data: {
            surgeryCaseId: 42,
            surgeryName: "استئصال المرارة بالمنظار",
            status: "IN_PROGRESS",
            checklists: [{ id: 1, phase: "SIGN_IN", signedAt: "2026-12-06T08:05:00Z" }],
            countItems: [{ id: 11, itemName: "Sponge", status: "MATCHED" }],
            anesthesiaRecord: { id: 20, status: "DRAFT" },
            readiness: {
              signInDone: true,
              timeOutDone: false,
              signOutDone: false,
              anesthesiaSigned: false,
              unresolvedCountItems: 0,
              discrepancyCountItems: 0,
              canStartIncision: false,
              canCloseAndComplete: false,
            },
          },
        } as never);
      }

      if (url === "/users/staff-list") {
        return Promise.resolve({
          data: [{ id: 8, fullName: "د. نور" }],
        } as never);
      }

      if (url === "/pharmacy/catalog") {
        return Promise.resolve({ data: [] } as never);
      }

      return Promise.resolve({ data: [] } as never);
    });
  });

  it("displays CAP05 safety readiness banner, Money totals, and blocks cancel when consumables exist", async () => {
    renderCaseDetails();

    expect(
      await screen.findByText("استئصال المرارة بالمنظار"),
    ).toBeInTheDocument();

    // CAP05 safety banner
    expect(await screen.findByTestId("surgery-safety-banner")).toBeInTheDocument();
    expect(screen.getByText("سجل التخدير: مسودة")).toBeInTheDocument();

    // Money formatting precision
    expect(screen.getByText("3,200.000 د.ل")).toBeInTheDocument();
    expect(screen.getByText("3,350.500 د.ل")).toBeInTheDocument();
    expect(screen.getByText("400.000 د.ل")).toBeInTheDocument();

    // Cancel button disabled when consumables.length > 0
    const cancelBtn = screen.getByRole("button", { name: "إلغاء العملية" });
    expect(cancelBtn).toBeDisabled();
  });

  it("moves case to RECOVERY via accessible confirmation dialog and removes team member via DELETE", async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: {} } as never);
    vi.mocked(apiClient.delete).mockResolvedValue({ data: {} } as never);

    renderCaseDetails();
    await screen.findByText("استئصال المرارة بالمنظار");

    // Transition IN_PROGRESS -> RECOVERY using in-app dialog (no window.confirm)
    fireEvent.click(screen.getByRole("button", { name: /نقل للإفاقة/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "تأكيد التنفيذ" }));

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith("/surgery/cases/42/status", {
        status: "RECOVERY",
      });
    });

    // Remove team member calls DELETE endpoint
    fireEvent.click(screen.getByTestId("remove-team-member-77"));
    await waitFor(() => {
      expect(apiClient.delete).toHaveBeenCalledWith("/surgery/cases/42/team/77");
    });
  });
});
