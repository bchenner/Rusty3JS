/**
 * Pure-JS deterministic RGBA image quality, visual regression, and blank/corrupt
 * frame detection utilities for Rusty3JS studio QA workflows.
 *
 * Zero external or browser dependencies — operates directly on RGBA `Uint8Array`,
 * `Uint8ClampedArray`, `Float32Array`, or numeric array framebuffers and integrates
 * seamlessly with {@link analyzeColorScopes} from `ColorGradingScopes.js`.
 *
 * @module FrameQualityMetrics
 */

import { analyzeColorScopes } from '../cine/ColorGradingScopes.js';
import {
	wasmCompareFrames,
	wasmComputeSSIM,
	wasmComputeDiffHeatmap,
	wasmDetectBlank
} from '../wasm/RustyWasmCore.js';

const REC709_R = 0.2126;
const REC709_G = 0.7152;
const REC709_B = 0.0722;

const HEATMAP_STOPS = [
	{ t: 0.0, r: 18, g: 16, b: 56 }, // Deep indigo (identical)
	{ t: 0.33, r: 0, g: 212, b: 232 }, // Vivid cyan (subtle diff)
	{ t: 0.66, r: 255, g: 224, b: 24 }, // Bright yellow (moderate diff)
	{ t: 1.0, r: 255, g: 32, b: 32 } // Bright red (max regression)
];

/**
 * Checks whether a buffer is a floating-point typed array.
 *
 * @private
 * @param {any} buf - Input pixel buffer.
 * @return {boolean} `true` if `Float32Array` or `Float64Array`.
 */
function _isFloatBuffer( buf ) {

	return buf instanceof Float32Array || buf instanceof Float64Array;

}

/**
 * Validates a single RGBA pixel buffer (length > 0 and divisible by 4).
 *
 * @private
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - RGBA buffer.
 * @param {string} caller - Function name for error reporting.
 */
function _validateRGBABuffer( rgba, caller ) {

	if ( ! rgba || typeof rgba.length !== 'number' ) {

		throw new TypeError( `FrameQualityMetrics.${ caller }: rgba must be a typed array or array-like RGBA buffer.` );

	}

	if ( rgba.length === 0 || rgba.length % 4 !== 0 ) {

		throw new RangeError( `FrameQualityMetrics.${ caller }: buffer length (${ rgba.length }) must be a positive multiple of 4.` );

	}

}

/**
 * Validates that two RGBA pixel buffers exist, have valid RGBA lengths, and match in length.
 *
 * @private
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaA - First RGBA buffer.
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaB - Second RGBA buffer.
 * @param {string} caller - Function name for error reporting.
 */
function _validateMatchingRGBA( rgbaA, rgbaB, caller ) {

	_validateRGBABuffer( rgbaA, caller );
	_validateRGBABuffer( rgbaB, caller );

	if ( rgbaA.length !== rgbaB.length ) {

		throw new RangeError( `FrameQualityMetrics.${ caller }: buffer length mismatch (${ rgbaA.length } vs ${ rgbaB.length }).` );

	}

}

/**
 * Validates positive integer image dimensions and checks buffer capacity (`>= width * height * 4`).
 *
 * @private
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - RGBA buffer.
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @param {string} caller - Function name for error reporting.
 */
function _validateDimensions( rgba, width, height, caller ) {

	if ( ! rgba || typeof rgba.length !== 'number' ) {

		throw new TypeError( `FrameQualityMetrics.${ caller }: rgba must be a typed array or array-like RGBA buffer.` );

	}

	if ( ! Number.isInteger( width ) || width <= 0 || ! Number.isInteger( height ) || height <= 0 ) {

		throw new RangeError( `FrameQualityMetrics.${ caller }: width and height must be positive integers (received ${ width }x${ height }).` );

	}

	const required = width * height * 4;

	if ( rgba.length < required ) {

		throw new RangeError( `FrameQualityMetrics.${ caller }: buffer length (${ rgba.length }) is smaller than ${ width } * ${ height } * 4 (${ required }).` );

	}

}

/**
 * Evaluates the indigo -> cyan -> yellow -> red diff heatmap ramp for `t` in `[0, 1]`.
 *
 * @private
 * @param {number} t - Normalized intensity in `[0, 1]`.
 * @param {Uint8ClampedArray} out - Output RGBA buffer.
 * @param {number} offset - Pixel byte offset in `out`.
 */
