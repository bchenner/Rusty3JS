/**
 * TypeScript declarations for `rusty3js/mograph` (`examples/jsm/mograph/MoGraph.js`).
 */

import type { AudioBandName, AudioBandSample } from './fx.js';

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

export interface Matrix4Like {
	elements: number[];
}

export interface ColorLike {
	r: number;
	g: number;
	b: number;
}

export type ColorRepresentation = number | string | ColorLike;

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

export interface GroupLike extends Object3DLike {
	isGroup?: boolean;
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

export interface TextureLike {
	isTexture?: boolean;
	dispose(): void;
}

export interface CurveLike<T = Vector3Like> {
	closed?: boolean;
	getPoint( t: number, optionalTarget?: T ): T;
	getPointAt?( u: number, optionalTarget?: T ): T;
	getTangent?( t: number, optionalTarget?: T ): T;
	getTangentAt?( u: number, optionalTarget?: T ): T;
}

// ---------------------------------------------------------------------------
// Cloner & Effectors (`examples/jsm/mograph/Cloner.js`)
// ---------------------------------------------------------------------------

export declare const CLONER_MODES: Readonly<{
	LINEAR: 'LINEAR';
	RADIAL: 'RADIAL';
	GRID: 'GRID';
	SPLINE: 'SPLINE';
	HONEYCOMB: 'HONEYCOMB';
}>;
export type ClonerMode = ( typeof CLONER_MODES )[ keyof typeof CLONER_MODES ];

export declare const FALLOFF_SHAPES: Readonly<{
	INFINITE: 'INFINITE';
	SPHERE: 'SPHERE';
	BOX: 'BOX';
	LINEAR: 'LINEAR';
}>;
export type FalloffShape = ( typeof FALLOFF_SHAPES )[ keyof typeof FALLOFF_SHAPES ];

export type MoGraphVec3Input =
	| Vector3Like
	| [ number, number, number ]
	| { x?: number; y?: number; z?: number }
	| number;

export type MoGraphEasingName =
	| 'linear'
	| 'quadIn'
	| 'quadOut'
	| 'quadInOut'
	| 'cubicIn'
	| 'cubicOut'
	| 'cubicInOut'
	| 'quartOut'
	| 'quintOut'
	| 'sineIn'
	| 'sineOut'
	| 'sineInOut'
	| 'expoOut'
	| 'backOut'
	| 'smoothstep';

export type MoGraphEasing = MoGraphEasingName | ( ( t: number ) => number );

export interface CloneEvaluationState {
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	color: ColorLike;
}

export interface MoGraphEffector {
	isEffector?: boolean;
	enabled?: boolean;
	apply( state: CloneEvaluationState, index: number, total: number, time: number ): void;
}

export interface FalloffFieldOptions {
	shape?: FalloffShape;
	position?: MoGraphVec3Input;
	size?: MoGraphVec3Input;
	feather?: number;
	invert?: boolean;
	direction?: MoGraphVec3Input;
}

export declare class FalloffField {
	readonly isFalloffField: true;
	shape: FalloffShape;
	position: Vector3Like;
	size: Vector3Like;
	feather: number;
	invert: boolean;
	direction: Vector3Like;

	constructor( options?: FalloffFieldOptions );

	sample( worldPos: Vector3Like ): number;
}

export interface BaseEffectorOptions {
	enabled?: boolean;
	strength?: number;
	falloff?: FalloffField | null;
}

export interface PlainEffectorOptions extends BaseEffectorOptions {
	position?: MoGraphVec3Input;
	rotation?: MoGraphVec3Input;
	scale?: MoGraphVec3Input;
	color?: ColorRepresentation | null;
	colorBlend?: number;
}

export declare class PlainEffector implements MoGraphEffector {
	readonly isEffector: true;
	enabled: boolean;
	strength: number;
	falloff: FalloffField | null;
	position: Vector3Like;
	rotation: Vector3Like;
	scale: Vector3Like;
	color: ColorLike | null;
	colorBlend: number;

	constructor( options?: PlainEffectorOptions );

