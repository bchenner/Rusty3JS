/**
 * Analytical cinema speed-ramping, bullet-time slow-motion, hyperlapse, and
 * freeze-frame time remapper for deterministic offline rendering.
 *
 * Uses exact closed-form polynomial integration for `'step'`, `'linear'`, and cubic
 * Hermite `'smooth'` speed curves with precomputed prefix integrals, guaranteeing:
 * - Zero accumulated integration drift
 * - `O(log N)` random-access time and velocity evaluation
 * - 100% bit-for-bit determinism across out-of-order frame chunks and sub-frame samples
 * - Strict monotonicity (`sceneTime >= 0` when all speeds `>= 0`) with zero overshoot
 *
 * @module TimeRemapper
 */

const VALID_CURVES = Object.freeze( [ 'linear', 'smooth', 'step' ] );

const CURVE_LINEAR = 0;
const CURVE_SMOOTH = 1;
const CURVE_STEP = 2;

/**
 * Normalizes a curve mode string to its internal enum code.
 *
 * @private
 * @param {string|undefined} curve - Curve name (`'linear'`, `'smooth'`, `'step'`).
 * @return {number} Internal curve code.
 */
function _curveToCode( curve ) {

	if ( curve === undefined || curve === 'linear' ) return CURVE_LINEAR;
	if ( curve === 'smooth' ) return CURVE_SMOOTH;
	if ( curve === 'step' ) return CURVE_STEP;

	throw new Error( `TimeRemapper: Unknown curve "${ curve }". Expected one of: ${ VALID_CURVES.join( ', ' ) }.` );

}

/**
 * Converts an internal curve code back to its canonical string name.
 *
 * @private
 * @param {number} code - Internal curve code.
 * @return {string} Curve name.
 */
function _codeToCurve( code ) {

	if ( code === CURVE_SMOOTH ) return 'smooth';
	if ( code === CURVE_STEP ) return 'step';
	return 'linear';

}

/**
 * Binary searches sorted `times` for the largest index `i` satisfying `times[ i ] <= t`.
 * Precondition: `times[ 0 ] <= t < times[ times.length - 1 ]`.
 * Guarantees `times[ i + 1 ] > times[ i ]`.
 *
 * @private
 * @param {Float64Array} times - Sorted keyframe render times.
 * @param {number} t - Query render time.
 * @return {number} Active segment start index.
 */
function _findSegmentIndex( times, t ) {

	let lo = 0;
	let hi = times.length - 1;

	while ( lo + 1 < hi ) {

		const mid = ( lo + hi ) >>> 1;

		if ( times[ mid ] <= t ) {

			lo = mid;

		} else {

			hi = mid;

		}

	}

	return lo;

}

/**
 * Evaluates the exact closed-form integral of a single speed segment over normalized `u in [0, 1]`.
 *
 * - `'step'`:   `v(u) = s0`                               -> `dt * s0 * u`
 * - `'linear'`: `v(u) = s0 + (s1 - s0) * u`               -> `dt * ( s0 * u + 0.5 * (s1 - s0) * u^2 )`
 * - `'smooth'`: `v(u) = s0 + (s1 - s0) * (3u^2 - 2u^3)`   -> `dt * ( s0 * u + (s1 - s0) * (u^3 - 0.5 * u^4) )`
 *
 * @private
 * @param {number} dt - Segment duration `t1 - t0` in render seconds.
 * @param {number} s0 - Speed at segment start.
 * @param {number} s1 - Speed at segment end.
 * @param {number} curveCode - Internal curve code.
 * @param {number} u - Normalized position in `[0, 1]`.
 * @return {number} Exact integrated scene seconds over `[t0, t0 + u * dt]`.
 */
function _integrateSegment( dt, s0, s1, curveCode, u ) {

	if ( dt <= 0 || u <= 0 ) return 0;

	if ( curveCode === CURVE_STEP ) {

		return dt * s0 * u;

	}

	const ds = s1 - s0;

	if ( curveCode === CURVE_SMOOTH ) {

		const u2 = u * u;
		const u3 = u2 * u;
		const u4 = u3 * u;
		return dt * ( s0 * u + ds * ( u3 - 0.5 * u4 ) );

	}

	// CURVE_LINEAR
	return dt * ( s0 * u + 0.5 * ds * u * u );

}

