import test from "node:test";
import assert from "node:assert/strict";
import { IdentityLinkingService } from "../src/identity-linking/identity-linking.service.js";
import { ConsentEngineService } from "../src/consent/consent-engine.service.js";
import type { AppId, AppUserId, GlobalUserId } from "../src/identity/identity.types.js";

test("identity linking checks both apps before consuming ownership proofs", async () => {
  const calls: string[] = [];
  let proofsConsumed = false;
  const capabilities = {
    async assertEnabled(appId: AppId, capability: string) {
      calls.push(appId);
      assert.equal(capability, "identity");
      if (appId === "target" as AppId) throw Object.assign(new Error("disabled"), { code: "APP_CAPABILITY_DISABLED" });
    },
    async isEnabled() { return true; },
  };
  const service = new IdentityLinkingService(
    { async verifyAndConsumePair() { proofsConsumed = true; return true; } },
    { async linkAccountsAtomically() { throw new Error("must not persist"); } },
    { generate() { return "global" as GlobalUserId; } },
    () => new Date(),
    capabilities,
  );
  await assert.rejects(() => service.linkAccounts({
    first: { appId: "source" as AppId, appUserId: "u1" as AppUserId, token: "proof-1" },
    second: { appId: "target" as AppId, appUserId: "u2" as AppUserId, token: "proof-2" },
    confirmed: true,
  }), { code: "APP_CAPABILITY_DISABLED" });
  assert.deepEqual(calls, ["source", "target"]);
  assert.equal(proofsConsumed, false);
});

test("consent evaluation and grants are denied when either app disables identity", async () => {
  let repositoryCalls = 0;
  const capabilities = {
    async assertEnabled(appId: AppId) {
      if (appId === "target" as AppId) throw Object.assign(new Error("disabled"), { code: "APP_CAPABILITY_DISABLED" });
    },
    async isEnabled() { return true; },
  };
  const repository = {
    async findActive() { repositoryCalls++; return null; },
    async grantAtomically() { repositoryCalls++; throw new Error("must not persist"); },
    async revokeAtomically() { repositoryCalls++; return null; },
  };
  const service = new ConsentEngineService(repository, { generate: () => "consent" }, () => new Date(), capabilities);
  const scope = {
    globalUserId: "global" as GlobalUserId,
    sourceAppId: "source" as AppId,
    targetAppId: "target" as AppId,
    permission: "profile.display_name" as const,
  };
  await assert.rejects(() => service.evaluate(scope), { code: "APP_CAPABILITY_DISABLED" });
  await assert.rejects(() => service.grant({ ...scope, policyVersion: "1" }), { code: "APP_CAPABILITY_DISABLED" });
  assert.equal(repositoryCalls, 0);
});

test("invalid identity-linking clock and generated ID fail before proof consumption", async () => {
  let consumed = false;
  const capabilities = { async assertEnabled() {}, async isEnabled() { return true; } };
  const proofs = { async verifyAndConsumePair() { consumed = true; return true; } };
  const repository = { async linkAccountsAtomically() {} };
  const input = {
    first: { appId: "a" as AppId, appUserId: "u1" as AppUserId, token: "p1" },
    second: { appId: "b" as AppId, appUserId: "u2" as AppUserId, token: "p2" },
    confirmed: true as const,
  };
  const invalidClock = new IdentityLinkingService(proofs, repository, { generate: () => "global" as GlobalUserId }, () => new Date(Number.NaN), capabilities);
  await assert.rejects(() => invalidClock.linkAccounts(input), /clock must return a valid Date/);
  const invalidId = new IdentityLinkingService(proofs, repository, { generate: () => " " as GlobalUserId }, () => new Date(), capabilities);
  await assert.rejects(() => invalidId.linkAccounts(input), { code: "INVALID_ACCOUNT_LINK_REQUEST" });
  assert.equal(consumed, false);
});

test("consent validates timestamps and permissions before persistence", async () => {
  let writes = 0;
  const capabilities = { async assertEnabled() {}, async isEnabled() { return true; } };
  const repository = {
    async findActive() { return null; },
    async grantAtomically() { writes++; throw new Error("unexpected write"); },
    async revokeAtomically() { writes++; return null; },
  };
  const scope = {
    globalUserId: "global" as GlobalUserId,
    sourceAppId: "source" as AppId,
    targetAppId: "target" as AppId,
    permission: "profile.display_name" as const,
    policyVersion: "v1",
  };
  const invalidClock = new ConsentEngineService(repository, { generate: () => "consent" }, () => new Date(Number.NaN), capabilities);
  await assert.rejects(() => invalidClock.grant(scope), /clock must return a valid Date/);
  const invalidPermission = new ConsentEngineService(repository, { generate: () => "consent" }, () => new Date(), capabilities);
  await assert.rejects(() => invalidPermission.grant({ ...scope, permission: "messages" as never }), { code: "INVALID_CONSENT_REQUEST" });
  assert.equal(writes, 0);
});

