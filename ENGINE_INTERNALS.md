# Rusty3JS Engine Internals & Three.js Frame-Trace Guide

This document is a ground-truth technical walkthrough for engineers who want to understand **how Three.js (`r188dev`) renders a single frame under the hood** across both `WebGLRenderer` and `WebGPURenderer`/TSL, **why conventional headless Three.js video capture is bottlenecked outside the GPU**, and **how Rusty3JS (`v0.2.0`) extends Three.js into a deterministic, UE5 Movie Render Queue–class offline animation engine**.

Every file path, class, method, and line number below is verified directly against this repository.

---

## 1. Anatomy of a Single Frame in `WebGLRenderer`

When user code calls `renderer.render( scene, camera )`, Three.js executes a tightly ordered CPU-side scene-graph pass followed by shadow, transmission, background, and sorted geometry draw passes inside `src/renderers/WebGLRenderer.js`.

```mermaid
flowchart TD
    A["renderer.render(scene, camera)\nWebGLRenderer.js:1652"] --> B["World Matrix Propagation\nscene/camera.updateMatrixWorld() :1678-1682"]
    B --> C["RenderState & Frustum Setup\n_projScreenMatrix & _frustum :1695-1711"]
    C --> D["projectObject() Traversal & Culling\nWebGLRenderer.js:1884-2000"]
    D --> E["WebGLRenderLists Bucket & Sort\nopaque / transmissive / transparent :1737-1744"]
    E --> F["WebGLShadowMap.render()\nWebGLRenderer.js:1761 / WebGLShadowMap.js:92"]
    F --> G["Optional Transmission Pass & Background\nWebGLRenderer.js:1806-1808"]
    G --> H["renderScene() -> renderObjects() -> renderObject()\nWebGLRenderer.js:2002-2209"]
    H --> I["renderBufferDirect()\nsetProgram + bindingStates.setup + gl.draw* :1211-1369"]
    I --> J["MSAA Resolve / Mipmaps / Output Blit\nWebGLRenderer.js:1818-1836"]
```

### Step-by-Step Trace (`src/renderers/WebGLRenderer.js`)

1. **Entry Guards & Internal HDR Output Target (`1652–1675`)**
   - `this.render` validates `camera.isCamera`, aborts early on WebGL context loss (`1661`), notifies any attached `_nodesHandler`, and optionally binds an internal `HalfFloatType` output render target (`output.begin(...)`, `1674`) when post-render tone-mapping/compositing is active.

2. **World Matrix Propagation (`1678–1682`)**
   - `if ( scene.matrixWorldAutoUpdate === true ) scene.updateMatrixWorld()` walks the entire object hierarchy top-down, recomputing dirty local matrices (`position`, `quaternion`, `scale`) and multiplying parent `matrixWorld` into child `matrixWorld`.
   - Detached cameras (`camera.parent === null`) also update `camera.matrixWorld` and `camera.matrixWorldInverse` (`1682`), then `scene.onBeforeRender(...)` fires (`1693`).

3. **Render State, Frustum, and Render List Stack (`1695–1721`)**
   - `WebGLRenderer` maintains stacks (`renderStateStack`, `renderListStack`) so nested renders (e.g., reflection probes, transmission passes, portals) do not clobber the outer frame state.
   - `_projScreenMatrix.multiplyMatrices( camera.projectionMatrix, camera.matrixWorldInverse )` (`1701`) feeds `_frustum.setFromProjectionMatrix( _projScreenMatrix, WebGLCoordinateSystem, camera.reversedDepth )` (`1709`), extracting the 6 frustum clipping planes.
   - `currentRenderList = renderLists.get( scene, renderListStack.length )` is reset with `.init()` (`1716–1719`), reusing pre-allocated item objects to keep per-frame GC allocations near zero.

4. **Scene Traversal & Frustum Culling (`projectObject`, `1884–2000`)**
   - Invoked at line `1735`: `projectObject( scene, camera, 0, _this.sortObjects )`.
   - Skips subtrees where `object.visible === false` (`1886`) and filters drawables via bitmask `object.layers.test( camera.layers )` (`1888`).
   - Collects lights and shadow casters into `currentRenderState` (`pushLight` / `pushShadow`, `1900–1909`), updates `LOD` nodes (`1896–1899`), and tests bounding spheres against `_frustum` (`! object.frustumCulled || object.intersectsFrustum( frustum )`, `1914` & `1938`).
   - For every visible `Mesh`, `Line`, `Points`, or `Sprite`:
     - Calls `objects.update( object )` (`1923`, `1940`), which lazily uploads dirty `BufferGeometry` attribute buffers to WebGL VBOs once per frame.
     - Computes clip-space depth `_vector4.z` from the bounding sphere center (`1943–1961`) for sorting.
     - Splits multi-material meshes by `geometry.groups` (`1963–1978`) and pushes each drawable into `currentRenderList.push(...)` (`1974`, `1982`).

