# Vendored: OpenTUI wasm fork

`vendor/opentui` is a copy of the parts of a fork of [OpenTUI](https://github.com/anomalyco/opentui) that build the
web board (`web/bundle.js` and `web/opentui.wasm`). OpenTUI is MIT licensed; its `LICENSE` is in the folder, and
`packages/native/THIRD_PARTY_LICENSES` lists what the native code bundles.

## Why

The TUI uses the OpenTUI that ships with OpenCode. The web board runs the same board view in a browser, which needs
OpenTUI compiled to WebAssembly and a browser build of its core. Upstream has neither, so the fork adds them.

## What the fork adds

Base: OpenTUI `v0.9.9` (`c93d6f5`). Fork head: `4cffc5f` on the `wasm` branch, 23 commits on top, 54 files, mostly new:

| Package               | Change                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| `packages/native`     | A `wasm32-wasi` build (`zig build wasm`, `scripts/build-wasm.sh`) with stubs for audio, video, clipboard, and a patch that removes C++ exceptions from Yoga. |
| `packages/core`       | `src/platform/ffi.wasm.ts`, an FFI backend over the wasm module, and a hook in `ffi.ts` to install it.  |
| `packages/wasm-smoke` | New. The browser page of the board (`browser/page-board.tsx`), the esbuild config, ghostty-web glue, sign-in, input, and tests. |

Everything else is untouched upstream code. It is only here because `core`, `solid` and `keymap` depend on each other.

## What is copied

`packages/{core,solid,keymap,react,native,wasm-smoke}` as committed on `4cffc5f`, without `packages/solid/examples`
and without the other upstream packages (`examples`, `web`, `rust`, `three`, `ssh`, `qrcode`). Build outputs
(`packages/native/lib`, `zig-deps`, `node_modules`) are not committed.

Four edits make it build from this repository:

- `wasm-smoke/browser/{page-board.tsx,board-stub.ts}` import the board's sources by a relative path (they used `/root/...`).
- `wasm-smoke/browser/build-esbuild.mjs` imports `esbuild` as a dependency, and `wasm-smoke/package.json` lists it.
- `vendor/opentui/package.json` is a small workspace root for these packages (the fork's has the upstream scripts).
- `vendor/opentui/bun.lock` is the fork's lockfile, trimmed to these packages. It pins the exact dependency versions
  that the bundle was built with, so keep it.

## The font

The web page does not use the visitor's fonts. `web/fonts/` holds Commit Mono Regular and Bold (v5.3, latin subset, WOFF2,
SIL Open Font License 1.1, copyright of its authors; the licence text is `web/fonts/LICENSE-OFL.txt` and is served with
the font). It comes from the `@fontsource/commit-mono` package. It is the only one of the fonts compared that covers the
box-drawing, block and Braille characters the board draws (187 of 189 used; `►` and `◄` fall back to the system
monospace). The files are served by `src/web/serve-hook.ts`, declared in the page as "Board Mono", and loaded in
`page-board.tsx` before the terminal measures its cells. They are not part of the OpenTUI fork, so a rebuild of the
bundle does not touch them.

The grid sizes its cell to a whole number of device pixels (`pixel-grid.ts`). Rounding the width up leaves up to
30% extra space per character at display scales such as 1.2x, so the cell is made exactly as wide as a character of the
font instead (the nearest whole number of device pixels) and the font size scales to fill it. The height is still
rounded up. Because the cell can then be a fraction of a CSS pixel, the canvas reports the size it was given
(`keepCanvasSizeExact`) so ghostty-web does not see a mismatch and redraw every frame, and `fit.ts` tolerates rounding.

## Rebuild

```sh
bun run build:web            # opentui.wasm and bundle.js, from the vendored sources
bun run build:web -- --js    # only bundle.js, from the committed opentui.wasm
```

This needs no Nix and no toolchain installed beforehand: Bun, and for the wasm `sh`, `curl`, `tar`, `xz` and
`patch`, which a normal Linux or macOS machine has. The script downloads the Zig the vendored code is pinned to
(`vendor/opentui/.zig-version`, now 0.17.1) once into `~/.cache/the-board` (`BOARD_CACHE` changes that), checks its
SHA-256 (`scripts/zig.sh`), and uses it instead of any other `zig` on the PATH. The wasm is built with Zig alone:
the Yoga and Unicode sources it needs are in `packages/native/src/vendor/zig-deps.tar.gz`, so there is no other
download. A build takes about 3.5 minutes and 1 GB of memory.

The build is reproducible. Rebuilding both files from a copy of this repository in an empty environment (only `/usr/bin`,
Bun and no Nix) gives files byte-identical to the committed `web/opentui.wasm` and `web/bundle.js`. If you change the
vendored sources or `bun.lock`, rebuild and commit both files. `zig.sh` has checksums for Linux and macOS on x86_64
and aarch64. On another system, install that Zig version yourself and put it on the PATH. Windows needs WSL.

The Zig build prints a warning about FFmpeg for the native build. It does not apply to the wasm, which has no video.

## Updating from OpenTUI

Rebase the fork's changes (the table above) onto a newer OpenTUI release, copy the same packages over `vendor/opentui`,
redo the four edits, run `bun install` in `vendor/opentui`, and rebuild. When the Zig version changes, update `.zig-version` and the checksums in `scripts/zig.sh` (they are listed at
https://ziglang.org/download/index.json). Keep `@opentui/core` and `@opentui/solid` in the
vendored copy at the same version as the ones OpenCode runs the TUI with, or the web board and the TUI will draw differently.
