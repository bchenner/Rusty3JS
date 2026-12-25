/**
 * Pure-Node zero-dependency procedural stereo foley & sound effects synthesizer
 * for Rusty3JS offline cinema pipelines.
 *
 * Designed to pair directly with {@link AudioTrackMuxer} (`encodeWavBuffer`,
 * `generateSynthTrack`) and {@link AudioReactiveDriver}:
 * - `SFX_PRESETS`: frozen studio sound-effect preset catalog with default metadata.
 * - `synthesizeSFX`: deterministic Mulberry32-seeded stereo procedural SFX generator.
 * - `mixStereoEvents`: sample-accurate timed stereo SFX event mixer with mastering soft limiter.
 * - `renderSoundscapeFromEvents`: high-level studio soundscape renderer combining optional
 *   background music (`generateSynthTrack`), timed SFX events, and optional stereo ambient
 *   beds into a 16-bit RIFF/WAVE buffer (and optional file on disk).
 * - `generateFootstepEvents`: deterministic alternating L/R panned `FOOTSTEP_HARD` event
 *   generator synced to {@link WalkCycleGenerator} cadence.
 *
 * @module SoundFXSynth
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { encodeWavBuffer, generateSynthTrack } from './AudioTrackMuxer.js';

const TWO_PI = Math.PI * 2;
const DEFAULT_SAMPLE_RATE = 44100;

/**
 * Recursively freezes an object graph so exported preset catalogs are strictly immutable.
 *
 * @private
 * @param {Object} obj - Object to deep-freeze.
 * @return {Object} Frozen object reference.
 */
function _deepFreeze( obj ) {

	if ( obj && typeof obj === 'object' && ! Object.isFrozen( obj ) ) {

		Object.freeze( obj );
		const keys = Object.keys( obj );

		for ( let i = 0; i < keys.length; i ++ ) {

			_deepFreeze( obj[ keys[ i ] ] );

		}

	}

	return obj;

}

/**
 * Frozen catalog of procedural studio sound effect presets and default metadata.
 *
 * @constant
 * @type {Readonly<Object>}
 */
const SFX_PRESETS = _deepFreeze( {
	WHOOSH_TRANSITION: {
		id: 'WHOOSH_TRANSITION',
		category: 'transition',
		defaultDuration: 0.65,
		defaultGain: 0.85,
		loopable: false,
		description: 'Swept bandpass filtered pink/white noise with subtle sub sweep for camera transitions and wipes.'
	},
	UI_POP: {
		id: 'UI_POP',
		category: 'ui',
		defaultDuration: 0.16,
		defaultGain: 0.85,
		loopable: false,
		description: 'Crisp pitch-bent sine with short harmonic click for TitleCard3D, Callout3D, and BarChart3D reveals.'
	},
	SUB_IMPACT: {
		id: 'SUB_IMPACT',
		category: 'impact',
		defaultDuration: 1.4,
		defaultGain: 0.85,
		loopable: false,
		description: 'Deep cinematic 90Hz to 32Hz pitch drop with transient thump and resonant tail for trauma impacts.'
	},
	FOOTSTEP_HARD: {
		id: 'FOOTSTEP_HARD',
		category: 'foley',
		defaultDuration: 0.18,
		defaultGain: 0.85,
		loopable: false,
		description: 'Short filtered impact impulse with woody/concrete room resonance for WalkCycleGenerator footfalls.'
	},
	SHUTTER_CLICK: {
		id: 'SHUTTER_CLICK',
		category: 'foley',
		defaultDuration: 0.14,
		defaultGain: 0.85,
		loopable: false,
		description: 'Crisp dual-transient mechanical camera shutter and clapperboard slate snap.'
	},
	RISER_TENSION: {
		id: 'RISER_TENSION',
		category: 'transition',
		defaultDuration: 1.8,
		defaultGain: 0.85,
		loopable: false,
		description: 'Upward frequency and filtered noise swell culminating in a crisp cutoff for speed-ramp build-ups.'
	},
	RAIN_BED: {
		id: 'RAIN_BED',
		category: 'ambience',
		defaultDuration: 4.0,
		defaultGain: 0.85,
		loopable: true,
		description: 'Continuous stereo rain ambience with randomized droplet pings for RainPuddleRipplesNode scenes.'
	},
	OCEAN_SURF: {
		id: 'OCEAN_SURF',
		category: 'ambience',
		defaultDuration: 5.0,
		defaultGain: 0.85,
		loopable: true,
		description: 'Slow rolling stereo surf swells with filtered foam wash for coastal scenes.'
	}
} );

const AMBIENT_BED_PRESETS = Object.freeze( [
	'RAIN_BED',
	'OCEAN_SURF'
] );

/**
 * Deterministic 32-bit PRNG (Mulberry32) yielding values in `[0, 1)`.
 *
 * @private
 * @param {number} seed - Integer seed.
 * @return {Function} Stateful PRNG function.
 */
