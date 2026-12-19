import { Matrix4, Node, NodeUpdateType, Vector3 } from 'three/webgpu';
import {
	Break,
	Fn,
	If,
	Loop,
	PI,
	clamp,
	dot,
	exp,
	float,
	floor,
	fract,
	getViewPosition,
	interleavedGradientNoise,
	isBackgroundDepth,
	length,
	max,
	mix,
	nodeObject,
	normalize,
	pow,
	screenCoordinate,
	screenUV,
	select,
	uint,
	uniform,
	vec2,
	vec3,
	vec4
} from 'three/tsl';

const GOLDEN_RATIO_CONJUGATE = 0.6180339887498949;

/**
 * Normalizes a vector, color, array, or scalar into a fresh `Vector3`.
 *
 * @private
 * @param {any} value - Input value.
 * @param {number} x - Fallback X component.
 * @param {number} y - Fallback Y component.
 * @param {number} z - Fallback Z component.
 * @param {boolean} [shouldNormalize=false] - Whether to normalize the output vector.
 * @return {Vector3} Fresh `Vector3` instance.
 */
function _toVector3( value, x, y, z, shouldNormalize = false ) {

	let out;

	if ( value === undefined || value === null ) {

		out = new Vector3( x, y, z );

	} else if ( value.isVector3 ) {

		out = value.clone();

	} else if ( value.isColor ) {

		out = new Vector3( value.r, value.g, value.b );

	} else if ( Array.isArray( value ) ) {

		out = new Vector3(
			value[ 0 ] !== undefined ? value[ 0 ] : x,
			value[ 1 ] !== undefined ? value[ 1 ] : y,
			value[ 2 ] !== undefined ? value[ 2 ] : z
		);

	} else if ( typeof value === 'number' ) {

		out = new Vector3( value, value, value );

	} else {

		out = new Vector3(
			value.x !== undefined ? value.x : x,
			value.y !== undefined ? value.y : y,
			value.z !== undefined ? value.z : z
		);

	}

	if ( shouldNormalize && out.lengthSq() > 0 ) {

		out.normalize();

	}

	return out;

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
 * @param {boolean} [shouldNormalize=false] - Whether to normalize the vector.
 * @return {Node<vec3>} Uniform or passed node.
 */
function _toUniformVec3( value, x, y, z, shouldNormalize = false ) {

	if ( value && value.isNode ) return value;

	return uniform( _toVector3( value, x, y, z, shouldNormalize ) );

}

/**
 * Wraps a `Matrix4` or `Node` in a live `UniformNode<mat4>`.
 *
 * @private
 * @param {any} value - Initial matrix or existing node.
 * @param {?Matrix4} fallback - Optional fallback matrix to copy.
 * @return {Node<mat4>} Uniform or passed node.
 */
function _toUniformMat4( value, fallback = null ) {

	if ( value && value.isNode ) return value;

	const mat = new Matrix4();

	if ( value && value.isMatrix4 ) {

		mat.copy( value );

	} else if ( fallback && fallback.isMatrix4 ) {

		mat.copy( fallback );

	}

	return uniform( mat );

}

/**
 * Deterministic 3D hash returning a scalar in `[0, 1)`.
 *
 * @private
 */
const _hash3 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const q = fract( p.mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( q, q.yzx.add( vec3( 33.33 ) ) );
	q.addAssign( vec3( d ) );
	return fract( q.x.add( q.y ).mul( q.z ) );

}, { p: 'vec3', return: 'float' } );

/**
 * Smooth trilinearly interpolated 3D value noise in `[0, 1]`.
 *
 * @private
 */
const _valueNoise3 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const i = floor( p ).toConst();
	const f = fract( p ).toConst();
	const u = f.mul( f ).mul( vec3( 3.0 ).sub( f.mul( 2.0 ) ) ).toConst();

	const n000 = _hash3( i );
	const n100 = _hash3( i.add( vec3( 1.0, 0.0, 0.0 ) ) );
	const n010 = _hash3( i.add( vec3( 0.0, 1.0, 0.0 ) ) );
	const n110 = _hash3( i.add( vec3( 1.0, 1.0, 0.0 ) ) );
	const n001 = _hash3( i.add( vec3( 0.0, 0.0, 1.0 ) ) );
	const n101 = _hash3( i.add( vec3( 1.0, 0.0, 1.0 ) ) );
	const n011 = _hash3( i.add( vec3( 0.0, 1.0, 1.0 ) ) );
	const n111 = _hash3( i.add( vec3( 1.0, 1.0, 1.0 ) ) );

	const nx00 = mix( n000, n100, u.x );
	const nx10 = mix( n010, n110, u.x );
	const nx01 = mix( n001, n101, u.x );
	const nx11 = mix( n011, n111, u.x );

	const nxy0 = mix( nx00, nx10, u.y );
	const nxy1 = mix( nx01, nx11, u.y );

	return mix( nxy0, nxy1, u.z );

}, { p: 'vec3', return: 'float' } );

