/**
 * Pure-CPU deterministic studio color grading scopes and telemetry visualizer for Rusty3JS.
 *
 * Operates on RGBA `Uint8Array`, `Uint8ClampedArray`, or `Float32Array` framebuffers to
 * compute broadcast-accurate RGB/Luma histograms, Luma Waveforms, RGB Parades, Rec.709
 * Cb/Cr Vectorscopes (including SMPTE skin-tone I-line alignment), unified QA reports,
 * and self-contained dark-studio multi-panel SVG visualizations.
 *
 * @module ColorGradingScopes
 */

import { wasmCountScopes } from '../wasm/RustyWasmCore.js';

const REC709_R = 0.2126;
const REC709_G = 0.7152;
const REC709_B = 0.0722;
const REC709_CB_DIV = 2.0 * ( 1.0 - REC709_B ); // 1.8556
const REC709_CR_DIV = 2.0 * ( 1.0 - REC709_R ); // 1.5748

const SKIN_TONE_I_LINE_DEG = 123.0;
const SKIN_TONE_TOLERANCE_DEG = 18.0;
const RAD_TO_DEG = 180.0 / Math.PI;
const DEG_TO_RAD = Math.PI / 180.0;

const MIN_LINEAR_LUMA = 1e-4;
const LOG_HIST_BINS = 512;
const LOG_HIST_MIN = Math.log2( MIN_LINEAR_LUMA ); // ~ -13.2877
const LOG_HIST_MAX = 10.0;
const LOG_HIST_SPAN = LOG_HIST_MAX - LOG_HIST_MIN;
const FINE_BINS = 128;

let _srgbToLinearLUT = null;

/**
 * Clamps a numeric scalar to `[ min, max ]`.
 *
 * @private
 * @param {number} value - Input scalar.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( value, min, max ) {

	return value < min ? min : ( value > max ? max : value );

}

/**
 * The step of `count` equal ones from 0 to 1 in which a value is. The value may be a hair too low because of rounding.
 *
 * @private
 * @param {number} value - The value.
 * @param {number} count - Number of steps.
 * @return {number} From 0 to `count - 1`.
 */
function _stepOf( value, count ) {

	return _clamp( Math.floor( ( value + 1e-12 ) * count ), 0, count - 1 );

}

/**
 * Escapes XML / SVG special characters safely for text nodes and attributes.
 *
 * @private
 * @param {any} value - Raw string or scalar.
 * @return {string} Escaped XML-safe string.
 */
