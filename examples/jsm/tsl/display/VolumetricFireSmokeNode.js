/**
 * Procedural WebGPU TSL Volumetric Fire, Plasma & Billowing Smoke System for Rusty3JS v0.8.0.
 *
 * Implements a zero-`pow()`, NaN-safe WebGPU TSL shader material (`volumetricFireSmokeMaterial`)
 * combining multi-octave sine/cosine curled plume advection, physical blackbody fire-to-smoke
 * color ramping (`core -> mid -> outer -> billowy dark smoke`), and smooth elliptical/teardrop
 * edge falloff so flames never clip sharply against plane edges.
 *
 * Includes `VolumetricFireEmitter`, a complete pure-time deterministic 3D fire rig composed of
 * 3 crossed vertical volumetric plume planes, rising tumbling glowing ember cubes, and a
 * synchronized multi-harmonic flickering `PointLight` (`enableLight = true`).
 *
 * @module VolumetricFireSmokeNode
 */

import {
	AdditiveBlending,
	BoxGeometry,
	Color,
	DoubleSide,
	DynamicDrawUsage,
	Group,
	InstancedMesh,
	MathUtils,
	Matrix4,
	Mesh,
	MeshBasicNodeMaterial,
	NormalBlending,
	PlaneGeometry,
	PointLight,
	Quaternion,
	Vector3
} from 'three/webgpu';
import {
	Fn,
	clamp,
	cos,
	float,
	max,
	mix,
	positionWorld,
	sin,
	smoothstep,
	uniform,
	uv,
	vec2,
	vec3
} from 'three/tsl';

const TWO_PI = Math.PI * 2;

// Module-scoped scratch objects for zero per-frame allocations
const _pos = /*@__PURE__*/ new Vector3();
const _scale = /*@__PURE__*/ new Vector3();
const _axis = /*@__PURE__*/ new Vector3();
const _quat = /*@__PURE__*/ new Quaternion();
const _mat = /*@__PURE__*/ new Matrix4();
const _tmpColor = /*@__PURE__*/ new Color();

/**
 * Recursively freezes a plain object or array.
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
 * Deterministic Mulberry32 PRNG returning floats in `[0, 1)`.
 *
 * @private
 * @param {number} seed - Integer seed.
 * @return {Function} Next-float PRNG closure.
 */
