/**
 * WebGPU TSL Multi-Layer Video Compositor, Chroma Keyer & Split-Screen Node for Rusty3JS v0.8.0.
 *
 * Implements Nuke, DaVinci Resolve, and After Effects compositing primitives in live-uniform
 * WebGPU TSL shaders with zero exponential power hazards:
 * - **8 Blend Modes (`blendLayersNode`):** `NORMAL`, `SCREEN`, `ADD`, `MULTIPLY`, `OVERLAY`,
 *   `SOFT_LIGHT`, `LIGHTEN`, and `DARKEN` with live `opacity` uniform and optional feathered masks.
 * - **Delta / Keylight Chroma Key + Automatic Despill (`chromaKeyDespillNode`):** Perceptual
 *   YCbCr chroma keying with live `keyColor`, `similarity`, `smoothness`, and automatic green/blue
 *   spill suppression clamping excess key channel against the average of the other two channels.
 * - **Multi-Panel Split-Screen (`multiPanelCompositeNode`):** Composites 2, 3, or 4 video or
 *   render-pass nodes simultaneously in `SIDE_BY_SIDE`, `TOP_BOTTOM`, `MANGA_DIAGONAL_3`,
 *   `QUAD_GRID`, or `PIP_CORNER` with live `gutterWidth`, `gutterColor`, `diagonalSlant`, and
 *   `wipeProgress` uniforms.
 * - **Chainable Multi-Layer Stack (`VideoCompositorNode` + `videoCompositor`):** Fluent node
 *   builder with pure-time deterministic `evaluate( timeSeconds )`.
 *
 * @module VideoCompositorNode
 */

import { Color, Node, Vector3, Vector4 } from 'three/webgpu';
import {
	Fn,
	abs,
	clamp,
	convertToTexture,
	float,
	length,
	max,
	min,
	mix,
	nodeObject,
	screenUV,
	smoothstep,
	sqrt,
	step,
	uniform,
	vec2,
	vec3,
	vec4
} from 'three/tsl';

/**
 * Supported layer blend modes for {@link blendLayersNode} and {@link VideoCompositorNode}.
 *
 * @constant
 * @type {Readonly<{ NORMAL: string, SCREEN: string, ADD: string, MULTIPLY: string, OVERLAY: string, SOFT_LIGHT: string, LIGHTEN: string, DARKEN: string }>}
 */
export const BLEND_MODES = Object.freeze( {
	NORMAL: 'NORMAL',
	SCREEN: 'SCREEN',
	ADD: 'ADD',
	MULTIPLY: 'MULTIPLY',
	OVERLAY: 'OVERLAY',
	SOFT_LIGHT: 'SOFT_LIGHT',
	LIGHTEN: 'LIGHTEN',
	DARKEN: 'DARKEN'
} );

/**
 * Supported multi-panel split-screen layouts for {@link multiPanelCompositeNode}.
 *
 * @constant
 * @type {Readonly<{ SIDE_BY_SIDE: string, TOP_BOTTOM: string, MANGA_DIAGONAL_3: string, QUAD_GRID: string, PIP_CORNER: string }>}
 */
export const SPLIT_LAYOUTS = Object.freeze( {
	SIDE_BY_SIDE: 'SIDE_BY_SIDE',
	TOP_BOTTOM: 'TOP_BOTTOM',
	MANGA_DIAGONAL_3: 'MANGA_DIAGONAL_3',
	QUAD_GRID: 'QUAD_GRID',
	PIP_CORNER: 'PIP_CORNER'
} );

/**
 * Wraps a scalar or existing `Node` in a live `UniformNode<float>`.
 *
 * @private
 * @param {any} value - Numeric literal or TSL node.
 * @param {number} fallback - Default value when `value` is omitted.
 * @return {Node<float>} Float uniform node or passed node.
 */
function _toFloatU( value, fallback ) {

	if ( value && value.isNode ) return value;
	return uniform( value !== undefined && value !== null ? Number( value ) : fallback );

}

/**
 * Wraps a color-like value or existing `Node` in a live `UniformNode<vec3>`.
 *
 * @private
 * @param {any} value - Color, Vector3, array, hex/CSS string, number, or TSL node.
 * @param {Array<number>} fallback - Default `[ r, g, b ]` triple.
 * @return {Node<vec3>} Vec3 uniform node or passed node.
 */
function _toVec3U( value, fallback ) {

	if ( value && value.isNode ) return value;
	if ( value && value.isColor ) return uniform( new Vector3( value.r, value.g, value.b ) );
	if ( value && value.isVector3 ) return uniform( value.clone() );
	if ( Array.isArray( value ) && value.length >= 3 ) {

		return uniform( new Vector3( Number( value[ 0 ] ), Number( value[ 1 ] ), Number( value[ 2 ] ) ) );

	}

	if ( typeof value === 'number' || typeof value === 'string' ) {

		const c = new Color( value );
		return uniform( new Vector3( c.r, c.g, c.b ) );

	}

	return uniform( new Vector3( fallback[ 0 ], fallback[ 1 ], fallback[ 2 ] ) );

}

/**
 * Wraps a 4-component rectangle or existing `Node` in a live `UniformNode<vec4>`.
 *
 * @private
 * @param {any} value - Vector4, 4-element array, or TSL node.
 * @param {Array<number>} fallback - Default `[ x0, y0, x1, y1 ]`.
 * @return {Node<vec4>} Vec4 uniform node or passed node.
 */
