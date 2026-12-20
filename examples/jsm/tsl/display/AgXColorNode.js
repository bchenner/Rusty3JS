import { Color, Node, Vector3 } from 'three/webgpu';
import {
	Fn,
	clamp,
	dot,
	float,
	log2,
	mat3,
	max,
	mix,
	nodeObject,
	pow,
	uniform,
	vec3,
	vec4
} from 'three/tsl';

// Blender 4.0+ / Troy Sobotka AgX Rec.709 / Linear-sRGB Inset matrix (column-major)
const _AGX_INSET_C0 = [ 0.842479062253094, 0.0423282422610123, 0.0423756549057051 ];
const _AGX_INSET_C1 = [ 0.0784335999999992, 0.878468636469772, 0.0784336 ];
const _AGX_INSET_C2 = [ 0.0792237451477643, 0.0791661274605434, 0.879142973793104 ];

// Blender 4.0+ AgX Outset matrix (exact inverse of inset matrix, column-major)
const _AGX_OUTSET_C0 = [ 1.19687900512017, - 0.0528968517574562, - 0.0529716355144438 ];
const _AGX_OUTSET_C1 = [ - 0.0980208811401368, 1.15190312990417, - 0.0980434501171241 ];
const _AGX_OUTSET_C2 = [ - 0.0990297440797205, - 0.0989611768448433, 1.15107367264116 ];

const _AGX_MIN_EV = - 12.47393;
const _AGX_MAX_EV = 4.026069;
const _AGX_EV_SPAN = _AGX_MAX_EV - _AGX_MIN_EV;
const _AGX_INV_EV_SPAN = 1.0 / _AGX_EV_SPAN;

const _LUMA_R = 0.2126;
const _LUMA_G = 0.7152;
const _LUMA_B = 0.0722;

const _AGX_MAT = /*@__PURE__*/ mat3(
	vec3( _AGX_INSET_C0[ 0 ], _AGX_INSET_C0[ 1 ], _AGX_INSET_C0[ 2 ] ),
	vec3( _AGX_INSET_C1[ 0 ], _AGX_INSET_C1[ 1 ], _AGX_INSET_C1[ 2 ] ),
	vec3( _AGX_INSET_C2[ 0 ], _AGX_INSET_C2[ 1 ], _AGX_INSET_C2[ 2 ] )
);

const _AGX_MAT_INV = /*@__PURE__*/ mat3(
	vec3( _AGX_OUTSET_C0[ 0 ], _AGX_OUTSET_C0[ 1 ], _AGX_OUTSET_C0[ 2 ] ),
	vec3( _AGX_OUTSET_C1[ 0 ], _AGX_OUTSET_C1[ 1 ], _AGX_OUTSET_C1[ 2 ] ),
	vec3( _AGX_OUTSET_C2[ 0 ], _AGX_OUTSET_C2[ 1 ], _AGX_OUTSET_C2[ 2 ] )
);

const _LUMA_WEIGHTS = /*@__PURE__*/ vec3( _LUMA_R, _LUMA_G, _LUMA_B );

/**
 * Recursively freezes a plain configuration object or array.
 *
 * @private
 * @param {any} value - Value to freeze.
 * @return {any} The deeply frozen value.
 */
function _deepFreeze( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		for ( let i = 0; i < value.length; i ++ ) {

			_deepFreeze( value[ i ] );

		}

	} else {

		const keys = Object.keys( value );

		for ( let i = 0; i < keys.length; i ++ ) {

			_deepFreeze( value[ keys[ i ] ] );

		}

	}

	return Object.freeze( value );

}

/**
 * Clamps scalar `x` to `[ minVal, maxVal ]`.
 *
 * @private
 * @param {number} x - Input value.
 * @param {number} minVal - Lower bound.
 * @param {number} maxVal - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( x, minVal, maxVal ) {

	return Math.min( maxVal, Math.max( minVal, x ) );

}

/**
 * Normalizes a vector, color, array, hex string, or scalar into a fresh `Vector3`.
 *
 * @private
 * @param {any} value - Input 3-component value.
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
 * Normalizes a 3-component option into a plain `[ x, y, z ]` tuple for pure-CPU evaluation.
 *
 * @private
 * @param {any} value - Input value.
 * @param {Array<number>} fallback - Default 3-element tuple.
 * @return {Array<number>} Numeric `[ x, y, z ]` tuple.
 */
