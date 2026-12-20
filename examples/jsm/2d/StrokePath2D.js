/**
 * Animated 2D vector stroke draw-on, arrows, curved connectors, and zero-dependency
 * W3C SVG `<path d="...">` parser for Rusty3JS 2D motion graphics.
 *
 * Designed for Motion Canvas / After Effects Trim Paths and Manim-style vector stroke
 * reveal animations. Imports exclusively from `'three'` so it works identically in
 * Node.js, WebGL, and WebGPU with 100% pure-time seek determinism.
 *
 * @module StrokePath2D
 */

import {
	Box3,
	BufferAttribute,
	BufferGeometry,
	Color,
	DoubleSide,
	DynamicDrawUsage,
	Group,
	MathUtils,
	Mesh,
	MeshBasicMaterial,
	QuadraticBezierCurve,
	Shape,
	ShapeGeometry,
	Sphere,
	Vector2
} from 'three';

/**
 * Supported arrowhead visual styles for {@link StrokePath2D} and {@link createArrow2D}.
 *
 * @constant
 * @type {Readonly<{ TRIANGLE: string, CHEVRON: string, DOT: string }>}
 */
const ARROW_STYLES = Object.freeze( {
	TRIANGLE: 'TRIANGLE',
	CHEVRON: 'CHEVRON',
	DOT: 'DOT'
} );

/**
 * Supported stroke end-cap styles for {@link StrokePath2D}.
 *
 * @constant
 * @type {Readonly<{ ROUND: string, BUTT: string, SQUARE: string }>}
 */
const LINE_CAPS = Object.freeze( {
	ROUND: 'round',
	BUTT: 'butt',
	SQUARE: 'square'
} );

const EPS_LEN = 1e-7;
const EPS_TRIM = 1e-6;
const CAP_SEGMENTS = 16;
const DOT_SEGMENTS = 20;

// ---------------------------------------------------------------------------
// SVG Path Tokenizer & W3C Elliptical Arc Sampler
// ---------------------------------------------------------------------------

/**
 * Stateful character scanner implementing the W3C SVG 1.1 / SVG 2 path data grammar,
 * including concatenated signed numbers (`10-20`), decimal shorthand (`.5.5`),
 * scientific notation (`1e-4`), and unseparated arc flags (`a25,25 0 0150,0`).
 *
 * @private
 */
class _SVGPathScanner {

	/**
	 * @param {string} source - Raw SVG path `d` string.
	 */
	constructor( source ) {

		this.source = source;
		this.length = source.length;
		this.pos = 0;

	}

	skipSeparators() {

		const s = this.source;
		const len = this.length;

		while ( this.pos < len ) {

			const ch = s.charCodeAt( this.pos );

			// space, tab, LF, CR, FF, comma
			if ( ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12 || ch === 44 ) {

				this.pos ++;

			} else {

				break;

			}

		}

	}

	hasMore() {

		this.skipSeparators();
		return this.pos < this.length;

	}

	isNextCommand() {

		this.skipSeparators();

		if ( this.pos >= this.length ) return false;

		const ch = this.source.charCodeAt( this.pos );
		return ( ch >= 65 && ch <= 90 ) || ( ch >= 97 && ch <= 122 );

	}

	hasMoreNumbers() {

		this.skipSeparators();

		if ( this.pos >= this.length ) return false;

		const ch = this.source.charCodeAt( this.pos );
		// 0-9, +, -, .
		return ( ch >= 48 && ch <= 57 ) || ch === 43 || ch === 45 || ch === 46;

	}

	readCommand() {

		this.skipSeparators();

		if ( this.pos >= this.length ) return null;

		const ch = this.source[ this.pos ];
		this.pos ++;
		return ch;

	}

	readFlag() {

		this.skipSeparators();

		if ( this.pos >= this.length ) return null;

		const ch = this.source.charCodeAt( this.pos );

		if ( ch === 48 ) {

			this.pos ++;
			return 0;

		}

		if ( ch === 49 ) {

			this.pos ++;
			return 1;

		}

		return null;

	}

	readNumber() {

		this.skipSeparators();

		const s = this.source;
		const len = this.length;
		const start = this.pos;

		if ( start >= len ) return null;

		let i = start;

		// Optional sign
		let ch = s.charCodeAt( i );

		if ( ch === 43 || ch === 45 ) {

			i ++;

		}

		let hasDigits = false;

		// Integer digits
		while ( i < len ) {

			ch = s.charCodeAt( i );

			if ( ch >= 48 && ch <= 57 ) {

				hasDigits = true;
				i ++;

			} else {

				break;

			}

		}

		// Fractional part
		if ( i < len && s.charCodeAt( i ) === 46 ) {

			i ++;

			while ( i < len ) {

				ch = s.charCodeAt( i );

				if ( ch >= 48 && ch <= 57 ) {

					hasDigits = true;
					i ++;

				} else {

					break;

				}

			}

		}

		if ( ! hasDigits ) return null;

		// Optional exponent
		if ( i < len ) {

			ch = s.charCodeAt( i );

			if ( ch === 101 || ch === 69 ) {

				let expIdx = i + 1;

				if ( expIdx < len ) {

					const signCh = s.charCodeAt( expIdx );

					if ( signCh === 43 || signCh === 45 ) {

						expIdx ++;

					}

				}

				let hasExpDigits = false;

				while ( expIdx < len ) {

					const dCh = s.charCodeAt( expIdx );

					if ( dCh >= 48 && dCh <= 57 ) {

						hasExpDigits = true;
						expIdx ++;

					} else {

						break;

					}

				}

				if ( hasExpDigits ) {

					i = expIdx;

				}

			}

		}

		this.pos = i;
		const value = Number( s.slice( start, i ) );
		return Number.isFinite( value ) ? value : null;

	}

}

/**
 * Samples a quadratic Bezier curve into `targetPoints` (excluding the start point).
 *
 * @private
 * @param {Array<{ x: number, y: number }>} targetPoints - Destination point array.
 * @param {number} x0 - Start X.
 * @param {number} y0 - Start Y.
 * @param {number} cx - Control X.
 * @param {number} cy - Control Y.
 * @param {number} x1 - End X.
 * @param {number} y1 - End Y.
 * @param {number} segments - Number of subdivision steps.
 */
function _sampleQuadraticBezier( targetPoints, x0, y0, cx, cy, x1, y1, segments ) {

	for ( let i = 1; i <= segments; i ++ ) {

		if ( i === segments ) {

			targetPoints.push( { x: x1, y: y1 } );

		} else {

			const t = i / segments;
			const inv = 1 - t;
			const x = inv * inv * x0 + 2 * inv * t * cx + t * t * x1;
			const y = inv * inv * y0 + 2 * inv * t * cy + t * t * y1;
			targetPoints.push( { x, y } );

		}

	}

}

/**
 * Samples a cubic Bezier curve into `targetPoints` (excluding the start point).
 *
 * @private
 * @param {Array<{ x: number, y: number }>} targetPoints - Destination point array.
 * @param {number} x0 - Start X.
 * @param {number} y0 - Start Y.
 * @param {number} x1 - First control X.
 * @param {number} y1 - First control Y.
 * @param {number} x2 - Second control X.
 * @param {number} y2 - Second control Y.
 * @param {number} x3 - End X.
 * @param {number} y3 - End Y.
 * @param {number} segments - Number of subdivision steps.
 */
function _sampleCubicBezier( targetPoints, x0, y0, x1, y1, x2, y2, x3, y3, segments ) {

	for ( let i = 1; i <= segments; i ++ ) {

		if ( i === segments ) {

			targetPoints.push( { x: x3, y: y3 } );

		} else {

			const t = i / segments;
			const inv = 1 - t;
			const inv2 = inv * inv;
			const t2 = t * t;
			const x = inv2 * inv * x0 + 3 * inv2 * t * x1 + 3 * inv * t2 * x2 + t2 * t * x3;
			const y = inv2 * inv * y0 + 3 * inv2 * t * y1 + 3 * inv * t2 * y2 + t2 * t * y3;
			targetPoints.push( { x, y } );

		}

	}

}

/**
 * Samples an SVG elliptical arc using exact W3C SVG 1.1 Appendix F.6.5 / F.6.6
 * endpoint-to-center parameterization.
 *
 * @private
 * @param {Array<{ x: number, y: number }>} targetPoints - Destination point array.
 * @param {number} x1 - Start X.
 * @param {number} y1 - Start Y.
 * @param {number} rxIn - X radius.
 * @param {number} ryIn - Y radius.
 * @param {number} xAxisRotationDeg - Rotation of ellipse X-axis in degrees.
 * @param {number} largeArcFlag - `0` for smaller arc, `1` for larger arc.
 * @param {number} sweepFlag - `0` for negative-angle sweep, `1` for positive-angle sweep.
 * @param {number} x2 - End X.
 * @param {number} y2 - End Y.
 * @param {number} curveSegments - Base segments per quarter-turn.
 */
function _sampleEllipticalArc( targetPoints, x1, y1, rxIn, ryIn, xAxisRotationDeg, largeArcFlag, sweepFlag, x2, y2, curveSegments ) {

	// F.6.2: identical endpoints -> omit arc
	if ( Math.hypot( x2 - x1, y2 - y1 ) <= 1e-12 ) return;

	let rx = Math.abs( rxIn );
	let ry = Math.abs( ryIn );

	// F.6.2: zero radius -> straight line segment
	if ( rx <= 1e-12 || ry <= 1e-12 ) {

		targetPoints.push( { x: x2, y: y2 } );
		return;

	}

	const phi = ( xAxisRotationDeg * Math.PI ) / 180;
	const cosPhi = Math.cos( phi );
	const sinPhi = Math.sin( phi );

	// F.6.5 Step 1: compute (x1', y1')
	const dx2 = ( x1 - x2 ) * 0.5;
	const dy2 = ( y1 - y2 ) * 0.5;
	const x1p = cosPhi * dx2 + sinPhi * dy2;
	const y1p = - sinPhi * dx2 + cosPhi * dy2;

	// F.6.6 Step 3: ensure radii are large enough
	const x1p2 = x1p * x1p;
	const y1p2 = y1p * y1p;
	let rx2 = rx * rx;
	let ry2 = ry * ry;

	const lambda = x1p2 / rx2 + y1p2 / ry2;

	if ( lambda > 1 ) {

		const sqrtLambda = Math.sqrt( lambda );
		rx *= sqrtLambda;
		ry *= sqrtLambda;
		rx2 = rx * rx;
		ry2 = ry * ry;

	}

	// F.6.5 Step 2: compute (cx', cy')
	const num = rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2;
	const den = rx2 * y1p2 + ry2 * x1p2;
	const radicand = den > 1e-24 ? Math.max( 0, num / den ) : 0;
	const sign = ( largeArcFlag === sweepFlag ) ? - 1 : 1;
	const coef = sign * Math.sqrt( radicand );

	const cxp = coef * ( ( rx * y1p ) / ry );
	const cyp = coef * ( - ( ry * x1p ) / rx );

	// F.6.5 Step 3: compute center (cx, cy)
	const mx = ( x1 + x2 ) * 0.5;
	const my = ( y1 + y2 ) * 0.5;
	const cx = cosPhi * cxp - sinPhi * cyp + mx;
	const cy = sinPhi * cxp + cosPhi * cyp + my;

	// F.6.5 Step 4: compute start angle theta1 and angular sweep deltaTheta
	const ux = ( x1p - cxp ) / rx;
	const uy = ( y1p - cyp ) / ry;
	const vx = ( - x1p - cxp ) / rx;
	const vy = ( - y1p - cyp ) / ry;

	const theta1 = Math.atan2( uy, ux );
	let deltaTheta = Math.atan2( ux * vy - uy * vx, ux * vx + uy * vy );

	if ( sweepFlag === 0 && deltaTheta > 0 ) {

		deltaTheta -= Math.PI * 2;

	} else if ( sweepFlag === 1 && deltaTheta < 0 ) {

		deltaTheta += Math.PI * 2;

	}

	const quarterTurns = Math.abs( deltaTheta ) / ( Math.PI * 0.5 );
	const steps = Math.max( 1, Math.ceil( quarterTurns * curveSegments ) );

	for ( let i = 1; i <= steps; i ++ ) {

		if ( i === steps ) {

			targetPoints.push( { x: x2, y: y2 } );

		} else {

			const theta = theta1 + deltaTheta * ( i / steps );
			const cosT = Math.cos( theta );
			const sinT = Math.sin( theta );
			const ex = rx * cosT;
			const ey = ry * sinT;
			const x = cx + cosPhi * ex - sinPhi * ey;
			const y = cy + sinPhi * ex + cosPhi * ey;
			targetPoints.push( { x, y } );

		}

	}

}

