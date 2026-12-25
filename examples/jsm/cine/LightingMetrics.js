/**
 * Pure-JS deterministic photometric cinematography lighting quality evaluator
 * and PBR scene albedo auditor for Rusty3JS.
 *
 * Operates on RGBA `Uint8Array`, `Uint8ClampedArray`, or `Float32Array` buffers
 * with exact IEC 61966-2-1 sRGB linearization so Key:Fill ratios, subject-to-background
 * separation, and midtone tonal contrast are physically accurate linear light ratios.
 * Zero Node-only imports and zero DOM dependencies — runs identically in headless Node QA
 * scripts, CLI audits, and browser lookdev playgrounds.
 *
 * @module LightingMetrics
 */

import { wasmMeasureLight } from '../wasm/RustyWasmCore.js';

const REC709_R = 0.2126;
const REC709_G = 0.7152;
const REC709_B = 0.0722;

const MIN_LINEAR_FLOOR = 1e-4;
const CLIP_DISPLAY_THRESHOLD = 0.985;
const CRUSH_DISPLAY_THRESHOLD = 0.015;
const AUTO_STRIDE_PIXEL_THRESHOLD = 500000;
const WARM_COOL_BINS = 1024;

let _srgbToLinearLUT = null;

const _pixelScratch = {
	rDisp: 0,
	gDisp: 0,
	bDisp: 0,
	rLin: 0,
	gLin: 0,
	bLin: 0
};

const _wcCounts = new Uint32Array( WARM_COOL_BINS );
const _wcSumRB = new Float64Array( WARM_COOL_BINS );

/**
 * Deeply frozen catalog of studio cinematography lighting quality targets.
 *
 * @constant
 * @type {Object<string, Object>}
 */
const LIGHTING_TARGETS = Object.freeze( {
	STUDIO_PORTRAIT: Object.freeze( {
		id: 'STUDIO_PORTRAIT',
		keyToFillMin: 2.8,
		keyToFillIdeal: 4.8,
		keyToFillMax: 8.5,
		subjectSepMinStops: 0.6,
		subjectSepIdealStops: 1.3,
		shadowFloorMin: 0.015,
		shadowFloorMax: 0.14,
		maxClippedPercent: 2.5,
		maxCrushedPercent: 4.0,
		minMidtoneContrastStops: 1.6
	} ),
	CINEMA_DRAMATIC: Object.freeze( {
		id: 'CINEMA_DRAMATIC',
		keyToFillMin: 4.5,
		keyToFillIdeal: 8.0,
		keyToFillMax: 18.0,
		subjectSepMinStops: 0.8,
		subjectSepIdealStops: 1.7,
		shadowFloorMin: 0.008,
		shadowFloorMax: 0.10,
		maxClippedPercent: 3.0,
		maxCrushedPercent: 8.0,
		minMidtoneContrastStops: 2.0
	} ),
	COMMERCIAL_SOFT: Object.freeze( {
		id: 'COMMERCIAL_SOFT',
		keyToFillMin: 2.0,
		keyToFillIdeal: 3.2,
		keyToFillMax: 5.5,
		subjectSepMinStops: 0.4,
		subjectSepIdealStops: 1.0,
		shadowFloorMin: 0.025,
		shadowFloorMax: 0.20,
		maxClippedPercent: 2.5,
		maxCrushedPercent: 2.0,
		minMidtoneContrastStops: 1.2
	} ),
	NOIR_HIGH_CONTRAST: Object.freeze( {
		id: 'NOIR_HIGH_CONTRAST',
		keyToFillMin: 7.0,
		keyToFillIdeal: 14.0,
		keyToFillMax: 40.0,
		subjectSepMinStops: 1.0,
		subjectSepIdealStops: 2.2,
		shadowFloorMin: 0.004,
		shadowFloorMax: 0.07,
		maxClippedPercent: 3.5,
		maxCrushedPercent: 18.0,
		minMidtoneContrastStops: 2.4
	} )
} );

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
 * Rounds a number to `decimals` decimal places while avoiding `-0`.
 *
 * @private
 * @param {number} value - Input scalar.
 * @param {number} decimals - Decimal precision.
 * @return {number} Rounded number.
 */
function _round( value, decimals ) {

	const factor = Math.pow( 10, decimals );
	const rounded = Math.round( value * factor ) / factor;
	return rounded === 0 ? 0 : rounded;

}

/**
 * Exact IEC 61966-2-1 sRGB-to-linear transfer function.
 *
 * @private
 * @param {number} c - Display sRGB signal in `[0, ∞)`.
 * @return {number} Linear light value.
 */
function _srgbToLinear( c ) {

	if ( ! Number.isFinite( c ) || c <= 0 ) return 0;

	return c <= 0.04045
		? c / 12.92
		: Math.pow( ( c + 0.055 ) / 1.055, 2.4 );

}

/**
 * Exact IEC 61966-2-1 linear-to-sRGB transfer function clamped to `[0, 1]`.
 *
 * @private
 * @param {number} c - Linear light channel value.
 * @return {number} Display sRGB signal in `[0, 1]`.
 */
function _linearToSRGB( c ) {

	if ( ! Number.isFinite( c ) || c <= 0 ) return 0;
	if ( c >= 1 ) return 1;

	return c <= 0.0031308
		? c * 12.92
		: 1.055 * Math.pow( c, 1.0 / 2.4 ) - 0.055;

}

/**
 * Lazily builds a 256-entry IEC 61966-2-1 sRGB-to-linear lookup table for 8-bit buffers.
 *
 * @private
 * @return {Float32Array} 256-entry linear lookup table.
 */
function _getSRGBToLinearLUT() {

	if ( _srgbToLinearLUT === null ) {

		_srgbToLinearLUT = new Float32Array( 256 );

		for ( let i = 0; i < 256; i ++ ) {

			_srgbToLinearLUT[ i ] = _srgbToLinear( i / 255 );

		}

	}

	return _srgbToLinearLUT;

}

