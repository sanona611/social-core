import test from "node:test";
import assert from "node:assert/strict";
import { AuthorizationService, InvalidAuthorizationInputError, type AuthorizationPort } from "../src/authorization/authorization.service.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const appId = "game-a" as AppId;
const userId = "user-a" as AppUserId;

function fakePort(): AuthorizationPort {
  const roles = new Map<string, Set<string>>();
  const assignments = new Set<string>();
  const key = (app: string, role: string) => app + ":" + role;
  return {
    async defineRoleAtomically(input) {
      roles.set(key(input.appId, input.roleId), new Set(input.permissions));
      return { appId: input.appId, roleId: input.roleId, name: input.name, permissions: input.permissions, createdAt: input.createdAt };
    },
    async assignRoleAtomically(input) {
      if (!roles.has(key(input.appId, input.roleId))) throw new Error("ROLE_NOT_FOUND");
      assignments.add([input.appId, input.appUserId, input.roleId].join(":"));
    },
    async revokeRoleAtomically(input) {
      return assignments.delete([input.appId, input.appUserId, input.roleId].join(":"));
    },
    async hasPermission(input) {
      for (const assignment of assignments) {
        const [app, user, role] = assignment.split(":");
        if (app === undefined || user === undefined || role === undefined) continue;
        if (app === input.appId && user === input.appUserId &&
            roles.get(key(app, role))?.has(input.permission)) return true;
      }
      return false;
    },
  };
}

test("authorization grants only explicitly assigned app-scoped permissions", async () => {
  const service = new AuthorizationService(fakePort(), { now: () => new Date("2026-01-01T00:00:00Z") });
  await service.defineRole({ appId, roleId: "moderator", name: "Moderator", permissions: ["users.suspend", "reports.review"] });
  await service.assignRole({ appId, appUserId: userId, roleId: "moderator", assignedBy: "system" });

  assert.equal(await service.authorize({ appId, appUserId: userId, permission: "reports.review" }), true);
  assert.equal(await service.authorize({ appId, appUserId: userId, permission: "users.delete" }), false);
  assert.equal(await service.authorize({ appId: "game-b" as AppId, appUserId: userId, permission: "reports.review" }), false);
  assert.equal(await service.revokeRole({ appId, appUserId: userId, roleId: "moderator" }), true);
  assert.equal(await service.authorize({ appId, appUserId: userId, permission: "reports.review" }), false);
});

test("authorization rejects malformed role and permission definitions", async () => {
  const service = new AuthorizationService(fakePort());
  await assert.rejects(
    service.defineRole({ appId, roleId: "Admin *", name: "Admin", permissions: ["users.delete"] }),
    InvalidAuthorizationInputError,
  );
  await assert.rejects(
    service.defineRole({ appId, roleId: "admin", name: "Admin", permissions: ["*"] }),
    InvalidAuthorizationInputError,
  );
  assert.equal(await service.authorize({ appId, appUserId: userId, permission: "*" }), false);
});
