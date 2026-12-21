/**
 * General-purpose engine for projecting and playing 2D animations directly onto
 * curved or flat 3D objects (animated faces, robot visors, TV screens, magic runes,
 * comic FX overlays, holographic panels, and live `Stage2D` render targets).
 *
 * Pure core Three.js (`three`) — zero `three/webgpu` or `three/tsl` imports, running
 * identically in Browser (high-DPI `CanvasTexture` / `WebGLRenderTarget`) and headless
 * Node.js (deterministic pure-JS software Canvas2D rasterizer backed by `DataTexture`).
 *
 * @module Surface2DAnimation
 */

import {
	Box3,
	BufferGeometry,
	CanvasTexture,
	ClampToEdgeWrapping,
	Color,
	DataTexture,
	Float32BufferAttribute,
	FrontSide,
	LinearFilter,
	LinearMipmapLinearFilter,
	Matrix4,
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	Quaternion,
	RGBAFormat,
	SRGBColorSpace,
	Texture,
	UnsignedByteType,
	Vector3,
	WebGLRenderTarget
} from 'three';

const EPS = 1e-6;
const TWO_PI = Math.PI * 2;

const _box3 = /*@__PURE__*/ new Box3();
const _childBox3 = /*@__PURE__*/ new Box3();
const _size3 = /*@__PURE__*/ new Vector3();
const _center3 = /*@__PURE__*/ new Vector3();
const _v1 = /*@__PURE__*/ new Vector3();
const _mat4 = /*@__PURE__*/ new Matrix4();
const _invMat4 = /*@__PURE__*/ new Matrix4();
const _quat = /*@__PURE__*/ new Quaternion();
const _zAxis = /*@__PURE__*/ new Vector3( 0, 0, 1 );
const _targetAxis = /*@__PURE__*/ new Vector3();

/**
 * Supported 2D-onto-3D surface projection and material binding modes.
 *
 * @constant
 * @type {Readonly<{
 *   FLAT_PLANE: string,
 *   SPHERICAL_PATCH: string,
 *   CYLINDRICAL_PATCH: string,
 *   ELLIPSOIDAL_PATCH: string,
 *   MATERIAL_MAP: string,
 *   EMISSIVE_SCREEN: string
 * }>}
 */
const SURFACE_2D_PROJECTIONS = Object.freeze( {
	FLAT_PLANE: 'FLAT_PLANE',
	SPHERICAL_PATCH: 'SPHERICAL_PATCH',
	CYLINDRICAL_PATCH: 'CYLINDRICAL_PATCH',
	ELLIPSOIDAL_PATCH: 'ELLIPSOIDAL_PATCH',
	MATERIAL_MAP: 'MATERIAL_MAP',
	EMISSIVE_SCREEN: 'EMISSIVE_SCREEN'
} );

const _NAMED_COLORS = Object.freeze( {
	transparent: [ 0, 0, 0, 0 ],
	black: [ 0, 0, 0, 1 ],
	white: [ 255, 255, 255, 1 ],
	red: [ 255, 0, 0, 1 ],
	green: [ 0, 128, 0, 1 ],
	lime: [ 0, 255, 0, 1 ],
	blue: [ 0, 0, 255, 1 ],
	cyan: [ 0, 255, 255, 1 ],
	aqua: [ 0, 255, 255, 1 ],
	yellow: [ 255, 255, 0, 1 ],
	magenta: [ 255, 0, 255, 1 ],
	orange: [ 255, 165, 0, 1 ],
	pink: [ 255, 192, 203, 1 ],
	gray: [ 128, 128, 128, 1 ],
	grey: [ 128, 128, 128, 1 ]
} );

/**
 * Clamps a scalar to `[min, max]`.
 *
 * @private
 * @param {number} value - Input value.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( value, min, max ) {

	return value < min ? min : ( value > max ? max : value );

}

/**
 * Parses a CSS color string into `[ r, g, b, a ]` with RGB in `[0..255]` and A in `[0..1]`.
 *
 * @private
 * @param {string} cssColor - CSS color string.
 * @param {Array<number>} [out] - Optional reusable 4-element array.
 * @return {Array<number>} Parsed RGBA tuple.
 */
function _parseCssColor( cssColor, out = [ 0, 0, 0, 1 ] ) {

	if ( typeof cssColor !== 'string' ) {

		out[ 0 ] = 0;
		out[ 1 ] = 0;
		out[ 2 ] = 0;
		out[ 3 ] = 1;
		return out;

	}

	const s = cssColor.trim().toLowerCase();

	if ( Object.prototype.hasOwnProperty.call( _NAMED_COLORS, s ) ) {

		const c = _NAMED_COLORS[ s ];
		out[ 0 ] = c[ 0 ];
		out[ 1 ] = c[ 1 ];
		out[ 2 ] = c[ 2 ];
		out[ 3 ] = c[ 3 ];
		return out;

	}

	if ( s[ 0 ] === '#' ) {

		const hex = s.slice( 1 );

		if ( hex.length === 3 || hex.length === 4 ) {

			out[ 0 ] = parseInt( hex[ 0 ] + hex[ 0 ], 16 ) || 0;
			out[ 1 ] = parseInt( hex[ 1 ] + hex[ 1 ], 16 ) || 0;
			out[ 2 ] = parseInt( hex[ 2 ] + hex[ 2 ], 16 ) || 0;
			out[ 3 ] = hex.length === 4 ? ( parseInt( hex[ 3 ] + hex[ 3 ], 16 ) || 0 ) / 255 : 1;
			return out;

		}

		if ( hex.length === 6 || hex.length === 8 ) {

			out[ 0 ] = parseInt( hex.slice( 0, 2 ), 16 ) || 0;
			out[ 1 ] = parseInt( hex.slice( 2, 4 ), 16 ) || 0;
			out[ 2 ] = parseInt( hex.slice( 4, 6 ), 16 ) || 0;
			out[ 3 ] = hex.length === 8 ? ( parseInt( hex.slice( 6, 8 ), 16 ) || 0 ) / 255 : 1;
			return out;

		}

	}

	const match = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/.exec( s );

	if ( match ) {

		out[ 0 ] = _clamp( Math.round( parseFloat( match[ 1 ] ) ), 0, 255 );
		out[ 1 ] = _clamp( Math.round( parseFloat( match[ 2 ] ) ), 0, 255 );
		out[ 2 ] = _clamp( Math.round( parseFloat( match[ 3 ] ) ), 0, 255 );
		out[ 3 ] = match[ 4 ] !== undefined ? _clamp( parseFloat( match[ 4 ] ), 0, 1 ) : 1;
		return out;

	}

	out[ 0 ] = 0;
	out[ 1 ] = 0;
	out[ 2 ] = 0;
	out[ 3 ] = 1;
	return out;

}

/**
 * Pure-JS linear or radial gradient compatible with the Canvas2D `CanvasGradient` API
 * for headless Node.js rendering.
 *
 * @private
 */
class _HeadlessGradient {

	constructor( type, p0, p1, p2, p3, p4, p5 ) {

		this.isHeadlessGradient = true;
		this.type = type;
		this.p0 = p0;
		this.p1 = p1;
		this.p2 = p2;
		this.p3 = p3;
		this.p4 = p4 || 0;
		this.p5 = p5 || 0;
		this.stops = [];

	}

	addColorStop( offset, color ) {

		const rgba = _parseCssColor( color, [ 0, 0, 0, 1 ] );
		this.stops.push( { offset: _clamp( offset, 0, 1 ), r: rgba[ 0 ], g: rgba[ 1 ], b: rgba[ 2 ], a: rgba[ 3 ] } );
		this.stops.sort( ( a, b ) => a.offset - b.offset );

	}

	sampleAt( x, y, out ) {

		const stops = this.stops;

		if ( stops.length === 0 ) {

			out[ 0 ] = 0;
			out[ 1 ] = 0;
			out[ 2 ] = 0;
			out[ 3 ] = 0;
			return out;

		}

		let t = 0;

		if ( this.type === 'linear' ) {

			const dx = this.p2 - this.p0;
			const dy = this.p3 - this.p1;
			const lenSq = dx * dx + dy * dy;

			if ( lenSq > EPS ) {

				t = ( ( x - this.p0 ) * dx + ( y - this.p1 ) * dy ) / lenSq;

			}

		} else {

			const cx = this.p3;
			const cy = this.p4;
			const r0 = this.p2;
			const r1 = this.p5;
			const dist = Math.hypot( x - cx, y - cy );
			const dr = r1 - r0;
			t = Math.abs( dr ) > EPS ? ( dist - r0 ) / dr : ( dist <= r0 ? 0 : 1 );

		}

		t = _clamp( t, 0, 1 );

		if ( t <= stops[ 0 ].offset ) {

			const s = stops[ 0 ];
			out[ 0 ] = s.r;
			out[ 1 ] = s.g;
			out[ 2 ] = s.b;
			out[ 3 ] = s.a;
			return out;

		}

		const last = stops[ stops.length - 1 ];

		if ( t >= last.offset ) {

			out[ 0 ] = last.r;
			out[ 1 ] = last.g;
			out[ 2 ] = last.b;
			out[ 3 ] = last.a;
			return out;

		}

		for ( let i = 0; i < stops.length - 1; i ++ ) {

			const s0 = stops[ i ];
			const s1 = stops[ i + 1 ];

			if ( t >= s0.offset && t <= s1.offset ) {

				const span = s1.offset - s0.offset;
				const u = span > EPS ? ( t - s0.offset ) / span : 0;
				out[ 0 ] = s0.r + ( s1.r - s0.r ) * u;
				out[ 1 ] = s0.g + ( s1.g - s0.g ) * u;
				out[ 2 ] = s0.b + ( s1.b - s0.b ) * u;
				out[ 3 ] = s0.a + ( s1.a - s0.a ) * u;
				return out;

			}

		}

		out[ 0 ] = last.r;
		out[ 1 ] = last.g;
		out[ 2 ] = last.b;
		out[ 3 ] = last.a;
		return out;

	}

}

/**
 * Pure-JS deterministic Canvas2D software rasterizer used in headless Node.js
 * environments (when `typeof document === 'undefined'`) so procedural 2D animations
 * and 2D facial rigs write genuine RGBA pixels into a `Uint8Array` / `DataTexture`.
 *
 * @private
 */
class _HeadlessContext2D {

	constructor( width, height ) {

		this.width = width;
		this.height = height;
		this.data = new Uint8Array( width * height * 4 );
		this.canvas = { width, height, data: this.data, isHeadlessCanvas: true };

		this.fillStyle = '#000000';
		this.strokeStyle = '#000000';
		this.lineWidth = 1;
		this.lineCap = 'butt';
		this.lineJoin = 'miter';
		this.globalAlpha = 1;
		this.globalCompositeOperation = 'source-over';
		this.shadowColor = 'transparent';
		this.shadowBlur = 0;
		this.shadowOffsetX = 0;
		this.shadowOffsetY = 0;
		this.font = '16px sans-serif';
		this.textAlign = 'left';
		this.textBaseline = 'alphabetic';

		// 2D affine matrix [ a, b, c, d, e, f ]
		this._m = [ 1, 0, 0, 1, 0, 0 ];
		this._clipMask = null;
		this._stack = [];

		// Subpaths: array of { points: Array<number> (flat x,y), closed: boolean }
		this._subpaths = [];
		this._curSubpath = null;
		this._curX = 0;
		this._curY = 0;

		this._rgbaScratch = [ 0, 0, 0, 1 ];
		this._intersections = [];

	}

