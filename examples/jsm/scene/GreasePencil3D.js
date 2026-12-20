/**
 * Blender-style 3D Grease Pencil vector stroke system for Rusty3JS.
 *
 * Supports:
 * - Pressure-sensitive, variable-width 3D ink / marker / charcoal / chalk strokes
 * - Centripetal Catmull-Rom and Chaikin corner-cutting spline smoothing (open & closed loops)
 * - Rotation-minimizing 3D parallel-transport ribbons (`'ribbon'`) and camera-facing `'billboard'` mode
 * - Deterministic stepped hand-drawn wobble / boiled-line animation (`setWobbleFrame`, `setTime`)
 * - Zero-allocation Trim-Path draw-on animation (`setTrim( start, end )`) with exact tip interpolation
 * - Multi-layer Z-offset stacking and Blender-style onion-skin opacity/tinting (`setOnionSkin`)
 *
 * 100% WebGL + WebGPU safe (imports exclusively from `'three'`).
 *
 * @module GreasePencil3D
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
	Matrix4,
	Mesh,
	MeshBasicMaterial,
	Quaternion,
	Sphere,
	Vector3
} from 'three';

/**
 * Frozen catalog of built-in Grease Pencil brush presets.
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const GREASE_PENCIL_BRUSHES = /*@__PURE__*/ Object.freeze( {
	INK: Object.freeze( {
		name: 'INK',
		widthScale: 1.0,
		opacityScale: 1.0,
		grainJitter: 0.0,
		widthJitter: 0.025,
		colorGrain: 0.0,
		taperPower: 1.0
	} ),
	MARKER: Object.freeze( {
		name: 'MARKER',
		widthScale: 1.45,
		opacityScale: 0.78,
		grainJitter: 0.015,
		widthJitter: 0.04,
		colorGrain: 0.04,
		taperPower: 0.55
	} ),
	CHARCOAL: Object.freeze( {
		name: 'CHARCOAL',
		widthScale: 1.15,
		opacityScale: 0.88,
		grainJitter: 0.24,
		widthJitter: 0.26,
		colorGrain: 0.22,
		taperPower: 1.25
	} ),
	CHALK: Object.freeze( {
		name: 'CHALK',
		widthScale: 1.3,
		opacityScale: 0.82,
		grainJitter: 0.28,
		widthJitter: 0.30,
		colorGrain: 0.28,
		taperPower: 1.15
	} )
} );

// Module-scoped scratch objects (zero per-frame heap allocations)
const _vCamWorld = /*@__PURE__*/ new Vector3();
const _vCamLocal = /*@__PURE__*/ new Vector3();
const _vToCam = /*@__PURE__*/ new Vector3();
const _vTangent = /*@__PURE__*/ new Vector3();
const _vPrevTangent = /*@__PURE__*/ new Vector3();
const _vSide = /*@__PURE__*/ new Vector3();
const _vNormal = /*@__PURE__*/ new Vector3();
const _vRef = /*@__PURE__*/ new Vector3();
const _qTransport = /*@__PURE__*/ new Quaternion();
const _mInvWorld = /*@__PURE__*/ new Matrix4();
const _tmpColor = /*@__PURE__*/ new Color();

// ---------------------------------------------------------------------------
// Deterministic Noise / Hash & Spline Helpers
// ---------------------------------------------------------------------------

/**
 * Deterministic signed hash in `[-1, 1]` for stepped wobble and brush grain.
 *
 * @private
 * @param {number} seed - Unsigned 32-bit stroke seed.
 * @param {number} frame - Stepped wobble frame index.
 * @param {number} idx - Sample index along stroke.
 * @param {number} channel - Noise channel salt.
 * @return {number} Deterministic value in `[-1, 1]`.
 */
function _hashSigned( seed, frame, idx, channel ) {

	let h = (
		Math.imul( seed >>> 0, 1442695041 ) +
		Math.imul( frame | 0, 374761393 ) +
		Math.imul( idx | 0, 668265263 ) +
		Math.imul( channel | 0, 1597334677 )
	) >>> 0;
	h = Math.imul( ( h ^ ( h >>> 13 ) ) >>> 0, 1274126177 ) >>> 0;
	const u = ( ( h ^ ( h >>> 16 ) ) >>> 0 ) / 4294967295.0;
	return u * 2.0 - 1.0;

}

/**
 * Normalizes a caller point (`Vector3`, `{ x, y, z, pressure? }`, or `[x, y, z, pressure?]`)
 * into `{ x, y, z, pressure }`.
 *
 * @private
 * @param {any} pt - Input control point.
 * @return {{ x: number, y: number, z: number, pressure: ?number }} Normalized point record.
 */
function _normalizePoint( pt ) {

	if ( Array.isArray( pt ) ) {

		return {
			x: Number( pt[ 0 ] ) || 0,
			y: Number( pt[ 1 ] ) || 0,
			z: Number( pt[ 2 ] ) || 0,
			pressure: pt.length >= 4 && Number.isFinite( pt[ 3 ] ) ? pt[ 3 ] : null
		};

	}

	if ( pt && typeof pt === 'object' ) {

		return {
			x: Number( pt.x ) || 0,
			y: Number( pt.y ) || 0,
			z: Number( pt.z ) || 0,
			pressure: Number.isFinite( pt.pressure ) ? pt.pressure : null
		};

	}

	return { x: 0, y: 0, z: 0, pressure: null };

}

/**
 * Evaluates centripetal Catmull-Rom interpolation across 4 control points (`p0, p1, p2, p3`)
 * at parameter `t in [0, 1]` between `p1` and `p2`.
 *
 * @private
 * @param {Object} p0 - Control point 0.
 * @param {Object} p1 - Control point 1.
 * @param {Object} p2 - Control point 2.
 * @param {Object} p3 - Control point 3.
 * @param {number} t - Local parameter in `[0, 1]`.
 * @return {{ x: number, y: number, z: number, pressure: number }} Sampled point.
 */
function _catmullRomPoint( p0, p1, p2, p3, t ) {

	const d01 = Math.pow( Math.max( 1e-6, Math.hypot( p1.x - p0.x, p1.y - p0.y, p1.z - p0.z ) ), 0.5 );
	const d12 = Math.pow( Math.max( 1e-6, Math.hypot( p2.x - p1.x, p2.y - p1.y, p2.z - p1.z ) ), 0.5 );
	const d23 = Math.pow( Math.max( 1e-6, Math.hypot( p3.x - p2.x, p3.y - p2.y, p3.z - p2.z ) ), 0.5 );

	const t0 = 0;
	const t1 = t0 + d01;
	const t2 = t1 + d12;
	const t3 = t2 + d23;
	const u = t1 + ( t2 - t1 ) * t;

	const lerpPt = ( a, b, ta, tb ) => {

		const span = tb - ta;
		const f = Math.abs( span ) > 1e-9 ? ( u - ta ) / span : 0;
		return {
			x: a.x + ( b.x - a.x ) * f,
			y: a.y + ( b.y - a.y ) * f,
			z: a.z + ( b.z - a.z ) * f,
			pressure: a.pressure + ( b.pressure - a.pressure ) * f
		};

	};

	const a1 = lerpPt( p0, p1, t0, t1 );
	const a2 = lerpPt( p1, p2, t1, t2 );
	const a3 = lerpPt( p2, p3, t2, t3 );
	const b1 = lerpPt( a1, a2, t0, t2 );
	const b2 = lerpPt( a2, a3, t1, t3 );
	return lerpPt( b1, b2, t1, t2 );

}

/**
 * Smooths raw control points using centripetal Catmull-Rom, Chaikin corner-cutting, or linear mode.
 *
 * @private
 * @param {Array<Object>} rawPoints - Normalized control points with `.pressure`.
 * @param {string} smoothing - `'catmull-rom'`, `'chaikin'`, or `'none'`.
 * @param {number} subdivisions - Samples per segment (Catmull-Rom) or iterations (Chaikin).
 * @param {boolean} closed - Whether the stroke forms a closed loop.
 * @return {Array<Object>} Smoothed spine sample points.
 */
