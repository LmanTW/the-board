#!/bin/sh
# Builds lib/wasm/opentui.wasm. Yoga is extracted from a tarball into the ignored zig-deps/ directory, so the
# exception-free patch is applied after extraction and before zig runs. It is idempotent.
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT_DIR"

sh scripts/prepare-zig-deps.sh

TARGET="zig-deps/yoga/yoga/algorithm/CalculateLayout.cpp"
if grep -q "__cpp_exceptions" "$TARGET"; then
  echo "yoga: patch already applied"
else
  patch -p0 "$TARGET" < patches/yoga-no-exceptions.patch
  echo "yoga: patch applied"
fi

zig build wasm -Doptimize=ReleaseSmall "$@"
ls -la lib/wasm/opentui.wasm
