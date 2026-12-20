import { Node, Vector3 } from 'three/webgpu';
import {
	Fn,
	clamp,
	dot,
	float,
	fract,
	length,
	max,
	mix,
	nodeObject,
	nodeProxy,
	pow,
	rand,
	screenUV,
	smoothstep,
	uniform,
	vec2,
	vec3,
	vec4
} from 'three/tsl';
import { AGX_LOOKS, agxToneMapping } from './AgXColorNode.js';

/**
 * Normalizes a vector, color, array, or scalar into a fresh `Vector3`.
 *
 * @private
 * @param {any} value - Input value.
 * @param {number} x - Fallback X component.
 * @param {number} y - Fallback Y component.
 * @param {number} z - Fallback Z component.
 * @return {Vector3} Fresh `Vector3` instance.
 */
function _toVector3( value, x, y, z ) {

	if ( value === undefined || value === null ) return new Vector3( x, y, z );
	if ( value.isVector3 ) return value.clone();
	if ( value.isColor ) return new Vector3( value.r, value.g, value.b );
	if ( Array.isArray( value ) ) return new Vector3( value[ 0 ] !== undefined ? value[ 0 ] : x, value[ 1 ] !== undefined ? value[ 1 ] : y, value[ 2 ] !== undefined ? value[ 2 ] : z );
	if ( typeof value === 'number' ) return new Vector3( value, value, value );

	return new Vector3(
		value.x !== undefined ? value.x : x,
		value.y !== undefined ? value.y : y,
		value.z !== undefined ? value.z : z
	);

}

/**
 * Wraps a scalar or `Node` in a live `UniformNode<float>`.
 *
 * @private
 * @param {any} value - Initial scalar or existing node.
 * @param {number} fallback - Default value.
 * @return {Node<float>} Uniform or passed node.
 */
function _toUniformFloat( value, fallback ) {

	if ( value && value.isNode ) return value;

	return uniform( value !== undefined ? value : fallback );

}

/**
 * Wraps a 3-component value or `Node` in a live `UniformNode<vec3>`.
 *
 * @private
 * @param {any} value - Initial vector/color/array or existing node.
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
 * WebGPU TSL cinema look-development post-processing node combining:
 * - ASC CDL v1.2 primary color grading (`slope`, `offset`, `power`, `saturation`)
 * - Shadow / highlight split toning (`shadowTint`, `highlightTint`, `splitBalance`, `splitStrength`)
 * - Red film halation (`halationStrength`, `halationThreshold`, `halationTint`, optional external `halationNode`)
 * - Optional Blender 4.x AgX filmic tone mapping (`toneMappingMode`, `agxLook`, `agxExposure`)
 * - Luminance-weighted deterministic film grain (`grainIntensity`, `frameSeed`)
 * - Optical lens vignette (`vignetteIntensity`, `vignetteRoundness`, `vignetteSmoothness`)
 *
 * All parameters are live `UniformNode`s that can be updated per-frame without shader recompilation.
 *
 * @augments Node
 * @three_import import { cinePost } from 'three/addons/tsl/display/CinePostNode.js';
 */
class CinePostNode extends Node {

	static get type() {

		return 'CinePostNode';

	}

