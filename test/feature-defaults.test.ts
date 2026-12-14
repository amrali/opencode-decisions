// Default-on features: only an explicit opt-out stands them down, and a typo
// must never silently switch on approvals or compaction.

import { describe, expect, test } from "bun:test"
import { enabledByDefault } from "../src/logic"

describe("enabledByDefault", () => {
  test("is on for omitted, true and object forms", () => {
    expect(enabledByDefault(undefined)).toBe(true)
    expect(enabledByDefault(true)).toBe(true)
    expect(enabledByDefault({})).toBe(true)
    expect(enabledByDefault({ mode: "clean" })).toBe(true)
  })

  test("is off for explicit opt-outs and invalid values", () => {
    expect(enabledByDefault(false)).toBe(false)
    expect(enabledByDefault({ enabled: false })).toBe(false)
    expect(enabledByDefault(null)).toBe(false)
    expect(enabledByDefault({ enabled: "false" })).toBe(false)
    expect(enabledByDefault({ enabled: 0 })).toBe(false)
    expect(enabledByDefault({ enabled: null })).toBe(false)
    expect(enabledByDefault("true")).toBe(false)
    expect(enabledByDefault(0)).toBe(false)
    expect(enabledByDefault([])).toBe(false)
  })
})
