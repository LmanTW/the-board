// Launches headless Chromium on a URL, waits for body[data-state] (or document.title) to start with "done", prints #result and the
// console. Usage: bun browser/run-chromium.ts <chromium-binary> <url> [selector]
import { spawn } from "node:child_process"

const [binary, url, selector = "#result"] = process.argv.slice(2)
if (!binary || !url) throw new Error("usage: bun browser/run-chromium.ts <chromium> <url> [selector]")

const port = 9333
// A new profile every run, so cookies and localStorage from an earlier run never leak into this one.
const profile = `/tmp/chrome-profile-${process.pid}-${Date.now()}`
const chrome = spawn(
  binary,
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    // SCALE=1.5 loads the page at that device pixel ratio, as a high-density screen would.
    ...(process.env.SCALE ? [`--force-device-scale-factor=${process.env.SCALE}`] : []),
    // WINDOW=1100,650 sets the window size in CSS pixels (otherwise a scaled window is small and the board wraps).
    ...(process.env.WINDOW ? [`--window-size=${process.env.WINDOW}`] : []),
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ],
  { stdio: "ignore", env: { ...process.env, ...(process.env.FONTCONFIG_FILE ? { FONTCONFIG_FILE: process.env.FONTCONFIG_FILE } : {}) } },
)
const stop = () => {
  chrome.kill("SIGKILL")
  Bun.spawn(["rm", "-rf", profile])
}
process.on("exit", stop)

async function waitForTarget() {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as { type: string; webSocketDebuggerUrl: string }[]
      const page = targets.find((target) => target.type === "page")
      if (page) return page.webSocketDebuggerUrl
    } catch {}
    await Bun.sleep(100)
  }
  throw new Error("Chromium did not start")
}

const socket = new WebSocket(await waitForTarget())
await new Promise((resolve, reject) => ((socket.onopen = resolve), (socket.onerror = reject)))
let nextId = 0
const pending = new Map<number, (value: any) => void>()
const console_: string[] = []
socket.onmessage = (event) => {
  const message = JSON.parse(String(event.data))
  if (message.id !== undefined) pending.get(message.id)?.(message.result ?? message.error)
  else if (message.method === "Runtime.consoleAPICalled")
    console_.push(`[${message.params.type}] ${message.params.args.map((arg: any) => arg.value ?? arg.description ?? "").join(" ")}`)
  else if (message.method === "Runtime.exceptionThrown")
    console_.push(`[exception] ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`)
}
const send = (method: string, params: object = {}) =>
  new Promise<any>((resolve) => {
    const id = ++nextId
    pending.set(id, resolve)
    socket.send(JSON.stringify({ id, method, params }))
  })

await send("Runtime.enable")
await send("Page.enable")
// MOBILE="390 844 3" emulates a phone before the page loads, as a real phone is one from the start: a page that decides
// "touch screen or not" when it starts would otherwise see a desktop (the `mobile` script command applies it after the load).
if (process.env.MOBILE) {
  const [width, height, ratio = 3] = process.env.MOBILE.split(" ").map(Number)
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: ratio, mobile: true, screenOrientation: { type: height >= width ? "portraitPrimary" : "landscapePrimary", angle: height >= width ? 0 : 90 } })
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
  await send("Emulation.setEmitTouchEventsForMouse", { enabled: false })
}
if (process.env.SCHEME) await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: process.env.SCHEME }] })
await send("Page.navigate", { url })

