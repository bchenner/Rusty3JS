/**
 * TypeScript declarations for `rusty3js/fx` (`examples/jsm/fx/FX.js`).
 */

// ---------------------------------------------------------------------------
// Lightweight Structural Three.js Interfaces
// ---------------------------------------------------------------------------

export interface Vector3Like {
	x: number;
	y: number;
	z: number;
	set?( x: number, y: number, z: number ): this;
	copy?( v: Vector3Like ): this;
	clone?(): Vector3Like;
}

export interface Vector3ObjectLike extends Vector3Like {
	set( x: number, y: number, z: number ): this;
	setScalar( scalar: number ): this;
	copy( v: Vector3Like ): this;
	clone(): Vector3ObjectLike;
}

export interface EulerLike {
	x: number;
	y: number;
	z: number;
	order?: string;
}

export interface EulerObjectLike extends EulerLike {
	set( x: number, y: number, z: number, order?: string ): this;
}

export interface QuaternionLike {
	x: number;
	y: number;
	z: number;
	w: number;
}

export interface ColorLike {
	r: number;
	g: number;
	b: number;
}

export type ColorRepresentation = number | string | ColorLike;

export interface Box3Like {
	min: Vector3Like;
	max: Vector3Like;
}

export interface Object3DLike {
	name?: string;
	type?: string;
	position: Vector3ObjectLike;
	rotation?: EulerObjectLike;
	quaternion?: QuaternionLike;
	scale?: Vector3ObjectLike;
	visible?: boolean;
	parent?: Object3DLike | null;
	children?: Object3DLike[];
	userData?: Record<string, unknown>;
}

export interface BufferGeometryLike {
	isBufferGeometry?: boolean;
	dispose?(): void;
}

export interface MaterialLike {
	isMaterial?: boolean;
	dispose?(): void;
}

export interface MeshLike extends Object3DLike {
	isMesh?: boolean;
	geometry: BufferGeometryLike;
	material: MaterialLike | MaterialLike[];
}

export interface InstancedMeshLike extends MeshLike {
	isInstancedMesh?: boolean;
	count: number;
}

export interface CurveLike<T = Vector3Like> {
	getPoint( t: number, optionalTarget?: T ): T;
	getPointAt?( u: number, optionalTarget?: T ): T;
}

// ---------------------------------------------------------------------------
// DeterministicParticles (`examples/jsm/fx/DeterministicParticles.js`)
// ---------------------------------------------------------------------------

export type ParticlePresetName =
	| 'DUST_MOTES'
	| 'RAIN_STREAKS'
	| 'SNOW_FLURRIES'
	| 'EMBERS_SPARKS'
	| 'FIREFLIES'
	| 'COMIC_SPEED_LINES';

export type ParticleVec3Input = Vector3Like | [ number, number, number ] | { x?: number; y?: number; z?: number };

export type ParticleBoundsInput = Box3Like | { min: ParticleVec3Input; max: ParticleVec3Input };

export interface ParticlePresetConfig {
	readonly name: ParticlePresetName;
	readonly label: string;
	readonly description: string;
	readonly count: number;
	readonly bounds: Readonly<{
		min: readonly [ number, number, number ];
		max: readonly [ number, number, number ];
	}>;
	readonly velocity: readonly [ number, number, number ];
	readonly velocityVariance: readonly [ number, number, number ];
	readonly turbulence: number;
	readonly turbulenceFrequency: number;
	readonly size: number;
	readonly sizeVariance: number;
	readonly aspect: readonly [ number, number ];
	readonly pulseAmount: number;
	readonly pulseSpeed: number;
	readonly spinSpeed: number;
	readonly velocityStretch: boolean;
	readonly stretchFactor: number;
	readonly billboard: boolean;
	readonly radialMode: boolean;
	readonly radialInnerFraction: number;
	readonly edgeFade: number;
	readonly lifespanFade: boolean;
	readonly lifespan: number;
	readonly color: number;
	readonly palette: readonly number[];
	readonly opacity: number;
	readonly blending: number;
	readonly depthWrite: boolean;
}

export declare const PARTICLE_PRESETS: Readonly<Record<ParticlePresetName, ParticlePresetConfig>>;

export interface DeterministicParticlesOptions {
	preset?: ParticlePresetName | string | Partial<ParticlePresetConfig>;
	count?: number;
	bounds?: ParticleBoundsInput;
	seed?: number | string;
	velocity?: ParticleVec3Input;
	turbulence?: number;
	turbulenceFrequency?: number;
	size?: number;
	sizeVariance?: number;
	velocityStretch?: boolean;
	stretchFactor?: number;
	billboard?: boolean;
	edgeFade?: number;
	lifespanFade?: boolean;
	lifespan?: number;
	color?: ColorRepresentation;
	palette?: ColorRepresentation[];
	opacity?: number;
	blending?: number;
	geometry?: BufferGeometryLike;
	material?: MaterialLike;
}