function _writeHeatmapColor( t, out, offset ) {

	const clamped = t <= 0 ? 0 : ( t >= 1 ? 1 : t );

	for ( let i = 0; i < HEATMAP_STOPS.length - 1; i ++ ) {

		const s0 = HEATMAP_STOPS[ i ];
		const s1 = HEATMAP_STOPS[ i + 1 ];

		if ( clamped <= s1.t || i === HEATMAP_STOPS.length - 2 ) {

			const span = s1.t - s0.t;
			const local = span > 0 ? ( clamped - s0.t ) / span : 0;

			out[ offset ] = Math.round( s0.r + ( s1.r - s0.r ) * local );
			out[ offset + 1 ] = Math.round( s0.g + ( s1.g - s0.g ) * local );
			out[ offset + 2 ] = Math.round( s0.b + ( s1.b - s0.b ) * local );
			out[ offset + 3 ] = 255;
			return;

		}

	}

}

/**
 * Computes in one pass how much the RGB (or RGBA) channels of two equal-length RGBA pixel buffers differ: Mean Squared
 * Error (MSE), Peak Signal-to-Noise Ratio in decibels (`10 * log10( maxValue^2 / mse )`), Mean Absolute Error (MAE),
 * maximum absolute channel delta, and the pixels whose channel difference exceeds `threshold`.
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaA - First RGBA pixel buffer.
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaB - Second RGBA pixel buffer.
 * @param {Object} [options={}] - Comparison settings.
 * @param {number} [options.threshold=2] - Per-pixel max channel delta threshold for counting changed pixels.
 * @param {boolean} [options.includeAlpha=false] - Whether to include the alpha channel.
 * @param {number} [options.maxValue] - Peak channel value (defaults to `255` for 8-bit buffers or `1.0` for float buffers).
 * @return {{
 *   mse: number,
 *   psnr: number,
 *   mae: number,
 *   maxAbsDiff: number,
 *   changedPixelFraction: number,
 *   changedPixels: number,
 *   pixelCount: number
 * }} The differences. For identical frames `mse` is `0` and `psnr` is `Infinity`.
 */
function compareFrames( rgbaA, rgbaB, options = {} ) {

	return _compareFrames( rgbaA, rgbaB, options, 'compareFrames' );

}

function _compareFrames( rgbaA, rgbaB, options, caller ) {

	_validateMatchingRGBA( rgbaA, rgbaB, caller );

	const opts = options || {};
	const threshold = opts.threshold !== undefined ? opts.threshold : 2;
	const includeAlpha = Boolean( opts.includeAlpha );
	const defaultMax = _isFloatBuffer( rgbaA ) && _isFloatBuffer( rgbaB ) ? 1.0 : 255;
	const maxValue = opts.maxValue !== undefined ? opts.maxValue : defaultMax;

	if ( typeof threshold !== 'number' || ! Number.isFinite( threshold ) || threshold < 0 ) {

		throw new RangeError( `FrameQualityMetrics.${ caller }: threshold must be a non-negative finite number (received ${ threshold }).` );

	}

	if ( typeof maxValue !== 'number' || ! Number.isFinite( maxValue ) || maxValue <= 0 ) {

		throw new RangeError( `FrameQualityMetrics.${ caller }: maxValue must be a positive finite number (received ${ maxValue }).` );

	}

	const pixelCount = rgbaA.length / 4;
	const samples = pixelCount * ( includeAlpha ? 4 : 3 );
	const { squares, sum, maxAbsDiff, changedPixels } = wasmCompareFrames( rgbaA, rgbaB, threshold, includeAlpha ) || _addDifferences( rgbaA, rgbaB, threshold, includeAlpha );
	const mse = squares / samples;

	return {
		mse,
		psnr: mse === 0 ? Infinity : ( Number.isFinite( mse ) ? 10 * Math.log10( ( maxValue * maxValue ) / mse ) : NaN ),
		mae: sum / samples,
		maxAbsDiff,
		changedPixelFraction: changedPixels / pixelCount,
		changedPixels,
		pixelCount
	};

}

