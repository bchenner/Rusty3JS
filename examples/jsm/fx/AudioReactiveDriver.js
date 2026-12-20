/**
 * Pure zero-dependency deterministic offline WAV decoder, FFT multi-band analyzer,
 * and random-access audio-reactive property driver for Node and browser rendering.
 *
 * Designed for frame-exact offline cinema animation pipelines:
 * - Decodes 8-bit unsigned, 16-bit signed, 24-bit signed, 32-bit signed PCM, and
 *   32-bit IEEE float WAV files (mono or multi-channel downmixed to mono `Float32Array`).
 * - Computes exact Hann-windowed radix-2 FFT multi-band spectral envelopes (`rms`, `peak`,
 *   `bass`, `mid`, `treble`, `onset`, `speechGate`) with zero timing lag.
 * - Supports bit-for-bit deterministic random seeks, smooth sub-frame linear interpolation,
 *   and compact JSON pre-baking for headless browser rendering.
 *
 * @module AudioReactiveDriver
 */

import { wasmAnalyzePCMEnvelope } from '../wasm/RustyWasmCore.js';

const BAND_NAMES = Object.freeze( [
	'rms',
	'peak',
	'bass',
	'mid',
	'treble',
	'onset',
	'speechGate'
] );

const WAV_FORMAT_PCM = 1;
const WAV_FORMAT_IEEE_FLOAT = 3;
const WAV_FORMAT_EXTENSIBLE = 0xFFFE;

/**
 * Clamps a numeric value to `[min, max]`.
 *
 * @private
 * @param {number} value - Input value.
 * @param {number} min - Minimum bound.
 * @param {number} max - Maximum bound.
 * @return {number} Clamped value.
 */
function _clamp( value, min, max ) {

	return value < min ? min : ( value > max ? max : value );

}

/**
 * Hermite smoothstep interpolation in `[0, 1]`.
 *
 * @private
 * @param {number} edge0 - Lower threshold.
 * @param {number} edge1 - Upper threshold.
 * @param {number} x - Input value.
 * @return {number} Smoothly interpolated value in `[0, 1]`.
 */
function _smoothstep( edge0, edge1, x ) {

	if ( edge1 <= edge0 ) return x >= edge1 ? 1 : 0;
	const t = _clamp( ( x - edge0 ) / ( edge1 - edge0 ), 0, 1 );
	return t * t * ( 3 - 2 * t );

}

/**
 * Reads an ASCII string of length `len` from a `DataView`.
 *
 * @private
 * @param {DataView} view - Source view.
 * @param {number} offset - Starting byte offset.
 * @param {number} len - Number of ASCII bytes.
 * @return {string} Decoded ASCII string.
 */
function _readAscii( view, offset, len ) {

	let out = '';

	for ( let i = 0; i < len; i ++ ) {

		out += String.fromCharCode( view.getUint8( offset + i ) );

	}

	return out;

}

/**
 * In-place iterative Cooley-Tukey radix-2 complex FFT.
 * `re.length` and `im.length` must be equal and a power of 2.
 *
 * @private
 * @param {Float64Array} re - Real components (modified in-place).
 * @param {Float64Array} im - Imaginary components (modified in-place).
 */
