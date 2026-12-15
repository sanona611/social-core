import type { AppId, AppUserId } from "../identity/identity.types.js";

/** A profile is owned by one app-local account; it is never global by default. */
export interface AppProfile {
  readonly appId: AppId;
  readonly appUserId: AppUserId;
  readonly username: string | null;
  readonly displayName: string;
  readonly bio: string | null;
  readonly avatarUrl: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface SaveProfileInput {
  readonly appId: AppId;
  readonly appUserId: AppUserId;
  readonly username?: string | null;
  readonly displayName: string;
  readonly bio?: string | null;
  readonly avatarUrl?: string | null;
}

export interface ProfileRepository {
  findByAccount(input: { readonly appId: AppId; readonly appUserId: AppUserId }): Promise<AppProfile | null>;
  findByUsername(input: { readonly appId: AppId; readonly username: string }): Promise<AppProfile | null>;
  saveAtomically(profile: AppProfile): Promise<AppProfile>;
}

export class InvalidProfileInputError extends Error {
  readonly code = "INVALID_PROFILE_INPUT";
  constructor(message: string) { super(message); this.name = "InvalidProfileInputError"; }
}

export class ProfileUsernameConflictError extends Error {
  readonly code = "PROFILE_USERNAME_CONFLICT";
  constructor() { super("This username is already in use in this application."); this.name = "ProfileUsernameConflictError"; }
}
