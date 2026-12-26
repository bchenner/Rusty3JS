/**
 * TypeScript declarations for `rusty3js/cine` (`examples/jsm/cine/Cine.js`).
 */

// ---------------------------------------------------------------------------
// Lightweight Structural Three.js / Platform Interfaces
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
	castShadow?: boolean;
	receiveShadow?: boolean;
	parent?: Object3DLike | null;
	children?: Object3DLike[];
	userData?: Record<string, unknown>;
	add?( ...objects: Object3DLike[] ): this;
	remove?( ...objects: Object3DLike[] ): this;
	lookAt?( vector: Vector3Like | number, y?: number, z?: number ): void;
	traverse?( callback: ( object: Object3DLike ) => void ): void;
	updateMatrixWorld?( force?: boolean ): void;
}

export interface GroupLike extends Object3DLike {
	isGroup?: boolean;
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
}

export interface SceneLike extends Object3DLike {
	isScene?: boolean;
	background?: unknown;
	environment?: unknown;
	environmentIntensity?: number;
	fog?: unknown;
}

export interface CameraLike extends Object3DLike {
	isCamera?: boolean;
	near?: number;
	far?: number;
	zoom?: number;
}

export interface PerspectiveCameraLike extends CameraLike {
	isPerspectiveCamera?: boolean;
	fov: number;
	aspect: number;
	near: number;
	far: number;
	focus: number;
	filmGauge?: number;
	filmOffset?: number;
	updateProjectionMatrix(): void;
}

export interface LightLike extends Object3DLike {
	isLight?: boolean;
	color: ColorLike;
	intensity: number;
	dispose?(): void;
}

export interface DirectionalLightLike extends LightLike {
	isDirectionalLight?: boolean;
	target: Object3DLike;
	shadow?: unknown;
}

export interface SpotLightLike extends LightLike {
	isSpotLight?: boolean;
	target: Object3DLike;
	distance: number;
	angle: number;
	penumbra: number;
	decay: number;
	shadow?: unknown;
}

export interface RectAreaLightLike extends LightLike {
	isRectAreaLight?: boolean;
	width: number;
	height: number;
}

export interface TextureLike {
	isTexture?: boolean;
	dispose(): void;
}

export interface Data3DTextureLike extends TextureLike {
	isData3DTexture?: boolean;
	image: {
		data: Uint8Array | Float32Array;
		width: number;
		height: number;
		depth: number;
	};
}

export interface RenderTargetLike {
	width?: number;
	height?: number;
	texture: TextureLike;
	dispose(): void;
}

export type RGBTuple = [ number, number, number ];
export type ReadonlyRGBTuple = readonly [ number, number, number ];
export type ScalarUniformLike = number | { value: number };
export type Vec3UniformLike = Vector3Like | ColorLike | RGBTuple | { value: Vector3Like | ColorLike | RGBTuple };
export type RGBAPixelBuffer = Uint8Array | Uint8ClampedArray | Float32Array | ArrayLike<number>;

export interface RendererExposureTarget {
	toneMapping?: number;
	toneMappingExposure: number;
}

export interface PMREMGeneratorLike {
	fromScene( scene: SceneLike, sigma?: number ): RenderTargetLike;
	dispose(): void;
}

export type PMREMGeneratorCtor = new ( renderer: unknown ) => PMREMGeneratorLike;

export interface ElementLike {
	appendChild?( child: unknown ): unknown;
	clientWidth?: number;
	clientHeight?: number;
	[ key: string ]: unknown;
}

export interface CanvasElementLike extends ElementLike {
	width: number;
	height: number;
	remove?(): void;
}

// ---------------------------------------------------------------------------
// CineCamera (`examples/jsm/cine/CineCamera.js`)
// ---------------------------------------------------------------------------

export type SensorPresetName =
	| 'FULL_FRAME'
	| 'SUPER_35'
	| 'ARRI_ALEXA_65'
	| 'RED_MONSTRO_8K'
	| 'SIXTEEN_MM'
	| 'ANAMORPHIC_2X';

export interface SensorPreset {
	readonly width: number;
	readonly height: number;
	readonly anamorphicSqueeze: number;
}

export declare const SENSOR_PRESETS: Readonly<Record<SensorPresetName, SensorPreset>>;

export interface CineCameraOptions {
	sensorPreset?: SensorPresetName;
	sensorWidth?: number;
	sensorHeight?: number;
	aspect?: number;
	near?: number;
	far?: number;
	focalLength?: number;
	focusDistance?: number;
	fStop?: number;
	iso?: number;
	shutterAngle?: number;
	fps?: number;
	anamorphicSqueeze?: number;
	focusBreathing?: number;
	apertureBlades?: number;
	apertureRotation?: number;
}

export declare class CineCamera implements PerspectiveCameraLike {
	readonly isObject3D: true;
	readonly isCamera: true;
	readonly isPerspectiveCamera: true;
	readonly isCineCamera: true;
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
	fov: number;
	aspect: number;
	near: number;
	far: number;
	zoom: number;
	focus: number;
	filmGauge: number;
	filmOffset: number;
	sensorPreset: SensorPresetName;
	sensorWidth: number;
	sensorHeight: number;
	focalLength: number;
	focusDistance: number;
	fStop: number;
	iso: number;
	shutterAngle: number;
	fps: number;
	anamorphicSqueeze: number;
	focusBreathing: number;
	apertureBlades: number;
	apertureRotation: number;

	constructor( options?: CineCameraOptions );

	setSensorPreset( name: SensorPresetName ): this;
	getEffectiveFocalLength(): number;
	getHorizontalFOV(): number;
	updateLens(): this;
	updateProjectionMatrix(): void;
	getShutterSpeed(): number;
	getEV100(): number;
	getExposure(): number;
	getApertureRadius(): number;
	getCircleOfConfusion( subjectDistance: number ): number;
	applyExposure( renderer: RendererExposureTarget ): number;
	lookAt( vector: Vector3Like | number, y?: number, z?: number ): void;
	updateMatrixWorld( force?: boolean ): void;
	copy( source: CineCamera, recursive?: boolean ): this;
}

// ---------------------------------------------------------------------------
// CameraRig (`examples/jsm/cine/CameraRig.js`)
// ---------------------------------------------------------------------------

export type CameraRigMode = 'spline' | 'crane';
export type CameraRigAngleFn = ( u: number, t: number ) => number;
export type CameraRigFocusFn = ( t: number, u: number ) => number;
export type CameraRigAmplitude = number | { x?: number; y?: number; z?: number };

export interface CameraRigCurveLike {
	getPoint( t: number, optionalTarget?: Vector3Like ): Vector3Like;
	getPointAt?( u: number, optionalTarget?: Vector3Like ): Vector3Like;
	getTangent?( t: number, optionalTarget?: Vector3Like ): Vector3Like;
	getTangentAt?( u: number, optionalTarget?: Vector3Like ): Vector3Like;
}

export interface CameraRigRackFocusOptions {
	enabled?: boolean;
	target?: Object3DLike | Vector3Like | null;
	offset?: number;
}

export interface CameraRigRackFocusState {
	enabled: boolean;
	target: Object3DLike | Vector3Like | null;
	offset: number;
}

export interface CameraRigHandheldOptions {
	enabled?: boolean;
	seed?: number;
	amplitudePos?: CameraRigAmplitude;
	amplitudeRot?: CameraRigAmplitude;
	frequency?: number;
}

export interface CameraRigHandheldState {
	enabled: boolean;
	seed: number;
	amplitudePos: CameraRigAmplitude;
	amplitudeRot: CameraRigAmplitude;
	frequency: number;
}

export interface FrameGuideOverlayOptions {
	aspect?: number;
	ruleOfThirds?: boolean;
	centerCrosshair?: boolean;
	actionSafe?: boolean;
	titleSafe?: boolean;
	letterbox?: boolean;
	letterboxOpacity?: number;
	guideColor?: string;
}

export interface FrameGuideOverlay {
	element: CanvasElementLike;
	update: ( width?: number, height?: number ) => void;
	dispose: () => void;
}

export interface CameraRigOptions {
	mode?: CameraRigMode;
	duration?: number;
	loop?: boolean;
	easing?: ( ( u: number ) => number ) | null;
	up?: Vector3Like;
	basePosition?: Vector3Like;
	position?: Vector3Like;
	baseQuaternion?: QuaternionLike;
	positionCurve?: CameraRigCurveLike | null;
	targetCurve?: CameraRigCurveLike | null;
	targetObject?: Object3DLike | null;
	targetPosition?: Vector3Like | null;
	roll?: number;
	rollFn?: CameraRigAngleFn | null;
	pivot?: Vector3Like;
	armLength?: number;
	boomAngle?: number;
	boomAngleFn?: CameraRigAngleFn | null;
	swingAngle?: number;
	swingAngleFn?: CameraRigAngleFn | null;
	headPitch?: number;
	headPitchFn?: CameraRigAngleFn | null;
	headYaw?: number;
	headYawFn?: CameraRigAngleFn | null;
	headRoll?: number;
	headRollFn?: CameraRigAngleFn | null;
	rackFocus?: CameraRigRackFocusOptions;
	focusFn?: CameraRigFocusFn | null;
	handheld?: CameraRigHandheldOptions;
}

export declare class CameraRig<TCamera extends CameraLike = CameraLike> {
	camera: TCamera;
	mode: CameraRigMode;
	duration: number;
	loop: boolean;
	easing: ( ( u: number ) => number ) | null;
	up: Vector3Like;
	basePosition: Vector3Like;
	baseQuaternion: QuaternionLike;
	positionCurve: CameraRigCurveLike | null;
	targetCurve: CameraRigCurveLike | null;
	targetObject: Object3DLike | null;
	targetPosition: Vector3Like | null;
	roll: number;
	rollFn: CameraRigAngleFn | null;
	pivot: Vector3Like;
	armLength: number;
	boomAngle: number;
	boomAngleFn: CameraRigAngleFn | null;
	swingAngle: number;
	swingAngleFn: CameraRigAngleFn | null;
	headPitch: number;
	headPitchFn: CameraRigAngleFn | null;
	headYaw: number;
	headYawFn: CameraRigAngleFn | null;
	headRoll: number;
	headRollFn: CameraRigAngleFn | null;
	rackFocus: CameraRigRackFocusState;
	focusFn: CameraRigFocusFn | null;
	handheld: CameraRigHandheldState;

	constructor( camera: TCamera, options?: CameraRigOptions );

	static createFrameGuideOverlay(
		container: ElementLike | null | undefined,
		options?: FrameGuideOverlayOptions
	): FrameGuideOverlay | null;

	evaluate( t: number ): TCamera;
	createFrameGuideOverlay(
		container: ElementLike | null | undefined,
		options?: FrameGuideOverlayOptions
	): FrameGuideOverlay | null;
}

