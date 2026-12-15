import type { AppId } from "../identity/identity.types.js";

export interface TokenBucketPolicy {
  readonly key: string;
  readonly capacity: number;
  /** Tokens replenished per second. */
  readonly refillPerSecond: number;
}

export interface ConsumeRateLimitInput {
  readonly appId: AppId;
  readonly policy: TokenBucketPolicy;
  /** Server-derived stable identifier. Never use an untrusted client value directly. */
  readonly subject: string;
  readonly cost?: number;
  readonly now?: Date;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
  readonly resetAt: Date;
}

export interface RateLimitPersistence {
  consume(input: {
    readonly appId: AppId;
    readonly policyKey: string;
    readonly subjectHash: string;
    readonly capacity: number;
    readonly refillPerSecond: number;
    readonly cost: number;
    readonly now: Date;
  }): Promise<{ readonly tokens: number; readonly updatedAt: Date; readonly allowed: boolean }>;
}

export class InvalidRateLimitInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidRateLimitInputError";
  }
}
