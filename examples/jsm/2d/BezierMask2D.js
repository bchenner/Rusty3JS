/**
 * Animated 2D Vector Rotoscoping & Feathered Track-Matte Masking for Rusty3JS v0.8.0.
 *
 * After Effects / Nuke–style animated cubic Bézier rotoscope masks with keyframed spline
 * morphing, Gaussian feathering, signed-distance expansion/choke, and inversion:
 * - 100% WebGL + WebGPU + Node.js safe (imports exclusively from `'three'`).
 * - Pure-time deterministic `evaluate( timeSeconds )` rasterizing into a persistent RGBA mask
 *   buffer (`CanvasTexture` with real `ctx.filter = blur(...)` in browsers, or exact analytical
 *   signed-distance + Gaussian `erfc` CPU rasterizer into `DataTexture` in headless Node).
 * - Built-in shape presets (`ELLIPSE`, `ROUNDED_RECT`, `STAR`, `DIAGONAL_WIPE`, `DIAMOND`)
 *   plus arbitrary keyframed Bezier knot morphing (auto-subdivides mismatched knot counts).
 *
 * @module BezierMask2D
 */

import {
	CanvasTexture,
	ClampToEdgeWrapping,
	DataTexture,
	LinearFilter,
	RGBAFormat,
	UnsignedByteType
} from 'three';

const TWO_PI = Math.PI * 2;
const KAPPA = 4 * ( Math.SQRT2 - 1 ) / 3;
const KEYFRAME_TIME_EPS = 1e-9;

/**
 * Frozen catalog of built-in 2D vector mask presets supported by {@link BezierMask2D.fromPreset}
 * and {@link createPresetMaskKnots}.
 *
 * @constant
 * @type {Readonly<{ ELLIPSE: string, ROUNDED_RECT: string, STAR: string, DIAGONAL_WIPE: string, DIAMOND: string }>}
 */
export const MASK_SHAPE_PRESETS = Object.freeze( {
	ELLIPSE: 'ELLIPSE',
	ROUNDED_RECT: 'ROUNDED_RECT',
	STAR: 'STAR',
	DIAGONAL_WIPE: 'DIAGONAL_WIPE',
	DIAMOND: 'DIAMOND'
} );

/**
 * Fast Abramowitz & Stegun (7.1.26) error function approximation (`|err| < 1.5e-7`).
 * Used by the headless CPU rasterizer to match CSS/Canvas2D Gaussian `blur(feather)` analytically.
 *
 * @private
 * @param {number} x - Input value.
 * @return {number} `erf( x )` in `[-1, 1]`.
 */
function _erf( x ) {

	const sign = x < 0 ? - 1 : 1;
	const ax = x < 0 ? - x : x;
	const t = 1.0 / ( 1.0 + 0.3275911 * ax );
	const poly = ( ( ( ( 1.061405429 * t - 1.453152027 ) * t ) + 1.421413741 ) * t - 0.284496736 ) * t + 0.254829592;
	const y = 1.0 - poly * t * Math.exp( - ax * ax );
	return sign * y;

}

/**
 * The pixel for a density: the same byte in all four channels.
 *
 * @private
 * @param {number} alpha - Density of the mask from 0 to 1.
 * @param {boolean} invert - Whether to turn it round.
 * @param {number} opacity - Opacity of the whole mask.
 * @return {number} The four bytes as one integer.
 */
function _toPixel( alpha, invert, opacity ) {

	return Math.round( Math.max( 0, Math.min( 1, ( invert ? 1 - alpha : alpha ) * opacity ) ) * 255 ) * 0x01010101;

}

/**
 * The first pixel of a row with its middle at or right of a position.
 *
 * @private
 * @param {number} position - Position in the row.
 * @param {number} width - Length of the row.
 * @return {number} Index from 0 to `width`.
 */
function _firstAt( position, width ) {

	return Math.max( 0, Math.min( width, Math.ceil( position - 0.5 ) ) );

}

/**
 * Normalizes a flexible knot specification into canonical `{ x, y, inX, inY, outX, outY }` format,
 * where `( inX, inY )` and `( outX, outY )` are relative Bézier tangent offsets from `( x, y )`.
 *
 * Accepts:
 * - `{ x, y, inX?, inY?, outX?, outY? }`
 * - `{ x, y, handleIn?: [ dx, dy ] | { x, y }, handleOut?: [ dx, dy ] | { x, y } }`
 * - `[ x, y ]` sharp polygon vertex tuple
 *
 * @private
 * @param {Object|Array<number>} raw - Raw knot descriptor.
 * @return {{ x: number, y: number, inX: number, inY: number, outX: number, outY: number }} Canonical knot object.
 */
function _normalizeKnot( raw ) {

	if ( Array.isArray( raw ) ) {

		return {
			x: Number( raw[ 0 ] ) || 0,
			y: Number( raw[ 1 ] ) || 0,
			inX: 0,
			inY: 0,
			outX: 0,
			outY: 0
		};

	}

	const k = raw || {};
	const x = Number( k.x ) || 0;
	const y = Number( k.y ) || 0;

	let inX = Number( k.inX );
	let inY = Number( k.inY );
	let outX = Number( k.outX );
	let outY = Number( k.outY );

	const hIn = k.handleIn !== undefined ? k.handleIn : k.inHandle;

	if ( ! Number.isFinite( inX ) || ! Number.isFinite( inY ) ) {

		if ( Array.isArray( hIn ) ) {

			inX = Number( hIn[ 0 ] ) || 0;
			inY = Number( hIn[ 1 ] ) || 0;

		} else if ( hIn && typeof hIn === 'object' ) {

			inX = Number( hIn.x ) || 0;
			inY = Number( hIn.y ) || 0;

		} else {

			inX = 0;
			inY = 0;

		}

	}

	const hOut = k.handleOut !== undefined ? k.handleOut : k.outHandle;

	if ( ! Number.isFinite( outX ) || ! Number.isFinite( outY ) ) {

		if ( Array.isArray( hOut ) ) {

			outX = Number( hOut[ 0 ] ) || 0;
			outY = Number( hOut[ 1 ] ) || 0;

		} else if ( hOut && typeof hOut === 'object' ) {

			outX = Number( hOut.x ) || 0;
			outY = Number( hOut.y ) || 0;

		} else {

			outX = 0;
			outY = 0;

		}

	}

	return { x, y, inX, inY, outX, outY };

}

