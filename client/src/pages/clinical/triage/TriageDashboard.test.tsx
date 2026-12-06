import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { TriageDashboard } from "./TriageDashboard";
import { apiClient } from "../../../api/apiClient";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback || _key,
    i18n: { language: "ar" },
  }),
}));

vi.mock("../../../api/apiClient", () => ({
  apiClient: {
    get: vi.fn(),
  },
}));

function renderTriage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TriageDashboard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("TriageDashboard (TanStack Query live queue)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders waiting patients sorted by ESI urgency and refetches on refresh", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: [
        {
          id: 2,
          triageLevel: "URGENT",
          createdAt: new Date(Date.now() - 25 * 60_000).toISOString(),
          patient: {
            fullName: "مريض أولوية 3",
            mrn: "MRN-3",
            dateOfBirth: "1990-01-01",
            gender: "M",
          },
          _count: { triageAssessments: 1 },
        },
        {
          id: 1,
          triageLevel: "RESUSCITATION",
          createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
          patient: {
            fullName: "مريض إنعاش ESI1",
            mrn: "MRN-1",
            dateOfBirth: "1985-01-01",
            gender: "M",
          },
          _count: { triageAssessments: 1 },
        },
      ],
    });

    renderTriage();

    const headings = await screen.findAllByRole("heading", { level: 3 });
    expect(headings.map((h) => h.textContent)).toEqual([
      "مريض إنعاش ESI1",
      "مريض أولوية 3",
    ]);

    fireEvent.click(screen.getByTestId("triage-refresh-btn"));
    await waitFor(() => {
      expect(apiClient.get).toHaveBeenCalledTimes(2);
    });
  });
});