	/**
	 * Constructs a new cinema look post-processing node.
	 *
	 * @param {Node<vec4>} inputNode - Input color node.
	 * @param {Object} [options] - Initial uniform values and optional nodes.
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.slope] - ASC CDL slope `(1, 1, 1)`.
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.offset] - ASC CDL offset `(0, 0, 0)`.
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.power] - ASC CDL power `(1, 1, 1)`.
	 * @param {(number|Node<float>)} [options.saturation=1.0] - ASC CDL Rec.709 saturation multiplier.
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.shadowTint] - Split-tone shadow tint `(0, 0, 0)`.
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.highlightTint] - Split-tone highlight tint `(0, 0, 0)`.
	 * @param {(number|Node<float>)} [options.splitBalance=0.5] - Split-tone luminance pivot in `(0, 1)`.
	 * @param {(number|Node<float>)} [options.splitStrength=0.0] - Split-tone blend strength.
	 * @param {(number|Node<float>)} [options.halationStrength=0.0] - Film halation intensity.
	 * @param {(number|Node<float>)} [options.halationThreshold=1.8] - Linear HDR highlight luma threshold for inline halation fallback.
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.halationTint] - Film halation RGB tint `(1.0, 0.22, 0.08)`.
	 * @param {?Node<vec4>} [options.halationNode=null] - Optional externally blurred bright-pass node.
	 * @param {(number|Node<float>)} [options.grainIntensity=0.0] - Film grain amplitude.
	 * @param {(number|Node<float>)} [options.frameSeed=0.0] - Deterministic per-frame grain seed.
	 * @param {(number|Node<float>)} [options.vignetteIntensity=0.0] - Lens vignette darkening intensity.
	 * @param {(number|Node<float>)} [options.vignetteRoundness=1.0] - Vignette horizontal roundness factor.
	 * @param {(number|Node<float>)} [options.vignetteSmoothness=0.45] - Vignette edge softness.
	 * @param {?Node<vec2>} [options.uvNode=null] - Optional custom UV node (defaults to `screenUV`).
	 * @param {string} [options.toneMappingMode='none'] - Optional inline tone mapping (`'none'` or `'agx'`).
	 * @param {string} [options.agxLook='BASE'] - Blender AgX look preset when `toneMappingMode === 'agx'`.
	 * @param {(number|Node<float>)} [options.agxExposure=1.0] - Linear pre-AgX exposure multiplier when `toneMappingMode === 'agx'`.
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
		this.isCinePostNode = true;

		/**
		 * Input color node.
		 *
		 * @type {Node<vec4>}
		 */
		this.inputNode = nodeObject( inputNode );

		// ASC CDL v1.2 grading uniforms
		this.slope = _toUniformVec3( opts.slope, 1.0, 1.0, 1.0 );
		this.offset = _toUniformVec3( opts.offset, 0.0, 0.0, 0.0 );
		this.power = _toUniformVec3( opts.power, 1.0, 1.0, 1.0 );
		this.saturation = _toUniformFloat( opts.saturation, 1.0 );

		// Split toning uniforms
		this.shadowTint = _toUniformVec3( opts.shadowTint, 0.0, 0.0, 0.0 );
		this.highlightTint = _toUniformVec3( opts.highlightTint, 0.0, 0.0, 0.0 );
		this.splitBalance = _toUniformFloat( opts.splitBalance, 0.5 );
		this.splitStrength = _toUniformFloat( opts.splitStrength, 0.0 );

		// Red film halation uniforms & optional blurred input (high 1.8 HDR threshold prevents midtone/skin wash)
		this.halationStrength = _toUniformFloat( opts.halationStrength, 0.0 );
		this.halationThreshold = _toUniformFloat( opts.halationThreshold, 1.8 );
		this.halationTint = _toUniformVec3( opts.halationTint, 1.0, 0.22, 0.08 );
		this.halationNode = opts.halationNode !== undefined && opts.halationNode !== null ? nodeObject( opts.halationNode ) : null;

		// Deterministic luminance-weighted film grain uniforms
		this.grainIntensity = _toUniformFloat( opts.grainIntensity, 0.0 );
		this.frameSeed = _toUniformFloat( opts.frameSeed, 0.0 );

		// Lens vignette uniforms
		this.vignetteIntensity = _toUniformFloat( opts.vignetteIntensity, 0.0 );
		this.vignetteRoundness = _toUniformFloat( opts.vignetteRoundness, 1.0 );
		this.vignetteSmoothness = _toUniformFloat( opts.vignetteSmoothness, 0.45 );

		/**
		 * Optional custom UV node (defaults to `screenUV`).
		 *
		 * @type {?Node<vec2>}
		 * @default null
		 */
		this.uvNode = opts.uvNode !== undefined && opts.uvNode !== null ? nodeObject( opts.uvNode ) : null;

		// Optional inline Blender 4.x AgX tone mapping (opt-in; defaults to 'none' so existing pipelines stay unchanged)
		const rawToneMappingMode = opts.toneMappingMode !== undefined && opts.toneMappingMode !== null
			? String( opts.toneMappingMode ).trim().toLowerCase()
			: 'none';

