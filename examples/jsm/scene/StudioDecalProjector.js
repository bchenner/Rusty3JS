/**
 * 3D Alpha-Masked Decal, Sticker & Surface Weathering Projector for Rusty3JS v0.8.0.
 *
 * Brings Blender Shrinkwrap Decals, UE5 Deferred Decals, and Substance Painter Stencils into
 * Rusty3JS with zero Z-fighting across both WebGL and WebGPU:
 * - {@link DECAL_PRESETS} — 7 deeply frozen studio presets (`GRAFFITI_TAG`, `SCORCH_BLAST`,
 *   `WALL_CRACK`, `MUD_SPLATTER`, `WARNING_STRIPE`, `FOOTPRINT_PAIR`, `NEON_POSTER`).
 * - {@link createDecalTexture} — Deterministic alpha-masked RGBA `DataTexture` (with optional
 *   high-DPI `CanvasTexture` upgrade in browser) featuring genuine transparent perimeters,
 *   crisp SDF geometry, procedural weathering, and built-in outlined bitmap typography.
 * - {@link StudioDecalProjector} — `Group`-based 3D projector with `stampDecal`,
 *   `stampAlongPath`, automatic `targetMesh` surface raycasting, normal alignment, and
 *   Z-fighting-free polygon offset material flags.
 *
 * 100% WebGL + WebGPU safe (imports strictly from `'three'`).
 *
 * @module StudioDecalProjector
 */

import {
	Box3,
	CanvasTexture,
	ClampToEdgeWrapping,
	Color,
	DataTexture,
	DoubleSide,
	FrontSide,
	Group,
	LinearFilter,
	LinearMipmapLinearFilter,
	Matrix3,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	PlaneGeometry,
	Quaternion,
	RGBAFormat,
	SRGBColorSpace,
	UnsignedByteType,
	Vector3
} from 'three';
import { TreeRaycaster } from '../utils/TreeRaycaster.js';

// Module-scoped scratch math objects
const _pos = new Vector3();
const _norm = new Vector3();
const _upVec = new Vector3();
const _rightVec = new Vector3();
const _tangent = new Vector3();
const _rayOrigin = new Vector3();
const _rayDir = new Vector3();
const _hitNormal = new Vector3();
const _boxCenter = new Vector3();
const _zAxis = new Vector3( 0, 0, 1 );
const _worldUpY = new Vector3( 0, 1, 0 );
const _worldUpZ = new Vector3( 0, 0, - 1 );
const _basisMat = new Matrix4();
const _invWorldMat = new Matrix4();
const _normalMat = new Matrix3();
const _rollQuat = new Quaternion();
const _raycaster = new TreeRaycaster();
const _scratchBox = new Box3();
const _scratchColor = new Color();

/**
 * Deeply frozen catalog of 7 alpha-masked 3D studio decal presets.
 *
 * @constant
 * @type {Readonly<Object<string, Readonly<Object>>>}
 */
export const DECAL_PRESETS = Object.freeze( {
	GRAFFITI_TAG: Object.freeze( {
		name: 'GRAFFITI_TAG',
		color: '#ff2e93',
		secondaryColor: '#00f0ff',
		text: 'RUSTY',
		defaultSize: Object.freeze( [ 1.6, 0.9 ] ),
		roughness: 0.72,
		metalness: 0.05,
		emissiveIntensity: 0.0
	} ),
	SCORCH_BLAST: Object.freeze( {
		name: 'SCORCH_BLAST',
		color: '#171412',
		secondaryColor: '#5c331c',
		text: '',
		defaultSize: Object.freeze( [ 1.5, 1.5 ] ),
		roughness: 0.94,
		metalness: 0.0,
		emissiveIntensity: 0.0
	} ),
	WALL_CRACK: Object.freeze( {
		name: 'WALL_CRACK',
		color: '#1b1918',
		secondaryColor: '#a69e94',
		text: '',
		defaultSize: Object.freeze( [ 1.4, 1.4 ] ),
		roughness: 0.92,
		metalness: 0.0,
		emissiveIntensity: 0.0
	} ),
	MUD_SPLATTER: Object.freeze( {
		name: 'MUD_SPLATTER',
		color: '#4f3822',
		secondaryColor: '#2a1d11',
		text: '',
		defaultSize: Object.freeze( [ 1.2, 1.2 ] ),
		roughness: 0.62,
		metalness: 0.0,
		emissiveIntensity: 0.0
	} ),
	WARNING_STRIPE: Object.freeze( {
		name: 'WARNING_STRIPE',
		color: '#f5b800',
		secondaryColor: '#181818',
		text: 'CAUTION',
		defaultSize: Object.freeze( [ 1.8, 0.55 ] ),
		roughness: 0.55,
		metalness: 0.1,
		emissiveIntensity: 0.0
	} ),
	FOOTPRINT_PAIR: Object.freeze( {
		name: 'FOOTPRINT_PAIR',
		color: '#34271c',
		secondaryColor: '#1d150f',
		text: '',
		defaultSize: Object.freeze( [ 0.55, 0.75 ] ),
		roughness: 0.88,
		metalness: 0.0,
		emissiveIntensity: 0.0
	} ),
	NEON_POSTER: Object.freeze( {
		name: 'NEON_POSTER',
		color: '#ff2bd6',
		secondaryColor: '#1ae8ff',
		text: 'STUDIO',
		defaultSize: Object.freeze( [ 0.95, 1.35 ] ),
		roughness: 0.35,
		metalness: 0.1,
		emissiveIntensity: 0.85
	} )
} );

// Compact 5x7 uppercase bitmap font (each row is a 5-bit mask, bit 4 = left column)
const _FONT_5X7 = Object.freeze( {
	'A': [ 14, 17, 17, 31, 17, 17, 17 ],
	'B': [ 30, 17, 17, 30, 17, 17, 30 ],
	'C': [ 14, 17, 16, 16, 16, 17, 14 ],
	'D': [ 30, 17, 17, 17, 17, 17, 30 ],
	'E': [ 31, 16, 16, 30, 16, 16, 31 ],
	'F': [ 31, 16, 16, 30, 16, 16, 16 ],
	'G': [ 14, 17, 16, 23, 17, 17, 14 ],
	'H': [ 17, 17, 17, 31, 17, 17, 17 ],
	'I': [ 14, 4, 4, 4, 4, 4, 14 ],
	'J': [ 7, 2, 2, 2, 18, 18, 12 ],
	'K': [ 17, 18, 20, 24, 20, 18, 17 ],
	'L': [ 16, 16, 16, 16, 16, 16, 31 ],
	'M': [ 17, 27, 21, 21, 17, 17, 17 ],
	'N': [ 17, 25, 21, 19, 17, 17, 17 ],
	'O': [ 14, 17, 17, 17, 17, 17, 14 ],
	'P': [ 30, 17, 17, 30, 16, 16, 16 ],
	'Q': [ 14, 17, 17, 17, 21, 18, 13 ],
	'R': [ 30, 17, 17, 30, 20, 18, 17 ],
	'S': [ 15, 16, 16, 14, 1, 1, 30 ],
	'T': [ 31, 4, 4, 4, 4, 4, 4 ],
	'U': [ 17, 17, 17, 17, 17, 17, 14 ],
	'V': [ 17, 17, 17, 17, 17, 10, 4 ],
	'W': [ 17, 17, 17, 21, 21, 27, 17 ],
	'X': [ 17, 17, 10, 4, 10, 17, 17 ],
	'Y': [ 17, 17, 10, 4, 4, 4, 4 ],
	'Z': [ 31, 1, 2, 4, 8, 16, 31 ],
	'0': [ 14, 17, 19, 21, 25, 17, 14 ],
	'1': [ 4, 12, 4, 4, 4, 4, 14 ],
	'2': [ 14, 17, 1, 6, 8, 16, 31 ],
	'3': [ 30, 1, 1, 14, 1, 1, 30 ],
	'4': [ 2, 6, 10, 18, 31, 2, 2 ],
	'5': [ 31, 16, 30, 1, 1, 17, 14 ],
	'6': [ 14, 16, 30, 17, 17, 17, 14 ],
	'7': [ 31, 1, 2, 4, 8, 8, 8 ],
	'8': [ 14, 17, 17, 14, 17, 17, 14 ],
	'9': [ 14, 17, 17, 15, 1, 2, 12 ],
	'-': [ 0, 0, 0, 14, 0, 0, 0 ],
	'!': [ 4, 4, 4, 4, 4, 0, 4 ],
	'.': [ 0, 0, 0, 0, 0, 0, 4 ],
	'/': [ 1, 2, 2, 4, 8, 8, 16 ],
	' ': [ 0, 0, 0, 0, 0, 0, 0 ]
} );

/**
 * Clamps `v` into `[ lo, hi ]`.
 *
 * @private
 * @param {number} v - Scalar value.
 * @param {number} lo - Lower bound.
 * @param {number} hi - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

/**
 * Hermite smoothstep interpolation.
 *
 * @private
 * @param {number} e0 - Lower edge.
 * @param {number} e1 - Upper edge.
 * @param {number} x - Sample scalar.
 * @return {number} Smoothly interpolated value in `[ 0, 1 ]`.
 */
function _smoothstep( e0, e1, x ) {

	const denom = e1 - e0;
	if ( Math.abs( denom ) < 1e-6 ) return x < e0 ? 0.0 : 1.0;
	const t = _clamp( ( x - e0 ) / denom, 0.0, 1.0 );
	return t * t * ( 3.0 - 2.0 * t );

}

/**
 * Deterministic Mulberry32 PRNG factory.
 *
 * @private
 * @param {number} seed - Unsigned integer seed.
 * @return {Function} Deterministic `[ 0, 1 )` generator.
 */
