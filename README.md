# Rusty3JS

**Offline cinematic 3D animation and video rendering engine built on Three.js (WebGPU & WebGL).**

> Forked from [mrdoob/three.js](https://github.com/mrdoob/three.js) (`r188dev`, commit `2d050a4b7`) under the MIT License. All existing Three.js imports and APIs remain drop-in compatible.

## Why Rusty3JS?

Three.js is engineered for interactive 60 fps browser games. **Rusty3JS** keeps Three.js's speed, portability, and WebGPU/TSL ecosystem, and focuses it specifically on **deterministic offline animation and video production**:

- **Fast GPU-direct video capture (`rusty3js/offline`):** Hardware-accelerated WebCodecs H.264 capture with zero CPU `readPixels`/JPEG/base64 overhead (`3×–5.6×` faster than `toDataURL` + CDP + `libx264` at `1080×1920`, `101 fps` steady at `720×1280`, verified `41.6–42.9 dB` RGB24 PSNR).
- **UE5 Movie Render Queue–style offline accumulation (`OfflineAccumulator`):** Deterministic `N_temporal × N_spatial` linear HDR accumulation delivering ground-truth curved shutter motion blur, physical aperture-disk optical DoF (circular, bladed, anamorphic), sub-pixel anti-aliasing, and jittered area-light soft shadows.
- **Cinema optics, exposure & studio lighting (`rusty3js/cine`):** `CineCamera` (Super35 / Full-Frame / 16mm / Anamorphic gates, EV100/ISO/f-stop/shutter), `CameraRig` (rail, crane, handheld, rack-focus, framing guides), `CinePostNode` (AgX + ASC CDL + halation + luminance-weighted grain + vignette), `StudioLightRig`, `AreaLightShadowRig`, `LightBlocker`, light/shadow channel linking, and MRT AOV / EXR pipelines.
- **Deterministic animation & rigging:** Multi-track pure-time `Sequencer` (camera cuts, weighted `BezierInterpolant` tracks, bone masks, stepped "on 2s/3s" *Spider-Verse* timing), analytical 2-bone & FABRIK `IKRig`, `Aim`/`Parent`/`FootLock` constraints, and fixed-substep pre-rolled `SpringChain` secondary motion.
- **Stylized / NPR & skin shading (`rusty3js/stylized`):** Jimenez Separable Screen-Space SSS for character skin, plus lighting-driven halftone, cross-hatching, variable-width ink outlines, and procedural curvature/edge-wear masks in TSL.
- **Non-destructive set building:** USD-inspired `SceneLayer` overrides, deterministic Poisson-disk `ProceduralScatter`, socket-snapping `KitPlacement`, and an upgraded set editor (`editor/`).

See [ROADMAP.md](./ROADMAP.md) for the full UE5 & animation studio quality-gap analysis and implementation plan.

## Package Exports

Rusty3JS preserves standard Three.js entrypoints and adds dedicated offline/cinematic subpaths:

```javascript
import * as THREE from 'rusty3js';
import * as THREE_GPU from 'rusty3js/webgpu';
import * as TSL from 'rusty3js/tsl';

import { WebCodecsRecorder, OfflineAccumulator } from 'rusty3js/offline';
import { CineCamera, CameraRig, StudioLightRig } from 'rusty3js/cine';
import { StylizedToonNode, HalftoneHatchNode, InkOutlineNode } from 'rusty3js/stylized';
```

## Development & Upstream Sync

```sh
# Install dependencies (set PUPPETEER_SKIP_DOWNLOAD=1 if using system Chrome)
npm install

# Lint core & addons
npm run lint
npm run lint-addons

# Build bundles & verify tree-shaking (never commit build/)
npm run build && npm run test-treeshake
```

Branch layout:
- `main` — Rusty3JS engine development branch (default).
- `dev` — Clean mirror of `upstream/dev` (`mrdoob/three.js`) for straightforward upstream merges (`git fetch upstream && git checkout dev && git merge upstream/dev`).

## License & Attribution

MIT License — see [LICENSE](./LICENSE).
Original library copyright © 2010–2026 three.js authors; Rusty3JS additions copyright © 2026 Rusty3JS contributors.
