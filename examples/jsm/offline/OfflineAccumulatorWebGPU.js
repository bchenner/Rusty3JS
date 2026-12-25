/**
 * WebGPU TSL linear-HDR offline multi-sample frame accumulator (`WebGPURenderer`).
 *
 * Uses Three.js r188 `QuadMesh`, `NodeMaterial`, `AdditiveBlending`, and `renderOutput`
 * so `N_temporal x N_spatial` sub-frames accumulate cleanly in linear HDR before
 * a single final tone-mapping + output color-space resolve straight to the WebGPU canvas
 * (compatible with synchronous `WebCodecsRecorder.captureFrameSync()`).
 *
 * @module OfflineAccumulatorWebGPU
 */

import {
	AddEquation,
	Color,
	ColorManagement,
	CustomBlending,
	FloatType,
	HalfFloatType,
	LinearFilter,
	NoBlending,
	NoToneMapping,
	NodeMaterial,
	OneFactor,
	QuadMesh,
	RenderTarget,
	RGBAFormat,
	Vector2
} from 'three/webgpu';
import { texture, uniform, renderOutput } from 'three/tsl';
import { FrameClock } from './FrameClock.js';
import { sampleIndex } from '../tsl/utils/SampleNoise.js';
import { useSampledShadows } from '../tsl/shadows/SampledShadowFilter.js';
import {
	OfflineAccumulatorBase,
	applyCameraJitter,
	restoreCameraJitter
} from './OfflineAccumulator.js';

const _size = /*@__PURE__*/ new Vector2();
const _clearColor = /*@__PURE__*/ new Color();

/**
 * WebGPU linear-HDR offline multi-sample frame accumulator.
 *
 * @augments OfflineAccumulatorBase
 */
class OfflineAccumulatorWebGPU extends OfflineAccumulatorBase {

	/**
	 * Constructs a WebGPU offline multi-sample frame accumulator.
	 *
	 * @param {WebGPURenderer} renderer - Initialized `WebGPURenderer`.
	 * @param {Object} [options] - Accumulator options (see `OfflineAccumulatorBase` + `type`, `samples`, `postNode`).
	 * @param {function(Node): Node} [options.postNode] - Optional TSL post-processing function `(linearHdrTextureNode) => outputNode` applied once to the fully converged HDR image before display resolve!
	 */
	constructor( renderer, options = {} ) {

		super( options );

		this.renderer = renderer;
		this.targetType = options.type ?? HalfFloatType;
		this.sumType = options.type ?? null;
		this.msaaSamples = options.samples ?? 0;
		this.postNode = options.postNode ?? null;

		this._sampleTarget = null;
		this._accumTarget = null;
		this._width = 0;
		this._height = 0;

		this._sampleWeight = uniform( 1 );
		this._accumQuad = new QuadMesh();
		this._resolveQuad = new QuadMesh();
		this._resolveToneMapping = null;
		this._resolveColorSpace = null;
		this._materialsBuilt = false;

	}

	/**
	 * The type of the target that sums the samples. A half float is too coarse for it: a GPU that
	 * rounds down loses a part of a step with every sample, so a frame of 256 samples is up to 9 of
	 * 255 levels too dark.
	 *
	 * @private
	 * @return {number} `FloatType` if the GPU can blend and filter it, else `HalfFloatType`, unless the options name a type.
	 */
	_getSumType() {

		if ( this.sumType !== null ) return this.sumType;

		const { renderer } = this;
		return renderer.hasFeature( 'float32-blendable' ) && renderer.hasFeature( 'float32-filterable' ) ? FloatType : HalfFloatType;

	}

