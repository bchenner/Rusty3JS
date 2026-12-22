import { BlendMode, HalfFloatType, NormalBlending, RedFormat, RGFormat, UnsignedByteType } from 'three/webgpu';
import {
	diffuseColor,
	dot,
	exp,
	float,
	getViewPosition,
	isBackgroundDepth,
	luminance,
	max,
	metalness,
	min,
	mix,
	mrt,
	normalView,
	normalize,
	output,
	packNormalToRGB,
	pass,
	pow,
	roughness,
	sample,
	screenUV,
	smoothstep,
	uniform,
	unpackRGBToNormal,
	vec3,
	vec4,
	velocity
} from 'three/tsl';

import { ao } from '../tsl/display/GTAONode.js';
import { ssgi } from '../tsl/display/SSGINode.js';
import { ssr } from '../tsl/display/SSRNode.js';
import { denoise, temporalDenoise } from '../tsl/display/DenoiseNode.js';
import { vxgi } from './vxgi/VXGINode.js';

const GOLDEN_RATIO_CONJUGATE = 0.6180339887498949;
const PLASTIC_CONSTANT_INV = 0.7548776662466927;
const VXGI_TEMPORAL_CYCLE = 64;

/**
 * Standardized WebGPU hybrid global illumination presets for interactive preview,
 * studio offline rendering, and maximum-fidelity production passes.
 *
 * @type {Object<string, Object>}
 */
export const GI_PRESETS = /*@__PURE__*/ Object.freeze( {

	PREVIEW: Object.freeze( {
		name: 'preview',
		enableGTAO: true,
		gtaoResolutionScale: 0.5,
		gtaoSamples: 8,
		gtaoRadius: 0.25,
		enableSSGI: true,
		ssgiResolutionScale: 0.5,
		ssgiSliceCount: 1,
		ssgiStepCount: 6,
		ssgiRadius: 10,
		ssgiUseTemporalFiltering: true,
		enableSSR: false,
		ssrResolutionScale: 0.5,
		ssrStochastic: false,
		ssrBinaryRefine: false,
		ssrQuality: 0.5,
		ssrMaxDistance: 4,
		ssrMaxRoughness: 0.5,
		ssrMaxLuminance: 6.0,
		enableDenoise: false,
		denoiseQuality: 'fast',
		denoiseTemporal: false,
		enableVXGI: false,
		vxgiResolution: 64,
		vxgiConeCount: 2,
		vxgiConeAngle: 50
	} ),

	STUDIO: Object.freeze( {
		name: 'studio',
		enableGTAO: true,
		gtaoResolutionScale: 1,
		gtaoSamples: 16,
		gtaoRadius: 0.3,
		enableSSGI: true,
		ssgiResolutionScale: 1,
		ssgiSliceCount: 2,
		ssgiStepCount: 12,
		ssgiRadius: 12,
		ssgiUseTemporalFiltering: true,
		enableSSR: true,
		ssrResolutionScale: 1,
		ssrStochastic: true,
		ssrBinaryRefine: false,
		ssrQuality: 0.75,
		ssrMaxDistance: 8,
		ssrMaxRoughness: 0.65,
		ssrMaxLuminance: 3.5,
		ssrMirrorBias: 0.2,
		enableDenoise: true,
		denoiseQuality: 'quality',
		denoiseTemporal: true,
		enableVXGI: false,
		vxgiResolution: 128,
		vxgiConeCount: 3,
		vxgiConeAngle: 40
	} ),

	ULTRA: Object.freeze( {
		name: 'ultra',
		enableGTAO: true,
		gtaoResolutionScale: 1,
		gtaoSamples: 24,
		gtaoRadius: 0.35,
		enableSSGI: true,
		ssgiResolutionScale: 1,
		ssgiSliceCount: 4,
		ssgiStepCount: 16,
		ssgiRadius: 16,
		ssgiUseTemporalFiltering: true,
		enableSSR: true,
		ssrResolutionScale: 1,
		ssrStochastic: true,
		ssrBinaryRefine: true,
		ssrQuality: 1.0,
		ssrMaxDistance: 12,
		ssrMaxRoughness: 0.7,
		ssrMaxLuminance: 10.0,
		ssrMirrorBias: 0.15,
		enableDenoise: true,
		denoiseQuality: 'quality',
		denoiseTemporal: true,
		enableVXGI: true,
		vxgiResolution: 128,
		vxgiConeCount: 4,
		vxgiConeAngle: 35
	} )

} );

/**
 * Resolves a preset identifier or object against `GI_PRESETS`.
 *
 * @private
 * @param {(string|Object)} [preset='studio'] - Preset name (`'preview'`, `'studio'`, `'ultra'`) or preset config object.
 * @return {Object} Resolved preset configuration.
 */
function _resolvePreset( preset = 'studio' ) {

	if ( typeof preset === 'string' ) {

		const key = preset.toUpperCase();
		const resolved = GI_PRESETS[ key ];

		if ( resolved === undefined ) {

			throw new Error( `CinematicGI: Unknown preset "${ preset }". Expected one of: preview, studio, ultra.` );

		}

		return resolved;

	}

	if ( preset && typeof preset === 'object' ) {

		return { ...GI_PRESETS.STUDIO, ...preset };

	}

	throw new Error( 'CinematicGI: Invalid preset option. Expected a preset name string or configuration object.' );

}

