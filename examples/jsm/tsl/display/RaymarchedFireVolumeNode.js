/**
 * True 3D Volumetric Raymarched Fire & Self-Shadowed Billowing Smoke System for Rusty3JS.
 *
 * Replaces flat crossed-plane fire billboards with a physically motivated WebGPU TSL
 * volumetric raymarcher inside a 3D unit bounding box (`BoxGeometry( 1, 1, 1 )`, `BackSide`).
 * Features exact object-space ray-box slab intersection (safe even when the camera flies
 * inside the volume), interleaved gradient noise jittering, 3D curl-advected multi-octave
 * domain-warped fBm, physically separated Planckian blackbody fire fuel core & turbulent
 * billowing soot plumes, and a 4-step in-volume Beer-Powder multi-scattering light march
 * coupled with internal core firelight illumination from `( 0, -0.25, 0 )`.
 *
 * Zero `pow()` calls (strictly Intel UHD / Dawn WGSL NaN-safe) and 100% pure-time
 * deterministic for offline cinema motion-blur accumulation.
 *
 * @module RaymarchedFireVolumeNode
 */

import {
	BackSide,
	BoxGeometry,
	Color,
	Group,
	Mesh,
	MeshBasicNodeMaterial,
	Node,
	NormalBlending,
	PointLight,
	Vector3
} from 'three/webgpu';
import {
	Break,
	Fn,
	If,
	Loop,
	abs,
	cameraPosition,
	clamp,
	cos,
	dot,
	exp,
	float,
	floor,
	fract,
	interleavedGradientNoise,
	length,
	max,
	min,
	mix,
	modelWorldMatrixInverse,
	mrt,
	positionLocal,
	screenCoordinate,
	select,
	sin,
	smoothstep,
	uniform,
	vec3,
	vec4
} from 'three/tsl';

// Module-scoped scratch objects for zero per-frame allocations
const _v1 = /*@__PURE__*/ new Vector3();
const _c1 = /*@__PURE__*/ new Color();

/**
 * Recursively freezes a plain configuration object or array.
 *
 * @private
 * @param {any} value - Value to freeze.
 * @return {any} Deeply frozen value.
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
 * Clamps and rounds a compile-time integer parameter into `[ minVal, maxVal ]`.
 *
 * @private
 * @param {any} value - Candidate integer value.
 * @param {number} minVal - Lower inclusive bound.
 * @param {number} maxVal - Upper inclusive bound.
 * @param {number} fallback - Default value if input is non-finite.
 * @return {number} Clamped integer.
 */
function _clampInt( value, minVal, maxVal, fallback ) {

	if ( typeof value !== 'number' || ! Number.isFinite( value ) ) return fallback;

	return Math.min( maxVal, Math.max( minVal, Math.round( value ) ) );

}

/**
 * Normalizes a color input (hex integer, CSS string, `[r, g, b]` array, `Vector3`, or `Color`)
 * into a fresh `Color`.
 *
 * @private
 * @param {any} value - Color input.
 * @param {number} fallbackHex - Fallback sRGB hex integer.
 * @return {Color} Fresh `Color` instance.
 */
function _resolveColor( value, fallbackHex ) {

	const c = new Color();

	if ( value === undefined || value === null ) {

		c.setHex( fallbackHex );

	} else if ( value.isColor ) {

		c.copy( value );

	} else if ( Array.isArray( value ) ) {

		c.setRGB(
			value[ 0 ] !== undefined ? value[ 0 ] : 0.5,
			value[ 1 ] !== undefined ? value[ 1 ] : 0.5,
			value[ 2 ] !== undefined ? value[ 2 ] : 0.5
		);

	} else if ( value.isVector3 ) {

		c.setRGB( value.x, value.y, value.z );

	} else {

		c.set( value );

	}

	return c;

}

/**
 * Normalizes a vector, color, array, or scalar into a fresh `Vector3`.
 *
 * @private
 * @param {any} value - Vector input.
 * @param {number} x - Fallback X.
 * @param {number} y - Fallback Y.
 * @param {number} z - Fallback Z.
 * @param {boolean} [shouldNormalize=false] - Whether to normalize the output vector.
 * @return {Vector3} Fresh `Vector3`.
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
 * Wraps a scalar or TSL `Node` into a live `UniformNode<float>`.
 *
 * @private
 * @param {any} value - Initial scalar or TSL node.
 * @param {number} fallback - Default value.
 * @return {Object} Float uniform or passed node.
 */
function _toFloatUniform( value, fallback ) {

	if ( value && value.isNode ) return value;

	return uniform( value !== undefined && value !== null && Number.isFinite( Number( value ) ) ? Number( value ) : fallback );

}

/**
 * Wraps a color input or TSL `Node` into a live `UniformNode<color>`.
 *
 * @private
 * @param {any} value - Initial color or TSL node.
 * @param {number} fallbackHex - Fallback hex integer.
 * @return {Object} Color uniform or passed node.
 */
function _toColorUniform( value, fallbackHex ) {

	if ( value && value.isNode ) return value;

	return uniform( _resolveColor( value, fallbackHex ) );

}

/**
 * Wraps a 3D vector input or TSL `Node` into a live `UniformNode<vec3>`.
 *
 * @private
 * @param {any} value - Initial vector or TSL node.
 * @param {number} x - Fallback X.
 * @param {number} y - Fallback Y.
 * @param {number} z - Fallback Z.
 * @param {boolean} [shouldNormalize=false] - Whether to normalize.
 * @return {Object} Vector3 uniform or passed node.
 */
function _toVec3Uniform( value, x, y, z, shouldNormalize = false ) {

	if ( value && value.isNode ) return value;

	return uniform( _toVector3( value, x, y, z, shouldNormalize ) );

}

/**
 * Assigns a numeric value safely to a uniform node.
 *
 * @private
 * @param {Object} uniformNode - Target uniform node.
 * @param {number} value - New scalar value.
 */
function _setUniformFloat( uniformNode, value ) {

	if ( uniformNode && typeof uniformNode === 'object' && 'value' in uniformNode ) {

		uniformNode.value = value;

	}

}

/**
 * Assigns a hex color safely to a color uniform node.
 *
 * @private
 * @param {Object} uniformNode - Target color uniform node.
 * @param {number} hex - Hex color value.
 */
function _setUniformColorHex( uniformNode, hex ) {

	if ( uniformNode && typeof uniformNode === 'object' && 'value' in uniformNode ) {

		const dest = uniformNode.value;

		if ( dest && dest.isColor ) {

			dest.setHex( hex );

		} else if ( dest && dest.isVector3 ) {

			_c1.setHex( hex );
			dest.set( _c1.r, _c1.g, _c1.b );

		}

	}

}

/**
 * Assigns a 3-element vector safely to a `vec3` uniform node.
 *
 * @private
 * @param {Object} uniformNode - Target vec3 uniform node.
 * @param {Array<number>} arr - `[x, y, z]` values.
 * @param {boolean} [shouldNormalize=false] - Whether to normalize the destination vector.
 */
