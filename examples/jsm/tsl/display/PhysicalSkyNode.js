import { Node, Vector3 } from 'three/webgpu';
import {
	Fn,
	If,
	PI,
	cameraPosition,
	clamp,
	dot,
	exp,
	float,
	floor,
	fract,
	length,
	max,
	mix,
	nodeObject,
	normalize,
	positionWorld,
	positionWorldDirection,
	pow,
	smoothstep,
	uniform,
	vec3,
	vec4
} from 'three/tsl';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

const _v1 = /*@__PURE__*/ new Vector3();

const _atmoScratch = {
	sunColor: [ 1, 1, 1 ],
	ambientColor: [ 0.4, 0.55, 0.75 ],
	sunLightIntensity: 2.5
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
 * Computes a normalized world-space sun direction vector from solar elevation and azimuth angles.
 *
 * Azimuth convention: `0°` = North (`-Z`), `90°` = East (`+X`), `180°` = South (`+Z`), `270°` = West (`-X`).
 *
 * @private
 * @param {number} elevationDeg - Elevation angle above horizon in degrees (`[-90, 90]`).
 * @param {number} azimuthDeg - Azimuth angle clockwise from North in degrees.
 * @param {Vector3} target - Destination `Vector3`.
 * @return {Vector3} Normalized sun direction vector.
 */
function _anglesToDirection( elevationDeg, azimuthDeg, target ) {

	const elevRad = elevationDeg * DEG2RAD;
	const azimRad = azimuthDeg * DEG2RAD;
	const cosElev = Math.cos( elevRad );

	target.set(
		Math.sin( azimRad ) * cosElev,
		Math.sin( elevRad ),
		- Math.cos( azimRad ) * cosElev
	);

	return target.normalize();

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
 * Computes physically motivated directional sunlight/moonlight color, intensity, and sky ambient
 * color for a given sun elevation sine (`sunDir.y`). Writes into `_atmoScratch` to avoid allocations.
 *
 * @private
 * @param {number} sunY - Normalized sun direction Y component in `[-1, 1]`.
 * @return {Object} Scratch result `{ sunColor, ambientColor, sunLightIntensity }`.
 */
function _computeAtmosphericColors( sunY ) {

	const elevDeg = Math.asin( _clamp( sunY, - 1, 1 ) ) * RAD2DEG;

	// Blend weights across Night -> Twilight -> Low Golden Sun -> High Noon
	const dayWeight = _smoothstep( - 6.0, 10.0, elevDeg );
	const highSunWeight = _smoothstep( 6.0, 48.0, elevDeg );
	const twilightWeight = _smoothstep( - 14.0, - 2.0, elevDeg ) * ( 1.0 - _smoothstep( 2.0, 22.0, elevDeg ) );

	// Moonlight (cool silvery-blue below horizon) -> Golden Amber (low sun) -> Crisp White-Blue (noon)
	const moonR = 0.42;
	const moonG = 0.58;
	const moonB = 0.90;

	const warmR = 1.0;
	const warmG = 0.56;
	const warmB = 0.24;

	const noonR = 0.96;
	const noonG = 0.98;
	const noonB = 1.0;

	const sunDayR = _lerp( warmR, noonR, highSunWeight );
	const sunDayG = _lerp( warmG, noonG, highSunWeight );
	const sunDayB = _lerp( warmB, noonB, highSunWeight );

	_atmoScratch.sunColor[ 0 ] = _lerp( moonR, sunDayR, dayWeight );
	_atmoScratch.sunColor[ 1 ] = _lerp( moonG, sunDayG, dayWeight );
	_atmoScratch.sunColor[ 2 ] = _lerp( moonB, sunDayB, dayWeight );

	// Directional light intensity: dim moonlight (~0.25) -> golden (~1.5-2.0) -> strong noon (~3.4)
	const dayIntensity = _lerp( 1.25, 3.4, highSunWeight );
	_atmoScratch.sunLightIntensity = _lerp( 0.25, dayIntensity, dayWeight );

	// Sky ambient in-scattering color: deep indigo night -> dusk mauve-peach -> clear blue daylight
	const ambNightR = 0.06;
	const ambNightG = 0.09;
	const ambNightB = 0.18;

	const ambTwilR = 0.44;
	const ambTwilG = 0.30;
	const ambTwilB = 0.42;

	const ambDayR = _lerp( 0.52, 0.38, highSunWeight );
	const ambDayG = _lerp( 0.44, 0.58, highSunWeight );
	const ambDayB = _lerp( 0.46, 0.88, highSunWeight );

	let ambR = _lerp( ambNightR, ambDayR, dayWeight );
	let ambG = _lerp( ambNightG, ambDayG, dayWeight );
	let ambB = _lerp( ambNightB, ambDayB, dayWeight );

	ambR = _lerp( ambR, ambTwilR, twilightWeight * 0.65 );
	ambG = _lerp( ambG, ambTwilG, twilightWeight * 0.65 );
	ambB = _lerp( ambB, ambTwilB, twilightWeight * 0.65 );

	_atmoScratch.ambientColor[ 0 ] = ambR;
	_atmoScratch.ambientColor[ 1 ] = ambG;
	_atmoScratch.ambientColor[ 2 ] = ambB;

	return _atmoScratch;

}

/**
 * Deterministic 3D-to-1D hash returning a scalar in `[0, 1)`.
 *
 * @private
 */
const _hash31 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const q = fract( p.mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( q, q.yzx.add( vec3( 33.33 ) ) );
	q.addAssign( vec3( d ) );
	return fract( q.x.add( q.y ).mul( q.z ) );

}, { p: 'vec3', return: 'float' } );

/**
 * Deterministic 3D-to-3D hash returning a vector in `[0, 1)^3`.
 *
 * @private
 */
const _hash33 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const q = fract( p.mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( q, q.yxz.add( vec3( 33.33 ) ) );
	q.addAssign( vec3( d ) );
	return fract( q.xxy.add( q.yxx ).mul( q.zyx ) );

}, { p: 'vec3', return: 'vec3' } );

