/**
 * WebGPU TSL Studio VFX Shadow Catcher, Holdout Matte Occluder & Video Plate Integration Kit
 * for Rusty3JS v0.8.0.
 *
 * Implements Blender Shadow Catcher + Nuke Holdout Matte workflows for compositing 3D CG
 * characters, particles, and simulations cleanly into live-action or AI-generated video plates
 * with strictly zero exponential power operations in any TSL/WGSL shader:
 * - {@link createHoldoutMaterial}: Invisible depth-writing occlusion material (`colorWrite: false`,
 *   `depthWrite: true`) so 3D elements walk or fly cleanly behind real-world pillars, doorways,
 *   walls, and furniture aligned to a background plate.
 * - {@link shadowCatcherCompositeNode}: Live-uniform WebGPU TSL compositor combining a video plate,
 *   a 3D CG render pass, a contact/cast shadow catcher pass, and an optional foreground video
 *   holdout matte with live `shadowOpacity`, `shadowTint`, `lightWrap`, and `cgOpacity` uniforms.
 * - {@link ShadowCatcherStage}: Ready-to-use `Group` providing a configurable matte/shadow-receiving
 *   floor plane, `addHoldoutBox()` occluder helpers, and `syncFromScenePalette()` fill/ambient
 *   lighting harmonization from `extractScenePalette()`.
 *
 * @module ShadowCatcherHoldout
 */

import {
	AmbientLight,
	BoxGeometry,
	Color,
	DirectionalLight,
	DoubleSide,
	FrontSide,
	Group,
	HemisphereLight,
	Mesh,
	MeshBasicNodeMaterial,
	MeshStandardMaterial,
	Node,
	PlaneGeometry,
	ShadowMaterial,
	Vector3
} from 'three/webgpu';
import {
	Fn,
	clamp,
	dot,
	float,
	max,
	mix,
	nodeObject,
	smoothstep,
	step,
	uniform,
	vec3,
	vec4
} from 'three/tsl';

const LUMA_WEIGHTS = [ 0.2126, 0.7152, 0.0722 ];

/**
 * Wraps a scalar or existing TSL `Node` in a live `UniformNode<float>`.
 *
 * @private
 * @param {any} value - Numeric value or TSL node.
 * @param {number} fallback - Fallback value when `value` is omitted.
 * @return {Node<float>} Float uniform node or passed node.
 */
function _toFloatU( value, fallback ) {

	if ( value && value.isNode ) return value;
	return uniform( value !== undefined && value !== null ? Number( value ) : fallback );

}

/**
 * Wraps a color-like value or existing TSL `Node` in a live `UniformNode<vec3>`.
 *
 * @private
 * @param {any} value - `Color`, `Vector3`, RGB array, hex/CSS color, or TSL node.
 * @param {Array<number>} fallback - Fallback `[ r, g, b ]` triple.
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
 * Parses a flexible color input (`Color`, `[ r, g, b ]`, hex number, or CSS string) into a `Color`.
 *
 * @private
 * @param {any} input - Color-like value.
 * @param {Color} fallback - Fallback color.
 * @return {Color} Resolved `Color` instance.
 */
function _parseColor( input, fallback ) {

	if ( input && input.isColor ) return input.clone();

	if ( Array.isArray( input ) && input.length >= 3 ) {

		return new Color( Number( input[ 0 ] ) || 0, Number( input[ 1 ] ) || 0, Number( input[ 2 ] ) || 0 );

	}

	if ( typeof input === 'number' || typeof input === 'string' ) {

		return new Color( input );

	}

	return fallback.clone();

}

/**
 * Parses a flexible 3D tuple/object/scalar into `[ x, y, z ]`.
 *
 * @private
 * @param {any} input - Array, `Vector3`, `Euler`, `{ x, y, z }`, or scalar.
 * @param {Array<number>} fallback - Fallback `[ x, y, z ]`.
 * @return {Array<number>} Normalized 3-element array.
 */
function _parseVec3( input, fallback ) {

	if ( typeof input === 'number' && Number.isFinite( input ) ) {

		return [ input, input, input ];

	}

	if ( Array.isArray( input ) && input.length >= 3 ) {

		return [
			Number.isFinite( Number( input[ 0 ] ) ) ? Number( input[ 0 ] ) : fallback[ 0 ],
			Number.isFinite( Number( input[ 1 ] ) ) ? Number( input[ 1 ] ) : fallback[ 1 ],
			Number.isFinite( Number( input[ 2 ] ) ) ? Number( input[ 2 ] ) : fallback[ 2 ]
		];

	}

	if ( input && typeof input === 'object' ) {

		return [
			Number.isFinite( Number( input.x ) ) ? Number( input.x ) : fallback[ 0 ],
			Number.isFinite( Number( input.y ) ) ? Number( input.y ) : fallback[ 1 ],
			Number.isFinite( Number( input.z ) ) ? Number( input.z ) : fallback[ 2 ]
		];

	}

	return [ fallback[ 0 ], fallback[ 1 ], fallback[ 2 ] ];

}

/**
 * Ensures any TSL color node produces `vec4`, promoting `vec3`, `vec2`, or scalar nodes cleanly.
 *
 * @private
 * @param {Node} colorNode - Upstream color node.
 * @param {Object} builder - Active TSL node builder.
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
 * Extracts a `[ 0, 1 ]` scalar mask value from a scalar or vector TSL node.
 *
 * @private
 * @param {Node} maskNode - Mask node (`float`, `vec3`, or `vec4`).
 * @param {Object} builder - Active TSL node builder.
 * @param {string} [mode='auto'] - Channel selection (`'auto'`, `'alpha'`, `'red'`, `'luma'`, `'invertedLuma'`).
 * @return {Node<float>} Scalar mask node in `[ 0, 1 ]`.
 */
