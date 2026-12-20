# Rusty3JS (`v0.8.0`) — Engine Architecture & Completed Roadmap

**Base:** Three.js `r188dev` (`2d050a4b7`)  
**Goal:** UE5-class cinematic visual quality, studio animation ergonomics, declarative JSON-to-Cinema assembly, and fast set building at Three.js speeds — tailored specifically for **deterministic offline animation video rendering** (not real-time games).

For the deep-dive WebGL/WebGPU frame trace and capture internals, see [ENGINE_INTERNALS.md](./ENGINE_INTERNALS.md).

---

## Measured Capture & GPU Performance Baseline (i5-12450H · Intel UHD)

Before touching rendering features, profiling real Three.js video pipelines (`720×1280` and `1080×1920` @ 30 fps) proved that **78–84% of render time was spent outside Three.js** (JPEG encoding, base64 over CDP, and `libx264`). Raw RGBA over HTTP was also benchmarked and ruled out (`1.5 fps`, 442 MB/s IPC/TCP/pipe bottleneck).

Replacing that path with in-page **WebCodecs hardware H.264** (`new VideoFrame(canvas)` synchronously after `render()`, `latencyMode: 'quality'`, `TCP_NODELAY` binary disk ingest, lossless `ffmpeg -c:v copy` with calibrated `h264_metadata` VUI tags and timescale `15360`) delivered:

| Workload | Baseline (`JPEG + CDP + x264`) | Rusty3JS WebCodecs HW + `-c:v copy` | Result | Fidelity |
|---|---|---|---|---|
| `explainer-studio` WebGL `1080×1920` | 7.4 fps steady | **47.1 fps steady** (`2.5 s` / 120f) | **6.4× faster** | `41.82 dB` PSNR · `0.979` SSIM |
| `explainer-studio` WebGPU `1080×1920` | 3.5 fps steady | **10.3 fps steady** | **3.0× faster** | `42.80 dB` PSNR · `0.974` SSIM |
| `greybox-three` WebGL `720×1280` (720f) | 11.9 s wall (5 pages) | **102.1 fps steady · 10.9 s wall (1 page)** | **5× less RAM + lossless master/layout** | `42.77 dB` PSNR · `0.995` SSIM |
| Benchmark v2 WebGPU `1280×720` (45f) | — | **83.2 fps steady** (`12.02 ms/f`) | `1.94 s` wall | `yuv420p`, `tv`, `bt709`, `30/1` |
| Benchmark v2 WebGPU `1080×1920` (45f) | — | **59.2 fps steady** (`16.90 ms/f`) | `1.99 s` wall | `yuv420p`, `tv`, `bt709`, `30/1` |

Benchmark Suite v2 (`960×540` on Intel UHD) further verified `OfflineAccumulatorWebGPU` down to **`2.09 ms/sample` at 32× MRQ** (`15.0 fps`), **`65.5 fps`** MoGraph Cloner (64 GRID + Effectors) + GI Preview, **`58.3 fps`** BokehDoF (16) + 3D LUT (`KODAK_2383`) + CinePost, **`51.0 fps`** Gerstner Water + Caustics, and **`23.2 fps`** PhysicalSky + VolumetricClouds (16 steps).

---

## Core Architecture: Deterministic Frame Pipeline

Every Rusty3JS subsystem across all **12 typed subpath exports** evaluates as a pure function of `(frameIndex, subSampleIndex)`:

