import type { FfiBackend, FFICallbackInstance, FFIFunction, FFITypeOrString, Library, Pointer } from "./ffi.js"

// Browser FFI backend over opentui.wasm (wasm32). JavaScript memory is not addressable by native code, so
//   - typed-array arguments are copied into a scratch arena before the call and copied back after it,
//   - toArrayBuffer() returns a copy; a copy taken inside a native callback is written back when the
//     callback returns, which is how the measure callback hands its result to native code,
//   - callbacks become wasm functions in the module's indirect function table.
// Pointers are exposed as bigint, like node:ffi does, so core's existing pointer handling applies unchanged.

type Fn = (...args: any[]) => any

const POINTER_TYPES = new Set<string>(["ptr", "pointer", "buffer", "function", "callback", "cstring"])
const WIDE_TYPES = new Set<string>(["u64", "i64", "uint64_t", "int64_t"])
const SCRATCH_BYTES = 1 << 20

export interface WasmBackendOptions {
  /** The compiled module, or its bytes. */
  module: WebAssembly.Module | BufferSource
  /** Called for bytes the module writes to stdout or stderr. Dropped by default. */
  onWrite?: (fd: number, bytes: Uint8Array) => void
}

export interface WasmBackend extends FfiBackend {
  readonly memory: WebAssembly.Memory
  readonly exports: Record<string, unknown>
}

function leb(value: number): number[] {
  const out: number[] = []
  do {
    let byte = value & 0x7f
    value >>>= 7
    if (value !== 0) byte |= 0x80
    out.push(byte)
  } while (value !== 0)
  return out
}

const section = (id: number, body: number[]) => [id, ...leb(body.length), ...body]
const name = (text: string) => [...leb(text.length), ...[...text].map((char) => char.charCodeAt(0))]

function valueType(type: FFITypeOrString | string): number {
  if (WIDE_TYPES.has(type)) return 0x7e
  if (type === "f32" || type === "float") return 0x7d
  if (type === "f64" || type === "double") return 0x7c
  return 0x7f
}

/** A module that imports one JS function and re-exports it, which makes it a legal indirect-table entry. */
function trampolineBytes(params: number[], result: number | null): Uint8Array {
  const signature = [0x60, ...leb(params.length), ...params, ...(result === null ? [0] : [1, result])]
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, [1, ...signature]),
    ...section(2, [1, ...name("e"), ...name("f"), 0x00, 0x00]),
    ...section(7, [1, ...name("f"), 0x00, 0x00]),
  ])
}

