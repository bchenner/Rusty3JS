/**
 * Cross-Shot Reinhard (2001) Opponent-Space Color Grading Matcher for Rusty3JS v0.8.0.
 *
 * Transfers the luminance and opponent-chroma distribution of a reference frame (or precomputed
 * color statistics) smoothly onto any source RGBA frame so multi-camera cuts and composited
 * plates share cohesive cinematic color grading — inspired by DaVinci Resolve Shot Match.
 *
 * - 100% WebGL + WebGPU + Node CLI safe (zero `'three'` dependency).
 * - Automatically dispatches to Rust/WASM (`RustyWasm.wasmMatchFrameColor`) when available,
 *   with a numerically equivalent pure-JS fallback (within `<= 2` per byte).
 *
 * @module ColorMatcher
 */

import * as RustyWasm from '../wasm/RustyWasmCore.js';

let _bridgeOverride = undefined;

/**
 * Sets or clears a custom Rust/WASM bridge for color matching (`null` forces pure JS fallback).
 *
 * @param {?Function} fn - WASM bridge function `( srcRGBA, targetStats6Float32, width, height, strength ) => Uint8Array|null`, or `null`.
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

	const inv255 = 1.0 / 255.0;
	let sumL = 0.0;
	let sumA = 0.0;
	let sumB = 0.0;

	for ( let i = 0; i < pixelCount; i ++ ) {

		const o = i * 4;
		const r = rgba[ o ] * inv255;
		const g = rgba[ o + 1 ] * inv255;
		const b = rgba[ o + 2 ] * inv255;

		sumL += 0.299 * r + 0.587 * g + 0.114 * b;
		sumA += r - g;
		sumB += 0.5 * ( r + g ) - b;

	}

	const invN = 1.0 / pixelCount;
	const meanL = sumL * invN;
	const meanA = sumA * invN;
	const meanB = sumB * invN;

	let varL = 0.0;
	let varA = 0.0;
	let varB = 0.0;

	for ( let i = 0; i < pixelCount; i ++ ) {

		const o = i * 4;
		const r = rgba[ o ] * inv255;
		const g = rgba[ o + 1 ] * inv255;
		const b = rgba[ o + 2 ] * inv255;

		const dL = ( 0.299 * r + 0.587 * g + 0.114 * b ) - meanL;
		const dA = ( r - g ) - meanA;
		const dB = ( 0.5 * ( r + g ) - b ) - meanB;

		varL += dL * dL;
		varA += dA * dA;
		varB += dB * dB;

	}

	return {
		meanL,
		meanA,
		meanB,
		stdL: Math.sqrt( varL * invN ),
		stdA: Math.sqrt( varA * invN ),
		stdB: Math.sqrt( varB * invN )
	};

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
 * Pure-JS Reinhard (2001) decorrelated opponent-space mean-std color transfer matching the
 * exact inverse transform of `( L, A, B )`:
 * - `R = L + 0.644 * A + 0.114 * B`
 * - `G = L - 0.356 * A + 0.114 * B`
 * - `B = L + 0.144 * A - 0.886 * B`
 *
 * @private
 * @param {(Uint8Array|Uint8ClampedArray)} srcRGBA - Source RGBA pixels.
 * @param {number} pixelCount - Total pixel count (`width * height`).
 * @param {Object} srcStats - Source statistics.
 * @param {Object} dstStats - Target statistics.
 * @param {number} strength - Blend strength in `[ 0, 1 ]`.
 * @return {Uint8Array} Matched RGBA output buffer.
 */
