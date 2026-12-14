// Runtime regression tests for routing without an idle re-park.
//
// The session now rests on the model the plugin routed to. Routing stays
// engaged through pin provenance (`pinOwnPick`), a manual pick stands down,
// and `experimental.model.resolve` applies a same-provider pick without a
// switchModel row. The judge endpoint fails like a refused port, so routing
// recovers through the last-resort switch, never a verdict.

import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const OFFLINE_FETCH = globalThis.fetch
// A test can set a real judged pick; System One answers it while every other
// endpoint still fails like a refused port.
let ROUTE_PICK: string | undefined
let EFFORT_PICK: string | undefined
globalThis.fetch = (async (url: any, init: any) => {
  if ((ROUTE_PICK || EFFORT_PICK) && String(url).includes("/systemone")) {
    return new Response(
      JSON.stringify({
        answers: {
          "deploy-check": { noul: 1 },
          ...(ROUTE_PICK ? { route: { choice: ROUTE_PICK, confidence: 0.9 } } : {}),
          ...(EFFORT_PICK ? { effort: { choice: EFFORT_PICK, confidence: 0.9 } } : {}),
        },
      }),
      { status: 200 },
    )
  }
  throw new Error("fetch failed: ECONNREFUSED")
}) as unknown as typeof globalThis.fetch
process.env.OPENCODE_BIN = "/bin/false"
const SAVED_XDG = process.env.XDG_DATA_HOME
process.env.XDG_DATA_HOME = `/tmp/jev-nostore-${process.pid}`

const AUTO = { providerID: "opencode-decisions", id: "auto" }
const SESSION = "ses_rest"

function makeHost(opts: { catalog?: any[]; candidates?: string[]; compaction?: boolean; effort?: any } = {}) {
  const calls: Array<{ providerID: string; id: string; variant?: string }> = []
  const store = new Map<string, any>()
  const hooks = new Map<string, (event: any) => Promise<void>>()
  const events: Array<{ name: string; data: any }> = []
  let currentModel: any = AUTO

  const noopEditor = {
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
      // Pin a resolvable judgment ref; other test files may leave JEV_MODEL set.
      model: "opencode/jev-1.13-free",
      ...(opts.effort ? { effort: opts.effort } : {}),
      routes: { default: { candidates: opts.candidates ?? ["munito/cheap"] } },
      ...(opts.compaction ? { compaction: { enabled: true } } : {}),
    },
    location: { directory: "/tmp/jev-rest-reset" },
    app: { version: "2.5.1-test" },
    storage: {
      get: async (key: string) => store.get(key),
      set: async (key: string, value: any) => {
        store.set(key, value)
      },
      remove: async (key: string) => {
        store.delete(key)
      },
    },
    session: {
      hook: async (name: string, fn: any) => {
        hooks.set(name, fn)
        return undefined
      },
      // No transcript rows: neither the gate nor the resolve hook needs one.
      context: async () => [],
      get: async () => ({ data: { model: currentModel } }),
      switchModel: async (input: any) => {
        calls.push({ ...input.model })
        currentModel = { ...input.model }
      },
      synthetic: async () => {},
      prompt: async () => ({}),
      generate: async () => ({ text: "" }),
      command: async () => ({}),
      compact: async () => ({}),
      create: async () => ({}),
    },
    tool: {
      transform: async (cb: any) => cb(noopEditor),
      hook: async () => undefined,
      list: async () => [],
    },
    command: { transform: async (cb: any) => cb(noopEditor), list: async () => [] },
    model: {
      list: async () => ({ data: opts.catalog ?? [{ providerID: "munito", id: "cheap", variants: [] }] }),
      get: async () => null,
      transform: async (cb: any) => cb(noopEditor),
    },
    provider: {
      transform: async (cb: any) => cb({ ...noopEditor, add: () => {} }),
      get: async () => null,
      list: async () => [],
    },
    event: { subscribe: async () => async function* () {}, hook: async () => undefined, publish: async () => {} },
    permission: { hook: async () => undefined, askDecision: async () => null },
    rpc: {
      call: async () => null,
      register: async (_definition: any, methods: any) => {
        // The RPC surface here exists to capture UI-only route events.
        void methods
        return {
          events: {
            emit: async (name: string, data: any) => {
              events.push({ name, data })
            },
          },
        }
      },
    },
  }

  return {
    ctx,
    store,
    calls,
    model: () => currentModel,
    setModel: (model: any) => {
      currentModel = model
    },
    hasHook: (name: string) => hooks.has(name),
    events,
    firePrompt: async (text: string) => {
      const hook = hooks.get("prompt")
      if (!hook) throw new Error("prompt hook was not registered")
      await hook({ sessionID: SESSION, prompt: { text } })
    },
    fireResolve: async (event: any) => {
      const hook = hooks.get("experimental.model.resolve")
      if (!hook) throw new Error("model.resolve hook was not registered")
      await hook(event)
    },
    fireCompaction: async (event: any) => {
      const hook = hooks.get("compaction")
      if (!hook) throw new Error("compaction hook was not registered")
      await hook(event)
    },
  }
}

