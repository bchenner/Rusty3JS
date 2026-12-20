import { Node } from 'three/webgpu';
import {
	Fn,
	Loop,
	clamp,
	convertToTexture,
	dot,
	exp,
	float,
	int,
	max,
	mix,
	nodeObject,
	screenUV,
	smoothstep,
	uniform,
	vec2,
	vec3,
	vec4
} from 'three/tsl';

const _LUMA_WEIGHTS = /*@__PURE__*/ vec3( 0.2126, 0.7152, 0.0722 );

/**
 * Wraps a scalar or existing `Node` in a live `UniformNode<float>`.
 *
 * @private
 * @param {any} value - Initial scalar or node.
 * @param {number} fallback - Default value.
 * @return {Node<float>} Uniform or passed node.
 */
function _toUniformFloat( value, fallback ) {

	if ( value && value.isNode ) return value;

	return uniform( value !== undefined ? value : fallback );

}

/**
 * WebGPU TSL physically-inspired camera lens optical distortion, radial lateral chromatic
 * aberration, subtle optical veiling bloom glare, and smooth optical gate border masking.
 *
 * Uses `convertToTexture` internally so any upstream TSL graph (e.g. `pass()`, `volumetricFog()`,
 * `anamorphicFlare()`, or procedural color nodes) composes cleanly prior to or after grading.
 *
 * All optical parameters are live `UniformNode`s that update per frame without shader recompilation.
 *
 * @augments Node
 * @three_import import { lensEffects, LensEffectsNode } from 'three/addons/tsl/display/LensEffectsNode.js';
 */
class LensEffectsNode extends Node {

	static get type() {

		return 'LensEffectsNode';

	}

	/**
	 * Constructs a new optical lens effects node.
	 *
	 * @param {Node<vec4>} inputNode - Input linear-HDR or display color node.
	 * @param {Object} [options={}] - Optical lens parameters.
	 * @param {(number|Node<float>)} [options.distortion=-0.04] - Brown-Conrady radial `k1` distortion (`< 0` barrel, `0` rectilinear, `> 0` pincushion).
	 * @param {(number|Node<float>)} [options.distortionCubic=0.0] - Brown-Conrady quartic/cubic radial `k2` distortion term.
	 * @param {(number|Node<float>)} [options.distortionScale=1.0] - Zoom compensation factor (`> 1` crops inward to hide barrel pullback).
	 * @param {boolean} [options.autoScale] - Automatically zoom inward to keep negative barrel distortion full-bleed with zero black corner borders (defaults to `true` when `distortionScale` is omitted).
	 * @param {(number|Node<float>)} [options.chromaticAberration=0.004] - Radial R/G/B lateral wavelength shift scaling with `r^2` toward corners.
	 * @param {(number|Node<float>)} [options.bloomStrength=0.15] - Subtle optical veiling glare intensity from bright highlights (defaults to `0.0` when `glareFree` is `true`).
	 * @param {(number|Node<float>)} [options.bloomThreshold=1.1] - Soft luminance threshold for optical bloom veil extraction (defaults to `2.2` when `glareFree` is `true`).
	 * @param {(number|Node<float>)} [options.bloomKnee=0.12] - Tight soft-knee width around `bloomThreshold` so normal lit diffuse surfaces stay glare-free.
	 * @param {(number|Node<float>)} [options.bloomRadius=0.012] - Spatial UV radius of the separable optical veil blur.
	 * @param {boolean} [options.glareFree=false] - When `true`, disables default veiling bloom (`bloomStrength = 0.0`, `bloomThreshold = 2.2`) unless explicitly overridden.
	 * @param {(number|Node<float>)} [options.edgeMask=1.0] - Strength `[0, 1]` of smooth black optical border masking when distorted UV leaves `[0, 1]`.
	 * @param {(number|Node<float>)} [options.edgeFeather=0.012] - Smooth rolloff width in UV units for the optical border mask.
	 * @param {?Node<vec2>} [options.uvNode=null] - Optional custom UV node (defaults to `screenUV`).
	 */
	constructor( inputNode, options = {} ) {

		super( 'vec4' );

		const opts = options || {};

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isLensEffectsNode = true;

		/**
		 * Input color node.
		 *
		 * @type {Node<vec4>}
		 */
		this.inputNode = nodeObject( inputNode );

		const isGlareFree = opts.glareFree === true;

		// Live optical uniforms
		this.distortion = _toUniformFloat( opts.distortion, - 0.04 );
		this.distortionCubic = _toUniformFloat( opts.distortionCubic, 0.0 );
		this.distortionScale = _toUniformFloat( opts.distortionScale, 1.0 );
		this.chromaticAberration = _toUniformFloat( opts.chromaticAberration, 0.004 );
		this.bloomStrength = _toUniformFloat( opts.bloomStrength, isGlareFree ? 0.0 : 0.15 );
		this.bloomThreshold = _toUniformFloat( opts.bloomThreshold, isGlareFree ? 2.2 : 1.1 );
		this.bloomKnee = _toUniformFloat( opts.bloomKnee, 0.12 );
		this.bloomRadius = _toUniformFloat( opts.bloomRadius, 0.012 );
		this.edgeMask = _toUniformFloat( opts.edgeMask, 1.0 );
		this.edgeFeather = _toUniformFloat( opts.edgeFeather, 0.012 );

		/**
		 * Automatically compensates zoom scale when `distortion < 0` so corners remain full-bleed
		 * without exposing curved black optical borders unless explicitly disabled or overridden via `distortionScale`.
		 *
		 * @type {boolean}
		 */
		this.autoScale = opts.autoScale !== undefined ? Boolean( opts.autoScale ) : ( opts.distortionScale === undefined );

		/**
		 * Optional custom UV node (defaults to `screenUV`).
		 *
		 * @type {?Node<vec2>}
		 * @default null
		 */
		this.uvNode = opts.uvNode !== undefined && opts.uvNode !== null ? nodeObject( opts.uvNode ) : null;

	}