		if ( rawToneMappingMode !== 'none' && rawToneMappingMode !== 'agx' ) {

			throw new Error( `CinePostNode: Unsupported toneMappingMode "${ opts.toneMappingMode }". Expected 'none' or 'agx'.` );

		}

		/**
		 * Compile-time tone mapping mode (`'none'` or `'agx'`).
		 *
		 * @type {string}
		 * @default 'none'
		 */
		this.toneMappingMode = rawToneMappingMode;

		const rawAgxLook = opts.agxLook !== undefined && opts.agxLook !== null
			? String( opts.agxLook ).trim().toUpperCase()
			: 'BASE';

		const agxLookPreset = AGX_LOOKS[ rawAgxLook ];

		if ( ! agxLookPreset ) {

			throw new Error( `CinePostNode: Unknown agxLook "${ opts.agxLook }". Available looks: ${ Object.keys( AGX_LOOKS ).join( ', ' ) }.` );

		}

		/**
		 * Active Blender AgX look name when `toneMappingMode === 'agx'`.
		 *
		 * @type {string}
		 * @default 'BASE'
		 */
		this.agxLook = agxLookPreset.name;

		/**
		 * Live pre-AgX linear exposure multiplier uniform.
		 *
		 * @type {Node<float>}
		 */
		this.agxExposure = _toUniformFloat( opts.agxExposure, 1.0 );

