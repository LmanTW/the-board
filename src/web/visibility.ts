import { createSignal, type Accessor } from "solid-js"

/** The part of a browser's `document` that says whether the page is on screen. */
export interface DocumentLike {
  visibilityState: string
  addEventListener(type: "visibilitychange", listener: () => void): void
  removeEventListener(type: "visibilitychange", listener: () => void): void
}

export interface Visibility {
  /** True while the page is on screen. Reactive. */
  visible: Accessor<boolean>
  /** Calls `listener` each time the page comes back on screen. Returns the way to stop. */
  subscribe(listener: () => void): () => void
  dispose(): void
}

/** Follows whether the tab is visible, so a tab nobody looks at does not poll the server. Always visible without a document. */
export function trackVisibility(doc: DocumentLike | undefined = (globalThis as { document?: DocumentLike }).document): Visibility {
  const [visible, setVisible] = createSignal(doc ? doc.visibilityState !== "hidden" : true)
  const listeners = new Set<() => void>()
  const onChange = () => {
    const next = doc!.visibilityState !== "hidden"
    if (next === visible()) return
    setVisible(next)
    if (next) listeners.forEach((listener) => listener())
  }
  doc?.addEventListener("visibilitychange", onChange)
  return {
    visible,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    dispose() {
      doc?.removeEventListener("visibilitychange", onChange)
      listeners.clear()
    },
  }
}