	/**
	 * Builds the TSL shader graph for radial lens distortion, lateral chromatic aberration,
	 * separable optical veiling bloom glare, and smooth optical border masking.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 * @return {Node<vec4>} Optically processed output color node.
	 */
	setup( /* builder */ ) {

		const sourceTex = convertToTexture( this.inputNode );
		const uvNode = this.uvNode !== null ? this.uvNode : screenUV;
		const bloomThreshold = this.bloomThreshold;
		const bloomKnee = this.bloomKnee;
		const bloomRadius = this.bloomRadius;
		const bloomStrength = this.bloomStrength;
		const distortion = this.distortion;
		const distortionCubic = this.distortionCubic;
		const distortionScale = this.distortionScale;
		const chromaticAberration = this.chromaticAberration;
		const edgeMask = this.edgeMask;
		const edgeFeather = this.edgeFeather;

		const extractVeilHighlight = Fn( ( [ rgb ] ) => {

			const safeRgb = max( rgb, vec3( 0.0 ) );
			const luma = max( dot( safeRgb, _LUMA_WEIGHTS ), float( 1e-4 ) );
			const knee = max( bloomKnee, float( 0.001 ) );
			const rq = clamp( luma.sub( bloomThreshold ).add( knee ), 0.0, knee.mul( 2.0 ) );
			const softTerm = rq.mul( rq ).div( knee.mul( 4.0 ) );
			const contrib = max( softTerm, luma.sub( bloomThreshold ) );
			const compressedContrib = contrib.div( float( 1.0 ).add( contrib.mul( 0.35 ) ) );
			const weight = compressedContrib.div( luma );

			return safeRgb.mul( max( weight, 0.0 ) );

		} );

		// Pass 1: Horizontal bright-pass extraction + 9-tap Gaussian optical veil blur
		const horizVeilPass = Fn( () => {

			const uv = screenUV;
			const centerVal = extractVeilHighlight( sourceTex.sample( uv ).rgb );
			const accum = centerVal.toVar();
			const weightSum = float( 1.0 ).toVar();
			const taps = 4;

			Loop( { start: int( 1 ), end: int( taps ), type: 'int', condition: '<=' }, ( { i } ) => {

				const frac = float( i ).div( float( taps ) );
				const dx = frac.mul( bloomRadius );
				const w = exp( frac.mul( frac ).mul( - 3.0 ) );

				const uxPos = uv.x.add( dx );
				const uxNeg = uv.x.sub( dx );
				const edgePos = smoothstep( float( 1.0 ), float( 0.98 ), uxPos );
				const edgeNeg = smoothstep( float( 0.0 ), float( 0.02 ), uxNeg );

				const sPos = extractVeilHighlight( sourceTex.sample( vec2( clamp( uxPos, 0.0, 1.0 ), uv.y ) ).rgb ).mul( edgePos );
				const sNeg = extractVeilHighlight( sourceTex.sample( vec2( clamp( uxNeg, 0.0, 1.0 ), uv.y ) ).rgb ).mul( edgeNeg );

				accum.addAssign( sPos.add( sNeg ).mul( w ) );
				weightSum.addAssign( w.mul( 2.0 ) );

			} );

			return vec4( accum.div( weightSum ), float( 1.0 ) );

		} );

		const horizVeilTex = convertToTexture( horizVeilPass() );

		// Pass 2: Vertical 9-tap Gaussian optical veil blur
		const vertVeilPass = Fn( () => {

			const uv = screenUV;
			const accum = max( horizVeilTex.sample( uv ).rgb, vec3( 0.0 ) ).toVar();
			const weightSum = float( 1.0 ).toVar();
			const taps = 4;

			Loop( { start: int( 1 ), end: int( taps ), type: 'int', condition: '<=' }, ( { i } ) => {

				const frac = float( i ).div( float( taps ) );
				const dy = frac.mul( bloomRadius );
				const w = exp( frac.mul( frac ).mul( - 3.0 ) );

				const uyPos = uv.y.add( dy );
				const uyNeg = uv.y.sub( dy );
				const edgePos = smoothstep( float( 1.0 ), float( 0.98 ), uyPos );
				const edgeNeg = smoothstep( float( 0.0 ), float( 0.02 ), uyNeg );

				const sPos = max( horizVeilTex.sample( vec2( uv.x, clamp( uyPos, 0.0, 1.0 ) ) ).rgb, vec3( 0.0 ) ).mul( edgePos );
				const sNeg = max( horizVeilTex.sample( vec2( uv.x, clamp( uyNeg, 0.0, 1.0 ) ) ).rgb, vec3( 0.0 ) ).mul( edgeNeg );

				accum.addAssign( sPos.add( sNeg ).mul( w ) );
				weightSum.addAssign( w.mul( 2.0 ) );

			} );

			return vec4( accum.div( weightSum ), float( 1.0 ) );

		} );

		const veilTex = convertToTexture( vertVeilPass() );

		// Final optical composite: radial lens distortion, lateral chromatic dispersion, bloom veil, border mask
		const lensEffectsFn = Fn( () => {

			// Normalized sensor coordinate in [-1, 1] scaled by auto-zoom compensation
			const centered = uvNode.sub( vec2( 0.5, 0.5 ) ).mul( 2.0 );
			const autoComp = this.autoScale
				? float( 1.0 ).add( max( distortion.negate(), float( 0.0 ) ).mul( 2.04 ) ).add( max( distortionCubic.negate(), float( 0.0 ) ).mul( 4.1 ) )
				: float( 1.0 );
			const safeScale = max( distortionScale.mul( autoComp ), float( 0.05 ) );
			const p = centered.div( safeScale );

			// Inverse Brown-Conrady distortion (k1 < 0 = barrel, k1 = 0 = rectilinear, k1 > 0 = pincushion)
			const r2 = dot( p, p );
			const r4 = r2.mul( r2 );
			const radialFactor = float( 1.0 ).sub( distortion.mul( r2 ) ).sub( distortionCubic.mul( r4 ) );
			const pDistorted = p.mul( radialFactor );
			const baseUV = pDistorted.mul( 0.5 ).add( vec2( 0.5, 0.5 ) );

			// Smooth black optical border mask when distorted UV leaves [0, 1] (zero dimming when inside [0, 1])
			const outX = max( baseUV.x.negate(), baseUV.x.sub( 1.0 ) );
			const outY = max( baseUV.y.negate(), baseUV.y.sub( 1.0 ) );
			const outDist = max( outX, outY );
			const feather = max( edgeFeather, float( 0.001 ) );
			const borderVis = float( 1.0 ).sub( smoothstep( float( 0.0 ), feather, outDist ) );
			const maskFactor = mix( float( 1.0 ), borderVis, clamp( edgeMask, 0.0, 1.0 ) );

			// Radial lateral chromatic aberration scaling with r^2 toward lens corners
			const caOffset = p.mul( chromaticAberration ).mul( r2 );
			const uvR = clamp( baseUV.add( caOffset ), vec2( 0.0 ), vec2( 1.0 ) );
			const uvG = clamp( baseUV, vec2( 0.0 ), vec2( 1.0 ) );
			const uvB = clamp( baseUV.sub( caOffset ), vec2( 0.0 ), vec2( 1.0 ) );

			const gSample = sourceTex.sample( uvG );
			const rChannel = sourceTex.sample( uvR ).r;
			const bChannel = sourceTex.sample( uvB ).b;
			const aberratedRGB = vec3( rChannel, gSample.g, bChannel );

			// Subtle wide optical veiling glare
			const veilRGB = max( veilTex.sample( uvG ).rgb, vec3( 0.0 ) ).mul( max( bloomStrength, float( 0.0 ) ) );
			const finalRGB = max( aberratedRGB.add( veilRGB ), vec3( 0.0 ) ).mul( maskFactor );

			return vec4( finalRGB, gSample.a );

		} );

		return lensEffectsFn();

	}

}

/**
 * TSL factory function for creating a {@link LensEffectsNode}.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} inputNode - Input linear-HDR or display color node.
 * @param {Object} [options={}] - Optical lens distortion, chromatic aberration, and veiling bloom options.
 * @return {LensEffectsNode} Configured optical lens effects node.
 */
export const lensEffects = ( inputNode, options = {} ) => nodeObject( new LensEffectsNode( inputNode, options ) );

export { LensEffectsNode };
export default LensEffectsNode;