function _setUniformVec3( uniformNode, arr, shouldNormalize = false ) {

	if ( uniformNode && typeof uniformNode === 'object' && 'value' in uniformNode ) {

		const dest = uniformNode.value;

		if ( dest && dest.isVector3 ) {

			dest.set( arr[ 0 ], arr[ 1 ], arr[ 2 ] );
			if ( shouldNormalize && dest.lengthSq() > 0 ) dest.normalize();

		}

	}

}

/**
 * Hash-without-sine deterministic 3D-to-1D scalar hash in `[0, 1)`.
 * Zero texture lookups and zero `pow()` calls.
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
 * Smooth Hermite trilinearly interpolated 3D value noise in `[0, 1]`.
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
 * 3-octave 3D fractional Brownian motion (fBm) normalized to `[0, 1]`.
 * Uses prime inter-octave translation offsets to eliminate grid alignment.
 *
 * @private
 */
const _fireFbm3 = /*@__PURE__*/ Fn( ( [ pos ] ) => {

	const n0 = _valueNoise3( pos );
	const p1 = pos.mul( 2.07 ).add( vec3( 19.3, 37.1, 11.7 ) );
	const n1 = _valueNoise3( p1 );
	const p2 = p1.mul( 2.05 ).add( vec3( 13.9, 23.3, 29.7 ) );
	const n2 = _valueNoise3( p2 );

	return n0.mul( 0.5 ).add( n1.mul( 0.25 ) ).add( n2.mul( 0.125 ) ).div( 0.875 );

}, { pos: 'vec3', return: 'float' } );

/**
 * Fast 2-octave 3D fBm normalized to `[0, 1]` used for the 4-step inner shadow light march.
 *
 * @private
 */
const _fireFbm2 = /*@__PURE__*/ Fn( ( [ pos ] ) => {

	const n0 = _valueNoise3( pos );
	const n1 = _valueNoise3( pos.mul( 2.07 ).add( vec3( 19.3, 37.1, 11.7 ) ) );

	return n0.mul( 0.5 ).add( n1.mul( 0.25 ) ).div( 0.75 );

}, { pos: 'vec3', return: 'float' } );

/**
 * Deeply frozen catalog of 5 Houdini Pyro-calibrated volumetric fire, plasma,
 * dark smoke, and ethereal mist presets.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const RAYMARCHED_FIRE_PRESETS = /*@__PURE__*/ _deepFreeze( {

	REALISTIC_FORGE_FIRE: {
		id: 'REALISTIC_FORGE_FIRE',
		name: 'REALISTIC_FORGE_FIRE',
		label: 'Industrial Forge Fire & Self-Shadowed Soot Plume',
		coreColor: 0xffd65c, // ~3800K AgX-calibrated golden-white core kernel (low blue avoids grey washout!)
		midColor: 0xff4a02, // ~2100K blazing molten forge orange flame tongues
		outerColor: 0x9e0a00, // ~1200K deep fiery crimson licking tips
		smokeColor: 0x1a191d, // sculpted charcoal-soot smoke catching rim & firelight
		lightColor: 0xffe8cc,
		ambientColor: 0x262834,
		lightDirection: [ 0.45, 0.78, 0.43 ],
		riseSpeed: 1.55,
		swirlStrength: 1.45,
		turbulence: 1.65,
		noiseScale: 1.75,
		fireIntensity: 3.15,
		firePresence: 1.0,
		fireHeight: 0.72,
		fireRadius: 0.34,
		smokeDensity: 3.6,
		smokePresence: 1.0,
		smokeThreshold: 0.24,
		smokeBaseHeight: 0.42,
		internalGlow: 3.2,
		flickerRate: 10.5,
		lightIntensity: 24.0,
		lightPointColor: 0xff6e18,
		defaultWidth: 1.8,
		defaultHeight: 3.2,
		defaultDepth: 1.8
	},

	CAMPFIRE_PLUME: {
		id: 'CAMPFIRE_PLUME',
		name: 'CAMPFIRE_PLUME',
		label: 'Natural Crackling Campfire & Warm Wood Smoke',
		coreColor: 0xffda68,
		midColor: 0xff5a06,
		outerColor: 0xa81202,
		smokeColor: 0x322e2b,
		lightColor: 0xffeed6,
		ambientColor: 0x323848,
		lightDirection: [ 0.42, 0.80, 0.42 ],
		riseSpeed: 1.25,
		swirlStrength: 1.05,
		turbulence: 1.35,
		noiseScale: 1.55,
		fireIntensity: 2.75,
		firePresence: 0.95,
		fireHeight: 0.68,
		fireRadius: 0.31,
		smokeDensity: 2.6,
		smokePresence: 0.85,
		smokeThreshold: 0.30,
		smokeBaseHeight: 0.42,
		internalGlow: 2.2,
		flickerRate: 8.2,
		lightIntensity: 15.0,
		lightPointColor: 0xff8e34,
		defaultWidth: 1.5,
		defaultHeight: 2.6,
		defaultDepth: 1.5
	},

	ARCANE_PLASMA: {
		id: 'ARCANE_PLASMA',
		name: 'ARCANE_PLASMA',
		label: 'Electric Cyan-Violet Arcane Plasma Vortex',
		coreColor: 0xeaffff,
		midColor: 0x26d8ff,
		outerColor: 0x8f24f0,
		smokeColor: 0x16102c,
		lightColor: 0xb4dcff,
		ambientColor: 0x241848,
		lightDirection: [ 0.35, 0.82, 0.45 ],
		riseSpeed: 1.85,
		swirlStrength: 2.45,
		turbulence: 1.55,
		noiseScale: 1.65,
		fireIntensity: 3.6,
		firePresence: 1.0,
		fireHeight: 0.80,
		fireRadius: 0.33,
		smokeDensity: 3.1,
		smokePresence: 0.88,
		smokeThreshold: 0.35,
		smokeBaseHeight: 0.14,
		internalGlow: 2.6,
		flickerRate: 13.0,
		lightIntensity: 22.0,
		lightPointColor: 0x4ae0ff,
		defaultWidth: 1.7,
		defaultHeight: 3.0,
		defaultDepth: 1.7
	},

	THICK_DARK_SMOKE: {
		id: 'THICK_DARK_SMOKE',
		name: 'THICK_DARK_SMOKE',
		label: 'Dense Industrial Oil Smoke & Sunlit Silver Rims',
		coreColor: 0xff8830,
		midColor: 0x8c2208,
		outerColor: 0x381208,
		smokeColor: 0x191a1d,
		lightColor: 0xfff0dc,
		ambientColor: 0x38404d,
		lightDirection: [ 0.55, 0.72, 0.42 ],
		riseSpeed: 0.78,
		swirlStrength: 0.85,
		turbulence: 1.25,
		noiseScale: 1.25,
		fireIntensity: 0.35,
		firePresence: 0.12,
		fireHeight: 0.32,
		fireRadius: 0.22,
		smokeDensity: 5.4,
		smokePresence: 1.0,
		smokeThreshold: 0.26,
		smokeBaseHeight: 0.04,
		internalGlow: 0.55,
		flickerRate: 4.0,
		lightIntensity: 3.0,
		lightPointColor: 0xcc4e1c,
		defaultWidth: 2.4,
		defaultHeight: 3.8,
		defaultDepth: 2.4
	},

	ETHEREAL_MIST: {
		id: 'ETHEREAL_MIST',
		name: 'ETHEREAL_MIST',
		label: 'Soft Luminous Volumetric Sanctuary Mist',
		coreColor: 0xdff8ff,
		midColor: 0x72c8e8,
		outerColor: 0x366898,
		smokeColor: 0x9ab8cc,
		lightColor: 0xe6f4ff,
		ambientColor: 0x587696,
		lightDirection: [ 0.30, 0.90, 0.31 ],
		riseSpeed: 0.32,
		swirlStrength: 0.55,
		turbulence: 0.75,
		noiseScale: 1.05,
		fireIntensity: 0.42,
		firePresence: 0.24,
		fireHeight: 0.48,
		fireRadius: 0.38,
		smokeDensity: 1.45,
		smokePresence: 0.95,
		smokeThreshold: 0.28,
		smokeBaseHeight: 0.02,
		internalGlow: 0.65,
		flickerRate: 2.2,
		lightIntensity: 5.0,
		lightPointColor: 0x8cd8ff,
		defaultWidth: 3.6,
		defaultHeight: 1.8,
		defaultDepth: 3.6
	}

} );