/**
 * WebGPU TSL hybrid global illumination orchestrator combining MRT scene capture,
 * Ground Truth Ambient Occlusion (`GTAONode`), Screen-Space Global Illumination (`SSGINode`),
 * stochastic Screen-Space Reflections (`SSRNode`), SVGF spatiotemporal denoising (`DenoiseNode`),
 * and optional Voxel Cone Tracing (`VXGINode`).
 *
 * Designed for both interactive WebGPU look-dev and deterministic offline multi-sample
 * accumulation (`OfflineAccumulatorWebGPU`) via camera-cut history flushes and sub-sample
 * seed rotation.
 *
 * @three_import import { CinematicGI, GI_PRESETS } from 'three/addons/lighting/CinematicGI.js';
 */
class CinematicGI {

	/**
	 * Constructs a new hybrid GI orchestrator.
	 *
	 * @param {Scene} scene - The scene to render.
	 * @param {Camera} camera - The active camera.
	 * @param {Object} [options] - Configuration options overriding preset defaults.
	 * @param {(string|Object)} [options.preset='studio'] - Base preset (`'preview'`, `'studio'`, `'ultra'`, or custom object).
	 * @param {boolean} [options.enableGTAO] - Enable Ground Truth Ambient Occlusion (`GTAONode`).
	 * @param {boolean} [options.enableSSGI] - Enable Screen-Space Global Illumination (`SSGINode`).
	 * @param {boolean} [options.enableSSR] - Enable Screen-Space Reflections (`SSRNode`).
	 * @param {boolean} [options.enableDenoise] - Enable SVGF edge-aware denoising (`DenoiseNode`).
	 * @param {boolean} [options.enableVXGI] - Enable Voxel Cone Tracing (`VXGINode`).
	 * @param {number} [options.giIntensity=1.0] - Global multiplier for indirect diffuse GI bounce.
	 * @param {number} [options.ssrIntensity=1.0] - Global multiplier for screen-space reflections.
	 * @param {number} [options.aoIntensity=1.0] - Exponent/strength multiplier for ambient occlusion.
	 * @param {number} [options.gtaoResolutionScale] - Resolution scale for GTAO pass.
	 * @param {number} [options.gtaoSamples] - Sample count for GTAO pass.
	 * @param {number} [options.gtaoRadius] - Sampling radius for GTAO pass.
	 * @param {number} [options.ssgiResolutionScale] - Resolution scale for SSGI pass.
	 * @param {number} [options.ssgiSliceCount] - Per-pixel hemisphere slice count for SSGI.
	 * @param {number} [options.ssgiStepCount] - Ray-march step count per slice for SSGI.
	 * @param {number} [options.ssgiRadius] - Effective radius for SSGI.
	 * @param {boolean} [options.ssgiUseTemporalFiltering] - Whether SSGI rotates temporal directions.
	 * @param {number} [options.ssrResolutionScale] - Resolution scale for SSR pass.
	 * @param {boolean} [options.ssrStochastic] - Whether SSR uses stochastic GGX ray sampling.
	 * @param {boolean} [options.ssrBinaryRefine] - Whether SSR runs binary-search hit refinement.
	 * @param {number} [options.ssrQuality] - Ray-march quality in `[0, 1]` for SSR.
	 * @param {number} [options.ssrMaxDistance] - Maximum reflection distance for SSR.
	 * @param {number} [options.ssrMaxRoughness] - Roughness cutoff above which SSR smoothly fades to zero (matte surfaces rely on diffuse GI).
	 * @param {number} [options.ssrMaxLuminance] - Specular firefly luminance clamp for SSR hits.
	 * @param {('fast'|'quality')} [options.denoiseQuality] - SVGF filter quality preset.
	 * @param {boolean} [options.denoiseTemporal] - Whether `DenoiseNode` uses temporal accumulation.
	 * @param {number} [options.vxgiResolution] - Voxel grid resolution along the longest axis (e.g. `128`).
	 * @param {number} [options.vxgiConeCount] - Number of diffuse cones per pixel for VXGI.
	 * @param {number} [options.vxgiConeAngle] - Diffuse cone aperture in degrees for VXGI.
	 * @param {Object} [options.passOptions] - Optional render target options forwarded to `pass()`.
	 */
	constructor( scene, camera, options = {} ) {

		const preset = _resolvePreset( options.preset !== undefined ? options.preset : 'studio' );

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isCinematicGI = true;

		/**
		 * Target Three.js scene.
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
		 * Resolved preset name.
		 *
		 * @type {string}
		 */
		this.presetName = preset.name || 'custom';

		/**
		 * Resolved preset baseline parameters.
		 *
		 * @type {Object}
		 */
		this.preset = preset;

		/**
		 * Feature toggles.
		 */
		this.enableGTAO = options.enableGTAO !== undefined ? options.enableGTAO : preset.enableGTAO;
		this.enableSSGI = options.enableSSGI !== undefined ? options.enableSSGI : preset.enableSSGI;
		this.enableSSR = options.enableSSR !== undefined ? options.enableSSR : preset.enableSSR;
		this.enableDenoise = options.enableDenoise !== undefined ? options.enableDenoise : preset.enableDenoise;
		this.enableVXGI = options.enableVXGI !== undefined ? options.enableVXGI : preset.enableVXGI;

		/**
		 * Per-pass quality parameters.
		 */
		this.gtaoResolutionScale = options.gtaoResolutionScale !== undefined ? options.gtaoResolutionScale : preset.gtaoResolutionScale;
		this.gtaoSamples = options.gtaoSamples !== undefined ? options.gtaoSamples : preset.gtaoSamples;
		this.gtaoRadius = options.gtaoRadius !== undefined ? options.gtaoRadius : preset.gtaoRadius;

		this.ssgiResolutionScale = options.ssgiResolutionScale !== undefined ? options.ssgiResolutionScale : preset.ssgiResolutionScale;
		this.ssgiSliceCount = options.ssgiSliceCount !== undefined ? options.ssgiSliceCount : preset.ssgiSliceCount;
		this.ssgiStepCount = options.ssgiStepCount !== undefined ? options.ssgiStepCount : preset.ssgiStepCount;
		this.ssgiRadius = options.ssgiRadius !== undefined ? options.ssgiRadius : preset.ssgiRadius;
		this.ssgiUseTemporalFiltering = options.ssgiUseTemporalFiltering !== undefined ? options.ssgiUseTemporalFiltering : preset.ssgiUseTemporalFiltering;

		this.ssrResolutionScale = options.ssrResolutionScale !== undefined ? options.ssrResolutionScale : preset.ssrResolutionScale;
		this.ssrStochastic = options.ssrStochastic !== undefined ? options.ssrStochastic : preset.ssrStochastic;
		this._explicitStochasticSSR = options.ssrStochastic === true;
		this.ssrBinaryRefine = options.ssrBinaryRefine !== undefined ? options.ssrBinaryRefine : preset.ssrBinaryRefine;
		this.ssrQuality = options.ssrQuality !== undefined ? options.ssrQuality : preset.ssrQuality;
		this.ssrMaxDistance = options.ssrMaxDistance !== undefined ? options.ssrMaxDistance : preset.ssrMaxDistance;
		this._ssrMaxRoughness = options.ssrMaxRoughness !== undefined ? options.ssrMaxRoughness : ( preset.ssrMaxRoughness !== undefined ? preset.ssrMaxRoughness : 0.65 );
		this._ssrMaxLuminance = options.ssrMaxLuminance !== undefined ? options.ssrMaxLuminance : ( preset.ssrMaxLuminance !== undefined ? preset.ssrMaxLuminance : 8.0 );
		this.ssrMirrorBias = options.ssrMirrorBias !== undefined ? options.ssrMirrorBias : ( preset.ssrMirrorBias !== undefined ? preset.ssrMirrorBias : 0.0 );

		this.denoiseQuality = options.denoiseQuality !== undefined ? options.denoiseQuality : preset.denoiseQuality;
		this.denoiseTemporal = options.denoiseTemporal !== undefined ? options.denoiseTemporal : preset.denoiseTemporal;

		this.vxgiResolution = options.vxgiResolution !== undefined ? options.vxgiResolution : preset.vxgiResolution;
		this.vxgiConeCount = options.vxgiConeCount !== undefined ? options.vxgiConeCount : preset.vxgiConeCount;
		this.vxgiConeAngle = options.vxgiConeAngle !== undefined ? options.vxgiConeAngle : preset.vxgiConeAngle;

		this._passOptions = options.passOptions !== undefined ? options.passOptions : null;

		/**
		 * Live intensity uniforms & backing scalars.
		 */
		this._giIntensity = options.giIntensity !== undefined ? options.giIntensity : 1.0;
		this._ssrIntensity = options.ssrIntensity !== undefined ? options.ssrIntensity : 1.0;
		this._aoIntensity = options.aoIntensity !== undefined ? options.aoIntensity : 1.0;
		this._aoDirectProtection = options.aoDirectProtection !== undefined ? options.aoDirectProtection : 0.78;
		this._specularOcclusion = options.specularOcclusion !== undefined ? options.specularOcclusion : 0.85;
		this._giBounceClamp = options.giBounceClamp !== undefined ? options.giBounceClamp : 2.6;
		this.multiBounceAO = options.multiBounceAO !== false;

		this._giIntensityUniform = uniform( this._giIntensity );
		this._ssrIntensityUniform = uniform( this._ssrIntensity );
		this._aoIntensityUniform = uniform( this._aoIntensity );
		this._aoDirectProtectionUniform = uniform( this._aoDirectProtection );
		this._specularOcclusionUniform = uniform( this._specularOcclusion );
		this._giBounceClampUniform = uniform( this._giBounceClamp );
		this._ssrMaxRoughnessUniform = uniform( this._ssrMaxRoughness );
		this._ssrMaxLuminanceUniform = uniform( this._ssrMaxLuminance );
		this._subSampleSeedUniform = uniform( 0 );

		/**
		 * Built TSL graph handles (populated by `buildOutputNode()`).
		 */
		this.scenePass = null;
		this.aoNode = null;
		this.giNode = null;
		this.ssrNode = null;
		this.denoiseNode = null;
		this.ssrDenoiseNode = null;
		this.vxgiNode = null;
		this.outputNode = null;

		/**
		 * Offline sub-sample & camera-cut telemetry.
		 */
		this._lastSampleIndex = - 1;
		this._lastSeed = 0;
		this._cutCount = 0;

	}