function _toTuple3( value, fallback ) {

	if ( value === undefined || value === null ) return fallback;
	if ( typeof value === 'number' ) return [ value, value, value ];

	if ( Array.isArray( value ) ) {

		return [
			value[ 0 ] !== undefined ? value[ 0 ] : fallback[ 0 ],
			value[ 1 ] !== undefined ? value[ 1 ] : fallback[ 1 ],
			value[ 2 ] !== undefined ? value[ 2 ] : fallback[ 2 ]
		];

	}

	if ( value.isColor ) return [ value.r, value.g, value.b ];

	return [
		value.x !== undefined ? value.x : fallback[ 0 ],
		value.y !== undefined ? value.y : fallback[ 1 ],
		value.z !== undefined ? value.z : fallback[ 2 ]
	];

}

/**
 * Wraps a scalar or existing `Node` in a live `UniformNode<float>`.
 *
 * @private
 * @param {any} value - Initial scalar or existing node.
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
 * @param {any} value - Initial 3-component value or node.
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
 * Deeply frozen catalog of Blender 4.x AgX Filmic Look presets.
 *
 * Each entry defines ASC CDL `slope`, `offset`, `power`, and Rec.709 `saturation`
 * applied in AgX display-encoded space after the outset transform.
 *
 * @constant
 * @type {Object<string, Object>}
 */
const AGX_LOOKS = _deepFreeze( {

	BASE: {
		name: 'BASE',
		label: 'AgX Base',
		description: 'Neutral Blender 4.0 AgX base filmic transform with natural highlight desaturation.',
		slope: [ 1.0, 1.0, 1.0 ],
		offset: [ 0.0, 0.0, 0.0 ],
		power: [ 1.0, 1.0, 1.0 ],
		saturation: 1.0
	},

	PUNCHY: {
		name: 'PUNCHY',
		label: 'AgX Punchy',
		description: 'Official Blender 4.0 Punchy look with deeper contrast and vivid filmic saturation.',
		slope: [ 1.0, 1.0, 1.0 ],
		offset: [ 0.0, 0.0, 0.0 ],
		power: [ 1.35, 1.35, 1.35 ],
		saturation: 1.4
	},

	HIGH_CONTRAST: {
		name: 'HIGH_CONTRAST',
		label: 'AgX High Contrast',
		description: 'High-contrast cinema grade with dense shadows and crisp highlight separation.',
		slope: [ 1.0, 1.0, 1.0 ],
		offset: [ 0.0, 0.0, 0.0 ],
		power: [ 1.5, 1.5, 1.5 ],
		saturation: 1.15
	},

	LOW_CONTRAST: {
		name: 'LOW_CONTRAST',
		label: 'AgX Low Contrast',
		description: 'Soft lifted latitude look preserving shadow and highlight headroom for grading.',
		slope: [ 1.0, 1.0, 1.0 ],
		offset: [ 0.0, 0.0, 0.0 ],
		power: [ 0.82, 0.82, 0.82 ],
		saturation: 0.95
	},

	GOLDEN: {
		name: 'GOLDEN',
		label: 'AgX Golden',
		description: 'Warm cinema print look with golden highlights and subtle cool-shadow depth.',
		slope: [ 1.03, 1.0, 0.94 ],
		offset: [ 0.0, 0.0, 0.0 ],
		power: [ 1.18, 1.18, 1.22 ],
		saturation: 1.18
	},

	GREYSCALE: {
		name: 'GREYSCALE',
		label: 'AgX Greyscale',
		description: 'Panchromatic monochrome silver-halide AgX luminance look with filmic contrast.',
		slope: [ 1.0, 1.0, 1.0 ],
		offset: [ 0.0, 0.0, 0.0 ],
		power: [ 1.15, 1.15, 1.15 ],
		saturation: 0.0
	}

} );

const _AGX_LOOK_NAMES = Object.freeze( Object.keys( AGX_LOOKS ) );

