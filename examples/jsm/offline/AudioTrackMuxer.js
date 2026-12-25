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
import { wasmRenderNotes, wasmPcm16 } from '../wasm/RustyWasmCore.js';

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
		return _scramble( a );

	};

}

/**
 * The number that `_mulberry32()` makes of its state.
 *
 * @private
 * @param {number} a - A 32-bit integer.
 * @return {number} A value in `[0, 1)`.
 */
function _scramble( a ) {

	let t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
	t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
	return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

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

	if ( bitDepth === 16 ) {

		const out = new Int16Array( bytes.buffer, 44, numFrames * numChannels );
		const stereo = numChannels === 2 && channelList.every( ( samples ) => samples instanceof Float32Array );

		if ( ! ( stereo && wasmPcm16( channelList[ 0 ], channelList[ 1 ], out ) ) ) {

			for ( let ch = 0; ch < numChannels; ch ++ ) {

				const samples = channelList[ ch ];

				for ( let frame = 0, o = ch; frame < numFrames; frame ++, o += numChannels ) {

					const v = samples[ frame ];
					out[ o ] = v - v === 0 ? Math.floor( ( v < 0 ? Math.max( v, - 1 ) * 32768 : Math.min( v, 1 ) * 32767 ) + 0.5 ) : 0;

				}

			}

		}

	} else {

		const out = new Float32Array( bytes.buffer, 44, numFrames * numChannels );

		for ( let ch = 0; ch < numChannels; ch ++ ) {

			const samples = channelList[ ch ];

			for ( let frame = 0, o = ch; frame < numFrames; frame ++, o += numChannels ) {

				const v = samples[ frame ];
				out[ o ] = v - v === 0 ? _clamp( v, - 1, 1 ) : 0;

			}

		}

	}

	return bytes;

}

const NOTE_FIELDS = 20;

/**
 * Writes the notes of a soundtrack. Each has the 20 numbers that `render_notes()` in `rust/rusty3js-wasm/smp/sound.smp`
 * explains.
 *
 * @private
 * @param {string} style - One of `SYNTH_STYLES`.
 * @param {number} bpm - Beats per minute.
 * @param {number} sampleRate - Samples per second.
 * @param {number} count - The samples of the track.
 * @param {number} seed - The seed of the track.
 * @return {Float64Array} The numbers of all notes.
 */
