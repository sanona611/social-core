import test from "node:test";
import assert from "node:assert/strict";
import { mapMiniAppRequestError, parseMiniAppMessageInput } from "../src/mini-app-validation.js";

const recipientId = "123e4567-e89b-42d3-a456-426614174000";

test("accepts a valid message and trims its body", () => {
  assert.deepEqual(parseMiniAppMessageInput({
    recipientId, body: "  hello  ", clientMessageId: "client-message-0001",
  }), {
    recipientId, body: "hello", clientMessageId: "client-message-0001",
  });
});

test("allows omitted idempotency key so the server can generate one", () => {
  assert.deepEqual(parseMiniAppMessageInput({ recipientId, body: "hello" }), { recipientId, body: "hello" });
});

test("rejects malformed recipient IDs and non-object payloads", () => {
  assert.equal(parseMiniAppMessageInput({ recipientId: "not-an-id", body: "hello" }), null);
  assert.equal(parseMiniAppMessageInput(null), null);
  assert.equal(parseMiniAppMessageInput([]), null);
});

test("rejects empty and oversized message bodies", () => {
  assert.equal(parseMiniAppMessageInput({ recipientId, body: "   " }), null);
  assert.equal(parseMiniAppMessageInput({ recipientId, body: "x".repeat(4001) }), null);
});

test("rejects malformed supplied idempotency keys instead of replacing them", () => {
  assert.equal(parseMiniAppMessageInput({ recipientId, body: "hello", clientMessageId: "bad" }), null);
  assert.equal(parseMiniAppMessageInput({ recipientId, body: "hello", clientMessageId: 123 }), null);
});

test("maps malformed JSON, oversized bodies, and internal failures to distinct statuses", () => {
  assert.deepEqual(mapMiniAppRequestError(new SyntaxError("invalid JSON")), { status: 400, error: "INVALID_JSON" });
  assert.deepEqual(mapMiniAppRequestError(new Error("BODY_TOO_LARGE")), { status: 413, error: "BODY_TOO_LARGE" });
  assert.deepEqual(mapMiniAppRequestError(new Error("database unavailable")), { status: 500, error: "INTERNAL_ERROR" });
});
