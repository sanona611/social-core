import assert from "node:assert/strict";
import test from "node:test";
import type { Pool, PoolClient } from "pg";
import { createSocialCore } from "../src/runtime/index.js";

function fakePool(end: () => Promise<void>): Pool {
  return {
    query: async () => ({ rows: [], rowCount: 0 }),
    connect: async () => { throw new Error("connect should not be called during runtime construction"); },
    end,
  } as unknown as Pool;
}

test("SocialCore factory wires the PostgreSQL service graph without connecting eagerly", async () => {
  let endCalls = 0;
  const runtime = createSocialCore({ pool: fakePool(async () => { endCalls += 1; }) });
  assert.ok(runtime.appRegistry);
  assert.ok(runtime.health);
  assert.ok(runtime.capabilities);
  assert.ok(runtime.sessions);
  assert.ok(runtime.credentialVerification);
  assert.ok(runtime.authentication);
  assert.ok(runtime.accessTokens);
  assert.ok(runtime.requestContexts);
  assert.ok(runtime.externalIdentities);
  assert.ok(runtime.authorization);
  assert.ok(runtime.profiles);
  assert.ok(runtime.friendships);
  assert.ok(runtime.messaging);
  assert.ok(runtime.notifications);
  assert.ok(runtime.moderation);
  assert.ok(runtime.presence);
  assert.ok(runtime.audit);
  assert.ok(runtime.auditVerification);
  assert.ok(runtime.consent);
  assert.equal(runtime.identityLinking, null);
  await runtime.close();
  assert.equal(endCalls, 0, "caller-owned pools must remain open");
});

test("SocialCore closes an owned pool once", async () => {
  let endCalls = 0;
  const runtime = createSocialCore({
    pool: fakePool(async () => { endCalls += 1; }),
    ownsPool: true,
  });
  await runtime.close();
  await runtime.close();
  assert.equal(endCalls, 1);
});

test("request context exposes only the principal resolved from an authenticated session", async () => {
  const appId = "context-app" as import("../src/identity/identity.types.js").AppId;
  const appUserId = "trusted-user" as import("../src/identity/identity.types.js").AppUserId;
  const expiresAt = new Date("2035-01-01T00:00:00.000Z");
  const runtime = createSocialCore({ pool: fakePool(async () => {}), now: () => new Date("2030-01-01T00:00:00.000Z") });
  runtime.accessTokens.authenticate = async () => ({
    sessionId: "trusted-session", appId, appUserId, accessExpiresAt: expiresAt,
  });
  const context = await runtime.authenticateRequest({ appId, accessToken: "x".repeat(43) });
  assert.deepEqual(context?.principal, { appId, appUserId, sessionId: "trusted-session" });
  assert.equal(context?.authenticatedAt, "2030-01-01T00:00:00.000Z");
  assert.equal(context?.accessExpiresAt, expiresAt.toISOString());
  assert.equal(Object.isFrozen(context), true);
  assert.equal(Object.isFrozen(context?.principal), true);
  await runtime.close();
});

test("request context returns null when access-token authentication fails", async () => {
  const appId = "context-app" as import("../src/identity/identity.types.js").AppId;
  const runtime = createSocialCore({ pool: fakePool(async () => {}) });
  runtime.accessTokens.authenticate = async () => null;
  assert.equal(await runtime.authenticateRequest({ appId, accessToken: "x".repeat(43) }), null);
  await runtime.close();
});

test("runtime health reports database readiness without exposing driver errors", async () => {
  let queries = 0;
  let releases = 0;
  const client = {
    query: async () => { queries += 1; return { rows: [{ "?column?": 1 }], rowCount: 1 }; },
    release: () => { releases += 1; },
  };
  const pool = {
    ...fakePool(async () => {}),
    connect: async () => client,
  } as unknown as Pool;
  const runtime = createSocialCore({ pool, now: () => new Date("2030-01-01T00:00:00.000Z") });
  assert.deepEqual(await runtime.health.check(), {
    status: "ready", database: "up", checkedAt: "2030-01-01T00:00:00.000Z",
  });
  assert.equal(queries, 4);
  assert.equal(releases, 1);
  await runtime.close();
  assert.deepEqual(await runtime.health.check(), {
    status: "not_ready", database: "unknown", checkedAt: "2030-01-01T00:00:00.000Z",
  });
});