	apply( state: CloneEvaluationState, index?: number, total?: number, time?: number ): void;
}

export interface StepEffectorOptions extends BaseEffectorOptions {
	position?: MoGraphVec3Input;
	rotation?: MoGraphVec3Input;
	scale?: MoGraphVec3Input;
	timeOffset?: number;
	duration?: number;
	stagger?: number;
	easing?: MoGraphEasing;
	colorStart?: ColorRepresentation | null;
	colorEnd?: ColorRepresentation | null;
}

export declare class StepEffector implements MoGraphEffector {
	readonly isEffector: true;
	enabled: boolean;
	strength: number;
	falloff: FalloffField | null;
	position: Vector3Like;
	rotation: Vector3Like;
	scale: Vector3Like;
	timeOffset: number;
	duration: number;
	stagger: number;
	easing: MoGraphEasing;
	colorStart: ColorLike | null;
	colorEnd: ColorLike | null;

	constructor( options?: StepEffectorOptions );

	apply( state: CloneEvaluationState, index: number, total: number, time: number ): void;
}

export interface NoiseEffectorOptions extends BaseEffectorOptions {
	positionAmp?: MoGraphVec3Input;
	rotationAmp?: MoGraphVec3Input;
	scaleAmp?: MoGraphVec3Input;
	frequency?: number;
	speed?: number;
	seed?: number;
}

export declare class NoiseEffector implements MoGraphEffector {
	readonly isEffector: true;
	enabled: boolean;
	strength: number;
	falloff: FalloffField | null;
	positionAmp: Vector3Like;
	rotationAmp: Vector3Like;
	scaleAmp: Vector3Like;
	frequency: number;
	speed: number;
	seed: number;

	constructor( options?: NoiseEffectorOptions );

	apply( state: CloneEvaluationState, index: number, total: number, time: number ): void;
}

export interface AudioEffectorDriverLike {
	evaluate(
		time: number,
		target?: AudioBandSample | null
	): Partial<Record<AudioBandName, number>> & Record<string, number>;
}

export interface AudioEffectorOptions extends BaseEffectorOptions {
	driver?: AudioEffectorDriverLike | null;
	band?: AudioBandName | ( string & {} );
	positionAmp?: MoGraphVec3Input;
	rotationAmp?: MoGraphVec3Input;
	scaleAmp?: MoGraphVec3Input;
	colorTarget?: ColorRepresentation | null;
	colorBlend?: number;
	threshold?: number;
	sensitivity?: number;
}

export declare class AudioEffector implements MoGraphEffector {
	readonly isEffector: true;
	enabled: boolean;
	strength: number;
	falloff: FalloffField | null;
	driver: AudioEffectorDriverLike | null;
	band: AudioBandName | string;
	positionAmp: Vector3Like;
	rotationAmp: Vector3Like;
	scaleAmp: Vector3Like;
	colorTarget: ColorLike | null;
	colorBlend: number;
	threshold: number;
	sensitivity: number;

	constructor( options?: AudioEffectorOptions );

