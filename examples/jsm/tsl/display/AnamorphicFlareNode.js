import { Color, Node, Vector3 } from 'three/webgpu';
import {
	Fn,
	Loop,
	abs,
	clamp,
	convertToTexture,
	dot,
	exp,
	float,
	int,
	length,
	max,
	nodeObject,
	nodeProxy,
	screenUV,
	smoothstep,
	uniform,
	vec2,
	vec3,
	vec4
} from 'three/tsl';

const _LUMA_WEIGHTS = /*@__PURE__*/ vec3( 0.2126, 0.7152, 0.0722 );

/**
 * Normalizes a vector, color, array, or scalar into a fresh `Vector3`.
 *
 * @private
 * @param {any} value - Input color/vector value.
 * @param {number} x - Default red / X component.
 * @param {number} y - Default green / Y component.
 * @param {number} z - Default blue / Z component.
 * @return {Vector3} Fresh `Vector3`.
 */
function _toVector3( value, x, y, z ) {

	if ( value === undefined || value === null ) return new Vector3( x, y, z );
	if ( value.isVector3 ) return value.clone();
	if ( value.isColor ) return new Vector3( value.r, value.g, value.b );
	if ( Array.isArray( value ) ) {

		return new Vector3(
			value[ 0 ] !== undefined ? value[ 0 ] : x,
			value[ 1 ] !== undefined ? value[ 1 ] : y,
			value[ 2 ] !== undefined ? value[ 2 ] : z
		);

	}

	if ( typeof value === 'number' ) return new Vector3( value, value, value );

	if ( typeof value === 'string' ) {

		const c = new Color( value );
		return new Vector3( c.r, c.g, c.b );

	}

	return new Vector3(
		value.x !== undefined ? value.x : x,
		value.y !== undefined ? value.y : y,
		value.z !== undefined ? value.z : z
	);

}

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
 * Wraps a 3-component value or existing `Node` in a live `UniformNode<vec3>`.
 *
 * @private
 * @param {any} value - Initial value or node.
 * @param {number} x - Default X.
 * @param {number} y - Default Y.
 * @param {number} z - Default Z.
 * @return {Node<vec3>} Uniform or passed node.
 */
function _toUniformVec3( value, x, y, z ) {

	if ( value && value.isNode ) return value;

	return uniform( _toVector3( value, x, y, z ) );

}

/**
 * WebGPU TSL optical anamorphic lens flare and subtle ghosting node.
 *
 * Uses a 4-stage geometric horizontal blur cascade via `convertToTexture`
 * (`0.032x -> 0.10x -> 0.32x -> 1.0x` of clamped UV `stretch` with 8 symmetric tap pairs per stage)
 * so every stage is oversampled relative to the prior stage's blur footprint — expanding
 * even 1-pixel curved metallic specular highlights into continuous, silky Panavision beams
 * with zero discrete comb-banding or hard ghost edges.
 *
 * Designed for linear-HDR composition prior to tone mapping (`AgXToneMapping`).
 *
 * @augments Node
 * @three_import import { anamorphicFlare, AnamorphicFlareNode } from 'three/addons/tsl/display/AnamorphicFlareNode.js';
 */
class AnamorphicFlareNode extends Node {

	static get type() {

		return 'AnamorphicFlareNode';

	}

	/**
	 * Constructs a new anamorphic lens flare node.
	 *
	 * @param {Node<vec4>} inputNode - Linear-HDR input color node.
	 * @param {Object} [options] - Optical streak and ghost parameters.
	 * @param {(number|Node<float>)} [options.threshold=2.8] - Linear HDR luminance threshold for bright-pass streak extraction.
	 * @param {(number|Node<float>)} [options.knee=0.35] - Soft threshold knee width in linear radiance units.
	 * @param {(number|Node<float>)} [options.intensity=0.12] - Overall streak intensity multiplier.
	 * @param {(number|Node<float>)} [options.stretch=0.16] - Horizontal streak half-width in normalized UV units (fraction of viewport width, e.g. `0.16` = 16% of screen width; clamped in shader to `[0, 0.45]`).
	 * @param {(number|Node<float>)} [options.decay=1.8] - Exponential falloff rate along each cascaded blur pass.
	 * @param {(Vector3|Color|Array<number>|string|Node<vec3>)} [options.streakTint] - RGB tint of anamorphic streaks (default classic cobalt `(0.48, 0.74, 1.0)`).
	 * @param {(number|Node<float>)} [options.chromaticSpread=0.006] - Subtle lateral RGB dispersion offset in UV units on the wide streak.
	 * @param {(number|Node<float>)} [options.ghostIntensity=0.015] - Strength of subtle optical ghost reflections across lens center.
	 * @param {(number|Node<float>)} [options.ghostDispersal=0.45] - Spacing between lens ghost taps along the optical axis.
	 * @param {number} [options.taps=8] - Symmetric tap pairs per blur stage (default `8` ensures zero comb-banding across all 4 cascade stages).
	 */
	constructor( inputNode, options = {} ) {

		super( 'vec4' );

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isAnamorphicFlareNode = true;

		/**
		 * Linear-HDR input color node.
		 *
		 * @type {Node<vec4>}
		 */
		this.inputNode = nodeObject( inputNode );

		/**
		 * Symmetric tap count on each side per horizontal blur cascade stage.
		 *
		 * @type {number}
		 */
		this.taps = Math.max( 4, Math.min( 12, Math.round( options.taps !== undefined ? options.taps : 8 ) ) );

		/**
		 * Live uniform controls (high default threshold 2.8 + restrained intensity 0.12 ensures only extreme HDR highlights flare, never walls/skin/props).
		 */
		this.threshold = _toUniformFloat( options.threshold, 2.8 );
		this.knee = _toUniformFloat( options.knee, 0.35 );
		this.intensity = _toUniformFloat( options.intensity, 0.12 );
		this.stretch = _toUniformFloat( options.stretch, 0.16 );
		this.decay = _toUniformFloat( options.decay, 1.8 );
		this.streakTint = _toUniformVec3( options.streakTint, 0.48, 0.74, 1.0 );
		this.chromaticSpread = _toUniformFloat( options.chromaticSpread, 0.006 );
		this.ghostIntensity = _toUniformFloat( options.ghostIntensity, 0.015 );
		this.ghostDispersal = _toUniformFloat( options.ghostDispersal, 0.45 );

	}

