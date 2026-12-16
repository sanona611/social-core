import type { Pool } from "pg";
import type { AppId } from "../identity/identity.types.js";

export interface AdminMessageRow {
  readonly messageId: string;
  readonly conversationId: string;
  readonly senderId: string;
  readonly senderName: string;
  readonly telegramId: string | null;
  readonly socialUsername: string | null;
  readonly telegramUsername: string | null;
  readonly body: string;
  readonly createdAt: Date;
}
export interface AdminConversationRow {
  readonly conversationId: string;
  readonly participantOneId: string;
  readonly participantOneName: string;
  readonly participantOneTelegramId: string | null;
  readonly participantOneTelegramUsername: string | null;
  readonly participantTwoId: string;
  readonly participantTwoName: string;
  readonly participantTwoTelegramId: string | null;
  readonly participantTwoTelegramUsername: string | null;
  readonly lastMessage: string | null;
  readonly lastMessageAt: Date | null;
  readonly messageCount: number;
  readonly updatedAt: Date;
}
export interface AdminPage<T> { readonly items: readonly T[]; readonly limit: number; readonly offset: number; }

function pagination(limit = 50, offset = 0): { limit: number; offset: number } {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
    throw new TypeError("Admin pagination must use limit 1-100 and a non-negative offset.");
  }
  return { limit, offset };
}

/**
 * Read-only operational queries. This facade is trusted server-side only and
 * must never be mounted directly on tenant-facing routes.
 */
export class SocialCoreAdminMonitoring {
  constructor(private readonly pool: Pool) {}

  async listMessages(input: {
    appId: AppId; limit?: number; offset?: number; search?: string;
    from?: Date; to?: Date;
  }): Promise<AdminPage<AdminMessageRow>> {
    const page = pagination(input.limit, input.offset);
    const search = input.search?.trim() || null;
    const result = await this.pool.query(
      `SELECT m.message_id, m.conversation_id, m.sender_id,
              COALESCE(NULLIF(p.display_name, ''), NULLIF(p.username, ''), m.sender_id) AS sender_name,
              e.subject AS telegram_id, p.username AS social_username,
              NULL::text AS telegram_username, m.body, m.created_at
       FROM social_messages m
       LEFT JOIN social_app_profiles p ON p.app_id=m.app_id AND p.app_user_id=m.sender_id
       LEFT JOIN social_external_identities e
         ON e.app_id=m.app_id AND e.app_user_id=m.sender_id
        AND e.provider='telegram' AND e.issuer='https://telegram.org'
       WHERE m.app_id=$1
         AND ($2::text IS NULL OR m.body ILIKE '%' || $2 || '%'
              OR p.username ILIKE '%' || $2 || '%'
              OR p.display_name ILIKE '%' || $2 || '%'
              OR e.subject ILIKE '%' || $2 || '%')
         AND ($3::timestamptz IS NULL OR m.created_at >= $3)
         AND ($4::timestamptz IS NULL OR m.created_at <= $4)
       ORDER BY m.created_at DESC, m.message_sequence DESC
       LIMIT $5 OFFSET $6`,
      [input.appId, search, input.from ?? null, input.to ?? null, page.limit, page.offset],
    );
    return { items: result.rows.map((row: any) => ({
      messageId: row.message_id, conversationId: row.conversation_id, senderId: row.sender_id,
      senderName: row.sender_name, telegramId: row.telegram_id,
      socialUsername: row.social_username, telegramUsername: row.telegram_username,
      body: row.body, createdAt: row.created_at,
    })), ...page };
  }

  async listConversations(input: { appId: AppId; limit?: number; offset?: number; search?: string }): Promise<AdminPage<AdminConversationRow>> {
    const page = pagination(input.limit, input.offset);
    const search = input.search?.trim() || null;
    const result = await this.pool.query(
      `SELECT c.conversation_id, c.participant_one_id, c.participant_two_id,
          COALESCE(NULLIF(p1.display_name,''), NULLIF(p1.username,''), c.participant_one_id) AS participant_one_name,
          e1.subject AS participant_one_telegram_id, NULL::text AS participant_one_telegram_username,
          COALESCE(NULLIF(p2.display_name,''), NULLIF(p2.username,''), c.participant_two_id) AS participant_two_name,
          e2.subject AS participant_two_telegram_id, NULL::text AS participant_two_telegram_username,
          lm.body AS last_message, lm.created_at AS last_message_at,
          COALESCE(mc.message_count,0)::int AS message_count, c.updated_at
       FROM social_conversations c
       LEFT JOIN social_app_profiles p1 ON p1.app_id=c.app_id AND p1.app_user_id=c.participant_one_id
       LEFT JOIN social_app_profiles p2 ON p2.app_id=c.app_id AND p2.app_user_id=c.participant_two_id
       LEFT JOIN social_external_identities e1 ON e1.app_id=c.app_id AND e1.app_user_id=c.participant_one_id AND e1.provider='telegram' AND e1.issuer='https://telegram.org'
       LEFT JOIN social_external_identities e2 ON e2.app_id=c.app_id AND e2.app_user_id=c.participant_two_id AND e2.provider='telegram' AND e2.issuer='https://telegram.org'
       LEFT JOIN LATERAL (SELECT body, created_at FROM social_messages m WHERE m.app_id=c.app_id AND m.conversation_id=c.conversation_id ORDER BY message_sequence DESC LIMIT 1) lm ON true
       LEFT JOIN LATERAL (SELECT count(*) AS message_count FROM social_messages m WHERE m.app_id=c.app_id AND m.conversation_id=c.conversation_id) mc ON true
       WHERE c.app_id=$1 AND ($2::text IS NULL OR
         p1.username ILIKE '%'||$2||'%' OR p1.display_name ILIKE '%'||$2||'%' OR e1.subject ILIKE '%'||$2||'%' OR
         p2.username ILIKE '%'||$2||'%' OR p2.display_name ILIKE '%'||$2||'%' OR e2.subject ILIKE '%'||$2||'%')
       ORDER BY c.updated_at DESC LIMIT $3 OFFSET $4`,
      [input.appId, search, page.limit, page.offset],
    );
    return { items: result.rows.map((row: any) => ({
      conversationId: row.conversation_id, participantOneId: row.participant_one_id,
      participantOneName: row.participant_one_name, participantOneTelegramId: row.participant_one_telegram_id,
      participantOneTelegramUsername: row.participant_one_telegram_username,
      participantTwoId: row.participant_two_id, participantTwoName: row.participant_two_name,
      participantTwoTelegramId: row.participant_two_telegram_id,
      participantTwoTelegramUsername: row.participant_two_telegram_username,
      lastMessage: row.last_message, lastMessageAt: row.last_message_at,
      messageCount: row.message_count, updatedAt: row.updated_at,
    })), ...page };
  }
}
