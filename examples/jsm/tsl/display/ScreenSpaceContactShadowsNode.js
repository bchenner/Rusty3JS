import {
	Color,
	Matrix4,
	Node,
	NodeUpdateType,
	Vector2,
	Vector3
} from 'three/webgpu';
import {
	Fn,
	If,
	Loop,
	clamp,
	cross,
	dFdx,
	dFdy,
	dot,
	float,
	floor,
	getViewPosition,
	int,
	max,
	mix,
	nodeObject,
	nodeProxy,
	normalize,
	perspectiveDepthToViewZ,
	screenUV,
	select,
	smoothstep,
	texture,
	uniform,
	vec2,
	vec3,
	vec4
} from 'three/tsl';
import {
	createSTBNTexture,
	interleavedGradientNoise,
	sampleSTBN
} from './BlueNoiseSTBN.js';
import { sampleNoise } from '../utils/SampleNoise.js';

// Module-scoped scratch vectors for zero-GC per-frame light synchronization
const _v1 = /*@__PURE__*/ new Vector3();
const _v2 = /*@__PURE__*/ new Vector3();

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

	} else if ( typeof value === 'string' ) {

		const c = new Color( value );
		out = new Vector3( c.r, c.g, c.b );

	} else {

		out = new Vector3(
			value.x !== undefined ? value.x : x,
			value.y !== undefined ? value.y : y,
			value.z !== undefined ? value.z : z
		);

	}

	if ( shouldNormalize && out.lengthSq() > 1e-12 ) {

		out.normalize();

	}

	return out;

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
 * @param {number} x - Default X component.
 * @param {number} y - Default Y component.
 * @param {number} z - Default Z component.
 * @param {boolean} [shouldNormalize=false] - Whether to normalize the initial vector.
 * @return {Node<vec3>} Uniform or passed node.
 */
function _toUniformVec3( value, x, y, z, shouldNormalize = false ) {

	if ( value && value.isNode ) return value;

	return uniform( _toVector3( value, x, y, z, shouldNormalize ) );

}

/**
 * Wraps a `Matrix4` or existing `Node` in a live `UniformNode<mat4>`.
 *
 * @private
 * @param {any} value - Explicit matrix or node override.
 * @param {?Matrix4} [fallback=null] - Fallback matrix to copy.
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
 * UE5-style WebGPU TSL Screen-Space Contact Shadows (`SSCS`) post-processing node.
 *
 * Reconstructs view-space surface positions from hardware scene depth (`[0, 1]` WebGPU NDC,
 * standard or reversed depth buffer), transforms the world-space key light direction into
 * view space, and performs short-range jittered screen-space ray marching using either
 * 3D Spatiotemporal Blue Noise (`BlueNoiseSTBN`) or analytical Interleaved Gradient Noise (`IGN`).
 *
 * Captures fine millimeter-to-centimeter grounding shadows (eyelids, feet on floor,
 * architectural moldings, prop contact seams) that coarse shadow maps miss, with slab
 * `thickness` rejection, screen-edge vignette fade, camera distance attenuation, and
 * cool ambient `shadowColor` floor preservation. Emits zero `pow()` calls.
 *
 * @augments Node
 * @three_import import { contactShadows, ScreenSpaceContactShadowsNode } from 'three/addons/tsl/display/ScreenSpaceContactShadowsNode.js';
 */
class ScreenSpaceContactShadowsNode extends Node {

	static get type() {

		return 'ScreenSpaceContactShadowsNode';

	}