/**
 * Decodes both display-referred sRGB `[0, 1]` and linear light `[0, ∞)` channels
 * for a single RGBA pixel into a reusable scratch object.
 *
 * @private
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - RGBA pixel buffer.
 * @param {number} idx - Starting offset `(y * width + x) * 4`.
 * @param {boolean} isFloat - Whether `rgba` is a `Float32Array`.
 * @param {boolean} isLinear - Whether input samples are linear light.
 * @param {?Float32Array} srgbLUT - Precomputed 8-bit sRGB-to-linear LUT.
 * @param {Object} out - Reusable scratch target.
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

		const ri = _clamp( rgba[ idx ] | 0, 0, 255 );
		const gi = _clamp( rgba[ idx + 1 ] | 0, 0, 255 );
		const bi = _clamp( rgba[ idx + 2 ] | 0, 0, 255 );

		out.rDisp = ri / 255;
		out.gDisp = gi / 255;
		out.bDisp = bi / 255;
		out.rLin = srgbLUT[ ri ];
		out.gLin = srgbLUT[ gi ];
		out.bLin = srgbLUT[ bi ];

	}

}

/**
 * Computes an interpolated quantile from a sorted numeric TypedArray view.
 *
 * @private
 * @param {Float32Array} sorted - Ascending-sorted sample values.
 * @param {number} length - Active sample count.
 * @param {number} q - Quantile fraction in `[0, 1]`.
 * @return {number} Quantile value.
 */
function _quantileSorted( sorted, length, q ) {

	if ( length <= 0 ) return 0;
	if ( length === 1 ) return sorted[ 0 ];

	const pos = _clamp( q, 0, 1 ) * ( length - 1 );
	const lo = Math.floor( pos );
	const hi = Math.ceil( pos );

	if ( lo === hi ) return sorted[ lo ];

	const t = pos - lo;
	return sorted[ lo ] + ( sorted[ hi ] - sorted[ lo ] ) * t;

}

/**
 * Resolves a lighting target key or custom target specification against {@link LIGHTING_TARGETS}.
 *
 * @private
 * @param {(string|Object|undefined)} targetOption - Target key or custom target object.
 * @return {Object} Resolved lighting target configuration.
 */
function _resolveTarget( targetOption ) {

	if ( targetOption === undefined || targetOption === null ) {

		return LIGHTING_TARGETS.STUDIO_PORTRAIT;

	}

	if ( typeof targetOption === 'string' ) {

		const preset = LIGHTING_TARGETS[ targetOption ];

		if ( ! preset ) {

			const validKeys = Object.keys( LIGHTING_TARGETS ).join( ', ' );
			throw new RangeError( `LightingMetrics.evaluateLightingQuality: unknown target "${ targetOption }". Expected one of: ${ validKeys }.` );

		}

		return preset;

	}

	if ( typeof targetOption === 'object' ) {

		return {
			...LIGHTING_TARGETS.STUDIO_PORTRAIT,
			...targetOption,
			id: typeof targetOption.id === 'string' && targetOption.id.length > 0 ? targetOption.id : 'CUSTOM'
		};

	}

	throw new TypeError( 'LightingMetrics.evaluateLightingQuality: options.target must be a target ID string or target object.' );

}

/**
 * Parses and normalizes an optional key light direction vector (`[x, y, z]` or `{ x, y, z }`).
 *
 * @private
 * @param {(Array<number>|Float32Array|Object|undefined)} keyDirection - World-space direction toward key light.
 * @return {?Array<number>} Unit `[kx, ky, kz]` tuple or `null` if unavailable/degenerate.
 */
function _normalizeKeyDirection( keyDirection ) {

	if ( ! keyDirection ) return null;

	let x;
	let y;
	let z;

	if ( typeof keyDirection.length === 'number' && keyDirection.length >= 3 ) {

		x = keyDirection[ 0 ];
		y = keyDirection[ 1 ];
		z = keyDirection[ 2 ];

	} else if ( typeof keyDirection.x === 'number' && typeof keyDirection.y === 'number' && typeof keyDirection.z === 'number' ) {

		x = keyDirection.x;
		y = keyDirection.y;
		z = keyDirection.z;

	} else {

		return null;

	}

	if ( ! Number.isFinite( x ) || ! Number.isFinite( y ) || ! Number.isFinite( z ) ) return null;

	const len = Math.hypot( x, y, z );
	if ( len <= 1e-6 ) return null;

	return [ x / len, y / len, z / len ];

}

/**
 * Maps a `0..100` cinematography score to a letter grade.
 *
 * @private
 * @param {number} score - Cinematography score in `[0, 100]`.
 * @return {string} Grade string (`'A+'`, `'A'`, `'B'`, `'C'`, `'D'`, or `'F'`).
 */
function _scoreToGrade( score ) {

	if ( score >= 93 ) return 'A+';
	if ( score >= 85 ) return 'A';
	if ( score >= 75 ) return 'B';
	if ( score >= 62 ) return 'C';
	if ( score >= 48 ) return 'D';
	return 'F';

}

/**
 * Computes warm-cool contrast `(mean(R - B)_top25% - mean(R - B)_bottom25%)` from the
 * display-luma binned accumulator in O(WARM_COOL_BINS) time.
 *
 * @private
 * @param {number} totalSamples - Total sampled pixels accumulated in `_wcCounts`.
 * @return {number} Signed warm-cool contrast (positive = warm key / cool shadow).
 */