function _toVec4U( value, fallback ) {

	if ( value && value.isNode ) return value;
	if ( value && value.isVector4 ) return uniform( value.clone() );
	if ( Array.isArray( value ) && value.length >= 4 ) {

		return uniform( new Vector4(
			Number( value[ 0 ] ),
			Number( value[ 1 ] ),
			Number( value[ 2 ] ),
			Number( value[ 3 ] )
		) );

	}

	return uniform( new Vector4( fallback[ 0 ], fallback[ 1 ], fallback[ 2 ], fallback[ 3 ] ) );

}

/**
 * Normalizes a blend mode identifier to a valid key in {@link BLEND_MODES}.
 *
 * @private
 * @param {string} [mode='NORMAL'] - Requested blend mode name.
 * @return {string} Validated blend mode key.
 */
function _resolveBlendMode( mode ) {

	const key = String( mode || 'NORMAL' ).trim().toUpperCase();
	return BLEND_MODES[ key ] || BLEND_MODES.NORMAL;

}

/**
 * Normalizes a layout identifier to a valid key in {@link SPLIT_LAYOUTS}.
 *
 * @private
 * @param {string} [layout='SIDE_BY_SIDE'] - Requested split layout name.
 * @return {string} Validated layout key.
 */
function _resolveSplitLayout( layout ) {

	const key = String( layout || 'SIDE_BY_SIDE' ).trim().toUpperCase();
	return SPLIT_LAYOUTS[ key ] || SPLIT_LAYOUTS.SIDE_BY_SIDE;

}

/**
 * Ensures a color node produces `vec4`, promoting `vec3` or scalar inputs cleanly.
 *
 * @private
 * @param {Node} colorNode - Upstream color node.
 * @param {NodeBuilder} builder - Active TSL node builder.
 * @return {Node<vec4>} RGBA color node.
 */
function _ensureVec4( colorNode, builder ) {

	const type = colorNode.getNodeType( builder );

	if ( type === 'vec4' ) return colorNode;
	if ( type === 'vec3' ) return vec4( colorNode, float( 1.0 ) );
	if ( type === 'vec2' ) return vec4( colorNode.x, colorNode.y, float( 0.0 ), float( 1.0 ) );

	const s = float( colorNode );
	return vec4( s, s, s, float( 1.0 ) );

}

/**
 * Extracts a scalar `[ 0, 1 ]` mask channel from either a scalar or vector TSL mask node.
 *
 * @private
 * @param {Node} maskNode - Mask node (`float` or `vec3`/`vec4`).
 * @param {NodeBuilder} builder - Active TSL node builder.
 * @return {Node<float>} Scalar mask node.
 */
function _ensureScalarMask( maskNode, builder ) {

	const type = maskNode.getNodeType( builder );

	if ( type === 'float' || type === 'int' || type === 'uint' ) {

		return float( maskNode );

	}

	return maskNode.r;

}

/**
 * Evaluates one of the 8 {@link BLEND_MODES} on two `vec3` RGB nodes using branchless,
 * multiplication/mix-based TSL math with zero exponential power calls.
 *
 * @private
 * @param {Node<vec3>} baseRGB - Base layer RGB node.
 * @param {Node<vec3>} topRGB - Top layer RGB node.
 * @param {string} mode - Validated {@link BLEND_MODES} key.
 * @return {Node<vec3>} Blended RGB node.
 */
function _computeBlendRGB( baseRGB, topRGB, mode ) {

	if ( mode === BLEND_MODES.ADD ) {

		return baseRGB.add( topRGB );

	}

	if ( mode === BLEND_MODES.MULTIPLY ) {

		return baseRGB.mul( topRGB );

	}

	if ( mode === BLEND_MODES.LIGHTEN ) {

		return max( baseRGB, topRGB );

	}

	if ( mode === BLEND_MODES.DARKEN ) {

		return min( baseRGB, topRGB );

	}

	if ( mode === BLEND_MODES.SCREEN ) {

		const a = clamp( baseRGB, vec3( 0.0 ), vec3( 1.0 ) );
		const b = clamp( topRGB, vec3( 0.0 ), vec3( 1.0 ) );
		return vec3( 1.0 ).sub( vec3( 1.0 ).sub( a ).mul( vec3( 1.0 ).sub( b ) ) );

	}

	if ( mode === BLEND_MODES.OVERLAY ) {

		const a = clamp( baseRGB, vec3( 0.0 ), vec3( 1.0 ) );
		const b = clamp( topRGB, vec3( 0.0 ), vec3( 1.0 ) );
		const darkBranch = a.mul( b ).mul( 2.0 );
		const lightBranch = vec3( 1.0 ).sub( vec3( 1.0 ).sub( a ).mul( vec3( 1.0 ).sub( b ) ).mul( 2.0 ) );
		return mix( darkBranch, lightBranch, step( vec3( 0.5 ), a ) );

	}

	if ( mode === BLEND_MODES.SOFT_LIGHT ) {

		// Continuous Pegtop soft-light polynomial: ( 1 - 2 * B ) * A * A + 2 * B * A
		const a = clamp( baseRGB, vec3( 0.0 ), vec3( 1.0 ) );
		const b = clamp( topRGB, vec3( 0.0 ), vec3( 1.0 ) );
		return a.mul( vec3( 1.0 ).sub( b.mul( 2.0 ) ).mul( a ).add( b.mul( 2.0 ) ) );

	}

	return topRGB;

}

/**
 * Internal TSL `Node` blending two color nodes using any {@link BLEND_MODES} formula,
 * live `opacity` uniform, and optional feathered mask node.
 *
 * @private
 * @augments Node
 */
class BlendLayersNode extends Node {

	static get type() {

		return 'BlendLayersNode';

	}