const plugin = (await import("../src/index.ts")).default

const cleanups: Array<() => void> = []
async function boot(opts: Parameters<typeof makeHost>[0] = {}) {
  const host = makeHost(opts)
  const stop = await plugin.setup(host.ctx)
  cleanups.push(() => {
    if (typeof stop === "function") {
      try {
        stop()
      } catch {}
    }
  })
  return host
}

afterAll(() => {
  for (const stop of cleanups) stop()
  globalThis.fetch = OFFLINE_FETCH
  delete process.env.OPENCODE_BIN
  if (SAVED_XDG === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = SAVED_XDG
})

describe("rest on the routed pick", () => {
  test("a routed session stays on its pick; no idle reset", async () => {
    const host = await boot()

    await host.firePrompt("fix the failing test")
    expect(host.calls).toEqual([{ providerID: "munito", id: "cheap" }])
    expect(host.model()).toMatchObject({ providerID: "munito", id: "cheap" })
    expect(host.store.get(`route-pin/${SESSION}`)).toMatchObject({
      to: { providerID: "munito", id: "cheap" },
      entry: { providerID: "opencode-decisions", modelID: "auto" },
    })

    // session.idle no longer pulls the session back to the pseudo entry.
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(host.calls).toHaveLength(1)
    expect(host.model()).toMatchObject({ providerID: "munito", id: "cheap" })
  })

  test("the next prompt re-routes from the pinned pick without re-switching the same model", async () => {
    const host = await boot()

    await host.firePrompt("first prompt")
    expect(host.model().id).toBe("cheap")
    const before = host.calls.length

    await host.firePrompt("second prompt")
    expect(host.calls).toHaveLength(before)
    expect(host.model()).toMatchObject({ providerID: "munito", id: "cheap" })
  })

  test("the resolve hook applies a same-provider pick without a switchModel row", async () => {
    const host = await boot()
    expect(host.hasHook("experimental.model.resolve")).toBe(true)

    await host.firePrompt("first prompt")
    expect(host.model()).toMatchObject({ providerID: "munito", id: "cheap" })
    const before = host.calls.length

    // Pin a different model in the same provider as owned by this plugin, then
    // resolve a turn that still reports the older model.
    host.store.set(`route-pin/${SESSION}`, { to: { providerID: "munito", id: "other" } })
    const event: any = { sessionID: SESSION, kind: "primary", model: { providerID: "munito", id: "other" } }
    await host.fireResolve(event)

    expect(event.model).toMatchObject({ providerID: "munito", id: "cheap" })
    expect(host.calls).toHaveLength(before)
  })

  test("a judged same-provider pick applies through the resolve hook, without a switch row", async () => {
    // The stub must answer setup's availability ping too: a fault there fails
    // every later judged call closed. A fake CLI supplies the judgment key.
    const cliDir = mkdtempSync(join(tmpdir(), "jev-judge-cli-"))
    const cliBin = join(cliDir, "opencode")
    writeFileSync(
      cliBin,
      `#!/bin/sh\nprintf '%s' '[{"integrationID":"opencode","active":true,"value":{"type":"key","key":"test-key"}}]'\n`,
    )
    chmodSync(cliBin, 0o755)
    const savedBin = process.env.OPENCODE_BIN
    const savedXdg = process.env.XDG_DATA_HOME
    process.env.OPENCODE_BIN = cliBin
    // A fresh store avoids the dead-store mark left by the offline boots.
    process.env.XDG_DATA_HOME = cliDir
    ROUTE_PICK = "munito/fast#default"
    try {
      const host = await boot({
        candidates: ["munito/cheap", "munito/fast"],
        catalog: [
          { providerID: "munito", id: "cheap", variants: [] },
          { providerID: "munito", id: "fast", variants: [] },
        ],
      })
      // Resting on our own pick: the judge picks another model of that provider.
      host.setModel({ providerID: "munito", id: "cheap" })
      host.store.set(`route-pin/${SESSION}`, {
        to: { providerID: "munito", id: "cheap" },
        from: AUTO,
        entry: AUTO,
      })
      await host.firePrompt("route this turn")
      expect(host.calls).toHaveLength(0)
      expect(host.model()).toMatchObject({ providerID: "munito", id: "cheap" })

      const event: any = {
        sessionID: SESSION,
        kind: "primary",
        model: { providerID: "munito", id: "cheap" },
      }
      await host.fireResolve(event)
      expect(event.model).toMatchObject({ providerID: "munito", id: "fast" })
      expect(host.events.filter((e) => e.name === "route").some((e) => e.data.model === "munito/fast")).toBe(true)
      // No native switch row is added, so the pin must keep the earlier
      // switch row's `from` for `pinMatches` to recognize our placement.
      expect(host.store.get(`route-pin/${SESSION}`)).toMatchObject({ from: AUTO })
    } finally {
      ROUTE_PICK = undefined
      if (savedBin === undefined) delete process.env.OPENCODE_BIN
      else process.env.OPENCODE_BIN = savedBin
      if (savedXdg === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = savedXdg
      rmSync(cliDir, { recursive: true, force: true })
    }
  })

  test("the resolve hook leaves a manual pick and a cross-provider model alone", async () => {
    const host = await boot()
    await host.firePrompt("first prompt")

    const manual: any = { sessionID: SESSION, kind: "primary", model: { providerID: "zeta", id: "flagship" } }
    await host.fireResolve(manual)
    expect(manual.model).toMatchObject({ providerID: "zeta", id: "flagship" })

    host.store.set(`route-pin/${SESSION}`, { to: manual.model })
    const foreign: any = { sessionID: SESSION, kind: "primary", model: { providerID: "zeta", id: "flagship" } }
    await host.fireResolve(foreign)
    expect(foreign.model).toMatchObject({ providerID: "zeta", id: "flagship" })
  })

  test("a manual pick stands down on the next prompt", async () => {
    const host = await boot()
    await host.firePrompt("first prompt")

    host.setModel({ providerID: "zeta", id: "flagship" })
    const before = host.calls.length
    await host.firePrompt("second prompt")
    expect(host.calls).toHaveLength(before)
    expect(host.model()).toMatchObject({ providerID: "zeta", id: "flagship" })
    expect(
      host.events.some((e) => e.name === "route" && e.data.sessionID === SESSION && e.data.model === ""),
    ).toBe(true)
  })

  test("effort-only routing on a hand-picked model still switches the variant", async () => {
    const cliDir = mkdtempSync(join(tmpdir(), "jev-effort-cli-"))
    const cliBin = join(cliDir, "opencode")
    writeFileSync(
      cliBin,
      `#!/bin/sh\nprintf '%s' '[{"integrationID":"opencode","active":true,"value":{"type":"key","key":"test-key"}}]'\n`,
    )
    chmodSync(cliBin, 0o755)
    const savedBin = process.env.OPENCODE_BIN
    const savedXdg = process.env.XDG_DATA_HOME
    process.env.OPENCODE_BIN = cliBin
    process.env.XDG_DATA_HOME = cliDir
    EFFORT_PICK = "high"
    try {
      const host = await boot({
        effort: { mode: "always" },
        candidates: ["munito/cheap"],
        catalog: [{ providerID: "munito", id: "cheap", variants: ["low", "high"] }],
      })
      host.setModel({ providerID: "munito", id: "cheap", variant: "low" })
      await host.firePrompt("route the effort only")
      // Not engaged: the resolve-hook fast path must not swallow this switch.
      expect(host.calls).toContainEqual({ providerID: "munito", id: "cheap", variant: "high" })
      const resolve: any = { sessionID: SESSION, kind: "primary", model: { providerID: "munito", id: "cheap", variant: "low" } }
      await host.fireResolve(resolve)
      expect(resolve.model).toMatchObject({ variant: "low" })
    } finally {
      EFFORT_PICK = undefined
      if (savedBin === undefined) delete process.env.OPENCODE_BIN
      else process.env.OPENCODE_BIN = savedBin
      if (savedXdg === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = savedXdg
      rmSync(cliDir, { recursive: true, force: true })
    }
  })

  test("a compaction wake on the entry still exits before the summarizer runs", async () => {
    const host = await boot({ compaction: true })
    host.store.set(`route-pin/${SESSION}`, {
      to: AUTO,
      from: { providerID: "munito", id: "cheap" },
      entry: AUTO,
    })
    host.store.set("route-pool/opencode-decisions/auto", ["munito/cheap"])
    await host.fireCompaction({ sessionID: SESSION, messages: [] })
    expect(host.model()).toMatchObject({ providerID: "munito", id: "cheap" })
    expect(host.store.get(`route-pin/${SESSION}`)).toMatchObject({
      to: { providerID: "munito", id: "cheap" },
      entry: { providerID: "opencode-decisions", modelID: "auto" },
    })
  })
})
