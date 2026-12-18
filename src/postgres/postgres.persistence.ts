import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { AppId, AppUserId, GlobalUserId, GlobalIdentity } from "../identity/identity.types.js";
import type { AppRegistration, AppRegistryPort } from "../app-registry/app-registry.types.js";
import { AppRegistryConflictError } from "../app-registry/app-registry.types.js";
import type { IdentityLinkingPort, IdentityLinkAuditEvent } from "../identity-linking/identity-linking.types.js";
import type { ConsentEnginePort, ConsentAuditEvent } from "../consent/consent-engine.types.js";
import type { SharingConsent } from "../consent/consent.types.js";
import type { AuditEvent, AuditLogPort } from "../audit/audit.types.js";
import { validateAuditEvent } from "../audit/audit.service.js";
import type { AuditChainVerification, AuditChainVerificationPort } from "../audit/audit-verification.types.js";
import type { SessionManagementPort, CreateSessionInput, RotateRefreshTokenInput, RefreshRotationResult } from "../authentication/session.types.js";
import type { AccessTokenAuthenticationPort } from "../authentication/access-token-authenticator.service.js";
import type { TelegramInitDataReplayStore } from "../authentication/telegram-mini-app-verifier.js";
import type { AuthorizationPort, AppRole, RoleAssignment } from "../authorization/authorization.service.js";
import type { ExternalIdentityRepository } from "../external-identity/index.js";
import type { ExternalIdentityRecord, IdentityId, IdentityProvider } from "../identity/identity.types.js";
import type { AppProfile, ProfileRepository } from "../profile/profile.types.js";
import { ProfileUsernameConflictError } from "../profile/profile.types.js";
import type { FriendshipPort, FriendshipRecord, FriendshipStatus } from "../friendship/friendship.types.js";
import { FriendshipConflictError, FriendshipNotFoundError, FriendshipPermissionError } from "../friendship/friendship.types.js";
import type { ConversationRecord, ConversationListItem, MessageRecord, MessagePage, MessagingPort } from "../messaging/messaging.types.js";
import type { NotificationPort, NotificationRecord, NotificationPreference, NotificationPage, NotificationOutboxEvent, ConversationReadState, NotificationOutboxStats } from "../notifications/notifications.types.js";
import { NotificationNotFoundError } from "../notifications/notifications.types.js";
import { MessagingConflictError, MessagingNotFoundError, MessagingPermissionError } from "../messaging/messaging.types.js";
import type { ModerationPort, ModerationReport, ModerationReportReason, ModerationReportStatus, ModerationEvidence, ModerationAction, ModerationActionType } from "../moderation/moderation.types.js";
import { ModerationPermissionError } from "../moderation/moderation.types.js";


interface AppRow extends QueryResultRow {
  app_id: string; slug: string; display_name: string; status: "active" | "suspended";
  created_at: Date; updated_at: Date;
}
interface ChainHeadRow extends QueryResultRow { sequence: string; last_hash: string; }
interface RefreshTokenRow extends QueryResultRow {
  id: string; session_id: string; family_id: string; expires_at: Date;
  consumed_at: Date | null; revoked_at: Date | null; app_id: string; app_user_id: string;
  session_revoked_at: Date | null;
  account_restricted?: boolean;
}
interface FriendshipRow extends QueryResultRow {
  request_id: string; app_id: string; requester_id: string; addressee_id: string; status: FriendshipStatus;
  created_at: Date; updated_at: Date;
}
interface ConversationRow extends QueryResultRow {
  conversation_id: string; app_id: string; participant_one_id: string; participant_two_id: string;
  created_at: Date; updated_at: Date;
}
interface MessageRow extends QueryResultRow {
  message_id: string; message_sequence: string; app_id: string; conversation_id: string;
  sender_id: string; client_message_id: string; body: string; created_at: Date; moderation_removed_at?: Date | null;
}
interface ProfileRow extends QueryResultRow {
  app_id: string; app_user_id: string; username: string | null; display_name: string;
  bio: string | null; avatar_url: string | null; created_at: Date; updated_at: Date;
}
interface NotificationRow extends QueryResultRow {
  notification_id: string; app_id: string; recipient_id: string; event_key: string;
  notification_type: string; title: string; body: string; payload: Record<string, unknown>;
  created_at: Date; read_at: Date | null; notification_sequence: string;
}
interface NotificationPreferenceRow extends QueryResultRow {
  app_id: string; app_user_id: string; notification_type: string; enabled: boolean; updated_at: Date;
}
interface ConsentRow extends QueryResultRow {
  id: string; global_user_id: string; source_app_id: string; target_app_id: string;
  permission: SharingConsent["permission"]; granted_at: Date; revoked_at: Date | null; policy_version: string;
}

function mapConversation(row: ConversationRow): ConversationRecord {
  return { conversationId: row.conversation_id, appId: row.app_id as AppId,
    participantOneId: row.participant_one_id as AppUserId, participantTwoId: row.participant_two_id as AppUserId,
    createdAt: row.created_at, updatedAt: row.updated_at };
}
function mapMessage(row: MessageRow): MessageRecord {
  return { messageId: row.message_id, messageSequence: String(row.message_sequence),
    appId: row.app_id as AppId, conversationId: row.conversation_id,
    senderId: row.sender_id as AppUserId, clientMessageId: row.client_message_id,
    body: row.moderation_removed_at ? "[پیام حذف شده]" : row.body, createdAt: row.created_at };
}
function mapApp(row: AppRow): AppRegistration {
  return { appId: row.app_id as AppId, slug: row.slug, displayName: row.display_name,
    status: row.status, createdAt: row.created_at, updatedAt: row.updated_at };
}
function mapFriendship(row: FriendshipRow): FriendshipRecord {
  return { requestId: row.request_id, appId: row.app_id as AppId, requesterId: row.requester_id as AppUserId,
    addresseeId: row.addressee_id as AppUserId, status: row.status,
    createdAt: row.created_at, updatedAt: row.updated_at };
}
function mapProfile(row: ProfileRow): AppProfile {
  return {
    appId: row.app_id as AppId, appUserId: row.app_user_id as AppUserId,
    username: row.username, displayName: row.display_name, bio: row.bio,
    avatarUrl: row.avatar_url, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}
function mapNotification(row: NotificationRow): NotificationRecord {
  return { notificationId: row.notification_id, appId: row.app_id as AppId,
    recipientId: row.recipient_id as AppUserId, eventKey: row.event_key,
    type: row.notification_type, title: row.title, body: row.body,
    payload: row.payload ?? {}, createdAt: row.created_at, readAt: row.read_at };
}
function mapNotificationPreference(row: NotificationPreferenceRow): NotificationPreference {
  return { appId: row.app_id as AppId, appUserId: row.app_user_id as AppUserId,
    notificationType: row.notification_type, enabled: row.enabled, updatedAt: row.updated_at };
}
function mapConsent(row: ConsentRow): SharingConsent {
  return { id: row.id, globalUserId: row.global_user_id as GlobalUserId,
    sourceAppId: row.source_app_id as AppId, targetAppId: row.target_app_id as AppId,
    permission: row.permission, grantedAt: row.granted_at, revokedAt: row.revoked_at,
    policyVersion: row.policy_version };
}
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${stableJson(object[key])}`).join(",")}}`;
}
async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
function translateUnique(error: unknown): never {
  if (typeof error === "object" && error !== null && "code" in error &&
      (error as { code?: string }).code === "23505") {
    throw new AppRegistryConflictError("An application with this appId or slug already exists.");
  }
  throw error;
}

/**
 * PostgreSQL adapter for the initial SocialCore persistence ports.
 * Run migrations before constructing services that use this adapter.
 */
export class PostgresPersistence implements AppRegistryPort, IdentityLinkingPort, ConsentEnginePort, AuditLogPort, AuditChainVerificationPort, SessionManagementPort, AccessTokenAuthenticationPort, TelegramInitDataReplayStore, ExternalIdentityRepository, AuthorizationPort, ProfileRepository, FriendshipPort, MessagingPort, NotificationPort, ModerationPort {
  constructor(private readonly pool: Pool) {}

  async findById(appId: AppId): Promise<AppRegistration | null> {
    const result = await this.pool.query<AppRow>("SELECT * FROM social_apps WHERE app_id = $1", [appId]);
    return result.rows[0] ? mapApp(result.rows[0]) : null;
  }
  async findBySlug(slug: string): Promise<AppRegistration | null> {
    const result = await this.pool.query<AppRow>("SELECT * FROM social_apps WHERE slug = $1", [slug]);
    return result.rows[0] ? mapApp(result.rows[0]) : null;
  }
  async create(app: AppRegistration): Promise<void> {
    try {
      await this.pool.query(
        "INSERT INTO social_apps (app_id, slug, display_name, status, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6)",
        [app.appId, app.slug, app.displayName, app.status, app.createdAt, app.updatedAt],
      );
    } catch (error) { translateUnique(error); }
  }
  async update(app: AppRegistration): Promise<void> {
    await this.pool.query(
      "UPDATE social_apps SET display_name=$2, status=$3, updated_at=$4 WHERE app_id=$1",
      [app.appId, app.displayName, app.status, app.updatedAt],
    );
  }
  async list(): Promise<readonly AppRegistration[]> {
    const result = await this.pool.query<AppRow>("SELECT * FROM social_apps ORDER BY created_at, app_id");
    return result.rows.map(mapApp);
  }

