/**
 * UE5 Movie Render Queue (MRQ) style offline multi-sample linear-HDR frame accumulator.
 *
 * Renders `N_temporal x N_spatial` jittered sub-frames per output frame into a HalfFloat/Float
 * linear HDR accumulation buffer, delivering physically exact:
 * - Sub-pixel anti-aliasing (R2 quasi-random jitter + Blackman-Harris / Gaussian / Box filter)
 * - Curved shutter motion blur (arbitrary sub-frame scene stepping across the shutter angle)
 * - Physical thin-lens optical depth of field (circular, N-bladed polygon, or anamorphic bokeh)
 * - Soft area-light shadows via deterministic per-subsample light jitter callbacks
 * - Warm-up frame execution prior to shot start (for GI/physics/cloth settling)
 *
 * This module supports `WebGLRenderer` (and provides `OfflineAccumulatorBase` shared with
 * `OfflineAccumulatorWebGPU.js` for `WebGPURenderer`).
 *
 * @module OfflineAccumulator
 */

import {
	AddEquation,
	Color,
	CustomBlending,
	FloatType,
	HalfFloatType,
	LinearFilter,
	Matrix4,
	NoBlending,
	NoToneMapping,
	OneFactor,
	OrthographicCamera,
	PlaneGeometry,
	RGBAFormat,
	Scene,
	ShaderMaterial,
	Vector2,
	Vector3,
	WebGLRenderTarget,
	Mesh
} from 'three';
import { buildSampleSchedule } from './Sampling.js';

const _size = /*@__PURE__*/ new Vector2();
const _clearColor = /*@__PURE__*/ new Color();
const _camRight = /*@__PURE__*/ new Vector3();
const _camUp = /*@__PURE__*/ new Vector3();
const _origPos = /*@__PURE__*/ new Vector3();
const _worldOffset = /*@__PURE__*/ new Vector3();
const _localOffset = /*@__PURE__*/ new Vector3();
const _invParent = /*@__PURE__*/ new Matrix4();
const _lens = { apertureRadius: 0, focusDistance: 5 };

