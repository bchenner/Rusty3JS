/**
 * TypeScript declarations for `rusty3js/scene` (`examples/jsm/scene/Scene.js`).
 */

import type { StudioLightRig } from './cine.js';
import type { CurvatureAttributeOptions } from './stylized.js';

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

export type EulerOrder = 'XYZ' | 'YZX' | 'ZXY' | 'XZY' | 'YXZ' | 'ZYX';

export interface EulerLike {
	x: number;
	y: number;
	z: number;
	order?: EulerOrder | string;
}

export interface EulerObjectLike extends EulerLike {
	set( x: number, y: number, z: number, order?: EulerOrder | string ): this;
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

export interface Box2Like {
	min: Vector2Like;
	max: Vector2Like;
}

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
	name?: string;
	dispose?(): void;
}

export interface TextureLike {
	isTexture?: boolean;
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

export interface CameraLike extends Object3DLike {
	isCamera?: boolean;
}

// ---------------------------------------------------------------------------
// SceneLayer & SceneLayerStack (`examples/jsm/scene/SceneLayer.js`)
// ---------------------------------------------------------------------------

export type SceneVec3Input = Vector3Like | [ number, number, number ] | { x?: number; y?: number; z?: number } | number;
export type SceneRotationInput =
	| EulerLike
	| [ number, number, number ]
	| [ number, number, number, EulerOrder ]
	| { x?: number; y?: number; z?: number; order?: EulerOrder };
export type SceneQuaternionInput =
	| QuaternionLike
	| [ number, number, number, number? ]
	| { x?: number; y?: number; z?: number; w?: number };
export type SceneColorInput = ColorLike | [ number, number, number ] | number | string;
export type NormalizedRotation = [ number, number, number ] | [ number, number, number, EulerOrder ];
export type NormalizedColor = [ number, number, number ] | number | string;

export interface SceneMaterialOpinionInput {
	color?: SceneColorInput;
	roughness?: number;
	metalness?: number;
	emissive?: SceneColorInput;
	emissiveIntensity?: number;
	opacity?: number;
	transparent?: boolean;
}

export interface NormalizedMaterialOpinion {
	color?: NormalizedColor;
	roughness?: number;
	metalness?: number;
	emissive?: NormalizedColor;
	emissiveIntensity?: number;
	opacity?: number;
	transparent?: boolean;
}

export interface SceneLightOpinionInput {
	color?: SceneColorInput;
	intensity?: number;
	distance?: number;
	angle?: number;
	penumbra?: number;
	decay?: number;
	groundColor?: SceneColorInput;
}

export interface NormalizedLightOpinion {
	color?: NormalizedColor;
	intensity?: number;
	distance?: number;
	angle?: number;
	penumbra?: number;
	decay?: number;
	groundColor?: NormalizedColor;
}

export interface SceneOpinionInput {
	position?: SceneVec3Input;
	rotation?: SceneRotationInput;
	quaternion?: SceneQuaternionInput;
	scale?: SceneVec3Input;
	visible?: boolean;
	castShadow?: boolean;
	receiveShadow?: boolean;
	removed?: boolean;
	material?: SceneMaterialOpinionInput;
	light?: SceneLightOpinionInput;
	userData?: Record<string, unknown>;
}

export interface NormalizedSceneOpinion {
	position?: [ number, number, number ];
	rotation?: NormalizedRotation;
	quaternion?: [ number, number, number, number ];
	scale?: [ number, number, number ];
	visible?: boolean;
	castShadow?: boolean;
	receiveShadow?: boolean;
	removed?: boolean;
	material?: NormalizedMaterialOpinion;
	light?: NormalizedLightOpinion;
	userData?: Record<string, unknown>;
}

export interface SceneAdditionInput extends SceneOpinionInput {
	id?: string;
	name?: string;
	asset?: string;
	type?: string;
	parent?: string;
	object?: Object3DLike;
	[ key: string ]: unknown;
}

export interface NormalizedSceneAddition extends NormalizedSceneOpinion {
	id?: string;
	name?: string;
	asset?: string;
	type?: string;
	parent?: string;
	object?: Object3DLike;
	[ key: string ]: unknown;
}

export type SerializedSceneAddition = Omit<NormalizedSceneAddition, 'object'>;

export interface SceneVariantPayloadInput {
	overrides?: Record<string, SceneOpinionInput>;
	additions?: SceneAdditionInput[];
}

export interface SceneVariantPayload {
	overrides: Record<string, NormalizedSceneOpinion>;
	additions: NormalizedSceneAddition[];
}

export interface SerializedSceneVariantPayload {
	overrides: Record<string, NormalizedSceneOpinion>;
	additions: SerializedSceneAddition[];
}

export interface SceneLayerOptions {
	active?: boolean;
	overrides?: Record<string, SceneOpinionInput>;
	additions?: SceneAdditionInput[];
	variants?: Record<string, Record<string, SceneVariantPayloadInput>>;
	selectedVariants?: Record<string, string | null | undefined>;
}

export interface SerializedSceneLayer {
	name: string;
	active: boolean;
	overrides: Record<string, NormalizedSceneOpinion>;
	additions: SerializedSceneAddition[];
	variants: Record<string, Record<string, SerializedSceneVariantPayload>>;
	selectedVariants: Record<string, string>;
}

export type SceneLayerJSONInput = SerializedSceneLayer | ( SceneLayerOptions & { name?: string } );

export type SceneAssetResolverFn = (
	addition: NormalizedSceneAddition,
	scene: Object3DLike
) => Object3DLike | null | undefined;
export type SceneAssetResolverEntry = Object3DLike | SceneAssetResolverFn;
export type SceneAssetResolver =
	| SceneAssetResolverFn
	| Map<string | undefined, SceneAssetResolverEntry>
	| Record<string, SceneAssetResolverEntry>;

export interface MaterialPropsSnapshot {
	color?: [ number, number, number ];
	roughness?: number;
	metalness?: number;
	emissive?: [ number, number, number ];
	emissiveIntensity?: number;
	opacity?: number;
	transparent?: boolean;
}

export interface LightPropsSnapshot {
	color: [ number, number, number ] | null;
	intensity: number;
	distance?: number;
	angle?: number;
	penumbra?: number;
	decay?: number;
	groundColor?: [ number, number, number ];
}

export interface SceneBaselineEntry {
	object: Object3DLike;
	parent: Object3DLike | null;
	childIndex: number;
	position: [ number, number, number ];
	rotation: [ number, number, number, EulerOrder ];
	scale: [ number, number, number ];
	visible: boolean;
	castShadow: boolean;
	receiveShadow: boolean;
	userData: Record<string, unknown>;
	material: MaterialLike | MaterialLike[] | null;
	materialProps: MaterialPropsSnapshot | Array<MaterialPropsSnapshot | null> | null;
	light: LightPropsSnapshot | null;
}

export interface ComposedSceneState {
	overrides: Record<string, NormalizedSceneOpinion>;
	additions: NormalizedSceneAddition[];
	activeLayers: string[];
	selectedVariants: Record<string, string>;
}

export interface ApplySceneLayerResult {
	appliedOverrides: number;
	appliedAdditions: number;
	removedObjects: string[];
	missingTargets: string[];
}

export interface SerializedSceneLayerStack {
	layers: SerializedSceneLayer[];
	selectedVariants: Record<string, string>;
}

export declare class SceneLayer {
	name: string;
	active: boolean;
	overrides: Record<string, NormalizedSceneOpinion>;
	additions: NormalizedSceneAddition[];
	variants: Record<string, Record<string, SceneVariantPayload>>;
	selectedVariants: Record<string, string>;

	constructor( name?: string, options?: SceneLayerOptions );

	static fromJSON( json: SceneLayerJSONInput | string ): SceneLayer;

	setOverride( target: string, opinion: SceneOpinionInput ): this;
	getOverride( target: string ): NormalizedSceneOpinion | null;
	removeOverride( target: string ): boolean;
	addObject( addition: SceneAdditionInput ): this;
	removeAddition( nameOrId: string ): boolean;
	defineVariant( variantSet: string, variantName: string, payload: SceneVariantPayloadInput | SceneLayer ): this;
	selectVariant( variantSet: string, variantName?: string | null ): this;
	clone(): SceneLayer;
	toJSON(): SerializedSceneLayer;
}

export declare class SceneLayerStack {
	layers: SceneLayer[];
	selectedVariants: Record<string, string>;

	constructor( layers?: Array<SceneLayer | SceneLayerJSONInput> );

	static fromJSON(
		json: { layers?: SceneLayerJSONInput[]; selectedVariants?: Record<string, string> } | string
	): SceneLayerStack;

	addLayer( layer: SceneLayer | SceneLayerJSONInput, index?: number ): SceneLayer;
	removeLayer( nameOrLayer: string | SceneLayer ): SceneLayer | null;
	getLayer( name: string ): SceneLayer | null;
	setLayerActive( name: string, active: boolean ): boolean;
	setVariant( variantSet: string, variantName?: string | null, layerName?: string ): this;
	compose(): ComposedSceneState;
	captureBaseline( scene: Object3DLike ): Map<string, SceneBaselineEntry>;
	applyTo( scene: Object3DLike, assetResolver?: SceneAssetResolver ): ApplySceneLayerResult;
	revert( scene: Object3DLike ): boolean;
	toJSON(): SerializedSceneLayerStack;
}

// ---------------------------------------------------------------------------
// FastEdges (`examples/jsm/utils/FastEdges.js`)
// ---------------------------------------------------------------------------

/** The same as `new EdgesGeometry( geometry, thresholdAngle )`, about 20 times faster. */
export declare function createEdgesGeometry( geometry: BufferGeometryLike, thresholdAngle?: number ): BufferGeometryLike;
/** The same as `new WireframeGeometry( geometry )`, about 20 times faster. */
export declare function createWireframeGeometry( geometry: BufferGeometryLike ): BufferGeometryLike;

// ---------------------------------------------------------------------------
// TreeRaycaster (`examples/jsm/utils/TreeRaycaster.js`)
// ---------------------------------------------------------------------------

/** A hit, as from the `Raycaster` of three.js. */
export interface RayHitLike {
	distance: number;
	point: Vector3ObjectLike;
	object: Object3DLike;
	faceIndex?: number | null;
	face?: { a: number; b: number; c: number; normal: Vector3ObjectLike; materialIndex: number } | null;
	uv?: Vector2Like;
	normal?: Vector3ObjectLike;
	instanceId?: number;
}

/** A `Raycaster` for many rays against the same meshes: the same hits, found with a tree per geometry. */
export declare class TreeRaycaster {
	near: number;
	far: number;

	constructor( origin?: Vector3Like, direction?: Vector3Like, near?: number, far?: number );

	set( origin: Vector3Like, direction: Vector3Like ): void;
	setFromCamera( coords: Vector2Like, camera: CameraLike ): void;
	intersectObject( object: Object3DLike, recursive?: boolean, intersects?: RayHitLike[] ): RayHitLike[];
	intersectObjects( objects: Object3DLike[], recursive?: boolean, intersects?: RayHitLike[] ): RayHitLike[];
	findTriangles( geometry: BufferGeometryLike, ray: { origin: Vector3Like; direction: Vector3Like } ): number[];
}

// ---------------------------------------------------------------------------
// ProceduralScatter (`examples/jsm/scene/ProceduralScatter.js`)
// ---------------------------------------------------------------------------

export interface Mulberry32PRNG {
	(): number;
	next(): number;
	range( min: number, max: number ): number;
	int( min: number, max: number ): number;
}

export interface Mulberry32Constructor {
	( seed?: number | string ): Mulberry32PRNG;
	new ( seed?: number | string ): Mulberry32PRNG;
}

export declare const Mulberry32: Mulberry32Constructor;

export declare function valueNoise2D( x: number, y: number, seed?: number | string ): number;

export interface Fbm2DOptions {
	octaves?: number;
	frequency?: number;
	lacunarity?: number;
	gain?: number;
	seed?: number | string;
}

export declare function fbm2D( x: number, y: number, options?: Fbm2DOptions ): number;

export interface CreateNoise2DOptions {
	scale?: number;
	octaves?: number;
	lacunarity?: number;
	gain?: number;
	threshold?: number;
	contrast?: number;
}

export declare function createNoise2D(
	seed?: number | string,
	options?: CreateNoise2DOptions
): ( x: number, z: number ) => number;

export type ScatterBounds2D =
	| Box3Like
	| Box2Like
	| [ number, number, number, number ]
	| {
		minX?: number;
		maxX?: number;
		minZ?: number;
		maxZ?: number;
		minY?: number;
		maxY?: number;
		min?: { x: number; y?: number; z?: number };
		max?: { x: number; y?: number; z?: number };
	};

export interface PoissonDiskSampleOptions {
	bounds: ScatterBounds2D;
	minDistance?: number;
	maxPoints?: number;
	k?: number;
	seed?: number | string;
	densityMask?: ( x: number, y: number ) => number;
}

export declare function poissonDiskSample( options?: PoissonDiskSampleOptions ): Vector2Like[];

export type ScatterExcludeZone =
	| Box3Like
	| {
		min: Vector3Like | [ number, number, number ] | { x: number; y: number; z: number };
		max: Vector3Like | [ number, number, number ] | { x: number; y: number; z: number };
	}
	| {
		center:
			| Vector3Like
			| Vector2Like
			| [ number, number ]
			| [ number, number, number ]
			| { x?: number; y?: number; z?: number };
		radius: number;
		cylinder?: boolean;
	};

export type ScatterPrototypeSpec =
	| MeshLike
	| {
		geometry: BufferGeometryLike;
		material: MaterialLike | MaterialLike[];
		weight?: number;
		castShadow?: boolean;
		receiveShadow?: boolean;
		name?: string;
	};

export interface ScatterTransform {
	position: Vector3Like;
	quaternion: QuaternionLike;
	scale: Vector3Like;
	matrix: Matrix4Like;
	normal: Vector3Like;
	prototypeIndex: number;
}

export interface ProceduralScatterOptions {
	targets?: Object3DLike | Object3DLike[];
	groundY?: number;
	bounds?: ScatterBounds2D;
	minDistance?: number;
	maxPoints?: number;
	k?: number;
	seed?: number | string;
	densityMask?: ( x: number, z: number ) => number;
	minHeight?: number;
	maxHeight?: number;
	heightRange?: [ number, number ];
	heightMask?: ( y: number ) => boolean | number;
	minSlope?: number;
	maxSlope?: number;
	slopeRange?: [ number, number ];
	slopeMask?: ( slopeRad: number, normal: Vector3Like ) => boolean | number;
	excludeZones?: ScatterExcludeZone[];
	alignToNormal?: boolean | number;
	randomYaw?: boolean;
	yawRange?: [ number, number ];
	scaleMin?: number;
	scaleMax?: number;
	scaleRange?: [ number, number ];
	sinkOffset?: number;
	frustumCamera?: CameraLike;
	frustumMargin?: number;
	rayOriginY?: number;
	rayMaxDistance?: number;
	prototypes?: ScatterPrototypeSpec[];
	geometry?: BufferGeometryLike;
	material?: MaterialLike | MaterialLike[];
	castShadow?: boolean;
	receiveShadow?: boolean;
	name?: string;
	output?: 'instanced' | 'transforms';
}

export declare class ProceduralScatter {
	defaults: ProceduralScatterOptions;

	constructor( defaults?: ProceduralScatterOptions );

