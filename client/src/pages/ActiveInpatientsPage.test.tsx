import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi, beforeEach } from "vitest";
import ActiveInpatientsPage from "./ActiveInpatientsPage";
import { apiClient } from "../api/apiClient";

vi.mock("../api/apiClient", () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

describe("ActiveInpatientsPage (Unclipped Portal Action Menu)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the More menu into document.body with fixed positioning so table scroll does not clip items", async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === "/encounters/list/active-inpatients") {
        return {
          data: [
            {
              id: 3,
              admissionDate: "2026-11-28T10:34:00.000Z",
              patient: {
                id: 1002,
                fullName: "فاطمة علي السنوسي",
                mrn: "MRN-2026-1002",
                gender: "FEMALE",
              },
              doctor: { fullName: "د. سارة محمد" },
              bedAssignments: [
                {
                  bed: {
                    id: 1,
                    bedNumber: "A",
                    ward: { name: "General Ward" },
                  },
                },
              ],
              admission: { id: 1 },
            },
          ],
        };
      }
      if (url === "/beds/tree") {
        return { data: [] };
      }
      return { data: [] };
    });

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ActiveInpatientsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("فاطمة علي السنوسي")).toBeInTheDocument();

    const moreButton = screen.getByRole("button", { name: /المزيد|more/i });
    fireEvent.click(moreButton);

    const portalMenu = await screen.findByTestId("inpatient-actions-portal-menu");
    expect(portalMenu.parentElement).toBe(document.body);
    expect(portalMenu.style.position).toBe("fixed");
    expect(screen.getByText(/حجز عملية/)).toBeInTheDocument();
    expect(screen.getByText(/ملخص وورقة الخروج/)).toBeInTheDocument();
    expect(screen.getByText(/استخراج/)).toBeInTheDocument();
  });
});