/**
 * Computes bounds and arc lengths for an array of subpaths.
 *
 * @private
 * @param {Array<{ points: Array<{ x: number, y: number }>, closed: boolean, length: number }>} subpaths - Parsed subpaths.
 * @return {{ subpaths: Array<{ points: Array<{ x: number, y: number }>, closed: boolean, length: number }>, totalLength: number, bounds: { minX: number, minY: number, maxX: number, maxY: number, width: number, height: number } }}
 */
function _finalizeParsedSubpaths( subpaths ) {

	let minX = Infinity;
	let minY = Infinity;
	let maxX = - Infinity;
	let maxY = - Infinity;
	let hasAnyPoint = false;
	let totalLength = 0;

	for ( let s = 0; s < subpaths.length; s ++ ) {

		const sub = subpaths[ s ];
		const pts = sub.points;
		let subLen = 0;

		for ( let i = 0; i < pts.length; i ++ ) {

			const p = pts[ i ];
			hasAnyPoint = true;
			if ( p.x < minX ) minX = p.x;
			if ( p.x > maxX ) maxX = p.x;
			if ( p.y < minY ) minY = p.y;
			if ( p.y > maxY ) maxY = p.y;

			if ( i > 0 ) {

				const prev = pts[ i - 1 ];
				subLen += Math.hypot( p.x - prev.x, p.y - prev.y );

			}

		}

		sub.length = subLen;
		totalLength += subLen;

	}

	const bounds = hasAnyPoint
		? { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
		: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };

	return { subpaths, totalLength, bounds };

}

/**
 * Parses an SVG `<path d="...">` data string into normalized 2D polylines with exact
 * arc lengths and bounding box. Supports all standard SVG 1.1 / SVG 2 commands:
 * `M/m`, `L/l`, `H/h`, `V/v`, `C/c`, `S/s`, `Q/q`, `T/t`, `A/a` (W3C endpoint-to-center
 * elliptical arc parameterization), and `Z/z`.
 *
 * @param {string} d - SVG path data string.
 * @param {Object} [options={}] - Parser options.
 * @param {number} [options.curveSegments=16] - Subdivision count per Bezier segment (and per quarter-turn for elliptical arcs).
 * @param {boolean} [options.flipY=true] - Negates Y coordinates to convert SVG Y-down into Three.js 2D Y-up space.
 * @param {number} [options.scale=1] - Uniform coordinate scale factor.
 * @param {boolean} [options.center=false] - Translates the parsed path so its bounding box is centered at `(0, 0)`.
 * @return {{ subpaths: Array<{ points: Array<{ x: number, y: number }>, closed: boolean, length: number }>, totalLength: number, bounds: { minX: number, minY: number, maxX: number, maxY: number, width: number, height: number } }}
 */
function parseSVGPathData( d, options = {} ) {

	const curveSegments = Math.max( 1, Math.floor(
		( typeof options.curveSegments === 'number' && Number.isFinite( options.curveSegments ) )
			? options.curveSegments
			: 16
	) );
	const flipY = options.flipY !== undefined ? Boolean( options.flipY ) : true;
	const scale = ( typeof options.scale === 'number' && Number.isFinite( options.scale ) ) ? options.scale : 1;
	const center = Boolean( options.center );

	if ( typeof d !== 'string' || d.length === 0 ) {

		return _finalizeParsedSubpaths( [] );

	}

	const scanner = new _SVGPathScanner( d );
	const subpaths = [];

	let currentSubpath = null;
	let curX = 0;
	let curY = 0;
	let startX = 0;
	let startY = 0;
	let lastCmd = '';
	let lastCtrlX = 0;
	let lastCtrlY = 0;

	const ensureSubpath = () => {

		if ( currentSubpath === null ) {

			currentSubpath = {
				points: [ { x: curX, y: curY } ],
				closed: false,
				length: 0
			};
			subpaths.push( currentSubpath );
			startX = curX;
			startY = curY;

		}

	};

	while ( scanner.hasMore() ) {

		if ( ! scanner.isNextCommand() ) {

			// Unexpected token — advance one character to guarantee progress
			scanner.pos ++;
			continue;

		}

		const cmd = scanner.readCommand();
		const upper = cmd.toUpperCase();
		const isRel = cmd !== upper;

		if ( upper === 'M' ) {

			let firstPair = true;

			while ( scanner.hasMoreNumbers() ) {

				const nx = scanner.readNumber();
				const ny = scanner.readNumber();

				if ( nx === null || ny === null ) break;

				if ( isRel ) {

					curX += nx;
					curY += ny;

				} else {

					curX = nx;
					curY = ny;

				}

				if ( firstPair ) {

					currentSubpath = {
						points: [ { x: curX, y: curY } ],
						closed: false,
						length: 0
					};
					subpaths.push( currentSubpath );
					startX = curX;
					startY = curY;
					firstPair = false;
					lastCmd = 'M';

				} else {

					// Subsequent coordinate pairs after M/m are implicit L/l
					currentSubpath.points.push( { x: curX, y: curY } );
					lastCmd = 'L';

				}

			}

		} else if ( upper === 'L' ) {

			ensureSubpath();

			while ( scanner.hasMoreNumbers() ) {

				const nx = scanner.readNumber();
				const ny = scanner.readNumber();

				if ( nx === null || ny === null ) break;

				curX = isRel ? curX + nx : nx;
				curY = isRel ? curY + ny : ny;
				currentSubpath.points.push( { x: curX, y: curY } );
				lastCmd = 'L';

			}

		} else if ( upper === 'H' ) {

			ensureSubpath();

			while ( scanner.hasMoreNumbers() ) {

				const nx = scanner.readNumber();
				if ( nx === null ) break;

				curX = isRel ? curX + nx : nx;
				currentSubpath.points.push( { x: curX, y: curY } );
				lastCmd = 'H';

			}

		} else if ( upper === 'V' ) {

			ensureSubpath();

			while ( scanner.hasMoreNumbers() ) {

				const ny = scanner.readNumber();
				if ( ny === null ) break;

				curY = isRel ? curY + ny : ny;
				currentSubpath.points.push( { x: curX, y: curY } );
				lastCmd = 'V';

			}

		} else if ( upper === 'C' ) {

			ensureSubpath();

			while ( scanner.hasMoreNumbers() ) {

				const x1 = scanner.readNumber();
				const y1 = scanner.readNumber();
				const x2 = scanner.readNumber();
				const y2 = scanner.readNumber();
				const x = scanner.readNumber();
				const y = scanner.readNumber();

				if ( x1 === null || y1 === null || x2 === null || y2 === null || x === null || y === null ) break;

				const ax1 = isRel ? curX + x1 : x1;
				const ay1 = isRel ? curY + y1 : y1;
				const ax2 = isRel ? curX + x2 : x2;
				const ay2 = isRel ? curY + y2 : y2;
				const ax = isRel ? curX + x : x;
				const ay = isRel ? curY + y : y;

				_sampleCubicBezier( currentSubpath.points, curX, curY, ax1, ay1, ax2, ay2, ax, ay, curveSegments );

				lastCtrlX = ax2;
				lastCtrlY = ay2;
				curX = ax;
				curY = ay;
				lastCmd = 'C';

			}

		} else if ( upper === 'S' ) {

			ensureSubpath();

			while ( scanner.hasMoreNumbers() ) {

				const x2 = scanner.readNumber();
				const y2 = scanner.readNumber();
				const x = scanner.readNumber();
				const y = scanner.readNumber();

				if ( x2 === null || y2 === null || x === null || y === null ) break;

				const ax1 = ( lastCmd === 'C' || lastCmd === 'S' ) ? ( 2 * curX - lastCtrlX ) : curX;
				const ay1 = ( lastCmd === 'C' || lastCmd === 'S' ) ? ( 2 * curY - lastCtrlY ) : curY;
				const ax2 = isRel ? curX + x2 : x2;
				const ay2 = isRel ? curY + y2 : y2;
				const ax = isRel ? curX + x : x;
				const ay = isRel ? curY + y : y;

				_sampleCubicBezier( currentSubpath.points, curX, curY, ax1, ay1, ax2, ay2, ax, ay, curveSegments );

				lastCtrlX = ax2;
				lastCtrlY = ay2;
				curX = ax;
				curY = ay;
				lastCmd = 'S';

			}

		} else if ( upper === 'Q' ) {

			ensureSubpath();

			while ( scanner.hasMoreNumbers() ) {

				const x1 = scanner.readNumber();
				const y1 = scanner.readNumber();
				const x = scanner.readNumber();
				const y = scanner.readNumber();

				if ( x1 === null || y1 === null || x === null || y === null ) break;

				const ax1 = isRel ? curX + x1 : x1;
				const ay1 = isRel ? curY + y1 : y1;
				const ax = isRel ? curX + x : x;
				const ay = isRel ? curY + y : y;

				_sampleQuadraticBezier( currentSubpath.points, curX, curY, ax1, ay1, ax, ay, curveSegments );

				lastCtrlX = ax1;
				lastCtrlY = ay1;
				curX = ax;
				curY = ay;
				lastCmd = 'Q';

			}

		} else if ( upper === 'T' ) {

			ensureSubpath();

			while ( scanner.hasMoreNumbers() ) {

				const x = scanner.readNumber();
				const y = scanner.readNumber();

				if ( x === null || y === null ) break;

				const ax1 = ( lastCmd === 'Q' || lastCmd === 'T' ) ? ( 2 * curX - lastCtrlX ) : curX;
				const ay1 = ( lastCmd === 'Q' || lastCmd === 'T' ) ? ( 2 * curY - lastCtrlY ) : curY;
				const ax = isRel ? curX + x : x;
				const ay = isRel ? curY + y : y;

				_sampleQuadraticBezier( currentSubpath.points, curX, curY, ax1, ay1, ax, ay, curveSegments );

				lastCtrlX = ax1;
				lastCtrlY = ay1;
				curX = ax;
				curY = ay;
				lastCmd = 'T';

			}

		} else if ( upper === 'A' ) {

			ensureSubpath();

			while ( scanner.hasMoreNumbers() ) {

				const rx = scanner.readNumber();
				const ry = scanner.readNumber();
				const rot = scanner.readNumber();
				const largeArc = scanner.readFlag();
				const sweep = scanner.readFlag();
				const x = scanner.readNumber();
				const y = scanner.readNumber();

				if ( rx === null || ry === null || rot === null || largeArc === null || sweep === null || x === null || y === null ) break;

				const ax = isRel ? curX + x : x;
				const ay = isRel ? curY + y : y;

				_sampleEllipticalArc( currentSubpath.points, curX, curY, rx, ry, rot, largeArc, sweep, ax, ay, curveSegments );

				curX = ax;
				curY = ay;
				lastCmd = 'A';

			}

		} else if ( upper === 'Z' ) {

			if ( currentSubpath !== null ) {

				currentSubpath.closed = true;
				const pts = currentSubpath.points;
				const last = pts[ pts.length - 1 ];

				if ( pts.length > 0 && Math.hypot( last.x - startX, last.y - startY ) > 1e-9 ) {

					pts.push( { x: startX, y: startY } );

				}

				curX = startX;
				curY = startY;
				currentSubpath = null;

			}

			lastCmd = 'Z';

		}

	}

	// Apply uniform scale and optional Y-flip
	const yScale = flipY ? - scale : scale;

	for ( let s = 0; s < subpaths.length; s ++ ) {

		const pts = subpaths[ s ].points;

		for ( let i = 0; i < pts.length; i ++ ) {

			pts[ i ].x *= scale;
			pts[ i ].y *= yScale;

		}

	}

	let result = _finalizeParsedSubpaths( subpaths );

	// Optional centering at (0, 0)
	if ( center && subpaths.length > 0 ) {

		const cx = ( result.bounds.minX + result.bounds.maxX ) * 0.5;
		const cy = ( result.bounds.minY + result.bounds.maxY ) * 0.5;

		for ( let s = 0; s < subpaths.length; s ++ ) {

			const pts = subpaths[ s ].points;

			for ( let i = 0; i < pts.length; i ++ ) {

				pts[ i ].x -= cx;
				pts[ i ].y -= cy;

			}

		}

		result = _finalizeParsedSubpaths( subpaths );

	}

	return result;

}

