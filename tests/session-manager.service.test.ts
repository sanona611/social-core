import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  InvalidRefreshTokenError,
  InvalidSessionRequestError,
  RefreshTokenReuseError,
  SessionManagerService,
} from "../src/authentication/index.js";
import type {
  CreateSessionInput,
  RefreshRotationResult,
  SessionManagementPort,
} from "../src/authentication/index.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const appId = "session-test" as AppId;
const appUserId = "user-session-test" as AppUserId;
const now = new Date("2026-12-17T12:00:00.000Z");
const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

class MemorySessions implements SessionManagementPort {
  created: CreateSessionInput | null = null;
  rotationResult: RefreshRotationResult = { status: "rotated", sessionId: "session-1" };
  rotationInput: Parameters<SessionManagementPort["rotateRefreshTokenAtomically"]>[0] | null = null;
  revoked: Parameters<SessionManagementPort["revokeSessionAtomically"]>[0] | null = null;
  revokedOthers: Parameters<SessionManagementPort["revokeOtherSessionsAtomically"]>[0] | null = null;
  revokeOtherCount = 0;
  listed: Parameters<SessionManagementPort["listActiveSessions"]>[0] | null = null;

  async createSessionAtomically(input: CreateSessionInput) { this.created = input; }
  async listActiveSessions(input: Parameters<SessionManagementPort["listActiveSessions"]>[0]) { this.listed = input; return []; }
  async revokeOtherSessionsAtomically(input: Parameters<SessionManagementPort["revokeOtherSessionsAtomically"]>[0]) { this.revokedOthers = input; return this.revokeOtherCount; }
  async rotateRefreshTokenAtomically(input: Parameters<SessionManagementPort["rotateRefreshTokenAtomically"]>[0]) {
    this.rotationInput = input;
    return this.rotationResult;
  }
  async revokeSessionAtomically(input: Parameters<SessionManagementPort["revokeSessionAtomically"]>[0]) { this.revoked = input; }
}

function fixture() {
  const persistence = new MemorySessions();
  let id = 0;
  let token = 0;
  const tokens = ["A".repeat(48), "B".repeat(48), "C".repeat(48), "D".repeat(48)];
  const service = new SessionManagerService(persistence, {
    now: () => now,
    generateId: () => `id-${++id}`,
    generateToken: () => tokens[token++]!,
  });
  return { persistence, service };
}

test("session creation persists only token hashes and returns opaque credentials", async () => {
  const { persistence, service } = fixture();
  const result = await service.createSession({ appId, appUserId });

  assert.equal(result.accessToken, "A".repeat(48));
  assert.equal(result.refreshToken, "B".repeat(48));
  assert.equal(persistence.created?.session.accessTokenHash, hash(result.accessToken));
  assert.equal(persistence.created?.refreshToken.tokenHash, hash(result.refreshToken));
  assert.notEqual(persistence.created?.session.accessTokenHash, result.accessToken);
  assert.notEqual(persistence.created?.refreshToken.tokenHash, result.refreshToken);
  assert.equal(result.accessExpiresAt.toISOString(), "2026-12-17T12:15:00.000Z");
  assert.equal(result.refreshExpiresAt.toISOString(), "2027-01-16T12:00:00.000Z");
});

test("refresh rotation hashes the presented token and returns replacement credentials", async () => {
  const { persistence, service } = fixture();
  const result = await service.rotateRefreshToken({ appId, presentedToken: "R".repeat(48) });

  assert.equal(persistence.rotationInput?.appId, appId);
  assert.equal(persistence.rotationInput?.presentedTokenHash, hash("R".repeat(48)));
  assert.equal(persistence.rotationInput?.nextAccessTokenHash, hash("A".repeat(48)));
  assert.equal(persistence.rotationInput?.nextRefreshToken.tokenHash, hash("B".repeat(48)));
  assert.equal(result.sessionId, "session-1");
  assert.equal(result.accessToken, "A".repeat(48));
  assert.equal(result.refreshToken, "B".repeat(48));
});

