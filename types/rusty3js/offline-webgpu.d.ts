/**
 * TypeScript declarations for `rusty3js/offline/webgpu` (`examples/jsm/offline/OfflineWebGPU.js`).
 */

import type {
	CameraLike,
	OfflineAccumulatorBase,
	OfflineAccumulatorOptions,
	RenderFrameParams,
	RenderFrameStats,
	RenderFrameSyncParams,
	RenderTargetLike,
	SceneLike,
	Vector2Like
} from './offline.js';

export * from './offline.js';

export interface TSLNodeLike {
	isNode?: boolean;
	[ key: string ]: unknown;
}

export interface WebGPURendererLike {
	autoClear: boolean;
	toneMapping: number;
	outputColorSpace: string;
	dithering?: boolean;
	getDrawingBufferSize( target: Vector2Like ): Vector2Like;
	getRenderTarget(): RenderTargetLike | null;
	setRenderTarget( target: RenderTargetLike | null ): void;
	getClearColor( target: { r: number; g: number; b: number } ): unknown;
	getClearAlpha(): number;
	setClearColor( color: number | string | { r: number; g: number; b: number }, alpha?: number ): void;
	clear( color?: boolean, depth?: boolean, stencil?: boolean ): void;
	render( scene: SceneLike, camera: CameraLike ): void;
}

export declare class FrameClock {
	renderer: object;

	static of( renderer: object ): FrameClock;

	run<T>( callback: ( clock: FrameClock ) => T ): T;
	set( time: number, deltaTime: number, index: number ): void;
}

export type OfflinePostNodeCallback = ( linearHdrTextureNode: TSLNodeLike ) => TSLNodeLike;

export interface OfflineAccumulatorWebGPUOptions extends OfflineAccumulatorOptions {
	postNode?: OfflinePostNodeCallback | null;
}

export declare class OfflineAccumulatorWebGPU extends OfflineAccumulatorBase {
	renderer: WebGPURendererLike;
	targetType: number;
	msaaSamples: number;
	postNode: OfflinePostNodeCallback | null;

	constructor( renderer: WebGPURendererLike, options?: OfflineAccumulatorWebGPUOptions );

	readonly accumulationTarget: RenderTargetLike | null;

	renderFrame( params: RenderFrameParams<RenderTargetLike> ): Promise<RenderFrameStats>;
	renderFrameSync( params: RenderFrameSyncParams<RenderTargetLike> ): RenderFrameStats;
	dispose(): void;
}
