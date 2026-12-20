/**
 * TypeScript declarations for `rusty3js/animation` (`examples/jsm/animation/Animation.js`).
 */

// ---------------------------------------------------------------------------
// Lightweight Structural Three.js Interfaces
// ---------------------------------------------------------------------------

export interface Vector2Like {
	x: number;
	y: number;
}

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

export interface QuaternionLike {
	x: number;
	y: number;
	z: number;
	w: number;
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

export interface Matrix4Like {
	elements: number[];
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

export interface SphereLike {
	center: Vector3Like;
	radius: number;
}

export interface PlaneLike {
	normal: Vector3Like;
	constant: number;
}

export interface Object3DLike {
	name?: string;
	position: Vector3ObjectLike;
	rotation?: EulerObjectLike;
	quaternion?: QuaternionLike;
	scale?: Vector3ObjectLike;
	visible?: boolean;
	parent?: Object3DLike | null;
	children?: Object3DLike[];
	userData?: Record<string, unknown>;
	updateMatrixWorld?( force?: boolean ): void;
}

export interface GroupLike extends Object3DLike {
	isGroup?: boolean;
}

export interface BoneLike extends Object3DLike {
	isBone?: boolean;
}

export interface MaterialLike {
	isMaterial?: boolean;
	name?: string;
	dispose?(): void;
}

export interface MeshLike extends Object3DLike {
	isMesh?: boolean;
	geometry?: unknown;
	material?: MaterialLike | MaterialLike[];
	morphTargetDictionary?: Record<string, number>;
	morphTargetInfluences?: number[];
}

export interface InstancedMeshLike extends MeshLike {
	isInstancedMesh?: boolean;
	count: number;
	setMatrixAt?( index: number, matrix: Matrix4Like ): void;
	setColorAt?( index: number, color: ColorLike ): void;
}

export interface CameraLike extends Object3DLike {
	isCamera?: boolean;
}

export interface CurveLike<T = Vector3Like> {
	getPoint( t: number, optionalTarget?: T ): T;
	getPointAt?( u: number, optionalTarget?: T ): T;
	getTangent?( t: number, optionalTarget?: T ): T;
	getTangentAt?( u: number, optionalTarget?: T ): T;
	getLength?(): number;
}

export interface KeyframeTrackLike {
	name: string;
	times: Float32Array | number[];
	values: Float32Array | number[];
	getValueSize?(): number;
	clone?(): KeyframeTrackLike;
}

export interface AnimationClipLike {
	name: string;
	duration: number;
	tracks: KeyframeTrackLike[];
	blendMode?: number;
	clone?(): AnimationClipLike;
}

export interface AnimationActionLike {
	time: number;
	weight: number;
	enabled: boolean;
	paused: boolean;
	play?(): AnimationActionLike;
	stop?(): AnimationActionLike;
	setEffectiveWeight?( weight: number ): AnimationActionLike;
}

export interface BezierInterpolantLike {
	evaluate( t: number ): Float32Array | number[];
}

// ---------------------------------------------------------------------------
// BoneMask (`examples/jsm/animation/BoneMask.js`)
// ---------------------------------------------------------------------------

export declare class BoneMask {
	weights: Map<string, number>;
	defaultWeight: number;

	constructor( defaultWeight?: number );

	setBone( name: string, weight: number ): this;
	setBranch( rootBone: Object3DLike, weight: number, includeSelf?: boolean ): this;
	getWeight( name: string ): number;
	clear(): this;
	clone(): BoneMask;
	filterClip( clip: AnimationClipLike ): AnimationClipLike;
}

// ---------------------------------------------------------------------------
// Sequencer (`examples/jsm/animation/Sequencer.js`)
// ---------------------------------------------------------------------------

export declare function quantizeTime( t: number, stepFps: number ): number;

export interface SequencerCameraCut {
	name: string;
	start: number;
	end: number;
	camera: CameraLike;
}

export interface SequencerCameraCutConfig {
	name?: string;
	start?: number;
	end?: number;
	camera: CameraLike;
}

export interface SequencerCutChangeEvent {
	from: SequencerCameraCut | null;
	to: SequencerCameraCut | null;
	time: number;
}

export interface SequencerOptions {
	duration?: number;
	onCut?: ( ( event: SequencerCutChangeEvent ) => void ) | null;
}

export type SequencerTrackValue = number | Vector3Like | ColorLike | QuaternionLike;
export type SequencerInterpolation = 'linear' | 'step' | 'smoothstep' | 'bezier' | number;

export type SequencerTangent<T extends SequencerTrackValue = SequencerTrackValue> =
	T extends number
		? number | [ number, number ] | { time: number; value: number }
		: [ number, number ] | Array<[ number, number ]> | { time: number; value: T | number[] } | T;

export interface SequencerPropertyKeyframe<T extends SequencerTrackValue = SequencerTrackValue> {
	time: number;
	value: T;
	inTangent?: SequencerTangent<T> | null;
	outTangent?: SequencerTangent<T> | null;
}

export interface SequencerPropertyTrackConfig<T extends SequencerTrackValue = SequencerTrackValue> {
	target?: object | null;
	property?: string | null;
	keyframes?: Array<SequencerPropertyKeyframe<T>>;
	interpolation?: SequencerInterpolation;
	setter?: ( ( value: T, globalTime: number ) => void ) | null;
	stepFps?: number | null;
}

export interface SequencerPropertyTrackEntry {
	target: object | null;
	property: string | null;
	setter: ( ( value: SequencerTrackValue, globalTime: number ) => void ) | null;
	stepFps: number | null;
	kind: 'number' | 'vector3' | 'color' | 'quaternion';
	stride: number;
	mode: 'linear' | 'step' | 'smoothstep' | 'bezier';
	times: Float64Array;
	values: Float64Array;
	bezierInterpolant: BezierInterpolantLike | null;
	quatEaseInterpolants: BezierInterpolantLike[] | null;
	outputValue: SequencerTrackValue;
}

export interface SequencerClipTrackConfig {
	root: Object3DLike;
	clip: AnimationClipLike;
	start?: number;
	end?: number;
	speed?: number;
	loop?: boolean;
	weight?: number;
	blendMode?: number;
	boneMask?: BoneMask | null;
	stepFps?: number | null;
	fadeIn?: number;
	fadeOut?: number;
}

export interface SequencerClipTrackEntry {
	root: Object3DLike;
	clip: AnimationClipLike;
	sourceClip: AnimationClipLike;
	action: AnimationActionLike;
	start: number;
	end: number;
	speed: number;
	loop: boolean;
	weight: number;
	blendMode: number;
	boneMask: BoneMask | null;
	stepFps: number | null;
	fadeIn: number;
	fadeOut: number;
}

export interface SequencerCallbackTrackConfig {
	start?: number;
	end?: number;
	evaluate: ( localTime: number, normalizedT: number, globalTime: number ) => void;
	stepFps?: number | null;
}

export interface SequencerCallbackTrackEntry {
	start: number;
	end: number;
	evaluate: ( localTime: number, normalizedT: number, globalTime: number ) => void;
	stepFps: number | null;
}

export interface SequencerEvaluateResult {
	time: number;
	activeCamera: CameraLike | null;
	activeCut: SequencerCameraCut | null;
	cutChanged: boolean;
}

export declare class Sequencer {
	duration: number;
	onCut: ( ( event: SequencerCutChangeEvent ) => void ) | null;
	cameraCuts: SequencerCameraCut[];
	propertyTracks: SequencerPropertyTrackEntry[];
	clipTracks: SequencerClipTrackEntry[];
	callbackTracks: SequencerCallbackTrackEntry[];
	activeCamera: CameraLike | null;
	activeCut: SequencerCameraCut | null;
	time: number;

	constructor( options?: SequencerOptions );

	addCameraCut( cut: SequencerCameraCutConfig ): this;
	addPropertyTrack<T extends SequencerTrackValue = SequencerTrackValue>(
		config: SequencerPropertyTrackConfig<T>
	): this;
	addClipTrack( config: SequencerClipTrackConfig ): this;
	addCallbackTrack( config: SequencerCallbackTrackConfig ): this;
	evaluate( timeSeconds: number ): SequencerEvaluateResult;
	reset(): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// IKRig (`examples/jsm/animation/IKRig.js`)
// ---------------------------------------------------------------------------

export interface TwoBoneIKSolverOptions {
	poleTarget?: Vector3Like | Object3DLike | null;
	weight?: number;
	softLimit?: number;
	endRotationTarget?: QuaternionLike | null;
	enabled?: boolean;
}

export interface TwoBoneIKSolverConfig extends TwoBoneIKSolverOptions {
	root: Object3DLike;
	mid: Object3DLike;
	end: Object3DLike;
	target?: Vector3Like | Object3DLike;
}

export declare class TwoBoneIKSolver {
	root: Object3DLike;
	mid: Object3DLike;
	end: Object3DLike;
	target: Vector3Like | Object3DLike;
	poleTarget: Vector3Like | Object3DLike | null;
	weight: number;
	softLimit: number;
	endRotationTarget: QuaternionLike | null;
	enabled: boolean;
	name?: string;

	constructor( config: TwoBoneIKSolverConfig );
	constructor(
		root: Object3DLike,
		mid: Object3DLike,
		end: Object3DLike,
		target?: Vector3Like | Object3DLike,
		options?: TwoBoneIKSolverOptions
	);

	solve(): this;
}

export interface FABRIKSolverOptions {
	maxIterations?: number;
	tolerance?: number;
	weight?: number;
	maxAngle?: number | Array<number | null | undefined> | null;
	maxAngles?: number | Array<number | null | undefined> | null;
	poleTarget?: Vector3Like | Object3DLike | null;
	enabled?: boolean;
}

export interface FABRIKSolverConfig extends FABRIKSolverOptions {
	bones: Object3DLike[];
	target?: Vector3Like | Object3DLike;
}

export declare class FABRIKSolver {
	bones: Object3DLike[];
	target: Vector3Like | Object3DLike;
	maxIterations: number;
	tolerance: number;
	weight: number;
	maxAngle: number | Array<number | null | undefined> | null;
	poleTarget: Vector3Like | Object3DLike | null;
	enabled: boolean;