export async function createWasmBackend(options: WasmBackendOptions): Promise<WasmBackend> {
  let memory!: WebAssembly.Memory
  const bytes = () => new Uint8Array(memory.buffer)
  const view = () => new DataView(memory.buffer)

  const wasi: Record<string, Fn> = {
    clock_time_get: (_id: number, _precision: bigint, out: number) => {
      view().setBigUint64(out, BigInt(Math.round(performance.now() * 1e6)), true)
      return 0
    },
    clock_res_get: (_id: number, out: number) => (view().setBigUint64(out, 1000n, true), 0),
    random_get: (pointer: number, length: number) => (crypto.getRandomValues(bytes().subarray(pointer, pointer + length)), 0),
    fd_write: (fd: number, iovs: number, count: number, written: number) => {
      let total = 0
      for (let index = 0; index < count; index++) {
        const start = view().getUint32(iovs + index * 8, true)
        const length = view().getUint32(iovs + index * 8 + 4, true)
        if (options.onWrite && (fd === 1 || fd === 2)) options.onWrite(fd, bytes().slice(start, start + length))
        total += length
      }
      view().setUint32(written, total, true)
      return 0
    },
    proc_exit: (code: number) => {
      throw new Error(`The OpenTUI module called proc_exit(${code})`)
    },
    fd_close: () => 0,
    fd_fdstat_get: () => 8, // EBADF
    fd_prestat_get: () => 8,
  }
  // Anything else answers ENOSYS: the module has no files or directories to reach.
  const wasiImports = new Proxy(wasi, { get: (target, key: string) => target[key] ?? (() => 52) })
  // The image decoders are not compiled in; their imports report failure.
  const envImports = new Proxy({} as Record<string, Fn>, { get: () => () => -1 })

  const module =
    options.module instanceof WebAssembly.Module ? options.module : await WebAssembly.compile(options.module)
  const instance = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: wasiImports,
    env: envImports,
  })
  const exports = instance.exports as Record<string, any>
  memory = exports.memory as WebAssembly.Memory
  const table = exports.__indirect_function_table as WebAssembly.Table | undefined
  exports._initialize?.()

  // Scratch arena for call arguments. Calls nest (a callback can call native code), so it is a stack.
  const arenaBase = exports.wasm_alloc(SCRATCH_BYTES) as number
  if (!arenaBase) throw new Error("Could not allocate the scratch arena")
  let arenaTop = 0
  const heapAllocations: number[] = []

  function allocate(length: number): number {
    const start = (arenaTop + 15) & ~15
    if (start + length <= SCRATCH_BYTES) {
      arenaTop = start + length
      return arenaBase + start
    }
    const address = exports.wasm_alloc(length) as number
    if (!address) throw new Error(`Could not allocate ${length} bytes in the OpenTUI module`)
    heapAllocations.push(address)
    return address
  }

  const asBytes = (value: ArrayBufferView | ArrayBuffer) =>
    value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : new Uint8Array(value.buffer as ArrayBuffer, value.byteOffset, value.byteLength)

  // Copies taken by toArrayBuffer inside a native callback are flushed back when the outermost frame ends.
  const callbackWrites: { address: number; copy: ArrayBuffer }[][] = []

  function pointerArgument(value: unknown, copies: { target: Uint8Array; address: number }[]): number {
    if (value == null) return 0
    if (typeof value === "number") return value >>> 0
    if (typeof value === "bigint") return Number(value)
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
      const source = asBytes(value)
      if (source.byteLength === 0) return 0
      const address = allocate(source.byteLength)
      bytes().set(source, address)
      copies.push({ target: source, address })
      return address
    }
    throw new TypeError("A pointer argument must be a number, bigint, ArrayBuffer or typed array")
  }

  function makeSymbol(symbol: string, definition: FFIFunction): Fn {
    const native = exports[symbol]
    if (typeof native !== "function") {
      return () => {
        throw new Error(`${symbol} is not available in the browser build of OpenTUI`)
      }
    }
    const argTypes = (definition.args ?? []) as string[]
    const returns = (definition.returns ?? "void") as string
    return (...values: unknown[]) => {
      const arenaMark = arenaTop
      const heapMark = heapAllocations.length
      const copies: { target: Uint8Array; address: number }[] = []
      try {
        const raw = new Array(argTypes.length)
        for (let index = 0; index < argTypes.length; index++) {
          const type = argTypes[index]!
          const value = values[index]
          if (POINTER_TYPES.has(type)) raw[index] = pointerArgument(value, copies)
          else if (WIDE_TYPES.has(type)) raw[index] = typeof value === "bigint" ? value : BigInt(Math.trunc(Number(value)))
          else if (type === "bool") raw[index] = value ? 1 : 0
          else raw[index] = Number(value)
        }
        const result = native(...raw)
        for (const copy of copies) copy.target.set(bytes().subarray(copy.address, copy.address + copy.target.byteLength))
        if (POINTER_TYPES.has(returns)) return BigInt((result as number) >>> 0)
        if (WIDE_TYPES.has(returns)) return result as bigint
        if (returns === "u32") return (result as number) >>> 0
        if (returns === "u8") return (result as number) & 0xff
        if (returns === "bool") return !!result
        return result
      } finally {
        arenaTop = arenaMark
        while (heapAllocations.length > heapMark) exports.wasm_free(heapAllocations.pop()!)
      }
    }
  }

  const freeSlots: number[] = []

  function createCallback(callback: Fn, definition: FFIFunction): FFICallbackInstance {
    if (!table) throw new Error("The OpenTUI module does not export its function table")
    const argTypes = (definition.args ?? []) as string[]
    const returns = (definition.returns ?? "void") as string
    const wrapper = (...raw: unknown[]) => {
      const writes: { address: number; copy: ArrayBuffer }[] = []
      callbackWrites.push(writes)
      try {
        const converted = raw.map((value, index) => {
          const type = argTypes[index]!
          if (POINTER_TYPES.has(type)) return BigInt((value as number) >>> 0)
          if (type === "u32") return (value as number) >>> 0
          if (type === "u8") return (value as number) & 0xff
          if (type === "bool") return !!value
          if (type === "u64" || type === "uint64_t") return BigInt.asUintN(64, value as bigint)
          return value
        })
        const result = callback(...converted)
        if (returns === "void") return undefined
        if (WIDE_TYPES.has(returns)) return typeof result === "bigint" ? result : BigInt(Math.trunc(Number(result ?? 0)))
        return Number(result ?? 0)
      } finally {
        callbackWrites.pop()
        for (const write of writes) bytes().set(new Uint8Array(write.copy), write.address)
      }
    }
    const result = returns === "void" ? null : valueType(returns)
    const trampoline = new WebAssembly.Instance(
      new WebAssembly.Module(trampolineBytes(argTypes.map(valueType), result)),
      { e: { f: wrapper } },
    ).exports.f as Function
    let slot = freeSlots.pop()
    if (slot === undefined) slot = table.grow(1)
    table.set(slot, trampoline)
    let closed = false
    return {
      ptr: BigInt(slot) as Pointer,
      threadsafe: false,
      close() {
        if (closed) return
        closed = true
        table.set(slot!, null)
        freeSlots.push(slot!)
      },
    }
  }

  const backend: WasmBackend = {
    memory,
    exports,
    suffix: "wasm",
    dlopen<Fns extends Record<string, FFIFunction>>(_path: string | URL, symbols: Fns): Library<Fns> {
      const callbacks = new Set<FFICallbackInstance>()
      let closed = false
      return {
        symbols: Object.fromEntries(
          Object.entries(symbols).map(([symbol, definition]) => [symbol, makeSymbol(symbol, definition)]),
        ) as Library<Fns>["symbols"],
        createCallback(callback, definition) {
          if (closed) throw new Error("Cannot create FFI callback after library.close() has been called")
          const instance = createCallback(callback, definition)
          callbacks.add(instance)
          return instance
        },
        close() {
          closed = true
          for (const callback of callbacks) callback.close()
          callbacks.clear()
        },
      }
    },
    ptr() {
      throw new Error("ptr() is not supported by the wasm backend: JavaScript memory is not addressable by native code")
    },
    toArrayBuffer(pointer, offset, length) {
      const address = Number(pointer) + (offset ?? 0)
      const copy = memory.buffer.slice(address, address + length)
      callbackWrites.at(-1)?.push({ address, copy })
      return copy
    },
  }
  return backend
}
