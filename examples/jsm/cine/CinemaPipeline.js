import {
	ColorManagement,
	NoBlending,
	NoToneMapping,
	NodeMaterial,
	QuadMesh,
	RectAreaLightNode,
	RenderPipeline,
	VSMShadowMap
} from 'three/webgpu';
import { pass, renderOutput, texture } from 'three/tsl';

import { RectAreaLightTexturesLib } from '../lights/RectAreaLightTexturesLib.js';
import { CinematicGI } from '../lighting/CinematicGI.js';
import { contactShadows } from '../tsl/display/ScreenSpaceContactShadowsNode.js';
import { volumetricFog } from '../tsl/display/VolumetricFogNode.js';
import { sunShafts } from '../tsl/display/ScreenSpaceSunShaftsNode.js';
import { bokehDoF } from '../tsl/display/BokehDoFNode.js';
import { anamorphicFlare } from '../tsl/display/AnamorphicFlareNode.js';
import { lensEffects } from '../tsl/display/LensEffectsNode.js';
import { cinePost } from '../tsl/display/CinePostNode.js';
import { lutGrade } from '../tsl/display/LUTPostNode.js';
import { applyIrradianceVolumeToScene } from '../tsl/lighting/IrradianceVolumeNode.js';
import { createFilmLUT } from './CubeLUTLoader.js';
import { applyLookPreset } from './LookPresets.js';
import { applyCinemaLens } from './LensPresetLibrary.js';
import { FrameClock } from '../offline/FrameClock.js';
import { OfflineAccumulatorWebGPU } from '../offline/OfflineAccumulatorWebGPU.js';
import { latticeSample } from '../offline/Sampling.js';
import { AreaShadowFilter } from '../tsl/shadows/AreaShadowFilter.js';

const _lightSample = [ 0, 0 ];
let _ltcInitialized = false;

/**
 * Idempotently initializes the Linearly Transformed Cosines (LTC) lookup tables required
 * for `RectAreaLight`, `StudioLightRig`, and `AreaLightShadowRig` under `WebGPURenderer`.
 *
 * @private
 */
function _initWebGPURectAreaLights() {

	if ( ! _ltcInitialized ) {

		RectAreaLightNode.setLTC( RectAreaLightTexturesLib.init() );
		_ltcInitialized = true;

	}

}

/**
 * Normalizes a boolean-or-options feature flag into `null` (disabled) or an options object.
 *
 * @private
 * @param {any} value - Feature flag (`false`, `true`, or configuration object).
 * @param {boolean} [defaultEnabled=false] - Whether `undefined` enables the feature.
 * @return {?Object} Normalized configuration object or `null` when disabled.
 */
function _resolveFeatureOptions( value, defaultEnabled = false ) {

	if ( value === undefined ) return defaultEnabled ? {} : null;
	if ( value === false || value === null ) return null;
	if ( value === true ) return {};
	if ( typeof value === 'object' ) return value;

	return defaultEnabled ? {} : null;

}

/**
 * Normalizes the `gi` option into `null` (disabled) or a `CinematicGI` options object.
 *
 * @private
 * @param {any} value - `'none' | 'preview' | 'studio' | 'ultra' | boolean | Object`.
 * @param {?Object} passOptions - Optional render target options forwarded to `pass()`.
 * @return {?Object} Resolved `CinematicGI` constructor options or `null`.
 */
function _resolveGIOptions( value, passOptions ) {

	if ( value === undefined || value === null || value === false ) return null;

	let opts = null;

	if ( typeof value === 'string' ) {

		const trimmed = value.trim().toLowerCase();
		if ( trimmed === '' || trimmed === 'none' ) return null;
		opts = { preset: trimmed };

	} else if ( value === true ) {

		opts = { preset: 'studio' };

	} else if ( typeof value === 'object' ) {

		if ( typeof value.preset === 'string' && value.preset.trim().toLowerCase() === 'none' ) {

			return null;

		}

		opts = { ...value };

	}

	if ( opts !== null && passOptions !== null && opts.passOptions === undefined ) {

		opts.passOptions = passOptions;

	}

	return opts;

}

/**
 * Normalizes a Blender AgX look name string, mapping Blender's `'MEDIUM_HIGH_CONTRAST'`
 * alias cleanly onto Rusty3JS's `'PUNCHY'` AgX look preset.
 *
 * @private
 * @param {string} lookName - Requested AgX look identifier.
 * @return {string} Normalized `AGX_LOOKS` key.
 */
function _normalizeAgXLookName( lookName ) {

	const upper = String( lookName ).trim().toUpperCase().replace( /[\s-]+/g, '_' );

	if ( upper === 'MEDIUM_HIGH_CONTRAST' ) return 'PUNCHY';

	return upper;

}

/**
 * Builds a resolve-stage `CinePostNode` sharing the exact live `UniformNode`s of `master`,
 * so runtime grading updates, `setLook()`, `setLens()`, and `syncFrame()` stay synchronized
 * between interactive `RenderPipeline` and offline `OfflineAccumulatorWebGPU` resolves.
 *
 * @private
 * @param {Node<vec4>} inputNode - Accumulated linear-HDR texture node.
 * @param {CinePostNode} master - Primary `CinePostNode` whose live uniforms are shared.
 * @return {CinePostNode} Shared-uniform resolve-stage `CinePostNode`.
 */
function _createSharedCinePost( inputNode, master ) {

	const cp = cinePost( inputNode, {
		slope: master.slope,
		offset: master.offset,
		power: master.power,
		saturation: master.saturation,
		shadowTint: master.shadowTint,
		highlightTint: master.highlightTint,
		splitBalance: master.splitBalance,
		splitStrength: master.splitStrength,
		halationStrength: master.halationStrength,
		halationThreshold: master.halationThreshold,
		halationTint: master.halationTint,
		halationNode: master.halationNode,
		grainIntensity: master.grainIntensity,
		frameSeed: master.frameSeed,
		vignetteIntensity: master.vignetteIntensity,
		vignetteRoundness: master.vignetteRoundness,
		vignetteSmoothness: master.vignetteSmoothness,
		toneMappingMode: master.toneMappingMode,
		agxLook: master.agxLook,
		agxExposure: master.agxExposure
	} );

	// Share live AgX look uniform nodes so setAgXLook() updates both live and MRQ resolves
	cp._agxLookSlope = master._agxLookSlope;
	cp._agxLookOffset = master._agxLookOffset;
	cp._agxLookPower = master._agxLookPower;
	cp._agxLookSaturation = master._agxLookSaturation;

	return cp;

}

/**
 * Rusty3JS Unified One-Call Studio WebGPU Render Pipeline Composer.
 *
 * Automatically initializes WebGPU `RectAreaLight` LTC lookup tables and assembles the
 * complete linear-HDR to display-referred studio post-processing chain:
 *
 * 1. Base pass (`CinematicGI` MRT hybrid GI or `pass( scene, camera )`)
 * 2. Optional `VolumetricFogNode` (linear HDR, depth-aware)
 * 3. Optional `ScreenSpaceSunShaftsNode` (linear HDR, depth-occluded crepuscular rays)
 * 4. Optional `BokehDoFNode` (linear HDR, physical CoC Vogel-spiral bokeh)
 * 5. Optional `AnamorphicFlareNode` (linear HDR, cascaded horizontal streaks + ghosts)
 * 6. Optional `LensEffectsNode` (Brown-Conrady distortion, lateral CA, veiling bloom)
 * 7. Optional `CinePostNode` (ASC CDL v1.2, split toning, halation, grain, vignette)
 * 8. Optional `LUTPostNode` (applied after `renderOutput(...)` for display-referred 3D LUTs)
 *
 * Optionally wraps `RenderPipeline` inside `OfflineAccumulatorWebGPU` with automatic
 * per-subsample seed rotation and camera synchronization for Movie Render Queue output.
 *
 * @three_import import { CinemaPipeline, createCinemaPipeline } from 'three/addons/cine/CinemaPipeline.js';
 */
