// Auto-answer tests: pure normalization/planning/resolution plus the whole
// accept/abstain flow with an injected judge (no host, no endpoint).

import { describe, expect, test } from "bun:test"
import {
  parseQuestionAnswerOptions,
  questionPrompts,
  questionAnswerPlan,
  questionAnswerState,
  resolveQuestionAnswers,
} from "../src/logic"
import { questionToolResult, runQuestionAnswer } from "../src/question-answer"

const input = (questions: any[]) => ({ questions })
const choice = (label: string, probabilities: Record<string, number>) => ({ type: "choice", choice: label, probabilities })

describe("parseQuestionAnswerOptions", () => {
  test("on by default with a chance-relative bar and margin", () => {
    expect(parseQuestionAnswerOptions(undefined)).toEqual({
      enabled: true,
      minConfidence: 0.75,
      margin: 0.2,
      timeout: 8000,
      contextChars: 6000,
    })
    expect(parseQuestionAnswerOptions(true).enabled).toBe(true)
  })

  test("false disables, object false disables, garbage falls back", () => {
    expect(parseQuestionAnswerOptions(false).enabled).toBe(false)
    expect(parseQuestionAnswerOptions({ enabled: false }).enabled).toBe(false)
    for (const garbage of ["false", "off", 0, 1, [], "true"]) {
      expect(parseQuestionAnswerOptions(garbage).enabled).toBe(false)
    }
    const parsed = parseQuestionAnswerOptions({
      minConfidence: "high",
      margin: "wide",
      timeout: -4,
      contextChars: 9,
    })
    expect(parsed.minConfidence).toBe(0.75)
    expect(parsed.margin).toBe(0.2)
    expect(parseQuestionAnswerOptions({ minConfidence: 0.2 }).minConfidence).toBe(0.5)
    expect(parsed.timeout).toBe(8000)
    expect(parsed.contextChars).toBe(1000)
  })

  test("clamps a configured bar and margin", () => {
    expect(parseQuestionAnswerOptions({ minConfidence: 2, margin: -1 }).minConfidence).toBe(0.99)
    expect(parseQuestionAnswerOptions({ margin: -1 }).margin).toBe(0)
    expect(parseQuestionAnswerOptions({ minConfidence: 0.8, margin: 0.4 })).toMatchObject({
      minConfidence: 0.8,
      margin: 0.4,
    })
  })
})

