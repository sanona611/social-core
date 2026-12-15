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