	_tx( x, y ) {

		const m = this._m;
		return m[ 0 ] * x + m[ 2 ] * y + m[ 4 ];

	}

	_ty( x, y ) {

		const m = this._m;
		return m[ 1 ] * x + m[ 3 ] * y + m[ 5 ];

	}

	_matrixScale() {

		const m = this._m;
		const sx = Math.hypot( m[ 0 ], m[ 1 ] );
		const sy = Math.hypot( m[ 2 ], m[ 3 ] );
		return ( sx + sy ) * 0.5;

	}

	_invTransform( sx, sy, out ) {

		const m = this._m;
		const det = m[ 0 ] * m[ 3 ] - m[ 1 ] * m[ 2 ];

		if ( Math.abs( det ) < 1e-12 ) {

			out[ 0 ] = sx;
			out[ 1 ] = sy;
			return;

		}

		const invDet = 1 / det;
		const dx = sx - m[ 4 ];
		const dy = sy - m[ 5 ];
		out[ 0 ] = ( m[ 3 ] * dx - m[ 2 ] * dy ) * invDet;
		out[ 1 ] = ( - m[ 1 ] * dx + m[ 0 ] * dy ) * invDet;

	}

	save() {

		this._stack.push( {
			fillStyle: this.fillStyle,
			strokeStyle: this.strokeStyle,
			lineWidth: this.lineWidth,
			lineCap: this.lineCap,
			lineJoin: this.lineJoin,
			globalAlpha: this.globalAlpha,
			globalCompositeOperation: this.globalCompositeOperation,
			shadowColor: this.shadowColor,
			shadowBlur: this.shadowBlur,
			shadowOffsetX: this.shadowOffsetX,
			shadowOffsetY: this.shadowOffsetY,
			font: this.font,
			textAlign: this.textAlign,
			textBaseline: this.textBaseline,
			m: this._m.slice(),
			clipMask: this._clipMask ? new Uint8Array( this._clipMask ) : null
		} );

	}

	restore() {

		if ( this._stack.length === 0 ) return;

		const s = this._stack.pop();
		this.fillStyle = s.fillStyle;
		this.strokeStyle = s.strokeStyle;
		this.lineWidth = s.lineWidth;
		this.lineCap = s.lineCap;
		this.lineJoin = s.lineJoin;
		this.globalAlpha = s.globalAlpha;
		this.globalCompositeOperation = s.globalCompositeOperation;
		this.shadowColor = s.shadowColor;
		this.shadowBlur = s.shadowBlur;
		this.shadowOffsetX = s.shadowOffsetX;
		this.shadowOffsetY = s.shadowOffsetY;
		this.font = s.font;
		this.textAlign = s.textAlign;
		this.textBaseline = s.textBaseline;
		this._m = s.m;
		this._clipMask = s.clipMask;

	}

	setTransform( a, b, c, d, e, f ) {

		this._m[ 0 ] = a;
		this._m[ 1 ] = b;
		this._m[ 2 ] = c;
		this._m[ 3 ] = d;
		this._m[ 4 ] = e;
		this._m[ 5 ] = f;

	}

	resetTransform() {

		this.setTransform( 1, 0, 0, 1, 0, 0 );

	}

	transform( a, b, c, d, e, f ) {

		const m = this._m;
		const m0 = m[ 0 ] * a + m[ 2 ] * b;
		const m1 = m[ 1 ] * a + m[ 3 ] * b;
		const m2 = m[ 0 ] * c + m[ 2 ] * d;
		const m3 = m[ 1 ] * c + m[ 3 ] * d;
		const m4 = m[ 0 ] * e + m[ 2 ] * f + m[ 4 ];
		const m5 = m[ 1 ] * e + m[ 3 ] * f + m[ 5 ];
		m[ 0 ] = m0;
		m[ 1 ] = m1;
		m[ 2 ] = m2;
		m[ 3 ] = m3;
		m[ 4 ] = m4;
		m[ 5 ] = m5;

	}

	translate( x, y ) {

		this.transform( 1, 0, 0, 1, x, y );

	}

	rotate( angle ) {

		const c = Math.cos( angle );
		const s = Math.sin( angle );
		this.transform( c, s, - s, c, 0, 0 );

	}

	scale( sx, sy ) {

		this.transform( sx, 0, 0, sy, 0, 0 );

	}

	createLinearGradient( x0, y0, x1, y1 ) {

		return new _HeadlessGradient( 'linear', x0, y0, x1, y1, 0, 0 );

	}

	createRadialGradient( x0, y0, r0, x1, y1, r1 ) {

		return new _HeadlessGradient( 'radial', x0, y0, r0, x1, y1, r1 );

	}

	clearRect( x, y, w, h ) {

		const m = this._m;

		if (
			m[ 0 ] === 1 && m[ 1 ] === 0 && m[ 2 ] === 0 && m[ 3 ] === 1 &&
			x <= 0 && y <= 0 && x + w >= this.width && y + h >= this.height &&
			this._clipMask === null
		) {

			this.data.fill( 0 );
			return;

		}

		const x0 = _clamp( Math.floor( Math.min( this._tx( x, y ), this._tx( x + w, y + h ) ) ), 0, this.width );
		const x1 = _clamp( Math.ceil( Math.max( this._tx( x, y ), this._tx( x + w, y + h ) ) ), 0, this.width );
		const y0 = _clamp( Math.floor( Math.min( this._ty( x, y ), this._ty( x + w, y + h ) ) ), 0, this.height );
		const y1 = _clamp( Math.ceil( Math.max( this._ty( x, y ), this._ty( x + w, y + h ) ) ), 0, this.height );

		const data = this.data;
		const width = this.width;
		const clip = this._clipMask;

		for ( let py = y0; py < y1; py ++ ) {

			const row = py * width;

			for ( let px = x0; px < x1; px ++ ) {

				if ( clip !== null && clip[ row + px ] === 0 ) continue;

				const idx = ( row + px ) * 4;
				data[ idx ] = 0;
				data[ idx + 1 ] = 0;
				data[ idx + 2 ] = 0;
				data[ idx + 3 ] = 0;

			}

		}

	}

	beginPath() {

		this._subpaths.length = 0;
		this._curSubpath = null;

	}

	closePath() {

		if ( this._curSubpath && this._curSubpath.points.length >= 4 ) {

			this._curSubpath.closed = true;
			this._curX = this._curSubpath.startLocalX;
			this._curY = this._curSubpath.startLocalY;

		}

	}

	moveTo( x, y ) {

		const sx = this._tx( x, y );
		const sy = this._ty( x, y );
		const sp = { points: [ sx, sy ], closed: false, startLocalX: x, startLocalY: y };
		this._subpaths.push( sp );
		this._curSubpath = sp;
		this._curX = x;
		this._curY = y;

	}

	lineTo( x, y ) {

		if ( ! this._curSubpath ) {

			this.moveTo( x, y );
			return;

		}

		this._curSubpath.points.push( this._tx( x, y ), this._ty( x, y ) );
		this._curX = x;
		this._curY = y;

	}

	quadraticCurveTo( cpx, cpy, x, y ) {

		if ( ! this._curSubpath ) this.moveTo( cpx, cpy );

		const x0 = this._curX;
		const y0 = this._curY;
		const steps = 12;

		for ( let i = 1; i <= steps; i ++ ) {

			const t = i / steps;
			const mt = 1 - t;
			const px = mt * mt * x0 + 2 * mt * t * cpx + t * t * x;
			const py = mt * mt * y0 + 2 * mt * t * cpy + t * t * y;
			this._curSubpath.points.push( this._tx( px, py ), this._ty( px, py ) );

		}

		this._curX = x;
		this._curY = y;

	}

	bezierCurveTo( cp1x, cp1y, cp2x, cp2y, x, y ) {

		if ( ! this._curSubpath ) this.moveTo( cp1x, cp1y );

		const x0 = this._curX;
		const y0 = this._curY;
		const steps = 14;

		for ( let i = 1; i <= steps; i ++ ) {

			const t = i / steps;
			const mt = 1 - t;
			const mt2 = mt * mt;
			const t2 = t * t;
			const px = mt2 * mt * x0 + 3 * mt2 * t * cp1x + 3 * mt * t2 * cp2x + t2 * t * x;
			const py = mt2 * mt * y0 + 3 * mt2 * t * cp1y + 3 * mt * t2 * cp2y + t2 * t * y;
			this._curSubpath.points.push( this._tx( px, py ), this._ty( px, py ) );

		}

		this._curX = x;
		this._curY = y;

	}

	arc( cx, cy, r, startAngle, endAngle, ccw = false ) {

		this.ellipse( cx, cy, r, r, 0, startAngle, endAngle, ccw );

	}

	ellipse( cx, cy, rx, ry, rotation = 0, startAngle = 0, endAngle = TWO_PI, ccw = false ) {

		if ( rx <= 0 || ry <= 0 ) return;

		let delta = endAngle - startAngle;

		if ( Math.abs( delta ) < EPS ) return;

		if ( ccw ) {

			if ( delta >= 0 ) delta = ( delta % TWO_PI ) - TWO_PI;

		} else {

			if ( delta <= 0 ) delta = ( delta % TWO_PI ) + TWO_PI;

		}

		if ( Math.abs( delta ) > TWO_PI ) {

			delta = ccw ? - TWO_PI : TWO_PI;

		}

		const steps = Math.max( 8, Math.ceil( Math.abs( delta ) * 6 ) );
		const cosR = Math.cos( rotation );
		const sinR = Math.sin( rotation );

		for ( let i = 0; i <= steps; i ++ ) {

			const a = startAngle + ( delta * i ) / steps;
			const lx = Math.cos( a ) * rx;
			const ly = Math.sin( a ) * ry;
			const px = cx + lx * cosR - ly * sinR;
			const py = cy + lx * sinR + ly * cosR;

			if ( i === 0 && ! this._curSubpath ) {

				this.moveTo( px, py );

			} else if ( i === 0 ) {

				this.lineTo( px, py );

			} else {

				this._curSubpath.points.push( this._tx( px, py ), this._ty( px, py ) );
				this._curX = px;
				this._curY = py;

			}

		}

	}

	rect( x, y, w, h ) {

		this.moveTo( x, y );
		this.lineTo( x + w, y );
		this.lineTo( x + w, y + h );
		this.lineTo( x, y + h );
		this.closePath();

	}

	roundRect( x, y, w, h, r = 0 ) {

		const rad = _clamp( typeof r === 'number' ? r : ( Array.isArray( r ) ? r[ 0 ] : 0 ), 0, Math.min( Math.abs( w ), Math.abs( h ) ) * 0.5 );
		this.moveTo( x + rad, y );
		this.lineTo( x + w - rad, y );
		this.quadraticCurveTo( x + w, y, x + w, y + rad );
		this.lineTo( x + w, y + h - rad );
		this.quadraticCurveTo( x + w, y + h, x + w - rad, y + h );
		this.lineTo( x + rad, y + h );
		this.quadraticCurveTo( x, y + h, x, y + h - rad );
		this.lineTo( x, y + rad );
		this.quadraticCurveTo( x, y, x + rad, y );
		this.closePath();

	}