function _smoothControlPoints( rawPoints, smoothing, subdivisions, closed ) {

	// Filter consecutive duplicate points to keep tangents clean
	const pts = [];

	for ( let i = 0; i < rawPoints.length; i ++ ) {

		const p = rawPoints[ i ];

		if ( pts.length > 0 ) {

			const prev = pts[ pts.length - 1 ];
			if ( Math.hypot( p.x - prev.x, p.y - prev.y, p.z - prev.z ) < 1e-6 ) continue;

		}

		pts.push( p );

	}

	if ( closed && pts.length > 2 ) {

		const first = pts[ 0 ];
		const last = pts[ pts.length - 1 ];
		if ( Math.hypot( last.x - first.x, last.y - first.y, last.z - first.z ) < 1e-6 ) {

			pts.pop();

		}

	}

	const n = pts.length;
	if ( n < 2 ) return pts;

	if ( smoothing === 'none' || subdivisions <= 0 ) {

		const out = pts.map( ( p ) => ( { ...p } ) );
		if ( closed ) out.push( { ...pts[ 0 ] } );
		return out;

	}

	if ( smoothing === 'chaikin' ) {

		const iters = Math.max( 1, Math.min( 5, Math.floor( subdivisions ) ) );
		let cur = pts.map( ( p ) => ( { ...p } ) );

		for ( let it = 0; it < iters; it ++ ) {

			const next = [];
			const len = cur.length;

			if ( closed ) {

				for ( let i = 0; i < len; i ++ ) {

					const a = cur[ i ];
					const b = cur[ ( i + 1 ) % len ];
					next.push(
						{
							x: 0.75 * a.x + 0.25 * b.x,
							y: 0.75 * a.y + 0.25 * b.y,
							z: 0.75 * a.z + 0.25 * b.z,
							pressure: 0.75 * a.pressure + 0.25 * b.pressure
						},
						{
							x: 0.25 * a.x + 0.75 * b.x,
							y: 0.25 * a.y + 0.75 * b.y,
							z: 0.25 * a.z + 0.75 * b.z,
							pressure: 0.25 * a.pressure + 0.75 * b.pressure
						}
					);

				}

			} else {

				next.push( { ...cur[ 0 ] } );

				for ( let i = 0; i < len - 1; i ++ ) {

					const a = cur[ i ];
					const b = cur[ i + 1 ];
					next.push(
						{
							x: 0.75 * a.x + 0.25 * b.x,
							y: 0.75 * a.y + 0.25 * b.y,
							z: 0.75 * a.z + 0.25 * b.z,
							pressure: 0.75 * a.pressure + 0.25 * b.pressure
						},
						{
							x: 0.25 * a.x + 0.75 * b.x,
							y: 0.25 * a.y + 0.75 * b.y,
							z: 0.25 * a.z + 0.75 * b.z,
							pressure: 0.25 * a.pressure + 0.75 * b.pressure
						}
					);

				}

				next.push( { ...cur[ len - 1 ] } );

			}

			cur = next;

		}

		if ( closed ) cur.push( { ...cur[ 0 ] } );
		return cur;

	}

	// Default: Centripetal Catmull-Rom spline
	const segSteps = Math.max( 1, Math.min( 32, Math.floor( subdivisions ) ) );
	const out = [];
	const segCount = closed ? n : ( n - 1 );

	const getPt = ( idx ) => {

		if ( closed ) {

			return pts[ ( ( idx % n ) + n ) % n ];

		}

		if ( idx < 0 ) {

			return {
				x: 2.0 * pts[ 0 ].x - pts[ 1 ].x,
				y: 2.0 * pts[ 0 ].y - pts[ 1 ].y,
				z: 2.0 * pts[ 0 ].z - pts[ 1 ].z,
				pressure: pts[ 0 ].pressure
			};

		}

		if ( idx >= n ) {

			const last = pts[ n - 1 ];
			const prev = pts[ n - 2 ];
			return {
				x: 2.0 * last.x - prev.x,
				y: 2.0 * last.y - prev.y,
				z: 2.0 * last.z - prev.z,
				pressure: last.pressure
			};

		}

		return pts[ idx ];

	};

	for ( let s = 0; s < segCount; s ++ ) {

		const p0 = getPt( s - 1 );
		const p1 = getPt( s );
		const p2 = getPt( s + 1 );
		const p3 = getPt( s + 2 );

		for ( let k = 0; k < segSteps; k ++ ) {

			out.push( _catmullRomPoint( p0, p1, p2, p3, k / segSteps ) );

		}

	}

	// Final endpoint (closes smoothly back onto pts[0] when closed)
	out.push( closed ? { ...pts[ 0 ] } : { ...pts[ n - 1 ] } );
	return out;

}

/**
 * Evaluates stroke pressure multiplier at normalized arc-length `u in [0, 1]`.
 *
 * @private
 * @param {?(Array<number>|Function|string)} pressureCurve - Pressure specification.
 * @param {number} pointPressure - Interpolated per-control-point pressure.
 * @param {number} u - Normalized arc-length in `[0, 1]`.
 * @return {number} Positive pressure multiplier.
 */
function _evaluatePressure( pressureCurve, pointPressure, u ) {

	const clamped = MathUtils.clamp( u, 0, 1 );
	let p = 1.0;

	if ( typeof pressureCurve === 'function' ) {

		const v = pressureCurve( clamped );
		p = Number.isFinite( v ) ? Math.max( 0.0, v ) : 1.0;

	} else if ( Array.isArray( pressureCurve ) && pressureCurve.length > 0 ) {

		if ( pressureCurve.length === 1 ) {

			p = Math.max( 0.0, Number( pressureCurve[ 0 ] ) || 0 );

		} else {

			const scaled = clamped * ( pressureCurve.length - 1 );
			const i0 = Math.min( pressureCurve.length - 2, Math.floor( scaled ) );
			const f = scaled - i0;
			const v0 = Number( pressureCurve[ i0 ] ) || 0;
			const v1 = Number( pressureCurve[ i0 + 1 ] ) || 0;
			p = Math.max( 0.0, v0 + ( v1 - v0 ) * f );

		}

	} else if ( typeof pressureCurve === 'string' ) {

		if ( pressureCurve === 'bell' ) {

			p = 0.25 + 0.75 * Math.sin( clamped * Math.PI );

		} else if ( pressureCurve === 'taper' ) {

			p = 1.0 - clamped;

		} else if ( pressureCurve === 'calligraphy' ) {

			p = 0.45 + 0.55 * Math.abs( Math.sin( clamped * Math.PI * 2.0 + 0.4 ) );

		} else if ( pressureCurve === 'brush' ) {

			p = 0.2 + 0.9 * Math.sin( Math.pow( clamped, 0.75 ) * Math.PI );

		} else {

			p = 1.0;

		}

	} else {

		p = Math.max( 0.0, pointPressure );

	}

	return p;

}

/**
 * Evaluates smooth start/end width tapering at normalized arc-length `u in [0, 1]`.
 *
 * @private
 * @param {number} u - Normalized arc-length in `[0, 1]`.
 * @param {number} taperStart - Start taper fraction `[0, 1]`.
 * @param {number} taperEnd - End taper fraction `[0, 1]`.
 * @param {number} taperPower - Exponent shaping taper falloff.
 * @return {number} Taper multiplier in `[0, 1]`.
 */
function _evaluateTaper( u, taperStart, taperEnd, taperPower ) {

	let mult = 1.0;

	if ( taperStart > 1e-6 && u < taperStart ) {

		const t = MathUtils.clamp( u / taperStart, 0, 1 );
		const s = t * t * ( 3.0 - 2.0 * t );
		mult *= Math.pow( s, taperPower );

	}

	if ( taperEnd > 1e-6 && u > 1.0 - taperEnd ) {

		const t = MathUtils.clamp( ( 1.0 - u ) / taperEnd, 0, 1 );
		const s = t * t * ( 3.0 - 2.0 * t );
		mult *= Math.pow( s, taperPower );

	}

	return mult;

}

// ---------------------------------------------------------------------------
// GreasePencilStroke
// ---------------------------------------------------------------------------

/**
 * Individual 3D Grease Pencil vector stroke mesh (`Mesh` subclass).
 *
 * Pre-allocates typed geometry buffers once at creation and performs all wobble,
 * trim-path draw-on, and billboard orientation updates in-place with zero per-frame
 * heap allocations.
 *
 * @augments Mesh
 */
export class GreasePencilStroke extends Mesh {

