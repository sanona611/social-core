import assert from "node:assert/strict";
import test from "node:test";
import { handleTelegramUpdateError } from "../src/telegram-update-error.js";

test("sends a generic error response without logging internal details", async () => {
  const replies: string[] = [];
  const logs: string[] = [];
  await handleTelegramUpdateError({ reply: async (message) => { replies.push(message); } }, (message) => logs.push(message));
  assert.equal(replies.length, 1);
  assert.match(replies[0]!, /خطایی رخ داد/);
  assert.deepEqual(logs, ["Telegram bot update failed."]);
  assert.equal(logs.some((message) => message.includes("database") || message.includes("token")), false);
});

test("does not propagate Telegram reply failures", async () => {
  const logs: string[] = [];
  await assert.doesNotReject(() => handleTelegramUpdateError({ reply: async () => { throw new Error("sensitive transport detail"); } }, (message) => logs.push(message)));
  assert.deepEqual(logs, ["Telegram bot update failed.", "Could not notify Telegram user about the failed update."]);
});
