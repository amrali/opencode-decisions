// Auto-answer flow for the built-in `question` tool. Host-free: the plugin
// wires cachedJudge, session.context and redactText through deps so the whole
// accept/abstain decision is testable without a host or an endpoint.

import {
  type QuestionAnswerOptions,
  type QuestionLike,
  questionAnswerPlan,
  questionAnswerState,
  questionPrompts,
  resolveQuestionAnswers,
} from "./logic"

export interface QuestionAnswerDeps {
  options: QuestionAnswerOptions
  /** One cached judgment call; answers are keyed by question id. */
  judge: (
    questions: QuestionLike[],
    state: string,
    signal?: AbortSignal,
    sessionID?: string,
  ) => Promise<{ answers?: Record<string, any> }>
  /** Scrubbed conversation tail for the judged state. */
  tail: (sessionID?: string) => Promise<string>
  /** Deterministic secret redaction over the whole state. */
  scrub: (text: string) => string
  /** Surface a real judgment failure through the plugin's error channel. */
  onError?: (message: string) => void | Promise<void>
}

export type QuestionAnswerOutcome =
  | { kind: "answered"; output: string[] }
  | { kind: "delegate"; reason: string }

/** The host's question tool declares `{ answers: string[][] }` as its output,
 * one label list per prompt, and its TUI snapshot reads `metadata.answers`.
 * A flat label array fails the host's output-schema validation. */
export function questionToolResult(
  questions: unknown,
  labels: string[],
): { output: { answers: string[][] }; content: string; metadata: { answers: string[][] } } {
  const prompts = Array.isArray(questions) ? questions : []
  const answers: string[][] = Array.from({ length: Math.max(labels.length, prompts.length) }, (_, i) => {
    const label = labels[i]
    return label === undefined ? [] : [label]
  })
  const rendered = prompts.map((prompt: any, i: number) => {
    const answer = answers[i]
    const value = answer && answer.length > 0 ? answer.join(", ") : "Unanswered"
    return `"${prompt?.question ?? `Question ${i + 1}`}"="${value}"`
  })
  return {
    output: { answers },
    content: `User has answered your questions: ${rendered.join(", ")}. You can now continue with the user's answers in mind.`,
    metadata: { answers },
  }
}

/** Settle on abort even when the judge ignores its signal. A late result or
 * rejection after abort is discarded, so no cache write or state mutation from
 * it can affect the answer. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      promise.catch(() => {})
      reject(new Error("decision: aborted"))
      return
    }
    const onAbort = () => {
      promise.catch(() => {})
      reject(new Error("decision: aborted"))
    }
    signal.addEventListener("abort", onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener("abort", onAbort)
        reject(error)
      },
    )
  })
}

/** Answers a `question` tool call when the judgment is decisive, otherwise
 * asks the caller to run the original tool. Every failure is an abstention. */
export async function runQuestionAnswer(
  input: unknown,
  sessionID: string | undefined,
  deps: QuestionAnswerDeps,
  signal?: AbortSignal,
): Promise<QuestionAnswerOutcome> {
  // An abort must never fall through to the original tool: that would open an
  // interactive prompt after the caller stopped.
  if (signal?.aborted) return { kind: "delegate", reason: "aborted" }
  const prompts = questionPrompts(input)
  // Unusable prompts keep their position: answering a shorter list would
  // shift the remaining answers onto the wrong questions.
  if (prompts.length === 0 || prompts.some((prompt) => prompt.unusable)) {
    return { kind: "delegate", reason: "question cannot be mapped safely to a choice" }
  }
  let timeout: AbortSignal | undefined
  try {
    const plan = questionAnswerPlan(prompts, deps.scrub)
    if (plan.collision) {
      return { kind: "delegate", reason: "scrubbing collapsed two option labels" }
    }
    const answers: Record<string, any> = {}
    if (plan.questions.length > 0) {
      const tail = await deps.tail(sessionID)
      const state = deps.scrub(questionAnswerState(tail, prompts))
      timeout = AbortSignal.timeout(deps.options.timeout)
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
      const reply = await raceAbort(deps.judge(plan.questions, state, combined, sessionID), combined)
      if (signal?.aborted) return { kind: "delegate", reason: "aborted" }
      if (timeout.aborted) {
        await deps.onError?.("decision: judgment timed out")
        return { kind: "delegate", reason: "timeout" }
      }
      Object.assign(answers, reply.answers ?? {})
    }
    const decision = resolveQuestionAnswers(
      prompts,
      plan,
      answers,
      deps.options.minConfidence,
      deps.options.margin,
    )
    if ("reason" in decision) return { kind: "delegate", reason: decision.reason }
    return { kind: "answered", output: decision.answers }
  } catch (err: any) {
    if (signal?.aborted) return { kind: "delegate", reason: "aborted" }
    if (timeout?.aborted) {
      await deps.onError?.("decision: judgment timed out")
      return { kind: "delegate", reason: "timeout" }
    }
    const message = String(err?.message ?? err)
    await deps.onError?.(message)
    return { kind: "delegate", reason: `judgment failed: ${message}` }
  }
}