	constructor( config: FABRIKSolverConfig );
	constructor( bones: Object3DLike[], target?: Vector3Like | Object3DLike, options?: FABRIKSolverOptions );

	solve(): this;
}

export interface IKSolver {
	enabled?: boolean;
	solve(): unknown;
}

export declare class IKRig {
	solvers: IKSolver[];

	constructor( solvers?: IKSolver[] );

	add( solver: IKSolver ): this;
	remove( solver: IKSolver ): this;
	clear(): this;
	solve(): this;
}

// ---------------------------------------------------------------------------
// Constraints (`examples/jsm/animation/Constraints.js`)
// ---------------------------------------------------------------------------

export interface AimConstraintOptions {
	aimAxis?: Vector3Like;
	upAxis?: Vector3Like;
	worldUpVector?: Vector3Like;
	worldUpObject?: Object3DLike | null;
	weight?: number;
	maxAngle?: number | null;
	enabled?: boolean;
}

export interface AimConstraintConfig extends AimConstraintOptions {
	object: Object3DLike;
	target?: Object3DLike | Vector3Like;
}

export declare class AimConstraint {
	object: Object3DLike;
	target: Object3DLike | Vector3Like;
	aimAxis: Vector3Like;
	upAxis: Vector3Like;
	worldUpVector: Vector3Like;
	worldUpObject: Object3DLike | null;
	weight: number;
	maxAngle: number | null;
	enabled: boolean;

	constructor( config: AimConstraintConfig );
	constructor( object: Object3DLike, target?: Object3DLike | Vector3Like, options?: AimConstraintOptions );

	update(): this;
}

export interface ParentConstraintSource {
	object: Object3DLike;
	weight: number;
	maintainOffset: boolean;
	offsetMatrix: Matrix4Like;
}

export interface ParentConstraintOptions {
	weight?: number;
	affectPosition?: boolean;
	affectRotation?: boolean;
	affectScale?: boolean;
	enabled?: boolean;
}

export interface ParentConstraintConfig extends ParentConstraintOptions {
	object: Object3DLike;
}

export declare class ParentConstraint {
	object: Object3DLike;
	sources: ParentConstraintSource[];
	weight: number;
	affectPosition: boolean;
	affectRotation: boolean;
	affectScale: boolean;
	enabled: boolean;

	constructor( config: ParentConstraintConfig );
	constructor( object: Object3DLike, options?: ParentConstraintOptions );

	addSource( object3D: Object3DLike, weight?: number, maintainOffset?: boolean ): this;
	setSourceWeight( indexOrObject: number | Object3DLike, weight: number ): this;
	removeSource( indexOrObject: number | Object3DLike ): this;
	clearSources(): this;
	update(): this;
}

export interface FootLockConstraintOptions {
	floorY?: number | null;
	colliders?: Object3DLike[];
	rayHeight?: number;
	rayDistance?: number;
	footHeight?: number;
	lockWeight?: number;
	pinPosition?: Vector3Like | null;
	alignNormal?: boolean;
	upAxis?: Vector3Like;
	normalWeight?: number;
	weight?: number;
	enabled?: boolean;
}

export interface FootLockConstraintConfig extends FootLockConstraintOptions {
	object: Object3DLike;
}

export declare class FootLockConstraint {
	object: Object3DLike;
	floorY: number | null;
	colliders: Object3DLike[];
	rayHeight: number;
	rayDistance: number;
	footHeight: number;
	lockWeight: number;
	pinPosition: Vector3Like | null;
	alignNormal: boolean;
	upAxis: Vector3Like;
	normalWeight: number;
	weight: number;
	enabled: boolean;
	isGrounded: boolean;
	lastGroundY: number | null;
	lastGroundNormal: Vector3Like;

	constructor( config: FootLockConstraintConfig );
	constructor( object: Object3DLike, options?: FootLockConstraintOptions );

	capturePin( position?: Vector3Like ): this;
	releasePin(): this;
	update(): this;
}

export interface Constraint {
	enabled?: boolean;
	update(): unknown;
}

export declare class ConstraintStack {
	constraints: Constraint[];

	constructor( constraints?: Constraint[] );

	add( constraint: Constraint ): this;
	remove( constraint: Constraint ): this;
	clear(): this;
	evaluate(): this;
	update(): this;
}

// ---------------------------------------------------------------------------
// SpringChain (`examples/jsm/animation/SpringChain.js`)
// ---------------------------------------------------------------------------

export type SpringChainSphereCollider =
	| SphereLike
	| { type: 'sphere'; center?: Vector3Like | Object3DLike; radius?: number };

export type SpringChainPlaneCollider =
	| PlaneLike
	| { type: 'plane'; normal: Vector3Like; constant?: number; point?: Vector3Like };

export type SpringChainCollider = SpringChainSphereCollider | SpringChainPlaneCollider;
export type SpringChainWindField = Vector3Like | ( ( t: number, pos: Vector3Like ) => Vector3Like | null | undefined );

export interface SpringChainOptions {
	substepHz?: number;
	stiffness?: number;
	damping?: number;
	gravity?: Vector3Like;
	drag?: number;
	wind?: SpringChainWindField;
	lengthConstraint?: boolean;
	colliders?: SpringChainCollider[];
	pinRoot?: boolean;
	enabled?: boolean;
}

export interface SpringChainConfig extends SpringChainOptions {
	bones?: Object3DLike[];
	object?: Object3DLike;
}

export declare class SpringChain {
	bones: Object3DLike[];
	substepHz: number;
	stiffness: number;
	damping: number;
	gravity: Vector3Like;
	drag: number;
	wind: SpringChainWindField;
	lengthConstraint: boolean;
	colliders: SpringChainCollider[];
	pinRoot: boolean;
	enabled: boolean;

	constructor( bonesOrObject: Object3DLike[] | Object3DLike, options?: SpringChainOptions );
	constructor( config?: SpringChainConfig );

	captureRestPose(): this;
	reset(): this;
	step( dt: number, t?: number ): this;
	preRoll(
		durationSeconds: number,
		evaluateBasePoseAtTime?: ( ( t: number ) => void ) | null,
		startTime?: number
	): this;
	evaluateDeterministic(
		targetTime: number,
		evaluateBasePoseAtTime: ( ( t: number ) => void ) | null,
		options?: { startTime?: number; preRollSeconds?: number }
	): this;
}

// ---------------------------------------------------------------------------
// LipSync (`examples/jsm/animation/LipSync.js`)
// ---------------------------------------------------------------------------

export declare const VISEMES: readonly [
	'sil', 'PP', 'FF', 'TH', 'DD', 'kk', 'CH', 'SS', 'nn', 'RR', 'aa', 'E', 'ih', 'oh', 'ou'
];
export type VisemeCode = ( typeof VISEMES )[ number ];

export declare function wordToVisemes( word: string ): VisemeCode[];

export interface LipSyncWordInput {
	word?: string;
	w?: string;
	start?: number;
	f?: number;
	end?: number;
	endF?: number;
	duration?: number;
	visemes?: VisemeCode[];
}

export interface LipSyncWordScheduleItem {
	word: string;
	start: number;
	end: number;
	visemes: VisemeCode[];
}

export interface LipSyncSegment {
	viseme: VisemeCode;
	start: number;
	end: number;
	wordIndex: number;
}

export interface LipSyncState {
	visemes: Record<VisemeCode, number>;
	dominant: VisemeCode;
	jawOpen: number;
	lipRound: number;
	lipWide: number;
}

export type LipSyncMorphTargetSpec =
	| number
	| string
	| { index: number; weight?: number }
	| { name: string; weight?: number }
	| LipSyncMorphTargetSpec[];

export type LipSyncMorphMapping = Partial<
	Record<VisemeCode | 'jawOpen' | 'lipRound' | 'lipWide', LipSyncMorphTargetSpec>
>;

export interface LipSyncTrackConfig {
	words?: LipSyncWordInput[];
	fps?: number;
	coarticulation?: number;
	openness?: number;
	jawWeight?: number;
	maxWordDuration?: number;
	defaultWordDuration?: number | null;
}

export interface LipSyncApplyJawOptions {
	axis?: 'x' | 'y' | 'z';
	maxAngle?: number;
	restAngle?: number;
}

export declare class LipSyncTrack {
	fps: number;
	coarticulation: number;
	openness: number;
	jawWeight: number;
	maxWordDuration: number;
	defaultWordDuration: number | null;
	words: LipSyncWordScheduleItem[];
	segments: LipSyncSegment[];
	duration: number;

	constructor( config?: LipSyncTrackConfig );

	evaluate( timeSeconds: number ): LipSyncState;
	applyToMorphTargets( mesh: MeshLike, timeSeconds: number, mapping?: LipSyncMorphMapping | null ): LipSyncState;
	applyToJaw( jawBone: Object3DLike, timeSeconds: number, options?: LipSyncApplyJawOptions ): LipSyncState;
}

export interface AutoBlinkOptions {
	seed?: number | string;
	minInterval?: number;
	maxInterval?: number;
	doubleBlinkChance?: number;
	closeDuration?: number;
	openDuration?: number;
	doubleBlinkGap?: number;
}

export interface AutoBlinkEvent {
	start: number;
	end: number;
	isDouble: boolean;
}

export declare class AutoBlink {
	seed: number | string;
	minInterval: number;
	maxInterval: number;
	doubleBlinkChance: number;
	closeDuration: number;
	openDuration: number;
	doubleBlinkGap: number;

	constructor( options?: AutoBlinkOptions );

