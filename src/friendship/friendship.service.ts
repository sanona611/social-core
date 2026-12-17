import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { FriendshipPort, FriendshipRecord } from "./friendship.types.js";
import { InvalidFriendshipInputError } from "./friendship.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";

export interface FriendshipServiceOptions { readonly now?: () => Date; readonly maxPageSize?: number; readonly capabilities: AppCapabilityChecker; }

export class FriendshipService {
  private readonly now: () => Date;
  private readonly maxPageSize: number;
  private readonly capabilities: AppCapabilityChecker;
  constructor(private readonly port: FriendshipPort, options: FriendshipServiceOptions) {
    this.now = options.now ?? (() => new Date());
    if (typeof this.now !== "function") throw new TypeError("FriendshipService clock must be a function.");
    this.maxPageSize = options.maxPageSize ?? 100;
    if (!Number.isSafeInteger(this.maxPageSize) || this.maxPageSize < 1) throw new TypeError("FriendshipService maxPageSize must be a positive safe integer.");
    if (!options.capabilities) throw new TypeError("FriendshipService requires an AppCapabilityChecker.");
    this.capabilities = options.capabilities;
  }

  private currentTime(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new InvalidFriendshipInputError("FriendshipService clock must return a valid Date.");
    }
    return new Date(value.getTime());
  }

  async sendRequest(input: { appId: AppId; requesterId: AppUserId; addresseeId: AppUserId }): Promise<FriendshipRecord> {
    await this.capabilities.assertEnabled(input.appId, "friendships");
    this.validatePair(input.appId,input.requesterId,input.addresseeId);
    return this.port.sendFriendRequest({...input,now:this.currentTime()});
  }
  async acceptRequest(input: { appId: AppId; requestId: string; actorId: AppUserId }): Promise<FriendshipRecord> {
    await this.capabilities.assertEnabled(input.appId, "friendships");
    this.validateRequest(input.appId,input.requestId,input.actorId);
    return this.port.respondToFriendRequest({...input,accept:true,now:this.currentTime()});
  }
  async rejectRequest(input: { appId: AppId; requestId: string; actorId: AppUserId }): Promise<FriendshipRecord> {
    await this.capabilities.assertEnabled(input.appId, "friendships");
    this.validateRequest(input.appId,input.requestId,input.actorId);
    return this.port.respondToFriendRequest({...input,accept:false,now:this.currentTime()});
  }
  async cancelRequest(input: { appId: AppId; requestId: string; actorId: AppUserId }): Promise<boolean> {
    await this.capabilities.assertEnabled(input.appId, "friendships");
    this.validateRequest(input.appId,input.requestId,input.actorId);
    return this.port.cancelFriendRequest({...input,now:this.currentTime()});
  }
  async removeFriend(input: { appId: AppId; userId: AppUserId; friendId: AppUserId }): Promise<boolean> {
    await this.capabilities.assertEnabled(input.appId, "friendships");
    this.validatePair(input.appId,input.userId,input.friendId);
    return this.port.removeFriendship({...input,now:this.currentTime()});
  }
  async block(input: { appId: AppId; blockerId: AppUserId; blockedId: AppUserId }): Promise<void> {
    await this.capabilities.assertEnabled(input.appId, "friendships");
    this.validatePair(input.appId,input.blockerId,input.blockedId);
    return this.port.blockUser({...input,now:this.currentTime()});
  }
  async unblock(input: { appId: AppId; blockerId: AppUserId; blockedId: AppUserId }): Promise<boolean> {
    await this.capabilities.assertEnabled(input.appId, "friendships");
    this.validatePair(input.appId,input.blockerId,input.blockedId);
    return this.port.unblockUser(input);
  }
  async listFriends(input: { appId: AppId; userId: AppUserId; limit?: number; offset?: number }): Promise<readonly AppUserId[]> {
    await this.capabilities.assertEnabled(input.appId, "friendships");
    this.validatePage(input.appId,input.userId,input.limit,input.offset);
    return this.port.listFriends({...input,limit:input.limit ?? 50,offset:input.offset ?? 0});
  }
  async listRequests(input: { appId: AppId; userId: AppUserId; direction: "incoming" | "outgoing"; limit?: number; offset?: number }): Promise<readonly FriendshipRecord[]> {
    await this.capabilities.assertEnabled(input.appId, "friendships");
    this.validatePage(input.appId,input.userId,input.limit,input.offset);
    if (input.direction !== "incoming" && input.direction !== "outgoing") throw new InvalidFriendshipInputError("Invalid request direction.");
    return this.port.listFriendRequests({...input,limit:input.limit ?? 50,offset:input.offset ?? 0});
  }
  async isBlocked(input: { appId: AppId; blockerId: AppUserId; blockedId: AppUserId }): Promise<boolean> {
    await this.capabilities.assertEnabled(input.appId, "friendships");
    this.validatePair(input.appId,input.blockerId,input.blockedId);
    return this.port.isBlocked(input);
  }
  private validatePair(appId: AppId, first: AppUserId, second: AppUserId): void {
    if (!appId || !first || !second || first === second) throw new InvalidFriendshipInputError("A valid app and two distinct account IDs are required.");
  }
  private validateRequest(appId: AppId, requestId: string, actorId: AppUserId): void {
    if (!appId || typeof requestId !== "string" || !requestId.trim() || !actorId) throw new InvalidFriendshipInputError("appId, requestId, and actorId are required.");
  }
  private validatePage(appId: AppId, userId: AppUserId, limit?: number, offset?: number): void {
    if (!appId || !userId || (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > this.maxPageSize)) ||
        (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0))) throw new InvalidFriendshipInputError("Invalid pagination input.");
  }
}
