import type { Pool } from "pg";
import type { AppId } from "../identity/identity.types.js";

export interface AdminUserRow {
  readonly appUserId: string; readonly displayName: string; readonly socialUsername: string | null;
  readonly telegramId: string | null; readonly telegramUsername: string | null; readonly updatedAt: Date;
}
export interface AdminMessageRow {
  readonly messageId: string; readonly conversationId: string; readonly senderId: string; readonly senderName: string;
  readonly telegramId: string | null; readonly socialUsername: string | null; readonly telegramUsername: string | null;
  readonly body: string; readonly createdAt: Date;
}
export interface AdminConversationRow {
  readonly conversationId: string; readonly participantOneId: string; readonly participantOneName: string;
  readonly participantOneTelegramId: string | null; readonly participantOneTelegramUsername: string | null;
  readonly participantTwoId: string; readonly participantTwoName: string;
  readonly participantTwoTelegramId: string | null; readonly participantTwoTelegramUsername: string | null;
  readonly lastMessage: string | null; readonly lastMessageAt: Date | null; readonly messageCount: number; readonly updatedAt: Date;
}
export interface AdminPage<T> { readonly items: readonly T[]; readonly limit: number; readonly offset: number }
export interface AdminUserDetails {
  readonly profile: AdminUserRow & { readonly bio: string | null; readonly createdAt: Date };
  readonly friends: readonly { readonly appUserId: string; readonly displayName: string; readonly socialUsername: string | null; readonly telegramUsername: string | null; readonly since: Date }[];
  readonly messages: readonly { readonly messageId: string; readonly conversationId: string; readonly senderId: string; readonly senderName: string; readonly otherUserId: string; readonly otherUserName: string; readonly body: string; readonly createdAt: Date }[];
  readonly stats: { readonly friendCount: number; readonly messageCount: number; readonly conversationCount: number };
}
function page(limit = 50, offset = 0) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) throw new TypeError("Invalid pagination");
  return { limit, offset };
}
const userName = "COALESCE(NULLIF(p.display_name,''),NULLIF(p.username,''),a.app_user_id)";
export class SocialCoreAdminMonitoring {
  constructor(private readonly pool: Pool) {}
  async listUsers(i: { appId: AppId; search?: string }): Promise<readonly AdminUserRow[]> {
    const r = await this.pool.query(`SELECT a.app_user_id,${userName} display_name,p.username social_username,e.subject telegram_id,t.telegram_username,COALESCE(t.updated_at,p.updated_at,a.created_at) updated_at FROM social_app_accounts a LEFT JOIN social_app_profiles p ON p.app_id=a.app_id AND p.app_user_id=a.app_user_id LEFT JOIN social_external_identities e ON e.app_id=a.app_id AND e.app_user_id=a.app_user_id AND e.provider='telegram' AND e.issuer='https://telegram.org' LEFT JOIN social_telegram_user_profiles t ON t.app_id=a.app_id AND t.app_user_id=a.app_user_id WHERE a.app_id=$1 AND ($2::text IS NULL OR p.display_name ILIKE '%'||$2||'%' OR p.username ILIKE '%'||$2||'%' OR t.telegram_username ILIKE '%'||$2||'%' OR e.subject ILIKE '%'||$2||'%') ORDER BY display_name,a.created_at`, [i.appId, i.search?.trim() || null]);
    return r.rows.map((x: any) => ({ appUserId:x.app_user_id, displayName:x.display_name, socialUsername:x.social_username, telegramId:x.telegram_id, telegramUsername:x.telegram_username, updatedAt:x.updated_at }));
  }
  async getUserDetails(i: { appId: AppId; userId: string }): Promise<AdminUserDetails | null> {
    const [pr, fr, mr, sr] = await Promise.all([
      this.pool.query(`SELECT a.app_user_id,${userName} display_name,p.username social_username,p.bio,e.subject telegram_id,t.telegram_username,COALESCE(t.updated_at,p.updated_at,a.created_at) updated_at,a.created_at FROM social_app_accounts a LEFT JOIN social_app_profiles p ON p.app_id=a.app_id AND p.app_user_id=a.app_user_id LEFT JOIN social_external_identities e ON e.app_id=a.app_id AND e.app_user_id=a.app_user_id AND e.provider='telegram' AND e.issuer='https://telegram.org' LEFT JOIN social_telegram_user_profiles t ON t.app_id=a.app_id AND t.app_user_id=a.app_user_id WHERE a.app_id=$1 AND a.app_user_id=$2`, [i.appId,i.userId]),
      this.pool.query(`SELECT f.updated_at since, a.app_user_id, ${userName} display_name,p.username social_username,t.telegram_username FROM social_friendships f JOIN social_app_accounts a ON a.app_id=f.app_id AND a.app_user_id=CASE WHEN f.requester_id=$2 THEN f.addressee_id ELSE f.requester_id END LEFT JOIN social_app_profiles p ON p.app_id=a.app_id AND p.app_user_id=a.app_user_id LEFT JOIN social_telegram_user_profiles t ON t.app_id=a.app_id AND t.app_user_id=a.app_user_id WHERE f.app_id=$1 AND f.status='accepted' AND (f.requester_id=$2 OR f.addressee_id=$2) ORDER BY f.updated_at DESC`, [i.appId,i.userId]),
      this.pool.query(`SELECT m.message_id,m.conversation_id,m.sender_id,COALESCE(NULLIF(sp.display_name,''),NULLIF(sp.username,''),m.sender_id) sender_name,CASE WHEN c.participant_one_id=$2 THEN c.participant_two_id ELSE c.participant_one_id END other_user_id,COALESCE(NULLIF(op.display_name,''),NULLIF(op.username,''),CASE WHEN c.participant_one_id=$2 THEN c.participant_two_id ELSE c.participant_one_id END) other_user_name,m.body,m.created_at FROM social_conversations c JOIN social_messages m ON m.app_id=c.app_id AND m.conversation_id=c.conversation_id LEFT JOIN social_app_profiles sp ON sp.app_id=m.app_id AND sp.app_user_id=m.sender_id LEFT JOIN social_app_profiles op ON op.app_id=c.app_id AND op.app_user_id=CASE WHEN c.participant_one_id=$2 THEN c.participant_two_id ELSE c.participant_one_id END WHERE c.app_id=$1 AND (c.participant_one_id=$2 OR c.participant_two_id=$2) ORDER BY m.message_sequence DESC LIMIT 100`, [i.appId,i.userId]),
      this.pool.query(`SELECT (SELECT count(*)::int FROM social_friendships f WHERE f.app_id=$1 AND f.status='accepted' AND (f.requester_id=$2 OR f.addressee_id=$2)) friend_count,(SELECT count(*)::int FROM social_messages m JOIN social_conversations c ON c.app_id=m.app_id AND c.conversation_id=m.conversation_id WHERE m.app_id=$1 AND (c.participant_one_id=$2 OR c.participant_two_id=$2)) message_count,(SELECT count(*)::int FROM social_conversations c WHERE c.app_id=$1 AND (c.participant_one_id=$2 OR c.participant_two_id=$2)) conversation_count`, [i.appId,i.userId])
    ]);
    if (!pr.rows[0]) return null;
    const x=pr.rows[0], messages=mr.rows.map((m:any)=>({messageId:m.message_id,conversationId:m.conversation_id,senderId:m.sender_id,senderName:m.sender_name,otherUserId:m.other_user_id,otherUserName:m.other_user_name,body:m.body,createdAt:m.created_at}));
    return {
      profile:{appUserId:x.app_user_id,displayName:x.display_name,socialUsername:x.social_username,telegramId:x.telegram_id,telegramUsername:x.telegram_username,bio:x.bio,updatedAt:x.updated_at,createdAt:x.created_at},
      friends:fr.rows.map((f:any)=>({appUserId:f.app_user_id,displayName:f.display_name,socialUsername:f.social_username,telegramUsername:f.telegram_username,since:f.since})),
      messages,
      stats:{friendCount:Number(sr.rows[0]?.friend_count??0),messageCount:Number(sr.rows[0]?.message_count??0),conversationCount:Number(sr.rows[0]?.conversation_count??0)}
    };
  }
  async listMessages(i:{appId:AppId;limit?:number;offset?:number;search?:string;searchField?:string;from?:Date;to?:Date;userId?:string}):Promise<AdminPage<AdminMessageRow>> {
    const pg=page(i.limit,i.offset),s=i.search?.trim()||null,u=i.userId||null;
    const r=await this.pool.query(`SELECT m.message_id,m.conversation_id,m.sender_id,COALESCE(NULLIF(p.display_name,''),NULLIF(p.username,''),m.sender_id) sender_name,e.subject telegram_id,p.username social_username,t.telegram_username,m.body,m.created_at FROM social_messages m LEFT JOIN social_app_profiles p ON p.app_id=m.app_id AND p.app_user_id=m.sender_id LEFT JOIN social_external_identities e ON e.app_id=m.app_id AND e.app_user_id=m.sender_id AND e.provider='telegram' AND e.issuer='https://telegram.org' LEFT JOIN social_telegram_user_profiles t ON t.app_id=m.app_id AND t.app_user_id=m.sender_id WHERE m.app_id=$1 AND ($2::text IS NULL OR m.body ILIKE '%'||$2||'%' OR p.username ILIKE '%'||$2||'%' OR p.display_name ILIKE '%'||$2||'%' OR e.subject ILIKE '%'||$2||'%' OR t.telegram_username ILIKE '%'||$2||'%') AND ($3::timestamptz IS NULL OR m.created_at >= $3) AND ($4::timestamptz IS NULL OR m.created_at <= $4) AND ($5::text IS NULL OR m.sender_id=$5) ORDER BY m.created_at DESC,m.message_sequence DESC LIMIT $6 OFFSET $7`,[i.appId,s,i.from??null,i.to??null,u,pg.limit,pg.offset]);
    return {items:r.rows.map((x:any)=>({messageId:x.message_id,conversationId:x.conversation_id,senderId:x.sender_id,senderName:x.sender_name,telegramId:x.telegram_id,socialUsername:x.social_username,telegramUsername:x.telegram_username,body:x.body,createdAt:x.created_at})),...pg};
  }
  async listConversations(i:{appId:AppId;limit?:number;offset?:number;search?:string;searchField?:string;userId?:string}):Promise<AdminPage<AdminConversationRow>> {
    const pg=page(i.limit,i.offset),s=i.search?.trim()||null,u=i.userId||null;
    const r=await this.pool.query(`SELECT c.conversation_id,c.participant_one_id,c.participant_two_id,COALESCE(NULLIF(p1.display_name,''),NULLIF(p1.username,''),c.participant_one_id) participant_one_name,e1.subject participant_one_telegram_id,t1.telegram_username participant_one_telegram_username,COALESCE(NULLIF(p2.display_name,''),NULLIF(p2.username,''),c.participant_two_id) participant_two_name,e2.subject participant_two_telegram_id,t2.telegram_username participant_two_telegram_username,lm.body last_message,lm.created_at last_message_at,COALESCE(mc.message_count,0)::int message_count,c.updated_at FROM social_conversations c LEFT JOIN social_app_profiles p1 ON p1.app_id=c.app_id AND p1.app_user_id=c.participant_one_id LEFT JOIN social_app_profiles p2 ON p2.app_id=c.app_id AND p2.app_user_id=c.participant_two_id LEFT JOIN social_external_identities e1 ON e1.app_id=c.app_id AND e1.app_user_id=c.participant_one_id AND e1.provider='telegram' AND e1.issuer='https://telegram.org' LEFT JOIN social_external_identities e2 ON e2.app_id=c.app_id AND e2.app_user_id=c.participant_two_id AND e2.provider='telegram' AND e2.issuer='https://telegram.org' LEFT JOIN social_telegram_user_profiles t1 ON t1.app_id=c.app_id AND t1.app_user_id=c.participant_one_id LEFT JOIN social_telegram_user_profiles t2 ON t2.app_id=c.app_id AND t2.app_user_id=c.participant_two_id LEFT JOIN LATERAL(SELECT body,created_at FROM social_messages m WHERE m.app_id=c.app_id AND m.conversation_id=c.conversation_id ORDER BY message_sequence DESC LIMIT 1)lm ON true LEFT JOIN LATERAL(SELECT count(*) message_count FROM social_messages m WHERE m.app_id=c.app_id AND m.conversation_id=c.conversation_id)mc ON true WHERE c.app_id=$1 AND ($2::text IS NULL OR p1.username ILIKE '%'||$2||'%' OR p1.display_name ILIKE '%'||$2||'%' OR e1.subject ILIKE '%'||$2||'%' OR t1.telegram_username ILIKE '%'||$2||'%' OR p2.username ILIKE '%'||$2||'%' OR p2.display_name ILIKE '%'||$2||'%' OR e2.subject ILIKE '%'||$2||'%' OR t2.telegram_username ILIKE '%'||$2||'%') AND ($5::text IS NULL OR c.participant_one_id=$5 OR c.participant_two_id=$5) ORDER BY c.updated_at DESC LIMIT $3 OFFSET $4`,[i.appId,s,pg.limit,pg.offset,u]);
    return {items:r.rows.map((x:any)=>({conversationId:x.conversation_id,participantOneId:x.participant_one_id,participantOneName:x.participant_one_name,participantOneTelegramId:x.participant_one_telegram_id,participantOneTelegramUsername:x.participant_one_telegram_username,participantTwoId:x.participant_two_id,participantTwoName:x.participant_two_name,participantTwoTelegramId:x.participant_two_telegram_id,participantTwoTelegramUsername:x.participant_two_telegram_username,lastMessage:x.last_message,lastMessageAt:x.last_message_at,messageCount:x.message_count,updatedAt:x.updated_at})),...pg};
  }
}
