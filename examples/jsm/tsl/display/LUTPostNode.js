import { Node, Vector3 } from 'three/webgpu';
import {
	Fn,
	clamp,
	float,
	log2,
	max,
	mix,
	nodeObject,
	texture3D,
	uniform,
	vec3,
	vec4
} from 'three/tsl';
import { createLUTTexture3D } from '../../cine/CubeLUTLoader.js';

/**
 * Normalizes a 3-component vector, color, array, or scalar into a fresh `Vector3`.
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
	if ( Array.isArray( value ) ) {

		return new Vector3(
			value[ 0 ] !== undefined ? value[ 0 ] : x,
			value[ 1 ] !== undefined ? value[ 1 ] : y,
			value[ 2 ] !== undefined ? value[ 2 ] : z
		);

	}

	if ( typeof value === 'number' ) return new Vector3( value, value, value );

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
 * @param {number} fallback - Default scalar value.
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
 * @param {any} value - Initial vector, array, color, scalar, or node.
 * @param {number} x - Default X component.
 * @param {number} y - Default Y component.
 * @param {number} z - Default Z component.
 * @return {Node<vec3>} Uniform or passed node.
 */
function _toUniformVec3( value, x, y, z ) {

	if ( value && value.isNode ) return value;

	return uniform( _toVector3( value, x, y, z ) );

}

/**
 * Resolves a `Data3DTexture`, `Texture3DNode`, `{ texture, lut }` bundle from
 * `createFilmLUT(...)`, or parsed `.cube` LUT descriptor from `parseCubeLUT(...)`
 * into a unified `{ lutNode, lutTexture, size, domainMin, domainMax }` descriptor.
 *
 * @private
 * @param {any} source - Supported 3D LUT texture or descriptor input.
 * @return {{ lutNode: Node, lutTexture: ?Data3DTexture, size: number, domainMin: ?Array<number>, domainMax: ?Array<number> }} Resolved LUT metadata.
 */
function _resolveLUTSource( source ) {

	if ( ! source || typeof source !== 'object' ) {

		throw new TypeError( 'LUTPostNode: lutTexture must be a Data3DTexture, Texture3DNode, { texture } bundle, or parsed .cube LUT object.' );

	}

	// Texture3DNode / TextureNode passed directly
	if ( source.isTexture3DNode === true || source.isTextureNode === true ) {

		const tex = source.value || null;
		const size = tex && tex.image && typeof tex.image.width === 'number' && tex.image.width >= 2
			? tex.image.width
			: 17;

		return {
			lutNode: source,
			lutTexture: tex,
			size,
			domainMin: null,
			domainMax: null
		};

	}

	// Bundle returned by CubeLUTLoader.createFilmLUT(...) -> { lut, texture }
	if ( source.texture && typeof source.texture === 'object' ) {

		const tex = source.texture;
		const lutMeta = source.lut && typeof source.lut === 'object' ? source.lut : null;
		const size = lutMeta && typeof lutMeta.size === 'number' && lutMeta.size >= 2
			? lutMeta.size
			: ( tex.image && typeof tex.image.width === 'number' && tex.image.width >= 2 ? tex.image.width : 17 );

		return {
			lutNode: texture3D( tex ),
			lutTexture: tex,
			size,
			domainMin: lutMeta && Array.isArray( lutMeta.domainMin ) ? lutMeta.domainMin : null,
			domainMax: lutMeta && Array.isArray( lutMeta.domainMax ) ? lutMeta.domainMax : null
		};

	}

	// Direct Data3DTexture / Texture
	if ( source.isData3DTexture === true || source.isTexture === true ) {

		const size = source.image && typeof source.image.width === 'number' && source.image.width >= 2
			? source.image.width
			: 17;

		return {
			lutNode: texture3D( source ),
			lutTexture: source,
			size,
			domainMin: null,
			domainMax: null
		};

	}

	// Parsed .cube LUT descriptor from parseCubeLUT(...) -> { size, domainMin, domainMax, data }
	if ( typeof source.size === 'number' && source.data ) {

		const tex = createLUTTexture3D( source );

		return {
			lutNode: texture3D( tex ),
			lutTexture: tex,
			size: source.size,
			domainMin: Array.isArray( source.domainMin ) ? source.domainMin : null,
			domainMax: Array.isArray( source.domainMax ) ? source.domainMax : null
		};

	}

	throw new TypeError( 'LUTPostNode: Unsupported lutTexture input. Expected Data3DTexture, Texture3DNode, { texture } bundle, or parsed .cube LUT.' );

}

