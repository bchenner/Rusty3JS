import { Color, Node, Vector2, Vector3 } from 'three/webgpu';
import {
	Fn,
	Loop,
	clamp,
	convertToTexture,
	dot,
	float,
	int,
	interleavedGradientNoise,
	length,
	max,
	min,
	nodeObject,
	screenCoordinate,
	screenUV,
	smoothstep,
	uniform,
	vec2,
	vec3,
	vec4
} from 'three/tsl';

const _GOLDEN_RATIO_CONJUGATE = 0.6180339887498949;
const _LUMA_WEIGHTS = /*@__PURE__*/ vec3( 0.2126, 0.7152, 0.0722 );

// Module-scoped scratch vectors for zero-GC per-frame sun projection
const _sunWorldPos = /*@__PURE__*/ new Vector3();
const _sunDir = /*@__PURE__*/ new Vector3();
const _camPos = /*@__PURE__*/ new Vector3();
const _camForward = /*@__PURE__*/ new Vector3();
const _ndc = /*@__PURE__*/ new Vector3();

/**
 * Hermite smoothstep interpolation on `[ edge0, edge1 ]`.
 *
 * @private
 * @param {number} edge0 - Lower threshold.
 * @param {number} edge1 - Upper threshold.
 * @param {number} x - Input value.
 * @return {number} Smoothly interpolated factor in `[ 0, 1 ]`.
 */
function _smoothstep( edge0, edge1, x ) {

	const t = Math.min( 1.0, Math.max( 0.0, ( x - edge0 ) / ( edge1 - edge0 ) ) );
	return t * t * ( 3.0 - 2.0 * t );

}

/**
 * Normalizes a 2-component vector, array, or scalar into a fresh `Vector2`.
 *
 * @private
 * @param {any} value - Input value.
 * @param {number} x - Fallback X component.
 * @param {number} y - Fallback Y component.
 * @return {Vector2} Fresh `Vector2` instance.
 */
function _toVector2( value, x, y ) {

	if ( value === undefined || value === null ) return new Vector2( x, y );
	if ( value.isVector2 ) return value.clone();

	if ( Array.isArray( value ) ) {

		return new Vector2(
			value[ 0 ] !== undefined ? value[ 0 ] : x,
			value[ 1 ] !== undefined ? value[ 1 ] : y
		);

	}

	if ( typeof value === 'number' ) return new Vector2( value, value );

	return new Vector2(
		value.x !== undefined ? value.x : x,
		value.y !== undefined ? value.y : y
	);

}

/**
 * Normalizes a 3-component vector, color, CSS string, array, or scalar into a fresh `Vector3`.
 *
 * @private
 * @param {any} value - Input value.
 * @param {number} x - Fallback X / R component.
 * @param {number} y - Fallback Y / G component.
 * @param {number} z - Fallback Z / B component.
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
 * Reads a `Vector3`, array `[ x, y, z ]`, or `{ x, y, z }` object into `target` with zero allocations.
 *
 * @private
 * @param {(Vector3|Array<number>|Object)} source - Input 3D vector-like value.
 * @param {Vector3} target - Destination vector mutated in place.
 * @return {boolean} `true` if valid finite components were written.
 */