// ---------------------------------------------------------------------------
// DirectorPresets (`examples/jsm/cine/DirectorPresets.js`)
// ---------------------------------------------------------------------------

export type ShotSizeName =
	| 'EXTREME_CLOSE_UP'
	| 'CLOSE_UP'
	| 'MEDIUM_CLOSE_UP'
	| 'MEDIUM'
	| 'MEDIUM_WIDE'
	| 'WIDE'
	| 'ESTABLISHING'
	| 'LOW_ANGLE_HERO'
	| 'HIGH_ANGLE'
	| 'OVER_THE_SHOULDER'
	| 'TWO_SHOT'
	| 'DUTCH_TILT';

export type ShotSizeCode = 'ECU' | 'CU' | 'MCU' | 'MS' | 'MWS' | 'WS' | 'ELS' | 'LOW' | 'HIGH' | 'OTS' | '2S' | 'DUTCH';

export interface ShotSizePreset {
	readonly name: ShotSizeName;
	readonly code: ShotSizeCode;
	readonly frameFraction: number;
	readonly focalLength: number;
	readonly verticalAnchor: number;
	readonly headroom: number;
	readonly elevationDeg: number;
	readonly azimuthDeg: number;
	readonly dutchRollDeg: number;
	readonly ruleOfThirdsX: number;
}

export declare const SHOT_SIZES: Readonly<Record<ShotSizeName, ShotSizePreset>>;

export type CameraMoveType =
	| 'dollyIn'
	| 'dollyOut'
	| 'orbitArc'
	| 'craneReveal'
	| 'pushInTrack'
	| 'whipPan'
	| 'dollyZoom';

export declare const CAMERA_MOVE_TYPES: readonly [
	'dollyIn',
	'dollyOut',
	'orbitArc',
	'craneReveal',
	'pushInTrack',
	'whipPan',
	'dollyZoom'
];

export type FramingSubjectInput =
	| Object3DLike
	| Box3Like
	| Vector3Like
	| ReadonlyArray<Object3DLike | Box3Like | Vector3Like>;

export type ShotSizeInput =
	| ShotSizeName
	| ShotSizeCode
	| number
	| ( Partial<ShotSizePreset> & { frameFraction: number } );

export interface FrameSubjectOptions {
	shotSize?: ShotSizeInput;
	headroom?: number;
	ruleOfThirdsX?: number;
	azimuthDeg?: number;
	elevationDeg?: number;
	dutchRollDeg?: number;
	focalLength?: number;
	applyPresetLens?: boolean;
	fitWidth?: boolean;
}

export interface FrameSubjectResult {
	position: Vector3Like;
	target: Vector3Like;
	distance: number;
	focusDistance: number;
	subjectBox: Box3Like;
}

export interface CameraMoveOptions extends FrameSubjectOptions {
	duration?: number;
	easing?: ( ( u: number ) => number ) | null;
	loop?: boolean;
	handheld?: CameraRigHandheldOptions;
	focusOffset?: number;
	startShotSize?: ShotSizeInput;
	endShotSize?: ShotSizeInput;
	endAzimuthDeg?: number;
	endElevationDeg?: number;
	endDutchRollDeg?: number;
	arcDeg?: number;
	startAzimuthDeg?: number;
	startElevationDeg?: number;
	elevationRiseDeg?: number;
	samples?: number;
	pivot?: Vector3Like;
	armLength?: number;
	startArmLength?: number;
	endArmLength?: number;
	startBoomDeg?: number;
	endBoomDeg?: number;
	startSwingDeg?: number;
	endSwingDeg?: number;
	trackDistance?: number;
	pushInRatio?: number;
	position?: Vector3Like;
	fromTarget?: Vector3Like | Object3DLike | Box3Like | RGBTuple;
	toTarget?: Vector3Like | Object3DLike | Box3Like | RGBTuple;
	panAngleDeg?: number;
	startFocalLength?: number;
	endFocalLength?: number;
}

export interface CameraMoveController<TCamera extends PerspectiveCameraLike = PerspectiveCameraLike> {
	rig: CameraRig<TCamera>;
	evaluate: ( t: number ) => TCamera;
	duration: number;
	moveType: CameraMoveType;
}

export declare function frameSubject(
	camera: PerspectiveCameraLike,
	subjectOrBox: FramingSubjectInput,
	options?: FrameSubjectOptions
): FrameSubjectResult;

export declare function createCameraMove<TCamera extends PerspectiveCameraLike = PerspectiveCameraLike>(
	camera: TCamera,
	subjectOrBox: FramingSubjectInput,
	moveType: CameraMoveType,
	options?: CameraMoveOptions
): CameraMoveController<TCamera>;

// ---------------------------------------------------------------------------
// StudioLightRig (`examples/jsm/cine/StudioLightRig.js`)
// ---------------------------------------------------------------------------

export type StudioLightPresetName =
	| 'THREE_POINT'
	| 'REMBRANDT'
	| 'DRAMATIC_RIM'
	| 'SOFT_COMMERCIAL'
	| 'HIGH_KEY';

export interface StudioLightChannelConfig {
	readonly azimuth: number;
	readonly elevation: number;
	readonly intensity: number;
	readonly color: number;
}

export interface StudioLightPreset {
	readonly key: StudioLightChannelConfig;
	readonly fill: StudioLightChannelConfig;
	readonly rim: StudioLightChannelConfig;
	readonly eyeCatch: StudioLightChannelConfig;
}

export declare const STUDIO_LIGHT_PRESETS: Readonly<Record<StudioLightPresetName, StudioLightPreset>>;

export interface StudioLightRigOptions {
	preset?: StudioLightPresetName;
	target?: Vector3Like;
	subjectRadius?: number;
	distanceFactor?: number;
	shadowMapSize?: number;
	eyeCatchLight?: boolean;
}

export declare class StudioLightRig implements GroupLike {
	static PRESETS: typeof STUDIO_LIGHT_PRESETS;

	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isStudioLightRig: true;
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
	preset: StudioLightPresetName;
	target: Vector3Like;
	subjectRadius: number;
	distanceFactor: number;
	keyLight: DirectionalLightLike;
	fillLight: DirectionalLightLike;
	rimLight: SpotLightLike;
	eyeCatchLight: RectAreaLightLike | null;
	keyAzimuth: number;
	keyElevation: number;
	fillAzimuth: number;
	fillElevation: number;
	rimAzimuth: number;
	rimElevation: number;
	eyeCatchAzimuth: number;
	eyeCatchElevation: number;

	constructor( options?: StudioLightRigOptions );

	setPreset( name: StudioLightPresetName ): this;
	aimAt( target?: Vector3Like | null, subjectRadius?: number ): this;
	setKeyAzimuthElevation( azDeg: number, elDeg: number ): this;
	setContrastRatio( ratio: number ): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// StudioHDRIEnvironment (`examples/jsm/environments/StudioHDRIEnvironment.js`)
// ---------------------------------------------------------------------------

export type StudioHDRIPresetName =
	| 'SOFTBOX_GALLERY'
	| 'WARM_STUDIO'
	| 'COOL_PRODUCT'
	| 'GOLDEN_HOUR'
	| 'NIGHT_NEON'
	| 'OVERCAST_DAY';

export interface StudioHDRIDomeConfig {
	readonly zenith: ReadonlyRGBTuple;
	readonly horizon: ReadonlyRGBTuple;
	readonly ground: ReadonlyRGBTuple;
	readonly intensity: number;
	readonly horizonExponent: number;
}

export interface StudioHDRIPanelConfig {
	readonly name: string;
	readonly shape: 'rect' | 'circle';
	readonly position: ReadonlyRGBTuple;
	readonly size: readonly [ number, number ];
	readonly color: ReadonlyRGBTuple;
	readonly intensity: number;
	readonly roll?: number;
}

export interface StudioHDRIPreset {
	readonly name: StudioHDRIPresetName;
	readonly description: string;
	readonly dome: StudioHDRIDomeConfig;
	readonly panels: ReadonlyArray<StudioHDRIPanelConfig>;
}

export declare const STUDIO_HDRI_PRESETS: Readonly<Record<StudioHDRIPresetName, StudioHDRIPreset>>;

export interface StudioHDRIEnvironmentOptions {
	exposure?: number;
	rotationY?: number;
	saturation?: number;
}

export interface StudioEnvironmentRendererLike {
	readonly domElement?: unknown;
	render?( scene: SceneLike, camera: CameraLike ): unknown;
	PMREMGenerator?: PMREMGeneratorCtor;
}

export declare class StudioHDRIEnvironment implements SceneLike {
	readonly isObject3D: true;
	readonly isScene: true;
	readonly isStudioHDRIEnvironment: true;
	name: string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	presetName: StudioHDRIPresetName;
	exposure: number;
	rotationY: number;
	saturation: number;

	constructor( presetName?: StudioHDRIPresetName | ( string & {} ), options?: StudioHDRIEnvironmentOptions );

