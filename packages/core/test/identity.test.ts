import { test } from "node:test";
import { deepEqual, equal, rejects, throws } from "node:assert/strict";
import { SocialCore, SocialCoreError, type ActorContext } from "../src/index.js";

const provider = {
  async authenticate(credentials: unknown, app: { readonly id: string }) {
    if (credentials !== "valid-token") return null;
    return { userId: `${app.id}:user-1`, issuer: "test-issuer", subject: "subject-1" };
  },
};

test("issues an immutable actor bound to the configured app", async () => {
  const core = await SocialCore.create({ app: { id: "game-a" }, identityProvider: provider });
  const actor = await core.authenticate("valid-token");
  equal(actor.appId, "game-a");
  equal(actor.userId, "game-a:user-1");
  equal(Object.isFrozen(actor), true);
  core.assertActor(actor);
  await core.close();
});

test("passes the immutable app context to the trusted provider", async () => {
  let receivedAppId = "";
  let wasFrozen = false;
  const core = await SocialCore.create({
    app: { id: "app-context-test" },
    identityProvider: {
      async authenticate() {
        return null;
      },
    },
    modules: [{
      name: "context-probe",
      register: ({ app }) => {
        receivedAppId = app.id;
        wasFrozen = Object.isFrozen(app);
        return {};
      },
    }],
  });
  equal(receivedAppId, "app-context-test");
  equal(wasFrozen, true);
  await core.close();
});

test("rejects authentication when no provider is configured", async () => {
  const core = await SocialCore.create({ app: { id: "no-auth" } });
  await rejects(
    core.authenticate("arbitrary-user-id"),
    (error: unknown) => error instanceof SocialCoreError && error.code === "IDENTITY_PROVIDER_NOT_CONFIGURED",
  );
  await core.close();
});

test("rejects credentials that do not resolve to a principal", async () => {
  const core = await SocialCore.create({ app: { id: "invalid-token" }, identityProvider: provider });
  await rejects(
    core.authenticate("invalid-token"),
    (error: unknown) => error instanceof SocialCoreError && error.code === "AUTHENTICATION_FAILED",
  );
  await core.close();
});

test("rejects an actor issued by another app instance", async () => {
  const coreA = await SocialCore.create({ app: { id: "app-a" }, identityProvider: provider });
  const coreB = await SocialCore.create({ app: { id: "app-b" }, identityProvider: provider });
  const actorA = await coreA.authenticate("valid-token");
  throws(
    () => coreB.assertActor(actorA),
    (error: unknown) => error instanceof SocialCoreError && error.code === "INVALID_ACTOR_CONTEXT",
  );
  await coreA.close();
  await coreB.close();
});

test("rejects fabricated actor contexts and mismatched app identifiers", async () => {
  const core = await SocialCore.create({ app: { id: "trusted-app" }, identityProvider: provider });
  const fabricated = { appId: "trusted-app", userId: "attacker" } as ActorContext;
  throws(
    () => core.assertActor(fabricated),
    (error: unknown) => error instanceof SocialCoreError && error.code === "INVALID_ACTOR_CONTEXT",
  );
  await core.close();
});

test("wraps provider failures without leaking provider-specific error types", async () => {
  const core = await SocialCore.create({
    app: { id: "provider-error" },
    identityProvider: { async authenticate() { throw new Error("sensitive provider detail"); } },
  });
  await rejects(
    core.authenticate("token"),
    (error: unknown) => error instanceof SocialCoreError
      && error.code === "AUTHENTICATION_FAILED"
      && error.message === "The trusted identity provider rejected authentication.",
  );
  await core.close();
});

test("allows a trusted server host to issue an actor after external authentication", async () => {
  const core = await SocialCore.create({ app: { id: "host-auth-app" } });
  const actor = core.issueActor({ userId: "host-user-42", issuer: "host-session" });
  equal(actor.appId, "host-auth-app");
  equal(actor.userId, "host-user-42");
  core.assertActor(actor);
  await core.close();
});

test("rejects empty principals passed to the trusted host bridge", async () => {
  const core = await SocialCore.create({ app: { id: "host-auth-invalid" } });
  throws(
    () => core.issueActor({ userId: " " }),
    (error: unknown) => error instanceof SocialCoreError && error.code === "AUTHENTICATION_FAILED",
  );
  await core.close();
});

test("normalizes whitespace around verified user identifiers", async () => {
  const core = await SocialCore.create({ app: { id: "normalized-user" } });
  const actor = core.issueActor({ userId: "  user-7  " });
  equal(actor.userId, "user-7");
  await core.close();
});