	apply( state: CloneEvaluationState, index: number, total: number, time: number ): void;
}

export interface ClonerOptions {
	mode?: ClonerMode;
	count?: number;
	gridCount?: [ number, number, number ];
	spacing?: MoGraphVec3Input;
	radius?: number;
	startAngle?: number;
	endAngle?: number;
	alignToCircle?: boolean;
	curve?: CurveLike<Vector3Like> | null;
	splineOffset?: number;
	alignToSpline?: boolean;
	baseColor?: ColorRepresentation;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export declare class Cloner implements Object3DLike {
	readonly isObject3D: true;
	readonly isCloner: true;
	name: string;
	type: 'Cloner' | string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	mode: ClonerMode;
	gridCount: [ number, number, number ];
	count: number;
	spacing: Vector3Like;
	radius: number;
	startAngle: number;
	endAngle: number;
	alignToCircle: boolean;
	curve: CurveLike<Vector3Like> | null;
	splineOffset: number;
	alignToSpline: boolean;
	baseColor: ColorLike;
	castShadow: boolean;
	receiveShadow: boolean;
	effectors: MoGraphEffector[];
	instancedMesh: InstancedMeshLike | null;

	constructor( geometry: BufferGeometryLike, material: MaterialLike | MaterialLike[], options?: ClonerOptions );

	addEffector( effector: MoGraphEffector ): this;
	removeEffector( effector: MoGraphEffector ): this;
	clearEffectors(): this;
	evaluate( time?: number ): this;
	getInstanceMatrix( index: number, target?: Matrix4Like ): Matrix4Like;
	getBasePosition( index: number, target?: Vector3Like ): Vector3Like;
	getInstanceColor( index: number, target?: ColorLike ): ColorLike;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// MotionGraphicPrimitives (`examples/jsm/mograph/MotionGraphicPrimitives.js`)
// ---------------------------------------------------------------------------

export type PrimitiveVec3Input = Vector3Like | [ number, number, number ] | { x?: number; y?: number; z?: number };
export type PrimitiveEasingName = 'linear' | 'quadOut' | 'cubicOut' | 'cubicInOut' | 'backOut';
export type PrimitiveEasing = PrimitiveEasingName | ( ( t: number ) => number );

export interface AnimatedSplineTubeOptions {
	curve?: CurveLike<Vector3Like>;
	points?: Vector3Like[];
	tubularSegments?: number;
	radius?: number;
	radialSegments?: number;
	closed?: boolean;
	color?: ColorRepresentation;
	emissive?: ColorRepresentation;
	emissiveIntensity?: number;
	roughness?: number;
	metalness?: number;
	material?: MaterialLike | null;
	arrowhead?: boolean;
	arrowRadius?: number;
	arrowLength?: number;
	arrowRadialSegments?: number;
	progress?: number;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export declare class AnimatedSplineTube implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isAnimatedSplineTube: true;
	name: string;
	type: 'AnimatedSplineTube' | string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	curve: CurveLike<Vector3Like>;
	tubularSegments: number;
	radius: number;
	radialSegments: number;
	closed: boolean;
	tubeGeometry: BufferGeometryLike | null;
	material: MaterialLike | null;
	tubeMesh: MeshLike;
	arrowheadGeometry: BufferGeometryLike | null;
	arrowheadMesh: MeshLike | null;
	progress: number;

	constructor(
		curveOrOptions?: CurveLike<Vector3Like> | Vector3Like[] | AnimatedSplineTubeOptions,
		options?: AnimatedSplineTubeOptions
	);

	setProgress( p: number ): this;
	dispose(): void;
}

export interface ProgressArc3DOptions {
	startAngle?: number;
	maxAngle?: number;
	innerRadius?: number;
	outerRadius?: number;
	depth?: number;
	bevelSize?: number;
	segments?: number;
	showTrack?: boolean;
	track?: boolean;
	color?: ColorRepresentation;
	emissive?: ColorRepresentation;
	emissiveIntensity?: number;
	trackColor?: ColorRepresentation;
	trackOpacity?: number;
	roughness?: number;
	metalness?: number;
	progress?: number;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export declare class ProgressArc3D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isProgressArc3D: true;
	name: string;
	type: 'ProgressArc3D' | string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	startAngle: number;
	maxAngle: number;
	innerRadius: number;
	outerRadius: number;
	depth: number;
	bevelSize: number;
	segments: number;
	arcMaterial: MaterialLike | null;
	arcGeometry: BufferGeometryLike | null;
	arcMesh: MeshLike;
	startCapMesh: MeshLike;
	endCapMesh: MeshLike;
	trackGeometry: BufferGeometryLike | null;
	trackMaterial: MaterialLike | null;
	trackMesh: MeshLike | null;
	progress: number;

	constructor( options?: ProgressArc3DOptions );

	setProgress( p: number ): this;
	dispose(): void;
}

export interface Callout3DOptions {
	anchorPoint?: PrimitiveVec3Input;
	elbowPoint?: PrimitiveVec3Input;
	cardPoint?: PrimitiveVec3Input;
	title?: string;
	label?: string;
	subtitle?: string;
	cardWidth?: number;
	cardHeight?: number;
	cardDepth?: number;
	cardCornerRadius?: number;
	pinRadius?: number;
	lineRadius?: number;
	accentColor?: ColorRepresentation;
	cardColor?: ColorRepresentation;
	textColor?: string;
	cardOpacity?: number;
	reveal?: number;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export declare class Callout3D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isCallout3D: true;
	name: string;
	type: 'Callout3D' | string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	anchorPoint: Vector3Like;
	elbowPoint: Vector3Like;
	cardPoint: Vector3Like;
	title: string;
	subtitle: string;
	cardWidth: number;
	cardHeight: number;
	cardDepth: number;
	cardCornerRadius: number;
	pinRadius: number;
	lineRadius: number;
	cardOpacity: number;
	accentMaterial: MaterialLike | null;
	pinMesh: MeshLike;
	leaderSeg1: MeshLike;
	elbowJointMesh: MeshLike;
	leaderSeg2: MeshLike;
	cardGroup: GroupLike;
	cardMaterial: MaterialLike | null;
	cardMesh: MeshLike;
	cardTexture: TextureLike | null;
	cardFaceMaterial: MaterialLike | null;
	cardFaceMesh: MeshLike;
	reveal: number;

	constructor( options?: Callout3DOptions );

	setReveal( p: number ): this;
	dispose(): void;
}

export interface BarChart3DOptions {
	values?: number[];
	labels?: string[];
	colors?: ColorRepresentation[] | null;
	width?: number;
	depth?: number;
	maxHeight?: number;
	maxValue?: number | null;
	barGap?: number;
	basePlate?: boolean;
	basePlateHeight?: number;
	basePlateColor?: ColorRepresentation;
	stagger?: number;
	easing?: PrimitiveEasing;
	roughness?: number;
	metalness?: number;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export declare class BarChart3D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isBarChart3D: true;
	name: string;
	type: 'BarChart3D' | string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	values: number[];
	labels: string[];
	width: number;
	depth: number;
	maxHeight: number;
	barGap: number;
	stagger: number;
	easing: PrimitiveEasing;
	maxValue: number;
	bars: MeshLike[];
	barHeights: Float32Array;
	basePlateMesh: MeshLike | null;

	constructor( options?: BarChart3DOptions );

	evaluate( time: number, duration?: number ): this;
	getBarHeight( index: number ): number;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// TitleCard3D (`examples/jsm/mograph/TitleCard3D.js`)
// ---------------------------------------------------------------------------

export type TitleCardStyle =
	| 'CHAPTER_CARD'
	| 'LOWER_THIRD'
	| 'STAT_CALLOUT'
	| 'SPLIT_BANNER'
	| 'END_SCREEN';

export type TitleCardPhase = 'before' | 'in' | 'hold' | 'out' | 'after';

export declare const TITLE_CARD_STYLES: Readonly<{
	CHAPTER_CARD: 'CHAPTER_CARD';
	LOWER_THIRD: 'LOWER_THIRD';
	STAT_CALLOUT: 'STAT_CALLOUT';
	SPLIT_BANNER: 'SPLIT_BANNER';
	END_SCREEN: 'END_SCREEN';
}>;

export interface TitleCard3DOptions {
	style?: TitleCardStyle;
	title?: string;
	subtitle?: string;
	eyebrow?: string;
	metric?: string;
	width?: number;
	height?: number;
	depth?: number;
	accentColor?: ColorRepresentation;
	backgroundColor?: ColorRepresentation;
	textColor?: ColorRepresentation;
	inDuration?: number;
	holdDuration?: number;
	outDuration?: number;
	startTime?: number;
	stiffness?: number;
	damping?: number;
}

export interface TitleCardEvaluation {
	phase: TitleCardPhase;
	visibility: number;
	reveal: number;
}

export declare class TitleCard3D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isTitleCard3D: true;
	name: string;
	type: 'TitleCard3D' | string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	style: TitleCardStyle;
	title: string;
	subtitle: string;
	eyebrow: string;
	metric: string;

	constructor( options?: TitleCard3DOptions );

	setContent( content: { title?: string; subtitle?: string; eyebrow?: string; metric?: string } ): this;
	evaluate( time: number, target?: TitleCardEvaluation ): TitleCardEvaluation;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// KineticText3D (`examples/jsm/mograph/KineticText3D.js`)
// ---------------------------------------------------------------------------

export type KineticLayout = 'HORIZONTAL' | 'STACKED' | 'ARC';
export type KineticAnimation = 'SPRING_POP' | 'WAVE' | 'TYPEWRITER' | 'FLIP_IN' | 'AUDIO_BOUNCE';

export declare const KINETIC_LAYOUTS: Readonly<{
	HORIZONTAL: 'HORIZONTAL';
	STACKED: 'STACKED';
	ARC: 'ARC';
}>;

export declare const KINETIC_ANIMATIONS: Readonly<{
	SPRING_POP: 'SPRING_POP';
	WAVE: 'WAVE';
	TYPEWRITER: 'TYPEWRITER';
	FLIP_IN: 'FLIP_IN';
	AUDIO_BOUNCE: 'AUDIO_BOUNCE';
}>;

export interface KineticText3DOptions {
	tokens?: string[];
	layout?: KineticLayout;
	animation?: KineticAnimation;
	startTime?: number;
	stagger?: number;
	tileHeight?: number;
	tileDepth?: number;
	gap?: number;
	arcRadius?: number;
	accentColor?: ColorRepresentation;
	highlightWords?: Array<string | number>;
	audioDriver?: AudioEffectorDriverLike | null;
	audioBand?: AudioBandName | string;
	stiffness?: number;
	damping?: number;
}

export interface KineticTextEvaluation {
	activeCount: number;
	totalCount: number;
	progress: number;
}

export declare class KineticText3D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isKineticText3D: true;
	name: string;
	type: 'KineticText3D' | string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	layout: KineticLayout;
	animation: KineticAnimation;

	constructor( text: string, options?: KineticText3DOptions );

	evaluate( time: number, target?: KineticTextEvaluation ): KineticTextEvaluation;
	getWordMeshes(): MeshLike[];
	dispose(): void;
}

// ---------------------------------------------------------------------------
// LyricVideoDirector (`examples/jsm/mograph/LyricVideoDirector.js`)
// ---------------------------------------------------------------------------

export type LyricEditStyleName =
	| 'VIRAL_KINETIC'
	| 'NEON_SABER'
	| 'GLITCH_VHS'
	| 'LIQUID_WAVE'
	| 'HANDWRITTEN_LOFI'
	| 'KARAOKE_SWEEP'
	| 'EDITORIAL_MAGAZINE'
	| 'THREE_D_FLY'
	| 'AMV_KHANTRAST'
	| 'MANGA_PANEL'
	| 'SCRAPBOOK_COLLAGE'
	| 'KINETIC_POSTER'
	| 'LOFI_SERIF'
	| 'PRACTICAL_INK';

export interface LyricEditStyleConfig {
	readonly id: LyricEditStyleName;
	readonly label: string;
	readonly fontFamily: string;
	readonly fontWeight: string;
	readonly fontSizeRatio: number;
	readonly textColor: string;
	readonly accentColor: string;
	readonly secondaryAccent?: string;
	readonly pillColor: string | null;
	readonly strokeColor: string;
	readonly strokeWidth: number;
	readonly glowColor: string;
	readonly glowBlur: number;
	readonly uppercase: boolean;
	readonly italic?: boolean;
	readonly beatPop: number;
	readonly driftPx: number;
	readonly steppedFps?: number;
	readonly layout: string;
	readonly renderMode: string;
	readonly unspokenColor?: string;
}

export declare const LYRIC_EDIT_STYLES: Readonly<Record<LyricEditStyleName, LyricEditStyleConfig>>;

export interface LyricWordTiming {
	word: string;
	start: number;
	end: number;
	emphasis: boolean;
}

export interface LyricLineCue {
	id?: string;
	start: number;
	end: number;
	text: string;
	words: LyricWordTiming[];
	style?: LyricEditStyleName | string | null;
	position?: string | null;
	bar?: number;
}

export type LyricInputSource =
	| string
	| LyricLineCue[]
	| { segments?: Array<Record<string, unknown>>; words?: Array<Record<string, unknown>>; lines?: LyricLineCue[] };

export declare function parseLyrics(
	input: LyricInputSource,
	options?: { beatGrid?: Record<string, unknown> | null; defaultLineDuration?: number }
): LyricLineCue[];

export interface LyricVideoDirectorOptions {
	lyrics?: LyricInputSource;
	style?: LyricEditStyleName | string;
	styleOverrides?: Partial<LyricEditStyleConfig>;
	renderLayer?: 'all' | 'background' | 'foreground';
	artistTag?: string;
	beatGrid?: Record<string, unknown> | null;
	canvasWidth?: number;
	canvasHeight?: number;
	planeWidth?: number;
	planeHeight?: number;
	zIndex?: number;
}

export interface LyricEvaluationState {
	time: number;
	activeCue: LyricLineCue | null;
	activeCueIndex: number;
	activeWordIndex: number;
	lineProgress: number;
	scale: number;
	opacity: number;
	driftX: number;
	driftY: number;
	rotationZ: number;
	style: string;
}

export declare class LyricVideoDirector implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isLyricVideoDirector: true;
	name: string;
	type: 'LyricVideoDirector' | string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	styleName: string;
	style: LyricEditStyleConfig;
	renderLayer: 'all' | 'background' | 'foreground';
	artistTag: string;
	cues: LyricLineCue[];
	mesh: MeshLike;
	material: MaterialLike;
	texture: TextureLike;

	constructor( options?: LyricVideoDirectorOptions );

	setLyrics( input: LyricInputSource, beatGrid?: Record<string, unknown> | null ): this;
	setStyle( styleName: LyricEditStyleName | string, overrides?: Partial<LyricEditStyleConfig> ): this;
	applyScenePalette( palette: { primaryAccentHex?: string; secondaryAccentHex?: string; inkHex?: string } ): this;
	evaluate( timeSeconds: number, beatState?: Record<string, unknown> | null ): LyricEvaluationState;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// AudioSpectrumVisualizer (`examples/jsm/mograph/AudioSpectrumVisualizer.js`)
// ---------------------------------------------------------------------------

export type SpectrumVisualizerMode = 'RADIAL_RING' | 'LINEAR_BARS' | 'MIRROR_WAVE' | 'ORBIT_HALO';

export declare const SPECTRUM_MODES: ReadonlyArray<SpectrumVisualizerMode>;

export interface AudioSpectrumVisualizerOptions {
	mode?: SpectrumVisualizerMode | string;
	barCount?: number;
	radius?: number;
	width?: number;
	barWidth?: number;
	maxBarHeight?: number;
	colorStart?: ColorRepresentation;
	colorEnd?: ColorRepresentation;
	opacity?: number;
}

export declare class AudioSpectrumVisualizer implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isAudioSpectrumVisualizer: true;
	name: string;
	type: 'AudioSpectrumVisualizer' | string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	mode: SpectrumVisualizerMode;
	barCount: number;
	radius: number;
	spanWidth: number;
	barWidth: number;
	maxBarHeight: number;
	colorStart: ColorLike;
	colorEnd: ColorLike;
	material: MaterialLike;
	mesh: InstancedMeshLike;

	constructor( options?: AudioSpectrumVisualizerOptions );

	evaluate(
		timeSeconds: number,
		beatState?: Record<string, unknown> | null,
		audioSample?: Partial<AudioBandSample> | null
	): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// DiegeticLyric3D (`examples/jsm/mograph/DiegeticLyric3D.js`)
// ---------------------------------------------------------------------------

export type DiegeticPlacementName =
	| 'FLOATING_3D_SIGN'
	| 'ROAD_SURFACE'
	| 'BUILDING_WALL'
	| 'SKY_MONOLITH'
	| 'PLANAR_QUAD'
	| 'WORLD_STAGE';

export interface DiegeticPlacementConfig {
	readonly id: DiegeticPlacementName;
	readonly label: string;
	readonly position: readonly [ number, number, number ];
	readonly rotation: readonly [ number, number, number ];
	readonly scale: number;
	readonly extrusionLayers: number;
	readonly extrusionDepth: number;
	readonly cameraTrackGain: number;
	readonly parallaxYaw: number;
	readonly lightIntensity: number;
}

export declare const DIEGETIC_PLACEMENTS: Readonly<Record<DiegeticPlacementName, DiegeticPlacementConfig>>;

export interface DiegeticLyric3DOptions {
	placement?: DiegeticPlacementName | string;
	style?: LyricEditStyleName | string;
	styleOverrides?: Partial<LyricEditStyleConfig>;
	lyrics?: LyricInputSource;
	beatGrid?: Record<string, unknown> | null;
	cameraTrack?: Record<string, unknown> | null;
	planarCorners?: ReadonlyArray<readonly [ number, number ]> | null;
	position?: readonly [ number, number, number ] | null;
	rotation?: readonly [ number, number, number ] | null;
	scale?: number | null;
	planeWidth?: number;
	planeHeight?: number;
	canvasWidth?: number;
	canvasHeight?: number;
	enableSceneLights?: boolean;
	fps?: number;
}

export declare class DiegeticLyric3D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isDiegeticLyric3D: true;
	name: string;
	type: 'DiegeticLyric3D' | string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	placementName: string;
	placementConfig: DiegeticPlacementConfig;
	fps: number;
	cameraTrack: Record<string, unknown> | null;
	planeWidth: number;
	planeHeight: number;
	rigGroup: GroupLike;
	director: LyricVideoDirector;
	sceneLights: Object3DLike[];

	constructor( options?: DiegeticLyric3DOptions );

	setPlacement( placementName: DiegeticPlacementName | string ): this;
	setStyle( styleName: LyricEditStyleName | string, overrides?: Partial<LyricEditStyleConfig> ): this;
	setPlanarCorners( corners: ReadonlyArray<readonly [ number, number ]> ): this;
	evaluate(
		timeSeconds: number,
		beatState?: Record<string, unknown> | null,
		options?: { sourceFrame?: number | null; cutStartFrame?: number }
	): {
		lyricState: LyricEvaluationState;
		placement: string;
		glowColor: [ number, number, number ];
		glowIntensity: number;
		cameraOffset: { offsetX: number; offsetY: number; scale: number; rot: number };
	};
	dispose(): void;
}

// ---------------------------------------------------------------------------
// ExtrudedText3D (`examples/jsm/mograph/ExtrudedText3D.js`)
// ---------------------------------------------------------------------------

export type Text3DMaterialPresetName =
	| 'CHROME_GOLD'
	| 'BRUSHED_STEEL'
	| 'NEON_EMISSIVE'
	| 'STONE_MONOLITH'
	| 'FROSTED_CRYSTAL'
	| 'ANIME_CRIMSON';

export type Text3DAnimationName =
	| 'STATIC'
	| 'SPRING_POP'
	| 'WAVE'
	| 'BEAT_BOUNCE'
	| 'SHATTER_EXPLODE';

export interface Text3DMaterialPresetConfig {
	readonly id: Text3DMaterialPresetName;
	readonly color: number;
	readonly metalness: number;
	readonly roughness: number;
	readonly emissive?: number;
	readonly emissiveIntensity?: number;
	readonly [ key: string ]: unknown;
}

export declare const TEXT_3D_MATERIALS: Readonly<Record<Text3DMaterialPresetName, Text3DMaterialPresetConfig>>;
export declare const TEXT_3D_ANIMATIONS: Readonly<Record<Text3DAnimationName, Text3DAnimationName>>;

export interface BuildGlyphGeometryOptions {
	size?: number;
	depth?: number;
	bevelEnabled?: boolean;
	bevelSize?: number;
	bevelThickness?: number;
	bevelSegments?: number;
	curveSegments?: number;
	center?: boolean;
}

export declare function buildGlyphGeometry(
	char: string,
	options?: BuildGlyphGeometryOptions
): BufferGeometryLike & { userData?: Record<string, unknown> };

export interface ExtrudedText3DOptions extends BuildGlyphGeometryOptions {
	materialPreset?: Text3DMaterialPresetName | string;
	material?: MaterialLike | null;
	sideMaterial?: MaterialLike | null;
	animation?: Text3DAnimationName | string;
	letterSpacing?: number;
	lineHeight?: number;
	align?: 'left' | 'center' | 'right';
	startTime?: number;
	stagger?: number;
	castShadow?: boolean;
	receiveShadow?: boolean;
	seed?: number;
}

export interface ExtrudedTextEvaluation {
	time: number;
	letterCount: number;
	activeCount: number;
	animation: Text3DAnimationName | string;
}

export declare class ExtrudedText3D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isExtrudedText3D: true;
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
	text: string;
	letterMeshes: MeshLike[];
	totalWidth: number;
	totalHeight: number;
	animation: Text3DAnimationName | string;
	materialPreset: Text3DMaterialPresetName | string;

