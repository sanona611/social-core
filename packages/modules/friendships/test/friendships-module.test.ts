import { test } from "node:test";
import { equal, rejects } from "node:assert/strict";
import { SocialCore, type DatabaseAdapter, type QueryResult, type SqlQuery, type TenantTransaction } from "@social-core/core-foundation";
import { createFriendshipsModule, FriendshipError, type FriendshipsServices } from "../src/index.js";

function database(blocked = false): DatabaseAdapter {
  const calls: string[] = [];
  return {
    async transaction<T>(appId: string, work: (tx: TenantTransaction) => Promise<T>): Promise<T> {
      const tx: TenantTransaction = {
        appId,
        async query<Row>(query: SqlQuery): Promise<QueryResult<Row>> {
          calls.push(query.text);
          if (query.text.includes("SELECT EXISTS")) {
            return { rows: [{ present: blocked } as Row], rowCount: 1 };
          }
          if (query.text.includes("SELECT request_id") && query.text.includes("least_user_id")) {
            return { rows: [], rowCount: 0 };
          }
          if (query.text.includes("INSERT INTO public.social_friendships")) {
            const values = query.values ?? [];
            const now = new Date();
            return {
              rows: [{
                request_id: values[1], requester_id: values[2], addressee_id: values[3],
                status: "pending", created_at: now, updated_at: now,
              } as Row],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 0 };
        },
      };
      return work(tx);
    },
    async close() {},
  };
}

test("sends a tenant-scoped request using the issued actor", async () => {
  const core = await SocialCore.create({ app: { id: "friends-app" }, modules: [createFriendshipsModule({ database: database() })] });
  const actor = core.issueActor({ userId: "alice" });
  const service = core.getModule<FriendshipsServices>("friendships");
  const result = await service.sendRequest(actor, "bob");
  equal(result.requesterId, "alice");
  equal(result.addresseeId, "bob");
  equal(result.status, "pending");
  equal(result.requestId.length > 0, true);
  await core.close();
});

test("rejects self-friendship and invalid target IDs", async () => {
  const core = await SocialCore.create({ app: { id: "friends-validation" }, modules: [createFriendshipsModule({ database: database() })] });
  const actor = core.issueActor({ userId: "alice" });
  const service = core.getModule<FriendshipsServices>("friendships");
  await rejects(service.sendRequest(actor, "alice"), (error: unknown) => error instanceof FriendshipError && error.code === "SELF_RELATION");
  await rejects(service.sendRequest(actor, "  "), (error: unknown) => error instanceof FriendshipError && error.code === "INVALID_INPUT");
  await core.close();
});

test("rejects requests when either side has blocked the other", async () => {
  const core = await SocialCore.create({ app: { id: "friends-blocked" }, modules: [createFriendshipsModule({ database: database(true) })] });
  const actor = core.issueActor({ userId: "alice" });
  const service = core.getModule<FriendshipsServices>("friendships");
  await rejects(service.sendRequest(actor, "bob"), (error: unknown) => error instanceof FriendshipError && error.code === "BLOCKED");
  await core.close();
});

test("rejects fabricated actor contexts before database access", async () => {
  const core = await SocialCore.create({ app: { id: "friends-actor" }, modules: [createFriendshipsModule({ database: database() })] });
  const service = core.getModule<FriendshipsServices>("friendships");
  await rejects(service.listFriends({ appId: "friends-actor", userId: "forged" }), /Actor context was not issued/);
  await core.close();
});