/**
 * Deep-clones and normalizes an array of Bézier knots.
 *
 * @private
 * @param {Array<Object|Array<number>>} knots - Raw knot array.
 * @return {Array<{ x: number, y: number, inX: number, inY: number, outX: number, outY: number }>} Normalized knots.
 */
function _normalizeKnotList( knots ) {

	if ( ! Array.isArray( knots ) ) return [];

	const out = new Array( knots.length );

	for ( let i = 0; i < knots.length; i ++ ) {

		out[ i ] = _normalizeKnot( knots[ i ] );

	}

	return out;

}

/**
 * Rotates a list of canonical knots around `( cx, cy )` by `angleRad` radians in place.
 *
 * @private
 * @param {Array<Object>} knots - Canonical knots.
 * @param {number} cx - Center X.
 * @param {number} cy - Center Y.
 * @param {number} angleRad - Rotation angle in radians.
 * @return {Array<Object>} Rotated knots.
 */
function _rotateKnots( knots, cx, cy, angleRad ) {

	if ( ! angleRad ) return knots;

	const cosA = Math.cos( angleRad );
	const sinA = Math.sin( angleRad );

	for ( let i = 0; i < knots.length; i ++ ) {

		const k = knots[ i ];
		const dx = k.x - cx;
		const dy = k.y - cy;
		k.x = cx + dx * cosA - dy * sinA;
		k.y = cy + dx * sinA + dy * cosA;

		const inX = k.inX;
		const inY = k.inY;
		k.inX = inX * cosA - inY * sinA;
		k.inY = inX * sinA + inY * cosA;

		const outX = k.outX;
		const outY = k.outY;
		k.outX = outX * cosA - outY * sinA;
		k.outY = outX * sinA + outY * cosA;

	}

	return knots;

}

/**
 * Subdivides a closed cubic Bézier knot list cleanly via exact De Casteljau bisection until
 * it reaches `targetCount` knots, enabling smooth keyframe morphing between shapes with
 * different control point counts (e.g. `DIAMOND` -> `STAR`).
 *
 * @private
 * @param {Array<Object>} knots - Canonical closed knot list (`length >= 2`).
 * @param {number} targetCount - Desired knot count (`>= knots.length`).
 * @return {Array<Object>} Subdivided knot list of length `targetCount`.
 */
function _subdivideClosedKnots( knots, targetCount ) {

	const list = knots.map( ( k ) => ( {
		x: k.x,
		y: k.y,
		inX: k.inX,
		inY: k.inY,
		outX: k.outX,
		outY: k.outY
	} ) );

	if ( list.length < 2 || list.length >= targetCount ) return list;

	while ( list.length < targetCount ) {

		// Split the longest chord span to keep parameterization balanced
		let bestIdx = 0;
		let bestLenSq = - 1;

		for ( let i = 0; i < list.length; i ++ ) {

			const a = list[ i ];
			const b = list[ ( i + 1 ) % list.length ];
			const dx = b.x - a.x;
			const dy = b.y - a.y;
			const lenSq = dx * dx + dy * dy;

			if ( lenSq > bestLenSq ) {

				bestLenSq = lenSq;
				bestIdx = i;

			}

		}

		const nextIdx = ( bestIdx + 1 ) % list.length;
		const a = list[ bestIdx ];
		const b = list[ nextIdx ];

		const p0x = a.x;
		const p0y = a.y;
		const p1x = a.x + a.outX;
		const p1y = a.y + a.outY;
		const p2x = b.x + b.inX;
		const p2y = b.y + b.inY;
		const p3x = b.x;
		const p3y = b.y;

		// De Casteljau midpoint (t = 0.5)
		const q0x = ( p0x + p1x ) * 0.5;
		const q0y = ( p0y + p1y ) * 0.5;
		const q1x = ( p1x + p2x ) * 0.5;
		const q1y = ( p1y + p2y ) * 0.5;
		const q2x = ( p2x + p3x ) * 0.5;
		const q2y = ( p2y + p3y ) * 0.5;

		const r0x = ( q0x + q1x ) * 0.5;
		const r0y = ( q0y + q1y ) * 0.5;
		const r1x = ( q1x + q2x ) * 0.5;
		const r1y = ( q1y + q2y ) * 0.5;

		const mx = ( r0x + r1x ) * 0.5;
		const my = ( r0y + r1y ) * 0.5;

		a.outX = q0x - a.x;
		a.outY = q0y - a.y;
		b.inX = q2x - b.x;
		b.inY = q2y - b.y;

		const midKnot = {
			x: mx,
			y: my,
			inX: r0x - mx,
			inY: r0y - my,
			outX: r1x - mx,
			outY: r1y - my
		};

		list.splice( bestIdx + 1, 0, midKnot );

	}

	return list;

}

/**
 * Evaluates a single 2D cubic Bézier curve `B(t)` for `t` in `[ 0, 1 ]`.
 *
 * Accepts control points as `{ x, y }` objects or `[ x, y ]` arrays. When `target` is provided,
 * writes directly into `target` (`{ x, y }` or `[ x, y ]`) with zero heap allocations.
 *
 * @param {(Object|Array<number>)} p0 - Start anchor point.
 * @param {(Object|Array<number>)} p1 - First control handle point.
 * @param {(Object|Array<number>)} p2 - Second control handle point.
 * @param {(Object|Array<number>)} p3 - End anchor point.
 * @param {number} t - Curve parameter in `[ 0, 1 ]`.
 * @param {(Object|Array<number>)} [target] - Optional output point object or 2-element array.
 * @return {Object|Array<number>} Evaluated 2D point `{ x, y }` (or `target` if provided).
 */