	/**
	 * Constructs a new 3D Grease Pencil stroke mesh.
	 *
	 * @param {Array<Vector3|Array<number>|Object>} points - Ordered 3D control points.
	 * @param {Object} [options={}] - Stroke configuration options.
	 * @param {number} [options.width=0.04] - Base stroke width in world units.
	 * @param {?(Array<number>|Function|string)} [options.pressureCurve=null] - Variable pressure profile.
	 * @param {number|string|Color} [options.color=0x111111] - Base stroke color.
	 * @param {number} [options.opacity=1.0] - Base stroke opacity in `[0, 1]`.
	 * @param {number} [options.taperStart] - Start taper fraction (defaults to `0.12` open, `0` closed).
	 * @param {number} [options.taperEnd] - End taper fraction (defaults to `0.12` open, `0` closed).
	 * @param {number} [options.jitter=0.0] - Hand-drawn wobble amplitude in world units.
	 * @param {number} [options.seed=1] - Deterministic PRNG seed for wobble & brush texture.
	 * @param {'ribbon'|'billboard'} [options.mode='ribbon'] - 3D ribbon or camera-facing billboard mode.
	 * @param {'INK'|'MARKER'|'CHARCOAL'|'CHALK'} [options.brush='INK'] - Brush style preset.
	 * @param {boolean} [options.closed=false] - Whether the stroke forms a closed loop.
	 * @param {'catmull-rom'|'chaikin'|'none'} [options.smoothing='catmull-rom'] - Spline smoothing mode.
	 * @param {number} [options.subdivisions=4] - Spline samples per segment or Chaikin iterations.
	 * @param {?Vector3} [options.normalHint=null] - Preferred ribbon normal direction in `'ribbon'` mode.
	 * @param {?Object} [options.material=null] - Optional custom Three.js material (not disposed automatically).
	 * @param {string} [options.name=''] - Optional stroke name.
	 */
	constructor( points, options = {} ) {

		const opts = options || {};
		const brushKey = String( opts.brush || 'INK' ).toUpperCase();
		const brushSpec = GREASE_PENCIL_BRUSHES[ brushKey ] || GREASE_PENCIL_BRUSHES.INK;
		const closed = Boolean( opts.closed );
		const baseOpacity = MathUtils.clamp( opts.opacity !== undefined ? opts.opacity : 1.0, 0, 1 );
		const effectiveOpacity = baseOpacity * brushSpec.opacityScale;

		const geometry = new BufferGeometry();
		const ownsMaterial = ! opts.material;
		const material = opts.material || new MeshBasicMaterial( {
			color: 0xffffff,
			vertexColors: true,
			side: DoubleSide,
			transparent: effectiveOpacity < 0.999,
			opacity: effectiveOpacity,
			depthWrite: effectiveOpacity >= 0.999
		} );

		super( geometry, material );

		if ( opts.name ) this.name = opts.name;
		this.isGreasePencilStroke = true;

		this._ownsMaterial = ownsMaterial;
		this._brushSpec = brushSpec;
		this.brush = brushSpec.name;
		this.mode = opts.mode === 'billboard' ? 'billboard' : 'ribbon';
		this.closed = closed;
		this.width = Math.max( 1e-5, opts.width !== undefined ? opts.width : 0.04 );
		this.pressureCurve = opts.pressureCurve !== undefined ? opts.pressureCurve : null;
		this.taperStart = MathUtils.clamp(
			opts.taperStart !== undefined ? opts.taperStart : ( closed ? 0.0 : 0.12 ),
			0, 1
		);
		this.taperEnd = MathUtils.clamp(
			opts.taperEnd !== undefined ? opts.taperEnd : ( closed ? 0.0 : 0.12 ),
			0, 1
		);
		this.jitter = Math.max( 0, opts.jitter !== undefined ? opts.jitter : 0.0 );
		this.seed = ( opts.seed !== undefined ? opts.seed : 1 ) >>> 0;
		this.smoothing = opts.smoothing || 'catmull-rom';
		this.subdivisions = opts.subdivisions !== undefined ? opts.subdivisions : 4;
		this._normalHint = opts.normalHint ? new Vector3().copy( opts.normalHint ).normalize() : null;

		this.baseColor = new Color( opts.color !== undefined ? opts.color : 0x111111 );
		this._activeTint = null;
		this._activeTintAmount = 0;
		this.baseOpacity = baseOpacity;
		this._layerOpacity = 1.0;

		this.trimStart = 0.0;
		this.trimEnd = 1.0;
		this.wobbleFrame = 0;
		this._lastCamera = null;
		this._userVisible = true;
		this.layerId = opts.layer !== undefined ? opts.layer : 0;

		// Build smoothed base spine & parallel-transport frames
		const normalized = ( Array.isArray( points ) ? points : [] ).map( ( pt ) => {

			const p = _normalizePoint( pt );
			return {
				x: p.x,
				y: p.y,
				z: p.z,
				pressure: p.pressure !== null ? p.pressure : 1.0
			};

		} );

		const spine = _smoothControlPoints( normalized, this.smoothing, this.subdivisions, this.closed );
		this.sampleCount = spine.length;
		this._maxRenderSamples = Math.max( 2, this.sampleCount + 2 );

		// Static base spine arrays
		this._basePos = new Float32Array( this.sampleCount * 3 );
		this._baseTangent = new Float32Array( this.sampleCount * 3 );
		this._baseSide = new Float32Array( this.sampleCount * 3 );
		this._baseNormal = new Float32Array( this.sampleCount * 3 );
		this._baseWidth = new Float32Array( this.sampleCount );
		this._arcU = new Float32Array( this.sampleCount );
		this.arcLength = 0;

		// Dynamic wobbled spine arrays (reused in-place on setWobbleFrame)
		this._wobbledPos = new Float32Array( this.sampleCount * 3 );
		this._wobbledWidth = new Float32Array( this.sampleCount );
		this._wobbledShade = new Float32Array( this.sampleCount );

		// Scratch rendered spine arrays for zero-allocation trim slicing
		this._trimPos = new Float32Array( this._maxRenderSamples * 3 );
		this._trimTan = new Float32Array( this._maxRenderSamples * 3 );
		this._trimSide = new Float32Array( this._maxRenderSamples * 3 );
		this._trimNorm = new Float32Array( this._maxRenderSamples * 3 );
		this._trimWidth = new Float32Array( this._maxRenderSamples );
		this._trimU = new Float32Array( this._maxRenderSamples );
		this._trimShade = new Float32Array( this._maxRenderSamples );

		this._initBaseSpine( spine );
		this._allocateGeometry();
		this._applyWobbleToSpine();
		this._rebuildMeshGeometry( null );

	}

