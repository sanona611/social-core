import assert from "node:assert/strict";
import test from "node:test";
import { PostgresPresencePersistence } from "../src/postgres/presence.persistence.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

test("friends presence is fetched in one bounded query", async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const pool = {
    async query(sql: string, values: unknown[]) {
      calls.push({ sql, values });
      return { rows: [
        { user_id: "friend-1", is_online: true, last_seen_at: null },
        { user_id: "friend-2", is_online: false, last_seen_at: new Date("2030-01-01T00:00:00Z") },
      ] };
    },
  };
  const persistence = new PostgresPresencePersistence(pool as never);
  const now = new Date("2030-01-02T00:00:00Z");
  const result = await persistence.listFriendsPresence({
    appId: "app-1" as AppId,
    viewerId: "viewer-1" as AppUserId,
    limit: 25,
    now,
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.sql, /JOIN social_user_presence/);
  assert.match(calls[0]!.sql, /NOT EXISTS/);
  assert.match(calls[0]!.sql, /LIMIT \$3/);
  assert.deepEqual(calls[0]!.values, ["app-1", "viewer-1", 25, now]);
  assert.deepEqual(result.map(x => [x.userId, x.status]), [
    ["friend-1", "online"],
    ["friend-2", "offline"],
  ]);
});