function _mulberry32( seed ) {

	let a = seed >>> 0;
	return function () {

		a = ( a + 0x6D2B79F5 ) >>> 0;
		let t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296.0;

	};

}

/**
 * Fast deterministic 2D integer hash returning `[ 0, 1 ]`.
 *
 * @private
 * @param {number} ix - Cell X.
 * @param {number} iy - Cell Y.
 * @param {number} seed - Seed.
 * @return {number} Pseudo-random scalar.
 */
function _hash2( ix, iy, seed ) {

	let h = (
		Math.imul( ix | 0, 374761393 ) +
		Math.imul( iy | 0, 668265263 ) +
		Math.imul( seed >>> 0, 1442695041 )
	) >>> 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 ) >>> 0;
	h = ( h ^ ( h >>> 16 ) ) >>> 0;
	return ( h & 0x00FFFFFF ) * ( 1.0 / 16777215.0 );

}

/**
 * Smooth 2D value noise.
 *
 * @private
 * @param {number} x - Sample X.
 * @param {number} y - Sample Y.
 * @param {number} seed - Seed.
 * @return {number} Value noise in `[ 0, 1 ]`.
 */
function _valueNoise2( x, y, seed ) {

	const ix = Math.floor( x ) | 0;
	const iy = Math.floor( y ) | 0;
	const fx = x - ix;
	const fy = y - iy;
	const sx = fx * fx * ( 3.0 - 2.0 * fx );
	const sy = fy * fy * ( 3.0 - 2.0 * fy );

	const n00 = _hash2( ix, iy, seed );
	const n10 = _hash2( ix + 1, iy, seed );
	const n01 = _hash2( ix, iy + 1, seed );
	const n11 = _hash2( ix + 1, iy + 1, seed );
	const nx0 = n00 + ( n10 - n00 ) * sx;
	const nx1 = n01 + ( n11 - n01 ) * sx;
	return nx0 + ( nx1 - nx0 ) * sy;

}

/**
 * 3-octave 2D fractional Brownian motion noise.
 *
 * @private
 * @param {number} x - Sample X.
 * @param {number} y - Sample Y.
 * @param {number} seed - Seed.
 * @return {number} Noise value in `[ 0, 1 ]`.
 */
function _fbm2( x, y, seed ) {

	let sum = 0.0;
	let amp = 0.5;
	let norm = 0.0;
	let freq = 1.0;

	for ( let o = 0; o < 3; o ++ ) {

		sum += amp * _valueNoise2( x * freq, y * freq, ( seed + Math.imul( o, 131 ) ) >>> 0 );
		norm += amp;
		amp *= 0.5;
		freq *= 2.03;

	}

	return sum / norm;

}

/**
 * Parses a Three.js `Color`, hex number, CSS string, or `[ r, g, b ]` into 8-bit sRGB bytes `[ r, g, b ]`.
 *
 * @private
 * @param {(Color|number|string|Array<number>|undefined)} input - Color input.
 * @param {string} fallback - Fallback CSS hex string.
 * @return {Array<number>} `[ r, g, b ]` in `0..255`.
 */
function _parseColorBytes( input, fallback ) {

	if ( Array.isArray( input ) && input.length >= 3 ) {

		const scale = ( input[ 0 ] <= 1 && input[ 1 ] <= 1 && input[ 2 ] <= 1 ) ? 255 : 1;
		return [
			_clamp( Math.round( input[ 0 ] * scale ), 0, 255 ),
			_clamp( Math.round( input[ 1 ] * scale ), 0, 255 ),
			_clamp( Math.round( input[ 2 ] * scale ), 0, 255 )
		];

	}

	if ( input && input.isColor ) {

		const out = { r: 0, g: 0, b: 0 };
		input.getRGB( out, SRGBColorSpace );
		return [
			_clamp( Math.round( out.r * 255 ), 0, 255 ),
			_clamp( Math.round( out.g * 255 ), 0, 255 ),
			_clamp( Math.round( out.b * 255 ), 0, 255 )
		];

	}

	_scratchColor.set( input !== undefined && input !== null ? input : fallback );
	const out = { r: 0, g: 0, b: 0 };
	_scratchColor.getRGB( out, SRGBColorSpace );
	return [
		_clamp( Math.round( out.r * 255 ), 0, 255 ),
		_clamp( Math.round( out.g * 255 ), 0, 255 ),
		_clamp( Math.round( out.b * 255 ), 0, 255 )
	];

}

/**
 * Porter-Duff source-over alpha blends a foreground sRGB color `( r, g, b, a )` onto `buf[ o..o+3 ]`.
 *
 * @private
 * @param {Uint8Array} buf - RGBA pixel buffer.
 * @param {number} o - Byte offset (`pixelIndex * 4`).
 * @param {number} r - Foreground R (`0..255`).
 * @param {number} g - Foreground G (`0..255`).
 * @param {number} b - Foreground B (`0..255`).
 * @param {number} a - Foreground alpha in `[ 0, 1 ]`.
 */
function _blendPixel( buf, o, r, g, b, a ) {

	const sa = _clamp( a, 0.0, 1.0 );
	if ( sa <= 0.001 ) return;

	const da = buf[ o + 3 ] / 255.0;
	const outA = sa + da * ( 1.0 - sa );

	if ( outA <= 1e-5 ) return;

	const invOutA = 1.0 / outA;
	const daTerm = da * ( 1.0 - sa );

	buf[ o ] = _clamp( Math.round( ( r * sa + buf[ o ] * daTerm ) * invOutA ), 0, 255 );
	buf[ o + 1 ] = _clamp( Math.round( ( g * sa + buf[ o + 1 ] * daTerm ) * invOutA ), 0, 255 );
	buf[ o + 2 ] = _clamp( Math.round( ( b * sa + buf[ o + 2 ] * daTerm ) * invOutA ), 0, 255 );
	buf[ o + 3 ] = _clamp( Math.round( outA * 255.0 ), 0, 255 );

}

/**
 * Draws an anti-aliased soft circle or blotch onto a top-down RGBA buffer.
 *
 * @private
 * @param {Uint8Array} buf - Top-down RGBA buffer.
 * @param {number} size - Square image dimension.
 * @param {number} cx - Center X in pixels.
 * @param {number} cy - Center Y in pixels.
 * @param {number} radius - Radius in pixels.
 * @param {Array<number>} rgb - `[ r, g, b ]` bytes.
 * @param {number} opacity - Peak alpha `[ 0, 1 ]`.
 * @param {number} [feather=1.5] - Edge feather width in pixels.
 */
function _drawDisk( buf, size, cx, cy, radius, rgb, opacity, feather = 1.5 ) {

	const rMax = radius + feather;
	const x0 = Math.max( 1, Math.floor( cx - rMax ) );
	const x1 = Math.min( size - 2, Math.ceil( cx + rMax ) );
	const y0 = Math.max( 1, Math.floor( cy - rMax ) );
	const y1 = Math.min( size - 2, Math.ceil( cy + rMax ) );

	for ( let y = y0; y <= y1; y ++ ) {

		const dy = y + 0.5 - cy;
		const row = y * size;

		for ( let x = x0; x <= x1; x ++ ) {

			const dx = x + 0.5 - cx;
			const d = Math.sqrt( dx * dx + dy * dy );

			if ( d < rMax ) {

				const cov = 1.0 - _smoothstep( Math.max( 0, radius - feather ), rMax, d );
				_blendPixel( buf, ( row + x ) * 4, rgb[ 0 ], rgb[ 1 ], rgb[ 2 ], cov * opacity );

			}

		}

	}

}

/**
 * Draws an anti-aliased capsule / stroke segment onto a top-down RGBA buffer.
 *
 * @private
 * @param {Uint8Array} buf - Top-down RGBA buffer.
 * @param {number} size - Square image dimension.
 * @param {number} ax - Start X in pixels.
 * @param {number} ay - Start Y in pixels.
 * @param {number} bx - End X in pixels.
 * @param {number} by - End Y in pixels.
 * @param {number} halfWidth - Half stroke thickness in pixels.
 * @param {Array<number>} rgb - `[ r, g, b ]` bytes.
 * @param {number} opacity - Peak alpha `[ 0, 1 ]`.
 * @param {number} [feather=1.2] - Edge softness in pixels.
 */
function _drawSegment( buf, size, ax, ay, bx, by, halfWidth, rgb, opacity, feather = 1.2 ) {

	const pad = halfWidth + feather;
	const x0 = Math.max( 1, Math.floor( Math.min( ax, bx ) - pad ) );
	const x1 = Math.min( size - 2, Math.ceil( Math.max( ax, bx ) + pad ) );
	const y0 = Math.max( 1, Math.floor( Math.min( ay, by ) - pad ) );
	const y1 = Math.min( size - 2, Math.ceil( Math.max( ay, by ) + pad ) );

	const abx = bx - ax;
	const aby = by - ay;
	const abLenSq = Math.max( 1e-6, abx * abx + aby * aby );

	for ( let y = y0; y <= y1; y ++ ) {

		const py = y + 0.5;
		const row = y * size;

		for ( let x = x0; x <= x1; x ++ ) {

			const px = x + 0.5;
			const t = _clamp( ( ( px - ax ) * abx + ( py - ay ) * aby ) / abLenSq, 0.0, 1.0 );
			const dx = px - ( ax + abx * t );
			const dy = py - ( ay + aby * t );
			const d = Math.sqrt( dx * dx + dy * dy );

			if ( d < pad ) {

				const cov = 1.0 - _smoothstep( Math.max( 0, halfWidth - feather * 0.5 ), pad, d );
				_blendPixel( buf, ( row + x ) * 4, rgb[ 0 ], rgb[ 1 ], rgb[ 2 ], cov * opacity );

			}

		}

	}

}

