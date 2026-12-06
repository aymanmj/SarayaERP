import { QueryClient } from "@tanstack/react-query";

/**
 * Tiered cache freshness durations for Saraya HIS.
 * - CLINICAL_LIVE_MS: Always revalidate on mount / invalidation (OR board, MAR, lab, cashier).
 * - OPERATIONAL_MS: Short-lived operational queues and active inpatient censuses.
 * - REFERENCE_MS: Slow-moving hospital configuration, catalogues, theatres, and staff lists.
 */
export const STALE_TIME = {
  CLINICAL_LIVE_MS: 0,
  OPERATIONAL_MS: 30 * 1000,
  REFERENCE_MS: 5 * 60 * 1000,
} as const;

export const GC_TIME_MS = 10 * 60 * 1000;

/**
 * Factory for the shared application QueryClient so unit tests and the app
 * runtime share identical retry and cache-governance defaults.
 */
export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: STALE_TIME.OPERATIONAL_MS,
        gcTime: GC_TIME_MS,
        refetchOnWindowFocus: false,
        retry: 1,
      },
      mutations: {
        retry: 0,
      },
    },
  });
}

export const queryClient = createAppQueryClient();

/**
 * Extracts a human-readable error message from Axios/NestJS responses.
 */
export function extractApiErrorMessage(err: unknown, fallback: string): string {
  const responseMessage = (
    err as { response?: { data?: { message?: string | string[] } } }
  )?.response?.data?.message;

  if (Array.isArray(responseMessage)) {
    const joined = responseMessage.filter(Boolean).join("، ");
    if (joined) return joined;
  } else if (typeof responseMessage === "string" && responseMessage.trim()) {
    return responseMessage;
  }

  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }

  return fallback;
}