test("consent results and audit timestamps are isolated from persistence mutation", async () => {
  const source = new Date("2026-01-01T00:00:00.000Z");
  let auditAt: Date | undefined;
  const capabilities = { async assertEnabled() {}, async isEnabled() { return true; } };
  const repository = {
    async findActive() { return null; },
    async grantAtomically({ consent, auditEvent }: { consent: { grantedAt: Date }; auditEvent: { occurredAt: Date } }) {
      auditAt = auditEvent.occurredAt;
      auditEvent.occurredAt.setUTCFullYear(2030);
      consent.grantedAt.setUTCFullYear(2031);
      return { ...consent, id: "consent", globalUserId: "global" as GlobalUserId, sourceAppId: "source" as AppId,
        targetAppId: "target" as AppId, permission: "profile.display_name" as const, revokedAt: null, policyVersion: "v1" };
    },
    async revokeAtomically() { return null; },
  };
  const service = new ConsentEngineService(repository, { generate: () => "consent" }, () => source, capabilities);
  const result = await service.grant({
    globalUserId: "global" as GlobalUserId, sourceAppId: "source" as AppId,
    targetAppId: "target" as AppId, permission: "profile.display_name", policyVersion: "v1",
  });
  assert.equal(source.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(result.grantedAt.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(auditAt?.toISOString(), "2030-01-01T00:00:00.000Z");
});


test("concurrent consent grant returns the canonical persisted consent", async () => {
  const capabilities = { async assertEnabled() {}, async isEnabled() { return true; } };
  const canonical = {
    id: "already-active", globalUserId: "global" as GlobalUserId,
    sourceAppId: "source" as AppId, targetAppId: "target" as AppId,
    permission: "profile.display_name" as const, grantedAt: new Date("2025-01-01T00:00:00.000Z"),
    revokedAt: null, policyVersion: "existing-policy",
  };
  const repository = {
    async findActive() { return null; },
    async grantAtomically() { return canonical; },
    async revokeAtomically() { return null; },
  };
  const service = new ConsentEngineService(repository, { generate: () => "losing-race-id" }, () => new Date(), capabilities);
  const result = await service.grant({
    globalUserId: "global" as GlobalUserId, sourceAppId: "source" as AppId,
    targetAppId: "target" as AppId, permission: "profile.display_name", policyVersion: "new-policy",
  });
  assert.equal(result.id, "already-active");
  assert.equal(result.policyVersion, "existing-policy");
  assert.notEqual(result.grantedAt, canonical.grantedAt);
});


test("identity linking isolates its result and persistence snapshot from repository mutation", async () => {
  const expected = new Date("2026-02-03T04:05:06.000Z");
  let persisted: any;
  const capabilities = { async assertEnabled() {}, async isEnabled() { return true; } };
  const service = new IdentityLinkingService(
    { async verifyAndConsumePair(first, second) {
      Reflect.set(first, "token", "mutated");
      Reflect.set(second, "appUserId", "mutated" as AppUserId);
      return true;
    } },
    { async linkAccountsAtomically(input) {
      persisted = input;
      input.globalIdentity.createdAt.setUTCFullYear(2035);
      input.auditEvent.occurredAt.setUTCFullYear(2036);
      Reflect.set(input.first, "appUserId", "changed" as AppUserId);
      Reflect.set(input.auditEvent.accounts[0], "appUserId", "changed-audit" as AppUserId);
    } },
    { generate: () => "global" as GlobalUserId },
    () => expected,
    capabilities,
  );
  const result = await service.linkAccounts({
    first: { appId: "game-a" as AppId, appUserId: "player-a" as AppUserId, token: "proof-a" },
    second: { appId: "game-b" as AppId, appUserId: "player-b" as AppUserId, token: "proof-b" },
    confirmed: true,
  });
  assert.equal(result.createdAt.toISOString(), "2026-02-03T04:05:06.000Z");
  assert.notEqual(result.createdAt, expected);
  assert.equal(persisted.first.appUserId, "changed");
  assert.equal(persisted.auditEvent.accounts[0].appUserId, "changed-audit");
  assert.equal(expected.toISOString(), "2026-02-03T04:05:06.000Z");
});


test("identity linking rejects non-canonical identifiers and non-boolean proof verifier results", async () => {
  let verifierCalls = 0;
  let persistenceCalls = 0;
  const capabilities = { async assertEnabled() {}, async isEnabled() { return true; } };
  const service = new IdentityLinkingService(
    { async verifyAndConsumePair() { verifierCalls++; return { valid: true } as unknown as boolean; } },
    { async linkAccountsAtomically() { persistenceCalls++; } },
    { generate: () => "global" as GlobalUserId },
    () => new Date(),
    capabilities,
  );
  const validInput = {
    first: { appId: "game-a" as AppId, appUserId: "player-a" as AppUserId, token: "proof-a" },
    second: { appId: "game-b" as AppId, appUserId: "player-b" as AppUserId, token: "proof-b" },
    confirmed: true as const,
  };
  await assert.rejects(() => service.linkAccounts({
    ...validInput,
    first: { ...validInput.first, appUserId: " player-a " as AppUserId },
  }), { code: "INVALID_ACCOUNT_LINK_REQUEST" });
  assert.equal(verifierCalls, 0);
  await assert.rejects(() => service.linkAccounts(validInput), { code: "ACCOUNT_OWNERSHIP_PROOF_INVALID" });
  assert.equal(verifierCalls, 1);
  assert.equal(persistenceCalls, 0);
});
