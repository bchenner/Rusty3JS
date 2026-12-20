/**
 * Music Beat-Grid, BPM, Downbeat, Chorus Drop & Energy Section Analyzer for Rusty3JS v0.6.0.
 *
 * Implements MIR log-compressed multi-band spectral flux (SuperFlux), Ellis log-Gaussian
 * autocorrelation tempo estimation, Ellis (2007) Dynamic Programming beat-grid tracking,
 * bar downbeat voting, and rhythm-elastic chorus drop / energy section segmentation.
 *
 * Accelerated via Rust/WASM (`rust/rusty3js-wasm/src/music.rs`) with numerically equivalent
 * pure-JS fallback. 100% browser + Node compatible (zero DOM/Node imports).
 *
 * @module BeatGridAnalyzer
 */

import { parseWavBuffer } from './AudioReactiveDriver.js';
import { wasmAnalyzeBeatGrid } from '../wasm/RustyWasmCore.js';

const TWO_PI = Math.PI * 2;

let _beatWasmBridge = wasmAnalyzeBeatGrid;

/**
 * Sets or clears the Rust/WASM bridge for beat-grid analysis (`null` forces pure JS).
 *
 * @param {?Function} bridge - Optional WASM analyzer function.
 */
export function setBeatGridWasmBridge( bridge ) {

	_beatWasmBridge = typeof bridge === 'function' ? bridge : null;

}

/**
 * Returns the active beat-grid WASM bridge, or `null` when using pure JS.
 *
 * @return {?Function} Active WASM bridge or `null`.
 */
export function getBeatGridWasmBridge() {

	return _beatWasmBridge;

}

function _buildFftTables( n ) {

	const bitRev = new Uint32Array( n );
	let j = 0;

	for ( let i = 1; i < n; i ++ ) {

		let bit = n >> 1;

		while ( ( j & bit ) !== 0 ) {

			j ^= bit;
			bit >>= 1;

		}

		j ^= bit;
		bitRev[ i ] = j;

	}

	const twRe = new Float64Array( n );
	const twIm = new Float64Array( n );
	let off = 0;

	for ( let len = 2; len <= n; len <<= 1 ) {

		const half = len >> 1;
		const ang = - TWO_PI / len;
		const wRe = Math.cos( ang );
		const wIm = Math.sin( ang );
		let cRe = 1.0;
		let cIm = 0.0;

		for ( let k = 0; k < half; k ++ ) {

			twRe[ off + k ] = cRe;
			twIm[ off + k ] = cIm;
			const nr = cRe * wRe - cIm * wIm;
			const ni = cRe * wIm + cIm * wRe;
			cRe = nr;
			cIm = ni;

		}

		off += half;

	}

	return { bitRev, twRe, twIm };

}

function _fftForward( re, im, n, tables ) {

	const { bitRev, twRe, twIm } = tables;

	for ( let i = 0; i < n; i ++ ) {

		const j = bitRev[ i ];

		if ( i < j ) {

			const tr = re[ i ];
			re[ i ] = re[ j ];
			re[ j ] = tr;
			const ti = im[ i ];
			im[ i ] = im[ j ];
			im[ j ] = ti;

		}

	}

	let off = 0;

	for ( let len = 2; len <= n; len <<= 1 ) {

		const half = len >> 1;

		for ( let start = 0; start < n; start += len ) {

			for ( let k = 0; k < half; k ++ ) {

				const wr = twRe[ off + k ];
				const wi = twIm[ off + k ];
				const i0 = start + k;
				const i1 = i0 + half;
				const r1 = re[ i1 ];
				const m1 = im[ i1 ];
				const tr = r1 * wr - m1 * wi;
				const ti = r1 * wi + m1 * wr;
				re[ i1 ] = re[ i0 ] - tr;
				im[ i1 ] = im[ i0 ] - ti;
				re[ i0 ] += tr;
				im[ i0 ] += ti;

			}

		}

		off += half;

	}

}

