/**
 * @module AudioSpectra
 *
 * Loudness and frequencies of a sound, piece by piece, for `AudioReactiveDriver.js` and `BeatGridAnalyzer.js`.
 */

import { wasmMeasureSpectra } from '../wasm/RustyWasmCore.js';

/**
 * The window of Hann, which fades a piece of a sound in and out.
 *
 * @param {number} size - Its length.
 * @param {number} [period=size] - The samples from one of its zeros to the next.
 * @return {Float32Array} The window.
 */
function hannWindow( size, period = size ) {

	return Float32Array.from( { length: size }, ( _, i ) => 0.5 * ( 1 - Math.cos( 2 * Math.PI * i / period ) ) );

}

/**
 * Looks at pieces of a sound. For each of them the result has the sum of squares and the peak, then the power in each band,
 * then how much the frequencies in each band got stronger since the piece before.
 *
 * @param {Float32Array|Array<number>} samples - The sound, silent before its start and after its end.
 * @param {Float32Array} window - What to multiply each piece by. Its length, a power of two, is that of a piece.
 * @param {Int32Array} starts - The first sample of each piece.
 * @param {Uint32Array} edges - The first frequency of each band and the end of the last one, in waves per piece, from 1 to
 * half the length of a piece plus 1.
 * @param {boolean} [loud=false] - Whether to compare loudness, `ln( 1 + 100 x )`, and not the amplitude x of a frequency.
 * @param {?Function} [kernel=wasmMeasureSpectra] - What to try before JavaScript.
 * @return {{ values: Float32Array, stride: number, backend: string }} The numbers, how many each piece has, and `wasm` or `js`.
 */
function measureSpectra( samples, window, starts, edges, loud = false, kernel = wasmMeasureSpectra ) {

	const sound = samples instanceof Float32Array ? samples : Float32Array.from( samples );
	const values = kernel ? kernel( sound, window, starts, edges, loud ) : null;

	return {
		values: values ?? _jsMeasureSpectra( sound, window, starts, edges, loud ),
		stride: 2 * edges.length,
		backend: values ? 'wasm' : 'js'
	};

}

/**
 * The same as `spectra()` in `rust/rusty3js-wasm/smp/spectra.smp`, with two pieces instead of eight at a time.
 *
 * @private
 * @param {Float32Array} samples - The sound.
 * @param {Float32Array} window - What to multiply each piece by.
 * @param {Int32Array} starts - The first sample of each piece.
 * @param {Uint32Array} edges - The limits of the bands.
 * @param {boolean} loud - Whether to compare loudness.
 * @return {Float32Array} The numbers for each piece.
 */