1. **Worlds, Sets & Declarative Blueprints (`rusty3js/scene`, `editor/`)** — `MovieBlueprint` JSON-to-Cinema compiler, one-call `InteriorDecorator` & `ExteriorDecorator`, `ArchitecturalKit`, `TerrainGenerator`, `StudioPropKit`, `SceneLayerStack`, `ProceduralScatter`, `KitPlacement`, `AssetInspector`, `GreyboxSetAdapter`, and **Rusty3JS Set Editor v2**.
2. **Animation, Performance & Crowds (`rusty3js/animation`, `rusty3js/fx`, `rusty3js/mograph`)** — Pure-time `Sequencer`, `DialogueChoreographer`, `StylizedCharacterBuilder`, `WalkCycleGenerator`, `PoseLibrary`, `RigRetargeter`, `FacialRig` (ARKit 52), `LipSyncTrack`, `IKRig`, `Constraints`, 240 Hz `SpringChain`, `SquashStretchModifier`, `MotionCurves`, `TimeRemapper`, `CrowdInstancer`, `CrowdDirector`, `DeterministicParticles`, `AudioReactiveDriver`, `MotionRibbon`, and Cinema 4D–style `Cloner` + Effectors + `TitleCard3D` / `KineticText3D`.
3. **Cinema Optics, Hybrid GI, Post & Procedural Shaders (`rusty3js/cine`, `rusty3js/cine/webgpu`, `rusty3js/stylized`)** — Unified `CinemaPipeline`, `CineCamera`, `CameraRig`, `CameraBlockingRig` (180-degree line-of-action solver), `LensPresetLibrary`, `CameraShakePresets`, `CinematicGI` (26-byte MRT `GTAO`+`SSGI`+Lagarde Fresnel `SSR`+`SVGF`+`VXGI`), `PCSSShadowNode`, `AOVPipeline`, `PhysicalSkyNode`, `VolumetricCloudsNode`, `VolumetricFogNode`, `ScreenSpaceSunShaftsNode`, `BokehDoFNode`, `AnamorphicFlareNode`, `LensEffectsNode`, `CinePostNode`, `LUTPostNode`, `TransitionNode`, `CubeLUTLoader`, `AutoExposureController`, `ColorGradingScopes`, `Storyboarder`, `CinemaSlateGenerator`, 14 `STUDIO_MATERIAL_PRESETS`, Nature/Glass/Hologram/Triplanar TSL shaders, and Stylized NPR + Jimenez `SeparableSSSNode`.
4. **Offline Capture, MRQ, QA & Tooling (`rusty3js/offline`, `rusty3js/offline/webgpu`, `bin/`, `types/rusty3js/`)** — `OfflineAccumulator` / `OfflineAccumulatorWebGPU`, `WebCodecsRecorder`, `CaptureServer`, `HeadlessRunner`, `ShotManifest`, `RenderQueue`, `EXRSequenceWriter`, `AudioTrackMuxer`, `CaptionBurner`, `FrameQualityMetrics`, `RenderProfiler`, strict TypeScript `.d.ts` declarations, and 3 CLIs (`rusty3js-render`, `rusty3js-init`, `rusty3js-qa`).

---

## Completed Milestones (Acts I–XIII)