function _mulberry32( seed ) {

	let a = ( seed | 0 ) >>> 0;

	return function next() {

		a = ( a + 0x6d2b79f5 ) >>> 0;
		let t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

/**
 * Smoothstep Hermite interpolation on `[ edge0, edge1 ]`.
 *
 * @private
 * @param {number} edge0 - Lower edge.
 * @param {number} edge1 - Upper edge.
 * @param {number} x - Input value.
 * @return {number} Smoothed value in `[0, 1]`.
 */
function _smoothstepScalar( edge0, edge1, x ) {

	if ( edge1 === edge0 ) return x >= edge1 ? 1 : 0;
	const t = MathUtils.clamp( ( x - edge0 ) / ( edge1 - edge0 ), 0, 1 );
	return t * t * ( 3 - 2 * t );

}

/**
 * Wraps a scalar into a live `UniformNode<float>` or returns an existing TSL `Node`.
 *
 * @private
 * @param {any} value - Numeric scalar or TSL node.
 * @param {number} fallback - Default numeric value.
 * @return {Object} Float uniform or passed node.
 */
function _toFloatUniform( value, fallback ) {

	if ( value && value.isNode ) return value;

	return uniform( value !== undefined && value !== null ? Number( value ) : fallback );

}

/**
 * Normalizes a hex integer, CSS string, `[ r, g, b ]` array, `Vector3`, or `Color` into a `Color`.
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
 * Wraps a color input into a live `UniformNode<color>` or returns an existing TSL `Node`.
 *
 * @private
 * @param {any} value - Color input or TSL node.
 * @param {number} fallbackHex - Fallback sRGB hex integer.
 * @return {Object} Color uniform or passed node.
 */
function _toColorUniform( value, fallbackHex ) {

	if ( value && value.isNode ) return value;

	return uniform( _resolveColor( value, fallbackHex ) );

}

/**
 * Deeply frozen catalog of 5 physically motivated fire, plasma, and smoke presets.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const FIRE_SMOKE_PRESETS = /*@__PURE__*/ _deepFreeze( {

	CAMPFIRE_TORCH: {
		id: 'CAMPFIRE_TORCH',
		name: 'CAMPFIRE_TORCH',
		label: 'Warm Campfire / Torch Flame',
		coreColor: 0xfff5d6,
		midColor: 0xff8c1a,
		outerColor: 0xc82608,
		smokeColor: 0x262220,
		speed: 2.2,
		turbulence: 1.05,
		smokeMix: 0.35,
		intensity: 1.45,
		flickerRate: 8.5,
		lightColor: 0xff8c32,
		lightIntensity: 12.0
	},

	BONFIRE_PLUME: {
		id: 'BONFIRE_PLUME',
		name: 'BONFIRE_PLUME',
		label: 'Blazing Bonfire & Soot Plume',
		coreColor: 0xfffbe6,
		midColor: 0xff6a10,
		outerColor: 0xb01b06,
		smokeColor: 0x1e1c1c,
		speed: 2.8,
		turbulence: 1.35,
		smokeMix: 0.52,
		intensity: 1.85,
		flickerRate: 10.5,
		lightColor: 0xff7824,
		lightIntensity: 20.0
	},

	PLASMA_EXPLOSION: {
		id: 'PLASMA_EXPLOSION',
		name: 'PLASMA_EXPLOSION',
		label: 'High-Energy Plasma Explosion Plume',
		coreColor: 0xf0fcff,
		midColor: 0xff9e22,
		outerColor: 0xe03212,
		smokeColor: 0x2c282a,
		speed: 4.2,
		turbulence: 1.75,
		smokeMix: 0.48,
		intensity: 2.40,
		flickerRate: 16.0,
		lightColor: 0xffb347,
		lightIntensity: 32.0
	},

	MAGIC_ARCANE_FIRE: {
		id: 'MAGIC_ARCANE_FIRE',
		name: 'MAGIC_ARCANE_FIRE',
		label: 'Ethereal Cyan-Violet Arcane Fire',
		coreColor: 0xe6fffc,
		midColor: 0x38d9ff,
		outerColor: 0x7c2ae8,
		smokeColor: 0x1b1530,
		speed: 2.4,
		turbulence: 1.25,
		smokeMix: 0.40,
		intensity: 1.75,
		flickerRate: 9.0,
		lightColor: 0x5ce1ff,
		lightIntensity: 16.0
	},

	SMOLDERING_SMOKE: {
		id: 'SMOLDERING_SMOKE',
		name: 'SMOLDERING_SMOKE',
		label: 'Smoldering Embers & Thick Smoke Plume',
		coreColor: 0xff7b29,
		midColor: 0x8f2408,
		outerColor: 0x3a261f,
		smokeColor: 0x2e2e32,
		speed: 1.15,
		turbulence: 0.85,
		smokeMix: 0.86,
		intensity: 0.85,
		flickerRate: 4.2,
		lightColor: 0xd9531e,
		lightIntensity: 4.5
	}

} );

/**
 * Resolves a preset name case-insensitively against {@link FIRE_SMOKE_PRESETS}.
 *
 * @private
 * @param {string} [presetName='CAMPFIRE_TORCH'] - Requested preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolveFirePresetKey( presetName = 'CAMPFIRE_TORCH' ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( 'VolumetricFireSmokeNode: Preset name must be a non-empty string.' );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! FIRE_SMOKE_PRESETS[ key ] ) {

		const available = Object.keys( FIRE_SMOKE_PRESETS ).join( ', ' );
		throw new Error( `VolumetricFireSmokeNode: Unknown fire/smoke preset "${ presetName }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Multi-octave sine/cosine curled turbulence evaluator returning `vec2( flameTurb, smokeBillow )`
 * in `[0, 1]`. Uses strictly trigonometric curls and polynomial products — zero `pow()` calls.
 *
 * @private
 * @param {Object} p - Scaled 2D plume coordinate (`vec2`).
 * @param {Object} tRise - Upward advection time offset (`float`).
 * @param {Object} turb - Turbulence curl amplitude (`float`).
 * @param {Object} phase - Spatial/instance decorrelation phase (`float`).
 * @return {Object} `vec2( flameTurb, smokeBillow )` normalized to `[0, 1]`.
 */
const _curledPlumeField = /*@__PURE__*/ Fn( ( [ p, tRise, turb, phase ] ) => {

	const safeTurb = max( turb, float( 0.0 ) );

	// Octave 1: low-frequency divergence-free-like trigonometric curl warp
	const c1x = sin( p.y.mul( 1.9 ).add( phase ) ).mul( cos( p.x.mul( 1.45 ).sub( tRise.mul( 0.55 ) ) ) );
	const c1y = cos( p.x.mul( 1.8 ).sub( phase.mul( 0.7 ) ).add( tRise.mul( 0.4 ) ) ).mul( sin( p.y.mul( 1.55 ).add( phase.mul( 0.4 ) ) ) );

	const q = p.add( vec2( c1x, c1y ).mul( safeTurb.mul( 0.42 ) ) ).toConst();

	// Octave 2: medium billowing tongues
	const n2 = sin( q.x.mul( 3.1 ).add( cos( q.y.mul( 2.7 ).sub( tRise.mul( 1.35 ) ).add( phase.mul( 1.3 ) ) ).mul( 1.35 ) ) )
		.mul( cos( q.y.mul( 2.9 ).add( sin( q.x.mul( 2.35 ).add( tRise.mul( 0.85 ) ) ).mul( 1.05 ) ) ) );

	// Octave 3: curled fine flame filaments
	const n3 = sin( q.x.mul( 6.3 ).sub( q.y.mul( 5.1 ) ).sub( tRise.mul( 2.05 ) ).add( n2.mul( 1.5 ) ) )
		.mul( cos( q.y.mul( 5.9 ).add( q.x.mul( 4.6 ) ).sub( tRise.mul( 1.65 ) ).add( phase ) ) );

	// Octave 4: crisp high-frequency turbulent edges & smoke eddies
	const n4 = sin( q.x.mul( 11.4 ).add( q.y.mul( 9.6 ) ).sub( tRise.mul( 3.1 ) ).add( n3.mul( 1.1 ) ) )
		.mul( cos( q.x.mul( 10.1 ).sub( q.y.mul( 11.8 ) ).add( tRise.mul( 2.35 ) ) ) );

	const combined = c1x.mul( 0.34 ).add( n2.mul( 0.34 ) ).add( n3.mul( 0.20 ) ).add( n4.mul( 0.12 ) );
	const flameTurb = clamp( combined.mul( 0.5 ).add( 0.5 ), float( 0.0 ), float( 1.0 ) );

	// Billowy smoke eddy field favors rounded low/mid-frequency curls
	const billowRaw = c1y.mul( 0.45 ).add( n2.mul( 0.35 ) ).add( n3.mul( 0.20 ) );
	const smokeBillow = clamp( billowRaw.mul( 0.5 ).add( 0.5 ), float( 0.0 ), float( 1.0 ) );

	return vec2( flameTurb, smokeBillow );

}, { p: 'vec2', tRise: 'float', turb: 'float', phase: 'float', return: 'vec2' } );

/**
 * Creates a pure-time deterministic WebGPU TSL volumetric fire & smoke `MeshBasicNodeMaterial`
 * (`transparent: true`, `side: DoubleSide`, `depthWrite: false`).
 *
 * Features animated 4-octave sine/cosine curled plume advection, physical blackbody fire-to-smoke
 * color ramping (`core -> mid -> outer -> billowy dark smoke`), smooth teardrop & elliptical edge
 * falloff preventing plane-border clipping, and strictly zero `pow()` calls.
 *
 * Exposes all live uniforms on `material.userData.fireUniforms` and a convenience
 * `material.userData.setTime( t )` setter.
 *
 * @param {(Object|string)} [options={}] - Configuration options or preset name from {@link FIRE_SMOKE_PRESETS}.
 * @param {Object} [presetOverrides] - Optional overrides when the first argument is a preset name string.
 * @return {MeshBasicNodeMaterial} Configured WebGPU fire & smoke node material.
 */
export function volumetricFireSmokeMaterial( options = {}, presetOverrides = undefined ) {

	let opts;

	if ( typeof options === 'string' ) {

		opts = Object.assign( {}, presetOverrides || {}, { preset: options } );

	} else {

		opts = options || {};

	}

	const presetKey = _resolveFirePresetKey( opts.preset !== undefined ? opts.preset : 'CAMPFIRE_TORCH' );
	const preset = FIRE_SMOKE_PRESETS[ presetKey ];

	const time = _toFloatUniform( opts.time, 0.0 );
	const coreColor = _toColorUniform( opts.coreColor, preset.coreColor );
	const midColor = _toColorUniform( opts.midColor, preset.midColor );
	const outerColor = _toColorUniform( opts.outerColor, preset.outerColor );
	const smokeColor = _toColorUniform( opts.smokeColor, preset.smokeColor );
	const speed = _toFloatUniform( opts.speed, preset.speed );
	const turbulence = _toFloatUniform( opts.turbulence, preset.turbulence );
	const smokeMix = _toFloatUniform( opts.smokeMix, preset.smokeMix );
	const intensity = _toFloatUniform( opts.intensity, preset.intensity );
	const flickerRate = _toFloatUniform( opts.flickerRate, preset.flickerRate );
	const seed = _toFloatUniform( opts.seed, 0.0 );

	const material = new MeshBasicNodeMaterial( {
		transparent: opts.transparent !== undefined ? Boolean( opts.transparent ) : true,
		side: opts.side !== undefined ? opts.side : DoubleSide,
		depthWrite: opts.depthWrite !== undefined ? Boolean( opts.depthWrite ) : false,
		blending: opts.blending !== undefined ? opts.blending : NormalBlending
	} );
	material.name = `Rusty3JS_VOLUMETRIC_FIRE_${ presetKey }`;

	const texUV = uv();
	const u = texUV.x;
	const v = texUV.y;
	const dx = u.sub( 0.5 ).mul( 2.0 );

	// Subtle world-space phase shift decorrelates crossed plume planes without texture lookups
	const worldPhase = positionWorld.x.mul( 0.71 ).add( positionWorld.z.mul( 1.13 ) ).add( seed ).toConst();
	const tRise = time.mul( speed ).toConst();
	const safeTurb = max( turbulence, float( 0.0 ) ).toConst();
	const clampedSmokeMix = clamp( smokeMix, float( 0.0 ), float( 1.0 ) ).toConst();

	// Guaranteed smooth zero-alpha border fade so flames & smoke never clip on plane edges
	const edgeFadeX = smoothstep( float( 0.0 ), float( 0.16 ), u )
		.mul( smoothstep( float( 0.0 ), float( 0.16 ), float( 1.0 ).sub( u ) ) );
	const edgeFadeY = smoothstep( float( 0.0 ), float( 0.09 ), v )
		.mul( smoothstep( float( 0.0 ), float( 0.18 ), float( 1.0 ).sub( v ) ) );
	const borderSafeMask = edgeFadeX.mul( edgeFadeY ).toConst();

	// Multi-octave curled plume advection coordinates
	const plumeCoord = vec2( dx.mul( 2.15 ), v.mul( 3.0 ).sub( tRise ) );
	const field = _curledPlumeField( plumeCoord, tRise, safeTurb, worldPhase ).toConst();
	const turbField = field.x;
	const smokeBillow = field.y;

	// Height-modulated organic horizontal flame sway
	const sway = sin( v.mul( 4.1 ).sub( tRise.mul( 1.65 ) ).add( worldPhase ) )
		.mul( 0.13 )
		.mul( v )
		.mul( clamp( safeTurb, float( 0.0 ), float( 2.0 ) ) );

	// Smooth teardrop flame envelope (rounded bright base tapering gracefully toward tip)
	const flameRadius = mix( float( 0.64 ), float( 0.15 ), smoothstep( float( 0.10 ), float( 0.90 ), v ) );
	const rx = dx.sub( sway ).div( max( flameRadius, float( 0.08 ) ) );
	const ry = v.sub( 0.28 ).div( 0.46 );
	const teardropDistSq = rx.mul( rx ).add( ry.mul( ry ).mul( 0.52 ) );
	const teardropMask = float( 1.0 ).sub( smoothstep( float( 0.12 ), float( 1.02 ), teardropDistSq ) );
	const flameVerticalTaper = smoothstep( float( 0.02 ), float( 0.16 ), v )
		.mul( float( 1.0 ).sub( smoothstep( float( 0.40 ), float( 0.90 ), v ) ) );

	// Multi-harmonic temporal flicker (zero pow())
	const flicker = float( 1.0 )
		.add( sin( time.mul( flickerRate ) ).mul( 0.075 ) )
		.add( cos( time.mul( flickerRate.mul( 1.73 ) ).add( 1.15 ) ).mul( 0.045 ) )
		.toConst();

	// Fire heat density field
	const rawFlame = teardropMask.mul( flameVerticalTaper )
		.mul( mix( float( 0.58 ), float( 1.38 ), turbField ) )
		.sub( v.mul( 0.16 ).mul( float( 1.0 ).sub( turbField ) ) );
	const flamePresence = clamp( float( 1.15 ).sub( clampedSmokeMix.mul( 0.72 ) ), float( 0.22 ), float( 1.0 ) );
	const heat = clamp(
		clamp( rawFlame, float( 0.0 ), float( 1.0 ) )
			.mul( flamePresence )
			.mul( float( 1.32 ).sub( v.mul( 0.52 ) ) )
			.mul( flicker ),
		float( 0.0 ),
		float( 1.0 )
	).mul( borderSafeMask ).toConst();

	// Physical blackbody color ramp: outer -> mid -> incandescent white-hot core
	const hotCoreMask = smoothstep( float( 0.56 ), float( 0.90 ), heat ).toConst();
	const midFlameMask = smoothstep( float( 0.22 ), float( 0.64 ), heat );
	const fireAlpha = smoothstep( float( 0.04 ), float( 0.44 ), heat ).toConst();

	const flameColor0 = mix( outerColor, midColor, midFlameMask );
	const flameColor = mix( flameColor0, coreColor, hotCoreMask );
	const coreSquared = hotCoreMask.mul( hotCoreMask );
	const emissiveGain = mix( float( 0.90 ), float( 1.65 ), coreSquared )
		.mul( max( intensity, float( 0.0 ) ) )
		.mul( flicker );
	const fireRadiance = flameColor.mul( emissiveGain );

	// Rising billowing dark smoke plume expanding softly in the upper half
	const smokeRadius = mix( float( 0.36 ), float( 0.84 ), smoothstep( float( 0.18 ), float( 0.88 ), v ) );
	const srx = dx.sub( sway.mul( 1.25 ) ).div( max( smokeRadius, float( 0.10 ) ) );
	const sry = v.sub( 0.62 ).div( 0.42 );
	const smokeDistSq = srx.mul( srx ).add( sry.mul( sry ) );
	const smokeEnvelope = float( 1.0 ).sub( smoothstep( float( 0.10 ), float( 1.0 ), smokeDistSq ) )
		.mul( smoothstep( float( 0.16 ), float( 0.46 ), v ) );

	const smokeNoise = clamp( turbField.mul( 0.55 ).add( smokeBillow.mul( 0.45 ) ), float( 0.0 ), float( 1.0 ) );
	const smokeAlpha = clamp(
		smokeEnvelope.mul( mix( float( 0.38 ), float( 1.18 ), smokeNoise ) ).mul( clampedSmokeMix ),
		float( 0.0 ),
		float( 0.92 )
	).mul( borderSafeMask ).toConst();

	// Subtle warm under-scatter lighting from the fire core illuminating the lower smoke belly
	const underScatter = float( 1.0 ).sub( smoothstep( float( 0.20 ), float( 0.72 ), v ) )
		.mul( outerColor )
		.mul( 0.34 )
		.mul( flamePresence );
	const shadedSmoke = smokeColor.mul( mix( float( 0.72 ), float( 1.24 ), smokeNoise ) ).add( underScatter );

	// Composite glowing fire radiance over billowy dark smoke
	const combinedAlpha = clamp(
		fireAlpha.add( smokeAlpha.mul( float( 1.0 ).sub( fireAlpha.mul( 0.75 ) ) ) ),
		float( 0.0 ),
		float( 0.96 )
	).mul( borderSafeMask ).toConst();

	const fireWeight = clamp( fireAlpha.div( max( combinedAlpha, float( 0.001 ) ) ), float( 0.0 ), float( 1.0 ) );
	const finalColor = max( mix( shadedSmoke, fireRadiance, fireWeight ), vec3( 0.0 ) );

	material.colorNode = finalColor;
	material.opacityNode = combinedAlpha;

	material.userData.firePreset = presetKey;
	material.userData.fireUniforms = {
		time,
		coreColor,
		midColor,
		outerColor,
		smokeColor,
		speed,
		turbulence,
		smokeMix,
		intensity,
		flickerRate,
		seed
	};
	material.userData.setTime = ( t ) => {

		const safeT = Number.isFinite( t ) ? t : 0.0;
		if ( time.isUniformNode ) time.value = safeT;

	};

	return material;

}

/**
 * Complete pure-time deterministic 3D Volumetric Fire, Rising Embers & Synchronized Firelight Rig.
 *
 * Builds 3 crossed vertical volumetric plume planes spaced at `60°` intervals around the Y axis,
 * an instanced rising glowing ember cloud with deterministic spiral drift & tumbling, and an
 * optional synchronized multi-harmonic flickering `PointLight` (`enableLight = true`).
 *
 * @augments Group
 */
export class VolumetricFireEmitter extends Group {

	/**
	 * Constructs a new volumetric fire emitter rig.
	 *
	 * @param {Object} [options={}] - Emitter configuration.
	 * @param {string} [options.preset='CAMPFIRE_TORCH'] - Initial preset from {@link FIRE_SMOKE_PRESETS}.
	 * @param {number} [options.width=1.6] - Plume plane width in world units.
	 * @param {number} [options.height=2.6] - Plume plane height in world units.
	 * @param {number} [options.emberCount=24] - Number of rising glowing ember cubes (`>= 0`).
	 * @param {number} [options.emberSize=0.045] - Base ember cube edge length.
	 * @param {boolean} [options.enableLight=true] - Whether to attach a synchronized flickering `PointLight`.
	 * @param {number} [options.lightDistance=12.0] - PointLight influence distance.
	 * @param {number} [options.lightDecay=2.0] - Physical inverse-square light decay.
	 * @param {number} [options.seed=1337] - Deterministic PRNG seed for ember motion and shader phase.
	 */
	constructor( options = {} ) {

		super();

		const opts = options || {};

		/**
		 * Type guard flag for `VolumetricFireEmitter`.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isVolumetricFireEmitter = true;
		this.type = 'VolumetricFireEmitter';
		this.name = opts.name || 'VolumetricFireEmitter';

		const presetKey = _resolveFirePresetKey( opts.preset !== undefined ? opts.preset : 'CAMPFIRE_TORCH' );
		const preset = FIRE_SMOKE_PRESETS[ presetKey ];

		this.presetName = presetKey;
		this._preset = preset;
		this.width = Number.isFinite( opts.width ) && opts.width > 0 ? opts.width : 1.6;
		this.height = Number.isFinite( opts.height ) && opts.height > 0 ? opts.height : 2.6;
		this.emberCount = Number.isFinite( opts.emberCount ) ? Math.max( 0, Math.floor( opts.emberCount ) ) : 24;
		this.emberSize = Number.isFinite( opts.emberSize ) && opts.emberSize > 0 ? opts.emberSize : 0.045;
		this.enableLight = opts.enableLight !== undefined ? Boolean( opts.enableLight ) : true;
		this.seed = Number.isFinite( opts.seed ) ? ( opts.seed | 0 ) : 1337;

		this._baseLightIntensity = opts.lightIntensity !== undefined && Number.isFinite( opts.lightIntensity )
			? opts.lightIntensity
			: preset.lightIntensity;
		this._baseLightColor = _resolveColor( opts.lightColor, preset.lightColor );
		this._lastTime = 0.0;
		this._disposed = false;

		// 1. Volumetric TSL fire & smoke material + 3 crossed vertical plume planes (0°, 60°, 120°)
		this.fireMaterial = volumetricFireSmokeMaterial( {
			preset: presetKey,
			coreColor: opts.coreColor,
			midColor: opts.midColor,
			outerColor: opts.outerColor,
			smokeColor: opts.smokeColor,
			speed: opts.speed,
			turbulence: opts.turbulence,
			smokeMix: opts.smokeMix,
			intensity: opts.intensity,
			flickerRate: opts.flickerRate,
			seed: ( this.seed % 1000 ) * 0.031
		} );

		this._plumeGeometry = new PlaneGeometry( this.width, this.height, 1, 1 );
		this.plumeMeshes = [];

		for ( let i = 0; i < 3; i ++ ) {

			const plane = new Mesh( this._plumeGeometry, this.fireMaterial );
			plane.name = `VolumetricFirePlume_${ i }`;
			plane.position.y = this.height * 0.5;
			plane.rotation.y = ( i * Math.PI ) / 3;
			plane.frustumCulled = false;
			this.add( plane );
			this.plumeMeshes.push( plane );

		}

		// 2. Deterministic rising glowing ember cubes
		this._emberGeometry = null;
		this.emberMaterial = null;
		this.emberMesh = null;
		this._emberData = null;

		if ( this.emberCount > 0 ) {

			this._emberGeometry = new BoxGeometry( this.emberSize, this.emberSize, this.emberSize );
			this.emberMaterial = new MeshBasicNodeMaterial( {
				color: _resolveColor( opts.midColor, preset.midColor ),
				transparent: true,
				opacity: 0.95,
				depthWrite: false,
				blending: AdditiveBlending,
				toneMapped: false
			} );
			this.emberMaterial.name = `Rusty3JS_FIRE_EMBERS_${ presetKey }`;

			this.emberMesh = new InstancedMesh( this._emberGeometry, this.emberMaterial, this.emberCount );
			this.emberMesh.name = 'VolumetricFireEmbers';
			this.emberMesh.instanceMatrix.setUsage( DynamicDrawUsage );
			this.emberMesh.frustumCulled = false;
			this.add( this.emberMesh );

			this._initEmberSeeds();

		}

		// 3. Synchronized flickering PointLight
		this.light = null;

		if ( this.enableLight ) {

			const lightDistance = Number.isFinite( opts.lightDistance ) && opts.lightDistance >= 0 ? opts.lightDistance : 12.0;
			const lightDecay = Number.isFinite( opts.lightDecay ) && opts.lightDecay >= 0 ? opts.lightDecay : 2.0;
			this.light = new PointLight( this._baseLightColor.clone(), this._baseLightIntensity, lightDistance, lightDecay );
			this.light.name = 'VolumetricFireLight';
			this.light.position.set( 0, this.height * 0.38, 0 );
			this.add( this.light );

		}

		this.evaluate( 0.0 );

	}

	/**
	 * Precomputes deterministic per-ember flight parameters from `this.seed`.
	 *
	 * @private
	 */
	_initEmberSeeds() {

		const rng = _mulberry32( this.seed ^ 0x51f15e );
		const count = this.emberCount;
		// Stride 8: [ phase, baseAngle, baseRadius, riseSpeed, spiralSpeed, wobbleAmp, scaleBase, spinRate ]
		const data = new Float32Array( count * 8 );

		for ( let i = 0; i < count; i ++ ) {

			const o = i * 8;
			data[ o ] = rng(); // phase
			data[ o + 1 ] = rng() * TWO_PI; // baseAngle
			data[ o + 2 ] = 0.08 + rng() * 0.30; // baseRadius fraction of width
			data[ o + 3 ] = 0.28 + rng() * 0.42; // rise cycle speed
			data[ o + 4 ] = ( rng() - 0.5 ) * 4.4; // spiral angular velocity
			data[ o + 5 ] = 0.05 + rng() * 0.14; // lateral wobble amplitude
			data[ o + 6 ] = 0.45 + rng() * 0.95; // scale multiplier
			data[ o + 7 ] = ( rng() - 0.5 ) * 8.0; // tumble spin rate

		}

		this._emberData = data;
		this._updateEmberPalette();

	}

	/**
	 * Refreshes per-instance ember colors between `coreColor` and `outerColor`.
	 *
	 * @private
	 */
	_updateEmberPalette() {

		if ( ! this.emberMesh ) return;

		const uniforms = this.fireMaterial.userData.fireUniforms;
		const core = uniforms.coreColor.value;
		const mid = uniforms.midColor.value;
		const outer = uniforms.outerColor.value;

		for ( let i = 0; i < this.emberCount; i ++ ) {

			const frac = ( i + 0.5 ) / Math.max( 1, this.emberCount );

			if ( frac < 0.45 ) {

				_tmpColor.copy( core ).lerp( mid, frac / 0.45 );

			} else {

				_tmpColor.copy( mid ).lerp( outer, ( frac - 0.45 ) / 0.55 );

			}

			this.emberMesh.setColorAt( i, _tmpColor );

		}

		if ( this.emberMesh.instanceColor ) {

			this.emberMesh.instanceColor.needsUpdate = true;

		}

		this.emberMaterial.color.copy( mid );

	}

	/**
	 * Switches the emitter, shader uniforms, embers, and firelight to a preset from {@link FIRE_SMOKE_PRESETS}.
	 *
	 * @param {string} name - Preset key (case-insensitive).
	 * @return {VolumetricFireEmitter} This emitter for chaining.
	 */
	setPreset( name ) {

		const presetKey = _resolveFirePresetKey( name );
		const preset = FIRE_SMOKE_PRESETS[ presetKey ];

		this.presetName = presetKey;
		this._preset = preset;
		this._baseLightIntensity = preset.lightIntensity;
		this._baseLightColor.setHex( preset.lightColor );

		const u = this.fireMaterial.userData.fireUniforms;
		u.coreColor.value.setHex( preset.coreColor );
		u.midColor.value.setHex( preset.midColor );
		u.outerColor.value.setHex( preset.outerColor );
		u.smokeColor.value.setHex( preset.smokeColor );
		u.speed.value = preset.speed;
		u.turbulence.value = preset.turbulence;
		u.smokeMix.value = preset.smokeMix;
		u.intensity.value = preset.intensity;
		u.flickerRate.value = preset.flickerRate;
		this.fireMaterial.userData.firePreset = presetKey;

		if ( this.light ) {

			this.light.color.copy( this._baseLightColor );

		}

		this._updateEmberPalette();
		this.evaluate( this._lastTime );

		return this;

	}

	/**
	 * Evaluates the fire plume shader, rising glowing embers, and synchronized flickering `PointLight`
	 * at exact timeline timestamp `timeSeconds` with zero accumulated frame drift.
	 *
	 * @param {number} timeSeconds - Deterministic timeline timestamp in seconds.
	 * @return {VolumetricFireEmitter} This emitter for chaining.
	 */
	evaluate( timeSeconds ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0.0;
		this._lastTime = t;

		const u = this.fireMaterial.userData.fireUniforms;
		u.time.value = t;

		const speed = u.speed.value;
		const turbulence = u.turbulence.value;
		const flickerRate = u.flickerRate.value;

		// 1. Update rising glowing ember cubes deterministically from pure time `t`
		if ( this.emberMesh && this._emberData ) {

			const data = this._emberData;
			const w = this.width;
			const h = this.height;
			const speedFactor = Math.max( 0.25, speed * 0.5 );

			for ( let i = 0; i < this.emberCount; i ++ ) {

				const o = i * 8;
				const phase = data[ o ];
				const baseAngle = data[ o + 1 ];
				const baseRad = data[ o + 2 ];
				const riseSpeed = data[ o + 3 ];
				const spiralSpeed = data[ o + 4 ];
				const wobbleAmp = data[ o + 5 ];
				const scaleBase = data[ o + 6 ];
				const spinRate = data[ o + 7 ];

				const rawLife = t * riseSpeed * speedFactor + phase;
				const age = ( ( rawLife % 1.0 ) + 1.0 ) % 1.0;

				// Smooth birth and fade-out scale envelope
				const birth = _smoothstepScalar( 0.0, 0.14, age );
				const fadeOut = 1.0 - _smoothstepScalar( 0.62, 1.0, age );
				const flickerPulse = 0.8 + 0.2 * Math.sin( t * flickerRate * 1.4 + i * 2.17 );
				const s = Math.max( 0.0001, scaleBase * birth * fadeOut * flickerPulse );

				const radius = w * ( baseRad * ( 0.65 + age * 0.95 ) + wobbleAmp * Math.sin( age * TWO_PI * 1.5 + i ) * turbulence * 0.35 );
				const angle = baseAngle + age * spiralSpeed + t * 0.45 * turbulence;

				const px = Math.cos( angle ) * radius;
				const py = h * ( 0.06 + age * 1.18 );
				const pz = Math.sin( angle ) * radius;

				_pos.set( px, py, pz );
				_axis.set( Math.sin( i * 1.7 + 0.3 ), 0.85, Math.cos( i * 2.3 + 0.5 ) ).normalize();
				_quat.setFromAxisAngle( _axis, t * spinRate + phase * TWO_PI );
				_scale.set( s, s * ( 1.0 + 0.5 * birth * fadeOut ), s );
				_mat.compose( _pos, _quat, _scale );
				this.emberMesh.setMatrixAt( i, _mat );

			}

			this.emberMesh.instanceMatrix.needsUpdate = true;

		}

		// 2. Synchronize multi-harmonic flickering PointLight with the fire shader
		if ( this.light ) {

			const h1 = Math.sin( t * flickerRate );
			const h2 = Math.cos( t * flickerRate * 1.73 + 1.15 );
			const h3 = Math.sin( t * flickerRate * 2.91 + 0.42 );
			const mod = 1.0 + h1 * 0.14 + h2 * 0.08 + h3 * 0.04;
			this.light.intensity = Math.max( 0.0, this._baseLightIntensity * mod );

			const jitter = Math.min( 0.15, this.width * 0.04 * Math.max( 0.25, turbulence ) );
			this.light.position.set(
				Math.sin( t * flickerRate * 0.71 + this.seed ) * jitter,
				this.height * 0.38 + Math.cos( t * flickerRate * 0.89 ) * jitter * 0.65,
				Math.cos( t * flickerRate * 0.63 + this.seed * 0.5 ) * jitter
			);

		}

		return this;

	}

	/**
	 * Disposes all owned geometries, materials, instanced buffers, and removes child objects.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		if ( this._plumeGeometry ) {

			this._plumeGeometry.dispose();
			this._plumeGeometry = null;

		}

		if ( this.fireMaterial ) {

			this.fireMaterial.dispose();
			this.fireMaterial = null;

		}

		if ( this._emberGeometry ) {

			this._emberGeometry.dispose();
			this._emberGeometry = null;

		}

		if ( this.emberMaterial ) {

			this.emberMaterial.dispose();
			this.emberMaterial = null;

		}

		if ( this.emberMesh && typeof this.emberMesh.dispose === 'function' ) {

			this.emberMesh.dispose();

		}

		this.emberMesh = null;
		this.plumeMeshes = [];
		this.light = null;
		this.clear();

	}

}