function _extractShadowOrMatteScalar( maskNode, builder, mode = 'auto' ) {

	const type = maskNode.getNodeType( builder );

	if ( type === 'float' || type === 'int' || type === 'uint' ) {

		return clamp( float( maskNode ), float( 0.0 ), float( 1.0 ) );

	}

	const lumaWeights = vec3( LUMA_WEIGHTS[ 0 ], LUMA_WEIGHTS[ 1 ], LUMA_WEIGHTS[ 2 ] );

	if ( type === 'vec3' ) {

		const luma = dot( maskNode, lumaWeights );

		if ( mode === 'red' ) return clamp( maskNode.r, float( 0.0 ), float( 1.0 ) );
		if ( mode === 'invertedLuma' ) return clamp( float( 1.0 ).sub( luma ), float( 0.0 ), float( 1.0 ) );
		return clamp( luma, float( 0.0 ), float( 1.0 ) );

	}

	if ( type === 'vec2' ) {

		return clamp( maskNode.x, float( 0.0 ), float( 1.0 ) );

	}

	const v4 = maskNode;
	const luma = dot( v4.rgb, lumaWeights );

	if ( mode === 'alpha' ) {

		return clamp( v4.a, float( 0.0 ), float( 1.0 ) );

	}

	if ( mode === 'red' ) {

		return clamp( v4.r, float( 0.0 ), float( 1.0 ) );

	}

	if ( mode === 'luma' ) {

		return clamp( luma, float( 0.0 ), float( 1.0 ) );

	}

	if ( mode === 'invertedLuma' ) {

		return clamp( float( 1.0 ).sub( luma ).mul( clamp( v4.a, float( 0.0 ), float( 1.0 ) ) ), float( 0.0 ), float( 1.0 ) );

	}

	// 'auto': handles both transparent ShadowMaterial passes (rgb=0, a=shadow) and opaque grayscale masks (rgb=shadow, a=1)
	const hasPartialAlpha = step( v4.a, float( 0.995 ) );
	return clamp( mix( luma, v4.a, hasPartialAlpha ), float( 0.0 ), float( 1.0 ) );

}

/**
 * Creates an invisible depth-writing holdout occlusion material (`colorWrite: false`, `depthWrite: true`)
 * so 3D characters, volumetric fire, particles, or debris pass cleanly BEHIND real-world pillars,
 * doorways, walls, or furniture aligned to an existing video plate.
 *
 * Includes a `setDebugVisible( visible )` helper to temporarily display semi-transparent magenta
 * proxy geometry while aligning holdout meshes to live-action footage.
 *
 * @param {Object} [options={}] - Holdout material configuration.
 * @param {boolean} [options.colorWrite=false] - Whether to write color channels (`false` for invisible depth-only holdout).
 * @param {boolean} [options.depthWrite=true] - Whether to write to the depth buffer.
 * @param {boolean} [options.depthTest=true] - Whether to perform depth testing.
 * @param {number} [options.side] - Face culling side (`FrontSide` default, or `DoubleSide` when `doubleSide` is `true`).
 * @param {boolean} [options.doubleSide=false] - Shortcut to use `DoubleSide` for thin doorway/wall planes.
 * @param {boolean} [options.polygonOffset=false] - Optional polygon offset toggle to prevent coplanar Z-fighting.
 * @param {number} [options.polygonOffsetFactor=0] - Polygon offset factor.
 * @param {number} [options.polygonOffsetUnits=0] - Polygon offset units.
 * @param {boolean} [options.debugVisible=false] - Show translucent alignment overlay instead of invisible holdout.
 * @param {(Color|number|string)} [options.debugColor=0xff22aa] - Debug overlay color when `debugVisible` is `true`.
 * @param {number} [options.debugOpacity=0.35] - Debug overlay opacity when `debugVisible` is `true`.
 * @param {boolean} [options.wireframe=false] - Render debug overlay as wireframe.
 * @param {string} [options.name='HoldoutMaterial'] - Material name.
 * @return {MeshBasicNodeMaterial} Configured WebGPU/WebGL-compatible depth holdout material.
 */
export function createHoldoutMaterial( options = {} ) {

	const opts = options || {};
	const debugVisible = Boolean( opts.debugVisible );
	const debugOpacity = opts.debugOpacity !== undefined ? Math.max( 0.05, Math.min( 1.0, Number( opts.debugOpacity ) ) ) : 0.35;
	const debugColor = opts.debugColor !== undefined ? opts.debugColor : 0xff22aa;
	const defaultColorWrite = opts.colorWrite !== undefined ? Boolean( opts.colorWrite ) : false;
	const side = opts.side !== undefined ? opts.side : ( opts.doubleSide ? DoubleSide : FrontSide );

	const material = new MeshBasicNodeMaterial( {
		color: new Color( debugColor ),
		colorWrite: debugVisible ? true : defaultColorWrite,
		depthWrite: opts.depthWrite !== undefined ? Boolean( opts.depthWrite ) : true,
		depthTest: opts.depthTest !== undefined ? Boolean( opts.depthTest ) : true,
		transparent: debugVisible,
		opacity: debugVisible ? debugOpacity : 1.0,
		wireframe: Boolean( opts.wireframe ),
		side,
		polygonOffset: Boolean( opts.polygonOffset ),
		polygonOffsetFactor: Number( opts.polygonOffsetFactor ) || 0,
		polygonOffsetUnits: Number( opts.polygonOffsetUnits ) || 0
	} );

	material.name = opts.name || 'HoldoutMaterial';
	material.isHoldoutMaterial = true;
	material.userData.isHoldout = true;
	material.userData.debugVisible = debugVisible;
	material.userData.debugOpacity = debugOpacity;

	/**
	 * Toggles translucent alignment visualization on or off without recreating the material.
	 *
	 * @param {boolean} visible - `true` for alignment preview, `false` for invisible depth holdout.
	 * @return {MeshBasicNodeMaterial} This material for chaining.
	 */
	material.setDebugVisible = function ( visible ) {

		const show = Boolean( visible );
		material.userData.debugVisible = show;
		material.colorWrite = show ? true : defaultColorWrite;
		material.transparent = show;
		material.opacity = show ? material.userData.debugOpacity : 1.0;
		material.needsUpdate = true;
		return material;

	};

	return material;

}