function _mulberry32( seed ) {

	let a = seed >>> 0;

	return function () {

		a = ( a + 0x6D2B79F5 ) | 0;
		let t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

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
 * Smooth C1 soft-knee mastering limiter that stays linear below `threshold`
 * and saturates via `Math.tanh` strictly inside `(-ceiling, +ceiling)`.
 *
 * @private
 * @param {number} x - Input sample.
 * @param {number} [threshold=0.86] - Linear knee threshold.
 * @param {number} [ceiling=0.992] - Asymptotic peak ceiling (`< 1.0`).
 * @return {number} Finite soft-limited sample in `[-ceiling, ceiling]`.
 */
function _softLimit( x, threshold = 0.86, ceiling = 0.992 ) {

	if ( ! Number.isFinite( x ) ) return 0;

	const absX = x < 0 ? - x : x;
	if ( absX <= threshold ) return x;

	const headroom = ceiling - threshold;
	const limited = threshold + headroom * Math.tanh( ( absX - threshold ) / headroom );
	return x < 0 ? - limited : limited;

}

/**
 * Pink noise made of white noise (Paul Kellet's filter with seven poles).
 *
 * @private
 */
class _Pink {

	constructor() {

		this.b0 = 0;
		this.b1 = 0;
		this.b2 = 0;
		this.b3 = 0;
		this.b4 = 0;
		this.b5 = 0;
		this.b6 = 0;

	}

	/**
	 * @param {number} white - White noise sample in `[-1, 1]`.
	 * @return {number} Pink noise sample roughly normalized to `[-1, 1]`.
	 */
	next( white ) {

		this.b0 = 0.99886 * this.b0 + white * 0.0555179;
		this.b1 = 0.99332 * this.b1 + white * 0.0750759;
		this.b2 = 0.96900 * this.b2 + white * 0.1538520;
		this.b3 = 0.86650 * this.b3 + white * 0.3104856;
		this.b4 = 0.55000 * this.b4 + white * 0.5329522;
		this.b5 = - 0.7616 * this.b5 - white * 0.0168980;
		const pink = ( this.b0 + this.b1 + this.b2 + this.b3 + this.b4 + this.b5 + this.b6 + white * 0.5362 ) * 0.11;
		this.b6 = white * 0.115926;
		return pink;

	}

}

/**
 * What a filter needs to know of its cutoff frequency.
 *
 * @private
 * @param {number} hz - Cutoff frequency.
 * @param {number} sampleRate - Sample rate in Hz.
 * @return {number} The value for `_Filter.tune()`.
 */
function _warp( hz, sampleRate ) {

	return Math.tan( Math.PI * _clamp( hz, 15, sampleRate * 0.45 ) / sampleRate );

}

/**
 * Cytomic TPT state-variable filter, stable also when its cutoff changes with every sample.
 *
 * @private
 */
class _Filter {

	/**
	 * @param {number} q - Resonance quality factor (`>= 0.5`).
	 * @param {number} [g=0] - The cutoff, from `_warp()`.
	 */
	constructor( q, g = 0 ) {

		this.k = 1 / q;
		this.one = 0;
		this.two = 0;
		this.a1 = 0;
		this.a2 = 0;
		this.a3 = 0;
		this.tune( g );

	}

	/**
	 * @param {number} g - The cutoff, from `_warp()`.
	 */
	tune( g ) {

		this.a1 = 1 / ( 1 + g * ( g + this.k ) );
		this.a2 = g * this.a1;
		this.a3 = g * this.a2;

	}

	/**
	 * @param {number} input - Input sample.
	 * @return {number} What is left around the cutoff.
	 */
	band( input ) {

		const v3 = input - this.two;
		const v1 = this.a1 * this.one + this.a2 * v3;
		const v2 = this.two + this.a2 * this.one + this.a3 * v3;
		this.one = 2 * v1 - this.one;
		this.two = 2 * v2 - this.two;
		return v1 * this.k;

	}

	/**
	 * @param {number} input - Input sample.
	 * @return {number} What is left below the cutoff.
	 */
	low( input ) {

		const before = this.two;
		this.band( input );
		return ( this.two + before ) / 2;

	}

}

/**
 * A tone of one frequency.
 *
 * @private
 */
class _Tone {

	/**
	 * @param {number} hz - Its frequency.
	 * @param {number} sampleRate - Sample rate in Hz.
	 * @param {number} [phase=0] - Its angle before the first sample.
	 */
	constructor( hz, sampleRate, phase = 0 ) {

		this.sin = Math.sin( phase );
		this.cos = Math.cos( phase );
		this.stepSin = Math.sin( TWO_PI * hz / sampleRate );
		this.stepCos = Math.cos( TWO_PI * hz / sampleRate );

	}

	/**
	 * @return {number} The next sample.
	 */
	next() {

		const sin = this.sin * this.stepCos + this.cos * this.stepSin;
		this.cos = this.cos * this.stepCos - this.sin * this.stepSin;
		this.sin = sin;
		return sin;

	}

}

/**
 * A value that falls from 1 to 0, to a third in `tau` seconds each.
 *
 * @private
 */
class _Fall {

	/**
	 * @param {number} tau - The time.
	 * @param {number} sampleRate - Sample rate in Hz.
	 */
	constructor( tau, sampleRate ) {

		this.value = 1;
		this.keep = Math.exp( - 1 / ( tau * sampleRate ) );

	}

	/**
	 * @return {number} The value at the next sample.
	 */
	next() {

		const value = this.value;
		this.value = value > 1e-30 ? value * this.keep : 0; // smaller numbers are slow
		return value;

	}

}

/**
 * A value that changes slowly: right at every few samples, and on the straight line in between.
 *
 * @private
 */
class _Slow {

	/**
	 * @param {number} n - The samples of the sound.
	 * @param {function(number): number} f - Gives the value at a sample.
	 */
	constructor( n, f ) {

		this.f = f;
		this.every = Math.min( 32, Math.ceil( n / 1024 ) );
		this.left = 0;
		this.sample = 0;
		this.value = 0;
		this.end = f( 0 );
		this.slope = 0;

	}

	/**
	 * @return {number} The value at the next sample.
	 */
	next() {

		if ( this.left === 0 ) {

			this.left = this.every;
			this.sample += this.every;
			this.value = this.end;
			this.end = this.f( this.sample );
			this.slope = ( this.end - this.value ) / this.every;

		}

		const value = this.value;
		this.value += this.slope;
		this.left --;
		return value;

	}

}

/**
 * Fades the end of a sound out, and its start in.
 *
 * @private
 * @param {Float32Array} rawL - Left buffer, changed in place.
 * @param {Float32Array} rawR - Right buffer, changed in place.
 * @param {number} samples - The length of a fade.
 * @param {boolean} [start=false] - Whether to fade the start in.
 */
function _fade( rawL, rawR, samples, start = false ) {

	const last = rawL.length - 1;

	for ( let i = 0; i < samples; i ++ ) {

		const gain = i / samples;
		rawL[ last - i ] *= gain;
		rawR[ last - i ] *= gain;

		if ( start ) {

			rawL[ i ] *= gain;
			rawR[ i ] *= gain;

		}

	}

}

/**
 * Synthesizes `WHOOSH_TRANSITION` raw stereo buffers.
 *
 * @private
 * @param {Float32Array} rawL - Left output buffer.
 * @param {Float32Array} rawR - Right output buffer.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {number} pitch - Pitch multiplier.
 * @param {Function} rng - Deterministic PRNG.
 */
function _synthWhooshTransition( rawL, rawR, sampleRate, pitch, rng ) {

	const n = rawL.length;
	const invN = n > 1 ? 1 / ( n - 1 ) : 1;

	const pinkL = new _Pink(), pinkR = new _Pink();
	const bodyL = new _Filter( 2.3 ), bodyR = new _Filter( 2.3 );
	const airL = new _Filter( 1.4 ), airR = new _Filter( 1.4 );

	const centerJitter = 0.92 + rng() * 0.16;
	const peakU = 0.44 + rng() * 0.10;
	let subPhase = rng() * TWO_PI;

	// Asymmetric bell envelope peaking near peakU, zero at both boundaries
	const bell = ( i ) => {

		const u = i * invN;
		const warpedU = u < peakU
			? 0.5 * ( u / peakU )
			: 0.5 + 0.5 * ( ( u - peakU ) / Math.max( 1e-6, 1 - peakU ) );
		return Math.max( 0, Math.sin( Math.PI * Math.min( 1, warpedU ) ) );

	};

	// Exponential bandpass sweep peaking in the middle of the wipe, and an upper air sheen around the crest
	const sweep = ( i ) => Math.pow( bell( i ), 1.6 );
	const baseFc = ( i ) => ( 190 + 2350 * sweep( i ) ) * pitch * centerJitter;
	const sheenFc = ( i ) => ( 1400 + 3400 * sweep( i ) ) * pitch;

	const envelope = new _Slow( n, ( i ) => Math.pow( bell( i ), 1.35 ) );
	const shape = new _Slow( n, sweep ), swell = new _Slow( n, ( i ) => bell( i ) ** 2 );
	const cutBodyL = new _Slow( n, ( i ) => _warp( baseFc( i ) * 0.95, sampleRate ) ), cutBodyR = new _Slow( n, ( i ) => _warp( baseFc( i ) * 1.05, sampleRate ) );
	const cutAirL = new _Slow( n, ( i ) => _warp( sheenFc( i ), sampleRate ) ), cutAirR = new _Slow( n, ( i ) => _warp( sheenFc( i ) * 1.04, sampleRate ) );

	for ( let i = 0; i < n; i ++ ) {

		const env = envelope.next(), sweepShape = shape.next();
		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;

		bodyL.tune( cutBodyL.next() );
		bodyR.tune( cutBodyR.next() );
		airL.tune( cutAirL.next() );
		airR.tune( cutAirR.next() );

		const left = bodyL.band( pinkL.next( wL ) * 0.72 + wL * 0.28 ) + airL.band( wL ) * sweepShape * 0.26;
		const right = bodyR.band( pinkR.next( wR ) * 0.72 + wR * 0.28 ) + airR.band( wR ) * sweepShape * 0.26;

		// Subtle sub-bass sweep reinforcing physical camera motion
		subPhase += TWO_PI * ( 48 + 78 * sweepShape ) * pitch / sampleRate;
		const sub = Math.sin( subPhase ) * swell.next() * 0.32;

		rawL[ i ] = left * env + sub;
		rawR[ i ] = right * env + sub;

	}

}

/**
 * Synthesizes `UI_POP` raw stereo buffers.
 *
 * @private
 * @param {Float32Array} rawL - Left output buffer.
 * @param {Float32Array} rawR - Right output buffer.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {number} pitch - Pitch multiplier.
 * @param {Function} rng - Deterministic PRNG.
 */
function _synthUiPop( rawL, rawR, sampleRate, pitch, rng ) {

	const n = rawL.length;
	const duration = n / sampleRate;
	const tickL = new _Filter( 1.8, _warp( 3200 * pitch, sampleRate ) ), tickR = new _Filter( 1.8, _warp( 3200 * pitch, sampleRate ) );

	const detune = 0.985 + rng() * 0.03;
	const bodyDecay = Math.max( 0.015, duration * 0.26 );

	const attack = new _Fall( 0.0007, sampleRate ), body = new _Fall( bodyDecay, sampleRate ), harmonics = new _Fall( bodyDecay * 0.45, sampleRate );
	const bend = new _Fall( Math.max( 1e-4, Math.min( 0.024, duration * 0.24 ) ), sampleRate );
	const click = new _Fall( Math.max( 1e-4, Math.min( 0.0055, duration * 0.1 ) ), sampleRate );
	const clickTone = new _Tone( 2450 * pitch * detune, sampleRate, rng() * TWO_PI );

	let phaseL = 0;
	let phaseR = 0;

	for ( let i = 0; i < n; i ++ ) {

		const env = ( 1 - attack.next() ) * body.next();

		// Crisp upward pitch-bent bubble sine (340Hz -> 810Hz)
		const freq = ( 340 + 470 * ( 1 - bend.next() ) ) * pitch * detune;

		phaseL += ( TWO_PI * freq * 0.997 ) / sampleRate;
		phaseR += ( TWO_PI * freq * 1.003 ) / sampleRate;

		const harmEnv = harmonics.next();
		const toneL = ( Math.sin( phaseL ) + 0.26 * Math.sin( phaseL * 2 ) * harmEnv + 0.08 * Math.sin( phaseL * 3 ) * harmEnv ) * env;
		const toneR = ( Math.sin( phaseR ) + 0.26 * Math.sin( phaseR * 2 ) * harmEnv + 0.08 * Math.sin( phaseR * 3 ) * harmEnv ) * env;

		// Short harmonic click transient right at onset
		const clickEnv = click.next(), tone = clickTone.next() * 0.34;
		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;

		rawL[ i ] = toneL + ( tone + tickL.band( wL ) * 0.42 ) * clickEnv;
		rawR[ i ] = toneR + ( tone + tickR.band( wR ) * 0.42 ) * clickEnv;

	}

	_fade( rawL, rawR, Math.min( Math.round( sampleRate * 0.008 ), Math.floor( n * 0.2 ) ) );

}

/**
 * Synthesizes `SUB_IMPACT` raw stereo buffers.
 *
 * @private
 * @param {Float32Array} rawL - Left output buffer.
 * @param {Float32Array} rawR - Right output buffer.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {number} pitch - Pitch multiplier.
 * @param {Function} rng - Deterministic PRNG.
 */
function _synthSubImpact( rawL, rawR, sampleRate, pitch, rng ) {

	const n = rawL.length;
	const duration = n / sampleRate;

	const pinkL = new _Pink(), pinkR = new _Pink();
	const slamL = new _Filter( 0.9 ), slamR = new _Filter( 0.9 );
	const tailL = new _Filter( 0.85, _warp( 195 * pitch, sampleRate ) ), tailR = new _Filter( 0.85, _warp( 210 * pitch, sampleRate ) );

	const detune = 0.985 + rng() * 0.03;
	const subTailTau = Math.max( 0.08, duration * 0.36 );
	const fall = ( tau ) => new _Fall( tau, sampleRate );

	const subAttack = fall( 0.0014 ), subTail = fall( subTailTau ), subDrop = fall( _clamp( duration * 0.16, 0.06, 0.26 ) ), subHarmonic = fall( subTailTau * 0.45 );
	const punchAttack = fall( 0.0006 ), punchTail = fall( 0.028 ), punchDrop = fall( 0.012 );
	const slam = fall( 0.035 ), rumbleAttack = fall( 0.012 ), rumbleTail = fall( duration * 0.42 );
	const slamFc = ( i ) => ( 180 + 920 * Math.exp( - i / sampleRate / 0.025 ) ) * pitch;
	const cutL = new _Slow( n, ( i ) => _warp( slamFc( i ), sampleRate ) ), cutR = new _Slow( n, ( i ) => _warp( slamFc( i ) * 1.03, sampleRate ) );

	let subPhase = 0;
	let punchPhase = 0;

	for ( let i = 0; i < n; i ++ ) {

		// 1. Deep cinematic 90Hz -> 32Hz sub pitch drop
		subPhase += TWO_PI * ( 32 + 58 * subDrop.next() ) * pitch * detune / sampleRate;
		const sub = ( Math.sin( subPhase ) + Math.sin( subPhase * 2 ) * 0.24 * subHarmonic.next() ) * ( 1 - subAttack.next() ) * subTail.next() * 0.85;

		// 2. Transient chest thump right at impact
		punchPhase += TWO_PI * ( 72 + 165 * punchDrop.next() ) * pitch / sampleRate;
		const punch = Math.sin( punchPhase ) * ( 1 - punchAttack.next() ) * punchTail.next() * 0.55;

		// 3. Filtered stereo impact slam + dark cinematic rumble tail
		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;
		const slamEnv = slam.next() * 0.45, rumbleEnv = ( 1 - rumbleAttack.next() ) * rumbleTail.next() * 0.36;
		slamL.tune( cutL.next() );
		slamR.tune( cutR.next() );

		rawL[ i ] = sub + punch + slamL.low( wL ) * slamEnv + tailL.low( pinkL.next( wL ) ) * rumbleEnv;
		rawR[ i ] = sub + punch + slamR.low( wR ) * slamEnv + tailR.low( pinkR.next( wR ) ) * rumbleEnv;

	}

	_fade( rawL, rawR, Math.min( Math.round( sampleRate * 0.04 ), Math.floor( n * 0.15 ) ) );

}

/**
 * Synthesizes `FOOTSTEP_HARD` raw stereo buffers.
 *
 * @private
 * @param {Float32Array} rawL - Left output buffer.
 * @param {Float32Array} rawR - Right output buffer.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {number} pitch - Pitch multiplier.
 * @param {Function} rng - Deterministic PRNG.
 */
function _synthFootstepHard( rawL, rawR, sampleRate, pitch, rng ) {

	const n = rawL.length;
	const duration = n / sampleRate;

	const gritL = new _Filter( 1.5, _warp( 1250 * pitch * 0.96, sampleRate ) ), gritR = new _Filter( 1.5, _warp( 1250 * pitch * 1.04, sampleRate ) );
	const roomL = new _Filter( 1.1, _warp( 680 * pitch, sampleRate ) ), roomR = new _Filter( 1.1, _warp( 740 * pitch, sampleRate ) );

	const toeOffset = Math.min( duration * 0.25, 0.018 + rng() * 0.008 );
	const mode1 = ( 215 + rng() * 55 ) * pitch;
	const mode2 = ( 490 + rng() * 110 ) * pitch;
	const mode3 = ( 980 + rng() * 220 ) * pitch;
	const heelBase = ( 105 + rng() * 25 ) * pitch;

	const fall = ( tau ) => new _Fall( tau, sampleRate ), tone = ( hz, phase ) => new _Tone( hz, sampleRate, phase );
	const phase1 = rng() * 0.5, phase2 = rng() * 0.5;
	const tone1L = tone( mode1 * 0.996, phase1 ), tone1R = tone( mode1 * 1.004, phase1 + 0.25 );
	const tone2L = tone( mode2 * 1.003, phase2 ), tone2R = tone( mode2 * 0.997, phase2 + 0.35 );
	const tone3 = tone( mode3, rng() * TWO_PI );

	const heelAttack = fall( 0.0005 ), heelTail = fall( 0.015 ), heelDrop = fall( 0.008 ), grit = fall( 0.009 ), modeAttack = fall( 0.001 );
	const mode1Tail = fall( Math.min( 0.055, duration * 0.42 ) ), mode2Tail = fall( Math.min( 0.036, duration * 0.32 ) ), mode3Tail = fall( Math.min( 0.022, duration * 0.22 ) );
	const roomAttack = fall( 0.004 ), roomTail = fall( Math.min( 0.065, duration * 0.45 ) );
	let toe = null;
	let heelPhase = 0;

	for ( let i = 0; i < n; i ++ ) {

		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;

		// 1. Heel-strike low impact thud
		heelPhase += TWO_PI * heelBase * ( 0.62 + 0.38 * heelDrop.next() ) / sampleRate;
		const heelThud = Math.sin( heelPhase ) * ( 1 - heelAttack.next() ) * heelTail.next() * 0.68;

		// 2. Heel contact crunch + secondary sole/toe slap impulse
		if ( toe === null && i / sampleRate >= toeOffset ) {

			toe = fall( 0.014 );
			toe.value = Math.exp( - ( i / sampleRate - toeOffset ) / 0.014 );
			gritL.tune( _warp( 1850 * pitch * 0.96, sampleRate ) );
			gritR.tune( _warp( 1850 * pitch * 1.04, sampleRate ) );

		}

		const gritEnv = ( grit.next() + ( toe !== null ? toe.next() * 0.48 : 0 ) ) * 0.72;

		// 3. Woody / concrete floor & room modal resonance
		const modeIn = 1 - modeAttack.next();
		const modeEnv1 = modeIn * mode1Tail.next() * 0.26, modeEnv2 = modeIn * mode2Tail.next() * 0.16;
		const ring = tone3.next() * mode3Tail.next() * 0.08;

		// Early concrete room diffuse decay
		const roomEnv = ( 1 - roomAttack.next() ) * roomTail.next() * 0.22;

		rawL[ i ] = heelThud + gritL.band( wL ) * gritEnv + tone1L.next() * modeEnv1 + tone2L.next() * modeEnv2 + ring + roomL.band( wL ) * roomEnv;
		rawR[ i ] = heelThud + gritR.band( wR ) * gritEnv + tone1R.next() * modeEnv1 + tone2R.next() * modeEnv2 + ring + roomR.band( wR ) * roomEnv;

	}

	_fade( rawL, rawR, Math.min( Math.round( sampleRate * 0.012 ), Math.floor( n * 0.2 ) ) );

}

/**
 * Synthesizes `SHUTTER_CLICK` raw stereo buffers.
 *
 * @private
 * @param {Float32Array} rawL - Left output buffer.
 * @param {Float32Array} rawR - Right output buffer.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {number} pitch - Pitch multiplier.
 * @param {Function} rng - Deterministic PRNG.
 */
function _synthShutterClick( rawL, rawR, sampleRate, pitch, rng ) {

	const n = rawL.length;
	const duration = n / sampleRate;

	const secondClickTime = Math.min( duration * 0.36, 0.036 + rng() * 0.008 );
	const scale = pitch * ( 0.96 + rng() * 0.08 );
	const phase1 = rng() * TWO_PI, phase2 = rng() * TWO_PI, phase3 = rng() * TWO_PI;

	const filter = ( q, hz ) => new _Filter( q, _warp( hz * scale, sampleRate ) );
	const tone = ( hz, phase ) => new _Tone( hz * scale, sampleRate, phase ), fall = ( tau ) => new _Fall( tau, sampleRate );
	const snap1L = filter( 1.9, 3400 ), snap1R = filter( 1.9, 3550 ), snap2L = filter( 2.2, 4300 ), snap2R = filter( 2.2, 4100 );
	const metal1 = tone( 1950, phase1 ), metal2 = tone( 4150, phase2 ), metal3 = tone( 6200, phase3 ), body1 = tone( 420 ), body2 = tone( 560 );
	const latch2 = tone( 4150 * 1.12, phase2 * 1.12 ), latch3 = tone( 6200 * 1.08, phase3 * 1.08 );
	const env1 = fall( 0.0055 ), bodyEnv1 = fall( 0.011 ), env2 = fall( 0.0075 ), bodyEnv2 = fall( 0.013 );
	const second = Math.ceil( secondClickTime * sampleRate );
	const late = second / sampleRate - secondClickTime;
	env2.value = Math.exp( - late / 0.0075 );
	bodyEnv2.value = Math.exp( - late / 0.013 );

	for ( let i = 0; i < n; i ++ ) {

		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;

		// First transient: front shutter curtain / clapperboard strike
		const env = env1.next();
		const ring = ( metal1.next() * 0.32 + metal2.next() * 0.24 + metal3.next() * 0.14 ) * env + body1.next() * bodyEnv1.next() * 0.35;

		rawL[ i ] = snap1L.band( wL ) * env * 0.85 + ring;
		rawR[ i ] = snap1R.band( wR ) * env * 0.85 + ring;

		// Second transient: rear curtain / mechanical latch return
		const latch = latch2.next() * 0.25 + latch3.next() * 0.18;

		if ( i >= second ) {

			const again = env2.next(), ring2 = latch * again + body2.next() * bodyEnv2.next() * 0.26;
			rawL[ i ] += snap2L.band( wL ) * again * 0.72 + ring2;
			rawR[ i ] += snap2R.band( wR ) * again * 0.72 + ring2;

		}

	}

	_fade( rawL, rawR, Math.min( Math.round( sampleRate * 0.008 ), Math.floor( n * 0.2 ) ) );

}

/**
 * Synthesizes `RISER_TENSION` raw stereo buffers.
 *
 * @private
 * @param {Float32Array} rawL - Left output buffer.
 * @param {Float32Array} rawR - Right output buffer.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {number} pitch - Pitch multiplier.
 * @param {Function} rng - Deterministic PRNG.
 */
function _synthRiserTension( rawL, rawR, sampleRate, pitch, rng ) {

	const n = rawL.length;
	const invN = n > 1 ? 1 / ( n - 1 ) : 1;

	const pinkL = new _Pink(), pinkR = new _Pink();
	const swellL = new _Filter( 3.0 ), swellR = new _Filter( 3.0 );

	const detune = 0.985 + rng() * 0.03;
	const cutoffU = 0.965;
	let phaseL = rng() * TWO_PI;
	let phaseR = phaseL + 0.15;
	let fifthPhase = rng() * TWO_PI;
	let lfoPhase = 0;

	// Accelerating harmonic riser oscillators, and an upward swept resonant noise swell
	const step = new _Slow( n, ( i ) => TWO_PI * 92 * Math.pow( 8.0, ( i * invN ) ** 2 ) * pitch * detune / sampleRate );
	const noiseFc = ( i ) => 220 * Math.pow( 28, i * invN ) * pitch;
	const cutL = new _Slow( n, ( i ) => _warp( noiseFc( i ) * 0.97, sampleRate ) ), cutR = new _Slow( n, ( i ) => _warp( noiseFc( i ) * 1.03, sampleRate ) );

	for ( let i = 0; i < n; i ++ ) {

		const u = i * invN;

		// Exponential tension swell culminating in a crisp cutoff at cutoffU
		let env;

		if ( u <= cutoffU ) {

			env = 0.04 + 0.96 * Math.pow( u / cutoffU, 1.85 );

		} else {

			const tail = ( 1 - u ) / Math.max( 1e-6, 1 - cutoffU );
			env = tail * tail;

		}

		const turn = step.next();
		const spread = 0.004 + 0.012 * u;

		phaseL += turn * ( 1 - spread );
		phaseR += turn * ( 1 + spread );
		fifthPhase += turn * 1.5;

		// Accelerating tension pulse modulation
		lfoPhase += TWO_PI * ( 3.0 + 15.0 * u * u ) / sampleRate;
		const pulse = 0.48 * ( 0.78 + 0.22 * Math.sin( lfoPhase ) );
		const fifth = 0.28 * Math.sin( fifthPhase );

		const toneL = ( Math.sin( phaseL ) + ( 0.42 * Math.sin( phaseL * 2 ) + fifth ) * u ) * pulse;
		const toneR = ( Math.sin( phaseR ) + ( 0.42 * Math.sin( phaseR * 2 ) + fifth ) * u ) * pulse;

		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;
		swellL.tune( cutL.next() );
		swellR.tune( cutR.next() );

		rawL[ i ] = ( toneL + swellL.band( pinkL.next( wL ) * 0.65 + wL * 0.35 ) * 0.68 ) * env;
		rawR[ i ] = ( toneR + swellR.band( pinkR.next( wR ) * 0.65 + wR * 0.35 ) * 0.68 ) * env;

	}

}

/**
 * Synthesizes `RAIN_BED` raw stereo buffers.
 *
 * @private
 * @param {Float32Array} rawL - Left output buffer.
 * @param {Float32Array} rawR - Right output buffer.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {number} pitch - Pitch multiplier.
 * @param {Function} rng - Deterministic PRNG.
 */
function _synthRainBed( rawL, rawR, sampleRate, pitch, rng ) {

	const n = rawL.length;
	const duration = n / sampleRate;

	const pinkL = new _Pink(), pinkR = new _Pink();
	const sheetL = new _Filter( 1.35, _warp( 1450 * pitch, sampleRate ) ), sheetR = new _Filter( 1.35, _warp( 1520 * pitch, sampleRate ) );
	const mistL = new _Filter( 1.5, _warp( 3200 * pitch, sampleRate ) ), mistR = new _Filter( 1.5, _warp( 3350 * pitch, sampleRate ) );

	const lfoPhaseL = rng() * TWO_PI;
	const lfoPhaseR = rng() * TWO_PI;
	const swayL = new _Slow( n, ( i ) => 0.85 + 0.15 * Math.sin( TWO_PI * 0.24 * i / sampleRate + lfoPhaseL ) );
	const swayR = new _Slow( n, ( i ) => 0.85 + 0.15 * Math.sin( TWO_PI * 0.31 * i / sampleRate + lfoPhaseR ) );

	// 1. Continuous stereo rain sheet
	for ( let i = 0; i < n; i ++ ) {

		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;
		const pL = pinkL.next( wL );
		const pR = pinkR.next( wR );

		rawL[ i ] = ( sheetL.band( pL * 0.72 + wL * 0.28 ) + mistL.band( pL * 0.5 + wL * 0.5 ) * 0.28 ) * swayL.next() * 0.56;
		rawR[ i ] = ( sheetR.band( pR * 0.72 + wR * 0.28 ) + mistR.band( pR * 0.5 + wR * 0.5 ) * 0.28 ) * swayR.next() * 0.56;

	}

	// 2. Deterministic randomized stereo droplet pings (upward-chirping bubble resonances)
	const dropletCount = Math.max( 3, Math.round( duration * 18 ) );

	for ( let d = 0; d < dropletCount; d ++ ) {

		const startSample = Math.floor( rng() * n );
		const dropPan = rng() * 1.7 - 0.85;
		const dropTheta = ( dropPan + 1 ) * 0.25 * Math.PI;
		const dropGainL = Math.cos( dropTheta );
		const dropGainR = Math.sin( dropTheta );
		const baseFreq = ( 950 + rng() * 2250 ) * pitch;
		const decaySec = 0.008 + rng() * 0.016;
		const dropAmp = 0.14 + rng() * 0.22;
		const dropSamples = Math.min( n - startSample, Math.max( 1, Math.round( decaySec * 5 * sampleRate ) ) );

		const attack = new _Fall( 0.0005, sampleRate ), tail = new _Fall( decaySec, sampleRate ), chirp = new _Fall( 0.007, sampleRate ), splash = new _Fall( 0.0025, sampleRate );
		let phase = 0;

		for ( let j = 0; j < dropSamples; j ++ ) {

			// Authentic rising bubble chirp
			phase += TWO_PI * baseFreq * ( 1 + 0.42 * ( 1 - chirp.next() ) ) / sampleRate;
			const env = ( 1 - attack.next() ) * tail.next();
			const sig = ( Math.sin( phase ) * env + Math.sin( phase * 2.13 ) * splash.next() * 0.28 ) * dropAmp;

			rawL[ startSample + j ] += sig * dropGainL;
			rawR[ startSample + j ] += sig * dropGainR;

		}

	}

	// Smooth boundary fades to prevent edge clicks
	_fade( rawL, rawR, Math.min( Math.round( sampleRate * 0.035 ), Math.floor( n * 0.12 ) ), true );

}

/**
 * Synthesizes `OCEAN_SURF` raw stereo buffers.
 *
 * @private
 * @param {Float32Array} rawL - Left output buffer.
 * @param {Float32Array} rawR - Right output buffer.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {number} pitch - Pitch multiplier.
 * @param {Function} rng - Deterministic PRNG.
 */
function _synthOceanSurf( rawL, rawR, sampleRate, pitch, rng ) {

	const n = rawL.length;
	const duration = n / sampleRate;

	// Rolling wave period adapts cleanly for shorter buffers while staying slow on long beds
	const wavePeriod = _clamp( duration * 0.72, 0.85, 4.4 );
	const phaseOffset = rng() * TWO_PI;
	const stereoLag = 0.32 + rng() * 0.18;

	/**
	 * Everything of one side except for its white noise.
	 */
	function side( lag ) {

		const angle = ( i ) => TWO_PI * i / sampleRate / wavePeriod + phaseOffset + lag;

		// Slow rolling stereo swell with secondary harmonic for asymmetric crest + recession
		const swell = ( i ) => _clamp( 0.25 + 0.75 * Math.pow( 0.5 + 0.5 * Math.sin( angle( i ) ) + 0.15 * Math.sin( angle( i ) * 2 - 0.6 ), 1.4 ), 0.15, 1.15 );

		// Filtered foam wash & surf fizz riding slightly behind the swell crest
		const crest = ( i ) => Math.pow( _clamp( 0.5 + 0.5 * Math.sin( angle( i ) - 0.55 ), 0, 1 ), 1.7 );

		const env = new _Slow( n, swell ), foamEnv = new _Slow( n, crest );
		const cutRumble = new _Slow( n, ( i ) => _warp( ( 105 + 260 * swell( i ) ) * pitch, sampleRate ) );
		const cutFoam = new _Slow( n, ( i ) => _warp( ( 620 + 2150 * crest( i ) ) * pitch, sampleRate ) );
		const pink = new _Pink(), rumble = new _Filter( 0.8 ), foam = new _Filter( 0.95 );

		return ( white ) => {

			const p = pink.next( white );
			rumble.tune( cutRumble.next() );
			foam.tune( cutFoam.next() );
			return rumble.low( p ) * env.next() * 0.72 + foam.band( p * 0.55 + white * 0.45 ) * ( 0.22 + 0.78 * foamEnv.next() ) * 0.55;

		};

	}

	const left = side( 0 ), right = side( stereoLag );

	for ( let i = 0; i < n; i ++ ) {

		rawL[ i ] = left( rng() * 2 - 1 );
		rawR[ i ] = right( rng() * 2 - 1 );

	}

	_fade( rawL, rawR, Math.min( Math.round( sampleRate * 0.045 ), Math.floor( n * 0.12 ) ), true );

}

/**
 * Synthesizes a deterministic stereo procedural sound effect from {@link SFX_PRESETS}.
 *
 * Uses a pure Mulberry32 PRNG so identical inputs always yield bit-for-bit identical output.
 * Samples are normalized, equal-power panned, gain-scaled, and soft-limited safely within `[-1, 1]`.
 *
 * @param {string} presetName - Preset key from {@link SFX_PRESETS}.
 * @param {Object} [options={}] - Synthesis options.
 * @param {number} [options.duration] - Duration in seconds (defaults to the preset's `defaultDuration`).
 * @param {number} [options.sampleRate=44100] - Sample rate in Hz.
 * @param {number} [options.pitch=1.0] - Positive frequency/pitch scale multiplier.
 * @param {number} [options.gain=0.85] - Output gain multiplier (`>= 0`).
 * @param {number} [options.pan=0] - Stereo pan in `[-1, 1]` (`-1` hard left, `0` center, `+1` hard right).
 * @param {number} [options.seed=1] - Deterministic Mulberry32 seed.
 * @return {Object} Synthesized stereo audio `{ left, right, sampleRate, duration, preset, peak }`.
 */
function synthesizeSFX( presetName, options = {} ) {

	const meta = typeof presetName === 'string' && Object.prototype.hasOwnProperty.call( SFX_PRESETS, presetName )
		? SFX_PRESETS[ presetName ]
		: null;

	if ( ! meta ) {

		throw new Error( `synthesizeSFX: Unknown preset "${ presetName }". Expected one of: ${ Object.keys( SFX_PRESETS ).join( ', ' ) }.` );

	}

	const duration = options.duration !== undefined ? options.duration : meta.defaultDuration;
	const sampleRate = options.sampleRate !== undefined ? Math.round( options.sampleRate ) : DEFAULT_SAMPLE_RATE;
	const pitch = options.pitch !== undefined ? options.pitch : 1.0;
	const gain = options.gain !== undefined ? options.gain : 0.85;
	const pan = options.pan !== undefined ? options.pan : 0;
	const seed = options.seed !== undefined ? options.seed : 1;

	if ( ! Number.isFinite( duration ) || duration <= 0 ) {

		throw new Error( `synthesizeSFX: Invalid duration (${ duration }); expected a positive finite number.` );

	}

	if ( ! Number.isFinite( sampleRate ) || sampleRate <= 0 ) {

		throw new Error( `synthesizeSFX: Invalid sampleRate (${ sampleRate }); expected a positive finite number.` );

	}

	if ( ! Number.isFinite( pitch ) || pitch <= 0 ) {

		throw new Error( `synthesizeSFX: Invalid pitch (${ pitch }); expected a positive finite number.` );

	}

	if ( ! Number.isFinite( gain ) || gain < 0 ) {

		throw new Error( `synthesizeSFX: Invalid gain (${ gain }); expected a non-negative finite number.` );

	}

	if ( ! Number.isFinite( pan ) ) {

		throw new Error( `synthesizeSFX: Invalid pan (${ pan }); expected a finite number in [-1, 1].` );

	}

	if ( ! Number.isFinite( seed ) ) {

		throw new Error( `synthesizeSFX: Invalid seed (${ seed }); expected a finite number.` );

	}

	const numSamples = Math.max( 1, Math.round( duration * sampleRate ) );
	const rawL = new Float32Array( numSamples );
	const rawR = new Float32Array( numSamples );
	const rng = _mulberry32( Math.trunc( seed ) >>> 0 );

	switch ( presetName ) {

		case 'WHOOSH_TRANSITION':
			_synthWhooshTransition( rawL, rawR, sampleRate, pitch, rng );
			break;

		case 'UI_POP':
			_synthUiPop( rawL, rawR, sampleRate, pitch, rng );
			break;

		case 'SUB_IMPACT':
			_synthSubImpact( rawL, rawR, sampleRate, pitch, rng );
			break;

		case 'FOOTSTEP_HARD':
			_synthFootstepHard( rawL, rawR, sampleRate, pitch, rng );
			break;

		case 'SHUTTER_CLICK':
			_synthShutterClick( rawL, rawR, sampleRate, pitch, rng );
			break;

		case 'RISER_TENSION':
			_synthRiserTension( rawL, rawR, sampleRate, pitch, rng );
			break;

		case 'RAIN_BED':
			_synthRainBed( rawL, rawR, sampleRate, pitch, rng );
			break;

		case 'OCEAN_SURF':
			_synthOceanSurf( rawL, rawR, sampleRate, pitch, rng );
			break;

	}

	// Normalize dry stereo synthesis to a consistent nominal peak before pan & gain staging
	let rawPeak = 0;

	for ( let i = 0; i < numSamples; i ++ ) {

		const l = Number.isFinite( rawL[ i ] ) ? rawL[ i ] : 0;
		const r = Number.isFinite( rawR[ i ] ) ? rawR[ i ] : 0;
		rawL[ i ] = l;
		rawR[ i ] = r;
		const absL = l < 0 ? - l : l;
		const absR = r < 0 ? - r : r;
		if ( absL > rawPeak ) rawPeak = absL;
		if ( absR > rawPeak ) rawPeak = absR;

	}

	const normScale = rawPeak > 1e-8 ? 1.0 / rawPeak : 0;
	const clampedPan = _clamp( pan, - 1, 1 );
	const absPan = clampedPan < 0 ? - clampedPan : clampedPan;
	const panTheta = ( clampedPan + 1 ) * 0.25 * Math.PI;
	const panGainL = clampedPan >= 1 ? 0 : Math.cos( panTheta );
	const panGainR = clampedPan <= - 1 ? 0 : Math.sin( panTheta );

	const left = new Float32Array( numSamples );
	const right = new Float32Array( numSamples );
	let peak = 0;

	for ( let i = 0; i < numSamples; i ++ ) {

		const dryL = rawL[ i ] * normScale;
		const dryR = rawR[ i ] * normScale;
		const mono = 0.5 * ( dryL + dryR );

		// Preserve full stereo width at center; progressively fold toward mono as pan moves to extremes
		const srcL = dryL * ( 1 - absPan ) + mono * absPan;
		const srcR = dryR * ( 1 - absPan ) + mono * absPan;

		const outL = _softLimit( srcL * panGainL * gain );
		const outR = _softLimit( srcR * panGainR * gain );
		left[ i ] = outL;
		right[ i ] = outR;

		const absL = outL < 0 ? - outL : outL;
		const absR = outR < 0 ? - outR : outR;
		if ( absL > peak ) peak = absL;
		if ( absR > peak ) peak = absR;

	}

	return {
		left,
		right,
		sampleRate,
		duration: numSamples / sampleRate,
		preset: presetName,
		peak
	};

}

/**
 * Mixes an array of timed SFX event descriptors into stereo `Float32Array` buffers
 * with exact sample-offset placement and optional mastering soft-clipping limiter.
 *
 * @param {Array<Object>} events - Timed event descriptors `[{ type, time, duration?, gain?, pan?, pitch?, seed? }]`.
 * @param {Object} [options={}] - Mixing options.
 * @param {number} [options.duration] - Total output duration in seconds (auto-computed from events when omitted).
 * @param {number} [options.sampleRate=44100] - Sample rate in Hz.
 * @param {boolean} [options.softLimit=true] - Apply smooth `tanh` mastering soft limiter to keep peaks inside `[-1, 1]`.
 * @param {number} [options.seed=1] - Base deterministic seed used when an event omits `seed`.
 * @return {Object} Mixed stereo audio `{ left, right, sampleRate, duration, eventCount, peak }`.
 */
function mixStereoEvents( events, options = {} ) {

	if ( ! Array.isArray( events ) ) {

		throw new Error( 'mixStereoEvents: Expected events to be an array.' );

	}

	const sampleRate = options.sampleRate !== undefined ? Math.round( options.sampleRate ) : DEFAULT_SAMPLE_RATE;
	const softLimit = options.softLimit !== undefined ? Boolean( options.softLimit ) : true;
	const baseSeed = options.seed !== undefined ? options.seed : 1;

	if ( ! Number.isFinite( sampleRate ) || sampleRate <= 0 ) {

		throw new Error( `mixStereoEvents: Invalid sampleRate (${ sampleRate }); expected a positive finite number.` );

	}

	if ( ! Number.isFinite( baseSeed ) ) {

		throw new Error( `mixStereoEvents: Invalid seed (${ baseSeed }); expected a finite number.` );

	}

	// Validate events and determine auto-computed end time
	let autoDuration = 0;

	for ( let i = 0; i < events.length; i ++ ) {

		const ev = events[ i ];

		if ( ! ev || typeof ev !== 'object' ) {

			throw new Error( `mixStereoEvents: events[${ i }] must be an object.` );

		}

		const meta = typeof ev.type === 'string' && Object.prototype.hasOwnProperty.call( SFX_PRESETS, ev.type )
			? SFX_PRESETS[ ev.type ]
			: null;

		if ( ! meta ) {

			throw new Error( `mixStereoEvents: events[${ i }].type "${ ev.type }" is not a valid SFX preset.` );

		}

		const time = ev.time !== undefined ? ev.time : 0;

		if ( ! Number.isFinite( time ) || time < 0 ) {

			throw new Error( `mixStereoEvents: events[${ i }].time (${ time }) must be a non-negative finite number.` );

		}

		const evDuration = ev.duration !== undefined ? ev.duration : meta.defaultDuration;

		if ( ! Number.isFinite( evDuration ) || evDuration <= 0 ) {

			throw new Error( `mixStereoEvents: events[${ i }].duration (${ evDuration }) must be a positive finite number.` );

		}

		const end = time + evDuration;
		if ( end > autoDuration ) autoDuration = end;

	}

	const duration = options.duration !== undefined ? options.duration : autoDuration;

	if ( ! Number.isFinite( duration ) || duration < 0 ) {

		throw new Error( `mixStereoEvents: Invalid duration (${ duration }); expected a non-negative finite number.` );

	}

	const numSamples = duration > 0 ? Math.max( 1, Math.round( duration * sampleRate ) ) : 0;
	const left = new Float32Array( numSamples );
	const right = new Float32Array( numSamples );

	let mixedCount = 0;

	for ( let i = 0; i < events.length; i ++ ) {

		const ev = events[ i ];
		const time = ev.time !== undefined ? ev.time : 0;
		const startSample = Math.round( time * sampleRate );

		if ( startSample >= numSamples ) continue;

		const evSeed = ev.seed !== undefined
			? ev.seed
			: ( ( Math.trunc( baseSeed ) + Math.imul( i + 1, 2654435761 ) ) >>> 0 );

		const sfx = synthesizeSFX( ev.type, {
			duration: ev.duration,
			sampleRate,
			pitch: ev.pitch !== undefined ? ev.pitch : 1.0,
			gain: ev.gain !== undefined ? ev.gain : 0.85,
			pan: ev.pan !== undefined ? ev.pan : 0,
			seed: evSeed
		} );

		const copyLen = Math.min( sfx.left.length, numSamples - startSample );

		for ( let j = 0; j < copyLen; j ++ ) {

			left[ startSample + j ] += sfx.left[ j ];
			right[ startSample + j ] += sfx.right[ j ];

		}

		mixedCount ++;

	}

	let peak = 0;

	for ( let i = 0; i < numSamples; i ++ ) {

		const l = softLimit ? _softLimit( left[ i ] ) : ( Number.isFinite( left[ i ] ) ? left[ i ] : 0 );
		const r = softLimit ? _softLimit( right[ i ] ) : ( Number.isFinite( right[ i ] ) ? right[ i ] : 0 );
		left[ i ] = l;
		right[ i ] = r;

		const absL = l < 0 ? - l : l;
		const absR = r < 0 ? - r : r;
		if ( absL > peak ) peak = absL;
		if ( absR > peak ) peak = absR;

	}

	return {
		left,
		right,
		sampleRate,
		duration: numSamples / sampleRate,
		eventCount: mixedCount,
		peak
	};

}

/**
 * High-level studio soundscape renderer that layers an optional procedural music track
 * (`generateSynthTrack`), timed stereo SFX events (`mixStereoEvents`), and an optional
 * stereo ambient bed (`RAIN_BED` or `OCEAN_SURF`), applies a mastering stereo soft-clipping
 * limiter, encodes a valid 16-bit stereo RIFF/WAVE buffer, and optionally writes it to disk.
 *
 * @param {Array<Object>} [events=[]] - Timed SFX event descriptors `[{ type, time, duration?, gain?, pan?, pitch?, seed? }]`.
 * @param {Object} [options={}] - Soundscape rendering options.
 * @param {number} [options.duration] - Total duration in seconds (auto-computed from events, or `4.0` when beds/music are enabled without events).
 * @param {number} [options.sampleRate=44100] - Audio sample rate in Hz.
 * @param {string|null} [options.musicStyle=null] - Optional background music preset (`'CINEMA_PULSE'`, `'EXPLAINER_BEAT'`, `'AMBIENT_PAD'`, or `null`).
 * @param {number} [options.musicGain=0.35] - Background music mix gain (`>= 0`).
 * @param {number} [options.bpm=120] - Music tempo in BPM when `musicStyle` is set.
 * @param {string|null} [options.ambientPreset=null] - Optional ambient bed preset (`'RAIN_BED'`, `'OCEAN_SURF'`, or `null`).
 * @param {number} [options.ambientGain=0.3] - Ambient bed mix gain (`>= 0`).
 * @param {number} [options.sfxGain=1.0] - Master gain applied to the mixed SFX event bus (`>= 0`).
 * @param {number} [options.seed=42] - Deterministic master PRNG seed.
 * @param {boolean} [options.softLimit=true] - Apply mastering stereo soft-clipping limiter.
 * @param {number} [options.bitDepth=16] - Output WAV bit depth (`16` or `32`).
 * @param {string|null} [options.outputPath=null] - Optional filesystem path to write the rendered WAV file.
 * @return {Object} Rendered soundscape `{ wav, left, right, sampleRate, duration, eventCount, peak, outputPath }`.
 */
function renderSoundscapeFromEvents( events = [], options = {} ) {

	if ( ! Array.isArray( events ) ) {

		throw new Error( 'renderSoundscapeFromEvents: Expected events to be an array.' );

	}

	const sampleRate = options.sampleRate !== undefined ? Math.round( options.sampleRate ) : DEFAULT_SAMPLE_RATE;
	const musicStyle = options.musicStyle !== undefined ? options.musicStyle : null;
	const musicGain = options.musicGain !== undefined ? options.musicGain : 0.35;
	const bpm = options.bpm !== undefined ? options.bpm : 120;
	const ambientPreset = options.ambientPreset !== undefined ? options.ambientPreset : null;
	const ambientGain = options.ambientGain !== undefined ? options.ambientGain : 0.3;
	const sfxGain = options.sfxGain !== undefined ? options.sfxGain : 1.0;
	const seed = options.seed !== undefined ? options.seed : 42;
	const softLimit = options.softLimit !== undefined ? Boolean( options.softLimit ) : true;
	const bitDepth = options.bitDepth !== undefined ? options.bitDepth : 16;
	const outputPath = options.outputPath !== undefined && options.outputPath !== null ? options.outputPath : null;

	if ( ! Number.isFinite( sampleRate ) || sampleRate <= 0 ) {

		throw new Error( `renderSoundscapeFromEvents: Invalid sampleRate (${ sampleRate }); expected a positive finite number.` );

	}

	if ( ! Number.isFinite( musicGain ) || musicGain < 0 ) {

		throw new Error( `renderSoundscapeFromEvents: Invalid musicGain (${ musicGain }); expected a non-negative finite number.` );

	}

	if ( ! Number.isFinite( ambientGain ) || ambientGain < 0 ) {

		throw new Error( `renderSoundscapeFromEvents: Invalid ambientGain (${ ambientGain }); expected a non-negative finite number.` );

	}

	if ( ! Number.isFinite( sfxGain ) || sfxGain < 0 ) {

		throw new Error( `renderSoundscapeFromEvents: Invalid sfxGain (${ sfxGain }); expected a non-negative finite number.` );

	}

	if ( ! Number.isFinite( seed ) ) {

		throw new Error( `renderSoundscapeFromEvents: Invalid seed (${ seed }); expected a finite number.` );

	}

	if ( ambientPreset !== null && AMBIENT_BED_PRESETS.indexOf( ambientPreset ) === - 1 ) {

		throw new Error( `renderSoundscapeFromEvents: Invalid ambientPreset "${ ambientPreset }". Expected one of: ${ AMBIENT_BED_PRESETS.join( ', ' ) }, or null.` );

	}

	if ( outputPath !== null && ( typeof outputPath !== 'string' || outputPath.length === 0 ) ) {

		throw new Error( 'renderSoundscapeFromEvents: options.outputPath must be a non-empty string or null.' );

	}

	// Mix SFX events un-limited first so all beds and events share one mastering limiter pass
	const preMix = mixStereoEvents( events, {
		duration: options.duration,
		sampleRate,
		softLimit: false,
		seed
	} );

	let resolvedDuration = preMix.duration;

	if ( resolvedDuration === 0 && ( musicStyle !== null || ambientPreset !== null ) ) {

		resolvedDuration = 4.0;

	}

	const numSamples = resolvedDuration > 0 ? Math.max( 1, Math.round( resolvedDuration * sampleRate ) ) : 0;
	const left = new Float32Array( numSamples );
	const right = new Float32Array( numSamples );

	const sfxCopyLen = Math.min( numSamples, preMix.left.length );

	for ( let i = 0; i < sfxCopyLen; i ++ ) {

		left[ i ] = preMix.left[ i ] * sfxGain;
		right[ i ] = preMix.right[ i ] * sfxGain;

	}

	// Optional procedural studio music bed
	if ( musicStyle !== null && numSamples > 0 ) {

		const music = generateSynthTrack( {
			duration: numSamples / sampleRate,
			sampleRate,
			bpm,
			style: musicStyle,
			seed,
			bitDepth
		} );

		const len = Math.min( numSamples, music.left.length );

		for ( let i = 0; i < len; i ++ ) {

			left[ i ] += music.left[ i ] * musicGain;
			right[ i ] += music.right[ i ] * musicGain;

		}

	}

	// Optional continuous stereo ambient bed
	if ( ambientPreset !== null && numSamples > 0 ) {

		const ambient = synthesizeSFX( ambientPreset, {
			duration: numSamples / sampleRate,
			sampleRate,
			gain: ambientGain,
			pan: 0,
			pitch: 1.0,
			seed: ( ( Math.trunc( seed ) + 7919 ) >>> 0 )
		} );

		const len = Math.min( numSamples, ambient.left.length );

		for ( let i = 0; i < len; i ++ ) {

			left[ i ] += ambient.left[ i ];
			right[ i ] += ambient.right[ i ];

		}

	}

	// Final stereo mastering limiter & peak measurement
	let peak = 0;

	for ( let i = 0; i < numSamples; i ++ ) {

		const l = softLimit ? _softLimit( left[ i ] ) : _clamp( Number.isFinite( left[ i ] ) ? left[ i ] : 0, - 1, 1 );
		const r = softLimit ? _softLimit( right[ i ] ) : _clamp( Number.isFinite( right[ i ] ) ? right[ i ] : 0, - 1, 1 );
		left[ i ] = l;
		right[ i ] = r;

		const absL = l < 0 ? - l : l;
		const absR = r < 0 ? - r : r;
		if ( absL > peak ) peak = absL;
		if ( absR > peak ) peak = absR;

	}

	const wav = encodeWavBuffer( [ left, right ], sampleRate, bitDepth );

	if ( outputPath !== null ) {

		mkdirSync( path.dirname( path.resolve( outputPath ) ), { recursive: true } );
		writeFileSync( outputPath, wav );

	}

	return {
		wav,
		left,
		right,
		sampleRate,
		duration: numSamples / sampleRate,
		eventCount: preMix.eventCount,
		peak,
		outputPath
	};

}

/**
 * Generates deterministic alternating left/right panned `FOOTSTEP_HARD` event descriptors
 * over `[startTime, endTime)` synced to a {@link WalkCycleGenerator} cadence.
 *
 * @param {number} startTime - Start time in seconds (`>= 0`).
 * @param {number} endTime - End time in seconds (`>= startTime`).
 * @param {number} [cadenceHz=1.85] - Footfall step rate in steps per second (`> 0`).
 * @param {Object} [options={}] - Optional footstep styling parameters.
 * @param {string} [options.type='FOOTSTEP_HARD'] - Preset type for each footfall.
 * @param {number} [options.panSpread=0.22] - Stereo L/R pan offset magnitude in `[0, 1]`.
 * @param {number} [options.panOffset=0] - Base stereo center offset in `[-1, 1]`.
 * @param {string} [options.startFoot='left'] - Starting foot (`'left'` or `'right'`).
 * @param {number} [options.gain=0.75] - Base footfall gain.
 * @param {number} [options.gainVariation=0.08] - Deterministic relative per-step gain variation (`>= 0`).
 * @param {number} [options.pitch=1.0] - Base footfall pitch multiplier.
 * @param {number} [options.pitchVariation=0.06] - Deterministic relative per-step pitch variation (`>= 0`).
 * @param {number} [options.duration] - Optional per-step duration override in seconds.
 * @param {number} [options.seed=1] - Deterministic PRNG seed.
 * @return {Array<Object>} Array of timed event descriptors ready for {@link mixStereoEvents}.
 */
function generateFootstepEvents( startTime, endTime, cadenceHz = 1.85, options = {} ) {

	if ( ! Number.isFinite( startTime ) || startTime < 0 ) {

		throw new Error( `generateFootstepEvents: Invalid startTime (${ startTime }); expected a non-negative finite number.` );

	}

	if ( ! Number.isFinite( endTime ) ) {

		throw new Error( `generateFootstepEvents: Invalid endTime (${ endTime }); expected a finite number.` );

	}

	if ( ! Number.isFinite( cadenceHz ) || cadenceHz <= 0 ) {

		throw new Error( `generateFootstepEvents: Invalid cadenceHz (${ cadenceHz }); expected a positive finite number.` );

	}

	const type = options.type !== undefined ? options.type : 'FOOTSTEP_HARD';

	if ( ! Object.prototype.hasOwnProperty.call( SFX_PRESETS, type ) ) {

		throw new Error( `generateFootstepEvents: Unknown preset type "${ type }".` );

	}

	const panSpread = _clamp( options.panSpread !== undefined ? options.panSpread : 0.22, 0, 1 );
	const panOffset = _clamp( options.panOffset !== undefined ? options.panOffset : 0, - 1, 1 );
	const startFoot = options.startFoot === 'right' ? 'right' : 'left';
	const baseGain = options.gain !== undefined ? options.gain : 0.75;
	const gainVariation = Math.max( 0, options.gainVariation !== undefined ? options.gainVariation : 0.08 );
	const basePitch = options.pitch !== undefined ? options.pitch : 1.0;
	const pitchVariation = Math.max( 0, options.pitchVariation !== undefined ? options.pitchVariation : 0.06 );
	const stepDuration = options.duration !== undefined ? options.duration : SFX_PRESETS[ type ].defaultDuration;
	const seed = options.seed !== undefined ? options.seed : 1;

	if ( ! Number.isFinite( baseGain ) || baseGain < 0 ) {

		throw new Error( `generateFootstepEvents: Invalid gain (${ baseGain }); expected a non-negative finite number.` );

	}

	if ( ! Number.isFinite( basePitch ) || basePitch <= 0 ) {

		throw new Error( `generateFootstepEvents: Invalid pitch (${ basePitch }); expected a positive finite number.` );

	}

	if ( ! Number.isFinite( seed ) ) {

		throw new Error( `generateFootstepEvents: Invalid seed (${ seed }); expected a finite number.` );

	}

	if ( endTime <= startTime ) return [];

	const rng = _mulberry32( Math.trunc( seed ) >>> 0 );
	const events = [];
	const initialSide = startFoot === 'left' ? - 1 : 1;
	const stepInterval = 1 / cadenceHz;

	for ( let stepIdx = 0; ; stepIdx ++ ) {

		const time = startTime + stepIdx * stepInterval;
		if ( time >= endTime - 1e-9 ) break;

		const side = ( stepIdx & 1 ) === 0 ? initialSide : - initialSide;
		const pan = _clamp( panOffset + side * panSpread, - 1, 1 );
		const gainJitter = 1 + ( rng() * 2 - 1 ) * gainVariation;
		const pitchJitter = 1 + ( rng() * 2 - 1 ) * pitchVariation;
		const stepSeed = Math.floor( rng() * 0xFFFFFFFF ) >>> 0;

		events.push( {
			type,
			time,
			duration: stepDuration,
			gain: Math.max( 0, baseGain * gainJitter ),
			pan,
			pitch: Math.max( 0.25, basePitch * pitchJitter ),
			seed: stepSeed,
			foot: side < 0 ? 'left' : 'right'
		} );

	}

	return events;

}

export {
	SFX_PRESETS,
	synthesizeSFX,
	mixStereoEvents,
	renderSoundscapeFromEvents,
	generateFootstepEvents
};
