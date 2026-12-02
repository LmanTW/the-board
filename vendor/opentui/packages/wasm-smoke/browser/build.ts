// Bundles a browser entry that uses @opentui/core, with node:* modules routed to inert shims.
// Usage: bun browser/build.ts <entry> <outdir>
import { resolve } from "node:path"
import { readFile } from "node:fs/promises"
import { transformSolidSource } from "../../solid/scripts/solid-transform.ts"
import { createSolidTransformPlugin } from "../../solid/scripts/solid-plugin.ts"

const shim = resolve(import.meta.dir, "shims.ts")
// path, util, stream, events, buffer and string_decoder are left to Bun's browser polyfills.

const [entry, outdir] = process.argv.slice(2)
if (!entry || !outdir) throw new Error("usage: bun browser/build.ts <entry> <outdir>")

// ESM hoists static imports, so core would evaluate (and read `process`) before a shim imported in the page.
// A wrapper that imports the shim and then loads the page dynamically fixes the order.
const wrapperPath = resolve(import.meta.dir, `.entry-${Date.now()}.ts`)
await Bun.write(wrapperPath, `import "./process-shim.ts"\nawait import(${JSON.stringify(resolve(entry))})\n`)

const result = await Bun.build({
  entrypoints: [wrapperPath],
  naming: "bundle.[ext]",
  outdir: resolve(outdir),
  target: "browser",
  format: "esm",
  sourcemap: "linked",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    // Compiles Solid JSX (the same transform the TUI uses), with OpenTUI as the JSX runtime.
    createSolidTransformPlugin(),
    {
      name: "node-shims",
      setup(build) {
        // JSX goes through the OpenTUI Solid compiler (generate: "universal"), as it does under Bun at runtime.
        build.onLoad({ filter: /\.[cm]?[jt]sx$/ }, async (args) => {
          const code = await readFile(args.path, "utf8")
          return { contents: await transformSolidSource(code, { filename: args.path, moduleName: "@opentui/solid" }), loader: "js" }
        })
        // Solid's server build is picked by the "worker"/"node" conditions; the browser build is the reactive one.
        build.onResolve({ filter: /^solid-js(\/store)?$/ }, (args) => ({
          path: resolve(import.meta.dir, "../../../node_modules/.bun/solid-js@1.9.16/node_modules/solid-js", args.path === "solid-js" ? "dist/solid.js" : "store/dist/store.js"),
        }))
        // Unprefixed built-ins (core writes both "os" and "node:os") get the same treatment.
        build.onResolve({ filter: /^(node:)?(url|module|fs|fs\/promises|worker_threads|console|os|crypto|child_process)$/ }, () => ({
          path: shim,
        }))
        build.onResolve({ filter: /^#opentui\/runtime-assets$/ }, () => ({
          path: resolve(import.meta.dir, "runtime-assets.browser.ts"),
        }))
      },
    },
  ],
})

await Bun.file(wrapperPath).delete()
for (const log of result.logs) console.log(log.level, log.message, log.position ? `${log.position.file}:${log.position.line}` : "")
if (!result.success) process.exit(1)
for (const output of result.outputs) console.log(output.path, `${Math.round(output.size / 1024)} KB`)
