export function createSingleFlight<K, V>(operation: (key: K) => Promise<V>): (key: K) => Promise<V> {
  const inFlight = new Map<K, Promise<V>>();

  return (key: K): Promise<V> => {
    const existing = inFlight.get(key);
    if (existing) return existing;

    const pending = Promise.resolve()
      .then(() => operation(key))
      .finally(() => {
        if (inFlight.get(key) === pending) inFlight.delete(key);
      });

    inFlight.set(key, pending);
    return pending;
  };
}
