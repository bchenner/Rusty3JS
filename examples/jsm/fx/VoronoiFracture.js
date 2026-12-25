/**
 * Exact 3D Voronoi Convex Polyhedron Destruction & Fracture System for Rusty3JS v0.8.0.
 *
 * Implements exact 3D Sutherland-Hodgman convex cell clipping with watertight interior fracture
 * cap reconstruction, center-of-mass local shard centering, 5 deterministic fracture patterns
 * (`UNIFORM`, `RADIAL_IMPACT`, `BRICK_GRID`, `SHATTER_GLASS`, `CLUSTERED`), pure-time analytical
 * ballistic + multi-bounce ground simulation (`FracturedBody.evaluate( timeSeconds )`), and
 * seamless attachment to Rusty3JS's XPBD `PhysicsWorld` (`attachToPhysicsWorld`).
 *
 * Automatically accelerates cell clipping through WebAssembly (`wasmFractureVoronoiBox`)
 * when available, with a 100% numerically equivalent pure-JavaScript fallback.
 *
 * 100% WebGL + WebGPU safe (imports strictly from `'three'` and `'../wasm/RustyWasmCore.js'`).
 *
 * @module VoronoiFracture
 */

import {
	BufferAttribute,
	BufferGeometry,
	Group,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	Quaternion,
	Vector3
} from 'three';

import * as RustyWasm from '../wasm/RustyWasmCore.js';

const TWO_PI = Math.PI * 2;
const CLIP_EPS = 1e-7;
const REST_BOUNCE_SLEEP_VEL = 0.08;
const MAX_ANALYTICAL_BOUNCES = 14;

// Module-scoped scratch objects (zero per-frame heap allocations)
const _v1 = /*@__PURE__*/ new Vector3();
const _v2 = /*@__PURE__*/ new Vector3();
const _q1 = /*@__PURE__*/ new Quaternion();
const _q2 = /*@__PURE__*/ new Quaternion();
const _m1 = /*@__PURE__*/ new Matrix4();
const _rotMat = new Float32Array( 9 );
const _invInertia = new Float32Array( 3 );

/**
 * Frozen catalog of deterministic 3D Voronoi fracture seed distribution patterns.
 *
 * @constant
 * @type {Readonly<{ UNIFORM: string, RADIAL_IMPACT: string, BRICK_GRID: string, SHATTER_GLASS: string, CLUSTERED: string }>}
 */
export const FRACTURE_PATTERNS = Object.freeze( {
	UNIFORM: 'UNIFORM',
	RADIAL_IMPACT: 'RADIAL_IMPACT',
	BRICK_GRID: 'BRICK_GRID',
	SHATTER_GLASS: 'SHATTER_GLASS',
	CLUSTERED: 'CLUSTERED'
} );

/**
 * Active Rust/WASM fracture bridge function (`null` forces pure-JS fallback).
 *
 * @private
 * @type {?Function}
 */
let _fractureWasmBridge = typeof RustyWasm.wasmFractureVoronoiBox === 'function'
	? RustyWasm.wasmFractureVoronoiBox
	: null;

/**
 * Registers or clears the WebAssembly Voronoi fracture bridge function.
 * Pass `null` to force the pure-JavaScript Sutherland-Hodgman fallback.
 *
 * @param {?Function} fn - WASM fracture bridge `( sx, sy, sz, seeds, seedCount ) => result | null`, or `null`.
 */
export function setFractureWasmBridge( fn ) {

	_fractureWasmBridge = typeof fn === 'function' ? fn : null;

}

/**
 * Returns the active WebAssembly Voronoi fracture bridge, or `null` when using pure JS.
 *
 * @return {?Function} Active WASM bridge function or `null`.
 */
export function getFractureWasmBridge() {

	return _fractureWasmBridge;

}

/**
 * Deterministic Mulberry32 PRNG returning floats in `[0, 1)`.
 *
 * @private
 * @param {number} seed - Integer seed.
 * @return {Function} Next-float PRNG closure.
 */