// Optional script: a file of lines "type <text>" | "key <name>" | "wait <ms>" | "eval <js>" run after the page is ready.
const scriptPath = process.env.CDP_SCRIPT
async function waitForTitle() {
  for (let attempt = 0; attempt < 150; attempt++) {
    // The board page sets body[data-state]; the older smoke pages still set document.title.
    const value = (await send("Runtime.evaluate", { expression: 'document.body?.dataset.state || document.title' })).result?.value ?? ""
    if (value.startsWith("done")) return value
    await Bun.sleep(100)
  }
  return ""
}
if (scriptPath) {
  if (!process.env.NO_TITLE_WAIT) await waitForTitle()
  else await Bun.sleep(800)
  // Real input events: ghostty-web listens on a hidden textarea, so focus it and send key events through CDP.
  await send("Runtime.evaluate", { expression: "document.querySelector('textarea')?.focus()" })
  for (const line of (await Bun.file(scriptPath).text()).split("\n").filter(Boolean)) {
    const [command, ...rest] = line.split(" ")
    const argument = rest.join(" ")
    if (command === "type") {
      // One key event per character: ghostty-web turns keydown (not input events) into terminal data.
      for (const char of argument) {
        const code = char === " " ? "Space" : /[a-z]/i.test(char) ? `Key${char.toUpperCase()}` : /[0-9]/.test(char) ? `Digit${char}` : ""
        const vk = char.toUpperCase().charCodeAt(0)
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: char, code, windowsVirtualKeyCode: vk, text: char })
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: char, code, windowsVirtualKeyCode: vk })
      }
    }
    else if (command === "key") {
      const keys: Record<string, { key: string; code: string; vk: number; text?: string }> = {
        "1": { key: "1", code: "Digit1", vk: 49, text: "1" }, "2": { key: "2", code: "Digit2", vk: 50, text: "2" }, "3": { key: "3", code: "Digit3", vk: 51, text: "3" },
        Enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
        Escape: { key: "Escape", code: "Escape", vk: 27 },
        Tab: { key: "Tab", code: "Tab", vk: 9 },
        ArrowDown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
        ArrowUp: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
        Backspace: { key: "Backspace", code: "Backspace", vk: 8 },
      }
      // key ctrl+a, key alt+x, key ctrl+shift+p: modifiers first, then the key as above.
      const parts = argument.split("+")
      const name = parts.pop()!
      const mods = parts.map((m) => m.toLowerCase())
      const modifiers = (mods.includes("alt") ? 1 : 0) | (mods.includes("ctrl") ? 2 : 0) | (mods.includes("meta") ? 4 : 0) | (mods.includes("shift") ? 8 : 0)
      const info = keys[name] ?? (name.length === 1
        ? { key: name, code: /[a-z]/i.test(name) ? `Key${name.toUpperCase()}` : "", vk: name.toUpperCase().charCodeAt(0), text: name }
        : undefined)
      if (!info) throw new Error(`unknown key "${argument}" in ${scriptPath}`)
      // A key with ctrl or alt held sends no text, as a real keyboard does.
      const text = modifiers & (1 | 2 | 4) ? undefined : info.text
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: info.key, code: info.code, windowsVirtualKeyCode: info.vk, text, modifiers })
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: info.key, code: info.code, windowsVirtualKeyCode: info.vk, modifiers })
    } else if (command === "fill") {
      // fill <css selector> <text>: set a form field's value (the text may come from $ENV_NAME)
      const [selector, ...words] = argument.split(" ")
      const raw = words.join(" ")
      const text = raw.startsWith("$") ? (process.env[raw.slice(1)] ?? "") : raw
      await send("Runtime.evaluate", { expression: `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.value = ${JSON.stringify(text)}; })()` })
    } else if (command === "submit") {
      await send("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(argument)}).click()` })
    } else if (command === "mouse") {
      // mouse <move|click> <x> <y> in page pixels, so the page decides which cell that is.
      const [kind, x, y] = argument.split(" ")
      const point = { x: Number(x), y: Number(y) }
      if (kind === "move") await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point })
      else {
        await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...point })
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", buttons: 0, clickCount: 1, ...point })
      }
    } else if (command === "screenshot") {
      // screenshot <path>: a PNG of the page as it is drawn, so colours and layout can be looked at, not only read as text
      const shot = await send("Page.captureScreenshot", { format: "png" })
      await Bun.write(argument, Buffer.from(shot.data, "base64"))
      console.log("eval: screenshot", argument)
    } else if (command === "wheel") {
      // wheel <x> <y> <deltaY> [count] [deltaMode]: count wheel events, as a mouse notch (100) or a trackpad (small deltas)
      const [x, y, deltaY, count = "1"] = argument.split(" ")
      for (let i = 0; i < Number(count); i++) {
        await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: Number(x), y: Number(y), deltaX: 0, deltaY: Number(deltaY) })
        await Bun.sleep(8)
      }
    } else if (command === "viewport") {
      // viewport <width> <height> [device pixel ratio]
      const [width, height, ratio = 1] = argument.split(" ").map(Number)
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: ratio, mobile: false })
    } else if (command === "mobile") {
      // mobile <width> <height> [device pixel ratio]: a phone, with touch events and a visual viewport, not a small desktop window
      const [width, height, ratio = 3] = argument.split(" ").map(Number)
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: ratio, mobile: true, screenOrientation: { type: height >= width ? "portraitPrimary" : "landscapePrimary", angle: height >= width ? 0 : 90 } })
      await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
      await send("Emulation.setEmitTouchEventsForMouse", { enabled: false })
    } else if (command === "tap") {
      // tap <x> <y>: a finger down and up, which the browser turns into mouse events as on a phone
      const [x, y] = argument.split(" ").map(Number)
      await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
      await Bun.sleep(40)
      await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    } else if (command === "swipe") {
      // swipe <x1> <y1> <x2> <y2> [steps]: a finger dragged from one point to another
      const [x1, y1, x2, y2, steps = 12] = argument.split(" ").map(Number)
      await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x1, y: y1 }] })
      for (let i = 1; i <= steps; i++) {
        await Bun.sleep(16)
        await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x1 + ((x2 - x1) * i) / steps, y: y1 + ((y2 - y1) * i) / steps }] })
      }
      await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    } else if (command === "flick") {
      // flick <x1> <y1> <x2> <y2> [ms]: a quick stroke of a finger that lifts at full speed, as a fling does. The events are sent on
      // schedule without waiting for each answer: waiting stretches the stroke to several times its length and makes it slow.
      const [x1, y1, x2, y2, ms = 120] = argument.split(" ").map(Number)
      const steps = Math.max(4, Math.round(ms / 8))
      const pending: Promise<unknown>[] = [send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x1, y: y1 }] })]
      for (let i = 1; i <= steps; i++) {
        await Bun.sleep(ms / steps)
        pending.push(send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x1 + ((x2 - x1) * i) / steps, y: y1 + ((y2 - y1) * i) / steps }] }))
      }
      pending.push(send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }))
      await Promise.all(pending)
    } else if (command === "scheme") {
      // scheme <light|dark|none>: what the browser reports for prefers-color-scheme, as the user's system setting would. The page is already loaded.
      const value = argument.trim()
      await send("Emulation.setEmulatedMedia", { features: value === "none" ? [] : [{ name: "prefers-color-scheme", value }] })
    } else if (command === "wait") await Bun.sleep(Number(argument))
    else if (command === "eval") console.log("eval:", JSON.stringify((await send("Runtime.evaluate", { expression: argument, awaitPromise: true })).result?.value))
  }
}

const title = await waitForTitle()
if (!title) console_.push("[runner] page never set a done title within 15s")
const text = (await send("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(selector)})?.textContent ?? "(no element)"` })).result?.value
console.log("title:", title)
console.log(text)
if (console_.length) console.log("--- browser console\n" + console_.join("\n"))
stop()
process.exit(title === "done-ok" ? 0 : 1)
