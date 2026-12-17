import assert from "node:assert/strict";
import test from "node:test";
import { AuditChainVerificationService } from "../src/audit/audit-verification.service.js";
import type { AuditChainVerification } from "../src/audit/audit-verification.types.js";

const validResult: AuditChainVerification = {
  appId: "app-1",
  valid: true,
  checkedEvents: 2,
  firstInvalidSequence: null,
  failure: null,
  expectedHeadSequence: "2",
  actualHeadSequence: "2",
};

test("audit chain verification validates input before calling persistence", async () => {
  const calls: string[] = [];
  const service = new AuditChainVerificationService({
    verifyChain: async (appId) => {
      calls.push(appId);
      return { ...validResult, appId };
    },
  });

  for (const input of [null, undefined, [], {}, { appId: "" }, { appId: "  " },
    { appId: "x".repeat(129) }, { appId: 42 }]) {
    await assert.rejects(
      () => service.verify(input as never),
      { name: "TypeError", message: "A valid appId is required." },
    );
  }
  assert.deepEqual(calls, []);

  assert.deepEqual(await service.verify({ appId: "app-1" }), validResult);
  assert.deepEqual(calls, ["app-1"]);
});