	getEventsUpTo( maxTimeSeconds: number ): AutoBlinkEvent[];
	evaluate( timeSeconds: number ): number;
	applyToMorphTargets( mesh: MeshLike, timeSeconds: number, targets?: Array<string | number> ): number;
}

export interface IdleBreathingOptions {
	rateHz?: number;
	amplitude?: number;
	seed?: number | string;
	chestScale?: number;
	shoulderScale?: number;
	headScale?: number;
}

export interface IdleBreathingState {
	chestRise: number;
	shoulderLift: number;
	headNod: number;
	phase: number;
}

export declare class IdleBreathing {
	rateHz: number;
	amplitude: number;
	seed: number | string;
	chestScale: number;
	shoulderScale: number;
	headScale: number;

	constructor( options?: IdleBreathingOptions );

	evaluate( timeSeconds: number ): IdleBreathingState;
}

// ---------------------------------------------------------------------------
// SquashStretch (`examples/jsm/animation/SquashStretch.js`)
// ---------------------------------------------------------------------------

export type SquashStretchAxis = 'x' | 'y' | 'z';

export interface SquashStretchModifierOptions {
	axis?: SquashStretchAxis;
	minScale?: number;
	maxScale?: number;
	pivotBottom?: boolean;
	objectHeight?: number | null;
	bottomOffset?: number | null;
	sensitivity?: number;
	maxStretch?: number;
	alignToVelocity?: boolean;
}

export interface SquashStretchApplyFactorOptions {
	axis?: SquashStretchAxis;
	pivotBottom?: boolean;
	objectHeight?: number | null;
	bottomOffset?: number | null;
}

export interface SquashStretchVelocityOptions {
	sensitivity?: number;
	maxStretch?: number;
	alignToVelocity?: boolean;
	axis?: SquashStretchAxis;
	pivotBottom?: boolean;
	objectHeight?: number | null;
	bottomOffset?: number | null;
}

export declare class SquashStretchModifier {
	axis: SquashStretchAxis;
	minScale: number;
	maxScale: number;
	pivotBottom: boolean;
	objectHeight: number | null;
	bottomOffset: number | null;
	sensitivity: number;
	maxStretch: number;
	alignToVelocity: boolean;

	constructor( options?: SquashStretchModifierOptions );

	captureRest( object: Object3DLike ): this;
	reset( object: Object3DLike ): this;
	applyFactor( object: Object3DLike, factor: number, options?: SquashStretchApplyFactorOptions ): this;
	applyFromVelocity( object: Object3DLike, velocityVec3: Vector3Like, options?: SquashStretchVelocityOptions ): this;
}

// ---------------------------------------------------------------------------
// CrowdInstancer (`examples/jsm/animation/CrowdInstancer.js`)
// ---------------------------------------------------------------------------

export interface CrowdInstancerPartInput {
	mesh: InstancedMeshLike;
	offset?: Vector3Like;
	quaternion?: QuaternionLike;
	rotation?: EulerLike;
	scale?: number | Vector3Like;
	palette?: ColorRepresentation[] | null;
}

export interface CrowdInstancerPart {
	mesh: InstancedMeshLike;
	offset: Vector3Like;
	rotation: QuaternionLike;
	scale: Vector3Like;
	localMatrix: Matrix4Like;
	hasLocalTransform: boolean;
	palette: ColorRepresentation[] | null;
}

export interface CrowdInstancerOptions {
	count?: number;
	seed?: number | string;
	scaleRange?: [ number, number ];
	bobAmplitude?: number;
	bobFrequency?: number;
	swayAmplitude?: number;
	strideLean?: number;
	palette?: ColorRepresentation[] | null;
	colorVariance?: number;
}

export interface CrowdInstancerConfig extends CrowdInstancerOptions {
	mesh?: InstancedMeshLike;
	meshes?: InstancedMeshLike | Array<InstancedMeshLike | CrowdInstancerPartInput>;
	parts?: Array<InstancedMeshLike | CrowdInstancerPartInput>;
}

export interface CrowdPathOptions {
	speed?: number;
	speedVariance?: number;
	laneWidth?: number;
	loop?: boolean;
	bidirectional?: boolean;
	useArcLength?: boolean;
}

export type CrowdExcludeZone =
	| SphereLike
	| { type?: 'sphere' | 'circle'; center?: { x?: number; z?: number }; x?: number; z?: number; radius: number }
	| Box3Like
	| {
		type?: 'box' | 'rect';
		min?: { x: number; z: number };
		max?: { x: number; z: number };
		minX?: number;
		maxX?: number;
		minZ?: number;
		maxZ?: number;
	};

export type CrowdWanderBounds =
	| Box3Like
	| { min: { x: number; y?: number; z: number }; max: { x: number; y?: number; z: number } }
	| { minX: number; maxX: number; minZ?: number; maxZ?: number; y?: number }
	| { width: number; depth?: number; height?: number; x?: number; y?: number; z?: number };

export interface CrowdWanderOptions {
	y?: number;
	speed?: number;
	speedVariance?: number;
	margin?: number;
	excludeZones?: CrowdExcludeZone[];
}

export declare class CrowdInstancer {
	parts: CrowdInstancerPart[];
	meshes: InstancedMeshLike[];
	count: number;
	seed: number | string;
	scaleRange: number[];
	bobAmplitude: number;
	bobFrequency: number;
	swayAmplitude: number;
	strideLean: number;
	mode: 'idle' | 'path' | 'wander';
	palette: ColorLike[] | null;
	colorVariance: number;

	constructor(
		meshesOrParts: InstancedMeshLike | Array<InstancedMeshLike | CrowdInstancerPartInput>,
		options?: CrowdInstancerOptions
	);
	constructor( config?: CrowdInstancerConfig );

	setPalette( palette: ColorRepresentation[] | null, options?: { colorVariance?: number } ): this;
	setPath( curve: CurveLike<Vector3Like>, options?: CrowdPathOptions ): this;
	setWanderBounds( bounds: CrowdWanderBounds, options?: CrowdWanderOptions ): this;
	setGroundHeight( heightFn: ( ( x: number, z: number ) => number ) | null ): this;
	evaluate( timeSeconds: number ): this;
}

// ---------------------------------------------------------------------------
// StylizedCharacterBuilder (`examples/jsm/animation/StylizedCharacterBuilder.js`)
// ---------------------------------------------------------------------------

export type CharacterArchetypeKey = 'EXPLAINER_HOST' | 'HERO_STYLIZED' | 'CHIBI_MASCOT' | 'MANNEQUIN_PREVIS';
export type StylizedHairStyle = 'swept' | 'spiky' | 'bob' | 'mannequin';
export type StylizedExpressionName = 'neutral' | 'happy' | 'surprised' | 'focused' | 'serious';

export interface CharacterArchetypeProportions {
	readonly footHeight: number;
	readonly shinLength: number;
	readonly thighLength: number;
	readonly pelvisToSpine: number;
	readonly spineLength: number;
	readonly chestLength: number;
	readonly neckLength: number;
	readonly hipHalfWidth: number;
	readonly clavicleX: number;
	readonly shoulderHalfWidth: number;
	readonly upperArmLength: number;
	readonly forearmLength: number;
	readonly torsoTopRadius: number;
	readonly torsoBottomRadius: number;
	readonly pelvisRadius: number;
	readonly headWidthRatio: number;
	readonly headDepthRatio: number;
	readonly limbThickness: number;
}

export interface CharacterArchetypeColors {
	readonly skin: number;
	readonly primary: number;
	readonly secondary: number;
	readonly accent: number;
	readonly hair: number;
	readonly shoe: number;
}

export interface CharacterArchetypePreset<TId extends CharacterArchetypeKey = CharacterArchetypeKey> {
	readonly id: TId;
	readonly defaultHeight: number;
	readonly proportions: CharacterArchetypeProportions;
	readonly hairStyle: StylizedHairStyle;
	readonly mannequinJoints: boolean;
	readonly colors: CharacterArchetypeColors;
}

export declare const CHARACTER_ARCHETYPES: {
	readonly EXPLAINER_HOST: CharacterArchetypePreset<'EXPLAINER_HOST'>;
	readonly HERO_STYLIZED: CharacterArchetypePreset<'HERO_STYLIZED'>;
	readonly CHIBI_MASCOT: CharacterArchetypePreset<'CHIBI_MASCOT'>;
	readonly MANNEQUIN_PREVIS: CharacterArchetypePreset<'MANNEQUIN_PREVIS'>;
};

export interface StylizedCharacterColorOverrides {
	skin?: ColorRepresentation;
	primary?: ColorRepresentation;
	secondary?: ColorRepresentation;
	accent?: ColorRepresentation;
	hair?: ColorRepresentation;
	shoe?: ColorRepresentation;
}

export interface StylizedCharacterMaterialOverrides {
	skin?: MaterialLike;
	primary?: MaterialLike;
	secondary?: MaterialLike;
	accent?: MaterialLike;
	hair?: MaterialLike;
	shoe?: MaterialLike;
	eyeWhite?: MaterialLike;
	pupil?: MaterialLike;
	mouth?: MaterialLike;
	scarf?: MaterialLike;
}

export interface StylizedCharacterOptions {
	archetype?: CharacterArchetypeKey;
	name?: string;
	height?: number;
	colors?: StylizedCharacterColorOverrides;
	materials?: StylizedCharacterMaterialOverrides;
	addScarf?: boolean;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export interface StylizedCharacterBones {
	hips: BoneLike;
	spine: BoneLike;
	chest: BoneLike;
	neck: BoneLike;
	head: BoneLike;
	jaw: BoneLike;
	shoulderL: BoneLike;
	upperArmL: BoneLike;
	forearmL: BoneLike;
	handL: BoneLike;
	shoulderR: BoneLike;
	upperArmR: BoneLike;
	forearmR: BoneLike;
	handR: BoneLike;
	thighL: BoneLike;
	shinL: BoneLike;
	footL: BoneLike;
	thighR: BoneLike;
	shinR: BoneLike;
	footR: BoneLike;
	scarf: BoneLike[];
}

export interface StylizedCharacterFace {
	eyeL: GroupLike;
	eyeR: GroupLike;
	pupilL: GroupLike;
	pupilR: GroupLike;
	lidL: GroupLike;
	lidR: GroupLike;
	browL: MeshLike;
	browR: MeshLike;
	jawPivot: BoneLike;
}

export interface StylizedCharacterTargets {
	handL: Object3DLike;
	handR: Object3DLike;
	footL: Object3DLike;
	footR: Object3DLike;
	lookAt: Object3DLike;
}

export interface StylizedCharacterPoles {
	elbowL: Object3DLike;
	elbowR: Object3DLike;
	kneeL: Object3DLike;
	kneeR: Object3DLike;
}

export interface StylizedCharacterExpressionState {
	name: StylizedExpressionName;
	weight: number;
	blink: number;
}

export interface StylizedCharacterHandle {
	root: GroupLike;
	archetype: CharacterArchetypeKey;
	height: number;
	footHeight: number;
	bindHipsPosition: Vector3Like;
	bones: StylizedCharacterBones;
	face: StylizedCharacterFace;
	targets: StylizedCharacterTargets;
	poles: StylizedCharacterPoles;
	ikRig: IKRig;
	footLocks: { left: FootLockConstraint; right: FootLockConstraint };
	springChain: SpringChain | null;
	getExpressionState(): StylizedCharacterExpressionState;
	setExpression( exprName: StylizedExpressionName | string, weight?: number ): StylizedCharacterHandle;
	setBlink( blinkAmount: number ): StylizedCharacterHandle;
	resetPose(): StylizedCharacterHandle;
	updateIK(): StylizedCharacterHandle;
	dispose(): void;
}

export declare function buildStylizedCharacter( options?: StylizedCharacterOptions ): StylizedCharacterHandle;

// ---------------------------------------------------------------------------
// WalkCycleGenerator (`examples/jsm/animation/WalkCycleGenerator.js`)
// ---------------------------------------------------------------------------

export type GaitPresetName = 'WALK_CASUAL' | 'WALK_CONFIDENT' | 'RUN_ENERGETIC' | 'SNEAK' | 'IDLE_TALK';

export interface GaitPreset {
	id: string;
	speed: number;
	idleRateHz: number;
	strideLegRatio: number;
	stanceFraction: number;
	stepHeight: number;
	hipBob: number;
	crouch: number;
	hipSway: number;
	pelvisTwist: number;
	hipDrop: number;
	chestCounterTwist: number;
	forwardLean: number;
	armSwing: number;
	armBendLift: number;
	armArcLift: number;
	armOutward: number;
	footPitchMax: number;
	headStabilize: number;
	isIdle: boolean;
}

export declare const GAIT_PRESETS: Readonly<Record<GaitPresetName, Readonly<GaitPreset>>>;

export interface WalkCyclePathOptions {
	pathDuration?: number;
	loop?: boolean;
	lookAhead?: number;
	floorY?: number;
	inPlace?: boolean;
}

export interface WalkCycleGeneratorOptions extends WalkCyclePathOptions {
	gait?: GaitPresetName | Partial<GaitPreset>;
	speed?: number;
	path?: CurveLike<Vector3Like> | null;
}

export declare class WalkCycleGenerator {
	rig: StylizedCharacterHandle;
	gait: GaitPreset;
	speed: number;
	path: CurveLike<Vector3Like> | null;
	pathDuration: number;
	loop: boolean;
	floorY: number;
	lookAhead: number;
	inPlace: boolean;

