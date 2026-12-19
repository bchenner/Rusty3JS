/**
 * Cinema 4D MoGraph–inspired GPU-instanced procedural Cloner, spatial FalloffField,
 * and deterministic pure-time Effector stack (`PlainEffector`, `StepEffector`,
 * `NoiseEffector`, `AudioEffector`).
 *
 * Every transform and per-instance color is evaluated strictly as an analytical function
 * of `time` with zero per-frame heap allocations, guaranteeing bit-for-bit deterministic
 * random-access seeks across WebGL, WebGPU, and headless Node pipelines.
 *
 * @module Cloner
 */

import {
	Color,
	DynamicDrawUsage,
	Euler,
	InstancedMesh,
	Matrix4,
	Object3D,
	Quaternion,
	Vector3
} from 'three';

const CLONER_MODES = Object.freeze( {
	LINEAR: 'LINEAR',
	RADIAL: 'RADIAL',
	GRID: 'GRID',
	SPLINE: 'SPLINE',
	HONEYCOMB: 'HONEYCOMB'
} );

const FALLOFF_SHAPES = Object.freeze( {
	INFINITE: 'INFINITE',
	SPHERE: 'SPHERE',
	BOX: 'BOX',
	LINEAR: 'LINEAR'
} );

const HEX_ROW_FACTOR = Math.sqrt( 3 ) * 0.5;
const TWO_PI = Math.PI * 2;

// Module-scoped reusable scratch objects — zero per-frame heap allocations
const _m4 = /*@__PURE__*/ new Matrix4();
const _mBasis = /*@__PURE__*/ new Matrix4();
const _vPos = /*@__PURE__*/ new Vector3();
const _vScale = /*@__PURE__*/ new Vector3();
const _vTangent = /*@__PURE__*/ new Vector3();
const _vRight = /*@__PURE__*/ new Vector3();
const _vOrthoUp = /*@__PURE__*/ new Vector3();
const _vUp = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _vForward = /*@__PURE__*/ new Vector3( 0, 0, 1 );
const _qRot = /*@__PURE__*/ new Quaternion();
const _qOffset = /*@__PURE__*/ new Quaternion();
const _qUnused = /*@__PURE__*/ new Quaternion();
const _euler = /*@__PURE__*/ new Euler();
const _color = /*@__PURE__*/ new Color();
const _colorTmp = /*@__PURE__*/ new Color();

const _instanceState = {
	position: _vPos,
	rotation: _euler,
	quaternion: _qRot,
	scale: _vScale,
	color: _color
};

const _audioSample = {
	rms: 0,
	peak: 0,
	bass: 0,
	mid: 0,
	treble: 0,
	onset: 0,
	speechGate: 0,
	timeSeconds: 0
};

/**
 * Clamps a numeric value to `[min, max]`.
 *
 * @private
 * @param {number} value - Input value.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( value, min, max ) {

	return value < min ? min : ( value > max ? max : value );

}

/**
 * Hermite smoothstep interpolation in `[0, 1]`.
 *
 * @private
 * @param {number} edge0 - Lower threshold.
 * @param {number} edge1 - Upper threshold.
 * @param {number} x - Input coordinate.
 * @return {number} Smoothly interpolated weight in `[0, 1]`.
 */
function _smoothstep( edge0, edge1, x ) {

	if ( edge1 <= edge0 ) return x >= edge1 ? 1 : 0;
	const t = _clamp( ( x - edge0 ) / ( edge1 - edge0 ), 0, 1 );
	return t * t * ( 3 - 2 * t );

}

/**
 * Normalizes a `Vector3`, numeric tuple `[x, y, z]`, `{ x, y, z }`, or scalar number into a new `Vector3`.
 *
 * @private
 * @param {Vector3|Array<number>|Object|number|undefined} value - Input vector specification.
 * @param {number} dx - Default X component.
 * @param {number} dy - Default Y component.
 * @param {number} dz - Default Z component.
 * @return {Vector3} Normalized `Vector3` instance.
 */
function _toVector3( value, dx = 0, dy = 0, dz = 0 ) {

	if ( value === undefined || value === null ) return new Vector3( dx, dy, dz );
	if ( typeof value === 'number' ) return new Vector3( value, value, value );
	if ( value.isVector3 ) return value.clone();
	if ( Array.isArray( value ) ) {

		return new Vector3(
			value[ 0 ] !== undefined ? value[ 0 ] : dx,
			value[ 1 ] !== undefined ? value[ 1 ] : dy,
			value[ 2 ] !== undefined ? value[ 2 ] : dz
		);

	}

	return new Vector3(
		value.x !== undefined ? value.x : dx,
		value.y !== undefined ? value.y : dy,
		value.z !== undefined ? value.z : dz
	);

}

/**
 * Normalizes an optional color value into a `Color` instance or `null`.
 *
 * @private
 * @param {Color|number|string|null|undefined} value - Input color.
 * @return {?Color} Cloned/constructed `Color`, or `null` if omitted.
 */
function _toOptionalColor( value ) {

	if ( value === undefined || value === null ) return null;
	if ( value.isColor ) return value.clone();
	return new Color( value );

}