function _computeWarmCoolContrast( totalSamples ) {

	if ( totalSamples <= 0 ) return 0;

	const quartileTarget = totalSamples * 0.25;

	let topRem = quartileTarget;
	let topSum = 0;

	for ( let b = WARM_COOL_BINS - 1; b >= 0 && topRem > 0; b -- ) {

		const count = _wcCounts[ b ];
		if ( count === 0 ) continue;

		const take = topRem < count ? topRem : count;
		topSum += ( _wcSumRB[ b ] / count ) * take;
		topRem -= take;

	}

	let botRem = quartileTarget;
	let botSum = 0;

	for ( let b = 0; b < WARM_COOL_BINS && botRem > 0; b ++ ) {

		const count = _wcCounts[ b ];
		if ( count === 0 ) continue;

		const take = botRem < count ? botRem : count;
		botSum += ( _wcSumRB[ b ] / count ) * take;
		botRem -= take;

	}

	return ( topSum / quartileTarget ) - ( botSum / quartileTarget );

}

/**
 * Converts a linear RGB color into an sRGB `#rrggbb` hex string.
 *
 * @private
 * @param {Object} color - Three.js `Color` or `{ r, g, b }` linear RGB record.
 * @return {string} Hexadecimal sRGB color string with leading `#`.
 */
function _colorToHex( color ) {

	if ( typeof color.getHexString === 'function' ) {

		return '#' + color.getHexString();

	}

	const r = Math.round( _linearToSRGB( color.r ) * 255 );
	const g = Math.round( _linearToSRGB( color.g ) * 255 );
	const b = Math.round( _linearToSRGB( color.b ) * 255 );
	const hex = ( ( r << 16 ) | ( g << 8 ) | b ).toString( 16 );
	return '#' + ( '000000' + hex ).slice( - 6 );

}

/**
 * Measures a frame of bytes with the Schrimp kernel, which gives the same numbers as the code below.
 *
 * @private
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - RGBA pixel buffer.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {number} stride - Sampling stride.
 * @param {boolean} isLinear - Whether the bytes are linear light.
 * @param {?(Uint8Array|Array<number>)} mask - Subject mask.
 * @param {?(Uint8Array|Float32Array|Array<number>)} normals - Normal buffer to split the subject with.
 * @param {Array<number>} direction - Direction to the key light.
 * @return {?Float64Array} See `wasmMeasureLight`, or `null` when JavaScript must do it.
 */
function _measureBytes( rgba, width, height, stride, isLinear, mask, normals, direction ) {

	if ( rgba instanceof Float32Array ) return null;

	const light = new Float64Array( 768 ), shown = new Float64Array( 768 ), plain = new Float64Array( 256 );
	const srgbLUT = _getSRGBToLinearLUT();
	let clip = 256;

	for ( let i = 255; i >= 0; i -- ) {

		plain[ i ] = isLinear ? _linearToSRGB( i / 255 ) : i / 255;
		if ( plain[ i ] >= CLIP_DISPLAY_THRESHOLD ) clip = i;

		const linear = isLinear ? i / 255 : srgbLUT[ i ];
		[ REC709_R, REC709_G, REC709_B ].forEach( ( weight, channel ) => {

			light[ 256 * channel + i ] = weight * linear;
			shown[ 256 * channel + i ] = weight * plain[ i ];

		} );

	}

	return wasmMeasureLight( rgba, width, height, { stride, mask, normals, direction, light, shown, plain, clip, bins: _wcCounts, reds: _wcSumRB } );

}

/**
 * Evaluates photometric cinematography lighting quality from an RGBA framebuffer.
 *
 * Computes physical linear-light Key:Fill ratio, signed and unsigned subject-to-background
 * separation in stops, display-referred shadow floor and peak highlights, clipping/crushing
 * percentages, midtone tonal contrast in stops, warm-cool color temperature contrast,
 * deterministic `0..100` cinematography score and grade, actionable diagnostics, and
 * closed-loop correction multipliers (`suggestedAdjustments`).
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgba - RGBA pixel buffer.
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @param {Object} [options={}] - Evaluation options.
 * @param {(string|Object)} [options.target='STUDIO_PORTRAIT'] - Target key from {@link LIGHTING_TARGETS} or custom target config.
 * @param {boolean} [options.isLinear] - Whether input channels are linear light (auto-detected `true` for `Float32Array`, `false` for 8-bit).
 * @param {(Uint8Array|Array<number>)} [options.subjectMask] - Optional per-pixel mask (`width * height`, nonzero = subject).
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} [options.normalRGBA] - Optional world-normal RGBA buffer (`[0..255]` or float `[-1..1]`).
 * @param {(Array<number>|Float32Array|Object)} [options.keyDirection] - Optional world-space unit vector toward the key light for hemispherical normal separation.
 * @param {number} [options.stride] - Optional pixel subsampling stride (defaults to `1`, or `2` when `width * height > 500000`).
 * @return {Object} Deterministic cinematography lighting quality report.
 */