/**
 * WebGPU TSL `Node` compositing a 3D CG render pass, a contact/cast shadow catcher pass, and an
 * optional foreground video holdout matte onto an existing live-action or AI video plate.
 *
 * Uses strictly polynomial/linear TSL math with zero exponential power instructions.
 *
 * @augments Node
 */
export class ShadowCatcherCompositeNode extends Node {

	static get type() {

		return 'ShadowCatcherCompositeNode';

	}

	/**
	 * Constructs a shadow-catcher & holdout video compositor node.
	 *
	 * @param {Node<vec4>} videoPlateNode - Background video plate color node.
	 * @param {Node<vec4>} cgColorNode - 3D CG render pass color node (RGBA over transparent background).
	 * @param {?Node} [shadowMaskNode=null] - Optional shadow catcher pass or scalar shadow density mask node.
	 * @param {Object} [options={}] - Live compositor uniforms and matte options.
	 */
	constructor( videoPlateNode, cgColorNode, shadowMaskNode = null, options = {} ) {

		super( 'vec4' );
		this.isShadowCatcherCompositeNode = true;

		const opts = options || {};
		this.videoPlateNode = nodeObject( videoPlateNode );
		this.cgColorNode = nodeObject( cgColorNode );
		this.shadowMaskNode = shadowMaskNode ? nodeObject( shadowMaskNode ) : null;

		const holdoutSource = opts.holdoutMatteNode !== undefined
			? opts.holdoutMatteNode
			: ( opts.foregroundMatteNode !== undefined ? opts.foregroundMatteNode : null );
		this.holdoutMatteNode = holdoutSource ? nodeObject( holdoutSource ) : null;

		this.shadowOpacity = _toFloatU( opts.shadowOpacity, 0.72 );
		this.shadowTint = _toVec3U( opts.shadowTint, [ 0.06, 0.08, 0.14 ] );
		this.lightWrap = _toFloatU( opts.lightWrap, 0.22 );
		this.cgOpacity = _toFloatU( opts.cgOpacity, 1.0 );
		this.shadowSoftness = _toFloatU( opts.shadowSoftness, 0.0 );
		this.time = _toFloatU( opts.time, 0.0 );

		this.shadowChannel = typeof opts.shadowChannel === 'string' ? opts.shadowChannel : 'auto';
		this.holdoutChannel = typeof opts.holdoutChannel === 'string' ? opts.holdoutChannel : 'red';
		this.invertHoldoutMatte = Boolean( opts.invertHoldoutMatte );
		this.shadowOnHoldout = Boolean( opts.shadowOnHoldout );
		this.premultipliedCG = Boolean( opts.premultipliedCG );
		this.onEvaluate = typeof opts.onEvaluate === 'function' ? opts.onEvaluate : null;

	}

	/**
	 * Pure-time deterministic evaluation hook updating the node's timeline uniform and optional callback.
	 *
	 * @param {number} timeSeconds - Absolute timeline timestamp in seconds.
	 * @return {ShadowCatcherCompositeNode} This node for chaining.
	 */
	evaluate( timeSeconds ) {

		const t = Number( timeSeconds ) || 0;

		if ( this.time && this.time.isUniformNode ) {

			this.time.value = t;

		}

		if ( this.onEvaluate ) {

			this.onEvaluate( t, this );

		}

		return this;

	}

