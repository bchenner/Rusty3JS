/**
 * 3D Cinema Spatial Audio & Doppler Stereo Mixer for Rusty3JS v0.8.0.
 *
 * Pro Tools / DaVinci Fairlight–style offline 3D soundstage renderer with pure-JS zero-dependency
 * kinematics, equal-power stereo panning, physically based distance attenuation, atmospheric
 * air-absorption low-pass filtering, acoustic Doppler pitch-shifting via cubic Hermite resampling,
 * and subtle Schroeder comb/allpass stereo room reverb:
 * - Imports ONLY from `./AudioTrackMuxer.js` (zero `'three'` imports, automatic Rust/WASM
 *   PCM16 stereo WAV encoding).
 * - Exported {@link ATTENUATION_MODELS}, {@link computeSpatialGains}, and {@link mixSpatialAudioScene}.
 *
 * @module SpatialAudioMixer
 */

import { encodeWavBuffer } from './AudioTrackMuxer.js';

const TWO_PI = Math.PI * 2;
const QUARTER_PI = Math.PI * 0.25;
const DEFAULT_SAMPLE_RATE = 44100;
const DEFAULT_SPEED_OF_SOUND = 343.0;
const CONTROL_BLOCK_SAMPLES = 64;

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

	const len = Math.hypot( v[ 0 ], v[ 1 ], v[ 2 ] );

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
 * Evaluates a 4-point Catmull-Rom cubic Hermite sample at fractional index `pos` for artifact-free
 * acoustic Doppler pitch-shifting.
 *
 * @private
 * @param {Float32Array} buf - Mono source sample buffer.
 * @param {number} pos - Fractional sample position.
 * @param {boolean} loop - Whether to wrap around cyclically.
 * @return {number} Interpolated sample value.
 */
