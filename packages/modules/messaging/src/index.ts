import { randomUUID } from "node:crypto";
import type { ActorContext, DatabaseAdapter, SocialModule, TenantTransaction } from "@social-core/core-foundation";

export interface Message {
  readonly id: string;
  readonly conversationId: string;
  readonly senderUserId: string;
  readonly recipientUserId: string;
  readonly body: string;
  readonly createdAt: Date;
}
export interface Conversation {
  readonly id: string;
  readonly participantUserIds: readonly [string, string];
  readonly lastMessageAt: Date | null;
  readonly lastMessagePreview: string | null;
}
export interface SendMessageInput {
  readonly recipientUserId: string;
  readonly body: string;
  readonly idempotencyKey: string;
}
export interface MessagePageOptions {
  readonly limit?: number;
  readonly before?: string;
}
export interface MessagingServices {
  getOrCreateConversation(actor: ActorContext, participantUserId: string): Promise<Conversation>;
  send(actor: ActorContext, input: SendMessageInput): Promise<Message>;
  listConversations(actor: ActorContext, options?: { readonly limit?: number; readonly before?: string }): Promise<readonly Conversation[]>;
  listMessages(actor: ActorContext, conversationId: string, options?: MessagePageOptions): Promise<readonly Message[]>;
}
export class MessagingError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "NOT_AVAILABLE" | "NOT_FOUND" | "IDEMPOTENCY_CONFLICT", message: string) {
    super(message); this.name = "MessagingError";
  }
}
interface MessageRow {
  message_id: string; conversation_id: string; sender_id: string; recipient_id: string;
  body: string; created_at: Date | string;
}
interface ConversationRow {
  conversation_id: string; participant_low: string; participant_high: string;
  last_message_at: Date | string | null; last_message_preview: string | null;
}
const validId = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.trim().length <= 128;
const asDate = (v: Date | string): Date => new Date(v);
const mapMessage = (r: MessageRow): Message => Object.freeze({
  id: r.message_id, conversationId: r.conversation_id, senderUserId: r.sender_id,
  recipientUserId: r.recipient_id, body: r.body, createdAt: asDate(r.created_at),
});
const mapConversation = (r: ConversationRow): Conversation => Object.freeze({
  id: r.conversation_id,
  participantUserIds: Object.freeze([r.participant_low, r.participant_high]) as readonly [string, string],
  lastMessageAt: r.last_message_at === null ? null : asDate(r.last_message_at),
  lastMessagePreview: r.last_message_preview,
});
const encodeCursor = (date: Date, id: string): string => Buffer.from(JSON.stringify({ t: date.toISOString(), id }), "utf8").toString("base64url");
const decodeCursor = (cursor: string): { date: string; id: string } => {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { t?: unknown; id?: unknown };
    if (typeof value.t !== "string" || !Number.isFinite(Date.parse(value.t)) || !validId(value.id)) throw new Error();
    return { date: new Date(value.t).toISOString(), id: value.id };
  } catch { throw new MessagingError("INVALID_INPUT", "before must be a valid messaging cursor."); }
};
const pageLimit = (limit: number | undefined): number => {
  const value = limit ?? 20;
  if (!Number.isInteger(value) || value < 1 || value > 100) throw new MessagingError("INVALID_INPUT", "limit must be between 1 and 100.");
  return value;
};
const pairLock = async (tx: TenantTransaction, appId: string, a: string, b: string): Promise<void> => {
  await tx.query({ text: "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", values: [appId + ":" + [a, b].sort().join(":")] });
};
const idempotencyLock = async (tx: TenantTransaction, appId: string, senderId: string, key: string): Promise<void> => {
  await tx.query({
    text: "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
    values: [appId + ":message-key:" + senderId + ":" + key],
  });
};
const assertPairAvailable = async (tx: TenantTransaction, a: string, b: string): Promise<void> => {
  const result = await tx.query<{ accepted: boolean; blocked: boolean; account_restricted: boolean }>({
    text: `SELECT
      EXISTS (SELECT 1 FROM public.social_friendships f WHERE f.app_id=$1 AND f.status='accepted' AND f.least_user_id=LEAST($2,$3) AND f.greatest_user_id=GREATEST($2,$3)) AS accepted,
      EXISTS (SELECT 1 FROM public.social_user_blocks b WHERE b.app_id=$1 AND ((b.blocker_id=$2 AND b.blocked_id=$3) OR (b.blocker_id=$3 AND b.blocked_id=$2))) AS blocked,
      EXISTS (SELECT 1 FROM public.social_moderation_restrictions r WHERE r.app_id=$1
        AND r.target_user_id IN ($2,$3) AND r.restriction_type='account' AND r.revoked_at IS NULL
        AND (r.expires_at IS NULL OR r.expires_at>now())) AS account_restricted`,
    values: [tx.appId, a, b],
  });
  if (result.rows[0]?.accepted !== true || result.rows[0]?.blocked === true || result.rows[0]?.account_restricted === true) {
    throw new MessagingError("NOT_AVAILABLE", "Messaging is unavailable for this relationship.");
  }
};

