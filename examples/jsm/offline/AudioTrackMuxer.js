/**
 * Pure-Node studio audio mastering, zero-asset procedural WAV synthesizer,
 * and FFmpeg video+audio muxing / media probing utilities for Rusty3JS offline films.
 *
 * Designed to pair directly with {@link AudioReactiveDriver} and {@link CaptureServer}:
 * - `encodeWavBuffer`: zero-dependency RIFF/WAVE encoder (16-bit PCM & 32-bit IEEE float, mono/multi-channel).
 * - `generateSynthTrack`: deterministic seeded stereo studio soundtrack synthesizer (`CINEMA_PULSE`,
 *   `EXPLAINER_BEAT`, `AMBIENT_PAD`) with punchy beat transients for audio-reactive animation.
 * - `buildMuxArgs` & `muxAudioVideo`: deterministic FFmpeg `-filter_complex` multi-track audio mixer
 *   (`volume`, `afade`, `adelay`, `amix`) and MP4 muxer.
 * - `probeMedia`: structured `ffprobe` media inspector.
 *
 * @module AudioTrackMuxer
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { wasmGenerateSynthTrack, wasmEncodeWavPCM16Stereo } from '../wasm/RustyWasmCore.js';

const TWO_PI = Math.PI * 2;
const WAV_FORMAT_PCM = 1;
const WAV_FORMAT_IEEE_FLOAT = 3;

const SYNTH_STYLES = Object.freeze( [
	'CINEMA_PULSE',
	'EXPLAINER_BEAT',
	'AMBIENT_PAD'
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
 * Writes an ASCII string into a `DataView` starting at `offset`.
 *
 * @private
 * @param {DataView} view - Target DataView.
 * @param {number} offset - Starting byte offset.
 * @param {string} text - ASCII characters to write.
 */
function _writeAscii( view, offset, text ) {

	for ( let i = 0; i < text.length; i ++ ) {

		view.setUint8( offset + i, text.charCodeAt( i ) );

	}

}

/**
 * Formats a finite number cleanly for FFmpeg filter expressions without floating-point noise.
 *
 * @private
 * @param {number} value - Numeric value.
 * @return {string} Clean decimal string.
 */
function _formatFilterNumber( value ) {

	if ( ! Number.isFinite( value ) ) return '0';
	const rounded = Number( value.toFixed( 6 ) );
	return String( rounded === 0 ? 0 : rounded );

}

/**
 * Parses an FFprobe rational framerate string (e.g. `'30000/1001'`, `'60/1'`, `'24'`) to FPS.
 *
 * @private
 * @param {string|undefined} rateStr - FFprobe rate string.
 * @return {number} Framerate in frames per second, or `0` if invalid.
 */
function _parseFrameRate( rateStr ) {

	if ( typeof rateStr !== 'string' || rateStr.length === 0 ) return 0;

	const slashIdx = rateStr.indexOf( '/' );

	if ( slashIdx !== - 1 ) {

		const num = Number( rateStr.slice( 0, slashIdx ) );
		const den = Number( rateStr.slice( slashIdx + 1 ) );

		if ( Number.isFinite( num ) && Number.isFinite( den ) && den > 0 && num > 0 ) {

			return num / den;

		}

		return 0;

	}

	const direct = Number( rateStr );
	return Number.isFinite( direct ) && direct > 0 ? direct : 0;

}

/**
 * Normalizes a mono or multi-channel input into an array of equal-length channel buffers.
 *
 * @private
 * @param {Float32Array|Array<Float32Array>|Array<number>} channels - Mono array or array of channel arrays.
 * @return {Array<Float32Array|Array<number>>} Normalized array of channel buffers.
 */
function _normalizeChannels( channels ) {

	if ( ArrayBuffer.isView( channels ) ) {

		return [ channels ];

	}

	if ( Array.isArray( channels ) ) {

		if ( channels.length === 0 ) {

			throw new Error( 'encodeWavBuffer: channels array must not be empty.' );

		}

		if ( ArrayBuffer.isView( channels[ 0 ] ) || Array.isArray( channels[ 0 ] ) ) {

			const expectedLen = channels[ 0 ].length;

			for ( let ch = 1; ch < channels.length; ch ++ ) {

				const buf = channels[ ch ];

				if ( ! buf || typeof buf.length !== 'number' ) {

					throw new Error( `encodeWavBuffer: Channel ${ ch } must be a Float32Array or numeric array.` );

				}

				if ( buf.length !== expectedLen ) {

					throw new Error( `encodeWavBuffer: Channel ${ ch } length (${ buf.length }) does not match channel 0 length (${ expectedLen }).` );

				}

			}

			return channels;

		}

		return [ channels ];

	}

	throw new Error( 'encodeWavBuffer: Expected a mono Float32Array or an array of channel Float32Arrays.' );

}