class CinemaPipeline {

	/**
	 * Constructs and wires a unified WebGPU studio cinema pipeline.
	 *
	 * @param {WebGPURenderer} renderer - Active `WebGPURenderer` instance.
	 * @param {Scene} scene - Target Three.js `Scene`.
	 * @param {Camera} camera - Active `CineCamera` or `PerspectiveCamera`.
	 * @param {Object} [options={}] - Pipeline feature toggles, presets, and node options.
	 * @param {('none'|'preview'|'studio'|'ultra'|boolean|Object)} [options.gi='none'] - Hybrid GI preset or `CinematicGI` config object.
	 * @param {(boolean|Object)} [options.contactShadows=false] - Enable UE5 `ScreenSpaceContactShadowsNode` or pass its options.
	 * @param {(boolean|Object)} [options.volumetricFog=false] - Enable `VolumetricFogNode` or pass its options.
	 * @param {(boolean|Object)} [options.sunShafts=false] - Enable `ScreenSpaceSunShaftsNode` or pass its options.
	 * @param {(boolean|Object)} [options.bokehDoF=false] - Enable `BokehDoFNode` or pass its options.
	 * @param {(boolean|Object)} [options.anamorphicFlare=false] - Enable `AnamorphicFlareNode` or pass its options.
	 * @param {(boolean|Object)} [options.lensEffects=false] - Enable `LensEffectsNode` or pass its options.
	 * @param {(boolean|Object)} [options.cinePost=true] - Enable `CinePostNode` (default `true`) or pass its options.
	 * @param {(boolean|string|Object)} [options.agx=false] - Enable inline Blender 4.x AgX tone mapping (`true`, look name e.g. `'PUNCHY'`, or `{ look, exposure }`).
	 * @param {boolean} [options.cleanPhysical=false] - Convenience preset configuring glare-free physical AgX (`'PUNCHY'`) with zero bloom, zero anamorphic flare, zero halation, and zero sun shafts unless explicitly enabled.
	 * @param {boolean} [options.glareFree=false] - Alias for `options.cleanPhysical`.
	 * @param {?string} [options.preset=null] - Named pipeline preset (e.g. `'clean'` enables `cleanPhysical` mode).
	 * @param {?(string|Data3DTexture|Texture3DNode|Object)} [options.lut=null] - Film LUT preset name (e.g. `'KODAK_2383'`), `Data3DTexture`, `{ texture }` bundle, or parsed `.cube` LUT.
	 * @param {number} [options.lutIntensity=0.75] - Display 3D LUT blend intensity in `[ 0, 1 ]`.
	 * @param {number} [options.lutSize=17] - Procedural 3D LUT cube resolution when creating a preset LUT by name.
	 * @param {?Object} [options.lutOptions=null] - Optional extra options forwarded to `LUTPostNode` (e.g. `{ encodeLog, inputGain }`).
	 * @param {?(string|Object)} [options.look=null] - `LOOK_PRESETS` key applied via `applyLookPreset`.
	 * @param {?(string|Object)} [options.lens=null] - `CINEMA_LENS_PROFILES` key applied via `applyCinemaLens`.
	 * @param {?Object} [options.lensOverrides=null] - Optional overrides forwarded to `applyCinemaLens`.
	 * @param {?Object} [options.lightRig=null] - Optional `StudioLightRig` updated by `setLook()`.
	 * @param {(boolean|Object)} [options.accumulator=false] - Enable `OfflineAccumulatorWebGPU` or pass its options.
	 * @param {?(Vector3|Array<number>|Object)} [options.sunDirection=null] - Optional initial world-space sun direction for `sunShafts`.
	 * @param {number} [options.fps=30] - Sequence framerate for single-pass `renderFrame()` time computation.
	 * @param {number} [options.warmUpFrames=0] - UE5 Movie Render Queue style default warm-up frame count executed automatically after `notifyCameraCut()` before capturing frame 0.
	 * @param {?function(number, number, number, CinemaPipeline): void} [options.onWarmUpTick=null] - Optional callback `( warmUpIndex, totalWarmUpFrames, dtSeconds, pipeline )` called on each warm-up frame (ideal for stepping `PhysicsWorld` cloth/soft-bodies).
	 * @param {('hold'|'preroll')} [options.warmUpMode='hold'] - Time stepping mode when invoking `updateSceneFn` during warm-up (`'hold'` holds cut time while settling simulation; `'preroll'` advances negative pre-roll ticks up to the cut frame).
	 * @param {boolean} [options.warmUpRenderPass=true] - When `true`, renders warm-up passes so temporal GI/denoiser buffers settle prior to frame 0.
	 * @param {?Object} [options.passOptions=null] - Optional render target options forwarded to `pass()`.
	 */
	constructor( renderer, scene, camera, options = {} ) {

		if ( ! renderer ) throw new Error( 'CinemaPipeline: renderer is required.' );
		if ( ! scene ) throw new Error( 'CinemaPipeline: scene is required.' );
		if ( ! camera ) throw new Error( 'CinemaPipeline: camera is required.' );

		_initWebGPURectAreaLights();

		const opts = options || {};
		const rawPreset = typeof opts.preset === 'string' ? opts.preset.trim().toLowerCase() : '';
		const isCleanPhysical = Boolean(
			opts.cleanPhysical === true ||
			opts.glareFree === true ||
			rawPreset === 'clean' ||
			rawPreset === 'clean-physical' ||
			rawPreset === 'clean_physical' ||
			rawPreset === 'glare-free' ||
			rawPreset === 'glare_free'
		);

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isCinemaPipeline = true;

		/**
		 * Whether this pipeline was initialized in glare-free clean physical cinema mode.
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.cleanPhysical = isCleanPhysical;

		this._preserveRendererToneMapping = opts.preserveRendererToneMapping === true;

		/**
		 * Active renderer.
		 *
		 * @type {WebGPURenderer}
		 */
		this.renderer = renderer;

		/**
		 * Target scene.
		 *
		 * @type {Scene}
		 */
		this.scene = scene;

		/**
		 * Active camera.
		 *
		 * @type {Camera}
		 */
		this.camera = camera;

		/**
		 * Optional studio light rig controlled by `setLook()`.
		 *
		 * @type {?Object}
		 */
		this.lightRig = opts.lightRig || null;

		/**
		 * Active look preset name (when applied).
		 *
		 * @type {?string}
		 */
		this.currentLook = null;

		/**
		 * Active cinema lens profile name (when applied).
		 *
		 * @type {?string}
		 */
		this.currentLens = null;

		/**
		 * Active 3D LUT identifier (when applied).
		 *
		 * @type {?string}
		 */
		this.currentLUT = null;

		this._lutIntensity = opts.lutIntensity !== undefined ? opts.lutIntensity : 0.75;
		this._lutSize = opts.lutSize !== undefined ? opts.lutSize : 17;
		this._lutOptions = opts.lutOptions || {};
		this._ownedTextures = new Set();
		this._currentFrameIndex = 0;
		this._fps = opts.fps !== undefined ? opts.fps : 30;
		this.warmUpFrames = Number.isFinite( opts.warmUpFrames ) && opts.warmUpFrames > 0
			? Math.floor( opts.warmUpFrames )
			: 0;
		this.onWarmUpTick = typeof opts.onWarmUpTick === 'function' ? opts.onWarmUpTick : null;
		this.warmUpMode = opts.warmUpMode === 'preroll' ? 'preroll' : 'hold';
		this._warmUpRenderPass = opts.warmUpRenderPass !== undefined ? Boolean( opts.warmUpRenderPass ) : true;
		this._pendingWarmUpFrames = 0;
		this._pendingWarmUpTick = null;
		this._lastWarmUpStats = { warmUpFramesExecuted: 0, warmUpRenderPasses: 0 };
		this._disposed = false;

		const passOptions = opts.passOptions !== undefined ? opts.passOptions : null;

		// 1. Base pass: CinematicGI (MRT) or standard scene pass
		const giOpts = _resolveGIOptions( opts.gi, passOptions );
		let giInstance = null;
		let scenePass = null;
		let chain = null;

		if ( giOpts !== null ) {

			giInstance = new CinematicGI( scene, camera, giOpts );
			const giGraph = giInstance.buildOutputNode();
			scenePass = giGraph.scenePass;
			chain = giGraph.outputNode;

		} else {

			scenePass = passOptions !== null
				? pass( scene, camera, passOptions )
				: pass( scene, camera );
			chain = scenePass.getTextureNode( 'output' );

		}

		const depthNode = scenePass.getTextureNode( 'depth' );

		// 1b. Optional UE5 ScreenSpaceContactShadowsNode (linear HDR, uses pass depth)
		const contactShadowsOpts = _resolveFeatureOptions( opts.contactShadows, false );
		let contactShadowsNode = null;

		if ( contactShadowsOpts !== null ) {

			contactShadowsNode = contactShadows( chain, depthNode, camera, contactShadowsOpts );

			if ( contactShadowsOpts.light ) {

				contactShadowsNode.syncLight( contactShadowsOpts.light );

			} else if ( this.lightRig ) {

				contactShadowsNode.syncLight( this.lightRig );

			} else if ( scene && typeof scene.traverse === 'function' ) {

				// Auto-discover primary shadow-casting key light so contact shadows never march along a wrong default vector
				let primaryLight = null;
				scene.traverse( ( obj ) => {

					if ( primaryLight !== null || obj.visible === false ) return;
					if ( obj.isAreaLightShadowRig === true || obj.isModernLightingRig === true ) {

						primaryLight = obj.keyRig || obj;

					} else if ( ( obj.isDirectionalLight === true || obj.isSpotLight === true ) && obj.castShadow === true ) {

						primaryLight = obj;

					}

				} );
				if ( primaryLight !== null ) contactShadowsNode.syncLight( primaryLight );

			}

			chain = contactShadowsNode;

		}

		// 2. Optional VolumetricFogNode (linear HDR, uses pass depth)
		const fogOpts = _resolveFeatureOptions( opts.volumetricFog, false );
		let volumetricFogNode = null;

		if ( fogOpts !== null ) {

			volumetricFogNode = volumetricFog( chain, depthNode, camera, fogOpts );
			chain = volumetricFogNode;

		}

		// 3. Optional ScreenSpaceSunShaftsNode (linear HDR, uses pass depth)
		const sunShaftsOpts = _resolveFeatureOptions( opts.sunShafts, false );
		let sunShaftsNode = null;

		if ( sunShaftsOpts !== null ) {

			sunShaftsNode = sunShafts( chain, depthNode, sunShaftsOpts );
			chain = sunShaftsNode;

		}

		// 4. Optional BokehDoFNode (linear HDR, uses pass depth)
		const bokehOpts = _resolveFeatureOptions( opts.bokehDoF, false );
		let bokehDoFNode = null;

		if ( bokehOpts !== null ) {

			bokehDoFNode = bokehDoF( chain, depthNode, camera, bokehOpts );
			chain = bokehDoFNode;

		}

		// 5. Optional AnamorphicFlareNode (linear HDR)
		const flareOpts = _resolveFeatureOptions( opts.anamorphicFlare, false );
		let anamorphicFlareNode = null;

		if ( flareOpts !== null ) {

			anamorphicFlareNode = anamorphicFlare( chain, flareOpts );
			chain = anamorphicFlareNode;

		}

		// 6. Optional LensEffectsNode (optical radial distortion, lateral CA, veiling bloom)
		const lensEffectsOpts = _resolveFeatureOptions( opts.lensEffects, false );
		let lensEffectsNode = null;

		if ( lensEffectsOpts !== null ) {

			const resolvedLensEffectsOpts = isCleanPhysical
				? {
					glareFree: true,
					bloomStrength: 0.0,
					bloomThreshold: 3.0,
					...lensEffectsOpts
				}
				: lensEffectsOpts;

			lensEffectsNode = lensEffects( chain, resolvedLensEffectsOpts );
			chain = lensEffectsNode;

		}

		// Linear HDR pre-grading boundary (used per-sample when OfflineAccumulatorWebGPU is enabled)
		this._preDisplayLinearNode = chain;

		// 7. Optional CinePostNode (default enabled: ASC CDL + split toning + halation + optional Blender AgX + grain + vignette)
		const rawCinePostOpts = _resolveFeatureOptions( opts.cinePost, true );
		let cinePostOpts = rawCinePostOpts !== null ? { ...rawCinePostOpts } : null;

		if ( isCleanPhysical && cinePostOpts !== null ) {

			if ( cinePostOpts.halationStrength === undefined ) cinePostOpts.halationStrength = 0.0;
			if ( cinePostOpts.halationThreshold === undefined ) cinePostOpts.halationThreshold = 2.5;

		}

		const enableInlineAgX = ( opts.agx !== undefined && opts.agx !== null && opts.agx !== false ) ||
			( isCleanPhysical && opts.agx !== false && opts.cinePost !== false );

		if ( enableInlineAgX ) {

			if ( cinePostOpts === null ) cinePostOpts = {};
			cinePostOpts.toneMappingMode = 'agx';

			if ( typeof opts.agx === 'string' ) {

				cinePostOpts.agxLook = _normalizeAgXLookName( opts.agx );

			} else if ( typeof opts.agx === 'object' && opts.agx !== null ) {

				if ( opts.agx.look !== undefined ) {

					cinePostOpts.agxLook = _normalizeAgXLookName( opts.agx.look );

				} else if ( isCleanPhysical && cinePostOpts.agxLook === undefined ) {

					cinePostOpts.agxLook = 'PUNCHY';

				}

				if ( opts.agx.exposure !== undefined ) cinePostOpts.agxExposure = opts.agx.exposure;

			} else if ( isCleanPhysical && cinePostOpts.agxLook === undefined ) {

				cinePostOpts.agxLook = 'PUNCHY';

			}

			if ( isCleanPhysical && cinePostOpts.agxExposure === undefined ) {

				cinePostOpts.agxExposure = 1.0;

			}

			if ( ! this._preserveRendererToneMapping && renderer && 'toneMapping' in renderer ) {

				renderer.toneMapping = NoToneMapping;

			}

		}

		let cinePostNode = null;

		if ( cinePostOpts !== null ) {

			cinePostNode = cinePost( chain, cinePostOpts );
			chain = cinePostNode;

		}

		// Optional 3D Bounce-Light Irradiance Probe Volume binding across scene materials
		this.irradianceVolume = null;

		if ( opts.irradianceVolume !== undefined && opts.irradianceVolume !== null && opts.irradianceVolume !== false ) {

			const irrVol = opts.irradianceVolume.isIrradianceProbeVolume
				? opts.irradianceVolume
				: ( opts.irradianceVolume.volume || null );

			if ( irrVol !== null ) {

				this.irradianceVolume = irrVol;
				const irrOpts = opts.irradianceVolume.isIrradianceProbeVolume ? {} : opts.irradianceVolume;
				applyIrradianceVolumeToScene( scene, irrVol, irrOpts );

			}

		}

		this._linearChainNode = chain;

		// 8. Optional display-referred LUTPostNode (applied after renderOutput(...))
		let lutPostNode = null;
		let outputNode = chain;

		if ( opts.lut !== undefined && opts.lut !== null && opts.lut !== false ) {

			const resolved = this._resolveLUTInput( opts.lut );
			const displayNode = renderOutput( chain );
			const mergedLutOpts = {
				...this._lutOptions,
				...resolved.extraOptions,
				intensity: resolved.intensity !== undefined ? resolved.intensity : this._lutIntensity
			};

			lutPostNode = lutGrade( displayNode, resolved.source, mergedLutOpts );

			if ( resolved.createdTextureByNode && lutPostNode.lutTexture ) {

				this._ownedTextures.add( lutPostNode.lutTexture );

			}

			this.currentLUT = resolved.label;
			outputNode = lutPostNode;

		}

		/**
		 * Exposed stage handles for live runtime uniform manipulation.
		 *
		 * @type {{
		 *   scenePass: PassNode,
		 *   gi: ?CinematicGI,
		 *   volumetricFog: ?VolumetricFogNode,
		 *   sunShafts: ?ScreenSpaceSunShaftsNode,
		 *   bokehDoF: ?BokehDoFNode,
		 *   anamorphicFlare: ?AnamorphicFlareNode,
		 *   lensEffects: ?LensEffectsNode,
		 *   cinePost: ?CinePostNode,
		 *   lutPost: ?LUTPostNode
		 * }}
		 */
		this.nodes = {
			scenePass,
			gi: giInstance,
			contactShadows: contactShadowsNode,
			volumetricFog: volumetricFogNode,
			sunShafts: sunShaftsNode,
			bokehDoF: bokehDoFNode,
			anamorphicFlare: anamorphicFlareNode,
			lensEffects: lensEffectsNode,
			cinePost: cinePostNode,
			lutPost: lutPostNode
		};

		/**
		 * Final composed TSL output node for the active pipeline chain.
		 *
		 * @type {Node<vec4>}
		 */
		this.outputNode = outputNode;

		/**
		 * Managed WebGPU `RenderPipeline` driving single-pass interactive rendering.
		 *
		 * @type {RenderPipeline}
		 */
		this.renderPipeline = new RenderPipeline( renderer, this.outputNode );
		this.renderPipeline.outputColorTransform = ( lutPostNode === null );

		// Optional OfflineAccumulatorWebGPU wrapper with synchronized sub-sample hooks
		const accumOpts = _resolveFeatureOptions( opts.accumulator, false );

		/**
		 * Optional WebGPU offline multi-sample accumulator when `options.accumulator` is enabled.
		 *
		 * @type {?OfflineAccumulatorWebGPU}
		 */
		this.accumulator = null;
		this._samplePipeline = null;
		this._lutResolveQuad = null;
		this._lutResolveToneMapping = null;
		this._lutResolveColorSpace = null;
		this._lutResolveDithering = null;
		this._lutResolveAccumTex = null;
		this._shadowFilters = new Map();

		if ( accumOpts !== null ) {

			const userOnSubSample = typeof accumOpts.onSubSample === 'function' ? accumOpts.onSubSample : null;
			const userPostNode = typeof accumOpts.postNode === 'function' ? accumOpts.postNode : null;

			const accumConfig = {
				...accumOpts,
				// Avoid double-applying thin-lens camera aperture jitter when post-process bokehDoF is active
				useCameraAperture: accumOpts.useCameraAperture !== undefined
					? accumOpts.useCameraAperture
					: ( bokehDoFNode === null ),
				onSubSample: ( sample ) => {

					const sampleIdx = sample && sample.sampleIndex !== undefined ? sample.sampleIndex : 0;
					const stabilize = this.accumulator ? this.accumulator.stabilizeCameraSamples : true;
					const giFrameSeed = stabilize ? 0 : this._currentFrameIndex;

					if ( this.nodes.gi !== null ) {

						this.nodes.gi.applySubSampleSeed( sampleIdx, giFrameSeed );

					}

					if ( this.nodes.contactShadows !== null ) {

						this.nodes.contactShadows.syncCamera( this.camera );
						this.nodes.contactShadows.setFrame( giFrameSeed + sampleIdx );

					}

					if ( this.nodes.volumetricFog !== null ) {

						this.nodes.volumetricFog.applySubSampleSeed( sampleIdx, giFrameSeed );
						this.nodes.volumetricFog.syncCamera( this.camera );

					}

					if ( this.nodes.sunShafts !== null ) {

						this.nodes.sunShafts.applySubSampleSeed( sampleIdx, giFrameSeed );

					}

					if ( this.nodes.bokehDoF !== null ) {

						this.nodes.bokehDoF.syncCamera( this.camera );

					}

					// Auto-jitter physical AreaLightShadowRig / ModernLightingRig softboxes per sub-sample for butter-soft area penumbras
					const totalSamples = Math.max( 1, ( sample && sample.totalSamples ) || ( this.accumulator ? this.accumulator.totalSamples : 1 ) );
					// In this order every shutter step sees the whole emitter
					const lightIdx = sample && sample.spatialIndex !== undefined && this.accumulator
						? ( sample.spatialIndex * this.accumulator.temporalSamples + sample.temporalIndex ) % totalSamples
						: sampleIdx % totalSamples;

					if ( this.scene && typeof this.scene.traverse === 'function' ) {

						this.scene.traverse( ( obj ) => {

							if ( obj.visible === false ) return;

							if ( obj.isModernLightingRig === true && typeof obj.applySubSampleJitter === 'function' ) {

								obj.applySubSampleJitter( lightIdx, totalSamples );

							} else if ( obj.isAreaLightShadowRig === true && typeof obj.applySubSample === 'function' ) {

								latticeSample( lightIdx, totalSamples, 7, _lightSample );
								obj.applySubSample( _lightSample[ 0 ], _lightSample[ 1 ] );
								this._setShadowSample( obj, lightIdx, totalSamples );

							}

						} );

					}

					if ( userOnSubSample !== null ) {

						userOnSubSample( sample );

					}

				}
			};

			if ( userPostNode === null && cinePostNode !== null ) {

				accumConfig.postNode = ( linearHdrTexNode ) => _createSharedCinePost( linearHdrTexNode, cinePostNode );

			}

			this.accumulator = new OfflineAccumulatorWebGPU( renderer, accumConfig );
			this._fps = this.accumulator.fps;

			// Pure linear-HDR per-sample pipeline (no per-sample tone mapping or sRGB transform)
			this._samplePipeline = new RenderPipeline( renderer, this._preDisplayLinearNode );
			this._samplePipeline.outputColorTransform = false;

		}

		// Apply initial Look preset (before Lens profile so specific cinema lens overrides camera optics)
		if ( opts.look !== undefined && opts.look !== null && opts.look !== false ) {

			this.setLook( opts.look );

		}

		// Apply initial Hollywood Cinema Lens profile
		if ( opts.lens !== undefined && opts.lens !== null && opts.lens !== false ) {

			this.setLens( opts.lens, opts.lensOverrides || {} );

		}

		// Optional initial sun direction sync for ScreenSpaceSunShaftsNode
		const initialSunDir = opts.sunDirection !== undefined && opts.sunDirection !== null
			? opts.sunDirection
			: ( sunShaftsOpts && sunShaftsOpts.sunDirection !== undefined ? sunShaftsOpts.sunDirection : null );

		if ( this.nodes.sunShafts !== null && initialSunDir !== null ) {

			this.nodes.sunShafts.syncSunFromWorld( initialSunDir, this.camera, true );

		}

	}