/**
 * Evaluates instantaneous playback speed along a single segment at normalized `u in [0, 1]`.
 *
 * @private
 * @param {number} s0 - Speed at segment start.
 * @param {number} s1 - Speed at segment end.
 * @param {number} curveCode - Internal curve code.
 * @param {number} u - Normalized position in `[0, 1]`.
 * @return {number} Instantaneous speed `d(sceneTime)/d(renderTime)`.
 */
function _evaluateSegmentSpeed( s0, s1, curveCode, u ) {

	if ( curveCode === CURVE_STEP ) return s0;

	const ds = s1 - s0;

	if ( curveCode === CURVE_SMOOTH ) {

		return s0 + ds * ( u * u * ( 3 - 2 * u ) );

	}

	return s0 + ds * u;

}

/**
 * Analytical cinema speed-ramp, bullet-time slow-motion, hyperlapse, and freeze-frame
 * time remapper mapping output `renderTime` to exact integrated `sceneTime`.
 *
 * @three_import import { TimeRemapper } from 'three/addons/animation/TimeRemapper.js';
 */
class TimeRemapper {

	/**
	 * Constructs a new `TimeRemapper` from speed keyframes.
	 *
	 * Each keyframe has the shape `{ renderTime: number, speed: number, curve?: 'linear' | 'smooth' | 'step' }`,
	 * where `curve` defines the speed interpolation from that keyframe to the next keyframe.
	 * When `keyframes` is empty, defaults to a constant `1.0x` playback rate.
	 *
	 * @param {Array<Object>} [keyframes=[]] - Array of speed keyframes.
	 */
	constructor( keyframes = [] ) {

		if ( ! Array.isArray( keyframes ) ) {

			throw new Error( 'TimeRemapper: Expected keyframes to be an array.' );

		}

		/**
		 * Type-check flag.
		 *
		 * @type {boolean}
		 * @readonly
		 */
		this.isTimeRemapper = true;

		const rawList = keyframes.length > 0
			? keyframes
			: [ { renderTime: 0, speed: 1.0, curve: 'linear' } ];

		// Validate and copy while preserving input order for identical renderTime ties
		const normalized = new Array( rawList.length );

		for ( let i = 0; i < rawList.length; i ++ ) {

			const kf = rawList[ i ];

			if ( ! kf || typeof kf !== 'object' ) {

				throw new Error( `TimeRemapper: Keyframe at index ${ i } must be an object.` );

			}

			if ( ! Number.isFinite( kf.renderTime ) ) {

				throw new Error( `TimeRemapper: Keyframe at index ${ i } has invalid renderTime (${ kf.renderTime }).` );

			}

			if ( ! Number.isFinite( kf.speed ) ) {

				throw new Error( `TimeRemapper: Keyframe at index ${ i } has invalid speed (${ kf.speed }).` );

			}

			const curveCode = _curveToCode( kf.curve );

			normalized[ i ] = {
				renderTime: kf.renderTime,
				speed: kf.speed,
				curve: _codeToCurve( curveCode ),
				_curveCode: curveCode,
				_order: i
			};

		}

		normalized.sort( ( a, b ) => ( a.renderTime - b.renderTime ) || ( a._order - b._order ) );

		const n = normalized.length;
		const times = new Float64Array( n );
		const speeds = new Float64Array( n );
		const curves = new Uint8Array( n );
		const cumTime = new Float64Array( n );
		const publicKeyframes = new Array( n );

		for ( let i = 0; i < n; i ++ ) {

			const item = normalized[ i ];
			times[ i ] = item.renderTime;
			speeds[ i ] = item.speed;
			curves[ i ] = item._curveCode;
			publicKeyframes[ i ] = {
				renderTime: item.renderTime,
				speed: item.speed,
				curve: item.curve
			};

		}

		cumTime[ 0 ] = 0;

		for ( let i = 0; i < n - 1; i ++ ) {

			const dt = times[ i + 1 ] - times[ i ];
			cumTime[ i + 1 ] = cumTime[ i ] + _integrateSegment( dt, speeds[ i ], speeds[ i + 1 ], curves[ i ], 1 );

		}

		/**
		 * Sorted normalized keyframe list.
		 *
		 * @type {Array<Object>}
		 */
		this.keyframes = publicKeyframes;

		this._times = times;
		this._speeds = speeds;
		this._curves = curves;
		this._cumTime = cumTime;
		this._originOffset = 0;
		this._originOffset = this._evaluateRawIntegral( 0 );

	}