	setPreset( presetName: StudioHDRIPresetName | ( string & {} ), options?: StudioHDRIEnvironmentOptions ): this;
	generatePMREM(
		renderer: StudioEnvironmentRendererLike,
		sigma?: number,
		options?: { PMREMGenerator?: PMREMGeneratorCtor }
	): RenderTargetLike;
	dispose(): void;
}

export interface StudioEnvironmentTextureResult {
	renderTarget: RenderTargetLike;
	texture: TextureLike;
	environmentScene: StudioHDRIEnvironment;
	dispose: () => void;
}

export declare function createStudioEnvironmentTexture(
	renderer: StudioEnvironmentRendererLike,
	presetName?: StudioHDRIPresetName | ( string & {} ),
	options?: StudioHDRIEnvironmentOptions & { sigma?: number; PMREMGenerator?: PMREMGeneratorCtor }
): StudioEnvironmentTextureResult;

// ---------------------------------------------------------------------------
// LookPresets (`examples/jsm/cine/LookPresets.js`)
// ---------------------------------------------------------------------------

export type LookPresetName =
	| 'PIXAR_WARM'
	| 'BLADE_RUNNER_NOIR'
	| 'SPIDERVERSE_COMIC'
	| 'ANIME_GOLDEN_HOUR'
	| 'STUDIO_PRODUCT'
	| 'HORROR_DESAT';

export interface LookPreset {
	name: LookPresetName | string;
	label: string;
	description: string;
	renderer: { toneMapping: number; toneMappingExposure: number };
	scene: {
		background: ColorRepresentation | RGBTuple;
		environmentIntensity: number;
		fogColor: ColorRepresentation | RGBTuple;
		fogDensity: number;
	};
	camera: {
		sensorPreset: SensorPresetName;
		focalLength: number;
		fStop: number;
		iso: number;
		shutterAngle: number;
		anamorphicSqueeze: number;
		focusBreathing: number;
		apertureBlades: number;
	};
	lighting: {
		rigPreset: StudioLightPresetName;
		key: StudioLightChannelConfig;
		fill: StudioLightChannelConfig;
		rim: StudioLightChannelConfig;
		eyeCatch: StudioLightChannelConfig;
	};
	cinePost: {
		slope: RGBTuple;
		offset: RGBTuple;
		power: RGBTuple;
		saturation: number;
		shadowTint: RGBTuple;
		highlightTint: RGBTuple;
		splitBalance: number;
		splitStrength: number;
		halationStrength: number;
		halationThreshold: number;
		halationTint: RGBTuple;
		grainIntensity: number;
		vignetteIntensity: number;
		vignetteRoundness: number;
		vignetteSmoothness: number;
	};
	volumetricFog: {
		baseDensity: number;
		heightBase: number;
		heightFalloff: number;
		maxDistance: number;
		anisotropy: number;
		sunDirection: RGBTuple;
		sunColor: RGBTuple;
		sunIntensity: number;
		ambientColor: RGBTuple;
		ambientIntensity: number;
		noiseScale: number;
		noiseStrength: number;
	};
	bloom: { strength: number; radius: number; threshold: number };
	stylized: {
		steppedFps: number | null;
		onTwos: boolean;
		halftone: {
			enabled: boolean;
			dotScale: number;
			angleDeg: number;
			strength: number;
			shadowThreshold: number;
		} | null;
		inkOutline: {
			enabled: boolean;
			thickness: number;
			color: number;
			depthThreshold?: number;
			normalThreshold?: number;
		} | null;
		chromaticPrint?: { enabled: boolean; offsetPx: number };
	};
}

export interface PartialLookPreset {
	name?: string;
	label?: string;
	description?: string;
	renderer?: Partial<LookPreset['renderer']>;
	scene?: Partial<LookPreset['scene']>;
	camera?: Partial<LookPreset['camera']>;
	lighting?: Partial<LookPreset['lighting']>;
	cinePost?: Partial<LookPreset['cinePost']>;
	volumetricFog?: Partial<LookPreset['volumetricFog']>;
	bloom?: Partial<LookPreset['bloom']>;
	stylized?: Partial<LookPreset['stylized']>;
}

export interface LookPresetTargets {
	renderer?: { toneMapping?: number; toneMappingExposure?: number } | null;
	scene?: SceneLike | null;
	camera?: CineCamera | PerspectiveCameraLike | null;
	lightRig?: StudioLightRig | null;
	cinePost?: Partial<
		Record<'slope' | 'offset' | 'power' | 'shadowTint' | 'highlightTint' | 'halationTint', Vec3UniformLike> &
		Record<
			| 'saturation'
			| 'splitBalance'
			| 'splitStrength'
			| 'halationStrength'
			| 'halationThreshold'
			| 'grainIntensity'
			| 'vignetteIntensity'
			| 'vignetteRoundness'
			| 'vignetteSmoothness',
			ScalarUniformLike
		>
	> | null;
	volumetricFog?: Partial<
		Record<'sunDirection' | 'sunColor' | 'ambientColor', Vec3UniformLike> &
		Record<
			| 'baseDensity'
			| 'heightBase'
			| 'heightFalloff'
			| 'maxDistance'
			| 'anisotropy'
			| 'sunIntensity'
			| 'ambientIntensity'
			| 'noiseScale'
			| 'noiseStrength',
			ScalarUniformLike
		>
	> | null;
}

export declare const LOOK_PRESETS: Readonly<Record<LookPresetName, Readonly<LookPreset>>>;
export declare function getLookPreset( name: LookPresetName | ( string & {} ) ): LookPreset;
export declare function applyLookPreset(
	name: LookPresetName | ( string & {} ) | PartialLookPreset,
	targets?: LookPresetTargets
): LookPreset;

// ---------------------------------------------------------------------------
// AreaLightShadowRig (`examples/jsm/lights/AreaLightShadowRig.js`)
// ---------------------------------------------------------------------------

export interface AreaLightShadowRigOptions {
	color?: ColorRepresentation;
	intensity?: number;
	width?: number;
	height?: number;
	targetDistance?: number;
	shadowIntensityScale?: number;
	shadowDistance?: number;
	shadowAngle?: number;
	shadowPenumbra?: number;
	shadowDecay?: number;
	shadowMapSize?: number;
	shadowBias?: number;
	shadowNormalBias?: number;
}

export declare class AreaLightShadowRig implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isAreaLightShadowRig: true;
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
	targetDistance: number;
	shadowIntensityScale: number;
	areaLight: RectAreaLightLike;
	shadowLight: SpotLightLike;

	constructor( options?: AreaLightShadowRigOptions );

	width: number;
	height: number;

	lookAt( vector: Vector3Like ): void;
	lookAt( x: number, y: number, z: number ): void;
	sync(): this;
	applySubSample( u: number, v: number ): Vector3Like;
	resetSubSample(): this;
	createJitterCallback(): ( u: number, v: number ) => void;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// LightBlocker (`examples/jsm/lights/LightBlocker.js`)
// ---------------------------------------------------------------------------

export type LightBlockerMode = 'flag' | 'bounce';

export interface LightBlockerOptions {
	mode?: LightBlockerMode;
	width?: number;
	height?: number;
	color?: ColorRepresentation;
	emissiveIntensity?: number;
	roughness?: number;
}

export declare class LightBlocker implements MeshLike {
	readonly isObject3D: true;
	readonly isMesh: true;
	readonly isLightBlocker: true;
	name: string;
	type: string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	castShadow: boolean;
	receiveShadow: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	geometry: unknown;
	material: MaterialLike;
	width: number;
	height: number;
	bounceColor: ColorLike;
	emissiveIntensity: number;
	bounceRoughness: number;
	mode: LightBlockerMode;

	constructor( options?: LightBlockerOptions );

	setMode( mode: LightBlockerMode ): this;
	setSize( width: number, height: number ): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// LightLinking (`examples/jsm/lights/LightLinking.js`)
// ---------------------------------------------------------------------------

export declare const ALL_CHANNELS: 0xffffffff;
export type ChannelMaskInput = number | Iterable<number> | 'all' | 'none' | null | undefined;

export declare function channelsToMask( maskOrChannels?: ChannelMaskInput ): number;
export declare function setLightChannels<T extends Object3DLike>(
	target: T,
	maskOrChannels: ChannelMaskInput,
	recursive?: boolean
): T;
export declare function setShadowChannels<T extends Object3DLike>(
	target: T,
	maskOrChannels: ChannelMaskInput,
	recursive?: boolean
): T;
export declare function matchesLightChannel( object: Object3DLike, light: LightLike ): boolean;
export declare function matchesShadowChannel( object: Object3DLike, light: LightLike ): boolean;

export interface LightLinkingApplyResult {
	linkedMeshes: number;
	clonedMaterials: number;
	lightsNodes: number;
}

export declare class LightLinkingManager {
	readonly isLightLinkingManager: true;

	constructor();

	applyWebGPU( scene: SceneLike ): LightLinkingApplyResult;
	restore( scene?: SceneLike | null ): this;
	applyShadowPass( light: LightLike, scene: SceneLike ): number;
	restoreShadowPass(): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// AutoExposureController (`examples/jsm/cine/AutoExposureController.js`)
// ---------------------------------------------------------------------------

export type MeteringMode = 'AVERAGE' | 'CENTER_WEIGHTED' | 'SPOT' | 'HIGHLIGHT_PROTECT';

export declare const METERING_MODES: Readonly<{
	AVERAGE: 'AVERAGE';
	CENTER_WEIGHTED: 'CENTER_WEIGHTED';
	SPOT: 'SPOT';
	HIGHLIGHT_PROTECT: 'HIGHLIGHT_PROTECT';
}>;

export interface FrameLuminanceOptions {
	mode?: MeteringMode;
	stride?: number;
	spotRadius?: number;
	spotCenter?: readonly [ number, number ];
	highlightThreshold?: number;
	isLinear?: boolean;
}

export interface FrameLuminanceStats {
	logAverageLuminance: number;
	meanLuminance: number;
	maxLuminance: number;
	highlightClipFraction: number;
	keyValue: number;
	ev100: number;
}

export declare function computeFrameLuminance(
	rgbaBuffer: RGBAPixelBuffer,
	width: number,
	height: number,
	options?: FrameLuminanceOptions
): FrameLuminanceStats;

export interface AutoExposureControllerOptions {
	targetKey?: number;
	minEV?: number;
	maxEV?: number;
	speedUp?: number;
	speedDown?: number;
	highlightProtectWeight?: number;
	maxHighlightClip?: number;
	initialEV?: number;
}

export interface AutoExposureState {
	ev: number;
	exposureMultiplier: number;
	targetEV: number;
}

export declare class AutoExposureController {
	readonly isAutoExposureController: true;
	targetKey: number;
	minEV: number;
	maxEV: number;
	speedUp: number;
	speedDown: number;
	highlightProtectWeight: number;
	maxHighlightClip: number;
	initialEV: number;
	currentEV: number;
	targetEV: number;
	exposureMultiplier: number;

	constructor( options?: AutoExposureControllerOptions );