/**
 * Stamps crisp outlined 5x7 uppercase bitmap text into a top-down RGBA buffer.
 *
 * @private
 * @param {Uint8Array} buf - Top-down RGBA buffer.
 * @param {number} size - Square image dimension.
 * @param {string} text - Text string to render.
 * @param {number} centerX - Horizontal center in pixels.
 * @param {number} centerY - Vertical center in pixels.
 * @param {number} maxWidth - Maximum total text box width in pixels.
 * @param {number} maxHeight - Maximum character height in pixels.
 * @param {Array<number>} fgRGB - Fill color bytes `[ r, g, b ]`.
 * @param {?Array<number>} outlineRGB - Optional outline/shadow color bytes.
 * @param {number} [slant=0] - Horizontal italic/graffiti shear factor.
 */
function _drawBitmapText( buf, size, text, centerX, centerY, maxWidth, maxHeight, fgRGB, outlineRGB = null, slant = 0.0 ) {

	const clean = String( text || '' ).trim().toUpperCase();
	if ( clean.length === 0 ) return;

	const colsPerChar = 6; // 5 glyph cols + 1 spacing col
	const totalCols = clean.length * colsPerChar - 1;
	const cellSize = Math.max( 1.2, Math.min( maxWidth / totalCols, maxHeight / 7.0 ) );
	const totalW = totalCols * cellSize;
	const totalH = 7.0 * cellSize;
	const startX = centerX - totalW * 0.5;
	const startY = centerY - totalH * 0.5;
	const dotR = cellSize * 0.62;

	// Pass 1: optional bold outline / drop-shadow
	if ( outlineRGB ) {

		const outR = cellSize * 1.02;

		for ( let ci = 0; ci < clean.length; ci ++ ) {

			const glyph = _FONT_5X7[ clean[ ci ] ] || _FONT_5X7[ ' ' ];
			const gxBase = startX + ci * colsPerChar * cellSize;

			for ( let r = 0; r < 7; r ++ ) {

				const bits = glyph[ r ];
				if ( bits === 0 ) continue;
				const shear = ( 3.0 - r ) * cellSize * slant;

				for ( let c = 0; c < 5; c ++ ) {

					if ( ( bits & ( 16 >> c ) ) === 0 ) continue;
					const px = gxBase + ( c + 0.5 ) * cellSize + shear;
					const py = startY + ( r + 0.5 ) * cellSize;
					_drawDisk( buf, size, px + cellSize * 0.2, py + cellSize * 0.25, outR, outlineRGB, 0.92, Math.max( 1.0, cellSize * 0.25 ) );

				}

			}

		}

	}

	// Pass 2: crisp foreground glyph fill
	for ( let ci = 0; ci < clean.length; ci ++ ) {

		const glyph = _FONT_5X7[ clean[ ci ] ] || _FONT_5X7[ ' ' ];
		const gxBase = startX + ci * colsPerChar * cellSize;

		for ( let r = 0; r < 7; r ++ ) {

			const bits = glyph[ r ];
			if ( bits === 0 ) continue;
			const shear = ( 3.0 - r ) * cellSize * slant;

			for ( let c = 0; c < 5; c ++ ) {

				if ( ( bits & ( 16 >> c ) ) === 0 ) continue;
				const px = gxBase + ( c + 0.5 ) * cellSize + shear;
				const py = startY + ( r + 0.5 ) * cellSize;
				_drawDisk( buf, size, px, py, dotR, fgRGB, 1.0, Math.max( 0.8, cellSize * 0.18 ) );

			}

		}

	}

}

/**
 * Renders the `GRAFFITI_TAG` preset onto a top-down RGBA buffer.
 *
 * @private
 */
function _paintGraffitiTag( buf, size, primaryRGB, secondaryRGB, text, seed ) {

	const rng = _mulberry32( seed );
	const invS = 1.0 / size;

	// 1. Soft elliptical spray-paint mist halo
	for ( let y = 2; y < size - 2; y ++ ) {

		const v = ( y + 0.5 ) * invS;
		const row = y * size;

		for ( let x = 2; x < size - 2; x ++ ) {

			const u = ( x + 0.5 ) * invS;
			const ex = ( u - 0.5 ) / 0.39;
			const ey = ( v - 0.47 ) / 0.26;
			const r2 = ex * ex + ey * ey;

			if ( r2 < 1.25 ) {

				const n = _fbm2( u * 11.0, v * 11.0, seed );
				const mist = _smoothstep( 1.15, 0.22, r2 + ( n - 0.5 ) * 0.55 );
				const edgeFade = _smoothstep( 0.02, 0.08, u ) * _smoothstep( 0.02, 0.08, 1.0 - u ) *
					_smoothstep( 0.02, 0.08, v ) * _smoothstep( 0.02, 0.08, 1.0 - v );
				const a = mist * edgeFade * ( 0.42 + 0.25 * n );

				if ( a > 0.01 ) {

					const mixT = _clamp( n * 1.15, 0.0, 1.0 );
					const r = Math.round( secondaryRGB[ 0 ] * ( 1.0 - mixT ) + primaryRGB[ 0 ] * mixT );
					const g = Math.round( secondaryRGB[ 1 ] * ( 1.0 - mixT ) + primaryRGB[ 1 ] * mixT );
					const b = Math.round( secondaryRGB[ 2 ] * ( 1.0 - mixT ) + primaryRGB[ 2 ] * mixT );
					_blendPixel( buf, ( row + x ) * 4, r, g, b, a );

				}

			}

		}

	}

	// 2. Dynamic spray-paint swoosh underline & top accent bar
	_drawSegment( buf, size, size * 0.14, size * 0.72, size * 0.86, size * 0.64, size * 0.028, [ 16, 14, 22 ], 0.92, size * 0.012 );
	_drawSegment( buf, size, size * 0.15, size * 0.71, size * 0.85, size * 0.63, size * 0.016, secondaryRGB, 0.96, size * 0.008 );

	// 3. Deterministic gravity paint drips hanging downward
	const dripCount = 9;

	for ( let i = 0; i < dripCount; i ++ ) {

		const dx = size * ( 0.18 + ( i / ( dripCount - 1 ) ) * 0.64 + ( rng() - 0.5 ) * 0.05 );
		const topY = size * ( 0.55 + rng() * 0.10 );
		const len = size * ( 0.08 + rng() * 0.17 );
		const botY = Math.min( size * 0.91, topY + len );
		const col = ( i % 3 === 0 ) ? secondaryRGB : primaryRGB;
		const w = size * ( 0.006 + rng() * 0.005 );
		_drawSegment( buf, size, dx, topY, dx, botY, w, col, 0.88, 1.0 );
		_drawDisk( buf, size, dx, botY, w * 1.55, col, 0.92, 1.0 );

	}

	// 4. Bold slanted street-art tag text with dark spray outline
	const tagText = ( text && text.trim().length > 0 ) ? text : DECAL_PRESETS.GRAFFITI_TAG.text;
	_drawBitmapText( buf, size, tagText, size * 0.50, size * 0.45, size * 0.74, size * 0.30, primaryRGB, [ 14, 12, 20 ], 0.24 );

	// 5. Fine overspray mist speckles kept strictly inside border margin
	for ( let i = 0; i < 64; i ++ ) {

		const angle = rng() * Math.PI * 2.0;
		const dist = 0.18 + rng() * 0.28;
		const sx = size * _clamp( 0.5 + Math.cos( angle ) * dist * 1.05, 0.06, 0.94 );
		const sy = size * _clamp( 0.48 + Math.sin( angle ) * dist * 0.85, 0.07, 0.93 );
		const col = rng() > 0.45 ? primaryRGB : secondaryRGB;
		_drawDisk( buf, size, sx, sy, Math.max( 0.8, size * ( 0.004 + rng() * 0.007 ) ), col, 0.55 + rng() * 0.35, 0.8 );

	}

}

/**
 * Renders the `SCORCH_BLAST` preset onto a top-down RGBA buffer.
 *
 * @private
 */
function _paintScorchBlast( buf, size, primaryRGB, secondaryRGB, seed ) {

	const invS = 1.0 / size;

	for ( let y = 2; y < size - 2; y ++ ) {

		const v = ( y + 0.5 ) * invS;
		const dy = v - 0.5;
		const row = y * size;

		for ( let x = 2; x < size - 2; x ++ ) {

			const u = ( x + 0.5 ) * invS;
			const dx = u - 0.5;
			const r = Math.sqrt( dx * dx + dy * dy );

			if ( r >= 0.47 ) continue;

			const angle = Math.atan2( dy, dx );
			const rayA = Math.sin( angle * 11.0 + seed * 0.37 ) * 0.5 + 0.5;
			const rayB = Math.sin( angle * 23.0 - seed * 0.71 ) * 0.5 + 0.5;
			const noise = _fbm2( u * 9.0, v * 9.0, seed );
			const rays = ( rayA * 0.55 + rayB * 0.45 ) * 0.14 + ( noise - 0.5 ) * 0.16;
			const warpedR = r - rays * _smoothstep( 0.06, 0.38, r );

			const outerAlpha = _smoothstep( 0.45, 0.09, warpedR );
			const perimeterMask = _smoothstep( 0.47, 0.36, r );
			const coreWeight = _smoothstep( 0.28, 0.05, warpedR );
			const alpha = _clamp( outerAlpha * perimeterMask * ( 0.72 + 0.38 * noise ), 0.0, 1.0 );

			if ( alpha > 0.008 ) {

				const ashMix = _clamp( ( 1.0 - coreWeight ) * ( 0.45 + 0.55 * noise ), 0.0, 1.0 );
				const cr = Math.round( primaryRGB[ 0 ] * ( 1.0 - ashMix ) + secondaryRGB[ 0 ] * ashMix );
				const cg = Math.round( primaryRGB[ 1 ] * ( 1.0 - ashMix ) + secondaryRGB[ 1 ] * ashMix );
				const cb = Math.round( primaryRGB[ 2 ] * ( 1.0 - ashMix ) + secondaryRGB[ 2 ] * ashMix );
				_blendPixel( buf, ( row + x ) * 4, cr, cg, cb, alpha );

			}

		}

	}

}