function _fftRadix2( re, im ) {

	const n = re.length;

	// Bit-reversal permutation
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

	// Butterfly stages
	for ( let len = 2; len <= n; len <<= 1 ) {

		const halfLen = len >> 1;
		const ang = - 2 * Math.PI / len;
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
 * Checks whether a positive integer is a power of 2.
 *
 * @private
 * @param {number} n - Integer to test.
 * @return {boolean} `true` if `n` is a power of 2.
 */
function _isPowerOfTwo( n ) {

	return Number.isInteger( n ) && n > 0 && ( n & ( n - 1 ) ) === 0;

}

/**
 * Parses an uncompressed RIFF/WAVE audio buffer into a normalized mono `Float32Array` in `[-1, 1]`.
 *
 * Supports 8-bit unsigned PCM, 16-bit signed PCM, 24-bit signed PCM, 32-bit signed PCM,
 * and 32-bit/64-bit IEEE float (including `WAVE_FORMAT_EXTENSIBLE`), mono or multi-channel.
 *
 * @param {ArrayBuffer|ArrayBufferView} arrayBufferOrUint8Array - Raw WAV file bytes.
 * @return {Object} Decoded PCM object `{ sampleRate, numChannels, bitsPerSample, duration, samples }`.
 */
function parseWavBuffer( arrayBufferOrUint8Array ) {

	let view;

	if ( arrayBufferOrUint8Array instanceof ArrayBuffer ) {

		view = new DataView( arrayBufferOrUint8Array );

	} else if ( ArrayBuffer.isView( arrayBufferOrUint8Array ) ) {

		view = new DataView(
			arrayBufferOrUint8Array.buffer,
			arrayBufferOrUint8Array.byteOffset,
			arrayBufferOrUint8Array.byteLength
		);

	} else {

		throw new Error( 'parseWavBuffer: Expected an ArrayBuffer or TypedArray/Uint8Array.' );

	}

	const byteLength = view.byteLength;

	if ( byteLength < 12 ) {

		throw new Error( `parseWavBuffer: Buffer too small (${ byteLength } bytes) to be a valid RIFF/WAVE header.` );

	}

	const riffTag = _readAscii( view, 0, 4 );
	const waveTag = _readAscii( view, 8, 4 );

	if ( riffTag !== 'RIFF' || waveTag !== 'WAVE' ) {

		throw new Error( `parseWavBuffer: Invalid WAV header ("${ riffTag }" / "${ waveTag }"); expected "RIFF" and "WAVE".` );

	}

	let foundFmt = false;
	let foundData = false;
	let audioFormat = 0;
	let numChannels = 0;
	let sampleRate = 0;
	let bitsPerSample = 0;
	let dataOffset = 0;
	let dataSize = 0;

	let offset = 12;

	while ( offset + 8 <= byteLength ) {

		const chunkId = _readAscii( view, offset, 4 );
		const chunkSize = view.getUint32( offset + 4, true );
		const chunkDataStart = offset + 8;

		if ( chunkId === 'fmt ' ) {

			if ( chunkSize < 16 || chunkDataStart + 16 > byteLength ) {

				throw new Error( 'parseWavBuffer: Corrupted or truncated "fmt " chunk.' );

			}

			audioFormat = view.getUint16( chunkDataStart, true );
			numChannels = view.getUint16( chunkDataStart + 2, true );
			sampleRate = view.getUint32( chunkDataStart + 4, true );
			bitsPerSample = view.getUint16( chunkDataStart + 14, true );

			if ( audioFormat === WAV_FORMAT_EXTENSIBLE && chunkSize >= 40 && chunkDataStart + 26 <= byteLength ) {

				// SubFormat GUID starts at offset 24 inside fmt payload; first 2 bytes hold actual format tag
				audioFormat = view.getUint16( chunkDataStart + 24, true );

			}

			foundFmt = true;

		} else if ( chunkId === 'data' ) {

			dataOffset = chunkDataStart;
			dataSize = Math.min( chunkSize, Math.max( 0, byteLength - chunkDataStart ) );
			foundData = true;

		}

		// RIFF chunks are padded to even byte boundaries
		const step = 8 + chunkSize + ( chunkSize & 1 );
		if ( step <= 0 ) break;
		offset += step;

	}

	if ( ! foundFmt ) {

		throw new Error( 'parseWavBuffer: Missing required "fmt " chunk.' );

	}

	if ( ! foundData ) {

		throw new Error( 'parseWavBuffer: Missing required "data" chunk.' );

	}

	if ( numChannels < 1 ) {

		throw new Error( `parseWavBuffer: Invalid channel count (${ numChannels }).` );

	}

	if ( sampleRate <= 0 ) {

		throw new Error( `parseWavBuffer: Invalid sample rate (${ sampleRate }).` );

	}

	const isPCM = audioFormat === WAV_FORMAT_PCM;
	const isFloat = audioFormat === WAV_FORMAT_IEEE_FLOAT;

	if ( ! isPCM && ! isFloat ) {

		throw new Error( `parseWavBuffer: Unsupported WAV format code ${ audioFormat }; only uncompressed PCM (1) and IEEE float (3) are supported.` );

	}

	if ( isPCM && bitsPerSample !== 8 && bitsPerSample !== 16 && bitsPerSample !== 24 && bitsPerSample !== 32 ) {

		throw new Error( `parseWavBuffer: Unsupported PCM bit depth (${ bitsPerSample }); expected 8, 16, 24, or 32.` );

	}

	if ( isFloat && bitsPerSample !== 32 && bitsPerSample !== 64 ) {

		throw new Error( `parseWavBuffer: Unsupported IEEE float bit depth (${ bitsPerSample }); expected 32 or 64.` );

	}

	const bytesPerSample = bitsPerSample >> 3;
	const frameStride = bytesPerSample * numChannels;
	const numFrames = frameStride > 0 ? Math.floor( dataSize / frameStride ) : 0;
	const samples = new Float32Array( numFrames );
	const invChannels = 1 / numChannels;

	let cursor = dataOffset;

	for ( let frame = 0; frame < numFrames; frame ++ ) {

		let sum = 0;

		for ( let ch = 0; ch < numChannels; ch ++ ) {

			let value = 0;

			if ( isPCM ) {

				if ( bitsPerSample === 8 ) {

					value = ( view.getUint8( cursor ) - 128 ) / 128;

				} else if ( bitsPerSample === 16 ) {

					value = view.getInt16( cursor, true ) / 32768;

				} else if ( bitsPerSample === 24 ) {

					let raw = view.getUint8( cursor )
						| ( view.getUint8( cursor + 1 ) << 8 )
						| ( view.getUint8( cursor + 2 ) << 16 );
					if ( raw & 0x800000 ) raw |= ~ 0xffffff;
					value = raw / 8388608;

				} else if ( bitsPerSample === 32 ) {

					value = view.getInt32( cursor, true ) / 2147483648;

				}

			} else if ( bitsPerSample === 32 ) {

				value = view.getFloat32( cursor, true );

			} else {

				value = view.getFloat64( cursor, true );

			}

			sum += Number.isFinite( value ) ? value : 0;
			cursor += bytesPerSample;

		}

		samples[ frame ] = _clamp( sum * invChannels, - 1, 1 );

	}

	return {
		sampleRate,
		numChannels,
		bitsPerSample,
		duration: numFrames / sampleRate,
		samples
	};

}

/**
 * Analyzes mono PCM samples into a deterministic frame-indexed multi-band audio envelope.
 *
 * Uses a centered Hann-windowed radix-2 FFT to extract Parseval-calibrated `bass` (20-250 Hz),
 * `mid` (250-2000 Hz), and `treble` (2000-8000 Hz) band energies alongside `rms`, `peak`,
 * positive spectral flux `onset`, and smooth `speechGate`.
 *
 * @param {Float32Array|Array<number>} samples - Normalized mono PCM samples in `[-1, 1]`.
 * @param {number} sampleRate - Audio sample rate in Hz (e.g. `44100` or `48000`).
 * @param {Object} [options={}] - Analysis configuration.
 * @param {number} [options.hopFps=60] - Envelope sampling rate in frames per second.
 * @param {number} [options.fftSize=1024] - Power-of-two FFT window size (e.g. `512`, `1024`, `2048`).
 * @param {Array<number>} [options.bassRange=[20, 250]] - Bass frequency range in Hz.
 * @param {Array<number>} [options.midRange=[250, 2000]] - Mid frequency range in Hz.
 * @param {Array<number>} [options.trebleRange=[2000, 8000]] - Treble frequency range in Hz.
 * @param {number} [options.speechThreshold=0.08] - RMS threshold for `speechGate` activity detection.
 * @param {boolean} [options.normalize=true] - Normalize spectral bands jointly by global band peak into `[0, 1]`.
 * @return {Object} Multi-band envelope `{ fps, duration, frameCount, frames: { rms, peak, bass, mid, treble, onset, speechGate } }`.
 */
function analyzePCMToEnvelope( samples, sampleRate, options = {} ) {

	if ( ! samples || typeof samples.length !== 'number' ) {

		throw new Error( 'analyzePCMToEnvelope: Expected a Float32Array or array of PCM samples.' );

	}

	if ( ! Number.isFinite( sampleRate ) || sampleRate <= 0 ) {

		throw new Error( `analyzePCMToEnvelope: Invalid sampleRate (${ sampleRate }); expected a positive finite number.` );

	}

	const hopFps = options.hopFps !== undefined ? options.hopFps : 60;

	if ( ! Number.isFinite( hopFps ) || hopFps <= 0 ) {

		throw new Error( `analyzePCMToEnvelope: Invalid hopFps (${ hopFps }); expected a positive finite number.` );

	}

	const fftSize = options.fftSize !== undefined ? options.fftSize : 1024;

	if ( ! _isPowerOfTwo( fftSize ) || fftSize < 64 ) {

		throw new Error( `analyzePCMToEnvelope: fftSize (${ fftSize }) must be a power of 2 >= 64.` );

	}

	const bassRange = options.bassRange || [ 20, 250 ];
	const midRange = options.midRange || [ 250, 2000 ];
	const trebleRange = options.trebleRange || [ 2000, 8000 ];
	const speechThreshold = options.speechThreshold !== undefined ? Math.max( 1e-4, options.speechThreshold ) : 0.08;
	const normalize = options.normalize !== undefined ? Boolean( options.normalize ) : true;

	const numSamples = samples.length;
	const duration = numSamples / sampleRate;

	if ( numSamples === 0 ) {

		return {
			fps: hopFps,
			duration: 0,
			frameCount: 0,
			frames: {
				rms: new Float32Array( 0 ),
				peak: new Float32Array( 0 ),
				bass: new Float32Array( 0 ),
				mid: new Float32Array( 0 ),
				treble: new Float32Array( 0 ),
				onset: new Float32Array( 0 ),
				speechGate: new Float32Array( 0 )
			}
		};

	}

	const frameCount = Math.max( 1, Math.ceil( duration * hopFps ) + 1 );

	const wasmEnv = wasmAnalyzePCMEnvelope( samples, sampleRate, {
		hopFps,
		fftSize,
		bassRange,
		midRange,
		trebleRange,
		speechThreshold,
		normalize,
		frameCount
	} );

	if ( wasmEnv !== null ) {

		return {
			fps: hopFps,
			duration,
			frameCount,
			frames: wasmEnv
		};

	}

	const rmsArr = new Float32Array( frameCount );
	const peakArr = new Float32Array( frameCount );
	const bassArr = new Float32Array( frameCount );
	const midArr = new Float32Array( frameCount );
	const trebleArr = new Float32Array( frameCount );
	const onsetArr = new Float32Array( frameCount );
	const speechGateArr = new Float32Array( frameCount );

	// Precompute periodic Hann window and its Parseval power norm
	const hann = new Float64Array( fftSize );
	let windowPower = 0;

	for ( let n = 0; n < fftSize; n ++ ) {

		const w = 0.5 * ( 1 - Math.cos( ( 2 * Math.PI * n ) / fftSize ) );
		hann[ n ] = w;
		windowPower += w * w;

	}

	const halfN = fftSize >> 1;
	const binHz = sampleRate / fftSize;

	// Disjoint one-sided frequency bin ranges
	const bassMinBin = Math.max( 1, Math.ceil( bassRange[ 0 ] / binHz ) );
	const bassMaxBin = Math.min( halfN, Math.floor( bassRange[ 1 ] / binHz ) );
	const midMinBin = Math.max( bassMaxBin + 1, Math.ceil( midRange[ 0 ] / binHz ) );
	const midMaxBin = Math.min( halfN, Math.floor( midRange[ 1 ] / binHz ) );
	const trebleMinBin = Math.max( midMaxBin + 1, Math.ceil( trebleRange[ 0 ] / binHz ) );
	const trebleMaxBin = Math.min( halfN, Math.floor( trebleRange[ 1 ] / binHz ) );

	// Parseval scale converting one-sided squared DFT magnitude sum to equivalent sine peak amplitude
	const parsevalScale = 2 / ( fftSize * windowPower );
	const invN = 1 / fftSize;

	// Reusable scratch buffers
	const re = new Float64Array( fftSize );
	const im = new Float64Array( fftSize );
	const prevMag = new Float64Array( halfN + 1 );
	const rawFlux = new Float64Array( frameCount );

	let maxBass = 0;
	let maxMid = 0;
	let maxTreble = 0;
	let maxFlux = 0;

	for ( let f = 0; f < frameCount; f ++ ) {

		const timeSec = f / hopFps;
		const center = Math.round( timeSec * sampleRate );
		const start = center - halfN;

		let sumSq = 0;
		let validCount = 0;
		let peak = 0;

		for ( let n = 0; n < fftSize; n ++ ) {

			const idx = start + n;

			if ( idx >= 0 && idx < numSamples ) {

				const s = samples[ idx ];
				const absS = s < 0 ? - s : s;
				if ( absS > peak ) peak = absS;
				sumSq += s * s;
				validCount ++;
				re[ n ] = s * hann[ n ];

			} else {

				re[ n ] = 0;

			}

			im[ n ] = 0;

		}

		const rms = validCount > 0 ? Math.sqrt( sumSq / validCount ) : 0;
		rmsArr[ f ] = _clamp( rms, 0, 1 );
		peakArr[ f ] = _clamp( peak, 0, 1 );
		speechGateArr[ f ] = _smoothstep( speechThreshold * 0.5, speechThreshold * 1.5, rms );

		// Radix-2 FFT
		_fftRadix2( re, im );

		let bassPow = 0;
		let midPow = 0;
		let treblePow = 0;
		let flux = 0;

		for ( let k = 1; k <= halfN; k ++ ) {

			const rk = re[ k ];
			const ik = im[ k ];
			const magSq = rk * rk + ik * ik;
			const mag = Math.sqrt( magSq ) * invN;

			if ( f > 0 ) {

				const diff = mag - prevMag[ k ];
				if ( diff > 0 ) flux += diff;

			}

			prevMag[ k ] = mag;

			const weight = k === halfN ? 0.5 : 1.0;

			if ( k >= bassMinBin && k <= bassMaxBin ) {

				bassPow += magSq * weight;

			} else if ( k >= midMinBin && k <= midMaxBin ) {

				midPow += magSq * weight;

			} else if ( k >= trebleMinBin && k <= trebleMaxBin ) {

				treblePow += magSq * weight;

			}

		}

		// Convert band Parseval RMS to peak-equivalent amplitude
		const bassVal = Math.sqrt( bassPow * parsevalScale ) * Math.SQRT2;
		const midVal = Math.sqrt( midPow * parsevalScale ) * Math.SQRT2;
		const trebleVal = Math.sqrt( treblePow * parsevalScale ) * Math.SQRT2;

		bassArr[ f ] = bassVal;
		midArr[ f ] = midVal;
		trebleArr[ f ] = trebleVal;
		rawFlux[ f ] = flux;

		if ( bassVal > maxBass ) maxBass = bassVal;
		if ( midVal > maxMid ) maxMid = midVal;
		if ( trebleVal > maxTreble ) maxTreble = trebleVal;
		if ( flux > maxFlux ) maxFlux = flux;

	}

	// Normalize spectral bands jointly so relative frequency balance is preserved accurately
	if ( normalize ) {

		const globalBandMax = Math.max( maxBass, maxMid, maxTreble );
		const invBandMax = globalBandMax > 1e-4 ? 1 / globalBandMax : 0;

		for ( let f = 0; f < frameCount; f ++ ) {

			bassArr[ f ] = _clamp( bassArr[ f ] * invBandMax, 0, 1 );
			midArr[ f ] = _clamp( midArr[ f ] * invBandMax, 0, 1 );
			trebleArr[ f ] = _clamp( trebleArr[ f ] * invBandMax, 0, 1 );

		}

	} else {

		for ( let f = 0; f < frameCount; f ++ ) {

			bassArr[ f ] = _clamp( bassArr[ f ], 0, 1 );
			midArr[ f ] = _clamp( midArr[ f ], 0, 1 );
			trebleArr[ f ] = _clamp( trebleArr[ f ], 0, 1 );

		}

	}

	// Normalize positive spectral flux with a gentle floor so steady sine scalloping does not trigger false beats
	if ( maxFlux > 1e-6 ) {

		const fluxDenom = Math.max( maxFlux, 0.05 );
		const invFlux = 1 / fluxDenom;

		for ( let f = 0; f < frameCount; f ++ ) {

			onsetArr[ f ] = _clamp( rawFlux[ f ] * invFlux, 0, 1 );

		}

	}

	return {
		fps: hopFps,
		duration,
		frameCount,
		frames: {
			rms: rmsArr,
			peak: peakArr,
			bass: bassArr,
			mid: midArr,
			treble: trebleArr,
			onset: onsetArr,
			speechGate: speechGateArr
		}
	};

}

/**
 * Normalizes a band array (Float32Array or plain Array) to a `Float32Array` of `frameCount` entries.
 *
 * @private
 * @param {Float32Array|Array<number>|undefined} source - Band array.
 * @param {number} frameCount - Expected frame count.
 * @return {Float32Array} Normalized typed array.
 */
function _toBandFloat32( source, frameCount ) {

	if ( source instanceof Float32Array && source.length === frameCount ) {

		return source;

	}

	const out = new Float32Array( frameCount );

	if ( source && typeof source.length === 'number' ) {

		const len = Math.min( frameCount, source.length );

		for ( let i = 0; i < len; i ++ ) {

			const v = source[ i ];
			out[ i ] = Number.isFinite( v ) ? v : 0;

		}

	}

	return out;

}

/**
 * Deterministic pure-time audio-reactive animation driver for offline renders.
 *
 * Evaluates pre-analyzed multi-band envelopes (`rms`, `peak`, `bass`, `mid`, `treble`,
 * `onset`, `speechGate`) via smooth clamped linear interpolation at any timestamp `timeSeconds`.
 */
class AudioReactiveDriver {

	/**
	 * Creates an `AudioReactiveDriver` from a pre-analyzed envelope or raw PCM options.
	 *
	 * @param {Object} envelopeOrOptions - Pre-analyzed envelope `{ fps, duration, frameCount, frames }` or raw PCM options `{ samples, sampleRate, ... }`.
	 */
	constructor( envelopeOrOptions ) {

		if ( ! envelopeOrOptions || typeof envelopeOrOptions !== 'object' ) {

			throw new Error( 'AudioReactiveDriver: Expected a pre-analyzed envelope object or { samples, sampleRate } options.' );

		}

		let envelope;

		if ( envelopeOrOptions.frames && typeof envelopeOrOptions.frames === 'object' ) {

			envelope = envelopeOrOptions;

		} else if ( envelopeOrOptions.samples && envelopeOrOptions.sampleRate !== undefined ) {

			envelope = analyzePCMToEnvelope(
				envelopeOrOptions.samples,
				envelopeOrOptions.sampleRate,
				envelopeOrOptions
			);

		} else {

			throw new Error( 'AudioReactiveDriver: Invalid constructor argument; supply either { fps, duration, frameCount, frames } or { samples, sampleRate }.' );

		}

		const fps = Number.isFinite( envelope.fps ) && envelope.fps > 0 ? envelope.fps : 60;
		const inferredCount = envelope.frames.rms ? envelope.frames.rms.length : 0;
		const frameCount = Number.isInteger( envelope.frameCount ) && envelope.frameCount >= 0
			? envelope.frameCount
			: inferredCount;
		const duration = Number.isFinite( envelope.duration ) && envelope.duration >= 0
			? envelope.duration
			: ( frameCount > 1 ? ( frameCount - 1 ) / fps : 0 );

		this.isAudioReactiveDriver = true;
		this.fps = fps;
		this.duration = duration;
		this.frameCount = frameCount;
		this.frames = {
			rms: _toBandFloat32( envelope.frames.rms, frameCount ),
			peak: _toBandFloat32( envelope.frames.peak, frameCount ),
			bass: _toBandFloat32( envelope.frames.bass, frameCount ),
			mid: _toBandFloat32( envelope.frames.mid, frameCount ),
			treble: _toBandFloat32( envelope.frames.treble, frameCount ),
			onset: _toBandFloat32( envelope.frames.onset, frameCount ),
			speechGate: _toBandFloat32( envelope.frames.speechGate, frameCount )
		};

	}

	/**
	 * Decodes a WAV buffer and analyzes it into a ready-to-use `AudioReactiveDriver`.
	 *
	 * @param {ArrayBuffer|ArrayBufferView} buffer - Raw WAV file buffer.
	 * @param {Object} [options={}] - Optional analysis parameters forwarded to {@link analyzePCMToEnvelope}.
	 * @return {AudioReactiveDriver} Configured audio-reactive driver.
	 */
	static fromWavBuffer( buffer, options = {} ) {

		const wav = parseWavBuffer( buffer );
		const envelope = analyzePCMToEnvelope( wav.samples, wav.sampleRate, options );
		return new AudioReactiveDriver( envelope );

	}

	/**
	 * Deserializes a pre-baked JSON object or JSON string created by {@link AudioReactiveDriver#toJSON}.
	 *
	 * @param {string|Object} json - Serialized JSON string or plain object.
	 * @return {AudioReactiveDriver} Restored audio-reactive driver.
	 */
	static fromJSON( json ) {

		let parsed = json;

		if ( typeof json === 'string' ) {

			parsed = JSON.parse( json );

		}

		if ( ! parsed || typeof parsed !== 'object' || ! parsed.frames ) {

			throw new Error( 'AudioReactiveDriver.fromJSON: Invalid serialized audio envelope JSON.' );

		}

		return new AudioReactiveDriver( parsed );

	}

	/**
	 * Samples a single envelope band with clamped linear interpolation at `timeSeconds`.
	 *
	 * @private
	 * @param {Float32Array} arr - Band frame values.
	 * @param {number} clampedTime - Clamped timestamp in `[0, duration]`.
	 * @return {number} Linearly interpolated value.
	 */
	_sampleBand( arr, clampedTime ) {

		const count = this.frameCount;
		if ( count === 0 ) return 0;
		if ( count === 1 ) return arr[ 0 ];

		const pos = _clamp( clampedTime * this.fps, 0, count - 1 );
		const i0 = Math.floor( pos );
		const i1 = i0 + 1 < count ? i0 + 1 : i0;
		const alpha = pos - i0;

		return arr[ i0 ] + ( arr[ i1 ] - arr[ i0 ] ) * alpha;

	}

	/**
	 * Pure-time linearly interpolated lookup of all audio bands at `timeSeconds`.
	 * Clamps cleanly to `[0, duration]` and is 100% deterministic across arbitrary seeks.
	 *
	 * @param {number} timeSeconds - Timestamp in seconds.
	 * @param {Object|null} [target=null] - Optional reusable object to avoid heap allocation in hot loops.
	 * @return {Object} Interpolated band state `{ rms, peak, bass, mid, treble, onset, speechGate, timeSeconds }`.
	 */
	evaluate( timeSeconds, target = null ) {

		const rawTime = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const t = _clamp( rawTime, 0, this.duration );
		const out = target || {
			rms: 0,
			peak: 0,
			bass: 0,
			mid: 0,
			treble: 0,
			onset: 0,
			speechGate: 0,
			timeSeconds: 0
		};

		const frames = this.frames;
		const count = this.frameCount;

		if ( count === 0 ) {

			out.rms = 0;
			out.peak = 0;
			out.bass = 0;
			out.mid = 0;
			out.treble = 0;
			out.onset = 0;
			out.speechGate = 0;
			out.timeSeconds = t;
			return out;

		}

		const pos = _clamp( t * this.fps, 0, count - 1 );
		const i0 = Math.floor( pos );
		const i1 = i0 + 1 < count ? i0 + 1 : i0;
		const alpha = pos - i0;

		out.rms = frames.rms[ i0 ] + ( frames.rms[ i1 ] - frames.rms[ i0 ] ) * alpha;
		out.peak = frames.peak[ i0 ] + ( frames.peak[ i1 ] - frames.peak[ i0 ] ) * alpha;
		out.bass = frames.bass[ i0 ] + ( frames.bass[ i1 ] - frames.bass[ i0 ] ) * alpha;
		out.mid = frames.mid[ i0 ] + ( frames.mid[ i1 ] - frames.mid[ i0 ] ) * alpha;
		out.treble = frames.treble[ i0 ] + ( frames.treble[ i1 ] - frames.treble[ i0 ] ) * alpha;
		out.onset = frames.onset[ i0 ] + ( frames.onset[ i1 ] - frames.onset[ i0 ] ) * alpha;
		out.speechGate = frames.speechGate[ i0 ] + ( frames.speechGate[ i1 ] - frames.speechGate[ i0 ] ) * alpha;
		out.timeSeconds = t;

		return out;

	}

	/**
	 * Maps a single audio band at `timeSeconds` through a gamma curve into `[minOut, maxOut]`.
	 * Ideal for one-line light intensity, camera FOV/shake, emissive, or scale modulation.
	 *
	 * @param {number} timeSeconds - Timestamp in seconds.
	 * @param {string} band - Band key (`'rms'`, `'peak'`, `'bass'`, `'mid'`, `'treble'`, `'onset'`, `'speechGate'`).
	 * @param {number} minOut - Output value when band is `0`.
	 * @param {number} maxOut - Output value when band is `1`.
	 * @param {number} [curve=1.0] - Positive gamma response exponent (`> 1` sharpens peaks, `< 1` lifts quiet values).
	 * @return {number} Mapped property value.
	 */
	driveProperty( timeSeconds, band, minOut, maxOut, curve = 1.0 ) {

		const arr = this.frames[ band ];

		if ( ! arr ) {

			throw new Error( `AudioReactiveDriver.driveProperty: Unknown band "${ band }". Expected one of: ${ BAND_NAMES.join( ', ' ) }.` );

		}

		const rawTime = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const t = _clamp( rawTime, 0, this.duration );
		const value = _clamp( this._sampleBand( arr, t ), 0, 1 );
		const exp = Number.isFinite( curve ) && curve > 0 ? curve : 1.0;
		const shaped = exp === 1.0 ? value : Math.pow( value, exp );

		return minOut + ( maxOut - minOut ) * shaped;

	}

	/**
	 * Serializes the pre-analyzed envelope into a compact plain JSON-compatible object.
	 * Enables Node pre-baking so headless Chrome receives lightweight JSON without raw WAV bytes.
	 *
	 * @return {Object} Plain serializable envelope descriptor.
	 */
	toJSON() {

		return {
			version: 1,
			fps: this.fps,
			duration: this.duration,
			frameCount: this.frameCount,
			frames: {
				rms: Array.from( this.frames.rms ),
				peak: Array.from( this.frames.peak ),
				bass: Array.from( this.frames.bass ),
				mid: Array.from( this.frames.mid ),
				treble: Array.from( this.frames.treble ),
				onset: Array.from( this.frames.onset ),
				speechGate: Array.from( this.frames.speechGate )
			}
		};

	}

}

export {
	AudioReactiveDriver,
	parseWavBuffer,
	analyzePCMToEnvelope
};