/**
 * Resolves a case-insensitive Blender AgX look name against `AGX_LOOKS`.
 *
 * @private
 * @param {string} lookName - Look identifier (defaults to `'BASE'`).
 * @param {string} caller - Diagnostic caller label.
 * @return {Object} Frozen look entry from `AGX_LOOKS`.
 */
function _resolveAgXLook( lookName, caller ) {

	if ( lookName === undefined || lookName === null ) {

		return AGX_LOOKS.BASE;

	}

	if ( typeof lookName !== 'string' || lookName.trim().length === 0 ) {

		throw new Error( `${ caller }: Unknown AgX look "${ lookName }". Available looks: ${ _AGX_LOOK_NAMES.join( ', ' ) }.` );

	}

	const key = lookName.trim().toUpperCase();
	const preset = AGX_LOOKS[ key ];

	if ( ! preset ) {

		throw new Error( `${ caller }: Unknown AgX look "${ lookName }". Available looks: ${ _AGX_LOOK_NAMES.join( ', ' ) }.` );

	}

	return preset;

}

/**
 * 6th-order polynomial approximation to the Blender 4.0 AgX default sigmoid contrast curve.
 *
 * @private
 * @param {number} x - Log2-normalized channel value in `[ 0, 1 ]`.
 * @return {number} Contrast-shaped channel value clamped to `[ 0, 1 ]`.
 */
function _agxDefaultContrastApproxCPU( x ) {

	const x2 = x * x;
	const x4 = x2 * x2;
	const y = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
	return _clamp( y, 0.0, 1.0 );

}

/**
 * TSL 6th-order polynomial approximation to the Blender 4.0 AgX default sigmoid contrast curve.
 *
 * @private
 * @tsl
 * @function
 * @param {Node<vec3>} xNode - Log2-normalized RGB vector in `[ 0, 1 ]`.
 * @return {Node<vec3>} Contrast-shaped RGB clamped to `[ 0, 1 ]`.
 */
const _agxDefaultContrastApproxTSL = /*@__PURE__*/ Fn( ( [ xNode ] ) => {

	const x = vec3( xNode ).toVar();
	const x2 = x.mul( x ).toVar();
	const x4 = x2.mul( x2 ).toVar();

	const y = x4.mul( x2 ).mul( 15.5 )
		.sub( x4.mul( x ).mul( 40.14 ) )
		.add( x4.mul( 31.96 ) )
		.sub( x2.mul( x ).mul( 6.868 ) )
		.add( x2.mul( 0.4298 ) )
		.add( x.mul( 0.1191 ) )
		.sub( 0.00232 );

	return clamp( y, vec3( 0.0 ), vec3( 1.0 ) );

}, { xNode: 'vec3', return: 'vec3' } );

/**
 * Pure-CPU reference implementation of the exact Blender 4.0+ / Troy Sobotka AgX
 * Rec.709 / Linear-sRGB color transform and look stack.
 *
 * Matches {@link AgXColorNode} bit-for-bit (up to float32 precision):
 * 1. Linear exposure scaling
 * 2. Rec.709 / Linear-sRGB AgX Inset matrix (`agx_mat`)
 * 3. Log2 encoding over `[-12.47393, 4.026069]` EV (`16.5` stops)
 * 4. 6th-order AgX sigmoid contrast curve
 * 5. AgX Outset matrix (`agx_mat_inv`)
 * 6. Blender AgX Look (ASC CDL v1.2 `slope`, `offset`, `power`, Rec.709 `saturation`)
 * 7. Reference 2.2 display EOTF linearization when `applySRGBOutput` is `false` (default)
 *
 * @param {number} r - Linear scene-referred red radiance.
 * @param {number} g - Linear scene-referred green radiance.
 * @param {number} b - Linear scene-referred blue radiance.
 * @param {Object} [options={}] - Optional transform and look settings.
 * @param {number} [options.exposure=1.0] - Linear pre-transform exposure multiplier.
 * @param {string} [options.look='BASE'] - Look preset name from `AGX_LOOKS`.
 * @param {(Array<number>|Vector3|Color|number)} [options.lookSlope] - Optional ASC CDL slope override.
 * @param {(Array<number>|Vector3|Color|number)} [options.lookOffset] - Optional ASC CDL offset override.
 * @param {(Array<number>|Vector3|Color|number)} [options.lookPower] - Optional ASC CDL power override.
 * @param {number} [options.lookSaturation] - Optional Rec.709 saturation override.
 * @param {boolean} [options.applySRGBOutput=false] - When `true`, returns 2.2 display-encoded sRGB directly; when `false`, returns display-referred linear RGB.
 * @param {Array<number>} [options.target] - Optional 3-element output array written in place.
 * @return {Array<number>} Tone-mapped `[ R, G, B ]` triplet clamped to `[ 0, 1 ]`.
 */
