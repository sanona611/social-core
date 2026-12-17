import test from "node:test";
import assert from "node:assert/strict";
import { MessagingService, InvalidMessagingInputError } from "../src/messaging/index.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";
import type { ConversationRecord, MessageRecord, MessagingPort } from "../src/messaging/index.js";
import { allowAllCapabilities } from "./helpers/app-capabilities.js";

const appId = "messaging-app" as AppId;
const alice = "alice" as AppUserId;
const bob = "bob" as AppUserId;
const now = new Date("2026-01-01T00:00:00.000Z");

function fixture() {
  let cleared = false;
  const conversation: ConversationRecord = {
    conversationId: "conversation-1", appId, participantOneId: alice, participantTwoId: bob,
    createdAt: now, updatedAt: now,
  };
  const message: MessageRecord = {
    messageId: "message-1", messageSequence: "1", appId, conversationId: conversation.conversationId,
    senderId: alice, clientMessageId: "client-1", body: "hello", createdAt: now,
  };
  const port: MessagingPort = {
    async openConversation() { return conversation; },
    async sendMessage() { return message; },
    async listConversations() { return []; },
    async listMessages() { return { messages: [message], nextCursor: null }; },
    async clearHistory() { cleared = true; },
  };
  const service = new MessagingService(port, { now: () => now, idGenerator: () => "generated-id", capabilities: allowAllCapabilities });
  return { service, conversation, message, wasCleared: () => cleared };
}

test("messaging service opens a conversation and sends a message", async () => {
  const { service, conversation, message } = fixture();
  assert.equal((await service.openConversation({ appId, actorId: alice, otherUserId: bob })).conversationId, conversation.conversationId);
  assert.equal((await service.sendMessage({
    appId, senderId: alice, recipientId: bob, clientMessageId: "client-1", body: "hello",
  })).messageId, message.messageId);
});

test("messaging service validates message input and cursors", async () => {
  const { service } = fixture();
  await assert.rejects(service.sendMessage({
    appId, senderId: alice, recipientId: bob, clientMessageId: "key", body: "   ",
  }), InvalidMessagingInputError);
  await assert.rejects(service.listMessages({
    appId, conversationId: "conversation-1", actorId: alice, beforeSequence: "not-a-number",
  }), InvalidMessagingInputError);
  await assert.rejects(service.listMessages({
    appId, conversationId: "conversation-1", actorId: alice, beforeSequence: "99999999999999999999",
  }), InvalidMessagingInputError);
  await assert.rejects(service.listMessages({
    appId, conversationId: "conversation-1", actorId: alice, beforeSequence: "9223372036854775808",
  }), InvalidMessagingInputError);
  await assert.rejects(service.listMessages({
    appId, conversationId: "conversation-1", actorId: alice, beforeSequence: 1 as unknown as string,
  }), InvalidMessagingInputError);
  await assert.rejects(service.listMessages({
    appId, conversationId: 42 as unknown as string, actorId: alice,
  }), InvalidMessagingInputError);
});

test("conversation pagination rejects unsafe integer offsets", async () => {
  const { service } = fixture();
  await assert.rejects(
    service.listConversations({ appId, userId: alice, offset: Number.MAX_SAFE_INTEGER + 1 }),
    InvalidMessagingInputError,
  );
});

test("clearing history delegates a per-member clear operation", async () => {
  const { service, wasCleared } = fixture();
  await service.clearHistory({ appId, conversationId: "conversation-1", actorId: alice });
  assert.equal(wasCleared(), true);
});

test("messaging service rejects invalid configured limits", () => {
  const { service } = fixture();
  assert.throws(() => new MessagingService({} as MessagingPort, {
    capabilities: allowAllCapabilities, maxPageSize: 0,
  }), TypeError);
  assert.throws(() => new MessagingService({} as MessagingPort, {
    capabilities: allowAllCapabilities, maxMessageLength: Number.POSITIVE_INFINITY,
  }), TypeError);
  assert.ok(service);
});