	/**
	 * Resolves a preset name, `{ preset }` descriptor, `Data3DTexture`, `Texture3DNode`,
	 * `{ texture }` bundle, or parsed `.cube` LUT into a `LUTPostNode`-ready input descriptor.
	 *
	 * @private
	 * @param {(string|Data3DTexture|Texture3DNode|Object)} input - Caller LUT specification.
	 * @return {{ source: any, label: string, intensity: (number|undefined), extraOptions: Object, createdTextureByNode: boolean }} Resolved LUT metadata.
	 */
	_resolveLUTInput( input ) {

		if ( typeof input === 'string' ) {

			const bundle = createFilmLUT( input, this._lutSize );
			this._ownedTextures.add( bundle.texture );

			return {
				source: bundle,
				label: input.trim().toUpperCase(),
				intensity: undefined,
				extraOptions: {},
				createdTextureByNode: false
			};

		}

		if ( input && typeof input === 'object' && typeof input.preset === 'string' && ! input.texture && ! input.data ) {

			const size = input.size !== undefined ? input.size : this._lutSize;
			const bundle = createFilmLUT( input.preset, size );
			this._ownedTextures.add( bundle.texture );

			const extraOptions = {};
			if ( input.encodeLog !== undefined ) extraOptions.encodeLog = input.encodeLog;
			if ( input.inputGain !== undefined ) extraOptions.inputGain = input.inputGain;

			return {
				source: bundle,
				label: input.preset.trim().toUpperCase(),
				intensity: input.intensity,
				extraOptions,
				createdTextureByNode: false
			};

		}

		const isParsedCube = Boolean(
			input &&
			typeof input === 'object' &&
			typeof input.size === 'number' &&
			input.data &&
			! input.texture &&
			! input.isData3DTexture &&
			! input.isTexture &&
			! input.isTexture3DNode &&
			! input.isTextureNode
		);

		const label = input && typeof input === 'object'
			? ( input.title || ( input.lut && input.lut.title ) || input.name || 'CUSTOM' )
			: 'CUSTOM';

		return {
			source: input,
			label,
			intensity: undefined,
			extraOptions: {},
			createdTextureByNode: isParsedCube
		};

	}