	/**
	 * Constructs a new screen-space contact shadows node.
	 *
	 * Supports both 4-argument `( colorNode, depthNode, camera, options )` and 3-argument
	 * `( colorNode, depthNode, options )` call signatures.
	 *
	 * @param {Node<vec4>} colorNode - Linear HDR input color node or texture.
	 * @param {?Node} depthNode - Scene depth texture node, `PassNode`, or hardware depth node.
	 * @param {?(Camera|Object)} [camera=null] - Scene camera (or plain options object in 3-arg form).
	 * @param {Object} [options={}] - Contact shadow parameters.
	 * @param {number} [options.steps=16] - Compile-time raymarch step count clamped to `[ 4, 32 ]`.
	 * @param {(Vector3|Array<number>|Node<vec3>)} [options.lightDirection] - World-space unit direction toward the key light (default `[ 0.45, 0.78, 0.42 ]`).
	 * @param {(number|Node<float>)} [options.maxDistance=0.35] - Maximum view-space raymarch length in meters.
	 * @param {(number|Node<float>)} [options.thickness=0.06] - Surface slab thickness in meters to avoid false occlusion behind thin props.
	 * @param {(number|Node<float>)} [options.bias=0.008] - Depth self-intersection bias in meters.
	 * @param {(number|Node<float>)} [options.intensity=0.78] - Shadow darkening strength in `[ 0, 1 ]`.
	 * @param {(number|Node<float>)} [options.fadeDistance=18.0] - Camera view-space distance in meters where contact shadows fade out.
	 * @param {(number|Node<float>)} [options.softness=0.35] - Penumbra slab softness factor.
	 * @param {(Vector3|Color|Array<number>|string|Node<vec3>)} [options.shadowColor] - Cool ambient shadow floor RGB (default `[ 0.04, 0.05, 0.08 ]`).
	 * @param {(number|Node<float>)} [options.frameIndex=0] - Frame / sub-sample index driving STBN or IGN temporal jitter.
	 * @param {boolean} [options.useSTBN=true] - Use 3D Spatiotemporal Blue Noise when `true`, or analytical IGN fallback when `false`.
	 * @param {?Data3DTexture} [options.stbnTexture=null] - Optional explicit STBN 3D texture override.
	 * @param {(Vector2|Array<number>|Node<vec2>)} [options.resolution] - Target render resolution in pixels (default `[ 1920, 1080 ]`).
	 * @param {(Matrix4|Node<mat4>)} [options.projectionMatrix] - Optional explicit camera projection matrix override.
	 * @param {(Matrix4|Node<mat4>)} [options.inverseProjectionMatrix] - Optional explicit inverse projection matrix override.
	 * @param {(Matrix4|Node<mat4>)} [options.viewMatrix] - Optional explicit camera view matrix override.
	 * @param {(number|Node<float>)} [options.cameraNear] - Camera near clipping plane in meters.
	 * @param {(number|Node<float>)} [options.cameraFar] - Camera far clipping plane in meters.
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
			camera.projectionMatrix === undefined &&
			camera.projectionMatrixInverse === undefined &&
			camera.matrixWorldInverse === undefined &&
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
		this.isScreenSpaceContactShadowsNode = true;

		/**
		 * Linear HDR input color node.
		 *
		 * @type {Node<vec4>}
		 */
		this.colorNode = ( colorNode && colorNode.isTexture === true && ! colorNode.isNode )
			? texture( colorNode )
			: nodeObject( colorNode );

		/**
		 * Scene depth node (hardware depth texture or depth scalar).
		 *
		 * @type {?Node}
		 */
		let resolvedDepth = null;

		if ( depthNode !== undefined && depthNode !== null ) {

			if ( depthNode.isPassNode === true && typeof depthNode.getTextureNode === 'function' ) {

				resolvedDepth = depthNode.getTextureNode( 'depth' );

			} else if ( depthNode.isTexture === true && ! depthNode.isNode ) {

				resolvedDepth = texture( depthNode );

			} else {

				resolvedDepth = nodeObject( depthNode );

			}

		}

		this.depthNode = resolvedDepth;

		/**
		 * Scene camera tracked for view-space reconstruction and projection.
		 *
		 * @type {?Camera}
		 */
		this.camera = resolvedCamera || null;

		if ( this.camera !== null && typeof this.camera.updateMatrixWorld === 'function' ) {

			this.camera.updateMatrixWorld();

		}

		/**
		 * Syncs camera matrices before every render pass.
		 *
		 * @type {string}
		 * @default 'render'
		 */
		this.updateBeforeType = NodeUpdateType.RENDER;

