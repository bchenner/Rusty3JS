import { Color, Node, Vector2, Vector3 } from 'three/webgpu';
import {
	Fn,
	If,
	Loop,
	abs,
	clamp,
	convertToTexture,
	cos,
	dot,
	float,
	int,
	length,
	max,
	mix,
	nodeObject,
	screenUV,
	sin,
	smoothstep,
	sub,
	uniform,
	uv,
	vec2,
	vec4
} from 'three/tsl';

/**
 * Supported cinema shot-transition types for {@link TransitionNode} and {@link shotTransition}.
 *
 * @constant
 * @type {ReadonlyArray<string>}
 */
const TRANSITION_TYPES = Object.freeze( [
	'dissolve',
	'dipToBlack',
	'wipe',
	'iris',
	'zoomBlur',
	'filmBurn',
	'comicSlash'
] );

/**
 * Normalizes a 2D coordinate, array, or scalar into a fresh `Vector2`.
 *
 * @private
 * @param {any} value - Input value.
 * @param {number} x - Fallback X component.
 * @param {number} y - Fallback Y component.
 * @return {Vector2} Fresh `Vector2`.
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
 * Normalizes a vector, color, array, hex string, or scalar into a fresh `Vector3`.
 *
 * @private
 * @param {any} value - Input value.
 * @param {number} x - Fallback X / R component.
 * @param {number} y - Fallback Y / G component.
 * @param {number} z - Fallback Z / B component.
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
 * Wraps a 2-component value or existing `Node` in a live `UniformNode<vec2>`.
 *
 * @private
 * @param {any} value - Initial value or node.
 * @param {number} x - Default X.
 * @param {number} y - Default Y.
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
 * Ensures a color node is `vec4`, promoting `vec3` with alpha `1.0`.
 *
 * @private
 * @param {Node} colorNode - Color node.
 * @param {NodeBuilder} builder - Active node builder.
 * @return {Node<vec4>} RGBA node.
 */
function _ensureVec4( colorNode, builder ) {

	const type = colorNode.getNodeType( builder );

	if ( type === 'vec3' ) return vec4( colorNode, float( 1.0 ) );

	return colorNode;

}

/**
 * WebGPU TSL cinema shot-transition post-processing node blending two linear-HDR or
 * display color / texture nodes across seven classic and stylized transitions:
 * `'dissolve'`, `'dipToBlack'`, `'wipe'`, `'iris'`, `'zoomBlur'`, `'filmBurn'`, and `'comicSlash'`.
 *
 * Also preserves backward compatibility with Three.js's 6-argument mix-texture signature
 * `transition( nodeA, nodeB, mixTextureNode, mixRatio, threshold, useTexture )`.
 *
 * @augments Node
 * @three_import import { shotTransition, TRANSITION_TYPES } from 'three/addons/tsl/display/TransitionNode.js';
 */
class TransitionNode extends Node {

	static get type() {

		return 'TransitionNode';

	}