	/**
	 * Builds the 4-stage cascaded horizontal anamorphic streak & soft lens ghost TSL graph.
	 *
	 * @param {NodeBuilder} builder - Active TSL node builder.
	 * @return {Node<vec4>} Composited linear-HDR color node.
	 */
	setup() {

		const sourceTex = convertToTexture( this.inputNode );
		const taps = this.taps;
		const threshold = this.threshold;
		const knee = this.knee;
		const intensity = this.intensity;
		const safeStretch = clamp( this.stretch, 0.0, 0.45 );
		const safeDecay = clamp( this.decay, 0.4, 3.0 );
		const streakTint = this.streakTint;
		const chromaticSpread = clamp( this.chromaticSpread, 0.0, 0.03 );
		const ghostIntensity = this.ghostIntensity;
		const ghostDispersal = this.ghostDispersal;

		const extractBright = Fn( ( [ rgb ] ) => {

			const safeRgb = max( rgb, vec3( 0.0 ) );
			const luma = max( dot( safeRgb, _LUMA_WEIGHTS ), 0.0001 );
			const softKnee = max( knee, 0.001 );
			const rq = clamp( luma.sub( threshold ).add( softKnee ), 0.0, softKnee.mul( 2.0 ) );
			const softTerm = rq.mul( rq ).div( softKnee.mul( 4.0 ) );
			const contrib = max( softTerm, luma.sub( threshold ) );
			const compressedContrib = contrib.div( float( 1.0 ).add( contrib.mul( 0.20 ) ) );
			const weight = compressedContrib.div( luma );

			return safeRgb.mul( max( weight, 0.0 ) );

		} );

		// Helper: 1D continuous horizontal exponential blur with subtle vertical feathering
		const makeHorizBlur = ( inputTex, radiusNode, vertFeather, useBrightPass ) => {

			return Fn( () => {

				const uv = screenUV;
				const centerRaw = inputTex.sample( uv ).rgb;
				const centerVal = useBrightPass ? extractBright( centerRaw ) : max( centerRaw, vec3( 0.0 ) );

				const accum = centerVal.toVar();
				const weightSum = float( 1.0 ).toVar();
				const tapCountF = float( taps );

				if ( vertFeather > 0 ) {

					const dy = float( vertFeather );
					const vUpRaw = inputTex.sample( vec2( uv.x, clamp( uv.y.add( dy ), 0.0, 1.0 ) ) ).rgb;
					const vDnRaw = inputTex.sample( vec2( uv.x, clamp( uv.y.sub( dy ), 0.0, 1.0 ) ) ).rgb;
					const vUp = useBrightPass ? extractBright( vUpRaw ) : max( vUpRaw, vec3( 0.0 ) );
					const vDn = useBrightPass ? extractBright( vDnRaw ) : max( vDnRaw, vec3( 0.0 ) );
					accum.addAssign( vUp.add( vDn ).mul( 0.45 ) );
					weightSum.addAssign( 0.9 );

				}

				Loop( { start: int( 1 ), end: int( taps ), type: 'int', condition: '<=' }, ( { i } ) => {

					const frac = float( i ).div( tapCountF );
					const dx = frac.mul( radiusNode );
					const w = exp( frac.negate().mul( safeDecay ) );

					const uxPos = uv.x.add( dx );
					const uxNeg = uv.x.sub( dx );

					const edgePos = smoothstep( 1.0, 0.97, uxPos );
					const edgeNeg = smoothstep( 0.0, 0.03, uxNeg );

					const sPosRaw = inputTex.sample( vec2( clamp( uxPos, 0.0, 1.0 ), uv.y ) ).rgb;
					const sNegRaw = inputTex.sample( vec2( clamp( uxNeg, 0.0, 1.0 ), uv.y ) ).rgb;

					const sPos = ( useBrightPass ? extractBright( sPosRaw ) : max( sPosRaw, vec3( 0.0 ) ) ).mul( edgePos );
					const sNeg = ( useBrightPass ? extractBright( sNegRaw ) : max( sNegRaw, vec3( 0.0 ) ) ).mul( edgeNeg );

					accum.addAssign( sPos.add( sNeg ).mul( w ) );
					weightSum.addAssign( w.mul( 2.0 ) );

				} );

				return vec4( accum.div( weightSum ), float( 1.0 ) );

			} );

		};

		// 4-stage geometric cascade (ratio ~3.1x per stage with 8 taps -> 2.6x+ oversampling, zero comb-banding!)
		const stage1Pass = makeHorizBlur( sourceTex, safeStretch.mul( 0.032 ), 0.0014, true );
		const stage1Tex = convertToTexture( stage1Pass() );

		const stage2Pass = makeHorizBlur( stage1Tex, safeStretch.mul( 0.10 ), 0.0024, false );
		const stage2Tex = convertToTexture( stage2Pass() );

		const stage3Pass = makeHorizBlur( stage2Tex, safeStretch.mul( 0.32 ), 0.0036, false );
		const stage3Tex = convertToTexture( stage3Pass() );

		const stage4Pass = makeHorizBlur( stage3Tex, safeStretch, 0.0, false );
		const stage4Tex = convertToTexture( stage4Pass() );

		// Final optical composite with subtle chromatic edge dispersion + ultra-soft lens ghosts
		const compositeFlare = Fn( () => {

			const uv = screenUV;
			const baseSample = sourceTex.sample( uv );

			// Multi-tier continuous streak: warm-white hot core -> medium cobalt -> wide Panavision ribbon
			const coreStreak = stage1Tex.sample( uv ).rgb;
			const midStreak = stage2Tex.sample( uv ).rgb.mul( 0.55 ).add( stage3Tex.sample( uv ).rgb.mul( 0.45 ) );

			const wideR = stage4Tex.sample( vec2( clamp( uv.x.add( chromaticSpread ), 0.0, 1.0 ), uv.y ) ).r;
			const wideG = stage4Tex.sample( uv ).g;
			const wideB = stage4Tex.sample( vec2( clamp( uv.x.sub( chromaticSpread ), 0.0, 1.0 ), uv.y ) ).b;
			const wideStreak = vec3( wideR, wideG, wideB );

			const streakColor = coreStreak.mul( 0.30 )
				.add( midStreak.mul( streakTint ).mul( 0.65 ) )
				.add( wideStreak.mul( streakTint ).mul( 1.35 ) )
				.mul( intensity );

			// Subtle inverted optical-axis lens ghosts sampled from ultra-soft stage4Tex (never hard smudged edges)
			const flippedUV = vec2( 1.0 ).sub( uv );
			const ghostVec = vec2( 0.5 ).sub( flippedUV ).mul( ghostDispersal );
			const ghostAccum = vec3( 0.0 ).toVar();

			Loop( { start: int( 1 ), end: int( 2 ), type: 'int', condition: '<=' }, ( { i } ) => {

				const fi = float( i );
				const gUV = flippedUV.add( ghostVec.mul( fi ) );
				const inBounds = smoothstep( 0.0, 0.14, gUV.x )
					.mul( smoothstep( 1.0, 0.86, gUV.x ) )
					.mul( smoothstep( 0.0, 0.14, gUV.y ) )
					.mul( smoothstep( 1.0, 0.86, gUV.y ) );

				const radialDist = length( vec2( 0.5 ).sub( gUV ) ).div( 0.65 );
				const radialFactor = clamp( float( 1.0 ).sub( radialDist ), 0.0, 1.0 );
				const radialWeight = radialFactor.mul( radialFactor ).mul( radialFactor ).mul( radialFactor );

				const gSample = stage4Tex.sample( clamp( gUV, vec2( 0.0 ), vec2( 1.0 ) ) ).rgb;
				const tintShift = vec3(
					float( 0.92 ).sub( abs( fi.sub( 1.0 ) ).mul( 0.2 ) ),
					float( 0.86 ),
					float( 0.78 ).add( fi.mul( 0.10 ) )
				);

				ghostAccum.addAssign( gSample.mul( radialWeight ).mul( inBounds ).mul( tintShift ) );

			} );

			const finalRGB = baseSample.rgb.add( streakColor ).add( ghostAccum.mul( ghostIntensity ) );

			return vec4( finalRGB, baseSample.a );

		} );

		return compositeFlare();

	}

}

/**
 * TSL function factory for creating an `AnamorphicFlareNode`.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} inputNode - Linear-HDR input color node.
 * @param {Object} [options] - Optical flare configuration options.
 * @return {AnamorphicFlareNode} Configured anamorphic flare node.
 */
export const anamorphicFlare = /*@__PURE__*/ nodeProxy( AnamorphicFlareNode ).setParameterLength( 1, 2 );

export { AnamorphicFlareNode };
export default AnamorphicFlareNode;
