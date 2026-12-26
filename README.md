# Rusty3JS (`v0.12.0`)

**Offline cinematic 3D & 2D video-creation engine built on Three.js (WebGPU / WebGL) + Rust/WebAssembly SIMD128.**

> Forked from [mrdoob/three.js](https://github.com/mrdoob/three.js) (`r188`) under the MIT License. Upstream Three.js `src/` remains 100% unmodified for drop-in addon compatibility, while strictly game/XR-only addons are formally deprecated ([DEPRECATED.md](./DEPRECATED.md)).

📖 **Deep-Dive Documentation:** [ENGINE_INTERNALS.md](./ENGINE_INTERNALS.md) (WebGL/WebGPU frame trace, TSL->WGSL compilation, capture bottleneck analysis) · [RESEARCH_ARXIV_STUDIOS.md](./RESEARCH_ARXIV_STUDIOS.md) (arXiv & animation studio research, 3D topology mastery, Tripo3D/TRELLIS AI integration) · [DEPRECATED.md](./DEPRECATED.md) (video-only scope & deprecated game/XR modules) · [ROADMAP.md](./ROADMAP.md)

---

## Why Rusty3JS?

Three.js is engineered for real-time 60 fps browser games. **Rusty3JS** preserves Three.js's speed, portability, and WebGPU/TSL ecosystem while adding UE5 Movie Render Queue–style visual fidelity, deterministic studio animation & film-grammar direction, zero-asset procedural worlds/sets/materials, Cinema 4D–style MoGraph, strict TypeScript `.d.ts` declarations, and GPU-direct hardware video capture tailored specifically for **offline animated films, explainers, and video pipelines**.

### Architecture Across 12 Typed Subpaths

Every subpath ships matching TypeScript `.d.ts` declarations in `types/rusty3js/` (validated under strict TypeScript).

| Subsystem | Import Subpath | Key Capabilities |
|---|---|---|
| **Offline Capture, MRQ & QA** | `rusty3js/offline`<br>`rusty3js/offline/webgpu` | GPU-direct `WebCodecsRecorder` (HW H.264/HEVC), `CaptureServer`, `OfflineAccumulator` & `OfflineAccumulatorWebGPU` (`N_temporal × N_spatial` linear-HDR Halton/R2 MRQ accumulation), `ShotManifest` (**UE5 MRQ `warmUpFrames`**), `VideoFrameBridge`, **`VisualRegressionQA` (`rusty3js-qa regress`)** (automated baseline-vs-candidate PSNR/SSIM/MAE + lighting diff heatmaps + interactive HTML report), **`SpatialAudioMixer`** (3D stereo panning, acoustic Doppler pitch-shift, inverse/linear/exp attenuation, air absorption & Schroeder room reverb), `PreflightShotQA`, `RenderQueue`, `RenderFarmScheduler`, `EXRSequenceWriter`, `AudioTrackMuxer`, `SoundFXSynth`, `BlueprintAudioScorer`, `CaptionBurner`, `FrameQualityMetrics` (with `compareFrames` for all measures in one pass), `RenderProfiler`, and `HeadlessRunner`. |
| **Cinema Optics, Blocking & Lookdev** | `rusty3js/cine` | **`WebGPUPathTracer`** (native WGSL compute Monte Carlo BVH path tracer with real 2D PBR texture arrays `map`/`normalMap`/`roughnessMap`/`aoMap`/`metalnessMap`, Lengyel tangent-frame normal mapping, real 360° HDRI + exact 2D CDF Multiple Importance Sampling, physical `SpotLight` + `RectAreaLight` + camera-invisible negative-fill `LightBlocker` flags, alpha-cutout & `emissiveMap` 2D OLED decals, GGX VNDF, Beer-Lambert crystal glass + chromatic dispersion, thin-lens DoF, motion blur (`renderSamples( n, { shutter } )`), rough metals with multiple scattering, lights chosen by strength, a denoiser that smooths only as far as the measured noise & pure Blender 4.x AgX), **`ModernLightingRig`** (5 Kelvin-calibrated architectural/editorial/noir 2026 softbox + negative-fill presets with sub-sample softbox shadow jitter), `CineCamera` (6 physical sensor gates, focus breathing, Frostbite EV100), `CameraRig`, `DirectorPresets` (7 cinema moves), `CameraBlockingRig` (180-degree line-of-action solver + 10 standard dialogue shots), `MultiCamSwitcher` (N-camera EDL director + audio-beat `autoCutToAudio` + `ShotManifest` compiler), `TimelineWidget`, `LensPresetLibrary`, `CameraShakeController`, `StudioLightRig`, `GoboLightProjector`, `AutoLightingTuner`, `StudioHDRIEnvironment`, `AreaLightShadowRig`, `LightBlocker`, 32-bit `LightLinkingManager`, `IrradianceProbeVolume` (Rust/WASM BVH 2-bounce 3D SH bounce-light probes), `AutoExposureController`, `Storyboarder`, `CubeLUTLoader`, `ColorGradingScopes`, `LightingMetrics`, `CinemaSlateGenerator`, `StudioDebugInspector`, and glare-free calibrated `LOOK_PRESETS` (`MODERN_PHYSICAL`, `ARCHVIZ_DAYLIGHT`, plus 6 filmic presets). |
| **WebGPU GI, Post, Sky, VFX & Compositing** | `rusty3js/cine/webgpu` | One-call `CinemaPipeline` (with glare-free `cleanPhysical` Blender AgX mode, automatic primary key-light discovery for contact shadows, and automatic `ModernLightingRig`/`AreaLightShadowRig` sub-sample soft-shadow jitter), **`CinematicGI`** (Jimenez 2016 Multi-Bounce Colored GTAO + direct-light/emissive AO protection + Lagarde 2014 Frostbite Specular Occlusion + SSGI + glossy Fresnel SSR + SVGF), **`ScreenSpaceContactShadowsNode`** (screen-space geometric normal back-face guard + slope-scaled bias, zero wall halos), **`HexTilingNode`** (Heitz-Neyret / Mikkelsen histogram-preserving stochastic hex-tiling + Parallax Occlusion Mapping), **`RaymarchedFireVolumeNode`** (true single-box 3D raymarched blackbody fire & Beer-Powder self-shadowed smoke with 5 presets), **`GPUParticleSystem`** (UE5 Niagara-style WebGPU compute particles up to 65k with divergence-free curl noise, floor-bounce collision & velocity-stretched streaks), `VolumetricFireSmokeNode`, `HeroCharacterShaders`, `VideoCompositorNode`, `ShadowCatcherHoldout`, `EnvironmentalLyricNode`, `MusicVideoFXNode`, `BlueNoiseSTBN`, UE5 Substrate `LayeredMaterialNode`, Blender 4.x `AgXColorNode` + `kullaContyEnergyCompensation`, `PCSSShadowNode`, `AOVPipeline`, `PhysicalSkyNode`, `VolumetricCloudsNode`, `VolumetricFogNode`, `ScreenSpaceSunShaftsNode`, `BokehDoFNode`, `AnamorphicFlareNode`, `LensEffectsNode`, `CinePostNode`, `LUTPostNode`, `TransitionNode`, 14 `STUDIO_MATERIAL_PRESETS`, `WaterSurfaceNode`, `ClothFlutterNode`, `FoliageWindNode`, `GlassRefractionNode`, `HologramShaderNode`, `TriplanarBlendNode`, `RainPuddleRipplesNode`, and `SnowAccumulationNode`. |
| **Deterministic Animation, Hero Characters & Grooming** | `rusty3js/animation` | **`HeroCharacterStudio`** (`4 HERO_ARCHETYPES`, sculpted organic faces/hands/shoes, **`6 OUTFIT_PRESETS`** layered 3D wardrobe, **`6 ACCESSORY_PRESETS`**), **3-Layer VRoid/Blender `StylizedHairBuilder`** (**10 hairstyles** with base hair volume shell, zonal layered clumps, curls/braids & flyaways), **`VRMCharacterLoader`** (zero-dependency **VRM 0.x & VRM 1.0 VRoid Studio / Mixamo GLB** adapter with auto humanoid bone mapping, expressions/visemes & deterministic `SpringChain` hair physics), **`MeshDeformer` & `Lattice3D`** (Barr Bend/Twist/Taper/Stretch, Sederberg FFD Lattice & Spider-Verse Smear Motion), pure-time `Sequencer`, `BoneMask`, `IKRig`, `Constraints`, `SpringChain`, `SecondaryMotionPresets`, `StylizedCharacterBuilder`, `CharacterLocomotion`, `ExpressiveGazeRig`, `WalkCycleGenerator`, `PoseLibrary`, `RigRetargeter`, `FacialRig`, `LipSyncTrack`, `AudioLipSyncAnalyzer`, `DialogueChoreographer`, `VehicleRig`, `SquashStretchModifier`, `MotionCurves`, `TimeRemapper`, `CrowdInstancer`, and `CrowdDirector`. |
| **Procedural Sets, Photogrammetry PBR, Lookdev & QA** | `rusty3js/scene` | **`StudioAssetLibrary`** (CC0 Poly Haven & ambientCG real scanned PBR materials + 360° HDRIs with Node disk caching & offline fallback), **`StudioLookdevPass`** (auto micro-beveled boxes/cylinders, area-weighted normals, seamless roughness imperfections & Substance-style curvature/cavity/floor-contact grounding), **`ImageToPBR`** (Rust/WASM Chord-inspired photo-to-PBR 5-map delighted & seamless material decomposer), **`MicroDetailPBR`** (Substance Designer–grade Directional-Warped/Slope-Blurred 4-map PBR synthesizer), **`ModernArchitectureKit`**, **`SceneDiagnostics`** (`detectCameraBlockage`, `auditCameraTrackBlockage`, exact Möller `detectMeshPhasing`, `auditAnimationPhasing`, `diagnoseSceneIntegrity` & X-ray `SceneDiagnosticsOverlay`), `GaussianSplatCloud`, `DepthParallaxStage`, `BotanicalTreeBuilder`, `SmartMaterialBaker`, `StudioDecalProjector`, `WorldKitLibrary`, `ColorMatcher`, `LyricFormatTemplates`, `LyricWorld3DStage`, `VideoMotionTracker`, `MusicVideoComposer`, `MeshTextureBaker`, `MovieBlueprint`, `SDFSculptor`, `PCGScatterVolume`, `GeometryModifiers`, `GreasePencil3D`, `TopologyTools`, `AgentAssetBuilder`, `InteriorDecorator`, `ExteriorDecorator`, `ProceduralCityGenerator`, `GLTFStudioImporter`, `ArchitecturalKit`, `TerrainGenerator`, `StudioPropKit`, `SceneLayerStack`, `ProceduralScatter`, `KitPlacement`, `AssetInspector`, and `GreyboxSetAdapter`. |
| **Skin SSS & Stylized NPR** | `rusty3js/stylized` | Jimenez 2-pass `SeparableSSSNode` (`SKIN`, `MARBLE`, `WAX`, `JADE`, `FOLIAGE`), `StylizedToonNodeMaterial`, screen-space `halftoneShadow` & `crossHatchShadow`, depth/normal/objectId `inkOutline` with organic wobble, `comicChromaticPrint`, and geometric `CurvatureMask` edge-wear/cavity/dust generator. |
| **Deterministic FX, Collisions, Destruction & Fluids** | `rusty3js/fx` | **`SceneCollisionSystem`** (toggleable deterministic 3D collision physics — OFF by default — with per-object toggle, 16-bit layer/mask filtering, 15-axis OBB SAT + sphere + capsule + floor solver, kinematic anti-phasing, camera spring-arm `resolveCameraCollision` & pure-time `evaluate(t)`), `VoronoiFracture`, `ActionVFXRig`, `FluidSmokeGrid`, `BeatGridAnalyzer`, `attachCharacterCloth`, `PhysicsWorld` (`ClothBody`, `SoftBody`, `RigidBody`), `DeterministicParticles`, `AudioReactiveDriver`, and `MotionRibbon`. |
| **3D Motion Graphics, Solid 3D Text & Lyric Videos** | `rusty3js/mograph` | **`ExtrudedText3D`** (zero-asset solid beveled 3D glyphs, 6 PBR presets, 5 animations), **`MetaphorTypography3D`** (10 semantic visual metaphors + through-the-letter camera portals & word morphs), `LyricVideoDirector` (14 styles), `DiegeticLyric3D`, `AudioSpectrumVisualizer`, Cinema 4D–style `Cloner` + Effectors, `AnimatedSplineTube`, `ProgressArc3D`, `Callout3D`, `BarChart3D`, `TitleCard3D`, and `KineticText3D`. |
| **Native 2D, 2D-on-3D Faces & Roto Masking** | `rusty3js/2d`<br>`rusty3js/2d/webgpu` | **`Surface2DAnimation`** (conformal spherical/ellipsoidal/cylindrical/flat 2D animations, flipbooks & live `Stage2D` projected onto any 3D object), **`Animated2DFaceRig`** (`5` studio 2D face styles, `12` expressions, all `15` Oculus/Preston-Blair lip-sync visemes, 3D `lookAtWorld` gaze & deterministic `autoBlink` + `attach2DFaceToCharacter`), `BezierMask2D`, `Stage2D`, `Camera2D`, `ParallaxLayer2D`, WebGPU TSL `SDFShape2D`, W3C `parseSVGPathData`, `StrokePath2D`, `createArrow2D`, `createSVGIcon2D`, `RichText2D`, `FlexContainer2D`, `FlowDiagram2D`, and `Puppet2D`. |
| **WebAssembly CPU Kernels in Schrimp** | `rusty3js/wasm` | The heavy CPU loops, written in [Schrimp](https://github.com/bchenner/schrimp) (`rust/rusty3js-wasm/smp/`) and compiled through Rust to one zero-dependency module, `examples/jsm/wasm/rusty3js_core.wasm` (about 1 MB, `+simd128`). They serve image QA, scopes, camera tracking, mattes, color matching, soundtracks, spatial audio, beat and lip-sync analysis, PBR synthesis, texture and light-probe baking, the path tracer's BVH, terrain, scatter, SDF sculpting, fracture, smoke, cloth, rigid bodies, Gaussian splats and mesh modifiers, and the Three.js addons `OBJLoader`, `STLLoader`, `PLYLoader`, `PCDLoader`, `XYZLoader`, `VOXLoader`, `HDRLoader`, `EXRLoader`, `EXRExporter`, `OBJExporter`, `STLExporter`, `PLYExporter`, `USDZExporter`, `TerrainGenerator`, `ForestGenerator`, `FBXLoader`, `NRRDLoader`, `SPZLoader`, `BufferGeometryUtils`, MikkTSpace, `ConvexHull`, `EdgeSplitModifier` and `unwrapUVs`. Loaded synchronously in Node.js and with `await initRustyWasm()` in browsers; without the module everything runs in JavaScript. See [`rust/rusty3js-wasm/README.md`](./rust/rusty3js-wasm/README.md). |

---

## Measured Benchmarks — Suite v2 (Intel Core i5-12450H · Intel UHD Graphics)

All benchmarks were executed strictly one GPU instance at a time on real headless Chrome WebGPU / WebGL hardware (`examples/rusty3js_benchmark_suite.mjs`, Node `v24.20.0`, Windows x64) and real-world animation pipelines.

### 1. Capture Throughput (`WebCodecs HW H.264` vs `toDataURL` JPEG + CDP + `libx264`)

| Workload | Baseline (`JPEG + CDP + x264`) | Rusty3JS WebCodecs HW + `-c:v copy` | Speedup | Measured Fidelity |
|---|---:|---:|---:|---|
| Benchmark v2 WebGPU `1280×720` (`1×`, 45f) | — | **83.2 fps steady** (`12.02 ms/f` · `1.94 s` wall) | — | `yuv420p`, `tv`, `bt709`, `30/1` |
| Benchmark v2 WebGPU `1080×1920` (`1×`, 45f) | — | **59.2 fps steady** (`16.90 ms/f` · `1.99 s` wall) | — | `yuv420p`, `tv`, `bt709`, `30/1` |
| Real-world WebGL `1080×1920` (`explainer-studio`) | 7.4 fps steady | **47.1 fps steady** (`2.5 s` / 120f) | **6.4×** | `41.82 dB` PSNR · `0.979` SSIM |
| Real-world WebGPU `1080×1920` (`explainer-studio`) | 3.5 fps steady | **10.3 fps steady** | **3.0×** | `42.80 dB` PSNR · `0.974` SSIM |
| Real-world WebGL `720×1280` (`greybox-three`, 720f) | 11.9 s wall (5 pages) | **102.1 fps steady · 10.9 s wall (1 page)** | **5× less RAM** | `42.77 dB` PSNR · `0.995` SSIM |

### 2. Offline MRQ Multi-Sample Accumulation Scaling (`OfflineAccumulatorWebGPU`, `960×540`)

| Configuration (`temporal × spatial`) | Samples/Frame | Steady FPS | Total ms/Frame | Amortized ms/Sample |
|---|---:|---:|---:|---:|
| `1×` (raw direct render) | 1 | **56.3 fps** | 17.76 ms | 17.76 ms |
| `4×` (`2t × 2s` + DoF + MB + `CinePostNode`) | 4 | **55.2 fps** | 18.10 ms | 4.53 ms |
| `8×` (`2t × 4s` + DoF + MB + `CinePostNode`) | 8 | **40.3 fps** | 24.82 ms | 3.10 ms |
| `16×` (`4t × 4s` + DoF + MB + `CinePostNode`) | 16 | **25.7 fps** | 38.86 ms | 2.43 ms |
| `32×` (`4t × 8s` + DoF + MB + `CinePostNode`) | 32 | **15.0 fps** | 66.88 ms | **2.09 ms** |

### 3. WebGPU Hybrid GI, Volumetrics & Engine Systems (`960×540`)

| Pipeline / System Workload | Steady FPS | ms/Frame |
|---|---:|---:|
| Direct PBR (`RAW`, no GI) | **81.3 fps** | 12.29 ms |
| `MoGraph Cloner` (64 GRID + Effectors) + `CinematicGI` `PREVIEW` | **65.5 fps** | 15.27 ms |
| `CinematicGI` `PREVIEW` (half-res GTAO + SSGI) | **62.9 fps** | 15.90 ms |
| `BokehDoF` (16 samples) + 3D LUT (`KODAK_2383`) + `CinePost` | **58.3 fps** | 17.17 ms |
| `Gerstner Water` + Voronoi Caustics Seabed | **51.0 fps** | 19.60 ms |
| `VolumetricFogNode` (24 steps, 3D fBm + Mie scattering) | **31.0 fps** | 32.28 ms |
| `PhysicalSky` + `VolumetricClouds` (16 steps) | **23.2 fps** | 43.20 ms |
| `CinematicGI` `STUDIO` (full-res GTAO + SSGI + Fresnel SSR + SVGF) | **15.2 fps** | 65.82 ms |

### 4. CPU Kernels (Schrimp, WebAssembly `+simd128`, Node 24)

Shortest time in milliseconds of the public function, called with the same input. **v0.11.0** is that release with its WASM module, and for the Three.js addons the original addon. **JavaScript** is what now runs without the module. Print the last two columns with:

```sh
node --import ./test/rusty3js/loader.mjs examples/rusty3js_kernel_benchmark.mjs
```

| Video and image | v0.11.0 | JavaScript | Kernel | Kernel vs v0.11.0 |
|---|---:|---:|---:|---:|
| 1080p `analyzeColorScopes` | 23 | 84 | **7.2** | **3.2×** |
| 1080p `evaluateLightingQuality` | 13 | 87 | **8.9** | **1.4×** |
| 1080p `computeDiffHeatmapRGBA` | 6.7 | 62 | **5.1** | **1.3×** |
| 1080p `computeSSIM` | 19 | 43 | **7.1** | **2.7×** |
| 1080p `computeMAE` | 11 | 21 | **2.3** | **4.8×** |
| 1080p `detectBlankOrCorruptFrame` | 4.6 | 18 | **1.9** | **2.4×** |
| 1080p `matchFrameColor` | 33 | 45 | **7.7** | **4.3×** |
| 1080p `trackFrameMotion` | 17 | 40 | **9.3** | **1.8×** |
| 1080p `extractSubjectMatte` | 84 | 128 | **17** | **4.8×** |

| Sound | v0.11.0 | JavaScript | Kernel | Kernel vs v0.11.0 |
|---|---:|---:|---:|---:|
| 60 s `generateSynthTrack` | 159 | 536 | **69** | **2.3×** |
| 60 s `encodeWavBuffer` | 30 | 16 | **13** | **2.2×** |
| 60 s `analyzeBeatGrid` | 48 | 66 | **12** | **4.0×** |
| 60 s `analyzePCMToEnvelope` | 48 | 44 | **8.1** | **5.9×** |
| 60 s `analyzeVoiceoverToLipSync` | 213 | 102 | **40** | **5.4×** |
| 60 s `mixSpatialAudioScene`, 3 sources | 446 | 266 | **118** | **3.8×** |

| Materials and light | v0.11.0 | JavaScript | Kernel | Kernel vs v0.11.0 |
|---|---:|---:|---:|---:|
| 512² `decomposeImageToPBR` | 114 | 195 | **22** | **5.3×** |
| 512² `synthesizeMicroPBRMaps` | 229 | 304 | **37** | **6.2×** |
| 512² `generateSeamlessPBRTextureSet` | 36 | 21 | **3.8** | **9.6×** |
| 1024² `bakeSmartMaterialMaps` | 69 | 53 | **18** | **3.9×** |
| 256² `bakeMeshMaps` | 4680 | 6728 | **797** | **5.9×** |
| 8³ light probes, 64 rays, 2 bounces | 91 | 89 | **27** | **3.3×** |
| 50k triangles, tree of the path tracer | 78 | 157 | **17** | **4.6×** |

| Worlds and physics | v0.11.0 | JavaScript | Kernel | Kernel vs v0.11.0 |
|---|---:|---:|---:|---:|
| 256² `buildTerrain` | 35 | 16 | **7.9** | **4.5×** |
| `poissonDiskSample`, 10k points | 29 | 33 | **11** | **2.6×** |
| 64³ `SDFSculptor`, helmet | 44 | 153 | **11** | **3.8×** |
| `fractureBoxVoronoi`, 200 shards | 45 | 31 | **12** | **3.8×** |
| 128² `FluidSmokeGrid`, 30 steps | 43 | 89 | **21** | **2.1×** |
| 30 × 30 `ClothBody`, 60 frames | 66 | 120 | **34** | **1.9×** |
| 40 `RigidBody`, 60 frames | 3.0 | 5.8 | **3.1** | **1.0×** |
| 200k `GaussianSplatCloud`, load | 40 | 71 | **27** | **1.5×** |
| 200k `GaussianSplatCloud`, sort | 37 | 33 | **8.2** | **4.6×** |

| Meshes | v0.11.0 | JavaScript | Kernel | Kernel vs v0.11.0 |
|---|---:|---:|---:|---:|
| 20k triangles, `subdivideMesh` | 25 | 23 | **12** | **2.0×** |
| 20k triangles, `smoothMesh`, 10 passes | 25 | 17 | **9.9** | **2.5×** |
| 20k triangles, `displaceMesh` | 13 | 20 | **12** | **1.1×** |

| three.js addons | v0.11.0 | JavaScript | Kernel | Kernel vs v0.11.0 |
|---|---:|---:|---:|---:|
| 50k triangles, `mergeVertices` | 17 | 18 | **9.6** | **1.8×** |
| 50k triangles, `toCreasedNormals` | 13 | 11 | **8.9** | **1.4×** |
| 50k triangles, `generateTangents` of MikkTSpace | 58 | 55 | **18** | **3.2×** |
| 50k triangles, `EdgeSplitModifier` | 23 | 26 | **8.7** | **2.6×** |
| 25k points, `ConvexHull` | 8.0 | 8.7 | **6.2** | **1.3×** |
| 50k faces, `OBJLoader` | 119 | 127 | **21** | **5.8×** |
| 50k faces, `STLLoader`, ASCII | 74 | 77 | **29** | **2.5×** |
| 200k points, `PCDLoader`, ASCII | 77 | 87 | **33** | **2.3×** |
| 128³ `NRRDLoader`, gzip | 65 | 57 | **45** | **1.5×** |
| 1024² `EXRLoader`, ZIP | 72 | 57 | **23** | **3.2×** |
| 1024² `EXRExporter`, ZIP | 320 | 118 | **70** | **4.5×** |
| 2k `HDRLoader` | 213 | 40 | **17** | **12.3×** |
| 50k faces, `PLYLoader`, ASCII | 53 | 50 | **14** | **3.7×** |
| 50k faces, `OBJExporter` | 52 | 59 | **23** | **2.3×** |
| 50k faces, `STLExporter`, ASCII | 131 | 62 | **60** | **2.2×** |
| 256² `TerrainGenerator`, mountains | 103 | 90 | **33** | **3.1×** |
| 100k trees, `ForestGenerator` | 194 | 179 | **79** | **2.5×** |

---

## Quickstart

### Package Exports (All 12 Subpaths + Upstream Three.js & Addons)

```javascript
import * as THREE from 'rusty3js';
import * as THREE_GPU from 'rusty3js/webgpu';
import * as TSL from 'rusty3js/tsl';

import { OfflineAccumulator, WebCodecsRecorder, validateShotManifest, RenderProfiler } from 'rusty3js/offline';
import { OfflineAccumulatorWebGPU } from 'rusty3js/offline/webgpu';
import { CineCamera, CameraRig, CameraBlockingRig, StudioLightRig, applyLookPreset, applyCinemaLens } from 'rusty3js/cine';
import {
	createCinemaPipeline,
	CinematicGI,
	createPCSSFilter,
	physicalSky,
	volumetricClouds,
	volumetricFog,
	sunShafts,
	bokehDoF,
	anamorphicFlare,
	lensEffects,
	cinePost,
	lutGrade,
	createStudioMaterial,
	createWaterMaterial,
	initWebGPURectAreaLights
} from 'rusty3js/cine/webgpu';
import { Sequencer, DialogueChoreographer, buildStylizedCharacter, WalkCycleGenerator, FacialRig, IKRig, SpringChain, CrowdDirector } from 'rusty3js/animation';
import { compileMovieBlueprint, buildFurnishedStudio, buildExteriorWorld, buildRoom, buildTerrain, SceneLayerStack, ProceduralScatter } from 'rusty3js/scene';
import { separableSSS, createStylizedToonMaterial, halftoneShadow, inkOutline, curvatureWearNode } from 'rusty3js/stylized';
import { DeterministicParticles, AudioReactiveDriver, MotionRibbon } from 'rusty3js/fx';
import { Cloner, StepEffector, BarChart3D, TitleCard3D, KineticText3D } from 'rusty3js/mograph';
import { Stage2D, StrokePath2D, createArrow2D, createSVGIcon2D, RichText2D, FlexContainer2D, FlowDiagram2D, Puppet2D } from 'rusty3js/2d';
import { SDFShape2D, createSDFShapeMaterial } from 'rusty3js/2d/webgpu';
import { initRustyWasm, getRustyWasmInfo } from 'rusty3js/wasm';
```

### Three.js Addon Compatibility & Vendoring Notes

- **All 488 built-in Three.js addons (`examples/jsm/*`)**, plus `GTAOPass`, `SAOPass` and `SSAOPass`, which r188 removed for `WebGLRenderer`, keep their API under `rusty3js/addons`, `rusty3js/addons/*`, and `rusty3js/examples/jsm/*` (`src/` has zero modifications vs upstream `r188`). About 40 loaders, exporters and geometry addons are faster inside; golden tests in `test/rusty3js/` hold them to the results of the originals.
- **New addons for large meshes:** `utils/FastEdges.js` (`createEdgesGeometry` and `createWireframeGeometry` replace `EdgesGeometry` and `WireframeGeometry`, 6 to 28 times faster) and `utils/TreeRaycaster.js` (a `Raycaster` that finds hits with a tree).
- **Third-party npm Three.js addons** (e.g., `three-mesh-bvh`, `camera-controls`, `troika-three-text`, `@react-three/drei`) import bare `'three'`. Alias `'three'` to `'rusty3js'` (or `'rusty3js/webgpu'` in WebGPU apps) in your bundler (`esbuild`, `Vite`, `Rollup`, `webpack`) or install `"three": "npm:rusty3js@..."` so every addon shares a single Three.js runtime instance. Note that legacy WebGL-only GLSL `EffectComposer` passes remain for `WebGLRenderer`; `WebGPURenderer` scenes use TSL `NodeMaterial` and `PostProcessing` passes.
- **Vendoring `build/` files:** When running `npm run build` to vendor compiled bundles into another app (such as PatchWork Animate), copy **`build/three.nodes.js`** alongside `build/three.module.js`, `build/three.core.js`, `build/three.webgpu.js`, and `build/three.tsl.js` (because `three.webgpu.js` and `three.tsl.js` import `./three.nodes.js`). On Windows, pass `-c core.autocrlf=false` when exporting a clean LF archive via `git -c core.autocrlf=false archive ...`.

### Four Studio CLIs (`rusty3js-render`, `rusty3js-musicvideo`, `rusty3js-init`, `rusty3js-qa`)

```sh
# 1. rusty3js-render — Headless WebGPU/WebGL capture CLI (video | stills | manifest | storyboard | blueprint)
node bin/rusty3js-render.mjs video /examples/rusty3js_showcase.html out/reel.mp4 --from 0 --to 239 --root .
node bin/rusty3js-render.mjs stills "/examples/rusty3js_directors_cut.html?shot=1&samples=8" out/stills --frames 28 --root .
node bin/rusty3js-render.mjs manifest examples/rusty3js_directors_cut_manifest.json out/directors_cut.mp4 --page /examples/rusty3js_directors_cut.html --root .
node bin/rusty3js-render.mjs storyboard examples/rusty3js_directors_cut_manifest.json out/storyboard.html --page /examples/rusty3js_directors_cut.html --frames-per-shot 3 --root .
node bin/rusty3js-render.mjs blueprint examples/rusty3js_sample_blueprint.json out/blueprint.mp4 --samples 4 --with-sfx --with-voiceover --with-captions --karaoke --root .

# 2. rusty3js-musicvideo — One-command multi-format lyric-video & Official Lyric AMV CLI (analyze | edit | render)
node bin/rusty3js-musicvideo.mjs analyze song.mp3 --json
node bin/rusty3js-musicvideo.mjs edit anime_clip.mp4 song.mp3 lyrics.lrc out/amv.mp4 --format AMV_KHANTRAST --artist-tag PANIC!
node bin/rusty3js-musicvideo.mjs edit clip1.mp4 song.mp3 lyrics.lrc out/tracked.mp4 --format TRACKED_WORLD --aspect 16:9
node bin/rusty3js-musicvideo.mjs edit none song.mp3 lyrics.lrc out/3d_world.mp4 --format WORLD_3D_FLYTHROUGH --world3d NEON_TUNNEL
node bin/rusty3js-musicvideo.mjs edit clip1.mp4 song.mp3 lyrics.lrc out/reels.mp4 --format VIRAL_VELOCITY --aspect 9:16 --fps 60
node bin/rusty3js-musicvideo.mjs render my_edit_recipe.json out/lyric_video.mp4

# 3. rusty3js-init — Zero-dependency film project scaffolder (explainer | short-film | comic-action | product-hero)
node bin/rusty3js-init.mjs ./my-film --template explainer --name MyStudioFilm --width 1280 --height 720 --fps 30

# 4. rusty3js-qa — Video stream/BT.709/exposure audit, PSNR/SSIM diff & Multi-Shot Pre-Flight Contact-Sheet QA CLI
node bin/rusty3js-qa.mjs check out/directors_cut.mp4 --min-fps 30 --require-bt709 --sample-frames 5
node bin/rusty3js-qa.mjs compare out/ref.png out/candidate.png --min-psnr 38 --min-ssim 0.96 --diff out/heatmap.png
node bin/rusty3js-qa.mjs preflight out/stills --target STUDIO_PORTRAIT --min-score 55 --html out/preflight_report.html

# Reproducible GPU & Capture Benchmark Suite v2
node examples/rusty3js_benchmark_suite.mjs --frames 45 --out benchmark_results_v2.json
```

### Interactive Showcases & Set Editor v2

Launch a local dev server (`npm run preview` or any static server from repo root) and open:

- **`examples/rusty3js_music_video_player.html`** — **Multi-Format Lyric Music Video & Official AMV Engine (v0.7 Flagship):** Interactive WebGPU player & headless renderer supporting all **9 popular lyric video formats** (`AMV_KHANTRAST` 3-layer behind-subject stack + foreground bordered badge + ribbons, `TRACKED_WORLD` LK camera-tracked 3D signs with light spill & wet reflections, `WORLD_3D_FLYTHROUGH` 4 procedural 3D cinema worlds, `SCRAPBOOK_COLLAGE`, `PRACTICAL_RAIN_GLASS`, `VIRAL_VELOCITY`, `KINETIC_CHOREOGRAPHY`, `MOOD_LOOP_LOFI`, `COMIC_MANGA_STORY`), **14 lyric styles**, **12 WebGPU TSL FX presets**, and **4 audio visualizers**.
- **`examples/rusty3js_studio_v05_showcase.html`** — **12-Stage Studio Production Suite Showcase (v0.5 Flagship):** Golden-hour coastal timber promenade combining Rust/WASM BVH 2D UV Ambient Occlusion baking (`bakeMeshMaps`) on a hero bronze sculpture, Rust/WASM High-Poly → Low-Poly tangent-space normal baking (`bakeHighToLowNormalMap`) on a sculpted relic orb, Rust/WASM 512×512 seamless tileable 4-map PBR textures (`WOOD_PLANKS`, `BRICK_STONE`, `PLASTER`), terrain-aware foot-locked Pixar `CharacterLocomotion` + `ExpressiveGazeRig` + one-call Rust/WASM XPBD crimson `HERO_CAPE`, Hollywood `GoboLightProjector` (`DAPPLED_FOLIAGE`), animated ocean `shorelineFoamNode`, UE5 STBN Contact Shadows, and Blender `AgX PUNCHY` (audited at **99.6/100 A+** by `rusty3js-qa preflight`).
- **`examples/rusty3js_ue5_sdf_pcg.html`** — **UE5 Cinema Realism, Substrate Materials, Rust SDF Sculptor & PCG Set-Dressing Showcase (v0.4 Flagship):** Golden-hour architectural courtyard featuring Rust/WASM smooth-boolean Dual Surface Nets sculptures (`ORGANIC_ARCH_PAVILION`, `SCIFI_HELMET`, `MODERN_LOUNGE_CHAIR`) shaded with UE5 Substrate multi-layer materials (`WEATHERED_BRONZE_PATINA`, `CAR_PAINT_METALLIC`, `DUSTY_STUDIO_CLAY`, `WET_COBBLESTONE_COAT`, `FROSTED_GLASS_COAT`), UE5 `PCGScatterVolume` spline walkway exclusion + roadside bollards + camera sightline corridor protection, `ScreenSpaceContactShadowsNode` + `BlueNoiseSTBN`, `PhysicalSkyNode`, Blender `AgX PUNCHY`, and MRQ auto warm-up frames.
- **`examples/rusty3js_blender_physics_probes.html`** — **Blender AgX, Modifiers, XPBD Physics, 3D Bounce Probes & Quad Topology Showcase (v0.3 Flagship):** Cornell studio bay with crimson & teal walls baked into 245 Rust/WASM 3D bounce-light probes, Blender 4.x `AgX PUNCHY` highlight roll-off on HDR neon tubes, `ModifierStack` beveled/subdivided/Taubin-smoothed sculpture, `GreasePencil3D` accent strokes, Rust/WASM XPBD silk cloth draping over a chrome quad-sphere + bouncing rigid & soft bodies, and an `A+` (100/100) `buildStudioAsset('ROBOT_MASCOT')` clean-quad hero asset.
- **`examples/rusty3js_studio_hub.html`** — **Studio Hub & WebGPU Lookdev Playground:** Interactive browser hub linking Rusty3JS apps plus live WebGPU lookdev preview across presets, lenses, LUTs, and studio materials.
- **`examples/rusty3js_2d_explainer.html`** — **Native 2D / 2.5D WebGPU Explainer Studio:** Kurzgesagt / Motion Canvas–style 4-beat `1280×720` showcase combining `Stage2D` parallax, analytic WebGPU `SDFShape2D` cards/rings/stars/drop-shadows/track-mattes, `FlowDiagram2D` trim-path arrows, `FlexContainer2D` KPI layout, multi-span `RichText2D`, `createSVGIcon2D`, and an audio lip-synced `Puppet2D` bird rendered at 4× curved-shutter motion blur.
- **`examples/rusty3js_lighting_studio.html`** — **Calibrated Cinema Lighting Studio:** Physically calibrated Rembrandt, Pixar Window GI, and Noir Chiaroscuro reference bay (`AreaLightShadowRig` softbox shadows, feathered `StudioHDRIEnvironment` scrims, beveled `RoundedBoxGeometry` architecture, Macbeth ColorChecker & chrome/18%-grey calibration spheres, verified with `LightingMetrics`).
- **`examples/rusty3js_directors_cut.html`** — **Director's Cut v0.2 (6-Shot WebGPU Flagship):** Coastal sunset bay (`PhysicalSky` + `VolumetricClouds` + Gerstner Water + Caustics), sunlit studio explainer host, nocturnal Hitchcock dolly-zoom neon boulevard, Cinema 4D MoGraph stage, Spider-Verse stepped-on-2s rooftop action, and live 4-way AOV split screen (`examples/rusty3js_directors_cut_manifest.json`).
- **`examples/rusty3js_vertical_explainer.html`** — **Vertical 9:16 Explainer Short Showcase:** Three vertical shots tailored for Reels/Shorts/TikTok (`EXPLAINER_DESK_STUDIO`, 9:16 MoGraph data stage, and `PODCAST_LOUNGE` two-hander with 180-degree OTS blocking & Kodak 2383; `examples/rusty3js_vertical_explainer_manifest.json`).
- **`examples/rusty3js_blueprint_player.html`** — **WebGPU JSON Movie Blueprint Player:** Loads any `MovieBlueprint` JSON (`?blueprint=/examples/rusty3js_sample_blueprint.json`), compiles the set, cast, dialogue, and 180-degree camera blocking live, and grades through `createCinemaPipeline`.
- **`examples/rusty3js_greybox_upgrade.html`** — **`greybox-three` Live Cinema Upgrade Showcase:** Loads a real Z-up Greybox room JSON (`fromGreyboxJSON`), upgrades blocks to procedural studio PBR + `StudioPropKit` props + 180-degree dialogue blocking + `BokehDoF` + `KODAK_2383`, with instant Raw Greybox vs. Rusty3JS Cinema A/B toggle (`C`) and `StudioDebugInspector` (`H`).
- **`examples/rusty3js_explainer_upgrade.html`** — **`explainer-studio` 9:16 Audio-Driven Upgrade Showcase:** Synthesizes vocal formant speech, drives character lip-sync directly from audio via `analyzeVoiceoverToLipSync`, and layers `TitleCard3D`, `KineticText3D`, `BarChart3D`, and `MotionRibbon` through `createCinemaPipeline`.
- **`examples/rusty3js_weather_drive.html`** — **Weather & Vehicle Rig Showcase:** Rain-rippled neon asphalt puddles (`RainPuddleRipplesNode`), sparkling fresh snow & frost accumulation (`SnowAccumulationNode`), and 4-wheel Ackermann `VehicleRig` carving a twilight S-bend with brake-light dynamics.
- **`examples/rusty3js_city_multicam.html`** — **Procedural City & Multi-Cam Director Showcase:** Generates 4 urban skyline styles (`CYBER_NOIR`, `SOLARPUNK_PLAZA`, `DOWNTOWN_EXPLAINER`, `SUNLIT_SUBURB`) with a `VehicleRig` coupe cruising `city.drivePath` and a 4-camera `MultiCamSwitcher` EDL cutting cleanly across skyline, street, rooftop, and chase angles.
- **`examples/rusty3js_showcase.html`** — **4-Shot Flagship Showcase:** Interactive Shot 1–4 tabs, Vanilla Three.js comparison toggle, and `?aov=normal|depth|objectId` AOV passes (`examples/rusty3js_showcase_manifest.json`).
- **`editor/index.html`** — **Rusty3JS Set Editor v2:** Cinema frame guide overlays (`9:16`, `16:9`, `2.39:1`, `4:5`, `1:1`, Rule of Thirds, Action/Title Safe), **Add -> Rusty3JS Studio** menu (Studio Rooms, Corridors, Staircases, City Blocks, Three-Point/Rembrandt Light Rigs, Stylized Characters, Radial MoGraph Cloner, 35mm `CineCamera`), **View -> Look Preset** switcher, and **File** import/export for Greybox Sets, `SceneLayer`, `ShotManifest`, and HTML Storyboards.

---

## Development, Testing & Upstream Sync

```sh
# Install devDependencies (set PUPPETEER_SKIP_DOWNLOAD=1 to use system Chrome)
npm install

# Rebuild the WASM kernels (requires rustup + wasm32-unknown-unknown target; see rust/rusty3js-wasm/README.md)
npm run build-wasm

# Run all Rusty3JS Node unit, WASM parity, WGSL shader compilation, game-deprecation, and strict TypeScript 6 declaration tests
node --import ./test/rusty3js/loader.mjs --test test/rusty3js/*.test.mjs

# Lint core, addons, editor, CLIs, showcases, and tests
npm run lint-core
npm run lint-addons
npm run lint-editor
npx eslint bin test/rusty3js examples/rusty3js_benchmark_suite.mjs examples/rusty3js_*.html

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