	static buildInstancedMeshes(
		transforms: ScatterTransform[],
		prototypes: ScatterPrototypeSpec[],
		seed?: number | string
	): InstancedMeshLike[];
	static scatter( options: ProceduralScatterOptions & { output: 'transforms' } ): ScatterTransform[];
	static scatter( options: ProceduralScatterOptions & { output: 'instanced' } ): InstancedMeshLike[];
	static scatter( options?: ProceduralScatterOptions ): InstancedMeshLike[] | ScatterTransform[];

	scatter( options: ProceduralScatterOptions & { output: 'transforms' } ): ScatterTransform[];
	scatter( options: ProceduralScatterOptions & { output: 'instanced' } ): InstancedMeshLike[];
	scatter( options?: ProceduralScatterOptions ): InstancedMeshLike[] | ScatterTransform[];
}

// ---------------------------------------------------------------------------
// KitPlacement (`examples/jsm/scene/KitPlacement.js`)
// ---------------------------------------------------------------------------

export type KitVec3Like = Vector3Like | [ number, number, number ] | { x?: number; y?: number; z?: number };

export interface SocketDescriptor {
	position?: KitVec3Like;
	quaternion?: QuaternionLike | [ number, number, number, number? ] | { x?: number; y?: number; z?: number; w?: number };
	rotation?: EulerLike | [ number, number, number, EulerOrder? ] | { x?: number; y?: number; z?: number; order?: EulerOrder };
	forward?: KitVec3Like;
	up?: KitVec3Like;
}

export interface SocketFrame {
	name: string;
	position: Vector3Like;
	quaternion: QuaternionLike;
	object: Object3DLike | null;
}

export interface SnapTransformResult {
	position: Vector3Like;
	quaternion: QuaternionLike;
}

export interface SnapSocketOptions {
	flipForward?: boolean;
	yawOffset?: number;
}

export interface SnapSurfaceOptions {
	alignNormal?: boolean;
	offset?: number;
	yaw?: number;
}

export type GridSizeInput = number | Vector3Like | [ number, number, number ] | { x?: number; y?: number; z?: number };

export declare function registerSockets<T extends Object3DLike>(
	object: T,
	sockets: Record<string, Object3DLike | SocketDescriptor>
): T;
export declare function getSockets( object: Object3DLike ): Record<string, SocketFrame>;
export declare function getSocket( object: Object3DLike, socketName: string ): SocketFrame | null;
export declare function snapSocketToSocket(
	piece: Object3DLike,
	pieceSocketName: string,
	target: Object3DLike,
	targetSocketName: string,
	options?: SnapSocketOptions
): SnapTransformResult;
export declare function snapToSurface(
	object: Object3DLike,
	hitPoint: KitVec3Like,
	hitNormal?: KitVec3Like,
	options?: SnapSurfaceOptions
): SnapTransformResult;
export declare function snapAngle( angleRad: number, angleSnapRad: number ): number;
export declare function snapToGrid(
	position: Object3DLike,
	gridSize?: GridSizeInput,
	angleSnapRad?: number
): Object3DLike;
export declare function snapToGrid(
	position: Vector3Like,
	gridSize?: GridSizeInput,
	angleSnapRad?: number,
	rotation?: EulerLike | { x?: number; y?: number; z?: number }
): Vector3Like;
export declare function snapToGrid(
	position: number[],
	gridSize?: GridSizeInput,
	angleSnapRad?: number
): [ number, number, number ];
export declare function snapToGrid<
	T extends {
		position?: Object3DLike | Vector3Like | number[] | { x?: number; y?: number; z?: number };
		rotation?: EulerLike;
		yaw?: number;
		angle?: number;
		x?: number;
		y?: number;
		z?: number;
	}
>( position: T, gridSize?: GridSizeInput, angleSnapRad?: number ): T;

export type ProxyHeroMode = 'proxy' | 'hero';
export type ProxyHeroLoader = ( proxy: Object3DLike, id: string ) => Object3DLike | Promise<Object3DLike>;

export interface ProxyHeroRegisterOptions {
	propagateShadows?: boolean;
	preserveName?: boolean;
	mode?: ProxyHeroMode;
}

export interface ProxyHeroEntry {
	id: string;
	proxy: Object3DLike;
	hero: Object3DLike | null;
	mode: ProxyHeroMode;
}

export declare class ProxyHeroManager {
	readonly size: number;

	constructor();

