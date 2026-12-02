// Adapts a ghostty-web Terminal to the stdin/stdout pair createCliRenderer expects, the same shape
// @opentui/ssh builds for a remote channel: the renderer writes ANSI to stdout, and the terminal's input
// (keys, mouse, paste, replies to queries) is pushed into stdin.
import { Readable, Writable } from "node:stream"

export interface GhosttyTerminalLike {
  cols: number
  rows: number
  write(data: string | Uint8Array): void
  onData(listener: (data: string) => void): { dispose(): void }
  onResize(listener: (size: { cols: number; rows: number }) => void): { dispose(): void }
}

export function createGhosttyStreams(terminal: GhosttyTerminalLike) {
  const encoder = new TextEncoder()
  const stdin = new Readable({ read() {} })
  const stdout = new Writable({
    write(chunk, _encoding, done) {
      terminal.write(chunk instanceof Uint8Array ? chunk : encoder.encode(String(chunk)))
      done()
    },
  }) as Writable & { columns: number; rows: number; isTTY: boolean }
  stdout.columns = terminal.cols
  stdout.rows = terminal.rows
  stdout.isTTY = true

  const subscriptions = [
    terminal.onData((data) => stdin.push(Buffer.from(encoder.encode(data)))),
    terminal.onResize(({ cols, rows }) => {
      stdout.columns = cols
      stdout.rows = rows
      stdout.emit("resize")
    }),
  ]
  return {
    /** Feeds bytes to the application as if the user had typed them (mouse reports use this). */
    inject: (data: string) => void stdin.push(Buffer.from(encoder.encode(data))),
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    dispose() {
      for (const subscription of subscriptions) subscription.dispose()
      stdin.destroy()
      stdout.destroy()
    },
  }
}