const EASINGS = {
	linear( t ) {

		return t;

	},
	quadIn( t ) {

		return t * t;

	},
	quadOut( t ) {

		return 1 - ( 1 - t ) * ( 1 - t );

	},
	quadInOut( t ) {

		return t < 0.5 ? 2 * t * t : 1 - Math.pow( - 2 * t + 2, 2 ) * 0.5;

	},
	cubicIn( t ) {

		return t * t * t;

	},
	cubicOut( t ) {

		const u = 1 - t;
		return 1 - u * u * u;

	},
	cubicInOut( t ) {

		return t < 0.5 ? 4 * t * t * t : 1 - Math.pow( - 2 * t + 2, 3 ) * 0.5;

	},
	quartOut( t ) {

		const u = 1 - t;
		return 1 - u * u * u * u;

	},
	quintOut( t ) {

		const u = 1 - t;
		return 1 - u * u * u * u * u;

	},
	sineIn( t ) {

		return 1 - Math.cos( t * Math.PI * 0.5 );

	},
	sineOut( t ) {

		return Math.sin( t * Math.PI * 0.5 );

	},
	sineInOut( t ) {

		return - ( Math.cos( Math.PI * t ) - 1 ) * 0.5;

	},
	expoOut( t ) {

		return t >= 1 ? 1 : 1 - Math.pow( 2, - 10 * t );

	},
	backOut( t ) {

		const c1 = 1.70158;
		const c3 = c1 + 1;
		const u = t - 1;
		return 1 + c3 * u * u * u + c1 * u * u;

	},
	smoothstep( t ) {

		return t * t * ( 3 - 2 * t );

	}
};

/**
 * Resolves an easing name or custom function to a callable easing function.
 *
 * @private
 * @param {string|Function|undefined} easing - Easing identifier or function.
 * @return {Function} Easing function mapping `[0, 1] -> number`.
 */
function _resolveEasing( easing ) {

	if ( typeof easing === 'function' ) return easing;
	if ( typeof easing === 'string' && EASINGS[ easing ] ) return EASINGS[ easing ];
	return EASINGS.cubicOut;

}

/**
 * Deterministic 3D integer lattice hash in `[-1, 1)`. Zero `Math.random()`.
 *
 * @private
 * @param {number} ix - Integer X lattice coordinate.
 * @param {number} iy - Integer Y lattice coordinate.
 * @param {number} iz - Integer Z lattice coordinate.
 * @param {number} seed - Integer seed.
 * @return {number} Deterministic pseudorandom scalar in `[-1, 1)`.
 */
function _hash3( ix, iy, iz, seed ) {

	let h = (
		Math.imul( ix | 0, 374761393 )
		+ Math.imul( iy | 0, 668265263 )
		+ Math.imul( iz | 0, 2147483647 )
		+ Math.imul( seed | 0, 1597334677 )
	) | 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 );
	h = h ^ ( h >>> 16 );
	return ( ( h >>> 0 ) / 2147483648 ) - 1;

}

/**
 * Smooth C2-continuous deterministic 3D lattice value noise in `[-1, 1]`.
 *
 * @private
 * @param {number} x - Sample X coordinate.
 * @param {number} y - Sample Y coordinate.
 * @param {number} z - Sample Z coordinate.
 * @param {number} seed - Deterministic integer seed.
 * @return {number} Smooth noise value in `[-1, 1]`.
 */
function _noise3D( x, y, z, seed ) {

	const ix = Math.floor( x );
	const iy = Math.floor( y );
	const iz = Math.floor( z );

	const fx = x - ix;
	const fy = y - iy;
	const fz = z - iz;

	// Quintic fade curve for C2 continuity
	const ux = fx * fx * fx * ( fx * ( fx * 6 - 15 ) + 10 );
	const uy = fy * fy * fy * ( fy * ( fy * 6 - 15 ) + 10 );
	const uz = fz * fz * fz * ( fz * ( fz * 6 - 15 ) + 10 );

	const n000 = _hash3( ix, iy, iz, seed );
	const n100 = _hash3( ix + 1, iy, iz, seed );
	const n010 = _hash3( ix, iy + 1, iz, seed );
	const n110 = _hash3( ix + 1, iy + 1, iz, seed );
	const n001 = _hash3( ix, iy, iz + 1, seed );
	const n101 = _hash3( ix + 1, iy, iz + 1, seed );
	const n011 = _hash3( ix, iy + 1, iz + 1, seed );
	const n111 = _hash3( ix + 1, iy + 1, iz + 1, seed );

	const nx00 = n000 + ( n100 - n000 ) * ux;
	const nx10 = n010 + ( n110 - n010 ) * ux;
	const nx01 = n001 + ( n101 - n001 ) * ux;
	const nx11 = n011 + ( n111 - n011 ) * ux;

	const nxy0 = nx00 + ( nx10 - nx00 ) * uy;
	const nxy1 = nx01 + ( nx11 - nx01 ) * uy;

	return nxy0 + ( nxy1 - nxy0 ) * uz;

}

/**
 * Spatial falloff field modulating MoGraph effector weights in `[0, 1]`.
 *
 * Supports `'INFINITE'`, `'SPHERE'`, `'BOX'`, and `'LINEAR'` field shapes with
 * smoothstep feathering and inversion.
 */
class FalloffField {

	/**
	 * Constructs a new spatial `FalloffField`.
	 *
	 * @param {Object} [options={}] - Falloff field configuration.
	 * @param {string} [options.shape='SPHERE'] - Shape from {@link FALLOFF_SHAPES}.
	 * @param {Vector3|Array<number>} [options.position=[0, 0, 0]] - Field center position.
	 * @param {Vector3|Array<number>|number} [options.size=2] - Radius / half-extents.
	 * @param {number} [options.feather=0.5] - Smoothstep edge transition ratio in `[0, 1]`.
	 * @param {boolean} [options.invert=false] - Whether to invert the sampled weight (`1 - w`).
	 * @param {Vector3|Array<number>} [options.direction=[1, 0, 0]] - Sweep axis for `'LINEAR'` shape.
	 */
	constructor( options = {} ) {

		this.isFalloffField = true;
		this.shape = options.shape ?? FALLOFF_SHAPES.SPHERE;
		this.position = _toVector3( options.position, 0, 0, 0 );
		this.size = typeof options.size === 'number'
			? new Vector3( options.size, options.size, options.size )
			: _toVector3( options.size, 2, 2, 2 );
		this.feather = options.feather !== undefined ? _clamp( options.feather, 0, 1 ) : 0.5;
		this.invert = Boolean( options.invert );
		this.direction = _toVector3( options.direction, 1, 0, 0 );

		if ( this.direction.lengthSq() > 0 ) {

			this.direction.normalize();

		} else {

			this.direction.set( 1, 0, 0 );

		}

	}

