//! Browser build: no video decoder. A video node can exist but never opens a player.
const std = @import("std");
const image = @import("../image.zig");

pub const Info = extern struct {
    duration_us: i64 = 0,
    width: u32 = 0,
    height: u32 = 0,
    fps_num: u32 = 0,
    fps_den: u32 = 1,
    has_audio: u32 = 0,
    audio_sample_rate: u32 = 0,
    audio_channels: u32 = 0,
};

pub const PlayerState = struct {
    current_time_us: i64 = 0,
    frame_pts_us: i64 = 0,
    playing: bool = false,
    ended: bool = false,
    buffering: bool = false,
    audio: bool = false,
    has_frame: bool = false,
    failed: bool = true,
    quality_tier: u32 = 0,
};

pub const Quality = struct {
    pub fn scale(_: Quality) f64 {
        return 1;
    }
};

pub const Video = struct {
    info: Info = .{},
    published: u64 = 0,

    pub fn observeOutput(_: *Video, _: u64, _: u32) void {}
};

pub const Player = struct {
    video: *Video,
    quality: Quality = .{},
    cost_frame: ?u64 = null,

    pub fn open(_: std.mem.Allocator, _: []const u8, _: bool, error_out: []u8) !*Player {
        const message = "video is not available in the browser build";
        const len = @min(message.len, error_out.len);
        @memcpy(error_out[0..len], message[0..len]);
        return error.OpenFailed;
    }

    pub fn deinit(_: *Player) void {}

    pub fn snapshot(_: *Player) PlayerState {
        return .{};
    }

    pub fn observeFrameCost(_: *Player, _: u64, _: u32) void {}

    pub fn frame(_: *Player, _: u32, _: u32, _: bool, _: ?image.Region) ?*image.Image {
        return null;
    }

    pub fn lastError(_: *const Player) []const u8 {
        return "";
    }
};
