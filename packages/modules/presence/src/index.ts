import type { ActorContext, SocialModule } from "@social-core/core-foundation";

export interface PresenceRecord {
  readonly userId: string;
  readonly status: "online" | "offline";
  readonly lastSeenAt: Date;
  readonly expiresAt: Date | null;
  readonly visible: boolean;
}
export interface PresenceStore {
  heartbeat(appId: string, userId: string, now: Date, expiresAt: Date): Promise<void>;
  setOffline(appId: string, userId: string, now: Date): Promise<void>;
  setVisibility(appId: string, userId: string, visible: boolean): Promise<void>;
  get(appId: string, userId: string, now: Date): Promise<PresenceRecord | null>;
  getMany(appId: string, userIds: readonly string[], now: Date): Promise<readonly PresenceRecord[]>;
}
export interface PresenceServices {
  heartbeat(actor: ActorContext): Promise<PresenceRecord>;
  goOffline(actor: ActorContext): Promise<void>;
  setVisibility(actor: ActorContext, visible: boolean): Promise<void>;
  get(actor: ActorContext, userId: string): Promise<PresenceRecord | null>;
  getMany(actor: ActorContext, userIds: readonly string[]): Promise<readonly PresenceRecord[]>;
}
export class PresenceError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "NOT_FOUND", message: string) {
    super(message); this.name = "PresenceError";
  }
}
const validId = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.trim().length <= 128;

/** Process-local store for development and single-instance deployments. Use a shared TTL store in production clusters. */
export class InMemoryPresenceStore implements PresenceStore {
  private readonly records = new Map<string, PresenceRecord>();
  private key(appId: string, userId: string): string { return appId + "\u0000" + userId; }
  async heartbeat(appId: string, userId: string, now: Date, expiresAt: Date): Promise<void> {
    const key = this.key(appId, userId), old = this.records.get(key);
    this.records.set(key, Object.freeze({ userId, status: "online", lastSeenAt: new Date(now), expiresAt: new Date(expiresAt), visible: old?.visible ?? true }));
  }
  async setOffline(appId: string, userId: string, now: Date): Promise<void> {
    const key = this.key(appId, userId), old = this.records.get(key);
    this.records.set(key, Object.freeze({ userId, status: "offline", lastSeenAt: old?.lastSeenAt ?? new Date(now), expiresAt: null, visible: old?.visible ?? true }));
  }
  async setVisibility(appId: string, userId: string, visible: boolean): Promise<void> {
    const key = this.key(appId, userId), old = this.records.get(key);
    if (old) this.records.set(key, Object.freeze({ ...old, visible }));
    else this.records.set(key, Object.freeze({ userId, status: "offline", lastSeenAt: new Date(0), expiresAt: null, visible }));
  }
  async get(appId: string, userId: string, now: Date): Promise<PresenceRecord | null> {
    const value = this.records.get(this.key(appId, userId));
    if (!value) return null;
    if (value.status === "online" && value.expiresAt && value.expiresAt.getTime() <= now.getTime()) {
      const expired = Object.freeze({ ...value, status: "offline" as const, expiresAt: null });
      this.records.set(this.key(appId, userId), expired);
      return expired;
    }
    return value;
  }
  async getMany(appId: string, userIds: readonly string[], now: Date): Promise<readonly PresenceRecord[]> {
    const values = await Promise.all(userIds.map(userId => this.get(appId, userId, now)));
    return Object.freeze(values.filter((value): value is PresenceRecord => value !== null && value.visible));
  }
}

/** Minimal Redis surface; compatible with node-redis/ioredis wrappers supplied by the host. */
export interface RedisPresenceClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: { PX?: number }): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

