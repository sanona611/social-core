import type { AppId, AppUserId } from "../identity/identity.types.js";

export interface ConversationRecord {
  readonly conversationId: string;
  readonly appId: AppId;
  readonly participantOneId: AppUserId;
  readonly participantTwoId: AppUserId;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MessageRecord {
  readonly messageId: string;
  readonly messageSequence: string;
  readonly appId: AppId;
  readonly conversationId: string;
  readonly senderId: AppUserId;
  readonly clientMessageId: string;
  readonly body: string;
  readonly createdAt: Date;
}

export interface ConversationListItem {
  readonly conversationId: string;
  readonly appId: AppId;
  readonly otherUserId: AppUserId;
  readonly updatedAt: Date;
  readonly lastMessage: MessageRecord | null;
}

export interface MessagePage {
  readonly messages: readonly MessageRecord[];
  readonly nextCursor: string | null;
}

export interface MessagingPort {
  openConversation(input: {
    appId: AppId; participantOneId: AppUserId; participantTwoId: AppUserId;
    conversationId: string; now: Date;
  }): Promise<ConversationRecord>;
  sendMessage(input: {
    appId: AppId; senderId: AppUserId; recipientId: AppUserId;
    messageId: string; clientMessageId: string; body: string; now: Date;
  }): Promise<MessageRecord>;
  listConversations(input: { appId: AppId; userId: AppUserId; limit: number; offset: number }): Promise<readonly ConversationListItem[]>;
  listMessages(input: {
    appId: AppId; conversationId: string; actorId: AppUserId;
    beforeSequence: string | null; limit: number;
  }): Promise<MessagePage>;
  clearHistory(input: {
    appId: AppId; conversationId: string; actorId: AppUserId;
  }): Promise<void>;
}

export class MessagingPermissionError extends Error {
  readonly code = "MESSAGING_PERMISSION_DENIED";
  constructor(message = "Messaging is not permitted for this account pair.") { super(message); this.name = "MessagingPermissionError"; }
}
export class MessagingNotFoundError extends Error {
  readonly code = "MESSAGING_NOT_FOUND";
  constructor(message = "Conversation was not found.") { super(message); this.name = "MessagingNotFoundError"; }
}
export class MessagingConflictError extends Error {
  readonly code = "MESSAGING_CONFLICT";
  constructor(message: string) { super(message); this.name = "MessagingConflictError"; }
}
export class InvalidMessagingInputError extends Error {
  readonly code = "INVALID_MESSAGING_INPUT";
  constructor(message: string) { super(message); this.name = "InvalidMessagingInputError"; }
}
