// OpenCode's TUI never shows the terminal's cursor over a dialog's search box (it sends "hide cursor" and leaves it so), but OpenTUI in
// the browser asks for a visible one there, and ghostty-web draws it as a solid block over the first letter. The page hides it: no
// cursor is ever painted.

interface CursorRenderer {
  renderCursor(col: number, row: number): void
}

/** Stops the renderer from painting the cursor. Returns a function that puts the original back. */
export function hideCursor(renderer: CursorRenderer) {
  const original = renderer.renderCursor
  renderer.renderCursor = () => {}
  return () => {
    renderer.renderCursor = original
  }
}