function _addDifferences( rgbaA, rgbaB, threshold, includeAlpha ) {

	let squares = 0, sum = 0, maxAbsDiff = 0, changedPixels = 0;

	for ( let i = 0; i < rgbaA.length; i += 4 ) {

		const dr = Math.abs( rgbaA[ i ] - rgbaB[ i ] );
		const dg = Math.abs( rgbaA[ i + 1 ] - rgbaB[ i + 1 ] );
		const db = Math.abs( rgbaA[ i + 2 ] - rgbaB[ i + 2 ] );

		let pixelMax = dr > dg ? ( dr > db ? dr : db ) : ( dg > db ? dg : db );
		sum += dr + dg + db;
		squares += dr * dr + dg * dg + db * db;

		if ( includeAlpha ) {

			const da = Math.abs( rgbaA[ i + 3 ] - rgbaB[ i + 3 ] );
			sum += da;
			squares += da * da;
			if ( da > pixelMax ) pixelMax = da;

		}

		if ( pixelMax > maxAbsDiff ) maxAbsDiff = pixelMax;
		if ( pixelMax > threshold ) changedPixels ++;

	}

	return { squares, sum, maxAbsDiff, changedPixels };

}

/**
 * Computes the exact Mean Squared Error (MSE) across RGB (or RGBA) channels between two
 * equal-length RGBA pixel buffers. For several numbers at once see {@link compareFrames}.
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaA - First RGBA pixel buffer.
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaB - Second RGBA pixel buffer.
 * @param {Object} [options={}] - MSE configuration.
 * @param {boolean} [options.includeAlpha=false] - Whether to include the alpha channel in MSE.
 * @return {number} Mean squared error (`0` for identical frames).
 */
function computeMSE( rgbaA, rgbaB, options = {} ) {

	return _compareFrames( rgbaA, rgbaB, options, 'computeMSE' ).mse;

}

/**
 * Computes Peak Signal-to-Noise Ratio (PSNR) in decibels between two equal-length RGBA buffers:
 * `10 * log10( maxValue^2 / mse )`. Returns `Infinity` for identical frames.
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaA - First RGBA pixel buffer.
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaB - Second RGBA pixel buffer.
 * @param {Object} [options={}] - PSNR configuration.
 * @param {boolean} [options.includeAlpha=false] - Whether to include alpha in MSE.
 * @param {number} [options.maxValue] - Peak channel value (defaults to `255` for 8-bit buffers or `1.0` for float buffers).
 * @return {number} PSNR in dB (`Infinity` when identical).
 */
function computePSNR( rgbaA, rgbaB, options = {} ) {

	return _compareFrames( rgbaA, rgbaB, options, 'computePSNR' ).psnr;

}

/**
 * Computes Mean Absolute Error (MAE), maximum absolute channel delta, and the fraction of
 * pixels whose channel difference exceeds `threshold`.
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaA - First RGBA pixel buffer.
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaB - Second RGBA pixel buffer.
 * @param {Object} [options={}] - MAE configuration.
 * @param {number} [options.threshold=2] - Per-pixel max channel delta threshold for counting changed pixels.
 * @param {boolean} [options.includeAlpha=false] - Whether to include the alpha channel.
 * @return {{
 *   mae: number,
 *   maxAbsDiff: number,
 *   changedPixelFraction: number,
 *   changedPixels: number,
 *   pixelCount: number
 * }} Pixel delta telemetry.
 */
function computeMAE( rgbaA, rgbaB, options = {} ) {

	const { mae, maxAbsDiff, changedPixelFraction, changedPixels, pixelCount } = _compareFrames( rgbaA, rgbaB, options, 'computeMAE' );
	return { mae, maxAbsDiff, changedPixelFraction, changedPixels, pixelCount };

}

/**
 * Computes exact Wang et al. (2004) windowed Rec.709 luminance Structural Similarity Index
 * (SSIM) over `8x8` blocks (`C1 = (0.01 * 255)^2`, `C2 = (0.03 * 255)^2`).
 *
 * Strictly returns `1.0` for identical frames.
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaA - First RGBA pixel buffer.
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaB - Second RGBA pixel buffer.
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @param {Object} [options={}] - SSIM configuration.
 * @param {number} [options.windowSize=8] - Square window size in pixels (`>= 1`).
 * @param {number} [options.stride=4] - Window stepping stride in pixels (`>= 1`).
 * @param {number} [options.k1=0.01] - Wang et al. luminance stability constant `K1`.
 * @param {number} [options.k2=0.03] - Wang et al. contrast stability constant `K2`.
 * @param {number} [options.dynamicRange=255] - Dynamic range `L` used to derive `C1` and `C2`.
 * @return {{
 *   ssim: number,
 *   minBlockSSIM: number,
 *   blocksEvaluated: number
 * }} Mean SSIM, worst block SSIM, and evaluated block count.
 */