/** Shared Redis-backed store. Metadata is persistent; only the online lease has a TTL. */
export class RedisPresenceStore implements PresenceStore {
  constructor(private readonly redis: RedisPresenceClient, private readonly prefix = "social:presence") {
    if (!prefix.trim()) throw new PresenceError("INVALID_INPUT", "Redis key prefix must not be empty.");
  }
  private base(appId: string, userId: string): string {
    return this.prefix + ":" + encodeURIComponent(appId) + ":" + encodeURIComponent(userId);
  }
  async heartbeat(appId: string, userId: string, now: Date, expiresAt: Date): Promise<void> {
    const base = this.base(appId, userId);
    const ttl = Math.max(1, expiresAt.getTime() - now.getTime());
    const retention = 30 * 24 * 60 * 60 * 1000;
    const previous = await this.redis.get(base + ":record");
    const visible = previous ? (JSON.parse(previous) as { visible?: boolean }).visible !== false : true;
    const record = { userId, lastSeenAt: now.toISOString(), expiresAt: expiresAt.toISOString(), visible };
    await this.redis.set(base + ":record", JSON.stringify(record), { PX: retention });
    await this.redis.set(base + ":online", "1", { PX: ttl });
  }
  async setOffline(appId: string, userId: string, _now: Date): Promise<void> {
    await this.redis.del(this.base(appId, userId) + ":online");
  }
  async setVisibility(appId: string, userId: string, visible: boolean): Promise<void> {
    const key = this.base(appId, userId) + ":record";
    const raw = await this.redis.get(key);
    const record = raw ? JSON.parse(raw) as Record<string, unknown> : {
      userId, lastSeenAt: new Date(0).toISOString(), expiresAt: null,
    };
    await this.redis.set(key, JSON.stringify({ ...record, visible }), { PX: 30 * 24 * 60 * 60 * 1000 });
  }
  async get(appId: string, userId: string, _now: Date): Promise<PresenceRecord | null> {
    const base = this.base(appId, userId);
    const raw = await this.redis.get(base + ":record");
    if (!raw) return null;
    const record = JSON.parse(raw) as { userId: string; lastSeenAt: string; expiresAt: string | null; visible?: boolean };
    const online = await this.redis.get(base + ":online");
    return Object.freeze({
      userId: record.userId,
      status: online === "1" ? "online" : "offline",
      lastSeenAt: new Date(record.lastSeenAt),
      expiresAt: online === "1" && record.expiresAt ? new Date(record.expiresAt) : null,
      visible: record.visible !== false,
    });
  }
  async getMany(appId: string, userIds: readonly string[], now: Date): Promise<readonly PresenceRecord[]> {
    const values = await Promise.all(userIds.map(userId => this.get(appId, userId, now)));
    return Object.freeze(values.filter((value): value is PresenceRecord => value !== null && value.visible));
  }
}

export function createPresenceModule(options: {
  readonly store: PresenceStore;
  readonly heartbeatTtlMs?: number;
  readonly now?: () => Date;
}): SocialModule<PresenceServices> {
  const ttl = options.heartbeatTtlMs ?? 60_000;
  if (!Number.isInteger(ttl) || ttl < 5_000 || ttl > 300_000) throw new PresenceError("INVALID_INPUT", "heartbeatTtlMs must be between 5000 and 300000.");
  const now = options.now ?? (() => new Date());
  return {
    name: "presence",
    register(context) {
      const appId = context.app.id;
      const assertActor = (actor: ActorContext) => {
        context.assertActor(actor);
        if (actor.appId !== appId) throw new PresenceError("INVALID_INPUT", "Actor belongs to another application.");
      };
      return {
        async heartbeat(actor) {
          assertActor(actor);
          const timestamp = now();
          await options.store.heartbeat(appId, actor.userId, timestamp, new Date(timestamp.getTime() + ttl));
          const result = await options.store.get(appId, actor.userId, timestamp);
          if (!result) throw new Error("Presence store did not return the heartbeat.");
          return result;
        },
        async goOffline(actor) {
          assertActor(actor);
          await options.store.setOffline(appId, actor.userId, now());
        },
        async setVisibility(actor, visible) {
          assertActor(actor);
          if (typeof visible !== "boolean") throw new PresenceError("INVALID_INPUT", "visible must be boolean.");
          await options.store.setVisibility(appId, actor.userId, visible);
        },
        async get(actor, userId) {
          assertActor(actor);
          if (!validId(userId)) throw new PresenceError("INVALID_INPUT", "userId must contain 1 to 128 characters.");
          const result = await options.store.get(appId, userId.trim(), now());
          return result?.visible ? result : null;
        },
        async getMany(actor, userIds) {
          assertActor(actor);
          if (!Array.isArray(userIds) || userIds.length > 200 || userIds.some(id => !validId(id))) {
            throw new PresenceError("INVALID_INPUT", "userIds must contain at most 200 valid user IDs.");
          }
          return options.store.getMany(appId, [...new Set(userIds.map(id => id.trim()))], now());
        },
      };
    },
  };
}