// ---------------------------------------------------------------------------
// Internal Subpath Normalization & Arc-Length Helpers
// ---------------------------------------------------------------------------

/**
 * Extracts a `{ x, y }` pair from `[x, y]`, `{ x, y }`, `Vector2`, or `Vector3`.
 *
 * @private
 * @param {Array<number>|Object} pt - Point representation.
 * @return {{ x: number, y: number }} Normalized 2D point.
 */
function _extractPoint2D( pt ) {

	if ( Array.isArray( pt ) || ArrayBuffer.isView( pt ) ) {

		const x = Number.isFinite( pt[ 0 ] ) ? pt[ 0 ] : 0;
		const y = Number.isFinite( pt[ 1 ] ) ? pt[ 1 ] : 0;
		return { x, y };

	}

	if ( pt && typeof pt === 'object' ) {

		const x = Number.isFinite( pt.x ) ? pt.x : 0;
		const y = Number.isFinite( pt.y ) ? pt.y : 0;
		return { x, y };

	}

	return { x: 0, y: 0 };

}

/**
 * Converts arbitrary `pathInput` into cleaned subpaths with cumulative arc-length tables.
 *
 * @private
 * @param {string|Array|Object} pathInput - SVG path string, parsed path object, point array, or Three.js `Curve`.
 * @param {Object} options - Normalization options.
 * @return {{ subpaths: Array<Object>, totalLength: number, bounds: { minX: number, minY: number, maxX: number, maxY: number, width: number, height: number }, fallbackPoint: { x: number, y: number } }}
 */
function _buildArcLengthSubpaths( pathInput, options ) {

	const curveSegments = Math.max( 1, Math.floor(
		( typeof options.curveSegments === 'number' && Number.isFinite( options.curveSegments ) )
			? options.curveSegments
			: 24
	) );
	const flipY = options.flipY !== undefined ? Boolean( options.flipY ) : true;
	const explicitClosed = options.closed !== undefined ? Boolean( options.closed ) : undefined;

	let rawSubpaths = [];

	if ( typeof pathInput === 'string' ) {

		const parsed = parseSVGPathData( pathInput, { curveSegments, flipY } );
		rawSubpaths = parsed.subpaths.map( ( sp ) => ( {
			points: sp.points,
			closed: explicitClosed !== undefined ? explicitClosed : sp.closed
		} ) );

	} else if ( Array.isArray( pathInput ) ) {

		const pts = [];

		for ( let i = 0; i < pathInput.length; i ++ ) {

			pts.push( _extractPoint2D( pathInput[ i ] ) );

		}

		if ( pts.length > 0 ) {

			rawSubpaths.push( {
				points: pts,
				closed: explicitClosed === true
			} );

		}

	} else if ( pathInput && typeof pathInput.getPoints === 'function' ) {

		const sampled = pathInput.getPoints( curveSegments );
		const pts = [];

		for ( let i = 0; i < sampled.length; i ++ ) {

			pts.push( _extractPoint2D( sampled[ i ] ) );

		}

		if ( pts.length > 0 ) {

			rawSubpaths.push( {
				points: pts,
				closed: explicitClosed === true
			} );

		}

	} else if ( pathInput && Array.isArray( pathInput.subpaths ) ) {

		rawSubpaths = pathInput.subpaths.map( ( sp ) => ( {
			points: sp.points.map( _extractPoint2D ),
			closed: explicitClosed !== undefined ? explicitClosed : Boolean( sp.closed )
		} ) );

	}

	const subpaths = [];
	let totalLength = 0;
	let minX = Infinity;
	let minY = Infinity;
	let maxX = - Infinity;
	let maxY = - Infinity;
	let hasAnyPoint = false;
	let fallbackPoint = { x: 0, y: 0 };

	for ( let s = 0; s < rawSubpaths.length; s ++ ) {

		const raw = rawSubpaths[ s ];
		const srcPts = raw.points;

		if ( ! srcPts || srcPts.length === 0 ) continue;

		if ( ! hasAnyPoint ) {

			fallbackPoint = { x: srcPts[ 0 ].x, y: srcPts[ 0 ].y };

		}

		// Deduplicate consecutive coincident points
		const cleanPts = [ { x: srcPts[ 0 ].x, y: srcPts[ 0 ].y } ];

		for ( let i = 1; i < srcPts.length; i ++ ) {

			const prev = cleanPts[ cleanPts.length - 1 ];
			const cur = srcPts[ i ];

			if ( Math.hypot( cur.x - prev.x, cur.y - prev.y ) > 1e-9 ) {

				cleanPts.push( { x: cur.x, y: cur.y } );

			}

		}

		// Ensure closed subpaths explicitly connect back to start vertex
		const closed = Boolean( raw.closed );

		if ( closed && cleanPts.length >= 2 ) {

			const first = cleanPts[ 0 ];
			const last = cleanPts[ cleanPts.length - 1 ];

			if ( Math.hypot( last.x - first.x, last.y - first.y ) > 1e-9 ) {

				cleanPts.push( { x: first.x, y: first.y } );

			}

		}

		for ( let i = 0; i < cleanPts.length; i ++ ) {

			const p = cleanPts[ i ];
			hasAnyPoint = true;
			if ( p.x < minX ) minX = p.x;
			if ( p.x > maxX ) maxX = p.x;
			if ( p.y < minY ) minY = p.y;
			if ( p.y > maxY ) maxY = p.y;

		}

		if ( cleanPts.length < 2 ) continue;

		const count = cleanPts.length;
		const cumLen = new Float64Array( count );
		cumLen[ 0 ] = 0;

		for ( let i = 1; i < count; i ++ ) {

			const dx = cleanPts[ i ].x - cleanPts[ i - 1 ].x;
			const dy = cleanPts[ i ].y - cleanPts[ i - 1 ].y;
			cumLen[ i ] = cumLen[ i - 1 ] + Math.hypot( dx, dy );

		}

		const subLen = cumLen[ count - 1 ];
		if ( subLen <= 1e-9 ) continue;

		subpaths.push( {
			points: cleanPts,
			cumLen,
			closed,
			length: subLen,
			globalStart: totalLength,
			globalEnd: totalLength + subLen
		} );

		totalLength += subLen;

	}

	const bounds = hasAnyPoint
		? { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
		: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };

	return { subpaths, totalLength, bounds, fallbackPoint };

}

/**
 * Binary-searches a monotonic `cumLen` table for the segment containing `localDist`.
 *
 * @private
 * @param {Float64Array} cumLen - Cumulative arc lengths.
 * @param {number} localDist - Target distance in `[0, cumLen[cumLen.length - 1]]`.
 * @return {number} Segment index in `[0, cumLen.length - 2]`.
 */
function _findSegmentIndex( cumLen, localDist ) {

	let lo = 0;
	let hi = cumLen.length - 2;

	while ( lo < hi ) {

		const mid = ( lo + hi + 1 ) >> 1;

		if ( cumLen[ mid ] <= localDist ) {

			lo = mid;

		} else {

			hi = mid - 1;

		}

	}

	return lo;

}

/**
 * Evaluates position and unit tangent at `localDist` along a subpath.
 * Smooth interior vertices blend adjacent unit tangents to eliminate chord bias.
 *
 * @private
 * @param {Object} sub - Arc-length subpath entry.
 * @param {number} localDist - Distance along subpath in `[0, sub.length]`.
 * @return {{ x: number, y: number, tx: number, ty: number, angle: number }}
 */
function _sampleSubpathAtDistance( sub, localDist ) {

	const pts = sub.points;
	const cumLen = sub.cumLen;
	const maxSeg = pts.length - 2;
	const d = MathUtils.clamp( localDist, 0, sub.length );

	let seg = _findSegmentIndex( cumLen, d );
	if ( seg > maxSeg ) seg = maxSeg;

	const d0 = cumLen[ seg ];
	const d1 = cumLen[ seg + 1 ];
	const segLen = d1 - d0;
	const f = segLen > 1e-12 ? MathUtils.clamp( ( d - d0 ) / segLen, 0, 1 ) : 0;

	const p0 = pts[ seg ];
	const p1 = pts[ seg + 1 ];
	const x = p0.x + ( p1.x - p0.x ) * f;
	const y = p0.y + ( p1.y - p0.y ) * f;

	let tx = segLen > 1e-12 ? ( p1.x - p0.x ) / segLen : 1;
	let ty = segLen > 1e-12 ? ( p1.y - p0.y ) / segLen : 0;

	// Check if landing precisely on a smooth interior vertex between two segments
	let cornerIdx = - 1;

	if ( f <= 1e-7 && seg > 0 ) {

		cornerIdx = seg;

	} else if ( f >= 1 - 1e-7 && seg < maxSeg ) {

		cornerIdx = seg + 1;

	}

	if ( cornerIdx > 0 && cornerIdx < pts.length - 1 ) {

		const prevLen = cumLen[ cornerIdx ] - cumLen[ cornerIdx - 1 ];
		const nextLen = cumLen[ cornerIdx + 1 ] - cumLen[ cornerIdx ];

		if ( prevLen > 1e-12 && nextLen > 1e-12 ) {

			const inTx = ( pts[ cornerIdx ].x - pts[ cornerIdx - 1 ].x ) / prevLen;
			const inTy = ( pts[ cornerIdx ].y - pts[ cornerIdx - 1 ].y ) / prevLen;
			const outTx = ( pts[ cornerIdx + 1 ].x - pts[ cornerIdx ].x ) / nextLen;
			const outTy = ( pts[ cornerIdx + 1 ].y - pts[ cornerIdx ].y ) / nextLen;
			const dot = inTx * outTx + inTy * outTy;

			if ( dot > 0.85 ) {

				// Smooth curve vertex: bisect unit tangents for exact analytical tangent
				const bx = inTx + outTx;
				const by = inTy + outTy;
				const bLen = Math.hypot( bx, by );

				if ( bLen > 1e-9 ) {

					tx = bx / bLen;
					ty = by / bLen;

				}

			} else {

				// Sharp polygon corner: use incoming segment direction
				tx = inTx;
				ty = inTy;

			}

		}

	}

	return {
		x,
		y,
		tx,
		ty,
		angle: Math.atan2( ty, tx )
	};

}