	reset( ev?: number ): this;
	resetOnCut(
		lumaOrEV?: number | Partial<FrameLuminanceStats> | { ev: number } | null,
		isEV?: boolean
	): AutoExposureState;
	computeTargetEV( lumaOrStats: number | Partial<FrameLuminanceStats> ): number;
	step( lumaOrStats: number | Partial<FrameLuminanceStats>, dt: number ): AutoExposureState;
	applyToRenderer( renderer: RendererExposureTarget | null | undefined ): number;
	applyToPostNode( cinePostNode: { exposure?: ScalarUniformLike } | null | undefined ): number;
	evaluateTimeline(
		lumaSamples: ArrayLike<number | Partial<FrameLuminanceStats>>,
		fps?: number,
		cutFrameIndices?: Iterable<number> | null,
		options?: { bidirectional?: boolean }
	): Float32Array;
}

// ---------------------------------------------------------------------------
// Storyboarder (`examples/jsm/cine/Storyboarder.js`)
// ---------------------------------------------------------------------------

export declare function formatTimecode( frameIndex: number, fps?: number ): string;

export interface StoryboardCameraSpec {
	focalLength?: number;
	fStop?: number;
	preset?: string;
	sensorPreset?: string;
	focusDistance?: number;
	rail?: unknown;
	crane?: unknown;
	handheld?: unknown;
	[ key: string ]: unknown;
}

export interface StoryboardShotInput {
	id?: string;
	durationFrames?: number;
	frames?: number;
	startFrame?: number;
	endFrame?: number;
	camera?: StoryboardCameraSpec | null;
	cameraSpec?: StoryboardCameraSpec | null;
	look?: LookPresetName | LookPreset | Record<string, unknown> | null;
	lookPreset?: LookPresetName | LookPreset | Record<string, unknown> | null;
	notes?: string;
	description?: string;
	label?: string;
	set?: string | null;
	stepFps?: number | null;
	layers?: unknown[];
	variants?: Record<string, unknown>;
	meta?: Record<string, unknown> | null;
}

export interface StoryboardManifestInput {
	name?: string;
	title?: string;
	project?: string;
	director?: string;
	width?: number;
	height?: number;
	fps?: number;
	aspectRatio?: number;
	framesPerShot?: number;
	columns?: number;
	durationInFrames?: number;
	shots: ReadonlyArray<StoryboardShotInput>;
	frames?: Record<string, string>;
}

export type StoryboardInput =
	| StoryboardManifestInput
	| { valid: true; normalized: StoryboardManifestInput }
	| ReadonlyArray<StoryboardShotInput>;

export interface StoryboardShot {
	id: string;
	shotIndex: number;
	startFrame: number;
	endFrame: number;
	frames: number;
	durationFrames: number;
	startTime: number;
	endTime: number;
	durationSeconds: number;
	cameraSpec: StoryboardCameraSpec | null;
	lookPreset: string | Record<string, unknown> | null;
	notes: string;
	label: string;
	set: string | null;
	stepFps: number | null;
	layers: unknown[];
	variants: Record<string, unknown>;
	meta: Record<string, unknown> | null;
}

export interface StoryboardPanel {
	shotId: string;
	shotIndex: number;
	panelIndex: number;
	frame: number;
	timeSeconds: number;
	timecode: string;
	label: string;
	cameraSpec: StoryboardCameraSpec | null;
	lookPreset: string | Record<string, unknown> | null;
	notes: string;
}

export interface StoryboardJSON {
	title: string;
	project: string;
	director: string;
	fps: number;
	width: number;
	height: number;
	aspectRatio: number;
	framesPerShot: number;
	columns: number;
	totalShots: number;
	totalFrames: number;
	durationSeconds: number;
	durationTimecode: string;
	shots: StoryboardShot[];
	panels: Array<StoryboardPanel & { image: string | null }>;
	frames: Record<string, string>;
}

export interface StoryboarderOptions {
	title?: string;
	project?: string;
	director?: string;
	framesPerShot?: number;
	columns?: number;
	aspectRatio?: number;
	fps?: number;
}

export declare class Storyboarder {
	readonly isStoryboarder: true;
	title: string;
	project: string;
	director: string;
	fps: number;
	width: number;
	height: number;
	aspectRatio: number;
	framesPerShot: number;
	columns: number;
	shots: StoryboardShot[];
	totalFrames: number;
	durationSeconds: number;

	constructor( manifestOrShots: StoryboardInput, options?: StoryboarderOptions );

	planKeyframes(): StoryboardPanel[];
	attachFrames( frameMap: Record<string, string> | Map<string, string> | null | undefined ): this;
	getAttachedFrame(
		panel: Pick<StoryboardPanel, 'shotId' | 'shotIndex' | 'panelIndex' | 'frame'> | null | undefined
	): string | null;
	toJSON(): StoryboardJSON;
	generateHTML( options?: { columns?: number; title?: string; showNotes?: boolean } ): string;
	generateSVGContactSheet( options?: {
		columns?: number;
		panelWidth?: number;
		padding?: number;
		gap?: number;
		title?: string;
		background?: string;
	} ): string;
}

// ---------------------------------------------------------------------------
// CubeLUTLoader (`examples/jsm/cine/CubeLUTLoader.js`)
// ---------------------------------------------------------------------------

export type FilmLUTPresetName =
	| 'KODAK_2383'
	| 'FUJI_3513'
	| 'ARRI_LOGC_REC709'
	| 'BLEACH_BYPASS'
	| 'TEAL_ORANGE'
	| 'NOIR_SILVER'
	| 'BLENDER_AGX'
	| 'BLENDER_AGX_PUNCHY';

export interface FilmLUTPreset {
	readonly name: FilmLUTPresetName;
	readonly title: string;
	readonly description: string;
	readonly contrast: number;
	readonly pivot: number;
	readonly shoulder: number;
	readonly toeLift: number;
	readonly saturation: number;
	readonly highlightDesat: number;
	readonly monochrome: boolean;
	readonly lumaWeights: ReadonlyRGBTuple;
	readonly matrix: readonly [ ReadonlyRGBTuple, ReadonlyRGBTuple, ReadonlyRGBTuple ];
	readonly shadowTint: ReadonlyRGBTuple;
	readonly midtoneTint: ReadonlyRGBTuple;
	readonly highlightTint: ReadonlyRGBTuple;
}

export declare const FILM_LUT_PRESETS: Readonly<Record<FilmLUTPresetName, FilmLUTPreset>>;

export interface CubeLUT {
	title: string;
	size: number;
	domainMin: RGBTuple;
	domainMax: RGBTuple;
	data: Float32Array;
}

export interface CubeLUTInput {
	title?: string;
	size: number;
	domainMin?: ReadonlyRGBTuple | null;
	domainMax?: ReadonlyRGBTuple | null;
	data: Float32Array | ArrayLike<number>;
}

export interface LUTTexture3DOptions {
	type?: number;
}

export declare function parseCubeLUT( text: string ): CubeLUT;
export declare function serializeCubeLUT( lut: CubeLUTInput, options?: { precision?: number } ): string;
export declare function createLUTTexture3D( lut: CubeLUTInput, options?: LUTTexture3DOptions ): Data3DTextureLike;
export declare function createFilmLUT(
	presetName: FilmLUTPresetName | ( string & {} ),
	size?: number,
	options?: LUTTexture3DOptions
): { lut: CubeLUT; texture: Data3DTextureLike };
export declare function sampleLUT3D<T extends number[] = RGBTuple>(
	lut: CubeLUTInput,
	r: number,
	g: number,
	b: number,
	target?: T
): T;

// ---------------------------------------------------------------------------
// CameraShakePresets (`examples/jsm/cine/CameraShakePresets.js`)
// ---------------------------------------------------------------------------

export type CameraShakePresetName =
	| 'HANDHELD_DOC'
	| 'BREATHING_SUBTLE'
	| 'TELEPHOTO_DRIFT'
	| 'ACTION_IMPACT'
	| 'EXPLOSION_SHOCKWAVE'
	| 'VEHICLE_VIBRATION'
	| 'EARTHQUAKE';

export interface CameraShakePreset {
	readonly name: CameraShakePresetName;
	readonly description: string;
	readonly frequency: number;
	readonly octaves: number;
	readonly lacunarity: number;
	readonly persistence: number;
	readonly harmonicWeight: number;
	readonly harmonicFreq: number;
	readonly positionAmplitude: Readonly<{ x: number; y: number; z: number }>;
	readonly rotationAmplitude: Readonly<{ x: number; y: number; z: number }>;
}

export declare const CAMERA_SHAKE_PRESETS: Readonly<Record<CameraShakePresetName, CameraShakePreset>>;

export type CameraShakePresetInput =
	| CameraShakePresetName
	| ( Partial<Omit<CameraShakePreset, 'name' | 'positionAmplitude' | 'rotationAmplitude'>> & {
		name?: string;
		positionAmplitude?: { x?: number; y?: number; z?: number };
		rotationAmplitude?: { x?: number; y?: number; z?: number };
	} );

export interface ShakeOffset {
	position: Vector3Like;
	rotation: EulerLike;
}

export interface ShakeEvaluation extends ShakeOffset {
	trauma: number;
}

export interface CameraShakeTraumaEvent {
	triggerTime: number;
	amount: number;
	decaySeconds: number;
	preset: CameraShakePreset | Exclude<CameraShakePresetInput, string>;
	presetName: string;
	seedOffset: number;
}

export interface CameraShakeControllerOptions {
	preset?: CameraShakePresetInput;
	intensity?: number;
	seed?: number | string;
	positionScale?: number;
	rotationScale?: number;
}

export declare function evaluateShakeOffset(
	presetOrName: CameraShakePresetInput,
	time: number,
	intensity?: number,
	seed?: number | string,
	target?: ShakeOffset | null
): ShakeOffset;

export declare class CameraShakeController {
	presetName: string;
	intensity: number;
	seed: number | string;
	positionScale: number;
	rotationScale: number;
	traumaEvents: CameraShakeTraumaEvent[];

	constructor( options?: CameraShakeControllerOptions );

	setPreset( presetName: CameraShakePresetInput ): this;
	addTraumaEvent(
		triggerTime: number,
		amount?: number,
		decaySeconds?: number,
		preset?: CameraShakePresetInput
	): this;
	clearTraumaEvents(): this;
	evaluate( time: number, target?: ShakeEvaluation | null ): ShakeEvaluation;
	applyToCamera(
		camera: Object3DLike | null | undefined,
		time: number,
		basePosition?: Vector3Like | null,
		baseQuaternion?: QuaternionLike | null,
		target?: ShakeEvaluation | null
	): ShakeEvaluation;
}

// ---------------------------------------------------------------------------
// CameraBlocking (`examples/jsm/cine/CameraBlocking.js`)
// ---------------------------------------------------------------------------

export type BlockingShotType =
	| 'MASTER_WIDE'
	| 'TWO_SHOT'
	| 'OTS_A_TO_B'
	| 'OTS_B_TO_A'
	| 'CU_A'
	| 'CU_B'
	| 'MCU_A'
	| 'MCU_B'
	| 'LOW_HERO_A'
	| 'HIGH_ESTABLISHING';

export type BlockingSubject = 'A' | 'B' | 'BOTH';

export interface BlockingShotTypeSpec {
	readonly name: BlockingShotType;
	readonly label: string;
	readonly subject: BlockingSubject;
	readonly foreground?: 'A' | 'B';
	readonly focalLength: number;
	readonly fStop: number;
	readonly description: string;
}

export declare const BLOCKING_SHOT_TYPES: Readonly<Record<BlockingShotType, BlockingShotTypeSpec>>;

export type BlockingActor =
	| Object3DLike
	| { root: Object3DLike; height?: number }
	| { position: Vector3Like | RGBTuple | { x?: number; y?: number; z?: number }; height?: number };

export interface ComputeBlockingShotOptions {
	focalLength?: number;
	fStop?: number;
	distanceScale?: number;
	heightOffset?: number;
	sideMargin?: number;
}

export interface ApplyBlockingShotOptions extends ComputeBlockingShotOptions {
	applySensor?: boolean;
}

export interface BlockingShotResult {
	shotType: BlockingShotType;
	subject: BlockingSubject;
	position: Vector3Like;
	target: Vector3Like;
	focalLength: number;
	fStop: number;
	focusDistance: number;
	sideDot: number;
	sensorPreset: SensorPresetName;
	lineSide: 1 | - 1;
}

export interface LineOfActionInfo {
	origin: Vector3Like;
	axis: Vector3Like;
	cameraSideNormal: Vector3Like;
	separation: number;
	lineSide: 1 | - 1;
}

export interface CameraBlockingRigOptions {
	lineSide?: number;
	eyeHeightRatio?: number;
	defaultSensor?: SensorPresetName | ( string & {} );
}

export declare class CameraBlockingRig {
	readonly isCameraBlockingRig: true;
	actorA: BlockingActor;
	actorB: BlockingActor;
	lineSide: 1 | - 1;
	eyeHeightRatio: number;
	defaultSensor: SensorPresetName;

