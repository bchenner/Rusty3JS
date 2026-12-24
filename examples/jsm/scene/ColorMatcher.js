/**
 * Cross-Shot Reinhard (2001) Opponent-Space Color Grading Matcher for Rusty3JS v0.8.0.
 *
 * Transfers the luminance and opponent-chroma distribution of a reference frame (or precomputed
 * color statistics) smoothly onto any source RGBA frame so multi-camera cuts and composited
 * plates share cohesive cinematic color grading — inspired by DaVinci Resolve Shot Match.
 *
 * - 100% WebGL + WebGPU + Node CLI safe (zero `'three'` dependency).
 * - Uses WebAssembly (`RustyWasm.wasmMatchFrameColor`) when available, and JavaScript that gives the same bytes otherwise.
 *
 * @module ColorMatcher
 */

import * as RustyWasm from '../wasm/RustyWasmCore.js';

let _bridgeOverride = undefined;

/**
 * Sets or clears a custom WASM bridge for color matching (`null` forces pure JS fallback).
 *
 * @param {?Function} fn - WASM bridge function `( srcRGBA, targetStats6Float32, width, height, strength, sourceStats6Float64 ) => Uint8Array|null`, or `null`.
 */
export function setColorMatchWasmBridge( fn ) {

	_bridgeOverride = typeof fn === 'function' ? fn : null;

}

/**
 * Returns the active color-matching WASM bridge function, or `null` when using pure JS fallback.
 *
 * @return {?Function} Active WASM bridge function or `null`.
 */
export function getColorMatchWasmBridge() {

	if ( _bridgeOverride !== undefined ) return _bridgeOverride;
	return typeof RustyWasm.wasmMatchFrameColor === 'function' ? RustyWasm.wasmMatchFrameColor : null;

}

/**
 * Clamps a scalar value to `[ lo, hi ]`.
 *
 * @private
 * @param {number} v - Input scalar.
 * @param {number} lo - Lower bound.
 * @param {number} hi - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

/**
 * Computes exact Reinhard (2001) decorrelated opponent-space mean and population standard
 * deviation over an 8-bit RGBA frame buffer:
 * - `L = 0.299 * R + 0.587 * G + 0.114 * B`
 * - `A = R - G`
 * - `B = 0.5 * ( R + G ) - B`
 * with normalized `R, G, B` in `[ 0, 1 ]`.
 *
 * @param {(Uint8Array|Uint8ClampedArray)} rgba - Input RGBA pixel buffer (`length >= width * height * 4`).
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @return {{ meanL: number, meanA: number, meanB: number, stdL: number, stdA: number, stdB: number }} Decorrelated opponent-space statistics.
 */
export function computeColorStats( rgba, width, height ) {

	const w = Math.max( 0, width | 0 );
	const h = Math.max( 0, height | 0 );
	const pixelCount = w * h;

	if ( pixelCount === 0 || ! rgba || rgba.length < pixelCount * 4 ) {

		return {
			meanL: 0,
			meanA: 0,
			meanB: 0,
			stdL: 0,
			stdA: 0,
			stdB: 0
		};

	}

	return _namedStats( RustyWasm.wasmColorStats( rgba, pixelCount ) || _colorStatsJS( rgba, pixelCount ) );

}

/**
 * Gives the six statistics their names.
 *
 * @private
 * @param {ArrayLike<number>} stats - `[ meanL, meanA, meanB, stdL, stdA, stdB ]`.
 * @return {{ meanL: number, meanA: number, meanB: number, stdL: number, stdA: number, stdB: number }} The statistics.
 */
function _namedStats( [ meanL, meanA, meanB, stdL, stdA, stdB ] ) {

	return { meanL, meanA, meanB, stdL, stdA, stdB };

}

/**
 * Computes the statistics of a frame from the sums of its colours and of their products, which are exact. Gives the
 * same numbers as `rust/rusty3js-wasm/smp/colours.smp`.
 *
 * @private
 * @param {ArrayLike<number>} rgba - RGBA pixels.
 * @param {number} pixelCount - Total pixel count.
 * @return {Array<number>} `[ meanL, meanA, meanB, stdL, stdA, stdB ]`.
 */