export function evaluateCubicBezier2D( p0, p1, p2, p3, t, target ) {

	const x0 = Array.isArray( p0 ) ? p0[ 0 ] : p0.x;
	const y0 = Array.isArray( p0 ) ? p0[ 1 ] : p0.y;
	const x1 = Array.isArray( p1 ) ? p1[ 0 ] : p1.x;
	const y1 = Array.isArray( p1 ) ? p1[ 1 ] : p1.y;
	const x2 = Array.isArray( p2 ) ? p2[ 0 ] : p2.x;
	const y2 = Array.isArray( p2 ) ? p2[ 1 ] : p2.y;
	const x3 = Array.isArray( p3 ) ? p3[ 0 ] : p3.x;
	const y3 = Array.isArray( p3 ) ? p3[ 1 ] : p3.y;

	const u = 1.0 - t;
	const uu = u * u;
	const uuu = uu * u;
	const tt = t * t;
	const ttt = tt * t;
	const c1 = 3.0 * uu * t;
	const c2 = 3.0 * u * tt;

	const x = uuu * x0 + c1 * x1 + c2 * x2 + ttt * x3;
	const y = uuu * y0 + c1 * y1 + c2 * y2 + ttt * y3;

	if ( target ) {

		if ( Array.isArray( target ) ) {

			target[ 0 ] = x;
			target[ 1 ] = y;
			return target;

		}

		target.x = x;
		target.y = y;
		return target;

	}

	return { x, y };

}

/**
 * Samples a closed cubic Bézier knot list into an ordered 2D polygon contour.
 *
 * Each knot `{ x, y, inX?, inY?, outX?, outY? }` connects to the next knot (wrapping from last
 * back to first) via a cubic Bézier span subdivided into `segmentsPerSpan` samples.
 *
 * @param {Array<Object|Array<number>>} knots - Closed Bézier knot array.
 * @param {number} [segmentsPerSpan=16] - Subdivision steps per cubic span.
 * @return {Array<{ x: number, y: number }>} Sampled closed contour vertices.
 */
export function sampleClosedMaskContour( knots, segmentsPerSpan = 16 ) {

	const norm = _normalizeKnotList( knots );
	const count = norm.length;
	if ( count < 2 ) return [];

	const segs = Math.max( 1, Math.floor( Number( segmentsPerSpan ) || 16 ) );
	const contour = new Array( count * segs );
	const p0 = { x: 0, y: 0 };
	const p1 = { x: 0, y: 0 };
	const p2 = { x: 0, y: 0 };
	const p3 = { x: 0, y: 0 };

	let outIdx = 0;

	for ( let i = 0; i < count; i ++ ) {

		const a = norm[ i ];
		const b = norm[ ( i + 1 ) % count ];

		p0.x = a.x;
		p0.y = a.y;
		p1.x = a.x + a.outX;
		p1.y = a.y + a.outY;
		p2.x = b.x + b.inX;
		p2.y = b.y + b.inY;
		p3.x = b.x;
		p3.y = b.y;

		for ( let s = 0; s < segs; s ++ ) {

			const pt = { x: 0, y: 0 };
			evaluateCubicBezier2D( p0, p1, p2, p3, s / segs, pt );
			contour[ outIdx ++ ] = pt;

		}

	}

	return contour;

}

/**
 * Builds canonical closed cubic Bézier knots in normalized `[ 0, 1 ] x [ 0, 1 ]` mask space
 * for any preset in {@link MASK_SHAPE_PRESETS}.
 *
 * @param {string} presetName - Preset key from {@link MASK_SHAPE_PRESETS}.
 * @param {Object} [options={}] - Shape geometry options (`cx`, `cy`, `rx`, `ry`, `rectWidth`, `rectHeight`, `radius`, `points`, `outerRadius`, `innerRadius`, `progress`, `slant`, `rotation`).
 * @return {Array<{ x: number, y: number, inX: number, inY: number, outX: number, outY: number }>} Closed Bézier knot array.
 */
