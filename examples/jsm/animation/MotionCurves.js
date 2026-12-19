/**
 * 12-Principles procedural motion easing curves, exact analytical closed-form
 * damped harmonic spring evaluator, and fluent `KeyframeTrackBuilder`.
 *
 * Every function is 100% pure-time deterministic (`O(1)` evaluation with zero
 * integration drift across arbitrary forward/backward frame seeks) and performs
 * zero per-frame heap allocations on hot paths.
 *
 * @module MotionCurves
 */

import {
	Color,
	ColorKeyframeTrack,
	NumberKeyframeTrack,
	Vector2,
	Vector3,
	VectorKeyframeTrack
} from 'three';

const EXP_MIN = Math.pow( 2, - 10 );
const EXP_INV_SPAN = 1 / ( 1 - EXP_MIN );

const BACK_C1 = 1.70158;
const BACK_C2 = BACK_C1 * 1.525;
const BACK_C3 = BACK_C1 + 1;

const ELASTIC_C4 = ( 2 * Math.PI ) / 3;

const BOUNCE_N1 = 7.5625;
const BOUNCE_D1 = 2.75;

const CRITICAL_ZETA_EPS = 1e-4;

/**
 * Evaluates a normalized 1D cubic Bezier easing curve `(0, 0) -> (x1, y1) -> (x2, y2) -> (1, 1)`
 * with safeguarded Newton-Raphson + bisection root finding. Zero heap allocations.
 *
 * @private
 * @param {number} t - Normalized input parameter clamped to `[0, 1]`.
 * @param {number} x1 - First control point X coordinate in `[0, 1]`.
 * @param {number} y1 - First control point Y coordinate.
 * @param {number} x2 - Second control point X coordinate in `[0, 1]`.
 * @param {number} y2 - Second control point Y coordinate.
 * @return {number} Evaluated curve value.
 */
function _cubicBezierEase( t, x1, y1, x2, y2 ) {

	if ( t <= 0 ) return 0;
	if ( t >= 1 ) return 1;

	const cx = 3 * x1;
	const bx = 3 * ( x2 - x1 ) - cx;
	const ax = 1 - cx - bx;

	const cy = 3 * y1;
	const by = 3 * ( y2 - y1 ) - cy;
	const ay = 1 - cy - by;

	let lo = 0;
	let hi = 1;
	let u = t;

	for ( let i = 0; i < 12; i ++ ) {

		const x = ( ( ax * u + bx ) * u + cx ) * u;
		const err = x - t;

		if ( Math.abs( err ) < 1e-11 ) break;

		if ( err < 0 ) {

			lo = u;

		} else {

			hi = u;

		}

		const dx = ( 3 * ax * u + 2 * bx ) * u + cx;

		if ( dx > 1e-9 ) {

			const next = u - err / dx;

			if ( next > lo && next < hi ) {

				u = next;
				continue;

			}

		}

		u = 0.5 * ( lo + hi );

	}

	return ( ( ay * u + by ) * u + cy ) * u;

}

function _expoInCore( t ) {

	return ( Math.pow( 2, 10 * t - 10 ) - EXP_MIN ) * EXP_INV_SPAN;

}

/**
 * Frozen map of 24 named 12-Principles procedural easing curves.
 *
 * Every curve clamps its input `t` to `[0, 1]` and strictly satisfies
 * `curve( 0 ) === 0` and `curve( 1 ) === 1`.
 *
 * @constant
 * @type {Readonly<Object<string, Function>>}
 */
