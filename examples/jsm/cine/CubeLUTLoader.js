import {
	ClampToEdgeWrapping,
	Data3DTexture,
	FloatType,
	LinearFilter,
	RGBAFormat,
	UnsignedByteType
} from 'three';

/**
 * Recursively freezes a plain configuration object or array.
 *
 * @private
 * @param {any} value - Value to freeze.
 * @return {any} The deeply frozen value.
 */
function _deepFreeze( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		for ( let i = 0; i < value.length; i ++ ) {

			_deepFreeze( value[ i ] );

		}

	} else {

		const keys = Object.keys( value );

		for ( let i = 0; i < keys.length; i ++ ) {

			_deepFreeze( value[ keys[ i ] ] );

		}

	}

	return Object.freeze( value );

}

/**
 * Clamps `x` to `[ minVal, maxVal ]`.
 *
 * @private
 * @param {number} x - Scalar value.
 * @param {number} minVal - Lower bound.
 * @param {number} maxVal - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( x, minVal, maxVal ) {

	return Math.min( maxVal, Math.max( minVal, x ) );

}

/**
 * Hermite smoothstep interpolation on `[ edge0, edge1 ]`.
 *
 * @private
 * @param {number} edge0 - Lower threshold.
 * @param {number} edge1 - Upper threshold.
 * @param {number} x - Input value.
 * @return {number} Smooth factor in `[ 0, 1 ]`.
 */
function _smoothstep( edge0, edge1, x ) {

	const t = _clamp( ( x - edge0 ) / ( edge1 - edge0 ), 0, 1 );
	return t * t * ( 3 - 2 * t );

}

/**
 * Validates that a parsed or constructed 3D LUT object has a valid cubic size and data buffer.
 *
 * @private
 * @param {Object} lut - LUT descriptor to validate.
 * @param {string} caller - Calling function name for diagnostics.
 */
function _validateLUT( lut, caller ) {

	if ( ! lut || typeof lut !== 'object' ) {

		throw new TypeError( `${ caller }(): Expected a LUT object.` );

	}

	if ( typeof lut.size !== 'number' || ! Number.isInteger( lut.size ) || lut.size < 2 ) {

		throw new RangeError( `${ caller }(): LUT size must be an integer >= 2 (received ${ lut.size }).` );

	}

	const expectedLength = lut.size * lut.size * lut.size * 3;

	if ( ! lut.data || typeof lut.data.length !== 'number' || lut.data.length !== expectedLength ) {

		const actualLength = lut.data ? lut.data.length : 0;
		throw new RangeError( `${ caller }(): Expected LUT data length ${ expectedLength } (${ lut.size }^3 * 3), found ${ actualLength }.` );

	}

}

/**
 * Validates and extracts a 3-component numeric domain bound array.
 *
 * @private
 * @param {any} arr - Candidate array.
 * @param {Array<number>} fallback - Default `[ r, g, b ]`.
 * @param {string} label - Diagnostic field name.
 * @param {string} caller - Calling function name.
 * @return {Array<number>} Validated 3-element numeric array.
 */
function _resolveDomain( arr, fallback, label, caller ) {

	if ( arr === undefined || arr === null ) {

		return [ fallback[ 0 ], fallback[ 1 ], fallback[ 2 ] ];

	}

	if ( ! Array.isArray( arr ) || arr.length !== 3 ) {

		throw new Error( `${ caller }(): ${ label } must be a 3-element numeric array.` );

	}

	const r = Number( arr[ 0 ] );
	const g = Number( arr[ 1 ] );
	const b = Number( arr[ 2 ] );

	if ( ! Number.isFinite( r ) || ! Number.isFinite( g ) || ! Number.isFinite( b ) ) {

		throw new Error( `${ caller }(): ${ label } must contain finite numbers.` );

	}

	return [ r, g, b ];

}

/**
 * C1-smooth pivot film S-curve with highlight shoulder compression and subtle matte toe lift.
 * Strictly monotonic on `[0, 1]`.
 *
 * @private
 * @param {number} x - Channel input in `[0, 1]`.
 * @param {number} contrast - Midtone pivot contrast exponent (`> 0`).
 * @param {number} pivot - Inflection point in `(0, 1)`.
 * @param {number} shoulder - Rational highlight shoulder compression factor (`>= 0`).
 * @param {number} toeLift - Subtle print-stock black toe floor in `[0, 0.05]`.
 * @return {number} Tone-mapped channel value in `[0, 1]`.
 */
function _filmToneCurve( x, contrast, pivot, shoulder, toeLift ) {

	const v = _clamp( x, 0, 1 );
	let y;

	if ( v <= pivot ) {

		y = pivot * Math.pow( v / pivot, contrast );

	} else {

		y = 1.0 - ( 1.0 - pivot ) * Math.pow( ( 1.0 - v ) / ( 1.0 - pivot ), contrast );

	}

	if ( shoulder > 0 ) {

		y = ( y * ( 1.0 + shoulder ) ) / ( 1.0 + shoulder * y );

	}

	if ( toeLift > 0 ) {

		y = toeLift + ( 1.0 - toeLift ) * y;

	}

	return _clamp( y, 0, 1 );

}

// Blender 4.0+ / Troy Sobotka AgX Rec.709 / Linear-sRGB Inset & Outset matrices (row-major)
const _AGX_MIN_EV = - 12.47393;
const _AGX_MAX_EV = 4.026069;
const _AGX_INV_EV_SPAN = 1.0 / ( _AGX_MAX_EV - _AGX_MIN_EV );