/**
 * Seam-free deterministic procedural starfield on the upper celestial hemisphere.
 * Uses dual-scale 3D directional cell jittering with blackbody star color temperature variation.
 *
 * @private
 */
const _proceduralStars = /*@__PURE__*/ Fn( ( [ dir ] ) => {

	// Primary bright star layer
	const p1 = dir.mul( 145.0 );
	const cell1 = floor( p1 );
	const local1 = fract( p1 ).sub( 0.5 );
	const jitter1 = _hash33( cell1 ).sub( 0.5 ).mul( 0.65 );
	const dist1 = length( local1.sub( jitter1 ) );
	const seed1 = _hash31( cell1.add( vec3( 19.1, 47.3, 83.7 ) ) );
	const brightMask = smoothstep( float( 0.965 ), float( 0.998 ), seed1 );
	const star1 = float( 1.0 ).sub( smoothstep( float( 0.02 ), float( 0.24 ), dist1 ) ).mul( brightMask );

	// Secondary faint dense starfield layer
	const p2 = dir.mul( 280.0 );
	const cell2 = floor( p2 );
	const local2 = fract( p2 ).sub( 0.5 );
	const jitter2 = _hash33( cell2 ).sub( 0.5 ).mul( 0.65 );
	const dist2 = length( local2.sub( jitter2 ) );
	const seed2 = _hash31( cell2.add( vec3( 71.7, 13.9, 59.3 ) ) );
	const faintMask = smoothstep( float( 0.95 ), float( 0.995 ), seed2 );
	const star2 = float( 1.0 ).sub( smoothstep( float( 0.03 ), float( 0.22 ), dist2 ) ).mul( faintMask ).mul( 0.45 );

	// Blackbody star chromaticity (warm K/M stars to cool O/B stars)
	const tempSeed = _hash31( cell1.add( vec3( 3.7, 11.3, 29.9 ) ) );
	const starTint = mix( vec3( 1.0, 0.78, 0.58 ), vec3( 0.74, 0.86, 1.0 ), tempSeed );

	return starTint.mul( star1.mul( 2.4 ).add( star2 ) );

}, { dir: 'vec3', return: 'vec3' } );

/**
 * Frozen catalog of six physically calibrated time-of-day atmospheric sky presets.
 *
 * @constant
 * @type {Object<string, Object>}
 */
const SKY_TIME_PRESETS = _deepFreeze( {

	DAWN: {
		name: 'DAWN',
		sunElevationDeg: 4,
		sunAzimuthDeg: 78,
		turbidity: 4.5,
		rayleigh: 2.6,
		mieCoefficient: 0.008,
		mieDirectionalG: 0.84,
		exposure: 1.05,
		starIntensity: 0.12,
		horizonTint: [ 1.0, 0.56, 0.36 ]
	},

	MORNING: {
		name: 'MORNING',
		sunElevationDeg: 28,
		sunAzimuthDeg: 112,
		turbidity: 2.2,
		rayleigh: 1.9,
		mieCoefficient: 0.0045,
		mieDirectionalG: 0.80,
		exposure: 1.0,
		starIntensity: 0.0,
		horizonTint: [ 0.96, 0.92, 0.88 ]
	},

	NOON: {
		name: 'NOON',
		sunElevationDeg: 68,
		sunAzimuthDeg: 180,
		turbidity: 1.8,
		rayleigh: 1.6,
		mieCoefficient: 0.003,
		mieDirectionalG: 0.78,
		exposure: 0.95,
		starIntensity: 0.0,
		horizonTint: [ 0.86, 0.93, 1.0 ]
	},

	GOLDEN_HOUR: {
		name: 'GOLDEN_HOUR',
		sunElevationDeg: 8,
		sunAzimuthDeg: 256,
		turbidity: 5.5,
		rayleigh: 3.1,
		mieCoefficient: 0.011,
		mieDirectionalG: 0.87,
		exposure: 1.1,
		starIntensity: 0.0,
		horizonTint: [ 1.0, 0.58, 0.24 ]
	},

	TWILIGHT: {
		name: 'TWILIGHT',
		sunElevationDeg: - 4,
		sunAzimuthDeg: 278,
		turbidity: 3.8,
		rayleigh: 3.4,
		mieCoefficient: 0.007,
		mieDirectionalG: 0.80,
		exposure: 1.15,
		starIntensity: 0.45,
		horizonTint: [ 0.92, 0.40, 0.52 ]
	},

	NIGHT: {
		name: 'NIGHT',
		sunElevationDeg: - 28,
		sunAzimuthDeg: 320,
		turbidity: 1.6,
		rayleigh: 1.2,
		mieCoefficient: 0.002,
		mieDirectionalG: 0.75,
		exposure: 1.0,
		starIntensity: 0.85,
		horizonTint: [ 0.14, 0.20, 0.36 ]
	}

} );