	constructor( actorA: BlockingActor, actorB: BlockingActor, options?: CameraBlockingRigOptions );

	getLineOfAction(): LineOfActionInfo;
	computeShot( shotType: BlockingShotType | ( string & {} ), options?: ComputeBlockingShotOptions ): BlockingShotResult;
	applyShotToCamera(
		camera: PerspectiveCameraLike | CineCamera,
		shotType: BlockingShotType | ( string & {} ) | BlockingShotResult,
		options?: ApplyBlockingShotOptions
	): BlockingShotResult;
	getCoverageSet( options?: ComputeBlockingShotOptions ): Record<BlockingShotType, BlockingShotResult>;
}

export interface DialogueManifestQuality {
	temporalSamples: number;
	spatialSamples: number;
	shutterAngle: number;
	bitrate: number;
}

export interface DialogueScriptBeat {
	id?: string;
	speaker?: BlockingSubject | ( string & {} );
	shot?: BlockingShotType | ( string & {} ) | null;
	duration?: number;
	durationFrames?: number;
	line?: string | null;
	look?: LookPresetName | LookPreset | Record<string, unknown> | null;
	set?: string | null;
	stepFps?: number | null;
	quality?: Partial<DialogueManifestQuality> | null;
	cameraOptions?: ComputeBlockingShotOptions;
}

export interface CompileDialogueManifestOptions {
	name?: string;
	width?: number;
	height?: number;
	fps?: number;
	renderer?: 'webgpu' | 'webgl';
	quality?: Partial<DialogueManifestQuality>;
	sets?: Array<string | Record<string, unknown>>;
	set?: string;
	defaultLook?: LookPresetName | LookPreset | Record<string, unknown> | null;
	sensorPreset?: SensorPresetName | ( string & {} );
}

export interface NormalizedDialogueShot {
	id: string;
	durationFrames: number;
	startFrame: number;
	endFrame: number;
	startTime: number;
	endTime: number;
	durationSeconds: number;
	look: string | Record<string, unknown> | null;
	camera: {
		preset: SensorPresetName;
		focalLength: number;
		fStop: number;
		focusDistance: number;
		position: RGBTuple;
		target: RGBTuple;
		blockingShot: BlockingShotType;
		sideDot: number;
		lineSide: 1 | - 1;
	};
	layers: unknown[];
	variants: Record<string, unknown>;
	stepFps: number | null;
	set: string | null;
	quality: DialogueManifestQuality;
	meta: {
		beatIndex: number;
		speaker: BlockingSubject;
		line: string;
		blockingShot: BlockingShotType;
		lineSide: 1 | - 1;
		sideDot: number;
		cameraPosition: RGBTuple;
		cameraTarget: RGBTuple;
	};
}

export interface NormalizedDialogueManifest {
	name: string;
	width: number;
	height: number;
	fps: number;
	renderer: 'webgpu' | 'webgl';
	quality: DialogueManifestQuality;
	sets: Array<string | Record<string, unknown>>;
	shots: NormalizedDialogueShot[];
	durationInFrames: number;
	durationSeconds: number;
}

export declare function compileDialogueManifest(
	scriptBeats: ReadonlyArray<DialogueScriptBeat>,
	blockingRig: CameraBlockingRig,
	options?: CompileDialogueManifestOptions
): NormalizedDialogueManifest;

// ---------------------------------------------------------------------------
// ColorGradingScopes (`examples/jsm/cine/ColorGradingScopes.js`)
// ---------------------------------------------------------------------------

export interface HistogramResult {
	bins: number;
	sampleCount: number;
	r: Float32Array;
	g: Float32Array;
	b: Float32Array;
	luma: Float32Array;
	clippedHighFraction: number;
	crushedLowFraction: number;
	contrastRatio: number;
	dynamicRangeStops: number;
}

export interface WaveformColumnStat {
	min: number;
	median: number;
	max: number;
}

export interface WaveformResult {
	columns: number;
	rows: number;
	grid: Float32Array;
	columnStats: WaveformColumnStat[];
}

export interface RGBParadeResult {
	columns: number;
	rows: number;
	r: WaveformResult;
	g: WaveformResult;
	b: WaveformResult;
}

export interface VectorscopeResult {
	size: number;
	grid: Float32Array;
	meanSaturation: number;
	maxSaturation: number;
	skinToneLineAlignment: number;
	warmChromaCount: number;
	sampleCount: number;
	iLineAngleDeg: number;
}

export interface ColorScopesSummary {
	clippedHighFraction: number;
	crushedLowFraction: number;
	contrastRatio: number;
	dynamicRangeStops: number;
	meanSaturation: number;
	maxSaturation: number;
	skinToneLineAlignment: number;
}

export interface ColorScopesReport {
	width: number;
	height: number;
	isLinear: boolean;
	histogram: HistogramResult;
	waveform: WaveformResult;
	rgbParade: RGBParadeResult;
	vectorscope: VectorscopeResult;
	summary: ColorScopesSummary;
}

export declare function computeHistogram(
	rgba: RGBAPixelBuffer,
	width: number,
	height: number,
	options?: { bins?: number; stride?: number; isLinear?: boolean }
): HistogramResult;

export declare function computeWaveform(
	rgba: RGBAPixelBuffer,
	width: number,
	height: number,
	options?: { columns?: number; rows?: number; stride?: number; isLinear?: boolean }
): WaveformResult;

export declare function computeRGBParade(
	rgba: RGBAPixelBuffer,
	width: number,
	height: number,
	options?: { columns?: number; rows?: number; stride?: number; isLinear?: boolean }
): RGBParadeResult;

export declare function computeVectorscope(
	rgba: RGBAPixelBuffer,
	width: number,
	height: number,
	options?: { size?: number; stride?: number; isLinear?: boolean }
): VectorscopeResult;

export declare function analyzeColorScopes(
	rgba: RGBAPixelBuffer,
	width: number,
	height: number,
	options?: {
		bins?: number;
		waveformColumns?: number;
		waveformRows?: number;
		columns?: number;
		rows?: number;
		paradeColumns?: number;
		paradeRows?: number;
		vectorscopeSize?: number;
		size?: number;
		stride?: number;
		isLinear?: boolean;
	}
): ColorScopesReport;

export declare function generateScopesSVG(
	scopes: Partial<ColorScopesReport>,
	options?: { width?: number; height?: number; title?: string }
): string;

// ---------------------------------------------------------------------------
// LensPresetLibrary (`examples/jsm/cine/LensPresetLibrary.js`)
// ---------------------------------------------------------------------------

export type CinemaLensProfileName =
	| 'ZEISS_MASTER_PRIME_35'
	| 'ZEISS_MASTER_PRIME_50'
	| 'COOKE_S4_50'
	| 'PANAVISION_C_SERIES_40'
	| 'LEICA_SUMMILUX_85'
	| 'ARRI_SIGNATURE_24'
	| 'VINTAGE_HELIOS_58'
	| 'MACRO_100';

export type CinemaLensCategory =
	| 'modern_spherical'
	| 'classic_spherical'
	| 'anamorphic'
	| 'portrait_spherical'
	| 'large_format_wide'
	| 'vintage_character'
	| 'macro';

export interface CinemaLensEffectsConfig {
	distortion: number;
	distortionCubic: number;
	chromaticAberration: number;
	bloomStrength: number;
	bloomThreshold: number;
	bloomRadius: number;
}

export interface CinemaAnamorphicFlareConfig {
	intensity: number;
	stretch: number;
	streakTint: RGBTuple;
	threshold: number;
	ghostIntensity: number;
}

export interface CinemaBokehConfig {
	bokehGain: number;
	bokehThreshold: number;
	maxBlurRadius: number;
	swirl: number;
}

export interface CinemaLensCoatingConfig {
	label: string;
	warmth: number;
	gain: RGBTuple;
	saturation: number;
}

export interface CinemaLensProfile {
	name: CinemaLensProfileName | string;
	label: string;
	manufacturer: string;
	category: CinemaLensCategory | string;
	description: string;
	sensorPreset: SensorPresetName;
	focalLength: number;
	tStop: number;
	fStop: number;
	anamorphicSqueeze: number;
	focusBreathing: number;
	apertureBlades: number;
	apertureRotation: number;
	lensEffects: CinemaLensEffectsConfig;
	anamorphicFlare: CinemaAnamorphicFlareConfig;
	bokeh: CinemaBokehConfig;
	coating: CinemaLensCoatingConfig;
}

export interface PartialCinemaLensProfile {
	name?: string;
	label?: string;
	manufacturer?: string;
	category?: CinemaLensCategory | string;
	description?: string;
	sensorPreset?: SensorPresetName;
	focalLength?: number;
	tStop?: number;
	fStop?: number;
	anamorphicSqueeze?: number;
	focusBreathing?: number;
	apertureBlades?: number;
	apertureRotation?: number;
	lensEffects?: Partial<CinemaLensEffectsConfig>;
	anamorphicFlare?: Partial<CinemaAnamorphicFlareConfig>;
	bokeh?: Partial<CinemaBokehConfig>;
	coating?: Partial<CinemaLensCoatingConfig>;
}

export interface ApplyCinemaLensTargets {
	camera?: CineCamera | PerspectiveCameraLike | null;
	lensEffects?: Partial<
		Record<
			'distortion' | 'distortionCubic' | 'chromaticAberration' | 'bloomStrength' | 'bloomThreshold' | 'bloomRadius',
			ScalarUniformLike
		>
	> | null;
	anamorphicFlare?: Partial<
		Record<'intensity' | 'stretch' | 'threshold' | 'ghostIntensity', ScalarUniformLike> & {
			streakTint: Vec3UniformLike;
		}
	> | null;
	bokehDoF?: ( Partial<
		Record<'focalLength' | 'fStop' | 'bokehGain' | 'bokehThreshold' | 'maxBlurRadius', ScalarUniformLike>
	> & { syncCamera?: ( camera: PerspectiveCameraLike ) => void } ) | null;
	cinePost?: Partial<{ gain: Vec3UniformLike; slope: Vec3UniformLike; saturation: ScalarUniformLike }> | null;
	accumulator?: { apertureBlades?: number; anamorphicSqueeze?: number; apertureRotation?: number } | null;
}

export interface ApplyCinemaLensOverrides extends PartialCinemaLensProfile {
	bokehDoF?: Partial<CinemaBokehConfig>;
	cinePost?: Partial<CinemaLensCoatingConfig>;
	applyCoating?: boolean;
	blendCoating?: boolean;
	coatingMode?: 'replace' | 'multiply';
}

export declare const CINEMA_LENS_PROFILES: Readonly<Record<CinemaLensProfileName, Readonly<CinemaLensProfile>>>;
export declare function listCinemaLenses(): CinemaLensProfileName[];
export declare function getCinemaLensProfile( profileName: CinemaLensProfileName | ( string & {} ) ): CinemaLensProfile;
export declare function applyCinemaLens(
	profileName: CinemaLensProfileName | ( string & {} ) | PartialCinemaLensProfile,
	targets?: ApplyCinemaLensTargets,
	overrides?: ApplyCinemaLensOverrides
): CinemaLensProfile;

// ---------------------------------------------------------------------------
// CinemaSlateGenerator (`examples/jsm/cine/CinemaSlateGenerator.js`)
// ---------------------------------------------------------------------------

export interface SlateLensInputObject {
	lens?: string;
	label?: string;
	focalLength?: number;
	tStop?: number;
	fStop?: number;
}

export interface SlateLookInputObject {
	name?: string;
	label?: string;
}

export interface SlateMetadataOptions {
	manifest?: StoryboardManifestInput | { valid: true; normalized: StoryboardManifestInput } | null;
	shotIndex?: number;
	project?: string;
	scene?: string;
	shot?: string;
	take?: number | string;
	director?: string;
	camera?: string;
	lens?: string | SlateLensInputObject;
	sensor?: string;
	fps?: number;
	width?: number;
	height?: number;
	colorSpace?: string;
	lookPreset?: string | SlateLookInputObject;
	timecode?: string;
	date?: string | Date;
	notes?: string;
	startFrame?: number | null;
	durationFrames?: number | null;
}

export interface SlateMetadata {
	project: string;
	scene: string;
	shot: string;
	take: number | string;
	director: string;
	camera: string;
	lens: string;
	sensor: string;
	fps: number;
	width: number;
	height: number;
	resolution: string;
	colorSpace: string;
	lookPreset: string;
	timecode: string;
	date: string;
	notes: string;
	shotIndex: number | null;
	startFrame: number | null;
	durationFrames: number | null;
}

export declare function formatSlateMetadata( options?: SlateMetadataOptions | SlateMetadata ): SlateMetadata;
export declare function generateSlateSVG( options?: SlateMetadataOptions | SlateMetadata ): string;
export declare function generateSlateHTML( options?: SlateMetadataOptions | SlateMetadata ): string;

// ---------------------------------------------------------------------------
// DebugOverlay (`examples/jsm/cine/DebugOverlay.js`)
// ---------------------------------------------------------------------------

export interface SceneRendererInfoSnapshot {
	calls: number;
	triangles: number;
	geometries: number;
	textures: number;
}

export interface SceneStatsSnapshot {
	nodes: number;
	meshes: number;
	instancedMeshes: number;
	skinnedMeshes: number;
	lights: number;
	shadowLights: number;
	shadowCasters: number;
	shadowReceivers: number;
	cameras: number;
	bones: number;
	geometries: number;
	materials: number;
	textures: number;
	triangles: number;
	vertices: number;
	drawCallEstimate: number;
	rendererInfo: SceneRendererInfoSnapshot | null;
}

export interface StudioDebugInspectorOptions {
	showLights?: boolean;
	showShadowFrustums?: boolean;
	showSkeletons?: boolean;
	showCameraFrustums?: boolean;
	showBounds?: boolean;
	showGrid?: boolean;
	gridSize?: number;
	gridDivisions?: number;
	activeCamera?: CameraLike | null;
	lightHelperSize?: number;
}

export interface StudioDebugLayerVisibility {
	lights?: boolean;
	shadowFrustums?: boolean;
	skeletons?: boolean;
	cameraFrustums?: boolean;
	bounds?: boolean;
	grid?: boolean;
	ik?: boolean;
}

export declare function collectSceneStats(
	scene: Object3DLike | null | undefined,
	renderer?: Record<string, unknown> | null
): SceneStatsSnapshot;

export declare function formatSceneStatsText( stats: SceneStatsSnapshot ): string;

export declare class StudioDebugInspector implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isStudioDebugInspector: true;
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
	targetScene: Object3DLike | null;
	lightHelpersGroup: GroupLike;
	shadowFrustumsGroup: GroupLike;
	skeletonHelpersGroup: GroupLike;
	ikHelpersGroup: GroupLike;
	cameraHelpersGroup: GroupLike;
	boundsHelpersGroup: GroupLike;
	gridHelper: GroupLike;