	register(
		id: string,
		proxy: Object3DLike,
		heroOrLoader: Object3DLike | ProxyHeroLoader | null,
		options?: ProxyHeroRegisterOptions
	): this;
	unregister( id: string ): boolean;
	getIds(): string[];
	getMode( id: string ): ProxyHeroMode | null;
	getActive( id: string ): Object3DLike | null;
	getEntry( id: string ): ProxyHeroEntry | null;
	setMode( id: string, mode: ProxyHeroMode ): Object3DLike;
	setModeAsync( id: string, mode: ProxyHeroMode ): Promise<Object3DLike>;
	useHero( id: string ): Object3DLike;
	useProxy( id: string ): Object3DLike;
	toggle( id: string ): Object3DLike;
	setAllMode( mode: ProxyHeroMode ): Object3DLike[];
	setAllModeAsync( mode: ProxyHeroMode ): Promise<Object3DLike[]>;
	useAllHero(): Object3DLike[];
	useAllProxy(): Object3DLike[];
}

// ---------------------------------------------------------------------------
// GreyboxSetAdapter (`examples/jsm/scene/GreyboxSetAdapter.js`)
// ---------------------------------------------------------------------------

export type GreyboxBlockShape = 'box' | 'cylinder' | 'sphere' | 'capsule' | 'plane';
export type GreyboxTimeOfDay = 'day' | 'dusk' | 'night' | 'dawn';
export type GreyboxLightKind = 'key' | 'fill' | 'practical';
export type GreyboxMarkTuple = [ number, number, number ] | [ number, number, number, number ];

export interface GreyboxBlockJSON {
	name?: string;
	shape?: GreyboxBlockShape;
	pos?: [ number, number ] | [ number, number, number ];
	size?: [ number, number, number ];
	yaw?: number;
	rot?: [ number, number ];
	shade?: number;
	rgb?: [ number, number, number ];
	emit?: number | boolean;
	emissive?: number | boolean;
	shadow?: boolean;
	collide?: boolean;
	key?: string | number | boolean;
}

export interface GreyboxGroundJSON {
	size?: [ number, number ];
	shade?: number;
	rgb?: [ number, number, number ];
	pos?: [ number, number ] | [ number, number, number ];
	z?: number;
}

export interface GreyboxLightJSON {
	name?: string;
	kind?: GreyboxLightKind;
	type?: 'spot' | 'sun' | string;
	pos?: [ number, number ] | [ number, number, number ];
	aim?: [ number, number ] | [ number, number, number ];
	color?: [ number, number, number ];
	power?: number;
	range?: number;
	bulb?: boolean;
	note?: string;
}

export interface GreyboxSetJSON {
	name?: string;
	description?: string;
	world_color?: [ number, number, number ];
	fog?: unknown;
	fill_level?: number;
	ground?: false | GreyboxGroundJSON;
	blocks?: GreyboxBlockJSON[];
	lights?: GreyboxLightJSON[];
	marks?: Record<string, GreyboxMarkTuple>;
}

export interface SerializedGreyboxSetJSON {
	name: string;
	description?: string;
	world_color: [ number, number, number ];
	fog?: unknown;
	fill_level?: number;
	ground?: false | GreyboxGroundJSON;
	blocks: GreyboxBlockJSON[];
	lights: GreyboxLightJSON[];
	marks?: Record<string, GreyboxMarkTuple>;
}

export interface FromGreyboxOptions {
	timeOfDay?: GreyboxTimeOfDay;
	includeAmbientLight?: boolean;
	includePracticalBulbs?: boolean;
	layerName?: string;
}

export interface GreyboxMetadata {
	name: string;
	description: string | undefined;
	world_color: [ number, number, number ];
	worldColor: ColorLike;
	ground: false | {
		size: [ number, number ];
		shade: number | undefined;
		rgb: [ number, number, number ] | undefined;
		pos?: number[];
		z?: number;
	};
	lights: GreyboxLightJSON[];
	marks: Record<string, number[]>;
	bounds: Box3Like;
	fog?: unknown;
	fill_level?: number;
}

export interface FromGreyboxResult {
	group: GroupLike;
	layer: SceneLayer;
	metadata: GreyboxMetadata;
}

export interface ToGreyboxMetadataOverrides {
	name?: string;
	description?: string;
	world_color?: [ number, number, number ];
	worldColor?: ColorLike;
	fog?: unknown;
	fill_level?: number;
	ground?: false | GreyboxGroundJSON;
	marks?: Record<string, GreyboxMarkTuple>;
}

export declare function greyboxToThree( point: readonly number[], target?: Vector3Like ): Vector3Like;
export declare function threeToGreybox( vec: Vector3Like ): [ number, number, number ];
export declare function fromGreyboxJSON(
	json: GreyboxSetJSON | string,
	options?: FromGreyboxOptions
): FromGreyboxResult;
export declare function toGreyboxJSON(
	group: Object3DLike,
	metadata?: ToGreyboxMetadataOverrides
): SerializedGreyboxSetJSON;

export declare class GreyboxSetAdapter {
	static fromGreyboxJSON( json: GreyboxSetJSON | string, options?: FromGreyboxOptions ): FromGreyboxResult;
	static toGreyboxJSON( group: Object3DLike, metadata?: ToGreyboxMetadataOverrides ): SerializedGreyboxSetJSON;
	static greyboxToThree( point: readonly number[], target?: Vector3Like ): Vector3Like;
	static threeToGreybox( vec: Vector3Like ): [ number, number, number ];
}

// ---------------------------------------------------------------------------
// ArchitecturalKit (`examples/jsm/scene/ArchitecturalKit.js`)
// ---------------------------------------------------------------------------

export type ArchWallSide = 'north' | 'south' | 'east' | 'west';

export interface RoomWindowSpec {
	wall?: ArchWallSide;
	offset?: number;
	width?: number;
	height?: number;
	sill?: number;
}

export interface RoomDoorSpec {
	wall?: ArchWallSide;
	offset?: number;
	width?: number;
	height?: number;
	openAngle?: number;
}

export interface BuildRoomOptions {
	name?: string;
	width?: number;
	depth?: number;
	height?: number;
	wallThickness?: number;
	windows?: RoomWindowSpec[];
	doors?: RoomDoorSpec[];
	omitWalls?: ArchWallSide[];
	ceiling?: boolean;
	baseboard?: boolean;
	crownMolding?: boolean;
	materials?: Partial<Record<'floor' | 'wall' | 'ceiling' | 'trim' | 'door' | 'window', MaterialLike>>;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export interface BuildCorridorOptions {
	name?: string;
	segments?: number;
	segmentLength?: number;
	width?: number;
	height?: number;
	neonStrips?: boolean;
	materials?: Partial<Record<'floor' | 'pillar' | 'ceiling' | 'neon', MaterialLike>>;
}

export interface BuildStaircaseOptions {
	name?: string;
	steps?: number;
	width?: number;
	stepRise?: number;
	stepRun?: number;
	handrails?: boolean;
	materials?: Partial<Record<'stair' | 'trim', MaterialLike>>;
}

export interface BuildCityBlockOptions {
	name?: string;
	length?: number;
	streetWidth?: number;
	buildingsPerSide?: number;
	minHeight?: number;
	maxHeight?: number;
	seed?: number | string;
	materials?: Partial<Record<'road' | 'sidewalk' | 'building' | 'neon' | 'neonWarm', MaterialLike>>;
}

export declare function buildRoom( options?: BuildRoomOptions ): GroupLike;
export declare function buildCorridor( options?: BuildCorridorOptions ): GroupLike;
export declare function buildStaircase( options?: BuildStaircaseOptions ): GroupLike;
export declare function buildCityBlock( options?: BuildCityBlockOptions ): GroupLike;

export declare const ArchitecturalKit: {
	buildRoom: typeof buildRoom;
	buildCorridor: typeof buildCorridor;
	buildStaircase: typeof buildStaircase;
	buildCityBlock: typeof buildCityBlock;
};

// ---------------------------------------------------------------------------
// AssetInspector (`examples/jsm/scene/AssetInspector.js`)
// ---------------------------------------------------------------------------

export declare const INSPECT_SEVERITY: Readonly<{
	ERROR: 'error';
	WARN: 'warn';
	INFO: 'info';
}>;
export type InspectSeverity = ( typeof INSPECT_SEVERITY )[ keyof typeof INSPECT_SEVERITY ];

export type InspectIssueCode =
	| 'ZERO_SCALE'
	| 'NEGATIVE_SCALE'
	| 'MISSING_NORMALS'
	| 'MISSING_UVS'
	| 'MIRROR_ROUGHNESS'
	| 'OVERSIZED_TEXTURE'
	| 'HIGH_TRIANGLE_COUNT'
	| 'HIGH_DRAW_CALLS'
	| 'FAR_FROM_ORIGIN';

export type InspectAssetTarget = Object3DLike | { root: Object3DLike };

export interface InspectAssetOptions {
	maxTriangles?: number;
	maxDrawCalls?: number;
	maxTextureSize?: number;
	minRoughness?: number;
	maxOriginDistance?: number;
}

export interface InspectIssue {
	code: InspectIssueCode;
	severity: InspectSeverity;
	message: string;
	object: Object3DLike | MaterialLike | TextureLike;
	nodeName: string;
}

export interface InspectSummary {
	nodes: number;
	meshes: number;
	skinnedMeshes: number;
	instancedMeshes: number;
	geometries: number;
	triangles: number;
	vertices: number;
	materials: number;
	textures: number;
	lights: number;
	bones: number;
	drawCalls: number;
	errors: number;
	warnings: number;
	infos: number;
}

export interface InspectAssetReport {
	summary: InspectSummary;
	boundingBox: Box3Like;
	size: Vector3Like;
	center: Vector3Like;
	issues: InspectIssue[];
	passed: boolean;
}

export interface PrepareAssetOptions {
	castShadow?: boolean | null;
	receiveShadow?: boolean | null;
	clampRoughness?: number | boolean | null;
	computeMissingNormals?: boolean;
	computeCurvature?: boolean | CurvatureAttributeOptions;
	groundToFloor?: boolean;
	centerXZ?: boolean;
	targetHeight?: number | null;
	lightChannel?: number | Iterable<number> | 'all' | 'none' | null;
}

export interface PrepareAssetResult {
	modifiedMeshes: number;
	modifiedMaterials: number;
	computedCurvatures: number;
	scaleFactor: number;
	offsetApplied: Vector3Like;
}

export declare function inspectAsset( root: InspectAssetTarget, options?: InspectAssetOptions ): InspectAssetReport;
export declare function prepareAssetForStudio(
	root: InspectAssetTarget,
	options?: PrepareAssetOptions
): PrepareAssetResult;
export declare function formatInspectReport( report: InspectAssetReport ): string;

// ---------------------------------------------------------------------------
// TerrainGenerator (`examples/jsm/scene/TerrainGenerator.js`)
// ---------------------------------------------------------------------------

export type TerrainPresetName =
	| 'ROLLING_HILLS'
	| 'COASTAL_ISLAND'
	| 'ALPINE_RIDGE'
	| 'CANYON_MESA'
	| 'STUDIO_PLINTH';

export interface TerrainPalette {
	readonly deepWater: number;
	readonly sand: number;
	readonly meadow: number;
	readonly highland: number;
	readonly rock: number;
	readonly snow: number;
}

export type TerrainPaletteInput = Partial<Record<keyof TerrainPalette, ColorRepresentation>>;

export interface TerrainPresetConfig {
	readonly name: TerrainPresetName;
	readonly label: string;
	readonly width: number;
	readonly depth: number;
	readonly segmentsX: number;
	readonly segmentsZ: number;
	readonly heightScale: number;
	readonly frequency: number;
	readonly octaves: number;
	readonly lacunarity: number;
	readonly gain: number;
	readonly ridgeWeight: number;
	readonly islandFalloff: number;
	readonly seaLevel: number;
	readonly terraceSteps: number;
	readonly terraceSharpness: number;
	readonly plinthFlatness: number;
	readonly plinthRadius: number;
	readonly roughness: number;
	readonly rockSlopeStart: number;
	readonly rockSlopeEnd: number;
	readonly snowAltStart: number;
	readonly snowAltEnd: number;
	readonly palette: TerrainPalette;
}

export declare const TERRAIN_PRESETS: Readonly<Record<TerrainPresetName, TerrainPresetConfig>>;

export interface TerrainHeightField {
	heights: Float32Array;
	normals: Float32Array | ArrayLike<number> | null;
	width: number;
	depth: number;
	segmentsX: number;
	segmentsZ: number;
	cellSizeX: number;
	cellSizeZ: number;
	minHeight: number;
	maxHeight: number;
	seaLevel: number;
}

export interface BuildTerrainOptions {
	preset?: TerrainPresetName | string;
	width?: number;
	depth?: number;
	segmentsX?: number;
	segmentsZ?: number;
	heightScale?: number;
	frequency?: number;
	octaves?: number;
	lacunarity?: number;
	gain?: number;
	ridgeWeight?: number;
	islandFalloff?: number;
	seaLevel?: number;
	terraceSteps?: number;
	terraceSharpness?: number;
	plinthFlatness?: number;
	plinthRadius?: number;
	seed?: number | string;
	vertexColors?: boolean;
	palette?: TerrainPaletteInput;
	material?: MaterialLike | null;
	name?: string;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export interface TerrainHandle {
	mesh: MeshLike;
	geometry: BufferGeometryLike;
	heightField: TerrainHeightField;
	sampleHeight( x: number, z: number ): number;
	sampleNormal( x: number, z: number, target?: Vector3Like ): Vector3Like;
	width: number;
	depth: number;
	segmentsX: number;
	segmentsZ: number;
	minHeight: number;
	maxHeight: number;
	dispose(): void;
}

export type TerrainOrHeightField =
	| TerrainHandle
	| ( Pick<TerrainHeightField, 'heights' | 'width' | 'depth' | 'segmentsX' | 'segmentsZ'> & {
		normals?: Float32Array | ArrayLike<number> | null;
	} );

export declare function sampleTerrainHeight( terrainOrField: TerrainOrHeightField, x: number, z: number ): number;
export declare function sampleTerrainNormal(
	terrainOrField: TerrainOrHeightField,
	x: number,
	z: number,
	target?: Vector3Like
): Vector3Like;
export declare function buildTerrain( options?: BuildTerrainOptions ): TerrainHandle;

// ---------------------------------------------------------------------------
// StudioPropKit (`examples/jsm/scene/StudioPropKit.js`)
// ---------------------------------------------------------------------------

export declare const PROP_CATALOG: readonly [
	'buildDesk',
	'buildChair',
	'buildBookshelf',
	'buildLamp',
	'buildMonitor',
	'buildStylizedTree',
	'buildStreetLamp',
	'buildStylizedCar',
	'buildCrate',
	'buildPlantPot'
];

export type PropMaterialRole =
	| 'wood'
	| 'metal'
	| 'fabric'
	| 'glass'
	| 'emissive'
	| 'foliage'
	| 'plastic'
	| 'concrete';

export interface PropBuildOptions {
	scale?: number;
	seed?: number | string;
	castShadow?: boolean;
	receiveShadow?: boolean;
	materials?: Partial<Record<PropMaterialRole, MaterialLike>>;
	name?: string;
}

export interface PropGroup extends GroupLike {
	dispose(): void;
}

export declare function buildDesk( options?: PropBuildOptions ): PropGroup;
export declare function buildChair( options?: PropBuildOptions ): PropGroup;
export declare function buildBookshelf( options?: PropBuildOptions ): PropGroup;
export declare function buildLamp( options?: PropBuildOptions ): PropGroup;
export declare function buildMonitor( options?: PropBuildOptions ): PropGroup;
export declare function buildStylizedTree( options?: PropBuildOptions ): PropGroup;
export declare function buildStreetLamp( options?: PropBuildOptions ): PropGroup;
export declare function buildStylizedCar( options?: PropBuildOptions ): PropGroup;
export declare function buildCrate( options?: PropBuildOptions ): PropGroup;
export declare function buildPlantPot( options?: PropBuildOptions ): PropGroup;

export declare const StudioPropKit: Readonly<{
	buildDesk: typeof buildDesk;
	buildChair: typeof buildChair;
	buildBookshelf: typeof buildBookshelf;
	buildLamp: typeof buildLamp;
	buildMonitor: typeof buildMonitor;
	buildStylizedTree: typeof buildStylizedTree;
	buildStreetLamp: typeof buildStreetLamp;
	buildStylizedCar: typeof buildStylizedCar;
	buildCrate: typeof buildCrate;
	buildPlantPot: typeof buildPlantPot;
}>;

// ---------------------------------------------------------------------------
// InteriorDecorator (`examples/jsm/scene/InteriorDecorator.js`)
// ---------------------------------------------------------------------------

export type StudioSetPresetName =
	| 'EXPLAINER_DESK_STUDIO'
	| 'PODCAST_LOUNGE'
	| 'ARCHITECT_LOFT'
	| 'CYBERPUNK_CONTROL_ROOM'
	| 'GALLERY_ATELIER';

export interface StudioSetPaletteMaterial {
	readonly color: number;
	readonly roughness: number;
	readonly metalness: number;
	readonly transparent?: boolean;
	readonly opacity?: number;
}

export interface StudioSetPresetConfig {
	readonly name: StudioSetPresetName;
	readonly label: string;
	readonly description: string;
	readonly room: Readonly<{
		width: number;
		depth: number;
		height: number;
		wallThickness: number;
		omitWalls: readonly ArchWallSide[];
		ceiling: boolean;
		baseboard: boolean;
		crownMolding: boolean;
		windows: readonly Readonly<{ wall: ArchWallSide; offset: number; width: number; height: number; sill: number }>[];
		doors: readonly Readonly<{ wall: ArchWallSide; offset: number; width: number; height: number; openAngle: number }>[];
	}>;
	readonly palette: Readonly<{
		floor: StudioSetPaletteMaterial;
		wall: StudioSetPaletteMaterial;
		ceiling: StudioSetPaletteMaterial;
		trim: StudioSetPaletteMaterial;
		door: StudioSetPaletteMaterial;
		window: StudioSetPaletteMaterial;
		rug: StudioSetPaletteMaterial;
		accentA: number;
		accentB: number;
		accentC: number;
	}>;
	readonly lighting: Readonly<{
		preset: 'SOFT_COMMERCIAL' | 'REMBRANDT' | 'THREE_POINT' | 'DRAMATIC_RIM' | 'HIGH_KEY';
		subjectRadius: number;
		target: readonly [ number, number, number ];
		contrastRatio: number;
		keyAzimuth: number;
		keyElevation: number;
	}>;
	readonly actorSpots: Readonly<
		Record<'host' | 'guest' | 'center' | 'hero', Readonly<{ position: readonly [ number, number, number ]; rotationY: number }>>
	>;
	readonly cameraAnchors: Readonly<
		Record<
			'wide' | 'medium' | 'closeUp' | 'sideAngle',
			Readonly<{
				position: readonly [ number, number, number ];
				target: readonly [ number, number, number ];
				focalLength: number;
				fStop: number;
			}>
		>
	>;
}

export declare const STUDIO_SET_PRESETS: Readonly<Record<StudioSetPresetName, StudioSetPresetConfig>>;

export interface ActorSpot {
	position: Vector3Like;
	rotationY: number;
}

export interface CameraAnchor {
	position: Vector3Like;
	target: Vector3Like;
	focalLength: number;
	fStop: number;
}

export interface BuildFurnishedStudioOptions {
	seed?: number | string;
	includeLightRig?: boolean;
	materialResolver?: ( ( role: string ) => MaterialLike | null | undefined ) | null;
	castShadow?: boolean;
	receiveShadow?: boolean;
	name?: string;
}

export interface FurnishedStudioHandle {
	preset: StudioSetPresetName;
	presetConfig: StudioSetPresetConfig;
	root: GroupLike;
	room: GroupLike;
	propsGroup: GroupLike;
	fixturesGroup: GroupLike;
	markersGroup: GroupLike;
	props: PropGroup[];
	actorSpots: Record<'host' | 'guest' | 'center' | 'hero', ActorSpot>;
	cameraAnchors: Record<'wide' | 'medium' | 'closeUp' | 'sideAngle', CameraAnchor>;
	lightRig: StudioLightRig | null;
	dispose(): void;
}

export declare function buildFurnishedStudio(
	presetName?: StudioSetPresetName | string,
	options?: BuildFurnishedStudioOptions
): FurnishedStudioHandle;

// ---------------------------------------------------------------------------
// ExteriorDecorator (`examples/jsm/scene/ExteriorDecorator.js`)
// ---------------------------------------------------------------------------

export type ExteriorWorldPresetName =
	| 'COASTAL_SUNSET_BAY'
	| 'CYBERPUNK_RAIN_AVENUE'
	| 'ALPINE_OVERLOOK'
	| 'URBAN_PLAZA_DAWN';

export interface ExteriorWorldPresetConfig {
	readonly name: ExteriorWorldPresetName;
	readonly label: string;
	readonly description: string;
	readonly [ key: string ]: unknown;
}

export declare const EXTERIOR_WORLD_PRESETS: Readonly<Record<ExteriorWorldPresetName, ExteriorWorldPresetConfig>>;

export interface BuildExteriorWorldOptions {
	seed?: number | string;
	includeCrowd?: boolean;
	includeLights?: boolean;
	crowdCount?: number;
	materialResolver?: ( ( role: string ) => MaterialLike | null | undefined ) | null;
	skyBuilder?: ( ( info: Record<string, unknown> ) => unknown ) | null;
	castShadow?: boolean;
	receiveShadow?: boolean;
	name?: string;
}

export interface ExteriorWorldHandle {
	preset: ExteriorWorldPresetName;
	presetConfig: ExteriorWorldPresetConfig;
	root: GroupLike;
	terrain: TerrainHandle | null;
	crowd: Record<string, unknown> | null;
	lights: Object3DLike[];
	props: PropGroup[];
	propsGroup: GroupLike;
	fixturesGroup: GroupLike;
	markersGroup: GroupLike;
	actorSpots: Record<string, ActorSpot>;
	cameraAnchors: Record<string, CameraAnchor>;
	update( time: number, camera?: Object3DLike | null ): void;
	dispose(): void;
}

export declare function buildExteriorWorld(
	presetName?: ExteriorWorldPresetName | string,
	options?: BuildExteriorWorldOptions
): ExteriorWorldHandle;

// ---------------------------------------------------------------------------
// MovieBlueprint (`examples/jsm/scene/MovieBlueprint.js`)
// ---------------------------------------------------------------------------

export declare const BLUEPRINT_SCHEMA_VERSION: 1;
export declare const SUPPORTED_BLUEPRINT_SCHEMA_VERSIONS: readonly [ 1, 2 ];

export interface MovieBlueprintValidationResult {
	valid: boolean;
	errors: string[];
	warnings: string[];
	normalized: Record<string, unknown> | null;
}

export interface CompiledMovieBlueprint {
	blueprint: Record<string, unknown>;
	scene: Object3DLike;
	camera: Object3DLike;
	set: FurnishedStudioHandle | ExteriorWorldHandle;
	cast: Record<string, Record<string, unknown>>;
	props: PropGroup[];
	sdfSculpts?: Array<Record<string, unknown>>;
	gobos?: Array<Record<string, unknown>>;
	pcgGroups?: GroupLike[];
	overlay2d?: Record<string, unknown> | null;
	cinemaOptions?: Record<string, unknown>;
	choreographer: Record<string, unknown> | null;
	blockingRig: Record<string, unknown> | null;
	manifest: Record<string, unknown>;
	duration: number;
	totalFrames: number;
	evaluateFrame( frameIndex: number ): { shot: Record<string, unknown> | null; shotIndex: number; isShotCut: boolean; time: number };
	evaluateTime( time: number ): { shot: Record<string, unknown> | null; shotIndex: number; isShotCut: boolean; time: number };
	dispose(): void;
}

export declare function validateMovieBlueprint( json: Record<string, unknown> ): MovieBlueprintValidationResult;
export declare function compileMovieBlueprint(
	json: Record<string, unknown>,
	options?: Record<string, unknown>
): CompiledMovieBlueprint;

// ---------------------------------------------------------------------------
// GLTFStudioImporter (`examples/jsm/scene/GLTFStudioImporter.js`)
// ---------------------------------------------------------------------------

export type StudioImportProfileName =
	| 'CHARACTER_HERO'
	| 'PROP_STUDIO'
	| 'ENVIRONMENT_SET'
	| 'PRODUCT_PACKSHOT';

export interface StudioImportProfileConfig {
	readonly name: StudioImportProfileName;
	readonly targetHeight: number | null;
	readonly groundToY: number;
	readonly centerXZ: boolean;
	readonly minRoughness: number;
	readonly enableCurvature: boolean;
	readonly detectRig: boolean;
	readonly buildFacialRig: boolean;
	readonly castShadow: boolean;
	readonly receiveShadow: boolean;
}

export declare const STUDIO_IMPORT_PROFILES: Readonly<Record<StudioImportProfileName, StudioImportProfileConfig>>;

export interface NormalizeAssetOptions {
	targetHeight?: number | null;
	groundToY?: number | null;
	centerXZ?: boolean;
}

export interface NormalizeAssetResult {
	scaleFactor: number;
	originalBounds: Box3Like;
	finalBounds: Box3Like;
	height: number;
}

export interface SanitizeStudioMaterialsOptions {
	minRoughness?: number;
	envMapIntensity?: number;
	castShadow?: boolean;
	receiveShadow?: boolean;
	assignRoles?: boolean;
}

export interface SanitizeStudioMaterialsResult {
	meshCount: number;
	materialCount: number;
	roughnessClampedCount: number;
	rolesAssigned: Record<string, number>;
}

export interface PrepareStudioGLTFOptions {
	profile?: StudioImportProfileName | 'AUTO' | string;
	targetHeight?: number | null;
	groundToY?: number | null;
	centerXZ?: boolean;
	minRoughness?: number;
	enableCurvature?: boolean;
	detectRig?: boolean;
	buildFacialRig?: boolean;
	castShadow?: boolean;
	receiveShadow?: boolean;
	retargetClips?: unknown[];
	retargetSourceRoot?: Object3DLike | null;
}

export interface PreparedStudioGLTF {
	root: Object3DLike;
	profile: StudioImportProfileName;
	rigMap: Record<string, unknown> | null;
	masks: Record<string, unknown> | null;
	facialRig: Record<string, unknown> | null;
	animations: unknown[];
	bounds: NormalizeAssetResult;
	materialReport: SanitizeStudioMaterialsResult;
	auditBefore: InspectAssetReport;
	auditAfter: InspectAssetReport;
	dispose(): void;
}

export declare function normalizeAssetScaleAndGround(
	root: Object3DLike,
	options?: NormalizeAssetOptions
): NormalizeAssetResult;

export declare function sanitizeStudioMaterials(
	root: Object3DLike,
	options?: SanitizeStudioMaterialsOptions
): SanitizeStudioMaterialsResult;

export declare function prepareStudioGLTF(
	gltfOrObject: Object3DLike | { scene: Object3DLike; animations?: unknown[]; [ key: string ]: unknown },
	options?: PrepareStudioGLTFOptions
): PreparedStudioGLTF;

// ---------------------------------------------------------------------------
// ProceduralCityGenerator (`examples/jsm/scene/ProceduralCityGenerator.js`)
// ---------------------------------------------------------------------------

export type CityStyleName =
	| 'CYBER_NOIR'
	| 'SUNLIT_SUBURB'
	| 'DOWNTOWN_EXPLAINER'
	| 'SOLARPUNK_PLAZA';

export interface CityStyleConfig {
	readonly id: CityStyleName;
	readonly label: string;
	readonly minHeight: number;
	readonly maxHeight: number;
	readonly [ key: string ]: unknown;
}

export declare const CITY_STYLES: Readonly<Record<CityStyleName, CityStyleConfig>>;

export interface BuildProceduralCityOptions {
	style?: CityStyleName | string;
	blocksX?: number;
	blocksZ?: number;
	blockSize?: number;
	roadWidth?: number;
	sidewalkWidth?: number;
	seed?: number;
	minHeight?: number;
	maxHeight?: number;
	propDensity?: number;
	castShadow?: boolean;
	receiveShadow?: boolean;
	materials?: Record<string, MaterialLike>;
}

export interface ProceduralCityResult {
	group: GroupLike;
	style: CityStyleName;
	seed: number;
	bounds: Box3Like;
	blocks: Array<Record<string, unknown>>;
	buildings: Array<Record<string, unknown>>;
	roads: GroupLike;
	drivePath: {
		getPoint( t: number, optionalTarget?: Vector3Like ): Vector3Like;
		getPointAt( u: number, optionalTarget?: Vector3Like ): Vector3Like;
		getLength(): number;
		closed: boolean;
		[ key: string ]: unknown;
	};
	cameraAnchors: Record<string, { position: Vector3Like; target: Vector3Like; focalLength?: number }>;
	stats: {
		buildingCount: number;
		propCount: number;
		totalTriangles: number;
	};
	dispose(): void;
}

export declare function buildProceduralCity( options?: BuildProceduralCityOptions ): ProceduralCityResult;

// ---------------------------------------------------------------------------
// GeometryModifiers (`examples/jsm/scene/GeometryModifiers.js`)
// ---------------------------------------------------------------------------

export interface ModelingWasmBridge {
	subdivideMesh?( positions: Float32Array, indices: Uint32Array, levels: number, quads?: boolean, texture?: { uvs: Float32Array; corners: Uint32Array | null; points: Uint32Array | null } | null ): { positions: Float32Array; normals: Float32Array; uvs: Float32Array | null; indices: Uint32Array } | null;
	smoothTaubinMesh?( positions: Float32Array, indices: Uint32Array, iterations: number, lambda: number, mu: number, preserveBoundary?: boolean ): Float32Array | boolean | null;
	displaceMeshFbm?( positions: Float32Array, normals: Float32Array, strength: number, frequency: number, octaves: number, seed: number ): Float32Array | boolean | null;
	recomputeSmoothNormals?( positions: Float32Array, indices: Uint32Array ): Float32Array | null;
}

export declare function setModelingWasmBridge( bridge: ModelingWasmBridge | null ): void;
export declare function getModelingWasmBridge(): ModelingWasmBridge | null;
export declare function createModelingWasmBridge( exportsOrGetter: Record<string, unknown> | ( () => Record<string, unknown> | null ) ): ModelingWasmBridge;

export interface SubdivideMeshOptions {
	levels?: number;
	scheme?: 'loop' | 'catmull-clark';
	preserveBoundary?: boolean;
	weldTolerance?: number;
}

export interface BevelMeshOptions {
	width?: number;
	segments?: number;
	angleThreshold?: number;
	profile?: number;
	weldTolerance?: number;
}

export interface SmoothMeshOptions {
	iterations?: number;
	lambda?: number;
	mu?: number;
	preserveVolume?: boolean;
	pinBoundary?: boolean;
}

export interface SolidifyMeshOptions {
	thickness?: number;
	offset?: number;
	fillRim?: boolean;
	flipNormals?: boolean;
}

export interface DisplaceMeshOptions {
	strength?: number;
	frequency?: number;
	octaves?: number;
	seed?: number;
	heightFn?: ( ( x: number, y: number, z: number, nx: number, ny: number, nz: number ) => number ) | null;
}

export declare function subdivideMesh( geometry: BufferGeometryLike, options?: SubdivideMeshOptions ): BufferGeometryLike;
export declare function bevelMesh( geometry: BufferGeometryLike, options?: BevelMeshOptions ): BufferGeometryLike;
export declare function createBeveledBoxGeometry(
	width?: number,
	height?: number,
	depth?: number,
	segments?: number,
	bevelRadius?: number
): BufferGeometryLike;
export declare function smoothMesh( geometry: BufferGeometryLike, options?: SmoothMeshOptions ): BufferGeometryLike;
export declare function solidifyMesh( geometry: BufferGeometryLike, options?: SolidifyMeshOptions ): BufferGeometryLike;
export declare function displaceMesh( geometry: BufferGeometryLike, options?: DisplaceMeshOptions ): BufferGeometryLike;

export interface ModifierStackEntry {
	id: string;
	type: 'subdivide' | 'bevel' | 'smooth' | 'solidify' | 'displace' | 'custom';
	options: Record<string, unknown>;
	enabled: boolean;
}

export declare class ModifierStack {
	readonly isModifierStack: true;
	baseGeometry: BufferGeometryLike;
	modifiers: ModifierStackEntry[];

