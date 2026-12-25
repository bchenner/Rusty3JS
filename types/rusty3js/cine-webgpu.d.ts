/**
 * TypeScript declarations for `rusty3js/cine/webgpu` (`examples/jsm/cine/CineWebGPU.js`).
 */

import type {
	AreaLightShadowRig,
	CameraLike,
	ColorLike,
	ColorRepresentation,
	Data3DTextureLike,
	DirectionalLightLike,
	EulerObjectLike,
	LightLike,
	MaterialLike,
	Matrix4Like,
	MeshLike,
	Object3DLike,
	RenderTargetLike,
	SceneLike,
	TextureLike,
	Vector2Like,
	Vector3Like,
	Vector3ObjectLike
} from './cine.js';
import type {
	NodeBuilderLike,
	SSSProfile,
	SSSProfileName,
	SSSKernelTap,
	SeparableSSSOptions,
	TSLNodeLike,
	TSLTextureNodeLike,
	TSLUniformNode
} from './stylized.js';

export * from './cine.js';
export {
	SSS_PROFILES,
	SeparableSSSNode,
	separableSSS
} from './stylized.js';
export type {
	SSSProfile,
	SSSProfileName,
	SSSKernelTap,
	SeparableSSSOptions
};

// ---------------------------------------------------------------------------
// Shared WebGPU / TSL Input & Material Structural Types
// ---------------------------------------------------------------------------

export type Vec2Input = Vector2Like | readonly [ number, number ] | number | { x?: number; y?: number };
export type Vec3Input = Vector3Like | ColorLike | readonly [ number, number, number ] | number | { x?: number; y?: number; z?: number };
export type Vec3ColorInput = Vec3Input | string;
export type Vec3DirInput = Vector3Like | readonly [ number, number, number ] | { x?: number; y?: number; z?: number };
export type ColorInput = ColorRepresentation | Vector3Like | readonly [ number, number, number ];

export interface RenderTargetOptionsLike {
	type?: number;
	format?: number;
	samples?: number;
	minFilter?: number;
	magFilter?: number;
	depthBuffer?: boolean;
	[ key: string ]: unknown;
}

export interface NodeFrameLike {
	camera?: CameraLike | null;
	renderer?: unknown;
	scene?: SceneLike | null;
	[ key: string ]: unknown;
}

export interface PassNodeLike extends TSLNodeLike {
	camera?: CameraLike | null;
	scene?: SceneLike | null;
	getTextureNode( name?: string ): TSLTextureNodeLike;
	setMRT?( mrtNode: TSLNodeLike | null ): this;
	dispose?(): void;
}

export interface NodeMaterialLike extends MaterialLike {
	readonly isNodeMaterial?: true;
	name: string;
	color?: ColorLike;
	roughness?: number;
	metalness?: number;
	opacity?: number;
	transparent?: boolean;
	depthWrite?: boolean;
	depthTest?: boolean;
	blending?: number;
	side?: number;
	needsUpdate?: boolean;
	positionNode?: TSLNodeLike | null;
	normalNode?: TSLNodeLike | null;
	colorNode?: TSLNodeLike | null;
	roughnessNode?: TSLNodeLike | null;
	metalnessNode?: TSLNodeLike | null;
	emissiveNode?: TSLNodeLike | null;
	opacityNode?: TSLNodeLike | null;
	userData: Record<string, unknown>;
	dispose(): void;
}

export interface MeshStandardNodeMaterialLike extends NodeMaterialLike {
	readonly isMeshStandardNodeMaterial?: true;
}

export interface MeshPhysicalNodeMaterialLike extends MeshStandardNodeMaterialLike {
	readonly isMeshPhysicalNodeMaterial?: true;
	clearcoat?: number;
	clearcoatRoughness?: number;
	ior?: number;
	transmission?: number;
	thickness?: number;
	sheen?: number;
	sheenRoughness?: number;
	anisotropy?: number;
}

export interface MeshBasicNodeMaterialLike extends NodeMaterialLike {
	readonly isMeshBasicNodeMaterial?: true;
}

export interface DataTextureLike extends TextureLike {
	readonly isDataTexture?: true;
	image: {
		data: Float32Array | Uint8Array | Uint16Array;
		width: number;
		height: number;
	};
}

// ---------------------------------------------------------------------------
// LTC Initialization (`examples/jsm/cine/CineWebGPU.js`)
// ---------------------------------------------------------------------------

export declare function initWebGPURectAreaLights(): boolean;

// ---------------------------------------------------------------------------
// CinematicGI (`examples/jsm/lighting/CinematicGI.js`)
// ---------------------------------------------------------------------------

export interface GIPresetConfig {
	readonly name: 'preview' | 'studio' | 'ultra' | string;
	readonly enableGTAO: boolean;
	readonly gtaoResolutionScale: number;
	readonly gtaoSamples: number;
	readonly gtaoRadius: number;
	readonly enableSSGI: boolean;
	readonly ssgiResolutionScale: number;
	readonly ssgiSliceCount: number;
	readonly ssgiStepCount: number;
	readonly ssgiRadius: number;
	readonly ssgiUseTemporalFiltering: boolean;
	readonly enableSSR: boolean;
	readonly ssrResolutionScale: number;
	readonly ssrStochastic: boolean;
	readonly ssrBinaryRefine: boolean;
	readonly ssrQuality: number;
	readonly ssrMaxDistance: number;
	readonly ssrMaxRoughness: number;
	readonly ssrMaxLuminance: number;
	readonly ssrMirrorBias?: number;
	readonly enableDenoise: boolean;
	readonly denoiseQuality: 'fast' | 'quality';
	readonly denoiseTemporal: boolean;
	readonly enableVXGI: boolean;
	readonly vxgiResolution: number;
	readonly vxgiConeCount: number;
	readonly vxgiConeAngle: number;
}

export declare const GI_PRESETS: Readonly<{
	PREVIEW: GIPresetConfig & { readonly name: 'preview'; readonly denoiseQuality: 'fast' };
	STUDIO: GIPresetConfig & { readonly name: 'studio'; readonly denoiseQuality: 'quality'; readonly ssrMirrorBias: number };
	ULTRA: GIPresetConfig & { readonly name: 'ultra'; readonly denoiseQuality: 'quality'; readonly ssrMirrorBias: number };
}>;

export interface CinematicGIOptions {
	preset?: 'preview' | 'studio' | 'ultra' | 'PREVIEW' | 'STUDIO' | 'ULTRA' | Partial<GIPresetConfig>;
	enableGTAO?: boolean;
	enableSSGI?: boolean;
	enableSSR?: boolean;
	enableDenoise?: boolean;
	enableVXGI?: boolean;
	giIntensity?: number;
	ssrIntensity?: number;
	aoIntensity?: number;
	gtaoResolutionScale?: number;
	gtaoSamples?: number;
	gtaoRadius?: number;
	ssgiResolutionScale?: number;
	ssgiSliceCount?: number;
	ssgiStepCount?: number;
	ssgiRadius?: number;
	ssgiUseTemporalFiltering?: boolean;
	ssrResolutionScale?: number;
	ssrStochastic?: boolean;
	ssrBinaryRefine?: boolean;
	ssrQuality?: number;
	ssrMaxDistance?: number;
	ssrMaxRoughness?: number;
	ssrMaxLuminance?: number;
	ssrMirrorBias?: number;
	denoiseQuality?: 'fast' | 'quality';
	denoiseTemporal?: boolean;
	vxgiResolution?: number;
	vxgiConeCount?: number;
	vxgiConeAngle?: number;
	passOptions?: RenderTargetOptionsLike | null;
}

export interface CinematicGIBuildOutput {
	outputNode: TSLNodeLike;
	scenePass: PassNodeLike;
	aoNode: TSLNodeLike | null;
	giNode: TSLNodeLike | null;
	ssrNode: TSLNodeLike | null;
	denoiseNode: TSLNodeLike | null;
	ssrDenoiseNode: TSLNodeLike | null;
	vxgiNode: TSLNodeLike | null;
}

export declare class CinematicGI {
	readonly isCinematicGI: true;
	scene: SceneLike;
	camera: CameraLike;
	presetName: string;
	preset: GIPresetConfig;
	enableGTAO: boolean;
	enableSSGI: boolean;
	enableSSR: boolean;
	enableDenoise: boolean;
	enableVXGI: boolean;
	gtaoResolutionScale: number;
	gtaoSamples: number;
	gtaoRadius: number;
	ssgiResolutionScale: number;
	ssgiSliceCount: number;
	ssgiStepCount: number;
	ssgiRadius: number;
	ssgiUseTemporalFiltering: boolean;
	ssrResolutionScale: number;
	ssrStochastic: boolean;
	ssrBinaryRefine: boolean;
	ssrQuality: number;
	ssrMaxDistance: number;
	ssrMirrorBias: number;
	denoiseQuality: 'fast' | 'quality';
	denoiseTemporal: boolean;
	vxgiResolution: number;
	vxgiConeCount: number;
	vxgiConeAngle: number;
	scenePass: PassNodeLike | null;
	aoNode: TSLNodeLike | null;
	giNode: TSLNodeLike | null;
	ssrNode: TSLNodeLike | null;
	denoiseNode: TSLNodeLike | null;
	ssrDenoiseNode: TSLNodeLike | null;
	vxgiNode: TSLNodeLike | null;
	outputNode: TSLNodeLike | null;
	giIntensity: number;
	ssrIntensity: number;
	ssrMaxRoughness: number;
	ssrMaxLuminance: number;
	aoIntensity: number;
	readonly subSampleSeedNode: TSLUniformNode<number>;

	constructor( scene: SceneLike, camera: CameraLike, options?: CinematicGIOptions );

	buildOutputNode(): CinematicGIBuildOutput;
	notifyCameraCut(): this;
	applySubSampleSeed( sampleIndex: number, seed?: number ): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// PCSSShadowNode (`examples/jsm/tsl/shadows/PCSSShadowNode.js`)
// ---------------------------------------------------------------------------

export interface PCSSShadowOptions {
	lightSize?: number | TSLNodeLike;
	blockerSamples?: number;
	pcfSamples?: number;
	seedNode?: TSLNodeLike | null;
	minFilterRadius?: number;
	maxFilterRadius?: number;
	blockerBias?: number;
}

export interface PCSSShadowFilterInputs {
	depthTexture: TextureLike;
	shadowCoord: TSLNodeLike;
	shadow: unknown;
	depthLayer?: TSLNodeLike | number;
}

export type PCSSShadowFilterFn = ( inputs: PCSSShadowFilterInputs ) => TSLNodeLike;

export declare function createPCSSFilter( options?: PCSSShadowOptions ): PCSSShadowFilterFn;
export declare const PCSSShadowFilter: PCSSShadowFilterFn;

export declare class PCSSShadowNode {
	readonly isPCSSShadowNode: true;
	blockerSamples: number;
	pcfSamples: number;
	minFilterRadius: number;
	maxFilterRadius: number;
	blockerBias: number;
	lightSize: TSLUniformNode<number> | TSLNodeLike;
	seedNode: TSLUniformNode<number> | TSLNodeLike;
	filterNode: PCSSShadowFilterFn;

	constructor( options?: PCSSShadowOptions );

	applyToLight( light: LightLike & { shadow?: { filterNode?: unknown } } ): this;
	detachFromLight( light: ( LightLike & { shadow?: { filterNode?: unknown } } ) | null | undefined ): this;
	applySubSampleSeed( sampleIndex: number, seed?: number ): this;
}

// ---------------------------------------------------------------------------
// AreaShadowFilter (`examples/jsm/tsl/shadows/AreaShadowFilter.js`)
// ---------------------------------------------------------------------------

export declare class AreaShadowFilter {
	readonly rig: AreaLightShadowRig;
	readonly blockerSamples: number;
	readonly shadowSamples: number;
	filterNode: PCSSShadowFilterFn;

	constructor( rig: AreaLightShadowRig, options?: { blockerSamples?: number; shadowSamples?: number } );

	setSample( index: number, count: number ): void;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// SampledShadowFilter, SampleNoise (`examples/jsm/tsl/shadows/SampledShadowFilter.js`, `examples/jsm/tsl/utils/SampleNoise.js`)
// ---------------------------------------------------------------------------

export declare const SampledShadowFilter: PCSSShadowFilterFn;
export declare const SampledPointShadowFilter: ( inputs: Record<string, unknown> ) => TSLNodeLike;
export declare function useSampledShadows( scene: Object3DLike, renderer: unknown ): void;

export declare const sampleIndex: TSLUniformNode<number>;
export declare const noiseCoordinate: TSLNodeLike;
export declare function sampleNoise( index?: TSLNodeLike, noise?: TSLNodeLike ): TSLNodeLike;

// ---------------------------------------------------------------------------
// AOVPipeline (`examples/jsm/cine/AOVPipeline.js`)
// ---------------------------------------------------------------------------

export declare const AOV_CHANNELS: readonly [
	'beauty',
	'albedo',
	'normal',
	'roughness',
	'metalness',
	'depth',
	'velocity'
];

export type AOVChannelName =
	| 'beauty'
	| 'output'
	| 'albedo'
	| 'diffuseColor'
	| 'normal'
	| 'normalView'
	| 'roughness'
	| 'metalness'
	| 'depth'
	| 'rawDepth'
	| 'velocity';

export type AOVIdMode = 'object' | 'material';

export declare function murmurHash3( str: string, seed?: number ): number;
export declare function cryptomatteHashToFloat( hash: number ): number;
export declare function idToColor( hash: number ): ColorLike;
export declare function assignObjectIds( scene: Object3DLike, mode?: AOVIdMode ): Record<string, string>;

export interface AOVPipelineOptions {
	passNode?: PassNodeLike | null;
	passOptions?: RenderTargetOptionsLike;
	idMode?: AOVIdMode;
	autoAssignIds?: boolean;
}

export interface AOVExportEXROptions {
	type?: number;
	compression?: number;
	textureIndex?: number;
	aov?: Exclude<AOVChannelName, 'depth' | 'rawDepth'> | string;
}

export declare class AOVPipeline {
	readonly isAOVPipeline: true;
	scene: SceneLike;
	camera: CameraLike;
	idMode: AOVIdMode;
	passNode: PassNodeLike | null;
	mrtNode: TSLNodeLike;
	manifest: Record<string, string>;

	constructor( scene: SceneLike, camera: CameraLike, options?: AOVPipelineOptions );