function _mulberry32( seed ) {

	let a = ( seed | 0 ) >>> 0;

	return function next() {

		a = ( a + 0x6d2b79f5 ) >>> 0;
		let t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

/**
 * Parses a box size specification into positive finite `[ sx, sy, sz ]`.
 *
 * @private
 * @param {Array<number>|Vector3|number|undefined} boxSize - Dimensions specification.
 * @return {[ number, number, number ]} Validated `[ sx, sy, sz ]`.
 */
function _parseBoxSize( boxSize ) {

	if ( typeof boxSize === 'number' && Number.isFinite( boxSize ) ) {

		const s = Math.max( 1e-3, Math.abs( boxSize ) );
		return [ s, s, s ];

	}

	if ( Array.isArray( boxSize ) ) {

		const sx = ( typeof boxSize[ 0 ] === 'number' && Number.isFinite( boxSize[ 0 ] ) ) ? Math.max( 1e-3, Math.abs( boxSize[ 0 ] ) ) : 1;
		const sy = ( typeof boxSize[ 1 ] === 'number' && Number.isFinite( boxSize[ 1 ] ) ) ? Math.max( 1e-3, Math.abs( boxSize[ 1 ] ) ) : 1;
		const sz = ( typeof boxSize[ 2 ] === 'number' && Number.isFinite( boxSize[ 2 ] ) ) ? Math.max( 1e-3, Math.abs( boxSize[ 2 ] ) ) : 1;
		return [ sx, sy, sz ];

	}

	if ( boxSize && typeof boxSize === 'object' ) {

		const sx = ( typeof boxSize.x === 'number' && Number.isFinite( boxSize.x ) ) ? Math.max( 1e-3, Math.abs( boxSize.x ) ) : 1;
		const sy = ( typeof boxSize.y === 'number' && Number.isFinite( boxSize.y ) ) ? Math.max( 1e-3, Math.abs( boxSize.y ) ) : 1;
		const sz = ( typeof boxSize.z === 'number' && Number.isFinite( boxSize.z ) ) ? Math.max( 1e-3, Math.abs( boxSize.z ) ) : 1;
		return [ sx, sy, sz ];

	}

	return [ 1, 1, 1 ];

}

/**
 * Reads a 3D vector from an Array, Vector3, or scalar Y fallback into `target`.
 *
 * @private
 * @param {Array<number>|Object|number|undefined} input - Input value.
 * @param {number} fx - Fallback X.
 * @param {number} fy - Fallback Y.
 * @param {number} fz - Fallback Z.
 * @param {Vector3} target - Output Vector3.
 * @param {boolean} [scalarAsY=false] - When `true`, a scalar number sets `( 0, input, 0 )`.
 * @return {Vector3} Populated `target`.
 */
function _readVec3( input, fx, fy, fz, target, scalarAsY = false ) {

	if ( scalarAsY && typeof input === 'number' && Number.isFinite( input ) ) {

		target.set( 0, input, 0 );
		return target;

	}

	if ( Array.isArray( input ) ) {

		target.set(
			Number.isFinite( input[ 0 ] ) ? input[ 0 ] : fx,
			Number.isFinite( input[ 1 ] ) ? input[ 1 ] : fy,
			Number.isFinite( input[ 2 ] ) ? input[ 2 ] : fz
		);
		return target;

	}

	if ( input && typeof input === 'object' ) {

		target.set(
			Number.isFinite( input.x ) ? input.x : fx,
			Number.isFinite( input.y ) ? input.y : fy,
			Number.isFinite( input.z ) ? input.z : fz
		);
		return target;

	}

	target.set( fx, fy, fz );
	return target;

}

/**
 * Resolves and validates a fracture pattern name against {@link FRACTURE_PATTERNS}.
 *
 * @private
 * @param {string|undefined} pattern - Pattern name.
 * @return {string} Validated pattern key.
 */
function _resolvePattern( pattern ) {

	if ( pattern === undefined || pattern === null ) return FRACTURE_PATTERNS.UNIFORM;

	const key = String( pattern ).trim().toUpperCase();

	if ( ! FRACTURE_PATTERNS[ key ] ) {

		const available = Object.keys( FRACTURE_PATTERNS ).join( ', ' );
		throw new Error( `VoronoiFracture: Unknown fracture pattern "${ pattern }". Available patterns: ${ available }.` );

	}

	return FRACTURE_PATTERNS[ key ];

}

/**
 * Generates deterministic 3D Voronoi seed points inside a centered box of dimensions `boxSize`
 * using a Mulberry32 PRNG across all 5 {@link FRACTURE_PATTERNS}.
 *
 * @param {Array<number>|Vector3|number} [boxSize=[ 1, 1, 1 ]] - Box dimensions `[ sx, sy, sz ]`.
 * @param {number} [count=16] - Number of Voronoi cells to generate.
 * @param {Object} [options={}] - Seed distribution options.
 * @param {string} [options.pattern='UNIFORM'] - Pattern from {@link FRACTURE_PATTERNS}.
 * @param {Array<number>|Vector3} [options.impactPoint=[ 0, 0, 0 ]] - Impact center for `RADIAL_IMPACT` / `SHATTER_GLASS`.
 * @param {number} [options.seed=1337] - Deterministic PRNG seed.
 * @param {number} [options.clusterCount=3] - Number of fracture clusters for `CLUSTERED`.
 * @param {number} [options.jitter=0.18] - Grid jitter ratio for `BRICK_GRID`.
 * @return {Float32Array} Flat `[ x0, y0, z0, ... ]` seed coordinates (`count * 3` floats).
 */
export function generateVoronoiSeeds( boxSize = [ 1, 1, 1 ], count = 16, options = {} ) {

	const [ sx, sy, sz ] = _parseBoxSize( boxSize );
	const n = Math.max( 1, Math.floor( Number.isFinite( count ) ? count : 16 ) );
	const opts = options || {};
	const pattern = _resolvePattern( opts.pattern );
	const seedInt = Number.isFinite( opts.seed ) ? ( opts.seed | 0 ) : 1337;
	const rng = _mulberry32( seedInt );

	const hx = sx * 0.5;
	const hy = sy * 0.5;
	const hz = sz * 0.5;
	const pad = 0.96;
	const ixMax = hx * pad;
	const iyMax = hy * pad;
	const izMax = hz * pad;

	const impact = _readVec3( opts.impactPoint, 0, 0, 0, new Vector3() );
	const impX = Math.max( - ixMax, Math.min( ixMax, impact.x ) );
	const impY = Math.max( - iyMax, Math.min( iyMax, impact.y ) );
	const impZ = Math.max( - izMax, Math.min( izMax, impact.z ) );

	const seeds = new Float32Array( n * 3 );

	if ( pattern === FRACTURE_PATTERNS.RADIAL_IMPACT ) {

		const maxRadius = Math.hypot( sx, sy, sz ) * 0.55;

		for ( let i = 0; i < n; i ++ ) {

			// Concentric radial falloff: denser fine splinters near impactPoint, larger chunks outward
			const u = ( i + 0.35 + 0.65 * rng() ) / n;
			const r = maxRadius * u * u;
			const cosTheta = 2.0 * rng() - 1.0;
			const sinTheta = Math.sqrt( Math.max( 0.0, 1.0 - cosTheta * cosTheta ) );
			const phi = TWO_PI * rng();

			const dx = r * sinTheta * Math.cos( phi );
			const dy = r * cosTheta;
			const dz = r * sinTheta * Math.sin( phi );

			const o = i * 3;
			seeds[ o ] = Math.max( - ixMax, Math.min( ixMax, impX + dx * ( sx / Math.max( 1e-3, maxRadius * 1.4 ) ) ) );
			seeds[ o + 1 ] = Math.max( - iyMax, Math.min( iyMax, impY + dy * ( sy / Math.max( 1e-3, maxRadius * 1.4 ) ) ) );
			seeds[ o + 2 ] = Math.max( - izMax, Math.min( izMax, impZ + dz * ( sz / Math.max( 1e-3, maxRadius * 1.4 ) ) ) );

		}

	} else if ( pattern === FRACTURE_PATTERNS.BRICK_GRID ) {

		const jitter = Number.isFinite( opts.jitter ) ? Math.max( 0, Math.min( 0.45, opts.jitter ) ) : 0.14;
		const vol = sx * sy * sz;
		const cellLen = Math.cbrt( vol / n );

		let nx = Math.max( 1, Math.round( sx / Math.max( 1e-3, cellLen ) ) );
		let ny = Math.max( 1, Math.round( sy / Math.max( 1e-3, cellLen ) ) );
		let nz = Math.max( 1, Math.round( sz / Math.max( 1e-3, cellLen ) ) );

		while ( nx * ny * nz < n ) {

			const rx = sx / nx;
			const ry = sy / ny;
			const rz = sz / nz;
			if ( rx >= ry && rx >= rz ) nx ++;
			else if ( ry >= rx && ry >= rz ) ny ++;
			else nz ++;

		}

		const stepX = sx / nx;
		const stepY = sy / ny;
		const stepZ = sz / nz;
		const totalCells = nx * ny * nz;
		const cellOrder = new Uint32Array( totalCells );

		for ( let c = 0; c < totalCells; c ++ ) cellOrder[ c ] = c;

		// Deterministic Fisher-Yates shuffle only if we have excess grid cells to subsample evenly
		if ( totalCells > n ) {

			for ( let c = totalCells - 1; c > 0; c -- ) {

				const k = Math.floor( rng() * ( c + 1 ) );
				const tmp = cellOrder[ c ];
				cellOrder[ c ] = cellOrder[ k ];
				cellOrder[ k ] = tmp;

			}

		}

		for ( let i = 0; i < n; i ++ ) {

			const cid = cellOrder[ i % totalCells ];
			const iz = Math.floor( cid / ( nx * ny ) );
			const rem = cid - iz * nx * ny;
			const iy = Math.floor( rem / nx );
			const ix = rem - iy * nx;

			// Running-bond masonry stagger on alternating rows
			const rowStagger = ( ( iy & 1 ) === 1 && nx > 1 ) ? 0.35 * stepX : 0.0;
			let px = - hx + ( ix + 0.5 ) * stepX + rowStagger + ( rng() - 0.5 ) * stepX * jitter;
			if ( px > ixMax ) px -= sx * 0.92;
			const py = - hy + ( iy + 0.5 ) * stepY + ( rng() - 0.5 ) * stepY * jitter;
			const pz = - hz + ( iz + 0.5 ) * stepZ + ( rng() - 0.5 ) * stepZ * jitter;

			const o = i * 3;
			seeds[ o ] = Math.max( - ixMax, Math.min( ixMax, px ) );
			seeds[ o + 1 ] = Math.max( - iyMax, Math.min( iyMax, py ) );
			seeds[ o + 2 ] = Math.max( - izMax, Math.min( izMax, pz ) );

		}

	} else if ( pattern === FRACTURE_PATTERNS.SHATTER_GLASS ) {

		// Identify the thinnest axis so spider-web radial cracks span cleanly through the pane
		let thinAxis = 2;
		if ( sx <= sy && sx <= sz ) thinAxis = 0;
		else if ( sy <= sx && sy <= sz ) thinAxis = 1;

		const rings = Math.max( 2, Math.round( Math.sqrt( n * 0.45 ) ) );
		const spokesBase = Math.max( 3, Math.ceil( n / rings ) );
		const angleOffset = rng() * TWO_PI;

		const extU = thinAxis === 0 ? hy : hx;
		const extV = thinAxis === 2 ? hy : hz;
		const extW = thinAxis === 0 ? hx : ( thinAxis === 1 ? hy : hz );
		const impU = thinAxis === 0 ? impY : impX;
		const impV = thinAxis === 2 ? impY : impZ;
		const impW = thinAxis === 0 ? impX : ( thinAxis === 1 ? impY : impZ );

		for ( let i = 0; i < n; i ++ ) {

			let uCoord;
			let vCoord;
			let wCoord;

			if ( i === 0 ) {

				uCoord = impU;
				vCoord = impV;
				wCoord = impW * 0.2;

			} else {

				const idx = i - 1;
				const ringIdx = Math.min( rings - 1, Math.floor( idx / spokesBase ) );
				const spokeIdx = idx % spokesBase;
				const ringFrac = ( ringIdx + 0.45 + 0.45 * rng() ) / rings;
				const radialCurve = ringFrac * ringFrac * 0.85 + ringFrac * 0.15;
				const theta = angleOffset + ( ( spokeIdx + ( ringIdx * 0.37 ) + ( rng() - 0.5 ) * 0.32 ) / spokesBase ) * TWO_PI;

				uCoord = impU + Math.cos( theta ) * radialCurve * extU * 1.15;
				vCoord = impV + Math.sin( theta ) * radialCurve * extV * 1.15;
				wCoord = impW * 0.15 + ( rng() - 0.5 ) * extW * 0.25;

			}

			uCoord = Math.max( - extU * pad, Math.min( extU * pad, uCoord ) );
			vCoord = Math.max( - extV * pad, Math.min( extV * pad, vCoord ) );
			wCoord = Math.max( - extW * pad, Math.min( extW * pad, wCoord ) );

			const o = i * 3;

			if ( thinAxis === 0 ) {

				seeds[ o ] = wCoord;
				seeds[ o + 1 ] = uCoord;
				seeds[ o + 2 ] = vCoord;

			} else if ( thinAxis === 1 ) {

				seeds[ o ] = uCoord;
				seeds[ o + 1 ] = wCoord;
				seeds[ o + 2 ] = vCoord;

			} else {

				seeds[ o ] = uCoord;
				seeds[ o + 1 ] = vCoord;
				seeds[ o + 2 ] = wCoord;

			}

		}

	} else if ( pattern === FRACTURE_PATTERNS.CLUSTERED ) {

		const k = Math.max( 2, Math.min( n, Math.floor( Number.isFinite( opts.clusterCount ) ? opts.clusterCount : Math.max( 3, Math.round( Math.sqrt( n ) * 0.75 ) ) ) ) );
		const centers = new Float32Array( k * 3 );

		for ( let c = 0; c < k; c ++ ) {

			const co = c * 3;
			centers[ co ] = ( rng() * 2 - 1 ) * ixMax * 0.78;
			centers[ co + 1 ] = ( rng() * 2 - 1 ) * iyMax * 0.78;
			centers[ co + 2 ] = ( rng() * 2 - 1 ) * izMax * 0.78;

		}

		const spreadX = sx * 0.22;
		const spreadY = sy * 0.22;
		const spreadZ = sz * 0.22;

		for ( let i = 0; i < n; i ++ ) {

			const c = i % k;
			const co = c * 3;
			// Triangular (pseudo-Gaussian) offset around cluster nucleus
			const gx = ( rng() + rng() - 1.0 ) * spreadX;
			const gy = ( rng() + rng() - 1.0 ) * spreadY;
			const gz = ( rng() + rng() - 1.0 ) * spreadZ;

			const o = i * 3;
			seeds[ o ] = Math.max( - ixMax, Math.min( ixMax, centers[ co ] + gx ) );
			seeds[ o + 1 ] = Math.max( - iyMax, Math.min( iyMax, centers[ co + 1 ] + gy ) );
			seeds[ o + 2 ] = Math.max( - izMax, Math.min( izMax, centers[ co + 2 ] + gz ) );

		}

	} else {

		// UNIFORM: deterministic uniform volume sampling
		for ( let i = 0; i < n; i ++ ) {

			const o = i * 3;
			seeds[ o ] = ( rng() * 2 - 1 ) * ixMax;
			seeds[ o + 1 ] = ( rng() * 2 - 1 ) * iyMax;
			seeds[ o + 2 ] = ( rng() * 2 - 1 ) * izMax;

		}

	}

	// Ensure no two seeds coincide exactly (prevents degenerate zero-distance bisector planes)
	const minDistSq = 1e-8 * Math.max( 1e-4, sx * sx + sy * sy + sz * sz );

	for ( let i = 0; i < n; i ++ ) {

		const oi = i * 3;

		for ( let j = 0; j < i; j ++ ) {

			const oj = j * 3;
			const dx = seeds[ oi ] - seeds[ oj ];
			const dy = seeds[ oi + 1 ] - seeds[ oj + 1 ];
			const dz = seeds[ oi + 2 ] - seeds[ oj + 2 ];

			if ( dx * dx + dy * dy + dz * dz < minDistSq ) {

				const nudge = ( ( i % 7 ) + 1 ) * 1e-3;
				seeds[ oi ] = Math.max( - ixMax, Math.min( ixMax, seeds[ oi ] + ( rng() - 0.5 ) * sx * nudge ) );
				seeds[ oi + 1 ] = Math.max( - iyMax, Math.min( iyMax, seeds[ oi + 1 ] + ( rng() - 0.5 ) * sy * nudge ) );
				seeds[ oi + 2 ] = Math.max( - izMax, Math.min( izMax, seeds[ oi + 2 ] + ( rng() - 0.5 ) * sz * nudge ) );

			}

		}

	}

	return seeds;

}

// ---------------------------------------------------------------------------
// Exact 3D Sutherland-Hodgman Convex Polyhedron Voronoi Clipper (Pure-JS)
// Gives the same numbers as rust/rusty3js-wasm/smp/fracture.smp
// ---------------------------------------------------------------------------

function _dot3( a, b ) {

	return a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ];

}

function _sub3( a, b ) {

	return [ a[ 0 ] - b[ 0 ], a[ 1 ] - b[ 1 ], a[ 2 ] - b[ 2 ] ];

}

function _cross3( a, b ) {

	return [
		a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ],
		a[ 2 ] * b[ 0 ] - a[ 0 ] * b[ 2 ],
		a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ]
	];

}