function _jsAnalyzeBeatGrid( pcm, sampleRate, params ) {

	const hopSize = Math.max( 64, ( params.hopSize || 512 ) | 0 );
	const fftSize = Math.max( 128, ( params.fftSize || 1024 ) | 0 );
	const minBpm = params.minBpm !== undefined ? params.minBpm : 68;
	const maxBpm = params.maxBpm !== undefined ? params.maxBpm : 185;
	const beatsPerBar = Math.min( 8, Math.max( 2, ( params.beatsPerBar || 4 ) | 0 ) );

	const numSamples = pcm.length;
	const numFrames = numSamples >= fftSize ? Math.floor( ( numSamples - fftSize ) / hopSize ) + 1 : 1;
	const sr = sampleRate;
	const frameRate = sr / hopSize;
	const halfBins = fftSize >> 1;
	const binHz = sr / fftSize;

	const hann = new Float64Array( fftSize );
	const invN1 = fftSize > 1 ? 1.0 / ( fftSize - 1 ) : 1.0;

	for ( let i = 0; i < fftSize; i ++ ) {

		hann[ i ] = 0.5 * ( 1.0 - Math.cos( TWO_PI * i * invN1 ) );

	}

	const lowEnd = Math.min( halfBins, Math.max( 2, Math.round( 160.0 / binHz ) ) );
	const midEnd = Math.min( halfBins, Math.max( lowEnd + 1, Math.round( 2500.0 / binHz ) ) );
	const highEnd = Math.min( halfBins, Math.max( midEnd + 1, Math.round( 10000.0 / binHz ) ) );

	const tables = _buildFftTables( fftSize );
	const re = new Float64Array( fftSize );
	const im = new Float64Array( fftSize );
	const prevLogMag = new Float64Array( halfBins );

	const rawFlux = new Float64Array( numFrames );
	const rawLow = new Float64Array( numFrames );
	const rawEnergy = new Float64Array( numFrames );
	const invFft = 1.0 / fftSize;

	for ( let f = 0; f < numFrames; f ++ ) {

		const base = f * hopSize;
		let sumSq = 0.0;

		for ( let i = 0; i < fftSize; i ++ ) {

			const idx = base + i;
			const s = idx < numSamples ? pcm[ idx ] : 0.0;
			sumSq += s * s;
			re[ i ] = s * hann[ i ];
			im[ i ] = 0.0;

		}

		rawEnergy[ f ] = Math.sqrt( sumSq * invFft );
		_fftForward( re, im, fftSize, tables );

		let lf = 0.0;
		let mf = 0.0;
		let hf = 0.0;

		for ( let b = 1; b < highEnd; b ++ ) {

			const rr = re[ b ];
			const ii = im[ b ];
			const mag = Math.sqrt( rr * rr + ii * ii ) * invFft;
			const lmag = Math.log( 1.0 + 100.0 * mag );
			const diff = lmag - prevLogMag[ b ];
			prevLogMag[ b ] = lmag;

			if ( f > 0 && diff > 0.0 ) {

				if ( b < lowEnd ) lf += diff;
				else if ( b < midEnd ) mf += diff;
				else hf += diff;

			}

		}

		const normL = lf / Math.max( 1, lowEnd );
		const normM = mf / Math.max( 1, midEnd - lowEnd );
		const normH = hf / Math.max( 1, highEnd - midEnd );

		rawLow[ f ] = normL;
		rawFlux[ f ] = 0.52 * normL + 0.34 * normM + 0.14 * normH;

	}

	const winR = Math.min( 24, Math.max( 3, Math.round( frameRate * 0.14 ) ) );
	const onset = new Float64Array( numFrames );
	const lowOnset = new Float64Array( numFrames );
	let maxOnset = 1e-9;
	let maxLow = 1e-9;
	let maxEnergy = 1e-9;

	for ( let f = 0; f < numFrames; f ++ ) {

		const lo = Math.max( 0, f - winR );
		const hi = Math.min( numFrames, f + winR + 1 );
		const cnt = hi - lo;
		let sumF = 0.0;
		let sumL = 0.0;

		for ( let k = lo; k < hi; k ++ ) {

			sumF += rawFlux[ k ];
			sumL += rawLow[ k ];

		}

		const of = Math.max( 0.0, rawFlux[ f ] - sumF / cnt );
		const ol = Math.max( 0.0, rawLow[ f ] - sumL / cnt );
		onset[ f ] = of;
		lowOnset[ f ] = ol;
		if ( of > maxOnset ) maxOnset = of;
		if ( ol > maxLow ) maxLow = ol;
		if ( rawEnergy[ f ] > maxEnergy ) maxEnergy = rawEnergy[ f ];

	}

	const flux = new Float32Array( numFrames );
	const lowFlux = new Float32Array( numFrames );
	const energy = new Float32Array( numFrames );
	const invOn = 1.0 / maxOnset;
	const invLo = 1.0 / maxLow;
	const invEn = 1.0 / maxEnergy;

	for ( let f = 0; f < numFrames; f ++ ) {

		onset[ f ] *= invOn;
		lowOnset[ f ] *= invLo;
		rawEnergy[ f ] *= invEn;
		flux[ f ] = onset[ f ];
		lowFlux[ f ] = lowOnset[ f ];
		energy[ f ] = rawEnergy[ f ];

	}

	const bpmLo = Math.min( 220.0, Math.max( 40.0, minBpm ) );
	const bpmHi = Math.min( 260.0, Math.max( bpmLo + 10.0, maxBpm ) );
	const lagMin = Math.max( 4, Math.floor( 60.0 * frameRate / bpmHi ) );
	const lagMax = Math.max( lagMin + 1, Math.min( Math.max( 0, numFrames - 2 ), Math.ceil( 60.0 * frameRate / bpmLo ) ) );

	const acf = new Float64Array( lagMax + 2 );
	let acfMax = 1e-9;

	for ( let lag = lagMin; lag <= lagMax; lag ++ ) {

		let acc = 0.0;
		const limit = Math.max( 0, numFrames - lag );
		if ( limit === 0 ) continue;

		for ( let i = 0; i < limit; i ++ ) {

			acc += onset[ i ] * onset[ i + lag ];

		}

		const val = acc / limit;
		acf[ lag ] = val;
		if ( val > acfMax ) acfMax = val;

	}

	let bestLag = Math.floor( ( lagMin + lagMax ) / 2 );
	let bestScore = - 1.0;
	let totalScore = 0.0;
	let scoreCount = 0;

	for ( let lag = lagMin; lag <= lagMax; lag ++ ) {

		const candBpm = 60.0 * frameRate / lag;
		const logR = Math.log2( candBpm / 120.0 ) / 0.78;
		const prior = Math.exp( - 0.5 * logR * logR );
		const base = acf[ lag ] / acfMax;
		const doubleLag = lag * 2;
		const harm = doubleLag <= lagMax ? 0.35 * ( acf[ doubleLag ] / acfMax ) : 0.0;
		const halfLag = lag >> 1;
		const subHarm = halfLag >= lagMin ? 0.18 * ( acf[ halfLag ] / acfMax ) : 0.0;
		const sc = ( base + harm + subHarm ) * prior;

		totalScore += sc;
		scoreCount ++;

		if ( sc > bestScore ) {

			bestScore = sc;
			bestLag = lag;

		}

	}

	let refinedLag = bestLag;

	if ( bestLag > lagMin && bestLag < lagMax ) {

		const yL = acf[ bestLag - 1 ];
		const yC = acf[ bestLag ];
		const yR = acf[ bestLag + 1 ];
		const denom = yL - 2.0 * yC + yR;

		if ( Math.abs( denom ) > 1e-12 ) {

			const delta = Math.min( 0.5, Math.max( - 0.5, 0.5 * ( yL - yR ) / denom ) );
			refinedLag += delta;

		}

	}

	const estBpm = bestScore > 1e-6
		? Math.min( bpmHi, Math.max( bpmLo, 60.0 * frameRate / refinedLag ) )
		: 120.0;
	const meanScore = scoreCount > 0 ? totalScore / scoreCount : 1.0;
	const confidence = ( bestScore > 1e-6 && meanScore > 1e-9 )
		? Math.min( 1.0, Math.max( 0.0, ( bestScore / meanScore - 1.0 ) / 3.0 ) )
		: 0.0;

	const period = Math.max( 4.0, 60.0 * frameRate / estBpm );
	const tauMin = Math.max( 2, Math.floor( period * 0.55 ) );
	const tauMax = Math.max( tauMin + 1, Math.ceil( period * 1.85 ) );
	const tightness = 16.0;

	const penalties = new Float64Array( tauMax + 1 );

	for ( let tau = tauMin; tau <= tauMax; tau ++ ) {

		const lr = Math.log( tau / period );
		penalties[ tau ] = tightness * lr * lr;

	}

	const dp = new Float64Array( numFrames );
	const prevIdx = new Int32Array( numFrames );
	prevIdx.fill( - 1 );

	for ( let t = 0; t < numFrames; t ++ ) {

		let bestPrevScore = 0.0;
		let bestP = - 1;

		if ( t >= tauMin ) {

			const maxTau = Math.min( tauMax, t );
			let found = false;

			for ( let tau = tauMin; tau <= maxTau; tau ++ ) {

				const p = t - tau;
				const cand = dp[ p ] - penalties[ tau ];

				if ( ! found || cand > bestPrevScore ) {

					bestPrevScore = cand;
					bestP = p;
					found = true;

				}

			}

		}

		dp[ t ] = onset[ t ] + Math.max( 0.0, bestPrevScore );
		prevIdx[ t ] = bestPrevScore > 0.0 ? bestP : - 1;

	}

	const tailStart = Math.max( 0, numFrames - Math.max( 1, Math.ceil( period * 1.5 ) ) );
	let cur = tailStart;
	let bestEnd = - 1.0;

	for ( let t = tailStart; t < numFrames; t ++ ) {

		if ( dp[ t ] > bestEnd ) {

			bestEnd = dp[ t ];
			cur = t;

		}

	}

	let beatFrames = [];

	if ( bestEnd > 1e-6 && numFrames > 1 ) {

		let idx = cur;

		while ( idx >= 0 ) {

			beatFrames.push( idx );
			idx = prevIdx[ idx ];

		}

		beatFrames.reverse();

		if ( beatFrames.length > 0 ) {

			const lead = [];
			let pos = beatFrames[ 0 ] - period;

			while ( pos >= 0.0 ) {

				lead.push( Math.round( pos ) );
				pos -= period;

			}

			if ( lead.length > 0 ) {

				lead.reverse();
				beatFrames = lead.concat( beatFrames );

			}

		}

	} else {

		for ( let pos = 0.0; pos < numFrames; pos += period ) {

			beatFrames.push( Math.round( pos ) );

		}

	}

	const beats = new Float32Array( beatFrames.length );
	const invFr = 1.0 / frameRate;

	for ( let i = 0; i < beatFrames.length; i ++ ) {

		beats[ i ] = beatFrames[ i ] * invFr;

	}

	let bestPhase = 0;
	let bestPhaseScore = - 1.0;

	for ( let phase = 0; phase < beatsPerBar; phase ++ ) {

		let sc = 0.0;
		let cnt = 0;

		for ( let bi = phase; bi < beatFrames.length; bi += beatsPerBar ) {

			const bf = Math.min( numFrames - 1, beatFrames[ bi ] );
			const lo = Math.max( 0, bf - 1 );
			const hi = Math.min( numFrames, bf + 2 );
			let peakL = 0.0;
			let peakE = 0.0;

			for ( let k = lo; k < hi; k ++ ) {

				if ( lowOnset[ k ] > peakL ) peakL = lowOnset[ k ];
				if ( rawEnergy[ k ] > peakE ) peakE = rawEnergy[ k ];

			}

			sc += peakL * 0.7 + peakE * 0.3;
			cnt ++;

		}

		if ( cnt > 0 && sc / cnt > bestPhaseScore ) {

			bestPhaseScore = sc / cnt;
			bestPhase = phase;

		}

	}

	return {
		bpm: estBpm,
		confidence,
		downbeatOffset: bestPhase,
		frameRate,
		flux,
		lowFlux,
		energy,
		beats
	};

}

