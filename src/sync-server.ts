import { createHash } from "node:crypto"
import { PARTS, type Part, type Parts } from "./sync.js"

/** A short fingerprint of a part. Two readings with the same data have the same one. */
export const hashPart = (value: unknown) => createHash("sha1").update(JSON.stringify(value)).digest("base64url").slice(0, 8)

export type SyncAnswer = { changed: Partial<{ [P in Part]: { hash: string; data: Parts[P] } }> }

/**
 * What to send back: for each wanted part, its data and hash, unless the caller already holds that very version. Names that
 * are not parts are ignored. Order and repeats in `want` do not matter.
 */
export function diffParts(parts: Parts, have: Record<string, string>, want: readonly string[]): SyncAnswer {
  const changed: Record<string, { hash: string; data: unknown }> = {}
  for (const name of new Set(want)) {
    if (!(PARTS as readonly string[]).includes(name)) continue
    const data = parts[name as Part]
    const hash = hashPart(data)
    if (have[name] !== hash) changed[name] = { hash, data }
  }
  return { changed } as SyncAnswer
}