function evaluateLightingQuality( rgba, width, height, options = {} ) {

	if ( ! rgba || typeof rgba.length !== 'number' ) {

		throw new TypeError( 'LightingMetrics.evaluateLightingQuality: rgba must be a typed array or array-like RGBA buffer.' );

	}

	if ( ! Number.isInteger( width ) || width <= 0 || ! Number.isInteger( height ) || height <= 0 ) {

		throw new RangeError( `LightingMetrics.evaluateLightingQuality: width and height must be positive integers (received ${ width }x${ height }).` );

	}

	const pixelCount = width * height;
	const requiredLength = pixelCount * 4;

	if ( rgba.length < requiredLength ) {

		throw new RangeError( `LightingMetrics.evaluateLightingQuality: rgba length (${ rgba.length }) is smaller than ${ width } * ${ height } * 4 (${ requiredLength }).` );

	}

	const target = _resolveTarget( options.target );
	const isFloat = rgba instanceof Float32Array;
	const isLinear = options.isLinear !== undefined ? Boolean( options.isLinear ) : isFloat;

	const stride = options.stride !== undefined
		? options.stride
		: ( pixelCount > AUTO_STRIDE_PIXEL_THRESHOLD ? 2 : 1 );

	if ( ! Number.isInteger( stride ) || stride < 1 ) {

		throw new RangeError( `LightingMetrics.evaluateLightingQuality: stride must be a positive integer (received ${ stride }).` );

	}

	const subjectMask = options.subjectMask !== undefined && options.subjectMask !== null
		? options.subjectMask
		: null;

	if ( subjectMask !== null ) {

		if ( typeof subjectMask.length !== 'number' || subjectMask.length < pixelCount ) {

			throw new RangeError( `LightingMetrics.evaluateLightingQuality: subjectMask length must be at least ${ pixelCount }.` );

		}

	}

	const normalRGBA = options.normalRGBA !== undefined && options.normalRGBA !== null
		? options.normalRGBA
		: null;

	if ( normalRGBA !== null ) {

		if ( typeof normalRGBA.length !== 'number' || normalRGBA.length < requiredLength ) {

			throw new RangeError( `LightingMetrics.evaluateLightingQuality: normalRGBA length must be at least ${ requiredLength }.` );

		}

	}

	const keyDir = normalRGBA !== null ? _normalizeKeyDirection( options.keyDirection ) : null;
	const useHemispheres = normalRGBA !== null && keyDir !== null;
	const normalIsFloat = normalRGBA instanceof Float32Array;
	const kx = useHemispheres ? keyDir[ 0 ] : 0;
	const ky = useHemispheres ? keyDir[ 1 ] : 0;
	const kz = useHemispheres ? keyDir[ 2 ] : 0;

	const srgbLUT = ( ! isFloat && ! isLinear ) ? _getSRGBToLinearLUT() : null;

	let totalSamples = 0;
	let subjectCount = 0;
	let bgCount = 0;
	let litHemiCount = 0;
	let shadowHemiCount = 0;
	let clippedCount = 0;
	let crushedCount = 0;
	let litMedian = 0;
	let shadowMedian = 0;
	let subP85;
	let subP20;
	let subjectMedianLinear;
	let bgMedianLinear;
	let shadowFloorLuma;
	let highlightP99Luma;
	let p25Linear;
	let p75Linear;

	_wcCounts.fill( 0 );
	_wcSumRB.fill( 0 );

	const measured = _measureBytes( rgba, width, height, stride, isLinear, subjectMask, useHemispheres ? normalRGBA : null, [ kx, ky, kz ] );

	if ( measured !== null ) {

		[
			totalSamples, subjectCount, bgCount, litHemiCount, shadowHemiCount, clippedCount, crushedCount, litMedian, shadowMedian,
			subP85, subP20, subjectMedianLinear, bgMedianLinear, shadowFloorLuma, highlightP99Luma, p25Linear, p75Linear
		] = measured;

	} else {

		// Proxy subject center 40% frame box and outer 20% background ring when subjectMask is omitted
		const subX0 = Math.floor( width * 0.30 );
		const subX1 = Math.max( subX0 + 1, Math.ceil( width * 0.70 ) );
		const subY0 = Math.floor( height * 0.30 );
		const subY1 = Math.max( subY0 + 1, Math.ceil( height * 0.70 ) );
		const bgMarginX = Math.max( 1, Math.floor( width * 0.20 ) );
		const bgMarginY = Math.max( 1, Math.floor( height * 0.20 ) );

		const sampledCols = Math.ceil( width / stride );
		const sampledRows = Math.ceil( height / stride );
		const maxSamples = sampledCols * sampledRows;

		const frameLinear = new Float32Array( maxSamples );
		const frameDisp = new Float32Array( maxSamples );
		const subjectLinear = new Float32Array( maxSamples );
		const bgLinear = new Float32Array( maxSamples );
		const litHemiLinear = useHemispheres ? new Float32Array( maxSamples ) : null;
		const shadowHemiLinear = useHemispheres ? new Float32Array( maxSamples ) : null;

		for ( let y = 0; y < height; y += stride ) {

			const rowOffset = y * width;
			const inProxySubY = y >= subY0 && y < subY1;
			const inProxyBgY = y < bgMarginY || y >= height - bgMarginY;

			for ( let x = 0; x < width; x += stride ) {

				const pIdx = rowOffset + x;
				const idx = pIdx * 4;

				_decodePixel( rgba, idx, isFloat, isLinear, srgbLUT, _pixelScratch );

				const rDisp = _pixelScratch.rDisp;
				const gDisp = _pixelScratch.gDisp;
				const bDisp = _pixelScratch.bDisp;
				const yDisp = REC709_R * rDisp + REC709_G * gDisp + REC709_B * bDisp;
				const yLin = REC709_R * _pixelScratch.rLin + REC709_G * _pixelScratch.gLin + REC709_B * _pixelScratch.bLin;

				frameLinear[ totalSamples ] = yLin;
				frameDisp[ totalSamples ] = yDisp;
				totalSamples ++;

				const maxDisp = rDisp > gDisp ? ( rDisp > bDisp ? rDisp : bDisp ) : ( gDisp > bDisp ? gDisp : bDisp );
				if ( maxDisp >= CLIP_DISPLAY_THRESHOLD ) clippedCount ++;
				if ( yDisp <= CRUSH_DISPLAY_THRESHOLD ) crushedCount ++;

				const wcBin = Math.min( WARM_COOL_BINS - 1, Math.floor( _clamp( yDisp, 0, 1 ) * ( WARM_COOL_BINS - 1 ) + 0.5 ) );
				_wcCounts[ wcBin ] ++;
				_wcSumRB[ wcBin ] += ( rDisp - bDisp );

				let isSubject = false;
				let isBackground = false;

				if ( subjectMask !== null ) {

					if ( subjectMask[ pIdx ] !== 0 ) {

						isSubject = true;

					} else {

						isBackground = true;

					}

				} else {

					isSubject = inProxySubY && x >= subX0 && x < subX1;
					isBackground = ! isSubject && ( inProxyBgY || x < bgMarginX || x >= width - bgMarginX );

				}

				if ( isSubject ) {

					subjectLinear[ subjectCount ] = yLin;
					subjectCount ++;

					if ( useHemispheres ) {

						let nx;
						let ny;
						let nz;

						if ( normalIsFloat ) {

							nx = normalRGBA[ idx ];
							ny = normalRGBA[ idx + 1 ];
							nz = normalRGBA[ idx + 2 ];

						} else {

							nx = ( normalRGBA[ idx ] / 255 ) * 2 - 1;
							ny = ( normalRGBA[ idx + 1 ] / 255 ) * 2 - 1;
							nz = ( normalRGBA[ idx + 2 ] / 255 ) * 2 - 1;

						}

						if ( Number.isFinite( nx ) && Number.isFinite( ny ) && Number.isFinite( nz ) ) {

							const nLen = Math.hypot( nx, ny, nz );

							if ( nLen > 1e-4 ) {

								const ndotl = ( nx * kx + ny * ky + nz * kz ) / nLen;

								if ( ndotl > 0.25 ) {

									litHemiLinear[ litHemiCount ] = yLin;
									litHemiCount ++;

								} else if ( ndotl < - 0.05 ) {

									shadowHemiLinear[ shadowHemiCount ] = yLin;
									shadowHemiCount ++;

								}

							}

						}

					}

				} else if ( isBackground ) {

					bgLinear[ bgCount ] = yLin;
					bgCount ++;

				}

			}

		}

		// Sort active sample views in place for exact quantile extraction
		const frameLinView = frameLinear.subarray( 0, totalSamples );
		const frameDispView = frameDisp.subarray( 0, totalSamples );
		frameLinView.sort();
		frameDispView.sort();

		const subView = subjectCount > 0 ? subjectLinear.subarray( 0, subjectCount ) : frameLinView;
		const bgView = bgCount > 0 ? bgLinear.subarray( 0, bgCount ) : frameLinView;

		if ( subjectCount > 0 ) subView.sort();
		if ( bgCount > 0 ) bgView.sort();

		if ( litHemiCount > 0 && shadowHemiCount > 0 ) {

			litMedian = _quantileSorted( litHemiLinear.subarray( 0, litHemiCount ).sort(), litHemiCount, 0.50 );
			shadowMedian = _quantileSorted( shadowHemiLinear.subarray( 0, shadowHemiCount ).sort(), shadowHemiCount, 0.50 );

		}

		subP85 = _quantileSorted( subView, subView.length, 0.85 );
		subP20 = _quantileSorted( subView, subView.length, 0.20 );
		subjectMedianLinear = _quantileSorted( subView, subView.length, 0.50 );
		bgMedianLinear = _quantileSorted( bgView, bgView.length, 0.50 );

		shadowFloorLuma = _quantileSorted( frameDispView, totalSamples, 0.05 );
		highlightP99Luma = _quantileSorted( frameDispView, totalSamples, 0.99 );

		p25Linear = _quantileSorted( frameLinView, totalSamples, 0.25 );
		p75Linear = _quantileSorted( frameLinView, totalSamples, 0.75 );

	}

	// 1. Key:Fill Ratio (hemispherical normal split when available, else subject p85 / p20)
	const byNormals = litHemiCount > 0 && shadowHemiCount > 0;
	const keyToFillRatio = Math.max( byNormals ? litMedian : subP85, MIN_LINEAR_FLOOR ) / Math.max( byNormals ? shadowMedian : subP20, MIN_LINEAR_FLOOR );

	// 2. Subject-to-Background Separation (stops), display-referred tone endpoints & clipping / crushing percentages,
	// midtone contrast (stops) & warm-cool color temperature contrast
	const warmCoolContrast = _computeWarmCoolContrast( totalSamples );

	const keyToFillStops = Math.log2( keyToFillRatio );
	const subjectSeparationStops = Math.log2( ( subjectMedianLinear + MIN_LINEAR_FLOOR ) / ( bgMedianLinear + MIN_LINEAR_FLOOR ) );
	const absSubjectSeparationStops = Math.abs( subjectSeparationStops );
	const clippedPercent = totalSamples > 0 ? ( clippedCount / totalSamples ) * 100 : 0;
	const crushedPercent = totalSamples > 0 ? ( crushedCount / totalSamples ) * 100 : 0;
	const midtoneContrastStops = Math.log2( ( p75Linear + MIN_LINEAR_FLOOR ) / ( p25Linear + MIN_LINEAR_FLOOR ) );

	// 5. Deterministic 100-point Cinematography Score across 6 photometric pillars
	// Pillar A: Key:Fill modeling (30 pts)
	let keyFillScore;

	if ( keyToFillRatio >= target.keyToFillMin && keyToFillRatio <= target.keyToFillMax ) {

		const logIdeal = Math.log2( target.keyToFillIdeal );
		const logRatio = Math.log2( keyToFillRatio );
		const halfSpan = logRatio >= logIdeal
			? Math.max( Math.log2( target.keyToFillMax ) - logIdeal, 1e-4 )
			: Math.max( logIdeal - Math.log2( target.keyToFillMin ), 1e-4 );
		const normDist = _clamp( Math.abs( logRatio - logIdeal ) / halfSpan, 0, 1 );
		keyFillScore = 30 * ( 1 - 0.15 * normDist * normDist );

	} else if ( keyToFillRatio < target.keyToFillMin ) {

		const logMin = Math.max( Math.log2( target.keyToFillMin ), 1e-4 );
		const frac = _clamp( Math.log2( Math.max( keyToFillRatio, 1 ) ) / logMin, 0, 1 );
		keyFillScore = 25.5 * Math.pow( frac, 1.5 );

	} else {

		const excessStops = Math.log2( keyToFillRatio / target.keyToFillMax );
		keyFillScore = 25.5 * Math.max( 0, 1 - excessStops / 3.0 );

	}

	// Pillar B: Subject-to-Background separation (20 pts)
	let separationScore;

	if ( absSubjectSeparationStops >= target.subjectSepIdealStops ) {

		separationScore = 20;

	} else if ( absSubjectSeparationStops >= target.subjectSepMinStops ) {

		const span = Math.max( target.subjectSepIdealStops - target.subjectSepMinStops, 1e-4 );
		const t = ( absSubjectSeparationStops - target.subjectSepMinStops ) / span;
		separationScore = 15 + 5 * t;

	} else {

		const frac = _clamp( absSubjectSeparationStops / Math.max( target.subjectSepMinStops, 1e-4 ), 0, 1 );
		separationScore = 15 * frac;

	}

	// Pillar C: Shadow floor / black point grounding (18 pts)
	let shadowFloorScore;

	if ( shadowFloorLuma >= target.shadowFloorMin && shadowFloorLuma <= target.shadowFloorMax ) {

		shadowFloorScore = 18;

	} else if ( shadowFloorLuma > target.shadowFloorMax ) {

		const excess = shadowFloorLuma - target.shadowFloorMax;
		shadowFloorScore = 18 * Math.max( 0, 1 - excess / 0.28 );

	} else {

		const deficit = ( target.shadowFloorMin - shadowFloorLuma ) / Math.max( target.shadowFloorMin, 1e-4 );
		shadowFloorScore = 18 * ( 1 - 0.65 * _clamp( deficit, 0, 1 ) );

	}

	// Pillar D: Highlight integrity / flare & clip control (12 pts)
	let highlightScore;

	if ( clippedPercent <= target.maxClippedPercent ) {

		highlightScore = 12;

	} else {

		const excessClip = clippedPercent - target.maxClippedPercent;
		highlightScore = 12 * Math.max( 0, 1 - excessClip / 12.0 );

	}

	if ( highlightP99Luma < 0.25 ) {

		highlightScore *= _clamp( highlightP99Luma / 0.25, 0, 1 );

	}

	// Pillar E: Shadow detail / crush control (8 pts)
	let crushScore;

	if ( crushedPercent <= target.maxCrushedPercent ) {

		crushScore = 8;

	} else {

		const excessCrush = crushedPercent - target.maxCrushedPercent;
		crushScore = 8 * Math.max( 0, 1 - excessCrush / 20.0 );

	}

	// Pillar F: Midtone contrast (12 pts)
	let midtoneScore;

	if ( midtoneContrastStops >= target.minMidtoneContrastStops ) {

		midtoneScore = 12;

	} else {

		const frac = _clamp( midtoneContrastStops / Math.max( target.minMidtoneContrastStops, 1e-4 ), 0, 1 );
		midtoneScore = 12 * Math.pow( frac, 1.25 );

	}

	const rawScore = keyFillScore + separationScore + shadowFloorScore + highlightScore + crushScore + midtoneScore;
	const score = _round( _clamp( rawScore, 0, 100 ), 1 );
	const grade = _scoreToGrade( score );
	const passed = score >= 75;

	// 6. Actionable Diagnostics
	const diagnostics = [];

	if ( keyToFillRatio < target.keyToFillMin ) {

		diagnostics.push( {
			code: 'FLAT_LIGHTING',
			severity: keyToFillRatio < target.keyToFillMin * 0.7 ? 'error' : 'warn',
			message: `Key:Fill ratio ${ keyToFillRatio.toFixed( 2 ) }:1 (${ keyToFillStops.toFixed( 2 ) } stops) is below ${ target.id } minimum ${ target.keyToFillMin }:1.`
		} );

	} else if ( keyToFillRatio > target.keyToFillMax ) {

		diagnostics.push( {
			code: 'EXCESSIVE_KEY_FILL_RATIO',
			severity: keyToFillRatio > target.keyToFillMax * 1.8 ? 'error' : 'warn',
			message: `Key:Fill ratio ${ keyToFillRatio.toFixed( 2 ) }:1 (${ keyToFillStops.toFixed( 2 ) } stops) exceeds ${ target.id } maximum ${ target.keyToFillMax }:1.`
		} );

	}

	if ( shadowFloorLuma > target.shadowFloorMax ) {

		diagnostics.push( {
			code: 'MILKY_SHADOWS',
			severity: shadowFloorLuma > target.shadowFloorMax * 1.6 ? 'error' : 'warn',
			message: `Shadow floor luma (${ shadowFloorLuma.toFixed( 3 ) }) exceeds ${ target.id } maximum (${ target.shadowFloorMax }); shadows appear washed out or milky.`
		} );

	}

	if ( crushedPercent > target.maxCrushedPercent || shadowFloorLuma < target.shadowFloorMin * 0.5 ) {

		diagnostics.push( {
			code: 'CRUSHED_BLACKS',
			severity: crushedPercent > target.maxCrushedPercent * 2.0 ? 'error' : 'warn',
			message: `Crushed blacks (${ crushedPercent.toFixed( 1 ) }% <= ${ CRUSH_DISPLAY_THRESHOLD }, floor=${ shadowFloorLuma.toFixed( 3 ) }) exceed ${ target.id } budget (max ${ target.maxCrushedPercent }%).`
		} );

	}

	if ( clippedPercent > target.maxClippedPercent ) {

		diagnostics.push( {
			code: 'OVER_EXPOSED_FLARE',
			severity: clippedPercent > target.maxClippedPercent * 2.0 ? 'error' : 'warn',
			message: `Highlight clipping (${ clippedPercent.toFixed( 1 ) }% >= ${ CLIP_DISPLAY_THRESHOLD }) exceeds ${ target.id } maximum (${ target.maxClippedPercent }%); reduce exposure or raise flare threshold.`
		} );

	}

	if ( absSubjectSeparationStops < target.subjectSepMinStops ) {

		diagnostics.push( {
			code: 'LOW_SUBJECT_SEPARATION',
			severity: absSubjectSeparationStops < target.subjectSepMinStops * 0.5 ? 'error' : 'warn',
			message: `Subject-to-background separation (${ absSubjectSeparationStops.toFixed( 2 ) } stops) is below ${ target.id } minimum (${ target.subjectSepMinStops } stops).`
		} );

	}

	if ( midtoneContrastStops < target.minMidtoneContrastStops ) {

		diagnostics.push( {
			code: 'LOW_MIDTONE_CONTRAST',
			severity: midtoneContrastStops < target.minMidtoneContrastStops * 0.5 ? 'error' : 'warn',
			message: `Midtone contrast (${ midtoneContrastStops.toFixed( 2 ) } stops) is below ${ target.id } minimum (${ target.minMidtoneContrastStops } stops).`
		} );

	}

	if ( highlightP99Luma < 0.25 ) {

		diagnostics.push( {
			code: 'UNDER_EXPOSED',
			severity: highlightP99Luma < 0.10 ? 'error' : 'warn',
			message: `Frame peak highlights (p99=${ highlightP99Luma.toFixed( 3 ) }) are severely underexposed.`
		} );

	}

	// 7. Closed-Loop Suggested Adjustments
	let keyMultiplier = 1.0;
	let fillMultiplier = 1.0;
	let hdriMultiplier = 1.0;
	let exposureEV = 0.0;
	let flareThresholdDelta = 0.0;

	if ( keyToFillRatio < target.keyToFillMin ) {

		fillMultiplier = _clamp( Math.pow( Math.max( keyToFillRatio, 0.25 ) / target.keyToFillIdeal, 0.55 ), 0.25, 0.95 );

		if ( clippedPercent <= target.maxClippedPercent ) {

			keyMultiplier = _clamp( Math.pow( target.keyToFillIdeal / Math.max( keyToFillRatio, 0.5 ), 0.30 ), 1.05, 1.80 );

		}

	} else if ( keyToFillRatio > target.keyToFillMax ) {

		fillMultiplier = _clamp( Math.pow( keyToFillRatio / target.keyToFillIdeal, 0.45 ), 1.05, 2.50 );
		keyMultiplier = _clamp( Math.pow( target.keyToFillIdeal / keyToFillRatio, 0.20 ), 0.70, 0.98 );

	}

	if ( shadowFloorLuma > target.shadowFloorMax ) {

		const targetMidFloor = ( target.shadowFloorMin + target.shadowFloorMax ) * 0.5;
		const linTargetFloor = Math.max( _srgbToLinear( targetMidFloor ), MIN_LINEAR_FLOOR );
		const linCurrFloor = Math.max( _srgbToLinear( shadowFloorLuma ), MIN_LINEAR_FLOOR );
		const hdriScale = _clamp( Math.pow( linTargetFloor / linCurrFloor, 0.35 ), 0.20, 0.92 );

		hdriMultiplier = Math.min( hdriMultiplier, hdriScale );
		fillMultiplier = Math.min( fillMultiplier, 0.85 );

	} else if ( crushedPercent > target.maxCrushedPercent || shadowFloorLuma < target.shadowFloorMin * 0.5 ) {

		const excessCrush = Math.max( 0, crushedPercent - target.maxCrushedPercent );
		hdriMultiplier = _clamp( 1.0 + 0.03 * excessCrush + ( shadowFloorLuma < target.shadowFloorMin ? 0.15 : 0 ), 1.08, 1.80 );

	}

	if ( clippedPercent > target.maxClippedPercent ) {

		const excessClip = clippedPercent - target.maxClippedPercent;
		exposureEV = - _clamp( 0.15 + 0.05 * excessClip, 0.15, 2.0 );
		flareThresholdDelta = _clamp( 0.08 + 0.025 * excessClip, 0.08, 1.0 );

		if ( clippedPercent > target.maxClippedPercent * 2.0 ) {

			keyMultiplier = Math.min( keyMultiplier, _clamp( 1.0 - 0.015 * excessClip, 0.65, 1.0 ) );

		}

	} else if ( highlightP99Luma < 0.35 ) {

		const evBoost = Math.log2( _srgbToLinear( 0.72 ) / Math.max( _srgbToLinear( highlightP99Luma ), 1e-3 ) ) * 0.5;
		exposureEV = _clamp( evBoost, 0.15, 2.5 );

	}

	return {
		target: target.id,
		keyToFillRatio,
		keyToFillStops,
		subjectSeparationStops,
		absSubjectSeparationStops,
		shadowFloorLuma,
		highlightP99Luma,
		clippedPercent,
		crushedPercent,
		midtoneContrastStops,
		warmCoolContrast,
		score,
		grade,
		passed,
		diagnostics,
		suggestedAdjustments: {
			keyMultiplier: _round( keyMultiplier, 3 ),
			fillMultiplier: _round( fillMultiplier, 3 ),
			hdriMultiplier: _round( hdriMultiplier, 3 ),
			exposureEV: _round( exposureEV, 3 ),
			flareThresholdDelta: _round( flareThresholdDelta, 3 )
		}
	};

}

