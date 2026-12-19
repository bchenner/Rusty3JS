import { Color, Node, Vector3 } from 'three/webgpu';
import {
	Fn,
	clamp,
	convertToTexture,
	depthToViewZ,
	dot,
	float,
	length,
	max,
	mix,
	mx_noise_float,
	nodeObject,
	reference,
	screenSize,
	smoothstep,
	sqrt,
	uniform,
	uv,
	vec2,
	vec4
} from 'three/tsl';

/**
 * Converts a color, vector, hex number, array, or scalar into a fresh `Vector3`.
 *
 * @private
 * @param {any} value - Input color value.
 * @param {number} r - Fallback R.
 * @param {number} g - Fallback G.
 * @param {number} b - Fallback B.
 * @return {Vector3} Fresh `Vector3` instance.
 */
function _toColorVector3( value, r, g, b ) {

	if ( value === undefined || value === null ) return new Vector3( r, g, b );
	if ( value.isVector3 ) return value.clone();
	if ( value.isColor ) return new Vector3( value.r, value.g, value.b );

	if ( typeof value === 'number' ) {

		const c = new Color( value );
		return new Vector3( c.r, c.g, c.b );

	}

	if ( Array.isArray( value ) ) {

		return new Vector3(
			value[ 0 ] !== undefined ? value[ 0 ] : r,
			value[ 1 ] !== undefined ? value[ 1 ] : g,
			value[ 2 ] !== undefined ? value[ 2 ] : b
		);

	}

	return new Vector3(
		value.x !== undefined ? value.x : r,
		value.y !== undefined ? value.y : g,
		value.z !== undefined ? value.z : b
	);

}

/**
 * Wraps a scalar or `Node` in a live `UniformNode<float>`.
 *
 * @private
 * @param {any} value - Scalar or node.
 * @param {number} fallback - Default value.
 * @return {Node<float>} Uniform or passed node.
 */
function _toUniformFloat( value, fallback ) {

	if ( value && value.isNode ) return value;

	return uniform( value !== undefined ? value : fallback );

}

/**
 * Wraps a color/vector or `Node` in a live `UniformNode<vec3>`.
 *
 * @private
 * @param {any} value - Color, vector, hex, array, or node.
 * @param {number} r - Default R.
 * @param {number} g - Default G.
 * @param {number} b - Default B.
 * @return {Node<vec3>} Uniform or passed node.
 */
function _toUniformColor( value, r, g, b ) {

	if ( value && value.isNode ) return value;

	return uniform( _toColorVector3( value, r, g, b ) );

}

/**
 * Post-processing node for variable-width comic / anime ink contours in WebGPU TSL.
 *
 * Combines Roberts-cross edge detection across:
 * - Linear depth discontinuities (outer silhouettes)
 * - View-space normal creases (interior folds and hard edges)
 * - Optional ObjectID boundaries (contact edges between adjacent objects)
 *
 * Supports distance-attenuated variable stroke thickness, optional procedural hand-drawn
 * ink wobble via MaterialX Perlin noise, and customizable ink color & opacity.
 *
 * @augments Node
 * @three_import import { inkOutline, InkOutlineNode } from 'three/addons/tsl/stylized/InkOutlineNode.js';
 */
class InkOutlineNode extends Node {

	static get type() {

		return 'InkOutlineNode';

	}

