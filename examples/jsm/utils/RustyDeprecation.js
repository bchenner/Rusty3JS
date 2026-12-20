/**
 * Rusty3JS video-only scope deprecation registry and warning helper.
 *
 * Rusty3JS is strictly an offline cinematic 3D & 2D video-creation engine,
 * not a real-time game or VR/AR headset engine. Inherited Three.js addons
 * that exist solely for live gameplay, WebXR headsets, or wall-clock game
 * physics loops are formally deprecated while remaining import-compatible
 * so external Three.js community addons never break.
 */

const _warned = new Set();
let _warningsEnabled = true;

/**
 * Structured registry of all inherited game-creation and WebXR modules
 * deprecated in Rusty3JS, together with their deterministic video-creation
 * replacements.
 *
 * @type {ReadonlyArray<{id: string, path: string, category: string, reason: string, replacement: string}>}
 */
export const DEPRECATED_GAME_MODULES = Object.freeze( [
	// Live FPS / flight-sim game camera controllers
	Object.freeze( {
		id: 'FirstPersonControls',
		path: 'examples/jsm/controls/FirstPersonControls.js',
		category: 'game-controls',
		reason: 'Live WASD/mouse FPS game controller.',
		replacement: 'CineCamera + CameraRig (rusty3js/cine) for scripted video cameras, or OrbitControls for set-editor viewports.'
	} ),
	Object.freeze( {
		id: 'PointerLockControls',
		path: 'examples/jsm/controls/PointerLockControls.js',
		category: 'game-controls',
		reason: 'Live FPS pointer-lock mouse-look game controller.',
		replacement: 'CineCamera + CameraRig (rusty3js/cine).'
	} ),
	Object.freeze( {
		id: 'FlyControls',
		path: 'examples/jsm/controls/FlyControls.js',
		category: 'game-controls',
		reason: 'Live WASD/QE flight-simulator game controller.',
		replacement: 'CineCamera + CameraRig spline paths (rusty3js/cine).'
	} ),

	// WebXR / VR / AR headset gaming modules
	Object.freeze( {
		id: 'ARButton',
		path: 'examples/jsm/webxr/ARButton.js',
		category: 'webxr',
		reason: 'Live WebXR Augmented Reality headset session launcher.',
		replacement: 'CinemaPipeline + WebCodecsRecorder (rusty3js/cine, rusty3js/offline).'
	} ),
	Object.freeze( {
		id: 'VRButton',
		path: 'examples/jsm/webxr/VRButton.js',
		category: 'webxr',
		reason: 'Live WebXR Virtual Reality headset session launcher.',
		replacement: 'CinemaPipeline + WebCodecsRecorder (rusty3js/cine, rusty3js/offline).'
	} ),
	Object.freeze( {
		id: 'XRButton',
		path: 'examples/jsm/webxr/XRButton.js',
		category: 'webxr',
		reason: 'Live WebXR immersive headset session launcher.',
		replacement: 'CinemaPipeline + WebCodecsRecorder (rusty3js/cine, rusty3js/offline).'
	} ),
	Object.freeze( {
		id: 'WebGLXRFallback',
		path: 'examples/jsm/webxr/WebGLXRFallback.js',
		category: 'webxr',
		reason: 'Live WebXR headset fallback layer.',
		replacement: 'CinemaPipeline (rusty3js/cine).'
	} ),
	Object.freeze( {
		id: 'OculusHandModel',
		path: 'examples/jsm/webxr/OculusHandModel.js',
		category: 'webxr',
		reason: 'Live Oculus/Meta Quest VR hand-tracking model.',
		replacement: 'StylizedCharacterBuilder / GLTFStudioImporter (rusty3js/animation, rusty3js/scene).'
	} ),
	Object.freeze( {
		id: 'OculusHandPointerModel',
		path: 'examples/jsm/webxr/OculusHandPointerModel.js',
		category: 'webxr',
		reason: 'Live VR hand laser-pointer controller.',
		replacement: 'Sequencer + CameraBlocking (rusty3js/animation, rusty3js/cine).'
	} ),
	Object.freeze( {
		id: 'XRControllerModelFactory',
		path: 'examples/jsm/webxr/XRControllerModelFactory.js',
		category: 'webxr',
		reason: 'Live VR/XR motion-controller mesh factory.',
		replacement: 'GLTFStudioImporter (rusty3js/scene).'
	} ),
	Object.freeze( {
		id: 'XREstimatedLight',
		path: 'examples/jsm/webxr/XREstimatedLight.js',
		category: 'webxr',
		reason: 'Live AR camera light-estimation probe.',
		replacement: 'StudioLightRig + IrradianceProbeVolume (rusty3js/cine).'
	} ),
	Object.freeze( {
		id: 'XRHandMeshModel',
		path: 'examples/jsm/webxr/XRHandMeshModel.js',
		category: 'webxr',
		reason: 'Live WebXR hand-tracking mesh.',
		replacement: 'GLTFStudioImporter + IKRig (rusty3js/scene, rusty3js/animation).'
	} ),
	Object.freeze( {
		id: 'XRHandModelFactory',
		path: 'examples/jsm/webxr/XRHandModelFactory.js',
		category: 'webxr',
		reason: 'Live WebXR hand-model factory.',
		replacement: 'GLTFStudioImporter + IKRig (rusty3js/scene, rusty3js/animation).'
	} ),
	Object.freeze( {
		id: 'XRHandPrimitiveModel',
		path: 'examples/jsm/webxr/XRHandPrimitiveModel.js',
		category: 'webxr',
		reason: 'Live WebXR primitive hand-tracking avatar.',
		replacement: 'StylizedCharacterBuilder (rusty3js/animation).'
	} ),
	Object.freeze( {
		id: 'XRPlanes',
		path: 'examples/jsm/webxr/XRPlanes.js',
		category: 'webxr',
		reason: 'Live AR room-plane tracking detector.',
		replacement: 'ArchitecturalKit / StudioPropKit (rusty3js/scene).'
	} ),
	Object.freeze( {
		id: 'Text2D',
		path: 'examples/jsm/webxr/Text2D.js',
		category: 'webxr',
		reason: 'Live WebXR headset floating HUD text helper.',
		replacement: 'Stage2D + RichText2D (rusty3js/2d) or TitleCard3D (rusty3js/mograph).'
	} ),

	// Non-deterministic wall-clock real-time game physics wrappers
	Object.freeze( {
		id: 'AmmoPhysics',
		path: 'examples/jsm/physics/AmmoPhysics.js',
		category: 'game-physics',
		reason: 'Non-deterministic wall-clock setInterval game physics wrapper.',
		replacement: 'PhysicsWorld (rusty3js/fx) — deterministic Rust/WASM XPBD cloth, soft-body & rigid-body solver with exact evaluate(t) frame seeking.'
	} ),
	Object.freeze( {
		id: 'JoltPhysics',
		path: 'examples/jsm/physics/JoltPhysics.js',
		category: 'game-physics',
		reason: 'Non-deterministic wall-clock game physics wrapper.',
		replacement: 'PhysicsWorld (rusty3js/fx) — deterministic Rust/WASM XPBD physics for offline video rendering.'
	} ),
	Object.freeze( {
		id: 'RapierPhysics',
		path: 'examples/jsm/physics/RapierPhysics.js',
		category: 'game-physics',
		reason: 'Non-deterministic wall-clock game physics wrapper.',
		replacement: 'PhysicsWorld (rusty3js/fx) — deterministic Rust/WASM XPBD physics for offline video rendering.'
	} ),
	Object.freeze( {
		id: 'RapierHelper',
		path: 'examples/jsm/helpers/RapierHelper.js',
		category: 'game-physics',
		reason: 'Debug visualizer for deprecated RapierPhysics game wrapper.',
		replacement: 'PhysicsWorld (rusty3js/fx).'
	} ),

	// Legacy game character runtimes & VR minigame demos
	Object.freeze( {
		id: 'MD2Character',
		path: 'examples/jsm/misc/MD2Character.js',
		category: 'game-runtime',
		reason: 'Legacy Quake II keyboard-controlled game character runtime.',
		replacement: 'GLTFStudioImporter + Sequencer + WalkCycleGenerator (rusty3js/scene, rusty3js/animation).'
	} ),
	Object.freeze( {
		id: 'MD2CharacterComplex',
		path: 'examples/jsm/misc/MD2CharacterComplex.js',
		category: 'game-runtime',
		reason: 'Legacy Quake II interactive game player controller.',
		replacement: 'GLTFStudioImporter + Sequencer + WalkCycleGenerator (rusty3js/scene, rusty3js/animation).'
	} ),
	Object.freeze( {
		id: 'MD2Loader',
		path: 'examples/jsm/loaders/MD2Loader.js',
		category: 'game-runtime',
		reason: 'Legacy 1997 Quake II game model format loader.',
		replacement: 'GLTFStudioImporter (rusty3js/scene), GLTFLoader, or USDLoader.'
	} ),
	Object.freeze( {
		id: 'RollerCoaster',
		path: 'examples/jsm/misc/RollerCoaster.js',
		category: 'game-runtime',
		reason: 'VR roller-coaster interactive game demo generator.',
		replacement: 'CameraRig spline track + ProceduralScatter (rusty3js/cine, rusty3js/scene).'
	} ),

	// Live VR/AR & interactive DOM gameplay event handlers
	Object.freeze( {
		id: 'HTMLMesh',
		path: 'examples/jsm/interactive/HTMLMesh.js',
		category: 'game-interaction',
		reason: 'Live WebXR in-headset clickable HTML UI mesh.',
		replacement: 'Stage2D + LayoutAndText2D (rusty3js/2d) or TitleCard3D (rusty3js/mograph).'
	} ),
	Object.freeze( {
		id: 'InteractiveGroup',
		path: 'examples/jsm/interactive/InteractiveGroup.js',
		category: 'game-interaction',
		reason: 'Live VR/DOM pointer raycast interaction group.',
		replacement: 'Sequencer + Stage2D (rusty3js/animation, rusty3js/2d).'
	} ),
	Object.freeze( {
		id: 'InteractionManager',
		path: 'examples/jsm/interaction/InteractionManager.js',
		category: 'game-interaction',
		reason: 'Live DOM pointer-event interaction manager for interactive apps/games.',
		replacement: 'Stage2D + LayoutAndText2D (rusty3js/2d) for deterministic video motion graphics.'
	} ),

	// Live 3D-glasses / cardboard-VR stereo split-screen effects
	Object.freeze( {
		id: 'StereoEffect',
		path: 'examples/jsm/effects/StereoEffect.js',
		category: 'stereo-vr',
		reason: 'Live side-by-side cardboard-VR stereoscopic viewport splitter.',
		replacement: 'CinemaPipeline + CinePostNode (rusty3js/cine).'
	} ),
	Object.freeze( {
		id: 'AnaglyphEffect',
		path: 'examples/jsm/effects/AnaglyphEffect.js',
		category: 'stereo-vr',
		reason: 'Live red/cyan 3D-glasses stereoscopic viewport effect.',
		replacement: 'CinemaPipeline + CinePostNode (rusty3js/cine).'
	} ),
	Object.freeze( {
		id: 'ParallaxBarrierEffect',
		path: 'examples/jsm/effects/ParallaxBarrierEffect.js',
		category: 'stereo-vr',
		reason: 'Live autostereoscopic display barrier splitter.',
		replacement: 'CinemaPipeline + CinePostNode (rusty3js/cine).'
	} ),

	// FPS game static-world capsule collision helper
	Object.freeze( {
		id: 'Octree',
		path: 'examples/jsm/math/Octree.js',
		category: 'game-collision',
		reason: 'FPS game static-level capsule collision octree.',
		replacement: 'PhysicsWorld colliders (rusty3js/fx) or IrradianceProbeVolume Rust BVH (rusty3js/cine).'
	} ),
	Object.freeze( {
		id: 'OctreeHelper',
		path: 'examples/jsm/helpers/OctreeHelper.js',
		category: 'game-collision',
		reason: 'Debug visualizer for deprecated FPS game Octree.',
		replacement: 'IrradianceProbeVolume.createHelper() (rusty3js/cine).'
	} )
] );

