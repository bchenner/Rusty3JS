import { Node, Vector2, Vector3 } from 'three/webgpu';
import {
	Break,
	Fn,
	If,
	Loop,
	PI,
	cameraPosition,
	clamp,
	dot,
	exp,
	float,
	floor,
	fract,
	interleavedGradientNoise,
	length,
	max,
	mix,
	nodeObject,
	normalize,
	positionWorld,
	positionWorldDirection,
	pow,
	screenCoordinate,
	select,
	smoothstep,
	sqrt,
	uniform,
	vec3,
	vec4
} from 'three/tsl';

const RAD2DEG = 180 / Math.PI;
const EARTH_RADIUS_KM = 6371.0;

const _v1 = /*@__PURE__*/ new Vector3();

const _cloudLightScratch = {
	sunColor: [ 1, 0.96, 0.90 ],
	ambientColor: [ 0.44, 0.60, 0.86 ]
};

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
 * Clamps `x` to `[ minVal, maxVal ]`.
 *
 * @private
 * @param {number} x - Scalar value.
 * @param {number} minVal - Lower bound.
 * @param {number} maxVal - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( x, minVal, maxVal ) {

	return Math.min( maxVal, Math.max( minVal, x ) );

}

/**
 * Clamps and rounds a compile-time integer option into `[ minVal, maxVal ]`.
 *
 * @private
 * @param {any} value - Candidate step count.
 * @param {number} minVal - Minimum allowed integer.
 * @param {number} maxVal - Maximum allowed integer.
 * @param {number} fallback - Default integer value.
 * @return {number} Clamped integer.
 */
function _clampInt( value, minVal, maxVal, fallback ) {

	if ( typeof value !== 'number' || ! Number.isFinite( value ) ) return fallback;

	return Math.min( maxVal, Math.max( minVal, Math.round( value ) ) );

}

/**
 * Hermite smoothstep interpolation on `[ edge0, edge1 ]`.
 *
 * @private
 * @param {number} edge0 - Lower threshold.
 * @param {number} edge1 - Upper threshold.
 * @param {number} x - Input value.
 * @return {number} Smooth factor in `[ 0, 1 ]`.
 */
function _smoothstep( edge0, edge1, x ) {

	const t = _clamp( ( x - edge0 ) / ( edge1 - edge0 ), 0, 1 );
	return t * t * ( 3 - 2 * t );

}

/**
 * Linearly interpolates between two scalar values.
 *
 * @private
 * @param {number} a - Start value.
 * @param {number} b - End value.
 * @param {number} t - Interpolation factor in `[ 0, 1 ]`.
 * @return {number} Interpolated scalar.
 */
function _lerp( a, b, t ) {

	return a + ( b - a ) * t;

}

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
 * Wraps a 2-component value or `Node` in a live `UniformNode<vec2>`.
 *
 * @private
 * @param {any} value - Initial vector/array or existing node.
 * @param {number} x - Default X.
 * @param {number} y - Default Y.
 * @return {Node<vec2>} Uniform or passed node.
 */