test("runtime health marks database failures as not ready and redacts errors", async () => {
  const client = {
    query: async () => { throw new Error("sensitive connection details"); },
    release: () => {},
  };
  const pool = {
    ...fakePool(async () => {}),
    connect: async () => client,
  } as unknown as Pool;
  const runtime = createSocialCore({ pool, now: () => new Date("2030-01-01T00:00:00.000Z") });
  assert.deepEqual(await runtime.health.check(), {
    status: "not_ready", database: "down", checkedAt: "2030-01-01T00:00:00.000Z",
  });
  await runtime.close();
});

test("concurrent close calls await the same owned-pool shutdown", async () => {
  let endCalls = 0;
  let releaseEnd!: () => void;
  const endGate = new Promise<void>((resolve) => { releaseEnd = resolve; });
  const runtime = createSocialCore({
    pool: fakePool(async () => { endCalls += 1; await endGate; }),
    ownsPool: true,
  });

  const first = runtime.close();
  const second = runtime.close();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(endCalls, 1);

  let secondSettled = false;
  void second.then(() => { secondSettled = true; });
  await Promise.resolve();
  assert.equal(secondSettled, false, "later callers must wait for the in-flight shutdown");

  releaseEnd();
  await Promise.all([first, second]);
  assert.equal(secondSettled, true);
  assert.equal(endCalls, 1);
});


test("runtime shutdown drains in-flight API requests and rejects new ones", async () => {
  const appId = "drain-app" as import("../src/identity/identity.types.js").AppId;
  const appUserId = "drain-user" as import("../src/identity/identity.types.js").AppUserId;
  const context = Object.freeze({
    principal: Object.freeze({ appId, appUserId, sessionId: "drain-session" }),
    authenticatedAt: "2030-01-01T00:00:00.000Z",
    accessExpiresAt: "2035-01-01T00:00:00.000Z",
  });
  let endCalls = 0;
  let releaseOperation!: () => void;
  const operationGate = new Promise<void>((resolve) => { releaseOperation = resolve; });
  const runtime = createSocialCore({
    pool: fakePool(async () => { endCalls += 1; }),
    ownsPool: true,
  });
  runtime.requestGuard.authorizeRequest = async () => ({
    status: "authorized",
    context,
  });
  runtime.rateLimits.consume = async () => ({
    allowed: true, limit: 120, remaining: 119, retryAfterSeconds: 0,
    resetAt: new Date("2030-01-01T00:01:00.000Z"),
  });

  let operationFinished = false;
  const inFlight = runtime.executeApiRequest({
    appId,
    authorizationHeader: "Bearer token",
    permission: "test.run",
  }, async () => {
    await operationGate;
    operationFinished = true;
    return "completed";
  });

  await Promise.resolve();
  const closing = runtime.close();
  const rejected = await runtime.executeApiRequest({
    appId,
    authorizationHeader: "Bearer token",
    permission: "test.run",
  }, () => "must-not-run");
  assert.equal(rejected.status, "error");
  if (rejected.status === "error") {
    assert.equal(rejected.error.status, 503);
    assert.equal(rejected.error.body.error.code, "SERVICE_UNAVAILABLE");
  }
  assert.equal(endCalls, 0, "pool must stay open while an API request is active");
  assert.equal(operationFinished, false);

  releaseOperation();
  const completed = await inFlight;
  await closing;
  assert.equal(completed.status, "success");
  assert.equal(operationFinished, true);
  assert.equal(endCalls, 1);
});


test("runtime shutdown drains in-flight public authentication helpers", async () => {
  const appId = "auth-drain-app" as import("../src/identity/identity.types.js").AppId;
  let releaseAuthentication!: () => void;
  const authenticationGate = new Promise<void>(resolve => { releaseAuthentication = resolve; });
  let endCalls = 0;
  const runtime = createSocialCore({
    pool: fakePool(async () => { endCalls += 1; }),
    ownsPool: true,
  });
  runtime.accessTokens.authenticate = async () => {
    await authenticationGate;
    return null;
  };

  const authentication = runtime.authenticateRequest({ appId, accessToken: "x".repeat(43) });
  await Promise.resolve();
  const closing = runtime.close();
  await assert.rejects(
    () => runtime.authenticateRequest({ appId, accessToken: "x".repeat(43) }),
    /shutting down/,
  );
  assert.equal(endCalls, 0, "pool must remain open while authentication is active");

  releaseAuthentication();
  assert.equal(await authentication, null);
  await closing;
  assert.equal(endCalls, 1);
});

