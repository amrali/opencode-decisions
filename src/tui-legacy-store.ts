/** A TUI durable store seeded once from the renamed `jev-*` key.
 *
 * The TUI plugin id stays `atvari.jev.tui`, so the legacy stores live in the
 * same scope. Reading the old store here lets the new key start with the old
 * value while later writes go only to the new key. The helper is a no-op for
 * hosts without the old store, and panels may import it (unlike ./rpc). The
 * host store API has no non-creating existence check, so reading the legacy
 * key also registers a dormant legacy store; that is an accepted side effect.
 */
export function legacySeededStore<T extends object>(
  context: any,
  key: string,
  legacyKey: string,
  initial: T,
  options?: { key?: string },
): readonly [T, (mutation: (draft: T) => void) => Promise<void> | void] {
  const store = context.storage.store as <V extends object>(
    storeKey: string,
    storeOptions: { initial: V; key?: string },
  ) => readonly [V, (mutation: (draft: V) => void) => Promise<void> | void]
  let seed = initial
  try {
    const [legacy] = store<T>(legacyKey, { initial })
    if (legacy && JSON.stringify(legacy) !== JSON.stringify(initial)) seed = legacy
  } catch {
    // No legacy store on this host.
  }
  return store<T>(key, { initial: seed, ...(options ?? {}) })
}