	/**
	 * Creates a `TimeRemapper` from intuitive high-level speed segments relative to a baseline
	 * `1.0x` playback rate (e.g. bullet-time slow-mo, freeze-frames, and hyperlapse windows).
	 *
	 * Each segment `{ start, end, speed, ease = 0.15 }` transitions smoothly into `speed`
	 * over `ease` seconds inside `[start, end]`, holds `speed`, and eases back to baseline
	 * at `end` (or transitions cleanly into an immediately adjacent segment when `seg.end === next.start`).
	 * Setting `ease = 0` produces a razor-sharp instantaneous jump (ideal for hard freeze-frames!).
	 *
	 * @param {Array<Object>} [segments=[]] - Segment list `{ start, end, speed, ease=0.15, easeIn?, easeOut?, curve='smooth' }`.
	 * @param {Object} [options={}] - Optional factory settings.
	 * @param {number} [options.baseSpeed=1.0] - Baseline playback speed outside segments.
	 * @param {string} [options.curve='smooth'] - Default easing curve (`'smooth'` or `'linear'`).
	 * @return {TimeRemapper} Configured time remapper.
	 */
	static fromSegments( segments = [], options = {} ) {

		if ( ! Array.isArray( segments ) ) {

			throw new Error( 'TimeRemapper.fromSegments: Expected segments to be an array.' );

		}

		const baseSpeed = options.baseSpeed !== undefined ? options.baseSpeed : 1.0;

		if ( ! Number.isFinite( baseSpeed ) ) {

			throw new Error( `TimeRemapper.fromSegments: Invalid baseSpeed (${ baseSpeed }).` );

		}

		const defaultCurve = options.curve !== undefined ? options.curve : 'smooth';
		_curveToCode( defaultCurve );

		if ( segments.length === 0 ) {

			return new TimeRemapper( [ { renderTime: 0, speed: baseSpeed, curve: 'linear' } ] );

		}

		const sorted = segments.map( ( seg, idx ) => {

			if ( ! seg || typeof seg !== 'object' ) {

				throw new Error( `TimeRemapper.fromSegments: Segment at index ${ idx } must be an object.` );

			}

			if ( ! Number.isFinite( seg.start ) || ! Number.isFinite( seg.end ) || seg.end < seg.start ) {

				throw new Error( `TimeRemapper.fromSegments: Segment at index ${ idx } has invalid range [${ seg.start }, ${ seg.end }].` );

			}

			if ( ! Number.isFinite( seg.speed ) ) {

				throw new Error( `TimeRemapper.fromSegments: Segment at index ${ idx } has invalid speed (${ seg.speed }).` );

			}

			return {
				start: seg.start,
				end: seg.end,
				speed: seg.speed,
				ease: seg.ease !== undefined ? seg.ease : 0.15,
				easeIn: seg.easeIn,
				easeOut: seg.easeOut,
				curve: seg.curve !== undefined ? seg.curve : defaultCurve,
				_order: idx
			};

		} ).filter( ( seg ) => seg.end > seg.start );

		sorted.sort( ( a, b ) => ( a.start - b.start ) || ( a._order - b._order ) );

		if ( sorted.length === 0 ) {

			return new TimeRemapper( [ { renderTime: 0, speed: baseSpeed, curve: 'linear' } ] );

		}

		const keyframes = [];
		let currentSpeed = baseSpeed;
		let cursorTime = - Infinity;

		const pushKf = ( renderTime, speed, curve ) => {

			if ( keyframes.length > 0 ) {

				const prev = keyframes[ keyframes.length - 1 ];

				if ( Math.abs( prev.renderTime - renderTime ) <= 1e-12 && prev.speed === speed ) {

					prev.curve = curve;
					return;

				}

			}

			keyframes.push( { renderTime, speed, curve } );

		};

		if ( sorted[ 0 ].start > 0 ) {

			pushKf( 0, baseSpeed, 'linear' );

		}

		for ( let i = 0; i < sorted.length; i ++ ) {

			const seg = sorted[ i ];
			const segStart = Math.max( seg.start, cursorTime );
			const segEnd = seg.end;

			if ( segEnd <= segStart ) continue;

			const segLen = segEnd - segStart;
			const nextSeg = i + 1 < sorted.length ? sorted[ i + 1 ] : null;
			const touchesNext = nextSeg !== null && Math.abs( nextSeg.start - segEnd ) <= 1e-9;

			const rawEaseIn = Math.max( 0, seg.easeIn !== undefined ? seg.easeIn : seg.ease );
			const rawEaseOut = touchesNext ? 0 : Math.max( 0, seg.easeOut !== undefined ? seg.easeOut : seg.ease );

			let easeIn = rawEaseIn;
			let easeOut = rawEaseOut;

			if ( easeIn + easeOut > segLen ) {

				const scale = segLen / ( easeIn + easeOut );
				easeIn *= scale;
				easeOut *= scale;

			}

			const rampCurve = seg.curve;
			const holdStart = segStart + easeIn;

			// Entry transition into seg.speed
			if ( easeIn > 0 ) {

				pushKf( segStart, currentSpeed, rampCurve );
				pushKf( holdStart, seg.speed, 'linear' );

			} else if ( keyframes.length === 0 && segStart === 0 ) {

				pushKf( 0, seg.speed, 'linear' );

			} else {

				if ( currentSpeed !== seg.speed ) {

					pushKf( segStart, currentSpeed, 'step' );

				}

				pushKf( segStart, seg.speed, 'linear' );

			}

			// Exit transition out of seg.speed
			if ( easeOut > 0 ) {

				const holdEnd = Math.max( holdStart, segEnd - easeOut );
				pushKf( holdEnd, seg.speed, rampCurve );
				pushKf( segEnd, baseSpeed, 'linear' );
				currentSpeed = baseSpeed;

			} else if ( touchesNext ) {

				currentSpeed = seg.speed;

			} else {

				if ( seg.speed !== baseSpeed ) {

					pushKf( segEnd, seg.speed, 'step' );

				}

				pushKf( segEnd, baseSpeed, 'linear' );
				currentSpeed = baseSpeed;

			}

			cursorTime = segEnd;

		}

		return new TimeRemapper( keyframes );

	}

