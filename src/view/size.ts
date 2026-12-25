import { createSignal } from "solid-js"

/** The part of a renderer a host reads its size from: OpenTUI's CliRenderer has all of it. */
export interface SizedRenderer {
  terminalWidth: number
  terminalHeight: number
  on(event: "resize", listener: (width?: number, height?: number) => void): unknown
  off(event: "resize", listener: (width?: number, height?: number) => void): unknown
}

/** A reactive width and height that follow the renderer's resize events. `dispose` stops following. */
export function trackSize(renderer: SizedRenderer) {
  const [size, setSize] = createSignal({ width: renderer.terminalWidth, height: renderer.terminalHeight })
  // The event carries the new size; the renderer's own fields are not always updated by then.
  const update = (width?: number, height?: number) => setSize({ width: width ?? renderer.terminalWidth, height: height ?? renderer.terminalHeight })
  renderer.on("resize", update)
  return { size, dispose: () => void renderer.off("resize", update) }
}