export function createPresetMaskKnots( presetName, options = {} ) {

	const key = String( presetName || MASK_SHAPE_PRESETS.ELLIPSE ).trim().toUpperCase();
	const opts = options || {};
	const cx = opts.cx !== undefined ? Number( opts.cx ) : 0.5;
	const cy = opts.cy !== undefined ? Number( opts.cy ) : 0.5;
	const rotation = Number( opts.rotation ) || 0;

	let knots;

	if ( key === MASK_SHAPE_PRESETS.ELLIPSE ) {

		const rx = opts.rx !== undefined ? Math.max( 0.001, Number( opts.rx ) ) : ( opts.radius !== undefined ? Math.max( 0.001, Number( opts.radius ) ) : 0.35 );
		const ry = opts.ry !== undefined ? Math.max( 0.001, Number( opts.ry ) ) : ( opts.radius !== undefined ? Math.max( 0.001, Number( opts.radius ) ) : 0.35 );
		const kx = rx * KAPPA;
		const ky = ry * KAPPA;

		knots = [
			{ x: cx, y: cy - ry, inX: - kx, inY: 0, outX: kx, outY: 0 },
			{ x: cx + rx, y: cy, inX: 0, inY: - ky, outX: 0, outY: ky },
			{ x: cx, y: cy + ry, inX: kx, inY: 0, outX: - kx, outY: 0 },
			{ x: cx - rx, y: cy, inX: 0, inY: ky, outX: 0, outY: - ky }
		];

	} else if ( key === MASK_SHAPE_PRESETS.ROUNDED_RECT ) {

		const rw = opts.rectWidth !== undefined
			? Number( opts.rectWidth )
			: ( opts.width !== undefined && Number( opts.width ) <= 1.0 ? Number( opts.width ) : 0.7 );
		const rh = opts.rectHeight !== undefined
			? Number( opts.rectHeight )
			: ( opts.height !== undefined && Number( opts.height ) <= 1.0 ? Number( opts.height ) : 0.5 );
		const hw = Math.max( 0.002, rw * 0.5 );
		const hh = Math.max( 0.002, rh * 0.5 );
		const r = Math.max( 0, Math.min( opts.radius !== undefined ? Number( opts.radius ) : 0.08, hw, hh ) );
		const kr = r * KAPPA;

		const left = cx - hw;
		const right = cx + hw;
		const top = cy - hh;
		const bottom = cy + hh;

		knots = [
			{ x: left + r, y: top, inX: - kr, inY: 0, outX: 0, outY: 0 },
			{ x: right - r, y: top, inX: 0, inY: 0, outX: kr, outY: 0 },
			{ x: right, y: top + r, inX: 0, inY: - kr, outX: 0, outY: 0 },
			{ x: right, y: bottom - r, inX: 0, inY: 0, outX: 0, outY: kr },
			{ x: right - r, y: bottom, inX: kr, inY: 0, outX: 0, outY: 0 },
			{ x: left + r, y: bottom, inX: 0, inY: 0, outX: - kr, outY: 0 },
			{ x: left, y: bottom - r, inX: 0, inY: kr, outX: 0, outY: 0 },
			{ x: left, y: top + r, inX: 0, inY: 0, outX: 0, outY: - kr }
		];

	} else if ( key === MASK_SHAPE_PRESETS.STAR ) {

		const points = Math.max( 3, Math.floor( Number( opts.points ) || 5 ) );
		const outerR = opts.outerRadius !== undefined ? Math.max( 0.002, Number( opts.outerRadius ) ) : 0.38;
		const innerR = opts.innerRadius !== undefined ? Math.max( 0.001, Number( opts.innerRadius ) ) : outerR * 0.44;
		const total = points * 2;
		const startAngle = - Math.PI * 0.5;
		knots = new Array( total );

		for ( let i = 0; i < total; i ++ ) {

			const angle = startAngle + ( i / total ) * TWO_PI;
			const rad = ( i & 1 ) === 0 ? outerR : innerR;
			knots[ i ] = {
				x: cx + Math.cos( angle ) * rad,
				y: cy + Math.sin( angle ) * rad,
				inX: 0,
				inY: 0,
				outX: 0,
				outY: 0
			};

		}

	} else if ( key === MASK_SHAPE_PRESETS.DIAGONAL_WIPE ) {

		const progress = opts.progress !== undefined ? Math.max( 0, Math.min( 1, Number( opts.progress ) ) ) : 0.5;
		const slant = opts.slant !== undefined ? Number( opts.slant ) : 0.24;
		const pad = 0.05;
		const halfSlant = slant * 0.5;
		const absHalf = Math.abs( halfSlant );
		const xLeft = - pad - absHalf - 0.1;
		const xEdge = ( - pad - absHalf ) + progress * ( 1.0 + 2.0 * pad + 2.0 * absHalf );

		knots = [
			{ x: xLeft, y: - pad, inX: 0, inY: 0, outX: 0, outY: 0 },
			{ x: xEdge + halfSlant, y: - pad, inX: 0, inY: 0, outX: 0, outY: 0 },
			{ x: xEdge - halfSlant, y: 1.0 + pad, inX: 0, inY: 0, outX: 0, outY: 0 },
			{ x: xLeft, y: 1.0 + pad, inX: 0, inY: 0, outX: 0, outY: 0 }
		];

	} else if ( key === MASK_SHAPE_PRESETS.DIAMOND ) {

		const rx = opts.rx !== undefined ? Math.max( 0.001, Number( opts.rx ) ) : ( opts.radius !== undefined ? Math.max( 0.001, Number( opts.radius ) ) : 0.35 );
		const ry = opts.ry !== undefined ? Math.max( 0.001, Number( opts.ry ) ) : ( opts.radius !== undefined ? Math.max( 0.001, Number( opts.radius ) ) : 0.35 );

		knots = [
			{ x: cx, y: cy - ry, inX: 0, inY: 0, outX: 0, outY: 0 },
			{ x: cx + rx, y: cy, inX: 0, inY: 0, outX: 0, outY: 0 },
			{ x: cx, y: cy + ry, inX: 0, inY: 0, outX: 0, outY: 0 },
			{ x: cx - rx, y: cy, inX: 0, inY: 0, outX: 0, outY: 0 }
		];

	} else {

		throw new Error( `BezierMask2D: Unknown preset "${ presetName }". Expected one of: ${ Object.keys( MASK_SHAPE_PRESETS ).join( ', ' ) }.` );

	}

	return _rotateKnots( knots, cx, cy, rotation );

}

/**
 * Evaluates exact signed distance (in pixels, negative inside, positive outside) and parity
 * containment for pixel coordinate `( px, py )` against precomputed edge buffers.
 *
 * @private
 * @param {number} px - Pixel X coordinate.
 * @param {number} py - Pixel Y coordinate.
 * @param {Float64Array} axArr - Edge start X array.
 * @param {Float64Array} ayArr - Edge start Y array.
 * @param {Float64Array} bxArr - Edge end X array.
 * @param {Float64Array} byArr - Edge end Y array.
 * @param {Float64Array} exArr - Edge delta X array.
 * @param {Float64Array} eyArr - Edge delta Y array.
 * @param {Float64Array} invLenSqArr - Reciprocal edge squared length array.
 * @param {number} edgeCount - Number of closed polygon edges.
 * @return {number} Signed distance in pixels (negative inside polygon, positive outside).
 */
function _polygonSignedDistancePx( px, py, axArr, ayArr, bxArr, byArr, exArr, eyArr, invLenSqArr, edgeCount ) {

	let minDistSq = Infinity;
	let inside = false;

	for ( let e = 0; e < edgeCount; e ++ ) {

		const ax = axArr[ e ];
		const ay = ayArr[ e ];
		const bx = bxArr[ e ];
		const by = byArr[ e ];

		if ( ( ay > py ) !== ( by > py ) ) {

			const xHit = ax + ( ( py - ay ) * ( bx - ax ) ) / ( by - ay );
			if ( px < xHit ) inside = ! inside;

		}

		const dx = px - ax;
		const dy = py - ay;
		const ex = exArr[ e ];
		const ey = eyArr[ e ];
		const invLenSq = invLenSqArr[ e ];

		let proj = ( dx * ex + dy * ey ) * invLenSq;
		if ( proj < 0.0 ) proj = 0.0;
		else if ( proj > 1.0 ) proj = 1.0;

		const rx = ax + proj * ex - px;
		const ry = ay + proj * ey - py;
		const dSq = rx * rx + ry * ry;
		if ( dSq < minDistSq ) minDistSq = dSq;

	}

	const dist = Math.sqrt( minDistSq );
	return inside ? - dist : dist;

}