### Act I — Core Offline Engine, Capture, GI, Animation, NPR & Integrations (Phases 0–8)
- [x] **Phase 0 — Repo Packaging & Toolchain:** Public `bchenner/Rusty3JS` fork on `main` (clean `dev` mirroring `upstream/dev`), MIT attribution preserved, subpath exports, ESLint configured.
- [x] **Phase 1 — `rusty3js/offline` Capture Engine & MRQ Accumulator:** `Sampling.js`, `OfflineAccumulator.js`, `OfflineAccumulatorWebGPU.js`, `WebCodecsRecorder.js`, `CaptureServer.js`, `HeadlessRunner.js`, `ShotManifest.js`, `EXRSequenceWriter.js`, and `bin/rusty3js-render.mjs` (`video` / `stills` / `manifest`).
- [x] **Phase 2 — `rusty3js/cine` Optics, Look Stack, Studio Lighting & Procedural Materials:** `CineCamera.js`, `CameraRig.js`, `StudioLightRig.js`, `AreaLightShadowRig.js`, `LightBlocker.js`, `CinePostNode.js`, `AnamorphicFlareNode.js`, `VolumetricFogNode.js`, `LookPresets.js`, `ProceduralPBRNodes.js`, `MaterialLibrary.js` (14 TSL PBR presets).
- [x] **Phase 3 — WebGPU Hybrid GI, Contact-Hardening Shadows, Light Linking & AOVs:** `CinematicGI.js` (Lagarde roughness-aware Schlick Fresnel SSR & zero-NaN SVGF compositing), `PCSSShadowNode.js` (slope-bias blocker search), `LightLinking.js`, `AOVPipeline.js` (Cryptomatte MurmurHash3 + OpenEXR).
- [x] **Phase 4 — Deterministic Animation, IK, Secondary Motion & Narrative Life:** `Sequencer.js`, `BoneMask.js`, `IKRig.js` (2-Bone + FABRIK), `Constraints.js`, `SpringChain.js`, `LipSync.js`, `SquashStretch.js`, `CrowdInstancer.js`.
- [x] **Phase 5 — Skin SSS & Stylized / NPR TSL Pack (`rusty3js/stylized`):** `SeparableSSSNode.js`, `StylizedToonNode.js`, `HalftoneHatchNode.js`, `InkOutlineNode.js`, `CurvatureMask.js`.
- [x] **Phase 6 — Set Building Toolkit (`rusty3js/scene`) & Editor v1:** `SceneLayer.js`, `ProceduralScatter.js`, `KitPlacement.js`, `GreyboxSetAdapter.js`, `editor/js/Viewport.FrameGuides.js` + Greybox/SceneLayer JSON import/export.
- [x] **Phase 7 — Real-World Integrations, 4-Shot Showcase & Benchmark Suite v1:** Verified WebCodecs HW capture branches for `explainer-studio` (`47.1 fps`, `42.80 dB` PSNR) and `greybox-three` (`102.1 fps`, `10.9 s` wall across 5 shots, `42.77 dB` PSNR / `0.995` SSIM), plus `examples/rusty3js_showcase.html` and `examples/rusty3js_benchmark_suite.mjs`.
- [x] **Phase 8 — Act I Quality Gate:** Initial 124+ Node unit & WGSL compile tests, 0 ESLint errors, clean Rollup build & tree-shaking.

### Act II — Physical Skies, Rigged Characters, FX & Architectural Kits (Phases 9–13)
- [x] **Phases 9–11 — Atmosphere, Characters & Cinema Optics:** `PhysicalSkyNode.js` (Rayleigh/Mie multi-scattering + stars), `StudioHDRIEnvironment.js`, `StylizedCharacterBuilder.js` (4 archetypes), `WalkCycleGenerator.js` (5 gaits), `PoseLibrary.js` (8 standard poses), `DirectorPresets.js` (7 cinema moves), `TransitionNode.js`, and `LensEffectsNode.js` (Brown-Conrady distortion, lateral CA, veiling bloom).
- [x] **Phase 12 — Deterministic FX & Audio Reactivity (`rusty3js/fx`):** `DeterministicParticles.js` (6 pure-time presets + soft bokeh sprites) and `AudioReactiveDriver.js` (WAV parser + PCM envelope driver).
- [x] **Phase 13 — Procedural Architecture & Studio Editor Menus:** `ArchitecturalKit.js` (`buildRoom`, `buildCorridor`, `buildStaircase`, `buildCityBlock`) and Rusty3JS Studio menus + `ShotManifest` export in `editor/`.

### Act III — Storyboarding, Exposure, MoGraph, Nature TSL & Asset Interop (Phases 14–18)
- [x] **Phase 14–15 — Previs & Metering:** `Storyboarder.js` (HTML/SVG contact sheets + `rusty3js-render storyboard` CLI subcommand) and `AutoExposureController.js` (pure-CPU EV100 luminance metering).
- [x] **Phase 16 — 3D Motion Graphics (`rusty3js/mograph`):** `Cloner.js` (5 modes + `FalloffField`, `PlainEffector`, `StepEffector`, `NoiseEffector`, `AudioEffector`) and `MotionGraphicPrimitives.js` (`AnimatedSplineTube`, `ProgressArc3D`, `Callout3D`, `BarChart3D`).
- [x] **Phase 17 — Nature TSL Shaders:** `WaterSurfaceNode.js` (Gerstner waves + Voronoi caustics), `ClothFlutterNode.js`, and `FoliageWindNode.js`.
- [x] **Phase 18 — Pipeline Interop:** `RigRetargeter.js` (auto humanoid bone mapping & clip retargeting) and `AssetInspector.js` (studio mesh/material/scale audit & auto-prep).