function _readVec3Into( source, target ) {

	let x, y, z;

	if ( source.isVector3 ) {

		x = source.x;
		y = source.y;
		z = source.z;

	} else if ( Array.isArray( source ) ) {

		x = source[ 0 ];
		y = source[ 1 ];
		z = source[ 2 ];

	} else {

		x = source.x;
		y = source.y;
		z = source.z;

	}

	if ( ! Number.isFinite( x ) || ! Number.isFinite( y ) || ! Number.isFinite( z ) ) {

		return false;

	}

	target.set( x, y, z );
	return true;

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
 * Wraps a 2-component value or existing `Node` in a live `UniformNode<vec2>`.
 *
 * @private
 * @param {any} value - Initial value or node.
 * @param {number} x - Default X component.
 * @param {number} y - Default Y component.
 * @return {Node<vec2>} Uniform or passed node.
 */
function _toUniformVec2( value, x, y ) {

	if ( value && value.isNode ) return value;

	return uniform( _toVector2( value, x, y ) );

}

/**
 * Wraps a 3-component value or existing `Node` in a live `UniformNode<vec3>`.
 *
 * @private
 * @param {any} value - Initial value or node.
 * @param {number} x - Default X / R component.
 * @param {number} y - Default Y / G component.
 * @param {number} z - Default Z / B component.
 * @return {Node<vec3>} Uniform or passed node.
 */
function _toUniformVec3( value, x, y, z ) {

	if ( value && value.isNode ) return value;

	return uniform( _toVector3( value, x, y, z ) );

}

/**
 * Fast WebGPU TSL Screen-Space Radial Crepuscular God-Rays / Volumetric Sun-Shafts node.
 *
 * Implements Mitchell (GPU Gems 3, Ch. 13) radial light-scattering with depth-buffer
 * occlusion masking so foreground geometry casts crisp crepuscular shadows, per-pixel
 * Interleaved Gradient Noise (IGN) temporal dithering for offline MRQ sub-sample convergence,
 * and pure multiplicative exponential decay (`illuminationDecay *= decay`) with zero `pow()` calls.
 *
 * Designed for linear-HDR composition prior to tone mapping (`AgXToneMapping`).
 *
 * @augments Node
 * @three_import import { sunShafts, ScreenSpaceSunShaftsNode } from 'three/addons/tsl/display/ScreenSpaceSunShaftsNode.js';
 */
class ScreenSpaceSunShaftsNode extends Node {

	static get type() {

		return 'ScreenSpaceSunShaftsNode';

	}

	/**
	 * Constructs a new screen-space radial god-rays / sun-shafts node.
	 *
	 * @param {Node<vec4>} colorNode - Linear HDR input color node (texture or arbitrary upstream TSL graph).
	 * @param {?Node} depthNode - Scene depth texture node (or `PassNode` / scalar depth node) used for occlusion masking.
	 * @param {Object} [options={}] - Sun-shaft optical and raymarch configuration.
	 * @param {(Vector2|Array<number>|Node<vec2>)} [options.lightScreenPos] - Projected sun/emitter position in screen UV `[0, 1]^2` (default `[ 0.5, 0.72 ]`).
	 * @param {(number|Node<float>)} [options.density=0.92] - Radial raymarch density controlling shaft reach toward the light source.
	 * @param {(number|Node<float>)} [options.decay=0.94] - Per-step multiplicative illumination decay factor in `[ 0, 1 ]`.
	 * @param {(number|Node<float>)} [options.weight=0.36] - Per-shaft scattering weight multiplier (defaults to `0.24` when `subtle` is `true`).
	 * @param {(number|Node<float>)} [options.exposure=0.55] - Overall additive god-ray exposure scale (defaults to `0.30` when `subtle` is `true`).
	 * @param {(number|Node<float>)} [options.maxRadiance=3.0] - Per-tap HDR radiance cap so solar disks create atmospheric shafts without blowing out the sky white.
	 * @param {boolean} [options.subtle=false] - When `true`, uses restrained atmospheric defaults (`weight = 0.24`, `exposure = 0.30`) unless explicitly overridden.
	 * @param {(number|Node<float>)} [options.depthThreshold=0.996] - Hardware depth cutoff above which sky/emitters transmit unoccluded rays.
	 * @param {(Vector3|Color|Array<number>|string|Node<vec3>)} [options.shaftTint] - Linear RGB tint applied to accumulated light shafts (default `[ 1.0, 0.88, 0.68 ]`).
	 * @param {(number|Node<float>)} [options.visibility=1.0] - Global visibility fade in `[ 0, 1 ]` (automatically driven to `0` when sun is behind camera via `syncSunFromWorld`).
	 * @param {(number|Node<float>)} [options.jitterSeed=0.0] - Deterministic temporal IGN jitter seed for offline multi-sample convergence.
	 * @param {number} [options.samples=24] - Compile-time radial march tap count clamped to `[ 8, 48 ]`.
	 * @param {?Node<vec2>} [options.uvNode=null] - Optional custom screen UV node (defaults to `screenUV`).
	 */
	constructor( colorNode, depthNode, options = {} ) {

		super( 'vec4' );

		const opts = options || {};

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isScreenSpaceSunShaftsNode = true;

		/**
		 * Linear HDR input color node.
		 *
		 * @type {Node<vec4>}
		 */
		this.colorNode = nodeObject( colorNode );

		/**
		 * Scene depth node used to mask foreground occluders from sky/emitter sources.
		 *
		 * @type {?Node}
		 */
		let resolvedDepth = depthNode !== undefined && depthNode !== null ? nodeObject( depthNode ) : null;

		if ( resolvedDepth && resolvedDepth.isPassNode === true && typeof resolvedDepth.getTextureNode === 'function' ) {

			resolvedDepth = resolvedDepth.getTextureNode( 'depth' );

		}

		this.depthNode = resolvedDepth;

		const isSubtle = opts.subtle === true;

		// Live uniforms
		this.lightScreenPos = _toUniformVec2( opts.lightScreenPos, 0.5, 0.72 );
		this.density = _toUniformFloat( opts.density, 0.92 );
		this.decay = _toUniformFloat( opts.decay, 0.94 );
		this.weight = _toUniformFloat( opts.weight, isSubtle ? 0.24 : 0.36 );
		this.exposure = _toUniformFloat( opts.exposure, isSubtle ? 0.30 : 0.55 );
		this.maxRadiance = _toUniformFloat( opts.maxRadiance, 3.0 );
		this.depthThreshold = _toUniformFloat( opts.depthThreshold, 0.996 );
		this.shaftTint = _toUniformVec3( opts.shaftTint, 1.0, 0.88, 0.68 );
		this.visibility = _toUniformFloat( opts.visibility, 1.0 );
		this.jitterSeed = _toUniformFloat( opts.jitterSeed, 0.0 );

		/**
		 * Compile-time radial raymarch sample count clamped to `[ 8, 48 ]`.
		 *
		 * @type {number}
		 * @default 24
		 */
		const rawSamples = opts.samples !== undefined ? Math.round( Number( opts.samples ) ) : 24;
		this.samples = Math.min( 48, Math.max( 8, Number.isFinite( rawSamples ) ? rawSamples : 24 ) );

		/**
		 * Optional custom UV node (defaults to `screenUV`).
		 *
		 * @type {?Node<vec2>}
		 * @default null
		 */
		this.uvNode = opts.uvNode !== undefined && opts.uvNode !== null ? nodeObject( opts.uvNode ) : null;

	}

	/**
	 * Projects a 3D world-space sun direction (or local window/emitter world position) through
	 * `camera` into WebGPU `screenUV` coordinates `[ 0, 1 ]^2` and updates `lightScreenPos` and
	 * `visibility` with zero heap allocations.
	 *
	 * Smoothly fades `visibility` to `0` as the light moves behind the camera
	 * (`dot( sunDir, camForward ) <= 0`) or far outside the viewport frustum.
	 *
	 * @param {(Vector3|Array<number>|Object)} sunWorldDirOrPos - World-space direction toward the sun (`isDirection = true`) or 3D emitter world position (`isDirection = false`).
	 * @param {Camera} camera - Active scene camera.
	 * @param {boolean} [isDirection=true] - `true` when `sunWorldDirOrPos` is a directional vector toward the sun, `false` when it is a 3D world position.
	 * @return {ScreenSpaceSunShaftsNode} A reference to this node.
	 */
	syncSunFromWorld( sunWorldDirOrPos, camera, isDirection = true ) {

		if ( ! sunWorldDirOrPos || ! camera ) return this;

		if ( typeof camera.updateMatrixWorld === 'function' ) {

			camera.updateMatrixWorld();

		}

		camera.getWorldPosition( _camPos );
		camera.getWorldDirection( _camForward );

		if ( isDirection ) {

			if ( ! _readVec3Into( sunWorldDirOrPos, _sunDir ) || _sunDir.lengthSq() <= 1e-12 ) {

				if ( this.visibility.isUniformNode ) this.visibility.value = 0.0;
				return this;

			}

			_sunDir.normalize();

			const near = typeof camera.near === 'number' && camera.near > 0 ? camera.near : 0.1;
			const far = typeof camera.far === 'number' && camera.far > near ? camera.far : 1000.0;
			const projDist = Math.max( near * 2.0, Math.min( far * 0.5, 1000.0 ) );

			_sunWorldPos.copy( _camPos ).addScaledVector( _sunDir, projDist );

		} else {

			if ( ! _readVec3Into( sunWorldDirOrPos, _sunWorldPos ) ) {

				if ( this.visibility.isUniformNode ) this.visibility.value = 0.0;
				return this;

			}

			_sunDir.copy( _sunWorldPos ).sub( _camPos );

			if ( _sunDir.lengthSq() <= 1e-12 ) {

				if ( this.lightScreenPos.isUniformNode ) this.lightScreenPos.value.set( 0.5, 0.5 );
				if ( this.visibility.isUniformNode ) this.visibility.value = 1.0;
				return this;

			}

			_sunDir.normalize();

		}

		const facing = _sunDir.dot( _camForward );

		if ( facing <= 1e-4 ) {

			if ( this.visibility.isUniformNode ) this.visibility.value = 0.0;
			return this;

		}

		_ndc.copy( _sunWorldPos ).project( camera );

		if ( ! Number.isFinite( _ndc.x ) || ! Number.isFinite( _ndc.y ) ) {

			if ( this.visibility.isUniformNode ) this.visibility.value = 0.0;
			return this;

		}

		// Map Three.js NDC ([-1, 1], +Y up) into TSL screenUV ([0, 1], +Y down)
		const rawU = _ndc.x * 0.5 + 0.5;
		const rawV = 0.5 - _ndc.y * 0.5;

		const u = Math.max( - 2.0, Math.min( 3.0, rawU ) );
		const v = Math.max( - 2.0, Math.min( 3.0, rawV ) );

		const facingFade = _smoothstep( 0.0, 0.25, facing );
		const offCenter = Math.hypot( rawU - 0.5, rawV - 0.5 );
		const edgeFade = 1.0 - _smoothstep( 0.85, 1.85, offCenter );
		const vis = facingFade * edgeFade;

		if ( this.lightScreenPos.isUniformNode ) {

			this.lightScreenPos.value.set( u, v );

		}

		if ( this.visibility.isUniformNode ) {

			this.visibility.value = vis;

		}

		return this;

	}

	/**
	 * Deterministically updates `jitterSeed` for smooth offline multi-sample convergence
	 * inside `OfflineAccumulatorWebGPU` / Movie Render Queue pipelines.
	 *
	 * @param {number} sampleIndex - Zero-based sub-sample index within the frame.
	 * @param {number} [frameIndex=0] - Frame or shot index used to decorrelate noise across frames.
	 * @return {number} The applied deterministic jitter seed value.
	 */
	applySubSampleSeed( sampleIndex, frameIndex = 0 ) {

		const combined = ( ( sampleIndex | 0 ) + Math.imul( frameIndex | 0, 2654435761 ) ) >>> 0;
		const frac = ( combined * _GOLDEN_RATIO_CONJUGATE ) % 1;
		const value = ( combined % 4096 ) + frac;

		if ( this.jitterSeed && this.jitterSeed.isUniformNode ) {

			this.jitterSeed.value = value;

		}

		return value;

	}

	/**
	 * Builds the TSL shader graph for screen-space radial crepuscular sun-shafts.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 * @return {Node<vec4>} Linear HDR color node with additive depth-masked crepuscular shafts.
	 */
	setup( builder ) {

		const colorTex = convertToTexture( this.colorNode );
		const uvNode = this.uvNode !== null ? this.uvNode : screenUV;
		const depthIsTexture = this.depthNode !== null && ( this.depthNode.isTextureNode === true || this.depthNode.isSampleNode === true );
		const depthType = this.depthNode !== null && ! depthIsTexture ? this.depthNode.getNodeType( builder ) : 'float';
		const isReversedDepth = Boolean( builder && builder.renderer && builder.renderer.reversedDepthBuffer === true );
		const sampleCount = this.samples;

		const readScalarDepth = () => {

			if ( depthType === 'float' || depthType === 'int' || depthType === 'uint' ) {

				return float( this.depthNode );

			}

			return this.depthNode.r;

		};

		const sunShaftsFn = Fn( () => {

			const baseColor = colorTex.sample( uvNode );
			const baseRGB = max( baseColor.rgb, vec3( 0.0 ) );

			// Radial vector from current screen pixel toward projected sun/emitter position
			const toLight = this.lightScreenPos.sub( uvNode ).toConst();
			const distToLight = length( toLight ).toConst();
			const clampedSpan = min( distToLight, float( 1.35 ) );
			const marchDir = toLight.div( max( distToLight, float( 1e-4 ) ) ).toConst();
			const stepVec = marchDir.mul( clampedSpan ).mul( max( this.density, float( 0.0 ) ) ).div( float( sampleCount ) ).toConst();

			// Per-pixel Interleaved Gradient Noise (IGN) with temporal sub-sample seed offset
			const seedOffset = vec2(
				this.jitterSeed.mul( 5.588238 ),
				this.jitterSeed.mul( 7.318941 )
			);
			const jitter = interleavedGradientNoise( screenCoordinate.xy.add( seedOffset ) ).toConst();

			const marchUV = uvNode.add( stepVec.mul( jitter ) ).toVar();
			const safeDecay = clamp( this.decay, float( 0.0 ), float( 1.0 ) ).toConst();
			const illuminationDecay = float( 1.0 ).toVar();
			const decaySum = float( 0.0 ).toVar();
			const accumShafts = vec3( 0.0 ).toVar();

			// Precompute strictly ordered depth-occlusion smoothstep thresholds
			const stdThresh = clamp( this.depthThreshold, float( 0.001 ), float( 1.0 ) ).toConst();
			const revThresh = clamp( float( 1.0 ).sub( this.depthThreshold ), float( 0.0 ), float( 0.999 ) ).toConst();

			Loop( { start: int( 0 ), end: int( sampleCount ), type: 'int', condition: '<' }, () => {

				const clampedUV = clamp( marchUV, vec2( 0.0 ), vec2( 1.0 ) );

				// Strictly ordered smoothstep(low < high) UV bounds feather to avoid border streaking
				const inX = smoothstep( float( 0.0 ), float( 0.02 ), marchUV.x )
					.mul( float( 1.0 ).sub( smoothstep( float( 0.98 ), float( 1.0 ), marchUV.x ) ) );
				const inY = smoothstep( float( 0.0 ), float( 0.02 ), marchUV.y )
					.mul( float( 1.0 ).sub( smoothstep( float( 0.98 ), float( 1.0 ), marchUV.y ) ) );
				const inBounds = inX.mul( inY );

				const safeMaxRad = max( this.maxRadiance, float( 0.1 ) );
				const tapRGB = min( max( colorTex.sample( clampedUV ).rgb, vec3( 0.0 ) ), vec3( safeMaxRad ) );

				let skyMask;

				if ( this.depthNode !== null ) {

					const tapDepth = depthIsTexture ? this.depthNode.sample( clampedUV ).r : readScalarDepth();

					skyMask = isReversedDepth
						? float( 1.0 ).sub( smoothstep( revThresh, revThresh.add( 0.001 ), tapDepth ) )
						: smoothstep( stdThresh.sub( 0.001 ), stdThresh, tapDepth );

				} else {

					const tapLuma = dot( tapRGB, _LUMA_WEIGHTS );
					skyMask = smoothstep( float( 0.25 ), float( 1.0 ), tapLuma );

				}

				// Pure multiplicative exponential decay (zero pow() calls)
				const sampleWeight = skyMask.mul( inBounds ).mul( illuminationDecay );
				accumShafts.addAssign( tapRGB.mul( sampleWeight ) );
				decaySum.addAssign( illuminationDecay );

				illuminationDecay.mulAssign( safeDecay );
				marchUV.addAssign( stepVec );

			} );

			const normalizedShafts = accumShafts.div( max( decaySum, float( 1e-4 ) ) );
			const safeVis = clamp( this.visibility, float( 0.0 ), float( 1.0 ) );
			const radialAtten = float( 1.0 ).div( float( 1.0 ).add( distToLight.mul( distToLight ).mul( 1.5 ) ) );
			const shaftScale = max( this.weight, float( 0.0 ) ).mul( max( this.exposure, float( 0.0 ) ) ).mul( safeVis ).mul( radialAtten );
			const godRaysRaw = max( normalizedShafts.mul( this.shaftTint ).mul( shaftScale ), vec3( 0.0 ) );
			const godRays = godRaysRaw.div( vec3( 1.0 ).add( godRaysRaw.mul( 0.55 ) ) );

			return vec4( baseRGB.add( godRays ), baseColor.a );

		} );

		return sunShaftsFn();

	}

}

/**
 * TSL factory function for creating a {@link ScreenSpaceSunShaftsNode} screen-space
 * radial crepuscular god-rays / volumetric sun-shafts node.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} colorNode - Linear HDR input color node.
 * @param {?Node} depthNode - Scene depth texture node (or `PassNode` / scalar depth node).
 * @param {Object} [options={}] - Optional god-ray optical and raymarch parameters.
 * @return {ScreenSpaceSunShaftsNode} Configured screen-space sun-shafts node.
 */
export const sunShafts = ( colorNode, depthNode, options = {} ) => nodeObject( new ScreenSpaceSunShaftsNode( colorNode, depthNode, options ) );

export { ScreenSpaceSunShaftsNode };
export default ScreenSpaceSunShaftsNode;