	_blendPixel( px, py, sr, sg, sb, sa ) {

		if ( sa <= 0 ) return;

		const width = this.width;
		const row = py * width;

		if ( this._clipMask !== null && this._clipMask[ row + px ] === 0 ) return;

		const idx = ( row + px ) * 4;
		const data = this.data;

		if ( sa >= 0.999 ) {

			data[ idx ] = sr;
			data[ idx + 1 ] = sg;
			data[ idx + 2 ] = sb;
			data[ idx + 3 ] = 255;
			return;

		}

		const da = data[ idx + 3 ] / 255;
		const outA = sa + da * ( 1 - sa );

		if ( outA <= EPS ) return;

		const invOutA = 1 / outA;
		const wDst = da * ( 1 - sa );
		data[ idx ] = Math.round( ( sr * sa + data[ idx ] * wDst ) * invOutA );
		data[ idx + 1 ] = Math.round( ( sg * sa + data[ idx + 1 ] * wDst ) * invOutA );
		data[ idx + 2 ] = Math.round( ( sb * sa + data[ idx + 2 ] * wDst ) * invOutA );
		data[ idx + 3 ] = Math.round( outA * 255 );

	}

	_rasterizeSubpaths( style, writeClipMask = false, fillRule = 'nonzero' ) {

		const subpaths = this._subpaths;

		if ( subpaths.length === 0 ) return;

		let minY = this.height;
		let maxY = 0;

		for ( let s = 0; s < subpaths.length; s ++ ) {

			const pts = subpaths[ s ].points;

			for ( let i = 1; i < pts.length; i += 2 ) {

				const y = pts[ i ];
				if ( y < minY ) minY = y;
				if ( y > maxY ) maxY = y;

			}

		}

		const yStart = _clamp( Math.floor( minY ), 0, this.height - 1 );
		const yEnd = _clamp( Math.ceil( maxY ), 0, this.height - 1 );

		if ( yStart > yEnd ) return;

		const isGradient = Boolean( style && style.isHeadlessGradient );
		const solidRgba = this._rgbaScratch;

		if ( ! writeClipMask && ! isGradient ) {

			_parseCssColor( style, solidRgba );
			solidRgba[ 3 ] *= this.globalAlpha;
			if ( solidRgba[ 3 ] <= 0 ) return;

		}

		let nextMask = null;

		if ( writeClipMask ) {

			nextMask = new Uint8Array( this.width * this.height );

		}

		const width = this.width;
		const intersections = this._intersections;
		const localPt = [ 0, 0 ];
		const gradRgba = [ 0, 0, 0, 1 ];
		const evenOdd = fillRule === 'evenodd';

		for ( let py = yStart; py <= yEnd; py ++ ) {

			const scanY = py + 0.5;
			intersections.length = 0;

			for ( let s = 0; s < subpaths.length; s ++ ) {

				const pts = subpaths[ s ].points;
				const n = pts.length >> 1;

				if ( n < 3 ) continue;

				for ( let i = 0; i < n; i ++ ) {

					const j = ( i + 1 ) % n;
					const x0 = pts[ i * 2 ];
					const y0 = pts[ i * 2 + 1 ];
					const x1 = pts[ j * 2 ];
					const y1 = pts[ j * 2 + 1 ];

					if ( ( y0 <= scanY && y1 > scanY ) || ( y1 <= scanY && y0 > scanY ) ) {

						const t = ( scanY - y0 ) / ( y1 - y0 );
						const ix = x0 + t * ( x1 - x0 );
						const dir = y1 > y0 ? 1 : - 1;
						intersections.push( ix, dir );

					}

				}

			}

			if ( intersections.length < 4 ) continue;

			// Insertion sort pairs (ix, dir) by ix
			for ( let i = 2; i < intersections.length; i += 2 ) {

				const kx = intersections[ i ];
				const kd = intersections[ i + 1 ];
				let j = i - 2;

				while ( j >= 0 && intersections[ j ] > kx ) {

					intersections[ j + 2 ] = intersections[ j ];
					intersections[ j + 3 ] = intersections[ j + 1 ];
					j -= 2;

				}

				intersections[ j + 2 ] = kx;
				intersections[ j + 3 ] = kd;

			}

			let winding = 0;
			let parity = 0;

			for ( let i = 0; i < intersections.length - 2; i += 2 ) {

				winding += intersections[ i + 1 ];
				parity ^= 1;

				const inside = evenOdd ? ( parity === 1 ) : ( winding !== 0 );

				if ( ! inside ) continue;

				const x0 = _clamp( Math.ceil( intersections[ i ] - 0.5 ), 0, width - 1 );
				const x1 = _clamp( Math.floor( intersections[ i + 2 ] - 0.5 ), 0, width - 1 );

				if ( writeClipMask ) {

					const row = py * width;
					const oldMask = this._clipMask;

					for ( let px = x0; px <= x1; px ++ ) {

						if ( oldMask === null || oldMask[ row + px ] !== 0 ) {

							nextMask[ row + px ] = 1;

						}

					}

				} else if ( ! isGradient ) {

					for ( let px = x0; px <= x1; px ++ ) {

						this._blendPixel( px, py, solidRgba[ 0 ], solidRgba[ 1 ], solidRgba[ 2 ], solidRgba[ 3 ] );

					}

				} else {

					for ( let px = x0; px <= x1; px ++ ) {

						this._invTransform( px + 0.5, scanY, localPt );
						style.sampleAt( localPt[ 0 ], localPt[ 1 ], gradRgba );
						const a = gradRgba[ 3 ] * this.globalAlpha;
						if ( a > 0 ) {

							this._blendPixel( px, py, Math.round( gradRgba[ 0 ] ), Math.round( gradRgba[ 1 ] ), Math.round( gradRgba[ 2 ] ), a );

						}

					}

				}

			}

		}

		if ( writeClipMask ) {

			this._clipMask = nextMask;

		}

	}

	fill( fillRule = 'nonzero' ) {

		this._rasterizeSubpaths( this.fillStyle, false, fillRule );

	}

	clip( fillRule = 'nonzero' ) {

		this._rasterizeSubpaths( null, true, fillRule );

	}

	stroke() {

		const subpaths = this._subpaths;

		if ( subpaths.length === 0 ) return;

		const isGradient = Boolean( this.strokeStyle && this.strokeStyle.isHeadlessGradient );
		const solidRgba = this._rgbaScratch;

		if ( ! isGradient ) {

			_parseCssColor( this.strokeStyle, solidRgba );
			solidRgba[ 3 ] *= this.globalAlpha;
			if ( solidRgba[ 3 ] <= 0 ) return;

		}

		const halfW = Math.max( 0.65, this.lineWidth * this._matrixScale() * 0.5 );
		const halfWPlus = halfW + 0.75;
		const halfWPlusSq = halfWPlus * halfWPlus;
		const width = this.width;
		const height = this.height;
		const localPt = [ 0, 0 ];
		const gradRgba = [ 0, 0, 0, 1 ];

		for ( let s = 0; s < subpaths.length; s ++ ) {

			const sp = subpaths[ s ];
			const pts = sp.points;
			const n = pts.length >> 1;

			if ( n < 2 ) continue;

			const segCount = sp.closed ? n : n - 1;

			for ( let i = 0; i < segCount; i ++ ) {

				const j = ( i + 1 ) % n;
				const ax = pts[ i * 2 ];
				const ay = pts[ i * 2 + 1 ];
				const bx = pts[ j * 2 ];
				const by = pts[ j * 2 + 1 ];

				const dx = bx - ax;
				const dy = by - ay;
				const lenSq = dx * dx + dy * dy;

				const x0 = _clamp( Math.floor( Math.min( ax, bx ) - halfWPlus ), 0, width - 1 );
				const x1 = _clamp( Math.ceil( Math.max( ax, bx ) + halfWPlus ), 0, width - 1 );
				const y0 = _clamp( Math.floor( Math.min( ay, by ) - halfWPlus ), 0, height - 1 );
				const y1 = _clamp( Math.ceil( Math.max( ay, by ) + halfWPlus ), 0, height - 1 );

				for ( let py = y0; py <= y1; py ++ ) {

					const pcy = py + 0.5;

					for ( let px = x0; px <= x1; px ++ ) {

						const pcx = px + 0.5;
						let t = 0;

						if ( lenSq > EPS ) {

							t = _clamp( ( ( pcx - ax ) * dx + ( pcy - ay ) * dy ) / lenSq, 0, 1 );

						}

						const cx = ax + t * dx;
						const cy = ay + t * dy;
						const distSq = ( pcx - cx ) * ( pcx - cx ) + ( pcy - cy ) * ( pcy - cy );

						if ( distSq > halfWPlusSq ) continue;

						const dist = Math.sqrt( distSq );
						const cov = _clamp( halfW + 0.5 - dist, 0, 1 );

						if ( cov <= 0 ) continue;

						if ( ! isGradient ) {

							this._blendPixel( px, py, solidRgba[ 0 ], solidRgba[ 1 ], solidRgba[ 2 ], solidRgba[ 3 ] * cov );

						} else {

							this._invTransform( pcx, pcy, localPt );
							this.strokeStyle.sampleAt( localPt[ 0 ], localPt[ 1 ], gradRgba );
							const a = gradRgba[ 3 ] * this.globalAlpha * cov;
							if ( a > 0 ) {

								this._blendPixel( px, py, Math.round( gradRgba[ 0 ] ), Math.round( gradRgba[ 1 ] ), Math.round( gradRgba[ 2 ] ), a );

							}

						}

					}

				}

			}

		}

	}

	fillRect( x, y, w, h ) {

		const prev = this._subpaths;
		const prevCur = this._curSubpath;
		this._subpaths = [];
		this._curSubpath = null;
		this.rect( x, y, w, h );
		this.fill();
		this._subpaths = prev;
		this._curSubpath = prevCur;

	}

	strokeRect( x, y, w, h ) {

		const prev = this._subpaths;
		const prevCur = this._curSubpath;
		this._subpaths = [];
		this._curSubpath = null;
		this.rect( x, y, w, h );
		this.stroke();
		this._subpaths = prev;
		this._curSubpath = prevCur;

	}

	measureText( text ) {

		const str = String( text || '' );
		const m = /(\d+(?:\.\d+)?)px/.exec( this.font );
		const px = m ? parseFloat( m[ 1 ] ) : 16;
		return { width: str.length * px * 0.58 };

	}

	fillText( text, x, y ) {

		const str = String( text || '' );
		if ( str.length === 0 ) return;

		const m = /(\d+(?:\.\d+)?)px/.exec( this.font );
		const px = m ? parseFloat( m[ 1 ] ) : 16;
		const w = Math.max( 4, str.length * px * 0.54 );
		const h = Math.max( 4, px * 0.65 );
		let rx = x;

		if ( this.textAlign === 'center' ) rx = x - w * 0.5;
		else if ( this.textAlign === 'right' || this.textAlign === 'end' ) rx = x - w;

		let ry = y - h;
		if ( this.textBaseline === 'middle' ) ry = y - h * 0.5;
		else if ( this.textBaseline === 'top' || this.textBaseline === 'hanging' ) ry = y;

		this.fillRect( rx, ry, w, h );

	}

	strokeText( text, x, y ) {

		this.fillText( text, x, y );

	}