const PRESET_NAMES = Object.freeze( Object.keys( RAYMARCHED_FIRE_PRESETS ) );

/**
 * Resolves a preset key case-insensitively against {@link RAYMARCHED_FIRE_PRESETS}.
 *
 * @private
 * @param {string} [presetName='REALISTIC_FORGE_FIRE'] - Requested preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolvePresetKey( presetName = 'REALISTIC_FORGE_FIRE' ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( `RaymarchedFireVolumeNode: Preset name must be a non-empty string. Available presets: ${ PRESET_NAMES.join( ', ' ) }.` );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! RAYMARCHED_FIRE_PRESETS[ key ] ) {

		throw new Error( `RaymarchedFireVolumeNode: Unknown preset "${ presetName }". Available presets: ${ PRESET_NAMES.join( ', ' ) }.` );

	}

	return key;

}

/**
 * Pure WebGPU TSL 3D volumetric raymarched fire & self-shadowed billowing smoke node.
 *
 * Evaluates an exact object-space ray-box slab intersection against `[-0.5, 0.5]^3`
 * (rendered on a `BackSide` unit cube so cameras can enter the volume freely), jitters
 * the ray start via `interleavedGradientNoise( screenCoordinate.xy )`, and marches
 * through a 3D curl-warped buoyant fBm field separating a physical blackbody fire fuel
 * core from a self-shadowed Beer-Powder smoke plume illuminated both by a directional key
 * light and an internal core firelight anchor at `( 0, -0.25, 0 )`.
 *
 * Outputs `vec4( unpremultipliedRGB, alpha )` ready for standard `NormalBlending`.
 *
 * @augments Node
 */
export class RaymarchedFireVolumeNode extends Node {

	static get type() {

		return 'RaymarchedFireVolumeNode';

	}

	/**
	 * Constructs a new volumetric fire/smoke raymarch node.
	 *
	 * @param {Object} [options={}] - Volume parameters or `{ preset, ...overrides }`.
	 * @param {string} [options.preset='REALISTIC_FORGE_FIRE'] - Preset key from {@link RAYMARCHED_FIRE_PRESETS}.
	 * @param {number} [options.steps=40] - Compile-time primary raymarch step count clamped to `[8, 64]`.
	 * @param {number} [options.lightSteps=4] - Compile-time in-volume self-shadowing light march steps clamped to `[1, 8]`.
	 * @param {(number|Node<float>)} [options.time=0.0] - Pure-time animation clock in seconds.
	 */
	constructor( options = {} ) {

		super( 'vec4' );

		const opts = options || {};
		const presetKey = _resolvePresetKey( opts.preset !== undefined ? opts.preset : 'REALISTIC_FORGE_FIRE' );
		const preset = RAYMARCHED_FIRE_PRESETS[ presetKey ];

		/**
		 * Type guard flag for `RaymarchedFireVolumeNode`.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isRaymarchedFireVolumeNode = true;

		/**
		 * Canonical name of the active preset.
		 *
		 * @type {string}
		 */
		this.presetName = presetKey;

		/**
		 * Compile-time primary raymarch step count (`[8, 64]`, default `40`).
		 *
		 * @type {number}
		 * @default 40
		 */
		this.steps = _clampInt( opts.steps, 8, 64, 40 );

		/**
		 * Compile-time inner shadow light-march step count (`[1, 8]`, default `4`).
		 *
		 * @type {number}
		 * @default 4
		 */
		this.lightSteps = _clampInt( opts.lightSteps, 1, 8, 4 );

		// Live uniforms
		this.time = _toFloatUniform( opts.time, 0.0 );
		this.coreColor = _toColorUniform( opts.coreColor, preset.coreColor );
		this.midColor = _toColorUniform( opts.midColor, preset.midColor );
		this.outerColor = _toColorUniform( opts.outerColor, preset.outerColor );
		this.smokeColor = _toColorUniform( opts.smokeColor, preset.smokeColor );
		this.lightColor = _toColorUniform( opts.lightColor, preset.lightColor );
		this.ambientColor = _toColorUniform( opts.ambientColor, preset.ambientColor );
		this.lightDirection = _toVec3Uniform(
			opts.lightDirection,
			preset.lightDirection[ 0 ],
			preset.lightDirection[ 1 ],
			preset.lightDirection[ 2 ],
			true
		);
		this.riseSpeed = _toFloatUniform( opts.riseSpeed, preset.riseSpeed );
		this.swirlStrength = _toFloatUniform( opts.swirlStrength, preset.swirlStrength );
		this.turbulence = _toFloatUniform( opts.turbulence, preset.turbulence );
		this.noiseScale = _toFloatUniform( opts.noiseScale, preset.noiseScale );
		this.fireIntensity = _toFloatUniform( opts.fireIntensity, preset.fireIntensity );
		this.firePresence = _toFloatUniform( opts.firePresence, preset.firePresence );
		this.fireHeight = _toFloatUniform( opts.fireHeight, preset.fireHeight );
		this.fireRadius = _toFloatUniform( opts.fireRadius, preset.fireRadius );
		this.smokeDensity = _toFloatUniform( opts.smokeDensity, preset.smokeDensity );
		this.smokePresence = _toFloatUniform( opts.smokePresence, preset.smokePresence );
		this.smokeThreshold = _toFloatUniform( opts.smokeThreshold, preset.smokeThreshold );
		this.smokeBaseHeight = _toFloatUniform( opts.smokeBaseHeight, preset.smokeBaseHeight );
		this.internalGlow = _toFloatUniform( opts.internalGlow, preset.internalGlow );
		this.flickerRate = _toFloatUniform( opts.flickerRate, preset.flickerRate );
		this.seed = _toFloatUniform( opts.seed, 0.0 );

	}

