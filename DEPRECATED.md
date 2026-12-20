# Deprecated Game-Creation & Live XR Modules in Rusty3JS

**Rusty3JS is strictly a 3D & 2D video-creation engine — not a real-time game or VR/AR headset engine.**

Because Rusty3JS is built directly on Three.js (keeping `src/` 100% unmodified so every Three.js community addon keeps working), the repository still contains inherited Three.js addons originally written for live gameplay, first-person shooters, VR/AR headsets, and real-time game physics loops.

All **32 strictly game/XR-only modules** below are formally **deprecated** in Rusty3JS:
- Each carries a `@deprecated` JSDoc tag (shown struck-through in IDEs) and logs a one-time `[Rusty3JS Deprecated]` console warning when instantiated, pointing to the deterministic video-creation replacement.
- None of them are exported from any Rusty3JS video barrel (`rusty3js/offline`, `rusty3js/cine`, `rusty3js/animation`, `rusty3js/scene`, `rusty3js/fx`, `rusty3js/mograph`, `rusty3js/2d`, `rusty3js/stylized`, `rusty3js/wasm`).
- Their files remain import-compatible so third-party Three.js addons never break on import.
- Viewport inspection/staging controls (`OrbitControls`, `TransformControls`, `TrackballControls`, `ArcballControls`, `DragControls`, `MapControls`) are **kept** because set builders and studio preview editors use them just like Blender's viewport.

You can query the deprecation list programmatically from `rusty3js/offline`:

```js
import { DEPRECATED_GAME_MODULES, isDeprecatedGameModule } from 'rusty3js/offline';
```

---

## Deprecated Modules & Video-Creation Replacements

### 1. Live FPS / Flight-Sim Game Camera Controllers (3)

| Deprecated Module | Why Deprecated | Video-Creation Replacement |
|---|---|---|
| `FirstPersonControls` | Live WASD/mouse FPS game controller | `CineCamera` + `CameraRig` (`rusty3js/cine`), or `OrbitControls` for preview viewports |
| `PointerLockControls` | Live FPS mouse-look pointer lock | `CineCamera` + `CameraRig` (`rusty3js/cine`) |
| `FlyControls` | Live WASD/QE flight-sim controller | `CineCamera` + `CameraRig` spline tracks (`rusty3js/cine`) |

### 2. WebXR / VR / AR Headset Gaming Modules (13)

| Deprecated Module | Why Deprecated | Video-Creation Replacement |
|---|---|---|
| `ARButton`, `VRButton`, `XRButton`, `WebGLXRFallback` | Live VR/AR headset session launchers | `CinemaPipeline` + `WebCodecsRecorder` (`rusty3js/cine`, `rusty3js/offline`) |
| `OculusHandModel`, `OculusHandPointerModel`, `XRControllerModelFactory`, `XRHandMeshModel`, `XRHandModelFactory`, `XRHandPrimitiveModel` | Live VR hand-tracking & motion controllers | `StylizedCharacterBuilder`, `GLTFStudioImporter`, `IKRig` (`rusty3js/animation`, `rusty3js/scene`) |
| `XREstimatedLight` | Live AR camera light probe | `StudioLightRig` + `IrradianceProbeVolume` (`rusty3js/cine`) |
| `XRPlanes` | Live AR room-plane detector | `ArchitecturalKit` + `StudioPropKit` (`rusty3js/scene`) |
| `webxr/Text2D` | Live WebXR floating HUD text | `Stage2D` + `RichText2D` (`rusty3js/2d`) or `TitleCard3D` (`rusty3js/mograph`) |

### 3. Non-Deterministic Wall-Clock Game Physics Wrappers (4)

| Deprecated Module | Why Deprecated | Video-Creation Replacement |
|---|---|---|
| `AmmoPhysics`, `JoltPhysics`, `RapierPhysics`, `RapierHelper` | Wall-clock `setInterval` game loops that break offline motion blur & frame scrubbing | `PhysicsWorld` (`rusty3js/fx`) — deterministic Rust/WASM XPBD cloth, soft-body & rigid-body physics with exact `evaluate(t)` frame seeking |

### 4. Legacy Game Character Runtimes & VR Minigame Demos (4)

| Deprecated Module | Why Deprecated | Video-Creation Replacement |
|---|---|---|
| `MD2Character`, `MD2CharacterComplex`, `MD2Loader` | 1997 Quake II keyboard-controlled game player format | `GLTFStudioImporter` + `Sequencer` + `WalkCycleGenerator` (`rusty3js/scene`, `rusty3js/animation`) |
| `RollerCoaster` | VR roller-coaster interactive game demo | `CameraRig` spline tracks + `ProceduralScatter` (`rusty3js/cine`, `rusty3js/scene`) |

### 5. Live VR/AR & Gameplay Pointer Interaction (3)

| Deprecated Module | Why Deprecated | Video-Creation Replacement |
|---|---|---|
| `HTMLMesh`, `InteractiveGroup`, `InteractionManager` | Live headset/browser clickable UI overlays for interactive apps & games | `Stage2D`, `LayoutAndText2D` (`rusty3js/2d`), `TitleCard3D` (`rusty3js/mograph`), `Sequencer` (`rusty3js/animation`) |

### 6. Live 3D-Glasses / Cardboard-VR Stereo Split-Screen Effects (3)

| Deprecated Module | Why Deprecated | Video-Creation Replacement |
|---|---|---|
| `StereoEffect`, `AnaglyphEffect`, `ParallaxBarrierEffect` | Live red/cyan 3D glasses & cardboard VR splitters | `CinemaPipeline` + `CinePostNode` (`rusty3js/cine`) |

### 7. FPS Game Static-Level Collision Octree (2)

| Deprecated Module | Why Deprecated | Video-Creation Replacement |
|---|---|---|
| `Octree`, `OctreeHelper` | FPS game capsule-vs-level collision helper | `PhysicsWorld` colliders (`rusty3js/fx`) or `IrradianceProbeVolume` Rust BVH (`rusty3js/cine`) |
