import type { PostgresPresencePersistence } from "../postgres/presence.persistence.js";
import type { PostgresRateLimitPersistence } from "../postgres/rate-limit.persistence.js";
import type { PostgresPersistence } from "../postgres/postgres.persistence.js";

export interface MaintenanceBatchOptions {
  readonly limit?: number;
}

export interface MaintenanceBatchResult {
  readonly presenceLeasesDeleted: number;
  readonly rateLimitBucketsDeleted: number;
  readonly credentialNoncesDeleted: number;
  readonly telegramReplaysDeleted: number;
}

/** Trusted, bounded database cleanup operations for a scheduled worker. */
export class SocialCoreMaintenance {
  constructor(
    private readonly presence: PostgresPresencePersistence,
    private readonly rateLimits: PostgresRateLimitPersistence,
    private readonly securityArtifacts: Pick<PostgresPersistence, "pruneExpiredSecurityArtifacts">,
    private readonly now: () => Date = () => new Date(),
    private readonly trackOperation?: <T>(operation: () => Promise<T>) => Promise<T> | null,
  ) {}

  async prunePresence(options: MaintenanceBatchOptions = {}): Promise<number> {
    const operation = () => this.presence.pruneExpiredLeases({ now: this.now(), ...(options.limit !== undefined ? { limit: options.limit } : {}) });
    const result = this.trackOperation ? await this.trackOperation(operation) : await operation();
    if (result === null) throw new Error("SocialCore runtime is shutting down.");
    return result;
  }

  async pruneRateLimits(input: MaintenanceBatchOptions & { readonly olderThan: Date }): Promise<number> {
    if (!(input.olderThan instanceof Date) || !Number.isFinite(input.olderThan.getTime())) {
      throw new TypeError("A valid rate-limit retention cutoff is required.");
    }
    const operation = () => this.rateLimits.prune({ olderThan: input.olderThan, ...(input.limit !== undefined ? { limit: input.limit } : {}) });
    const result = this.trackOperation ? await this.trackOperation(operation) : await operation();
    if (result === null) throw new Error("SocialCore runtime is shutting down.");
    return result;
  }

  async pruneSecurityArtifacts(options: MaintenanceBatchOptions = {}): Promise<{ readonly credentialNoncesDeleted: number; readonly telegramReplaysDeleted: number }> {
    const operation = () => this.securityArtifacts.pruneExpiredSecurityArtifacts({ now: this.now(), ...(options.limit !== undefined ? { limit: options.limit } : {}) });
    const result = this.trackOperation ? await this.trackOperation(operation) : await operation();
    if (result === null) throw new Error("SocialCore runtime is shutting down.");
    return result;
  }

  async runBatch(input: MaintenanceBatchOptions & { readonly rateLimitOlderThan: Date }): Promise<MaintenanceBatchResult> {
    const presenceOperation = () => this.presence.pruneExpiredLeases({
      now: this.now(), ...(input.limit !== undefined ? { limit: input.limit } : {}),
    });
    const rateLimitOperation = () => this.rateLimits.prune({
      olderThan: input.rateLimitOlderThan, ...(input.limit !== undefined ? { limit: input.limit } : {}),
    });
    const securityOperation = () => this.securityArtifacts.pruneExpiredSecurityArtifacts({ now: this.now(), ...(input.limit !== undefined ? { limit: input.limit } : {}) });
    const operation = async () => {
      const [presenceLeasesDeleted, rateLimitBucketsDeleted, security] = await Promise.all([
        presenceOperation(), rateLimitOperation(), securityOperation(),
      ]);
      return { presenceLeasesDeleted, rateLimitBucketsDeleted, ...security };
    };
    const result = this.trackOperation ? await this.trackOperation(operation) : await operation();
    if (result === null) throw new Error("SocialCore runtime is shutting down.");
    return result;
  }
}