/**
 * Lightweight 3-octave 3D fractional Brownian motion (fBm) in `[0, 1]`.
 *
 * @private
 */
const _fbm3 = /*@__PURE__*/ Fn( ( [ pos ] ) => {

	const p = vec3( pos ).toVar();
	const sum = float( 0.0 ).toVar();
	const amp = float( 0.5 ).toVar();

	Loop( 3, () => {

		sum.addAssign( _valueNoise3( p ).mul( amp ) );
		p.mulAssign( 2.03 );
		p.addAssign( vec3( 17.1, 31.7, 13.3 ) );
		amp.mulAssign( 0.5 );

	} );

	return sum.div( 0.875 );

}, { pos: 'vec3', return: 'float' } );

/**
 * Physical Henyey-Greenstein scattering phase function.
 * Clamps anisotropy `g` to `[-0.95, 0.95]` to prevent forward-scattering singularities.
 *
 * @private
 */
const _henyeyGreenstein = /*@__PURE__*/ Fn( ( [ cosTheta, g ] ) => {

	const gClamped = clamp( g, float( - 0.95 ), float( 0.95 ) );
	const g2 = gClamped.mul( gClamped );
	const denom = max( float( 1.0 ).add( g2 ).sub( gClamped.mul( 2.0 ).mul( cosTheta ) ), float( 1e-4 ) );

	return float( 1.0 ).sub( g2 ).div( float( 4.0 ).mul( PI ).mul( pow( denom, float( 1.5 ) ) ) );

}, { cosTheta: 'float', g: 'float', return: 'float' } );

/**
 * WebGPU TSL directional-light raymarched volumetric height fog and sunbeam node.
 *
 * Reconstructs world-space rays from `screenUV` and scene depth using explicit camera
 * `invProjectionMatrix` and `worldMatrix` uniforms (safe inside both `RenderPipeline`
 * and `OfflineAccumulatorWebGPU`), performs jittered deterministic raymarching with
 * exponential height falloff, optional 3D fBm density modulation, physical Henyey-Greenstein
 * forward scattering, and energy-conserving Beer-Lambert transmittance compositing in linear HDR.
 *
 * @augments Node
 * @three_import import { volumetricFog } from 'three/addons/tsl/display/VolumetricFogNode.js';
 */
class VolumetricFogNode extends Node {

	static get type() {

		return 'VolumetricFogNode';

	}