/**
 * Animated 2D cubic Bézier rotoscope & feathered track-matte mask.
 *
 * Stores keyframed control knot arrays with smooth cubic or linear interpolation, feather blur
 * radius (px), signed-distance expansion/choke (px), and inversion. Calling `evaluate( timeSeconds )`
 * deterministically rasterizes the mask into `maskRGBA` and updates `texture` (`CanvasTexture` in
 * browsers, `DataTexture` in headless Node).
 */
export class BezierMask2D {

	/**
	 * Constructs an animated 2D Bézier track-matte mask.
	 *
	 * @param {Object} [options={}] - Mask configuration options.
	 * @param {number} [options.width=256] - Mask raster width in pixels.
	 * @param {number} [options.height=256] - Mask raster height in pixels.
	 * @param {number} [options.segmentsPerSpan=16] - Cubic Bézier subdivision count per span.
	 * @param {number} [options.feather=0] - Gaussian feather blur radius in pixels (`>= 0`).
	 * @param {number} [options.expansion=0] - Uniform mask expansion (`> 0`) or choke (`< 0`) in pixels.
	 * @param {boolean} [options.invert=false] - Invert mask polarity (`1 - alpha`).
	 * @param {number} [options.opacity=1.0] - Global mask opacity multiplier in `[ 0, 1 ]`.
	 * @param {string} [options.interpolation='cubic'] - Keyframe interpolation mode: `'cubic'` or `'linear'`.
	 * @param {boolean} [options.useCanvas] - Override browser Canvas2D (`true`) vs CPU SDF (`false`); auto-detected by default.
	 * @param {Array<Object|Array<number>>} [options.knots] - Optional initial static knot list (registered at `t = 0`).
	 * @param {Array<Object>} [options.keyframes] - Optional initial keyframe array `{ time, knots }`.
	 */
	constructor( options = {} ) {

		this.isBezierMask2D = true;

		const opts = options || {};
		this.width = Math.max( 2, Math.floor( Number( opts.width ) || 256 ) );
		this.height = Math.max( 2, Math.floor( Number( opts.height ) || 256 ) );
		this.segmentsPerSpan = Math.max( 2, Math.floor( Number( opts.segmentsPerSpan ) || 16 ) );
		this.feather = Math.max( 0, Number( opts.feather ) || 0 );
		this.expansion = Number( opts.expansion ) || 0;
		this.invert = Boolean( opts.invert );
		this.opacity = opts.opacity !== undefined ? Math.max( 0, Math.min( 1, Number( opts.opacity ) ) ) : 1.0;
		this.interpolation = opts.interpolation === 'linear' ? 'linear' : 'cubic';

		this.keyframes = [];
		this.currentKnots = [];
		this.currentContour = [];
		this.time = 0;
		this._dirty = true;

		// Precomputed edge cache for exact pointInMask() and CPU SDF rasterization
		this._edgeCount = 0;
		this._ax = new Float64Array( 0 );
		this._ay = new Float64Array( 0 );
		this._bx = new Float64Array( 0 );
		this._by = new Float64Array( 0 );
		this._ex = new Float64Array( 0 );
		this._ey = new Float64Array( 0 );
		this._invLenSq = new Float64Array( 0 );
		this._bboxMinX = 0;
		this._bboxMaxX = 0;
		this._bboxMinY = 0;
		this._bboxMaxY = 0;

		this.maskRGBA = new Uint8Array( this.width * this.height * 4 );

		const canUseCanvas = typeof document !== 'undefined' && typeof document.createElement === 'function';
		const wantCanvas = opts.useCanvas !== undefined ? Boolean( opts.useCanvas ) : canUseCanvas;

		this._canvas = null;
		this._ctx = null;
		this._useCanvas = false;

		if ( wantCanvas && canUseCanvas ) {

			const canvas = document.createElement( 'canvas' );
			canvas.width = this.width;
			canvas.height = this.height;
			const ctx = canvas.getContext( '2d', { willReadFrequently: true } );

			if ( ctx ) {

				this._canvas = canvas;
				this._ctx = ctx;
				this._useCanvas = true;
				this.texture = new CanvasTexture( canvas );

			}

		}

		if ( ! this._useCanvas ) {

			this.texture = new DataTexture( this.maskRGBA, this.width, this.height, RGBAFormat, UnsignedByteType );

		}

		this.texture.flipY = true;
		this.texture.wrapS = ClampToEdgeWrapping;
		this.texture.wrapT = ClampToEdgeWrapping;
		this.texture.minFilter = LinearFilter;
		this.texture.magFilter = LinearFilter;
		this.texture.generateMipmaps = false;
		this.texture.needsUpdate = true;

		if ( Array.isArray( opts.knots ) && opts.knots.length >= 2 ) {

			this.addKeyframe( 0, opts.knots );

		}

		if ( Array.isArray( opts.keyframes ) ) {

			for ( let i = 0; i < opts.keyframes.length; i ++ ) {

				const kf = opts.keyframes[ i ];

				if ( kf && Array.isArray( kf.knots ) ) {

					this.addKeyframe( kf.time, kf.knots );

				}

			}

		}

	}

	/**
	 * Creates a {@link BezierMask2D} initialized with a built-in preset from {@link MASK_SHAPE_PRESETS}
	 * and evaluates it immediately at `t = 0`.
	 *
	 * @param {string} presetName - Preset key (`'ELLIPSE'`, `'ROUNDED_RECT'`, `'STAR'`, `'DIAGONAL_WIPE'`, `'DIAMOND'`).
	 * @param {Object} [options={}] - Combined shape & mask options.
	 * @return {BezierMask2D} Ready-to-use evaluated mask instance.
	 */
	static fromPreset( presetName, options = {} ) {

		const opts = options || {};
		const texWidth = opts.textureWidth !== undefined
			? opts.textureWidth
			: ( opts.maskWidth !== undefined ? opts.maskWidth : ( opts.resolution !== undefined ? opts.resolution : ( opts.width !== undefined && Number( opts.width ) > 1 ? opts.width : 256 ) ) );
		const texHeight = opts.textureHeight !== undefined
			? opts.textureHeight
			: ( opts.maskHeight !== undefined ? opts.maskHeight : ( opts.resolution !== undefined ? opts.resolution : ( opts.height !== undefined && Number( opts.height ) > 1 ? opts.height : 256 ) ) );

		const knots = createPresetMaskKnots( presetName, opts );
		const mask = new BezierMask2D( {
			width: texWidth,
			height: texHeight,
			segmentsPerSpan: opts.segmentsPerSpan,
			feather: opts.feather,
			expansion: opts.expansion,
			invert: opts.invert,
			opacity: opts.opacity,
			interpolation: opts.interpolation,
			useCanvas: opts.useCanvas,
			knots
		} );

		mask.evaluate( 0 );
		return mask;

	}