	constructor( characterRig: StylizedCharacterHandle, options?: WalkCycleGeneratorOptions );

	setGait( presetName: GaitPresetName | Partial<GaitPreset>, overrides?: Partial<GaitPreset> ): this;
	setPath( curve: CurveLike<Vector3Like> | null, options?: WalkCyclePathOptions ): this;
	evaluate( timeSeconds: number ): this;
}

// ---------------------------------------------------------------------------
// RigRetargeter (`examples/jsm/animation/RigRetargeter.js`)
// ---------------------------------------------------------------------------

export declare const CANONICAL_HUMANOID_BONES: readonly [
	'hips', 'spine', 'chest', 'neck', 'head', 'jaw',
	'shoulderL', 'upperArmL', 'forearmL', 'handL',
	'shoulderR', 'upperArmR', 'forearmR', 'handR',
	'thighL', 'shinL', 'footL',
	'thighR', 'shinR', 'footR'
];
export type CanonicalHumanoidBone = ( typeof CANONICAL_HUMANOID_BONES )[ number ];

export declare const HUMANOID_BONE_ALIASES: Readonly<Record<CanonicalHumanoidBone, readonly string[]>>;

export type HumanoidCustomAliases = Partial<Record<CanonicalHumanoidBone, string | RegExp | Array<string | RegExp>>>;
export type DetectedHumanoidRig = 'mixamo' | 'rigify' | 'vrm' | 'rusty3js' | 'generic';

export interface HumanoidBoneMap {
	bones: Partial<Record<CanonicalHumanoidBone, Object3DLike>>;
	names: Partial<Record<CanonicalHumanoidBone, string>>;
	reverseMap: Map<string, CanonicalHumanoidBone>;
	unmapped: CanonicalHumanoidBone[];
	coverage: number;
	detectedRig: DetectedHumanoidRig;
}

export declare function detectHumanoidBoneMap(
	root: Object3DLike | StylizedCharacterHandle,
	customAliases?: HumanoidCustomAliases
): HumanoidBoneMap;

export interface RetargetClipOptions {
	name?: string;
	sourceMap?: HumanoidBoneMap;
	targetMap?: HumanoidBoneMap;
	sourceAliases?: HumanoidCustomAliases;
	targetAliases?: HumanoidCustomAliases;
	hipScale?: number;
	preserveRootXZ?: boolean;
	includeUnmappedTracks?: boolean;
}

export declare function retargetClip(
	sourceClip: AnimationClipLike,
	sourceRoot: Object3DLike | StylizedCharacterHandle,
	targetRoot: Object3DLike | StylizedCharacterHandle,
	options?: RetargetClipOptions
): AnimationClipLike;

export interface HumanoidBoneMasks {
	fullBody: BoneMask;
	upperBody: BoneMask;
	lowerBody: BoneMask;
	leftArm: BoneMask;
	rightArm: BoneMask;
	arms: BoneMask;
	head: BoneMask;
	spine: BoneMask;
}

export declare function createHumanoidBoneMasks(
	root: Object3DLike | StylizedCharacterHandle,
	options?: { boneMap?: HumanoidBoneMap; customAliases?: HumanoidCustomAliases }
): HumanoidBoneMasks;

// ---------------------------------------------------------------------------
// PoseLibrary (`examples/jsm/animation/PoseLibrary.js`)
// ---------------------------------------------------------------------------

export type StandardPoseName =
	| 'NEUTRAL'
	| 'IDLE_RELAXED'
	| 'PRESENTING_RIGHT'
	| 'THINKING'
	| 'CELEBRATE'
	| 'HERO_LANDING'
	| 'POINTING'
	| 'SHRUG';

export interface PoseExpression {
	name: string;
	weight: number;
}

export interface PoseData {
	name: string;
	bones: Record<string, QuaternionLike>;
	hipsOffset: Vector3Like | null;
	hipsOffsetSpace: 'delta' | 'local';
	referenceHeight?: number;
	expression: PoseExpression | null;
	metadata: Record<string, unknown>;
}

export interface PoseDataInput {
	name?: string;
	bones?: Record<string, Partial<QuaternionLike>>;
	hipsOffset?: Partial<Vector3Like> | null;
	hipsOffsetSpace?: 'delta' | 'local';
	referenceHeight?: number;
	expression?: string | { name: string; weight?: number } | null;
	metadata?: Record<string, unknown>;
}

export interface StandardPoseData {
	readonly name: StandardPoseName;
	readonly bones: Readonly<Record<CanonicalHumanoidBone, Readonly<QuaternionLike>>>;
	readonly hipsOffset: Readonly<Vector3Like>;
	readonly hipsOffsetSpace: 'delta';
	readonly referenceHeight: 1.72;
	readonly expression: Readonly<PoseExpression>;
	readonly metadata: { readonly builtIn: true; readonly description: string };
}

export declare const STANDARD_POSES: Readonly<Record<StandardPoseName, StandardPoseData>>;

export interface PoseBlendEntry {
	pose?: StandardPoseName | string | PoseDataInput;
	name?: StandardPoseName | string | PoseDataInput;
	weight: number;
}

export interface PoseLibraryJSON {
	version: number;
	poses: Record<string, PoseData>;
}

export declare class PoseLibrary {
	constructor( options?: { includeStandard?: boolean } );

	static mirrorPose( poseData: PoseDataInput ): PoseData | null;
	static fromJSON( json: string | { version?: number; poses?: Record<string, PoseDataInput> } ): PoseLibrary;

