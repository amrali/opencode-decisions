// Routing lattice tests: pure logic, no plugin host, no live decision.
// The judge is scripted; semantic quality against a real endpoint is a
// separate (offline, keyed) exercise - these fixtures pin the wiring:
// question building, option resolution, stand-downs, reverts.

import { describe, expect, test } from "bun:test"
import {
  AUTO_MODEL,
  AUTO_PROVIDER,
  CACHE_TTL_MS_DEFAULT,
  cacheAlive,
  cacheHitSamples,
  effectiveCacheTtl,
  lastCacheTouch,
  parseCacheTtl,
  parseCacheTtlOption,
  providerCacheTtlMs,
  servedModelRef,
  warmingMsOf,
  AUTO_REVIEW_MODEL,
  buildModelOptions,
  DEFAULT_POOL_SPLITS,
  buildPairOptions,
  candidateKey,
  type Candidate,
  effortModeFromLegacy,
  effortRoutingEnabled,
  enabledProvidersOf,
  parseEffortMode,
  resolveEffortMode,
  emergencyRealModel,
  entryExitPin,
  isAvailableModel,
  MAX_OPTIONS,
  parseCandidates,
  parseRouteSources,
  pinMatches,
  pinOwnPick,
  pinVariantDrift,
  pseudoEntryFor,
  refKey,
  resolveRouteAnswer,
  routableEffortLevels,
  routeDecision,
  routeTurn,
  type RouteConfig,
  type RouteInput,
  withoutSharedPool,
} from "../src/logic"

const LEVELS: Record<string, string[]> = {
  "acme/base": ["none", "low", "medium", "high"],
  "acme/fast": ["none", "low", "medium", "high"],
  "zeta/flagship": ["medium", "high", "xhigh"],
  "plain/litellm": [], // no reasoning variants listed
}

const levelsFor = async (providerID: string, modelID: string): Promise<string[]> =>
  LEVELS[`${providerID}/${modelID}`] ?? []

const CANDIDATES: Candidate[] = [
  { providerID: "acme", modelID: "fast", label: "cheap daily-driver model" },
  { providerID: "zeta", modelID: "flagship", label: "frontier model for heavy work" },
]

const PAIR_CONFIG: RouteConfig = {
  effort: true,
  model: true,
  candidates: CANDIDATES,
  effortMinConfidence: 0.6,
  modelMinConfidence: 0.6,
}

const MODEL_CONFIG: RouteConfig = { ...PAIR_CONFIG, effort: false }

const CURRENT = { providerID: "acme", modelID: "base", variant: "default" }

const turn = (config: RouteConfig, overrides: Partial<RouteInput> = {}): Promise<any> =>
  routeTurn(config, {
    prompt: "fix the flaky test",
    current: CURRENT,
    levelsFor,
    judge: async () => ({ answers: { route: { choice: "acme/base#default", confidence: 0.9 } } }),
    ...overrides,
  })

describe("parseCandidates", () => {
  test("accepts provider/model strings, first slash splits", () => {
    expect(parseCandidates(["openrouter/anthropic/claude-x", "acme/fast"])).toEqual([
      { providerID: "openrouter", modelID: "anthropic/claude-x" },
      { providerID: "acme", modelID: "fast" },
    ])
  })

  test("accepts objects with optional labels, drops garbage", () => {
    expect(
      parseCandidates([
        { providerID: "acme", modelID: "fast", label: "cheap" },
        { providerID: "", modelID: "x" },
        { providerID: "acme", modelID: " " },
        "no-slash",
        42,
        null,
      ]),
    ).toEqual([{ providerID: "acme", modelID: "fast", label: "cheap" }])
  })

  test("non-arrays parse to empty", () => {
    expect(parseCandidates(undefined)).toEqual([])
    expect(parseCandidates("acme/fast")).toEqual([])
  })
})

describe("manual-pick lattice", () => {
  const to = { providerID: "acme", id: "base", variant: "high" }
  const from = { providerID: "acme", id: "base", variant: "default" }
  const pin = { to, from }
  const foreign = { to: { providerID: "zeta", id: "flagship" }, from }

  test("own switch matches the pin (order-insensitive variant case)", () => {
    expect(pinMatches({ to: { ...to, variant: "HIGH" }, from }, pin)).toBe(true)
    expect(pinMatches({ to, from }, pin)).toBe(true)
  })

  test("no switch -> go; pin-matched switch -> go; foreign -> stand", () => {
    expect(routeDecision(undefined, pin, "acme/base")).toBe("go")
    expect(routeDecision({ to, from }, pin, "acme/base")).toBe("go")
    expect(routeDecision(foreign, pin, "acme/base")).toBe("stand")
    expect(routeDecision(foreign, undefined, "acme/base")).toBe("stand")
  })

  test("foreign pick back at base -> rearm", () => {
    expect(routeDecision({ to, from }, pin, "acme/base") === "go").toBe(true)
    const userAtBase = { to: { providerID: "acme", id: "base", variant: "medium" }, from }
    expect(routeDecision(userAtBase, undefined, "acme/base")).toBe("rearm")
  })
})

describe("idle resting reset provenance", () => {
  const entry = { providerID: AUTO_PROVIDER, modelID: AUTO_MODEL }
  const pin = { to: { providerID: "acme", id: "fast", variant: "high" }, from: { providerID: AUTO_PROVIDER, id: AUTO_MODEL } }

  test("every switch that leaves an entry records its own pin", () => {
    const exit = entryExitPin(entry, { providerID: "acme", modelID: "fast", variant: "high" })
    expect(exit).toEqual({
      to: { providerID: "acme", id: "fast", variant: "high" },
      from: { providerID: AUTO_PROVIDER, id: AUTO_MODEL },
      entry: { providerID: AUTO_PROVIDER, modelID: AUTO_MODEL },
    })
    // The switch row it produces matches the pin it just wrote - the shape the
    // prompt-time manual-pick lattice reads (the reset itself needs only the
    // pin's target, proven against the live selection).
    expect(pinMatches({ to: exit.to, from: exit.from }, exit)).toBe(true)
    expect(entryExitPin(entry, { providerID: "acme", modelID: "fast", variant: "default" }).to).toEqual({
      providerID: "acme",
      id: "fast",
    })
  })

  test("the pin's target matches the live selection in either ref spelling", () => {
    expect(pinOwnPick({ providerID: "acme", modelID: "fast", variant: "HIGH" }, pin)).toBe(true)
    expect(pinOwnPick({ providerID: "acme", id: "fast", variant: "high" }, pin)).toBe(true)
    expect(pinOwnPick({ providerID: "acme", modelID: "fast" }, { ...pin, to: { providerID: "acme", id: "fast" } })).toBe(
      true,
    )
  })

  test("a manual pick, a variant change or a missing pin is not the plugin's pick", () => {
    expect(pinOwnPick({ providerID: "zeta", modelID: "flagship" }, pin)).toBe(false)
    expect(pinOwnPick({ providerID: "acme", modelID: "fast", variant: "low" }, pin)).toBe(false)
    expect(pinOwnPick({ providerID: "acme", modelID: "fast" }, undefined)).toBe(false)
    expect(pinOwnPick(undefined, pin)).toBe(false)
  })

  test("only a same-model variant mismatch is flagged as drift", () => {
    // Same model, variant dropped or changed: logged so a host that forgot
    // the variant a pin recorded cannot strand a session silently.
    expect(pinVariantDrift({ providerID: "acme", modelID: "fast", variant: "low" }, pin)).toBe(true)
    expect(
      pinVariantDrift({ providerID: "acme", id: "fast" }, { ...pin, to: { providerID: "acme", id: "fast", variant: "high" } }),
    ).toBe(true)
    // A manual model pick stays silent: the reset must not log those.
    expect(pinVariantDrift({ providerID: "zeta", modelID: "flagship" }, pin)).toBe(false)
    // The pin's own pick, in either ref spelling, is no drift at all.
    expect(pinVariantDrift({ providerID: "acme", modelID: "fast", variant: "high" }, pin)).toBe(false)
    expect(pinVariantDrift(undefined, pin)).toBe(false)
  })
})