/**
 * Encodes mono or multi-channel normalized floating-point audio into a standards-compliant
 * uncompressed RIFF/WAVE `Uint8Array` buffer (16-bit signed PCM or 32-bit IEEE float).
 *
 * Guaranteed round-trip decodable by `AudioReactiveDriver.fromWavBuffer` and `parseWavBuffer`.
 *
 * @param {Float32Array|Array<Float32Array>} channels - Mono `Float32Array` or `[ left, right, ... ]` channel arrays in `[-1, 1]`.
 * @param {number} [sampleRate=44100] - Sample rate in Hz.
 * @param {number} [bitDepth=16] - Bit depth: `16` (signed integer PCM) or `32` (IEEE 754 float).
 * @return {Uint8Array} Valid RIFF/WAVE binary payload.
 */
function encodeWavBuffer( channels, sampleRate = 44100, bitDepth = 16 ) {

	const channelList = _normalizeChannels( channels );

	if ( ! Number.isFinite( sampleRate ) || sampleRate <= 0 ) {

		throw new Error( `encodeWavBuffer: Invalid sampleRate (${ sampleRate }); expected a positive finite number.` );

	}

	if ( bitDepth !== 16 && bitDepth !== 32 ) {

		throw new Error( `encodeWavBuffer: Unsupported bitDepth (${ bitDepth }); expected 16 (PCM) or 32 (IEEE float).` );

	}

	const sr = Math.round( sampleRate );
	const numChannels = channelList.length;
	const numFrames = channelList[ 0 ].length;
	const audioFormat = bitDepth === 32 ? WAV_FORMAT_IEEE_FLOAT : WAV_FORMAT_PCM;
	const bytesPerSample = bitDepth >> 3;
	const blockAlign = numChannels * bytesPerSample;
	const byteRate = sr * blockAlign;
	const dataSize = numFrames * blockAlign;
	const dataPad = dataSize & 1;
	const totalSize = 44 + dataSize + dataPad;

	const bytes = new Uint8Array( totalSize );
	const view = new DataView( bytes.buffer );

	// RIFF chunk descriptor
	_writeAscii( view, 0, 'RIFF' );
	view.setUint32( 4, totalSize - 8, true );
	_writeAscii( view, 8, 'WAVE' );

	// fmt sub-chunk
	_writeAscii( view, 12, 'fmt ' );
	view.setUint32( 16, 16, true );
	view.setUint16( 20, audioFormat, true );
	view.setUint16( 22, numChannels, true );
	view.setUint32( 24, sr, true );
	view.setUint32( 28, byteRate, true );
	view.setUint16( 32, blockAlign, true );
	view.setUint16( 34, bitDepth, true );

	// data sub-chunk
	_writeAscii( view, 36, 'data' );
	view.setUint32( 40, dataSize, true );

	let offset = 44;

	if ( bitDepth === 16 ) {

		const usedWasm = numChannels === 2 && wasmEncodeWavPCM16Stereo( channelList[ 0 ], channelList[ 1 ], bytes, offset );

		if ( ! usedWasm ) {

			for ( let frame = 0; frame < numFrames; frame ++ ) {

				for ( let ch = 0; ch < numChannels; ch ++ ) {

					const raw = channelList[ ch ][ frame ];
					const clamped = Number.isFinite( raw ) ? _clamp( raw, - 1, 1 ) : 0;
					const scaled = clamped < 0 ? Math.round( clamped * 32768 ) : Math.round( clamped * 32767 );
					view.setInt16( offset, _clamp( scaled, - 32768, 32767 ), true );
					offset += 2;

				}

			}

		}

	} else {

		for ( let frame = 0; frame < numFrames; frame ++ ) {

			for ( let ch = 0; ch < numChannels; ch ++ ) {

				const raw = channelList[ ch ][ frame ];
				const clamped = Number.isFinite( raw ) ? _clamp( raw, - 1, 1 ) : 0;
				view.setFloat32( offset, clamped, true );
				offset += 4;

			}

		}

	}

	return bytes;

}

/**
 * Generates a deterministic, zero-asset stereo studio soundtrack synthesized entirely in JS
 * and encoded to a ready-to-use RIFF/WAVE buffer.
 *
 * Styles:
 * - `'CINEMA_PULSE'`: Punchy four-on-the-floor sub-bass kick + click transient (strong `AudioReactiveDriver`
 *   `bass` and `onset` peaks on every beat), sidechained minor-9th cinematic stereo pad, crisp off-beat hi-hats,
 *   and stereo arpeggiated plucks.
 * - `'EXPLAINER_BEAT'`: Tight modern groove with kick, backbeat snare/clap on beats 2 & 4, bright 8th-note
 *   hi-hats, warm major-7th stereo plucks, and light harmonic pad.
 * - `'AMBIENT_PAD'`: Lush slowly evolving stereo chord pad with gentle harmonic shimmer and soft downbeat sub-pulse.
 *
 * @param {Object} [options={}] - Synthesis options.
 * @param {number} [options.duration=4.0] - Track duration in seconds.
 * @param {number} [options.sampleRate=44100] - Audio sample rate in Hz.
 * @param {number} [options.bpm=120] - Tempo in beats per minute.
 * @param {string} [options.style='CINEMA_PULSE'] - Style preset (`'CINEMA_PULSE'`, `'EXPLAINER_BEAT'`, `'AMBIENT_PAD'`).
 * @param {number} [options.seed=42] - Deterministic PRNG seed.
 * @param {number} [options.bitDepth=16] - Output WAV bit depth (`16` or `32`).
 * @return {Object} Synthesized stereo audio `{ left, right, mono, sampleRate, duration, bpm, style, seed, wavBuffer }`.
 */