const assertSenderNotRestricted = async (tx: TenantTransaction, senderId: string): Promise<void> => {
  const result = await tx.query<{ restricted: boolean }>({
    text: `SELECT EXISTS (SELECT 1 FROM public.social_moderation_restrictions
      WHERE app_id=$1 AND target_user_id=$2 AND restriction_type='messaging'
        AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now())) AS restricted`,
    values: [tx.appId, senderId],
  });
  if (result.rows[0]?.restricted === true) throw new MessagingError("NOT_AVAILABLE", "Messaging is unavailable for this account.");
};

export function createMessagingModule(config: { readonly database: DatabaseAdapter }): SocialModule<MessagingServices> {
  return {
    name: "messaging",
    dependencies: ["friendships"],
    register(context) {
      const appId = context.app.id;
      const assertActor = (actor: ActorContext): void => {
        context.assertActor(actor);
        if (actor.appId !== appId) throw new MessagingError("INVALID_INPUT", "Actor belongs to another application.");
      };
      const assertTarget = (actor: ActorContext, target: string): string => {
        if (!validId(target)) throw new MessagingError("INVALID_INPUT", "participantUserId is invalid.");
        const normalized = target.trim();
        if (normalized === actor.userId) throw new MessagingError("INVALID_INPUT", "A conversation requires two distinct users.");
        return normalized;
      };
      const loadConversation = async (tx: TenantTransaction, actorId: string, conversationId: string): Promise<ConversationRow> => {
        const found = await tx.query<ConversationRow>({
          text: "SELECT conversation_id,participant_low,participant_high,last_message_at,last_message_preview FROM public.social_conversations WHERE app_id=$1 AND conversation_id=$2 AND (participant_low=$3 OR participant_high=$3)",
          values: [tx.appId, conversationId, actorId],
        });
        const row = found.rows[0];
        if (!row) throw new MessagingError("NOT_FOUND", "Conversation was not found.");
        await assertPairAvailable(tx, row.participant_low, row.participant_high);
        return row;
      };
      return {
        async getOrCreateConversation(actor, participantUserId) {
          assertActor(actor);
          const target = assertTarget(actor, participantUserId);
          return config.database.transaction(appId, async tx => {
            await pairLock(tx, appId, actor.userId, target);
            await assertPairAvailable(tx, actor.userId, target);
            const low = [actor.userId, target].sort()[0]!;
            const high = [actor.userId, target].sort()[1]!;
            const result = await tx.query<ConversationRow>({
              text: `INSERT INTO public.social_conversations(app_id,conversation_id,participant_low,participant_high)
                VALUES($1,$2,$3,$4) ON CONFLICT(app_id,participant_low,participant_high)
                DO UPDATE SET participant_low=EXCLUDED.participant_low
                RETURNING conversation_id,participant_low,participant_high,last_message_at,last_message_preview`,
              values: [tx.appId, randomUUID(), low, high],
            });
            if (!result.rows[0]) throw new Error("Conversation persistence returned no row.");
            return mapConversation(result.rows[0]);
          });
        },
        async send(actor, input) {
          assertActor(actor);
          if (!input || !validId(input.recipientUserId) || typeof input.body !== "string" || typeof input.idempotencyKey !== "string") {
            throw new MessagingError("INVALID_INPUT", "Message input is invalid.");
          }
          const target = assertTarget(actor, input.recipientUserId);
          const body = input.body.trim();
          const key = input.idempotencyKey.trim();
          if (body.length < 1 || body.length > 4000) throw new MessagingError("INVALID_INPUT", "body must contain 1 to 4000 characters.");
          if (key.length < 1 || key.length > 128 || /[\u0000-\u001f\u007f]/.test(key)) throw new MessagingError("INVALID_INPUT", "idempotencyKey must contain 1 to 128 printable characters.");
          return config.database.transaction(appId, async tx => {
            await assertSenderNotRestricted(tx, actor.userId);
            await idempotencyLock(tx, appId, actor.userId, key);
            const prior = await tx.query<MessageRow>({
              text: "SELECT message_id,conversation_id,sender_id,recipient_id,CASE WHEN moderation_removed_at IS NULL THEN body ELSE '[message removed]' END AS body,created_at FROM public.social_messages WHERE app_id=$1 AND sender_id=$2 AND idempotency_key=$3",
              values: [tx.appId, actor.userId, key],
            });
            if (prior.rows[0]) {
              const existing = prior.rows[0];
              if (existing.recipient_id !== target || existing.body !== body) throw new MessagingError("IDEMPOTENCY_CONFLICT", "Idempotency key was already used for a different message.");
              return mapMessage(existing);
            }
            await pairLock(tx, appId, actor.userId, target);
            await assertPairAvailable(tx, actor.userId, target);
            const low = [actor.userId, target].sort()[0]!;
            const high = [actor.userId, target].sort()[1]!;
            const conversationResult = await tx.query<ConversationRow>({
              text: `INSERT INTO public.social_conversations(app_id,conversation_id,participant_low,participant_high)
                VALUES($1,$2,$3,$4) ON CONFLICT(app_id,participant_low,participant_high)
                DO UPDATE SET participant_low=EXCLUDED.participant_low
                RETURNING conversation_id,participant_low,participant_high,last_message_at,last_message_preview`,
              values: [tx.appId, randomUUID(), low, high],
            });
            const conversation = conversationResult.rows[0];
            if (!conversation) throw new Error("Conversation persistence returned no row.");
            const inserted = await tx.query<MessageRow>({
              text: `INSERT INTO public.social_messages(app_id,message_id,conversation_id,sender_id,recipient_id,body,idempotency_key)
                VALUES($1,$2,$3,$4,$5,$6,$7)
                RETURNING message_id,conversation_id,sender_id,recipient_id,body,created_at`,
              values: [tx.appId, randomUUID(), conversation.conversation_id, actor.userId, target, body, key],
            });
            const message = inserted.rows[0];
            if (!message) throw new Error("Message persistence returned no row.");
            await tx.query({
              text: "UPDATE public.social_conversations SET last_message_at=$3,last_message_preview=$4,updated_at=now() WHERE app_id=$1 AND conversation_id=$2",
              values: [tx.appId, conversation.conversation_id, message.created_at, body.slice(0, 160)],
            });
            return mapMessage(message);
          });
        },
        async listConversations(actor, options = {}) {
          assertActor(actor);
          const limit = pageLimit(options.limit);
          const cursor = options.before === undefined ? null : decodeCursor(options.before);
          return config.database.transaction(appId, async tx => {
            const result = await tx.query<ConversationRow>({
              text: `SELECT c.conversation_id,c.participant_low,c.participant_high,c.last_message_at,
                  CASE WHEN EXISTS (SELECT 1 FROM public.social_messages m WHERE m.app_id=c.app_id
                    AND m.conversation_id=c.conversation_id AND m.created_at=c.last_message_at
                    AND m.moderation_removed_at IS NOT NULL) THEN '[message removed]' ELSE c.last_message_preview END AS last_message_preview
                FROM public.social_conversations c
                WHERE c.app_id=$1 AND (c.participant_low=$2 OR c.participant_high=$2)
                  AND EXISTS (
                    SELECT 1 FROM public.social_friendships f WHERE f.app_id=$1 AND f.status='accepted'
                    AND f.least_user_id=c.participant_low AND f.greatest_user_id=c.participant_high)
                  AND NOT EXISTS (SELECT 1 FROM public.social_user_blocks b WHERE b.app_id=$1 AND
                    ((b.blocker_id=c.participant_low AND b.blocked_id=c.participant_high) OR (b.blocker_id=c.participant_high AND b.blocked_id=c.participant_low)))
                  AND ($3::timestamptz IS NULL OR (c.last_message_at,c.conversation_id)<($3,$4))
                ORDER BY c.last_message_at DESC NULLS LAST,c.conversation_id DESC LIMIT $5`,
              values: [tx.appId, actor.userId, cursor?.date ?? null, cursor?.id ?? null, limit],
            });
            return Object.freeze(result.rows.map(mapConversation));
          }, { readOnly: true });
        },
        async listMessages(actor, conversationId, options = {}) {
          assertActor(actor);
          if (!validId(conversationId)) throw new MessagingError("INVALID_INPUT", "conversationId is invalid.");
          const limit = pageLimit(options.limit);
          const cursor = options.before === undefined ? null : decodeCursor(options.before);
          return config.database.transaction(appId, async tx => {
            const conversation = await loadConversation(tx, actor.userId, conversationId.trim());
            const result = await tx.query<MessageRow>({
              text: `SELECT message_id,conversation_id,sender_id,recipient_id,
                CASE WHEN moderation_removed_at IS NULL THEN body ELSE '[message removed]' END AS body,created_at
                FROM public.social_messages
                WHERE app_id=$1 AND conversation_id=$2 AND (sender_id=$3 OR recipient_id=$3)
                  AND ($4::timestamptz IS NULL OR (created_at,message_id)<($4,$5))
                ORDER BY created_at DESC,message_id DESC LIMIT $6`,
              values: [tx.appId, conversation.conversation_id, actor.userId, cursor?.date ?? null, cursor?.id ?? null, limit],
            });
            return Object.freeze(result.rows.map(mapMessage));
          }, { readOnly: true });
        },
      };
    },
  };
}

/** Build a cursor from the last item in a page for the next request. */
export function createMessageCursor(message: Pick<Message, "createdAt" | "id">): string {
  return encodeCursor(message.createdAt, message.id);
}