	setup( builder ) {

		const plate4 = _ensureVec4( this.videoPlateNode, builder );
		const cg4 = _ensureVec4( this.cgColorNode, builder );
		const shadowScalar = this.shadowMaskNode
			? _extractShadowOrMatteScalar( this.shadowMaskNode, builder, this.shadowChannel )
			: null;
		const holdoutScalar = this.holdoutMatteNode
			? _extractShadowOrMatteScalar( this.holdoutMatteNode, builder, this.holdoutChannel )
			: null;

		const shadowOpacityU = this.shadowOpacity;
		const shadowTintU = this.shadowTint;
		const lightWrapU = this.lightWrap;
		const cgOpacityU = this.cgOpacity;
		const shadowSoftnessU = this.shadowSoftness;
		const invertHoldout = this.invertHoldoutMatte;
		const shadowOnHoldout = this.shadowOnHoldout;
		const premultipliedCG = this.premultipliedCG;

		const LUMA_W = vec3( LUMA_WEIGHTS[ 0 ], LUMA_WEIGHTS[ 1 ], LUMA_WEIGHTS[ 2 ] );

		const build = Fn( () => {

			// 1. Optional foreground live-action / AI-video holdout matte (1 = foreground subject in front of CG)
			let holdoutMask = float( 0.0 );

			if ( holdoutScalar !== null ) {

				holdoutMask = clamp( holdoutScalar, float( 0.0 ), float( 1.0 ) );

				if ( invertHoldout ) {

					holdoutMask = float( 1.0 ).sub( holdoutMask );

				}

			}

			const cgVisibility = float( 1.0 ).sub( holdoutMask );

			// 2. Contact & cast shadow catcher darkening onto the background video plate
			let shadowedPlateRGB = plate4.rgb;

			if ( shadowScalar !== null ) {

				const rawShadow = clamp( shadowScalar, float( 0.0 ), float( 1.0 ) );
				const shapedShadow = rawShadow.mul( rawShadow ).mul( float( 3.0 ).sub( rawShadow.mul( 2.0 ) ) );
				const softBlend = clamp( shadowSoftnessU, float( 0.0 ), float( 1.0 ) );
				const shadowDensity = mix( rawShadow, shapedShadow, softBlend );

				let shadowWeight = clamp( shadowDensity.mul( clamp( shadowOpacityU, float( 0.0 ), float( 1.0 ) ) ), float( 0.0 ), float( 1.0 ) );

				if ( ! shadowOnHoldout ) {

					shadowWeight = shadowWeight.mul( cgVisibility );

				}

				const tintClamped = clamp( shadowTintU, vec3( 0.0 ), vec3( 1.0 ) );
				const tintedFloor = plate4.rgb.mul( tintClamped );
				shadowedPlateRGB = mix( plate4.rgb, tintedFloor, shadowWeight );

			}

			// 3. CG pass unpremultiplication (optional) & silhouette light-wrap from background plate
			const rawCgAlpha = clamp( cg4.a, float( 0.0 ), float( 1.0 ) );
			const cgRGB = premultipliedCG
				? cg4.rgb.div( max( rawCgAlpha, float( 0.0001 ) ) )
				: cg4.rgb;

			const cgAlpha = clamp( rawCgAlpha.mul( clamp( cgOpacityU, float( 0.0 ), float( 1.0 ) ) ).mul( cgVisibility ), float( 0.0 ), float( 1.0 ) );

			const wrapStrength = clamp( lightWrapU, float( 0.0 ), float( 1.0 ) );
			const plateLuma = dot( plate4.rgb, LUMA_W );
			const brightPlate = plate4.rgb.mul( smoothstep( float( 0.2 ), float( 1.0 ), plateLuma ) );

			// Quadratic silhouette fringe peaking at 1.0 along semi-transparent CG & holdout edges
			const cgEdge = rawCgAlpha.mul( float( 1.0 ).sub( rawCgAlpha ) ).mul( 4.0 );
			const holdoutEdge = holdoutMask.mul( cgVisibility ).mul( 4.0 );
			const rimZone = max( cgEdge, holdoutEdge );
			const wrappedCgRGB = cgRGB.add( brightPlate.mul( wrapStrength ).mul( rimZone.mul( 0.65 ).add( 0.12 ) ) );

			// 4. Final composite of CG over shadow-caught video plate
			const outRGB = mix( shadowedPlateRGB, wrappedCgRGB, cgAlpha );
			const outA = clamp( max( plate4.a, cgAlpha ), float( 0.0 ), float( 1.0 ) );

			return vec4( max( outRGB, vec3( 0.0 ) ), outA );

		} );

		return build();

	}

}

/**
 * Composites a 3D CG render pass, a contact/cast shadow catcher pass, and an optional foreground
 * video holdout matte cleanly onto an existing video plate with live `shadowOpacity`, `shadowTint`,
 * `lightWrap`, and `cgOpacity` uniforms.
 *
 * Uses zero exponential power calls in generated WGSL/GLSL shaders.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} videoPlateNode - Background video plate color node.
 * @param {Node<vec4>} cgColorNode - 3D CG render pass color node (RGBA over transparent background).
 * @param {?Node} [shadowMaskNode=null] - Optional shadow catcher pass or scalar shadow density mask node.
 * @param {Object} [options={}] - Compositing options.
 * @param {(number|Node<float>)} [options.shadowOpacity=0.72] - Live cast/contact shadow opacity in `[ 0, 1 ]`.
 * @param {(Color|Vector3|Array<number>|string|number|Node<vec3>)} [options.shadowTint=[ 0.06, 0.08, 0.14 ]] - Live shadow floor tint RGB color.
 * @param {(number|Node<float>)} [options.lightWrap=0.22] - Live background plate silhouette light-wrap strength in `[ 0, 1 ]`.
 * @param {(number|Node<float>)} [options.cgOpacity=1.0] - Live 3D CG layer opacity in `[ 0, 1 ]`.
 * @param {(number|Node<float>)} [options.shadowSoftness=0.0] - Optional Hermite contrast shaping on shadow density.
 * @param {?Node} [options.holdoutMatteNode=null] - Optional foreground video holdout matte node (alias `foregroundMatteNode`).
 * @param {boolean} [options.invertHoldoutMatte=false] - Invert foreground holdout matte polarity.
 * @param {boolean} [options.shadowOnHoldout=false] - Allow cast shadows to darken foreground holdout pixels.
 * @param {string} [options.shadowChannel='auto'] - Shadow extraction channel (`'auto'`, `'alpha'`, `'red'`, `'luma'`, `'invertedLuma'`).
 * @param {string} [options.holdoutChannel='red'] - Holdout matte extraction channel (`'red'`, `'alpha'`, `'luma'`, `'auto'`).
 * @param {boolean} [options.premultipliedCG=false] - Set `true` if `cgColorNode` RGB is already premultiplied by alpha.
 * @return {Node<vec4>} Composited RGBA node exposing live `.shadowOpacity`, `.shadowTint`, `.lightWrap`, and `.cgOpacity` uniforms.
 */
