import {
	Fn,
	If,
	Loop,
	clamp,
	float,
	int,
	interleavedGradientNoise,
	ivec2,
	max,
	reference,
	renderGroup,
	texture,
	textureLoad,
	uniform,
	vec2,
	vogelDiskSample
} from 'three/tsl';
import { noiseCoordinate } from '../utils/SampleNoise.js';

const TWO_PI = 6.283185307179586;
const GOLDEN_RATIO_CONJUGATE = 0.6180339887498949;

// Share per-shadow uniforms across materials using the same light shadow, matching ShadowFilterNode.js
const _pcssShadowUniforms = /*@__PURE__*/ new WeakMap();

/**
 * Retrieves or creates cached render-group uniforms for a `LightShadow`.
 *
 * @private
 * @param {LightShadow} shadow - Target light shadow.
 * @return {{ mapSize: ReferenceNode<vec2>, radius: ReferenceNode<float> }} Shared shadow uniforms.
 */
function _getShadowUniforms( shadow ) {

	let uniforms = _pcssShadowUniforms.get( shadow );

	if ( uniforms === undefined ) {

		uniforms = {
			mapSize: reference( 'mapSize', 'vec2', shadow ).setGroup( renderGroup ),
			radius: reference( 'radius', 'float', shadow ).setGroup( renderGroup )
		};

		_pcssShadowUniforms.set( shadow, uniforms );

	}

	return uniforms;

}

/**
 * Creates a drop-in WebGPU TSL NVIDIA PCSS (Percentage-Closer Soft Shadows) filter function
 * matching `ShadowFilterNode.js`'s exact `Fn( ( inputs, builder ) => ... )` signature.
 *
 * Algorithm:
 * 1. **Blocker search** — Traces `blockerSamples` Vogel-disk taps using `textureLoad` on the
 *    shadow depth texture (avoiding WGSL comparison-sampler conflicts) to estimate the average
 *    occluder depth `avgBlockerDepth`.
 * 2. **Physical penumbra estimation** — Computes contact-hardening filter width via
 *    `penumbra = lightSize * ( receiverDepth - avgBlockerDepth ) / avgBlockerDepth`
 *    (with reversed-depth buffer support).
 * 3. **Contact-hardening PCF filter** — Evaluates `pcfSamples` hardware-filtered Vogel-disk
 *    comparison taps in uniform control flow, rotated per-pixel with Interleaved Gradient Noise
 *    (IGN) plus optional offline `seedNode` offset for artifact-free multi-sample convergence.
 *
 * Can be attached directly to any shadow-casting light via `light.shadow.filterNode = createPCSSFilter( ... )`
 * or globally via a pass `context( { shadowFilter: createPCSSFilter( ... ) } )`.
 *
 * @param {Object} [options] - PCSS configuration options.
 * @param {(number|Node<float>)} [options.lightSize=0.04] - Relative emitter size in shadow-UV space (scaled by `shadow.radius`).
 * @param {number} [options.blockerSamples=12] - Number of Vogel-disk samples for blocker depth search.
 * @param {number} [options.pcfSamples=16] - Number of Vogel-disk hardware-PCF samples for penumbra filtering.
 * @param {?Node<float>} [options.seedNode=null] - Optional TSL float node/uniform rotating IGN per offline sub-sample.
 * @param {number} [options.minFilterRadius=0.0005] - Minimum UV filter radius for crisp contact hardening.
 * @param {number} [options.maxFilterRadius=0.08] - Maximum UV filter radius cap to prevent undersampling.
 * @param {number} [options.blockerBias=0.0015] - Minimum depth separation required for a blocker sample so sloped receivers do not self-block and collapse penumbra.
 * @return {Function} Drop-in TSL shadow filter `Fn`.
 */