	/**
	 * Samples the smoothstep falloff weight in `[0, 1]` at `worldPos`.
	 * Zero heap allocations.
	 *
	 * @param {Vector3} worldPos - Sample position.
	 * @return {number} Falloff weight in `[0, 1]`.
	 */
	sample( worldPos ) {

		let w = 1;
		const shape = this.shape;

		if ( shape === FALLOFF_SHAPES.INFINITE ) {

			w = 1;

		} else {

			const dx = worldPos.x - this.position.x;
			const dy = worldPos.y - this.position.y;
			const dz = worldPos.z - this.position.z;
			const feather = _clamp( this.feather, 0, 1 );

			if ( shape === FALLOFF_SHAPES.SPHERE ) {

				const rx = Math.max( 1e-6, Math.abs( this.size.x ) );
				const ry = Math.max( 1e-6, Math.abs( this.size.y ) );
				const rz = Math.max( 1e-6, Math.abs( this.size.z ) );
				const nx = dx / rx;
				const ny = dy / ry;
				const nz = dz / rz;
				const normDist = Math.sqrt( nx * nx + ny * ny + nz * nz );

				if ( feather <= 1e-6 ) {

					w = normDist <= 1 ? 1 : 0;

				} else {

					w = 1 - _smoothstep( 1 - feather, 1, normDist );

				}

			} else if ( shape === FALLOFF_SHAPES.BOX ) {

				const hx = Math.max( 1e-6, Math.abs( this.size.x ) );
				const hy = Math.max( 1e-6, Math.abs( this.size.y ) );
				const hz = Math.max( 1e-6, Math.abs( this.size.z ) );
				const ax = ( dx < 0 ? - dx : dx ) / hx;
				const ay = ( dy < 0 ? - dy : dy ) / hy;
				const az = ( dz < 0 ? - dz : dz ) / hz;
				const normDist = ax > ay ? ( ax > az ? ax : az ) : ( ay > az ? ay : az );

				if ( feather <= 1e-6 ) {

					w = normDist <= 1 ? 1 : 0;

				} else {

					w = 1 - _smoothstep( 1 - feather, 1, normDist );

				}

			} else if ( shape === FALLOFF_SHAPES.LINEAR ) {

				const dir = this.direction;
				const dirLen = Math.sqrt( dir.x * dir.x + dir.y * dir.y + dir.z * dir.z );
				const invLen = dirLen > 1e-6 ? 1 / dirLen : 1;
				const ux = dirLen > 1e-6 ? dir.x * invLen : 1;
				const uy = dirLen > 1e-6 ? dir.y * invLen : 0;
				const uz = dirLen > 1e-6 ? dir.z * invLen : 0;

				const proj = dx * ux + dy * uy + dz * uz;
				const sx = ux * this.size.x;
				const sy = uy * this.size.y;
				const sz = uz * this.size.z;
				const span = Math.max( 1e-6, Math.sqrt( sx * sx + sy * sy + sz * sz ) );

				if ( feather <= 1e-6 ) {

					w = proj <= 0 ? 1 : 0;

				} else {

					const halfSpan = span * feather;
					w = 1 - _smoothstep( - halfSpan, halfSpan, proj );

				}

			}

		}

		return this.invert ? 1 - w : w;

	}

}

/**
 * Plain MoGraph effector applying uniform position, rotation, scale, and color
 * offsets weighted by `strength * falloff.sample( state.position )`.
 */
class PlainEffector {

	/**
	 * Constructs a new `PlainEffector`.
	 *
	 * @param {Object} [options={}] - Effector configuration.
	 * @param {Vector3|Array<number>|number} [options.position=[0, 0, 0]] - Position offset.
	 * @param {Vector3|Array<number>|number} [options.rotation=[0, 0, 0]] - Euler rotation offset in radians.
	 * @param {Vector3|Array<number>|number} [options.scale=[0, 0, 0]] - Additive scale offset.
	 * @param {Color|number|string|null} [options.color=null] - Target tint color.
	 * @param {number} [options.colorBlend] - Color blend factor in `[0, 1]` (defaults to `1` if `color` is supplied, else `0`).
	 * @param {boolean} [options.enabled=true] - Whether the effector is active.
	 * @param {number} [options.strength=1.0] - Global strength multiplier.
	 * @param {?FalloffField} [options.falloff=null] - Optional spatial falloff field.
	 */
	constructor( options = {} ) {

		this.isEffector = true;
		this.enabled = options.enabled !== undefined ? Boolean( options.enabled ) : true;
		this.strength = options.strength !== undefined ? options.strength : 1.0;
		this.falloff = options.falloff ?? null;

		this.position = _toVector3( options.position, 0, 0, 0 );
		this.rotation = _toVector3( options.rotation, 0, 0, 0 );
		this.scale = _toVector3( options.scale, 0, 0, 0 );
		this.color = _toOptionalColor( options.color );
		this.colorBlend = options.colorBlend !== undefined
			? options.colorBlend
			: ( this.color !== null ? 1.0 : 0.0 );

	}

