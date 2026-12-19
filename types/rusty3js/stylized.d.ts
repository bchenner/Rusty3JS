/**
 * TypeScript declarations for `rusty3js/stylized` (`examples/jsm/tsl/stylized/Stylized.js`).
 */

// ---------------------------------------------------------------------------
// Lightweight Structural Three.js / TSL Interfaces
// ---------------------------------------------------------------------------

export interface Vector2Like {
	x: number;
	y: number;
}

export interface Vector3Like {
	x: number;
	y: number;
	z: number;
}

export interface ColorLike {
	r: number;
	g: number;
	b: number;
}

export interface CameraLike {
	isCamera?: boolean;
	near?: number;
	far?: number;
}

export interface BufferAttributeLike {
	array: ArrayLike<number>;
	itemSize: number;
	count: number;
	needsUpdate?: boolean;
}

export interface BufferGeometryLike {
	isBufferGeometry?: boolean;
	attributes: Record<string, BufferAttributeLike>;
	index?: BufferAttributeLike | null;
	getAttribute( name: string ): BufferAttributeLike | undefined;
	setAttribute( name: string, attribute: BufferAttributeLike ): this;
}

export interface TSLNodeLike {
	isNode?: boolean;
	[ key: string ]: unknown;
}

export interface TSLUniformNode<T = unknown> extends TSLNodeLike {
	readonly isUniformNode?: true;
	value: T;
}

export interface TSLTextureNodeLike extends TSLNodeLike {
	readonly isTextureNode?: true;
	value?: unknown;
}

export interface NodeBuilderLike {
	camera?: CameraLike | null;
	context?: Record<string, unknown>;
	[ key: string ]: unknown;
}

export type TSLFloatInput = number | TSLNodeLike;
export type TSLColorInput =
	| ColorLike
	| Vector3Like
	| readonly [ number, number, number ]
	| { x?: number; y?: number; z?: number }
	| number
	| TSLNodeLike;

// ---------------------------------------------------------------------------
// SeparableSSSNode (`examples/jsm/tsl/display/SeparableSSSNode.js`)
// ---------------------------------------------------------------------------

export type SSSProfileName = 'SKIN' | 'MARBLE' | 'WAX' | 'JADE' | 'FOLIAGE';

export interface SSSKernelTap {
	readonly offset: number;
	readonly weight: readonly [ number, number, number ];
}

export interface SSSProfile {
	readonly name: string;
	readonly falloff: readonly [ number, number, number ];
	readonly sssWidth: number;
	readonly kernel: readonly SSSKernelTap[];
}

export declare const SSS_PROFILES: Readonly<Record<SSSProfileName, SSSProfile>>;

export declare function computeSeparableSSSKernel(
	falloff?: readonly [ number, number, number ] | Vector3Like,
	strength?: readonly [ number, number, number ] | Vector3Like
): Array<{ offset: number; weight: [ number, number, number ] }>;

export interface SeparableSSSOptions {
	profile?: SSSProfileName | string | {
		kernel: readonly SSSKernelTap[];
		sssWidth?: number;
		name?: string;
		falloff?: readonly [ number, number, number ];
	};
	sssWidth?: TSLFloatInput;
	strength?: TSLFloatInput;
	followSurface?: TSLFloatInput;
	strengthMaskNode?: TSLNodeLike | null;
	subSampleSeed?: TSLFloatInput;
	jitterStrength?: TSLFloatInput;
	direction?: Vector2Like | readonly [ number, number ] | { x?: number; y?: number } | TSLNodeLike | null;
	camera?: CameraLike | null;
	isLinearDepth?: boolean;
	uvNode?: TSLNodeLike | null;
}

export declare class SeparableSSSNode implements TSLNodeLike {
	static readonly type: 'SeparableSSSNode';

	readonly isNode: true;
	readonly isSeparableSSSNode: true;
	colorNode: TSLTextureNodeLike;
	depthNode: TSLTextureNodeLike;
	profile: SSSProfile;
	sssWidth: TSLUniformNode<number> | TSLNodeLike;
	strength: TSLUniformNode<number> | TSLNodeLike;
	followSurface: TSLUniformNode<number> | TSLNodeLike;
	subSampleSeed: TSLUniformNode<number> | TSLNodeLike;
	jitterStrength: TSLUniformNode<number> | TSLNodeLike;
	strengthMaskNode: TSLNodeLike | null;
	directionNode: TSLUniformNode<Vector2Like> | TSLNodeLike | null;
	readonly twoPass: boolean;
	camera: CameraLike | null;
	isLinearDepth: boolean;
	uvNode: TSLNodeLike | null;

