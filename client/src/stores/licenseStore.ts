// client/src/stores/licenseStore.ts
// Professional Licensing System 4.0 - Smart Renewal + Periodic Re-check

import { create } from "zustand";
import { apiClient } from "../api/apiClient";

// ============================================================
// TYPES
// ============================================================

export type LicenseState = "idle" | "loading" | "active" | "inactive" | "error";
export type SubscriptionState = "ACTIVE" | "SUSPENDED" | "REVOKED";
export type LicenseEnforcementMode = "FULL" | "READ_ONLY" | "HARD_LOCK";

interface LicenseDetails {
  licenseId?: string;
  plan?: string;
  hospitalName?: string;
  expiryDate?: string;
  maxUsers?: number;
  modules?: string[];
  isGracePeriod?: boolean;
  isExpired?: boolean;
  daysRemaining?: number;
  graceDaysRemaining?: number;
  subscriptionState?: SubscriptionState;
  enforcementMode?: LicenseEnforcementMode;
  isReadOnly?: boolean;
  reason?: string;
  lastSyncedAt?: string;
}

interface LicenseStoreState {
  // State
  licenseState: LicenseState;
  machineId: string;
  details: LicenseDetails | null;
  edition: string;
  features: string[];
  isReadOnly: boolean;
  errorMessage: string | null;
  hasFetched: boolean;

  // Actions
  fetchLicenseStatus: () => Promise<void>;
  refetchLicenseStatus: () => Promise<void>;
  syncLicense: () => Promise<{ success: boolean; message: string }>;
  isModuleEnabled: (moduleName: string) => boolean;
  hasFeature: (featureName: string) => boolean;
  reset: () => void;
  startPeriodicCheck: () => void;
  stopPeriodicCheck: () => void;
}

// Interval ID for periodic checks
let periodicCheckInterval: ReturnType<typeof setInterval> | null = null;
let visibilityChangeHandler: (() => void) | null = null;
const PERIODIC_CHECK_INTERVAL_MS = 60 * 1000; // 60 seconds fallback (SSE + Socket.io handle instant push)

// ============================================================
// Feature / Module Normalization Helpers
// ============================================================

export function normalizeFeatureName(name: string): string {
  const normalized = String(name || "")
    .trim()
    .toUpperCase();
  return normalized === "CDSS" ? "CDSS_ENGINE" : normalized;
}

function normalizedListKey(values?: string[] | null): string {
  if (!Array.isArray(values) || values.length === 0) return "";
  return Array.from(new Set(values.map(normalizeFeatureName).filter(Boolean)))
    .sort()
    .join(",");
}