function _jsMeasureSpectra( samples, window, starts, edges, loud ) {

	const size = window.length, half = size / 2, bands = edges.length - 1, stride = 2 + 2 * bands;
	const values = new Float32Array( starts.length * stride );
	const cos = Float64Array.from( { length: size }, ( _, i ) => Math.cos( 2 * Math.PI * i / size ) );
	const sin = Float64Array.from( { length: size }, ( _, i ) => - Math.sin( 2 * Math.PI * i / size ) );
	const places = new Uint32Array( size );
	for ( let i = 1; i < size; i ++ ) places[ i ] = places[ i >> 1 ] >> 1 | ( i & 1 ) * half;

	const re = new Float64Array( size ), im = new Float64Array( size ), before = new Float64Array( half + 1 ).fill( Infinity );
	const sums = new Float64Array( 2 );

	for ( let f = 0; f < starts.length; f += 2 ) {

		for ( let side = 0; side < 2; side ++ ) {

			const part = side === 0 ? re : im, start = f + side < starts.length ? starts[ f + side ] : samples.length;
			let peak = 0;
			sums[ side ] = 0;

			for ( let i = 0; i < size; i ++ ) {

				const at = start + i, v = at >= 0 && at < samples.length ? samples[ at ] : 0;
				sums[ side ] += v * v;
				peak = Math.max( peak, Math.abs( v ) );
				part[ places[ i ] ] = v * window[ i ];

			}

			if ( f + side < starts.length ) values.set( [ sums[ side ], peak ], ( f + side ) * stride );

		}

		_transform( re, im, cos, sin );

		for ( let band = 0; band < bands; band ++ ) {

			let powerA = 0, powerB = 0, riseA = 0, riseB = 0;

			for ( let k = edges[ band ]; k < edges[ band + 1 ]; k ++ ) {

				// Two real sounds in one transform: the parts that are and are not the mirror of the other end
				const m = size - k;
				const ar = ( re[ k ] + re[ m ] ) / 2, ai = ( im[ k ] - im[ m ] ) / 2, br = ( im[ k ] + im[ m ] ) / 2, bi = ( re[ m ] - re[ k ] ) / 2;
				const pa = ar * ar + ai * ai, pb = br * br + bi * bi, share = k === half ? 0.5 : 1;
				let a = Math.sqrt( pa ) / size, b = Math.sqrt( pb ) / size;

				if ( loud ) {

					a = Math.log( 1 + 100 * a );
					b = Math.log( 1 + 100 * b );

				}

				powerA += pa * share;
				powerB += pb * share;
				if ( a > before[ k ] ) riseA += a - before[ k ];
				if ( b > a ) riseB += b - a;
				before[ k ] = b;

			}

			for ( let side = 0; side < 2 && f + side < starts.length; side ++ ) {

				const o = ( f + side ) * stride + 2 + band;
				values[ o ] = side === 0 ? powerA : powerB;
				values[ o + bands ] = side === 0 ? riseA : riseB;

			}

		}

	}

	return values;

}

/**
 * Fourier transform of numbers in bit-reversed order.
 *
 * @private
 * @param {Float64Array} re - The real parts, changed in place.
 * @param {Float64Array} im - The imaginary parts, changed in place.
 * @param {Float64Array} cos - Cosines of the angles of a full turn, as many as there are numbers.
 * @param {Float64Array} sin - Sines of the same angles, the other way round.
 */
function _transform( re, im, cos, sin ) {

	const size = re.length;

	let step = 1;

	// Each round joins four transforms. When the size is not a power of four, a round of two is first
	if ( ( Math.log2( size ) & 1 ) === 1 ) {

		for ( let a = 0; a < size; a += 2 ) {

			const r = re[ a + 1 ], i = im[ a + 1 ];
			re[ a + 1 ] = re[ a ] - r;
			im[ a + 1 ] = im[ a ] - i;
			re[ a ] += r;
			im[ a ] += i;

		}

		step = 2;

	}

	for ( ; step < size; step *= 4 ) {

		const turn = size / ( 4 * step );

		for ( let k = 0; k < step; k ++ ) {

			const c1 = cos[ k * turn ], s1 = sin[ k * turn ], c2 = cos[ 2 * k * turn ], s2 = sin[ 2 * k * turn ], c3 = cos[ 3 * k * turn ], s3 = sin[ 3 * k * turn ];

			for ( let a = k; a < size; a += 4 * step ) {

				const b = a + step, c = b + step, d = c + step;
				const pr = re[ b ] * c2 - im[ b ] * s2, pi = re[ b ] * s2 + im[ b ] * c2;
				const qr = re[ c ] * c1 - im[ c ] * s1, qi = re[ c ] * s1 + im[ c ] * c1;
				const rr = re[ d ] * c3 - im[ d ] * s3, ri = re[ d ] * s3 + im[ d ] * c3;
				const er = re[ a ] + pr, ei = im[ a ] + pi, fr = re[ a ] - pr, fi = im[ a ] - pi;
				const gr = qr + rr, gi = qi + ri, hr = qr - rr, hi = qi - ri;
				re[ a ] = er + gr;
				im[ a ] = ei + gi;
				re[ b ] = fr + hi;
				im[ b ] = fi - hr;
				re[ c ] = er - gr;
				im[ c ] = ei - gi;
				re[ d ] = fr - hi;
				im[ d ] = fi + hr;

			}

		}

	}

}

export { hannWindow, measureSpectra };
