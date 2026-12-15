import { describe, expect, test } from "bun:test"
import { DECISION_MODEL_STORE_KEY, LEGACY_MIGRATION_MARK, migrateLegacyStorage } from "../src/rpc"

class FakeStorage {
  readonly data = new Map<string, unknown>()
  scans = 0

  async get(key: string): Promise<unknown> {
    return this.data.has(key) ? this.data.get(key) : undefined
  }

  async set(key: string, value: unknown): Promise<void> {
    this.data.set(key, value)
  }

  async remove(key: string): Promise<void> {
    this.data.delete(key)
  }

  async scan(options: { prefix: string; after?: string; limit?: number }) {
    this.scans++
    const keys = [...this.data.keys()]
      .filter((key) => key.startsWith(options.prefix) && (!options.after || key > options.after))
      .sort()
    const page = keys.slice(0, options.limit ?? 100)
    return {
      entries: page.map((key) => ({ key, value: this.data.get(key) })),
      ...(keys.length > page.length ? { next: page.at(-1) } : {}),
    }
  }
}

describe("legacy storage migration", () => {
  test("copies fixed keys, drops the old ones and marks the migration done", async () => {
    const storage = new FakeStorage()
    storage.data.set("jev-model-label", { sessions: { s1: "jev-1.13" } })
    storage.data.set("jev-approval-stats", { count: 3 })
    await migrateLegacyStorage(storage)
    expect(storage.data.get(DECISION_MODEL_STORE_KEY)).toEqual({ sessions: { s1: "jev-1.13" } })
    expect(storage.data.get("decision-approval-stats")).toEqual({ count: 3 })
    expect(storage.data.has("jev-model-label")).toBe(false)
    expect(storage.data.has("jev-approval-stats")).toBe(false)
    expect(storage.data.get(LEGACY_MIGRATION_MARK)).toBe(true)
  })

  test("migrates per-session pins and project grants by prefix, across scan pages", async () => {
    const storage = new FakeStorage()
    for (let i = 0; i < 105; i++) storage.data.set(`jev-model-pin/s${i}`, { model: "jev-1.13" })
    storage.data.set("jev-approval-grants/checkout-a", { count: 1 })
    await migrateLegacyStorage(storage)
    expect(storage.data.get("decision-model-pin/s104")).toEqual({ model: "jev-1.13" })
    expect(storage.data.get("decision-model-pin/s0")).toEqual({ model: "jev-1.13" })
    expect(storage.data.get("decision-approval-grants/checkout-a")).toEqual({ count: 1 })
    expect([...storage.data.keys()].filter((key) => key.startsWith("jev-"))).toEqual([])
    expect(storage.scans).toBeGreaterThan(2)
  })

  test("new state wins and the legacy copy is dropped", async () => {
    const storage = new FakeStorage()
    storage.data.set("jev-model-label", { sessions: { s1: "old" } })
    storage.data.set(DECISION_MODEL_STORE_KEY, { sessions: { s1: "new" } })
    storage.data.set("jev-model-pin/s1", { model: "old" })
    storage.data.set("decision-model-pin/s1", { model: "new" })
    await migrateLegacyStorage(storage)
    expect(storage.data.get(DECISION_MODEL_STORE_KEY)).toEqual({ sessions: { s1: "new" } })
    expect(storage.data.get("decision-model-pin/s1")).toEqual({ model: "new" })
    expect(storage.data.has("jev-model-label")).toBe(false)
    expect(storage.data.has("jev-model-pin/s1")).toBe(false)
  })

  test("is idempotent and cannot resurrect a cleared key", async () => {
    const storage = new FakeStorage()
    storage.data.set("jev-model-label", { sessions: { s1: "old" } })
    await migrateLegacyStorage(storage)
    storage.data.delete(DECISION_MODEL_STORE_KEY)
    await migrateLegacyStorage(storage)
    expect(storage.data.has(DECISION_MODEL_STORE_KEY)).toBe(false)
    expect(storage.data.get(LEGACY_MIGRATION_MARK)).toBe(true)
  })

  test("leaves dynamic keys and the marker alone when scan is unavailable", async () => {
    const data = new Map<string, unknown>([
      ["jev-model-label", { sessions: { s1: "jev-1.13" } }],
      ["jev-model-pin/s1", { model: "jev-1.13" }],
    ])
    const storage = {
      data,
      get: async (key: string) => data.get(key),
      set: async (key: string, value: unknown) => void data.set(key, value),
      remove: async (key: string) => void data.delete(key),
    }
    await migrateLegacyStorage(storage)
    expect(data.get(DECISION_MODEL_STORE_KEY)).toEqual({ sessions: { s1: "jev-1.13" } })
    // Lookup paths read this key on a miss; removing it here would lose the pin.
    expect(data.get("jev-model-pin/s1")).toEqual({ model: "jev-1.13" })
    expect(data.has(LEGACY_MIGRATION_MARK)).toBe(false)
  })

  test("does nothing when the host has no get/set pair", async () => {
    await migrateLegacyStorage({})
    await migrateLegacyStorage({ get: async () => undefined })
  })
})