function _norm3( v ) {

	const l = Math.sqrt( v[ 0 ] * v[ 0 ] + v[ 1 ] * v[ 1 ] + v[ 2 ] * v[ 2 ] );
	if ( l > 1e-12 ) return [ v[ 0 ] / l, v[ 1 ] / l, v[ 2 ] / l ];
	return [ 0.0, 1.0, 0.0 ];

}

function _buildBoxFaces( hx, hy, hz ) {

	return [
		// +X
		[[ hx, - hy, hz ], [ hx, - hy, - hz ], [ hx, hy, - hz ], [ hx, hy, hz ]],
		// -X
		[[ - hx, - hy, - hz ], [ - hx, - hy, hz ], [ - hx, hy, hz ], [ - hx, hy, - hz ]],
		// +Y
		[[ - hx, hy, hz ], [ hx, hy, hz ], [ hx, hy, - hz ], [ - hx, hy, - hz ]],
		// -Y
		[[ - hx, - hy, - hz ], [ hx, - hy, - hz ], [ hx, - hy, hz ], [ - hx, - hy, hz ]],
		// +Z
		[[ - hx, - hy, hz ], [ hx, - hy, hz ], [ hx, hy, hz ], [ - hx, hy, hz ]],
		// -Z
		[[ hx, - hy, - hz ], [ - hx, - hy, - hz ], [ - hx, hy, - hz ], [ hx, hy, - hz ]]
	];

}

/**
 * How far the furthest corner is from a point, squared.
 *
 * @private
 * @param {Array<Array<Array<number>>>} faces - Faces of the polyhedron.
 * @param {Array<number>} from - The point.
 * @return {number} The squared distance.
 */
function _reachSq( faces, from ) {

	let reachSq = 0;

	for ( const face of faces ) {

		for ( const p of face ) {

			const x = p[ 0 ] - from[ 0 ], y = p[ 1 ] - from[ 1 ], z = p[ 2 ] - from[ 2 ];
			reachSq = Math.max( reachSq, x * x + y * y + z * z );

		}

	}

	return reachSq;

}