		/**
		 * Compile-time raymarch step count clamped to `[ 4, 32 ]`.
		 *
		 * @type {number}
		 * @default 16
		 */
		const rawSteps = opts.steps !== undefined ? Math.round( Number( opts.steps ) ) : 16;
		this.steps = Math.min( 32, Math.max( 4, Number.isFinite( rawSteps ) ? rawSteps : 16 ) );

		/**
		 * Compile-time switch selecting 3D Spatiotemporal Blue Noise (`true`) or analytical IGN (`false`).
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.useSTBN = opts.useSTBN !== undefined ? Boolean( opts.useSTBN ) : true;

		/**
		 * Backing 3D STBN texture when `useSTBN` is enabled.
		 *
		 * @type {?Data3DTexture}
		 */
		this.stbnTexture = this.useSTBN
			? ( opts.stbnTexture !== undefined && opts.stbnTexture !== null ? opts.stbnTexture : createSTBNTexture() )
			: null;

		/**
		 * Optional custom UV node (defaults to `screenUV`).
		 *
		 * @type {?Node<vec2>}
		 * @default null
		 */
		this.uvNode = opts.uvNode !== undefined && opts.uvNode !== null ? nodeObject( opts.uvNode ) : null;

		// Live contact-shadow artistic & physical uniforms
		this.lightDirection = _toUniformVec3( opts.lightDirection, 0.45, 0.78, 0.42, true );
		this.maxDistance = _toUniformFloat( opts.maxDistance, 0.35 );
		this.thickness = _toUniformFloat( opts.thickness, 0.06 );
		this.bias = _toUniformFloat( opts.bias, 0.008 );
		this.intensity = _toUniformFloat( opts.intensity, 0.78 );
		this.fadeDistance = _toUniformFloat( opts.fadeDistance, 18.0 );
		this.softness = _toUniformFloat( opts.softness, 0.35 );
		this.shadowColor = _toUniformVec3( opts.shadowColor, 0.04, 0.05, 0.08, false );
		this.frameIndex = _toUniformFloat( opts.frameIndex, 0.0 );

		// Live camera matrix & resolution uniforms
		const defaultNear = this.camera && typeof this.camera.near === 'number' ? this.camera.near : 0.1;
		const defaultFar = this.camera && typeof this.camera.far === 'number' ? this.camera.far : 200.0;

