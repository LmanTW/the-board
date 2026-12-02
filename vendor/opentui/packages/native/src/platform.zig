//! Picks the platform-bound modules. The browser (wasm32) build has no audio device, video decoder or
//! system clipboard, so it uses the stubs in wasm/. Every other target keeps the real implementations.
const builtin = @import("builtin");

pub const is_wasm = builtin.cpu.arch.isWasm();

pub const audio = if (is_wasm) @import("wasm/audio.zig") else @import("audio.zig");
pub const video = if (is_wasm) @import("wasm/video.zig") else @import("video.zig");
pub const clipboard = if (is_wasm) @import("wasm/clipboard.zig") else @import("clipboard/host.zig");