	/**
	 * Constructs a two-layer blend node.
	 *
	 * @param {Node<vec4>} baseNode - Underlying base color node.
	 * @param {Node<vec4>} topNode - Overlay top color node.
	 * @param {Object} [options={}] - Blend mode, opacity, and mask options.
	 */
	constructor( baseNode, topNode, options = {} ) {

		super( 'vec4' );
		this.isBlendLayersNode = true;

		const opts = options || {};
		this.baseNode = nodeObject( baseNode );
		this.topNode = nodeObject( topNode );
		this.blendMode = _resolveBlendMode( opts.mode !== undefined ? opts.mode : opts.blendMode );
		this.opacity = _toFloatU( opts.opacity, 1.0 );
		this.maskNode = opts.maskNode ? nodeObject( opts.maskNode ) : null;
		this.invertMask = Boolean( opts.invertMask );
		this.useTopAlpha = opts.useTopAlpha !== false;
		this.maskThreshold = opts.maskThreshold !== undefined && opts.maskThreshold !== null
			? _toFloatU( opts.maskThreshold, 0.5 )
			: null;
		this.maskFeather = _toFloatU( opts.maskFeather, 0.06 );

	}

	setup( builder ) {

		const base4 = _ensureVec4( this.baseNode, builder );
		const top4 = _ensureVec4( this.topNode, builder );
		const mode = this.blendMode;
		const opacityU = this.opacity;
		const maskScalar = this.maskNode ? _ensureScalarMask( this.maskNode, builder ) : null;
		const invertMask = this.invertMask;
		const useTopAlpha = this.useTopAlpha;
		const maskThreshU = this.maskThreshold;
		const maskFeatherU = this.maskFeather;

		const build = Fn( () => {

			const blendedRGB = _computeBlendRGB( base4.rgb, top4.rgb, mode );
			let alpha = clamp( opacityU, float( 0.0 ), float( 1.0 ) );

			if ( useTopAlpha ) {

				alpha = alpha.mul( clamp( top4.a, float( 0.0 ), float( 1.0 ) ) );

			}

			if ( maskScalar !== null ) {

				let m = clamp( maskScalar, float( 0.0 ), float( 1.0 ) );

				if ( maskThreshU !== null ) {

					const halfF = max( maskFeatherU.mul( 0.5 ), float( 0.001 ) );
					m = smoothstep( maskThreshU.sub( halfF ), maskThreshU.add( halfF ), maskScalar );

				}

				if ( invertMask ) {

					m = float( 1.0 ).sub( m );

				}

				alpha = alpha.mul( m );

			}

			const outRGB = mix( base4.rgb, blendedRGB, alpha );
			const outA = clamp( base4.a.add( alpha.mul( float( 1.0 ).sub( base4.a ) ) ), float( 0.0 ), float( 1.0 ) );
			return vec4( outRGB, outA );

		} );

		return build();

	}

}

/**
 * Blends two WebGPU TSL color nodes using any of the 8 {@link BLEND_MODES}, a live `opacity`
 * uniform, and an optional feathered wipe or shape `maskNode`.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} baseNode - Underlying base color node.
 * @param {Node<vec4>} topNode - Overlay top color node.
 * @param {Object} [options={}] - Blend options.
 * @param {string} [options.mode='NORMAL'] - Blend mode key from {@link BLEND_MODES} (alias `blendMode`).
 * @param {(number|Node<float>)} [options.opacity=1.0] - Live blend opacity in `[ 0, 1 ]`.
 * @param {?Node} [options.maskNode=null] - Optional scalar or RGBA wipe/shape mask node.
 * @param {boolean} [options.invertMask=false] - Invert `maskNode` polarity.
 * @param {boolean} [options.useTopAlpha=true] - Multiply effective blend weight by `topNode.a`.
 * @param {?(number|Node<float>)} [options.maskThreshold=null] - Optional smoothstep mask threshold.
 * @param {(number|Node<float>)} [options.maskFeather=0.06] - Smoothstep feather width when `maskThreshold` is set.
 * @return {Node<vec4>} Blended RGBA color node with live `.opacity` uniform.
 */
export function blendLayersNode( baseNode, topNode, options = {} ) {

	return nodeObject( new BlendLayersNode( baseNode, topNode, options ) );

}

/**
 * Internal TSL `Node` implementing Nuke Keylight / DaVinci Delta Keyer–style green or blue
 * screen chroma keying with automatic spill suppression.
 *
 * @private
 * @augments Node
 */
class ChromaKeyDespillNode extends Node {

	static get type() {

		return 'ChromaKeyDespillNode';

	}

	/**
	 * Constructs a chroma-key & despill compositor node.
	 *
	 * @param {Node<vec4>} fgNode - Foreground green/blue-screen footage node.
	 * @param {?Node<vec4>} bgNode - Background plate node (or `null` for straight alpha matte output).
	 * @param {Object} [options={}] - Keying & spill suppression parameters.
	 */
	constructor( fgNode, bgNode, options = {} ) {

		super( 'vec4' );
		this.isChromaKeyDespillNode = true;

		const opts = options || {};
		this.fgNode = nodeObject( fgNode );
		this.bgNode = bgNode ? nodeObject( bgNode ) : null;
		this.keyColor = _toVec3U( opts.keyColor, [ 0.0, 0.72, 0.16 ] );
		this.similarity = _toFloatU( opts.similarity, 0.26 );
		this.smoothness = _toFloatU( opts.smoothness, 0.12 );
		this.spillSuppression = _toFloatU( opts.spillSuppression, 0.85 );
		this.edgeLightWrap = _toFloatU( opts.edgeLightWrap, 0.0 );

	}