export interface ParticleState {
	position: Vector3Like;
	velocity: Vector3Like;
	quaternion: QuaternionLike;
	scale: Vector3Like;
	color: ColorLike;
	fade: number;
	age: number;
	speed: number;
	timeSeconds: number;
}

export declare class DeterministicParticles {
	readonly isDeterministicParticles: true;
	presetName: string;
	seed: number | string;
	count: number;
	turbulence: number;
	turbulenceFrequency: number;
	size: number;
	sizeVariance: number;
	velocityStretch: boolean;
	stretchFactor: number;
	billboard: boolean;
	edgeFade: number;
	lifespanFade: boolean;
	lifespan: number;
	opacity: number;
	blending: number;
	bounds: { min: [ number, number, number ]; max: [ number, number, number ] };
	mesh: InstancedMeshLike;

	constructor( options?: DeterministicParticlesOptions );

	evaluate( timeSeconds: number, camera?: Object3DLike | null ): this;
	setWind( x: number, y?: number, z?: number ): this;
	setWind( wind: ParticleVec3Input ): this;
	setBounds( bounds: ParticleBoundsInput ): this;
	setBounds( min: ParticleVec3Input, max: ParticleVec3Input ): this;
	getParticleState(
		index: number,
		timeSeconds: number,
		target?: Partial<ParticleState> | null
	): ParticleState;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// AudioReactiveDriver (`examples/jsm/fx/AudioReactiveDriver.js`)
// ---------------------------------------------------------------------------

export type AudioBandName = 'rms' | 'peak' | 'bass' | 'mid' | 'treble' | 'onset' | 'speechGate';

export interface ParsedWavBuffer {
	sampleRate: number;
	numChannels: number;
	bitsPerSample: number;
	duration: number;
	samples: Float32Array;
}

export declare function parseWavBuffer( arrayBufferOrUint8Array: ArrayBuffer | ArrayBufferView ): ParsedWavBuffer;

export interface AnalyzePCMOptions {
	hopFps?: number;
	fftSize?: number;
	bassRange?: [ number, number ];
	midRange?: [ number, number ];
	trebleRange?: [ number, number ];
	speechThreshold?: number;
	normalize?: boolean;
}

export interface AudioEnvelopeFrames<T = Float32Array> {
	rms: T;
	peak: T;
	bass: T;
	mid: T;
	treble: T;
	onset: T;
	speechGate: T;
}

export interface AudioEnvelope {
	fps: number;
	duration: number;
	frameCount: number;
	frames: AudioEnvelopeFrames<Float32Array>;
}

export interface SerializedAudioEnvelope {
	version: 1;
	fps: number;
	duration: number;
	frameCount: number;
	frames: AudioEnvelopeFrames<number[]>;
}

export interface AudioEnvelopeInput {
	fps?: number;
	duration?: number;
	frameCount?: number;
	frames: Partial<AudioEnvelopeFrames<Float32Array | ArrayLike<number>>>;
}

export interface AudioPCMConstructorOptions extends AnalyzePCMOptions {
	samples: Float32Array | ArrayLike<number>;
	sampleRate: number;
}

export interface AudioBandSample {
	rms: number;
	peak: number;
	bass: number;
	mid: number;
	treble: number;
	onset: number;
	speechGate: number;
	timeSeconds: number;
}

export declare function analyzePCMToEnvelope(
	samples: Float32Array | ArrayLike<number>,
	sampleRate: number,
	options?: AnalyzePCMOptions
): AudioEnvelope;

export declare class AudioReactiveDriver {
	readonly isAudioReactiveDriver: true;
	fps: number;
	duration: number;
	frameCount: number;
	frames: AudioEnvelopeFrames<Float32Array>;

	constructor( envelopeOrOptions: AudioEnvelopeInput | AudioPCMConstructorOptions );

	static fromWavBuffer( buffer: ArrayBuffer | ArrayBufferView, options?: AnalyzePCMOptions ): AudioReactiveDriver;
	static fromJSON( json: string | SerializedAudioEnvelope | AudioEnvelopeInput ): AudioReactiveDriver;