const _AGX_INSET_ROWS = [
	[ 0.842479062253094, 0.0784335999999992, 0.0792237451477643 ],
	[ 0.0423282422610123, 0.878468636469772, 0.0791661274605434 ],
	[ 0.0423756549057051, 0.0784336, 0.879142973793104 ]
];

const _AGX_OUTSET_ROWS = [
	[ 1.19687900512017, - 0.0980208811401368, - 0.0990297440797205 ],
	[ - 0.0528968517574562, 1.15190312990417, - 0.0989611768448433 ],
	[ - 0.0529716355144438, - 0.0980434501171241, 1.15107367264116 ]
];

/**
 * 6th-order Blender 4.0 AgX default sigmoid contrast approximation.
 *
 * @private
 * @param {number} x - Normalized log2 AgX channel value in `[ 0, 1 ]`.
 * @return {number} Contrast-shaped channel value clamped to `[ 0, 1 ]`.
 */
function _agxContrastCurve( x ) {

	const x2 = x * x;
	const x4 = x2 * x2;
	return _clamp(
		15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232,
		0.0,
		1.0
	);

}

/**
 * Smoothly expands a `[ 0, 1 ]` LUT input channel into linear scene radiance spanning
 * `[ 0, 2^maxEv ]` while anchoring mid-gray near 18% linear reflectance so the exact
 * Blender 4.0 AgX inset/log2/sigmoid/outset transform operates cleanly over `[ 0, 1 ]`.
 *
 * @private
 * @param {number} u - Normalized LUT lattice coordinate in `[ 0, 1 ]`.
 * @return {number} Expanded linear scene radiance.
 */
function _expandAgXLUTDomain( u ) {

	const c = _clamp( u, 0.0, 1.0 );
	const c2 = c * c;
	return Math.pow( c, 2.2 ) * ( 0.72 + 15.57 * c2 * c2 * c );

}

/**
 * Evaluates a Blender 4.x AgX Filmic 3D LUT preset (`BLENDER_AGX`, `BLENDER_AGX_PUNCHY`)
 * using the exact Rec.709 inset matrix, 16.5-stop log2 encoding, 6th-order sigmoid contrast
 * curve, outset matrix, and optional ASC CDL look parameters.
 *
 * @private
 * @param {Object} preset - Frozen AgX preset entry from `FILM_LUT_PRESETS`.
 * @param {number} r - Input red in `[ 0, 1 ]`.
 * @param {number} g - Input green in `[ 0, 1 ]`.
 * @param {number} b - Input blue in `[ 0, 1 ]`.
 * @param {Float32Array} out - Output LUT buffer.
 * @param {number} offset - Write offset into `out`.
 */
function _evaluateBlenderAgX( preset, r, g, b, out, offset ) {

	const er = _expandAgXLUTDomain( r );
	const eg = _expandAgXLUTDomain( g );
	const eb = _expandAgXLUTDomain( b );

	// 1. Blender 4.0 AgX Inset matrix
	const ir = _AGX_INSET_ROWS[ 0 ][ 0 ] * er + _AGX_INSET_ROWS[ 0 ][ 1 ] * eg + _AGX_INSET_ROWS[ 0 ][ 2 ] * eb;
	const ig = _AGX_INSET_ROWS[ 1 ][ 0 ] * er + _AGX_INSET_ROWS[ 1 ][ 1 ] * eg + _AGX_INSET_ROWS[ 1 ][ 2 ] * eb;
	const ib = _AGX_INSET_ROWS[ 2 ][ 0 ] * er + _AGX_INSET_ROWS[ 2 ][ 1 ] * eg + _AGX_INSET_ROWS[ 2 ][ 2 ] * eb;

	// 2. AgX Log2 encoding over [-12.47393, 4.026069] EV
	const lr = ( _clamp( Math.log2( Math.max( ir, 1e-10 ) ), _AGX_MIN_EV, _AGX_MAX_EV ) - _AGX_MIN_EV ) * _AGX_INV_EV_SPAN;
	const lg = ( _clamp( Math.log2( Math.max( ig, 1e-10 ) ), _AGX_MIN_EV, _AGX_MAX_EV ) - _AGX_MIN_EV ) * _AGX_INV_EV_SPAN;
	const lb = ( _clamp( Math.log2( Math.max( ib, 1e-10 ) ), _AGX_MIN_EV, _AGX_MAX_EV ) - _AGX_MIN_EV ) * _AGX_INV_EV_SPAN;

	// 3. 6th-order Blender AgX sigmoid contrast curve
	const cr = _agxContrastCurve( lr );
	const cg = _agxContrastCurve( lg );
	const cb = _agxContrastCurve( lb );

	// 4. AgX Outset matrix back into Rec.709 display-encoded space
	const or0 = _clamp( _AGX_OUTSET_ROWS[ 0 ][ 0 ] * cr + _AGX_OUTSET_ROWS[ 0 ][ 1 ] * cg + _AGX_OUTSET_ROWS[ 0 ][ 2 ] * cb, 0.0, 1.0 );
	const og0 = _clamp( _AGX_OUTSET_ROWS[ 1 ][ 0 ] * cr + _AGX_OUTSET_ROWS[ 1 ][ 1 ] * cg + _AGX_OUTSET_ROWS[ 1 ][ 2 ] * cb, 0.0, 1.0 );
	const ob0 = _clamp( _AGX_OUTSET_ROWS[ 2 ][ 0 ] * cr + _AGX_OUTSET_ROWS[ 2 ][ 1 ] * cg + _AGX_OUTSET_ROWS[ 2 ][ 2 ] * cb, 0.0, 1.0 );

	// 5. Blender AgX Look ASC CDL (power + Rec.709 saturation)
	const power = preset.contrast;
	const pr = or0 > 1e-6 ? Math.pow( or0, power ) : 0.0;
	const pg = og0 > 1e-6 ? Math.pow( og0, power ) : 0.0;
	const pb = ob0 > 1e-6 ? Math.pow( ob0, power ) : 0.0;

	const lw = preset.lumaWeights;
	const luma = lw[ 0 ] * pr + lw[ 1 ] * pg + lw[ 2 ] * pb;
	const sat = preset.saturation;

	out[ offset ] = _clamp( luma + ( pr - luma ) * sat, 0.0, 1.0 );
	out[ offset + 1 ] = _clamp( luma + ( pg - luma ) * sat, 0.0, 1.0 );
	out[ offset + 2 ] = _clamp( luma + ( pb - luma ) * sat, 0.0, 1.0 );

}

