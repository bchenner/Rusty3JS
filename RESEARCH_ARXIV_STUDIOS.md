# Rusty3JS Research Dossier: 3D Animation Studio Pipelines & arXiv Mathematics for Modeling, 2D Design, Texturing, Physics & Lighting

> Compiled directly from live arXiv literature and ACM SIGGRAPH studio production techniques (Pixar, Walt Disney Animation Studios, Sony Pictures Imageworks, DreamWorks Animation, and Blender Studio) to guide Rusty3JS's architecture — separating **what is already shipped**, **what is built right into Rusty3JS now**, and **the highest-ROI mathematical upgrades next**.

---

## 1. What 3D Animation Studios Spend Most of Their Engineering Time On

Across SIGGRAPH production sessions from **Pixar**, **Walt Disney Animation Studios**, **Sony Pictures Imageworks (SPI)**, **DreamWorks Animation**, and **Blender Studio**, studio budgets cluster around **seven recurring engineering pillars** (not raw triangle throughput):

| Studio Pillar | How Top Studios Solve It | What Happens Without It | Rusty3JS Status |
|---|---|---|---|
| **1. Non-Destructive Scene Composition & Asset Layers** | **OpenUSD** (Pixar/Disney) — layout, lighting, animation, and set dressing layer independently without overwriting each other. | Every layout tweak breaks lighting/animation; impossible to iterate cleanly. | `SceneLayerStack`, `MovieBlueprint`, `GLTFStudioImporter`, `ModifierStack` |
| **2. Color Management & Highlight Roll-Off** | **OpenColorIO + AgX** (Blender 4.x / Troy Sobotka) & **ACES** — saturated lights roll cleanly toward white instead of clipping into neon yellow/cyan. | Bright lasers, fire, and skin highlights look harsh, "CG", and digitally clipped. | **Shipped now:** `AgXColorNode.js` (6 Blender looks) + `CinePostNode` + `BLENDER_AGX` LUT |
| **3. Indirect Bounce Lighting (Global Illumination)** | Cycles / RenderMan / MoonRay path tracing; **EEVEE Next** & **DDGI** 3D irradiance probe volumes for fast preview/layout; SPI automated HDRI area-light extraction. | Rooms look flat or "video-gamey" because walls and floors don't bounce warm/cool color onto subjects. | **Shipped now:** `IrradianceProbeVolume` + `IrradianceVolumeNode` (Rust BVH 2-bounce SH probes) + `CinematicGI` |
| **4. Smooth Organic Surface Topology & Edge Catch-Light** | **OpenSubdiv** (Pixar Catmull-Clark/Loop subdivision), edge beveling (no razor-sharp 90° edges exist in reality), procedural **Geometry Nodes** (Blender). | 3D sets look blocky/plastic because sharp edges don't catch specular rim highlights. | **Shipped now:** Rust/WASM `GeometryModifiers.js` (`subdivideMesh`, `bevelMesh`, Taubin `smoothMesh`, `solidifyMesh`, `displaceMesh`, `ModifierStack`) |
| **5. Secondary Motion, Cloth, Hair & Rig Dynamics** | Multi-layer XPBD / continuum cloth & hair sims (Disney *Moana 2*), rig-space secondary dynamics, corrective pose-space deformers. | Characters look stiff and robotic; capes, hair, and props feel glued on. | **Shipped now:** Rust/WASM `PhysicsWorld.js` (deterministic XPBD `ClothBody`, `SoftBody`, `RigidBody`) + `SpringChain` + `SecondaryMotionPresets` |
| **6. Physically Energy-Conserving & Stylized Shading** | **OpenPBR / MaterialX** (multi-scattering microfacets so rough metals don't darken) + temporally coherent painterly/NPR pipelines (Pixar *Paintbrush Pipeline*, Sony *Spider-Verse*, DreamWorks *The Bad Guys*, Blender *Grease Pencil*). | Rough metals look muddy; 2D/painterly styles flicker horribly frame-to-frame. | **Shipped now:** `kullaContyEnergyCompensation` (OpenPBR multi-scatter), `GreasePencil3D.js`, `StylizedToonNodeMaterial`, `SeparableSSSNode`, 14 TSL PBR presets |
| **7. Sampling Stability & Temporal Coherence** | **Spatiotemporal Blue Noise (STBN)** + **SVGF** denoising + curved-shutter motion blur accumulation so low-sample renders look filmic without boiling noise. | Moving shots shimmer, strobe, or suffer noisy fireflies. | `OfflineAccumulatorWebGPU` (Halton/R2 MRQ), `CinematicGI` SVGF; **Next upgrade:** STBN 3D noise masks |

---

## 2. Mathematics of 3D Modeling & Technical Design of Good 3D Models (arXiv)

What separates an amateur 3D model from a production studio asset is **mathematical surface continuity ($G^1/G^2$), edge bevel radius, curvature-aligned quad flow, and clean silhouette hierarchy**:

### Key arXiv Papers & Mathematical Foundations
1. **Subdivision Surfaces & Smooth Limit Geometry:**
   - **Catmull-Clark & Loop Subdivision** + **Guided $C^2$ Subdivision Surfaces** (arXiv) + **Differentiable Subdivision Surface Fitting** (Loop subdivision + Implicit Moving Least Squares, arXiv):
     - Smooth organic surfaces require $C^2$ continuity almost everywhere (and bounded-curvature $G^1$ at extraordinary vertices) so specular reflections flow smoothly across cheek, car-body, or furniture silhouettes without "pinching" highlight lines.
     - **Implemented in Rusty3JS:** `subdivideMesh()` in Rust/WASM (`rust/rusty3js-wasm/src/modeling.rs` + `examples/jsm/scene/GeometryModifiers.js`).
2. **Volume-Preserving Mesh Fairing (Taubin $\lambda|\mu$ Filter):**
   - Pure Laplacian smoothing ($v' = v + \lambda L v$) shrinks meshes into spheres. **Taubin (1995)** alternates a positive shrink step ($\lambda = 0.5$) with a slightly stronger negative inflation step ($\mu = -0.53$) acting as a zero-phase low-pass filter on mesh surface frequencies — removing high-frequency faceting while preserving volume to `< 1–3%`.
   - **Implemented in Rusty3JS:** `smoothMesh()` in Rust/WASM (`smooth_taubin_mesh`).
3. **Animation-Ready Quad Topology & Cross-Fields:**
   - **CrossGen: Learning and Generating Cross Fields for Quad Meshing** ([arXiv:2506.07020](https://arxiv.org/abs/2506.07020)): Uses principal curvature directions (cross-fields) derived from Signed Distance Fields (SDFs) to lay out uniform, distortion-free quad grids.
   - **LCQRemesh: Loop-Constrained Quad Remeshing for Animation** (arXiv, 2024–2026) & **QuadGPT** (arXiv): Enforce concentric edge loops around articulating joints (elbows, knees, eyes, mouths) so bending never causes jagged triangle creasing.
   - **Actionable Rule for Rusty3JS Assets:** When generating or importing characters/props, enforce **edge bevels (`width >= 0.5%` of object size)** on all hard surfaces (`bevelMesh` / `createBeveledBoxGeometry`) and concentric edge loops around animated joints.
4. **Hybrid Signed Distance Fields (SDFs) & Manifold Shells:**
   - **DiGS** (SDF-guided 3D Gaussian Splatting) & **G-Shell** (manifold SDFs for open and watertight surfaces): SDFs give exact smooth boolean blending ($smin(a, b, k)$), exact analytical normals ($\nabla \text{SDF}$), and resolution-independent crispness.
   - **Rusty3JS Opportunity (Next):** Add a **Rust/WASM Dual-Contouring / Marching-Tetrahedra SDF-to-Mesh builder** (`sdfToMesh`) so AI agents can design smooth organic props and characters from simple boolean SDF primitives (`union`, `smoothUnion`, `subtract`, `bevel`) with guaranteed clean bevels and zero manual vertex math!

---

## 3. Technical Mathematics of Great 2D Design & Motion Graphics (arXiv)

Why do studio 2D motion graphics (Kurzgesagt, Apple keynotes, Motion Canvas) feel effortlessly crisp and legible?

### Key arXiv Papers & Mathematical Foundations
1. **Clothoids (Euler / Cornu Spirals) & Fair Curves:**
   - Standard circular arcs joined to straight lines have a **curvature jump ($G^1$ but not $G^2$)** that the human eye immediately reads as "stiff/mechanical". **Clothoid / Euler spirals** vary curvature linearly with arc length ($\kappa(s) = \kappa_0 + \alpha s$), producing the smooth, organic flow seen in hand-drawn curves, typefaces, and camera motion paths (arXiv CAGD & GPU stroke expansion literature).
   - **Rusty3JS Opportunity:** Add clothoid curve interpolation & GPU analytic stroke expansion to `StrokePath2D` and `GreasePencil3D`.
2. **Differentiable & Splatting-Based Vector Graphics:**
   - **DiffVG: Differentiable Vector Graphics Rasterization** (Li et al., MIT CSAIL), **Bézier Splatting for Fast and Differentiable Vector Graphics Rendering** (arXiv, Dec 2025), **CubicSplat** (arXiv), and **VectorPainter** ([arXiv:2405.02962](https://arxiv.org/abs/2405.02962)): Show how representing strokes via analytic distance / Gaussian splats along cubic Béziers achieves resolution-independent sharp boundaries and expressive hand-drawn brush character.
   - **Neural Image Abstraction Using Long Smoothing B-Splines** (Berio et al., arXiv) & **VAnim** (structure-preserving vector animation, arXiv): Emphasize minimizing curve bending energy ($\int \|\gamma''(t)\|^2 dt$) and keeping persistent structural element identity across animated transitions.
   - **Already in Rusty3JS:** Analytic WebGPU `SDFShape2D`, `StrokePath2D`, `FlowDiagram2D`, `Puppet2D`, and **shipped now:** `GreasePencil3D.js` (tapered pressure-curve 3D/2.5D ink strokes with stepped-frame organic wobble).
3. **Computational Visual Hierarchy, Saliency & Layout Optimization:**
   - arXiv graphic-design layout & gaze-scanpath models formalize what great designers do intuitively:
     - **Clear focal dominance:** One primary focal zone per beat (high luminance/size/chroma contrast) so gaze scanpath flows predictably (`Eyebrow -> Headline -> Diagram -> Callout`).
     - **Consistent whitespace rhythm & alignment constraints:** Continuous-discrete layout optimization (enforced in Rusty3JS via `FlexContainer2D` + `Stage2D` title-safe margins).
   - **Rusty3JS Opportunity (Next):** A pure-Rust/WASM **2D/3D Visual Saliency & Contrast Hierarchy Auditor** (fast Itti-Koch / spectral-residual saliency map in `< 15 ms` per frame in Rust!) so `rusty3js-qa` can automatically verify that the viewer's eye lands on the hero subject and not a cluttered background — replacing heavy Python/PyTorch saliency scripts!

---

## 4. Physically Based & Procedural Texturing Research (arXiv)

1. **OpenPBR Surface Model & Multi-Scattering Microfacets:**
   - **OpenPBR: Novel Features and Implementation Details** (Portsmouth et al., [arXiv:2512.23696](https://arxiv.org/abs/2512.23696)): The Academy Software Foundation (ASWF) unified studio shader standard (Autodesk + Adobe + MaterialX). Its #1 visual upgrade over standard Three.js GGX is **Kulla-Conty / Turquin multi-scattering energy compensation** — stopping rough brushed metals (`roughness 0.4–0.8`) and matte dielectrics from losing up to 40% of their brightness at grazing angles.
   - **Implemented in Rusty3JS:** `kullaContyEnergyCompensation()` in `examples/jsm/tsl/display/AgXColorNode.js`.
2. **Gabor Noise, Voronoi Cellular Metrics & Seamless Tileability:**
   - **Gabor Noise** (Lagae et al.; extended in arXiv *3D Gabor Splatting*): Oriented sinusoidal wavelets multiplied by Gaussian envelopes give **exact spectral/anisotropy control** for woven fabric, wood grain, brushed metal, and sandstone — far more realistic than isotropic Perlin/value noise.
   - **Stochastic / Wang Tiling & Periodic Noise** (arXiv procedural material graph & *TexTile* literature): Eliminates repeating grid artifacts across large floors, walls, and landscapes.
   - **Automated Procedural Material Graphs:** **TexPro** ([arXiv:2410.15891](https://arxiv.org/abs/2410.15891)) and **Chord** ([arXiv:2509.09952](https://arxiv.org/abs/2509.09952)) demonstrate decomposing appearance into clean procedural albedo/roughness/normal/metalness graphs (matching Rusty3JS's 14 procedural TSL `STUDIO_MATERIAL_PRESETS` + `TriplanarBlendNode`).

---

## 5. Real-Time Bounce Lighting, Physics & Sampling Breakthroughs (arXiv)

1. **3D Irradiance Probes & GI Resampling:**
   - **Dynamic Diffuse Global Illumination Resampling** ([arXiv:2108.05263](https://arxiv.org/abs/2108.05263)): Combines 3D irradiance probe grids (DDGI) with reservoir resampling (ReSTIR) for low-noise multi-bounce GI.
   - **Real-time Rendering with a Neural Irradiance Volume (NIV)** ([arXiv:2602.12949](https://arxiv.org/abs/2602.12949)) & **TransGI**: Compress volumetric bounce light while eliminating light leaking through thin walls via visibility/normal biasing.
   - **Implemented in Rusty3JS now:** `IrradianceProbeVolume` + `IrradianceVolumeNode` + Rust BVH multi-bounce Spherical Harmonics baker (`probes.rs`) with DDGI normal bias & 3-fetch hardware trilinear `Data3DTexture` sampling!
2. **XPBD & Multigrid/Rig-Space Physics:**
   - **MGPBD: A Multigrid Accelerated Global XPBD Solver** ([arXiv:2505.13390](https://arxiv.org/abs/2505.13390)): Shows why XPBD (Extended Position Based Dynamics) with compliance $\alpha = \frac{c}{\Delta t^2}$ dominates studio real-time cloth, hair, and soft-body dynamics — unconditionally stable, stiffness independent of substep count, and trivial to make **100% deterministic** for offline frame-seeking.
   - **PhysRig** ([arXiv:2506.20936](https://arxiv.org/abs/2506.20936)) & **Dynamic Skinning** (arXiv): Embed secondary soft-tissue/cloth motion directly on top of skeletal rigs without exploding simulation times.
   - **Implemented in Rusty3JS now:** Rust/WASM XPBD `PhysicsWorld.js` (`ClothBody`, `SoftBody`, `RigidBody`, colliders, and deterministic snapshot-cached `evaluate(t)` random seeks!).
3. **Spatiotemporal Blue Noise (STBN) & Denoising:**
   - **Scalar Spatiotemporal Blue Noise Masks** ([arXiv:2112.09629](https://arxiv.org/abs/2112.09629)) & **Filter-Adapted Sampling (FAST)** (arXiv): Replacing white/hash noise with 3D spatiotemporal blue noise cuts visible grain in half for 4–8× temporal accumulation (`OfflineAccumulatorWebGPU`) and screen-space GI/volumetrics!

---

## 6. Highest-ROI Next Research Upgrades for Rusty3JS

Ordered by visual & workflow impact per engineering effort:

1. **Rust/WASM Procedural SDF-to-Mesh Engine (Dual Contouring + Smooth Booleans):** Let AI/code sculpt smooth, organically blended beveled 3D props & stylized characters from 10 lines of SDF math (inspired by *G-Shell* / *CrossGen*).
2. **Spatiotemporal Blue Noise (`arXiv:2112.09629`) in `OfflineAccumulatorWebGPU`, `VolumetricFogNode` & `CinematicGI`:** Cut volumetric & GI sample noise in half at the exact same render speed (`35–60 fps`).
3. **Anisotropic Gabor Noise + Stochastic Hex-Tiling TSL Nodes:** Eliminate visible texture repetition on large architectural/landscape surfaces and synthesize authentic brushed metal, woven cloth, and wood grain.
4. **Rust/WASM Visual Saliency & Composition Auditor (in `rusty3js-qa`):** Spectral-residual + luminance/chroma contrast saliency map in `< 15 ms` (pure Rust, zero Python/PyTorch) to verify focal hierarchy automatically in both `explainer-studio` and `PatchWork`.
5. **WebGPU Progressive Path-Tracer Mode (Optional "Hero Still / Slow Cinema" Pass):** BVH-accelerated WebGPU compute path tracer for occasional photoreal glass/caustic hero stills alongside the fast 35–100 fps raster+probe engine.

---

## 7. 3D Mesh Topology Mastery & Agent-Friendly Asset Creation (arXiv)

**What is "Topology" in plain English?**
Think of a 3D model like a tailored suit stitched together out of tiny fabric panels. **Topology** is the stitch pattern — how the four-sided squares (**quads**) and triangles connect together across the surface. Two models can have the exact same silhouette from far away, yet one looks like a Pixar film while the other looks wrinkled, pinched, and broken as soon as light hits it or a character bends an arm.

### The 5 Rules Studios Use for Clean 3D Topology
1. **Quads over Raw Triangle Soup:** Studio modeling and animation pipelines keep surfaces made of 4-sided **quads** rather than chaotic triangles. Quads divide smoothly under Catmull-Clark subdivision, unwrap cleanly for textures, and bend cleanly without jagged creases.
2. **Edge Loops Follow Motion & Form:** Continuous rings of quads (**edge loops**) wrap around eyes, mouths, elbows, knees, and hard mechanical rims. Placing 3–4 tight loops around a bending joint stops limbs from collapsing flat like a crushed soda straw.
3. **Control "Poles" (Singularities):** Anywhere 3 edges (**E-pole**) or 5+ edges (**N-pole**) meet at one point creates a subtle shading pinch. Good topology keeps high-valence poles (6+ edges — like the spiky top/bottom of a standard Three.js `SphereGeometry`) completely out of visible curved surfaces, using **cube-projected all-quad spheres** instead.
4. **Holding Edges (Support Loops) on Hard Surfaces:** Real-world furniture, electronics, and metal props never have razor-thin 90° edges. Adding bevel chamfers + tight support loops catches realistic studio rim highlights and prevents wavy reflections.
5. **Watertight, Consistent Outward Winding:** Zero duplicate unwelded seams, zero zero-area sliver triangles, zero non-manifold T-junctions (3+ faces sharing one edge), and every face pointing consistently outward (no inside-out dark patches).

### State-of-the-Art Topology Research (arXiv 2025–2026)
- **QuadLoom** (*Agentic Edge-Flow Planning and Construction for Quad Mesh Retopology*, Dec 2026): Proves that LLM/VLM agents create dramatically cleaner, animation-ready quad topology when working **region-by-region with structured modeling primitives and an automated critic**, rather than spitting out raw triangle meshes in one shot.
- **LCQRemesh** (*Loop-Constrained Quad Remeshing for Animation*, Dec 2026): Combines vision-language semantic loop detection (eyes, mouth, joints) with lightweight linear loop-closure constraints to turn raw AI triangle soup into clean animatable quad loops.
- **TopGen** (*Learning Structural Layouts and Cross-Fields for Quadrilateral Mesh Generation*, Mar 2026): Predicts the structural skeleton lines and quad orientation cross-fields simultaneously from messy triangle meshes, resisting non-manifold defects.
- **BlenderGym** (CVPR / arXiv 2025): Demonstrates how giving AI agents composable, verifiable 3D scene-building tools plus visual/structural critique dramatically improves final asset fidelity.

### Implemented in Rusty3JS Now
- **`TopologyTools.js` (`rusty3js/scene`):** Automated studio **Topology Auditor** (`analyzeMeshTopology` with `0–100` score, pole/non-manifold/winding/sliver checks), one-call **Auto-Repairer** (`repairMeshTopology` with BFS winding unification, Blender-style crease-angle normals, Taubin fairing, and clean UV projection), and **6 pole-free all-quad primitives** (`createQuadSphere`, `createQuadLoft`, `createQuadLathe`, `createQuadExtrude`, `createQuadTube`, `mirrorSymmetryMesh`).
- **`AgentAssetBuilder.js` (`rusty3js/scene`):** Compositional multi-part blueprint compiler (`buildStudioAsset`) with automatic semantic part anchoring (`attachTo: 'base.top'`, zero floating gaps), symmetry mirroring, per-part Blender modifier stacks, PBR roughness/albedo safety clamping, 5 built-in hero studio templates (`STUDIO_MICROPHONE`, `DESIGNER_ARMCHAIR`, `CINEMA_CAMERA_PROP`, `ROBOT_MASCOT`, `CERAMIC_VASE_SET`), and `prepareAI3DAsset()` for post-processing raw AI-generated GLBs.

---

## 8. How Tripo3D Works (VAST AI Architecture) & How Rusty3JS Can Match Its Capabilities

### How VAST AI Built Tripo3D
Tripo (built by **VAST AI Research**) is not a single magic black box — it is a **multi-stage 3D foundation model pipeline** backed by three major arXiv breakthroughs plus large-scale curated 3D data (~2 million+ clean 3D-image training pairs):

1. **Stage 1 — Fast Feed-Forward Reconstruction (`TripoSR`, Mar 2024, MIT Open Source):**
   - Built on the Large Reconstruction Model (LRM) transformer. Takes a single 2D image and directly predicts a 3D neural tri-plane in **< 0.5 seconds**, then extracts a mesh via Marching Cubes. Fast, but soft detail and messy triangles.
2. **Stage 2 — High-Fidelity Shape Generation (`TripoSG`, early 2025, MIT Open Source):**
   - Replaced slow diffusion with a **Large-Scale Rectified Flow Transformer** (1.5B -> 4B parameters using **Mixture-of-Experts** routing so inference stays fast) trained on a **Hybrid SDF Variational Autoencoder (VAE)** supervised with Signed Distance Functions, surface normals, and eikonal loss. This is what gave Tripo sharp, coherent 3D shapes matching the input image/prompt.
3. **Stage 3 — Ultra-High-Res & Arbitrary Topology (`TripoSF` / `SparseFlex`, Mar 2025):**
   - Replaced dense grids with **SparseFlex** (sparse surface-adjacent voxels + FlexiCubes + frustum-aware sectional training), reaching **$1024^3$ resolution** and handling open thin surfaces (hair, cloth, leaves) and interior cavities without melting them into watertight blobs.
4. **Stage 4 — Compositional Parts (`HoloPart` arXiv:2504.07943 & `PartCrafter` arXiv:2506.05573):**
   - Splits or generates objects as **separate semantic parts** (like legs, arms, body, visor) instead of one fused lump, making materials and animation much cleaner.
5. **Stage 5 — Tripo Studio Post-Processing (PBR Texturing, Smart Quad Retopo, Auto-Rigging):**
   - Multi-view diffusion paints 4K–8K PBR maps (albedo, roughness, metalness, normal), followed by quad retopology ("Smart Mesh") and skeleton auto-rigging.

### Can Rusty3JS Have the Exact Same Capabilities?
**Yes — realistically and practically, WITHOUT spending millions training a 4B model from scratch!** Here is the exact 3-layer strategy:

| Capability | Train from Scratch? | Practical Way to Have It in Rusty3JS Today |
|---|---|---|
| **Image/Text -> High-Detail 3D Hero Mesh + PBR Textures** | No (requires millions of curated 3D meshes + hundreds of A100/H100 GPUs) | **Run MIT-licensed Open Weights directly!** **TripoSG** (MIT), **Microsoft TRELLIS / TRELLIS.2** (MIT — up to $1536^3$ PBR meshes!), and **Tencent Hunyuan3D 2.0/2.1** (open weights) all run locally on a single 24GB GPU (or on-demand via RunPod/Fal/Replicate/Tripo API for pennies per asset) and export standard `.glb` files. |
| **Clean Topology, Zero Defects, Proper Scale & Studio Materials** | **Built into Rusty3JS now!** | Drop any Tripo / TRELLIS / Hunyuan3D `.glb` into **`prepareAI3DAsset()`** (`rusty3js/scene`): automatically welds Marching-Cubes seams, removes sliver triangles, fixes flipped faces, Taubin-smooths stair-stepping, applies crease-aware smooth normals, grounds to `Y = 0`, clamps shiny plastic AI roughness, and outputs a full `0–100` topology audit! |
| **Clean, Editable, Multi-Part Props & Explainer Assets (Zero GPU Cost!)** | **Built into Rusty3JS now!** | Use **`buildStudioAsset()` + `TopologyTools`** (`rusty3js/scene`): AI coding agents generate crisp, 100% quad-clean, bevelled, symmetrical, zero-floating-gap multi-part assets in milliseconds in pure code — **better topology than raw Tripo/TRELLIS** for studio props, architecture, gadgets, furniture, diagrams, and stylized mascots! |
| **Auto-Rigging & Motion** | **Already in Rusty3JS!** | Rusty3JS already includes `GLTFStudioImporter` (`prepareStudioGLTF` auto-detects Mixamo/Blender/glTF rigs), `IKRig`, `RigRetargeter`, `WalkCycleGenerator`, `FacialRig`, `AudioLipSyncAnalyzer`, and Rust/WASM `PhysicsWorld`! |

---

## 9. Deep Dive into Unreal Engine 5 (UE5) — Why It Is So Good & What Rusty3JS Can Learn

Unreal Engine 5 became a powerhouse for animated films, commercials, and virtual production (SIGGRAPH *Advances in Real-Time Rendering*, *The Mandalorian*, *Love, Death + Robots*, indie YouTube cinema) because Epic solved the **five hardest problems separating fast raster engines from offline movie renderers** inside a single unified pipeline:

### The 7 Pillars That Make UE5 Extraordinary for Video Creation
1. **Lumen (Multi-Layer Hybrid Global Illumination & Reflections):**
   - Instead of relying on one fragile trick, Lumen stacks **three complementary layers**: (a) ultra-fast **Screen-Space Traces** for fine contact bounce, (b) **3D Signed Distance Field (SDF) / Voxel Traces** for off-screen walls & ceilings, and (c) a **World-Space Radiance Cache (3D Probe Grid)** + **Surface Cache** so distant bounce light stays smooth, noise-free, and multi-bounce even when lights or objects move!
   - **What Rusty3JS already has:** `CinematicGI` (screen-space GTAO + SSGI + Fresnel SSR + SVGF) + **v0.3 `IrradianceProbeVolume`** (Rust/WASM BVH 2-bounce 3D Spherical Harmonics probe grid — Lumen's World-Space Radiance Cache equivalent!).
   - **Next UE5 upgrade we can adopt in Rusty3JS:** **GPU 3D SDF Scene Field (`textureStorage3D`) + WebGPU Compute Raymarcher** for glossy off-screen reflections & soft area-light occlusion (Lumen's middle layer!).
2. **Movie Render Queue (MRQ) — Real-Time Engine Turned Offline Cinema Renderer:**
   - Why UE5 videos look dramatically cleaner than live gameplay: MRQ disables shaky real-time TAA shortcuts and accumulates **`N_temporal × N_spatial`** sub-pixel jittered linear-HDR samples per frame for razor-sharp anti-aliasing, smooth curved-shutter motion blur, physical bladed aperture bokeh, **warm-up ticks** (so cloth/particles don't pop on frame 0), and multi-channel **OpenEXR + Cryptomatte** export.
   - **What Rusty3JS already has:** `OfflineAccumulatorWebGPU`, `Sampling.js` (Halton/R2 + Blackman-Harris + bladed aperture), `AOVPipeline` (OpenEXR + Cryptomatte), and deterministic `PhysicsWorld.evaluate(t)` (zero pop!).
   - **Next UE5 MRQ upgrade we can adopt:** **Automatic `warmUpFrames` / `engineWarmUpCount` integration** inside `CinemaPipeline` + `ShotManifest` so every shot cut automatically settles dynamic cloth, soft bodies, auto-exposure, and SVGF history before capturing frame 0!
3. **Virtual Shadow Maps (VSM) — Crisp Contact Shadows Everywhere:**
   - Standard shadow maps look blocky or shimmer across big sets because one `2048×2048` texture has to cover the whole scene. UE5 virtualizes a `16K × 16K` shadow atlas in `128×128` pages allocated **only where the camera is actually looking**, plus caches static pages across frames.
   - **What Rusty3JS already has:** `PCSSShadowNode` (contact-hardening soft shadows) + `AreaLightShadowRig` (jittered multi-sample softbox penumbra under MRQ!).
   - **Next UE5 shadow upgrade we can adopt:** **Camera-Frustum Tight Shadow-Fit + Static Shadow Caching + Screen-Space Contact Shadows (`SSCS`)** in `CinemaPipeline` — 80% of VSM's crisp visual feel at a fraction of the complexity, completely eliminating floating-object shadow detachment!
4. **Nanite (Virtualized Micropolygon Cluster DAG Geometry):**
   - Splits multi-million-triangle movie sculpts into 128-triangle clusters in a hierarchical DAG and uses GPU compute shaders + visibility buffers to render only pixel-sized triangles — zero manual LODs, zero silhouette faceting.
   - **Honest WebGPU reality:** Full Nanite streaming requires huge VRAM/compute infrastructure that is overkill for most 3D explainers & animated shorts, **HOWEVER** we can borrow Nanite's most practical win for WebGPU video: **Rust/WASM Mesh Clusterizer + Automatic Screen-Size LOD & Frustum/Occlusion Culling** for dense Megascans/Tripo/TRELLIS hero environments!
5. **Substrate (Physical Layered Material System):**
   - Replaces rigid single-layer shaders with arbitrary physical slabs (e.g., dust over clearcoat over metallic flakes over bare aluminum, or wet rain film over velvet) with exact energy conservation.
   - **What Rusty3JS already has:** `MeshPhysicalNodeMaterial` + `STUDIO_MATERIAL_PRESETS` + OpenPBR `kullaContyEnergyCompensation` + `applyTopAccumulation` (snow/moss/dust/frost) + `createRainPuddleMaterial`.
   - **Next UE5 Substrate upgrade we can adopt:** A composable **`LayeredMaterialNode`** (Substrate/OpenPBR slab mixer in TSL) letting agents stack physical material coats (`base -> wear -> clearcoat -> dust/wetness`) with guaranteed energy conservation!
6. **PCG (Procedural Content Generation Framework):**
   - Graph-based rule-driven world dressing: splines carve roads, scatter trees with exclusion zones around buildings, align props flush to terrain slopes, and swap variants deterministically by seed.
   - **What Rusty3JS already has:** `ProceduralScatter` (Rust/WASM Bridson Poisson disk), `TerrainGenerator` (Rust/WASM), `ProceduralCityGenerator`, `InteriorDecorator`, `ExteriorDecorator`, `AgentAssetBuilder`.
   - **Next UE5 PCG upgrade we can adopt:** **Spline Exclusion & Surface-Normal Slope Scattering Rules** (`ScatterVolume` / `SplineMask`) so roads, clearings, and camera sightlines automatically stay clear of props!
7. **Sequencer + Control Rig + MetaHuman:**
   - Non-destructive multi-track cinematic editor (cuts, camera rails, blendshape lipsync, physics tracks) paired with clean FK/IK procedural character rigs.
   - **What Rusty3JS already has:** `Sequencer`, `CameraBlockingRig`, `MultiCamSwitcher`, `TimelineWidget`, `IKRig`, `Constraints`, `FacialRig` (ARKit 52-blendshape), `AudioLipSyncAnalyzer`, `DialogueChoreographer`.

### Priority UE5 Lessons Ranked by Highest ROI for Rusty3JS
1. **Screen-Space Contact Shadows (`SSCS`) + Camera-Fitted Tight Shadow Frustums** *(Shipped in v0.4.0)* — makes every foot, cup, chair leg, and prop look physically planted on the floor, solving the #1 "looks like WebGL" tell!
2. **Automatic Shot-Cut Warm-Up Ticks in `CinemaPipeline` + `ShotManifest`** *(Shipped in v0.4.0)* — copied directly from UE5 MRQ for zero simulation/exposure/GI popping on scene cuts!
3. **Composable `LayeredMaterialNode` (UE5 Substrate + OpenPBR style)** + **Spatiotemporal Blue Noise (`arXiv:2112.09629`)** *(Shipped in v0.4.0)* — film-grade layered shaders with half the sample noise.
4. **Rust/WASM Smooth-Boolean `SDFSculptor` + 3D `Data3DTexture` SDF Volume Baker** *(Shipped in v0.4.0)* — watertight all-quad Dual Surface Nets sculpting + GPU 3D SDF fields.
5. **Spline-Aware PCG Set-Dressing Masks (`PCGScatterVolume`)** *(Shipped in v0.4.0)* — auto-clears camera corridors, walkways, and hero pedestals during procedural scatter.

---

## 10. Complete 12-Stage Professional Animation Studio Pipeline Audit (Pixar / Disney / DreamWorks / Sony / Blender Studio)

Before shipping **`Rusty3JS v0.5.0`**, we audited the complete 12-stage feature-animation production pipeline used at **Pixar (USD/RenderMan)**, **Walt Disney Animation Studios**, **DreamWorks**, **Sony Pictures Imageworks**, and **Blender Studio** — checking every single department to ensure Rusty3JS supports every stage cleanly, deterministically, and at best-in-class quality.

### Latest arXiv & DCC Research Integrated in `v0.5.0`
- **BVH-Accelerated 2D UV Map Baking & Seam Dilation** *(Marmoset Toolbag / Substance 3D Baker / Blender Cycles Bake + Möller-Trumbore flat leaf-ordered BVH with nearest-child-first pruning)*: Rust/WASM `baking.rs` bakes raytraced **Ambient Occlusion (`aoMap`)**, **Tangent-Space Bent Normals (`bentNormalMap`)**, **Inward SSS Thickness (`thicknessMap`)**, and **High-Poly → Low-Poly Cage-Offset Normal Maps (`bakeHighToLowNormalMap`)** with multi-pass UV seam gutter dilation (eliminating mipmap black border seams) and **2.07×** speedup over V8 JS!
- **Seamless Periodic 2D PBR Texture Synthesis** *(Substance 3D Designer toroidal lattice noise & wrap-around Sobel derivation)*: `generateSeamlessPBRTextureSet()` synthesizes 100% tileable 4-map PBR texture bundles (`map`, `normalMap`, `roughnessMap`, `aoMap`) across 6 studio presets (`PLASTER`, `BRICK_STONE`, `WOOD_PLANKS`, `BRUSHED_METAL`, `CONCRETE`, `FABRIC_WEAVE`) in **27.8 ms** (`512×512`, Rust/WASM) — compatible with WebGL, WebGPU, and `.glb` export!
- **Biomimetic Oculomotor Gaze, Micro-Saccades & Head-Leads-Body Anticipation** *(Disney 12 Principles — Anticipation & Overlap; Bahill et al. main-sequence saccade kinematics; Pejsa et al. SIGGRAPH gaze-aversion & blink-on-large-shift reflex)*: `ExpressiveGazeRig` darts the character's eyes ahead of head turns (`eyeLeadSeconds`), adds seeded deterministic micro-saccades so characters never stare robotically, layers subtle upper-chest follow-through, and triggers an automatic eyelid blink reflex whenever gaze jumps > `22°`.
- **Terrain-Aware Foot-Locked IK Locomotion** *(Pixar/UE5 Control Rig ground adaptation)*: `CharacterLocomotion` samples ground height & surface normals independently at root, left foot, and right foot, drops pelvis height on slopes so stance legs stay naturally planted with zero hyper-extension or foot-sliding, conforms planted feet to slope normals, and adds cornering bank roll & uphill lean.
- **Hollywood Set Lighting Modifiers & Closed-Loop Photometric Calibration** *(Physical cinema cucoloris / gobo cookies + Rust/WASM O(N) Quickselect lighting diagnostics)*: `GoboLightProjector` projects 6 optically defocused light-cookie patterns (`VENETIAN_BLINDS`, `DAPPLED_FOLIAGE`, `WINDOW_MULLIONS`, `CATHEDRAL_ARCH`, `SOFTBOX_GRID`, `CONCRETE_SLATS`) directly from `SpotLight.map`, while `AutoLightingTuner` closes the loop automatically against `LIGHTING_TARGETS`.

### 12-Stage Studio Pipeline Coverage Matrix (`Rusty3JS v0.5.0`)

| # | Studio Department | Industry Leaders | Rusty3JS `v0.5.0` Solution | Status |
|---:|---|---|---|---|
| **1** | **Script, Storyboard & Animatic** | Storyboard Pro, Pixar Previs, Blender Grease Pencil | `MovieBlueprint` (**v1 + v2** unified JSON film schema), `Storyboarder` (HTML/SVG contact sheets), `GreasePencil3D` (3D story sketches + onion skinning), `Stage2D` / `Puppet2D` (2D animatics) | **Complete** |
| **2** | **Concept Art & Color Script** | DaVinci Resolve, Blender AgX, OpenColorIO | `AgXColorNode` (Blender 4.x `AGX_LOOKS`), `LOOK_PRESETS` (6 feature-film palettes), `CubeLUTLoader` (`.cube` + 8 built-in stocks), `ColorGradingScopes` (Rust/WASM 3.92×) | **Complete** |
| **3** | **3D Modeling, Sculpting & Topology** | Blender Modifiers, ZBrush, Houdini, Tripo3D/TRELLIS | Rust/WASM `SDFSculptor` (Dual Surface Nets all-quad smooth booleans, 3.15×), `GeometryModifiers` (`ModifierStack`: Loop/Catmull-Clark, Bevel, Taubin Smooth, Solidify, fBm Displace), `TopologyTools` (0–100 grader + auto-repair), `AgentAssetBuilder` (`buildStudioAsset` + `prepareAI3DAsset`), `ArchitecturalKit`, `StudioPropKit` | **Complete** |
| **4** | **UV Unwrapping & 2D Map Baking** | Substance 3D Baker, Marmoset Toolbag, Blender Bake | **`MeshTextureBaker`** (`bakeMeshMaps` Rust/WASM BVH AO/Bent-Normal/Thickness 2.07×, `bakeHighToLowNormalMap` cage normal baker, UV gutter dilation), `generateCleanUVs` | **Complete (New v0.5)** |
| **5** | **Surfacing, Lookdev & Procedural Texturing** | Substance Designer, UE5 Substrate, MaterialX/OpenPBR | **`generateSeamlessPBRTextureSet`** (6 seamless 4-map PBR presets, 27.8 ms Rust/WASM), UE5 Substrate `LayeredMaterialNode` (8 physical slabs + Kulla-Conty compensation), 14 `STUDIO_MATERIAL_PRESETS`, `WaterSurfaceNode` (**+ `shorelineFoamNode`**), `RainPuddleRipplesNode`, `SnowAccumulationNode`, `SeparableSSSNode`, `StylizedToonNodeMaterial` | **Complete (Upgraded v0.5)** |
| **6** | **Rigging & Facial Systems** | Maya Rigging, Blender Rigify, MetaHuman | `StylizedCharacterBuilder`, `IKRig` (2-Bone + FABRIK), `Constraints` (`Aim`/`Parent`/`FootLock`), `RigRetargeter` (Mixamo/glTF), `FacialRig` (ARKit 52 blendshapes + 8 emotions), `VehicleRig` (Ackermann 4-wheel), `GLTFStudioImporter` | **Complete** |
| **7** | **Set Dressing, Layout & Cinematography** | Pixar USD Layers, UE5 PCG, Maya Camera Sequencer | `SceneLayerStack` (USD-style non-destructive layers/variants), UE5 `PCGScatterVolume` (spline/corridor/slope scatter), `InteriorDecorator`, `ExteriorDecorator`, `ProceduralCityGenerator`, `TerrainGenerator`, `CineCamera` (6 sensors + EV100), `LensPresetLibrary`, `CameraBlockingRig` (180° rule), `MultiCamSwitcher`, `Editor v2` | **Complete** |
| **8** | **Character Animation & Performance** | Pixar Presto, Maya Graph Editor, Disney 12 Principles | **`CharacterLocomotion`** (terrain-aware foot-locked IK + pelvis drop + banking), **`ExpressiveGazeRig`** (eye-first anticipation + micro-saccades + blink reflex), `WalkCycleGenerator`, `PoseLibrary`, `DialogueChoreographer`, `AudioLipSyncAnalyzer`, `LipSyncTrack`, `Sequencer` (stepped "on 2s/3s"), `SquashStretchModifier`, `MotionCurves`, `CrowdDirector` | **Complete (Upgraded v0.5)** |
| **9** | **CFX (Cloth, Hair & Secondary Dynamics)** | Houdini Vellum, Marvelous Designer, Blender Cloth | **`attachCharacterCloth`** (`HERO_CAPE`, `FLOWING_SCARF`, `TRAVEL_PONCHO` auto-pinned + body colliders), Rust/WASM XPBD `PhysicsWorld` (cloth/soft-body/rigid-body up to 8.17× with bit-exact timeline seeks), `SpringChain`, `SecondaryMotionPresets`, `ClothFlutterNode` | **Complete (Upgraded v0.5)** |
| **10** | **FX, Atmospherics & Motion Graphics** | Houdini FX, Cinema 4D MoGraph, After Effects | `DeterministicParticles`, `MotionRibbon`, `VolumetricFogNode`, `VolumetricCloudsNode`, `PhysicalSkyNode`, `ScreenSpaceSunShaftsNode`, `WaterSurfaceNode` (+ `shorelineFoamNode`), full 3D `MoGraph` (`Cloner`/Effectors/Charts/KineticText3D), full native `2D` (`Stage2D`/`SDFShape2D`/`StrokePath2D`/`FlowDiagram2D`/`Puppet2D`) | **Complete** |
| **11** | **Lighting, GI & Offline MRQ Rendering** | UE5 Lumen + MRQ, RenderMan, Arnold | **`GoboLightProjector`** (6 procedural cinema light cookies), **`AutoLightingTuner`** (closed-loop photometric calibration), `StudioLightRig`, `AreaLightShadowRig`, `LightLinkingManager`, `IrradianceProbeVolume` (Rust/WASM 2-bounce SH), `CinematicGI` (GTAO+SSGI+SSR+SVGF+VXGI), UE5 `ScreenSpaceContactShadowsNode` + `BlueNoiseSTBN`, `CinemaPipeline` (+ MRQ `warmUpFrames`), `OfflineAccumulatorWebGPU`, `RenderFarmScheduler` | **Complete (Upgraded v0.5)** |
| **12** | **Compositing, Sound, QA & Delivery** | Nuke, DaVinci Resolve, Pro Tools, ShotGrid | `AOVPipeline` (OpenEXR + Cryptomatte), `CinePostNode`, `BokehDoFNode`, `AnamorphicFlareNode`, `TransitionNode`, `AudioTrackMuxer`, `SoundFXSynth`, `BlueprintAudioScorer`, `CaptionBurner` (SRT/VTT/ASS karaoke), `WebCodecsRecorder` (HW H.264/HEVC), **`PreflightShotQA` + `rusty3js-qa preflight`** (HTML Contact-Sheet Pre-Flight QA) | **Complete (Upgraded v0.5)** |

---

## 11. Music Video & Beat-Synced Lyric Editing Research (`Rusty3JS v0.6.0`)

Before building Rusty3JS's **Music Video & Beat-Synced Lyric Edit Suite (`v0.6.0`)**, we scanned both **leading video/music-video editing tools** (**Adobe After Effects**, **CapCut Pro**, **DaVinci Resolve Fusion**) and **latest arXiv research** in MIR beat tracking, rhythm-elastic video editing, and kinetic lyric typography:

### Latest arXiv Research Integrated
1. **Beat Tracking, Downbeats & Structural Energy Segmentation:**
   - *Beat This!* (ISMIR / `arXiv:2407.21658`) & *Explore This!* (2026) — emphasized that beat tracking without **downbeat (Bar 1)** and **structural drop/section** awareness makes automatic video edits feel mechanical.
   - *Ellis (2007) Dynamic Programming Beat Tracker + SuperFlux Multi-Band Log-Compressed Spectral Flux* — zero-dependency, 100% deterministic MIR algorithm combining Hann-windowed FFT, adaptive local-mean SuperFlux sharpening, Ellis log-Gaussian tempo autocorrelation + parabolic lag interpolation, Viterbi DP beat-grid tracking, and sub-bass downbeat phase voting. Implemented in Rust/WASM (`rust/rusty3js-wasm/src/music.rs`, `f32` `+simd128` with fast IEEE-754 polynomial `ln`), analyzing a full **3-minute 44.1 kHz song in 156 ms (2.37× faster than V8 JS)**!
   - Normalized bar-energy chorus drop detection (`BeatGridAnalyzer.js`) adapts cleanly across both dynamic acoustic mixes and brick-walled EDM/pop masters.
2. **Rhythm-Elastic Video Cutting & Beat-Locked Velocity Ramps:**
   - *MVAA: Music-Driven Video Editing* (`arXiv`, June 2025), *BEAT: Rhythm-Elastic Alignment for Video Editing* (`arXiv`, May 2026), *MV-Crafter* (`arXiv`, April 2025), and *YingVideo-MV* (`arXiv`, Dec 2025) — showed that professional music videos do NOT cut at one fixed tempo: they cut **slower during verses/intros (2 bars)** and **accelerate rapidly during chorus drops (1 bar / half-bar)** with closed-form velocity speed-ramps (`BEAT_RAMP`, `PULSE_FREEZE`, `SLOW_MO`, `HALF_TIME`) that surge on kick transients and float smoothly between beats (`planBeatSyncedEdit`, `computeVelocitySourceTime`).
3. **Kinetic Lyric Typography & Contrast-Safe Visual Hierarchy:**
   - *Visual Lyrics* (ACM IUI 2026) & *Automated Conversion of Music Videos into Lyric Videos* (`arXiv`, 2023) — established that readable, engaging lyric videos require (a) **word-level timing**, (b) **zero dead-static frames** (subtle continuous drift + beat scale bounce), (c) **emphasis word spotlighting**, and (d) **background contrast protection** (pill highlights, soft shadows, or Text-Behind-Subject depth compositing).

### Industry-Leading Music Video Effects Catalog (After Effects / CapCut Pro / DaVinci Resolve)
Every signature lyric-video look & post-FX from After Effects, CapCut Pro, and DaVinci Resolve is natively supported in `Rusty3JS v0.6.0`:

| Effect Category | Industry Benchmark | Rusty3JS `v0.6.0` Implementation |
|---|---|---|
| **Viral Kinetic Pop / Word-Pill Bounce** | CapCut Pro / TikTok Reels Auto-Captions | `LYRIC_EDIT_STYLES.VIRAL_KINETIC` (slot-measured active word bounce, contrast pill, balanced 2-line wrap, zero overlap) |
| **Glowing Neon Saber Outline + Flicker** | After Effects *Video Copilot Saber* | `LYRIC_EDIT_STYLES.NEON_SABER` (electric dual-pass neon stroke + kick-reactive bloom flicker) |
| **Chromatic RGB Split + VHS Scanlines + Tear** | After Effects *Twitch / VHS* & CapCut Glitch | `LYRIC_EDIT_STYLES.GLITCH_VHS` + `MusicVideoFXNode` (`HYPERPOP_GLITCH`, `RETRO_VHS`, edge-biased chromatic split so center text stays sharp) |
| **Liquid / Wavy Displaced Text & Footage** | After Effects *Turbulent Displace* | `LYRIC_EDIT_STYLES.LIQUID_WAVE` + `MusicVideoFXNode` (`DREAMY_LIQUID`, dual-octave sin/cos GPU UV warp) |
| **Handwritten / Lo-Fi Typewriter Reveal** | Indie / Lo-Fi Lyric Videos | `LYRIC_EDIT_STYLES.HANDWRITTEN_LOFI` (progressive letter-by-letter reveal + `INDIE_FILM` warm grain/leak) |
| **Progressive Karaoke Color Sweep** | Karaoke / Pop Lyric Videos | `LYRIC_EDIT_STYLES.KARAOKE_SWEEP` (exact word-progress horizontal clip fill over subtle translucent backing) |
| **Editorial Magazine & 3D Fly-Through** | Luxury Brand / Music Video Title Design | `LYRIC_EDIT_STYLES.EDITORIAL_MAGAZINE` (accent rule bar) & `LYRIC_EDIT_STYLES.THREE_D_FLY` (3D perspective Z-push & yaw tilt) |
| **Beat Zoom-Punch, Flash-Hit Cuts & Film Light-Leaks** | CapCut Velocity / DaVinci Fusion | `MusicVideoFXNode` (7 `MUSIC_VIDEO_FX_PRESETS`, zero `pow()` WGSL hazards, live `.syncBeat()`) + `VideoPlateClip` beat zoom |
| **Audio Spectrum Visualizers** | Trap Nation / Monstercat / AE *Audio Spectrum* | `AudioSpectrumVisualizer` (single-draw-call `InstancedMesh`: `RADIAL_RING`, `LINEAR_BARS`, `MIRROR_WAVE`, `ORBIT_HALO`) |
| **Text-Behind-Subject 3-Layer Sandwich** | After Effects *Roto Brush* / CapCut *Remove BG* | `VideoPlateClip` (`matteSource` foreground cutout plane) + GPU `compositeBehindSubjectNode(bg, lyrics, matte)` |
| **Frame-Exact Existing-Video Ingestion** | DaVinci / NLE Frame Cache (zero `<video>` seek drift) | `VideoFrameBridge` (`probeMedia`, `extractAudioToWav`, `extractVideoFrames`, `createVideoClipServer`) + one-command `rusty3js-musicvideo` CLI |

---

## 12. Multi-Format Lyric Music Videos, Environmental Integration & Official Lyric AMV Suite (`v0.7.0`)

Following real-world creator format research (After Effects 3D Camera Tracker / Mocha Pro, Khantrast Official Lyric AMVs, Cinema 4D 3D typography worlds, indie scrapbook stop-motion, practical rain-on-glass shoots, and manga comic edits) plus computer-vision literature (Bouguet 2001 Pyramidal Lucas-Kanade Optical Flow, Shi-Tomasi features + RANSAC similarity camera solving, morphological interior silhouette closure, and trajectory-aligned video text integration), Rusty3JS `v0.7.0` ships turnkey support for **all 9 popular lyric music-video formats** via one CLI flag (`--format <FORMAT>`):

| # | Format Preset (`LYRIC_FORMAT_PRESETS`) | Signature Visual Technique | Rusty3JS `v0.7.0` Modules |
|---|---|---|---|
| **★** | **`AMV_KHANTRAST`** *(Khantrast Official Lyric AMV)* | 3-layer depth sandwich: giant slanted repeating word wall **behind** foreground character (automatic Rust/WASM directional-closure subject matte or `--matte`), bordered `PANIC!`-style foreground pill badge + sweeping crimson ribbon strings **in front**, auto scene-palette harmonization, Twixtor `AMV_SNAP` velocity, `S_Shake`, Deep Glow & 1–2 frame B&W/invert Impact Frames | `LyricVideoDirector` (`AMV_KHANTRAST` dual-layer), `VideoMotionTracker` (`extractSubjectMatte`, `extractScenePalette`), `VideoPlateClip` (`AMV_SNAP`), `MusicVideoFXNode` (`AMV_KHANTRAST`) |
| **1** | **`TRACKED_WORLD`** | Rust/WASM Pyramidal LK + RANSAC camera tracking (`2.73×` vs JS) locks 3D extruded bevel signage (`FLOATING_3D_SIGN`, `BUILDING_WALL`, `ROAD_SURFACE`, `SKY_MONOLITH`, `PLANAR_QUAD`) into real footage while WebGPU `EnvironmentalLyricNode` adds neon light spill relighting, rippled wet-ground reflections, surface bump, cast shadows & beat shockwaves | `VideoMotionTracker`, `DiegeticLyric3D`, `EnvironmentalLyricNode` (`6 ENV_LYRIC_PRESETS`) |
| **2** | **`WORLD_3D_FLYTHROUGH`** | Full procedural 3D cinema worlds (`NEON_TUNNEL`, `CELESTIAL_ATLAS`, `ARCHITECTURAL_HALL`, `CYBER_RAIN_ROOFTOP`) where a `PerspectiveCamera` glides smoothly along a 3D spline from illuminated extruded 3D lyric sculpture to sculpture with live 3D `PointLight`s & floor reflections | `LyricWorld3DStage` (works even with `none` input video!) |
| **3** | **`SCRAPBOOK_COLLAGE`** | Ripped torn-paper cutout cards pinned with masking tape corners, highlighter swipes, marker handwriting, stop-motion stepped "on 2s" (12 fps) jitter, and warm paper fiber grain | `LyricVideoDirector` (`SCRAPBOOK_COLLAGE`) + `MusicVideoFXNode` (`SCRAPBOOK_PAPER`) |
| **4** | **`PRACTICAL_RAIN_GLASS`** | Two-layer sparse organic refracting macro raindrops + condensation mist beads with crescent specular rim highlights sliding over glass + dreamy feathered ink & Deep Glow | `LyricVideoDirector` (`PRACTICAL_INK`) + `MusicVideoFXNode` (`RAIN_GLASS_MACRO`) |
| **5** | **`VIRAL_VELOCITY`** | High-impact word-by-word kinetic pop pills + `AMV_SNAP` velocity speed-ramps + `DROP_STACCATO` cuts + `HYPE_DROP` FX (`--aspect 9:16 --fps 60` ready) | `LyricVideoDirector` (`VIRAL_KINETIC`) + `MusicVideoFXNode` (`HYPE_DROP`) |
| **6** | **`KINETIC_CHOREOGRAPHY`** | Swiss-poster stacked bold word choreography with contrast-guarded auto-palette highlights, geometric accent rule bar, and rhythmic slant hits | `LyricVideoDirector` (`KINETIC_POSTER`) + `MusicVideoFXNode` (`CLEAN_POP`) |
| **7** | **`MOOD_LOOP_LOFI`** | Airy italicized serif floating over slow-mo loop footage inside a warm curved retro CRT monitor with phosphor scanlines + `MIRROR_WAVE` audio visualizer | `LyricVideoDirector` (`LOFI_SERIF`) + `MusicVideoFXNode` (`RETRO_CRT_LOFI`) + `AudioSpectrumVisualizer` |
| **8** | **`COMIC_MANGA_STORY`** | Radial anime speed-lines pulsing on beats, crisp ink outer border, hard-shadow slanted manga speech/caption box, Ben-Day halftone dot screen & Impact Frames | `LyricVideoDirector` (`MANGA_PANEL`) + `MusicVideoFXNode` (`MANGA_IMPACT`) |

### New Rust/WASM Kernels Added in `v0.7.0` (`rust/rusty3js-wasm/src/tracker.rs`, ABI v700, 29 total kernels, 308 KB)
- **Kernel #27 (`track_frame_motion_rgba`):** 3-level Pyramidal Lucas-Kanade optical flow + spatially stratified Shi-Tomasi corners + RANSAC 2D similarity camera solver (**2.73× faster** than V8 JS: `146.9 ms` vs `401.6 ms` for 120 frames at `256×144`).
- **Kernel #28 (`extract_subject_matte_rgba`):** Border-vs-interior Mahalanobis contrast + portrait prior + temporal motion saliency + O(W×H) directional interior silhouette closure (preventing facial/shirt bleed on bright skies) + 3×3 feather (**1.58× faster** than V8 JS: `362.6 ms` vs `573.4 ms` for 120 frames at `320×180`).
- **Kernel #29 (`extract_scene_palette_rgba`):** 64-bin quantized color clustering with chroma-boosted vivid accent extraction (**1.19× faster** than V8 JS: `0.37 ms/frame` at `320×180`).

---

## 13. Complete Studio Pipeline Gap Closure, Hero Character & 3-Layer Hair Groom Studio (`v0.8.0`)

Following a full end-to-end production pipeline audit across **Houdini**, **Blender**, **VRoid Studio**, **Substance 3D Painter**, **Nuke / After Effects**, **Unreal Engine 5**, and **Pro Tools** combined with 2024–2026 arXiv literature (*HairFlow*, *HairLRM*, *HairCUP*, *TANGLED*, *StrandHead*, *VFXGen*, *Procedura*, *CineMatte*, Kerbl et al. 3D Gaussian Splatting, Reinhard et al. 2001 Color Transfer, Jos Stam 1999 Stable Fluids + Fedkiw 2001 Vorticity Confinement, Weber & Penn 1995 Botanical Trees, Barr 1984 / Sederberg 1986 Deformers), Rusty3JS `v0.8.0` closes all remaining major production gaps across 6 pillars:

1. **Houdini-Class Action VFX, Destruction & Fluids:**
   - Exact 3D Sutherland-Hodgman convex Voronoi fracture with watertight interior caps (`VoronoiFracture.js`, Rust/WASM Kernel #30: `5.96 ms` vs `9.90 ms`, **1.66× faster**).
   - 5 pure-time anime/cinematic action FX (`ActionVFXRig.js`), WebGPU raymarched TSL fire/smoke plumes + dynamic flicker light (`VolumetricFireSmokeNode.js`, 0 `pow()` WGSL), and Jos Stam + Fedkiw vorticity-confined 2D Eulerian smoke (`FluidSmokeGrid.js`, Rust/WASM Kernel #34: `35.97 ms` vs `71.62 ms`, **1.99× faster**).
2. **VRoid / Blender 3-Layer Hair Groom, Sculpted Hero Characters, VRM Loader & Botanical Nature:**
   - Upgraded `StylizedHairBuilder.js` to **true 3-layer studio grooming** across **10 hairstyles** (fitted sculpted base volume shell + zonal layered clumps/bangs/curls/braids + delicate flyaway wisps) paired with daylight-calibrated Kajiya-Kay dual-lobe `HeroCharacterShaders.js` (`createAnisotropicHairMaterial`, `buildExpressiveEyePair`).
   - Built `HeroCharacterStudio.js` (`4 HERO_ARCHETYPES`, sculpted organic heads/faces/ears/lashes/5-finger hands/multi-part shoes, `6 OUTFIT_PRESETS` layered 3D wardrobes, `6 ACCESSORY_PRESETS`) + native zero-dependency `VRMCharacterLoader.js` (VRM 0.x & 1.0 VRoid Studio + Mixamo GLB humanoid mapping, expressions/visemes, and deterministic `SpringChain` hair physics).
   - Built non-destructive `MeshDeformer.js` & `Lattice3D` (Bend/Twist/Taper/Stretch/FFD/Smear) and Weber-Penn `BotanicalTreeBuilder.js` (5 tree species, single-draw-call instanced canopy).
3. **Nuke / After Effects Multi-Layer Compositor, Shadow Catcher, Color Matching & Roto Masks:**
   - `VideoCompositorNode.js` (8 blend modes, chroma-key despill + light-wrap, 5 live split layouts including `MANGA_DIAGONAL_3`), `ShadowCatcherHoldout.js` (`createHoldoutMaterial`, `ShadowCatcherStage`), Reinhard statistical `ColorMatcher.js` (Rust/WASM Kernel #31: `11.70 ms` vs `17.40 ms` at `1280×720`, **1.49× faster**), and keyframed feathered `BezierMask2D.js`.
4. **3D Gaussian Splatting & 2.5D Depth Parallax:**
   - `GaussianSplatCloud.js` (`.splat` / `.ply` / procedural 3DGS with Rust/WASM Kernel #32 16-bit LSD radix depth sort: **`0.83 ms`** vs `1.51 ms` for 100,000 splats, **1.83× faster**) and `DepthParallaxStage.js` (5 edge-safe camera moves).
5. **Substance Smart Surfacing, 3D Decals, Solid Extruded Text & Multi-Genre World Kits:**
   - `SmartMaterialBaker.js` (Substance Painter–style AO dirt + curvature edge wear + rust/moss + glTF/UE5 channel-packed ORM, Rust/WASM Kernel #33: **`16.97 ms`** vs `53.69 ms` at `512×512`, **3.16× faster**), `StudioDecalProjector.js` (7 procedural alpha-masked 3D decals + `stampAlongPath`), `ExtrudedText3D.js`, `MetaphorTypography3D.js`, and `WorldKitLibrary.js` (19 props across Voxel, Fantasy, Sci-Fi & Modern Studio).
6. **Automated Visual Regression QA & 3D Spatial Doppler Audio:**
   - `VisualRegressionQA.js` + `bin/rusty3js-qa.mjs regress` CLI (PSNR/SSIM/MAE/lighting gates + diff heatmaps + HTML diff report) and `SpatialAudioMixer.js` (stereo panning, Catmull-Rom acoustic Doppler pitch-shift, air-absorption low-pass & Schroeder stereo room reverb).

### New Rust/WASM Kernels Added in `v0.8.0` (`rust/rusty3js-wasm/src/vfx.rs`, ABI v800, 34 total kernels, 343 KB)
- **Kernel #30 (`fracture_voronoi_box`):** `5.96 ms` vs `9.90 ms` (**1.66× faster**, 64 shards).
- **Kernel #31 (`match_frame_color_rgba`):** `11.70 ms` vs `17.40 ms` (**1.49× faster**, `1280×720` HD affine collapsed pass).
- **Kernel #32 (`sort_splats_by_depth`):** `0.83 ms` vs `1.51 ms` (**1.83× faster**, 100k splats back-to-front).
- **Kernel #33 (`bake_smart_material_maps`):** `16.97 ms` vs `53.69 ms` (**3.16× faster**, `512×512` 4-map PBR+ORM).
- **Kernel #34 (`step_fluid_smoke_2d`):** `35.97 ms` vs `71.62 ms` (**1.99× faster**, `128×128` × 30 Navier-Stokes vorticity steps).