	/**
	 * Updates all live uniforms to match a preset from {@link RAYMARCHED_FIRE_PRESETS}.
	 *
	 * @param {string} presetName - Preset key (case-insensitive).
	 * @return {RaymarchedFireVolumeNode} This node for chaining.
	 */
	applyPreset( presetName ) {

		const key = _resolvePresetKey( presetName );
		const preset = RAYMARCHED_FIRE_PRESETS[ key ];

		this.presetName = key;

		_setUniformColorHex( this.coreColor, preset.coreColor );
		_setUniformColorHex( this.midColor, preset.midColor );
		_setUniformColorHex( this.outerColor, preset.outerColor );
		_setUniformColorHex( this.smokeColor, preset.smokeColor );
		_setUniformColorHex( this.lightColor, preset.lightColor );
		_setUniformColorHex( this.ambientColor, preset.ambientColor );
		_setUniformVec3( this.lightDirection, preset.lightDirection, true );
		_setUniformFloat( this.riseSpeed, preset.riseSpeed );
		_setUniformFloat( this.swirlStrength, preset.swirlStrength );
		_setUniformFloat( this.turbulence, preset.turbulence );
		_setUniformFloat( this.noiseScale, preset.noiseScale );
		_setUniformFloat( this.fireIntensity, preset.fireIntensity );
		_setUniformFloat( this.firePresence, preset.firePresence );
		_setUniformFloat( this.fireHeight, preset.fireHeight );
		_setUniformFloat( this.fireRadius, preset.fireRadius );
		_setUniformFloat( this.smokeDensity, preset.smokeDensity );
		_setUniformFloat( this.smokePresence, preset.smokePresence );
		_setUniformFloat( this.smokeThreshold, preset.smokeThreshold );
		_setUniformFloat( this.smokeBaseHeight, preset.smokeBaseHeight );
		_setUniformFloat( this.internalGlow, preset.internalGlow );
		_setUniformFloat( this.flickerRate, preset.flickerRate );

		return this;

	}

	/**
	 * Sets the pure-time deterministic animation clock in seconds.
	 *
	 * @param {number} t - Time in seconds.
	 * @return {RaymarchedFireVolumeNode} This node for chaining.
	 */
	setTime( t ) {

		const safeT = Number.isFinite( t ) ? t : 0.0;
		_setUniformFloat( this.time, safeT );
		return this;

	}