/**
 * Evaluates a physically modeled cinema print film stock color transform on an RGB triplet.
 *
 * @private
 * @param {Object} preset - Frozen preset entry from `FILM_LUT_PRESETS`.
 * @param {number} r - Input red in `[0, 1]`.
 * @param {number} g - Input green in `[0, 1]`.
 * @param {number} b - Input blue in `[0, 1]`.
 * @param {Float32Array} out - Output LUT buffer.
 * @param {number} offset - Write offset into `out`.
 */
function _evaluateFilmStock( preset, r, g, b, out, offset ) {

	if ( preset.transform === 'agx' ) {

		_evaluateBlenderAgX( preset, r, g, b, out, offset );
		return;

	}

	// 1. Print-stock dye crosstalk / gamut color matrix (rows sum to 1.0 so neutral grays stay unshifted)
	const m = preset.matrix;
	const r1 = _clamp( m[ 0 ][ 0 ] * r + m[ 0 ][ 1 ] * g + m[ 0 ][ 2 ] * b, 0, 1 );
	const g1 = _clamp( m[ 1 ][ 0 ] * r + m[ 1 ][ 1 ] * g + m[ 1 ][ 2 ] * b, 0, 1 );
	const b1 = _clamp( m[ 2 ][ 0 ] * r + m[ 2 ][ 1 ] * g + m[ 2 ][ 2 ] * b, 0, 1 );

	// 2. Luminance & emulsion saturation (with smooth highlight dye-shoulder desaturation)
	const lw = preset.lumaWeights;
	const luma = lw[ 0 ] * r1 + lw[ 1 ] * g1 + lw[ 2 ] * b1;

	let r2;
	let g2;
	let b2;

	if ( preset.monochrome ) {

		r2 = luma;
		g2 = luma;
		b2 = luma;

	} else {

		const hlDesat = 1.0 - preset.highlightDesat * _smoothstep( 0.62, 1.0, luma );
		const effSat = preset.saturation * hlDesat;
		r2 = _clamp( luma + ( r1 - luma ) * effSat, 0, 1 );
		g2 = _clamp( luma + ( g1 - luma ) * effSat, 0, 1 );
		b2 = _clamp( luma + ( b1 - luma ) * effSat, 0, 1 );

	}

	// 3. Per-channel filmic S-curve (toe + pivot contrast + highlight shoulder rolloff)
	const r3 = _filmToneCurve( r2, preset.contrast, preset.pivot, preset.shoulder, preset.toeLift );
	const g3 = _filmToneCurve( g2, preset.contrast, preset.pivot, preset.shoulder, preset.toeLift );
	const b3 = _filmToneCurve( b2, preset.contrast, preset.pivot, preset.shoulder, preset.toeLift );

	// 4. Three-zone cinema print split-toning (shadows, midtones, highlights) with black & white endpoint guards
	const yLuma = 0.2126 * r3 + 0.7152 * g3 + 0.0722 * b3;
	const shadowW = _smoothstep( 0.02, 0.22, yLuma ) * ( 1.0 - _smoothstep( 0.22, 0.52, yLuma ) );
	const midW = _smoothstep( 0.15, 0.45, yLuma ) * ( 1.0 - _smoothstep( 0.55, 0.85, yLuma ) );
	const highW = _smoothstep( 0.45, 0.78, yLuma ) * ( 1.0 - 0.85 * _smoothstep( 0.86, 1.0, yLuma ) );

	const st = preset.shadowTint;
	const mt = preset.midtoneTint;
	const ht = preset.highlightTint;

	out[ offset ] = _clamp( r3 + st[ 0 ] * shadowW + mt[ 0 ] * midW + ht[ 0 ] * highW, 0, 1 );
	out[ offset + 1 ] = _clamp( g3 + st[ 1 ] * shadowW + mt[ 1 ] * midW + ht[ 1 ] * highW, 0, 1 );
	out[ offset + 2 ] = _clamp( b3 + st[ 2 ] * shadowW + mt[ 2 ] * midW + ht[ 2 ] * highW, 0, 1 );

}