	drawImage( source, dx = 0, dy = 0, dw, dh ) {

		if ( ! source ) return;

		const srcData = source.data || ( source.image && source.image.data );
		const srcW = source.width || ( source.image && source.image.width ) || 0;
		const srcH = source.height || ( source.image && source.image.height ) || 0;

		if ( ! srcData || srcW <= 0 || srcH <= 0 ) return;

		const dstW = dw !== undefined ? dw : srcW;
		const dstH = dh !== undefined ? dh : srcH;

		const x0 = _clamp( Math.floor( this._tx( dx, dy ) ), 0, this.width - 1 );
		const x1 = _clamp( Math.ceil( this._tx( dx + dstW, dy + dstH ) ), 0, this.width - 1 );
		const y0 = _clamp( Math.floor( this._ty( dx, dy ) ), 0, this.height - 1 );
		const y1 = _clamp( Math.ceil( this._ty( dx + dstW, dy + dstH ) ), 0, this.height - 1 );

		const spanX = Math.max( 1, x1 - x0 );
		const spanY = Math.max( 1, y1 - y0 );

		for ( let py = y0; py < y1; py ++ ) {

			const sy = _clamp( Math.floor( ( ( py - y0 ) / spanY ) * srcH ), 0, srcH - 1 );

			for ( let px = x0; px < x1; px ++ ) {

				const sx = _clamp( Math.floor( ( ( px - x0 ) / spanX ) * srcW ), 0, srcW - 1 );
				const si = ( sy * srcW + sx ) * 4;
				const a = ( srcData[ si + 3 ] / 255 ) * this.globalAlpha;
				if ( a > 0 ) {

					this._blendPixel( px, py, srcData[ si ], srcData[ si + 1 ], srcData[ si + 2 ], a );

				}

			}

		}

	}

	getImageData( x = 0, y = 0, w = this.width, h = this.height ) {

		if ( x === 0 && y === 0 && w === this.width && h === this.height ) {

			return { width: w, height: h, data: new Uint8ClampedArray( this.data ) };

		}

		const out = new Uint8ClampedArray( w * h * 4 );

		for ( let py = 0; py < h; py ++ ) {

			const sy = y + py;
			if ( sy < 0 || sy >= this.height ) continue;

			for ( let px = 0; px < w; px ++ ) {

				const sx = x + px;
				if ( sx < 0 || sx >= this.width ) continue;

				const si = ( sy * this.width + sx ) * 4;
				const di = ( py * w + px ) * 4;
				out[ di ] = this.data[ si ];
				out[ di + 1 ] = this.data[ si + 1 ];
				out[ di + 2 ] = this.data[ si + 2 ];
				out[ di + 3 ] = this.data[ si + 3 ];

			}

		}

		return { width: w, height: h, data: out };

	}

}

/**
 * Generates clean UV-mapped 3D curved (or flat) patch geometry that conforms tightly to a
 * spherical, ellipsoidal, cylindrical, or planar 3D surface with a tiny outward normal offset
 * to eliminate z-fighting.
 *
 * The patch faces `+Z` by default (`+X` right, `+Y` up) with distortion-minimized conformal
 * UVs in `[0..1]` and unit-length outward vertex normals.
 *
 * @param {Object} [options={}] - Patch geometry parameters.
 * @param {string} [options.projection='SPHERICAL_PATCH'] - Projection from {@link SURFACE_2D_PROJECTIONS} (`SPHERICAL_PATCH`, `ELLIPSOIDAL_PATCH`, `CYLINDRICAL_PATCH`, `FLAT_PLANE`).
 * @param {number} [options.radius=0.15] - Uniform surface radius in meters (fallback for `radiusX`/`radiusY`/`radiusZ`).
 * @param {number} [options.radiusX] - Ellipsoid/cylinder horizontal X radius in meters.
 * @param {number} [options.radiusY] - Ellipsoid/vertical Y radius in meters.
 * @param {number} [options.radiusZ] - Ellipsoid/cylinder forward Z radius in meters.
 * @param {number} [options.arcHorizontal=1.15] - Horizontal angular span in radians.
 * @param {number} [options.arcVertical=0.95] - Vertical angular span in radians.
 * @param {number} [options.width] - Explicit width in meters for `FLAT_PLANE`.
 * @param {number} [options.height] - Explicit height in meters for `FLAT_PLANE` or `CYLINDRICAL_PATCH`.
 * @param {number} [options.surfaceOffset=0.004] - Outward normal offset in meters to prevent z-fighting.
 * @param {number} [options.segmentsX=24] - Horizontal grid tessellation segments.
 * @param {number} [options.segmentsY=18] - Vertical grid tessellation segments.
 * @return {BufferGeometry} Conformal UV-mapped `BufferGeometry`.
 */
function createConformalSurfaceGeometry( options = {} ) {

	const projection = options.projection ?? options.type ?? SURFACE_2D_PROJECTIONS.SPHERICAL_PATCH;
	const baseRadius = ( typeof options.radius === 'number' && Number.isFinite( options.radius ) && options.radius > 0 )
		? options.radius
		: 0.15;

	const rx = ( typeof options.radiusX === 'number' && Number.isFinite( options.radiusX ) && options.radiusX > 0 )
		? options.radiusX
		: baseRadius;
	const ry = ( typeof options.radiusY === 'number' && Number.isFinite( options.radiusY ) && options.radiusY > 0 )
		? options.radiusY
		: baseRadius;
	const rz = ( typeof options.radiusZ === 'number' && Number.isFinite( options.radiusZ ) && options.radiusZ > 0 )
		? options.radiusZ
		: baseRadius;

	const arcH = ( typeof options.arcHorizontal === 'number' && Number.isFinite( options.arcHorizontal ) && options.arcHorizontal > 0 )
		? options.arcHorizontal
		: 1.15;
	const arcV = ( typeof options.arcVertical === 'number' && Number.isFinite( options.arcVertical ) && options.arcVertical > 0 )
		? options.arcVertical
		: 0.95;

	const surfaceOffset = ( typeof options.surfaceOffset === 'number' && Number.isFinite( options.surfaceOffset ) )
		? options.surfaceOffset
		: 0.004;

	const segX = Math.max( 1, Math.round( options.segmentsX ?? 24 ) );
	const segY = Math.max( 1, Math.round( options.segmentsY ?? 18 ) );

	const planeW = ( typeof options.width === 'number' && options.width > 0 ) ? options.width : rx * arcH;
	const planeH = ( typeof options.height === 'number' && options.height > 0 ) ? options.height : ry * arcV;

	const cols = segX + 1;
	const rows = segY + 1;
	const vertexCount = cols * rows;

	const positions = new Float32Array( vertexCount * 3 );
	const normals = new Float32Array( vertexCount * 3 );
	const uvs = new Float32Array( vertexCount * 2 );

	let pIdx = 0;
	let uvIdx = 0;

	for ( let iy = 0; iy < rows; iy ++ ) {

		const v = iy / segY;
		const phi = ( v - 0.5 ) * arcV;
		const cosPhi = Math.cos( phi );
		const sinPhi = Math.sin( phi );

		for ( let ix = 0; ix < cols; ix ++ ) {

			const u = ix / segX;
			const theta = ( u - 0.5 ) * arcH;
			const sinTheta = Math.sin( theta );
			const cosTheta = Math.cos( theta );

			let x = 0;
			let y = 0;
			let z = 0;
			let nx = 0;
			let ny = 0;
			let nz = 1;

			if ( projection === SURFACE_2D_PROJECTIONS.FLAT_PLANE ) {

				x = ( u - 0.5 ) * planeW;
				y = ( v - 0.5 ) * planeH;
				z = surfaceOffset;
				nx = 0;
				ny = 0;
				nz = 1;

			} else if ( projection === SURFACE_2D_PROJECTIONS.CYLINDRICAL_PATCH ) {

				const px = rx * sinTheta;
				const py = ( v - 0.5 ) * planeH;
				const pz = rz * cosTheta;

				const gx = sinTheta / rx;
				const gz = cosTheta / rz;
				const gLen = Math.hypot( gx, gz ) || 1;
				nx = gx / gLen;
				ny = 0;
				nz = gz / gLen;

				x = px + nx * surfaceOffset;
				y = py;
				z = pz + nz * surfaceOffset;

			} else if ( projection === SURFACE_2D_PROJECTIONS.ELLIPSOIDAL_PATCH ) {

				const sx = cosPhi * sinTheta;
				const sy = sinPhi;
				const sz = cosPhi * cosTheta;

				const px = rx * sx;
				const py = ry * sy;
				const pz = rz * sz;

				const gx = sx / rx;
				const gy = sy / ry;
				const gz = sz / rz;
				const gLen = Math.hypot( gx, gy, gz ) || 1;
				nx = gx / gLen;
				ny = gy / gLen;
				nz = gz / gLen;

				x = px + nx * surfaceOffset;
				y = py + ny * surfaceOffset;
				z = pz + nz * surfaceOffset;

			} else {

				// SPHERICAL_PATCH (default)
				nx = cosPhi * sinTheta;
				ny = sinPhi;
				nz = cosPhi * cosTheta;

				const rOut = baseRadius + surfaceOffset;
				x = rOut * nx;
				y = rOut * ny;
				z = rOut * nz;

			}

			positions[ pIdx ] = x;
			positions[ pIdx + 1 ] = y;
			positions[ pIdx + 2 ] = z;

			normals[ pIdx ] = nx;
			normals[ pIdx + 1 ] = ny;
			normals[ pIdx + 2 ] = nz;

			uvs[ uvIdx ] = u;
			uvs[ uvIdx + 1 ] = v;

			pIdx += 3;
			uvIdx += 2;

		}

	}

	const indices = [];

	for ( let iy = 0; iy < segY; iy ++ ) {

		for ( let ix = 0; ix < segX; ix ++ ) {

			const a = iy * cols + ix;
			const b = iy * cols + ( ix + 1 );
			const c = ( iy + 1 ) * cols + ix;
			const d = ( iy + 1 ) * cols + ( ix + 1 );

			indices.push( a, b, d );
			indices.push( a, d, c );

		}

	}

	const geometry = new BufferGeometry();
	geometry.setIndex( indices );
	geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
	geometry.setAttribute( 'normal', new Float32BufferAttribute( normals, 3 ) );
	geometry.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
	geometry.computeBoundingBox();
	geometry.computeBoundingSphere();

	geometry.userData.surface2D = {
		projection,
		radius: baseRadius,
		radiusX: rx,
		radiusY: ry,
		radiusZ: rz,
		arcHorizontal: arcH,
		arcVertical: arcV,
		surfaceOffset,
		segmentsX: segX,
		segmentsY: segY
	};

	return geometry;

}

/**
 * Resolves an axis specifier (`'+z'`, `'-z'`, `'+x'`, `'-x'`, `'+y'`, `'-y'`, or `Vector3`)
 * into a unit vector written into `out`.
 *
 * @private
 * @param {(string|Vector3|Array<number>)} axis - Axis specification.
 * @param {Vector3} out - Target vector.
 * @return {Vector3} Unit axis vector.
 */
function _resolveAxisVector( axis, out ) {

	if ( axis && axis.isVector3 ) {

		out.copy( axis );
		if ( out.lengthSq() > EPS ) out.normalize();
		else out.set( 0, 0, 1 );
		return out;

	}

	if ( Array.isArray( axis ) && axis.length >= 3 ) {

		out.set( axis[ 0 ], axis[ 1 ], axis[ 2 ] );
		if ( out.lengthSq() > EPS ) out.normalize();
		else out.set( 0, 0, 1 );
		return out;

	}

	switch ( String( axis || '+z' ).toLowerCase() ) {

		case '-z':
			return out.set( 0, 0, - 1 );
		case '+x':
		case 'x':
			return out.set( 1, 0, 0 );
		case '-x':
			return out.set( - 1, 0, 0 );
		case '+y':
		case 'y':
			return out.set( 0, 1, 0 );
		case '-y':
			return out.set( 0, - 1, 0 );
		default:
			return out.set( 0, 0, 1 );

	}

}