	/**
	 * Indirect diffuse GI multiplier.
	 *
	 * @type {number}
	 */
	get giIntensity() {

		return this._giIntensity;

	}

	set giIntensity( value ) {

		this._giIntensity = value;
		this._giIntensityUniform.value = value;

		if ( this.vxgiNode !== null ) {

			this.vxgiNode.giIntensity.value = value;

		}

	}

	/**
	 * Screen-space reflections multiplier.
	 *
	 * @type {number}
	 */
	get ssrIntensity() {

		return this._ssrIntensity;

	}

	set ssrIntensity( value ) {

		this._ssrIntensity = value;
		this._ssrIntensityUniform.value = value;

		if ( this.ssrNode !== null ) {

			this.ssrNode.intensity.value = value;

		}

	}

	/**
	 * Roughness cutoff above which SSR smoothly fades out so matte surfaces rely on diffuse GI.
	 *
	 * @type {number}
	 */
	get ssrMaxRoughness() {

		return this._ssrMaxRoughness;

	}

	set ssrMaxRoughness( value ) {

		this._ssrMaxRoughness = value;
		this._ssrMaxRoughnessUniform.value = value;

	}

	/**
	 * Maximum reflection luminance clamp used to suppress stochastic SSR fireflies.
	 *
	 * @type {number}
	 */
	get ssrMaxLuminance() {

		return this._ssrMaxLuminance;

	}