test("runtime shutdown rejects credential nonce issuance before touching persistence", async () => {
  const runtime = createSocialCore({ pool: fakePool(async () => {}), ownsPool: true });
  await runtime.close();
  await assert.rejects(
    () => runtime.createCredentialNonce("closed-app" as import("../src/identity/identity.types.js").AppId),
    /shutting down/,
  );
});

test("runtime shutdown also drains active health checks", async () => {
  let releaseQuery!: () => void;
  let queryStarted!: () => void;
  const queryGate = new Promise<void>((resolve) => { releaseQuery = resolve; });
  const started = new Promise<void>(resolve => { queryStarted = resolve; });
  let endCalls = 0;
  const client = {
    query: async (text: string) => {
      if (text === "SELECT 1") {
        queryStarted();
        await queryGate;
      }
      return { rows: [], rowCount: 1 };
    },
    release: () => {},
  };
  const pool = {
    ...fakePool(async () => { endCalls += 1; }),
    connect: async () => client,
  } as unknown as Pool;
  const runtime = createSocialCore({ pool, ownsPool: true });
  const checking = runtime.health.check();
  await started;
  const closing = runtime.close();
  assert.equal(endCalls, 0, "pool must remain open while readiness query is active");
  releaseQuery();
  const result = await checking;
  await closing;
  assert.equal(result.status, "ready");
  assert.equal(endCalls, 1);
});

test("runtime security maintenance removes expired auth artifacts through tracked operations", async () => {
  const runtime = createSocialCore({ pool: fakePool(async () => {}) });
  let calls = 0;
  runtime.persistence.pruneExpiredSecurityArtifacts = async ({ now, limit }) => {
    calls += 1;
    assert.ok(now instanceof Date);
    assert.equal(limit, 25);
    return { credentialNoncesDeleted: 2, telegramReplaysDeleted: 3 };
  };
  assert.deepEqual(await runtime.maintenance.pruneSecurityArtifacts({ limit: 25 }),
    { credentialNoncesDeleted: 2, telegramReplaysDeleted: 3 });
  assert.equal(calls, 1);
  await runtime.close();
  await assert.rejects(() => runtime.maintenance.pruneSecurityArtifacts(), /shutting down/);
});

test("runtime shutdown rejects new maintenance work", async () => {
  const runtime = createSocialCore({ pool: fakePool(async () => {}), ownsPool: true });
  await runtime.close();
  await assert.rejects(() => runtime.maintenance.prunePresence(), /shutting down/);
});

test("maintenance batch validates retention cutoff and batch size before starting cleanup", async () => {
  const runtime = createSocialCore({ pool: fakePool(async () => {}) });
  let calls = 0;
  runtime.presencePersistence.pruneExpiredLeases = async () => { calls += 1; return 0; };
  runtime.rateLimitPersistence.prune = async () => { calls += 1; return 0; };
  runtime.persistence.pruneExpiredSecurityArtifacts = async () => {
    calls += 1;
    return { credentialNoncesDeleted: 0, telegramReplaysDeleted: 0 };
  };

  await assert.rejects(
    () => runtime.maintenance.runBatch({ rateLimitOlderThan: new Date(Number.NaN) }),
    /retention cutoff/,
  );
  await assert.rejects(
    () => runtime.maintenance.runBatch({ rateLimitOlderThan: new Date("2030-01-01T00:00:00.000Z"), limit: 5001 }),
    /batch limit/,
  );
  await assert.rejects(
    () => runtime.maintenance.runBatch({ rateLimitOlderThan: new Date("2030-01-01T00:00:00.000Z"), limit: 0 }),
    /batch limit/,
  );
  assert.equal(calls, 0, "invalid maintenance input must not invoke any cleanup operation");
  await runtime.close();
});