function computeSSIM( rgbaA, rgbaB, width, height, options = {} ) {

	_validateDimensions( rgbaA, width, height, 'computeSSIM' );
	_validateDimensions( rgbaB, width, height, 'computeSSIM' );

	if ( rgbaA.length !== rgbaB.length ) {

		throw new RangeError( `FrameQualityMetrics.computeSSIM: buffer length mismatch (${ rgbaA.length } vs ${ rgbaB.length }).` );

	}

	const opts = options || {};
	const windowSize = opts.windowSize !== undefined ? opts.windowSize : 8;
	const stride = opts.stride !== undefined ? opts.stride : 4;
	const k1 = opts.k1 !== undefined ? opts.k1 : 0.01;
	const k2 = opts.k2 !== undefined ? opts.k2 : 0.03;
	const L = opts.dynamicRange !== undefined ? opts.dynamicRange : 255;

	if ( ! Number.isInteger( windowSize ) || windowSize < 1 ) {

		throw new RangeError( `FrameQualityMetrics.computeSSIM: windowSize must be a positive integer (received ${ windowSize }).` );

	}

	if ( ! Number.isInteger( stride ) || stride < 1 ) {

		throw new RangeError( `FrameQualityMetrics.computeSSIM: stride must be a positive integer (received ${ stride }).` );

	}

	const wasmSsim = wasmComputeSSIM( rgbaA, rgbaB, width, height, windowSize, stride, k1, k2, L );
	if ( wasmSsim !== null ) return wasmSsim;

	const c1 = ( k1 * L ) * ( k1 * L );
	const c2 = ( k2 * L ) * ( k2 * L );

	const pixelCount = width * height;
	const lumaA = new Float64Array( pixelCount );
	const lumaB = new Float64Array( pixelCount );

	const scaleA = _isFloatBuffer( rgbaA ) ? L : 1.0;
	const scaleB = _isFloatBuffer( rgbaB ) ? L : 1.0;

	let identical = true;

	for ( let p = 0; p < pixelCount; p ++ ) {

		const idx = p * 4;
		const ya = ( REC709_R * rgbaA[ idx ] + REC709_G * rgbaA[ idx + 1 ] + REC709_B * rgbaA[ idx + 2 ] ) * scaleA;
		const yb = ( REC709_R * rgbaB[ idx ] + REC709_G * rgbaB[ idx + 1 ] + REC709_B * rgbaB[ idx + 2 ] ) * scaleB;

		lumaA[ p ] = ya;
		lumaB[ p ] = yb;

		if ( ya !== yb ) identical = false;

	}

	const winW = Math.min( windowSize, width );
	const winH = Math.min( windowSize, height );
	const n = winW * winH;
	const varDenom = n > 1 ? n - 1 : 1;

	const xPositions = [];

	for ( let x = 0; x <= width - winW; x += stride ) {

		xPositions.push( x );

	}

	if ( xPositions.length === 0 || xPositions[ xPositions.length - 1 ] !== width - winW ) {

		xPositions.push( width - winW );

	}

	const yPositions = [];

	for ( let y = 0; y <= height - winH; y += stride ) {

		yPositions.push( y );

	}

	if ( yPositions.length === 0 || yPositions[ yPositions.length - 1 ] !== height - winH ) {

		yPositions.push( height - winH );

	}

	const blocksEvaluated = xPositions.length * yPositions.length;

	if ( identical ) {

		return {
			ssim: 1.0,
			minBlockSSIM: 1.0,
			blocksEvaluated
		};

	}

	let ssimSum = 0;
	let minBlockSSIM = Infinity;

	for ( let yi = 0; yi < yPositions.length; yi ++ ) {

		const by = yPositions[ yi ];

		for ( let xi = 0; xi < xPositions.length; xi ++ ) {

			const bx = xPositions[ xi ];

			// Pass 1: exact block means
			let sumA = 0;
			let sumB = 0;

			for ( let dy = 0; dy < winH; dy ++ ) {

				const rowOff = ( by + dy ) * width + bx;

				for ( let dx = 0; dx < winW; dx ++ ) {

					sumA += lumaA[ rowOff + dx ];
					sumB += lumaB[ rowOff + dx ];

				}

			}

			const muA = sumA / n;
			const muB = sumB / n;

			// Pass 2: centered variances & covariance for numerical precision
			let sumVarA = 0;
			let sumVarB = 0;
			let sumCov = 0;

			for ( let dy = 0; dy < winH; dy ++ ) {

				const rowOff = ( by + dy ) * width + bx;

				for ( let dx = 0; dx < winW; dx ++ ) {

					const da = lumaA[ rowOff + dx ] - muA;
					const db = lumaB[ rowOff + dx ] - muB;
					sumVarA += da * da;
					sumVarB += db * db;
					sumCov += da * db;

				}

			}

			const varA = sumVarA / varDenom;
			const varB = sumVarB / varDenom;
			const covAB = sumCov / varDenom;

			const num = ( 2 * muA * muB + c1 ) * ( 2 * covAB + c2 );
			const den = ( muA * muA + muB * muB + c1 ) * ( varA + varB + c2 );

			let blockSSIM;

			if ( num === den ) {

				blockSSIM = 1.0;

			} else if ( den === 0 ) {

				blockSSIM = 0.0;

			} else {

				blockSSIM = num / den;
				if ( blockSSIM > 1.0 ) blockSSIM = 1.0;
				if ( blockSSIM < - 1.0 ) blockSSIM = - 1.0;

			}

			ssimSum += blockSSIM;
			if ( blockSSIM < minBlockSSIM ) minBlockSSIM = blockSSIM;

		}

	}

	return {
		ssim: ssimSum / blocksEvaluated,
		minBlockSSIM,
		blocksEvaluated
	};

}