	set ssrMaxLuminance( value ) {

		this._ssrMaxLuminance = value;
		this._ssrMaxLuminanceUniform.value = value;

		if ( this.ssrNode !== null ) {

			this.ssrNode.maxLuminance.value = value;

		}

	}

	/**
	 * Ambient occlusion strength exponent.
	 *
	 * @type {number}
	 */
	get aoIntensity() {

		return this._aoIntensity;

	}

	set aoIntensity( value ) {

		this._aoIntensity = value;
		this._aoIntensityUniform.value = value;

		if ( this.aoNode !== null ) {

			this.aoNode.scale.value = value;

		}

		if ( this.giNode !== null ) {

			this.giNode.aoIntensity.value = value;

		}

		if ( this.vxgiNode !== null ) {

			this.vxgiNode.aoIntensity.value = value;

		}

	}

	/**
	 * Live TSL uniform node tracking the current offline sub-sample rotation seed.
	 * Can be wired into `createPCSSFilter( { seedNode: gi.subSampleSeedNode } )` for
	 * synchronized multi-sample noise rotation across GI, SSR, and soft shadows.
	 *
	 * @type {UniformNode<float>}
	 * @readonly
	 */
	get subSampleSeedNode() {

		return this._subSampleSeedUniform;

	}

	/**
	 * Builds and composes the WebGPU MRT scene pass, GTAO, SSGI, VXGI, SSR, and SVGF
	 * denoiser TSL node graph into a linear-HDR output node.
	 *
	 * Calling `buildOutputNode()` again cleanly disposes any previously constructed passes.
	 *
	 * @return {{
	 *   outputNode: Node<vec4>,
	 *   scenePass: PassNode,
	 *   aoNode: ?GTAONode,
	 *   giNode: ?SSGINode,
	 *   ssrNode: ?SSRNode,
	 *   denoiseNode: ?DenoiseNode,
	 *   ssrDenoiseNode: ?DenoiseNode,
	 *   vxgiNode: ?VXGINode
	 * }} The composed output node and all active pass handles.
	 */
	buildOutputNode() {

		if ( this.scenePass !== null ) {

			this.dispose();

		}

		// 1. Unified MRT scene pass (stays within WebGPU's 32-byte/sample attachment limit)

		const scenePass = this._passOptions !== null
			? pass( this.scene, this.camera, this._passOptions )
			: pass( this.scene, this.camera );

		const sceneMRT = mrt( {
			output: output,
			diffuseColor: diffuseColor,
			normal: packNormalToRGB( normalView ),
			metalness: metalness,
			roughness: roughness,
			velocity: velocity
		} );

		// vec3 outputs carry alpha 1 and still overwrite; a transparent volume writes alpha 0 here to keep the surface behind it
		const gBufferBlend = new BlendMode( NormalBlending );
		sceneMRT.setBlendMode( 'diffuseColor', gBufferBlend ).setBlendMode( 'normal', gBufferBlend );
		scenePass.setMRT( sceneMRT );

		// Compact MRT texture formats:
		// output (rgba16f: 8B) + diffuseColor (rgba16f: 8B) + normal (rgba8: 4B)
		// + metalness (r8: 1B) + roughness (r8: 1B) + velocity (rg16f: 4B) = 26B <= 32B.

		const normalTexture = scenePass.getTexture( 'normal' );
		normalTexture.type = UnsignedByteType;

		const metalnessTexture = scenePass.getTexture( 'metalness' );
		metalnessTexture.format = RedFormat;
		metalnessTexture.type = UnsignedByteType;

		const roughnessTexture = scenePass.getTexture( 'roughness' );
		roughnessTexture.format = RedFormat;
		roughnessTexture.type = UnsignedByteType;

		const velocityTexture = scenePass.getTexture( 'velocity' );
		velocityTexture.format = RGFormat;
		velocityTexture.type = HalfFloatType;

		const beautyNode = scenePass.getTextureNode( 'output' );
		const albedoNode = scenePass.getTextureNode( 'diffuseColor' );
		const depthNode = scenePass.getTextureNode( 'depth' );
		const packedNormalNode = scenePass.getTextureNode( 'normal' );
		const metalnessNode = scenePass.getTextureNode( 'metalness' );
		const roughnessNode = scenePass.getTextureNode( 'roughness' );
		const velocityNode = scenePass.getTextureNode( 'velocity' );

		const normalNode = sample( ( uvNode ) => {

			return unpackRGBToNormal( packedNormalNode.sample( uvNode ) );

		} );

		// 2. Ground Truth Ambient Occlusion (GTAO)

		let aoNode = null;

		if ( this.enableGTAO === true ) {

			aoNode = ao( depthNode, normalNode, this.camera );
			aoNode.resolutionScale = this.gtaoResolutionScale;
			aoNode.samples.value = this.gtaoSamples;
			aoNode.radius.value = this.gtaoRadius;
			aoNode.scale.value = this._aoIntensity;
			aoNode.useTemporalFiltering = this.denoiseTemporal;

		}

		// 3. Screen-Space Global Illumination (SSGI)

		let giNode = null;

		if ( this.enableSSGI === true ) {

			giNode = ssgi( beautyNode, depthNode, normalNode, this.camera );
			giNode.resolutionScale = this.ssgiResolutionScale;
			giNode.sliceCount.value = this.ssgiSliceCount;
			giNode.stepCount.value = this.ssgiStepCount;
			giNode.radius.value = this.ssgiRadius;
			giNode.aoIntensity.value = this._aoIntensity;
			// Disable internal per-render temporal counter when temporal SVGF is off (keeps offline still shots rock-steady!)
			giNode.useTemporalFiltering = this.ssgiUseTemporalFiltering && this.denoiseTemporal;

		}

		// 4. Optional Voxel Cone Tracing (VXGI) for off-screen / multi-bounce diffuse GI

		let vxgiNode = null;

		if ( this.enableVXGI === true ) {

			vxgiNode = vxgi( depthNode, normalNode, this.scene, this.camera, this.vxgiResolution );
			vxgiNode.coneCount.value = this.vxgiConeCount;
			vxgiNode.coneAngle.value = this.vxgiConeAngle;
			vxgiNode.giIntensity.value = this._giIntensity;
			vxgiNode.aoIntensity.value = this._aoIntensity;
			vxgiNode.useTemporalFiltering = this.denoiseTemporal;

		}

		// 5. Screen-Space Reflections (SSR)

		let ssrNode = null;

		if ( this.enableSSR === true ) {

			// Stochastic 1-ray GGX SSR expects temporal accumulation; when temporal denoising is disabled
			// (offline random-seek renders), automatically use noise-free mip-blurred deterministic SSR
			// unless the caller explicitly passed `ssrStochastic: true`.
			const useStochasticSSR = this.ssrStochastic && ( this.denoiseTemporal || this._explicitStochasticSSR );

			ssrNode = ssr( beautyNode, depthNode, normalNode, {
				camera: this.camera,
				stochastic: useStochasticSSR,
				metalnessNode: metalnessNode.r,
				roughnessNode: roughnessNode.r,
				reflectNonMetals: true,
				binaryRefine: this.ssrBinaryRefine
			} );

			ssrNode.resolutionScale = this.ssrResolutionScale;
			ssrNode.quality.value = this.ssrQuality;
			ssrNode.maxDistance.value = this.ssrMaxDistance;
			ssrNode.intensity.value = this._ssrIntensity;
			ssrNode.maxLuminance.value = this._ssrMaxLuminance;
			if ( ssrNode.mirrorBias !== undefined ) ssrNode.mirrorBias.value = this.ssrMirrorBias;

		}

		// 6. Combine raw diffuse GI & AO signals prior to optional SVGF denoising

		let rawDiffuseGI = null;
		let rawDiffuseAO = null;

		if ( giNode !== null ) {

			rawDiffuseGI = giNode.getGINode().rgb;
			rawDiffuseAO = giNode.getAONode().r;

		}

		if ( vxgiNode !== null ) {

			const vxgiColor = vxgiNode.getGINode().rgb;
			const vxgiAO = vxgiNode.getAONode().r;

			rawDiffuseGI = rawDiffuseGI !== null ? rawDiffuseGI.add( vxgiColor ) : vxgiColor;
			rawDiffuseAO = rawDiffuseAO !== null ? min( rawDiffuseAO, vxgiAO ) : vxgiAO;

		}

		if ( aoNode !== null ) {

			const gtaoVal = aoNode.getTextureNode().r;
			rawDiffuseAO = rawDiffuseAO !== null ? min( rawDiffuseAO, gtaoVal ) : gtaoVal;

		}

		// 7. Pre-Denoise Indirect Firefly Clamping + SVGF Denoising (DenoiseNode)
		// Soft-clamping raw stochastic GI/SSR radiance BEFORE SVGF edge-stopping prevents single-ray
		// HDR fireflies from surviving bilateral weights as persistent bright sparkles on glossy/dark surfaces.

		let denoiseNode = null;
		let ssrDenoiseNode = null;

		let clampedRawGI = null;

		if ( rawDiffuseGI !== null ) {

			const giPos = max( rawDiffuseGI, vec3( 0.0 ) );
			const giLuma = max( luminance( giPos ), 0.0001 );
			const giFireflyScale = min( float( 1.0 ), this._giBounceClampUniform.div( giLuma ) );
			clampedRawGI = giPos.mul( giFireflyScale );

		}

		let clampedRawSSR = null;

		if ( ssrNode !== null ) {

			const rawSSRTex = ssrNode.getTextureNode();
			const ssrPos = max( rawSSRTex.rgb, vec3( 0.0 ) );
			const ssrInLuma = max( luminance( ssrPos ), 0.0001 );
			const ssrFireflyScale = min( float( 1.0 ), this._ssrMaxLuminanceUniform.div( ssrInLuma ) );
			clampedRawSSR = vec4( ssrPos.mul( ssrFireflyScale ), rawSSRTex.a );

		}

		let finalGI = clampedRawGI;
		let finalAO = rawDiffuseAO;
		let finalSSR = clampedRawSSR;

		const denoiseFactory = this.denoiseTemporal === true ? temporalDenoise : denoise;

		if ( this.enableDenoise === true ) {

			const baseDenoiseOptions = {
				depth: depthNode,
				normal: normalNode,
				camera: this.camera,
				quality: this.denoiseQuality
			};

			if ( this.denoiseTemporal === true ) {

				baseDenoiseOptions.velocity = velocityNode;

			}

			if ( clampedRawGI !== null ) {

				const packedGIAO = vec4( clampedRawGI, rawDiffuseAO !== null ? rawDiffuseAO : float( 1 ) );

				denoiseNode = denoiseFactory( packedGIAO, {
					...baseDenoiseOptions,
					alpha: rawDiffuseAO !== null
				} );

				const denoisedTex = denoiseNode.getTextureNode();
				finalGI = denoisedTex.rgb;

				if ( rawDiffuseAO !== null ) {

					finalAO = denoisedTex.a;

				}

			} else if ( rawDiffuseAO !== null ) {

				const packedAO = vec4( rawDiffuseAO, rawDiffuseAO, rawDiffuseAO, float( 1 ) );

				denoiseNode = denoiseFactory( packedAO, baseDenoiseOptions );
				finalAO = denoiseNode.getTextureNode().r;

			}

			if ( ssrNode !== null && clampedRawSSR !== null ) {

				// SSRNode outputs premultiplied reflected radiance (0 on misses).
				// Filter firefly-clamped premultiplied RGB (`coverage: false`) to avoid both
				// single-ray sparkles and divide-by-zero NaN halos around miss boundaries.
				const ssrDenoiseOptions = {
					...baseDenoiseOptions,
					roughness: roughnessNode,
					coverage: false
				};

				const hitDistanceNode = ssrNode.getHitDistanceNode();

				if ( hitDistanceNode !== null ) {

					ssrDenoiseOptions.hitDistance = hitDistanceNode;

				}

				ssrDenoiseNode = denoiseFactory( clampedRawSSR, ssrDenoiseOptions );
				finalSSR = ssrDenoiseNode.getTextureNode();

				if ( denoiseNode === null ) {

					denoiseNode = ssrDenoiseNode;

				}

			}

		}

		// 8. Modern UE5 / Frostbite linear-HDR composition:
		//    - Jimenez et al. (2016) Multi-Bounce Colored AO (no muddy grey-black 2010s SSAO halos)
		//    - Direct-light & emissive AO protection (AO occludes indirect/ambient, never direct sunlight/fire)
		//    - Lagarde (2014) Frostbite Specular Occlusion (blocks unoccluded HDRI glow inside crevices)
		//    - Vivid indirect diffuse GI bounce + Fresnel & SpecAO-gated glossy SSR
		//    Background pixels (depth == 1) bypass GI/AO/SSR so skies/backdrops stay un-occluded.

		let composedRGB = beautyNode.rgb;

		const needViewGeom = finalAO !== null || finalSSR !== null;
		let ndotv = null;
		let metal = null;
		let rough = null;

		if ( needViewGeom ) {

			const projInv = uniform( this.camera.projectionMatrixInverse );
			const viewPos = getViewPosition( screenUV, depthNode.r, projInv );
			const viewDir = normalize( viewPos.negate() );
			const viewNormal = normalize( unpackRGBToNormal( packedNormalNode.rgb ) );
			ndotv = max( dot( viewNormal, viewDir ), 0.001 );
			metal = metalnessNode.r.clamp();
			rough = roughnessNode.r.clamp();

		}

		let specAO = float( 1.0 );

		if ( finalAO !== null ) {

			// Guard lower bound before pow() so deep crevices (AO == 0) never trigger WGSL pow(0, y) NaN on Intel/D3D12.
			const safeAO = max( finalAO.clamp(), float( 0.001 ) );
			const shapedAO = pow( safeAO, max( this._aoIntensityUniform, float( 0.001 ) ) ).clamp();

			// Jimenez (2016) Multi-Bounce Colored AO preserves natural warm bounce saturation in crevices
			let diffuseAO = vec3( shapedAO );

			if ( this.multiBounceAO === true ) {

				const alb = albedoNode.rgb.clamp();
				const a = alb.mul( 2.0404 ).sub( 0.3324 );
				const b = alb.mul( - 4.7951 ).add( 0.6417 );
				const c = alb.mul( 2.7552 ).add( 0.6903 );
				diffuseAO = shapedAO.mul( shapedAO.mul( shapedAO.mul( a ).add( b ) ).add( c ) ).clamp();

			}

			// Lagarde (2014) Frostbite Specular Occlusion: clamp((N.V + ao)^exp(-16*rough - 1) - 1 + ao, 0, 1)
			const specExp = exp( rough.mul( - 16.0 ).sub( 1.0 ) );
			const specAOBase = max( ndotv.add( shapedAO ), float( 0.001 ) );
			specAO = pow( specAOBase, specExp ).sub( 1.0 ).add( shapedAO ).clamp();

			// Protect directly lit & self-emissive surfaces from artificial SSAO darkening halos
			const beautyLuma = max( luminance( max( beautyNode.rgb, vec3( 0.0 ) ) ), float( 0.0 ) );
			const albedoLuma = max( luminance( albedoNode.rgb.clamp() ), float( 0.14 ) );
			const directRatio = beautyLuma.div( albedoLuma );
			const directMask = smoothstep( float( 0.32 ), float( 1.35 ), directRatio ).mul( this._aoDirectProtectionUniform );
			const emissiveMask = smoothstep( float( 1.25 ), float( 2.8 ), beautyLuma );
			const unoccludeWeight = max( directMask, emissiveMask ).clamp();

			// Blend specular occlusion on shadowed glossy/metallic surfaces to stop fake HDRI crevice glow
			const glossyWeight = max( metal, rough.oneMinus().mul( 0.45 ) ).mul( this._specularOcclusionUniform ).clamp();
			const combinedIndirectAO = mix( diffuseAO, vec3( min( shapedAO, specAO ) ), glossyWeight );
			const effectiveAO = mix( combinedIndirectAO, vec3( 1.0 ), unoccludeWeight );

			composedRGB = composedRGB.mul( effectiveAO );

		}

		if ( finalGI !== null ) {

			const diffuseWeight = albedoNode.rgb.mul( metalnessNode.r.oneMinus() );
			const safeGI = max( finalGI, vec3( 0.0 ) );
			composedRGB = composedRGB.add( safeGI.mul( diffuseWeight ).mul( this._giIntensityUniform ) );

		}

		if ( finalSSR !== null ) {

			// SSRNode emits raw reflected radiance premultiplied by coverage (no material BRDF).
			// Apply Lagarde roughness-aware Schlick Fresnel + Specular Occlusion + smooth roughness cutoff
			// so glossy floors and metals reflect cleanly while rough matte walls remain firefly-free.

			const f0 = mix( vec3( 0.04 ), albedoNode.rgb, metal );
			const om = ndotv.oneMinus().clamp();
			const om2 = om.mul( om );
			const fresnelTerm = om2.mul( om2 ).mul( om );
			const fresnelMax = max( vec3( rough.oneMinus() ), f0 );
			const fresnel = f0.add( fresnelMax.sub( f0 ).mul( fresnelTerm ) );

			const maxRough = this._ssrMaxRoughnessUniform;
			const roughFade = smoothstep( maxRough, maxRough.mul( 0.45 ), rough );

			const ssrRad = max( vec3( finalSSR.rgb ), vec3( 0.0 ) );
			const ssrLuma = max( luminance( ssrRad ), 0.0001 );
			const ssrScale = min( float( 1.0 ), this._ssrMaxLuminanceUniform.div( ssrLuma ) );
			const ssrSpecular = ssrRad.mul( ssrScale ).mul( fresnel ).mul( roughFade ).mul( specAO );

			composedRGB = composedRGB.add( ssrSpecular );

		}

		const finalRGB = isBackgroundDepth( depthNode.r ).select( beautyNode.rgb, composedRGB );
		const outputNode = vec4( finalRGB, beautyNode.a );

		this.scenePass = scenePass;
		this.aoNode = aoNode;
		this.giNode = giNode;
		this.ssrNode = ssrNode;
		this.denoiseNode = denoiseNode;
		this.ssrDenoiseNode = ssrDenoiseNode;
		this.vxgiNode = vxgiNode;
		this.outputNode = outputNode;

		return {
			outputNode,
			scenePass,
			aoNode,
			giNode,
			ssrNode,
			denoiseNode,
			ssrDenoiseNode,
			vxgiNode
		};

	}

