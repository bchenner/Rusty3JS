import { Node, Vector2 } from 'three/webgpu';
import {
	Fn,
	abs,
	clamp,
	convertToTexture,
	depthToViewZ,
	exp,
	float,
	fract,
	max,
	mix,
	nodeObject,
	rand,
	reference,
	screenSize,
	uniform,
	uv,
	vec2,
	vec3,
	vec4
} from 'three/tsl';

const _TAP_OFFSETS = [ - 1.0, - 0.55, - 0.22, 0.0, 0.22, 0.55, 1.0 ];
const _TAP_WIDTHS = [ 0.45, 0.39, 0.275, 0.22, 0.275, 0.39, 0.45 ];
const _INV_SQRT_2PI = 1.0 / Math.sqrt( 2.0 * Math.PI );

/**
 * Evaluates a normalized 1D sum-of-Gaussians diffusion profile over a single channel.
 *
 * @private
 * @param {Array<{weight: number, sigma: number}>} terms - Gaussian lobe definitions.
 * @return {Array<number>} 7 normalized tap weights summing to 1.0.
 */
function _fitChannelWeights( terms ) {

	const raw = new Array( _TAP_OFFSETS.length );
	let sum = 0.0;

	for ( let i = 0; i < _TAP_OFFSETS.length; i ++ ) {

		const x = _TAP_OFFSETS[ i ];
		let val = 0.0;

		for ( let t = 0; t < terms.length; t ++ ) {

			const { weight, sigma } = terms[ t ];
			const invSigma = 1.0 / Math.max( sigma, 1e-4 );
			const z = x * invSigma;
			val += weight * _INV_SQRT_2PI * invSigma * Math.exp( - 0.5 * z * z );

		}

		raw[ i ] = val * _TAP_WIDTHS[ i ];
		sum += raw[ i ];

	}

	const invSum = sum > 0.0 ? 1.0 / sum : 1.0;

	for ( let i = 0; i < raw.length; i ++ ) {

		raw[ i ] *= invSum;

	}

	return raw;

}

/**
 * Constructs a frozen 7-tap separable SSS profile from per-channel Gaussian sums.
 *
 * @private
 * @param {string} name - Profile identifier.
 * @param {Array<number>} falloff - Relative RGB scattering falloff distances.
 * @param {number} sssWidth - Default world-space scattering width.
 * @param {Array<{weight: number, sigma: number}>} termsR - Red channel Gaussian lobes.
 * @param {Array<{weight: number, sigma: number}>} termsG - Green channel Gaussian lobes.
 * @param {Array<{weight: number, sigma: number}>} termsB - Blue channel Gaussian lobes.
 * @return {Object} Frozen profile definition.
 */
function _createProfile( name, falloff, sssWidth, termsR, termsG, termsB ) {

	const wR = _fitChannelWeights( termsR );
	const wG = _fitChannelWeights( termsG );
	const wB = _fitChannelWeights( termsB );

	const kernel = _TAP_OFFSETS.map( ( offset, i ) => Object.freeze( {
		offset,
		weight: Object.freeze( [ wR[ i ], wG[ i ], wB[ i ] ] )
	} ) );

	return Object.freeze( {
		name,
		falloff: Object.freeze( [ falloff[ 0 ], falloff[ 1 ], falloff[ 2 ] ] ),
		sssWidth,
		kernel: Object.freeze( kernel )
	} );

}

/**
 * Computes a normalized 7-tap separable Gaussian-sum SSS kernel for an arbitrary RGB falloff vector.
 *
 * @param {(Array<number>|Vector3)} [falloff=[1.0, 0.45, 0.22]] - Per-channel relative scattering distances.
 * @param {(Array<number>|Vector3)} [strength=[1.0, 1.0, 1.0]] - Per-channel scattering blend strength in `[0, 1]`.
 * @return {Array<{offset: number, weight: Array<number>}>} 7 symmetric taps whose RGB weights each sum to `1.0`.
 */
