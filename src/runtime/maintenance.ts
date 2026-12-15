import type { PostgresPresencePersistence } from "../postgres/presence.persistence.js";
import type { PostgresRateLimitPersistence } from "../postgres/rate-limit.persistence.js";

export interface MaintenanceBatchOptions {
  readonly limit?: number;
}

export interface MaintenanceBatchResult {
  readonly presenceLeasesDeleted: number;
  readonly rateLimitBucketsDeleted: number;
}

/** Trusted, bounded database cleanup operations for a scheduled worker. */
export class SocialCoreMaintenance {
  constructor(
    private readonly presence: PostgresPresencePersistence,
    private readonly rateLimits: PostgresRateLimitPersistence,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async prunePresence(options: MaintenanceBatchOptions = {}): Promise<number> {
    return this.presence.pruneExpiredLeases({ now: this.now(), ...(options.limit !== undefined ? { limit: options.limit } : {}) });
  }

  async pruneRateLimits(input: MaintenanceBatchOptions & { readonly olderThan: Date }): Promise<number> {
    if (!(input.olderThan instanceof Date) || !Number.isFinite(input.olderThan.getTime())) {
      throw new TypeError("A valid rate-limit retention cutoff is required.");
    }
    return this.rateLimits.prune({ olderThan: input.olderThan, ...(input.limit !== undefined ? { limit: input.limit } : {}) });
  }

  async runBatch(input: MaintenanceBatchOptions & { readonly rateLimitOlderThan: Date }): Promise<MaintenanceBatchResult> {
    const [presenceLeasesDeleted, rateLimitBucketsDeleted] = await Promise.all([
      this.prunePresence(input),
      this.pruneRateLimits({ olderThan: input.rateLimitOlderThan, ...(input.limit !== undefined ? { limit: input.limit } : {}) }),
    ]);
    return { presenceLeasesDeleted, rateLimitBucketsDeleted };
  }
}