5. **Opaque / Transmissive / Transparent Bucketing & Sorting (`1737–1744`, `src/renderers/webgl/WebGLRenderLists.js`)**
   - `WebGLRenderList.push()` (`WebGLRenderLists.js:122`) routes each item into one of three arrays: `opaque`, `transmissive`, or `transparent`.
   - `WebGLRenderList.sort()` (`WebGLRenderLists.js:166–170`) applies:
     - `painterSortStable` (`WebGLRenderLists.js:1–29`) to `opaque`: sorts by `groupOrder` -> `renderOrder` -> `material.id` -> `materialVariant` (instanced/skinned bitmask, `73–80`) -> **front-to-back `z`** (maximizing early-Z GPU rejection while minimizing shader program switches).
     - `reversePainterSortStable` (`WebGLRenderLists.js:31–51`) to `transmissive` and `transparent`: sorts **back-to-front (`b.z - a.z`)** for correct alpha blending.

6. **Shadow Map Pass (`1759–1763`, `src/renderers/webgl/WebGLShadowMap.js`)**
   - `shadowMap.render( shadowsArray, scene, camera )` (`WebGLShadowMap.js:92`) renders depth (or point-light cube distance) maps for every shadow-casting light using internal `MeshDepthMaterial` / `MeshDistanceMaterial` (`44–45`) with `NoBlending` (`113`), flipped `shadowSide` face culling (`51`), and optional two-pass VSM separable blur (`53–69`).

7. **Transmission Pre-Pass, Background & `renderScene` (`1771–1814`, `2002–2209`)**
   - If `transmissiveObjects.length > 0`, `renderTransmissionPass()` (`2026–2150`) renders the opaque scene into a mipmapped `HalfFloatType` offscreen target (with tone mapping temporarily disabled, `2088–2089`) so refractive materials can sample roughness-blurred background mip levels.
   - `background.render( scene )` (`1808`) clears/draws the skybox or solid color.
   - `renderScene()` (`2002–2024`) updates view-space light directions (`setupLightsView`, `2006`) and draws `opaque`, `transmissive`, and `transparent` lists in order (`2012–2014`) via `renderObjects()` (`2152–2177`) -> `renderObject()` (`2179–2209`).
   - Inside `renderObject()`:
     - Computes `object.modelViewMatrix` (`2184`) and `object.normalMatrix` (`2185`).
     - Handles `DoubleSide` transparent meshes in two passes (`BackSide` then `FrontSide`, `2189–2200`) unless `material.forceSinglePass` is set.
     - Calls `_this.renderBufferDirect(...)` (`2193`, `2197`, `2203`).

8. **GLSL Program Compilation, Uniform Caching, VAO Binding & GPU Draw (`1211–1369`, `2407–2715`)**
   - `renderBufferDirect()` calls `setProgram()` (`1217` -> `2407`):
     - Checks `material.version` and structural shader permutation flags (light counts, `InstancedMesh`, `SkinnedMesh`, `BatchedMesh`, envMap, fog, clipping planes, morph targets, color space / tone mapping, `2464–2571`).
     - When a new variant is needed, `getProgram()` (`2221`) builds a deterministic cache key via `WebGLPrograms.getProgramCacheKey()` (`src/renderers/webgl/WebGLPrograms.js:409`) and fetches or compiles a shared `WebGLProgram` via `acquireProgram()` (`WebGLPrograms.js:638–657`).
     - `state.useProgram( program.program )` (`2598`) skips redundant `gl.useProgram` calls; dirty flags (`refreshProgram`, `refreshMaterial`, `refreshLights`, `2591–2672`) avoid re-uploading unchanged camera, light, or material uniforms. Shadow samplers are bound first (`2675–2702`) to prevent texture-unit starvation.
   - `state.setMaterial( material, frontFaceCW )` (`1219`) sets blend mode, depth test/write, polygon offset, and winding (accounting for negative-scale mirror matrices via `determinantAffine() < 0`, `1215`).
   - `bindingStates.setup( object, material, program, geometry, index )` (`1269` -> `src/renderers/webgl/WebGLBindingStates.js:13–50`) looks up or creates a cached WebGL2 **Vertex Array Object (VAO)** keyed by `[geometry.id][objectId][program.id][wireframe]` (`70–115`), binds it via `gl.bindVertexArray( vao )` (`58–62`), and only re-runs `setupVertexAttributes()` when attributes or index buffers changed (`36–48`).
   - Finally, `renderBufferDirect()` picks `indexedBufferRenderer` (if `geometry.index !== null`) or `bufferRenderer` (`1272–1281`), sets the GL topology (`TRIANGLES`, `LINES`, `POINTS`, `1285–1328`), and executes the hardware draw call (`1330–1367`):
     - Standard indexed mesh -> `WebGLIndexedBufferRenderer.render()` (`src/renderers/webgl/WebGLIndexedBufferRenderer.js:22`): `gl.drawElements( mode, count, type, start * bytesPerElement )`
     - Instanced indexed mesh -> `gl.drawElementsInstanced(...)` (`WebGLIndexedBufferRenderer.js:32`)
     - Non-indexed / instanced non-indexed -> `gl.drawArrays(...)` / `gl.drawArraysInstanced(...)` (`src/renderers/webgl/WebGLBufferRenderer.js:13,23`)
     - `BatchedMesh` -> `multiDrawElementsWEBGL` / `multiDrawArraysWEBGL` (when `WEBGL_multi_draw` is available)