	/**
	 * Populates arc-length, widths, tangents, and rotation-minimizing Bishop frames on the base spine.
	 *
	 * @private
	 * @param {Array<Object>} spine - Smoothed spine sample records.
	 */
	_initBaseSpine( spine ) {

		const n = spine.length;
		if ( n === 0 ) return;

		let totalLen = 0;

		for ( let i = 0; i < n; i ++ ) {

			const o = i * 3;
			this._basePos[ o ] = spine[ i ].x;
			this._basePos[ o + 1 ] = spine[ i ].y;
			this._basePos[ o + 2 ] = spine[ i ].z;

			if ( i > 0 ) {

				const po = ( i - 1 ) * 3;
				totalLen += Math.hypot(
					this._basePos[ o ] - this._basePos[ po ],
					this._basePos[ o + 1 ] - this._basePos[ po + 1 ],
					this._basePos[ o + 2 ] - this._basePos[ po + 2 ]
				);

			}

			this._arcU[ i ] = totalLen;

		}

		this.arcLength = totalLen;
		const invLen = totalLen > 1e-9 ? 1.0 / totalLen : 0.0;

		for ( let i = 0; i < n; i ++ ) {

			const u = invLen > 0 ? this._arcU[ i ] * invLen : ( n > 1 ? i / ( n - 1 ) : 0 );
			this._arcU[ i ] = u;
			const press = _evaluatePressure( this.pressureCurve, spine[ i ].pressure, u );
			const taper = _evaluateTaper( u, this.taperStart, this.taperEnd, this._brushSpec.taperPower );
			this._baseWidth[ i ] = this.width * this._brushSpec.widthScale * press * taper;

		}

		if ( n < 2 ) return;

		// Compute unit tangents
		for ( let i = 0; i < n; i ++ ) {

			let i0;
			let i1;

			if ( this.closed && ( i === 0 || i === n - 1 ) && n > 2 ) {

				i0 = n - 2;
				i1 = 1;

			} else {

				i0 = Math.max( 0, i - 1 );
				i1 = Math.min( n - 1, i + 1 );

			}

			let tx = this._basePos[ i1 * 3 ] - this._basePos[ i0 * 3 ];
			let ty = this._basePos[ i1 * 3 + 1 ] - this._basePos[ i0 * 3 + 1 ];
			let tz = this._basePos[ i1 * 3 + 2 ] - this._basePos[ i0 * 3 + 2 ];
			const tl = Math.hypot( tx, ty, tz );

			if ( tl > 1e-9 ) {

				tx /= tl;
				ty /= tl;
				tz /= tl;

			} else if ( i > 0 ) {

				tx = this._baseTangent[ ( i - 1 ) * 3 ];
				ty = this._baseTangent[ ( i - 1 ) * 3 + 1 ];
				tz = this._baseTangent[ ( i - 1 ) * 3 + 2 ];

			} else {

				tx = 1;
				ty = 0;
				tz = 0;

			}

			this._baseTangent[ i * 3 ] = tx;
			this._baseTangent[ i * 3 + 1 ] = ty;
			this._baseTangent[ i * 3 + 2 ] = tz;

		}

		// Rotation-minimizing parallel-transport (Bishop) frame along the spine
		_vTangent.set( this._baseTangent[ 0 ], this._baseTangent[ 1 ], this._baseTangent[ 2 ] );

		if ( this._normalHint && Math.abs( _vTangent.dot( this._normalHint ) ) < 0.98 ) {

			_vRef.copy( this._normalHint );

		} else if ( Math.abs( _vTangent.z ) < 0.9 ) {

			_vRef.set( 0, 0, 1 );

		} else {

			_vRef.set( 0, 1, 0 );

		}

		_vSide.crossVectors( _vTangent, _vRef ).normalize();
		_vNormal.crossVectors( _vSide, _vTangent ).normalize();

		this._baseSide[ 0 ] = _vSide.x;
		this._baseSide[ 1 ] = _vSide.y;
		this._baseSide[ 2 ] = _vSide.z;
		this._baseNormal[ 0 ] = _vNormal.x;
		this._baseNormal[ 1 ] = _vNormal.y;
		this._baseNormal[ 2 ] = _vNormal.z;

		for ( let i = 1; i < n; i ++ ) {

			_vPrevTangent.copy( _vTangent );
			_vTangent.set( this._baseTangent[ i * 3 ], this._baseTangent[ i * 3 + 1 ], this._baseTangent[ i * 3 + 2 ] );

			const dot = MathUtils.clamp( _vPrevTangent.dot( _vTangent ), - 1, 1 );

			if ( dot < 0.999999 && dot > - 0.999999 ) {

				_qTransport.setFromUnitVectors( _vPrevTangent, _vTangent );
				_vSide.applyQuaternion( _qTransport );

			}

			// Re-orthonormalize
			_vSide.addScaledVector( _vTangent, - _vSide.dot( _vTangent ) );

			if ( _vSide.lengthSq() < 1e-10 ) {

				_vRef.set( Math.abs( _vTangent.y ) < 0.9 ? 0 : 1, Math.abs( _vTangent.y ) < 0.9 ? 1 : 0, 0 );
				_vSide.crossVectors( _vTangent, _vRef );

			}

			_vSide.normalize();
			_vNormal.crossVectors( _vSide, _vTangent ).normalize();

			const o = i * 3;
			this._baseSide[ o ] = _vSide.x;
			this._baseSide[ o + 1 ] = _vSide.y;
			this._baseSide[ o + 2 ] = _vSide.z;
			this._baseNormal[ o ] = _vNormal.x;
			this._baseNormal[ o + 1 ] = _vNormal.y;
			this._baseNormal[ o + 2 ] = _vNormal.z;

		}

	}

	/**
	 * Pre-allocates dynamic vertex attributes and fixed triangle strip indices once.
	 *
	 * @private
	 */
	_allocateGeometry() {

		const maxVerts = this._maxRenderSamples * 2;
		const maxQuads = this._maxRenderSamples - 1;

		const normArr = new Float32Array( maxVerts * 3 );

		for ( let i = 0; i < maxVerts; i ++ ) {

			normArr[ i * 3 + 2 ] = 1.0;

		}

		const posAttr = new BufferAttribute( new Float32Array( maxVerts * 3 ), 3 );
		const normAttr = new BufferAttribute( normArr, 3 );
		const uvAttr = new BufferAttribute( new Float32Array( maxVerts * 2 ), 2 );
		const colAttr = new BufferAttribute( new Float32Array( maxVerts * 3 ), 3 );

		posAttr.setUsage( DynamicDrawUsage );
		normAttr.setUsage( DynamicDrawUsage );
		uvAttr.setUsage( DynamicDrawUsage );
		colAttr.setUsage( DynamicDrawUsage );

		this.geometry.setAttribute( 'position', posAttr );
		this.geometry.setAttribute( 'normal', normAttr );
		this.geometry.setAttribute( 'uv', uvAttr );
		this.geometry.setAttribute( 'color', colAttr );

		const indices = maxVerts <= 65535
			? new Uint16Array( maxQuads * 6 )
			: new Uint32Array( maxQuads * 6 );

		for ( let q = 0; q < maxQuads; q ++ ) {

			const l0 = q * 2;
			const r0 = l0 + 1;
			const l1 = l0 + 2;
			const r1 = l0 + 3;
			const o = q * 6;
			indices[ o ] = l0;
			indices[ o + 1 ] = r0;
			indices[ o + 2 ] = r1;
			indices[ o + 3 ] = l0;
			indices[ o + 4 ] = r1;
			indices[ o + 5 ] = l1;

		}

		this.geometry.setIndex( new BufferAttribute( indices, 1 ) );
		this.geometry.boundingBox = new Box3();
		this.geometry.boundingSphere = new Sphere();

	}

	/**
	 * Evaluates deterministic hand-drawn wobble and brush texture grain onto `_wobbled*` arrays.
	 *
	 * @private
	 */
	_applyWobbleToSpine() {

		const n = this.sampleCount;
		if ( n === 0 ) return;

		const brush = this._brushSpec;
		const frame = this.wobbleFrame | 0;
		const seed = this.seed;
		const posJitter = this.jitter + brush.grainJitter * this.width;
		const wJitter = brush.widthJitter + ( this.jitter > 0 ? Math.min( 0.28, ( this.jitter / Math.max( 1e-4, this.width ) ) * 0.35 ) : 0 );
		const cGrain = brush.colorGrain;

		for ( let i = 0; i < n; i ++ ) {

			// Keep closed loops watertight across start/end seam during wobble
			const hashIdx = ( this.closed && i === n - 1 ) ? 0 : i;
			const o = i * 3;

			if ( posJitter > 0 ) {

				const jSide = _hashSigned( seed, frame, hashIdx, 1 ) * posJitter;
				const jNorm = _hashSigned( seed, frame, hashIdx, 2 ) * posJitter * 0.5;
				this._wobbledPos[ o ] = this._basePos[ o ] + this._baseSide[ o ] * jSide + this._baseNormal[ o ] * jNorm;
				this._wobbledPos[ o + 1 ] = this._basePos[ o + 1 ] + this._baseSide[ o + 1 ] * jSide + this._baseNormal[ o + 1 ] * jNorm;
				this._wobbledPos[ o + 2 ] = this._basePos[ o + 2 ] + this._baseSide[ o + 2 ] * jSide + this._baseNormal[ o + 2 ] * jNorm;

			} else {

				this._wobbledPos[ o ] = this._basePos[ o ];
				this._wobbledPos[ o + 1 ] = this._basePos[ o + 1 ];
				this._wobbledPos[ o + 2 ] = this._basePos[ o + 2 ];

			}

			const wMod = wJitter > 0 ? Math.max( 0.25, 1.0 + _hashSigned( seed, frame, hashIdx, 3 ) * wJitter ) : 1.0;
			this._wobbledWidth[ i ] = this._baseWidth[ i ] * wMod;
			this._wobbledShade[ i ] = cGrain > 0 ? ( 1.0 - Math.abs( _hashSigned( seed, frame, hashIdx, 4 ) ) * cGrain ) : 1.0;

		}

	}

