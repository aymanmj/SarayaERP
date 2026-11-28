export const CHUNK_RELOAD_STORAGE_KEY = "saraya_chunk_reload_at";
export const CHUNK_RELOAD_COOLDOWN_MS = 30_000;

const CHUNK_ERROR_PATTERNS =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\d]+ failed|Loading CSS chunk [\d]+ failed|ChunkLoadError/i;

const CACHE_CLEANUP_TIMEOUT_MS = 1_500;

/**
 * Returns true when an error was caused by a missing or stale lazy-loaded JS/CSS chunk.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;

  const message =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === "string"
        ? error
        : String(error);

  return CHUNK_ERROR_PATTERNS.test(message);
}

/**
 * Prevents reload loops by enforcing a 30-second cooldown in sessionStorage.
 */
export function canAttemptChunkReload(now = Date.now()): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    if (!raw) return true;
    const lastAttempt = Number(raw);
    if (!Number.isFinite(lastAttempt)) return true;
    return now - lastAttempt >= CHUNK_RELOAD_COOLDOWN_MS;
  } catch {
    return true;
  }
}

/**
 * Records the timestamp of the latest chunk recovery reload in sessionStorage.
 */
export function markChunkReloadAttempt(now = Date.now()): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
  } catch {
    // Ignore storage failures in restricted browsing modes
  }
}

/**
 * Unregisters any active service workers and removes legacy Workbox/Saraya caches.
 */
export async function clearLegacyServiceWorkerCaches(): Promise<void> {
  if (typeof window === "undefined") return;

  try {
    if ("serviceWorker" in navigator && typeof navigator.serviceWorker?.getRegistrations === "function") {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        registrations.map((registration) =>
          registration.unregister().catch(() => false),
        ),
      );
    }
  } catch {
    // Best-effort cleanup
  }

  try {
    if ("caches" in window && typeof window.caches?.keys === "function") {
      const cacheNames = await window.caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => name.startsWith("workbox-") || name.startsWith("saraya-"))
          .map((name) => window.caches.delete(name).catch(() => false)),
      );
    }
  } catch {
    // Best-effort cleanup
  }
}

function awaitCacheCleanupWithTimeout(): Promise<void> {
  return Promise.race([
    clearLegacyServiceWorkerCaches(),
    new Promise<void>((resolve) => {
      setTimeout(resolve, CACHE_CLEANUP_TIMEOUT_MS);
    }),
  ]);
}

/**
 * Clears poisoned caches and reloads once if outside the reload cooldown window.
 */
export async function recoverFromChunkError(
  reloadFn?: () => void,
): Promise<boolean> {
  if (!canAttemptChunkReload()) {
    return false;
  }
  markChunkReloadAttempt();
  await awaitCacheCleanupWithTimeout();
  (reloadFn ?? (() => window.location.reload()))();
  return true;
}

/**
 * Unconditionally clears stale service worker caches and reloads the page.
 */
export async function forceCleanReload(reloadFn?: () => void): Promise<void> {
  await awaitCacheCleanupWithTimeout();
  (reloadFn ?? (() => window.location.reload()))();
}

/**
 * Installs a global Vite preload error handler and purges legacy Workbox caches on startup.
 */
export function installGlobalChunkRecovery(): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const handlePreloadError = (event: Event) => {
    event.preventDefault();
    void recoverFromChunkError();
  };

  window.addEventListener("vite:preloadError", handlePreloadError);

  if ("caches" in window || "serviceWorker" in navigator) {
    void clearLegacyServiceWorkerCaches();
  }

  return () => {
    window.removeEventListener("vite:preloadError", handlePreloadError);
  };
}