	/**
	 * Constructs a new volumetric height fog node.
	 *
	 * @param {Node<vec4>} colorNode - Linear HDR input color node.
	 * @param {?Node} depthNode - Scene depth texture node (hardware depth `[0, 1]`) or linear view depth node.
	 * @param {?Camera} [camera=null] - Scene camera whose `projectionMatrixInverse` and `matrixWorld` drive ray reconstruction.
	 * @param {Object} [options={}] - Initial volumetric fog configuration.
	 * @param {number} [options.steps=24] - Raymarch step count (default `24`; offline renders can use `48`–`64`).
	 * @param {(number|Node<float>)} [options.baseDensity=0.025] - Base fog extinction density at `heightBase`.
	 * @param {(number|Node<float>)} [options.heightBase=0.0] - World-space Y elevation where fog density is maximal.
	 * @param {(number|Node<float>)} [options.heightFalloff=0.15] - Exponential vertical falloff rate above `heightBase`.
	 * @param {(number|Node<float>)} [options.maxDistance=80.0] - Maximum raymarch integration distance in world units.
	 * @param {(number|Node<float>)} [options.anisotropy=0.72] - Henyey-Greenstein scattering asymmetry `g` in `[-0.95, 0.95]`.
	 * @param {(Vector3|Array<number>|Node<vec3>)} [options.sunDirection] - Unit world-space direction pointing toward the sun.
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.sunColor] - Linear RGB directional sun in-scattering color.
	 * @param {(number|Node<float>)} [options.sunIntensity=1.5] - Directional sun scattering intensity multiplier.
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.ambientColor] - Linear RGB ambient skylight in-scattering color.
	 * @param {(number|Node<float>)} [options.ambientIntensity=0.25] - Ambient skylight in-scattering intensity multiplier.
	 * @param {(number|Node<float>)} [options.noiseScale=0.15] - Spatial frequency of 3D fBm density modulation.
	 * @param {(number|Node<float>)} [options.noiseStrength=0.35] - Strength of 3D fBm density modulation (`0` = pure analytic height fog).
	 * @param {(Vector3|Array<number>|Node<vec3>)} [options.windOffset] - Animated 3D noise domain offset for drifting mist.
	 * @param {(number|Node<float>)} [options.subSampleSeed=0.0] - Per-subsample temporal IGN jitter seed for offline convergence.
	 * @param {boolean} [options.enableNoise=true] - Compile-time switch to include 3D fBm noise modulation.
	 * @param {boolean} [options.isLinearDepth=false] - Set `true` when `depthNode` outputs linear view-space depth in meters rather than hardware depth `[0, 1]`.
	 * @param {(Matrix4|Node<mat4>)} [options.invProjectionMatrix] - Optional explicit inverse projection matrix uniform override.
	 * @param {(Matrix4|Node<mat4>)} [options.worldMatrix] - Optional explicit camera world matrix uniform override.
	 * @param {?Node<vec2>} [options.uvNode=null] - Optional custom screen UV node (defaults to `screenUV`).
	 */
	constructor( colorNode, depthNode, camera = null, options = {} ) {

		super( 'vec4' );

		let resolvedCamera = camera;
		let resolvedOptions = options;

		if (
			camera !== null &&
			camera !== undefined &&
			! camera.isCamera &&
			camera.projectionMatrixInverse === undefined &&
			( options === undefined || Object.keys( options ).length === 0 )
		) {

			resolvedCamera = null;
			resolvedOptions = camera;

		}

		const opts = resolvedOptions || {};

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isVolumetricFogNode = true;

		/**
		 * Linear HDR input color node.
		 *
		 * @type {Node<vec4>}
		 */
		this.colorNode = nodeObject( colorNode );

		/**
		 * Scene depth node (raw hardware depth texture or linear depth scalar).
		 *
		 * @type {?Node}
		 */
		this.depthNode = depthNode !== undefined && depthNode !== null ? nodeObject( depthNode ) : null;

		/**
		 * Scene camera tracked for ray reconstruction.
		 *
		 * @type {?Camera}
		 */
		this.camera = resolvedCamera || null;

		/**
		 * Syncs camera matrices before every render pass (supporting `OfflineAccumulatorWebGPU` sub-samples).
		 *
		 * @type {string}
		 * @default 'render'
		 */
		this.updateBeforeType = NodeUpdateType.RENDER;

		// Explicit camera matrix uniforms (independent of fullscreen quad camera)
		this.invProjectionMatrix = _toUniformMat4(
			opts.invProjectionMatrix,
			this.camera ? this.camera.projectionMatrixInverse : null
		);
		this.worldMatrix = _toUniformMat4(
			opts.worldMatrix,
			this.camera ? this.camera.matrixWorld : null
		);

		// Raymarching & height fog uniforms
		const initialSteps = opts.steps !== undefined ? Math.max( 1, Math.round( opts.steps ) ) : 24;
		this.steps = opts.steps && opts.steps.isNode ? opts.steps : uniform( initialSteps, 'uint' );
		this.baseDensity = _toUniformFloat( opts.baseDensity, 0.025 );
		this.heightBase = _toUniformFloat( opts.heightBase, 0.0 );
		this.heightFalloff = _toUniformFloat( opts.heightFalloff, 0.15 );
		this.maxDistance = _toUniformFloat( opts.maxDistance, 80.0 );

		// Physical Henyey-Greenstein directional scattering & ambient lighting uniforms
		this.anisotropy = _toUniformFloat( opts.anisotropy, 0.72 );
		this.sunDirection = _toUniformVec3( opts.sunDirection, 0.5, 0.6, 0.62, true );
		this.sunColor = _toUniformVec3( opts.sunColor, 1.0, 0.88, 0.72 );
		this.sunIntensity = _toUniformFloat( opts.sunIntensity, 1.5 );
		this.ambientColor = _toUniformVec3( opts.ambientColor, 0.4, 0.55, 0.75 );
		this.ambientIntensity = _toUniformFloat( opts.ambientIntensity, 0.25 );

		// 3D FBM density modulation & offline sub-sample jitter uniforms
		this.noiseScale = _toUniformFloat( opts.noiseScale, 0.15 );
		this.noiseStrength = _toUniformFloat( opts.noiseStrength, 0.35 );
		this.windOffset = _toUniformVec3( opts.windOffset, 0.0, 0.0, 0.0 );
		this.subSampleSeed = _toUniformFloat( opts.subSampleSeed, 0.0 );

		/**
		 * Compile-time toggle enabling 3D fBm density noise modulation.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.enableNoise = opts.enableNoise !== undefined ? Boolean( opts.enableNoise ) : true;

		/**
		 * Whether `depthNode` provides linear view-space depth in meters (`true`)
		 * or raw hardware depth buffer values in `[0, 1]` (`false`).
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.isLinearDepth = opts.isLinearDepth !== undefined ? Boolean( opts.isLinearDepth ) : false;

		/**
		 * Optional custom UV node (defaults to `screenUV`).
		 *
		 * @type {?Node<vec2>}
		 * @default null
		 */
		this.uvNode = opts.uvNode !== undefined && opts.uvNode !== null ? nodeObject( opts.uvNode ) : null;

	}

