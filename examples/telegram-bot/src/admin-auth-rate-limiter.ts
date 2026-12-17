import { createBoundedExpiringMap } from "./bounded-expiring-map.js";

export interface AdminAuthRateLimiterOptions {
  readonly maxAttempts?: number;
  readonly windowMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
}

export function createAdminAuthRateLimiter(options: AdminAuthRateLimiterOptions = {}) {
  const maxAttempts = options.maxAttempts ?? 10;
  const windowMs = options.windowMs ?? 5 * 60_000;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new RangeError("maxAttempts must be positive");
  if (!Number.isFinite(windowMs) || windowMs < 1000) throw new RangeError("windowMs must be at least 1000ms");
  const now = options.now ?? Date.now;
  const attempts = createBoundedExpiringMap<string, { count: number; startedAt: number }>({
    maxEntries: options.maxEntries ?? 10_000,
    ttlMs: windowMs,
    now,
  });

  return {
    isBlocked(key: string): boolean {
      return (attempts.get(key)?.count ?? 0) >= maxAttempts;
    },
    recordFailure(key: string): void {
      const timestamp = now();
      const current = attempts.get(key);
      if (!current || timestamp - current.startedAt >= windowMs) {
        attempts.set(key, { count: 1, startedAt: timestamp });
      } else {
        attempts.set(key, { count: current.count + 1, startedAt: current.startedAt });
      }
    },
    reset(key: string): void {
      attempts.delete(key);
    },
  };
}
