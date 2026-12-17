import test from "node:test";
import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { createServer, type AddressInfo } from "node:net";
import type { AppId } from "@social-core/core";
import { startTelegramMiniApp } from "../src/mini-app-server.js";

const botToken = "123456:telegram-test-token";
function signedInitData(): string {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: "AAIntegrationTest",
    user: JSON.stringify({ id: 987654321, first_name: "Test", last_name: "User", username: "test_user" }),
  };
  const check = Object.entries(fields).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secret).update(check).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

async function availablePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  return port;
}

test("Mini App validates message requests and revokes the Social Core session on logout", async () => {
  const port = await availablePort();
  process.env.MINI_APP_ENABLED = "true";
  process.env.MINI_APP_HOST = "127.0.0.1";
  process.env.MINI_APP_PORT = String(port);

  const events: string[] = [];
  const sent: Array<Record<string, unknown>> = [];
  const savedProfiles: Array<Record<string, unknown>> = [];
  const initData = signedInitData();
  const social = {
    authentication: {
      async authenticateTelegram(input: { initData: string }) {
        assert.equal(input.initData, initData);
        return {
          appUserId: "123e4567-e89b-42d3-a456-426614174000",
          session: {
            accessToken: "test-access-token",
            sessionId: "social-session-1",
            accessExpiresAt: new Date(Date.now() + 60_000),
          },
        };
      },
    },
    persistence: {},
    client: {
      presence: {
        async heartbeat() { return { status: "success" }; },
        async disconnect() { events.push("presence.disconnect"); return { status: "success" }; },
      },
      sessions: {
        async revoke(input: { sessionId: string }) {
          events.push("sessions.revoke");
          assert.equal(input.sessionId, "social-session-1");
          return { status: "success" };
        },
      },
      profiles: {
        async get() { return { status: "success", value: null }; },
        async save(input: Record<string, unknown>) { savedProfiles.push(input); return { status: "success", value: input }; },
      },
      messaging: {
        async sendMessage(input: Record<string, unknown>) {
          sent.push(input);
          return { status: "success", value: { messageId: "message-1" } };
        },
      },
    },
  };

  const server = await startTelegramMiniApp({
    social: social as never,
    appId: "mini-app-test" as AppId,
    botToken,
  });
  assert.ok(server);

  const origin = `https://127.0.0.1:${port}`;
  const base = `http://127.0.0.1:${port}`;
  try {
    const auth = await fetch(`${base}/api/auth/telegram`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ initData }),
    });
    assert.equal(auth.status, 200);
    const cookie = auth.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    assert.equal(savedProfiles.length, 1);
    assert.equal(savedProfiles[0].displayName, "Test User");
    assert.equal(savedProfiles[0].username, null);

    const invalid = await fetch(`${base}/api/messages`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ recipientId: "invalid", body: "hello", clientMessageId: "bad" }),
    });
    assert.equal(invalid.status, 400);
    assert.equal(sent.length, 0);

    const message = await fetch(`${base}/api/messages`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        recipientId: "123e4567-e89b-42d3-a456-426614174001",
        body: "  hello  ",
        clientMessageId: "client-message-0001",
      }),
    });
    assert.equal(message.status, 201);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body, "hello");
    assert.equal(sent[0].clientMessageId, "client-message-0001");

    const logout = await fetch(`${base}/api/auth/logout`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: "{}",
    });
    assert.equal(logout.status, 200);
    assert.deepEqual(events, ["presence.disconnect", "sessions.revoke"]);
    assert.match(logout.headers.get("set-cookie") || "", /Max-Age=0/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    delete process.env.MINI_APP_ENABLED;
    delete process.env.MINI_APP_HOST;
    delete process.env.MINI_APP_PORT;
  }
});