	/**
	 * Constructs a new ink outline node.
	 *
	 * @param {Node<vec4>} colorNode - Input beauty / color pass node.
	 * @param {?Node<float>} [depthNode=null] - Optional scene depth texture or linear depth node.
	 * @param {?Node<vec3|vec4>} [normalNode=null] - Optional view-space normal buffer node.
	 * @param {Object} [options={}] - Ink contour configuration options.
	 * @param {?Node} [options.objectIdNode=null] - Optional ObjectID buffer node for inter-object contours.
	 * @param {(number|Node<float>)} [options.thickness=1.5] - Base ink stroke width in pixels.
	 * @param {(number|Node<float>)} [options.minThickness=0.6] - Minimum distance-attenuated stroke width in pixels.
	 * @param {(number|Node<float>)} [options.maxThickness=3.0] - Maximum stroke width clamp in pixels.
	 * @param {(number|Node<float>)} [options.depthThreshold=0.02] - Relative linear depth discontinuity threshold.
	 * @param {(number|Node<float>)} [options.normalThreshold=0.35] - Normal crease gradient threshold.
	 * @param {(number|Node<float>)} [options.objectIdThreshold=0.001] - ObjectID discontinuity threshold.
	 * @param {(number|Node<float>)} [options.distanceFalloff=0.15] - Stroke width attenuation rate with depth.
	 * @param {(number|Node<float>)} [options.wobbleStrength=0.0] - Hand-drawn organic wobble amplitude in pixels.
	 * @param {(number|Node<float>)} [options.wobbleScale=60.0] - Spatial frequency of procedural ink wobble noise.
	 * @param {(Color|Vector3|Array<number>|number|Node<vec3>)} [options.inkColor=[0.04, 0.03, 0.07]] - Ink contour RGB color.
	 * @param {(number|Node<float>)} [options.opacity=1.0] - Ink contour composite opacity in `[0, 1]`.
	 * @param {(number|Node<float>)} [options.edgeSoftness=0.25] - Relative smoothstep feather for anti-aliased contours.
	 * @param {(number|Node<float>)} [options.depthSensitivity=1.0] - Multiplier on depth gradient strength.
	 * @param {(number|Node<float>)} [options.normalSensitivity=1.0] - Multiplier on normal gradient strength.
	 * @param {?Camera} [options.camera=null] - Optional scene camera used to linearize hardware depth buffers.
	 * @param {boolean} [options.isLinearDepth=false] - Set `true` if `depthNode` already stores linear depth values.
	 * @param {?Node<vec2>} [options.uvNode=null] - Optional custom UV node.
	 */
	constructor( colorNode, depthNode = null, normalNode = null, options = {} ) {

		super( 'vec4' );

		const opts = options || {};

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isInkOutlineNode = true;

		/**
		 * Input beauty color texture node.
		 *
		 * @type {TextureNode}
		 */
		this.colorNode = convertToTexture( nodeObject( colorNode ) );

		/**
		 * Optional depth texture node.
		 *
		 * @type {?TextureNode}
		 * @default null
		 */
		this.depthNode = depthNode !== undefined && depthNode !== null ? convertToTexture( nodeObject( depthNode ) ) : null;

		/**
		 * Optional view-space normal texture node.
		 *
		 * @type {?TextureNode}
		 * @default null
		 */
		this.normalNode = normalNode !== undefined && normalNode !== null ? convertToTexture( nodeObject( normalNode ) ) : null;

		/**
		 * Optional ObjectID texture node.
		 *
		 * @type {?TextureNode}
		 * @default null
		 */
		this.objectIdNode = opts.objectIdNode !== undefined && opts.objectIdNode !== null ? convertToTexture( nodeObject( opts.objectIdNode ) ) : null;

		/**
		 * Base stroke width in pixels.
		 *
		 * @type {Node<float>}
		 */
		this.thickness = _toUniformFloat( opts.thickness, 1.5 );

		/**
		 * Minimum distance-attenuated stroke width in pixels.
		 *
		 * @type {Node<float>}
		 */
		this.minThickness = _toUniformFloat( opts.minThickness, 0.6 );

		/**
		 * Maximum stroke width clamp in pixels.
		 *
		 * @type {Node<float>}
		 */
		this.maxThickness = _toUniformFloat( opts.maxThickness, 3.0 );

		/**
		 * Linear depth discontinuity threshold.
		 *
		 * @type {Node<float>}
		 */
		this.depthThreshold = _toUniformFloat( opts.depthThreshold, 0.02 );

		/**
		 * View-space normal crease threshold.
		 *
		 * @type {Node<float>}
		 */
		this.normalThreshold = _toUniformFloat( opts.normalThreshold, 0.35 );

		/**
		 * ObjectID discontinuity threshold.
		 *
		 * @type {Node<float>}
		 */
		this.objectIdThreshold = _toUniformFloat( opts.objectIdThreshold, 0.001 );

		/**
		 * Distance attenuation factor controlling stroke thinning on distant objects.
		 *
		 * @type {Node<float>}
		 */
		this.distanceFalloff = _toUniformFloat( opts.distanceFalloff, 0.15 );

		/**
		 * Organic hand-drawn ink wobble amplitude in pixels.
		 *
		 * @type {Node<float>}
		 */
		this.wobbleStrength = _toUniformFloat( opts.wobbleStrength, 0.0 );

		/**
		 * Procedural noise frequency for hand-drawn ink wobble.
		 *
		 * @type {Node<float>}
		 */
		this.wobbleScale = _toUniformFloat( opts.wobbleScale, 60.0 );

		/**
		 * Ink contour RGB color.
		 *
		 * @type {Node<vec3>}
		 */
		this.inkColor = _toUniformColor( opts.inkColor, 0.04, 0.03, 0.07 );

		/**
		 * Ink contour composite opacity.
		 *
		 * @type {Node<float>}
		 */
		this.opacity = _toUniformFloat( opts.opacity, 1.0 );

		/**
		 * Relative smoothstep transition width for anti-aliased contours.
		 *
		 * @type {Node<float>}
		 */
		this.edgeSoftness = _toUniformFloat( opts.edgeSoftness, 0.25 );

		/**
		 * Depth gradient sensitivity multiplier.
		 *
		 * @type {Node<float>}
		 */
		this.depthSensitivity = _toUniformFloat( opts.depthSensitivity, 1.0 );

		/**
		 * Normal crease sensitivity multiplier.
		 *
		 * @type {Node<float>}
		 */
		this.normalSensitivity = _toUniformFloat( opts.normalSensitivity, 1.0 );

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
		 */
		this.isLinearDepth = opts.isLinearDepth === true || this.camera === null;

		/**
		 * Optional custom UV node.
		 *
		 * @type {?Node<vec2>}
		 * @default null
		 */
		this.uvNode = opts.uvNode !== undefined && opts.uvNode !== null ? nodeObject( opts.uvNode ) : null;

	}