function _clipConvexPolyhedron( faces, planePt, planeN ) {

	if ( ! faces.some( ( face ) => face.some( ( p ) => _dot3( _sub3( p, planePt ), planeN ) > CLIP_EPS ) ) ) return faces;

	const newFaces = [];
	const capPts = [];

	for ( let f = 0; f < faces.length; f ++ ) {

		const face = faces[ f ];
		const m = face.length;
		if ( m < 3 ) continue;

		const outPoly = [];
		let prev = face[ m - 1 ];
		let prevD = _dot3( _sub3( prev, planePt ), planeN );

		for ( let k = 0; k < m; k ++ ) {

			const curr = face[ k ];
			const currD = _dot3( _sub3( curr, planePt ), planeN );
			const prevIn = prevD <= CLIP_EPS;
			const currIn = currD <= CLIP_EPS;

			if ( prevIn && currIn ) {

				outPoly.push( curr );
				if ( Math.abs( currD ) <= CLIP_EPS * 10.0 ) capPts.push( curr );

			} else if ( prevIn && ! currIn ) {

				const denom = prevD - currD;
				const t = Math.abs( denom ) > 1e-12 ? Math.max( 0.0, Math.min( 1.0, prevD / denom ) ) : 0.5;
				const hit = [
					prev[ 0 ] + ( curr[ 0 ] - prev[ 0 ] ) * t,
					prev[ 1 ] + ( curr[ 1 ] - prev[ 1 ] ) * t,
					prev[ 2 ] + ( curr[ 2 ] - prev[ 2 ] ) * t
				];
				outPoly.push( hit );
				capPts.push( hit );

			} else if ( ! prevIn && currIn ) {

				const denom = prevD - currD;
				const t = Math.abs( denom ) > 1e-12 ? Math.max( 0.0, Math.min( 1.0, prevD / denom ) ) : 0.5;
				const hit = [
					prev[ 0 ] + ( curr[ 0 ] - prev[ 0 ] ) * t,
					prev[ 1 ] + ( curr[ 1 ] - prev[ 1 ] ) * t,
					prev[ 2 ] + ( curr[ 2 ] - prev[ 2 ] ) * t
				];
				outPoly.push( hit );
				capPts.push( hit );
				outPoly.push( curr );

			}

			prev = curr;
			prevD = currD;

		}

		// Deduplicate consecutive near-identical vertices
		const clean = [];

		for ( let k = 0; k < outPoly.length; k ++ ) {

			const p = outPoly[ k ];

			if ( clean.length > 0 ) {

				const d = _sub3( p, clean[ clean.length - 1 ] );
				if ( _dot3( d, d ) < 1e-10 ) continue;

			}

			clean.push( p );

		}

		if ( clean.length >= 3 ) {

			const d = _sub3( clean[ 0 ], clean[ clean.length - 1 ] );
			if ( _dot3( d, d ) < 1e-10 ) clean.pop();

		}

		if ( clean.length >= 3 ) {

			newFaces.push( clean );

		}

	}

	// Reconstruct watertight interior fracture cap polygon on the bisector clipping plane
	if ( capPts.length >= 3 ) {

		const unique = [];

		for ( let i = 0; i < capPts.length; i ++ ) {

			const p = capPts[ i ];
			let dup = false;

			for ( let j = 0; j < unique.length; j ++ ) {

				const d = _sub3( p, unique[ j ] );

				if ( _dot3( d, d ) < 1e-9 ) {

					dup = true;
					break;

				}

			}

			if ( ! dup ) unique.push( p );

		}

		if ( unique.length >= 3 ) {

			const inv = 1.0 / unique.length;
			let cx = 0.0;
			let cy = 0.0;
			let cz = 0.0;

			for ( let i = 0; i < unique.length; i ++ ) {

				cx += unique[ i ][ 0 ] * inv;
				cy += unique[ i ][ 1 ] * inv;
				cz += unique[ i ][ 2 ] * inv;

			}

			const center = [ cx, cy, cz ];
			const refAxis = Math.abs( planeN[ 0 ] ) < 0.85 ? [ 1.0, 0.0, 0.0 ] : [ 0.0, 1.0, 0.0 ];
			const uAxis = _norm3( _cross3( planeN, refAxis ) );
			const vAxis = _norm3( _cross3( planeN, uAxis ) );

			const keyed = new Array( unique.length );

			for ( let i = 0; i < unique.length; i ++ ) {

				const p = unique[ i ];
				const rel = _sub3( p, center );
				const ang = Math.atan2( _dot3( rel, vAxis ), _dot3( rel, uAxis ) );
				keyed[ i ] = { ang, p };

			}

			keyed.sort( ( a, b ) => a.ang - b.ang );

			const capPoly = new Array( keyed.length );
			for ( let i = 0; i < keyed.length; i ++ ) capPoly[ i ] = keyed[ i ].p;
			newFaces.push( capPoly );

		}

	}

	return newFaces;

}

/**
 * Pure-JS exact 3D Sutherland-Hodgman Voronoi box fracture matching `wasmFractureVoronoiBox`.
 *
 * @private
 * @param {number} sx - Box width.
 * @param {number} sy - Box height.
 * @param {number} sz - Box depth.
 * @param {Float32Array} seeds - Flat `[ x0, y0, z0, ... ]` seed buffer.
 * @param {number} seedCount - Number of seeds.
 * @return {Object} Packed buffer result identical in shape to `wasmFractureVoronoiBox`.
 */
function _fractureBoxVoronoiJS( sx, sy, sz, seeds, seedCount ) {

	const hx = Math.max( 1e-3, Math.abs( sx ) ) * 0.5;
	const hy = Math.max( 1e-3, Math.abs( sy ) ) * 0.5;
	const hz = Math.max( 1e-3, Math.abs( sz ) ) * 0.5;
	const invSx = 1.0 / ( hx * 2.0 );
	const invSy = 1.0 / ( hy * 2.0 );
	const invSz = 1.0 / ( hz * 2.0 );

	const posList = [];
	const normList = [];
	const uvList = [];
	const shardOffsets = new Uint32Array( seedCount );
	const shardCounts = new Uint32Array( seedCount );
	const centroids = new Float32Array( seedCount * 3 );
	const volumes = new Float32Array( seedCount );

	let vertCursor = 0;

	for ( let i = 0; i < seedCount; i ++ ) {

		const si = [ seeds[ i * 3 ], seeds[ i * 3 + 1 ], seeds[ i * 3 + 2 ] ];
		let faces = _buildBoxFaces( hx, hy, hz );
		let reachSq = _reachSq( faces, si );

		for ( let j = 0; j < seedCount; j ++ ) {

			if ( i === j ) continue;

			const sj = [ seeds[ j * 3 ], seeds[ j * 3 + 1 ], seeds[ j * 3 + 2 ] ];
			const diff = _sub3( sj, si );
			const lenSq = _dot3( diff, diff );
			if ( lenSq < 1e-10 || lenSq * 0.25 > reachSq ) continue; // the plane is too far away to cut

			const invLen = 1.0 / Math.sqrt( lenSq );
			const n = [ diff[ 0 ] * invLen, diff[ 1 ] * invLen, diff[ 2 ] * invLen ];
			const mid = [
				( si[ 0 ] + sj[ 0 ] ) * 0.5,
				( si[ 1 ] + sj[ 1 ] ) * 0.5,
				( si[ 2 ] + sj[ 2 ] ) * 0.5
			];

			const clipped = _clipConvexPolyhedron( faces, mid, n );
			if ( clipped === faces ) continue;

			faces = clipped;
			reachSq = _reachSq( faces, si );
			if ( faces.length === 0 ) break;

		}

		let cx = 0.0;
		let cy = 0.0;
		let cz = 0.0;
		let cCnt = 0;

		for ( let f = 0; f < faces.length; f ++ ) {

			const face = faces[ f ];

			for ( let k = 0; k < face.length; k ++ ) {

				cx += face[ k ][ 0 ];
				cy += face[ k ][ 1 ];
				cz += face[ k ][ 2 ];
				cCnt ++;

			}

		}

		if ( cCnt === 0 ) {

			shardOffsets[ i ] = vertCursor;
			shardCounts[ i ] = 0;
			centroids[ i * 3 ] = si[ 0 ];
			centroids[ i * 3 + 1 ] = si[ 1 ];
			centroids[ i * 3 + 2 ] = si[ 2 ];
			volumes[ i ] = 0.0;
			continue;

		}

		const invC = 1.0 / cCnt;
		const centroid = [ cx * invC, cy * invC, cz * invC ];
		const startVert = vertCursor;
		let volAcc = 0.0;

		for ( let f = 0; f < faces.length; f ++ ) {

			const face = faces[ f ];
			if ( face.length < 3 ) continue;

			const v0 = _sub3( face[ 0 ], centroid );
			let fnrm = _norm3( _cross3( _sub3( face[ 1 ], face[ 0 ] ), _sub3( face[ 2 ], face[ 0 ] ) ) );

			if ( _dot3( fnrm, v0 ) < 0.0 ) {

				fnrm = [ - fnrm[ 0 ], - fnrm[ 1 ], - fnrm[ 2 ] ];

			}

			const ax = Math.abs( fnrm[ 0 ] );
			const ay = Math.abs( fnrm[ 1 ] );
			const az = Math.abs( fnrm[ 2 ] );

			for ( let k = 1; k < face.length - 1; k ++ ) {

				const tri = [
					_sub3( face[ 0 ], centroid ),
					_sub3( face[ k ], centroid ),
					_sub3( face[ k + 1 ], centroid )
				];
				const tCross = _cross3( _sub3( tri[ 1 ], tri[ 0 ] ), _sub3( tri[ 2 ], tri[ 0 ] ) );

				if ( _dot3( tCross, fnrm ) < 0.0 ) {

					const tmp = tri[ 1 ];
					tri[ 1 ] = tri[ 2 ];
					tri[ 2 ] = tmp;

				}

				volAcc += _dot3( tri[ 0 ], _cross3( tri[ 1 ], tri[ 2 ] ) ) / 6.0;

				for ( let t = 0; t < 3; t ++ ) {

					const p = tri[ t ];
					const wp0 = p[ 0 ] + centroid[ 0 ];
					const wp1 = p[ 1 ] + centroid[ 1 ];
					const wp2 = p[ 2 ] + centroid[ 2 ];
					let u;
					let v;

					if ( ax >= ay && ax >= az ) {

						u = ( wp2 + hz ) * invSz;
						v = ( wp1 + hy ) * invSy;

					} else if ( ay >= ax && ay >= az ) {

						u = ( wp0 + hx ) * invSx;
						v = ( wp2 + hz ) * invSz;

					} else {

						u = ( wp0 + hx ) * invSx;
						v = ( wp1 + hy ) * invSy;

					}

					posList.push( p[ 0 ], p[ 1 ], p[ 2 ] );
					normList.push( fnrm[ 0 ], fnrm[ 1 ], fnrm[ 2 ] );
					uvList.push( u, v );
					vertCursor ++;

				}

			}

		}

		shardOffsets[ i ] = startVert;
		shardCounts[ i ] = vertCursor - startVert;
		centroids[ i * 3 ] = centroid[ 0 ];
		centroids[ i * 3 + 1 ] = centroid[ 1 ];
		centroids[ i * 3 + 2 ] = centroid[ 2 ];
		volumes[ i ] = Math.abs( volAcc );

	}

	return {
		positions: new Float32Array( posList ),
		normals: new Float32Array( normList ),
		uvs: new Float32Array( uvList ),
		shardOffsets,
		shardCounts,
		centroids,
		volumes,
		vertexCount: vertCursor
	};

}