/**
 * Generates an amplified RGBA visual difference heatmap between two frames.
 *
 * Color ramp: deep indigo `(18, 16, 56)` = identical -> cyan `(0, 212, 232)` ->
 * yellow `(255, 224, 24)` -> bright red `(255, 32, 32)` = maximum regression.
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaA - First RGBA pixel buffer.
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaB - Second RGBA pixel buffer.
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @param {Object} [options={}] - Heatmap options.
 * @param {number} [options.gain=6.0] - Amplification factor applied to normalized pixel delta.
 * @return {Uint8ClampedArray} Fresh RGBA heatmap buffer of length `width * height * 4`.
 */
function computeDiffHeatmapRGBA( rgbaA, rgbaB, width, height, { gain = 6.0 } = {} ) {

	_validateDimensions( rgbaA, width, height, 'computeDiffHeatmapRGBA' );
	_validateDimensions( rgbaB, width, height, 'computeDiffHeatmapRGBA' );

	if ( rgbaA.length !== rgbaB.length ) {

		throw new RangeError( `FrameQualityMetrics.computeDiffHeatmapRGBA: buffer length mismatch (${ rgbaA.length } vs ${ rgbaB.length }).` );

	}

	if ( typeof gain !== 'number' || ! Number.isFinite( gain ) || gain <= 0 ) {

		throw new RangeError( `FrameQualityMetrics.computeDiffHeatmapRGBA: gain must be a positive finite number (received ${ gain }).` );

	}

	const colours = new Uint8ClampedArray( 1024 );
	for ( let d = 0; d < 256; d ++ ) _writeHeatmapColor( d * ( 1.0 / 255.0 ) * gain, colours, d * 4 );
	const wasmHeatmap = wasmComputeDiffHeatmap( rgbaA, rgbaB, colours );
	if ( wasmHeatmap !== null ) return wasmHeatmap;

	const pixelCount = width * height;
	const out = new Uint8ClampedArray( pixelCount * 4 );
	const isFloat = _isFloatBuffer( rgbaA ) && _isFloatBuffer( rgbaB );
	const invRange = isFloat ? 1.0 : 1.0 / 255.0;

	for ( let p = 0; p < pixelCount; p ++ ) {

		const idx = p * 4;
		const dr = Math.abs( rgbaA[ idx ] - rgbaB[ idx ] ) * invRange;
		const dg = Math.abs( rgbaA[ idx + 1 ] - rgbaB[ idx + 1 ] ) * invRange;
		const db = Math.abs( rgbaA[ idx + 2 ] - rgbaB[ idx + 2 ] ) * invRange;

		const delta = dr > dg ? ( dr > db ? dr : db ) : ( dg > db ? dg : db );
		const t = Number.isFinite( delta ) ? delta * gain : 1.0;

		_writeHeatmapColor( t, out, idx );

	}

	return out;

}