	/**
	 * Samples an interpolated spine record at normalized arc-length `targetU in [0, 1]`
	 * into `_trim*` slot `dstSlot`.
	 *
	 * @private
	 * @param {number} targetU - Normalized arc-length in `[0, 1]`.
	 * @param {number} dstSlot - Target index in `_trim*` scratch arrays.
	 */
	_sampleTrimPoint( targetU, dstSlot ) {

		const n = this.sampleCount;
		let lo = 0;
		let hi = n - 1;

		while ( hi - lo > 1 ) {

			const mid = ( lo + hi ) >> 1;
			if ( this._arcU[ mid ] <= targetU ) lo = mid;
			else hi = mid;

		}

		const u0 = this._arcU[ lo ];
		const u1 = this._arcU[ hi ];
		const span = u1 - u0;
		const f = span > 1e-9 ? MathUtils.clamp( ( targetU - u0 ) / span, 0, 1 ) : 0;

		const o0 = lo * 3;
		const o1 = hi * 3;
		const d = dstSlot * 3;

		this._trimPos[ d ] = this._wobbledPos[ o0 ] + ( this._wobbledPos[ o1 ] - this._wobbledPos[ o0 ] ) * f;
		this._trimPos[ d + 1 ] = this._wobbledPos[ o0 + 1 ] + ( this._wobbledPos[ o1 + 1 ] - this._wobbledPos[ o0 + 1 ] ) * f;
		this._trimPos[ d + 2 ] = this._wobbledPos[ o0 + 2 ] + ( this._wobbledPos[ o1 + 2 ] - this._wobbledPos[ o0 + 2 ] ) * f;

		let tx = this._baseTangent[ o0 ] + ( this._baseTangent[ o1 ] - this._baseTangent[ o0 ] ) * f;
		let ty = this._baseTangent[ o0 + 1 ] + ( this._baseTangent[ o1 + 1 ] - this._baseTangent[ o0 + 1 ] ) * f;
		let tz = this._baseTangent[ o0 + 2 ] + ( this._baseTangent[ o1 + 2 ] - this._baseTangent[ o0 + 2 ] ) * f;
		const tl = Math.hypot( tx, ty, tz );
		if ( tl > 1e-9 ) {

			tx /= tl;
			ty /= tl;
			tz /= tl;

		}

		this._trimTan[ d ] = tx;
		this._trimTan[ d + 1 ] = ty;
		this._trimTan[ d + 2 ] = tz;

		let sx = this._baseSide[ o0 ] + ( this._baseSide[ o1 ] - this._baseSide[ o0 ] ) * f;
		let sy = this._baseSide[ o0 + 1 ] + ( this._baseSide[ o1 + 1 ] - this._baseSide[ o0 + 1 ] ) * f;
		let sz = this._baseSide[ o0 + 2 ] + ( this._baseSide[ o1 + 2 ] - this._baseSide[ o0 + 2 ] ) * f;
		const sl = Math.hypot( sx, sy, sz );
		if ( sl > 1e-9 ) {

			sx /= sl;
			sy /= sl;
			sz /= sl;

		}

		this._trimSide[ d ] = sx;
		this._trimSide[ d + 1 ] = sy;
		this._trimSide[ d + 2 ] = sz;

		let nx = this._baseNormal[ o0 ] + ( this._baseNormal[ o1 ] - this._baseNormal[ o0 ] ) * f;
		let ny = this._baseNormal[ o0 + 1 ] + ( this._baseNormal[ o1 + 1 ] - this._baseNormal[ o0 + 1 ] ) * f;
		let nz = this._baseNormal[ o0 + 2 ] + ( this._baseNormal[ o1 + 2 ] - this._baseNormal[ o0 + 2 ] ) * f;
		const nl = Math.hypot( nx, ny, nz );
		if ( nl > 1e-9 ) {

			nx /= nl;
			ny /= nl;
			nz /= nl;

		}

		this._trimNorm[ d ] = nx;
		this._trimNorm[ d + 1 ] = ny;
		this._trimNorm[ d + 2 ] = nz;

		this._trimWidth[ dstSlot ] = this._wobbledWidth[ lo ] + ( this._wobbledWidth[ hi ] - this._wobbledWidth[ lo ] ) * f;
		this._trimShade[ dstSlot ] = this._wobbledShade[ lo ] + ( this._wobbledShade[ hi ] - this._wobbledShade[ lo ] ) * f;
		this._trimU[ dstSlot ] = targetU;

	}

