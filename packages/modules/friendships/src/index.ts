import { randomUUID } from "node:crypto";
import type { ActorContext, DatabaseAdapter, SocialModule } from "@social-core/core-foundation";

export type FriendshipStatus = "pending" | "accepted" | "rejected" | "cancelled" | "removed";
export interface Friendship {
  readonly requestId: string;
  readonly requesterId: string;
  readonly addresseeId: string;
  readonly status: FriendshipStatus;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
export interface Friend {
  readonly userId: string;
  readonly since: Date;
}
export interface FriendshipRequest {
  readonly requestId: string;
  readonly userId: string;
  readonly createdAt: Date;
}
export interface FriendshipsServices {
  sendRequest(actor: ActorContext, targetUserId: string): Promise<Friendship>;
  respondToRequest(actor: ActorContext, requestId: string, accept: boolean): Promise<Friendship>;
  cancelRequest(actor: ActorContext, requestId: string): Promise<void>;
  removeFriend(actor: ActorContext, friendUserId: string): Promise<void>;
  listFriends(actor: ActorContext): Promise<readonly Friend[]>;
  listRequests(actor: ActorContext, direction?: "incoming" | "outgoing"): Promise<readonly FriendshipRequest[]>;
  blockUser(actor: ActorContext, targetUserId: string): Promise<void>;
  unblockUser(actor: ActorContext, targetUserId: string): Promise<void>;
  isBlocked(actor: ActorContext, targetUserId: string): Promise<boolean>;
}

export class FriendshipError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "SELF_RELATION" | "ALREADY_EXISTS" | "NOT_FOUND" | "BLOCKED" | "INVALID_STATE", message: string) {
    super(message);
    this.name = "FriendshipError";
  }
}

interface FriendshipRow {
  request_id: string; requester_id: string; addressee_id: string; status: FriendshipStatus;
  created_at: Date | string; updated_at: Date | string;
}
const date = (value: Date | string): Date => new Date(value);
const mapFriendship = (row: FriendshipRow): Friendship => Object.freeze({
  requestId: row.request_id, requesterId: row.requester_id, addresseeId: row.addressee_id,
  status: row.status, createdAt: date(row.created_at), updatedAt: date(row.updated_at),
});
const validId = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0 && value.trim().length <= 128;

