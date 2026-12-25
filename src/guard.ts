const RAW_PR = /(^|[\s;&|(`])gh\s+(?:-[^\s]+\s+)*pr\s+(create|comment|review|edit|ready|close|reopen|merge|checks|status|view|lock|unlock|update-branch)\b/
const RAW_API = /(^|[\s;&|(`])gh\s+api\b[^\n]*(\/pulls?\/|\/pulls\b|addPullRequest|resolveReviewThread|reviewThreads|pullRequest\()/
const RAW_MR = /(^|[\s;&|(`])glab\s+(?:-[^\s=]+(?:=\S+|\s+[^\s-]\S*)?\s+)*mr\s+(create|new|note|update|close|reopen|merge|approve|revoke|rebase|subscribe|unsubscribe|view|todo|delete)\b/
const RAW_GLAB_API = /(^|[\s;&|(`])glab\s+api\b[^\n]*(merge_requests|mergeRequest|discussion|resolveReviewThread)/

export function rawPrCommand(command: string) {
  return RAW_PR.test(command) || RAW_API.test(command) || RAW_MR.test(command) || RAW_GLAB_API.test(command)
}

export const RAW_PR_MESSAGE =
  "Do not use gh or glab directly for pull requests or merge requests. Use pr_create, pr_comment, pr_conversations, pr_reply, pr_edit, pr_close, pr_view and pr_status instead: they update the board for you and work on GitHub and GitLab. (gh pr diff, gh pr checkout and gh pr list, and glab mr diff, glab mr checkout and glab mr list are still allowed.)"
