import type { AppId, AppUserId } from "../identity/identity.types.js";

export type FriendshipStatus = "pending" | "accepted" | "rejected" | "cancelled" | "removed";

export interface FriendshipRecord {
  readonly requestId: string;
  readonly appId: AppId;
  readonly requesterId: AppUserId;
  readonly addresseeId: AppUserId;
  readonly status: FriendshipStatus;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface FriendshipPort {
  sendFriendRequest(input: { appId: AppId; requesterId: AppUserId; addresseeId: AppUserId; now: Date }): Promise<FriendshipRecord>;
  respondToFriendRequest(input: { appId: AppId; requestId: string; actorId: AppUserId; accept: boolean; now: Date }): Promise<FriendshipRecord>;
  cancelFriendRequest(input: { appId: AppId; requestId: string; actorId: AppUserId; now: Date }): Promise<boolean>;
  removeFriendship(input: { appId: AppId; userId: AppUserId; friendId: AppUserId; now: Date }): Promise<boolean>;
  blockUser(input: { appId: AppId; blockerId: AppUserId; blockedId: AppUserId; now: Date }): Promise<void>;
  unblockUser(input: { appId: AppId; blockerId: AppUserId; blockedId: AppUserId }): Promise<boolean>;
  listFriends(input: { appId: AppId; userId: AppUserId; limit: number; offset: number }): Promise<readonly AppUserId[]>;
  listFriendRequests(input: { appId: AppId; userId: AppUserId; direction: "incoming" | "outgoing"; limit: number; offset: number }): Promise<readonly FriendshipRecord[]>;
  isBlocked(input: { appId: AppId; blockerId: AppUserId; blockedId: AppUserId }): Promise<boolean>;
}

export class FriendshipConflictError extends Error {
  readonly code = "FRIENDSHIP_CONFLICT";
  constructor(message: string) { super(message); this.name = "FriendshipConflictError"; }
}
export class FriendshipNotFoundError extends Error {
  readonly code = "FRIENDSHIP_NOT_FOUND";
  constructor(message: string) { super(message); this.name = "FriendshipNotFoundError"; }
}
export class FriendshipPermissionError extends Error {
  readonly code = "FRIENDSHIP_PERMISSION_DENIED";
  constructor(message: string) { super(message); this.name = "FriendshipPermissionError"; }
}
export class InvalidFriendshipInputError extends Error {
  readonly code = "INVALID_FRIENDSHIP_INPUT";
  constructor(message: string) { super(message); this.name = "InvalidFriendshipInputError"; }
}