function generateSynthTrack( options = {} ) {

	const duration = options.duration !== undefined ? options.duration : 4.0;
	const sampleRate = options.sampleRate !== undefined ? Math.round( options.sampleRate ) : 44100;
	const bpm = options.bpm !== undefined ? options.bpm : 120;
	const style = options.style !== undefined ? options.style : 'CINEMA_PULSE';
	const seed = options.seed !== undefined ? options.seed : 42;
	const bitDepth = options.bitDepth !== undefined ? options.bitDepth : 16;

	if ( ! Number.isFinite( duration ) || duration <= 0 ) {

		throw new Error( `generateSynthTrack: Invalid duration (${ duration }); expected a positive finite number.` );

	}

	if ( ! Number.isFinite( sampleRate ) || sampleRate <= 0 ) {

		throw new Error( `generateSynthTrack: Invalid sampleRate (${ sampleRate }); expected a positive finite number.` );

	}

	if ( ! Number.isFinite( bpm ) || bpm <= 0 ) {

		throw new Error( `generateSynthTrack: Invalid bpm (${ bpm }); expected a positive finite number.` );

	}

	if ( SYNTH_STYLES.indexOf( style ) === - 1 ) {

		throw new Error( `generateSynthTrack: Unknown style "${ style }". Expected one of: ${ SYNTH_STYLES.join( ', ' ) }.` );

	}

	const numSamples = Math.max( 1, Math.round( duration * sampleRate ) );

	const styleId = style === 'CINEMA_PULSE' ? 0 : ( style === 'EXPLAINER_BEAT' ? 1 : 2 );
	const wasmSynth = wasmGenerateSynthTrack( numSamples, sampleRate, bpm, styleId, seed >>> 0 );

	if ( wasmSynth !== null ) {

		const wavBuffer = encodeWavBuffer( [ wasmSynth.left, wasmSynth.right ], sampleRate, bitDepth );

		return {
			left: wasmSynth.left,
			right: wasmSynth.right,
			mono: wasmSynth.mono,
			sampleRate,
			duration: numSamples / sampleRate,
			bpm,
			style,
			seed,
			wavBuffer
		};

	}

	const left = new Float32Array( numSamples );
	const right = new Float32Array( numSamples );
	const mono = new Float32Array( numSamples );

	const rng = _mulberry32( seed );
	const beatDuration = 60 / bpm;
	const eighthDuration = beatDuration * 0.5;
	const barDuration = beatDuration * 4;

	// Seed-driven subtle tonal & timbre variations while remaining 100% deterministic
	const detuneCents = ( rng() - 0.5 ) * 6;
	const detuneRatio = Math.pow( 2, detuneCents / 1200 );

	// Harmonic chord voicings (Hz) for each style
	const cinemaChords = [
		[ 146.83, 220.0, 261.63, 329.63 ], // Dm9
		[ 116.54, 174.61, 220.0, 293.66 ], // Bbmaj7
		[ 130.81, 196.0, 246.94, 293.66 ], // Cmaj9
		[ 110.0, 164.81, 220.0, 261.63 ] // Am7
	];
	const explainerChords = [
		[ 261.63, 329.63, 392.0, 493.88 ], // Cmaj7
		[ 220.0, 261.63, 329.63, 392.0 ], // Am7
		[ 174.61, 220.0, 261.63, 329.63 ], // Fmaj7
		[ 196.0, 246.94, 293.66, 392.0 ] // G6
	];
	const ambientChords = [
		[ 130.81, 196.0, 246.94, 293.66, 392.0 ], // Cmaj9
		[ 146.83, 220.0, 261.63, 329.63, 440.0 ] // Dm9
	];

	const arpNotesCinema = [ 293.66, 349.23, 440.0, 523.25, 659.25, 523.25, 440.0, 349.23 ];
	const arpNotesExplainer = [ 523.25, 659.25, 783.99, 987.77, 783.99, 659.25, 587.33, 493.88 ];

	// Random starting chord offset from seed (keeps musical phrasing consistent across seeds)
	const chordOffset = Math.floor( rng() * 4 );

	// Filter state for deterministic high-pass noise (hi-hat / snare)
	let prevNoiseL = 0;
	let prevNoiseR = 0;
	let prevNoise2L = 0;
	let prevNoise2R = 0;

	const fadeOutSamples = Math.min( Math.round( sampleRate * 0.008 ), Math.floor( numSamples * 0.1 ) );
	const fadeOutStart = numSamples - fadeOutSamples;

	let peakAbs = 0;

	for ( let i = 0; i < numSamples; i ++ ) {

		const t = i / sampleRate;
		const beatPos = t / beatDuration;
		const beatIdx = Math.floor( beatPos );
		const tauBeat = t - beatIdx * beatDuration;

		const eighthPos = t / eighthDuration;
		const eighthIdx = Math.floor( eighthPos );
		const tauEighth = t - eighthIdx * eighthDuration;

		const barIdx = Math.floor( t / barDuration );
		const tauBar = t - barIdx * barDuration;

		// Deterministic stereo white noise + 2-stage high-pass for crisp hats & transient clicks
		const rawNoiseL = rng() * 2 - 1;
		const rawNoiseR = rng() * 2 - 1;
		const hp1L = rawNoiseL - prevNoiseL;
		const hp1R = rawNoiseR - prevNoiseR;
		const hp2L = hp1L - prevNoise2L;
		const hp2R = hp1R - prevNoise2R;
		prevNoiseL = rawNoiseL;
		prevNoiseR = rawNoiseR;
		prevNoise2L = hp1L;
		prevNoise2R = hp1R;

		let sampleL = 0;
		let sampleR = 0;

		if ( style === 'CINEMA_PULSE' ) {

			// 1. Punchy studio kick + sub-bass on every beat (fast 1.2ms attack, crisp pitch sweep 165Hz -> 54Hz)
			const kickAttack = 1 - Math.exp( - tauBeat / 0.0012 );
			const kickAmp = kickAttack * Math.exp( - tauBeat / 0.11 );
			const kickSweepDecay = 0.026;
			const kickPhase = TWO_PI * ( 54 * tauBeat + 111 * kickSweepDecay * ( 1 - Math.exp( - tauBeat / kickSweepDecay ) ) );
			const kickBody = Math.sin( kickPhase ) * kickAmp * 0.78;

			// Sharp beater click transient for strong spectral flux onset right on beat timestamps
			const clickAmp = Math.exp( - tauBeat / 0.0045 );
			const clickTone = ( Math.sin( TWO_PI * 1650 * tauBeat ) * 0.5 + hp1L * 0.35 ) * clickAmp * 0.36;
			const kick = kickBody + clickTone;

			sampleL += kick;
			sampleR += kick;

			// 2. Sidechained warm harmonic chord pad (ducks right on beat hit so onset contrast stays crisp)
			const sidechain = 0.28 + 0.72 * ( 1 - Math.exp( - tauBeat / 0.12 ) );
			const chord = cinemaChords[ ( barIdx + chordOffset ) % cinemaChords.length ];
			let padL = 0;
			let padR = 0;

			for ( let n = 0; n < chord.length; n ++ ) {

				const f = chord[ n ] * detuneRatio;
				const fL = f * ( 1 - 0.0022 * ( n + 1 ) );
				const fR = f * ( 1 + 0.0022 * ( n + 1 ) );
				padL += Math.sin( TWO_PI * fL * t ) + 0.22 * Math.sin( TWO_PI * fL * 2 * t );
				padR += Math.sin( TWO_PI * fR * t ) + 0.22 * Math.sin( TWO_PI * fR * 2 * t );

			}

			const padGain = 0.042 * sidechain;
			sampleL += padL * padGain;
			sampleR += padR * padGain;

			// 3. Crisp off-beat hi-hat (on odd 8th-note subdivisions)
			if ( ( eighthIdx & 1 ) === 1 ) {

				const hatEnv = Math.exp( - tauEighth / 0.022 );
				sampleL += hp2L * hatEnv * 0.075;
				sampleR += hp2R * hatEnv * 0.075;

			}

			// 4. Stereo arpeggiated pluck on every 8th note (subtle mid-high sparkle)
			const pluckFreq = arpNotesCinema[ ( eighthIdx + chordOffset ) % arpNotesCinema.length ] * detuneRatio;
			const pluckAttack = 1 - Math.exp( - tauEighth / 0.002 );
			const pluckEnv = pluckAttack * Math.exp( - tauEighth / 0.085 );
			const pluckSig = ( Math.sin( TWO_PI * pluckFreq * tauEighth ) + 0.35 * Math.sin( TWO_PI * pluckFreq * 2 * tauEighth ) ) * pluckEnv * 0.10;
			const pan = ( eighthIdx & 1 ) === 0 ? 0.32 : 0.68;
			sampleL += pluckSig * ( 1 - pan );
			sampleR += pluckSig * pan;

		} else if ( style === 'EXPLAINER_BEAT' ) {

			// 1. Tight punchy kick on every beat (60Hz fundamental, 175Hz sweep)
			const kickAttack = 1 - Math.exp( - tauBeat / 0.001 );
			const kickAmp = kickAttack * Math.exp( - tauBeat / 0.095 );
			const kickPhase = TWO_PI * ( 60 * tauBeat + 115 * 0.022 * ( 1 - Math.exp( - tauBeat / 0.022 ) ) );
			const clickAmp = Math.exp( - tauBeat / 0.004 );
			const kick = Math.sin( kickPhase ) * kickAmp * 0.72 + ( Math.sin( TWO_PI * 1900 * tauBeat ) * 0.45 + hp1L * 0.3 ) * clickAmp * 0.32;

			sampleL += kick;
			sampleR += kick;

			// 2. Crisp backbeat snare/clap on beats 2 and 4 (odd beatIdx)
			if ( ( beatIdx & 1 ) === 1 ) {

				const snareBody = Math.sin( TWO_PI * 190 * tauBeat ) * Math.exp( - tauBeat / 0.045 ) * 0.22;
				const snareSnap = Math.exp( - tauBeat / 0.055 ) * 0.16;
				sampleL += snareBody + hp1L * snareSnap;
				sampleR += snareBody + hp1R * snareSnap;

			}

			// 3. Crisp 8th-note hi-hats with groove accents
			const hatAccent = ( eighthIdx & 1 ) === 0 ? 0.05 : 0.09;
			const hatEnv = Math.exp( - tauEighth / 0.018 );
			sampleL += hp2L * hatEnv * hatAccent;
			sampleR += hp2R * hatEnv * hatAccent;

			// 4. Warm major-7th electric-piano / marimba stereo plucks
			const pluckFreq = arpNotesExplainer[ ( eighthIdx + chordOffset ) % arpNotesExplainer.length ] * detuneRatio;
			const pluckEnv = ( 1 - Math.exp( - tauEighth / 0.0015 ) ) * Math.exp( - tauEighth / 0.11 );
			const pluckSig = (
				Math.sin( TWO_PI * pluckFreq * tauEighth )
				+ 0.28 * Math.sin( TWO_PI * pluckFreq * 2 * tauEighth )
				+ 0.10 * Math.sin( TWO_PI * pluckFreq * 3 * tauEighth )
			) * pluckEnv * 0.13;
			const pan = 0.5 + 0.28 * Math.sin( eighthIdx * 1.1 );
			sampleL += pluckSig * ( 1 - pan );
			sampleR += pluckSig * pan;

			// 5. Light warm chord bed
			const chord = explainerChords[ ( barIdx + chordOffset ) % explainerChords.length ];
			const sidechain = 0.35 + 0.65 * ( 1 - Math.exp( - tauBeat / 0.1 ) );
			let padL = 0;
			let padR = 0;

			for ( let n = 0; n < chord.length; n ++ ) {

				const f = chord[ n ] * detuneRatio;
				padL += Math.sin( TWO_PI * f * 0.9985 * t );
				padR += Math.sin( TWO_PI * f * 1.0015 * t );

			}

			sampleL += padL * 0.03 * sidechain;
			sampleR += padR * 0.03 * sidechain;

		} else {

			// AMBIENT_PAD: Lush breathing stereo chord pad + gentle downbeat sub-pulse + shimmer
			const chord = ambientChords[ ( barIdx + chordOffset ) % ambientChords.length ];
			const breathL = 0.72 + 0.28 * Math.sin( TWO_PI * 0.25 * t );
			const breathR = 0.72 + 0.28 * Math.sin( TWO_PI * 0.25 * t + 0.65 );
			const padFadeIn = 1 - Math.exp( - t / 0.18 );

			let padL = 0;
			let padR = 0;

			for ( let n = 0; n < chord.length; n ++ ) {

				const f = chord[ n ] * detuneRatio;
				const spread = 0.0032 * ( n + 1 );
				padL += Math.sin( TWO_PI * f * ( 1 - spread ) * t ) + 0.18 * Math.sin( TWO_PI * f * 2 * ( 1 - spread ) * t );
				padR += Math.sin( TWO_PI * f * ( 1 + spread ) * t ) + 0.18 * Math.sin( TWO_PI * f * 2 * ( 1 + spread ) * t );

			}

			// Soft warm sub-pulse on each bar downbeat
			const subPulseEnv = ( 1 - Math.exp( - tauBar / 0.04 ) ) * Math.exp( - tauBar / 0.65 );
			const subPulse = Math.sin( TWO_PI * 65.41 * t ) * subPulseEnv * 0.28;

			// Gentle upper harmonic shimmer
			const shimmerFreq = chord[ chord.length - 1 ] * 2 * detuneRatio;
			const shimmerEnv = 0.5 + 0.5 * Math.sin( TWO_PI * 0.5 * t + 1.2 );
			const shimmerL = Math.sin( TWO_PI * shimmerFreq * 0.999 * t ) * shimmerEnv * 0.045;
			const shimmerR = Math.sin( TWO_PI * shimmerFreq * 1.001 * t ) * shimmerEnv * 0.045;

			sampleL = ( padL * 0.11 * breathL + shimmerL + subPulse ) * padFadeIn;
			sampleR = ( padR * 0.11 * breathR + shimmerR + subPulse ) * padFadeIn;

		}

		// Gentle studio soft-saturation to guarantee clean warmth with zero harsh digital clipping
		sampleL = Math.tanh( sampleL * 1.15 ) / Math.tanh( 1.15 );
		sampleR = Math.tanh( sampleR * 1.15 ) / Math.tanh( 1.15 );

		// Micro tail fade-out to avoid click at exact buffer boundary
		if ( i >= fadeOutStart && fadeOutSamples > 0 ) {

			const fade = ( numSamples - 1 - i ) / fadeOutSamples;
			sampleL *= fade;
			sampleR *= fade;

		}

		left[ i ] = sampleL;
		right[ i ] = sampleR;

		const absL = sampleL < 0 ? - sampleL : sampleL;
		const absR = sampleR < 0 ? - sampleR : sampleR;
		if ( absL > peakAbs ) peakAbs = absL;
		if ( absR > peakAbs ) peakAbs = absR;

	}

	// Normalize safely to 0.95 headroom if peak exceeds 0.95
	const normScale = peakAbs > 0.95 ? 0.95 / peakAbs : 1.0;

	for ( let i = 0; i < numSamples; i ++ ) {

		const l = _clamp( left[ i ] * normScale, - 1, 1 );
		const r = _clamp( right[ i ] * normScale, - 1, 1 );
		left[ i ] = l;
		right[ i ] = r;
		mono[ i ] = 0.5 * ( l + r );

	}

	const wavBuffer = encodeWavBuffer( [ left, right ], sampleRate, bitDepth );

	return {
		left,
		right,
		mono,
		sampleRate,
		duration: numSamples / sampleRate,
		bpm,
		style,
		seed,
		wavBuffer
	};

}