	/**
	 * Builds the WebGPU TSL volumetric raymarching graph.
	 *
	 * @return {Node<vec4>} Output `vec4( colorRGB, alpha )` ready for `NormalBlending`.
	 */
	setup() {

		const primarySteps = this.steps;
		const shadowSteps = this.lightSteps;

		const raymarchFn = Fn( () => {

			// 1. Exact object-space ray-box intersection against unit cube [-0.5, 0.5]^3
			const rayOrigin = modelWorldMatrixInverse.mul( vec4( cameraPosition, float( 1.0 ) ) ).xyz.toConst();
			const rayDelta = positionLocal.sub( rayOrigin ).toConst();
			const distToBackFace = length( rayDelta ).toConst();
			const rayDir = rayDelta.div( max( distToBackFace, float( 1e-6 ) ) ).toConst();

			const safeDirX = select( abs( rayDir.x ).lessThan( 1e-6 ), float( 1e-6 ), rayDir.x );
			const safeDirY = select( abs( rayDir.y ).lessThan( 1e-6 ), float( 1e-6 ), rayDir.y );
			const safeDirZ = select( abs( rayDir.z ).lessThan( 1e-6 ), float( 1e-6 ), rayDir.z );
			const invDir = vec3(
				float( 1.0 ).div( safeDirX ),
				float( 1.0 ).div( safeDirY ),
				float( 1.0 ).div( safeDirZ )
			).toConst();

			const t0 = vec3( - 0.5 ).sub( rayOrigin ).mul( invDir );
			const t1 = vec3( 0.5 ).sub( rayOrigin ).mul( invDir );
			const tSmall = min( t0, t1 ).toConst();
			const tBig = max( t0, t1 ).toConst();

			const tNearRaw = max( max( tSmall.x, tSmall.y ), tSmall.z );
			const tFarRaw = min( min( tBig.x, tBig.y ), tBig.z );

			// Clamp tNear >= 0 so cameras flying inside the bounding box still raymarch cleanly
			const tNear = max( tNearRaw, float( 0.0 ) ).toConst();
			const tFar = min( tFarRaw, distToBackFace ).toConst();

			// Transform key light direction into object local space (NaN-safe normalize)
			const rawLightLocal = modelWorldMatrixInverse.mul( vec4( this.lightDirection, float( 0.0 ) ) ).xyz.toConst();
			const lightDirLocal = rawLightLocal.div( max( length( rawLightLocal ), float( 1e-5 ) ) ).toConst();

			// Polynomial forward-scattering rim phase (zero pow())
			const cosSun = max( dot( rayDir, lightDirLocal ), float( 0.0 ) );
			const forwardRim = float( 0.65 ).add( cosSun.mul( cosSun ).mul( 0.65 ) ).toConst();

			// Pure-time advection and deterministic multi-harmonic flicker
			const tRise = this.time.mul( this.riseSpeed ).toConst();
			const flicker = float( 1.0 )
				.add( sin( this.time.mul( this.flickerRate ) ).mul( 0.075 ) )
				.add( cos( this.time.mul( this.flickerRate.mul( 1.73 ) ).add( 1.15 ) ).mul( 0.045 ) )
				.toConst();

			const seedOffset = vec3( this.seed.mul( 13.7 ), this.seed.mul( 7.3 ), this.seed.mul( 19.1 ) ).toConst();
			const safeScale = max( this.noiseScale, float( 0.1 ) ).toConst();
			const safeTurb = max( this.turbulence, float( 0.0 ) ).toConst();
			const safeSmokeDens = max( this.smokeDensity, float( 0.0 ) ).toConst();
			const safeFireInt = max( this.fireIntensity, float( 0.0 ) ).toConst();
			const firePres = clamp( this.firePresence, float( 0.0 ), float( 1.5 ) ).toConst();
			const smokePres = clamp( this.smokePresence, float( 0.0 ), float( 1.5 ) ).toConst();
			const coreAnchor = vec3( 0.0, - 0.25, 0.0 ).toConst();

			const accumRadiance = vec3( 0.0 ).toVar();
			const transmittance = float( 1.0 ).toVar();

			If( tFar.greaterThan( tNear.add( 1e-4 ) ), () => {

				const marchSpan = tFar.sub( tNear ).toConst();
				const stepSize = marchSpan.div( float( primarySteps ) ).toConst();
				const lightStepSize = float( 0.56 ).div( float( shadowSteps ) ).toConst();

				// Screen-space interleaved gradient noise eliminates slicing bands
				const jitter = interleavedGradientNoise( screenCoordinate.xy ).toConst();

				Loop( primarySteps, ( { i } ) => {

					const dist = tNear.add( float( i ).add( jitter ).mul( stepSize ) ).toConst();
					const p = rayOrigin.add( rayDir.mul( dist ) ).toConst();

					// Smooth 3D bounding-box border falloff (tight bottom anchor so flames emerge straight from fuel bed!)
					const edgeXZ = max( abs( p.x ), abs( p.z ) );
					const maskXZ = float( 1.0 ).sub( smoothstep( float( 0.38 ), float( 0.495 ), edgeXZ ) );
					const maskTop = float( 1.0 ).sub( smoothstep( float( 0.38 ), float( 0.495 ), p.y ) );
					const maskBot = smoothstep( float( - 0.495 ), float( - 0.44 ), p.y );
					const boxMask = maskXZ.mul( maskTop ).mul( maskBot ).toConst();

					If( boxMask.greaterThan( 0.002 ), () => {

						const h = clamp( p.y.add( 0.5 ), float( 0.0 ), float( 1.0 ) ).toConst();

						// Tangential vortex swirl around the vertical plume axis
						const swirlAngle = this.swirlStrength.mul( h.mul( 2.45 ).sub( tRise.mul( 0.55 ) ) ).toConst();
						const cs = cos( swirlAngle );
						const sn = sin( swirlAngle );
						const sx = p.x.mul( cs ).sub( p.z.mul( sn ) );
						const sz = p.x.mul( sn ).add( p.z.mul( cs ) );
						const swirled = vec3( sx, p.y, sz ).toConst();

						// Strong 3D curl-style multi-scale domain warp carving wild swirling flame tongues & smoke billows!
						const warpCoord = vec3( sx, p.y.sub( tRise.mul( 0.68 ) ), sz )
							.mul( safeScale.mul( 3.2 ) )
							.add( seedOffset )
							.toConst();
						const wX = _fireFbm2( warpCoord ).sub( 0.5 );
						const wY = _fireFbm2( warpCoord.add( vec3( 13.7, 29.3, 7.1 ) ) ).sub( 0.5 );
						const wZ = _fireFbm2( warpCoord.add( vec3( 31.1, 11.9, 23.7 ) ) ).sub( 0.5 );
						const warpAmp = safeTurb.mul( 0.24 ).mul( float( 0.20 ).add( h.mul( 1.25 ) ) );
						const warpedP = swirled.add( vec3( wX, wY.mul( 0.75 ), wZ ).mul( warpAmp ) ).toConst();

						// High-frequency vertically stretched 3D ridged-turbulence fBm for razor-sharp licking flame sheets!
						const flameCoord = vec3(
							warpedP.x.mul( safeScale.mul( 8.5 ) ),
							warpedP.y.mul( safeScale.mul( 4.2 ) ).sub( tRise.mul( 3.2 ) ),
							warpedP.z.mul( safeScale.mul( 8.5 ) )
						).add( seedOffset );
						const flameFbmRaw = _fireFbm3( flameCoord ).toConst();
						const flameRidge = float( 1.0 ).sub( abs( flameFbmRaw.mul( 2.0 ).sub( 1.0 ) ) ).toConst();
						const flameFbm = mix( flameFbmRaw, flameRidge.mul( flameRidge ), float( 0.72 ) ).toConst();

						const smokeCoord = warpedP.mul( safeScale.mul( 3.6 ) )
							.sub( vec3( 0.0, tRise.mul( 1.25 ), 0.0 ) )
							.add( seedOffset.add( vec3( 17.3, 5.1, 11.9 ) ) );
						const smokeFbm = _fireFbm3( smokeCoord ).toConst();

						// Organic horizontal buoyant sway + domain-warped silhouette radius (breaks smooth geometric cone!)
						const swayX = sin( h.mul( 5.2 ).sub( tRise.mul( 1.8 ) ).add( this.seed ) ).mul( 0.072 ).mul( h );
						const swayZ = cos( h.mul( 4.3 ).sub( tRise.mul( 1.5 ) ).add( this.seed.mul( 1.3 ) ) ).mul( 0.072 ).mul( h );
						const radialVec = vec3( warpedP.x.sub( swayX ), float( 0.0 ), warpedP.z.sub( swayZ ) );
						const rXZ = length( radialVec ).toConst();

						// --- A. Physically Separated Turbulent Fire Fuel Core (Wild Licking Tongues!) ---
						const hFireNorm = clamp( h.div( max( this.fireHeight, float( 0.12 ) ) ), float( 0.0 ), float( 1.0 ) ).toConst();
						const baseInflate = smoothstep( float( 0.0 ), float( 0.05 ), hFireNorm );
						const tipTaper = float( 1.0 ).sub( smoothstep( float( 0.08 ), float( 1.0 ), hFireNorm ) );
						const localFlameRad = max( this.fireRadius.mul( mix( float( 0.16 ), float( 1.08 ), tipTaper ) ), float( 0.035 ) );
						const rNormFire = rXZ.div( localFlameRad );

						// Aggressive turbulent carving breaks the silhouette into crisp multi-tongue fiery filaments with dark pockets
						const flameVerticalEnv = baseInflate.mul( float( 1.0 ).sub( smoothstep( float( 0.18 ), float( 1.0 ), hFireNorm ) ) ).toConst();
						const flameRadialEnv = float( 1.0 ).sub( smoothstep( float( 0.05 ), float( 1.08 ), rNormFire.mul( rNormFire ) ) ).toConst();
						const carveBias = mix( float( 0.24 ), float( 0.62 ), hFireNorm );
						const turbCarve = smoothstep( carveBias, carveBias.add( 0.30 ), flameFbm );
						const coreAnchorFuel = flameRadialEnv.mul( float( 1.0 ).sub( smoothstep( float( 0.0 ), float( 0.18 ), hFireNorm ) ) ).mul( flameFbm ).mul( 0.55 );
						const flameTongue = flameRadialEnv.mul( flameVerticalEnv ).mul( turbCarve.mul( 1.85 ) ).add( coreAnchorFuel );
						const temperature = clamp(
							flameTongue.mul( float( 1.30 ).sub( hFireNorm.mul( 0.45 ) ) ).mul( firePres ).mul( flicker ),
							float( 0.0 ),
							float( 1.15 )
						).mul( boxMask ).toConst();

						const fireDens = smoothstep( float( 0.12 ), float( 0.52 ), temperature ).mul( firePres ).toConst();

						// Physically calibrated AgX blackbody ramp: deep fiery crimson -> blazing saturated orange -> tight golden core!
						const tNorm = clamp( temperature, float( 0.0 ), float( 1.12 ) ).toConst();
						const colLowMid = mix( this.outerColor, this.midColor, smoothstep( float( 0.14 ), float( 0.56 ), tNorm ) );
						const blackbodyCol = mix( colLowMid, this.coreColor, smoothstep( float( 0.78 ), float( 1.08 ), tNorm ) );
						const tSq = tNorm.mul( tNorm );
						const stefanBoost = mix( float( 0.55 ), float( 2.85 ), clamp( tSq.mul( tNorm ), float( 0.0 ), float( 1.25 ) ) );
						const fireEmission = blackbodyCol.mul( stefanBoost ).mul( safeFireInt ).mul( fireDens ).toConst();

						// --- B. Thick Billowing Turbulent Smoke Plume ---
						const smokeRiseMask = smoothstep(
							this.smokeBaseHeight,
							min( this.smokeBaseHeight.add( 0.24 ), float( 0.95 ) ),
							h
						);
						const smokeTopFade = float( 1.0 ).sub( smoothstep( float( 0.72 ), float( 1.0 ), h ) );
						const smokeRadius = mix( float( 0.26 ), float( 0.47 ), smoothstep( float( 0.08 ), float( 0.88 ), h ) );
						const rNormSmoke = rXZ.div( smokeRadius );
						const smokeEnvelope = float( 1.0 ).sub( smoothstep( float( 0.28 ), float( 1.02 ), rNormSmoke.mul( rNormSmoke ) ) )
							.mul( smokeRiseMask )
							.mul( smokeTopFade );

						// Carve billowing clouds with 3D fBm; suppress dense soot inside the white-hot combustion core
						const coreBurnout = float( 1.0 ).sub( smoothstep( float( 0.55 ), float( 1.02 ), temperature ).mul( 0.72 ) );
						const smokeSignal = smokeEnvelope.mul( mix( float( 0.40 ), float( 1.35 ), smokeFbm ) );
						const smokeLocal = smoothstep(
							this.smokeThreshold,
							this.smokeThreshold.add( 0.34 ),
							smokeSignal
						).mul( coreBurnout ).mul( smokePres ).mul( boxMask ).toConst();

						// --- C. In-Volume 4-Step Beer-Powder Light March + Internal Core Firelight ---
						const stepScatter = vec3( 0.0 ).toVar();

						If( smokeLocal.greaterThan( 0.004 ), () => {

							const tauLight = float( 0.0 ).toVar();

							Loop( { start: 0, end: shadowSteps, name: 'li' }, ( { li } ) => {

								const lDist = float( li ).add( 0.5 ).mul( lightStepSize );
								const lPos = p.add( lightDirLocal.mul( lDist ) ).toConst();
								const lEdge = max( abs( lPos.x ), max( abs( lPos.y ), abs( lPos.z ) ) );

								If( lEdge.lessThan( 0.495 ), () => {

									const lBoxMask = float( 1.0 ).sub( smoothstep( float( 0.37 ), float( 0.495 ), lEdge ) );
									const lH = clamp( lPos.y.add( 0.5 ), float( 0.0 ), float( 1.0 ) );
									const lSmokeRise = smoothstep(
										this.smokeBaseHeight,
										min( this.smokeBaseHeight.add( 0.24 ), float( 0.95 ) ),
										lH
									);
									const lSmokeTop = float( 1.0 ).sub( smoothstep( float( 0.72 ), float( 1.0 ), lH ) );
									const lSmokeRad = mix( float( 0.26 ), float( 0.47 ), smoothstep( float( 0.08 ), float( 0.88 ), lH ) );
									const lR = length( vec3( lPos.x, float( 0.0 ), lPos.z ) ).div( lSmokeRad );
									const lEnv = float( 1.0 ).sub( smoothstep( float( 0.28 ), float( 1.02 ), lR.mul( lR ) ) )
										.mul( lSmokeRise )
										.mul( lSmokeTop );

									const lCoord = lPos.mul( safeScale.mul( 2.05 ) )
										.sub( vec3( 0.0, tRise.mul( 1.02 ), 0.0 ) )
										.add( seedOffset.add( vec3( 17.3, 5.1, 11.9 ) ) );
									const lFbm = _fireFbm2( lCoord );
									const lSig = lEnv.mul( mix( float( 0.40 ), float( 1.35 ), lFbm ) );
									const lDens = smoothstep( this.smokeThreshold, this.smokeThreshold.add( 0.34 ), lSig )
										.mul( smokePres )
										.mul( lBoxMask );

									tauLight.addAssign( lDens.mul( safeSmokeDens ).mul( lightStepSize ) );

								} );

							} );

							// Beer-Powder multi-scattering: exp(-tau) * (1 - exp(-2*tau)) + 0.25 * exp(-0.25*tau)
							const beer = exp( tauLight.negate() );
							const powder = float( 1.0 ).sub( exp( tauLight.mul( - 2.0 ) ) );
							const multiScatter = exp( tauLight.mul( - 0.25 ) ).mul( 0.25 );
							const beerPowder = beer.mul( powder ).mul( 1.65 ).add( beer.mul( 0.45 ) ).add( multiScatter ).toConst();

							// Direct sunlit rim + height-graded sky/room ambient
							const ambWeight = float( 0.30 ).add( h.mul( 0.70 ) );
							const extLight = this.lightColor.mul( beerPowder ).mul( forwardRim ).mul( 1.55 )
								.add( this.ambientColor.mul( ambWeight ) );

							// Internal core firelight glow from (0, -0.25, 0) illuminating overhanging smoke undersides
							const toCore = p.sub( coreAnchor );
							const dCoreSq = dot( toCore, toCore );
							const coreAtten = float( 1.0 ).div( float( 1.0 ).add( dCoreSq.mul( 13.5 ) ) );
							const underSideBias = float( 1.0 ).sub( smoothstep( float( 0.18 ), float( 0.92 ), h ).mul( 0.45 ) );
							const coreGlowCol = mix( this.outerColor, this.midColor, float( 0.55 ) );
							const internalFire = coreGlowCol.mul( coreAtten ).mul( underSideBias )
								.mul( this.internalGlow )
								.mul( firePres )
								.mul( flicker );

							// Dense soot absorbs external light proportionally to smokeColor while scattering warm internal firelight
							stepScatter.assign(
								this.smokeColor.mul( extLight )
									.add( this.smokeColor.add( vec3( 0.14 ) ).mul( internalFire ) )
							);

						} );

						// --- D. Radiative Transfer Integration (Smoke Extinction + Luminous Fire Emission) ---
						const sigmaSmoke = smokeLocal.mul( safeSmokeDens );
						const sigmaFire = fireDens.mul( 1.25 );
						const sigmaTotal = sigmaSmoke.add( sigmaFire ).toConst();

						If( sigmaTotal.greaterThan( 1e-4 ), () => {

							const stepTransmittance = exp( sigmaTotal.mul( stepSize ).negate() ).toConst();
							const smokeStepAlpha = float( 1.0 ).sub( exp( sigmaSmoke.mul( stepSize ).negate() ) );

							// Energy-conserving in-scattered smoke + HDR blackbody fire emission attenuated by foreground transmittance
							const smokeContrib = stepScatter.mul( smokeStepAlpha );
							const fireContrib = fireEmission.mul( stepSize ).mul( 1.65 );

							accumRadiance.addAssign( transmittance.mul( smokeContrib.add( fireContrib ) ) );
							transmittance.mulAssign( stepTransmittance );

						} );

						If( transmittance.lessThan( 0.02 ), () => {

							Break();

						} );

					} );

				} );

			} );

			// Convert premultiplied volumetric accumulation cleanly for NormalBlending
			const alpha = clamp( float( 1.0 ).sub( transmittance ), float( 0.0 ), float( 1.0 ) ).toConst();
			const safeDenom = max( alpha, float( 0.004 ) );
			const edgeSmooth = smoothstep( float( 0.0 ), float( 0.004 ), alpha );
			const outRGB = max( accumRadiance.div( safeDenom ).mul( edgeSmooth ), vec3( 0.0 ) );

			return vec4( outRGB, alpha );

		} );

		return raymarchFn();

	}

}

