#!/bin/sh
# Builds the web board into ./web: bundle.js (the board view on OpenTUI's wasm build, drawn by ghostty-web) and
# opentui.wasm. The plugin serves both under /api/board on the OpenCode server's own port (src/web/serve-hook.ts).
#
# The OpenTUI sources are vendored in vendor/opentui (see VENDORED.md), so nothing outside this repository is needed
# except what is downloaded for you:
#
#   sh scripts/build-web.sh          build opentui.wasm (Zig, downloaded once and checked) and bundle.js
#   sh scripts/build-web.sh --js     only bundle.js, from the committed opentui.wasm (needs just Bun)
#
# Needs: sh, Bun, and for the wasm: curl, tar, xz, patch (see scripts/zig.sh). Nix is not needed.
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
vendor="$here/vendor/opentui"
native="$vendor/packages/native"
smoke="$vendor/packages/wasm-smoke"
out="$here/web"
built="$native/lib/wasm/opentui.wasm"

command -v bun >/dev/null || { echo "Bun is needed: https://bun.sh" >&2; exit 1; }
[ -d "$vendor/node_modules" ] || (cd "$vendor" && bun install --frozen-lockfile)
mkdir -p "$out" "$(dirname "$built")"

if [ "${1:-}" = "--js" ]; then
  # The bundler's preload reads the wasm from where zig writes it.
  cp "$out/opentui.wasm" "$built"
else
  for tool in curl tar xz patch; do
    command -v "$tool" >/dev/null || { echo "$tool is needed to build opentui.wasm (or use --js)" >&2; exit 1; }
  done
  zig=$(sh "$here/scripts/zig.sh")
  (cd "$native" && PATH="$(dirname "$zig"):$PATH" sh scripts/build-wasm.sh)
  cp "$built" "$out/opentui.wasm"
fi

(cd "$smoke" && bun browser/build-esbuild.mjs browser/page-board.tsx "$out")
ls -l "$out"