describe("pair option building", () => {
  test("current levels first, then candidates; default pair for no-variant models", () => {
    const built = buildPairOptions(
      { providerID: "acme", modelID: "base", variant: "default" },
      LEVELS["acme/base"]!,
      [
        { candidate: { providerID: "acme", modelID: "fast", label: "fast" }, levels: LEVELS["acme/fast"]! },
        { candidate: { providerID: "plain", modelID: "litellm" }, levels: [] },
      ],
    )
    expect(built.options.map((o) => o.key)).toEqual([
      "acme/base#none",
      "acme/base#low",
      "acme/base#medium",
      "acme/base#high",
      "acme/fast#none",
      "acme/fast#low",
      "acme/fast#medium",
      "acme/fast#high",
      "plain/litellm#default",
    ])
    expect(built.included).toEqual([
      { providerID: "acme", modelID: "fast", label: "fast" },
      { providerID: "plain", modelID: "litellm" },
    ])
  })

  test("every candidate gets a level before extras consume the cap", () => {
    const many: Array<{ candidate: Candidate; levels: string[] }> = Array.from({ length: 5 }, (_, i) => ({
      candidate: { providerID: "p", modelID: `m${i}` },
      levels: ["low", "medium", "high"],
    }))
    const built = buildPairOptions({ providerID: "c", modelID: "cur", variant: "default" }, ["low", "medium"], many)
    expect(built.options.length).toBeLessThanOrEqual(MAX_OPTIONS)
    // 2 current + 5 reserved levels: every candidate survives with a base
    // level, and the leftover room goes to the earlier candidates' extras.
    expect(built.included.map((c) => c.modelID)).toEqual(["m0", "m1", "m2", "m3", "m4"])
    const levelsOf = (modelID: string): string[] =>
      built.options.filter((o) => o.modelID === modelID).map((o) => o.variant ?? "")
    expect(levelsOf("m0")).toEqual(["low", "medium", "high"])
    expect(levelsOf("m1")).toEqual(["low", "medium", "high"])
    expect(levelsOf("m2")).toEqual(["medium", "low"])
    expect(levelsOf("m3")).toEqual(["medium"])
    expect(levelsOf("m4")).toEqual(["medium"])
  })
})

describe("routableEffortLevels", () => {
  test("drops the host's thinking-off toggle id", () => {
    expect(routableEffortLevels(["none", "thinking", "low", "medium"])).toEqual(["low", "medium"])
    expect(routableEffortLevels(["none"])).toEqual([])
    expect(routableEffortLevels([])).toEqual([])
  })

  test("keeps catalog order and ignores ids that are not effort levels", () => {
    expect(routableEffortLevels(["max", "thinking", "minimal", "high"])).toEqual(["minimal", "high", "max"])
  })
})

describe("model-only option building", () => {
  test("current model first, tier hints ride into criteria", () => {
    const options = buildModelOptions({ providerID: "acme", modelID: "base" }, CANDIDATES, () => "$2.00/Mtok input")
    expect(options.map((o) => o.key)).toEqual(["acme/base", "acme/fast", "zeta/flagship"])
    expect(options[0]!.criteria).toContain("$2.00/Mtok input")
    expect(options[1]!.criteria).toContain("cheap daily-driver model")
  })
})

describe("answer resolution", () => {
  const options = buildPairOptions(
    { providerID: "acme", modelID: "base", variant: "default" },
    ["low", "medium"],
    [{ candidate: CANDIDATES[0]!, levels: ["high"] }],
  ).options

  test("resolves an offered pair", () => {
    expect(resolveRouteAnswer({ choice: "acme/base#low", confidence: 0.9 }, options)).toEqual({
      target: { providerID: "acme", modelID: "base", variant: "low" },
    })
  })

  test("resolves case-insensitively and trimmed", () => {
    expect(resolveRouteAnswer({ choice: "  ACME/FAST#HIGH  " }, options)).toEqual({
      target: { providerID: "acme", modelID: "fast", variant: "high" },
    })
  })

  test("unknown or missing options are errors, never decisions", () => {
    expect(resolveRouteAnswer({ choice: "acme/base#xhigh" }, options)).toHaveProperty("error")
    expect(resolveRouteAnswer({ choice: "" }, options)).toHaveProperty("error")
    expect(resolveRouteAnswer(undefined, options)).toHaveProperty("error")
  })
})