	/**
	 * Rebuilds active ribbon/billboard vertex attributes in-place from `_wobbled*` and `[trimStart, trimEnd]`.
	 *
	 * @private
	 * @param {?Object} camera - Optional Three.js camera for `'billboard'` orientation.
	 */
	_rebuildMeshGeometry( camera ) {

		const n = this.sampleCount;
		const start = this.trimStart;
		const end = this.trimEnd;

		if ( n < 2 || end <= start + 1e-6 ) {

			this.geometry.setDrawRange( 0, 0 );
			this.visible = false;
			return;

		}

		this.visible = this._userVisible;

		// Build exact trimmed sample strip without swimming interior spine points
		let count = 0;
		const eps = 1e-6;

		if ( start <= eps && end >= 1.0 - eps ) {

			for ( let i = 0; i < n; i ++ ) {

				const o = i * 3;
				this._trimPos[ o ] = this._wobbledPos[ o ];
				this._trimPos[ o + 1 ] = this._wobbledPos[ o + 1 ];
				this._trimPos[ o + 2 ] = this._wobbledPos[ o + 2 ];
				this._trimTan[ o ] = this._baseTangent[ o ];
				this._trimTan[ o + 1 ] = this._baseTangent[ o + 1 ];
				this._trimTan[ o + 2 ] = this._baseTangent[ o + 2 ];
				this._trimSide[ o ] = this._baseSide[ o ];
				this._trimSide[ o + 1 ] = this._baseSide[ o + 1 ];
				this._trimSide[ o + 2 ] = this._baseSide[ o + 2 ];
				this._trimNorm[ o ] = this._baseNormal[ o ];
				this._trimNorm[ o + 1 ] = this._baseNormal[ o + 1 ];
				this._trimNorm[ o + 2 ] = this._baseNormal[ o + 2 ];
				this._trimWidth[ i ] = this._wobbledWidth[ i ];
				this._trimShade[ i ] = this._wobbledShade[ i ];
				this._trimU[ i ] = this._arcU[ i ];

			}

			count = n;

		} else {

			this._sampleTrimPoint( start, count ++ );

			for ( let i = 0; i < n; i ++ ) {

				const u = this._arcU[ i ];
				if ( u > start + eps && u < end - eps ) {

					const o = i * 3;
					const d = count * 3;
					this._trimPos[ d ] = this._wobbledPos[ o ];
					this._trimPos[ d + 1 ] = this._wobbledPos[ o + 1 ];
					this._trimPos[ d + 2 ] = this._wobbledPos[ o + 2 ];
					this._trimTan[ d ] = this._baseTangent[ o ];
					this._trimTan[ d + 1 ] = this._baseTangent[ o + 1 ];
					this._trimTan[ d + 2 ] = this._baseTangent[ o + 2 ];
					this._trimSide[ d ] = this._baseSide[ o ];
					this._trimSide[ d + 1 ] = this._baseSide[ o + 1 ];
					this._trimSide[ d + 2 ] = this._baseSide[ o + 2 ];
					this._trimNorm[ d ] = this._baseNormal[ o ];
					this._trimNorm[ d + 1 ] = this._baseNormal[ o + 1 ];
					this._trimNorm[ d + 2 ] = this._baseNormal[ o + 2 ];
					this._trimWidth[ count ] = this._wobbledWidth[ i ];
					this._trimShade[ count ] = this._wobbledShade[ i ];
					this._trimU[ count ] = u;
					count ++;

				}

			}

			this._sampleTrimPoint( end, count ++ );

		}

		// Optional camera transform into local space for billboard mode
		let useBillboard = false;

		if ( this.mode === 'billboard' && camera ) {

			camera.updateMatrixWorld();
			this.updateMatrixWorld();
			_vCamWorld.setFromMatrixPosition( camera.matrixWorld );
			_mInvWorld.copy( this.matrixWorld ).invert();
			_vCamLocal.copy( _vCamWorld ).applyMatrix4( _mInvWorld );
			useBillboard = true;

		}

		// Resolve base/onion-skin tinted color
		_tmpColor.copy( this.baseColor );

		if ( this._activeTint && this._activeTintAmount > 0 ) {

			_tmpColor.lerp( this._activeTint, this._activeTintAmount );

		}

		const cr = _tmpColor.r;
		const cg = _tmpColor.g;
		const cb = _tmpColor.b;

		const posArr = this.geometry.attributes.position.array;
		const normArr = this.geometry.attributes.normal.array;
		const uvArr = this.geometry.attributes.uv.array;
		const colArr = this.geometry.attributes.color.array;

		let minX = Infinity;
		let minY = Infinity;
		let minZ = Infinity;
		let maxX = - Infinity;
		let maxY = - Infinity;
		let maxZ = - Infinity;

		for ( let i = 0; i < count; i ++ ) {

			const o = i * 3;
			const px = this._trimPos[ o ];
			const py = this._trimPos[ o + 1 ];
			const pz = this._trimPos[ o + 2 ];
			const halfW = this._trimWidth[ i ] * 0.5;
			const shade = this._trimShade[ i ];
			const u = this._trimU[ i ];

			let sx;
			let sy;
			let sz;
			let nx;
			let ny;
			let nz;

			if ( useBillboard ) {

				_vTangent.set( this._trimTan[ o ], this._trimTan[ o + 1 ], this._trimTan[ o + 2 ] );
				_vToCam.set( _vCamLocal.x - px, _vCamLocal.y - py, _vCamLocal.z - pz );

				if ( _vToCam.lengthSq() > 1e-10 ) {

					_vToCam.normalize();
					_vSide.crossVectors( _vTangent, _vToCam );

					if ( _vSide.lengthSq() > 1e-10 ) {

						_vSide.normalize();
						_vNormal.crossVectors( _vSide, _vTangent ).normalize();
						sx = _vSide.x;
						sy = _vSide.y;
						sz = _vSide.z;
						nx = _vNormal.x;
						ny = _vNormal.y;
						nz = _vNormal.z;

					} else {

						sx = this._trimSide[ o ];
						sy = this._trimSide[ o + 1 ];
						sz = this._trimSide[ o + 2 ];
						nx = this._trimNorm[ o ];
						ny = this._trimNorm[ o + 1 ];
						nz = this._trimNorm[ o + 2 ];

					}

				} else {

					sx = this._trimSide[ o ];
					sy = this._trimSide[ o + 1 ];
					sz = this._trimSide[ o + 2 ];
					nx = this._trimNorm[ o ];
					ny = this._trimNorm[ o + 1 ];
					nz = this._trimNorm[ o + 2 ];

				}

			} else {

				sx = this._trimSide[ o ];
				sy = this._trimSide[ o + 1 ];
				sz = this._trimSide[ o + 2 ];
				nx = this._trimNorm[ o ];
				ny = this._trimNorm[ o + 1 ];
				nz = this._trimNorm[ o + 2 ];

			}

			const lx = px - sx * halfW;
			const ly = py - sy * halfW;
			const lz = pz - sz * halfW;
			const rx = px + sx * halfW;
			const ry = py + sy * halfW;
			const rz = pz + sz * halfW;

			const vL = i * 6;
			const vR = vL + 3;

			posArr[ vL ] = lx;
			posArr[ vL + 1 ] = ly;
			posArr[ vL + 2 ] = lz;
			posArr[ vR ] = rx;
			posArr[ vR + 1 ] = ry;
			posArr[ vR + 2 ] = rz;

			normArr[ vL ] = nx;
			normArr[ vL + 1 ] = ny;
			normArr[ vL + 2 ] = nz;
			normArr[ vR ] = nx;
			normArr[ vR + 1 ] = ny;
			normArr[ vR + 2 ] = nz;

			const uvL = i * 4;
			uvArr[ uvL ] = u;
			uvArr[ uvL + 1 ] = 0;
			uvArr[ uvL + 2 ] = u;
			uvArr[ uvL + 3 ] = 1;

			// Slight edge feather shade for chalk/marker tooth
			const edgeFactor = this.brush === 'MARKER' ? 0.94 : ( this.brush === 'CHALK' ? 0.90 : 1.0 );
			colArr[ vL ] = cr * shade * edgeFactor;
			colArr[ vL + 1 ] = cg * shade * edgeFactor;
			colArr[ vL + 2 ] = cb * shade * edgeFactor;
			colArr[ vR ] = cr * shade;
			colArr[ vR + 1 ] = cg * shade;
			colArr[ vR + 2 ] = cb * shade;

			if ( lx < minX ) minX = lx;
			if ( ly < minY ) minY = ly;
			if ( lz < minZ ) minZ = lz;
			if ( lx > maxX ) maxX = lx;
			if ( ly > maxY ) maxY = ly;
			if ( lz > maxZ ) maxZ = lz;

			if ( rx < minX ) minX = rx;
			if ( ry < minY ) minY = ry;
			if ( rz < minZ ) minZ = rz;
			if ( rx > maxX ) maxX = rx;
			if ( ry > maxY ) maxY = ry;
			if ( rz > maxZ ) maxZ = rz;

		}

		// Keep trailing spare trim-buffer slots populated with valid unit normals and last endpoint
		const lastIdx = count - 1;
		const lastVL = lastIdx * 6;
		const lastVR = lastVL + 3;
		const lastUV = lastIdx * 4;

		for ( let i = count; i < this._maxRenderSamples; i ++ ) {

			const vL = i * 6;
			const vR = vL + 3;
			posArr[ vL ] = posArr[ lastVL ];
			posArr[ vL + 1 ] = posArr[ lastVL + 1 ];
			posArr[ vL + 2 ] = posArr[ lastVL + 2 ];
			posArr[ vR ] = posArr[ lastVR ];
			posArr[ vR + 1 ] = posArr[ lastVR + 1 ];
			posArr[ vR + 2 ] = posArr[ lastVR + 2 ];

			normArr[ vL ] = normArr[ lastVL ];
			normArr[ vL + 1 ] = normArr[ lastVL + 1 ];
			normArr[ vL + 2 ] = normArr[ lastVL + 2 ];
			normArr[ vR ] = normArr[ lastVR ];
			normArr[ vR + 1 ] = normArr[ lastVR + 1 ];
			normArr[ vR + 2 ] = normArr[ lastVR + 2 ];

			const uvL = i * 4;
			uvArr[ uvL ] = uvArr[ lastUV ];
			uvArr[ uvL + 1 ] = 0;
			uvArr[ uvL + 2 ] = uvArr[ lastUV + 2 ];
			uvArr[ uvL + 3 ] = 1;

			colArr[ vL ] = colArr[ lastVL ];
			colArr[ vL + 1 ] = colArr[ lastVL + 1 ];
			colArr[ vL + 2 ] = colArr[ lastVL + 2 ];
			colArr[ vR ] = colArr[ lastVR ];
			colArr[ vR + 1 ] = colArr[ lastVR + 1 ];
			colArr[ vR + 2 ] = colArr[ lastVR + 2 ];

		}

		this.geometry.setDrawRange( 0, ( count - 1 ) * 6 );
		this.geometry.attributes.position.needsUpdate = true;
		this.geometry.attributes.normal.needsUpdate = true;
		this.geometry.attributes.uv.needsUpdate = true;
		this.geometry.attributes.color.needsUpdate = true;

		if ( minX <= maxX ) {

			this.geometry.boundingBox.min.set( minX, minY, minZ );
			this.geometry.boundingBox.max.set( maxX, maxY, maxZ );
			this.geometry.boundingBox.getBoundingSphere( this.geometry.boundingSphere );

		}

	}

	/**
	 * Syncs material opacity and transparency state from base opacity, brush preset, and layer/onion-skin opacity.
	 *
	 * @private
	 */
	_syncMaterialOpacity() {

		if ( ! this.material ) return;
		const eff = MathUtils.clamp( this.baseOpacity * this._brushSpec.opacityScale * this._layerOpacity, 0, 1 );
		this.material.opacity = eff;
		const isTransparent = eff < 0.999;

		if ( this.material.transparent !== isTransparent ) {

			this.material.transparent = isTransparent;
			this.material.depthWrite = ! isTransparent;
			this.material.needsUpdate = true;

		}

	}

