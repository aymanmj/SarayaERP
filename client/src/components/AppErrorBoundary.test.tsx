import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppErrorBoundary } from "./AppErrorBoundary";
import {
  CHUNK_RELOAD_STORAGE_KEY,
  markChunkReloadAttempt,
} from "../utils/chunkRecovery";

function ExplodingChild({ message }: { message: string }): never {
  throw new Error(message);
}

describe("AppErrorBoundary", () => {
  beforeEach(() => {
    window.sessionStorage.removeItem(CHUNK_RELOAD_STORAGE_KEY);
  });

  afterEach(() => {
    window.sessionStorage.removeItem(CHUNK_RELOAD_STORAGE_KEY);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders fallback UI when a child throws during render", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <AppErrorBoundary>
          <ExplodingChild message="Synthetic render crash" />
        </AppErrorBoundary>,
      );
      expect(
        screen.getByText(/حدث خطأ غير متوقع في الواجهة|Something went wrong/),
      ).toBeTruthy();
      expect(screen.getByText("Synthetic render crash")).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });

  it("auto-recovers once when a stale dynamic module chunk fails to fetch", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const reloadMock = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload: reloadMock });

    try {
      render(
        <AppErrorBoundary>
          <ExplodingChild message="Failed to fetch dynamically imported module: https://demo.alsarayatech.ly/assets/NursingStationPage-2THfuTyZ.js" />
        </AppErrorBoundary>,
      );

      expect(
        screen.getByText(/جاري تحديث واجهة النظام للنسخة الأحدث|Updating to the latest version/),
      ).toBeTruthy();

      await waitFor(() => {
        expect(reloadMock).toHaveBeenCalledTimes(1);
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("renders manual reload fallback instead of looping when cooldown is active", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const reloadMock = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload: reloadMock });
    markChunkReloadAttempt();

    try {
      render(
        <AppErrorBoundary>
          <ExplodingChild message="Failed to fetch dynamically imported module: https://demo.alsarayatech.ly/assets/NursingStationPage-2THfuTyZ.js" />
        </AppErrorBoundary>,
      );

      expect(
        screen.getByText(/يتطلب تحديث الصفحة|System update required/),
      ).toBeTruthy();
      expect(reloadMock).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