/**
 * Deeply frozen catalog of procedurally synthesized cinema print film stock and Blender AgX 3D LUT presets.
 *
 * @constant
 * @type {Object<string, Object>}
 */
const FILM_LUT_PRESETS = _deepFreeze( {

	KODAK_2383: {
		name: 'KODAK_2383',
		title: 'Kodak 2383 Print',
		description: 'Warm golden highlights, rich cyan-teal shadow print curve, and classic Vision3 dye separation.',
		contrast: 1.24,
		pivot: 0.46,
		shoulder: 0.14,
		toeLift: 0.006,
		saturation: 1.12,
		highlightDesat: 0.22,
		monochrome: false,
		lumaWeights: [ 0.2126, 0.7152, 0.0722 ],
		matrix: [
			[ 1.06, - 0.04, - 0.02 ],
			[ - 0.02, 1.02, 0.00 ],
			[ - 0.03, 0.01, 1.02 ]
		],
		shadowTint: [ - 0.028, 0.008, 0.026 ],
		midtoneTint: [ 0.010, 0.004, - 0.010 ],
		highlightTint: [ 0.042, 0.014, - 0.038 ]
	},

	FUJI_3513: {
		name: 'FUJI_3513',
		title: 'Fuji 3513 Print',
		description: 'Emerald-jade greens, cool slate shadows, and soft creamy skin-tone highlight rolloff.',
		contrast: 1.14,
		pivot: 0.48,
		shoulder: 0.22,
		toeLift: 0.008,
		saturation: 1.06,
		highlightDesat: 0.28,
		monochrome: false,
		lumaWeights: [ 0.2126, 0.7152, 0.0722 ],
		matrix: [
			[ 0.96, 0.05, - 0.01 ],
			[ - 0.03, 1.08, - 0.05 ],
			[ - 0.02, 0.06, 0.96 ]
		],
		shadowTint: [ - 0.018, 0.016, 0.016 ],
		midtoneTint: [ - 0.008, 0.014, - 0.004 ],
		highlightTint: [ 0.010, 0.008, - 0.012 ]
	},

	ARRI_LOGC_REC709: {
		name: 'ARRI_LOGC_REC709',
		title: 'ARRI LogC to Rec709',
		description: 'Wide-gamut neutral cinematic S-curve preserving exact achromatic balance with smooth highlight rolloff.',
		contrast: 1.18,
		pivot: 0.44,
		shoulder: 0.26,
		toeLift: 0.0,
		saturation: 1.04,
		highlightDesat: 0.18,
		monochrome: false,
		lumaWeights: [ 0.2126, 0.7152, 0.0722 ],
		matrix: [
			[ 1.03, - 0.02, - 0.01 ],
			[ - 0.01, 1.02, - 0.01 ],
			[ 0.00, - 0.01, 1.01 ]
		],
		shadowTint: [ 0.0, 0.0, 0.0 ],
		midtoneTint: [ 0.0, 0.0, 0.0 ],
		highlightTint: [ 0.0, 0.0, 0.0 ]
	},

	BLEACH_BYPASS: {
		name: 'BLEACH_BYPASS',
		title: 'Bleach Bypass ENR',
		description: 'Silver-retention bleach bypass with heavily desaturated dyes and punchy high-contrast metallic depth.',
		contrast: 1.52,
		pivot: 0.47,
		shoulder: 0.10,
		toeLift: 0.0,
		saturation: 0.36,
		highlightDesat: 0.35,
		monochrome: false,
		lumaWeights: [ 0.2126, 0.7152, 0.0722 ],
		matrix: [
			[ 1.00, 0.00, 0.00 ],
			[ 0.00, 1.00, 0.00 ],
			[ 0.00, 0.00, 1.00 ]
		],
		shadowTint: [ - 0.014, - 0.004, 0.014 ],
		midtoneTint: [ - 0.004, 0.000, 0.004 ],
		highlightTint: [ 0.012, 0.010, 0.004 ]
	},

	TEAL_ORANGE: {
		name: 'TEAL_ORANGE',
		title: 'Blockbuster Teal and Orange',
		description: 'Bold complementary split-tone pushing shadows to deep cyan-teal and skin highlights to golden orange.',
		contrast: 1.28,
		pivot: 0.48,
		shoulder: 0.12,
		toeLift: 0.004,
		saturation: 1.18,
		highlightDesat: 0.14,
		monochrome: false,
		lumaWeights: [ 0.2126, 0.7152, 0.0722 ],
		matrix: [
			[ 1.08, 0.02, - 0.10 ],
			[ - 0.02, 1.00, 0.02 ],
			[ - 0.08, 0.06, 1.02 ]
		],
		shadowTint: [ - 0.062, 0.020, 0.066 ],
		midtoneTint: [ 0.024, 0.004, - 0.026 ],
		highlightTint: [ 0.068, 0.022, - 0.072 ]
	},

	NOIR_SILVER: {
		name: 'NOIR_SILVER',
		title: 'Noir Silver Selenium',
		description: 'High-contrast panchromatic silver-halide monochrome with a subtle warm selenium highlight tint.',
		contrast: 1.48,
		pivot: 0.45,
		shoulder: 0.16,
		toeLift: 0.0,
		saturation: 0.0,
		highlightDesat: 0.0,
		monochrome: true,
		lumaWeights: [ 0.30, 0.59, 0.11 ],
		matrix: [
			[ 1.00, 0.00, 0.00 ],
			[ 0.00, 1.00, 0.00 ],
			[ 0.00, 0.00, 1.00 ]
		],
		shadowTint: [ - 0.004, - 0.002, 0.006 ],
		midtoneTint: [ 0.004, 0.002, - 0.004 ],
		highlightTint: [ 0.026, 0.012, - 0.020 ]
	},

	BLENDER_AGX: {
		name: 'BLENDER_AGX',
		title: 'Blender 4.0 AgX Base',
		description: 'Blender 4.x / Troy Sobotka AgX Rec.709 filmic transform with smooth highlight desaturation toward white.',
		transform: 'agx',
		contrast: 1.0,
		pivot: 0.5,
		shoulder: 0.0,
		toeLift: 0.0,
		saturation: 1.0,
		highlightDesat: 0.0,
		monochrome: false,
		lumaWeights: [ 0.2126, 0.7152, 0.0722 ],
		matrix: [
			[ 0.842479062253094, 0.0784335999999992, 0.0792237451477643 ],
			[ 0.0423282422610123, 0.878468636469772, 0.0791661274605434 ],
			[ 0.0423756549057051, 0.0784336, 0.879142973793104 ]
		],
		shadowTint: [ 0.0, 0.0, 0.0 ],
		midtoneTint: [ 0.0, 0.0, 0.0 ],
		highlightTint: [ 0.0, 0.0, 0.0 ]
	},

	BLENDER_AGX_PUNCHY: {
		name: 'BLENDER_AGX_PUNCHY',
		title: 'Blender 4.0 AgX Punchy',
		description: 'Official Blender 4.x AgX Punchy look (power 1.35, saturation 1.4) with deep filmic contrast and warm highlight rolloff.',
		transform: 'agx',
		contrast: 1.35,
		pivot: 0.5,
		shoulder: 0.0,
		toeLift: 0.0,
		saturation: 1.4,
		highlightDesat: 0.0,
		monochrome: false,
		lumaWeights: [ 0.2126, 0.7152, 0.0722 ],
		matrix: [
			[ 0.842479062253094, 0.0784335999999992, 0.0792237451477643 ],
			[ 0.0423282422610123, 0.878468636469772, 0.0791661274605434 ],
			[ 0.0423756549057051, 0.0784336, 0.879142973793104 ]
		],
		shadowTint: [ 0.0, 0.0, 0.0 ],
		midtoneTint: [ 0.0, 0.0, 0.0 ],
		highlightTint: [ 0.0, 0.0, 0.0 ]
	}

} );