	/**
	 * Inserts or replaces a control-knot keyframe at `timeSeconds`.
	 *
	 * @param {number} timeSeconds - Keyframe timestamp in seconds.
	 * @param {Array<Object|Array<number>>} knots - Closed Bézier knot array in normalized `[ 0, 1 ]` coordinates.
	 * @return {BezierMask2D} This mask for chaining.
	 */
	addKeyframe( timeSeconds, knots ) {

		const t = Number( timeSeconds );

		if ( ! Number.isFinite( t ) ) {

			throw new Error( `BezierMask2D.addKeyframe: Invalid timestamp (${ timeSeconds }).` );

		}

		const normalized = _normalizeKnotList( knots );

		if ( normalized.length < 2 ) {

			throw new Error( 'BezierMask2D.addKeyframe: Expected at least 2 control knots for a closed mask.' );

		}

		for ( let i = 0; i < this.keyframes.length; i ++ ) {

			if ( Math.abs( this.keyframes[ i ].time - t ) <= KEYFRAME_TIME_EPS ) {

				this.keyframes[ i ] = { time: t, knots: normalized };
				this._dirty = true;
				return this;

			}

		}

		this.keyframes.push( { time: t, knots: normalized } );
		this.keyframes.sort( ( a, b ) => a.time - b.time );
		this._dirty = true;
		return this;

	}

	/**
	 * Removes all keyframes from the mask.
	 *
	 * @return {BezierMask2D} This mask for chaining.
	 */
	clearKeyframes() {

		this.keyframes.length = 0;
		this.currentKnots = [];
		this.currentContour = [];
		this._edgeCount = 0;
		this._dirty = true;
		return this;

	}

	/**
	 * Interpolates control knots at `timeSeconds` using smooth cubic Catmull-Rom / Hermite
	 * or linear interpolation, automatically matching differing knot counts via De Casteljau subdivision.
	 *
	 * @param {number} timeSeconds - Absolute timeline timestamp in seconds.
	 * @return {Array<{ x: number, y: number, inX: number, inY: number, outX: number, outY: number }>} Interpolated knots.
	 */
	interpolateKnots( timeSeconds ) {

		const kfs = this.keyframes;
		const n = kfs.length;
		if ( n === 0 ) return [];

		const t = Number( timeSeconds ) || 0;

		if ( n === 1 || t <= kfs[ 0 ].time ) {

			return _normalizeKnotList( kfs[ 0 ].knots );

		}

		if ( t >= kfs[ n - 1 ].time ) {

			return _normalizeKnotList( kfs[ n - 1 ].knots );

		}

		let idx = 0;

		for ( let i = 0; i < n - 1; i ++ ) {

			if ( t >= kfs[ i ].time && t <= kfs[ i + 1 ].time ) {

				idx = i;
				break;

			}

		}

		const kf0 = kfs[ idx ];
		const kf1 = kfs[ idx + 1 ];
		const span = kf1.time - kf0.time;
		const u = span > KEYFRAME_TIME_EPS ? ( t - kf0.time ) / span : 0;

		const kfPrev = kfs[ Math.max( 0, idx - 1 ) ];
		const kfNext = kfs[ Math.min( n - 1, idx + 2 ) ];

		const targetCount = Math.max(
			kfPrev.knots.length,
			kf0.knots.length,
			kf1.knots.length,
			kfNext.knots.length
		);

		const k0 = _subdivideClosedKnots( kf0.knots, targetCount );
		const k1 = _subdivideClosedKnots( kf1.knots, targetCount );

		const result = new Array( targetCount );

		if ( this.interpolation === 'linear' ) {

			for ( let i = 0; i < targetCount; i ++ ) {

				const a = k0[ i ];
				const b = k1[ i ];
				result[ i ] = {
					x: a.x + ( b.x - a.x ) * u,
					y: a.y + ( b.y - a.y ) * u,
					inX: a.inX + ( b.inX - a.inX ) * u,
					inY: a.inY + ( b.inY - a.inY ) * u,
					outX: a.outX + ( b.outX - a.outX ) * u,
					outY: a.outY + ( b.outY - a.outY ) * u
				};

			}

			return result;

		}

		// Smooth cubic interpolation: smoothstep Hermite for 2 keyframes, Catmull-Rom spline for 3+ keyframes
		if ( n === 2 ) {

			const s = u * u * ( 3.0 - 2.0 * u );

			for ( let i = 0; i < targetCount; i ++ ) {

				const a = k0[ i ];
				const b = k1[ i ];
				result[ i ] = {
					x: a.x + ( b.x - a.x ) * s,
					y: a.y + ( b.y - a.y ) * s,
					inX: a.inX + ( b.inX - a.inX ) * s,
					inY: a.inY + ( b.inY - a.inY ) * s,
					outX: a.outX + ( b.outX - a.outX ) * s,
					outY: a.outY + ( b.outY - a.outY ) * s
				};

			}

			return result;

		}

		const kPrev = _subdivideClosedKnots( kfPrev.knots, targetCount );
		const kNext = _subdivideClosedKnots( kfNext.knots, targetCount );
		const u2 = u * u;
		const u3 = u2 * u;

		const catmull = ( p0, p1, p2, p3 ) => 0.5 * (
			( 2.0 * p1 ) +
			( - p0 + p2 ) * u +
			( 2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3 ) * u2 +
			( - p0 + 3.0 * p1 - 3.0 * p2 + p3 ) * u3
		);

		for ( let i = 0; i < targetCount; i ++ ) {

			const km = kPrev[ i ];
			const a = k0[ i ];
			const b = k1[ i ];
			const kp = kNext[ i ];

			result[ i ] = {
				x: catmull( km.x, a.x, b.x, kp.x ),
				y: catmull( km.y, a.y, b.y, kp.y ),
				inX: catmull( km.inX, a.inX, b.inX, kp.inX ),
				inY: catmull( km.inY, a.inY, b.inY, kp.inY ),
				outX: catmull( km.outX, a.outX, b.outX, kp.outX ),
				outY: catmull( km.outY, a.outY, b.outY, kp.outY )
			};

		}

		return result;

	}

