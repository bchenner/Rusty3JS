/**
 * 3D Cinema Spatial Audio & Doppler Stereo Mixer for Rusty3JS v0.8.0.
 *
 * Pro Tools / DaVinci Fairlight–style offline 3D soundstage renderer with pure-JS zero-dependency
 * kinematics, equal-power stereo panning, physically based distance attenuation, atmospheric
 * air-absorption low-pass filtering, acoustic Doppler pitch-shifting via cubic Hermite resampling,
 * and subtle Schroeder comb/allpass stereo room reverb:
 * - Imports ONLY from `./AudioTrackMuxer.js` and the WASM kernels (zero `'three'` imports).
 * - Exported {@link ATTENUATION_MODELS}, {@link computeSpatialGains}, and {@link mixSpatialAudioScene}.
 *
 * @module SpatialAudioMixer
 */

import { encodeWavBuffer } from './AudioTrackMuxer.js';
import { wasmMixSources } from '../wasm/RustyWasmCore.js';

const TWO_PI = Math.PI * 2;
const QUARTER_PI = Math.PI * 0.25;
const DEFAULT_SAMPLE_RATE = 44100;
const DEFAULT_SPEED_OF_SOUND = 343.0;
const CONTROL_BLOCK_SAMPLES = 64;
const BLOCK_FIELDS = 8; // numbers of a block, explained in `rust/rusty3js-wasm/smp/mixer.smp`

/**
 * Supported 3D distance attenuation models for {@link computeSpatialGains} and {@link mixSpatialAudioScene}.
 *
 * @constant
 * @type {Readonly<{ INVERSE: string, LINEAR: string, EXPONENTIAL: string }>}
 */
export const ATTENUATION_MODELS = Object.freeze( {
	INVERSE: 'INVERSE',
	LINEAR: 'LINEAR',
	EXPONENTIAL: 'EXPONENTIAL'
} );

/**
 * Clamps a numeric value to `[ min, max ]`.
 *
 * @private
 * @param {number} value - Input number.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( value, min, max ) {

	return value < min ? min : ( value > max ? max : value );

}

/**
 * Smooth C1 soft-knee mastering limiter staying linear below `threshold` and saturating via
 * `Math.tanh` strictly inside `( -ceiling, +ceiling )`.
 *
 * @private
 * @param {number} x - Input audio sample.
 * @param {number} [threshold=0.88] - Linear knee threshold.
 * @param {number} [ceiling=0.992] - Asymptotic peak ceiling (`< 1.0`).
 * @return {number} Soft-limited sample in `[ -ceiling, ceiling ]`.
 */
function _softLimit( x, threshold = 0.88, ceiling = 0.992 ) {

	if ( ! Number.isFinite( x ) ) return 0;

	const absX = x < 0 ? - x : x;
	if ( absX <= threshold ) return x;

	const headroom = ceiling - threshold;
	const limited = threshold + headroom * Math.tanh( ( absX - threshold ) / headroom );
	return x < 0 ? - limited : limited;

}

/**
 * Reads a 3D vector from either `[ x, y, z ]` / TypedArray or `{ x, y, z }` into a plain 3-tuple.
 *
 * @private
 * @param {any} input - Vector-like value.
 * @param {Array<number>} fallback - Default `[ x, y, z ]`.
 * @return {Array<number>} Plain `[ x, y, z ]` triple.
 */
function _readVec3( input, fallback ) {

	if ( Array.isArray( input ) || ArrayBuffer.isView( input ) ) {

		if ( input.length >= 3 ) {

			return [
				Number.isFinite( Number( input[ 0 ] ) ) ? Number( input[ 0 ] ) : fallback[ 0 ],
				Number.isFinite( Number( input[ 1 ] ) ) ? Number( input[ 1 ] ) : fallback[ 1 ],
				Number.isFinite( Number( input[ 2 ] ) ) ? Number( input[ 2 ] ) : fallback[ 2 ]
			];

		}

	} else if ( input && typeof input === 'object' ) {

		return [
			Number.isFinite( Number( input.x ) ) ? Number( input.x ) : fallback[ 0 ],
			Number.isFinite( Number( input.y ) ) ? Number( input.y ) : fallback[ 1 ],
			Number.isFinite( Number( input.z ) ) ? Number( input.z ) : fallback[ 2 ]
		];

	}

	return [ fallback[ 0 ], fallback[ 1 ], fallback[ 2 ] ];

}