---

## 2. Anatomy of a Single Frame in `WebGPURenderer` & TSL

`WebGPURenderer` (`src/renderers/webgpu/WebGPURenderer.js:32–120`) is a thin subclass of the backend-agnostic `Renderer` (`src/renderers/common/Renderer.js`). By default it selects `WebGPUBackend` and falls back cleanly to `WebGLBackend` (WebGL 2) when WebGPU is unavailable (`WebGPURenderer.js:76–94`), installs `StandardNodeLibrary` (`105`), and requires `await renderer.init()` before the first `render()` call.

```mermaid
flowchart LR
    subgraph CPU["Renderer._renderScene() (src/renderers/common/Renderer.js:2051)"]
        A["lighting.beginRender()\nupdateMatrixWorld()"] --> B["StandardDrawingPipeline.project()\n& renderList.sort() :2209-2217"]
        B --> C["backend.beginRender(renderContext)\nWebGPUBackend.js:899"]
    end
    subgraph OBJ["_renderObjectDirect() (Renderer.js:4205)"]
        D["RenderObject Cache\n_objects.get() :4207"] --> E["Nodes / Geometries /\nBindGroup Updates :4223-4240"]
        E --> F["Pipelines.updateForRender()\nNodeBuilder -> WGSLNodeBuilder"]
        F --> G["backend.draw(renderObject)\nGPURenderPassEncoder.draw*()"]
    end
    subgraph POST["RenderPipeline & PassNode MRT"]
        H["pass(scene, camera).setMRT(...)\nPassNode.js:612, 884"] --> I["CinematicGI / Post TSL Graph\nLinear HalfFloat HDR"]
        I --> J["renderOutput() QuadMesh\nRenderPipeline.js:141, 209"]
    end
    C --> D
    G --> H
```

### A. Single-Frame Execution (`src/renderers/common/Renderer.js`)

1. **`render( scene, camera )` (`1881–1893`)** asserts `_initialized === true` and delegates to `_renderScene( scene, camera, useFrameBufferTarget = true )` (`2051–2338`).
2. **Deferred Output Conversion (`1948–2040`, `2065`, `2317–2323`):** Unlike `WebGLRenderer` (which historically injected tone mapping into every material fragment shader), `Renderer._getFrameBufferTarget()` allocates an internal linear `HalfFloatType` render target when tone mapping or output color-space conversion is active. The scene renders strictly in linear working space, and `_renderOutput( renderTarget )` performs tone mapping and sRGB conversion in a single final fullscreen pass.
3. **Scene Projection & Sorting (`2158–2217`):** Updates world matrices (`2158`), camera (`2160`), clipping context (`2193–2194`), runs `this.drawingPipeline.project( scene, camera, 0, renderList, renderContext.clippingContext )` (`2209` -> `src/renderers/common/StandardDrawingPipeline.js:182`), and sorts `renderList` (`2213–2217`).
4. **Render Pass Encoding (`2282–2301`):**
   - `this.backend.beginRender( renderContext )` (`2283` -> `src/renderers/webgpu/WebGPUBackend.js:899`) opens the `GPUCommandEncoder` / `GPURenderPassEncoder` with the active color, MRT, and depth/stencil attachments.
   - Processes `bundles`, `opaque`, and `transparent` lists (`2295–2297`) via `_renderObjects()` (`3804`) -> `_renderObjectDirect()` (`4205–4259`).
   - Inside `_renderObjectDirect()`:
     - Looks up a persistent `RenderObject` (`4207`) representing the unique `(object, material, scene, camera, lightsNode, renderContext, clippingContext, passId)` combination.
     - Evaluates `this._nodes.needsRefresh( renderObject )` (`4223`):
       - `FULL` (`4225–4233`): updates `NodeUpdateType.OBJECT`/`RENDER`/`FRAME` nodes, vertex buffers (`_geometries.updateForRender`), uniform buffers, and WebGPU `GPUBindGroup`s (`_bindings.updateForRender`).
       - `SHARED` (`4234–4240`): updates only shared frame/camera uniforms and shared bind groups.
     - Calls `this._pipelines.updateForRender( renderObject )` (`4243`), which compiles or fetches the cached `GPURenderPipeline`.
     - If ready (`4247`), executes `this.backend.draw( renderObject, this.info )` (`4249` -> `WebGPUBackend.js:2287`, `_draw` at `2088`, binding pipeline, bind groups, vertex/index buffers, and issuing `passEncoderGPU.draw` / `drawIndexed`), followed by `_nodes.updateAfter( renderObject )` (`4251`).
   - `this.backend.finishRender( renderContext )` (`2301` -> `WebGPUBackend.js:1448`) ends the pass and submits GPU commands.

### B. How TSL Compiles to WGSL (`NodeBuilder` -> `WGSLNodeBuilder`)