function _colorStatsJS( rgba, pixelCount ) {

	let r = 0, g = 0, b = 0, rr = 0, gg = 0, bb = 0, rg = 0, rb = 0, gb = 0;

	for ( let i = 0; i < pixelCount * 4; i += 4 ) {

		const x = rgba[ i ], y = rgba[ i + 1 ], z = rgba[ i + 2 ];
		r += x; g += y; b += z;
		rr += x * x; gg += y * y; bb += z * z;
		rg += x * y; gb += y * z; rb += z * x;

	}

	const n = 255 * pixelCount, nn = 255 * n;
	const l1 = ( 0.299 * r + 0.587 * g + 0.114 * b ) / n;
	const a1 = ( r - g ) / n;
	const b1 = ( 0.5 * ( r + g ) - b ) / n;
	const l2 = ( 0.089401 * rr + 0.344569 * gg + 0.012996 * bb + 0.351026 * rg + 0.068172 * rb + 0.133836 * gb ) / nn;
	const a2 = ( rr + gg - 2 * rg ) / nn;
	const b2 = ( 0.25 * ( rr + gg ) + bb + 0.5 * rg - rb - gb ) / nn;

	return [ l1, a1, b1, Math.sqrt( Math.max( 0, l2 - l1 * l1 ) ), Math.sqrt( Math.max( 0, a2 - a1 * a1 ) ), Math.sqrt( Math.max( 0, b2 - b1 * b1 ) ) ];

}

/**
 * Resolves either precomputed opponent-space stats or a reference RGBA buffer descriptor
 * into normalized target statistics.
 *
 * @private
 * @param {Object|Uint8Array|Uint8ClampedArray} refStatsOrRGBA - Reference stats object or RGBA descriptor.
 * @param {number} fallbackWidth - Fallback width when a raw RGBA typed array is passed.
 * @param {number} fallbackHeight - Fallback height when a raw RGBA typed array is passed.
 * @return {{ meanL: number, meanA: number, meanB: number, stdL: number, stdA: number, stdB: number }} Target statistics.
 */
function _resolveTargetStats( refStatsOrRGBA, fallbackWidth, fallbackHeight ) {

	if ( ! refStatsOrRGBA ) {

		return { meanL: 0.5, meanA: 0.0, meanB: 0.0, stdL: 0.15, stdA: 0.05, stdB: 0.05 };

	}

	if ( typeof refStatsOrRGBA.meanL === 'number' ) {

		return {
			meanL: Number( refStatsOrRGBA.meanL ) || 0,
			meanA: Number( refStatsOrRGBA.meanA ) || 0,
			meanB: Number( refStatsOrRGBA.meanB ) || 0,
			stdL: Math.max( 0, Number( refStatsOrRGBA.stdL ) || 0 ),
			stdA: Math.max( 0, Number( refStatsOrRGBA.stdA ) || 0 ),
			stdB: Math.max( 0, Number( refStatsOrRGBA.stdB ) || 0 )
		};

	}

	if ( refStatsOrRGBA instanceof Uint8Array || refStatsOrRGBA instanceof Uint8ClampedArray ) {

		return computeColorStats( refStatsOrRGBA, fallbackWidth, fallbackHeight );

	}

	const refBuf = refStatsOrRGBA.rgba || refStatsOrRGBA.data;
	const refW = refStatsOrRGBA.width !== undefined ? refStatsOrRGBA.width : fallbackWidth;
	const refH = refStatsOrRGBA.height !== undefined ? refStatsOrRGBA.height : fallbackHeight;
	return computeColorStats( refBuf, refW, refH );

}

/**
 * How much to stretch the colours along one axis. The limits keep the noise of nearly flat frames down.
 *
 * @private
 * @param {number} from - Standard deviation of the source.
 * @param {number} to - Standard deviation of the target.
 * @return {number} The factor.
 */
function _scale( from, to ) {

	return _clamp( to / Math.max( from, 0.015 ), 0.25, 3 );

}

/**
 * Reinhard (2001) transfer in JavaScript, with the inverse transform of `( L, A, B )`:
 * - `R = L + 0.644 * A + 0.114 * B`
 * - `G = L - 0.356 * A + 0.114 * B`
 * - `B = L + 0.144 * A - 0.886 * B`
 *
 * All steps together are three weighted sums of red, green, blue and 1. Gives the same bytes as
 * `rust/rusty3js-wasm/smp/colours.smp`.
 *
 * @private
 * @param {ArrayLike<number>} srcRGBA - Source RGBA pixels.
 * @param {number} pixelCount - Total pixel count (`width * height`).
 * @param {ArrayLike<number>} stats - The six source statistics.
 * @param {Float32Array} target - The six target statistics.
 * @param {number} strength - Blend strength in `[ 0, 1 ]`.
 * @return {Uint8Array} Matched RGBA output buffer.
 */