/**
 * Normalizes a 3D vector safely, falling back to `fallback` when near-zero length.
 *
 * @private
 * @param {Array<number>} v - Input `[ x, y, z ]`.
 * @param {Array<number>} fallback - Unit fallback vector.
 * @return {Array<number>} Unit-length `[ x, y, z ]`.
 */
function _normalizeVec3( v, fallback ) {

	const len = Math.sqrt( v[ 0 ] * v[ 0 ] + v[ 1 ] * v[ 1 ] + v[ 2 ] * v[ 2 ] );

	if ( len > 1e-8 ) {

		const inv = 1.0 / len;
		return [ v[ 0 ] * inv, v[ 1 ] * inv, v[ 2 ] * inv ];

	}

	return [ fallback[ 0 ], fallback[ 1 ], fallback[ 2 ] ];

}

/**
 * Resolves a distance attenuation model key against {@link ATTENUATION_MODELS}.
 *
 * @private
 * @param {string} [model='INVERSE'] - Model identifier.
 * @return {string} Validated {@link ATTENUATION_MODELS} key.
 */
function _resolveModel( model ) {

	const key = String( model || ATTENUATION_MODELS.INVERSE ).trim().toUpperCase();
	return ATTENUATION_MODELS[ key ] || ATTENUATION_MODELS.INVERSE;

}

/**
 * Normalizes source audio input (mono array/Float32Array or stereo `[ left, right ]` / `{ left, right }`)
 * into a mono `Float32Array` suitable for 3D point-source spatialization.
 *
 * @private
 * @param {any} samples - Mono buffer or stereo pair.
 * @return {Float32Array} Mono point-source samples.
 */
function _toMonoSamples( samples ) {

	if ( samples instanceof Float32Array ) return samples;

	if ( ArrayBuffer.isView( samples ) ) {

		return Float32Array.from( samples );

	}

	if ( Array.isArray( samples ) ) {

		if ( samples.length === 2 && ( ArrayBuffer.isView( samples[ 0 ] ) || Array.isArray( samples[ 0 ] ) ) ) {

			const l = samples[ 0 ];
			const r = samples[ 1 ];
			const n = Math.min( l.length, r.length );
			const mono = new Float32Array( n );

			for ( let i = 0; i < n; i ++ ) {

				mono[ i ] = 0.5 * ( ( Number( l[ i ] ) || 0 ) + ( Number( r[ i ] ) || 0 ) );

			}

			return mono;

		}

		return Float32Array.from( samples );

	}

	if ( samples && typeof samples === 'object' && samples.left && samples.right ) {

		const l = samples.left;
		const r = samples.right;
		const n = Math.min( l.length, r.length );
		const mono = new Float32Array( n );

		for ( let i = 0; i < n; i ++ ) {

			mono[ i ] = 0.5 * ( ( Number( l[ i ] ) || 0 ) + ( Number( r[ i ] ) || 0 ) );

		}

		return mono;

	}

	return new Float32Array( 0 );

}

/**
 * The same as `play_source()` in `rust/rusty3js-wasm/smp/mixer.smp`: adds a source to both sides of the mix, with cubic
 * interpolation and a low-pass, and a share of that to what goes to the room.
 *
 * @private
 * @param {{ samples: Float32Array, blocks: Float64Array, first: number, share: number, loop: boolean }} source - The source.
 * @param {Array<Float32Array>} mix - Left and right side of the mix, then of what goes to the room.
 */
