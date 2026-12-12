// The lease covers two OAuth exchanges (10s each) and two signed calls (15s each).
export const NATIONAL_MAX_ATTEMPTS = 5;
export const NATIONAL_LEASE_MS = 90_000;

export function reserveAttempt(attempts: number, now: Date) {
  return {
    attempts: attempts + 1,
    nextAttemptAt: new Date(
      now.getTime() + 10_000 * 2 ** Math.min(attempts, 4),
    ),
    leaseUntil: new Date(now.getTime() + NATIONAL_LEASE_MS),
  };
}