export function shadowCatcherCompositeNode( videoPlateNode, cgColorNode, shadowMaskNode = null, options = {} ) {

	return nodeObject( new ShadowCatcherCompositeNode( videoPlateNode, cgColorNode, shadowMaskNode, options ) );

}

/**
 * Studio VFX Shadow Catcher & Depth Holdout Stage (`Group` subclass).
 *
 * Provides a configurable shadow-receiving floor plane (`ShadowMaterial` or matte white
 * `MeshStandardMaterial`), an `addHoldoutBox()` helper for placing invisible depth-only occluders
 * aligned to real-world pillars/walls/furniture in a video plate, and `syncFromScenePalette()`
 * to harmonize fill, ambient, and key lights to the footage's real color grade.
 *
 * @augments Group
 */
export class ShadowCatcherStage extends Group {

	/**
	 * Constructs a shadow catcher & holdout stage.
	 *
	 * @param {Object} [options={}] - Stage configuration options.
	 * @param {number} [options.floorSize=20] - Square floor dimension when `floorWidth`/`floorDepth` are omitted.
	 * @param {number} [options.floorWidth] - Floor plane width along X.
	 * @param {number} [options.floorDepth] - Floor plane depth along Z.
	 * @param {number} [options.floorY=0] - Floor plane Y elevation.
	 * @param {string} [options.floorMode='shadow'] - Floor material mode: `'shadow'` (`ShadowMaterial`) or `'matte'` (`MeshStandardMaterial`).
	 * @param {number} [options.shadowOpacity=0.72] - Initial shadow opacity for `ShadowMaterial`.
	 * @param {(Color|number|string)} [options.shadowColor=0x0a0e18] - Initial shadow color for `ShadowMaterial`.
	 * @param {(Color|number|string)} [options.floorColor=0xffffff] - Albedo color when `floorMode` is `'matte'`.
	 * @param {number} [options.floorRoughness=0.92] - Surface roughness when `floorMode` is `'matte'`.
	 * @param {boolean} [options.includeLights=true] - Include palette-synced ambient, hemisphere, and shadow-casting key lights.
	 * @param {boolean} [options.includeKeyLight=true] - Include a shadow-casting directional key light when `includeLights` is `true`.
	 * @param {Array<number>} [options.keyLightPosition=[ 6, 12, 8 ]] - Initial directional key light position.
	 * @param {number} [options.shadowMapSize=2048] - Directional light shadow map resolution.
	 * @param {boolean} [options.holdoutDebugVisible=false] - Show translucent magenta debug proxies for holdout boxes.
	 * @param {?Function} [options.onEvaluate=null] - Optional pure-time `( timeSeconds, stage ) => void` callback.
	 */
	constructor( options = {} ) {

		super();

		this.isShadowCatcherStage = true;
		this.type = 'ShadowCatcherStage';
		this.name = ( options && options.name ) || 'ShadowCatcherStage';

		const opts = options || {};
		const floorSize = opts.floorSize !== undefined ? Math.max( 0.1, Number( opts.floorSize ) ) : 20;
		this.floorWidth = opts.floorWidth !== undefined ? Math.max( 0.1, Number( opts.floorWidth ) ) : floorSize;
		this.floorDepth = opts.floorDepth !== undefined ? Math.max( 0.1, Number( opts.floorDepth ) ) : floorSize;
		this.floorY = opts.floorY !== undefined ? Number( opts.floorY ) : 0;
		this.floorMode = opts.floorMode === 'matte' || opts.floorMode === 'standard' ? 'matte' : 'shadow';

		this.shadowTint = _parseColor( opts.shadowColor, new Color( 0.06, 0.08, 0.14 ) );
		this.time = 0;
		this.onEvaluate = typeof opts.onEvaluate === 'function' ? opts.onEvaluate : null;

		this._ownedGeometries = [];
		this._ownedMaterials = [];
		this._ownedLights = [];
		this.holdoutMeshes = [];

		// 1. Floor geometry & configurable shadow-catching material
		const floorGeometry = new PlaneGeometry( this.floorWidth, this.floorDepth );
		floorGeometry.rotateX( - Math.PI * 0.5 );
		this._ownedGeometries.push( floorGeometry );

		const floorMaterial = this._createFloorMaterial( this.floorMode, {
			shadowOpacity: opts.shadowOpacity !== undefined ? Number( opts.shadowOpacity ) : 0.72,
			shadowColor: this.shadowTint,
			floorColor: opts.floorColor !== undefined ? opts.floorColor : 0xffffff,
			floorRoughness: opts.floorRoughness !== undefined ? Number( opts.floorRoughness ) : 0.92
		} );
		this._ownedMaterials.push( floorMaterial );

		this.floorMesh = new Mesh( floorGeometry, floorMaterial );
		this.floorMesh.name = 'ShadowCatcherFloor';
		this.floorMesh.position.y = this.floorY;
		this.floorMesh.receiveShadow = true;
		this.floorMesh.castShadow = false;
		this.add( this.floorMesh );

		// 2. Shared invisible depth-writing holdout material
		this.holdoutMaterial = createHoldoutMaterial( {
			debugVisible: Boolean( opts.holdoutDebugVisible ),
			name: 'ShadowCatcherHoldoutMaterial'
		} );
		this._ownedMaterials.push( this.holdoutMaterial );

		// 3. Palette-harmonized stage lighting
		this.ambientLight = null;
		this.hemisphereLight = null;
		this.keyLight = null;

		if ( opts.includeLights !== false ) {

			this.ambientLight = new AmbientLight( 0xd8e0ec, 0.45 );
			this.ambientLight.name = 'ShadowCatcherAmbientFill';
			this.add( this.ambientLight );
			this._ownedLights.push( this.ambientLight );

			this.hemisphereLight = new HemisphereLight( 0xe8f0ff, 0x2a2d36, 0.65 );
			this.hemisphereLight.name = 'ShadowCatcherHemisphereFill';
			this.add( this.hemisphereLight );
			this._ownedLights.push( this.hemisphereLight );

			if ( opts.includeKeyLight !== false ) {

				const keyPos = _parseVec3( opts.keyLightPosition, [ 6, 12, 8 ] );
				const shadowMapSize = Math.max( 256, Math.floor( Number( opts.shadowMapSize ) || 2048 ) );
				const halfSpan = Math.max( this.floorWidth, this.floorDepth ) * 0.55;

				this.keyLight = new DirectionalLight( 0xfff8ef, 2.2 );
				this.keyLight.name = 'ShadowCatcherKeyLight';
				this.keyLight.position.set( keyPos[ 0 ], keyPos[ 1 ], keyPos[ 2 ] );
				this.keyLight.castShadow = true;
				this.keyLight.shadow.mapSize.set( shadowMapSize, shadowMapSize );
				this.keyLight.shadow.camera.near = 0.5;
				this.keyLight.shadow.camera.far = Math.max( 40, halfSpan * 4 );
				this.keyLight.shadow.camera.left = - halfSpan;
				this.keyLight.shadow.camera.right = halfSpan;
				this.keyLight.shadow.camera.top = halfSpan;
				this.keyLight.shadow.camera.bottom = - halfSpan;
				this.keyLight.shadow.bias = - 0.0004;
				this.keyLight.shadow.normalBias = 0.02;
				this.keyLight.shadow.radius = 3;
				this.add( this.keyLight );
				this._ownedLights.push( this.keyLight );

			}

		}

	}