	capturePose(
		characterOrRoot: StylizedCharacterHandle | Object3DLike,
		name?: string,
		metadata?: Record<string, unknown>
	): PoseData;
	registerPose( name: string, poseData: PoseDataInput ): this;
	getPose( name: string ): PoseData | null;
	hasPose( name: string ): boolean;
	removePose( name: string ): boolean;
	listPoses(): string[];
	applyPose(
		characterOrRoot: StylizedCharacterHandle | Object3DLike,
		poseNameOrData: StandardPoseName | string | PoseDataInput,
		weight?: number
	): this;
	blendPoses( characterOrRoot: StylizedCharacterHandle | Object3DLike, entries: PoseBlendEntry[] ): this;
	mirrorPose( poseData: StandardPoseName | string | PoseDataInput ): PoseData | null;
	toJSON(): PoseLibraryJSON;
}

// ---------------------------------------------------------------------------
// FacialRig (`examples/jsm/animation/FacialRig.js`)
// ---------------------------------------------------------------------------

export type FacialEmotionName =
	| 'neutral'
	| 'happy'
	| 'sad'
	| 'angry'
	| 'surprised'
	| 'skeptical'
	| 'confident'
	| 'thinking';

export interface FacialEmotionPreset<TName extends FacialEmotionName = FacialEmotionName> {
	readonly name: TName;
	readonly jawOpen: number;
	readonly blinkL: number;
	readonly blinkR: number;
	readonly browUpL: number;
	readonly browUpR: number;
	readonly browFurrow: number;
	readonly browInnerUp: number;
	readonly smile: number;
	readonly frown: number;
	readonly smirk: number;
	readonly squint: number;
	readonly eyeWide: number;
	readonly noseSneer: number;
	readonly mouthPucker: number;
	readonly lipRound: number;
	readonly lipWide: number;
	readonly eyeLookX: number;
	readonly eyeLookY: number;
	readonly headNod: number;
	readonly headTilt: number;
	readonly stylizedBase: StylizedExpressionName;
}

export declare const FACIAL_EMOTIONS: {
	readonly [ K in FacialEmotionName ]: FacialEmotionPreset<K>;
};

export declare const ARKIT_BLENDSHAPES: readonly [
	'eyeBlinkLeft', 'eyeBlinkRight',
	'eyeLookDownLeft', 'eyeLookDownRight',
	'eyeLookInLeft', 'eyeLookInRight',
	'eyeLookOutLeft', 'eyeLookOutRight',
	'eyeLookUpLeft', 'eyeLookUpRight',
	'eyeSquintLeft', 'eyeSquintRight',
	'eyeWideLeft', 'eyeWideRight',
	'jawForward', 'jawLeft', 'jawRight', 'jawOpen',
	'mouthClose', 'mouthFunnel', 'mouthPucker', 'mouthLeft', 'mouthRight',
	'mouthSmileLeft', 'mouthSmileRight', 'mouthFrownLeft', 'mouthFrownRight',
	'mouthDimpleLeft', 'mouthDimpleRight', 'mouthStretchLeft', 'mouthStretchRight',
	'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper',
	'mouthPressLeft', 'mouthPressRight', 'mouthLowerDownLeft', 'mouthLowerDownRight',
	'mouthUpperUpLeft', 'mouthUpperUpRight',
	'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight',
	'cheekPuff', 'cheekSquintLeft', 'cheekSquintRight',
	'noseSneerLeft', 'noseSneerRight',
	'tongueOut'
];
export type ARKitBlendshapeName = ( typeof ARKIT_BLENDSHAPES )[ number ];

export type FacialManualChannel =
	| 'jawOpen' | 'blinkL' | 'blinkR'
	| 'browUpL' | 'browUpR' | 'browFurrow'
	| 'smile' | 'frown'
	| 'eyeLookX' | 'eyeLookY'
	| 'headNod' | 'headTilt';

export type FacialRigMode = 'stylized' | 'arkit' | 'none';

export interface EyeSaccadeState {
	eyeLookX: number;
	eyeLookY: number;
	fixationIndex: number;
	inSaccade: boolean;
}

export interface FacialRigOptions {
	seed?: number | string;
	maxJawAngle?: number;
	saccadeAmplitude?: number;
	headMotionScale?: number;
	headBone?: Object3DLike | null;
	blendshapeMap?: Partial<Record<ARKitBlendshapeName, string | number>> | null;
}

export interface FacialRigEvaluateOptions {
	lipSyncTrack?: { evaluate( time: number ): LipSyncState } | null;
	autoBlink?: { evaluate( time: number ): number } | null;
	idleBreathing?: { evaluate( time: number ): IdleBreathingState } | null;
	saccades?: boolean;
	headMicroMotion?: boolean;
}

export interface FacialRigState {
	time: number;
	mode: FacialRigMode;
	dominantEmotion: FacialEmotionName;
	jawOpen: number;
	blinkL: number;
	blinkR: number;
	browUpL: number;
	browUpR: number;
	browFurrow: number;
	browInnerUp: number;
	smile: number;
	frown: number;
	smirk: number;
	squint: number;
	eyeWide: number;
	noseSneer: number;
	mouthPucker: number;
	lipRound: number;
	lipWide: number;
	eyeLookX: number;
	eyeLookY: number;
	headNod: number;
	headTilt: number;
	blink: number;
	saccade: EyeSaccadeState | null;
	lipSync: LipSyncState | null;
	breathing: IdleBreathingState | null;
}

export declare class FacialRig {
	target: StylizedCharacterHandle | Object3DLike | null;
	mode: FacialRigMode;
	seed: number | string;
	maxJawAngle: number;
	saccadeAmplitude: number;
	headMotionScale: number;
	emotionWeights: Partial<Record<FacialEmotionName, number>>;
	morphMeshes: MeshLike[];

	constructor( target: StylizedCharacterHandle | Object3DLike | null, options?: FacialRigOptions );

	static evaluateEyeSaccades( time: number, seed?: number | string ): EyeSaccadeState;

	setEmotion( emotionName: FacialEmotionName, weight?: number ): this;
	setEmotionWeights( weights: Partial<Record<FacialEmotionName, number>> | null ): this;
	setManualChannel( channel: FacialManualChannel, value: number | null | undefined ): this;
	clearManualChannel( channel: FacialManualChannel ): this;
	clearManualChannels(): this;
	evaluateEyeSaccades( time: number, seed?: number | string ): EyeSaccadeState;
	evaluate( time: number, options?: FacialRigEvaluateOptions ): FacialRigState;
	reset(): this;
}

// ---------------------------------------------------------------------------
// TimeRemapper (`examples/jsm/animation/TimeRemapper.js`)
// ---------------------------------------------------------------------------

export type TimeRemapCurve = 'linear' | 'smooth' | 'step';

export interface TimeRemapKeyframeInput {
	renderTime: number;
	speed: number;
	curve?: TimeRemapCurve;
}

export interface TimeRemapKeyframe {
	renderTime: number;
	speed: number;
	curve: TimeRemapCurve;
}

export interface TimeRemapSegment {
	start: number;
	end: number;
	speed: number;
	ease?: number;
	easeIn?: number;
	easeOut?: number;
	curve?: TimeRemapCurve;
}

export interface TimeRemapRangeResult {
	sceneStart: number;
	sceneEnd: number;
	averageSpeed: number;
}

export interface TimeRemapperJSON {
	version: number;
	keyframes: TimeRemapKeyframe[];
}

export declare class TimeRemapper {
	readonly isTimeRemapper: true;
	keyframes: TimeRemapKeyframe[];

	constructor( keyframes?: TimeRemapKeyframeInput[] );

	static fromSegments(
		segments?: TimeRemapSegment[],
		options?: { baseSpeed?: number; curve?: TimeRemapCurve }
	): TimeRemapper;
	static fromJSON( data: string | { version?: number; keyframes: TimeRemapKeyframeInput[] } ): TimeRemapper;

	evaluateTime( renderTime: number ): number;
	evaluateSpeed( renderTime: number ): number;
	evaluateRange( startRenderTime: number, endRenderTime: number ): TimeRemapRangeResult;
	getTotalSceneDuration( totalRenderDuration: number ): number;
	toJSON(): TimeRemapperJSON;
}

// ---------------------------------------------------------------------------
// DialogueChoreographer (`examples/jsm/animation/DialogueChoreographer.js`)
// ---------------------------------------------------------------------------

export type DialogueEmotionInput = FacialEmotionName | 'focused' | 'serious' | 'excited' | 'calm' | 'worried' | string;
export type DialoguePoseInput = StandardPoseName | 'WAVE_HELLO' | 'PRESENTING_LEFT' | string | PoseDataInput;

export interface DialogueActorDescriptor {
	character: StylizedCharacterHandle | Object3DLike;
	facialRig?: FacialRig;
	poseLibrary?: PoseLibrary;
	basePose?: string;
}

export type DialogueActorInput = StylizedCharacterHandle | Object3DLike | DialogueActorDescriptor;

export interface DialogueBeatInput {
	actor?: string | null;
	start?: number;
	duration?: number;
	text?: string;
	emotion?: DialogueEmotionInput;
	pose?: DialoguePoseInput | null;
	listenerPose?: DialoguePoseInput | null;
	listenerEmotion?: DialogueEmotionInput;
	targetActor?: string | null;
	gazeTarget?: Vector3Like | [ number, number, number ] | null;
	emphasisOffset?: number | null;
}

export interface DialogueBeat {
	index: number;
	actor: string | null;
	start: number;
	duration: number;
	end: number;
	text: string;
	emotion: FacialEmotionName;
	pose: DialoguePoseInput | null;
	listenerPose: DialoguePoseInput | null;
	listenerEmotion: FacialEmotionName;
	targetActor: string | null;
	gazeTarget: Vector3Like | null;
	emphasisOffset: number | null;
	lipSyncTrack: LipSyncTrack;
}

export interface DialogueChoreographerOptions {
	poseTransitionSeconds?: number;
	headTurnStrength?: number;
	seed?: number | string;
	blinkEnabled?: boolean;
	breathingEnabled?: boolean;
}

export interface DialogueActorState {
	actorId: string;
	isSpeaking: boolean;
	role: 'speaker' | 'listener' | 'idle';
	pose: string;
	poseTransitionAlpha: number;
	emotion: FacialEmotionName;
	gazeTargetActorId: string | null;
	gazeYaw: number;
	gazePitch: number;
	listenerNod: number;
	emphasisPulse: number;
	jawOpen: number;
	blink: number;
	facial: FacialRigState;
}

export interface DialogueEvaluateResult {
	activeBeat: DialogueBeat | null;
	speakingActorId: string | null;
	actorStates: Record<string, DialogueActorState>;
}

export declare class DialogueChoreographer {
	poseTransitionSeconds: number;
	headTurnStrength: number;
	seed: number | string;
	blinkEnabled: boolean;
	breathingEnabled: boolean;

	constructor(
		actors?: Record<string, DialogueActorInput>,
		scriptBeats?: DialogueBeatInput[],
		options?: DialogueChoreographerOptions
	);

