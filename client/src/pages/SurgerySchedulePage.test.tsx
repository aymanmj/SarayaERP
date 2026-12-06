import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "../api/apiClient";
import { useAuthStore } from "../stores/authStore";
import SurgerySchedulePage from "./SurgerySchedulePage";

vi.mock("../api/apiClient", () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("../components/surgery/SurgicalPackagesModal", () => ({
  SurgicalPackagesModal: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="mock-drg-packages-modal">
      <button onClick={onClose}>Close Packages</button>
    </div>
  ),
}));

function renderSchedule() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <SurgerySchedulePage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("SurgerySchedulePage (OR Command Center)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      user: {
        id: 1,
        fullName: "Admin User",
        username: "admin",
        hospitalId: 1,
        roles: ["ADMIN"],
        permissions: [],
      },
      isAuthenticated: true,
    });

    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/surgery/cases") {
        return Promise.resolve({
          data: [
            {
              id: 101,
              surgeryName: "استئصال الزائدة الدودية",
              scheduledStart: "2026-12-06T08:00:00.000Z",
              scheduledEnd: "2026-12-06T09:30:00.000Z",
              status: "IN_PROGRESS",
              theatre: { id: 1, name: "OR-1" },
              serviceItem: {
                name: "Appendectomy",
                code: "SUR-001",
                defaultPrice: "1500.000",
              },
              encounter: {
                patient: { fullName: "أحمد علي", mrn: "MRN-1001" },
              },
              team: [{ role: "SURGEON", user: { fullName: "د. خالد" } }],
            },
            {
              id: 102,
              surgeryName: "عملية قيصرية",
              scheduledStart: "2026-12-06T10:00:00.000Z",
              scheduledEnd: "2026-12-06T11:00:00.000Z",
              status: "SCHEDULED",
              theatre: { id: 2, name: "OR-2" },
              serviceItem: {
                name: "C-Section",
                code: "SUR-002",
                defaultPrice: "2200.000",
              },
              encounter: {
                patient: { fullName: "سارة محمد", mrn: "MRN-1002" },
              },
              team: [{ role: "SURGEON", user: { fullName: "د. ليلى" } }],
            },
          ],
        } as never);
      }
      if (url === "/surgery/theatres") {
        return Promise.resolve({
          data: [
            { id: 1, name: "OR-1" },
            { id: 2, name: "OR-2" },
            { id: 3, name: "OR-3 Emergency" },
          ],
        } as never);
      }
      if (url === "/surgery/service-items") {
        return Promise.resolve({
          data: [
            {
              id: 10,
              code: "SUR-001",
              name: "Appendectomy",
              defaultPrice: "1500.000",
            },
          ],
        } as never);
      }
      if (url === "/encounters/list/active-inpatients") {
        return Promise.resolve({
          data: [
            {
              id: 500,
              type: "IPD",
              patient: { fullName: "أحمد علي", mrn: "MRN-1001" },
            },
          ],
        } as never);
      }
      if (url === "/users/staff-list") {
        return Promise.resolve({
          data: [{ id: 7, fullName: "د. خالد" }],
        } as never);
      }
      return Promise.resolve({ data: [] } as never);
    });
  });

  it("renders KPI strip, Money-formatted prices, and supports search & view mode switching", async () => {
    renderSchedule();

    expect(
      await screen.findByText("استئصال الزائدة الدودية"),
    ).toBeInTheDocument();
    expect(screen.getByText("عملية قيصرية")).toBeInTheDocument();

    // Exact Money formatting from money.ts
    expect(screen.getByText("1,500.000 د.ل")).toBeInTheDocument();
    expect(screen.getByText("2,200.000 د.ل")).toBeInTheDocument();

    // Filter by search query (MRN)
    const searchInput = screen.getByPlaceholderText(/ابحث بالمريض/i);
    fireEvent.change(searchInput, { target: { value: "MRN-1002" } });
    expect(screen.queryByText("استئصال الزائدة الدودية")).not.toBeInTheDocument();
    expect(screen.getByText("عملية قيصرية")).toBeInTheDocument();

    // Clear search and switch to OR Room-Board view (shows OR-3 Emergency as available)
    fireEvent.change(searchInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /لوحة الغرف/i }));
    expect((await screen.findAllByText("OR-3 Emergency")).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("الغرفة متاحة للحجز")).toBeInTheDocument();
  });

  it("opens DRG packages modal and books a new surgery case", async () => {
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { id: 999 } } as never);
    renderSchedule();

    await screen.findByText("استئصال الزائدة الدودية");

    // Packages modal trigger preserved
    fireEvent.click(screen.getByTestId("surgery-open-cap08-packages"));
    expect(screen.getByTestId("mock-drg-packages-modal")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Close Packages"));

    // Open booking modal and submit
    fireEvent.click(screen.getByRole("button", { name: /حجز عملية جديدة/i }));
    fireEvent.change(
      screen.getByLabelText(/المريض \(من قائمة المنومين\)/i),
      { target: { value: "500" } },
    );
    fireEvent.change(screen.getByLabelText("غرفة العمليات"), {
      target: { value: "1" },
    });
    fireEvent.change(screen.getByLabelText(/نوع العملية/i), {
      target: { value: "10" },
    });

    fireEvent.click(screen.getByRole("button", { name: "تأكيد الحجز" }));

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith(
        "/surgery/schedule",
        expect.objectContaining({
          encounterId: 500,
          theatreId: 1,
          serviceItemId: 10,
        }),
      );
    });
  });
});