const SKY_PRESET_NAMES = Object.freeze( Object.keys( SKY_TIME_PRESETS ) );

/**
 * Pure WebGPU TSL analytical Rayleigh + Mie atmospheric scattering sky node.
 *
 * Supports direct assignment to `scene.backgroundNode`, sky-dome `MeshBasicNodeMaterial.colorNode`,
 * or custom ray directions, with NaN-free ozone zenith deepening, Henyey-Greenstein Mie forward
 * scattering, glowing solar disk, smooth horizon ground blending, procedural upper-hemisphere
 * starry night sky, and live synchronization to `DirectionalLight` and `VolumetricFogNode`.
 *
 * ```js
 * const sky = physicalSky( { preset: 'GOLDEN_HOUR' } );
 * scene.backgroundNode = sky;
 * sky.syncSunLight( sunLight );
 * sky.syncVolumetricFog( fogNode );
 * ```
 *
 * @augments Node
 * @three_import import { physicalSky, PhysicalSkyNode, SKY_TIME_PRESETS } from 'three/addons/tsl/display/PhysicalSkyNode.js';
 */
class PhysicalSkyNode extends Node {

	static get type() {

		return 'PhysicalSkyNode';

	}

	/**
	 * Constructs a new analytical physical sky node.
	 *
	 * @param {Object} [options={}] - Initial sky configuration.
	 * @param {string} [options.preset] - Optional preset key from `SKY_TIME_PRESETS` applied before explicit overrides.
	 * @param {number} [options.timeOfDay] - Optional initial solar time in hours `[0, 24]`.
	 * @param {(Vector3|Array<number>|Node<vec3>)} [options.sunDirection] - Unit world-space direction pointing toward the sun.
	 * @param {number} [options.sunElevationDeg] - Solar elevation angle in degrees (overrides `sunDirection` when provided).
	 * @param {number} [options.sunAzimuthDeg] - Solar azimuth angle in degrees clockwise from North.
	 * @param {(number|Node<float>)} [options.turbidity=2.5] - Atmospheric aerosol turbidity.
	 * @param {(number|Node<float>)} [options.rayleigh=2.0] - Molecular Rayleigh scattering strength.
	 * @param {(number|Node<float>)} [options.mieCoefficient=0.005] - Aerosol Mie scattering coefficient.
	 * @param {(number|Node<float>)} [options.mieDirectionalG=0.82] - Henyey-Greenstein Mie scattering asymmetry in `[-0.95, 0.95]`.
	 * @param {(number|Node<float>)} [options.sunIntensity=22.0] - Extraterrestrial solar radiance multiplier.
	 * @param {(number|Node<float>)} [options.sunDiskSize=0.9994] - Cosine threshold controlling angular solar disk diameter.
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.groundColor] - Linear RGB lower-hemisphere ground albedo (`[ 0.08, 0.09, 0.11 ]`).
	 * @param {(number|Node<float>)} [options.horizonHaze=0.35] - Horizon band atmospheric haze strength.
	 * @param {(Vector3|Color|Array<number>|Node<vec3>)} [options.horizonTint] - Linear RGB horizon scattering tint.
	 * @param {(number|Node<float>)} [options.starIntensity] - Procedural starfield intensity (`0.0` daytime default, `0.85` at night).
	 * @param {(number|Node<float>)} [options.exposure=1.0] - Linear output radiance exposure multiplier.
	 * @param {?Node<vec3>} [options.directionNode=null] - Optional custom world-space ray direction node.
	 */
	constructor( options = {} ) {

		super( 'vec4' );

		const opts = options || {};

		/**
		 * Type guard flag for `PhysicalSkyNode`.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isPhysicalSkyNode = true;

		/**
		 * Last applied preset name, if any.
		 *
		 * @type {?string}
		 * @default null
		 */
		this.presetName = null;

		const defaultElev = opts.sunElevationDeg !== undefined ? opts.sunElevationDeg : 28;
		const defaultAzim = opts.sunAzimuthDeg !== undefined ? opts.sunAzimuthDeg : 140;
		const defaultSunDir = _anglesToDirection( defaultElev, defaultAzim, new Vector3() );

		const hasAngles = opts.sunElevationDeg !== undefined || opts.sunAzimuthDeg !== undefined;
		const initialSunDir = hasAngles
			? defaultSunDir
			: ( opts.sunDirection !== undefined ? opts.sunDirection : defaultSunDir );

		/**
		 * Normalized world-space sun direction uniform.
		 *
		 * @type {Node<vec3>}
		 */
		this.sunDirection = _toUniformVec3(
			initialSunDir,
			defaultSunDir.x,
			defaultSunDir.y,
			defaultSunDir.z,
			true
		);

		this._sunElevationDeg = defaultElev;
		this._sunAzimuthDeg = defaultAzim;
		this._timeOfDay = null;

		if ( this.sunDirection.isUniformNode && this.sunDirection.value.isVector3 ) {

			const v = this.sunDirection.value;
			this._sunElevationDeg = Math.asin( _clamp( v.y, - 1, 1 ) ) * RAD2DEG;
			this._sunAzimuthDeg = ( ( Math.atan2( v.x, - v.z ) * RAD2DEG ) % 360 + 360 ) % 360;

		}

		const defaultStarIntensity = this._sunElevationDeg < - 3 ? 0.85 : 0.0;

		this.turbidity = _toUniformFloat( opts.turbidity, 2.5 );
		this.rayleigh = _toUniformFloat( opts.rayleigh, 2.0 );
		this.mieCoefficient = _toUniformFloat( opts.mieCoefficient, 0.005 );
		this.mieDirectionalG = _toUniformFloat( opts.mieDirectionalG, 0.82 );
		this.sunIntensity = _toUniformFloat( opts.sunIntensity, 22.0 );
		this.sunDiskSize = _toUniformFloat( opts.sunDiskSize, 0.9994 );
		this.groundColor = _toUniformVec3( opts.groundColor, 0.08, 0.09, 0.11 );
		this.horizonHaze = _toUniformFloat( opts.horizonHaze, 0.35 );
		this.horizonTint = _toUniformVec3( opts.horizonTint, 0.95, 0.88, 0.80 );
		this.starIntensity = _toUniformFloat( opts.starIntensity, defaultStarIntensity );
		this.exposure = _toUniformFloat( opts.exposure, 1.0 );

		/**
		 * Optional custom world-space ray direction node.
		 * When omitted, defaults to `positionWorldDirection` on `scene.backgroundNode`
		 * and `normalize( positionWorld.sub( cameraPosition ) )` on sky-sphere meshes.
		 *
		 * @type {?Node<vec3>}
		 * @default null
		 */
		this.directionNode = opts.directionNode !== undefined && opts.directionNode !== null
			? nodeObject( opts.directionNode )
			: null;

		if ( opts.preset !== undefined && opts.preset !== null ) {

			this.applyPreset( opts.preset );

		} else if ( opts.timeOfDay !== undefined && opts.timeOfDay !== null ) {

			this.setTimeOfDay( opts.timeOfDay );

		}

		// Re-apply explicit scalar/vector overrides when combined with preset or timeOfDay
		if ( opts.preset !== undefined || opts.timeOfDay !== undefined ) {

			if ( hasAngles ) {

				this.setSunAngles(
					opts.sunElevationDeg !== undefined ? opts.sunElevationDeg : this._sunElevationDeg,
					opts.sunAzimuthDeg !== undefined ? opts.sunAzimuthDeg : this._sunAzimuthDeg
				);

			} else if ( opts.sunDirection !== undefined && ! opts.sunDirection.isNode ) {

				const dir = _toVector3( opts.sunDirection, 0, 1, 0, true );
				_assignUniformVec3( this, 'sunDirection', dir.x, dir.y, dir.z, true );

			}

			if ( opts.turbidity !== undefined && ! opts.turbidity.isNode ) _assignUniformFloat( this, 'turbidity', opts.turbidity );
			if ( opts.rayleigh !== undefined && ! opts.rayleigh.isNode ) _assignUniformFloat( this, 'rayleigh', opts.rayleigh );
			if ( opts.mieCoefficient !== undefined && ! opts.mieCoefficient.isNode ) _assignUniformFloat( this, 'mieCoefficient', opts.mieCoefficient );
			if ( opts.mieDirectionalG !== undefined && ! opts.mieDirectionalG.isNode ) _assignUniformFloat( this, 'mieDirectionalG', opts.mieDirectionalG );
			if ( opts.sunIntensity !== undefined && ! opts.sunIntensity.isNode ) _assignUniformFloat( this, 'sunIntensity', opts.sunIntensity );
			if ( opts.sunDiskSize !== undefined && ! opts.sunDiskSize.isNode ) _assignUniformFloat( this, 'sunDiskSize', opts.sunDiskSize );
			if ( opts.horizonHaze !== undefined && ! opts.horizonHaze.isNode ) _assignUniformFloat( this, 'horizonHaze', opts.horizonHaze );
			if ( opts.starIntensity !== undefined && ! opts.starIntensity.isNode ) _assignUniformFloat( this, 'starIntensity', opts.starIntensity );
			if ( opts.exposure !== undefined && ! opts.exposure.isNode ) _assignUniformFloat( this, 'exposure', opts.exposure );

			if ( opts.horizonTint !== undefined && ! opts.horizonTint.isNode ) {

				const ht = _toVector3( opts.horizonTint, 0.95, 0.88, 0.80 );
				_assignUniformVec3( this, 'horizonTint', ht.x, ht.y, ht.z );

			}

		}

	}