	/**
	 * Flushes temporal history buffers on active GI, SSR, AO, VXGI, and SVGF denoiser
	 * nodes so sudden camera cuts or shot transitions never ghost across frames.
	 *
	 * @return {CinematicGI} A reference to this orchestrator.
	 */
	notifyCameraCut() {

		this._cutCount ++;

		if ( this.denoiseNode !== null && typeof this.denoiseNode.reset === 'function' ) {

			this.denoiseNode.reset();

		}

		if ( this.ssrDenoiseNode !== null && this.ssrDenoiseNode !== this.denoiseNode && typeof this.ssrDenoiseNode.reset === 'function' ) {

			this.ssrDenoiseNode.reset();

		}

		if ( this.giNode !== null ) {

			if ( this.giNode._temporalDirection !== undefined ) this.giNode._temporalDirection.value = 0;
			if ( this.giNode._temporalOffset !== undefined ) this.giNode._temporalOffset.value = 0;

		}

		if ( this.aoNode !== null ) {

			if ( this.aoNode._temporalDirection !== undefined ) this.aoNode._temporalDirection.value = 0;
			if ( this.aoNode._temporalOffset !== undefined ) this.aoNode._temporalOffset.value = 0;

		}

		if ( this.ssrNode !== null && this.ssrNode._noiseIndex !== undefined ) {

			this.ssrNode._noiseIndex.value = 0;

		}

		if ( this.vxgiNode !== null && this.vxgiNode._frame !== undefined ) {

			this.vxgiNode._frame.value = 0;

		}

		return this;

	}