describe("routeTurn: legacy effort flow (model routing off)", () => {
  const config: RouteConfig = { ...PAIR_CONFIG, model: false, candidates: [] }

  test("picks a level and records a variant-only pin", async () => {
    const outcome = await turn(config, {
      judge: async () => ({ answers: { effort: { choice: "high", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toEqual({ providerID: "acme", modelID: "base", variant: "high" })
    expect(outcome.recordPin).toEqual({
      to: { providerID: "acme", id: "base", variant: "high" },
      from: { providerID: "acme", id: "base", variant: "default" },
    })
  })

  test("picking the current variant is a no-op", async () => {
    const outcome = await turn(config, {
      current: { providerID: "acme", modelID: "base", variant: "medium" },
      judge: async () => ({ answers: { effort: { choice: "MEDIUM", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toBeUndefined()
    expect(outcome.recordPin).toBeUndefined()
  })

  test("foreign pick stands down with no decision call; back to Default re-arms", async () => {
    let calls = 0
    const stand = await turn(config, {
      lastSwitch: { to: { providerID: "acme", id: "base", variant: "low" }, from: { providerID: "acme", id: "base" } },
      judge: async () => {
        calls++
        return { answers: {} }
      },
    })
    expect(stand.mode).toBe("stand")
    expect(calls).toBe(0)
    const rearm = await turn(config, {
      lastSwitch: { to: { providerID: "acme", id: "base", variant: "default" }, from: { providerID: "acme", id: "base" } },
    })
    expect(rearm.mode).toBe("rearm")
  })

  test("selecting the virtual auto variant judges instead of standing down", async () => {
    let calls = 0
    const outcome = await turn(config, {
      current: { providerID: "acme", modelID: "base", variant: "auto" },
      lastSwitch: { to: { providerID: "acme", id: "base", variant: "auto" }, from: { providerID: "acme", id: "base" } },
      judge: async () => {
        calls++
        return { answers: { effort: { choice: "high", confidence: 0.9 } } }
      },
    })
    expect(calls).toBe(1)
    expect(outcome.mode).toBe("effort")
    expect(outcome.switchTo).toEqual({ providerID: "acme", modelID: "base", variant: "high" })
  })

  test("malformed answers keep the current variant", async () => {
    const outcome = await turn(config, {
      judge: async () => ({ answers: { effort: { choice: "banana", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toBeUndefined()
    expect(outcome.logs.some((l: string) => l.includes("uninterpretable"))).toBe(true)
    // An answers-carrying but unusable reply is not an API fault - only a
    // failed call (throw, no-answer body) surfaces one.
    expect(outcome.apiFaults).toBeUndefined()
  })

  test("effort judge failure keeps the level and carries the API fault", async () => {
    const outcome = await turn(config, {
      current: { providerID: "acme", modelID: "base", variant: "medium" },
      judge: async () => {
        throw new Error("decision: 401 - credential rejected")
      },
    })
    expect(outcome.errors.some((line: string) => line.includes("effort: judge failed"))).toBe(true)
    expect(outcome.apiFaults).toEqual(["decision: 401 - credential rejected"])
  })
})

describe("routeTurn: pair mode (effort + model)", () => {
  test("digest is wrapped into the state and scrubbed", async () => {
    const seen: unknown[] = []
    await turn(PAIR_CONFIG, {
      digest: "token-sk_[redacted] RECENT HEAVY WORK",
      judge: async (_questions: unknown, state: unknown) => {
        seen.push(state)
        return { answers: { route: { choice: "acme/base#default", confidence: 0.9 } } }
      },
      scrub: (t: string) => t.replaceAll("sk_", "REDACTED_"),
    })
    const text = JSON.stringify(seen)
    expect(text).toContain("<recent-context>")
    expect(text).toContain("token-REDACTED_")
    expect(text).toContain("RECENT HEAVY WORK")
  })

  test("no digest keeps the prompt-only state", async () => {
    const seen: unknown[] = []
    await turn(PAIR_CONFIG, {
      judge: async (_questions: unknown, state: unknown) => {
        seen.push(state)
        return { answers: { route: { choice: "acme/base#default", confidence: 0.9 } } }
      },
    })
    const text = JSON.stringify(seen)
    expect(text).not.toContain("<recent-context>")
  })

  test("routes to a candidate model+level and records the pin", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      judge: async () => ({ answers: { route: { choice: "zeta/flagship#high", confidence: 0.9 } } }),
    })
    expect(outcome.mode).toBe("pair")
    expect(outcome.switchTo).toEqual({ providerID: "zeta", modelID: "flagship", variant: "high" })
    expect(outcome.recordPin).toEqual({
      to: { providerID: "zeta", id: "flagship", variant: "high" },
      from: { providerID: "acme", id: "base", variant: "default" },
    })
  })

  test("picking the current pair is a silent keep", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      current: { providerID: "acme", modelID: "base", variant: "medium" },
      judge: async () => ({ answers: { route: { choice: "acme/base#medium", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toBeUndefined()
    expect(outcome.recordPin).toBeUndefined()
    expect(outcome.logs).toEqual([])
  })

  test("low confidence keeps the session as-is (no revert)", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      judge: async () => ({ answers: { route: { choice: "zeta/flagship#high", confidence: 0.4 } } }),
    })
    expect(outcome.switchTo).toBeUndefined()
    expect(outcome.logs.some((l: string) => l.includes("uncertain"))).toBe(true)
  })

  test("own switch + judge failure reverts to base", async () => {
    const routed = { providerID: "zeta", id: "flagship", variant: "xhigh" }
    const origin = { providerID: "acme", id: "base", variant: "default" }
    const outcome = await turn(PAIR_CONFIG, {
      current: { providerID: "zeta", modelID: "flagship", variant: "xhigh" },
      pin: { to: routed, from: origin },
      lastSwitch: { to: routed, from: origin },
      base: { providerID: "acme", modelID: "base", variant: "default" },
      judge: async () => {
        throw new Error("endpoint down")
      },
    })
    expect(outcome.switchTo).toEqual({ providerID: "acme", modelID: "base" }) // "default" variant drops out
    expect(outcome.recordPin).toEqual({
      to: { providerID: "acme", id: "base" },
      from: { providerID: "zeta", id: "flagship", variant: "xhigh" },
    })
    expect(outcome.errors.some((l: string) => l.includes("reverting to acme/base"))).toBe(true)
  })

  test("judge failure at base never switches and carries the API fault", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      judge: async () => {
        throw new Error("endpoint down")
      },
    })
    expect(outcome.switchTo).toBeUndefined()
    expect(outcome.recordPin).toBeUndefined()
    expect(outcome.apiFaults).toEqual(["endpoint down"])
  })

  test("judge failure without an own switch never switches", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      lastSwitch: { to: { providerID: "user", id: "pick", variant: "high" }, from: { providerID: "acme", id: "base" } },
      judge: async () => {
        throw new Error("endpoint down")
      },
    })
    // The foreign pick stands down before decision is even reached - no judge call,
    // no API fault.
    expect(outcome.mode).toBe("stand")
    expect(outcome.apiFaults).toBeUndefined()
  })

  test("a reply without answers is an API fault that reverts to base", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      judge: async () => ({}),
    })
    expect(outcome.errors.some((line: string) => line.includes("malformed response"))).toBe(true)
    expect(outcome.apiFaults).toEqual(["[decision] route: malformed response (no answers)"])
  })

  test("uninterpretable pair answers are failures, reverting an own switch", async () => {
    const routed = { providerID: "zeta", id: "flagship", variant: "xhigh" }
    const origin = { providerID: "acme", id: "base", variant: "default" }
    const outcome = await turn(PAIR_CONFIG, {
      current: { providerID: "zeta", modelID: "flagship", variant: "xhigh" },
      pin: { to: routed, from: origin },
      lastSwitch: { to: routed, from: origin },
      base: { providerID: "acme", modelID: "base", variant: "default" },
      judge: async () => ({ answers: { route: { choice: "nope#nope", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toEqual({ providerID: "acme", modelID: "base" })
  })

  test("back at base re-arms and judges normally", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      lastSwitch: { to: { providerID: "acme", id: "base", variant: "high" }, from: { providerID: "zeta", id: "flagship" } },
      judge: async () => ({ answers: { route: { choice: "acme/base#low", confidence: 0.9 } } }),
    })
    expect(outcome.mode).toBe("pair")
    expect(outcome.switchTo).toEqual({ providerID: "acme", modelID: "base", variant: "low" })
  })
})

describe("routeTurn: model-only mode (effort off)", () => {
  test("keeps the current model when decision says so", async () => {
    const outcome = await turn(MODEL_CONFIG, {
      judge: async () => ({ answers: { route: { choice: "acme/base", confidence: 0.9 } } }),
    })
    expect(outcome.mode).toBe("model")
    expect(outcome.switchTo).toBeUndefined()
  })

  test("switches to candidates without forcing a variant", async () => {
    const outcome = await turn(MODEL_CONFIG, {
      judge: async () => ({ answers: { route: { choice: "zeta/flagship", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toEqual({ providerID: "zeta", modelID: "flagship" })
    expect(outcome.recordPin).toEqual({
      to: { providerID: "zeta", id: "flagship" },
      from: { providerID: "acme", id: "base", variant: "default" },
    })
  })
})

describe("scrub and state hygiene", () => {
  test("prompts are scrubbed before judging", async () => {
    const seen: string[] = []
    await turn(PAIR_CONFIG, {
      prompt: "run deploy with API_KEY=sk-abc123def456ghi789jkl012 please",
      scrub: (t: string) => t.replace(/sk-\w+/, "[REDACTED]"),
      judge: async (_q, state) => {
        seen.push(String(state))
        return { answers: { route: { choice: "acme/base", confidence: 0.9 } } }
      },
    })
    expect(seen[0]).toContain("[REDACTED]")
    expect(seen[0]).not.toContain("sk-abc123")
  })
})

describe("candidate model facts", () => {
  const FACTS = new Map<string, { providerID: string; modelID: string; contextTokens?: number }>([
    ["acme/base", { providerID: "acme", modelID: "base", contextTokens: 128_000 }],
    ["zeta/flagship", { providerID: "zeta", modelID: "flagship", contextTokens: 1_000_000 }],
  ])
  const factsOf = (providerID: string, modelID: string) => FACTS.get(`${providerID}/${modelID}`)

  test("the block rides after the state and lists each model once", async () => {
    const seen: string[] = []
    await turn(PAIR_CONFIG, {
      digest: "RECENT HEAVY WORK",
      facts: factsOf,
      judge: async (_q: unknown, state: unknown) => {
        seen.push(String(state))
        return { answers: { route: { choice: "acme/base#default", confidence: 0.9 } } }
      },
    })
    const state = seen.join("")
    expect(state).toContain("<recent-context>")
    expect(state.indexOf("<candidate-models>")).toBeGreaterThan(state.indexOf("</recent-context>"))
    expect(state.match(/- acme\/base:/g)?.length).toBe(1)
    expect(state.match(/- zeta\/flagship:/g)?.length).toBe(1)
  })

  test("no facts callback keeps the state exactly as before", async () => {
    const seen: string[] = []
    await turn(PAIR_CONFIG, {
      judge: async (_q: unknown, state: unknown) => {
        seen.push(String(state))
        return { answers: { route: { choice: "acme/base#default", confidence: 0.9 } } }
      },
    })
    expect(seen.join("")).not.toContain("<candidate-models>")
  })

  test("facts cannot reintroduce unscrubbed prompt text", async () => {
    const seen: string[] = []
    await turn(MODEL_CONFIG, {
      prompt: "use token sk_live_123",
      scrub: (t: string) => t.replaceAll("sk_live_123", "[redacted]"),
      facts: (p: string, m: string) => ({ providerID: p, modelID: m, contextTokens: 128_000 }),
      judge: async (_q: unknown, state: unknown) => {
        seen.push(String(state))
        return { answers: { route: { choice: "acme/base", confidence: 0.9 } } }
      },
    })
    expect(seen.join("")).toContain("<candidate-models>")
    expect(seen.join("")).not.toContain("sk_live_123")
  })
})

// ---------------------------------------------------------------------------
// Offline fixtures: one scripted judge reply per prompt, asserting the resolved
// (model, level). The mock encodes the pick itself - these pin the wiring end
// to end (options -> answer -> switch + pin) so a live-decision eval only has to
// swap the judge.
// ---------------------------------------------------------------------------

const FIXTURES: Array<{ prompt: string; pick: string }> = [
  { prompt: "rename the variable x to y in config.ts", pick: "acme/base#low" },
  { prompt: "what does the env var NODE_ENV default to?", pick: "acme/base#none" },
  { prompt: "please fix the flaky CI test in the release pipeline", pick: "acme/base#medium" },
  { prompt: "refactor storage into a repository layer across the codebase", pick: "acme/fast#medium" },
  { prompt: "debug why the websocket drops under load; be careful, prod depends on it", pick: "zeta/flagship#xhigh" },
  { prompt: "design the new compaction storage engine and write the RFC", pick: "zeta/flagship#high" },
  { prompt: "add a comment above this function", pick: "acme/fast#none" },
  { prompt: "run the tests and report failures", pick: "acme/fast#low" },
  { prompt: "migrate us off the deprecated SDK before Friday; the whole deploy depends on it", pick: "zeta/flagship#xhigh" },
  { prompt: "summarize what changed in this session", pick: "acme/base#low" },
  { prompt: "trace the deadlock in the scheduler and propose a fix", pick: "zeta/flagship#high" },
  { prompt: "update the README to document the new options", pick: "acme/base#low" },
]

describe("offline routing fixtures", () => {
  for (const fixture of FIXTURES) {
    test(`"${fixture.prompt.slice(0, 40)}" resolves to ${fixture.pick}`, async () => {
      const outcome = await turn(PAIR_CONFIG, {
        prompt: fixture.prompt,
        judge: async () => ({ answers: { route: { choice: fixture.pick, confidence: 0.9 } } }),
      })
      const [modelPart = "", variant] = fixture.pick.split("#")
      const slash = modelPart.indexOf("/")
      expect(outcome.switchTo).toEqual({
        providerID: modelPart.slice(0, slash),
        modelID: modelPart.slice(slash + 1),
        ...(variant ? { variant } : {}),
      })
      expect(outcome.recordPin).toBeDefined()
    })
  }
})

// ---------------------------------------------------------------------------
// Dynamic routing sources (route.sources): parsing + usage ranking.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Auto pseudo-model entry (route.autoModel): pure-logic wiring fixtures.
// ---------------------------------------------------------------------------

describe("auto pseudo-model entry", () => {
  const AUTO = { providerID: "system-one", modelID: "auto" }
  const AUTO_CURRENT = { providerID: "system-one", modelID: "auto", variant: "default" }

  test("auto entry: options are candidate pairs only (no stay-on-auto choice)", async () => {
    const criteriaKeys: string[] = []
    await turn(PAIR_CONFIG, {
      current: AUTO_CURRENT,
      autoEntry: AUTO,
      levelsFor: async (p, m) => (p === "system-one" ? [] : (LEVELS[`${p}/${m}`] ?? [])),
      judge: async (questions: any) => {
        criteriaKeys.push(...Object.keys(questions[0].criteria))
        return { answers: { route: { choice: "acme/fast#low", confidence: 0.9 } } }
      },
    })
    expect(criteriaKeys).toEqual([
      "acme/fast#none",
      "acme/fast#low",
      "acme/fast#medium",
      "acme/fast#high",
      "zeta/flagship#medium",
      "zeta/flagship#high",
      "zeta/flagship#xhigh",
    ])
  })

  test("auto entry: pick switches to the pair, pin from the entry", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      current: AUTO_CURRENT,
      autoEntry: AUTO,
      base: AUTO,
      levelsFor: async (p, m) => (p === "system-one" ? [] : (LEVELS[`${p}/${m}`] ?? [])),
      judge: async () => ({ answers: { route: { choice: "zeta/flagship#high", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toEqual({ providerID: "zeta", modelID: "flagship", variant: "high" })
    expect(outcome.recordPin).toEqual({
      to: { providerID: "zeta", id: "flagship", variant: "high" },
      from: { providerID: "system-one", id: "auto", variant: "default" },
    })
  })

  test("mid-loop judge failure keeps the pick (never reverts back to auto)", async () => {
    const last = {
      to: { providerID: "zeta", id: "flagship", variant: "high" },
      from: { providerID: "system-one", id: "auto" },
    }
    const outcome = await turn(PAIR_CONFIG, {
      current: { providerID: "zeta", modelID: "flagship", variant: "high" },
      autoEntry: AUTO,
      base: AUTO,
      lastSwitch: last,
      pin: last,
      judge: async () => {
        throw new Error("boom")
      },
    })
    expect(outcome.mode).toBe("model")
    expect(outcome.switchTo).toBeUndefined()
    expect(outcome.errors.some((e: string) => e.includes("boom"))).toBe(true)
  })

  test("at the entry, judge failure keeps auto (adapter decides about fallback)", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      current: AUTO_CURRENT,
      autoEntry: AUTO,
      base: AUTO,
      judge: async () => {
        throw new Error("boom")
      },
    })
    expect(outcome.mode).toBe("model")
    expect(outcome.switchTo).toBeUndefined()
  })

  test("a session parked on a real model is still judged as the auto entry, not as current", async () => {
    const criteriaKeys: string[] = []
    await turn(PAIR_CONFIG, {
      current: { providerID: "acme", modelID: "base", variant: "low" },
      autoEntry: AUTO,
      base: AUTO,
      levelsFor,
      judge: async (questions: any) => {
        criteriaKeys.push(...Object.keys(questions[0].criteria))
        return { answers: { route: { choice: "acme/fast#low", confidence: 0.9 } } }
      },
    })
    expect(criteriaKeys).toEqual([
      "acme/fast#none",
      "acme/fast#low",
      "acme/fast#medium",
      "acme/fast#high",
      "zeta/flagship#medium",
      "zeta/flagship#high",
      "zeta/flagship#xhigh",
    ])
  })
})

describe("auto and auto-review entries", () => {
  const entries = [
    { providerID: AUTO_PROVIDER, modelID: AUTO_MODEL },
    { providerID: AUTO_PROVIDER, modelID: AUTO_REVIEW_MODEL },
  ]

  test("entry matching is exact, never by provider alone", () => {
    expect(pseudoEntryFor(entries, { providerID: AUTO_PROVIDER, id: AUTO_MODEL })?.modelID).toBe(AUTO_MODEL)
    expect(pseudoEntryFor(entries, { providerID: AUTO_PROVIDER, id: AUTO_REVIEW_MODEL })?.modelID).toBe(
      AUTO_REVIEW_MODEL,
    )
    expect(pseudoEntryFor(entries, { providerID: AUTO_PROVIDER, id: "something-else" })).toBeNull()
    expect(pseudoEntryFor(entries, { providerID: "acme", id: AUTO_MODEL })).toBeNull()
  })

  test("review pool never contains a model from the auto pool", () => {
    const autoPool: Candidate[] = [
      { providerID: "acme", modelID: "fast" },
      { providerID: "zeta", modelID: "flagship" },
    ]
    const reviewPool: Candidate[] = [
      { providerID: "acme", modelID: "fast" },
      { providerID: "review", modelID: "deep" },
    ]
    expect(withoutSharedPool(reviewPool, autoPool)).toEqual([{ providerID: "review", modelID: "deep" }])
  })

  test("review criteria replace the cost-first auto criteria", async () => {
    let instructions = ""
    let state = ""
    await turn(PAIR_CONFIG, {
      review: true,
      judge: async (questions: any, judgedState: any) => {
        instructions = questions[0].instructions
        state = String(judgedState)
        return { answers: { route: { choice: "acme/fast#low", confidence: 0.9 } } }
      },
    })
    expect(instructions).toContain("REVIEW turn")
    expect(instructions).toContain("Prioritize correctness")
    expect(state).toContain("review routing entry")
  })

  test("model-only review routing also uses review criteria", async () => {
    let instructions = ""
    await turn(MODEL_CONFIG, {
      review: true,
      judge: async (questions: any) => {
        instructions = questions[0].instructions
        return { answers: { route: { choice: "acme/base", confidence: 0.9 } } }
      },
    })
    expect(instructions).toContain("REVIEW turn")
    expect(instructions).toContain("Prioritize correctness")
  })
})

// ---------------------------------------------------------------------------
// parseRouteSources: dynamic candidate sources (favorites + shared pool).
// ---------------------------------------------------------------------------

describe("parseRouteSources", () => {
  test("everything is off by default and for malformed shapes", () => {
    for (const raw of [undefined, null, true, "x", 7, [], {}]) {
      const cfg = parseRouteSources(raw)
      expect(cfg.favorites).toBe(false)
      expect(cfg.pool).toBe("auto")
    }
  })

  test("favorites only turns on with an explicit true", () => {
    expect(parseRouteSources({ favorites: true }).favorites).toBe(true)
    expect(parseRouteSources({ favorites: "yes" }).favorites).toBe(false)
    expect(parseRouteSources({ favorites: 1 }).favorites).toBe(false)
  })

  test("a stale opencode source is ignored", () => {
    expect(parseRouteSources({ opencode: true }).favorites).toBe(false)
    expect(parseRouteSources({ opencode: { plan: "go", local: true } }).favorites).toBe(false)
    expect(parseRouteSources({ opencode: { plan: "go", local: true } }).pool).toBe("auto")
  })

  test("pool selects the Console pool", () => {
    expect(parseRouteSources({ pool: true }).pool).toBe("on")
    expect(parseRouteSources({ pool: false }).pool).toBe("off")
    expect(parseRouteSources({ pool: "auto" }).pool).toBe("auto")
    expect(parseRouteSources({ pool: "yes" }).pool).toBe("off")
  })

  test("an object inlines this entry's cut over the kind defaults", () => {
    const cfg = parseRouteSources({ pool: { strong: 2 } }, "review")
    expect(cfg.pool).toBe("own")
    expect(cfg.poolConfig).toEqual({ ...DEFAULT_POOL_SPLITS.review, strong: 2 })
    expect(parseRouteSources({ pool: {} }).poolConfig).toEqual(DEFAULT_POOL_SPLITS.default)
    expect(parseRouteSources({ pool: 7 }).pool).toBe("auto")
    expect(parseRouteSources({ pool: 7 }).poolConfig).toBeNull()
  })

  test("pool and favorites compose independently", () => {
    const cfg = parseRouteSources({ favorites: true, pool: false })
    expect(cfg.favorites).toBe(true)
    expect(cfg.pool).toBe("off")
  })
})

// ---------------------------------------------------------------------------
// Session availability gate for routing candidates (catalog-flag based).
// ---------------------------------------------------------------------------

describe("isAvailableModel", () => {
  test("healthy active entries pass", () => {
    expect(isAvailableModel({ enabled: true, status: "active" })).toBe(true)
    // Older catalogs may omit both flags - fail open.
    expect(isAvailableModel({})).toBe(true)
  })

  test("explicitly disabled or deprecated entries fail", () => {
    expect(isAvailableModel({ enabled: false, status: "active" })).toBe(false)
    expect(isAvailableModel({ enabled: true, status: "deprecated" })).toBe(false)
    expect(isAvailableModel({ enabled: true, status: "Disabled" })).toBe(false)
    expect(isAvailableModel({ enabled: true, status: "retired" })).toBe(false)
    expect(isAvailableModel({ enabled: true, status: "active", time: { released: 123, deprecated: 456 } })).toBe(false)
  })

  test("statuses fail open, non-entries fail closed", () => {
    for (const status of ["beta", "preview", "experimental", "stable", ""]) {
      expect(isAvailableModel({ enabled: true, status })).toBe(true)
    }
    expect(isAvailableModel(null)).toBe(false)
    expect(isAvailableModel(undefined)).toBe(false)
    expect(isAvailableModel("active")).toBe(false)
  })
})

describe("enabledProvidersOf", () => {
  test("keeps every non-disabled provider of a V2 registry list", () => {
    const registry = {
      data: [
        { id: "local", name: "Local", activation: "enabled" },
        { id: "opencode", name: "OpenCode", activation: "auto" },
        { id: "anthropic", name: "Anthropic", activation: "disabled" },
      ],
    }
    expect(enabledProvidersOf(registry)).toEqual(new Set(["local", "opencode"]))
  })

  test("absent means denied: an id the registry drops is not in the set", () => {
    // enabled_providers: ["local"] removes every other provider entirely.
    expect(enabledProvidersOf([{ id: "local", activation: "enabled" }])).toEqual(new Set(["local"]))
  })

  test("a record-shaped registry reads the same", () => {
    expect(
      enabledProvidersOf({ opencode: { id: "opencode", activation: "auto" } }),
    ).toEqual(new Set(["opencode"]))
  })

  test("undecidable shapes fail open", () => {
    // No entries, or the 2.0.x shape without `activation`: the registry
    // decides nothing and the model catalog stays the only gate.
    expect(enabledProvidersOf(undefined)).toBeUndefined()
    expect(enabledProvidersOf({ data: [] })).toBeUndefined()
    expect(enabledProvidersOf([{ id: "munito" }])).toBeUndefined()
    expect(enabledProvidersOf({ munito: { id: "munito" } })).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Emergency fallback: the last real model a session actually ran, used to
// guarantee the auto entry is never the platform of an actual turn.
// ---------------------------------------------------------------------------

describe("emergencyRealModel", () => {
  const PSEUDO = "opencode-decisions"

  test("prefers the pin's parked-from ref (id spelling drops default variant)", () => {
    const rows = [{ type: "model-switched", model: { providerID: "zeta", id: "flagship" } }]
    expect(
      emergencyRealModel(rows, PSEUDO, {
        to: { providerID: PSEUDO, id: "auto" },
        from: { providerID: "acme", id: "base", variant: "default" },
      }),
    ).toEqual({ providerID: "acme", modelID: "base" })
  })

  test("keeps non-default pin variants", () => {
    expect(
      emergencyRealModel([], PSEUDO, {
        to: { providerID: PSEUDO, id: "auto" },
        from: { providerID: "delta", id: "zai-org/glm-5.3-flash", variant: "medium" },
      }),
    ).toEqual({ providerID: "delta", modelID: "zai-org/glm-5.3-flash", variant: "medium" })
  })

  test("drops the virtual auto variant from emergency targets", () => {
    const rows = [{ type: "model-switched", model: { providerID: "acme", id: "fast", variant: "auto" } }]
    expect(emergencyRealModel(rows, PSEUDO, null)).toEqual({ providerID: "acme", modelID: "fast" })
    expect(
      emergencyRealModel([], PSEUDO, {
        to: { providerID: PSEUDO, id: "auto" },
        from: { providerID: "acme", id: "fast", variant: "auto" },
      }),
    ).toEqual({ providerID: "acme", modelID: "fast" })
  })

  test("skips a pin parked from the pseudo form itself, falls back to rows", () => {
    // Defensive re-park chains can store the entry as the from-ref; the
    // newest real switch row is then the truth.
    const rows = [
      { type: "user", text: "why" },
      { type: "model-switched", model: { providerID: PSEUDO, id: "auto" }, previous: { providerID: "old", id: "gone" } },
      { info: { type: "model-switched", model: { providerID: "acme", id: "fast", variant: "high" } } },
    ]
    expect(emergencyRealModel(rows, PSEUDO, { to: { providerID: PSEUDO, id: "auto" }, from: { providerID: PSEUDO, id: "auto" } })).toEqual({
      providerID: "acme",
      modelID: "fast",
      variant: "high",
    })
  })

  test("scans newest-first and ignores non-switch rows and pseudo targets", () => {
    const rows = [
      { type: "assistant" },
      { type: "model-switched", model: { providerID: "acme", id: "fast" } },
      { type: "model-switched", model: { providerID: PSEUDO, id: "auto" } },
    ]
    expect(emergencyRealModel(rows, PSEUDO, null)).toEqual({ providerID: "acme", modelID: "fast" })
  })

  test("with an allowed pool, only a pool member is restored", () => {
    const rows = [
      { type: "model-switched", model: { providerID: "acme", id: "fast" } },
      { type: "model-switched", model: { providerID: "zeta", id: "gone" } },
    ]
    const pool = new Set(["acme/fast"])
    expect(emergencyRealModel(rows, PSEUDO, null, pool)).toEqual({ providerID: "acme", modelID: "fast" })
    expect(emergencyRealModel(rows, PSEUDO, null, new Set(["acme/other"]))).toBeUndefined()
    expect(emergencyRealModel(rows, PSEUDO, null, new Set())).toBeUndefined()
  })

  test("an allowed pool also filters the pin's parked-from ref", () => {
    const pin = { to: { providerID: PSEUDO, id: "auto" }, from: { providerID: "zeta", id: "gone" } }
    const rows = [{ type: "model-switched", model: { providerID: "acme", id: "fast" } }]
    expect(emergencyRealModel(rows, PSEUDO, pin, new Set(["acme/fast"]))).toEqual({ providerID: "acme", modelID: "fast" })
  })

  test("a provider the host no longer serves is never an emergency target", () => {
    const rows = [{ type: "model-switched", model: { providerID: "acme", id: "fast" } }]
    const pin = { to: { providerID: PSEUDO, id: "auto" }, from: { providerID: "acme", id: "fast" } }
    expect(emergencyRealModel(rows, PSEUDO, pin, undefined, new Set(["zeta"]))).toBeUndefined()
    expect(emergencyRealModel(rows, PSEUDO, pin, undefined, new Set(["acme"]))).toEqual({
      providerID: "acme",
      modelID: "fast",
    })
  })

  test("undefined when nothing real is known and accepts both ref spellings", () => {
    expect(emergencyRealModel([], PSEUDO, null)).toBeUndefined()
    expect(emergencyRealModel([], PSEUDO, { to: { providerID: PSEUDO, id: "auto" }, from: { providerID: PSEUDO, id: "auto" } })).toBeUndefined()
    expect(
      emergencyRealModel([{ type: "model-switched", model: { providerID: "acme", modelID: "fast" } }], PSEUDO),
    ).toEqual({ providerID: "acme", modelID: "fast" })
    expect(emergencyRealModel([], PSEUDO, undefined)).toBeUndefined()
  })
})

describe("parseEffortMode", () => {
  test("defaults to pair mode", () => {
    expect(parseEffortMode(undefined)).toBe("pair")
    expect(parseEffortMode("pair")).toBe("pair")
    expect(parseEffortMode("bogus")).toBe("pair")
  })

  test("accepts the string modes", () => {
    expect(parseEffortMode("always")).toBe("always")
    expect(parseEffortMode("off")).toBe("off")
  })
})

describe("resolveEffortMode", () => {
  test("defaults to pair without a warning", () => {
    expect(resolveEffortMode(undefined)).toEqual({ mode: "pair" })
    expect(resolveEffortMode({})).toEqual({ mode: "pair" })
  })

  test("mode wins over the deprecated auto flag", () => {
    expect(resolveEffortMode({ mode: "off", auto: true })).toEqual({ mode: "off" })
    expect(resolveEffortMode({ mode: "always", auto: false })).toEqual({ mode: "always" })
  })

  test("an unknown mode falls back to pair and warns", () => {
    expect(resolveEffortMode({ mode: "alwyas" })).toEqual({
      mode: "pair",
      warning: `"mode" must be "pair", "always", or "off" - using "pair"`,
    })
  })

  test("legacy auto maps when mode is absent", () => {
    expect(resolveEffortMode({ auto: true })).toEqual({ mode: "always" })
    expect(resolveEffortMode({ auto: false })).toEqual({ mode: "off" })
  })
})

describe("effortModeFromLegacy", () => {
  test("maps the deprecated effort.auto boolean", () => {
    expect(effortModeFromLegacy(true)).toBe("always")
    expect(effortModeFromLegacy(false)).toBe("off")
    expect(effortModeFromLegacy(undefined)).toBeUndefined()
  })
})

describe("effortRoutingEnabled", () => {
  test("pair routes effort on entry turns only", () => {
    expect(effortRoutingEnabled("pair", true)).toBe(true)
    expect(effortRoutingEnabled("pair", false)).toBe(false)
  })

  test("always routes effort everywhere", () => {
    expect(effortRoutingEnabled("always", true)).toBe(true)
    expect(effortRoutingEnabled("always", false)).toBe(true)
  })

  test("off opts every turn out", () => {
    expect(effortRoutingEnabled("off", true)).toBe(false)
    expect(effortRoutingEnabled("off", false)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Prompt-cache stickiness: the model's declared TTL (or the plugin fallback)
// holds a model switch while the cache is still expected to be alive.
// ---------------------------------------------------------------------------

describe("parseCacheTtl", () => {
  test("models.dev duration strings become milliseconds", () => {
    expect(parseCacheTtl("5m")).toBe(300_000)
    expect(parseCacheTtl("1h")).toBe(3_600_000)
    expect(parseCacheTtl("24h")).toBe(86_400_000)
    expect(parseCacheTtl("1500ms")).toBe(1_500)
    expect(parseCacheTtl("2 s")).toBe(2_000)
  })

  test("numbers are milliseconds; junk and negatives fail closed", () => {
    expect(parseCacheTtl(0)).toBe(0)
    expect(parseCacheTtl(800)).toBe(800)
    for (const raw of [undefined, null, true, "x", "5", "5w", "-5m", Number.NaN, -1])
      expect(parseCacheTtl(raw)).toBeUndefined()
  })
})

describe("parseCacheTtlOption", () => {
  test("absent keeps the five-minute default, zero disables", () => {
    expect(parseCacheTtlOption(undefined).ms).toBe(CACHE_TTL_MS_DEFAULT)
    expect(parseCacheTtlOption(0).ms).toBe(0)
    expect(parseCacheTtlOption("1h").ms).toBe(3_600_000)
  })

  test("malformed keeps the default and warns", () => {
    const parsed = parseCacheTtlOption("soon")
    expect(parsed.ms).toBe(CACHE_TTL_MS_DEFAULT)
    expect(parsed.warning).toContain("not a duration")
  })
})

describe("providerCacheTtlMs", () => {
  test("compiled defaults come from provider documentation", () => {
    expect(providerCacheTtlMs("openai")).toBe(1_800_000)
    expect(providerCacheTtlMs("anthropic")).toBe(300_000)
  })

  test("providers without a published default fall through to the option", () => {
    for (const id of ["google", "deepseek", "munito", "mistral", "opencode", "opencode-go", ""])
      expect(providerCacheTtlMs(id)).toBeUndefined()
  })
})

describe("lastCacheTouch / cacheAlive", () => {
  const current = { providerID: "acme", modelID: "base" }

  test("reads the newest cache-touching assistant turn on the current model", () => {
    const rows = [
      {
        type: "assistant",
        providerID: "acme",
        modelID: "base",
        time: { created: 1_000 },
        content: [{ type: "step-finish", tokens: { cache: { read: 0, write: 900 } } }],
      },
      {
        type: "assistant",
        providerID: "acme",
        modelID: "base",
        time: { created: 9_000 },
        content: [{ type: "step-finish", tokens: { cache: { read: 120, write: 0 } } }],
      },
    ]
    expect(lastCacheTouch(rows, current)).toBe(9_000)
    expect(cacheAlive(rows, current, 5_000, 0, 10_000)).toBe(true)
    expect(cacheAlive(rows, current, 5_000, 0, 20_000)).toBe(false)
  })

  test("flat OpenCode 2.5.1 assistant rows carry model, time and tokens at top level", () => {
    const rows = [
      {
        type: "assistant",
        model: { providerID: "acme", id: "base" },
        time: { created: 4_000 },
        tokens: { cache: { read: 25, write: 0 }, input: 300 },
      },
    ]
    expect(lastCacheTouch(rows, current)).toBe(4_000)
    expect(cacheAlive(rows, current, 5_000, 0, 8_000)).toBe(true)
  })

  test("wrapped info rows and message-level token shapes work too", () => {
    const rows = [
      {
        info: {
          role: "assistant",
          model: { providerID: "acme", id: "base" },
          time: { created: 500 },
          tokens: { cache: { read: 30, write: 0 } },
        },
      },
    ]
    expect(lastCacheTouch(rows, current)).toBe(500)
  })

  test("wrapped rows carry step-finish parts beside info", () => {
    const rows = [
      {
        info: {
          role: "assistant",
          model: { providerID: "acme", id: "base" },
          time: { created: 500 },
        },
        parts: [{ type: "step-finish", tokens: { cache: { read: 40, write: 0 } } }],
      },
    ]
    expect(lastCacheTouch(rows, current)).toBe(500)
  })

  test("a multi-step row anchors at the newest cache-touching step's own time", () => {
    const rows = [
      {
        type: "assistant",
        providerID: "acme",
        modelID: "base",
        time: { created: 1_000 },
        content: [
          { type: "step-finish", tokens: { cache: { write: 100 } } },
          { type: "step-finish", time: { created: 4_000 }, tokens: { cache: { read: 30 } } },
          { type: "step-finish", time: { created: 6_000 }, tokens: { cache: { read: 0, write: 0 } } },
        ],
      },
    ]
    // The 6,000 step touches nothing, so the 4,000 read is the anchor.
    expect(lastCacheTouch(rows, current)).toBe(4_000)
    // 4,000 ms after the 4,000 anchor: alive, though the row-creation
    // anchor (1,000) would have expired under the same 5,000 ms TTL.
    expect(cacheAlive(rows, current, 5_000, 0, 8_000)).toBe(true)
  })

  test("a different model, no cache usage, or a disabled TTL is cold", () => {
    const rows = [
      {
        type: "assistant",
        providerID: "zeta",
        modelID: "flagship",
        time: { created: 9_000 },
        content: [{ type: "step-finish", tokens: { cache: { read: 100, write: 0 } } }],
      },
      { type: "assistant", providerID: "acme", modelID: "base", time: { created: 8_000 }, content: [] },
    ]
    expect(lastCacheTouch(rows, current)).toBeUndefined()
    expect(cacheAlive(rows, current, 5_000, 0, 9_000)).toBe(false)
    expect(cacheAlive([rows[1]!], current, 0, 0, 9_000)).toBe(false)
  })

  test("warming extends an existing entry up to its duration, but cannot create one", () => {
    const touched = [
      {
        type: "assistant",
        providerID: "acme",
        modelID: "base",
        time: { created: 1_000 },
        content: [{ type: "step-finish", tokens: { cache: { read: 10, write: 0 } } }],
      },
    ]
    expect(cacheAlive(touched, current, 5_000, 1_800_000, 999_000)).toBe(true)
    expect(cacheAlive(touched, current, 5_000, 1_800_000, 1_801_500)).toBe(false)
    expect(cacheAlive([], current, 5_000, 1_800_000, 999_000)).toBe(false)
  })

  test("anchors can be supplied from a precomputed touch scan; future anchors fail closed", () => {
    const row = (at: number, cache: { read: number; write: number }) => ({
      type: "assistant",
      providerID: "acme",
      modelID: "base",
      time: { created: at },
      content: [{ type: "step-finish", tokens: { cache } }],
    })
    const rows = [row(1_000, { write: 100, read: 0 }), row(4_000, { read: 90, write: 0 })]
    expect(cacheAlive(rows, current, 5_000, 0, 8_000, 4_000)).toBe(true)
    expect(cacheAlive(rows, current, 5_000, 0, 9_500, 4_000)).toBe(false)
    // A touch dated in the future is a clock fault: fail closed.
    expect(cacheAlive(rows, current, 5_000, 0, 4_000, 70_000)).toBe(false)
  })
})

describe("warmingMsOf", () => {
  test("off, boolean default and per-model duration", () => {
    expect(warmingMsOf(undefined)).toBe(0)
    expect(warmingMsOf(false)).toBe(0)
    expect(warmingMsOf(true)).toBe(1_800_000)
    expect(warmingMsOf({ duration: "1h" })).toBe(3_600_000)
    expect(warmingMsOf({ interval: "auto" })).toBe(1_800_000)
  })
})

describe("cacheHitSamples", () => {
  const current = { providerID: "acme", modelID: "base" }
  const touch = (at: number, cache: { read?: number; write?: number }) => ({
    type: "assistant",
    providerID: "acme",
    modelID: "base",
    time: { created: at },
    content: [{ type: "step-finish", tokens: { cache } }],
  })

  test("a read gap to the previous touch is a proven-alive sample", () => {
    const rows = [
      touch(1_000, { write: 100 }),
      touch(16_000, { read: 90, write: 0 }),
      touch(17_000, { read: 0, write: 20 }),
    ]
    expect(cacheHitSamples(rows, current)).toEqual([15_000])
    expect(lastCacheTouch(rows, current)).toBe(17_000)
  })

  test("every read samples its own gap; writes sample nothing", () => {
    const rows = [
      touch(1_000, { write: 10 }),
      touch(5_000, { read: 5 }),
      touch(6_000, { read: 4 }),
      touch(20_000, { read: 3 }),
    ]
    expect(cacheHitSamples(rows, current)).toEqual([4_000, 1_000, 14_000])
  })

  test("other models and first touches contribute nothing", () => {
    const rows = [
      { type: "assistant", providerID: "acme", modelID: "base", time: { created: 1_000 }, content: [{ type: "step-finish", tokens: { cache: { read: 10, write: 0 } } }] },
      { type: "assistant", providerID: "zeta", modelID: "flagship", time: { created: 2_000 }, content: [] },
      { type: "assistant", providerID: "acme", modelID: "base", time: { created: 3_000 }, content: [{ type: "step-finish", tokens: { cache: { read: 0, write: 5 } } }] },
    ]
    // The acme rows are a write-first sequence: no read ever follows a touch.
    expect(cacheHitSamples(rows, current)).toEqual([])
    expect(cacheHitSamples(rows, { providerID: "zeta", modelID: "flagship" })).toEqual([])
    expect(cacheHitSamples([], current)).toEqual([])
  })

  test("wrapped rows, row-level token fallbacks and NaN guards read like flat rows", () => {
    const rows = [
      {
        info: { role: "assistant", model: { providerID: "acme", id: "base" }, time: { created: 1_000 } },
        parts: [{ type: "step-finish", tokens: { cache: { read: 0, write: 100 } } }],
      },
      // Row-level tokens fallback: anchor at row time, one sample.
      {
        type: "assistant",
        providerID: "acme",
        modelID: "base",
        time: { created: 11_000 },
        tokens: { cache: { read: 50, write: 0 } },
      },
      // NaN and negative cache values contribute nothing.
      {
        type: "assistant",
        providerID: "acme",
        modelID: "base",
        time: { created: 12_000 },
        content: [{ type: "step-finish", tokens: { cache: { read: Number.NaN } } }],
      },
      { type: "assistant", providerID: "acme", modelID: "base", time: { created: 20_000 }, content: [{ type: "step-finish", tokens: { cache: { read: -5, write: 3 } } }] },
      { type: "assistant", providerID: "acme", modelID: "base", time: { created: 30_000 }, content: [{ type: "step-finish", tokens: { cache: { read: 1, write: 0 } } }] },
    ]
    // The 20s row's read+write sums to -2, so the guard drops it entirely
    // and the 30s read measures from the 11s touch.
    expect(cacheHitSamples(rows, current)).toEqual([10_000, 19_000])
  })

  test("multi-step rows sample per step timestamp; untimed steps share the row time", () => {
    const rows = [
      {
        type: "assistant",
        providerID: "acme",
        modelID: "base",
        time: { created: 1_000 },
        content: [
          { type: "step-finish", time: { created: 2_000 }, tokens: { cache: { write: 10 } } },
          { type: "step-finish", time: { created: 9_000 }, tokens: { cache: { read: 8 } } },
        ],
      },
      // Untimed touching step: anchors at the row's creation time.
      {
        type: "assistant",
        providerID: "acme",
        modelID: "base",
        time: { created: 25_000 },
        content: [{ type: "step-finish", tokens: { cache: { read: 7 } } }],
      },
    ]
    expect(cacheHitSamples(rows, current)).toEqual([7_000, 16_000])
  })

  test("a row's time never outranks an explicit step time in the same row", () => {
    const rows = [
      {
        type: "assistant",
        providerID: "acme",
        modelID: "base",
        time: { completed: 40_000 },
        content: [
          { type: "step-finish", time: { created: 10_000 }, tokens: { cache: { write: 5 } } },
          // Untimed step next to an explicit one: no row-time point is added.
          { type: "step-finish", tokens: { cache: { read: 4 } } },
        ],
      },
    ]
    expect(lastCacheTouch(rows, current)).toBe(10_000)
    expect(cacheHitSamples(rows, current)).toEqual([])
  })

  test("a mixed timed/untimed row breaks the sample chain around it", () => {
    const rows = [
      touch(1_000, { write: 100 }),
      {
        // The untimed write resets the cache at an unknown point, so the
        // 20_000 read must not sample across it.
        type: "assistant",
        providerID: "acme",
        modelID: "base",
        time: { created: 5_000 },
        content: [
          { type: "step-finish", tokens: { cache: { write: 5 } } },
          { type: "step-finish", time: { created: 20_000 }, tokens: { cache: { read: 4 } } },
        ],
      },
      touch(25_000, { read: 3 }),
    ]
    // The chain restarts after the break: the 25_000 read samples from the
    // 20_000 touch, not from the 1_000 row.
    expect(cacheHitSamples(rows, current)).toEqual([5_000])
  })

  test("a gap beyond the plausibility ceiling is dropped, not recorded", () => {
    const rows = [
      touch(1_000, { write: 10 }),
      // 86_402_000 ms after the write: above the 24 h ceiling, dropped.
      touch(1_000 + 86_402_000, { read: 9 }),
      touch(1_000 + 86_403_000, { read: 8 }),
    ]
    // The dropped gap resets nothing (the read is still a touch): the next
    // read measures the 1_000 ms since it.
    expect(cacheHitSamples(rows, current)).toEqual([1_000])
  })

  test("mixed-sign cache fields contribute nothing", () => {
    const rows = [
      touch(1_000, { write: 10 }),
      // read: 10, write: -5 passes a naive sum check; the field guard drops it.
      { type: "assistant", providerID: "acme", modelID: "base", time: { created: 5_000 }, content: [{ type: "step-finish", tokens: { cache: { read: 10, write: -5 } } }] },
      { type: "assistant", providerID: "acme", modelID: "base", time: { created: 6_000 }, content: [{ type: "step-finish", tokens: { cache: { read: -5, write: 10 } } }] },
    ]
    expect(cacheHitSamples(rows, current)).toEqual([])
  })
})

describe("effectiveCacheTtl", () => {
  const sources = (over: Partial<Parameters<typeof effectiveCacheTtl>[0]>) => ({
    optionMs: 300_000,
    ...over,
  })

  test("declared settings.cache.ttl wins outright", () => {
    expect(effectiveCacheTtl(sources({ declared: 60_000, providerDefault: 1_800_000, observed: 90_000 }))).toBe(60_000)
  })

  test("the compiled provider default outranks the option, explicit or not", () => {
    expect(effectiveCacheTtl(sources({ providerDefault: 1_800_000 }))).toBe(1_800_000)
    expect(effectiveCacheTtl(sources({ providerDefault: 1_800_000, optionExplicit: true }))).toBe(1_800_000)
  })

  test("measured hits extend the undeclared estimate up to the proof", () => {
    expect(effectiveCacheTtl(sources({ observed: 2_400_000 }))).toBe(2_400_000)
    expect(effectiveCacheTtl(sources({ providerDefault: 1_800_000, observed: 2_400_000 }))).toBe(2_400_000)
    expect(effectiveCacheTtl(sources({ observed: 60_000 }))).toBe(300_000)
  })

  test("an explicitly set option caps the extension instead of being extended", () => {
    expect(
      effectiveCacheTtl(sources({ optionMs: 600_000, optionExplicit: true, observed: 2_400_000 })),
    ).toBe(600_000)
    // The provider default still stands above the option; the cap only
    // bounds the measured extension.
    expect(
      effectiveCacheTtl(sources({ providerDefault: 1_800_000, optionMs: 600_000, optionExplicit: true, observed: 2_400_000 })),
    ).toBe(1_800_000)
  })

  test("declared 0 disables the hold outright", () => {
    expect(effectiveCacheTtl(sources({ declared: 0, providerDefault: 1_800_000, observed: 90_000 }))).toBe(0)
  })

  test("non-finite or negative inputs fail closed to their source being absent", () => {
    expect(effectiveCacheTtl(sources({ declared: Number.POSITIVE_INFINITY, observed: Number.POSITIVE_INFINITY }))).toBe(300_000)
    expect(effectiveCacheTtl(sources({ observed: Number.POSITIVE_INFINITY }))).toBe(300_000)
    expect(effectiveCacheTtl(sources({ providerDefault: Number.NaN }))).toBe(300_000)
    expect(effectiveCacheTtl(sources({ optionMs: -5, providerDefault: undefined, observed: 10_000 }))).toBe(10_000)
  })
})

describe("servedModelRef", () => {
  const selection = { providerID: "acme", modelID: "base", variant: "default" }

  test("a pinned same-provider pick is the served model", () => {
    expect(servedModelRef(selection, { providerID: "acme", modelID: "fast", variant: "high" }, true)).toEqual({
      providerID: "acme",
      modelID: "fast",
      variant: "high",
    })
    expect(servedModelRef(selection, { providerID: "acme", modelID: "fast" }, true)).toEqual({
      providerID: "acme",
      modelID: "fast",
      variant: "default",
    })
  })

  test("an entry start, a manual pick or a different provider falls back to the selection", () => {
    expect(servedModelRef(selection, undefined, false)).toEqual(selection)
    expect(servedModelRef(selection, { providerID: "acme", modelID: "fast" }, false)).toEqual(selection)
    expect(servedModelRef(selection, { providerID: "zeta", modelID: "fast" }, true)).toEqual(selection)
  })
})

describe("routeTurn cache stickiness", () => {
  test("a warm model switch holds the model but applies the judged effort", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      cacheWarm: true,
      judge: async () => ({ answers: { route: { choice: "zeta/flagship#high", confidence: 0.99 } } }),
    })
    expect(outcome.switchTo).toEqual({ providerID: "acme", modelID: "base", variant: "high" })
    expect(outcome.recordPin).toEqual({
      to: { providerID: "acme", id: "base", variant: "high" },
      from: { providerID: "acme", id: "base", variant: "default" },
    })
    expect(outcome.mode).toBe("pair")
    expect(outcome.logs.some((l: string) => l.includes("held") && l.includes("cache still live") && l.includes("effort default → high"))).toBe(true)
  })

  test("a judged level the served model lacks maps to its nearest offered level", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      cacheWarm: true,
      judge: async () => ({ answers: { route: { choice: "zeta/flagship#xhigh", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toEqual({ providerID: "acme", modelID: "base", variant: "high" })
  })

  test("a held effort change is applied below the model confidence bar", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      cacheWarm: true,
      judge: async () => ({ answers: { route: { choice: "zeta/flagship#high", confidence: 0.1 } } }),
    })
    expect(outcome.switchTo).toEqual({ providerID: "acme", modelID: "base", variant: "high" })
  })

  test("a judged level below the served model's minimum maps up to that minimum", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      cacheWarm: true,
      levelsFor: async (providerID, modelID) =>
        providerID === "acme" && modelID === "base" ? ["low", "medium", "high"] : ["none", "low", "medium", "high"],
      judge: async () => ({ answers: { route: { choice: "acme/fast#none", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toEqual({ providerID: "acme", modelID: "base", variant: "low" })
  })

  test("a nearest-level tie prefers the stronger side", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      cacheWarm: true,
      levelsFor: async (providerID, modelID) =>
        providerID === "zeta" ? ["medium", "high", "xhigh"] : ["low", "high"],
      judge: async () => ({ answers: { route: { choice: "zeta/flagship#medium", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toEqual({ providerID: "acme", modelID: "base", variant: "high" })
  })

  test("nearest-level mapping stays inside the agent's effort band", async () => {
    const outcome = await turn(
      { ...PAIR_CONFIG, candidates: [...CANDIDATES, { providerID: "zeta", modelID: "strong" }] },
      {
        cacheWarm: true,
        profile: { id: "banded", effort: { min: "medium", max: "high" } },
        levelsFor: async (providerID, modelID) =>
          modelID === "strong" ? ["xhigh"] : ["none", "low", "medium", "high", "xhigh"],
        judge: async () => ({ answers: { route: { choice: "zeta/strong#xhigh", confidence: 0.9 } } }),
      },
    )
    expect(outcome.switchTo).toEqual({ providerID: "acme", modelID: "base", variant: "high" })
  })

  test("a warm hold with the same effort leaves the turn untouched", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      current: { providerID: "acme", modelID: "base", variant: "high" },
      cacheWarm: true,
      judge: async () => ({ answers: { route: { choice: "zeta/flagship#high", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toBeUndefined()
    expect(outcome.recordPin).toBeUndefined()
  })

  test("a served model with no variants holds the whole pick", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      current: { providerID: "plain", modelID: "litellm", variant: "default" },
      cacheWarm: true,
      judge: async () => ({ answers: { route: { choice: "zeta/flagship#high", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toBeUndefined()
    expect(outcome.logs.some((l: string) => l.includes("held") && l.includes("cache still live"))).toBe(true)
  })

  test("a plain model-switch target (no variant) holds the whole pick", async () => {
    const outcome = await turn(
      { ...PAIR_CONFIG, candidates: [...CANDIDATES, { providerID: "plain", modelID: "litellm" }] },
      {
        cacheWarm: true,
        judge: async () => ({ answers: { route: { choice: "plain/litellm#default", confidence: 0.9 } } }),
      },
    )
    expect(outcome.switchTo).toBeUndefined()
  })

  test("model-only routing holds the whole pick while warm", async () => {
    const outcome = await turn(MODEL_CONFIG, {
      cacheWarm: true,
      judge: async () => ({ answers: { route: { choice: "zeta/flagship", confidence: 0.99 } } }),
    })
    expect(outcome.switchTo).toBeUndefined()
    expect(outcome.recordPin).toBeUndefined()
  })

  test("a held effort change names the served model in the routeTurn outcome", async () => {
    // index.ts's resolve path rewrites recordPin.to to the session selection
    // before persisting; the pure outcome still names the served model.
    const outcome = await turn(PAIR_CONFIG, {
      current: { providerID: "acme", modelID: "fast", variant: "high" },
      pinFrom: CURRENT,
      cacheWarm: true,
      judge: async () => ({ answers: { route: { choice: "zeta/flagship#medium", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toEqual({ providerID: "acme", modelID: "fast", variant: "medium" })
    expect(outcome.recordPin.from).toEqual({ providerID: "acme", id: "base", variant: "default" })
    expect(outcome.recordPin.to).toEqual({ providerID: "acme", id: "fast", variant: "medium" })
  })

  test("a cold model switch proceeds under the normal bar", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      cacheWarm: false,
      judge: async () => ({ answers: { route: { choice: "zeta/flagship#high", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toEqual({ providerID: "zeta", modelID: "flagship", variant: "high" })
  })

  test("a same-model effort change is not held by cache warmth", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      cacheWarm: true,
      judge: async () => ({ answers: { route: { choice: "acme/base#high", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toEqual({ providerID: "acme", modelID: "base", variant: "high" })
  })

  test("pin provenance records the session selection, not the served model", async () => {
    // A same-provider cached pick is being served (resolve hook), so the
    // session selection and the served model differ; a cross-provider pick
    // replaces the selection, and the pin's `from` must match the row the
    // host will record for it.
    const outcome = await turn(PAIR_CONFIG, {
      current: { providerID: "acme", modelID: "fast", variant: "high" },
      pinFrom: CURRENT,
      judge: async () => ({ answers: { route: { choice: "zeta/flagship#high", confidence: 0.9 } } }),
    })
    expect(outcome.switchTo).toEqual({ providerID: "zeta", modelID: "flagship", variant: "high" })
    expect(outcome.recordPin.from).toEqual({ providerID: "acme", id: "base", variant: "default" })
    expect(outcome.recordPin.to).toEqual({ providerID: "zeta", id: "flagship", variant: "high" })
  })

  test("without pinFrom the pin still names the served model", async () => {
    const outcome = await turn(PAIR_CONFIG, {
      current: { providerID: "acme", modelID: "fast", variant: "high" },
      judge: async () => ({ answers: { route: { choice: "zeta/flagship#high", confidence: 0.9 } } }),
    })
    expect(outcome.recordPin.from).toEqual({ providerID: "acme", id: "fast", variant: "high" })
  })
})