	/**
	 * Applies a calibrated studio look preset (`LOOK_PRESETS` key or custom preset object)
	 * across renderer, scene, camera, optional light rig, `CinePostNode`, `VolumetricFogNode`,
	 * and `ScreenSpaceSunShaftsNode` live without rebuilding the shader graph.
	 *
	 * @param {(string|Object)} presetName - Look preset key (e.g. `'PIXAR_WARM'`, `'BLADE_RUNNER_NOIR'`) or custom preset object.
	 * @return {CinemaPipeline} A reference to this pipeline.
	 */
	setLook( presetName ) {

		const prevToneMapping = this.renderer.toneMapping;
		const usesInlineAgX = Boolean(
			this.nodes.cinePost !== null &&
			this.nodes.cinePost.toneMappingMode === 'agx' &&
			! this._preserveRendererToneMapping
		);

		const applied = applyLookPreset( presetName, {
			renderer: usesInlineAgX ? null : this.renderer,
			scene: this.scene,
			camera: this.camera,
			lightRig: this.lightRig,
			cinePost: this.nodes.cinePost,
			volumetricFog: this.nodes.volumetricFog
		} );

		if ( usesInlineAgX && applied && applied.renderer && applied.renderer.toneMappingExposure !== undefined ) {

			if ( this.nodes.cinePost.agxExposure && this.nodes.cinePost.agxExposure.isUniformNode ) {

				this.nodes.cinePost.agxExposure.value = applied.renderer.toneMappingExposure;

			}

			if ( this.renderer && 'toneMappingExposure' in this.renderer ) {

				this.renderer.toneMappingExposure = applied.renderer.toneMappingExposure;

			}

		}

		if ( this.nodes.contactShadows !== null ) {

			this.nodes.contactShadows.syncCamera( this.camera );

			if ( this.lightRig ) {

				this.nodes.contactShadows.syncLight( this.lightRig );

			}

		}

		if ( this.nodes.bokehDoF !== null ) {

			this.nodes.bokehDoF.syncCamera( this.camera );

		}

		if ( this.nodes.volumetricFog !== null ) {

			this.nodes.volumetricFog.syncCamera( this.camera );

		}

		if ( this.nodes.sunShafts !== null && applied && applied.volumetricFog && applied.volumetricFog.sunDirection ) {

			this.nodes.sunShafts.syncSunFromWorld( applied.volumetricFog.sunDirection, this.camera, true );

		}

		if ( this.renderPipeline !== null && this.renderer.toneMapping !== prevToneMapping ) {

			this.renderPipeline.needsUpdate = true;

		}

		this.currentLook = ( applied && applied.name ) || ( typeof presetName === 'string' ? presetName.trim().toUpperCase() : 'CUSTOM' );

		return this;

	}