	/**
	 * Sets the Trim-Path draw-on window `[start, end]` in normalized arc-length `[0, 1]`.
	 *
	 * @param {number} start - Trim start fraction in `[0, 1]`.
	 * @param {number} end - Trim end fraction in `[0, 1]`.
	 * @return {GreasePencilStroke} This stroke for chaining.
	 */
	setTrim( start, end ) {

		this.trimStart = MathUtils.clamp( Number.isFinite( start ) ? start : 0, 0, 1 );
		this.trimEnd = MathUtils.clamp( Number.isFinite( end ) ? end : 1, 0, 1 );
		this._rebuildMeshGeometry( this._lastCamera );
		return this;

	}

	/**
	 * Sets the deterministic stepped wobble frame for hand-drawn boiled-line animation.
	 *
	 * @param {number} steppedFrame - Integer stepped animation frame.
	 * @return {GreasePencilStroke} This stroke for chaining.
	 */
	setWobbleFrame( steppedFrame ) {

		const nextFrame = Math.floor( Number.isFinite( steppedFrame ) ? steppedFrame : 0 );
		this.wobbleFrame = nextFrame;
		this._applyWobbleToSpine();
		this._rebuildMeshGeometry( this._lastCamera );
		return this;

	}

	/**
	 * Updates stroke orientation for `'billboard'` mode against `camera` (no-op for `'ribbon'` unless forced).
	 *
	 * @param {?Object} [camera=null] - Active Three.js camera.
	 * @return {GreasePencilStroke} This stroke for chaining.
	 */
	update( camera = null ) {

		this._lastCamera = camera || null;

		if ( this.mode === 'billboard' ) {

			this._rebuildMeshGeometry( this._lastCamera );

		}

		return this;

	}

	/**
	 * Sets an internal layer opacity multiplier and optional onion-skin tint color.
	 *
	 * @private
	 * @param {number} opacityMultiplier - Layer/onion-skin opacity multiplier in `[0, 1]`.
	 * @param {?Color} [tintColor=null] - Optional onion-skin tint color.
	 * @param {number} [tintAmount=0] - Tint blend strength in `[0, 1]`.
	 */
	_applyLayerAppearance( opacityMultiplier, tintColor = null, tintAmount = 0 ) {

		this._layerOpacity = MathUtils.clamp( opacityMultiplier, 0, 1 );
		this._activeTint = tintColor;
		this._activeTintAmount = MathUtils.clamp( tintAmount, 0, 1 );
		this._syncMaterialOpacity();
		this._rebuildMeshGeometry( this._lastCamera );

	}

	/**
	 * Disposes owned stroke geometry and material cleanly.
	 */
	dispose() {

		if ( this.geometry ) {

			this.geometry.dispose();

		}

		if ( this._ownsMaterial && this.material && typeof this.material.dispose === 'function' ) {

			this.material.dispose();

		}

	}

}

// ---------------------------------------------------------------------------
// GreasePencil3D Container Group
// ---------------------------------------------------------------------------

/**
 * Blender-style 3D Grease Pencil drawing container (`Group` subclass).
 *
 * Manages multi-layer 3D vector strokes with per-layer Z-offsets, onion-skinning,
 * global or per-stroke Trim-Path draw-on animation, deterministic boiled-line wobble,
 * and automatic camera-facing billboard updates.
 *
 * @augments Group
 */
export class GreasePencil3D extends Group {

	/**
	 * Creates a new 3D Grease Pencil container group.
	 *
	 * @param {Object} [options={}] - Container configuration.
	 * @param {string} [options.name='GreasePencil3D'] - Group name.
	 * @param {number} [options.layerOffset=0.002] - Default Z-offset step per layer index.
	 * @param {number} [options.baseRenderOrder=0] - Starting renderOrder for layer 0.
	 */
	constructor( options = {} ) {

		super();

		const opts = options || {};
		this.name = opts.name || 'GreasePencil3D';
		this.isGreasePencil3D = true;

		this.layerOffset = opts.layerOffset !== undefined ? opts.layerOffset : 0.002;
		this.baseRenderOrder = opts.baseRenderOrder !== undefined ? opts.baseRenderOrder : 0;

		this.strokes = [];
		this.drawingLayers = new Map();
		this._layerOrder = [];
		this._onionSkinState = null;

		this.createLayer( 0, { zOffset: 0, opacity: 1.0, renderOrder: this.baseRenderOrder } );

	}

	/**
	 * Creates or returns a drawing layer with its own Z-offset, opacity, and `renderOrder`.
	 *
	 * @param {number|string} layerId - Layer index or name.
	 * @param {Object} [options={}] - Layer configuration.
	 * @param {number} [options.zOffset] - Depth offset along local Z (defaults to `orderIndex * layerOffset`).
	 * @param {number} [options.opacity=1.0] - Layer opacity multiplier in `[0, 1]`.
	 * @param {number} [options.renderOrder] - Explicit Three.js `renderOrder`.
	 * @param {boolean} [options.visible=true] - Initial visibility.
	 * @return {Object} Layer descriptor `{ id, group, zOffset, opacity, renderOrder, visible, strokes }`.
	 */
	createLayer( layerId, options = {} ) {

		if ( this.drawingLayers.has( layerId ) ) {

			return this.drawingLayers.get( layerId );

		}

		const opts = options || {};
		const orderIndex = typeof layerId === 'number' ? layerId : this._layerOrder.length;
		const zOffset = opts.zOffset !== undefined ? opts.zOffset : ( orderIndex * this.layerOffset );
		const opacity = MathUtils.clamp( opts.opacity !== undefined ? opts.opacity : 1.0, 0, 1 );
		const renderOrder = opts.renderOrder !== undefined ? opts.renderOrder : ( this.baseRenderOrder + this._layerOrder.length );
		const visible = opts.visible !== undefined ? Boolean( opts.visible ) : true;

		const group = new Group();
		group.name = `GPLayer_${ layerId }`;
		group.position.z = zOffset;
		group.visible = visible;
		this.add( group );

		const layer = {
			id: layerId,
			group,
			zOffset,
			opacity,
			renderOrder,
			visible,
			strokes: []
		};

		this.drawingLayers.set( layerId, layer );
		this._layerOrder.push( layerId );
		return layer;

	}

	/**
	 * Returns a layer descriptor by ID/name, or `null` if not found.
	 *
	 * @param {number|string} layerId - Layer identifier.
	 * @return {?Object} Layer descriptor or `null`.
	 */
	getLayer( layerId ) {

		return this.drawingLayers.get( layerId ) || null;

	}

	/**
	 * Updates a layer's Z-offset depth along local Z.
	 *
	 * @param {number|string} layerId - Layer identifier.
	 * @param {number} zOffset - New local Z offset.
	 * @return {GreasePencil3D} This container for chaining.
	 */
	setLayerOffset( layerId, zOffset ) {

		const layer = this.drawingLayers.get( layerId );

		if ( layer ) {

			layer.zOffset = zOffset;
			layer.group.position.z = zOffset;

		}

		return this;

	}

	/**
	 * Updates a layer's opacity multiplier across all strokes on that layer.
	 *
	 * @param {number|string} layerId - Layer identifier.
	 * @param {number} opacity - Opacity multiplier in `[0, 1]`.
	 * @return {GreasePencil3D} This container for chaining.
	 */
	setLayerOpacity( layerId, opacity ) {

		const layer = this.drawingLayers.get( layerId );

		if ( layer ) {

			layer.opacity = MathUtils.clamp( opacity, 0, 1 );

			for ( let i = 0; i < layer.strokes.length; i ++ ) {

				layer.strokes[ i ]._applyLayerAppearance( layer.opacity, null, 0 );

			}

		}

		return this;

	}

	/**
	 * Sets a layer's visibility cleanly.
	 *
	 * @param {number|string} layerId - Layer identifier.
	 * @param {boolean} visible - Desired visibility.
	 * @return {GreasePencil3D} This container for chaining.
	 */
	setLayerVisible( layerId, visible ) {

		const layer = this.drawingLayers.get( layerId );

		if ( layer ) {

			layer.visible = Boolean( visible );
			layer.group.visible = layer.visible;

		}

		return this;

	}

