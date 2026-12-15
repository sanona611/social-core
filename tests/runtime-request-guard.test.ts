import assert from "node:assert/strict";
import test from "node:test";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";
import { SocialCoreRequestGuard } from "../src/runtime/request-guard.js";
import type { SocialCoreRequestContext } from "../src/runtime/request-context.js";
import type { RequestAuthorizationPort } from "../src/runtime/request-guard.js";

const context: SocialCoreRequestContext = Object.freeze({
  principal: Object.freeze({
    appId: "trusted-app" as AppId,
    appUserId: "trusted-user" as AppUserId,
    sessionId: "trusted-session",
  }),
  authenticatedAt: "2030-01-01T00:00:00.000Z",
  accessExpiresAt: "2030-01-01T01:00:00.000Z",
});

test("request guard parses bearer token and delegates trusted app scope", async () => {
  let received: unknown;
  const guard = new SocialCoreRequestGuard(
    { create: async (input) => { received = input; return context; } },
    { authorize: async () => true },
  );
  assert.equal(await guard.authenticate({
    appId: "trusted-app" as AppId,
    authorizationHeader: "Bearer abc.def_123",
  }), context);
  assert.deepEqual(received, { appId: "trusted-app", accessToken: "abc.def_123" });
});

test("request guard rejects missing, malformed, and non-bearer headers", async () => {
  let calls = 0;
  const guard = new SocialCoreRequestGuard(
    { create: async () => { calls += 1; return context; } },
    { authorize: async () => true },
  );
  for (const authorizationHeader of [undefined, null, "", "Basic abc", "Bearer", "Bearer a b"]) {
    assert.equal(await guard.authenticate({
      appId: "trusted-app" as AppId, authorizationHeader,
    }), null);
  }
  assert.equal(calls, 0);
});

test("request guard authorizes only the principal embedded in trusted context", async () => {
  let received: unknown;
  const guard = new SocialCoreRequestGuard(
    { create: async () => context },
    { authorize: async (input: Parameters<RequestAuthorizationPort["authorize"]>[0]) => { received = input; return true; } },
  );
  assert.equal(await guard.authenticateAndAuthorize({
    appId: "trusted-app" as AppId,
    authorizationHeader: "Bearer abc123",
    permission: "reports.review",
  }), context);
  assert.deepEqual(received, {
    appId: "trusted-app",
    appUserId: "trusted-user",
    permission: "reports.review",
  });
});

test("request guard fails closed when permission is denied", async () => {
  const guard = new SocialCoreRequestGuard(
    { create: async () => context },
    { authorize: async () => false },
  );
  assert.equal(await guard.authenticateAndAuthorize({
    appId: "trusted-app" as AppId,
    authorizationHeader: "Bearer abc123",
    permission: "reports.review",
  }), null);
});