	/**
	 * Applies this effector to a clone's mutable evaluation state.
	 *
	 * @param {Object} state - Reusable clone state `{ position, rotation, quaternion, scale, color }`.
	 * @param {number} index - Instance index.
	 * @param {number} total - Total instance count.
	 * @param {number} time - Current evaluation time in seconds.
	 */
	apply( state ) {

		if ( ! this.enabled ) return;

		const falloffWeight = this.falloff ? this.falloff.sample( state.position ) : 1.0;
		const w = this.strength * falloffWeight;

		if ( w === 0 ) return;

		state.position.x += this.position.x * w;
		state.position.y += this.position.y * w;
		state.position.z += this.position.z * w;

		state.rotation.x += this.rotation.x * w;
		state.rotation.y += this.rotation.y * w;
		state.rotation.z += this.rotation.z * w;

		state.scale.x += this.scale.x * w;
		state.scale.y += this.scale.y * w;
		state.scale.z += this.scale.z * w;

		if ( this.color !== null && this.colorBlend > 0 ) {

			state.color.lerp( this.color, _clamp( Math.abs( w ) * this.colorBlend, 0, 1 ) );

		}

	}

}

/**
 * Cinema 4D–style staggered time-wave MoGraph effector for pure-time reveals,
 * cascades, and sequential color transitions driven solely by `time`.
 */
class StepEffector {

	/**
	 * Constructs a new `StepEffector`.
	 *
	 * @param {Object} [options={}] - Effector configuration.
	 * @param {Vector3|Array<number>|number} [options.position=[0, 0, 0]] - Position offset at full progression.
	 * @param {Vector3|Array<number>|number} [options.rotation=[0, 0, 0]] - Euler rotation offset in radians.
	 * @param {Vector3|Array<number>|number} [options.scale=[0, 0, 0]] - Additive scale offset at full progression.
	 * @param {number} [options.timeOffset=0] - Global start delay in seconds.
	 * @param {number} [options.duration=1.0] - Per-clone transition duration in seconds.
	 * @param {number} [options.stagger=0.08] - Delay per clone index in seconds.
	 * @param {string|Function} [options.easing='cubicOut'] - Easing name or function.
	 * @param {Color|number|string|null} [options.colorStart=null] - Starting color at progress `0`.
	 * @param {Color|number|string|null} [options.colorEnd=null] - Ending color at progress `1`.
	 * @param {boolean} [options.enabled=true] - Whether the effector is active.
	 * @param {number} [options.strength=1.0] - Global strength multiplier.
	 * @param {?FalloffField} [options.falloff=null] - Optional spatial falloff field.
	 */
	constructor( options = {} ) {

		this.isEffector = true;
		this.enabled = options.enabled !== undefined ? Boolean( options.enabled ) : true;
		this.strength = options.strength !== undefined ? options.strength : 1.0;
		this.falloff = options.falloff ?? null;

		this.position = _toVector3( options.position, 0, 0, 0 );
		this.rotation = _toVector3( options.rotation, 0, 0, 0 );
		this.scale = _toVector3( options.scale, 0, 0, 0 );

		this.timeOffset = options.timeOffset !== undefined ? options.timeOffset : 0;
		this.duration = options.duration !== undefined ? options.duration : 1.0;
		this.stagger = options.stagger !== undefined ? options.stagger : 0.08;
		this.easing = options.easing !== undefined ? options.easing : 'cubicOut';
		this.colorStart = _toOptionalColor( options.colorStart );
		this.colorEnd = _toOptionalColor( options.colorEnd );

	}

	/**
	 * Applies this staggered wave effector to a clone's mutable state.
	 *
	 * @param {Object} state - Reusable clone state `{ position, rotation, quaternion, scale, color }`.
	 * @param {number} index - Instance index.
	 * @param {number} total - Total instance count.
	 * @param {number} time - Current evaluation time in seconds.
	 */
	apply( state, index, total, time ) {

		if ( ! this.enabled ) return;

		const falloffWeight = this.falloff ? this.falloff.sample( state.position ) : 1.0;
		const w = this.strength * falloffWeight;

		if ( w === 0 ) return;

		const startTime = this.timeOffset + index * this.stagger;
		const rawT = this.duration > 0
			? _clamp( ( time - startTime ) / this.duration, 0, 1 )
			: ( time >= startTime ? 1 : 0 );
		const easeFn = _resolveEasing( this.easing );
		const eased = easeFn( rawT );
		const factor = eased * w;

		state.position.x += this.position.x * factor;
		state.position.y += this.position.y * factor;
		state.position.z += this.position.z * factor;

		state.rotation.x += this.rotation.x * factor;
		state.rotation.y += this.rotation.y * factor;
		state.rotation.z += this.rotation.z * factor;

		state.scale.x += this.scale.x * factor;
		state.scale.y += this.scale.y * factor;
		state.scale.z += this.scale.z * factor;

		if ( this.colorStart !== null && this.colorEnd !== null ) {

			_colorTmp.copy( this.colorStart ).lerp( this.colorEnd, _clamp( eased, 0, 1 ) );
			state.color.lerp( _colorTmp, _clamp( Math.abs( w ), 0, 1 ) );

		} else if ( this.colorEnd !== null ) {

			state.color.lerp( this.colorEnd, _clamp( Math.abs( factor ), 0, 1 ) );

		} else if ( this.colorStart !== null ) {

			state.color.lerp( this.colorStart, _clamp( Math.abs( ( 1 - eased ) * w ), 0, 1 ) );

		}

	}

}

/**
 * Pure-time deterministic 3D lattice value-noise effector.
 * Produces smooth organic turbulence with zero `Math.random()` calls and
 * bit-for-bit identical output across arbitrary random-access time seeks.
 */
class NoiseEffector {