When `Pipelines` encounters a material/render-context pair not yet cached, `WebGPUBackend.createNodeBuilder( object, renderer )` (`src/renderers/webgpu/WebGPUBackend.js:2733–2735`) instantiates `WGSLNodeBuilder` (`src/renderers/webgpu/nodes/WGSLNodeBuilder.js:307`), a subclass of `NodeBuilder` (`src/nodes/core/NodeBuilder.js`).

`NodeBuilder.build()` (`src/nodes/core/NodeBuilder.js:4035–4091`) compiles the declarative TSL node DAG in **four explicit stages** (defined in `src/nodes/core/constants.js:67–69`):

1. **`setup`**: Each node expands high-level abstractions (e.g., PBR lighting models, normal unpacking, `Fn()` lambdas, MRT outputs) into primitive math, uniform, attribute, and texture nodes.
2. **`analyze`**: Crucially, `NodeBuilder` analyzes **`fragment` before `vertex`** (`NodeBuilder.js:4053–4055`). This allows the vertex stage to emit *only* the `@location(n)` varyings actually consumed by the fragment shader, automatically dead-stripping unused attributes and interpolants.
3. **`generate`**: Walks `flowNodes` for each stage, assigning temporary SSA-like variables, deduplicating shared sub-expressions via `NodeCache`, and recording uniform/texture bindings.
4. **`buildCode()` (`WGSLNodeBuilder.js:2526–2634`)**:
   - Calls `this.sortBindingGroups()` (`2530`) to pack uniforms, samplers, and textures into deterministic `@group(g) @binding(b)` layouts.
   - Emits either a single-target `OutputStruct { @location(0) color }` (`2594–2604`) or a multi-location MRT `OutputStruct` when `outputNode.isOutputStructNode === true` (`2558`, `2585–2591`).
   - Produces final WGSL strings in `this.vertexShader` and `this.fragmentShader` (`2622–2623`) — or `this.computeShader` for compute nodes (`2630`) — which `WebGPUBackend.createRenderPipeline()` (`WebGPUBackend.js:2781–2783`) hands to `device.createShaderModule()` and `device.createRenderPipeline()`.

### C. `RenderPipeline`, `pass( scene, camera )`, and MRT Layout

In WebGPU, post-processing and screen-space GI are expressed as a single TSL node graph hosted by `RenderPipeline` (`src/renderers/common/RenderPipeline.js:22–286`):

- `RenderPipeline._updateContext()` (`190–225`) attaches `outputNode` (wrapped in `renderOutput( outputNode, toneMapping, outputColorSpace, dithering )` when `outputColorTransform === true`, `207–210`) onto a fullscreen `QuadMesh` (`97`).
- Calling `renderPipeline.render()` (`141–174`) temporarily sets `renderer.toneMapping = NoToneMapping` and `renderer.outputColorSpace = ColorManagement.workingColorSpace` (`153–155`), then renders the fullscreen quad (`162`).
- During `_nodes.updateBefore()`, any `PassNode` created with `pass( scene, camera, options )` (`src/nodes/display/PassNode.js:195,1198`) executes its own nested `renderer.render( scene, camera )` (`PassNode.js:884–976`) with its attached `MRTNode` (`setMRT`, `612`, `946`), populating GPU textures accessed downstream via `scenePass.getTextureNode( name )` (`726`).
- **Respecting WebGPU's 32-byte/pixel MRT limit:** In `CinematicGI.buildOutputNode()` (`examples/jsm/lighting/CinematicGI.js:512–547`), Rusty3JS packs all 6 G-buffer attachments tightly to stay strictly within WebGPU's default `maxColorAttachmentBytesPerSample = 32`:
  - `output` (`rgba16f`: 8 B) + `diffuseColor` (`rgba16f`: 8 B) + packed view `normal` (`rgba8`: 4 B) + `metalness` (`r8`: 1 B) + `roughness` (`r8`: 1 B) + `velocity` (`rg16f`: 4 B) = **26 bytes <= 32 bytes**, plus hardware `depth` texture.

### D. Intel UHD / D3D12 WebGPU Engineering Invariants

Real hardware testing on Intel UHD Graphics (D3D12/Dawn backend on Windows) uncovered two subtle failure modes that Rusty3JS enforces across all TSL shaders and pipelines:

1. **Zero-`pow(0, y)` NaN Guards:** Per the WGSL specification, `pow(x, y)` is indeterminate when `x <= 0`. DXC compiles `pow(x, y)` to `exp2(y * log2(x))`, so `pow(0.0, y)` emits `NaN` on Intel UHD — and a single NaN pixel propagates across `SVGF` bilateral blurs, bloom pyramids, and `OfflineAccumulatorWebGPU` additive frames into permanent black/white tiles. Rusty3JS guards every `pow()` and coverage division:
   - `CinematicGI.js:746–749`: clamps `safeAO = max( finalAO.clamp(), float( 0.001 ) )` and exponent `max( _aoIntensityUniform, float( 0.001 ) )` before `pow()`.
   - `CinePostNode.js:202–211`: ASC CDL power clamps `safeSop = max( sop, vec3( 1e-6 ) )` prior to `pow( safeSop, safePower )` and uses `.select()` to restore exact `0.0` blacks.
   - `CinematicGI.js:708–715`: `SSRNode` SVGF denoising uses `coverage: false` on premultiplied reflected radiance to eliminate divide-by-zero NaN halos at miss boundaries.
