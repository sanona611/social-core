import { randomUUID } from "node:crypto";
import type { ActorContext, DatabaseAdapter, SocialModule, TenantTransaction } from "@social-core/core-foundation";

export interface ActivityEvent {
  readonly id: string;
  readonly actorUserId: string;
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly visibility: "friends" | "private";
  readonly createdAt: Date;
}
export interface PublishActivityInput {
  readonly type: string;
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly visibility?: "friends" | "private";
  readonly idempotencyKey: string;
}
export interface ActivityFeedOptions { readonly limit?: number; readonly before?: string; }
export interface ActivityFeedServices {
  publish(actor: ActorContext, input: PublishActivityInput): Promise<ActivityEvent>;
  list(actor: ActorContext, options?: ActivityFeedOptions): Promise<readonly ActivityEvent[]>;
}
export class ActivityFeedError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "NOT_AVAILABLE" | "IDEMPOTENCY_CONFLICT", message: string) {
    super(message); this.name = "ActivityFeedError";
  }
}
interface EventRow {
  event_id: string; actor_user_id: string; event_type: string; payload: Record<string, unknown>;
  visibility: "friends" | "private"; created_at: Date | string;
}
const validId = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.trim().length <= 128;
const mapEvent = (r: EventRow): ActivityEvent => Object.freeze({
  id: r.event_id, actorUserId: r.actor_user_id, type: r.event_type,
  payload: Object.freeze(r.payload), visibility: r.visibility, createdAt: new Date(r.created_at),
});
const encodeCursor = (createdAt: Date, id: string): string =>
  Buffer.from(JSON.stringify({ t: createdAt.toISOString(), id }), "utf8").toString("base64url");
const decodeCursor = (cursor: string): { date: string; id: string } => {
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { t?: unknown; id?: unknown };
    if (typeof v.t !== "string" || !Number.isFinite(Date.parse(v.t)) || !validId(v.id)) throw new Error();
    return { date: new Date(v.t).toISOString(), id: v.id };
  } catch { throw new ActivityFeedError("INVALID_INPUT", "before must be a valid activity cursor."); }
};
const pageLimit = (v: number | undefined): number => {
  const n = v ?? 20;
  if (!Number.isInteger(n) || n < 1 || n > 100) throw new ActivityFeedError("INVALID_INPUT", "limit must be between 1 and 100.");
  return n;
};
const lockKey = async (tx: TenantTransaction, appId: string, userId: string, key: string): Promise<void> => {
  await tx.query({ text: "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", values: [appId + ":activity:" + userId + ":" + key] });
};

export function createActivityFeedModule(config: { readonly database: DatabaseAdapter }): SocialModule<ActivityFeedServices> {
  return {
    name: "activity-feed",
    dependencies: ["friendships"],
    register(context) {
      const appId = context.app.id;
      const assertActor = (actor: ActorContext): void => {
        context.assertActor(actor);
        if (actor.appId !== appId) throw new ActivityFeedError("INVALID_INPUT", "Actor belongs to another application.");
      };
      return {
        async publish(actor, input) {
          assertActor(actor);
          if (!input || typeof input !== "object" || typeof input.type !== "string" ||
              !/^[a-z][a-z0-9_.-]{0,63}$/.test(input.type) || !validId(input.idempotencyKey) ||
              (input.visibility !== undefined && input.visibility !== "friends" && input.visibility !== "private") ||
              (input.payload !== undefined && (!input.payload || typeof input.payload !== "object" || Array.isArray(input.payload)))) {
            throw new ActivityFeedError("INVALID_INPUT", "Activity input is invalid.");
          }
          const payload = input.payload ?? {};
          if (Buffer.byteLength(JSON.stringify(payload), "utf8") > 8192) throw new ActivityFeedError("INVALID_INPUT", "Activity payload exceeds 8192 bytes.");
          const key = input.idempotencyKey.trim();
          return config.database.transaction(appId, async tx => {
            await lockKey(tx, appId, actor.userId, key);
            const existing = await tx.query<EventRow>({
              text: "SELECT event_id,actor_user_id,event_type,payload,visibility,created_at FROM public.social_activity_events WHERE app_id=$1 AND actor_user_id=$2 AND idempotency_key=$3",
              values: [tx.appId, actor.userId, key],
            });
            if (existing.rows[0]) {
              const row = existing.rows[0];
              if (row.event_type !== input.type || JSON.stringify(row.payload) !== JSON.stringify(payload) || row.visibility !== (input.visibility ?? "friends")) {
                throw new ActivityFeedError("IDEMPOTENCY_CONFLICT", "Idempotency key was already used for a different activity.");
              }
              return mapEvent(row);
            }
            const inserted = await tx.query<EventRow>({
              text: "INSERT INTO public.social_activity_events(app_id,event_id,actor_user_id,event_type,payload,visibility,idempotency_key) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7) RETURNING event_id,actor_user_id,event_type,payload,visibility,created_at",
              values: [tx.appId, randomUUID(), actor.userId, input.type, JSON.stringify(payload), input.visibility ?? "friends", key],
            });
            if (!inserted.rows[0]) throw new Error("Activity persistence returned no row.");
            return mapEvent(inserted.rows[0]);
          });
        },
        async list(actor, options = {}) {
          assertActor(actor);
          const limit = pageLimit(options.limit);
          const cursor = options.before === undefined ? null : decodeCursor(options.before);
          return config.database.transaction(appId, async tx => {
            const result = await tx.query<EventRow>({
              text: `SELECT e.event_id,e.actor_user_id,e.event_type,e.payload,e.visibility,e.created_at
                FROM public.social_activity_events e
                WHERE e.app_id=$1 AND e.visibility='friends'
                  AND (e.actor_user_id=$2 OR (
                    EXISTS (SELECT 1 FROM public.social_friendships f
                      WHERE f.app_id=e.app_id AND f.status='accepted'
                        AND f.least_user_id=LEAST($2,e.actor_user_id) AND f.greatest_user_id=GREATEST($2,e.actor_user_id))
                    AND NOT EXISTS (SELECT 1 FROM public.social_user_blocks b
                      WHERE b.app_id=e.app_id AND ((b.blocker_id=$2 AND b.blocked_id=e.actor_user_id)
                        OR (b.blocker_id=e.actor_user_id AND b.blocked_id=$2)))
                  ))
                  AND ($3::timestamptz IS NULL OR (e.created_at,e.event_id)<($3::timestamptz,$4::text))
                ORDER BY e.created_at DESC,e.event_id DESC LIMIT $5`,
              values: [tx.appId, actor.userId, cursor?.date ?? null, cursor?.id ?? null, limit],
            });
            return Object.freeze(result.rows.map(mapEvent));
          }, { readOnly: true });
        },
      };
    },
  };
}

export function createActivityCursor(event: ActivityEvent): string {
  return encodeCursor(event.createdAt, event.id);
}