	/**
	 * Constructs a new transition node.
	 *
	 * In cinema mode: `new TransitionNode( fromNode, toNode, options )`.
	 * In legacy Three.js mix-texture mode: `new TransitionNode( textureNodeA, textureNodeB, mixTextureNode, mixRatioNode, thresholdNode, useTextureNode )`.
	 *
	 * @param {Node<vec4>} fromNode - Outgoing shot color or texture node.
	 * @param {Node<vec4>} toNode - Incoming shot color or texture node.
	 * @param {(Object|TextureNode)} [options={}] - Cinema transition options (or legacy `mixTextureNode`).
	 * @param {string} [options.type='dissolve'] - Transition type from {@link TRANSITION_TYPES} (alias: `options.transitionType`).
	 * @param {string} [options.transitionType='dissolve'] - Transition type from {@link TRANSITION_TYPES}.
	 * @param {(number|Node<float>)} [options.progress=0.0] - Normalized transition progress in `[0, 1]`.
	 * @param {(number|Node<float>)} [options.softness=0.08] - Edge feathering width.
	 * @param {(number|Node<float>)} [options.angle=0.0] - Direction angle in radians for `'wipe'` and `'comicSlash'`.
	 * @param {(Vector2|Array<number>|Node<vec2>)} [options.center] - Normalized center `(0.5, 0.5)` for `'iris'`, `'zoomBlur'`, and `'comicSlash'`.
	 * @param {(Vector3|Color|Array<number>|string|Node<vec3>)} [options.dipColor] - Dip target color `(0, 0, 0)` for `'dipToBlack'`.
	 * @param {(Vector3|Color|Array<number>|string|Node<vec3>)} [options.burnColor] - HDR celluloid light-leak tint `(1.8, 0.55, 0.12)` for `'filmBurn'`.
	 * @param {(Vector3|Color|Array<number>|string|Node<vec3>)} [options.slashColor] - Flash blade line color `(1.0, 0.96, 0.85)` for `'comicSlash'`.
	 * @param {(number|Node<float>)} [options.zoomStrength=0.35] - Radial zoom smear amplitude for `'zoomBlur'`.
	 * @param {number} [options.zoomSamples=8] - Radial sample count (`4..16`) for `'zoomBlur'`.
	 * @param {(number|Node<float>)} [options.aspect=1.0] - Optional frame aspect ratio for circular `'iris'`.
	 * @param {?Node<vec2>} [options.uvNode=null] - Optional custom UV node (defaults to `screenUV`).
	 * @param {Node<float>} [mixRatioNode] - Legacy mix ratio node.
	 * @param {Node<float>} [thresholdNode] - Legacy threshold node.
	 * @param {Node<float>} [useTextureNode] - Legacy texture toggle node.
	 */
	constructor( fromNode, toNode, options = {}, mixRatioNode, thresholdNode, useTextureNode ) {

		super( 'vec4' );

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isTransitionNode = true;

		// Preserve Three.js legacy 6-argument mix-texture TransitionNode constructor
		const isLegacy = arguments.length >= 4 || ( options !== null && typeof options === 'object' && options.isNode === true );
		this._legacyMode = isLegacy;

		if ( isLegacy ) {

			this.textureNodeA = fromNode;
			this.textureNodeB = toNode;
			this.mixTextureNode = options;
			this.mixRatioNode = mixRatioNode;
			this.thresholdNode = thresholdNode;
			this.useTextureNode = useTextureNode;

			this.fromNode = fromNode;
			this.toNode = toNode;
			this.transitionType = 'dissolve';
			this.progress = mixRatioNode;
			this.softness = thresholdNode;
			this.angle = null;
			this.center = null;
			this.dipColor = null;
			this.burnColor = null;
			this.slashColor = null;
			this.zoomStrength = null;
			this.zoomSamples = 8;
			this.aspect = null;
			this.uvNode = null;

			return;

		}

		const opts = options || {};
		const resolvedType = opts.transitionType !== undefined
			? opts.transitionType
			: ( opts.type !== undefined ? opts.type : 'dissolve' );

		if ( ! TRANSITION_TYPES.includes( resolvedType ) ) {

			throw new Error( `TransitionNode: Unknown transitionType "${ resolvedType }". Expected one of: ${ TRANSITION_TYPES.join( ', ' ) }.` );

		}

		this.textureNodeA = null;
		this.textureNodeB = null;
		this.mixTextureNode = null;
		this.mixRatioNode = null;
		this.thresholdNode = null;
		this.useTextureNode = null;

		/**
		 * Outgoing shot color or texture node (`progress = 0`).
		 *
		 * @type {Node<vec4>}
		 */
		this.fromNode = nodeObject( fromNode );

		/**
		 * Incoming shot color or texture node (`progress = 1`).
		 *
		 * @type {Node<vec4>}
		 */
		this.toNode = nodeObject( toNode );

		/**
		 * Compile-time selected cinema transition mode.
		 *
		 * @type {string}
		 * @default 'dissolve'
		 */
		this.transitionType = resolvedType;

		// Live uniforms (mutated per frame without shader recompilation)
		this.progress = _toUniformFloat( opts.progress, 0.0 );
		this.softness = _toUniformFloat( opts.softness, 0.08 );
		this.angle = _toUniformFloat( opts.angle, 0.0 );
		this.center = _toUniformVec2( opts.center, 0.5, 0.5 );
		this.dipColor = _toUniformVec3( opts.dipColor, 0.0, 0.0, 0.0 );
		this.burnColor = _toUniformVec3( opts.burnColor, 1.8, 0.55, 0.12 );
		this.slashColor = _toUniformVec3( opts.slashColor, 1.0, 0.96, 0.85 );
		this.zoomStrength = _toUniformFloat( opts.zoomStrength, 0.35 );
		this.zoomSamples = Math.max( 4, Math.min( 16, Math.round( opts.zoomSamples !== undefined ? opts.zoomSamples : 8 ) ) );
		this.aspect = _toUniformFloat( opts.aspect, 1.0 );

		/**
		 * Optional custom UV node (defaults to `screenUV`).
		 *
		 * @type {?Node<vec2>}
		 * @default null
		 */
		this.uvNode = opts.uvNode !== undefined && opts.uvNode !== null ? nodeObject( opts.uvNode ) : null;

	}