### Act IV — Volumetric Clouds, 3D LUTs, Terrains, Props, Facial Rig & Editor v2 (Phases 19–22)
- [x] **Phase 19 — Clouds & Film LUTs:** `VolumetricCloudsNode.js` (raymarched WebGPU cloudscape) and `CubeLUTLoader.js` (`.cube` parser/serializer + 6 procedural 3D film stock LUTs).
- [x] **Phase 20 — Terrains & Studio Props:** `TerrainGenerator.js` (5 heightfield presets + surface height/normal sampling) and `StudioPropKit.js` (10 studio/exterior prop builders).
- [x] **Phase 21 — Facial Performance & Camera Shake:** `FacialRig.js` (ARKit 52 blendshapes + 8 emotions) and `CameraShakePresets.js` (deterministic handheld/trauma/vehicular `CameraShakeController`).
- [x] **Phase 22 — Rusty3JS Set Editor v2:** Expanded `editor/` with Look Preset switcher, Stylized Character / Radial Cloner / 35mm `CineCamera` studio add menus, and HTML Storyboard export.

### Act V — Audio Muxing, Time Remapping & Director's Cut v0.2 (Phase 23)
- [x] **Phase 23 — Post-Editorial & Flagship Reel:** `AudioTrackMuxer.js` (WAV synth, FFmpeg audio muxing, `probeMedia`), `TimeRemapper.js` (analytical speed ramps & freeze frames), and 6-shot **Director's Cut v0.2** (`examples/rusty3js_directors_cut.html` + `examples/rusty3js_directors_cut_manifest.json`).

### Act VI — Optical Grading, Film-Grammar Direction & Production Pipeline (Phases 24–27)
- [x] **Phase 24 — Colorist & Optical Post:** `LUTPostNode.js`, `BokehDoFNode.js` (physical CoC Vogel-spiral bokeh), and `ColorGradingScopes.js` (Histogram, Waveform, RGB Parade, Vectorscope + SVG export).
- [x] **Phase 25 — One-Call Sets & 180-Degree Blocking:** `InteriorDecorator.js` (5 furnished studio presets) and `CameraBlocking.js` (`CameraBlockingRig` 180-degree line-of-action solver + 10 shot types + `compileDialogueManifest`).
- [x] **Phase 26 — Dialogue & Ribbon FX:** `DialogueChoreographer.js` (lipsync + emotion + pose + clamped gaze coordination) and `MotionRibbon.js`.
- [x] **Phase 27 — Delivery & Scaffolding:** `CaptionBurner.js` (SRT/VTT/ASS karaoke), `RenderQueue.js` (resumable multi-job queue with retries/checkpoints), and `bin/rusty3js-init.mjs` (4 project templates).

### Act VII — Hero Shaders, Hollywood Lenses, Crowds & Vertical Explainer (Phases 28–31)
- [x] **Phase 28 — Advanced TSL Materials:** `GlassRefractionNode.js`, `HologramShaderNode.js`, and `TriplanarBlendNode.js` (UV-free terrain biomes).
- [x] **Phase 29 — Hollywood Lenses & Digital Slate:** `LensPresetLibrary.js` (8 cinema lens profiles) and `CinemaSlateGenerator.js` (HTML/SVG digital clapperboard).
- [x] **Phase 30 — Curves & Crowd Direction:** `MotionCurves.js` (`EASINGS`, analytical springs, `KeyframeTrackBuilder`) and `CrowdDirector.js` (4 crowd formations).
- [x] **Phase 31 — Vertical 9:16 Showcase:** `examples/rusty3js_vertical_explainer.html` + `examples/rusty3js_vertical_explainer_manifest.json`.