/**
 * Renders the `WALL_CRACK` preset onto a top-down RGBA buffer.
 *
 * @private
 */
function _paintWallCrack( buf, size, primaryRGB, secondaryRGB, seed ) {

	const rng = _mulberry32( seed );
	const cx = size * 0.5;
	const cy = size * 0.5;
	const maxR = size * 0.43;

	const segments = [];
	const mainBranches = 7;

	for ( let b = 0; b < mainBranches; b ++ ) {

		let angle = ( b / mainBranches ) * Math.PI * 2.0 + ( rng() - 0.5 ) * 0.45;
		let px = cx;
		let py = cy;
		const steps = 6;
		const branchReach = maxR * ( 0.65 + rng() * 0.35 );

		for ( let s = 0; s < steps; s ++ ) {

			const stepLen = ( branchReach / steps ) * ( 0.75 + rng() * 0.5 );
			angle += ( rng() - 0.5 ) * 0.62;
			let nx = px + Math.cos( angle ) * stepLen;
			let ny = py + Math.sin( angle ) * stepLen;

			// Clamp strictly inside safe interior margin so perimeter remains alpha = 0
			const dist = Math.hypot( nx - cx, ny - cy );

			if ( dist > maxR ) {

				const scale = maxR / dist;
				nx = cx + ( nx - cx ) * scale;
				ny = cy + ( ny - cy ) * scale;

			}

			const width = Math.max( 1.0, size * 0.015 * ( 1.0 - ( s / steps ) * 0.72 ) );
			segments.push( { ax: px, ay: py, bx: nx, by: ny, w: width } );

			// Spawn forked secondary hairline cracks
			if ( s >= 1 && s <= 3 && rng() > 0.35 ) {

				const forkAngle = angle + ( rng() > 0.5 ? 1 : - 1 ) * ( 0.45 + rng() * 0.55 );
				const forkLen = stepLen * ( 0.9 + rng() * 0.9 );
				let fx = nx + Math.cos( forkAngle ) * forkLen;
				let fy = ny + Math.sin( forkAngle ) * forkLen;
				const fDist = Math.hypot( fx - cx, fy - cy );

				if ( fDist > maxR ) {

					const fScale = maxR / fDist;
					fx = cx + ( fx - cx ) * fScale;
					fy = cy + ( fy - cy ) * fScale;

				}

				segments.push( { ax: nx, ay: ny, bx: fx, by: fy, w: width * 0.62 } );

			}

			px = nx;
			py = ny;

		}

	}

	// Pass 1: chipped plaster pale bevel lip around fissures
	for ( let i = 0; i < segments.length; i ++ ) {

		const seg = segments[ i ];
		_drawSegment( buf, size, seg.ax + 1.0, seg.ay + 1.0, seg.bx + 1.0, seg.by + 1.0, seg.w * 1.9, secondaryRGB, 0.58, 1.3 );

	}

	// Pass 2: deep dark fracture core
	for ( let i = 0; i < segments.length; i ++ ) {

		const seg = segments[ i ];
		_drawSegment( buf, size, seg.ax, seg.ay, seg.bx, seg.by, seg.w, primaryRGB, 0.98, 0.9 );

	}

	// Pass 3: central impact pockmark
	_drawDisk( buf, size, cx, cy, Math.max( 2.0, size * 0.038 ), secondaryRGB, 0.72, 1.5 );
	_drawDisk( buf, size, cx, cy, Math.max( 1.4, size * 0.024 ), primaryRGB, 0.98, 1.0 );

}

/**
 * Renders the `MUD_SPLATTER` preset onto a top-down RGBA buffer.
 *
 * @private
 */
function _paintMudSplatter( buf, size, primaryRGB, secondaryRGB, seed ) {

	const rng = _mulberry32( seed );
	const cx = size * 0.5;
	const cy = size * 0.5;
	const blobs = [];

	// Central organic splatter core blobs
	for ( let i = 0; i < 8; i ++ ) {

		const ang = rng() * Math.PI * 2.0;
		const dist = rng() * size * 0.14;
		blobs.push( {
			x: cx + Math.cos( ang ) * dist,
			y: cy + Math.sin( ang ) * dist,
			r: size * ( 0.07 + rng() * 0.08 )
		} );

	}

	// Rasterize organic metaball core with fBm grit & darker rim
	const invS = 1.0 / size;

	for ( let y = 3; y < size - 3; y ++ ) {

		const py = y + 0.5;
		const v = py * invS;
		const row = y * size;

		for ( let x = 3; x < size - 3; x ++ ) {

			const px = x + 0.5;
			const u = px * invS;
			const distCenter = Math.hypot( u - 0.5, v - 0.5 );
			if ( distCenter > 0.44 ) continue;

			let field = 0.0;

			for ( let b = 0; b < blobs.length; b ++ ) {

				const bl = blobs[ b ];
				const dx = px - bl.x;
				const dy = py - bl.y;
				const d2 = dx * dx + dy * dy + 1e-4;
				field += ( bl.r * bl.r ) / d2;

			}

			const grit = _fbm2( u * 14.0, v * 14.0, seed );
			const threshold = 1.12 + ( grit - 0.5 ) * 0.42;

			if ( field > threshold - 0.25 ) {

				const alpha = _smoothstep( threshold - 0.22, threshold + 0.18, field ) * _smoothstep( 0.44, 0.34, distCenter );

				if ( alpha > 0.01 ) {

					const darkMix = _clamp( 0.25 + 0.55 * grit + ( field < threshold + 0.4 ? 0.25 : 0.0 ), 0.0, 1.0 );
					const r = Math.round( primaryRGB[ 0 ] * ( 1.0 - darkMix ) + secondaryRGB[ 0 ] * darkMix );
					const g = Math.round( primaryRGB[ 1 ] * ( 1.0 - darkMix ) + secondaryRGB[ 1 ] * darkMix );
					const b = Math.round( primaryRGB[ 2 ] * ( 1.0 - darkMix ) + secondaryRGB[ 2 ] * darkMix );
					_blendPixel( buf, ( row + x ) * 4, r, g, b, alpha * 0.96 );

				}

			}

		}

	}

	// Radial splash streaks & satellite droplets strictly inside perimeter
	for ( let i = 0; i < 22; i ++ ) {

		const ang = rng() * Math.PI * 2.0;
		const d0 = size * ( 0.14 + rng() * 0.12 );
		const d1 = size * Math.min( 0.42, ( d0 * invS ) + 0.04 + rng() * 0.11 );
		const col = rng() > 0.4 ? primaryRGB : secondaryRGB;
		const sx = cx + Math.cos( ang ) * d0;
		const sy = cy + Math.sin( ang ) * d0;
		const ex = cx + Math.cos( ang ) * d1;
		const ey = cy + Math.sin( ang ) * d1;
		const rad = Math.max( 1.2, size * ( 0.008 + rng() * 0.018 ) );
		_drawSegment( buf, size, sx, sy, ex, ey, rad * 0.55, col, 0.85, 0.9 );
		_drawDisk( buf, size, ex, ey, rad, col, 0.92, 1.0 );

	}

}

/**
 * Renders the `WARNING_STRIPE` preset onto a top-down RGBA buffer.
 *
 * @private
 */
function _paintWarningStripe( buf, size, primaryRGB, secondaryRGB, text, seed ) {

	const invS = 1.0 / size;
	const padX = 0.07;
	const padY = 0.10;
	const border = 0.032;

	for ( let y = 2; y < size - 2; y ++ ) {

		const v = ( y + 0.5 ) * invS;
		const row = y * size;

		for ( let x = 2; x < size - 2; x ++ ) {

			const u = ( x + 0.5 ) * invS;
			const dx = Math.max( padX - u, u - ( 1.0 - padX ), 0.0 );
			const dy = Math.max( padY - v, v - ( 1.0 - padY ), 0.0 );
			const boxDist = Math.sqrt( dx * dx + dy * dy );

			if ( boxDist > 0.025 ) continue;

			const wear = _fbm2( u * 16.0, v * 16.0, seed );
			const edgeDist = Math.min( u - padX, ( 1.0 - padX ) - u, v - padY, ( 1.0 - padY ) - v );

			// Stenciled chipped-paint alpha mask at plate edges
			const chipMask = edgeDist < 0.05 ? _smoothstep( 0.28, 0.62, wear + edgeDist * 6.0 ) : 1.0;
			const plateAlpha = _smoothstep( 0.016, 0.0, boxDist ) * chipMask;

			if ( plateAlpha <= 0.01 ) continue;

			const inBorder = edgeDist < border;
			const stripePhase = ( ( u * 9.0 + v * 9.0 ) % 1.0 + 1.0 ) % 1.0;
			const isYellow = ! inBorder && stripePhase < 0.5;
			const col = isYellow ? primaryRGB : secondaryRGB;
			const grungeShade = 0.86 + 0.22 * wear;

			_blendPixel(
				buf,
				( row + x ) * 4,
				_clamp( Math.round( col[ 0 ] * grungeShade ), 0, 255 ),
				_clamp( Math.round( col[ 1 ] * grungeShade ), 0, 255 ),
				_clamp( Math.round( col[ 2 ] * grungeShade ), 0, 255 ),
				plateAlpha * 0.96
			);

		}

	}

	// Optional center stencil label plate
	const label = text !== undefined ? String( text ).trim() : DECAL_PRESETS.WARNING_STRIPE.text;

	if ( label.length > 0 ) {

		const barX0 = Math.floor( size * 0.16 );
		const barX1 = Math.ceil( size * 0.84 );
		const barY0 = Math.floor( size * 0.34 );
		const barY1 = Math.ceil( size * 0.66 );

		for ( let y = barY0; y <= barY1; y ++ ) {

			const row = y * size;

			for ( let x = barX0; x <= barX1; x ++ ) {

				const isRim = ( x <= barX0 + 2 || x >= barX1 - 2 || y <= barY0 + 2 || y >= barY1 - 2 );
				const col = isRim ? primaryRGB : secondaryRGB;
				_blendPixel( buf, ( row + x ) * 4, col[ 0 ], col[ 1 ], col[ 2 ], 0.94 );

			}

		}

		_drawBitmapText( buf, size, label, size * 0.5, size * 0.5, size * 0.60, size * 0.20, primaryRGB, null, 0.0 );

	}

}