function _playSource( { samples, blocks, first, share, loop }, mix ) {

	const length = samples.length, [ left, right, roomL, roomR ] = mix;
	let low = 0;

	for ( let o = 0; o < blocks.length; o += BLOCK_FIELDS ) {

		const speed = blocks[ o + 1 ], bend = blocks[ o + 2 ], smooth = blocks[ o + 3 ];
		const gainL = blocks[ o + 4 ], slopeL = blocks[ o + 5 ], gainR = blocks[ o + 6 ], slopeR = blocks[ o + 7 ];
		const start = first + o / BLOCK_FIELDS * CONTROL_BLOCK_SAMPLES, count = Math.min( CONTROL_BLOCK_SAMPLES, left.length - start );
		let place = blocks[ o ];

		for ( let k = 0; k < count; k ++ ) {

			if ( place >= length ) {

				if ( ! loop ) break;
				place %= length;

			}

			const i = Math.floor( place ), f = place - i;
			let y0, y1, y2, y3;

			if ( i > 0 && i + 2 < length ) {

				y0 = samples[ i - 1 ];
				y1 = samples[ i ];
				y2 = samples[ i + 1 ];
				y3 = samples[ i + 2 ];

			} else {

				const last = length - 1;
				y0 = samples[ i > 0 ? i - 1 : loop ? last : 0 ];
				y1 = samples[ i ];
				y2 = samples[ loop ? ( i + 1 ) % length : Math.min( i + 1, last ) ];
				y3 = samples[ loop ? ( i + 2 ) % length : Math.min( i + 2, last ) ];

			}

			const a = 0.5 * ( y3 - y0 ) + 1.5 * ( y1 - y2 ), b = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3, c = 0.5 * ( y2 - y0 );
			low += smooth * ( ( ( a * f + b ) * f + c ) * f + y1 - low );

			const l = low * ( gainL + slopeL * k ), r = low * ( gainR + slopeR * k );
			left[ start + k ] += l;
			right[ start + k ] += r;
			roomL[ start + k ] += l * share;
			roomR[ start + k ] += r * share;
			place += speed + bend * k;

		}

		if ( Math.abs( low ) < 1e-15 ) low = 0; // tiny numbers are slow

	}

}

/**
 * Evaluates a listener track descriptor at timestamp `t` (supports function or static object).
 *
 * @private
 * @param {Function|Object|undefined} track - Listener track callback or static state.
 * @param {number} t - Time in seconds.
 * @return {{ position: Array<number>, forward: Array<number>, right: Array<number> }} Listener basis.
 */
function _sampleListener( track, t ) {

	const raw = typeof track === 'function' ? track( t ) : track;
	const obj = raw && typeof raw === 'object' ? raw : {};

	const position = _readVec3( obj.position, [ 0, 0, 0 ] );
	const forward = _normalizeVec3( _readVec3( obj.forward, [ 0, 0, - 1 ] ), [ 0, 0, - 1 ] );

	let right;

	if ( obj.right !== undefined ) {

		right = _normalizeVec3( _readVec3( obj.right, [ 1, 0, 0 ] ), [ 1, 0, 0 ] );

	} else {

		// Derive right = normalize( forward x up(0,1,0) )
		const rx = - forward[ 2 ];
		const ry = 0;
		const rz = forward[ 0 ];
		right = _normalizeVec3( [ rx, ry, rz ], [ 1, 0, 0 ] );

	}

	return { position, forward, right };

}

/**
 * Evaluates a source position track at timestamp `t` (supports function or static vector).
 *
 * @private
 * @param {Object} source - Source descriptor.
 * @param {number} t - Time in seconds.
 * @return {Array<number>} Source 3D position `[ x, y, z ]`.
 */
function _sampleSourcePos( source, t ) {

	if ( typeof source.positionTrack === 'function' ) {

		return _readVec3( source.positionTrack( t ), [ 0, 0, 0 ] );

	}

	if ( typeof source.position === 'function' ) {

		return _readVec3( source.position( t ), [ 0, 0, 0 ] );

	}

	return _readVec3( source.position !== undefined ? source.position : source.positionTrack, [ 0, 0, 0 ] );

}

/**
 * The same as `add_room()` in `rust/rusty3js-wasm/smp/mixer.smp`: adds the sound of a room to one side. Four echoes that lose
 * their high notes, side by side, then two all-pass filters that spread them (Schroeder).
 *
 * @private
 * @param {Float32Array} near - What this side sends to the room.
 * @param {Float32Array} far - What the other side sends to it.
 * @param {Uint32Array} delays - The samples that each of the six keeps.
 * @param {Float32Array} out - This side of the mix, added to.
 * @param {{ from: number, to: number, keep: number, gain: number }} room - The first and the end of the samples with sound,
 * how much of an echo comes back, and the loudness of the room.
 */
