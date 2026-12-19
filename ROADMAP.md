# Rusty3JS — Engine Architecture & Completed Roadmap

**Base:** Three.js `r188dev` (`2d050a4b7`)  
**Goal:** UE5-class cinematic visual quality, studio animation ergonomics, and fast set building at Three.js speeds — tailored specifically for **deterministic offline animation video rendering** (not real-time games).

---

## Measured Capture & GPU Performance Baseline (i5-12450H · Intel UHD)

Before touching rendering features, profiling real Three.js video pipelines (`720×1280` and `1080×1920` @ 30 fps) proved that **78–84% of render time was spent outside Three.js** (JPEG encoding, base64 over CDP, and `libx264`).

Replacing that path with in-page **WebCodecs hardware H.264** (`new VideoFrame(canvas)` synchronously after `render()`, `latencyMode: 'quality'`, `TCP_NODELAY` binary disk ingest, lossless `ffmpeg -c:v copy` with calibrated `h264_metadata` VUI tags and timescale `15360`) delivered:

| Workload | Baseline (`JPEG + CDP + x264`) | Rusty3JS WebCodecs HW + `-c:v copy` | Result | Fidelity |
|---|---|---|---|---|
| `explainer-studio` WebGL `1080×1920` | 7.4 fps steady | **47.1 fps steady** (`2.5 s` / 120f) | **6.4× faster** | 41.82 dB PSNR · 0.979 SSIM |
| `explainer-studio` WebGPU `1080×1920` | 3.5 fps steady | **10.3 fps steady** | **3.0× faster** | 42.80 dB PSNR · 0.974 SSIM |
| `greybox-three` WebGL `720×1280` (720f) | 11.9 s wall (5 pages) | **102.1 fps steady · 10.9 s wall (1 page)** | **5× less RAM + lossless master/layout** | 42.77 dB PSNR · 0.995 SSIM |
| `rusty3js_benchmark_suite` WebGPU `1280×720` | — | **87.0 fps steady** (`11.5 ms/f`) | 90f in 3.03 s wall | `yuv420p`, `tv`, `bt709`, `30/1` |
| `rusty3js_benchmark_suite` WebGPU `1080×1920` | — | **53.5 fps steady** (`18.7 ms/f`) | 90f in 3.90 s wall | `yuv420p`, `tv`, `bt709`, `30/1` |

Raw RGBA over HTTP was also benchmarked and ruled out (`1.5 fps`, 442 MB IPC/TCP/pipe bottleneck).

---

## Core Architecture: Deterministic Frame Pipeline

Every Rusty3JS subsystem evaluates as a pure function of `(frameIndex, subSampleIndex)`:

1. **Set Building & Procedural Materials (`examples/jsm/scene/`, `examples/jsm/cine/MaterialLibrary.js`, `editor/`)** — Non-destructive `SceneLayer` / `SceneLayerStack` overrides, seeded Poisson-disk `ProceduralScatter`, socket-snapping `KitPlacement` & `ProxyHeroManager`, `GreyboxSetAdapter`, 14 zero-asset procedural TSL PBR studio materials, and upgraded `editor/` cinema viewfinder & JSON I/O.
2. **Animation & Character Life (`examples/jsm/animation/`)** — Pure-time `Sequencer.evaluate(t)`, camera cuts with temporal reset signals, `BezierInterpolant` tracks, `BoneMask` additive layers, stepped "on 2s/3s" timing, analytical 2-bone & FABRIK `IKRig`, `Aim`/`Parent`/`FootLock` constraints, 240 Hz pre-rolled deterministic `SpringChain`, 15-viseme `LipSyncTrack`, `AutoBlink`, `IdleBreathing`, volume-preserving `SquashStretchModifier`, and seeded `CrowdInstancer`.
3. **Visual Look, GI & Volumetrics (`examples/jsm/offline/`, `examples/jsm/cine/`, `examples/jsm/lighting/`, `examples/jsm/tsl/`)** — `OfflineAccumulator` / `OfflineAccumulatorWebGPU` (MRQ temporal + spatial + bladed aperture DoF + light jitter), `CineCamera` + `CameraRig` + `LOOK_PRESETS`, `CinePostNode` + `AnamorphicFlareNode` + `VolumetricFogNode`, `CinematicGI` (MRT `GTAO` + `SSGI` + PBR Fresnel `SSR` + `SVGF` + `VXGI`), `PCSSShadowNode`, `AreaLightShadowRig`, `LightBlocker`, 32-bit `LightLinkingManager`, Jimenez `SeparableSSSNode`, Stylized NPR TSL pack, and MRT `AOVPipeline` + `EXRSequenceWriter`.
4. **Capture & Manifest Pipeline (`examples/jsm/offline/`, `bin/rusty3js-render.mjs`)** — `WebCodecsRecorder` + `CaptureServer` + `ShotManifest` + `HeadlessRunner` (`video`, `stills`, `manifest`).