	getTotalDuration(): number;
	getActiveBeatAt( time: number ): DialogueBeat | null;
	evaluate( time: number ): DialogueEvaluateResult;
}

// ---------------------------------------------------------------------------
// MotionCurves (`examples/jsm/animation/MotionCurves.js`)
// ---------------------------------------------------------------------------

export type EasingFunction = ( t: number ) => number;

export type EasingName =
	| 'linear'
	| 'quadIn' | 'quadOut' | 'quadInOut'
	| 'cubicIn' | 'cubicOut' | 'cubicInOut'
	| 'quartIn' | 'quartOut' | 'quartInOut'
	| 'expoIn' | 'expoOut' | 'expoInOut'
	| 'sineIn' | 'sineOut' | 'sineInOut'
	| 'backIn' | 'backOut' | 'backInOut'
	| 'elasticOut'
	| 'bounceOut'
	| 'snappyOut'
	| 'cinemaEase'
	| 'whipCurve';

export declare const EASINGS: Readonly<Record<EasingName, EasingFunction>>;

export type EasingSpec = EasingName | EasingFunction;

export declare function evaluateEasing( easing: EasingSpec | null | undefined, t: number ): number;
export declare function createSteppedEasing( steps: number, baseEasing?: EasingSpec | null ): EasingFunction;

export interface SpringOptions {
	from?: number;
	to?: number;
	stiffness?: number;
	damping?: number;
	mass?: number;
	initialVelocity?: number;
}

export declare function springEvaluate( time: number, options?: SpringOptions ): number;
export declare function springVelocity( time: number, options?: SpringOptions ): number;
export declare function springSettleTime( options?: SpringOptions, threshold?: number ): number;

export type KeyframeTrackValue = number | Vector2Like | Vector3Like | ColorLike | number[];

export interface KeyframeTrackBuilderOptions {
	fps?: number;
	defaultEasing?: EasingSpec;
}

export declare class KeyframeTrackBuilder<T extends KeyframeTrackValue = KeyframeTrackValue> {
	fps: number;
	defaultEasing: EasingSpec;
	readonly length: number;
	readonly duration: number;

	constructor( options?: KeyframeTrackBuilderOptions );

	add( time: number, value: T, easing?: EasingSpec | null ): this;
	hold( time: number ): this;
	clear(): this;
	evaluate( time: number, target?: T | null ): T;
	toKeyframeTrack( propertyName: string, options?: number | { fps?: number } ): KeyframeTrackLike;
	toSequencerKeyframes( options?: number | { fps?: number; resample?: boolean } ): Array<{ time: number; value: T }>;
}

// ---------------------------------------------------------------------------
// CrowdDirector (`examples/jsm/animation/CrowdDirector.js`)
// ---------------------------------------------------------------------------

export declare const CROWD_FORMATIONS: {
	readonly AVENUE_LANES: 'AVENUE_LANES';
	readonly PLAZA_MILLING: 'PLAZA_MILLING';
	readonly STADIUM_WAVE: 'STADIUM_WAVE';
	readonly PROCESSION_ARC: 'PROCESSION_ARC';
};
export type CrowdFormation = ( typeof CROWD_FORMATIONS )[ keyof typeof CROWD_FORMATIONS ];

export interface CrowdDirectorMaterialOverrides {
	torso?: MaterialLike;
	body?: MaterialLike;
	head?: MaterialLike;
	legs?: MaterialLike;
	arms?: MaterialLike;
}

export interface CrowdDirectorOptions {
	count?: number;
	formation?: CrowdFormation;
	seed?: number | string;
	length?: number;
	width?: number;
	laneOffset?: number;
	radius?: number;
	rows?: number;
	cols?: number;
	walkSpeed?: number;
	speedVariance?: number;
	scaleRange?: [ number, number ];
	bobAmplitude?: number;
	bobFrequency?: number;
	swayAmplitude?: number;
	strideLean?: number;
	waveSpeed?: number;
	waveAmplitude?: number;
	waveWidth?: number;
	tierRise?: number;
	rowSpacing?: number;
	seatSpacing?: number;
	curve?: CurveLike<Vector3Like> | null;
	arcAngle?: number;
	laneWidth?: number;
	loop?: boolean;
	groundHeight?: ( ( x: number, z: number ) => number ) | null;
	palette?: ColorRepresentation[];
	skinPalette?: ColorRepresentation[];
	trouserPalette?: ColorRepresentation[];
	colorVariance?: number;
	materials?: MaterialLike | CrowdDirectorMaterialOverrides | null;
	instancer?: CrowdInstancer | null;
}

export interface CrowdAgentState {
	position: Vector3Like;
	heading: number;
	yaw: number;
	speed: number;
	scale: number;
	bob: number;
	walkPhase: number;
	cheer: number;
	pitch: number;
	roll: number;
	armSwing: number;
	row: number;
	col: number;
	lane: number;
}

export declare class CrowdDirector {
	readonly isCrowdDirector: true;
	formation: CrowdFormation;
	seed: number | string;
	rows: number;
	count: number;
	cols: number;
	length: number;
	width: number;
	laneOffset: number;
	radius: number;
	walkSpeed: number;
	waveSpeed: number;
	waveAmplitude: number;
	group: GroupLike;
	curve: CurveLike<Vector3Like> | null;
	instancer: CrowdInstancer;

	constructor( options?: CrowdDirectorOptions );

	setGroundHeight( heightFn: ( ( x: number, z: number ) => number ) | null ): this;
	setPalette( palette: ColorRepresentation[] | null, options?: { colorVariance?: number } ): this;
	getAgentState( index: number, time: number, target?: Partial<CrowdAgentState> | null ): CrowdAgentState;
	evaluate( time: number ): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// AudioLipSyncAnalyzer (`examples/jsm/animation/AudioLipSyncAnalyzer.js`)
// ---------------------------------------------------------------------------

export interface AnalyzeVoiceoverOptions {
	sampleRate?: number;
	windowMs?: number;
	hopMs?: number;
	silenceThreshold?: number;
	minHoldSeconds?: number;
	intensityScale?: number;
}

export interface AnalyzedVisemeKeyframe {
	time: number;
	viseme: VisemeCode;
	energy: number;
}

export interface AnalyzeVoiceoverResult {
	track: LipSyncTrack;
	keyframes: AnalyzedVisemeKeyframe[];
	duration: number;
	sampleRate: number;
	voicedRatio: number;
}

export interface SynthesizeFormantSpeechOptions {
	sampleRate?: number;
	duration?: number;
	wordsPerSecond?: number;
	pitchHz?: number;
}

export interface SynthesizeFormantSpeechResult {
	samples: Float32Array;
	sampleRate: number;
	duration: number;
}

export declare function classifyFormantViseme(
	lowBand: number,
	midLowBand: number,
	midHighBand: number,
	highBand: number,
	zcr: number,
	rms: number,
	silenceThreshold?: number
): VisemeCode;

export declare function analyzeVoiceoverToLipSync(
	input: ArrayBuffer | Uint8Array | Float32Array,
	options?: AnalyzeVoiceoverOptions
): AnalyzeVoiceoverResult;

export declare function synthesizeFormantSpeech(
	text: string,
	options?: SynthesizeFormantSpeechOptions
): SynthesizeFormantSpeechResult;

// ---------------------------------------------------------------------------
// VehicleRig (`examples/jsm/animation/VehicleRig.js`)
// ---------------------------------------------------------------------------

export interface VehicleRigWheelsOverride {
	fl?: Object3DLike | Object3DLike[];
	fr?: Object3DLike | Object3DLike[];
	rl?: Object3DLike | Object3DLike[];
	rr?: Object3DLike | Object3DLike[];
}

export interface VehicleRigOptions {
	curve?: CurveLike<Vector3Like> | null;
	duration?: number;
	speed?: number;
	distanceFn?: ( ( timeSeconds: number ) => number ) | null;
	loop?: boolean;
	wheelRadius?: number;
	wheelbase?: number;
	trackWidth?: number;
	maxSteerAngle?: number;
	rollStiffness?: number;
	pitchStiffness?: number;
	bankingAngle?: number;
	groundHeightFn?: ( ( x: number, z: number ) => number ) | null;
	baseTaillightIntensity?: number;
	brakeTaillightIntensity?: number;
	wheels?: VehicleRigWheelsOverride | null;
	chassis?: Object3DLike | Object3DLike[] | null;
	taillights?: Object3DLike[] | null;
}

export interface VehicleRigState {
	position: Vector3Like;
	heading: number;
	speed: number;
	acceleration: number;
	curvature: number;
	wheelSpinAngle: number;
	steerAngleL: number;
	steerAngleR: number;
	bodyRoll: number;
	bodyPitch: number;
	braking: boolean;
}

export declare class VehicleRig {
	readonly isVehicleRig: true;
	vehicle: Object3DLike;
	curve: CurveLike<Vector3Like> | null;
	duration: number;
	speed: number;
	loop: boolean;
	wheelRadius: number;
	wheelbase: number;
	trackWidth: number;
	maxSteerAngle: number;
	rollStiffness: number;
	pitchStiffness: number;
	bankingAngle: number;
	chassisPivot: GroupLike;
	steerPivotFL: GroupLike | null;
	steerPivotFR: GroupLike | null;
	spinPivotFL: GroupLike | null;
	spinPivotFR: GroupLike | null;
	spinPivotRL: GroupLike | null;
	spinPivotRR: GroupLike | null;

	constructor( vehicleGroup: Object3DLike, options?: VehicleRigOptions );