function computeSeparableSSSKernel( falloff = [ 1.0, 0.45, 0.22 ], strength = [ 1.0, 1.0, 1.0 ] ) {

	const fR = Math.max( Array.isArray( falloff ) ? falloff[ 0 ] : falloff.x, 0.05 );
	const fG = Math.max( Array.isArray( falloff ) ? falloff[ 1 ] : falloff.y, 0.05 );
	const fB = Math.max( Array.isArray( falloff ) ? falloff[ 2 ] : falloff.z, 0.05 );

	const sR = Math.min( Math.max( Array.isArray( strength ) ? strength[ 0 ] : strength.x, 0.0 ), 1.0 );
	const sG = Math.min( Math.max( Array.isArray( strength ) ? strength[ 1 ] : strength.y, 0.0 ), 1.0 );
	const sB = Math.min( Math.max( Array.isArray( strength ) ? strength[ 2 ] : strength.z, 0.0 ), 1.0 );

	const makeTerms = ( f ) => [
		{ weight: 0.25, sigma: 0.14 * f },
		{ weight: 0.45, sigma: 0.42 * f },
		{ weight: 0.30, sigma: 0.95 * f }
	];

	const rawR = _fitChannelWeights( makeTerms( fR ) );
	const rawG = _fitChannelWeights( makeTerms( fG ) );
	const rawB = _fitChannelWeights( makeTerms( fB ) );

	const blendCenter = ( arr, s ) => arr.map( ( w, i ) => ( i === 3 ? ( 1.0 - s ) + s * w : s * w ) );

	const wR = blendCenter( rawR, sR );
	const wG = blendCenter( rawG, sG );
	const wB = blendCenter( rawB, sB );

	return _TAP_OFFSETS.map( ( offset, i ) => ( {
		offset,
		weight: [ wR[ i ], wG[ i ], wB[ i ] ]
	} ) );

}

/**
 * Physically fitted 7-tap separable Gaussian-sum subsurface scattering diffusion profiles
 * following Jimenez et al. (2015), *Separable Subsurface Scattering*.
 *
 * Every profile contains 7 symmetric taps whose weights sum to `1.0` per RGB channel.
 *
 * @type {Object<string, {name: string, falloff: Array<number>, sssWidth: number, kernel: Array<{offset: number, weight: Array<number>}>}>}
 */
const SSS_PROFILES = Object.freeze( {

	SKIN: _createProfile(
		'SKIN',
		[ 1.0, 0.37, 0.18 ],
		0.018,
		[
			{ weight: 0.24, sigma: 0.18 },
			{ weight: 0.42, sigma: 0.48 },
			{ weight: 0.34, sigma: 1.05 }
		],
		[
			{ weight: 0.48, sigma: 0.12 },
			{ weight: 0.38, sigma: 0.32 },
			{ weight: 0.14, sigma: 0.62 }
		],
		[
			{ weight: 0.72, sigma: 0.09 },
			{ weight: 0.24, sigma: 0.22 },
			{ weight: 0.04, sigma: 0.42 }
		]
	),

	MARBLE: _createProfile(
		'MARBLE',
		[ 0.85, 0.78, 0.68 ],
		0.024,
		[
			{ weight: 0.28, sigma: 0.20 },
			{ weight: 0.44, sigma: 0.56 },
			{ weight: 0.28, sigma: 0.96 }
		],
		[
			{ weight: 0.30, sigma: 0.18 },
			{ weight: 0.44, sigma: 0.50 },
			{ weight: 0.26, sigma: 0.88 }
		],
		[
			{ weight: 0.34, sigma: 0.16 },
			{ weight: 0.42, sigma: 0.44 },
			{ weight: 0.24, sigma: 0.78 }
		]
	),

	WAX: _createProfile(
		'WAX',
		[ 1.0, 0.62, 0.20 ],
		0.028,
		[
			{ weight: 0.20, sigma: 0.18 },
			{ weight: 0.45, sigma: 0.54 },
			{ weight: 0.35, sigma: 1.05 }
		],
		[
			{ weight: 0.34, sigma: 0.15 },
			{ weight: 0.44, sigma: 0.44 },
			{ weight: 0.22, sigma: 0.78 }
		],
		[
			{ weight: 0.74, sigma: 0.09 },
			{ weight: 0.22, sigma: 0.23 },
			{ weight: 0.04, sigma: 0.42 }
		]
	),

	JADE: _createProfile(
		'JADE',
		[ 0.22, 1.0, 0.52 ],
		0.025,
		[
			{ weight: 0.70, sigma: 0.09 },
			{ weight: 0.24, sigma: 0.24 },
			{ weight: 0.06, sigma: 0.44 }
		],
		[
			{ weight: 0.20, sigma: 0.19 },
			{ weight: 0.44, sigma: 0.55 },
			{ weight: 0.36, sigma: 1.08 }
		],
		[
			{ weight: 0.44, sigma: 0.14 },
			{ weight: 0.40, sigma: 0.38 },
			{ weight: 0.16, sigma: 0.68 }
		]
	),

	FOLIAGE: _createProfile(
		'FOLIAGE',
		[ 0.55, 1.0, 0.14 ],
		0.020,
		[
			{ weight: 0.38, sigma: 0.15 },
			{ weight: 0.42, sigma: 0.42 },
			{ weight: 0.20, sigma: 0.76 }
		],
		[
			{ weight: 0.22, sigma: 0.18 },
			{ weight: 0.44, sigma: 0.52 },
			{ weight: 0.34, sigma: 1.00 }
		],
		[
			{ weight: 0.84, sigma: 0.08 },
			{ weight: 0.14, sigma: 0.19 },
			{ weight: 0.02, sigma: 0.34 }
		]
	)

} );