const EASINGS = Object.freeze( {

	linear( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		return t;

	},

	quadIn( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		return t * t;

	},

	quadOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		const u = 1 - t;
		return 1 - u * u;

	},

	quadInOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;

		if ( t < 0.5 ) {

			return 2 * t * t;

		}

		const u = - 2 * t + 2;
		return 1 - ( u * u ) * 0.5;

	},

	cubicIn( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		return t * t * t;

	},

	cubicOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		const u = 1 - t;
		return 1 - u * u * u;

	},

	cubicInOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;

		if ( t < 0.5 ) {

			return 4 * t * t * t;

		}

		const u = - 2 * t + 2;
		return 1 - ( u * u * u ) * 0.5;

	},

	quartIn( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		const t2 = t * t;
		return t2 * t2;

	},

	quartOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		const u = 1 - t;
		const u2 = u * u;
		return 1 - u2 * u2;

	},

	quartInOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;

		if ( t < 0.5 ) {

			const t2 = t * t;
			return 8 * t2 * t2;

		}

		const u = - 2 * t + 2;
		const u2 = u * u;
		return 1 - ( u2 * u2 ) * 0.5;

	},

	expoIn( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		return _expoInCore( t );

	},

	expoOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		return 1 - _expoInCore( 1 - t );

	},

	expoInOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;

		if ( t < 0.5 ) {

			return 0.5 * _expoInCore( 2 * t );

		}

		return 1 - 0.5 * _expoInCore( 2 - 2 * t );

	},

	sineIn( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		return 1 - Math.cos( t * Math.PI * 0.5 );

	},

	sineOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		return Math.sin( t * Math.PI * 0.5 );

	},

	sineInOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		return 0.5 * ( 1 - Math.cos( Math.PI * t ) );

	},

	backIn( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		return BACK_C3 * t * t * t - BACK_C1 * t * t;

	},

	backOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		const u = t - 1;
		return 1 + BACK_C3 * u * u * u + BACK_C1 * u * u;

	},

	backInOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;

		if ( t < 0.5 ) {

			const u = 2 * t;
			return ( u * u * ( ( BACK_C2 + 1 ) * u - BACK_C2 ) ) * 0.5;

		}

		const u = 2 * t - 2;
		return ( u * u * ( ( BACK_C2 + 1 ) * u + BACK_C2 ) + 2 ) * 0.5;

	},

	elasticOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		return Math.pow( 2, - 10 * t ) * Math.sin( ( t * 10 - 0.75 ) * ELASTIC_C4 ) + 1;

	},

	bounceOut( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;

		if ( t < 1 / BOUNCE_D1 ) {

			return BOUNCE_N1 * t * t;

		} else if ( t < 2 / BOUNCE_D1 ) {

			const u = t - 1.5 / BOUNCE_D1;
			return BOUNCE_N1 * u * u + 0.75;

		} else if ( t < 2.5 / BOUNCE_D1 ) {

			const u = t - 2.25 / BOUNCE_D1;
			return BOUNCE_N1 * u * u + 0.9375;

		}

		const u = t - 2.625 / BOUNCE_D1;
		return BOUNCE_N1 * u * u + 0.984375;

	},

	snappyOut( t ) {

		return _cubicBezierEase( t, 0.16, 1.0, 0.3, 1.0 );

	},

	cinemaEase( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;
		return t * t * t * ( t * ( t * 6 - 15 ) + 10 );

	},

	whipCurve( t ) {

		return _cubicBezierEase( t, 0.9, 0.0, 0.1, 1.0 );

	}

} );

/**
 * Resolves an easing specifier (named preset string, custom function, or `null`/`undefined`)
 * to a callable easing function.
 *
 * @private
 * @param {(string|Function|null|undefined)} easing - Named curve in {@link EASINGS} or custom function.
 * @return {Function} Callable easing function.
 */
function _resolveEasing( easing ) {

	if ( easing === undefined || easing === null ) {

		return EASINGS.linear;

	}

	if ( typeof easing === 'function' ) {

		return easing;

	}

	if ( typeof easing === 'string' && Object.prototype.hasOwnProperty.call( EASINGS, easing ) ) {

		return EASINGS[ easing ];

	}

	throw new Error( `MotionCurves: Unknown easing "${ easing }".` );

}

/**
 * Evaluates a named {@link EASINGS} curve or custom easing function at `t`,
 * clamping input `t` to `[0, 1]`.
 *
 * @param {(string|Function|null|undefined)} easing - Curve name from {@link EASINGS} or custom `( t ) => number`.
 * @param {number} t - Normalized progress in `[0, 1]`.
 * @return {number} Evaluated eased progress value.
 */
function evaluateEasing( easing, t ) {

	const clamped = t <= 0 ? 0 : ( t >= 1 ? 1 : t );
	const fn = _resolveEasing( easing );
	return fn( clamped );

}

/**
 * Creates a stepped "on 2s / stop-motion" staircase easing curve in `[0, 1]`
 * with `steps` discrete plateaus, strictly satisfying `f( 0 ) === 0` and `f( 1 ) === 1`.
 *
 * @param {number} steps - Number of discrete staircase steps (`>= 1`).
 * @param {(string|Function|null)} [baseEasing=null] - Optional underlying easing curve quantized onto the staircase.
 * @return {Function} Stepped easing function `( t ) => number`.
 */
function createSteppedEasing( steps, baseEasing = null ) {

	const n = Math.max( 1, Math.floor( steps ) );
	const baseFn = baseEasing !== null ? _resolveEasing( baseEasing ) : null;

	return function steppedEase( t ) {

		if ( t <= 0 ) return 0;
		if ( t >= 1 ) return 1;

		const stepped = n <= 1 ? 0 : Math.min( 1, Math.floor( t * n + 1e-12 ) / n );
		return baseFn !== null ? baseFn( stepped ) : stepped;

	};

}

