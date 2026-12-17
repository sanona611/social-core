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
  const rateLimitSubjects: string[] = [];
  let authAllowed = true;
  const blockedActionLimits = new Set<string>();
  let sessionRevoked = false;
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
            accessToken: "test-access-token-0123456789abcdef",
            sessionId: "social-session-1",
            accessExpiresAt: new Date(Date.now() + 60_000),
          },
        };
      },
    },
    persistence: {},
    rateLimits: {
      async consume(input: { subject: string; policy: { key: string; capacity: number } }) {
        rateLimitSubjects.push(input.policy.key + ":" + input.subject);
        const allowed = input.policy.key === "mini-app.telegram-auth"
          ? authAllowed
          : !blockedActionLimits.has(input.policy.key);
        return { allowed, limit: input.policy.capacity, remaining: allowed ? input.policy.capacity - 1 : 0, retryAfterSeconds: allowed ? 0 : 4, resetAt: new Date(Date.now() + 60_000) };
      },
    },
    client: {
      presence: {
        async heartbeat() { return { status: "success" }; },
        async disconnect() { events.push("presence.disconnect"); return { status: "success" }; },
      },
      sessions: {
        async revoke(input: { sessionId: string }) {
          events.push("sessions.revoke");
          assert.equal(input.sessionId, "social-session-1");
          sessionRevoked = true;
          return { status: "success" };
        },
      },
      friendships: {
        async rejectRequest(input: { requestId: string }) {
          events.push("friendships.rejectRequest");
          assert.equal(input.requestId, "request-1");
          return { status: "success" };
        },
      },
      profiles: {
        async get() { return sessionRevoked ? { status: "error" } : { status: "success", value: null }; },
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
  assert.equal(server.requestTimeout, 30_000);
  assert.equal(server.headersTimeout, 10_000);
  assert.equal(server.keepAliveTimeout, 5_000);
  assert.equal(server.maxHeadersCount, 100);
  const secondPort = await availablePort();
  process.env.MINI_APP_PORT = String(secondPort);
  const secondServer = await startTelegramMiniApp({
    social: social as never,
    appId: "mini-app-test" as AppId,
    botToken,
  });
  assert.ok(secondServer);
  assert.equal(secondServer.requestTimeout, 30_000);
  assert.equal(secondServer.headersTimeout, 10_000);
  assert.equal(secondServer.keepAliveTimeout, 5_000);
  assert.equal(secondServer.maxHeadersCount, 100);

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
    assert.match(cookie, /^sc_mini_session=test-access-token-0123456789abcdef\.social-session-1$/);

    const missingOrigin = await fetch(`${base}/api/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: "{}",
    });
    assert.equal(missingOrigin.status, 403);
    assert.deepEqual(await missingOrigin.json(), { error: "ORIGIN_REJECTED" });

    const foreignOrigin = await fetch(`${base}/api/messages`, {
      method: "POST",
      headers: { Origin: "https://attacker.example", "Content-Type": "application/json", Cookie: cookie },
      body: "{}",
    });
    assert.equal(foreignOrigin.status, 403);
    assert.deepEqual(await foreignOrigin.json(), { error: "ORIGIN_REJECTED" });

    const wrongContentType = await fetch(`${base}/api/messages`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "text/plain", Cookie: cookie },
      body: "{}",
    });
    assert.equal(wrongContentType.status, 415);
    assert.deepEqual(await wrongContentType.json(), { error: "JSON_REQUIRED" });

    const malformedJson = await fetch(`${base}/api/messages`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: "{",
    });
    assert.equal(malformedJson.status, 400);
    assert.deepEqual(await malformedJson.json(), { error: "INVALID_JSON" });

    const oversizedBody = await fetch(`${base}/api/messages`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ body: "x".repeat(20_001) }),
    });
    assert.equal(oversizedBody.status, 413);
    assert.deepEqual(await oversizedBody.json(), { error: "BODY_TOO_LARGE" });
    assert.equal(rateLimitSubjects.length, 1);
    assert.equal(savedProfiles.length, 1);
    assert.equal(savedProfiles[0].displayName, "Test User");
    assert.equal(savedProfiles[0].username, null);
    for (const invalidPayload of ["null", "[]", "42", "\"text\""]) {
      const invalidAuthPayload = await fetch(`${base}/api/auth/telegram`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: invalidPayload,
      });
      assert.equal(invalidAuthPayload.status, 400);
      assert.deepEqual(await invalidAuthPayload.json(), { error: "INIT_DATA_REQUIRED" });
    }
    assert.equal(rateLimitSubjects.length, 5);

    const secondBase = `http://127.0.0.1:${secondPort}`;
    const crossInstance = await fetch(`${secondBase}/api/me`, { headers: { Cookie: cookie } });
    assert.equal(crossInstance.status, 200);

    const duplicateSessionCookie = await fetch(`${secondBase}/api/me`, {
      headers: { Cookie: `${cookie}; ${cookie}` },
    });
    assert.equal(duplicateSessionCookie.status, 401);
    assert.deepEqual(await duplicateSessionCookie.json(), { error: "UNAUTHENTICATED" });

    const extraRequestPathSegment = await fetch(`${base}/api/requests/request-1/extra/reject`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: "{}",
    });
    assert.equal(extraRequestPathSegment.status, 405);
    assert.deepEqual(await extraRequestPathSegment.json(), { error: "METHOD_NOT_ALLOWED" });

    authAllowed = false;
    const throttled = await fetch(`${base}/api/auth/telegram`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ initData }),
    });
    assert.equal(throttled.status, 429);
    assert.equal(rateLimitSubjects.length, 6);

    for (const invalidPayload of ["null", "[]", "42", "\"text\""]) {
      const invalidFriendRequest = await fetch(`${base}/api/friend-requests`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
        body: invalidPayload,
      });
      assert.equal(invalidFriendRequest.status, 400);
      assert.deepEqual(await invalidFriendRequest.json(), { error: "INVALID_USERNAME" });
    }

    blockedActionLimits.add("mini-app.friend-request");
    const limitedFriendRequest = await fetch(`${base}/api/friend-requests`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ username: "another_user" }),
    });
    assert.equal(limitedFriendRequest.status, 429);
    assert.deepEqual(await limitedFriendRequest.json(), { error: "FRIEND_REQUEST_RATE_LIMITED", retryAfterSeconds: 4 });
    blockedActionLimits.delete("mini-app.friend-request");

    const invalid = await fetch(`${base}/api/messages`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ recipientId: "invalid", body: "hello", clientMessageId: "bad" }),
    });
    assert.equal(invalid.status, 400);
    assert.equal(sent.length, 0);

    blockedActionLimits.add("mini-app.message-send");
    const limitedMessage = await fetch(`${base}/api/messages`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ recipientId: "123e4567-e89b-42d3-a456-426614174001", body: "rate limited", clientMessageId: "client-message-limited" }),
    });
    assert.equal(limitedMessage.status, 429);
    assert.deepEqual(await limitedMessage.json(), { error: "MESSAGE_RATE_LIMITED", retryAfterSeconds: 4 });
    blockedActionLimits.delete("mini-app.message-send");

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

    const malformedPath = await fetch(`${base}/api/requests/%E0%A4%A/reject`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: "{}",
    });
    assert.equal(malformedPath.status, 400);
    assert.deepEqual(await malformedPath.json(), { error: "REQUEST_ID_REQUIRED" });

    const malformedAcceptPath = await fetch(`${base}/api/requests/%E0%A4%A/accept`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: "{}",
    });
    assert.equal(malformedAcceptPath.status, 400);
    assert.deepEqual(await malformedAcceptPath.json(), { error: "REQUEST_ID_REQUIRED" });

    const rejected = await fetch(`${base}/api/requests/request-1/reject`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: "{}",
    });
    assert.equal(rejected.status, 200);
    assert.deepEqual(await rejected.json(), { rejected: true });

    const logout = await fetch(`${base}/api/auth/logout`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: "{}",
    });
    assert.equal(logout.status, 200);
    assert.deepEqual(events, ["friendships.rejectRequest", "presence.disconnect", "sessions.revoke"]);
    assert.match(logout.headers.get("set-cookie") || "", /Max-Age=0/);
    const revokedOnSecondInstance = await fetch(`${secondBase}/api/me`, { headers: { Cookie: cookie } });
    assert.equal(revokedOnSecondInstance.status, 403);
  } finally {
    await Promise.all([server, secondServer].map(instance => new Promise<void>((resolve, reject) => instance!.close(error => error ? reject(error) : resolve()))));
    delete process.env.MINI_APP_ENABLED;
    delete process.env.MINI_APP_HOST;
    delete process.env.MINI_APP_PORT;
  }
});