/**
 * Builds deterministic FFmpeg CLI arguments for muxing a video file with 1 or N audio tracks
 * (e.g. voiceover, ducked looping background music, and timed SFX) via an exact `-filter_complex`
 * mixing graph (`volume`, `afade`, `adelay`, `amix`).
 *
 * @param {Object} options - Muxing options.
 * @param {string} options.videoPath - Path to input video file.
 * @param {Array<Object>} [options.audioTracks=[]] - Audio track descriptors `{ path, delaySeconds=0, gain=1.0, fadeIn=0, fadeOut=0, fadeOutStart?, duration?, loop=false }`.
 * @param {string} options.outputPath - Destination muxed output file path.
 * @param {string} [options.audioCodec='aac'] - FFmpeg audio codec name (e.g. `'aac'`, `'libopus'`, `'pcm_s16le'`).
 * @param {string} [options.audioBitrate='192k'] - Audio target bitrate (e.g. `'192k'`, `'320k'`).
 * @param {boolean} [options.videoCopy=true] - Copy video stream losslessly (`-c:v copy`) instead of re-encoding.
 * @param {string} [options.videoCodec='libx264'] - Video codec when `videoCopy` is `false`.
 * @param {boolean} [options.shortest=true] - Stop output when shortest stream finishes (`-shortest`).
 * @param {boolean} [options.faststart=true] - Enable MP4 web streaming atom (`-movflags +faststart`).
 * @param {string} [options.mixDuration='longest'] - `amix` duration policy (`'longest'`, `'shortest'`, `'first'`).
 * @param {boolean} [options.normalizeMix=false] - Whether `amix` normalizes inputs by dividing by track count.
 * @param {number} [options.duration] - Optional total timeline duration in seconds (used as fallback to place `fadeOut`).
 * @return {Array<string>} Exact deterministic FFmpeg CLI argument array.
 */
