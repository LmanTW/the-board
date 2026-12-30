type Call = { sessionID: string; tool: string; at: number }

export class ToolTracker {
  private calls = new Map<string, Call>()

  constructor(
    private maxAgeMs = 10 * 60_000,
    private now: () => number = Date.now,
  ) {}

  begin(id: string, sessionID: string, tool: string, signal?: AbortSignal) {
    this.calls.set(id, { sessionID, tool, at: this.now() })
    signal?.addEventListener("abort", () => this.calls.delete(id), { once: true })
  }

  end(id: string) {
    return this.calls.delete(id)
  }

  busy(sessionID: string) {
    const now = this.now()
    let found = false
    for (const [id, call] of this.calls) {
      if (now - call.at > this.maxAgeMs) this.calls.delete(id)
      else if (call.sessionID === sessionID) found = true
    }
    return found
  }

  /** Forgets every call of a session. For a session that OpenCode says is idle: no tool can be running in it, whatever was never ended. */
  clear(sessionID: string) {
    let dropped = 0
    for (const [id, call] of this.calls) {
      if (call.sessionID !== sessionID) continue
      this.calls.delete(id)
      dropped++
    }
    return dropped
  }

  get size() {
    return this.calls.size
  }
}