/**
 * Inspects an RGBA framebuffer for blank, blown-out, frozen/flat, or corrupt (`NaN`/`Infinity`)
 * pixel values using single-pass Welford luminance statistics.
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - RGBA pixel buffer.
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @param {Object} [options={}] - Detection threshold overrides.
 * @param {number} [options.blackMeanThreshold=0.01] - Maximum `meanLuma` for all-black detection.
 * @param {number} [options.whiteMeanThreshold=0.99] - Minimum `meanLuma` for all-white detection.
 * @param {number} [options.blankStdThreshold=0.005] - Maximum `stdLuma` for all-black/all-white detection.
 * @param {number} [options.flatStdThreshold=0.003] - Maximum `stdLuma` for flat single-color detection.
 * @param {number} [options.stride=1] - Pixel sampling stride (`>= 1`).
 * @return {{
 *   ok: boolean,
 *   isBlank: boolean,
 *   isAllBlack: boolean,
 *   isAllWhite: boolean,
 *   isFlat: boolean,
 *   hasNonFinite: boolean,
 *   meanLuma: number,
 *   stdLuma: number,
 *   reasons: Array<string>
 * }} Blank/corrupt frame inspection report.
 */
function detectBlankOrCorruptFrame( rgba, width, height, options = {} ) {

	_validateDimensions( rgba, width, height, 'detectBlankOrCorruptFrame' );

	const opts = options || {};
	const blackMeanThreshold = opts.blackMeanThreshold !== undefined ? opts.blackMeanThreshold : 0.01;
	const whiteMeanThreshold = opts.whiteMeanThreshold !== undefined ? opts.whiteMeanThreshold : 0.99;
	const blankStdThreshold = opts.blankStdThreshold !== undefined ? opts.blankStdThreshold : 0.005;
	const flatStdThreshold = opts.flatStdThreshold !== undefined ? opts.flatStdThreshold : 0.003;
	const stride = opts.stride !== undefined ? opts.stride : 1;

	if ( ! Number.isInteger( stride ) || stride < 1 ) {

		throw new RangeError( `FrameQualityMetrics.detectBlankOrCorruptFrame: stride must be a positive integer (received ${ stride }).` );

	}

	const isFloat = _isFloatBuffer( rgba );
	const invScale = isFloat ? 1.0 : 1.0 / 255.0;

	let finiteCount = 0;
	let nonFiniteCount = 0;
	let mean = 0;
	let m2 = 0;
	let wasmMeanLuma = null;
	let wasmStdLuma = null;

	const wasmBlank = wasmDetectBlank( rgba, width, height, stride );

	if ( wasmBlank !== null ) {

		finiteCount = wasmBlank.finiteCount;
		wasmMeanLuma = wasmBlank.meanLuma;
		wasmStdLuma = wasmBlank.stdLuma;

	} else {

		for ( let y = 0; y < height; y += stride ) {

			const rowOff = y * width * 4;

			for ( let x = 0; x < width; x += stride ) {

				const idx = rowOff + x * 4;
				const r = rgba[ idx ];
				const g = rgba[ idx + 1 ];
				const b = rgba[ idx + 2 ];
				const a = rgba[ idx + 3 ];

				if ( ! Number.isFinite( r ) || ! Number.isFinite( g ) || ! Number.isFinite( b ) || ! Number.isFinite( a ) ) {

					nonFiniteCount ++;
					continue;

				}

				const luma = ( REC709_R * r + REC709_G * g + REC709_B * b ) * invScale;

				finiteCount ++;
				const delta = luma - mean;
				mean += delta / finiteCount;
				const delta2 = luma - mean;
				m2 += delta * delta2;

			}

		}

	}

	const hasNonFinite = nonFiniteCount > 0;
	const meanLuma = wasmMeanLuma !== null ? wasmMeanLuma : ( finiteCount > 0 ? mean : NaN );
	const stdLuma = wasmStdLuma !== null ? wasmStdLuma : ( finiteCount > 0 ? Math.sqrt( m2 / finiteCount ) : NaN );

	const isAllBlack = finiteCount > 0 && meanLuma < blackMeanThreshold && stdLuma < blankStdThreshold;
	const isAllWhite = finiteCount > 0 && meanLuma > whiteMeanThreshold && stdLuma < blankStdThreshold;
	const isFlat = finiteCount > 0 && stdLuma < flatStdThreshold;
	const isBlank = isAllBlack || isAllWhite || isFlat;
	const ok = ! hasNonFinite && ! isBlank;

	const reasons = [];

	if ( hasNonFinite ) {

		reasons.push( `Frame contains ${ nonFiniteCount } non-finite (NaN/Infinity) pixel(s).` );

	}

	if ( isAllBlack ) {

		reasons.push( `Frame is all black (meanLuma=${ meanLuma.toFixed( 4 ) }, stdLuma=${ stdLuma.toFixed( 4 ) }).` );

	} else if ( isAllWhite ) {

		reasons.push( `Frame is all white / blown out (meanLuma=${ meanLuma.toFixed( 4 ) }, stdLuma=${ stdLuma.toFixed( 4 ) }).` );

	} else if ( isFlat ) {

		reasons.push( `Frame is flat / single-color (stdLuma=${ stdLuma.toFixed( 4 ) }, meanLuma=${ meanLuma.toFixed( 4 ) }).` );

	}

	return {
		ok,
		isBlank,
		isAllBlack,
		isAllWhite,
		isFlat,
		hasNonFinite,
		meanLuma,
		stdLuma,
		reasons
	};

}