function buildMuxArgs( options ) {

	if ( ! options || typeof options !== 'object' ) {

		throw new Error( 'buildMuxArgs: Expected an options object.' );

	}

	const videoPath = options.videoPath;
	const outputPath = options.outputPath;

	if ( typeof videoPath !== 'string' || videoPath.length === 0 ) {

		throw new Error( 'buildMuxArgs: options.videoPath must be a non-empty string.' );

	}

	if ( typeof outputPath !== 'string' || outputPath.length === 0 ) {

		throw new Error( 'buildMuxArgs: options.outputPath must be a non-empty string.' );

	}

	const audioTracks = Array.isArray( options.audioTracks ) ? options.audioTracks : [];
	const audioCodec = options.audioCodec !== undefined ? options.audioCodec : 'aac';
	const audioBitrate = options.audioBitrate !== undefined ? options.audioBitrate : '192k';
	const videoCopy = options.videoCopy !== undefined ? Boolean( options.videoCopy ) : true;
	const videoCodec = options.videoCodec !== undefined ? options.videoCodec : 'libx264';
	const shortest = options.shortest !== undefined ? Boolean( options.shortest ) : true;
	const faststart = options.faststart !== undefined ? Boolean( options.faststart ) : true;
	const mixDuration = options.mixDuration !== undefined ? options.mixDuration : 'longest';
	const normalizeMix = options.normalizeMix !== undefined ? Boolean( options.normalizeMix ) : false;
	const totalDuration = options.duration;

	const args = [
		'-hide_banner',
		'-loglevel', 'error',
		'-y',
		'-i', videoPath
	];

	for ( let i = 0; i < audioTracks.length; i ++ ) {

		const track = audioTracks[ i ];

		if ( ! track || typeof track.path !== 'string' || track.path.length === 0 ) {

			throw new Error( `buildMuxArgs: audioTracks[${ i }].path must be a non-empty string.` );

		}

		if ( track.loop ) {

			args.push( '-stream_loop', '-1' );

		}

		args.push( '-i', track.path );

	}

	if ( audioTracks.length === 0 ) {

		args.push( '-map', '0:v:0' );
		args.push( '-c:v', videoCopy ? 'copy' : videoCodec );

	} else {

		const filterParts = [];
		const mixLabels = [];

		for ( let i = 0; i < audioTracks.length; i ++ ) {

			const track = audioTracks[ i ];
			const inputIdx = i + 1;
			const delaySeconds = Number.isFinite( track.delaySeconds ) && track.delaySeconds > 0 ? track.delaySeconds : 0;
			const gain = Number.isFinite( track.gain ) ? track.gain : 1.0;
			const fadeIn = Number.isFinite( track.fadeIn ) && track.fadeIn > 0 ? track.fadeIn : 0;
			const fadeOut = Number.isFinite( track.fadeOut ) && track.fadeOut > 0 ? track.fadeOut : 0;

			const chain = [];

			if ( Math.abs( gain - 1.0 ) > 1e-9 ) {

				chain.push( `volume=${ _formatFilterNumber( gain ) }` );

			}

			if ( fadeIn > 0 ) {

				chain.push( `afade=t=in:st=0:d=${ _formatFilterNumber( fadeIn ) }` );

			}

			if ( fadeOut > 0 ) {

				let fadeOutStart = 0;

				if ( Number.isFinite( track.fadeOutStart ) && track.fadeOutStart >= 0 ) {

					fadeOutStart = track.fadeOutStart;

				} else if ( Number.isFinite( track.duration ) && track.duration > 0 ) {

					fadeOutStart = Math.max( 0, track.duration - fadeOut );

				} else if ( Number.isFinite( totalDuration ) && totalDuration > 0 ) {

					fadeOutStart = Math.max( 0, totalDuration - delaySeconds - fadeOut );

				}

				chain.push( `afade=t=out:st=${ _formatFilterNumber( fadeOutStart ) }:d=${ _formatFilterNumber( fadeOut ) }` );

			}

			if ( delaySeconds > 0 ) {

				const delayMs = Math.round( delaySeconds * 1000 );
				chain.push( `adelay=${ delayMs }:all=1` );

			}

			if ( chain.length > 0 ) {

				const outLabel = audioTracks.length === 1 ? '[aout]' : `[a${ i }]`;
				filterParts.push( `[${ inputIdx }:a]${ chain.join( ',' ) }${ outLabel }` );
				mixLabels.push( outLabel );

			} else {

				mixLabels.push( `[${ inputIdx }:a]` );

			}

		}

		if ( audioTracks.length === 1 ) {

			if ( filterParts.length > 0 ) {

				args.push( '-filter_complex', filterParts.join( ';' ) );
				args.push( '-map', '0:v:0', '-map', '[aout]' );

			} else {

				args.push( '-map', '0:v:0', '-map', '1:a:0' );

			}

		} else {

			const amixExpr = `${ mixLabels.join( '' ) }amix=inputs=${ audioTracks.length }:duration=${ mixDuration }:dropout_transition=0:normalize=${ normalizeMix ? 1 : 0 }[aout]`;
			filterParts.push( amixExpr );
			args.push( '-filter_complex', filterParts.join( ';' ) );
			args.push( '-map', '0:v:0', '-map', '[aout]' );

		}

		args.push( '-c:v', videoCopy ? 'copy' : videoCodec );
		args.push( '-c:a', audioCodec );

		if ( audioBitrate ) {

			args.push( '-b:a', String( audioBitrate ) );

		}

		if ( shortest ) {

			args.push( '-shortest' );

		}

	}

	if ( faststart ) {

		args.push( '-movflags', '+faststart' );

	}

	args.push( outputPath );

	return args;

}