2. **LTC Lookup Tables for WebGPU Area Lights (`initWebGPURectAreaLights()`):** Under `WebGPURenderer`, `RectAreaLight` requires Linearly Transformed Cosines (LTC) lookup textures registered via `RectAreaLightNode.setLTC( RectAreaLightTexturesLib.init() )` before pipeline compilation. Rusty3JS provides the idempotent helper `initWebGPURectAreaLights()` (`examples/jsm/cine/CineWebGPU.js:12–23`), and `CinemaPipeline` calls it automatically in its constructor (`examples/jsm/cine/CinemaPipeline.js:34–43, 199`).

---

## 3. Why Offline Three.js Video Was Slow (Measured Reality)

Before adding a single rendering feature, we profiled real headless Three.js animation pipelines (`explainer-studio` at `1080×1920` and `greybox-three` at `720×1280` @ 30 fps) on an **Intel Core i5-12450H / Intel UHD Graphics** laptop.

### The Profiling Discovery

**78–84% of total render wall time was NOT spent in Three.js or JavaScript at all** — it was spent moving pixels out of the browser and compressing them on the CPU:

1. `canvas.toDataURL( 'image/jpeg' )` / `Page.captureScreenshot` stalled the GPU pipeline for a synchronous CPU readback and single-threaded JPEG encode.
2. Chrome DevTools Protocol (CDP) serialized every frame as a large **Base64 JSON string** across a WebSocket.
3. Node decoded Base64 and piped JPEGs into CPU-bound **`libx264`**.
4. We also tested raw uncompressed RGBA over localhost HTTP — it ran at **`1.5 fps`** (442 MB/s IPC/TCP/pipe saturation).

That ruled out speculative Rust/WASM rewrites of Three.js math/scene loops: making Three.js `10×` faster on CPU would barely move a pipeline spending 80%+ of every frame on readback + CDP + software H.264.

### The Rusty3JS Capture Architecture

Rusty3JS replaces the entire readback/CDP/x264 chain with a zero-copy GPU-to-hardware-encoder pipeline split across `WebCodecsRecorder` (`examples/jsm/offline/WebCodecsRecorder.js`) and `CaptureServer` (`examples/jsm/offline/CaptureServer.js`):

1. **Pre-render backpressure (`WebCodecsRecorder.waitForQueue()`, `211–248`):** Awaits `encodeQueueSize < maxQueueSize` *before* calling `renderer.render(...)` — never between `render()` and `new VideoFrame( canvas )`, which would allow the WebGPU compositor to invalidate or clear the swapchain texture.
2. **Synchronous GPU-direct frame grab (`WebCodecsRecorder.captureFrameSync()`, `257–288`):** Immediately constructs `new VideoFrame( canvas, { timestamp, duration } )` and feeds Chromium's hardware H.264/HEVC `VideoEncoder` (`avc1.640033`, `avc: { format: 'annexb' }`, `latencyMode: 'quality'`, `hardwareAcceleration: 'prefer-hardware'`, `112–136`), then closes the `VideoFrame` synchronously.
3. **2 MB Ordered Binary Batching + `TCP_NODELAY` (`WebCodecsRecorder._flushBatch()`, `378–430`; `CaptureServer`, `276–348`):** Encoded Annex-B NAL units are coalesced into 2 MB chunks (`batchBytes = 2_097_152`) and posted sequentially (`x-seq: 0, 1, ...`) to `http://127.0.0.1:<port>/ingest` with `sock.setNoDelay( true )` (`CaptureServer.js:335`), eliminating Windows loopback delayed-ACK stalls.
4. **Lossless Stream-Copy Remux (`remuxAnnexBToMp4()`, `CaptureServer.js:188–228`):** Streams the raw `.h264` file directly through `ffmpeg -c:v copy` (zero re-encoding!) with calibrated `h264_metadata` VUI tags (`tick_rate = fps * 2`, `colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1` for BT.709, exact `video_full_range_flag`, and `-video_track_timescale 15360` + `-movflags +faststart`) so multi-shot chunks concatenate losslessly via `ffmpeg -f concat -c copy` (`concatMp4Chunks()`, `238–271`).

### Measured Results (Intel Core i5-12450H · Intel UHD)