function _addRoom( near, far, delays, out, { from, to, keep, gain } ) {

	const lines = Array.from( delays, ( d ) => new Float32Array( d ) ), places = [ 0, 0, 0, 0, 0, 0 ], lows = [ 0, 0, 0, 0 ];
	const input = new Float64Array( 1024 ), sum = new Float64Array( 1024 );

	for ( let start = from; start < to; start += 1024 ) {

		const count = Math.min( 1024, to - start );

		// Never quite silent, as tiny numbers are slow
		for ( let i = 0; i < count; i ++ ) input[ i ] = near[ start + i ] * 0.8 + far[ start + i ] * 0.2 + 1e-18;
		sum.fill( 0 );

		for ( let l = 0; l < 4; l ++ ) {

			const line = lines[ l ];
			let at = places[ l ], low = lows[ l ];

			for ( let i = 0; i < count; i ++ ) {

				const old = line[ at ];
				low = old * 0.76 + low * 0.24;
				line[ at ] = input[ i ] + low * keep;
				sum[ i ] += old * 0.25;
				if ( ++ at === line.length ) at = 0;

			}

			places[ l ] = at;
			lows[ l ] = low;

		}

		for ( let l = 4; l < 6; l ++ ) {

			const line = lines[ l ];
			let at = places[ l ];

			for ( let i = 0; i < count; i ++ ) {

				const old = line[ at ];
				line[ at ] = sum[ i ] + old * 0.5;
				sum[ i ] = old - sum[ i ];
				if ( ++ at === line.length ) at = 0;

			}

			places[ l ] = at;

		}

		for ( let i = 0; i < count; i ++ ) out[ start + i ] += sum[ i ] * gain;

	}

}

/**
 * Mixes sources without the kernels.
 *
 * @private
 * @param {Array<Object>} sources - The sources, for `_playSource()`.
 * @param {number} count - How many samples to make.
 * @param {?Object} room - The room, for `_addRoom()`, with the delays of the left and then of the right side.
 * @return {{ left: Float32Array, right: Float32Array }} The mix.
 */
function _jsMixSources( sources, count, room ) {

	const mix = [ 0, 0, 0, 0 ].map( () => new Float32Array( count ) ), [ left, right, roomL, roomR ] = mix;
	for ( const source of sources ) _playSource( source, mix );

	if ( room !== null ) {

		_addRoom( roomL, roomR, room.delays.subarray( 0, 6 ), left, room );
		_addRoom( roomR, roomL, room.delays.subarray( 6 ), right, room );

	}

	return { left, right };

}

/**
 * Computes instantaneous 3D cinema spatialization parameters for a sound source relative to a
 * listener: equal-power stereo `( leftGain, rightGain )`, distance attenuation, atmospheric
 * air-absorption low-pass factor, and acoustic Doppler pitch ratio (`1 / ( 1 - v_rel / c )`,
 * safely clamped to `[ 0.65, 1.5 ]`).
 *
 * @param {(Array<number>|Object)} listenerPos - Listener 3D position `[ x, y, z ]` or `{ x, y, z }`.
 * @param {(Array<number>|Object)} listenerRight - Listener right axis `[ x, y, z ]` or `{ x, y, z }`.
 * @param {(Array<number>|Object)} listenerForward - Listener forward axis `[ x, y, z ]` or `{ x, y, z }`.
 * @param {(Array<number>|Object)} sourcePos - Source 3D position `[ x, y, z ]` or `{ x, y, z }`.
 * @param {Object} [options={}] - Acoustic & attenuation options.
 * @param {number} [options.refDistance=1.0] - Reference distance at which attenuation is `1.0`.
 * @param {number} [options.maxDistance=100.0] - Maximum distance used by `LINEAR` attenuation and air rolloff.
 * @param {number} [options.rolloff=1.0] - Distance rolloff factor (`>= 0`).
 * @param {string} [options.model='INVERSE'] - Distance model from {@link ATTENUATION_MODELS}.
 * @param {(Array<number>|Object)} [options.sourceVelocity=[ 0, 0, 0 ]] - Instantaneous source velocity (m/s).
 * @param {(Array<number>|Object)} [options.listenerVelocity=[ 0, 0, 0 ]] - Instantaneous listener velocity (m/s).
 * @param {number} [options.speedOfSound=343.0] - Acoustic propagation speed in m/s.
 * @param {number} [options.dopplerScale=1.0] - Doppler shift exaggeration/scale (`0` disables Doppler).
 * @param {number} [options.airAbsorption=1.0] - Atmospheric high-frequency absorption multiplier.
 * @param {number} [options.panWidth=1.0] - Stereo panning width in `[ 0, 1 ]`.
 * @param {number} [options.rearAttenuation=0.15] - Subtle pinna shading when source is behind listener.
 * @return {{
 *   leftGain: number,
 *   rightGain: number,
 *   attenuation: number,
 *   pan: number,
 *   distance: number,
 *   lowpassFactor: number,
 *   airAbsorption: number,
 *   cutoffHz: number,
 *   dopplerRatio: number,
 *   frontDot: number
 * }} Computed stereo spatial gains, air-absorption filter factor, and Doppler pitch ratio.
 */