	constructor( baseGeometry: BufferGeometryLike );

	addSubdivide( options?: SubdivideMeshOptions, name?: string ): this;
	addBevel( options?: BevelMeshOptions, name?: string ): this;
	addSmooth( options?: SmoothMeshOptions, name?: string ): this;
	addDisplace( options?: DisplaceMeshOptions, name?: string ): this;
	addSolidify( options?: SolidifyMeshOptions, name?: string ): this;
	addCustom( fn: ( geometry: BufferGeometryLike, options?: Record<string, unknown> ) => BufferGeometryLike, options?: Record<string, unknown>, name?: string ): this;
	getModifier( indexOrName: string | number ): ModifierStackEntry | null;
	setEnabled( indexOrName: string | number, enabled: boolean ): this;
	toggle( indexOrName: string | number ): this;
	updateModifier( indexOrName: string | number, partialOptions: Record<string, unknown> ): this;
	removeModifier( indexOrName: string | number ): this;
	moveModifier( fromIndex: number, toIndex: number ): this;
	clearModifiers(): this;
	evaluate(): BufferGeometryLike;
	applyToMesh( mesh: MeshLike ): BufferGeometryLike;
	clone(): ModifierStack;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// GreasePencil3D (`examples/jsm/scene/GreasePencil3D.js`)
// ---------------------------------------------------------------------------

export type GreasePencilBrushName = 'INK' | 'MARKER' | 'CHARCOAL' | 'CHALK';

export interface GreasePencilBrushConfig {
	readonly name: GreasePencilBrushName;
	readonly widthScale: number;
	readonly opacity: number;
	readonly taperStart: number;
	readonly taperEnd: number;
	readonly roughness: number;
	readonly jitter: number;
	readonly smoothSubdivisions: number;
}

export declare const GREASE_PENCIL_BRUSHES: Readonly<Record<GreasePencilBrushName, GreasePencilBrushConfig>>;

export type GreasePencilPointInput =
	| Vector3Like
	| [ number, number, number ]
	| [ number, number, number, number ]
	| { x: number; y: number; z: number; pressure?: number };

export interface GreasePencilStrokeOptions {
	points: ReadonlyArray<GreasePencilPointInput>;
	width?: number;
	color?: number | string | ColorLike;
	opacity?: number;
	brush?: GreasePencilBrushName | string;
	mode?: 'ribbon' | 'billboard';
	closed?: boolean;
	smooth?: 'catmull-rom' | 'chaikin' | 'none';
	subdivisions?: number;
	taperStart?: number;
	taperEnd?: number;
	pressureCurve?: number[] | string | ( ( u: number ) => number ) | null;
	wobbleAmplitude?: number;
	wobbleFrequency?: number;
	wobbleStepFps?: number;
	layerOffset?: number;
	seed?: number;
	trimStart?: number;
	trimEnd?: number;
}

export declare class GreasePencilStroke implements MeshLike {
	readonly isObject3D: true;
	readonly isMesh: true;
	readonly isGreasePencilStroke: true;
	name: string;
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

	constructor( options: GreasePencilStrokeOptions );

	setTrim( start: number, end: number ): this;
	setWobbleFrame( frameIndex: number ): this;
	setTime( timeSeconds: number ): this;
	update( camera?: Object3DLike | null ): this;
	dispose(): void;
}

export declare class GreasePencil3D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isGreasePencil3D: true;
	name: string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;

	constructor( options?: { name?: string; stepFps?: number; defaultBrush?: GreasePencilBrushName | string } );

	addLayer( name: string, options?: { offset?: number; visible?: boolean; opacity?: number } ): GroupLike;
	getLayer( name: string ): GroupLike | null;
	addStroke( options: GreasePencilStrokeOptions & { layer?: string } ): GreasePencilStroke;
	setTrim( start: number, end: number, layerName?: string ): this;
	setWobbleFrame( frameIndex: number ): this;
	setTime( timeSeconds: number ): this;
	setOnionSkin( options: { prevFrames?: number; nextFrames?: number; prevColor?: number | string; nextColor?: number | string; opacity?: number } ): this;
	clearOnionSkin(): this;
	update( camera?: Object3DLike | null ): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// TopologyTools (`examples/jsm/scene/TopologyTools.js`)
// ---------------------------------------------------------------------------

export interface TopologyIssue {
	severity: 'error' | 'warning' | 'info';
	code: string;
	message: string;
	fixHint: string;
}

export interface TopologyPoleStats {
	regular: number;
	valence3: number;
	valence5: number;
	highValence: number;
	maxValence: number;
	highValencePositions: Array<[ number, number, number ]>;
}

export interface TopologyAspectRatioStats {
	median: number;
	p95: number;
	max: number;
	sliverCount: number;
}

export interface MeshTopologyReport {
	vertexCount: number;
	weldedVertexCount: number;
	triangleCount: number;
	estimatedQuadCount: number;
	quadRatio: number;
	manifoldEdges: number;
	boundaryEdges: number;
	nonManifoldEdges: number;
	isWatertight: boolean;
	degenerateTriangles: number;
	windingInconsistencies: number;
	poles: TopologyPoleStats;
	aspectRatio: TopologyAspectRatioStats;
	hasNormals: boolean;
	hasUVs: boolean;
	score: number;
	grade: 'A+' | 'A' | 'B' | 'C' | 'D' | 'F';
	passed: boolean;
	issues: TopologyIssue[];
	suggestions: string[];
	meshReports?: Array<{ name: string; report: MeshTopologyReport }>;
}

export interface AnalyzeMeshTopologyOptions {
	weldTolerance?: number;
	coplanarThresholdDeg?: number;
	sliverAspectRatio?: number;
}

export interface GenerateCleanUVsOptions {
	mode?: 'box' | 'cylindrical' | 'spherical';
	scale?: number;
	inPlace?: boolean;
}

export interface RepairMeshTopologyOptions {
	weldTolerance?: number;
	removeDegenerates?: boolean;
	unifyWinding?: boolean;
	smoothIterations?: number;
	creaseAngle?: number;
	generateUVs?: 'if-missing' | 'box' | 'cylindrical' | 'spherical' | false;
	uvScale?: number;
}

export interface RepairMeshTopologyResult {
	geometry: BufferGeometryLike;
	before: MeshTopologyReport;
	after: MeshTopologyReport;
	stats: {
		weldedVertices: number;
		removedDegenerates: number;
		flippedFaces: number;
		shellsFlipped: number;
	};
}

export interface QuadLoftProfile {
	shape?: 'circle' | 'oval' | 'roundedRect' | 'polygon';
	radius?: number;
	radiusX?: number;
	radiusZ?: number;
	width?: number;
	depth?: number;
	cornerRadius?: number;
	sides?: number;
	y?: number;
	position?: [ number, number, number ] | Vector3Like;
	rotation?: [ number, number, number ] | EulerLike;
	scale?: number | [ number, number ];
	supportLoop?: boolean;
	points?: ReadonlyArray<[ number, number, number ] | Vector3Like>;
}

export interface QuadLoftOptions {
	radialSegments?: number;
	capStart?: boolean;
	capEnd?: boolean;
	supportLoops?: boolean;
	closed?: boolean;
}

export interface QuadLatheOptions {
	radialSegments?: number;
	supportLoops?: boolean;
	capBottom?: boolean;
	capTop?: boolean;
	phiStart?: number;
	phiLength?: number;
}

export interface QuadExtrudeOptions {
	depth?: number;
	bevelThickness?: number;
	bevelSize?: number;
	bevelSegments?: number;
	center?: boolean;
	uvScale?: number;
}

export interface QuadTubeOptions {
	radius?: number | ( ( t: number ) => number );
	tubularSegments?: number;
	radialSegments?: number;
	closed?: boolean;
	capStart?: boolean;
	capEnd?: boolean;
}

export interface MirrorSymmetryOptions {
	axis?: 'x' | 'y' | 'z';
	clipCenter?: boolean;
	clipTolerance?: number;
	mergeThreshold?: number;
	creaseAngle?: number;
}

export declare function analyzeMeshTopology(
	geometryOrObject: BufferGeometryLike | Object3DLike,
	options?: AnalyzeMeshTopologyOptions
): MeshTopologyReport;
export declare function generateCleanUVs(
	geometry: BufferGeometryLike,
	options?: GenerateCleanUVsOptions
): BufferGeometryLike;
export declare function repairMeshTopology(
	geometry: BufferGeometryLike,
	options?: RepairMeshTopologyOptions
): RepairMeshTopologyResult;
export declare function createQuadSphere( radius?: number, subdivisions?: number ): BufferGeometryLike;
export declare function createQuadLoft(
	profiles: ReadonlyArray<QuadLoftProfile>,
	options?: QuadLoftOptions
): BufferGeometryLike;
export declare function createQuadLathe(
	profile2D: ReadonlyArray<[ number, number ] | { r: number; y: number }>,
	options?: QuadLatheOptions
): BufferGeometryLike;
export declare function createQuadExtrude(
	points2DOrShape: ReadonlyArray<[ number, number ]> | Record<string, unknown>,
	options?: QuadExtrudeOptions
): BufferGeometryLike;
export declare function createQuadTube(
	pointsOrCurve: ReadonlyArray<[ number, number, number ] | Vector3Like> | Record<string, unknown>,
	options?: QuadTubeOptions
): BufferGeometryLike;
export declare function mirrorSymmetryMesh(
	geometry: BufferGeometryLike,
	options?: MirrorSymmetryOptions
): BufferGeometryLike;

// ---------------------------------------------------------------------------
// AgentAssetBuilder (`examples/jsm/scene/AgentAssetBuilder.js`)
// ---------------------------------------------------------------------------

export type StudioAssetTemplateName =
	| 'STUDIO_MICROPHONE'
	| 'DESIGNER_ARMCHAIR'
	| 'CINEMA_CAMERA_PROP'
	| 'ROBOT_MASCOT'
	| 'CERAMIC_VASE_SET';

export interface StudioAssetPartSpec {
	id: string;
	type: 'quadSphere' | 'beveledBox' | 'quadLoft' | 'quadLathe' | 'quadExtrude' | 'quadTube' | 'cylinder' | 'torus';
	params?: Record<string, unknown>;
	modifiers?: ReadonlyArray<Record<string, unknown>>;
	attachTo?: string;
	align?: string;
	offset?: readonly [ number, number, number ];
	position?: readonly [ number, number, number ];
	rotation?: readonly [ number, number, number ];
	rotationDeg?: readonly [ number, number, number ];
	scale?: number | readonly [ number, number, number ];
	mirror?: 'x' | 'y' | 'z';
	material?: string | Record<string, unknown>;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export interface StudioAssetBlueprint {
	name?: string;
	materials?: Record<string, Record<string, unknown>>;
	parts: ReadonlyArray<StudioAssetPartSpec>;
	normalize?: { targetHeight?: number | null; groundToY?: number | null; centerXZ?: boolean };
	audit?: boolean;
}

export interface BuiltStudioAsset {
	root: GroupLike;
	parts: Map<string, MeshLike>;
	materials: Map<string, MaterialLike>;
	bounds: Box3Like;
	topologyReport: {
		passed: boolean;
		overallScore: number;
		overallGrade: 'A+' | 'A' | 'B' | 'C' | 'D' | 'F';
		totalTriangles: number;
		totalVertices: number;
		nonManifoldParts: number;
		parts: Record<string, MeshTopologyReport>;
	};
	dispose(): void;
}

export interface PrepareAI3DAssetOptions extends RepairMeshTopologyOptions {
	targetHeight?: number | null;
	groundToY?: number | null;
	centerXZ?: boolean;
	minRoughness?: number;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export interface PreparedAI3DAsset {
	root: Object3DLike;
	topologyBefore: MeshTopologyReport;
	topologyAfter: MeshTopologyReport;
	bounds: NormalizeAssetResult;
	materialReport: SanitizeStudioMaterialsResult;
	dispose(): void;
}

export declare const STUDIO_ASSET_TEMPLATES: Readonly<Record<StudioAssetTemplateName, StudioAssetBlueprint>>;
export declare function buildStudioAsset(
	blueprintOrTemplate: StudioAssetBlueprint | StudioAssetTemplateName | string,
	options?: { audit?: boolean; normalize?: StudioAssetBlueprint[ 'normalize' ] }
): BuiltStudioAsset;
export declare function prepareAI3DAsset(
	objectOrGeometry: Object3DLike | BufferGeometryLike | { scene: Object3DLike },
	options?: PrepareAI3DAssetOptions
): PreparedAI3DAsset;

// ---------------------------------------------------------------------------
// SDFSculptor (`examples/jsm/scene/SDFSculptor.js`)
// ---------------------------------------------------------------------------

export declare const SDF_OP_STRIDE: 16;

export declare const SDF_PRIMITIVES: Readonly<{
	SPHERE: 0;
	BOX: 1;
	CAPSULE: 2;
	CYLINDER: 3;
	TORUS: 4;
	ELLIPSOID: 5;
	CONE: 6;
	PLANE: 7;
	SHELL_MODIFIER: 8;
}>;

export declare const SDF_COMBINATORS: Readonly<{
	UNION: 0;
	SUBTRACT: 1;
	INTERSECT: 2;
	SMOOTH_UNION: 3;
	SMOOTH_SUBTRACT: 4;
	SMOOTH_INTERSECT: 5;
	CHAMFER_UNION: 6;
	CHAMFER_SUBTRACT: 7;
}>;

export type SDFPresetName = 'SCIFI_HELMET' | 'MODERN_LOUNGE_CHAIR' | 'ORGANIC_ARCH_PAVILION';

export interface SDFWasmBridge {
	sampleGrid?(
		ops: Float32Array,
		opCount: number,
		minX: number,
		minY: number,
		minZ: number,
		maxX: number,
		maxY: number,
		maxZ: number,
		nx: number,
		ny: number,
		nz: number
	): Float32Array | null;
	meshSurfaceNets?(
		ops: Float32Array,
		opCount: number,
		minX: number,
		minY: number,
		minZ: number,
		maxX: number,
		maxY: number,
		maxZ: number,
		nx: number,
		ny: number,
		nz: number
	): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } | null;
}

export interface SDFBuildOptions {
	resolution?: number | [ number, number, number ];
	bounds?: Box3Like | [ number, number, number, number, number, number ] | null;
	padding?: number;
	uvs?: boolean;
	useWasm?: boolean;
}

export interface SDFBuildResult {
	geometry: BufferGeometryLike;
	vertexCount: number;
	triangleCount: number;
	quadCount: number;
	backend: 'wasm' | 'js';
	elapsedMs: number;
	bounds: Box3Like;
	resolution: [ number, number, number ];
}

export declare function setSDFWasmBridge( bridge: SDFWasmBridge | null ): void;
export declare function getSDFWasmBridge(): SDFWasmBridge | null;
export declare function createSDFWasmBridge( exportsOrGetter: unknown ): Required<SDFWasmBridge>;

export declare class SDFSculptor {
	readonly isSDFSculptor: true;
	readonly ops: Array<Record<string, unknown>>;