const _byId = new Map();
const _byPath = new Map();

for ( let i = 0; i < DEPRECATED_GAME_MODULES.length; i ++ ) {

	const entry = DEPRECATED_GAME_MODULES[ i ];
	_byId.set( entry.id, entry );
	_byPath.set( entry.path, entry );

}

/**
 * Looks up whether a module name or repo-relative path is deprecated as
 * game/XR-only in Rusty3JS.
 *
 * @param {string} nameOrPath - Module symbol name (e.g. `'FirstPersonControls'`) or path.
 * @return {?Object} Matching deprecation metadata entry, or `null` if not deprecated.
 */
export function isDeprecatedGameModule( nameOrPath ) {

	if ( typeof nameOrPath !== 'string' ) return null;

	const normalized = nameOrPath.replace( /\\/g, '/' );
	return _byId.get( normalized ) || _byPath.get( normalized ) || null;

}

/**
 * Emits a one-time console warning when a strictly game/XR-only addon is
 * instantiated in Rusty3JS.
 *
 * @param {string} moduleName - Deprecated module or class name.
 * @param {string} [replacement] - Optional video-creation replacement hint.
 * @return {boolean} `true` if a warning was emitted on this call, `false` if suppressed or already emitted.
 */
export function warnGameOnlyDeprecated( moduleName, replacement ) {

	if ( ! _warningsEnabled || _warned.has( moduleName ) ) return false;

	_warned.add( moduleName );

	const entry = _byId.get( moduleName );
	const alt = replacement || ( entry ? entry.replacement : 'Rusty3JS video-creation modules (rusty3js/cine, rusty3js/fx, rusty3js/2d)' );

	console.warn(
		`[Rusty3JS Deprecated] ${ moduleName } is strictly for live game/XR creation and is deprecated in Rusty3JS (video-creation engine). Use ${ alt }`
	);

	return true;

}

/**
 * Enables or disables runtime deprecation warnings (useful for quiet unit tests).
 *
 * @param {boolean} enabled - Whether warnings should be logged.
 */
export function setDeprecationWarningsEnabled( enabled ) {

	_warningsEnabled = Boolean( enabled );

}

/**
 * Returns whether runtime deprecation warnings are currently enabled.
 *
 * @return {boolean} Current warning state.
 */
export function getDeprecationWarningsEnabled() {

	return _warningsEnabled;

}

/**
 * Clears the deduplication set so warnings can be observed again in tests.
 */
export function resetDeprecationWarnings() {

	_warned.clear();

}