	/**
	 * Rebuilds the flat pixel-space edge buffers and bounding box from `this.currentContour`.
	 *
	 * @private
	 */
	_rebuildEdgeCache() {

		const contour = this.currentContour;
		const count = contour.length;

		if ( count < 3 ) {

			this._edgeCount = 0;
			return;

		}

		if ( this._ax.length < count ) {

			this._ax = new Float64Array( count );
			this._ay = new Float64Array( count );
			this._bx = new Float64Array( count );
			this._by = new Float64Array( count );
			this._ex = new Float64Array( count );
			this._ey = new Float64Array( count );
			this._invLenSq = new Float64Array( count );

		}

		const w = this.width;
		const h = this.height;
		let minX = Infinity;
		let maxX = - Infinity;
		let minY = Infinity;
		let maxY = - Infinity;

		for ( let i = 0; i < count; i ++ ) {

			const pA = contour[ i ];
			const pB = contour[ ( i + 1 ) % count ];
			const ax = pA.x * w;
			const ay = pA.y * h;
			const bx = pB.x * w;
			const by = pB.y * h;
			const ex = bx - ax;
			const ey = by - ay;
			const lenSq = ex * ex + ey * ey;

			this._ax[ i ] = ax;
			this._ay[ i ] = ay;
			this._bx[ i ] = bx;
			this._by[ i ] = by;
			this._ex[ i ] = ex;
			this._ey[ i ] = ey;
			this._invLenSq[ i ] = lenSq > 1e-12 ? 1.0 / lenSq : 0.0;

			if ( ax < minX ) minX = ax;
			if ( ax > maxX ) maxX = ax;
			if ( ay < minY ) minY = ay;
			if ( ay > maxY ) maxY = ay;

		}

		this._edgeCount = count;
		this._bboxMinX = minX;
		this._bboxMaxX = maxX;
		this._bboxMinY = minY;
		this._bboxMaxY = maxY;

	}

	/**
	 * Rasterizes the current contour using HTML5 Canvas2D with native `ctx.filter = blur(...)`.
	 *
	 * @private
	 */
	_rasterizeCanvas() {

		const ctx = this._ctx;
		const w = this.width;
		const h = this.height;
		const contour = this.currentContour;
		const feather = Math.max( 0, Number( this.feather ) || 0 );
		const expansion = Number( this.expansion ) || 0;
		const opacity = Math.max( 0, Math.min( 1, Number( this.opacity ) ) );
		const invert = Boolean( this.invert );

		ctx.save();
		ctx.setTransform( 1, 0, 0, 1, 0, 0 );
		ctx.globalCompositeOperation = 'source-over';
		ctx.filter = 'none';
		ctx.clearRect( 0, 0, w, h );

		if ( contour.length >= 3 ) {

			const tracePath = () => {

				ctx.beginPath();
				ctx.moveTo( contour[ 0 ].x * w, contour[ 0 ].y * h );

				for ( let i = 1; i < contour.length; i ++ ) {

					ctx.lineTo( contour[ i ].x * w, contour[ i ].y * h );

				}

				ctx.closePath();

			};

			ctx.filter = feather > 0 ? `blur(${ feather }px)` : 'none';
			ctx.fillStyle = '#ffffff';
			tracePath();
			ctx.fill();

			if ( expansion > 0 ) {

				ctx.strokeStyle = '#ffffff';
				ctx.lineWidth = expansion * 2;
				ctx.lineJoin = 'round';
				ctx.lineCap = 'round';
				tracePath();
				ctx.stroke();

			} else if ( expansion < 0 ) {

				ctx.globalCompositeOperation = 'destination-out';
				ctx.strokeStyle = '#ffffff';
				ctx.lineWidth = - expansion * 2;
				ctx.lineJoin = 'round';
				ctx.lineCap = 'round';
				tracePath();
				ctx.stroke();

			}

		}

		ctx.restore();

		// Synchronize RGBA mask buffer so RGB and A carry identical matte density (with invert & opacity)
		const imgData = ctx.getImageData( 0, 0, w, h );
		const src = new Uint32Array( imgData.data.buffer );
		const dst = new Uint32Array( this.maskRGBA.buffer );
		const pixels = Uint32Array.from( { length: 256 }, ( _, i ) => _toPixel( i / 255, invert, opacity ) );

		for ( let i = 0; i < dst.length; i ++ ) dst[ i ] = src[ i ] = pixels[ src[ i ] >>> 24 ];

		ctx.putImageData( imgData, 0, 0 );

	}