	evaluate( timeSeconds: number, target?: AudioBandSample | null ): AudioBandSample;
	driveProperty(
		timeSeconds: number,
		band: AudioBandName,
		minOut: number,
		maxOut: number,
		curve?: number
	): number;
	toJSON(): SerializedAudioEnvelope;
}

// ---------------------------------------------------------------------------
// MotionRibbon (`examples/jsm/fx/MotionRibbon.js`)
// ---------------------------------------------------------------------------

export type MotionRibbonTaperCurve = 'linear' | 'smooth' | 'flame' | 'constant' | ( ( age: number ) => number );

export type MotionRibbonSamplePosition = (
	t: number,
	target: Vector3Like
) => Vector3Like | { x: number; y: number; z: number } | void;

export interface MotionRibbonOptions {
	samplePosition?: MotionRibbonSamplePosition | null;
	curve?: CurveLike<Vector3Like> | null;
	curveDuration?: number;
	curveLoop?: boolean;
	segments?: number;
	trailDuration?: number;
	minTime?: number;
	width?: number;
	taperCurve?: MotionRibbonTaperCurve;
	billboard?: boolean;
	colorStart?: ColorRepresentation;
	colorEnd?: ColorRepresentation;
	opacity?: number;
	additive?: boolean;
	material?: MaterialLike | null;
}

export declare class MotionRibbon implements MeshLike {
	readonly isObject3D: true;
	readonly isMesh: true;
	readonly isMotionRibbon: true;
	name: string;
	type: 'MotionRibbon' | string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	geometry: BufferGeometryLike;
	material: MaterialLike;
	readonly segments: number;
	samplePosition: MotionRibbonSamplePosition | null;
	curve: CurveLike<Vector3Like> | null;
	curveDuration: number;
	curveLoop: boolean;
	trailDuration: number;
	minTime: number;
	width: number;
	taperCurve: MotionRibbonTaperCurve;
	billboard: boolean;
	colorStart: ColorLike;
	colorEnd: ColorLike;
	opacity: number;
	additive: boolean;

	constructor( options?: MotionRibbonOptions );

	evaluate( time: number, camera?: Object3DLike | null ): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// PhysicsWorld — Deterministic Rust/WASM XPBD Physics (`examples/jsm/fx/PhysicsWorld.js`)
// ---------------------------------------------------------------------------

export interface PhysicsWasmBridge {
	stepCloth?( state: Record<string, unknown> ): boolean;
	stepRigidBodies?( state: Record<string, unknown> ): boolean;
	memory?: WebAssembly.Memory;
	wasm_alloc?: ( size: number ) => number;
	wasm_dealloc?: ( ptr: number, size: number ) => void;
	xpbd_step_cloth?: ( ...args: number[] ) => void;
	xpbd_step_rigid_bodies?: ( ...args: number[] ) => void;
}

export declare function setPhysicsWasmBridge( bridge: PhysicsWasmBridge | null ): void;
export declare function getPhysicsWasmBridge(): PhysicsWasmBridge | null;

export interface ClothBodyOptions {
	width?: number;
	height?: number;
	segmentsX?: number;
	segmentsY?: number;
	position?: ParticleVec3Input;
	rotation?: [ number, number, number ] | EulerLike;
	mass?: number;
	stretchCompliance?: number;
	shearCompliance?: number;
	bendCompliance?: number;
	drag?: number;
	friction?: number;
	wind?: { direction?: ParticleVec3Input; strength?: number; turbulence?: number };
	material?: MaterialLike | null;
	mesh?: MeshLike | null;
}

export declare class ClothBody {
	readonly isClothBody: true;
	mesh: MeshLike;
	geometry: BufferGeometryLike;
	mass: number;
	stretchCompliance: number;
	shearCompliance: number;
	bendCompliance: number;
	drag: number;
	friction: number;
	positions: Float32Array;
	velocities: Float32Array;
	invMasses: Float32Array;
	readonly particleCount: number;

	constructor( options?: ClothBodyOptions );

	pinVertex( vertexIndex: number ): this;
	unpinVertex( vertexIndex: number, mass?: number ): this;
	pinEdge( edge: 'top' | 'bottom' | 'left' | 'right' ): this;
	pinToObject( vertexIndex: number, object3D: Object3DLike, localOffset?: ParticleVec3Input ): this;
	setWind( options: { direction?: ParticleVec3Input; strength?: number; turbulence?: number } ): this;
	syncGeometry(): this;
	reset(): this;
	dispose(): void;
}

export interface SoftBodyOptions {
	geometry?: BufferGeometryLike | null;
	mesh?: MeshLike | null;
	radius?: number;
	detail?: number;
	position?: ParticleVec3Input;
	mass?: number;
	stiffness?: number;
	compliance?: number;
	volumeCompliance?: number;
	drag?: number;
	friction?: number;
	material?: MaterialLike | null;
}

export declare class SoftBody {
	readonly isSoftBody: true;
	mesh: MeshLike;
	geometry: BufferGeometryLike;
	mass: number;
	stiffness: number;
	volumeCompliance: number;
	readonly restVolume: number;
	positions: Float32Array;
	velocities: Float32Array;

