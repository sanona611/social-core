import type { AppId, AppUserId } from "../identity/identity.types.js";

export interface AppRole {
  readonly appId: AppId;
  readonly roleId: string;
  readonly name: string;
  readonly permissions: readonly string[];
  readonly createdAt: Date;
}

export interface RoleAssignment {
  readonly appId: AppId;
  readonly appUserId: AppUserId;
  readonly roleId: string;
  readonly assignedAt: Date;
  readonly assignedBy: string;
}

export interface AuthorizationPort {
  defineRoleAtomically(input: {
    readonly appId: AppId;
    readonly roleId: string;
    readonly name: string;
    readonly permissions: readonly string[];
    readonly createdAt: Date;
  }): Promise<AppRole>;
  assignRoleAtomically(input: RoleAssignment): Promise<void>;
  revokeRoleAtomically(input: {
    readonly appId: AppId;
    readonly appUserId: AppUserId;
    readonly roleId: string;
  }): Promise<boolean>;
  hasPermission(input: {
    readonly appId: AppId;
    readonly appUserId: AppUserId;
    readonly permission: string;
  }): Promise<boolean>;
}

export class InvalidAuthorizationInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidAuthorizationInputError";
  }
}

export interface AuthorizationServiceOptions {
  readonly now?: () => Date;
}

const ROLE_ID = /^[a-z][a-z0-9._-]{1,127}$/;
const PERMISSION = /^[a-z][a-z0-9._:-]{1,159}$/;

export class AuthorizationService {
  private readonly now: () => Date;

  constructor(
    private readonly persistence: AuthorizationPort,
    options: AuthorizationServiceOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
  }

  async defineRole(input: {
    readonly appId: AppId;
    readonly roleId: string;
    readonly name: string;
    readonly permissions: readonly string[];
  }): Promise<AppRole> {
    if (!input.appId || !ROLE_ID.test(input.roleId) ||
        typeof input.name !== "string" || !input.name.trim() || input.name.length > 100 ||
        !Array.isArray(input.permissions) ||
        input.permissions.some((p) => typeof p !== "string" || !PERMISSION.test(p)) ||
        new Set(input.permissions).size !== input.permissions.length) {
      throw new InvalidAuthorizationInputError("Invalid role definition.");
    }
    return this.persistence.defineRoleAtomically({
      ...input,
      name: input.name.trim(),
      permissions: [...input.permissions],
      createdAt: this.now(),
    });
  }

  async assignRole(input: {
    readonly appId: AppId;
    readonly appUserId: AppUserId;
    readonly roleId: string;
    readonly assignedBy: string;
  }): Promise<void> {
    if (!input.appId || !input.appUserId || !ROLE_ID.test(input.roleId) ||
        typeof input.assignedBy !== "string" || !input.assignedBy.trim() ||
        input.assignedBy.length > 256) {
      throw new InvalidAuthorizationInputError("Invalid role assignment.");
    }
    await this.persistence.assignRoleAtomically({
      ...input,
      assignedBy: input.assignedBy.trim(),
      assignedAt: this.now(),
    });
  }

  async revokeRole(input: {
    readonly appId: AppId;
    readonly appUserId: AppUserId;
    readonly roleId: string;
  }): Promise<boolean> {
    if (!input.appId || !input.appUserId || !ROLE_ID.test(input.roleId)) {
      throw new InvalidAuthorizationInputError("Invalid role revocation.");
    }
    return this.persistence.revokeRoleAtomically(input);
  }

  async authorize(input: {
    readonly appId: AppId;
    readonly appUserId: AppUserId;
    readonly permission: string;
  }): Promise<boolean> {
    if (!input.appId || !input.appUserId ||
        typeof input.permission !== "string" || !PERMISSION.test(input.permission)) {
      return false;
    }
    return this.persistence.hasPermission(input);
  }
}
