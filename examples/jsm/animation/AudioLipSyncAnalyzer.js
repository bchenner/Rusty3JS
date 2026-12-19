/**
 * Pure zero-dependency deterministic audio-driven voiceover lip-sync analyzer
 * and formant speech synthesizer for Node and browser animation pipelines.
 *
 * Converts WAV/PCM voiceover audio directly into a ready-to-use {@link LipSyncTrack}
 * via Hann-windowed radix-2 FFT spectral band extraction, formant-ratio viseme
 * classification, and minimum-hold temporal smoothing — with zero manual phoneme alignment.
 *
 * @module AudioLipSyncAnalyzer
 */

import { LipSyncTrack, wordToVisemes } from './LipSync.js';
import { parseWavBuffer } from '../fx/AudioReactiveDriver.js';

const _TWO_PI = Math.PI * 2;

// Spectral band definitions (Hz) for formant-based viseme classification
const _BAND_LOW_MIN = 150;
const _BAND_LOW_MAX = 450;
const _BAND_MID_LOW_MIN = 450;
const _BAND_MID_LOW_MAX = 1100;
const _BAND_MID_HIGH_MIN = 1100;
const _BAND_MID_HIGH_MAX = 2800;
const _BAND_HIGH_MIN = 2800;
const _BAND_HIGH_MAX = 7000;

// Formant synthesis profiles per Oculus / Preston Blair viseme code:
// [ f1, bw1, a1, f2, bw2, a2, f3, bw3, a3, voiceGain, noiseGain, noiseFreq, noiseBW, durationWeight ]
const _FORMANT_PROFILES = Object.freeze( {
	sil: Object.freeze( [ 300, 100, 0.00, 1000, 150, 0.00, 2400, 200, 0.00, 0.00, 0.00, 3500, 1000, 1.0 ] ),
	aa: Object.freeze( [ 760, 90, 1.00, 1220, 110, 0.42, 2500, 160, 0.10, 0.90, 0.00, 3500, 1000, 1.45 ] ),
	E: Object.freeze( [ 620, 85, 0.78, 1850, 110, 0.80, 2550, 150, 0.14, 0.85, 0.00, 3500, 1000, 1.35 ] ),
	ih: Object.freeze( [ 290, 65, 0.46, 2320, 110, 0.98, 2950, 160, 0.16, 0.82, 0.00, 3500, 1000, 1.35 ] ),
	oh: Object.freeze( [ 410, 75, 0.68, 820, 95, 0.84, 2400, 150, 0.05, 0.88, 0.00, 3500, 1000, 1.40 ] ),
	ou: Object.freeze( [ 295, 65, 1.00, 720, 90, 0.30, 2250, 140, 0.04, 0.86, 0.00, 3500, 1000, 1.40 ] ),
	SS: Object.freeze( [ 300, 100, 0.00, 1200, 150, 0.00, 2500, 200, 0.00, 0.00, 0.48, 4600, 850, 0.90 ] ),
	CH: Object.freeze( [ 300, 100, 0.00, 1200, 150, 0.00, 2500, 200, 0.00, 0.00, 0.44, 3800, 950, 0.85 ] ),
	FF: Object.freeze( [ 280, 80, 0.25, 1500, 150, 0.15, 2500, 200, 0.00, 0.12, 0.30, 2750, 1700, 0.85 ] ),
	TH: Object.freeze( [ 280, 80, 0.20, 1500, 150, 0.15, 2500, 200, 0.00, 0.10, 0.28, 3050, 1650, 0.80 ] ),
	PP: Object.freeze( [ 250, 70, 1.00, 700, 100, 0.14, 2200, 160, 0.02, 0.13, 0.00, 3500, 1000, 0.65 ] ),
	DD: Object.freeze( [ 350, 80, 0.55, 1750, 120, 0.48, 2550, 160, 0.10, 0.45, 0.06, 3600, 1200, 0.65 ] ),
	kk: Object.freeze( [ 400, 90, 0.55, 1450, 130, 0.45, 2400, 160, 0.08, 0.40, 0.08, 3100, 1300, 0.65 ] ),
	nn: Object.freeze( [ 280, 70, 0.80, 1520, 110, 0.38, 2450, 150, 0.08, 0.55, 0.00, 3500, 1000, 0.75 ] ),
	RR: Object.freeze( [ 430, 80, 0.70, 1280, 110, 0.55, 1750, 140, 0.22, 0.72, 0.00, 3500, 1000, 0.80 ] )
} );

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
 * Returns the smallest power of two `>= n`.
 *
 * @private
 * @param {number} n - Positive integer.
 * @return {number} Power-of-two size.
 */
function _nextPowerOfTwo( n ) {

	let p = 1;

	while ( p < n ) {

		p <<= 1;

	}

	return p;

}

