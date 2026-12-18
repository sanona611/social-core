import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { StorageAdapter, StorageObject, StorageReadInput, StorageWriteInput } from "@social-core/core-foundation";

export interface LocalStorageOptions {
  readonly rootDirectory: string;
  readonly maxObjectBytes?: number;
}

function validatePart(value: string, label: string): void {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value) || value === "." || value === "..") {
    throw new TypeError(`Invalid storage ${label}.`);
  }
}

export class LocalStorageAdapter implements StorageAdapter {
  readonly #root: string;
  readonly #maxBytes: number;

  constructor(options: LocalStorageOptions) {
    if (!options.rootDirectory?.trim()) throw new TypeError("rootDirectory is required.");
    this.#root = resolve(options.rootDirectory);
    if (!isAbsolute(this.#root)) throw new TypeError("Storage root must resolve to an absolute path.");
    this.#maxBytes = options.maxObjectBytes ?? 10 * 1024 * 1024;
    if (!Number.isSafeInteger(this.#maxBytes) || this.#maxBytes <= 0) throw new TypeError("maxObjectBytes must be positive.");
  }

  #path(appId: string, key: string): string {
    if (typeof appId !== "string" || appId.trim().length === 0 || appId.length > 512) {
      throw new TypeError("Invalid storage appId.");
    }
    validatePart(key, "key");
    const tenantDirectory = createHash("sha256").update(appId).digest("hex");
    const target = resolve(this.#root, tenantDirectory, key);
    const rel = relative(this.#root, target);
    if (!rel || rel.startsWith(".." + sep) || rel === ".." || isAbsolute(rel)) throw new TypeError("Invalid storage path.");
    return target;
  }

  async put(input: StorageWriteInput): Promise<StorageObject> {
    const target = this.#path(input.appId, input.key);
    if (!(input.body instanceof Uint8Array) || input.body.byteLength === 0 || input.body.byteLength > this.#maxBytes) {
      throw new RangeError("Storage object size is invalid.");
    }
    await mkdir(dirname(target), { recursive: true });
    const temp = `${target}.${createHash("sha256").update(input.body).digest("hex").slice(0, 16)}.tmp`;
    try {
      await writeFile(temp, input.body, { flag: "wx", mode: 0o600 });
      await rename(temp, target);
    } finally {
      await rm(temp, { force: true });
    }
    return Object.freeze({ key: input.key, contentType: input.contentType, size: input.body.byteLength });
  }

  async get(input: StorageReadInput): Promise<Uint8Array | null> {
    try { return new Uint8Array(await readFile(this.#path(input.appId, input.key))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async delete(input: StorageReadInput): Promise<void> {
    await rm(this.#path(input.appId, input.key), { force: true });
  }
}