	constructor();
	static fromJSON( json: Record<string, unknown> | Array<Record<string, unknown>> ): SDFSculptor;

	sphere( params?: Record<string, unknown> ): this;
	box( params?: Record<string, unknown> ): this;
	roundedBox( params?: Record<string, unknown> ): this;
	capsule( params?: Record<string, unknown> ): this;
	cylinder( params?: Record<string, unknown> ): this;
	torus( params?: Record<string, unknown> ): this;
	ellipsoid( params?: Record<string, unknown> ): this;
	cone( params?: Record<string, unknown> ): this;
	plane( params?: Record<string, unknown> ): this;
	shell( thicknessOrParams?: number | Record<string, unknown> ): this;
	clear(): this;
	clone(): SDFSculptor;
	evaluatePoint( x: number, y: number, z: number ): number;
	encodeOps( options?: { padding?: number } ): { ops: Float32Array; opCount: number; autoBounds: Box3Like };
	build( options?: SDFBuildOptions ): SDFBuildResult;
	bakeSDFVolume( options?: { resolution?: number | [ number, number, number ]; bounds?: Box3Like | null; padding?: number } ): {
		texture: Record<string, unknown>;
		data: Float32Array;
		bounds: Box3Like;
		resolution: [ number, number, number ];
		backend: 'wasm' | 'js';
	};
}

export declare const SDF_SCULPT_PRESETS: Readonly<Record<SDFPresetName, Readonly<Record<string, unknown>>>>;
export declare function buildSDFPreset(
	presetName: SDFPresetName | string,
	options?: SDFBuildOptions
): SDFBuildResult & { preset: SDFPresetName; sculptor: SDFSculptor };

// ---------------------------------------------------------------------------
// PCGScatterVolume (`examples/jsm/scene/PCGScatterVolume.js`)
// ---------------------------------------------------------------------------

export interface PCGSpeciesConfig {
	minDistance?: number;
	maxCount?: number;
	priority?: number;
	minSlopeDeg?: number;
	maxSlopeDeg?: number;
	minAltitude?: number;
	maxAltitude?: number;
	scaleRange?: readonly [ number, number ];
	alignToNormal?: number;
	randomYaw?: boolean;
	sinkOffset?: number;
	densityMask?: ( ( x: number, z: number ) => number ) | null;
	noiseDensity?: CreateNoise2DOptions | null;
	avoidSpecies?: ReadonlyArray<{ name: string; radius: number }>;
	preferNearSpecies?: ReadonlyArray<{ name: string; minRadius?: number; maxRadius: number }>;
	scatterInArea?: boolean;
	seedOffset?: number;
	geometry?: BufferGeometryLike | null;
	material?: MaterialLike | null;
	mesh?: MeshLike | null;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export interface PCGPlacementInstance {
	position: Vector3Like;
	quaternion: QuaternionLike;
	scale: Vector3Like;
	normal: Vector3Like;
	matrix: Matrix4Like;
	species: string;
	source: 'scatter' | 'spline';
}

export interface PCGEvaluationResult {
	species: Record<string, PCGPlacementInstance[]>;
	totalCount: number;
	rejected: {
		spline: number;
		corridor: number;
		zone: number;
		slope: number;
		altitude: number;
		avoid: number;
		preferNear: number;
		density: number;
	};
	bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
}

export declare class PCGScatterVolume {
	readonly isPCGScatterVolume: true;
	bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
	seed: number | string;
	terrain: Object3DLike | Record<string, unknown> | null;

	constructor( options?: {
		bounds?: ScatterBounds2D;
		seed?: number | string;
		terrain?: Object3DLike | Record<string, unknown> | null;
		heightFn?: ( ( x: number, z: number ) => number ) | null;
		normalFn?: ( ( x: number, z: number, target: Vector3Like ) => Vector3Like ) | null;
		raycastHeight?: number;
	} );

	addSpecies( name: string, config?: PCGSpeciesConfig ): this;
	excludeSpline(
		curveOrPoints: Record<string, unknown> | ReadonlyArray<Vector3Like | [ number, number, number ]>,
		width?: number,
		options?: { segments?: number; falloff?: number; species?: string[] }
	): this;
	includeAlongSpline(
		speciesName: string,
		curveOrPoints: Record<string, unknown> | ReadonlyArray<Vector3Like | [ number, number, number ]>,
		options?: {
			spacing?: number;
			sideOffset?: number | 'both';
			offset?: number;
			jitter?: number;
			alignToTangent?: boolean;
			yawOffset?: number;
			startOffset?: number;
			endTrim?: number;
			ignoreExclusions?: boolean;
			segments?: number;
		}
	): this;
	excludeCameraCorridor(
		cameraPosOrKeyframes: Vector3Like | [ number, number, number ] | ReadonlyArray<{ position: Vector3Like | [ number, number, number ]; target: Vector3Like | [ number, number, number ] }>,
		targetPosOrRadius?: Vector3Like | [ number, number, number ] | number,
		corridorRadius?: number,
		options?: { cameraClearance?: number; targetClearance?: number; species?: string[] }
	): this;
	excludeZone(
		centerOrBox: Vector3Like | [ number, number, number ] | Box3Like | ScatterBounds2D,
		radius?: number | { species?: string[] },
		options?: { species?: string[] }
	): this;
	sampleSurface( x: number, z: number ): { y: number; normal: Vector3Like; slopeDeg: number };
	evaluate(): PCGEvaluationResult;
	buildInstancedMeshes( evaluatedResult?: PCGEvaluationResult | null ): {
		group: GroupLike;
		meshes: Record<string, Object3DLike>;
		result: PCGEvaluationResult;
	};
}

// ---------------------------------------------------------------------------
// MeshTextureBaker (`examples/jsm/scene/MeshTextureBaker.js`)
// ---------------------------------------------------------------------------

export type SeamlessTexturePresetName =
	| 'PLASTER'
	| 'BRICK_STONE'
	| 'WOOD_PLANKS'
	| 'BRUSHED_METAL'
	| 'CONCRETE'
	| 'FABRIC_WEAVE';

export interface SeamlessTexturePresetConfig {
	readonly id: number;
	readonly name: SeamlessTexturePresetName;
	readonly color: string;
	readonly scale: number;
	readonly normalStrength: number;
}

export declare const SEAMLESS_TEXTURE_PRESETS: Readonly<Record<SeamlessTexturePresetName, SeamlessTexturePresetConfig>>;

export interface BakingWasmBridge {
	bakeMeshAOBentThickness?: (
		positions: Float32Array,
		normals: Float32Array,
		uvs: Float32Array,
		indices: Uint32Array,
		width: number,
		height: number,
		samples: number,
		maxDistance: number,
		bias: number,
		dilationPx: number,
		bakeThickness: boolean
	) => { aoRGBA: Uint8Array; bentRGBA: Uint8Array; thickRGBA: Uint8Array | null; covered: number } | null;
	bakeHighToLowNormal?: (
		lowPos: Float32Array,
		lowNorm: Float32Array,
		lowUv: Float32Array,
		lowIdx: Uint32Array,
		hiPos: Float32Array,
		hiNorm: Float32Array,
		hiIdx: Uint32Array,
		width: number,
		height: number,
		cageOffset: number,
		maxRayDistance: number,
		dilationPx: number
	) => { normalRGBA: Uint8Array; hits: number } | null;
	generateSeamlessPBRMaps?: (
		width: number,
		height: number,
		presetId: number,
		seed: number,
		scale: number,
		normalStrength: number,
		baseR: number,
		baseG: number,
		baseB: number
	) => { albedoRGBA: Uint8Array; normalRGBA: Uint8Array; roughRGBA: Uint8Array; aoRGBA: Uint8Array } | null;
}

export declare function setBakingWasmBridge( bridge: BakingWasmBridge | null ): void;
export declare function getBakingWasmBridge(): BakingWasmBridge | null;

export interface BakeMeshMapsOptions {
	size?: number;
	width?: number;
	height?: number;
	samples?: number;
	maxDistance?: number;
	bias?: number;
	dilation?: number;
	dilationPx?: number;
	bakeThickness?: boolean;
	thickness?: boolean;
	useWasm?: boolean;
}

export interface BakeMeshMapsResult {
	aoMap: TextureLike;
	bentNormalMap: TextureLike;
	thicknessMap: TextureLike | null;
	buffers: {
		aoRGBA: Uint8Array;
		bentRGBA: Uint8Array;
		thickRGBA: Uint8Array | null;
	};
	width: number;
	height: number;
	coveredTexels: number;
	coveragePercent: number;
	backend: 'wasm' | 'js';
	elapsedMs: number;
	applyToMaterial( material: MaterialLike ): MaterialLike;
	dispose(): void;
}

export interface BakeHighToLowNormalOptions {
	size?: number;
	width?: number;
	height?: number;
	cageOffset?: number;
	maxRayDistance?: number;
	dilation?: number;
	dilationPx?: number;
	useWasm?: boolean;
}

export interface BakeHighToLowNormalResult {
	normalMap: TextureLike;
	normalRGBA: Uint8Array;
	width: number;
	height: number;
	hitCount: number;
	backend: 'wasm' | 'js';
	elapsedMs: number;
	applyToMaterial( material: MaterialLike ): MaterialLike;
	dispose(): void;
}

export interface GenerateSeamlessPBRTextureSetOptions {
	size?: number;
	width?: number;
	height?: number;
	seed?: number;
	scale?: number;
	normalStrength?: number;
	color?: ColorRepresentation;
	repeat?: number | readonly [ number, number ];
	useWasm?: boolean;
}

export interface SeamlessPBRTextureSetResult {
	preset: SeamlessTexturePresetName;
	map: TextureLike;
	normalMap: TextureLike;
	roughnessMap: TextureLike;
	aoMap: TextureLike;
	buffers: {
		albedoRGBA: Uint8Array;
		normalRGBA: Uint8Array;
		roughRGBA: Uint8Array;
		aoRGBA: Uint8Array;
	};
	width: number;
	height: number;
	backend: 'wasm' | 'js';
	elapsedMs: number;
	applyToMaterial( material: MaterialLike, options?: { repeat?: number | readonly [ number, number ] } ): MaterialLike;
	dispose(): void;
}

export declare function bakeMeshMaps(
	meshOrGeometry: MeshLike | BufferGeometryLike,
	options?: BakeMeshMapsOptions
): BakeMeshMapsResult;

export declare function bakeHighToLowNormalMap(
	lowPoly: MeshLike | BufferGeometryLike,
	highPoly: MeshLike | BufferGeometryLike,
	options?: BakeHighToLowNormalOptions
): BakeHighToLowNormalResult;

export declare function generateSeamlessPBRTextureSet(
	presetName?: SeamlessTexturePresetName | string,
	options?: GenerateSeamlessPBRTextureSetOptions
): SeamlessPBRTextureSetResult;

// ---------------------------------------------------------------------------
// VideoPlateClip (`examples/jsm/scene/VideoPlateClip.js`)
// ---------------------------------------------------------------------------

export type VelocityModeName = 'NORMAL' | 'BEAT_RAMP' | 'AMV_SNAP' | 'SLOW_MO' | 'HALF_TIME' | 'PULSE_FREEZE';

export interface VelocityModeConfig {
	readonly name: VelocityModeName;
	readonly baseSpeed: number;
	readonly beatBoost: number;
	readonly dropBoost: number;
}

export declare const VELOCITY_MODES: Readonly<Record<VelocityModeName, VelocityModeConfig>>;

export interface VelocitySourceTimeOptions {
	velocityMode?: VelocityModeName | string;
	bpm?: number;
	trimStart?: number;
	clipDuration?: number;
	wrapMode?: 'loop' | 'ping-pong' | 'clamp';
}

export declare function computeVelocitySourceTime(
	localTime: number,
	options?: VelocitySourceTimeOptions
): number;

export interface VideoClipDescriptor {
	id?: string;
	src?: string;
	fps?: number;
	duration?: number;
	frameCount?: number;
	trimStart?: number;
	wrapMode?: 'loop' | 'ping-pong' | 'clamp';
	velocityMode?: VelocityModeName | string;
	matteClipId?: string | null;
	matteFormat?: 'png' | 'jpg' | string;
	matteSrc?: string;
	format?: 'jpg' | 'png' | string;
}

export declare function resolveClipFrame(
	clip: VideoClipDescriptor,
	localTime: number,
	bpm?: number
): { sourceTime: number; frameIndex: number };

export declare function synthesizeProceduralPlateRGBA(
	width: number,
	height: number,
	timeSeconds: number,
	beatState?: Record<string, unknown> | null,
	variant?: number
): Uint8Array;

export interface VideoPlateClipOptions {
	width?: number;
	height?: number;
	fit?: 'cover' | 'contain';
	zBackground?: number;
	zForeground?: number;
	beatZoomAmount?: number;
	dimBackground?: number;
	frameLoader?: ( ( clipId: string, frameIndex: number ) => Promise<unknown> | unknown ) | null;
	maxCacheEntries?: number;
}

export declare class VideoPlateClip implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isVideoPlateClip: true;
	name: string;
	type: 'VideoPlateClip' | string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	plateWidth: number;
	plateHeight: number;
	fit: 'cover' | 'contain';
	beatZoomAmount: number;
	dimBackground: number;
	backgroundMaterial: MaterialLike;
	backgroundMesh: MeshLike;
	foregroundMaterial: MaterialLike;
	foregroundMesh: MeshLike;