/**
 * Traverses a Three.js `Object3D` hierarchy and audits every unique non-emissive dielectric
 * material's linear diffuse albedo against physically plausible PBR reflectance bounds.
 *
 * Flags overly bright/chalky diffuse materials (`CHALKY_ALBEDO`, linear luma `> maxLinearAlbedo`,
 * default `0.68`) that cause washed-out GI bounce, and unrealistically dark materials
 * (`UNREALISTIC_BLACK_ALBEDO`, linear luma `< minLinearAlbedo`, default `0.02`) that swallow light.
 * Conductors (`metalness >= 0.65`) and active emissives are skipped automatically.
 *
 * @param {Object} root - Three.js `Object3D` / `Scene` root to traverse.
 * @param {Object} [options={}] - Audit threshold options.
 * @param {number} [options.maxLinearAlbedo=0.68] - Maximum plausible linear Rec.709 diffuse luminance.
 * @param {number} [options.minLinearAlbedo=0.02] - Minimum plausible linear Rec.709 diffuse luminance.
 * @param {number} [options.maxMetalness=0.65] - Metalness threshold above which materials are treated as conductors and skipped.
 * @return {Object} Albedo audit report (`{ passed, checkedCount, meanLinearAlbedo, chalkyMaterials, overlyDarkMaterials, issues }`).
 */