	/**
	 * Applies a Hollywood cinema lens profile (`CINEMA_LENS_PROFILES` key or custom profile)
	 * across `camera`, `LensEffectsNode`, `AnamorphicFlareNode`, `BokehDoFNode`, `CinePostNode`,
	 * and `OfflineAccumulatorWebGPU` live without shader recompilation.
	 *
	 * @param {(string|Object)} profileName - Cinema lens key (e.g. `'PANAVISION_C_SERIES_40'`, `'COOKE_S4_50'`) or custom profile object.
	 * @param {Object} [overrides={}] - Optional per-call parameter overrides forwarded to `applyCinemaLens`.
	 * @return {CinemaPipeline} A reference to this pipeline.
	 */
	setLens( profileName, overrides = {} ) {

		const applied = applyCinemaLens(
			profileName,
			{
				camera: this.camera,
				lensEffects: this.nodes.lensEffects,
				anamorphicFlare: this.nodes.anamorphicFlare,
				bokehDoF: this.nodes.bokehDoF,
				cinePost: this.nodes.cinePost,
				accumulator: this.accumulator
			},
			overrides
		);

		if ( this.nodes.volumetricFog !== null ) {

			this.nodes.volumetricFog.syncCamera( this.camera );

		}

		this.currentLens = ( applied && applied.name ) || ( typeof profileName === 'string' ? profileName.trim().toUpperCase() : 'CUSTOM' );

		return this;

	}