	/**
	 * Constructs a new `NoiseEffector`.
	 *
	 * @param {Object} [options={}] - Effector configuration.
	 * @param {Vector3|Array<number>|number} [options.positionAmp=[0, 0, 0]] - Position displacement amplitude.
	 * @param {Vector3|Array<number>|number} [options.rotationAmp=[0, 0, 0]] - Euler rotation amplitude in radians.
	 * @param {Vector3|Array<number>|number} [options.scaleAmp=[0, 0, 0]] - Additive scale noise amplitude.
	 * @param {number} [options.frequency=0.6] - Spatial noise frequency.
	 * @param {number} [options.speed=1.0] - Temporal noise scroll speed.
	 * @param {number} [options.seed=1337] - Deterministic integer seed.
	 * @param {boolean} [options.enabled=true] - Whether the effector is active.
	 * @param {number} [options.strength=1.0] - Global strength multiplier.
	 * @param {?FalloffField} [options.falloff=null] - Optional spatial falloff field.
	 */
	constructor( options = {} ) {

		this.isEffector = true;
		this.enabled = options.enabled !== undefined ? Boolean( options.enabled ) : true;
		this.strength = options.strength !== undefined ? options.strength : 1.0;
		this.falloff = options.falloff ?? null;

		this.positionAmp = _toVector3( options.positionAmp, 0, 0, 0 );
		this.rotationAmp = _toVector3( options.rotationAmp, 0, 0, 0 );
		this.scaleAmp = _toVector3( options.scaleAmp, 0, 0, 0 );
		this.frequency = options.frequency !== undefined ? options.frequency : 0.6;
		this.speed = options.speed !== undefined ? options.speed : 1.0;
		this.seed = options.seed !== undefined ? ( options.seed | 0 ) : 1337;

	}

	/**
	 * Applies smooth deterministic 3D noise offsets to a clone's mutable state.
	 *
	 * @param {Object} state - Reusable clone state `{ position, rotation, quaternion, scale, color }`.
	 * @param {number} index - Instance index.
	 * @param {number} total - Total instance count.
	 * @param {number} time - Current evaluation time in seconds.
	 */
	apply( state, index, total, time ) {

		if ( ! this.enabled ) return;

		const falloffWeight = this.falloff ? this.falloff.sample( state.position ) : 1.0;
		const w = this.strength * falloffWeight;

		if ( w === 0 ) return;

		const freq = this.frequency;
		const tScroll = time * this.speed;
		const sx = state.position.x * freq + tScroll;
		const sy = state.position.y * freq + tScroll * 0.73;
		const sz = state.position.z * freq - tScroll * 0.57;
		const seed = this.seed | 0;

		const pAmp = this.positionAmp;

		if ( pAmp.x !== 0 ) state.position.x += _noise3D( sx, sy, sz, seed ) * pAmp.x * w;
		if ( pAmp.y !== 0 ) state.position.y += _noise3D( sx + 31.7, sy + 17.3, sz - 11.1, seed + 101 ) * pAmp.y * w;
		if ( pAmp.z !== 0 ) state.position.z += _noise3D( sx - 23.4, sy + 41.9, sz + 29.2, seed + 211 ) * pAmp.z * w;

		const rAmp = this.rotationAmp;

		if ( rAmp.x !== 0 ) state.rotation.x += _noise3D( sx + 53.1, sy - 19.7, sz + 7.3, seed + 307 ) * rAmp.x * w;
		if ( rAmp.y !== 0 ) state.rotation.y += _noise3D( sx - 13.9, sy + 61.2, sz - 37.5, seed + 401 ) * rAmp.y * w;
		if ( rAmp.z !== 0 ) state.rotation.z += _noise3D( sx + 71.4, sy + 29.8, sz + 43.6, seed + 503 ) * rAmp.z * w;

		const sAmp = this.scaleAmp;

		if ( sAmp.x !== 0 ) state.scale.x += _noise3D( sx - 47.2, sy - 31.4, sz + 59.1, seed + 601 ) * sAmp.x * w;
		if ( sAmp.y !== 0 ) state.scale.y += _noise3D( sx + 19.3, sy - 67.8, sz - 23.9, seed + 701 ) * sAmp.y * w;
		if ( sAmp.z !== 0 ) state.scale.z += _noise3D( sx - 61.5, sy + 11.7, sz - 53.3, seed + 809 ) * sAmp.z * w;

	}

}

/**
 * Audio-reactive MoGraph effector compatible with {@link AudioReactiveDriver}
 * (or any driver exposing `evaluate( time ) -> { [band]: number }`).
 */
class AudioEffector {

	/**
	 * Constructs a new `AudioEffector`.
	 *
	 * @param {Object} [options={}] - Effector configuration.
	 * @param {?Object} [options.driver=null] - Audio driver implementing `evaluate( time, target? )`.
	 * @param {string} [options.band='bass'] - Audio band key (`'bass'`, `'mid'`, `'treble'`, `'rms'`, `'peak'`, `'onset'`, `'speechGate'`).
	 * @param {Vector3|Array<number>|number} [options.positionAmp=[0, 0, 0]] - Position displacement amplitude.
	 * @param {Vector3|Array<number>|number} [options.rotationAmp=[0, 0, 0]] - Euler rotation amplitude in radians.
	 * @param {Vector3|Array<number>|number} [options.scaleAmp=[0, 0, 0]] - Additive scale amplitude.
	 * @param {Color|number|string|null} [options.colorTarget=null] - Target highlight color on audio peaks.
	 * @param {number} [options.colorBlend=0] - Color blend weight multiplier in `[0, 1]`.
	 * @param {number} [options.threshold=0.0] - Minimum band level gate before response activates.
	 * @param {number} [options.sensitivity=1.0] - Response gain multiplier.
	 * @param {boolean} [options.enabled=true] - Whether the effector is active.
	 * @param {number} [options.strength=1.0] - Global strength multiplier.
	 * @param {?FalloffField} [options.falloff=null] - Optional spatial falloff field.
	 */
	constructor( options = {} ) {

		this.isEffector = true;
		this.enabled = options.enabled !== undefined ? Boolean( options.enabled ) : true;
		this.strength = options.strength !== undefined ? options.strength : 1.0;
		this.falloff = options.falloff ?? null;

		this.driver = options.driver ?? null;
		this.band = options.band ?? 'bass';
		this.positionAmp = _toVector3( options.positionAmp, 0, 0, 0 );
		this.rotationAmp = _toVector3( options.rotationAmp, 0, 0, 0 );
		this.scaleAmp = _toVector3( options.scaleAmp, 0, 0, 0 );
		this.colorTarget = _toOptionalColor( options.colorTarget );
		this.colorBlend = options.colorBlend !== undefined ? options.colorBlend : 0;
		this.threshold = options.threshold !== undefined ? _clamp( options.threshold, 0, 0.999999 ) : 0.0;
		this.sensitivity = options.sensitivity !== undefined ? options.sensitivity : 1.0;

	}