/**
 * Computes the local-space bounding box of `targetObject` (or an explicit sub-mesh inside it),
 * safely handling both standalone `Mesh` instances and composite `Group`/`Bone` hierarchies.
 *
 * @private
 * @param {Object3D} targetObject - Object to measure in its own local frame.
 * @param {?Object3D} [measureTarget=null] - Optional preferred child mesh (e.g. cranium).
 * @param {Box3} outBox - Output local bounding box.
 * @return {Box3} Populated local `Box3`.
 */
function _computeLocalBounds( targetObject, measureTarget, outBox ) {

	outBox.makeEmpty();

	if ( measureTarget && measureTarget.isMesh && measureTarget.geometry ) {

		if ( ! measureTarget.geometry.boundingBox ) measureTarget.geometry.computeBoundingBox();

		if ( measureTarget === targetObject ) {

			outBox.copy( measureTarget.geometry.boundingBox );
			return outBox;

		}

		targetObject.updateWorldMatrix( true, true );
		_invMat4.copy( targetObject.matrixWorld ).invert();
		_mat4.multiplyMatrices( _invMat4, measureTarget.matrixWorld );
		outBox.copy( measureTarget.geometry.boundingBox ).applyMatrix4( _mat4 );
		return outBox;

	}

	if ( targetObject.isMesh && targetObject.geometry ) {

		if ( ! targetObject.geometry.boundingBox ) targetObject.geometry.computeBoundingBox();
		outBox.copy( targetObject.geometry.boundingBox );
		return outBox;

	}

	targetObject.updateWorldMatrix( true, true );
	_invMat4.copy( targetObject.matrixWorld ).invert();

	targetObject.traverse( ( child ) => {

		if ( ! child.isMesh || ! child.geometry || ! child.visible ) return;
		if ( child.userData && child.userData.isSurface2DPatch ) return;

		if ( ! child.geometry.boundingBox ) child.geometry.computeBoundingBox();
		_mat4.multiplyMatrices( _invMat4, child.matrixWorld );
		_childBox3.copy( child.geometry.boundingBox ).applyMatrix4( _mat4 );
		outBox.union( _childBox3 );

	} );

	if ( outBox.isEmpty() ) {

		outBox.min.set( - 0.15, - 0.15, - 0.15 );
		outBox.max.set( 0.15, 0.15, 0.15 );

	}

	return outBox;

}

/**
 * General-purpose 2D-on-3D animation controller supporting 4 source modes:
 * 1. Procedural Canvas2D vector callback (`draw( ctx, timeSeconds, state )`)
 * 2. Sprite-sheet / flipbook UV atlas stepping (`flipbook: { image/texture, cols, rows, frameCount, fps, loop }`)
 * 3. Live `Stage2D` scene render-target attachment (`stage2D` + `renderStage( renderer, timeSeconds )`)
 * 4. Keyframed 2D frame sequence (`frames: [ ... ]`)
 *
 * Includes stepped-FPS quantization (e.g. 12fps Spider-Verse / LEGO stop-motion charm),
 * dirty-frame caching, pure-time deterministic `evaluate( timeSeconds )`, emissive glow
 * mode, automatic conformal mesh attachment, and clean headless Node.js pixel rasterization.
 *
 * @three_import import { Surface2DAnimation, SURFACE_2D_PROJECTIONS, createConformalSurfaceGeometry } from 'three/addons/2d/Surface2DAnimation.js';
 */
class Surface2DAnimation {

	/**
	 * Constructs a new `Surface2DAnimation`.
	 *
	 * @param {Object} [options={}] - Surface animation configuration.
	 * @param {number} [options.width=512] - Canvas / render-target width in pixels.
	 * @param {number} [options.height=512] - Canvas / render-target height in pixels.
	 * @param {number} [options.pixelRatio=1] - Optional HiDPI scale multiplier for browser canvas mode.
	 * @param {number} [options.fps=0] - Stepped frame rate (`> 0` quantizes time e.g. `12` fps; `0` = continuous).
	 * @param {boolean} [options.autoClear=true] - Clears the 2D canvas before each procedural/sequence draw.
	 * @param {boolean} [options.emissive=false] - Enables emissive glow mode on attached patch/screen materials.
	 * @param {number} [options.emissiveIntensity=1.25] - Emissive intensity when `emissive` is enabled.
	 * @param {(Color|number|string)} [options.emissiveColor=0xffffff] - Emissive tint color.
	 * @param {boolean} [options.unlit=false] - Uses `MeshBasicMaterial` instead of `MeshStandardMaterial` when `true`.
	 * @param {number} [options.anisotropy=4] - Anisotropic filtering level on generated textures.
	 * @param {boolean} [options.mipmaps=true] - Enables mipmaps on canvas textures.
	 * @param {?Function} [options.draw=null] - Procedural Canvas2D draw callback `( ctx, timeSeconds, state ) => void`.
	 * @param {?Object} [options.flipbook=null] - Sprite-sheet config `{ image, texture, cols, rows, frameCount, fps, loop, startFrame, frameOrder }`.
	 * @param {?Object} [options.stage2D=null] - Live `Stage2D` instance for `renderTarget` mode.
	 * @param {?WebGLRenderTarget} [options.renderTarget=null] - Optional caller-owned `WebGLRenderTarget` for `stage2D` mode.
	 * @param {?Function} [options.onStageEvaluate=null] - Optional hook `( stage2D, quantizedTime, state ) => void` invoked before rendering `stage2D`.
	 * @param {?Array<any>} [options.frames=null] - Keyframed 2D frame sequence (functions, `{ time, draw, image, data }` objects, or image sources).
	 * @param {boolean} [options.loop=true] - Whether flipbook / frame sequences loop cleanly.
	 * @param {Object} [options.userState={}] - Custom mutable state forwarded to draw callbacks via `state.userState`.
	 */
	constructor( options = {} ) {

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isSurface2DAnimation = true;

		/**
		 * Logical canvas / render-target width in pixels.
		 *
		 * @type {number}
		 * @default 512
		 */
		this.width = Math.max( 2, Math.round( options.width ?? 512 ) );

		/**
		 * Logical canvas / render-target height in pixels.
		 *
		 * @type {number}
		 * @default 512
		 */
		this.height = Math.max( 2, Math.round( options.height ?? 512 ) );

		/**
		 * Browser HiDPI pixel ratio multiplier.
		 *
		 * @type {number}
		 * @default 1
		 */
		this.pixelRatio = Math.max( 1, options.pixelRatio ?? 1 );

		/**
		 * Stepped frame-rate quantization (`> 0` steps frames e.g. `12` fps; `0` = continuous).
		 *
		 * @type {number}
		 * @default 0
		 */
		this.fps = ( typeof options.fps === 'number' && Number.isFinite( options.fps ) && options.fps > 0 )
			? options.fps
			: 0;

		/**
		 * Clears the 2D drawing buffer prior to each draw pass.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.autoClear = options.autoClear !== false;

		/**
		 * Enables emissive glow output (`emissiveMap`) for screens, OLED faces, and holograms.
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.emissive = Boolean( options.emissive );

		/**
		 * Emissive intensity used when `emissive` is enabled.
		 *
		 * @type {number}
		 * @default 1.25
		 */
		this.emissiveIntensity = options.emissiveIntensity ?? 1.25;

		/**
		 * Emissive color tint.
		 *
		 * @type {Color}
		 */
		this.emissiveColor = options.emissiveColor !== undefined
			? ( options.emissiveColor.isColor ? options.emissiveColor.clone() : new Color( options.emissiveColor ) )
			: new Color( 0xffffff );

		/**
		 * Uses unlit `MeshBasicMaterial` when `true`, or PBR `MeshStandardMaterial` when `false`.
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.unlit = Boolean( options.unlit );

		/**
		 * Texture anisotropy level.
		 *
		 * @type {number}
		 * @default 4
		 */
		this.anisotropy = Math.max( 1, options.anisotropy ?? 4 );

		/**
		 * Enables mipmap generation on procedural/canvas textures.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.mipmaps = options.mipmaps !== false;

		/**
		 * Loop flag for flipbook and frame sequence modes.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.loop = options.loop !== false;

		/**
		 * Active animation source mode (`'procedural' | 'flipbook' | 'stage2d' | 'sequence'`).
		 *
		 * @type {string}
		 */
		this.mode = 'procedural';

		/**
		 * Underlying Three.js `Texture` driven by this surface animation.
		 *
		 * @type {Texture}
		 */
		this.texture = null;

		/**
		 * Optional HTML canvas or headless canvas object backing procedural/sequence modes.
		 *
		 * @type {?Object}
		 */
		this.canvas = null;

		/**
		 * 2D drawing context (`CanvasRenderingContext2D` in browsers, pure-JS rasterizer in Node).
		 *
		 * @type {?Object}
		 */
		this.context = null;

		/**
		 * Direct RGBA pixel buffer (`Uint8Array`) in headless Node mode (`null` in browser unless queried via `getPixelBuffer()`).
		 *
		 * @type {?Uint8Array}
		 */
		this.pixelBuffer = null;

		/**
		 * Associated `Stage2D` instance when running in `'stage2d'` mode.
		 *
		 * @type {?Object}
		 */
		this.stage2D = options.stage2D ?? options.stage ?? null;

		/**
		 * Associated `WebGLRenderTarget` when running in `'stage2d'` mode.
		 *
		 * @type {?WebGLRenderTarget}
		 */
		this.renderTarget = null;

		/**
		 * Number of actual redraw / frame-update executions performed (excluding cache hits).
		 *
		 * @type {number}
		 */
		this.drawCount = 0;

		/**
		 * Number of `evaluate()` calls served directly from dirty-frame cache without redrawing.
		 *
		 * @type {number}
		 */
		this.cacheHits = 0;

		/**
		 * Most recently evaluated frame index (quantized frame or sprite/sequence index).
		 *
		 * @type {number}
		 */
		this.currentFrame = - 1;

		/**
		 * Most recently evaluated timeline timestamp in seconds.
		 *
		 * @type {number}
		 */
		this.currentTime = 0;

		this._drawCallback = typeof options.draw === 'function' ? options.draw : null;
		this._onStageEvaluate = typeof options.onStageEvaluate === 'function' ? options.onStageEvaluate : null;
		this._flipbook = null;
		this._frames = null;
		this._framesHasTimestamps = false;
		this._manualFrame = null;
		this._renderer = options.renderer ?? null;

		this._ownsTexture = false;
		this._ownsRenderTarget = false;
		this._dirty = true;
		this._lastFrameKey = null;
		this._disposed = false;

		this._attachedPatches = [];
		this._boundMaterials = [];

		this._evalState = {
			time: 0,
			quantizedTime: 0,
			frameIndex: 0,
			width: this.width,
			height: this.height,
			fps: this.fps,
			progress: 0,
			userState: options.userState || {}
		};

		// Initialize selected source mode
		if ( options.flipbook ) {

			this._initFlipbookMode( options.flipbook );

		} else if ( this.stage2D ) {

			this._initStage2DMode( options.renderTarget ?? null );

		} else if ( Array.isArray( options.frames ) && options.frames.length > 0 ) {

			this._initSequenceMode( options.frames );

		} else {

			this.mode = 'procedural';
			this._initCanvasSurface();

		}

	}