	/**
	 * Builds the TSL shader graph for the configured transition mode.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 * @return {Node<vec4>} Blended shot output node.
	 */
	setup( builder ) {

		if ( this._legacyMode ) {

			const { textureNodeA, textureNodeB, mixTextureNode, mixRatioNode, thresholdNode, useTextureNode } = this;

			const sampleTexture = ( textureNode ) => {

				const uvNodeTexture = textureNode.uvNode || uv();
				return textureNode.sample( uvNodeTexture );

			};

			const legacyTransition = Fn( () => {

				const texelOne = sampleTexture( textureNodeA );
				const texelTwo = sampleTexture( textureNodeB );

				const color = vec4().toVar();

				If( useTextureNode.equal( int( 1 ) ), () => {

					const transitionTexel = sampleTexture( mixTextureNode );
					const r = mixRatioNode.mul( thresholdNode.mul( 2.0 ).add( 1.0 ) ).sub( thresholdNode );
					const mixf = clamp( sub( transitionTexel.r, r ).mul( float( 1.0 ).div( max( thresholdNode, float( 1e-4 ) ) ) ), 0.0, 1.0 );

					color.assign( mix( texelOne, texelTwo, mixf ) );

				} ).Else( () => {

					color.assign( mix( texelTwo, texelOne, mixRatioNode ) );

				} );

				return color;

			} );

			return legacyTransition();

		}

		const uvNode = this.uvNode !== null ? this.uvNode : screenUV;
		const type = this.transitionType;

		if ( type === 'zoomBlur' ) {

			const fromTex = convertToTexture( this.fromNode );
			const toTex = convertToTexture( this.toNode );
			const samples = this.zoomSamples;

			const zoomBlurFn = Fn( () => {

				const p = clamp( this.progress, 0.0, 1.0 );
				const bell = float( 4.0 ).mul( p ).mul( float( 1.0 ).sub( p ) );
				const strength = this.zoomStrength.mul( bell );
				const dir = uvNode.sub( this.center );

				const fromAccum = vec4( 0.0 ).toVar();
				const toAccum = vec4( 0.0 ).toVar();
				const invDenom = float( 1.0 / Math.max( 1, samples - 1 ) );

				Loop( { start: int( 0 ), end: int( samples ), type: 'int', condition: '<' }, ( { i } ) => {

					const frac = float( i ).mul( invDenom );
					const fromScale = float( 1.0 ).sub( strength.mul( frac ) );
					const toScale = float( 1.0 ).add( strength.mul( frac ) );

					const fromUV = clamp( this.center.add( dir.mul( fromScale ) ), vec2( 0.0 ), vec2( 1.0 ) );
					const toUV = clamp( this.center.add( dir.mul( toScale ) ), vec2( 0.0 ), vec2( 1.0 ) );

					fromAccum.addAssign( fromTex.sample( fromUV ) );
					toAccum.addAssign( toTex.sample( toUV ) );

				} );

				const invCount = float( 1.0 / samples );
				const fromBlurred = fromAccum.mul( invCount );
				const toBlurred = toAccum.mul( invCount );
				const blendT = smoothstep( float( 0.0 ), float( 1.0 ), p );

				return mix( fromBlurred, toBlurred, blendT );

			} );

			return zoomBlurFn();

		}

		const fromColorNode = _ensureVec4( this.fromNode, builder );
		const toColorNode = _ensureVec4( this.toNode, builder );

		if ( type === 'dissolve' ) {

			const dissolveFn = Fn( () => {

				const p = clamp( this.progress, 0.0, 1.0 );
				const blendT = smoothstep( float( 0.0 ), float( 1.0 ), p );

				return mix( fromColorNode, toColorNode, blendT );

			} );

			return dissolveFn();

		}

		if ( type === 'dipToBlack' ) {

			const dipFn = Fn( () => {

				const p = clamp( this.progress, 0.0, 1.0 );
				const outPhase = smoothstep( float( 0.0 ), float( 0.5 ), p );
				const inPhase = smoothstep( float( 0.5 ), float( 1.0 ), p );

				const firstHalf = mix( fromColorNode.rgb, this.dipColor, outPhase );
				const secondHalf = mix( this.dipColor, toColorNode.rgb, inPhase );
				const finalRGB = p.lessThan( 0.5 ).select( firstHalf, secondHalf );
				const finalA = mix( fromColorNode.a, toColorNode.a, smoothstep( float( 0.0 ), float( 1.0 ), p ) );

				return vec4( finalRGB, finalA );

			} );

			return dipFn();

		}

		if ( type === 'wipe' ) {

			const wipeFn = Fn( () => {

				const p = clamp( this.progress, 0.0, 1.0 );
				const dir = vec2( cos( this.angle ), sin( this.angle ) );
				const extent = max( abs( dir.x ).add( abs( dir.y ) ).mul( 0.5 ), float( 1e-4 ) );
				const coord = dot( uvNode.sub( vec2( 0.5, 0.5 ) ), dir ).div( extent ).mul( 0.5 ).add( 0.5 );

				const soft = max( this.softness, float( 1e-4 ) );
				const edge = p.mul( float( 1.0 ).add( soft.mul( 2.0 ) ) ).sub( soft );
				const rawMask = float( 1.0 ).sub( smoothstep( edge.sub( soft ), edge.add( soft ), coord ) );
				const finalMask = p.lessThanEqual( 0.0 ).select(
					float( 0.0 ),
					p.greaterThanEqual( 1.0 ).select( float( 1.0 ), rawMask )
				);

				return mix( fromColorNode, toColorNode, finalMask );

			} );

			return wipeFn();

		}

		if ( type === 'iris' ) {

			const irisFn = Fn( () => {

				const p = clamp( this.progress, 0.0, 1.0 );
				const safeAspect = max( this.aspect, float( 0.01 ) );
				const delta = uvNode.sub( this.center );
				const scaledDelta = vec2( delta.x.mul( safeAspect ), delta.y );

				const maxX = max( this.center.x, float( 1.0 ).sub( this.center.x ) ).mul( safeAspect );
				const maxY = max( this.center.y, float( 1.0 ).sub( this.center.y ) );
				const maxRadius = max( length( vec2( maxX, maxY ) ), float( 1e-4 ) );
				const dist = length( scaledDelta ).div( maxRadius );

				const soft = max( this.softness, float( 1e-4 ) );
				const radius = p.mul( float( 1.0 ).add( soft.mul( 2.0 ) ) ).sub( soft );
				const rawMask = float( 1.0 ).sub( smoothstep( radius.sub( soft ), radius.add( soft ), dist ) );
				const finalMask = p.lessThanEqual( 0.0 ).select(
					float( 0.0 ),
					p.greaterThanEqual( 1.0 ).select( float( 1.0 ), rawMask )
				);

				return mix( fromColorNode, toColorNode, finalMask );

			} );

			return irisFn();

		}

		if ( type === 'filmBurn' ) {

			const filmBurnFn = Fn( () => {

				const p = clamp( this.progress, 0.0, 1.0 );
				const bell = float( 4.0 ).mul( p ).mul( float( 1.0 ).sub( p ) );

				// Smooth multi-frequency organic celluloid burn field in [0, 1] (zero pow() NaNs)
				const n1 = sin( uvNode.x.mul( 5.2 ).add( uvNode.y.mul( 3.1 ) ) ).mul( 0.5 ).add( 0.5 );
				const n2 = cos( uvNode.x.mul( 11.7 ).sub( uvNode.y.mul( 7.3 ) ).add( 1.4 ) ).mul( 0.5 ).add( 0.5 );
				const n3 = sin( uvNode.y.mul( 17.3 ).add( sin( uvNode.x.mul( 6.1 ) ).mul( 2.0 ) ) ).mul( 0.5 ).add( 0.5 );
				const burnField = n1.mul( 0.5 ).add( n2.mul( 0.3 ) ).add( n3.mul( 0.2 ) );

				const soft = max( this.softness, float( 0.02 ) );
				const threshold = p.mul( float( 1.0 ).add( soft.mul( 2.0 ) ) ).sub( soft );
				const rawMask = float( 1.0 ).sub( smoothstep( threshold.sub( soft ), threshold.add( soft ), burnField ) );
				const blendMask = p.lessThanEqual( 0.0 ).select(
					float( 0.0 ),
					p.greaterThanEqual( 1.0 ).select( float( 1.0 ), rawMask )
				);

				// Incandescent HDR flare hugging the burn frontier, strictly zero at progress = 0 and 1
				const edgeGlow = float( 4.0 ).mul( blendMask ).mul( float( 1.0 ).sub( blendMask ) );
				const flareWash = bell.mul( bell );
				const burnIntensity = edgeGlow.mul( 0.85 ).add( flareWash.mul( 0.65 ) ).mul( bell );

				const baseColor = mix( fromColorNode, toColorNode, blendMask );
				const finalRGB = baseColor.rgb.add( this.burnColor.mul( burnIntensity ) );

				return vec4( finalRGB, baseColor.a );

			} );

			return filmBurnFn();

		}

		// 'comicSlash' — Stylized diagonal blade slash with blazing flash edge
		const comicSlashFn = Fn( () => {

			const p = clamp( this.progress, 0.0, 1.0 );
			const bell = float( 4.0 ).mul( p ).mul( float( 1.0 ).sub( p ) );

			const nDir = vec2( sin( this.angle ).negate(), cos( this.angle ) );
			const absDist = abs( dot( uvNode.sub( this.center ), nDir ) );
			const maxPerp = max(
				abs( nDir.x ).add( abs( nDir.y ) ).mul( 0.5 ).add( length( this.center.sub( vec2( 0.5, 0.5 ) ) ) ),
				float( 0.5 )
			);

			const edgeSoft = max( this.softness.mul( 0.25 ), float( 0.002 ) );
			const splitRadius = p.mul( maxPerp.add( edgeSoft.mul( 2.0 ) ) ).sub( edgeSoft );
			const rawReveal = float( 1.0 ).sub( smoothstep( splitRadius.sub( edgeSoft ), splitRadius.add( edgeSoft ), absDist ) );
			const revealMask = p.lessThanEqual( 0.0 ).select(
				float( 0.0 ),
				p.greaterThanEqual( 1.0 ).select( float( 1.0 ), rawReveal )
			);

			const lineWidth = max( this.softness.mul( 0.45 ), float( 0.008 ) );
			const splitFlash = float( 1.0 ).sub( smoothstep( float( 0.0 ), lineWidth, abs( absDist.sub( max( splitRadius, float( 0.0 ) ) ) ) ) );
			const initialBlade = float( 1.0 ).sub( smoothstep( float( 0.0 ), lineWidth.mul( 1.5 ), absDist ) )
				.mul( float( 1.0 ).sub( smoothstep( float( 0.0 ), float( 0.35 ), p ) ) );
			const flashIntensity = max( splitFlash, initialBlade ).mul( bell ).mul( 1.5 );

			const baseColor = mix( fromColorNode, toColorNode, revealMask );
			const finalRGB = baseColor.rgb.add( this.slashColor.mul( flashIntensity ) );

			return vec4( finalRGB, baseColor.a );

		} );

		return comicSlashFn();

	}

}