/**
 * Evaluates a single realistic boot-print SDF (forefoot sole + heel block + horizontal tread lugs).
 *
 * @private
 * @param {number} u - Horizontal UV.
 * @param {number} v - Vertical UV (`0` = top/toe direction, `1` = bottom/heel direction).
 * @param {number} cx - Boot center U.
 * @param {number} cy - Boot center V.
 * @param {number} mirror - `-1` for left boot, `+1` for right boot.
 * @return {number} Coverage in `[ 0, 1 ]`.
 */
function _evalBootPrintMask( u, v, cx, cy, mirror ) {

	const lx = ( u - cx ) * mirror;
	const ly = v - cy;

	// Forefoot sole (upper portion: ly in [-0.26, +0.02], slightly curved inward at arch)
	const curveX = lx - 0.014 * Math.sin( ( ly + 0.12 ) * 11.0 );
	const foreRx = 0.095 * ( 1.0 - _smoothstep( - 0.02, 0.05, ly ) * 0.22 );
	const foreRy = 0.145;
	const foreD = Math.hypot( curveX / foreRx, ( ly + 0.12 ) / foreRy );
	const foreMask = _smoothstep( 1.04, 0.88, foreD ) * _smoothstep( 0.04, - 0.01, ly );

	// Heel block (lower portion: ly in [+0.08, +0.25])
	const heelD = Math.hypot( ( lx + 0.006 ) / 0.082, ( ly - 0.165 ) / 0.088 );
	const heelMask = _smoothstep( 1.04, 0.86, heelD ) * _smoothstep( 0.06, 0.10, ly );

	const silhouette = Math.max( foreMask, heelMask );
	if ( silhouette <= 0.005 ) return 0.0;

	// Carve crisp boot tread lug grooves inside the inner sole (keep outer rim intact)
	const innerRim = Math.max( _smoothstep( 0.82, 0.72, foreD ), _smoothstep( 0.80, 0.70, heelD ) );
	const lugWave = Math.sin( ly * 155.0 );
	const treadGroove = innerRim > 0.3 && lugWave < - 0.32 ? 0.22 : 1.0;

	return silhouette * treadGroove;

}

/**
 * Renders the `FOOTPRINT_PAIR` preset onto a top-down RGBA buffer.
 *
 * @private
 */
function _paintFootprintPair( buf, size, primaryRGB, secondaryRGB, seed ) {

	const invS = 1.0 / size;

	for ( let y = 2; y < size - 2; y ++ ) {

		const v = ( y + 0.5 ) * invS;
		const row = y * size;

		for ( let x = 2; x < size - 2; x ++ ) {

			const u = ( x + 0.5 ) * invS;
			const leftBoot = _evalBootPrintMask( u, v, 0.33, 0.44, - 1 );
			const rightBoot = _evalBootPrintMask( u, v, 0.67, 0.56, 1 );
			const boot = Math.max( leftBoot, rightBoot );

			if ( boot <= 0.01 ) continue;

			const grit = _fbm2( u * 20.0, v * 20.0, seed );
			const alpha = _clamp( boot * ( 0.72 + 0.35 * grit ), 0.0, 1.0 );
			const mixT = _clamp( grit, 0.0, 1.0 );
			const r = Math.round( primaryRGB[ 0 ] * ( 1.0 - mixT ) + secondaryRGB[ 0 ] * mixT );
			const g = Math.round( primaryRGB[ 1 ] * ( 1.0 - mixT ) + secondaryRGB[ 1 ] * mixT );
			const b = Math.round( primaryRGB[ 2 ] * ( 1.0 - mixT ) + secondaryRGB[ 2 ] * mixT );
			_blendPixel( buf, ( row + x ) * 4, r, g, b, alpha );

		}

	}

}

/**
 * Renders the `NEON_POSTER` preset onto a top-down RGBA buffer.
 *
 * @private
 */
function _paintNeonPoster( buf, size, primaryRGB, secondaryRGB, text, seed ) {

	const invS = 1.0 / size;
	const padX = 0.09;
	const padY = 0.07;

	for ( let y = 2; y < size - 2; y ++ ) {

		const v = ( y + 0.5 ) * invS;
		const row = y * size;

		for ( let x = 2; x < size - 2; x ++ ) {

			const u = ( x + 0.5 ) * invS;
			const paperTear = ( _fbm2( u * 18.0, v * 18.0, seed ) - 0.5 ) * 0.018;
			const dx = Math.max( padX + paperTear - u, u - ( 1.0 - padX + paperTear ), 0.0 );
			const dy = Math.max( padY + paperTear - v, v - ( 1.0 - padY + paperTear ), 0.0 );
			const outDist = Math.sqrt( dx * dx + dy * dy );

			if ( outDist > 0.016 ) continue;

			const posterAlpha = _smoothstep( 0.012, 0.0, outDist );
			if ( posterAlpha <= 0.01 ) continue;

			// Deep midnight cyber backdrop gradient
			const grad = _clamp( ( v - padY ) / ( 1.0 - 2.0 * padY ), 0.0, 1.0 );
			let r = 14 + Math.round( 20 * ( 1.0 - grad ) );
			let g = 14 + Math.round( 10 * grad );
			let b = 34 + Math.round( 28 * ( 1.0 - grad ) );

			// Double glowing neon border frame
			const innerDist = Math.min( u - padX, ( 1.0 - padX ) - u, v - padY, ( 1.0 - padY ) - v );
			const outerBorderGlow = Math.exp( - Math.pow( ( innerDist - 0.025 ) / 0.018, 2.0 ) );
			const innerBorderLine = Math.exp( - Math.pow( ( innerDist - 0.055 ) / 0.008, 2.0 ) );

			r = Math.min( 255, Math.round( r + secondaryRGB[ 0 ] * outerBorderGlow * 0.95 + primaryRGB[ 0 ] * innerBorderLine * 0.85 ) );
			g = Math.min( 255, Math.round( g + secondaryRGB[ 1 ] * outerBorderGlow * 0.95 + primaryRGB[ 1 ] * innerBorderLine * 0.85 ) );
			b = Math.min( 255, Math.round( b + secondaryRGB[ 2 ] * outerBorderGlow * 0.95 + primaryRGB[ 2 ] * innerBorderLine * 0.85 ) );

			// Upper retro-synthwave segmented sun emblem
			const sunD = Math.hypot( u - 0.5, v - 0.36 );

			if ( sunD < 0.18 ) {

				const sunCov = _smoothstep( 0.175, 0.155, sunD );
				const scanline = v > 0.34 ? ( Math.sin( v * 190.0 ) > - 0.15 ? 1.0 : 0.18 ) : 1.0;
				const sunT = _clamp( ( v - 0.19 ) / 0.34, 0.0, 1.0 );
				const sr = Math.round( primaryRGB[ 0 ] * ( 1.0 - sunT ) + secondaryRGB[ 0 ] * sunT );
				const sg = Math.round( primaryRGB[ 1 ] * ( 1.0 - sunT ) + secondaryRGB[ 1 ] * sunT );
				const sb = Math.round( primaryRGB[ 2 ] * ( 1.0 - sunT ) + secondaryRGB[ 2 ] * sunT );
				const mix = sunCov * scanline;
				r = Math.round( r * ( 1.0 - mix ) + sr * mix );
				g = Math.round( g * ( 1.0 - mix ) + sg * mix );
				b = Math.round( b * ( 1.0 - mix ) + sb * mix );

			}

			// Perspective horizon grid bars
			if ( v > 0.52 && v < 0.62 && innerDist > 0.06 ) {

				const gridH = Math.exp( - Math.pow( ( ( ( v - 0.52 ) * 30.0 ) % 1.0 - 0.5 ) / 0.16, 2.0 ) );
				const gridV = Math.exp( - Math.pow( ( ( ( u - 0.5 ) * 10.0 / ( 0.35 + ( v - 0.52 ) * 6.0 ) ) % 1.0 ), 2.0 ) * 18.0 );
				const grid = Math.max( gridH * 0.7, gridV * 0.5 );
				r = Math.min( 255, Math.round( r + secondaryRGB[ 0 ] * grid * 0.75 ) );
				g = Math.min( 255, Math.round( g + secondaryRGB[ 1 ] * grid * 0.75 ) );
				b = Math.min( 255, Math.round( b + secondaryRGB[ 2 ] * grid * 0.75 ) );

			}

			_blendPixel( buf, ( row + x ) * 4, r, g, b, posterAlpha * 0.98 );

		}

	}

	// Bold neon headline typography in lower band
	const posterText = ( text !== undefined && String( text ).trim().length > 0 ) ? text : DECAL_PRESETS.NEON_POSTER.text;
	_drawBitmapText( buf, size, posterText, size * 0.5, size * 0.75, size * 0.64, size * 0.15, [ 255, 252, 255 ], primaryRGB, 0.0 );

	// Glowing underline bar
	_drawSegment( buf, size, size * 0.22, size * 0.85, size * 0.78, size * 0.85, Math.max( 1.5, size * 0.012 ), secondaryRGB, 0.95, 1.4 );

}

