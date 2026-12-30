const RAW_PR = /(^|[\s;&|(`\\/])gh(?:\.exe)?[\"']?\s+(?:-[^\s]+\s+)*pr\s+(create|comment|review|edit|ready|close|reopen|merge|checks|status|view|lock|unlock|update-branch)\b/
const RAW_API = /(^|[\s;&|(`\\/])gh(?:\.exe)?[\"']?\s+api\b[^\n]*(\/pulls?\/|\/pulls\b|addPullRequest|resolveReviewThread|reviewThreads|pullRequest\()/
const RAW_MR = /(^|[\s;&|(`\\/])glab(?:\.exe)?[\"']?\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*mr\s+(create|new|note|update|close|reopen|merge|approve|revoke|rebase|subscribe|unsubscribe|view|todo|delete)\b/
const RAW_GLAB_API = /(^|[\s;&|(`\\/])glab(?:\.exe)?[\"']?\s+api\b[^\n]*(merge_requests|mergeRequest|discussion|resolveReviewThread)/

// The accounts file holds tokens. The board's tools never need an agent to read it, and an agent has no business with a login.
const TOKEN_FILE = /the-board[\\/]+accounts\.json|(?:gh(?:\.exe)?[\"']?\s+auth\s+token|glab(?:\.exe)?[\"']?\s+config\s+get\s+token|glab(?:\.exe)?[\"']?\s+auth\s+status\s+[^\n]*(?:-t|--show-token))/

export function rawPrCommand(command: string) {
  return RAW_PR.test(command) || RAW_API.test(command) || RAW_MR.test(command) || RAW_GLAB_API.test(command)
}

/** A command that would print an account's token: the board's own file, or a CLI asked for its token. */
export function readsToken(command: string) {
  return TOKEN_FILE.test(command)
}

export const TOKEN_MESSAGE = "Do not read git host tokens: the board signs in for you with the accounts a person added on the board (press a). Use pr_create, pr_view, pr_status and the other pr_ tools."

export const RAW_PR_MESSAGE =
  "Do not use gh or glab directly for pull requests or merge requests. Use pr_create, pr_comment, pr_conversations, pr_reply, pr_edit, pr_close, pr_view and pr_status instead: they update the board for you and work on GitHub and GitLab. (gh pr diff, gh pr checkout and gh pr list, and glab mr diff, glab mr checkout and glab mr list are still allowed.)"
