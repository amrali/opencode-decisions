import { describe, expect, test } from "bun:test"
import { candidateKey, defaultPoolSplit, poolCut, rankPoolOrders } from "../src/logic"

/** Benchmarked models with a flat token cost, so the cheap axis ties by id
 * and the strong axis is the only thing that separates them. */
const benched = (
  modelID: string,
  g1: number,
  g2: number,
  extra: { canonicalID?: string; inputCost?: number; outputCost?: number } = {},
) => ({
  providerID: "opencode",
  modelID,
  ...(extra.canonicalID ? { canonicalID: extra.canonicalID } : {}),
  inputCost: extra.inputCost ?? 1,
  outputCost: extra.outputCost ?? 1,
  benchmarks: [
    { name: "g1", score: g1 },
    { name: "g2", score: g2 },
  ],
})

// g1 maxes at 20 inside the window, which lifts Q's g1 share to 1, so the
// window-relative scores rank Q over P; on the full catalog P would win.
const P = benched("p", 10, 60)
const Q = benched("q", 20, 50)
const R = benched("r", 5, 5)
// Not on the leaderboard, so outside the window; its benchmark would top the
// full catalog (0.6) but the ranking must not show it.
const T = benched("t", 100, 30)
const POOL = [P, Q, R, T]

const noReview = { cheap: 0, popular: 0, strong: 0, value: 0, topK: 18, minContext: 0 }

