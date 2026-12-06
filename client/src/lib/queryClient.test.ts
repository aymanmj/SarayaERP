import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/apiClient", () => ({
  apiClient: {
    post: vi.fn(),
  },
}));

vi.mock("../stores/licenseStore", () => ({
  useLicenseStore: {
    getState: vi.fn(() => ({ reset: vi.fn() })),
  },
}));

import {
  createAppQueryClient,
  extractApiErrorMessage,
  GC_TIME_MS,
  queryClient,
  STALE_TIME,
} from "./queryClient";
import { queryKeys } from "./queryKeys";
import { useAuthStore } from "../stores/authStore";

describe("TanStack Query Governance", () => {
  beforeEach(() => {
    queryClient.clear();
  });

  it("enforces tiered STALE_TIME and safe mutation defaults", () => {
    expect(STALE_TIME.CLINICAL_LIVE_MS).toBe(0);
    expect(STALE_TIME.OPERATIONAL_MS).toBe(30_000);
    expect(STALE_TIME.REFERENCE_MS).toBe(300_000);
    expect(GC_TIME_MS).toBe(600_000);

    const client = createAppQueryClient();
    const defaults = client.getDefaultOptions();
    expect(defaults.queries?.refetchOnWindowFocus).toBe(false);
    expect(defaults.queries?.retry).toBe(1);
    expect(defaults.mutations?.retry).toBe(0);
  });

  it("builds deterministic query keys across surgery and clinical domains", () => {
    expect(queryKeys.surgery.cases("2026-12-06")).toEqual([
      "surgery",
      "cases",
      "2026-12-06",
    ]);
    expect(queryKeys.surgery.caseDetails(42)).toEqual(["surgery", "case", 42]);
    expect(queryKeys.surgery.safetySummary(42)).toEqual([
      "surgery",
      "safety-summary",
      42,
    ]);
    expect(queryKeys.clinical.activeInpatients).toEqual([
      "clinical",
      "active-inpatients",
    ]);
  });

  it("extracts NestJS single and array error messages cleanly", () => {
    expect(
      extractApiErrorMessage(
        { response: { data: { message: "Cannot cancel case" } } },
        "Fallback",
      ),
    ).toBe("Cannot cancel case");

    expect(
      extractApiErrorMessage(
        { response: { data: { message: ["First error", "Second error"] } } },
        "Fallback",
      ),
    ).toBe("First error، Second error");

    expect(extractApiErrorMessage(new Error("Network down"), "Fallback")).toBe(
      "Network down",
    );
    expect(extractApiErrorMessage({}, "Fallback")).toBe("Fallback");
  });

  it("clears all cached queries on auth clearSession for tenant isolation", () => {
    queryClient.setQueryData(queryKeys.surgery.cases("2026-12-06"), [
      { id: 1, surgeryName: "Private Case" },
    ]);
    expect(
      queryClient.getQueryData(queryKeys.surgery.cases("2026-12-06")),
    ).toBeDefined();

    useAuthStore.getState().clearSession();

    expect(
      queryClient.getQueryData(queryKeys.surgery.cases("2026-12-06")),
    ).toBeUndefined();
  });
});
