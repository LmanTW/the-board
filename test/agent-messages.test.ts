import { describe, expect, test } from "bun:test"
import { findAgent, formatDispatch, formatMessage, inheritModel, MessageLimiter } from "../src/agent-messages.ts"

describe("findAgent", () => {
  const names = { ses_a: "Alma", ses_b: "Otis" }

  test("finds an agent by name, ignoring case and spaces around it", () => {
    expect(findAgent(names, "otis")).toBe("ses_b")
    expect(findAgent(names, "  ALMA ")).toBe("ses_a")
  })

  test("an unknown or empty name finds nobody", () => {
    expect(findAgent(names, "Rune")).toBeUndefined()
    expect(findAgent(names, "  ")).toBeUndefined()
    expect(findAgent({}, "Alma")).toBeUndefined()
  })
})

describe("formatMessage", () => {
  test("names the sender, says it is not the human, and tells how to answer", () => {
    const text = formatMessage("Alma", "  Is the schema final?  ")
    expect(text.startsWith("# Message from Alma\n")).toBe(true)
    expect(text).toContain("not from the human")
    expect(text).toContain("Is the schema final?")
    expect(text).not.toContain("  Is the schema")
    expect(text).toContain('agent_send with `to: "Alma"`')
  })
})

describe("MessageLimiter", () => {
  const MIN = 60_000

  test("allows a few messages, then says how long to wait", () => {
    const limiter = new MessageLimiter(3, 10 * MIN)
    expect([0, 1, 2].map((i) => limiter.take("a", "b", i * MIN))).toEqual([0, 0, 0])
    expect(limiter.take("a", "b", 3 * MIN)).toBe(7 * 60)
  })

  test("a refused message is not counted, and sending is possible again once the window passed", () => {
    const limiter = new MessageLimiter(2, 10 * MIN)
    limiter.take("a", "b", 0)
    limiter.take("a", "b", MIN)
    expect(limiter.take("a", "b", 2 * MIN)).toBeGreaterThan(0)
    expect(limiter.take("a", "b", 10 * MIN)).toBe(0)
    expect(limiter.take("a", "b", 10 * MIN + 1)).toBeGreaterThan(0)
  })

  test("each pair of agents has its own count, in each direction", () => {
    const limiter = new MessageLimiter(1, 10 * MIN)
    expect(limiter.take("a", "b", 0)).toBe(0)
    expect(limiter.take("a", "b", 1)).toBeGreaterThan(0)
    expect(limiter.take("b", "a", 1)).toBe(0)
    expect(limiter.take("a", "c", 1)).toBe(0)
  })
})

describe("formatDispatch", () => {
  const text = formatDispatch("Alma", "Otis", "  Fix the flaky test in queue.test.ts.  ")

  test("tells the new agent its name, who started it, and that the human did not", () => {
    expect(text.startsWith("# You were started by Alma\n")).toBe(true)
    expect(text).toContain("You are Otis")
    expect(text).toContain("(not the human)")
  })

  test("carries the task, trimmed", () => {
    expect(text).toContain("## Task\n\nFix the flaky test in queue.test.ts.\n\n")
  })

  test("says how to report back, and not to start agents of its own", () => {
    expect(text).toContain('agent_send (to: "Alma")')
    expect(text).toContain("task_update")
    expect(text).toContain("Do not start other agents with agent_dispatch")
  })
})

describe("inheritModel", () => {
  test("a dispatched agent gets the dispatcher's provider, model and variant", () => {
    expect(inheritModel({ id: "claude-sonnet-5.5", providerID: "anthropic", variant: "high" })).toEqual({ id: "claude-sonnet-5.5", providerID: "anthropic", variant: "high" })
  })
  test("a model without a variant has none, and nothing else is copied", () => {
    expect(inheritModel({ id: "gpt-x", providerID: "openai", extra: 1 } as never)).toEqual({ id: "gpt-x", providerID: "openai" })
  })
  test("when the session does not say, nothing is set and OpenCode chooses", () => {
    expect(inheritModel(undefined)).toBeUndefined()
    expect(inheritModel(null)).toBeUndefined()
    expect(inheritModel({ id: "gpt-x" })).toBeUndefined()
    expect(inheritModel({ providerID: "openai" })).toBeUndefined()
  })
})