	getPassTexture( name: 'depth' ): TSLNodeLike;
	getPassTexture( name: Exclude<AOVChannelName, 'depth'> ): TSLTextureNodeLike;
	getPassTexture( name: AOVChannelName ): TSLTextureNodeLike | TSLNodeLike;
	assignIds( mode?: AOVIdMode ): Record<string, string>;
	exportManifestJSON( pretty?: boolean ): string;
	exportAOVToEXR(
		renderer: unknown,
		renderTarget?: RenderTargetLike | null,
		options?: AOVExportEXROptions
	): Promise<Uint8Array>;
	exportAOVToEXR( dataTexture: DataTextureLike, options?: AOVExportEXROptions ): Promise<Uint8Array>;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// CinePostNode (`examples/jsm/tsl/display/CinePostNode.js`)
// ---------------------------------------------------------------------------

export interface CinePostOptions {
	slope?: Vec3Input | TSLNodeLike;
	offset?: Vec3Input | TSLNodeLike;
	power?: Vec3Input | TSLNodeLike;
	saturation?: number | TSLNodeLike;
	shadowTint?: Vec3Input | TSLNodeLike;
	highlightTint?: Vec3Input | TSLNodeLike;
	splitBalance?: number | TSLNodeLike;
	splitStrength?: number | TSLNodeLike;
	halationStrength?: number | TSLNodeLike;
	halationThreshold?: number | TSLNodeLike;
	halationTint?: Vec3Input | TSLNodeLike;
	halationNode?: TSLNodeLike | null;
	grainIntensity?: number | TSLNodeLike;
	frameSeed?: number | TSLNodeLike;
	vignetteIntensity?: number | TSLNodeLike;
	vignetteRoundness?: number | TSLNodeLike;
	vignetteSmoothness?: number | TSLNodeLike;
	uvNode?: TSLNodeLike | null;
	toneMappingMode?: 'none' | 'agx';
	agxLook?: AgXLookName | string;
	agxExposure?: number | TSLNodeLike;
}

export declare class CinePostNode implements TSLNodeLike {
	static readonly type: 'CinePostNode';

	readonly isNode: true;
	readonly isCinePostNode: true;
	inputNode: TSLNodeLike;
	slope: TSLUniformNode<Vector3Like> | TSLNodeLike;
	offset: TSLUniformNode<Vector3Like> | TSLNodeLike;
	power: TSLUniformNode<Vector3Like> | TSLNodeLike;
	saturation: TSLUniformNode<number> | TSLNodeLike;
	shadowTint: TSLUniformNode<Vector3Like> | TSLNodeLike;
	highlightTint: TSLUniformNode<Vector3Like> | TSLNodeLike;
	splitBalance: TSLUniformNode<number> | TSLNodeLike;
	splitStrength: TSLUniformNode<number> | TSLNodeLike;
	halationStrength: TSLUniformNode<number> | TSLNodeLike;
	halationThreshold: TSLUniformNode<number> | TSLNodeLike;
	halationTint: TSLUniformNode<Vector3Like> | TSLNodeLike;
	halationNode: TSLNodeLike | null;
	grainIntensity: TSLUniformNode<number> | TSLNodeLike;
	frameSeed: TSLUniformNode<number> | TSLNodeLike;
	vignetteIntensity: TSLUniformNode<number> | TSLNodeLike;
	vignetteRoundness: TSLUniformNode<number> | TSLNodeLike;
	vignetteSmoothness: TSLUniformNode<number> | TSLNodeLike;
	uvNode: TSLNodeLike | null;

	constructor( inputNode: TSLNodeLike, options?: CinePostOptions );