describe("question normalization and planning", () => {
  test("keeps option labels verbatim and drops duplicates", () => {
    const prompts = questionPrompts(
      input([
        {
          question: "Pick one",
          header: " API ",
          options: [
            { label: "A", description: "first" },
            { label: "a", description: "duplicate" },
            { label: "B" },
            { label: "  " },
          ],
        },
      ]),
    )
    expect(prompts).toHaveLength(1)
    expect(prompts[0]!.header).toBe("API")
    expect(prompts[0]!.unusable).toBe(true)
    expect(prompts[0]!.options).toEqual([
      { label: "A", description: "first" },
      { label: "B" },
    ])
  })

  test("malformed prompts keep their position instead of shifting answers", () => {
    const prompts = questionPrompts(
      input([
        { question: "", options: [{ label: "A" }, { label: "B" }] },
        { question: "valid", options: [{ label: "X" }, { label: "Y" }] },
      ]),
    )
    expect(prompts).toHaveLength(2)
    expect(prompts[0]!.unusable).toBe(true)
    expect(prompts[1]!.unusable).toBe(false)
    const plan = questionAnswerPlan(prompts, (t) => t)
    expect(plan.map).toEqual([
      { id: "q1", prompt: 1, keys: { X: "X", Y: "Y" }, folded: { x: "X", y: "Y" } },
    ])
  })

  test("one choice question per usable single-select prompt", () => {
    const prompts = questionPrompts(
      input([
        { question: "first", options: [{ label: "A" }, { label: "B" }] },
        { question: "second", options: [{ label: "only" }] },
        { question: "third", options: [{ label: "X" }, { label: "Y" }], multiple: true },
        { question: "fourth", options: [] },
      ]),
    )
    expect(prompts.map((p) => p.unusable)).toEqual([false, true, true, true])
    const plan = questionAnswerPlan(prompts, (t) => t)
    expect(plan.questions).toHaveLength(1)
    expect(plan.questions[0]!.type).toBe("choice")
    expect(plan.questions[0]!.criteria).toEqual({ A: "A", B: "B" })
    expect(plan.map).toEqual([
      { id: "q0", prompt: 0, keys: { A: "A", B: "B" }, folded: { a: "A", b: "B" } },
    ])
  })

  test("scrubs outbound criteria and identifies each prompt in its question", () => {
    const prompts = questionPrompts(
      input([
        { question: "Ship? header sk-AABBCCDD", header: "Release", options: [{ label: "sk-EEFF001122", description: "key" }, { label: "no" }] },
      ]),
    )
    const scrub = (t: string) => t.replace(/sk-[A-Z0-9]+/gi, "[redacted]")
    const plan = questionAnswerPlan(prompts, scrub)
    expect(plan.collision).toBe(false)
    expect(plan.questions[0]!.instructions).toContain("[question 1]")
    expect(plan.questions[0]!.instructions).toContain("[redacted]")
    expect(Object.keys(plan.questions[0]!.criteria!)).toEqual(["[redacted]", "no"])
    expect(plan.map[0]!.keys["[redacted]"]).toBe("sk-EEFF001122")
  })

  test("a scrubbing collision fails the batch closed", () => {
    const prompts = questionPrompts(input([{ question: "Pick", options: [{ label: "A" }, { label: "B" }] }]))
    const plan = questionAnswerPlan(prompts, (t) => (t === "A" || t === "B" ? "X" : t))
    expect(plan.collision).toBe(true)
  })

  test("prototype-like labels survive as real options", () => {
    const prompts = questionPrompts(
      input([{ question: "Pick", options: [{ label: "__proto__" }, { label: "safe" }] }]),
    )
    const plan = questionAnswerPlan(prompts, (t) => t)
    expect(plan.collision).toBe(false)
    expect(Object.keys(plan.questions[0]!.criteria!)).toEqual(["__proto__", "safe"])
    const probabilities = Object.fromEntries([
      ["__proto__", 0.9],
      ["safe", 0.1],
    ])
    expect(
      resolveQuestionAnswers(prompts, plan, { q0: choice("__proto__", probabilities) }, 0.75, 0.2),
    ).toEqual({ answers: ["__proto__"] })
  })

  test("scrubbed labels that differ only by case fail closed", () => {
    const prompts = questionPrompts(input([{ question: "Pick", options: [{ label: "A" }, { label: "B" }] }]))
    const plan = questionAnswerPlan(prompts, (t) => (t === "B" ? "a" : t))
    expect(plan.collision).toBe(true)
  })

  test("state carries the question and options with the tail", () => {
    const state = questionAnswerState(
      "tail text",
      questionPrompts(input([{ question: "Go?", options: [{ label: "yes" }, { label: "no" }] }])),
    )
    expect(state).toContain("tail text")
    expect(state).toContain("Prompt: Go?")
    expect(state).toContain("1. yes")
  })
})