describe("rankPoolOrders", () => {
  test("ranks only the routing window: outside-window models are invisible", () => {
    const orders = rankPoolOrders(POOL, ["p", "q", "r"], { review: noReview })
    // The window is the leaderboard top 18; T is unranked and must not appear
    // even though its catalog-wide benchmark score is the pool's highest.
    // Percentile scoring is ordinal per group, so P and Q tie here (each wins
    // one group) and the model-id tiebreak orders p first.
    expect(orders.cheap.map((m) => m.modelID)).toEqual(["p", "q", "r"])
    expect(orders.popular.map((m) => m.modelID)).toEqual(["p", "q", "r"])
    expect(orders.strong.map((m) => m.modelID)).toEqual(["p", "q", "r"])
    expect(orders.value.map((m) => m.modelID)).toEqual(["p", "q", "r"])
  })

  test("the first strong entry equals poolCut's pick over the same window", () => {
    const orders = rankPoolOrders(POOL, ["p", "q", "r"], { review: noReview })
    const cut = poolCut(POOL, ["p", "q", "r"], { cheap: 0, popular: 0, strong: 1, value: 0, topK: 18, minContext: 0 })
    expect(cut.map(candidateKey)).toEqual([candidateKey(orders.strong[0]!)])
  })

  test("the first value entry equals poolCut's pick over the same window", () => {
    const orders = rankPoolOrders(POOL, ["p", "q", "r"], { review: noReview })
    const cut = poolCut(POOL, ["p", "q", "r"], { cheap: 0, popular: 0, strong: 0, value: 1, topK: 18, minContext: 0 })
    expect(cut.map(candidateKey)).toEqual([candidateKey(orders.value[0]!)])
  })

  test("ranks the full window: other cuts' picks stay visible", () => {
    // Six equal-cost models; a review cut of 2 strong takes d and
    // e, but the ranking is over the whole window, so the review picks keep
    // their strength positions.
    const mk = (modelID: string, g: number) => ({
      providerID: "opencode",
      modelID,
      inputCost: 1,
      outputCost: 1,
      benchmarks: [{ name: "g", score: g }],
    })
    const pool = ["a:50", "b:40", "c:30", "d:100", "e:90", "f:20"].map((row) => {
      const [id, score] = row.split(":")
      return mk(id!, Number(score))
    })
    const board = ["a", "b", "c", "d", "e", "f"]
    const orders = rankPoolOrders(pool, board)
    const split = defaultPoolSplit(pool, board, {
      default: { cheap: 1, popular: 1, strong: 0, value: 0, topK: 18, minContext: 0 },
      review: { cheap: 0, popular: 0, strong: 2, value: 0, topK: 18, minContext: 0 },
      disjoint: true,
    })
    expect(orders.cheap.map((m) => m.modelID)).toEqual(["a", "b", "c", "d", "e", "f"])
    expect(orders.popular.map((m) => m.modelID)).toEqual(["a", "b", "c", "d", "e", "f"])
    expect(orders.strong.map((m) => m.modelID)).toEqual(["d", "e", "a", "b", "c", "f"])
    // The default cut still subtracts the review picks from its own window,
    // so its popular pick stays next in leaderboard order over the remainder.
    expect(split.default.filter((m) => m.poolSlot === "cheap").map((m) => m.modelID)).toEqual(["a"])
    expect(split.default.filter((m) => m.poolSlot === "popular").map((m) => m.modelID)).toEqual(["b"])
  })

  test("cheap ties by model id and orders unknown costs last", () => {
    const b = benched("b", 1, 1)
    const a = benched("a", 1, 1)
    const c = benched("c", 1, 1, { inputCost: 2 })
    const noPrice = { providerID: "opencode", modelID: "z" }
    // No leaderboard: the window fails open to the whole pool by cost.
    const orders = rankPoolOrders([b, a, c, noPrice], [], { review: noReview })
    expect(orders.cheap.map((m) => m.modelID)).toEqual(["a", "b", "c", "z"])
    // The unscored model has no benchmark evidence, so neither strength axis ranks it.
    expect(orders.strong.map((m) => m.modelID)).toEqual(["a", "b", "c"])
    expect(orders.value.map((m) => m.modelID)).toEqual(["a", "b", "c"])
  })

  test("price fallback keeps zero-scored models in the strong list", () => {
    const low = { providerID: "opencode", modelID: "low", outputCost: 1 }
    const mid = { providerID: "opencode", modelID: "mid", outputCost: 2 }
    const high = { providerID: "opencode", modelID: "high", outputCost: 3 }
    const orders = rankPoolOrders([low, mid, high], [], { review: noReview })
    expect(orders.strong.map((m) => m.modelID)).toEqual(["high", "mid", "low"])
  })

  test("a strong cut with more slots than scored models fills with unscored", () => {
    const universe = new Map([
      ["a", [{ name: "g", score: 80 }]],
      ["peer", [{ name: "g", score: 40 }]],
    ])
    const models = ["a", "b", "c"].map((modelID) => ({ providerID: "opencode", modelID, inputCost: 1, outputCost: 1 }))
    const cut = poolCut(
      models,
      ["a", "b", "c"],
      { cheap: 0, popular: 0, strong: 3, value: 0, topK: 18, minContext: 0 },
      { benchmarks: universe },
    )
    expect(cut.map((m) => m.modelID)).toEqual(["a", "b", "c"])
  })

  test("popular is the window in leaderboard order, canonical ids matched", () => {
    const x = benched("mx", 1, 1, { canonicalID: "lab/mx-upstream" })
    const y = benched("other", 1, 1)
    const z = benched("mz", 1, 1)
    const orders = rankPoolOrders([z, x, y], ["mx-upstream", "other"], { review: noReview })
    // The window matches x through its canonical id; z is unranked and stays
    // out of every list.
    expect(orders.popular.map((m) => m.modelID)).toEqual(["mx", "other"])
    expect(orders.cheap.map((m) => m.modelID)).toEqual(["mx", "other"])
    // Only two models are in the window, so no benchmark group has three
    // reporters and value has no evidence to rank by.
    expect(orders.value).toEqual([])
  })

  test("consent-blocked models are listed, never ranked", () => {
    const free = benched("p-free", 1, 1, { inputCost: 0, outputCost: 0 })
    const orders = rankPoolOrders([P, free], ["p", "p-free"], {
      review: noReview,
      consent: { paid: true, free: false },
    })
    expect(orders.cheap.map((m) => m.modelID)).toEqual(["p"])
    expect(orders.popular.map((m) => m.modelID)).toEqual(["p"])
    // A one-model window has no usable benchmark group, so value is empty and
    // the strong list keeps the output-price fallback window.
    expect(orders.strong.map((m) => m.modelID)).toEqual(["p"])
    expect(orders.value).toEqual([])
    expect(orders.consentBlocked.map((m) => m.modelID)).toEqual(["p-free"])
  })

  test("equal strength prefers the newer dated build, even over usage rank", () => {
    const universe = new Map([
      ["m-1017", [{ name: "g", score: 80 }]],
      ["peer", [{ name: "g", score: 60 }]],
      ["low", [{ name: "g", score: 40 }]],
    ])
    const old = {
      providerID: "opencode",
      modelID: "old",
      canonicalID: "lab/m-1017",
      inputCost: 1,
      outputCost: 1,
      usageRank: 1,
    }
    const newer = {
      providerID: "opencode",
      modelID: "new",
      canonicalID: "lab/m-1214",
      inputCost: 1,
      outputCost: 1,
      usageRank: 2,
    }
    const orders = rankPoolOrders([old, newer], ["m-1017", "m-1214"], {
      review: noReview,
      benchmarks: universe,
    })
    expect(orders.strong.map((m) => m.modelID)).toEqual(["new", "old"])
    expect(orders.value.map((m) => m.modelID)).toEqual(["new", "old"])
    const cut = poolCut(
      [old, newer],
      ["m-1017", "m-1214"],
      { cheap: 0, popular: 0, strong: 1, value: 0, topK: 18, minContext: 0 },
      { benchmarks: universe },
    )
    expect(cut.map((m) => m.modelID)).toEqual(["new"])
  })

  test("an empty pool ranks nothing", () => {
    const orders = rankPoolOrders([], ["p"])
    expect(orders.cheap).toEqual([])
    expect(orders.popular).toEqual([])
    expect(orders.strong).toEqual([])
    expect(orders.value).toEqual([])
    expect(orders.consentBlocked).toEqual([])
  })
})