	/**
	 * Updates `sunDirection` from solar elevation and azimuth angles in degrees.
	 *
	 * @param {number} elevationDeg - Elevation angle above horizon in degrees (`[-90, 90]`).
	 * @param {number} [azimuthDeg=this._sunAzimuthDeg] - Azimuth angle clockwise from North in degrees.
	 * @return {PhysicalSkyNode} A reference to this sky node.
	 */
	setSunAngles( elevationDeg, azimuthDeg = this._sunAzimuthDeg ) {

		this._sunElevationDeg = elevationDeg;
		this._sunAzimuthDeg = azimuthDeg;

		_anglesToDirection( elevationDeg, azimuthDeg, _v1 );
		_assignUniformVec3( this, 'sunDirection', _v1.x, _v1.y, _v1.z, true );

		return this;

	}

	/**
	 * Smoothly maps solar time of day `hours` in `[0, 24]` across night, dawn, morning,
	 * noon, golden hour, twilight, and night, updating solar angles, atmospheric turbidity,
	 * scattering coefficients, horizon tint, and night starfield intensity deterministically.
	 *
	 * @param {number} hours - Time of day in hours (`0` = midnight, `6` = sunrise, `12` = solar noon, `18` = sunset).
	 * @return {PhysicalSkyNode} A reference to this sky node.
	 */
	setTimeOfDay( hours ) {

		const h = ( ( hours % 24 ) + 24 ) % 24;
		this._timeOfDay = h;

		// Smooth astronomical equinox solar arc: strictly monotonic on [0, 12] and [12, 24]
		const phase = ( ( h - 12 ) / 12 ) * Math.PI;
		const elevationDeg = 68.0 * Math.cos( phase );
		const azimuthDeg = ( ( h / 24 ) * 360 ) % 360;

		const horizonProximity = Math.exp( - Math.pow( ( elevationDeg - 4.0 ) / 14.0, 2 ) );
		const dayFactor = _smoothstep( - 6.0, 18.0, elevationDeg );
		const nightFactor = 1.0 - _smoothstep( - 14.0, 4.0, elevationDeg );
		const twilightProximity = Math.exp( - Math.pow( ( elevationDeg + 4.0 ) / 7.5, 2 ) );

		const turbidity = 1.8 + 3.6 * horizonProximity;
		const rayleigh = 1.2 + 0.5 * dayFactor + 1.4 * horizonProximity;
		const mieCoefficient = 0.0025 + 0.0085 * horizonProximity;
		const mieDirectionalG = 0.76 + 0.11 * horizonProximity;
		const starIntensity = 0.85 * nightFactor;

		// Smooth horizon tint across night -> twilight -> golden hour -> noon
		let hr = _lerp( 0.14, 0.86, dayFactor );
		let hg = _lerp( 0.20, 0.93, dayFactor );
		let hb = _lerp( 0.36, 1.00, dayFactor );

		hr = _lerp( hr, 1.00, horizonProximity * 0.85 );
		hg = _lerp( hg, 0.58, horizonProximity * 0.85 );
		hb = _lerp( hb, 0.26, horizonProximity * 0.85 );

		hr = _lerp( hr, 0.92, twilightProximity * 0.45 );
		hg = _lerp( hg, 0.40, twilightProximity * 0.45 );
		hb = _lerp( hb, 0.52, twilightProximity * 0.45 );

		this.setSunAngles( elevationDeg, azimuthDeg );
		_assignUniformFloat( this, 'turbidity', turbidity );
		_assignUniformFloat( this, 'rayleigh', rayleigh );
		_assignUniformFloat( this, 'mieCoefficient', mieCoefficient );
		_assignUniformFloat( this, 'mieDirectionalG', mieDirectionalG );
		_assignUniformFloat( this, 'starIntensity', starIntensity );
		_assignUniformVec3( this, 'horizonTint', hr, hg, hb );

		return this;

	}