describe("resolveQuestionAnswers", () => {
  const prompts = questionPrompts(
    input([
      { question: "first", options: [{ label: "A", description: "alpha" }, { label: "B" }] },
      { question: "second", options: [{ label: "only" }, { label: "other" }] },
    ]),
  )
  const plan = questionAnswerPlan(prompts, (t) => t)
  const confident = {
    q0: choice("b", { A: 0.1, B: 0.9 }),
    q1: choice("only", { only: 0.9, other: 0.1 }),
  }

  test("accepts confident, known choices", () => {
    expect(resolveQuestionAnswers(prompts, plan, confident, 0.75, 0.2)).toEqual({ answers: ["B", "only"] })
  })

  test("maps labels only, never a description that equals another label", () => {
    const collision = questionPrompts(
      input([{ question: "Pick", options: [{ label: "A", description: "B" }, { label: "B" }] }]),
    )
    const collisionPlan = questionAnswerPlan(collision, (t) => t)
    const result = resolveQuestionAnswers(
      collision,
      collisionPlan,
      { q0: choice("B", { A: 0.1, B: 0.9 }) },
      0.75,
      0.2,
    )
    expect(result).toEqual({ answers: ["B"] })
  })

  test("the same bar means the same thing for two and four options", () => {
    const four = questionPrompts(
      input([{ question: "Pick", options: [{ label: "A" }, { label: "B" }, { label: "C" }, { label: "D" }] }]),
    )
    const fourPlan = questionAnswerPlan(four, (t) => t)
    // 0.7 with 4 options is well above chance (0.25) and comfortably ahead.
    const win = choice("A", { A: 0.7, B: 0.1, C: 0.1, D: 0.1 })
    expect(resolveQuestionAnswers(four, fourPlan, { q0: win }, 0.75, 0.2)).toEqual({ answers: ["A"] })
    // 0.6 with 2 options is only 0.2 above chance and fails the same bar.
    const two = questionPrompts(input([{ question: "Pick", options: [{ label: "A" }, { label: "B" }] }]))
    const twoPlan = questionAnswerPlan(two, (t) => t)
    expect(resolveQuestionAnswers(two, twoPlan, { q0: choice("A", { A: 0.6, B: 0.4 }) }, 0.75, 0.2)).toHaveProperty("reason")
  })

  test("rejects a narrow win across many options even when the bar is met", () => {
    const many = questionPrompts(
      input([
        {
          question: "Pick",
          options: [{ label: "A" }, { label: "B" }, { label: "C" }, { label: "D" }, { label: "E" }, { label: "F" }],
        },
      ]),
    )
    const plan = questionAnswerPlan(many, (t) => t)
    const narrow = choice("A", { A: 0.59, B: 0.41, C: 0, D: 0, E: 0, F: 0 })
    expect(resolveQuestionAnswers(many, plan, { q0: narrow }, 0.75, 0.2)).toHaveProperty("reason")
  })

  test("abstains on malformed, incomplete, or out-of-range answers", () => {
    const reject = (answer: any) =>
      expect(resolveQuestionAnswers(prompts, plan, { ...confident, q0: answer }, 0.75, 0.2)).toHaveProperty("reason")
    reject(choice("B", { A: 0.3, B: 0.7 })) // below the chance-relative bar
    reject(choice("C", { A: 0.1, B: 0.9 })) // unknown label
    reject({ type: "choice", choice: "B" }) // no distribution
    reject(choice("B", { B: 2, A: -1 }))
    reject(choice("A", { A: 0.95, B: 0.3 })) // distribution does not sum to 1
    reject(choice("A", { A: 0.5, B: 0.5 })) // tie, not a unique maximum
    reject({ ...choice("B", { A: 0.1, B: 0.9 }), type: "score" })
    expect(resolveQuestionAnswers(prompts, plan, {}, 0.75, 0.2)).toHaveProperty("reason")
  })
})