function _sampleCubic( buf, pos, loop ) {

	const len = buf.length;
	if ( len === 0 ) return 0;

	let p = pos;

	if ( loop ) {

		p = ( ( p % len ) + len ) % len;

	} else if ( p < 0 || p >= len ) {

		return 0;

	}

	const i1 = Math.floor( p );
	const frac = p - i1;

	let i0 = i1 - 1;
	let i2 = i1 + 1;
	let i3 = i1 + 2;

	if ( loop ) {

		i0 = ( i0 + len ) % len;
		i2 = i2 % len;
		i3 = i3 % len;

	} else {

		if ( i0 < 0 ) i0 = 0;
		if ( i2 >= len ) i2 = len - 1;
		if ( i3 >= len ) i3 = len - 1;

	}

	const y0 = buf[ i0 ];
	const y1 = buf[ i1 ];
	const y2 = buf[ i2 ];
	const y3 = buf[ i3 ];

	const a0 = - 0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
	const a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
	const a2 = - 0.5 * y0 + 0.5 * y2;
	const a3 = y1;

	return ( ( a0 * frac + a1 ) * frac + a2 ) * frac + a3;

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
 * Applies a subtle, unconditionally stable stereo Schroeder room reverb (4 damped parallel
 * comb filters + 2 series allpass diffusers per channel) onto stereo send buffers and mixes
 * the wet tail into `outLeft` and `outRight`.
 *
 * @private
 * @param {Float32Array} sendL - Left reverb send bus.
 * @param {Float32Array} sendR - Right reverb send bus.
 * @param {Float32Array} outLeft - Destination left mix buffer.
 * @param {Float32Array} outRight - Destination right mix buffer.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {number} reverbDecay - Room decay factor in `( 0, 0.92 ]`.
 * @param {number} wetGain - Wet return level multiplier.
 */
function _applySchroederReverb( sendL, sendR, outLeft, outRight, sampleRate, reverbDecay, wetGain ) {

	const n = outLeft.length;
	const rateScale = sampleRate / 44100.0;

	const combBaseL = [ 1557, 1617, 1491, 1422 ];
	const combBaseR = [ 1580, 1640, 1514, 1445 ];
	const allpassBaseL = [ 225, 556 ];
	const allpassBaseR = [ 248, 579 ];

	const feedback = _clamp( 0.42 + reverbDecay * 0.48, 0.0, 0.88 );
	const damp = 0.24;
	const invDamp = 1.0 - damp;
	const apGain = 0.5;

	const createCombs = ( baseDelays ) => baseDelays.map( ( d ) => {

		const len = Math.max( 16, Math.round( d * rateScale ) );
		return { buf: new Float32Array( len ), len, idx: 0, lp: 0 };

	} );

	const createAllpasses = ( baseDelays ) => baseDelays.map( ( d ) => {

		const len = Math.max( 8, Math.round( d * rateScale ) );
		return { buf: new Float32Array( len ), len, idx: 0 };

	} );

	const combsL = createCombs( combBaseL );
	const combsR = createCombs( combBaseR );
	const apsL = createAllpasses( allpassBaseL );
	const apsR = createAllpasses( allpassBaseR );

	const stepChannel = ( input, combs, aps ) => {

		let acc = 0;

		for ( let c = 0; c < 4; c ++ ) {

			const comb = combs[ c ];
			const delayed = comb.buf[ comb.idx ];
			comb.lp = delayed * invDamp + comb.lp * damp;
			comb.buf[ comb.idx ] = input + comb.lp * feedback;
			comb.idx ++;
			if ( comb.idx >= comb.len ) comb.idx = 0;
			acc += delayed;

		}

		let sig = acc * 0.25;

		for ( let a = 0; a < 2; a ++ ) {

			const ap = aps[ a ];
			const delayed = ap.buf[ ap.idx ];
			const out = - sig + delayed;
			ap.buf[ ap.idx ] = sig + delayed * apGain;
			ap.idx ++;
			if ( ap.idx >= ap.len ) ap.idx = 0;
			sig = out;

		}

		return sig;

	};

	for ( let i = 0; i < n; i ++ ) {

		// Subtle cross-feed between L and R reverb inputs creates a cohesive shared room
		const inL = sendL[ i ] * 0.8 + sendR[ i ] * 0.2;
		const inR = sendR[ i ] * 0.8 + sendL[ i ] * 0.2;

		const wetL = stepChannel( inL, combsL, apsL );
		const wetR = stepChannel( inR, combsR, apsR );

		outLeft[ i ] += wetL * wetGain;
		outRight[ i ] += wetR * wetGain;

	}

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
	const left = new Float32Array( numSamples );
	const right = new Float32Array( numSamples );
	const useReverb = reverbDecay > 1e-4 && reverbMix > 1e-4;
	const reverbSendL = useReverb ? new Float32Array( numSamples ) : null;
	const reverbSendR = useReverb ? new Float32Array( numSamples ) : null;

	const invSampleRate = 1.0 / sampleRate;
	const velDt = 0.002;
	const invTwoVelDt = 0.5 / velDt;
	let hasReverbEnergy = false;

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

		const refDistance = src.refDistance !== undefined ? Number( src.refDistance ) : 1.0;
		const maxDistance = src.maxDistance !== undefined ? Number( src.maxDistance ) : 100.0;
		const rolloff = src.rolloff !== undefined ? Number( src.rolloff ) : 1.0;
		const model = src.model !== undefined ? src.model : ATTENUATION_MODELS.INVERSE;
		const dopplerScale = src.dopplerScale !== undefined ? Number( src.dopplerScale ) : 1.0;
		const airAbsorption = src.airAbsorption !== undefined ? Number( src.airAbsorption ) : 1.0;
		const reverbSend = _clamp( src.reverbSend !== undefined ? Number( src.reverbSend ) : 0.25, 0.0, 2.0 );
		const loop = Boolean( src.loop );

		const firstOut = Math.max( 0, startSample );
		let readPos = firstOut > startSample ? ( firstOut - startSample ) : 0.0;
		let lpState = 0.0;

		const evalSpatialAt = ( t ) => {

			const lCur = _sampleListener( listenerTrack, t );
			const sCur = _sampleSourcePos( src, t );

			let lVel;
			let sVel;

			if ( dopplerScale !== 0 ) {

				const lPrev = _sampleListener( listenerTrack, t - velDt ).position;
				const lNext = _sampleListener( listenerTrack, t + velDt ).position;
				lVel = [
					( lNext[ 0 ] - lPrev[ 0 ] ) * invTwoVelDt,
					( lNext[ 1 ] - lPrev[ 1 ] ) * invTwoVelDt,
					( lNext[ 2 ] - lPrev[ 2 ] ) * invTwoVelDt
				];

				const sPrev = _sampleSourcePos( src, t - velDt );
				const sNext = _sampleSourcePos( src, t + velDt );
				sVel = [
					( sNext[ 0 ] - sPrev[ 0 ] ) * invTwoVelDt,
					( sNext[ 1 ] - sPrev[ 1 ] ) * invTwoVelDt,
					( sNext[ 2 ] - sPrev[ 2 ] ) * invTwoVelDt
				];

			}

			return computeSpatialGains( lCur.position, lCur.right, lCur.forward, sCur, {
				refDistance,
				maxDistance,
				rolloff,
				model,
				speedOfSound,
				dopplerScale,
				airAbsorption,
				sourceVelocity: sVel,
				listenerVelocity: lVel
			} );

		};

		let curState = evalSpatialAt( firstOut * invSampleRate );

		for ( let blockStart = firstOut; blockStart < numSamples; blockStart += CONTROL_BLOCK_SAMPLES ) {

			if ( ! loop && readPos >= mono.length ) break;

			const blockEnd = Math.min( numSamples, blockStart + CONTROL_BLOCK_SAMPLES );
			const blockLen = blockEnd - blockStart;
			const nextState = evalSpatialAt( blockEnd * invSampleRate );

			const invBlockLen = 1.0 / blockLen;
			const lGain0 = curState.leftGain * volume;
			const lGainStep = ( nextState.leftGain * volume - lGain0 ) * invBlockLen;
			const rGain0 = curState.rightGain * volume;
			const rGainStep = ( nextState.rightGain * volume - rGain0 ) * invBlockLen;
			const dopp0 = curState.dopplerRatio;
			const doppStep = ( nextState.dopplerRatio - dopp0 ) * invBlockLen;

			// 1-pole air-absorption low-pass coefficient computed from midpoint cutoffHz
			const midCutoff = 0.5 * ( curState.cutoffHz + nextState.cutoffHz );
			const lpAlpha = _clamp( 1.0 - Math.exp( - ( TWO_PI * midCutoff ) * invSampleRate ), 0.02, 1.0 );

			const revScaleL = useReverb && reverbSend > 0 ? reverbSend : 0;

			for ( let k = 0; k < blockLen; k ++ ) {

				if ( ! loop && readPos >= mono.length ) break;

				const dry = _sampleCubic( mono, readPos, loop );
				lpState += lpAlpha * ( dry - lpState );

				const lGain = lGain0 + lGainStep * k;
				const rGain = rGain0 + rGainStep * k;
				const outIdx = blockStart + k;

				const sampleL = lpState * lGain;
				const sampleR = lpState * rGain;
				left[ outIdx ] += sampleL;
				right[ outIdx ] += sampleR;

				if ( revScaleL > 0 ) {

					reverbSendL[ outIdx ] += sampleL * revScaleL;
					reverbSendR[ outIdx ] += sampleR * revScaleL;
					hasReverbEnergy = true;

				}

				readPos += dopp0 + doppStep * k;

			}

			curState = nextState;

		}

	}

	if ( useReverb && hasReverbEnergy ) {

		_applySchroederReverb( reverbSendL, reverbSendR, left, right, sampleRate, reverbDecay, reverbMix );

	}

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
