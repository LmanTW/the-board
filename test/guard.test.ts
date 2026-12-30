import { describe, expect, test } from "bun:test"
import { rawPrCommand, readsToken } from "../src/guard.ts"

describe("the guard on Windows spellings", () => {
  test("the accounts file is refused with either slash", () => {
    for (const file of ["~/.local/share/opencode/the-board/accounts.json", "C:\\Users\\me\\.local\\share\\opencode\\the-board\\accounts.json", "C:\\\\the-board\\\\accounts.json"])
      expect(readsToken(`cat ${file}`)).toBe(true)
    expect(readsToken("cat other/accounts.json")).toBe(false)
  })

  test("the CLIs are recognised as .exe and by full path", () => {
    for (const command of ["gh auth token", "gh.exe auth token", `& "C:\\Program Files\\GitHub CLI\\gh.exe" auth token`, "glab.exe config get token"]) expect(readsToken(command)).toBe(true)
    for (const command of ["gh pr merge 1", "gh.exe pr merge 1", `& "C:\\Program Files\\GitHub CLI\\gh.exe" pr merge 1`, "glab.exe mr merge 1"]) expect(rawPrCommand(command)).toBe(true)
    for (const command of ["gh pr list", "gh.exe pr diff 1", "gh.exe repo view"]) expect(rawPrCommand(command)).toBe(false)
  })
})