	/**
	 * Deserializes a `TimeRemapper` from a plain JSON object or JSON string created by {@link TimeRemapper#toJSON}.
	 *
	 * @param {string|Object} data - Serialized remapper JSON string or object.
	 * @return {TimeRemapper} Restored `TimeRemapper` instance.
	 */
	static fromJSON( data ) {

		let parsed = data;

		if ( typeof data === 'string' ) {

			parsed = JSON.parse( data );

		}

		if ( ! parsed || typeof parsed !== 'object' || ! Array.isArray( parsed.keyframes ) ) {

			throw new Error( 'TimeRemapper.fromJSON: Invalid serialized TimeRemapper data.' );

		}

		return new TimeRemapper( parsed.keyframes );

	}

	/**
	 * Evaluates the exact indefinite integral relative to `this._times[ 0 ]`.
	 *
	 * @private
	 * @param {number} renderTime - Render timeline timestamp in seconds.
	 * @return {number} Unshifted integrated scene time in seconds.
	 */
	_evaluateRawIntegral( renderTime ) {

		const times = this._times;
		const speeds = this._speeds;
		const curves = this._curves;
		const cumTime = this._cumTime;
		const n = times.length;
		const last = n - 1;

		if ( renderTime <= times[ 0 ] ) {

			return speeds[ 0 ] * ( renderTime - times[ 0 ] );

		}

		if ( renderTime >= times[ last ] ) {

			return cumTime[ last ] + speeds[ last ] * ( renderTime - times[ last ] );

		}

		const idx = _findSegmentIndex( times, renderTime );
		const t0 = times[ idx ];
		const dt = times[ idx + 1 ] - t0;
		const u = ( renderTime - t0 ) / dt;

		return cumTime[ idx ] + _integrateSegment( dt, speeds[ idx ], speeds[ idx + 1 ], curves[ idx ], u );

	}

