// Native-library comparison run: same file, bun:ffi backend, no wasm injection.
import "../solid/scripts/preload.ts"
process.env.OPENTUI_LIB_PATH = process.env.NATIVE_SO
await import(process.argv[2]!)
