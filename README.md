# Rusty3JS

**Offline cinematic 3D animation and video rendering engine built on Three.js (WebGPU & WebGL).**

> Forked from [mrdoob/three.js](https://github.com/mrdoob/three.js) (`r188dev`, commit `2d050a4b7`) under the MIT License. All upstream Three.js imports and APIs remain 100% drop-in compatible.

---

## Why Rusty3JS?

Three.js is engineered for real-time 60 fps browser games. **Rusty3JS** preserves Three.js's speed, portability, and WebGPU/TSL ecosystem while adding UE5 Movie Render Queue–style visual fidelity, deterministic studio animation tooling, procedural PBR set dressing, and hardware-accelerated video capture tailored specifically for **offline animated films and video pipelines**.

### Six Production Pillars

| Subsystem | Import Subpath | Key Capabilities |
|---|---|---|
| **Offline Capture & MRQ** | `rusty3js/offline`<br>`rusty3js/offline/webgpu` | GPU-direct WebCodecs HW H.264/HEVC capture (`WebCodecsRecorder`), `TCP_NODELAY` binary ingest + lossless `ffmpeg -c:v copy` remux (`CaptureServer`), `N_temporal × N_spatial` linear-HDR accumulation (`OfflineAccumulator`, `OfflineAccumulatorWebGPU`) with curved shutter motion blur & bladed aperture DoF, declarative `ShotManifest`, `EXRSequenceWriter`, and zero-dependency CDP CLI (`rusty3js-render`). |
| **Cinema Optics, GI & Materials** | `rusty3js/cine`<br>`rusty3js/cine/webgpu` | `CineCamera` (6 physical sensor gates, focus breathing, Frostbite EV100), `CameraRig` (spline rail, crane, rack focus, deterministic handheld), `StudioLightRig`, `AreaLightShadowRig`, `LightBlocker`, `CinematicGI` (MRT `GTAO` + `SSGI` + Fresnel `SSR` + `SVGF` + `VXGI`), `PCSSShadowNode`, `LightLinkingManager` (32-bit light/shadow channels), `AOVPipeline` (Cryptomatte MurmurHash3 + OpenEXR), `CinePostNode`, `AnamorphicFlareNode`, `VolumetricFogNode`, 6 calibrated `LOOK_PRESETS`, and 14 zero-asset procedural TSL PBR `STUDIO_MATERIAL_PRESETS`. |
| **Deterministic Animation & Rigging** | `rusty3js/animation` | Pure-time `Sequencer` (camera cuts with temporal reset callbacks, weighted `BezierInterpolant` tracks, `BoneMask` additive layers, per-character stepped "on 2s/3s" timing), analytical 2-Bone & FABRIK `IKRig`, `Aim`/`Parent`/`FootLock` constraints, 240 Hz fixed-substep pre-rolled `SpringChain`, 15-viseme `LipSyncTrack`, `AutoBlink`, `IdleBreathing`, volume-preserving `SquashStretchModifier`, and seeded `CrowdInstancer`. |
| **Skin SSS & Stylized NPR** | `rusty3js/stylized` | Jimenez 2-pass `SeparableSSSNode` (`SKIN`, `MARBLE`, `WAX`, `JADE`, `FOLIAGE`), `StylizedToonNodeMaterial`, screen-space `halftoneShadow` & `crossHatchShadow`, depth/normal/objectId `inkOutline` with organic wobble, `comicChromaticPrint`, and geometric `CurvatureMask` edge-wear/cavity/dust generator. |
| **Set Building & Editor** | `rusty3js/scene`<br>`editor/index.html` | USD-inspired non-destructive `SceneLayer` / `SceneLayerStack` with shot overrides & variants, Bridson Poisson-disk `ProceduralScatter`, named-socket `KitPlacement` & `ProxyHeroManager`, Z-up ↔ Y-up `GreyboxSetAdapter`, and upgraded **Rusty3JS Set Editor** with cinema aspect-ratio viewfinder guides (`9:16`, `16:9`, `2.39:1`, `4:5`, `1:1`) + Greybox/SceneLayer JSON I/O. |

---

## Measured Benchmarks (Intel Core i5-12450H · Intel UHD Graphics)

All benchmarks were executed on real headless Chrome WebGPU / WebGL hardware using `examples/rusty3js_benchmark_suite.mjs` and real-world animation pipelines (`1080×1920` and `720×1280` @ 30 fps).

### 1. Capture Throughput (`WebCodecs HW H.264` vs `toDataURL` JPEG + CDP + `libx264`)

| Workload | Baseline (`JPEG + CDP + x264`) | Rusty3JS WebCodecs HW + `-c:v copy` | Speedup | Measured Fidelity |
|---|---:|---:|---:|---|
| WebGPU `1280×720` (benchmark suite) | — | **87.0 fps steady** (`11.5 ms/f`) | — | `yuv420p`, `tv`, `bt709`, `30/1` |
| WebGPU `1080×1920` (benchmark suite) | — | **53.5 fps steady** (`18.7 ms/f`) | — | `yuv420p`, `tv`, `bt709`, `30/1` |
| Real-world WebGL `1080×1920` (`explainer-studio`) | 7.4 fps steady | **47.1 fps steady** (`2.5 s` / 120f) | **6.4×** | `41.82 dB` PSNR · `0.979` SSIM |
| Real-world WebGPU `1080×1920` (`explainer-studio`) | 3.5 fps steady | **10.3 fps steady** | **3.0×** | `42.80 dB` PSNR · `0.974` SSIM |
| Real-world WebGL `720×1280` (`greybox-three`, 720f) | 11.9 s wall (5 pages) | **102.1 fps steady · 10.9 s wall (1 page)** | **5× less RAM** | `42.77 dB` PSNR · `0.995` SSIM |

### 2. Offline MRQ Multi-Sample Accumulation Scaling (`OfflineAccumulatorWebGPU`, `960×540`)

| Configuration (`temporal × spatial`) | Samples/Frame | Steady FPS | Total ms/Frame | Amortized ms/Sample |
|---|---:|---:|---:|---:|
| `1×` (raw direct render) | 1 | 49.2 fps | 20.34 ms | 20.34 ms |
| `4×` (`2t × 2s` + DoF + MB + `CinePostNode`) | 4 | 31.7 fps | 31.55 ms | 7.89 ms |
| `8×` (`2t × 4s` + DoF + MB + `CinePostNode`) | 8 | 26.1 fps | 38.32 ms | 4.79 ms |
| `16×` (`4t × 4s` + DoF + MB + `CinePostNode`) | 16 | 9.7 fps | 102.93 ms | 6.43 ms |
| `32×` (`4t × 8s` + DoF + MB + `CinePostNode`) | 32 | 12.9 fps | 77.47 ms | **2.42 ms** |

### 3. WebGPU Hybrid GI & Volumetrics (`960×540`)

| Pipeline Mode | Steady FPS | ms/Frame |
|---|---:|---:|
| Direct PBR (no GI) | 79.0 fps | 12.66 ms |
| `CinematicGI` `PREVIEW` (half-res GTAO + SSGI) | 61.9 fps | 16.16 ms |
| `VolumetricFogNode` (24 steps, 3D fBm + Mie scattering) | 24.4 fps | 41.00 ms |
| `CinematicGI` `STUDIO` (full-res GTAO + SSGI + Fresnel SSR + SVGF) | 13.9 fps | 71.75 ms |

---

## Quickstart

### Package Exports

```javascript
import * as THREE from 'rusty3js';
import * as THREE_GPU from 'rusty3js/webgpu';
import * as TSL from 'rusty3js/tsl';

import { OfflineAccumulator, WebCodecsRecorder, validateShotManifest } from 'rusty3js/offline';
import { OfflineAccumulatorWebGPU } from 'rusty3js/offline/webgpu';
import { CineCamera, CameraRig, StudioLightRig, applyLookPreset } from 'rusty3js/cine';
import {
	CinematicGI,
	createPCSSFilter,
	anamorphicFlare,
	cinePost,
	volumetricFog,
	createStudioMaterial,
	initWebGPURectAreaLights
} from 'rusty3js/cine/webgpu';
import { Sequencer, IKRig, SpringChain, LipSyncTrack, CrowdInstancer } from 'rusty3js/animation';
import { SceneLayerStack, ProceduralScatter, KitPlacement, fromGreyboxJSON } from 'rusty3js/scene';
import { separableSSS, createStylizedToonMaterial, halftoneShadow, inkOutline } from 'rusty3js/stylized';
```

### Offline Headless Render CLI (`rusty3js-render`)

```sh
# Render a single WebGPU video range directly via GPU WebCodecs H.264 + lossless FFmpeg remux
node bin/rusty3js-render.mjs video /examples/rusty3js_showcase.html out/reel.mp4 --from=0 --to=239 --root=.

# Render deterministic PNG stills at specific frames
node bin/rusty3js-render.mjs stills "/examples/rusty3js_showcase.html?shot=1&samples=8" out/stills --frames=28 --root=.

# Render a complete multi-shot film from a declarative ShotManifest JSON (auto-chunked + lossless concat)
node bin/rusty3js-render.mjs manifest examples/rusty3js_showcase_manifest.json out/showcase.mp4 --page=/examples/rusty3js_showcase.html --root=.

# Run the reproducible GPU & capture benchmark suite
node examples/rusty3js_benchmark_suite.mjs --frames=90 --out=benchmark_results.json
```

### Interactive Showcase & Set Editor

- **4-Shot Flagship Showcase:** Open `examples/rusty3js_showcase.html` (supports interactive Shot 1–4 tabs, Vanilla Three.js comparison toggle, and `?aov=normal|depth|objectId` AOV passes).
- **Rusty3JS Set Editor:** Open `editor/index.html` — includes cinema frame guide overlays (`9:16`, `16:9`, `2.39:1`, `4:5`, `1:1`, Rule-of-Thirds, Action/Title Safe) plus File menu **Import/Export Greybox Set (`.json`)** and **Export SceneLayer (`.json`)**.

---

## Development, Testing & Upstream Sync

```sh
# Install devDependencies (set PUPPETEER_SKIP_DOWNLOAD=1 to use system Chrome)
npm install

# Run all 124 Rusty3JS unit & WGSL compilation tests (no build/ required)
node --import ./test/rusty3js/loader.mjs --test test/rusty3js/*.test.mjs

# Lint core, addons, editor, CLI, and tests
npm run lint-core
npm run lint-addons
npm run lint-editor
npx eslint bin test/rusty3js examples/rusty3js_showcase.html examples/rusty3js_benchmark_suite.mjs

# Verify production bundle build and tree-shaking (revert build/ afterward; never commit build/)
npm run build && npm run test-treeshake
```

Branch layout:
- `main` — Rusty3JS development branch (default).
- `dev` — Clean mirror of `upstream/dev` (`mrdoob/three.js`) for straightforward upstream merges (`git fetch upstream && git checkout dev && git merge upstream/dev`).

---

## License & Attribution

MIT License — see [LICENSE](./LICENSE).
Original library copyright © 2010–2026 three.js authors; Rusty3JS additions copyright © 2026 Rusty3JS contributors.