/**
 * Extracts a sliced polyline from `sub` covering `[startDist, endDist]` along its arc length.
 *
 * @private
 * @param {Object} sub - Arc-length subpath entry.
 * @param {number} startDist - Local start arc distance.
 * @param {number} endDist - Local end arc distance.
 * @return {Array<{ x: number, y: number, dist: number }>} Extracted vertices with local arc distances.
 */
function _sliceSubpathPoints( sub, startDist, endDist ) {

	const pts = sub.points;
	const cumLen = sub.cumLen;
	const out = [];

	const a = MathUtils.clamp( startDist, 0, sub.length );
	const b = MathUtils.clamp( endDist, 0, sub.length );

	if ( b <= a + EPS_LEN ) return out;

	const startSeg = _findSegmentIndex( cumLen, a );
	const endSeg = _findSegmentIndex( cumLen, b );

	// Start point
	const sLen = cumLen[ startSeg + 1 ] - cumLen[ startSeg ];
	const sf = sLen > 1e-12 ? MathUtils.clamp( ( a - cumLen[ startSeg ] ) / sLen, 0, 1 ) : 0;
	const sp0 = pts[ startSeg ];
	const sp1 = pts[ startSeg + 1 ];
	out.push( {
		x: sp0.x + ( sp1.x - sp0.x ) * sf,
		y: sp0.y + ( sp1.y - sp0.y ) * sf,
		dist: a
	} );

	// Interior vertices strictly inside (a, b)
	for ( let i = startSeg + 1; i <= endSeg; i ++ ) {

		const d = cumLen[ i ];
		if ( d <= a + EPS_LEN || d >= b - EPS_LEN ) continue;

		const prev = out[ out.length - 1 ];
		const p = pts[ i ];

		if ( Math.hypot( p.x - prev.x, p.y - prev.y ) > EPS_LEN ) {

			out.push( { x: p.x, y: p.y, dist: d } );

		}

	}

	// End point
	const eLen = cumLen[ endSeg + 1 ] - cumLen[ endSeg ];
	const ef = eLen > 1e-12 ? MathUtils.clamp( ( b - cumLen[ endSeg ] ) / eLen, 0, 1 ) : 0;
	const ep0 = pts[ endSeg ];
	const ep1 = pts[ endSeg + 1 ];
	const ex = ep0.x + ( ep1.x - ep0.x ) * ef;
	const ey = ep0.y + ( ep1.y - ep0.y ) * ef;
	const last = out[ out.length - 1 ];

	if ( Math.hypot( ex - last.x, ey - last.y ) > EPS_LEN ) {

		out.push( { x: ex, y: ey, dist: b } );

	}

	return out;

}

// ---------------------------------------------------------------------------
// Arrowhead Geometry Builders
// ---------------------------------------------------------------------------

/**
 * Builds local-space arrowhead `BufferGeometry` pointing along `+X` with its
 * reference anchor at `(0, 0, 0)`.
 *
 * @private
 * @param {string} style - `'TRIANGLE'`, `'CHEVRON'`, or `'DOT'`.
 * @param {number} arrowSize - Arrowhead dimension.
 * @param {number} strokeWidth - Associated stroke width (used for `'CHEVRON'` arm thickness).
 * @return {BufferGeometry} Constructed arrowhead geometry.
 */
function _createArrowGeometry( style, arrowSize, strokeWidth ) {

	const size = Math.max( 1e-3, arrowSize );
	const geometry = new BufferGeometry();

	if ( style === ARROW_STYLES.DOT ) {

		const radius = size * 0.4;
		const vertCount = DOT_SEGMENTS + 1;
		const positions = new Float32Array( vertCount * 3 );
		const normals = new Float32Array( vertCount * 3 );
		const uvs = new Float32Array( vertCount * 2 );
		const indices = new Uint16Array( DOT_SEGMENTS * 3 );

		positions[ 0 ] = 0;
		positions[ 1 ] = 0;
		positions[ 2 ] = 0;
		normals[ 2 ] = 1;
		uvs[ 0 ] = 0.5;
		uvs[ 1 ] = 0.5;

		for ( let i = 0; i < DOT_SEGMENTS; i ++ ) {

			const theta = ( i / DOT_SEGMENTS ) * Math.PI * 2;
			const cosT = Math.cos( theta );
			const sinT = Math.sin( theta );
			const vi = i + 1;

			positions[ vi * 3 ] = radius * cosT;
			positions[ vi * 3 + 1 ] = radius * sinT;
			positions[ vi * 3 + 2 ] = 0;
			normals[ vi * 3 + 2 ] = 1;
			uvs[ vi * 2 ] = 0.5 + 0.5 * cosT;
			uvs[ vi * 2 + 1 ] = 0.5 + 0.5 * sinT;

			const next = ( i + 1 ) % DOT_SEGMENTS + 1;
			indices[ i * 3 ] = 0;
			indices[ i * 3 + 1 ] = vi;
			indices[ i * 3 + 2 ] = next;

		}

		geometry.setAttribute( 'position', new BufferAttribute( positions, 3 ) );
		geometry.setAttribute( 'normal', new BufferAttribute( normals, 3 ) );
		geometry.setAttribute( 'uv', new BufferAttribute( uvs, 2 ) );
		geometry.setIndex( new BufferAttribute( indices, 1 ) );
		geometry.computeBoundingBox();
		geometry.computeBoundingSphere();
		return geometry;

	}

	if ( style === ARROW_STYLES.CHEVRON ) {

		const dx = size * 0.8;
		const dy = size * 0.52;
		const armLen = Math.hypot( dx, dy );
		const sinA = dy / armLen;
		const cosA = dx / armLen;
		const t = MathUtils.clamp( strokeWidth, size * 0.12, Math.min( armLen * 0.45, dy * 0.85 ) );
		const innerApexX = - t / sinA;

		// 6 vertices: outerApex(0), innerApex(1), upOuter(2), upInner(3), dnOuter(4), dnInner(5)
		const positions = new Float32Array( [
			0, 0, 0,
			innerApexX, 0, 0,
			- dx, dy, 0,
			- dx - t * sinA, dy - t * cosA, 0,
			- dx, - dy, 0,
			- dx - t * sinA, - dy + t * cosA, 0
		] );

		const normals = new Float32Array( [
			0, 0, 1,
			0, 0, 1,
			0, 0, 1,
			0, 0, 1,
			0, 0, 1,
			0, 0, 1
		] );

		const uvs = new Float32Array( [
			1, 0.5,
			0.75, 0.5,
			0, 1,
			0, 0.8,
			0, 0,
			0, 0.2
		] );

		// Upper arm + lower arm (all +Z CCW winding)
		const indices = new Uint16Array( [
			0, 2, 3,
			0, 3, 1,
			0, 1, 5,
			0, 5, 4
		] );

		geometry.setAttribute( 'position', new BufferAttribute( positions, 3 ) );
		geometry.setAttribute( 'normal', new BufferAttribute( normals, 3 ) );
		geometry.setAttribute( 'uv', new BufferAttribute( uvs, 2 ) );
		geometry.setIndex( new BufferAttribute( indices, 1 ) );
		geometry.computeBoundingBox();
		geometry.computeBoundingSphere();
		return geometry;

	}

	// Default: 'TRIANGLE' — tip at (0, 0), base at x = -size
	const halfW = size * 0.42;

	const positions = new Float32Array( [
		0, 0, 0,
		- size, halfW, 0,
		- size, - halfW, 0
	] );

	const normals = new Float32Array( [
		0, 0, 1,
		0, 0, 1,
		0, 0, 1
	] );

	const uvs = new Float32Array( [
		1, 0.5,
		0, 1,
		0, 0
	] );

	const indices = new Uint16Array( [ 0, 1, 2 ] );

	geometry.setAttribute( 'position', new BufferAttribute( positions, 3 ) );
	geometry.setAttribute( 'normal', new BufferAttribute( normals, 3 ) );
	geometry.setAttribute( 'uv', new BufferAttribute( uvs, 2 ) );
	geometry.setIndex( new BufferAttribute( indices, 1 ) );
	geometry.computeBoundingBox();
	geometry.computeBoundingSphere();
	return geometry;

}

/**
 * Updates `geometry.boundingBox` and `geometry.boundingSphere` tightly over only the
 * active `[0, activeVertexCount)` vertices without scanning zeroed buffer tails.
 *
 * @private
 * @param {BufferGeometry} geometry - Target geometry.
 * @param {Float32Array} positions - Position array.
 * @param {number} activeVertexCount - Number of active vertices.
 */
function _updateTightBounds( geometry, positions, activeVertexCount ) {

	if ( geometry.boundingBox === null ) geometry.boundingBox = new Box3();
	if ( geometry.boundingSphere === null ) geometry.boundingSphere = new Sphere();

	if ( activeVertexCount <= 0 ) {

		geometry.boundingBox.min.set( 0, 0, 0 );
		geometry.boundingBox.max.set( 0, 0, 0 );
		geometry.boundingSphere.center.set( 0, 0, 0 );
		geometry.boundingSphere.radius = 0;
		return;

	}

	let minX = Infinity;
	let minY = Infinity;
	let minZ = Infinity;
	let maxX = - Infinity;
	let maxY = - Infinity;
	let maxZ = - Infinity;

	for ( let i = 0; i < activeVertexCount; i ++ ) {

		const o = i * 3;
		const x = positions[ o ];
		const y = positions[ o + 1 ];
		const z = positions[ o + 2 ];
		if ( x < minX ) minX = x;
		if ( x > maxX ) maxX = x;
		if ( y < minY ) minY = y;
		if ( y > maxY ) maxY = y;
		if ( z < minZ ) minZ = z;
		if ( z > maxZ ) maxZ = z;

	}

	geometry.boundingBox.min.set( minX, minY, minZ );
	geometry.boundingBox.max.set( maxX, maxY, maxZ );

	const cx = ( minX + maxX ) * 0.5;
	const cy = ( minY + maxY ) * 0.5;
	const cz = ( minZ + maxZ ) * 0.5;
	let maxRadiusSq = 0;

	for ( let i = 0; i < activeVertexCount; i ++ ) {

		const o = i * 3;
		const dx = positions[ o ] - cx;
		const dy = positions[ o + 1 ] - cy;
		const dz = positions[ o + 2 ] - cz;
		const rSq = dx * dx + dy * dy + dz * dz;
		if ( rSq > maxRadiusSq ) maxRadiusSq = rSq;

	}

	geometry.boundingSphere.center.set( cx, cy, cz );
	geometry.boundingSphere.radius = Math.sqrt( maxRadiusSq );

}

// ---------------------------------------------------------------------------
// StrokePath2D
// ---------------------------------------------------------------------------

/**
 * Animated 2D vector stroke mesh (`Group` subclass) supporting exact arc-length
 * Trim Paths (`setTrim`), miter/bevel ribbon joins, optional round/square/butt caps,
 * and tangent-aligned start/end arrowheads.
 *
 * @augments Group
 * @three_import import { StrokePath2D } from 'three/addons/2d/StrokePath2D.js';
 */
class StrokePath2D extends Group {