	constructor( colorNode: TSLNodeLike, depthNode: TSLNodeLike, options?: SeparableSSSOptions );

	setup( builder?: NodeBuilderLike ): TSLNodeLike;
	dispose(): void;
	[ key: string ]: unknown;
}

export declare const separableSSS: (
	colorNode: TSLNodeLike,
	depthNode: TSLNodeLike,
	options?: SeparableSSSOptions
) => SeparableSSSNode;

// ---------------------------------------------------------------------------
// StylizedToonNode (`examples/jsm/tsl/stylized/StylizedToonNode.js`)
// ---------------------------------------------------------------------------

export interface StylizedRampOptions {
	bands?: TSLFloatInput;
	softness?: TSLFloatInput;
	wrap?: TSLFloatInput;
	midPoint?: TSLFloatInput;
	litColor?: TSLColorInput;
	midColor?: TSLColorInput;
	shadowColor?: TSLColorInput;
}

export declare function stylizedRamp( ndotl: TSLFloatInput, options?: StylizedRampOptions ): TSLNodeLike;

export interface StylizedToonUniforms {
	bands: TSLUniformNode<number> | TSLNodeLike;
	softness: TSLUniformNode<number> | TSLNodeLike;
	wrap: TSLUniformNode<number> | TSLNodeLike;
	midPoint: TSLUniformNode<number> | TSLNodeLike;
	litColor: TSLUniformNode<Vector3Like> | TSLNodeLike;
	midColor: TSLUniformNode<Vector3Like> | TSLNodeLike;
	shadowColor: TSLUniformNode<Vector3Like> | TSLNodeLike;
	specularThreshold: TSLUniformNode<number> | TSLNodeLike;
	specularSoftness: TSLUniformNode<number> | TSLNodeLike;
	specularColor: TSLUniformNode<Vector3Like> | TSLNodeLike;
	specularIntensity: TSLUniformNode<number> | TSLNodeLike;
	rimColor: TSLUniformNode<Vector3Like> | TSLNodeLike;
	rimPower: TSLUniformNode<number> | TSLNodeLike;
	rimThreshold: TSLUniformNode<number> | TSLNodeLike;
	rimSoftness: TSLUniformNode<number> | TSLNodeLike;
	rimIntensity: TSLUniformNode<number> | TSLNodeLike;
	ambientTint: TSLUniformNode<Vector3Like> | TSLNodeLike;
}

export interface StylizedToonMaterialOptions extends StylizedRampOptions {
	color?: number | string | ColorLike;
	opacity?: number;
	transparent?: boolean;
	side?: number;
	wireframe?: boolean;
	depthWrite?: boolean;
	depthTest?: boolean;
	colorNode?: TSLNodeLike | null;
	normalNode?: TSLNodeLike | null;
	positionNode?: TSLNodeLike | null;
	emissiveNode?: TSLNodeLike | null;
	opacityNode?: TSLNodeLike | null;
	specularThreshold?: TSLFloatInput;
	specularSoftness?: TSLFloatInput;
	specularColor?: TSLColorInput;
	specularIntensity?: TSLFloatInput;
	rimColor?: TSLColorInput;
	rimPower?: TSLFloatInput;
	rimThreshold?: TSLFloatInput;
	rimSoftness?: TSLFloatInput;
	rimIntensity?: TSLFloatInput;
	ambientTint?: TSLColorInput;
	[ key: string ]: unknown;
}

export interface LightingModelDirectInput {
	lightDirection: TSLNodeLike;
	lightColor: TSLNodeLike;
	reflectedLight: {
		directDiffuse: TSLNodeLike;
		directSpecular: TSLNodeLike;
		indirectDiffuse: TSLNodeLike;
		indirectSpecular: TSLNodeLike;
	};
}

export declare class StylizedToonLightingModel {
	uniforms: StylizedToonUniforms;

	constructor( uniforms: StylizedToonUniforms );

	direct( lightData: LightingModelDirectInput ): void;
	indirect( builder: NodeBuilderLike ): void;
}

export declare class StylizedToonNodeMaterial {
	static readonly type: 'StylizedToonNodeMaterial';

