import assert from "node:assert/strict";
import test from "node:test";
import { AdminMonitoringApi } from "../src/admin/admin-monitoring.api.js";
import type { AppId } from "../src/identity/identity.types.js";

test("admin users endpoint forwards validated pagination to the service", async () => {
  let received: Record<string, unknown> | undefined;
  const monitoring = {
    async listUsers(input: Record<string, unknown>) {
      received = input;
      return { items: [], limit: input.limit, offset: input.offset };
    },
  };
  const audit = { async record() {} };
  const api = new AdminMonitoringApi(
    monitoring as never,
    audit as never,
    async () => ({ id: "operator-1", appIds: ["app-1" as AppId] }),
  );
  const response = await api.handle({
    method: "GET",
    path: "/admin/apps/app-1/users",
    query: { limit: "25", offset: "50" },
    correlationId: "test-correlation",
    hostRequest: {},
  });
  assert.equal(response.status, 200);
  assert.equal(received?.limit, 25);
  assert.equal(received?.offset, 50);
});

test("admin users endpoint rejects invalid pagination before querying", async () => {
  let queried = false;
  const monitoring = { async listUsers() { queried = true; return { items: [], limit: 50, offset: 0 }; } };
  const api = new AdminMonitoringApi(
    monitoring as never,
    { async record() {} } as never,
    async () => ({ id: "operator-1", appIds: ["app-1" as AppId] }),
  );
  const response = await api.handle({
    method: "GET",
    path: "/admin/apps/app-1/users",
    query: { limit: "1000", offset: "0" },
    correlationId: "test-correlation",
    hostRequest: {},
  });
  assert.equal(response.status, 400);
  assert.equal(queried, false);
});

test("admin users endpoint enforces the authenticated app scope", async () => {
  let queried = false;
  const monitoring = { async listUsers() { queried = true; return { items: [], limit: 50, offset: 0 }; } };
  const api = new AdminMonitoringApi(
    monitoring as never,
    { async record() {} } as never,
    async () => ({ id: "operator-1", appIds: ["another-app" as AppId] }),
  );
  const response = await api.handle({
    method: "GET",
    path: "/admin/apps/app-1/users",
    query: {},
    correlationId: "test-correlation",
    hostRequest: {},
  });
  assert.equal(response.status, 403);
  assert.equal(queried, false);
});