/**
 * Splits a shard's `BufferGeometry` into exterior box-shell faces (group `0`) and fresh interior
 * fracture faces (group `1`) so exterior and core materials render distinctly.
 *
 * @private
 * @param {BufferGeometry} geometry - Centroid-centered shard geometry.
 * @param {Vector3} centroid - Shard centroid in box space.
 * @param {number} hx - Box half-width.
 * @param {number} hy - Box half-height.
 * @param {number} hz - Box half-depth.
 */
function _partitionExteriorInteriorGroups( geometry, centroid, hx, hy, hz ) {

	const posAttr = geometry.getAttribute( 'position' );
	const normAttr = geometry.getAttribute( 'normal' );
	const uvAttr = geometry.getAttribute( 'uv' );
	const vertCount = posAttr.count;
	const triCount = Math.floor( vertCount / 3 );
	if ( triCount === 0 ) return;

	const pos = posAttr.array;
	const norm = normAttr.array;
	const uv = uvAttr.array;

	const isExt = new Uint8Array( triCount );
	const tol = Math.max( 5e-4, Math.min( hx, hy, hz ) * 1e-3 );
	let extTriCount = 0;

	for ( let t = 0; t < triCount; t ++ ) {

		const v0 = t * 9;
		const nx = norm[ v0 ];
		const ny = norm[ v0 + 1 ];
		const nz = norm[ v0 + 2 ];

		// Triangle centroid in box space
		const bx = ( pos[ v0 ] + pos[ v0 + 3 ] + pos[ v0 + 6 ] ) / 3 + centroid.x;
		const by = ( pos[ v0 + 1 ] + pos[ v0 + 4 ] + pos[ v0 + 7 ] ) / 3 + centroid.y;
		const bz = ( pos[ v0 + 2 ] + pos[ v0 + 5 ] + pos[ v0 + 8 ] ) / 3 + centroid.z;

		const onX = Math.abs( nx ) > 0.995 && Math.abs( Math.abs( bx ) - hx ) <= tol;
		const onY = Math.abs( ny ) > 0.995 && Math.abs( Math.abs( by ) - hy ) <= tol;
		const onZ = Math.abs( nz ) > 0.995 && Math.abs( Math.abs( bz ) - hz ) <= tol;

		if ( onX || onY || onZ ) {

			isExt[ t ] = 1;
			extTriCount ++;

		}

	}

	const newPos = new Float32Array( vertCount * 3 );
	const newNorm = new Float32Array( vertCount * 3 );
	const newUv = new Float32Array( vertCount * 2 );

	let extOut = 0;
	let intOut = extTriCount;

	for ( let t = 0; t < triCount; t ++ ) {

		const dstTri = isExt[ t ] ? ( extOut ++ ) : ( intOut ++ );
		const srcP = t * 9;
		const dstP = dstTri * 9;
		const srcU = t * 6;
		const dstU = dstTri * 6;

		for ( let k = 0; k < 9; k ++ ) {

			newPos[ dstP + k ] = pos[ srcP + k ];
			newNorm[ dstP + k ] = norm[ srcP + k ];

		}

		for ( let k = 0; k < 6; k ++ ) {

			newUv[ dstU + k ] = uv[ srcU + k ];

		}

	}

	posAttr.array.set( newPos );
	normAttr.array.set( newNorm );
	uvAttr.array.set( newUv );
	posAttr.needsUpdate = true;
	normAttr.needsUpdate = true;
	uvAttr.needsUpdate = true;

	geometry.clearGroups();
	const extVerts = extTriCount * 3;
	const intVerts = ( triCount - extTriCount ) * 3;
	if ( extVerts > 0 ) geometry.addGroup( 0, extVerts, 0 );
	if ( intVerts > 0 ) geometry.addGroup( extVerts, intVerts, 1 );

}

/**
 * Fractures a centered 3D box into exact convex Voronoi polyhedron shards via Sutherland-Hodgman
 * half-space clipping, using WebAssembly acceleration when available and falling back
 * transparently to the numerically identical pure-JS implementation.
 *
 * Each returned shard's `BufferGeometry` has valid finite `position`, `normal`, and `uv`
 * attributes centered around its own local `centroid` so rotational tumbling pivots naturally
 * around the shard's center of mass.
 *
 * @param {Object} [options={}] - Fracture parameters.
 * @param {Array<number>|Vector3|number} [options.size=[ 1, 1, 1 ]] - Box dimensions `[ sx, sy, sz ]` (alias `boxSize`).
 * @param {Array<number>|Vector3|number} [options.boxSize] - Alias for `size`.
 * @param {Float32Array|Array<number>} [options.seeds] - Optional pre-generated flat Voronoi seed coordinates.
 * @param {number} [options.shardCount=16] - Number of cells when `seeds` is omitted (alias `count`).
 * @param {number} [options.count] - Alias for `shardCount`.
 * @param {string} [options.pattern='UNIFORM'] - Distribution pattern from {@link FRACTURE_PATTERNS}.
 * @param {Array<number>|Vector3} [options.impactPoint=[ 0, 0, 0 ]] - Impact point for radial/glass patterns.
 * @param {number} [options.seed=1337] - Deterministic PRNG seed.
 * @return {{
 *   shards: Array<{ geometry: BufferGeometry, centroid: Vector3, volume: number, index: number }>,
 *   backend: ('wasm'|'js'),
 *   totalTriangles: number
 * }} Fractured shards, active backend identifier, and total triangle count.
 */
export function fractureBoxVoronoi( options = {} ) {

	const opts = options || {};
	const rawSize = opts.size !== undefined ? opts.size : opts.boxSize;
	const [ sx, sy, sz ] = _parseBoxSize( rawSize );

	let seedsF32;

	if ( opts.seeds && opts.seeds.length >= 3 ) {

		seedsF32 = opts.seeds instanceof Float32Array ? opts.seeds : new Float32Array( opts.seeds );

	} else {

		const requestedCount = opts.shardCount !== undefined ? opts.shardCount : ( opts.count !== undefined ? opts.count : 16 );
		seedsF32 = generateVoronoiSeeds( [ sx, sy, sz ], requestedCount, {
			pattern: opts.pattern,
			impactPoint: opts.impactPoint,
			seed: opts.seed,
			clusterCount: opts.clusterCount,
			jitter: opts.jitter
		} );

	}

	const seedCount = Math.floor( seedsF32.length / 3 );
	let packed = null;
	let backend = 'js';

	if ( typeof _fractureWasmBridge === 'function' && seedCount > 0 ) {

		const wasmRes = _fractureWasmBridge( sx, sy, sz, seedsF32, seedCount );

		if (
			wasmRes &&
			wasmRes.positions &&
			wasmRes.normals &&
			wasmRes.uvs &&
			wasmRes.shardOffsets &&
			wasmRes.shardCounts &&
			wasmRes.centroids &&
			wasmRes.volumes &&
			wasmRes.vertexCount > 0
		) {

			packed = wasmRes;
			backend = 'wasm';

		}

	}

	if ( packed === null ) {

		packed = _fractureBoxVoronoiJS( sx, sy, sz, seedsF32, seedCount );
		backend = 'js';

	}

	const shards = [];
	let totalTriangles = 0;

	for ( let i = 0; i < seedCount; i ++ ) {

		const vStart = packed.shardOffsets[ i ] >>> 0;
		const vCount = packed.shardCounts[ i ] >>> 0;
		if ( vCount < 3 ) continue;

		const posSlice = new Float32Array( vCount * 3 );
		const normSlice = new Float32Array( vCount * 3 );
		const uvSlice = new Float32Array( vCount * 2 );

		posSlice.set( packed.positions.subarray( vStart * 3, ( vStart + vCount ) * 3 ) );
		normSlice.set( packed.normals.subarray( vStart * 3, ( vStart + vCount ) * 3 ) );
		uvSlice.set( packed.uvs.subarray( vStart * 2, ( vStart + vCount ) * 2 ) );

		const geometry = new BufferGeometry();
		geometry.setAttribute( 'position', new BufferAttribute( posSlice, 3 ) );
		geometry.setAttribute( 'normal', new BufferAttribute( normSlice, 3 ) );
		geometry.setAttribute( 'uv', new BufferAttribute( uvSlice, 2 ) );
		geometry.computeBoundingBox();
		geometry.computeBoundingSphere();

		const centroid = new Vector3(
			packed.centroids[ i * 3 ],
			packed.centroids[ i * 3 + 1 ],
			packed.centroids[ i * 3 + 2 ]
		);
		const volume = Number.isFinite( packed.volumes[ i ] ) ? Math.max( 0, packed.volumes[ i ] ) : 0;

		shards.push( {
			geometry,
			centroid,
			volume,
			index: i
		} );

		totalTriangles += Math.floor( vCount / 3 );

	}

	return {
		shards,
		backend,
		totalTriangles
	};

}

