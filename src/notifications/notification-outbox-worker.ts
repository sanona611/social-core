import { setTimeout as sleep } from "node:timers/promises";
import type { NotificationOutboxEvent, NotificationPort } from "./notifications.types.js";

export type NotificationDeliveryHandler = (event: NotificationOutboxEvent) => Promise<void> | void;

export interface NotificationOutboxWorkerOptions {
  readonly handler: NotificationDeliveryHandler;
  readonly now?: () => Date;
  readonly batchSize?: number;
  readonly leaseDurationMs?: number;
  readonly pollIntervalMs?: number;
  readonly retryBaseMs?: number;
  readonly retryMaxMs?: number;
  readonly maxAttempts?: number;
  /** Injectable for deterministic tests; must return a value in [0, 1). */
  readonly random?: () => number;
  readonly onError?: (error: unknown) => void;
}

export interface NotificationOutboxBatchResult {
  readonly claimed: number;
  readonly delivered: number;
  readonly retried: number;
  readonly deadLettered: number;
  readonly leaseLost: number;
}

/**
 * At-least-once notification delivery worker.
 * External handlers should use eventId/eventKey as their provider idempotency key.
 */
export class NotificationOutboxWorker {
  private readonly now: () => Date;
  private readonly random: () => number;
  private readonly batchSize: number;
  private readonly leaseDurationMs: number;
  private readonly pollIntervalMs: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly maxAttempts: number;
  private running: Promise<void> | null = null;
  private activeBatch: Promise<NotificationOutboxBatchResult> | null = null;
  private stopRequested = false;
  private sleepController: AbortController | null = null;

  constructor(private readonly port: NotificationPort, private readonly options: NotificationOutboxWorkerOptions) {
    if (!port || typeof options?.handler !== "function") throw new TypeError("Notification outbox worker requires a port and delivery handler.");
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
    this.batchSize = options.batchSize ?? 25;
    this.leaseDurationMs = options.leaseDurationMs ?? 60_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    this.retryBaseMs = options.retryBaseMs ?? 1_000;
    this.retryMaxMs = options.retryMaxMs ?? 300_000;
    this.maxAttempts = options.maxAttempts ?? 10;
    if (!Number.isInteger(this.batchSize) || this.batchSize < 1 || this.batchSize > 1000
      || !Number.isSafeInteger(this.leaseDurationMs) || this.leaseDurationMs < 1000
      || !Number.isSafeInteger(this.pollIntervalMs) || this.pollIntervalMs < 10
      || !Number.isSafeInteger(this.retryBaseMs) || this.retryBaseMs < 1
      || !Number.isSafeInteger(this.retryMaxMs) || this.retryMaxMs < this.retryBaseMs
      || !Number.isInteger(this.maxAttempts) || this.maxAttempts < 1
      || typeof this.now !== "function" || typeof this.random !== "function"
      || (options.onError !== undefined && typeof options.onError !== "function")) {
      throw new TypeError("Invalid notification outbox worker configuration.");
    }
  }

  /** Concurrent callers share one batch; no event can be processed twice by this instance concurrently. */
  runOnce(): Promise<NotificationOutboxBatchResult> {
    if (this.stopRequested) return Promise.resolve(this.emptyResult());
    if (this.activeBatch) return this.activeBatch;
    const batch = this.processBatch();
    this.activeBatch = batch;
    void batch.finally(() => {
      if (this.activeBatch === batch) this.activeBatch = null;
    }).catch(() => { /* preserve the original rejection for callers */ });
    return batch;
  }

