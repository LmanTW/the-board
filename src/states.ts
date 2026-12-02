export type StateDef = {
  id: string
  label: string
  description: string
  urgency: number
  terminal: boolean
}

// Display order and color both come from `urgency`: 0 = a human must act, 1 = no human needed.
// The board sorts ascending by it and blends red -> amber -> green along it.
export const STATES = [
  { id: "waiting_human", label: "Needs human", description: "Blocked on a human decision or approval.", urgency: 0.00, terminal: false },
  { id: "ready_to_merge", label: "Waiting to be merged", description: "Approved and green; waiting for a human to merge.", urgency: 0.12, terminal: false },
  { id: "blocked", label: "Blocked", description: "Blocked by something other than a human decision.", urgency: 0.25, terminal: false },
  { id: "resolving_conflicts", label: "Resolving conflicts", description: "The PR conflicts with its base branch and the agent is resolving it.", urgency: 0.32, terminal: false },
  { id: "fixing_ci", label: "Fixing CI", description: "CI failed and the agent is fixing it.", urgency: 0.38, terminal: false },
  { id: "addressing_review", label: "Addressing review", description: "Reviewer or bot feedback is being answered.", urgency: 0.50, terminal: false },
  { id: "waiting_review", label: "Waiting for review", description: "Review requested; no reviewer feedback yet.", urgency: 0.62, terminal: false },
  { id: "waiting_ci", label: "Waiting for CI", description: "Pushed; CI is running.", urgency: 0.75, terminal: false },
  { id: "verifying", label: "Verifying", description: "Running local tests, builds or gates.", urgency: 0.87, terminal: false },
  { id: "working", label: "Working", description: "Writing code or docs; nothing pushed for review yet.", urgency: 1.00, terminal: false },
  { id: "abandoned", label: "Abandoned", description: "Closed without merging.", urgency: 1.00, terminal: true },
] as const satisfies readonly StateDef[]

export type StateID = (typeof STATES)[number]["id"]
export const STATE_IDS = STATES.map((s) => s.id) as StateID[]