/**
 * Evaluates the exact analytical closed-form solution to the damped harmonic spring ODE
 * `m * x'' + c * x' + k * ( x - to ) = 0` at `time` seconds across all three physical regimes
 * (underdamped, critically damped, and overdamped).
 *
 * Zero integration drift, `O(1)` time complexity, and 100% pure-time deterministic.
 * For `time <= 0`, returns `from`.
 *
 * @param {number} time - Elapsed time in seconds.
 * @param {Object} [options={}] - Spring parameters.
 * @param {number} [options.from=0] - Initial position `x(0)`.
 * @param {number} [options.to=1] - Equilibrium target position.
 * @param {number} [options.stiffness=180] - Spring stiffness constant `k` (`>= 0`).
 * @param {number} [options.damping=18] - Viscous damping constant `c` (`>= 0`).
 * @param {number} [options.mass=1] - Mass `m` (`> 0`).
 * @param {number} [options.initialVelocity=0] - Initial velocity `x'(0)`.
 * @return {number} Exact spring position `x(time)`.
 */
function springEvaluate( time, options = {} ) {

	const from = options.from ?? 0;
	const to = options.to ?? 1;

	if ( time <= 0 ) return from;

	const stiffness = Math.max( 0, options.stiffness ?? 180 );
	const damping = Math.max( 0, options.damping ?? 18 );
	const mass = Math.max( 1e-6, options.mass ?? 1 );
	const v0 = options.initialVelocity ?? 0;

	const y0 = from - to;

	if ( y0 === 0 && v0 === 0 ) return to;

	if ( stiffness === 0 ) {

		if ( damping === 0 ) return from + v0 * time;

		const decay = damping / mass;
		return from + ( v0 / decay ) * ( 1 - Math.exp( - decay * time ) );

	}

	const wn = Math.sqrt( stiffness / mass );
	const zeta = damping / ( 2 * Math.sqrt( stiffness * mass ) );

	if ( Math.abs( zeta - 1 ) <= CRITICAL_ZETA_EPS ) {

		// Critically damped: exp( -wn * t ) * ( A + B * t )
		const env = Math.exp( - wn * time );
		if ( env === 0 ) return to;

		const a = y0;
		const b = v0 + wn * y0;
		return to + env * ( a + b * time );

	}

	if ( zeta < 1 ) {

		// Underdamped: exp( -zeta * wn * t ) * ( A * cos( wd * t ) + B * sin( wd * t ) )
		const alpha = zeta * wn;
		const wd = wn * Math.sqrt( 1 - zeta * zeta );
		const a = y0;
		const b = ( v0 + alpha * y0 ) / wd;
		const angle = wd * time;
		return to + Math.exp( - alpha * time ) * ( a * Math.cos( angle ) + b * Math.sin( angle ) );

	}

	// Overdamped: C1 * exp( r1 * t ) + C2 * exp( r2 * t )
	const gamma = wn * Math.sqrt( zeta * zeta - 1 );
	const r2 = - ( zeta * wn + gamma );
	const r1 = ( wn * wn ) / r2; // Numerically stable -wn * ( zeta - sqrt( zeta^2 - 1 ) )
	const invDiff = 1 / ( r1 - r2 );
	const c1 = ( v0 - r2 * y0 ) * invDiff;
	const c2 = y0 - c1;

	return to + c1 * Math.exp( r1 * time ) + c2 * Math.exp( r2 * time );

}

/**
 * Evaluates the exact analytical velocity `dx/dt` of the damped harmonic spring
 * described by {@link springEvaluate} across underdamped, critically damped,
 * and overdamped regimes.
 *
 * @param {number} time - Elapsed time in seconds.
 * @param {Object} [options={}] - Spring parameters matching {@link springEvaluate}.
 * @param {number} [options.from=0] - Initial position `x(0)`.
 * @param {number} [options.to=1] - Equilibrium target position.
 * @param {number} [options.stiffness=180] - Spring stiffness constant `k` (`>= 0`).
 * @param {number} [options.damping=18] - Viscous damping constant `c` (`>= 0`).
 * @param {number} [options.mass=1] - Mass `m` (`> 0`).
 * @param {number} [options.initialVelocity=0] - Initial velocity `x'(0)`.
 * @return {number} Exact spring velocity `x'(time)`.
 */