	constructor( options?: SoftBodyOptions );

	getVolume(): number;
	getCenter( target?: Vector3Like ): Vector3Like;
	applyImpulse( impulse: ParticleVec3Input ): this;
	syncGeometry(): this;
	reset(): this;
	dispose(): void;
}

export interface RigidBodyOptions {
	object?: Object3DLike | null;
	shape?: 'sphere' | 'box';
	radius?: number;
	halfExtents?: ParticleVec3Input;
	mass?: number;
	restitution?: number;
	friction?: number;
	position?: ParticleVec3Input;
	velocity?: ParticleVec3Input;
	angularVelocity?: ParticleVec3Input;
	isStatic?: boolean;
}

export declare class RigidBody {
	readonly isRigidBody: true;
	object: Object3DLike | null;
	shape: 'sphere' | 'box';
	mass: number;
	invMass: number;
	restitution: number;
	friction: number;
	position: Vector3ObjectLike;
	velocity: Vector3ObjectLike;
	quaternion: QuaternionLike;
	angularVelocity: Vector3ObjectLike;

	constructor( object: Object3DLike, options?: RigidBodyOptions );

	applyImpulse( impulse: ParticleVec3Input, worldPoint?: ParticleVec3Input | null ): this;
	syncObject(): this;
	syncFromObject(): this;
	reset(): this;
}

export interface PhysicsWorldOptions {
	gravity?: ParticleVec3Input;
	groundY?: number | null;
	fixedDt?: number;
	substeps?: number;
	snapshotIntervalSteps?: number;
	maxSnapshots?: number;
}

export declare class PhysicsWorld {
	readonly isPhysicsWorld: true;
	gravity: Vector3ObjectLike;
	groundY: number | null;
	fixedDt: number;
	substeps: number;
	simTime: number;
	clothBodies: ClothBody[];
	softBodies: SoftBody[];
	rigidBodies: RigidBody[];

	constructor( options?: PhysicsWorldOptions );

