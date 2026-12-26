import { describe, expect, test } from "bun:test"
import { shareStructure, emptySnapshot, type Snapshot } from "../src/board.ts"

const entry = (over: Record<string, unknown> = {}) => ({ url: "https://github.com/o/r/pull/1", pr: 1, task: "t", title: "A PR", state: "waiting_ci", note: "", sessionID: "ses_a", updatedAt: 1, agent: "Alma", ...over })
const snapshot = (entries: unknown[]): Snapshot => ({ ...emptySnapshot, entries: entries as Snapshot["entries"] })

describe("a PR's agent in the snapshot", () => {
  test("a changed agent shows up even though the PR is otherwise the same", () => {
    const before = snapshot([entry()])
    const after = shareStructure(before, snapshot([entry({ agent: "Otis" })]))
    expect(after.entries[0].agent).toBe("Otis")
    expect(after.entries).not.toBe(before.entries)
  })

  test("an unchanged agent keeps the very same row", () => {
    const before = snapshot([entry(), entry({ url: "https://github.com/o/r/pull/2", pr: 2 })])
    const after = shareStructure(before, snapshot([entry(), entry({ url: "https://github.com/o/r/pull/2", pr: 2 })]))
    expect(after.entries).toBe(before.entries)
  })
})
