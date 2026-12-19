# Rusty3JS — Engine Architecture & Build Roadmap

**Base:** Three.js `r188dev` (`2d050a4b7`)  
**Goal:** UE5-class cinematic visual quality, studio animation ergonomics, and fast set building at Three.js speeds — tailored specifically for **deterministic offline animation video rendering** (not real-time games).

---

## Measured Capture Baseline (Intel Core i5-12450H / Intel UHD)

Before touching rendering features, we profiled real Three.js video pipelines (`720×1280` and `1080×1920` @ 30 fps) and discovered that **78–84% of render time was spent outside Three.js** (JPEG encoding, base64 over CDP, and `libx264`).

Replacing that path with in-page **WebCodecs hardware H.264** (`new VideoFrame(canvas)` synchronously after `render()`, `latencyMode: 'quality'`, `TCP_NODELAY` binary disk ingest, lossless `ffmpeg -c:v copy` with `h264_metadata` VUI tags) produced:

| Workload | Baseline (JPEG+CDP+x264) | WebCodecs HW + `-c:v copy` | Speedup | 120-Frame RGB24 Fidelity |
|---|---|---|---|---|
| WebGL `1080×1920` | 7.4 fps steady (5.6 fps total) | **41.4 fps steady (28.0 fps total)** | **5.6× / 5.0×** | 41.82 dB PSNR · 0.979 SSIM |
| WebGPU `1080×1920` | 3.5 fps steady (2.3 fps total) | **10.3 fps steady (6.8 fps total)** | **3.0× / 3.0×** | 41.63 dB PSNR · 0.968 SSIM |
| WebGL `720×1280` (1 page) | 68.1 fps steady | **101.1 fps steady** | **1.5×** | 42.88 dB PSNR · 0.989 SSIM |

Raw RGBA over HTTP was also benchmarked and ruled out (`1.5 fps`, 442 MB IPC/TCP/pipe bottleneck).

---

## Core Architecture: Deterministic Frame Pipeline

Every Rusty3JS subsystem evaluates as a pure function of `(frameIndex, subSampleIndex)`:

1. **Set Building Layer (`examples/jsm/scene/`)** — Non-destructive `SceneLayer` overrides, seeded Poisson-disk `ProceduralScatter`, socket-snapping `KitPlacement`, and upgraded `editor/` layout tools.
2. **Animation Layer (`examples/jsm/animation/`)** — Pure-time `Sequencer.evaluate(t)`, camera cuts with temporal reset signals, `BezierInterpolant` tracks, `BoneMask` additive layers, stepped "on 2s/3s" timing, analytical 2-bone & FABRIK `IKRig`, studio `Constraints`, and pre-rolled deterministic `SpringChain`.
3. **Visual Look Layer (`examples/jsm/offline/`, `examples/jsm/cine/`, `examples/jsm/lighting/`, `examples/jsm/tsl/`)** — `OfflineAccumulator` (MRQ temporal + spatial + aperture DoF + light jitter), `CineCamera` + `CameraRig` + `CinePostNode`, `CinematicGI` (`VXGINode` + `SSGINode` + stochastic `SSRNode` + `GTAONode` + SVGF `DenoiseNode`), PCSS + `AreaLightShadowRig`, per-object light/shadow channel linking, Jimenez `SeparableSSSNode`, Stylized NPR TSL pack, and MRT AOV / EXR export.
4. **Capture Layer (`examples/jsm/offline/`)** — `WebCodecsRecorder` + `CaptureServer` + `HeadlessRunner` CLI.

---

## Execution Milestones

### Phase 0 — Repo Packaging & Toolchain
- Public GitHub repo `bchenner/Rusty3JS` forked cleanly from `mrdoob/three.js` (`dev` mirrors `upstream/dev`; `main` is Rusty3JS).
- MIT license preserved; `package.json` exported as `rusty3js` with drop-in Three.js compatibility plus `./offline`, `./cine`, `./stylized` subpaths.

### Phase 1 — `rusty3js/offline`: Capture Engine & MRQ `OfflineAccumulator`
- `WebCodecsRecorder.js` (browser WebGPU/WebGL synchronous GPU capture + backpressure-before-render + colorSpace telemetry).
- `CaptureServer.js` (Node `TCP_NODELAY` ordered binary `.h264` ingest + lossless `ffmpeg -c:v copy` remux with exact VUI fps/color-range + concat-safe timescale `15360`).
- `OfflineAccumulator.js` (`N_temporal × N_spatial` linear HDR accumulation, Halton/R2 sub-pixel jitter + Blackman-Harris filter, physical shutter curve motion blur, physical circular/bladed/anamorphic aperture DoF, light-area jitter hooks, warm-up runner).
- `HeadlessRunner.js` + CLI `bin/rusty3js-render.mjs`.