	addSphereCollider( centerOrObject: ParticleVec3Input | Object3DLike, radius: number, options?: Record<string, unknown> ): Record<string, unknown>;
	addCapsuleCollider( pA: ParticleVec3Input, pB: ParticleVec3Input, radius: number, options?: Record<string, unknown> ): Record<string, unknown>;
	addBoxCollider( minOrCenter: ParticleVec3Input | Object3DLike, maxOrHalfExtents?: ParticleVec3Input, options?: Record<string, unknown> ): Record<string, unknown>;
	addCloth( clothOrOptions: ClothBody | ClothBodyOptions ): ClothBody;
	addSoftBody( softOrOptions: SoftBody | SoftBodyOptions ): SoftBody;
	addRigidBody( rigidOrOptions: RigidBody | RigidBodyOptions ): RigidBody;
	step( dt?: number ): this;
	evaluate( timeSeconds: number ): this;
	reset(): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// CharacterClothAttachment (`examples/jsm/fx/CharacterClothAttachment.js`)
// ---------------------------------------------------------------------------

export type ClothGarmentPresetName = 'HERO_CAPE' | 'FLOWING_SCARF' | 'TRAVEL_PONCHO';

export interface ClothGarmentPresetConfig {
	readonly name: ClothGarmentPresetName;
	readonly widthRatio: number;
	readonly lengthRatio: number;
	readonly segX: number;
	readonly segY: number;
	readonly backOffsetRatio: number;
	readonly collarHeightRatio: number;
	readonly color: number;
	readonly roughness: number;
	readonly stretchCompliance: number;
	readonly bendCompliance: number;
	readonly damping: number;
}

export declare const CLOTH_GARMENT_PRESETS: Readonly<Record<ClothGarmentPresetName, ClothGarmentPresetConfig>>;

export interface AttachCharacterClothOptions {
	preset?: ClothGarmentPresetName | string;
	material?: MaterialLike | null;
	color?: ColorRepresentation;
	width?: number;
	length?: number;
	segX?: number;
	segY?: number;
	wind?: ParticleVec3Input | { direction?: ParticleVec3Input; strength?: number; turbulence?: number };
	colliderPadding?: number;
}

export interface AttachedCharacterClothHandle {
	readonly preset: ClothGarmentPresetName;
	readonly mesh: MeshLike;
	readonly clothBody: ClothBody;
	readonly physicsWorld: PhysicsWorld;
	readonly ownsWorld: boolean;
	readonly colliders: {
		torso: Record<string, unknown>;
		pelvis: Record<string, unknown>;
		head: Record<string, unknown>;
	};
	syncAnchors(): void;
	step( dt?: number ): void;
	evaluate( timeSeconds: number, poseCallback?: ( ( t: number ) => void ) | null, options?: { preRollSeconds?: number; dt?: number } ): void;
	dispose(): void;
}

export declare function attachCharacterCloth(
	characterRig: Record<string, unknown>,
	physicsWorld?: PhysicsWorld | null,
	options?: AttachCharacterClothOptions
): AttachedCharacterClothHandle;

// ---------------------------------------------------------------------------
// BeatGridAnalyzer (`examples/jsm/fx/BeatGridAnalyzer.js`)
// ---------------------------------------------------------------------------

export interface BeatGridDropEvent {
	time: number;
	barIndex: number;
	energyJump: number;
	strength: number;
}

export interface BeatGridSection {
	label: 'intro' | 'verse' | 'buildup' | 'drop' | 'chorus' | 'outro' | string;
	start: number;
	end: number;
	energy: number;
}

export interface BeatGridSample {
	time: number;
	beatIndex: number;
	beatPhase: number;
	beatKick: number;
	barIndex: number;
	beatInBar: number;
	downbeatKick: number;
	isDrop: boolean;
	dropKick: number;
	energy: number;
	onset: number;
	bassFlux: number;
	section: string;
}

export interface BeatGridInitData {
	bpm: number;
	confidence?: number;
	beatsPerBar?: number;
	downbeatOffset?: number;
	duration: number;
	frameRate?: number;
	backend?: 'wasm' | 'js' | 'synthetic' | string;
	beats: ArrayLike<number>;
	bars: ArrayLike<number>;
	drops?: BeatGridDropEvent[];
	sections?: BeatGridSection[];
	onsetCurve?: ArrayLike<number>;
	energyCurve?: ArrayLike<number>;
	bassFluxCurve?: ArrayLike<number>;
}

export interface BeatGridAnalyzeOptions {
	minBpm?: number;
	maxBpm?: number;
	fftSize?: number;
	hopSize?: number;
	beatsPerBar?: number;
	useWasm?: boolean;
}

export type BeatGridWasmBridgeFn = (
	samples: Float32Array,
	window: Float32Array,
	starts: Int32Array,
	edges: Uint32Array,
	loud: boolean
) => Float32Array | null;

export declare function setBeatGridWasmBridge( bridge: BeatGridWasmBridgeFn | null ): void;
export declare function getBeatGridWasmBridge(): BeatGridWasmBridgeFn | null;

export declare class BeatGrid {
	readonly isBeatGrid: true;
	bpm: number;
	confidence: number;
	beatsPerBar: number;
	downbeatOffset: number;
	duration: number;
	frameRate: number;
	backend: string;
	beats: number[];
	bars: number[];
	drops: BeatGridDropEvent[];
	sections: BeatGridSection[];
	onsetCurve: Float32Array;
	energyCurve: Float32Array;
	bassFluxCurve: Float32Array;

	constructor( data: BeatGridInitData );

	static fromWavBuffer( buffer: ArrayBuffer | ArrayBufferView, options?: BeatGridAnalyzeOptions ): BeatGrid;
	static fromJSON( json: string | BeatGridInitData ): BeatGrid;