	/**
	 * Applies audio-driven offsets to a clone's mutable state.
	 *
	 * @param {Object} state - Reusable clone state `{ position, rotation, quaternion, scale, color }`.
	 * @param {number} index - Instance index.
	 * @param {number} total - Total instance count.
	 * @param {number} time - Current evaluation time in seconds.
	 */
	apply( state, index, total, time ) {

		if ( ! this.enabled || ! this.driver || typeof this.driver.evaluate !== 'function' ) return;

		const falloffWeight = this.falloff ? this.falloff.sample( state.position ) : 1.0;
		const w = this.strength * falloffWeight;

		if ( w === 0 ) return;

		const sample = this.driver.evaluate( time, _audioSample );
		const rawLevel = sample && typeof sample[ this.band ] === 'number' && Number.isFinite( sample[ this.band ] )
			? sample[ this.band ]
			: 0;

		const gated = rawLevel > this.threshold
			? ( ( rawLevel - this.threshold ) / Math.max( 1e-6, 1 - this.threshold ) ) * this.sensitivity
			: 0;

		if ( gated === 0 ) return;

		const factor = gated * w;

		state.position.x += this.positionAmp.x * factor;
		state.position.y += this.positionAmp.y * factor;
		state.position.z += this.positionAmp.z * factor;

		state.rotation.x += this.rotationAmp.x * factor;
		state.rotation.y += this.rotationAmp.y * factor;
		state.rotation.z += this.rotationAmp.z * factor;

		state.scale.x += this.scaleAmp.x * factor;
		state.scale.y += this.scaleAmp.y * factor;
		state.scale.z += this.scaleAmp.z * factor;

		if ( this.colorTarget !== null && this.colorBlend > 0 ) {

			state.color.lerp( this.colorTarget, _clamp( Math.abs( factor ) * this.colorBlend, 0, 1 ) );

		}

	}

}

/**
 * GPU-instanced procedural Cloner inspired by Cinema 4D MoGraph.
 *
 * Wraps an internal {@link InstancedMesh} with dynamic `instanceMatrix` and per-instance
 * `instanceColor` attributes. Evaluates all clones and active effectors deterministically
 * from `time` with zero per-frame object allocations.
 *
 * @augments Object3D
 */
class Cloner extends Object3D {