	_initCanvasSurface() {

		const hasDom = typeof document !== 'undefined' && typeof document.createElement === 'function';

		if ( hasDom ) {

			const canvas = document.createElement( 'canvas' );
			canvas.width = Math.round( this.width * this.pixelRatio );
			canvas.height = Math.round( this.height * this.pixelRatio );
			const ctx = canvas.getContext( '2d' );

			if ( ctx ) {

				this.canvas = canvas;
				this.context = ctx;
				this.pixelBuffer = null;

				const tex = new CanvasTexture( canvas );
				tex.colorSpace = SRGBColorSpace;
				tex.wrapS = ClampToEdgeWrapping;
				tex.wrapT = ClampToEdgeWrapping;
				tex.magFilter = LinearFilter;
				tex.minFilter = this.mipmaps ? LinearMipmapLinearFilter : LinearFilter;
				tex.generateMipmaps = this.mipmaps;
				tex.anisotropy = this.anisotropy;
				tex.needsUpdate = true;

				this.texture = tex;
				this._ownsTexture = true;
				return;

			}

		}

		// Headless Node.js deterministic pure-JS software Canvas2D + DataTexture fallback
		const ctx = new _HeadlessContext2D( this.width, this.height );
		this.canvas = ctx.canvas;
		this.context = ctx;
		this.pixelBuffer = ctx.data;

		const tex = new DataTexture( ctx.data, this.width, this.height, RGBAFormat, UnsignedByteType );
		tex.colorSpace = SRGBColorSpace;
		tex.wrapS = ClampToEdgeWrapping;
		tex.wrapT = ClampToEdgeWrapping;
		tex.flipY = true;
		tex.magFilter = LinearFilter;
		tex.minFilter = this.mipmaps ? LinearMipmapLinearFilter : LinearFilter;
		tex.generateMipmaps = this.mipmaps;
		tex.anisotropy = this.anisotropy;
		tex.needsUpdate = true;

		this.texture = tex;
		this._ownsTexture = true;

	}

	_initFlipbookMode( cfg ) {

		this.mode = 'flipbook';

		const cols = Math.max( 1, Math.round( cfg.cols ?? 1 ) );
		const rows = Math.max( 1, Math.round( cfg.rows ?? 1 ) );
		const totalCells = cols * rows;
		const frameCount = _clamp( Math.round( cfg.frameCount ?? totalCells ), 1, totalCells );
		const fps = ( typeof cfg.fps === 'number' && cfg.fps > 0 ) ? cfg.fps : ( this.fps > 0 ? this.fps : 12 );
		const loop = cfg.loop !== undefined ? Boolean( cfg.loop ) : this.loop;
		const startFrame = Math.max( 0, Math.round( cfg.startFrame ?? 0 ) );
		const frameOrder = Array.isArray( cfg.frameOrder ) && cfg.frameOrder.length > 0
			? cfg.frameOrder.slice()
			: null;

		this.fps = fps;
		this.loop = loop;

		this._flipbook = {
			cols,
			rows,
			frameCount,
			fps,
			loop,
			startFrame,
			frameOrder
		};

		if ( cfg.texture && cfg.texture.isTexture ) {

			this.texture = cfg.texture;
			this._ownsTexture = false;

		} else if ( cfg.image ) {

			const tex = new Texture( cfg.image );
			tex.colorSpace = SRGBColorSpace;
			tex.needsUpdate = true;
			this.texture = tex;
			this._ownsTexture = true;

		} else {

			// Deterministic RGBA DataTexture atlas fallback for headless testing without external image
			const w = Math.max( cols * 4, 16 );
			const h = Math.max( rows * 4, 16 );
			const data = new Uint8Array( w * h * 4 );
			data.fill( 255 );
			const tex = new DataTexture( data, w, h, RGBAFormat, UnsignedByteType );
			tex.colorSpace = SRGBColorSpace;
			tex.flipY = true;
			tex.needsUpdate = true;
			this.pixelBuffer = data;
			this.texture = tex;
			this._ownsTexture = true;

		}

		this.texture.wrapS = ClampToEdgeWrapping;
		this.texture.wrapT = ClampToEdgeWrapping;
		this.texture.repeat.set( 1 / cols, 1 / rows );
		this.texture.anisotropy = this.anisotropy;
		this._applyFlipbookUV( startFrame % frameCount );

	}

	_initStage2DMode( externalRenderTarget ) {

		this.mode = 'stage2d';

		if ( externalRenderTarget && externalRenderTarget.isWebGLRenderTarget ) {

			this.renderTarget = externalRenderTarget;
			this._ownsRenderTarget = false;

		} else {

			this.renderTarget = new WebGLRenderTarget( this.width, this.height, {
				format: RGBAFormat,
				type: UnsignedByteType,
				minFilter: LinearFilter,
				magFilter: LinearFilter,
				generateMipmaps: false
			} );
			this.renderTarget.texture.colorSpace = SRGBColorSpace;
			this._ownsRenderTarget = true;

		}

		this.texture = this.renderTarget.texture;
		this._ownsTexture = false;

	}

	_initSequenceMode( rawFrames ) {

		this.mode = 'sequence';
		this._initCanvasSurface();

		const normalized = [];
		let hasTimestamps = false;

		for ( let i = 0; i < rawFrames.length; i ++ ) {

			const item = rawFrames[ i ];

			if ( typeof item === 'function' ) {

				normalized.push( { index: i, time: null, draw: item, image: null, label: null } );

			} else if ( item && typeof item === 'object' ) {

				const hasTime = typeof item.time === 'number' && Number.isFinite( item.time );
				if ( hasTime ) hasTimestamps = true;

				normalized.push( {
					index: i,
					time: hasTime ? item.time : null,
					draw: typeof item.draw === 'function' ? item.draw : null,
					image: item.image || ( item.data ? item : null ),
					label: item.label ?? null
				} );

			}

		}

		if ( hasTimestamps ) {

			normalized.sort( ( a, b ) => ( a.time ?? 0 ) - ( b.time ?? 0 ) );

		} else if ( this.fps <= 0 ) {

			this.fps = 12;

		}

		this._frames = normalized;
		this._framesHasTimestamps = hasTimestamps;

	}

	/**
	 * Updates the procedural draw callback and invalidates the frame cache.
	 *
	 * @param {Function} drawFn - Procedural Canvas2D draw callback `( ctx, timeSeconds, state ) => void`.
	 * @return {Surface2DAnimation} A reference to this surface animation.
	 */
	setDrawCallback( drawFn ) {

		this._drawCallback = typeof drawFn === 'function' ? drawFn : null;
		this.markDirty();
		return this;

	}

	/**
	 * Associates a default Three.js renderer used automatically during `evaluate()` in `'stage2d'` mode.
	 *
	 * @param {?Object} renderer - Three.js `WebGLRenderer` (or compatible renderer object).
	 * @return {Surface2DAnimation} A reference to this surface animation.
	 */
	setRenderer( renderer ) {

		this._renderer = renderer ?? null;
		return this;

	}

	/**
	 * Forces the next `evaluate()` call to redraw even if the quantized frame index is unchanged.
	 *
	 * @return {Surface2DAnimation} A reference to this surface animation.
	 */
	markDirty() {

		this._dirty = true;
		return this;

	}

	/**
	 * Locks or sets an explicit frame index for `'flipbook'` or `'sequence'` mode.
	 * Pass `null` to return to automatic time-driven playback.
	 *
	 * @param {?number} frameIndex - Explicit frame index, or `null` for automatic time evaluation.
	 * @return {Surface2DAnimation} A reference to this surface animation.
	 */
	setFrame( frameIndex ) {

		this._manualFrame = ( typeof frameIndex === 'number' && Number.isFinite( frameIndex ) )
			? Math.floor( frameIndex )
			: null;
		this.markDirty();
		return this;

	}

	_applyFlipbookUV( cellIndex ) {

		const fb = this._flipbook;
		const safeCell = ( ( cellIndex % fb.frameCount ) + fb.frameCount ) % fb.frameCount;
		const col = safeCell % fb.cols;
		const row = Math.floor( safeCell / fb.cols );

		const uOffset = col / fb.cols;
		const vOffset = 1 - ( row + 1 ) / fb.rows;

		this.texture.repeat.set( 1 / fb.cols, 1 / fb.rows );
		this.texture.offset.set( uOffset, vOffset );
		this.currentFrame = safeCell;

		return safeCell;

	}

	_resolveFrameIndexFromTime( timeSeconds, count, fps, loop ) {

		if ( count <= 0 ) return 0;

		const raw = Math.floor( timeSeconds * fps + 1e-9 );

		if ( loop ) {

			return ( ( raw % count ) + count ) % count;

		}

		return _clamp( raw, 0, count - 1 );

	}

	_prepareCanvasContext() {

		const ctx = this.context;

		if ( ! ctx ) return null;

		const scale = this.pixelBuffer ? 1 : this.pixelRatio;
		ctx.setTransform( 1, 0, 0, 1, 0, 0 );

		if ( this.autoClear ) {

			ctx.clearRect( 0, 0, this.canvas.width, this.canvas.height );

		}

		ctx.setTransform( scale, 0, 0, scale, 0, 0 );
		ctx.globalAlpha = 1;
		return ctx;

	}

	/**
	 * Renders the attached `Stage2D` scene into `this.renderTarget` at `timeSeconds`
	 * using the provided Three.js renderer while preserving the renderer's active render target.
	 *
	 * @param {Object} renderer - Three.js renderer supporting `getRenderTarget`, `setRenderTarget`, and `render`.
	 * @param {number} [timeSeconds=this.currentTime] - Timeline timestamp in seconds.
	 * @return {boolean} `true` if the stage was evaluated and rendered.
	 */
	renderStage( renderer, timeSeconds = this.currentTime ) {

		if ( this.mode !== 'stage2d' || ! this.stage2D || ! this.renderTarget || ! renderer ) {

			return false;

		}

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const qTime = this.fps > 0 ? Math.floor( t * this.fps + 1e-9 ) / this.fps : t;

		this.stage2D.evaluate( qTime );

		if ( this._onStageEvaluate ) {

			this._onStageEvaluate( this.stage2D, qTime, this._evalState );

		}

		const prevTarget = typeof renderer.getRenderTarget === 'function' ? renderer.getRenderTarget() : null;

		if ( typeof renderer.setRenderTarget === 'function' ) {

			renderer.setRenderTarget( this.renderTarget );

		}

		if ( typeof renderer.clear === 'function' && this.autoClear ) {

			renderer.clear();

		}

		if ( typeof renderer.render === 'function' ) {

			renderer.render( this.stage2D.scene, this.stage2D.camera );

		}

		if ( typeof renderer.setRenderTarget === 'function' ) {

			renderer.setRenderTarget( prevTarget );

		}

		return true;

	}