	constructor( options?: VideoPlateClipOptions );

	setFrame( frameSource: unknown, matteSource?: unknown ): this;
	loadClipFrame( clipId: string, frameIndex: number, matteClipId?: string | null ): Promise<this>;
	evaluate(
		beatState?: Record<string, unknown> | null,
		options?: { zoomBoost?: number; panX?: number; panY?: number; dim?: number }
	): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// MusicVideoComposer (`examples/jsm/scene/MusicVideoComposer.js`)
// ---------------------------------------------------------------------------

export type MusicVideoCutMode = 'ENERGY_ADAPTIVE' | 'EVERY_BAR' | 'EVERY_2_BARS' | 'EVERY_BEAT' | 'DROP_STACCATO';

export declare const CUT_MODES: ReadonlyArray<MusicVideoCutMode>;

export interface PlannedBeatCut {
	index: number;
	clipId: string;
	clip: VideoClipDescriptor;
	start: number;
	end: number;
	barIndex: number;
	section: string;
	isDropCut: boolean;
	velocityMode: string;
	flashStrength: number;
	zoomBoost: number;
}

export declare function planBeatSyncedEdit(
	beatGrid: Record<string, unknown>,
	clips: ReadonlyArray<VideoClipDescriptor>,
	options?: { cutMode?: MusicVideoCutMode | string; duration?: number; defaultVelocity?: VelocityModeName | string }
): PlannedBeatCut[];

export interface MusicVideoRecipe {
	title?: string;
	format?: LyricFormatPresetName | string | null;
	width?: number;
	height?: number;
	fps?: number;
	duration?: number | null;
	bpm?: number | null;
	style?: string;
	styleOverrides?: Record<string, unknown>;
	environment?: string;
	placement?: string | null;
	world3DTheme?: World3DThemeName | string | null;
	planarCorners?: ReadonlyArray<readonly [ number, number ]> | null;
	envOptions?: Record<string, unknown>;
	cutMode?: MusicVideoCutMode | string;
	velocityMode?: VelocityModeName | string;
	fxPreset?: string;
	fx?: Record<string, unknown>;
	visualizer?: string | false | Record<string, unknown> | null;
	dimBackground?: number;
	beatZoomAmount?: number;
	textBehindSubject?: boolean;
	artistTag?: string;
	palette?: ScenePaletteResult | Record<string, unknown> | null;
	clips?: VideoClipDescriptor[];
	cameraTracks?: Record<string, CameraMotionTrack | Record<string, unknown>> | null;
	lyrics?: unknown;
	audio?: string | { src?: string } | null;
	beatGrid?: Record<string, unknown> | null;
	clipServerUrl?: string;
}

export interface MusicVideoRecipeValidation {
	valid: boolean;
	errors: string[];
	warnings: string[];
	normalized: Required<Pick<MusicVideoRecipe, 'title' | 'width' | 'height' | 'fps' | 'style' | 'cutMode' | 'velocityMode' | 'fxPreset'>> & MusicVideoRecipe | null;
}

export declare function validateMusicVideoRecipe( recipe: unknown ): MusicVideoRecipeValidation;

export interface CompiledMusicVideo {
	recipe: MusicVideoRecipe;
	isEnvironmental: boolean;
	isWorld3D: boolean;
	isDualLayerAmv: boolean;
	scene: Object3DLike;
	camera: CameraLike;
	videoScene: Object3DLike;
	videoCamera: CameraLike;
	lyricScene: Object3DLike;
	lyricCamera: CameraLike;
	world3D: LyricWorld3DStage | null;
	beatGrid: Record<string, unknown>;
	cuts: PlannedBeatCut[];
	videoPlate: VideoPlateClip | null;
	diegeticLyric: Object3DLike | null;
	lyricDirector: Object3DLike;
	bgLyricDirector: Object3DLike | null;
	fgLyricDirector: Object3DLike | null;
	visualizer: Object3DLike | null;
	cameraTracks: Record<string, CameraMotionTrack>;
	duration: number;
	totalFrames: number;
	setStyle( styleName: string, overrides?: Record<string, unknown> ): void;
	applyScenePalette( palette: ScenePaletteResult | Record<string, unknown> ): void;
	evaluateTime( timeSeconds: number ): Record<string, unknown>;
	evaluateFrame( frameIndex: number ): Record<string, unknown>;
	prepareFrameAsync( frameIndex: number ): Promise<Record<string, unknown>>;
	dispose(): void;
}

export declare function compileMusicVideo(
	recipeJson: MusicVideoRecipe,
	options?: {
		beatGrid?: Record<string, unknown> | null;
		audioDriver?: Record<string, unknown> | null;
		pcm?: Float32Array;
		sampleRate?: number;
		frameLoader?: ( ( clipId: string, frameIndex: number ) => Promise<unknown> | unknown ) | null;
		proceduralFallback?: boolean;
	}
): CompiledMusicVideo;

// ---------------------------------------------------------------------------
// VideoMotionTracker (`examples/jsm/scene/VideoMotionTracker.js`)
// ---------------------------------------------------------------------------

export interface FrameMotionDelta {
	dx: number;
	dy: number;
	scale: number;
	rot: number;
	inliers: number;
	tracked: number;
	confidence: number;
	meanFlowPx: number;
	backend: 'wasm' | 'js';
}

export type TrackerWasmBridgeFn = (
	prevRGBA: Uint8Array | Uint8ClampedArray,
	currRGBA: Uint8Array | Uint8ClampedArray,
	width: number,
	height: number,
	maxFeatures?: number
) => Omit<FrameMotionDelta, 'backend'> | null;

export declare function setTrackerWasmBridge( bridge: TrackerWasmBridgeFn | null ): void;
export declare function getTrackerWasmBridge(): TrackerWasmBridgeFn | null;

export declare function trackFrameMotion(
	prevRGBA: Uint8Array | Uint8ClampedArray,
	currRGBA: Uint8Array | Uint8ClampedArray,
	width: number,
	height: number,
	options?: { maxFeatures?: number; useWasm?: boolean }
): FrameMotionDelta;

export interface CameraMotionFrameSample {
	frame: number;
	dx: number;
	dy: number;
	scale: number;
	rot: number;
	cumX: number;
	cumY: number;
	cumScale: number;
	cumRot: number;
	confidence: number;
}

export declare class CameraMotionTrack {
	readonly isCameraMotionTrack: true;
	fps: number;
	backend: string;
	frames: CameraMotionFrameSample[];

	constructor( data?: { fps?: number; backend?: string; frames?: CameraMotionFrameSample[] } );

	static fromDeltas(
		deltas: ReadonlyArray<Partial<FrameMotionDelta>>,
		options?: { fps?: number; smoothing?: number; backend?: string }
	): CameraMotionTrack;
	static fromFrameSequence(
		rgbaFrames: ReadonlyArray<Uint8Array | Uint8ClampedArray>,
		width: number,
		height: number,
		options?: { fps?: number; maxFeatures?: number; smoothing?: number; useWasm?: boolean }
	): CameraMotionTrack;
	static fromJSON( json: string | Record<string, unknown> ): CameraMotionTrack;

	sampleRelative(
		frameIndex: number,
		anchorFrame?: number,
		options?: { maxOffset?: number; minScale?: number; maxScale?: number }
	): { offsetX: number; offsetY: number; scale: number; rot: number; confidence: number };
	toJSON(): { fps: number; backend: string; frames: CameraMotionFrameSample[] };
}

export interface SubjectMatteResult {
	matteRGBA: Uint8Array;
	width: number;
	height: number;
	foregroundPixels: number;
	foregroundCoverage: number;
	backend: 'wasm' | 'js';
}

export declare function extractSubjectMatte(
	currRGBA: Uint8Array | Uint8ClampedArray,
	prevRGBA: Uint8Array | Uint8ClampedArray | null,
	width: number,
	height: number,
	options?: { sensitivity?: number; useWasm?: boolean }
): SubjectMatteResult;

export interface ScenePaletteResult {
	dominant: [ number, number, number ];
	primaryAccent: [ number, number, number ];
	secondaryAccent: [ number, number, number ];
	ink: [ number, number, number ];
	dominantHex: string;
	primaryAccentHex: string;
	secondaryAccentHex: string;
	inkHex: string;
	meanLuma: number;
	backend: 'js';
}

export declare function extractScenePalette(
	rgba: Uint8Array | Uint8ClampedArray,
	width: number,
	height: number
): ScenePaletteResult;

// ---------------------------------------------------------------------------
// LyricWorld3DStage (`examples/jsm/scene/LyricWorld3DStage.js`)
// ---------------------------------------------------------------------------

export type World3DThemeName =
	| 'NEON_TUNNEL'
	| 'CELESTIAL_ATLAS'
	| 'ARCHITECTURAL_HALL'
	| 'CYBER_RAIN_ROOFTOP';

export interface World3DThemeConfig {
	readonly id: World3DThemeName;
	readonly label: string;
	readonly bgColor: string;
	readonly fogColor: string;
	readonly fogDensity: number;
	readonly primaryHex: string;
	readonly secondaryHex: string;
	readonly textHex: string;
	readonly floorHex: string;
	readonly ambientIntensity: number;
	readonly archCount: number;
	readonly stationSpacing: number;
	readonly hasReflectiveFloor: boolean;
}

export declare const WORLD_3D_THEMES: Readonly<Record<World3DThemeName, World3DThemeConfig>>;

export interface LyricWorld3DStageOptions {
	theme?: World3DThemeName | string;
	lyrics?: unknown;
	beatGrid?: Record<string, unknown> | null;
	aspect?: number;
	duration?: number;
	palette?: ScenePaletteResult | Record<string, unknown> | null;
}

export declare class LyricWorld3DStage implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isLyricWorld3DStage: true;
	name: string;
	type: 'LyricWorld3DStage' | string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	quaternion: QuaternionLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	themeName: World3DThemeName;
	theme: World3DThemeConfig;
	beatGrid: Record<string, unknown> | null;
	duration: number;
	aspect: number;
	cues: Array<Record<string, unknown>>;
	scene: Object3DLike;
	camera: CameraLike;

	constructor( options?: LyricWorld3DStageOptions );