	/**
	 * Applies a calibrated atmospheric preset from `SKY_TIME_PRESETS`.
	 *
	 * @param {string} presetName - Preset key (`DAWN`, `MORNING`, `NOON`, `GOLDEN_HOUR`, `TWILIGHT`, or `NIGHT`).
	 * @return {PhysicalSkyNode} A reference to this sky node.
	 */
	applyPreset( presetName ) {

		if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

			throw new Error( `PhysicalSkyNode.applyPreset(): Unknown preset "${ presetName }". Available presets: ${ SKY_PRESET_NAMES.join( ', ' ) }.` );

		}

		const key = presetName.trim().toUpperCase();
		const preset = SKY_TIME_PRESETS[ key ];

		if ( ! preset ) {

			throw new Error( `PhysicalSkyNode.applyPreset(): Unknown preset "${ presetName }". Available presets: ${ SKY_PRESET_NAMES.join( ', ' ) }.` );

		}

		this.presetName = preset.name;
		this.setSunAngles( preset.sunElevationDeg, preset.sunAzimuthDeg );
		_assignUniformFloat( this, 'turbidity', preset.turbidity );
		_assignUniformFloat( this, 'rayleigh', preset.rayleigh );
		_assignUniformFloat( this, 'mieCoefficient', preset.mieCoefficient );
		_assignUniformFloat( this, 'mieDirectionalG', preset.mieDirectionalG );
		_assignUniformFloat( this, 'exposure', preset.exposure );
		_assignUniformFloat( this, 'starIntensity', preset.starIntensity );
		_assignUniformVec3(
			this,
			'horizonTint',
			preset.horizonTint[ 0 ],
			preset.horizonTint[ 1 ],
			preset.horizonTint[ 2 ]
		);

