#!/bin/sh
# Prints the path of a Zig binary of the version the vendored OpenTUI needs (vendor/opentui/.zig-version).
# A `zig` on PATH of that exact version is used; otherwise the official release is downloaded once into
# $BOARD_CACHE (default ~/.cache/the-board), its SHA-256 is checked, and it is unpacked there.
# Needs only sh, curl, tar, xz and sha256sum (or shasum).
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
version=$(cat "$here/vendor/opentui/.zig-version")
cache=${BOARD_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/the-board}

if command -v zig >/dev/null 2>&1 && [ "$(zig version)" = "$version" ]; then
  command -v zig
  exit 0
fi

os=$(uname -s | tr '[:upper:]' '[:lower:]')
arch=$(uname -m)
case "$os" in darwin) os=macos ;; linux) ;; *) echo "no pinned Zig for $os: install Zig $version and put it on PATH" >&2; exit 1 ;; esac
case "$arch" in arm64) arch=aarch64 ;; amd64) arch=x86_64 ;; esac

# SHA-256 of the 0.17.1 archives, from https://ziglang.org/download/index.json
case "$version/$arch-$os" in
  0.17.1/x86_64-linux) sum=3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a ;;
  0.17.1/aarch64-linux) sum=a1546d5646eb184437918d6635ca6b762a0e889eac09cef720ee7a1ed3fe7795 ;;
  0.17.1/x86_64-macos) sum=9af07b20319fbd0c92ee46ad23e81d6a782b1aaea2cfb8dcbff35f1d2c7ddbb7 ;;
  0.17.1/aarch64-macos) sum=75f1bc7a1e9852f17ec9a0c1895f767c4ec56d46bc8a834920eece1d0359dd8d ;;
  *) echo "no pinned Zig $version for $arch-$os: install it and put it on PATH" >&2; exit 1 ;;
esac

name="zig-$arch-$os-$version"
dir="$cache/$name"
if [ ! -x "$dir/zig" ]; then
  mkdir -p "$cache"
  archive="$cache/$name.tar.xz"
  echo "downloading Zig $version ($arch-$os) ..." >&2
  curl -fsSL "https://ziglang.org/download/$version/$name.tar.xz" -o "$archive.part"
  if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$archive.part" | cut -d' ' -f1); else got=$(shasum -a 256 "$archive.part" | cut -d' ' -f1); fi
  [ "$got" = "$sum" ] || { rm -f "$archive.part"; echo "checksum mismatch for $name.tar.xz (got $got)" >&2; exit 1; }
  mv "$archive.part" "$archive"
  rm -rf "$dir.part" && mkdir -p "$dir.part"
  tar -xJf "$archive" -C "$dir.part" --strip-components 1
  mv "$dir.part" "$dir"
  rm -f "$archive"
fi
echo "$dir/zig"