	applyScenePalette( palette: ScenePaletteResult | Record<string, unknown> ): this;
	evaluate(
		timeSeconds: number,
		beatState?: Record<string, unknown> | null
	): {
		time: number;
		theme: World3DThemeName;
		activeCueIndex: number;
		activeCue: Record<string, unknown> | null;
		cameraPosition: [ number, number, number ];
	};
	dispose(): void;
}

// ---------------------------------------------------------------------------
// LyricFormatTemplates (`examples/jsm/scene/LyricFormatTemplates.js`)
// ---------------------------------------------------------------------------

export type LyricFormatPresetName =
	| 'AMV_KHANTRAST'
	| 'TRACKED_WORLD'
	| 'WORLD_3D_FLYTHROUGH'
	| 'SCRAPBOOK_COLLAGE'
	| 'PRACTICAL_RAIN_GLASS'
	| 'VIRAL_VELOCITY'
	| 'KINETIC_CHOREOGRAPHY'
	| 'MOOD_LOOP_LOFI'
	| 'COMIC_MANGA_STORY';

export interface LyricFormatPresetConfig {
	readonly id: LyricFormatPresetName;
	readonly label: string;
	readonly description: string;
	readonly mode: 'FOOTAGE' | 'ENVIRONMENTAL' | 'WORLD_3D';
	readonly environment: string;
	readonly placement: string | null;
	readonly world3DTheme: World3DThemeName | null;
	readonly style: string;
	readonly fxPreset: string;
	readonly cutMode: MusicVideoCutMode;
	readonly velocityMode: VelocityModeName;
	readonly visualizer: false | Readonly<{ mode: string; barCount?: number }>;
	readonly dimBackground: number;
	readonly beatZoomAmount: number;
	readonly textBehindSubject: boolean;
	readonly autoMatte: boolean;
	readonly autoPalette: boolean;
	readonly trackCamera: boolean;
}

export declare const LYRIC_FORMAT_PRESETS: Readonly<Record<LyricFormatPresetName, LyricFormatPresetConfig>>;

export declare function resolveAspectPreset(
	aspect?: string
): { width: number; height: number; aspect: string };

export declare function createFormatRecipe(
	formatName: LyricFormatPresetName | string,
	inputs?: MusicVideoRecipe & { aspect?: string }
): MusicVideoRecipe;

// ---------------------------------------------------------------------------
// BotanicalTreeBuilder (`examples/jsm/scene/BotanicalTreeBuilder.js`)
// ---------------------------------------------------------------------------

export type BotanicalTreePresetName =
	| 'OAK_HERO'
	| 'CHERRY_BLOSSOM'
	| 'PINE_ALPINE'
	| 'WEEPING_WILLOW'
	| 'PALM_COASTAL';

export interface BotanicalTreePresetConfig {
	readonly id: BotanicalTreePresetName;
	readonly label: string;
	readonly trunkHeight: number;
	readonly trunkRadius: number;
	readonly levels: number;
	readonly [ key: string ]: unknown;
}

export declare const BOTANICAL_TREE_PRESETS: Readonly<Record<BotanicalTreePresetName, BotanicalTreePresetConfig>>;

export interface BotanicalTreeOptions {
	preset?: BotanicalTreePresetName | string;
	seed?: number;
	scale?: number;
	trunkHeight?: number;
	trunkRadius?: number;
	levels?: number;
	leafCount?: number;
	barkColor?: ColorRepresentation;
	leafColor?: ColorRepresentation;
	leafColorAccent?: ColorRepresentation;
	castShadow?: boolean;
	receiveShadow?: boolean;
	windStrength?: number;
}

export interface BotanicalTreeHandle extends GroupLike {
	readonly isBotanicalTree: true;
	preset: BotanicalTreePresetName | string;
	trunkMesh: MeshLike;
	foliageMesh: InstancedMeshLike | null;
	stats: {
		preset: string;
		seed: number;
		branchCount: number;
		trunkVertexCount: number;
		trunkTriangleCount: number;
		leafInstanceCount: number;
		totalInstancedTriangles: number;
		height: number;
		canopyRadius: number;
	};
	evaluate( timeSeconds?: number, windOptions?: { strength?: number; direction?: SceneVec3Input } ): this;
	dispose(): void;
}

export declare function buildBotanicalTree(
	presetOrOptions?: BotanicalTreePresetName | string | BotanicalTreeOptions,
	overrides?: BotanicalTreeOptions
): BotanicalTreeHandle;

// ---------------------------------------------------------------------------
// ColorMatcher (`examples/jsm/scene/ColorMatcher.js`)
// ---------------------------------------------------------------------------

export type ColorMatchWasmBridgeFn = (
	srcRGBA: Uint8Array | Uint8ClampedArray,
	targetStats6: Float32Array,
	width: number,
	height: number,
	strength: number,
	sourceStats6: Float64Array
) => Uint8Array | null;

export declare function setColorMatchWasmBridge( fn: ColorMatchWasmBridgeFn | null ): void;
export declare function getColorMatchWasmBridge(): ColorMatchWasmBridgeFn | null;

export interface FrameColorStats {
	meanL: number;
	meanA: number;
	meanB: number;
	stdL: number;
	stdA: number;
	stdB: number;
}

export declare function computeColorStats(
	rgba: Uint8Array | Uint8ClampedArray,
	width: number,
	height: number
): FrameColorStats;

export interface MatchFrameColorOptions {
	strength?: number;
	useWasm?: boolean;
}

export interface MatchFrameColorResult {
	rgba: Uint8Array;
	backend: 'wasm' | 'js' | string;
	sourceStats: FrameColorStats;
	targetStats: FrameColorStats;
}

export declare function matchFrameColor(
	srcRGBA: Uint8Array | Uint8ClampedArray,
	refStatsOrRGBA: FrameColorStats | Uint8Array | Uint8ClampedArray | { rgba: Uint8Array | Uint8ClampedArray; width?: number; height?: number },
	width: number,
	height: number,
	options?: MatchFrameColorOptions
): MatchFrameColorResult;

// ---------------------------------------------------------------------------
// GaussianSplatCloud (`examples/jsm/scene/GaussianSplatCloud.js`)
// ---------------------------------------------------------------------------

export type SplatSortWasmBridgeFn = (
	positions: Float32Array,
	count: number,
	camX: number,
	camY: number,
	camZ: number,
	fwdX: number,
	fwdY: number,
	fwdZ: number,
	order?: Uint32Array
) => Uint32Array | null;

export declare function setSplatSortWasmBridge( fn: SplatSortWasmBridgeFn | null ): void;
export declare function getSplatSortWasmBridge(): SplatSortWasmBridgeFn | null;

export interface GaussianSplatData {
	count: number;
	positions: Float32Array;
	scales: Float32Array;
	rotations: Float32Array;
	colors: Float32Array;
	opacities: Float32Array;
}

export declare function parseSplatBuffer( arrayBuffer: ArrayBuffer | ArrayBufferView ): GaussianSplatData;
export declare function parseGaussianPly( arrayBufferOrText: ArrayBuffer | ArrayBufferView | string ): GaussianSplatData;

export interface ProceduralSplatSceneOptions {
	preset?: 'NEON_GARDEN' | 'STUDIO_SCULPTURE' | 'CRYSTAL_CAVERN' | string;
	count?: number;
	seed?: number;
	radius?: number;
}

export declare function createProceduralSplatScene( options?: ProceduralSplatSceneOptions ): GaussianSplatData;

export declare function sortSplatsByDepth(
	positions: Float32Array,
	count: number,
	cameraPos: Vector3Like | readonly [ number, number, number ],
	cameraForward: Vector3Like | readonly [ number, number, number ],
	options?: {
		useWasm?: boolean;
		scratch?: { order?: Uint32Array; depths?: Float32Array; keys?: Uint32Array; tmpOrder?: Uint32Array } | null;
	}
): { order: Uint32Array; backend: 'wasm' | 'js' | string };

export interface GaussianSplatCloudOptions {
	splatScale?: number;
	opacityScale?: number;
	minOpacity?: number;
	maxSplatSize?: number;
	alphaTest?: number;
	depthWrite?: boolean;
	additive?: boolean;
	useWasm?: boolean;
	turntableSpeed?: number;
}

export declare class GaussianSplatCloud implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isGaussianSplatCloud: true;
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
	readonly count: number;
	splatScale: number;
	opacityScale: number;
	minOpacity: number;
	maxSplatSize: number;
	useWasm: boolean;
	turntableSpeed: number;
	readonly instancedMesh: InstancedMeshLike | null;

	constructor( splatData?: GaussianSplatData | null, options?: GaussianSplatCloudOptions );

	setSplatData( data: GaussianSplatData ): this;
	updateForCamera( camera: CameraLike ): { count: number; backend: 'wasm' | 'js' | string };
	evaluate( timeSeconds: number, camera?: CameraLike | null ): this;
	getBounds( target?: Box3Like ): Box3Like;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// DepthParallaxStage (`examples/jsm/scene/DepthParallaxStage.js`)
// ---------------------------------------------------------------------------

export type ParallaxCameraMoveName =
	| 'DOLLY_PUSH'
	| 'ORBIT_ARC'
	| 'CRANE_RISE'
	| 'KEN_BURNS_DRIFT'
	| 'VERTIGO_PULL';

export declare const PARALLAX_CAMERA_MOVES: Readonly<Record<ParallaxCameraMoveName, ParallaxCameraMoveName>>;

export declare function synthesizeProceduralDepthMap(
	width: number,
	height: number,
	mode?: 'PORTRAIT_CENTER' | 'CORRIDOR_TUNNEL' | 'LANDSCAPE_HORIZON' | string
): Uint8Array;

export interface DepthParallaxStageOptions {
	colorSource?: TextureLike | Record<string, unknown> | null;
	depthSource?: TextureLike | Float32Array | Uint8Array | { data: Float32Array | Uint8Array; width: number; height: number } | null;
	width?: number;
	height?: number;
	aspect?: number;
	segmentsX?: number;
	segmentsY?: number;
	depthScale?: number;
	move?: ParallaxCameraMoveName | string;
	duration?: number;
	amplitude?: number;
	fov?: number;
	edgeSafeMargin?: number;
}

export declare class DepthParallaxStage implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isDepthParallaxStage: true;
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
	mesh: MeshLike;
	camera: CameraLike;
	move: ParallaxCameraMoveName | string;
	depthScale: number;

	constructor( options?: DepthParallaxStageOptions );

	setColorSource( colorSource: TextureLike | Record<string, unknown> ): this;
	setDepthMap( depthSource: TextureLike | Float32Array | Uint8Array | { data: Float32Array | Uint8Array; width: number; height: number } ): this;
	setMove( move: ParallaxCameraMoveName | string ): this;
	getCamera(): CameraLike;
	evaluate( timeSeconds: number, targetCamera?: CameraLike | null ): { time: number; progress: number; move: string; cameraPosition: [ number, number, number ] };
	dispose(): void;
}

// ---------------------------------------------------------------------------
// WorldKitLibrary (`examples/jsm/scene/WorldKitLibrary.js`)
// ---------------------------------------------------------------------------

export type WorldKitThemeName =
	| 'VOXEL_BLOCK'
	| 'FANTASY_MEDIEVAL'
	| 'SCIFI_CORRIDOR'
	| 'MODERN_STUDIO';

export declare const WORLD_KIT_THEMES: Readonly<Record<WorldKitThemeName, ReadonlyArray<string>>>;

export interface WorldKitPropOptions {
	scale?: number;
	color?: ColorRepresentation;
	accentColor?: ColorRepresentation;
	seed?: number;
	castShadow?: boolean;
	receiveShadow?: boolean;
}

export declare function buildVoxelProp( type: string, options?: WorldKitPropOptions ): GroupLike;
export declare function buildFantasyProp( type: string, options?: WorldKitPropOptions ): GroupLike;
export declare function buildSciFiProp( type: string, options?: WorldKitPropOptions ): GroupLike;
export declare function buildStudioEquipProp( type: string, options?: WorldKitPropOptions ): GroupLike;
export declare function buildWorldKitProp( theme: WorldKitThemeName | string, type: string, options?: WorldKitPropOptions ): GroupLike;
export declare function listWorldKitProps( theme?: WorldKitThemeName | string ): string[] | Record<string, string[]>;

// ---------------------------------------------------------------------------
// SmartMaterialBaker (`examples/jsm/scene/SmartMaterialBaker.js`)
// ---------------------------------------------------------------------------

export type SmartMaterialPresetName =
	| 'PAINTED_CHIPPED_METAL'
	| 'WEATHERED_BRICK_MOSS'
	| 'RUSTED_INDUSTRIAL_STEEL'
	| 'DUSTY_ANCIENT_STONE'
	| 'SCUFFED_PLASTIC_PROP'
	| 'MOSSY_WOOD_PLANK';

export interface SmartMaterialPresetConfig {
	readonly id: SmartMaterialPresetName;
	readonly label: string;
	readonly baseColor: readonly [ number, number, number ];
	readonly edgeWearColor: readonly [ number, number, number ];
	readonly dirtColor: readonly [ number, number, number ];
	readonly baseRoughness: number;
	readonly baseMetalness: number;
	readonly [ key: string ]: unknown;
}

export declare const SMART_MATERIAL_PRESETS: Readonly<Record<SmartMaterialPresetName, SmartMaterialPresetConfig>>;

export type SmartMaterialWasmBridgeFn = (
	width: number,
	height: number,
	aoRGBA: Uint8Array | null,
	curvRGBA: Uint8Array | null,
	params21: Float32Array,
	seed: number
) => {
	albedoRGBA: Uint8Array;
	roughRGBA: Uint8Array;
	metalRGBA: Uint8Array;
	ormRGBA: Uint8Array;
} | null;

export declare function setSmartMaterialWasmBridge( fn: SmartMaterialWasmBridgeFn | null ): void;
export declare function getSmartMaterialWasmBridge(): SmartMaterialWasmBridgeFn | null;

export interface BakeSmartMaterialOptions {
	preset?: SmartMaterialPresetName | string;
	width?: number;
	height?: number;
	aoRGBA?: Uint8Array | Uint8ClampedArray | null;
	curvRGBA?: Uint8Array | Uint8ClampedArray | null;
	seed?: number;
	edgeWearStrength?: number;
	dirtStrength?: number;
	grungeStrength?: number;
	heightLayerStrength?: number;
	useWasm?: boolean;
	overrides?: Record<string, unknown>;
}

export interface BakedSmartMaterialResult {
	width: number;
	height: number;
	preset: SmartMaterialPresetName | string;
	backend: 'wasm' | 'js' | string;
	albedoRGBA: Uint8Array;
	roughRGBA: Uint8Array;
	metalRGBA: Uint8Array;
	ormRGBA: Uint8Array;
	albedoTexture: TextureLike;
	roughTexture: TextureLike;
	metalTexture: TextureLike;
	ormTexture: TextureLike;
	dispose(): void;
}

export declare function bakeSmartMaterialMaps( options?: BakeSmartMaterialOptions ): BakedSmartMaterialResult;

export declare function applySmartMaterialToMesh(
	mesh: MeshLike,
	presetName?: SmartMaterialPresetName | string,
	options?: BakeSmartMaterialOptions & { bakeMeshAO?: boolean; aoSamples?: number }
): { material: MaterialLike; maps: BakedSmartMaterialResult; dispose(): void };

// ---------------------------------------------------------------------------
// StudioDecalProjector (`examples/jsm/scene/StudioDecalProjector.js`)
// ---------------------------------------------------------------------------

export type DecalPresetName =
	| 'GRAFFITI_TAG'
	| 'SCORCH_BLAST'
	| 'WALL_CRACK'
	| 'MUD_SPLATTER'
	| 'WARNING_STRIPE'
	| 'FOOTPRINT_PAIR'
	| 'NEON_POSTER';

export interface DecalPresetConfig {
	readonly id: DecalPresetName;
	readonly label: string;
	readonly primaryColor: readonly [ number, number, number ];
	readonly secondaryColor: readonly [ number, number, number ];
	readonly roughness: number;
	readonly [ key: string ]: unknown;
}

export declare const DECAL_PRESETS: Readonly<Record<DecalPresetName, DecalPresetConfig>>;

export interface CreateDecalTextureOptions {
	size?: number;
	seed?: number;
	text?: string;
	primaryColor?: ColorRepresentation | readonly [ number, number, number ];
	secondaryColor?: ColorRepresentation | readonly [ number, number, number ];
}

export declare function createDecalTexture(
	presetName?: DecalPresetName | string,
	options?: CreateDecalTextureOptions
): TextureLike & { image: { data: Uint8Array; width: number; height: number } };

export interface StampDecalOptions extends CreateDecalTextureOptions {
	preset?: DecalPresetName | string;
	targetMesh?: MeshLike | null;
	position?: SceneVec3Input;
	normal?: SceneVec3Input;
	size?: number;
	width?: number;
	height?: number;
	depth?: number;
	rotation?: number;
	opacity?: number;
	roughness?: number;
	metalness?: number;
	emissiveIntensity?: number;
	polygonOffsetFactor?: number;
	texture?: TextureLike | null;
}

export declare class StudioDecalProjector implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isStudioDecalProjector: true;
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
	decals: MeshLike[];