		return this;

	}

	/**
	 * Positions a `DirectionalLight` along `sunDirection * distance` and adapts its linear
	 * color temperature and intensity realistically to solar elevation (warm amber near the
	 * horizon, crisp white-blue at noon, dim cool moonlight below the horizon).
	 *
	 * @param {DirectionalLight} directionalLight - Target directional sun/moon light.
	 * @param {number} [distance=50] - Orbital placement distance from the origin.
	 * @return {PhysicalSkyNode} A reference to this sky node.
	 */
	syncSunLight( directionalLight, distance = 50 ) {

		if ( ! directionalLight ) return this;

		if ( this.sunDirection.isUniformNode && this.sunDirection.value.isVector3 ) {

			_v1.copy( this.sunDirection.value );

		} else {

			_anglesToDirection( this._sunElevationDeg, this._sunAzimuthDeg, _v1 );

		}

		if ( _v1.lengthSq() > 0 ) {

			_v1.normalize();

		} else {

			_v1.set( 0, 1, 0 );

		}

		if ( directionalLight.position && directionalLight.position.isVector3 ) {

			directionalLight.position.copy( _v1 ).multiplyScalar( distance );

		}

		const atmo = _computeAtmosphericColors( _v1.y );

		if ( directionalLight.color && directionalLight.color.isColor ) {

			directionalLight.color.setRGB( atmo.sunColor[ 0 ], atmo.sunColor[ 1 ], atmo.sunColor[ 2 ] );

		}

		const exposureScale = this.exposure.isUniformNode && typeof this.exposure.value === 'number'
			? Math.max( 0.1, this.exposure.value )
			: 1.0;

		directionalLight.intensity = atmo.sunLightIntensity * exposureScale;

		return this;

	}

	/**
	 * Synchronizes `sunDirection`, `sunColor`, and `ambientColor` onto a `VolumetricFogNode`
	 * so atmospheric shafts and horizon mist stay physically matched to the sky.
	 *
	 * @param {VolumetricFogNode} volumetricFogNode - Target volumetric fog node.
	 * @return {PhysicalSkyNode} A reference to this sky node.
	 */
	syncVolumetricFog( volumetricFogNode ) {

		if ( ! volumetricFogNode ) return this;

		if ( this.sunDirection.isUniformNode && this.sunDirection.value.isVector3 ) {

			_v1.copy( this.sunDirection.value );

		} else {

			_anglesToDirection( this._sunElevationDeg, this._sunAzimuthDeg, _v1 );

		}

		if ( _v1.lengthSq() > 0 ) {

			_v1.normalize();

		} else {

			_v1.set( 0, 1, 0 );

		}

		const atmo = _computeAtmosphericColors( _v1.y );

		_assignUniformVec3( volumetricFogNode, 'sunDirection', _v1.x, _v1.y, _v1.z, true );
		_assignUniformVec3( volumetricFogNode, 'sunColor', atmo.sunColor[ 0 ], atmo.sunColor[ 1 ], atmo.sunColor[ 2 ] );
		_assignUniformVec3( volumetricFogNode, 'ambientColor', atmo.ambientColor[ 0 ], atmo.ambientColor[ 1 ], atmo.ambientColor[ 2 ] );

		return this;

	}

	/**
	 * Builds the TSL shader graph for analytical Rayleigh + Mie atmospheric scattering,
	 * ozone zenith deepening, glowing solar disk, smooth horizon ground blend, and
	 * procedural upper-hemisphere starry night sky.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 * @return {Node<vec4>} Linear HDR sky color node (`vec4( rgb, 1.0 )`).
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

		const skyFn = Fn( () => {

			const dir = normalize( rayDirectionSource ).toConst();
			const sunDir = normalize( this.sunDirection ).toConst();

			const cosZenith = max( dir.y, float( 0.0 ) ).toConst();
			const sunElevation = sunDir.y.toConst();

			// Rational Kasten-Young optical air mass fit along view ray and incoming sun path (finite at horizon)
			const viewAirMassDenom = cosZenith.add(
				float( 0.02739 ).div( cosZenith.mul( cosZenith.mul( 26.0 ).add( 18.6 ) ).add( 1.0 ) )
			);
			const opticalDepthView = float( 1.0 ).div( max( viewAirMassDenom, float( 1e-4 ) ) ).toConst();

			const sunCos = max( sunElevation, float( 0.0 ) ).toConst();
			const sunAirMassDenom = sunCos.add(
				float( 0.02739 ).div( sunCos.mul( sunCos.mul( 26.0 ).add( 18.6 ) ).add( 1.0 ) )
			);
			const opticalDepthSun = float( 1.0 ).div( max( sunAirMassDenom, float( 1e-4 ) ) ).toConst();

			// Physical spectral coefficients: Rayleigh (1/lambda^4), Ozone Chappuis absorption, and Mie aerosols
			const betaR = vec3( 5.802e-3, 13.558e-3, 33.1e-3 ).mul( max( this.rayleigh, float( 0.0 ) ) ).toConst();
			const betaOzone = vec3( 0.65e-3, 1.881e-3, 0.085e-3 ).mul( 1.8 ).toConst();
			const turbidityFactor = max( this.turbidity, float( 0.1 ) ).mul( 0.5 ).toConst();
			const betaM = vec3( 1.0, 0.96, 0.90 )
				.mul( max( this.mieCoefficient, float( 0.0 ) ) )
				.mul( turbidityFactor )
				.mul( 4.0 )
				.toConst();

			// Beer-Lambert atmospheric extinction along view and sun rays
			const tauView = betaR.mul( opticalDepthView.mul( 8.4 ) )
				.add( betaOzone.mul( opticalDepthView.mul( 14.0 ) ) )
				.add( betaM.mul( opticalDepthView.mul( 1.25 ) ) )
				.toConst();
			const tauSun = betaR.mul( opticalDepthSun.mul( 8.4 ) )
				.add( betaOzone.mul( opticalDepthSun.mul( 18.0 ) ) )
				.add( betaM.mul( opticalDepthSun.mul( 1.25 ) ) )
				.toConst();

			const viewTransmittance = exp( tauView.negate() ).toConst();
			const sunTransmittance = exp( tauSun.negate() ).toConst();

			// Rayleigh & Henyey-Greenstein Mie scattering phase functions (all pow bases strictly >= 1e-5)
			const cosTheta = dot( dir, sunDir ).toConst();
			const phaseR = float( 3.0 ).div( float( 16.0 ).mul( PI ) ).mul( float( 1.0 ).add( cosTheta.mul( cosTheta ) ) ).toConst();

			const g = clamp( this.mieDirectionalG, float( - 0.95 ), float( 0.95 ) ).toConst();
			const g2 = g.mul( g );
			const hgDenom = max( float( 1.0 ).add( g2 ).sub( g.mul( 2.0 ).mul( cosTheta ) ), float( 1e-5 ) );
			const phaseM = float( 1.0 ).sub( g2 ).div( float( 4.0 ).mul( PI ).mul( pow( hgDenom, float( 1.5 ) ) ) ).toConst();

			// Smooth solar daylight and twilight envelopes
			const dayEnvelope = smoothstep( float( - 0.22 ), float( 0.14 ), sunElevation ).toConst();
			const twilightGlow = smoothstep( float( - 0.26 ), float( - 0.02 ), sunElevation )
				.mul( float( 1.0 ).sub( smoothstep( float( 0.04 ), float( 0.30 ), sunElevation ) ) )
				.toConst();

			// Single-scattering radiance integration
			const totalExt = max( betaR.add( betaM ).add( betaOzone ), vec3( 1e-5 ) ).toConst();
			const scatterTerm = betaR.mul( phaseR ).add( betaM.mul( phaseM ).mul( 1.65 ) ).div( totalExt ).toConst();
			const inScatter = scatterTerm
				.mul( vec3( 1.0 ).sub( viewTransmittance ) )
				.mul( sunTransmittance )
				.mul( this.sunIntensity )
				.mul( dayEnvelope )
				.mul( 0.24 )
				.toConst();

			// Multi-scattering isotropic atmospheric fill (Hillaire 2020 approximation):
			// keeps anti-solar golden-hour & dawn skies vibrant cerulean-to-apricot rather than muddy brown
			const zenithFactor = pow( max( cosZenith, float( 1e-5 ) ), float( 0.55 ) ).toConst();
			const horizonBand = pow( max( float( 1.0 ).sub( cosZenith ), float( 1e-5 ) ), float( 3.0 ) ).toConst();
			const highSunDay = smoothstep( float( 0.05 ), float( 0.55 ), sunElevation ).toConst();
			const zenithSkyTint = mix( vec3( 0.09, 0.20, 0.48 ), vec3( 0.16, 0.36, 0.78 ), highSunDay );
			const multiScatter = mix( this.horizonTint.mul( 0.42 ), zenithSkyTint, zenithFactor )
				.mul( dayEnvelope.mul( 0.85 ).add( twilightGlow.mul( 0.38 ) ) )
				.toConst();

			// Ozone zenith deepening and atmospheric horizon haze band
			const ozoneZenith = mix( vec3( 1.0 ), vec3( 0.72, 0.86, 1.18 ), zenithFactor.mul( 0.45 ) ).toConst();
			const hazeContribution = this.horizonTint
				.mul( horizonBand )
				.mul( max( this.horizonHaze, float( 0.0 ) ) )
				.mul( mix( float( 0.12 ), float( 0.72 ), max( dayEnvelope, twilightGlow ) ) )
				.toConst();

			// Glowing solar disk + forward-scattering solar corona
			const diskEdge0 = clamp( this.sunDiskSize, float( 0.95 ), float( 0.99985 ) ).sub( 0.0003 );
			const diskEdge1 = diskEdge0.add( 0.00045 );
			const diskEdge = smoothstep( diskEdge0, diskEdge1, cosTheta );
			const corona = pow( max( cosTheta, float( 1e-5 ) ), float( 64.0 ) ).mul( 0.18 );
			const sunVisibility = smoothstep( float( - 0.015 ), float( 0.025 ), dir.y )
				.mul( smoothstep( float( - 0.04 ), float( 0.04 ), sunElevation ) );
			const solarDisk = sunTransmittance
				.mul( this.sunIntensity )
				.mul( diskEdge.mul( 14.0 ).add( corona ) )
				.mul( sunVisibility )
				.toConst();

			// Deep night dome + deterministic procedural upper-hemisphere starfield
			const nightWeight = float( 1.0 ).sub( smoothstep( float( - 0.18 ), float( 0.08 ), sunElevation ) ).toConst();
			const nightDome = mix(
				vec3( 0.012, 0.018, 0.042 ),
				vec3( 0.004, 0.007, 0.020 ),
				zenithFactor
			).mul( max( nightWeight, float( 0.08 ) ) ).toConst();

			const stars = vec3( 0.0 ).toVar();

			If( this.starIntensity.greaterThan( 0.001 ).and( dir.y.greaterThan( 0.01 ) ), () => {

				const upperHemisphereMask = smoothstep( float( 0.02 ), float( 0.22 ), dir.y );
				const nightStarFade = float( 1.0 ).sub( smoothstep( float( - 0.05 ), float( 0.25 ), sunElevation ) );
				const starMask = upperHemisphereMask.mul( nightStarFade ).mul( max( this.starIntensity, float( 0.0 ) ) );
				stars.assign( _proceduralStars( dir ).mul( starMask ) );

			} );

			const skyColor = inScatter.mul( ozoneZenith )
				.add( multiScatter )
				.add( hazeContribution )
				.add( solarDisk )
				.add( nightDome )
				.add( stars )
				.toConst();

			// Smooth horizon blend into shaded lower-hemisphere ground albedo
			const groundLight = mix( float( 0.18 ), float( 1.15 ), dayEnvelope ).add( twilightGlow.mul( 0.35 ) );
			const nadirFade = mix( float( 1.0 ), float( 0.45 ), clamp( dir.y.negate().mul( 2.0 ), float( 0.0 ), float( 1.0 ) ) );
			const groundCol = this.groundColor.mul( groundLight ).mul( nadirFade ).add( hazeContribution.mul( 0.25 ) );
			const aboveHorizon = smoothstep( float( - 0.04 ), float( 0.02 ), dir.y );

			const finalRGB = mix( groundCol, skyColor, aboveHorizon ).mul( max( this.exposure, float( 0.0 ) ) );

			return vec4( max( finalRGB, vec3( 0.0 ) ), float( 1.0 ) );

		} );

		return skyFn();

	}

}

export default PhysicalSkyNode;
export { SKY_TIME_PRESETS, PhysicalSkyNode };

/**
 * TSL helper function for creating a {@link PhysicalSkyNode} analytical Rayleigh + Mie
 * atmospheric scattering sky node.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Sky configuration options.
 * @return {PhysicalSkyNode} The physical sky node.
 */
export const physicalSky = ( options = {} ) => new PhysicalSkyNode( options );