export function createPCSSFilter( options = {} ) {

	const blockerSamples = Math.max( 1, Math.floor( options.blockerSamples !== undefined ? options.blockerSamples : 12 ) );
	const pcfSamples = Math.max( 1, Math.floor( options.pcfSamples !== undefined ? options.pcfSamples : 16 ) );
	const minFilterRadius = options.minFilterRadius !== undefined ? options.minFilterRadius : 0.0005;
	const maxFilterRadius = options.maxFilterRadius !== undefined ? options.maxFilterRadius : 0.08;
	const blockerBias = options.blockerBias !== undefined ? options.blockerBias : 0.0015;

	const rawLightSize = options.lightSize !== undefined ? options.lightSize : 0.04;
	const lightSizeNode = ( rawLightSize && rawLightSize.isNode === true ) ? rawLightSize : float( rawLightSize );
	const seedNode = ( options.seedNode && options.seedNode.isNode === true ) ? options.seedNode : null;

	return Fn( ( { depthTexture, shadowCoord, shadow, depthLayer }, builder ) => {

		const reversedDepth = builder && builder.renderer && builder.renderer.reversedDepthBuffer === true;
		const { mapSize, radius } = _getShadowUniforms( shadow );

		const receiverDepth = shadowCoord.z;
		const effectiveLightSize = max( lightSizeNode.mul( radius ), float( 1e-4 ) ).toConst();
		const searchRadius = clamp( effectiveLightSize.mul( 0.5 ), float( minFilterRadius ), float( maxFilterRadius ) ).toConst();

		// Per-pixel IGN angle, another one in each accumulated sample, rotated by an optional seed
		const noiseCoord = seedNode !== null
			? noiseCoordinate.add( vec2( seedNode.mul( 5.588238 ), seedNode.mul( 3.14159265 ) ) )
			: noiseCoordinate;

		const phi = interleavedGradientNoise( noiseCoord ).mul( TWO_PI ).toConst();

		// Raw depth texel load for blocker search (no sampler binding -> zero WGSL sampler_comparison conflict)
		const maxTexel = ivec2( mapSize ).sub( ivec2( 1 ) ).toConst();

		const loadShadowDepth = ( sampleUV ) => {

			const clampedUV = clamp( sampleUV, 0.0, 1.0 );
			const texel = ivec2( clampedUV.mul( mapSize ) ).clamp( ivec2( 0 ), maxTexel );
			let depthSample = textureLoad( depthTexture, texel );

			if ( depthTexture.isArrayTexture ) {

				depthSample = depthSample.depth( depthLayer );

			}

			return depthSample;

		};

		// Hardware PCF comparison sample (executed in uniform control flow)
		const compareShadowDepth = ( sampleUV, compareValue ) => {

			let depthSample = texture( depthTexture, sampleUV );

			if ( depthTexture.isArrayTexture ) {

				depthSample = depthSample.depth( depthLayer );

			}

			return depthSample.compare( compareValue );

		};

		// Stage 1: Vogel-disk blocker search
		const blockerSum = float( 0 ).toVar( 'pcssBlockerSum' );
		const blockerCount = float( 0 ).toVar( 'pcssBlockerCount' );

		Loop( { start: int( 0 ), end: int( blockerSamples ), type: 'int', condition: '<' }, ( { i } ) => {

			const diskOffset = vogelDiskSample( i, int( blockerSamples ), phi ).mul( searchRadius );
			const sampleDepth = loadShadowDepth( shadowCoord.xy.add( diskOffset ) ).toConst();

			const isBlocker = reversedDepth
				? sampleDepth.greaterThan( receiverDepth.add( blockerBias ) )
				: sampleDepth.lessThan( receiverDepth.sub( blockerBias ) );

			If( isBlocker, () => {

				blockerSum.addAssign( sampleDepth );
				blockerCount.addAssign( 1.0 );

			} );

		} );

		// Stage 2: Physical penumbra estimation
		// penumbra = lightSize * ( receiverDepth - avgBlockerDepth ) / avgBlockerDepth
		const hasBlocker = blockerCount.greaterThan( 0.0 ).toConst();
		const avgBlockerDepth = hasBlocker.select(
			blockerSum.div( max( blockerCount, float( 1.0 ) ) ),
			receiverDepth
		).toConst();

		let penumbra;

		if ( reversedDepth ) {

			const blockerDist = max( float( 1.0 ).sub( avgBlockerDepth ), float( 0.05 ) );
			penumbra = effectiveLightSize.mul( max( avgBlockerDepth.sub( receiverDepth ), float( 0.0 ) ) ).div( blockerDist );

		} else {

			const blockerDist = max( avgBlockerDepth, float( 0.05 ) );
			penumbra = effectiveLightSize.mul( max( receiverDepth.sub( avgBlockerDepth ), float( 0.0 ) ) ).div( blockerDist );

		}

		const filterRadius = hasBlocker.select(
			clamp( penumbra, float( minFilterRadius ), float( maxFilterRadius ) ),
			float( minFilterRadius )
		).toConst();

		// Stage 3: Contact-hardening PCF filter in uniform control flow (WGSL textureSampleCompare requirement)
		const pcfPhi = phi.add( 1.61803398875 ).toConst();
		const shadowSum = float( 0 ).toVar( 'pcssShadowSum' );

		Loop( { start: int( 0 ), end: int( pcfSamples ), type: 'int', condition: '<' }, ( { i } ) => {

			const diskOffset = vogelDiskSample( i, int( pcfSamples ), pcfPhi ).mul( filterRadius );
			shadowSum.addAssign( compareShadowDepth( shadowCoord.xy.add( diskOffset ), receiverDepth ) );

		} );

		return shadowSum.div( float( pcfSamples ) );

	} );

}