	/**
	 * Ensures internal HDR `RenderTarget`s and TSL `QuadMesh` materials are initialized at `(width, height)`.
	 *
	 * @private
	 * @param {number} width - Width in pixels.
	 * @param {number} height - Height in pixels.
	 */
	_ensureTargets( width, height ) {

		if ( this._sampleTarget && this._width === width && this._height === height ) return;

		if ( this._sampleTarget ) this._sampleTarget.dispose();
		if ( this._accumTarget ) this._accumTarget.dispose();

		this._width = width;
		this._height = height;

		this._sampleTarget = new RenderTarget( width, height, {
			type: this.targetType,
			format: RGBAFormat,
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			depthBuffer: true,
			samples: this.msaaSamples
		} );

		this._accumTarget = new RenderTarget( width, height, {
			type: this._getSumType(),
			format: RGBAFormat,
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			depthBuffer: false
		} );

		const accumMat = new NodeMaterial();
		accumMat.name = 'Rusty3JS_OfflineAccumulate';
		accumMat.fragmentNode = texture( this._sampleTarget.texture ).mul( this._sampleWeight );
		accumMat.transparent = true;
		accumMat.depthTest = false;
		accumMat.depthWrite = false;
		accumMat.blending = CustomBlending;
		accumMat.blendEquation = AddEquation;
		accumMat.blendSrc = OneFactor;
		accumMat.blendDst = OneFactor;
		accumMat.blendEquationAlpha = AddEquation;
		accumMat.blendSrcAlpha = OneFactor;
		accumMat.blendDstAlpha = OneFactor;

		if ( this._accumQuad.material ) this._accumQuad.material.dispose();
		this._accumQuad.material = accumMat;

		const accumTexNode = texture( this._accumTarget.texture );
		const resolvedLinear = this.postNode ? this.postNode( accumTexNode ) : accumTexNode;

		this._resolveToneMapping = this.renderer.toneMapping;
		this._resolveColorSpace = this.renderer.outputColorSpace;

		const resolveMat = new NodeMaterial();
		resolveMat.name = 'Rusty3JS_OfflineResolve';
		resolveMat.fragmentNode = renderOutput( resolvedLinear, this._resolveToneMapping, this._resolveColorSpace, this.renderer.dithering );
		resolveMat.depthTest = false;
		resolveMat.depthWrite = false;
		resolveMat.blending = NoBlending;

		if ( this._resolveQuad.material ) this._resolveQuad.material.dispose();
		this._resolveQuad.material = resolveMat;
		this._materialsBuilt = true;

	}

	/**
	 * Executes the final resolve quad with renderer auto-transform disabled so both
	 * canvas (`null`) and `RenderTarget` destinations receive identical tone mapping + sRGB encoding.
	 *
	 * @private
	 * @param {?RenderTarget} outputTarget - Destination target or null.
	 */
	_renderResolve( outputTarget ) {

		const renderer = this.renderer;

		// Rebuild resolve shader if toneMapping or outputColorSpace changed dynamically
		if ( this._resolveToneMapping !== renderer.toneMapping || this._resolveColorSpace !== renderer.outputColorSpace ) {

			this._resolveToneMapping = renderer.toneMapping;
			this._resolveColorSpace = renderer.outputColorSpace;
			const accumTexNode = texture( this._accumTarget.texture );
			const resolvedLinear = this.postNode ? this.postNode( accumTexNode ) : accumTexNode;
			this._resolveQuad.material.fragmentNode = renderOutput( resolvedLinear, this._resolveToneMapping, this._resolveColorSpace, renderer.dithering );
			this._resolveQuad.material.needsUpdate = true;

		}

		const prevTM = renderer.toneMapping;
		const prevCS = renderer.outputColorSpace;
		const prevDith = renderer.dithering;

		renderer.toneMapping = NoToneMapping;
		renderer.outputColorSpace = ColorManagement.workingColorSpace;
		renderer.dithering = false;

		renderer.setRenderTarget( outputTarget );
		this._resolveQuad.render( renderer );

		renderer.toneMapping = prevTM;
		renderer.outputColorSpace = prevCS;
		renderer.dithering = prevDith;

	}

	/**
	 * Renders one complete offline accumulated frame on WebGPU and resolves synchronously into
	 * `outputTarget` (`null` = WebGPU swapchain canvas, immediately ready for `new VideoFrame(canvas)`!).
	 *
	 * @param {Object} params - Frame render callbacks and targets.
	 * @param {Scene} params.scene - Three.js Scene.
	 * @param {Camera} params.camera - Active Camera (or `CineCamera`).
	 * @param {number} params.frameIndex - Integer output frame index.
	 * @param {function(number, number, Object): (Promise<void>|void)} [params.updateScene] - Evaluates scene at `(timeSeconds, frameFloat, sample)`.
	 * @param {function(RenderTarget, Object): void} [params.renderSample] - Optional custom per-sample render hook (e.g. `RenderPipeline` writing linear HDR into `target`).
	 * @param {?RenderTarget} [params.outputTarget=null] - Destination target (`null` draws directly to the WebGPU canvas).
	 * @param {boolean} [params.resolveToOutput=true] - Set false to leave raw linear HDR in `this.accumulationTarget`.
	 * @return {Promise<Object>} Frame statistics (`samples`, `renderMs`, `apertureRadius`).
	 */
	async renderFrame( params ) {

		return FrameClock.of( this.renderer ).run( ( clock ) => this._renderFrame( clock, params ) );

	}