	constructor( scene?: Object3DLike | null, options?: StudioDebugInspectorOptions );

	rebuild( activeCamera?: CameraLike | null ): this;
	setLayerVisibility( visibility?: StudioDebugLayerVisibility ): this;
	update(): this;
	getStats( renderer?: Record<string, unknown> | null ): SceneStatsSnapshot;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// MultiCamSwitcher (`examples/jsm/cine/MultiCamSwitcher.js`)
// ---------------------------------------------------------------------------

export type CutTransitionType = 'CUT' | 'CROSSFADE' | 'DIP_BLACK' | 'WIPE_LEFT' | 'WHIP_PAN';

export declare const CUT_TRANSITIONS: Readonly<{
	readonly CUT: 'CUT';
	readonly CROSSFADE: 'CROSSFADE';
	readonly DIP_BLACK: 'DIP_BLACK';
	readonly WIPE_LEFT: 'WIPE_LEFT';
	readonly WHIP_PAN: 'WHIP_PAN';
}>;

export interface MultiCamCutDescriptor {
	time: number;
	cameraId: string;
	transition?: CutTransitionType | string;
	transitionDuration?: number;
	label?: string;
	triggerEnergy?: number;
	meta?: Record<string, unknown>;
}

export interface MultiCamEvaluation {
	time: number;
	activeCameraId: string | null;
	activeCamera: CameraLike | null;
	nextCameraId: string | null;
	nextCamera: CameraLike | null;
	inTransition: boolean;
	transitionType: CutTransitionType;
	transitionProgress: number;
	cutIndex: number;
	cutChanged: boolean;
	shotLocalTime: number;
	shotDuration: number;
	label: string;
}

export interface MultiCamSwitcherOptions {
	fps?: number;
	defaultTransition?: CutTransitionType | string;
	defaultTransitionDuration?: number;
}

export interface AutoCutToAudioOptions {
	startTime?: number;
	endTime?: number;
	stepSeconds?: number;
	onsetThreshold?: number;
	minHoldSeconds?: number;
	maxHoldSeconds?: number;
	selectionMode?: 'ROUND_ROBIN' | 'ENERGY_WEIGHTED' | 'SEEDED_NO_REPEAT';
	transition?: CutTransitionType | string;
	transitionDuration?: number;
	seed?: number;
}

export declare class MultiCamSwitcher {
	readonly isMultiCamSwitcher: true;
	fps: number;
	defaultTransition: CutTransitionType;
	defaultTransitionDuration: number;

	constructor( options?: MultiCamSwitcherOptions );

	static fromJSON(
		data: Record<string, unknown>,
		cameraRegistry?: Record<string, CameraLike> | Map<string, CameraLike> | null
	): MultiCamSwitcher;

	static getTransitionNodeConfig(
		transitionType: CutTransitionType | string,
		progress?: number
	): Record<string, unknown>;

	addCamera( id: string, camera: CameraLike, meta?: Record<string, unknown> ): this;
	removeCamera( id: string ): boolean;
	getCamera( id: string ): CameraLike | null;
	getCameraMeta( id: string ): Record<string, unknown> | null;
	listCameras(): string[];
	addCut(
		timeSeconds: number,
		cameraId: string,
		options?: Omit<MultiCamCutDescriptor, 'time' | 'cameraId'>
	): this;
	setCuts( cutsArray: readonly MultiCamCutDescriptor[] ): this;
	getCuts(): MultiCamCutDescriptor[];
	clearCuts(): this;
	evaluate( timeSeconds: number, target?: Partial<MultiCamEvaluation> | null ): MultiCamEvaluation;
	didCutBetween( prevTimeSeconds: number, nextTimeSeconds: number ): boolean;
	toShotManifest( totalDurationSeconds: number, options?: Record<string, unknown> ): Record<string, unknown>;
	toJSON(): Record<string, unknown>;
}

export declare function autoCutToAudio(
	audioDriver: { duration?: number; evaluate( t: number ): { onset?: number; bass?: number; rms?: number } },
	cameraIds: readonly string[],
	options?: AutoCutToAudioOptions
): MultiCamCutDescriptor[];

// ---------------------------------------------------------------------------
// TimelineWidget (`examples/jsm/cine/TimelineWidget.js`)
// ---------------------------------------------------------------------------

export interface TimelineShotSegment {
	id: string;
	startFrame: number;
	endFrame: number;
	label?: string;
	color?: string;
}

export interface TimelineActiveShot {
	shot: TimelineShotSegment;
	shotIndex: number;
	localFrame: number;
	shotProgress: number;
}

export interface TimelineStateSnapshot {
	currentFrame: number;
	totalFrames: number;
	fps: number;
	timeSeconds: number;
	timecode: string;
	playing: boolean;
	playbackRate: number;
	loop: boolean;
	activeShot: TimelineActiveShot | null;
}

export interface TimelineControllerOptions {
	totalFrames?: number;
	fps?: number;
	loop?: boolean;
	shots?: readonly TimelineShotSegment[];
	initialFrame?: number;
	onSeek?: ( frame: number, timeSeconds: number, activeShot: TimelineActiveShot | null ) => void;
	onPlayStateChange?: ( playing: boolean, playbackRate: number ) => void;
}

export interface StudioTimelineOptions extends TimelineControllerOptions {
	container?: unknown;
	autoHideHeadless?: boolean;
	attachKeyboard?: boolean;
	title?: string;
}

export interface StudioTimelineHandle {
	controller: TimelineController;
	element: unknown;
	mounted: boolean;
	setVisible( visible: boolean ): void;
	updateShots( shots: readonly TimelineShotSegment[] ): void;
	destroy(): void;
}

export declare function formatSMPTE( frameIndex: number, fps?: number ): string;

export declare class TimelineController {
	readonly isTimelineController: true;
	currentFrame: number;
	totalFrames: number;
	fps: number;
	loop: boolean;
	playing: boolean;
	playbackRate: number;

	constructor( options?: TimelineControllerOptions );