function _escapeXML( value ) {

	if ( value === undefined || value === null ) return '';

	return String( value )
		.replace( /&/g, '&amp;' )
		.replace( /</g, '&lt;' )
		.replace( />/g, '&gt;' )
		.replace( /"/g, '&quot;' )
		.replace( /'/g, '&#39;' );

}

/**
 * Lazily builds a 256-entry IEC 61966-2-1 sRGB-to-linear lookup table.
 *
 * @private
 * @return {Float32Array} 256-entry linear lookup table.
 */
function _getSRGBToLinearLUT() {

	if ( _srgbToLinearLUT === null ) {

		_srgbToLinearLUT = new Float32Array( 256 );

		for ( let i = 0; i < 256; i ++ ) {

			const c = i / 255;
			_srgbToLinearLUT[ i ] = c <= 0.04045
				? c / 12.92
				: Math.pow( ( c + 0.055 ) / 1.055, 2.4 );

		}

	}

	return _srgbToLinearLUT;

}

/**
 * Converts a normalized sRGB display channel value to linear light.
 *
 * @private
 * @param {number} c - Display channel in `[0, ∞)`.
 * @return {number} Linear light value.
 */
function _srgbToLinear( c ) {

	if ( c <= 0 ) return 0;

	return c <= 0.04045
		? c / 12.92
		: Math.pow( ( c + 0.055 ) / 1.055, 2.4 );

}

/**
 * Converts a non-negative linear channel value to sRGB display signal in `[0, 1]`.
 *
 * @private
 * @param {number} c - Linear channel value.
 * @return {number} Display-encoded channel in `[0, 1]`.
 */
function _linearToSRGB( c ) {

	if ( ! Number.isFinite( c ) || c <= 0 ) return 0;
	if ( c >= 1 ) return 1;

	return c <= 0.0031308
		? c * 12.92
		: 1.055 * Math.pow( c, 1.0 / 2.4 ) - 0.055;

}

/**
 * Validates common RGBA framebuffer inputs and stride parameter.
 *
 * @private
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - RGBA pixel buffer.
 * @param {number} width - Image width in pixels.
 * @param {number} height - Image height in pixels.
 * @param {number} stride - Sampling stride.
 * @param {string} caller - Calling function name for error messages.
 */
function _validateBuffer( rgba, width, height, stride, caller ) {

	if ( ! rgba || typeof rgba.length !== 'number' ) {

		throw new TypeError( `ColorGradingScopes.${ caller }: rgba must be a typed array or array-like RGBA buffer.` );

	}

	if ( ! Number.isInteger( width ) || width <= 0 || ! Number.isInteger( height ) || height <= 0 ) {

		throw new RangeError( `ColorGradingScopes.${ caller }: width and height must be positive integers (received ${ width }x${ height }).` );

	}

	const required = width * height * 4;

	if ( rgba.length < required ) {

		throw new RangeError( `ColorGradingScopes.${ caller }: buffer length (${ rgba.length }) is smaller than ${ width } * ${ height } * 4 (${ required }).` );

	}

	if ( ! Number.isInteger( stride ) || stride < 1 ) {

		throw new RangeError( `ColorGradingScopes.${ caller }: stride must be a positive integer (received ${ stride }).` );

	}

}

/**
 * Decodes display-referred RGB `[0, 1]` and linear RGB `[0, ∞)` from an RGBA buffer offset.
 * Writes directly into caller-owned scratch object `_pixelOut` to avoid per-pixel allocations.
 *
 * @private
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - RGBA pixel buffer.
 * @param {number} idx - Starting byte/float offset `(y * width + x) * 4`.
 * @param {boolean} isFloat - Whether `rgba` is a `Float32Array`.
 * @param {boolean} isLinear - Whether input channels are linear light.
 * @param {?Float32Array} srgbLUT - Precomputed 8-bit sRGB-to-linear LUT.
 * @param {Object} out - Reusable output record `{ rDisp, gDisp, bDisp, rLin, gLin, bLin }`.
 */
function _decodePixel( rgba, idx, isFloat, isLinear, srgbLUT, out ) {

	if ( isFloat ) {

		let r = rgba[ idx ];
		let g = rgba[ idx + 1 ];
		let b = rgba[ idx + 2 ];

		if ( ! Number.isFinite( r ) || r < 0 ) r = 0;
		if ( ! Number.isFinite( g ) || g < 0 ) g = 0;
		if ( ! Number.isFinite( b ) || b < 0 ) b = 0;

		if ( isLinear ) {

			out.rLin = r;
			out.gLin = g;
			out.bLin = b;
			out.rDisp = _linearToSRGB( r );
			out.gDisp = _linearToSRGB( g );
			out.bDisp = _linearToSRGB( b );

		} else {

			out.rDisp = _clamp( r, 0, 1 );
			out.gDisp = _clamp( g, 0, 1 );
			out.bDisp = _clamp( b, 0, 1 );
			out.rLin = _srgbToLinear( out.rDisp );
			out.gLin = _srgbToLinear( out.gDisp );
			out.bLin = _srgbToLinear( out.bDisp );

		}

	} else if ( isLinear ) {

		const r = _clamp( rgba[ idx ], 0, 255 ) / 255;
		const g = _clamp( rgba[ idx + 1 ], 0, 255 ) / 255;
		const b = _clamp( rgba[ idx + 2 ], 0, 255 ) / 255;

		out.rLin = r;
		out.gLin = g;
		out.bLin = b;
		out.rDisp = _linearToSRGB( r );
		out.gDisp = _linearToSRGB( g );
		out.bDisp = _linearToSRGB( b );

	} else {

		const ri = rgba[ idx ] & 255;
		const gi = rgba[ idx + 1 ] & 255;
		const bi = rgba[ idx + 2 ] & 255;

		out.rDisp = ri / 255;
		out.gDisp = gi / 255;
		out.bDisp = bi / 255;
		out.rLin = srgbLUT[ ri ];
		out.gLin = srgbLUT[ gi ];
		out.bLin = srgbLUT[ bi ];

	}

}

/**
 * Computes shortest signed angular distance in degrees between two angles.
 *
 * @private
 * @param {number} a - Angle A in degrees.
 * @param {number} b - Angle B in degrees.
 * @return {number} Unsigned angular difference in `[0, 180]`.
 */
function _angularDiffDeg( a, b ) {

	let diff = ( a - b ) % 360;
	if ( diff > 180 ) diff -= 360;
	if ( diff < - 180 ) diff += 360;

	return Math.abs( diff );

}

/**
 * Computes a quantile from a non-negative integer histogram of length `binCount`
 * spanning `[ minVal, maxVal ]`.
 *
 * @private
 * @param {Uint32Array} counts - Histogram bin counts.
 * @param {number} total - Sum of `counts`.
 * @param {number} q - Quantile fraction in `[0, 1]`.
 * @param {number} minVal - Lower domain bound.
 * @param {number} span - Domain span (`maxVal - minVal`).
 * @return {number} Interpolated quantile value.
 */
function _histogramQuantile( counts, total, q, minVal, span ) {

	if ( total <= 0 ) return minVal;

	const target = q * total;
	const n = counts.length;
	let accum = 0;

	for ( let i = 0; i < n; i ++ ) {

		const c = counts[ i ];
		const next = accum + c;

		if ( next >= target ) {

			const frac = c > 0 ? _clamp( ( target - accum ) / c, 0, 1 ) : 0.5;
			return minVal + ( ( i + frac ) / n ) * span;

		}

		accum = next;

	}

	return minVal + span;

}

/**
 * Makes the result of {@link computeHistogram} from counts.
 *
 * @private
 * @param {Float32Array} rHist - Counts for red; becomes the normalized histogram, like the next three.
 * @param {Float32Array} gHist - Counts for green.
 * @param {Float32Array} bHist - Counts for blue.
 * @param {Float32Array} lumaHist - Counts for luma.
 * @param {Uint32Array} logLumaCounts - Counts for the logarithm of linear luma.
 * @param {number} sampleCount - Number of pixels.
 * @param {number} clippedCount - Clipped ones.
 * @param {number} crushedCount - Crushed ones.
 * @param {number} minLinLuma - Lowest linear luma.
 * @param {number} maxLinLuma - Highest linear luma.
 * @return {Object} The result.
 */
function _finalizeHistogram( rHist, gHist, bHist, lumaHist, logLumaCounts, sampleCount, clippedCount, crushedCount, minLinLuma, maxLinLuma ) {

	const bins = rHist.length;
	const invSamples = sampleCount > 0 ? 1.0 / sampleCount : 0;

	for ( let i = 0; i < bins; i ++ ) {

		rHist[ i ] *= invSamples;
		gHist[ i ] *= invSamples;
		bHist[ i ] *= invSamples;
		lumaHist[ i ] *= invSamples;

	}

	let contrastRatio = 1.0;
	let dynamicRangeStops = 0.0;

	if ( sampleCount > 0 && maxLinLuma - minLinLuma > 1e-7 ) {

		const logP01 = _histogramQuantile( logLumaCounts, sampleCount, 0.01, LOG_HIST_MIN, LOG_HIST_SPAN );
		const logP99 = _histogramQuantile( logLumaCounts, sampleCount, 0.99, LOG_HIST_MIN, LOG_HIST_SPAN );
		const p01 = Math.max( Math.pow( 2, logP01 ), MIN_LINEAR_LUMA );
		const p99 = Math.max( Math.pow( 2, logP99 ), p01 );

		contrastRatio = p99 / p01;
		dynamicRangeStops = Math.log2( contrastRatio );

	}

	return {
		bins,
		sampleCount,
		r: rHist,
		g: gHist,
		b: bHist,
		luma: lumaHist,
		clippedHighFraction: sampleCount > 0 ? clippedCount / sampleCount : 0,
		crushedLowFraction: sampleCount > 0 ? crushedCount / sampleCount : 0,
		contrastRatio,
		dynamicRangeStops
	};

}

/**
 * Computes normalized RGB + Rec.709 luma histograms along with highlight clipping,
 * shadow crushing, linear contrast ratio, and photographic dynamic range in stops.
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - RGBA pixel buffer of length `>= width * height * 4`.
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @param {Object} [options={}] - Histogram configuration.
 * @param {number} [options.bins=64] - Number of histogram bins (`>= 2`).
 * @param {number} [options.stride=2] - Pixel sampling stride (`>= 1`).
 * @param {boolean} [options.isLinear=false] - Whether input channels are linear light (`true`) or sRGB display-encoded (`false`).
 * @return {{
 *   bins: number,
 *   sampleCount: number,
 *   r: Float32Array,
 *   g: Float32Array,
 *   b: Float32Array,
 *   luma: Float32Array,
 *   clippedHighFraction: number,
 *   crushedLowFraction: number,
 *   contrastRatio: number,
 *   dynamicRangeStops: number
 * }} Normalized histogram distributions and clipping/dynamic-range telemetry.
 */
function computeHistogram( rgba, width, height, options = {} ) {

	const opts = options || {};
	const bins = opts.bins !== undefined ? opts.bins : 64;
	const stride = opts.stride !== undefined ? opts.stride : 2;
	const isLinear = Boolean( opts.isLinear );

	_validateBuffer( rgba, width, height, stride, 'computeHistogram' );

	if ( ! Number.isInteger( bins ) || bins < 2 ) {

		throw new RangeError( `ColorGradingScopes.computeHistogram: bins must be an integer >= 2 (received ${ bins }).` );

	}

	const rHist = new Float32Array( bins );
	const gHist = new Float32Array( bins );
	const bHist = new Float32Array( bins );
	const lumaHist = new Float32Array( bins );
	const logLumaCounts = new Uint32Array( LOG_HIST_BINS );

	const isFloat = rgba instanceof Float32Array;
	const srgbLUT = ( ! isFloat && ! isLinear ) ? _getSRGBToLinearLUT() : null;
	const px = { rDisp: 0, gDisp: 0, bDisp: 0, rLin: 0, gLin: 0, bLin: 0 };

	let sampleCount = 0;
	let clippedCount = 0;
	let crushedCount = 0;
	let minLinLuma = Infinity;
	let maxLinLuma = - Infinity;

	const maxLogBinIdx = LOG_HIST_BINS - 1;

	for ( let y = 0; y < height; y += stride ) {

		const rowOff = y * width * 4;

		for ( let x = 0; x < width; x += stride ) {

			_decodePixel( rgba, rowOff + x * 4, isFloat, isLinear, srgbLUT, px );

			const lumaDisp = REC709_R * px.rDisp + REC709_G * px.gDisp + REC709_B * px.bDisp;
			const lumaLin = REC709_R * px.rLin + REC709_G * px.gLin + REC709_B * px.bLin;

			const ri = _stepOf( px.rDisp, bins );
			const gi = _stepOf( px.gDisp, bins );
			const bi = _stepOf( px.bDisp, bins );
			const yi = _stepOf( lumaDisp, bins );

			rHist[ ri ] += 1;
			gHist[ gi ] += 1;
			bHist[ bi ] += 1;
			lumaHist[ yi ] += 1;

			const maxDisp = Math.max( px.rDisp, px.gDisp, px.bDisp );

			if ( maxDisp >= 0.99 ) clippedCount ++;
			if ( maxDisp <= 0.01 ) crushedCount ++;

			if ( lumaLin < minLinLuma ) minLinLuma = lumaLin;
			if ( lumaLin > maxLinLuma ) maxLinLuma = lumaLin;

			const logL = Math.log2( lumaLin > MIN_LINEAR_LUMA ? lumaLin : MIN_LINEAR_LUMA );
			const logBin = Math.min( maxLogBinIdx, Math.max( 0, Math.floor( ( ( logL - LOG_HIST_MIN ) / LOG_HIST_SPAN ) * LOG_HIST_BINS ) ) );
			logLumaCounts[ logBin ] ++;

			sampleCount ++;

		}

	}

	return _finalizeHistogram( rHist, gHist, bHist, lumaHist, logLumaCounts, sampleCount, clippedCount, crushedCount, minLinLuma, maxLinLuma );

}

/**
 * Builds normalized 2D waveform grid and per-column `{ min, median, max }` summary
 * from raw per-column bin counts and range trackers.
 *
 * @private
 * @param {Uint32Array} gridCounts - Raw `(rows * columns)` counts.
 * @param {Uint32Array} fineCounts - Raw `(columns * FINE_BINS)` counts for accurate medians.
 * @param {Uint32Array} colTotals - Total samples per column.
 * @param {Float32Array} colMin - Minimum value per column.
 * @param {Float32Array} colMax - Maximum value per column.
 * @param {number} columns - Column count.
 * @param {number} rows - Row count.
 * @return {{ columns: number, rows: number, grid: Float32Array, columnStats: Array<{ min: number, median: number, max: number }> }} Finalized waveform object.
 */
function _finalizeWaveformChannel( gridCounts, fineCounts, colTotals, colMin, colMax, columns, rows ) {

	const grid = new Float32Array( rows * columns );
	const columnStats = new Array( columns );

	for ( let c = 0; c < columns; c ++ ) {

		const total = colTotals[ c ];

		if ( total === 0 ) {

			columnStats[ c ] = { min: 0, median: 0, max: 0 };
			continue;

		}

		let peak = 0;

		for ( let r = 0; r < rows; r ++ ) {

			const count = gridCounts[ r * columns + c ];
			if ( count > peak ) peak = count;

		}

		if ( peak > 0 ) {

			const invPeak = 1.0 / peak;

			for ( let r = 0; r < rows; r ++ ) {

				const idx = r * columns + c;
				grid[ idx ] = gridCounts[ idx ] * invPeak;

			}

		}

		const cMin = colMin[ c ];
		const cMax = colMax[ c ];
		let median;

		if ( cMax - cMin <= 1e-6 ) {

			median = cMin;

		} else {

			const fineSlice = fineCounts.subarray( c * FINE_BINS, ( c + 1 ) * FINE_BINS );
			median = _clamp( _histogramQuantile( fineSlice, total, 0.5, 0.0, 1.0 ), cMin, cMax );

		}

		columnStats[ c ] = {
			min: cMin,
			median,
			max: cMax
		};

	}

	return {
		columns,
		rows,
		grid,
		columnStats
	};

}

/**
 * Computes a normalized 2D Rec.709 Luma Waveform density grid (`row = 0` is 0 IRE black,
 * `row = rows - 1` is 100 IRE white) plus per-column `{ min, median, max }` statistics.
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - RGBA pixel buffer.
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @param {Object} [options={}] - Waveform configuration.
 * @param {number} [options.columns=64] - Horizontal waveform resolution (`>= 1`).
 * @param {number} [options.rows=32] - Vertical IRE resolution (`>= 2`).
 * @param {number} [options.stride=2] - Pixel sampling stride (`>= 1`).
 * @param {boolean} [options.isLinear=false] - Whether input channels are linear light.
 * @return {{
 *   columns: number,
 *   rows: number,
 *   grid: Float32Array,
 *   columnStats: Array<{ min: number, median: number, max: number }>
 * }} Normalized luma waveform grid and per-column envelope statistics.
 */
function computeWaveform( rgba, width, height, options = {} ) {

	const opts = options || {};
	const columns = opts.columns !== undefined ? opts.columns : 64;
	const rows = opts.rows !== undefined ? opts.rows : 32;
	const stride = opts.stride !== undefined ? opts.stride : 2;
	const isLinear = Boolean( opts.isLinear );

	_validateBuffer( rgba, width, height, stride, 'computeWaveform' );

	if ( ! Number.isInteger( columns ) || columns < 1 || ! Number.isInteger( rows ) || rows < 2 ) {

		throw new RangeError( `ColorGradingScopes.computeWaveform: columns must be >= 1 and rows >= 2 (received ${ columns }x${ rows }).` );

	}

	const gridCounts = new Uint32Array( rows * columns );
	const fineCounts = new Uint32Array( columns * FINE_BINS );
	const colTotals = new Uint32Array( columns );
	const colMin = new Float32Array( columns ).fill( Infinity );
	const colMax = new Float32Array( columns ).fill( - Infinity );

	const isFloat = rgba instanceof Float32Array;
	const srgbLUT = ( ! isFloat && ! isLinear ) ? _getSRGBToLinearLUT() : null;
	const px = { rDisp: 0, gDisp: 0, bDisp: 0, rLin: 0, gLin: 0, bLin: 0 };

	// Cap horizontal step so no waveform column is skipped when columns approaches width
	const stepX = Math.max( 1, Math.min( stride, Math.floor( width / columns ) || 1 ) );
	const maxColIdx = columns - 1;

	for ( let y = 0; y < height; y += stride ) {

		const rowOff = y * width * 4;

		for ( let x = 0; x < width; x += stepX ) {

			_decodePixel( rgba, rowOff + x * 4, isFloat, isLinear, srgbLUT, px );

			const luma = _clamp( REC709_R * px.rDisp + REC709_G * px.gDisp + REC709_B * px.bDisp, 0, 1 );
			const col = Math.min( maxColIdx, Math.floor( ( x / width ) * columns ) );
			const row = _stepOf( luma, rows );
			const fine = _stepOf( luma, FINE_BINS );

			gridCounts[ row * columns + col ] ++;
			fineCounts[ col * FINE_BINS + fine ] ++;
			colTotals[ col ] ++;

			if ( luma < colMin[ col ] ) colMin[ col ] = luma;
			if ( luma > colMax[ col ] ) colMax[ col ] = luma;

		}

	}

	return _finalizeWaveformChannel( gridCounts, fineCounts, colTotals, colMin, colMax, columns, rows );

}

/**
 * Computes separate Red, Green, and Blue waveform parade grids in a single pass.
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - RGBA pixel buffer.
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @param {Object} [options={}] - RGB parade configuration.
 * @param {number} [options.columns=48] - Horizontal columns per channel (`>= 1`).
 * @param {number} [options.rows=32] - Vertical intensity rows per channel (`>= 2`).
 * @param {number} [options.stride=2] - Pixel sampling stride (`>= 1`).
 * @param {boolean} [options.isLinear=false] - Whether input channels are linear light.
 * @return {{
 *   columns: number,
 *   rows: number,
 *   r: { columns: number, rows: number, grid: Float32Array, columnStats: Array<{ min: number, median: number, max: number }> },
 *   g: { columns: number, rows: number, grid: Float32Array, columnStats: Array<{ min: number, median: number, max: number }> },
 *   b: { columns: number, rows: number, grid: Float32Array, columnStats: Array<{ min: number, median: number, max: number }> }
 * }} Per-channel `{ r, g, b }` normalized waveform parade grids.
 */
function computeRGBParade( rgba, width, height, options = {} ) {

	const opts = options || {};
	const columns = opts.columns !== undefined ? opts.columns : 48;
	const rows = opts.rows !== undefined ? opts.rows : 32;
	const stride = opts.stride !== undefined ? opts.stride : 2;
	const isLinear = Boolean( opts.isLinear );

	_validateBuffer( rgba, width, height, stride, 'computeRGBParade' );

	if ( ! Number.isInteger( columns ) || columns < 1 || ! Number.isInteger( rows ) || rows < 2 ) {

		throw new RangeError( `ColorGradingScopes.computeRGBParade: columns must be >= 1 and rows >= 2 (received ${ columns }x${ rows }).` );

	}

	const gridR = new Uint32Array( rows * columns );
	const gridG = new Uint32Array( rows * columns );
	const gridB = new Uint32Array( rows * columns );
	const fineR = new Uint32Array( columns * FINE_BINS );
	const fineG = new Uint32Array( columns * FINE_BINS );
	const fineB = new Uint32Array( columns * FINE_BINS );

	const colTotals = new Uint32Array( columns );
	const minR = new Float32Array( columns ).fill( Infinity );
	const maxR = new Float32Array( columns ).fill( - Infinity );
	const minG = new Float32Array( columns ).fill( Infinity );
	const maxG = new Float32Array( columns ).fill( - Infinity );
	const minB = new Float32Array( columns ).fill( Infinity );
	const maxB = new Float32Array( columns ).fill( - Infinity );

	const isFloat = rgba instanceof Float32Array;
	const srgbLUT = ( ! isFloat && ! isLinear ) ? _getSRGBToLinearLUT() : null;
	const px = { rDisp: 0, gDisp: 0, bDisp: 0, rLin: 0, gLin: 0, bLin: 0 };

	const stepX = Math.max( 1, Math.min( stride, Math.floor( width / columns ) || 1 ) );
	const maxColIdx = columns - 1;

	for ( let y = 0; y < height; y += stride ) {

		const rowOff = y * width * 4;

		for ( let x = 0; x < width; x += stepX ) {

			_decodePixel( rgba, rowOff + x * 4, isFloat, isLinear, srgbLUT, px );

			const col = Math.min( maxColIdx, Math.floor( ( x / width ) * columns ) );
			const rVal = px.rDisp;
			const gVal = px.gDisp;
			const bVal = px.bDisp;

			gridR[ _stepOf( rVal, rows ) * columns + col ] ++;
			gridG[ _stepOf( gVal, rows ) * columns + col ] ++;
			gridB[ _stepOf( bVal, rows ) * columns + col ] ++;

			fineR[ col * FINE_BINS + _stepOf( rVal, FINE_BINS ) ] ++;
			fineG[ col * FINE_BINS + _stepOf( gVal, FINE_BINS ) ] ++;
			fineB[ col * FINE_BINS + _stepOf( bVal, FINE_BINS ) ] ++;

			colTotals[ col ] ++;

			if ( rVal < minR[ col ] ) minR[ col ] = rVal;
			if ( rVal > maxR[ col ] ) maxR[ col ] = rVal;
			if ( gVal < minG[ col ] ) minG[ col ] = gVal;
			if ( gVal > maxG[ col ] ) maxG[ col ] = gVal;
			if ( bVal < minB[ col ] ) minB[ col ] = bVal;
			if ( bVal > maxB[ col ] ) maxB[ col ] = bVal;

		}

	}

	return {
		columns,
		rows,
		r: _finalizeWaveformChannel( gridR, fineR, colTotals, minR, maxR, columns, rows ),
		g: _finalizeWaveformChannel( gridG, fineG, colTotals, minG, maxG, columns, rows ),
		b: _finalizeWaveformChannel( gridB, fineB, colTotals, minB, maxB, columns, rows )
	};

}

/**
 * Makes the result of {@link computeVectorscope} from counts.
 *
 * @private
 * @param {Uint32Array} rawGrid - Counts for each cell.
 * @param {number} size - Width and height of the grid.
 * @param {number} sampleCount - Number of pixels.
 * @param {number} satSum - Sum of their saturation.
 * @param {number} maxSaturation - Highest saturation.
 * @param {number} warmChromaCount - Number of warm pixels.
 * @param {number} skinAlignedCount - Those of them near the skin-tone line.
 * @return {Object} The result.
 */
function _finalizeVectorscope( rawGrid, size, sampleCount, satSum, maxSaturation, warmChromaCount, skinAlignedCount ) {

	let peakCell = 0;
	for ( const count of rawGrid ) if ( count > peakCell ) peakCell = count;

	const grid = new Float32Array( size * size );

	if ( peakCell > 0 ) {

		const invPeak = 1.0 / peakCell;

		for ( let i = 0; i < grid.length; i ++ ) {

			grid[ i ] = rawGrid[ i ] * invPeak;

		}

	}

	return {
		size,
		grid,
		meanSaturation: sampleCount > 0 ? satSum / sampleCount : 0,
		maxSaturation,
		skinToneLineAlignment: warmChromaCount > 0 ? skinAlignedCount / warmChromaCount : 0,
		warmChromaCount,
		sampleCount,
		iLineAngleDeg: SKIN_TONE_I_LINE_DEG
	};

}

/**
 * Computes a Rec.709 Cb/Cr Vectorscope chroma scatter grid (`size x size`), saturation
 * telemetry, and skin-tone I-line alignment (fraction of mid-luma warm chroma pixels
 * aligned within `±18°` of the `123°` Rec.709 skin-tone I-line).
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - RGBA pixel buffer.
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @param {Object} [options={}] - Vectorscope configuration.
 * @param {number} [options.size=48] - Square scatter grid dimension (`>= 8`).
 * @param {number} [options.stride=2] - Pixel sampling stride (`>= 1`).
 * @param {boolean} [options.isLinear=false] - Whether input channels are linear light.
 * @return {{
 *   size: number,
 *   grid: Float32Array,
 *   meanSaturation: number,
 *   maxSaturation: number,
 *   skinToneLineAlignment: number,
 *   warmChromaCount: number,
 *   sampleCount: number,
 *   iLineAngleDeg: number
 * }} Rec.709 vectorscope grid and chroma telemetry.
 */
function computeVectorscope( rgba, width, height, options = {} ) {

	const opts = options || {};
	const size = opts.size !== undefined ? opts.size : 48;
	const stride = opts.stride !== undefined ? opts.stride : 2;
	const isLinear = Boolean( opts.isLinear );

	_validateBuffer( rgba, width, height, stride, 'computeVectorscope' );

	if ( ! Number.isInteger( size ) || size < 8 ) {

		throw new RangeError( `ColorGradingScopes.computeVectorscope: size must be an integer >= 8 (received ${ size }).` );

	}

	const rawGrid = new Uint32Array( size * size );
	const isFloat = rgba instanceof Float32Array;
	const srgbLUT = ( ! isFloat && ! isLinear ) ? _getSRGBToLinearLUT() : null;
	const px = { rDisp: 0, gDisp: 0, bDisp: 0, rLin: 0, gLin: 0, bLin: 0 };

	let sampleCount = 0;
	let satSum = 0;
	let maxSaturation = 0;
	let warmChromaCount = 0;
	let skinAlignedCount = 0;

	for ( let y = 0; y < height; y += stride ) {

		const rowOff = y * width * 4;

		for ( let x = 0; x < width; x += stride ) {

			_decodePixel( rgba, rowOff + x * 4, isFloat, isLinear, srgbLUT, px );

			const luma = REC709_R * px.rDisp + REC709_G * px.gDisp + REC709_B * px.bDisp;
			const cb = ( px.bDisp - luma ) / REC709_CB_DIV; // [-0.5, +0.5]
			const cr = ( px.rDisp - luma ) / REC709_CR_DIV; // [-0.5, +0.5]

			const chroma = Math.hypot( cb, cr );
			const sat = _clamp( chroma * 2.0, 0, 1 );

			satSum += sat;
			if ( sat > maxSaturation ) maxSaturation = sat;

			// Plot onto Cb (X) x Cr (Y) grid: row 0 = -0.5 bottom, row size-1 = +0.5 top
			const gx = _stepOf( cb + 0.5, size );
			const gy = _stepOf( cr + 0.5, size );
			rawGrid[ gy * size + gx ] ++;

			// Mid-luma warm chroma pixels evaluated against Rec.709 skin-tone I-line (123 deg ± 18 deg)
			if ( luma >= 0.15 && luma <= 0.85 && chroma >= 0.03 && cr > 0 && cb <= 0.05 ) {

				warmChromaCount ++;
				const angleDeg = Math.atan2( cr, cb ) * RAD_TO_DEG;

				if ( _angularDiffDeg( angleDeg, SKIN_TONE_I_LINE_DEG ) <= SKIN_TONE_TOLERANCE_DEG ) {

					skinAlignedCount ++;

				}

			}

			sampleCount ++;

		}

	}

	return _finalizeVectorscope( rawGrid, size, sampleCount, satSum, maxSaturation, warmChromaCount, skinAlignedCount );

}

/**
 * Makes a waveform from how often each of `steps` levels occurs in each column.
 *
 * @private
 * @param {Uint32Array} counts - `steps` counts for each column.
 * @param {number} steps - Number of levels.
 * @param {function(number,number):number} levelOf - The step that a level belongs to, of a number of them.
 * @param {function(number,number,number):Array<number>} rangeOf - Lowest and highest value of a column, given its number and its lowest and highest level.
 * @param {number} columns - Column count.
 * @param {number} rows - Row count.
 * @param {number} [offset=0] - Where the counts of the first column start.
 * @param {number} [distance=steps] - From one column to the next.
 * @return {Object} The waveform.
 */
function _waveformOfCounts( counts, steps, levelOf, rangeOf, columns, rows, offset = 0, distance = steps ) {

	const gridCounts = new Uint32Array( rows * columns ), fineCounts = new Uint32Array( columns * FINE_BINS );
	const colTotals = new Uint32Array( columns ), colMin = new Float32Array( columns ), colMax = new Float32Array( columns );
	const rowOf = new Uint32Array( steps ), fineOf = new Uint32Array( steps );

	for ( let i = 0; i < steps; i ++ ) {

		rowOf[ i ] = levelOf( i, rows );
		fineOf[ i ] = levelOf( i, FINE_BINS );

	}

	for ( let c = 0; c < columns; c ++ ) {

		let lowest = - 1, highest = 0;

		for ( let i = 0; i < steps; i ++ ) {

			const count = counts[ offset + c * distance + i ];
			if ( count === 0 ) continue;

			gridCounts[ rowOf[ i ] * columns + c ] += count;
			fineCounts[ c * FINE_BINS + fineOf[ i ] ] += count;
			colTotals[ c ] += count;
			if ( lowest < 0 ) lowest = i;
			highest = i;

		}

		if ( lowest >= 0 ) [ colMin[ c ], colMax[ c ] ] = rangeOf( c, lowest, highest );

	}

	return _finalizeWaveformChannel( gridCounts, fineCounts, colTotals, colMin, colMax, columns, rows );

}

/**
 * Computes all four scopes of a frame of bytes with the Schrimp kernel.
 *
 * @private
 * @param {(Uint8Array|Uint8ClampedArray)} rgba - RGBA pixel buffer.
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @param {Object} settings - `{ stride, isLinear, bins, wfCols, wfRows, pCols, pRows, vecSize }`.
 * @return {?{ histogram: Object, waveform: Object, rgbParade: Object, vectorscope: Object }} The scopes, or `null` when JavaScript must compute them.
 */
function _countedScopes( rgba, width, height, { stride, isLinear, bins, wfCols, wfRows, pCols, pRows, vecSize } ) {

	const shown = new Float64Array( 256 ), light = new Float32Array( 768 );

	for ( let i = 0; i < 256; i ++ ) {

		shown[ i ] = isLinear ? _linearToSRGB( i / 255 ) : i / 255;
		const linear = isLinear ? i / 255 : _srgbToLinear( i / 255 );
		light[ i ] = REC709_R * linear;
		light[ 256 + i ] = REC709_G * linear;
		light[ 512 + i ] = REC709_B * linear;

	}

	// So many that both a row and one of the fine bins are some of them
	let waveBins = FINE_BINS;
	while ( waveBins % wfRows !== 0 ) waveBins += FINE_BINS;

	const counts = wasmCountScopes( rgba, width, height, { stride, bins, columns: wfCols, waveBins, paradeColumns: pCols, size: vecSize, shown: new Float32Array( shown.map( ( v ) => v * 255 ) ), light, isLinear } );
	if ( counts === null ) return null;

	const { bytes, parade, waves, ranges, levels, cells, stops } = counts;
	const [ chromaSum, maxChroma, clipped, crushed, warm, skin, minLight, maxLight ] = counts.sums;
	const sampleCount = Math.ceil( width / stride ) * Math.ceil( height / stride );

	const channels = [ 0, 256, 512 ].map( ( first ) => {

		const histogram = new Float32Array( bins );
		for ( let i = 0; i < 256; i ++ ) histogram[ _stepOf( shown[ i ], bins ) ] += bytes[ first + i ];
		const waveform = _waveformOfCounts( parade, 256, ( i, count ) => _stepOf( shown[ i ], count ), ( c, low, high ) => [ shown[ low ], shown[ high ] ], pCols, pRows, first, 768 );
		return { histogram, waveform };

	} );

	const [ r, g, b ] = channels;

	return {
		histogram: _finalizeHistogram( r.histogram, g.histogram, b.histogram, new Float32Array( levels ), stops, sampleCount, clipped, crushed, minLight, maxLight ),
		waveform: _waveformOfCounts( waves, waveBins, ( i, count ) => Math.floor( i / ( waveBins / count ) ), ( c ) => [ Math.min( 1, ranges[ 2 * c ] / 255 ), Math.min( 1, ranges[ 2 * c + 1 ] / 255 ) ], wfCols, wfRows ),
		rgbParade: { columns: pCols, rows: pRows, r: r.waveform, g: g.waveform, b: b.waveform },
		vectorscope: _finalizeVectorscope( cells, vecSize, sampleCount, chromaSum / 127.5, maxChroma / 127.5, warm, skin )
	};

}

/**
 * Runs all four colorist scopes (Histogram, Luma Waveform, RGB Parade, and Rec.709 Vectorscope)
 * and combines them into a compact studio QA telemetry report.
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - RGBA pixel buffer.
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @param {Object} [options={}] - Combined scope configuration.
 * @param {number} [options.bins=64] - Histogram bin count.
 * @param {number} [options.waveformColumns=64] - Luma waveform horizontal columns.
 * @param {number} [options.waveformRows=32] - Luma waveform vertical rows.
 * @param {number} [options.paradeColumns=48] - RGB parade horizontal columns per channel.
 * @param {number} [options.paradeRows=32] - RGB parade vertical rows per channel.
 * @param {number} [options.vectorscopeSize=48] - Vectorscope square grid dimension.
 * @param {number} [options.stride=2] - Pixel sampling stride across all scopes.
 * @param {boolean} [options.isLinear=false] - Whether input channels are linear light.
 * @return {{
 *   width: number,
 *   height: number,
 *   isLinear: boolean,
 *   histogram: Object,
 *   waveform: Object,
 *   rgbParade: Object,
 *   vectorscope: Object,
 *   summary: {
 *     clippedHighFraction: number,
 *     crushedLowFraction: number,
 *     contrastRatio: number,
 *     dynamicRangeStops: number,
 *     meanSaturation: number,
 *     maxSaturation: number,
 *     skinToneLineAlignment: number
 *   }
 * }} Unified studio color grading QA report.
 */
function analyzeColorScopes( rgba, width, height, options = {} ) {

	const opts = options || {};
	const stride = opts.stride !== undefined ? opts.stride : 2;
	const isLinear = Boolean( opts.isLinear );
	const bins = opts.bins !== undefined ? opts.bins : 64;
	const wfCols = opts.waveformColumns !== undefined ? opts.waveformColumns : ( opts.columns !== undefined ? opts.columns : 64 );
	const wfRows = opts.waveformRows !== undefined ? opts.waveformRows : ( opts.rows !== undefined ? opts.rows : 32 );
	const pCols = opts.paradeColumns !== undefined ? opts.paradeColumns : 48;
	const pRows = opts.paradeRows !== undefined ? opts.paradeRows : 32;
	const vecSize = opts.vectorscopeSize !== undefined ? opts.vectorscopeSize : ( opts.size !== undefined ? opts.size : 48 );

	const valid = Number.isInteger( width ) && width > 0 &&
		Number.isInteger( height ) && height > 0 &&
		Number.isInteger( stride ) && stride >= 1 &&
		rgba && typeof rgba.length === 'number' && rgba.length >= width * height * 4 &&
		Number.isInteger( bins ) && bins >= 2 &&
		Number.isInteger( wfCols ) && wfCols >= 1 && Number.isInteger( wfRows ) && wfRows >= 2 &&
		Number.isInteger( pCols ) && pCols >= 1 && Number.isInteger( pRows ) && pRows >= 2 &&
		Number.isInteger( vecSize ) && vecSize >= 8;

	const { histogram, waveform, rgbParade, vectorscope } = ( valid && _countedScopes( rgba, width, height, { stride, isLinear, bins, wfCols, wfRows, pCols, pRows, vecSize } ) ) || {
		histogram: computeHistogram( rgba, width, height, { bins, stride, isLinear } ),
		waveform: computeWaveform( rgba, width, height, { columns: wfCols, rows: wfRows, stride, isLinear } ),
		rgbParade: computeRGBParade( rgba, width, height, { columns: pCols, rows: pRows, stride, isLinear } ),
		vectorscope: computeVectorscope( rgba, width, height, { size: vecSize, stride, isLinear } )
	};

	return {
		width,
		height,
		isLinear,
		histogram,
		waveform,
		rgbParade,
		vectorscope,
		summary: {
			clippedHighFraction: histogram.clippedHighFraction,
			crushedLowFraction: histogram.crushedLowFraction,
			contrastRatio: histogram.contrastRatio,
			dynamicRangeStops: histogram.dynamicRangeStops,
			meanSaturation: vectorscope.meanSaturation,
			maxSaturation: vectorscope.maxSaturation,
			skinToneLineAlignment: vectorscope.skinToneLineAlignment
		}
	};

}

/**
 * Converts a Rec.709 `(Cb, Cr)` offset at mid-luma into a vivid display hex color
 * for vectorscope scatter cells.
 *
 * @private
 * @param {number} cb - Cb coordinate in `[-0.5, +0.5]`.
 * @param {number} cr - Cr coordinate in `[-0.5, +0.5]`.
 * @return {string} CSS `rgb(...)` color string.
 */
function _cbCrToRGBColor( cb, cr ) {

	const y = 0.65;
	const r = _clamp( y + REC709_CR_DIV * cr, 0, 1 );
	const b = _clamp( y + REC709_CB_DIV * cb, 0, 1 );
	const g = _clamp( ( y - REC709_R * r - REC709_B * b ) / REC709_G, 0, 1 );

	return `rgb(${ Math.round( r * 255 ) },${ Math.round( g * 255 ) },${ Math.round( b * 255 ) })`;

}

/**
 * Renders an SVG waveform trace panel (density cells + median envelope polyline) into `parts`.
 *
 * @private
 * @param {Array<string>} parts - SVG fragment buffer.
 * @param {Object} wf - Waveform object `{ columns, rows, grid, columnStats }`.
 * @param {number} x0 - Plot origin X.
 * @param {number} y0 - Plot origin Y.
 * @param {number} w - Plot width.
 * @param {number} h - Plot height.
 * @param {string} fillColor - Base phosphor fill color.
 * @param {string} lineColor - Median trace stroke color.
 */
function _renderWaveformIntoSVG( parts, wf, x0, y0, w, h, fillColor, lineColor ) {

	if ( ! wf || ! wf.grid || ! wf.columns || ! wf.rows ) return;

	const cols = wf.columns;
	const rows = wf.rows;
	const cellW = w / cols;
	const cellH = h / rows;

	for ( let r = 0; r < rows; r ++ ) {

		// Row 0 = bottom (0 IRE), row rows-1 = top (100 IRE)
		const py = y0 + ( rows - 1 - r ) * cellH;

		for ( let c = 0; c < cols; c ++ ) {

			const density = wf.grid[ r * cols + c ];

			if ( density > 0.02 ) {

				const alpha = _clamp( 0.16 + Math.sqrt( density ) * 0.84, 0.12, 0.96 );
				const px = x0 + c * cellW;
				parts.push(
					`<rect x="${ px.toFixed( 2 ) }" y="${ py.toFixed( 2 ) }" width="${ ( cellW + 0.35 ).toFixed( 2 ) }" height="${ ( cellH + 0.35 ).toFixed( 2 ) }" fill="${ fillColor }" fill-opacity="${ alpha.toFixed( 2 ) }"/>`
				);

			}

		}

	}

	if ( Array.isArray( wf.columnStats ) && wf.columnStats.length === cols ) {

		const pts = [];

		for ( let c = 0; c < cols; c ++ ) {

			const st = wf.columnStats[ c ];
			const px = x0 + ( c + 0.5 ) * cellW;
			const py = y0 + ( 1.0 - _clamp( st.median, 0, 1 ) ) * h;
			pts.push( `${ px.toFixed( 2 ) },${ py.toFixed( 2 ) }` );

		}

		parts.push(
			`<polyline points="${ pts.join( ' ' ) }" fill="none" stroke="${ lineColor }" stroke-width="1.25" stroke-opacity="0.9"/>`
		);

	}

}

/**
 * Renders a self-contained dark-studio multi-panel SVG visualization containing:
 * - **Luma Waveform** (0–100 IRE graticule, phosphor trace, median envelope)
 * - **RGB Parade** (separate Red, Green, Blue channel waveforms)
 * - **Rec.709 Vectorscope** (Cb/Cr scatter, 6 color target boxes, `123°` skin-tone I-line crosshair & `±18°` guide)
 * - **RGB + Luma Histogram** with Clipping / Crushing / Dynamic Range / Contrast Ratio HUD stats
 *
 * @param {Object} scopes - Output from {@link analyzeColorScopes} (or object with `{ histogram, waveform, rgbParade, vectorscope }`).
 * @param {Object} [options={}] - SVG presentation options.
 * @param {number} [options.width=960] - SVG viewport width in pixels.
 * @param {number} [options.height=540] - SVG viewport height in pixels.
 * @param {string} [options.title='STUDIO COLOR SCOPES'] - Header title text.
 * @return {string} Valid standalone SVG document string.
 */
function generateScopesSVG( scopes, options = {} ) {

	if ( ! scopes || typeof scopes !== 'object' ) {

		throw new TypeError( 'ColorGradingScopes.generateScopesSVG: scopes must be an object returned by analyzeColorScopes().' );

	}

	const opts = options || {};
	const svgW = typeof opts.width === 'number' && Number.isFinite( opts.width ) && opts.width >= 320 ? Math.round( opts.width ) : 960;
	const svgH = typeof opts.height === 'number' && Number.isFinite( opts.height ) && opts.height >= 240 ? Math.round( opts.height ) : 540;
	const title = opts.title !== undefined ? String( opts.title ) : 'STUDIO COLOR SCOPES';
	const safeTitle = _escapeXML( title );

	const hist = scopes.histogram || null;
	const wf = scopes.waveform || null;
	const parade = scopes.rgbParade || null;
	const vec = scopes.vectorscope || null;

	const clipPct = hist ? ( hist.clippedHighFraction * 100 ).toFixed( 1 ) : '0.0';
	const crushPct = hist ? ( hist.crushedLowFraction * 100 ).toFixed( 1 ) : '0.0';
	const drStops = hist ? hist.dynamicRangeStops.toFixed( 2 ) : '0.00';
	const contrast = hist ? hist.contrastRatio.toFixed( 1 ) : '1.0';
	const meanSatPct = vec ? ( vec.meanSaturation * 100 ).toFixed( 1 ) : '0.0';
	const skinPct = vec ? ( vec.skinToneLineAlignment * 100 ).toFixed( 0 ) : '0';

	const pad = 14;
	const headerH = 42;
	const gap = 12;
	const panelW = ( svgW - pad * 2 - gap ) * 0.5;
	const panelH = ( svgH - headerH - pad * 2 - gap ) * 0.5;

	const xLeft = pad;
	const xRight = pad + panelW + gap;
	const yTop = headerH + pad;
	const yBot = headerH + pad + panelH + gap;

	const parts = [];

	parts.push(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${ svgW } ${ svgH }" width="${ svgW }" height="${ svgH }" role="img" aria-label="${ safeTitle }">`
	);
	parts.push(
		'<defs>' +
		'<style>' +
		'.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;}' +
		'.title{font-size:13px;font-weight:700;letter-spacing:1.2px;fill:#e8eef8;}' +
		'.panel-title{font-size:10.5px;font-weight:700;letter-spacing:0.9px;fill:#9db0cc;}' +
		'.axis{font-size:8.5px;fill:#6b7c96;}' +
		'.stat{font-size:10px;fill:#cbd6e6;}' +
		'.stat-label{font-size:9px;fill:#7b8da8;}' +
		'</style>' +
		'</defs>'
	);

	// Dark studio canvas background & header bar
	parts.push( `<rect x="0" y="0" width="${ svgW }" height="${ svgH }" fill="#0b0d12"/>` );
	parts.push( `<rect x="0" y="0" width="${ svgW }" height="${ headerH }" fill="#121620"/>` );
	parts.push( `<line x1="0" y1="${ headerH }" x2="${ svgW }" y2="${ headerH }" stroke="#242c3d" stroke-width="1"/>` );
	parts.push( `<text x="${ pad }" y="26" class="mono title">${ safeTitle }</text>` );

	const resText = ( typeof scopes.width === 'number' && typeof scopes.height === 'number' )
		? `${ scopes.width }x${ scopes.height }  |  `
		: '';

	const statsLine = `${ resText }DR ${ drStops } EV  |  CR ${ contrast }:1  |  CLIP ${ clipPct }%  |  CRUSH ${ crushPct }%  |  SAT ${ meanSatPct }%  |  SKIN ${ skinPct }%`;
	parts.push(
		`<text x="${ svgW - pad }" y="25" text-anchor="end" class="mono stat">${ _escapeXML( statsLine ) }</text>`
	);

	// Helper to render panel chrome
	const drawPanelFrame = ( px, py, pw, ph, label ) => {

		parts.push( `<rect x="${ px.toFixed( 2 ) }" y="${ py.toFixed( 2 ) }" width="${ pw.toFixed( 2 ) }" height="${ ph.toFixed( 2 ) }" rx="6" fill="#12161f" stroke="#242c3c" stroke-width="1"/>` );
		parts.push( `<text x="${ ( px + 12 ).toFixed( 2 ) }" y="${ ( py + 19 ).toFixed( 2 ) }" class="mono panel-title">${ _escapeXML( label ) }</text>` );

	};

	const drawIREGrid = ( gx, gy, gw, gh ) => {

		const levels = [ 0, 25, 50, 75, 100 ];

		for ( let i = 0; i < levels.length; i ++ ) {

			const ire = levels[ i ];
			const ly = gy + ( 1.0 - ire / 100 ) * gh;
			parts.push( `<line x1="${ gx.toFixed( 2 ) }" y1="${ ly.toFixed( 2 ) }" x2="${ ( gx + gw ).toFixed( 2 ) }" y2="${ ly.toFixed( 2 ) }" stroke="#253044" stroke-width="0.75" stroke-dasharray="${ ire === 0 || ire === 100 ? 'none' : '3,3' }"/>` );
			parts.push( `<text x="${ ( gx - 4 ).toFixed( 2 ) }" y="${ ( ly + 3 ).toFixed( 2 ) }" text-anchor="end" class="mono axis">${ ire }</text>` );

		}

	};

	// 1. Top-Left Panel: Luma Waveform
	drawPanelFrame( xLeft, yTop, panelW, panelH, 'LUMA WAVEFORM (IRE)' );
	{

		const gx = xLeft + 30;
		const gy = yTop + 28;
		const gw = panelW - 42;
		const gh = panelH - 42;
		parts.push( `<rect x="${ gx.toFixed( 2 ) }" y="${ gy.toFixed( 2 ) }" width="${ gw.toFixed( 2 ) }" height="${ gh.toFixed( 2 ) }" fill="#090c11"/>` );
		drawIREGrid( gx, gy, gw, gh );
		_renderWaveformIntoSVG( parts, wf, gx, gy, gw, gh, '#3de09a', '#e6fff4' );

	}

	// 2. Top-Right Panel: RGB Parade
	drawPanelFrame( xRight, yTop, panelW, panelH, 'RGB PARADE' );
	{

		const gx = xRight + 30;
		const gy = yTop + 28;
		const gw = panelW - 42;
		const gh = panelH - 42;
		parts.push( `<rect x="${ gx.toFixed( 2 ) }" y="${ gy.toFixed( 2 ) }" width="${ gw.toFixed( 2 ) }" height="${ gh.toFixed( 2 ) }" fill="#090c11"/>` );
		drawIREGrid( gx, gy, gw, gh );

		const subGap = 6;
		const subW = ( gw - subGap * 2 ) / 3;

		if ( parade ) {

			_renderWaveformIntoSVG( parts, parade.r, gx, gy, subW, gh, '#ff4d5a', '#ffc2c7' );
			_renderWaveformIntoSVG( parts, parade.g, gx + subW + subGap, gy, subW, gh, '#3be07c', '#c9ffdd' );
			_renderWaveformIntoSVG( parts, parade.b, gx + ( subW + subGap ) * 2, gy, subW, gh, '#4aa3ff', '#cde4ff' );

		}

		// Channel separator dividers
		parts.push( `<line x1="${ ( gx + subW + subGap * 0.5 ).toFixed( 2 ) }" y1="${ gy.toFixed( 2 ) }" x2="${ ( gx + subW + subGap * 0.5 ).toFixed( 2 ) }" y2="${ ( gy + gh ).toFixed( 2 ) }" stroke="#253044" stroke-width="0.8"/>` );
		parts.push( `<line x1="${ ( gx + subW * 2 + subGap * 1.5 ).toFixed( 2 ) }" y1="${ gy.toFixed( 2 ) }" x2="${ ( gx + subW * 2 + subGap * 1.5 ).toFixed( 2 ) }" y2="${ ( gy + gh ).toFixed( 2 ) }" stroke="#253044" stroke-width="0.8"/>` );

	}

	// 3. Bottom-Left Panel: Rec.709 Vectorscope with Skin-Tone I-Line Crosshair
	drawPanelFrame( xLeft, yBot, panelW, panelH, 'VECTORSCOPE (REC.709 Cb/Cr + I-LINE)' );
	{

		const cx = xLeft + panelW * 0.5;
		const cy = yBot + 24 + ( panelH - 34 ) * 0.5;
		const radius = Math.min( panelW - 44, panelH - 46 ) * 0.48;

		// Scope dial backdrop & concentric saturation rings
		parts.push( `<circle cx="${ cx.toFixed( 2 ) }" cy="${ cy.toFixed( 2 ) }" r="${ radius.toFixed( 2 ) }" fill="#090c11" stroke="#2b374d" stroke-width="1"/>` );
		parts.push( `<circle cx="${ cx.toFixed( 2 ) }" cy="${ cy.toFixed( 2 ) }" r="${ ( radius * 0.5 ).toFixed( 2 ) }" fill="none" stroke="#1e2738" stroke-width="0.8" stroke-dasharray="3,3"/>` );

		// Cb/Cr crosshair axes
		parts.push( `<line x1="${ ( cx - radius ).toFixed( 2 ) }" y1="${ cy.toFixed( 2 ) }" x2="${ ( cx + radius ).toFixed( 2 ) }" y2="${ cy.toFixed( 2 ) }" stroke="#232d40" stroke-width="0.8"/>` );
		parts.push( `<line x1="${ cx.toFixed( 2 ) }" y1="${ ( cy - radius ).toFixed( 2 ) }" x2="${ cx.toFixed( 2 ) }" y2="${ ( cy + radius ).toFixed( 2 ) }" stroke="#232d40" stroke-width="0.8"/>` );

		// Skin-tone I-line (123 deg) + ±18 deg tolerance guides (SVG Y points downward, so -sin for +Cr)
		const iRad = SKIN_TONE_I_LINE_DEG * DEG_TO_RAD;
		const iMinRad = ( SKIN_TONE_I_LINE_DEG - SKIN_TONE_TOLERANCE_DEG ) * DEG_TO_RAD;
		const iMaxRad = ( SKIN_TONE_I_LINE_DEG + SKIN_TONE_TOLERANCE_DEG ) * DEG_TO_RAD;

		const ix1 = cx + Math.cos( iRad ) * radius;
		const iy1 = cy - Math.sin( iRad ) * radius;
		const ix0 = cx - Math.cos( iRad ) * radius * 0.35;
		const iy0 = cy + Math.sin( iRad ) * radius * 0.35;

		parts.push( `<line x1="${ cx.toFixed( 2 ) }" y1="${ cy.toFixed( 2 ) }" x2="${ ( cx + Math.cos( iMinRad ) * radius ).toFixed( 2 ) }" y2="${ ( cy - Math.sin( iMinRad ) * radius ).toFixed( 2 ) }" stroke="#f4a261" stroke-opacity="0.35" stroke-width="0.8" stroke-dasharray="2,3"/>` );
		parts.push( `<line x1="${ cx.toFixed( 2 ) }" y1="${ cy.toFixed( 2 ) }" x2="${ ( cx + Math.cos( iMaxRad ) * radius ).toFixed( 2 ) }" y2="${ ( cy - Math.sin( iMaxRad ) * radius ).toFixed( 2 ) }" stroke="#f4a261" stroke-opacity="0.35" stroke-width="0.8" stroke-dasharray="2,3"/>` );
		parts.push( `<line x1="${ ix0.toFixed( 2 ) }" y1="${ iy0.toFixed( 2 ) }" x2="${ ix1.toFixed( 2 ) }" y2="${ iy1.toFixed( 2 ) }" stroke="#f4a261" stroke-width="1.35"/>` );
		parts.push( `<text x="${ ( ix1 - 6 ).toFixed( 2 ) }" y="${ ( iy1 - 4 ).toFixed( 2 ) }" text-anchor="end" class="mono axis" fill="#f4a261">I-LINE</text>` );

		// Rec.709 75% primary & secondary color target boxes
		const targets = [
			{ label: 'R', cb: - 0.1146, cr: 0.5000, color: '#ff5263' },
			{ label: 'Yl', cb: - 0.5000, cr: 0.0459, color: '#f2d04e' },
			{ label: 'G', cb: - 0.3854, cr: - 0.4542, color: '#45e07f' },
			{ label: 'Cy', cb: 0.1146, cr: - 0.5000, color: '#45d7e8' },
			{ label: 'B', cb: 0.5000, cr: - 0.0459, color: '#5b9bff' },
			{ label: 'Mg', cb: 0.3854, cr: 0.4542, color: '#e663d8' }
		];

		for ( let i = 0; i < targets.length; i ++ ) {

			const t = targets[ i ];
			const tx = cx + t.cb * 1.5 * radius;
			const ty = cy - t.cr * 1.5 * radius;
			parts.push( `<rect x="${ ( tx - 4 ).toFixed( 2 ) }" y="${ ( ty - 4 ).toFixed( 2 ) }" width="8" height="8" fill="none" stroke="${ t.color }" stroke-width="1"/>` );
			parts.push( `<text x="${ ( tx + 6 ).toFixed( 2 ) }" y="${ ( ty + 3 ).toFixed( 2 ) }" class="mono axis" fill="${ t.color }">${ t.label }</text>` );

		}

		// Render chroma scatter cloud
		if ( vec && vec.grid && vec.size ) {

			const sz = vec.size;
			const cellSpan = ( radius * 2 ) / sz;

			for ( let gy = 0; gy < sz; gy ++ ) {

				const cr = ( ( gy + 0.5 ) / sz ) - 0.5;
				const py = cy - cr * 2.0 * radius;

				for ( let gx = 0; gx < sz; gx ++ ) {

					const density = vec.grid[ gy * sz + gx ];

					if ( density > 0.02 ) {

						const cb = ( ( gx + 0.5 ) / sz ) - 0.5;
						const px = cx + cb * 2.0 * radius;
						const alpha = _clamp( 0.22 + Math.sqrt( density ) * 0.78, 0.18, 0.96 );
						const dotColor = _cbCrToRGBColor( cb, cr );
						parts.push(
							`<rect x="${ ( px - cellSpan * 0.5 ).toFixed( 2 ) }" y="${ ( py - cellSpan * 0.5 ).toFixed( 2 ) }" width="${ ( cellSpan + 0.4 ).toFixed( 2 ) }" height="${ ( cellSpan + 0.4 ).toFixed( 2 ) }" fill="${ dotColor }" fill-opacity="${ alpha.toFixed( 2 ) }"/>`
						);

					}

				}

			}

		}

	}

	// 4. Bottom-Right Panel: RGB + Luma Histogram & Clipping / DR Stats
	drawPanelFrame( xRight, yBot, panelW, panelH, 'HISTOGRAM & DYNAMIC RANGE' );
	{

		const gx = xRight + 16;
		const gy = yBot + 28;
		const gw = panelW - 32;
		const gh = panelH - 66;
		parts.push( `<rect x="${ gx.toFixed( 2 ) }" y="${ gy.toFixed( 2 ) }" width="${ gw.toFixed( 2 ) }" height="${ gh.toFixed( 2 ) }" fill="#090c11"/>` );

		// Quarter-stop vertical guide lines
		for ( let q = 1; q <= 3; q ++ ) {

			const lx = gx + gw * ( q / 4 );
			parts.push( `<line x1="${ lx.toFixed( 2 ) }" y1="${ gy.toFixed( 2 ) }" x2="${ lx.toFixed( 2 ) }" y2="${ ( gy + gh ).toFixed( 2 ) }" stroke="#1e2738" stroke-width="0.8" stroke-dasharray="3,3"/>` );

		}

		if ( hist && hist.bins >= 2 ) {

			const bins = hist.bins;
			let maxVal = 1e-6;

			for ( let i = 0; i < bins; i ++ ) {

				if ( hist.r[ i ] > maxVal ) maxVal = hist.r[ i ];
				if ( hist.g[ i ] > maxVal ) maxVal = hist.g[ i ];
				if ( hist.b[ i ] > maxVal ) maxVal = hist.b[ i ];
				if ( hist.luma[ i ] > maxVal ) maxVal = hist.luma[ i ];

			}

			const buildAreaPath = ( arr ) => {

				const segs = [ `M ${ gx.toFixed( 2 ) } ${ ( gy + gh ).toFixed( 2 ) }` ];

				for ( let i = 0; i < bins; i ++ ) {

					const px = gx + ( i / ( bins - 1 ) ) * gw;
					const normH = Math.sqrt( _clamp( arr[ i ] / maxVal, 0, 1 ) );
					const py = gy + ( 1.0 - normH ) * gh;
					segs.push( `L ${ px.toFixed( 2 ) } ${ py.toFixed( 2 ) }` );

				}

				segs.push( `L ${ ( gx + gw ).toFixed( 2 ) } ${ ( gy + gh ).toFixed( 2 ) } Z` );
				return segs.join( ' ' );

			};

			const buildLinePath = ( arr ) => {

				const segs = [];

				for ( let i = 0; i < bins; i ++ ) {

					const px = gx + ( i / ( bins - 1 ) ) * gw;
					const normH = Math.sqrt( _clamp( arr[ i ] / maxVal, 0, 1 ) );
					const py = gy + ( 1.0 - normH ) * gh;
					segs.push( `${ i === 0 ? 'M' : 'L' } ${ px.toFixed( 2 ) } ${ py.toFixed( 2 ) }` );

				}

				return segs.join( ' ' );

			};

			parts.push( `<path d="${ buildAreaPath( hist.r ) }" fill="#ff4d5a" fill-opacity="0.28" stroke="#ff4d5a" stroke-width="1"/>` );
			parts.push( `<path d="${ buildAreaPath( hist.g ) }" fill="#3be07c" fill-opacity="0.24" stroke="#3be07c" stroke-width="1"/>` );
			parts.push( `<path d="${ buildAreaPath( hist.b ) }" fill="#4aa3ff" fill-opacity="0.28" stroke="#4aa3ff" stroke-width="1"/>` );
			parts.push( `<path d="${ buildLinePath( hist.luma ) }" fill="none" stroke="#eef4ff" stroke-width="1.4"/>` );

		}

		// Footer telemetry bar inside histogram panel
		const statY = yBot + panelH - 14;
		const clipWarn = hist && hist.clippedHighFraction > 0.02 ? '#ff6b6b' : '#5ad89c';
		const crushWarn = hist && hist.crushedLowFraction > 0.02 ? '#f4a261' : '#5ad89c';

		parts.push( `<text x="${ gx.toFixed( 2 ) }" y="${ statY.toFixed( 2 ) }" class="mono stat-label">CLIP: <tspan fill="${ clipWarn }">${ clipPct }%</tspan>   CRUSH: <tspan fill="${ crushWarn }">${ crushPct }%</tspan>   DR: <tspan fill="#e8eef8">${ drStops } EV</tspan>   CR: <tspan fill="#e8eef8">${ contrast }:1</tspan></text>` );

	}

	parts.push( '</svg>' );

	return parts.join( '\n' );

}

export {
	computeHistogram,
	computeWaveform,
	computeRGBParade,
	computeVectorscope,
	analyzeColorScopes,
	generateScopesSVG
};