export function createFriendshipsModule(options: { readonly database: DatabaseAdapter }): SocialModule<FriendshipsServices> {
  return {
    name: "friendships",
    register(context) {
      const appId = context.app.id;
      const assertActor = (actor: ActorContext): void => {
        context.assertActor(actor);
        if (actor.appId !== appId) throw new FriendshipError("INVALID_INPUT", "Actor belongs to another application.");
      };
      const assertTarget = (actor: ActorContext, target: string): void => {
        if (!validId(target)) throw new FriendshipError("INVALID_INPUT", "targetUserId must contain 1 to 128 characters.");
        if (actor.userId === target.trim()) throw new FriendshipError("SELF_RELATION", "A user cannot create a relationship with themselves.");
      };
      const withPairLock = async <T>(tx: import("@social-core/core-foundation").TenantTransaction, a: string, b: string, work: () => Promise<T>): Promise<T> => {
        const pair = [a, b].sort().join(":");
        await tx.query({ text: "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", values: [appId + ":" + pair] });
        return work();
      };
      const blockedEitherWay = async (tx: import("@social-core/core-foundation").TenantTransaction, a: string, b: string): Promise<boolean> => {
        const result = await tx.query<{ present: boolean }>({
          text: "SELECT EXISTS (SELECT 1 FROM public.social_user_blocks WHERE app_id=$1 AND ((blocker_id=$2 AND blocked_id=$3) OR (blocker_id=$3 AND blocked_id=$2))) AS present",
          values: [tx.appId, a, b],
        });
        return result.rows[0]?.present === true;
      };
      const findPair = async (tx: import("@social-core/core-foundation").TenantTransaction, a: string, b: string): Promise<FriendshipRow | null> => {
        const result = await tx.query<FriendshipRow>({
          text: "SELECT request_id, requester_id, addressee_id, status, created_at, updated_at FROM public.social_friendships WHERE app_id=$1 AND least_user_id=LEAST($2,$3) AND greatest_user_id=GREATEST($2,$3) FOR UPDATE",
          values: [tx.appId, a, b],
        });
        return result.rows[0] ?? null;
      };

      return {
        async sendRequest(actor, targetUserId) {
          assertActor(actor); assertTarget(actor, targetUserId);
          const target = targetUserId.trim();
          return options.database.transaction(appId, async (tx) => withPairLock(tx, actor.userId, target, async () => {
            if (await blockedEitherWay(tx, actor.userId, target)) throw new FriendshipError("BLOCKED", "Friend requests are unavailable for this relationship.");
            const existing = await findPair(tx, actor.userId, target);
            if (existing?.status === "accepted") throw new FriendshipError("ALREADY_EXISTS", "Users are already friends.");
            if (existing?.status === "pending") throw new FriendshipError("ALREADY_EXISTS", "A friend request is already pending.");
            const result = existing
              ? await tx.query<FriendshipRow>({
                  text: "UPDATE public.social_friendships SET requester_id=$3, addressee_id=$4, status='pending', created_at=now(), updated_at=now() WHERE app_id=$1 AND request_id=$2 RETURNING request_id, requester_id, addressee_id, status, created_at, updated_at",
                  values: [tx.appId, existing.request_id, actor.userId, target],
                })
              : await tx.query<FriendshipRow>({
                  text: "INSERT INTO public.social_friendships(app_id,request_id,requester_id,addressee_id,status) VALUES($1,$2,$3,$4,'pending') RETURNING request_id, requester_id, addressee_id, status, created_at, updated_at",
                  values: [tx.appId, randomUUID(), actor.userId, target],
                });
            if (!result.rows[0]) throw new Error("Friendship request persistence returned no row.");
            return mapFriendship(result.rows[0]);
          }));
        },

        async respondToRequest(actor, requestId, accept) {
          assertActor(actor);
          if (!validId(requestId)) throw new FriendshipError("INVALID_INPUT", "requestId is invalid.");
          if (typeof accept !== "boolean") throw new FriendshipError("INVALID_INPUT", "accept must be boolean.");
          return options.database.transaction(appId, async (tx) => {
            const found = await tx.query<FriendshipRow>({
              text: "SELECT request_id, requester_id, addressee_id, status, created_at, updated_at FROM public.social_friendships WHERE app_id=$1 AND request_id=$2 AND addressee_id=$3 FOR UPDATE",
              values: [tx.appId, requestId.trim(), actor.userId],
            });
            const row = found.rows[0];
            if (!row) throw new FriendshipError("NOT_FOUND", "Pending friend request was not found.");
            if (row.status !== "pending") throw new FriendshipError("INVALID_STATE", "Friend request is no longer pending.");
            if (await blockedEitherWay(tx, row.requester_id, row.addressee_id)) throw new FriendshipError("BLOCKED", "Blocked users cannot become friends.");
            const updated = await tx.query<FriendshipRow>({
              text: "UPDATE public.social_friendships SET status=$3, updated_at=now() WHERE app_id=$1 AND request_id=$2 AND status='pending' RETURNING request_id, requester_id, addressee_id, status, created_at, updated_at",
              values: [tx.appId, requestId.trim(), accept ? "accepted" : "rejected"],
            });
            if (!updated.rows[0]) throw new FriendshipError("INVALID_STATE", "Friend request changed concurrently.");
            return mapFriendship(updated.rows[0]);
          });
        },

        async cancelRequest(actor, requestId) {
          assertActor(actor);
          if (!validId(requestId)) throw new FriendshipError("INVALID_INPUT", "requestId is invalid.");
          await options.database.transaction(appId, async (tx) => {
            const result = await tx.query({
              text: "UPDATE public.social_friendships SET status='cancelled', updated_at=now() WHERE app_id=$1 AND request_id=$2 AND requester_id=$3 AND status='pending'",
              values: [tx.appId, requestId.trim(), actor.userId],
            });
            if (result.rowCount !== 1) throw new FriendshipError("NOT_FOUND", "Pending outgoing request was not found.");
          });
        },

        async removeFriend(actor, friendUserId) {
          assertActor(actor); assertTarget(actor, friendUserId);
          await options.database.transaction(appId, async (tx) => withPairLock(tx, actor.userId, friendUserId.trim(), async () => {
            const result = await tx.query({
              text: "UPDATE public.social_friendships SET status='removed', updated_at=now() WHERE app_id=$1 AND least_user_id=LEAST($2,$3) AND greatest_user_id=GREATEST($2,$3) AND status='accepted'",
              values: [tx.appId, actor.userId, friendUserId.trim()],
            });
            if (result.rowCount !== 1) throw new FriendshipError("NOT_FOUND", "Friendship was not found.");
          }));
        },

        async listFriends(actor) {
          assertActor(actor);
          return options.database.transaction(appId, async (tx) => {
            const result = await tx.query<{ user_id: string; since: Date | string }>({
              text: "SELECT CASE WHEN requester_id=$2 THEN addressee_id ELSE requester_id END AS user_id, updated_at AS since FROM public.social_friendships WHERE app_id=$1 AND status='accepted' AND (requester_id=$2 OR addressee_id=$2) ORDER BY updated_at DESC",
              values: [tx.appId, actor.userId],
            });
            return Object.freeze(result.rows.map((row) => Object.freeze({ userId: row.user_id, since: date(row.since) })));
          }, { readOnly: true });
        },

        async listRequests(actor, direction = "incoming") {
          assertActor(actor);
          if (direction !== "incoming" && direction !== "outgoing") throw new FriendshipError("INVALID_INPUT", "direction must be incoming or outgoing.");
          return options.database.transaction(appId, async (tx) => {
            const column = direction === "incoming" ? "addressee_id" : "requester_id";
            const other = direction === "incoming" ? "requester_id" : "addressee_id";
            const result = await tx.query<{ request_id: string; user_id: string; created_at: Date | string }>({
              text: `SELECT request_id, ${other} AS user_id, created_at FROM public.social_friendships WHERE app_id=$1 AND ${column}=$2 AND status='pending' ORDER BY created_at DESC`,
              values: [tx.appId, actor.userId],
            });
            return Object.freeze(result.rows.map((row) => Object.freeze({ requestId: row.request_id, userId: row.user_id, createdAt: date(row.created_at) })));
          }, { readOnly: true });
        },

        async blockUser(actor, targetUserId) {
          assertActor(actor); assertTarget(actor, targetUserId);
          const target = targetUserId.trim();
          await options.database.transaction(appId, async (tx) => withPairLock(tx, actor.userId, target, async () => {
            await tx.query({
              text: "INSERT INTO public.social_user_blocks(app_id,blocker_id,blocked_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
              values: [tx.appId, actor.userId, target],
            });
            await tx.query({
              text: "UPDATE public.social_friendships SET status=CASE WHEN status='accepted' THEN 'removed' ELSE 'cancelled' END, updated_at=now() WHERE app_id=$1 AND least_user_id=LEAST($2,$3) AND greatest_user_id=GREATEST($2,$3) AND status IN ('pending','accepted')",
              values: [tx.appId, actor.userId, target],
            });
          }));
        },

        async unblockUser(actor, targetUserId) {
          assertActor(actor); assertTarget(actor, targetUserId);
          await options.database.transaction(appId, async (tx) => {
            await tx.query({
              text: "DELETE FROM public.social_user_blocks WHERE app_id=$1 AND blocker_id=$2 AND blocked_id=$3",
              values: [tx.appId, actor.userId, targetUserId.trim()],
            });
          });
        },

        async isBlocked(actor, targetUserId) {
          assertActor(actor); assertTarget(actor, targetUserId);
          return options.database.transaction(appId, (tx) => blockedEitherWay(tx, actor.userId, targetUserId.trim()), { readOnly: true });
        },
      };
    },
  };
}
