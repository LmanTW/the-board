// Smoke test: load opentui.wasm, build a box with a label through the C ABI, render one frame, print the ANSI.
const wasmPath = process.argv[2] ?? "../native/lib/wasm/opentui.wasm"
const WIDTH = 24
const HEIGHT = 5
const ABI = 2

let memory: WebAssembly.Memory
const u8 = () => new Uint8Array(memory.buffer)
const dv = () => new DataView(memory.buffer)

const wasi = {
  clock_time_get: (_id: number, _precision: bigint, out: number) => {
    dv().setBigUint64(out, BigInt(Math.round(performance.now() * 1e6)), true)
    return 0
  },
  clock_res_get: (_id: number, out: number) => (dv().setBigUint64(out, 1000n, true), 0),
  random_get: (ptr: number, len: number) => (crypto.getRandomValues(u8().subarray(ptr, ptr + len)), 0),
  fd_write: (_fd: number, iovs: number, count: number, written: number) => {
    let total = 0
    for (let i = 0; i < count; i++) total += dv().getUint32(iovs + i * 8 + 4, true)
    dv().setUint32(written, total, true)
    return 0
  },
  proc_exit: (code: number) => {
    throw new Error(`proc_exit(${code})`)
  },
  fd_close: () => 0,
  fd_fdstat_get: () => 8,
  fd_prestat_get: () => 8,
}
const wasiImport = new Proxy(wasi as Record<string, (...args: any[]) => number>, {
  get: (target, name: string) => target[name] ?? (() => 52),
})
const env = new Proxy({} as Record<string, () => number>, { get: () => () => -1 })

const { instance } = await WebAssembly.instantiate(await Bun.file(wasmPath).arrayBuffer(), {
  wasi_snapshot_preview1: wasiImport,
  env,
})
memory = instance.exports.memory as WebAssembly.Memory
const x = instance.exports as Record<string, any>
x._initialize()

const alloc = (size: number) => {
  const pointer = x.wasm_alloc(size) as number
  if (!pointer) throw new Error("wasm_alloc failed")
  u8().fill(0, pointer, pointer + size)
  return pointer
}
const check = (name: string, status: number) => {
  if (status !== 0) throw new Error(`${name} failed with status ${status}`)
}

// Records
const contextOptions = alloc(32)
dv().setUint32(contextOptions + 0, 32, true)
dv().setUint32(contextOptions + 4, ABI, true)
dv().setUint32(contextOptions + 12, 256, true) // object_capacity
dv().setUint32(contextOptions + 16, WIDTH * HEIGHT * 4, true) // render_cells_max
const contextOut = alloc(4)
check("ot_context_create", x.ot_context_create(contextOptions, contextOut))
const context = dv().getUint32(contextOut, true)
console.log("abi version:", x.ot_context_abi_version())

const sessionOptions = alloc(32)
dv().setUint32(sessionOptions + 0, 32, true)
dv().setUint32(sessionOptions + 4, ABI, true)
dv().setUint32(sessionOptions + 8, 4096, true) // chunk_size
dv().setUint32(sessionOptions + 12, 16, true) // span_capacity
dv().setBigUint64(sessionOptions + 16, 1n << 20n, true) // max_bytes
dv().setUint32(sessionOptions + 24, 16, true) // control_capacity
const session = alloc(16)
check("ot_session_create", x.ot_session_create(context, sessionOptions, session))

const rendererOptions = alloc(24)
dv().setUint32(rendererOptions + 0, 24, true)
dv().setUint32(rendererOptions + 4, ABI, true)
dv().setUint32(rendererOptions + 8, WIDTH, true)
dv().setUint32(rendererOptions + 12, HEIGHT, true)
dv().setUint32(rendererOptions + 16, 1, true) // remote: no terminal environment is read
check("ot_session_attach_renderer", x.ot_session_attach_renderer(context, session, rendererOptions))

const root = alloc(16)
const box = alloc(16)
const label = alloc(16)
check("create root", x.ot_scene_create_node(context, session, 0, 1, root))
check("create box", x.ot_scene_create_node(context, session, 1, 2, box))
check("create text", x.ot_scene_create_node(context, session, 2, 3, label))

const paint = alloc(80)
dv().setUint32(paint + 0, 80, true)
dv().setUint32(paint + 4, ABI, true)
dv().setFloat32(paint + 12, 1, true) // opacity
dv().setUint32(paint + 32, 15, true) // border_sides: all four
for (let i = 0; i < 4; i++) dv().setUint16(paint + 48 + i * 2, 255, true) // border_color
check("set paint", x.ot_scene_set_paint(context, box, paint))

const text = new TextEncoder().encode("Hello from WASM")
const textPtr = alloc(text.length)
u8().set(text, textPtr)
check("set text", x.ot_scene_set_text(context, label, textPtr, text.length))
check("move box", x.ot_scene_move_node(context, box, root, 0))
check("move label", x.ot_scene_move_node(context, label, box, 0))

const background = alloc(8)
dv().setUint16(background + 6, 255, true)
const frame = alloc(112)
dv().setUint32(frame + 0, 112, true)
dv().setUint32(frame + 4, ABI, true)
check("ot_scene_paint", x.ot_scene_paint(context, session, background, 0, 0, frame))
console.log("frame kind:", dv().getUint32(frame + 88, true), "size:", dv().getUint32(frame + 96, true), "x", dv().getUint32(frame + 100, true))

const commitStatus = alloc(4)
check("ot_scene_frame_commit", x.ot_scene_frame_commit(context, session, frame, 0, commitStatus))
console.log("commit status:", dv().getUint32(commitStatus, true), "(0 presented, 1 pending)")

const capacity = 16384
const bytes = alloc(capacity)
const ticket = alloc(32)
let output = new Uint8Array(0)
for (;;) {
  check("ot_session_read_output", x.ot_session_read_output(context, session, bytes, capacity, ticket))
  const count = dv().getUint32(ticket + 24, true)
  if (count === 0) break
  output = new Uint8Array([...output, ...u8().slice(bytes, bytes + count)])
  check("ot_session_complete_output", x.ot_session_complete_output(context, session, ticket, 1))
}
console.log("output bytes:", output.length)
const raw = new TextDecoder().decode(output)
console.log(JSON.stringify(raw).slice(0, 600))

// Crude screen: apply cursor-position escapes and printable text.
const grid = Array.from({ length: HEIGHT }, () => Array(WIDTH).fill(" "))
let row = 0
let col = 0
for (let i = 0; i < raw.length; i++) {
  const ch = raw[i]
  if (ch === "\x1b" && raw[i + 1] === "[") {
    let j = i + 2
    while (j < raw.length && !/[@-~]/.test(raw[j])) j++
    const params = raw.slice(i + 2, j)
    if (raw[j] === "H") {
      const [r, c] = params.split(";").map((n) => Number(n) || 1)
      row = r - 1
      col = (c ?? 1) - 1
    }
    i = j
  } else if (ch >= " ") {
    if (grid[row]?.[col] !== undefined) grid[row][col] = ch
    col++
  }
}
console.log(grid.map((line) => line.join("")).join("\n"))