### Act VIII — TypeScript, Studio QA CLI, Broadcast Typography & Benchmark v2 (Phases 32–36)
- [x] **Phase 32 — Strict TypeScript Declarations:** Complete `.d.ts` definitions in `types/rusty3js/` covering 100% of all 9 subpath exports + Node offline modules, wired into `package.json` `exports` and validated by `tsc --strict`.
- [x] **Phase 33 — Frame QA Metrics & CLI:** `FrameQualityMetrics.js` (MSE/PSNR/MAE/SSIM/diff heatmap/blank & exposure audit) + zero-dependency `bin/rusty3js-qa.mjs` (`check` / `compare`).
- [x] **Phase 34 — Broadcast MoGraph Typography:** `TitleCard3D.js` (5 styles) and `KineticText3D.js` (3 layouts × 5 animations).
- [x] **Phase 35–36 — Studio Hub & Benchmark Suite v2:** `examples/rusty3js_studio_hub.html` interactive lookdev playground + expanded `examples/rusty3js_benchmark_suite.mjs` measuring capture, MRQ scaling, GI presets, and Act II–VII engine systems.

### Act IX — Outdoor Worlds, MovieBlueprint, Unified CinemaPipeline & Profiler (Phases 37–40)
- [x] **Phase 37 — Outdoor Worlds:** `ExteriorDecorator.js` (`buildExteriorWorld`, 4 outdoor presets combining terrain, architecture, scatter, props, and crowds).
- [x] **Phase 38 — JSON-to-Cinema Compiler:** `MovieBlueprint.js` (`validateMovieBlueprint`, `compileMovieBlueprint`), `examples/rusty3js_blueprint_player.html` & `examples/rusty3js_sample_blueprint.json`, plus one-command `rusty3js-render blueprint` CLI (end-to-end WebGPU capture + optional synthesized soundtrack muxing & ASS/karaoke caption burn-in).
- [x] **Phase 39 — Unified WebGPU Composer & God-Rays:** `CinemaPipeline.js` (`createCinemaPipeline` one-call studio composer) and `ScreenSpaceSunShaftsNode.js`.
- [x] **Phase 40 — Performance Telemetry:** `RenderProfiler.js` (zero-dependency frame-phase telemetry, percentiles, and interactive HTML/SVG flame-timeline report).

### Act X — Flagship Internals Guide, Debug Inspector & v0.2.0 Documentation Gate (Phase 41)
- [x] **Phase 41 — Documentation, Blueprint CLI & Inspector:** Shipped `rusty3js-render blueprint` end-to-end JSON-to-MP4+audio+karaoke CLI, `StudioDebugInspector` (`examples/jsm/cine/DebugOverlay.js`), and authored [ENGINE_INTERNALS.md](./ENGINE_INTERNALS.md) (verified line-by-line Three.js WebGL/WebGPU frame trace, TSL->WGSL compilation, capture analysis & copy-pasteable recipes).