	/**
	 * Deterministic exact signed-distance + Gaussian `erfc` CPU rasterizer for headless Node.js
	 * (and `useCanvas: false`), matching Canvas2D Gaussian feathering analytically.
	 *
	 * @private
	 */
	_rasterizeCPU() {

		const w = this.width, h = this.height, count = this._edgeCount;
		const pixels = new Uint32Array( this.maskRGBA.buffer );
		const feather = Math.max( 0, Number( this.feather ) || 0 );
		const expansion = Number( this.expansion ) || 0;
		const opacity = Math.max( 0, Math.min( 1, Number( this.opacity ) ) );
		const invert = Boolean( this.invert );
		const outside = _toPixel( 0, invert, opacity ), inside = _toPixel( 1, invert, opacity );

		pixels.fill( outside );
		if ( count < 3 ) return;

		const { _ax: ax, _ay: ay, _by: by, _ex: ex, _ey: ey, _invLenSq: invLenSq } = this;

		// Pixels farther than this from all edges are fully inside or outside
		const reach = Math.abs( expansion ) + Math.max( 3 * feather, 0.5 );
		const scale = feather > 0 ? 1 / ( feather * Math.SQRT2 ) : 0;
		const nearest = new Float64Array( w ), crossings = new Float64Array( count );

		const firstRow = Math.max( 0, Math.floor( this._bboxMinY - reach ) ), endRow = Math.min( h, Math.ceil( this._bboxMaxY + reach ) );

		for ( let y = firstRow; y < endRow; y ++ ) {

			const py = y + 0.5, row = y * w;
			let crossed = 0, from = w, to = 0;
			nearest.fill( Infinity );

			for ( let e = 0; e < count; e ++ ) {

				if ( ( ay[ e ] > py ) !== ( by[ e ] > py ) ) crossings[ crossed ++ ] = ax[ e ] + ( py - ay[ e ] ) * ex[ e ] / ey[ e ];

				// The part of the edge that can be in reach of this row
				let t0 = 0, t1 = 1;

				if ( ey[ e ] !== 0 ) {

					const u = ( py - reach - ay[ e ] ) / ey[ e ], v = ( py + reach - ay[ e ] ) / ey[ e ];
					t0 = Math.max( 0, Math.min( u, v ) );
					t1 = Math.min( 1, Math.max( u, v ) );

				} else if ( Math.abs( ay[ e ] - py ) > reach ) continue;

				if ( t0 > t1 ) continue;

				const x0 = ax[ e ] + t0 * ex[ e ], x1 = ax[ e ] + t1 * ex[ e ];
				const start = Math.max( 0, Math.floor( Math.min( x0, x1 ) - reach ) ), end = Math.min( w, Math.ceil( Math.max( x0, x1 ) + reach ) );
				if ( start < from ) from = start;
				if ( end > to ) to = end;

				const aX = ax[ e ], dX = ex[ e ], dY = ey[ e ], dy = py - ay[ e ], inv = invLenSq[ e ];

				for ( let x = start; x < end; x ++ ) {

					const dx = x + 0.5 - aX;
					let t = ( dx * dX + dy * dY ) * inv;
					t = t < 0 ? 0 : t > 1 ? 1 : t;
					const rx = t * dX - dx, ry = t * dY - dy, d = rx * rx + ry * ry;
					if ( d < nearest[ x ] ) nearest[ x ] = d;

				}

			}

			const hits = crossings.subarray( 0, crossed ).sort();
			for ( let c = 0; c + 1 < crossed; c += 2 ) pixels.fill( inside, row + _firstAt( hits[ c ], w ), row + _firstAt( hits[ c + 1 ], w ) );

			for ( let x = from, c = 0; x < to; x ++ ) {

				while ( c < crossed && hits[ c ] <= x + 0.5 ) c ++;
				if ( nearest[ x ] === Infinity ) continue;

				const distance = Math.sqrt( nearest[ x ] ), d = ( ( c & 1 ) === 1 ? - distance : distance ) - expansion;
				let alpha;

				if ( feather > 0 ) {

					alpha = 0.5 * ( 1 - _erf( d * scale ) );

				} else {

					// Edges are one pixel wide
					const u = Math.max( 0, Math.min( 1, d + 0.5 ) );
					alpha = 1 - u * u * ( 3 - 2 * u );

				}

				pixels[ row + x ] = _toPixel( alpha, invert, opacity );

			}

		}

	}

	/**
	 * Pure-time deterministic evaluation: interpolates control knots at `timeSeconds`,
	 * samples the closed cubic Bézier contour, rasterizes the feathered/expanded/inverted matte
	 * into `maskRGBA`, and flags `texture.needsUpdate = true`.
	 *
	 * @param {number} [timeSeconds=0] - Absolute timeline timestamp in seconds.
	 * @return {BezierMask2D} This mask for chaining.
	 */
	evaluate( timeSeconds = 0 ) {

		this.time = Number( timeSeconds ) || 0;
		this.currentKnots = this.interpolateKnots( this.time );
		this.currentContour = sampleClosedMaskContour( this.currentKnots, this.segmentsPerSpan );
		this._rebuildEdgeCache();

		if ( this._useCanvas && this._ctx ) {

			this._rasterizeCanvas();

		} else {

			this._rasterizeCPU();

		}

		this.texture.needsUpdate = true;
		this._dirty = false;
		return this;

	}

	/**
	 * Exact point-in-mask containment query for normalized coordinates `( nx, ny )` in `[ 0, 1 ] x [ 0, 1 ]`,
	 * accounting for the active interpolated contour, `expansion`, and `invert`.
	 *
	 * @param {number} nx - Normalized horizontal coordinate (`0` = left, `1` = right).
	 * @param {number} ny - Normalized vertical coordinate (`0` = top, `1` = bottom).
	 * @return {boolean} `true` if `( nx, ny )` falls inside the effective mask region.
	 */
	pointInMask( nx, ny ) {

		if ( this._dirty ) {

			this.evaluate( this.time );

		}

		if ( this._edgeCount < 3 ) {

			return Boolean( this.invert );

		}

		const px = ( Number( nx ) || 0 ) * this.width;
		const py = ( Number( ny ) || 0 ) * this.height;
		const sdf = _polygonSignedDistancePx(
			px,
			py,
			this._ax,
			this._ay,
			this._bx,
			this._by,
			this._ex,
			this._ey,
			this._invLenSq,
			this._edgeCount
		) - ( Number( this.expansion ) || 0 );

		const inside = sdf <= 0;
		return this.invert ? ! inside : inside;

	}

	/**
	 * Disposes the GPU texture and releases cached mask resources cleanly.
	 */
	dispose() {

		if ( this.texture && typeof this.texture.dispose === 'function' ) {

			this.texture.dispose();

		}

		this._canvas = null;
		this._ctx = null;
		this.keyframes.length = 0;
		this.currentKnots.length = 0;
		this.currentContour.length = 0;
		this._edgeCount = 0;

	}

}

export default BezierMask2D;