const FILM_LUT_PRESET_NAMES = Object.freeze( Object.keys( FILM_LUT_PRESETS ) );

/**
 * Parses an industry-standard Adobe / DaVinci Resolve `.cube` 3D LUT text payload.
 *
 * Supports `TITLE`, `LUT_3D_SIZE`, `DOMAIN_MIN`, `DOMAIN_MAX`, `#` comments (full-line
 * and inline), blank lines, and float/scientific-notation RGB triplets in standard
 * R-fastest, G-middle, B-slowest lattice order. Strictly enforces `size >= 2` and exact
 * `size^3` RGB triplet count.
 *
 * @param {string} text - Raw `.cube` file text.
 * @return {{title:string,size:number,domainMin:Array<number>,domainMax:Array<number>,data:Float32Array}} Parsed 3D LUT descriptor.
 */
function parseCubeLUT( text ) {

	if ( typeof text !== 'string' ) {

		throw new TypeError( 'parseCubeLUT(): Expected a string containing .cube LUT text.' );

	}

	const lines = text.split( /\r?\n/ );

	let title = '';
	let size = null;
	const domainMin = [ 0, 0, 0 ];
	const domainMax = [ 1, 1, 1 ];
	const values = [];

	for ( let lineIndex = 0; lineIndex < lines.length; lineIndex ++ ) {

		const rawLine = lines[ lineIndex ].trim();

		if ( rawLine.length === 0 || rawLine.startsWith( '#' ) ) continue;

		// Parse TITLE before stripping '#' so quoted titles may contain '#' characters
		if ( /^TITLE(?:\s|$)/.test( rawLine ) ) {

			const quotedMatch = /^TITLE\s+"([^"]*)"(?:\s*(?:#.*)?)?$/.exec( rawLine );

			if ( quotedMatch !== null ) {

				title = quotedMatch[ 1 ];

			} else {

				const rest = rawLine.slice( 5 ).replace( /#.*$/, '' ).trim();
				title = rest;

			}

			continue;

		}

		// Strip inline comments for non-TITLE header keywords and data lines
		const cleanLine = rawLine.replace( /#.*$/, '' ).trim();
		if ( cleanLine.length === 0 ) continue;

		const tokens = cleanLine.split( /\s+/ );
		const keyword = tokens[ 0 ];

		if ( keyword === 'LUT_1D_SIZE' ) {

			throw new Error( `parseCubeLUT(): 1D LUTs (LUT_1D_SIZE) are not supported (line ${ lineIndex + 1 }); expected LUT_3D_SIZE.` );

		}

		if ( keyword === 'LUT_3D_SIZE' ) {

			if ( tokens.length !== 2 ) {

				throw new Error( `parseCubeLUT(): Invalid LUT_3D_SIZE declaration on line ${ lineIndex + 1 }.` );

			}

			const parsedSize = Number( tokens[ 1 ] );

			if ( ! Number.isInteger( parsedSize ) || parsedSize < 2 ) {

				throw new Error( `parseCubeLUT(): LUT_3D_SIZE must be an integer >= 2 (got "${ tokens[ 1 ] }" on line ${ lineIndex + 1 }).` );

			}

			if ( size !== null && size !== parsedSize ) {

				throw new Error( `parseCubeLUT(): Conflicting duplicate LUT_3D_SIZE on line ${ lineIndex + 1 }.` );

			}

			size = parsedSize;
			continue;

		}

		if ( keyword === 'DOMAIN_MIN' ) {

			if ( tokens.length !== 4 ) {

				throw new Error( `parseCubeLUT(): DOMAIN_MIN requires 3 numeric values (line ${ lineIndex + 1 }).` );

			}

			const r = Number( tokens[ 1 ] );
			const g = Number( tokens[ 2 ] );
			const b = Number( tokens[ 3 ] );

			if ( ! Number.isFinite( r ) || ! Number.isFinite( g ) || ! Number.isFinite( b ) ) {

				throw new Error( `parseCubeLUT(): Non-numeric DOMAIN_MIN value on line ${ lineIndex + 1 }.` );

			}

			domainMin[ 0 ] = r;
			domainMin[ 1 ] = g;
			domainMin[ 2 ] = b;
			continue;

		}

		if ( keyword === 'DOMAIN_MAX' ) {

			if ( tokens.length !== 4 ) {

				throw new Error( `parseCubeLUT(): DOMAIN_MAX requires 3 numeric values (line ${ lineIndex + 1 }).` );

			}

			const r = Number( tokens[ 1 ] );
			const g = Number( tokens[ 2 ] );
			const b = Number( tokens[ 3 ] );

			if ( ! Number.isFinite( r ) || ! Number.isFinite( g ) || ! Number.isFinite( b ) ) {

				throw new Error( `parseCubeLUT(): Non-numeric DOMAIN_MAX value on line ${ lineIndex + 1 }.` );

			}

			domainMax[ 0 ] = r;
			domainMax[ 1 ] = g;
			domainMax[ 2 ] = b;
			continue;

		}

		// Data line: must contain exactly 3 finite numeric RGB values
		if ( tokens.length !== 3 ) {

			throw new Error( `parseCubeLUT(): Expected 3 RGB floats on line ${ lineIndex + 1 }, found "${ cleanLine }".` );

		}

		const r = Number( tokens[ 0 ] );
		const g = Number( tokens[ 1 ] );
		const b = Number( tokens[ 2 ] );

		if ( ! Number.isFinite( r ) || ! Number.isFinite( g ) || ! Number.isFinite( b ) ) {

			throw new Error( `parseCubeLUT(): Invalid RGB float triplet on line ${ lineIndex + 1 }: "${ cleanLine }".` );

		}

		values.push( r, g, b );

	}

	if ( size === null ) {

		throw new Error( 'parseCubeLUT(): Missing LUT_3D_SIZE header.' );

	}

	for ( let c = 0; c < 3; c ++ ) {

		if ( domainMin[ c ] >= domainMax[ c ] ) {

			throw new Error( `parseCubeLUT(): Invalid input domain on channel ${ c } (DOMAIN_MIN ${ domainMin[ c ] } >= DOMAIN_MAX ${ domainMax[ c ] }).` );

		}

	}

	const expectedEntries = size * size * size;
	const actualEntries = values.length / 3;

	if ( actualEntries !== expectedEntries ) {

		throw new Error( `parseCubeLUT(): Expected ${ expectedEntries } RGB entries for LUT_3D_SIZE ${ size }, found ${ actualEntries }.` );

	}

	return {
		title,
		size,
		domainMin,
		domainMax,
		data: Float32Array.from( values )
	};

}