	setup( builder ) {

		const fg4 = _ensureVec4( this.fgNode, builder );
		const bg4 = this.bgNode ? _ensureVec4( this.bgNode, builder ) : null;
		const keyColU = this.keyColor;
		const simU = this.similarity;
		const smoothU = this.smoothness;
		const spillU = this.spillSuppression;
		const wrapU = this.edgeLightWrap;

		const build = Fn( () => {

			const fgRGB = fg4.rgb;

			// Perceptual YCbCr opponent chroma plane (luminance-invariant for uneven studio screens)
			const fgCb = fgRGB.r.mul( - 0.168736 ).sub( fgRGB.g.mul( 0.331264 ) ).add( fgRGB.b.mul( 0.5 ) );
			const fgCr = fgRGB.r.mul( 0.5 ).sub( fgRGB.g.mul( 0.418688 ) ).sub( fgRGB.b.mul( 0.081312 ) );

			const keyCb = keyColU.x.mul( - 0.168736 ).sub( keyColU.y.mul( 0.331264 ) ).add( keyColU.z.mul( 0.5 ) );
			const keyCr = keyColU.x.mul( 0.5 ).sub( keyColU.y.mul( 0.418688 ) ).sub( keyColU.z.mul( 0.081312 ) );

			const chromaDist = length( vec2( fgCb.sub( keyCb ), fgCr.sub( keyCr ) ) );
			const edgeSmooth = max( smoothU, float( 0.001 ) );
			const rawMatte = smoothstep( simU, simU.add( edgeSmooth ), chromaDist );
			const matte = clamp( rawMatte.mul( clamp( fg4.a, float( 0.0 ), float( 1.0 ) ) ), float( 0.0 ), float( 1.0 ) );

			// Automatic green vs blue spill suppression: clamp excess key channel against avg of other two
			const spillStrength = clamp( spillU, float( 0.0 ), float( 1.0 ) );
			const isGreenKey = step( keyColU.z, keyColU.y );

			const rbAvg = fgRGB.r.add( fgRGB.b ).mul( 0.5 );
			const greenExcess = max( fgRGB.g.sub( rbAvg ), float( 0.0 ) );
			const greenDespilled = vec3( fgRGB.r, fgRGB.g.sub( greenExcess.mul( spillStrength ) ), fgRGB.b );

			const rgAvg = fgRGB.r.add( fgRGB.g ).mul( 0.5 );
			const blueExcess = max( fgRGB.b.sub( rgAvg ), float( 0.0 ) );
			const blueDespilled = vec3( fgRGB.r, fgRGB.g, fgRGB.b.sub( blueExcess.mul( spillStrength ) ) );

			const despilledRGB = mix( blueDespilled, greenDespilled, isGreenKey );

			if ( bg4 === null ) {

				return vec4( despilledRGB, matte );

			}

			// Optional subtle silhouette light-wrap from background plate into keyed semi-transparent fringes
			const edgeZone = matte.mul( float( 1.0 ).sub( matte ) ).mul( 4.0 );
			const wrappedFg = despilledRGB.add( bg4.rgb.mul( clamp( wrapU, float( 0.0 ), float( 1.0 ) ) ).mul( edgeZone ).mul( 0.45 ) );
			const outRGB = mix( bg4.rgb, wrappedFg, matte );
			const outA = clamp( bg4.a.add( matte.mul( float( 1.0 ).sub( bg4.a ) ) ), float( 0.0 ), float( 1.0 ) );

			return vec4( outRGB, outA );

		} );

		return build();

	}

}

/**
 * Nuke Keylight / DaVinci Delta Keyer–style green/blue screen chroma keyer with automatic
 * spill suppression (clamps excess green/blue spill against the average of the other two channels).
 *
 * @tsl
 * @function
 * @param {Node<vec4>} fgNode - Foreground chroma-screen node.
 * @param {?Node<vec4>} [bgNode=null] - Background replacement node (if `null`, outputs keyed RGBA).
 * @param {Object} [options={}] - Keying options.
 * @param {(Color|Vector3|Array<number>|string|number|Node<vec3>)} [options.keyColor=[ 0, 0.72, 0.16 ]] - Chroma key screen color.
 * @param {(number|Node<float>)} [options.similarity=0.26] - Chroma distance cutoff below which pixels become transparent.
 * @param {(number|Node<float>)} [options.smoothness=0.12] - Soft edge transition width above `similarity`.
 * @param {(number|Node<float>)} [options.spillSuppression=0.85] - Automatic green/blue spill suppression strength in `[ 0, 1 ]`.
 * @param {(number|Node<float>)} [options.edgeLightWrap=0.0] - Subtle background light wrap on keyed edges.
 * @return {Node<vec4>} Keyed & despilled RGBA node with live `.keyColor`, `.similarity`, `.smoothness`, and `.spillSuppression` uniforms.
 */
export function chromaKeyDespillNode( fgNode, bgNode = null, options = {} ) {

	return nodeObject( new ChromaKeyDespillNode( fgNode, bgNode, options ) );

}

/**
 * Internal TSL `Node` compositing 2, 3, or 4 video/render-pass nodes in cinematic split-screen,
 * manga diagonal 3-panel, 2x2 quad grid, or picture-in-picture layouts.
 *
 * @private
 * @augments Node
 */
class MultiPanelCompositeNode extends Node {

	static get type() {

		return 'MultiPanelCompositeNode';

	}