export function computeSpatialGains( listenerPos, listenerRight, listenerForward, sourcePos, options = {} ) {

	const opts = options || {};
	const lPos = _readVec3( listenerPos, [ 0, 0, 0 ] );
	const lRight = _normalizeVec3( _readVec3( listenerRight, [ 1, 0, 0 ] ), [ 1, 0, 0 ] );
	const lForward = _normalizeVec3( _readVec3( listenerForward, [ 0, 0, - 1 ] ), [ 0, 0, - 1 ] );
	const sPos = _readVec3( sourcePos, [ 0, 0, 0 ] );

	const refDistance = Math.max( 1e-4, Number.isFinite( Number( opts.refDistance ) ) ? Number( opts.refDistance ) : 1.0 );
	const maxDistance = Math.max( refDistance + 1e-4, Number.isFinite( Number( opts.maxDistance ) ) ? Number( opts.maxDistance ) : 100.0 );
	const rolloff = Math.max( 0.0, Number.isFinite( Number( opts.rolloff ) ) ? Number( opts.rolloff ) : 1.0 );
	const model = _resolveModel( opts.model );
	const speedOfSound = Math.max( 10.0, Number.isFinite( Number( opts.speedOfSound ) ) ? Number( opts.speedOfSound ) : DEFAULT_SPEED_OF_SOUND );
	const dopplerScale = Number.isFinite( Number( opts.dopplerScale ) ) ? Number( opts.dopplerScale ) : 1.0;
	const airAbsorptionScale = Math.max( 0.0, Number.isFinite( Number( opts.airAbsorption ) ) ? Number( opts.airAbsorption ) : 1.0 );
	const panWidth = _clamp( Number.isFinite( Number( opts.panWidth ) ) ? Number( opts.panWidth ) : 1.0, 0.0, 1.0 );
	const rearAttenuation = _clamp( Number.isFinite( Number( opts.rearAttenuation ) ) ? Number( opts.rearAttenuation ) : 0.15, 0.0, 1.0 );

	const dx = sPos[ 0 ] - lPos[ 0 ];
	const dy = sPos[ 1 ] - lPos[ 1 ];
	const dz = sPos[ 2 ] - lPos[ 2 ];
	const distance = Math.hypot( dx, dy, dz );

	let dirX = lForward[ 0 ];
	let dirY = lForward[ 1 ];
	let dirZ = lForward[ 2 ];

	if ( distance > 1e-6 ) {

		const invD = 1.0 / distance;
		dirX = dx * invD;
		dirY = dy * invD;
		dirZ = dz * invD;

	}

	// Equal-power stereo panning with smooth near-field collapse inside 0.25 * refDistance
	const rawPan = ( dirX * lRight[ 0 ] + dirY * lRight[ 1 ] + dirZ * lRight[ 2 ] ) * panWidth;
	const nearZone = refDistance * 0.25;
	const nearFactor = distance < nearZone ? distance / Math.max( 1e-6, nearZone ) : 1.0;
	const pan = _clamp( rawPan * nearFactor, - 1.0, 1.0 );

	const panAngle = ( pan + 1.0 ) * QUARTER_PI;
	const panLeft = Math.cos( panAngle );
	const panRight = Math.sin( panAngle );

	// Distance attenuation models
	const clampedDist = Math.max( distance, refDistance );
	let attenuation;

	if ( model === ATTENUATION_MODELS.LINEAR ) {

		const linDist = _clamp( distance, refDistance, maxDistance );
		attenuation = _clamp( 1.0 - rolloff * ( ( linDist - refDistance ) / ( maxDistance - refDistance ) ), 0.0, 1.0 );

	} else if ( model === ATTENUATION_MODELS.EXPONENTIAL ) {

		attenuation = _clamp( Math.pow( clampedDist / refDistance, - rolloff ), 0.0, 1.0 );

	} else {

		// INVERSE (default physical inverse-distance rolloff)
		attenuation = _clamp( refDistance / ( refDistance + rolloff * ( clampedDist - refDistance ) ), 0.0, 1.0 );

	}

	// Front/back pinna orientation & atmospheric high-frequency air absorption
	const frontDot = _clamp( dirX * lForward[ 0 ] + dirY * lForward[ 1 ] + dirZ * lForward[ 2 ], - 1.0, 1.0 );
	const behindAmount = Math.max( 0.0, - frontDot );
	const excessDist = Math.max( 0.0, distance - refDistance );

	const lowpassFactor = _clamp(
		Math.exp( - excessDist * 0.018 * airAbsorptionScale ) * ( 1.0 - behindAmount * rearAttenuation * 0.35 ),
		0.08,
		1.0
	);
	const cutoffHz = 1200.0 + 18800.0 * lowpassFactor;

	// Acoustic Doppler pitch ratio: 1 / ( 1 - v_rel / speedOfSound ), positive v_rel = approaching
	let dopplerRatio = 1.0;

	if ( dopplerScale !== 0 && ( opts.sourceVelocity !== undefined || opts.listenerVelocity !== undefined ) ) {

		const sVel = _readVec3( opts.sourceVelocity, [ 0, 0, 0 ] );
		const lVel = _readVec3( opts.listenerVelocity, [ 0, 0, 0 ] );

		// Closing velocity along listener->source unit vector
		const vRel = ( ( lVel[ 0 ] - sVel[ 0 ] ) * dirX + ( lVel[ 1 ] - sVel[ 1 ] ) * dirY + ( lVel[ 2 ] - sVel[ 2 ] ) * dirZ ) * dopplerScale;
		const denom = Math.max( 0.1, 1.0 - vRel / speedOfSound );
		dopplerRatio = _clamp( 1.0 / denom, 0.65, 1.5 );

	}

	const rearGain = 1.0 - behindAmount * rearAttenuation * 0.15;
	const leftGain = panLeft * attenuation * rearGain;
	const rightGain = panRight * attenuation * rearGain;

	return {
		leftGain,
		rightGain,
		attenuation,
		pan,
		distance,
		lowpassFactor,
		airAbsorption: lowpassFactor,
		cutoffHz,
		dopplerRatio,
		frontDot
	};

}