	/**
	 * Hot-swaps the active display-referred 3D LUT (film stock preset name, `Data3DTexture`,
	 * `Texture3DNode`, `{ texture }` bundle, or parsed `.cube` LUT) and optional blend intensity.
	 * Passing `null` or `false` cleanly disables LUT grading by dialing intensity to `0`.
	 *
	 * @param {?(string|Data3DTexture|Texture3DNode|Object|boolean)} presetOrTexture - Film LUT preset name, texture/descriptor, or `null` to bypass.
	 * @param {number} [intensity] - Optional LUT blend intensity in `[ 0, 1 ]`.
	 * @return {CinemaPipeline} A reference to this pipeline.
	 */
	setLUT( presetOrTexture, intensity ) {

		if ( presetOrTexture === null || presetOrTexture === false ) {

			if ( this.nodes.lutPost !== null && this.nodes.lutPost.intensity.isUniformNode ) {

				this.nodes.lutPost.intensity.value = 0.0;

			}

			this.currentLUT = null;
			return this;

		}

		const resolved = this._resolveLUTInput( presetOrTexture );
		const targetIntensity = intensity !== undefined
			? intensity
			: ( resolved.intensity !== undefined ? resolved.intensity : undefined );

		if ( this.nodes.lutPost !== null ) {

			this.nodes.lutPost.setLUT( resolved.source );

			if ( resolved.createdTextureByNode && this.nodes.lutPost.lutTexture ) {

				this._ownedTextures.add( this.nodes.lutPost.lutTexture );

			}

			if ( targetIntensity !== undefined && this.nodes.lutPost.intensity.isUniformNode ) {

				this.nodes.lutPost.intensity.value = targetIntensity;

			}

		} else {

			const displayNode = renderOutput( this._linearChainNode );
			const lutNode = lutGrade( displayNode, resolved.source, {
				...this._lutOptions,
				...resolved.extraOptions,
				intensity: targetIntensity !== undefined ? targetIntensity : this._lutIntensity
			} );

			if ( resolved.createdTextureByNode && lutNode.lutTexture ) {

				this._ownedTextures.add( lutNode.lutTexture );

			}

			this.nodes.lutPost = lutNode;
			this.outputNode = lutNode;

			if ( this.renderPipeline !== null ) {

				this.renderPipeline.outputColorTransform = false;
				this.renderPipeline.outputNode = this.outputNode;
				this.renderPipeline.needsUpdate = true;

			}

		}

		if ( targetIntensity !== undefined ) {

			this._lutIntensity = targetIntensity;

		}

		this.currentLUT = resolved.label;

		return this;

	}

	/**
	 * Flushes temporal GI / SVGF denoiser history buffers across camera cuts or shot transitions,
	 * and optionally arms UE5 Movie Render Queue style auto warm-up frames executed automatically
	 * on the next `renderFrame()` before capturing frame 0.
	 *
	 * @param {Object} [options={}] - Optional camera-cut warm-up overrides.
	 * @param {number} [options.warmUpFrames] - Override warm-up frame count for this shot cut (defaults to `this.warmUpFrames`).
	 * @param {?function(number, number, number, CinemaPipeline): void} [options.onWarmUpTick] - Optional per-cut warm-up tick callback.
	 * @return {CinemaPipeline} A reference to this pipeline.
	 */
	notifyCameraCut( options = {} ) {

		if ( this.nodes.gi !== null ) {

			this.nodes.gi.notifyCameraCut();

		}

		const opts = options || {};
		const rawCount = opts.warmUpFrames !== undefined ? opts.warmUpFrames : this.warmUpFrames;
		const count = Number.isFinite( rawCount ) && rawCount > 0 ? Math.floor( rawCount ) : 0;

		if ( count > 0 ) {

			this._pendingWarmUpFrames = count;
			this._pendingWarmUpTick = typeof opts.onWarmUpTick === 'function' ? opts.onWarmUpTick : null;

		}

		return this;

	}

	/**
	 * Executes UE5 Movie Render Queue style silent warm-up frames prior to a shot cut so
	 * XPBD cloth/soft-body physics, spring secondary motion, and temporal GI/SVGF denoisers
	 * settle cleanly before the first captured frame.
	 *
	 * @param {number} [count=this.warmUpFrames] - Number of warm-up ticks to execute.
	 * @param {?function(number, number, ?Object): void} [updateSceneFn=null] - Optional scene update callback invoked per warm-up tick with `{ isWarmUp: true, warmUpIndex, warmUpCount, dt }`.
	 * @param {Object} [options={}] - Warm-up execution options.
	 * @param {number} [options.baseFrame=this._currentFrameIndex] - Target cut frame index.
	 * @param {('hold'|'preroll')} [options.mode=this.warmUpMode] - `'hold'` evaluates at `baseFrame`; `'preroll'` steps `[ baseFrame - count .. baseFrame - 1 ]`.
	 * @param {boolean} [options.renderPass=this._warmUpRenderPass] - Whether to render a throwaway GPU pass per warm-up frame.
	 * @param {?function(number, number, number, CinemaPipeline): void} [options.onWarmUpTick] - Optional per-tick callback override.
	 * @return {{ warmUpFramesExecuted: number, warmUpRenderPasses: number }} Warm-up execution summary.
	 */
	warmUpShotCut( count = this.warmUpFrames, updateSceneFn = null, options = {} ) {

		return FrameClock.of( this.renderer ).run( ( clock ) => this._warmUpShotCut( clock, count, updateSceneFn, options ) );

	}

	_warmUpShotCut( clock, count, updateSceneFn, options ) {

		const total = Number.isFinite( count ) && count > 0 ? Math.floor( count ) : 0;
		const opts = options || {};
		const tickCallback = typeof opts.onWarmUpTick === 'function'
			? opts.onWarmUpTick
			: ( this._pendingWarmUpTick || this.onWarmUpTick );

		this._pendingWarmUpFrames = 0;
		this._pendingWarmUpTick = null;

		if ( total <= 0 ) {

			this._lastWarmUpStats = { warmUpFramesExecuted: 0, warmUpRenderPasses: 0 };
			return { warmUpFramesExecuted: 0, warmUpRenderPasses: 0 };

		}

		const fps = Math.max( 1e-4, this._fps );
		const dt = 1 / fps;
		const baseFrame = Number.isFinite( opts.baseFrame ) ? opts.baseFrame : this._currentFrameIndex;
		const mode = opts.mode === 'preroll' || ( opts.mode === undefined && this.warmUpMode === 'preroll' )
			? 'preroll'
			: 'hold';
		const shouldRenderPass = opts.renderPass !== undefined ? Boolean( opts.renderPass ) : this._warmUpRenderPass;

		let warmUpRenderPasses = 0;

		for ( let w = 0; w < total; w ++ ) {

			const warmUpFrame = mode === 'preroll' ? baseFrame - ( total - w ) : baseFrame;
			const warmUpTime = warmUpFrame / fps;

			clock.set( warmUpTime, dt, baseFrame - ( total - w ) );

			if ( typeof tickCallback === 'function' ) {

				tickCallback( w, total, dt, this );

			}

			if ( typeof updateSceneFn === 'function' ) {

				updateSceneFn( warmUpTime, warmUpFrame, {
					isWarmUp: true,
					warmUpIndex: w,
					warmUpCount: total,
					dt
				} );

			}

			this.syncFrame( warmUpFrame );

			if ( shouldRenderPass ) {

				if ( this._samplePipeline !== null ) {

					this._samplePipeline.render();
					warmUpRenderPasses ++;

				} else if ( this.renderPipeline !== null ) {

					this.renderPipeline.render();
					warmUpRenderPasses ++;

				}

			}

		}

		const summary = {
			warmUpFramesExecuted: total,
			warmUpRenderPasses
		};
		this._lastWarmUpStats = summary;

		return summary;

	}