	/**
	 * Constructs a multi-panel split-screen compositor node.
	 *
	 * @param {Array<Node>} panelNodes - Array of 2, 3, or 4 color/texture nodes.
	 * @param {Object} [options={}] - Layout & border uniform options.
	 */
	constructor( panelNodes, options = {} ) {

		super( 'vec4' );
		this.isMultiPanelCompositeNode = true;

		if ( ! Array.isArray( panelNodes ) || panelNodes.length < 1 ) {

			throw new Error( 'MultiPanelCompositeNode: Expected a non-empty array of panel nodes.' );

		}

		const opts = options || {};
		this.panelNodes = panelNodes.map( ( n ) => nodeObject( n ) );
		this.layout = _resolveSplitLayout( opts.layout );
		this.gutterWidth = _toFloatU( opts.gutterWidth, 0.012 );
		this.gutterColor = _toVec3U( opts.gutterColor, [ 0.04, 0.04, 0.06 ] );
		this.diagonalSlant = _toFloatU( opts.diagonalSlant, 0.18 );
		this.wipeProgress = _toFloatU( opts.wipeProgress, 0.5 );
		this.pipRect = _toVec4U( opts.pipRect, [ 0.64, 0.64, 0.96, 0.96 ] );
		this.alignWipe = Boolean( opts.alignWipe );
		this.uvNode = opts.uvNode ? nodeObject( opts.uvNode ) : null;

	}