	seek( frameIndex: number ): number;
	seekTime( timeSeconds: number ): number;
	step( deltaFrames: number ): number;
	nextShot(): number;
	prevShot(): number;
	jumpToShot( shotIdOrIndex: string | number ): number;
	play( rate?: number ): this;
	pause(): this;
	togglePlay(): boolean;
	shuttleReverse(): number;
	shuttleStop(): this;
	shuttleForward(): number;
	advance( deltaSeconds: number ): number;
	setLoop( loop: boolean ): this;
	setShots( shots: readonly TimelineShotSegment[] ): this;
	setTotalFrames( totalFrames: number ): this;
	subscribe( listener: ( state: TimelineStateSnapshot ) => void ): () => void;
	getActiveShot( frameIndex?: number ): TimelineActiveShot | null;
	getState(): TimelineStateSnapshot;
	handleKey( key: string, options?: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } ): boolean;
}

export declare function createStudioTimeline( options?: StudioTimelineOptions ): StudioTimelineHandle;

// ---------------------------------------------------------------------------
// LightingMetrics (`examples/jsm/cine/LightingMetrics.js`)
// ---------------------------------------------------------------------------

export type LightingTargetName =
	| 'STUDIO_PORTRAIT'
	| 'CINEMA_DRAMATIC'
	| 'COMMERCIAL_SOFT'
	| 'NOIR_HIGH_CONTRAST';

export interface LightingTargetProfile {
	readonly id: LightingTargetName;
	readonly keyToFillMin: number;
	readonly keyToFillIdeal: number;
	readonly keyToFillMax: number;
	readonly subjectSepMinStops: number;
	readonly subjectSepIdealStops: number;
	readonly shadowFloorMin: number;
	readonly shadowFloorMax: number;
	readonly maxClippedPercent: number;
	readonly maxCrushedPercent: number;
	readonly minMidtoneContrastStops: number;
}

export declare const LIGHTING_TARGETS: Readonly<Record<LightingTargetName, LightingTargetProfile>>;

export interface EvaluateLightingQualityOptions {
	target?: LightingTargetName | Partial<LightingTargetProfile> | string;
	isLinear?: boolean;
	subjectMask?: Uint8Array | ArrayLike<number> | null;
	normalRGBA?: Uint8Array | Uint8ClampedArray | Float32Array | ArrayLike<number> | null;
	keyDirection?: readonly [ number, number, number ] | Vector3Like | null;
	stride?: number;
}

export interface LightingDiagnostic {
	code: string;
	severity: 'error' | 'warn' | 'info';
	message: string;
}

export interface LightingSuggestedAdjustments {
	keyMultiplier: number;
	fillMultiplier: number;
	hdriMultiplier: number;
	exposureEV: number;
	flareThresholdDelta: number;
}

export interface LightingQualityReport {
	target: string;
	keyToFillRatio: number;
	keyToFillStops: number;
	subjectSeparationStops: number;
	absSubjectSeparationStops: number;
	shadowFloorLuma: number;
	highlightP99Luma: number;
	clippedPercent: number;
	crushedPercent: number;
	midtoneContrastStops: number;
	warmCoolContrast: number;
	score: number;
	grade: 'A+' | 'A' | 'B' | 'C' | 'D' | 'F';
	passed: boolean;
	diagnostics: LightingDiagnostic[];
	suggestedAdjustments: LightingSuggestedAdjustments;
}

export interface AuditSceneAlbedosOptions {
	maxLinearAlbedo?: number;
	minLinearAlbedo?: number;
	metalnessThreshold?: number;
}

export interface AlbedoAuditItem {
	name: string;
	meshName: string;
	linearLuma: number;
	hex: string;
}

export interface AlbedoAuditReport {
	passed: boolean;
	checkedCount: number;
	meanLinearAlbedo: number;
	chalkyMaterials: AlbedoAuditItem[];
	overlyDarkMaterials: AlbedoAuditItem[];
	issues: LightingDiagnostic[];
}

export declare function evaluateLightingQuality(
	rgba: Uint8Array | Uint8ClampedArray | Float32Array | ArrayLike<number>,
	width: number,
	height: number,
	options?: EvaluateLightingQualityOptions
): LightingQualityReport;

export declare function auditSceneAlbedos(
	root: Object3DLike,
	options?: AuditSceneAlbedosOptions
): AlbedoAuditReport;

// ---------------------------------------------------------------------------
// IrradianceProbeVolume (`examples/jsm/cine/IrradianceProbeVolume.js`)
// ---------------------------------------------------------------------------

export declare const PROBES_SH_STRIDE: 28;

export interface IrradianceProbeVolumeOptions {
	bounds?: Box3Like | { min: Vector3Like | RGBTuple; max: Vector3Like | RGBTuple };
	resolution?: readonly [ number, number, number ] | number[];
	intensity?: number;
	normalBias?: number;
	borderFade?: number;
	textureType?: number;
}

export interface ProbeBakeOptions {
	raysPerProbe?: number;
	bounces?: number;
	skyTopColor?: number | string | ColorLike | RGBTuple | null;
	skyBottomColor?: number | string | ColorLike | RGBTuple | null;
	maxTriangles?: number;
	autoFitBounds?: boolean;
	boundsPadding?: number;
	useWasm?: boolean;
	dilateInvalidProbes?: boolean;
}

export interface ProbeBakeStats {
	backend: 'wasm' | 'js';
	probeCount: number;
	triangleCount: number;
	dirLightCount: number;
	pointLightCount: number;
	raysPerProbe: number;
	bounces: number;
	elapsedMs: number;
	validProbes: number;
	occludedProbes: number;
}

export interface ExtractedSceneProbeData {
	triPositions: Float32Array;
	triColors: Float32Array;
	triEmissives: Float32Array;
	triCount: number;
	dirLights: Float32Array;
	dirCount: number;
	pointLights: Float32Array;
	pointCount: number;
	skyTop: Float32Array;
	skyBottom: Float32Array;
}

export type ProbesWasmBridge =
	| ( ( params: Record<string, unknown> ) => Float32Array | null )
	| { bakeIrradianceProbesSH: ( params: Record<string, unknown> ) => Float32Array | null };

export declare function setProbesWasmBridge( bridge: ProbesWasmBridge | null ): void;
export declare function getProbesWasmBridge(): ProbesWasmBridge | null;
export declare function extractSceneForProbeBake( scene: Object3DLike, options?: ProbeBakeOptions ): ExtractedSceneProbeData;
export declare function bakeIrradianceProbesJS( params: Record<string, unknown> ): Float32Array;

export declare class IrradianceProbeVolume {
	readonly isIrradianceProbeVolume: true;
	bounds: Box3Like;
	resolution: [ number, number, number ];
	intensity: number;
	normalBias: number;
	borderFade: number;
	textureType: number;
	shData: Float32Array;
	texR: Data3DTextureLike;
	texG: Data3DTextureLike;
	texB: Data3DTextureLike;
	lastBakeStats: ProbeBakeStats | null;

	constructor( options?: IrradianceProbeVolumeOptions );

	setBoundsFromScene( scene: Object3DLike, padding?: number ): this;
	uploadTextures( dilateInvalidProbes?: boolean ): void;
	bakeFromScene( scene: Object3DLike, options?: ProbeBakeOptions ): ProbeBakeStats;
	sampleCPU<T extends ColorLike | Vector3Like = ColorLike>(
		worldPos: Vector3Like,
		worldNormal: Vector3Like,
		targetColor?: T,
		options?: { order?: 1 | 2; useNormalBias?: boolean; applyBorderFade?: boolean }
	): T;
	sampleProbeAt( ix: number, iy: number, iz: number, worldNormal: Vector3Like, targetColor?: ColorLike ): ColorLike;
	createDebugHelper( options?: { radius?: number } ): Object3DLike & { updateFromVolume(): void; dispose(): void };
	dispose(): void;
}

// ---------------------------------------------------------------------------
// GoboLightProjector (`examples/jsm/lights/GoboLightProjector.js`)
// ---------------------------------------------------------------------------

export type GoboPresetName =
	| 'VENETIAN_BLINDS'
	| 'DAPPLED_FOLIAGE'
	| 'WINDOW_MULLIONS'
	| 'CATHEDRAL_ARCH'
	| 'SOFTBOX_GRID'
	| 'CONCRETE_SLATS';

export interface GoboPresetConfig {
	readonly name: GoboPresetName;
	readonly label: string;
	readonly softnessPx: number;
	readonly rotationDeg: number;
	readonly vignette: number;
	readonly [ key: string ]: unknown;
}

export declare const GOBO_PRESETS: Readonly<Record<GoboPresetName, GoboPresetConfig>>;

export interface CreateGoboTextureOptions {
	size?: number;
	softnessPx?: number;
	rotationDeg?: number;
	vignette?: number;
	slatCount?: number;
	dutyCycle?: number;
	leafCount?: number;
	cols?: number;
	rows?: number;
	barWidth?: number;
	cells?: number;
	seed?: number;
	invert?: boolean;
}

export interface GoboTextureHandle {
	texture: TextureLike & { image: { data: Uint8Array; width: number; height: number } };
	data: Uint8Array;
	size: number;
	preset: GoboPresetName;
	dispose(): void;
}

export declare function createGoboTexture(
	presetName?: GoboPresetName | string,
	options?: CreateGoboTextureOptions
): GoboTextureHandle;

export interface GoboLightProjectorOptions extends CreateGoboTextureOptions {
	preset?: GoboPresetName | string;
	color?: ColorRepresentation;
	intensity?: number;
	distance?: number;
	angle?: number;
	penumbra?: number;
	decay?: number;
	textureSize?: number;
	position?: Vector3Like | readonly [ number, number, number ];
	target?: Vector3Like | readonly [ number, number, number ];
	castShadow?: boolean;
	shadowMapSize?: number;
}

export declare class GoboLightProjector implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isGoboLightProjector: true;
	name: string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	preset: GoboPresetName;
	light: SpotLightLike;

	constructor( options?: GoboLightProjectorOptions );

