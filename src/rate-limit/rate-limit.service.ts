import { createHash } from "node:crypto";
import type { RateLimitDecision, RateLimitPersistence, ConsumeRateLimitInput } from "./rate-limit.types.js";
import { InvalidRateLimitInputError } from "./rate-limit.types.js";

export class RateLimitService {
  constructor(
    private readonly persistence: RateLimitPersistence,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async consume(input: ConsumeRateLimitInput): Promise<RateLimitDecision> {
    const { policy } = input;
    if (!input.appId || typeof input.appId !== "string" ||
        !policy || typeof policy.key !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(policy.key) ||
        !Number.isFinite(policy.capacity) || policy.capacity <= 0 || policy.capacity > 1_000_000 ||
        !Number.isFinite(policy.refillPerSecond) || policy.refillPerSecond <= 0 || policy.refillPerSecond > 1_000_000 ||
        typeof input.subject !== "string" || input.subject.length < 1 || input.subject.length > 1024) {
      throw new InvalidRateLimitInputError("Invalid rate limit policy or subject.");
    }
    const cost = input.cost ?? 1;
    if (!Number.isFinite(cost) || cost <= 0 || cost > policy.capacity) {
      throw new InvalidRateLimitInputError("Rate limit cost must be positive and no greater than capacity.");
    }
    const now = input.now ?? this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
      throw new InvalidRateLimitInputError("Invalid rate limit timestamp.");
    }
    const subjectHash = createHash("sha256")
      .update(input.appId).update("\0").update(policy.key).update("\0").update(input.subject)
      .digest("hex");
    const state = await this.persistence.consume({
      appId: input.appId, policyKey: policy.key, subjectHash,
      capacity: policy.capacity, refillPerSecond: policy.refillPerSecond, cost, now,
    });
    const remaining = Math.max(0, Math.min(policy.capacity, state.tokens));
    const allowed = remaining >= 0 && state.tokens + 1e-9 >= 0 && remaining + 1e-9 >= 0 &&
      // Persistence deducts cost only for allowed requests; a denied request returns available tokens.
      state.updatedAt.getTime() === now.getTime() || remaining >= cost;
    const retryAfterSeconds = remaining >= cost
      ? 0
      : Math.max(1, Math.ceil((cost - remaining) / policy.refillPerSecond));
    return {
      allowed: retryAfterSeconds === 0,
      limit: policy.capacity,
      remaining: Math.floor(remaining),
      retryAfterSeconds,
      resetAt: new Date(now.getTime() + Math.ceil((policy.capacity - remaining) / policy.refillPerSecond) * 1000),
    };
  }
}