	/**
	 * Copies `projectionMatrixInverse` and `matrixWorld` from `camera` into the node's
	 * explicit matrix uniforms so ray reconstruction stays exact in post-processing passes.
	 *
	 * @param {?Camera} [camera=this.camera] - Camera to sync from.
	 * @return {VolumetricFogNode} A reference to this node.
	 */
	syncCamera( camera = this.camera ) {

		if ( camera ) {

			this.camera = camera;

			if ( this.invProjectionMatrix.isUniformNode && camera.projectionMatrixInverse ) {

				this.invProjectionMatrix.value.copy( camera.projectionMatrixInverse );

			}

			if ( this.worldMatrix.isUniformNode && camera.matrixWorld ) {

				this.worldMatrix.value.copy( camera.matrixWorld );

			}

		}

		return this;

	}

	/**
	 * Deterministically updates `subSampleSeed` for offline multi-sample convergence
	 * in `OfflineAccumulatorWebGPU`.
	 *
	 * @param {number} sampleIndex - Zero-based sub-sample index within the frame.
	 * @param {number} [frameSeed=0] - Frame or shot seed.
	 * @return {number} The applied sub-sample seed value.
	 */
	applySubSampleSeed( sampleIndex, frameSeed = 0 ) {

		const combined = ( ( sampleIndex | 0 ) + Math.imul( frameSeed | 0, 2654435761 ) ) >>> 0;
		const frac = ( combined * GOLDEN_RATIO_CONJUGATE ) % 1;
		const value = ( combined % 4096 ) + frac;

		if ( this.subSampleSeed.isUniformNode ) {

			this.subSampleSeed.value = value;

		}

		return value;

	}

	/**
	 * Synchronizes camera matrices before each render pass.
	 *
	 * @param {NodeFrame} frame - The current node frame.
	 */
	updateBefore( /* frame */ ) {

		if ( this.camera !== null ) {

			this.syncCamera( this.camera );

		}

	}

