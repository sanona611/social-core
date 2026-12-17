import assert from "node:assert/strict";
import test from "node:test";
import { createSingleFlight } from "./single-flight.js";

test("concurrent operations for the same key share one promise and result", async () => {
  let calls = 0;
  let release!: (value: string) => void;
  const authenticate = createSingleFlight(async (userId: number) => {
    calls += 1;
    assert.equal(userId, 42);
    return new Promise<string>((resolve) => { release = resolve; });
  });

  const first = authenticate(42);
  const second = authenticate(42);
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(calls, 1);
  release("access-token");

  assert.deepEqual(await Promise.all([first, second]), ["access-token", "access-token"]);
});

test("different keys run independently", async () => {
  const calls: number[] = [];
  const authenticate = createSingleFlight(async (userId: number) => {
    calls.push(userId);
    return String(userId);
  });

  assert.deepEqual(await Promise.all([authenticate(1), authenticate(2)]), ["1", "2"]);
  assert.deepEqual(calls.sort(), [1, 2]);
});

test("a rejected operation is removed so a later attempt can retry", async () => {
  let calls = 0;
  const authenticate = createSingleFlight(async () => {
    calls += 1;
    if (calls === 1) throw new Error("temporary failure");
    return "recovered";
  });

  await assert.rejects(authenticate("user"), /temporary failure/);
  assert.equal(await authenticate("user"), "recovered");
  assert.equal(calls, 2);
});