/**
 * Serializes a 3D LUT descriptor back into an industry-standard Adobe / DaVinci Resolve
 * `.cube` text document suitable for export to DaVinci Resolve, Premiere Pro, or Blender.
 *
 * @param {Object} lut - LUT descriptor `{ title, size, domainMin, domainMax, data }`.
 * @param {Object} [options={}] - Serialization options.
 * @param {number} [options.precision=7] - Decimal digits per float clamped to `[1, 9]`.
 * @return {string} Valid `.cube` file text.
 */
function serializeCubeLUT( lut, options = {} ) {

	_validateLUT( lut, 'serializeCubeLUT' );

	const opts = options || {};
	const precision = typeof opts.precision === 'number' && Number.isFinite( opts.precision )
		? Math.min( 9, Math.max( 1, Math.round( opts.precision ) ) )
		: 7;

	const domainMin = _resolveDomain( lut.domainMin, [ 0, 0, 0 ], 'domainMin', 'serializeCubeLUT' );
	const domainMax = _resolveDomain( lut.domainMax, [ 1, 1, 1 ], 'domainMax', 'serializeCubeLUT' );

	for ( let c = 0; c < 3; c ++ ) {

		if ( domainMin[ c ] >= domainMax[ c ] ) {

			throw new Error( `serializeCubeLUT(): Invalid domain on channel ${ c } (domainMin >= domainMax).` );

		}

	}

	const lines = [ '# Created by Rusty3JS CubeLUTLoader' ];

	if ( typeof lut.title === 'string' && lut.title.length > 0 ) {

		const safeTitle = lut.title.replace( /[\r\n"]/g, ' ' ).trim();
		lines.push( `TITLE "${ safeTitle }"` );

	}

	lines.push( `LUT_3D_SIZE ${ lut.size }` );
	lines.push( `DOMAIN_MIN ${ domainMin[ 0 ].toFixed( precision ) } ${ domainMin[ 1 ].toFixed( precision ) } ${ domainMin[ 2 ].toFixed( precision ) }` );
	lines.push( `DOMAIN_MAX ${ domainMax[ 0 ].toFixed( precision ) } ${ domainMax[ 1 ].toFixed( precision ) } ${ domainMax[ 2 ].toFixed( precision ) }` );
	lines.push( '' );

	const data = lut.data;
	const entryCount = lut.size * lut.size * lut.size;

	for ( let i = 0; i < entryCount; i ++ ) {

		const off = i * 3;
		lines.push(
			`${ Number( data[ off ] ).toFixed( precision ) } ${ Number( data[ off + 1 ] ).toFixed( precision ) } ${ Number( data[ off + 2 ] ).toFixed( precision ) }`
		);

	}

	return lines.join( '\n' ) + '\n';

}

/**
 * Packs a parsed or generated 3D LUT (`Float32Array` RGB triplets) into a Three.js
 * {@link Data3DTexture} configured for linear trilinear GPU sampling (`RGBAFormat`,
 * `UnsignedByteType` or `FloatType`, `LinearFilter`, `ClampToEdgeWrapping`,
 * `generateMipmaps = false`, `needsUpdate = true`).
 *
 * Defaults to `UnsignedByteType` (`rgba8unorm`) to match Three.js `LUTCubeLoader` and
 * guarantee hardware trilinear filtering across all WebGPU devices (including GPUs without
 * `float32-filterable`). Pass `{ type: FloatType }` for full 32-bit float texel storage.
 *
 * @param {Object} lut - LUT descriptor `{ title, size, domainMin, domainMax, data }`.
 * @param {Object} [options={}] - Texture packing options.
 * @param {(UnsignedByteType|FloatType)} [options.type=UnsignedByteType] - Backing texel storage type.
 * @return {Data3DTexture} Ready-to-sample 3D LUT texture.
 */
function createLUTTexture3D( lut, options = {} ) {

	_validateLUT( lut, 'createLUTTexture3D' );

	const opts = options || {};
	const type = opts.type !== undefined ? opts.type : UnsignedByteType;

	if ( type !== FloatType && type !== UnsignedByteType ) {

		throw new Error( `createLUTTexture3D(): Unsupported texture type "${ type }". Expected FloatType or UnsignedByteType.` );

	}

	const size = lut.size;
	const src = lut.data;
	const texelCount = size * size * size;
	let rgba;

	if ( type === UnsignedByteType ) {

		rgba = new Uint8Array( texelCount * 4 );

		for ( let i = 0; i < texelCount; i ++ ) {

			const s = i * 3;
			const d = i * 4;
			rgba[ d ] = Math.round( _clamp( src[ s ], 0, 1 ) * 255 );
			rgba[ d + 1 ] = Math.round( _clamp( src[ s + 1 ], 0, 1 ) * 255 );
			rgba[ d + 2 ] = Math.round( _clamp( src[ s + 2 ], 0, 1 ) * 255 );
			rgba[ d + 3 ] = 255;

		}

	} else {

		rgba = new Float32Array( texelCount * 4 );

		for ( let i = 0; i < texelCount; i ++ ) {

			const s = i * 3;
			const d = i * 4;
			rgba[ d ] = src[ s ];
			rgba[ d + 1 ] = src[ s + 1 ];
			rgba[ d + 2 ] = src[ s + 2 ];
			rgba[ d + 3 ] = 1.0;

		}

	}

	const texture = new Data3DTexture( rgba, size, size, size );
	texture.format = RGBAFormat;
	texture.type = type;
	texture.magFilter = LinearFilter;
	texture.minFilter = LinearFilter;
	texture.wrapS = ClampToEdgeWrapping;
	texture.wrapT = ClampToEdgeWrapping;
	texture.wrapR = ClampToEdgeWrapping;
	texture.generateMipmaps = false;
	texture.flipY = false;
	texture.needsUpdate = true;

	if ( typeof lut.title === 'string' && lut.title.length > 0 ) {

		texture.name = lut.title;

	}

	return texture;

}

/**
 * Pure-CPU trilinear interpolation over a parsed or generated 3D LUT in standard Adobe
 * `.cube` lattice order (R fastest, G middle, B slowest), honoring `domainMin` and `domainMax`.
 *
 * @param {Object} lut - LUT descriptor `{ size, domainMin, domainMax, data }`.
 * @param {number} r - Input red value.
 * @param {number} g - Input green value.
 * @param {number} b - Input blue value.
 * @param {Array<number>} [target=[ 0, 0, 0 ]] - Destination 3-element array written in-place.
 * @return {Array<number>} The `target` array containing interpolated `[ R, G, B ]`.
 */
function sampleLUT3D( lut, r, g, b, target = [ 0, 0, 0 ] ) {

	_validateLUT( lut, 'sampleLUT3D' );

	const size = lut.size;
	const data = lut.data;
	const dMin = lut.domainMin || [ 0, 0, 0 ];
	const dMax = lut.domainMax || [ 1, 1, 1 ];

	const spanR = dMax[ 0 ] - dMin[ 0 ];
	const spanG = dMax[ 1 ] - dMin[ 1 ];
	const spanB = dMax[ 2 ] - dMin[ 2 ];

	const u = _clamp( spanR > 0 ? ( r - dMin[ 0 ] ) / spanR : 0, 0, 1 );
	const v = _clamp( spanG > 0 ? ( g - dMin[ 1 ] ) / spanG : 0, 0, 1 );
	const w = _clamp( spanB > 0 ? ( b - dMin[ 2 ] ) / spanB : 0, 0, 1 );

	const maxIdx = size - 1;
	const fx = u * maxIdx;
	const fy = v * maxIdx;
	const fz = w * maxIdx;

	const x0 = Math.floor( fx );
	const y0 = Math.floor( fy );
	const z0 = Math.floor( fz );

	const x1 = Math.min( x0 + 1, maxIdx );
	const y1 = Math.min( y0 + 1, maxIdx );
	const z1 = Math.min( z0 + 1, maxIdx );

	const tx = fx - x0;
	const ty = fy - y0;
	const tz = fz - z0;

	const strideY = size * 3;
	const strideZ = size * size * 3;

	const i000 = x0 * 3 + y0 * strideY + z0 * strideZ;
	const i100 = x1 * 3 + y0 * strideY + z0 * strideZ;
	const i010 = x0 * 3 + y1 * strideY + z0 * strideZ;
	const i110 = x1 * 3 + y1 * strideY + z0 * strideZ;
	const i001 = x0 * 3 + y0 * strideY + z1 * strideZ;
	const i101 = x1 * 3 + y0 * strideY + z1 * strideZ;
	const i011 = x0 * 3 + y1 * strideY + z1 * strideZ;
	const i111 = x1 * 3 + y1 * strideY + z1 * strideZ;

	for ( let c = 0; c < 3; c ++ ) {

		const c00 = data[ i000 + c ] + ( data[ i100 + c ] - data[ i000 + c ] ) * tx;
		const c10 = data[ i010 + c ] + ( data[ i110 + c ] - data[ i010 + c ] ) * tx;
		const c01 = data[ i001 + c ] + ( data[ i101 + c ] - data[ i001 + c ] ) * tx;
		const c11 = data[ i011 + c ] + ( data[ i111 + c ] - data[ i011 + c ] ) * tx;

		const c0 = c00 + ( c10 - c00 ) * ty;
		const c1 = c01 + ( c11 - c01 ) * ty;

		target[ c ] = c0 + ( c1 - c0 ) * tz;

	}

	return target;

}

/**
 * Procedurally synthesizes a physically modeled cinema print film stock 3D LUT and
 * packs it into a ready-to-use Three.js {@link Data3DTexture}.
 *
 * @param {string} presetName - Preset key from `FILM_LUT_PRESETS` (`KODAK_2383`, `FUJI_3513`, `ARRI_LOGC_REC709`, `BLEACH_BYPASS`, `TEAL_ORANGE`, `NOIR_SILVER`, `BLENDER_AGX`, or `BLENDER_AGX_PUNCHY`).
 * @param {number} [size=17] - Cubic LUT lattice resolution (`>= 2`, e.g. `17`, `33`, or `65`).
 * @param {Object} [options={}] - Optional texture options forwarded to {@link createLUTTexture3D}.
 * @return {{lut:{title:string,size:number,domainMin:Array<number>,domainMax:Array<number>,data:Float32Array},texture:Data3DTexture}} Synthesized LUT descriptor and `Data3DTexture`.
 */
function createFilmLUT( presetName, size = 17, options = {} ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( `createFilmLUT(): Unknown film stock preset "${ presetName }". Available presets: ${ FILM_LUT_PRESET_NAMES.join( ', ' ) }.` );

	}

	const key = presetName.trim().toUpperCase();
	const preset = FILM_LUT_PRESETS[ key ];

	if ( ! preset ) {

		throw new Error( `createFilmLUT(): Unknown film stock preset "${ presetName }". Available presets: ${ FILM_LUT_PRESET_NAMES.join( ', ' ) }.` );

	}

	if ( typeof size !== 'number' || ! Number.isInteger( size ) || size < 2 ) {

		throw new RangeError( `createFilmLUT(): LUT size must be an integer >= 2 (received ${ size }).` );

	}

	const data = new Float32Array( size * size * size * 3 );
	const invMax = 1.0 / ( size - 1 );

	let offset = 0;

	// Standard Adobe .cube lattice ordering: R varies fastest, G middle, B slowest
	for ( let ib = 0; ib < size; ib ++ ) {

		const b = ib * invMax;

		for ( let ig = 0; ig < size; ig ++ ) {

			const g = ig * invMax;

			for ( let ir = 0; ir < size; ir ++ ) {

				const r = ir * invMax;
				_evaluateFilmStock( preset, r, g, b, data, offset );
				offset += 3;

			}

		}

	}

	const lut = {
		title: preset.title,
		size,
		domainMin: [ 0, 0, 0 ],
		domainMax: [ 1, 1, 1 ],
		data
	};

	const texture = createLUTTexture3D( lut, options );

	return { lut, texture };

}

export {
	FILM_LUT_PRESETS,
	parseCubeLUT,
	serializeCubeLUT,
	createLUTTexture3D,
	createFilmLUT,
	sampleLUT3D
};
