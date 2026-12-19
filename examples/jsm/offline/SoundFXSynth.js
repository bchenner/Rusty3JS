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
 * Creates a Paul Kellet 7-pole pink noise filter state.
 *
 * @private
 * @return {Object} Mutable pink noise state.
 */
function _createPinkState() {

	return { b0: 0, b1: 0, b2: 0, b3: 0, b4: 0, b5: 0, b6: 0 };

}

/**
 * Advances a Paul Kellet pink noise filter by one white-noise sample in `[-1, 1]`.
 *
 * @private
 * @param {Object} state - State created by `_createPinkState`.
 * @param {number} white - Input white noise sample in `[-1, 1]`.
 * @return {number} Pink noise sample roughly normalized to `[-1, 1]`.
 */
function _stepPink( state, white ) {

	state.b0 = 0.99886 * state.b0 + white * 0.0555179;
	state.b1 = 0.99332 * state.b1 + white * 0.0750759;
	state.b2 = 0.96900 * state.b2 + white * 0.1538520;
	state.b3 = 0.86650 * state.b3 + white * 0.3104856;
	state.b4 = 0.55000 * state.b4 + white * 0.5329522;
	state.b5 = - 0.7616 * state.b5 - white * 0.0168980;
	const pink = ( state.b0 + state.b1 + state.b2 + state.b3 + state.b4 + state.b5 + state.b6 + white * 0.5362 ) * 0.11;
	state.b6 = white * 0.115926;
	return pink;

}

/**
 * Creates an unconditionally stable Cytomic TPT state-variable filter state.
 *
 * @private
 * @return {Object} Mutable SVF integrator state `{ ic1eq, ic2eq }`.
 */
function _createSVFState() {

	return { ic1eq: 0, ic2eq: 0 };

}

/**
 * Steps a TPT state-variable filter and returns the selected output (`'lp'`, `'bp'`, or `'hp'`).
 * Unconditionally stable under per-sample cutoff modulation up to `0.45 * sampleRate`.
 *
 * @private
 * @param {Object} state - State created by `_createSVFState`.
 * @param {number} input - Input sample.
 * @param {number} cutoffHz - Target cutoff frequency in Hz.
 * @param {number} q - Filter resonance quality factor (`>= 0.5`).
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {string} mode - Output mode: `'lp'`, `'bp'`, or `'hp'`.
 * @return {number} Filtered output sample.
 */