		this._agxLookSlope = _toUniformVec3( agxLookPreset.slope, 1.0, 1.0, 1.0 );
		this._agxLookOffset = _toUniformVec3( agxLookPreset.offset, 0.0, 0.0, 0.0 );
		this._agxLookPower = _toUniformVec3( agxLookPreset.power, 1.0, 1.0, 1.0 );
		this._agxLookSaturation = _toUniformFloat( agxLookPreset.saturation, 1.0 );

	}

	/**
	 * Updates the active Blender AgX look live without shader recompilation.
	 *
	 * @param {string} lookName - Look preset key from `AGX_LOOKS` (case-insensitive).
	 * @return {CinePostNode} A reference to this node.
	 */
	setAgXLook( lookName ) {

		const key = typeof lookName === 'string' ? lookName.trim().toUpperCase() : '';
		const preset = AGX_LOOKS[ key ];

		if ( ! preset ) {

			throw new Error( `CinePostNode.setAgXLook(): Unknown agxLook "${ lookName }". Available looks: ${ Object.keys( AGX_LOOKS ).join( ', ' ) }.` );

		}

		this.agxLook = preset.name;

		if ( this._agxLookSlope && this._agxLookSlope.isUniformNode ) {

			this._agxLookSlope.value.set( preset.slope[ 0 ], preset.slope[ 1 ], preset.slope[ 2 ] );

		}

		if ( this._agxLookOffset && this._agxLookOffset.isUniformNode ) {

			this._agxLookOffset.value.set( preset.offset[ 0 ], preset.offset[ 1 ], preset.offset[ 2 ] );

		}

		if ( this._agxLookPower && this._agxLookPower.isUniformNode ) {

			this._agxLookPower.value.set( preset.power[ 0 ], preset.power[ 1 ], preset.power[ 2 ] );

		}

		if ( this._agxLookSaturation && this._agxLookSaturation.isUniformNode ) {

			this._agxLookSaturation.value = preset.saturation;

		}

		return this;

	}

	/**
	 * Builds the TSL shader graph for the cinema post-processing stack.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 * @return {Node<vec4>} Graded output color node.
	 */
	setup( /* builder */ ) {

		const uvNode = this.uvNode !== null ? this.uvNode : screenUV;
		const rec709 = vec3( 0.2126, 0.7152, 0.0722 );

		const cinePostFn = Fn( () => {

			const inputColor = this.inputNode;

			// 1. ASC CDL v1.2 primary color grading (zero-safe pow to prevent WGSL pow(0, y) NaN)
			const sop = max( inputColor.rgb.mul( this.slope ).add( this.offset ), vec3( 0.0 ) );
			const safePower = max( this.power, vec3( 1e-4 ) );
			const safeSop = max( sop, vec3( 1e-6 ) );
			const cdlRaw = pow( safeSop, safePower );
			const cdlBase = vec3(
				sop.r.greaterThan( 1e-6 ).select( cdlRaw.r, float( 0.0 ) ),
				sop.g.greaterThan( 1e-6 ).select( cdlRaw.g, float( 0.0 ) ),
				sop.b.greaterThan( 1e-6 ).select( cdlRaw.b, float( 0.0 ) )
			);
			const cdlLuma = dot( cdlBase, rec709 );
			let color = max( mix( vec3( cdlLuma ), cdlBase, this.saturation ), vec3( 0.0 ) );

			// 2. Shadow / highlight split toning (with black-toe rolloff so pure black stays deep)
			const toneLuma = clamp( dot( color, rec709 ), 0.0, 1.0 );
			const balance = clamp( this.splitBalance, 0.01, 0.99 );
			const blackToe = smoothstep( float( 0.001 ), float( 0.035 ), toneLuma );
			const shadowMask = float( 1.0 ).sub( smoothstep( float( 0.0 ), balance, toneLuma ) ).mul( blackToe );
			const highlightMask = smoothstep( balance, float( 1.0 ), toneLuma );
			const splitTint = this.shadowTint.mul( shadowMask ).add( this.highlightTint.mul( highlightMask ) );
			color = max( color.add( splitTint.mul( this.splitStrength ) ), vec3( 0.0 ) );

			// 3. Red film halation
			if ( this.halationNode !== null ) {

				color = color.add( this.halationNode.rgb.mul( this.halationTint ).mul( this.halationStrength ) );

			} else {

				const halLuma = dot( color, rec709 );
				const halExcessRaw = max( halLuma.sub( this.halationThreshold ), float( 0.0 ) );
				const halExcess = halExcessRaw.div( float( 1.0 ).add( halExcessRaw.mul( 0.35 ) ) );
				color = color.add( this.halationTint.mul( halExcess ).mul( this.halationStrength ) );

			}

			// 3b. Optional Blender 4.x AgX filmic tone mapping (before final grain & lens vignette)
			if ( this.toneMappingMode === 'agx' ) {

				color = agxToneMapping( vec4( color, inputColor.a ), {
					exposure: this.agxExposure,
					look: this.agxLook,
					lookSlope: this._agxLookSlope,
					lookOffset: this._agxLookOffset,
					lookPower: this._agxLookPower,
					lookSaturation: this._agxLookSaturation,
					applySRGBOutput: false
				} ).rgb;

			}

			// 4. Luminance-weighted deterministic film grain: peaks at 0.5 luma via 4 * luma * (1 - luma)
			const grainLuma = clamp( dot( color, rec709 ), 0.0, 1.0 );
			const grainWeight = float( 4.0 ).mul( grainLuma ).mul( float( 1.0 ).sub( grainLuma ) );
			const seedOffset = vec2(
				fract( this.frameSeed.mul( 0.6180339 ) ),
				fract( this.frameSeed.mul( 0.3819660 ) )
			);
			const grainNoise = rand( uvNode.add( seedOffset ) ).mul( 2.0 ).sub( 1.0 );
			color = max( color.add( vec3( grainNoise.mul( grainWeight ).mul( this.grainIntensity ) ) ), vec3( 0.0 ) );

			// 5. Lens vignette
			const centered = uvNode.sub( vec2( 0.5, 0.5 ) ).mul( 2.0 );
			const vCoord = vec2( centered.x.mul( max( this.vignetteRoundness, float( 0.01 ) ) ), centered.y );
			const vDist = length( vCoord );
			const vSmooth = max( this.vignetteSmoothness, float( 1e-4 ) );
			const vEdge = smoothstep( float( 1.0 ).sub( vSmooth ), float( 1.0 ).add( vSmooth ), vDist );
			const vFactor = clamp( float( 1.0 ).sub( vEdge.mul( this.vignetteIntensity ) ), 0.0, 1.0 );
			color = color.mul( vFactor );

			return vec4( color, inputColor.a );

		} );

		return cinePostFn();

	}

}

export default CinePostNode;
export { CinePostNode };

/**
 * TSL proxy function for creating a {@link CinePostNode} cinema look post-processing node.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} inputNode - The input color node.
 * @param {Object} [options] - Optional cinema look configuration.
 * @return {CinePostNode} The cinema post-processing node.
 */
export const cinePost = /*@__PURE__*/ nodeProxy( CinePostNode );