  private readNow(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new TypeError("Notification outbox worker clock must return a valid Date.");
    }
    return new Date(value.getTime());
  }

  private emptyResult(): NotificationOutboxBatchResult {
    return { claimed: 0, delivered: 0, retried: 0, deadLettered: 0, leaseLost: 0 };
  }

  private async processBatch(): Promise<NotificationOutboxBatchResult> {
    const claimedAt = this.readNow();
    const lockUntil = new Date(claimedAt.getTime() + this.leaseDurationMs);
    if (!Number.isFinite(lockUntil.getTime()) || lockUntil <= claimedAt) {
      throw new TypeError("Notification outbox worker lease expiry is outside the valid date range.");
    }
    const events = await this.port.claimNotificationOutbox({
      now: claimedAt,
      lockUntil,
      limit: this.batchSize,
    });
    let delivered = 0, retried = 0, deadLettered = 0, leaseLost = 0;
    for (const event of events) {
      // A batch may wait behind earlier handlers. Renew each event immediately
      // before delivery so its lease covers processing, not queueing time.
      if (this.port.renewNotificationOutboxLease) {
        const renewedAt = this.readNow();
        const renewedUntil = new Date(renewedAt.getTime() + this.leaseDurationMs);
        if (!Number.isFinite(renewedUntil.getTime()) || renewedUntil <= renewedAt) {
          throw new TypeError("Notification outbox worker lease expiry is outside the valid date range.");
        }
        const renewed = await this.port.renewNotificationOutboxLease({
          eventId: event.eventId, leaseToken: event.leaseToken, now: renewedAt, lockUntil: renewedUntil,
        });
        if (!renewed) { leaseLost += 1; continue; }
      }
      try {
        await this.options.handler(event);
        const acknowledged = await this.port.completeNotificationOutbox({
          eventId: event.eventId, leaseToken: event.leaseToken, now: this.readNow(),
        });
        if (acknowledged) delivered += 1;
        else leaseLost += 1;
      } catch (error) {
        const failedAt = this.readNow();
        const isDeadLetter = event.attempts >= this.maxAttempts;
        const exponent = Math.min(30, Math.max(0, event.attempts - 1));
        const ceiling = Math.min(this.retryMaxMs, this.retryBaseMs * (2 ** exponent));
        const jitter = this.random();
        if (!Number.isFinite(jitter) || jitter < 0 || jitter >= 1) {
          throw new TypeError("Notification outbox worker random source must return a value in [0, 1).");
        }
        const delay = Math.max(1, Math.floor(ceiling * (0.5 + jitter * 0.5)));
        const availableAt = new Date(failedAt.getTime() + delay);
        if (!Number.isFinite(availableAt.getTime()) || availableAt <= failedAt) {
          throw new TypeError("Notification outbox worker retry time is outside the valid date range.");
        }
        const errorCode = error instanceof Error ? error.name.slice(0, 100) : "DELIVERY_FAILED";
        const accepted = await this.port.failNotificationOutbox({
          eventId: event.eventId,
          leaseToken: event.leaseToken,
          now: failedAt,
          availableAt,
          error: errorCode,
          deadLetter: isDeadLetter,
        });
        if (!accepted) leaseLost += 1;
        else if (isDeadLetter) deadLettered += 1;
        else retried += 1;
      }
    }
    return { claimed: events.length, delivered, retried, deadLettered, leaseLost };
  }

  /** Start one polling loop. Repeated calls return the same loop promise. */
  start(): Promise<void> {
    if (this.running) return this.running;
    if (this.stopRequested) return Promise.resolve();
    this.running = this.loop().finally(() => { this.running = null; });
    return this.running;
  }

  /** Stop polling and wait for both the loop and any directly-invoked batch to finish. */
  async stop(): Promise<void> {
    this.stopRequested = true;
    this.sleepController?.abort();
    await Promise.all([this.running, this.activeBatch]);
  }

  private async loop(): Promise<void> {
    while (!this.stopRequested) {
      let shouldWait = false;
      try {
        const result = await this.runOnce();
        shouldWait = result.claimed === 0;
      } catch (error) {
        try { this.options.onError?.(error); } catch { /* observer failures must not terminate polling */ }
        shouldWait = true;
      }
      if (this.stopRequested) break;
      if (shouldWait) {
        this.sleepController = new AbortController();
        try {
          await sleep(this.pollIntervalMs, undefined, { signal: this.sleepController.signal });
        } catch (error) {
          if (!(error instanceof Error) || error.name !== "AbortError") throw error;
        } finally {
          this.sleepController = null;
        }
      }
    }
  }
}