---

## Completed Milestones

- [x] **Phase 0 — Repo Packaging & Toolchain:** Public `bchenner/Rusty3JS` fork on `main` (clean `dev` mirroring `upstream/dev`), MIT attribution preserved, subpath exports (`./offline`, `./offline/webgpu`, `./cine`, `./cine/webgpu`, `./animation`, `./scene`, `./stylized`), ESLint configured.
- [x] **Phase 1 — `rusty3js/offline` Capture Engine & MRQ Accumulator:** `Sampling.js`, `OfflineAccumulator.js`, `OfflineAccumulatorWebGPU.js`, `WebCodecsRecorder.js`, `CaptureServer.js`, `HeadlessRunner.js`, `ShotManifest.js`, `EXRSequenceWriter.js`, `bin/rusty3js-render.mjs` (`video` / `stills` / `manifest`).
- [x] **Phase 2 — `rusty3js/cine` Optics, Look Stack, Studio Lighting & Procedural Materials:** `CineCamera.js`, `CameraRig.js`, `StudioLightRig.js`, `AreaLightShadowRig.js`, `LightBlocker.js`, `CinePostNode.js`, `AnamorphicFlareNode.js`, `VolumetricFogNode.js`, `LookPresets.js`, `ProceduralPBRNodes.js`, `MaterialLibrary.js` (14 TSL PBR presets).
- [x] **Phase 3 — WebGPU Hybrid GI, Contact-Hardening Shadows, Light Linking & AOVs:** `CinematicGI.js` (with Lagarde roughness-aware Schlick Fresnel SSR & zero-NaN SVGF compositing), `PCSSShadowNode.js` (slope-bias blocker search), `LightLinking.js`, `AOVPipeline.js`.
- [x] **Phase 4 — Deterministic Animation, IK, Secondary Motion & Narrative Life:** `Sequencer.js`, `BoneMask.js`, `IKRig.js`, `Constraints.js`, `SpringChain.js`, `LipSync.js`, `SquashStretch.js`, `CrowdInstancer.js`.
- [x] **Phase 5 — Skin SSS & Stylized / NPR TSL Pack:** `SeparableSSSNode.js`, `StylizedToonNode.js`, `HalftoneHatchNode.js`, `InkOutlineNode.js`, `CurvatureMask.js`.
- [x] **Phase 6 — Set Building Toolkit & Editor Upgrades:** `SceneLayer.js`, `ProceduralScatter.js`, `KitPlacement.js`, `GreyboxSetAdapter.js`, `editor/js/Viewport.FrameGuides.js` + Greybox/SceneLayer JSON import/export in `editor/`.
- [x] **Phase 7 — Real-World Integrations, Showcase & Benchmark Suite:**
  - `explainer-studio` WebCodecs HW capture worktree branch (`feat/rusty3js-webcodecs-capture`) verified on WebGL & WebGPU (`47.1 fps`, `42.80 dB` PSNR).
  - `greybox-three` WebCodecs HW capture worktree branch (`feat/greybox-webcodecs-capture`) verified across all 5 shots (`102.1 fps`, `10.9 s` wall, lossless `master.mp4` + `layout/G1.mp4`, `42.77 dB` PSNR / `0.995` SSIM).
  - 4-shot flagship showcase (`examples/rusty3js_showcase.html` + `examples/rusty3js_showcase_manifest.json`) & reproducible benchmark suite (`examples/rusty3js_benchmark_suite.mjs`).
- [x] **Phase 8 — Quality Gate:** 124+ Node unit & WGSL shader compile tests passing, 0 ESLint errors across core/addons/editor/CLI/tests, clean Rollup build & tree-shake verification.

---

## Known Structural Ceilings (Transparent Scope)
Even offline on an Intel UHD iGPU (48 EUs, no RT cores):
1. **Path tracing (`three-gpu-pathtracer` WebGPU):** Kept strictly optional for static plates/bakes; not primary for animated videos due to shared-RAM BVH bandwidth, skinned BVH rebuilds, and TSL/NPR incompatibility.
2. **Strand-level Groom hair & multi-layer self-colliding cloth:** Author hero sims/hair in Blender and import meshes/hair-cards/morphs/VAT caches (which converge cleanly under 16–32× offline SSAA).
3. **Full visual DCC authoring:** Rusty3JS stays code/JSON-manifest-first with Blender glTF/USD interop rather than rebuilding Unreal Editor in the browser.
