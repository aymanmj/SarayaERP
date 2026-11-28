import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_STORAGE_KEY,
  isChunkLoadError,
  recoverFromChunkError,
} from "./chunkRecovery";

describe("isChunkLoadError", () => {
  it("recognizes Chromium, Safari, Firefox, and Vite/Webpack chunk load errors", () => {
    expect(
      isChunkLoadError(
        new TypeError(
          "Failed to fetch dynamically imported module: https://demo.alsarayatech.ly/assets/NursingStationPage-2THfuTyZ.js",
        ),
      ),
    ).toBe(true);
    expect(
      isChunkLoadError(new Error("Importing a module script failed.")),
    ).toBe(true);
    expect(
      isChunkLoadError(new Error("error loading dynamically imported module")),
    ).toBe(true);
    expect(isChunkLoadError(new Error("Loading chunk 42 failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Loading CSS chunk 7 failed."))).toBe(true);

    const chunkErr = new Error("missing bundle");
    chunkErr.name = "ChunkLoadError";
    expect(isChunkLoadError(chunkErr)).toBe(true);
  });

  it("ignores unrelated application or syntax errors", () => {
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError("Network timeout on /api/patients")).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });
});

describe("recoverFromChunkError", () => {
  beforeEach(() => {
    window.sessionStorage.removeItem(CHUNK_RELOAD_STORAGE_KEY);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    window.sessionStorage.removeItem(CHUNK_RELOAD_STORAGE_KEY);
  });

  it("reloads once, suppresses immediate retries within cooldown, and allows retry after cooldown", async () => {
    const reloadSpy = vi.fn();

    const first = await recoverFromChunkError(reloadSpy);
    expect(first).toBe(true);
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    // Immediate retry within 30s cooldown must be suppressed
    vi.advanceTimersByTime(CHUNK_RELOAD_COOLDOWN_MS - 1_000);
    const second = await recoverFromChunkError(reloadSpy);
    expect(second).toBe(false);
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    // Retry after cooldown expires must succeed again
    vi.advanceTimersByTime(1_001);
    const third = await recoverFromChunkError(reloadSpy);
    expect(third).toBe(true);
    expect(reloadSpy).toHaveBeenCalledTimes(2);
  });
});