function springVelocity( time, options = {} ) {

	const v0 = options.initialVelocity ?? 0;

	if ( time < 0 ) return 0;
	if ( time === 0 ) return v0;

	const from = options.from ?? 0;
	const to = options.to ?? 1;
	const stiffness = Math.max( 0, options.stiffness ?? 180 );
	const damping = Math.max( 0, options.damping ?? 18 );
	const mass = Math.max( 1e-6, options.mass ?? 1 );

	const y0 = from - to;

	if ( y0 === 0 && v0 === 0 ) return 0;

	if ( stiffness === 0 ) {

		if ( damping === 0 ) return v0;
		return v0 * Math.exp( - ( damping / mass ) * time );

	}

	const wn = Math.sqrt( stiffness / mass );
	const zeta = damping / ( 2 * Math.sqrt( stiffness * mass ) );

	if ( Math.abs( zeta - 1 ) <= CRITICAL_ZETA_EPS ) {

		// d/dt [ exp( -wn * t ) * ( A + B * t ) ] = exp( -wn * t ) * ( v0 - wn * B * t )
		const env = Math.exp( - wn * time );
		if ( env === 0 ) return 0;

		const b = v0 + wn * y0;
		return env * ( v0 - wn * b * time );

	}

	if ( zeta < 1 ) {

		// d/dt [ exp( -alpha * t ) * ( A cos(wd t) + B sin(wd t) ) ]
		const alpha = zeta * wn;
		const wd = wn * Math.sqrt( 1 - zeta * zeta );
		const a = y0;
		const b = ( v0 + alpha * y0 ) / wd;
		const angle = wd * time;
		const sinCoeff = alpha * b + wd * a;
		return Math.exp( - alpha * time ) * ( v0 * Math.cos( angle ) - sinCoeff * Math.sin( angle ) );

	}

	// Overdamped: C1 * r1 * exp( r1 * t ) + C2 * r2 * exp( r2 * t )
	const gamma = wn * Math.sqrt( zeta * zeta - 1 );
	const r2 = - ( zeta * wn + gamma );
	const r1 = ( wn * wn ) / r2;
	const invDiff = 1 / ( r1 - r2 );
	const c1 = ( v0 - r2 * y0 ) * invDiff;
	const c2 = y0 - c1;

	return c1 * r1 * Math.exp( r1 * time ) + c2 * r2 * Math.exp( r2 * time );

}

/**
 * Computes the settling time in seconds after which the analytical spring remains
 * permanently within `threshold` of `to` (`|x(t) - to| <= threshold` for all `t >= settleTime`).
 *
 * @param {Object} [options={}] - Spring parameters matching {@link springEvaluate}.
 * @param {number} [threshold=0.001] - Settling displacement tolerance around `to`.
 * @return {number} Settling time in seconds (`0` if already settled, `Infinity` if undamped and oscillating outside `threshold`).
 */
function springSettleTime( options = {}, threshold = 0.001 ) {

	const from = options.from ?? 0;
	const to = options.to ?? 1;
	const stiffness = Math.max( 0, options.stiffness ?? 180 );
	const damping = Math.max( 0, options.damping ?? 18 );
	const mass = Math.max( 1e-6, options.mass ?? 1 );
	const v0 = options.initialVelocity ?? 0;

	const eps = Math.max( 1e-12, Math.abs( threshold ) );
	const y0 = from - to;

	if ( y0 === 0 && v0 === 0 ) return 0;

	if ( stiffness === 0 ) {

		return ( Math.abs( y0 ) <= eps && v0 === 0 ) ? 0 : Infinity;

	}

	const wn = Math.sqrt( stiffness / mass );

	if ( damping === 0 ) {

		const amp = Math.hypot( y0, v0 / wn );
		return amp <= eps ? 0 : Infinity;

	}

	const zeta = damping / ( 2 * Math.sqrt( stiffness * mass ) );

	if ( zeta < 1 - CRITICAL_ZETA_EPS ) {

		// Underdamped exact analytical envelope: R * exp( -alpha * t ) <= eps
		const alpha = zeta * wn;
		const wd = wn * Math.sqrt( 1 - zeta * zeta );
		const b = ( v0 + alpha * y0 ) / wd;
		const envelopeAmp = Math.hypot( y0, b );

		if ( envelopeAmp <= eps ) return 0;

		return Math.log( envelopeAmp / eps ) / alpha;

	}

	if ( Math.abs( zeta - 1 ) <= CRITICAL_ZETA_EPS ) {

		// Critically damped: y(t) = exp(-wn * t) * (y0 + b * t)
		const b = v0 + wn * y0;
		const evalAbs = ( t ) => Math.abs( Math.exp( - wn * t ) * ( y0 + b * t ) );

		// At most one interior extremum at tPeak = v0 / ( wn * b )
		const tPeak = Math.abs( b ) > 1e-12 ? Math.max( 0, v0 / ( wn * b ) ) : 0;

		if ( Math.abs( y0 ) <= eps && evalAbs( tPeak ) <= eps ) return 0;

		let lo = tPeak;
		let hi = tPeak + 1 / wn;

		while ( evalAbs( hi ) > eps && hi < 1e6 ) {

			hi *= 2;

		}

		for ( let i = 0; i < 52; i ++ ) {

			const mid = 0.5 * ( lo + hi );

			if ( evalAbs( mid ) > eps ) {

				lo = mid;

			} else {

				hi = mid;

			}

		}

		return hi;

	}

	// Overdamped: y(t) = c1 * exp(r1 * t) + c2 * exp(r2 * t), r2 < r1 < 0
	const gamma = wn * Math.sqrt( zeta * zeta - 1 );
	const r2 = - ( zeta * wn + gamma );
	const r1 = ( wn * wn ) / r2;
	const invDiff = 1 / ( r1 - r2 );
	const c1 = ( v0 - r2 * y0 ) * invDiff;
	const c2 = y0 - c1;

	const evalAbs = ( t ) => Math.abs( c1 * Math.exp( r1 * t ) + c2 * Math.exp( r2 * t ) );

	// At most one interior extremum where c1 * r1 * exp(r1 t) + c2 * r2 * exp(r2 t) = 0
	let tPeak = 0;

	if ( Math.abs( c1 * r1 ) > 1e-15 ) {

		const ratio = - ( c2 * r2 ) / ( c1 * r1 );

		if ( ratio > 1 ) {

			tPeak = Math.log( ratio ) / ( r1 - r2 );

		}

	}

	if ( Math.abs( y0 ) <= eps && evalAbs( tPeak ) <= eps ) return 0;

	const sumMag = Math.abs( c1 ) + Math.abs( c2 );
	let lo = tPeak;
	let hi = Math.max(
		tPeak + 1 / Math.abs( r1 ),
		sumMag > eps ? Math.log( sumMag / eps ) / Math.abs( r1 ) : tPeak + 1 / Math.abs( r1 )
	);

	while ( evalAbs( hi ) > eps && hi < 1e6 ) {

		hi *= 2;

	}

	for ( let i = 0; i < 52; i ++ ) {

		const mid = 0.5 * ( lo + hi );

		if ( evalAbs( mid ) > eps ) {

			lo = mid;

		} else {

			hi = mid;

		}

	}

	return hi;

}

