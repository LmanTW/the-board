/**
 * A comment that mentions @claude is a request for a review, and Claude ignores it unless the comment STARTS with
 * "@claude review". Returns what is wrong with the comment, or undefined when it is fine or is no request at all.
 */
export function reviewRequestProblem(body: string): string | undefined {
  if (!/(^|[^\w@/])@claude(?![\w-])/i.test(body)) return undefined
  if (/^\s*@claude review\b/.test(body)) return undefined
  return [
    'A comment that mentions @claude is a request for a review, and Claude ignores it unless the comment STARTS with "@claude review".',
    "Nothing was posted. Put the request first and the rest after it, for example:",
    "",
    '  @claude review head <sha>',
    "",
    "  <your status text>",
    "",
    "Call pr_comment again. If you only meant to refer to Claude and not ask for a review, write \"Claude\" without the @.",
  ].join("\n")
}

// Claude only reacts to a comment that starts with "@claude review", so a request has to begin with exactly that.
export const REVIEW_REQUEST = "@claude review this pull request."