| Workload | Legacy (`toDataURL` JPEG + CDP + `libx264`) | Rusty3JS WebCodecs HW + `-c:v copy` | Result | Measured Fidelity |
|---|---:|---:|---:|---|
| `explainer-studio` WebGL `1080×1920` | 7.4 fps steady | **47.1 fps steady** (`2.5 s` / 120f) | **6.4× faster** | `41.82 dB` PSNR · `0.979` SSIM |
| `explainer-studio` WebGPU `1080×1920` | 3.5 fps steady | **10.3 fps steady** | **3.0× faster** | `42.80 dB` PSNR · `0.974` SSIM |
| `greybox-three` WebGL `720×1280` (720f) | 11.9 s wall (5 pages) | **102.1 fps steady · 10.9 s wall (1 page)** | **5× less RAM** | `42.77 dB` PSNR · `0.995` SSIM |
| Benchmark v2 WebGPU `1280×720` (45f) | — | **83.2 fps steady** (`12.02 ms/f`) | `1.94 s` wall | `yuv420p`, `tv`, `bt709`, `30/1` |
| Benchmark v2 WebGPU `1080×1920` (45f) | — | **59.2 fps steady** (`16.90 ms/f`) | `1.99 s` wall | `yuv420p`, `tv`, `bt709`, `30/1` |

---

## 4. Rusty3JS Offline Studio Architecture (The 9 Subpaths)

Every Rusty3JS subsystem is designed as a **pure deterministic function of `(frameIndex, subSampleIndex)`** — there are no hidden `Math.random()` calls or wall-clock `Date.now()` deltas in simulation, camera shake, particles, lip-sync, or sampling. Seeking to frame `147` in any chunk or process produces bit-for-bit identical scene state.

```mermaid
flowchart TB
    T["Deterministic Clock\n(frameIndex, subSampleIndex) -> (timeSeconds, frameFloat, sample)"]

    subgraph WORLD["Scene & World Layer"]
        S1["rusty3js/scene\nMovieBlueprint · InteriorDecorator · ExteriorDecorator\nArchitecturalKit · TerrainGenerator · StudioPropKit\nSceneLayerStack · ProceduralScatter · KitPlacement"]
        S2["rusty3js/mograph\nCloner + Effectors · TitleCard3D · KineticText3D\nBarChart3D · Callout3D · ProgressArc3D · AnimatedSplineTube"]
        S3["rusty3js/fx\nDeterministicParticles · AudioReactiveDriver · MotionRibbon"]
    end

    subgraph PERF["Performance & Rigging Layer"]
        A1["rusty3js/animation\nSequencer · DialogueChoreographer · StylizedCharacterBuilder\nFacialRig (ARKit 52) · LipSync · WalkCycleGenerator · PoseLibrary\nIKRig · Constraints · SpringChain (240 Hz) · CrowdDirector · TimeRemapper"]
    end

    subgraph LOOK["Optics, Lighting, GI & Stylized Look Layer"]
        C1["rusty3js/cine\nCineCamera · CameraRig · CameraBlockingRig (180-deg)\nLensPresetLibrary · StudioLightRig · LookPresets · CubeLUTLoader\nAutoExposureController · Storyboarder · ColorGradingScopes"]
        C2["rusty3js/cine/webgpu\nCinemaPipeline · CinematicGI (MRT GTAO+SSGI+Fresnel SSR+SVGF+VXGI)\nPCSSShadowNode · AOVPipeline · PhysicalSky · VolumetricClouds/Fog\nSunShafts · BokehDoF · AnamorphicFlare · LensEffects · CinePost · LUTPost\n14 Studio PBR + Water/Cloth/Foliage/Glass/Hologram/Triplanar TSL"]
        ST["rusty3js/stylized\nSeparableSSSNode · StylizedToonNodeMaterial\nhalftoneShadow · crossHatchShadow · inkOutline · CurvatureMask"]
    end

    subgraph CAPTURE["Offline MRQ & Hardware Video Capture Layer"]
        O1["rusty3js/offline & rusty3js/offline/webgpu\nOfflineAccumulator / OfflineAccumulatorWebGPU (Halton/R2 MRQ)\nWebCodecsRecorder -> CaptureServer (TCP_NODELAY + ffmpeg -c:v copy)\nHeadlessRunner · ShotManifest · RenderQueue · EXRSequenceWriter\nAudioTrackMuxer · CaptionBurner · FrameQualityMetrics · RenderProfiler"]
    end

    T --> WORLD
    T --> PERF
    WORLD --> LOOK
    PERF --> LOOK
    LOOK --> CAPTURE
```

### Key Architectural Mechanics

1. **Linear-HDR MRQ Multi-Sample Accumulation (`OfflineAccumulatorWebGPU`, `examples/jsm/offline/OfflineAccumulatorWebGPU.js:43–310`):**
   - `buildSampleSchedule()` (`examples/jsm/offline/Sampling.js`) generates deterministic `N_temporal × N_spatial` sub-samples per frame using **R2 quasi-random** and **Halton** low-discrepancy sequences, Blackman-Harris / Gaussian / Box pixel reconstruction weights, concentric or N-bladed polygonal aperture samples, and shutter-curve weights.
   - For each sub-sample, `applyCameraJitter()` (`OfflineAccumulator.js:93–150`) applies sub-pixel frustum shift + exact thin-lens off-axis aperture shift so points on `z = -focusDistance` stay tack-sharp while foreground/background defocuses optically.
   - Sub-samples render with `renderer.toneMapping = NoToneMapping` into `_sampleTarget` (`HalfFloatType`) and accumulate via custom `AddEquation / OneFactor / OneFactor` blending weighted by `sample.weight` into `_accumTarget` (`109–124`, `273–278`).
   - Once all `N` samples finish, `_renderResolve()` (`152–183`) runs optional `postNode` + `renderOutput(...)` once straight into the WebGPU canvas (`renderFrameSync()` performs zero microtask yields so `WebCodecsRecorder.captureFrameSync()` grabs the exact swapchain frame).