test("runtime shutdown stops the notification worker and drains its active delivery", async () => {
  let endCalls = 0;
  let deliveryStarted!: () => void;
  let releaseDelivery!: () => void;
  const started = new Promise<void>(resolve => { deliveryStarted = resolve; });
  const deliveryGate = new Promise<void>(resolve => { releaseDelivery = resolve; });
  const runtime = createSocialCore({
    pool: fakePool(async () => { endCalls += 1; }),
    ownsPool: true,
    notificationDeliveryHandler: async () => {
      deliveryStarted();
      await deliveryGate;
    },
  });
  assert.ok(runtime.notificationOutboxWorker);
  runtime.persistence.claimNotificationOutbox = async ({ now }) => [{
    eventId: "worker-event", appId: "worker-app" as import("../src/identity/identity.types.js").AppId,
    eventKey: "worker-event", recipientId: "worker-user" as import("../src/identity/identity.types.js").AppUserId,
    eventType: "test", payload: {}, createdAt: now, attempts: 1, leaseToken: "lease",
  }];
  runtime.persistence.renewNotificationOutboxLease = async () => true;
  runtime.persistence.completeNotificationOutbox = async () => true;
  const running = runtime.notificationOutboxWorker.start();
  await started;
  let closed = false;
  const closing = runtime.close().then(() => { closed = true; });
  await Promise.resolve();
  assert.equal(closed, false);
  assert.equal(endCalls, 0);
  releaseDelivery();
  await Promise.all([running, closing]);
  assert.equal(closed, true);
  assert.equal(endCalls, 1);
});

test("runtime does not create an outbox worker without an explicit delivery handler", async () => {
  const runtime = createSocialCore({ pool: fakePool(async () => {}) });
  assert.equal(runtime.notificationOutboxWorker, null);
  await runtime.close();
});


test("runtime exposes app-scoped dead-letter operations and drains them on shutdown", async () => {
  const appId = "outbox-ops-app" as import("../src/identity/identity.types.js").AppId;
  const fixedNow = new Date("2030-01-01T00:00:00.000Z");
  const runtime = createSocialCore({ pool: fakePool(async () => {}), now: () => fixedNow });
  let listedInput: unknown;
  let requeuedInput: unknown;
  runtime.persistence.listNotificationDeadLetters = async input => {
    listedInput = input;
    return { events: [], nextCursor: null };
  };
  runtime.persistence.requeueNotificationDeadLetter = async input => {
    requeuedInput = input;
    return true;
  };
  assert.deepEqual(await runtime.notificationOutboxOperations.listDeadLetters({ appId }), {
    events: [], nextCursor: null,
  });
  assert.deepEqual(listedInput, { appId, before: null, limit: 50 });
  assert.equal(await runtime.notificationOutboxOperations.requeueDeadLetter({ appId, eventId: "event-1" }), true);
  assert.deepEqual(requeuedInput, { appId, eventId: "event-1", now: fixedNow });
  await runtime.close();
  await assert.rejects(
    () => runtime.notificationOutboxOperations.listDeadLetters({ appId }),
    /shutting down/,
  );
});



test("runtime exposes trusted app-scoped outbox statistics and drains them on shutdown", async () => {
  const appId = "outbox-stats-app" as import("../src/identity/identity.types.js").AppId;
  const fixedNow = new Date("2030-01-01T00:00:00.000Z");
  const runtime = createSocialCore({ pool: fakePool(async () => {}), now: () => fixedNow });
  let received: unknown;
  runtime.persistence.getNotificationOutboxStats = async input => { received = input; return { pending:2,ready:1,scheduled:0,leased:1,dispatched:3,deadLettered:1,oldestPendingAt:fixedNow }; };
  assert.deepEqual(await runtime.notificationOutboxOperations.getStats({appId}), { pending:2,ready:1,scheduled:0,leased:1,dispatched:3,deadLettered:1,oldestPendingAt:fixedNow });
  assert.deepEqual(received,{appId,now:fixedNow});
  await runtime.close();
  await assert.rejects(() => runtime.notificationOutboxOperations.getStats({appId}),/shutting down/);
});