	async _renderFrame( clock, { scene, camera, frameIndex, updateScene, renderSample, outputTarget = null, resolveToOutput = true } ) {

		const t0 = performance.now();
		const renderer = this.renderer;
		renderer.getDrawingBufferSize( _size );
		const width = Math.max( 1, Math.round( _size.width ) );
		const height = Math.max( 1, Math.round( _size.height ) );
		this._ensureTargets( width, height );

		const { samples } = this.getFramePlan( frameIndex, camera );
		const deltaTime = 1 / ( this.fps * samples.length );

		const prevTarget = renderer.getRenderTarget();
		const prevAutoClear = renderer.autoClear;
		const prevToneMapping = renderer.toneMapping;
		const prevClearAlpha = renderer.getClearAlpha();
		renderer.getClearColor( _clearColor );

		// Clear linear HDR accumulation buffer to black/0
		renderer.setRenderTarget( this._accumTarget );
		renderer.setClearColor( 0x000000, 0 );
		renderer.clear( true, false, false );
		renderer.setClearColor( _clearColor, prevClearAlpha );

		// Disable tone mapping during sub-sample passes so accumulation happens strictly in linear HDR
		renderer.toneMapping = NoToneMapping;

		for ( let i = 0; i < samples.length; i ++ ) {

			const sample = samples[ i ];
			const frameFloat = frameIndex + sample.frameOffset;
			const timeSeconds = frameFloat / this.fps;

			clock.set( timeSeconds, deltaTime, frameIndex * samples.length + i );

			if ( updateScene ) {

				await updateScene( timeSeconds, frameFloat, sample );

				// the display can have ticked in between
				clock.set( timeSeconds, deltaTime, frameIndex * samples.length + i );

			}

			for ( let j = 0; j < this.lightJitters.length; j ++ ) {

				this.lightJitters[ j ]( sample.lightU, sample.lightV, sample );

			}

			if ( this.onSubSample ) {

				this.onSubSample( sample );

			}

			if ( i === 0 && scene ) useSampledShadows( scene, renderer );
			sampleIndex.value = i;

			const lens = this._readLens( camera );
			const camState = applyCameraJitter(
				camera, width, height,
				sample.jitterX, sample.jitterY,
				sample.apertureX, sample.apertureY,
				lens.apertureRadius, lens.focusDistance
			);

			renderer.autoClear = true;
			renderer.setRenderTarget( this._sampleTarget );
			renderer.clear();

			if ( renderSample ) {

				renderSample( this._sampleTarget, sample );

			} else {

				renderer.render( scene, camera );

			}

			restoreCameraJitter( camera, camState );

			// Additive weighted blend into linear HDR accumulation target
			this._sampleWeight.value = sample.weight;
			renderer.autoClear = false;
			renderer.setRenderTarget( this._accumTarget );
			this._accumQuad.render( renderer );

		}

		sampleIndex.value = 0;

		// Restore tone mapping & perform single final resolve (with optional postNode) to canvas/output
		renderer.toneMapping = prevToneMapping;
		renderer.autoClear = true;

		if ( resolveToOutput ) {

			this._renderResolve( outputTarget );

		}

		renderer.setRenderTarget( prevTarget );
		renderer.autoClear = prevAutoClear;

		return {
			samples: samples.length,
			renderMs: performance.now() - t0,
			...this._readLens( camera )
		};

	}