2. **MRT Hybrid GI (`CinematicGI`, `examples/jsm/lighting/CinematicGI.js:498–817`):**
   - Renders a single 26-byte MRT `PassNode` (`output`, `diffuseColor`, packed `normal`, `metalness`, `roughness`, `velocity`, + `depth`), feeding `GTAONode`, `SSGINode`, optional `VXGINode`, and stochastic `SSRNode`, then denoises diffuse GI+AO and premultiplied SSR through `DenoiseNode` (SVGF).
   - Specular SSR compositing (`761–792`) evaluates **Lagarde roughness-aware Schlick Fresnel** (`F0 = mix(0.04, albedo, metalness)`, `fresnelMax = max(1 - roughness, F0)`) with smooth roughness fade-out and luminance clamping so metallic/glossy surfaces reflect cleanly while matte walls remain firefly-free.
   - `notifyCameraCut()` (`825–855`) flushes all temporal history buffers on hard cuts so SVGF/SSGI never ghosts across shot boundaries.

3. **One-Call Unified Composer (`CinemaPipeline` / `createCinemaPipeline`, `examples/jsm/cine/CinemaPipeline.js:164–1136`):**
   - Auto-initializes WebGPU `RectAreaLight` LTC tables (`199`) and chains the complete linear-HDR -> display-referred pipeline in physically correct order:
     1. Base scene pass (`CinematicGI` or `pass( scene, camera )`)
     2. `VolumetricFogNode` (linear HDR, depth-aware)
     3. `ScreenSpaceSunShaftsNode` (linear HDR, depth-occluded radial crepuscular rays)
     4. `BokehDoFNode` (linear HDR, physical CoC Vogel-spiral bokeh)
     5. `AnamorphicFlareNode` (linear HDR streaks + ghosts)
     6. `LensEffectsNode` (Brown-Conrady distortion, lateral CA, veiling glare)
     7. `CinePostNode` (ASC CDL v1.2, black-toe split toning, halation, deterministic film grain, vignette)
     8. `renderOutput(...)` (AgX / ACES / Khronos PBR Neutral tone mapping + sRGB encoding)
     9. `LUTPostNode` (display-referred `.cube` / procedural 3D LUT applied *after* tone mapping, sharing live uniforms even under `OfflineAccumulatorWebGPU` resolve!).

4. **Declarative Film Compiler (`MovieBlueprint`, `examples/jsm/scene/MovieBlueprint.js`) & Film-Grammar Direction (`DialogueChoreographer` + `CameraBlockingRig`):**
   - `compileMovieBlueprint( json )` compiles a single JSON blueprint into a complete Three.js scene: an `InteriorDecorator` (5 studio sets) or `ExteriorDecorator` (4 outdoor worlds) stage, rigged `StylizedCharacterBuilder` cast, extra `StudioPropKit` props, a `DialogueChoreographer` (coordinating speaker lip-sync, ARKit 52-blendshape `FacialRig` emotions, smooth pose crossfades, auto-blink, breathing, and clamped `±40°` yaw / `±25°` pitch listener gaze tracking), a 180-degree line-of-action compliant `CameraBlockingRig` (10 standard cinema coverage shots: `MASTER_WIDE`, `TWO_SHOT`, `OTS_A_TO_B`, `OTS_B_TO_A`, `CU_A/B`, `MCU_A/B`, `LOW_HERO_A`, `HIGH_ESTABLISHING`), a `CineCamera`, and a validated `ShotManifest`.

---

## 5. Practical Recipes

### Recipe A — One-Call WebGPU Studio Pipeline (`createCinemaPipeline`)

```javascript
import * as THREE from 'rusty3js/webgpu';
import {
	CineCamera,
	StudioLightRig,
	createCinemaPipeline
} from 'rusty3js/cine/webgpu';

const renderer = new THREE.WebGPURenderer( { antialias: false } );
await renderer.init();
renderer.setSize( 1280, 720, false );
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.AgXToneMapping;

const scene = new THREE.Scene();
const camera = new CineCamera( { preset: 'FULL_FRAME', focalLength: 50, fStop: 2.0, focusDistance: 3.2 } );
camera.position.set( 0, 1.55, 3.2 );
camera.lookAt( 0, 1.35, 0 );

const lightRig = new StudioLightRig( { preset: 'THREE_POINT' } );
scene.add( lightRig );

// Auto-initializes RectAreaLight LTC tables and wires GI + DoF + CinePost + 3D LUT + MRQ accumulator
const pipeline = createCinemaPipeline( renderer, scene, camera, {
	gi: 'studio',
	sunShafts: { intensity: 0.35 },
	bokehDoF: { maxBlur: 10 },
	anamorphicFlare: true,
	cinePost: true,
	lut: 'KODAK_2383',
	look: 'PIXAR_WARM',
	lens: 'COOKE_S4_50',
	lightRig,
	accumulator: { temporalSamples: 2, spatialSamples: 4, fps: 30, shutterAngle: 180 }
} );

// Deterministic synchronous render for frame f (ready for WebCodecsRecorder.captureFrameSync)
pipeline.renderFrame( 0, ( timeSeconds ) => {
	// Evaluate pure-time animation / Sequencer at timeSeconds
} );
```