/**
 * Renders a complete offline 3D cinema spatial audio scene with animated listener & source
 * trajectories, equal-power stereo panning, distance attenuation, air-absorption low-pass
 * filtering, Doppler pitch-shifting, subtle Schroeder stereo room reverb, soft-knee mastering,
 * and Rust/WASM-accelerated RIFF/WAVE encoding via `encodeWavBuffer`.
 *
 * @param {Object} [options={}] - Scene mixdown options.
 * @param {number} [options.duration=2.0] - Total output duration in seconds.
 * @param {number} [options.sampleRate=44100] - Audio sample rate in Hz.
 * @param {(Function|Object)} [options.listenerTrack] - Pure-time `( t ) => ({ position, forward, right })` callback or static listener pose.
 * @param {Array<Object>} [options.sources=[]] - Spatial audio sources `{ samples, startTime=0, positionTrack, position, volume=1, refDistance=1, maxDistance=100, rolloff=1, model='INVERSE', dopplerScale=1, reverbSend=0.25, loop=false, airAbsorption=1 }`.
 * @param {number} [options.reverbDecay=0.35] - Schroeder room reverb decay in `[ 0, 0.92 ]` (`0` disables reverb).
 * @param {number} [options.reverbMix=0.32] - Master stereo reverb return level.
 * @param {number} [options.speedOfSound=343.0] - Speed of sound in m/s for Doppler calculations.
 * @param {number} [options.bitDepth=16] - Output WAV bit depth (`16` or `32`).
 * @return {{
 *   left: Float32Array,
 *   right: Float32Array,
 *   wavBuffer: Uint8Array,
 *   sampleRate: number,
 *   duration: number,
 *   peakDb: number
 * }} Mixed stereo float buffers, encoded WAV payload, and peak level metadata.
 */