// ============================================================
// Internal fetch logic
// ============================================================

 
async function doFetch(set: any, get: any) {
  try {
    const timeoutPromise = new Promise((_, reject) => {
      setTimeout(() => reject(new Error("Timeout")), 10000);
    });

    const fetchPromise = apiClient.get("/license/status");
    const featurePromise = apiClient.get("/license/features");
    
    // We wait for status first, if it fails race handles, otherwise we await features
     
    const response = (await Promise.race([fetchPromise, timeoutPromise])) as any;
    
    // After getting status safely, fetch features (should be instantaneous and cacheable)
    let featuresData = { edition: "STANDARD", features: [] };
    try {
       const fRes = await featurePromise;
       featuresData = typeof fRes.data === 'object' && "data" in fRes.data ? fRes.data.data : (fRes.data || featuresData);
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch(e) {
       console.log("[LicenseStore] Failed to fetch features, defaulting to STANDARD.");
    }

    let data = response.data;

    // Handle wrapped responses
    if (data && typeof data === "object") {
      if ("success" in data && "data" in data) {
        data = data.data;
      }
    }

    if (data?.isValid === true) {
      const readOnly = Boolean(
        data.isReadOnly || data.enforcementMode === "READ_ONLY",
      );
      console.log("[LicenseStore] ✅ License VALID", {
        isGracePeriod: data.isGracePeriod,
        daysRemaining: data.daysRemaining,
        graceDaysRemaining: data.graceDaysRemaining,
        isReadOnly: readOnly,
      });
      set({
        licenseState: "active",
        machineId: data.machineId || "",
        isReadOnly: readOnly,
        details: {
          licenseId: data.licenseId,
          plan: data.plan,
          hospitalName: data.hospitalName,
          expiryDate: data.expiryDate,
          maxUsers: data.maxUsers,
          modules: data.modules,
          isGracePeriod: data.isGracePeriod,
          isExpired: data.isExpired,
          daysRemaining: data.daysRemaining,
          graceDaysRemaining: data.graceDaysRemaining,
          subscriptionState: data.subscriptionState,
          enforcementMode: data.enforcementMode,
          isReadOnly: readOnly,
          reason: data.reason,
          lastSyncedAt: data.lastSyncedAt,
        },
        edition: featuresData.edition || "STANDARD",
        features: featuresData.features || [],
        errorMessage: null,
      });

      // Start periodic checks when license is active
      get().startPeriodicCheck();
    } else {
      console.log("[LicenseStore] ❌ License INVALID:", data?.error);
      set({
        licenseState: "inactive",
        machineId: data?.machineId || "",
        details: null,
        edition: "STANDARD",
        features: [],
        isReadOnly: false,
        errorMessage: data?.error || "الترخيص غير صالح",
      });

      // Stop periodic checks when license is inactive
      get().stopPeriodicCheck();
    }
   
  } catch (err: any) {
    console.error("[LicenseStore] ❌ Error:", err);
    set({
      licenseState: "error",
      machineId: "",
      details: null,
      edition: "STANDARD",
      features: [],
      isReadOnly: false,
      errorMessage: err.message || "حدث خطأ أثناء التحقق من الترخيص.",
    });
  }
}

// ============================================================
// STORE
// ============================================================

export const useLicenseStore = create<LicenseStoreState>((set, get) => ({
  // Initial state
  licenseState: "idle",
  machineId: "",
  details: null,
  edition: "STANDARD",
  features: [],
  isReadOnly: false,
  errorMessage: null,
  hasFetched: false,

  /**
   * Fetch license status from the backend (first time only).
   */
  fetchLicenseStatus: async () => {
    const { hasFetched, licenseState } = get();
    if (hasFetched || licenseState === "loading") {
      return;
    }
    set({ licenseState: "loading", hasFetched: true, errorMessage: null });
    await doFetch(set, get);
  },

  /**
   * Force re-fetch license status (bypasses hasFetched guard).
   * Used for periodic checks and manual refresh.
   * 
   * IMPORTANT: Does NOT set licenseState to "loading" to avoid
   * unmounting the current page (which destroys unsaved form data).
   * The UI continues to work normally while the check runs silently.
   */
  refetchLicenseStatus: async () => {
    const { licenseState } = get();
    if (licenseState === "loading") return;

    // Silent re-check: don't change licenseState to "loading"
    // so ProtectedRoute doesn't unmount children (which would
    // destroy any unsaved doctor notes, form data, etc.)
    try {
      const response = await apiClient.get("/license/status");
      let data = response.data;
      if (data && typeof data === "object" && "success" in data && "data" in data) {
        data = data.data;
      }

      // Fetch features silently too
      let featuresData = { edition: get().edition, features: get().features };
      try {
        const fRes = await apiClient.get("/license/features");
        const fData = typeof fRes.data === 'object' && "data" in fRes.data ? fRes.data.data : fRes.data;
        if (fData) featuresData = fData;
      } catch {
        // Keep existing features on failure
      }

      if (data?.isValid === true) {
        const readOnly = Boolean(
          data.isReadOnly || data.enforcementMode === "READ_ONLY",
        );
        const nextEdition = featuresData.edition || "STANDARD";
        const nextFeatures = featuresData.features || [];
        const currentState = get();
        const hasStateChanges =
          currentState.licenseState !== "active" ||
          currentState.edition !== nextEdition ||
          currentState.isReadOnly !== readOnly ||
          currentState.details?.subscriptionState !== data.subscriptionState ||
          currentState.details?.enforcementMode !== data.enforcementMode ||
          currentState.details?.reason !== data.reason ||
          currentState.details?.expiryDate !== data.expiryDate ||
          currentState.details?.daysRemaining !== data.daysRemaining ||
          currentState.details?.isGracePeriod !== data.isGracePeriod ||
          currentState.details?.lastSyncedAt !== data.lastSyncedAt ||
          normalizedListKey(currentState.features) !== normalizedListKey(nextFeatures) ||
          normalizedListKey(currentState.details?.modules) !== normalizedListKey(data.modules);

        if (hasStateChanges) {
          console.log("[LicenseStore] 🔄 Silent re-check: license state updated");
          set({
            licenseState: "active",
            machineId: data.machineId || currentState.machineId,
            isReadOnly: readOnly,
            details: {
              licenseId: data.licenseId,
              plan: data.plan,
              hospitalName: data.hospitalName,
              expiryDate: data.expiryDate,
              maxUsers: data.maxUsers,
              modules: data.modules,
              isGracePeriod: data.isGracePeriod,
              isExpired: data.isExpired,
              daysRemaining: data.daysRemaining,
              graceDaysRemaining: data.graceDaysRemaining,
              subscriptionState: data.subscriptionState,
              enforcementMode: data.enforcementMode,
              isReadOnly: readOnly,
              reason: data.reason,
              lastSyncedAt: data.lastSyncedAt,
            },
            edition: nextEdition,
            features: nextFeatures,
            errorMessage: null,
          });
        }
      } else {
        console.log("[LicenseStore] ❌ Silent re-check: license became INVALID");
        set({
          licenseState: "inactive",
          machineId: data?.machineId || "",
          details: null,
          edition: "STANDARD",
          features: [],
          isReadOnly: false,
          errorMessage: data?.error || "الترخيص غير صالح",
        });
        get().stopPeriodicCheck();
      }
     
    } catch (err: any) {
      // Network error during periodic check — DON'T interrupt the user
      // Just log and retry next cycle
      console.warn("[LicenseStore] ⚠️ Silent re-check failed (will retry):", err.message);
    }
  },

  syncLicense: async () => {
    try {
      const response = await apiClient.post("/license/sync");
      let payload = response.data;
      if (payload && typeof payload === "object" && "data" in payload) {
        payload = payload.data;
      }
      await get().refetchLicenseStatus();
      return {
        success: Boolean(payload?.success),
        message: payload?.message || "تمت المزامنة",
      };
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "تعذرت المزامنة مع خادم التراخيص";
      return { success: false, message: msg };
    }
  },

  /**
   * Start periodic license re-checks (every 60s fallback) and tab visibility refresh.
   * Ensures rapid sync even if a browser tab missed a real-time socket push.
   */
  startPeriodicCheck: () => {
    if (periodicCheckInterval) return; // Already running

    periodicCheckInterval = setInterval(() => {
      get().refetchLicenseStatus();
    }, PERIODIC_CHECK_INTERVAL_MS);

    if (typeof document !== "undefined" && !visibilityChangeHandler) {
      visibilityChangeHandler = () => {
        if (document.visibilityState === "visible") {
          void get().refetchLicenseStatus();
        }
      };
      document.addEventListener("visibilitychange", visibilityChangeHandler);
    }
  },

  /**
   * Stop periodic checks and tab visibility listener.
   */
  stopPeriodicCheck: () => {
    if (periodicCheckInterval) {
      clearInterval(periodicCheckInterval);
      periodicCheckInterval = null;
    }
    if (typeof document !== "undefined" && visibilityChangeHandler) {
      document.removeEventListener("visibilitychange", visibilityChangeHandler);
      visibilityChangeHandler = null;
    }
  },

  /**
   * Check if a specific module is enabled (Legacy Check).
   */
  isModuleEnabled: (moduleName: string): boolean => {
    const { licenseState, details, features } = get();
    if (licenseState !== "active") return false;
    const normalized = normalizeFeatureName(moduleName);
    if (!normalized) return false;
    return (
      Boolean(
        details?.modules?.some((m) => normalizeFeatureName(m) === normalized),
      ) || features.some((f) => normalizeFeatureName(f) === normalized)
    );
  },

  /**
   * Check if an advanced feature is enabled (Unified Engine).
   */
  hasFeature: (featureName: string): boolean => {
    const { licenseState, features } = get();
    if (licenseState !== "active") return false;
    const normalized = normalizeFeatureName(featureName);
    if (!normalized) return false;
    return features.some((f) => normalizeFeatureName(f) === normalized);
  },

  /**
   * Reset the store - MUST be called on logout!
   */
  reset: () => {
    get().stopPeriodicCheck();
    set({
      licenseState: "idle",
      machineId: "",
      details: null,
      edition: "STANDARD",
      features: [],
      isReadOnly: false,
      errorMessage: null,
      hasFetched: false,
    });
  },
}));
