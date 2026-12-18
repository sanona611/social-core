
import type { AppId, AppUserId } from "../identity/identity.types.js";

export interface NotificationRecord {
  readonly notificationId: string;
  readonly appId: AppId;
  readonly recipientId: AppUserId;
  readonly eventKey: string;
  readonly type: string;
  readonly title: string;
  readonly body: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
  readonly readAt: Date | null;
}

export interface NotificationPreference {
  readonly appId: AppId;
  readonly appUserId: AppUserId;
  readonly notificationType: string;
  readonly enabled: boolean;
  readonly updatedAt: Date;
}

export interface NotificationPage {
  readonly notifications: readonly NotificationRecord[];
  readonly nextCursor: string | null;
}

export interface ConversationReadState {
  readonly appUserId: AppUserId;
  readonly lastReadSequence: string;
}

export interface NotificationOutboxEvent {
  readonly eventId: string;
  readonly appId: AppId;
  readonly eventKey: string;
  readonly recipientId: AppUserId;
  readonly eventType: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
  readonly attempts: number;
  /** Fencing token for this specific claim; required to acknowledge or retry. */
  readonly leaseToken: string;
}

export interface NotificationDeadLetter {
  readonly eventId: string;
  readonly appId: AppId;
  readonly eventKey: string;
  readonly recipientId: AppUserId;
  readonly eventType: string;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly createdAt: Date;
  readonly deadLetteredAt: Date;
}

export interface NotificationDeadLetterPage {
  readonly events: readonly NotificationDeadLetter[];
  readonly nextCursor: string | null;
}

export interface NotificationPort {
  listNotifications(input: { appId: AppId; userId: AppUserId; before: string | null; limit: number }): Promise<NotificationPage>;
  unreadNotificationCount(input: { appId: AppId; userId: AppUserId }): Promise<number>;
  markNotificationRead(input: { appId: AppId; userId: AppUserId; notificationId: string; now: Date }): Promise<boolean>;
  setNotificationPreference(input: { appId: AppId; userId: AppUserId; notificationType: string; enabled: boolean; now: Date }): Promise<NotificationPreference>;
  listNotificationPreferences(input: { appId: AppId; userId: AppUserId }): Promise<readonly NotificationPreference[]>;
  markConversationRead(input: { appId: AppId; conversationId: string; userId: AppUserId }): Promise<string>;
  getConversationReadState(input: { appId: AppId; conversationId: string; userId: AppUserId }): Promise<readonly ConversationReadState[]>;
  claimNotificationOutbox(input: { now: Date; lockUntil: Date; limit: number }): Promise<readonly NotificationOutboxEvent[]>;
  /** Extend an active lease before delivery; expired leases cannot be revived. */
  renewNotificationOutboxLease?(input: { eventId: string; leaseToken: string; now: Date; lockUntil: Date }): Promise<boolean>;
  completeNotificationOutbox(input: { eventId: string; leaseToken: string; now: Date }): Promise<boolean>;
  failNotificationOutbox(input: { eventId: string; leaseToken: string; now: Date; availableAt: Date; error: string; deadLetter: boolean }): Promise<boolean>;
}

export class InvalidNotificationInputError extends Error {
  readonly code = "INVALID_NOTIFICATION_INPUT";
  constructor(message: string) { super(message); this.name = "InvalidNotificationInputError"; }
}
export class NotificationNotFoundError extends Error {
  readonly code = "NOTIFICATION_NOT_FOUND";
  constructor(message = "Notification or conversation was not found.") { super(message); this.name = "NotificationNotFoundError"; }
}


export interface NotificationOutboxStats {
  readonly pending: number;
  readonly ready: number;
  readonly scheduled: number;
  readonly leased: number;
  readonly dispatched: number;
  readonly deadLettered: number;
  readonly oldestPendingAt: Date | null;
}
