// User-relevant decision failure classification: only what a user can act on
// (credential, funds, endpoint gate) reaches the popup surface; transport and
// tool-level noise stays console-only.

import { describe, expect, test } from "bun:test"
import { decisionUserError } from "../src/logic"

describe("decisionUserError", () => {
  test("free-tier gate and funds and credential classes surface", () => {
    expect(decisionUserError("decision: 402 - Upstream request failed: Insufficient account funds")?.title).toContain("no funds")
    expect(
      decisionUserError(
        "decision: 403 - OpenCode's free tier can only be used from within OpenCode. Download it at https://opencode.ai and keep building.",
      )?.title,
    ).toContain("free tier only works inside")
    expect(decisionUserError("decision: no credential (set the provider's apiKey, ...)")?.title).toContain("no credential")
    expect(decisionUserError("decision: 401 - credential rejected")?.title).toContain("401")
    expect(decisionUserError("decision: 422 - endpoint rejected the request")?.title).toContain("422")
    expect(decisionUserError("free tier unavailable - sign in")?.title).toContain("free tier unavailable")
  })

  test("transport and local-tool noise stays console-only", () => {
    expect(decisionUserError("decision: upstream 500 - gateway timeout")).toBeUndefined()
    expect(decisionUserError("TypeError: Cannot read properties of undefined")).toBeUndefined()
    expect(decisionUserError(undefined)).toBeUndefined()
    expect(decisionUserError("")).toBeUndefined()
  })
})