/**
 * Resolves a decal preset key into its deeply frozen descriptor.
 *
 * @private
 * @param {string} presetName - Preset key in {@link DECAL_PRESETS}.
 * @return {Readonly<Object>} Frozen preset descriptor.
 */
function _resolveDecalPreset( presetName ) {

	const key = String( presetName || 'GRAFFITI_TAG' ).trim().toUpperCase();
	const preset = DECAL_PRESETS[ key ];

	if ( ! preset ) {

		throw new Error( `StudioDecalProjector: Unknown decal preset "${ key }". Available: ${ Object.keys( DECAL_PRESETS ).join( ', ' ) }.` );

	}

	return preset;

}

/**
 * Generates a crisp alpha-masked RGBA `DataTexture` (or optional high-DPI `CanvasTexture` in browser
 * when `options.useCanvas === true`) for any of the 7 {@link DECAL_PRESETS}.
 *
 * Every preset guarantees genuine transparent perimeter margins (`alpha === 0` at borders/corners)
 * and works identically in headless Node tests and WebGL/WebGPU browsers.
 *
 * @param {string} [presetName='GRAFFITI_TAG'] - Key in {@link DECAL_PRESETS}.
 * @param {Object} [options={}] - Decal texture customization options.
 * @param {(string|number|Color|Array<number>)} [options.color] - Primary decal color override.
 * @param {(string|number|Color|Array<number>)} [options.secondaryColor] - Secondary accent/outline color override.
 * @param {string} [options.text] - Custom stencil/poster/tag label text.
 * @param {number} [options.size=256] - Square texture resolution in pixels.
 * @param {number} [options.seed=42] - Deterministic procedural seed.
 * @param {boolean} [options.useCanvas=false] - Upgrade to a `CanvasTexture` when running in a browser DOM environment.
 * @return {(DataTexture|CanvasTexture)} Alpha-masked sRGB decal texture.
 */
export function createDecalTexture( presetName = 'GRAFFITI_TAG', options = {} ) {

	const preset = _resolveDecalPreset( presetName );
	const opts = options || {};
	const size = Math.max( 32, Math.min( 2048, Math.floor( opts.size !== undefined ? opts.size : 256 ) ) );
	const seed = ( opts.seed !== undefined ? opts.seed : 42 ) >>> 0;

	const primaryRGB = _parseColorBytes( opts.color, preset.color );
	const secondaryRGB = _parseColorBytes( opts.secondaryColor, preset.secondaryColor );
	const text = opts.text !== undefined ? String( opts.text ) : preset.text;

	const topDown = new Uint8Array( size * size * 4 );

	switch ( preset.name ) {

		case 'GRAFFITI_TAG':
			_paintGraffitiTag( topDown, size, primaryRGB, secondaryRGB, text, seed );
			break;
		case 'SCORCH_BLAST':
			_paintScorchBlast( topDown, size, primaryRGB, secondaryRGB, seed );
			break;
		case 'WALL_CRACK':
			_paintWallCrack( topDown, size, primaryRGB, secondaryRGB, seed );
			break;
		case 'MUD_SPLATTER':
			_paintMudSplatter( topDown, size, primaryRGB, secondaryRGB, seed );
			break;
		case 'WARNING_STRIPE':
			_paintWarningStripe( topDown, size, primaryRGB, secondaryRGB, text, seed );
			break;
		case 'FOOTPRINT_PAIR':
			_paintFootprintPair( topDown, size, primaryRGB, secondaryRGB, seed );
			break;
		case 'NEON_POSTER':
			_paintNeonPoster( topDown, size, primaryRGB, secondaryRGB, text, seed );
			break;

	}

	// Optional high-DPI CanvasTexture upgrade in browser DOM environments
	if ( opts.useCanvas === true && typeof document !== 'undefined' && typeof document.createElement === 'function' ) {

		const canvas = document.createElement( 'canvas' );
		canvas.width = size;
		canvas.height = size;
		const ctx = canvas.getContext( '2d' );

		if ( ctx ) {

			const imgData = ctx.createImageData( size, size );
			imgData.data.set( topDown );
			ctx.putImageData( imgData, 0, 0 );

			const canvasTex = new CanvasTexture( canvas );
			canvasTex.colorSpace = SRGBColorSpace;
			canvasTex.magFilter = LinearFilter;
			canvasTex.minFilter = LinearMipmapLinearFilter;
			canvasTex.generateMipmaps = true;
			canvasTex.wrapS = ClampToEdgeWrapping;
			canvasTex.wrapT = ClampToEdgeWrapping;
			canvasTex.needsUpdate = true;
			canvasTex.userData = { preset: preset.name, size, seed, text };
			return canvasTex;

		}

	}

	// Flip rows from top-down image space into bottom-up DataTexture space (flipY = false, WebGPU safe)
	const data = new Uint8Array( size * size * 4 );
	const rowBytes = size * 4;

	for ( let y = 0; y < size; y ++ ) {

		const srcOff = y * rowBytes;
		const dstOff = ( size - 1 - y ) * rowBytes;
		data.set( topDown.subarray( srcOff, srcOff + rowBytes ), dstOff );

	}

	const tex = new DataTexture( data, size, size, RGBAFormat, UnsignedByteType );
	tex.colorSpace = SRGBColorSpace;
	tex.magFilter = LinearFilter;
	tex.minFilter = LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.wrapS = ClampToEdgeWrapping;
	tex.wrapT = ClampToEdgeWrapping;
	tex.flipY = false;
	tex.needsUpdate = true;
	tex.userData = { preset: preset.name, size, seed, text };
	return tex;

}

/**
 * Copies a `Vector3`, `[ x, y, z ]` array, or `{ x, y, z }` object into `target`.
 *
 * @private
 * @param {(Vector3|Array<number>|Object|undefined)} input - Vector-like input.
 * @param {Vector3} target - Destination vector.
 * @param {number} dx - Default X.
 * @param {number} dy - Default Y.
 * @param {number} dz - Default Z.
 * @return {Vector3} Populated `target`.
 */
function _readVec3( input, target, dx, dy, dz ) {

	if ( input === undefined || input === null ) {

		return target.set( dx, dy, dz );

	}

	if ( Array.isArray( input ) || ArrayBuffer.isView( input ) ) {

		return target.set(
			Number( input[ 0 ] ) || 0,
			Number( input[ 1 ] ) || 0,
			Number( input[ 2 ] ) || 0
		);

	}

	if ( typeof input === 'object' ) {

		return target.set(
			Number( input.x ) || 0,
			Number( input.y ) || 0,
			Number( input.z ) || 0
		);

	}

	return target.set( dx, dy, dz );

}

/**
 * Resolves a decal `[ width, height ]` pair from scalar, array, `{ width, height }`, `{ x, y }`, or preset default.
 *
 * @private
 * @param {(number|Array<number>|Object|undefined)} sizeInput - Caller size parameter.
 * @param {ReadonlyArray<number>} defaultSize - Preset default `[ w, h ]`.
 * @return {Array<number>} Positive `[ width, height ]`.
 */
function _resolveDecalSize( sizeInput, defaultSize ) {

	if ( typeof sizeInput === 'number' && Number.isFinite( sizeInput ) ) {

		const s = Math.max( 0.01, sizeInput );
		return [ s, s ];

	}

	if ( Array.isArray( sizeInput ) && sizeInput.length > 0 ) {

		const w = Math.max( 0.01, Number( sizeInput[ 0 ] ) || defaultSize[ 0 ] );
		const h = Math.max( 0.01, sizeInput.length > 1 ? ( Number( sizeInput[ 1 ] ) || w ) : w );
		return [ w, h ];

	}

	if ( sizeInput && typeof sizeInput === 'object' ) {

		const w = Math.max( 0.01, Number( sizeInput.width !== undefined ? sizeInput.width : sizeInput.x ) || defaultSize[ 0 ] );
		const h = Math.max( 0.01, Number( sizeInput.height !== undefined ? sizeInput.height : sizeInput.y ) || w );
		return [ w, h ];

	}

	return [ defaultSize[ 0 ], defaultSize[ 1 ] ];

}

/**
 * 3D Alpha-Masked Decal, Sticker & Weathering Projector (`Group`).
 *
 * Places zero-Z-fighting alpha-masked decals onto walls, floors, props, or curved paths with
 * automatic `targetMesh` raycasting, clean surface-normal alignment, texture caching, and
 * leak-free disposal.
 *
 * @augments Group
 */
export class StudioDecalProjector extends Group {

	/**
	 * Constructs a new `StudioDecalProjector`.
	 *
	 * @param {Object} [options={}] - Projector defaults.
	 * @param {number} [options.textureSize=256] - Default decal texture resolution.
	 * @param {number} [options.surfaceOffset=0.003] - Micro bias along surface normal to eliminate Z-fighting.
	 * @param {boolean} [options.useCanvas=false] - Prefer `CanvasTexture` when running in a browser DOM environment.
	 */
	constructor( options = {} ) {

		super();

		const opts = options || {};

		/**
		 * Type-guard flag for `StudioDecalProjector`.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isStudioDecalProjector = true;

		this.type = 'StudioDecalProjector';

		/**
		 * All stamped decal `Mesh` instances currently managed by this projector.
		 *
		 * @type {Array<Mesh>}
		 */
		this.decals = [];

		this._defaultTextureSize = Math.max( 32, Math.floor( opts.textureSize !== undefined ? opts.textureSize : 256 ) );
		this._defaultSurfaceOffset = opts.surfaceOffset !== undefined ? Number( opts.surfaceOffset ) : 0.003;
		this._defaultUseCanvas = Boolean( opts.useCanvas );
		this._textureCache = new Map();
		this._ownedTextures = new Set();

	}

