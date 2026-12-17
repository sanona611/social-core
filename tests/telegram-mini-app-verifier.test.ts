import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { TelegramMiniAppVerifier } from "../src/authentication/telegram-mini-app-verifier.js";

const botToken = "123456:telegram-test-token";
const now = new Date("2026-12-15T12:00:00.000Z");
function signed(fields: Record<string, string>): string {
  const check = Object.entries(fields).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secret).update(check).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}
function fields(): Record<string, string> {
  return {
    auth_date: String(Math.floor(now.getTime() / 1000) - 30),
    query_id: "AAExampleQuery",
    user: JSON.stringify({ id: 987654321, first_name: "Test", username: "test_user" }),
  };
}

test("verifies Telegram initData and returns Telegram provider subject", () => {
  const result = new TelegramMiniAppVerifier({ botToken, now: () => now }).verify(signed(fields()));
  assert.equal(result.subject, "987654321");
  assert.equal(result.user.id, 987654321);
  assert.equal(result.queryId, "AAExampleQuery");
});
test("rejects tampered payloads and invalid signatures", () => {
  const verifier = new TelegramMiniAppVerifier({ botToken, now: () => now });
  assert.throws(() => verifier.verify(signed(fields()).replace("987654321", "987654322")));
  assert.throws(() => verifier.verify(signed(fields()).replace(/hash=[^&]+/, "hash=" + "0".repeat(64))));
});
test("rejects expired and future initData", () => {
  const verifier = new TelegramMiniAppVerifier({ botToken, now: () => now, maxAuthAgeSeconds: 120 });
  assert.throws(() => verifier.verify(signed({ ...fields(), auth_date: String(Math.floor(now.getTime() / 1000) - 300) })));
  assert.throws(() => verifier.verify(signed({ ...fields(), auth_date: String(Math.floor(now.getTime() / 1000) + 60) })));
});
test("rejects duplicate parameters and malformed user IDs", () => {
  const verifier = new TelegramMiniAppVerifier({ botToken, now: () => now });
  const raw = signed(fields());
  assert.throws(() => verifier.verify(raw + "&auth_date=" + fields().auth_date));
  assert.throws(() => verifier.verify(signed({ ...fields(), user: JSON.stringify({ id: 0 }) })));
});
test("validates configuration and input bounds", () => {
  assert.throws(() => new TelegramMiniAppVerifier({ botToken: "" }));
  assert.throws(() => new TelegramMiniAppVerifier({ botToken, maxAuthAgeSeconds: 0 }));
  assert.throws(() => new TelegramMiniAppVerifier({ botToken, now: () => now }).verify("x".repeat(16_385)));
});


test("verifyOnce rejects replayed Telegram initData", async () => {
  const verifier = new TelegramMiniAppVerifier({ botToken, now: () => now });
  const consumed = new Set<string>();
  const store = { async consumeOnce(input: { digest: string }): Promise<boolean> {
    if (consumed.has(input.digest)) return false;
    consumed.add(input.digest); return true;
  }};
  const raw = signed(fields());
  assert.equal((await verifier.verifyOnce(raw, store)).subject, "987654321");
  await assert.rejects(() => verifier.verifyOnce(raw, store), { name: "TelegramInitDataReplayError" });
});

test("verifyOnce permits only one concurrent submission", async () => {
  const verifier = new TelegramMiniAppVerifier({ botToken, now: () => now });
  const consumed = new Set<string>();
  const store = { async consumeOnce(input: { digest: string }): Promise<boolean> {
    if (consumed.has(input.digest)) return false;
    consumed.add(input.digest); return true;
  }};
  const results = await Promise.allSettled([
    verifier.verifyOnce(signed(fields()), store), verifier.verifyOnce(signed(fields()), store),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
});


test("verifyOnce captures one valid clock instant for verification and replay storage", async () => {
  let clockCalls = 0;
  let storedNow: Date | undefined;
  const verifier = new TelegramMiniAppVerifier({ botToken, now: () => {
    clockCalls += 1;
    return new Date(now);
  } });
  const store = { async consumeOnce(input: { digest: string; expiresAt: Date; now: Date }): Promise<boolean> {
    storedNow = input.now;
    assert.equal(input.expiresAt.getTime(), now.getTime() + 270_000);
    return true;
  } };
  await verifier.verifyOnce(signed(fields()), store);
  assert.equal(clockCalls, 1);
  assert.ok(storedNow instanceof Date);
  assert.notEqual(storedNow, now);
  assert.equal(storedNow.getTime(), now.getTime());
});

test("verifyOnce rejects an invalid clock before touching the replay store", async () => {
  let storeCalls = 0;
  const verifier = new TelegramMiniAppVerifier({ botToken, now: () => new Date(Number.NaN) });
  const store = { async consumeOnce(): Promise<boolean> {
    storeCalls += 1;
    return true;
  } };
  await assert.rejects(verifier.verifyOnce(signed(fields()), store), /clock returned an invalid date/);
  assert.equal(storeCalls, 0);
});

test("verifyOnce rejects an invalid replay store before verification", async () => {
  const verifier = new TelegramMiniAppVerifier({ botToken, now: () => now });
  await assert.rejects(verifier.verifyOnce(signed(fields()), {} as never), /replay verification input/);
});