function _composeTrack( style, bpm, sampleRate, count, seed ) {

	const rng = _mulberry32( seed ), list = [];
	const beat = 60 / bpm, eighth = beat / 2, bar = beat * 4, end = count / sampleRate;

	// Seed-driven subtle tonal & timbre variations while remaining 100% deterministic
	const detune = Math.pow( 2, ( rng() - 0.5 ) * 6 / 1200 );

	// Random starting chord offset from seed (keeps musical phrasing consistent across seeds)
	const chordOffset = Math.floor( rng() * 4 );

	/**
	 * Adds a note that starts at `from` and is over at `to`, in seconds. Its tone started at `since`, its attack at `attackSince`.
	 * `attack` and `glide` are an amount and the time in which most of it is over, `decay` is the time to a third. `sway` has
	 * an amount, a frequency and two angles. `noise` is 1 or 2, and `mono` puts the left noise on both sides.
	 */
	function note( from, to, { since = from, attackSince = from, hz = 0, hzRight = hz, glide = [ 0, 1 ], second = 0, third = 0, gain = 0, gainRight = gain, attack = [ 0, 1 ], decay = Infinity, sway = [ 0, 0, 0, 0 ], noise = 0, mono = false } ) {

		const first = Math.max( 0, Math.ceil( from * sampleRate - 1e-6 ) ), start = first / sampleRate;
		const last = Math.min( count, Math.ceil( to * sampleRate - 1e-6 ), first + Math.ceil( 18 * decay * sampleRate ) );
		if ( last <= first ) return;

		const left = ( time, tau ) => Math.exp( - Math.max( 0, time ) / tau );
		const each = ( tau ) => Math.exp( - 1 / ( tau * sampleRate ) );
		const loud = left( start - from, decay );

		list.push(
			first, last - first, noise,
			noise ? 0 : hz / sampleRate, noise ? ( mono ? 0 : 1 ) : hzRight / sampleRate,
			hz * ( start - since ) + glide[ 0 ], hzRight * ( start - since ) + glide[ 0 ],
			glide[ 0 ] * left( start - from, glide[ 1 ] ), each( glide[ 1 ] ),
			second, third, gain * loud, gainRight * loud,
			attack[ 0 ] * left( start - attackSince, attack[ 1 ] ), each( attack[ 1 ] ), each( decay ),
			sway[ 0 ], sway[ 1 ] / sampleRate, sway[ 1 ] * start + sway[ 2 ] / TWO_PI, sway[ 1 ] * start + sway[ 3 ] / TWO_PI
		);

	}

	if ( style === 'AMBIENT_PAD' ) {

		// Lush breathing stereo chord pad + gentle downbeat sub-pulse + shimmer, all fading in
		const chords = [
			[ 130.81, 196.0, 246.94, 293.66, 392.0 ], // Cmaj9
			[ 146.83, 220.0, 261.63, 329.63, 440.0 ] // Dm9
		];
		const fadeIn = { since: 0, attackSince: 0, attack: [ 1, 0.18 ] };

		for ( let b = 0; b * bar < end; b ++ ) {

			const from = b * bar, to = from + bar, chord = chords[ ( b + chordOffset ) % 2 ];

			chord.forEach( ( f, n ) => {

				const spread = 0.0032 * ( n + 1 );
				note( from, to, { ...fadeIn, hz: f * detune * ( 1 - spread ), hzRight: f * detune * ( 1 + spread ), second: 0.18, gain: 0.11 * 0.72, sway: [ 0.28 / 0.72, 0.25, 0, 0.65 ] } );

			} );

			const shimmer = chord[ 4 ] * 2 * detune;
			note( from, to, { ...fadeIn, hz: shimmer * 0.999, hzRight: shimmer * 1.001, gain: 0.5 * 0.045, sway: [ 1, 0.5, 1.2, 1.2 ] } );

			// The pulse without the fade, minus what the fade takes away
			const pulse = { since: 0, hz: 65.41, attack: [ 1, 0.04 ] };
			note( from, to, { ...pulse, gain: 0.28, decay: 0.65 } );
			note( from, to, { ...pulse, gain: - 0.28 * Math.exp( - from / 0.18 ), decay: 1 / ( 1 / 0.65 + 1 / 0.18 ) } );

		}

		return Float64Array.from( list );

	}

	const cinema = style === 'CINEMA_PULSE';
	const chords = cinema ? [
		[ 146.83, 220.0, 261.63, 329.63 ], // Dm9
		[ 116.54, 174.61, 220.0, 293.66 ], // Bbmaj7
		[ 130.81, 196.0, 246.94, 293.66 ], // Cmaj9
		[ 110.0, 164.81, 220.0, 261.63 ] // Am7
	] : [
		[ 261.63, 329.63, 392.0, 493.88 ], // Cmaj7
		[ 220.0, 261.63, 329.63, 392.0 ], // Am7
		[ 174.61, 220.0, 261.63, 329.63 ], // Fmaj7
		[ 196.0, 246.94, 293.66, 392.0 ] // G6
	];
	const arpeggio = cinema
		? [ 293.66, 349.23, 440.0, 523.25, 659.25, 523.25, 440.0, 349.23 ]
		: [ 523.25, 659.25, 783.99, 987.77, 783.99, 659.25, 587.33, 493.88 ];

	for ( let b = 0; b * beat < end; b ++ ) {

		const from = b * beat, to = from + beat;

		if ( cinema ) {

			// Punchy studio kick + sub-bass (fast 1.2ms attack, crisp pitch sweep 165Hz -> 54Hz)
			note( from, to, { hz: 54, glide: [ 111 * 0.026, 0.026 ], gain: 0.78, attack: [ 1, 0.0012 ], decay: 0.11 } );

			// Sharp beater click transient for strong spectral flux onset right on beat timestamps
			note( from, to, { hz: 1650, gain: 0.5 * 0.36, decay: 0.0045 } );
			note( from, to, { noise: 1, mono: true, gain: 0.35 * 0.36, decay: 0.0045 } );

		} else {

			// Tight punchy kick (60Hz fundamental, 175Hz sweep)
			note( from, to, { hz: 60, glide: [ 115 * 0.022, 0.022 ], gain: 0.72, attack: [ 1, 0.001 ], decay: 0.095 } );
			note( from, to, { hz: 1900, gain: 0.45 * 0.32, decay: 0.004 } );
			note( from, to, { noise: 1, mono: true, gain: 0.3 * 0.32, decay: 0.004 } );

			if ( b % 2 === 1 ) {

				// Crisp backbeat snare/clap on beats 2 and 4
				note( from, to, { hz: 190, gain: 0.22, decay: 0.045 } );
				note( from, to, { noise: 1, gain: 0.16, decay: 0.055 } );

			}

		}

		// Warm harmonic chord pad (ducks right on beat hit so onset contrast stays crisp)
		chords[ ( Math.floor( b / 4 ) + chordOffset ) % 4 ].forEach( ( f, n ) => {

			const spread = cinema ? 0.0022 * ( n + 1 ) : 0.0015;
			note( from, to, { since: 0, hz: f * detune * ( 1 - spread ), hzRight: f * detune * ( 1 + spread ), second: cinema ? 0.22 : 0, gain: cinema ? 0.042 : 0.03, attack: cinema ? [ 0.72, 0.12 ] : [ 0.65, 0.1 ] } );

		} );

	}

	for ( let e = 0; e * eighth < end; e ++ ) {

		const from = e * eighth, to = from + eighth, hz = arpeggio[ ( e + chordOffset ) % 8 ] * detune;

		if ( cinema ) {

			// Crisp off-beat hi-hat, and a stereo pluck (subtle mid-high sparkle)
			const pan = e % 2 === 0 ? 0.32 : 0.68;
			if ( e % 2 === 1 ) note( from, to, { noise: 2, gain: 0.075, decay: 0.022 } );
			note( from, to, { hz, second: 0.35, gain: 0.1 * ( 1 - pan ), gainRight: 0.1 * pan, attack: [ 1, 0.002 ], decay: 0.085 } );

		} else {

			// Crisp hi-hats with groove accents, and warm electric-piano / marimba stereo plucks
			const pan = 0.5 + 0.28 * Math.sin( e * 1.1 );
			note( from, to, { noise: 2, gain: e % 2 === 0 ? 0.05 : 0.09, decay: 0.018 } );
			note( from, to, { hz, second: 0.28, third: 0.1, gain: 0.13 * ( 1 - pan ), gainRight: 0.13 * pan, attack: [ 1, 0.0015 ], decay: 0.11 } );

		}

	}

	return Float64Array.from( list );

}