/**
 * Executes FFmpeg with arguments produced by {@link buildMuxArgs}, verifies exit code `0`,
 * and returns output metadata and elapsed wall-clock time.
 *
 * @param {Object} options - Muxing options forwarded to {@link buildMuxArgs}, plus optional `ffmpegPath`.
 * @param {string} [options.ffmpegPath] - Custom path to `ffmpeg` binary (defaults to `process.env.FFMPEG_PATH || 'ffmpeg'`).
 * @return {Object} Execution summary `{ outputPath, args, wallMs }`.
 */
function muxAudioVideo( options ) {

	const t0 = performance.now();
	const args = buildMuxArgs( options );
	const ffmpegPath = options.ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg';

	mkdirSync( path.dirname( path.resolve( options.outputPath ) ), { recursive: true } );

	const res = spawnSync( ffmpegPath, args, { encoding: 'utf8' } );

	if ( res.error ) {

		throw new Error( `Rusty3JS.AudioTrackMuxer: failed to spawn "${ ffmpegPath }": ${ res.error.message }` );

	}

	if ( res.status !== 0 ) {

		throw new Error( `Rusty3JS.AudioTrackMuxer: ffmpeg mux failed (exit ${ res.status }): ${ ( res.stderr || '' ).trim() }` );

	}

	return {
		outputPath: options.outputPath,
		args,
		wallMs: performance.now() - t0
	};

}