function _detectDropsAndSections( bars, energy, frameRate, duration ) {

	const drops = [];
	const sections = [];
	const numFrames = energy.length;

	if ( bars.length === 0 || numFrames === 0 ) {

		sections.push( { label: 'verse', start: 0, end: duration, energy: 0.5 } );
		return { drops, sections };

	}

	// Measure mean energy inside each musical bar and normalize relative to peak bar energy
	// so chorus drop detection works identically on dynamic and brick-walled tracks
	const barEnergies = new Float32Array( bars.length );
	let maxBarE = 1e-6;

	for ( let b = 0; b < bars.length; b ++ ) {

		const t0 = bars[ b ];
		const t1 = b + 1 < bars.length ? bars[ b + 1 ] : duration;
		const f0 = Math.max( 0, Math.min( numFrames - 1, Math.floor( t0 * frameRate ) ) );
		const f1 = Math.max( f0 + 1, Math.min( numFrames, Math.ceil( t1 * frameRate ) ) );
		let sum = 0;

		for ( let f = f0; f < f1; f ++ ) sum += energy[ f ];

		const avg = sum / ( f1 - f0 );
		barEnergies[ b ] = avg;
		if ( avg > maxBarE ) maxBarE = avg;

	}

	let globalMean = 0;

	for ( let b = 0; b < bars.length; b ++ ) {

		barEnergies[ b ] /= maxBarE;
		globalMean += barEnergies[ b ];

	}

	globalMean /= Math.max( 1, bars.length );

	// Detect high-impact musical drops (sharp bar-to-bar energy surge onto a high-energy bar)
	for ( let b = 1; b < bars.length; b ++ ) {

		const prevAvg = b >= 2 ? ( barEnergies[ b - 1 ] + barEnergies[ b - 2 ] ) * 0.5 : barEnergies[ b - 1 ];
		const curE = barEnergies[ b ];
		const jump = curE - prevAvg;

		if ( jump > 0.16 && curE > Math.max( 0.52, globalMean * 1.08 ) ) {

			const tooClose = drops.length > 0 && ( bars[ b ] - drops[ drops.length - 1 ].time ) < 3.5;

			if ( ! tooClose ) {

				drops.push( {
					time: bars[ b ],
					barIndex: b,
					energyJump: jump,
					strength: Math.min( 1.0, curE * 0.65 + jump * 1.1 )
				} );

			}

		}

	}

	// Classify each bar into structural energy zones for BEAT rhythm-elastic cutting
	const labels = new Array( bars.length );
	const hiThresh = Math.min( 0.85, Math.max( 0.48, globalMean * 1.14 ) );
	const loThresh = Math.max( 0.18, globalMean * 0.72 );

	for ( let b = 0; b < bars.length; b ++ ) {

		const e = barEnergies[ b ];
		const nextE = b + 1 < bars.length ? barEnergies[ b + 1 ] : e;

		if ( b === 0 && e < loThresh ) labels[ b ] = 'intro';
		else if ( b === bars.length - 1 && e < loThresh ) labels[ b ] = 'outro';
		else if ( e >= hiThresh ) labels[ b ] = 'drop';
		else if ( nextE >= hiThresh && nextE - e > 0.12 ) labels[ b ] = 'buildup';
		else labels[ b ] = 'verse';

	}

	// Merge contiguous identical bar labels into clean sections
	let secStart = 0;
	let secLabel = labels[ 0 ];
	let secSum = barEnergies[ 0 ];
	let secCnt = 1;

	for ( let b = 1; b < bars.length; b ++ ) {

		if ( labels[ b ] === secLabel ) {

			secSum += barEnergies[ b ];
			secCnt ++;

		} else {

			sections.push( {
				label: secLabel,
				start: secStart === 0 ? 0 : bars[ secStart ],
				end: bars[ b ],
				energy: secSum / secCnt
			} );
			secStart = b;
			secLabel = labels[ b ];
			secSum = barEnergies[ b ];
			secCnt = 1;

		}

	}

	sections.push( {
		label: secLabel,
		start: secStart === 0 ? 0 : bars[ secStart ],
		end: duration,
		energy: secSum / secCnt
	} );

	return { drops, sections };

}