/**
 * In-place iterative Cooley-Tukey radix-2 complex FFT.
 * `re.length` and `im.length` must match and be a power of 2.
 *
 * @private
 * @param {Float64Array} re - Real components (modified in-place).
 * @param {Float64Array} im - Imaginary components (modified in-place).
 */
function _fftRadix2( re, im ) {

	const n = re.length;

	for ( let i = 1, j = 0; i < n; i ++ ) {

		let bit = n >> 1;

		for ( ; j & bit; bit >>= 1 ) {

			j ^= bit;

		}

		j ^= bit;

		if ( i < j ) {

			const tr = re[ i ];
			re[ i ] = re[ j ];
			re[ j ] = tr;

			const ti = im[ i ];
			im[ i ] = im[ j ];
			im[ j ] = ti;

		}

	}

	for ( let len = 2; len <= n; len <<= 1 ) {

		const halfLen = len >> 1;
		const ang = - _TWO_PI / len;
		const wLenRe = Math.cos( ang );
		const wLenIm = Math.sin( ang );

		for ( let i = 0; i < n; i += len ) {

			let wRe = 1;
			let wIm = 0;

			for ( let j = 0; j < halfLen; j ++ ) {

				const uRe = re[ i + j ];
				const uIm = im[ i + j ];
				const vRe = re[ i + j + halfLen ] * wRe - im[ i + j + halfLen ] * wIm;
				const vIm = re[ i + j + halfLen ] * wIm + im[ i + j + halfLen ] * wRe;

				re[ i + j ] = uRe + vRe;
				im[ i + j ] = uIm + vIm;
				re[ i + j + halfLen ] = uRe - vRe;
				im[ i + j + halfLen ] = uIm - vIm;

				const nextWRe = wRe * wLenRe - wIm * wLenIm;
				wIm = wRe * wLenIm + wIm * wLenRe;
				wRe = nextWRe;

			}

		}

	}

}

/**
 * Deterministic 32-bit FNV-1a string hash.
 *
 * @private
 * @param {string} text - Input string.
 * @return {number} Unsigned 32-bit hash.
 */
function _hashString( text ) {

	let h = 2166136261;

	for ( let i = 0; i < text.length; i ++ ) {

		h ^= text.charCodeAt( i );
		h = Math.imul( h, 16777619 );

	}

	return h >>> 0;

}

/**
 * Deterministic Mulberry32 PRNG producing values in `[0, 1)`.
 *
 * @private
 * @param {number} seed - Unsigned integer seed.
 * @return {Function} Next-sample generator.
 */
