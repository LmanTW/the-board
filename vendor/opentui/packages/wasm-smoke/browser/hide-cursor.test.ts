import { expect, test } from "bun:test"
import { hideCursor } from "./hide-cursor.ts"

test("the cursor is not painted, and the returned function paints it again", () => {
  const painted: string[] = []
  const renderer = { renderCursor: (col: number, row: number) => void painted.push(`${col},${row}`) }
  const restore = hideCursor(renderer)
  renderer.renderCursor(3, 4)
  expect(painted).toEqual([])
  restore()
  renderer.renderCursor(3, 4)
  expect(painted).toEqual(["3,4"])
})