### Act XI — Procedural Foley SFX, Audio Lip-Sync, Vehicle Rig, Weather TSL & Upgrade Demos (Phases 42–45)
- [x] **Phase 42 — Procedural Studio Foley & SFX Synthesizer:** `SoundFXSynth.js` (`SFX_PRESETS`: `WHOOSH_TRANSITION`, `UI_POP`, `SUB_IMPACT`, `FOOTSTEP_HARD`, `SHUTTER_CLICK`, `RISER_TENSION`, `RAIN_BED`, `OCEAN_SURF`; `synthesizeSFX`, `mixStereoEvents`, `renderSoundscapeFromEvents`, `generateFootstepEvents`).
- [x] **Phase 43 — Audio-Driven Lip-Sync & Vehicle Rig:** `AudioLipSyncAnalyzer.js` (`classifyFormantViseme`, `analyzeVoiceoverToLipSync`, `synthesizeFormantSpeech`) for zero-alignment WAV/PCM voiceover lip-sync, plus deterministic 4-wheel `VehicleRig.js` (arc-length wheel spin, true Ackermann steering, cornering roll, accel/brake pitch, automatic brake-light glow, and terrain slope hugging).
- [x] **Phase 44 — Weather & Surface Accumulation TSL Shaders:** `RainPuddleRipplesNode.js` (`RAIN_SURFACE_PRESETS`, dual-layer Voronoi raindrop ripples + wet mirror puddles) and `SnowAccumulationNode.js` (`ACCUMULATION_PRESETS`: `SNOW`, `MOSS`, `DUST`, `FROST`, world-up 3D-noise accumulation + micro-crystal sparkles).
- [x] **Phase 45 — Real-World Upgrade & Weather Showcases:** `examples/rusty3js_greybox_upgrade.html` (live Raw vs. Rusty3JS Cinema A/B upgrade of real `greybox-three` `example_room.json`), `examples/rusty3js_explainer_upgrade.html` (`9:16` audio-driven lip-sync + 3D MoGraph upgrade), and `examples/rusty3js_weather_drive.html` (rain puddles + snow/frost + Ackermann `VehicleRig` twilight drive).

### Act XII — Blender/glTF Auto-Studio, Multi-Cam Director, Render Farm & Procedural Cities (Phases 46–49)
- [x] **Phase 46 — One-Call Blender/Mixamo glTF Studio Prep:** `GLTFStudioImporter.js` (`STUDIO_IMPORT_PROFILES`, `normalizeAssetScaleAndGround`, `sanitizeStudioMaterials`, `prepareStudioGLTF` auto-detecting Mixamo/Rigify/VRM skeletons, bone masks, and ARKit morph-target `FacialRig`).
- [x] **Phase 47 — Broadcast Multi-Camera Director:** `MultiCamSwitcher.js` (`CUT_TRANSITIONS`, `MultiCamSwitcher`, `autoCutToAudio` beat-synced EDL generator, `toShotManifest`, and `TransitionNode` config export).
- [x] **Phase 48 — Offline Render Farm Scheduler:** `RenderFarmScheduler.js` (`HARDWARE_PROFILES`, `splitRangeIntoChunks`, LPT-balanced `planManifestShards`, `estimateRenderBudget`, `mergeShardReports` gap/overlap integrity check, `formatRenderPlanTable`).
- [x] **Phase 49 — Procedural Stylized Cities & Multi-Cam Showcase:** `ProceduralCityGenerator.js` (`CITY_STYLES`: `CYBER_NOIR`, `SUNLIT_SUBURB`, `DOWNTOWN_EXPLAINER`, `SOLARPUNK_PLAZA`, grounded road grids, illuminated windows, rooftop dressing, camera anchors, and `VehicleRig`-ready `drivePath`), `examples/rusty3js_city_multicam.html`, and updated 9-app `examples/rusty3js_studio_hub.html`.

### Act XIII — NLE Timeline Widget, Secondary Motion Presets & Auto-Scored Blueprints (Phases 50–52)
- [x] **Phase 50 — Drop-In Studio Timeline Widget:** `TimelineWidget.js` (`formatSMPTE`, pure `TimelineController`, `createStudioTimeline` with color-coded shot bars, NLE J-K-L shuttle shortcuts, and automatic headless HUD hiding).
- [x] **Phase 51 — Pixar-Style Secondary Motion Presets:** `SecondaryMotionPresets.js` (`SECONDARY_MOTION_PRESETS`: `SILK_CAPE`, `PONYTAIL_HAIR`, `COAT_TAILS`, `BOUNCY_ANTENNA`, `CAR_ANTENNA`, `PROP_SQUASH_POP`, deterministic `evaluateWindField`, `createSecondaryMotionRig`, `attachSecondaryMotion`).
- [x] **Phase 52 — Blueprint Auto-Audio & Foley Director:** `BlueprintAudioScorer.js` (`BLUEPRINT_AUDIO_MOODS`, `extractAudioCuesFromBlueprint`, `scoreMovieBlueprint`) wired into `rusty3js-render blueprint --with-sfx --with-voiceover` for one-command JSON-to-MP4+music+foley+ambient+voiceover+captions delivery.