/**
 * Default pre-configured NVIDIA PCSS TSL shadow filter function
 * (`lightSize = 0.04`, `blockerSamples = 12`, `pcfSamples = 16`).
 *
 * Drop-in compatible with `light.shadow.filterNode` and `ShadowFilterNode`.
 *
 * @method
 * @param {Object} inputs - Shadow filter inputs (`{ depthTexture, shadowCoord, shadow, depthLayer }`).
 * @return {Node<float>} Contact-hardened shadow visibility in `[0, 1]`.
 */
export const PCSSShadowFilter = /*@__PURE__*/ createPCSSFilter();

/**
 * Stateful controller wrapper for WebGPU PCSS contact-hardening soft shadows with live
 * uniform controls for `lightSize` and offline sub-sample IGN rotation (`seedNode`).
 *
 * @three_import import { PCSSShadowNode, PCSSShadowFilter, createPCSSFilter } from 'three/addons/tsl/shadows/PCSSShadowNode.js';
 */
class PCSSShadowNode {

	/**
	 * Constructs a new PCSS shadow filter controller.
	 *
	 * @param {Object} [options] - PCSS options.
	 * @param {(number|Node<float>)} [options.lightSize=0.04] - Relative emitter size in shadow-UV space.
	 * @param {number} [options.blockerSamples=12] - Blocker search Vogel-disk sample count.
	 * @param {number} [options.pcfSamples=16] - Penumbra PCF Vogel-disk sample count.
	 * @param {?Node<float>} [options.seedNode=null] - Optional shared seed uniform for offline accumulation.
	 * @param {number} [options.minFilterRadius=0.0005] - Minimum UV filter radius.
	 * @param {number} [options.maxFilterRadius=0.08] - Maximum UV filter radius.
	 */
	constructor( options = {} ) {

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isPCSSShadowNode = true;

		/**
		 * Number of Vogel-disk blocker search samples.
		 *
		 * @type {number}
		 * @default 12
		 */
		this.blockerSamples = Math.max( 1, Math.floor( options.blockerSamples !== undefined ? options.blockerSamples : 12 ) );

		/**
		 * Number of Vogel-disk contact-hardening PCF samples.
		 *
		 * @type {number}
		 * @default 16
		 */
		this.pcfSamples = Math.max( 1, Math.floor( options.pcfSamples !== undefined ? options.pcfSamples : 16 ) );

		/**
		 * Minimum UV penumbra filter radius.
		 *
		 * @type {number}
		 * @default 0.0005
		 */
		this.minFilterRadius = options.minFilterRadius !== undefined ? options.minFilterRadius : 0.0005;

		/**
		 * Maximum UV penumbra filter radius.
		 *
		 * @type {number}
		 * @default 0.08
		 */
		this.maxFilterRadius = options.maxFilterRadius !== undefined ? options.maxFilterRadius : 0.08;

		/**
		 * Minimum depth separation for blocker detection to prevent sloped-receiver self-blocking.
		 *
		 * @type {number}
		 * @default 0.0015
		 */
		this.blockerBias = options.blockerBias !== undefined ? options.blockerBias : 0.0015;

		/**
		 * Live uniform controlling physical light size in shadow-UV space.
		 *
		 * @type {Node<float>}
		 */
		this.lightSize = ( options.lightSize && options.lightSize.isNode === true )
			? options.lightSize
			: uniform( options.lightSize !== undefined ? options.lightSize : 0.04 );

		/**
		 * Live uniform rotating per-pixel IGN phase during offline multi-sample accumulation.
		 *
		 * @type {Node<float>}
		 */
		this.seedNode = ( options.seedNode && options.seedNode.isNode === true )
			? options.seedNode
			: uniform( 0 );

		/**
		 * Generated TSL shadow filter function compatible with `LightShadow.filterNode`.
		 *
		 * @type {Function}
		 */
		this.filterNode = createPCSSFilter( {
			lightSize: this.lightSize,
			blockerSamples: this.blockerSamples,
			pcfSamples: this.pcfSamples,
			seedNode: this.seedNode,
			minFilterRadius: this.minFilterRadius,
			maxFilterRadius: this.maxFilterRadius,
			blockerBias: this.blockerBias
		} );

	}