/**
 * Wraps a scalar or `Node` in a live `UniformNode<float>`.
 *
 * @private
 * @param {any} value - Scalar or existing node.
 * @param {number} fallback - Default value.
 * @return {Node<float>} Uniform or passed node.
 */
function _toUniformFloat( value, fallback ) {

	if ( value && value.isNode ) return value;

	return uniform( value !== undefined ? value : fallback );

}

/**
 * Wraps a 2D vector, array, or `Node` in a live `UniformNode<vec2>`.
 *
 * @private
 * @param {any} value - Vector2, array, object, or existing node.
 * @return {?Node<vec2>} Uniform/node or `null`.
 */
function _toDirectionNode( value ) {

	if ( value === undefined || value === null ) return null;
	if ( value.isNode ) return value;
	if ( value.isVector2 ) return uniform( value.clone() );
	if ( Array.isArray( value ) ) return uniform( new Vector2( value[ 0 ] ?? 1, value[ 1 ] ?? 0 ) );

	return uniform( new Vector2( value.x ?? 1, value.y ?? 0 ) );

}

/**
 * Resolves a profile name or custom profile object into a valid 7-tap profile.
 *
 * @private
 * @param {(string|Object)} [profile='SKIN'] - Profile preset name or custom profile.
 * @return {Object} Resolved profile object containing a 7-tap `kernel`.
 */
function _resolveProfile( profile ) {

	if ( typeof profile === 'string' ) {

		const key = profile.toUpperCase();

		if ( SSS_PROFILES[ key ] !== undefined ) return SSS_PROFILES[ key ];

	}

	if ( profile && Array.isArray( profile.kernel ) && profile.kernel.length === 7 ) {

		return profile;

	}

	return SSS_PROFILES.SKIN;

}

/**
 * Post-processing node implementing Jimenez et al. (2015) Separable Subsurface Scattering
 * in WebGPU TSL.
 *
 * Performs depth-aware bilateral 7-tap screen-space diffusion scaled inversely with linear depth
 * (`sssWidth / max(linearDepth, 0.01)`) and attenuated across depth discontinuities via
 * `followSurface` so light never bleeds across foreground/background silhouettes.
 *
 * - Omit `options.direction` to run a full 2-pass separable filter (horizontal followed by vertical
 *   via `convertToTexture`).
 * - Pass `options.direction` (e.g. `[ 1, 0 ]` or `[ 0, 1 ]`) to run a single 1D directional pass
 *   for custom `RenderPipeline` composition.
 *
 * @augments Node
 * @three_import import { separableSSS, SSS_PROFILES } from 'three/addons/tsl/display/SeparableSSSNode.js';
 */