	constructor( options?: { defaultTarget?: MeshLike | null; maxDecals?: number } );

	stampDecal( options?: StampDecalOptions ): MeshLike;
	stampAlongPath( points: ReadonlyArray<SceneVec3Input>, options?: StampDecalOptions & { spacing?: number; alternateFlip?: boolean } ): MeshLike[];
	clear(): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// MicroDetailPBR (`examples/jsm/scene/MicroDetailPBR.js`)
// ---------------------------------------------------------------------------

export type MicroPBRPresetName =
	| 'TRAVERTINE_ASHLAR'
	| 'BOARD_FORMED_CONCRETE'
	| 'BRUSHED_TITANIUM'
	| 'CARBON_FIBER_TWILL'
	| 'DARK_WALNUT_WOOD'
	| 'HAMMERED_ANTIQUE_BRONZE';

export declare const MICRO_PBR_PRESETS: Readonly<Record<MicroPBRPresetName, Readonly<{ id: number; name: MicroPBRPresetName; ptProcedural: number; [ key: string ]: unknown }>>>;

export type MicroPBRWasmBridge =
	| ( ( presetId: number, width: number, height: number, seed: number, detailScale: number, normalStrength: number ) => { albedoRGBA: Uint8Array; normalRGBA: Uint8Array; roughnessRGBA: Uint8Array; aoRGBA: Uint8Array } | null )
	| { synthesizeMicroPBR?: ( ...args: unknown[] ) => unknown; synthesize_micro_pbr?: ( ...args: unknown[] ) => unknown };

export declare function setMicroPBRWasmBridge( bridge: MicroPBRWasmBridge | null | undefined ): void;
export declare function getMicroPBRWasmBridge(): MicroPBRWasmBridge | null;

export interface SynthesizeMicroPBRMapsOptions {
	width?: number;
	height?: number;
	seed?: number;
	detailScale?: number;
	normalStrength?: number;
}

export interface SynthesizedMicroPBRMaps {
	preset: MicroPBRPresetName;
	presetId: number;
	ptProcedural: number;
	width: number;
	height: number;
	seed: number;
	detailScale: number;
	normalStrength: number;
	backend: 'wasm' | 'js' | string;
	elapsedMs: number;
	map: TextureLike;
	normalMap: TextureLike;
	roughnessMap: TextureLike;
	aoMap: TextureLike;
	buffers: {
		albedoRGBA: Uint8Array;
		normalRGBA: Uint8Array;
		roughnessRGBA: Uint8Array;
		aoRGBA: Uint8Array;
	};
	dispose(): void;
}

export declare function synthesizeMicroPBRMaps(
	presetName?: MicroPBRPresetName | string,
	options?: SynthesizeMicroPBRMapsOptions
): SynthesizedMicroPBRMaps;

export interface CreateMicroPBRMaterialOptions extends SynthesizeMicroPBRMapsOptions {
	repeat?: number | readonly [ number, number ];
	normalScale?: number;
	aoMapIntensity?: number;
	roughness?: number;
	metalness?: number;
	clearcoat?: number;
	clearcoatRoughness?: number;
	envMapIntensity?: number;
}

export declare function createMicroPBRMaterial(
	presetName?: MicroPBRPresetName | string,
	options?: CreateMicroPBRMaterialOptions
): MaterialLike & { dispose(): void; userData: Record<string, unknown> };

// ---------------------------------------------------------------------------
// ModernArchitectureKit (`examples/jsm/scene/ModernArchitectureKit.js`)
// ---------------------------------------------------------------------------

export declare const MODERN_ARCH_CATALOG: Readonly<Record<string, Readonly<Record<string, unknown>>>>;

export interface ModernArchGroup extends GroupLike {
	dispose(): void;
	setKineticTime?: ( timeSeconds: number ) => void;
}

export declare function buildBrutalistGalleryPavilion( options?: Record<string, unknown> ): ModernArchGroup;
export declare function buildOpticalCrystalStillLife( options?: Record<string, unknown> ): ModernArchGroup;
export declare function buildKineticStudioSculpture( options?: Record<string, unknown> ): ModernArchGroup;
export declare function buildIndustrialForgeHearth( options?: Record<string, unknown> ): ModernArchGroup;

// ---------------------------------------------------------------------------
// SceneDiagnostics (`examples/jsm/scene/SceneDiagnostics.js`)
// ---------------------------------------------------------------------------

export type DiagnosticSeverity =
	| 'CLEAR'
	| 'PARTIAL_OCCLUSION'
	| 'BLOCKED'
	| 'LENS_INSIDE_GEOMETRY'
	| 'GRAZING'
	| 'PHASING'
	| 'DEEP_EMBED';

export declare const DIAGNOSTIC_SEVERITY: Readonly<Record<DiagnosticSeverity, DiagnosticSeverity>>;

export declare function trianglesIntersect3D(
	a0: SceneVec3Input,
	a1: SceneVec3Input,
	a2: SceneVec3Input,
	b0: SceneVec3Input,
	b1: SceneVec3Input,
	b2: SceneVec3Input,
	eps?: number
): boolean;

export interface CameraBlockerEntry {
	name: string;
	uuid: string;
	object: Object3DLike;
	minDistance: number;
	hitPoint: [ number, number, number ];
	occludedRays: number;
	coverageFraction: number;
}

export interface CameraBlockageReport {
	blocked: boolean;
	lensInsideSolid: boolean;
	lensClearance: number;
	occludedFraction: number;
	clearRayCount: number;
	blockedRayCount: number;
	totalRays: number;
	severity: DiagnosticSeverity;
	blockers: CameraBlockerEntry[];
	rays: Array<{
		origin: [ number, number, number ];
		target: [ number, number, number ];
		blocked: boolean;
		hitDistance: number | null;
		blockerName: string | null;
		hitPoint: [ number, number, number ] | null;
	}>;
	suggestedFix: string;
	summary: string;
}

export interface PhasingPairEntry {
	nameA: string;
	nameB: string;
	uuidA: string;
	uuidB: string;
	objectA: Object3DLike;
	objectB: Object3DLike;
	intersectionCount: number;
	penetrationDepth: number;
	contactCenter: [ number, number, number ];
	separationNormal: [ number, number, number ];
	severity: DiagnosticSeverity;
}

export interface FloorSinkingEntry {
	name: string;
	uuid: string;
	object: Object3DLike;
	lowestY: number;
	floorY: number;
	sinkDepth: number;
}

export interface MeshPhasingReport {
	hasPhasing: boolean;
	pairCount: number;
	floorSinkCount: number;
	pairs: PhasingPairEntry[];
	floorSinking: FloorSinkingEntry[];
	summary: string;
}

export declare function detectCameraBlockage(
	scene: Object3DLike,
	camera: Object3DLike,
	targetOrSubjects?: Object3DLike | Object3DLike[] | SceneVec3Input | null,
	options?: Record<string, unknown>
): CameraBlockageReport;

export declare function auditCameraTrackBlockage(
	scene: Object3DLike,
	camera: Object3DLike,
	targetOrSubjects: Object3DLike | Object3DLike[] | SceneVec3Input | null,
	evaluateAtTime: ( timeSeconds: number, frameIndex: number ) => void,
	options?: Record<string, unknown>
): {
	passed: boolean;
	totalFrames: number;
	blockedFrameCount: number;
	blockedFrames: Array<Record<string, unknown>>;
	worstFrame: Record<string, unknown> | null;
	maxOccludedFraction: number;
	summary: string;
};

export declare function detectMeshPhasing(
	sceneOrObjects: Object3DLike | Object3DLike[],
	options?: Record<string, unknown>
): MeshPhasingReport;

export declare function auditAnimationPhasing(
	sceneOrObjects: Object3DLike | Object3DLike[],
	evaluateAtTime: ( timeSeconds: number, frameIndex: number ) => void,
	options?: Record<string, unknown>
): {
	passed: boolean;
	totalFrames: number;
	phasingFrameCount: number;
	phasingFrames: Array<Record<string, unknown>>;
	worstFrame: Record<string, unknown> | null;
	maxPenetrationDepth: number;
	summary: string;
};

export declare function diagnoseSceneIntegrity(
	scene: Object3DLike,
	camera: Object3DLike,
	options?: Record<string, unknown>
): {
	passed: boolean;
	blockage: CameraBlockageReport;
	phasing: MeshPhasingReport;
	issueCount: number;
	summary: string;
};

export declare class SceneDiagnosticsOverlay implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isSceneDiagnosticsOverlay: true;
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

	constructor( options?: Record<string, unknown> );

	updateFromReport( report: CameraBlockageReport | MeshPhasingReport | { blockage?: CameraBlockageReport; phasing?: MeshPhasingReport } ): this;
	clear(): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// StudioAssetLibrary (CC0 Scanned PBR Materials & 360° HDRIs)
// ---------------------------------------------------------------------------

export type StudioScannedMaterialName =
	| 'WEATHERED_CONCRETE'
	| 'RAW_PLANK_CONCRETE'
	| 'TRAVERTINE_STONE'
	| 'DARK_WALNUT_PLANKS'
	| 'OAK_PARQUET'
	| 'AGED_BRICK_WALL'
	| 'WET_COBBLESTONE'
	| 'HAMMERED_IRON'
	| 'RUSTY_STEEL'
	| 'BRUSHED_METAL'
	| 'WOVEN_FABRIC'
	| 'MOSSY_ROCK';

export type StudioScannedHDRIName =
	| 'STUDIO_SOFTBOX'
	| 'PHOTO_LOFT'
	| 'WARM_STUDIO'
	| 'OVERCAST_DAYLIGHT'
	| 'GOLDEN_DAWN'
	| 'VENICE_SUNSET'
	| 'FOUNDRY_WORKSHOP'
	| 'NIGHT_SKY';

export declare const STUDIO_SCANNED_MATERIALS: Readonly<Record<StudioScannedMaterialName, Readonly<Record<string, unknown>>>>;
export declare const STUDIO_SCANNED_HDRIS: Readonly<Record<StudioScannedHDRIName, Readonly<Record<string, unknown>>>>;

export declare function resolvePolyHavenTextureUrls(
	polyHavenId: string,
	options?: Record<string, unknown>
): Promise<Record<string, unknown>>;

export declare function resolvePolyHavenHDRIUrl(
	polyHavenId: string,
	options?: Record<string, unknown>
): Promise<{ polyHavenId: string; resolution: string; format: string; url: string }>;

export declare function resolveAmbientCGUrls(
	assetId: string,
	options?: Record<string, unknown>
): Promise<{ assetId: string; resolution: string; downloadUrl: string | null }>;

export declare function searchPolyHavenAssets(
	query?: string,
	options?: Record<string, unknown>
): Promise<Array<Record<string, unknown>>>;

export declare function calibrateMaterialAlbedo(
	material: MaterialLike,
	options?: { minSrgb?: number; maxSrgb?: number; mutate?: boolean }
): { clamped: boolean; isMetallic: boolean; originalLuminance: number; calibratedLuminance: number };

export declare function createProceduralStudioHDRI( options?: Record<string, unknown> ): TextureLike;

export declare function loadScannedMaterial(
	nameOrConfig: StudioScannedMaterialName | string | Record<string, unknown>,
	options?: Record<string, unknown>
): Promise<{
	material: MaterialLike;
	textures: Record<string, TextureLike | null>;
	source: string;
	assetId: string;
	resolution: string;
	cached: boolean;
	urls: Record<string, unknown> | null;
	localFiles: Record<string, string>;
	dispose: () => void;
}>;

export declare function loadScannedHDRI(
	nameOrId: StudioScannedHDRIName | string,
	options?: Record<string, unknown>
): Promise<{
	texture: TextureLike;
	source: string;
	assetId: string;
	resolution: string;
	cached: boolean;
	url: string | null;
	localPath: string | null;
	dispose: () => void;
}>;

export declare function downloadStudioPack(
	assetIds?: ReadonlyArray<string>,
	options?: Record<string, unknown>
): Promise<{ outDir: string; manifestPath: string; materials: Record<string, unknown>; hdris: Record<string, unknown> }>;

// ---------------------------------------------------------------------------
// StudioLookdevPass (Auto Micro-Bevel & Mesh-Aware Lookdev)
// ---------------------------------------------------------------------------

export type LookdevWeatheringPresetName =
	| 'CLEAN_STUDIO'
	| 'ARCHITECTURAL_WEATHERED'
	| 'FORGED_INDUSTRIAL'
	| 'WARM_GALLERY_WOOD'
	| 'AGED_EXTERIOR';

export declare const LOOKDEV_WEATHERING_PRESETS: Readonly<Record<LookdevWeatheringPresetName, Readonly<Record<string, unknown>>>>;

export declare function computeWeightedNormals( geometry: BufferGeometryLike, areaPower?: number ): BufferGeometryLike;

export declare function createMicroBeveledBoxGeometry(
	width?: number,
	height?: number,
	depth?: number,
	options?: { bevelRadius?: number; bevelSegments?: number; uvScale?: number }
): BufferGeometryLike;

export declare function createMicroBeveledCylinderGeometry(
	radiusTop?: number,
	radiusBottom?: number,
	height?: number,
	options?: { bevelRadius?: number; radialSegments?: number; bevelSegments?: number }
): BufferGeometryLike;

export declare function synthesizeRoughnessImperfectionTexture( options?: Record<string, unknown> ): TextureLike;

export declare function bakeMeshLookdevMasks(
	geometry: BufferGeometryLike,
	options?: Record<string, unknown>
): { lookdevMask: Float32Array; vertexCount: number };

export declare function applyStudioLookdev(
	objectOrScene: Object3DLike,
	options?: Record<string, unknown>
): {
	processedMeshes: number;
	calibratedMaterials: number;
	imperfectionTexture: TextureLike | null;
	dispose: () => void;
};

// ---------------------------------------------------------------------------
// ImageToPBR (Chord-Inspired Photo-to-PBR Material Decomposer)
// ---------------------------------------------------------------------------

export type ImagePBRClassName = 'STONE' | 'WOOD' | 'METAL' | 'FABRIC' | 'PLASTIC' | 'ORGANIC';

export declare const IMAGE_PBR_CLASSES: Readonly<Record<ImagePBRClassName, Readonly<Record<string, unknown>>>>;

export declare function setImageToPBRWasmBridge( fn: unknown ): void;
export declare function getImageToPBRWasmBridge(): unknown;

export declare function decomposeImageToPBR(
	rgbaOrImage: Uint8Array | Uint8ClampedArray | Record<string, unknown>,
	width?: number,
	height?: number,
	options?: Record<string, unknown>
): {
	width: number;
	height: number;
	materialClass: string;
	backend: 'wasm' | 'js' | string;
	elapsedMs: number;
	map: TextureLike;
	normalMap: TextureLike;
	roughnessMap: TextureLike;
	aoMap: TextureLike;
	heightMap: TextureLike;
	buffers: {
		albedoRGBA: Uint8Array;
		normalRGBA: Uint8Array;
		roughnessRGBA: Uint8Array;
		aoRGBA: Uint8Array;
		heightRGBA: Uint8Array;
	};
	dispose: () => void;
};

export declare function createMaterialFromImage(
	rgbaOrImage: Uint8Array | Uint8ClampedArray | Record<string, unknown>,
	width?: number,
	height?: number,
	options?: Record<string, unknown>
): MaterialLike;