	/**
	 * Constructs a new `StrokePath2D`.
	 *
	 * @param {string|Array|Object} pathInput - SVG path `d` string, array of 2D/3D points, Three.js `Curve`, or `parseSVGPathData` result.
	 * @param {Object} [options={}] - Stroke configuration options.
	 * @param {number} [options.strokeWidth=6] - Stroke ribbon thickness in 2D units.
	 * @param {Color|number|string} [options.color=0xffffff] - Stroke and arrowhead color.
	 * @param {number} [options.opacity=1] - Stroke and arrowhead opacity in `[0, 1]`.
	 * @param {boolean} [options.closed] - Forces open/closed loop behavior (preserves SVG `Z` when omitted for SVG strings; defaults to `false` otherwise).
	 * @param {'round'|'butt'|'square'} [options.lineCap='round'] - End-cap style for open endpoints.
	 * @param {number} [options.miterLimit=4] - Maximum miter-to-half-width ratio before falling back to a bevel join.
	 * @param {number} [options.trimStart=0] - Initial normalized arc-length trim start in `[0, 1]`.
	 * @param {number} [options.trimEnd=1] - Initial normalized arc-length trim end in `[0, 1]`.
	 * @param {boolean} [options.arrowStart=false] - Whether to display an arrowhead at `trimStart`.
	 * @param {boolean} [options.arrowEnd=false] - Whether to display an arrowhead at `trimEnd`.
	 * @param {'TRIANGLE'|'CHEVRON'|'DOT'} [options.arrowStyle='TRIANGLE'] - Arrowhead style.
	 * @param {number} [options.arrowSize] - Arrowhead dimension (defaults to `strokeWidth * 3`).
	 * @param {number} [options.curveSegments=24] - Subdivision count when sampling Bezier/Curve inputs.
	 * @param {boolean} [options.flipY=true] - Converts SVG Y-down to Three.js Y-up when `pathInput` is an SVG string.
	 */
	constructor( pathInput, options = {} ) {

		super();

		this.isStrokePath2D = true;
		this.type = 'StrokePath2D';

		this.strokeWidth = Math.max( 0, ( typeof options.strokeWidth === 'number' && Number.isFinite( options.strokeWidth ) ) ? options.strokeWidth : 6 );
		this.color = new Color( options.color !== undefined ? options.color : 0xffffff );
		this.opacity = MathUtils.clamp( ( typeof options.opacity === 'number' && Number.isFinite( options.opacity ) ) ? options.opacity : 1, 0, 1 );
		this.lineCap = ( options.lineCap === LINE_CAPS.BUTT || options.lineCap === LINE_CAPS.SQUARE || options.lineCap === LINE_CAPS.ROUND )
			? options.lineCap
			: LINE_CAPS.ROUND;
		this.miterLimit = Math.max( 1, ( typeof options.miterLimit === 'number' && Number.isFinite( options.miterLimit ) ) ? options.miterLimit : 4 );
		this.arrowStart = Boolean( options.arrowStart );
		this.arrowEnd = Boolean( options.arrowEnd );
		this.arrowStyle = ( options.arrowStyle === ARROW_STYLES.CHEVRON || options.arrowStyle === ARROW_STYLES.DOT || options.arrowStyle === ARROW_STYLES.TRIANGLE )
			? options.arrowStyle
			: ARROW_STYLES.TRIANGLE;
		this.arrowSize = ( typeof options.arrowSize === 'number' && Number.isFinite( options.arrowSize ) && options.arrowSize > 0 )
			? options.arrowSize
			: Math.max( 1, this.strokeWidth * 3 );

		this.trimStart = 0;
		this.trimEnd = 1;

		// Build exact arc-length parameterized subpath tables
		const built = _buildArcLengthSubpaths( pathInput, options );
		this._subpaths = built.subpaths;
		this.totalLength = built.totalLength;
		this.bounds = built.bounds;
		this._fallbackPoint = built.fallbackPoint;
		this._disposed = false;

		// Shared WebGL + WebGPU safe material
		this.material = new MeshBasicMaterial( {
			color: this.color.clone(),
			opacity: this.opacity,
			transparent: true,
			side: DoubleSide,
			depthWrite: false
		} );

		// Pre-allocate deterministic ribbon buffers (zero per-frame allocations in setTrim)
		let maxSegments = 1;

		for ( let s = 0; s < this._subpaths.length; s ++ ) {

			maxSegments += ( this._subpaths[ s ].points.length - 1 ) + 2;

		}

		const numSubpaths = Math.max( 1, this._subpaths.length );
		const maxVerts = Math.max( 16, maxSegments * 5 + numSubpaths * 8 );
		const maxIndices = Math.max( 24, maxSegments * 9 + numSubpaths * 12 );

		this._ribbonPositions = new Float32Array( maxVerts * 3 );
		this._ribbonNormals = new Float32Array( maxVerts * 3 );
		this._ribbonUVs = new Float32Array( maxVerts * 2 );
		const RibbonIndexArray = maxVerts > 65535 ? Uint32Array : Uint16Array;
		this._ribbonIndices = new RibbonIndexArray( maxIndices );

		const ribbonGeometry = new BufferGeometry();
		const posAttr = new BufferAttribute( this._ribbonPositions, 3 );
		const normAttr = new BufferAttribute( this._ribbonNormals, 3 );
		const uvAttr = new BufferAttribute( this._ribbonUVs, 2 );
		const idxAttr = new BufferAttribute( this._ribbonIndices, 1 );
		posAttr.setUsage( DynamicDrawUsage );
		normAttr.setUsage( DynamicDrawUsage );
		uvAttr.setUsage( DynamicDrawUsage );
		idxAttr.setUsage( DynamicDrawUsage );

		ribbonGeometry.setAttribute( 'position', posAttr );
		ribbonGeometry.setAttribute( 'normal', normAttr );
		ribbonGeometry.setAttribute( 'uv', uvAttr );
		ribbonGeometry.setIndex( idxAttr );
		ribbonGeometry.setDrawRange( 0, 0 );

		this.ribbonMesh = new Mesh( ribbonGeometry, this.material );
		this.ribbonMesh.name = 'StrokeRibbon';
		this.ribbonMesh.frustumCulled = false;
		this.add( this.ribbonMesh );

		// Pre-allocate optional round end-cap disc mesh
		this.capsMesh = null;
		this._capPositions = null;
		this._capNormals = null;
		this._capUVs = null;
		this._capIndices = null;

		if ( this.lineCap === LINE_CAPS.ROUND ) {

			const maxCaps = numSubpaths * 2;
			const capMaxVerts = maxCaps * ( CAP_SEGMENTS + 1 );
			const capMaxIndices = maxCaps * CAP_SEGMENTS * 3;

			this._capPositions = new Float32Array( capMaxVerts * 3 );
			this._capNormals = new Float32Array( capMaxVerts * 3 );
			this._capUVs = new Float32Array( capMaxVerts * 2 );
			const CapIndexArray = capMaxVerts > 65535 ? Uint32Array : Uint16Array;
			this._capIndices = new CapIndexArray( capMaxIndices );

			const capGeometry = new BufferGeometry();
			const cPos = new BufferAttribute( this._capPositions, 3 );
			const cNorm = new BufferAttribute( this._capNormals, 3 );
			const cUV = new BufferAttribute( this._capUVs, 2 );
			const cIdx = new BufferAttribute( this._capIndices, 1 );
			cPos.setUsage( DynamicDrawUsage );
			cNorm.setUsage( DynamicDrawUsage );
			cUV.setUsage( DynamicDrawUsage );
			cIdx.setUsage( DynamicDrawUsage );

			capGeometry.setAttribute( 'position', cPos );
			capGeometry.setAttribute( 'normal', cNorm );
			capGeometry.setAttribute( 'uv', cUV );
			capGeometry.setIndex( cIdx );
			capGeometry.setDrawRange( 0, 0 );

			this.capsMesh = new Mesh( capGeometry, this.material );
			this.capsMesh.name = 'StrokeRoundCaps';
			this.capsMesh.frustumCulled = false;
			this.add( this.capsMesh );

		}

		// Optional start / end arrowhead meshes
		this.arrowStartMesh = null;
		this.arrowEndMesh = null;

		if ( this.arrowStart ) {

			const geo = _createArrowGeometry( this.arrowStyle, this.arrowSize, this.strokeWidth );
			this.arrowStartMesh = new Mesh( geo, this.material );
			this.arrowStartMesh.name = 'StrokeArrowStart';
			this.add( this.arrowStartMesh );

		}

		if ( this.arrowEnd ) {

			const geo = _createArrowGeometry( this.arrowStyle, this.arrowSize, this.strokeWidth );
			this.arrowEndMesh = new Mesh( geo, this.material );
			this.arrowEndMesh.name = 'StrokeArrowEnd';
			this.add( this.arrowEndMesh );

		}

		const initStart = ( typeof options.trimStart === 'number' && Number.isFinite( options.trimStart ) ) ? options.trimStart : 0;
		const initEnd = ( typeof options.trimEnd === 'number' && Number.isFinite( options.trimEnd ) ) ? options.trimEnd : 1;
		this.setTrim( initStart, initEnd );

	}

	/**
	 * Evaluates the exact position, unit tangent, and tangent angle (radians) at
	 * normalized arc length `u` in `[0, 1]`.
	 *
	 * @param {number} u - Normalized arc-length parameter in `[0, 1]`.
	 * @return {{ x: number, y: number, tx: number, ty: number, angle: number }}
	 */
	getPointAndTangentAt( u ) {

		const subpaths = this._subpaths;

		if ( subpaths.length === 0 || this.totalLength <= 1e-9 ) {

			return {
				x: this._fallbackPoint.x,
				y: this._fallbackPoint.y,
				tx: 1,
				ty: 0,
				angle: 0
			};

		}

		const clampedU = MathUtils.clamp( Number.isFinite( u ) ? u : 0, 0, 1 );
		const targetDist = clampedU * this.totalLength;

		// Locate subpath containing targetDist
		let targetSub = subpaths[ subpaths.length - 1 ];

		for ( let s = 0; s < subpaths.length; s ++ ) {

			const sub = subpaths[ s ];

			if ( targetDist <= sub.globalEnd || s === subpaths.length - 1 ) {

				targetSub = sub;
				break;

			}

		}

		const localDist = MathUtils.clamp( targetDist - targetSub.globalStart, 0, targetSub.length );
		return _sampleSubpathAtDistance( targetSub, localDist );

	}