	readonly isMaterial: true;
	readonly isNodeMaterial: true;
	readonly isMeshToonNodeMaterial: true;
	readonly isStylizedToonNodeMaterial: true;
	name: string;
	color: ColorLike;
	opacity: number;
	transparent: boolean;
	side: number;
	needsUpdate: boolean;
	userData: Record<string, unknown>;
	colorNode: TSLNodeLike | null;
	positionNode: TSLNodeLike | null;
	normalNode: TSLNodeLike | null;
	emissiveNode: TSLNodeLike | null;
	opacityNode: TSLNodeLike | null;
	toonUniforms: StylizedToonUniforms;

	constructor( options?: StylizedToonMaterialOptions );

	setupLightingModel(): StylizedToonLightingModel;
	dispose(): void;
}

export declare function createStylizedToonMaterial( options?: StylizedToonMaterialOptions ): StylizedToonNodeMaterial;

// ---------------------------------------------------------------------------
// HalftoneHatchNode (`examples/jsm/tsl/stylized/HalftoneHatchNode.js`)
// ---------------------------------------------------------------------------

export interface HalftoneShadowOptions {
	dotScale?: TSLFloatInput;
	dotAngle?: TSLFloatInput;
	shadowThreshold?: TSLFloatInput;
	dotColor?: TSLColorInput;
	dotIntensity?: TSLFloatInput;
	maxDotRadius?: TSLFloatInput;
	softness?: TSLFloatInput;
	space?: 'screen' | 'uv';
	uvNode?: TSLNodeLike | null;
}

export declare const halftoneShadow: (
	colorNode: TSLNodeLike,
	lumaNode?: TSLNodeLike | null,
	options?: HalftoneShadowOptions
) => TSLNodeLike;

export interface CrossHatchShadowOptions {
	lineScale?: TSLFloatInput;
	lineWidth?: TSLFloatInput;
	inkColor?: TSLColorInput;
	intensity?: TSLFloatInput;
	thresholds?: [ TSLFloatInput, TSLFloatInput, TSLFloatInput ] | TSLFloatInput[];
	softness?: TSLFloatInput;
	space?: 'screen' | 'uv';
	uvNode?: TSLNodeLike | null;
}

export declare const crossHatchShadow: (
	colorNode: TSLNodeLike,
	lumaNode?: TSLNodeLike | null,
	options?: CrossHatchShadowOptions
) => TSLNodeLike;

export interface ComicChromaticPrintOptions {
	focusDepth?: TSLFloatInput;
	focusRange?: TSLFloatInput;
	maxOffset?: TSLFloatInput;
	angle?: TSLFloatInput;
	strength?: TSLFloatInput;
	mode?: 'cmyk' | 'rgb';
	camera?: CameraLike | null;
	isLinearDepth?: boolean;
	uvNode?: TSLNodeLike | null;
}

export declare const comicChromaticPrint: (
	colorNode: TSLNodeLike,
	depthNode?: TSLNodeLike | null,
	options?: ComicChromaticPrintOptions
) => TSLNodeLike;

// ---------------------------------------------------------------------------
// InkOutlineNode (`examples/jsm/tsl/stylized/InkOutlineNode.js`)
// ---------------------------------------------------------------------------

export interface InkOutlineOptions {
	objectIdNode?: TSLNodeLike | null;
	thickness?: TSLFloatInput;
	minThickness?: TSLFloatInput;
	maxThickness?: TSLFloatInput;
	depthThreshold?: TSLFloatInput;
	normalThreshold?: TSLFloatInput;
	objectIdThreshold?: TSLFloatInput;
	distanceFalloff?: TSLFloatInput;
	wobbleStrength?: TSLFloatInput;
	wobbleScale?: TSLFloatInput;
	inkColor?: TSLColorInput;
	opacity?: TSLFloatInput;
	edgeSoftness?: TSLFloatInput;
	depthSensitivity?: TSLFloatInput;
	normalSensitivity?: TSLFloatInput;
	camera?: CameraLike | null;
	isLinearDepth?: boolean;
	uvNode?: TSLNodeLike | null;
}

export declare class InkOutlineNode implements TSLNodeLike {
	static readonly type: 'InkOutlineNode';