// ---------------------------------------------------------------------------
// PhysicsWorld-Compatible Shard RigidBody Wrapper (Zero extra module imports)
// ---------------------------------------------------------------------------

function _quatToMat3Array( qx, qy, qz, qw, out ) {

	const xx = qx * qx;
	const yy = qy * qy;
	const zz = qz * qz;
	const xy = qx * qy;
	const xz = qx * qz;
	const yz = qy * qz;
	const wx = qw * qx;
	const wy = qw * qy;
	const wz = qw * qz;

	out[ 0 ] = 1 - 2 * ( yy + zz );
	out[ 1 ] = 2 * ( xy - wz );
	out[ 2 ] = 2 * ( xz + wy );
	out[ 3 ] = 2 * ( xy + wz );
	out[ 4 ] = 1 - 2 * ( xx + zz );
	out[ 5 ] = 2 * ( yz - wx );
	out[ 6 ] = 2 * ( xz - wy );
	out[ 7 ] = 2 * ( yz + wx );
	out[ 8 ] = 1 - 2 * ( xx + yy );

}

/**
 * Lightweight XPBD `RigidBody`-compatible adapter registered with Rusty3JS `PhysicsWorld`
 * via {@link FracturedBody#attachToPhysicsWorld}. Supports parent-group coordinate mapping
 * so shards synchronize accurately even when the parent `FracturedBody` is translated or rotated.
 *
 * @private
 */
class _ShardRigidBody {

	constructor( mesh, parentGroup, options ) {

		this.isRigidBody = true;
		this.object = mesh;
		this._parentGroup = parentGroup;
		this.shape = options.shape === 'sphere' ? 'sphere' : 'box';
		this.halfExtents = options.halfExtents.clone();
		this.radius = this.shape === 'sphere' ? options.radius : this.halfExtents.length();
		this.kinematic = false;
		this.isStatic = ! Number.isFinite( options.mass ) || options.mass <= 0;
		this.mass = this.isStatic ? 0 : options.mass;
		this.invMass = this.isStatic ? 0 : ( 1 / options.mass );
		this.restitution = Math.max( 0, Math.min( 1, options.restitution ) );
		this.friction = Math.max( 0, options.friction );
		this.position = options.position.clone();
		this.quaternion = options.quaternion.clone();
		this.velocity = options.velocity.clone();
		this.angularVelocity = options.angularVelocity.clone();

	}

	applyImpulse( vec3, worldPoint ) {

		if ( this.invMass <= 0 ) return this;

		_readVec3( vec3, 0, 0, 0, _v1 );
		this.velocity.addScaledVector( _v1, this.invMass );

		if ( worldPoint !== undefined && worldPoint !== null ) {

			_readVec3( worldPoint, this.position.x, this.position.y, this.position.z, _v2 );
			_v2.sub( this.position );

			const tauX = _v2.y * _v1.z - _v2.z * _v1.y;
			const tauY = _v2.z * _v1.x - _v2.x * _v1.z;
			const tauZ = _v2.x * _v1.y - _v2.y * _v1.x;

			_quatToMat3Array( this.quaternion.x, this.quaternion.y, this.quaternion.z, this.quaternion.w, _rotMat );

			if ( this.shape === 'sphere' ) {

				const invI = ( 2.5 * this.invMass ) / Math.max( 1e-6, this.radius * this.radius );
				this.angularVelocity.x += invI * tauX;
				this.angularVelocity.y += invI * tauY;
				this.angularVelocity.z += invI * tauZ;

			} else {

				const hx2 = 4 * this.halfExtents.x * this.halfExtents.x;
				const hy2 = 4 * this.halfExtents.y * this.halfExtents.y;
				const hz2 = 4 * this.halfExtents.z * this.halfExtents.z;
				_invInertia[ 0 ] = ( 12 * this.invMass ) / Math.max( 1e-6, hy2 + hz2 );
				_invInertia[ 1 ] = ( 12 * this.invMass ) / Math.max( 1e-6, hx2 + hz2 );
				_invInertia[ 2 ] = ( 12 * this.invMass ) / Math.max( 1e-6, hx2 + hy2 );

				const lx = _rotMat[ 0 ] * tauX + _rotMat[ 3 ] * tauY + _rotMat[ 6 ] * tauZ;
				const ly = _rotMat[ 1 ] * tauX + _rotMat[ 4 ] * tauY + _rotMat[ 7 ] * tauZ;
				const lz = _rotMat[ 2 ] * tauX + _rotMat[ 5 ] * tauY + _rotMat[ 8 ] * tauZ;

				const sx = lx * _invInertia[ 0 ];
				const sy = ly * _invInertia[ 1 ];
				const sz = lz * _invInertia[ 2 ];

				this.angularVelocity.x += _rotMat[ 0 ] * sx + _rotMat[ 1 ] * sy + _rotMat[ 2 ] * sz;
				this.angularVelocity.y += _rotMat[ 3 ] * sx + _rotMat[ 4 ] * sy + _rotMat[ 5 ] * sz;
				this.angularVelocity.z += _rotMat[ 6 ] * sx + _rotMat[ 7 ] * sy + _rotMat[ 8 ] * sz;

			}

		}

		return this;

	}

	syncObject() {

		const parent = this._parentGroup;

		if (
			parent &&
			( parent.position.x !== 0 || parent.position.y !== 0 || parent.position.z !== 0 ||
				parent.quaternion.x !== 0 || parent.quaternion.y !== 0 || parent.quaternion.z !== 0 || parent.quaternion.w !== 1 ||
				parent.scale.x !== 1 || parent.scale.y !== 1 || parent.scale.z !== 1 )
		) {

			parent.updateMatrixWorld( true );
			_m1.copy( parent.matrixWorld ).invert();
			this.object.position.copy( this.position ).applyMatrix4( _m1 );
			parent.getWorldQuaternion( _q1 ).invert();
			this.object.quaternion.copy( _q1 ).multiply( this.quaternion );

		} else {

			this.object.position.copy( this.position );
			this.object.quaternion.copy( this.quaternion );

		}

		return this;

	}

	syncFromObject() {

		this.object.updateMatrixWorld( true );
		this.object.getWorldPosition( this.position );
		this.object.getWorldQuaternion( this.quaternion );
		return this;

	}

}

// ---------------------------------------------------------------------------
// FracturedBody
// ---------------------------------------------------------------------------

/**
 * Pure-time deterministic 3D Voronoi fractured rigid-body group (`Group` subclass).
 *
 * Renders an intact crack-free assembled box for `timeSeconds < triggerTime` and transitions
 * seamlessly into analytical parabolic explosion arcs, per-shard center-of-mass tumbling, and
 * damped multi-bounce ground collisions for `timeSeconds >= triggerTime`. Because every shard
 * transform is solved purely from `timeSeconds` with zero accumulated state, random timeline
 * seeks and sub-frame motion blur sampling produce bit-for-bit identical results.
 *
 * Also supports full XPBD rigid-body collision simulation via {@link FracturedBody#attachToPhysicsWorld}.
 *
 * @augments Group
 */
export class FracturedBody extends Group {

