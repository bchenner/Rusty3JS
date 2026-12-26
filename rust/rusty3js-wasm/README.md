# Rusty3JS kernels

The heavy CPU loops of Rusty3JS, written in [Schrimp](https://github.com/bchenner/schrimp) and compiled to one WebAssembly file, `examples/jsm/wasm/rusty3js_core.wasm`.

| Path | Content |
|---|---|
| `smp/*.smp` | The kernels. Edit these. |
| `src/smp/*.rs` | Rust generated from them by `smp/embed.mjs`. Checked in, never edited. |
| `src/lib.rs` | Memory for the arrays that JavaScript passes, and the version number. |
| `examples/jsm/wasm/RustyWasmCore.js` | One JavaScript wrapper for each kernel. |

## Build

```sh
npm run build-wasm                                   # only needs cargo and the wasm32-unknown-unknown target
node rust/rusty3js-wasm/smp/embed.mjs path/to/smp    # after editing a .smp file, before build-wasm
```

`embed.mjs` needs a Schrimp compiler with vectors and `--target=rust-module` ([schrimp#21](https://github.com/bchenner/schrimp/pull/21) or later).

## Add a kernel

1. Write the JavaScript version first, or keep the one that exists: it is what runs when the module is not loaded.
2. Write the kernel in `smp/<name>.smp` as a `pub fn`, and build.
3. Add the function to `KERNEL_NAMES` in `RustyWasmCore.js` and write a wrapper. The wrapper returns `null` when the module is not loaded or the input is not what the kernel expects, and the caller then uses JavaScript.
4. Declare the wrapper in `types/rusty3js/wasm.d.ts`.
5. Test that both versions give the same result, also for empty, broken and very large input.
6. Add a task to `examples/rusty3js_kernel_benchmark.mjs`.

A kernel stays only if the public function gets faster with it, copies in and out of the module included. The JavaScript version is often the better place to start: several of the largest gains came from a better method, which both versions now use.

## Measure

```sh
node --import ./test/rusty3js/loader.mjs examples/rusty3js_kernel_benchmark.mjs
```