/**
 * Deterministic musical timeline grid (BPM, beats, bars/downbeats, chorus drops, energy sections).
 * Provides zero-allocation `sample( timeSeconds, target )` for beat-locked animation & FX.
 */
export class BeatGrid {

	/**
	 * Constructs a BeatGrid from pre-analyzed beat/bar/drop/section descriptors.
	 *
	 * @param {Object} data - Analyzed beat grid payload.
	 */
	constructor( data ) {

		this.isBeatGrid = true;
		this.bpm = Number( data.bpm ) || 120;
		this.confidence = Number( data.confidence ) || 0;
		this.beatsPerBar = Math.max( 2, Math.round( data.beatsPerBar || 4 ) );
		this.downbeatOffset = Math.max( 0, Math.round( data.downbeatOffset || 0 ) );
		this.duration = Math.max( 0, Number( data.duration ) || 0 );
		this.frameRate = Number( data.frameRate ) || 86.1328125;
		this.backend = data.backend || 'js';
		this.elapsedMs = Number( data.elapsedMs ) || 0;

		this.beats = data.beats instanceof Float32Array ? data.beats : new Float32Array( data.beats || [] );
		this.bars = data.bars instanceof Float32Array ? data.bars : new Float32Array( data.bars || [] );
		this.flux = data.flux instanceof Float32Array ? data.flux : new Float32Array( data.flux || [] );
		this.lowFlux = data.lowFlux instanceof Float32Array ? data.lowFlux : new Float32Array( data.lowFlux || [] );
		this.energy = data.energy instanceof Float32Array ? data.energy : new Float32Array( data.energy || [] );
		this.drops = Array.isArray( data.drops ) ? data.drops.slice() : [];
		this.sections = Array.isArray( data.sections ) ? data.sections.slice() : [];

	}

