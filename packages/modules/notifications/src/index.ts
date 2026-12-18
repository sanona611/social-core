import { randomUUID } from "node:crypto";
import type { ActorContext, DatabaseAdapter, SocialModule } from "@social-core/core-foundation";

export interface Notification {
  readonly id: string;
  readonly recipientUserId: string;
  readonly actorUserId: string | null;
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
  readonly readAt: Date | null;
}
export interface CreateNotificationInput {
  readonly recipientUserId: string;
  readonly type: string;
  readonly payload?: Readonly<Record<string, unknown>>;
}
export interface ListNotificationsOptions {
  readonly limit?: number;
  readonly before?: string;
  readonly unreadOnly?: boolean;
}
export interface NotificationsServices {
  create(actor: ActorContext, input: CreateNotificationInput): Promise<Notification>;
  list(actor: ActorContext, options?: ListNotificationsOptions): Promise<readonly Notification[]>;
  markRead(actor: ActorContext, notificationId: string): Promise<void>;
  markAllRead(actor: ActorContext): Promise<number>;
  delete(actor: ActorContext, notificationId: string): Promise<void>;
}
export class NotificationError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "NOT_FOUND", message: string) {
    super(message); this.name = "NotificationError";
  }
}
interface NotificationRow {
  notification_id: string; recipient_user_id: string; actor_user_id: string | null;
  type: string; payload: Record<string, unknown>; created_at: Date | string; read_at: Date | string | null;
}
const validId = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.trim().length <= 128;
const mapRow = (r: NotificationRow): Notification => Object.freeze({
  id: r.notification_id, recipientUserId: r.recipient_user_id, actorUserId: r.actor_user_id,
  type: r.type, payload: Object.freeze({ ...r.payload }),
  createdAt: new Date(r.created_at), readAt: r.read_at === null ? null : new Date(r.read_at),
});
const validatePayload = (payload: unknown): Readonly<Record<string, unknown>> => {
  if (payload === undefined) return Object.freeze({});
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new NotificationError("INVALID_INPUT", "payload must be an object.");
  let encoded: string;
  try { encoded = JSON.stringify(payload); } catch { throw new NotificationError("INVALID_INPUT", "payload must be JSON serializable."); }
  if (encoded.length > 8192) throw new NotificationError("INVALID_INPUT", "payload must not exceed 8192 characters.");
  return Object.freeze(JSON.parse(encoded) as Record<string, unknown>);
};

export function createNotificationsModule(config: { readonly database: DatabaseAdapter }): SocialModule<NotificationsServices> {
  return {
    name: "notifications",
    register(context) {
      const appId = context.app.id;
      const assertActor = (actor: ActorContext) => {
        context.assertActor(actor);
        if (actor.appId !== appId) throw new NotificationError("INVALID_INPUT", "Actor belongs to another application.");
      };
      return {
        async create(actor, input) {
          assertActor(actor);
          if (!input || !validId(input.recipientUserId) || typeof input.type !== "string" || !/^[a-z][a-z0-9_.-]{0,63}$/.test(input.type)) {
            throw new NotificationError("INVALID_INPUT", "recipientUserId or type is invalid.");
          }
          const payload = validatePayload(input.payload);
          return config.database.transaction(appId, async tx => {
            const result = await tx.query<NotificationRow>({
              text: "INSERT INTO public.social_notifications(app_id,notification_id,recipient_user_id,actor_user_id,type,payload) VALUES($1,$2,$3,$4,$5,$6::jsonb) RETURNING notification_id,recipient_user_id,actor_user_id,type,payload,created_at,read_at",
              values: [tx.appId, randomUUID(), input.recipientUserId.trim(), actor.userId, input.type, JSON.stringify(payload)],
            });
            if (!result.rows[0]) throw new Error("Notification persistence returned no row.");
            return mapRow(result.rows[0]);
          });
        },
        async list(actor, options = {}) {
          assertActor(actor);
          const limit = options.limit ?? 20;
          if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new NotificationError("INVALID_INPUT", "limit must be between 1 and 100.");
          if (options.before !== undefined && (typeof options.before !== "string" || !Number.isFinite(Date.parse(options.before)))) throw new NotificationError("INVALID_INPUT", "before must be a valid ISO timestamp.");
          if (options.unreadOnly !== undefined && typeof options.unreadOnly !== "boolean") throw new NotificationError("INVALID_INPUT", "unreadOnly must be boolean.");
          return config.database.transaction(appId, async tx => {
                const result = await tx.query<NotificationRow>({
                  text: "SELECT notification_id,recipient_user_id,actor_user_id,type,payload,created_at,read_at FROM public.social_notifications WHERE app_id=$1 AND recipient_user_id=$2 AND ($3::boolean = false OR read_at IS NULL) AND ($4::timestamptz IS NULL OR created_at < $4) ORDER BY created_at DESC, notification_id DESC LIMIT $5",
                  values: [tx.appId, actor.userId, options.unreadOnly ?? false, options.before ?? null, limit],
                });
                return Object.freeze(result.rows.map(mapRow));
              }, { readOnly: true });
        },
        async markRead(actor, notificationId) {
          assertActor(actor);
          if (!validId(notificationId)) throw new NotificationError("INVALID_INPUT", "notificationId is invalid.");
          await config.database.transaction(appId, async tx => {
            const result = await tx.query({ text: "UPDATE public.social_notifications SET read_at=COALESCE(read_at,now()) WHERE app_id=$1 AND notification_id=$2 AND recipient_user_id=$3", values: [tx.appId, notificationId.trim(), actor.userId] });
            if (result.rowCount !== 1) throw new NotificationError("NOT_FOUND", "Notification was not found.");
          });
        },
        async markAllRead(actor) {
          assertActor(actor);
          return config.database.transaction(appId, async tx => {
            const result = await tx.query({ text: "UPDATE public.social_notifications SET read_at=now() WHERE app_id=$1 AND recipient_user_id=$2 AND read_at IS NULL", values: [tx.appId, actor.userId] });
            return result.rowCount;
          });
        },
        async delete(actor, notificationId) {
          assertActor(actor);
          if (!validId(notificationId)) throw new NotificationError("INVALID_INPUT", "notificationId is invalid.");
          await config.database.transaction(appId, async tx => {
            const result = await tx.query({ text: "DELETE FROM public.social_notifications WHERE app_id=$1 AND notification_id=$2 AND recipient_user_id=$3", values: [tx.appId, notificationId.trim(), actor.userId] });
            if (result.rowCount !== 1) throw new NotificationError("NOT_FOUND", "Notification was not found.");
          });
        },
      };
    },
  };
}
