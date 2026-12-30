/** A key as OpenTUI reports it. */
export type KeyLike = { name: string; ctrl?: boolean; meta?: boolean; shift?: boolean }

/** Whether a key is the binding written like "ctrl+a": modifiers first, then the key's name. Exactly those modifiers, no more. */
export function bindMatches(bind: string, key: KeyLike): boolean {
  const parts = bind.toLowerCase().split("+").map((part) => part.trim()).filter(Boolean)
  const name = parts.at(-1)
  if (!name || key.name.toLowerCase() !== name) return false
  const modifiers = new Set(parts.slice(0, -1))
  return !!key.ctrl === modifiers.has("ctrl") && !!key.meta === (modifiers.has("meta") || modifiers.has("alt")) && !!key.shift === modifiers.has("shift")
}