	/**
	 * Restores a `BeatGrid` from serialized JSON (e.g. passed from CLI into browser player).
	 *
	 * @param {Object|string} json - Serialized BeatGrid JSON.
	 * @return {BeatGrid} Hydrated `BeatGrid` instance.
	 */
	static fromJSON( json ) {

		const parsed = typeof json === 'string' ? JSON.parse( json ) : json;
		return new BeatGrid( parsed );

	}

	/**
	 * Serializes this `BeatGrid` to compact JSON (downsampling onset/energy curves to ~30 Hz if dense).
	 *
	 * @param {Object} [options={}] - `{ maxCurveRate = 30 }`.
	 * @return {Object} Plain JSON-serializable BeatGrid object.
	 */
	toJSON( options = {} ) {

		const maxRate = options.maxCurveRate !== undefined ? options.maxCurveRate : 30;
		let frameRate = this.frameRate;
		let fluxArr = this.flux;
		let lowArr = this.lowFlux;
		let energyArr = this.energy;

		if ( maxRate > 0 && this.frameRate > maxRate * 1.25 && this.flux.length > 16 ) {

			const step = Math.max( 1, Math.round( this.frameRate / maxRate ) );
			frameRate = this.frameRate / step;
			const len = Math.ceil( this.flux.length / step );
			fluxArr = new Float32Array( len );
			lowArr = new Float32Array( len );
			energyArr = new Float32Array( len );

			for ( let i = 0; i < len; i ++ ) {

				const src = Math.min( this.flux.length - 1, i * step );
				fluxArr[ i ] = Math.round( this.flux[ src ] * 1000 ) / 1000;
				lowArr[ i ] = Math.round( this.lowFlux[ src ] * 1000 ) / 1000;
				energyArr[ i ] = Math.round( this.energy[ src ] * 1000 ) / 1000;

			}

		}

		const roundArr = ( typed ) => {

			const out = new Array( typed.length );
			for ( let i = 0; i < typed.length; i ++ ) out[ i ] = Math.round( typed[ i ] * 10000 ) / 10000;
			return out;

		};

		return {
			bpm: Math.round( this.bpm * 100 ) / 100,
			confidence: Math.round( this.confidence * 1000 ) / 1000,
			beatsPerBar: this.beatsPerBar,
			downbeatOffset: this.downbeatOffset,
			duration: Math.round( this.duration * 10000 ) / 10000,
			frameRate: Math.round( frameRate * 1000 ) / 1000,
			backend: this.backend,
			beats: roundArr( this.beats ),
			bars: roundArr( this.bars ),
			flux: roundArr( fluxArr ),
			lowFlux: roundArr( lowArr ),
			energy: roundArr( energyArr ),
			drops: this.drops,
			sections: this.sections
		};

	}