  async linkAccountsAtomically(input: {
    readonly globalIdentity: GlobalIdentity;
    readonly first: { readonly appId: AppId; readonly appUserId: AppUserId };
    readonly second: { readonly appId: AppId; readonly appUserId: AppUserId };
    readonly auditEvent: IdentityLinkAuditEvent;
  }): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      // Compare tuple fields independently; identifiers may contain the delimiter.
      const accounts = [input.first, input.second].sort((a, b) =>
        a.appId.localeCompare(b.appId) || a.appUserId.localeCompare(b.appUserId));
      for (const account of accounts) {
        const row = await client.query(
          "SELECT global_user_id FROM social_app_accounts WHERE app_id=$1 AND app_user_id=$2 FOR UPDATE",
          [account.appId, account.appUserId],
        );
        if (!row.rows[0]) throw new Error("ACCOUNT_NOT_FOUND");
        if (row.rows[0].global_user_id !== null) throw new Error("ACCOUNT_LINK_CONFLICT");
      }
      await client.query("INSERT INTO social_global_identities (global_user_id, created_at) VALUES ($1,$2)",
        [input.globalIdentity.id, input.globalIdentity.createdAt]);
      for (const account of accounts) {
        const updated = await client.query(
          "UPDATE social_app_accounts SET global_user_id=$3 WHERE app_id=$1 AND app_user_id=$2 AND global_user_id IS NULL",
          [account.appId, account.appUserId, input.globalIdentity.id],
        );
        if (updated.rowCount !== 1) throw new Error("ACCOUNT_LINK_CONFLICT");
      }
      await client.query(
        "INSERT INTO social_identity_link_audit (global_user_id, accounts, occurred_at) VALUES ($1,$2::jsonb,$3)",
        [input.auditEvent.globalUserId, JSON.stringify(input.auditEvent.accounts), input.auditEvent.occurredAt],
      );
    });
  }

  async findActive(input: {
    readonly globalUserId: GlobalUserId; readonly sourceAppId: AppId;
    readonly targetAppId: AppId; readonly permission: SharingConsent["permission"];
  }): Promise<SharingConsent | null> {
    const result = await this.pool.query<ConsentRow>(
      "SELECT * FROM social_consents WHERE global_user_id=$1 AND source_app_id=$2 AND target_app_id=$3 AND permission=$4 AND revoked_at IS NULL",
      [input.globalUserId, input.sourceAppId, input.targetAppId, input.permission],
    );
    return result.rows[0] ? mapConsent(result.rows[0]) : null;
  }

  async grantAtomically(input: { readonly consent: SharingConsent; readonly auditEvent: ConsentAuditEvent }): Promise<SharingConsent> {
    return inTransaction(this.pool, async (client) => {
      const c = input.consent;
      const inserted = await client.query<ConsentRow>(
        `INSERT INTO social_consents (id,global_user_id,source_app_id,target_app_id,permission,granted_at,revoked_at,policy_version)
         VALUES ($1,$2,$3,$4,$5,$6,NULL,$7)
         ON CONFLICT (global_user_id,source_app_id,target_app_id,permission) WHERE revoked_at IS NULL DO NOTHING
         RETURNING *`,
        [c.id,c.globalUserId,c.sourceAppId,c.targetAppId,c.permission,c.grantedAt,c.policyVersion],
      );
      if (inserted.rows[0]) {
        const e=input.auditEvent;
        await client.query(
          "INSERT INTO social_consent_audit (event_type,consent_id,global_user_id,source_app_id,target_app_id,permission,policy_version,occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
          [e.type,e.consentId,e.globalUserId,e.sourceAppId,e.targetAppId,e.permission,e.policyVersion,e.occurredAt],
        );
        return mapConsent(inserted.rows[0]);
      }
      const existing = await client.query<ConsentRow>(
        "SELECT * FROM social_consents WHERE global_user_id=$1 AND source_app_id=$2 AND target_app_id=$3 AND permission=$4 AND revoked_at IS NULL FOR UPDATE",
        [c.globalUserId,c.sourceAppId,c.targetAppId,c.permission],
      );
      if (!existing.rows[0]) throw new Error("CONSENT_CONCURRENT_WRITE");
      return mapConsent(existing.rows[0]);
    });
  }

  async revokeAtomically(input: {
    readonly consentId: string; readonly globalUserId: GlobalUserId; readonly sourceAppId: AppId;
    readonly targetAppId: AppId; readonly permission: SharingConsent["permission"];
    readonly revokedAt: Date; readonly auditEvent: ConsentAuditEvent;
  }): Promise<SharingConsent | null> {
    return inTransaction(this.pool, async (client) => {
      const result = await client.query<ConsentRow>(
        `UPDATE social_consents SET revoked_at=$6
         WHERE id=$1 AND global_user_id=$2 AND source_app_id=$3 AND target_app_id=$4 AND permission=$5 AND revoked_at IS NULL
         RETURNING *`,
        [input.consentId,input.globalUserId,input.sourceAppId,input.targetAppId,input.permission,input.revokedAt],
      );
      if (!result.rows[0]) return null;
      const e=input.auditEvent;
      await client.query(
        "INSERT INTO social_consent_audit (event_type,consent_id,global_user_id,source_app_id,target_app_id,permission,policy_version,occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [e.type,e.consentId,e.globalUserId,e.sourceAppId,e.targetAppId,e.permission,e.policyVersion,e.occurredAt],
      );
      return mapConsent(result.rows[0]);
    });
  }


  async defineRoleAtomically(input: { appId: AppId; roleId: string; name: string; permissions: readonly string[]; createdAt: Date }): Promise<AppRole> {
    return inTransaction(this.pool, async (client) => {
      const inserted = await client.query(
        "INSERT INTO social_app_roles(app_id,role_id,role_name,created_at) VALUES($1,$2,$3,$4) RETURNING created_at",
        [input.appId,input.roleId,input.name,input.createdAt],
      );
      for (const permission of input.permissions) {
        await client.query(
          "INSERT INTO social_role_permissions(app_id,role_id,permission) VALUES($1,$2,$3)",
          [input.appId,input.roleId,permission],
        );
      }
      await this.appendAuthorizationAudit(client, {
        appId: input.appId, action: "authorization.role_defined", resourceType: "app_role",
        resourceId: input.roleId, occurredAt: input.createdAt,
        metadata: { roleName: input.name, permissionCount: input.permissions.length },
      });
      return { appId: input.appId, roleId: input.roleId, name: input.name, permissions: input.permissions, createdAt: inserted.rows[0].created_at };
    });
  }

  async assignRoleAtomically(input: RoleAssignment): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      const result = await client.query(
        "INSERT INTO social_user_roles(app_id,app_user_id,role_id,assigned_at,assigned_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT(app_id,app_user_id,role_id) DO NOTHING",
        [input.appId,input.appUserId,input.roleId,input.assignedAt,input.assignedBy],
      );
      if (result.rowCount === 1) {
        await this.appendAuthorizationAudit(client, {
          appId: input.appId, action: "authorization.role_assigned", resourceType: "app_user_role",
          resourceId: input.appUserId, occurredAt: input.assignedAt,
          actorId: input.assignedBy, metadata: { roleId: input.roleId },
        });
      }
    });
  }

  async revokeRoleAtomically(input: { appId: AppId; appUserId: AppUserId; roleId: string }): Promise<boolean> {
    return inTransaction(this.pool, async (client) => {
      const result = await client.query(
        "DELETE FROM social_user_roles WHERE app_id=$1 AND app_user_id=$2 AND role_id=$3",
        [input.appId,input.appUserId,input.roleId],
      );
      if (result.rowCount === 1) {
        await this.appendAuthorizationAudit(client, {
          appId: input.appId, action: "authorization.role_revoked", resourceType: "app_user_role",
          resourceId: input.appUserId, occurredAt: new Date(),
          metadata: { roleId: input.roleId },
        });
      }
      return result.rowCount === 1;
    });
  }

  private async appendAuthorizationAudit(
    client: PoolClient,
    input: {
      appId: AppId; action: string; resourceType: string; resourceId: string;
      occurredAt: Date; actorId?: string; metadata: Readonly<Record<string, string | number | boolean>>;
    },
  ): Promise<void> {
    const id = randomUUID();
    const event: AuditEvent = {
      id, appId: input.appId,
      actor: { type: "service", id: input.actorId ?? "social-core" },
      action: input.action, resourceType: input.resourceType, resourceId: input.resourceId,
      outcome: "success", correlationId: id, occurredAt: input.occurredAt,
      metadata: input.metadata,
    };
    await this.appendAuditEventWithClient(client, event);
  }

  async hasPermission(input: { appId: AppId; appUserId: AppUserId; permission: string }): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT EXISTS (
        SELECT 1
        FROM social_user_roles ur
        JOIN social_role_permissions rp
          ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
        WHERE ur.app_id=$1 AND ur.app_user_id=$2 AND rp.permission=$3
      ) AS allowed`,
      [input.appId,input.appUserId,input.permission],
    );
    return result.rows[0]?.allowed === true;
  }

  async findActiveSessionByAccessTokenHash(input: { readonly appId: AppId; readonly accessTokenHash: string }): Promise<{
    readonly sessionId: string; readonly appId: AppId; readonly appUserId: AppUserId; readonly accessExpiresAt: Date;
  } | null> {
    const result = await this.pool.query(
      `SELECT session_id, app_id, app_user_id, access_expires_at
       FROM social_sessions s
       WHERE s.app_id=$1 AND s.access_token_hash=$2 AND s.revoked_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM social_moderation_restrictions mr
           WHERE mr.app_id=s.app_id AND mr.target_user_id=s.app_user_id AND mr.restriction_type='account'
             AND mr.revoked_at IS NULL AND mr.expired_at IS NULL
             AND (mr.expires_at IS NULL OR mr.expires_at>now())
         )
       LIMIT 1`,
      [input.appId, input.accessTokenHash],
    );
    const row = result.rows[0];
    return row ? {
      sessionId: row.session_id,
      appId: row.app_id as AppId,
      appUserId: row.app_user_id as AppUserId,
      accessExpiresAt: row.access_expires_at,
    } : null;
  }

  async createSessionAtomically(input: CreateSessionInput): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      const s = input.session;
      const r = input.refreshToken;
      await client.query(
        `INSERT INTO social_sessions
         (session_id,app_id,app_user_id,access_token_hash,created_at,access_expires_at,revoked_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [s.id,s.appId,s.appUserId,s.accessTokenHash,s.createdAt,s.accessExpiresAt,s.revokedAt],
      );
      await client.query(
        `INSERT INTO social_refresh_tokens
         (token_id,session_id,family_id,token_hash,issued_at,expires_at,consumed_at,replaced_by_token_id,revoked_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [r.id,r.sessionId,r.familyId,r.tokenHash,r.issuedAt,r.expiresAt,r.consumedAt,r.replacedByTokenId,r.revokedAt],
      );
      await this.appendAuditEventWithClient(client, {
        id: randomUUID(), appId: s.appId,
        actor: { type: "user", id: s.appUserId },
        action: "authentication.session_created", resourceType: "session",
        resourceId: s.id, outcome: "success", correlationId: s.id,
        occurredAt: s.createdAt, metadata: { authenticationMethod: "session" },
      });
    });
  }

  async rotateRefreshTokenAtomically(input: RotateRefreshTokenInput): Promise<RefreshRotationResult> {
    return inTransaction(this.pool, async (client) => {
      // All session lifecycle operations lock the session row before refresh-token
      // rows. This prevents a rotation (refresh -> session) from deadlocking with
      // revocation (session -> refresh).
      const owner = await client.query<{ session_id: string; app_id: string }>(
        `SELECT s.session_id,s.app_id
         FROM social_refresh_tokens r
         JOIN social_sessions s ON s.session_id=r.session_id
         WHERE r.token_hash=$1 AND ($2::text IS NULL OR s.app_id=$2)`,
        [input.presentedTokenHash,input.appId ?? null],
      );
      const sessionId = owner.rows[0]?.session_id;
      if (!sessionId) return { status: "not_found" };

      const session = await client.query(
        `SELECT session_id FROM social_sessions
         WHERE session_id=$1 AND ($2::text IS NULL OR app_id=$2)
         FOR UPDATE`,
        [sessionId,input.appId ?? null],
      );
      if (!session.rows[0]) return { status: "not_found" };

      const found = await client.query<RefreshTokenRow>(
        `SELECT r.token_id AS id,r.session_id,r.family_id,r.expires_at,r.consumed_at,r.revoked_at,
                s.app_id,s.app_user_id,s.revoked_at AS session_revoked_at,
                EXISTS (
                  SELECT 1 FROM social_moderation_restrictions mr
                  WHERE mr.app_id=s.app_id AND mr.target_user_id=s.app_user_id AND mr.restriction_type='account'
                    AND mr.revoked_at IS NULL AND mr.expired_at IS NULL
                    AND (mr.expires_at IS NULL OR mr.expires_at>$2)
                ) AS account_restricted
         FROM social_refresh_tokens r
         JOIN social_sessions s ON s.session_id=r.session_id
         WHERE r.token_hash=$1 AND r.session_id=$3
         FOR UPDATE OF r`,
        [input.presentedTokenHash,input.now,sessionId],
      );
      const previous = found.rows[0];
      if (!previous) return { status: "not_found" };
      if (previous.consumed_at) {
        await client.query(
          "UPDATE social_refresh_tokens SET revoked_at=COALESCE(revoked_at,$2) WHERE family_id=$1",
          [previous.family_id,input.now],
        );
        await client.query(
          "UPDATE social_sessions SET revoked_at=COALESCE(revoked_at,$2) WHERE session_id=$1",
          [previous.session_id,input.now],
        );
        await this.appendAuditEventWithClient(client, {
          id: randomUUID(), appId: previous.app_id,
          actor: { type: "user", id: previous.app_user_id },
          action: "authentication.refresh_token_reuse_detected",
          resourceType: "session", resourceId: previous.session_id,
          outcome: "denied", reasonCode: "refresh_token_reuse",
          correlationId: previous.session_id, occurredAt: input.now,
          metadata: { sessionRevoked: true },
        });
        return { status: "reuse_detected" };
      }
      if (previous.revoked_at || previous.session_revoked_at || previous.account_restricted) return { status: "revoked" };
      if (previous.expires_at.getTime() <= input.now.getTime()) return { status: "expired" };

      const next = input.nextRefreshToken;
      await client.query(
        `INSERT INTO social_refresh_tokens
         (token_id,session_id,family_id,token_hash,issued_at,expires_at,consumed_at,replaced_by_token_id,revoked_at)
         VALUES ($1,$2,$3,$4,$5,$6,NULL,NULL,NULL)`,
        [next.id,previous.session_id,previous.family_id,next.tokenHash,next.issuedAt,next.expiresAt],
      );
      await client.query(
        `UPDATE social_refresh_tokens
         SET consumed_at=$2,replaced_by_token_id=$3
         WHERE token_id=$1 AND consumed_at IS NULL AND revoked_at IS NULL`,
        [previous.id,input.now,next.id],
      );
      await client.query(
        `UPDATE social_sessions SET access_token_hash=$2,access_expires_at=$3
         WHERE session_id=$1 AND revoked_at IS NULL`,
        [previous.session_id,input.nextAccessTokenHash,input.nextAccessExpiresAt],
      );
      return { status: "rotated", sessionId: previous.session_id };
    });
  }

  async listActiveSessions(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly now: Date }): Promise<readonly import("../authentication/session.types.js").SessionListItem[]> {
    const result = await this.pool.query(
      `SELECT s.session_id, s.created_at, s.access_expires_at,
              max(r.expires_at) AS refresh_expires_at
       FROM social_sessions s
       JOIN social_refresh_tokens r ON r.session_id=s.session_id
       WHERE s.app_id=$1 AND s.app_user_id=$2 AND s.revoked_at IS NULL
         AND r.revoked_at IS NULL AND r.consumed_at IS NULL AND r.expires_at>$3
       GROUP BY s.session_id, s.created_at, s.access_expires_at
       ORDER BY s.created_at DESC, s.session_id`,
      [input.appId,input.appUserId,input.now],
    );
    return result.rows.map((row) => ({
      sessionId: row.session_id as string,
      createdAt: row.created_at as Date,
      accessExpiresAt: row.access_expires_at as Date,
      refreshExpiresAt: row.refresh_expires_at as Date,
    }));
  }

  async revokeOtherSessionsAtomically(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly exceptSessionId: string; readonly revokedAt: Date }): Promise<number> {
    return inTransaction(this.pool, async (client) => {
      // Lock every session for this account in a stable order before changing any
      // row. Concurrent "revoke other sessions" calls can otherwise lock their
      // respective current sessions and deadlock while updating each other's row.
      const current = await client.query(
        `SELECT session_id FROM social_sessions
         WHERE app_id=$1 AND app_user_id=$2 AND revoked_at IS NULL
         ORDER BY session_id
         FOR UPDATE`,
        [input.appId,input.appUserId],
      );
      if (!current.rows.some((row) => row.session_id === input.exceptSessionId)) {
        throw new Error("CURRENT_SESSION_NOT_OWNED_OR_REVOKED");
      }
      const revoked = await client.query(
        `UPDATE social_sessions s
         SET revoked_at=COALESCE(s.revoked_at,$4)
         WHERE s.app_id=$1 AND s.app_user_id=$2 AND s.session_id<>$3
           AND s.revoked_at IS NULL
           AND EXISTS (
             SELECT 1 FROM social_refresh_tokens r
             WHERE r.session_id=s.session_id AND r.revoked_at IS NULL
               AND r.consumed_at IS NULL AND r.expires_at>$4
           )
         RETURNING s.session_id`,
        [input.appId,input.appUserId,input.exceptSessionId,input.revokedAt],
      );
      if (revoked.rowCount) {
        await client.query(
          `UPDATE social_refresh_tokens SET revoked_at=COALESCE(revoked_at,$2)
           WHERE session_id = ANY($1::uuid[])`,
          [revoked.rows.map((row) => row.session_id),input.revokedAt],
        );
        await this.appendAuditEventWithClient(client, {
          id: randomUUID(), appId: input.appId,
          actor: { type: "user", id: input.appUserId },
          action: "authentication.sessions_revoked", resourceType: "user_sessions",
          resourceId: input.appUserId, outcome: "success", correlationId: randomUUID(),
          occurredAt: input.revokedAt,
          metadata: { revokedCount: revoked.rowCount, exceptSessionId: input.exceptSessionId },
        });
      }
      return revoked.rowCount ?? 0;
    });
  }

  async revokeSessionAtomically(input: { readonly appId: AppId; readonly appUserId: AppUserId; readonly sessionId: string; readonly revokedAt: Date }): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      const result = await client.query(
        `UPDATE social_sessions SET revoked_at=COALESCE(revoked_at,$4)
         WHERE session_id=$1 AND app_id=$2 AND app_user_id=$3 RETURNING session_id`,
        [input.sessionId,input.appId,input.appUserId,input.revokedAt],
      );
      if (result.rowCount) {
        await client.query(
          "UPDATE social_refresh_tokens SET revoked_at=COALESCE(revoked_at,$2) WHERE session_id=$1",
          [input.sessionId,input.revokedAt],
        );
        await this.appendAuditEventWithClient(client, {
          id: randomUUID(), appId: input.appId,
          actor: { type: "user", id: input.appUserId },
          action: "authentication.session_revoked", resourceType: "session",
          resourceId: input.sessionId, outcome: "success", correlationId: randomUUID(),
          occurredAt: input.revokedAt, metadata: {},
        });
      }
    });
  }

  async provisionAccountAndSessionAtomically(input: import("../authentication/session.types.js").ProvisionAccountAndSessionInput): Promise<{ appUserId: AppUserId; created: boolean }> {
    return inTransaction(this.pool, async (client) => {
      const identity = input.identity;
      const lockKey = JSON.stringify([input.appId, identity.provider, identity.issuer, identity.subject]);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [lockKey]);
      const app = await client.query("SELECT status FROM social_apps WHERE app_id=$1 FOR SHARE", [input.appId]);
      if (!app.rows[0] || app.rows[0].status !== "active") throw new Error("APPLICATION_NOT_ACTIVE");
      const existing = await client.query("SELECT app_user_id FROM social_external_identities WHERE app_id=$1 AND provider=$2 AND issuer=$3 AND subject=$4", [input.appId, identity.provider, identity.issuer, identity.subject]);
      let appUserId: AppUserId, created = false;
      if (existing.rows[0]) appUserId = existing.rows[0].app_user_id as AppUserId;
      else {
        appUserId = input.proposedAppUserId;
        await client.query("INSERT INTO social_app_accounts(app_id,app_user_id,global_user_id,created_at) VALUES($1,$2,NULL,$3)", [input.appId, appUserId, identity.verifiedAt]);
        await client.query("INSERT INTO social_external_identities(identity_id,app_id,app_user_id,provider,issuer,subject,verified_at) VALUES($1,$2,$3,$4,$5,$6,$7)", [input.identityId, input.appId, appUserId, identity.provider, identity.issuer, identity.subject, identity.verifiedAt]);
        created = true;
      }
      const session = input.session.session, refresh = input.session.refreshToken;
      await client.query("INSERT INTO social_sessions (session_id,app_id,app_user_id,access_token_hash,created_at,access_expires_at,revoked_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [session.id, input.appId, appUserId, session.accessTokenHash, session.createdAt, session.accessExpiresAt, session.revokedAt]);
      await client.query("INSERT INTO social_refresh_tokens (token_id,session_id,family_id,token_hash,issued_at,expires_at,consumed_at,replaced_by_token_id,revoked_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [refresh.id, refresh.sessionId, refresh.familyId, refresh.tokenHash, refresh.issuedAt, refresh.expiresAt, refresh.consumedAt, refresh.replacedByTokenId, refresh.revokedAt]);
      if (input.defaultUserRoleId) {
        const assignment = await client.query(
          "INSERT INTO social_user_roles(app_id,app_user_id,role_id,assigned_at,assigned_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT(app_id,app_user_id,role_id) DO NOTHING",
          [input.appId,appUserId,input.defaultUserRoleId,session.createdAt,"system:account-provisioning"],
        );
        if (assignment.rowCount === 1) {
          await this.appendAuthorizationAudit(client, {
            appId: input.appId, action: "authorization.role_assigned",
            resourceType: "app_user_role", resourceId: appUserId,
            occurredAt: session.createdAt, actorId: "system:account-provisioning",
            metadata: { roleId: input.defaultUserRoleId },
          });
        }
      }
      await this.appendAuditEventWithClient(client, {
        id: randomUUID(), appId: input.appId,
        actor: { type: "user", id: appUserId },
        action: "authentication.session_created", resourceType: "session",
        resourceId: session.id, outcome: "success", correlationId: session.id,
        occurredAt: session.createdAt,
        metadata: { authenticationMethod: identity.provider, accountCreated: created },
      });
      return { appUserId, created };
    });
  }

  async resolveOrCreateAccountAtomically(input: { appId: AppId; appUserId: AppUserId; identityId: IdentityId; identity: import("../identity/identity.types.js").VerifiedExternalIdentity }): Promise<{ appUserId: AppUserId; created: boolean }> {
    const identity=input.identity;
    const findExisting=async () => {
      const existing=await this.pool.query(
        "SELECT app_user_id FROM social_external_identities WHERE app_id=$1 AND provider=$2 AND issuer=$3 AND subject=$4",
        [input.appId,identity.provider,identity.issuer,identity.subject],
      );
      return existing.rows[0] ? existing.rows[0].app_user_id as AppUserId : null;
    };
    try {
      return await inTransaction(this.pool,async(client)=>{
        const app=await client.query("SELECT status FROM social_apps WHERE app_id=$1 FOR SHARE",[input.appId]);
        if (!app.rows[0] || app.rows[0].status!=="active") throw new Error("APPLICATION_NOT_ACTIVE");
        const existing=await client.query(
          "SELECT app_user_id FROM social_external_identities WHERE app_id=$1 AND provider=$2 AND issuer=$3 AND subject=$4",
          [input.appId,identity.provider,identity.issuer,identity.subject],
        );
        if (existing.rows[0]) return {appUserId:existing.rows[0].app_user_id as AppUserId,created:false};
        await client.query("INSERT INTO social_app_accounts(app_id,app_user_id,global_user_id,created_at) VALUES($1,$2,NULL,$3)",
          [input.appId,input.appUserId,identity.verifiedAt]);
        await client.query(
          "INSERT INTO social_external_identities(identity_id,app_id,app_user_id,provider,issuer,subject,verified_at) VALUES($1,$2,$3,$4,$5,$6,$7)",
          [input.identityId,input.appId,input.appUserId,identity.provider,identity.issuer,identity.subject,identity.verifiedAt],
        );
        return {appUserId:input.appUserId,created:true};
      });
    } catch(error) {
      if (typeof error==="object" && error!==null && "constraint" in error &&
          (error as {constraint?:string}).constraint==="social_external_identities_provider_subject_unique") {
        const winner=await findExisting();
        if (winner) return {appUserId:winner,created:false};
      }
      throw error;
    }
  }

  async attachAtomically(record: ExternalIdentityRecord): Promise<void> {
    await this.pool.query(`INSERT INTO social_external_identities (identity_id,app_id,app_user_id,provider,issuer,subject,verified_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [record.id,record.appId,record.appUserId,record.provider,record.issuer,record.subject,record.verifiedAt]);
  }
  async findByProviderIdentity(input: { appId: AppId; provider: IdentityProvider; issuer: string; subject: string }): Promise<ExternalIdentityRecord | null> {
    const r = await this.pool.query(`SELECT identity_id,app_id,app_user_id,provider,issuer,subject,verified_at FROM social_external_identities WHERE app_id=$1 AND provider=$2 AND issuer=$3 AND subject=$4`, [input.appId,input.provider,input.issuer,input.subject]);
    const x=r.rows[0]; return x ? {id:x.identity_id as IdentityId,appId:x.app_id as AppId,appUserId:x.app_user_id as AppUserId,provider:x.provider as IdentityProvider,issuer:x.issuer,subject:x.subject,verifiedAt:x.verified_at} : null;
  }
  async listForAccount(input: { appId: AppId; appUserId: AppUserId }): Promise<readonly ExternalIdentityRecord[]> {
    const r=await this.pool.query(`SELECT identity_id,app_id,app_user_id,provider,issuer,subject,verified_at FROM social_external_identities WHERE app_id=$1 AND app_user_id=$2 ORDER BY created_at,identity_id`,[input.appId,input.appUserId]);
    return r.rows.map(x=>({id:x.identity_id as IdentityId,appId:x.app_id as AppId,appUserId:x.app_user_id as AppUserId,provider:x.provider as IdentityProvider,issuer:x.issuer,subject:x.subject,verifiedAt:x.verified_at}));
  }
  async detachAtomically(input: { appId: AppId; appUserId: AppUserId; identityId: IdentityId }): Promise<boolean> {
    const r=await this.pool.query(`DELETE FROM social_external_identities WHERE identity_id=$1 AND app_id=$2 AND app_user_id=$3`,[input.identityId,input.appId,input.appUserId]); return r.rowCount===1;
  }



  private async assertMessagingAllowed(client: PoolClient, appId: AppId, first: AppUserId, second: AppUserId, now: Date): Promise<void> {
    const accounts = await client.query(
      "SELECT app_user_id FROM social_app_accounts WHERE app_id=$1 AND app_user_id=ANY($2::varchar[]) ORDER BY app_user_id FOR UPDATE",
      [appId,[first,second]],
    );
    if (accounts.rowCount !== 2) throw new MessagingNotFoundError("One or both accounts do not exist in this application.");
    const accountRestriction = await client.query(
      `SELECT 1 FROM social_moderation_restrictions
       WHERE app_id=$1 AND target_user_id=ANY($2::varchar[]) AND restriction_type='account'
         AND revoked_at IS NULL AND expired_at IS NULL AND (expires_at IS NULL OR expires_at>$3)
       LIMIT 1`, [appId,[first,second],now],
    );
    if (accountRestriction.rowCount) throw new MessagingPermissionError("An account is currently suspended or banned.");
    const messagingRestriction = await client.query(
      `SELECT 1 FROM social_moderation_restrictions
       WHERE app_id=$1 AND target_user_id=$2 AND restriction_type='messaging'
         AND revoked_at IS NULL AND expired_at IS NULL AND (expires_at IS NULL OR expires_at>$3)
       LIMIT 1`, [appId,first,now],
    );
    if (messagingRestriction.rowCount) throw new MessagingPermissionError("This account is temporarily restricted from messaging.");
    const blocked = await client.query(
      "SELECT 1 FROM social_user_blocks WHERE app_id=$1 AND ((blocker_id=$2 AND blocked_id=$3) OR (blocker_id=$3 AND blocked_id=$2))",
      [appId,first,second],
    );
    if (blocked.rowCount) throw new MessagingPermissionError("A blocked account pair cannot exchange messages.");
    const friendship = await client.query(
      "SELECT 1 FROM social_friendships WHERE app_id=$1 AND status='accepted' AND ((requester_id=$2 AND addressee_id=$3) OR (requester_id=$3 AND addressee_id=$2)) FOR UPDATE",
      [appId,first,second],
    );
    if (!friendship.rowCount) throw new MessagingPermissionError("Direct messages are available only between accepted friends.");
  }

  private async ensureConversation(client: PoolClient, input: {
    appId: AppId; first: AppUserId; second: AppUserId; conversationId: string; now: Date;
  }): Promise<ConversationRow> {
    const result = await client.query<ConversationRow>(
      `INSERT INTO social_conversations(conversation_id,app_id,participant_one_id,participant_two_id,created_at,updated_at)
       VALUES($1,$2,$3,$4,$5,$5)
       ON CONFLICT (app_id,participant_low_id,participant_high_id)
       DO UPDATE SET updated_at=GREATEST(social_conversations.updated_at,EXCLUDED.updated_at)
       RETURNING *`,
      [input.conversationId,input.appId,input.first,input.second,input.now],
    );
    const conversation = result.rows[0];
    if (!conversation) throw new Error("CONVERSATION_PERSISTENCE_FAILED");
    await client.query(
      `INSERT INTO social_conversation_members(app_id,conversation_id,app_user_id,joined_at)
       VALUES($1,$2,$3,$5),($1,$2,$4,$5) ON CONFLICT DO NOTHING`,
      [input.appId,conversation.conversation_id,input.first,input.second,input.now],
    );
    return conversation;
  }

  async openConversation(input: {
    appId: AppId; participantOneId: AppUserId; participantTwoId: AppUserId; conversationId: string; now: Date;
  }): Promise<ConversationRecord> {
    if (input.participantOneId === input.participantTwoId) throw new MessagingPermissionError("A user cannot open a conversation with themselves.");
    return inTransaction(this.pool, async (client) => {
      await this.lockFriendshipPair(client,input.appId,input.participantOneId,input.participantTwoId);
      await this.assertMessagingAllowed(client,input.appId,input.participantOneId,input.participantTwoId,input.now);
      const row = await this.ensureConversation(client,{
        appId:input.appId,first:input.participantOneId,second:input.participantTwoId,
        conversationId:input.conversationId,now:input.now,
      });
      return mapConversation(row);
    });
  }

  async sendMessage(input: {
    appId: AppId; senderId: AppUserId; recipientId: AppUserId;
    messageId: string; clientMessageId: string; body: string; now: Date;
  }): Promise<MessageRecord> {
    if (input.senderId === input.recipientId) throw new MessagingPermissionError("A user cannot message themselves.");
    return inTransaction(this.pool, async (client) => {
      await this.lockFriendshipPair(client,input.appId,input.senderId,input.recipientId);
      // Idempotency must not bypass current friendship, block, or moderation policy.
      await this.assertMessagingAllowed(client,input.appId,input.senderId,input.recipientId,input.now);
      const replay = await client.query<MessageRow>(
        `SELECT m.* FROM social_messages m
         JOIN social_conversations c ON c.app_id=m.app_id AND c.conversation_id=m.conversation_id
         WHERE m.app_id=$1 AND m.sender_id=$2 AND m.client_message_id=$3`,
        [input.appId,input.senderId,input.clientMessageId],
      );
      if (replay.rows[0]) {
        const previous = replay.rows[0];
        const pair = await client.query(
          "SELECT 1 FROM social_conversations WHERE app_id=$1 AND conversation_id=$2 AND ((participant_one_id=$3 AND participant_two_id=$4) OR (participant_one_id=$4 AND participant_two_id=$3))",
          [input.appId,previous.conversation_id,input.senderId,input.recipientId],
        );
        if (!pair.rowCount || previous.body !== input.body) throw new MessagingConflictError("clientMessageId was already used for a different message.");
        return mapMessage(previous);
      }

      const conversation = await this.ensureConversation(client,{
        appId:input.appId,first:input.senderId,second:input.recipientId,
        conversationId:input.messageId + "-conversation",now:input.now,
      });
      await client.query(
        "SELECT conversation_id FROM social_conversations WHERE app_id=$1 AND conversation_id=$2 FOR UPDATE",
        [input.appId,conversation.conversation_id],
      );
      const inserted = await client.query<MessageRow>(
        `INSERT INTO social_messages(message_id,app_id,conversation_id,sender_id,client_message_id,body,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (app_id,sender_id,client_message_id) DO NOTHING
         RETURNING *`,
        [input.messageId,input.appId,conversation.conversation_id,input.senderId,input.clientMessageId,input.body,input.now],
      );
      let message = inserted.rows[0];
      if (message) {
        const eventKey = `message:${message.message_id}:recipient:${input.recipientId}`;
        const notificationId = randomUUID();
        const eventId = randomUUID();
        const notificationPayload = JSON.stringify({ conversationId: conversation.conversation_id, messageId: message.message_id });
        const preference = await client.query<{ enabled: boolean }>(
          `SELECT enabled FROM social_notification_preferences
           WHERE app_id=$1 AND app_user_id=$2 AND notification_type='message.received'
           FOR SHARE`,
          [input.appId,input.recipientId],
        );
        const notificationsEnabled = preference.rows[0]?.enabled !== false;
        if (notificationsEnabled) {
          const notificationInsert = await client.query(
            `INSERT INTO social_notifications
             (notification_id,app_id,recipient_id,event_key,notification_type,title,body,payload,created_at)
             VALUES ($1,$2,$3,$4,'message.received','پیام جدید','یک پیام جدید دریافت کردید',$5::jsonb,$6)
             ON CONFLICT (app_id,recipient_id,event_key) DO NOTHING`,
            [notificationId,input.appId,input.recipientId,eventKey,notificationPayload,input.now],
          );
          await client.query(
            `INSERT INTO social_notification_outbox
             (event_id,app_id,event_key,recipient_id,event_type,payload,created_at,available_at)
             VALUES ($1,$2,$3,$4,'message.received',$5::jsonb,$6,$6)
             ON CONFLICT (app_id,event_key) DO NOTHING`,
            [eventId,input.appId,eventKey,input.recipientId,notificationPayload,input.now],
          );
          if (notificationInsert.rowCount !== 1) {
            const existing = await client.query(
              `SELECT 1 FROM social_notifications
               WHERE app_id=$1 AND recipient_id=$2 AND event_key=$3`,
              [input.appId,input.recipientId,eventKey],
            );
            if (!existing.rowCount) throw new Error("MESSAGE_NOTIFICATION_INSERT_FAILED");
          }
        }
      }
      if (!message) {
        const duplicate = await client.query<MessageRow>(
          "SELECT * FROM social_messages WHERE app_id=$1 AND sender_id=$2 AND client_message_id=$3",
          [input.appId,input.senderId,input.clientMessageId],
        );
        message = duplicate.rows[0];
        if (!message || message.conversation_id !== conversation.conversation_id || message.body !== input.body) {
          throw new MessagingConflictError("clientMessageId was already used for a different message.");
        }
      }
      await client.query(
        "UPDATE social_conversations SET updated_at=GREATEST(updated_at,$3) WHERE app_id=$1 AND conversation_id=$2",
        [input.appId,conversation.conversation_id,input.now],
      );
      return mapMessage(message);
    });
  }

  async listConversations(input: {
    appId: AppId; userId: AppUserId; limit: number; offset: number;
  }): Promise<readonly ConversationListItem[]> {
    const result = await this.pool.query(
      `SELECT c.conversation_id,c.app_id,c.updated_at,
              CASE WHEN c.participant_one_id=$2 THEN c.participant_two_id ELSE c.participant_one_id END AS other_user_id,
              m.message_id,m.message_sequence,m.sender_id,m.client_message_id,m.body,m.created_at,m.moderation_removed_at
       FROM social_conversations c
       JOIN social_conversation_members cm
         ON cm.app_id=c.app_id AND cm.conversation_id=c.conversation_id AND cm.app_user_id=$2
       LEFT JOIN LATERAL (
         SELECT message_id,message_sequence,sender_id,client_message_id,body,created_at,moderation_removed_at
         FROM social_messages
         WHERE app_id=c.app_id AND conversation_id=c.conversation_id
           AND message_sequence>cm.cleared_through_sequence
         ORDER BY message_sequence DESC LIMIT 1
       ) m ON TRUE
       WHERE c.app_id=$1
       ORDER BY COALESCE(m.message_sequence,0) DESC,c.updated_at DESC
       LIMIT $3 OFFSET $4`,
      [input.appId,input.userId,input.limit,input.offset],
    );
    return result.rows.map((row): ConversationListItem => ({
      conversationId: row.conversation_id,
      appId: row.app_id as AppId,
      otherUserId: row.other_user_id as AppUserId,
      updatedAt: row.updated_at,
      lastMessage: row.message_id ? {
        messageId: row.message_id,
        messageSequence: String(row.message_sequence),
        appId: row.app_id as AppId,
        conversationId: row.conversation_id,
        senderId: row.sender_id as AppUserId,
        clientMessageId: row.client_message_id,
        body: row.moderation_removed_at ? "[پیام حذف شده]" : row.body,
        createdAt: row.created_at,
      } : null,
    }));
  }

  async listMessages(input: {
    appId: AppId; conversationId: string; actorId: AppUserId; beforeSequence: string | null; limit: number;
  }): Promise<MessagePage> {
    const member = await this.pool.query(
      "SELECT cleared_through_sequence FROM social_conversation_members WHERE app_id=$1 AND conversation_id=$2 AND app_user_id=$3",
      [input.appId,input.conversationId,input.actorId],
    );
    if (!member.rows[0]) throw new MessagingNotFoundError();
    const cleared = String(member.rows[0].cleared_through_sequence);
    const result = await this.pool.query<MessageRow>(
      `SELECT * FROM social_messages
       WHERE app_id=$1 AND conversation_id=$2 AND message_sequence>$3
         AND ($4::bigint IS NULL OR message_sequence<$4::bigint)
       ORDER BY message_sequence DESC LIMIT $5`,
      [input.appId,input.conversationId,cleared,input.beforeSequence,input.limit+1],
    );
    const hasMore = result.rows.length > input.limit;
    const selected = result.rows.slice(0,input.limit);
    const nextCursor = hasMore && selected.length ? String(selected[selected.length-1]!.message_sequence) : null;
    return { messages:selected.reverse().map(mapMessage), nextCursor };
  }

  async clearHistory(input: { appId: AppId; conversationId: string; actorId: AppUserId }): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      const conversation = await client.query(
        "SELECT conversation_id FROM social_conversations WHERE app_id=$1 AND conversation_id=$2 FOR UPDATE",
        [input.appId,input.conversationId],
      );
      if (!conversation.rowCount) throw new MessagingNotFoundError();
      const member = await client.query(
        "SELECT app_user_id FROM social_conversation_members WHERE app_id=$1 AND conversation_id=$2 AND app_user_id=$3 FOR UPDATE",
        [input.appId,input.conversationId,input.actorId],
      );
      if (!member.rowCount) throw new MessagingNotFoundError();
      const latest = await client.query(
        "SELECT COALESCE(MAX(message_sequence),0)::text AS sequence FROM social_messages WHERE app_id=$1 AND conversation_id=$2",
        [input.appId,input.conversationId],
      );
      await client.query(
        "UPDATE social_conversation_members SET cleared_through_sequence=GREATEST(cleared_through_sequence,$4::bigint) WHERE app_id=$1 AND conversation_id=$2 AND app_user_id=$3",
        [input.appId,input.conversationId,input.actorId,latest.rows[0]?.sequence ?? "0"],
      );
    });
  }

  private async lockFriendshipPair(client: PoolClient, appId: AppId, first: AppUserId, second: AppUserId): Promise<void> {
    const pair = [first, second].sort();
    // JSON tuple encoding avoids collisions when identifiers contain delimiters.
    const lockKey = JSON.stringify([appId, pair[0], pair[1]]);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey]);
  }

  async sendFriendRequest(input: { appId: AppId; requesterId: AppUserId; addresseeId: AppUserId; now: Date }): Promise<FriendshipRecord> {
    if (input.requesterId === input.addresseeId) throw new FriendshipConflictError("You cannot send a friend request to yourself.");
    return inTransaction(this.pool, async (client) => {
      await this.lockFriendshipPair(client,input.appId,input.requesterId,input.addresseeId);
      const accounts = await client.query(
        "SELECT app_user_id FROM social_app_accounts WHERE app_id=$1 AND app_user_id=ANY($2::varchar[]) ORDER BY app_user_id FOR UPDATE",
        [input.appId,[input.requesterId,input.addresseeId]],
      );
      if (accounts.rowCount !== 2) throw new FriendshipNotFoundError("One or both accounts do not exist in this application.");
      const blocked = await client.query(
        "SELECT 1 FROM social_user_blocks WHERE app_id=$1 AND ((blocker_id=$2 AND blocked_id=$3) OR (blocker_id=$3 AND blocked_id=$2))",
        [input.appId,input.requesterId,input.addresseeId],
      );
      if (blocked.rowCount) throw new FriendshipPermissionError("A friendship request cannot be sent because one account has blocked the other.");
      const current = await client.query<FriendshipRow>(
        "SELECT * FROM social_friendships WHERE app_id=$1 AND ((requester_id=$2 AND addressee_id=$3) OR (requester_id=$3 AND addressee_id=$2)) FOR UPDATE",
        [input.appId,input.requesterId,input.addresseeId],
      );
      if (current.rows[0]?.status === "pending") throw new FriendshipConflictError("A friend request is already pending.");
      if (current.rows[0]?.status === "accepted") throw new FriendshipConflictError("These accounts are already friends.");
      const result = await client.query<FriendshipRow>(
        `INSERT INTO social_friendships(app_id,requester_id,addressee_id,status,created_at,updated_at)
         VALUES($1,$2,$3,'pending',$4,$4)
         ON CONFLICT (app_id,least_user_id,greatest_user_id) DO UPDATE SET
           requester_id=EXCLUDED.requester_id,addressee_id=EXCLUDED.addressee_id,
           status='pending',created_at=EXCLUDED.created_at,updated_at=EXCLUDED.updated_at
         RETURNING *`,
        [input.appId,input.requesterId,input.addresseeId,input.now],
      );
      const saved = result.rows[0];
      if (!saved) throw new Error("FRIENDSHIP_REQUEST_SAVE_FAILED");
      await this.appendAuditEventWithClient(client, {
        id: randomUUID(), appId: input.appId,
        actor: { type: "user", id: input.requesterId },
        action: "friendship.request_sent", resourceType: "friendship",
        resourceId: saved.request_id, outcome: "success", correlationId: saved.request_id,
        occurredAt: input.now, metadata: { targetUserId: input.addresseeId },
      });
      return mapFriendship(saved);
    });
  }

  async respondToFriendRequest(input: { appId: AppId; requestId: string; actorId: AppUserId; accept: boolean; now: Date }): Promise<FriendshipRecord> {
    return inTransaction(this.pool, async (client) => {
      // Read the pair first, then acquire the same advisory lock used by block/send/message.
      // This preserves a single lock order and prevents accepting a request concurrently with a block.
      const candidate = await client.query<FriendshipRow>(
        "SELECT * FROM social_friendships WHERE request_id=$1 AND app_id=$2",
        [input.requestId,input.appId],
      );
      if (!candidate.rows[0]) throw new FriendshipNotFoundError("Friend request was not found.");
      await this.lockFriendshipPair(client,input.appId,candidate.rows[0].requester_id as AppUserId,candidate.rows[0].addressee_id as AppUserId);
      const row = await client.query<FriendshipRow>(
        "SELECT * FROM social_friendships WHERE request_id=$1 AND app_id=$2 FOR UPDATE",
        [input.requestId,input.appId],
      );
      if (!row.rows[0]) throw new FriendshipNotFoundError("Friend request was not found.");
      if (row.rows[0].addressee_id !== input.actorId) throw new FriendshipPermissionError("Only the recipient can respond to this request.");
      if (row.rows[0].status !== "pending") throw new FriendshipConflictError("This request is no longer pending.");
      if (input.accept) {
        const blocked = await client.query(
          "SELECT 1 FROM social_user_blocks WHERE app_id=$1 AND ((blocker_id=$2 AND blocked_id=$3) OR (blocker_id=$3 AND blocked_id=$2))",
          [input.appId,row.rows[0].requester_id,row.rows[0].addressee_id],
        );
        if (blocked.rowCount) throw new FriendshipPermissionError("A blocked account pair cannot become friends.");
      }
      const result = await client.query<FriendshipRow>(
        "UPDATE social_friendships SET status=$3,updated_at=$4 WHERE request_id=$1 AND app_id=$2 RETURNING *",
        [input.requestId,input.appId,input.accept ? "accepted" : "rejected",input.now],
      );
      const saved = result.rows[0];
      if (!saved) throw new Error("FRIENDSHIP_REQUEST_UPDATE_FAILED");
      await this.appendAuditEventWithClient(client, {
        id: randomUUID(), appId: input.appId,
        actor: { type: "user", id: input.actorId },
        action: input.accept ? "friendship.request_accepted" : "friendship.request_rejected",
        resourceType: "friendship", resourceId: input.requestId, outcome: "success",
        correlationId: input.requestId, occurredAt: input.now,
        metadata: { requesterId: row.rows[0].requester_id, addresseeId: row.rows[0].addressee_id },
      });
      return mapFriendship(saved);
    });
  }

  async cancelFriendRequest(input: { appId: AppId; requestId: string; actorId: AppUserId; now: Date }): Promise<boolean> {
    return inTransaction(this.pool, async (client) => {
      const result = await client.query(
        "UPDATE social_friendships SET status='cancelled',updated_at=$4 WHERE request_id=$1 AND app_id=$2 AND requester_id=$3 AND status='pending'",
        [input.requestId,input.appId,input.actorId,input.now],
      );
      if (result.rowCount === 0) {
        const exists = await client.query("SELECT 1 FROM social_friendships WHERE request_id=$1 AND app_id=$2",[input.requestId,input.appId]);
        if (!exists.rowCount) throw new FriendshipNotFoundError("Friend request was not found.");
        throw new FriendshipPermissionError("Only the requester can cancel a pending request.");
      }
      await this.appendAuditEventWithClient(client, {
        id: randomUUID(), appId: input.appId,
        actor: { type: "user", id: input.actorId },
        action: "friendship.request_cancelled", resourceType: "friendship",
        resourceId: input.requestId, outcome: "success", correlationId: input.requestId,
        occurredAt: input.now, metadata: {},
      });
      return true;
    });
  }

  async removeFriendship(input: { appId: AppId; userId: AppUserId; friendId: AppUserId; now: Date }): Promise<boolean> {
    if (input.userId === input.friendId) throw new FriendshipConflictError("Invalid friendship pair.");
    return inTransaction(this.pool, async (client) => {
      await this.lockFriendshipPair(client,input.appId,input.userId,input.friendId);
      const result = await client.query(
        "UPDATE social_friendships SET status='removed',updated_at=$4 WHERE app_id=$1 AND status='accepted' AND ((requester_id=$2 AND addressee_id=$3) OR (requester_id=$3 AND addressee_id=$2)) RETURNING request_id",
        [input.appId,input.userId,input.friendId,input.now],
      );
      if (result.rowCount === 1) {
        await this.appendAuditEventWithClient(client, {
          id: randomUUID(), appId: input.appId,
          actor: { type: "user", id: input.userId },
          action: "friendship.removed", resourceType: "friendship",
          resourceId: result.rows[0].request_id, outcome: "success",
          correlationId: result.rows[0].request_id, occurredAt: input.now,
          metadata: { targetUserId: input.friendId },
        });
      }
      return result.rowCount === 1;
    });
  }

  async blockUser(input: { appId: AppId; blockerId: AppUserId; blockedId: AppUserId; now: Date }): Promise<void> {
    if (input.blockerId === input.blockedId) throw new FriendshipConflictError("You cannot block yourself.");
    await inTransaction(this.pool, async (client) => {
      await this.lockFriendshipPair(client,input.appId,input.blockerId,input.blockedId);
      const accounts = await client.query(
        "SELECT app_user_id FROM social_app_accounts WHERE app_id=$1 AND app_user_id=ANY($2::varchar[]) ORDER BY app_user_id FOR UPDATE",
        [input.appId,[input.blockerId,input.blockedId]],
      );
      if (accounts.rowCount !== 2) throw new FriendshipNotFoundError("One or both accounts do not exist in this application.");
      const blocked = await client.query(
        "INSERT INTO social_user_blocks(app_id,blocker_id,blocked_id,created_at) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING blocker_id",
        [input.appId,input.blockerId,input.blockedId,input.now],
      );
      await client.query(
        "UPDATE social_friendships SET status='removed',updated_at=$4 WHERE app_id=$1 AND status IN ('pending','accepted') AND ((requester_id=$2 AND addressee_id=$3) OR (requester_id=$3 AND addressee_id=$2))",
        [input.appId,input.blockerId,input.blockedId,input.now],
      );
      if (blocked.rowCount === 1) {
        await this.appendAuditEventWithClient(client, {
          id: randomUUID(), appId: input.appId,
          actor: { type: "user", id: input.blockerId },
          action: "friendship.user_blocked", resourceType: "user_block",
          resourceId: input.blockedId, outcome: "success", correlationId: randomUUID(),
          occurredAt: input.now, metadata: {},
        });
      }
    });
  }

  async unblockUser(input: { appId: AppId; blockerId: AppUserId; blockedId: AppUserId }): Promise<boolean> {
    return inTransaction(this.pool, async (client) => {
      const result = await client.query(
        "DELETE FROM social_user_blocks WHERE app_id=$1 AND blocker_id=$2 AND blocked_id=$3 RETURNING blocked_id",
        [input.appId,input.blockerId,input.blockedId],
      );
      if (result.rowCount === 1) {
        await this.appendAuditEventWithClient(client, {
          id: randomUUID(), appId: input.appId,
          actor: { type: "user", id: input.blockerId },
          action: "friendship.user_unblocked", resourceType: "user_block",
          resourceId: input.blockedId, outcome: "success", correlationId: randomUUID(),
          occurredAt: new Date(), metadata: {},
        });
      }
      return result.rowCount === 1;
    });
  }

  async listFriends(input: { appId: AppId; userId: AppUserId; limit: number; offset: number }): Promise<readonly AppUserId[]> {
    const result = await this.pool.query(
      `SELECT CASE WHEN requester_id=$2 THEN addressee_id ELSE requester_id END AS friend_id
       FROM social_friendships WHERE app_id=$1 AND status='accepted'
       AND (requester_id=$2 OR addressee_id=$2)
       ORDER BY updated_at DESC LIMIT $3 OFFSET $4`,
      [input.appId,input.userId,input.limit,input.offset],
    );
    return result.rows.map(row => row.friend_id as AppUserId);
  }

  async listFriendRequests(input: { appId: AppId; userId: AppUserId; direction: "incoming" | "outgoing"; limit: number; offset: number }): Promise<readonly FriendshipRecord[]> {
    const column = input.direction === "incoming" ? "addressee_id" : "requester_id";
    const result = await this.pool.query<FriendshipRow>(
      `SELECT * FROM social_friendships WHERE app_id=$1 AND status='pending' AND ${column}=$2
       ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
      [input.appId,input.userId,input.limit,input.offset],
    );
    return result.rows.map(mapFriendship);
  }

  async isBlocked(input: { appId: AppId; blockerId: AppUserId; blockedId: AppUserId }): Promise<boolean> {
    const result = await this.pool.query(
      "SELECT 1 FROM social_user_blocks WHERE app_id=$1 AND blocker_id=$2 AND blocked_id=$3",
      [input.appId,input.blockerId,input.blockedId],
    );
    return result.rowCount === 1;
  }

  async findByAccount(input: { readonly appId: AppId; readonly appUserId: AppUserId }): Promise<AppProfile | null> {
    const result = await this.pool.query<ProfileRow>(
      "SELECT app_id,app_user_id,username,display_name,bio,avatar_url,created_at,updated_at FROM social_app_profiles WHERE app_id=$1 AND app_user_id=$2",
      [input.appId,input.appUserId],
    );
    return result.rows[0] ? mapProfile(result.rows[0]) : null;
  }

  async findByUsername(input: { readonly appId: AppId; readonly username: string }): Promise<AppProfile | null> {
    const result = await this.pool.query<ProfileRow>(
      "SELECT app_id,app_user_id,username,display_name,bio,avatar_url,created_at,updated_at FROM social_app_profiles WHERE app_id=$1 AND username=$2",
      [input.appId,input.username],
    );
    return result.rows[0] ? mapProfile(result.rows[0]) : null;
  }

  async saveAtomically(profile: AppProfile): Promise<AppProfile> {
    try {
      const result = await this.pool.query<ProfileRow>(
        `INSERT INTO social_app_profiles
         (app_id,app_user_id,username,display_name,bio,avatar_url,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (app_id,app_user_id) DO UPDATE SET
           username=EXCLUDED.username, display_name=EXCLUDED.display_name,
           bio=EXCLUDED.bio, avatar_url=EXCLUDED.avatar_url, updated_at=EXCLUDED.updated_at
         RETURNING app_id,app_user_id,username,display_name,bio,avatar_url,created_at,updated_at`,
        [profile.appId,profile.appUserId,profile.username,profile.displayName,profile.bio,
          profile.avatarUrl,profile.createdAt,profile.updatedAt],
      );
      if (!result.rows[0]) throw new Error("PROFILE_SAVE_FAILED");
      return mapProfile(result.rows[0]);
    } catch (error) {
      if (typeof error === "object" && error !== null && "constraint" in error &&
          (error as { constraint?: string }).constraint === "social_app_profiles_username_unique") {
        throw new ProfileUsernameConflictError();
      }
      throw error;
    }
  }

  async issue(appId: AppId, nonce: string, expiresAt: Date, now: Date): Promise<void> {
    if (!appId || typeof nonce !== "string" || nonce.length < 16 || nonce.length > 512 ||
        !(expiresAt instanceof Date) || !Number.isFinite(expiresAt.getTime()) ||
        !(now instanceof Date) || !Number.isFinite(now.getTime()) || expiresAt <= now) {
      throw new TypeError("Invalid credential nonce issuance request.");
    }
    const digest = createHash("sha256").update(nonce, "utf8").digest("hex");
    await this.pool.query("DELETE FROM social_credential_nonces WHERE expires_at <= $1", [now]);
    await this.pool.query(
      "INSERT INTO social_credential_nonces (app_id, digest, expires_at, created_at) VALUES ($1,$2,$3,$4)",
      [appId, digest, expiresAt, now],
    );
  }

  async consume(appId: AppId, nonce: string): Promise<boolean> {
    if (!appId || typeof nonce !== "string" || nonce.length < 16 || nonce.length > 512) return false;
    const digest = createHash("sha256").update(nonce, "utf8").digest("hex");
    const now = new Date();
    const result = await this.pool.query(
      `UPDATE social_credential_nonces SET consumed_at=$3
       WHERE app_id=$1 AND digest=$2 AND consumed_at IS NULL AND expires_at>$3
       RETURNING digest`,
      [appId, digest, now],
    );
    return result.rowCount === 1;
  }

  async consumeOnce(input: { readonly digest: string; readonly expiresAt: Date; readonly now: Date }): Promise<boolean> {
    if (!/^[0-9a-f]{64}$/.test(input.digest)) throw new TypeError("Invalid Telegram initData replay digest.");
    return inTransaction(this.pool, async (client) => {
      await client.query("DELETE FROM social_telegram_initdata_replays WHERE expires_at <= $1", [input.now]);
      const inserted = await client.query(
        `INSERT INTO social_telegram_initdata_replays (digest, expires_at, created_at)
         VALUES ($1, $2, $3) ON CONFLICT (digest) DO NOTHING RETURNING digest`,
        [input.digest, input.expiresAt, input.now],
      );
      return inserted.rowCount === 1;
    });
  }

  /** Remove expired one-time authentication artifacts in bounded, concurrency-safe batches. */
  async pruneExpiredSecurityArtifacts(input: { readonly now: Date; readonly limit?: number }): Promise<{ readonly credentialNoncesDeleted: number; readonly telegramReplaysDeleted: number }> {
    if (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) {
      throw new TypeError("A valid security-artifact cleanup timestamp is required.");
    }
    const limit = input.limit ?? 500;
    if (!Number.isInteger(limit) || limit < 1 || limit > 5000) {
      throw new TypeError("Security-artifact cleanup limit must be between 1 and 5000.");
    }
    return inTransaction(this.pool, async (client) => {
      const nonces = await client.query(
        `WITH expired AS (
           SELECT ctid FROM social_credential_nonces
           WHERE expires_at <= $1 ORDER BY expires_at LIMIT $2 FOR UPDATE SKIP LOCKED
         )
         DELETE FROM social_credential_nonces n USING expired
         WHERE n.ctid = expired.ctid RETURNING 1`,
        [input.now, limit],
      );
      const replays = await client.query(
        `WITH expired AS (
           SELECT ctid FROM social_telegram_initdata_replays
           WHERE expires_at <= $1 ORDER BY expires_at LIMIT $2 FOR UPDATE SKIP LOCKED
         )
         DELETE FROM social_telegram_initdata_replays r USING expired
         WHERE r.ctid = expired.ctid RETURNING 1`,
        [input.now, limit],
      );
      return { credentialNoncesDeleted: nonces.rowCount ?? 0, telegramReplaysDeleted: replays.rowCount ?? 0 };
    });
  }

  async verifyChain(appId: string): Promise<AuditChainVerification> {
    return inTransaction(this.pool, async (client) => {
      await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const events = await client.query<{
        id:string; app_id:string; sequence:string; actor_type:"user"|"admin"|"service"|"system"; actor_id:string;
        action:string; resource_type:string; resource_id:string|null; outcome:"success"|"denied"|"failure";
        reason_code:string|null; correlation_id:string; metadata:Record<string,unknown>; occurred_at:Date;
        previous_hash:string; event_hash:string;
      }>(
        `SELECT id,app_id,sequence,actor_type,actor_id,action,resource_type,resource_id,outcome,
                reason_code,correlation_id,metadata,occurred_at,previous_hash,event_hash
         FROM social_audit_events WHERE app_id=$1 ORDER BY sequence ASC`, [appId],
      );
      const head = await client.query<ChainHeadRow>(
        "SELECT sequence,last_hash FROM social_audit_chain_heads WHERE app_id=$1", [appId],
      );
      let previousHash = "0".repeat(64);
      let expectedSequence = 1n;
      let checkedEvents = 0;
      let failure: AuditChainVerification["failure"] = null;
      let firstInvalidSequence: string | null = null;
      for (const row of events.rows) {
        const sequence = BigInt(row.sequence);
        if (sequence !== expectedSequence) { failure="sequence_gap"; firstInvalidSequence=row.sequence; break; }
        if (row.previous_hash !== previousHash) { failure="previous_hash_mismatch"; firstInvalidSequence=row.sequence; break; }
        const payload = {
          id:row.id, appId:row.app_id, actor:{type:row.actor_type,id:row.actor_id}, action:row.action,
          resourceType:row.resource_type, resourceId:row.resource_id, outcome:row.outcome,
          reasonCode:row.reason_code, correlationId:row.correlation_id, metadata:row.metadata,
          occurredAt:row.occurred_at.toISOString(),
        };
        const calculated = createHash("sha256").update(previousHash).update(stableJson(payload)).digest("hex");
        if (calculated !== row.event_hash) { failure="event_hash_mismatch"; firstInvalidSequence=row.sequence; break; }
        previousHash=row.event_hash;
        expectedSequence++;
        checkedEvents++;
      }
      const expectedHeadSequence=(expectedSequence-1n).toString();
      const actualHeadSequence=head.rows[0]?.sequence ?? "0";
      if (!failure && (actualHeadSequence !== expectedHeadSequence ||
          (head.rows[0]?.last_hash ?? "0".repeat(64)) !== previousHash)) {
        failure="head_mismatch";
        firstInvalidSequence=expectedHeadSequence === "0" ? null : expectedHeadSequence;
      }
      return {appId,valid:failure===null,checkedEvents,
        firstInvalidSequence,failure,expectedHeadSequence,actualHeadSequence};
    });
  }

  async appendAtomically(event: AuditEvent): Promise<AuditEvent> {
    return inTransaction(this.pool, async (client) => this.appendAuditEventWithClient(client, event));
  }

  private async appendAuditEventWithClient(client: PoolClient, event: AuditEvent): Promise<AuditEvent> {
    event = await validateAuditEvent(event);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [event.appId]);
    const head = await client.query<ChainHeadRow>(
      "SELECT sequence,last_hash FROM social_audit_chain_heads WHERE app_id=$1 FOR UPDATE", [event.appId],
    );
    const sequence = head.rows[0] ? BigInt(head.rows[0].sequence) + 1n : 1n;
    const previousHash = head.rows[0]?.last_hash ?? "0".repeat(64);
    const payload = {
      id:event.id, appId:event.appId, actor:event.actor, action:event.action,
      resourceType:event.resourceType, resourceId:event.resourceId ?? null,
      outcome:event.outcome, reasonCode:event.reasonCode ?? null,
      correlationId:event.correlationId, metadata:event.metadata, occurredAt:event.occurredAt.toISOString(),
    };
    const hash = createHash("sha256").update(previousHash).update(stableJson(payload)).digest("hex");
    await client.query(
      `INSERT INTO social_audit_events
       (id,app_id,sequence,actor_type,actor_id,action,resource_type,resource_id,outcome,reason_code,correlation_id,metadata,occurred_at,previous_hash,event_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15)`,
      [event.id,event.appId,sequence.toString(),event.actor.type,event.actor.id,event.action,event.resourceType,
        event.resourceId ?? null,event.outcome,event.reasonCode ?? null,event.correlationId,
        JSON.stringify(event.metadata),event.occurredAt,previousHash,hash],
    );
    await client.query(
      `INSERT INTO social_audit_chain_heads (app_id,sequence,last_hash) VALUES ($1,$2,$3)
       ON CONFLICT (app_id) DO UPDATE SET sequence=EXCLUDED.sequence,last_hash=EXCLUDED.last_hash`,
      [event.appId,sequence.toString(),hash],
    );
    return event;
  }

  async listNotifications(input: { appId: AppId; userId: AppUserId; before: string | null; limit: number }): Promise<NotificationPage> {
    const result = await this.pool.query<NotificationRow>(
      `SELECT * FROM social_notifications WHERE app_id=$1 AND recipient_id=$2
       AND ($3::bigint IS NULL OR notification_sequence<$3::bigint)
       ORDER BY notification_sequence DESC LIMIT $4`,
      [input.appId,input.userId,input.before,input.limit+1],
    );
    const hasMore = result.rows.length > input.limit;
    const selected = result.rows.slice(0,input.limit);
    return { notifications: selected.map(mapNotification),
      nextCursor: hasMore && selected.length ? String(selected[selected.length-1]!.notification_sequence) : null };
  }

  async unreadNotificationCount(input: { appId: AppId; userId: AppUserId }): Promise<number> {
    const result = await this.pool.query(
      "SELECT count(*)::int AS count FROM social_notifications WHERE app_id=$1 AND recipient_id=$2 AND read_at IS NULL",
      [input.appId,input.userId],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async markNotificationRead(input: { appId: AppId; userId: AppUserId; notificationId: string; now: Date }): Promise<boolean> {
    const result = await this.pool.query(
      "UPDATE social_notifications SET read_at=COALESCE(read_at,$4) WHERE app_id=$1 AND recipient_id=$2 AND notification_id=$3",
      [input.appId,input.userId,input.notificationId,input.now],
    );
    return result.rowCount === 1;
  }

  async setNotificationPreference(input: { appId: AppId; userId: AppUserId; notificationType: string; enabled: boolean; now: Date }): Promise<NotificationPreference> {
    const result = await this.pool.query<NotificationPreferenceRow>(
      `INSERT INTO social_notification_preferences(app_id,app_user_id,notification_type,enabled,updated_at)
       VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(app_id,app_user_id,notification_type) DO UPDATE
       SET enabled=EXCLUDED.enabled,updated_at=EXCLUDED.updated_at RETURNING *`,
      [input.appId,input.userId,input.notificationType,input.enabled,input.now],
    );
    if (!result.rows[0]) throw new Error("NOTIFICATION_PREFERENCE_SAVE_FAILED");
    return mapNotificationPreference(result.rows[0]);
  }

  async listNotificationPreferences(input: { appId: AppId; userId: AppUserId }): Promise<readonly NotificationPreference[]> {
    const result = await this.pool.query<NotificationPreferenceRow>(
      "SELECT * FROM social_notification_preferences WHERE app_id=$1 AND app_user_id=$2 ORDER BY notification_type",
      [input.appId,input.userId],
    );
    return result.rows.map(mapNotificationPreference);
  }

  async markConversationRead(input: { appId: AppId; conversationId: string; userId: AppUserId }): Promise<string> {
    return inTransaction(this.pool, async (client) => {
      const member = await client.query(
        "SELECT last_read_sequence FROM social_conversation_members WHERE app_id=$1 AND conversation_id=$2 AND app_user_id=$3 FOR UPDATE",
        [input.appId,input.conversationId,input.userId],
      );
      if (!member.rows[0]) throw new NotificationNotFoundError();
      const latest = await client.query(
        "SELECT COALESCE(MAX(message_sequence),0)::text AS sequence FROM social_messages WHERE app_id=$1 AND conversation_id=$2",
        [input.appId,input.conversationId],
      );
      const sequence = String(latest.rows[0]?.sequence ?? "0");
      const updated = await client.query(
        `UPDATE social_conversation_members SET last_read_sequence=GREATEST(last_read_sequence,$4::bigint)
         WHERE app_id=$1 AND conversation_id=$2 AND app_user_id=$3 RETURNING last_read_sequence::text AS sequence`,
        [input.appId,input.conversationId,input.userId,sequence],
      );
      return String(updated.rows[0]?.sequence ?? sequence);
    });
  }

  async getConversationReadState(input: { appId: AppId; conversationId: string; userId: AppUserId }): Promise<readonly ConversationReadState[]> {
    const membership = await this.pool.query(
      "SELECT 1 FROM social_conversation_members WHERE app_id=$1 AND conversation_id=$2 AND app_user_id=$3",
      [input.appId,input.conversationId,input.userId],
    );
    if (!membership.rowCount) throw new NotificationNotFoundError();
    const result = await this.pool.query(
      "SELECT app_user_id,last_read_sequence::text AS sequence FROM social_conversation_members WHERE app_id=$1 AND conversation_id=$2 ORDER BY app_user_id",
      [input.appId,input.conversationId],
    );
    return result.rows.map(row => ({ appUserId: row.app_user_id as AppUserId, lastReadSequence: String(row.sequence) }));
  }

  async getNotificationOutboxStats(input: { appId: AppId; now: Date }): Promise<NotificationOutboxStats> {
    if (!input.appId || !(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) throw new TypeError("Invalid notification outbox stats query.");
    const result = await this.pool.query(
      `SELECT
         count(*) FILTER (WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL)::int AS pending,
         count(*) FILTER (WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL AND available_at <= $2 AND (locked_until IS NULL OR locked_until <= $2))::int AS ready,
         count(*) FILTER (WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL AND available_at > $2 AND (locked_until IS NULL OR locked_until <= $2))::int AS scheduled,
         count(*) FILTER (WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL AND locked_until > $2)::int AS leased,
         count(*) FILTER (WHERE dispatched_at IS NOT NULL)::int AS dispatched,
         count(*) FILTER (WHERE dead_lettered_at IS NOT NULL)::int AS dead_lettered,
         min(created_at) FILTER (WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL) AS oldest_pending_at
       FROM social_notification_outbox WHERE app_id=$1`,
      [input.appId,input.now],
    );
    const row = result.rows[0];
    return { pending:Number(row?.pending ?? 0), ready:Number(row?.ready ?? 0), scheduled:Number(row?.scheduled ?? 0),
      leased:Number(row?.leased ?? 0), dispatched:Number(row?.dispatched ?? 0), deadLettered:Number(row?.dead_lettered ?? 0),
      oldestPendingAt:row?.oldest_pending_at ?? null };
  }

  async claimNotificationOutbox(input: { now: Date; lockUntil: Date; limit: number }): Promise<readonly NotificationOutboxEvent[]> {
    if (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())
      || !(input.lockUntil instanceof Date) || !Number.isFinite(input.lockUntil.getTime())
      || input.lockUntil <= input.now || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 1000) {
      throw new TypeError("Invalid notification outbox claim window or limit.");
    }
    // A batch token fences every event in this claim. eventId remains part of
    // every acknowledgement, so a token cannot be used against another event.
    const leaseToken = randomUUID();
    return inTransaction(this.pool, async (client) => {
      const result = await client.query(
        `WITH candidates AS (
           SELECT event_id FROM social_notification_outbox
           WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL AND available_at <= $1
             AND (locked_until IS NULL OR locked_until <= $1)
           ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT $3
         )
         UPDATE social_notification_outbox o
         SET locked_until=$2, lease_token=$4, attempts=o.attempts+1
         FROM candidates c WHERE o.event_id=c.event_id
         RETURNING o.*`,
        [input.now,input.lockUntil,input.limit,leaseToken],
      );
      return result.rows.map(row => ({
        eventId: row.event_id, appId: row.app_id as AppId, eventKey: row.event_key,
        recipientId: row.recipient_id as AppUserId, eventType: row.event_type,
        payload: row.payload ?? {}, createdAt: row.created_at, attempts: Number(row.attempts),
        leaseToken: row.lease_token,
      }));
    });
  }

  async renewNotificationOutboxLease(input: { eventId: string; leaseToken: string; now: Date; lockUntil: Date }): Promise<boolean> {
    if (!input.eventId || !input.leaseToken || !(input.now instanceof Date) || !Number.isFinite(input.now.getTime())
      || !(input.lockUntil instanceof Date) || !Number.isFinite(input.lockUntil.getTime()) || input.lockUntil <= input.now) {
      throw new TypeError("Invalid notification outbox lease renewal.");
    }
    const result = await this.pool.query(
      `UPDATE social_notification_outbox
       SET locked_until=$4
       WHERE event_id=$1 AND lease_token=$2 AND locked_until > $3
         AND dispatched_at IS NULL AND dead_lettered_at IS NULL`,
      [input.eventId,input.leaseToken,input.now,input.lockUntil],
    );
    return result.rowCount === 1;
  }

  async completeNotificationOutbox(input: { eventId: string; leaseToken: string; now: Date }): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE social_notification_outbox
       SET dispatched_at=$3,locked_until=NULL,lease_token=NULL,last_error=NULL
       WHERE event_id=$1 AND lease_token=$2 AND locked_until > $3 AND dispatched_at IS NULL`,
      [input.eventId,input.leaseToken,input.now],
    );
    return result.rowCount === 1;
  }

  async failNotificationOutbox(input: { eventId: string; leaseToken: string; now: Date; availableAt: Date; error: string; deadLetter: boolean }): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE social_notification_outbox
       SET available_at=$4,locked_until=NULL,lease_token=NULL,last_error=$5,
           dead_lettered_at=CASE WHEN $6 THEN $3 ELSE NULL END
       WHERE event_id=$1 AND lease_token=$2 AND locked_until > $3
         AND dispatched_at IS NULL AND dead_lettered_at IS NULL`,
      [input.eventId,input.leaseToken,input.now,input.availableAt,input.error.slice(0,500),input.deadLetter],
    );
    return result.rowCount === 1;
  }



  async listNotificationDeadLetters(input: { appId: AppId; before: string | null; limit: number }): Promise<import("../notifications/notifications.types.js").NotificationDeadLetterPage> {
    if (!input.appId || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new TypeError("Invalid dead-letter query.");
    }
    let cursor: { createdAt: Date; eventId: string } | null = null;
    if (input.before !== null) {
      try {
        const decoded = JSON.parse(Buffer.from(input.before, "base64url").toString("utf8")) as { createdAt?: unknown; eventId?: unknown };
        const createdAt = new Date(String(decoded.createdAt));
        if (!decoded.eventId || !Number.isFinite(createdAt.getTime())) throw new Error();
        cursor = { createdAt, eventId: String(decoded.eventId) };
      } catch { throw new TypeError("Invalid dead-letter cursor."); }
    }
    const result = await this.pool.query(
      `SELECT event_id,app_id,event_key,recipient_id,event_type,attempts,last_error,created_at,dead_lettered_at
       FROM social_notification_outbox
       WHERE app_id=$1 AND dead_lettered_at IS NOT NULL
         AND ($2::timestamptz IS NULL OR (created_at,event_id)<($2,$3))
       ORDER BY created_at DESC,event_id DESC LIMIT $4`,
      [input.appId,cursor?.createdAt ?? null,cursor?.eventId ?? null,input.limit+1],
    );
    const rows = result.rows.slice(0,input.limit);
    const events = rows.map(row => ({
      eventId:row.event_id as string, appId:row.app_id as AppId, eventKey:row.event_key as string,
      recipientId:row.recipient_id as AppUserId, eventType:row.event_type as string,
      attempts:Number(row.attempts), lastError:row.last_error as string|null,
      createdAt:row.created_at as Date, deadLetteredAt:row.dead_lettered_at as Date,
    }));
    const last = events.at(-1);
    const nextCursor = result.rows.length > input.limit && last
      ? Buffer.from(JSON.stringify({createdAt:last.createdAt.toISOString(),eventId:last.eventId})).toString("base64url")
      : null;
    return { events, nextCursor };
  }

  async requeueNotificationDeadLetter(input: { appId: AppId; eventId: string; now: Date }): Promise<boolean> {
    if (!input.appId || !input.eventId || !(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) {
      throw new TypeError("Invalid dead-letter requeue input.");
    }
    return inTransaction(this.pool, async client => {
      const updated = await client.query(
        `UPDATE social_notification_outbox
         SET dead_lettered_at=NULL,attempts=0,available_at=$3,locked_until=NULL,lease_token=NULL,last_error=NULL
         WHERE app_id=$1 AND event_id=$2 AND dead_lettered_at IS NOT NULL AND dispatched_at IS NULL
         RETURNING event_id,event_type,attempts`,
        [input.appId,input.eventId,input.now],
      );
      if (!updated.rowCount) return false;
      await this.appendAuditEventWithClient(client,{
        id:randomUUID(),appId:input.appId,actor:{type:"service",id:"notification-outbox-operations"},
        action:"notification.outbox_dead_letter_requeued",resourceType:"notification_outbox_event",
        resourceId:input.eventId,outcome:"success",correlationId:input.eventId,occurredAt:input.now,
        metadata:{eventType:String(updated.rows[0].event_type),attemptsReset:true},
      });
      return true;
    });
  }

  private mapModerationAction(row: QueryResultRow): ModerationAction {
    return {actionId:row.action_id,appId:row.app_id as AppId,actorId:row.actor_id as AppUserId,
      targetUserId:row.target_user_id as AppUserId|null,messageId:row.message_id,type:row.action_type as ModerationActionType,
      reasonCode:row.reason_code,note:row.note,createdAt:row.created_at,expiresAt:row.expires_at,revokedAt:row.revoked_at};
  }

  async executeAction(input: {appId:AppId;actorId:AppUserId;targetUserId:AppUserId|null;messageId:string|null;
    type:ModerationActionType;reasonCode:string;note:string;expiresAt:Date|null;now:Date}): Promise<ModerationAction> {
    return inTransaction(this.pool,async client=>{
      const permission=await client.query(
        `SELECT 1 FROM social_user_roles ur JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
         WHERE ur.app_id=$1 AND ur.app_user_id=$2 AND rp.permission='moderation.actions.execute' LIMIT 1`,[input.appId,input.actorId]);
      if(!permission.rowCount) throw new ModerationPermissionError();
      let targetUserId=input.targetUserId;
      if(input.messageId){
        const message=await client.query("SELECT sender_id,moderation_removed_at FROM social_messages WHERE app_id=$1 AND message_id=$2 FOR UPDATE",[input.appId,input.messageId]);
        if(!message.rows[0]) throw new MessagingNotFoundError("Message was not found in this application.");
        if(message.rows[0].moderation_removed_at) throw new Error("MODERATION_MESSAGE_ALREADY_REMOVED");
        targetUserId=message.rows[0].sender_id as AppUserId;
      }
      if(!targetUserId) throw new Error("MODERATION_TARGET_REQUIRED");
      const actionId=randomUUID();
      const inserted=await client.query(
        `INSERT INTO social_moderation_actions
         (action_id,app_id,actor_id,target_user_id,message_id,action_type,reason_code,note,created_at,expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [actionId,input.appId,input.actorId,targetUserId,input.messageId,input.type,input.reasonCode,input.note,input.now,input.expiresAt]);
      if(input.type==="remove_message"){
        await client.query("UPDATE social_messages SET moderation_removed_at=$3,moderation_removed_by=$4,moderation_action_id=$5 WHERE app_id=$1 AND message_id=$2 AND moderation_removed_at IS NULL",
          [input.appId,input.messageId,input.now,input.actorId,actionId]);
      } else if(["restrict_messaging","suspend_account","ban_account"].includes(input.type)){
        await client.query(
          `INSERT INTO social_moderation_restrictions(restriction_id,app_id,target_user_id,action_id,restriction_type,starts_at,expires_at)
           VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [randomUUID(),input.appId,targetUserId,actionId,input.type==="restrict_messaging"?"messaging":"account",input.now,input.expiresAt]);
      }
      const eventKey=`moderation.action:${actionId}`;
      const notificationPayload=JSON.stringify({actionId,type:input.type,reasonCode:input.reasonCode,expiresAt:input.expiresAt?.toISOString()??null});
      await client.query(
        `INSERT INTO social_notifications
         (notification_id,app_id,recipient_id,event_key,notification_type,title,body,payload,created_at)
         VALUES($1,$2,$3,$4,'moderation.action.created','اقدام مدیریتی','یک اقدام مدیریتی درباره حساب شما ثبت شده است.',$5::jsonb,$6)
         ON CONFLICT(app_id,recipient_id,event_key) DO NOTHING`,
        [randomUUID(),input.appId,targetUserId,eventKey,notificationPayload,input.now]);
      await client.query(
        `INSERT INTO social_notification_outbox
         (event_id,app_id,event_key,recipient_id,event_type,payload,created_at,available_at)
         VALUES($1,$2,$3,$4,'moderation.action.created',$5::jsonb,$6,$6)
         ON CONFLICT(app_id,event_key) DO NOTHING`,
        [randomUUID(),input.appId,eventKey,targetUserId,notificationPayload,input.now]);
      await this.appendAuditEventWithClient(client,{id:randomUUID(),appId:input.appId,actor:{type:"admin",id:input.actorId},
        action:"moderation.action_executed",resourceType:"moderation_action",resourceId:actionId,outcome:"success",
        correlationId:actionId,occurredAt:input.now,metadata:{type:input.type,targetUserId,messageId:input.messageId,
          reasonCode:input.reasonCode,expiresAt:input.expiresAt?.toISOString()??null}});
      return this.mapModerationAction(inserted.rows[0]);
    });
  }

  async revokeAction(input:{appId:AppId;actorId:AppUserId;actionId:string;reasonCode:string;now:Date}):Promise<boolean>{
    return inTransaction(this.pool,async client=>{
      const permission=await client.query(
        `SELECT 1 FROM social_user_roles ur JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
         WHERE ur.app_id=$1 AND ur.app_user_id=$2 AND rp.permission='moderation.actions.execute' LIMIT 1`,[input.appId,input.actorId]);
      if(!permission.rowCount) throw new ModerationPermissionError();
      const current=await client.query("SELECT * FROM social_moderation_actions WHERE app_id=$1 AND action_id=$2 FOR UPDATE",[input.appId,input.actionId]);
      const row=current.rows[0];
      if(!row) throw new MessagingNotFoundError("Moderation action was not found.");
      if(row.revoked_at) return false;
      if(row.action_type==="remove_message") throw new Error("MODERATION_MESSAGE_REMOVAL_IS_NOT_REVERSIBLE");
      const changed=await client.query(
        "UPDATE social_moderation_actions SET revoked_at=$3,revoked_by=$4,revoke_reason_code=$5 WHERE app_id=$1 AND action_id=$2 AND revoked_at IS NULL RETURNING action_id",
        [input.appId,input.actionId,input.now,input.actorId,input.reasonCode]);
      await client.query("UPDATE social_moderation_restrictions SET revoked_at=$3 WHERE app_id=$1 AND action_id=$2 AND revoked_at IS NULL",
        [input.appId,input.actionId,input.now]);
      if(changed.rowCount) await this.appendAuditEventWithClient(client,{id:randomUUID(),appId:input.appId,
        actor:{type:"admin",id:input.actorId},action:"moderation.action_revoked",resourceType:"moderation_action",
        resourceId:input.actionId,outcome:"success",correlationId:input.actionId,occurredAt:input.now,metadata:{reasonCode:input.reasonCode}});
      return changed.rowCount===1;
    });
  }

  async listActions(input:{appId:AppId;targetUserId:AppUserId;limit:number;offset:number}):Promise<readonly ModerationAction[]>{
    const result=await this.pool.query("SELECT * FROM social_moderation_actions WHERE app_id=$1 AND target_user_id=$2 ORDER BY created_at DESC,action_id LIMIT $3 OFFSET $4",
      [input.appId,input.targetUserId,input.limit,input.offset]);
    return result.rows.map(row=>this.mapModerationAction(row));
  }

  async expireRestrictions(input:{now:Date;limit:number}):Promise<number>{
    return inTransaction(this.pool,async client=>{
      const expired=await client.query(
        `WITH candidates AS (
           SELECT restriction_id,app_id,action_id,target_user_id FROM social_moderation_restrictions
           WHERE expired_at IS NULL AND revoked_at IS NULL AND expires_at IS NOT NULL AND expires_at<=$1
           ORDER BY expires_at FOR UPDATE SKIP LOCKED LIMIT $2
         )
         UPDATE social_moderation_restrictions r SET expired_at=$1 FROM candidates c
         WHERE r.restriction_id=c.restriction_id RETURNING r.app_id,r.action_id,r.target_user_id`,[input.now,input.limit]);
      for(const row of expired.rows) await this.appendAuditEventWithClient(client,{id:randomUUID(),appId:row.app_id as AppId,
        actor:{type:"system",id:"moderation-expiry-worker"},action:"moderation.restriction_expired",resourceType:"moderation_action",
        resourceId:row.action_id,outcome:"success",correlationId:row.action_id,occurredAt:input.now,metadata:{targetUserId:row.target_user_id}});
      return expired.rowCount??0;
    });
  }


  private mapModerationAppeal(row: QueryResultRow): import("../moderation/moderation.types.js").ModerationAppeal {
    return {appealId:row.appeal_id,appId:row.app_id as AppId,actionId:row.action_id,
      appellantId:row.appellant_id as AppUserId,statement:row.statement,status:row.status,
      reviewerId:row.reviewer_id as AppUserId|null,decisionNote:row.decision_note,
      createdAt:row.created_at,updatedAt:row.updated_at,decidedAt:row.decided_at};
  }

  async createAppeal(input:{appId:AppId;actionId:string;appellantId:AppUserId;statement:string;now:Date}):Promise<import("../moderation/moderation.types.js").ModerationAppeal>{
    return inTransaction(this.pool,async client=>{
      const action=await client.query(
        "SELECT action_id,action_type,revoked_at FROM social_moderation_actions WHERE app_id=$1 AND action_id=$2 AND target_user_id=$3 FOR UPDATE",
        [input.appId,input.actionId,input.appellantId]);
      const row=action.rows[0];
      if(!row || row.action_type==="remove_message" || row.revoked_at) throw new MessagingNotFoundError("This moderation action cannot be appealed.");
      const saved=await client.query(
        `INSERT INTO social_moderation_appeals(appeal_id,app_id,action_id,appellant_id,statement,status,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,'pending',$6,$6) RETURNING *`,
        [randomUUID(),input.appId,input.actionId,input.appellantId,input.statement,input.now]);
      await this.appendAuditEventWithClient(client,{id:randomUUID(),appId:input.appId,actor:{type:"user",id:input.appellantId},
        action:"moderation.appeal_created",resourceType:"moderation_appeal",resourceId:saved.rows[0].appeal_id,
        outcome:"success",correlationId:input.actionId,occurredAt:input.now,metadata:{actionId:input.actionId}});
      return this.mapModerationAppeal(saved.rows[0]);
    });
  }

  async listOwnAppeals(input:{appId:AppId;appellantId:AppUserId;limit:number;offset:number}):Promise<readonly import("../moderation/moderation.types.js").ModerationAppeal[]>{
    const r=await this.pool.query("SELECT * FROM social_moderation_appeals WHERE app_id=$1 AND appellant_id=$2 ORDER BY created_at DESC,appeal_id LIMIT $3 OFFSET $4",
      [input.appId,input.appellantId,input.limit,input.offset]);
    return r.rows.map(row=>this.mapModerationAppeal(row));
  }

  async listAppealQueue(input:{appId:AppId;reviewerId:AppUserId;limit:number;offset:number}):Promise<readonly import("../moderation/moderation.types.js").ModerationAppeal[]>{
    const permission=await this.pool.query(
      `SELECT 1 FROM social_user_roles ur JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
       WHERE ur.app_id=$1 AND ur.app_user_id=$2 AND rp.permission='moderation.appeals.review' LIMIT 1`,
      [input.appId,input.reviewerId]);
    if(!permission.rowCount) throw new ModerationPermissionError();
    const r=await this.pool.query("SELECT * FROM social_moderation_appeals WHERE app_id=$1 AND status='pending' ORDER BY created_at,appeal_id LIMIT $2 OFFSET $3",
      [input.appId,input.limit,input.offset]);
    return r.rows.map(row=>this.mapModerationAppeal(row));
  }

  async decideAppeal(input:{appId:AppId;appealId:string;reviewerId:AppUserId;decision:"upheld"|"overturned";decisionNote:string;now:Date}):Promise<import("../moderation/moderation.types.js").ModerationAppeal>{
    return inTransaction(this.pool,async client=>{
      const permission=await client.query(
        `SELECT 1 FROM social_user_roles ur JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
         WHERE ur.app_id=$1 AND ur.app_user_id=$2 AND rp.permission='moderation.appeals.review' LIMIT 1`,
        [input.appId,input.reviewerId]);
      if(!permission.rowCount) throw new ModerationPermissionError();
      const found=await client.query("SELECT * FROM social_moderation_appeals WHERE app_id=$1 AND appeal_id=$2 FOR UPDATE",[input.appId,input.appealId]);
      const appeal=found.rows[0];
      if(!appeal) throw new MessagingNotFoundError("Appeal not found.");
      if(appeal.status!=="pending") throw new Error("MODERATION_APPEAL_ALREADY_DECIDED");
      if(input.decision==="overturned"){
        const action=await client.query("SELECT * FROM social_moderation_actions WHERE app_id=$1 AND action_id=$2 FOR UPDATE",[input.appId,appeal.action_id]);
        if(action.rows[0]?.action_type==="remove_message") throw new Error("MODERATION_MESSAGE_REMOVAL_IS_NOT_REVERSIBLE");
        if(action.rows[0]?.revoked_at==null){
          await client.query("UPDATE social_moderation_actions SET revoked_at=$3,revoked_by=$4,revoke_reason_code='appeal_overturned' WHERE app_id=$1 AND action_id=$2 AND revoked_at IS NULL",
            [input.appId,appeal.action_id,input.now,input.reviewerId]);
          await client.query("UPDATE social_moderation_restrictions SET revoked_at=$3 WHERE app_id=$1 AND action_id=$2 AND revoked_at IS NULL",
            [input.appId,appeal.action_id,input.now]);
        }
      }
      const updated=await client.query(
        "UPDATE social_moderation_appeals SET status=$3,reviewer_id=$4,decision_note=$5,updated_at=$6,decided_at=$6 WHERE app_id=$1 AND appeal_id=$2 RETURNING *",
        [input.appId,input.appealId,input.decision,input.reviewerId,input.decisionNote,input.now]);
      await this.appendAuditEventWithClient(client,{id:randomUUID(),appId:input.appId,actor:{type:"admin",id:input.reviewerId},
        action:input.decision==="overturned"?"moderation.appeal_overturned":"moderation.appeal_upheld",
        resourceType:"moderation_appeal",resourceId:input.appealId,outcome:"success",correlationId:appeal.action_id,
        occurredAt:input.now,metadata:{actionId:appeal.action_id}});
      return this.mapModerationAppeal(updated.rows[0]);
    });
  }

  async withdrawAppeal(input:{appId:AppId;appealId:string;appellantId:AppUserId;now:Date}):Promise<boolean>{
    return inTransaction(this.pool,async client=>{
      const r=await client.query(
        "UPDATE social_moderation_appeals SET status='withdrawn',updated_at=$4,decided_at=$4 WHERE app_id=$1 AND appeal_id=$2 AND appellant_id=$3 AND status='pending' RETURNING appeal_id",
        [input.appId,input.appealId,input.appellantId,input.now]);
      if(r.rowCount) await this.appendAuditEventWithClient(client,{id:randomUUID(),appId:input.appId,actor:{type:"user",id:input.appellantId},
        action:"moderation.appeal_withdrawn",resourceType:"moderation_appeal",resourceId:input.appealId,
        outcome:"success",correlationId:input.appealId,occurredAt:input.now,metadata:{}});
      return r.rowCount===1;
    });
  }

  private mapModerationReport(row: QueryResultRow): ModerationReport {
    return {
      reportId: row.report_id, appId: row.app_id as AppId, reporterId: row.reporter_id as AppUserId,
      targetUserId: row.target_user_id as AppUserId | null, messageId: row.message_id,
      reason: row.reason as ModerationReportReason, description: row.description,
      status: row.status as ModerationReportStatus, reviewerId: row.reviewer_id as AppUserId | null,
      resolutionCode: row.resolution_code, resolutionNote: row.resolution_note,
      createdAt: row.created_at, updatedAt: row.updated_at, reviewedAt: row.reviewed_at,
    };
  }

  async createReport(input: { appId: AppId; reporterId: AppUserId; targetUserId: AppUserId | null; messageId: string | null; reason: ModerationReportReason; description: string; now: Date }): Promise<ModerationReport> {
    return inTransaction(this.pool, async (client) => {
      if (input.messageId) {
        const message = await client.query(
          `SELECT 1 FROM social_messages m
           JOIN social_conversation_members cm
             ON cm.app_id=m.app_id AND cm.conversation_id=m.conversation_id
           WHERE m.app_id=$1 AND m.message_id=$2 AND cm.app_user_id=$3`,
          [input.appId,input.messageId,input.reporterId],
        );
        if (!message.rowCount) throw new MessagingNotFoundError("Reported message was not found or is not accessible to this account.");
      }
      const result = await client.query(
        `INSERT INTO social_moderation_reports
         (report_id,app_id,reporter_id,target_user_id,message_id,reason,description,status,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'open',$8,$8) RETURNING *`,
        [randomUUID(),input.appId,input.reporterId,input.targetUserId,input.messageId,input.reason,input.description,input.now],
      );
      if (!result.rows[0]) throw new Error("MODERATION_REPORT_CREATE_FAILED");
      if (input.messageId) {
        const message = await client.query(
          `SELECT message_id,conversation_id,sender_id,body,created_at,message_sequence
           FROM social_messages WHERE app_id=$1 AND message_id=$2`,
          [input.appId,input.messageId],
        );
        const reported = message.rows[0];
        const context = await client.query(
          `SELECT message_id AS "messageId",sender_id AS "senderId",body,created_at AS "createdAt" FROM social_messages
           WHERE app_id=$1 AND conversation_id=$2 AND message_sequence BETWEEN GREATEST(1,$3::bigint-5) AND $3::bigint+5
           ORDER BY message_sequence`,
          [input.appId,reported.conversation_id,reported.message_sequence],
        );
        await client.query(
          `INSERT INTO social_moderation_report_evidence
           (report_id,app_id,message_id,conversation_id,sender_id,message_body,message_created_at,context_messages,captured_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`,
          [result.rows[0].report_id,input.appId,reported.message_id,reported.conversation_id,
           reported.sender_id,reported.body,reported.created_at,
           JSON.stringify(context.rows.filter(row=>row.message_id!==reported.message_id)),input.now],
        );
      }
      const moderators = await client.query(
        `SELECT DISTINCT ur.app_user_id FROM social_user_roles ur
         JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
         WHERE ur.app_id=$1 AND rp.permission='reports.review' AND ur.app_user_id<>$2`,
        [input.appId,input.reporterId],
      );
      for (const moderator of moderators.rows) {
        const notificationId=randomUUID(), eventId=randomUUID();
        const eventKey=`moderation.report:${result.rows[0].report_id}`;
        const outboxEventKey=`${eventKey}:recipient:${moderator.app_user_id}`;
        const payload={reportId:result.rows[0].report_id,reason:input.reason,messageId:input.messageId};
        await client.query(
          `INSERT INTO social_notifications
           (notification_id,app_id,recipient_id,event_key,notification_type,title,body,payload,created_at)
           VALUES($1,$2,$3,$4,'moderation.report.created','New moderation report','A report requires review.',$5::jsonb,$6)
           ON CONFLICT(app_id,recipient_id,event_key) DO NOTHING`,
          [notificationId,input.appId,moderator.app_user_id,eventKey,JSON.stringify(payload),input.now],
        );
        await client.query(
          `INSERT INTO social_notification_outbox
           (event_id,app_id,event_key,recipient_id,event_type,payload,created_at,available_at)
           VALUES($1,$2,$3,$4,'moderation.report.created',$5::jsonb,$6,$6)
           ON CONFLICT(app_id,event_key) DO NOTHING`,
          [eventId,input.appId,outboxEventKey,moderator.app_user_id,JSON.stringify(payload),input.now],
        );
      }
      await this.appendAuditEventWithClient(client, {
        id:randomUUID(), appId:input.appId, actor:{type:"user",id:input.reporterId},
        action:"moderation.report_created", resourceType:"moderation_report",
        resourceId:result.rows[0].report_id, outcome:"success",
        correlationId:result.rows[0].report_id, occurredAt:input.now,
        metadata:{ reason:input.reason, targetType:input.targetUserId ? "user" : "message" },
      });
      return this.mapModerationReport(result.rows[0]);
    });
  }

  async listOwnReports(input: { appId: AppId; reporterId: AppUserId; limit: number; offset: number }): Promise<readonly ModerationReport[]> {
    const result = await this.pool.query(
      "SELECT * FROM social_moderation_reports WHERE app_id=$1 AND reporter_id=$2 ORDER BY created_at DESC,report_id LIMIT $3 OFFSET $4",
      [input.appId,input.reporterId,input.limit,input.offset],
    );
    return result.rows.map(row => this.mapModerationReport(row));
  }

  async listQueue(input: { appId: AppId; reviewerId: AppUserId; status: "open" | "reviewing"; limit: number; offset: number }): Promise<readonly ModerationReport[]> {
    const permission = await this.pool.query(
      `SELECT 1 FROM social_user_roles ur
       JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
       WHERE ur.app_id=$1 AND ur.app_user_id=$2 AND rp.permission='reports.review' LIMIT 1`,
      [input.appId,input.reviewerId],
    );
    if (!permission.rowCount) throw new ModerationPermissionError();
    const result = await this.pool.query(
      "SELECT * FROM social_moderation_reports WHERE app_id=$1 AND status=$2 ORDER BY created_at,report_id LIMIT $3 OFFSET $4",
      [input.appId,input.status,input.limit,input.offset],
    );
    return result.rows.map(row => this.mapModerationReport(row));
  }

  async getEvidence(input: { appId: AppId; reportId: string }): Promise<ModerationEvidence | null> {
    const result = await this.pool.query(
      `SELECT report_id,message_id,conversation_id,sender_id,message_body,message_created_at,context_messages
       FROM social_moderation_report_evidence WHERE app_id=$1 AND report_id=$2`,
      [input.appId,input.reportId],
    );
    const row=result.rows[0];
    if (!row) return null;
    return {
      reportId:row.report_id,
      message:{messageId:row.message_id,conversationId:row.conversation_id,senderId:row.sender_id as AppUserId,body:row.message_body,createdAt:row.message_created_at},
      context:(row.context_messages ?? []).map((item: any)=>({messageId:item.messageId,senderId:item.senderId as AppUserId,body:item.body,createdAt:new Date(item.createdAt)})),
    };
  }

  async reviewReport(input: { appId: AppId; reportId: string; reviewerId: AppUserId; status: "reviewing" | "resolved" | "dismissed"; resolutionCode: string | null; resolutionNote: string | null; now: Date }): Promise<ModerationReport> {
    return inTransaction(this.pool, async (client) => {
      const permission = await client.query(
        `SELECT 1 FROM social_user_roles ur
         JOIN social_role_permissions rp ON rp.app_id=ur.app_id AND rp.role_id=ur.role_id
         WHERE ur.app_id=$1 AND ur.app_user_id=$2 AND rp.permission='reports.review' LIMIT 1`,
        [input.appId,input.reviewerId],
      );
      if (!permission.rowCount) throw new ModerationPermissionError();
      const current = await client.query(
        "SELECT * FROM social_moderation_reports WHERE app_id=$1 AND report_id=$2 FOR UPDATE",
        [input.appId,input.reportId],
      );
      const row = current.rows[0];
      if (!row) throw new MessagingNotFoundError("Moderation report was not found.");
      if (row.status === "resolved" || row.status === "dismissed") throw new Error("MODERATION_REPORT_ALREADY_CLOSED");
      const result = await client.query(
        `UPDATE social_moderation_reports SET status=$3,reviewer_id=$4,resolution_code=$5,
         resolution_note=$6,updated_at=$7,reviewed_at=CASE WHEN $3='reviewing' THEN reviewed_at ELSE $7 END
         WHERE app_id=$1 AND report_id=$2 RETURNING *`,
        [input.appId,input.reportId,input.status,input.reviewerId,input.resolutionCode,input.resolutionNote,input.now],
      );
      const saved = result.rows[0];
      if (!saved) throw new Error("MODERATION_REPORT_UPDATE_FAILED");
      await this.appendAuditEventWithClient(client, {
        id:randomUUID(), appId:input.appId, actor:{type:"admin",id:input.reviewerId},
        action:"moderation.report_reviewed", resourceType:"moderation_report",
        resourceId:input.reportId, outcome:"success", correlationId:input.reportId,
        occurredAt:input.now, metadata:{ status:input.status, resolutionCode:input.resolutionCode },
      });
      return this.mapModerationReport(saved);
    });
  }


}
