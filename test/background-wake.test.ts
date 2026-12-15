// Regression for subagent-completion wakes on a routed session.
//
// Routing no longer re-parks at idle, so there is no `experimental.idle`
// registration to hold a session off the pseudo entry: the session rests on
// its last real pick. The remaining entry-exit protection lives where a turn
// is actually posted without a prompt (compaction, done-check notices), via
// `ensureOffEntry`.

import { afterAll, describe, expect, test } from "bun:test"

const savedEnv = {
  OPENCODE_BIN: process.env.OPENCODE_BIN,
  XDG_DATA_HOME: process.env.XDG_DATA_HOME,
}
const OFFLINE_FETCH = globalThis.fetch
globalThis.fetch = (async () => {
  throw new Error("fetch failed: ECONNREFUSED")
}) as unknown as typeof globalThis.fetch
process.env.OPENCODE_BIN = "/bin/false"
process.env.XDG_DATA_HOME = `/tmp/decision-background-${process.pid}`

const SID = "ses_parent"
const AUTO = { providerID: "opencode-decisions", id: "auto", variant: "default" }
const REAL = { providerID: "opencode", id: "cheap" }

function makeHost(resting: boolean) {
  const calls: Array<{ providerID: string; id: string; variant?: string }> = []
  const hooks = new Map<string, (event: any) => Promise<void>>()
  const store = new Map<string, any>([
    [
      `route-pin/${SID}`,
      resting ? { to: AUTO, from: REAL, entry: AUTO } : { to: REAL, from: AUTO, entry: AUTO },
    ],
    ["route-pool/opencode-decisions/auto", ["opencode/cheap"]],
  ])
  let current: any = resting ? { ...AUTO } : { ...REAL }
  const rows = [{ type: "model-switched", model: { ...REAL }, previous: { ...AUTO } }]

  const noopEditor: any = {
    namespace: () => {},
    add: () => {},
    remove: () => {},
    set: () => {},
    update: () => {},
    list: () => [],
    get: () => undefined,
    default: () => {},
  }
  const ctx: any = {
    options: {
      screen: { enabled: false },
      auto: { candidates: ["opencode/cheap"] },
      compaction: { enabled: true },
    },
    location: { directory: "/tmp/decision-background-wake" },
    app: { version: "2.5.1-test" },
    storage: {
      get: async (key: string) => store.get(key),
      set: async (key: string, value: any) => void store.set(key, value),
      remove: async (key: string) => void store.delete(key),
    },
    session: {
      hook: async (name: string, fn: any) => {
        hooks.set(name, fn)
        return { dispose: async () => void hooks.delete(name) }
      },
      get: async () => ({ model: current }),
      context: async () => rows,
      switchModel: async (input: any) => {
        calls.push({ ...input.model })
        current = {
          providerID: input.model.providerID,
          id: input.model.id,
          variant: input.model.variant ?? "default",
        }
      },
      synthetic: async () => {},
      prompt: async () => ({}),
      generate: async () => ({ text: "" }),
      command: async () => ({}),
      compact: async () => ({}),
      create: async () => ({}),
    },
    tool: { transform: async (cb: any) => cb(noopEditor), hook: async () => undefined, list: async () => [] },
    command: { transform: async (cb: any) => cb(noopEditor), list: async () => [] },
    model: {
      list: async () => ({ data: [{ providerID: "opencode", id: "cheap", variants: [] }] }),
      get: async () => null,
      transform: async (cb: any) => cb(noopEditor),
    },
    provider: {
      transform: async (cb: any) => cb(noopEditor),
      get: async () => null,
      list: async () => ({ data: [{ id: "opencode", activation: "enabled" }] }),
    },
    event: { subscribe: async function* () {}, hook: async () => undefined, publish: async () => {} },
    permission: { hook: async () => undefined, askDecision: async () => null },
    rpc: { call: async () => null },
  }

  return {
    ctx,
    calls,
    current: () => current,
    hasHook: (name: string) => hooks.has(name),
    fireCompaction: async () => {
      const hook = hooks.get("compaction")
      if (!hook) throw new Error("compaction hook was not registered")
      await hook({ sessionID: SID, messages: rows })
    },
  }
}

const plugin = (await import("../src/index.ts")).default
const setup = async (host: ReturnType<typeof makeHost>) => {
  const stop = await plugin.setup(host.ctx)
  return { host, stop }
}

afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  globalThis.fetch = OFFLINE_FETCH
})

describe("routed wake without an idle resting reset", () => {
  test("no idle hook is registered: the pick is the resting state", async () => {
    const { host } = await setup(makeHost(false))
    expect(host.hasHook("experimental.idle")).toBe(false)
    expect(host.calls).toHaveLength(0)
    expect(host.current()).toMatchObject(REAL)
  })

  test("a compaction wake on the entry still steps off before the summarizer runs", async () => {
    const { host } = await setup(makeHost(true))
    await host.fireCompaction()
    expect(host.calls).toEqual([
      { providerID: "opencode", id: "decision-auto", variant: "auto" },
    ])
    expect(host.current()).toMatchObject({
      providerID: "opencode",
      id: "decision-auto",
      variant: "auto",
    })
  })

  test("a session already resting on a real pick is left alone by the wake path", async () => {
    const { host } = await setup(makeHost(false))
    await host.fireCompaction()
    expect(host.calls).toHaveLength(0)
    expect(host.current()).toMatchObject(REAL)
  })
})
