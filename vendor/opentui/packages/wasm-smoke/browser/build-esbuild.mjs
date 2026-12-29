// esbuild variant of browser/build.ts. Bun's bundler starts async module initialisers (top-level await) without
// waiting for each one before running modules that depend on them, so @opentui/solid's classes were created while
// @opentui/core's were still undefined. esbuild keeps ESM evaluation order.
// Usage: bun browser/build-esbuild.mjs <entry> <outdir>
import { build } from "esbuild"
import { readFile, writeFile, rm } from "node:fs/promises"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"

// Built-in names (buffer, events, util, string_decoder) resolve to themselves, so go through the installed package directory.
const installed = resolve(dirname(fileURLToPath(import.meta.url)), "../node_modules")
const require_resolve = (name) => createRequire(resolve(installed, name, "package.json")).resolve(resolve(installed, name))
import { transformSolidSource } from "../../solid/scripts/solid-transform.ts"

const here = dirname(fileURLToPath(import.meta.url))
const [entry, outdir] = process.argv.slice(2)
if (!entry || !outdir) throw new Error("usage: bun browser/build-esbuild.mjs <entry> <outdir>")
const shim = resolve(here, "shims.ts")
const solidJs = resolve(here, "../../../node_modules/.bun/solid-js@1.9.16/node_modules/solid-js")

const wrapper = resolve(here, ".entry.ts")
// The Solid JSX transform adds static imports of @opentui/solid, so core is evaluated before any code in the page
// runs. The wrapper installs the wasm backend first and loads the page afterwards.
await writeFile(
  wrapper,
  [
    'import "./process-shim.ts"',
    'import { createWasmBackend } from "../../core/src/platform/ffi.wasm.ts"',
    // The page names this script with ?v=<hash> so the browser may keep it for good; the wasm next to it carries the same version.
    'globalThis.__OPENTUI_FFI_BACKEND__ = await createWasmBackend({ module: await (await fetch(new URL("opentui.wasm" + new URL(import.meta.url).search, import.meta.url))).arrayBuffer() })',
    `await import(${JSON.stringify(resolve(entry))})`,
    "",
  ].join("\n"),
)
try {
  const result = await build({
    entryPoints: [wrapper],
    outfile: resolve(outdir, "bundle.js"),
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    sourcemap: "linked",
    // The page is the biggest download: minified it is a third smaller, and gzip or brotli shrink it further. BOARD_MINIFY=0 keeps
    // readable code for debugging.
    minify: process.env.BOARD_MINIFY !== "0",
    supported: { "top-level-await": true },
    logLevel: "warning",
    define: { "process.env.NODE_ENV": '"production"' },
    // Resolve the "browser" and "import" conditions, never "node" or "bun": core's package.json maps node to its source too.
    conditions: ["browser", "import"],
    plugins: [
      {
        name: "opentui-browser",
        setup(b) {
          b.onResolve({ filter: /^(node:)?(url|module|fs|fs\/promises|worker_threads|console|os|crypto|child_process)$/ }, () => ({ path: shim }))
          b.onResolve({ filter: /^#opentui\/runtime-assets$/ }, () => ({ path: resolve(here, "runtime-assets.browser.ts") }))
          // Code outside this repo (the board) imports the published names; point them at this workspace's copies so
          // there is exactly one @opentui/core and one @opentui/solid in the page.
          b.onResolve({ filter: /^@opentui\/core$/ }, () => ({ path: resolve(here, "../../core/src/index.ts") }))
          b.onResolve({ filter: /^@opentui\/solid$/ }, () => ({ path: resolve(here, "../../solid/index.ts") }))
          b.onResolve({ filter: /^solid-js(\/store)?$/ }, (args) => ({
            path: resolve(solidJs, args.path === "solid-js" ? "dist/solid.js" : "store/dist/store.js"),
          }))
          // Browser polyfills for the node modules core uses.
          const polyfills = {
            stream: "stream-browserify",
            events: "events",
            util: "util",
            buffer: "buffer",
            string_decoder: "string_decoder",
            path: "path-browserify",
            "assert/strict": resolve(here, "shims.ts"),
          }
          b.onResolve({ filter: /^(node:)?(stream|events|util|buffer|string_decoder|path|assert\/strict)$/ }, (args) => {
            const name = polyfills[args.path.replace("node:", "")]
            return { path: name.startsWith("/") ? name : require_resolve(name) }
          })
          const patch = (name, filter, from, to) =>
            b.onLoad({ filter }, async (args) => {
              const code = await readFile(args.path, "utf8")
              if (!code.includes(from)) throw new Error(`${name}: expected text not found in ${args.path}`)
              return { contents: code.replace(from, to), loader: "ts" }
            })
          // bun-ffi-structs loads bun:ffi or node:ffi with a top-level await; the wasm backend is already installed.
          b.onLoad({ filter: /bun-ffi-structs[\/]dist[\/]index\.js$/ }, async (args) => {
            const code = await readFile(args.path, "utf8")
            const from = "var backend = await loadBackend();"
            if (!code.includes(from)) throw new Error("bun-ffi-structs: expected text not found")
            return {
              contents: code
                .replace(from, "var backend = globalThis.__OPENTUI_FFI_BACKEND__ ?? createUnsupportedBackend();")
                .replace(/var backend2? = await loadBackend2?\(\);/g, "var backend = globalThis.__OPENTUI_FFI_BACKEND__ ?? createUnsupportedBackend();"),
              loader: "js",
            }
          })
          // zig.ts resolves the native library path with a top-level await; the browser module answers synchronously.
          patch("zig.ts", /core[\/]src[\/]zig\.ts$/, "targetLibPath = await resolveNativeLibraryPath()", "targetLibPath = resolveNativeLibraryPath() as unknown as string")
          b.onLoad({ filter: /\.[cm]?[jt]sx$/ }, async (args) => ({
            contents: await transformSolidSource(await readFile(args.path, "utf8"), { filename: args.path, moduleName: "@opentui/solid" }),
            loader: "js",
          }))
        },
      },
    ],
  })
  for (const w of result.warnings) console.log("warning:", w.text)
  console.log(resolve(outdir, "bundle.js"))
} finally {
  await rm(wrapper, { force: true })
}