/**
 * Runs a complete studio shot QA audit combining blank/corrupt frame detection,
 * broadcast color grading scopes ({@link analyzeColorScopes}), and optional golden
 * reference regression metrics (`PSNR`, `SSIM`, `MAE`).
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - Candidate RGBA pixel buffer.
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @param {Object} [options={}] - QA audit options and thresholds.
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>|null)} [options.referenceRGBA=null] - Optional golden reference RGBA buffer.
 * @param {number} [options.minPSNR=35] - Minimum passing PSNR in dB when `referenceRGBA` is provided.
 * @param {number} [options.minSSIM=0.95] - Minimum passing SSIM in `[0, 1]` when `referenceRGBA` is provided.
 * @param {number} [options.maxClippedHigh=0.15] - Maximum allowed fraction of highlight-clipped pixels.
 * @param {number} [options.maxCrushedLow=0.35] - Maximum allowed fraction of shadow-crushed pixels.
 * @param {boolean} [options.isLinear=false] - Whether pixel values are linear light (forwarded to color scopes).
 * @param {number} [options.scopeStride=2] - Pixel sampling stride for color scopes.
 * @param {number} [options.ssimStride=4] - Window stride for SSIM evaluation.
 * @param {Object} [options.blankOptions] - Optional overrides forwarded to {@link detectBlankOrCorruptFrame}.
 * @return {{
 *   passed: boolean,
 *   blankCheck: Object,
 *   scopes: Object,
 *   comparison: (Object|null),
 *   warnings: Array<string>,
 *   failures: Array<string>
 * }} Unified shot QA verdict and telemetry.
 */