/**
 * Probes a media file using `ffprobe` and returns structured container and stream metadata.
 *
 * @param {string} mediaPath - Path to video or audio file to inspect.
 * @param {Object} [options={}] - Probe options.
 * @param {string} [options.ffprobePath] - Custom path to `ffprobe` binary (defaults to `process.env.FFPROBE_PATH || 'ffprobe'`).
 * @return {Object} Structured metadata `{ duration, width, height, fps, videoCodec, audioCodec, frameCount, raw }`.
 */
function probeMedia( mediaPath, options = {} ) {

	if ( typeof mediaPath !== 'string' || mediaPath.length === 0 ) {

		throw new Error( 'probeMedia: mediaPath must be a non-empty string.' );

	}

	const ffprobePath = options.ffprobePath || process.env.FFPROBE_PATH || 'ffprobe';
	const args = [
		'-v', 'error',
		'-print_format', 'json',
		'-show_format',
		'-show_streams',
		mediaPath
	];

	const res = spawnSync( ffprobePath, args, { encoding: 'utf8' } );

	if ( res.error ) {

		throw new Error( `Rusty3JS.AudioTrackMuxer: failed to spawn "${ ffprobePath }": ${ res.error.message }` );

	}

	if ( res.status !== 0 ) {

		throw new Error( `Rusty3JS.AudioTrackMuxer: ffprobe failed (exit ${ res.status }): ${ ( res.stderr || '' ).trim() }` );

	}

	let raw;

	try {

		raw = JSON.parse( res.stdout || '{}' );

	} catch ( err ) {

		throw new Error( `Rusty3JS.AudioTrackMuxer: failed to parse ffprobe JSON output: ${ err.message }` );

	}

	const streams = Array.isArray( raw.streams ) ? raw.streams : [];
	const format = raw.format && typeof raw.format === 'object' ? raw.format : {};
	const videoStream = streams.find( ( s ) => s && s.codec_type === 'video' ) || null;
	const audioStream = streams.find( ( s ) => s && s.codec_type === 'audio' ) || null;

	let duration = Number( format.duration );

	if ( ! Number.isFinite( duration ) || duration < 0 ) {

		duration = videoStream ? Number( videoStream.duration ) : NaN;

	}

	if ( ! Number.isFinite( duration ) || duration < 0 ) {

		duration = audioStream ? Number( audioStream.duration ) : 0;

	}

	if ( ! Number.isFinite( duration ) || duration < 0 ) {

		duration = 0;

	}

	const width = videoStream && Number.isFinite( Number( videoStream.width ) ) ? Number( videoStream.width ) : 0;
	const height = videoStream && Number.isFinite( Number( videoStream.height ) ) ? Number( videoStream.height ) : 0;

	let fps = 0;

	if ( videoStream ) {

		fps = _parseFrameRate( videoStream.avg_frame_rate ) || _parseFrameRate( videoStream.r_frame_rate );

	}

	const videoCodec = videoStream && typeof videoStream.codec_name === 'string' ? videoStream.codec_name : null;
	const audioCodec = audioStream && typeof audioStream.codec_name === 'string' ? audioStream.codec_name : null;

	let frameCount = 0;

	if ( videoStream ) {

		const parsedFrames = Number( videoStream.nb_frames );

		if ( Number.isFinite( parsedFrames ) && parsedFrames > 0 ) {

			frameCount = Math.round( parsedFrames );

		} else if ( duration > 0 && fps > 0 ) {

			frameCount = Math.round( duration * fps );

		}

	}

	return {
		duration,
		width,
		height,
		fps,
		videoCodec,
		audioCodec,
		frameCount,
		raw
	};

}

export {
	encodeWavBuffer,
	generateSynthTrack,
	buildMuxArgs,
	muxAudioVideo,
	probeMedia
};
