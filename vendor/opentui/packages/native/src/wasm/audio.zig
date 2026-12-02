//! Browser build: no audio device or mixer. The Context API keeps its shape and reports the engine unavailable.
const std = @import("std");

pub const Status = struct {
    pub const ok: i32 = 0;
    pub const err_invalid: i32 = -1;
    pub const err_no_space: i32 = -2;
    pub const err_decode: i32 = -3;
    pub const err_not_found: i32 = -4;
    pub const err_device: i32 = -5;
};

pub const CreateOptions = extern struct {
    reserved: u32 = 0,
};

pub const Engine = struct {};

pub fn create(_: std.mem.Allocator, _: ?*const CreateOptions) ?*Engine {
    return null;
}

pub fn destroy(_: *Engine) void {}