	/**
	 * Draws a new pressure-sensitive 3D vector stroke and adds it to the specified layer.
	 *
	 * @param {Array<Vector3|Array<number>|Object>} points - Ordered 3D control points.
	 * @param {Object} [options={}] - Stroke configuration forwarded to {@link GreasePencilStroke}.
	 * @return {GreasePencilStroke} The newly created stroke mesh.
	 */
	addStroke( points, options = {} ) {

		let pts = points;
		let opts = options || {};

		if ( ! Array.isArray( points ) && points && typeof points === 'object' && Array.isArray( points.points ) ) {

			pts = points.points;
			opts = points;

		}

		const layerId = opts.layer !== undefined ? opts.layer : 0;
		const layer = this.drawingLayers.has( layerId ) ? this.drawingLayers.get( layerId ) : this.createLayer( layerId );

		const stroke = new GreasePencilStroke( pts, opts );
		stroke.renderOrder = layer.renderOrder;

		if ( opts.zOffset !== undefined && opts.zOffset !== null ) {

			stroke.position.z = opts.zOffset;

		}

		if ( layer.opacity < 0.999 ) {

			stroke._applyLayerAppearance( layer.opacity, null, 0 );

		}

		layer.group.add( stroke );
		layer.strokes.push( stroke );
		this.strokes.push( stroke );

		if ( this._onionSkinState ) {

			this.setOnionSkin( this._onionSkinState.activeLayer, this._onionSkinState.options );

		}

		return stroke;

	}

	/**
	 * Removes and disposes a single stroke from this container.
	 *
	 * @param {GreasePencilStroke} stroke - Stroke to remove.
	 * @return {boolean} `true` if removed.
	 */
	removeStroke( stroke ) {

		const idx = this.strokes.indexOf( stroke );
		if ( idx < 0 ) return false;

		this.strokes.splice( idx, 1 );
		const layer = this.drawingLayers.get( stroke.layerId );

		if ( layer ) {

			const lIdx = layer.strokes.indexOf( stroke );
			if ( lIdx >= 0 ) layer.strokes.splice( lIdx, 1 );
			layer.group.remove( stroke );

		}

		stroke.dispose();
		return true;

	}

	/**
	 * Sets the Trim-Path draw-on range `[start, end]` across all strokes.
	 *
	 * @param {number} start - Trim start fraction in `[0, 1]`.
	 * @param {number} end - Trim end fraction in `[0, 1]`.
	 * @return {GreasePencil3D} This container for chaining.
	 */
	setTrim( start, end ) {

		for ( let i = 0; i < this.strokes.length; i ++ ) {

			this.strokes[ i ].setTrim( start, end );

		}

		return this;

	}

	/**
	 * Sets the deterministic stepped wobble frame across all strokes (boiled-line look).
	 *
	 * @param {number} steppedFrame - Integer stepped frame index.
	 * @return {GreasePencil3D} This container for chaining.
	 */
	setWobbleFrame( steppedFrame ) {

		for ( let i = 0; i < this.strokes.length; i ++ ) {

			this.strokes[ i ].setWobbleFrame( steppedFrame );

		}

		return this;

	}

	/**
	 * Convenience pure-time animation helper converting `timeSeconds` to a stepped wobble frame
	 * at `fps` (default `8` fps for classic Grease Pencil / Spider-Verse on-threes line boil).
	 *
	 * @param {number} timeSeconds - Timeline time in seconds.
	 * @param {Object} [options={}] - Playback options.
	 * @param {number} [options.fps=8] - Stepped wobble frame rate.
	 * @return {GreasePencil3D} This container for chaining.
	 */
	setTime( timeSeconds, options = {} ) {

		const fps = options && options.fps !== undefined ? Math.max( 0.001, options.fps ) : 8;
		const frame = Math.floor( ( Number.isFinite( timeSeconds ) ? timeSeconds : 0 ) * fps );
		return this.setWobbleFrame( frame );

	}

	/**
	 * Updates camera-facing orientation for all `'billboard'` strokes.
	 *
	 * @param {?Object} [camera=null] - Active Three.js camera.
	 * @return {GreasePencil3D} This container for chaining.
	 */
	update( camera = null ) {

		for ( let i = 0; i < this.strokes.length; i ++ ) {

			this.strokes[ i ].update( camera );

		}

		return this;

	}

	/**
	 * Enables Blender-style multi-layer onion-skinning centered on `activeLayer`.
	 * Layers before `activeLayer` tint toward `prevTint` with reduced opacity; layers after
	 * tint toward `nextTint`; layers outside `range` are hidden.
	 *
	 * @param {number|string} activeLayer - Currently focused layer ID/name.
	 * @param {Object} [options={}] - Onion-skin settings.
	 * @param {number} [options.prevOpacity=0.35] - Opacity multiplier for immediate previous layer.
	 * @param {number} [options.nextOpacity=0.25] - Opacity multiplier for immediate next layer.
	 * @param {number|string|Color} [options.prevTint=0x22c55e] - Tint color for previous layers (green).
	 * @param {number|string|Color} [options.nextTint=0x3b82f6] - Tint color for next layers (blue).
	 * @param {number} [options.tintStrength=0.65] - Tint blend factor in `[0, 1]`.
	 * @param {number} [options.range=1] - Number of neighboring layers visible on each side.
	 * @return {GreasePencil3D} This container for chaining.
	 */
	setOnionSkin( activeLayer, options = {} ) {

		const opts = options || {};
		const prevOpacity = MathUtils.clamp( opts.prevOpacity !== undefined ? opts.prevOpacity : 0.35, 0, 1 );
		const nextOpacity = MathUtils.clamp( opts.nextOpacity !== undefined ? opts.nextOpacity : 0.25, 0, 1 );
		const prevTint = new Color( opts.prevTint !== undefined ? opts.prevTint : 0x22c55e );
		const nextTint = new Color( opts.nextTint !== undefined ? opts.nextTint : 0x3b82f6 );
		const tintStrength = MathUtils.clamp( opts.tintStrength !== undefined ? opts.tintStrength : 0.65, 0, 1 );
		const range = Math.max( 0, Math.floor( opts.range !== undefined ? opts.range : 1 ) );

		const activeIdx = this._layerOrder.indexOf( activeLayer );
		if ( activeIdx < 0 ) return this;

		this._onionSkinState = { activeLayer, options: { ...opts } };

		for ( let idx = 0; idx < this._layerOrder.length; idx ++ ) {

			const lid = this._layerOrder[ idx ];
			const layer = this.drawingLayers.get( lid );
			const delta = idx - activeIdx;

			if ( delta === 0 ) {

				layer.group.visible = layer.visible;

				for ( let s = 0; s < layer.strokes.length; s ++ ) {

					layer.strokes[ s ]._applyLayerAppearance( layer.opacity, null, 0 );

				}

			} else if ( Math.abs( delta ) <= range ) {

				const dist = Math.abs( delta );
				const baseOp = delta < 0 ? prevOpacity : nextOpacity;
				const op = ( baseOp / dist ) * layer.opacity;
				const tint = delta < 0 ? prevTint : nextTint;
				layer.group.visible = layer.visible;

				for ( let s = 0; s < layer.strokes.length; s ++ ) {

					layer.strokes[ s ]._applyLayerAppearance( op, tint, tintStrength );

				}

			} else {

				layer.group.visible = false;

			}

		}

		return this;

	}

	/**
	 * Disables onion-skinning and restores every layer's original visibility, opacity, and stroke colors.
	 *
	 * @return {GreasePencil3D} This container for chaining.
	 */
	clearOnionSkin() {

		this._onionSkinState = null;

		for ( let idx = 0; idx < this._layerOrder.length; idx ++ ) {

			const layer = this.drawingLayers.get( this._layerOrder[ idx ] );
			layer.group.visible = layer.visible;

			for ( let s = 0; s < layer.strokes.length; s ++ ) {

				layer.strokes[ s ]._applyLayerAppearance( layer.opacity, null, 0 );

			}

		}

		return this;

	}

	/**
	 * Removes and disposes all strokes while keeping defined layers intact.
	 *
	 * @return {GreasePencil3D} This container for chaining.
	 */
	clear() {

		for ( let i = 0; i < this.strokes.length; i ++ ) {

			const stroke = this.strokes[ i ];
			if ( stroke.parent ) stroke.parent.remove( stroke );
			stroke.dispose();

		}

		this.strokes.length = 0;

		for ( const layer of this.drawingLayers.values() ) {

			layer.strokes.length = 0;

		}

		return this;

	}

	/**
	 * Disposes all owned stroke geometries and materials and clears all layers.
	 */
	dispose() {

		this.clear();

		for ( const layer of this.drawingLayers.values() ) {

			this.remove( layer.group );

		}

		this.drawingLayers.clear();
		this._layerOrder.length = 0;
		this._onionSkinState = null;

	}

}