	/**
	 * Synchronizes per-frame dynamic uniforms (`cinePost.frameSeed`, `bokehDoF.syncCamera`,
	 * `volumetricFog.syncCamera`, and `sunShafts.syncSunFromWorld` when `sunDirection` or
	 * `sunPosition` is supplied).
	 *
	 * @param {number} frameIndex - Current integer or floating frame index.
	 * @param {Object} [options={}] - Optional per-frame synchronization hints.
	 * @param {(Vector3|Array<number>|Object)} [options.sunDirection] - World-space direction toward the sun for `sunShafts`.
	 * @param {(Vector3|Array<number>|Object)} [options.sunPosition] - 3D world position of a window/emitter light for `sunShafts`.
	 * @param {boolean} [options.isSunDirection=true] - Override `isDirection` flag when `sunDirection` is supplied.
	 * @return {CinemaPipeline} A reference to this pipeline.
	 */
	syncFrame( frameIndex, options = {} ) {

		const opts = options || {};
		this._currentFrameIndex = frameIndex | 0;

		if ( this.nodes.cinePost !== null && this.nodes.cinePost.frameSeed && this.nodes.cinePost.frameSeed.isUniformNode ) {

			this.nodes.cinePost.frameSeed.value = frameIndex;

		}

		if ( this.nodes.contactShadows !== null ) {

			this.nodes.contactShadows.syncCamera( this.camera );
			this.nodes.contactShadows.setFrame( frameIndex );

			if ( opts.contactShadowLight !== undefined && opts.contactShadowLight !== null ) {

				this.nodes.contactShadows.syncLight( opts.contactShadowLight );

			} else if ( opts.sunDirection !== undefined && opts.sunDirection !== null ) {

				this.nodes.contactShadows.syncLight( opts.sunDirection );

			}

		}

		if ( this.nodes.bokehDoF !== null ) {

			this.nodes.bokehDoF.syncCamera( this.camera );

		}

		if ( this.nodes.volumetricFog !== null ) {

			this.nodes.volumetricFog.syncCamera( this.camera );

		}

		if ( this.nodes.sunShafts !== null ) {

			if ( opts.sunDirection !== undefined && opts.sunDirection !== null ) {

				const isDir = opts.isSunDirection !== undefined ? Boolean( opts.isSunDirection ) : true;
				this.nodes.sunShafts.syncSunFromWorld( opts.sunDirection, this.camera, isDir );

			} else if ( opts.sunPosition !== undefined && opts.sunPosition !== null ) {

				this.nodes.sunShafts.syncSunFromWorld( opts.sunPosition, this.camera, false );

			}

		}

		return this;

	}

	/**
	 * Lets each sample draw the soft shadow of its share of a lamp. A filter of the scene's own stays in use.
	 *
	 * @private
	 * @param {AreaLightShadowRig} rig - The lamp.
	 * @param {number} index - Number of the sample.
	 * @param {number} count - Number of samples of the frame.
	 */
	_setShadowSample( rig, index, count ) {

		let filter = this._shadowFilters.get( rig );

		if ( filter === undefined ) {

			if ( rig.shadowLight.shadow.filterNode || this.renderer.shadowMap.type === VSMShadowMap ) return;

			filter = new AreaShadowFilter( rig );
			this._shadowFilters.set( rig, filter );

		}

		filter.setSample( index, count );

	}

	/**
	 * Resolves `accumulator.accumulationTarget` through shared `CinePostNode` -> `renderOutput`
	 * -> shared `LUTPostNode` when both `OfflineAccumulatorWebGPU` and a display-referred 3D LUT
	 * are enabled, ensuring zero double tone-mapping or double sRGB encoding.
	 *
	 * @private
	 * @param {?RenderTarget} outputTarget - Destination render target (`null` = canvas).
	 */
	_renderAccumulatedLUTResolve( outputTarget ) {

		const renderer = this.renderer;
		const accumTarget = this.accumulator.accumulationTarget;
		const lutMaster = this.nodes.lutPost;

		if ( ! accumTarget || ! lutMaster ) return;

		const needsBuild =
			this._lutResolveQuad === null ||
			this._lutResolveToneMapping !== renderer.toneMapping ||
			this._lutResolveColorSpace !== renderer.outputColorSpace ||
			this._lutResolveDithering !== renderer.dithering ||
			this._lutResolveAccumTex !== accumTarget.texture;

		if ( needsBuild ) {

			this._lutResolveToneMapping = renderer.toneMapping;
			this._lutResolveColorSpace = renderer.outputColorSpace;
			this._lutResolveDithering = renderer.dithering;
			this._lutResolveAccumTex = accumTarget.texture;

			const accumTexNode = texture( accumTarget.texture );
			const resolvedLinear = this.accumulator.postNode
				? this.accumulator.postNode( accumTexNode )
				: accumTexNode;
			const displayNode = renderOutput(
				resolvedLinear,
				this._lutResolveToneMapping,
				this._lutResolveColorSpace,
				this._lutResolveDithering
			);
			const gradedNode = lutGrade( displayNode, lutMaster.lutNode, {
				intensity: lutMaster.intensity,
				lutSize: lutMaster.lutSize,
				domainMin: lutMaster.domainMin,
				domainMax: lutMaster.domainMax,
				inputGain: lutMaster.inputGain,
				encodeLog: lutMaster.encodeLog
			} );

			if ( this._lutResolveQuad === null ) {

				this._lutResolveQuad = new QuadMesh();

			}

			if ( this._lutResolveQuad.material ) {

				this._lutResolveQuad.material.dispose();

			}

			const mat = new NodeMaterial();
			mat.name = 'Rusty3JS_CinemaPipeline_LUTResolve';
			mat.fragmentNode = gradedNode;
			mat.depthTest = false;
			mat.depthWrite = false;
			mat.blending = NoBlending;
			this._lutResolveQuad.material = mat;

		}

		const prevTarget = renderer.getRenderTarget();
		const prevTM = renderer.toneMapping;
		const prevCS = renderer.outputColorSpace;
		const prevDith = renderer.dithering;

		renderer.toneMapping = NoToneMapping;
		renderer.outputColorSpace = ColorManagement.workingColorSpace;
		renderer.dithering = false;

		renderer.setRenderTarget( outputTarget );
		this._lutResolveQuad.render( renderer );

		renderer.toneMapping = prevTM;
		renderer.outputColorSpace = prevCS;
		renderer.dithering = prevDith;
		renderer.setRenderTarget( prevTarget );

	}

