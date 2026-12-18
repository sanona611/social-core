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
    // Untrusted tenant identifiers are hashed into opaque namespaces, not used as filesystem paths.
    equal(await storage.get({ appId: "../outside", key: "asset-1" }), null);
    await storage.put({ appId: "../outside", key: "isolated-asset", contentType: "image/webp", body: new Uint8Array([9]) });
    equal((await storage.get({ appId: "../outside", key: "isolated-asset" }))?.byteLength, 1);
    await rejects(storage.delete({ appId: "app-a", key: "../outside" }), /Invalid storage key/);
    await storage.delete({ appId: "app-a", key: "asset-1" });
    equal(await storage.get({ appId: "app-a", key: "asset-1" }), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