class SeparableSSSNode extends Node {

	static get type() {

		return 'SeparableSSSNode';

	}

	/**
	 * Constructs a new separable subsurface scattering node.
	 *
	 * @param {Node<vec4>} colorNode - Input radiance / diffuse color node.
	 * @param {Node<float>} depthNode - Input depth texture or linear depth node.
	 * @param {Object} [options={}] - Configuration options.
	 * @param {(string|Object)} [options.profile='SKIN'] - Key in `SSS_PROFILES` or custom 7-tap profile object.
	 * @param {(number|Node<float>)} [options.sssWidth] - Screen-space world-scaled scatter width (defaults to profile's `sssWidth`).
	 * @param {(number|Node<float>)} [options.strength=1.0] - Overall SSS blend strength in `[0, 1]`.
	 * @param {(number|Node<float>)} [options.followSurface=1.0] - Depth-discontinuity rejection factor to prevent silhouette bleeding.
	 * @param {?Node} [options.strengthMaskNode=null] - Optional per-pixel SSS mask (`0` = crisp eyes/hair/armor, `1` = full SSS).
	 * @param {(number|Node<float>)} [options.subSampleSeed=0.0] - Optional deterministic sub-sample jitter seed for offline SSAA convergence.
	 * @param {(number|Node<float>)} [options.jitterStrength=0.25] - Jitter amplitude fraction applied when `subSampleSeed` is non-zero.
	 * @param {?(Vector2|Array<number>|Node<vec2>)} [options.direction=null] - Optional 1D blur axis; when `null`, executes both horizontal and vertical passes.
	 * @param {?Camera} [options.camera=null] - Optional scene camera used to linearize hardware depth buffers.
	 * @param {boolean} [options.isLinearDepth=false] - Set `true` if `depthNode` already stores linear depth values.
	 * @param {?Node<vec2>} [options.uvNode=null] - Optional custom UV node.
	 */
	constructor( colorNode, depthNode, options = {} ) {

		super( 'vec4' );

		const opts = options || {};
		const resolvedProfile = _resolveProfile( opts.profile );

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isSeparableSSSNode = true;

		/**
		 * Input color texture node.
		 *
		 * @type {TextureNode}
		 */
		this.colorNode = convertToTexture( nodeObject( colorNode ) );

		/**
		 * Input depth texture node.
		 *
		 * @type {TextureNode}
		 */
		this.depthNode = convertToTexture( nodeObject( depthNode ) );

		/**
		 * Active 7-tap diffusion profile.
		 *
		 * @type {Object}
		 */
		this.profile = resolvedProfile;

		/**
		 * Scattering width scaled inversely with linear depth.
		 *
		 * @type {Node<float>}
		 */
		this.sssWidth = _toUniformFloat( opts.sssWidth, resolvedProfile.sssWidth );

		/**
		 * Overall SSS blend strength.
		 *
		 * @type {Node<float>}
		 */
		this.strength = _toUniformFloat( opts.strength, 1.0 );

		/**
		 * Depth-discontinuity bilateral rejection factor.
		 *
		 * @type {Node<float>}
		 */
		this.followSurface = _toUniformFloat( opts.followSurface, 1.0 );

		/**
		 * Deterministic jitter seed for offline multi-sample convergence.
		 *
		 * @type {Node<float>}
		 */
		this.subSampleSeed = _toUniformFloat( opts.subSampleSeed, 0.0 );

		/**
		 * Stochastic tap offset jitter fraction applied when `subSampleSeed` is non-zero.
		 *
		 * @type {Node<float>}
		 */
		this.jitterStrength = _toUniformFloat( opts.jitterStrength, 0.25 );

		/**
		 * Optional per-pixel strength mask node (texture or scalar node).
		 *
		 * @type {?Node}
		 * @default null
		 */
		this.strengthMaskNode = opts.strengthMaskNode !== undefined && opts.strengthMaskNode !== null
			? nodeObject( opts.strengthMaskNode )
			: null;

		/**
		 * Optional single-pass blur direction. When `null`, both horizontal and vertical passes run.
		 *
		 * @type {?Node<vec2>}
		 * @default null
		 */
		this.directionNode = _toDirectionNode( opts.direction );

		/**
		 * Whether this node automatically executes both horizontal and vertical passes.
		 *
		 * @type {boolean}
		 * @readonly
		 */
		this.twoPass = this.directionNode === null;

		/**
		 * Scene camera used to linearize hardware depth buffers when available.
		 *
		 * @type {?Camera}
		 * @default null
		 */
		this.camera = opts.camera || ( depthNode && depthNode.passNode ? depthNode.passNode.camera : null );

		/**
		 * Whether `depthNode` already stores linear depth values.
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.isLinearDepth = opts.isLinearDepth === true || this.camera === null;

		/**
		 * Optional custom UV node.
		 *
		 * @type {?Node<vec2>}
		 * @default null
		 */
		this.uvNode = opts.uvNode !== undefined && opts.uvNode !== null ? nodeObject( opts.uvNode ) : null;

		/**
		 * Intermediate horizontal pass RTT node allocated during two-pass `setup()`.
		 *
		 * @private
		 * @type {?RTTNode}
		 */
		this._horizontalRTT = null;

	}

