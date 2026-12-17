import { randomUUID } from "node:crypto";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { ConversationListItem, ConversationRecord, MessagePage, MessageRecord, MessagingPort } from "./messaging.types.js";
import { InvalidMessagingInputError } from "./messaging.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";

export interface MessagingServiceOptions {
  readonly now?: () => Date;
  readonly idGenerator?: () => string;
  readonly maxPageSize?: number;
  readonly maxMessageLength?: number;
  readonly capabilities: AppCapabilityChecker;
}

export class MessagingService {
  private readonly now: () => Date;
  private readonly idGenerator: () => string;
  private readonly maxPageSize: number;
  private readonly maxMessageLength: number;
  private readonly capabilities: AppCapabilityChecker;

  constructor(private readonly port: MessagingPort, options: MessagingServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.idGenerator = options.idGenerator ?? randomUUID;
    this.maxPageSize = options.maxPageSize ?? 100;
    this.maxMessageLength = options.maxMessageLength ?? 10000;
    if (!Number.isSafeInteger(this.maxPageSize) || this.maxPageSize < 1 ||
        !Number.isSafeInteger(this.maxMessageLength) || this.maxMessageLength < 1) {
      throw new TypeError("MessagingService pagination and message limits must be positive safe integers.");
    }
    if (!options.capabilities) throw new TypeError("MessagingService requires an AppCapabilityChecker.");
    this.capabilities = options.capabilities;
  }

  async openConversation(input: { appId: AppId; actorId: AppUserId; otherUserId: AppUserId }): Promise<ConversationRecord> {
    await this.capabilities.assertEnabled(input.appId, "messaging");
    this.validatePair(input.appId, input.actorId, input.otherUserId);
    return this.port.openConversation({
      appId: input.appId, participantOneId: input.actorId, participantTwoId: input.otherUserId,
      conversationId: this.idGenerator(), now: this.now(),
    });
  }

  async sendMessage(input: {
    appId: AppId; senderId: AppUserId; recipientId: AppUserId; clientMessageId: string; body: string;
  }): Promise<MessageRecord> {
    await this.capabilities.assertEnabled(input.appId, "messaging");
    this.validatePair(input.appId, input.senderId, input.recipientId);
    if (typeof input.clientMessageId !== "string" || !input.clientMessageId.trim() || input.clientMessageId.length > 128) {
      throw new InvalidMessagingInputError("clientMessageId must contain 1 to 128 characters.");
    }
    if (typeof input.body !== "string" || !input.body.trim() || input.body.length > this.maxMessageLength) {
      throw new InvalidMessagingInputError("Message body is empty or exceeds the configured length.");
    }
    return this.port.sendMessage({
      appId: input.appId, senderId: input.senderId, recipientId: input.recipientId,
      messageId: this.idGenerator(), clientMessageId: input.clientMessageId,
      body: input.body, now: this.now(),
    });
  }

  async listConversations(input: { appId: AppId; userId: AppUserId; limit?: number; offset?: number }): Promise<readonly ConversationListItem[]> {
    await this.capabilities.assertEnabled(input.appId, "messaging");
    if (!input.appId || !input.userId) throw new InvalidMessagingInputError("appId and userId are required.");
    const limit = input.limit ?? 50;
    const offset = input.offset ?? 0;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > this.maxPageSize || !Number.isSafeInteger(offset) || offset < 0) {
      throw new InvalidMessagingInputError("Invalid conversation pagination input.");
    }
    return this.port.listConversations({ appId: input.appId, userId: input.userId, limit, offset });
  }

  async listMessages(input: {
    appId: AppId; conversationId: string; actorId: AppUserId; beforeSequence?: string | null; limit?: number;
  }): Promise<MessagePage> {
    await this.capabilities.assertEnabled(input.appId, "messaging");
    if (typeof input.appId !== "string" || !input.appId ||
        typeof input.conversationId !== "string" || !input.conversationId.trim() ||
        typeof input.actorId !== "string" || !input.actorId) {
      throw new InvalidMessagingInputError("appId, conversationId, and actorId are required.");
    }
    const limit = input.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > this.maxPageSize) throw new InvalidMessagingInputError("Invalid message page size.");
    const cursor = input.beforeSequence ?? null;
    // PostgreSQL BIGINT cursors are at most 19 decimal digits. Bound input before
    // BigInt parsing so attacker-controlled cursors cannot trigger huge allocations.
    if (cursor !== null && (typeof cursor !== "string" || !/^\d{1,19}$/.test(cursor) || BigInt(cursor) < 1n || BigInt(cursor) > 9223372036854775807n)) {
      throw new InvalidMessagingInputError("Invalid message cursor.");
    }
    return this.port.listMessages({ appId: input.appId, conversationId: input.conversationId, actorId: input.actorId, beforeSequence: cursor, limit });
  }

  async clearHistory(input: { appId: AppId; conversationId: string; actorId: AppUserId }): Promise<void> {
    await this.capabilities.assertEnabled(input.appId, "messaging");
    if (!input.appId || !input.conversationId?.trim() || !input.actorId) throw new InvalidMessagingInputError("appId, conversationId, and actorId are required.");
    return this.port.clearHistory(input);
  }

  private validatePair(appId: AppId, first: AppUserId, second: AppUserId): void {
    if (!appId || !first || !second || first === second) throw new InvalidMessagingInputError("A valid app and two distinct account IDs are required.");
  }
}