/**
 * TSL helper function for creating a {@link RaymarchedFireVolumeNode}.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Volumetric fire/smoke configuration options.
 * @return {RaymarchedFireVolumeNode} Configured raymarched volume node.
 */
export const raymarchedFireVolume = ( options = {} ) => new RaymarchedFireVolumeNode( options );

/**
 * Creates a ready-to-render WebGPU `MeshBasicNodeMaterial` configured for true 3D
 * volumetric raymarching on a unit `BoxGeometry( 1, 1, 1 )` (`BackSide`, `transparent: true`,
 * `depthWrite: false`, `NormalBlending`).
 *
 * Exposes live uniforms on `material.userData.volumeUniforms`, the underlying TSL node on
 * `material.userData.volumeNode`, and convenience setters `material.userData.setTime( t )`
 * and `material.userData.setPreset( name )`.
 *
 * @param {(string|Object)} [presetOrOptions={}] - Preset name from {@link RAYMARCHED_FIRE_PRESETS} or full options object.
 * @param {Object} [overrides] - Optional overrides when the first argument is a preset name string.
 * @return {MeshBasicNodeMaterial} Configured 3D raymarched fire & smoke node material.
 */
export function createRaymarchedFireVolumeMaterial( presetOrOptions = {}, overrides = undefined ) {

	let opts;

	if ( typeof presetOrOptions === 'string' ) {

		opts = Object.assign( {}, overrides || {}, { preset: presetOrOptions } );

	} else {

		opts = presetOrOptions || {};

	}

	const volumeNode = new RaymarchedFireVolumeNode( opts );

	const material = new MeshBasicNodeMaterial( {
		transparent: opts.transparent !== undefined ? Boolean( opts.transparent ) : true,
		side: opts.side !== undefined ? opts.side : BackSide,
		depthWrite: opts.depthWrite !== undefined ? Boolean( opts.depthWrite ) : false,
		depthTest: opts.depthTest !== undefined ? Boolean( opts.depthTest ) : true,
		blending: opts.blending !== undefined ? opts.blending : NormalBlending,
		toneMapped: opts.toneMapped !== undefined ? Boolean( opts.toneMapped ) : false
	} );
	material.name = `Rusty3JS_RAYMARCHED_FIRE_${ volumeNode.presetName }`;

	// Evaluate raymarch node once per fragment and split into RGB + alpha
	const volSample = volumeNode.toVar();
	material.colorNode = volSample.rgb;
	material.opacityNode = volSample.a;

	// Transparent volume: alpha-0 G-buffer outputs keep the surface behind the box where the pass blends them
	// (CinematicGI); otherwise GTAO/SSGI read the box faces as solid geometry and print a hard-edged dark slab.
	// The normal value is packed view +Z, so a pass that does not blend gets a neutral normal, not zero.
	material.mrtNode = mrt( { normal: vec4( 0.5, 0.5, 1.0, 0.0 ), diffuseColor: vec4( 0.0 ) } );

	material.userData.volumeNode = volumeNode;
	material.userData.volumePreset = volumeNode.presetName;
	material.userData.steps = volumeNode.steps;
	material.userData.lightSteps = volumeNode.lightSteps;
	material.userData.volumeUniforms = {
		time: volumeNode.time,
		coreColor: volumeNode.coreColor,
		midColor: volumeNode.midColor,
		outerColor: volumeNode.outerColor,
		smokeColor: volumeNode.smokeColor,
		lightColor: volumeNode.lightColor,
		ambientColor: volumeNode.ambientColor,
		lightDirection: volumeNode.lightDirection,
		riseSpeed: volumeNode.riseSpeed,
		swirlStrength: volumeNode.swirlStrength,
		turbulence: volumeNode.turbulence,
		noiseScale: volumeNode.noiseScale,
		fireIntensity: volumeNode.fireIntensity,
		firePresence: volumeNode.firePresence,
		fireHeight: volumeNode.fireHeight,
		fireRadius: volumeNode.fireRadius,
		smokeDensity: volumeNode.smokeDensity,
		smokePresence: volumeNode.smokePresence,
		smokeThreshold: volumeNode.smokeThreshold,
		smokeBaseHeight: volumeNode.smokeBaseHeight,
		internalGlow: volumeNode.internalGlow,
		flickerRate: volumeNode.flickerRate,
		seed: volumeNode.seed
	};

	material.userData.setTime = ( t ) => {

		volumeNode.setTime( t );

	};

	material.userData.setPreset = ( name ) => {

		volumeNode.applyPreset( name );
		material.userData.volumePreset = volumeNode.presetName;
		material.name = `Rusty3JS_RAYMARCHED_FIRE_${ volumeNode.presetName }`;

	};

	return material;

}