	/**
	 * Constructs a new Voronoi-fractured 3D body.
	 *
	 * @param {Object} [options={}] - Destruction configuration.
	 * @param {Array<number>|Vector3|number} [options.size=[ 1, 1, 1 ]] - Box dimensions `[ w, h, d ]`.
	 * @param {number} [options.shardCount=16] - Number of Voronoi shards.
	 * @param {string} [options.pattern='UNIFORM'] - Distribution pattern from {@link FRACTURE_PATTERNS}.
	 * @param {Array<number>|Vector3} [options.impactPoint=[ 0, 0, 0 ]] - Local-space impact epicenter.
	 * @param {?Object} [options.material=null] - Exterior Three.js material (preserved on `dispose()`).
	 * @param {?Object} [options.interiorMaterial=null] - Optional exposed interior fracture-face material.
	 * @param {Array<number>|Vector3|number} [options.gravity=[ 0, - 9.81, 0 ]] - Gravity acceleration vector (or scalar Y).
	 * @param {number} [options.explosionForce=6.0] - Radial blast velocity magnitude in m/s.
	 * @param {number} [options.spinSpeed=5.0] - Deterministic shard tumbling angular speed in rad/s.
	 * @param {number} [options.triggerTime=0.0] - Timestamp in seconds at which fracture detonation occurs.
	 * @param {?number} [options.groundY] - Local-space ground plane Y height (`null` disables ground bounce; defaults to `- height * 0.5`).
	 * @param {number} [options.restitution=0.35] - Ground bounce restitution in `[0, 0.95]`.
	 * @param {number} [options.friction=0.65] - Ground bounce tangential & spin damping coefficient in `[0, 1]`.
	 * @param {number} [options.seed=1337] - Deterministic PRNG seed.
	 * @param {boolean} [options.castShadow=true] - Whether shard meshes cast shadows.
	 * @param {boolean} [options.receiveShadow=true] - Whether shard meshes receive shadows.
	 */
	constructor( options = {} ) {

		super();

		const opts = options || {};
		const rawSize = opts.size !== undefined ? opts.size : opts.boxSize;
		const [ sx, sy, sz ] = _parseBoxSize( rawSize );
		const hx = sx * 0.5;
		const hy = sy * 0.5;
		const hz = sz * 0.5;

		this.isFracturedBody = true;
		this.name = opts.name || 'Rusty3JS_FracturedBody';
		this.boxSize = new Vector3( sx, sy, sz );
		this.pattern = _resolvePattern( opts.pattern );
		this.impactPoint = _readVec3( opts.impactPoint, 0, 0, 0, new Vector3() );
		this.gravity = _readVec3( opts.gravity, 0, - 9.81, 0, new Vector3(), true );
		this.explosionForce = Number.isFinite( opts.explosionForce ) ? opts.explosionForce : 6.0;
		this.spinSpeed = Number.isFinite( opts.spinSpeed ) ? opts.spinSpeed : 5.0;
		this.triggerTime = Number.isFinite( opts.triggerTime ) ? opts.triggerTime : 0.0;

		if ( opts.groundY === null || opts.groundY === - Infinity ) {

			this.hasGround = false;
			this.groundY = - Infinity;

		} else {

			this.hasGround = true;
			this.groundY = Number.isFinite( opts.groundY ) ? opts.groundY : ( - hy );

		}

		this.restitution = Number.isFinite( opts.restitution ) ? Math.max( 0, Math.min( 0.95, opts.restitution ) ) : 0.35;
		this.friction = Number.isFinite( opts.friction ) ? Math.max( 0, Math.min( 1, opts.friction ) ) : 0.65;
		this.seed = Number.isFinite( opts.seed ) ? ( opts.seed | 0 ) : 1337;

		this._ownsMaterial = ! opts.material;
		this.material = opts.material || new MeshStandardMaterial( {
			color: 0x9aa3ad,
			roughness: 0.72,
			metalness: 0.08
		} );
		this.interiorMaterial = opts.interiorMaterial || null;

		const shardCount = Number.isFinite( opts.shardCount ) ? Math.max( 1, Math.floor( opts.shardCount ) ) : 16;
		const fractured = fractureBoxVoronoi( {
			size: [ sx, sy, sz ],
			shardCount,
			pattern: this.pattern,
			impactPoint: this.impactPoint,
			seed: this.seed,
			seeds: opts.seeds
		} );

		this.backend = fractured.backend;
		this.totalTriangles = fractured.totalTriangles;
		this.shards = [];
		this.rigidBodies = [];
		this._attachedPhysicsWorld = null;

		const meshMaterial = this.interiorMaterial ? [ this.material, this.interiorMaterial ] : this.material;
		const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
		const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;

		// Average shard volume for realistic lighter-splinter speed boost
		let totalVolume = 0;

		for ( let i = 0; i < fractured.shards.length; i ++ ) {

			totalVolume += fractured.shards[ i ].volume;

		}

		const avgVolume = totalVolume > 0 ? ( totalVolume / fractured.shards.length ) : ( ( sx * sy * sz ) / Math.max( 1, fractured.shards.length ) );
		const boxDiag = Math.max( 0.25, Math.hypot( sx, sy, sz ) );
		const rng = _mulberry32( ( this.seed ^ 0x51f15e5d ) | 0 );

		for ( let i = 0; i < fractured.shards.length; i ++ ) {

			const src = fractured.shards[ i ];

			if ( this.interiorMaterial ) {

				_partitionExteriorInteriorGroups( src.geometry, src.centroid, hx, hy, hz );

			}

			if ( ! src.geometry.boundingBox ) src.geometry.computeBoundingBox();
			const bbox = src.geometry.boundingBox.clone();
			const halfSize = bbox.getSize( new Vector3() ).multiplyScalar( 0.5 );
			const collisionRadius = Math.max( 0.015, Math.min( halfSize.y, ( halfSize.x + halfSize.y + halfSize.z ) / 3 ) );
			const bottomClearance = Math.max( 0.015, - bbox.min.y );

			const mesh = new Mesh( src.geometry, meshMaterial );
			mesh.name = `VoronoiShard_${ src.index }`;
			mesh.position.copy( src.centroid );
			mesh.castShadow = castShadow;
			mesh.receiveShadow = receiveShadow;
			this.add( mesh );

			// Deterministic initial radial impulse + upward lift + tumbling spin
			const dir = src.centroid.clone().sub( this.impactPoint );
			const dist = dir.length();

			if ( dist < 1e-5 ) {

				const cosT = 2 * rng() - 1;
				const sinT = Math.sqrt( Math.max( 0, 1 - cosT * cosT ) );
				const phi = TWO_PI * rng();
				dir.set( sinT * Math.cos( phi ), cosT, sinT * Math.sin( phi ) );

			} else {

				dir.multiplyScalar( 1 / dist );

			}

			const falloff = 1.0 / ( 1.0 + 1.35 * ( dist / boxDiag ) );
			const massBoost = Math.max( 0.65, Math.min( 1.65, Math.cbrt( avgVolume / Math.max( 1e-6, src.volume ) ) ) );
			const speedMag = this.explosionForce * falloff * massBoost * ( 0.72 + 0.56 * rng() );
			const liftY = Math.abs( this.explosionForce ) * 0.22 * ( 0.35 + 0.65 * rng() );
			const jitterScale = Math.abs( this.explosionForce ) * 0.18;

			const initialVelocity = new Vector3(
				dir.x * speedMag + ( rng() - 0.5 ) * jitterScale,
				dir.y * speedMag + liftY + ( rng() - 0.5 ) * jitterScale * 0.6,
				dir.z * speedMag + ( rng() - 0.5 ) * jitterScale
			);

			const spinAxis = new Vector3( rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1 );
			if ( spinAxis.lengthSq() < 1e-6 ) spinAxis.set( 0, 1, 0 );
			else spinAxis.normalize();

			const spinRate = this.spinSpeed * massBoost * ( 0.45 + 0.95 * rng() );

			this.shards.push( {
				index: src.index,
				mesh,
				geometry: src.geometry,
				centroid: src.centroid.clone(),
				restPosition: src.centroid.clone(),
				volume: src.volume,
				boundingBox: bbox,
				halfExtents: halfSize,
				collisionRadius,
				bottomClearance,
				initialVelocity,
				spinAxis,
				spinRate
			} );

		}

		this.evaluate( 0 );

	}