	/**
	 * Creates the floor material for `'shadow'` (`ShadowMaterial`) or `'matte'` (`MeshStandardMaterial`).
	 *
	 * @private
	 * @param {string} mode - `'shadow'` or `'matte'`.
	 * @param {Object} [opts={}] - Material parameters.
	 * @return {(ShadowMaterial|MeshStandardMaterial)} Configured floor material.
	 */
	_createFloorMaterial( mode, opts = {} ) {

		if ( mode === 'matte' || mode === 'standard' ) {

			const mat = new MeshStandardMaterial( {
				color: _parseColor( opts.floorColor, new Color( 0xffffff ) ),
				roughness: opts.floorRoughness !== undefined ? Number( opts.floorRoughness ) : 0.92,
				metalness: 0.0
			} );
			mat.name = 'ShadowCatcherMatteFloorMaterial';
			return mat;

		}

		const mat = new ShadowMaterial( {
			color: _parseColor( opts.shadowColor, this.shadowTint ),
			opacity: opts.shadowOpacity !== undefined ? Math.max( 0.0, Math.min( 1.0, Number( opts.shadowOpacity ) ) ) : 0.72
		} );
		mat.name = 'ShadowCatcherFloorMaterial';
		return mat;

	}

	/**
	 * Switches the floor plane material between transparent `'shadow'` (`ShadowMaterial`) and
	 * opaque white `'matte'` (`MeshStandardMaterial`) shadow-catcher modes.
	 *
	 * @param {string} mode - `'shadow'` or `'matte'`.
	 * @param {Object} [options={}] - Optional material overrides (`shadowOpacity`, `shadowColor`, `floorColor`, `floorRoughness`).
	 * @return {ShadowCatcherStage} This stage for chaining.
	 */
	setFloorMode( mode, options = {} ) {

		const nextMode = mode === 'matte' || mode === 'standard' ? 'matte' : 'shadow';
		const prevMaterial = this.floorMesh.material;
		const nextMaterial = this._createFloorMaterial( nextMode, options );

		this.floorMode = nextMode;
		this.floorMesh.material = nextMaterial;
		this._ownedMaterials.push( nextMaterial );

		if ( prevMaterial ) {

			const idx = this._ownedMaterials.indexOf( prevMaterial );
			if ( idx !== - 1 ) this._ownedMaterials.splice( idx, 1 );
			prevMaterial.dispose();

		}

		return this;

	}

	/**
	 * Places an invisible depth-writing 3D holdout box aligned to a real-world pillar, wall,
	 * doorway, or furniture prop in a video plate so 3D CG elements pass cleanly behind it.
	 *
	 * @param {(Array<number>|Vector3|Object)} [position=[ 0, 0.5, 0 ]] - World/stage center position `[ x, y, z ]`.
	 * @param {(Array<number>|Vector3|Object|number)} [size=[ 1, 1, 1 ]] - Box dimensions `[ width, height, depth ]`.
	 * @param {(Array<number>|Object)} [rotation=[ 0, 0, 0 ]] - Euler XYZ rotation in radians `[ rx, ry, rz ]`.
	 * @param {Object} [options={}] - Optional mesh overrides (`name`, `renderOrder`, `castShadow`, `receiveShadow`, `debugVisible`, `material`).
	 * @return {Mesh} Added holdout occluder mesh.
	 */
	addHoldoutBox( position = [ 0, 0.5, 0 ], size = [ 1, 1, 1 ], rotation = [ 0, 0, 0 ], options = {} ) {

		const opts = options || {};
		const pos = _parseVec3( position, [ 0, 0.5, 0 ] );
		const dim = _parseVec3( size, [ 1, 1, 1 ] );
		const rot = _parseVec3( rotation, [ 0, 0, 0 ] );

		const geometry = new BoxGeometry(
			Math.max( 0.001, Math.abs( dim[ 0 ] ) ),
			Math.max( 0.001, Math.abs( dim[ 1 ] ) ),
			Math.max( 0.001, Math.abs( dim[ 2 ] ) )
		);
		this._ownedGeometries.push( geometry );

		let material = opts.material || this.holdoutMaterial;

		if ( ! opts.material && opts.debugVisible !== undefined ) {

			material = createHoldoutMaterial( {
				debugVisible: Boolean( opts.debugVisible ),
				debugColor: opts.debugColor,
				debugOpacity: opts.debugOpacity,
				wireframe: opts.wireframe
			} );
			this._ownedMaterials.push( material );

		}

		const mesh = new Mesh( geometry, material );
		mesh.name = opts.name || `HoldoutBox_${ this.holdoutMeshes.length }`;
		mesh.position.set( pos[ 0 ], pos[ 1 ], pos[ 2 ] );
		mesh.rotation.set( rot[ 0 ], rot[ 1 ], rot[ 2 ] );
		mesh.castShadow = Boolean( opts.castShadow );
		mesh.receiveShadow = Boolean( opts.receiveShadow );
		mesh.renderOrder = opts.renderOrder !== undefined ? Number( opts.renderOrder ) : - 100;
		mesh.userData.isHoldoutBox = true;

		this.add( mesh );
		this.holdoutMeshes.push( mesh );

		return mesh;

	}