		this.projectionMatrix = _toUniformMat4(
			opts.projectionMatrix,
			this.camera ? this.camera.projectionMatrix : null
		);
		this.inverseProjectionMatrix = _toUniformMat4(
			opts.inverseProjectionMatrix,
			this.camera ? this.camera.projectionMatrixInverse : null
		);
		this.viewMatrix = _toUniformMat4(
			opts.viewMatrix,
			this.camera ? this.camera.matrixWorldInverse : null
		);
		this.cameraNear = _toUniformFloat( opts.cameraNear, defaultNear );
		this.cameraFar = _toUniformFloat( opts.cameraFar, defaultFar );
		this.resolution = _toUniformVec2( opts.resolution, 1920.0, 1080.0 );

	}

	/**
	 * Copies projection, inverse projection, view matrix, and clipping planes from `camera`
	 * into live uniforms without shader recompilation.
	 *
	 * @param {?Camera} [camera=this.camera] - Camera to sync from.
	 * @return {ScreenSpaceContactShadowsNode} A reference to this node.
	 */
	syncCamera( camera = this.camera ) {

		if ( ! camera ) return this;

		this.camera = camera;

		if ( typeof camera.updateMatrixWorld === 'function' ) {

			camera.updateMatrixWorld();

		}

		if ( this.projectionMatrix.isUniformNode && camera.projectionMatrix ) {

			this.projectionMatrix.value.copy( camera.projectionMatrix );

		}

		if ( this.inverseProjectionMatrix.isUniformNode && camera.projectionMatrixInverse ) {

			this.inverseProjectionMatrix.value.copy( camera.projectionMatrixInverse );

		}

		if ( this.viewMatrix.isUniformNode && camera.matrixWorldInverse ) {

			this.viewMatrix.value.copy( camera.matrixWorldInverse );

		}

		if ( this.cameraNear.isUniformNode && typeof camera.near === 'number' && Number.isFinite( camera.near ) ) {

			this.cameraNear.value = camera.near;

		}

		if ( this.cameraFar.isUniformNode && typeof camera.far === 'number' && Number.isFinite( camera.far ) ) {

			this.cameraFar.value = camera.far;

		}

		return this;

	}

	/**
	 * Synchronizes `lightDirection` (normalized world-space vector pointing TOWARD the light)
	 * from a `DirectionalLight`, `SpotLight`, `AreaLightShadowRig`, `StudioLightRig`, or `Vector3`
	 * with zero heap allocations.
	 *
	 * @param {?(Object|Vector3|Array<number>)} light - Key light, shadow rig, or world-space direction vector.
	 * @return {ScreenSpaceContactShadowsNode} A reference to this node.
	 */
	syncLight( light ) {

		if ( ! light || ! this.lightDirection.isUniformNode ) return this;

		// StudioLightRig wrapper -> forward to primary shadow-casting keyLight
		if ( light.isStudioLightRig === true && light.keyLight ) {

			return this.syncLight( light.keyLight );

		}

		// AreaLightShadowRig -> direction from shadowLight.target toward shadowLight origin
		if ( light.isAreaLightShadowRig === true || ( light.shadowLight && light.areaLight ) ) {

			if ( typeof light.updateMatrixWorld === 'function' ) {

				light.updateMatrixWorld( true );

			}

			const rigLight = light.shadowLight;
			rigLight.getWorldPosition( _v1 );
			rigLight.target.getWorldPosition( _v2 );
			_v1.sub( _v2 );

			if ( _v1.lengthSq() > 1e-12 ) {

				this.lightDirection.value.copy( _v1.normalize() );

			}

			return this;

		}

		// DirectionalLight, SpotLight, or any targeted Object3D light
		if ( light.isDirectionalLight === true || light.isSpotLight === true || light.isLight === true ) {

			if ( typeof light.updateMatrixWorld === 'function' ) {

				light.updateMatrixWorld( true );

			}

			if ( typeof light.getWorldPosition === 'function' ) {

				light.getWorldPosition( _v1 );

			} else if ( light.position ) {

				_v1.copy( light.position );

			} else {

				return this;

			}

			if ( light.target ) {

				if ( typeof light.target.updateMatrixWorld === 'function' ) {

					light.target.updateMatrixWorld( true );

				}

				if ( typeof light.target.getWorldPosition === 'function' ) {

					light.target.getWorldPosition( _v2 );

				} else if ( light.target.position ) {

					_v2.copy( light.target.position );

				} else {

					_v2.set( 0, 0, 0 );

				}

				_v1.sub( _v2 );

			}

			if ( _v1.lengthSq() > 1e-12 ) {

				this.lightDirection.value.copy( _v1.normalize() );

			}

			return this;

		}

		// Direct Vector3, numeric array [ x, y, z ], or plain { x, y, z }
		if ( light.isVector3 === true ) {

			_v1.copy( light );

		} else if ( Array.isArray( light ) ) {

			_v1.set( Number( light[ 0 ] ), Number( light[ 1 ] ), Number( light[ 2 ] ) );

		} else if ( typeof light.x === 'number' && typeof light.y === 'number' && typeof light.z === 'number' ) {

			_v1.set( light.x, light.y, light.z );

		} else {

			return this;

		}

		if (
			Number.isFinite( _v1.x ) &&
			Number.isFinite( _v1.y ) &&
			Number.isFinite( _v1.z ) &&
			_v1.lengthSq() > 1e-12
		) {

			this.lightDirection.value.copy( _v1.normalize() );

		}

		return this;

	}

	/**
	 * Updates the live `frameIndex` uniform driving STBN / IGN temporal ray jitter.
	 *
	 * @param {number} frameIndex - Current frame or offline sub-sample index.
	 * @return {ScreenSpaceContactShadowsNode} A reference to this node.
	 */
	setFrame( frameIndex ) {

		if ( this.frameIndex.isUniformNode ) {

			this.frameIndex.value = Number.isFinite( frameIndex ) ? frameIndex : 0.0;

		}

		return this;

	}

	/**
	 * Synchronizes camera matrices before each render pass.
	 *
	 * @param {NodeFrame} frame - Current node frame.
	 */
	updateBefore( /* frame */ ) {

		if ( this.camera !== null ) {

			this.syncCamera( this.camera );

		}

	}

	/**
	 * Builds the TSL shader graph for UE5-style screen-space contact shadows.
	 *
	 * @param {NodeBuilder} builder - Current node builder.
	 * @return {Node<vec4>} Contact-shadowed linear HDR color node.
	 */
	setup( builder ) {

		const uvNode = this.uvNode !== null ? this.uvNode : screenUV;
		const colorType = this.colorNode.getNodeType( builder );

		if ( this.depthNode === null ) {

			const passThroughFn = Fn( () => {

				const inputSample = ( this.uvNode !== null && this.colorNode.isTextureNode )
					? this.colorNode.sample( uvNode ).level( 0 )
					: this.colorNode;

				const baseRGB = colorType === 'vec3' ? vec3( inputSample ) : inputSample.rgb;
				const baseAlpha = colorType === 'vec3' ? float( 1.0 ) : inputSample.a;

				return vec4( baseRGB, baseAlpha );

			} );

			return passThroughFn();

		}

		const depthIsTexture = this.depthNode.isTextureNode === true || this.depthNode.isSampleNode === true;
		const depthValueIsDepthTex = depthIsTexture && Boolean( this.depthNode.value && this.depthNode.value.isDepthTexture === true );
		const depthType = ! depthIsTexture ? this.depthNode.getNodeType( builder ) : ( depthValueIsDepthTex ? 'float' : 'vec4' );
		const isReversedDepth = Boolean( builder && builder.renderer && builder.renderer.reversedDepthBuffer === true );
		const stepCount = this.steps;
		const useSTBN = this.useSTBN;

		const sampleRawDepth = ( sampleUV ) => {

			if ( depthIsTexture ) {

				const sampled = this.depthNode.sample( sampleUV ).level( 0 );
				return depthValueIsDepthTex ? float( sampled ) : sampled.r;

			}

			if ( depthType === 'float' || depthType === 'int' || depthType === 'uint' ) {

				return float( this.depthNode );

			}

			return this.depthNode.r;

		};

		const contactShadowsFn = Fn( () => {

			const inputSample = ( this.uvNode !== null && this.colorNode.isTextureNode )
				? this.colorNode.sample( uvNode ).level( 0 )
				: this.colorNode;

			const baseRGB = colorType === 'vec3' ? vec3( inputSample ) : inputSample.rgb;
			const baseAlpha = colorType === 'vec3' ? float( 1.0 ) : inputSample.a;

			const centerDepth = sampleRawDepth( uvNode ).toConst();
			const isSky = isReversedDepth
				? centerDepth.lessThanEqual( float( 0.0001 ) )
				: centerDepth.greaterThanEqual( float( 0.9999 ) );

			const occlusion = float( 0.0 ).toVar();
			const distFade = float( 0.0 ).toVar();

			// Reconstruct camera-facing view-space geometric normal via screen-space derivatives
			// (computed unconditionally outside control flow so GPU 2x2 quad derivatives stay valid!)
			const safeCenterDepth = clamp( centerDepth, float( 1e-5 ), float( 0.99999 ) );
			const viewPos = getViewPosition( uvNode, safeCenterDepth, this.inverseProjectionMatrix ).toConst();
			const dPdx = dFdx( viewPos ).toConst();
			const dPdy = dFdy( viewPos ).toConst();
			const rawCross = cross( dPdx, dPdy ).toConst();
			const crossLenSq = dot( rawCross, rawCross ).toConst();
			// The limit follows the pixel size: a fixed one turned the facing check off in close-ups and at 4K
			const hasValidNormal = crossLenSq.greaterThan( dot( dPdx, dPdx ).mul( dot( dPdy, dPdy ) ).mul( float( 1e-12 ) ) );
			const unitCross = select( hasValidNormal, normalize( rawCross ), vec3( 0.0, 0.0, 1.0 ) );
			// Orient geometric normal toward the camera (dot(N, -viewPos) > 0 => dot(N, viewPos) < 0)
			const surfViewNormal = select( dot( unitCross, viewPos ).lessThan( float( 0.0 ) ), unitCross, unitCross.negate() ).toConst();

			If( isSky.not().and( this.intensity.greaterThan( float( 0.001 ) ) ), () => {

				// Smooth distance fade-out from camera
				const safeFadeDist = max( this.fadeDistance, float( 0.01 ) ).toConst();
				const viewDist = max( viewPos.z.negate(), float( 0.0 ) );
				distFade.assign( float( 1.0 ).sub( smoothstep( safeFadeDist.mul( 0.7 ), safeFadeDist, viewDist ) ) );

				// Transform world-space direction TOWARD key light into view space (rotation only, w = 0)
				const viewLightDir = normalize(
					this.viewMatrix.mul( vec4( normalize( this.lightDirection ), 0.0 ) ).xyz
				).toConst();

				// Guard surfaces facing away from the light (prevents entire back-lit walls from self-darkening
				// and creating bright inverse halos around foreground silhouettes!)
				const ndotl = dot( surfViewNormal, viewLightDir ).toConst();
				const facingMask = select( hasValidNormal, smoothstep( float( 0.02 ), float( 0.20 ), ndotl ), float( 1.0 ) ).toConst();
				distFade.assign( distFade.mul( facingMask ) );

				If( distFade.greaterThan( float( 0.001 ) ), () => {

					// Blue noise or analytical IGN fallback for each pixel, moved on by the golden ratio for each sample
					const pixelNoise = useSTBN
						? sampleSTBN( uvNode, 0, {
							resolution: this.resolution,
							texture: this.stbnTexture
						} ).r
						: interleavedGradientNoise( floor( uvNode.mul( this.resolution ) ) );

					const jitter = sampleNoise( this.frameIndex, pixelNoise ).toConst();

					const invSteps = float( 1.0 / stepCount );
					const stepLen = max( this.maxDistance, float( 1e-4 ) ).mul( invSteps ).toConst();
					const safeNear = max( this.cameraNear, float( 1e-4 ) ).toConst();
					const safeFar = max( this.cameraFar, safeNear.add( 0.01 ) ).toConst();

					// Slope-scaled bias prevents grazing surface self-shadow acne while preserving crisp seam contact
					const slopeBias = float( 1.0 ).sub( clamp( ndotl, float( 0.0 ), float( 1.0 ) ) ).mul( 0.022 );
					const safeBias = max( this.bias, float( 0.0 ) ).add( slopeBias ).toConst();
					const safeThickness = max( this.thickness, safeBias.add( 1e-3 ) ).toConst();
					const slabWidth = max( safeThickness.sub( safeBias ), float( 1e-3 ) ).toConst();
					const softHalf = clamp(
						this.softness.mul( slabWidth ).mul( 0.5 ),
						float( 1e-4 ),
						slabWidth.mul( 0.45 )
					).toConst();
					const farFadeStart = safeThickness.sub( softHalf ).toConst();

					Loop( { start: int( 0 ), end: int( stepCount ), type: 'int', condition: '<' }, ( { i } ) => {

						const stepIdx = float( i ).add( jitter ).toConst();
						const stepFrac = clamp( stepIdx.mul( invSteps ), float( 0.0 ), float( 1.0 ) );
						const sampleViewPos = viewPos.add( viewLightDir.mul( stepIdx.mul( stepLen ) ) ).toConst();

						// Project view-space sample to WebGPU screen UV
						const clipPos = this.projectionMatrix.mul( vec4( sampleViewPos, 1.0 ) ).toConst();
						const safeW = max( clipPos.w, float( 1e-4 ) );
						const ndcXY = clipPos.xy.div( safeW );
						const sampleUV = vec2(
							ndcXY.x.mul( 0.5 ).add( 0.5 ),
							float( 0.5 ).sub( ndcXY.y.mul( 0.5 ) )
						).toConst();

						const clampedUV = clamp( sampleUV, vec2( 0.0 ), vec2( 1.0 ) );
						const sampledDepth = sampleRawDepth( clampedUV ).toConst();
						const sampledIsSky = isReversedDepth
							? sampledDepth.lessThanEqual( float( 0.0001 ) )
							: sampledDepth.greaterThanEqual( float( 0.9999 ) );

						// Compare linear view-space depth in meters so bias & thickness remain scale-invariant
						const safeSampledDepth = clamp( sampledDepth, float( 0.0 ), float( 1.0 ) );
						const sampledLinearZ = perspectiveDepthToViewZ( safeSampledDepth, safeNear, safeFar ).negate();
						const rayLinearZ = sampleViewPos.z.negate();
						const depthDelta = rayLinearZ.sub( sampledLinearZ ).toConst();

						const hitNear = smoothstep( safeBias, safeBias.add( softHalf ), depthDelta );
						const hitFar = float( 1.0 ).sub( smoothstep( farFadeStart, safeThickness, depthDelta ) );
						const rayFade = float( 1.0 ).sub( smoothstep( float( 0.65 ), float( 1.0 ), stepFrac ) );

						// Screen-edge vignette fade avoids abrupt border cutoffs
						const edgeX = smoothstep( float( 0.0 ), float( 0.08 ), sampleUV.x )
							.mul( float( 1.0 ).sub( smoothstep( float( 0.92 ), float( 1.0 ), sampleUV.x ) ) );
						const edgeY = smoothstep( float( 0.0 ), float( 0.08 ), sampleUV.y )
							.mul( float( 1.0 ).sub( smoothstep( float( 0.92 ), float( 1.0 ), sampleUV.y ) ) );
						const edgeFade = edgeX.mul( edgeY );

						const validSample = select(
							sampledIsSky.or( clipPos.w.lessThanEqual( float( 1e-4 ) ) ),
							float( 0.0 ),
							float( 1.0 )
						);

						const stepOcc = hitNear.mul( hitFar ).mul( rayFade ).mul( edgeFade ).mul( validSample );
						occlusion.assign( max( occlusion, stepOcc ) );

					} );

				} );

			} );

			// Cool ambient shadow floor blend — zero pow() calls
			const shadowFactor = clamp(
				occlusion.mul( clamp( this.intensity, float( 0.0 ), float( 1.0 ) ) ).mul( distFade ),
				float( 0.0 ),
				float( 1.0 )
			);
			const shadowTint = mix( vec3( 1.0 ), clamp( this.shadowColor, vec3( 0.0 ), vec3( 1.0 ) ), shadowFactor );
			const finalRGB = baseRGB.mul( shadowTint );

			return vec4( finalRGB, baseAlpha );

		} );

		return contactShadowsFn();

	}

}

/**
 * TSL proxy function for creating a {@link ScreenSpaceContactShadowsNode} UE5-style
 * screen-space contact shadows post-processing node.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} colorNode - Linear HDR input color node or texture.
 * @param {?Node} depthNode - Scene depth texture node, `PassNode`, or hardware depth node.
 * @param {?(Camera|Object)} [camera=null] - Scene camera (or options object in 3-arg signature).
 * @param {Object} [options={}] - Contact shadow parameters.
 * @return {ScreenSpaceContactShadowsNode} Configured screen-space contact shadows node.
 */
export const contactShadows = /*@__PURE__*/ nodeProxy( ScreenSpaceContactShadowsNode );

export { ScreenSpaceContactShadowsNode };
export default ScreenSpaceContactShadowsNode;