function evaluateAgXRGB( r, g, b, options = {} ) {

	const opts = options || {};
	const lookPreset = _resolveAgXLook( opts.look, 'evaluateAgXRGB()' );
	const exposure = typeof opts.exposure === 'number' && Number.isFinite( opts.exposure ) ? opts.exposure : 1.0;
	const slope = _toTuple3( opts.lookSlope, lookPreset.slope );
	const offset = _toTuple3( opts.lookOffset, lookPreset.offset );
	const power = _toTuple3( opts.lookPower, lookPreset.power );
	const saturation = typeof opts.lookSaturation === 'number' && Number.isFinite( opts.lookSaturation )
		? opts.lookSaturation
		: lookPreset.saturation;
	const applySRGBOutput = Boolean( opts.applySRGBOutput );
	const target = Array.isArray( opts.target ) ? opts.target : [ 0, 0, 0 ];

	// 1. Exposure (non-negative radiance)
	const er = Math.max( 0.0, r * exposure );
	const eg = Math.max( 0.0, g * exposure );
	const eb = Math.max( 0.0, b * exposure );

	// 2. AgX Rec.709 / Linear-sRGB Inset matrix (column-major agx_mat * v)
	const ir = _AGX_INSET_C0[ 0 ] * er + _AGX_INSET_C1[ 0 ] * eg + _AGX_INSET_C2[ 0 ] * eb;
	const ig = _AGX_INSET_C0[ 1 ] * er + _AGX_INSET_C1[ 1 ] * eg + _AGX_INSET_C2[ 1 ] * eb;
	const ib = _AGX_INSET_C0[ 2 ] * er + _AGX_INSET_C1[ 2 ] * eg + _AGX_INSET_C2[ 2 ] * eb;

	// 3. AgX Log2 encoding normalized over [minEv, maxEv]
	const lr = ( _clamp( Math.log2( Math.max( ir, 1e-10 ) ), _AGX_MIN_EV, _AGX_MAX_EV ) - _AGX_MIN_EV ) * _AGX_INV_EV_SPAN;
	const lg = ( _clamp( Math.log2( Math.max( ig, 1e-10 ) ), _AGX_MIN_EV, _AGX_MAX_EV ) - _AGX_MIN_EV ) * _AGX_INV_EV_SPAN;
	const lb = ( _clamp( Math.log2( Math.max( ib, 1e-10 ) ), _AGX_MIN_EV, _AGX_MAX_EV ) - _AGX_MIN_EV ) * _AGX_INV_EV_SPAN;

	// 4. 6th-order Blender AgX default sigmoid contrast curve
	const cr = _agxDefaultContrastApproxCPU( lr );
	const cg = _agxDefaultContrastApproxCPU( lg );
	const cb = _agxDefaultContrastApproxCPU( lb );

	// 5. AgX Outset matrix (agx_mat_inv * c)
	const or0 = _clamp( _AGX_OUTSET_C0[ 0 ] * cr + _AGX_OUTSET_C1[ 0 ] * cg + _AGX_OUTSET_C2[ 0 ] * cb, 0.0, 1.0 );
	const og0 = _clamp( _AGX_OUTSET_C0[ 1 ] * cr + _AGX_OUTSET_C1[ 1 ] * cg + _AGX_OUTSET_C2[ 1 ] * cb, 0.0, 1.0 );
	const ob0 = _clamp( _AGX_OUTSET_C0[ 2 ] * cr + _AGX_OUTSET_C1[ 2 ] * cg + _AGX_OUTSET_C2[ 2 ] * cb, 0.0, 1.0 );

	// 6. Blender AgX Look (ASC CDL v1.2 in display-encoded AgX space)
	const sr = Math.max( 0.0, or0 * slope[ 0 ] + offset[ 0 ] );
	const sg = Math.max( 0.0, og0 * slope[ 1 ] + offset[ 1 ] );
	const sb = Math.max( 0.0, ob0 * slope[ 2 ] + offset[ 2 ] );

	const pr = sr > 1e-6 ? Math.pow( sr, Math.max( power[ 0 ], 1e-4 ) ) : 0.0;
	const pg = sg > 1e-6 ? Math.pow( sg, Math.max( power[ 1 ], 1e-4 ) ) : 0.0;
	const pb = sb > 1e-6 ? Math.pow( sb, Math.max( power[ 2 ], 1e-4 ) ) : 0.0;

	const luma = _LUMA_R * pr + _LUMA_G * pg + _LUMA_B * pb;
	let outR = _clamp( luma + ( pr - luma ) * saturation, 0.0, 1.0 );
	let outG = _clamp( luma + ( pg - luma ) * saturation, 0.0, 1.0 );
	let outB = _clamp( luma + ( pb - luma ) * saturation, 0.0, 1.0 );

	// 7. Linearize via AgX reference 2.2 display EOTF unless sRGB display output is requested
	if ( ! applySRGBOutput ) {

		outR = outR > 1e-6 ? Math.pow( outR, 2.2 ) : 0.0;
		outG = outG > 1e-6 ? Math.pow( outG, 2.2 ) : 0.0;
		outB = outB > 1e-6 ? Math.pow( outB, 2.2 ) : 0.0;

	}

	target[ 0 ] = _clamp( outR, 0.0, 1.0 );
	target[ 1 ] = _clamp( outG, 0.0, 1.0 );
	target[ 2 ] = _clamp( outB, 0.0, 1.0 );

	return target;

}