	/**
	 * Pure-time deterministic evaluation of all fractured shards at `timeSeconds`.
	 *
	 * - For `timeSeconds < triggerTime`, restores the exact intact assembled box (zero cracks/drift).
	 * - For `timeSeconds >= triggerTime`, analytically simulates parabolic arcs with radial explosion
	 *   impulse from `impactPoint`, deterministic center-of-mass tumbling rotation, and damped
	 *   multi-bounce ground contact + sliding friction at `groundY`.
	 *
	 * Zero per-frame heap allocations; random seeks are 100% reproducible.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @return {FracturedBody} This instance for chaining.
	 */
	evaluate( timeSeconds ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const dt = t - this.triggerTime;
		const shards = this.shards;
		const shardCount = shards.length;

		if ( dt <= 0 ) {

			for ( let i = 0; i < shardCount; i ++ ) {

				const s = shards[ i ];
				s.mesh.position.copy( s.restPosition );
				s.mesh.quaternion.identity();

			}

			return this;

		}

		const gx = this.gravity.x;
		const gy = this.gravity.y;
		const gz = this.gravity.z;
		const hasGroundBounce = this.hasGround && gy < - 1e-6;
		const gDown = - gy;
		const restitution = this.restitution;
		const friction = this.friction;
		const dampXZ = Math.max( 0.15, 1.0 - friction * 0.55 );
		const dampSpin = Math.max( 0.10, 1.0 - friction * 0.60 );

		for ( let i = 0; i < shardCount; i ++ ) {

			const s = shards[ i ];
			let px = s.restPosition.x;
			let py = s.restPosition.y;
			let pz = s.restPosition.z;
			let vx = s.initialVelocity.x;
			let vy = s.initialVelocity.y;
			let vz = s.initialVelocity.z;
			let omega = s.spinRate;
			let totalAngle = 0.0;

			if ( ! hasGroundBounce ) {

				const halfDt2 = 0.5 * dt * dt;
				px += vx * dt + gx * halfDt2;
				py += vy * dt + gy * halfDt2;
				pz += vz * dt + gz * halfDt2;
				totalAngle = omega * dt;

			} else {

				const nominalFloor = this.groundY + s.collisionRadius;
				const effFloor = Math.min( py, nominalFloor );
				let remT = dt;

				for ( let b = 0; b < MAX_ANALYTICAL_BOUNCES && remT > 1e-6; b ++ ) {

					const h = Math.max( 0.0, py - effFloor );
					const disc = vy * vy + 2.0 * gDown * h;
					const tHit = ( vy + Math.sqrt( Math.max( 0.0, disc ) ) ) / gDown;

					if ( remT <= tHit ) {

						const halfT2 = 0.5 * remT * remT;
						px += vx * remT + gx * halfT2;
						py += vy * remT - gDown * halfT2;
						pz += vz * remT + gz * halfT2;
						totalAngle += omega * remT;
						remT = 0;
						break;

					}

					// Advance analytically to ground impact
					const halfHit2 = 0.5 * tHit * tHit;
					px += vx * tHit + gx * halfHit2;
					py = effFloor;
					pz += vz * tHit + gz * halfHit2;
					totalAngle += omega * tHit;
					remT -= tHit;

					const vyImpact = vy - gDown * tHit;
					vx = ( vx + gx * tHit ) * dampXZ;
					vz = ( vz + gz * tHit ) * dampXZ;
					vy = - vyImpact * restitution;
					omega *= dampSpin;

					if ( vy < REST_BOUNCE_SLEEP_VEL || b === MAX_ANALYTICAL_BOUNCES - 1 ) {

						// Analytical Coulomb sliding deceleration to full stop on ground
						const vHoriz = Math.hypot( vx, vz );

						if ( vHoriz > 1e-5 ) {

							const aSlide = Math.max( 0.5, friction * gDown );
							const tStop = vHoriz / aSlide;
							const tSlide = Math.min( remT, tStop );
							const distSlide = vHoriz * tSlide - 0.5 * aSlide * tSlide * tSlide;
							const invVH = 1.0 / vHoriz;
							px += vx * invVH * distSlide;
							pz += vz * invVH * distSlide;
							totalAngle += omega * tSlide * ( 1.0 - 0.5 * tSlide / Math.max( 1e-5, tStop ) );

						}

						py = effFloor;
						remT = 0;
						break;

					}

				}

			}

			s.mesh.position.set( px, py, pz );
			_q2.setFromAxisAngle( s.spinAxis, totalAngle );
			s.mesh.quaternion.copy( _q2 );

		}

		return this;

	}

	/**
	 * Registers every Voronoi shard as a dynamic rigid body inside Rusty3JS's XPBD `PhysicsWorld`.
	 *
	 * Computes per-shard mass proportional to exact polyhedron volume, sets bounding-box collider
	 * half-extents, initializes world-space positions/velocities (including optional radial
	 * explosion velocity), and returns the array of registered rigid bodies.
	 *
	 * @param {Object} physicsWorld - Rusty3JS `PhysicsWorld` instance exposing `addRigidBody( rb )`.
	 * @param {Object} [options={}] - Physics registration options.
	 * @param {number} [options.density=10.0] - Mass density in kg/m^3.
	 * @param {number} [options.minMass=0.05] - Minimum per-shard mass in kg.
	 * @param {number} [options.restitution] - Override bounce restitution (defaults to `this.restitution`).
	 * @param {number} [options.friction] - Override friction coefficient (defaults to `this.friction`).
	 * @param {boolean} [options.applyExplosion=true] - Seed initial shard velocities with the radial blast impulse.
	 * @param {number} [options.velocityScale=1.0] - Multiplier for seeded initial velocities.
	 * @param {'box'|'sphere'} [options.shape='box'] - Rigid-body collider shape.
	 * @param {?Function} [options.RigidBody=null] - Optional `RigidBody` class constructor from `PhysicsWorld.js`.
	 * @return {Array<Object>} Registered rigid-body instances (also stored on `this.rigidBodies`).
	 */
	attachToPhysicsWorld( physicsWorld, options = {} ) {

		if ( ! physicsWorld || typeof physicsWorld.addRigidBody !== 'function' ) {

			throw new Error( 'FracturedBody.attachToPhysicsWorld: Expected a PhysicsWorld instance with addRigidBody().' );

		}

		const opts = options || {};
		const density = Number.isFinite( opts.density ) && opts.density > 0 ? opts.density : 10.0;
		const minMass = Number.isFinite( opts.minMass ) && opts.minMass > 0 ? opts.minMass : 0.05;
		const restitution = Number.isFinite( opts.restitution ) ? opts.restitution : this.restitution;
		const friction = Number.isFinite( opts.friction ) ? opts.friction : this.friction;
		const applyExplosion = opts.applyExplosion !== undefined ? Boolean( opts.applyExplosion ) : true;
		const velocityScale = Number.isFinite( opts.velocityScale ) ? opts.velocityScale : 1.0;
		const shape = opts.shape === 'sphere' ? 'sphere' : 'box';
		const RigidBodyCtor = typeof opts.RigidBody === 'function' ? opts.RigidBody : null;

		this.updateMatrixWorld( true );
		this.getWorldQuaternion( _q1 );

		const bodies = [];

		for ( let i = 0; i < this.shards.length; i ++ ) {

			const s = this.shards[ i ];
			const mass = Math.max( minMass, s.volume * density );
			const halfExtents = new Vector3(
				Math.max( 0.02, s.halfExtents.x ),
				Math.max( 0.02, s.halfExtents.y ),
				Math.max( 0.02, s.halfExtents.z )
			);

			const worldPos = s.mesh.position.clone().applyMatrix4( this.matrixWorld );
			const worldQuat = _q1.clone().multiply( s.mesh.quaternion );
			const vel = new Vector3();
			const angVel = new Vector3();

			if ( applyExplosion ) {

				vel.copy( s.initialVelocity ).multiplyScalar( velocityScale ).applyQuaternion( _q1 );
				angVel.copy( s.spinAxis ).multiplyScalar( s.spinRate * velocityScale ).applyQuaternion( _q1 );

			}

			let rb;

			if ( RigidBodyCtor ) {

				rb = new RigidBodyCtor( s.mesh, {
					shape,
					halfExtents,
					radius: s.collisionRadius,
					mass,
					restitution,
					friction,
					velocity: vel,
					angularVelocity: angVel
				} );

			} else {

				rb = new _ShardRigidBody( s.mesh, this, {
					shape,
					halfExtents,
					radius: s.collisionRadius,
					mass,
					restitution,
					friction,
					position: worldPos,
					quaternion: worldQuat,
					velocity: vel,
					angularVelocity: angVel
				} );

			}

			physicsWorld.addRigidBody( rb );
			bodies.push( rb );

		}

		this.rigidBodies = bodies;
		this._attachedPhysicsWorld = physicsWorld;
		return bodies;

	}

	/**
	 * Disposes all shard geometries, detaches any registered physics bodies, and releases
	 * internally created materials (preserving user-supplied materials).
	 */
	dispose() {

		if ( this._attachedPhysicsWorld && typeof this._attachedPhysicsWorld.removeRigidBody === 'function' ) {

			for ( let i = 0; i < this.rigidBodies.length; i ++ ) {

				this._attachedPhysicsWorld.removeRigidBody( this.rigidBodies[ i ] );

			}

		}

		this.rigidBodies = [];
		this._attachedPhysicsWorld = null;

		for ( let i = 0; i < this.shards.length; i ++ ) {

			const s = this.shards[ i ];
			if ( s.geometry ) s.geometry.dispose();
			if ( s.mesh && s.mesh.parent ) s.mesh.parent.remove( s.mesh );

		}

		if ( this._ownsMaterial && this.material ) {

			this.material.dispose();

		}

		this.shards = [];

	}

}

export default FracturedBody;