test("runtime health uses a dedicated client and transaction-local PostgreSQL statement timeout", async () => {
  const queries: Array<{ text: string; values?: unknown[] }> = [];
  let releaseCount = 0;
  const client = {
    async query(text: string, values?: unknown[]) {
      queries.push({ text, ...(values ? { values } : {}) });
      return { rows: [{ "?column?": 1 }], rowCount: 1 };
    },
    release() { releaseCount += 1; },
  };
  const pool = {
    ...fakePool(async () => {}),
    connect: async () => client,
  } as unknown as Pool;
  const runtime = createSocialCore({ pool, healthCheckTimeoutMs: 750 });
  assert.equal((await runtime.health.check()).status, "ready");
  assert.deepEqual(queries.map(query => query.text), [
    "BEGIN",
    "SELECT set_config('statement_timeout', $1, true)",
    "SELECT 1",
    "COMMIT",
  ]);
  assert.match(String(queries[1]?.values?.[0]), /^\d+ms$/);
  assert.ok(Number.parseInt(String(queries[1]?.values?.[0]), 10) <= 750);
  assert.equal(releaseCount, 1);
  await runtime.close();
});

test("runtime rejects unsafe readiness query timeouts", () => {
  assert.throws(() => createSocialCore({
    pool: fakePool(async () => {}),
    healthCheckTimeoutMs: 50,
  }), /Health check timeout/);
});


test("runtime health destroys a client when a query exceeds its hard deadline", async () => {
  let releasedWithError: Error | undefined;
  const client = {
    async query(text: string) {
      if (text === "SELECT 1") return new Promise<never>(() => {});
      return { rows: [], rowCount: 0 };
    },
    release(error?: Error) { releasedWithError = error; },
  };
  const pool = {
    ...fakePool(async () => {}),
    connect: async () => client,
  } as unknown as Pool;
  const fixedNow = new Date("2030-01-01T00:00:00.000Z");
  const runtime = createSocialCore({ pool, healthCheckTimeoutMs: 100, now: () => fixedNow });
  assert.deepEqual(await runtime.health.check(), {
    status: "not_ready",
    database: "down",
    checkedAt: fixedNow.toISOString(),
  });
  assert.match(releasedWithError?.message ?? "", /READINESS_TIMEOUT/);
  await runtime.close();
});


test("runtime health times out while waiting for a pool client and releases late arrivals", async () => {
  let resolveConnect!: (client: PoolClient) => void;
  let released = 0;
  const pendingClient = new Promise<PoolClient>(resolve => { resolveConnect = resolve; });
  const pool = {
    ...fakePool(async () => {}),
    connect: () => pendingClient,
  } as unknown as Pool;
  const runtime = createSocialCore({ pool, healthCheckTimeoutMs: 100 });
  const result = await runtime.health.check();
  assert.equal(result.status, "not_ready");
  assert.equal(result.database, "down");

  resolveConnect({
    query: async () => ({ rows: [], rowCount: 0 }),
    release: () => { released += 1; },
  } as unknown as PoolClient);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(released, 1, "late pool client must be released instead of leaked");
  await runtime.close();
});


test("runtime health validates its injected clock and fails closed on an invalid timestamp", async () => {
  const pool = {
    ...fakePool(async () => {}),
    connect: async () => { throw new Error("database must not be queried"); },
  } as unknown as Pool;
  assert.throws(() => createSocialCore({ pool, now: 42 as unknown as () => Date }), /clock must be a function/);
  const runtime = createSocialCore({ pool, now: () => new Date(Number.NaN) });
  const result = await runtime.health.check();
  assert.equal(result.status, "not_ready");
  assert.equal(result.database, "unknown");
  assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
  await runtime.close();
});