/**
 * TSL factory function for creating a cinema {@link TransitionNode}.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} fromNode - Outgoing shot color or texture node.
 * @param {Node<vec4>} toNode - Incoming shot color or texture node.
 * @param {Object} [options={}] - Cinema transition configuration options.
 * @return {TransitionNode} Configured shot transition node.
 */
export const shotTransition = ( fromNode, toNode, options = {} ) => nodeObject( new TransitionNode( fromNode, toNode, options ) );

/**
 * Legacy Three.js TSL function for creating a mix-texture {@link TransitionNode}.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} nodeA - A texture node representing the beauty pass of the first scene.
 * @param {Node<vec4>} nodeB - A texture node representing the beauty pass of the second scene.
 * @param {Node<vec4>} mixTextureNode - A texture defining the transition wipe mask.
 * @param {(Node<float>|number)} mixRatio - The interpolation factor controlling the mix.
 * @param {(Node<float>|number)} threshold - Threshold feathering for the mix texture.
 * @param {(Node<float>|number)} useTexture - Whether `mixTextureNode` drives the transition.
 * @return {TransitionNode} Legacy mix-texture transition node.
 */
export const transition = ( nodeA, nodeB, mixTextureNode, mixRatio, threshold, useTexture ) => new TransitionNode(
	convertToTexture( nodeA ),
	convertToTexture( nodeB ),
	convertToTexture( mixTextureNode ),
	nodeObject( mixRatio ),
	nodeObject( threshold ),
	nodeObject( useTexture )
);

export { TransitionNode, TRANSITION_TYPES };
export default TransitionNode;