	/**
	 * Sets the active arc-length trim window and updates the ribbon geometry, round
	 * end-caps, and arrowheads deterministically.
	 *
	 * Supports both `setTrim( start, end )` and single-argument `setTrim( end )`
	 * (shorthand for `setTrim( 0, end )`).
	 *
	 * @param {number} start - Trim start in `[0, 1]` (or trim end when `end` is omitted).
	 * @param {number} [end] - Trim end in `[0, 1]`.
	 * @return {this}
	 */
	setTrim( start, end ) {

		let s;
		let e;

		if ( end === undefined ) {

			s = 0;
			e = start;

		} else {

			s = start;
			e = end;

		}

		s = MathUtils.clamp( Number.isFinite( s ) ? s : 0, 0, 1 );
		e = MathUtils.clamp( Number.isFinite( e ) ? e : 1, 0, 1 );

		this.trimStart = s;
		this.trimEnd = e;

		const isHidden = e <= s + EPS_TRIM || this.totalLength <= 1e-9 || this.strokeWidth <= 0;

		if ( isHidden ) {

			this._clearGeometryBuffers();
			this.ribbonMesh.visible = false;
			if ( this.capsMesh ) this.capsMesh.visible = false;
			if ( this.arrowStartMesh ) this.arrowStartMesh.visible = false;
			if ( this.arrowEndMesh ) this.arrowEndMesh.visible = false;
			return this;

		}

		const sDist = s * this.totalLength;
		const eDist = e * this.totalLength;
		const halfW = this.strokeWidth * 0.5;
		const miterLimit = this.miterLimit;
		const totalLen = this.totalLength;

		// Identify first and last active subpaths for start/end arrow placement
		let firstActiveSub = - 1;
		let lastActiveSub = - 1;

		for ( let i = 0; i < this._subpaths.length; i ++ ) {

			const sub = this._subpaths[ i ];
			const a = Math.max( sDist, sub.globalStart ) - sub.globalStart;
			const b = Math.min( eDist, sub.globalEnd ) - sub.globalStart;

			if ( b > a + EPS_LEN ) {

				if ( firstActiveSub === - 1 ) firstActiveSub = i;
				lastActiveSub = i;

			}

		}

		if ( firstActiveSub === - 1 ) {

			this._clearGeometryBuffers();
			this.ribbonMesh.visible = false;
			if ( this.capsMesh ) this.capsMesh.visible = false;
			if ( this.arrowStartMesh ) this.arrowStartMesh.visible = false;
			if ( this.arrowEndMesh ) this.arrowEndMesh.visible = false;
			return this;

		}

		// Compute subtle ribbon recess inside solid triangle/chevron arrows so stroke
		// corners never poke out past pointed arrow tips
		const getArrowRecess = ( activeLen ) => {

			if ( this.arrowStyle === ARROW_STYLES.TRIANGLE ) {

				return Math.min( activeLen * 0.35, this.arrowSize * 0.5 );

			}

			if ( this.arrowStyle === ARROW_STYLES.CHEVRON ) {

				return Math.min( activeLen * 0.25, this.strokeWidth * 0.45 );

			}

			return 0;

		};

		const pos = this._ribbonPositions;
		const norm = this._ribbonNormals;
		const uv = this._ribbonUVs;
		const idx = this._ribbonIndices;

		let vCursor = 0;
		let iCursor = 0;

		const emitVert = ( x, y, uCoord, vCoord ) => {

			const vi = vCursor ++;
			const po = vi * 3;
			pos[ po ] = x;
			pos[ po + 1 ] = y;
			pos[ po + 2 ] = 0;
			norm[ po ] = 0;
			norm[ po + 1 ] = 0;
			norm[ po + 2 ] = 1;
			const uo = vi * 2;
			uv[ uo ] = uCoord;
			uv[ uo + 1 ] = vCoord;
			return vi;

		};

		const emitTri = ( a, b, c ) => {

			idx[ iCursor ++ ] = a;
			idx[ iCursor ++ ] = b;
			idx[ iCursor ++ ] = c;

		};

		const capPos = this._capPositions;
		const capNorm = this._capNormals;
		const capUV = this._capUVs;
		const capIdx = this._capIndices;
		let capVCursor = 0;
		let capICursor = 0;

		const emitRoundCap = ( cx, cy ) => {

			if ( ! this.capsMesh ) return;

			const centerIdx = capVCursor ++;
			const co = centerIdx * 3;
			capPos[ co ] = cx;
			capPos[ co + 1 ] = cy;
			capPos[ co + 2 ] = 0;
			capNorm[ co ] = 0;
			capNorm[ co + 1 ] = 0;
			capNorm[ co + 2 ] = 1;
			capUV[ centerIdx * 2 ] = 0.5;
			capUV[ centerIdx * 2 + 1 ] = 0.5;

			for ( let k = 0; k < CAP_SEGMENTS; k ++ ) {

				const theta = ( k / CAP_SEGMENTS ) * Math.PI * 2;
				const cosT = Math.cos( theta );
				const sinT = Math.sin( theta );
				const vi = capVCursor ++;
				const vo = vi * 3;
				capPos[ vo ] = cx + halfW * cosT;
				capPos[ vo + 1 ] = cy + halfW * sinT;
				capPos[ vo + 2 ] = 0;
				capNorm[ vo ] = 0;
				capNorm[ vo + 1 ] = 0;
				capNorm[ vo + 2 ] = 1;
				capUV[ vi * 2 ] = 0.5 + 0.5 * cosT;
				capUV[ vi * 2 + 1 ] = 0.5 + 0.5 * sinT;

			}

			for ( let k = 0; k < CAP_SEGMENTS; k ++ ) {

				const curr = centerIdx + 1 + k;
				const next = centerIdx + 1 + ( ( k + 1 ) % CAP_SEGMENTS );
				capIdx[ capICursor ++ ] = centerIdx;
				capIdx[ capICursor ++ ] = curr;
				capIdx[ capICursor ++ ] = next;

			}

		};

		// Build ribbon geometry for each active subpath
		for ( let si = 0; si < this._subpaths.length; si ++ ) {

			const sub = this._subpaths[ si ];
			let localA = Math.max( sDist, sub.globalStart ) - sub.globalStart;
			let localB = Math.min( eDist, sub.globalEnd ) - sub.globalStart;

			if ( localB <= localA + EPS_LEN ) continue;

			const hasStartArrow = this.arrowStart && si === firstActiveSub;
			const hasEndArrow = this.arrowEnd && si === lastActiveSub;
			const isClosedLoop = sub.closed && ! hasStartArrow && ! hasEndArrow && localA <= EPS_LEN && localB >= sub.length - EPS_LEN;

			// Apply subtle recess under pointed arrowheads
			const activeSubLen = localB - localA;

			if ( hasStartArrow ) {

				localA += getArrowRecess( activeSubLen );

			}

			if ( hasEndArrow ) {

				localB -= getArrowRecess( activeSubLen );

			}

			if ( localB <= localA + EPS_LEN ) continue;

			const pts = _sliceSubpathPoints( sub, localA, localB );
			if ( pts.length < 2 ) continue;

			const numPts = pts.length;
			const numSegs = numPts - 1;

			// Precompute segment unit tangents and left unit normals
			const segTx = new Float64Array( numSegs );
			const segTy = new Float64Array( numSegs );
			const segNx = new Float64Array( numSegs );
			const segNy = new Float64Array( numSegs );

			for ( let i = 0; i < numSegs; i ++ ) {

				const dx = pts[ i + 1 ].x - pts[ i ].x;
				const dy = pts[ i + 1 ].y - pts[ i ].y;
				const len = Math.hypot( dx, dy );
				const inv = len > 1e-12 ? 1 / len : 0;
				const tx = dx * inv;
				const ty = dy * inv;
				segTx[ i ] = tx;
				segTy[ i ] = ty;
				segNx[ i ] = - ty;
				segNy[ i ] = tx;

			}

			// Helper: compute miter or bevel geometry at corner vertex `p` joining segA -> segB
			const computeCorner = ( p, segA, segB ) => {

				const t0x = segTx[ segA ];
				const t0y = segTy[ segA ];
				const t1x = segTx[ segB ];
				const t1y = segTy[ segB ];
				const n0x = segNx[ segA ];
				const n0y = segNy[ segA ];
				const n1x = segNx[ segB ];
				const n1y = segNy[ segB ];

				const mx = n0x + n1x;
				const my = n0y + n1y;
				const mLen = Math.hypot( mx, my );
				const cross = t0x * t1y - t0y * t1x;

				if ( mLen > 1e-6 ) {

					const umx = mx / mLen;
					const umy = my / mLen;
					const dot = umx * n0x + umy * n0y;

					if ( dot > 1e-6 ) {

						const ratio = 1 / dot;

						if ( ratio <= miterLimit ) {

							const offset = halfW * ratio;
							return {
								bevel: false,
								lx: p.x + umx * offset,
								ly: p.y + umy * offset,
								rx: p.x - umx * offset,
								ry: p.y - umy * offset
							};

						}

					}

				}

				return {
					bevel: true,
					cross,
					inLx: p.x + n0x * halfW,
					inLy: p.y + n0y * halfW,
					inRx: p.x - n0x * halfW,
					inRy: p.y - n0y * halfW,
					outLx: p.x + n1x * halfW,
					outLy: p.y + n1y * halfW,
					outRx: p.x - n1x * halfW,
					outRy: p.y - n1y * halfW
				};

			};

			// Emit start vertex pair
			const u0 = ( sub.globalStart + pts[ 0 ].dist ) / totalLen;
			let prevL;
			let prevR;
			let closingJoin = null;

			if ( isClosedLoop ) {

				closingJoin = computeCorner( pts[ 0 ], numSegs - 1, 0 );

				if ( ! closingJoin.bevel ) {

					prevL = emitVert( closingJoin.lx, closingJoin.ly, u0, 1 );
					prevR = emitVert( closingJoin.rx, closingJoin.ry, u0, 0 );

				} else {

					prevL = emitVert( closingJoin.outLx, closingJoin.outLy, u0, 1 );
					prevR = emitVert( closingJoin.outRx, closingJoin.outRy, u0, 0 );

				}

			} else {

				let sx = pts[ 0 ].x;
				let sy = pts[ 0 ].y;

				if ( this.lineCap === LINE_CAPS.SQUARE && ! hasStartArrow ) {

					sx -= segTx[ 0 ] * halfW;
					sy -= segTy[ 0 ] * halfW;

				}

				prevL = emitVert( sx + segNx[ 0 ] * halfW, sy + segNy[ 0 ] * halfW, u0, 1 );
				prevR = emitVert( sx - segNx[ 0 ] * halfW, sy - segNy[ 0 ] * halfW, u0, 0 );

				if ( this.lineCap === LINE_CAPS.ROUND && ! hasStartArrow ) {

					emitRoundCap( pts[ 0 ].x, pts[ 0 ].y );

				}

			}

			// Emit interior corners and connecting quads
			for ( let i = 1; i < numPts - 1; i ++ ) {

				const p = pts[ i ];
				const uCoord = ( sub.globalStart + p.dist ) / totalLen;
				const join = computeCorner( p, i - 1, i );

				if ( ! join.bevel ) {

					const currL = emitVert( join.lx, join.ly, uCoord, 1 );
					const currR = emitVert( join.rx, join.ry, uCoord, 0 );
					emitTri( prevR, currR, prevL );
					emitTri( currR, currL, prevL );
					prevL = currL;
					prevR = currR;

				} else {

					const inL = emitVert( join.inLx, join.inLy, uCoord, 1 );
					const inR = emitVert( join.inRx, join.inRy, uCoord, 0 );
					emitTri( prevR, inR, prevL );
					emitTri( inR, inL, prevL );

					const outL = emitVert( join.outLx, join.outLy, uCoord, 1 );
					const outR = emitVert( join.outRx, join.outRy, uCoord, 0 );

					if ( join.cross > 1e-9 ) {

						// Left turn -> bevel outer right side
						const cIdx = emitVert( p.x, p.y, uCoord, 0.5 );
						emitTri( cIdx, inR, outR );

					} else if ( join.cross < - 1e-9 ) {

						// Right turn -> bevel outer left side
						const cIdx = emitVert( p.x, p.y, uCoord, 0.5 );
						emitTri( cIdx, outL, inL );

					}

					prevL = outL;
					prevR = outR;

				}

			}

			// Emit final vertex pair for subpath
			const lastPt = pts[ numPts - 1 ];
			const uLast = ( sub.globalStart + lastPt.dist ) / totalLen;
			const lastSeg = numSegs - 1;

			if ( isClosedLoop && closingJoin !== null ) {

				if ( ! closingJoin.bevel ) {

					const endL = emitVert( closingJoin.lx, closingJoin.ly, uLast, 1 );
					const endR = emitVert( closingJoin.rx, closingJoin.ry, uLast, 0 );
					emitTri( prevR, endR, prevL );
					emitTri( endR, endL, prevL );

				} else {

					const inL = emitVert( closingJoin.inLx, closingJoin.inLy, uLast, 1 );
					const inR = emitVert( closingJoin.inRx, closingJoin.inRy, uLast, 0 );
					emitTri( prevR, inR, prevL );
					emitTri( inR, inL, prevL );

					const outL = emitVert( closingJoin.outLx, closingJoin.outLy, uLast, 1 );
					const outR = emitVert( closingJoin.outRx, closingJoin.outRy, uLast, 0 );

					if ( closingJoin.cross > 1e-9 ) {

						const cIdx = emitVert( lastPt.x, lastPt.y, uLast, 0.5 );
						emitTri( cIdx, inR, outR );

					} else if ( closingJoin.cross < - 1e-9 ) {

						const cIdx = emitVert( lastPt.x, lastPt.y, uLast, 0.5 );
						emitTri( cIdx, outL, inL );

					}

				}

			} else {

				let ex = lastPt.x;
				let ey = lastPt.y;

				if ( this.lineCap === LINE_CAPS.SQUARE && ! hasEndArrow ) {

					ex += segTx[ lastSeg ] * halfW;
					ey += segTy[ lastSeg ] * halfW;

				}

				const endL = emitVert( ex + segNx[ lastSeg ] * halfW, ey + segNy[ lastSeg ] * halfW, uLast, 1 );
				const endR = emitVert( ex - segNx[ lastSeg ] * halfW, ey - segNy[ lastSeg ] * halfW, uLast, 0 );
				emitTri( prevR, endR, prevL );
				emitTri( endR, endL, prevL );

				if ( this.lineCap === LINE_CAPS.ROUND && ! hasEndArrow ) {

					emitRoundCap( lastPt.x, lastPt.y );

				}

			}

		}

		// Zero unused tails for bit-for-bit full-buffer determinism across arbitrary seeks
		pos.fill( 0, vCursor * 3 );
		norm.fill( 0, vCursor * 3 );
		uv.fill( 0, vCursor * 2 );
		idx.fill( 0, iCursor );

		const ribbonGeo = this.ribbonMesh.geometry;
		ribbonGeo.attributes.position.needsUpdate = true;
		ribbonGeo.attributes.normal.needsUpdate = true;
		ribbonGeo.attributes.uv.needsUpdate = true;
		ribbonGeo.index.needsUpdate = true;
		ribbonGeo.setDrawRange( 0, iCursor );
		_updateTightBounds( ribbonGeo, pos, vCursor );
		this.ribbonMesh.visible = iCursor > 0;

		if ( this.capsMesh ) {

			capPos.fill( 0, capVCursor * 3 );
			capNorm.fill( 0, capVCursor * 3 );
			capUV.fill( 0, capVCursor * 2 );
			capIdx.fill( 0, capICursor );

			const capGeo = this.capsMesh.geometry;
			capGeo.attributes.position.needsUpdate = true;
			capGeo.attributes.normal.needsUpdate = true;
			capGeo.attributes.uv.needsUpdate = true;
			capGeo.index.needsUpdate = true;
			capGeo.setDrawRange( 0, capICursor );
			_updateTightBounds( capGeo, capPos, capVCursor );
			this.capsMesh.visible = capICursor > 0;

		}

		// Position and orient arrowheads at exact trimStart / trimEnd position & tangent angle
		if ( this.arrowStartMesh ) {

			const firstSub = this._subpaths[ firstActiveSub ];
			const startLocal = MathUtils.clamp( sDist - firstSub.globalStart, 0, firstSub.length );
			const startSample = _sampleSubpathAtDistance( firstSub, startLocal );
			this.arrowStartMesh.position.set( startSample.x, startSample.y, 0 );
			this.arrowStartMesh.rotation.set( 0, 0, startSample.angle + Math.PI );
			this.arrowStartMesh.visible = true;

		}

		if ( this.arrowEndMesh ) {

			const lastSub = this._subpaths[ lastActiveSub ];
			const endLocal = MathUtils.clamp( eDist - lastSub.globalStart, 0, lastSub.length );
			const endSample = _sampleSubpathAtDistance( lastSub, endLocal );
			this.arrowEndMesh.position.set( endSample.x, endSample.y, 0 );
			this.arrowEndMesh.rotation.set( 0, 0, endSample.angle );
			this.arrowEndMesh.visible = true;

		}

		return this;

	}