	/**
	 * Builds the TSL shader graph for raymarched directional volumetric height fog.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 * @return {Node<vec4>} Linear HDR color node with composited volumetric fog.
	 */
	setup( builder ) {

		const uvNode = this.uvNode !== null ? this.uvNode : screenUV;
		const colorType = this.colorNode.getNodeType( builder );
		const depthIsTexture = this.depthNode !== null && this.depthNode.isTextureNode === true;
		const depthType = this.depthNode !== null && ! depthIsTexture ? this.depthNode.getNodeType( builder ) : 'float';

		const fogFn = Fn( () => {

			const inputSample = ( this.uvNode !== null && this.colorNode.isTextureNode )
				? this.colorNode.sample( uvNode )
				: this.colorNode;

			const baseRGB = colorType === 'vec3' ? vec3( inputSample ) : inputSample.rgb;
			const baseAlpha = colorType === 'vec3' ? float( 1.0 ) : inputSample.a;

			// Reconstruct view-space unit ray direction using mid-frustum depth (0.5 is finite in forward, reversed, WebGPU, and WebGL depth)
			const viewRayPoint = getViewPosition( uvNode, float( 0.5 ), this.invProjectionMatrix ).toConst();
			const viewRayDir = normalize( viewRayPoint ).toConst();

			// Transform ray origin and direction into world space
			const rayOrigin = this.worldMatrix.mul( vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz.toConst();
			const rayDirWorld = normalize( this.worldMatrix.mul( vec4( viewRayDir, 0.0 ) ).xyz ).toConst();

			// Determine scene surface hit distance along the ray, capped at maxDistance
			const marchDistance = this.maxDistance.toVar();

			if ( this.depthNode !== null ) {

				let rawDepth;

				if ( depthIsTexture ) {

					rawDepth = this.depthNode.sample( uvNode ).r;

				} else if ( depthType === 'float' || depthType === 'int' || depthType === 'uint' ) {

					rawDepth = float( this.depthNode );

				} else {

					rawDepth = this.depthNode.r;

				}

				if ( this.isLinearDepth ) {

					const cosView = max( viewRayDir.z.negate(), float( 1e-4 ) );
					const hitDist = rawDepth.div( cosView );
					marchDistance.assign( clamp( hitDist, float( 0.0 ), this.maxDistance ) );

				} else {

					const safeDepth = clamp( rawDepth, float( 1e-5 ), float( 0.99999 ) );
					const hitViewPos = getViewPosition( uvNode, safeDepth, this.invProjectionMatrix );
					const hitDist = select( isBackgroundDepth( rawDepth ), this.maxDistance, length( hitViewPos ) );
					marchDistance.assign( clamp( hitDist, float( 0.0 ), this.maxDistance ) );

				}

			}

			// Physical Henyey-Greenstein directional sun scattering + ambient skylight in-scattering
			const sunDir = normalize( this.sunDirection ).toConst();
			const cosTheta = dot( rayDirWorld, sunDir ).toConst();
			const phase = _henyeyGreenstein( cosTheta, this.anisotropy ).toConst();
			const scatterLight = this.sunColor.mul( this.sunIntensity ).mul( phase )
				.add( this.ambientColor.mul( this.ambientIntensity ) ).toConst();

			// Per-pixel interleaved gradient noise + temporal subSampleSeed jitter on ray start offset
			const seedOffset = vec2(
				this.subSampleSeed.mul( 5.588238 ),
				this.subSampleSeed.mul( 5.588238 )
			);
			const jitter = interleavedGradientNoise( screenCoordinate.xy.add( seedOffset ) ).toConst();

			const stepCountFloat = max( float( this.steps ), float( 1.0 ) ).toConst();
			const stepSize = marchDistance.div( stepCountFloat ).toConst();

			const transmittance = float( 1.0 ).toVar();
			const accumLight = vec3( 0.0 ).toVar();

			If( marchDistance.greaterThan( 1e-4 ).and( this.baseDensity.greaterThan( 1e-6 ) ), () => {

				Loop( { start: uint( 0 ), end: this.steps, type: 'uint', condition: '<' }, ( { i } ) => {

					const dist = float( i ).add( jitter ).mul( stepSize );
					const samplePos = rayOrigin.add( rayDirWorld.mul( dist ) ).toConst();

					// Exponential height-based fog density
					const heightAboveBase = max( float( 0.0 ), samplePos.y.sub( this.heightBase ) );
					const heightFactor = exp( heightAboveBase.mul( this.heightFalloff ).negate() );
					const density = this.baseDensity.mul( heightFactor ).toVar();

					// Optional animated 3D FBM noise density modulation
					if ( this.enableNoise ) {

						If( this.noiseStrength.greaterThan( 0.001 ), () => {

							const noiseCoord = samplePos.mul( this.noiseScale ).add( this.windOffset );
							const fbmVal = _fbm3( noiseCoord );
							const noiseMod = clamp( mix( float( 1.0 ), fbmVal.mul( 2.0 ), this.noiseStrength ), float( 0.0 ), float( 2.0 ) );
							density.mulAssign( noiseMod );

						} );

					}

					// Energy-conserving Beer-Lambert step integration
					const stepOpticalDepth = density.mul( stepSize );
					const stepTransmittance = exp( stepOpticalDepth.negate() );
					const stepInScatter = scatterLight.mul( float( 1.0 ).sub( stepTransmittance ) );

					accumLight.addAssign( transmittance.mul( stepInScatter ) );
					transmittance.mulAssign( stepTransmittance );

					If( transmittance.lessThan( 0.002 ), () => {

						Break();

					} );

				} );

			} );

			// Beer-Lambert linear HDR composition over scene color
			const composited = baseRGB.mul( transmittance ).add( accumLight );

			return vec4( composited, baseAlpha );

		} );

		return fogFn();

	}

}

export default VolumetricFogNode;
export { VolumetricFogNode };

/**
 * TSL helper function for creating a {@link VolumetricFogNode} directional-light
 * raymarched volumetric height fog and sunbeams node.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} colorNode - Linear HDR input color node.
 * @param {?Node} depthNode - Scene depth texture node or linear view depth node.
 * @param {?Camera} [camera=null] - Scene camera used to reconstruct world-space view rays.
 * @param {Object} [options={}] - Volumetric fog configuration options.
 * @return {VolumetricFogNode} The volumetric fog node.
 */
export const volumetricFog = ( colorNode, depthNode, camera = null, options = {} ) => new VolumetricFogNode( colorNode, depthNode, camera, options );