	/**
	 * Builds a single 1D directional depth-aware bilateral SSS pass in TSL.
	 *
	 * @private
	 * @param {TextureNode} sourceColorTex - Color texture to filter.
	 * @param {TextureNode} depthTex - Depth texture.
	 * @param {Node<vec2>} dirNode - Normalized 1D blur axis.
	 * @param {number} passJitterBias - Constant offset distinguishing horizontal vs vertical jitter decorrelation.
	 * @return {Node<vec4>} Filtered color node.
	 */
	_buildDirectionalPass( sourceColorTex, depthTex, dirNode, passJitterBias ) {

		const uvNode = this.uvNode !== null ? this.uvNode : ( sourceColorTex.uvNode || uv() );
		const kernel = this.profile.kernel;
		const useCameraDepth = this.isLinearDepth === false && this.camera !== null;
		const cameraNear = useCameraDepth ? reference( 'near', 'float', this.camera ) : null;
		const cameraFar = useCameraDepth ? reference( 'far', 'float', this.camera ) : null;
		const maskNode = this.strengthMaskNode;
		const maskIsTexture = maskNode !== null && ( maskNode.isTextureNode === true || maskNode.isSampleNode === true );

		const sampleLinearDepth = ( sampleUv ) => {

			const rawDepth = depthTex.sample( sampleUv ).r;

			if ( useCameraDepth ) {

				return depthToViewZ( rawDepth, cameraNear, cameraFar, this.camera ).negate();

			}

			return rawDepth;

		};

		const sssPassFn = Fn( () => {

			const centerColor = sourceColorTex.sample( uvNode ).toVar();
			const centerDepth = max( sampleLinearDepth( uvNode ), float( 0.01 ) ).toVar();

			const centerMask = ( maskNode !== null
				? clamp( maskIsTexture ? maskNode.sample( uvNode ).r : float( maskNode ), 0.0, 1.0 )
				: float( 1.0 )
			).toVar();

			const effectiveStrength = clamp( this.strength.mul( centerMask ), 0.0, 1.0 );

			// Aspect-correct 1D step scaled inversely with linear depth: sssWidth / max(linearDepth, 0.01)
			const aspect = screenSize.y.div( max( screenSize.x, float( 1.0 ) ) );
			const radius = this.sssWidth.mul( effectiveStrength ).div( centerDepth );
			const stepDir = vec2( dirNode.x.mul( aspect ), dirNode.y ).mul( radius ).toVar();

			// Optional deterministic sub-sample jitter for offline SSAA convergence
			const seedActive = clamp( abs( this.subSampleSeed ).mul( 1e6 ), 0.0, 1.0 );
			const seedVec = vec2(
				fract( this.subSampleSeed.add( passJitterBias ).mul( 0.6180339 ) ),
				fract( this.subSampleSeed.add( passJitterBias ).mul( 0.3819660 ) )
			);
			const jitterOffset = rand( uvNode.add( seedVec ) ).mul( 2.0 ).sub( 1.0 ).mul( this.jitterStrength ).mul( seedActive );

			// Inverse squared depth tolerance scaled by followSurface
			const invDepthScale = this.followSurface.div( max( this.sssWidth, float( 1e-4 ) ) );
			const invDepthScaleSq = invDepthScale.mul( invDepthScale ).toVar();

			// Center tap (index 3, offset 0)
			const centerTap = kernel[ 3 ];
			const centerWeight = vec3( centerTap.weight[ 0 ], centerTap.weight[ 1 ], centerTap.weight[ 2 ] );
			const accum = centerColor.rgb.mul( centerWeight ).toVar();

			// Accumulate symmetric off-center taps with depth-discontinuity & mask protection
			for ( let i = 0; i < kernel.length; i ++ ) {

				if ( i === 3 ) continue;

				const tap = kernel[ i ];
				const tapWeight = vec3( tap.weight[ 0 ], tap.weight[ 1 ], tap.weight[ 2 ] );
				const offsetScalar = float( tap.offset ).add( jitterOffset.mul( Math.abs( tap.offset ) * 0.35 ) );
				const sampleUv = clamp( uvNode.add( stepDir.mul( offsetScalar ) ), vec2( 0.0 ), vec2( 1.0 ) );

				const sampleColor = sourceColorTex.sample( sampleUv );
				const sampleDepth = max( sampleLinearDepth( sampleUv ), float( 0.01 ) );

				const depthDelta = abs( sampleDepth.sub( centerDepth ) );
				const depthWeight = exp( depthDelta.mul( depthDelta ).mul( invDepthScaleSq ).negate() );

				let validity = depthWeight;

				if ( maskIsTexture ) {

					const neighborMask = clamp( maskNode.sample( sampleUv ).r, 0.0, 1.0 );
					validity = validity.mul( neighborMask );

				}

				// Blend rejected samples back to centerColor to preserve energy & prevent silhouette bleeding
				const safeSample = mix( centerColor.rgb, sampleColor.rgb, validity );
				accum.addAssign( safeSample.mul( tapWeight ) );

			}

			const finalRgb = mix( centerColor.rgb, accum, effectiveStrength );

			return vec4( finalRgb, centerColor.a );

		} );

		return sssPassFn();

	}