	/**
	 * Zeroes active ribbon and cap buffers and resets draw ranges to `0`.
	 *
	 * @private
	 */
	_clearGeometryBuffers() {

		this._ribbonPositions.fill( 0 );
		this._ribbonNormals.fill( 0 );
		this._ribbonUVs.fill( 0 );
		this._ribbonIndices.fill( 0 );

		const ribbonGeo = this.ribbonMesh.geometry;
		ribbonGeo.attributes.position.needsUpdate = true;
		ribbonGeo.attributes.normal.needsUpdate = true;
		ribbonGeo.attributes.uv.needsUpdate = true;
		ribbonGeo.index.needsUpdate = true;
		ribbonGeo.setDrawRange( 0, 0 );
		_updateTightBounds( ribbonGeo, this._ribbonPositions, 0 );

		if ( this.capsMesh ) {

			this._capPositions.fill( 0 );
			this._capNormals.fill( 0 );
			this._capUVs.fill( 0 );
			this._capIndices.fill( 0 );

			const capGeo = this.capsMesh.geometry;
			capGeo.attributes.position.needsUpdate = true;
			capGeo.attributes.normal.needsUpdate = true;
			capGeo.attributes.uv.needsUpdate = true;
			capGeo.index.needsUpdate = true;
			capGeo.setDrawRange( 0, 0 );
			_updateTightBounds( capGeo, this._capPositions, 0 );

		}

	}

	/**
	 * Updates the stroke, round cap, and arrowhead color.
	 *
	 * @param {Color|number|string} color - New Three.js color value.
	 * @return {this}
	 */
	setColor( color ) {

		this.color.set( color );
		this.material.color.copy( this.color );
		return this;

	}

	/**
	 * Updates the stroke, round cap, and arrowhead opacity in `[0, 1]`.
	 *
	 * @param {number} opacity - New opacity value.
	 * @return {this}
	 */
	setOpacity( opacity ) {

		this.opacity = MathUtils.clamp( Number.isFinite( opacity ) ? opacity : 1, 0, 1 );
		this.material.opacity = this.opacity;
		return this;

	}

	/**
	 * Disposes all GPU geometries and the shared material. Safe to call multiple times.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		if ( this.ribbonMesh ) this.ribbonMesh.geometry.dispose();
		if ( this.capsMesh ) this.capsMesh.geometry.dispose();
		if ( this.arrowStartMesh ) this.arrowStartMesh.geometry.dispose();
		if ( this.arrowEndMesh ) this.arrowEndMesh.geometry.dispose();
		if ( this.material ) this.material.dispose();

	}

}

// ---------------------------------------------------------------------------
// Convenience Builders: createArrow2D & createSVGIcon2D
// ---------------------------------------------------------------------------

/**
 * Convenience builder for straight or curved 2D explainer arrows connecting `from` to `to`.
 * Positive `curvature` bows to the left-hand side of the chord (above a left-to-right chord
 * in Three.js Y-up coordinates); negative `curvature` bows to the opposite side.
 *
 * @param {Array<number>|Object} from - Start point `[x, y]` or `{ x, y }`.
 * @param {Array<number>|Object} to - End point `[x, y]` or `{ x, y }`.
 * @param {Object} [options={}] - Arrow and stroke options.
 * @param {number} [options.curvature=0] - Chord curvature ratio (e.g. `0.25` bows cleanly to one side).
 * @param {number} [options.strokeWidth=6] - Stroke thickness.
 * @param {Color|number|string} [options.color=0xffffff] - Arrow color.
 * @param {number} [options.opacity=1] - Arrow opacity.
 * @param {boolean} [options.arrowEnd=true] - Display arrowhead at `to`.
 * @param {boolean} [options.arrowStart=false] - Display arrowhead at `from`.
 * @param {'TRIANGLE'|'CHEVRON'|'DOT'} [options.arrowStyle='TRIANGLE'] - Arrowhead style.
 * @param {number} [options.arrowSize] - Arrowhead dimension.
 * @param {number} [options.trimStart=0] - Initial trim start.
 * @param {number} [options.trimEnd=1] - Initial trim end.
 * @param {'round'|'butt'|'square'} [options.lineCap='round'] - End-cap style.
 * @param {number} [options.curveSegments=24] - Subdivision segments when curved.
 * @return {StrokePath2D} Ready-to-animate arrow stroke.
 */
function createArrow2D( from, to, options = {} ) {

	const p0 = _extractPoint2D( from );
	const p1 = _extractPoint2D( to );
	const curvature = ( typeof options.curvature === 'number' && Number.isFinite( options.curvature ) ) ? options.curvature : 0;

	const dx = p1.x - p0.x;
	const dy = p1.y - p0.y;
	const chordLen = Math.hypot( dx, dy );

	let pathInput;

	if ( Math.abs( curvature ) > 1e-6 && chordLen > 1e-9 ) {

		// Left-hand perpendicular normal (points +Y for left-to-right horizontal chords)
		const nx = - dy / chordLen;
		const ny = dx / chordLen;
		const mx = ( p0.x + p1.x ) * 0.5;
		const my = ( p0.y + p1.y ) * 0.5;
		const offset = curvature * chordLen;

		pathInput = new QuadraticBezierCurve(
			new Vector2( p0.x, p0.y ),
			new Vector2( mx + nx * offset, my + ny * offset ),
			new Vector2( p1.x, p1.y )
		);

	} else {

		pathInput = [[ p0.x, p0.y ], [ p1.x, p1.y ]];

	}

	return new StrokePath2D( pathInput, {
		...options,
		arrowEnd: options.arrowEnd !== undefined ? Boolean( options.arrowEnd ) : true,
		arrowStart: options.arrowStart !== undefined ? Boolean( options.arrowStart ) : false
	} );

}

/**
 * Builds a normalized, centered multi-path 2D SVG icon `Group` whose individual strokes
 * can be animated together or staggered sequentially via `icon.setTrim( start, end )`.
 *
 * @param {Array<string|Object>|string} svgPaths - Array of SVG `d` strings or `{ d, strokeColor?, color?, strokeWidth?, fillColor?, opacity?, closed?, lineCap?, arrowStart?, arrowEnd?, arrowStyle?, arrowSize? }` descriptors.
 * @param {Object} [options={}] - Icon normalization and styling options.
 * @param {number} [options.size=100] - Target largest dimension (width or height) after uniform scaling.
 * @param {number} [options.strokeWidth=4] - Default stroke width in target units.
 * @param {Color|number|string} [options.color=0xffffff] - Default stroke color.
 * @param {Color|number|string} [options.strokeColor] - Alias for `options.color`.
 * @param {Color|number|string|null} [options.fillColor=null] - Optional default fill color for closed subpaths.
 * @param {number} [options.opacity=1] - Default opacity in `[0, 1]`.
 * @param {'round'|'butt'|'square'} [options.lineCap='round'] - Default line cap style.
 * @param {number} [options.miterLimit=4] - Default miter limit.
 * @param {number} [options.curveSegments=20] - Curve subdivision count.
 * @param {boolean} [options.flipY=true] - Converts SVG Y-down to Three.js Y-up.
 * @param {number} [options.stagger=0] - Trim stagger in `[0, 1]` (`0` = unison, `1` = strictly sequential).
 * @param {number} [options.trimStart=0] - Initial trim start.
 * @param {number} [options.trimEnd=1] - Initial trim end.
 * @return {Group} Configured icon `Group` exposing `.paths`, `.fills`, `.bounds`, `.setTrim()`, `.setColor()`, `.setOpacity()`, and `.dispose()`.
 */
function createSVGIcon2D( svgPaths, options = {} ) {

	const size = ( typeof options.size === 'number' && Number.isFinite( options.size ) && options.size > 0 ) ? options.size : 100;
	const defaultStrokeWidth = ( typeof options.strokeWidth === 'number' && Number.isFinite( options.strokeWidth ) ) ? options.strokeWidth : 4;
	const defaultColor = options.strokeColor !== undefined ? options.strokeColor : ( options.color !== undefined ? options.color : 0xffffff );
	const defaultFillColor = options.fillColor !== undefined ? options.fillColor : null;
	const defaultOpacity = MathUtils.clamp( ( typeof options.opacity === 'number' && Number.isFinite( options.opacity ) ) ? options.opacity : 1, 0, 1 );
	const defaultLineCap = options.lineCap || LINE_CAPS.ROUND;
	const defaultMiterLimit = options.miterLimit !== undefined ? options.miterLimit : 4;
	const curveSegments = Math.max( 1, Math.floor(
		( typeof options.curveSegments === 'number' && Number.isFinite( options.curveSegments ) )
			? options.curveSegments
			: 20
	) );
	const flipY = options.flipY !== undefined ? Boolean( options.flipY ) : true;
	const stagger = MathUtils.clamp( ( typeof options.stagger === 'number' && Number.isFinite( options.stagger ) ) ? options.stagger : 0, 0, 1 );

	const items = Array.isArray( svgPaths )
		? svgPaths
		: ( typeof svgPaths === 'string' ? [ svgPaths ] : [] );

	// Step 1: Parse all paths in raw scaled-by-1 coordinates to find unified icon bounds
	const parsedItems = [];
	let minX = Infinity;
	let minY = Infinity;
	let maxX = - Infinity;
	let maxY = - Infinity;
	let hasAnyBounds = false;

	for ( let i = 0; i < items.length; i ++ ) {

		const rawItem = items[ i ];
		const desc = ( typeof rawItem === 'string' ) ? { d: rawItem } : ( rawItem || {} );
		const parsed = parseSVGPathData( desc.d || '', { curveSegments, flipY, scale: 1, center: false } );
		parsedItems.push( { desc, parsed } );

		if ( parsed.subpaths.length > 0 ) {

			hasAnyBounds = true;
			if ( parsed.bounds.minX < minX ) minX = parsed.bounds.minX;
			if ( parsed.bounds.maxX > maxX ) maxX = parsed.bounds.maxX;
			if ( parsed.bounds.minY < minY ) minY = parsed.bounds.minY;
			if ( parsed.bounds.maxY > maxY ) maxY = parsed.bounds.maxY;

		}

	}

	const rawW = hasAnyBounds ? ( maxX - minX ) : 0;
	const rawH = hasAnyBounds ? ( maxY - minY ) : 0;
	const maxDim = Math.max( rawW, rawH );
	const normScale = maxDim > 1e-9 ? size / maxDim : 1;
	const centerX = hasAnyBounds ? ( minX + maxX ) * 0.5 : 0;
	const centerY = hasAnyBounds ? ( minY + maxY ) * 0.5 : 0;

	const iconBounds = hasAnyBounds
		? {
			minX: ( minX - centerX ) * normScale,
			minY: ( minY - centerY ) * normScale,
			maxX: ( maxX - centerX ) * normScale,
			maxY: ( maxY - centerY ) * normScale,
			width: rawW * normScale,
			height: rawH * normScale
		}
		: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };

