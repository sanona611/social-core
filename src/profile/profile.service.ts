import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AppProfile, ProfileRepository, SaveProfileInput } from "./profile.types.js";
import { InvalidProfileInputError, ProfileUsernameConflictError } from "./profile.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";

const USERNAME_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{1,28}[a-z0-9])$/;
const RESERVED_USERNAMES = new Set(["admin", "administrator", "api", "root", "support", "system", "null", "undefined"]);

export interface ProfileServiceOptions { readonly now?: () => Date; readonly capabilities: AppCapabilityChecker; }

export class ProfileService {
  private readonly now: () => Date;
  private readonly capabilities: AppCapabilityChecker;
  constructor(private readonly repository: ProfileRepository, options: ProfileServiceOptions) {
    this.now = options.now ?? (() => new Date());
    if (!options.capabilities) throw new TypeError("ProfileService requires an AppCapabilityChecker.");
    this.capabilities = options.capabilities;
  }

  async get(input: { readonly appId: AppId; readonly appUserId: AppUserId }): Promise<AppProfile | null> {
    await this.capabilities.assertEnabled(input.appId, "profiles");
    if (!input.appId || !input.appUserId) throw new InvalidProfileInputError("appId and appUserId are required.");
    return this.repository.findByAccount(input);
  }

  async getByUsername(input: { readonly appId: AppId; readonly username: string }): Promise<AppProfile | null> {
    await this.capabilities.assertEnabled(input.appId, "profiles");
    if (!input.appId || typeof input.username !== "string") {
      throw new InvalidProfileInputError("appId and username are required.");
    }
    const username = input.username.trim().toLowerCase();
    if (!USERNAME_PATTERN.test(username)) throw new InvalidProfileInputError("Invalid username.");
    return this.repository.findByUsername({ appId: input.appId, username });
  }

  async save(input: SaveProfileInput): Promise<AppProfile> {
    await this.capabilities.assertEnabled(input.appId, "profiles");
    if (!input.appId || !input.appUserId || typeof input.displayName !== "string") {
      throw new InvalidProfileInputError("appId, appUserId, and displayName are required.");
    }
    if (input.username != null && typeof input.username !== "string") {
      throw new InvalidProfileInputError("username must be a string.");
    }
    if (input.bio != null && typeof input.bio !== "string") {
      throw new InvalidProfileInputError("bio must be a string.");
    }
    if (input.avatarUrl != null && typeof input.avatarUrl !== "string") {
      throw new InvalidProfileInputError("avatarUrl must be a string.");
    }
    const displayName = input.displayName.trim();
    const bio = input.bio == null ? null : input.bio.trim();
    const username = input.username == null || input.username.trim() === ""
      ? null : input.username.trim().toLowerCase();
    const avatarUrl = input.avatarUrl == null || input.avatarUrl.trim() === "" ? null : input.avatarUrl.trim();

    if (displayName.length < 1 || displayName.length > 80) {
      throw new InvalidProfileInputError("displayName must contain 1-80 characters.");
    }
    if (bio !== null && bio.length > 500) throw new InvalidProfileInputError("bio cannot exceed 500 characters.");
    if (username !== null && (!USERNAME_PATTERN.test(username) || RESERVED_USERNAMES.has(username))) {
      throw new InvalidProfileInputError("username must be 3-30 lowercase letters, numbers, dots, underscores, or hyphens and cannot be reserved.");
    }
    if (avatarUrl !== null) {
      let parsed: URL;
      try { parsed = new URL(avatarUrl); } catch { throw new InvalidProfileInputError("avatarUrl must be a valid HTTPS URL."); }
      if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
        throw new InvalidProfileInputError("avatarUrl must be a credential-free HTTPS URL.");
      }
    }

    const existing = await this.repository.findByAccount({ appId: input.appId, appUserId: input.appUserId });
    if (username !== null) {
      const owner = await this.repository.findByUsername({ appId: input.appId, username });
      if (owner && owner.appUserId !== input.appUserId) throw new ProfileUsernameConflictError();
    }
    const timestamp = this.now();
    return this.repository.saveAtomically({
      appId: input.appId, appUserId: input.appUserId, username, displayName, bio, avatarUrl,
      createdAt: existing?.createdAt ?? timestamp, updatedAt: timestamp,
    });
  }
}