	setup() {

		const count = this.panelNodes.length;
		const tex0 = convertToTexture( this.panelNodes[ 0 ] );
		const tex1 = convertToTexture( this.panelNodes[ Math.min( 1, count - 1 ) ] );
		const tex2 = convertToTexture( this.panelNodes[ Math.min( 2, count - 1 ) ] );
		const tex3 = convertToTexture( this.panelNodes[ Math.min( 3, count - 1 ) ] );

		const baseUv = this.uvNode || screenUV;
		const layout = this.layout;
		const gutterW = this.gutterWidth;
		const gutterCol = this.gutterColor;
		const slantU = this.diagonalSlant;
		const wipeU = this.wipeProgress;
		const pipRectU = this.pipRect;
		const alignWipe = this.alignWipe;

		const build = Fn( () => {

			const uv = clamp( baseUv, vec2( 0.0005 ), vec2( 0.9995 ) );
			const halfG = max( gutterW.mul( 0.5 ), float( 0.0 ) );
			const aa = float( 0.002 );

			if ( layout === SPLIT_LAYOUTS.SIDE_BY_SIDE ) {

				const splitX = clamp( wipeU, float( 0.0 ), float( 1.0 ) );
				const uvLeft = alignWipe
					? uv
					: clamp( vec2( uv.x.sub( splitX.mul( 0.5 ) ).add( 0.5 ), uv.y ), vec2( 0.001 ), vec2( 0.999 ) );
				const uvRight = alignWipe
					? uv
					: clamp( vec2( uv.x.sub( splitX.add( float( 1.0 ).sub( splitX ).mul( 0.5 ) ) ).add( 0.5 ), uv.y ), vec2( 0.001 ), vec2( 0.999 ) );

				const col0 = tex0.sample( uvLeft );
				const col1 = tex1.sample( uvRight );

				const sideMask = smoothstep( splitX.sub( aa ), splitX.add( aa ), uv.x );
				let comp = mix( col0, col1, sideMask );

				const dist = abs( uv.x.sub( splitX ) );
				const activeGutter = smoothstep( float( 0.001 ), float( 0.02 ), splitX )
					.mul( smoothstep( float( 0.001 ), float( 0.02 ), float( 1.0 ).sub( splitX ) ) );
				const borderMask = float( 1.0 ).sub( smoothstep( max( halfG.sub( aa ), float( 0.0 ) ), halfG.add( aa ), dist ) )
					.mul( step( float( 0.0001 ), gutterW ) )
					.mul( activeGutter );

				comp = vec4( mix( comp.rgb, gutterCol, borderMask ), max( comp.a, borderMask ) );
				return comp;

			}

			if ( layout === SPLIT_LAYOUTS.TOP_BOTTOM ) {

				const splitY = clamp( wipeU, float( 0.0 ), float( 1.0 ) );
				const uvTop = alignWipe
					? uv
					: clamp( vec2( uv.x, uv.y.sub( splitY.mul( 0.5 ) ).add( 0.5 ) ), vec2( 0.001 ), vec2( 0.999 ) );
				const uvBot = alignWipe
					? uv
					: clamp( vec2( uv.x, uv.y.sub( splitY.add( float( 1.0 ).sub( splitY ).mul( 0.5 ) ) ).add( 0.5 ) ), vec2( 0.001 ), vec2( 0.999 ) );

				const col0 = tex0.sample( uvTop );
				const col1 = tex1.sample( uvBot );

				const sideMask = smoothstep( splitY.sub( aa ), splitY.add( aa ), uv.y );
				let comp = mix( col0, col1, sideMask );

				const dist = abs( uv.y.sub( splitY ) );
				const activeGutter = smoothstep( float( 0.001 ), float( 0.02 ), splitY )
					.mul( smoothstep( float( 0.001 ), float( 0.02 ), float( 1.0 ).sub( splitY ) ) );
				const borderMask = float( 1.0 ).sub( smoothstep( max( halfG.sub( aa ), float( 0.0 ) ), halfG.add( aa ), dist ) )
					.mul( step( float( 0.0001 ), gutterW ) )
					.mul( activeGutter );

				comp = vec4( mix( comp.rgb, gutterCol, borderMask ), max( comp.a, borderMask ) );
				return comp;

			}

			if ( layout === SPLIT_LAYOUTS.MANGA_DIAGONAL_3 ) {

				// Dramatic diagonal 3-panel anime/comic split with crisp ink gutters & frame border
				const shift = clamp( wipeU, float( 0.0 ), float( 1.0 ) ).sub( 0.5 ).mul( 0.45 );
				const slopeOffset = uv.y.sub( 0.5 ).mul( slantU );
				const line1 = float( 0.3333 ).add( shift ).add( slopeOffset );
				const line2 = float( 0.6667 ).add( shift ).add( slopeOffset );

				const uv0 = alignWipe
					? uv
					: clamp( vec2( uv.x.sub( float( 0.1667 ).add( shift.mul( 0.5 ) ) ).add( 0.5 ), uv.y ), vec2( 0.001 ), vec2( 0.999 ) );
				const uv1 = alignWipe
					? uv
					: clamp( vec2( uv.x.sub( float( 0.5 ).add( shift ) ).add( 0.5 ), uv.y ), vec2( 0.001 ), vec2( 0.999 ) );
				const uv2 = alignWipe
					? uv
					: clamp( vec2( uv.x.sub( float( 0.8333 ).add( shift.mul( 0.5 ) ) ).add( 0.5 ), uv.y ), vec2( 0.001 ), vec2( 0.999 ) );

				const col0 = tex0.sample( uv0 );
				const col1 = tex1.sample( uv1 );
				const col2 = tex2.sample( uv2 );

				const m1 = smoothstep( line1.sub( aa ), line1.add( aa ), uv.x );
				const m2 = smoothstep( line2.sub( aa ), line2.add( aa ), uv.x );
				let comp = mix( col0, col1, m1 );
				comp = mix( comp, col2, m2 );

				// True perpendicular Euclidean distance to diagonal slash lines
				const invNorm = float( 1.0 ).div( sqrt( float( 1.0 ).add( slantU.mul( slantU ) ) ) );
				const dist1 = abs( uv.x.sub( line1 ) ).mul( invNorm );
				const dist2 = abs( uv.x.sub( line2 ) ).mul( invNorm );
				const edgeDist = min( min( uv.x, float( 1.0 ).sub( uv.x ) ), min( uv.y, float( 1.0 ).sub( uv.y ) ) );

				const ink1 = float( 1.0 ).sub( smoothstep( max( halfG.sub( aa ), float( 0.0 ) ), halfG.add( aa ), dist1 ) );
				const ink2 = float( 1.0 ).sub( smoothstep( max( halfG.sub( aa ), float( 0.0 ) ), halfG.add( aa ), dist2 ) );
				const outerInk = float( 1.0 ).sub( smoothstep( max( halfG.mul( 0.75 ).sub( aa ), float( 0.0 ) ), halfG.mul( 0.75 ).add( aa ), edgeDist ) );
				const inkMask = max( max( ink1, ink2 ), outerInk ).mul( step( float( 0.0001 ), gutterW ) );

				comp = vec4( mix( comp.rgb, gutterCol, inkMask ), max( comp.a, inkMask ) );
				return comp;

			}

			if ( layout === SPLIT_LAYOUTS.QUAD_GRID ) {

				const splitX = clamp( wipeU, float( 0.1 ), float( 0.9 ) );
				const splitY = float( 0.5 );

				const uLeft = clamp( uv.x.div( max( splitX, float( 0.001 ) ) ), float( 0.001 ), float( 0.999 ) );
				const uRight = clamp( uv.x.sub( splitX ).div( max( float( 1.0 ).sub( splitX ), float( 0.001 ) ) ), float( 0.001 ), float( 0.999 ) );
				const vTop = clamp( uv.y.div( splitY ), float( 0.001 ), float( 0.999 ) );
				const vBot = clamp( uv.y.sub( splitY ).div( float( 1.0 ).sub( splitY ) ), float( 0.001 ), float( 0.999 ) );

				const colTL = tex0.sample( vec2( uLeft, vTop ) );
				const colTR = tex1.sample( vec2( uRight, vTop ) );
				const colBL = tex2.sample( vec2( uLeft, vBot ) );
				const colBR = tex3.sample( vec2( uRight, vBot ) );

				const mx = smoothstep( splitX.sub( aa ), splitX.add( aa ), uv.x );
				const my = smoothstep( splitY.sub( aa ), splitY.add( aa ), uv.y );
				const topRow = mix( colTL, colTR, mx );
				const botRow = mix( colBL, colBR, mx );
				let comp = mix( topRow, botRow, my );

				const dX = abs( uv.x.sub( splitX ) );
				const dY = abs( uv.y.sub( splitY ) );
				const bX = float( 1.0 ).sub( smoothstep( max( halfG.sub( aa ), float( 0.0 ) ), halfG.add( aa ), dX ) );
				const bY = float( 1.0 ).sub( smoothstep( max( halfG.sub( aa ), float( 0.0 ) ), halfG.add( aa ), dY ) );
				const borderMask = max( bX, bY ).mul( step( float( 0.0001 ), gutterW ) );

				comp = vec4( mix( comp.rgb, gutterCol, borderMask ), max( comp.a, borderMask ) );
				return comp;

			}

			// PIP_CORNER — Picture-in-Picture corner inset over full-frame Panel 0
			const bgCol = tex0.sample( uv );
			const pipReveal = clamp( wipeU.mul( 2.0 ), float( 0.0 ), float( 1.0 ) );
			const rMin = vec2( pipRectU.x, pipRectU.y );
			const rMax = vec2( pipRectU.z, pipRectU.w );
			const rCenter = rMin.add( rMax ).mul( 0.5 );
			const rHalf = max( rMax.sub( rMin ).mul( 0.5 ).mul( pipReveal ), vec2( 0.0001 ) );
			const boxMin = rCenter.sub( rHalf );
			const boxMax = rCenter.add( rHalf );

			const pipUv = clamp( uv.sub( boxMin ).div( max( boxMax.sub( boxMin ), vec2( 0.0001 ) ) ), vec2( 0.001 ), vec2( 0.999 ) );
			const pipCol = tex1.sample( pipUv );

			// Signed box distance from PiP rectangle
			const dBox = max( abs( uv.sub( rCenter ) ).sub( rHalf ).x, abs( uv.sub( rCenter ) ).sub( rHalf ).y );
			const insidePip = float( 1.0 ).sub( smoothstep( aa.negate(), aa, dBox ) ).mul( step( float( 0.005 ), pipReveal ) );
			const outerFrame = float( 1.0 ).sub( smoothstep( halfG.sub( aa ), halfG.add( aa ), dBox ) )
				.mul( step( float( 0.0001 ), gutterW ) )
				.mul( step( float( 0.005 ), pipReveal ) );

			let comp = mix( bgCol, vec4( gutterCol, float( 1.0 ) ), outerFrame );
			comp = mix( comp, pipCol, insidePip );
			return comp;

		} );

		return build();

	}

}