	/**
	 * Evaluates the exact analytically integrated scene/animation time in seconds
	 * corresponding to `renderTime` (`sceneTime(0) === 0`, guaranteed `>= 0` for `renderTime >= 0`
	 * whenever all keyframe speeds are `>= 0`).
	 *
	 * @param {number} renderTime - Output render timeline timestamp in seconds.
	 * @return {number} Exact scene/animation time in seconds.
	 */
	evaluateTime( renderTime ) {

		const t = Number.isFinite( renderTime ) ? renderTime : 0;
		const result = this._evaluateRawIntegral( t ) - this._originOffset;
		return result === 0 ? 0 : result;

	}

	/**
	 * Evaluates the exact instantaneous playback rate `d(sceneTime)/d(renderTime)` at `renderTime`.
	 * Useful for scaling `OfflineAccumulator` effective motion-blur shutter or audio pitch.
	 *
	 * @param {number} renderTime - Output render timeline timestamp in seconds.
	 * @return {number} Instantaneous playback speed multiplier.
	 */
	evaluateSpeed( renderTime ) {

		const t = Number.isFinite( renderTime ) ? renderTime : 0;
		const times = this._times;
		const speeds = this._speeds;
		const curves = this._curves;
		const last = times.length - 1;

		if ( t < times[ 0 ] ) {

			return speeds[ 0 ];

		}

		if ( t >= times[ last ] ) {

			return speeds[ last ];

		}

		const idx = _findSegmentIndex( times, t );
		const t0 = times[ idx ];
		const dt = times[ idx + 1 ] - t0;
		const u = ( t - t0 ) / dt;

		return _evaluateSegmentSpeed( speeds[ idx ], speeds[ idx + 1 ], curves[ idx ], u );

	}

	/**
	 * Evaluates scene start/end bounds and exact average speed across a render interval
	 * `[startRenderTime, endRenderTime]`.
	 *
	 * @param {number} startRenderTime - Interval start in render seconds.
	 * @param {number} endRenderTime - Interval end in render seconds.
	 * @return {{sceneStart: number, sceneEnd: number, averageSpeed: number}} Interval summary.
	 */
	evaluateRange( startRenderTime, endRenderTime ) {

		const sceneStart = this.evaluateTime( startRenderTime );
		const sceneEnd = this.evaluateTime( endRenderTime );
		const dt = endRenderTime - startRenderTime;
		const averageSpeed = Math.abs( dt ) > 1e-12
			? ( sceneEnd - sceneStart ) / dt
			: this.evaluateSpeed( startRenderTime );

		return {
			sceneStart,
			sceneEnd,
			averageSpeed: averageSpeed === 0 ? 0 : averageSpeed
		};

	}

	/**
	 * Computes the total scene duration (in seconds) traversed over `[0, totalRenderDuration]`.
	 *
	 * @param {number} totalRenderDuration - Total output render duration in seconds.
	 * @return {number} Total scene seconds covered.
	 */
	getTotalSceneDuration( totalRenderDuration ) {

		return this.evaluateTime( totalRenderDuration );

	}

	/**
	 * Serializes this `TimeRemapper` into a compact JSON-compatible descriptor.
	 *
	 * @return {Object} Plain JSON-serializable descriptor `{ version, keyframes }`.
	 */
	toJSON() {

		return {
			version: 1,
			keyframes: this.keyframes.map( ( kf ) => ( {
				renderTime: kf.renderTime,
				speed: kf.speed,
				curve: kf.curve
			} ) )
		};

	}

}

export { TimeRemapper };