	/**
	 * Fetches or creates a cached alpha-masked decal texture owned by this projector.
	 *
	 * @private
	 * @param {string} presetName - Preset key.
	 * @param {Object} opts - Texture parameters.
	 * @return {(DataTexture|CanvasTexture)} Cached decal texture.
	 */
	_getOrCreateTexture( presetName, opts ) {

		const preset = _resolveDecalPreset( presetName );
		const texSize = opts.textureSize !== undefined ? Math.max( 32, Math.floor( opts.textureSize ) ) : this._defaultTextureSize;
		const seed = ( opts.seed !== undefined ? opts.seed : 42 ) >>> 0;
		const useCanvas = opts.useCanvas !== undefined ? Boolean( opts.useCanvas ) : this._defaultUseCanvas;
		const colKey = opts.color !== undefined ? String( opts.color ) : preset.color;
		const secKey = opts.secondaryColor !== undefined ? String( opts.secondaryColor ) : preset.secondaryColor;
		const textKey = opts.text !== undefined ? String( opts.text ) : preset.text;
		const cacheKey = `${ preset.name }|${ colKey }|${ secKey }|${ textKey }|${ texSize }|${ seed }|${ useCanvas ? 1 : 0 }`;

		let tex = this._textureCache.get( cacheKey );

		if ( ! tex ) {

			tex = createDecalTexture( preset.name, {
				color: opts.color,
				secondaryColor: opts.secondaryColor,
				text: opts.text,
				size: texSize,
				seed,
				useCanvas
			} );
			this._textureCache.set( cacheKey, tex );
			this._ownedTextures.add( tex );

		}

		return tex;

	}

	/**
	 * Raycasts a candidate stamp against `targetMesh` (single `Object3D` or array of meshes) to snap
	 * `_pos` and `_norm` cleanly onto the exact target surface.
	 *
	 * @private
	 * @param {(Object3D|Array<Object3D>)} targetMesh - Raycast target(s).
	 * @param {Object} opts - Stamp options.
	 * @param {boolean} hasExplicitNormal - Whether the caller provided `options.normal`.
	 * @return {boolean} `true` when a surface intersection was found.
	 */
	_projectOntoTargetMesh( targetMesh, opts, hasExplicitNormal ) {

		const targets = Array.isArray( targetMesh ) ? targetMesh : [ targetMesh ];
		const validTargets = [];

		for ( let i = 0; i < targets.length; i ++ ) {

			const t = targets[ i ];

			if ( t && t.isObject3D ) {

				t.updateMatrixWorld( true );
				validTargets.push( t );

			}

		}

		if ( validTargets.length === 0 ) return false;

		const rayDistance = opts.rayDistance !== undefined ? Math.max( 0.1, Number( opts.rayDistance ) ) : 20.0;

		if ( opts.rayOrigin && opts.rayDirection ) {

			_readVec3( opts.rayOrigin, _rayOrigin, _pos.x, _pos.y, _pos.z );
			_readVec3( opts.rayDirection, _rayDir, - _norm.x, - _norm.y, - _norm.z ).normalize();

		} else if ( hasExplicitNormal ) {

			_rayDir.copy( _norm ).negate().normalize();
			_rayOrigin.copy( _pos ).addScaledVector( _norm, Math.min( 2.0, rayDistance * 0.25 ) );

		} else {

			// Aim toward target's world bounding-box center when no explicit normal was supplied
			_scratchBox.makeEmpty();

			for ( let i = 0; i < validTargets.length; i ++ ) {

				_scratchBox.expandByObject( validTargets[ i ] );

			}

			_scratchBox.getCenter( _boxCenter );
			_rayDir.subVectors( _boxCenter, _pos );

			if ( _rayDir.lengthSq() > 1e-6 ) {

				_rayDir.normalize();
				_rayOrigin.copy( _pos ).addScaledVector( _rayDir, - 0.5 );

			} else {

				_rayDir.set( 0, - 1, 0 );
				_rayOrigin.copy( _pos ).addScaledVector( _worldUpY, 2.0 );

			}

		}

		_raycaster.set( _rayOrigin, _rayDir );
		_raycaster.near = 0;
		_raycaster.far = rayDistance;

		let hits = _raycaster.intersectObjects( validTargets, true );

		// Fallback attempt from further back along normal if initial offset started behind thin geometry
		if ( hits.length === 0 && hasExplicitNormal ) {

			_rayOrigin.copy( _pos ).addScaledVector( _norm, rayDistance * 0.5 );
			_raycaster.set( _rayOrigin, _rayDir );
			hits = _raycaster.intersectObjects( validTargets, true );

		}

		if ( hits.length === 0 ) return false;

		const hit = hits[ 0 ];
		_pos.copy( hit.point );

		if ( hit.face && hit.object ) {

			_normalMat.getNormalMatrix( hit.object.matrixWorld );
			_hitNormal.copy( hit.face.normal ).applyMatrix3( _normalMat ).normalize();

			// Ensure surface normal faces outward toward the projector ray
			if ( _hitNormal.dot( _rayDir ) > 0 ) {

				_hitNormal.negate();

			}

			_norm.copy( _hitNormal );

		}

		// Convert world-space hit position & normal into this projector's local coordinate frame
		this.updateMatrixWorld( true );

		if ( ! this.matrixWorld.equals( _basisMat.identity() ) ) {

			_invWorldMat.copy( this.matrixWorld ).invert();
			_pos.applyMatrix4( _invWorldMat );
			_normalMat.getNormalMatrix( _invWorldMat );
			_norm.applyMatrix3( _normalMat ).normalize();

		}

		return true;

	}

	/**
	 * Stamps an alpha-masked 3D decal oriented cleanly along `normal` (or raycasted onto `targetMesh`
	 * when provided) with Z-fighting-free polygon offset material settings.
	 *
	 * @param {Object} [options={}] - Decal placement & styling configuration.
	 * @param {string} [options.preset='GRAFFITI_TAG'] - Key in {@link DECAL_PRESETS}.
	 * @param {Texture} [options.texture] - Optional custom Three.js alpha texture (alias: `map`).
	 * @param {(Vector3|Array<number>|Object)} [options.position] - World/local stamp position.
	 * @param {(Vector3|Array<number>|Object)} [options.normal] - Outward surface normal.
	 * @param {(Vector3|Array<number>|Object)} [options.up] - Optional preferred in-plane `+Y` axis (e.g. path forward direction).
	 * @param {(number|Array<number>|Object)} [options.size] - Decal size (`scalar`, `[ w, h ]`, or `{ width, height }`).
	 * @param {number} [options.rotation=0] - In-plane roll angle in radians around `normal`.
	 * @param {number} [options.opacity=1] - Material opacity in `[ 0, 1 ]`.
	 * @param {(string|number|Color|Array<number>)} [options.color] - Primary color override.
	 * @param {(string|number|Color|Array<number>)} [options.secondaryColor] - Secondary color override.
	 * @param {string} [options.text] - Custom stencil/tag/poster text.
	 * @param {number} [options.emissiveIntensity] - Emissive glow strength (defaults to preset value; `0.85` for `NEON_POSTER`).
	 * @param {?(Object3D|Array<Object3D>)} [options.targetMesh=null] - Optional mesh(es) to raycast onto.
	 * @param {number} [options.seed=42] - Deterministic texture seed.
	 * @param {number} [options.textureSize] - Override texture resolution.
	 * @param {number} [options.surfaceOffset] - Micro normal offset (default `0.003`).
	 * @param {number} [options.renderOrder=1] - Transparent sort order.
	 * @param {boolean} [options.doubleSide=false] - Render both front & back faces.
	 * @return {Mesh} Newly stamped decal `Mesh` (also pushed into `this.decals`).
	 */
	stampDecal( options = {} ) {

		const opts = options || {};
		const preset = _resolveDecalPreset( opts.preset || 'GRAFFITI_TAG' );
		const customTex = opts.texture || opts.map || null;
		const tex = customTex || this._getOrCreateTexture( preset.name, opts );

		const [ width, height ] = _resolveDecalSize( opts.size, preset.defaultSize );
		const rotation = opts.rotation !== undefined ? Number( opts.rotation ) : 0.0;
		const opacity = _clamp( opts.opacity !== undefined ? Number( opts.opacity ) : 1.0, 0.0, 1.0 );
		const surfaceOffset = opts.surfaceOffset !== undefined ? Number( opts.surfaceOffset ) : this._defaultSurfaceOffset;
		const emissiveIntensity = opts.emissiveIntensity !== undefined ? Math.max( 0.0, Number( opts.emissiveIntensity ) ) : preset.emissiveIntensity;

		_readVec3( opts.position, _pos, 0, 0, 0 );
		const hasExplicitNormal = opts.normal !== undefined && opts.normal !== null;
		_readVec3( opts.normal, _norm, 0, 0, 1 );

		if ( _norm.lengthSq() < 1e-8 ) {

			_norm.set( 0, 0, 1 );

		} else {

			_norm.normalize();

		}

		let snapped = false;

		if ( opts.targetMesh ) {

			snapped = this._projectOntoTargetMesh( opts.targetMesh, opts, hasExplicitNormal );

		}

		// Build right-handed orthonormal surface basis (right, up, normal) with PlaneGeometry facing +Z -> normal
		let basisReady = false;

		if ( opts.up ) {

			_readVec3( opts.up, _upVec, 0, 1, 0 );
			_upVec.addScaledVector( _norm, - _upVec.dot( _norm ) );

			if ( _upVec.lengthSq() > 1e-6 ) {

				_upVec.normalize();
				_rightVec.crossVectors( _upVec, _norm ).normalize();
				_upVec.crossVectors( _norm, _rightVec ).normalize();
				basisReady = true;

			}

		}

		if ( ! basisReady ) {

			const refUp = Math.abs( _norm.y ) < 0.99 ? _worldUpY : _worldUpZ;
			_rightVec.crossVectors( refUp, _norm ).normalize();
			_upVec.crossVectors( _norm, _rightVec ).normalize();

		}

		_basisMat.makeBasis( _rightVec, _upVec, _norm );

		const geometry = new PlaneGeometry( width, height );
		const matParams = {
			map: tex,
			transparent: true,
			opacity,
			depthWrite: false,
			depthTest: true,
			polygonOffset: true,
			polygonOffsetFactor: - 4,
			polygonOffsetUnits: - 4,
			roughness: opts.roughness !== undefined ? Number( opts.roughness ) : preset.roughness,
			metalness: opts.metalness !== undefined ? Number( opts.metalness ) : preset.metalness,
			side: opts.doubleSide ? DoubleSide : FrontSide
		};

		if ( customTex && opts.color !== undefined ) {

			matParams.color = new Color( opts.color );

		}

		if ( emissiveIntensity > 0.0 ) {

			matParams.emissive = new Color( 0xffffff );
			matParams.emissiveMap = tex;
			matParams.emissiveIntensity = emissiveIntensity;

		}

		const material = new MeshStandardMaterial( matParams );
		const mesh = new Mesh( geometry, material );
		mesh.name = `Decal_${ preset.name }_${ this.decals.length }`;
		mesh.isDecalMesh = true;
		mesh.castShadow = false;
		mesh.receiveShadow = true;
		mesh.renderOrder = opts.renderOrder !== undefined ? opts.renderOrder : 1;

		mesh.position.copy( _pos ).addScaledVector( _norm, surfaceOffset );
		mesh.quaternion.setFromRotationMatrix( _basisMat );

		if ( rotation !== 0.0 ) {

			_rollQuat.setFromAxisAngle( _zAxis, rotation );
			mesh.quaternion.multiply( _rollQuat );

		}

		mesh.userData.decal = {
			preset: preset.name,
			position: [ mesh.position.x, mesh.position.y, mesh.position.z ],
			normal: [ _norm.x, _norm.y, _norm.z ],
			size: [ width, height ],
			rotation,
			opacity,
			emissiveIntensity,
			snapped
		};

		this.add( mesh );
		this.decals.push( mesh );
		return mesh;

	}