	constructor( text?: string, options?: ExtrudedText3DOptions );

	setText( newText: string ): this;
	setMaterialPreset( name: Text3DMaterialPresetName | string ): this;
	evaluate( timeSeconds: number, beatState?: Record<string, unknown> | null ): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// MetaphorTypography3D (`examples/jsm/mograph/MetaphorTypography3D.js`)
// ---------------------------------------------------------------------------

export type TypographyMetaphorName =
	| 'STATIC'
	| 'CAGE_COMPRESS'
	| 'EXHALE_CALM'
	| 'MELT_BLEED'
	| 'OVERTHINK_ECHO'
	| 'GRAVITY_SPAGHETTI'
	| 'CLIFF_BRIDGE'
	| 'PARABOLIC_VAULT'
	| 'PATH_FLOW'
	| 'FLOATING_LANTERNS';

export type TypographyTransitionName =
	| 'THROUGH_LETTER_PORTAL'
	| 'STEM_WIPE'
	| 'PIVOT_BRIDGE'
	| 'SHARD_MORPH'
	| 'CAMERA_RAIL';

export type MetaphorTextMaterialName =
	| 'OBSIDIAN_NEON'
	| 'CRYSTAL_SERIF'
	| 'CRIMSON_LIQUID'
	| 'CHROME_PRISM'
	| 'SOLAR_GOLD'
	| 'COMIC_CYAN';

export interface MetaphorTextMaterialConfig {
	readonly id: MetaphorTextMaterialName;
	readonly physical: boolean;
	readonly color: number;
	readonly metalness: number;
	readonly roughness: number;
	readonly emissive: number;
	readonly emissiveIntensity: number;
	readonly clearcoat?: number;
	readonly clearcoatRoughness?: number;
	readonly transparent?: boolean;
	readonly opacity?: number;
}

export declare const TYPOGRAPHY_METAPHORS: Readonly<Record<TypographyMetaphorName, TypographyMetaphorName>>;
export declare const TYPOGRAPHY_TRANSITIONS: Readonly<Record<TypographyTransitionName, TypographyTransitionName>>;
export declare const METAPHOR_TEXT_MATERIALS: Readonly<Record<MetaphorTextMaterialName, MetaphorTextMaterialConfig>>;

export declare function createMetaphorMaterial(
	preset?: MetaphorTextMaterialName | string | Partial<MetaphorTextMaterialConfig>
): MaterialLike;

export interface GlyphPortalAperture {
	x: number;
	y: number;
	radiusX: number;
	radiusY: number;
	radius: number;
}

export declare function findPortalAperture(
	shapes: ReadonlyArray<Record<string, unknown>>,
	offsetX?: number,
	offsetY?: number
): GlyphPortalAperture | null;

export interface MetaphorText3DOptions {
	font?: Record<string, unknown> | null;
	materialPreset?: MetaphorTextMaterialName | string | Partial<MetaphorTextMaterialConfig>;
	material?: MaterialLike | null;
	accentMaterial?: MaterialLike | null;
	accentWords?: ReadonlyArray<string | number>;
	size?: number;
	depth?: number;
	bevelSize?: number;
	bevelThickness?: number;
	bevelSegments?: number;
	curveSegments?: number;
	letterSpacing?: number;
	lineHeight?: number;
	align?: 'left' | 'center' | 'right';
	metaphor?: TypographyMetaphorName | string;
	startTime?: number;
	stagger?: number;
	echoCount?: number;
	curve?: CurveLike<Vector3Like> | null;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export interface MetaphorGlyphRecord {
	char: string;
	word: string;
	wordIndex: number;
	charIndex: number;
	lineIndex: number;
	mesh: MeshLike;
	geometry: BufferGeometryLike;
	baseX: number;
	baseY: number;
	baseZ: number;
	width: number;
	height: number;
	aperture: GlyphPortalAperture | null;
}

export declare class MetaphorText3D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isMetaphorText3D: true;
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
	text: string;
	metaphor: TypographyMetaphorName | string;
	glyphs: MetaphorGlyphRecord[];
	glyphMeshes: MeshLike[];
	echoRings: GroupLike[];
	pivotGroup: GroupLike;
	totalWidth: number;
	totalHeight: number;