/**
 * WebGPU TSL 3D LUT Cinema Color Grading post-processing node.
 *
 * Seamlessly consumes `Data3DTexture` instances, `Texture3DNode`s, `{ lut, texture }`
 * bundles returned by `CubeLUTLoader.createFilmLUT(...)`, or parsed `.cube` descriptors
 * from `CubeLUTLoader.parseCubeLUT(...)`. Maps input RGB into exact half-texel-centered
 * 3D UV coordinates `(uv * (size - 1) + 0.5) / size` so boundary blacks and whites exhibit
 * zero lattice color shift, with an optional ARRI-style normalized `log2` shaper for LogC
 * `.cube` grading LUTs.
 *
 * All grading parameters (`intensity`, `lutSize`, `domainMin`, `domainMax`, `inputGain`)
 * are live `UniformNode`s that update per frame without shader recompilation.
 *
 * @augments Node
 * @three_import import { lutGrade, LUTPostNode } from 'three/addons/tsl/display/LUTPostNode.js';
 */
class LUTPostNode extends Node {

	static get type() {

		return 'LUTPostNode';

	}

	/**
	 * Constructs a new 3D LUT cinema color grading node.
	 *
	 * @param {Node<vec4>} inputNode - Input color node (`vec4` or `vec3`).
	 * @param {(Data3DTexture|Texture3DNode|Object)} lutTexture - 3D LUT texture, `Texture3DNode`, `{ texture, lut }` bundle from `createFilmLUT`, or parsed `.cube` LUT descriptor.
	 * @param {Object} [options={}] - Initial LUT grading configuration.
	 * @param {(number|Node<float>)} [options.intensity=1.0] - Blend intensity in `[0, 1]` between original and LUT-graded RGB.
	 * @param {(number|Node<float>)} [options.lutSize] - Cubic 3D LUT dimension (auto-read from `lutTexture.image.width || 17`).
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.domainMin] - Lower RGB input domain bound (defaults to LUT `domainMin` or `[ 0, 0, 0 ]`).
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.domainMax] - Upper RGB input domain bound (defaults to LUT `domainMax` or `[ 1, 1, 1 ]`).
	 * @param {(number|Node<float>)} [options.inputGain=1.0] - Pre-LUT linear exposure gain multiplier.
	 * @param {boolean} [options.encodeLog=false] - Compile-time switch applying a normalized ARRI-style `log2(max(x, 1e-4))` shaper before 3D lookup for LogC `.cube` LUTs.
	 */
	constructor( inputNode, lutTexture, options = {} ) {

		super( 'vec4' );

		const opts = options || {};
		const resolved = _resolveLUTSource( lutTexture );

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isLUTPostNode = true;

		/**
		 * Input color node.
		 *
		 * @type {Node<vec4>}
		 */
		this.inputNode = nodeObject( inputNode );

		/**
		 * Backing `Data3DTexture` instance (when available).
		 *
		 * @type {?Data3DTexture}
		 */
		this.lutTexture = resolved.lutTexture;

		/**
		 * Internal `Texture3DNode` sampled during grading.
		 *
		 * @type {Texture3DNode}
		 */
		this.lutNode = resolved.lutNode;

		const defaultMin = resolved.domainMin || [ 0.0, 0.0, 0.0 ];
		const defaultMax = resolved.domainMax || [ 1.0, 1.0, 1.0 ];

		// Live LUT grading uniforms
		this.intensity = _toUniformFloat( opts.intensity, 1.0 );
		this.lutSize = _toUniformFloat( opts.lutSize, resolved.size );
		this.domainMin = _toUniformVec3( opts.domainMin, defaultMin[ 0 ], defaultMin[ 1 ], defaultMin[ 2 ] );
		this.domainMax = _toUniformVec3( opts.domainMax, defaultMax[ 0 ], defaultMax[ 1 ], defaultMax[ 2 ] );
		this.inputGain = _toUniformFloat( opts.inputGain, 1.0 );

		/**
		 * Compile-time toggle enabling ARRI-style normalized `log2` shaper encoding
		 * prior to 3D LUT sampling for LogC `.cube` LUTs.
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.encodeLog = opts.encodeLog !== undefined ? Boolean( opts.encodeLog ) : false;

	}

	/**
	 * Hot-swaps the active 3D LUT texture, lattice size, and optional domain bounds
	 * live without requiring shader recompilation.
	 *
	 * @param {(Data3DTexture|Texture3DNode|Object)} lutTexture - New 3D LUT texture, `{ texture, lut }` bundle, or parsed `.cube` LUT.
	 * @return {LUTPostNode} A reference to this node.
	 */
	setLUT( lutTexture ) {

		const resolved = _resolveLUTSource( lutTexture );

		this.lutTexture = resolved.lutTexture;

		if ( this.lutNode && resolved.lutTexture ) {

			this.lutNode.value = resolved.lutTexture;

		}

		if ( this.lutSize && this.lutSize.isUniformNode ) {

			this.lutSize.value = resolved.size;

		}

		if ( resolved.domainMin && this.domainMin && this.domainMin.isUniformNode ) {

			this.domainMin.value.set( resolved.domainMin[ 0 ], resolved.domainMin[ 1 ], resolved.domainMin[ 2 ] );

		}

		if ( resolved.domainMax && this.domainMax && this.domainMax.isUniformNode ) {

			this.domainMax.value.set( resolved.domainMax[ 0 ], resolved.domainMax[ 1 ], resolved.domainMax[ 2 ] );

		}

		return this;

	}

	/**
	 * Builds the TSL shader graph for half-texel-centered 3D LUT color grading.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 * @return {Node<vec4>} LUT-graded output color node.
	 */
	setup( builder ) {

		const inputType = this.inputNode.getNodeType( builder );
		const useLogShaper = this.encodeLog === true;

		const lutGradeFn = Fn( () => {

			const inputColor = this.inputNode;
			const baseRGB = inputType === 'vec3' ? vec3( inputColor ) : inputColor.rgb;
			const baseAlpha = inputType === 'vec3' ? float( 1.0 ) : inputColor.a;

			const gainedRGB = baseRGB.mul( this.inputGain );

			// Optional ARRI-style normalized log2 shaper spanning [-10, +6.5] EV stops (16.5-stop range)
			let shapedRGB;

			if ( useLogShaper ) {

				const safeLogBase = max( gainedRGB, vec3( 1e-4 ) );
				shapedRGB = clamp( log2( safeLogBase ).add( float( 10.0 ) ).div( float( 16.5 ) ), vec3( 0.0 ), vec3( 1.0 ) );

			} else {

				shapedRGB = gainedRGB;

			}

			// Normalize into [domainMin, domainMax] and clamp to [0, 1]
			const domainSpan = max( this.domainMax.sub( this.domainMin ), vec3( 1e-5 ) );
			const normUV = clamp( shapedRGB.sub( this.domainMin ).div( domainSpan ), vec3( 0.0 ), vec3( 1.0 ) );

			// Exact half-texel-centered 3D LUT coordinates: (uv * (size - 1) + 0.5) / size
			const safeSize = max( this.lutSize, float( 2.0 ) );
			const lutUV = normUV.mul( safeSize.sub( 1.0 ) ).add( 0.5 ).div( safeSize );

			// Explicit mip level 0 hardware trilinear 3D texture sample (safe across uniform & non-uniform flow)
			const gradedRGB = this.lutNode.sample( lutUV ).level( 0 ).rgb;
			const blendFactor = clamp( this.intensity, float( 0.0 ), float( 1.0 ) );

			return vec4( mix( baseRGB, gradedRGB, blendFactor ), baseAlpha );

		} );

		return lutGradeFn();

	}

}

/**
 * TSL factory function for creating a {@link LUTPostNode} 3D LUT cinema color grading node.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} inputNode - Input color node (`vec4` or `vec3`).
 * @param {(Data3DTexture|Texture3DNode|Object)} lutTexture - 3D LUT texture, `Texture3DNode`, `{ texture, lut }` bundle from `createFilmLUT`, or parsed `.cube` LUT descriptor.
 * @param {Object} [options={}] - Optional LUT grading parameters.
 * @return {LUTPostNode} Configured 3D LUT color grading node.
 */
export const lutGrade = ( inputNode, lutTexture, options = {} ) => nodeObject( new LUTPostNode( inputNode, lutTexture, options ) );

export { LUTPostNode };
export default LUTPostNode;