function _toUniformVec2( value, x, y ) {

	if ( value && value.isNode ) return value;

	return uniform( _toVector2( value, x, y ) );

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
 * Sets a scalar on a `UniformNode` or plain numeric property safely.
 *
 * @private
 * @param {Object} target - Host object.
 * @param {string} key - Property name.
 * @param {number} value - Scalar value.
 */
function _assignUniformFloat( target, key, value ) {

	const prop = target[ key ];
	if ( prop === undefined || prop === null ) return;

	if ( typeof prop === 'object' && 'value' in prop ) {

		prop.value = value;

	} else {

		target[ key ] = value;

	}

}

/**
 * Sets a 2-component vector on a `UniformNode` or direct `Vector2` property safely.
 *
 * @private
 * @param {Object} target - Host object.
 * @param {string} key - Property name.
 * @param {number} x - X value.
 * @param {number} y - Y value.
 */
function _assignUniformVec2( target, key, x, y ) {

	const prop = target[ key ];
	if ( prop === undefined || prop === null ) return;

	const dest = typeof prop === 'object' && 'value' in prop ? prop.value : prop;
	if ( dest === undefined || dest === null ) return;

	if ( dest.isVector2 ) {

		dest.set( x, y );

	}

}

/**
 * Sets a 3-component vector or color on a `UniformNode` or direct `Vector3`/`Color` property safely.
 *
 * @private
 * @param {Object} target - Host object.
 * @param {string} key - Property name.
 * @param {number} x - X / R value.
 * @param {number} y - Y / G value.
 * @param {number} z - Z / B value.
 * @param {boolean} [shouldNormalize=false] - Whether to normalize if destination is a `Vector3`.
 */
function _assignUniformVec3( target, key, x, y, z, shouldNormalize = false ) {

	const prop = target[ key ];
	if ( prop === undefined || prop === null ) return;

	const dest = typeof prop === 'object' && 'value' in prop ? prop.value : prop;
	if ( dest === undefined || dest === null ) return;

	if ( dest.isVector3 ) {

		dest.set( x, y, z );
		if ( shouldNormalize && dest.lengthSq() > 0 ) dest.normalize();

	} else if ( dest.isColor ) {

		dest.setRGB( x, y, z );

	}

}

/**
 * Computes physically motivated cloud illumination (`sunColor` and `ambientColor`) for a
 * given normalized solar elevation sine (`sunDir.y`). Writes into `_cloudLightScratch`.
 *
 * Produces warm amber sunset/dawn rims near the horizon, crisp luminous white cloud tops
 * at noon, rosy-violet twilight bounce, and cool silver-blue moonlit clouds at night.
 *
 * @private
 * @param {number} sunY - Normalized sun direction Y component in `[-1, 1]`.
 * @return {Object} Scratch result `{ sunColor, ambientColor }`.
 */
function _computeCloudLighting( sunY ) {

	const elevDeg = Math.asin( _clamp( sunY, - 1, 1 ) ) * RAD2DEG;

	const dayWeight = _smoothstep( - 8.0, 10.0, elevDeg );
	const highSunWeight = _smoothstep( 6.0, 48.0, elevDeg );
	const twilightWeight = _smoothstep( - 14.0, - 2.0, elevDeg ) * ( 1.0 - _smoothstep( 2.0, 20.0, elevDeg ) );

	// Direct illumination: silver-blue moonlight -> fiery amber golden hour -> crisp white noon
	const moonR = 0.28;
	const moonG = 0.42;
	const moonB = 0.74;

	const warmR = 1.00;
	const warmG = 0.52;
	const warmB = 0.20;

	const noonR = 0.98;
	const noonG = 0.99;
	const noonB = 1.00;

	const sunDayR = _lerp( warmR, noonR, highSunWeight );
	const sunDayG = _lerp( warmG, noonG, highSunWeight );
	const sunDayB = _lerp( warmB, noonB, highSunWeight );

	let sunR = _lerp( moonR, sunDayR, dayWeight );
	let sunG = _lerp( moonG, sunDayG, dayWeight );
	let sunB = _lerp( moonB, sunDayB, dayWeight );

	// Subtle rosy-amber under-cloud rim glow during twilight
	sunR = _lerp( sunR, 0.92, twilightWeight * 0.45 );
	sunG = _lerp( sunG, 0.44, twilightWeight * 0.45 );
	sunB = _lerp( sunB, 0.36, twilightWeight * 0.45 );

	_cloudLightScratch.sunColor[ 0 ] = sunR;
	_cloudLightScratch.sunColor[ 1 ] = sunG;
	_cloudLightScratch.sunColor[ 2 ] = sunB;

	// Ambient sky-dome cloud fill: deep nocturnal indigo -> dusk violet-peach -> clear blue noon
	const ambNightR = 0.05;
	const ambNightG = 0.08;
	const ambNightB = 0.17;

	const ambTwilR = 0.42;
	const ambTwilG = 0.28;
	const ambTwilB = 0.46;

	const ambDayR = _lerp( 0.50, 0.42, highSunWeight );
	const ambDayG = _lerp( 0.40, 0.60, highSunWeight );
	const ambDayB = _lerp( 0.44, 0.88, highSunWeight );

	let ambR = _lerp( ambNightR, ambDayR, dayWeight );
	let ambG = _lerp( ambNightG, ambDayG, dayWeight );
	let ambB = _lerp( ambNightB, ambDayB, dayWeight );

	ambR = _lerp( ambR, ambTwilR, twilightWeight * 0.65 );
	ambG = _lerp( ambG, ambTwilG, twilightWeight * 0.65 );
	ambB = _lerp( ambB, ambTwilB, twilightWeight * 0.65 );

	_cloudLightScratch.ambientColor[ 0 ] = ambR;
	_cloudLightScratch.ambientColor[ 1 ] = ambG;
	_cloudLightScratch.ambientColor[ 2 ] = ambB;

	return _cloudLightScratch;

}

/**
 * Hash-without-sine deterministic 3D-to-1D hash returning a scalar in `[0, 1)`.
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
 * Smooth trilinearly interpolated 3D value noise in `[0, 1]` with zero texture lookups.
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
 * 4-octave 3D fractional Brownian motion (fBm) normalized to `[0, 1]`.
 *
 * @private
 */
const _cloudFbm4 = /*@__PURE__*/ Fn( ( [ pos ] ) => {

	const p = vec3( pos ).toVar();
	const sum = float( 0.0 ).toVar();
	const amp = float( 0.5 ).toVar();

	Loop( 4, () => {

		sum.addAssign( _valueNoise3( p ).mul( amp ) );
		p.mulAssign( 2.04 );
		p.addAssign( vec3( 19.3, 37.1, 11.7 ) );
		amp.mulAssign( 0.5 );

	} );

	return sum.div( 0.9375 );

}, { pos: 'vec3', return: 'float' } );

/**
 * Fast 2-octave 3D fBm normalized to `[0, 1]` used for inner solar shadow-march steps.
 *
 * @private
 */
const _cloudFbm2 = /*@__PURE__*/ Fn( ( [ pos ] ) => {

	const n0 = _valueNoise3( pos );
	const n1 = _valueNoise3( pos.mul( 2.04 ).add( vec3( 19.3, 37.1, 11.7 ) ) );
	return n0.mul( 0.5 ).add( n1.mul( 0.25 ) ).div( 0.75 );

}, { pos: 'vec3', return: 'float' } );

/**
 * Numerically stable rationalized ray intersection distance (in km) from Earth's surface
 * (`R = 6371 km`) to a concentric atmospheric shell at `altitudeKm`. Avoids float32
 * catastrophic cancellation at both zenith and grazing horizon angles.
 *
 * @private
 */
const _intersectEarthShell = /*@__PURE__*/ Fn( ( [ dirY, altitudeKm ] ) => {

	const h = max( altitudeKm, float( 0.01 ) );
	const u = h.div( EARTH_RADIUS_KM );
	const dy = max( dirY, float( 0.0 ) );
	const disc = max( dy.mul( dy ).add( u.mul( float( 2.0 ).add( u ) ) ), float( 1e-6 ) );
	const denom = max( sqrt( disc ).add( dy ), float( 1e-5 ) );
	return h.mul( float( 2.0 ).add( u ) ).div( denom );

}, { dirY: 'float', altitudeKm: 'float', return: 'float' } );

/**
 * Computes exact altitude (in km) above Earth's curved surface (`R = 6371 km`) for a
 * local 3D point `posKm` relative to the surface observer `(0, R, 0)`.
 *
 * @private
 */
const _posAltitudeKm = /*@__PURE__*/ Fn( ( [ posKm ] ) => {

	const num = dot( posKm, posKm ).div( EARTH_RADIUS_KM ).add( posKm.y.mul( 2.0 ) );
	const rad = max( float( 1.0 ).add( num.div( EARTH_RADIUS_KM ) ), float( 1e-5 ) );
	return num.div( float( 1.0 ).add( sqrt( rad ) ) );

}, { posKm: 'vec3', return: 'float' } );

/**
 * Vertical cumulus shaping gradient: flat well-defined cloud base (`hNorm` near `0`)
 * transitioning to billowy tapered crowns (`hNorm` near `1`).
 *
 * @private
 */
const _cumulusHeightProfile = /*@__PURE__*/ Fn( ( [ hNorm ] ) => {

	const bottomFade = smoothstep( float( 0.0 ), float( 0.18 ), hNorm );
	const topFade = float( 1.0 ).sub( smoothstep( float( 0.52 ), float( 1.0 ), hNorm ) );
	return bottomFade.mul( topFade );

}, { hNorm: 'float', return: 'float' } );

/**
 * Strictly NaN-safe Henyey-Greenstein scattering phase function (`max( denom, 1e-5 )`).
 *
 * @private
 */
const _henyeyGreenstein = /*@__PURE__*/ Fn( ( [ cosTheta, g ] ) => {

	const gClamped = clamp( g, float( - 0.95 ), float( 0.95 ) );
	const g2 = gClamped.mul( gClamped );
	const denom = float( 1.0 ).add( g2 ).sub( gClamped.mul( 2.0 ).mul( cosTheta ) );

	return float( 1.0 ).sub( g2 ).div( float( 4.0 ).mul( PI ).mul( pow( max( denom, float( 1e-5 ) ), float( 1.5 ) ) ) );

}, { cosTheta: 'float', g: 'float', return: 'float' } );

/**
 * Dual-lobe Henyey-Greenstein cloud phase function blending a crisp forward silver-lining
 * lobe (`g = +0.78`) with a soft back-scattering lobe (`g = -0.25`).
 *
 * @private
 */
const _dualHenyeyGreenstein = /*@__PURE__*/ Fn( ( [ cosTheta, silverLining ] ) => {

	const forward = _henyeyGreenstein( cosTheta, float( 0.78 ) );
	const backward = _henyeyGreenstein( cosTheta, float( - 0.25 ) );
	const silver = clamp( silverLining, float( 0.0 ), float( 2.0 ) );
	const blend = clamp( silver.mul( 0.55 ).add( 0.20 ), float( 0.0 ), float( 0.92 ) );
	const lobeMix = mix( backward, forward, blend );

	return float( 0.22 ).add( lobeMix.mul( 0.85 ) ).add( forward.mul( silver ).mul( 0.45 ) );

}, { cosTheta: 'float', silverLining: 'float', return: 'float' } );

/**
 * Frozen catalog of five physically motivated volumetric cloud deck presets.
 *
 * @constant
 * @type {Object<string, Object>}
 */
const CLOUD_PRESETS = _deepFreeze( {

	CUMULUS_FAIR: {
		name: 'CUMULUS_FAIR',
		coverage: 0.48,
		density: 0.95,
		softness: 0.35,
		cloudBottom: 1.6,
		cloudTop: 4.2,
		windDirection: [ 1.0, 0.35 ],
		windSpeed: 0.06,
		sunDirection: [ 0.42, 0.65, - 0.63 ],
		sunColor: [ 1.0, 0.96, 0.90 ],
		ambientColor: [ 0.44, 0.60, 0.86 ],
		silverLining: 0.75,
		scale: 0.28,
		exposure: 1.0
	},

	GOLDEN_STRATUS: {
		name: 'GOLDEN_STRATUS',
		coverage: 0.58,
		density: 0.85,
		softness: 0.42,
		cloudBottom: 1.4,
		cloudTop: 2.8,
		windDirection: [ 0.95, 0.30 ],
		windSpeed: 0.045,
		sunDirection: [ - 0.96, 0.14, 0.24 ],
		sunColor: [ 1.0, 0.56, 0.22 ],
		ambientColor: [ 0.48, 0.36, 0.44 ],
		silverLining: 0.95,
		scale: 0.22,
		exposure: 1.12
	},

	STORM_OVERCAST: {
		name: 'STORM_OVERCAST',
		coverage: 0.82,
		density: 1.65,
		softness: 0.24,
		cloudBottom: 1.1,
		cloudTop: 5.2,
		windDirection: [ 1.0, - 0.45 ],
		windSpeed: 0.14,
		sunDirection: [ 0.32, 0.45, - 0.83 ],
		sunColor: [ 0.56, 0.60, 0.68 ],
		ambientColor: [ 0.18, 0.22, 0.28 ],
		silverLining: 0.45,
		scale: 0.24,
		exposure: 0.82
	},

	SUNSET_WISPS: {
		name: 'SUNSET_WISPS',
		coverage: 0.32,
		density: 0.52,
		softness: 0.58,
		cloudBottom: 4.5,
		cloudTop: 6.2,
		windDirection: [ 0.88, 0.48 ],
		windSpeed: 0.09,
		sunDirection: [ - 0.98, 0.07, 0.18 ],
		sunColor: [ 1.0, 0.46, 0.32 ],
		ambientColor: [ 0.42, 0.28, 0.48 ],
		silverLining: 1.05,
		scale: 0.42,
		exposure: 1.15
	},

	MOONLIT_NIGHT: {
		name: 'MOONLIT_NIGHT',
		coverage: 0.44,
		density: 0.78,
		softness: 0.40,
		cloudBottom: 1.8,
		cloudTop: 3.9,
		windDirection: [ 0.75, - 0.65 ],
		windSpeed: 0.04,
		sunDirection: [ - 0.45, 0.53, - 0.72 ],
		sunColor: [ 0.32, 0.46, 0.80 ],
		ambientColor: [ 0.05, 0.08, 0.17 ],
		silverLining: 0.88,
		scale: 0.30,
		exposure: 0.90
	}

} );

const CLOUD_PRESET_NAMES = Object.freeze( Object.keys( CLOUD_PRESETS ) );

/**
 * Pure WebGPU TSL raymarched volumetric cumulus and stratus cloud layer node.
 *
 * Designed to composite seamlessly over a {@link PhysicalSkyNode} (for `scene.backgroundNode`
 * or full-sky dome meshes) or operate standalone returning premultiplied cloud radiance and
 * opacity (`vec4( cloudRGB, cloudAlpha )`). Uses curved Earth-shell intersection (`R = 6371 km`),
 * zero-texture hash-without-sine 3D fBm density with cumulus vertical shaping, Beer-Powder
 * multi-scattering attenuation, dual-lobe NaN-safe Henyey-Greenstein silver lining, smooth
 * horizon aerial perspective fade, and pure-time deterministic wind advection compatible with
 * `OfflineAccumulatorWebGPU` motion-blur accumulation.
 *
 * ```js
 * const sky = physicalSky( { preset: 'GOLDEN_HOUR' } );
 * const clouds = volumetricClouds( sky, { preset: 'GOLDEN_STRATUS' } );
 * clouds.syncToSky( sky );
 * scene.backgroundNode = clouds;
 * ```
 *
 * @augments Node
 * @three_import import { volumetricClouds, VolumetricCloudsNode, CLOUD_PRESETS } from 'three/addons/tsl/display/VolumetricCloudsNode.js';
 */
class VolumetricCloudsNode extends Node {

	static get type() {

		return 'VolumetricCloudsNode';

	}

	/**
	 * Constructs a new volumetric clouds node.
	 *
	 * @param {?Node} [skyNode=null] - Optional background sky node (e.g. `PhysicalSkyNode` or color node). When `null`, outputs `vec4( cloudRGB, cloudAlpha )`.
	 * @param {Object} [options={}] - Cloud layer configuration.
	 * @param {string} [options.preset] - Optional preset key from `CLOUD_PRESETS` applied before explicit overrides.
	 * @param {number} [options.steps=16] - Compile-time primary raymarch step count clamped to `[4, 48]`.
	 * @param {number} [options.lightSteps=4] - Compile-time solar shadow-march step count clamped to `[1, 8]`.
	 * @param {(number|Node<float>)} [options.time=0.0] - Deterministic wind animation time in seconds.
	 * @param {(number|Node<float>)} [options.coverage=0.48] - Cloud sky coverage in `[0, 1]`.
	 * @param {(number|Node<float>)} [options.density=0.95] - Cloud extinction density multiplier.
	 * @param {(number|Node<float>)} [options.softness=0.35] - Edge transition softness controlling cumulus crispness vs wispy stratus.
	 * @param {(number|Node<float>)} [options.cloudBottom=1.6] - Cloud slab bottom altitude above ground in km.
	 * @param {(number|Node<float>)} [options.cloudTop=4.2] - Cloud slab top altitude above ground in km.
	 * @param {(Vector2|Array<number>|Node<vec2>)} [options.windDirection] - 2D horizontal wind drift direction (`[1, 0.35]`).
	 * @param {(number|Node<float>)} [options.windSpeed=0.06] - Wind advection speed in noise-domain units per second.
	 * @param {(Vector3|Array<number>|Node<vec3>)} [options.sunDirection] - Unit world-space direction pointing toward the sun or moon.
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.sunColor] - Linear RGB direct solar/lunar scattering color.
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.ambientColor] - Linear RGB sky-dome ambient cloud fill color.
	 * @param {(number|Node<float>)} [options.silverLining=0.75] - Dual-lobe Henyey-Greenstein forward-scattering silver lining strength.
	 * @param {(number|Node<float>)} [options.scale=0.28] - Spatial frequency of 3D cloud noise in `1 / km`.
	 * @param {(number|Node<float>)} [options.exposure=1.0] - Linear cloud radiance exposure multiplier.
	 * @param {?Node<vec3>} [options.directionNode=null] - Optional custom world-space ray direction node.
	 */
	constructor( skyNode = null, options = {} ) {

		super( 'vec4' );

		let resolvedSkyNode = skyNode;
		let resolvedOptions = options;

		if (
			skyNode !== null &&
			skyNode !== undefined &&
			! skyNode.isNode &&
			typeof skyNode === 'object' &&
			( options === undefined || Object.keys( options ).length === 0 )
		) {

			resolvedSkyNode = null;
			resolvedOptions = skyNode;

		}

		const opts = resolvedOptions || {};

		/**
		 * Type guard flag for `VolumetricCloudsNode`.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isVolumetricCloudsNode = true;

		/**
		 * Last applied preset name, if any.
		 *
		 * @type {?string}
		 * @default null
		 */
		this.presetName = null;

		/**
		 * Optional background sky node composited behind the volumetric clouds.
		 *
		 * @type {?Node}
		 * @default null
		 */
		this.skyNode = resolvedSkyNode !== null && resolvedSkyNode !== undefined
			? nodeObject( resolvedSkyNode )
			: null;

		/**
		 * Compile-time primary raymarch step count clamped to `[4, 48]`.
		 *
		 * @type {number}
		 * @default 16
		 */
		this.steps = _clampInt( opts.steps, 4, 48, 16 );

		/**
		 * Compile-time solar light-march step count clamped to `[1, 8]`.
		 *
		 * @type {number}
		 * @default 4
		 */
		this.lightSteps = _clampInt( opts.lightSteps, 1, 8, 4 );

		// Live uniforms
		this.time = _toUniformFloat( opts.time, 0.0 );
		this.coverage = _toUniformFloat( opts.coverage, 0.48 );
		this.density = _toUniformFloat( opts.density, 0.95 );
		this.softness = _toUniformFloat( opts.softness, 0.35 );
		this.cloudBottom = _toUniformFloat( opts.cloudBottom, 1.6 );
		this.cloudTop = _toUniformFloat( opts.cloudTop, 4.2 );
		this.windDirection = _toUniformVec2( opts.windDirection, 1.0, 0.35 );
		this.windSpeed = _toUniformFloat( opts.windSpeed, 0.06 );
		this.sunDirection = _toUniformVec3( opts.sunDirection, 0.42, 0.65, - 0.63, true );
		this.sunColor = _toUniformVec3( opts.sunColor, 1.0, 0.96, 0.90 );
		this.ambientColor = _toUniformVec3( opts.ambientColor, 0.44, 0.60, 0.86 );
		this.silverLining = _toUniformFloat( opts.silverLining, 0.75 );
		this.scale = _toUniformFloat( opts.scale, 0.28 );
		this.exposure = _toUniformFloat( opts.exposure, 1.0 );

		/**
		 * Optional custom world-space ray direction node.
		 *
		 * @type {?Node<vec3>}
		 * @default null
		 */
		this.directionNode = opts.directionNode !== undefined && opts.directionNode !== null
			? nodeObject( opts.directionNode )
			: null;

		if ( opts.preset !== undefined && opts.preset !== null ) {

			this.applyPreset( opts.preset );

			// Re-apply explicit scalar/vector overrides on top of preset
			if ( opts.coverage !== undefined && ! opts.coverage.isNode ) _assignUniformFloat( this, 'coverage', opts.coverage );
			if ( opts.density !== undefined && ! opts.density.isNode ) _assignUniformFloat( this, 'density', opts.density );
			if ( opts.softness !== undefined && ! opts.softness.isNode ) _assignUniformFloat( this, 'softness', opts.softness );
			if ( opts.cloudBottom !== undefined && ! opts.cloudBottom.isNode ) _assignUniformFloat( this, 'cloudBottom', opts.cloudBottom );
			if ( opts.cloudTop !== undefined && ! opts.cloudTop.isNode ) _assignUniformFloat( this, 'cloudTop', opts.cloudTop );
			if ( opts.windSpeed !== undefined && ! opts.windSpeed.isNode ) _assignUniformFloat( this, 'windSpeed', opts.windSpeed );
			if ( opts.silverLining !== undefined && ! opts.silverLining.isNode ) _assignUniformFloat( this, 'silverLining', opts.silverLining );
			if ( opts.scale !== undefined && ! opts.scale.isNode ) _assignUniformFloat( this, 'scale', opts.scale );
			if ( opts.exposure !== undefined && ! opts.exposure.isNode ) _assignUniformFloat( this, 'exposure', opts.exposure );

			if ( opts.windDirection !== undefined && ! opts.windDirection.isNode ) {

				const wd = _toVector2( opts.windDirection, 1.0, 0.35 );
				_assignUniformVec2( this, 'windDirection', wd.x, wd.y );

			}

			if ( opts.sunDirection !== undefined && ! opts.sunDirection.isNode ) {

				const sd = _toVector3( opts.sunDirection, 0.42, 0.65, - 0.63, true );
				_assignUniformVec3( this, 'sunDirection', sd.x, sd.y, sd.z, true );

			}

			if ( opts.sunColor !== undefined && ! opts.sunColor.isNode ) {

				const sc = _toVector3( opts.sunColor, 1.0, 0.96, 0.90 );
				_assignUniformVec3( this, 'sunColor', sc.x, sc.y, sc.z );

			}

			if ( opts.ambientColor !== undefined && ! opts.ambientColor.isNode ) {

				const ac = _toVector3( opts.ambientColor, 0.44, 0.60, 0.86 );
				_assignUniformVec3( this, 'ambientColor', ac.x, ac.y, ac.z );

			}

		} else if ( resolvedSkyNode && resolvedSkyNode.isPhysicalSkyNode ) {

			this.syncToSky( resolvedSkyNode );

			if ( opts.sunDirection !== undefined && ! opts.sunDirection.isNode ) {

				const sd = _toVector3( opts.sunDirection, 0.42, 0.65, - 0.63, true );
				_assignUniformVec3( this, 'sunDirection', sd.x, sd.y, sd.z, true );

			}

			if ( opts.sunColor !== undefined && ! opts.sunColor.isNode ) {

				const sc = _toVector3( opts.sunColor, 1.0, 0.96, 0.90 );
				_assignUniformVec3( this, 'sunColor', sc.x, sc.y, sc.z );

			}

			if ( opts.ambientColor !== undefined && ! opts.ambientColor.isNode ) {

				const ac = _toVector3( opts.ambientColor, 0.44, 0.60, 0.86 );
				_assignUniformVec3( this, 'ambientColor', ac.x, ac.y, ac.z );

			}

		}

	}

	/**
	 * Loads a calibrated cloud preset from `CLOUD_PRESETS`.
	 *
	 * @param {string} presetName - Preset key (`CUMULUS_FAIR`, `GOLDEN_STRATUS`, `STORM_OVERCAST`, `SUNSET_WISPS`, or `MOONLIT_NIGHT`).
	 * @return {VolumetricCloudsNode} A reference to this cloud node.
	 */
	applyPreset( presetName ) {

		if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

			throw new Error( `VolumetricCloudsNode.applyPreset(): Unknown preset "${ presetName }". Available presets: ${ CLOUD_PRESET_NAMES.join( ', ' ) }.` );

		}

		const key = presetName.trim().toUpperCase();
		const preset = CLOUD_PRESETS[ key ];

		if ( ! preset ) {

			throw new Error( `VolumetricCloudsNode.applyPreset(): Unknown preset "${ presetName }". Available presets: ${ CLOUD_PRESET_NAMES.join( ', ' ) }.` );

		}

		this.presetName = preset.name;
		_assignUniformFloat( this, 'coverage', preset.coverage );
		_assignUniformFloat( this, 'density', preset.density );
		_assignUniformFloat( this, 'softness', preset.softness );
		_assignUniformFloat( this, 'cloudBottom', preset.cloudBottom );
		_assignUniformFloat( this, 'cloudTop', preset.cloudTop );
		_assignUniformVec2( this, 'windDirection', preset.windDirection[ 0 ], preset.windDirection[ 1 ] );
		_assignUniformFloat( this, 'windSpeed', preset.windSpeed );
		_assignUniformVec3( this, 'sunDirection', preset.sunDirection[ 0 ], preset.sunDirection[ 1 ], preset.sunDirection[ 2 ], true );
		_assignUniformVec3( this, 'sunColor', preset.sunColor[ 0 ], preset.sunColor[ 1 ], preset.sunColor[ 2 ] );
		_assignUniformVec3( this, 'ambientColor', preset.ambientColor[ 0 ], preset.ambientColor[ 1 ], preset.ambientColor[ 2 ] );
		_assignUniformFloat( this, 'silverLining', preset.silverLining );
		_assignUniformFloat( this, 'scale', preset.scale );
		_assignUniformFloat( this, 'exposure', preset.exposure );

		return this;

	}

	/**
	 * Synchronizes `sunDirection`, `sunColor`, and `ambientColor` directly from a
	 * {@link PhysicalSkyNode}, computing warm amber sunset rims, crisp white noon tops,
	 * or silver-blue moonlit night cloud lighting from solar elevation.
	 *
	 * @param {PhysicalSkyNode} physicalSkyNode - Source physical sky node.
	 * @return {VolumetricCloudsNode} A reference to this cloud node.
	 */
	syncToSky( physicalSkyNode ) {

		if ( ! physicalSkyNode ) return this;

		const src = physicalSkyNode.sunDirection;
		const vec = src && typeof src === 'object' && 'value' in src ? src.value : src;

		if ( vec && vec.isVector3 ) {

			_v1.copy( vec );

		} else if ( Array.isArray( vec ) && vec.length >= 3 ) {

			_v1.set( vec[ 0 ], vec[ 1 ], vec[ 2 ] );

		} else {

			_v1.set( 0.42, 0.65, - 0.63 );

		}

		if ( _v1.lengthSq() > 0 ) {

			_v1.normalize();

		} else {

			_v1.set( 0, 1, 0 );

		}

		const lighting = _computeCloudLighting( _v1.y );

		_assignUniformVec3( this, 'sunDirection', _v1.x, _v1.y, _v1.z, true );
		_assignUniformVec3( this, 'sunColor', lighting.sunColor[ 0 ], lighting.sunColor[ 1 ], lighting.sunColor[ 2 ] );
		_assignUniformVec3( this, 'ambientColor', lighting.ambientColor[ 0 ], lighting.ambientColor[ 1 ], lighting.ambientColor[ 2 ] );

		return this;

	}

	/**
	 * Updates the deterministic wind animation `time` uniform in seconds.
	 *
	 * @param {number} t - Time in seconds.
	 * @return {VolumetricCloudsNode} A reference to this cloud node.
	 */
	setTime( t ) {

		_assignUniformFloat( this, 'time', t );

		return this;

	}

	/**
	 * Builds the TSL raymarching shader graph for the volumetric cloud layer.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 * @return {Node<vec4>} Composited `vec4( rgb, 1.0 )` when `skyNode` is set, or `vec4( cloudRGB, cloudAlpha )` when standalone.
	 */
	setup( builder ) {

		let rayDirectionSource;

		if ( this.directionNode !== null ) {

			rayDirectionSource = this.directionNode;

		} else if (
			! builder ||
			! builder.camera ||
			( builder.material && builder.material.name === 'Background.material' ) ||
			( builder.object && builder.object.name === 'Background.mesh' )
		) {

			rayDirectionSource = positionWorldDirection;

		} else {

			rayDirectionSource = positionWorld.sub( cameraPosition );

		}

		const hasSky = this.skyNode !== null;
		const skyType = hasSky ? this.skyNode.getNodeType( builder ) : 'vec4';
		const primarySteps = this.steps;
		const shadowSteps = this.lightSteps;

		const cloudsFn = Fn( () => {

			const dir = normalize( rayDirectionSource ).toConst();
			const sunDir = normalize( this.sunDirection ).toConst();

			// When the sun sits deep below the horizon (night), march moonlight from an elevated nocturnal lobe
			const isNightSun = sunDir.y.lessThan( - 0.12 );
			const moonLightDir = normalize( vec3( sunDir.x.negate(), max( sunDir.y.negate(), float( 0.25 ) ), sunDir.z.negate() ) ).toConst();
			const dayLightDir = normalize( vec3( sunDir.x, max( sunDir.y, float( 0.05 ) ), sunDir.z ) );
			const lightDir = select( isNightSun, moonLightDir, dayLightDir ).toConst();
			const phaseDir = select( isNightSun, moonLightDir, sunDir ).toConst();

			const cosTheta = dot( dir, phaseDir ).toConst();
			const phaseVal = _dualHenyeyGreenstein( cosTheta, this.silverLining ).toConst();

			// Pure-time deterministic wind advection vector in 3D noise space
			const windLen = max( length( this.windDirection ), float( 1e-5 ) );
			const windUnit = this.windDirection.div( windLen );
			const windTravel = this.windSpeed.mul( this.time );
			const windOffset = vec3( windUnit.x.mul( windTravel ), float( 0.0 ), windUnit.y.mul( windTravel ) ).toConst();

			const bottomKm = max( this.cloudBottom, float( 0.1 ) ).toConst();
			const topKm = max( this.cloudTop, bottomKm.add( 0.1 ) ).toConst();
			const thicknessKm = topKm.sub( bottomKm ).toConst();

			const cov = clamp( this.coverage, float( 0.0 ), float( 1.0 ) ).toConst();
			const covFade = smoothstep( float( 0.0 ), float( 0.02 ), cov ).toConst();
			const lowThreshold = float( 1.0 ).sub( cov ).toConst();
			const softWidth = max( this.softness, float( 0.02 ) ).mul( 0.52 ).toConst();
			const highThreshold = lowThreshold.add( softWidth ).toConst();

			const transmittance = float( 1.0 ).toVar();
			const accumLight = vec3( 0.0 ).toVar();
			const tStartVar = float( 0.0 ).toVar();

			If( dir.y.greaterThan( 0.015 ).and( cov.greaterThan( 0.001 ) ).and( this.density.greaterThan( 0.001 ) ), () => {

				const tStart = _intersectEarthShell( dir.y, bottomKm ).toConst();
				const tEndRaw = _intersectEarthShell( dir.y, topKm ).toConst();
				const maxMarchSpan = thicknessKm.mul( 14.0 );
				const marchSpan = clamp( tEndRaw.sub( tStart ), float( 0.05 ), maxMarchSpan ).toConst();
				const stepSize = marchSpan.div( float( primarySteps ) ).toConst();
				const lightStepSize = thicknessKm.mul( 0.55 ).div( float( shadowSteps ) ).toConst();

				tStartVar.assign( tStart );

				// Deterministic screen-space IGN jitter eliminates step slicing at low step counts
				const jitter = interleavedGradientNoise( screenCoordinate.xy ).toConst();

				Loop( primarySteps, ( { i } ) => {

					const dist = tStart.add( float( i ).add( jitter ).mul( stepSize ) ).toConst();
					const samplePos = dir.mul( dist ).toConst();

					const altKm = _posAltitudeKm( samplePos );
					const hNorm = clamp( altKm.sub( bottomKm ).div( thicknessKm ), float( 0.0 ), float( 1.0 ) ).toConst();
					const heightShape = _cumulusHeightProfile( hNorm );

					const noiseCoord = samplePos.mul( this.scale ).add( windOffset );
					const baseFbm = _cloudFbm4( noiseCoord );
					const shaped = clamp( baseFbm.mul( 1.18 ).sub( 0.08 ), float( 0.0 ), float( 1.0 ) ).mul( heightShape );
					const localDensity = smoothstep( lowThreshold, highThreshold, shaped ).mul( covFade ).toConst();

					If( localDensity.greaterThan( 0.002 ), () => {

						// Inner light march toward sun/moon for Beer-Powder multi-scattering self-shadowing
						const tauLight = float( 0.0 ).toVar();

						Loop( { start: 0, end: shadowSteps, name: 'li' }, ( { li } ) => {

							const lDist = float( li ).add( 0.5 ).mul( lightStepSize );
							const lPos = samplePos.add( lightDir.mul( lDist ) ).toConst();
							const lAlt = _posAltitudeKm( lPos );
							const lHNorm = clamp( lAlt.sub( bottomKm ).div( thicknessKm ), float( 0.0 ), float( 1.0 ) );
							const lHeight = _cumulusHeightProfile( lHNorm );

							const lCoord = lPos.mul( this.scale ).add( windOffset );
							const lFbm = _cloudFbm2( lCoord );
							const lShaped = clamp( lFbm.mul( 1.18 ).sub( 0.08 ), float( 0.0 ), float( 1.0 ) ).mul( lHeight );
							const lDens = smoothstep( lowThreshold, highThreshold, lShaped ).mul( covFade );

							tauLight.addAssign( lDens.mul( this.density ).mul( lightStepSize ) );

						} );

						// Multi-scattering Beer-Powder attenuation: exp(-tau) * (1 - exp(-2*tau)) + soft multi-scatter octave
						const beer = exp( tauLight.negate() );
						const powder = float( 1.0 ).sub( exp( tauLight.mul( - 2.0 ) ) );
						const beerPowder = beer.mul( powder );
						const multiScatter = exp( tauLight.mul( - 0.25 ) ).mul( 0.32 );
						const lightEnergy = mix( beer, beerPowder.mul( 2.0 ), float( 0.55 ) ).add( multiScatter ).toConst();

						// Direct solar/lunar scattering + height-shaded ambient skylight bounce
						const ambientWeight = float( 0.35 ).add( hNorm.mul( 0.65 ) );
						const stepLuminance = this.sunColor.mul( lightEnergy ).mul( phaseVal ).mul( 1.85 )
							.add( this.ambientColor.mul( ambientWeight ) )
							.toConst();

						// Energy-conserving analytical Beer-Lambert integration step
						const stepOpticalDepth = localDensity.mul( this.density ).mul( stepSize );
						const stepTransmittance = exp( stepOpticalDepth.negate() );
						const stepInScatter = stepLuminance.mul( float( 1.0 ).sub( stepTransmittance ) );

						accumLight.addAssign( transmittance.mul( stepInScatter ) );
						transmittance.mulAssign( stepTransmittance );

						If( transmittance.lessThan( 0.01 ), () => {

							Break();

						} );

					} );

				} );

			} );

			// Smooth horizon cutoff + atmospheric aerial perspective fade into distant sky
			const horizonMask = smoothstep( float( 0.015 ), float( 0.14 ), dir.y );
			const aerialFade = exp( tStartVar.mul( - 0.0085 ) );
			const cloudWeight = horizonMask.mul( aerialFade ).toConst();

			const cloudAlpha = clamp( float( 1.0 ).sub( transmittance ).mul( cloudWeight ), float( 0.0 ), float( 1.0 ) ).toConst();
			const cloudRGB = max( accumLight.mul( cloudWeight ).mul( max( this.exposure, float( 0.0 ) ) ), vec3( 0.0 ) ).toConst();

			if ( hasSky ) {

				const skySample = this.skyNode;
				const skyRGB = skyType === 'vec3' ? vec3( skySample ) : skySample.rgb;
				const finalTransmittance = float( 1.0 ).sub( cloudAlpha );
				const composited = skyRGB.mul( finalTransmittance ).add( cloudRGB );

				return vec4( max( composited, vec3( 0.0 ) ), float( 1.0 ) );

			}

			return vec4( cloudRGB, cloudAlpha );

		} );

		return cloudsFn();

	}

}

export default VolumetricCloudsNode;
export { CLOUD_PRESETS, VolumetricCloudsNode };

/**
 * TSL helper function for creating a {@link VolumetricCloudsNode} raymarched
 * volumetric cumulus/stratus cloud layer node.
 *
 * @tsl
 * @function
 * @param {?Node} [skyNode=null] - Optional background sky node (e.g. `PhysicalSkyNode`).
 * @param {Object} [options={}] - Volumetric cloud configuration options.
 * @return {VolumetricCloudsNode} The volumetric clouds node.
 */
export const volumetricClouds = ( skyNode = null, options = {} ) => new VolumetricCloudsNode( skyNode, options );