	/**
	 * Renders a single studio frame synchronously.
	 *
	 * When `options.accumulator` is enabled, executes `OfflineAccumulatorWebGPU.renderFrameSync()`
	 * with per-subsample seed rotation, camera jitter sync, and linear-HDR accumulation followed
	 * by a single final display resolve (including optional display-referred 3D LUT).
	 * Otherwise evaluates `updateSceneFn`, syncs per-frame uniforms, and renders `RenderPipeline`.
	 *
	 * @param {number} frameIndex - Integer output frame index.
	 * @param {?function(number, number, ?Object): void} [updateSceneFn=null] - Optional per-sample / per-frame scene update callback `( timeSeconds, frameFloat, sample )`.
	 * @param {?RenderTarget} [outputTarget=null] - Optional destination `RenderTarget` (`null` draws to the WebGPU canvas).
	 * @return {Object} Frame render statistics.
	 */
	renderFrame( frameIndex, updateSceneFn = null, outputTarget = null ) {

		return FrameClock.of( this.renderer ).run( ( clock ) => this._renderFrame( clock, frameIndex, updateSceneFn, outputTarget ) );

	}

	_renderFrame( clock, frameIndex, updateSceneFn, outputTarget ) {

		this._currentFrameIndex = frameIndex | 0;

		let warmUpExecuted = 0;

		if ( this._pendingWarmUpFrames > 0 ) {

			const warmUpResult = this.warmUpShotCut( this._pendingWarmUpFrames, updateSceneFn, {
				baseFrame: frameIndex,
				renderPass: this._warmUpRenderPass
			} );
			warmUpExecuted = warmUpResult.warmUpFramesExecuted;

		}

		if ( this.nodes.cinePost !== null && this.nodes.cinePost.frameSeed && this.nodes.cinePost.frameSeed.isUniformNode ) {

			this.nodes.cinePost.frameSeed.value = frameIndex;

		}

		if ( this.accumulator !== null ) {

			const hasLUT = this.nodes.lutPost !== null;

			const stats = this.accumulator.renderFrameSync( {
				scene: this.scene,
				camera: this.camera,
				frameIndex,
				updateScene: typeof updateSceneFn === 'function' ? updateSceneFn : undefined,
				renderSample: () => {

					if ( this.nodes.contactShadows !== null ) {

						this.nodes.contactShadows.syncCamera( this.camera );

					}

					if ( this.nodes.volumetricFog !== null ) {

						this.nodes.volumetricFog.syncCamera( this.camera );

					}

					if ( this.nodes.bokehDoF !== null ) {

						this.nodes.bokehDoF.syncCamera( this.camera );

					}

					this._samplePipeline.render();

				},
				outputTarget,
				resolveToOutput: ! hasLUT
			} );

			if ( hasLUT ) {

				this._renderAccumulatedLUTResolve( outputTarget );

			}

			if ( warmUpExecuted > 0 && stats && typeof stats === 'object' ) {

				stats.warmUpFramesExecuted = warmUpExecuted;

			}

			return stats;

		}

		const timeSeconds = frameIndex / Math.max( 1e-4, this._fps );

		clock.set( timeSeconds, 1 / Math.max( 1e-4, this._fps ), frameIndex );

		if ( typeof updateSceneFn === 'function' ) {

			updateSceneFn( timeSeconds, frameIndex, null );

		}

		this.syncFrame( frameIndex );

		if ( outputTarget !== null ) {

			const prevTarget = this.renderer.getRenderTarget();
			this.renderer.setRenderTarget( outputTarget );
			this.renderPipeline.render();
			this.renderer.setRenderTarget( prevTarget );

		} else {

			this.renderPipeline.render();

		}

		const result = {
			samples: 1,
			frameIndex
		};

		if ( warmUpExecuted > 0 ) {

			result.warmUpFramesExecuted = warmUpExecuted;

		}

		return result;

	}

	/**
	 * Updates the active Blender 4.x AgX Filmic look live without shader recompilation.
	 *
	 * @param {string} lookName - AgX look preset (`'BASE'`, `'PUNCHY'`, `'HIGH_CONTRAST'`, `'LOW_CONTRAST'`, `'GOLDEN'`, `'GREYSCALE'`).
	 * @return {CinemaPipeline} A reference to this pipeline.
	 */
	setAgXLook( lookName ) {

		if ( this.nodes.cinePost && typeof this.nodes.cinePost.setAgXLook === 'function' ) {

			this.nodes.cinePost.setAgXLook( _normalizeAgXLookName( lookName ) );

		}

		return this;

	}

	/**
	 * Cleanly disposes all internal render pipelines, GI passes, offline accumulator targets,
	 * resolve quads, and internally created 3D LUT textures. Safe to call multiple times.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		if ( this.accumulator !== null ) {

			this.accumulator.dispose();
			this.accumulator = null;

		}

		for ( const filter of this._shadowFilters.values() ) filter.dispose();
		this._shadowFilters.clear();

		if ( this._samplePipeline !== null ) {

			this._samplePipeline.dispose();
			this._samplePipeline = null;

		}

		if ( this._lutResolveQuad !== null ) {

			if ( this._lutResolveQuad.material ) {

				this._lutResolveQuad.material.dispose();

			}

			this._lutResolveQuad.dispose();
			this._lutResolveQuad = null;

		}

		if ( this.renderPipeline !== null ) {

			this.renderPipeline.dispose();
			this.renderPipeline = null;

		}

		if ( this.nodes.gi !== null ) {

			this.nodes.gi.dispose();

		} else if ( this.nodes.scenePass !== null && typeof this.nodes.scenePass.dispose === 'function' ) {

			this.nodes.scenePass.dispose();

		}

		for ( const tex of this._ownedTextures ) {

			if ( tex && typeof tex.dispose === 'function' ) {

				tex.dispose();

			}

		}

		this._ownedTextures.clear();

		this.nodes.scenePass = null;
		this.nodes.gi = null;
		this.nodes.contactShadows = null;
		this.nodes.volumetricFog = null;
		this.nodes.sunShafts = null;
		this.nodes.bokehDoF = null;
		this.nodes.anamorphicFlare = null;
		this.nodes.lensEffects = null;
		this.nodes.cinePost = null;
		this.nodes.lutPost = null;

		this.outputNode = null;
		this._linearChainNode = null;
		this._preDisplayLinearNode = null;
		this._lutResolveAccumTex = null;

	}

}

/**
 * Factory helper creating a configured {@link CinemaPipeline} WebGPU studio composer.
 *
 * @param {WebGPURenderer} renderer - Active `WebGPURenderer` instance.
 * @param {Scene} scene - Target Three.js `Scene`.
 * @param {Camera} camera - Active `CineCamera` or `PerspectiveCamera`.
 * @param {Object} [options={}] - Pipeline feature toggles, presets, and node options.
 * @return {CinemaPipeline} Configured studio cinema pipeline.
 */
function createCinemaPipeline( renderer, scene, camera, options = {} ) {

	return new CinemaPipeline( renderer, scene, camera, options );

}

export { CinemaPipeline, createCinemaPipeline };
export default CinemaPipeline;