function _createMulberry32( seed ) {

	let state = seed >>> 0;

	return function next() {

		state = ( state + 0x6D2B79F5 ) | 0;
		let t = Math.imul( state ^ ( state >>> 15 ), 1 | state );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

/**
 * Computes normalized 2-pole bandpass resonator coefficients for center frequency `freq`
 * and bandwidth `bw` at `sampleRate`, writing `[ gain, c1, c2 ]` into `out`.
 *
 * @private
 * @param {number} freq - Center resonance frequency in Hz.
 * @param {number} bw - 3 dB bandwidth in Hz.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {Float64Array} out - Output buffer of length >= 3.
 */
function _computeResonator( freq, bw, sampleRate, out ) {

	const nyquist = sampleRate * 0.48;
	const f = _clamp( freq, 40, nyquist );
	const safeBw = Math.max( 20, bw );
	const r = Math.exp( - Math.PI * safeBw / sampleRate );
	const w0 = _TWO_PI * f / sampleRate;
	const c1 = 2 * r * Math.cos( w0 );
	const c2 = - r * r;

	// Normalize resonant peak gain to 1.0 at w0
	const peakScale = ( 1 - r ) * Math.sqrt( Math.max( 1e-4, 1 - 2 * r * Math.cos( 2 * w0 ) + r * r ) );

	out[ 0 ] = peakScale;
	out[ 1 ] = c1;
	out[ 2 ] = c2;

}

/**
 * Pure deterministic formant-band heuristic classifier mapping four spectral energy
 * bands, zero-crossing rate, and RMS amplitude directly to canonical {@link VISEMES}
 * codes (`'sil'`, `'aa'`, `'E'`, `'ih'`, `'oh'`, `'ou'`, `'FF'`, `'SS'`, `'PP'`).
 *
 * Band boundaries correspond to speech formant regions:
 * - `lowBand`: 150-450 Hz (high-vowel F1, nasal/bilabial voice bar)
 * - `midLowBand`: 450-1100 Hz (open/back-vowel F1 & back-vowel F2)
 * - `midHighBand`: 1100-2800 Hz (front-vowel F2)
 * - `highBand`: 2800-7000 Hz (sibilance and fricative turbulence)
 *
 * @param {number} lowBand - Spectral energy in 150-450 Hz.
 * @param {number} midLowBand - Spectral energy in 450-1100 Hz.
 * @param {number} midHighBand - Spectral energy in 1100-2800 Hz.
 * @param {number} highBand - Spectral energy in 2800-7000 Hz.
 * @param {number} zcr - Zero-crossing rate in `[0, 1]` (crossings per sample).
 * @param {number} rms - Frame RMS amplitude in `[0, 1]`.
 * @param {number} [silenceThreshold=0.015] - Minimum RMS required to classify as non-silent.
 * @return {string} Canonical viseme code from {@link VISEMES}.
 */
function classifyFormantViseme( lowBand, midLowBand, midHighBand, highBand, zcr, rms, silenceThreshold = 0.015 ) {

	const thresh = Number.isFinite( silenceThreshold ) ? Math.max( 0, silenceThreshold ) : 0.015;

	if ( ! Number.isFinite( rms ) || rms < thresh ) {

		return 'sil';

	}

	const low = Number.isFinite( lowBand ) && lowBand > 0 ? lowBand : 0;
	const midLow = Number.isFinite( midLowBand ) && midLowBand > 0 ? midLowBand : 0;
	const midHigh = Number.isFinite( midHighBand ) && midHighBand > 0 ? midHighBand : 0;
	const high = Number.isFinite( highBand ) && highBand > 0 ? highBand : 0;
	const total = low + midLow + midHigh + high;

	if ( total <= 1e-12 ) {

		return 'sil';

	}

	const invTotal = 1 / total;
	const pLow = low * invTotal;
	const pMidLow = midLow * invTotal;
	const pMidHigh = midHigh * invTotal;
	const pHigh = high * invTotal;
	const safeZcr = Number.isFinite( zcr ) && zcr > 0 ? zcr : 0;

	// 1. High-frequency sibilance ('SS') and diffuse labiodental fricatives ('FF')
	if (
		( pHigh >= 0.42 && safeZcr >= 0.14 ) ||
		pHigh >= 0.54 ||
		( pHigh >= 0.34 && pHigh > pMidHigh && pHigh > pMidLow && safeZcr >= 0.20 )
	) {

		return 'SS';

	}

	if (
		( pHigh >= 0.24 && safeZcr >= 0.15 && ( pHigh + pMidHigh ) >= 0.50 ) ||
		( pHigh >= 0.26 && pLow >= 0.14 && pMidLow < 0.26 && safeZcr >= 0.12 )
	) {

		return 'FF';

	}

	// 2. Soft low-frequency bilabial closure / nasal murmur ('PP')
	if (
		( rms < thresh * 2.2 && pLow >= 0.45 && pMidLow < 0.35 && pMidHigh < 0.22 && safeZcr < 0.12 ) ||
		( rms < thresh * 1.55 && pMidLow < 0.30 && pMidHigh < 0.24 && pHigh < 0.28 )
	) {

		return 'PP';

	}

	// 3. Front bright vowels: 'E' (strong F1 in midLow + strong F2 in midHigh) vs 'ih' (high F2 with midLow valley)
	if (
		( pMidHigh >= 0.28 && pMidHigh >= pMidLow * 0.72 && pMidHigh >= pLow * 0.85 ) ||
		( pMidHigh >= 0.28 && pMidLow < 0.22 && pMidHigh >= pMidLow * 1.4 )
	) {

		if ( pMidLow >= 0.24 && pMidLow >= pLow * 0.90 && pMidHigh < 0.62 ) {

			return 'E';

		}

		return 'ih';

	}

	// 4. Rounded back vowels: 'ou' (low-F1 dominant) and 'oh' (balanced low + midLow, low F2)
	if ( pLow >= pMidLow * 1.05 && pLow >= 0.42 && pMidHigh < 0.26 ) {

		return 'ou';

	}

	if ( pLow >= 0.22 && pMidLow >= 0.24 && pLow >= pMidHigh * 1.1 && pMidHigh < 0.24 ) {

		return 'oh';

	}

	// 5. Open central/back vowel ('aa': dominant midLow F1)
	if ( pMidLow >= 0.30 ) {

		return 'aa';

	}

	// Fallback by strongest spectral band
	if ( pHigh >= pMidHigh && pHigh >= pMidLow && pHigh >= pLow ) {

		return safeZcr >= 0.16 ? 'SS' : 'FF';

	}

	if ( pMidHigh >= pMidLow && pMidHigh >= pLow ) {

		return pMidLow >= 0.22 ? 'E' : 'ih';

	}

	if ( pLow >= pMidLow ) {

		return 'ou';

	}

	return 'aa';

}

/**
 * Coalesces consecutive runs that share the same viseme code.
 *
 * @private
 * @param {Array<{viseme: string, start: number, end: number, energySum: number, count: number}>} runs - Ordered runs.
 * @return {Array<{viseme: string, start: number, end: number, energySum: number, count: number}>} Merged runs.
 */
function _coalesceRuns( runs ) {

	if ( runs.length <= 1 ) return runs;

	const out = [ runs[ 0 ] ];

	for ( let i = 1; i < runs.length; i ++ ) {

		const prev = out[ out.length - 1 ];
		const cur = runs[ i ];

		if ( prev.viseme === cur.viseme ) {

			prev.end = cur.end;
			prev.energySum += cur.energySum;
			prev.count += cur.count;

		} else {

			out.push( cur );

		}

	}

	return out;

}

/**
 * Eliminates transient runs shorter than `minHoldSeconds` by merging each shortest
 * flicker run into its dominant neighboring run and coalescing adjacent matches.
 *
 * @private
 * @param {Array<{viseme: string, start: number, end: number, energySum: number, count: number}>} initialRuns - Coalesced runs.
 * @param {number} minHoldSeconds - Minimum hold duration in seconds.
 * @return {Array<{viseme: string, start: number, end: number, energySum: number, count: number}>} Smoothed runs.
 */
function _enforceMinHold( initialRuns, minHoldSeconds ) {

	let runs = _coalesceRuns( initialRuns );

	if ( minHoldSeconds <= 0 || runs.length <= 1 ) {

		return runs;

	}

	while ( runs.length > 1 ) {

		let shortestIdx = - 1;
		let shortestDur = minHoldSeconds;

		for ( let i = 0; i < runs.length; i ++ ) {

			const dur = runs[ i ].end - runs[ i ].start;

			if ( dur < shortestDur - 1e-9 ) {

				shortestDur = dur;
				shortestIdx = i;

			}

		}

		if ( shortestIdx === - 1 ) break;

		const target = runs[ shortestIdx ];
		const left = shortestIdx > 0 ? runs[ shortestIdx - 1 ] : null;
		const right = shortestIdx + 1 < runs.length ? runs[ shortestIdx + 1 ] : null;

		if ( left && right ) {

			const leftDur = left.end - left.start;
			const rightDur = right.end - right.start;

			if ( left.viseme === right.viseme ) {

				left.end = right.end;
				left.energySum += target.energySum + right.energySum;
				left.count += target.count + right.count;
				runs.splice( shortestIdx, 2 );

			} else if ( leftDur >= rightDur ) {

				left.end = target.end;
				left.energySum += target.energySum;
				left.count += target.count;
				runs.splice( shortestIdx, 1 );

			} else {

				right.start = target.start;
				right.energySum += target.energySum;
				right.count += target.count;
				runs.splice( shortestIdx, 1 );

			}

		} else if ( left ) {

			left.end = target.end;
			left.energySum += target.energySum;
			left.count += target.count;
			runs.splice( shortestIdx, 1 );

		} else if ( right ) {

			right.start = target.start;
			right.energySum += target.energySum;
			right.count += target.count;
			runs.splice( shortestIdx, 1 );

		} else {

			break;

		}

		runs = _coalesceRuns( runs );

	}

	return runs;

}

/**
 * Analyzes raw WAV bytes (`ArrayBuffer` / `Uint8Array`) or mono PCM samples (`Float32Array`)
 * into a deterministic {@link LipSyncTrack} with smoothed formant-classified viseme keyframes.
 *
 * Works identically in Node and browser environments with zero external or Node-only dependencies.
 *
 * @param {ArrayBuffer|Uint8Array|Float32Array} input - Raw RIFF/WAVE bytes or normalized mono PCM samples in `[-1, 1]`.
 * @param {Object} [options={}] - Analysis configuration.
 * @param {number} [options.sampleRate=22050] - Sample rate in Hz when `input` is a `Float32Array` (overridden by WAV header for WAV inputs).
 * @param {number} [options.windowMs=32] - Hann FFT analysis window length in milliseconds.
 * @param {number} [options.hopMs=16] - Frame hop stride in milliseconds.
 * @param {number} [options.silenceThreshold=0.018] - Minimum frame RMS required for non-silent viseme classification.
 * @param {number} [options.minHoldSeconds=0.045] - Minimum duration in seconds before a viseme transition is retained.
 * @param {number} [options.intensityScale=1.0] - Scale multiplier applied to keyframe energy and `LipSyncTrack.openness`.
 * @return {{track: LipSyncTrack, keyframes: Array<{time: number, viseme: string, energy: number}>, duration: number, sampleRate: number, voicedRatio: number}} Analyzed lip-sync result.
 */
function analyzeVoiceoverToLipSync( input, options = {} ) {

	let samples;
	let sampleRate;

	if ( input instanceof Float32Array ) {

		samples = input;
		sampleRate = options.sampleRate !== undefined ? options.sampleRate : 22050;

	} else if ( input instanceof ArrayBuffer || ArrayBuffer.isView( input ) ) {

		const decoded = parseWavBuffer( input );
		samples = decoded.samples;
		sampleRate = decoded.sampleRate;

	} else {

		throw new Error( 'analyzeVoiceoverToLipSync: Expected an ArrayBuffer, Uint8Array, or Float32Array.' );

	}

	if ( ! Number.isFinite( sampleRate ) || sampleRate <= 0 ) {

		throw new Error( `analyzeVoiceoverToLipSync: Invalid sampleRate (${ sampleRate }); expected a positive finite number.` );

	}

	const windowMs = options.windowMs !== undefined ? Math.max( 4, options.windowMs ) : 32;
	const hopMs = options.hopMs !== undefined ? Math.max( 2, options.hopMs ) : 16;
	const silenceThreshold = options.silenceThreshold !== undefined ? Math.max( 0, options.silenceThreshold ) : 0.018;
	const minHoldSeconds = options.minHoldSeconds !== undefined ? Math.max( 0, options.minHoldSeconds ) : 0.045;
	const intensityScale = options.intensityScale !== undefined ? Math.max( 0, options.intensityScale ) : 1.0;

	const numSamples = samples.length;
	const duration = numSamples / sampleRate;

	if ( numSamples === 0 ) {

		return {
			track: new LipSyncTrack( { words: [], openness: intensityScale } ),
			keyframes: [],
			duration: 0,
			sampleRate,
			voicedRatio: 0
		};

	}

	const windowSamples = Math.max( 64, Math.round( ( windowMs / 1000 ) * sampleRate ) );
	const hopSamples = Math.max( 1, Math.round( ( hopMs / 1000 ) * sampleRate ) );
	const fftSize = Math.max( 256, _nextPowerOfTwo( windowSamples ) );
	const halfN = fftSize >> 1;
	const binHz = sampleRate / fftSize;

	// Periodic Hann window of length `windowSamples`
	const hann = new Float64Array( windowSamples );

	for ( let n = 0; n < windowSamples; n ++ ) {

		hann[ n ] = 0.5 * ( 1 - Math.cos( ( _TWO_PI * n ) / windowSamples ) );

	}

	// Precompute sample-rate-invariant gentle high-frequency tilt weights to balance glottal rolloff
	const binTiltSq = new Float64Array( halfN + 1 );

	for ( let k = 1; k <= halfN; k ++ ) {

		const freq = k * binHz;
		const ratio = freq / 1800;
		binTiltSq[ k ] = 1 + ratio * ratio;

	}

	// Disjoint spectral band bin bounds
	const lowMinBin = Math.max( 1, Math.ceil( _BAND_LOW_MIN / binHz ) );
	const lowMaxBin = Math.min( halfN, Math.floor( _BAND_LOW_MAX / binHz ) );
	const midLowMinBin = Math.max( lowMaxBin + 1, Math.ceil( _BAND_MID_LOW_MIN / binHz ) );
	const midLowMaxBin = Math.min( halfN, Math.floor( _BAND_MID_LOW_MAX / binHz ) );
	const midHighMinBin = Math.max( midLowMaxBin + 1, Math.ceil( _BAND_MID_HIGH_MIN / binHz ) );
	const midHighMaxBin = Math.min( halfN, Math.floor( _BAND_MID_HIGH_MAX / binHz ) );
	const highMinBin = Math.max( midHighMaxBin + 1, Math.ceil( _BAND_HIGH_MIN / binHz ) );
	const highMaxBin = Math.min( halfN, Math.floor( _BAND_HIGH_MAX / binHz ) );

	const frameCount = Math.max( 1, Math.ceil( numSamples / hopSamples ) );
	const halfWin = windowSamples >> 1;

	const rawVisemes = new Array( frameCount );
	const frameEnergies = new Float32Array( frameCount );
	const frameStarts = new Float64Array( frameCount );
	const frameEnds = new Float64Array( frameCount );

	const re = new Float64Array( fftSize );
	const im = new Float64Array( fftSize );

	for ( let f = 0; f < frameCount; f ++ ) {

		const startSample = f * hopSamples;
		const endSample = Math.min( numSamples, startSample + hopSamples );
		const center = startSample + ( ( endSample - startSample ) >> 1 );
		const winStart = center - halfWin;

		frameStarts[ f ] = startSample / sampleRate;
		frameEnds[ f ] = endSample / sampleRate;

		let sumSq = 0;
		let validCount = 0;
		let crossings = 0;
		let hasPrev = false;
		let prevSample = 0;

		for ( let n = 0; n < windowSamples; n ++ ) {

			const idx = winStart + n;

			if ( idx >= 0 && idx < numSamples ) {

				const raw = samples[ idx ];
				const s = Number.isFinite( raw ) ? raw : 0;
				sumSq += s * s;
				validCount ++;

				if ( hasPrev ) {

					if ( ( prevSample >= 0 && s < 0 ) || ( prevSample < 0 && s >= 0 ) ) {

						crossings ++;

					}

				}

				prevSample = s;
				hasPrev = true;
				re[ n ] = s * hann[ n ];

			} else {

				re[ n ] = 0;

			}

			im[ n ] = 0;

		}

		for ( let n = windowSamples; n < fftSize; n ++ ) {

			re[ n ] = 0;
			im[ n ] = 0;

		}

		const rms = validCount > 0 ? Math.sqrt( sumSq / validCount ) : 0;
		const zcr = validCount > 1 ? crossings / ( validCount - 1 ) : 0;
		frameEnergies[ f ] = _clamp( rms * intensityScale, 0, 1 );

		if ( rms < silenceThreshold ) {

			rawVisemes[ f ] = 'sil';
			continue;

		}

		_fftRadix2( re, im );

		let lowPow = 0;
		let midLowPow = 0;
		let midHighPow = 0;
		let highPow = 0;

		for ( let k = lowMinBin; k <= highMaxBin; k ++ ) {

			const rk = re[ k ];
			const ik = im[ k ];
			const magSq = ( rk * rk + ik * ik ) * binTiltSq[ k ];

			if ( k <= lowMaxBin ) {

				lowPow += magSq;

			} else if ( k >= midLowMinBin && k <= midLowMaxBin ) {

				midLowPow += magSq;

			} else if ( k >= midHighMinBin && k <= midHighMaxBin ) {

				midHighPow += magSq;

			} else if ( k >= highMinBin ) {

				highPow += magSq;

			}

		}

		rawVisemes[ f ] = classifyFormantViseme(
			Math.sqrt( lowPow ),
			Math.sqrt( midLowPow ),
			Math.sqrt( midHighPow ),
			Math.sqrt( highPow ),
			zcr,
			rms,
			silenceThreshold
		);

	}

	// 3-frame mode / median spike filter to suppress isolated single-frame jitter
	const filteredVisemes = rawVisemes.slice();

	if ( frameCount >= 3 ) {

		for ( let f = 1; f < frameCount - 1; f ++ ) {

			const prev = rawVisemes[ f - 1 ];
			const next = rawVisemes[ f + 1 ];

			if ( prev === next && rawVisemes[ f ] !== prev ) {

				filteredVisemes[ f ] = prev;

			}

		}

	}

	// Build contiguous runs and enforce minimum hold duration
	const initialRuns = [];

	for ( let f = 0; f < frameCount; f ++ ) {

		const v = filteredVisemes[ f ];
		const e = frameEnergies[ f ];
		const s = frameStarts[ f ];
		const end = frameEnds[ f ];

		if ( initialRuns.length > 0 && initialRuns[ initialRuns.length - 1 ].viseme === v ) {

			const cur = initialRuns[ initialRuns.length - 1 ];
			cur.end = end;
			cur.energySum += e;
			cur.count ++;

		} else {

			initialRuns.push( {
				viseme: v,
				start: s,
				end,
				energySum: e,
				count: 1
			} );

		}

	}

	const smoothedRuns = _enforceMinHold( initialRuns, minHoldSeconds );
	const keyframes = [];
	const words = [];
	let voicedDuration = 0;

	for ( let i = 0; i < smoothedRuns.length; i ++ ) {

		const run = smoothedRuns[ i ];
		const avgEnergy = run.count > 0 ? _clamp( run.energySum / run.count, 0, 1 ) : 0;

		keyframes.push( {
			time: run.start,
			viseme: run.viseme,
			energy: run.viseme === 'sil' ? 0 : avgEnergy
		} );

		words.push( {
			word: run.viseme,
			start: run.start,
			end: run.end,
			visemes: [ run.viseme ]
		} );

		if ( run.viseme !== 'sil' ) {

			voicedDuration += Math.max( 0, run.end - run.start );

		}

	}

	const coarticulation = Math.min( 0.032, Math.max( 0.012, minHoldSeconds * 0.5 ) );
	const track = new LipSyncTrack( {
		words,
		coarticulation,
		openness: intensityScale
	} );

	const voicedRatio = duration > 0 ? _clamp( voicedDuration / duration, 0, 1 ) : 0;

	return {
		track,
		keyframes,
		duration,
		sampleRate,
		voicedRatio
	};

}

/**
 * Deterministic zero-asset formant speech synthesizer.
 *
 * Generates spoken-cadence mono PCM audio by converting `text` to viseme sequences via
 * {@link wordToVisemes}, scheduling natural word pacing and punctuation pauses, and
 * driving parallel 2-pole F1/F2/F3 vocal-tract resonators with a harmonic glottal pulse
 * source plus filtered unvoiced fricative noise for consonants.
 *
 * @param {string} text - Spoken text script to synthesize.
 * @param {Object} [options={}] - Synthesis options.
 * @param {number} [options.sampleRate=22050] - Output PCM sample rate in Hz.
 * @param {number} [options.duration] - Optional explicit total duration in seconds; auto-computed from `wordsPerSecond` if omitted.
 * @param {number} [options.wordsPerSecond=2.6] - Speaking cadence in words per second when `duration` is not supplied.
 * @param {number} [options.pitchHz=145] - Base glottal fundamental frequency (F0) in Hz.
 * @return {{samples: Float32Array, sampleRate: number, duration: number}} Synthesized deterministic PCM voiceover.
 */
function synthesizeFormantSpeech( text, options = {} ) {

	const sampleRate = options.sampleRate !== undefined ? Math.round( options.sampleRate ) : 22050;

	if ( ! Number.isFinite( sampleRate ) || sampleRate < 4000 ) {

		throw new Error( `synthesizeFormantSpeech: Invalid sampleRate (${ sampleRate }); expected >= 4000 Hz.` );

	}

	const wordsPerSecond = options.wordsPerSecond !== undefined && options.wordsPerSecond > 0 ? options.wordsPerSecond : 2.6;
	const pitchHz = options.pitchHz !== undefined && options.pitchHz > 40 ? options.pitchHz : 145;
	const script = typeof text === 'string' ? text.trim() : '';

	const rawTokens = script.length > 0 ? script.split( /\s+/ ) : [];
	const wordEntries = [];

	for ( let i = 0; i < rawTokens.length; i ++ ) {

		const tok = rawTokens[ i ];
		const visemes = wordToVisemes( tok );

		if ( visemes.length > 0 ) {

			const trailingPunct = /[.,!?;:]$/.test( tok );
			wordEntries.push( { visemes, trailingPunct } );

		}

	}

	let duration;

	if ( typeof options.duration === 'number' && Number.isFinite( options.duration ) && options.duration >= 0 ) {

		duration = options.duration;

	} else if ( wordEntries.length === 0 ) {

		duration = 0.5;

	} else {

		duration = Math.max( 0.45, wordEntries.length / wordsPerSecond + 0.16 );

	}

	const numSamples = Math.max( 0, Math.round( duration * sampleRate ) );
	const samples = new Float32Array( numSamples );

	if ( numSamples === 0 || wordEntries.length === 0 ) {

		return { samples, sampleRate, duration: numSamples / sampleRate };

	}

	// Build weighted phoneme + pause timeline normalized to exact `duration`
	const timeline = [];
	timeline.push( { viseme: 'sil', weight: 0.55 } );

	for ( let w = 0; w < wordEntries.length; w ++ ) {

		const entry = wordEntries[ w ];

		for ( let v = 0; v < entry.visemes.length; v ++ ) {

			const code = entry.visemes[ v ];
			const profile = _FORMANT_PROFILES[ code ] || _FORMANT_PROFILES.aa;
			timeline.push( { viseme: code, weight: profile[ 13 ] } );

		}

		if ( w < wordEntries.length - 1 ) {

			timeline.push( { viseme: 'sil', weight: entry.trailingPunct ? 1.65 : 0.72 } );

		}

	}

	timeline.push( { viseme: 'sil', weight: 0.65 } );

	let totalWeight = 0;

	for ( let i = 0; i < timeline.length; i ++ ) {

		totalWeight += timeline[ i ].weight;

	}

	const segments = new Array( timeline.length );
	let cursorSample = 0;
	let accumWeight = 0;

	for ( let i = 0; i < timeline.length; i ++ ) {

		accumWeight += timeline[ i ].weight;
		const endSample = i === timeline.length - 1
			? numSamples
			: Math.min( numSamples, Math.round( ( accumWeight / totalWeight ) * numSamples ) );

		segments[ i ] = {
			viseme: timeline[ i ].viseme,
			start: cursorSample,
			end: Math.max( cursorSample, endSample )
		};
		cursorSample = segments[ i ].end;

	}

	// Resonator state variables (F1, F2, F3, and consonant noise bandpass)
	let f1y1 = 0, f1y2 = 0;
	let f2y1 = 0, f2y2 = 0;
	let f3y1 = 0, f3y2 = 0;
	let ny1 = 0, ny2 = 0;

	const cF1 = new Float64Array( 3 );
	const cF2 = new Float64Array( 3 );
	const cF3 = new Float64Array( 3 );
	const cNoise = new Float64Array( 3 );

	const rng = _createMulberry32( _hashString( script ) ^ 0x9E3779B9 );
	const invSR = 1 / sampleRate;
	const invDur = duration > 0 ? 1 / duration : 1;
	const pulseWidth = 0.085;
	const pulseMean = pulseWidth * 0.5;
	let glottalPhase = 0;
	let maxAbs = 0;

	for ( let segIdx = 0; segIdx < segments.length; segIdx ++ ) {

		const seg = segments[ segIdx ];
		const segLen = seg.end - seg.start;

		if ( segLen <= 0 ) continue;

		const profile = _FORMANT_PROFILES[ seg.viseme ] || _FORMANT_PROFILES.sil;
		const a1 = profile[ 2 ];
		const a2 = profile[ 5 ];
		const a3 = profile[ 8 ];
		const voiceGain = profile[ 9 ];
		const noiseGain = profile[ 10 ];

		_computeResonator( profile[ 0 ], profile[ 1 ], sampleRate, cF1 );
		_computeResonator( profile[ 3 ], profile[ 4 ], sampleRate, cF2 );
		_computeResonator( profile[ 6 ], profile[ 7 ], sampleRate, cF3 );
		_computeResonator( profile[ 11 ], profile[ 12 ], sampleRate, cNoise );

		const fadeSamples = Math.min( Math.floor( segLen * 0.25 ), Math.round( 0.008 * sampleRate ) );

		for ( let n = seg.start; n < seg.end; n ++ ) {

			const localIdx = n - seg.start;
			const t = n * invSR;

			// Smooth raised-cosine onset/offset envelope to avoid click transients
			let env = 1;

			if ( fadeSamples > 0 ) {

				if ( localIdx < fadeSamples ) {

					env = 0.5 * ( 1 - Math.cos( Math.PI * localIdx / fadeSamples ) );

				} else if ( localIdx >= segLen - fadeSamples ) {

					const rem = segLen - 1 - localIdx;
					env = 0.5 * ( 1 - Math.cos( Math.PI * rem / fadeSamples ) );

				}

			}

			// Natural prosodic F0 intonation contour
			const f0 = pitchHz * ( 1 + 0.07 * Math.sin( _TWO_PI * 0.55 * t ) - 0.06 * ( t * invDur ) );
			glottalPhase += f0 * invSR;
			if ( glottalPhase >= 1 ) glottalPhase -= Math.floor( glottalPhase );

			// Bandlimited narrow Hann glottal pulse train with flat harmonic spread up to ~3.5 kHz
			const pulse = glottalPhase < pulseWidth
				? 0.5 * ( 1 - Math.cos( ( _TWO_PI * glottalPhase ) / pulseWidth ) ) - pulseMean
				: - pulseMean;

			const excVoice = pulse * voiceGain * env;
			const excNoise = ( rng() * 2 - 1 ) * noiseGain * env;

			const y1 = cF1[ 0 ] * excVoice + cF1[ 1 ] * f1y1 + cF1[ 2 ] * f1y2;
			f1y2 = f1y1;
			f1y1 = y1;

			const y2 = cF2[ 0 ] * excVoice + cF2[ 1 ] * f2y1 + cF2[ 2 ] * f2y2;
			f2y2 = f2y1;
			f2y1 = y2;

			const y3 = cF3[ 0 ] * excVoice + cF3[ 1 ] * f3y1 + cF3[ 2 ] * f3y2;
			f3y2 = f3y1;
			f3y1 = y3;

			const yn = cNoise[ 0 ] * excNoise + cNoise[ 1 ] * ny1 + cNoise[ 2 ] * ny2;
			ny2 = ny1;
			ny1 = yn;

			const sample = y1 * a1 + y2 * a2 + y3 * a3 + yn;
			samples[ n ] = sample;

			const absVal = sample < 0 ? - sample : sample;
			if ( absVal > maxAbs ) maxAbs = absVal;

		}

	}

	// Soft peak normalization to keep output cleanly within [-0.82, 0.82]
	if ( maxAbs > 1e-6 ) {

		const normScale = 0.82 / maxAbs;

		for ( let i = 0; i < numSamples; i ++ ) {

			samples[ i ] = _clamp( samples[ i ] * normScale, - 1, 1 );

		}

	}

	return {
		samples,
		sampleRate,
		duration: numSamples / sampleRate
	};

}

export {
	classifyFormantViseme,
	analyzeVoiceoverToLipSync,
	synthesizeFormantSpeech
};
