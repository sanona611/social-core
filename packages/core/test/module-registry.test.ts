import { test } from "node:test";
import { deepEqual, equal, rejects, throws } from "node:assert/strict";
import { ModuleRegistry, SocialCore, SocialCoreError } from "../src/index.js";

test("initializes dependencies before dependent modules", async () => {
  const calls: string[] = [];
  const core = await SocialCore.create({
    app: { id: "test-app" },
    modules: [
      { name: "messaging", dependencies: ["profiles"], register: () => { calls.push("messaging"); return {}; } },
      { name: "profiles", register: () => { calls.push("profiles"); return { ready: true }; } },
    ],
  });

  deepEqual(calls, ["profiles", "messaging"]);
  equal(core.state, "ready");
  assert.deepEqual(core.modules.initializedModules, ["profiles", "messaging"]);
  await core.close();
  assert.equal(core.state, "closed");
});

test("rejects duplicate module names", () => {
  const registry = new ModuleRegistry();
  registry.register({ name: "profiles", register: () => ({}) });
  throws(
    () => registry.register({ name: "profiles", register: () => ({}) }),
    (error: unknown) => error instanceof SocialCoreError && error.code === "DUPLICATE_MODULE",
  );
});

test("rejects missing dependencies", async () => {
  await rejects(
    SocialCore.create({
      app: { id: "test-app" },
      modules: [{ name: "messaging", dependencies: ["friendships"], register: () => ({}) }],
    }),
    (error: unknown) => error instanceof SocialCoreError && error.code === "MISSING_MODULE_DEPENDENCY",
  );
});

test("detects dependency cycles", async () => {
  await assert.rejects(
    SocialCore.create({
      app: { id: "test-app" },
      modules: [
        { name: "a", dependencies: ["b"], register: () => ({}) },
        { name: "b", dependencies: ["a"], register: () => ({}) },
      ],
    }),
    (error: unknown) => error instanceof SocialCoreError && error.code === "MODULE_DEPENDENCY_CYCLE",
  );
});

test("disposes initialized modules in reverse order", async () => {
  const calls: string[] = [];
  const core = await SocialCore.create({
    app: { id: "test-app" },
    modules: [
      { name: "base", register: () => "base", dispose: () => { calls.push("base"); } },
      { name: "feature", dependencies: ["base"], register: () => "feature", dispose: () => { calls.push("feature"); } },
    ],
  });
  await core.close();
  assert.deepEqual(calls, ["feature", "base"]);
});

test("rolls back already initialized modules when a later module fails", async () => {
  const calls: string[] = [];
  await assert.rejects(
    SocialCore.create({
      app: { id: "test-app" },
      modules: [
        { name: "first", register: () => "ok", dispose: () => { calls.push("disposed"); } },
        { name: "second", register: () => { throw new Error("boom"); } },
      ],
    }),
    (error: unknown) => error instanceof SocialCoreError && error.code === "MODULE_INITIALIZATION_FAILED",
  );
  assert.deepEqual(calls, ["disposed"]);
});

test("requires a non-empty app id", async () => {
  await assert.rejects(
    SocialCore.create({ app: { id: " " } }),
    (error: unknown) => error instanceof SocialCoreError && error.code === "INVALID_CONFIGURATION",
  );
});