test("runtime applies a secure default API rate limit and supports explicit opt-out", async () => {
  const appId = "rate-limit-default-app" as import("../src/identity/identity.types.js").AppId;
  const appUserId = "rate-limit-default-user" as import("../src/identity/identity.types.js").AppUserId;
  const context = Object.freeze({
    principal: Object.freeze({ appId, appUserId, sessionId: "rate-limit-session" }),
    authenticatedAt: "2030-01-01T00:00:00.000Z",
    accessExpiresAt: "2035-01-01T00:00:00.000Z",
  });
  const runtime = createSocialCore({ pool: fakePool(async () => {}) });
  runtime.requestGuard.authorizeRequest = async () => ({
    status: "authorized",
    context,
  });
  const consumed: Array<{ appId: string; subject: string; policy: unknown }> = [];
  runtime.rateLimits.consume = async input => {
    consumed.push({ appId: input.appId, subject: input.subject, policy: input.policy });
    return { allowed: true, limit: input.policy.capacity, remaining: input.policy.capacity - 1, retryAfterSeconds: 0, resetAt: new Date("2030-01-01T00:01:00.000Z") };
  };
  const defaultResult = await runtime.executeApiRequest({ appId, authorizationHeader: "Bearer token", permission: "test.default" }, () => "ok");
  assert.equal(defaultResult.status, "success");
  assert.deepEqual(consumed[0], {
    appId, subject: `user:${appUserId}`,
    policy: { key: "api.default", capacity: 120, refillPerSecond: 2 },
  });
  const optedOut = await runtime.executeApiRequest({ appId, authorizationHeader: "Bearer token", permission: "test.explicit-opt-out", rateLimit: false }, () => "ok");
  assert.equal(optedOut.status, "success");
  assert.equal(consumed.length, 1, "only an explicit false bypasses the default rate limit");
  await runtime.close();
});

test("runtime can disable default API rate limiting only through explicit configuration", async () => {
  const appId = "rate-limit-disabled-app" as import("../src/identity/identity.types.js").AppId;
  const appUserId = "rate-limit-disabled-user" as import("../src/identity/identity.types.js").AppUserId;
  const context = Object.freeze({
    principal: Object.freeze({ appId, appUserId, sessionId: "rate-limit-session" }),
    authenticatedAt: "2030-01-01T00:00:00.000Z",
    accessExpiresAt: "2035-01-01T00:00:00.000Z",
  });
  const runtime = createSocialCore({ pool: fakePool(async () => {}), defaultApiRateLimit: false });
  runtime.requestGuard.runAuthorized = async (_input, operation) => ({
    status: "success", context, value: await operation(context),
  });
  let calls = 0;
  runtime.rateLimits.consume = async () => {
    calls += 1;
    return { allowed: true, limit: 1, remaining: 0, retryAfterSeconds: 0, resetAt: new Date() };
  };
  const result = await runtime.executeApiRequest({ appId, authorizationHeader: "Bearer token", permission: "test.explicit-config" }, () => "ok");
  assert.equal(result.status, "success");
  assert.equal(calls, 0);
  await runtime.close();
});


test("runtime routes global registry and capability reads through the dedicated control-plane pool", async () => {
  const tenantQueries: string[] = [];
  const controlPlaneQueries: string[] = [];
  let tenantEndCalls = 0;
  let controlPlaneEndCalls = 0;
  const tenantPool = {
    ...fakePool(async () => { tenantEndCalls += 1; }),
    query: async (sql: string) => {
      tenantQueries.push(sql);
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;
  const controlPlanePool = {
    ...fakePool(async () => { controlPlaneEndCalls += 1; }),
    query: async (sql: string) => {
      controlPlaneQueries.push(sql);
      if (sql.includes("FROM social_apps WHERE app_id")) {
        const timestamp = new Date("2030-01-01T00:00:00.000Z");
        return {
          rows: [{
            app_id: "control-plane-app",
            slug: "control-plane-app",
            display_name: "Control Plane App",
            status: "active",
            created_at: timestamp,
            updated_at: timestamp,
          }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;

  const runtime = createSocialCore({
    pool: tenantPool,
    controlPlanePool,
    ownsControlPlanePool: true,
  });

  await runtime.appRegistry.getById("control-plane-app" as import("../src/identity/identity.types.js").AppId);
  await runtime.capabilities.get("control-plane-app" as import("../src/identity/identity.types.js").AppId);

  assert.equal(tenantQueries.length, 0, "global registry and capability queries must not use the tenant data pool");
  assert.equal(controlPlaneQueries.length, 2);
  assert.match(controlPlaneQueries[0]!, /social_apps/);
  assert.match(controlPlaneQueries[1]!, /social_app_capabilities/);

  await runtime.close();
  assert.equal(controlPlaneEndCalls, 1, "an owned control-plane pool must be closed");
  assert.equal(tenantEndCalls, 0, "the caller-owned tenant pool must remain open");
});