function _matchFrameColorJS( srcRGBA, pixelCount, stats, target, strength ) {

	const sl = strength * _scale( stats[ 3 ], target[ 3 ] );
	const sa = strength * _scale( stats[ 4 ], target[ 4 ] );
	const sb = strength * _scale( stats[ 5 ], target[ 5 ] );
	const lr = 0.299 * sl, lg = 0.587 * sl, lb = 0.114 * sl;
	const l1 = strength * target[ 0 ] - stats[ 0 ] * sl;
	const a1 = strength * target[ 1 ] - stats[ 1 ] * sa;
	const b1 = strength * target[ 2 ] - stats[ 2 ] * sb;
	const keep = 1 - strength, half = 0.5 * sb;

	const weights = new Float32Array( [
		keep + lr + 0.644 * sa + 0.114 * half, lg - 0.644 * sa + 0.114 * half, lb - 0.114 * sb, 255 * ( l1 + 0.644 * a1 + 0.114 * b1 ) + 0.5,
		lr - 0.356 * sa + 0.114 * half, keep + lg + 0.356 * sa + 0.114 * half, lb - 0.114 * sb, 255 * ( l1 - 0.356 * a1 + 0.114 * b1 ) + 0.5,
		lr + 0.144 * sa - 0.886 * half, lg - 0.144 * sa - 0.886 * half, keep + lb + 0.886 * sb, 255 * ( l1 + 0.144 * a1 - 0.886 * b1 ) + 0.5
	] );

	const out = new Uint8Array( pixelCount * 4 ), f = Math.fround;

	for ( let c = 0; c < 3; c ++ ) {

		const x = weights[ c * 4 ], y = weights[ c * 4 + 1 ], z = weights[ c * 4 + 2 ], w = weights[ c * 4 + 3 ];

		for ( let i = 0; i < pixelCount * 4; i += 4 ) {

			const sum = f( f( f( f( srcRGBA[ i ] * x ) + f( srcRGBA[ i + 1 ] * y ) ) + f( srcRGBA[ i + 2 ] * z ) ) + w );
			out[ i + c ] = sum < 0 ? 0 : sum > 255 ? 255 : sum;

		}

	}

	for ( let i = 3; i < pixelCount * 4; i += 4 ) out[ i ] = srcRGBA[ i ];

	return out;

}

/**
 * Matches a source RGBA frame's color grading smoothly to either precomputed opponent-space
 * target statistics or a reference `{ rgba, width, height }` frame using Reinhard (2001)
 * mean-standard-deviation transfer.
 *
 * Uses WebAssembly (`RustyWasm.wasmMatchFrameColor` or the bridge registered via {@link setColorMatchWasmBridge})
 * when available, and JavaScript otherwise.
 *
 * @param {(Uint8Array|Uint8ClampedArray)} srcRGBA - Source RGBA frame buffer.
 * @param {(Object|Uint8Array|Uint8ClampedArray)} refStatsOrRGBA - Precomputed stats from {@link computeColorStats} or `{ rgba, width, height }` buffer.
 * @param {number} width - Source frame width in pixels.
 * @param {number} height - Source frame height in pixels.
 * @param {Object} [options={}] - Transfer options.
 * @param {number} [options.strength=0.85] - Blend strength in `[ 0, 1 ]` (`0` = identity, `1` = full match).
 * @param {boolean} [options.useWasm=true] - Allow WASM acceleration when available.
 * @return {{ rgba: Uint8Array, width: number, height: number, sourceStats: Object, targetStats: Object, backend: string }} Matched frame payload and diagnostics.
 */
export function matchFrameColor( srcRGBA, refStatsOrRGBA, width, height, options = {} ) {

	const opts = options || {};
	const w = Math.max( 0, width | 0 );
	const h = Math.max( 0, height | 0 );
	const pixelCount = w * h;
	const byteLength = pixelCount * 4;
	const strength = _clamp( opts.strength !== undefined ? Number( opts.strength ) : 0.85, 0.0, 1.0 );
	const allowWasm = opts.useWasm !== false;

	const targetStats = _resolveTargetStats( refStatsOrRGBA, w, h );

	if ( pixelCount === 0 || ! srcRGBA || srcRGBA.length < byteLength ) {

		const sourceStats = computeColorStats( srcRGBA, w, h );
		return {
			rgba: new Uint8Array( 0 ),
			width: w,
			height: h,
			sourceStats,
			targetStats,
			backend: 'js'
		};

	}

	const target = new Float32Array( [
		targetStats.meanL,
		targetStats.meanA,
		targetStats.meanB,
		targetStats.stdL,
		targetStats.stdA,
		targetStats.stdB
	] );

	const bridge = allowWasm ? getColorMatchWasmBridge() : null;
	const measured = new Float64Array( 6 ).fill( - 1 );
	let rgba = bridge ? bridge( srcRGBA, target, w, h, strength, measured ) : null;
	let backend = 'wasm';

	if ( ( rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray ) && rgba.length >= byteLength ) {

		rgba = new Uint8Array( rgba.buffer, rgba.byteOffset, byteLength );

	} else {

		measured.set( _colorStatsJS( srcRGBA, pixelCount ) );
		rgba = _matchFrameColorJS( srcRGBA, pixelCount, measured, target, strength );
		backend = 'js';

	}

	return {
		rgba,
		width: w,
		height: h,
		sourceStats: measured[ 3 ] < 0 ? computeColorStats( srcRGBA, w, h ) : _namedStats( measured ), // a custom bridge may not measure
		targetStats,
		backend
	};

}