export function mixSpatialAudioScene( options = {} ) {

	const opts = options || {};
	const sampleRate = Math.max( 8000, Math.round( Number( opts.sampleRate ) || DEFAULT_SAMPLE_RATE ) );
	const duration = Number( opts.duration );

	if ( ! Number.isFinite( duration ) || duration <= 0 ) {

		throw new Error( `mixSpatialAudioScene: Invalid duration (${ opts.duration }); expected a positive finite number.` );

	}

	const bitDepth = opts.bitDepth === 32 ? 32 : 16;
	const speedOfSound = Math.max( 10.0, Number.isFinite( Number( opts.speedOfSound ) ) ? Number( opts.speedOfSound ) : DEFAULT_SPEED_OF_SOUND );
	const reverbDecay = _clamp( opts.reverbDecay !== undefined ? Number( opts.reverbDecay ) : 0.35, 0.0, 0.92 );
	const reverbMix = _clamp( opts.reverbMix !== undefined ? Number( opts.reverbMix ) : 0.32, 0.0, 1.5 );
	const sources = Array.isArray( opts.sources ) ? opts.sources : [];
	const listenerTrack = opts.listenerTrack !== undefined ? opts.listenerTrack : opts.listener;

	const numSamples = Math.max( 1, Math.round( duration * sampleRate ) );
	const useReverb = reverbDecay > 1e-4 && reverbMix > 1e-4;

	const velDt = 0.002;
	const velocity = ( position, t ) => {

		const before = position( t - velDt ), after = position( t + velDt ), scale = 0.5 / velDt;
		return [ ( after[ 0 ] - before[ 0 ] ) * scale, ( after[ 1 ] - before[ 1 ] ) * scale, ( after[ 2 ] - before[ 2 ] ) * scale ];

	};

	// Sources that start together hear the listener at the same times
	const listenerMoves = typeof listenerTrack === 'function', listeners = new Map();
	const listenerPosition = ( t ) => _readVec3( listenerTrack( t )?.position, [ 0, 0, 0 ] );
	const listenerAt = ( t ) => {

		const key = listenerMoves ? t : 0;
		let listener = listeners.get( key );

		if ( listener === undefined ) {

			listener = _sampleListener( listenerTrack, t );
			listener.velocity = listenerMoves ? velocity( listenerPosition, t ) : [ 0, 0, 0 ];
			listeners.set( key, listener );

		}

		return listener;

	};

	const played = [];
	let roomStart = numSamples, roomEnd = 0;

	for ( let sIdx = 0; sIdx < sources.length; sIdx ++ ) {

		const src = sources[ sIdx ];
		if ( ! src ) continue;

		const mono = _toMonoSamples( src.samples );
		if ( mono.length === 0 ) continue;

		const startTime = Number.isFinite( Number( src.startTime ) ) ? Number( src.startTime ) : 0;
		const startSample = Math.round( startTime * sampleRate );
		if ( startSample >= numSamples ) continue;

		const volume = Number.isFinite( Number( src.volume ) ) ? Number( src.volume ) : 1.0;
		if ( volume === 0 ) continue;

		const dopplerScale = src.dopplerScale !== undefined ? Number( src.dopplerScale ) : 1.0;
		const loop = Boolean( src.loop );
		const sourcePosition = ( t ) => _sampleSourcePos( src, t );
		const sourceMoves = typeof src.positionTrack === 'function' || typeof src.position === 'function';

		const evalSpatialAt = ( t ) => {

			const listener = listenerAt( t );

			return computeSpatialGains( listener.position, listener.right, listener.forward, sourcePosition( t ), {
				refDistance: src.refDistance !== undefined ? Number( src.refDistance ) : 1.0,
				maxDistance: src.maxDistance !== undefined ? Number( src.maxDistance ) : 100.0,
				rolloff: src.rolloff !== undefined ? Number( src.rolloff ) : 1.0,
				model: src.model !== undefined ? src.model : ATTENUATION_MODELS.INVERSE,
				speedOfSound,
				dopplerScale,
				airAbsorption: src.airAbsorption !== undefined ? Number( src.airAbsorption ) : 1.0,
				sourceVelocity: sourceMoves && dopplerScale !== 0 ? velocity( sourcePosition, t ) : undefined,
				listenerVelocity: listener.velocity
			} );

		};

		// How the source is heard changes evenly in each block
		const first = Math.max( 0, startSample );
		const blocks = new Float64Array( Math.ceil( ( numSamples - first ) / CONTROL_BLOCK_SAMPLES ) * BLOCK_FIELDS );
		let place = first - startSample, state = evalSpatialAt( first / sampleRate ), used = 0;

		for ( let start = first; start < numSamples; start += CONTROL_BLOCK_SAMPLES, used += BLOCK_FIELDS ) {

			if ( place >= mono.length ) {

				if ( ! loop ) break;
				place %= mono.length;

			}

			const count = Math.min( CONTROL_BLOCK_SAMPLES, numSamples - start );
			const next = sourceMoves || listenerMoves ? evalSpatialAt( ( start + count ) / sampleRate ) : state;
			const speed = state.dopplerRatio, bend = ( next.dopplerRatio - speed ) / count;

			// Air takes away high notes: 1-pole low-pass for the middle of the block
			const cutoff = 0.5 * ( state.cutoffHz + next.cutoffHz );

			blocks[ used ] = place;
			blocks[ used + 1 ] = speed;
			blocks[ used + 2 ] = bend;
			blocks[ used + 3 ] = _clamp( 1.0 - Math.exp( - TWO_PI * cutoff / sampleRate ), 0.02, 1.0 );
			blocks[ used + 4 ] = state.leftGain * volume;
			blocks[ used + 5 ] = ( next.leftGain - state.leftGain ) * volume / count;
			blocks[ used + 6 ] = state.rightGain * volume;
			blocks[ used + 7 ] = ( next.rightGain - state.rightGain ) * volume / count;

			place += count * speed + bend * count * ( count - 1 ) / 2;
			state = next;

		}

		const share = useReverb ? _clamp( src.reverbSend !== undefined ? Number( src.reverbSend ) : 0.25, 0.0, 2.0 ) : 0;
		played.push( { samples: mono, blocks: blocks.subarray( 0, used ), first, share, loop } );

		if ( share > 0 && used > 0 ) {

			roomStart = Math.min( roomStart, first );
			roomEnd = Math.max( roomEnd, first + used / BLOCK_FIELDS * CONTROL_BLOCK_SAMPLES );

		}

	}

	let room = null;

	if ( roomEnd > 0 ) {

		const delays = [ 1557, 1617, 1491, 1422, 225, 556, 1580, 1640, 1514, 1445, 248, 579 ];
		const keep = _clamp( 0.42 + reverbDecay * 0.48, 0.0, 0.88 );

		room = {
			delays: Uint32Array.from( delays, ( d ) => Math.max( 16, Math.round( d * sampleRate / 44100 ) ) ),
			from: roomStart,
			// The echoes go on until they are 180 dB quieter
			to: Math.min( numSamples, roomEnd + Math.ceil( Math.log( 1e-9 ) / Math.log( keep ) * 0.04 * sampleRate ) ),
			keep,
			gain: reverbMix
		};

	}

	const { left, right } = wasmMixSources( played, numSamples, room ) ?? _jsMixSources( played, numSamples, room );

	// Mastering soft-knee limiter & true peak dBFS measurement
	let peakAbs = 0;

	for ( let i = 0; i < numSamples; i ++ ) {

		const sL = _softLimit( left[ i ] );
		const sR = _softLimit( right[ i ] );
		left[ i ] = sL;
		right[ i ] = sR;

		const aL = sL < 0 ? - sL : sL;
		const aR = sR < 0 ? - sR : sR;
		if ( aL > peakAbs ) peakAbs = aL;
		if ( aR > peakAbs ) peakAbs = aR;

	}

	const peakDb = peakAbs > 1e-6 ? 20.0 * Math.log10( peakAbs ) : - 120.0;
	const wavBuffer = encodeWavBuffer( [ left, right ], sampleRate, bitDepth );

	return {
		left,
		right,
		wavBuffer,
		sampleRate,
		duration: numSamples / sampleRate,
		peakDb
	};

}

export default mixSpatialAudioScene;