	/**
	 * Removes and disposes a previously added holdout box mesh.
	 *
	 * @param {Mesh} mesh - Holdout mesh returned by {@link ShadowCatcherStage#addHoldoutBox}.
	 * @return {boolean} `true` if the mesh was found and removed.
	 */
	removeHoldoutBox( mesh ) {

		const idx = this.holdoutMeshes.indexOf( mesh );
		if ( idx === - 1 ) return false;

		this.holdoutMeshes.splice( idx, 1 );
		this.remove( mesh );

		if ( mesh.geometry ) {

			const gIdx = this._ownedGeometries.indexOf( mesh.geometry );
			if ( gIdx !== - 1 ) this._ownedGeometries.splice( gIdx, 1 );
			mesh.geometry.dispose();

		}

		if ( mesh.material && mesh.material !== this.holdoutMaterial ) {

			const mIdx = this._ownedMaterials.indexOf( mesh.material );

			if ( mIdx !== - 1 ) {

				this._ownedMaterials.splice( mIdx, 1 );
				mesh.material.dispose();

			}

		}

		return true;

	}

	/**
	 * Toggles translucent debug preview visibility on the shared holdout material and any
	 * per-box holdout materials.
	 *
	 * @param {boolean} visible - `true` to show alignment proxies, `false` for invisible depth holdout.
	 * @return {ShadowCatcherStage} This stage for chaining.
	 */
	setHoldoutDebugVisible( visible ) {

		if ( this.holdoutMaterial && typeof this.holdoutMaterial.setDebugVisible === 'function' ) {

			this.holdoutMaterial.setDebugVisible( visible );

		}

		for ( let i = 0; i < this.holdoutMeshes.length; i ++ ) {

			const mat = this.holdoutMeshes[ i ].material;

			if ( mat && mat !== this.holdoutMaterial && typeof mat.setDebugVisible === 'function' ) {

				mat.setDebugVisible( visible );

			}

		}

		return this;

	}

