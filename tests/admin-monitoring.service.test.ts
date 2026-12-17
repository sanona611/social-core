import assert from "node:assert/strict";
import test from "node:test";
import { SocialCoreAdminMonitoring } from "../src/admin/admin-monitoring.service.js";
import type { AppId } from "../src/identity/identity.types.js";

test("admin user listing applies bounded SQL pagination", async () => {
  let queryText = "";
  let queryValues: unknown[] = [];
  const pool = {
    async query(text: string, values: unknown[]) {
      queryText = text;
      queryValues = values;
      return { rows: [{ app_user_id: "user-1", display_name: "User", social_username: null, telegram_id: null, telegram_username: null, updated_at: new Date("2030-01-01T00:00:00Z") }] };
    },
  };
  const service = new SocialCoreAdminMonitoring(pool as never);
  const result = await service.listUsers({ appId: "app-1" as AppId, limit: 20, offset: 40 });
  assert.match(queryText, /LIMIT \$4 OFFSET \$5/);
  assert.equal(queryValues[3], 20);
  assert.equal(queryValues[4], 40);
  assert.equal(result.limit, 20);
  assert.equal(result.offset, 40);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0]?.appUserId, "user-1");
});

test("admin user listing rejects invalid pagination", async () => {
  let queried = false;
  const pool = { async query() { queried = true; return { rows: [] }; } };
  const service = new SocialCoreAdminMonitoring(pool as never);
  await assert.rejects(() => service.listUsers({ appId: "app-1" as AppId, limit: 101, offset: 0 }), /Invalid pagination/);
  assert.equal(queried, false);
});