function evaluateShotQA( rgba, width, height, options = {} ) {

	_validateDimensions( rgba, width, height, 'evaluateShotQA' );

	const opts = options || {};
	const referenceRGBA = opts.referenceRGBA !== undefined ? opts.referenceRGBA : null;
	const minPSNR = opts.minPSNR !== undefined ? opts.minPSNR : 35;
	const minSSIM = opts.minSSIM !== undefined ? opts.minSSIM : 0.95;
	const maxClippedHigh = opts.maxClippedHigh !== undefined ? opts.maxClippedHigh : 0.15;
	const maxCrushedLow = opts.maxCrushedLow !== undefined ? opts.maxCrushedLow : 0.35;
	const isLinear = Boolean( opts.isLinear );
	const scopeStride = opts.scopeStride !== undefined ? opts.scopeStride : 2;
	const ssimStride = opts.ssimStride !== undefined ? opts.ssimStride : 4;

	const warnings = [];
	const failures = [];

	const blankCheck = detectBlankOrCorruptFrame( rgba, width, height, opts.blankOptions );

	if ( ! blankCheck.ok ) {

		for ( let i = 0; i < blankCheck.reasons.length; i ++ ) {

			failures.push( blankCheck.reasons[ i ] );

		}

	}

	const scopes = analyzeColorScopes( rgba, width, height, {
		stride: scopeStride,
		isLinear
	} );

	const clippedHigh = scopes.summary.clippedHighFraction;
	const crushedLow = scopes.summary.crushedLowFraction;
	const dynamicRangeStops = scopes.summary.dynamicRangeStops;
	const meanSaturation = scopes.summary.meanSaturation;

	if ( clippedHigh > maxClippedHigh ) {

		failures.push( `Highlight clipping ${ ( clippedHigh * 100 ).toFixed( 1 ) }% exceeds max ${ ( maxClippedHigh * 100 ).toFixed( 1 ) }%.` );

	} else if ( maxClippedHigh > 0 && clippedHigh > maxClippedHigh * 0.5 ) {

		warnings.push( `Elevated highlight clipping: ${ ( clippedHigh * 100 ).toFixed( 1 ) }% (limit ${ ( maxClippedHigh * 100 ).toFixed( 1 ) }%).` );

	}

	if ( crushedLow > maxCrushedLow ) {

		failures.push( `Shadow crushing ${ ( crushedLow * 100 ).toFixed( 1 ) }% exceeds max ${ ( maxCrushedLow * 100 ).toFixed( 1 ) }%.` );

	} else if ( maxCrushedLow > 0 && crushedLow > maxCrushedLow * 0.5 ) {

		warnings.push( `Elevated shadow crushing: ${ ( crushedLow * 100 ).toFixed( 1 ) }% (limit ${ ( maxCrushedLow * 100 ).toFixed( 1 ) }%).` );

	}

	if ( blankCheck.ok && dynamicRangeStops < 1.5 ) {

		warnings.push( `Low dynamic range: ${ dynamicRangeStops.toFixed( 2 ) } stops.` );

	}

	if ( meanSaturation > 0.75 ) {

		warnings.push( `High mean saturation: ${ ( meanSaturation * 100 ).toFixed( 1 ) }%.` );

	}

	let comparison = null;

	if ( referenceRGBA !== null ) {

		const { mse, psnr, mae, maxAbsDiff, changedPixelFraction } = compareFrames( rgba, referenceRGBA );
		const ssimRes = computeSSIM( rgba, referenceRGBA, width, height, { stride: ssimStride } );

		comparison = {
			mse,
			psnr,
			ssim: ssimRes.ssim,
			minBlockSSIM: ssimRes.minBlockSSIM,
			blocksEvaluated: ssimRes.blocksEvaluated,
			mae,
			maxAbsDiff,
			changedPixelFraction
		};

		if ( Number.isNaN( psnr ) || psnr < minPSNR ) {

			const psnrStr = Number.isFinite( psnr ) ? psnr.toFixed( 2 ) : String( psnr );
			failures.push( `PSNR ${ psnrStr } dB is below minimum ${ minPSNR } dB.` );

		} else if ( Number.isFinite( psnr ) && psnr < minPSNR + 3 ) {

			warnings.push( `PSNR ${ psnr.toFixed( 2 ) } dB is within 3 dB of minimum ${ minPSNR } dB.` );

		}

		if ( Number.isNaN( ssimRes.ssim ) || ssimRes.ssim < minSSIM ) {

			const ssimStr = Number.isFinite( ssimRes.ssim ) ? ssimRes.ssim.toFixed( 4 ) : String( ssimRes.ssim );
			failures.push( `SSIM ${ ssimStr } is below minimum ${ minSSIM }.` );

		} else if ( ssimRes.ssim < minSSIM + 0.01 && ssimRes.ssim < 1.0 ) {

			warnings.push( `SSIM ${ ssimRes.ssim.toFixed( 4 ) } is close to minimum ${ minSSIM }.` );

		}

	}

	return {
		passed: failures.length === 0,
		blankCheck,
		scopes,
		comparison,
		warnings,
		failures
	};

}

export {
	compareFrames,
	computeMSE,
	computePSNR,
	computeSSIM,
	computeMAE,
	computeDiffHeatmapRGBA,
	detectBlankOrCorruptFrame,
	evaluateShotQA
};