	const group = new Group();
	group.isSVGIcon2D = true;
	group.name = options.name || 'SVGIcon2D';
	group.size = size;
	group.stagger = stagger;
	group.bounds = iconBounds;
	group.paths = [];
	group.fills = [];

	const fillEntries = [];

	// Step 2: Normalize each path into centered target coordinates and construct StrokePath2D + optional fills
	for ( let i = 0; i < parsedItems.length; i ++ ) {

		const { desc, parsed } = parsedItems[ i ];
		const normSubpaths = [];

		for ( let s = 0; s < parsed.subpaths.length; s ++ ) {

			const src = parsed.subpaths[ s ];
			const pts = new Array( src.points.length );

			for ( let p = 0; p < src.points.length; p ++ ) {

				pts[ p ] = {
					x: ( src.points[ p ].x - centerX ) * normScale,
					y: ( src.points[ p ].y - centerY ) * normScale
				};

			}

			normSubpaths.push( { points: pts, closed: src.closed, length: 0 } );

		}

		const normalizedData = _finalizeParsedSubpaths( normSubpaths );
		const itemOpacity = MathUtils.clamp(
			( typeof desc.opacity === 'number' && Number.isFinite( desc.opacity ) ) ? desc.opacity : defaultOpacity,
			0,
			1
		);
		const itemColor = desc.strokeColor !== undefined ? desc.strokeColor : ( desc.color !== undefined ? desc.color : defaultColor );
		const itemWidth = ( typeof desc.strokeWidth === 'number' && Number.isFinite( desc.strokeWidth ) ) ? desc.strokeWidth : defaultStrokeWidth;

		const strokePath = new StrokePath2D( normalizedData, {
			strokeWidth: itemWidth,
			color: itemColor,
			opacity: itemOpacity,
			closed: desc.closed,
			lineCap: desc.lineCap || defaultLineCap,
			miterLimit: desc.miterLimit !== undefined ? desc.miterLimit : defaultMiterLimit,
			arrowStart: desc.arrowStart,
			arrowEnd: desc.arrowEnd,
			arrowStyle: desc.arrowStyle,
			arrowSize: desc.arrowSize,
			trimStart: 0,
			trimEnd: 1
		} );
		strokePath.name = `SVGIconPath_${ i }`;
		group.paths.push( strokePath );
		group.add( strokePath );

		// Optional flat 2D fill mesh for closed subpaths
		const itemFillColor = desc.fillColor !== undefined ? desc.fillColor : defaultFillColor;

		if ( itemFillColor !== null && itemFillColor !== undefined ) {

			const shapes = [];

			for ( let s = 0; s < normalizedData.subpaths.length; s ++ ) {

				const sp = normalizedData.subpaths[ s ];
				if ( sp.points.length < 3 ) continue;

				const shape = new Shape();
				shape.moveTo( sp.points[ 0 ].x, sp.points[ 0 ].y );

				for ( let p = 1; p < sp.points.length; p ++ ) {

					shape.lineTo( sp.points[ p ].x, sp.points[ p ].y );

				}

				shape.closePath();
				shapes.push( shape );

			}

			if ( shapes.length > 0 ) {

				const fillGeo = new ShapeGeometry( shapes );
				const fillMat = new MeshBasicMaterial( {
					color: new Color( itemFillColor ),
					opacity: itemOpacity,
					transparent: true,
					side: DoubleSide,
					depthWrite: false
				} );
				const fillMesh = new Mesh( fillGeo, fillMat );
				fillMesh.name = `SVGIconFill_${ i }`;
				fillMesh.position.z = - 0.001;
				group.fills.push( fillMesh );
				group.add( fillMesh );
				fillEntries.push( { pathIndex: i, mesh: fillMesh, baseOpacity: itemOpacity, activeFrac: 1 } );

			}

		}

	}

	/**
	 * Animates all icon strokes across `[start, end]` in unison or staggered sequence.
	 * Supports both `setTrim( start, end )` and single-argument `setTrim( end )`.
	 *
	 * @param {number} start - Trim start in `[0, 1]` (or trim end when `end` is omitted).
	 * @param {number} [end] - Trim end in `[0, 1]`.
	 * @return {Group} This icon group.
	 */
	group.setTrim = function ( start, end ) {

		let s;
		let e;

		if ( end === undefined ) {

			s = 0;
			e = start;

		} else {

			s = start;
			e = end;

		}

		s = MathUtils.clamp( Number.isFinite( s ) ? s : 0, 0, 1 );
		e = MathUtils.clamp( Number.isFinite( e ) ? e : 1, 0, 1 );

		const count = group.paths.length;
		const st = MathUtils.clamp( group.stagger, 0, 1 );
		const localRanges = new Array( count );

		if ( count <= 1 || st <= 0 ) {

			for ( let i = 0; i < count; i ++ ) {

				group.paths[ i ].setTrim( s, e );
				localRanges[ i ] = Math.max( 0, e - s );

			}

		} else {

			const span = 1 / ( 1 + st * ( count - 1 ) );
			const step = ( 1 - span ) / ( count - 1 );

			for ( let i = 0; i < count; i ++ ) {

				const wStart = i * step;
				const localS = MathUtils.clamp( ( s - wStart ) / span, 0, 1 );
				const localE = MathUtils.clamp( ( e - wStart ) / span, 0, 1 );
				group.paths[ i ].setTrim( localS, localE );
				localRanges[ i ] = Math.max( 0, localE - localS );

			}

		}

		for ( let f = 0; f < fillEntries.length; f ++ ) {

			const entry = fillEntries[ f ];
			const activeFrac = localRanges[ entry.pathIndex ] || 0;
			entry.activeFrac = activeFrac;
			entry.mesh.visible = activeFrac > EPS_TRIM;
			entry.mesh.material.opacity = entry.baseOpacity * activeFrac;

		}

		return group;

	};

	/**
	 * Updates the stroke color of every path in this icon.
	 *
	 * @param {Color|number|string} color - New color value.
	 * @return {Group} This icon group.
	 */
	group.setColor = function ( color ) {

		for ( let i = 0; i < group.paths.length; i ++ ) {

			group.paths[ i ].setColor( color );

		}

		return group;

	};

	/**
	 * Updates the opacity of every stroke and fill in this icon.
	 *
	 * @param {number} opacity - New opacity in `[0, 1]`.
	 * @return {Group} This icon group.
	 */
	group.setOpacity = function ( opacity ) {

		const clamped = MathUtils.clamp( Number.isFinite( opacity ) ? opacity : 1, 0, 1 );

		for ( let i = 0; i < group.paths.length; i ++ ) {

			group.paths[ i ].setOpacity( clamped );

		}

		for ( let f = 0; f < fillEntries.length; f ++ ) {

			const entry = fillEntries[ f ];
			entry.baseOpacity = clamped;
			entry.mesh.material.opacity = clamped * entry.activeFrac;

		}

		return group;

	};

	let disposed = false;

	/**
	 * Disposes all child `StrokePath2D` instances and optional fill meshes.
	 */
	group.dispose = function () {

		if ( disposed ) return;
		disposed = true;

		for ( let i = 0; i < group.paths.length; i ++ ) {

			group.paths[ i ].dispose();

		}

		for ( let i = 0; i < group.fills.length; i ++ ) {

			group.fills[ i ].geometry.dispose();
			group.fills[ i ].material.dispose();

		}

	};

	const initStart = ( typeof options.trimStart === 'number' && Number.isFinite( options.trimStart ) ) ? options.trimStart : 0;
	const initEnd = ( typeof options.trimEnd === 'number' && Number.isFinite( options.trimEnd ) ) ? options.trimEnd : 1;
	group.setTrim( initStart, initEnd );

	return group;

}

export {
	ARROW_STYLES,
	LINE_CAPS,
	parseSVGPathData,
	StrokePath2D,
	createArrow2D,
	createSVGIcon2D
};
