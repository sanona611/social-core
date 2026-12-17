
import { randomUUID } from "node:crypto";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { NotificationPage, NotificationPort, NotificationPreference, ConversationReadState } from "./notifications.types.js";
import { InvalidNotificationInputError } from "./notifications.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";

export interface NotificationsServiceOptions {
  readonly now?: () => Date;
  readonly maxPageSize?: number;
  readonly capabilities: AppCapabilityChecker;
}

export class NotificationsService {
  private readonly now: () => Date;
  private readonly maxPageSize: number;
  private readonly capabilities: AppCapabilityChecker;

  constructor(private readonly port: NotificationPort, options: NotificationsServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.maxPageSize = options.maxPageSize ?? 100;
    if (!Number.isSafeInteger(this.maxPageSize) || this.maxPageSize < 1) {
      throw new TypeError("NotificationsService maxPageSize must be a positive safe integer.");
    }
    if (!options.capabilities) throw new TypeError("NotificationsService requires an AppCapabilityChecker.");
    this.capabilities = options.capabilities;
  }

  async list(input: { appId: AppId; userId: AppUserId; before?: string | null; limit?: number }): Promise<NotificationPage> {
    await this.capabilities.assertEnabled(input.appId, "notifications");
    this.validateIdentity(input.appId, input.userId);
    const limit = input.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > this.maxPageSize) throw new InvalidNotificationInputError("Invalid notification page size.");
    const before = input.before ?? null;
    // The persistence cursor is a PostgreSQL BIGINT. Bound its size before BigInt
    // parsing to prevent oversized attacker-controlled decimal strings.
    if (before !== null && (typeof before !== "string" || !/^\\d{1,19}$/.test(before) ||
        BigInt(before) < 1n || BigInt(before) > 9223372036854775807n)) {
      throw new InvalidNotificationInputError("Invalid notification cursor.");
    }

    return this.port.listNotifications({ appId: input.appId, userId: input.userId, before, limit });
  }

  async unreadCount(input: { appId: AppId; userId: AppUserId }): Promise<number> {
    await this.capabilities.assertEnabled(input.appId, "notifications");
    this.validateIdentity(input.appId, input.userId);
    return this.port.unreadNotificationCount(input);
  }

  async markRead(input: { appId: AppId; userId: AppUserId; notificationId: string }): Promise<boolean> {
    await this.capabilities.assertEnabled(input.appId, "notifications");
    this.validateIdentity(input.appId, input.userId);
    if (!input.notificationId?.trim()) throw new InvalidNotificationInputError("notificationId is required.");
    return this.port.markNotificationRead({ ...input, now: this.now() });
  }

  async setPreference(input: { appId: AppId; userId: AppUserId; notificationType: string; enabled: boolean }): Promise<NotificationPreference> {
    await this.capabilities.assertEnabled(input.appId, "notifications");
    this.validateIdentity(input.appId, input.userId);
    if (!/^[a-z][a-z0-9_.-]{1,63}$/.test(input.notificationType) || typeof input.enabled !== "boolean") {
      throw new InvalidNotificationInputError("Invalid notification preference.");
    }
    return this.port.setNotificationPreference({ ...input, now: this.now() });
  }

  async listPreferences(input: { appId: AppId; userId: AppUserId }): Promise<readonly NotificationPreference[]> {
    await this.capabilities.assertEnabled(input.appId, "notifications");
    this.validateIdentity(input.appId, input.userId);
    return this.port.listNotificationPreferences(input);
  }

  async markConversationRead(input: { appId: AppId; conversationId: string; userId: AppUserId }): Promise<string> {
    await this.capabilities.assertEnabled(input.appId, "notifications");
    this.validateIdentity(input.appId, input.userId);
    if (!input.conversationId?.trim()) throw new InvalidNotificationInputError("conversationId is required.");
    await this.capabilities.assertEnabled(input.appId, "notifications.readReceipts");
    return this.port.markConversationRead(input);
  }

  async conversationReadState(input: { appId: AppId; conversationId: string; userId: AppUserId }): Promise<readonly ConversationReadState[]> {
    await this.capabilities.assertEnabled(input.appId, "notifications");
    this.validateIdentity(input.appId, input.userId);
    if (!input.conversationId?.trim()) throw new InvalidNotificationInputError("conversationId is required.");
    await this.capabilities.assertEnabled(input.appId, "notifications.readReceipts");
    return this.port.getConversationReadState(input);
  }

  private validateIdentity(appId: AppId, userId: AppUserId): void {
    if (!appId || !userId) throw new InvalidNotificationInputError("appId and userId are required.");
  }
}

export function createNotificationEventId(): string { return randomUUID(); }