describe("runQuestionAnswer", () => {
  const options = parseQuestionAnswerOptions(undefined)
  const deps = (answers: Record<string, any>, scrub = (t: string) => t) => ({
    options,
    judge: async () => ({ answers }),
    tail: async () => "tail",
    scrub,
  })
  const ask = input([{ question: "Which?", options: [{ label: "A" }, { label: "B" }] }])
  const decisive = { q0: choice("A", { A: 0.9, B: 0.1 }) }

  test("answers from the judged choice", async () => {
    expect(await runQuestionAnswer(ask, "ses_1", deps(decisive))).toEqual({ kind: "answered", output: ["A"] })
  })

  test("scrubs the state before judging", async () => {
    let judgedState = ""
    const d = {
      options,
      judge: async (_questions: any, state: string) => {
        judgedState = state
        return { answers: { q0: choice("A!", { "A!": 0.9, "B!": 0.1 }) } }
      },
      tail: async () => "tail",
      scrub: (text: string) => `${text}!`,
    }
    const outcome = await runQuestionAnswer(ask, "ses_1", d)
    expect(outcome).toEqual({ kind: "answered", output: ["A"] })
    expect(judgedState.endsWith("!")).toBe(true)
  })

  test("delegates for free-form, multi-select, and no usable input", async () => {
    expect((await runQuestionAnswer(input([]), "s", deps({}))).kind).toBe("delegate")
    const free = input([{ question: "Why?", options: [] }])
    expect((await runQuestionAnswer(free, "s", deps({}))).kind).toBe("delegate")
    const multi = input([{ question: "Pick", options: [{ label: "A" }, { label: "B" }], multiple: true }])
    expect((await runQuestionAnswer(multi, "s", deps({}))).kind).toBe("delegate")
  })

  test("an already-aborted free-form call still reports an abort", async () => {
    const controller = new AbortController()
    controller.abort()
    const free = input([{ question: "Why?", options: [] }])
    expect(await runQuestionAnswer(free, "s", deps({}), controller.signal)).toEqual({
      kind: "delegate",
      reason: "aborted",
    })
  })

  test("delegates when the judge fails or the choice is close", async () => {
    const failing = {
      options,
      judge: async () => {
        throw new Error("outage")
      },
      tail: async () => "",
      scrub: (t: string) => t,
    }
    const out = await runQuestionAnswer(ask, "s", failing)
    expect(out.kind).toBe("delegate")
    if (out.kind === "delegate") expect(out.reason).toContain("outage")
    const close = await runQuestionAnswer(ask, "s", deps({ q0: choice("A", { A: 0.7, B: 0.3 }) }))
    expect(close.kind).toBe("delegate")
  })

  test("one-option questions are handed back, never confirmed silently", async () => {
    let calls = 0
    const d = {
      options,
      judge: async () => {
        calls++
        return { answers: {} }
      },
      tail: async () => "",
      scrub: (t: string) => t,
    }
    const one = input([{ question: "OK?", options: [{ label: "yes" }] }])
    expect((await runQuestionAnswer(one, "s", d)).kind).toBe("delegate")
    expect(calls).toBe(0)
  })

  test("a dropped prompt delegates the whole batch, keeping answer alignment", async () => {
    const batch = input([
      { question: "", options: [{ label: "A" }, { label: "B" }] },
      { question: "Which?", options: [{ label: "A" }, { label: "B" }] },
    ])
    let calls = 0
    const d = {
      options,
      judge: async () => {
        calls++
        return { answers: { q1: decisive.q0 } }
      },
      tail: async () => "",
      scrub: (t: string) => t,
    }
    expect((await runQuestionAnswer(batch, "s", d)).kind).toBe("delegate")
    expect(calls).toBe(0)
  })

  test("a caller abort skips judging and reports an abort", async () => {
    const controller = new AbortController()
    controller.abort()
    let calls = 0
    const d = {
      options,
      judge: async () => {
        calls++
        return { answers: decisive }
      },
      tail: async () => "",
      scrub: (t: string) => t,
    }
    const outcome = await runQuestionAnswer(ask, "s", d, controller.signal)
    expect(outcome).toEqual({ kind: "delegate", reason: "aborted" })
    expect(calls).toBe(0)
  })

  test("times out even when the judge ignores its signal", async () => {
    let surfaced = ""
    const d = {
      options: { ...options, timeout: 2000 },
      judge: () => new Promise<{ answers: Record<string, any> }>(() => {}),
      tail: async () => "",
      scrub: (t: string) => t,
      onError: (message: string) => {
        surfaced = message
      },
    }
    expect(await runQuestionAnswer(ask, "s", d)).toEqual({ kind: "delegate", reason: "timeout" })
    expect(surfaced).toContain("timed out")
  })

  test("a caller abort during judging settles without waiting for the judge", async () => {
    const controller = new AbortController()
    const d = {
      options,
      judge: () => new Promise<{ answers: Record<string, any> }>(() => {}),
      tail: async () => "",
      scrub: (t: string) => t,
    }
    const pending = runQuestionAnswer(ask, "s", d, controller.signal)
    controller.abort()
    expect(await pending).toEqual({ kind: "delegate", reason: "aborted" })
  })

  test("a judge failure surfaces through onError", async () => {
    let surfaced = ""
    const d = {
      options,
      judge: async () => {
        throw new Error("outage")
      },
      tail: async () => "",
      scrub: (t: string) => t,
      onError: (message: string) => {
        surfaced = message
      },
    }
    expect((await runQuestionAnswer(ask, "s", d)).kind).toBe("delegate")
    expect(surfaced).toBe("outage")
  })

  test("a host abort error is not mislabeled as a timeout", async () => {
    let surfaced = ""
    const d = {
      options,
      judge: async () => {
        throw new Error("decision: aborted")
      },
      tail: async () => "",
      scrub: (t: string) => t,
      onError: (message: string) => {
        surfaced = message
      },
    }
    expect((await runQuestionAnswer(ask, "s", d)).kind).toBe("delegate")
    expect(surfaced).toBe("decision: aborted")
  })
})

describe("questionToolResult", () => {
  test("adapts flat labels to the host's { answers: string[][] } shape", () => {
    const prompts = [
      { question: "Which header?" },
      { question: "Which option?" },
    ]
    expect(questionToolResult(prompts, ["Short", "B"])).toEqual({
      output: { answers: [["Short"], ["B"]] },
      content:
        'User has answered your questions: "Which header?"="Short", "Which option?"="B". You can now continue with the user\'s answers in mind.',
      metadata: { answers: [["Short"], ["B"]] },
    })
  })

  test("an unmatched prompt renders as Unanswered instead of dropping a row", () => {
    const result = questionToolResult([{ question: "First?" }, { question: "Which?" }], ["A"])
    expect(result.output.answers).toEqual([["A"], []])
    expect(result.content).toContain('"Which?"="Unanswered"')
  })
})