/**
 * Ergonomic 3D Volumetric Raymarched Fire & Self-Shadowed Smoke Group.
 *
 * Wraps a true 3D unit `BoxGeometry( 1, 1, 1 )` raymarched mesh scaled to `( width, height, depth )`
 * with base resting at `y = 0` (so placing the group on a floor/hearth seats the fire naturally)
 * plus an optional synchronized multi-harmonic flickering `PointLight`.
 *
 * @augments Group
 */
export class RaymarchedFireVolume extends Group {

	/**
	 * Constructs a new 3D raymarched volumetric fire & smoke rig.
	 *
	 * @param {(string|Object)} [presetOrOptions={}] - Preset name from {@link RAYMARCHED_FIRE_PRESETS} or options object.
	 * @param {Object} [overrides] - Optional overrides when the first argument is a preset name string.
	 */
	constructor( presetOrOptions = {}, overrides = undefined ) {

		super();

		let opts;

		if ( typeof presetOrOptions === 'string' ) {

			opts = Object.assign( {}, overrides || {}, { preset: presetOrOptions } );

		} else {

			opts = presetOrOptions || {};

		}

		/**
		 * Type guard flag for `RaymarchedFireVolume`.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isRaymarchedFireVolume = true;
		this.type = 'RaymarchedFireVolume';
		this.name = opts.name || 'RaymarchedFireVolume';

		const presetKey = _resolvePresetKey( opts.preset !== undefined ? opts.preset : 'REALISTIC_FORGE_FIRE' );
		const preset = RAYMARCHED_FIRE_PRESETS[ presetKey ];

		this.presetName = presetKey;
		this._preset = preset;
		this.width = Number.isFinite( opts.width ) && opts.width > 0 ? opts.width : preset.defaultWidth;
		this.height = Number.isFinite( opts.height ) && opts.height > 0 ? opts.height : preset.defaultHeight;
		this.depth = Number.isFinite( opts.depth ) && opts.depth > 0 ? opts.depth : preset.defaultDepth;
		this.enableLight = opts.enableLight !== undefined ? Boolean( opts.enableLight ) : true;
		this.seed = Number.isFinite( opts.seed ) ? ( opts.seed | 0 ) : 1337;

		this._baseLightIntensity = opts.lightIntensity !== undefined && Number.isFinite( opts.lightIntensity )
			? opts.lightIntensity
			: preset.lightIntensity;
		this._baseLightColor = _resolveColor( opts.lightPointColor !== undefined ? opts.lightPointColor : opts.lightColorPoint, preset.lightPointColor );
		this._lastTime = 0.0;
		this._disposed = false;

		const materialOpts = Object.assign( {}, opts, {
			preset: presetKey,
			seed: opts.seed !== undefined ? opts.seed : ( this.seed % 1000 ) * 0.037
		} );

		/**
		 * Raymarched volumetric node material.
		 *
		 * @type {MeshBasicNodeMaterial}
		 */
		this.material = createRaymarchedFireVolumeMaterial( materialOpts );

		/**
		 * Underlying TSL `RaymarchedFireVolumeNode`.
		 *
		 * @type {RaymarchedFireVolumeNode}
		 */
		this.volumeNode = this.material.userData.volumeNode;

		/**
		 * Live TSL shader uniform map.
		 *
		 * @type {Object}
		 */
		this.uniforms = this.material.userData.volumeUniforms;

		this._geometry = new BoxGeometry( 1, 1, 1 );

		/**
		 * 3D unit bounding-box mesh hosting the volumetric raymarch shader.
		 *
		 * @type {Mesh}
		 */
		this.mesh = new Mesh( this._geometry, this.material );
		this.mesh.name = 'RaymarchedFireVolumeBox';
		this.mesh.scale.set( this.width, this.height, this.depth );
		this.mesh.position.set( 0, this.height * 0.5, 0 );
		this.mesh.frustumCulled = false;
		this.mesh.renderOrder = opts.renderOrder !== undefined ? opts.renderOrder : 2;
		this.add( this.mesh );

		/**
		 * Alias to {@link RaymarchedFireVolume#mesh}.
		 *
		 * @type {Mesh}
		 */
		this.volumeMesh = this.mesh;

		/**
		 * Optional synchronized flickering firelight.
		 *
		 * @type {?PointLight}
		 */
		this.light = null;

		if ( this.enableLight ) {

			const lightDistance = Number.isFinite( opts.lightDistance ) && opts.lightDistance >= 0 ? opts.lightDistance : 16.0;
			const lightDecay = Number.isFinite( opts.lightDecay ) && opts.lightDecay >= 0 ? opts.lightDecay : 2.0;
			this.light = new PointLight( this._baseLightColor.clone(), this._baseLightIntensity, lightDistance, lightDecay );
			this.light.name = 'RaymarchedFirePointLight';
			this.light.position.set( 0, this.height * 0.28, 0 );
			this.add( this.light );

		}

		this.evaluate( 0.0 );

	}