function auditSceneAlbedos( root, options = {} ) {

	if ( ! root || ( typeof root.traverse !== 'function' && ! Array.isArray( root.children ) ) ) {

		throw new TypeError( 'LightingMetrics.auditSceneAlbedos: root must be a Three.js Object3D with a traverse() method or children array.' );

	}

	const maxLinearAlbedo = options.maxLinearAlbedo !== undefined ? options.maxLinearAlbedo : 0.68;
	const minLinearAlbedo = options.minLinearAlbedo !== undefined ? options.minLinearAlbedo : 0.02;
	const maxMetalness = options.maxMetalness !== undefined ? options.maxMetalness : 0.65;

	const seenMaterials = new Set();
	const chalkyMaterials = [];
	const overlyDarkMaterials = [];
	const issues = [];

	let checkedCount = 0;
	let linearLumaSum = 0;

	const inspectMaterial = ( material, meshName ) => {

		if ( ! material || seenMaterials.has( material ) ) return;
		seenMaterials.add( material );

		const color = material.color;

		if ( ! color || typeof color.r !== 'number' || typeof color.g !== 'number' || typeof color.b !== 'number' ) {

			return;

		}

		// Skip conductors / metals
		const metalness = typeof material.metalness === 'number' ? material.metalness : 0;
		if ( metalness >= maxMetalness ) return;

		// Skip active emissive materials (note: Three.js MeshStandardMaterial defaults to black emissive + emissiveIntensity 1)
		const emissiveIntensity = typeof material.emissiveIntensity === 'number' ? material.emissiveIntensity : 0;
		const emissive = material.emissive;

		if ( emissiveIntensity > 0 ) {

			if ( emissive === undefined ) {

				return;

			}

			if (
				emissive !== null &&
				typeof emissive.r === 'number' &&
				typeof emissive.g === 'number' &&
				typeof emissive.b === 'number' &&
				( emissive.r > 1e-5 || emissive.g > 1e-5 || emissive.b > 1e-5 )
			) {

				return;

			}

		}

		const r = Number.isFinite( color.r ) && color.r > 0 ? color.r : 0;
		const g = Number.isFinite( color.g ) && color.g > 0 ? color.g : 0;
		const b = Number.isFinite( color.b ) && color.b > 0 ? color.b : 0;
		const linearLuma = REC709_R * r + REC709_G * g + REC709_B * b;

		checkedCount ++;
		linearLumaSum += linearLuma;

		const name = ( typeof material.name === 'string' && material.name.length > 0 )
			? material.name
			: ( typeof material.type === 'string' && material.type.length > 0 ? material.type : 'UnnamedMaterial' );
		const hex = _colorToHex( color );

		if ( linearLuma > maxLinearAlbedo ) {

			chalkyMaterials.push( { name, meshName, linearLuma, hex } );
			issues.push( {
				code: 'CHALKY_ALBEDO',
				severity: 'warn',
				name,
				meshName,
				linearLuma,
				hex,
				message: `Material "${ name }" on "${ meshName }" (${ hex }) has chalky linear albedo ${ linearLuma.toFixed( 3 ) } > ${ maxLinearAlbedo }.`
			} );

		} else if ( linearLuma < minLinearAlbedo ) {

			overlyDarkMaterials.push( { name, meshName, linearLuma, hex } );
			issues.push( {
				code: 'UNREALISTIC_BLACK_ALBEDO',
				severity: 'warn',
				name,
				meshName,
				linearLuma,
				hex,
				message: `Material "${ name }" on "${ meshName }" (${ hex }) has unrealistically dark linear albedo ${ linearLuma.toFixed( 3 ) } < ${ minLinearAlbedo }.`
			} );

		}

	};

	const visit = ( obj ) => {

		if ( ! obj ) return;

		const meshName = ( typeof obj.name === 'string' && obj.name.length > 0 )
			? obj.name
			: ( typeof obj.type === 'string' && obj.type.length > 0 ? obj.type : 'UnnamedObject' );

		if ( obj.material ) {

			if ( Array.isArray( obj.material ) ) {

				for ( let i = 0; i < obj.material.length; i ++ ) {

					inspectMaterial( obj.material[ i ], meshName );

				}

			} else {

				inspectMaterial( obj.material, meshName );

			}

		}

	};

	if ( typeof root.traverse === 'function' ) {

		root.traverse( visit );

	} else {

		const walk = ( node ) => {

			visit( node );

			if ( node && Array.isArray( node.children ) ) {

				for ( let i = 0; i < node.children.length; i ++ ) {

					walk( node.children[ i ] );

				}

			}

		};

		walk( root );

	}

	const meanLinearAlbedo = checkedCount > 0 ? linearLumaSum / checkedCount : 0;
	const passed = chalkyMaterials.length === 0 && overlyDarkMaterials.length === 0;

	return {
		passed,
		checkedCount,
		meanLinearAlbedo,
		chalkyMaterials,
		overlyDarkMaterials,
		issues
	};

}

export {
	LIGHTING_TARGETS,
	evaluateLightingQuality,
	auditSceneAlbedos
};
