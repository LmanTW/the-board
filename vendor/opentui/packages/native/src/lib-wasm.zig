pub const io = @import("runtime.zig").io();
pub const std_options = @import("runtime-abi.zig").std_options;

comptime {
    @import("context-abi.zig").export_symbols();
    _ = @import("native-span-feed-abi.zig");
    _ = @import("runtime-abi.zig");
    _ = @import("yoga.zig");
}

const CAllocator = struct {
    extern "c" fn malloc(size: usize) ?*anyopaque;
    extern "c" fn free(pointer: ?*anyopaque) void;
};

/// Host memory for the JS binding: it writes records and strings here, then passes the address to ot_*.
export fn wasm_alloc(len: u32) u32 {
    const pointer = CAllocator.malloc(@max(len, 1)) orelse return 0;
    return @intCast(@intFromPtr(pointer));
}

export fn wasm_free(address: u32) void {
    if (address != 0) CAllocator.free(@ptrFromInt(address));
}