	/**
	 * Rotates deterministic low-discrepancy noise and temporal frame counters across all
	 * active passes for offline multi-sample convergence in `OfflineAccumulatorWebGPU`.
	 *
	 * @param {number} sampleIndex - Zero-based sub-sample index within the frame accumulation schedule.
	 * @param {number} [seed=0] - Frame or shot seed for decorrelating noise across frames.
	 * @return {CinematicGI} A reference to this orchestrator.
	 */
	applySubSampleSeed( sampleIndex, seed = 0 ) {

		const sIdx = sampleIndex | 0;
		const sVal = seed | 0;

		this._lastSampleIndex = sIdx;
		this._lastSeed = sVal;

		// Deterministic 32-bit hash combining sample index and frame seed
		const combined = ( sIdx + Math.imul( sVal, 2654435761 ) ) >>> 0;
		const direction = ( combined * GOLDEN_RATIO_CONJUGATE ) % 1;
		const offset = ( combined * PLASTIC_CONSTANT_INV ) % 1;

		this._subSampleSeedUniform.value = ( combined % 65536 ) + direction;

		if ( this.giNode !== null ) {

			if ( this.giNode._temporalDirection !== undefined ) this.giNode._temporalDirection.value = direction;
			if ( this.giNode._temporalOffset !== undefined ) this.giNode._temporalOffset.value = offset;

		}

		if ( this.aoNode !== null ) {

			if ( this.aoNode._temporalDirection !== undefined ) this.aoNode._temporalDirection.value = direction;
			if ( this.aoNode._temporalOffset !== undefined ) this.aoNode._temporalOffset.value = offset;

		}

		if ( this.ssrNode !== null && this.ssrNode._noiseIndex !== undefined ) {

			this.ssrNode._noiseIndex.value = combined % 0x7fffffff;

		}

		if ( this.vxgiNode !== null && this.vxgiNode._frame !== undefined ) {

			this.vxgiNode._frame.value = combined % VXGI_TEMPORAL_CYCLE;

		}

		return this;

	}

	/**
	 * Disposes all internal render targets, passes, and shader materials cleanly.
	 */
	dispose() {

		if ( this.denoiseNode !== null ) {

			this.denoiseNode.dispose();

		}

		if ( this.ssrDenoiseNode !== null && this.ssrDenoiseNode !== this.denoiseNode ) {

			this.ssrDenoiseNode.dispose();

		}

		if ( this.ssrNode !== null ) {

			this.ssrNode.dispose();

		}

		if ( this.vxgiNode !== null ) {

			this.vxgiNode.dispose();

		}

		if ( this.giNode !== null ) {

			this.giNode.dispose();

		}

		if ( this.aoNode !== null ) {

			this.aoNode.dispose();

		}

		if ( this.scenePass !== null ) {

			this.scenePass.dispose();

		}

		this.scenePass = null;
		this.aoNode = null;
		this.giNode = null;
		this.ssrNode = null;
		this.denoiseNode = null;
		this.ssrDenoiseNode = null;
		this.vxgiNode = null;
		this.outputNode = null;

	}

}

export { CinematicGI };
export default CinematicGI;
