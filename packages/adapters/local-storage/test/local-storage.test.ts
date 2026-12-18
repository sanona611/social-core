import { test } from "node:test";
import { equal, rejects } from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalStorageAdapter } from "../src/index.js";

test("isolates object keys by app and rejects path traversal", async () => {
  const root = await mkdtemp(join(tmpdir(), "social-core-storage-"));
  const storage = new LocalStorageAdapter({ rootDirectory: root });
  try {
    await storage.put({ appId: "app-a", key: "asset-1", contentType: "image/webp", body: new Uint8Array([1, 2, 3]) });
    equal((await storage.get({ appId: "app-a", key: "asset-1" }))?.byteLength, 3);
    equal(await storage.get({ appId: "app-b", key: "asset-1" }), null);
    await rejects(storage.get({ appId: "../outside", key: "asset-1" }), /Invalid storage appId/);
    await rejects(storage.delete({ appId: "app-a", key: "../outside" }), /Invalid storage key/);
    await storage.delete({ appId: "app-a", key: "asset-1" });
    equal(await storage.get({ appId: "app-a", key: "asset-1" }), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