	/**
	 * Attaches this PCSS filter to a shadow-casting light's `shadow.filterNode`.
	 *
	 * @param {Light} light - Shadow-casting light (`DirectionalLight`, `SpotLight`, etc.).
	 * @return {PCSSShadowNode} A reference to this controller.
	 */
	applyToLight( light ) {

		if ( ! light || ! light.shadow ) {

			throw new Error( 'PCSSShadowNode.applyToLight: Expected a Light with a `.shadow` property.' );

		}

		light.shadow.filterNode = this.filterNode;

		return this;

	}

	/**
	 * Detaches this PCSS filter from a light, restoring default renderer shadow filtering.
	 *
	 * @param {Light} light - Light previously bound with `applyToLight()`.
	 * @return {PCSSShadowNode} A reference to this controller.
	 */
	detachFromLight( light ) {

		if ( light && light.shadow && light.shadow.filterNode === this.filterNode ) {

			light.shadow.filterNode = null;

		}

		return this;

	}

	/**
	 * Advances the IGN rotation seed deterministically for offline multi-sample convergence.
	 *
	 * @param {number} sampleIndex - Zero-based sub-sample index.
	 * @param {number} [seed=0] - Frame or shot seed.
	 * @return {PCSSShadowNode} A reference to this controller.
	 */
	applySubSampleSeed( sampleIndex, seed = 0 ) {

		if ( this.seedNode && this.seedNode.isUniformNode === true ) {

			const combined = ( ( sampleIndex | 0 ) + Math.imul( seed | 0, 2654435761 ) ) >>> 0;
			this.seedNode.value = ( combined % 65536 ) + ( ( combined * GOLDEN_RATIO_CONJUGATE ) % 1 );

		}

		return this;

	}

}

export { PCSSShadowNode };
export default PCSSShadowNode;