	/**
	 * Returns the timestamp in seconds of musical beat `beatNumber` (0-indexed; extrapolates smoothly if out of range).
	 *
	 * @param {number} beatNumber - 0-indexed beat index.
	 * @return {number} Beat timestamp in seconds.
	 */
	getBeatTime( beatNumber ) {

		const period = 60 / this.bpm;
		if ( this.beats.length === 0 ) return Math.max( 0, beatNumber * period );

		const idx = Math.floor( beatNumber );
		const frac = beatNumber - idx;

		if ( idx < 0 ) return Math.max( 0, this.beats[ 0 ] + beatNumber * period );

		if ( idx >= this.beats.length - 1 ) {

			const last = this.beats[ this.beats.length - 1 ];
			return last + ( beatNumber - ( this.beats.length - 1 ) ) * period;

		}

		return this.beats[ idx ] + ( this.beats[ idx + 1 ] - this.beats[ idx ] ) * frac;

	}

	/**
	 * Returns the timestamp in seconds of musical bar `barNumber` (0-indexed).
	 *
	 * @param {number} barNumber - 0-indexed bar number.
	 * @return {number} Downbeat timestamp in seconds.
	 */
	getBarTime( barNumber ) {

		const barDur = ( 60 / this.bpm ) * this.beatsPerBar;
		if ( this.bars.length === 0 ) return Math.max( 0, barNumber * barDur );

		const idx = Math.floor( barNumber );
		const frac = barNumber - idx;

		if ( idx < 0 ) return Math.max( 0, this.bars[ 0 ] + barNumber * barDur );

		if ( idx >= this.bars.length - 1 ) {

			return this.bars[ this.bars.length - 1 ] + ( barNumber - ( this.bars.length - 1 ) ) * barDur;

		}

		return this.bars[ idx ] + ( this.bars[ idx + 1 ] - this.bars[ idx ] ) * frac;

	}

	/**
	 * Snaps `timeSeconds` to the nearest beat timestamp if within `maxDeltaSeconds`.
	 *
	 * @param {number} timeSeconds - Unsnapped time.
	 * @param {number} [maxDeltaSeconds=Infinity] - Maximum snap window in seconds.
	 * @return {number} Snapped beat timestamp.
	 */
	snapToNearestBeat( timeSeconds, maxDeltaSeconds = Infinity ) {

		if ( this.beats.length === 0 ) return timeSeconds;
		let bestT = timeSeconds;
		let bestD = Infinity;

		for ( let i = 0; i < this.beats.length; i ++ ) {

			const d = Math.abs( this.beats[ i ] - timeSeconds );

			if ( d < bestD ) {

				bestD = d;
				bestT = this.beats[ i ];

			}

		}

		return bestD <= maxDeltaSeconds ? bestT : timeSeconds;

	}

	/**
	 * Alias for {@link BeatGrid#snapToNearestBeat}.
	 *
	 * @param {number} timeSeconds - Unsnapped time.
	 * @param {number} [maxDeltaSeconds=Infinity] - Maximum snap window in seconds.
	 * @return {number} Snapped beat timestamp.
	 */
	snapToBeat( timeSeconds, maxDeltaSeconds = Infinity ) {

		return this.snapToNearestBeat( timeSeconds, maxDeltaSeconds );

	}

	/**
	 * Snaps `timeSeconds` to the nearest bar downbeat timestamp if within `maxDeltaSeconds`.
	 *
	 * @param {number} timeSeconds - Unsnapped time.
	 * @param {number} [maxDeltaSeconds=Infinity] - Maximum snap window in seconds.
	 * @return {number} Snapped bar downbeat timestamp.
	 */
	snapToBar( timeSeconds, maxDeltaSeconds = Infinity ) {

		if ( this.bars.length === 0 ) return timeSeconds;
		let bestT = timeSeconds;
		let bestD = Infinity;

		for ( let i = 0; i < this.bars.length; i ++ ) {

			const d = Math.abs( this.bars[ i ] - timeSeconds );

			if ( d < bestD ) {

				bestD = d;
				bestT = this.bars[ i ];

			}

		}

		return bestD <= maxDeltaSeconds ? bestT : timeSeconds;

	}