	/**
	 * Constructs a new procedural `Cloner`.
	 *
	 * @param {BufferGeometry} geometry - Instanced geometry shared by all clones.
	 * @param {Material|Array<Material>} material - Material shared by all clones.
	 * @param {Object} [options={}] - Cloner layout and styling configuration.
	 * @param {string} [options.mode='GRID'] - Layout mode from {@link CLONER_MODES}.
	 * @param {number} [options.count=16] - Instance count for `LINEAR`, `RADIAL`, `SPLINE`, or `HONEYCOMB` modes.
	 * @param {Array<number>} [options.gridCount=[4, 1, 4]] - `[nx, ny, nz]` dimensions for `GRID` and `HONEYCOMB` modes.
	 * @param {Array<number>|Vector3|number} [options.spacing=[1.2, 1.2, 1.2]] - Per-axis spacing (`[1.2, 0, 0]` default in `LINEAR` mode).
	 * @param {number} [options.radius=3.0] - Circle radius for `RADIAL` mode.
	 * @param {number} [options.startAngle=0] - Start angle in radians for `RADIAL` mode.
	 * @param {number} [options.endAngle=Math.PI*2] - End angle in radians for `RADIAL` mode.
	 * @param {boolean} [options.alignToCircle=true] - Whether clones align radially in `RADIAL` mode.
	 * @param {?Curve} [options.curve=null] - 3D spline/curve for `SPLINE` mode.
	 * @param {number} [options.splineOffset=0] - Normalized `[0, 1]` offset along `curve` for `SPLINE` mode.
	 * @param {boolean} [options.alignToSpline=true] - Whether clones orient along curve tangents in `SPLINE` mode.
	 * @param {Color|number|string} [options.baseColor=0xffffff] - Base per-instance color before effectors.
	 * @param {boolean} [options.castShadow=true] - Shadow casting flag on the internal `InstancedMesh`.
	 * @param {boolean} [options.receiveShadow=true] - Shadow receiving flag on the internal `InstancedMesh`.
	 */
	constructor( geometry, material, options = {} ) {

		super();

		this.isCloner = true;
		this.type = 'Cloner';

		this.mode = options.mode ?? CLONER_MODES.GRID;

		const rawGrid = Array.isArray( options.gridCount ) ? options.gridCount : [ 4, 1, 4 ];
		const gx = Math.max( 1, Math.floor( rawGrid[ 0 ] ?? 4 ) );
		const gy = Math.max( 1, Math.floor( rawGrid[ 1 ] ?? 1 ) );
		const gz = Math.max( 1, Math.floor( rawGrid[ 2 ] ?? 4 ) );
		this.gridCount = [ gx, gy, gz ];

		let resolvedCount;

		if ( this.mode === CLONER_MODES.GRID ) {

			resolvedCount = gx * gy * gz;

		} else if ( this.mode === CLONER_MODES.HONEYCOMB ) {

			if ( Array.isArray( options.gridCount ) ) {

				resolvedCount = gx * gy * gz;

			} else if ( options.count !== undefined ) {

				resolvedCount = Math.max( 0, Math.floor( options.count ) );
				const cols = Math.max( 1, Math.ceil( Math.sqrt( Math.max( 1, resolvedCount ) ) ) );
				const rows = Math.max( 1, Math.ceil( Math.max( 1, resolvedCount ) / cols ) );
				this.gridCount = [ cols, 1, rows ];

			} else {

				resolvedCount = gx * gy * gz;

			}

		} else {

			resolvedCount = Math.max( 0, Math.floor( options.count !== undefined ? options.count : 16 ) );

		}

		this.count = resolvedCount;

		if ( options.spacing !== undefined ) {

			if ( typeof options.spacing === 'number' && this.mode === CLONER_MODES.LINEAR ) {

				this.spacing = new Vector3( options.spacing, 0, 0 );

			} else {

				this.spacing = _toVector3( options.spacing, 1.2, 1.2, 1.2 );

			}

		} else if ( this.mode === CLONER_MODES.LINEAR ) {

			this.spacing = new Vector3( 1.2, 0, 0 );

		} else {

			this.spacing = new Vector3( 1.2, 1.2, 1.2 );

		}

		this.radius = options.radius !== undefined ? options.radius : 3.0;
		this.startAngle = options.startAngle !== undefined ? options.startAngle : 0;
		this.endAngle = options.endAngle !== undefined ? options.endAngle : TWO_PI;
		this.alignToCircle = options.alignToCircle !== undefined ? Boolean( options.alignToCircle ) : true;

		this.curve = options.curve ?? null;
		this.splineOffset = options.splineOffset !== undefined ? options.splineOffset : 0;
		this.alignToSpline = options.alignToSpline !== undefined ? Boolean( options.alignToSpline ) : true;

		this.baseColor = new Color( options.baseColor !== undefined ? options.baseColor : 0xffffff );
		this.castShadow = options.castShadow !== undefined ? Boolean( options.castShadow ) : true;
		this.receiveShadow = options.receiveShadow !== undefined ? Boolean( options.receiveShadow ) : true;

		this.effectors = [];

		this.instancedMesh = new InstancedMesh( geometry, material, this.count );
		this.instancedMesh.castShadow = this.castShadow;
		this.instancedMesh.receiveShadow = this.receiveShadow;
		this.instancedMesh.instanceMatrix.setUsage( DynamicDrawUsage );
		this.add( this.instancedMesh );

		// Initial deterministic populate at t = 0 so instanceMatrix & instanceColor are immediately ready
		this.evaluate( 0 );

		if ( this.instancedMesh.instanceColor !== null ) {

			this.instancedMesh.instanceColor.setUsage( DynamicDrawUsage );

		}

	}

	/**
	 * Appends an effector to the evaluation stack.
	 *
	 * @param {Object} effector - Effector implementing `apply( state, index, total, time )`.
	 * @return {Cloner} A reference to this cloner.
	 */
	addEffector( effector ) {

		if ( effector && this.effectors.indexOf( effector ) === - 1 ) {

			this.effectors.push( effector );

		}

		return this;

	}

	/**
	 * Removes an effector from the evaluation stack.
	 *
	 * @param {Object} effector - Effector to remove.
	 * @return {Cloner} A reference to this cloner.
	 */
	removeEffector( effector ) {

		const idx = this.effectors.indexOf( effector );

		if ( idx !== - 1 ) {

			this.effectors.splice( idx, 1 );

		}

		return this;

	}

	/**
	 * Removes all effectors from the evaluation stack.
	 *
	 * @return {Cloner} A reference to this cloner.
	 */
	clearEffectors() {

		this.effectors.length = 0;
		return this;

	}