function _matchFrameColorJS( srcRGBA, pixelCount, srcStats, dstStats, strength ) {

	const out = new Uint8Array( pixelCount * 4 );

	if ( pixelCount === 0 ) return out;

	const sMeanL = srcStats.meanL;
	const sMeanA = srcStats.meanA;
	const sMeanB = srcStats.meanB;
	const tMeanL = dstStats.meanL;
	const tMeanA = dstStats.meanA;
	const tMeanB = dstStats.meanB;

	const scaleL = srcStats.stdL > 1e-5 ? ( dstStats.stdL / srcStats.stdL ) : 1.0;
	const scaleA = srcStats.stdA > 1e-5 ? ( dstStats.stdA / srcStats.stdA ) : 1.0;
	const scaleB = srcStats.stdB > 1e-5 ? ( dstStats.stdB / srcStats.stdB ) : 1.0;

	const inv255 = 1.0 / 255.0;
	const invStr = 1.0 - strength;

	for ( let i = 0; i < pixelCount; i ++ ) {

		const o = i * 4;
		const r = srcRGBA[ o ] * inv255;
		const g = srcRGBA[ o + 1 ] * inv255;
		const b = srcRGBA[ o + 2 ] * inv255;

		const l = 0.299 * r + 0.587 * g + 0.114 * b;
		const a = r - g;
		const bb = 0.5 * ( r + g ) - b;

		const nL = ( l - sMeanL ) * scaleL + tMeanL;
		const nA = ( a - sMeanA ) * scaleA + tMeanA;
		const nB = ( bb - sMeanB ) * scaleB + tMeanB;

		const mR = _clamp( nL + 0.644 * nA + 0.114 * nB, 0.0, 1.0 );
		const mG = _clamp( nL - 0.356 * nA + 0.114 * nB, 0.0, 1.0 );
		const mB = _clamp( nL + 0.144 * nA - 0.886 * nB, 0.0, 1.0 );

		out[ o ] = Math.round( _clamp( r * invStr + mR * strength, 0.0, 1.0 ) * 255.0 );
		out[ o + 1 ] = Math.round( _clamp( g * invStr + mG * strength, 0.0, 1.0 ) * 255.0 );
		out[ o + 2 ] = Math.round( _clamp( b * invStr + mB * strength, 0.0, 1.0 ) * 255.0 );
		out[ o + 3 ] = srcRGBA[ o + 3 ];

	}

	return out;

}

/**
 * Matches a source RGBA frame's color grading smoothly to either precomputed opponent-space
 * target statistics or a reference `{ rgba, width, height }` frame using Reinhard (2001)
 * mean-standard-deviation transfer.
 *
 * Dispatches to Rust/WASM (`RustyWasm.wasmMatchFrameColor` or bridge registered via
 * {@link setColorMatchWasmBridge}) when available, falling back seamlessly to exact pure JS.
 *
 * @param {(Uint8Array|Uint8ClampedArray)} srcRGBA - Source RGBA frame buffer.
 * @param {(Object|Uint8Array|Uint8ClampedArray)} refStatsOrRGBA - Precomputed stats from {@link computeColorStats} or `{ rgba, width, height }` buffer.
 * @param {number} width - Source frame width in pixels.
 * @param {number} height - Source frame height in pixels.
 * @param {Object} [options={}] - Transfer options.
 * @param {number} [options.strength=0.85] - Blend strength in `[ 0, 1 ]` (`0` = identity, `1` = full match).
 * @param {boolean} [options.useWasm=true] - Allow Rust/WASM acceleration when available.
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

	const bridge = allowWasm ? getColorMatchWasmBridge() : null;

	if ( bridge ) {

		const targetStats6 = new Float32Array( [
			targetStats.meanL,
			targetStats.meanA,
			targetStats.meanB,
			targetStats.stdL,
			targetStats.stdA,
			targetStats.stdB
		] );

		const wasmResult = bridge( srcRGBA, targetStats6, w, h, strength );

		if ( wasmResult && ( wasmResult instanceof Uint8Array || wasmResult instanceof Uint8ClampedArray ) && wasmResult.length >= byteLength ) {

			const rgbaOut = wasmResult instanceof Uint8Array
				? ( wasmResult.length === byteLength ? wasmResult : wasmResult.subarray( 0, byteLength ) )
				: new Uint8Array( wasmResult.buffer, wasmResult.byteOffset, byteLength );

			let cachedSourceStats = null;
			return {
				rgba: rgbaOut,
				width: w,
				height: h,
				get sourceStats() {

					if ( ! cachedSourceStats ) cachedSourceStats = computeColorStats( srcRGBA, w, h );
					return cachedSourceStats;

				},
				targetStats,
				backend: 'wasm'
			};

		}

	}

	const sourceStats = computeColorStats( srcRGBA, w, h );
	const rgba = _matchFrameColorJS( srcRGBA, pixelCount, sourceStats, targetStats, strength );

	return {
		rgba,
		width: w,
		height: h,
		sourceStats,
		targetStats,
		backend: 'js'
	};

}
