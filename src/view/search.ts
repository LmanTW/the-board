/**
 * Whether a list row matches what was typed in a dialog's search box. Every word typed has to be somewhere in the row (its title,
 * its description or the text at its right), in any order, ignoring case: "work billing" finds a row for ".../work/.../billing-service".
 * Nothing typed matches everything.
 */
export function matchesQuery(query: string, parts: ReadonlyArray<string | undefined>): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = parts
    .filter((part): part is string => !!part)
    .join(" ")
    .toLowerCase()
  return words.every((word) => haystack.includes(word))
}