	/**
	 * Builds the TSL shader graph for the separable subsurface scattering effect.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 * @return {Node<vec4>} Subsurface-scattered color node.
	 */
	setup( /* builder */ ) {

		if ( this.directionNode !== null ) {

			return this._buildDirectionalPass( this.colorNode, this.depthNode, this.directionNode, 0.0 );

		}

		// Two-pass separable diffusion: horizontal -> intermediate RTT -> vertical
		const horizontalPass = this._buildDirectionalPass( this.colorNode, this.depthNode, vec2( 1.0, 0.0 ), 0.0 );
		this._horizontalRTT = convertToTexture( horizontalPass );

		return this._buildDirectionalPass( this._horizontalRTT, this.depthNode, vec2( 0.0, 1.0 ), 13.37 );

	}

	/**
	 * Frees internal resources allocated by two-pass filtering.
	 */
	dispose() {

		if ( this._horizontalRTT !== null ) {

			this._horizontalRTT.dispose();
			this._horizontalRTT = null;

		}

		super.dispose();

	}

}

export default SeparableSSSNode;
export { SeparableSSSNode, SSS_PROFILES, computeSeparableSSSKernel };

/**
 * TSL function for creating a Jimenez 2015 {@link SeparableSSSNode} subsurface scattering filter.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} colorNode - Input color/radiance node.
 * @param {Node<float>} depthNode - Input depth texture or linear depth node.
 * @param {Object} [options={}] - Configuration options (see {@link SeparableSSSNode}).
 * @return {SeparableSSSNode} The separable SSS post-processing node.
 */
export const separableSSS = ( colorNode, depthNode, options = {} ) => new SeparableSSSNode( colorNode, depthNode, options );