	/**
	 * Builds the TSL shader graph for variable-width multi-buffer ink contour detection.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 * @return {Node<vec4>} Output color node composited with ink contours.
	 */
	setup( /* builder */ ) {

		const baseUv = this.uvNode !== null ? this.uvNode : ( this.colorNode.uvNode || uv() );
		const useCameraDepth = this.depthNode !== null && this.isLinearDepth === false && this.camera !== null;
		const cameraNear = useCameraDepth ? reference( 'near', 'float', this.camera ) : null;
		const cameraFar = useCameraDepth ? reference( 'far', 'float', this.camera ) : null;

		const sampleLinearDepth = ( sampleUv ) => {

			const rawDepth = this.depthNode.sample( sampleUv ).r;

			if ( useCameraDepth ) {

				return depthToViewZ( rawDepth, cameraNear, cameraFar, this.camera ).negate();

			}

			return rawDepth;

		};

		const outlineFn = Fn( () => {

			const texel = vec2( 1.0 ).div( max( screenSize, vec2( 1.0 ) ) ).toVar();

			// Optional procedural hand-drawn ink wobble via MaterialX Perlin noise
			const wobbleCoord = baseUv.mul( this.wobbleScale );
			const wobbleOffset = vec2(
				mx_noise_float( wobbleCoord ),
				mx_noise_float( wobbleCoord.add( vec2( 13.7, 29.3 ) ) )
			).mul( this.wobbleStrength ).mul( texel );

			const sampleUv = clamp( baseUv.add( wobbleOffset ), vec2( 0.0 ), vec2( 1.0 ) ).toVar();

			// Distance-attenuated variable stroke thickness
			const centerDepth = ( this.depthNode !== null ? max( sampleLinearDepth( sampleUv ), float( 0.0 ) ) : float( 0.0 ) ).toVar();
			const rawWidth = this.thickness.div( float( 1.0 ).add( centerDepth.mul( max( this.distanceFalloff, float( 0.0 ) ) ) ) );
			const effectiveWidth = clamp( rawWidth, this.minThickness, max( this.maxThickness, this.minThickness ) );
			const halfStep = texel.mul( effectiveWidth ).mul( 0.5 ).toVar();

			// Roberts-cross diagonal tap coordinates
			const uvBL = clamp( sampleUv.add( vec2( halfStep.x.negate(), halfStep.y.negate() ) ), vec2( 0.0 ), vec2( 1.0 ) );
			const uvTR = clamp( sampleUv.add( vec2( halfStep.x, halfStep.y ) ), vec2( 0.0 ), vec2( 1.0 ) );
			const uvTL = clamp( sampleUv.add( vec2( halfStep.x.negate(), halfStep.y ) ), vec2( 0.0 ), vec2( 1.0 ) );
			const uvBR = clamp( sampleUv.add( vec2( halfStep.x, halfStep.y.negate() ) ), vec2( 0.0 ), vec2( 1.0 ) );

			const soft = clamp( this.edgeSoftness, 0.01, 0.95 );
			const edge = float( 0.0 ).toVar();

			// 1. Linear depth discontinuity silhouettes (Roberts cross)
			if ( this.depthNode !== null ) {

				const d0 = sampleLinearDepth( uvBL );
				const d1 = sampleLinearDepth( uvTR );
				const d2 = sampleLinearDepth( uvTL );
				const d3 = sampleLinearDepth( uvBR );

				const ddA = d1.sub( d0 );
				const ddB = d3.sub( d2 );
				const depthGrad = sqrt( ddA.mul( ddA ).add( ddB.mul( ddB ) ) );
				const relDepthGrad = depthGrad.div( max( centerDepth, float( 0.05 ) ) ).mul( this.depthSensitivity );

				const dLow = this.depthThreshold.mul( float( 1.0 ).sub( soft ) );
				const dHigh = this.depthThreshold.mul( float( 1.0 ).add( soft ) );
				const depthEdge = smoothstep( dLow, max( dHigh, dLow.add( 1e-5 ) ), relDepthGrad );

				edge.assign( max( edge, depthEdge ) );

			}

			// 2. View-space normal interior creases & hard edges (Roberts cross)
			if ( this.normalNode !== null ) {

				const n0 = this.normalNode.sample( uvBL ).xyz;
				const n1 = this.normalNode.sample( uvTR ).xyz;
				const n2 = this.normalNode.sample( uvTL ).xyz;
				const n3 = this.normalNode.sample( uvBR ).xyz;

				const dnA = n1.sub( n0 );
				const dnB = n3.sub( n2 );
				const normalGrad = sqrt( dot( dnA, dnA ).add( dot( dnB, dnB ) ) ).mul( this.normalSensitivity );

				const nLow = this.normalThreshold.mul( float( 1.0 ).sub( soft ) );
				const nHigh = this.normalThreshold.mul( float( 1.0 ).add( soft ) );
				const normalEdge = smoothstep( nLow, max( nHigh, nLow.add( 1e-5 ) ), normalGrad );

				edge.assign( max( edge, normalEdge ) );

			}

			// 3. ObjectID boundary contours between touching objects (Roberts cross)
			if ( this.objectIdNode !== null ) {

				const id0 = this.objectIdNode.sample( uvBL ).rgb;
				const id1 = this.objectIdNode.sample( uvTR ).rgb;
				const id2 = this.objectIdNode.sample( uvTL ).rgb;
				const id3 = this.objectIdNode.sample( uvBR ).rgb;

				const idDiff = length( id1.sub( id0 ) ).add( length( id3.sub( id2 ) ) );
				const idLow = this.objectIdThreshold.mul( 0.5 );
				const idHigh = max( this.objectIdThreshold.mul( 1.5 ), idLow.add( 1e-5 ) );
				const idEdge = smoothstep( idLow, idHigh, idDiff );

				edge.assign( max( edge, idEdge ) );

			}

			const baseColor = this.colorNode.sample( baseUv );
			const inkFactor = clamp( edge.mul( this.opacity ), 0.0, 1.0 );

			return vec4( mix( baseColor.rgb, this.inkColor, inkFactor ), baseColor.a );

		} );

		return outlineFn();

	}

}

export default InkOutlineNode;
export { InkOutlineNode };

/**
 * TSL function for creating a variable-width {@link InkOutlineNode} contour pass.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} colorNode - Input color pass node.
 * @param {?Node<float>} [depthNode=null] - Optional scene depth texture or linear depth node.
 * @param {?Node<vec3|vec4>} [normalNode=null] - Optional view-space normal buffer node.
 * @param {Object} [options={}] - Ink outline configuration (see {@link InkOutlineNode}).
 * @return {InkOutlineNode} The ink outline post-processing node.
 */
export const inkOutline = ( colorNode, depthNode = null, normalNode = null, options = {} ) => new InkOutlineNode( colorNode, depthNode, normalNode, options );
