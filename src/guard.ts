const RAW_PR = /(^|[\s;&|(`])gh\s+(?:-[^\s]+\s+)*pr\s+(create|comment|review|edit|ready|close|reopen|merge|checks|status|view|lock|unlock|update-branch)\b/
const RAW_API = /(^|[\s;&|(`])gh\s+api\b[^\n]*(\/pulls?\/|\/pulls\b|addPullRequest|resolveReviewThread|reviewThreads|pullRequest\()/

export function rawPrCommand(command: string) {
  return RAW_PR.test(command) || RAW_API.test(command)
}

export const RAW_PR_MESSAGE =
  "Do not use gh directly for pull requests. Use pr_create, pr_comment, pr_conversations, pr_reply, pr_edit, pr_close, pr_view, pr_status and pr_watch instead: they update the board for you. (gh pr diff, gh pr checkout and gh pr list are still allowed.)"