### Phase 2 — `rusty3js/cine`: Optics, Exposure, Look Stack & Studio Lighting
- `CineCamera.js` (sensor gates, focal length, focus breathing, physical EV100/ISO/f-stop/shutter exposure, aperture radius).
- `CameraRig.js` (spline rail, crane arm, damped look-at, rack-focus tracking, pure-time handheld shake, 9:16/16:9 rule-of-thirds & safe-frame guides).
- `CinePostNode.js` (TSL ASC CDL grading, split-tone, red film halation, luminance-weighted frame-seeded film grain, lens vignette, subtle distortion/CA).
- `StudioLightRig.js`, `AreaLightShadowRig.js` (jittered softbox shadows for `RectAreaLight`), `LightBlocker.js`.

### Phase 3 — WebGPU Hybrid GI, Contact-Hardening Shadows, Light Linking & AOVs
- `CinematicGI.js` (offline-tuned orchestrator for `VXGINode` + `SSGINode` + stochastic `SSRNode` + `GTAONode` + `SSSNode` + SVGF `DenoiseNode` with cut flushes).
- `PCSSShadowNode.js` (blocker-search contact-hardening soft shadows in TSL).
- `LightLinking.js` (32-bit `lightChannels` / `shadowChannels` per-object bitmasks without material cloning).
- `AOVPipeline.js` (MRT Beauty / Diffuse / Specular / Normal / Depth / Velocity / MurmurHash3 ObjectID + EXR export).

### Phase 4 — Deterministic Animation, IK & Secondary Motion
- `Sequencer.js` & `BoneMask.js` (pure-time evaluation, camera cuts, weighted Bezier property tracks, additive layers, per-character stepped "on 2s/3s" timing).
- `IKRig.js` (analytical 2-bone IK with pole vectors + FABRIK multi-joint solver).
- `Constraints.js` (`AimConstraint`, `ParentConstraint`, `FootLockConstraint`).
- `SpringChain.js` (deterministic fixed-substep secondary motion with pre-roll).

### Phase 5 — Skin SSS & Stylized / NPR TSL Shader Pack
- `SeparableSSSNode.js` (Jimenez 2-pass separable screen-space subsurface scattering on diffuse irradiance).
- `examples/jsm/tsl/stylized/`: `StylizedToonNode.js`, `HalftoneHatchNode.js`, `InkOutlineNode.js`, `CurvatureMask.js`.

### Phase 6 — Set Building Toolkit & Editor Upgrades
- `SceneLayer.js` (USD-style non-destructive JSON layering & shot overrides).
- `ProceduralScatter.js` (seeded Mulberry32 + Bridson Poisson-disk spacing, raycast ground snap, normal align, slope/noise masks, collision rejection, frustum dressing).
- `KitPlacement.js` (named sockets, snapping, proxy ↔ hero swapping).
- `GreyboxSetAdapter.js` + `editor/` cinema aspect-ratio frame guides & set JSON import/export.

### Phase 7 — Real-World Integration & Cinematic Showcase Reel
- Integrate `rusty3js/offline` into an `explainer-studio` worktree branch and verify end-to-end speedup & concat compatibility.
- Build and render `examples/rusty3js_showcase.html` side-by-side Vanilla Three.js vs Rusty3JS comparison stills and MP4 clips.

### Phase 8 — Verification Gate & Final Push
- ESLint (`lint-core`, `lint-addons`), full Rusty3JS unit test suite, `npm run build && npm run test-treeshake` (reverting generated `build/`), and final verified push to `bchenner/Rusty3JS`.

---

## Known Structural Ceilings (Transparent Scope)
Even offline on an Intel UHD iGPU (48 EUs, no RT cores):
1. **Path tracing (`three-gpu-pathtracer` WebGPU):** Kept strictly optional for static plates/bakes; not primary for animated videos due to shared-RAM BVH bandwidth, skinned BVH rebuilds, and TSL/NPR incompatibility.
2. **Strand-level Groom hair & multi-layer self-colliding cloth:** Author hero sims/hair in Blender and import meshes/hair-cards/morphs/VAT caches (which converge cleanly under 16–32× offline SSAA).
3. **Full visual DCC authoring:** Rusty3JS stays code/JSON-manifest-first with Blender glTF/USD interop rather than rebuilding Unreal Editor in the browser.
