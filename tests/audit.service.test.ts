import assert from "node:assert/strict";
import test from "node:test";
import { AuditService } from "../src/audit/audit.service.js";
import { InvalidAuditEventError, type AppendAuditEventInput, type AuditEvent } from "../src/audit/audit.types.js";

const validInput: AppendAuditEventInput = {
  appId: "app-1",
  actor: { type: "admin", id: "operator-1" },
  action: "user.suspended",
  resourceType: "user",
  resourceId: "user-1",
  outcome: "success",
  correlationId: "request-1",
};

function createService(options: { now?: () => Date; id?: () => string } = {}) {
  const events: AuditEvent[] = [];
  const service = new AuditService(
    { appendAtomically: async event => { events.push(event); return event; } },
    { generate: options.id ?? (() => "audit-event-1") },
    options.now,
  );
  return { service, events };
}

test("audit service records a validated event with a defensive metadata copy", async () => {
  const metadata = { details: { count: 2 } };
  const { service, events } = createService({ now: () => new Date("2030-01-01T00:00:00.000Z") });
  await service.record({ ...validInput, metadata });
  assert.equal(events.length, 1);
  assert.equal(events[0]?.id, "audit-event-1");
  assert.equal(events[0]?.occurredAt.toISOString(), "2030-01-01T00:00:00.000Z");
  assert.notEqual(events[0]?.metadata, metadata);
  assert.notEqual(events[0]?.metadata.details, metadata.details);
});

test("audit service rejects malformed actors and outcomes before persistence", async () => {
  const { service, events } = createService();
  await assert.rejects(() => service.record({ ...validInput, actor: null as never }), InvalidAuditEventError);
  await assert.rejects(() => service.record({ ...validInput, actor: { type: "root", id: "x" } as never }), InvalidAuditEventError);
  await assert.rejects(() => service.record({ ...validInput, outcome: "unknown" as never }), InvalidAuditEventError);
  assert.equal(events.length, 0);
});

test("audit service rejects invalid optional fields and clock values before persistence", async () => {
  const { service, events } = createService();
  await assert.rejects(() => service.record({ ...validInput, resourceId: 42 as never }), InvalidAuditEventError);
  await assert.rejects(() => service.record({ ...validInput, reasonCode: {} as never }), InvalidAuditEventError);
  const invalidClock = createService({ now: () => new Date(Number.NaN) });
  await assert.rejects(() => invalidClock.service.record(validInput), InvalidAuditEventError);
  assert.equal(events.length, 0);
  assert.equal(invalidClock.events.length, 0);
});

test("audit service rejects invalid generated IDs before persistence", async () => {
  const { service, events } = createService({ id: () => "  " });
  await assert.rejects(() => service.record(validInput), InvalidAuditEventError);
  assert.equal(events.length, 0);
});

test("audit metadata safely preserves a literal __proto__ key without changing object prototypes", async () => {
  const metadata = JSON.parse('{"__proto__":{"polluted":true},"nested":{"constructor":"value"}}');
  const { service, events } = createService();
  await service.record({ ...validInput, metadata });
  const stored = events[0]?.metadata as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(stored), null);
  assert.equal((stored["__proto__"] as { polluted: boolean }).polluted, true);
  assert.equal(Object.getPrototypeOf(stored["__proto__"]), null);
  assert.equal(({} as { polluted?: boolean }).polluted, undefined);
});

test("audit metadata rejects sensitive keys across camelCase and separator variants", async () => {
  const { service, events } = createService();
  for (const key of ["accessToken", "refresh-token", "clientSecret", "authorization_header", "cookieValue", "proof"]) {
    const metadata = { [key]: "must-not-be-stored" };
    await assert.rejects(() => service.record({ ...validInput, metadata }), InvalidAuditEventError, key);
  }
  assert.equal(events.length, 0);
});

test("audit service rejects non-plain metadata objects", async () => {
  const { service, events } = createService();
  await assert.rejects(
    () => service.record({ ...validInput, metadata: new Date() as never }),
    /plain object/,
  );
  assert.equal(events.length, 0);
});


test("audit service validates dependencies and isolates injected clock Date", async () => {
  assert.throws(() => new AuditService({ appendAtomically: async event => event }, { generate: () => "audit-event-1" }, null as never), /clock must be a function/);
  assert.throws(() => new AuditService(null as never, { generate: () => "audit-event-1" }), /appendAtomically/);
  assert.throws(() => new AuditService({ appendAtomically: async event => event }, null as never), /generate/);
  const shared = new Date("2031-02-03T04:05:06.000Z");
  let persisted: AuditEvent | undefined;
  const service = new AuditService({ appendAtomically: async event => { persisted = event; event.occurredAt.setUTCFullYear(2040); return event; } }, { generate: () => "audit-event-1" }, () => shared);
  const result = await service.record(validInput);
  assert.equal(shared.toISOString(), "2031-02-03T04:05:06.000Z");
  assert.equal(persisted?.occurredAt.toISOString(), "2040-02-03T04:05:06.000Z");
  assert.equal(result.occurredAt.toISOString(), "2040-02-03T04:05:06.000Z");
});
