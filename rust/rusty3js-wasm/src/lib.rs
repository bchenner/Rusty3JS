//! Rusty3JS Core Rust/WebAssembly Acceleration Kernels.
//!
//! Pure zero-dependency `cdylib` targeting `wasm32-unknown-unknown` with a flat
//! C ABI over WASM linear memory so both Node.js and browsers can execute heavy
//! image QA, broadcast scope, audio DSP/FFT, and procedural geometry loops at
//! near-native speed with zero `wasm-bindgen` runtime overhead.

mod audio;
mod baking;
mod image_to_pbr;
mod metrics;
mod micropbr;
mod modeling;
mod music;
mod pathtrace;
mod physics;
mod probes;
mod procedural;
mod sdf;
mod smp;
mod tracker;
mod vfx;

use std::alloc::{alloc, dealloc, Layout};

pub use audio::*;
pub use baking::*;
pub use image_to_pbr::*;
pub use metrics::*;
pub use micropbr::*;
pub use modeling::*;
pub use music::*;
pub use pathtrace::*;
pub use physics::*;
pub use probes::*;
pub use procedural::*;
pub use sdf::*;
pub use tracker::*;
pub use vfx::*;

/// ABI version returned to JavaScript bridge for compatibility checks.
#[no_mangle]
pub extern "C" fn rusty3js_wasm_version() -> u32 {
    1000 // v0.10.0
}

/// Allocates `size` bytes aligned to 8 bytes in WASM linear memory.
#[no_mangle]
pub extern "C" fn wasm_alloc(size: usize) -> *mut u8 {
    if size == 0 {
        return std::ptr::null_mut();
    }
    let layout = match Layout::from_size_align(size, 8) {
        Ok(l) => l,
        Err(_) => return std::ptr::null_mut(),
    };
    unsafe { alloc(layout) }
}

/// Frees a buffer previously allocated via `wasm_alloc(size)`.
#[no_mangle]
pub extern "C" fn wasm_dealloc(ptr: *mut u8, size: usize) {
    if ptr.is_null() || size == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(size, 8) {
        unsafe { dealloc(ptr, layout) };
    }
}