	/**
	 * Synchronous variant of `renderFrame` for WebGPU scenes with synchronous `updateScene`.
	 * Zero microtask yields occur between `renderer.render()` and the final canvas resolve,
	 * ensuring `WebCodecsRecorder.captureFrameSync()` snapshots the exact newly rendered WebGPU swapchain frame.
	 *
	 * @param {Object} params - Same parameters as `renderFrame` (with synchronous `updateScene`).
	 * @return {Object} Frame statistics (`samples`, `renderMs`, `apertureRadius`, `focusDistance`).
	 */
	renderFrameSync( params ) {

		return FrameClock.of( this.renderer ).run( ( clock ) => this._renderFrameSync( clock, params ) );

	}

	_renderFrameSync( clock, { scene, camera, frameIndex, updateScene, renderSample, outputTarget = null, resolveToOutput = true } ) {

		const t0 = performance.now();
		const renderer = this.renderer;
		renderer.getDrawingBufferSize( _size );
		const width = Math.max( 1, Math.round( _size.width ) );
		const height = Math.max( 1, Math.round( _size.height ) );
		this._ensureTargets( width, height );

		const { samples } = this.getFramePlan( frameIndex, camera );
		const deltaTime = 1 / ( this.fps * samples.length );

		const prevTarget = renderer.getRenderTarget();
		const prevAutoClear = renderer.autoClear;
		const prevToneMapping = renderer.toneMapping;
		const prevClearAlpha = renderer.getClearAlpha();
		renderer.getClearColor( _clearColor );

		renderer.setRenderTarget( this._accumTarget );
		renderer.setClearColor( 0x000000, 0 );
		renderer.clear( true, false, false );
		renderer.setClearColor( _clearColor, prevClearAlpha );

		renderer.toneMapping = NoToneMapping;

		for ( let i = 0; i < samples.length; i ++ ) {

			const sample = samples[ i ];
			const frameFloat = frameIndex + sample.frameOffset;
			const timeSeconds = frameFloat / this.fps;

			clock.set( timeSeconds, deltaTime, frameIndex * samples.length + i );

			if ( updateScene ) updateScene( timeSeconds, frameFloat, sample );

			for ( let j = 0; j < this.lightJitters.length; j ++ ) {

				this.lightJitters[ j ]( sample.lightU, sample.lightV, sample );

			}

			if ( this.onSubSample ) this.onSubSample( sample );

			if ( i === 0 && scene ) useSampledShadows( scene, renderer );
			sampleIndex.value = i;

			const lens = this._readLens( camera );
			const camState = applyCameraJitter(
				camera, width, height,
				sample.jitterX, sample.jitterY,
				sample.apertureX, sample.apertureY,
				lens.apertureRadius, lens.focusDistance
			);

			renderer.autoClear = true;
			renderer.setRenderTarget( this._sampleTarget );
			renderer.clear();

			if ( renderSample ) renderSample( this._sampleTarget, sample );
			else renderer.render( scene, camera );

			restoreCameraJitter( camera, camState );

			this._sampleWeight.value = sample.weight;
			renderer.autoClear = false;
			renderer.setRenderTarget( this._accumTarget );
			this._accumQuad.render( renderer );

		}

		sampleIndex.value = 0;

		renderer.toneMapping = prevToneMapping;
		renderer.autoClear = true;

		if ( resolveToOutput ) {

			this._renderResolve( outputTarget );

		}

		renderer.setRenderTarget( prevTarget );
		renderer.autoClear = prevAutoClear;

		return {
			samples: samples.length,
			renderMs: performance.now() - t0,
			...this._readLens( camera )
		};

	}

	/**
	 * Exposes the linear HDR accumulation `RenderTarget`.
	 *
	 * @type {?RenderTarget}
	 */
	get accumulationTarget() {

		return this._accumTarget;

	}

	/**
	 * Disposes internal GPU render targets and `QuadMesh` resources.
	 */
	dispose() {

		if ( this._sampleTarget ) this._sampleTarget.dispose();
		if ( this._accumTarget ) this._accumTarget.dispose();
		if ( this._accumQuad.material ) this._accumQuad.material.dispose();
		if ( this._resolveQuad.material ) this._resolveQuad.material.dispose();
		this._accumQuad.dispose();
		this._resolveQuad.dispose();
		this._sampleTarget = null;
		this._accumTarget = null;

	}

}

export { OfflineAccumulatorWebGPU };