	/**
	 * Pure-time deterministic evaluation at `timeSeconds`.
	 *
	 * Applies stepped-FPS quantization (when `this.fps > 0`) and dirty-frame caching
	 * so repeated calls within the same quantized frame perform zero redundant canvas redraws.
	 *
	 * @param {number} [timeSeconds=0] - Timeline timestamp in seconds.
	 * @param {?Object} [renderer=null] - Optional Three.js renderer used in `'stage2d'` mode.
	 * @return {{
	 *   time: number,
	 *   quantizedTime: number,
	 *   frameIndex: number,
	 *   redrawn: boolean,
	 *   cacheHit: boolean,
	 *   mode: string
	 * }} Evaluation summary.
	 */
	evaluate( timeSeconds = 0, renderer = null ) {

		const t = ( typeof timeSeconds === 'number' && Number.isFinite( timeSeconds ) ) ? timeSeconds : 0;
		this.currentTime = t;

		let quantizedTime = t;
		let frameIndex = 0;
		let frameKey = '';

		if ( this.mode === 'flipbook' ) {

			const fb = this._flipbook;
			const seqLen = fb.frameOrder ? fb.frameOrder.length : fb.frameCount;

			let stepIdx;

			if ( this._manualFrame !== null ) {

				stepIdx = fb.loop
					? ( ( this._manualFrame % seqLen ) + seqLen ) % seqLen
					: _clamp( this._manualFrame, 0, seqLen - 1 );

			} else {

				stepIdx = this._resolveFrameIndexFromTime( t, seqLen, fb.fps, fb.loop );

			}

			const cell = fb.frameOrder
				? fb.frameOrder[ stepIdx ]
				: ( ( fb.startFrame + stepIdx ) % fb.frameCount );

			frameIndex = cell;
			quantizedTime = fb.fps > 0 ? Math.floor( t * fb.fps + 1e-9 ) / fb.fps : t;
			frameKey = `fb:${ cell }`;

			if ( ! this._dirty && frameKey === this._lastFrameKey ) {

				this.cacheHits += 1;
				return { time: t, quantizedTime, frameIndex: this.currentFrame, redrawn: false, cacheHit: true, mode: this.mode };

			}

			this._applyFlipbookUV( cell );
			this._lastFrameKey = frameKey;
			this._dirty = false;
			this.drawCount += 1;

			return { time: t, quantizedTime, frameIndex: this.currentFrame, redrawn: true, cacheHit: false, mode: this.mode };

		}

		if ( this.mode === 'sequence' ) {

			const frames = this._frames;
			const count = frames.length;
			let selectedIdx = 0;

			if ( this._manualFrame !== null ) {

				selectedIdx = this.loop
					? ( ( this._manualFrame % count ) + count ) % count
					: _clamp( this._manualFrame, 0, count - 1 );

			} else if ( this._framesHasTimestamps ) {

				selectedIdx = 0;

				for ( let i = 0; i < count; i ++ ) {

					if ( frames[ i ].time !== null && frames[ i ].time <= t + 1e-9 ) {

						selectedIdx = i;

					}

				}

			} else {

				selectedIdx = this._resolveFrameIndexFromTime( t, count, this.fps > 0 ? this.fps : 12, this.loop );

			}

			frameIndex = selectedIdx;
			quantizedTime = this.fps > 0 ? Math.floor( t * this.fps + 1e-9 ) / this.fps : t;
			frameKey = `seq:${ selectedIdx }`;

			if ( ! this._dirty && frameKey === this._lastFrameKey ) {

				this.cacheHits += 1;
				return { time: t, quantizedTime, frameIndex: selectedIdx, redrawn: false, cacheHit: true, mode: this.mode };

			}

			const state = this._evalState;
			state.time = t;
			state.quantizedTime = quantizedTime;
			state.frameIndex = selectedIdx;
			state.fps = this.fps;
			state.progress = count > 1 ? selectedIdx / ( count - 1 ) : 0;

			const ctx = this._prepareCanvasContext();
			const entry = frames[ selectedIdx ];

			if ( ctx && entry ) {

				if ( entry.draw ) {

					entry.draw( ctx, quantizedTime, state );

				} else if ( entry.image ) {

					ctx.drawImage( entry.image, 0, 0, this.width, this.height );

				}

			}

			this.currentFrame = selectedIdx;
			this._lastFrameKey = frameKey;
			this._dirty = false;
			this.drawCount += 1;
			if ( this.texture ) this.texture.needsUpdate = true;

			return { time: t, quantizedTime, frameIndex: selectedIdx, redrawn: true, cacheHit: false, mode: this.mode };

		}

		if ( this.mode === 'stage2d' ) {

			if ( this.fps > 0 ) {

				frameIndex = Math.floor( t * this.fps + 1e-9 );
				quantizedTime = frameIndex / this.fps;
				frameKey = `s2d:${ frameIndex }`;

			} else {

				frameIndex = - 1;
				quantizedTime = t;
				frameKey = `s2d:${ t }`;

			}

			if ( ! this._dirty && frameKey === this._lastFrameKey ) {

				this.cacheHits += 1;
				return { time: t, quantizedTime, frameIndex, redrawn: false, cacheHit: true, mode: this.mode };

			}

			const state = this._evalState;
			state.time = t;
			state.quantizedTime = quantizedTime;
			state.frameIndex = frameIndex;
			state.fps = this.fps;

			const activeRenderer = renderer || this._renderer;

			if ( activeRenderer ) {

				this.renderStage( activeRenderer, quantizedTime );

			} else if ( this.stage2D ) {

				this.stage2D.evaluate( quantizedTime );
				if ( this._onStageEvaluate ) this._onStageEvaluate( this.stage2D, quantizedTime, state );

			}

			this.currentFrame = frameIndex;
			this._lastFrameKey = frameKey;
			this._dirty = false;
			this.drawCount += 1;

			return { time: t, quantizedTime, frameIndex, redrawn: true, cacheHit: false, mode: this.mode };

		}

		// Procedural Canvas2D draw mode
		if ( this.fps > 0 ) {

			frameIndex = Math.floor( t * this.fps + 1e-9 );
			quantizedTime = frameIndex / this.fps;
			frameKey = `proc:${ frameIndex }`;

		} else {

			frameIndex = - 1;
			quantizedTime = t;
			frameKey = `proc:${ t }`;

		}

		if ( ! this._dirty && frameKey === this._lastFrameKey ) {

			this.cacheHits += 1;
			return { time: t, quantizedTime, frameIndex, redrawn: false, cacheHit: true, mode: this.mode };

		}

		const state = this._evalState;
		state.time = t;
		state.quantizedTime = quantizedTime;
		state.frameIndex = frameIndex;
		state.fps = this.fps;

		const ctx = this._prepareCanvasContext();

		if ( ctx && this._drawCallback ) {

			this._drawCallback( ctx, quantizedTime, state );

		}

		this.currentFrame = frameIndex;
		this._lastFrameKey = frameKey;
		this._dirty = false;
		this.drawCount += 1;
		if ( this.texture ) this.texture.needsUpdate = true;

		return { time: t, quantizedTime, frameIndex, redrawn: true, cacheHit: false, mode: this.mode };

	}

	/**
	 * Returns the RGBA pixel buffer (`Uint8Array` or `Uint8ClampedArray`) of the current 2D surface
	 * for deterministic QA, coverage inspection, or headless unit testing.
	 *
	 * @return {?(Uint8Array|Uint8ClampedArray)} RGBA pixel array (`width * height * 4`), or `null` in `stage2d` mode without pixel readback.
	 */
	getPixelBuffer() {

		if ( this.pixelBuffer ) return this.pixelBuffer;

		if ( this.context && typeof this.context.getImageData === 'function' ) {

			return this.context.getImageData( 0, 0, this.canvas.width, this.canvas.height ).data;

		}

		return null;

	}

	/**
	 * Computes the fraction of pixels in `[0..1]` with non-zero alpha (`alpha >= threshold`).
	 *
	 * @param {number} [threshold=1] - Minimum alpha byte `[1..255]` counted as covered.
	 * @return {number} Alpha coverage ratio in `[0..1]`.
	 */
	getAlphaCoverage( threshold = 1 ) {

		const buf = this.getPixelBuffer();

		if ( ! buf || buf.length < 4 ) return 0;

		let covered = 0;
		const total = buf.length >> 2;

		for ( let i = 3; i < buf.length; i += 4 ) {

			if ( buf[ i ] >= threshold ) covered += 1;

		}

		return total > 0 ? covered / total : 0;

	}

	/**
	 * Creates a z-fighting-safe Three.js material configured for this 2D surface animation.
	 *
	 * @param {Object} [options={}] - Material overrides.
	 * @param {boolean} [options.emissive=this.emissive] - Enables `emissiveMap` glow.
	 * @param {number} [options.emissiveIntensity=this.emissiveIntensity] - Emissive intensity.
	 * @param {(Color|number|string)} [options.emissiveColor] - Emissive tint color.
	 * @param {boolean} [options.unlit=this.unlit] - Uses `MeshBasicMaterial` when `true`.
	 * @param {boolean} [options.transparent=true] - Enables alpha blending.
	 * @param {boolean} [options.depthWrite=false] - Disables depth write for clean decal compositing.
	 * @param {number} [options.alphaTest=0.01] - Alpha cutoff for crisp decal edges.
	 * @param {number} [options.roughness=0.45] - PBR roughness for standard material.
	 * @param {number} [options.metalness=0.0] - PBR metalness for standard material.
	 * @param {number} [options.side=FrontSide] - Face culling side.
	 * @return {(MeshStandardMaterial|MeshBasicMaterial)} Configured material.
	 */
	createMaterial( options = {} ) {

		const useEmissive = options.emissive !== undefined ? Boolean( options.emissive ) : this.emissive;
		const useUnlit = options.unlit !== undefined ? Boolean( options.unlit ) : this.unlit;
		const transparent = options.transparent !== undefined ? Boolean( options.transparent ) : true;
		const depthWrite = options.depthWrite !== undefined ? Boolean( options.depthWrite ) : false;
		const alphaTest = options.alphaTest !== undefined ? options.alphaTest : 0.01;
		const side = options.side !== undefined ? options.side : FrontSide;

		if ( useUnlit && ! useEmissive ) {

			return new MeshBasicMaterial( {
				map: this.texture,
				transparent,
				depthWrite,
				alphaTest,
				polygonOffset: true,
				polygonOffsetFactor: - 2,
				polygonOffsetUnits: - 2,
				side
			} );

		}

		const emissiveColor = options.emissiveColor !== undefined
			? ( options.emissiveColor.isColor ? options.emissiveColor.clone() : new Color( options.emissiveColor ) )
			: this.emissiveColor.clone();

		const matParams = {
			map: this.texture,
			transparent,
			depthWrite,
			alphaTest,
			roughness: options.roughness ?? ( useEmissive ? 0.25 : 0.5 ),
			metalness: options.metalness ?? ( useEmissive ? 0.08 : 0.0 ),
			polygonOffset: true,
			polygonOffsetFactor: - 2,
			polygonOffsetUnits: - 2,
			side
		};

		if ( useEmissive ) {

			matParams.emissive = emissiveColor;
			matParams.emissiveMap = this.texture;
			matParams.emissiveIntensity = options.emissiveIntensity ?? this.emissiveIntensity;

		}

		return new MeshStandardMaterial( matParams );

	}