	/**
	 * Pure-time deterministic lookup of musical beat phase, kick impulses, energy, and song section.
	 *
	 * @param {number} timeSeconds - Playback time in seconds.
	 * @param {Object} [target={}] - Optional reusable output object for zero per-frame allocations.
	 * @return {{
	 *   time: number,
	 *   bpm: number,
	 *   beatIndex: number,
	 *   barIndex: number,
	 *   beatInBar: number,
	 *   beatPhase: number,
	 *   barPhase: number,
	 *   beatKick: number,
	 *   downbeatKick: number,
	 *   dropKick: number,
	 *   onset: number,
	 *   bassOnset: number,
	 *   energy: number,
	 *   section: string
	 * }} Musical state at `timeSeconds`.
	 */
	sample( timeSeconds, target = {} ) {

		const t = Math.max( 0, Number( timeSeconds ) || 0 );
		const beatPeriod = 60.0 / this.bpm;

		// Binary search active beat index
		let beatIdx = 0;
		let beatStart = 0;
		let beatEnd = beatPeriod;

		if ( this.beats.length > 0 ) {

			let lo = 0;
			let hi = this.beats.length - 1;

			while ( lo < hi ) {

				const mid = ( lo + hi + 1 ) >> 1;
				if ( this.beats[ mid ] <= t ) lo = mid;
				else hi = mid - 1;

			}

			if ( t < this.beats[ 0 ] ) {

				beatIdx = 0;
				beatStart = 0;
				beatEnd = Math.max( 1e-3, this.beats[ 0 ] );

			} else {

				beatIdx = lo;
				beatStart = this.beats[ lo ];
				beatEnd = lo + 1 < this.beats.length ? this.beats[ lo + 1 ] : beatStart + beatPeriod;

			}

		} else {

			beatIdx = Math.floor( t / beatPeriod );
			beatStart = beatIdx * beatPeriod;
			beatEnd = beatStart + beatPeriod;

		}

		const beatDur = Math.max( 1e-3, beatEnd - beatStart );
		const dtBeat = Math.max( 0, t - beatStart );
		const beatPhase = Math.min( 1, dtBeat / beatDur );
		const beatKick = Math.exp( - dtBeat * 13.5 );

		// Bar / downbeat lookup
		let barIdx = 0;
		let barStart = 0;
		let barEnd = beatPeriod * this.beatsPerBar;

		if ( this.bars.length > 0 ) {

			let lo = 0;
			let hi = this.bars.length - 1;

			while ( lo < hi ) {

				const mid = ( lo + hi + 1 ) >> 1;
				if ( this.bars[ mid ] <= t ) lo = mid;
				else hi = mid - 1;

			}

			if ( t >= this.bars[ 0 ] ) {

				barIdx = lo;
				barStart = this.bars[ lo ];
				barEnd = lo + 1 < this.bars.length ? this.bars[ lo + 1 ] : barStart + beatPeriod * this.beatsPerBar;

			} else {

				barIdx = 0;
				barStart = 0;
				barEnd = Math.max( 1e-3, this.bars[ 0 ] );

			}

		} else {

			barIdx = Math.floor( beatIdx / this.beatsPerBar );
			barStart = barIdx * beatPeriod * this.beatsPerBar;
			barEnd = barStart + beatPeriod * this.beatsPerBar;

		}

		const dtBar = Math.max( 0, t - barStart );
		const barPhase = Math.min( 1, dtBar / Math.max( 1e-3, barEnd - barStart ) );
		const downbeatKick = ( this.bars.length === 0 || t >= this.bars[ 0 ] ) ? Math.exp( - dtBar * 8.5 ) : 0;
		const beatInBar = ( ( beatIdx - this.downbeatOffset ) % this.beatsPerBar + this.beatsPerBar ) % this.beatsPerBar;

		// Chorus drop impulse
		let dropKick = 0;

		for ( let i = 0; i < this.drops.length; i ++ ) {

			const dtDrop = t - this.drops[ i ].time;

			if ( dtDrop >= 0 && dtDrop < 1.8 ) {

				const k = this.drops[ i ].strength * Math.exp( - dtDrop * 4.2 );
				if ( k > dropKick ) dropKick = k;

			}

		}

		// Interpolate spectral flux & RMS energy curves
		let onsetVal = 0;
		let bassVal = 0;
		let energyVal = 0.5;

		if ( this.flux.length > 0 ) {

			const fPos = t * this.frameRate;
			const f0 = Math.min( this.flux.length - 1, Math.max( 0, Math.floor( fPos ) ) );
			const f1 = Math.min( this.flux.length - 1, f0 + 1 );
			const frac = Math.min( 1, Math.max( 0, fPos - f0 ) );

			onsetVal = this.flux[ f0 ] + ( this.flux[ f1 ] - this.flux[ f0 ] ) * frac;
			bassVal = this.lowFlux[ f0 ] + ( this.lowFlux[ f1 ] - this.lowFlux[ f0 ] ) * frac;
			energyVal = this.energy[ f0 ] + ( this.energy[ f1 ] - this.energy[ f0 ] ) * frac;

		}

		let section = 'verse';

		for ( let i = 0; i < this.sections.length; i ++ ) {

			if ( t >= this.sections[ i ].start && ( t < this.sections[ i ].end || i === this.sections.length - 1 ) ) {

				section = this.sections[ i ].label;
				break;

			}

		}

		target.time = t;
		target.bpm = this.bpm;
		target.beatIndex = beatIdx;
		target.barIndex = barIdx;
		target.beatInBar = beatInBar;
		target.beatPhase = beatPhase;
		target.barPhase = barPhase;
		target.beatKick = beatKick;
		target.downbeatKick = downbeatKick;
		target.dropKick = dropKick;
		target.onset = onsetVal;
		target.bassOnset = bassVal;
		target.energy = energyVal;
		target.section = section;
		return target;

	}

}