	getBeatTime( beatNumber: number ): number;
	getBarTime( barNumber: number ): number;
	snapToNearestBeat( timeSeconds: number, maxDeltaSeconds?: number ): number;
	sample( timeSeconds: number, target?: Partial<BeatGridSample> | null ): BeatGridSample;
	snapToBeat( timeSeconds: number, maxDeltaSeconds?: number ): number;
	snapToBar( timeSeconds: number, maxDeltaSeconds?: number ): number;
	toJSON(): BeatGridInitData;
}

export declare function analyzeBeatGrid(
	samples: Float32Array | ArrayLike<number>,
	sampleRate: number,
	options?: BeatGridAnalyzeOptions
): BeatGrid;

// ---------------------------------------------------------------------------
// VoronoiFracture (`examples/jsm/fx/VoronoiFracture.js`)
// ---------------------------------------------------------------------------

export type FracturePatternName =
	| 'UNIFORM'
	| 'RADIAL_IMPACT'
	| 'BRICK_GRID'
	| 'SHATTER_GLASS'
	| 'CLUSTERED';

export declare const FRACTURE_PATTERNS: Readonly<Record<FracturePatternName, FracturePatternName>>;

export type FractureWasmBridgeFn = (
	sx: number,
	sy: number,
	sz: number,
	seeds: Float32Array,
	seedCount: number
) => {
	positions: Float32Array;
	normals: Float32Array;
	uvs: Float32Array;
	shardOffsets: Uint32Array;
	shardCounts: Uint32Array;
	centroids: Float32Array;
	volumes: Float32Array;
	vertexCount: number;
} | null;

export declare function setFractureWasmBridge( fn: FractureWasmBridgeFn | null ): void;
export declare function getFractureWasmBridge(): FractureWasmBridgeFn | null;

export interface GenerateVoronoiSeedsOptions {
	pattern?: FracturePatternName | string;
	seed?: number;
	impactPoint?: ParticleVec3Input;
	jitter?: number;
	clusterCount?: number;
	spread?: number;
}

export declare function generateVoronoiSeeds(
	boxSize?: ParticleVec3Input,
	count?: number,
	options?: GenerateVoronoiSeedsOptions
): Float32Array;

export interface VoronoiShardDescriptor {
	index: number;
	geometry: BufferGeometryLike;
	centroid: Vector3Like;
	volume: number;
	mass: number;
	halfExtents: Vector3Like;
}

export interface FractureBoxVoronoiOptions extends GenerateVoronoiSeedsOptions {
	size?: ParticleVec3Input;
	shardCount?: number;
	seeds?: Float32Array | ArrayLike<number>;
	density?: number;
	useWasm?: boolean;
}

export interface FractureBoxVoronoiResult {
	shards: VoronoiShardDescriptor[];
	totalTriangles: number;
	backend: 'wasm' | 'js' | string;
}

export declare function fractureBoxVoronoi( options?: FractureBoxVoronoiOptions ): FractureBoxVoronoiResult;

export interface FracturedBodyOptions extends FractureBoxVoronoiOptions {
	material?: MaterialLike | null;
	interiorMaterial?: MaterialLike | null;
	color?: ColorRepresentation;
	interiorColor?: ColorRepresentation;
	triggerTime?: number;
	impulseStrength?: number;
	explosionTime?: number;
	explosionForce?: number;
	explosionRadius?: number;
	impactPoint?: ParticleVec3Input;
	gravity?: number;
	groundY?: number | null;
	restitution?: number;
	drag?: number;
	spinSpeed?: number;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export interface FracturedBodyEvaluation {
	time: number;
	exploded: boolean;
	elapsed: number;
	activeShards: number;
}

export declare class FracturedBody implements Object3DLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isFracturedBody: true;
	name: string;
	type: string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	shards: Array<VoronoiShardDescriptor & { mesh: MeshLike }>;
	triggerTime: number;

	constructor( options?: FracturedBodyOptions );

	evaluate( timeSeconds: number ): this;
	attachToPhysicsWorld( physicsWorld: PhysicsWorld, options?: Record<string, unknown> ): RigidBody[];
	dispose(): void;
}

// ---------------------------------------------------------------------------
// ActionVFXRig (`examples/jsm/fx/ActionVFXRig.js`)
// ---------------------------------------------------------------------------

export type ActionVFXPresetName =
	| 'SWORD_SLASH'
	| 'SHOCKWAVE_RING'
	| 'ENERGY_BEAM'
	| 'LIGHTNING_BOLT'
	| 'IMPACT_BURST';

export interface ActionVFXPresetConfig {
	readonly id: ActionVFXPresetName;
	readonly label: string;
	readonly duration: number;
	readonly color: number;
	readonly coreColor: number;
	readonly outerColor: number;
	readonly [ key: string ]: unknown;
}

export declare const ACTION_VFX_PRESETS: Readonly<Record<ActionVFXPresetName, ActionVFXPresetConfig>>;

export interface ActionVFXRigOptions {
	preset?: ActionVFXPresetName | string;
	triggerTime?: number;
	duration?: number;
	loop?: boolean;
	loopPeriod?: number;
	scale?: number;
	color?: ColorRepresentation;
	coreColor?: ColorRepresentation;
	outerColor?: ColorRepresentation;
	origin?: ParticleVec3Input;
	target?: ParticleVec3Input;
	radius?: number;
	arcAngle?: number;
	seed?: number;
	intensity?: number;
	audioDriver?: { evaluate( time: number ): Record<string, number> } | null;
}

export interface ActionVFXEvaluation {
	time: number;
	active: boolean;
	progress: number;
	intensity: number;
	preset: ActionVFXPresetName | string;
}

export declare class ActionVFXRig implements Object3DLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isActionVFXRig: true;
	name: string;
	type: string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	presetName: ActionVFXPresetName | string;
	triggerTime: number;
	duration: number;