/**
 * Composites 2, 3, or 4 independent video or render-pass texture nodes simultaneously in
 * `SIDE_BY_SIDE`, `TOP_BOTTOM`, `MANGA_DIAGONAL_3`, `QUAD_GRID`, or `PIP_CORNER` with live
 * `gutterWidth`, `gutterColor`, `diagonalSlant`, and `wipeProgress` uniforms.
 *
 * @tsl
 * @function
 * @param {Array<Node>} panelNodes - 2 to 4 color or texture nodes.
 * @param {Object} [options={}] - Layout & border options.
 * @param {string} [options.layout='SIDE_BY_SIDE'] - Layout key from {@link SPLIT_LAYOUTS}.
 * @param {(number|Node<float>)} [options.gutterWidth=0.012] - Divider / ink border width in UV units.
 * @param {(Color|Vector3|Array<number>|string|number|Node<vec3>)} [options.gutterColor=[ 0.04, 0.04, 0.06 ]] - Divider / ink border RGB color.
 * @param {(number|Node<float>)} [options.diagonalSlant=0.18] - Diagonal panel slash slant for `MANGA_DIAGONAL_3`.
 * @param {(number|Node<float>)} [options.wipeProgress=0.5] - Split wipe / reveal progress in `[ 0, 1 ]`.
 * @param {(Vector4|Array<number>|Node<vec4>)} [options.pipRect=[ 0.64, 0.64, 0.96, 0.96 ]] - Normalized PiP bounds `[ x0, y0, x1, y1 ]`.
 * @param {boolean} [options.alignWipe=false] - Sample raw aligned UVs (A/B compare) instead of panel-centered crops.
 * @param {?Node<vec2>} [options.uvNode=null] - Optional custom UV node (defaults to `screenUV`).
 * @return {Node<vec4>} Multi-panel composited RGBA node with live layout uniforms.
 */
export function multiPanelCompositeNode( panelNodes, options = {} ) {

	return nodeObject( new MultiPanelCompositeNode( panelNodes, options ) );

}

/**
 * Chainable multi-layer WebGPU TSL Video Compositor (`Node` subclass).
 *
 * Stacks arbitrary blended layers ({@link BLEND_MODES} + optional masks) and chroma-keyed
 * despilled foreground plates atop a base plate, with pure-time deterministic `evaluate( timeSeconds )`.
 *
 * @augments Node
 */
export class VideoCompositorNode extends Node {

	static get type() {

		return 'VideoCompositorNode';

	}

	/**
	 * Constructs a multi-layer video compositor node.
	 *
	 * @param {Node<vec4>} baseNode - Base background color or texture node.
	 * @param {Object} [options={}] - Initial compositor configuration.
	 * @param {Array<Object>} [options.layers] - Optional initial array of layer descriptors.
	 * @param {(number|Node<float>)} [options.time=0.0] - Initial timeline time in seconds.
	 * @param {(number|Node<float>)} [options.masterOpacity=1.0] - Master blend opacity multiplier for stacked layers.
	 */
	constructor( baseNode, options = {} ) {

		super( 'vec4' );
		this.isVideoCompositorNode = true;

		const opts = options || {};
		this.baseNode = nodeObject( baseNode );
		this.time = _toFloatU( opts.time, 0.0 );
		this.masterOpacity = _toFloatU( opts.masterOpacity, 1.0 );
		this.layers = [];

		if ( Array.isArray( opts.layers ) ) {

			for ( let i = 0; i < opts.layers.length; i ++ ) {

				const desc = opts.layers[ i ];
				if ( ! desc || ! desc.node ) continue;

				if ( desc.type === 'chromaKey' ) {

					this.addChromaKeyLayer( desc.node, desc );

				} else {

					this.addLayer( desc.node, desc );

				}

			}

		}

	}

	/**
	 * Appends a blended layer onto the compositor stack.
	 *
	 * @param {Node<vec4>} topNode - Layer color or texture node.
	 * @param {Object} [options={}] - Layer blend & animation options.
	 * @param {string} [options.name] - Optional layer lookup name.
	 * @param {string} [options.mode='NORMAL'] - Blend mode from {@link BLEND_MODES}.
	 * @param {(number|Node<float>)} [options.opacity=1.0] - Live opacity uniform.
	 * @param {?Node} [options.maskNode=null] - Optional wipe/shape mask node.
	 * @param {boolean} [options.invertMask=false] - Invert mask polarity.
	 * @param {boolean} [options.useTopAlpha=true] - Respect top layer alpha.
	 * @param {?(number|Node<float>)} [options.maskThreshold=null] - Optional mask threshold.
	 * @param {(number|Node<float>)} [options.maskFeather=0.06] - Optional mask feather width.
	 * @param {?Function} [options.onEvaluate=null] - Optional pure-time `( timeSeconds, layer ) => void` callback.
	 * @return {VideoCompositorNode} This compositor for chaining.
	 */
	addLayer( topNode, options = {} ) {

		const opts = options || {};
		const opacityU = _toFloatU( opts.opacity, 1.0 );
		const entry = {
			type: 'blend',
			name: opts.name || `layer_${ this.layers.length }`,
			node: nodeObject( topNode ),
			mode: _resolveBlendMode( opts.mode !== undefined ? opts.mode : opts.blendMode ),
			opacity: opacityU,
			maskNode: opts.maskNode ? nodeObject( opts.maskNode ) : null,
			invertMask: Boolean( opts.invertMask ),
			useTopAlpha: opts.useTopAlpha !== false,
			maskThreshold: opts.maskThreshold !== undefined && opts.maskThreshold !== null
				? _toFloatU( opts.maskThreshold, 0.5 )
				: null,
			maskFeather: _toFloatU( opts.maskFeather, 0.06 ),
			onEvaluate: typeof opts.onEvaluate === 'function' ? opts.onEvaluate : null
		};

		this.layers.push( entry );
		return this;

	}