	/**
	 * Computes the base (pre-effector) position and orientation for clone `index`.
	 * Zero heap allocations.
	 *
	 * @private
	 * @param {number} index - Instance index in `[0, count - 1]`.
	 * @param {Vector3} outPos - Target position vector.
	 * @param {Quaternion} outQuat - Target orientation quaternion.
	 */
	_computeBaseTransform( index, outPos, outQuat ) {

		const count = this.count;
		const mode = this.mode;
		outQuat.identity();

		if ( mode === CLONER_MODES.LINEAR ) {

			const offset = index - ( count - 1 ) * 0.5;
			outPos.set(
				offset * this.spacing.x,
				offset * this.spacing.y,
				offset * this.spacing.z
			);

		} else if ( mode === CLONER_MODES.RADIAL ) {

			const arc = this.endAngle - this.startAngle;
			const isFullCircle = Math.abs( Math.abs( arc ) - TWO_PI ) < 1e-5;
			const t = isFullCircle
				? ( count > 0 ? index / count : 0 )
				: ( count > 1 ? index / ( count - 1 ) : 0 );
			const angle = this.startAngle + arc * t;

			outPos.set(
				Math.cos( angle ) * this.radius,
				0,
				Math.sin( angle ) * this.radius
			);

			if ( this.alignToCircle ) {

				_euler.set( 0, - angle, 0 );
				outQuat.setFromEuler( _euler );

			}

		} else if ( mode === CLONER_MODES.GRID ) {

			const nx = this.gridCount[ 0 ];
			const ny = this.gridCount[ 1 ];
			const nz = this.gridCount[ 2 ];

			const ix = index % nx;
			const iy = Math.floor( index / nx ) % ny;
			const iz = Math.floor( index / ( nx * ny ) );

			outPos.set(
				( ix - ( nx - 1 ) * 0.5 ) * this.spacing.x,
				( iy - ( ny - 1 ) * 0.5 ) * this.spacing.y,
				( iz - ( nz - 1 ) * 0.5 ) * this.spacing.z
			);

		} else if ( mode === CLONER_MODES.SPLINE ) {

			if ( this.curve && typeof this.curve.getPointAt === 'function' ) {

				const isClosed = Boolean( this.curve.closed );
				let u;

				if ( isClosed ) {

					const baseU = count > 0 ? index / count : 0;
					u = ( ( baseU + this.splineOffset ) % 1 + 1 ) % 1;

				} else {

					const baseU = count > 1 ? index / ( count - 1 ) : 0;
					u = _clamp( baseU + this.splineOffset, 0, 1 );

				}

				this.curve.getPointAt( u, outPos );

				if ( this.alignToSpline && typeof this.curve.getTangentAt === 'function' ) {

					this.curve.getTangentAt( u, _vTangent );

					if ( _vTangent.lengthSq() > 1e-10 ) {

						_vTangent.normalize();
						const refUp = Math.abs( _vTangent.y ) > 0.999 ? _vForward : _vUp;
						_vRight.crossVectors( refUp, _vTangent ).normalize();
						_vOrthoUp.crossVectors( _vTangent, _vRight ).normalize();
						_mBasis.makeBasis( _vRight, _vOrthoUp, _vTangent );
						outQuat.setFromRotationMatrix( _mBasis );

					}

				}

			} else {

				outPos.set( 0, 0, 0 );

			}

		} else if ( mode === CLONER_MODES.HONEYCOMB ) {

			const cols = this.gridCount[ 0 ];
			const layers = this.gridCount[ 1 ];
			const rows = this.gridCount[ 2 ];

			const ix = index % cols;
			const iz = Math.floor( index / cols ) % rows;
			const iy = Math.floor( index / ( cols * rows ) );

			const sx = this.spacing.x;
			const sy = this.spacing.y;
			const sz = this.spacing.z;

			const rowStagger = ( iz & 1 ) !== 0 ? 0.5 * sx : 0;
			const centerX = ( ( cols - 1 ) * 0.5 + ( rows > 1 ? 0.25 : 0 ) ) * sx;

			outPos.set(
				ix * sx + rowStagger - centerX,
				( iy - ( layers - 1 ) * 0.5 ) * sy,
				( iz - ( rows - 1 ) * 0.5 ) * ( sz * HEX_ROW_FACTOR )
			);

		} else {

			outPos.set( 0, 0, 0 );

		}

	}

	/**
	 * Deterministically recomputes every clone's transform and color strictly from `time`.
	 * Zero per-frame heap allocations; random-access seeks yield bit-for-bit identical matrices.
	 *
	 * @param {number} [time=0] - Evaluation timestamp in seconds.
	 * @return {Cloner} A reference to this cloner.
	 */
	evaluate( time = 0 ) {

		const count = this.count;

		if ( count === 0 ) return this;

		const effectors = this.effectors;
		const effectorCount = effectors.length;
		const mesh = this.instancedMesh;
		const baseColor = this.baseColor;
		const state = _instanceState;

		for ( let i = 0; i < count; i ++ ) {

			this._computeBaseTransform( i, _vPos, _qRot );
			_euler.set( 0, 0, 0 );
			_vScale.set( 1, 1, 1 );
			_color.copy( baseColor );

			for ( let e = 0; e < effectorCount; e ++ ) {

				const eff = effectors[ e ];

				if ( eff && eff.enabled !== false && typeof eff.apply === 'function' ) {

					eff.apply( state, i, count, time );

				}

			}

			if ( _euler.x !== 0 || _euler.y !== 0 || _euler.z !== 0 ) {

				_qOffset.setFromEuler( _euler );
				_qRot.multiply( _qOffset );

			}

			_m4.compose( _vPos, _qRot, _vScale );
			mesh.setMatrixAt( i, _m4 );
			mesh.setColorAt( i, _color );

		}

		mesh.instanceMatrix.needsUpdate = true;

		if ( mesh.instanceColor !== null ) {

			mesh.instanceColor.needsUpdate = true;

		}

		return this;

	}

	/**
	 * Copies the evaluated instance matrix at `index` into `target`.
	 *
	 * @param {number} index - Instance index in `[0, count - 1]`.
	 * @param {Matrix4} [target=new Matrix4()] - Destination matrix.
	 * @return {Matrix4} Populated `target` matrix.
	 */
	getInstanceMatrix( index, target = new Matrix4() ) {

		this.instancedMesh.getMatrixAt( index, target );
		return target;

	}

	/**
	 * Computes the pre-effector base position of clone `index` into `target`.
	 *
	 * @param {number} index - Instance index in `[0, count - 1]`.
	 * @param {Vector3} [target=new Vector3()] - Destination vector.
	 * @return {Vector3} Populated `target` vector.
	 */
	getBasePosition( index, target = new Vector3() ) {

		this._computeBaseTransform( index, target, _qUnused );
		return target;

	}

	/**
	 * Copies the evaluated instance color at `index` into `target`.
	 *
	 * @param {number} index - Instance index in `[0, count - 1]`.
	 * @param {Color} [target=new Color()] - Destination color.
	 * @return {Color} Populated `target` color.
	 */
	getInstanceColor( index, target = new Color() ) {

		this.instancedMesh.getColorAt( index, target );
		return target;

	}

	/**
	 * Releases GPU buffers allocated by the internal `InstancedMesh` and clears effectors.
	 */
	dispose() {

		if ( this.instancedMesh !== null ) {

			this.instancedMesh.dispose();
			this.remove( this.instancedMesh );
			this.instancedMesh = null;

		}

		this.effectors.length = 0;

	}

}

export {
	CLONER_MODES,
	FALLOFF_SHAPES,
	Cloner,
	FalloffField,
	PlainEffector,
	StepEffector,
	NoiseEffector,
	AudioEffector
};