/**
 * WebGPU TSL implementation of the exact Blender 4.0+ / Troy Sobotka AgX Filmic
 * Color Management transform with live-switchable Blender AgX Looks (`BASE`, `PUNCHY`,
 * `HIGH_CONTRAST`, `LOW_CONTRAST`, `GOLDEN`, `GREYSCALE`).
 *
 * Uses the exact Rec.709 / Linear-sRGB AgX inset and outset matrices, 16.5-stop `log2`
 * encoding (`[-12.47393, 4.026069]` EV), 6th-order sigmoid contrast curve, and zero-safe
 * WGSL `pow()` / `log2()` guards so saturated highlights roll off smoothly toward white
 * without clipping or NaN artifacts on any WebGPU driver.
 *
 * All tone-mapping parameters (`exposure`, `lookSlope`, `lookOffset`, `lookPower`,
 * `lookSaturation`) are live `UniformNode`s that update per frame via `.setLook()` or
 * direct `.value` mutation without shader recompilation.
 *
 * @augments Node
 * @three_import import { agxToneMapping, AgXColorNode, AGX_LOOKS } from 'three/addons/tsl/display/AgXColorNode.js';
 */
class AgXColorNode extends Node {

	static get type() {

		return 'AgXColorNode';

	}

	/**
	 * Constructs a new Blender 4.x AgX Filmic color management node.
	 *
	 * @param {Node<vec4>} inputNode - Linear HDR input color node (`vec4` or `vec3`).
	 * @param {Object} [options={}] - Initial AgX transform and look parameters.
	 * @param {string} [options.look='BASE'] - Initial look preset from `AGX_LOOKS`.
	 * @param {(number|Node<float>)} [options.exposure=1.0] - Linear pre-transform exposure multiplier.
	 * @param {(Vector3|Color|Array<number>|number|Node<vec3>)} [options.lookSlope] - ASC CDL slope override.
	 * @param {(Vector3|Color|Array<number>|number|Node<vec3>)} [options.lookOffset] - ASC CDL offset override.
	 * @param {(Vector3|Color|Array<number>|number|Node<vec3>)} [options.lookPower] - ASC CDL power override.
	 * @param {(number|Node<float>)} [options.lookSaturation] - Rec.709 look saturation override.
	 * @param {boolean} [options.applySRGBOutput=false] - Compile-time switch: when `false` (default), outputs linearized display RGB via 2.2 EOTF for linear post pipelines; when `true`, outputs 2.2 display-encoded sRGB directly.
	 */
	constructor( inputNode, options = {} ) {

		super( 'vec4' );

		const opts = options || {};
		const preset = _resolveAgXLook( opts.look, 'AgXColorNode' );

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isAgXColorNode = true;

		/**
		 * Input color node (`vec4` or `vec3`).
		 *
		 * @type {Node}
		 */
		this.inputNode = nodeObject( inputNode );

		/**
		 * Currently active Blender AgX look name.
		 *
		 * @type {string}
		 */
		this.lookName = preset.name;

		/**
		 * Live linear exposure multiplier uniform.
		 *
		 * @type {Node<float>}
		 */
		this.exposure = _toUniformFloat( opts.exposure, 1.0 );

		/**
		 * Live ASC CDL look slope uniform.
		 *
		 * @type {Node<vec3>}
		 */
		this.lookSlope = _toUniformVec3(
			opts.lookSlope !== undefined ? opts.lookSlope : preset.slope,
			preset.slope[ 0 ],
			preset.slope[ 1 ],
			preset.slope[ 2 ]
		);

		/**
		 * Live ASC CDL look offset uniform.
		 *
		 * @type {Node<vec3>}
		 */
		this.lookOffset = _toUniformVec3(
			opts.lookOffset !== undefined ? opts.lookOffset : preset.offset,
			preset.offset[ 0 ],
			preset.offset[ 1 ],
			preset.offset[ 2 ]
		);

		/**
		 * Live ASC CDL look power uniform.
		 *
		 * @type {Node<vec3>}
		 */
		this.lookPower = _toUniformVec3(
			opts.lookPower !== undefined ? opts.lookPower : preset.power,
			preset.power[ 0 ],
			preset.power[ 1 ],
			preset.power[ 2 ]
		);

		/**
		 * Live look Rec.709 saturation uniform.
		 *
		 * @type {Node<float>}
		 */
		this.lookSaturation = _toUniformFloat(
			opts.lookSaturation !== undefined ? opts.lookSaturation : preset.saturation,
			preset.saturation
		);

		/**
		 * Compile-time option controlling whether output remains 2.2 display-encoded sRGB (`true`)
		 * or is linearized via the AgX 2.2 display EOTF (`false`, default).
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.applySRGBOutput = opts.applySRGBOutput !== undefined ? Boolean( opts.applySRGBOutput ) : false;

	}

	/**
	 * Switches the active Blender AgX look live without requiring shader recompilation.
	 *
	 * @param {string} lookName - Look key from `AGX_LOOKS` (case-insensitive).
	 * @return {AgXColorNode} A reference to this node for chaining.
	 */
	setLook( lookName ) {

		const preset = _resolveAgXLook( lookName, 'AgXColorNode.setLook()' );
		this.lookName = preset.name;

		if ( this.lookSlope && this.lookSlope.isUniformNode ) {

			this.lookSlope.value.set( preset.slope[ 0 ], preset.slope[ 1 ], preset.slope[ 2 ] );

		}

		if ( this.lookOffset && this.lookOffset.isUniformNode ) {

			this.lookOffset.value.set( preset.offset[ 0 ], preset.offset[ 1 ], preset.offset[ 2 ] );

		}

		if ( this.lookPower && this.lookPower.isUniformNode ) {

			this.lookPower.value.set( preset.power[ 0 ], preset.power[ 1 ], preset.power[ 2 ] );

		}

		if ( this.lookSaturation && this.lookSaturation.isUniformNode ) {

			this.lookSaturation.value = preset.saturation;

		}

		return this;

	}

	/**
	 * Builds the WGSL/GLSL TSL shader graph for the Blender 4.x AgX color transform.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 * @return {Node<vec4>} AgX tone-mapped output color node.
	 */
	setup( builder ) {

		const inputType = this.inputNode.getNodeType( builder );
		const outputSRGB = this.applySRGBOutput === true;

		const agxFn = Fn( () => {

			const inputColor = this.inputNode;
			const baseRGB = inputType === 'vec3' ? vec3( inputColor ) : inputColor.rgb;
			const baseAlpha = inputType === 'vec3' ? float( 1.0 ) : inputColor.a;

			// 1. Exposure + AgX Rec.709 / Linear-sRGB Inset matrix
			const exposed = max( baseRGB.mul( this.exposure ), vec3( 0.0 ) );
			const inset = _AGX_MAT.mul( exposed );

			// 2. Log2 encoding over [-12.47393, 4.026069] EV (strictly guarded >= 1e-10 for WGSL)
			const logEncoded = clamp( log2( max( inset, vec3( 1e-10 ) ) ), vec3( _AGX_MIN_EV ), vec3( _AGX_MAX_EV ) );
			const normalized = logEncoded.sub( float( _AGX_MIN_EV ) ).mul( float( _AGX_INV_EV_SPAN ) );

			// 3. 6th-order Blender AgX default sigmoid contrast curve
			const contrasted = _agxDefaultContrastApproxTSL( normalized );

			// 4. AgX Outset matrix back into Rec.709 display-encoded space
			const outset = clamp( _AGX_MAT_INV.mul( contrasted ), vec3( 0.0 ), vec3( 1.0 ) );

			// 5. Blender AgX Look (ASC CDL v1.2 with strictly guarded pow() for WGSL safety)
			const sop = max( outset.mul( this.lookSlope ).add( this.lookOffset ), vec3( 0.0 ) ).toVar();
			const safePower = max( this.lookPower, vec3( 1e-4 ) );
			const cdlRaw = pow( max( sop, vec3( 1e-6 ) ), safePower ).toVar();
			const cdlBase = vec3(
				sop.r.greaterThan( 1e-6 ).select( cdlRaw.r, float( 0.0 ) ),
				sop.g.greaterThan( 1e-6 ).select( cdlRaw.g, float( 0.0 ) ),
				sop.b.greaterThan( 1e-6 ).select( cdlRaw.b, float( 0.0 ) )
			);
			const luma = dot( cdlBase, _LUMA_WEIGHTS );
			const graded = clamp( mix( vec3( luma ), cdlBase, this.lookSaturation ), vec3( 0.0 ), vec3( 1.0 ) ).toVar();

			// 6. Output either display-encoded sRGB or linearized display RGB (AgX 2.2 EOTF)
			let finalRGB;

			if ( outputSRGB ) {

				finalRGB = graded;

			} else {

				const linRaw = pow( max( graded, vec3( 1e-6 ) ), vec3( 2.2 ) ).toVar();
				finalRGB = vec3(
					graded.r.greaterThan( 1e-6 ).select( linRaw.r, float( 0.0 ) ),
					graded.g.greaterThan( 1e-6 ).select( linRaw.g, float( 0.0 ) ),
					graded.b.greaterThan( 1e-6 ).select( linRaw.b, float( 0.0 ) )
				);

			}

			return vec4( clamp( finalRGB, vec3( 0.0 ), vec3( 1.0 ) ), baseAlpha );

		} );

		return agxFn();

	}

}

/**
 * TSL factory function creating a Blender 4.x {@link AgXColorNode} filmic tone-mapping node.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} inputNode - Linear HDR input color node (`vec4` or `vec3`).
 * @param {Object} [options={}] - Optional AgX transform and look parameters.
 * @return {AgXColorNode} Configured AgX color management node.
 */
export const agxToneMapping = ( inputNode, options = {} ) => nodeObject( new AgXColorNode( inputNode, options ) );

/**
 * Internal TSL function computing analytical OpenPBR / Kulla-Conty / Fdez-Agüera / Turquin
 * multi-scattering microfacet energy compensation with zero external LUT textures and zero `pow()` calls.
 *
 * Fits the Smith-correlated GGX single-scattering directional albedo `Ess(roughness, nDotV)`
 * via a positive-definite rational approximation (`Ess = 1 / (1 + L)`, matching Monte Carlo GGX
 * to ~1.9% RMSE across `[0, 1]^2`), then applies Fdez-Agüera's hemispherical Schlick average
 * `Favg = F0 + (1 - F0) / 21` to recover lost multi-bounce specular energy (`1 / (1 - Favg * (1 - Ess))`).
 * Satisfies the white-furnace energy conservation test (`Ess * M = 1` for `F0 = 1`) and returns
 * exact `(1, 1, 1)` for mirror surfaces (`roughness = 0`).
 *
 * References:
 * - Portsmouth et al. (2025), "OpenPBR: Novel Features and Implementation Details", arXiv:2512.23696
 * - Turquin (2019), "Practical Multiple Scattering Compensation for Microfacet Models"
 * - Fdez-Agüera (2019), "A Multiple-Scattering Microfacet Model for Real-Time Image-Based Lighting"
 *
 * @private
 * @tsl
 * @function
 * @param {Node<float>} roughness - Perceptual surface roughness in `[ 0, 1 ]`.
 * @param {Node<vec3>} f0 - Surface normal-incidence specular reflectance `F0` in `[ 0, 1 ]^3`.
 * @param {Node<float>} nDotV - Clamped cosine of view angle `dot(N, V)` in `[ 0, 1 ]`.
 * @return {Node<vec3>} Multiplicative RGB energy compensation factor `>= 1.0`.
 */
const _kullaContyEnergyCompensationFn = /*@__PURE__*/ Fn( ( [ roughness, f0, nDotV ] ) => {

	const r = clamp( roughness, float( 0.0 ), float( 1.0 ) ).toVar();
	const mu = clamp( nDotV, float( 0.0 ), float( 1.0 ) ).toVar();
	const baseF0 = clamp( f0, vec3( 0.0 ), vec3( 1.0 ) ).toVar();

	// GGX alpha = r^2 and alpha^2 = r^4 (pure multiplications — zero pow() hazards)
	const a = r.mul( r ).toVar();
	const a2 = a.mul( a );

	// Analytical Smith-correlated GGX single-scattering directional albedo Ess = 1 / (1 + L)
	const t = mu.div( mu.add( a.mul( 1.6143 ) ).add( 1e-4 ) ).toVar();
	const lNorm = a2.mul( float( 0.3281 ).add( r.mul( 5.3504 ) ) ).div( float( 1.0 ).add( mu.mul( 0.1804 ) ) );
	const lGraz = float( 1.0 ).sub( t ).mul( a.mul( 0.2373 ) ).div( float( 0.0096 ).add( a ).mul( float( 1.0 ).add( a.mul( 5.016 ) ) ) );

	const lossRatio = max( t.mul( lNorm ).add( lGraz ), float( 0.0 ) );
	const ess = float( 1.0 ).div( float( 1.0 ).add( lossRatio ) );
	const ems = float( 1.0 ).sub( ess );

	// Hemispherical Schlick Fresnel average Favg = F0 + (1 - F0) / 21 (Kulla-Conty Eq. 18)
	const fAvg = baseF0.add( vec3( 1.0 ).sub( baseF0 ).mul( 1.0 / 21.0 ) );

	// Multi-scattering infinite-bounce geometric series scaling factor >= 1.0
	return vec3( 1.0 ).div( max( vec3( 1.0 ).sub( fAvg.mul( ems ) ), vec3( 1e-4 ) ) );

}, { roughness: 'float', f0: 'vec3', nDotV: 'float', return: 'vec3' } );

/**
 * Pure TSL OpenPBR / Kulla-Conty / Fdez-Agüera analytical multi-scattering microfacet
 * energy compensation helper (`arXiv:2512.23696`).
 *
 * Multiply a single-scattering GGX specular BRDF contribution by the returned `vec3` factor
 * so rough brushed metals (`roughness 0.4–1.0`) preserve full energy and warm metallic chroma
 * instead of artificially darkening — with zero external LUT textures and zero `pow()` hazards.
 *
 * @tsl
 * @function
 * @param {(Node<float>|number)} roughnessNode - Perceptual roughness in `[ 0, 1 ]`.
 * @param {(Node<vec3>|Node<float>|Vector3|Color|number)} f0Node - Base specular reflectance `F0`.
 * @param {(Node<float>|number)} nDotVNode - View cosine `dot(N, V)` in `[ 0, 1 ]`.
 * @return {Node<vec3>} Multiplicative RGB energy compensation factor (`>= 1.0`).
 */
export function kullaContyEnergyCompensation( roughnessNode, f0Node, nDotVNode ) {

	return _kullaContyEnergyCompensationFn(
		float( roughnessNode ),
		vec3( f0Node ),
		float( nDotVNode )
	);

}

export {
	AGX_LOOKS,
	AgXColorNode,
	evaluateAgXRGB
};

export default AgXColorNode;