function _stepSVF( state, input, cutoffHz, q, sampleRate, mode ) {

	const fc = _clamp( cutoffHz, 15, sampleRate * 0.45 );
	const k = 1 / Math.max( 0.5, q );
	const g = Math.tan( ( Math.PI * fc ) / sampleRate );
	const a1 = 1 / ( 1 + g * ( g + k ) );
	const a2 = g * a1;
	const a3 = g * a2;

	const v3 = input - state.ic2eq;
	const v1 = a1 * state.ic1eq + a2 * v3;
	const v2 = state.ic2eq + a2 * state.ic1eq + a3 * v3;
	state.ic1eq = 2 * v1 - state.ic1eq;
	state.ic2eq = 2 * v2 - state.ic2eq;

	if ( mode === 'lp' ) return v2;
	if ( mode === 'bp' ) return v1 * k;
	return input - k * v1 - v2;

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

	const pinkL = _createPinkState();
	const pinkR = _createPinkState();
	const bpL = _createSVFState();
	const bpR = _createSVFState();
	const airL = _createSVFState();
	const airR = _createSVFState();

	const centerJitter = 0.92 + rng() * 0.16;
	const peakU = 0.44 + rng() * 0.10;
	let subPhase = rng() * TWO_PI;

	for ( let i = 0; i < n; i ++ ) {

		const u = i * invN;

		// Asymmetric bell envelope peaking near peakU, zero at both boundaries
		const warpedU = u < peakU
			? 0.5 * ( u / peakU )
			: 0.5 + 0.5 * ( ( u - peakU ) / Math.max( 1e-6, 1 - peakU ) );
		const s = Math.sin( Math.PI * warpedU );
		const env = Math.pow( Math.max( 0, s ), 1.35 );

		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;
		const pL = _stepPink( pinkL, wL );
		const pR = _stepPink( pinkR, wR );
		const noiseL = pL * 0.72 + wL * 0.28;
		const noiseR = pR * 0.72 + wR * 0.28;

		// Exponential bandpass sweep peaking in the middle of the wipe
		const sweepShape = Math.pow( Math.max( 0, s ), 1.6 );
		const baseFc = ( 190 + 2350 * sweepShape ) * pitch * centerJitter;
		const bodyL = _stepSVF( bpL, noiseL, baseFc * 0.95, 2.3, sampleRate, 'bp' );
		const bodyR = _stepSVF( bpR, noiseR, baseFc * 1.05, 2.3, sampleRate, 'bp' );

		// Upper air sheen around crest
		const sheenFc = ( 1400 + 3400 * sweepShape ) * pitch;
		const sheenL = _stepSVF( airL, wL, sheenFc, 1.4, sampleRate, 'bp' ) * sweepShape * 0.26;
		const sheenR = _stepSVF( airR, wR, sheenFc * 1.04, 1.4, sampleRate, 'bp' ) * sweepShape * 0.26;

		// Subtle sub-bass sweep reinforcing physical camera motion
		const subFreq = ( 48 + 78 * sweepShape ) * pitch;
		subPhase += ( TWO_PI * subFreq ) / sampleRate;
		const sub = Math.sin( subPhase ) * Math.pow( Math.max( 0, s ), 2.0 ) * 0.32;

		rawL[ i ] = ( bodyL + sheenL ) * env + sub;
		rawR[ i ] = ( bodyR + sheenR ) * env + sub;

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
	const clickFilterL = _createSVFState();
	const clickFilterR = _createSVFState();

	const detune = 0.985 + rng() * 0.03;
	const bendTime = Math.min( 0.024, duration * 0.24 );
	const bodyDecay = Math.max( 0.015, duration * 0.26 );
	const clickDecay = Math.min( 0.0055, duration * 0.1 );
	const fadeOutSamples = Math.min( Math.round( sampleRate * 0.008 ), Math.floor( n * 0.2 ) );
	const fadeOutStart = n - fadeOutSamples;

	let phaseL = 0;
	let phaseR = 0;
	let clickPhase = rng() * TWO_PI;

	for ( let i = 0; i < n; i ++ ) {

		const t = i / sampleRate;
		const attack = 1 - Math.exp( - t / 0.0007 );
		const env = attack * Math.exp( - t / bodyDecay );

		// Crisp upward pitch-bent bubble sine (340Hz -> 810Hz)
		const bend = 1 - Math.exp( - t / Math.max( 1e-4, bendTime ) );
		const freq = ( 340 + 470 * bend ) * pitch * detune;

		phaseL += ( TWO_PI * freq * 0.997 ) / sampleRate;
		phaseR += ( TWO_PI * freq * 1.003 ) / sampleRate;

		const harmEnv = Math.exp( - t / ( bodyDecay * 0.45 ) );
		const toneL = ( Math.sin( phaseL ) + 0.26 * Math.sin( phaseL * 2 ) * harmEnv + 0.08 * Math.sin( phaseL * 3 ) * harmEnv ) * env;
		const toneR = ( Math.sin( phaseR ) + 0.26 * Math.sin( phaseR * 2 ) * harmEnv + 0.08 * Math.sin( phaseR * 3 ) * harmEnv ) * env;

		// Short harmonic click transient right at onset
		const clickEnv = Math.exp( - t / Math.max( 1e-4, clickDecay ) );
		const clickFreq = 2450 * pitch * detune;
		clickPhase += ( TWO_PI * clickFreq ) / sampleRate;
		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;
		const tickL = _stepSVF( clickFilterL, wL, 3200 * pitch, 1.8, sampleRate, 'bp' );
		const tickR = _stepSVF( clickFilterR, wR, 3200 * pitch, 1.8, sampleRate, 'bp' );
		const clickTone = Math.sin( clickPhase ) * 0.34;

		let sL = toneL + ( clickTone + tickL * 0.42 ) * clickEnv;
		let sR = toneR + ( clickTone + tickR * 0.42 ) * clickEnv;

		if ( i >= fadeOutStart && fadeOutSamples > 0 ) {

			const fade = ( n - 1 - i ) / fadeOutSamples;
			sL *= fade;
			sR *= fade;

		}

		rawL[ i ] = sL;
		rawR[ i ] = sR;

	}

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

	const pinkL = _createPinkState();
	const pinkR = _createPinkState();
	const slamL = _createSVFState();
	const slamR = _createSVFState();
	const tailL = _createSVFState();
	const tailR = _createSVFState();

	const detune = 0.985 + rng() * 0.03;
	const dropTau = _clamp( duration * 0.16, 0.06, 0.26 );
	const subTailTau = Math.max( 0.08, duration * 0.36 );
	const fadeOutSamples = Math.min( Math.round( sampleRate * 0.04 ), Math.floor( n * 0.15 ) );
	const fadeOutStart = n - fadeOutSamples;

	let subPhase = 0;
	let punchPhase = 0;

	for ( let i = 0; i < n; i ++ ) {

		const t = i / sampleRate;

		// 1. Deep cinematic 90Hz -> 32Hz sub pitch drop
		const subAttack = 1 - Math.exp( - t / 0.0014 );
		const subEnv = subAttack * Math.exp( - t / subTailTau );
		const subFreq = ( 32 + 58 * Math.exp( - t / dropTau ) ) * pitch * detune;
		subPhase += ( TWO_PI * subFreq ) / sampleRate;
		const subHarm = Math.sin( subPhase * 2 ) * 0.24 * Math.exp( - t / ( subTailTau * 0.45 ) );
		const sub = ( Math.sin( subPhase ) + subHarm ) * subEnv * 0.85;

		// 2. Transient chest thump right at impact
		const punchEnv = ( 1 - Math.exp( - t / 0.0006 ) ) * Math.exp( - t / 0.028 );
		const punchFreq = ( 72 + 165 * Math.exp( - t / 0.012 ) ) * pitch;
		punchPhase += ( TWO_PI * punchFreq ) / sampleRate;
		const punch = Math.sin( punchPhase ) * punchEnv * 0.55;

		// 3. Filtered stereo impact slam + dark cinematic rumble tail
		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;
		const pL = _stepPink( pinkL, wL );
		const pR = _stepPink( pinkR, wR );

		const slamEnv = Math.exp( - t / 0.035 );
		const slamFc = ( 180 + 920 * Math.exp( - t / 0.025 ) ) * pitch;
		const hitNoiseL = _stepSVF( slamL, wL, slamFc, 0.9, sampleRate, 'lp' ) * slamEnv * 0.45;
		const hitNoiseR = _stepSVF( slamR, wR, slamFc * 1.03, 0.9, sampleRate, 'lp' ) * slamEnv * 0.45;

		const rumbleEnv = ( 1 - Math.exp( - t / 0.012 ) ) * Math.exp( - t / ( duration * 0.42 ) );
		const rumbleL = _stepSVF( tailL, pL, 195 * pitch, 0.85, sampleRate, 'lp' ) * rumbleEnv * 0.36;
		const rumbleR = _stepSVF( tailR, pR, 210 * pitch, 0.85, sampleRate, 'lp' ) * rumbleEnv * 0.36;

		let sL = sub + punch + hitNoiseL + rumbleL;
		let sR = sub + punch + hitNoiseR + rumbleR;

		if ( i >= fadeOutStart && fadeOutSamples > 0 ) {

			const fade = ( n - 1 - i ) / fadeOutSamples;
			sL *= fade;
			sR *= fade;

		}

		rawL[ i ] = sL;
		rawR[ i ] = sR;

	}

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

	const gritL = _createSVFState();
	const gritR = _createSVFState();
	const roomL = _createSVFState();
	const roomR = _createSVFState();

	const toeOffset = Math.min( duration * 0.25, 0.018 + rng() * 0.008 );
	const mode1 = ( 215 + rng() * 55 ) * pitch;
	const mode2 = ( 490 + rng() * 110 ) * pitch;
	const mode3 = ( 980 + rng() * 220 ) * pitch;
	const heelBase = ( 105 + rng() * 25 ) * pitch;
	const fadeOutSamples = Math.min( Math.round( sampleRate * 0.012 ), Math.floor( n * 0.2 ) );
	const fadeOutStart = n - fadeOutSamples;

	let heelPhase = 0;
	let m1PhaseL = rng() * 0.5;
	let m1PhaseR = m1PhaseL + 0.25;
	let m2PhaseL = rng() * 0.5;
	let m2PhaseR = m2PhaseL + 0.35;
	let m3Phase = rng() * TWO_PI;

	for ( let i = 0; i < n; i ++ ) {

		const t = i / sampleRate;
		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;

		// 1. Heel-strike low impact thud
		const heelEnv = ( 1 - Math.exp( - t / 0.0005 ) ) * Math.exp( - t / 0.015 );
		const heelFreq = heelBase * ( 0.62 + 0.38 * Math.exp( - t / 0.008 ) );
		heelPhase += ( TWO_PI * heelFreq ) / sampleRate;
		const heelThud = Math.sin( heelPhase ) * heelEnv * 0.68;

		// 2. Heel contact crunch + secondary sole/toe slap impulse
		const heelGritEnv = Math.exp( - t / 0.009 );
		const tauToe = t - toeOffset;
		const toeEnv = tauToe >= 0 ? Math.exp( - tauToe / 0.014 ) * 0.48 : 0;
		const gritFc = ( tauToe >= 0 ? 1850 : 1250 ) * pitch;
		const gritEnv = heelGritEnv + toeEnv;

		const crunchL = _stepSVF( gritL, wL, gritFc * 0.96, 1.5, sampleRate, 'bp' ) * gritEnv * 0.72;
		const crunchR = _stepSVF( gritR, wR, gritFc * 1.04, 1.5, sampleRate, 'bp' ) * gritEnv * 0.72;

		// 3. Woody / concrete floor & room modal resonance
		const modeEnv1 = ( 1 - Math.exp( - t / 0.001 ) ) * Math.exp( - t / Math.min( 0.055, duration * 0.42 ) );
		const modeEnv2 = ( 1 - Math.exp( - t / 0.001 ) ) * Math.exp( - t / Math.min( 0.036, duration * 0.32 ) );
		const modeEnv3 = Math.exp( - t / Math.min( 0.022, duration * 0.22 ) );

		m1PhaseL += ( TWO_PI * mode1 * 0.996 ) / sampleRate;
		m1PhaseR += ( TWO_PI * mode1 * 1.004 ) / sampleRate;
		m2PhaseL += ( TWO_PI * mode2 * 1.003 ) / sampleRate;
		m2PhaseR += ( TWO_PI * mode2 * 0.997 ) / sampleRate;
		m3Phase += ( TWO_PI * mode3 ) / sampleRate;

		const resL = Math.sin( m1PhaseL ) * modeEnv1 * 0.26
			+ Math.sin( m2PhaseL ) * modeEnv2 * 0.16
			+ Math.sin( m3Phase ) * modeEnv3 * 0.08;
		const resR = Math.sin( m1PhaseR ) * modeEnv1 * 0.26
			+ Math.sin( m2PhaseR ) * modeEnv2 * 0.16
			+ Math.sin( m3Phase ) * modeEnv3 * 0.08;

		// Early concrete room diffuse decay
		const roomEnv = ( 1 - Math.exp( - t / 0.004 ) ) * Math.exp( - t / Math.min( 0.065, duration * 0.45 ) );
		const ambL = _stepSVF( roomL, wL, 680 * pitch, 1.1, sampleRate, 'bp' ) * roomEnv * 0.22;
		const ambR = _stepSVF( roomR, wR, 740 * pitch, 1.1, sampleRate, 'bp' ) * roomEnv * 0.22;

		let sL = heelThud + crunchL + resL + ambL;
		let sR = heelThud + crunchR + resR + ambR;

		if ( i >= fadeOutStart && fadeOutSamples > 0 ) {

			const fade = ( n - 1 - i ) / fadeOutSamples;
			sL *= fade;
			sR *= fade;

		}

		rawL[ i ] = sL;
		rawR[ i ] = sR;

	}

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

	const snap1L = _createSVFState();
	const snap1R = _createSVFState();
	const snap2L = _createSVFState();
	const snap2R = _createSVFState();

	const secondClickTime = Math.min( duration * 0.36, 0.036 + rng() * 0.008 );
	const detune = 0.96 + rng() * 0.08;
	const fadeOutSamples = Math.min( Math.round( sampleRate * 0.008 ), Math.floor( n * 0.2 ) );
	const fadeOutStart = n - fadeOutSamples;

	let body1Phase = 0;
	let body2Phase = 0;
	let metal1Phase = rng() * TWO_PI;
	let metal2Phase = rng() * TWO_PI;
	let metal3Phase = rng() * TWO_PI;

	for ( let i = 0; i < n; i ++ ) {

		const t = i / sampleRate;
		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;

		// First transient: front shutter curtain / clapperboard strike
		const env1 = Math.exp( - t / 0.0055 );
		const body1Env = Math.exp( - t / 0.011 );
		body1Phase += ( TWO_PI * 420 * pitch * detune ) / sampleRate;
		metal1Phase += ( TWO_PI * 1950 * pitch * detune ) / sampleRate;
		metal2Phase += ( TWO_PI * 4150 * pitch * detune ) / sampleRate;
		metal3Phase += ( TWO_PI * 6200 * pitch * detune ) / sampleRate;

		const clack1L = _stepSVF( snap1L, wL, 3400 * pitch * detune, 1.9, sampleRate, 'bp' );
		const clack1R = _stepSVF( snap1R, wR, 3550 * pitch * detune, 1.9, sampleRate, 'bp' );
		const metalRing1 = ( Math.sin( metal1Phase ) * 0.32 + Math.sin( metal2Phase ) * 0.24 + Math.sin( metal3Phase ) * 0.14 ) * env1;
		const housing1 = Math.sin( body1Phase ) * body1Env * 0.35;

		let sL = clack1L * env1 * 0.85 + metalRing1 + housing1;
		let sR = clack1R * env1 * 0.85 + metalRing1 + housing1;

		// Second transient: rear curtain / mechanical latch return
		const tau2 = t - secondClickTime;

		if ( tau2 >= 0 ) {

			const env2 = Math.exp( - tau2 / 0.0075 );
			const body2Env = Math.exp( - tau2 / 0.013 );
			body2Phase += ( TWO_PI * 560 * pitch * detune ) / sampleRate;

			const clack2L = _stepSVF( snap2L, wL, 4300 * pitch * detune, 2.2, sampleRate, 'bp' );
			const clack2R = _stepSVF( snap2R, wR, 4100 * pitch * detune, 2.2, sampleRate, 'bp' );
			const metalRing2 = ( Math.sin( metal2Phase * 1.12 ) * 0.25 + Math.sin( metal3Phase * 1.08 ) * 0.18 ) * env2;
			const housing2 = Math.sin( body2Phase ) * body2Env * 0.26;

			sL += ( clack2L * env2 * 0.72 + metalRing2 + housing2 );
			sR += ( clack2R * env2 * 0.72 + metalRing2 + housing2 );

		}

		if ( i >= fadeOutStart && fadeOutSamples > 0 ) {

			const fade = ( n - 1 - i ) / fadeOutSamples;
			sL *= fade;
			sR *= fade;

		}

		rawL[ i ] = sL;
		rawR[ i ] = sR;

	}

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

	const pinkL = _createPinkState();
	const pinkR = _createPinkState();
	const bpL = _createSVFState();
	const bpR = _createSVFState();

	const detune = 0.985 + rng() * 0.03;
	const cutoffU = 0.965;
	let phaseL = rng() * TWO_PI;
	let phaseR = phaseL + 0.15;
	let fifthPhase = rng() * TWO_PI;
	let lfoPhase = 0;

	for ( let i = 0; i < n; i ++ ) {

		const u = i * invN;

		// Exponential tension swell culminating in a crisp cutoff at cutoffU
		let env;

		if ( u <= cutoffU ) {

			const r = u / cutoffU;
			env = 0.04 + 0.96 * Math.pow( r, 1.85 );

		} else {

			const tail = ( 1 - u ) / Math.max( 1e-6, 1 - cutoffU );
			env = tail * tail;

		}

		// Accelerating harmonic riser oscillators
		const sweepRatio = Math.pow( 8.0, u * u );
		const baseFreq = 92 * sweepRatio * pitch * detune;
		const spread = 0.004 + 0.012 * u;

		phaseL += ( TWO_PI * baseFreq * ( 1 - spread ) ) / sampleRate;
		phaseR += ( TWO_PI * baseFreq * ( 1 + spread ) ) / sampleRate;
		fifthPhase += ( TWO_PI * baseFreq * 1.5 ) / sampleRate;

		// Accelerating tension pulse modulation
		const lfoFreq = 3.0 + 15.0 * u * u;
		lfoPhase += ( TWO_PI * lfoFreq ) / sampleRate;
		const pulse = 0.78 + 0.22 * Math.sin( lfoPhase );

		const toneL = ( Math.sin( phaseL ) + 0.42 * Math.sin( phaseL * 2 ) * u + 0.28 * Math.sin( fifthPhase ) * u ) * 0.48 * pulse;
		const toneR = ( Math.sin( phaseR ) + 0.42 * Math.sin( phaseR * 2 ) * u + 0.28 * Math.sin( fifthPhase ) * u ) * 0.48 * pulse;

		// Upward swept resonant noise swell
		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;
		const pL = _stepPink( pinkL, wL );
		const pR = _stepPink( pinkR, wR );
		const mixL = pL * 0.65 + wL * 0.35;
		const mixR = pR * 0.65 + wR * 0.35;
		const noiseFc = ( 220 * Math.pow( 28, u ) ) * pitch;

		const swellL = _stepSVF( bpL, mixL, noiseFc * 0.97, 3.0, sampleRate, 'bp' ) * 0.68;
		const swellR = _stepSVF( bpR, mixR, noiseFc * 1.03, 3.0, sampleRate, 'bp' ) * 0.68;

		rawL[ i ] = ( toneL + swellL ) * env;
		rawR[ i ] = ( toneR + swellR ) * env;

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

	const pinkL = _createPinkState();
	const pinkR = _createPinkState();
	const bpL = _createSVFState();
	const bpR = _createSVFState();
	const hpL = _createSVFState();
	const hpR = _createSVFState();

	const lfoPhaseL = rng() * TWO_PI;
	const lfoPhaseR = rng() * TWO_PI;

	// 1. Continuous stereo rain sheet
	for ( let i = 0; i < n; i ++ ) {

		const t = i / sampleRate;
		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;
		const pL = _stepPink( pinkL, wL );
		const pR = _stepPink( pinkR, wR );

		const modL = 0.85 + 0.15 * Math.sin( TWO_PI * 0.24 * t + lfoPhaseL );
		const modR = 0.85 + 0.15 * Math.sin( TWO_PI * 0.31 * t + lfoPhaseR );

		const sheetL = _stepSVF( bpL, pL * 0.72 + wL * 0.28, 1450 * pitch, 1.35, sampleRate, 'bp' );
		const sheetR = _stepSVF( bpR, pR * 0.72 + wR * 0.28, 1520 * pitch, 1.35, sampleRate, 'bp' );
		const mistL = _stepSVF( hpL, pL * 0.5 + wL * 0.5, 3200 * pitch, 1.5, sampleRate, 'bp' ) * 0.28;
		const mistR = _stepSVF( hpR, pR * 0.5 + wR * 0.5, 3350 * pitch, 1.5, sampleRate, 'bp' ) * 0.28;

		rawL[ i ] = ( sheetL + mistL ) * modL * 0.56;
		rawR[ i ] = ( sheetR + mistR ) * modR * 0.56;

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

		let phase = 0;

		for ( let j = 0; j < dropSamples; j ++ ) {

			const tau = j / sampleRate;
			const env = ( 1 - Math.exp( - tau / 0.0005 ) ) * Math.exp( - tau / decaySec );
			// Authentic rising bubble chirp
			const instFreq = baseFreq * ( 1 + 0.42 * ( 1 - Math.exp( - tau / 0.007 ) ) );
			phase += ( TWO_PI * instFreq ) / sampleRate;
			const splash = Math.sin( phase * 2.13 ) * Math.exp( - tau / 0.0025 ) * 0.28;
			const sig = ( Math.sin( phase ) * env + splash ) * dropAmp;

			rawL[ startSample + j ] += sig * dropGainL;
			rawR[ startSample + j ] += sig * dropGainR;

		}

	}

	// Smooth boundary fades to prevent edge clicks
	const fadeSamples = Math.min( Math.round( sampleRate * 0.035 ), Math.floor( n * 0.12 ) );

	for ( let i = 0; i < fadeSamples; i ++ ) {

		const fadeIn = i / fadeSamples;
		rawL[ i ] *= fadeIn;
		rawR[ i ] *= fadeIn;

		const tailIdx = n - 1 - i;
		rawL[ tailIdx ] *= fadeIn;
		rawR[ tailIdx ] *= fadeIn;

	}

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

	const pinkL = _createPinkState();
	const pinkR = _createPinkState();
	const rumbleL = _createSVFState();
	const rumbleR = _createSVFState();
	const foamL = _createSVFState();
	const foamR = _createSVFState();

	// Rolling wave period adapts cleanly for shorter buffers while staying slow on long beds
	const wavePeriod = _clamp( duration * 0.72, 0.85, 4.4 );
	const phaseOffset = rng() * TWO_PI;
	const stereoLag = 0.32 + rng() * 0.18;
	const fadeSamples = Math.min( Math.round( sampleRate * 0.045 ), Math.floor( n * 0.12 ) );

	for ( let i = 0; i < n; i ++ ) {

		const t = i / sampleRate;
		const wL = rng() * 2 - 1;
		const wR = rng() * 2 - 1;
		const pL = _stepPink( pinkL, wL );
		const pR = _stepPink( pinkR, wR );

		// Slow rolling stereo swell with secondary harmonic for asymmetric crest + recession
		const angL = ( TWO_PI * t ) / wavePeriod + phaseOffset;
		const angR = angL + stereoLag;
		const swellL = 0.25 + 0.75 * Math.pow( 0.5 + 0.5 * Math.sin( angL ) + 0.15 * Math.sin( angL * 2 - 0.6 ), 1.4 );
		const swellR = 0.25 + 0.75 * Math.pow( 0.5 + 0.5 * Math.sin( angR ) + 0.15 * Math.sin( angR * 2 - 0.6 ), 1.4 );
		const envL = _clamp( swellL, 0.15, 1.15 );
		const envR = _clamp( swellR, 0.15, 1.15 );

		// Deep coastal surf rumble
		const rumbleFcL = ( 105 + 260 * envL ) * pitch;
		const rumbleFcR = ( 105 + 260 * envR ) * pitch;
		const lowL = _stepSVF( rumbleL, pL, rumbleFcL, 0.8, sampleRate, 'lp' ) * envL * 0.72;
		const lowR = _stepSVF( rumbleR, pR, rumbleFcR, 0.8, sampleRate, 'lp' ) * envR * 0.72;

		// Filtered foam wash & surf fizz riding slightly behind the swell crest
		const foamEnvL = Math.pow( _clamp( 0.5 + 0.5 * Math.sin( angL - 0.55 ), 0, 1 ), 1.7 );
		const foamEnvR = Math.pow( _clamp( 0.5 + 0.5 * Math.sin( angR - 0.55 ), 0, 1 ), 1.7 );
		const foamFcL = ( 620 + 2150 * foamEnvL ) * pitch;
		const foamFcR = ( 620 + 2150 * foamEnvR ) * pitch;

		const washL = _stepSVF( foamL, pL * 0.55 + wL * 0.45, foamFcL, 0.95, sampleRate, 'bp' ) * ( 0.22 + 0.78 * foamEnvL ) * 0.55;
		const washR = _stepSVF( foamR, pR * 0.55 + wR * 0.45, foamFcR, 0.95, sampleRate, 'bp' ) * ( 0.22 + 0.78 * foamEnvR ) * 0.55;

		rawL[ i ] = lowL + washL;
		rawR[ i ] = lowR + washR;

	}

	for ( let i = 0; i < fadeSamples; i ++ ) {

		const fade = i / fadeSamples;
		rawL[ i ] *= fade;
		rawR[ i ] *= fade;

		const tailIdx = n - 1 - i;
		rawL[ tailIdx ] *= fade;
		rawR[ tailIdx ] *= fade;

	}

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