	/**
	 * Attaches this 2D animation onto any 3D `Mesh`, `Group`, or `Bone`:
	 * - In `MATERIAL_MAP` or `EMISSIVE_SCREEN` mode: binds `this.texture` directly onto `targetMesh.material`.
	 * - In conformal patch modes (`SPHERICAL_PATCH`, `ELLIPSOIDAL_PATCH`, `CYLINDRICAL_PATCH`, `FLAT_PLANE`):
	 *   auto-measures `targetMesh`'s local bounding box, generates a tightly conforming curved UV patch with
	 *   anti-z-fighting `surfaceOffset` + `polygonOffset`, parents it onto `targetMesh`, and returns the patch `Mesh`.
	 *
	 * @param {Object3D} targetMesh - Target 3D mesh, group, or bone.
	 * @param {Object} [options={}] - Attachment configuration.
	 * @param {string} [options.mode] - Alias for `options.projection` from {@link SURFACE_2D_PROJECTIONS}.
	 * @param {string} [options.projection='SPHERICAL_PATCH'] - Projection / binding mode from {@link SURFACE_2D_PROJECTIONS}.
	 * @param {(string|Vector3|Array<number>)} [options.axis='+z'] - Local face direction (`'+z'`, `'-z'`, `'+x'`, `'-x'`, `'+y'`, `'-y'`).
	 * @param {?Object3D} [options.measureTarget=null] - Optional sub-mesh used to measure surface radii (e.g. head cranium inside a bone).
	 * @param {number} [options.radius] - Optional uniform radius override.
	 * @param {number} [options.radiusX] - Optional X radius override.
	 * @param {number} [options.radiusY] - Optional Y radius override.
	 * @param {number} [options.radiusZ] - Optional Z radius override.
	 * @param {number} [options.width] - Optional explicit width override (`FLAT_PLANE`).
	 * @param {number} [options.height] - Optional explicit height override (`FLAT_PLANE` / `CYLINDRICAL_PATCH`).
	 * @param {number} [options.arcHorizontal=1.15] - Horizontal angular coverage in radians.
	 * @param {number} [options.arcVertical=0.95] - Vertical angular coverage in radians.
	 * @param {number} [options.surfaceOffset=0.004] - Outward normal offset in meters.
	 * @param {number} [options.segmentsX=24] - Horizontal tessellation segments.
	 * @param {number} [options.segmentsY=18] - Vertical tessellation segments.
	 * @param {number} [options.scale=1] - Uniform scale multiplier applied to measured patch radii.
	 * @param {?(Vector3|Array<number>|Object)} [options.offset=null] - Additional local position offset `{ x, y, z }`.
	 * @param {number} [options.renderOrder=2] - Render order of the conformal patch mesh.
	 * @param {string} [options.name='Surface2DPatch'] - Name assigned to the created patch mesh.
	 * @param {boolean} [options.emissive] - Emissive override for the created patch or `EMISSIVE_SCREEN` material.
	 * @param {number} [options.emissiveIntensity] - Emissive intensity override.
	 * @param {boolean} [options.setDiffuseMap=true] - For `EMISSIVE_SCREEN`, also assigns `material.map = this.texture`.
	 * @return {Object3D} The created conformal patch `Mesh` (or `targetMesh` in `MATERIAL_MAP` / `EMISSIVE_SCREEN` modes).
	 */
	attachToMesh( targetMesh, options = {} ) {

		if ( ! targetMesh || ! targetMesh.isObject3D ) {

			throw new Error( 'Surface2DAnimation.attachToMesh(): Expected a valid Three.js Object3D.' );

		}

		const mode = options.mode ?? options.projection ?? SURFACE_2D_PROJECTIONS.SPHERICAL_PATCH;

		if ( mode === SURFACE_2D_PROJECTIONS.MATERIAL_MAP || mode === SURFACE_2D_PROJECTIONS.EMISSIVE_SCREEN ) {

			let matTarget = targetMesh;

			if ( ! matTarget.material ) {

				targetMesh.traverse( ( child ) => {

					if ( matTarget === targetMesh && child.isMesh && child.material ) {

						matTarget = child;

					}

				} );

			}

			const mat = Array.isArray( matTarget.material ) ? matTarget.material[ 0 ] : matTarget.material;

			if ( ! mat ) {

				throw new Error( `Surface2DAnimation.attachToMesh(): Target has no material to bind in ${ mode } mode.` );

			}

			const record = {
				material: mat,
				prevMap: mat.map,
				prevEmissiveMap: mat.emissiveMap,
				prevEmissiveIntensity: mat.emissiveIntensity,
				prevEmissive: mat.emissive ? mat.emissive.clone() : null
			};

			if ( mode === SURFACE_2D_PROJECTIONS.EMISSIVE_SCREEN ) {

				if ( options.setDiffuseMap !== false ) {

					mat.map = this.texture;

				}

				if ( 'emissiveMap' in mat ) {

					mat.emissiveMap = this.texture;

				}

				if ( mat.emissive && mat.emissive.isColor ) {

					const emCol = options.emissiveColor !== undefined ? options.emissiveColor : this.emissiveColor;
					if ( emCol.isColor ) mat.emissive.copy( emCol );
					else mat.emissive.set( emCol );

				}

				if ( 'emissiveIntensity' in mat ) {

					mat.emissiveIntensity = options.emissiveIntensity ?? this.emissiveIntensity;

				}

			} else {

				mat.map = this.texture;

				if ( options.transparent !== undefined ) {

					mat.transparent = Boolean( options.transparent );

				}

			}

			mat.needsUpdate = true;
			this._boundMaterials.push( record );

			return targetMesh;

		}

		// Conformal curved or flat patch overlay mode
		_computeLocalBounds( targetMesh, options.measureTarget ?? null, _box3 );
		_box3.getCenter( _center3 );
		_box3.getSize( _size3 );

		const scale = ( typeof options.scale === 'number' && options.scale > 0 ) ? options.scale : 1;
		const halfX = Math.max( 0.005, _size3.x * 0.5 ) * scale;
		const halfY = Math.max( 0.005, _size3.y * 0.5 ) * scale;
		const halfZ = Math.max( 0.005, _size3.z * 0.5 ) * scale;

		let resolvedProjection = mode;

		if (
			mode === SURFACE_2D_PROJECTIONS.SPHERICAL_PATCH &&
			options.radius === undefined &&
			options.radiusX === undefined &&
			options.radiusY === undefined &&
			options.radiusZ === undefined
		) {

			const maxH = Math.max( halfX, halfY, halfZ );
			const minH = Math.min( halfX, halfY, halfZ );

			if ( maxH > 0 && ( maxH - minH ) / maxH > 0.06 ) {

				resolvedProjection = SURFACE_2D_PROJECTIONS.ELLIPSOIDAL_PATCH;

			}

		}

		const uniformRadius = options.radius ?? ( ( halfX + halfY + halfZ ) / 3 );
		const rx = options.radiusX ?? ( options.radius !== undefined ? options.radius : halfX );
		const ry = options.radiusY ?? ( options.radius !== undefined ? options.radius : halfY );
		const rz = options.radiusZ ?? ( options.radius !== undefined ? options.radius : halfZ );

		const surfaceOffset = options.surfaceOffset ?? 0.004;

		const geom = createConformalSurfaceGeometry( {
			projection: resolvedProjection,
			radius: uniformRadius,
			radiusX: rx,
			radiusY: ry,
			radiusZ: rz,
			width: options.width ?? ( resolvedProjection === SURFACE_2D_PROJECTIONS.FLAT_PLANE ? halfX * 2 : undefined ),
			height: options.height ?? (
				resolvedProjection === SURFACE_2D_PROJECTIONS.FLAT_PLANE || resolvedProjection === SURFACE_2D_PROJECTIONS.CYLINDRICAL_PATCH
					? halfY * 2
					: undefined
			),
			arcHorizontal: options.arcHorizontal ?? 1.15,
			arcVertical: options.arcVertical ?? 0.95,
			surfaceOffset,
			segmentsX: options.segmentsX ?? 24,
			segmentsY: options.segmentsY ?? 18
		} );

		const mat = this.createMaterial( options );
		const patchMesh = new Mesh( geom, mat );
		patchMesh.name = options.name || 'Surface2DPatch';
		patchMesh.renderOrder = options.renderOrder ?? 2;
		patchMesh.castShadow = false;
		patchMesh.receiveShadow = false;
		patchMesh.userData.isSurface2DPatch = true;

		// Orient patch toward chosen local axis
		_resolveAxisVector( options.axis ?? '+z', _targetAxis );
		_quat.setFromUnitVectors( _zAxis, _targetAxis );
		patchMesh.quaternion.copy( _quat );

		// Position patch at measured center (or front plane face for FLAT_PLANE)
		patchMesh.position.copy( _center3 );

		if ( resolvedProjection === SURFACE_2D_PROJECTIONS.FLAT_PLANE ) {

			_v1.copy( _targetAxis );
			const extentAlongAxis = Math.abs( _v1.x ) * halfX + Math.abs( _v1.y ) * halfY + Math.abs( _v1.z ) * halfZ;
			patchMesh.position.addScaledVector( _v1, extentAlongAxis );

		}

		if ( options.offset ) {

			if ( Array.isArray( options.offset ) ) {

				patchMesh.position.x += options.offset[ 0 ] || 0;
				patchMesh.position.y += options.offset[ 1 ] || 0;
				patchMesh.position.z += options.offset[ 2 ] || 0;

			} else if ( typeof options.offset === 'object' ) {

				patchMesh.position.x += options.offset.x || 0;
				patchMesh.position.y += options.offset.y || 0;
				patchMesh.position.z += options.offset.z || 0;

			}

		}

		targetMesh.add( patchMesh );
		this._attachedPatches.push( { mesh: patchMesh, geometry: geom, material: mat } );

		return patchMesh;

	}

	/**
	 * Detaches all attached conformal patches, restores directly bound materials,
	 * and disposes all owned geometries, materials, textures, and render targets.
	 * Safe to call multiple times.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		for ( let i = 0; i < this._attachedPatches.length; i ++ ) {

			const entry = this._attachedPatches[ i ];

			if ( entry.mesh.parent ) {

				entry.mesh.parent.remove( entry.mesh );

			}

			entry.geometry.dispose();
			entry.material.dispose();

		}

		this._attachedPatches.length = 0;

		for ( let i = 0; i < this._boundMaterials.length; i ++ ) {

			const rec = this._boundMaterials[ i ];
			const mat = rec.material;

			if ( mat ) {

				if ( mat.map === this.texture ) mat.map = rec.prevMap;
				if ( 'emissiveMap' in mat && mat.emissiveMap === this.texture ) mat.emissiveMap = rec.prevEmissiveMap;
				if ( rec.prevEmissive && mat.emissive ) mat.emissive.copy( rec.prevEmissive );
				if ( rec.prevEmissiveIntensity !== undefined && 'emissiveIntensity' in mat ) {

					mat.emissiveIntensity = rec.prevEmissiveIntensity;

				}

				mat.needsUpdate = true;

			}

		}

		this._boundMaterials.length = 0;

		if ( this._ownsRenderTarget && this.renderTarget ) {

			this.renderTarget.dispose();

		}

		if ( this._ownsTexture && this.texture ) {

			this.texture.dispose();

		}

		this.renderTarget = null;
		this.texture = null;
		this.canvas = null;
		this.context = null;
		this.pixelBuffer = null;
		this.stage2D = null;
		this._drawCallback = null;
		this._onStageEvaluate = null;
		this._renderer = null;

	}

}

export {
	SURFACE_2D_PROJECTIONS,
	createConformalSurfaceGeometry,
	Surface2DAnimation
};
