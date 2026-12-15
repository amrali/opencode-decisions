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
process.env.XDG_DATA_HOME = `/tmp/decision-nostore-${process.pid}`

const AUTO = { providerID: "opencode-decisions", id: "auto" }
const SESSION = "ses_rest"

function makeHost(opts: {
  catalog?: any[]
  candidates?: string[]
  compaction?: boolean
  effort?: any
  context?: any[]
  modelEditor?: any
  providerEditor?: any
  noResolveHook?: boolean
} = {}) {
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
      // Pin a resolvable judgment ref; other test files may leave DECISION_MODEL set.
      model: "opencode/jev-1.13-free",
      ...(opts.effort ? { effort: opts.effort } : {}),
      routes: { default: { candidates: opts.candidates ?? ["munito/cheap"] } },
      ...(opts.compaction ? { compaction: { enabled: true } } : {}),
    },
    location: { directory: "/tmp/decision-rest-reset" },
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
        if (opts.noResolveHook && name === "experimental.model.resolve") {
          throw new Error("model.resolve unsupported")
        }
        hooks.set(name, fn)
        return undefined
      },
      context: async () => opts.context ?? [],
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
      transform: async (cb: any) => cb(opts.modelEditor ?? noopEditor),
    },
    provider: {
      transform: async (cb: any) => cb(opts.providerEditor ?? { ...noopEditor, add: () => {} }),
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
    // The judge is down here, so the pick is a fail-safe chain pick: it parks
    // on the provider's shadow entry too, never on the concrete model.
    expect(host.calls).toEqual([{ providerID: "munito", id: "decision-auto", variant: "auto" }])
    expect(host.model()).toMatchObject({ providerID: "munito", id: "decision-auto", variant: "auto" })
    expect(host.store.get(`route-pick/${SESSION}`)).toMatchObject({
      providerID: "munito",
      modelID: "cheap",
      entry: "default",
    })
    expect(host.store.get(`route-pin/${SESSION}`)).toMatchObject({
      to: { providerID: "munito", id: "decision-auto", variant: "auto" },
      entry: { providerID: "opencode-decisions", modelID: "auto" },
    })

    // session.idle no longer pulls the session back to the pseudo entry.
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(host.calls).toHaveLength(1)
    expect(host.model()).toMatchObject({ providerID: "munito", id: "decision-auto" })
  })

  test("a judged cross-provider pick parks on the provider's shadow entry", async () => {
    // model.resolve cannot rewrite across providers, so a judged pick on
    // another provider switches to that provider's own auto entry and the
    // real pick is remembered for the resolve hook (also across restarts).
    // The stub must answer setup's availability ping too: a fault there
    // fails every later judged call closed. A fake CLI supplies the key.
    const cliDir = mkdtempSync(join(tmpdir(), "decision-park-cli-"))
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
    ROUTE_PICK = "zeta/flagship#default"
    try {
      const host = await boot({
        candidates: ["munito/cheap", "zeta/flagship"],
        catalog: [
          { providerID: "munito", id: "cheap", variants: [] },
          { providerID: "zeta", id: "flagship", variants: [] },
        ],
      })
      await host.firePrompt("big refactor")
      // The resting model is unchanged; only its effort becomes the virtual
      // auto level, so the existing switch row now carries that variant.
      expect(host.calls).toEqual([{ providerID: "zeta", id: "decision-auto", variant: "auto" }])
      expect(host.model()).toMatchObject({ providerID: "zeta", id: "decision-auto", variant: "auto" })
      expect(host.store.get(`route-pick/${SESSION}`)).toMatchObject({
        providerID: "zeta",
        modelID: "flagship",
      })
      expect(host.store.get(`route-pin/${SESSION}`)).toMatchObject({
        to: { providerID: "zeta", id: "decision-auto", variant: "auto" },
        entry: { providerID: "opencode-decisions", modelID: "auto" },
      })

      // The parked selection is rewritten to the remembered pick per request.
      // It carries the virtual auto effort, which must never reach the provider.
      for (const kind of ["primary", "title", "compaction", "generate"]) {
        const resolveEvent: any = {
          sessionID: SESSION,
          kind,
          model: { providerID: "zeta", id: "decision-auto", variant: "auto" },
        }
        await host.fireResolve(resolveEvent)
        expect(resolveEvent.model).toMatchObject({ providerID: "zeta", id: "flagship" })
        expect(resolveEvent.model.variant).not.toBe("auto")
      }
      // No extra switch rows: the resting model never changed.
      expect(host.calls).toHaveLength(1)
    } finally {
      ROUTE_PICK = undefined
      if (savedBin === undefined) delete process.env.OPENCODE_BIN
      else process.env.OPENCODE_BIN = savedBin
      if (savedXdg === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = savedXdg
      rmSync(cliDir, { recursive: true, force: true })
    }
  })

  test("a restart hydrates the parked pick from storage (no emergency move)", async () => {
    // The prompt hook must read the persisted record before its fail-safe
    // paths: a hydrated pick means the turn serves it and no switch happens,
    // while a missing hydration would move the session to a last-resort model.
    // The catalog lists the pick's provider so the shadow entry is actually
    // registered and the parked-selection path (not a plain real-model
    // session) is what runs.
    const host = await boot({
      catalog: [
        { providerID: "munito", id: "cheap", variants: [] },
        { providerID: "zeta", id: "flagship", variants: [] },
      ],
    })
    host.store.set(`route-pick/${SESSION}`, {
      providerID: "zeta",
      modelID: "flagship",
      entry: "default",
    })
    host.setModel({ providerID: "zeta", id: "decision-auto" })
    host.store.set(`route-pin/${SESSION}`, {
      to: { providerID: "zeta", id: "decision-auto" },
      from: { providerID: "opencode-decisions", id: "auto" },
      entry: { providerID: "opencode-decisions", modelID: "auto" },
    })
    await host.firePrompt("next turn")
    expect(host.calls).toHaveLength(0)
    expect(host.model()).toMatchObject({ providerID: "zeta", id: "decision-auto" })
    expect(host.store.get(`route-pick/${SESSION}`)).toMatchObject({
      providerID: "zeta",
      modelID: "flagship",
    })
  })

  test("a host reset to the legacy entry re-parks on the remembered pick's shadow", async () => {
    // An agent switch or restart applies the agent's configured model and
    // resets the selection to the legacy entry. The remembered pick still
    // belongs to this entry by key: the visible selection returns to the
    // pick provider's shadow, never the concrete pick.
    const host = await boot({
      catalog: [
        { providerID: "munito", id: "cheap", variants: [] },
        { providerID: "zeta", id: "flagship", variants: [] },
      ],
    })
    host.store.set(`route-pick/${SESSION}`, {
      providerID: "zeta",
      modelID: "flagship",
      entry: "default",
    })
    host.setModel(AUTO)
    await host.firePrompt("continue")
    expect(host.calls).toEqual([{ providerID: "zeta", id: "decision-auto", variant: "auto" }])
    expect(host.model()).toMatchObject({ providerID: "zeta", id: "decision-auto", variant: "auto" })
    expect(host.store.get(`route-pick/${SESSION}`)).toMatchObject({
      providerID: "zeta",
      modelID: "flagship",
    })
    const event: any = {
      sessionID: SESSION,
      kind: "primary",
      model: { providerID: "zeta", id: "decision-auto", variant: "auto" },
    }
    await host.fireResolve(event)
    expect(event.model).toMatchObject({ providerID: "zeta", id: "flagship" })
    expect(event.model.variant).not.toBe("auto")
  })

  test("a pick owned by another entry is not served to a parked selection", async () => {
    // auto and auto-review can both park on the same provider: a remembered
    // pick from one must never serve the other's selection.
    const host = await boot({
      catalog: [
        { providerID: "munito", id: "cheap", variants: [] },
        { providerID: "zeta", id: "flagship", variants: [] },
      ],
    })
    host.store.set(`route-pick/${SESSION}`, {
      providerID: "zeta",
      modelID: "flagship",
      entry: "review",
    })
    host.setModel({ providerID: "zeta", id: "decision-auto" })
    const event: any = {
      sessionID: SESSION,
      kind: "primary",
      model: { providerID: "zeta", id: "decision-auto" },
    }
    await host.fireResolve(event)
    expect(event.model).toMatchObject({ providerID: "zeta", id: "decision-auto" })
  })

  test("the next prompt re-routes from the pinned pick without re-switching the same model", async () => {
    const host = await boot()

    await host.firePrompt("first prompt")
    expect(host.model().id).toBe("decision-auto")
    const before = host.calls.length

    await host.firePrompt("second prompt")
    expect(host.calls).toHaveLength(before)
    expect(host.model()).toMatchObject({ providerID: "munito", id: "decision-auto" })
  })

  test("the resolve hook applies a same-provider pick without a switchModel row", async () => {
    const host = await boot()
    expect(host.hasHook("experimental.model.resolve")).toBe(true)

    await host.firePrompt("first prompt")
    expect(host.model()).toMatchObject({ providerID: "munito", id: "decision-auto" })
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
    const cliDir = mkdtempSync(join(tmpdir(), "decision-judge-cli-"))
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

  test("a held effort change survives dedup against a cached variant", async () => {
    const cliDir = mkdtempSync(join(tmpdir(), "decision-cache-effort-cli-"))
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
    const now = Date.now()
    ROUTE_PICK = "munito/warmbase#low"
    try {
      const host = await boot({
        candidates: ["munito/warmbase", "zeta/strong"],
        catalog: [
          {
            providerID: "munito",
            id: "warmbase",
            variants: [{ id: "low" }, { id: "high" }],
            settings: { cache: { ttl: "1h" } },
          },
          { providerID: "zeta", id: "strong", variants: [{ id: "high" }] },
        ],
        context: [
          {
            type: "assistant",
            model: { providerID: "munito", id: "warmbase" },
            time: { created: now - 1_000 },
            content: [{ type: "step-finish", tokens: { cache: { read: 10, write: 0 } } }],
          },
        ],
      })
      const selection = { providerID: "munito", id: "warmbase", variant: "high" }
      host.setModel(selection)
      host.store.set(`route-pin/${SESSION}`, { to: selection, from: AUTO, entry: AUTO })

      // First turn caches a same-provider variant pick: the selection stays high.
      await host.firePrompt("place the low variant")
      const servedLow: any = { sessionID: SESSION, kind: "primary", model: { ...selection } }
      await host.fireResolve(servedLow)
      expect(servedLow.model).toMatchObject({ variant: "low" })

      // A warm cross-model hold judges high. Dedup must compare the served low
      // variant, not the selection, or the cached pick stays low.
      ROUTE_PICK = "zeta/strong#high"
      await host.firePrompt("hold this model")
      const held: any = { sessionID: SESSION, kind: "primary", model: { ...selection } }
      await host.fireResolve(held)
      expect(held.model).toMatchObject({ variant: "high" })
    } finally {
      ROUTE_PICK = undefined
      if (savedBin === undefined) delete process.env.OPENCODE_BIN
      else process.env.OPENCODE_BIN = savedBin
      if (savedXdg === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = savedXdg
      rmSync(cliDir, { recursive: true, force: true })
    }
  })

  test("a held effort differing from the selection variant is applied and stays owned", async () => {
    const cliDir = mkdtempSync(join(tmpdir(), "decision-cache-effort-b-cli-"))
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
    const now = Date.now()
    ROUTE_PICK = "munito/warmb2#low"
    try {
      const host = await boot({
        candidates: ["munito/warmb2", "zeta/str2"],
        catalog: [
          {
            providerID: "munito",
            id: "warmb2",
            variants: [{ id: "low" }, { id: "medium" }, { id: "high" }],
            settings: { cache: { ttl: "1h" } },
          },
          { providerID: "zeta", id: "str2", variants: [{ id: "medium" }] },
        ],
        context: [
          {
            type: "assistant",
            model: { providerID: "munito", id: "warmb2" },
            time: { created: now - 1_000 },
            content: [{ type: "step-finish", tokens: { cache: { read: 10, write: 0 } } }],
          },
        ],
      })
      const selection = { providerID: "munito", id: "warmb2", variant: "high" }
      host.setModel(selection)
      host.store.set(`route-pin/${SESSION}`, { to: selection, from: AUTO, entry: AUTO })
      await host.firePrompt("place the low variant")

      ROUTE_PICK = "zeta/str2#medium"
      await host.firePrompt("hold with a different effort")
      const applied: any = { sessionID: SESSION, kind: "primary", model: { ...selection } }
      await host.fireResolve(applied)
      expect(applied.model).toMatchObject({ variant: "medium" })
      // The resolve path rewrites the pin to the selection, whose variant is
      // deliberately different from the applied one.
      expect(host.store.get(`route-pin/${SESSION}`)).toMatchObject({ to: selection })

      const before = host.calls.length
      await host.firePrompt("next turn still routes")
      expect(host.calls).toHaveLength(before)
      expect(host.events.some((e) => e.name === "route" && e.data.model === "munito/warmb2")).toBe(true)
    } finally {
      ROUTE_PICK = undefined
      if (savedBin === undefined) delete process.env.OPENCODE_BIN
      else process.env.OPENCODE_BIN = savedBin
      if (savedXdg === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = savedXdg
      rmSync(cliDir, { recursive: true, force: true })
    }
  })

  test("a held effort on a different same-provider cached pick is applied", async () => {
    const cliDir = mkdtempSync(join(tmpdir(), "decision-cache-effort-c-cli-"))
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
    const now = Date.now()
    ROUTE_PICK = "munito/warmc2#low"
    try {
      const host = await boot({
        candidates: ["munito/warmc2", "zeta/str3"],
        catalog: [
          {
            providerID: "munito",
            id: "warmc2",
            variants: [{ id: "low" }, { id: "high" }],
            settings: { cache: { ttl: "1h" } },
          },
          { providerID: "munito", id: "oth2", variants: [{ id: "high" }] },
          { providerID: "zeta", id: "str3", variants: [{ id: "high" }] },
        ],
        context: [
          {
            type: "assistant",
            model: { providerID: "munito", id: "warmc2" },
            time: { created: now - 1_000 },
            content: [{ type: "step-finish", tokens: { cache: { read: 10, write: 0 } } }],
          },
        ],
      })
      const selection = { providerID: "munito", id: "oth2", variant: "high" }
      host.setModel(selection)
      host.store.set(`route-pin/${SESSION}`, { to: selection, from: AUTO, entry: AUTO })
      await host.firePrompt("place a cached pick on another model")

      ROUTE_PICK = "zeta/str3#high"
      await host.firePrompt("hold the cross-model pick")
      const applied: any = { sessionID: SESSION, kind: "primary", model: { ...selection } }
      await host.fireResolve(applied)
      expect(applied.model).toMatchObject({ providerID: "munito", id: "warmc2", variant: "high" })
      expect(host.store.get(`route-pin/${SESSION}`)).toMatchObject({ to: selection })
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
    const cliDir = mkdtempSync(join(tmpdir(), "decision-effort-cli-"))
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
    expect(host.model()).toMatchObject({ providerID: "munito", id: "decision-auto", variant: "auto" })
    expect(host.store.get(`route-pin/${SESSION}`)).toMatchObject({
      to: { providerID: "munito", id: "decision-auto", variant: "auto" },
      entry: { providerID: "opencode-decisions", modelID: "auto" },
    })
    expect(host.store.get(`route-pick/${SESSION}`)).toMatchObject({
      providerID: "munito",
      modelID: "cheap",
    })
  })

  test("the virtual auto variant is registered on entries and real models", async () => {
    const models: any[] = [
      { providerID: "munito", id: "cheap", variants: [{ id: "low" }, { id: "high" }] },
      { providerID: "zeta", id: "flagship", variants: [] },
    ]
    const modelEditor = {
      list: () => models,
      update: (providerID: string, id: string, update: (m: any) => void) => {
        let model = models.find((m) => m.providerID === providerID && m.id === id)
        if (!model) {
          model = { providerID, id, variants: [] }
          models.push(model)
        }
        update(model)
      },
    }
    let registered: any[] = []
    const providerEditor = {
      add: (input: any) => {
        registered = input.models
      },
      list: () => [],
      get: () => undefined,
      update: () => {},
      remove: () => {},
      set: () => {},
      default: () => {},
    }
    await boot({
      candidates: ["munito/cheap", "zeta/flagship"],
      catalog: models,
      modelEditor,
      providerEditor,
    })
    for (const entry of registered) {
      expect(entry.variants).toContainEqual({ id: "auto" })
    }
    for (const model of models) {
      expect(model.variants).toContainEqual({ id: "auto" })
    }
    // Shadow entries under real providers carry it too.
    for (const id of ["decision-auto", "decision-auto-review"]) {
      for (const providerID of ["munito", "zeta"]) {
        const shadow = models.find((m) => m.providerID === providerID && m.id === id)
        if (shadow) expect(shadow.variants).toContainEqual({ id: "auto" })
      }
    }
  })

  test("auto armed on a hand-picked model routes through resolve with no switch row", async () => {
    const cliDir = mkdtempSync(join(tmpdir(), "decision-auto-effort-cli-"))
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
        // The user's own selection of the virtual auto level is a transcript
        // row on a real host; it must arm routing, not read as a foreign pick.
        context: [
          {
            type: "model-switched",
            model: { providerID: "munito", id: "cheap", variant: "auto" },
            previous: { providerID: "munito", id: "cheap" },
          },
        ],
      })
      // The user selected the virtual auto effort on their own model.
      const selection = { providerID: "munito", id: "cheap", variant: "auto" }
      host.setModel(selection)
      await host.firePrompt("route the effort only")
      expect(host.calls).toHaveLength(0)
      expect(host.store.get(`effort-pin/${SESSION}`)).toMatchObject({ to: selection })
      expect(host.store.get(`route-pick/${SESSION}`)).toMatchObject({ variant: "high" })

      // A later prompt on the same auto selection keeps routing (no stand-down).
      await host.firePrompt("again")
      expect(host.calls).toHaveLength(0)
      expect(host.store.get(`route-pick/${SESSION}`)).toMatchObject({ variant: "high" })

      for (const kind of ["primary", "title", "compaction", "generate"]) {
        const event: any = { sessionID: SESSION, kind, model: { ...selection } }
        await host.fireResolve(event)
        expect(event.model).toMatchObject({ providerID: "munito", id: "cheap", variant: "high" })
      }
      expect(host.calls).toHaveLength(0)
    } finally {
      EFFORT_PICK = undefined
      if (savedBin === undefined) delete process.env.OPENCODE_BIN
      else process.env.OPENCODE_BIN = savedBin
      if (savedXdg === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = savedXdg
      rmSync(cliDir, { recursive: true, force: true })
    }
  })

  test("a virtual auto variant never reaches a provider without an owned pick", async () => {
    const host = await boot()
    const event: any = {
      sessionID: SESSION,
      kind: "primary",
      model: { providerID: "munito", id: "cheap", variant: "auto" },
    }
    await host.fireResolve(event)
    expect(event.model).toEqual({ providerID: "munito", id: "cheap" })
    expect(host.calls).toHaveLength(0)
  })

  test("a stored pick carrying the virtual auto variant is sanitized on read", async () => {
    const host = await boot()
    const selection = { providerID: "munito", id: "cheap", variant: "auto" }
    host.store.set(`route-pick/${SESSION}`, { providerID: "munito", modelID: "cheap", variant: "auto" })
    host.store.set(`route-pin/${SESSION}`, { to: selection, from: selection })
    for (const kind of ["primary", "title"]) {
      const event: any = {
        sessionID: SESSION,
        kind,
        model: { ...selection },
      }
      await host.fireResolve(event)
      expect(event.model).toEqual({ providerID: "munito", id: "cheap" })
    }
  })

  test("a host without the resolve hook does not register auto on real models", async () => {
    const models: any[] = [
      { providerID: "munito", id: "cheap", variants: ["low", "high"] },
      { providerID: "zeta", id: "flagship", variants: [] },
    ]
    const modelEditor = { list: () => models, update: () => {} }
    const host = await boot({
      candidates: ["munito/cheap", "zeta/flagship"],
      catalog: models,
      modelEditor,
      noResolveHook: true,
    })
    expect(host.hasHook("experimental.model.resolve")).toBe(false)
    expect(models[0].variants).toEqual(["low", "high"])
    expect(models[1].variants).toEqual([])
  })
})