const _ACCUM_VERT = /* glsl */`
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

const _ACCUM_FRAG = /* glsl */`
uniform sampler2D tSample;
uniform float uWeight;
varying vec2 vUv;
void main() {
	gl_FragColor = texture2D( tSample, vUv ) * uWeight;
}
`;

const _RESOLVE_FRAG = /* glsl */`
uniform sampler2D tAccum;
varying vec2 vUv;
void main() {
	vec4 c = texture2D( tAccum, vUv );
	gl_FragColor = c;
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

/**
 * Computes exact thin-lens off-axis aperture offset and projection shift so every point
 * lying on the camera's focal plane (`z = -focusDistance`) projects to the exact same pixel
 * while out-of-focus foreground and background points spread across the physical bokeh shape.
 *
 * @param {PerspectiveCamera} camera - Camera being jittered (must have `fov`, `aspect`, `focus`).
 * @param {number} width - Render width in pixels.
 * @param {number} height - Render height in pixels.
 * @param {number} jitterX - Sub-pixel AA jitter X in pixels.
 * @param {number} jitterY - Sub-pixel AA jitter Y in pixels.
 * @param {number} apertureX - Normalized aperture sample X in [-1, 1].
 * @param {number} apertureY - Normalized aperture sample Y in [-1, 1].
 * @param {number} apertureRadius - Physical aperture radius in world units (meters). 0 disables DoF.
 * @param {number} focusDistance - Distance from camera to sharp focal plane in world units (meters).
 * @return {Object} Saved camera transform & view state for `restoreCameraJitter`.
 */
function applyCameraJitter( camera, width, height, jitterX, jitterY, apertureX, apertureY, apertureRadius, focusDistance ) {

	camera.updateMatrixWorld( true );

	const savedPos = _origPos.copy( camera.position ).clone();
	const savedView = camera.view ? Object.assign( {}, camera.view ) : null;

	const viewOffset = {
		fullWidth: width,
		fullHeight: height,
		offsetX: 0,
		offsetY: 0,
		width,
		height
	};

	if ( savedView && savedView.enabled ) {

		Object.assign( viewOffset, savedView );

	}

	let shiftPxX = 0;
	let shiftPxY = 0;

	if ( apertureRadius > 0 && focusDistance > 1e-4 && camera.isPerspectiveCamera ) {

		const ax = apertureX * apertureRadius;
		const ay = apertureY * apertureRadius;

		// Extract camera world right (column 0) and up (column 1) axes
		_camRight.setFromMatrixColumn( camera.matrixWorld, 0 ).normalize();
		_camUp.setFromMatrixColumn( camera.matrixWorld, 1 ).normalize();

		_worldOffset.set( 0, 0, 0 )
			.addScaledVector( _camRight, ax )
			.addScaledVector( _camUp, ay );

		if ( camera.parent ) {

			camera.parent.updateMatrixWorld( true );
			_invParent.copy( camera.parent.matrixWorld ).invert();
			_localOffset.copy( _worldOffset ).transformDirection( _invParent );
			// Preserve world offset magnitude under scaled parents
			const worldScale = _worldOffset.length();
			if ( worldScale > 0 ) {

				_localOffset.setLength( worldScale );

			}

			camera.position.add( _localOffset );

		} else {

			camera.position.add( _worldOffset );

		}

		camera.updateMatrixWorld( true );

		// Frustum dimensions at focal plane z = -focusDistance (accounting for zoom)
		const vFovRad = ( camera.fov * Math.PI ) / 180;
		const frustumH = ( 2 * focusDistance * Math.tan( vFovRad * 0.5 ) ) / Math.max( 1e-4, camera.zoom );
		const frustumW = frustumH * camera.aspect;

		// Compensate frustum window in opposite direction so focal plane stays locked pixel-sharp:
		// +ax camera shift moves scene left -> shift frustum window left (negative offsetX)
		// +ay camera shift moves scene down -> shift frustum window down (positive offsetY, top-down)
		shiftPxX = - ( ax / frustumW ) * viewOffset.fullWidth;
		shiftPxY = ( ay / frustumH ) * viewOffset.fullHeight;

	}

	if ( camera.setViewOffset ) {

		camera.setViewOffset(
			viewOffset.fullWidth,
			viewOffset.fullHeight,
			viewOffset.offsetX + jitterX + shiftPxX,
			viewOffset.offsetY + jitterY + shiftPxY,
			viewOffset.width,
			viewOffset.height
		);

	}

	return { savedPos, savedView };

}

/**
 * Restores a camera's exact position and view offset saved by `applyCameraJitter`.
 *
 * @param {PerspectiveCamera} camera - Camera to restore.
 * @param {Object} state - State returned by `applyCameraJitter`.
 */
function restoreCameraJitter( camera, state ) {

	camera.position.copy( state.savedPos );
	camera.updateMatrixWorld( true );

	if ( camera.setViewOffset && state.savedView && state.savedView.enabled ) {

		camera.setViewOffset(
			state.savedView.fullWidth,
			state.savedView.fullHeight,
			state.savedView.offsetX,
			state.savedView.offsetY,
			state.savedView.width,
			state.savedView.height
		);

	} else if ( camera.clearViewOffset ) {

		camera.clearViewOffset();

	}

}

/**
 * Base class holding scheduling, jitter, light-callback, and warm-up logic shared
 * between WebGL and WebGPU offline accumulators.
 */
class OfflineAccumulatorBase {

	/**
	 * Constructs a base offline accumulator.
	 *
	 * @param {Object} [options] - Accumulation settings.
	 * @param {number} [options.temporalSamples=4] - Temporal shutter sub-samples per frame.
	 * @param {number} [options.spatialSamples=4] - Spatial AA / DoF / shadow sub-samples per temporal step.
	 * @param {number} [options.fps=30] - Sequence framerate.
	 * @param {number} [options.shutterAngle=180] - Shutter angle in degrees (0 disables motion blur).
	 * @param {string} [options.shutterTiming='center'] - 'center' | 'start' | 'end'.
	 * @param {string} [options.shutterCurve='trapezoid'] - 'uniform' | 'triangle' | 'trapezoid' | 'gaussian'.
	 * @param {string} [options.filter='blackman-harris'] - 'blackman-harris' | 'gaussian' | 'box'.
	 * @param {number} [options.filterRadius=0.75] - Filter radius in pixels.
	 * @param {number} [options.jitterScale=1] - Sub-pixel AA jitter multiplier.
	 * @param {number} [options.apertureRadius=0] - Optical DoF aperture radius in meters (if 0 and camera is `CineCamera` with `useCameraAperture=true`, uses `camera.getApertureRadius()`).
	 * @param {boolean} [options.useCameraAperture=true] - Pull aperture radius, focus distance, blades, and anamorphic squeeze from `CineCamera` automatically.
	 * @param {number} [options.apertureBlades=0] - 0 = circle, >= 5 = bladed polygon.
	 * @param {number} [options.apertureRotation=0] - Aperture blade rotation in radians.
	 * @param {number} [options.anamorphicSqueeze=1] - Anamorphic bokeh squeeze.
	 * @param {number} [options.warmUpFrames=0] - Warm-up frames evaluated before frame 0.
	 * @param {number} [options.seed=1337] - Deterministic base seed.
	 * @param {Array<function(number, number, Object): void>} [options.lightJitters] - Callbacks `(lightU, lightV, sample)` called per sub-sample for soft area shadows.
	 * @param {function(Object): void} [options.onSubSample] - Optional hook `(sample)` called per sub-sample (e.g. to update TSL noise seed uniforms).
	 */
	constructor( options = {} ) {

		this.temporalSamples = options.temporalSamples ?? 4;
		this.spatialSamples = options.spatialSamples ?? 4;
		this.fps = options.fps ?? 30;
		this.shutterAngle = options.shutterAngle ?? 180;
		this.shutterTiming = options.shutterTiming ?? 'center';
		this.shutterCurve = options.shutterCurve ?? 'trapezoid';
		this.filter = options.filter ?? 'blackman-harris';
		this.filterRadius = options.filterRadius ?? 0.75;
		this.jitterScale = options.jitterScale ?? 1;
		this.apertureRadius = options.apertureRadius ?? 0;
		this.useCameraAperture = options.useCameraAperture ?? true;
		this.apertureBlades = options.apertureBlades ?? 0;
		this.apertureRotation = options.apertureRotation ?? 0;
		this.anamorphicSqueeze = options.anamorphicSqueeze ?? 1;
		this.warmUpFrames = options.warmUpFrames ?? 0;
		this.seed = options.seed ?? 1337;
		this.stabilizeCameraSamples = options.stabilizeCameraSamples ?? true;
		this.zeroCenterSamples = options.zeroCenterSamples ?? true;
		this.lightJitters = options.lightJitters ? [ ...options.lightJitters ] : [];
		this.onSubSample = options.onSubSample ?? null;

	}

	/**
	 * Total number of sub-samples rendered per output frame (`temporalSamples * spatialSamples`).
	 *
	 * @type {number}
	 */
	get totalSamples() {

		return Math.max( 1, Math.floor( this.temporalSamples ) ) * Math.max( 1, Math.floor( this.spatialSamples ) );

	}

	/**
	 * Builds the deterministic sample schedule for `frameIndex`, resolving `CineCamera` lens parameters if active.
	 *
	 * @param {number} frameIndex - Output frame index.
	 * @param {Camera} camera - Active camera.
	 * @return {Object} `{ samples, apertureRadius, focusDistance }`.
	 */
	getFramePlan( frameIndex, camera ) {

		const isCine = Boolean( camera && camera.isCineCamera && this.useCameraAperture );
		const { apertureRadius, focusDistance } = this._readLens( camera );
		const shutterAngle = isCine && this.shutterAngle === undefined ? camera.shutterAngle : this.shutterAngle;

		const samples = buildSampleSchedule( {
			temporalSamples: this.temporalSamples,
			spatialSamples: this.spatialSamples,
			shutterAngle,
			shutterTiming: this.shutterTiming,
			shutterCurve: this.shutterCurve,
			filter: this.filter,
			filterRadius: this.filterRadius,
			jitterScale: this.jitterScale,
			apertureBlades: isCine ? ( camera.apertureBlades ?? this.apertureBlades ) : this.apertureBlades,
			apertureRotation: isCine ? ( camera.apertureRotation ?? this.apertureRotation ) : this.apertureRotation,
			anamorphicSqueeze: isCine ? ( camera.anamorphicSqueeze ?? this.anamorphicSqueeze ) : this.anamorphicSqueeze,
			frameIndex,
			seed: this.seed,
			stabilizeCameraSamples: this.stabilizeCameraSamples,
			zeroCenter: this.zeroCenterSamples
		} );

		return { samples, apertureRadius, focusDistance };

	}

	/**
	 * Reads aperture and focus of the camera. `renderFrame()` does this after the scene update of
	 * every sub-sample, so a focus pull or a cut to another shot acts on the frame it belongs to.
	 *
	 * @private
	 * @param {Camera} camera - Active camera.
	 * @return {{ apertureRadius: number, focusDistance: number }} The lens, in meters.
	 */
	_readLens( camera ) {

		const isCine = Boolean( camera && camera.isCineCamera && this.useCameraAperture );
		const apertureRadius = this.apertureRadius > 0
			? this.apertureRadius
			: ( isCine && typeof camera.getApertureRadius === 'function' ? camera.getApertureRadius() : 0 );

		// Single-sample frames cannot integrate a lens aperture disk — force pinhole (0) to eliminate per-frame shake
		_lens.apertureRadius = this.totalSamples > 1 ? apertureRadius : 0;
		_lens.focusDistance = isCine ? ( camera.focusDistance ?? camera.focus ?? 5 ) : ( camera.focus ?? 5 );

		return _lens;

	}

	/**
	 * Evaluates `warmUpFrames` stepping into `startFrame` so physics, cloth, and GI settle cleanly.
	 *
	 * @param {number} startFrame - First shot frame index.
	 * @param {function(number, number): (Promise<void>|void)} updateScene - Scene evaluation callback `(timeSeconds, frameFloat)`.
	 * @return {Promise<void>}
	 */
	async runWarmUp( startFrame, updateScene ) {

		const count = Math.max( 0, Math.floor( this.warmUpFrames ) );

		for ( let i = count; i > 0; i -- ) {

			const frameFloat = startFrame - i;
			await updateScene( frameFloat / this.fps, frameFloat );

		}

	}

}

/**
 * WebGL linear-HDR offline multi-sample frame accumulator (`WebGLRenderer`).
 *
 * @augments OfflineAccumulatorBase
 */
class OfflineAccumulator extends OfflineAccumulatorBase {

	/**
	 * Constructs a WebGL offline multi-sample frame accumulator.
	 *
	 * @param {WebGLRenderer} renderer - Active WebGLRenderer.
	 * @param {Object} [options] - Accumulator options (see `OfflineAccumulatorBase` + `type`, `samples`).
	 */
	constructor( renderer, options = {} ) {

		super( options );

		this.renderer = renderer;
		this.targetType = options.type ?? HalfFloatType;
		this.sumType = options.type ?? null;
		this.msaaSamples = options.samples ?? 0;

		this._sampleTarget = null;
		this._accumTarget = null;
		this._width = 0;
		this._height = 0;

		// Fullscreen quad scene for additive linear accumulation & final tone-mapped resolve
		this._quadCamera = new OrthographicCamera( - 1, 1, 1, - 1, 0, 1 );
		this._quadGeom = new PlaneGeometry( 2, 2 );

		this._accumMaterial = new ShaderMaterial( {
			uniforms: {
				tSample: { value: null },
				uWeight: { value: 1 }
			},
			vertexShader: _ACCUM_VERT,
			fragmentShader: _ACCUM_FRAG,
			depthTest: false,
			depthWrite: false,
			transparent: true,
			blending: CustomBlending,
			blendEquation: AddEquation,
			blendSrc: OneFactor,
			blendDst: OneFactor,
			blendEquationAlpha: AddEquation,
			blendSrcAlpha: OneFactor,
			blendDstAlpha: OneFactor
		} );
		this._accumScene = new Scene();
		this._accumScene.add( new Mesh( this._quadGeom, this._accumMaterial ) );

		this._resolveMaterial = new ShaderMaterial( {
			uniforms: {
				tAccum: { value: null }
			},
			vertexShader: _ACCUM_VERT,
			fragmentShader: _RESOLVE_FRAG,
			depthTest: false,
			depthWrite: false,
			blending: NoBlending
		} );
		this._resolveScene = new Scene();
		this._resolveScene.add( new Mesh( this._quadGeom, this._resolveMaterial ) );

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

		const { extensions } = this.renderer;
		return extensions.has( 'EXT_float_blend' ) && extensions.has( 'OES_texture_float_linear' ) ? FloatType : HalfFloatType;

	}

	/**
	 * Ensures internal HDR render targets match the renderer's drawing buffer size.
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

		this._sampleTarget = new WebGLRenderTarget( width, height, {
			type: this.targetType,
			format: RGBAFormat,
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			depthBuffer: true,
			samples: this.msaaSamples
		} );

		this._accumTarget = new WebGLRenderTarget( width, height, {
			type: this._getSumType(),
			format: RGBAFormat,
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			depthBuffer: false
		} );

		this._accumMaterial.uniforms.tSample.value = this._sampleTarget.texture;
		this._resolveMaterial.uniforms.tAccum.value = this._accumTarget.texture;

	}

	/**
	 * Renders one complete offline accumulated frame cleanly into `outputTarget` (or default canvas if `null`).
	 *
	 * @param {Object} params - Frame render callbacks and targets.
	 * @param {Scene} params.scene - Three.js Scene.
	 * @param {Camera} params.camera - Active Camera (or `CineCamera`).
	 * @param {number} params.frameIndex - Integer output frame index.
	 * @param {function(number, number, Object): (Promise<void>|void)} [params.updateScene] - Evaluates scene at `(timeSeconds, frameFloat, sample)`.
	 * @param {function(WebGLRenderTarget, Object): void} [params.renderSample] - Optional custom per-sample render hook (renders linear HDR into `target`).
	 * @param {?WebGLRenderTarget} [params.outputTarget=null] - Destination target (`null` resolves with tone mapping + sRGB directly to canvas).
	 * @param {boolean} [params.resolveToOutput=true] - Set false to leave raw linear HDR in `this.accumulationTarget`.
	 * @return {Promise<Object>} Frame statistics (`samples`, `renderMs`, `apertureRadius`).
	 */
	async renderFrame( { scene, camera, frameIndex, updateScene, renderSample, outputTarget = null, resolveToOutput = true } ) {

		const t0 = performance.now();
		const renderer = this.renderer;
		renderer.getDrawingBufferSize( _size );
		const width = Math.max( 1, Math.round( _size.width ) );
		const height = Math.max( 1, Math.round( _size.height ) );
		this._ensureTargets( width, height );

		const { samples } = this.getFramePlan( frameIndex, camera );

		const prevTarget = renderer.getRenderTarget();
		const prevAutoClear = renderer.autoClear;
		const prevToneMapping = renderer.toneMapping;
		const prevClearAlpha = renderer.getClearAlpha();
		renderer.getClearColor( _clearColor );

		// Clear linear HDR accumulation buffer to zero
		renderer.setRenderTarget( this._accumTarget );
		renderer.setClearColor( 0x000000, 0 );
		renderer.clear( true, false, false );
		renderer.setClearColor( _clearColor, prevClearAlpha );

		// Accumulate in linear HDR (disable tone mapping during sub-samples so bright highlights blend physically)
		renderer.toneMapping = NoToneMapping;

		for ( let i = 0; i < samples.length; i ++ ) {

			const sample = samples[ i ];
			const frameFloat = frameIndex + sample.frameOffset;
			const timeSeconds = frameFloat / this.fps;

			if ( updateScene ) {

				await updateScene( timeSeconds, frameFloat, sample );

			}

			for ( let j = 0; j < this.lightJitters.length; j ++ ) {

				this.lightJitters[ j ]( sample.lightU, sample.lightV, sample );

			}

			if ( this.onSubSample ) {

				this.onSubSample( sample );

			}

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
			this._accumMaterial.uniforms.uWeight.value = sample.weight;
			renderer.autoClear = false;
			renderer.setRenderTarget( this._accumTarget );
			renderer.render( this._accumScene, this._quadCamera );

		}

		// Restore tone mapping and resolve linear HDR -> display output (canvas or target)
		renderer.toneMapping = prevToneMapping;
		renderer.autoClear = true;

		if ( resolveToOutput ) {

			renderer.setRenderTarget( outputTarget );
			renderer.render( this._resolveScene, this._quadCamera );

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
	 * Synchronous variant of `renderFrame` for scenes whose `updateScene` callback is synchronous.
	 * Guarantees zero async microtask yields between sub-sample draws and final canvas resolve,
	 * making it directly safe to call immediately before `WebCodecsRecorder.captureFrameSync()`.
	 *
	 * @param {Object} params - Same parameters as `renderFrame` (with synchronous `updateScene`).
	 * @return {Object} Frame statistics (`samples`, `renderMs`, `apertureRadius`, `focusDistance`).
	 */
	renderFrameSync( { scene, camera, frameIndex, updateScene, renderSample, outputTarget = null, resolveToOutput = true } ) {

		const t0 = performance.now();
		const renderer = this.renderer;
		renderer.getDrawingBufferSize( _size );
		const width = Math.max( 1, Math.round( _size.width ) );
		const height = Math.max( 1, Math.round( _size.height ) );
		this._ensureTargets( width, height );

		const { samples } = this.getFramePlan( frameIndex, camera );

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

			if ( updateScene ) updateScene( timeSeconds, frameFloat, sample );

			for ( let j = 0; j < this.lightJitters.length; j ++ ) {

				this.lightJitters[ j ]( sample.lightU, sample.lightV, sample );

			}

			if ( this.onSubSample ) this.onSubSample( sample );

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

			this._accumMaterial.uniforms.uWeight.value = sample.weight;
			renderer.autoClear = false;
			renderer.setRenderTarget( this._accumTarget );
			renderer.render( this._accumScene, this._quadCamera );

		}

		renderer.toneMapping = prevToneMapping;
		renderer.autoClear = true;

		if ( resolveToOutput ) {

			renderer.setRenderTarget( outputTarget );
			renderer.render( this._resolveScene, this._quadCamera );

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
	 * Exposes the linear HDR accumulation render target (e.g. for EXR export or custom post-processing).
	 *
	 * @type {?WebGLRenderTarget}
	 */
	get accumulationTarget() {

		return this._accumTarget;

	}

	/**
	 * Disposes internal GPU render targets, geometry, and materials.
	 */
	dispose() {

		if ( this._sampleTarget ) this._sampleTarget.dispose();
		if ( this._accumTarget ) this._accumTarget.dispose();
		this._quadGeom.dispose();
		this._accumMaterial.dispose();
		this._resolveMaterial.dispose();
		this._sampleTarget = null;
		this._accumTarget = null;

	}

}

export {
	OfflineAccumulator,
	OfflineAccumulatorBase,
	applyCameraJitter,
	restoreCameraJitter
};
