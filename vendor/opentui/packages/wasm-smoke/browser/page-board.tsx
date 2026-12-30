/** @jsxImportSource @opentui/solid */
// The real board view (the-board/src/view/Board.tsx) in a browser tab: opentui.wasm draws, ghostty-web displays.
import { init, Terminal } from "ghostty-web"
import { fitTerminal } from "./fit.ts"
import { fontSizeFor, isTouchDevice, keepKeyboardDown } from "./touch.ts"
import { followScheme, hexOf, palettes, type Scheme } from "../../../../../src/web/theme.ts"
import { trackVisibility } from "../../../../../src/web/visibility.ts"
import { patchCellGlyphs } from "./cell-glyphs.ts"
import { hideCursor } from "./hide-cursor.ts"
import { alignRenderer, keepCanvasSizeExact } from "./pixel-grid.ts"
import { createGhosttyStreams } from "./ghostty-streams.ts"
import { forwardMouse } from "./ghostty-mouse.ts"
import { createStubApi } from "./board-stub.ts"
import { createHttpApi } from "../../../../../src/web/api.ts"
import { sessionUrl } from "../../../../../src/web/session-url.ts"
import { askForPassword, signInQuietly } from "./board-signin.ts"

const status = document.getElementById("result")!
const step = (name: string) => (status.textContent = "step: " + name)
try {
  step("ghostty")
  await init()
  // The board's own monospace font (the plugin serves it, see serve-hook.ts), so it looks the same on every system.
  // The terminal measures a cell once, when it starts, so the font has to be loaded by then: a fallback font measured
  // instead would size the grid for the wrong glyph widths. If the font cannot load, the system's monospace is used.
  const family = document.body.dataset.boardFont
  let fontFamily = "monospace"
  if (family) {
    const loaded = await Promise.all(["400", "700"].map((weight) => document.fonts.load(`${weight} 13px "${family}"`))).then(
      (faces) => faces.every((face) => face.length > 0),
      () => false,
    )
    if (loaded) fontFamily = `"${family}", monospace`
    else step("font")
  }
  // On a phone the text is larger (a finger and arm's length), and the on-screen keyboard never opens by itself.
  const touchScreen = isTouchDevice()
  const fontSize = fontSizeFor(touchScreen)
  // The board follows the browser's light or dark setting, live. The grid's colors come from the same palette as the board's own.
  const scheme = followScheme()
  const visibility = trackVisibility()
  const gridTheme = (s: Scheme) => ({ background: hexOf(palettes[s].background), foreground: hexOf(palettes[s].text.base) })
  const terminal = new Terminal({ cols: 90, rows: 32, fontSize, fontFamily, theme: gridTheme(scheme.scheme()) })
  terminal.open(document.getElementById("terminal")!)
  // ghostty-web focuses its hidden text field on every touch, which raises the keyboard. inputmode="none" keeps the field
  // focused, so a hardware keyboard still types, and keeps the on-screen one down.
  if (touchScreen) keepKeyboardDown(document.getElementById("terminal")!)
  document.documentElement.dataset.scheme = scheme.scheme()
  // Fill the window with whole cells and keep doing so as it resizes. ghostty-web's FitAddon reserves room for a
  // scrollbar this page never shows, which left a strip beside the grid; see browser/fit.ts.
  const fit = fitTerminal(terminal as any, document.getElementById("terminal")!)
  // ghostty-web paints each cell as text, so "█" and the line characters stop short of the cell edges: a scrollbar
  // thumb shows seams and rules look dashed. Draw them as exact rectangles instead (browser/cell-glyphs.ts).
  patchCellGlyphs((terminal as any).renderer)
  // OpenCode's TUI shows no cursor over a dialog's search box; ghostty-web would draw a block over its first letter (browser/hide-cursor.ts).
  hideCursor((terminal as any).renderer)
  // Cells that are a whole number of device pixels, so rows never blend into each other at 1.25x or 1.5x, and the
  // grid follows browser zoom or a move to another screen (browser/pixel-grid.ts).
  // Cells exactly as wide as a character of the board's font, at every display scale (see planCell in pixel-grid.ts).
  const measuring = document.createElement("canvas").getContext("2d")!
  keepCanvasSizeExact((terminal as any).renderer.canvas)
  const pixelGrid = alignRenderer((terminal as any).renderer, {
    onChange: () => fit.apply(),
    exactWidth: {
      fontSize,
      advance: (size) => {
        measuring.font = `${size}px ${fontFamily}`
        return measuring.measureText("M").width
      },
    },
  })
  fit.apply()
  step("core")
  const core = await import("@opentui/core")
  const { render } = await import("@opentui/solid")
  const { createWebHost } = await import("../../../../../src/web/host.tsx")
  const streams = createGhosttyStreams(terminal as any)
  const reports: string[] = []
  ;(globalThis as any).__mouseReports = reports
  forwardMouse(terminal as any, (report) => {
    reports.push(JSON.stringify(report))
    streams.inject(report)
  })
  const renderer = await core.createCliRenderer({
    stdin: streams.stdin,
    stdout: streams.stdout,
    width: terminal.cols,
    height: terminal.rows,
    exitOnCtrlC: false,
    exitSignals: [],
    consoleMode: "disabled",
    targetFps: 30,
    remote: true,
    externalOutputMode: "passthrough",
  })
  // The page server holds the OpenCode password behind a session cookie and adds the Authorization header itself,
  // so the page calls its own origin without a password. ?server= is only for a page opened against an OpenCode
  // server directly, and ?sample=1 shows sample data with no server at all.
  // Served by the board plugin on OpenCode's own port, the page lives under a prefix (data-board-base="/board/") and
  // calls OpenCode's API directly with OpenCode's own sign-in. Served by browser/serve.ts it lives at the root and
  // uses that server's login form and proxy.
  const base = document.body.dataset.boardBase
  const query = new URLSearchParams(location.search)
  // On OpenCode's own port the page is public and signs in over the API: with the session cookie when the browser
  // has one, else with one password form (see browser/board-signin.ts).
  let pagePassword: string | undefined
  if (base && !query.get("sample")) {
    const quiet = await signInQuietly()
    const signedIn = quiet ?? (await askForPassword())
    pagePassword = signedIn.password
  }
  const direct = query.get("server")
  const live = query.get("sample") ? null : (direct ?? location.origin)
  // OpenTUI learns about size changes from SIGWINCH on the real stdout only, so hand it each new size.
  terminal.onResize(({ cols, rows }) => renderer.resize(cols, rows))
  const stub = createStubApi()
  const remembered = live ? localStorage.getItem("the-board.directory") : null
  // With nothing remembered and no ?directory=, open the most recently active project (see below).
  let initialDirectory = remembered ?? query.get("directory") ?? "/"
  const api = live
    ? createHttpApi({
        baseUrl: live,
        password: direct ? (query.get("password") ?? "") : pagePassword,
        directory: initialDirectory,
        // The last board of each project is kept here, so a reload or a switch paints at once and refreshes behind it.
        storage: localStorage,
        // A 401 means the session ended (timeout, restart, or a changed password): back to the sign-in form.
        onSignedOut: () => (base ? location.reload() : location.assign("/login")),
      })
    : stub.api
  const httpApi = live ? (api as ReturnType<typeof createHttpApi>) : undefined
  if (httpApi && !remembered && !query.get("directory")) {
    const projects = await httpApi.projects().catch(() => [])
    if (projects[0]) {
      initialDirectory = projects[0].directory
      httpApi.setDirectory(initialDirectory)
    }
  }
  // From here the grid follows the browser's setting live: its own default colors, then a full repaint, since the terminal
  // only redraws what changed and every cell's color has. OpenTUI redraws the cells it set a color on, because the board reads
  // its palette when it draws (see theme.ts).
  scheme.subscribe((s) => {
    document.documentElement.dataset.scheme = s
    const grid = (terminal as any).renderer
    grid?.setTheme(gridTheme(s))
    grid?.render((terminal as any).wasmTerm, true, (terminal as any).viewportY ?? 0, terminal as any, 1)
    renderer.requestRender()
  })
  const web = createWebHost({
    api,
    renderer,
    // https, or this very machine, is private enough for a token; anything else is not.
    insecure: !!live && location.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname),
    theme: scheme.theme,
    touch: touchScreen,
    visible: visibility.visible,
    directory: live ? initialDirectory : query.get("sample") ? "/home/someone/work/clients/acme-corporation/internal/billing-service" : undefined,
    // The sample page lists a few projects with long paths, so the switcher can be looked at without a server.
    projects: httpApi
      ? () => httpApi.projects()
      : query.get("sample")
        ? async () => [
            { directory: "/root/projects/the-board", name: "the-board" },
            { directory: "/root/projects/opentui-wasm/upstream/packages/wasm-smoke", name: "wasm-smoke" },
            { directory: "/home/someone/work/clients/acme-corporation/internal/billing-service", name: "billing-service" },
          ]
        : undefined,
    // Only a page that signed in through the login form has a session to end.
    // On OpenCode's own port the sign-in belongs to OpenCode (a pairing cookie or the browser's saved credentials), which a page cannot end.
    onSignOut: live && !direct && !base ? () => (httpApi?.clearCache(), void fetch("/logout", { method: "POST", credentials: "same-origin" }).finally(() => location.assign("/login"))) : undefined,
    onDirectory: (directory) => {
      // The API reads the directory at each call, so switching is one assignment plus a reload of the view.
      httpApi?.setDirectory(directory)
      localStorage.setItem("the-board.directory", directory)
    },
    // On OpenCode's own port its web app is on this origin, so a session opens there, in a new tab. The page server
    // on a port of its own has no app beside it.
    sessionUrl: base ? (sessionID: string) => sessionUrl(location.origin, sessionID) : undefined,
    // The terminal keeps a hidden text field focused, and any other element that takes focus makes the page hang, so the
    // text goes through that field and its old value is put back. The async clipboard API (https or localhost only) is the fallback.
    copy: (text) => {
      ;((globalThis as any).__copied ??= []).push(text)
      const field = document.activeElement
      if (field instanceof HTMLTextAreaElement) {
        const { value, selectionStart, selectionEnd } = field
        field.value = text
        field.select()
        let copied = false
        try {
          copied = document.execCommand("copy")
        } catch {}
        field.value = value
        field.setSelectionRange(selectionStart, selectionEnd)
        if (copied) return true
      }
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).catch(() => {})
        return true
      }
      return false
    },
    // Open links in a new tab, as a link on a web page would.
    openUrl: (url) => {
      ;((globalThis as any).__opened ??= []).push(url)
      window.open(url, "_blank", "noopener")
    },
  })
  step("render")
  await render(() => <web.App />, renderer)
  const g = globalThis as any
  g.__stub = stub
  g.__renderer = renderer
  g.__terminal = terminal
  g.__fit = fit
  g.__pixelGrid = pixelGrid
  g.__host = web.host
  g.__web = web
  g.__readScreen = () => {
    const lines: string[] = []
    for (let row = 0; row < terminal.rows; row++) lines.push(terminal.buffer.active.getLine(row)?.translateToString(true) ?? "")
    return lines.join("\n")
  }
  await new Promise((resolve) => setTimeout(resolve, 600))
  status.textContent = "OK"
  status.style.display = "none"
  // The title is the page's real name (set in its HTML). The test runner reads this attribute instead.
  document.body.dataset.state = "done-ok"
} catch (error) {
  status.textContent = "ERROR\n" + (error instanceof Error ? (error.stack ?? error.message) : String(error))
  document.body.dataset.state = "done-error"
}