	/**
	 * Stamps a sequence of alpha-masked decals along a 3D polyline path (e.g., footprints,
	 * tire skids, mud tracks, or scorch trails), optionally resampled by uniform arc-length `spacing`
	 * or `count` and aligned cleanly to the local path tangent.
	 *
	 * @param {Array<(Vector3|Array<number>|Object)>} points - Ordered path control points.
	 * @param {Object} [options={}] - Path-stamping & `stampDecal` options.
	 * @param {number} [options.spacing] - Uniform world-space arc-length spacing between stamps.
	 * @param {number} [options.count] - Explicit number of evenly-spaced stamps along the path.
	 * @param {boolean} [options.alignToPath=true] - Align each decal's local `+Y` axis along path direction.
	 * @param {number} [options.alternateOffset=0] - Alternating left/right lateral offset per stamp.
	 * @param {number} [options.jitterRotation=0] - Deterministic random roll jitter in radians.
	 * @param {number} [options.jitterScale=0] - Deterministic random scale variation fraction (`0..0.5`).
	 * @param {number} [options.seed=42] - Deterministic seed for jitter.
	 * @return {Array<Mesh>} Newly stamped decal `Mesh` instances along the path.
	 */
	stampAlongPath( points, options = {} ) {

		if ( ! Array.isArray( points ) || points.length === 0 ) return [];

		const opts = options || {};
		const alignToPath = opts.alignToPath !== false;
		const alternateOffset = opts.alternateOffset !== undefined ? Number( opts.alternateOffset ) : 0.0;
		const jitterRotation = opts.jitterRotation !== undefined ? Number( opts.jitterRotation ) : 0.0;
		const jitterScale = _clamp( opts.jitterScale !== undefined ? Number( opts.jitterScale ) : 0.0, 0.0, 0.8 );
		const baseRotation = opts.rotation !== undefined ? Number( opts.rotation ) : 0.0;
		const preset = _resolveDecalPreset( opts.preset || 'FOOTPRINT_PAIR' );
		const baseSize = _resolveDecalSize( opts.size, preset.defaultSize );
		const rng = _mulberry32( ( ( opts.seed !== undefined ? opts.seed : 42 ) + 9173 ) >>> 0 );

		// Normalize path vertices into Vector3 copies
		const verts = [];

		for ( let i = 0; i < points.length; i ++ ) {

			verts.push( _readVec3( points[ i ], new Vector3(), 0, 0, 0 ) );

		}

		// Single-point shortcut
		if ( verts.length === 1 ) {

			return [ this.stampDecal( Object.assign( {}, opts, { preset: preset.name, position: verts[ 0 ] } ) ) ];

		}

		// Compute cumulative arc length along polyline
		const cumLen = new Float64Array( verts.length );
		let totalLen = 0.0;

		for ( let i = 1; i < verts.length; i ++ ) {

			totalLen += verts[ i ].distanceTo( verts[ i - 1 ] );
			cumLen[ i ] = totalLen;

		}

		// Build list of { pos, dir } samples
		const samples = [];
		const spacing = opts.spacing !== undefined ? Number( opts.spacing ) : 0.0;
		const explicitCount = opts.count !== undefined ? Math.max( 1, Math.floor( opts.count ) ) : 0;

		if ( ( spacing > 1e-4 || explicitCount > 0 ) && totalLen > 1e-5 ) {

			const stepCount = explicitCount > 0
				? explicitCount
				: Math.max( 2, Math.floor( totalLen / spacing ) + 1 );

			let segIdx = 0;

			for ( let s = 0; s < stepCount; s ++ ) {

				const frac = stepCount === 1 ? 0.0 : s / ( stepCount - 1 );
				const targetDist = frac * totalLen;

				while ( segIdx < verts.length - 2 && cumLen[ segIdx + 1 ] < targetDist ) {

					segIdx ++;

				}

				const segStart = cumLen[ segIdx ];
				const segEnd = cumLen[ segIdx + 1 ];
				const segLen = Math.max( 1e-6, segEnd - segStart );
				const localT = _clamp( ( targetDist - segStart ) / segLen, 0.0, 1.0 );

				const p = new Vector3().lerpVectors( verts[ segIdx ], verts[ segIdx + 1 ], localT );
				const dir = new Vector3().subVectors( verts[ segIdx + 1 ], verts[ segIdx ] );

				if ( dir.lengthSq() > 1e-8 ) dir.normalize();
				else dir.set( 0, 0, - 1 );

				samples.push( { pos: p, dir } );

			}

		} else {

			for ( let i = 0; i < verts.length; i ++ ) {

				const prev = verts[ Math.max( 0, i - 1 ) ];
				const next = verts[ Math.min( verts.length - 1, i + 1 ) ];
				const dir = new Vector3().subVectors( next, prev );

				if ( dir.lengthSq() > 1e-8 ) dir.normalize();
				else dir.set( 0, 0, - 1 );

				samples.push( { pos: verts[ i ].clone(), dir } );

			}

		}

		const stamped = [];
		const defaultNormal = opts.normal !== undefined ? opts.normal : [ 0, 1, 0 ];
		const pathNorm = _readVec3( defaultNormal, new Vector3(), 0, 1, 0 ).normalize();

		for ( let i = 0; i < samples.length; i ++ ) {

			const sample = samples[ i ];
			const pos = sample.pos;

			if ( alternateOffset !== 0.0 ) {

				_tangent.crossVectors( sample.dir, pathNorm );

				if ( _tangent.lengthSq() > 1e-6 ) {

					_tangent.normalize();
					pos.addScaledVector( _tangent, ( i % 2 === 0 ? - 1 : 1 ) * alternateOffset );

				}

			}

			const scaleFactor = jitterScale > 0.0 ? ( 1.0 + ( rng() * 2.0 - 1.0 ) * jitterScale ) : 1.0;
			const rotOffset = jitterRotation !== 0.0 ? ( rng() * 2.0 - 1.0 ) * jitterRotation : 0.0;

			const stampOpts = Object.assign( {}, opts, {
				preset: preset.name,
				position: pos,
				normal: opts.normal !== undefined ? opts.normal : pathNorm,
				up: alignToPath ? sample.dir : opts.up,
				size: [ baseSize[ 0 ] * scaleFactor, baseSize[ 1 ] * scaleFactor ],
				rotation: baseRotation + rotOffset
			} );

			stamped.push( this.stampDecal( stampOpts ) );

		}

		return stamped;

	}

	/**
	 * Removes all stamped decals from the projector and disposes their geometries, materials,
	 * and projector-owned cached textures.
	 */
	clear() {

		for ( let i = 0; i < this.decals.length; i ++ ) {

			const decal = this.decals[ i ];
			this.remove( decal );

			if ( decal.geometry ) decal.geometry.dispose();
			if ( decal.material ) decal.material.dispose();

		}

		this.decals.length = 0;

		for ( const tex of this._ownedTextures ) {

			tex.dispose();

		}

		this._ownedTextures.clear();
		this._textureCache.clear();

	}

	/**
	 * Disposes all stamped decals and GPU resources owned by this projector.
	 */
	dispose() {

		this.clear();

	}

}