	setPreset( presetName: GoboPresetName | string, options?: CreateGoboTextureOptions ): this;
	setSoftness( softnessPx: number ): this;
	aimAt( target: Vector3Like | Object3DLike | readonly [ number, number, number ] ): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// AutoLightingTuner (`examples/jsm/cine/AutoLightingTuner.js`)
// ---------------------------------------------------------------------------

export interface LightingAdjustmentResult {
	exposureGain: number;
	keyGain: number;
	fillGain: number;
	rimGain: number;
	envGain: number;
	converged: boolean;
	score: number;
	grade: string;
	actions: string[];
}

export interface AutoTuneSceneLightingOptions {
	captureFrame: ( iteration: number ) => Promise<{
		rgba: RGBAPixelBuffer;
		width: number;
		height: number;
		subjectMask?: Uint8Array | null;
		normalRGBA?: RGBAPixelBuffer | null;
	}> | {
		rgba: RGBAPixelBuffer;
		width: number;
		height: number;
		subjectMask?: Uint8Array | null;
		normalRGBA?: RGBAPixelBuffer | null;
	};
	lights?: Object3DLike | Record<string, unknown> | null;
	renderer?: RendererExposureTarget | Record<string, unknown> | null;
	target?: LightingTargetName | Record<string, unknown>;
	maxIterations?: number;
	targetScore?: number;
	damping?: number;
	subjectMask?: Uint8Array | null;
	normalRGBA?: RGBAPixelBuffer | null;
	keyDirection?: readonly [ number, number, number ];
}

export interface AutoTuneSceneLightingResult {
	converged: boolean;
	iterations: number;
	initialScore: number;
	finalScore: number;
	finalGrade: string;
	finalReport: LightingQualityReport | null;
	history: Array<Record<string, unknown>>;
}

export declare function computeLightingAdjustments(
	report: LightingQualityReport | Record<string, unknown>,
	targetProfile?: LightingTargetName | Record<string, unknown>,
	options?: { damping?: number; targetScore?: number }
): LightingAdjustmentResult;

export declare function applyLightingAdjustments(
	lightsOrRig: Object3DLike | Record<string, unknown> | null,
	adjustments: LightingAdjustmentResult,
	renderer?: RendererExposureTarget | Record<string, unknown> | null
): LightingAdjustmentResult;

export declare function autoTuneSceneLighting(
	options: AutoTuneSceneLightingOptions
): Promise<AutoTuneSceneLightingResult>;

// ---------------------------------------------------------------------------
// WebGPUPathTracer (`examples/jsm/cine/WebGPUPathTracer.js`)
// ---------------------------------------------------------------------------

export type PathTracerEnvName =
	| 'GALLERY_STUDIO'
	| 'GOLDEN_DAYLIGHT'
	| 'DARK_DRAMATIC'
	| 'OVERCAST_SOFT'
	| 'NIGHT_ARCHITECTURAL';

export type PathTracerMaterialId = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type AgXPathTracerLookName =
	| 'BASE'
	| 'MEDIUM_HIGH_CONTRAST'
	| 'PUNCHY'
	| 'HIGH_CONTRAST'
	| 'LOW_CONTRAST'
	| 'GOLDEN'
	| 'GREYSCALE';

export declare const PATH_TRACER_ENVS: Readonly<Record<PathTracerEnvName, { readonly id: number; readonly name: PathTracerEnvName; readonly [ key: string ]: unknown }>>;
export declare const PATH_TRACER_MATERIALS: Readonly<{
	STANDARD: 0;
	TRAVERTINE_ASHLAR: 1;
	BOARD_CONCRETE: 2;
	BRUSHED_METAL: 3;
	DARK_WALNUT: 4;
	HAMMERED_BRONZE: 5;
	CARBON_TWILL: 6;
	CHECKER_MARBLE: 7;
}>;
export declare const AGX_PATH_TRACER_LOOKS: Readonly<Record<AgXPathTracerLookName, { readonly name: AgXPathTracerLookName; readonly slope: readonly [ number, number, number ]; readonly offset: readonly [ number, number, number ]; readonly power: readonly [ number, number, number ]; readonly saturation: number }>>;

export interface PathTracerBVHResult {
	nodes: Float32Array;
	nodesU32: Uint32Array;
	triOrder: Uint32Array;
	nodeCount: number;
	triCount: number;
	backend: 'wasm' | 'js' | string;
	reordered?: boolean;
}

export interface PathTracerRayHit {
	hit: boolean;
	t: number;
	u: number;
	v: number;
	triIndex: number;
	bvhTriIndex: number;
}

export type PathTracerWasmBridge =
	| ( ( triVerts: Float32Array, triCount: number, maxLeafTris: number ) => { nodes: Float32Array; triOrder: Uint32Array; nodeCount: number } | null )
	| { buildBVHSah?: ( triVerts: Float32Array, triCount: number, maxLeafTris: number ) => { nodes: Float32Array; triOrder: Uint32Array; nodeCount: number } | null; build_bvh_sah?: ( ...args: unknown[] ) => unknown };

export declare function setPathTracerWasmBridge( bridge: PathTracerWasmBridge | null | undefined ): void;
export declare function getPathTracerWasmBridge(): PathTracerWasmBridge | null;
export declare function buildBVH_SAH( triVerts: Float32Array | ArrayLike<number>, triCount?: number, maxLeafTris?: number ): PathTracerBVHResult;
export declare function buildEnvMapImportanceData( envTexture: unknown, options?: { maxWidth?: number; maxHeight?: number; cdfWidth?: number; cdfHeight?: number } ): {
	width: number;
	height: number;
	halfFloatRGBA: Uint16Array;
	cdfWidth: number;
	cdfHeight: number;
	cdfTable: Float32Array;
	totalWeight: number;
};
export declare function intersectBVHRay( bvh: PathTracerBVHResult, triVerts: Float32Array, rayOrigin: Vector3Like | readonly [ number, number, number ], rayDir: Vector3Like | readonly [ number, number, number ], tMin?: number, tMax?: number ): PathTracerRayHit | null;
export declare function extractSceneForPathTracing( scene: Object3DLike, options?: { maxLeafTris?: number; emissiveLightThreshold?: number; textureSize?: number; previous?: Record<string, unknown> | null } ): Record<string, unknown>;
export declare function traceReferenceCPU( extractedScene: Record<string, unknown>, camera: CameraLike, options?: { width?: number; height?: number; samples?: number; maxBounces?: number; environment?: PathTracerEnvName | string } ): { rgba: Uint8Array; width: number; height: number; samples: number };
export declare function generatePathTracerWGSL( options?: Record<string, unknown> ): string;
export declare function generateDenoiserWGSL( options?: Record<string, unknown> ): string;
export declare function generateDisplayWGSL( options?: Record<string, unknown> ): string;

export interface WebGPUPathTracerOptions {
	width?: number;
	height?: number;
	maxBounces?: number;
	samplesPerDispatch?: number;
	indirectClamp?: number;
	denoise?: boolean;
	denoisePasses?: number;
	demodulateAlbedo?: boolean;
	textureSize?: number;
	useSceneEnvironment?: boolean;
	envMap?: unknown;
	envRotation?: number;
	envIntensity?: number;
	envBgIntensity?: number;
	agxLook?: AgXPathTracerLookName | string;
	exposure?: number;
	vignette?: number;
	aperture?: number;
	focusDistance?: number;
	environment?: PathTracerEnvName | string | number;
	sunDirection?: Vector3Like | readonly [ number, number, number ];
	sunIntensity?: number;
	sunAngularRadius?: number;
	sunColor?: ColorRepresentation | readonly [ number, number, number ];
}

export declare class WebGPUPathTracer {
	readonly isWebGPUPathTracer: true;
	width: number;
	height: number;
	sampleCount: number;
	maxBounces: number;
	denoise: boolean;
	denoisePasses: number;
	demodulateAlbedo: boolean;
	textureSize: number;
	envRotation: number;
	envBgIntensity: number;

	constructor( renderer: unknown, scene: Object3DLike, camera: CameraLike, options?: WebGPUPathTracerOptions );

	syncScene( scene?: Object3DLike ): Record<string, unknown>;
	resetAccumulation(): this;
	setSize( width: number, height: number ): this;
	setEnvironment( env: PathTracerEnvName | string | number, applyDefaults?: boolean ): this;
	setEnvironmentMap( envTexture: unknown, options?: { rotation?: number; intensity?: number; bgIntensity?: number; maxWidth?: number; maxHeight?: number } ): Record<string, unknown> | null;
	dispatchBatch( samples?: number ): Promise<number>;
	runDenoiser( passes?: number ): Promise<void>;
	present(): void;
	/** `shutter` gives motion blur: it puts the scene and the camera where they are at the time `t` (0 to 1) of the exposure, and returns `false` when only the camera has moved. It is called `shutterSteps` times (default 32), at most once per sample. */
	renderSamples( totalSamples?: number, options?: { present?: boolean; reset?: boolean; shutter?: ( t: number ) => boolean | void; shutterSteps?: number; onProgress?: ( progress: { completed: number; total: number } ) => void } ): Promise<Record<string, unknown>>;
	renderToCanvas( totalSamples?: number, options?: { denoise?: boolean } ): Promise<number>;
	renderToRGBA( totalSamples?: number, options?: { denoise?: boolean } ): Promise<Uint8ClampedArray>;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// ModernLightingRig (`examples/jsm/lights/ModernLightingRig.js`)
// ---------------------------------------------------------------------------

export type ModernLightingPresetName =
	| 'ARCHITECTURAL_DAYLIGHT'
	| 'GALLERY_EDITORIAL'
	| 'DRAMATIC_FORGE'
	| 'PRODUCT_MACRO_OCTANE'
	| 'CINEMA_NOIR_GOBO';

export declare const MODERN_LIGHTING_PRESETS: Readonly<Record<ModernLightingPresetName, Readonly<Record<string, unknown>>>>;
export declare function kelvinToColor( kelvin?: number, target?: ColorLike ): ColorLike;

export interface ModernLightingRigOptions {
	preset?: ModernLightingPresetName | string;
	target?: Vector3Like | readonly [ number, number, number ];
	subjectRadius?: number;
	shadowMapSize?: number;
	contrastRatio?: number;
	enableNegativeFill?: boolean;
	enableRimSpot?: boolean;
	goboPreset?: string | null;
	name?: string;
}

export declare class ModernLightingRig implements GroupLike {
	readonly isModernLightingRig: true;
	readonly isObject3D: true;
	readonly isGroup: true;
	type: string;
	name: string;
	visible: boolean;
	position: Vector3ObjectLike;
	rotation?: EulerObjectLike;
	quaternion?: QuaternionLike;
	scale: Vector3ObjectLike;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	parent: Object3DLike | null;
	matrixWorld: Matrix4Like;
	preset: ModernLightingPresetName;
	target: Vector3Like;
	subjectRadius: number;
	recommendedEnvIntensity: number;
	contrastRatio: number;
	keyRig: AreaLightShadowRig;
	keyLight: LightLike;
	fillLight: LightLike;
	rimStrip: LightLike;
	rimSpot: LightLike;
	negativeFillFlag: LightBlocker;
	goboProjector: GoboLightProjector | null;

	constructor( options?: ModernLightingRigOptions );

	add( ...objects: Object3DLike[] ): this;
	remove( ...objects: Object3DLike[] ): this;
	traverse( callback: ( object: Object3DLike ) => void ): void;
	updateMatrixWorld( force?: boolean ): void;
	setPreset( presetName: ModernLightingPresetName | string ): this;
	applyToScene( scene: SceneLike, options?: { envIntensityScale?: number; overrideEnvIntensity?: boolean } ): this;
	applySubSampleJitter( sampleIndex: number, totalSamples?: number ): Vector3Like;
	resetSubSample(): Vector3Like;
	dispose(): void;
}

export declare function createModernLightingRig(
	presetOrOptions?: ModernLightingPresetName | string | ModernLightingRigOptions,
	options?: ModernLightingRigOptions
): ModernLightingRig;