// ---------------------------------------------------------------------------
// KeyframeTrackBuilder helpers
// ---------------------------------------------------------------------------

function _detectValueKind( value ) {

	if ( typeof value === 'number' ) return 'number';
	if ( value && value.isVector3 ) return 'vector3';
	if ( value && value.isVector2 ) return 'vector2';
	if ( value && value.isColor ) return 'color';
	if ( Array.isArray( value ) && value.length > 0 ) return 'array';

	throw new Error( 'KeyframeTrackBuilder: Unsupported value type. Expected number, Vector2, Vector3, Color, or numeric Array.' );

}

function _cloneValue( kind, value ) {

	if ( kind === 'number' ) return value;
	if ( kind === 'vector3' || kind === 'vector2' || kind === 'color' ) return value.clone();
	return value.slice();

}

function _valueStride( kind, sampleValue ) {

	if ( kind === 'number' ) return 1;
	if ( kind === 'vector2' ) return 2;
	if ( kind === 'vector3' || kind === 'color' ) return 3;
	return sampleValue.length;

}

function _copyValueToTarget( kind, src, target ) {

	if ( kind === 'number' ) return src;

	if ( kind === 'vector3' ) {

		const out = target || new Vector3();
		return out.copy( src );

	}

	if ( kind === 'vector2' ) {

		const out = target || new Vector2();
		return out.copy( src );

	}

	if ( kind === 'color' ) {

		const out = target || new Color();
		return out.copy( src );

	}

	const n = src.length;
	const out = target || new Array( n );

	for ( let i = 0; i < n; i ++ ) {

		out[ i ] = src[ i ];

	}

	return out;

}

function _lerpValue( kind, v0, v1, alpha, target ) {

	if ( kind === 'number' ) {

		return v0 + ( v1 - v0 ) * alpha;

	}

	if ( kind === 'vector3' ) {

		const out = target || new Vector3();
		return out.set(
			v0.x + ( v1.x - v0.x ) * alpha,
			v0.y + ( v1.y - v0.y ) * alpha,
			v0.z + ( v1.z - v0.z ) * alpha
		);

	}

	if ( kind === 'vector2' ) {

		const out = target || new Vector2();
		return out.set(
			v0.x + ( v1.x - v0.x ) * alpha,
			v0.y + ( v1.y - v0.y ) * alpha
		);

	}

	if ( kind === 'color' ) {

		const out = target || new Color();
		return out.setRGB(
			v0.r + ( v1.r - v0.r ) * alpha,
			v0.g + ( v1.g - v0.g ) * alpha,
			v0.b + ( v1.b - v0.b ) * alpha
		);

	}

	const n = v0.length;
	const out = target || new Array( n );

	for ( let i = 0; i < n; i ++ ) {

		out[ i ] = v0[ i ] + ( v1[ i ] - v0[ i ] ) * alpha;

	}

	return out;

}