	/**
	 * Appends a green/blue-screen chroma-keyed + despilled foreground layer onto the stack.
	 *
	 * @param {Node<vec4>} fgNode - Chroma-keyed foreground color node.
	 * @param {Object} [options={}] - Chroma key & spill suppression options.
	 * @return {VideoCompositorNode} This compositor for chaining.
	 */
	addChromaKeyLayer( fgNode, options = {} ) {

		const opts = options || {};
		const entry = {
			type: 'chromaKey',
			name: opts.name || `chroma_${ this.layers.length }`,
			node: nodeObject( fgNode ),
			opacity: _toFloatU( opts.opacity, 1.0 ),
			keyColor: _toVec3U( opts.keyColor, [ 0.0, 0.72, 0.16 ] ),
			similarity: _toFloatU( opts.similarity, 0.26 ),
			smoothness: _toFloatU( opts.smoothness, 0.12 ),
			spillSuppression: _toFloatU( opts.spillSuppression, 0.85 ),
			edgeLightWrap: _toFloatU( opts.edgeLightWrap, 0.0 ),
			onEvaluate: typeof opts.onEvaluate === 'function' ? opts.onEvaluate : null
		};

		this.layers.push( entry );
		return this;

	}

	/**
	 * Retrieves a layer entry by numeric index or string name.
	 *
	 * @param {(number|string)} indexOrName - Layer index or name.
	 * @return {?Object} Layer descriptor or `null`.
	 */
	getLayer( indexOrName ) {

		if ( typeof indexOrName === 'number' ) {

			return this.layers[ indexOrName ] || null;

		}

		for ( let i = 0; i < this.layers.length; i ++ ) {

			if ( this.layers[ i ].name === indexOrName ) return this.layers[ i ];

		}

		return null;

	}

	/**
	 * Removes a layer entry by index or name.
	 *
	 * @param {(number|string)} indexOrName - Layer index or name.
	 * @return {boolean} `true` if a layer was removed.
	 */
	removeLayer( indexOrName ) {

		let idx = - 1;

		if ( typeof indexOrName === 'number' ) {

			idx = indexOrName;

		} else {

			for ( let i = 0; i < this.layers.length; i ++ ) {

				if ( this.layers[ i ].name === indexOrName ) {

					idx = i;
					break;

				}

			}

		}

		if ( idx >= 0 && idx < this.layers.length ) {

			this.layers.splice( idx, 1 );
			return true;

		}

		return false;

	}

	/**
	 * Pure-time deterministic evaluation updating timeline uniforms and per-layer callbacks.
	 *
	 * @param {number} timeSeconds - Absolute timeline timestamp in seconds.
	 * @return {VideoCompositorNode} This compositor for chaining.
	 */
	evaluate( timeSeconds ) {

		const t = Number( timeSeconds ) || 0;

		if ( this.time && this.time.isUniformNode ) {

			this.time.value = t;

		}

		for ( let i = 0; i < this.layers.length; i ++ ) {

			const layer = this.layers[ i ];

			if ( layer.onEvaluate ) {

				layer.onEvaluate( t, layer );

			}

		}

		return this;

	}

	setup( builder ) {

		let current = _ensureVec4( this.baseNode, builder );
		const masterU = this.masterOpacity;

		for ( let i = 0; i < this.layers.length; i ++ ) {

			const layer = this.layers[ i ];

			if ( layer.type === 'chromaKey' ) {

				const keyed = new ChromaKeyDespillNode( layer.node, current, {
					keyColor: layer.keyColor,
					similarity: layer.similarity,
					smoothness: layer.smoothness,
					spillSuppression: layer.spillSuppression,
					edgeLightWrap: layer.edgeLightWrap
				} );
				const effOp = clamp( layer.opacity.mul( masterU ), float( 0.0 ), float( 1.0 ) );
				current = mix( current, keyed, effOp );

			} else {

				const effOp = clamp( layer.opacity.mul( masterU ), float( 0.0 ), float( 1.0 ) );
				current = new BlendLayersNode( current, layer.node, {
					mode: layer.mode,
					opacity: effOp,
					maskNode: layer.maskNode,
					invertMask: layer.invertMask,
					useTopAlpha: layer.useTopAlpha,
					maskThreshold: layer.maskThreshold,
					maskFeather: layer.maskFeather
				} );

			}

		}

		return current;

	}

}

/**
 * Factory helper wrapping `baseNode` in a chainable {@link VideoCompositorNode}.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} baseNode - Base background color or texture node.
 * @param {Object} [options={}] - Compositor configuration options.
 * @return {VideoCompositorNode} Chainable WebGPU video compositor node.
 */
export function videoCompositor( baseNode, options = {} ) {

	return nodeObject( new VideoCompositorNode( baseNode, options ) );

}

export default VideoCompositorNode;