	constructor( options?: ActionVFXRigOptions );

	evaluate( timeSeconds: number ): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// FluidSmokeGrid (`examples/jsm/fx/FluidSmokeGrid.js`)
// ---------------------------------------------------------------------------

export type FluidPresetName =
	| 'RISING_SMOKE'
	| 'INK_IN_WATER'
	| 'CAMPFIRE_TURBULENCE'
	| 'WIND_TUNNEL_WAKE';

export interface FluidPresetConfig {
	readonly id: FluidPresetName;
	readonly label: string;
	readonly vorticity: number;
	readonly buoyancy: number;
	readonly dissipation: number;
	readonly colorLow: readonly [ number, number, number ];
	readonly colorHigh: readonly [ number, number, number ];
	readonly [ key: string ]: unknown;
}

export declare const FLUID_PRESETS: Readonly<Record<FluidPresetName, FluidPresetConfig>>;

export type FluidWasmBridgeFn = ( state: {
	nx: number;
	ny: number;
	dt: number;
	vorticity: number;
	buoyancy: number;
	dissipation: number;
	u: Float32Array;
	v: Float32Array;
	dens: Float32Array;
	temp: Float32Array;
	solid?: Uint8Array | null;
} ) => boolean;

export declare function setFluidWasmBridge( fn: FluidWasmBridgeFn | null ): void;
export declare function getFluidWasmBridge(): FluidWasmBridgeFn | null;

export interface FluidEmitterConfig {
	x?: number;
	y?: number;
	radius?: number;
	density?: number;
	temperature?: number;
	vx?: number;
	vy?: number;
	swirl?: number;
	pulseFreq?: number;
}

export interface FluidSmokeGridOptions {
	preset?: FluidPresetName | string;
	nx?: number;
	ny?: number;
	width?: number;
	height?: number;
	fixedDt?: number;
	vorticity?: number;
	buoyancy?: number;
	dissipation?: number;
	colorLow?: ColorRepresentation | readonly [ number, number, number ];
	colorHigh?: ColorRepresentation | readonly [ number, number, number ];
	opacity?: number;
	emitters?: FluidEmitterConfig[];
	useWasm?: boolean;
}

export interface FluidSmokeEvaluation {
	time: number;
	steps: number;
	backend: 'wasm' | 'js' | string;
	totalDensity: number;
	maxSpeed: number;
}

export declare class FluidSmokeGrid implements Object3DLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isFluidSmokeGrid: true;
	name: string;
	type: string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	readonly nx: number;
	readonly ny: number;
	fixedDt: number;
	vorticity: number;
	buoyancy: number;
	dissipation: number;
	u: Float32Array;
	v: Float32Array;
	dens: Float32Array;
	temp: Float32Array;
	solid: Uint8Array;
	textureData: Uint8Array;
	texture: Record<string, unknown>;
	mesh: MeshLike;

	constructor( options?: FluidSmokeGridOptions );