	evaluate( timeSeconds: number, target?: Partial<VehicleRigState> ): VehicleRigState;
	apply( timeSeconds: number, target?: Partial<VehicleRigState> ): VehicleRigState;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// SecondaryMotionPresets (`examples/jsm/animation/SecondaryMotionPresets.js`)
// ---------------------------------------------------------------------------

export type SecondaryMotionPresetName =
	| 'SILK_CAPE'
	| 'PONYTAIL_HAIR'
	| 'COAT_TAILS'
	| 'BOUNCY_ANTENNA'
	| 'CAR_ANTENNA'
	| 'PROP_SQUASH_POP';

export interface SecondaryMotionPresetConfig {
	readonly id: SecondaryMotionPresetName;
	readonly mode: 'chain' | 'follow' | 'squash';
	readonly stiffness: number;
	readonly damping: number;
	readonly gravity: number;
	readonly drag: number;
	readonly windScale: number;
	readonly [ key: string ]: unknown;
}

export declare const SECONDARY_MOTION_PRESETS: Readonly<Record<SecondaryMotionPresetName, SecondaryMotionPresetConfig>>;

export interface WindFieldOptions {
	direction?: Vector3Like | readonly [ number, number, number ];
	strength?: number;
	gustiness?: number;
	frequency?: number;
	turbulence?: number;
	seed?: number;
	position?: Vector3Like | null;
	target?: Vector3Like;
}

export interface SecondaryMotionOptions {
	wind?: WindFieldOptions;
	stiffness?: number;
	damping?: number;
	gravity?: number;
	drag?: number;
	windScale?: number;
	preRollSeconds?: number;
	subSteps?: number;
	chainCount?: number;
	segmentLength?: number;
	attachBone?: 'head' | 'chest' | string;
	squashAmount?: number;
	stretchScale?: number;
	[ key: string ]: unknown;
}

export interface SecondaryMotionEvalResult {
	preset: SecondaryMotionPresetName;
	time: number;
	wind: Vector3Like;
	squashFactor: number;
	activeMode: 'chain' | 'follow' | 'squash';
}

export interface SecondaryMotionHandle {
	readonly isSecondaryMotionRig: true;
	readonly target: Object3DLike | StylizedCharacterHandle | Object3DLike[];
	readonly springChain: SpringChain | null;
	readonly squashStretch: SquashStretchModifier | null;
	presetName: SecondaryMotionPresetName;
	evaluate(
		timeSeconds: number,
		poseCallback?: ( ( t: number ) => void ) | null,
		evalOptions?: Record<string, unknown>
	): SecondaryMotionEvalResult;
	setPreset( presetName: SecondaryMotionPresetName | string, overrides?: SecondaryMotionOptions ): SecondaryMotionHandle;
	setWind( windOptions: WindFieldOptions ): SecondaryMotionHandle;
	getWindConfig(): Record<string, unknown>;
	reset(): SecondaryMotionHandle;
	dispose(): void;
}

export declare function evaluateWindField( timeSeconds: number, options?: WindFieldOptions ): Vector3Like;

export declare function createSecondaryMotionRig(
	targetOrBones: Object3DLike | StylizedCharacterHandle | readonly Object3DLike[],
	presetName?: SecondaryMotionPresetName | string,
	options?: SecondaryMotionOptions
): SecondaryMotionHandle;

export declare function attachSecondaryMotion(
	rigOrObject: Object3DLike | StylizedCharacterHandle | readonly Object3DLike[],
	presetName?: SecondaryMotionPresetName | string,
	options?: SecondaryMotionOptions
): SecondaryMotionHandle;

// ---------------------------------------------------------------------------
// CharacterLocomotion (`examples/jsm/animation/CharacterLocomotion.js`)
// ---------------------------------------------------------------------------

export interface CharacterLocomotionOptions {
	gait?: string | Record<string, unknown>;
	speed?: number;
	path?: CurveLike<Vector3Like> | null;
	pathDuration?: number;
	loop?: boolean;
	heightFn?: ( ( x: number, z: number ) => number ) | null;
	normalFn?: ( ( x: number, z: number, target: Vector3Like ) => Vector3Like ) | null;
	terrain?: Object3DLike | Record<string, unknown> | null;
	floorY?: number;
	bankStrength?: number;
	maxBankRad?: number;
	slopeLean?: number;
	footConform?: number;
	pelvisDropFactor?: number;
	raycastHeight?: number;
}

export interface CharacterLocomotionState {
	position: Vector3Like;
	rootGroundY: number;
	leftGroundY: number;
	rightGroundY: number;
	leftFootY: number;
	rightFootY: number;
	bankAngleRad: number;
	slopePitchRad: number;
}

export declare class CharacterLocomotion {
	readonly isCharacterLocomotion: true;
	rig: StylizedCharacterHandle;
	walker: WalkCycleGenerator;
	heightFn: ( ( x: number, z: number ) => number ) | null;
	normalFn: ( ( x: number, z: number, target: Vector3Like ) => Vector3Like ) | null;
	terrain: Object3DLike | Record<string, unknown> | null;
	floorY: number;
	bankStrength: number;
	maxBankRad: number;
	slopeLean: number;
	footConform: number;
	pelvisDropFactor: number;
	raycastHeight: number;

	constructor( characterRig: StylizedCharacterHandle, options?: CharacterLocomotionOptions );

	setGait( gait: string | Record<string, unknown> ): this;
	setPath( path: CurveLike<Vector3Like> | null, duration?: number, loop?: boolean ): this;
	sampleGround( x: number, z: number, outNormal?: Vector3Like ): number;
	evaluate( timeSeconds: number ): CharacterLocomotionState;
}

// ---------------------------------------------------------------------------
// ExpressiveGazeRig (`examples/jsm/animation/ExpressiveGazeRig.js`)
// ---------------------------------------------------------------------------

export type GazeTargetInput =
	| Object3DLike
	| Vector3Like
	| readonly [ number, number, number ]
	| ( ( timeSeconds: number ) => Object3DLike | Vector3Like | readonly [ number, number, number ] | null | undefined )
	| null;

export interface ExpressiveGazeRigOptions {
	seed?: number;
	target?: GazeTargetInput;
	maxHeadYawDeg?: number;
	maxHeadPitchDeg?: number;
	maxEyeYawDeg?: number;
	maxEyePitchDeg?: number;
	eyeLeadSeconds?: number;
	chestFollowWeight?: number;
	neckShare?: number;
	saccadeAmplitudeDeg?: number;
	saccadeIntervalSeconds?: number;
	blinkThresholdDeg?: number;
	additive?: boolean;
}

export interface ExpressiveGazeState {
	headYaw: number;
	headPitch: number;
	eyeYaw: number;
	eyePitch: number;
	saccadeYaw: number;
	saccadePitch: number;
	gazeBlink: number;
}

export declare class ExpressiveGazeRig {
	readonly isExpressiveGazeRig: true;
	rig: StylizedCharacterHandle | Record<string, unknown>;
	seed: number;
	maxHeadYaw: number;
	maxHeadPitch: number;
	maxEyeYaw: number;
	maxEyePitch: number;
	eyeLeadSeconds: number;
	chestFollowWeight: number;
	neckShare: number;
	saccadeAmplitudeRad: number;
	saccadeInterval: number;
	blinkThresholdRad: number;
	additive: boolean;

	constructor( characterRig: StylizedCharacterHandle | Record<string, unknown>, options?: ExpressiveGazeRigOptions );

	setTarget( target: GazeTargetInput ): this;
	lookAt( target: GazeTargetInput, startTime?: number, options?: { transitionSeconds?: number; weight?: number } ): this;
	clearCues(): this;
	evaluate( timeSeconds: number ): ExpressiveGazeState;
}

// ---------------------------------------------------------------------------
// StylizedHairBuilder (`examples/jsm/animation/StylizedHairBuilder.js`)
// ---------------------------------------------------------------------------

export type HairStyleName =
	| 'ANIME_SPIKY'
	| 'PIXAR_SWEPT_BOB'
	| 'HERO_PONYTAIL'
	| 'LONG_FLOWING'
	| 'SIDE_PART_SHORT'
	| 'TWIN_TAILS'
	| 'BRAIDED_CROWN'
	| 'CURLY_AFRO_PUFF'
	| 'WAVY_SHOULDER'
	| 'HIGH_BUN_UPDO';

export interface HairStylePresetConfig {
	readonly id: HairStyleName;
	readonly label: string;
	readonly strandCount: number;
	readonly segments: number;
	readonly color: number;
	readonly [ key: string ]: unknown;
}

export declare const HAIR_STYLES: Readonly<Record<HairStyleName, HairStylePresetConfig>>;

export interface HairStrandGeometryOptions {
	baseWidth?: number;
	tipWidth?: number;
	thickness?: number;
	segments?: number;
	profile?: 'diamond' | 'ribbon' | 'crescent' | string;
	twist?: number;
	taperPower?: number;
	strandId?: number;
}

export declare function buildHairStrandGeometry(
	curvePoints: ReadonlyArray<Vector3Like | readonly [ number, number, number ]>,
	options?: HairStrandGeometryOptions
): Record<string, unknown>;

export interface StylizedHairOptions {
	style?: HairStyleName | string;
	headRadius?: number;
	color?: ColorRepresentation;
	highlightColor?: ColorRepresentation;
	material?: MaterialLike | null;
	strandCount?: number;
	segments?: number;
	scale?: number;
	windStrength?: number;
	windDirection?: Vector3Like | readonly [ number, number, number ];
	seed?: number;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export interface StylizedHairEvaluateOptions {
	windStrength?: number;
	windDirection?: Vector3Like | readonly [ number, number, number ];
	headVelocity?: Vector3Like | readonly [ number, number, number ];
	turbulence?: number;
}

export declare class StylizedHairRig implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isStylizedHairRig: true;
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
	styleName: HairStyleName | string;
	strands: Array<{ mesh: MeshLike; basePosition: Vector3Like; length: number; stiffness: number }>;
	strandMeshes: MeshLike[];

	constructor( options?: StylizedHairOptions );

	evaluate( timeSeconds?: number, options?: StylizedHairEvaluateOptions ): this;
	dispose(): void;
}

export declare function buildStylizedHair( options?: StylizedHairOptions ): StylizedHairRig;

// ---------------------------------------------------------------------------
// MeshDeformer & Lattice3D (`examples/jsm/animation/MeshDeformer.js`)
// ---------------------------------------------------------------------------

export type DeformModeName =
	| 'BEND'
	| 'TWIST'
	| 'TAPER'
	| 'STRETCH'
	| 'SMEAR_MOTION'
	| 'LATTICE_FFD';

export declare const DEFORM_MODES: Readonly<Record<DeformModeName, DeformModeName>>;

export declare class Lattice3D {
	readonly isLattice3D: true;
	readonly nx: number;
	readonly ny: number;
	readonly nz: number;
	bounds: Box3Like;
	offsets: Float32Array;