### Recipe B — JSON-to-Cinema `MovieBlueprint` Compilation

```javascript
import * as THREE from 'rusty3js/webgpu';
import { compileMovieBlueprint } from 'rusty3js/scene';
import { createCinemaPipeline, applyStudioMaterialsByRole } from 'rusty3js/cine/webgpu';

const blueprint = await ( await fetch( '/examples/rusty3js_sample_blueprint.json' ) ).json();
const movie = compileMovieBlueprint( blueprint );

// Optional: upgrade tagged procedural set geometry to WebGPU TSL PBR studio materials
applyStudioMaterialsByRole( movie.scene, [
	{ match: /^floor$/i, preset: 'WOOD_WALNUT' },
	{ match: /^wall$/i, preset: 'PLASTER_COOL' },
	{ match: /^metal$/i, preset: 'BRUSHED_GOLD' }
] );

const renderer = new THREE.WebGPURenderer( { antialias: false } );
await renderer.init();
renderer.setSize( blueprint.width, blueprint.height, false );
renderer.toneMapping = THREE.AgXToneMapping;

const pipeline = createCinemaPipeline( renderer, movie.scene, movie.camera, {
	gi: 'studio',
	bokehDoF: true,
	cinePost: true,
	look: blueprint.look,
	lens: blueprint.lens,
	lut: blueprint.lut
} );

// Seek and render any frame deterministically; notifies GI automatically on shot cuts
let lastShotId = null;
for ( let f = 0; f < movie.totalFrames; f ++ ) {
	const state = movie.evaluateFrame( f );
	if ( state.shot && state.shot.id !== lastShotId ) {
		pipeline.notifyCameraCut();
		lastShotId = state.shot.id;
	}
	pipeline.renderFrame( f );
}
```

Or render any `MovieBlueprint` JSON end-to-end from the command line (including optional synthesized soundtrack muxing and ASS/karaoke captions):

```sh
node bin/rusty3js-render.mjs blueprint examples/rusty3js_sample_blueprint.json out/blueprint.mp4 --samples 4 --with-audio --with-captions --root .
```

### Recipe C — Upgrading an Existing WebGL/WebGPU Page to WebCodecs HW Capture

Works drop-in for `explainer-studio`, `greybox-three`, or any deterministic Three.js page driven by `rusty3js-render` (`examples/jsm/offline/HeadlessRunner.js`):

**1. In the browser page**, expose `window.__rusty3js` (or use `WebCodecsRecorder` directly):

```javascript
import { WebCodecsRecorder } from 'rusty3js/offline';

// Option 1: Let `rusty3js-render` drive capture automatically via window.__rusty3js
window.__rusty3js = {
	width: 1080,
	height: 1920,
	fps: 30,
	canvas: renderer.domElement,
	prepareFrame( frameIndex ) {
		// Optional async asset/shot pre-load (runs BEFORE backpressure wait)
	},
	renderFrameSync( frameIndex ) {
		// MUST be synchronous — zero awaits between render() and swapchain grab!
		updateSceneAtFrame( frameIndex );
		renderer.render( scene, camera );
		return isCameraCutFrame( frameIndex ); // returning true forces an IDR keyframe
	}
};

// Option 2: Drive WebCodecsRecorder directly against a local CaptureServer ingest URL
const recorder = new WebCodecsRecorder( {
	canvas: renderer.domElement,
	width: 1080,
	height: 1920,
	fps: 30,
	bitrate: 25_000_000,
	ingestUrl: 'http://127.0.0.1:45678/ingest'
} );

await recorder.recordFrames( {
	startFrame: 0,
	count: 120,
	renderFrameSync: ( f ) => {
		updateSceneAtFrame( f );
		renderer.render( scene, camera );
		return f === 60; // force keyframe on cut
	}
} );
```

**2. On Node / CLI**, capture directly to BT.709 MP4 via GPU hardware H.264 + lossless `-c:v copy`:

```sh
# WebGPU page (default) or add --webgl for WebGLRenderer pages like explainer-studio / greybox-three
node bin/rusty3js-render.mjs video /path/to/scene.html out/video.mp4 --from 0 --to 119 --root . --webgl

# Verify output streams, BT.709 VUI tags, exposure, and frame quality
node bin/rusty3js-qa.mjs check out/video.mp4 --min-fps 30 --require-bt709
```