### Act XIV — Photometric Lighting Calibration & Native 2D / 2.5D Motion Graphics Engine (Phases 53–54)
- [x] **Phase 53 — Tripod Zero-Shake Lock & Photometric Studio Lighting:** Eliminated static-shot camera jitter (`Sampling.js`, `OfflineAccumulator.js`, `CinemaPipeline.js`, `CinematicGI.js`; `52.6–55.0 dB` static frame stability), built `LightingMetrics.js` (`LIGHTING_TARGETS`, `evaluateLightingQuality`, `auditSceneAlbedos`), upgraded `StudioHDRIEnvironment.js` softbox scrims & `StudioLightRig.js` Key:Fill ratios, and shipped calibrated `examples/rusty3js_lighting_studio.html` (`REMBRANDT_SCULPT` A, `PIXAR_WINDOW_GI` A, `NOIR_CHIAROSCURO` A+).
- [x] **Phase 54 — Native 2D & 2.5D Motion Graphics (`rusty3js/2d` & `rusty3js/2d/webgpu`):** Built `Stage2D.js`, `SDFShape2D.js`, `StrokePath2D.js`, `LayoutAndText2D.js`, `Puppet2D.js`, strict TypeScript declarations, and `examples/rusty3js_2d_explainer.html`.

### Act XV — Rust/WASM Core, Blender/UE5 Parity, UV Baking & Multi-Format Lyric Suite (`v0.3.0–v0.7.0`)
- [x] **v0.3.0 — Blender Parity, XPBD Physics & 3D Bounce-Light Probes:** `GeometryModifiers.js`, `GreasePencil3D.js`, `TopologyTools.js`, `AgentAssetBuilder.js`, `PhysicsWorld.js`, `IrradianceProbeVolume.js`, `AgXColorNode.js`, `OpenPBR` Kulla-Conty compensation, and formal game/XR deprecation (`RustyDeprecation.js`).
- [x] **v0.4.0 — UE5 Visual Fidelity Pack:** `ScreenSpaceContactShadowsNode.js`, `BlueNoiseSTBN.js`, `LayeredMaterialNode.js` (Substrate), `PCGScatterVolume.js`, `SDFSculptor.js` (Rust/WASM Dual Surface Nets), and MRQ `warmUpFrames`.
- [x] **v0.5.0 — Studio Production Suite:** Rust/WASM BVH `MeshTextureBaker.js`, `CharacterLocomotion.js`, `ExpressiveGazeRig.js`, `CharacterClothAttachment.js`, `GoboLightProjector.js`, `AutoLightingTuner.js`, `PreflightShotQA.js`, and `shorelineFoamNode`.
- [x] **v0.6.0–v0.7.0 — 9-Format Music Video & Environmental Lyric Suite:** Rust/WASM `BeatGridAnalyzer.js`, `VideoMotionTracker.js` (LK optical-flow + RANSAC, directional-closure matte, scene palette), `LyricVideoDirector.js` (14 styles), `DiegeticLyric3D.js`, `EnvironmentalLyricNode.js`, `MusicVideoFXNode.js`, `LyricWorld3DStage.js`, `LyricFormatTemplates.js` (9 formats including `AMV_KHANTRAST`), `VideoFrameBridge.js`, and `rusty3js-musicvideo` CLI.