	/**
	 * Harmonizes the stage's fill, ambient, key light, and shadow tint to match a video plate's
	 * extracted color palette (directly compatible with `extractScenePalette()` from
	 * `VideoMotionTracker.js`, as well as custom palette objects or color arrays).
	 *
	 * @param {Object|Array<any>} palette - Palette from `extractScenePalette()` (`{ dominant, primaryAccent, secondaryAccent, ink, meanLuma }`) or custom `{ ambientColor, skyColor, groundColor, keyColor, shadowTint }`.
	 * @param {Object} [options={}] - Optional sync tuning.
	 * @param {number} [options.tintStrength=0.72] - How strongly fill/ambient lights adopt the plate palette (`[ 0, 1 ]`).
	 * @param {number} [options.keyTintStrength=0.32] - Subtle key-light tinting toward the plate's primary accent (`[ 0, 1 ]`).
	 * @param {?ShadowCatcherCompositeNode} [options.compositeNode=null] - Optional compositor node whose `.shadowTint` uniform will also be updated.
	 * @return {{ ambientColor: Color, skyColor: Color, groundColor: Color, keyColor: Color, shadowTint: Color, meanLuma: number }} Applied harmonized lighting colors.
	 */
	syncFromScenePalette( palette, options = {} ) {

		const opts = options || {};
		const tintStrength = opts.tintStrength !== undefined
			? Math.max( 0.0, Math.min( 1.0, Number( opts.tintStrength ) ) )
			: 0.72;
		const keyTintStrength = opts.keyTintStrength !== undefined
			? Math.max( 0.0, Math.min( 1.0, Number( opts.keyTintStrength ) ) )
			: 0.32;

		const neutralWhite = new Color( 1, 1, 1 );
		const defaultGround = new Color( 0.16, 0.18, 0.22 );

		let dominantCol = new Color( 0.75, 0.80, 0.88 );
		let primaryCol = new Color( 0.95, 0.92, 0.88 );
		let secondaryCol = new Color( 0.45, 0.52, 0.64 );
		let inkCol = new Color( 0.08, 0.10, 0.15 );
		let meanLuma = 0.5;

		if ( Array.isArray( palette ) && palette.length > 0 ) {

			dominantCol = _parseColor( palette[ 0 ], dominantCol );
			primaryCol = _parseColor( palette[ Math.min( 1, palette.length - 1 ) ], dominantCol );
			secondaryCol = _parseColor( palette[ Math.min( 2, palette.length - 1 ) ], dominantCol );
			inkCol = _parseColor( palette[ Math.min( 3, palette.length - 1 ) ], inkCol );
			meanLuma = dominantCol.r * LUMA_WEIGHTS[ 0 ] + dominantCol.g * LUMA_WEIGHTS[ 1 ] + dominantCol.b * LUMA_WEIGHTS[ 2 ];

		} else if ( palette && typeof palette === 'object' ) {

			dominantCol = _parseColor(
				palette.dominant !== undefined ? palette.dominant : ( palette.ambientColor !== undefined ? palette.ambientColor : ( palette.fillColor !== undefined ? palette.fillColor : palette.dominantHex ) ),
				dominantCol
			);
			primaryCol = _parseColor(
				palette.primaryAccent !== undefined ? palette.primaryAccent : ( palette.skyColor !== undefined ? palette.skyColor : ( palette.keyColor !== undefined ? palette.keyColor : palette.primaryAccentHex ) ),
				dominantCol
			);
			secondaryCol = _parseColor(
				palette.secondaryAccent !== undefined ? palette.secondaryAccent : ( palette.groundColor !== undefined ? palette.groundColor : palette.secondaryAccentHex ),
				defaultGround
			);
			inkCol = _parseColor(
				palette.ink !== undefined ? palette.ink : ( palette.shadowTint !== undefined ? palette.shadowTint : palette.inkHex ),
				inkCol
			);

			if ( typeof palette.meanLuma === 'number' && Number.isFinite( palette.meanLuma ) ) {

				meanLuma = Math.max( 0.0, Math.min( 1.0, palette.meanLuma ) );

			} else {

				meanLuma = dominantCol.r * LUMA_WEIGHTS[ 0 ] + dominantCol.g * LUMA_WEIGHTS[ 1 ] + dominantCol.b * LUMA_WEIGHTS[ 2 ];

			}

		}

		const ambientColor = neutralWhite.clone().lerp( dominantCol, tintStrength );
		const skyColor = neutralWhite.clone().lerp( primaryCol, tintStrength * 0.85 );
		const groundColor = defaultGround.clone().lerp( secondaryCol, tintStrength * 0.85 ).lerp( inkCol, 0.35 );
		const keyColor = neutralWhite.clone().lerp( primaryCol, keyTintStrength );

		// Shadow tint preserves real sky/ambient fill color in cast shadows instead of flat black
		const shadowTint = inkCol.clone().lerp( dominantCol, 0.25 ).multiplyScalar( 0.45 );
		shadowTint.r = Math.max( 0.01, Math.min( 0.55, shadowTint.r ) );
		shadowTint.g = Math.max( 0.01, Math.min( 0.55, shadowTint.g ) );
		shadowTint.b = Math.max( 0.01, Math.min( 0.55, shadowTint.b ) );

		this.shadowTint.copy( shadowTint );

		const lumaScale = 0.55 + meanLuma * 0.9;

		if ( this.ambientLight ) {

			this.ambientLight.color.copy( ambientColor );
			this.ambientLight.intensity = 0.38 * lumaScale;

		}

		if ( this.hemisphereLight ) {

			this.hemisphereLight.color.copy( skyColor );
			this.hemisphereLight.groundColor.copy( groundColor );
			this.hemisphereLight.intensity = 0.62 * lumaScale;

		}

		if ( this.keyLight ) {

			this.keyLight.color.copy( keyColor );
			this.keyLight.intensity = 1.65 + meanLuma * 1.1;

		}

		if ( this.floorMesh && this.floorMesh.material && this.floorMesh.material.isShadowMaterial ) {

			this.floorMesh.material.color.copy( shadowTint );

		}

		const comp = opts.compositeNode;

		if ( comp && comp.shadowTint && comp.shadowTint.isUniformNode && comp.shadowTint.value ) {

			if ( typeof comp.shadowTint.value.set === 'function' ) {

				comp.shadowTint.value.set( shadowTint.r, shadowTint.g, shadowTint.b );

			}

		}

		return {
			ambientColor,
			skyColor,
			groundColor,
			keyColor,
			shadowTint: shadowTint.clone(),
			meanLuma
		};

	}

	/**
	 * Pure-time deterministic evaluation hook for timeline integration.
	 *
	 * @param {number} timeSeconds - Absolute timeline timestamp in seconds.
	 * @return {ShadowCatcherStage} This stage for chaining.
	 */
	evaluate( timeSeconds ) {

		const t = Number( timeSeconds ) || 0;
		this.time = t;

		if ( this.onEvaluate ) {

			this.onEvaluate( t, this );

		}

		return this;

	}

	/**
	 * Disposes all stage-owned geometries, materials, shadow maps, and lights cleanly.
	 */
	dispose() {

		for ( let i = 0; i < this._ownedGeometries.length; i ++ ) {

			this._ownedGeometries[ i ].dispose();

		}

		for ( let i = 0; i < this._ownedMaterials.length; i ++ ) {

			this._ownedMaterials[ i ].dispose();

		}

		for ( let i = 0; i < this._ownedLights.length; i ++ ) {

			const light = this._ownedLights[ i ];

			if ( light.shadow && light.shadow.map && typeof light.shadow.map.dispose === 'function' ) {

				light.shadow.map.dispose();

			}

			if ( typeof light.dispose === 'function' ) {

				light.dispose();

			}

		}

		this._ownedGeometries.length = 0;
		this._ownedMaterials.length = 0;
		this._ownedLights.length = 0;
		this.holdoutMeshes.length = 0;
		this.clear();

	}

}

export default ShadowCatcherStage;