	constructor( nx?: number, ny?: number, nz?: number, bounds?: Box3Like | null );

	setBounds( boxOrMin: Box3Like | Vector3Like | readonly [ number, number, number ], max?: Vector3Like | readonly [ number, number, number ] ): this;
	setControlOffset( ix: number, iy: number, iz: number, dx: number, dy?: number, dz?: number ): this;
	addControlOffset( ix: number, iy: number, iz: number, dx: number, dy?: number, dz?: number ): this;
	getControlOffset( ix: number, iy: number, iz: number, target?: Vector3Like ): Vector3Like;
	reset(): this;
	evaluateOffset( u: number, v: number, w: number, target?: Vector3Like ): Vector3Like;
	evaluatePoint( u: number, v: number, w: number, target?: Vector3Like ): Vector3Like;
	clone(): Lattice3D;
}

export interface MeshDeformModifierConfig {
	name?: string;
	mode: DeformModeName | string;
	enabled?: boolean;
	axis?: 'x' | 'y' | 'z';
	angle?: number;
	factor?: number;
	amount?: number;
	velocity?: Vector3Like | readonly [ number, number, number ];
	smearLength?: number;
	waveFrequency?: number;
	waveSpeed?: number;
	lattice?: Lattice3D | null;
	recomputeNormals?: boolean;
	evaluateParams?: ( ( timeSeconds: number ) => Record<string, unknown> ) | null;
}

export interface MeshDeformerOptions {
	recomputeNormals?: boolean;
	modifiers?: MeshDeformModifierConfig[];
}

export declare class MeshDeformer {
	readonly isMeshDeformer: true;
	geometry: Record<string, unknown>;
	mesh: MeshLike | null;
	modifiers: MeshDeformModifierConfig[];
	recomputeNormals: boolean;

	constructor( geometryOrMesh: MeshLike | Record<string, unknown>, options?: MeshDeformerOptions );

	addModifier( config: MeshDeformModifierConfig ): this;
	getModifier( indexOrName: number | string ): MeshDeformModifierConfig | null;
	removeModifier( indexOrName: number | string ): boolean;
	setModifierEnabled( indexOrName: number | string, enabled: boolean ): boolean;
	clearModifiers(): this;
	evaluate( timeSeconds?: number, dynamicOverrides?: Record<string, unknown> | null ): this;
	resetToRest(): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// HeroCharacterStudio (`examples/jsm/animation/HeroCharacterStudio.js`)
// ---------------------------------------------------------------------------

export type HeroArchetypeName =
	| 'ANIME_HERO'
	| 'PIXAR_ADVENTURER'
	| 'CHIBI_STYLIZED'
	| 'STUDIO_PROTAGONIST';

export type OutfitPresetName =
	| 'STREETWEAR_HOODIE'
	| 'ANIME_JACKET'
	| 'ADVENTURER_TUNIC'
	| 'CYBER_TECHWEAR'
	| 'STUDIO_CASUAL'
	| 'SCHOOL_UNIFORM';

export type AccessoryPresetName =
	| 'GLASSES_ROUND'
	| 'CYBER_VISOR'
	| 'HEADPHONES'
	| 'SCARF_KNIT'
	| 'BACKPACK'
	| 'HALO_CROWN';

export declare const HERO_ARCHETYPES: Readonly<Record<HeroArchetypeName, Readonly<Record<string, unknown>>>>;
export declare const OUTFIT_PRESETS: Readonly<Record<OutfitPresetName, Readonly<Record<string, unknown>>>>;
export declare const ACCESSORY_PRESETS: Readonly<Record<AccessoryPresetName, Readonly<Record<string, unknown>>>>;

export interface SculptedHeadOptions {
	archetype?: HeroArchetypeName | string;
	headRadius?: number;
	skinColor?: ColorRepresentation;
	eyeColor?: ColorRepresentation;
	browColor?: ColorRepresentation;
	eyePair?: Object3DLike | null;
	eyeMaterial?: MaterialLike | null;
	seed?: number;
}

export interface SculptedHeadHandle {
	group: GroupLike;
	headMesh: MeshLike;
	face: Record<string, unknown>;
	eyeAnchor: GroupLike;
	hairAnchor: GroupLike;
	accessoryAnchor: GroupLike;
	headRadius: number;
	headMetrics: Record<string, number>;
	setExpression( name: string, weight?: number ): void;
	setBlink( amount: number ): void;
	setMouthOpen( amount: number ): void;
	getExpressionState(): Record<string, unknown>;
	lookAtTarget( target: Vector3Like | readonly [ number, number, number ] ): void;
	dispose(): void;
}

export declare function buildSculptedHead( options?: SculptedHeadOptions ): SculptedHeadHandle;

export declare function buildLayeredOutfit(
	outfitName: OutfitPresetName | string,
	bodyMetrics: Record<string, number>,
	options?: Record<string, unknown>
): Record<string, unknown>;

export declare function buildAccessory(
	accessoryName: AccessoryPresetName | string,
	metrics?: Record<string, number>,
	options?: Record<string, unknown>
): { preset: string; mount: string; group: GroupLike; evaluate: ( timeSeconds?: number ) => void; dispose: () => void };

export interface HeroCharacterOptions {
	archetype?: HeroArchetypeName | string;
	outfit?: OutfitPresetName | string;
	hairStyle?: HairStyleName | string;
	hairColor?: ColorRepresentation;
	hairMaterial?: MaterialLike | null;
	hairSecondaryMaterial?: MaterialLike | null;
	eyePair?: Object3DLike | null;
	eyeMaterial?: MaterialLike | null;
	eyeColor?: ColorRepresentation;
	skinColor?: ColorRepresentation;
	outfitColors?: Record<string, ColorRepresentation>;
	accessories?: ReadonlyArray<AccessoryPresetName | string>;
	height?: number;
	seed?: number;
}

export interface HeroCharacterHandle {
	readonly isHeroCharacter: true;
	archetype: HeroArchetypeName | string;
	outfit: OutfitPresetName | string;
	height: number;
	footHeight: number;
	root: GroupLike;
	bones: Record<string, BoneLike>;
	headHandle: SculptedHeadHandle;
	hairRig: StylizedHairRig | null;
	face: Record<string, unknown>;
	targets: Record<string, Object3DLike>;
	poles: Record<string, Object3DLike>;
	footLocks: Record<string, unknown>;
	setExpression( name: string, weight?: number ): void;
	setBlink( amount: number ): void;
	setMouthOpen( amount: number ): void;
	getExpressionState(): Record<string, unknown>;
	updateIK(): void;
	resetPose(): void;
	evaluate( timeSeconds?: number, options?: Record<string, unknown> ): HeroCharacterHandle;
	dispose(): void;
}

export declare function buildHeroCharacter( options?: HeroCharacterOptions ): HeroCharacterHandle;

// ---------------------------------------------------------------------------
// VRMCharacterLoader (`examples/jsm/animation/VRMCharacterLoader.js`)
// ---------------------------------------------------------------------------

export declare const VRM_HUMANOID_BONES: Readonly<Record<string, ReadonlyArray<string>>>;
export declare const VRM_EXPRESSION_MAP: Readonly<Record<string, Readonly<Record<string, unknown>>>>;

export interface ParsedVRMExtensions {
	specVersion: '1.0' | '0.0' | 'generic';
	meta: Record<string, unknown>;
	boneNodeIndices: Record<string, number>;
	expressions: Record<string, Record<string, unknown>>;
	springBoneGroups: Array<Record<string, unknown>>;
	lookAt: Record<string, unknown> | null;
	materialProperties: Array<Record<string, unknown>>;
}

export declare function parseVRMExtensions( gltf: Record<string, unknown> ): ParsedVRMExtensions;

export interface VRMCharacterHandle {
	readonly isVRMCharacter: true;
	specVersion: '1.0' | '0.0' | 'generic';
	meta: Record<string, unknown>;
	parsed: ParsedVRMExtensions;
	root: GroupLike;
	bones: Record<string, Object3DLike>;
	face: Record<string, unknown>;
	morphMeshes: MeshLike[];
	expressions: string[];
	springChains: SpringChain[];
	lookAt: Record<string, unknown> | null;
	animations: AnimationClipLike[];
	height: number;
	setExpression( name: string, weight?: number ): this;
	getExpression( name: string ): number;
	getExpressionState(): Record<string, number>;
	resetExpressions(): this;
	setBlink( weight: number, rightWeight?: number ): this;
	applyLipSync( lipSyncTrack: LipSyncTrack | Record<string, unknown>, timeSeconds: number, options?: Record<string, unknown> ): this;
	evaluate( timeSeconds?: number, options?: Record<string, unknown> ): this;
	upgradeHairMaterials(
		materialOrFactory: MaterialLike | ( ( info: Record<string, unknown>, mesh: MeshLike, oldMaterial: MaterialLike ) => MaterialLike ),
		options?: Record<string, unknown>
	): { upgradedMeshes: MeshLike[]; upgradedMaterials: MaterialLike[]; replacedMaterials: MaterialLike[]; count: number };
	resetPose(): this;
	dispose(): void;
}

export declare function createVRMCharacterHandle(
	gltf: Record<string, unknown>,
	options?: { normalizeHeight?: number | null; faceForward?: boolean }
): VRMCharacterHandle;

export declare function loadVRMCharacter(
	url: string,
	options?: {
		loader?: Record<string, unknown>;
		onProgress?: ( event: unknown ) => void;
		normalizeHeight?: number | null;
		faceForward?: boolean;
	}
): Promise<VRMCharacterHandle>;

export declare function upgradeVRMHairMaterials(
	root: Object3DLike,
	materialOrFactory: MaterialLike | ( ( info: Record<string, unknown>, mesh: MeshLike, oldMaterial: MaterialLike ) => MaterialLike ),
	options?: Record<string, unknown>
): { upgradedMeshes: MeshLike[]; upgradedMaterials: MaterialLike[]; replacedMaterials: MaterialLike[]; count: number };