	/**
	 * Updates the bounding volume dimensions `( width, height, depth )` in world units.
	 *
	 * @param {number} width - Volume X width (`> 0`).
	 * @param {number} height - Volume Y height (`> 0`).
	 * @param {number} [depth=width] - Volume Z depth (`> 0`).
	 * @return {RaymarchedFireVolume} This volume for chaining.
	 */
	setSize( width, height, depth = width ) {

		if ( Number.isFinite( width ) && width > 0 ) this.width = width;
		if ( Number.isFinite( height ) && height > 0 ) this.height = height;
		if ( Number.isFinite( depth ) && depth > 0 ) this.depth = depth;

		this.mesh.scale.set( this.width, this.height, this.depth );
		this.mesh.position.set( 0, this.height * 0.5, 0 );

		if ( this.light ) {

			this.light.position.y = this.height * 0.28;

		}

		return this;

	}

	/**
	 * Updates the world-space directional key light vector used for in-volume self-shadowing.
	 *
	 * @param {(number|Vector3|Array<number>)} x - X component, `Vector3`, or `[x, y, z]` array.
	 * @param {number} [y] - Y component when `x` is numeric.
	 * @param {number} [z] - Z component when `x` is numeric.
	 * @return {RaymarchedFireVolume} This volume for chaining.
	 */
	setLightDirection( x, y, z ) {

		if ( typeof x === 'number' ) {

			_v1.set( x, Number.isFinite( y ) ? y : 1, Number.isFinite( z ) ? z : 0 );

		} else if ( x && x.isVector3 ) {

			_v1.copy( x );

		} else if ( Array.isArray( x ) && x.length >= 3 ) {

			_v1.set( x[ 0 ], x[ 1 ], x[ 2 ] );

		} else {

			return this;

		}

		if ( _v1.lengthSq() > 0 ) {

			_v1.normalize();
			this.uniforms.lightDirection.value.copy( _v1 );

		}

		return this;

	}

	/**
	 * Switches the volumetric fire shader and synchronized light to a preset from
	 * {@link RAYMARCHED_FIRE_PRESETS}.
	 *
	 * @param {string} name - Preset key (case-insensitive).
	 * @return {RaymarchedFireVolume} This volume for chaining.
	 */
	setPreset( name ) {

		const key = _resolvePresetKey( name );
		const preset = RAYMARCHED_FIRE_PRESETS[ key ];

		this.presetName = key;
		this._preset = preset;
		this._baseLightIntensity = preset.lightIntensity;
		this._baseLightColor.setHex( preset.lightPointColor );

		this.material.userData.setPreset( key );

		if ( this.light ) {

			this.light.color.copy( this._baseLightColor );

		}

		this.evaluate( this._lastTime );

		return this;

	}

	/**
	 * Evaluates the volumetric fire & smoke rig deterministically at `timeSeconds`
	 * with zero per-frame heap allocations.
	 *
	 * @param {number} timeSeconds - Absolute timeline time in seconds.
	 * @return {RaymarchedFireVolume} This volume for chaining.
	 */
	evaluate( timeSeconds ) {

		if ( this._disposed ) return this;

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0.0;
		this._lastTime = t;

		this.volumeNode.setTime( t );

		if ( this.light ) {

			const rate = this.uniforms.flickerRate.value;
			const seedPhase = ( this.seed % 997 ) * 0.013;

			// Multi-harmonic deterministic firelight flicker matching shader flame pulses
			const pulse = 1.0
				+ Math.sin( t * rate + seedPhase ) * 0.14
				+ Math.cos( t * rate * 1.73 + 1.15 + seedPhase ) * 0.09
				+ Math.sin( t * rate * 2.89 + 2.41 ) * 0.05;

			this.light.intensity = Math.max( 0.0, this._baseLightIntensity * pulse );

			const swayScale = Math.min( this.width, this.depth ) * 0.035;
			this.light.position.set(
				Math.sin( t * rate * 0.65 + seedPhase ) * swayScale,
				this.height * 0.28 + Math.cos( t * rate * 0.91 + 0.7 ) * ( this.height * 0.025 ),
				Math.cos( t * rate * 0.58 + 1.9 + seedPhase ) * swayScale
			);

		}

		return this;

	}

	/**
	 * Safely disposes internal GPU geometry and node material resources (idempotent).
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		if ( this.mesh ) {

			this.remove( this.mesh );

		}

		if ( this.light ) {

			this.remove( this.light );
			this.light = null;

		}

		if ( this._geometry ) {

			this._geometry.dispose();
			this._geometry = null;

		}

		if ( this.material ) {

			this.material.dispose();
			this.material = null;

		}

		this.mesh = null;
		this.volumeMesh = null;

	}

}

export default RaymarchedFireVolume;