### Act XVI — Complete Studio VFX, Hero Character & 3-Layer Hair Studio, VRM Loader, Compositor, 3DGS & Visual Regression QA (`v0.8.0`)
- [x] **Pillar 1 — Action VFX, Voronoi Destruction, Fluids & Volumetric Fire:** Rust/WASM `VoronoiFracture.js` (exact 3D convex shattering + `FracturedBody`), `ActionVFXRig.js` (5 anime/cinematic FX presets), Rust/WASM `FluidSmokeGrid.js` (Jos Stam Stable Fluids + vorticity confinement + solid obstacles), and `VolumetricFireSmokeNode.js` (`VolumetricFireEmitter`, 0 `pow()` WGSL).
- [x] **Pillar 2 — Hero Character Studio, 3-Layer Hair Groom, VRM Loader, Deformers & Botanical Trees:** `HeroCharacterStudio.js` (4 sculpted organic archetypes × 6 layered 3D outfits + 6 accessories), upgraded 3-layer VRoid/Blender `StylizedHairBuilder.js` (10 studio hairstyles with fitted base volume shell + zonal clumps + flyaways), calibrated daylight Kajiya-Kay `HeroCharacterShaders.js` (hair + refractive eyes), native zero-dependency `VRMCharacterLoader.js` (VRM 0.x & 1.0 VRoid / Mixamo GLB + deterministic `SpringChain` hair), `MeshDeformer.js` & `Lattice3D` (Bend/Twist/Taper/Stretch/FFD/Smear), and `BotanicalTreeBuilder.js` (Weber-Penn recursive branching + instanced foliage across 5 species).
- [x] **Pillar 3 — Multi-Layer WebGPU Compositor, Shadow Catcher, Color Matching & Roto Masks:** `VideoCompositorNode.js` (8 blend modes, chroma-key despill + light-wrap, 5 live split layouts including `MANGA_DIAGONAL_3`), `ShadowCatcherHoldout.js` (`createHoldoutMaterial`, `ShadowCatcherStage`), Rust/WASM `ColorMatcher.js` (Reinhard statistical transfer), and `BezierMask2D.js` (keyframed feathered cubic Bézier roto masks).
- [x] **Pillar 4 — 3D Gaussian Splatting & 2.5D Depth Parallax:** `GaussianSplatCloud.js` (`.splat` / `.ply` / procedural 3DGS with sub-ms Rust/WASM 16-bit LSD radix depth sort) and `DepthParallaxStage.js` (5 edge-safe camera moves).
- [x] **Pillar 5 — Solid Extruded 3D Text, Metaphor Typography, World Kits, Smart Materials & 3D Decals:** `ExtrudedText3D.js`, `MetaphorTypography3D.js`, `WorldKitLibrary.js` (19 multi-genre props), Rust/WASM `SmartMaterialBaker.js` (AO dirt + curvature edge wear + rust/moss + glTF/UE5 ORM), and `StudioDecalProjector.js` (7 alpha-masked 3D decals + `stampAlongPath`).
- [x] **Pillar 6 — Automated Visual Regression QA & 3D Spatial Audio:** `VisualRegressionQA.js` + `bin/rusty3js-qa.mjs regress` CLI (PSNR/SSIM/MAE/lighting + diff heatmaps + HTML report), `SpatialAudioMixer.js` (stereo panning + acoustic Doppler + air absorption + Schroeder reverb), and flagship 4-shot `examples/rusty3js_v08_master_showcase.html` (**714/714 tests passing**, **34 Rust/WASM SIMD128 kernels**, ABI v800).

---

## Known Structural Ceilings (Transparent Scope)

Even offline on an Intel UHD iGPU (48 EUs, no RT cores):
1. **Path tracing (`three-gpu-pathtracer` WebGPU):** Kept strictly optional for static plates/bakes; not primary for animated videos due to shared-RAM BVH bandwidth, skinned BVH rebuilds, and TSL/NPR incompatibility.
2. **Strand-level Groom hair & multi-layer self-colliding cloth:** Author hero sims/hair in Blender and import meshes/hair-cards/morphs/VAT caches (which converge cleanly under 16–32× offline SSAA).
3. **Full visual DCC authoring:** Rusty3JS stays code/JSON-manifest-first with Blender glTF/USD interop rather than rebuilding Unreal Editor in the browser.