	addEmitter( config?: FluidEmitterConfig ): this;
	addObstacleCircle( cx: number, cy: number, radius: number ): this;
	reset(): this;
	step( dt?: number ): this;
	evaluate( timeSeconds: number ): this;
	updateTexture(): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// SceneCollisionSystem (Toggleable 3D Collision Physics & Camera Clearance)
// ---------------------------------------------------------------------------

export type CollisionMode = 'STATIC' | 'DYNAMIC' | 'KINEMATIC';
export type CollisionShape = 'AUTO' | 'BOX' | 'SPHERE' | 'CAPSULE';
export type CollisionVec3Input = Vector3Like | readonly [ number, number, number ];

export declare const COLLISION_MODES: Readonly<{
	STATIC: 'STATIC';
	DYNAMIC: 'DYNAMIC';
	KINEMATIC: 'KINEMATIC';
}>;

export declare const COLLISION_SHAPES: Readonly<{
	AUTO: 'AUTO';
	BOX: 'BOX';
	SPHERE: 'SPHERE';
	CAPSULE: 'CAPSULE';
}>;

export declare const COLLISION_LAYERS: Readonly<{
	NONE: number;
	DEFAULT: number;
	ENVIRONMENT: number;
	CHARACTER: number;
	PROP: number;
	CAMERA: number;
	VFX: number;
	ALL: number;
}>;

export interface CollisionContact {
	bodyA: CollisionBody;
	bodyB: CollisionBody | null;
	normal: Vector3ObjectLike;
	penetration: number;
	point: Vector3ObjectLike;
	relativeSpeed: number;
}

export interface SceneCollisionSystemOptions {
	enabled?: boolean;
	gravity?: CollisionVec3Input;
	floorY?: number | null;
	floorRestitution?: number;
	floorFriction?: number;
	substeps?: number;
	solverIterations?: number;
	onCollision?: ( ( contact: CollisionContact ) => void ) | null;
	snapshotInterval?: number;
}

export interface CollisionBodyOptions {
	mode?: CollisionMode;
	shape?: CollisionShape;
	collisionEnabled?: boolean;
	layer?: number;
	mask?: number;
	mass?: number;
	restitution?: number;
	friction?: number;
	linearDamping?: number;
	velocity?: CollisionVec3Input;
	preventPhasing?: boolean;
	radius?: number;
	halfHeight?: number;
	height?: number;
	halfExtents?: CollisionVec3Input;
	size?: CollisionVec3Input;
	centerOffset?: CollisionVec3Input;
	userData?: Record<string, unknown>;
}

export interface RegisterSceneStaticOptions {
	shape?: CollisionShape;
	layer?: number;
	mask?: number;
	restitution?: number;
	friction?: number;
	includeHidden?: boolean;
	skipRegistered?: boolean;
	filter?: ( ( mesh: Object3DLike ) => boolean ) | null;
}

export interface ResolveCameraCollisionOptions {
	enabled?: boolean;
	cameraRadius?: number;
	radius?: number;
	mask?: number;
	minDistance?: number;
}

export interface CameraCollisionResult {
	adjusted: boolean;
	distance: number;
	position: Vector3ObjectLike;
	hitBody: CollisionBody | null;
	hitNormal: Vector3ObjectLike | null;
}

export declare class CollisionBody {
	readonly id: number;
	readonly object: Object3DLike;
	readonly object3D: Object3DLike;
	mode: CollisionMode;
	shape: CollisionShape;
	requestedShape: CollisionShape;
	collisionEnabled: boolean;
	layer: number;
	mask: number;
	mass: number;
	invMass: number;
	restitution: number;
	friction: number;
	linearDamping: number;
	preventPhasing: boolean;
	userData: Record<string, unknown>;
	position: Vector3ObjectLike;
	quaternion: QuaternionLike;
	velocity: Vector3ObjectLike;
	centerOffset: Vector3ObjectLike;
	halfExtents: Vector3ObjectLike;
	radius: number;
	halfHeight: number;
	isAxisAligned: boolean;

	constructor( system: SceneCollisionSystem, id: number, object3D: Object3DLike, config: Record<string, unknown> );

	setCollisionEnabled( enabled: boolean ): this;
	isCollisionEnabled(): boolean;
	setVelocity( x: number | CollisionVec3Input, y?: number, z?: number ): this;
	applyImpulse( x: number | CollisionVec3Input, y?: number, z?: number ): this;
	setMode( mode: CollisionMode ): this;
	setLayer( layer: number ): this;
	setMask( mask: number ): this;
	unregister(): boolean;
}

export declare class SceneCollisionSystem {
	enabled: boolean;
	gravity: Vector3ObjectLike;
	floorY: number | null;
	floorRestitution: number;
	floorFriction: number;
	substeps: number;
	solverIterations: number;
	onCollision: ( ( contact: CollisionContact ) => void ) | null;
	snapshotInterval: number;
	time: number;

	constructor( options?: SceneCollisionSystemOptions );

	setEnabled( enabled: boolean ): this;
	isEnabled(): boolean;
	toggle(): boolean;
	registerObject( object3D: Object3DLike, options?: CollisionBodyOptions ): CollisionBody;
	registerSceneStatic( scene: Object3DLike, options?: RegisterSceneStaticOptions ): CollisionBody[];
	getBody( objectOrHandle: Object3DLike | CollisionBody ): CollisionBody | null;
	getBodies(): CollisionBody[];
	setObjectCollisionEnabled( objectOrHandle: Object3DLike | CollisionBody, enabled: boolean ): boolean;
	unregisterObject( objectOrHandle: Object3DLike | CollisionBody ): boolean;
	resolveCameraCollision( camera: Object3DLike, targetPos: CollisionVec3Input, options?: ResolveCameraCollisionOptions ): CameraCollisionResult;
	resolveCamera( camera: Object3DLike, targetPos: CollisionVec3Input, options?: ResolveCameraCollisionOptions ): CameraCollisionResult;
	getContacts(): CollisionContact[];
	step( dt: number ): this;
	evaluate( timeSeconds: number, fixedDt?: number ): this;
	reset(): this;
	clear(): this;
	dispose(): this;
}
