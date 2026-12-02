//! Browser build: no system clipboard service. The page owns the clipboard through the host layer.
const std = @import("std");
const handles = @import("../context-handles.zig");

pub const ShutdownStatus = enum { ready, pending };

pub const Operation = struct {
    pub fn isReadyToDestroy(_: *Operation) bool {
        return true;
    }

    pub fn destroyStorage(_: *Operation) void {}
};

pub const Service = struct {
    pub fn beginShutdown(_: *Service) void {}

    pub fn pollShutdown(_: *Service) ShutdownStatus {
        return .ready;
    }

    pub fn deinit(_: *Service) void {}
};

pub fn createService(
    _: std.mem.Allocator,
    _: *handles.Table,
    _: u32,
    _: u32,
    _: ?[*]const u8,
    _: u32,
) !handles.Handle {
    return error.UnsupportedResource;
}