	setAgXLook( lookName: AgXLookName | string ): this;
	setup( builder?: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare const cinePost: ( inputNode: TSLNodeLike, options?: CinePostOptions ) => CinePostNode;

// ---------------------------------------------------------------------------
// AnamorphicFlareNode (`examples/jsm/tsl/display/AnamorphicFlareNode.js`)
// ---------------------------------------------------------------------------

export interface AnamorphicFlareOptions {
	threshold?: number | TSLNodeLike;
	knee?: number | TSLNodeLike;
	intensity?: number | TSLNodeLike;
	/** Horizontal streak half-width in normalized UV space (fraction of viewport width, e.g. `0.16` = 16%; clamped to `[0, 0.45]`). */
	stretch?: number | TSLNodeLike;
	decay?: number | TSLNodeLike;
	streakTint?: Vec3ColorInput | TSLNodeLike;
	chromaticSpread?: number | TSLNodeLike;
	ghostIntensity?: number | TSLNodeLike;
	ghostDispersal?: number | TSLNodeLike;
	taps?: number;
}

export declare class AnamorphicFlareNode implements TSLNodeLike {
	static readonly type: 'AnamorphicFlareNode';

	readonly isNode: true;
	readonly isAnamorphicFlareNode: true;
	inputNode: TSLNodeLike;
	taps: number;
	threshold: TSLUniformNode<number> | TSLNodeLike;
	knee: TSLUniformNode<number> | TSLNodeLike;
	intensity: TSLUniformNode<number> | TSLNodeLike;
	stretch: TSLUniformNode<number> | TSLNodeLike;
	decay: TSLUniformNode<number> | TSLNodeLike;
	streakTint: TSLUniformNode<Vector3Like> | TSLNodeLike;
	chromaticSpread: TSLUniformNode<number> | TSLNodeLike;
	ghostIntensity: TSLUniformNode<number> | TSLNodeLike;
	ghostDispersal: TSLUniformNode<number> | TSLNodeLike;

	constructor( inputNode: TSLNodeLike, options?: AnamorphicFlareOptions );

	setup( builder?: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare const anamorphicFlare: (
	inputNode: TSLNodeLike,
	options?: AnamorphicFlareOptions
) => AnamorphicFlareNode;

// ---------------------------------------------------------------------------
// LensEffectsNode (`examples/jsm/tsl/display/LensEffectsNode.js`)
// ---------------------------------------------------------------------------

export interface LensEffectsOptions {
	distortion?: number | TSLNodeLike;
	distortionCubic?: number | TSLNodeLike;
	distortionScale?: number | TSLNodeLike;
	autoScale?: boolean;
	chromaticAberration?: number | TSLNodeLike;
	bloomStrength?: number | TSLNodeLike;
	bloomThreshold?: number | TSLNodeLike;
	bloomRadius?: number | TSLNodeLike;
	edgeMask?: number | TSLNodeLike;
	edgeFeather?: number | TSLNodeLike;
	uvNode?: TSLNodeLike | null;
}

export declare class LensEffectsNode implements TSLNodeLike {
	static readonly type: 'LensEffectsNode';

	readonly isNode: true;
	readonly isLensEffectsNode: true;
	inputNode: TSLNodeLike;
	distortion: TSLUniformNode<number> | TSLNodeLike;
	distortionCubic: TSLUniformNode<number> | TSLNodeLike;
	distortionScale: TSLUniformNode<number> | TSLNodeLike;
	chromaticAberration: TSLUniformNode<number> | TSLNodeLike;
	bloomStrength: TSLUniformNode<number> | TSLNodeLike;
	bloomThreshold: TSLUniformNode<number> | TSLNodeLike;
	bloomRadius: TSLUniformNode<number> | TSLNodeLike;
	edgeMask: TSLUniformNode<number> | TSLNodeLike;
	edgeFeather: TSLUniformNode<number> | TSLNodeLike;
	autoScale: boolean;
	uvNode: TSLNodeLike | null;

	constructor( inputNode: TSLNodeLike, options?: LensEffectsOptions );

	setup( builder?: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare const lensEffects: ( inputNode: TSLNodeLike, options?: LensEffectsOptions ) => LensEffectsNode;

// ---------------------------------------------------------------------------
// LUTPostNode (`examples/jsm/tsl/display/LUTPostNode.js`)
// ---------------------------------------------------------------------------

export interface LUTDescriptorLike {
	size: number;
	data: Float32Array | ArrayLike<number>;
	domainMin?: readonly [ number, number, number ];
	domainMax?: readonly [ number, number, number ];
	title?: string;
}

export interface LUTBundleLike {
	texture: Data3DTextureLike | TextureLike;
	lut?: {
		size?: number;
		domainMin?: readonly [ number, number, number ];
		domainMax?: readonly [ number, number, number ];
	};
}

export type LUTSourceInput =
	| Data3DTextureLike
	| TextureLike
	| TSLTextureNodeLike
	| LUTBundleLike
	| LUTDescriptorLike;

export interface LUTPostOptions {
	intensity?: number | TSLNodeLike;
	lutSize?: number | TSLNodeLike;
	domainMin?: Vec3Input | TSLNodeLike;
	domainMax?: Vec3Input | TSLNodeLike;
	inputGain?: number | TSLNodeLike;
	encodeLog?: boolean;
}

export declare class LUTPostNode implements TSLNodeLike {
	static readonly type: 'LUTPostNode';

	readonly isNode: true;
	readonly isLUTPostNode: true;
	inputNode: TSLNodeLike;
	lutTexture: Data3DTextureLike | TextureLike | null;
	lutNode: TSLTextureNodeLike;
	intensity: TSLUniformNode<number> | TSLNodeLike;
	lutSize: TSLUniformNode<number> | TSLNodeLike;
	domainMin: TSLUniformNode<Vector3Like> | TSLNodeLike;
	domainMax: TSLUniformNode<Vector3Like> | TSLNodeLike;
	inputGain: TSLUniformNode<number> | TSLNodeLike;
	encodeLog: boolean;

	constructor( inputNode: TSLNodeLike, lutTexture: LUTSourceInput, options?: LUTPostOptions );

	setLUT( lutTexture: LUTSourceInput ): this;
	setup( builder: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare const lutGrade: (
	inputNode: TSLNodeLike,
	lutTexture: LUTSourceInput,
	options?: LUTPostOptions
) => LUTPostNode;

// ---------------------------------------------------------------------------
// BokehDoFNode (`examples/jsm/tsl/display/BokehDoFNode.js`)
// ---------------------------------------------------------------------------

export interface BokehDoFCameraLike extends CameraLike {
	focusDistance?: number;
	focalLength?: number;
	fStop?: number;
	sensorHeight?: number;
	aspect?: number;
	getFilmHeight?(): number;
	getFocalLength?(): number;
}

export interface BokehDoFOptions {
	focusDistance?: number | TSLNodeLike;
	focalLength?: number | TSLNodeLike;
	fStop?: number | TSLNodeLike;
	sensorHeight?: number | TSLNodeLike;
	cameraNear?: number | TSLNodeLike;
	cameraFar?: number | TSLNodeLike;
	maxBlurRadius?: number | TSLNodeLike;
	bokehGain?: number | TSLNodeLike;
	bokehThreshold?: number | TSLNodeLike;
	aspect?: number | TSLNodeLike;
	samples?: number;
	isLinearDepth?: boolean;
	uvNode?: TSLNodeLike | null;
}

export declare class BokehDoFNode implements TSLNodeLike {
	static readonly type: 'BokehDoFNode';

	readonly isNode: true;
	readonly isBokehDoFNode: true;
	colorNode: TSLNodeLike;
	depthNode: TSLNodeLike | null;
	camera: BokehDoFCameraLike | null;
	focusDistance: TSLUniformNode<number> | TSLNodeLike;
	focalLength: TSLUniformNode<number> | TSLNodeLike;
	fStop: TSLUniformNode<number> | TSLNodeLike;
	sensorHeight: TSLUniformNode<number> | TSLNodeLike;
	cameraNear: TSLUniformNode<number> | TSLNodeLike;
	cameraFar: TSLUniformNode<number> | TSLNodeLike;
	maxBlurRadius: TSLUniformNode<number> | TSLNodeLike;
	bokehGain: TSLUniformNode<number> | TSLNodeLike;
	bokehThreshold: TSLUniformNode<number> | TSLNodeLike;
	aspect: TSLUniformNode<number> | TSLNodeLike;
	samples: number;
	isLinearDepth: boolean;
	uvNode: TSLNodeLike | null;

	constructor(
		colorNode: TSLNodeLike,
		depthNode: TSLNodeLike | PassNodeLike | null,
		camera?: BokehDoFCameraLike | null,
		options?: BokehDoFOptions
	);
	constructor( colorNode: TSLNodeLike, depthNode: TSLNodeLike | PassNodeLike | null, options?: BokehDoFOptions );

	syncCamera( camera?: BokehDoFCameraLike | null ): this;
	setup( builder: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare function bokehDoF(
	colorNode: TSLNodeLike,
	depthNode: TSLNodeLike | PassNodeLike | null,
	camera?: BokehDoFCameraLike | null,
	options?: BokehDoFOptions
): BokehDoFNode;
export declare function bokehDoF(
	colorNode: TSLNodeLike,
	depthNode: TSLNodeLike | PassNodeLike | null,
	options?: BokehDoFOptions
): BokehDoFNode;

// ---------------------------------------------------------------------------
// TransitionNode (`examples/jsm/tsl/display/TransitionNode.js`)
// ---------------------------------------------------------------------------

export declare const TRANSITION_TYPES: readonly [
	'dissolve',
	'dipToBlack',
	'wipe',
	'iris',
	'zoomBlur',
	'filmBurn',
	'comicSlash'
];
export type TransitionType = ( typeof TRANSITION_TYPES )[ number ];

export interface TransitionOptions {
	type?: TransitionType;
	transitionType?: TransitionType;
	progress?: number | TSLNodeLike;
	softness?: number | TSLNodeLike;
	angle?: number | TSLNodeLike;
	center?: Vec2Input | TSLNodeLike;
	dipColor?: Vec3ColorInput | TSLNodeLike;
	burnColor?: Vec3ColorInput | TSLNodeLike;
	slashColor?: Vec3ColorInput | TSLNodeLike;
	zoomStrength?: number | TSLNodeLike;
	zoomSamples?: number;
	aspect?: number | TSLNodeLike;
	uvNode?: TSLNodeLike | null;
}

export declare class TransitionNode implements TSLNodeLike {
	static readonly type: 'TransitionNode';

	readonly isNode: true;
	readonly isTransitionNode: true;
	textureNodeA: TSLTextureNodeLike | null;
	textureNodeB: TSLTextureNodeLike | null;
	mixTextureNode: TSLTextureNodeLike | null;
	mixRatioNode: TSLNodeLike | null;
	thresholdNode: TSLNodeLike | null;
	useTextureNode: TSLNodeLike | null;
	fromNode: TSLNodeLike;
	toNode: TSLNodeLike;
	transitionType: TransitionType;
	progress: TSLUniformNode<number> | TSLNodeLike;
	softness: TSLUniformNode<number> | TSLNodeLike;
	angle: TSLUniformNode<number> | TSLNodeLike | null;
	center: TSLUniformNode<Vector2Like> | TSLNodeLike | null;
	dipColor: TSLUniformNode<Vector3Like> | TSLNodeLike | null;
	burnColor: TSLUniformNode<Vector3Like> | TSLNodeLike | null;
	slashColor: TSLUniformNode<Vector3Like> | TSLNodeLike | null;
	zoomStrength: TSLUniformNode<number> | TSLNodeLike | null;
	zoomSamples: number;
	aspect: TSLUniformNode<number> | TSLNodeLike | null;
	uvNode: TSLNodeLike | null;

	constructor( fromNode: TSLNodeLike, toNode: TSLNodeLike, options?: TransitionOptions );
	constructor(
		textureNodeA: TSLTextureNodeLike,
		textureNodeB: TSLTextureNodeLike,
		mixTextureNode: TSLTextureNodeLike,
		mixRatioNode: TSLNodeLike,
		thresholdNode: TSLNodeLike,
		useTextureNode: TSLNodeLike
	);

	setup( builder: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare const shotTransition: (
	fromNode: TSLNodeLike,
	toNode: TSLNodeLike,
	options?: TransitionOptions
) => TransitionNode;

// ---------------------------------------------------------------------------
// VolumetricFogNode (`examples/jsm/tsl/display/VolumetricFogNode.js`)
// ---------------------------------------------------------------------------

export interface VolumetricFogOptions {
	steps?: number | TSLNodeLike;
	baseDensity?: number | TSLNodeLike;
	heightBase?: number | TSLNodeLike;
	heightFalloff?: number | TSLNodeLike;
	maxDistance?: number | TSLNodeLike;
	anisotropy?: number | TSLNodeLike;
	sunDirection?: Vec3Input | TSLNodeLike;
	sunColor?: Vec3Input | TSLNodeLike;
	sunIntensity?: number | TSLNodeLike;
	ambientColor?: Vec3Input | TSLNodeLike;
	ambientIntensity?: number | TSLNodeLike;
	noiseScale?: number | TSLNodeLike;
	noiseStrength?: number | TSLNodeLike;
	windOffset?: Vec3Input | TSLNodeLike;
	subSampleSeed?: number | TSLNodeLike;
	enableNoise?: boolean;
	isLinearDepth?: boolean;
	invProjectionMatrix?: Matrix4Like | TSLNodeLike;
	worldMatrix?: Matrix4Like | TSLNodeLike;
	uvNode?: TSLNodeLike | null;
}

export declare class VolumetricFogNode implements TSLNodeLike {
	static readonly type: 'VolumetricFogNode';

	readonly isNode: true;
	readonly isVolumetricFogNode: true;
	colorNode: TSLNodeLike;
	depthNode: TSLNodeLike | null;
	camera: CameraLike | null;
	updateBeforeType: string;
	invProjectionMatrix: TSLUniformNode<Matrix4Like> | TSLNodeLike;
	worldMatrix: TSLUniformNode<Matrix4Like> | TSLNodeLike;
	steps: TSLUniformNode<number> | TSLNodeLike;
	baseDensity: TSLUniformNode<number> | TSLNodeLike;
	heightBase: TSLUniformNode<number> | TSLNodeLike;
	heightFalloff: TSLUniformNode<number> | TSLNodeLike;
	maxDistance: TSLUniformNode<number> | TSLNodeLike;
	anisotropy: TSLUniformNode<number> | TSLNodeLike;
	sunDirection: TSLUniformNode<Vector3Like> | TSLNodeLike;
	sunColor: TSLUniformNode<Vector3Like> | TSLNodeLike;
	sunIntensity: TSLUniformNode<number> | TSLNodeLike;
	ambientColor: TSLUniformNode<Vector3Like> | TSLNodeLike;
	ambientIntensity: TSLUniformNode<number> | TSLNodeLike;
	noiseScale: TSLUniformNode<number> | TSLNodeLike;
	noiseStrength: TSLUniformNode<number> | TSLNodeLike;
	windOffset: TSLUniformNode<Vector3Like> | TSLNodeLike;
	subSampleSeed: TSLUniformNode<number> | TSLNodeLike;
	enableNoise: boolean;
	isLinearDepth: boolean;
	uvNode: TSLNodeLike | null;

	constructor(
		colorNode: TSLNodeLike,
		depthNode: TSLNodeLike | null,
		camera?: CameraLike | null,
		options?: VolumetricFogOptions
	);
	constructor( colorNode: TSLNodeLike, depthNode: TSLNodeLike | null, options?: VolumetricFogOptions );

	syncCamera( camera?: CameraLike | null ): this;
	applySubSampleSeed( sampleIndex: number, frameSeed?: number ): number;
	updateBefore( frame?: NodeFrameLike ): void;
	setup( builder: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare function volumetricFog(
	colorNode: TSLNodeLike,
	depthNode: TSLNodeLike | null,
	camera?: CameraLike | null,
	options?: VolumetricFogOptions
): VolumetricFogNode;
export declare function volumetricFog(
	colorNode: TSLNodeLike,
	depthNode: TSLNodeLike | null,
	options?: VolumetricFogOptions
): VolumetricFogNode;

// ---------------------------------------------------------------------------
// PhysicalSkyNode (`examples/jsm/tsl/display/PhysicalSkyNode.js`)
// ---------------------------------------------------------------------------

export type SkyTimePresetName = 'DAWN' | 'MORNING' | 'NOON' | 'GOLDEN_HOUR' | 'TWILIGHT' | 'NIGHT';

export interface SkyTimePresetConfig {
	readonly name: SkyTimePresetName;
	readonly sunElevationDeg: number;
	readonly sunAzimuthDeg: number;
	readonly turbidity: number;
	readonly rayleigh: number;
	readonly mieCoefficient: number;
	readonly mieDirectionalG: number;
	readonly exposure: number;
	readonly starIntensity: number;
	readonly horizonTint: readonly [ number, number, number ];
}

export declare const SKY_TIME_PRESETS: Readonly<Record<SkyTimePresetName, SkyTimePresetConfig>>;

export interface PhysicalSkyOptions {
	preset?: SkyTimePresetName | string | null;
	timeOfDay?: number | null;
	sunDirection?: Vec3Input | TSLNodeLike;
	sunElevationDeg?: number;
	sunAzimuthDeg?: number;
	turbidity?: number | TSLNodeLike;
	rayleigh?: number | TSLNodeLike;
	mieCoefficient?: number | TSLNodeLike;
	mieDirectionalG?: number | TSLNodeLike;
	sunIntensity?: number | TSLNodeLike;
	sunDiskSize?: number | TSLNodeLike;
	groundColor?: Vec3Input | TSLNodeLike;
	horizonHaze?: number | TSLNodeLike;
	horizonTint?: Vec3Input | TSLNodeLike;
	starIntensity?: number | TSLNodeLike;
	exposure?: number | TSLNodeLike;
	directionNode?: TSLNodeLike | null;
}

export declare class PhysicalSkyNode implements TSLNodeLike {
	static readonly type: 'PhysicalSkyNode';

	readonly isNode: true;
	readonly isPhysicalSkyNode: true;
	presetName: SkyTimePresetName | null;
	sunDirection: TSLUniformNode<Vector3Like> | TSLNodeLike;
	turbidity: TSLUniformNode<number> | TSLNodeLike;
	rayleigh: TSLUniformNode<number> | TSLNodeLike;
	mieCoefficient: TSLUniformNode<number> | TSLNodeLike;
	mieDirectionalG: TSLUniformNode<number> | TSLNodeLike;
	sunIntensity: TSLUniformNode<number> | TSLNodeLike;
	sunDiskSize: TSLUniformNode<number> | TSLNodeLike;
	groundColor: TSLUniformNode<Vector3Like> | TSLNodeLike;
	horizonHaze: TSLUniformNode<number> | TSLNodeLike;
	horizonTint: TSLUniformNode<Vector3Like> | TSLNodeLike;
	starIntensity: TSLUniformNode<number> | TSLNodeLike;
	exposure: TSLUniformNode<number> | TSLNodeLike;
	directionNode: TSLNodeLike | null;

	constructor( options?: PhysicalSkyOptions );

	setSunAngles( elevationDeg: number, azimuthDeg?: number ): this;
	setTimeOfDay( hours: number ): this;
	applyPreset( presetName: SkyTimePresetName | string ): this;
	syncSunLight( directionalLight: DirectionalLightLike | null | undefined, distance?: number ): this;
	syncVolumetricFog( volumetricFogNode: VolumetricFogNode | null | undefined ): this;
	setup( builder?: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare const physicalSky: ( options?: PhysicalSkyOptions ) => PhysicalSkyNode;

// ---------------------------------------------------------------------------
// VolumetricCloudsNode (`examples/jsm/tsl/display/VolumetricCloudsNode.js`)
// ---------------------------------------------------------------------------

export type CloudPresetName = 'CUMULUS_FAIR' | 'GOLDEN_STRATUS' | 'STORM_OVERCAST' | 'SUNSET_WISPS' | 'MOONLIT_NIGHT';

export interface CloudPresetConfig {
	readonly name: CloudPresetName;
	readonly coverage: number;
	readonly density: number;
	readonly softness: number;
	readonly cloudBottom: number;
	readonly cloudTop: number;
	readonly windDirection: readonly [ number, number ];
	readonly windSpeed: number;
	readonly sunDirection: readonly [ number, number, number ];
	readonly sunColor: readonly [ number, number, number ];
	readonly ambientColor: readonly [ number, number, number ];
	readonly silverLining: number;
	readonly scale: number;
	readonly exposure: number;
}

export declare const CLOUD_PRESETS: Readonly<Record<CloudPresetName, CloudPresetConfig>>;

export interface VolumetricCloudsOptions {
	preset?: CloudPresetName | string | null;
	steps?: number;
	lightSteps?: number;
	time?: number | TSLNodeLike;
	coverage?: number | TSLNodeLike;
	density?: number | TSLNodeLike;
	softness?: number | TSLNodeLike;
	cloudBottom?: number | TSLNodeLike;
	cloudTop?: number | TSLNodeLike;
	windDirection?: Vec2Input | TSLNodeLike;
	windSpeed?: number | TSLNodeLike;
	sunDirection?: Vec3Input | TSLNodeLike;
	sunColor?: Vec3Input | TSLNodeLike;
	ambientColor?: Vec3Input | TSLNodeLike;
	silverLining?: number | TSLNodeLike;
	scale?: number | TSLNodeLike;
	exposure?: number | TSLNodeLike;
	directionNode?: TSLNodeLike | null;
}

export declare class VolumetricCloudsNode implements TSLNodeLike {
	static readonly type: 'VolumetricCloudsNode';

	readonly isNode: true;
	readonly isVolumetricCloudsNode: true;
	presetName: CloudPresetName | null;
	skyNode: TSLNodeLike | null;
	steps: number;
	lightSteps: number;
	time: TSLUniformNode<number> | TSLNodeLike;
	coverage: TSLUniformNode<number> | TSLNodeLike;
	density: TSLUniformNode<number> | TSLNodeLike;
	softness: TSLUniformNode<number> | TSLNodeLike;
	cloudBottom: TSLUniformNode<number> | TSLNodeLike;
	cloudTop: TSLUniformNode<number> | TSLNodeLike;
	windDirection: TSLUniformNode<Vector2Like> | TSLNodeLike;
	windSpeed: TSLUniformNode<number> | TSLNodeLike;
	sunDirection: TSLUniformNode<Vector3Like> | TSLNodeLike;
	sunColor: TSLUniformNode<Vector3Like> | TSLNodeLike;
	ambientColor: TSLUniformNode<Vector3Like> | TSLNodeLike;
	silverLining: TSLUniformNode<number> | TSLNodeLike;
	scale: TSLUniformNode<number> | TSLNodeLike;
	exposure: TSLUniformNode<number> | TSLNodeLike;
	directionNode: TSLNodeLike | null;

	constructor( skyNode?: TSLNodeLike | null, options?: VolumetricCloudsOptions );
	constructor( options?: VolumetricCloudsOptions );

	applyPreset( presetName: CloudPresetName | string ): this;
	syncToSky(
		physicalSkyNode:
			| PhysicalSkyNode
			| { sunDirection?: TSLUniformNode<Vector3Like> | Vector3Like | readonly [ number, number, number ] }
			| null
			| undefined
	): this;
	setTime( t: number ): this;
	setup( builder?: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare function volumetricClouds(
	skyNode?: TSLNodeLike | null,
	options?: VolumetricCloudsOptions
): VolumetricCloudsNode;
export declare function volumetricClouds( options?: VolumetricCloudsOptions ): VolumetricCloudsNode;

// ---------------------------------------------------------------------------
// MaterialLibrary (`examples/jsm/cine/MaterialLibrary.js`)
// ---------------------------------------------------------------------------

export type StudioMaterialPresetName =
	| 'PLASTER_WARM'
	| 'PLASTER_COOL'
	| 'CONCRETE_STUDIO'
	| 'WOOD_OAK'
	| 'WOOD_WALNUT'
	| 'TILE_CERAMIC'
	| 'BRUSHED_STEEL'
	| 'BRUSHED_GOLD'
	| 'WEATHERED_METAL'
	| 'FABRIC_VELVET'
	| 'ASPHALT_WET'
	| 'NEON_LIGHT_BAR'
	| 'FROSTED_GLASS'
	| 'STUDIO_SKIN';

export interface StudioMaterialPresetConfig {
	readonly name: StudioMaterialPresetName;
	readonly label: string;
	readonly category: 'architectural' | 'wood' | 'metal' | 'fabric' | 'exterior' | 'emissive' | 'glass' | 'organic';
	readonly procedural:
		| 'plaster'
		| 'concrete'
		| 'wood'
		| 'tile'
		| 'brushedMetal'
		| 'weatheredPaint'
		| 'fabric'
		| 'asphalt'
		| 'neon'
		| 'frostedGlass'
		| 'skin';
	readonly color: number;
	readonly roughness: number;
	readonly metalness: number;
	readonly ior?: number;
	readonly specularIntensity?: number;
	readonly clearcoat?: number;
	readonly clearcoatRoughness?: number;
	readonly anisotropy?: number;
	readonly sheen?: number;
	readonly sheenRoughness?: number;
	readonly sheenColor?: number;
	readonly emissive?: number;
	readonly emissiveIntensity?: number;
	readonly transmission?: number;
	readonly thickness?: number;
	readonly attenuationColor?: number;
	readonly attenuationDistance?: number;
	readonly sssProfile?: 'SKIN';
	readonly proceduralOptions: Readonly<{
		scale: number;
		variation?: number;
		grainColor?: number;
		plankWidth?: number;
		plankLength?: number;
		groutColor?: number;
		tileSize?: number;
		groutWidth?: number;
		roughnessVariation?: number;
		streakScale?: number;
		anisotropyStretch?: number;
		underColor?: number;
		dirtColor?: number;
		wearAmount?: number;
		dirtAmount?: number;
		useCurvature?: boolean;
		threadScale?: number;
		sheenStrength?: number;
		wetness?: number;
		puddleScale?: number;
	}>;
}

export declare const STUDIO_MATERIAL_PRESETS: Readonly<Record<StudioMaterialPresetName, StudioMaterialPresetConfig>>;
export declare function listStudioMaterials(): StudioMaterialPresetName[];

export interface StudioMaterialOverrides {
	rendererType?: 'webgpu' | 'webgl' | 'standard';
	mode?: 'webgpu' | 'webgl' | 'standard';
	name?: string;
	color?: ColorInput;
	roughness?: number;
	metalness?: number;
	scale?: number;
	emissive?: ColorInput;
	emissiveIntensity?: number;
	sheenColor?: ColorInput;
	attenuationColor?: ColorInput;
	specularColor?: ColorInput;
	clearcoat?: number;
	clearcoatRoughness?: number;
	sheen?: number;
	sheenRoughness?: number;
	anisotropy?: number;
	anisotropyRotation?: number;
	transmission?: number;
	ior?: number;
	thickness?: number;
	attenuationDistance?: number;
	specularIntensity?: number;
	envMapIntensity?: number;
	opacity?: number;
	transparent?: boolean;
	side?: number;
	wireframe?: boolean;
	depthWrite?: boolean;
	depthTest?: boolean;
	polygonOffset?: boolean;
	polygonOffsetFactor?: number;
	polygonOffsetUnits?: number;
	variation?: number | TSLNodeLike;
	grainColor?: ColorInput | TSLNodeLike;
	plankWidth?: number | TSLNodeLike;
	plankLength?: number | TSLNodeLike;
	tileColor?: ColorInput | TSLNodeLike;
	groutColor?: ColorInput | TSLNodeLike;
	tileSize?: number | TSLNodeLike;
	groutWidth?: number | TSLNodeLike;
	roughnessVariation?: number | TSLNodeLike;
	streakScale?: number | TSLNodeLike;
	anisotropyStretch?: number | TSLNodeLike;
	axis?: 'x' | 'y' | 'z';
	paintColor?: ColorInput | TSLNodeLike;
	underColor?: ColorInput | TSLNodeLike;
	dirtColor?: ColorInput | TSLNodeLike;
	wearAmount?: number | TSLNodeLike;
	dirtAmount?: number | TSLNodeLike;
	useCurvature?: boolean;
	threadScale?: number | TSLNodeLike;
	sheenStrength?: number | TSLNodeLike;
	wetness?: number | TSLNodeLike;
	puddleScale?: number | TSLNodeLike;
}

export declare function createStudioMaterial(
	presetName: StudioMaterialPresetName | ( string & {} ),
	overrides?: StudioMaterialOverrides & { rendererType?: 'webgpu'; mode?: 'webgpu' }
): MeshPhysicalNodeMaterialLike;
export declare function createStudioMaterial(
	presetName: StudioMaterialPresetName | ( string & {} ),
	overrides: StudioMaterialOverrides & ( { rendererType: 'webgl' | 'standard' } | { mode: 'webgl' | 'standard' } )
): MaterialLike;
export declare function createStudioMaterial(
	presetName: StudioMaterialPresetName | ( string & {} ),
	overrides?: StudioMaterialOverrides
): MeshPhysicalNodeMaterialLike | MaterialLike;

export type StudioRoleRuleSpec =
	| StudioMaterialPresetName
	| ( string & {} )
	| ( { preset: StudioMaterialPresetName | ( string & {} ) } & StudioMaterialOverrides );

export interface StudioRoleRuleEntry {
	match: string | RegExp;
	preset: StudioMaterialPresetName | ( string & {} );
	overrides?: StudioMaterialOverrides;
}

export type StudioRoleMap =
	| Record<string, StudioRoleRuleSpec>
	| Map<string | RegExp, StudioRoleRuleSpec>
	| readonly StudioRoleRuleEntry[];

export interface ApplyStudioMaterialsOptions extends StudioMaterialOverrides {
	materialCache?: Map<string, MeshPhysicalNodeMaterialLike | MaterialLike>;
	disposeReplaced?: boolean;
}

export interface StudioMaterialAssignment {
	mesh: MeshLike;
	role: string;
	preset: StudioMaterialPresetName;
	material: MeshPhysicalNodeMaterialLike | MaterialLike;
}

export interface ApplyStudioMaterialsResult {
	materials: Map<string, MeshPhysicalNodeMaterialLike | MaterialLike>;
	assignedCount: number;
	assignments: StudioMaterialAssignment[];
}

export declare function applyStudioMaterialsByRole(
	rootObject: Object3DLike,
	roleMap?: StudioRoleMap | null,
	options?: ApplyStudioMaterialsOptions
): ApplyStudioMaterialsResult;

// ---------------------------------------------------------------------------
// WaterSurfaceNode (`examples/jsm/tsl/materials/WaterSurfaceNode.js`)
// ---------------------------------------------------------------------------

export type WaterPresetName = 'OCEAN_GOLDEN' | 'POOL_STUDIO' | 'POND_STILL' | 'STORM_CHOP';

export interface GerstnerWaveConfig {
	dir?: readonly [ number, number ] | { x?: number; y?: number; z?: number };
	steepness?: number;
	wavelength?: number;
	speed?: number;
	phase?: number;
}

export interface WaterPresetConfig {
	readonly name: WaterPresetName;
	readonly label: string;
	readonly deepColor: number;
	readonly shallowColor: number;
	readonly skyColor: number;
	readonly foamColor: number;
	readonly amplitude: number;
	readonly choppiness: number;
	readonly speed: number;
	readonly foamThreshold: number;
	readonly opacity: number;
	readonly roughness: number;
	readonly clearcoat: number;
	readonly clearcoatRoughness: number;
	readonly ior: number;
	readonly rippleScale: number;
	readonly rippleStrength: number;
	readonly depthAttenuation: number;
	readonly fresnelStrength: number;
	readonly waves: readonly Readonly<{
		dir: readonly [ number, number ];
		steepness: number;
		wavelength: number;
		speed: number;
		phase: number;
	}>[];
}

export declare const WATER_PRESETS: Readonly<Record<WaterPresetName, WaterPresetConfig>>;

export interface GerstnerWavesOptions {
	waves?: readonly GerstnerWaveConfig[];
	time?: number | TSLNodeLike;
	amplitude?: number | TSLNodeLike;
	choppiness?: number | TSLNodeLike;
	speed?: number | TSLNodeLike;
}

export interface GerstnerWavesResult {
	positionNode: TSLNodeLike;
	normalNode: TSLNodeLike;
	foamMaskNode: TSLNodeLike;
	uniforms: {
		time: TSLUniformNode<number> | TSLNodeLike;
		amplitude: TSLUniformNode<number> | TSLNodeLike;
		choppiness: TSLUniformNode<number> | TSLNodeLike;
		speed: TSLUniformNode<number> | TSLNodeLike;
	};
}

export declare function gerstnerWavesNode( options?: GerstnerWavesOptions ): GerstnerWavesResult;

export interface CausticsPatternOptions {
	time?: number | TSLNodeLike;
	scale?: number | TSLNodeLike;
	speed?: number | TSLNodeLike;
	intensity?: number | TSLNodeLike;
	sharpness?: number | TSLNodeLike;
	chromatic?: boolean;
	dispersion?: number | TSLNodeLike;
}

export interface CausticsPatternNode extends TSLNodeLike {
	uniforms: {
		time: TSLUniformNode<number> | TSLNodeLike;
		scale: TSLUniformNode<number> | TSLNodeLike;
		speed: TSLUniformNode<number> | TSLNodeLike;
		intensity: TSLUniformNode<number> | TSLNodeLike;
		sharpness: TSLUniformNode<number> | TSLNodeLike;
		dispersion: TSLUniformNode<number> | TSLNodeLike;
	};
	setTime: ( t: number ) => void;
}

export declare function causticsPatternNode(
	worldPosNode?: TSLNodeLike | null,
	options?: CausticsPatternOptions
): CausticsPatternNode;
export declare function causticsPatternNode( options?: CausticsPatternOptions ): CausticsPatternNode;

export interface ShorelineFoamOptions {
	distanceNode?: TSLNodeLike | null;
	shoreCenter?: Vec2Input;
	islandRadius?: number;
	depthThreshold?: number | TSLNodeLike;
	scale?: number | TSLNodeLike;
	speed?: number | TSLNodeLike;
	strength?: number | TSLNodeLike;
	time?: number | TSLNodeLike;
}

export declare function shorelineFoamNode(
	distanceToShoreNode: TSLNodeLike | number,
	options?: ShorelineFoamOptions
): TSLNodeLike;

export interface WaterMaterialOptions {
	preset?: WaterPresetName | string;
	waves?: readonly GerstnerWaveConfig[];
	time?: number | TSLNodeLike;
	amplitude?: number | TSLNodeLike;
	choppiness?: number | TSLNodeLike;
	speed?: number | TSLNodeLike;
	deepColor?: ColorInput | TSLNodeLike;
	shallowColor?: ColorInput | TSLNodeLike;
	skyColor?: ColorInput | TSLNodeLike;
	foamColor?: ColorInput | TSLNodeLike;
	foamThreshold?: number | TSLNodeLike;
	opacity?: number | TSLNodeLike;
	rippleScale?: number | TSLNodeLike;
	rippleStrength?: number | TSLNodeLike;
	depthAttenuation?: number | TSLNodeLike;
	fresnelStrength?: number | TSLNodeLike;
	shorelineFoam?: boolean | ShorelineFoamOptions;
	shoreDistanceNode?: TSLNodeLike | null;
	roughness?: number;
	clearcoat?: number;
	clearcoatRoughness?: number;
	ior?: number;
	transparent?: boolean;
	side?: number;
}

export declare function createWaterMaterial( options?: WaterMaterialOptions ): MeshPhysicalNodeMaterialLike;
export declare function createWaterMaterial(
	presetName: WaterPresetName | string,
	presetOverrides?: Omit<WaterMaterialOptions, 'preset'>
): MeshPhysicalNodeMaterialLike;

// ---------------------------------------------------------------------------
// ClothFlutterNode (`examples/jsm/tsl/materials/ClothFlutterNode.js`)
// ---------------------------------------------------------------------------

export declare const CLOTH_PIN_MODES: Readonly<{
	LEFT: 'LEFT';
	RIGHT: 'RIGHT';
	TOP: 'TOP';
	BOTTOM: 'BOTTOM';
	TOP_CORNERS: 'TOP_CORNERS';
}>;
export type ClothPinMode = ( typeof CLOTH_PIN_MODES )[ keyof typeof CLOTH_PIN_MODES ];

export interface ClothFlutterOptions {
	pinMode?: ClothPinMode | string;
	time?: number | TSLNodeLike;
	windSpeed?: number | TSLNodeLike;
	windStrength?: number | TSLNodeLike;
	waveFrequency?: number | TSLNodeLike;
	gustStrength?: number | TSLNodeLike;
	windDirection?: Vec3DirInput | TSLNodeLike;
}

export interface ClothFlutterUniforms {
	time: TSLUniformNode<number> | TSLNodeLike;
	windSpeed: TSLUniformNode<number> | TSLNodeLike;
	windStrength: TSLUniformNode<number> | TSLNodeLike;
	waveFrequency: TSLUniformNode<number> | TSLNodeLike;
	gustStrength: TSLUniformNode<number> | TSLNodeLike;
	windDirection: TSLUniformNode<Vector3Like> | TSLNodeLike;
}

export interface ClothFlutterResult {
	positionNode: TSLNodeLike;
	wrinkleFactorNode: TSLNodeLike;
	uniforms: ClothFlutterUniforms;
}

export interface ApplyClothFlutterOptions extends ClothFlutterOptions {
	modulateShading?: boolean;
	wrinkleAlbedoStrength?: number;
	wrinkleRoughnessStrength?: number;
}

export declare function clothFlutterNode( options?: ClothFlutterOptions ): ClothFlutterResult;
export declare function applyClothFlutter<T extends NodeMaterialLike>(
	material: T,
	options?: ApplyClothFlutterOptions
): T;

// ---------------------------------------------------------------------------
// FoliageWindNode (`examples/jsm/tsl/materials/FoliageWindNode.js`)
// ---------------------------------------------------------------------------

export interface FoliageWindOptions {
	time?: number | TSLNodeLike;
	windSpeed?: number | TSLNodeLike;
	windStrength?: number | TSLNodeLike;
	bendStiffness?: number | TSLNodeLike;
	flutterAmplitude?: number | TSLNodeLike;
	flutterFrequency?: number | TSLNodeLike;
	heightScale?: number | TSLNodeLike;
	windDirection?: Vec3DirInput | TSLNodeLike;
}

export interface FoliageWindUniforms {
	time: TSLUniformNode<number> | TSLNodeLike;
	windSpeed: TSLUniformNode<number> | TSLNodeLike;
	windStrength: TSLUniformNode<number> | TSLNodeLike;
	bendStiffness: TSLUniformNode<number> | TSLNodeLike;
	flutterAmplitude: TSLUniformNode<number> | TSLNodeLike;
	flutterFrequency: TSLUniformNode<number> | TSLNodeLike;
	heightScale: TSLUniformNode<number> | TSLNodeLike;
	windDirection: TSLUniformNode<Vector3Like> | TSLNodeLike;
}

export interface FoliageWindResult {
	positionNode: TSLNodeLike;
	uniforms: FoliageWindUniforms;
}

export declare function foliageWindNode( options?: FoliageWindOptions ): FoliageWindResult;
export declare function applyFoliageWind<T extends NodeMaterialLike>(
	material: T,
	options?: FoliageWindOptions
): T;

// ---------------------------------------------------------------------------
// GlassRefractionNode (`examples/jsm/tsl/materials/GlassRefractionNode.js`)
// ---------------------------------------------------------------------------

export type GlassPresetName = 'OPTICAL_CRYSTAL' | 'FROSTED_ARCHITECTURAL' | 'DICHROIC_PRISM' | 'SMOKED_STUDIO';

export interface GlassPresetConfig {
	readonly name: GlassPresetName;
	readonly label: string;
	readonly tint: number;
	readonly frostAmount: number;
	readonly frostScale: number;
	readonly dispersion: number;
	readonly iridescence: number;
	readonly opacity: number;
	readonly fresnelPower: number;
	readonly ior: number;
	readonly roughness: number;
	readonly clearcoat: number;
	readonly clearcoatRoughness: number;
}

export declare const GLASS_PRESETS: Readonly<Record<GlassPresetName, GlassPresetConfig>>;

export interface GlassMaterialOptions {
	preset?: GlassPresetName | string;
	tint?: ColorInput | TSLNodeLike;
	frostAmount?: number | TSLNodeLike;
	frostScale?: number | TSLNodeLike;
	dispersion?: number | TSLNodeLike;
	iridescence?: number | TSLNodeLike;
	opacity?: number | TSLNodeLike;
	fresnelPower?: number | TSLNodeLike;
	roughness?: number;
	clearcoat?: number;
	clearcoatRoughness?: number;
	ior?: number;
	transparent?: boolean;
	depthWrite?: boolean;
	side?: number;
}

export declare function createCrystalGlassMaterial( options?: GlassMaterialOptions ): MeshPhysicalNodeMaterialLike;
export declare function createCrystalGlassMaterial(
	presetName: GlassPresetName | string,
	presetOverrides?: Omit<GlassMaterialOptions, 'preset'>
): MeshPhysicalNodeMaterialLike;

// ---------------------------------------------------------------------------
// HologramShaderNode (`examples/jsm/tsl/materials/HologramShaderNode.js`)
// ---------------------------------------------------------------------------

export type HologramPresetName = 'CYAN_HUD' | 'AMBER_TACTICAL' | 'CRIMSON_ALERT' | 'EMERALD_DATA';

export interface HologramPresetConfig {
	readonly name: HologramPresetName;
	readonly label: string;
	readonly color: number;
	readonly rimColor: number;
	readonly scanlineDensity: number;
	readonly scanlineSpeed: number;
	readonly glitchAmount: number;
	readonly fresnelStrength: number;
	readonly opacity: number;
	readonly hexScale: number;
	readonly hexIntensity: number;
}

export declare const HOLOGRAM_PRESETS: Readonly<Record<HologramPresetName, HologramPresetConfig>>;

export interface HologramMaterialOptions {
	preset?: HologramPresetName | string;
	time?: number | TSLNodeLike;
	color?: ColorInput | TSLNodeLike;
	rimColor?: ColorInput | TSLNodeLike;
	scanlineDensity?: number | TSLNodeLike;
	scanlineSpeed?: number | TSLNodeLike;
	glitchAmount?: number | TSLNodeLike;
	fresnelStrength?: number | TSLNodeLike;
	opacity?: number | TSLNodeLike;
	hexScale?: number | TSLNodeLike;
	hexIntensity?: number | TSLNodeLike;
	transparent?: boolean;
	blending?: number;
	side?: number;
	depthWrite?: boolean;
}

export declare function createHologramMaterial( options?: HologramMaterialOptions ): MeshBasicNodeMaterialLike;
export declare function createHologramMaterial(
	presetName: HologramPresetName | string,
	presetOverrides?: Omit<HologramMaterialOptions, 'preset'>
): MeshBasicNodeMaterialLike;

// ---------------------------------------------------------------------------
// TriplanarBlendNode (`examples/jsm/tsl/materials/TriplanarBlendNode.js`)
// ---------------------------------------------------------------------------

export type BiomeMaterialPresetName = 'COASTAL_ISLAND' | 'ALPINE_PEAKS' | 'DESERT_CANYON' | 'MOSSY_HIGHLANDS';

export interface BiomeMaterialPresetConfig {
	readonly name: BiomeMaterialPresetName;
	readonly label: string;
	readonly shoreLevel: number;
	readonly snowLevel: number;
	readonly cliffSlope: number;
	readonly detailScale: number;
	readonly shoreColor: number;
	readonly meadowColor: number;
	readonly rockColor: number;
	readonly snowColor: number;
	readonly shoreRoughness: number;
	readonly meadowRoughness: number;
	readonly rockRoughness: number;
	readonly snowRoughness: number;
}

export declare const BIOME_MATERIAL_PRESETS: Readonly<Record<BiomeMaterialPresetName, BiomeMaterialPresetConfig>>;

export interface TriplanarFbmOptions {
	scale?: number | TSLNodeLike;
	octaves?: number;
}

export interface TriplanarFbmNode extends TSLNodeLike {
	uniforms: {
		scale: TSLUniformNode<number> | TSLNodeLike;
	};
}

export declare function triplanarFbmNode(
	worldPosNode?: TSLNodeLike | null,
	worldNormalNode?: TSLNodeLike | null,
	options?: TriplanarFbmOptions
): TriplanarFbmNode;
export declare function triplanarFbmNode( options?: TriplanarFbmOptions ): TriplanarFbmNode;

export interface TerrainBiomeMaterialOptions {
	preset?: BiomeMaterialPresetName | string;
	shoreLevel?: number | TSLNodeLike;
	snowLevel?: number | TSLNodeLike;
	cliffSlope?: number | TSLNodeLike;
	detailScale?: number | TSLNodeLike;
	shoreColor?: ColorInput | TSLNodeLike;
	meadowColor?: ColorInput | TSLNodeLike;
	rockColor?: ColorInput | TSLNodeLike;
	snowColor?: ColorInput | TSLNodeLike;
	shoreRoughness?: number;
	meadowRoughness?: number;
	rockRoughness?: number;
	snowRoughness?: number;
	metalness?: number;
	side?: number;
}

export declare function createTerrainBiomeMaterial(
	options?: TerrainBiomeMaterialOptions
): MeshStandardNodeMaterialLike;
export declare function createTerrainBiomeMaterial(
	presetName: BiomeMaterialPresetName | string,
	presetOverrides?: Omit<TerrainBiomeMaterialOptions, 'preset'>
): MeshStandardNodeMaterialLike;

// ---------------------------------------------------------------------------
// ScreenSpaceSunShaftsNode (`examples/jsm/tsl/display/ScreenSpaceSunShaftsNode.js`)
// ---------------------------------------------------------------------------

export interface ScreenSpaceSunShaftsOptions {
	lightScreenPos?: Vec2Input | TSLNodeLike;
	density?: number | TSLNodeLike;
	decay?: number | TSLNodeLike;
	weight?: number | TSLNodeLike;
	exposure?: number | TSLNodeLike;
	depthThreshold?: number | TSLNodeLike;
	shaftTint?: Vec3Input | TSLNodeLike;
	visibility?: number | TSLNodeLike;
	jitterSeed?: number | TSLNodeLike;
	samples?: number;
	reversedDepth?: boolean;
}

export declare class ScreenSpaceSunShaftsNode implements TSLNodeLike {
	static readonly type: 'ScreenSpaceSunShaftsNode';

	readonly isNode: true;
	readonly isScreenSpaceSunShaftsNode: true;
	colorNode: TSLNodeLike;
	depthNode: TSLNodeLike | null;
	samples: number;
	lightScreenPos: TSLUniformNode<Vector2Like> | TSLNodeLike;
	density: TSLUniformNode<number> | TSLNodeLike;
	decay: TSLUniformNode<number> | TSLNodeLike;
	weight: TSLUniformNode<number> | TSLNodeLike;
	exposure: TSLUniformNode<number> | TSLNodeLike;
	depthThreshold: TSLUniformNode<number> | TSLNodeLike;
	shaftTint: TSLUniformNode<Vector3Like> | TSLNodeLike;
	visibility: TSLUniformNode<number> | TSLNodeLike;
	jitterSeed: TSLUniformNode<number> | TSLNodeLike;

	constructor( colorNode: TSLNodeLike, depthNode?: TSLNodeLike | null, options?: ScreenSpaceSunShaftsOptions );

	syncSunFromWorld( sunWorldDirOrPos: Vec3Input, camera: CameraLike, isDirection?: boolean ): this;
	applySubSampleSeed( sampleIndex: number, frameIndex?: number ): number;
	setup( builder?: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare function sunShafts(
	colorNode: TSLNodeLike,
	depthNode?: TSLNodeLike | null,
	options?: ScreenSpaceSunShaftsOptions
): ScreenSpaceSunShaftsNode;

// ---------------------------------------------------------------------------
// CinemaPipeline (`examples/jsm/cine/CinemaPipeline.js`)
// ---------------------------------------------------------------------------

export interface CinemaPipelineOptions {
	gi?: 'none' | 'preview' | 'studio' | 'ultra' | CinematicGIOptions | boolean;
	contactShadows?: boolean | ScreenSpaceContactShadowsOptions;
	volumetricFog?: boolean | VolumetricFogOptions;
	sunShafts?: boolean | ScreenSpaceSunShaftsOptions;
	bokehDoF?: boolean | BokehDoFOptions;
	anamorphicFlare?: boolean | AnamorphicFlareOptions;
	lensEffects?: boolean | LensEffectsOptions;
	cinePost?: boolean | CinePostOptions;
	agx?: boolean | AgXLookName | string | { look?: AgXLookName | string; exposure?: number };
	preserveRendererToneMapping?: boolean;
	irradianceVolume?: Record<string, unknown> | boolean | null;
	lut?: string | Data3DTextureLike | { texture: Data3DTextureLike } | null;
	lutIntensity?: number;
	lutSize?: number;
	lutOptions?: LUTPostOptions | null;
	look?: string | null;
	lens?: string | null;
	lensOverrides?: Record<string, unknown> | null;
	lightRig?: Object3DLike | null;
	accumulator?: boolean | Record<string, unknown>;
	sunDirection?: Vec3Input | null;
	fps?: number;
	warmUpFrames?: number;
	onWarmUpTick?: ( ( warmUpIndex: number, totalWarmUpFrames: number, dtSeconds: number, pipeline: CinemaPipeline ) => void ) | null;
	warmUpMode?: 'hold' | 'preroll';
	warmUpRenderPass?: boolean;
	passOptions?: RenderTargetOptionsLike | null;
}

export interface CinemaPipelineNodes {
	scenePass: TSLNodeLike | null;
	gi: CinematicGI | null;
	contactShadows: ScreenSpaceContactShadowsNode | null;
	volumetricFog: VolumetricFogNode | null;
	sunShafts: ScreenSpaceSunShaftsNode | null;
	bokehDoF: BokehDoFNode | null;
	anamorphicFlare: AnamorphicFlareNode | null;
	lensEffects: LensEffectsNode | null;
	cinePost: CinePostNode | null;
	lutPost: LUTPostNode | null;
}

export interface WebGPURendererLike {
	readonly domElement?: unknown;
	toneMapping?: number;
	toneMappingExposure?: number;
	outputColorSpace?: string;
	autoClear?: boolean;
	render?( scene: SceneLike, camera: CameraLike ): unknown;
	setRenderTarget?( target: RenderTargetLike | null ): void;
}

export declare class CinemaPipeline {
	readonly isCinemaPipeline: true;
	renderer: WebGPURendererLike;
	scene: SceneLike;
	camera: CameraLike;
	nodes: CinemaPipelineNodes;
	renderPipeline: Record<string, unknown>;
	accumulator: Record<string, unknown> | null;
	outputNode: TSLNodeLike;
	irradianceVolume: Record<string, unknown> | null;

	warmUpFrames: number;
	onWarmUpTick: ( ( warmUpIndex: number, totalWarmUpFrames: number, dtSeconds: number, pipeline: CinemaPipeline ) => void ) | null;
	warmUpMode: 'hold' | 'preroll';

	constructor( renderer: WebGPURendererLike, scene: SceneLike, camera: CameraLike, options?: CinemaPipelineOptions );

	setLook( presetName: string ): this;
	setAgXLook( lookName: AgXLookName | string ): this;
	setLens( profileName: string, overrides?: Record<string, unknown> ): this;
	setLUT( presetOrTexture: string | Data3DTextureLike | { texture: Data3DTextureLike } | null, intensity?: number ): this;
	notifyCameraCut( options?: { warmUpFrames?: number; onWarmUpTick?: ( warmUpIndex: number, totalWarmUpFrames: number, dtSeconds: number, pipeline: CinemaPipeline ) => void } ): this;
	warmUpShotCut(
		count?: number,
		updateSceneFn?: ( ( timeSeconds: number, frameFloat: number, sample?: Record<string, unknown> | null ) => void ) | null,
		options?: { baseFrame?: number; mode?: 'hold' | 'preroll'; renderPass?: boolean; onWarmUpTick?: ( warmUpIndex: number, totalWarmUpFrames: number, dtSeconds: number, pipeline: CinemaPipeline ) => void }
	): { warmUpFramesExecuted: number; warmUpRenderPasses: number };
	syncFrame( frameIndex: number, options?: { sunDirection?: Vec3Input; sunPosition?: Vec3Input; contactShadowLight?: unknown } ): this;
	renderFrame( frameIndex: number, updateSceneFn?: ( ( time: number, frame?: number, sample?: Record<string, unknown> | null ) => void ) | null, outputTarget?: unknown ): Record<string, unknown>;
	dispose(): void;
}

export declare function createCinemaPipeline(
	renderer: WebGPURendererLike,
	scene: SceneLike,
	camera: CameraLike,
	options?: CinemaPipelineOptions
): CinemaPipeline;

// ---------------------------------------------------------------------------
// RainPuddleRipplesNode (`examples/jsm/tsl/materials/RainPuddleRipplesNode.js`)
// ---------------------------------------------------------------------------

export type RainSurfacePresetName =
	| 'WET_ASPHALT'
	| 'RAINY_COBBLESTONE'
	| 'MONSOON_CONCRETE'
	| 'NIGHT_NEON_STREET';

export interface RainSurfacePresetConfig {
	readonly name: RainSurfacePresetName;
	readonly baseColor: number;
	readonly puddleTint: number;
	readonly dryRoughness: number;
	readonly puddleRoughness: number;
	readonly wetDarken: number;
	readonly puddleCoverage: number;
	readonly puddleScale: number;
	readonly rainIntensity: number;
	readonly rippleScale: number;
	readonly rippleStrength: number;
	readonly clearcoatStrength: number;
}

export declare const RAIN_SURFACE_PRESETS: Readonly<Record<RainSurfacePresetName, RainSurfacePresetConfig>>;

export interface RainRipplesOptions {
	time?: number | TSLNodeLike;
	rainIntensity?: number | TSLNodeLike;
	puddleCoverage?: number | TSLNodeLike;
	rippleScale?: number | TSLNodeLike;
	rippleStrength?: number | TSLNodeLike;
	puddleScale?: number | TSLNodeLike;
}

export interface RainRipplesUniforms {
	time: TSLUniformNode<number>;
	rainIntensity: TSLUniformNode<number>;
	puddleCoverage: TSLUniformNode<number>;
	rippleScale: TSLUniformNode<number>;
	rippleStrength: TSLUniformNode<number>;
	puddleScale: TSLUniformNode<number>;
}

export interface RainRipplesNodeResult {
	normalOffset: TSLNodeLike;
	rippleHeight: TSLNodeLike;
	puddleMask: TSLNodeLike;
	uniforms: RainRipplesUniforms;
}

export interface RainPuddleMaterialOptions extends RainRipplesOptions {
	preset?: RainSurfacePresetName | string;
	baseColor?: ColorInput;
	puddleTint?: ColorInput;
	dryRoughness?: number | TSLNodeLike;
	puddleRoughness?: number | TSLNodeLike;
	wetDarken?: number | TSLNodeLike;
	clearcoatStrength?: number | TSLNodeLike;
	metalness?: number;
	name?: string;
}

export interface RainPuddleMaterialLike extends MeshPhysicalNodeMaterialLike {
	setTime( t: number ): RainPuddleMaterialLike;
}

export declare function rainRipplesNormalNode( options?: RainRipplesOptions ): RainRipplesNodeResult;
export declare function createRainPuddleMaterial(
	options?: RainPuddleMaterialOptions | RainSurfacePresetName | string,
	presetOverrides?: RainPuddleMaterialOptions
): RainPuddleMaterialLike;

// ---------------------------------------------------------------------------
// SnowAccumulationNode (`examples/jsm/tsl/materials/SnowAccumulationNode.js`)
// ---------------------------------------------------------------------------

export type AccumulationPresetName = 'SNOW' | 'MOSS' | 'DUST' | 'FROST';

export interface AccumulationPresetConfig {
	readonly name: AccumulationPresetName;
	readonly tintColor: number;
	readonly sparkleColor: number;
	readonly roughness: number;
	readonly threshold: number;
	readonly softness: number;
	readonly noiseScale: number;
	readonly noiseStrength: number;
	readonly sparkleScale: number;
	readonly sparkleStrength: number;
	readonly amount: number;
}

export declare const ACCUMULATION_PRESETS: Readonly<Record<AccumulationPresetName, AccumulationPresetConfig>>;

export interface AccumulationMaskOptions {
	preset?: AccumulationPresetName | string;
	amount?: number | TSLNodeLike;
	threshold?: number | TSLNodeLike;
	softness?: number | TSLNodeLike;
	noiseScale?: number | TSLNodeLike;
	noiseStrength?: number | TSLNodeLike;
	sparkleScale?: number | TSLNodeLike;
	sparkleStrength?: number | TSLNodeLike;
}

export interface AccumulationMaskResult {
	mask: TSLNodeLike;
	sparkle: TSLNodeLike;
	uniforms: {
		amount: TSLUniformNode<number>;
		threshold: TSLUniformNode<number>;
		softness: TSLUniformNode<number>;
		noiseScale: TSLUniformNode<number>;
		noiseStrength: TSLUniformNode<number>;
		sparkleScale: TSLUniformNode<number>;
		sparkleStrength: TSLUniformNode<number>;
	};
}

export interface TopAccumulationOptions extends AccumulationMaskOptions {
	tintColor?: ColorInput;
	sparkleColor?: ColorInput;
	roughness?: number | TSLNodeLike;
	targetRoughness?: number | TSLNodeLike;
}

export declare function accumulationMaskNode( options?: AccumulationMaskOptions ): AccumulationMaskResult;
export declare function applyTopAccumulation<TMaterial extends MaterialLike = MeshPhysicalNodeMaterialLike>(
	material?: TMaterial | null,
	options?: TopAccumulationOptions | AccumulationPresetName | string
): MeshPhysicalNodeMaterialLike;

// ---------------------------------------------------------------------------
// AgXColorNode (`examples/jsm/tsl/display/AgXColorNode.js`)
// ---------------------------------------------------------------------------

export type AgXLookName = 'BASE' | 'PUNCHY' | 'HIGH_CONTRAST' | 'LOW_CONTRAST' | 'GOLDEN' | 'GREYSCALE';

export interface AgXLookPreset {
	readonly name: AgXLookName;
	readonly label: string;
	readonly description: string;
	readonly slope: readonly [ number, number, number ];
	readonly offset: readonly [ number, number, number ];
	readonly power: readonly [ number, number, number ];
	readonly saturation: number;
}

export declare const AGX_LOOKS: Readonly<Record<AgXLookName, AgXLookPreset>>;

export interface AgXColorOptions {
	exposure?: number | TSLNodeLike;
	look?: AgXLookName | string;
	lookSlope?: Vec3Input | TSLNodeLike;
	lookOffset?: Vec3Input | TSLNodeLike;
	lookPower?: Vec3Input | TSLNodeLike;
	lookSaturation?: number | TSLNodeLike;
	applySRGBOutput?: boolean;
}

export declare class AgXColorNode implements TSLNodeLike {
	readonly isNode: true;
	readonly isAgXColorNode: true;
	inputNode: TSLNodeLike;
	exposure: TSLUniformNode<number> | TSLNodeLike;
	look: AgXLookName;
	lookSlope: TSLUniformNode<Vector3Like> | TSLNodeLike;
	lookOffset: TSLUniformNode<Vector3Like> | TSLNodeLike;
	lookPower: TSLUniformNode<Vector3Like> | TSLNodeLike;
	lookSaturation: TSLUniformNode<number> | TSLNodeLike;
	applySRGBOutput: boolean;

	constructor( inputNode: TSLNodeLike, options?: AgXColorOptions );

	setLook( lookName: AgXLookName | string ): this;
	setup( builder?: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare function agxToneMapping( inputNode: TSLNodeLike, options?: AgXColorOptions ): AgXColorNode;

export declare function evaluateAgXRGB(
	r: number,
	g: number,
	b: number,
	options?: {
		exposure?: number;
		look?: AgXLookName | string;
		lookSlope?: Vec3Input | number;
		lookOffset?: Vec3Input | number;
		lookPower?: Vec3Input | number;
		lookSaturation?: number;
		applySRGBOutput?: boolean;
		target?: [ number, number, number ];
	}
): [ number, number, number ];

export declare function kullaContyEnergyCompensation(
	roughnessNode: number | TSLNodeLike,
	f0Node: Vec3Input | number | TSLNodeLike,
	nDotVNode?: number | TSLNodeLike
): TSLNodeLike;

// ---------------------------------------------------------------------------
// IrradianceVolumeNode (`examples/jsm/tsl/lighting/IrradianceVolumeNode.js`)
// ---------------------------------------------------------------------------

export interface IrradianceVolumeSampleOptions {
	intensity?: number;
	normalBias?: number;
	borderFade?: number;
}

export interface IrradianceVolumeUniforms {
	min: TSLUniformNode<Vector3Like>;
	max: TSLUniformNode<Vector3Like>;
	resolution: TSLUniformNode<Vector3Like>;
	intensity: TSLUniformNode<number>;
	normalBias: TSLUniformNode<number>;
	borderFade: TSLUniformNode<number>;
	syncFromVolume(): void;
}

export declare function sampleIrradianceVolume(
	worldPosNode: TSLNodeLike,
	worldNormalNode: TSLNodeLike,
	volume: Record<string, unknown>,
	options?: IrradianceVolumeSampleOptions
): TSLNodeLike & { irradianceUniforms: IrradianceVolumeUniforms };

export declare function applyIrradianceVolume<TMaterial extends MaterialLike = MeshPhysicalNodeMaterialLike>(
	material: TMaterial,
	volume: Record<string, unknown>,
	options?: IrradianceVolumeSampleOptions
): MeshPhysicalNodeMaterialLike;

export declare function applyIrradianceVolumeToScene(
	root: Object3DLike,
	volume: Record<string, unknown>,
	options?: IrradianceVolumeSampleOptions & { filter?: ( mesh: MeshLike ) => boolean }
): { appliedCount: number; materials: MeshPhysicalNodeMaterialLike[] };

// ---------------------------------------------------------------------------
// BlueNoiseSTBN (`examples/jsm/tsl/display/BlueNoiseSTBN.js`)
// ---------------------------------------------------------------------------

export interface STBNTileOptions {
	size?: number;
	depth?: number;
	seed?: number;
	cache?: boolean;
}

export interface STBNTileResult {
	data: Uint8Array;
	size: number;
	depth: number;
	seed: number;
}

export interface SampleSTBNOptions {
	texture?: Data3DTextureLike | TSLNodeLike | null;
	size?: number;
	depth?: number;
	seed?: number;
	resolution?: Vec2Input | TSLNodeLike | null;
}

export declare function generateSTBNTile( options?: STBNTileOptions ): STBNTileResult;
export declare function createSTBNTexture( options?: STBNTileOptions ): Data3DTextureLike;
export declare function sampleSTBN(
	screenUVNode?: TSLNodeLike | null,
	frameIndexNode?: number | TSLNodeLike | null,
	options?: SampleSTBNOptions
): TSLNodeLike;
export declare function interleavedGradientNoise(
	pixelCoordNode?: TSLNodeLike | null,
	frameIndexNode?: number | TSLNodeLike | null
): TSLNodeLike;

// ---------------------------------------------------------------------------
// ScreenSpaceContactShadowsNode (`examples/jsm/tsl/display/ScreenSpaceContactShadowsNode.js`)
// ---------------------------------------------------------------------------

export interface ScreenSpaceContactShadowsOptions {
	lightDirection?: Vec3Input | TSLNodeLike;
	light?: unknown;
	maxDistance?: number | TSLNodeLike;
	thickness?: number | TSLNodeLike;
	bias?: number | TSLNodeLike;
	intensity?: number | TSLNodeLike;
	fadeDistance?: number | TSLNodeLike;
	softness?: number | TSLNodeLike;
	shadowColor?: Vec3Input | ColorInput | TSLNodeLike;
	frameIndex?: number | TSLNodeLike;
	steps?: number;
	useSTBN?: boolean;
	resolution?: Vec2Input | TSLNodeLike;
	reversedDepth?: boolean;
}

export declare class ScreenSpaceContactShadowsNode implements TSLNodeLike {
	readonly isNode: true;
	readonly isScreenSpaceContactShadowsNode: true;
	colorNode: TSLNodeLike;
	depthNode: TSLNodeLike | null;
	camera: CameraLike | null;
	steps: number;
	useSTBN: boolean;
	lightDirection: TSLUniformNode<Vector3Like> | TSLNodeLike;
	maxDistance: TSLUniformNode<number> | TSLNodeLike;
	thickness: TSLUniformNode<number> | TSLNodeLike;
	bias: TSLUniformNode<number> | TSLNodeLike;
	intensity: TSLUniformNode<number> | TSLNodeLike;
	fadeDistance: TSLUniformNode<number> | TSLNodeLike;
	softness: TSLUniformNode<number> | TSLNodeLike;
	shadowColor: TSLUniformNode<Vector3Like> | TSLNodeLike;
	frameIndex: TSLUniformNode<number> | TSLNodeLike;

	constructor(
		colorNode: TSLNodeLike,
		depthNode?: TSLNodeLike | null,
		cameraOrOptions?: CameraLike | ScreenSpaceContactShadowsOptions | null,
		options?: ScreenSpaceContactShadowsOptions
	);

	syncCamera( camera?: CameraLike | null ): this;
	syncLight( light: unknown ): this;
	setFrame( frameIndex: number ): this;
	updateBefore( frame?: NodeFrameLike ): void;
	setup( builder?: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare function contactShadows(
	colorNode: TSLNodeLike,
	depthNode?: TSLNodeLike | null,
	cameraOrOptions?: CameraLike | ScreenSpaceContactShadowsOptions | null,
	options?: ScreenSpaceContactShadowsOptions
): ScreenSpaceContactShadowsNode;

// ---------------------------------------------------------------------------
// LayeredMaterialNode (`examples/jsm/tsl/materials/LayeredMaterialNode.js`)
// ---------------------------------------------------------------------------

export type SubstratePresetName =
	| 'CAR_PAINT_METALLIC'
	| 'WEATHERED_BRONZE_PATINA'
	| 'WET_COBBLESTONE_COAT'
	| 'CHIPPED_PAINT_METAL'
	| 'DUSTY_STUDIO_CLAY'
	| 'FROSTED_GLASS_COAT';

export type SubstrateLayerType = 'paint' | 'coat' | 'dust' | 'wet' | 'patina' | 'wear' | 'rust' | 'moss';

export interface SubstrateLayerSpec {
	type: SubstrateLayerType;
	amount?: number;
	color?: ColorInput | Vec3Input;
	roughness?: number;
	metalness?: number;
	ior?: number;
	thickness?: number;
	absorption?: Vec3Input | ColorInput;
	porosity?: number;
	slopeMin?: number;
	slopeMax?: number;
	noiseScale?: number;
	noiseContrast?: number;
	threshold?: number;
}

export interface SubstrateMaterialConfig {
	name?: string;
	energyCompensation?: boolean;
	noiseScale?: number;
	base?: {
		color?: ColorInput | Vec3Input;
		roughness?: number;
		metalness?: number;
		clearcoat?: number;
		clearcoatRoughness?: number;
		ior?: number;
	};
	layers?: ReadonlyArray<SubstrateLayerSpec>;
	side?: number;
	transparent?: boolean;
	opacity?: number;
}

export interface LayeredMaterialNodesResult {
	colorNode: TSLNodeLike;
	roughnessNode: TSLNodeLike;
	metalnessNode: TSLNodeLike;
	clearcoatNode: TSLNodeLike;
	clearcoatRoughnessNode: TSLNodeLike;
	iorNode: TSLNodeLike;
	energyCompensationNode: TSLNodeLike;
	uniforms: Record<string, TSLUniformNode<unknown>>;
	layerUniforms: Array<Record<string, unknown>>;
	presetName: string | null;
}

export declare const SUBSTRATE_PRESETS: Readonly<Record<SubstratePresetName, Readonly<SubstrateMaterialConfig>>>;
export declare function buildLayeredMaterialNodes(
	presetOrConfig?: SubstratePresetName | SubstrateMaterialConfig | string,
	overrides?: Partial<SubstrateMaterialConfig>
): LayeredMaterialNodesResult;
export declare function createLayeredMaterial(
	presetOrConfig?: SubstratePresetName | SubstrateMaterialConfig | string,
	overrides?: Partial<SubstrateMaterialConfig>
): MeshPhysicalNodeMaterialLike & {
	layeredPreset: string | null;
	layeredUniforms: Record<string, TSLUniformNode<unknown>>;
	layerUniforms: Array<Record<string, unknown>>;
	energyCompensationNode: TSLNodeLike;
	setLayerAmount( indexOrType: number | SubstrateLayerType | string, amount: number ): MeshPhysicalNodeMaterialLike;
};
export declare function applyMaterialLayer<TMaterial extends MaterialLike = MeshPhysicalNodeMaterialLike>(
	material: TMaterial,
	layerConfig: SubstrateLayerSpec
): { material: TMaterial; uniforms: Record<string, unknown> };

// ---------------------------------------------------------------------------
// MusicVideoFXNode (`examples/jsm/tsl/display/MusicVideoFXNode.js`)
// ---------------------------------------------------------------------------

export type MusicVideoFXPresetName =
	| 'CLEAN_POP'
	| 'HYPERPOP_GLITCH'
	| 'RETRO_VHS'
	| 'NEON_CLUB'
	| 'DREAMY_LIQUID'
	| 'INDIE_FILM'
	| 'HYPE_DROP'
	| 'AMV_KHANTRAST'
	| 'MANGA_IMPACT'
	| 'SCRAPBOOK_PAPER'
	| 'RAIN_GLASS_MACRO'
	| 'RETRO_CRT_LOFI';

export interface MusicVideoFXPresetConfig {
	readonly id: MusicVideoFXPresetName;
	readonly zoomPunch: number;
	readonly rgbSplit: number;
	readonly glitchAmount: number;
	readonly vhsScanlines: number;
	readonly liquidWarp: number;
	readonly flashOnCut: number;
	readonly lightLeakStrength: number;
	readonly lightLeakTint: readonly [ number, number, number ];
	readonly grainAmount: number;
	readonly vignetteAmount: number;
	readonly shakeAmount?: number;
	readonly deepGlow?: number;
	readonly impactOnDrop?: number;
	readonly halftoneAmount?: number;
	readonly rainGlassAmount?: number;
	readonly crtCurveAmount?: number;
	readonly paperGrainAmount?: number;
}

export declare const MUSIC_VIDEO_FX_PRESETS: Readonly<Record<MusicVideoFXPresetName, MusicVideoFXPresetConfig>>;

export interface MusicVideoFXOptions {
	preset?: MusicVideoFXPresetName | string;
	uvNode?: TSLNodeLike | null;
	time?: number | TSLNodeLike;
	zoomPunch?: number | TSLNodeLike;
	rgbSplit?: number | TSLNodeLike;
	glitchAmount?: number | TSLNodeLike;
	vhsScanlines?: number | TSLNodeLike;
	liquidWarp?: number | TSLNodeLike;
	flashAmount?: number | TSLNodeLike;
	flashColor?: Vec3Input | ColorInput | TSLNodeLike;
	lightLeakStrength?: number | TSLNodeLike;
	lightLeakTint?: Vec3Input | ColorInput | TSLNodeLike;
	grainAmount?: number | TSLNodeLike;
	vignetteAmount?: number | TSLNodeLike;
	shakeAmount?: number | TSLNodeLike;
	deepGlow?: number | TSLNodeLike;
	impactFrame?: number | TSLNodeLike;
	halftoneAmount?: number | TSLNodeLike;
	rainGlassAmount?: number | TSLNodeLike;
	crtCurveAmount?: number | TSLNodeLike;
	paperGrainAmount?: number | TSLNodeLike;
}

export declare class MusicVideoFXNode implements TSLNodeLike {
	static readonly type: 'MusicVideoFXNode';

	readonly isNode: true;
	readonly isMusicVideoFXNode: true;
	presetName: string;
	inputNode: TSLNodeLike;
	uvNode: TSLNodeLike | null;
	time: TSLUniformNode<number> | TSLNodeLike;
	zoomPunch: TSLUniformNode<number> | TSLNodeLike;
	rgbSplit: TSLUniformNode<number> | TSLNodeLike;
	glitchAmount: TSLUniformNode<number> | TSLNodeLike;
	vhsScanlines: TSLUniformNode<number> | TSLNodeLike;
	liquidWarp: TSLUniformNode<number> | TSLNodeLike;
	flashAmount: TSLUniformNode<number> | TSLNodeLike;
	flashColor: TSLUniformNode<Vector3Like> | TSLNodeLike;
	lightLeakStrength: TSLUniformNode<number> | TSLNodeLike;
	lightLeakTint: TSLUniformNode<Vector3Like> | TSLNodeLike;
	grainAmount: TSLUniformNode<number> | TSLNodeLike;
	vignetteAmount: TSLUniformNode<number> | TSLNodeLike;
	shakeAmount: TSLUniformNode<number> | TSLNodeLike;
	deepGlow: TSLUniformNode<number> | TSLNodeLike;
	impactFrame: TSLUniformNode<number> | TSLNodeLike;
	halftoneAmount: TSLUniformNode<number> | TSLNodeLike;
	rainGlassAmount: TSLUniformNode<number> | TSLNodeLike;
	crtCurveAmount: TSLUniformNode<number> | TSLNodeLike;
	paperGrainAmount: TSLUniformNode<number> | TSLNodeLike;

	constructor( inputNode: TSLNodeLike, options?: MusicVideoFXOptions );

	setPreset( presetName: MusicVideoFXPresetName | string ): this;
	syncBeat( beatState?: Record<string, unknown>, cutFlash?: number ): this;
	setup(): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare function musicVideoFX(
	inputNode: TSLNodeLike,
	options?: MusicVideoFXOptions
): MusicVideoFXNode;

export declare function compositeBehindSubjectNode(
	bgVideoNode: TSLNodeLike,
	lyricOverlayNode: TSLNodeLike,
	subjectMatteNode: TSLNodeLike,
	options?: {
		matteThreshold?: number | TSLNodeLike;
		matteSoftness?: number | TSLNodeLike;
		lyricOpacity?: number | TSLNodeLike;
	}
): TSLNodeLike;

// ---------------------------------------------------------------------------
// EnvironmentalLyricNode (`examples/jsm/tsl/display/EnvironmentalLyricNode.js`)
// ---------------------------------------------------------------------------

export type EnvLyricPresetName =
	| 'NEON_WET_STREET'
	| 'WALL_GRAFFITI_NEON'
	| 'ROAD_PROJECTION'
	| 'HOLOGRAM_STAGE'
	| 'SKY_MONOLITH'
	| 'SUNLIT_BILLBOARD';

export interface EnvLyricPresetConfig {
	readonly id: EnvLyricPresetName;
	readonly label: string;
	readonly placement: string;
	readonly recommendedStyle: string;
	readonly lightSpillStrength: number;
	readonly lightSpillRadius: number;
	readonly reflectionStrength: number;
	readonly groundHorizonY: number;
	readonly reflectionStretch: number;
	readonly reflectionRipple: number;
	readonly surfaceDisplace: number;
	readonly surfaceBlend: number;
	readonly castShadowStrength: number;
	readonly castShadowOffset: readonly [ number, number ];
	readonly shockwaveStrength: number;
	readonly hazeStrength: number;
	readonly hazeTint: readonly [ number, number, number ];
	readonly lightWrapStrength: number;
	readonly foregroundHeadlightWrap: number;
}

export declare const ENV_LYRIC_PRESETS: Readonly<Record<EnvLyricPresetName, EnvLyricPresetConfig>>;

export interface EnvironmentalLyricOptions {
	preset?: EnvLyricPresetName | string;
	occlusionNode?: TSLNodeLike | null;
	uvNode?: TSLNodeLike | null;
	time?: number | TSLNodeLike;
	beatKick?: number | TSLNodeLike;
	dropKick?: number | TSLNodeLike;
	beatPhase?: number | TSLNodeLike;
	lightSpillStrength?: number | TSLNodeLike;
	lightSpillRadius?: number | TSLNodeLike;
	reflectionStrength?: number | TSLNodeLike;
	groundHorizonY?: number | TSLNodeLike;
	reflectionStretch?: number | TSLNodeLike;
	reflectionRipple?: number | TSLNodeLike;
	surfaceDisplace?: number | TSLNodeLike;
	surfaceBlend?: number | TSLNodeLike;
	castShadowStrength?: number | TSLNodeLike;
	castShadowOffset?: readonly [ number, number ] | TSLNodeLike;
	shockwaveStrength?: number | TSLNodeLike;
	hazeStrength?: number | TSLNodeLike;
	hazeTint?: Vec3Input | ColorInput | TSLNodeLike;
	lightWrapStrength?: number | TSLNodeLike;
	foregroundHeadlightWrap?: number | TSLNodeLike;
}

export declare class EnvironmentalLyricNode implements TSLNodeLike {
	static readonly type: 'EnvironmentalLyricNode';

	readonly isNode: true;
	readonly isEnvironmentalLyricNode: true;
	presetName: string;
	videoNode: TSLNodeLike;
	lyricNode: TSLNodeLike;
	occlusionNode: TSLNodeLike | null;
	uvNode: TSLNodeLike | null;
	time: TSLUniformNode<number> | TSLNodeLike;
	beatKick: TSLUniformNode<number> | TSLNodeLike;
	dropKick: TSLUniformNode<number> | TSLNodeLike;
	beatPhase: TSLUniformNode<number> | TSLNodeLike;
	lightSpillStrength: TSLUniformNode<number> | TSLNodeLike;
	lightSpillRadius: TSLUniformNode<number> | TSLNodeLike;
	reflectionStrength: TSLUniformNode<number> | TSLNodeLike;
	groundHorizonY: TSLUniformNode<number> | TSLNodeLike;
	reflectionStretch: TSLUniformNode<number> | TSLNodeLike;
	reflectionRipple: TSLUniformNode<number> | TSLNodeLike;
	surfaceDisplace: TSLUniformNode<number> | TSLNodeLike;
	surfaceBlend: TSLUniformNode<number> | TSLNodeLike;
	castShadowStrength: TSLUniformNode<number> | TSLNodeLike;
	castShadowOffset: TSLUniformNode<Vector2Like> | TSLNodeLike;
	shockwaveStrength: TSLUniformNode<number> | TSLNodeLike;
	hazeStrength: TSLUniformNode<number> | TSLNodeLike;
	hazeTint: TSLUniformNode<Vector3Like> | TSLNodeLike;
	lightWrapStrength: TSLUniformNode<number> | TSLNodeLike;
	foregroundHeadlightWrap: TSLUniformNode<number> | TSLNodeLike;

	constructor( videoNode: TSLNodeLike, lyricNode: TSLNodeLike, options?: EnvironmentalLyricOptions );

	setPreset( presetName: EnvLyricPresetName | string ): this;
	syncBeat( beatState?: Record<string, unknown> ): this;
	setup(): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare function environmentalLyricComposite(
	videoNode: TSLNodeLike,
	lyricNode: TSLNodeLike,
	options?: EnvironmentalLyricOptions
): EnvironmentalLyricNode;

// ---------------------------------------------------------------------------
// VolumetricFireSmokeNode (`examples/jsm/tsl/display/VolumetricFireSmokeNode.js`)
// ---------------------------------------------------------------------------

export type FireSmokePresetName =
	| 'CAMPFIRE_TORCH'
	| 'BONFIRE_PLUME'
	| 'PLASMA_EXPLOSION'
	| 'MAGIC_ARCANE_FIRE'
	| 'SMOLDERING_SMOKE';

export interface FireSmokePresetConfig {
	readonly id: FireSmokePresetName;
	readonly label: string;
	readonly coreColor: readonly [ number, number, number ];
	readonly midColor: readonly [ number, number, number ];
	readonly smokeColor: readonly [ number, number, number ];
	readonly [ key: string ]: unknown;
}

export declare const FIRE_SMOKE_PRESETS: Readonly<Record<FireSmokePresetName, FireSmokePresetConfig>>;

export interface VolumetricFireMaterialOptions {
	preset?: FireSmokePresetName | string;
	time?: number | TSLNodeLike;
	intensity?: number;
	turbulence?: number;
	riseSpeed?: number;
	smokeRatio?: number;
	coreColor?: Vec3ColorInput;
	midColor?: Vec3ColorInput;
	smokeColor?: Vec3ColorInput;
	opacity?: number;
}

export declare function volumetricFireSmokeMaterial(
	options?: FireSmokePresetName | string | VolumetricFireMaterialOptions,
	presetOverrides?: VolumetricFireMaterialOptions
): MeshBasicNodeMaterialLike & {
	uniforms: Record<string, TSLUniformNode<unknown>>;
	setPreset?( name: FireSmokePresetName | string ): void;
};

export interface VolumetricFireEmitterOptions extends VolumetricFireMaterialOptions {
	radius?: number;
	height?: number;
	sliceCount?: number;
	emberCount?: number;
	enableLight?: boolean;
	lightIntensity?: number;
	lightDistance?: number;
	seed?: number;
}

export declare class VolumetricFireEmitter implements Object3DLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isVolumetricFireEmitter: true;
	name: string;
	type: string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	presetName: FireSmokePresetName | string;
	material: NodeMaterialLike;
	light: LightLike | null;
	emberMesh: MeshLike | null;

	constructor( options?: VolumetricFireEmitterOptions );

	setPreset( name: FireSmokePresetName | string ): this;
	evaluate( timeSeconds: number ): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// HeroCharacterShaders (`examples/jsm/tsl/materials/HeroCharacterShaders.js`)
// ---------------------------------------------------------------------------

export type HairShaderPresetName =
	| 'ANIME_JET_BLACK'
	| 'GOLDEN_SUNSET'
	| 'CRIMSON_HERO'
	| 'CHESTNUT_PIXAR'
	| 'SILVER_MYSTIC';

export type EyeShaderPresetName =
	| 'WARM_AMBER'
	| 'OCEAN_BLUE'
	| 'EMERALD_BRIGHT'
	| 'CRIMSON_ANIME'
	| 'HAZEL_PIXAR';

export interface HairShaderPresetConfig {
	readonly id: HairShaderPresetName;
	readonly baseColor: readonly [ number, number, number ];
	readonly primarySpecColor: readonly [ number, number, number ];
	readonly secondarySpecColor: readonly [ number, number, number ];
	readonly [ key: string ]: unknown;
}

export interface EyeShaderPresetConfig {
	readonly id: EyeShaderPresetName;
	readonly irisOuter: readonly [ number, number, number ];
	readonly irisInner: readonly [ number, number, number ];
	readonly scleraColor: readonly [ number, number, number ];
	readonly [ key: string ]: unknown;
}

export declare const HAIR_SHADER_PRESETS: Readonly<Record<HairShaderPresetName, HairShaderPresetConfig>>;
export declare const EYE_SHADER_PRESETS: Readonly<Record<EyeShaderPresetName, EyeShaderPresetConfig>>;

export interface AnisotropicHairMaterialOptions {
	preset?: HairShaderPresetName | string;
	baseColor?: Vec3ColorInput;
	tipColor?: Vec3ColorInput;
	primarySpecColor?: Vec3ColorInput;
	secondarySpecColor?: Vec3ColorInput;
	primaryShift?: number;
	secondaryShift?: number;
	roughness?: number;
	anisotropyStrength?: number;
	rimStrength?: number;
	lightDirection?: Vec3DirInput;
}

export declare function createAnisotropicHairMaterial(
	options?: HairShaderPresetName | string | AnisotropicHairMaterialOptions,
	presetOverrides?: AnisotropicHairMaterialOptions
): MeshStandardNodeMaterialLike & { uniforms: Record<string, TSLUniformNode<unknown>> };

export interface ExpressiveEyeMaterialOptions {
	preset?: EyeShaderPresetName | string;
	irisOuter?: Vec3ColorInput;
	irisInner?: Vec3ColorInput;
	scleraColor?: Vec3ColorInput;
	pupilRadius?: number;
	irisRadius?: number;
	limbalRingStrength?: number;
	causticStrength?: number;
	catchlightStrength?: number;
	lightDirection?: Vec3DirInput;
}

export declare function createExpressiveEyeMaterial(
	options?: EyeShaderPresetName | string | ExpressiveEyeMaterialOptions,
	presetOverrides?: ExpressiveEyeMaterialOptions
): MeshPhysicalNodeMaterialLike & { uniforms: Record<string, TSLUniformNode<unknown>> };

export interface ExpressiveEyePairOptions extends ExpressiveEyeMaterialOptions {
	eyeRadius?: number;
	separation?: number;
	corneaScale?: number;
}

export interface ExpressiveEyePairHandle extends Object3DLike {
	readonly isExpressiveEyePair: true;
	leftEye: MeshLike;
	rightEye: MeshLike;
	material: NodeMaterialLike;
	setPupilDilation( radius: number ): void;
	lookAtTarget( target: Vector3Like | readonly [ number, number, number ] ): void;
	dispose(): void;
}

export declare function buildExpressiveEyePair( options?: ExpressiveEyePairOptions ): ExpressiveEyePairHandle;

// ---------------------------------------------------------------------------
// VideoCompositorNode (`examples/jsm/tsl/display/VideoCompositorNode.js`)
// ---------------------------------------------------------------------------

export type CompositorBlendMode =
	| 'NORMAL'
	| 'SCREEN'
	| 'ADD'
	| 'MULTIPLY'
	| 'OVERLAY'
	| 'SOFT_LIGHT'
	| 'LIGHTEN'
	| 'DARKEN';

export type CompositorSplitLayout =
	| 'SIDE_BY_SIDE'
	| 'TOP_BOTTOM'
	| 'MANGA_DIAGONAL_3'
	| 'QUAD_GRID'
	| 'PIP_CORNER';

export declare const BLEND_MODES: Readonly<Record<CompositorBlendMode, CompositorBlendMode>>;
export declare const SPLIT_LAYOUTS: Readonly<Record<CompositorSplitLayout, CompositorSplitLayout>>;

export interface BlendLayersOptions {
	blendMode?: CompositorBlendMode | string;
	opacity?: number | TSLNodeLike;
	maskNode?: TSLNodeLike | null;
	invertMask?: boolean;
}

export declare function blendLayersNode(
	baseNode: TSLNodeLike,
	topNode: TSLNodeLike,
	options?: BlendLayersOptions
): TSLNodeLike;

export interface ChromaKeyDespillOptions {
	keyColor?: Vec3ColorInput | TSLNodeLike;
	similarity?: number | TSLNodeLike;
	smoothness?: number | TSLNodeLike;
	despill?: number | TSLNodeLike;
	lightWrap?: number | TSLNodeLike;
	edgeFeather?: number | TSLNodeLike;
}

export declare function chromaKeyDespillNode(
	fgNode: TSLNodeLike,
	bgNode?: TSLNodeLike | null,
	options?: ChromaKeyDespillOptions
): TSLNodeLike;

export interface MultiPanelCompositeOptions {
	layout?: CompositorSplitLayout | string;
	borderWidth?: number | TSLNodeLike;
	borderColor?: Vec3ColorInput | TSLNodeLike;
	splitRatio?: number | TSLNodeLike;
	diagonalAngle?: number | TSLNodeLike;
	pipRect?: readonly [ number, number, number, number ];
	uvNode?: TSLNodeLike | null;
}

export declare function multiPanelCompositeNode(
	panelNodes: ReadonlyArray<TSLNodeLike>,
	options?: MultiPanelCompositeOptions
): TSLNodeLike;

export interface CompositorLayerEntry {
	name: string;
	node: TSLNodeLike;
	blendMode: CompositorBlendMode | string;
	opacity: TSLUniformNode<number> | TSLNodeLike;
	maskNode: TSLNodeLike | null;
	enabled: boolean;
}

export declare class VideoCompositorNode implements TSLNodeLike {
	static readonly type: 'VideoCompositorNode';

	readonly isNode: true;
	readonly isVideoCompositorNode: true;
	baseNode: TSLNodeLike;
	layers: CompositorLayerEntry[];

	constructor( baseNode: TSLNodeLike, options?: Record<string, unknown> );

	addLayer( topNode: TSLNodeLike, options?: BlendLayersOptions & { name?: string; enabled?: boolean } ): this;
	addChromaKeyLayer( fgNode: TSLNodeLike, options?: ChromaKeyDespillOptions & { name?: string; opacity?: number; enabled?: boolean } ): this;
	getLayer( indexOrName: number | string ): CompositorLayerEntry | null;
	removeLayer( indexOrName: number | string ): boolean;
	evaluate( timeSeconds: number ): this;
	setup( builder?: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare function videoCompositor(
	baseNode: TSLNodeLike,
	options?: Record<string, unknown>
): VideoCompositorNode;

// ---------------------------------------------------------------------------
// ShadowCatcherHoldout (`examples/jsm/tsl/display/ShadowCatcherHoldout.js`)
// ---------------------------------------------------------------------------

export interface HoldoutMaterialOptions {
	debugVisible?: boolean;
	debugColor?: Vec3ColorInput;
	debugOpacity?: number;
}

export declare function createHoldoutMaterial( options?: HoldoutMaterialOptions ): MeshBasicNodeMaterialLike;

export interface ShadowCatcherCompositeOptions {
	shadowOpacity?: number | TSLNodeLike;
	shadowTint?: Vec3ColorInput | TSLNodeLike;
	cgOpacity?: number | TSLNodeLike;
	lightWrapStrength?: number | TSLNodeLike;
	reflectionStrength?: number | TSLNodeLike;
	uvNode?: TSLNodeLike | null;
}

export declare class ShadowCatcherCompositeNode implements TSLNodeLike {
	static readonly type: 'ShadowCatcherCompositeNode';

	readonly isNode: true;
	readonly isShadowCatcherCompositeNode: true;
	videoPlateNode: TSLNodeLike;
	cgColorNode: TSLNodeLike;
	shadowMaskNode: TSLNodeLike | null;
	shadowOpacity: TSLUniformNode<number> | TSLNodeLike;
	shadowTint: TSLUniformNode<Vector3Like> | TSLNodeLike;
	cgOpacity: TSLUniformNode<number> | TSLNodeLike;
	lightWrapStrength: TSLUniformNode<number> | TSLNodeLike;
	reflectionStrength: TSLUniformNode<number> | TSLNodeLike;

	constructor(
		videoPlateNode: TSLNodeLike,
		cgColorNode: TSLNodeLike,
		shadowMaskNode?: TSLNodeLike | null,
		options?: ShadowCatcherCompositeOptions
	);

	evaluate( timeSeconds: number ): this;
	setup( builder?: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare function shadowCatcherCompositeNode(
	videoPlateNode: TSLNodeLike,
	cgColorNode: TSLNodeLike,
	shadowMaskNode?: TSLNodeLike | null,
	options?: ShadowCatcherCompositeOptions
): ShadowCatcherCompositeNode;

export interface ShadowCatcherStageOptions {
	size?: number;
	floorMode?: 'SHADOW_ONLY' | 'MATTE_CATCHER' | 'REFLECTIVE_WET' | string;
	shadowOpacity?: number;
	shadowColor?: ColorRepresentation;
	reflectionTint?: ColorRepresentation;
	y?: number;
}

export declare class ShadowCatcherStage implements Object3DLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isShadowCatcherStage: true;
	name: string;
	type: string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	floorMesh: MeshLike;
	holdoutMeshes: MeshLike[];
	floorMode: string;

	constructor( options?: ShadowCatcherStageOptions );

	setFloorMode( mode: 'SHADOW_ONLY' | 'MATTE_CATCHER' | 'REFLECTIVE_WET' | string, options?: Record<string, unknown> ): this;
	addHoldoutBox(
		position?: Vec3Input,
		size?: Vec3Input,
		rotation?: Vec3Input,
		options?: HoldoutMaterialOptions & { name?: string }
	): MeshLike;
	removeHoldoutBox( mesh: MeshLike ): boolean;
	setHoldoutDebugVisible( visible: boolean ): this;
	syncFromScenePalette( palette: Record<string, unknown>, options?: Record<string, unknown> ): this;
	evaluate( timeSeconds: number ): { time: number; floorMode: string; holdoutCount: number };
	dispose(): void;
}

// ---------------------------------------------------------------------------
// RaymarchedFireVolumeNode (`examples/jsm/tsl/display/RaymarchedFireVolumeNode.js`)
// ---------------------------------------------------------------------------

export type RaymarchedFirePresetName =
	| 'REALISTIC_FORGE_FIRE'
	| 'CAMPFIRE_PLUME'
	| 'ARCANE_PLASMA'
	| 'THICK_DARK_SMOKE'
	| 'ETHEREAL_MIST';

export declare const RAYMARCHED_FIRE_PRESETS: Readonly<Record<RaymarchedFirePresetName, Readonly<Record<string, unknown>>>>;

export interface RaymarchedFireVolumeOptions {
	preset?: RaymarchedFirePresetName | string;
	width?: number;
	height?: number;
	depth?: number;
	steps?: number;
	shadowSteps?: number;
	density?: number;
	fireIntensity?: number;
	smokeDensity?: number;
	turbulence?: number;
	riseSpeed?: number;
	swirlStrength?: number;
	coreColor?: ColorRepresentation;
	midColor?: ColorRepresentation;
	outerColor?: ColorRepresentation;
	smokeColor?: ColorRepresentation;
	lightDirection?: Vec3Input;
	lightColor?: ColorRepresentation;
	enableLight?: boolean;
	lightIntensity?: number;
	lightDistance?: number;
	seed?: number;
}

export declare class RaymarchedFireVolumeNode {
	readonly isRaymarchedFireVolumeNode: true;
	constructor( options?: RaymarchedFireVolumeOptions );
	setTime( timeSeconds: number ): this;
	setPreset( presetName: RaymarchedFirePresetName | string ): this;
	setup( builder?: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare function raymarchedFireVolume( options?: RaymarchedFireVolumeOptions | RaymarchedFirePresetName | string, overrides?: RaymarchedFireVolumeOptions ): RaymarchedFireVolumeNode;
export declare function createRaymarchedFireVolumeMaterial( presetOrOptions?: RaymarchedFirePresetName | string | RaymarchedFireVolumeOptions, overrides?: RaymarchedFireVolumeOptions ): MaterialLike;

export declare class RaymarchedFireVolume implements Object3DLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isRaymarchedFireVolume: true;
	name: string;
	type: string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	presetName: string;
	mesh: MeshLike;
	volumeMesh: MeshLike;
	material: MaterialLike;
	light: Object3DLike | null;

	constructor( options?: RaymarchedFireVolumeOptions );

	evaluate( timeSeconds: number ): this;
	setPreset( presetName: RaymarchedFirePresetName | string ): this;
	setSize( width: number, height: number, depth?: number ): this;
	setLightDirection( dir: Vec3Input ): this;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// GPUParticleSystem (`examples/jsm/fx/GPUParticleSystem.js`)
// ---------------------------------------------------------------------------

export type GPUParticlePresetName =
	| 'MOLTEN_FORGE_SPARKS'
	| 'ARCANE_ENERGY_VORTEX'
	| 'CINEMA_EMBER_STORM'
	| 'STORM_RAIN_SHEETS'
	| 'VOLUMETRIC_DUST_MOTES';

export declare const GPU_EMITTER_TYPES: Readonly<{
	CONE: 0;
	VORTEX_RING: 1;
	DISC: 2;
	RAIN_BOX: 3;
	VOLUME_BOX: 4;
}>;

export declare const GPU_PARTICLE_PRESETS: Readonly<Record<GPUParticlePresetName, Readonly<Record<string, unknown>>>>;

export declare function evaluateAnalyticCurlNoise3D(
	x: number,
	y: number,
	z: number,
	time?: number,
	freq?: number,
	target?: number[]
): [ number, number, number ];

export interface GPUParticleSystemOptions {
	preset?: GPUParticlePresetName | string;
	count?: number;
	seed?: number;
	emitterType?: number;
	emitterRadius?: number;
	emitterHeight?: number;
	speedMin?: number;
	speedMax?: number;
	lifeMin?: number;
	lifeMax?: number;
	sizeMin?: number;
	sizeMax?: number;
	velocityStretch?: number;
	curlStrength?: number;
	curlFrequency?: number;
	gravity?: Vec3Input;
	wind?: Vec3Input;
	drag?: number;
	vortexStrength?: number;
	attractorStrength?: number;
	floorY?: number;
	bounceRestitution?: number;
	floorFriction?: number;
	colorStart?: ColorRepresentation;
	colorMid?: ColorRepresentation;
	colorEnd?: ColorRepresentation;
	opacity?: number;
	additive?: boolean;
	softDisc?: boolean;
}

export declare class GPUParticleSystem implements Object3DLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isGPUParticleSystem: true;
	name: string;
	type: string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	presetName: string;
	count: number;
	mesh: MeshLike;
	material: MaterialLike;

	constructor( options?: GPUParticleSystemOptions );

	evaluate( timeSeconds: number, fixedDt?: number ): this;
	stepCPU( dt?: number ): this;
	stepGPU( renderer: unknown, dt?: number ): Promise<this> | this;
	warmUpGPU( renderer: unknown, steps?: number, dt?: number ): Promise<this>;
	reset(): this;
	dispose(): void;
}

export declare function createGPUParticleSystem(
	presetOrOptions?: GPUParticlePresetName | string | GPUParticleSystemOptions,
	overrides?: GPUParticleSystemOptions
): GPUParticleSystem;

// ---------------------------------------------------------------------------
// HexTilingNode (Heitz-Neyret / Mikkelsen Stochastic Hex-Tiling + POM)
// ---------------------------------------------------------------------------

export type HexTilingPresetName =
	| 'ARCHITECTURAL_STONE'
	| 'ORGANIC_TERRAIN'
	| 'WOOD_PLANKS_SUBTLE'
	| 'INDUSTRIAL_METAL'
	| 'FINE_PLASTER';

export declare const HEX_TILING_PRESETS: Readonly<Record<HexTilingPresetName, Readonly<Record<string, unknown>>>>;

export declare function evaluateHexLatticeCPU(
	u: number,
	v: number,
	options?: Record<string, unknown>
): {
	v1: [ number, number ];
	v2: [ number, number ];
	v3: [ number, number ];
	w1: number;
	w2: number;
	w3: number;
	uv1: [ number, number ];
	uv2: [ number, number ];
	uv3: [ number, number ];
	rot1: number;
	rot2: number;
	rot3: number;
	invNorm: number;
};

export declare function hexTileTextureNode(
	tex: TextureLike,
	uvNode?: TSLNodeLike | null,
	options?: Record<string, unknown>
): TSLNodeLike;

export declare function hexTileNormalNode(
	normalTex: TextureLike,
	uvNode?: TSLNodeLike | null,
	options?: Record<string, unknown>
): TSLNodeLike;

export declare function parallaxOcclusionUVNode(
	heightTex: TextureLike,
	uvNode?: TSLNodeLike | null,
	options?: Record<string, unknown>
): TSLNodeLike;

export declare function applyHexTilingToNodeMaterial(
	material: MaterialLike,
	maps?: Record<string, unknown>,
	options?: Record<string, unknown> | string,
	presetOverrides?: Record<string, unknown>
): MaterialLike;
