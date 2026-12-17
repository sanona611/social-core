export interface BoundedExpiringMapOptions {
  maxEntries: number;
  ttlMs: number;
  now?: () => number;
}

export function createBoundedExpiringMap<K, V>(options: BoundedExpiringMapOptions) {
  if (!Number.isSafeInteger(options.maxEntries) || options.maxEntries < 1) {
    throw new RangeError("maxEntries must be a positive safe integer");
  }
  if (!Number.isFinite(options.ttlMs) || options.ttlMs <= 0) {
    throw new RangeError("ttlMs must be a positive finite number");
  }

  if (options.now !== undefined && typeof options.now !== "function") {
    throw new TypeError("now must be a function");
  }
  const clock = options.now ?? Date.now;
  const readNow = (): number => {
    const timestamp = clock();
    if (!Number.isFinite(timestamp)) throw new RangeError("now must return a finite number");
    return timestamp;
  };
  const entries = new Map<K, { value: V; expiresAt: number }>();

  const pruneExpired = (timestamp: number): void => {
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= timestamp) entries.delete(key);
    }
  };

  return {
    get size(): number {
      pruneExpired(readNow());
      return entries.size;
    },

    get(key: K): V | undefined {
      const timestamp = readNow();
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= timestamp) {
        entries.delete(key);
        return undefined;
      }
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },

    set(key: K, value: V): void {
      const timestamp = readNow();
      const expiresAt = timestamp + options.ttlMs;
      if (!Number.isFinite(expiresAt)) throw new RangeError("entry expiration must be finite");
      pruneExpired(timestamp);
      entries.delete(key);
      while (entries.size >= options.maxEntries) {
        const oldestKey = entries.keys().next().value as K | undefined;
        if (oldestKey === undefined) break;
        entries.delete(oldestKey);
      }
      entries.set(key, { value, expiresAt });
    },

    delete(key: K): boolean {
      return entries.delete(key);
    },

    clear(): void {
      entries.clear();
    },
  };
}