/**
 * The same as `render_notes()` in `rust/rusty3js-wasm/smp/sound.smp`.
 *
 * @private
 * @param {Float64Array} notes - The notes from `_composeTrack()`.
 * @param {number} count - How many samples to make.
 * @param {number} seed - The seed of the noise.
 * @param {number} fade - The samples of the fade at the end.
 * @return {{ left: Float32Array, right: Float32Array, mono: Float32Array }} The sound.
 */
function _jsRenderNotes( notes, count, seed, fade ) {

	const sides = [ new Float32Array( count ), new Float32Array( count ) ];

	// Noise at a sample: two random numbers were used before the first one, and there are two for each sample
	const noise = ( i, side ) => i < 0 ? 0 : _scramble( seed + Math.imul( 2 * i + side + 3, 0x6D2B79F5 ) | 0 ) * 2 - 1;

	for ( let o = 0; o < notes.length; o += NOTE_FIELDS ) {

		const [ first, length, kind ] = notes.subarray( o, o + 3 );
		const [ glide, lagKeep, second, third ] = notes.subarray( o + 7, o + 11 );
		const [ missing, missingKeep, keep, sway, swayTurns ] = notes.subarray( o + 13, o + 18 );

		for ( let side = 0; side < 2; side ++ ) {

			const out = sides[ side ], turns = notes[ o + 3 + side ], angle = TWO_PI * turns;
			const turnCos = Math.cos( angle ), turnSin = Math.sin( angle );
			let sin = Math.sin( TWO_PI * notes[ o + 5 + side ] ), cos = Math.cos( TWO_PI * notes[ o + 5 + side ] );
			let loud = notes[ o + 11 + side ], dip = missing, lag = glide;
			let one = kind ? noise( first - 1, turns ) : 0, two = kind ? noise( first - 2, turns ) : 0;

			for ( let i = 0; i < length; i ++ ) {

				let v;

				if ( kind === 0 ) {

					if ( glide !== 0 ) {

						v = Math.sin( TWO_PI * ( notes[ o + 5 + side ] + turns * i - lag ) );
						lag *= lagKeep;

					} else {

						v = sin * ( 1 + 2 * second * cos + third * ( 3 - 4 * sin * sin ) );
						const next = sin * turnCos + cos * turnSin;
						cos = cos * turnCos - sin * turnSin;
						sin = next;

					}

				} else {

					const now = noise( first + i, turns );
					v = kind === 1 ? now - one : now - 2 * one + two;
					two = one;
					one = now;

				}

				if ( sway !== 0 ) v *= 1 + sway * Math.sin( TWO_PI * ( notes[ o + 18 + side ] + swayTurns * i ) );
				out[ first + i ] += v * loud * ( 1 - dip );
				loud *= keep;
				dip *= missingKeep;

			}

		}

	}

	// Gentle studio soft-saturation to guarantee clean warmth with zero harsh digital clipping, and a micro tail fade-out to
	// avoid a click at the exact buffer boundary
	const [ left, right ] = sides, mono = new Float32Array( count );
	const scale = 1 / Math.tanh( 1.15 );
	let peak = 0;

	for ( const out of sides ) {

		for ( let i = 0; i < count; i ++ ) {

			const v = Math.tanh( out[ i ] * 1.15 ) * scale * ( i >= count - fade ? ( count - 1 - i ) / fade : 1 );
			out[ i ] = v;
			peak = Math.max( peak, Math.abs( v ) );

		}

	}

	// Normalize safely to 0.95 headroom if peak exceeds 0.95
	const level = peak > 0.95 ? 0.95 / peak : 1;

	for ( let i = 0; i < count; i ++ ) {

		left[ i ] *= level;
		right[ i ] *= level;
		mono[ i ] = 0.5 * ( left[ i ] + right[ i ] );

	}

	return { left, right, mono };

}

/**
 * Generates a deterministic, zero-asset stereo studio soundtrack synthesized from notes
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

	const notes = _composeTrack( style, bpm, sampleRate, numSamples, seed );
	const fade = Math.min( Math.round( sampleRate * 0.008 ), Math.floor( numSamples * 0.1 ) );
	const { left, right, mono } = wasmRenderNotes( notes, numSamples, seed >>> 0, fade ) ?? _jsRenderNotes( notes, numSamples, seed, fade );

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