/**
 * Analyzes mono PCM samples or a raw WAV buffer into a complete {@link BeatGrid}
 * (BPM, DP-aligned beats, downbeat bars, chorus drops, and energy sections).
 *
 * @param {(Float32Array|Uint8Array|ArrayBuffer)} pcmOrWav - Mono `Float32Array` PCM or raw WAV bytes.
 * @param {(number|Object)} [sampleRateOrOptions=44100] - Sample rate in Hz (when passing PCM) or options object (when passing WAV).
 * @param {Object} [options={}] - `{ hopSize = 512, fftSize = 1024, minBpm = 68, maxBpm = 185, beatsPerBar = 4, useWasm = true }`.
 * @return {BeatGrid} Analyzed musical beat grid.
 */
export function analyzeBeatGrid( pcmOrWav, sampleRateOrOptions = 44100, options = {} ) {

	const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
	let pcm;
	let sampleRate;
	let opts;

	if ( pcmOrWav instanceof Float32Array ) {

		pcm = pcmOrWav;
		sampleRate = typeof sampleRateOrOptions === 'number' ? sampleRateOrOptions : 44100;
		opts = typeof sampleRateOrOptions === 'object' ? ( sampleRateOrOptions || {} ) : ( options || {} );

	} else if ( pcmOrWav instanceof ArrayBuffer || ArrayBuffer.isView( pcmOrWav ) ) {

		const parsed = parseWavBuffer( pcmOrWav );
		pcm = parsed.samples;
		sampleRate = parsed.sampleRate;
		opts = typeof sampleRateOrOptions === 'object' ? ( sampleRateOrOptions || {} ) : ( options || {} );

	} else {

		throw new Error( 'analyzeBeatGrid: Float32Array PCM or WAV ArrayBuffer/Uint8Array is required.' );

	}

	const beatsPerBar = Math.min( 8, Math.max( 2, Math.round( opts.beatsPerBar || 4 ) ) );
	const params = {
		hopSize: opts.hopSize || 512,
		fftSize: opts.fftSize || 1024,
		minBpm: opts.minBpm !== undefined ? opts.minBpm : 68,
		maxBpm: opts.maxBpm !== undefined ? opts.maxBpm : 185,
		beatsPerBar
	};

	let res = null;
	let backend = 'js';

	if ( opts.useWasm !== false && _beatWasmBridge ) {

		res = _beatWasmBridge( pcm, sampleRate, params );
		if ( res ) backend = 'wasm';

	}

	if ( ! res ) {

		res = _jsAnalyzeBeatGrid( pcm, sampleRate, params );
		backend = 'js';

	}

	// Derive bar downbeat array from beats + voted downbeatOffset
	const barList = [];

	for ( let i = res.downbeatOffset; i < res.beats.length; i += beatsPerBar ) {

		barList.push( res.beats[ i ] );

	}

	const bars = new Float32Array( barList );
	const duration = pcm.length / sampleRate;
	const { drops, sections } = _detectDropsAndSections( bars, res.energy, res.frameRate, duration );

	const elapsedMs = ( typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now() ) - t0;

	return new BeatGrid( {
		bpm: res.bpm,
		confidence: res.confidence,
		beatsPerBar,
		downbeatOffset: res.downbeatOffset,
		duration,
		frameRate: res.frameRate,
		backend,
		elapsedMs,
		beats: res.beats,
		bars,
		flux: res.flux,
		lowFlux: res.lowFlux,
		energy: res.energy,
		drops,
		sections
	} );

}