	constructor( text?: string, options?: MetaphorText3DOptions );

	setText( newText: string ): this;
	findGlyph( charOrIndex: string | number ): MetaphorGlyphRecord | null;
	getPortalWorldTransform(
		charOrIndex: string | number,
		outCenter?: Vector3Like,
		outNormal?: Vector3Like
	): { center: Vector3Like; normal: Vector3Like; radius: number; glyph: MetaphorGlyphRecord } | null;
	evaluate(
		timeSeconds: number,
		beatState?: Record<string, unknown> | null,
		params?: Record<string, unknown>
	): Record<string, unknown>;
	dispose(): void;
}

export declare class TypographyFlowRig {
	static computeThroughLetterPortal(
		textRig: MetaphorText3D,
		charOrIndex: string | number,
		progress: number,
		outCamPos: Vector3Like,
		outCamTarget: Vector3Like,
		options?: Record<string, unknown>
	): Record<string, unknown>;
	static computeStemWipe(
		wipeObject: Object3DLike,
		progress: number,
		camera: Object3DLike,
		options?: Record<string, unknown>
	): Record<string, unknown>;
	static computeWordMorph(
		sourceRig: MetaphorText3D,
		targetRig: MetaphorText3D,
		progress: number,
		options?: Record<string, unknown>
	): Record<string, unknown>;
	static syncMirrorReflection(
		sourceRig: MetaphorText3D,
		mirrorRig: MetaphorText3D,
		waterY?: number,
		timeSeconds?: number
	): void;
	static sampleCameraRail(
		waypoints: ReadonlyArray<Record<string, unknown>>,
		progress: number,
		outPos: Vector3Like,
		outTarget: Vector3Like
	): Record<string, unknown>;
}