function _writeValueFlat( kind, value, outArray, offset ) {

	if ( kind === 'number' ) {

		outArray[ offset ] = value;

	} else if ( kind === 'vector2' ) {

		outArray[ offset ] = value.x;
		outArray[ offset + 1 ] = value.y;

	} else if ( kind === 'vector3' ) {

		outArray[ offset ] = value.x;
		outArray[ offset + 1 ] = value.y;
		outArray[ offset + 2 ] = value.z;

	} else if ( kind === 'color' ) {

		outArray[ offset ] = value.r;
		outArray[ offset + 1 ] = value.g;
		outArray[ offset + 2 ] = value.b;

	} else {

		for ( let i = 0; i < value.length; i ++ ) {

			outArray[ offset + i ] = value[ i ];

		}

	}

}

/**
 * Fluent builder for multi-segment procedural keyframe tracks with per-segment
 * 12-Principles easings, explicit holds, pure-time evaluation, and export to
 * Three.js {@link NumberKeyframeTrack} / {@link VectorKeyframeTrack} / {@link ColorKeyframeTrack}
 * or {@link Sequencer}-compatible keyframe arrays.
 *
 * @three_import import { KeyframeTrackBuilder } from 'three/addons/animation/MotionCurves.js';
 */
class KeyframeTrackBuilder {

	/**
	 * Constructs a new fluent keyframe track builder.
	 *
	 * @param {Object} [options={}] - Builder configuration.
	 * @param {number} [options.fps=30] - Default sampling framerate used by {@link KeyframeTrackBuilder#toKeyframeTrack} and {@link KeyframeTrackBuilder#toSequencerKeyframes}.
	 * @param {(string|Function)} [options.defaultEasing='linear'] - Fallback easing curve when omitted on {@link KeyframeTrackBuilder#add}.
	 */
	constructor( options = {} ) {

		/**
		 * Default sampling framerate in frames per second.
		 *
		 * @type {number}
		 * @default 30
		 */
		this.fps = Math.max( 1, options.fps ?? 30 );

		/**
		 * Default easing curve name or function when none is specified on a keyframe.
		 *
		 * @type {(string|Function)}
		 * @default 'linear'
		 */
		this.defaultEasing = options.defaultEasing ?? 'linear';

		this._keys = [];
		this._sorted = true;
		this._kind = null;
		this._stride = 0;
		this._orderCounter = 0;

	}

	/**
	 * Number of registered keyframes.
	 *
	 * @type {number}
	 * @readonly
	 */
	get length() {

		return this._keys.length;

	}

	/**
	 * Total time span from first keyframe to last keyframe in seconds.
	 *
	 * @type {number}
	 * @readonly
	 */
	get duration() {

		if ( this._keys.length < 2 ) return 0;

		this._ensureSorted();
		return this._keys[ this._keys.length - 1 ].time - this._keys[ 0 ].time;

	}

	/**
	 * Appends a keyframe at `time` with `value` and optional incoming transition `easing`.
	 *
	 * Easing specified on a keyframe controls the transition arriving into that keyframe
	 * from the preceding keyframe (or outgoing from the first keyframe when the second
	 * keyframe omits an explicit easing).
	 *
	 * @param {number} time - Keyframe timestamp in seconds.
	 * @param {(number|Vector2|Vector3|Color|Array<number>)} value - Keyframe value.
	 * @param {(string|Function)} [easing] - Optional named {@link EASINGS} curve or custom easing function.
	 * @return {KeyframeTrackBuilder} A reference to this instance.
	 */
	add( time, value, easing ) {

		if ( ! Number.isFinite( time ) ) {

			throw new Error( `KeyframeTrackBuilder: Invalid keyframe time (${ time }).` );

		}

		const kind = _detectValueKind( value );

		if ( this._kind === null ) {

			this._kind = kind;
			this._stride = _valueStride( kind, value );

		} else if ( this._kind !== kind ) {

			throw new Error( `KeyframeTrackBuilder: Inconsistent value types ("${ kind }" vs "${ this._kind }").` );

		} else if ( kind === 'array' && value.length !== this._stride ) {

			throw new Error( `KeyframeTrackBuilder: Inconsistent array stride (${ value.length } vs ${ this._stride }).` );

		}

		const explicitEasing = easing !== undefined && easing !== null;
		const easingFn = explicitEasing ? _resolveEasing( easing ) : null;
		const easingName = typeof easing === 'string' ? easing : null;

		const keys = this._keys;

		if ( keys.length > 0 && time < keys[ keys.length - 1 ].time ) {

			this._sorted = false;

		}

		keys.push( {
			time,
			value: _cloneValue( kind, value ),
			easingFn,
			easingName,
			explicitEasing,
			order: this._orderCounter ++
		} );

		return this;

	}