test("refresh token reuse is surfaced as a dedicated security error", async () => {
  const { persistence, service } = fixture();
  persistence.rotationResult = { status: "reuse_detected" };
  await assert.rejects(
    service.rotateRefreshToken({ appId, presentedToken: "R".repeat(48) }),
    RefreshTokenReuseError,
  );
});

test("invalid refresh tokens are rejected before persistence access", async () => {
  const { persistence, service } = fixture();
  await assert.rejects(service.rotateRefreshToken({ appId, presentedToken: "short" }), InvalidRefreshTokenError);
  assert.equal(persistence.rotationInput, null);
});

test("session manager rejects unsafe token lifetime configuration", () => {
  const persistence = new MemorySessions();
  assert.throws(
    () => new SessionManagerService(persistence, { accessTokenTtlSeconds: 30 }),
    InvalidSessionRequestError,
  );
  assert.throws(
    () => new SessionManagerService(persistence, { accessTokenTtlSeconds: 600, refreshTokenTtlSeconds: 300 }),
    InvalidSessionRequestError,
  );
});

test("session listing scopes persistence to the account and marks the current session", async () => {
  const { persistence, service } = fixture();
  const result = await service.listSessions({ appId, appUserId, currentSessionId: "session-current" });
  assert.deepEqual(result, []);
  assert.deepEqual(persistence.listed, { appId, appUserId, now });
});

test("revokeOtherSessions passes the current session exclusion and timestamp atomically", async () => {
  const { persistence, service } = fixture();
  persistence.revokeOtherCount = 3;
  const count = await service.revokeOtherSessions({ appId, appUserId, currentSessionId: "keep-session" });
  assert.equal(count, 3);
  assert.deepEqual(persistence.revokedOthers, {
    appId, appUserId, exceptSessionId: "keep-session", revokedAt: now,
  });
});

test("revokeSession scopes revocation to the app account and requested session", async () => {
  const { persistence, service } = fixture();
  await service.revokeSession({ appId, appUserId, sessionId: "session-target" });
  assert.deepEqual(persistence.revoked, { appId, appUserId, sessionId: "session-target", revokedAt: now });
});

test("session lifecycle methods reject incomplete account or session identifiers", async () => {
  const { persistence, service } = fixture();
  await assert.rejects(service.listSessions({ appId, appUserId: "" as AppUserId }), InvalidSessionRequestError);
  await assert.rejects(service.revokeOtherSessions({ appId, appUserId, currentSessionId: "" }), InvalidSessionRequestError);
  await assert.rejects(service.revokeSession({ appId, appUserId, sessionId: "" }), InvalidSessionRequestError);
  assert.equal(persistence.revoked, null);
  assert.equal(persistence.revokedOthers, null);
});


test("session creation rejects invalid generated credentials before persistence", async () => {
  const persistence = new MemorySessions();
  const shortToken = new SessionManagerService(persistence, { generateToken: () => "short" });
  await assert.rejects(shortToken.createSession({ appId, appUserId }), InvalidSessionRequestError);
  assert.equal(persistence.created, null);

  const invalidId = new SessionManagerService(persistence, { generateId: () => "  " });
  await assert.rejects(invalidId.createSession({ appId, appUserId }), InvalidSessionRequestError);
  assert.equal(persistence.created, null);
});

test("session creation rejects an invalid clock before persistence", async () => {
  const persistence = new MemorySessions();
  const service = new SessionManagerService(persistence, { now: () => new Date(Number.NaN) });
  await assert.rejects(service.createSession({ appId, appUserId }), InvalidSessionRequestError);
  assert.equal(persistence.created, null);
});

test("refresh rotation rejects invalid generated credentials before persistence", async () => {
  const persistence = new MemorySessions();
  const service = new SessionManagerService(persistence, { generateToken: () => "short" });
  await assert.rejects(
    service.rotateRefreshToken({ appId, presentedToken: "R".repeat(48) }),
    InvalidSessionRequestError,
  );
  assert.equal(persistence.rotationInput, null);
});
