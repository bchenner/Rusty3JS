//! Rusty3JS WebAssembly kernels.
//!
//! The kernels are written in Schrimp, in `smp/`. `smp/embed.mjs` turns them into the modules of `src/smp/`, whose functions
//! JavaScript calls through a flat C ABI over WASM linear memory, in Node.js and in browsers, without `wasm-bindgen`.
//! What is left here is the memory that JavaScript fills for them.

mod smp;

use std::alloc::{alloc, dealloc, Layout};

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