	/**
	 * Holds the latest keyframe's value constant until `time` seconds.
	 *
	 * @param {number} time - Timeline timestamp in seconds until which the current value is held.
	 * @return {KeyframeTrackBuilder} A reference to this instance.
	 */
	hold( time ) {

		if ( this._keys.length === 0 ) {

			throw new Error( 'KeyframeTrackBuilder: hold() requires at least one preceding keyframe.' );

		}

		if ( ! Number.isFinite( time ) ) {

			throw new Error( `KeyframeTrackBuilder: Invalid hold time (${ time }).` );

		}

		this._ensureSorted();
		const last = this._keys[ this._keys.length - 1 ];

		if ( time <= last.time ) {

			return this;

		}

		this._keys.push( {
			time,
			value: _cloneValue( this._kind, last.value ),
			easingFn: EASINGS.linear,
			easingName: 'linear',
			explicitEasing: true,
			order: this._orderCounter ++
		} );

		return this;

	}

	/**
	 * Clears all registered keyframes and resets value typing.
	 *
	 * @return {KeyframeTrackBuilder} A reference to this instance.
	 */
	clear() {

		this._keys.length = 0;
		this._sorted = true;
		this._kind = null;
		this._stride = 0;
		this._orderCounter = 0;
		return this;

	}

	_ensureSorted() {

		if ( ! this._sorted ) {

			this._keys.sort( ( a, b ) => ( a.time - b.time ) || ( a.order - b.order ) );
			this._sorted = true;

		}

	}

	_resolveSegmentEasingFn( i0 ) {

		const k0 = this._keys[ i0 ];
		const k1 = this._keys[ i0 + 1 ];

		if ( k1.explicitEasing ) return k1.easingFn;
		if ( i0 === 0 && k0.explicitEasing ) return k0.easingFn;

		return _resolveEasing( this.defaultEasing );

	}

	_hasNonLinearSegment() {

		const count = this._keys.length;

		for ( let i = 0; i < count - 1; i ++ ) {

			if ( this._resolveSegmentEasingFn( i ) !== EASINGS.linear ) {

				return true;

			}

		}

		return false;

	}

	_buildSampleTimes( fps ) {

		this._ensureSorted();
		const keys = this._keys;
		const n = keys.length;

		if ( n === 0 ) return [];
		if ( n === 1 ) return [ keys[ 0 ].time ];

		const tStart = keys[ 0 ].time;
		const tEnd = keys[ n - 1 ].time;
		const duration = tEnd - tStart;

		if ( duration <= 0 ) return [ tStart ];

		const step = 1 / fps;
		const numSteps = Math.max( 1, Math.ceil( duration * fps - 1e-9 ) );
		const rawTimes = [];

		for ( let i = 0; i <= numSteps; i ++ ) {

			const t = i === numSteps ? tEnd : Math.min( tEnd, tStart + i * step );
			rawTimes.push( t );

		}

		// Merge exact interior keyframe timestamps so corners and holds are never clipped
		for ( let k = 1; k < n - 1; k ++ ) {

			rawTimes.push( keys[ k ].time );

		}

		rawTimes.sort( ( a, b ) => a - b );

		const unique = [ rawTimes[ 0 ] ];

		for ( let i = 1; i < rawTimes.length; i ++ ) {

			if ( rawTimes[ i ] - unique[ unique.length - 1 ] > 1e-9 ) {

				unique.push( rawTimes[ i ] );

			}

		}

		// Ensure exact final endpoint
		unique[ unique.length - 1 ] = tEnd;

		return unique;

	}

	/**
	 * Deterministically evaluates the track at `time` seconds.
	 *
	 * Pass an optional `target` (`Vector2`, `Vector3`, `Color`, or `Array`) for
	 * zero-allocation hot-path evaluation.
	 *
	 * @param {number} time - Timeline timestamp in seconds.
	 * @param {?(Vector2|Vector3|Color|Array<number>)} [target=null] - Optional output object for non-scalar tracks.
	 * @return {(number|Vector2|Vector3|Color|Array<number>)} Evaluated track value.
	 */
	evaluate( time, target = null ) {

		const keys = this._keys;
		const count = keys.length;

		if ( count === 0 ) return 0;

		this._ensureSorted();

		const kind = this._kind;

		if ( count === 1 || time <= keys[ 0 ].time ) {

			return _copyValueToTarget( kind, keys[ 0 ].value, target );

		}

		const lastIdx = count - 1;

		if ( time >= keys[ lastIdx ].time ) {

			return _copyValueToTarget( kind, keys[ lastIdx ].value, target );

		}

		// Binary search for largest index i such that keys[ i ].time <= time
		let lo = 0;
		let hi = lastIdx;

		while ( lo + 1 < hi ) {

			const mid = ( lo + hi ) >>> 1;

			if ( keys[ mid ].time <= time ) {

				lo = mid;

			} else {

				hi = mid;

			}

		}

		const k0 = keys[ lo ];
		const k1 = keys[ lo + 1 ];
		const dt = k1.time - k0.time;

		if ( dt <= 0 ) {

			return _copyValueToTarget( kind, k1.value, target );

		}

		const u = ( time - k0.time ) / dt;
		const easingFn = this._resolveSegmentEasingFn( lo );
		const alpha = easingFn( u );

		return _lerpValue( kind, k0.value, k1.value, alpha, target );

	}