	readonly isNode: true;
	readonly isInkOutlineNode: true;
	colorNode: TSLTextureNodeLike;
	depthNode: TSLTextureNodeLike | null;
	normalNode: TSLTextureNodeLike | null;
	objectIdNode: TSLTextureNodeLike | null;
	thickness: TSLUniformNode<number> | TSLNodeLike;
	minThickness: TSLUniformNode<number> | TSLNodeLike;
	maxThickness: TSLUniformNode<number> | TSLNodeLike;
	depthThreshold: TSLUniformNode<number> | TSLNodeLike;
	normalThreshold: TSLUniformNode<number> | TSLNodeLike;
	objectIdThreshold: TSLUniformNode<number> | TSLNodeLike;
	distanceFalloff: TSLUniformNode<number> | TSLNodeLike;
	wobbleStrength: TSLUniformNode<number> | TSLNodeLike;
	wobbleScale: TSLUniformNode<number> | TSLNodeLike;
	inkColor: TSLUniformNode<Vector3Like> | TSLNodeLike;
	opacity: TSLUniformNode<number> | TSLNodeLike;
	edgeSoftness: TSLUniformNode<number> | TSLNodeLike;
	depthSensitivity: TSLUniformNode<number> | TSLNodeLike;
	normalSensitivity: TSLUniformNode<number> | TSLNodeLike;
	camera: CameraLike | null;
	isLinearDepth: boolean;
	uvNode: TSLNodeLike | null;

	constructor(
		colorNode: TSLNodeLike,
		depthNode?: TSLNodeLike | null,
		normalNode?: TSLNodeLike | null,
		options?: InkOutlineOptions
	);

	setup( builder?: NodeBuilderLike ): TSLNodeLike;
	[ key: string ]: unknown;
}

export declare const inkOutline: (
	colorNode: TSLNodeLike,
	depthNode?: TSLNodeLike | null,
	normalNode?: TSLNodeLike | null,
	options?: InkOutlineOptions
) => InkOutlineNode;

// ---------------------------------------------------------------------------
// CurvatureMask (`examples/jsm/tsl/stylized/CurvatureMask.js`)
// ---------------------------------------------------------------------------

export interface CurvatureAttributeOptions {
	weldTolerance?: number;
	scale?: number;
	cavityGain?: number;
	smoothingIterations?: number;
	curvatureAttribute?: string;
	cavityAttribute?: string;
}

export declare function computeCurvatureAttribute(
	geometry: BufferGeometryLike,
	options?: CurvatureAttributeOptions
): BufferAttributeLike;

export interface CurvatureWearOptions {
	curvatureAttribute?: string;
	cavityAttribute?: string;
	useCavityAttribute?: boolean;
	noiseScale?: TSLFloatInput;
	edgeThreshold?: TSLFloatInput;
	edgeSoftness?: TSLFloatInput;
	edgeNoiseStrength?: TSLFloatInput;
	edgeStrength?: TSLFloatInput;
	cavityThreshold?: TSLFloatInput;
	cavitySoftness?: TSLFloatInput;
	cavityNoiseStrength?: TSLFloatInput;
	cavityStrength?: TSLFloatInput;
	dustThreshold?: TSLFloatInput;
	dustSoftness?: TSLFloatInput;
	dustNoiseStrength?: TSLFloatInput;
	dustCavityBoost?: TSLFloatInput;
	dustStrength?: TSLFloatInput;
	noisePosition?: TSLNodeLike | null;
}

export interface CurvatureWearUniforms {
	noiseScale: TSLUniformNode<number> | TSLNodeLike;
	edgeThreshold: TSLUniformNode<number> | TSLNodeLike;
	edgeSoftness: TSLUniformNode<number> | TSLNodeLike;
	edgeNoiseStrength: TSLUniformNode<number> | TSLNodeLike;
	edgeStrength: TSLUniformNode<number> | TSLNodeLike;
	cavityThreshold: TSLUniformNode<number> | TSLNodeLike;
	cavitySoftness: TSLUniformNode<number> | TSLNodeLike;
	cavityNoiseStrength: TSLUniformNode<number> | TSLNodeLike;
	cavityStrength: TSLUniformNode<number> | TSLNodeLike;
	dustThreshold: TSLUniformNode<number> | TSLNodeLike;
	dustSoftness: TSLUniformNode<number> | TSLNodeLike;
	dustNoiseStrength: TSLUniformNode<number> | TSLNodeLike;
	dustCavityBoost: TSLUniformNode<number> | TSLNodeLike;
	dustStrength: TSLUniformNode<number> | TSLNodeLike;
}

export interface CurvatureWearResult {
	edgeWear: TSLNodeLike;
	cavityDirt: TSLNodeLike;
	topDust: TSLNodeLike;
	curvature: TSLNodeLike;
	uniforms: CurvatureWearUniforms;
}

export declare function curvatureWearNode( options?: CurvatureWearOptions ): CurvatureWearResult;