	/**
	 * Samples the track cleanly at `fps` and exports a Three.js {@link NumberKeyframeTrack},
	 * {@link VectorKeyframeTrack}, or {@link ColorKeyframeTrack}.
	 *
	 * @param {string} propertyName - Target Three.js property binding path (e.g. `'mesh.position'`, `'mesh.material.opacity'`).
	 * @param {(Object|number)} [options={}] - Export options `{ fps }` or numeric `fps` override.
	 * @return {(NumberKeyframeTrack|VectorKeyframeTrack|ColorKeyframeTrack)} Constructed Three.js keyframe track.
	 */
	toKeyframeTrack( propertyName, options = {} ) {

		if ( this._keys.length === 0 ) {

			throw new Error( 'KeyframeTrackBuilder: Cannot export an empty track.' );

		}

		const fps = typeof options === 'number'
			? Math.max( 1, options )
			: Math.max( 1, options.fps ?? this.fps );

		const sampleTimes = this._buildSampleTimes( fps );
		const sampleCount = sampleTimes.length;
		const kind = this._kind;
		const stride = this._stride;
		const values = new Array( sampleCount * stride );

		let scratch = null;

		if ( kind === 'vector3' ) scratch = new Vector3();
		else if ( kind === 'vector2' ) scratch = new Vector2();
		else if ( kind === 'color' ) scratch = new Color();
		else if ( kind === 'array' ) scratch = new Array( stride );

		for ( let i = 0; i < sampleCount; i ++ ) {

			const val = this.evaluate( sampleTimes[ i ], scratch );
			_writeValueFlat( kind, val, values, i * stride );

		}

		if ( kind === 'number' ) {

			return new NumberKeyframeTrack( propertyName, sampleTimes, values );

		}

		if ( kind === 'color' ) {

			return new ColorKeyframeTrack( propertyName, sampleTimes, values );

		}

		return new VectorKeyframeTrack( propertyName, sampleTimes, values );

	}

	/**
	 * Exports an array of `{ time, value }` keyframe objects ready to pass directly
	 * into {@link Sequencer#addPropertyTrack}.
	 *
	 * Automatically resamples at `fps` when non-linear easings are present (or when
	 * `fps` / `resample: true` is specified) so `Sequencer` reproduces custom motion
	 * curves faithfully.
	 *
	 * @param {(Object|number)} [options={}] - Export options `{ fps, resample }` or numeric `fps` override.
	 * @return {Array<{time: number, value: (number|Vector2|Vector3|Color|Array<number>)}>} Sequencer keyframes.
	 */
	toSequencerKeyframes( options = {} ) {

		if ( this._keys.length === 0 ) return [];

		this._ensureSorted();

		const explicitFps = typeof options === 'number' ? options : options.fps;
		const forceResample = typeof options === 'object' && options !== null && options.resample === true;
		const shouldResample = explicitFps !== undefined || forceResample || this._hasNonLinearSegment();

		if ( ! shouldResample ) {

			const out = new Array( this._keys.length );

			for ( let i = 0; i < this._keys.length; i ++ ) {

				const kf = this._keys[ i ];
				out[ i ] = {
					time: kf.time,
					value: _cloneValue( this._kind, kf.value )
				};

			}

			return out;

		}

		const fps = Math.max( 1, explicitFps ?? this.fps );
		const sampleTimes = this._buildSampleTimes( fps );
		const out = new Array( sampleTimes.length );

		for ( let i = 0; i < sampleTimes.length; i ++ ) {

			const t = sampleTimes[ i ];
			out[ i ] = {
				time: t,
				value: this.evaluate( t )
			};

		}

		return out;

	}

}

export {
	EASINGS,
	evaluateEasing,
	createSteppedEasing,
	springEvaluate,
	springVelocity,
	springSettleTime,
	KeyframeTrackBuilder
};
