/**
 * Smooth-Boolean CSG SDF Sculptor + Dual Surface Nets All-Quad Mesher for Rusty3JS.
 *
 * Provides a fluent and JSON-serializable Constructive Solid Geometry (CSG) signed distance
 * field authoring API with Inigo Quilez exact primitives, C2 cubic polynomial smooth booleans,
 * 45-degree beveled chamfers, symmetry axis mirroring, global shell offsetting, 3D SDF
 * `Data3DTexture` volume baking, and 100% watertight all-quad Dual Surface Nets mesh extraction
 * (with optional Rust/WASM acceleration via `setSDFWasmBridge`).
 *
 * 100% WebGL + WebGPU safe (imports exclusively from `'three'` and `'./TopologyTools.js'`).
 *
 * @module SDFSculptor
 */

import {
	Box3,
	BufferGeometry,
	ClampToEdgeWrapping,
	Data3DTexture,
	Float32BufferAttribute,
	FloatType,
	LinearFilter,
	RedFormat,
	Uint16BufferAttribute,
	Uint32BufferAttribute,
	Vector3
} from 'three';

import { generateCleanUVs } from './TopologyTools.js';
import {
	wasmSdfMeshSurfaceNets,
	wasmSdfSampleGrid
} from '../wasm/RustyWasmCore.js';

const _DEFAULT_SDF_WASM_BRIDGE = Object.freeze( {
	sampleGrid: wasmSdfSampleGrid,
	meshSurfaceNets: wasmSdfMeshSurfaceNets
} );

/**
 * Number of contiguous `f32` values per encoded SDF operation in the flat C ABI bytecode.
 *
 * Layout per op (`16` floats):
 * - `[0]` `primType` (`0..8`)
 * - `[1]` `combOp` (`0..7`)
 * - `[2]` `smoothness` (`k >= 0`)
 * - `[3]` `flags` bitmask (`1=mirrorX, 2=mirrorY, 4=mirrorZ, 8=hasRotation`)
 * - `[4..7]` `tx, ty, tz` (translation; for `CAPSULE`, endpoint `a`)
 * - `[7..10]` `rx, ry, rz` (Euler XYZ rotation in radians)
 * - `[10..16]` `p0..p5` (primitive-specific parameters)
 *
 * @type {number}
 * @constant
 */
export const SDF_OP_STRIDE = 16;

/**
 * Primitive op-code enumeration matching `rust/rusty3js-wasm/src/sdf.rs`.
 *
 * @type {Readonly<Object>}
 * @constant
 */
export const SDF_PRIMITIVES = Object.freeze( {
	SPHERE: 0,
	BOX: 1,
	CAPSULE: 2,
	CYLINDER: 3,
	TORUS: 4,
	ELLIPSOID: 5,
	CONE: 6,
	PLANE: 7,
	SHELL_MODIFIER: 8
} );

/**
 * Boolean & smooth-boolean combinator op-code enumeration matching `rust/rusty3js-wasm/src/sdf.rs`.
 *
 * @type {Readonly<Object>}
 * @constant
 */
export const SDF_COMBINATORS = Object.freeze( {
	UNION: 0,
	SUBTRACT: 1,
	INTERSECT: 2,
	SMOOTH_UNION: 3,
	SMOOTH_SUBTRACT: 4,
	SMOOTH_INTERSECT: 5,
	CHAMFER_UNION: 6,
	CHAMFER_SUBTRACT: 7
} );

const FLAG_MIRROR_X = 1;
const FLAG_MIRROR_Y = 2;
const FLAG_MIRROR_Z = 4;
const FLAG_HAS_ROTATION = 8;

const DEG_TO_RAD = Math.PI / 180.0;
const SQRT1_2 = Math.SQRT1_2;
const ONE_SIXTH = 1.0 / 6.0;
const CELL_MARGIN = 0.01;
const INVALID_VID = 0xffffffff;

const CUBE_EDGES = [
	[ 0, 1 ], [ 2, 3 ], [ 4, 5 ], [ 6, 7 ],
	[ 0, 2 ], [ 1, 3 ], [ 4, 6 ], [ 5, 7 ],
	[ 0, 4 ], [ 1, 5 ], [ 2, 6 ], [ 3, 7 ]
];

const CORNER_OFFS = [
	[ 0, 0, 0 ], [ 1, 0, 0 ], [ 0, 1, 0 ], [ 1, 1, 0 ],
	[ 0, 0, 1 ], [ 1, 0, 1 ], [ 0, 1, 1 ], [ 1, 1, 1 ]
];

const COMBINATOR_ALIASES = Object.freeze( {
	union: SDF_COMBINATORS.UNION,
	add: SDF_COMBINATORS.UNION,
	subtract: SDF_COMBINATORS.SUBTRACT,
	sub: SDF_COMBINATORS.SUBTRACT,
	difference: SDF_COMBINATORS.SUBTRACT,
	diff: SDF_COMBINATORS.SUBTRACT,
	intersect: SDF_COMBINATORS.INTERSECT,
	intersection: SDF_COMBINATORS.INTERSECT,
	smoothunion: SDF_COMBINATORS.SMOOTH_UNION,
	smooth_union: SDF_COMBINATORS.SMOOTH_UNION,
	smoothadd: SDF_COMBINATORS.SMOOTH_UNION,
	smin: SDF_COMBINATORS.SMOOTH_UNION,
	smoothsubtract: SDF_COMBINATORS.SMOOTH_SUBTRACT,
	smooth_subtract: SDF_COMBINATORS.SMOOTH_SUBTRACT,
	smoothdifference: SDF_COMBINATORS.SMOOTH_SUBTRACT,
	smooth_difference: SDF_COMBINATORS.SMOOTH_SUBTRACT,
	smoothintersect: SDF_COMBINATORS.SMOOTH_INTERSECT,
	smooth_intersect: SDF_COMBINATORS.SMOOTH_INTERSECT,
	smoothintersection: SDF_COMBINATORS.SMOOTH_INTERSECT,
	chamferunion: SDF_COMBINATORS.CHAMFER_UNION,
	chamfer_union: SDF_COMBINATORS.CHAMFER_UNION,
	chamfersubtract: SDF_COMBINATORS.CHAMFER_SUBTRACT,
	chamfer_subtract: SDF_COMBINATORS.CHAMFER_SUBTRACT,
	chamferdifference: SDF_COMBINATORS.CHAMFER_SUBTRACT
} );

let _wasmBridge = _DEFAULT_SDF_WASM_BRIDGE;

// ---------------------------------------------------------------------------
// Rust/WASM Bridge Registration & Adapter
// ---------------------------------------------------------------------------

/**
 * Registers an optional Rust/WASM acceleration bridge for SDF grid sampling and Dual Surface Nets
 * mesh extraction. Pass `null` to detach and revert to the pure-JS solver fallback.
 *
 * @param {?{ sampleGrid?: Function, meshSurfaceNets?: Function }} bridge - Optional WASM bridge.
 */
export function setSDFWasmBridge( bridge ) {

	_wasmBridge = bridge || null;

}

/**
 * Returns the currently registered Rust/WASM SDF bridge, or `null`.
 *
 * @return {?{ sampleGrid?: Function, meshSurfaceNets?: Function }} Active WASM bridge or `null`.
 */
export function getSDFWasmBridge() {

	return _wasmBridge;

}

/**
 * Wraps raw WebAssembly exports (a `WebAssembly.Instance`, an `exports` object, or a lazy
 * getter function `() => exports | null`) into an `SDFSculptor`-compatible acceleration bridge
 * implementing `sampleGrid` and `meshSurfaceNets`.
 *
 * @param {(Object|Function)} exportsOrGetter - WASM instance, exports map, or zero-arg getter function.
 * @return {{ sampleGrid: Function, meshSurfaceNets: Function }} Ready-to-register SDF WASM bridge.
 */
export function createSDFWasmBridge( exportsOrGetter ) {

	const resolveExports = () => {

		const raw = typeof exportsOrGetter === 'function' ? exportsOrGetter() : exportsOrGetter;
		if ( ! raw ) return null;
		return raw.exports ? raw.exports : raw;

	};

	const alloc = ( exp, byteLength ) => {

		const size = Math.max( 8, byteLength );
		const ptr = exp.wasm_alloc( size );
		if ( ! ptr ) {

			throw new Error( `SDFSculptor: Failed to allocate ${ size } bytes in WASM linear memory.` );

		}

		return ptr;

	};

	const dealloc = ( exp, ptr, byteLength ) => {

		if ( ptr ) {

			exp.wasm_dealloc( ptr, Math.max( 8, byteLength ) );

		}

	};

	return Object.freeze( {

		sampleGrid( ops, opCount, minX, minY, minZ, maxX, maxY, maxZ, nx, ny, nz ) {

			const exp = resolveExports();
			if (
				! exp ||
				! exp.memory ||
				typeof exp.wasm_alloc !== 'function' ||
				typeof exp.wasm_dealloc !== 'function' ||
				typeof exp.sdf_sample_grid !== 'function'
			) {

				return null;

			}

			const total = nx * ny * nz;
			if ( total <= 0 || opCount <= 0 ) return null;

			const opsBytes = ops.byteLength;
			const outBytes = total * 4;
			const ptrOps = alloc( exp, opsBytes );
			const ptrOut = alloc( exp, outBytes );

			try {

				new Float32Array( exp.memory.buffer, ptrOps, ops.length ).set( ops );

				const written = exp.sdf_sample_grid(
					ptrOps, opCount,
					minX, minY, minZ,
					maxX, maxY, maxZ,
					nx, ny, nz,
					ptrOut
				);

				if ( written !== total ) return null;

				const out = new Float32Array( total );
				out.set( new Float32Array( exp.memory.buffer, ptrOut, total ) );
				return out;

			} finally {

				dealloc( exp, ptrOut, outBytes );
				dealloc( exp, ptrOps, opsBytes );

			}

		},

		meshSurfaceNets( ops, opCount, minX, minY, minZ, maxX, maxY, maxZ, nx, ny, nz ) {

			const exp = resolveExports();
			if (
				! exp ||
				! exp.memory ||
				typeof exp.wasm_alloc !== 'function' ||
				typeof exp.wasm_dealloc !== 'function' ||
				typeof exp.sdf_mesh_surface_nets !== 'function'
			) {

				return null;

			}

			if ( opCount <= 0 || nx < 2 || ny < 2 || nz < 2 ) return null;

			const cellCount = nx * ny * nz;
			let maxVerts = Math.max( 4096, Math.min( cellCount, Math.ceil( 6 * Math.pow( cellCount, 2 / 3 ) ) ) );
			let maxIndices = maxVerts * 6;

			const opsBytes = ops.byteLength;
			const countsBytes = 8;
			const ptrOps = alloc( exp, opsBytes );
			const ptrCounts = alloc( exp, countsBytes );

			let posBytes = maxVerts * 3 * 4;
			let idxBytes = maxIndices * 4;
			let ptrPos = alloc( exp, posBytes );
			let ptrNorm = alloc( exp, posBytes );
			let ptrIdx = alloc( exp, idxBytes );

			try {

				new Float32Array( exp.memory.buffer, ptrOps, ops.length ).set( ops );

				let ok = exp.sdf_mesh_surface_nets(
					ptrOps, opCount,
					minX, minY, minZ,
					maxX, maxY, maxZ,
					nx, ny, nz,
					maxVerts, maxIndices,
					ptrPos, ptrNorm, ptrIdx, ptrCounts
				);

				let counts = new Uint32Array( exp.memory.buffer, ptrCounts, 2 );
				let vCount = counts[ 0 ];
				let iCount = counts[ 1 ];

				// Clean exact retry if output exceeded initial heuristic buffer capacity
				if ( ok === 0 && ( vCount > maxVerts || iCount > maxIndices ) ) {

					dealloc( exp, ptrIdx, idxBytes );
					dealloc( exp, ptrNorm, posBytes );
					dealloc( exp, ptrPos, posBytes );
					ptrPos = 0;
					ptrNorm = 0;
					ptrIdx = 0;

					maxVerts = vCount;
					maxIndices = iCount;
					posBytes = maxVerts * 3 * 4;
					idxBytes = maxIndices * 4;

					ptrPos = alloc( exp, posBytes );
					ptrNorm = alloc( exp, posBytes );
					ptrIdx = alloc( exp, idxBytes );

					ok = exp.sdf_mesh_surface_nets(
						ptrOps, opCount,
						minX, minY, minZ,
						maxX, maxY, maxZ,
						nx, ny, nz,
						maxVerts, maxIndices,
						ptrPos, ptrNorm, ptrIdx, ptrCounts
					);

					counts = new Uint32Array( exp.memory.buffer, ptrCounts, 2 );
					vCount = counts[ 0 ];
					iCount = counts[ 1 ];

				}

				if ( ok !== 1 ) return null;

				const positions = new Float32Array( vCount * 3 );
				const normals = new Float32Array( vCount * 3 );
				const indices = new Uint32Array( iCount );

				if ( vCount > 0 && iCount > 0 ) {

					const buf = exp.memory.buffer;
					positions.set( new Float32Array( buf, ptrPos, vCount * 3 ) );
					normals.set( new Float32Array( buf, ptrNorm, vCount * 3 ) );
					indices.set( new Uint32Array( buf, ptrIdx, iCount ) );

				}

				return { positions, normals, indices };

			} finally {

				if ( ptrIdx ) dealloc( exp, ptrIdx, idxBytes );
				if ( ptrNorm ) dealloc( exp, ptrNorm, posBytes );
				if ( ptrPos ) dealloc( exp, ptrPos, posBytes );
				dealloc( exp, ptrCounts, countsBytes );
				dealloc( exp, ptrOps, opsBytes );

			}

		}

	} );

}

// ---------------------------------------------------------------------------
// Internal Parsing, Math & Pure-JS Reference Solver (1:1 Parity with sdf.rs)
// ---------------------------------------------------------------------------

/**
 * Recursively freezes a plain object/array tree.
 *
 * @private
 * @param {any} value - Value to freeze.
 * @return {any} Deeply frozen value.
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
 * Clamps `v` into `[ lo, hi ]`.
 *
 * @private
 * @param {number} v - Value.
 * @param {number} lo - Lower bound.
 * @param {number} hi - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

/**
 * Parses a 3-element vector from `[x, y, z]`, `Vector3`, `Euler`, or `{ x, y, z }`.
 *
 * @private
 * @param {any} v - Input vector-like value.
 * @param {Array<number>} [fallback=[0,0,0]] - Default fallback triple.
 * @return {Array<number>} `[ x, y, z ]` numeric triple.
 */
function _parseVec3( v, fallback = [ 0, 0, 0 ] ) {

	if ( v === null || v === undefined ) return [ fallback[ 0 ], fallback[ 1 ], fallback[ 2 ] ];

	if ( Array.isArray( v ) || ArrayBuffer.isView( v ) ) {

		return [
			Number.isFinite( v[ 0 ] ) ? Number( v[ 0 ] ) : fallback[ 0 ],
			Number.isFinite( v[ 1 ] ) ? Number( v[ 1 ] ) : fallback[ 1 ],
			Number.isFinite( v[ 2 ] ) ? Number( v[ 2 ] ) : fallback[ 2 ]
		];

	}

	if ( typeof v === 'object' ) {

		return [
			Number.isFinite( v.x ) ? Number( v.x ) : fallback[ 0 ],
			Number.isFinite( v.y ) ? Number( v.y ) : fallback[ 1 ],
			Number.isFinite( v.z ) ? Number( v.z ) : fallback[ 2 ]
		];

	}

	return [ fallback[ 0 ], fallback[ 1 ], fallback[ 2 ] ];

}

/**
 * Parses a `Box3` or `{ min, max }` bounds object into a cloned `Box3`.
 *
 * @private
 * @param {?(Box3|{min:any,max:any})} bounds - Bounds input.
 * @return {?Box3} Resolved `Box3` or `null`.
 */
function _parseBounds( bounds ) {

	if ( ! bounds ) return null;

	if ( bounds.isBox3 === true ) {

		return bounds.clone();

	}

	if ( bounds.min && bounds.max ) {

		const mn = _parseVec3( bounds.min );
		const mx = _parseVec3( bounds.max );
		return new Box3( new Vector3( mn[ 0 ], mn[ 1 ], mn[ 2 ] ), new Vector3( mx[ 0 ], mx[ 1 ], mx[ 2 ] ) );

	}

	return null;

}

/**
 * Resolves a resolution specification (`number` or `[nx, ny, nz]`) into validated integer dimensions.
 *
 * @private
 * @param {(number|Array<number>|Vector3|{x:number,y:number,z:number})} res - Resolution input.
 * @param {number} [minVal=2] - Minimum per-axis dimension.
 * @return {Array<number>} `[ nx, ny, nz ]` integer triple.
 */
function _resolveResolution( res, minVal = 2 ) {

	let nx = 32;
	let ny = 32;
	let nz = 32;

	if ( typeof res === 'number' && Number.isFinite( res ) ) {

		nx = res;
		ny = res;
		nz = res;

	} else if ( Array.isArray( res ) || ArrayBuffer.isView( res ) ) {

		nx = res[ 0 ];
		ny = res[ 1 ] !== undefined ? res[ 1 ] : res[ 0 ];
		nz = res[ 2 ] !== undefined ? res[ 2 ] : res[ 0 ];

	} else if ( res && typeof res === 'object' ) {

		nx = res.x;
		ny = res.y;
		nz = res.z;

	}

	return [
		Math.max( minVal, Math.round( Number.isFinite( nx ) ? nx : 32 ) ),
		Math.max( minVal, Math.round( Number.isFinite( ny ) ? ny : 32 ) ),
		Math.max( minVal, Math.round( Number.isFinite( nz ) ? nz : 32 ) )
	];

}

/**
 * Resolves a combinator op name or numeric op-code to an integer `SDF_COMBINATORS` value.
 *
 * @private
 * @param {(string|number|undefined)} op - Combinator name or code.
 * @return {number} Combinator op-code (`0..7`).
 */
function _resolveCombinator( op ) {

	if ( op === undefined || op === null ) return SDF_COMBINATORS.UNION;

	if ( typeof op === 'number' && Number.isFinite( op ) ) {

		const code = Math.round( op );
		if ( code >= 0 && code <= 7 ) return code;
		throw new Error( `SDFSculptor: Invalid combinator code ${ op }.` );

	}

	if ( typeof op === 'string' ) {

		const norm = op.trim().toLowerCase().replace( /-/g, '_' );
		if ( norm in COMBINATOR_ALIASES ) return COMBINATOR_ALIASES[ norm ];
		throw new Error( `SDFSculptor: Unknown combinator "${ op }".` );

	}

	throw new Error( `SDFSculptor: Invalid combinator "${ op }".` );

}

/**
 * Computes the forward 3x3 Three.js Euler `'XYZ'` rotation matrix `R = Rx(rx) * Ry(ry) * Rz(rz)`.
 *
 * @private
 * @param {number} rx - Rotation X in radians.
 * @param {number} ry - Rotation Y in radians.
 * @param {number} rz - Rotation Z in radians.
 * @return {Array<number>} Row-major 9-element matrix `[ r00, r01, r02, r10, r11, r12, r20, r21, r22 ]`.
 */
function _eulerXYZMatrix( rx, ry, rz ) {

	const a = Math.cos( rx );
	const b = Math.sin( rx );
	const c = Math.cos( ry );
	const d = Math.sin( ry );
	const e = Math.cos( rz );
	const f = Math.sin( rz );

	const ae = a * e;
	const af = a * f;
	const be = b * e;
	const bf = b * f;

	return [
		c * e, - c * f, d,
		af + be * d, ae - bf * d, - b * c,
		bf - ae * d, be + af * d, a * c
	];

}

/**
 * Extracts common per-primitive options (`combOp`, `smoothness`, `position`, `rotation`, `flags`).
 *
 * @private
 * @param {Object} [opts={}] - Primitive options.
 * @return {{ combOp: number, smoothness: number, flags: number, tx: number, ty: number, tz: number, rx: number, ry: number, rz: number }} Normalized op header.
 */
function _parseCommonOpts( opts = {} ) {

	const o = opts || {};
	const combOp = _resolveCombinator( o.op );
	const rawK = o.smoothness !== undefined
		? o.smoothness
		: ( o.k !== undefined ? o.k : ( o.blend !== undefined ? o.blend : ( o.chamfer !== undefined ? o.chamfer : 0.0 ) ) );
	const smoothness = Math.max( 0.0, Number.isFinite( rawK ) ? Number( rawK ) : 0.0 );

	const pos = _parseVec3( o.position, [ 0, 0, 0 ] );
	let rot;

	if ( o.rotation !== undefined && o.rotation !== null ) {

		rot = _parseVec3( o.rotation, [ 0, 0, 0 ] );

	} else if ( o.rotationDeg !== undefined && o.rotationDeg !== null ) {

		const deg = _parseVec3( o.rotationDeg, [ 0, 0, 0 ] );
		rot = [ deg[ 0 ] * DEG_TO_RAD, deg[ 1 ] * DEG_TO_RAD, deg[ 2 ] * DEG_TO_RAD ];

	} else {

		rot = [ 0, 0, 0 ];

	}

	const hasRot = Math.abs( rot[ 0 ] ) > 1e-9 || Math.abs( rot[ 1 ] ) > 1e-9 || Math.abs( rot[ 2 ] ) > 1e-9;

	let flags = 0;
	if ( o.mirrorX ) flags |= FLAG_MIRROR_X;
	if ( o.mirrorY ) flags |= FLAG_MIRROR_Y;
	if ( o.mirrorZ ) flags |= FLAG_MIRROR_Z;
	if ( hasRot ) flags |= FLAG_HAS_ROTATION;

	return {
		combOp,
		smoothness,
		flags,
		tx: pos[ 0 ],
		ty: pos[ 1 ],
		tz: pos[ 2 ],
		rx: rot[ 0 ],
		ry: rot[ 1 ],
		rz: rot[ 2 ]
	};

}

/**
 * Compiles flat `Float32Array` SDF op-code bytecode into precomputed JS evaluators matching `sdf.rs`.
 *
 * @private
 * @param {Float32Array} raw - Flat op bytecode (`opCount * SDF_OP_STRIDE`).
 * @param {number} opCount - Number of operations.
 * @return {Array<Object>} Compiled op objects.
 */
function _compileOpsJS( raw, opCount ) {

	const ops = new Array( opCount );

	for ( let i = 0; i < opCount; i ++ ) {

		const b = i * SDF_OP_STRIDE;
		const primType = Math.round( raw[ b ] );
		const combOp = Math.round( raw[ b + 1 ] );
		const k = Math.max( 0.0, raw[ b + 2 ] );
		const flags = Math.round( Math.max( 0.0, raw[ b + 3 ] ) ) | 0;
		const mirrorMask = flags & ( FLAG_MIRROR_X | FLAG_MIRROR_Y | FLAG_MIRROR_Z );
		const hasRot = ( flags & FLAG_HAS_ROTATION ) !== 0;

		const tx = raw[ b + 4 ];
		const ty = raw[ b + 5 ];
		const tz = raw[ b + 6 ];
		const rx = raw[ b + 7 ];
		const ry = raw[ b + 8 ];
		const rz = raw[ b + 9 ];

		const p0 = raw[ b + 10 ];
		const p1 = raw[ b + 11 ];
		const p2 = raw[ b + 12 ];
		const p3 = raw[ b + 13 ];

		let m00 = 1.0, m01 = 0.0, m02 = 0.0;
		let m10 = 0.0, m11 = 1.0, m12 = 0.0;
		let m20 = 0.0, m21 = 0.0, m22 = 1.0;

		if ( hasRot ) {

			const r = _eulerXYZMatrix( rx, ry, rz );
			// Inverse rotation is R^T
			m00 = r[ 0 ]; m01 = r[ 3 ]; m02 = r[ 6 ];
			m10 = r[ 1 ]; m11 = r[ 4 ]; m12 = r[ 7 ];
			m20 = r[ 2 ]; m21 = r[ 5 ]; m22 = r[ 8 ];

		}

		let a0 = 0.0, a1 = 0.0, a2 = 0.0, a3 = 0.0, a4 = 0.0, a5 = 0.0, a6 = 0.0;

		switch ( primType ) {

			case SDF_PRIMITIVES.SPHERE:
				a0 = Math.max( 0.0, p0 );
				break;

			case SDF_PRIMITIVES.BOX: {

				const hx = Math.max( 0.0, p0 );
				const hy = Math.max( 0.0, p1 );
				const hz = Math.max( 0.0, p2 );
				const rr = _clamp( p3, 0.0, Math.min( hx, hy, hz ) );
				a0 = hx - rr;
				a1 = hy - rr;
				a2 = hz - rr;
				a3 = rr;
				break;

			}

			case SDF_PRIMITIVES.CAPSULE: {

				const bax = p0 - tx;
				const bay = p1 - ty;
				const baz = p2 - tz;
				const baDot = bax * bax + bay * bay + baz * baz;
				a0 = bax;
				a1 = bay;
				a2 = baz;
				a3 = baDot > 1e-12 ? 1.0 / baDot : 0.0;
				a4 = Math.max( 0.0, p3 );
				break;

			}

			case SDF_PRIMITIVES.CYLINDER: {

				const r = Math.max( 0.0, p0 );
				const hh = Math.max( 0.0, p1 );
				const rr = _clamp( p2, 0.0, Math.min( r, hh ) );
				a0 = r - rr;
				a1 = hh - rr;
				a2 = rr;
				break;

			}

			case SDF_PRIMITIVES.TORUS:
				a0 = Math.max( 0.0, p0 );
				a1 = Math.max( 0.0, p1 );
				break;

			case SDF_PRIMITIVES.ELLIPSOID: {

				const erx = Math.max( 1e-6, p0 );
				const ery = Math.max( 1e-6, p1 );
				const erz = Math.max( 1e-6, p2 );
				const ix = 1.0 / erx;
				const iy = 1.0 / ery;
				const iz = 1.0 / erz;
				a0 = ix;
				a1 = iy;
				a2 = iz;
				a3 = ix * ix;
				a4 = iy * iy;
				a5 = iz * iz;
				a6 = - Math.min( erx, ery, erz );
				break;

			}

			case SDF_PRIMITIVES.CONE: {

				const r1 = Math.max( 0.0, p0 );
				const r2 = Math.max( 0.0, p1 );
				const h = Math.max( 1e-6, p2 );
				const k2x = r2 - r1;
				const k2y = 2.0 * h;
				a0 = r1;
				a1 = r2;
				a2 = h;
				a3 = k2x;
				a4 = k2y;
				a5 = 1.0 / ( k2x * k2x + k2y * k2y );
				break;

			}

			case SDF_PRIMITIVES.PLANE: {

				const len = Math.sqrt( p0 * p0 + p1 * p1 + p2 * p2 );

				if ( len > 1e-12 ) {

					const inv = 1.0 / len;
					a0 = p0 * inv;
					a1 = p1 * inv;
					a2 = p2 * inv;

				} else {

					a0 = 0.0;
					a1 = 1.0;
					a2 = 0.0;

				}

				a3 = p3;
				break;

			}

			case SDF_PRIMITIVES.SHELL_MODIFIER:
				a0 = Math.abs( p0 );
				break;

		}

		ops[ i ] = {
			primType,
			combOp,
			k,
			mirrorMask,
			hasRot,
			tx, ty, tz,
			m00, m01, m02,
			m10, m11, m12,
			m20, m21, m22,
			a0, a1, a2, a3, a4, a5, a6
		};

	}

	return ops;

}

/**
 * Evaluates a single compiled primitive SDF at `( px, py, pz )`.
 *
 * @private
 * @param {Object} op - Compiled op.
 * @param {number} px - World X.
 * @param {number} py - World Y.
 * @param {number} pz - World Z.
 * @return {number} Signed distance.
 */
function _evalPrimitiveJS( op, px, py, pz ) {

	const qx = ( op.mirrorMask & 1 ) !== 0 ? Math.abs( px ) : px;
	const qy = ( op.mirrorMask & 2 ) !== 0 ? Math.abs( py ) : py;
	const qz = ( op.mirrorMask & 4 ) !== 0 ? Math.abs( pz ) : pz;

	const vx = qx - op.tx;
	const vy = qy - op.ty;
	const vz = qz - op.tz;

	let lx, ly, lz;

	if ( op.hasRot ) {

		lx = op.m00 * vx + op.m01 * vy + op.m02 * vz;
		ly = op.m10 * vx + op.m11 * vy + op.m12 * vz;
		lz = op.m20 * vx + op.m21 * vy + op.m22 * vz;

	} else {

		lx = vx;
		ly = vy;
		lz = vz;

	}

	switch ( op.primType ) {

		case SDF_PRIMITIVES.SPHERE:
			return Math.sqrt( lx * lx + ly * ly + lz * lz ) - op.a0;

		case SDF_PRIMITIVES.BOX: {

			const dx = Math.abs( lx ) - op.a0;
			const dy = Math.abs( ly ) - op.a1;
			const dz = Math.abs( lz ) - op.a2;
			const ox = dx > 0.0 ? dx : 0.0;
			const oy = dy > 0.0 ? dy : 0.0;
			const oz = dz > 0.0 ? dz : 0.0;
			const outside = Math.sqrt( ox * ox + oy * oy + oz * oz );
			const m = dx > dy ? ( dx > dz ? dx : dz ) : ( dy > dz ? dy : dz );
			const inside = m < 0.0 ? m : 0.0;
			return outside + inside - op.a3;

		}

		case SDF_PRIMITIVES.CAPSULE: {

			if ( op.a3 === 0.0 ) {

				return Math.sqrt( lx * lx + ly * ly + lz * lz ) - op.a4;

			}

			const h = _clamp( ( lx * op.a0 + ly * op.a1 + lz * op.a2 ) * op.a3, 0.0, 1.0 );
			const dx = lx - op.a0 * h;
			const dy = ly - op.a1 * h;
			const dz = lz - op.a2 * h;
			return Math.sqrt( dx * dx + dy * dy + dz * dz ) - op.a4;

		}

		case SDF_PRIMITIVES.CYLINDER: {

			const dx = Math.sqrt( lx * lx + lz * lz ) - op.a0;
			const dy = Math.abs( ly ) - op.a1;
			const ox = dx > 0.0 ? dx : 0.0;
			const oy = dy > 0.0 ? dy : 0.0;
			const m = dx > dy ? dx : dy;
			return ( m < 0.0 ? m : 0.0 ) + Math.sqrt( ox * ox + oy * oy ) - op.a2;

		}

		case SDF_PRIMITIVES.TORUS: {

			const qrx = Math.sqrt( lx * lx + lz * lz ) - op.a0;
			return Math.sqrt( qrx * qrx + ly * ly ) - op.a1;

		}

		case SDF_PRIMITIVES.ELLIPSOID: {

			const k0x = lx * op.a0;
			const k0y = ly * op.a1;
			const k0z = lz * op.a2;
			const k0 = Math.sqrt( k0x * k0x + k0y * k0y + k0z * k0z );
			if ( k0 < 1e-12 ) return op.a6;
			const k1x = lx * op.a3;
			const k1y = ly * op.a4;
			const k1z = lz * op.a5;
			const k1 = Math.sqrt( k1x * k1x + k1y * k1y + k1z * k1z );
			return k0 * ( k0 - 1.0 ) / k1;

		}

		case SDF_PRIMITIVES.CONE: {

			const r1 = op.a0;
			const r2 = op.a1;
			const h = op.a2;
			const k2x = op.a3;
			const k2y = op.a4;
			const invK2Dot = op.a5;

			const qrx = Math.sqrt( lx * lx + lz * lz );
			const qry = ly;
			const rCap = qry < 0.0 ? r1 : r2;
			const cax = qrx - ( qrx < rCap ? qrx : rCap );
			const cay = Math.abs( qry ) - h;
			const t = _clamp( ( ( r2 - qrx ) * k2x + ( h - qry ) * k2y ) * invK2Dot, 0.0, 1.0 );
			const cbx = qrx - r2 + k2x * t;
			const cby = qry - h + k2y * t;
			const s = ( cbx < 0.0 && cay < 0.0 ) ? - 1.0 : 1.0;
			const caSq = cax * cax + cay * cay;
			const cbSq = cbx * cbx + cby * cby;
			return s * Math.sqrt( caSq < cbSq ? caSq : cbSq );

		}

		case SDF_PRIMITIVES.PLANE:
			return lx * op.a0 + ly * op.a1 + lz * op.a2 - op.a3;

		default:
			return 1e9;

	}

}

/**
 * Combines accumulated signed distance `d1` with primitive distance `d2` via `combOp`.
 *
 * @private
 * @param {number} d1 - Accumulated SDF.
 * @param {number} d2 - Incoming primitive SDF.
 * @param {number} combOp - Combinator code (`0..7`).
 * @param {number} k - Smoothness / chamfer radius (`>= 0`).
 * @return {number} Combined signed distance.
 */
function _combineSDFJS( d1, d2, combOp, k ) {

	switch ( combOp ) {

		case SDF_COMBINATORS.UNION:
			return d1 < d2 ? d1 : d2;

		case SDF_COMBINATORS.SUBTRACT: {

			const nd2 = - d2;
			return d1 > nd2 ? d1 : nd2;

		}

		case SDF_COMBINATORS.INTERSECT:
			return d1 > d2 ? d1 : d2;

		case SDF_COMBINATORS.SMOOTH_UNION: {

			const mn = d1 < d2 ? d1 : d2;
			if ( k <= 1e-9 ) return mn;
			const diff = k - Math.abs( d1 - d2 );
			const h = ( diff > 0.0 ? diff : 0.0 ) / k;
			return mn - h * h * h * k * ONE_SIXTH;

		}

		case SDF_COMBINATORS.SMOOTH_SUBTRACT: {

			const nd2 = - d2;
			const mx = d1 > nd2 ? d1 : nd2;
			if ( k <= 1e-9 ) return mx;
			const diff = k - Math.abs( d1 + d2 );
			const h = ( diff > 0.0 ? diff : 0.0 ) / k;
			return mx + h * h * h * k * ONE_SIXTH;

		}

		case SDF_COMBINATORS.SMOOTH_INTERSECT: {

			const mx = d1 > d2 ? d1 : d2;
			if ( k <= 1e-9 ) return mx;
			const diff = k - Math.abs( d1 - d2 );
			const h = ( diff > 0.0 ? diff : 0.0 ) / k;
			return mx + h * h * h * k * ONE_SIXTH;

		}

		case SDF_COMBINATORS.CHAMFER_UNION: {

			const mn = d1 < d2 ? d1 : d2;
			if ( k <= 1e-9 ) return mn;
			const ch = ( d1 - k + d2 ) * SQRT1_2;
			return mn < ch ? mn : ch;

		}

		case SDF_COMBINATORS.CHAMFER_SUBTRACT: {

			const nd2 = - d2;
			const mx = d1 > nd2 ? d1 : nd2;
			if ( k <= 1e-9 ) return mx;
			const ch = ( d1 + k - d2 ) * SQRT1_2;
			return mx > ch ? mx : ch;

		}

		default:
			return d1 < d2 ? d1 : d2;

	}

}

/**
 * Evaluates a compiled op list at `( px, py, pz )`.
 *
 * @private
 * @param {Array<Object>} ops - Compiled ops.
 * @param {number} px - World X.
 * @param {number} py - World Y.
 * @param {number} pz - World Z.
 * @return {number} Signed distance.
 */
function _evalOpsJS( ops, px, py, pz ) {

	let acc = 1e9;
	let hasAcc = false;

	for ( let i = 0; i < ops.length; i ++ ) {

		const op = ops[ i ];

		if ( op.primType === SDF_PRIMITIVES.SHELL_MODIFIER ) {

			if ( hasAcc ) acc = Math.abs( acc ) - op.a0;
			continue;

		}

		const d = _evalPrimitiveJS( op, px, py, pz );

		if ( ! hasAcc ) {

			acc = d;
			hasAcc = true;

		} else {

			acc = _combineSDFJS( acc, d, op.combOp, op.k );

		}

	}

	return acc;

}

/**
 * Pure-JS texel-centered SDF volume sampler matching `sdf_sample_grid`.
 *
 * @private
 * @param {Float32Array} rawOps - Encoded op bytecode.
 * @param {number} opCount - Number of ops.
 * @param {number} minX - Bounds min X.
 * @param {number} minY - Bounds min Y.
 * @param {number} minZ - Bounds min Z.
 * @param {number} maxX - Bounds max X.
 * @param {number} maxY - Bounds max Y.
 * @param {number} maxZ - Bounds max Z.
 * @param {number} nx - Grid X size.
 * @param {number} ny - Grid Y size.
 * @param {number} nz - Grid Z size.
 * @return {Float32Array} Flat `nx * ny * nz` signed distance buffer.
 */
function _sampleGridJS( rawOps, opCount, minX, minY, minZ, maxX, maxY, maxZ, nx, ny, nz ) {

	const ops = _compileOpsJS( rawOps, opCount );
	const out = new Float32Array( nx * ny * nz );
	const dx = ( maxX - minX ) / nx;
	const dy = ( maxY - minY ) / ny;
	const dz = ( maxZ - minZ ) / nz;
	const strideZ = nx * ny;

	for ( let iz = 0; iz < nz; iz ++ ) {

		const pz = minZ + ( iz + 0.5 ) * dz;
		const zOff = iz * strideZ;

		for ( let iy = 0; iy < ny; iy ++ ) {

			const py = minY + ( iy + 0.5 ) * dy;
			const yzOff = zOff + iy * nx;

			for ( let ix = 0; ix < nx; ix ++ ) {

				const px = minX + ( ix + 0.5 ) * dx;
				out[ yzOff + ix ] = _evalOpsJS( ops, px, py, pz );

			}

		}

	}

	return out;

}

/**
 * Resolves checkerboard sign patterns on grid faces identically to `sdf.rs`.
 *
 * @private
 * @param {Array<Object>} ops - Compiled ops.
 * @param {Float64Array} grid - Lattice corner scalar grid.
 * @param {number} gx - Corner count X (`nx + 1`).
 * @param {number} gy - Corner count Y (`ny + 1`).
 * @param {number} gz - Corner count Z (`nz + 1`).
 * @param {number} minX - Bounds min X.
 * @param {number} minY - Bounds min Y.
 * @param {number} minZ - Bounds min Z.
 * @param {number} dx - Cell width X.
 * @param {number} dy - Cell width Y.
 * @param {number} dz - Cell width Z.
 */
function _resolveCheckerboardFacesJS( ops, grid, gx, gy, gz, minX, minY, minZ, dx, dy, dz ) {

	const gxy = gx * gy;

	const fixFace = ( i00, i10, i11, i01, cx, cy, cz ) => {

		const s00 = grid[ i00 ] < 0.0;
		const s10 = grid[ i10 ] < 0.0;
		const s11 = grid[ i11 ] < 0.0;
		const s01 = grid[ i01 ] < 0.0;

		if ( s00 === s11 && s10 === s01 && s00 !== s10 ) {

			const centerIn = _evalOpsJS( ops, cx, cy, cz ) < 0.0;

			if ( s00 !== centerIn ) {

				const target = Math.abs( grid[ i00 ] ) <= Math.abs( grid[ i11 ] ) ? i00 : i11;
				grid[ target ] = centerIn ? - 1e-6 : 1e-6;

			} else {

				const target = Math.abs( grid[ i10 ] ) <= Math.abs( grid[ i01 ] ) ? i10 : i01;
				grid[ target ] = centerIn ? - 1e-6 : 1e-6;

			}

			return true;

		}

		return false;

	};

	for ( let pass = 0; pass < 4; pass ++ ) {

		let changed = false;

		// XY faces (constant iz)
		for ( let iz = 0; iz < gz; iz ++ ) {

			const cz = minZ + iz * dz;
			const zOff = iz * gxy;

			for ( let iy = 0; iy < gy - 1; iy ++ ) {

				const cy = minY + ( iy + 0.5 ) * dy;
				const y0 = zOff + iy * gx;
				const y1 = y0 + gx;

				for ( let ix = 0; ix < gx - 1; ix ++ ) {

					const cx = minX + ( ix + 0.5 ) * dx;
					if ( fixFace( y0 + ix, y0 + ix + 1, y1 + ix + 1, y1 + ix, cx, cy, cz ) ) {

						changed = true;

					}

				}

			}

		}

		// XZ faces (constant iy)
		for ( let iz = 0; iz < gz - 1; iz ++ ) {

			const cz = minZ + ( iz + 0.5 ) * dz;
			const z0 = iz * gxy;
			const z1 = z0 + gxy;

			for ( let iy = 0; iy < gy; iy ++ ) {

				const cy = minY + iy * dy;
				const yOff = iy * gx;

				for ( let ix = 0; ix < gx - 1; ix ++ ) {

					const cx = minX + ( ix + 0.5 ) * dx;
					if ( fixFace(
						z0 + yOff + ix,
						z0 + yOff + ix + 1,
						z1 + yOff + ix + 1,
						z1 + yOff + ix,
						cx, cy, cz
					) ) {

						changed = true;

					}

				}

			}

		}

		// YZ faces (constant ix)
		for ( let iz = 0; iz < gz - 1; iz ++ ) {

			const cz = minZ + ( iz + 0.5 ) * dz;
			const z0 = iz * gxy;
			const z1 = z0 + gxy;

			for ( let iy = 0; iy < gy - 1; iy ++ ) {

				const cy = minY + ( iy + 0.5 ) * dy;
				const y0 = iy * gx;
				const y1 = y0 + gx;

				for ( let ix = 0; ix < gx; ix ++ ) {

					const cx = minX + ix * dx;
					if ( fixFace(
						z0 + y0 + ix,
						z0 + y1 + ix,
						z1 + y1 + ix,
						z1 + y0 + ix,
						cx, cy, cz
					) ) {

						changed = true;

					}

				}

			}

		}

		if ( ! changed ) break;

	}

}

/**
 * Appends 1 outward-CCW quad `( q0, q1, q2, q3 )` as 2 triangles split along the shorter diagonal.
 *
 * @private
 * @param {Array<number>} posList - Flat vertex positions (`f32`-rounded).
 * @param {Array<number>} idxList - Flat triangle index list.
 * @param {number} q0 - Quad corner 0.
 * @param {number} q1 - Quad corner 1.
 * @param {number} q2 - Quad corner 2.
 * @param {number} q3 - Quad corner 3.
 */
function _emitQuadJS( posList, idxList, q0, q1, q2, q3 ) {

	const p0 = q0 * 3;
	const p1 = q1 * 3;
	const p2 = q2 * 3;
	const p3 = q3 * 3;

	const d02x = posList[ p2 ] - posList[ p0 ];
	const d02y = posList[ p2 + 1 ] - posList[ p0 + 1 ];
	const d02z = posList[ p2 + 2 ] - posList[ p0 + 2 ];
	const d02Sq = d02x * d02x + d02y * d02y + d02z * d02z;

	const d13x = posList[ p3 ] - posList[ p1 ];
	const d13y = posList[ p3 + 1 ] - posList[ p1 + 1 ];
	const d13z = posList[ p3 + 2 ] - posList[ p1 + 2 ];
	const d13Sq = d13x * d13x + d13y * d13y + d13z * d13z;

	if ( d02Sq <= d13Sq * 1.0001 ) {

		idxList.push( q0, q1, q2, q0, q2, q3 );

	} else {

		idxList.push( q0, q1, q3, q1, q2, q3 );

	}

}

/**
 * Pure-JS Dual Surface Nets all-quad mesh extractor numerically equivalent to `sdf_mesh_surface_nets`.
 *
 * @private
 * @param {Float32Array} rawOps - Encoded op bytecode.
 * @param {number} opCount - Number of ops.
 * @param {number} minX - Bounds min X.
 * @param {number} minY - Bounds min Y.
 * @param {number} minZ - Bounds min Z.
 * @param {number} maxX - Bounds max X.
 * @param {number} maxY - Bounds max Y.
 * @param {number} maxZ - Bounds max Z.
 * @param {number} nx - Grid cells X.
 * @param {number} ny - Grid cells Y.
 * @param {number} nz - Grid cells Z.
 * @return {{ positions: Float32Array, normals: Float32Array, indices: Uint32Array }} Extracted mesh buffers.
 */
function _meshSurfaceNetsJS( rawOps, opCount, minX, minY, minZ, maxX, maxY, maxZ, nx, ny, nz ) {

	if ( opCount <= 0 || nx < 2 || ny < 2 || nz < 2 ) {

		return {
			positions: new Float32Array( 0 ),
			normals: new Float32Array( 0 ),
			indices: new Uint32Array( 0 )
		};

	}

	const ops = _compileOpsJS( rawOps, opCount );
	const gx = nx + 1;
	const gy = ny + 1;
	const gz = nz + 1;
	const gxy = gx * gy;
	const nxy = nx * ny;

	const dx = ( maxX - minX ) / nx;
	const dy = ( maxY - minY ) / ny;
	const dz = ( maxZ - minZ ) / nz;
	const cellSize = Math.min( dx, dy, dz );
	const gradEps = _clamp( cellSize * 0.01, 1e-5, 1e-3 );
	const invTwoEps = 0.5 / gradEps;
	const maxStep = 0.35 * cellSize;
	const marginX = CELL_MARGIN * dx;
	const marginY = CELL_MARGIN * dy;
	const marginZ = CELL_MARGIN * dz;

	// 1. Evaluate SDF scalar grid on (nx+1) x (ny+1) x (nz+1) lattice corners
	const grid = new Float64Array( gx * gy * gz );

	for ( let iz = 0; iz < gz; iz ++ ) {

		const pz = minZ + iz * dz;
		const zOff = iz * gxy;

		for ( let iy = 0; iy < gy; iy ++ ) {

			const py = minY + iy * dy;
			const yzOff = zOff + iy * gx;

			for ( let ix = 0; ix < gx; ix ++ ) {

				const px = minX + ix * dx;
				grid[ yzOff + ix ] = _evalOpsJS( ops, px, py, pz );

			}

		}

	}

	_resolveCheckerboardFacesJS( ops, grid, gx, gy, gz, minX, minY, minZ, dx, dy, dz );

	// 2. Emit 1 Newton-projected dual vertex + analytical SDF normal per active cell
	const cellVid = new Uint32Array( nx * ny * nz );
	cellVid.fill( INVALID_VID );
	const posList = [];
	const normList = [];
	const cvals = new Float64Array( 8 );

	for ( let iz = 0; iz < nz; iz ++ ) {

		const z0 = minZ + iz * dz;
		const cz0 = iz * gxy;
		const cz1 = cz0 + gxy;
		const cellZOff = iz * nxy;

		for ( let iy = 0; iy < ny; iy ++ ) {

			const y0 = minY + iy * dy;
			const cy0 = iy * gx;
			const cy1 = cy0 + gx;
			const cellYZOff = cellZOff + iy * nx;

			for ( let ix = 0; ix < nx; ix ++ ) {

				const d000 = grid[ cz0 + cy0 + ix ];
				const d100 = grid[ cz0 + cy0 + ix + 1 ];
				const d010 = grid[ cz0 + cy1 + ix ];
				const d110 = grid[ cz0 + cy1 + ix + 1 ];
				const d001 = grid[ cz1 + cy0 + ix ];
				const d101 = grid[ cz1 + cy0 + ix + 1 ];
				const d011 = grid[ cz1 + cy1 + ix ];
				const d111 = grid[ cz1 + cy1 + ix + 1 ];

				const mask =
					( d000 < 0.0 ? 1 : 0 ) |
					( d100 < 0.0 ? 2 : 0 ) |
					( d010 < 0.0 ? 4 : 0 ) |
					( d110 < 0.0 ? 8 : 0 ) |
					( d001 < 0.0 ? 16 : 0 ) |
					( d101 < 0.0 ? 32 : 0 ) |
					( d011 < 0.0 ? 64 : 0 ) |
					( d111 < 0.0 ? 128 : 0 );

				if ( mask === 0 || mask === 255 ) continue;

				cvals[ 0 ] = d000;
				cvals[ 1 ] = d100;
				cvals[ 2 ] = d010;
				cvals[ 3 ] = d110;
				cvals[ 4 ] = d001;
				cvals[ 5 ] = d101;
				cvals[ 6 ] = d011;
				cvals[ 7 ] = d111;

				let sumX = 0.0;
				let sumY = 0.0;
				let sumZ = 0.0;
				let crossings = 0;

				for ( let e = 0; e < 12; e ++ ) {

					const ea = CUBE_EDGES[ e ][ 0 ];
					const eb = CUBE_EDGES[ e ][ 1 ];
					const va = cvals[ ea ];
					const vb = cvals[ eb ];

					if ( ( va < 0.0 ) !== ( vb < 0.0 ) ) {

						const denom = va - vb;
						const t = Math.abs( denom ) > 1e-12 ? _clamp( va / denom, 0.0, 1.0 ) : 0.5;
						const oa = CORNER_OFFS[ ea ];
						const ob = CORNER_OFFS[ eb ];
						sumX += oa[ 0 ] + t * ( ob[ 0 ] - oa[ 0 ] );
						sumY += oa[ 1 ] + t * ( ob[ 1 ] - oa[ 1 ] );
						sumZ += oa[ 2 ] + t * ( ob[ 2 ] - oa[ 2 ] );
						crossings ++;

					}

				}

				const invC = crossings > 0 ? 1.0 / crossings : 0.5;
				const x0 = minX + ix * dx;
				let px = x0 + ( sumX * invC ) * dx;
				let py = y0 + ( sumY * invC ) * dy;
				let pz = z0 + ( sumZ * invC ) * dz;

				const loX = x0 + marginX;
				const hiX = x0 + dx - marginX;
				const loY = y0 + marginY;
				const hiY = y0 + dy - marginY;
				const loZ = z0 + marginZ;
				const hiZ = z0 + dz - marginZ;

				// 2 Newton projection steps onto the exact analytical zero-isosurface
				for ( let stepIdx = 0; stepIdx < 2; stepIdx ++ ) {

					const val = _evalOpsJS( ops, px, py, pz );
					const gxV = ( _evalOpsJS( ops, px + gradEps, py, pz ) - _evalOpsJS( ops, px - gradEps, py, pz ) ) * invTwoEps;
					const gyV = ( _evalOpsJS( ops, px, py + gradEps, pz ) - _evalOpsJS( ops, px, py - gradEps, pz ) ) * invTwoEps;
					const gzV = ( _evalOpsJS( ops, px, py, pz + gradEps ) - _evalOpsJS( ops, px, py, pz - gradEps ) ) * invTwoEps;
					const gSq = gxV * gxV + gyV * gyV + gzV * gzV;

					if ( gSq > 1e-12 ) {

						const step = _clamp( val / gSq, - maxStep, maxStep );
						px = _clamp( px - step * gxV, loX, hiX );
						py = _clamp( py - step * gyV, loY, hiY );
						pz = _clamp( pz - step * gzV, loZ, hiZ );

					}

				}

				px = _clamp( px, loX, hiX );
				py = _clamp( py, loY, hiY );
				pz = _clamp( pz, loZ, hiZ );

				// Analytical central-difference SDF gradient normal
				const nxV = _evalOpsJS( ops, px + gradEps, py, pz ) - _evalOpsJS( ops, px - gradEps, py, pz );
				const nyV = _evalOpsJS( ops, px, py + gradEps, pz ) - _evalOpsJS( ops, px, py - gradEps, pz );
				const nzV = _evalOpsJS( ops, px, py, pz + gradEps ) - _evalOpsJS( ops, px, py, pz - gradEps );
				const nLen = Math.sqrt( nxV * nxV + nyV * nyV + nzV * nzV );

				let fnx = 0.0;
				let fny = 1.0;
				let fnz = 0.0;

				if ( nLen > 1e-12 ) {

					const inv = 1.0 / nLen;
					fnx = nxV * inv;
					fny = nyV * inv;
					fnz = nzV * inv;

				}

				const vid = ( posList.length / 3 ) | 0;
				cellVid[ cellYZOff + ix ] = vid;
				posList.push( Math.fround( px ), Math.fround( py ), Math.fround( pz ) );
				normList.push( Math.fround( fnx ), Math.fround( fny ), Math.fround( fnz ) );

			}

		}

	}

	const vCount = ( posList.length / 3 ) | 0;

	if ( vCount === 0 ) {

		return {
			positions: new Float32Array( 0 ),
			normals: new Float32Array( 0 ),
			indices: new Uint32Array( 0 )
		};

	}

	// 3. Emit 1 outward-CCW quad per interior sign-changing lattice edge
	const idxList = [];

	// 3a. Interior X-directed edges
	for ( let iz = 1; iz < nz; iz ++ ) {

		const gZ = iz * gxy;
		const cz0 = ( iz - 1 ) * nxy;
		const cz1 = iz * nxy;

		for ( let iy = 1; iy < ny; iy ++ ) {

			const gYZ = gZ + iy * gx;
			const cy0 = ( iy - 1 ) * nx;
			const cy1 = iy * nx;

			for ( let ix = 0; ix < nx; ix ++ ) {

				const s0 = grid[ gYZ + ix ] < 0.0;
				const s1 = grid[ gYZ + ix + 1 ] < 0.0;
				if ( s0 === s1 ) continue;

				const c00 = cellVid[ cz0 + cy0 + ix ];
				const c10 = cellVid[ cz0 + cy1 + ix ];
				const c11 = cellVid[ cz1 + cy1 + ix ];
				const c01 = cellVid[ cz1 + cy0 + ix ];
				if ( c00 === INVALID_VID || c10 === INVALID_VID || c11 === INVALID_VID || c01 === INVALID_VID ) continue;

				if ( s0 ) {

					_emitQuadJS( posList, idxList, c00, c10, c11, c01 );

				} else {

					_emitQuadJS( posList, idxList, c00, c01, c11, c10 );

				}

			}

		}

	}

	// 3b. Interior Y-directed edges
	for ( let iz = 1; iz < nz; iz ++ ) {

		const gZ = iz * gxy;
		const cz0 = ( iz - 1 ) * nxy;
		const cz1 = iz * nxy;

		for ( let iy = 0; iy < ny; iy ++ ) {

			const gY0 = gZ + iy * gx;
			const gY1 = gY0 + gx;
			const cy = iy * nx;

			for ( let ix = 1; ix < nx; ix ++ ) {

				const s0 = grid[ gY0 + ix ] < 0.0;
				const s1 = grid[ gY1 + ix ] < 0.0;
				if ( s0 === s1 ) continue;

				const c00 = cellVid[ cz0 + cy + ( ix - 1 ) ];
				const c01 = cellVid[ cz1 + cy + ( ix - 1 ) ];
				const c11 = cellVid[ cz1 + cy + ix ];
				const c10 = cellVid[ cz0 + cy + ix ];
				if ( c00 === INVALID_VID || c01 === INVALID_VID || c11 === INVALID_VID || c10 === INVALID_VID ) continue;

				if ( s0 ) {

					_emitQuadJS( posList, idxList, c00, c01, c11, c10 );

				} else {

					_emitQuadJS( posList, idxList, c00, c10, c11, c01 );

				}

			}

		}

	}

	// 3c. Interior Z-directed edges
	for ( let iz = 0; iz < nz; iz ++ ) {

		const gZ0 = iz * gxy;
		const gZ1 = gZ0 + gxy;
		const cz = iz * nxy;

		for ( let iy = 1; iy < ny; iy ++ ) {

			const gY = iy * gx;
			const cy0 = ( iy - 1 ) * nx;
			const cy1 = iy * nx;

			for ( let ix = 1; ix < nx; ix ++ ) {

				const s0 = grid[ gZ0 + gY + ix ] < 0.0;
				const s1 = grid[ gZ1 + gY + ix ] < 0.0;
				if ( s0 === s1 ) continue;

				const c00 = cellVid[ cz + cy0 + ( ix - 1 ) ];
				const c10 = cellVid[ cz + cy0 + ix ];
				const c11 = cellVid[ cz + cy1 + ix ];
				const c01 = cellVid[ cz + cy1 + ( ix - 1 ) ];
				if ( c00 === INVALID_VID || c10 === INVALID_VID || c11 === INVALID_VID || c01 === INVALID_VID ) continue;

				if ( s0 ) {

					_emitQuadJS( posList, idxList, c00, c10, c11, c01 );

				} else {

					_emitQuadJS( posList, idxList, c00, c01, c11, c10 );

				}

			}

		}

	}

	if ( idxList.length === 0 ) {

		return {
			positions: new Float32Array( 0 ),
			normals: new Float32Array( 0 ),
			indices: new Uint32Array( 0 )
		};

	}

	// Compact any unreferenced vertices (matches sdf.rs when tight custom bounds clip a boundary corner)
	const used = new Uint8Array( vCount );
	let usedCount = 0;

	for ( let i = 0; i < idxList.length; i ++ ) {

		const ui = idxList[ i ];

		if ( used[ ui ] === 0 ) {

			used[ ui ] = 1;
			usedCount ++;

		}

	}

	if ( usedCount < vCount ) {

		const remap = new Uint32Array( vCount );
		const positions = new Float32Array( usedCount * 3 );
		const normals = new Float32Array( usedCount * 3 );
		let nextId = 0;

		for ( let i = 0; i < vCount; i ++ ) {

			if ( used[ i ] !== 0 ) {

				remap[ i ] = nextId;
				const dst = nextId * 3;
				const src = i * 3;
				positions[ dst ] = posList[ src ];
				positions[ dst + 1 ] = posList[ src + 1 ];
				positions[ dst + 2 ] = posList[ src + 2 ];
				normals[ dst ] = normList[ src ];
				normals[ dst + 1 ] = normList[ src + 1 ];
				normals[ dst + 2 ] = normList[ src + 2 ];
				nextId ++;

			}

		}

		const indices = new Uint32Array( idxList.length );

		for ( let i = 0; i < idxList.length; i ++ ) {

			indices[ i ] = remap[ idxList[ i ] ];

		}

		return { positions, normals, indices };

	}

	return {
		positions: new Float32Array( posList ),
		normals: new Float32Array( normList ),
		indices: new Uint32Array( idxList )
	};

}

/**
 * Computes conservative world-space AABB for a single encoded op record.
 * Returns `null` for unbounded (`PLANE`) or modifier (`SHELL_MODIFIER`) ops.
 *
 * @private
 * @param {Object} opRec - Internal op descriptor.
 * @return {?{ minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number }} Conservative AABB.
 */
function _computeOpAABB( opRec ) {

	const t = opRec.primType;

	if ( t === SDF_PRIMITIVES.PLANE || t === SDF_PRIMITIVES.SHELL_MODIFIER ) {

		return null;

	}

	let minX, minY, minZ, maxX, maxY, maxZ;

	if ( t === SDF_PRIMITIVES.CAPSULE ) {

		const ax = opRec.tx;
		const ay = opRec.ty;
		const az = opRec.tz;
		const bx = opRec.p0;
		const by = opRec.p1;
		const bz = opRec.p2;
		const r = Math.max( 0.0, opRec.p3 );
		minX = Math.min( ax, bx ) - r;
		minY = Math.min( ay, by ) - r;
		minZ = Math.min( az, bz ) - r;
		maxX = Math.max( ax, bx ) + r;
		maxY = Math.max( ay, by ) + r;
		maxZ = Math.max( az, bz ) + r;

	} else {

		let hx = 0;
		let hy = 0;
		let hz = 0;

		switch ( t ) {

			case SDF_PRIMITIVES.SPHERE:
				hx = hy = hz = Math.max( 0.0, opRec.p0 );
				break;

			case SDF_PRIMITIVES.BOX:
				hx = Math.max( 0.0, opRec.p0 );
				hy = Math.max( 0.0, opRec.p1 );
				hz = Math.max( 0.0, opRec.p2 );
				break;

			case SDF_PRIMITIVES.CYLINDER:
				hx = hz = Math.max( 0.0, opRec.p0 );
				hy = Math.max( 0.0, opRec.p1 );
				break;

			case SDF_PRIMITIVES.TORUS:
				hx = hz = Math.max( 0.0, opRec.p0 ) + Math.max( 0.0, opRec.p1 );
				hy = Math.max( 0.0, opRec.p1 );
				break;

			case SDF_PRIMITIVES.ELLIPSOID:
				hx = Math.max( 0.0, opRec.p0 );
				hy = Math.max( 0.0, opRec.p1 );
				hz = Math.max( 0.0, opRec.p2 );
				break;

			case SDF_PRIMITIVES.CONE: {

				const rMax = Math.max( 0.0, opRec.p0, opRec.p1 );
				hx = hz = rMax;
				hy = Math.max( 0.0, opRec.p2 );
				break;

			}

		}

		let wx = hx;
		let wy = hy;
		let wz = hz;

		if ( ( opRec.flags & FLAG_HAS_ROTATION ) !== 0 ) {

			const r = _eulerXYZMatrix( opRec.rx, opRec.ry, opRec.rz );
			wx = Math.abs( r[ 0 ] ) * hx + Math.abs( r[ 1 ] ) * hy + Math.abs( r[ 2 ] ) * hz;
			wy = Math.abs( r[ 3 ] ) * hx + Math.abs( r[ 4 ] ) * hy + Math.abs( r[ 5 ] ) * hz;
			wz = Math.abs( r[ 6 ] ) * hx + Math.abs( r[ 7 ] ) * hy + Math.abs( r[ 8 ] ) * hz;

		}

		minX = opRec.tx - wx;
		minY = opRec.ty - wy;
		minZ = opRec.tz - wz;
		maxX = opRec.tx + wx;
		maxY = opRec.ty + wy;
		maxZ = opRec.tz + wz;

	}

	if ( ( opRec.flags & FLAG_MIRROR_X ) !== 0 ) {

		const ext = Math.max( Math.abs( minX ), Math.abs( maxX ) );
		minX = - ext;
		maxX = ext;

	}

	if ( ( opRec.flags & FLAG_MIRROR_Y ) !== 0 ) {

		const ext = Math.max( Math.abs( minY ), Math.abs( maxY ) );
		minY = - ext;
		maxY = ext;

	}

	if ( ( opRec.flags & FLAG_MIRROR_Z ) !== 0 ) {

		const ext = Math.max( Math.abs( minZ ), Math.abs( maxZ ) );
		minZ = - ext;
		maxZ = ext;

	}

	return { minX, minY, minZ, maxX, maxY, maxZ };

}

/**
 * Returns high-resolution elapsed timestamp in milliseconds.
 *
 * @private
 * @return {number} Current timestamp in milliseconds.
 */
function _nowMs() {

	return typeof performance !== 'undefined' && typeof performance.now === 'function'
		? performance.now()
		: Date.now();

}

// ---------------------------------------------------------------------------
// SDFSculptor Class
// ---------------------------------------------------------------------------

/**
 * Fluent & JSON-driven Smooth-Boolean 3D SDF Sculptor with Dual Surface Nets all-quad
 * mesh extraction and 3D SDF `Data3DTexture` volume baking.
 */
export class SDFSculptor {

	/**
	 * Constructs a new `SDFSculptor`.
	 *
	 * @param {Object} [options={}] - Sculptor configuration.
	 * @param {?(Box3|{min:Array<number>|Vector3,max:Array<number>|Vector3})} [options.bounds=null] - Explicit world bounds (auto-computed when `null`).
	 * @param {(number|Array<number>)} [options.resolution=32] - Voxel grid resolution `N` or `[ nx, ny, nz ]`.
	 * @param {?number} [options.padding=null] - World-space auto-bounds padding (`null` = automatic 12% scale-adaptive margin).
	 */
	constructor( options = {} ) {

		const opts = options || {};

		/**
		 * Optional explicit world-space bounds overriding auto-bounds.
		 *
		 * @type {?Box3}
		 */
		this.bounds = _parseBounds( opts.bounds );

		/**
		 * Default voxel grid resolution `[ nx, ny, nz ]`.
		 *
		 * @type {Array<number>}
		 */
		this.resolution = _resolveResolution( opts.resolution !== undefined ? opts.resolution : 32, 2 );

		/**
		 * Optional explicit auto-bounds padding in world units (`null` selects scale-adaptive padding).
		 *
		 * @type {?number}
		 */
		this.padding = ( typeof opts.padding === 'number' && Number.isFinite( opts.padding ) && opts.padding >= 0 )
			? opts.padding
			: null;

		/**
		 * Internal ordered list of SDF operation descriptors.
		 *
		 * @private
		 * @type {Array<Object>}
		 */
		this._ops = [];

		/**
		 * Cached compiled ops for fast repeated `evaluatePoint()` queries.
		 *
		 * @private
		 * @type {?Array<Object>}
		 */
		this._compiledCache = null;

	}

	/**
	 * Number of queued SDF operations.
	 *
	 * @type {number}
	 */
	get opCount() {

		return this._ops.length;

	}

	/**
	 * Clears all operations from this sculptor.
	 *
	 * @return {SDFSculptor} This sculptor for chaining.
	 */
	clear() {

		this._ops.length = 0;
		this._compiledCache = null;
		return this;

	}

	/**
	 * Creates a deep clone of this sculptor and all queued operations.
	 *
	 * @return {SDFSculptor} Cloned sculptor.
	 */
	clone() {

		const copy = new SDFSculptor( {
			bounds: this.bounds ? this.bounds.clone() : null,
			resolution: this.resolution.slice(),
			padding: this.padding
		} );

		for ( let i = 0; i < this._ops.length; i ++ ) {

			copy._ops.push( { ...this._ops[ i ] } );

		}

		return copy;

	}

	/**
	 * Appends a raw normalized op record and invalidates the compiled CPU cache.
	 *
	 * @private
	 * @param {number} primType - Primitive op-code.
	 * @param {Object} header - Normalized op header from `_parseCommonOpts`.
	 * @param {number} [p0=0] - Param 0.
	 * @param {number} [p1=0] - Param 1.
	 * @param {number} [p2=0] - Param 2.
	 * @param {number} [p3=0] - Param 3.
	 * @param {number} [p4=0] - Param 4.
	 * @param {number} [p5=0] - Param 5.
	 * @return {SDFSculptor} This sculptor for chaining.
	 */
	_pushOp( primType, header, p0 = 0, p1 = 0, p2 = 0, p3 = 0, p4 = 0, p5 = 0 ) {

		this._ops.push( {
			primType,
			combOp: header.combOp,
			smoothness: header.smoothness,
			flags: header.flags,
			tx: header.tx,
			ty: header.ty,
			tz: header.tz,
			rx: header.rx,
			ry: header.ry,
			rz: header.rz,
			p0,
			p1,
			p2,
			p3,
			p4,
			p5
		} );
		this._compiledCache = null;
		return this;

	}

	/**
	 * Adds a sphere primitive of the given `radius`.
	 *
	 * @param {number} radius - Sphere radius (`>= 0`).
	 * @param {Object} [opts={}] - Boolean op, smoothness, transform, and mirror flags.
	 * @return {SDFSculptor} This sculptor for chaining.
	 */
	sphere( radius, opts = {} ) {

		const h = _parseCommonOpts( opts );
		return this._pushOp( SDF_PRIMITIVES.SPHERE, h, Math.max( 0, Number( radius ) || 0 ) );

	}

	/**
	 * Adds a box (optionally rounded via `opts.roundRadius` or `opts.bevel`) of outer dimensions
	 * `width x height x depth`.
	 *
	 * @param {number} width - Full box width along X.
	 * @param {number} height - Full box height along Y.
	 * @param {number} depth - Full box depth along Z.
	 * @param {Object} [opts={}] - Boolean op, `roundRadius`/`bevel`, smoothness, transform, and mirror flags.
	 * @return {SDFSculptor} This sculptor for chaining.
	 */
	box( width, height, depth, opts = {} ) {

		const o = opts || {};
		const h = _parseCommonOpts( o );
		const rr = o.roundRadius !== undefined ? Number( o.roundRadius ) : ( o.bevel !== undefined ? Number( o.bevel ) : 0 );
		return this._pushOp(
			SDF_PRIMITIVES.BOX,
			h,
			Math.max( 0, ( Number( width ) || 0 ) * 0.5 ),
			Math.max( 0, ( Number( height ) || 0 ) * 0.5 ),
			Math.max( 0, ( Number( depth ) || 0 ) * 0.5 ),
			Math.max( 0, Number.isFinite( rr ) ? rr : 0 )
		);

	}

	/**
	 * Adds a rounded box of outer dimensions `width x height x depth` and corner `roundRadius`.
	 *
	 * @param {number} width - Full box width along X.
	 * @param {number} height - Full box height along Y.
	 * @param {number} depth - Full box depth along Z.
	 * @param {number} [roundRadius=0.05] - Corner rounding radius.
	 * @param {Object} [opts={}] - Boolean op, smoothness, transform, and mirror flags.
	 * @return {SDFSculptor} This sculptor for chaining.
	 */
	roundedBox( width, height, depth, roundRadius = 0.05, opts = {} ) {

		return this.box( width, height, depth, { ...opts, roundRadius } );

	}

	/**
	 * Adds a capsule spanning segment `[ pointA, pointB ]` with radius `radius`.
	 * If `opts.rotation` / `opts.rotationDeg` or `opts.position` are supplied, they transform both
	 * endpoints before encoding so mirroring and world coordinates remain exact.
	 *
	 * @param {(Array<number>|Vector3|{x:number,y:number,z:number})} pointA - Segment start point.
	 * @param {(Array<number>|Vector3|{x:number,y:number,z:number})} pointB - Segment end point.
	 * @param {number} radius - Capsule radius (`>= 0`).
	 * @param {Object} [opts={}] - Boolean op, smoothness, transform, and mirror flags.
	 * @return {SDFSculptor} This sculptor for chaining.
	 */
	capsule( pointA, pointB, radius, opts = {} ) {

		const h = _parseCommonOpts( opts );
		const a = _parseVec3( pointA, [ 0, - 0.5, 0 ] );
		const b = _parseVec3( pointB, [ 0, 0.5, 0 ] );

		let ax = a[ 0 ], ay = a[ 1 ], az = a[ 2 ];
		let bx = b[ 0 ], by = b[ 1 ], bz = b[ 2 ];

		if ( ( h.flags & FLAG_HAS_ROTATION ) !== 0 ) {

			const r = _eulerXYZMatrix( h.rx, h.ry, h.rz );
			const nax = r[ 0 ] * ax + r[ 1 ] * ay + r[ 2 ] * az;
			const nay = r[ 3 ] * ax + r[ 4 ] * ay + r[ 5 ] * az;
			const naz = r[ 6 ] * ax + r[ 7 ] * ay + r[ 8 ] * az;
			const nbx = r[ 0 ] * bx + r[ 1 ] * by + r[ 2 ] * bz;
			const nby = r[ 3 ] * bx + r[ 4 ] * by + r[ 5 ] * bz;
			const nbz = r[ 6 ] * bx + r[ 7 ] * by + r[ 8 ] * bz;
			ax = nax; ay = nay; az = naz;
			bx = nbx; by = nby; bz = nbz;

		}

		ax += h.tx; ay += h.ty; az += h.tz;
		bx += h.tx; by += h.ty; bz += h.tz;

		const capHeader = {
			combOp: h.combOp,
			smoothness: h.smoothness,
			flags: h.flags & ~ FLAG_HAS_ROTATION,
			tx: ax,
			ty: ay,
			tz: az,
			rx: 0,
			ry: 0,
			rz: 0
		};

		return this._pushOp( SDF_PRIMITIVES.CAPSULE, capHeader, bx, by, bz, Math.max( 0, Number( radius ) || 0 ) );

	}

	/**
	 * Adds a Y-aligned capped cylinder of outer `radius` and total `height` (with optional
	 * rim rounding via `opts.roundRadius` or `opts.bevel`).
	 *
	 * @param {number} radius - Cylinder outer radius.
	 * @param {number} height - Cylinder full height along local Y.
	 * @param {Object} [opts={}] - Boolean op, `roundRadius`/`bevel`, smoothness, transform, and mirror flags.
	 * @return {SDFSculptor} This sculptor for chaining.
	 */
	cylinder( radius, height, opts = {} ) {

		const o = opts || {};
		const h = _parseCommonOpts( o );
		const rr = o.roundRadius !== undefined ? Number( o.roundRadius ) : ( o.bevel !== undefined ? Number( o.bevel ) : 0 );
		return this._pushOp(
			SDF_PRIMITIVES.CYLINDER,
			h,
			Math.max( 0, Number( radius ) || 0 ),
			Math.max( 0, ( Number( height ) || 0 ) * 0.5 ),
			Math.max( 0, Number.isFinite( rr ) ? rr : 0 )
		);

	}

	/**
	 * Adds a torus lying in the local XZ plane (axis along local Y).
	 *
	 * @param {number} majorRadius - Distance from center to tube center.
	 * @param {number} minorRadius - Tube cross-section radius.
	 * @param {Object} [opts={}] - Boolean op, smoothness, transform, and mirror flags.
	 * @return {SDFSculptor} This sculptor for chaining.
	 */
	torus( majorRadius, minorRadius, opts = {} ) {

		const h = _parseCommonOpts( opts );
		return this._pushOp(
			SDF_PRIMITIVES.TORUS,
			h,
			Math.max( 0, Number( majorRadius ) || 0 ),
			Math.max( 0, Number( minorRadius ) || 0 )
		);

	}

	/**
	 * Adds an axis-aligned ellipsoid with semi-axes `( rx, ry, rz )`.
	 *
	 * @param {number} rx - Semi-axis along local X.
	 * @param {number} ry - Semi-axis along local Y.
	 * @param {number} rz - Semi-axis along local Z.
	 * @param {Object} [opts={}] - Boolean op, smoothness, transform, and mirror flags.
	 * @return {SDFSculptor} This sculptor for chaining.
	 */
	ellipsoid( rx, ry, rz, opts = {} ) {

		const h = _parseCommonOpts( opts );
		return this._pushOp(
			SDF_PRIMITIVES.ELLIPSOID,
			h,
			Math.max( 1e-6, Number( rx ) || 1e-6 ),
			Math.max( 1e-6, Number( ry ) || 1e-6 ),
			Math.max( 1e-6, Number( rz ) || 1e-6 )
		);

	}

	/**
	 * Adds a Y-aligned capped cone / frustum spanning `[-height/2, +height/2]` with bottom radius
	 * `rBottom` and top radius `rTop`.
	 *
	 * @param {number} rBottom - Radius at `y = -height / 2`.
	 * @param {number} rTop - Radius at `y = +height / 2`.
	 * @param {number} height - Full height along local Y.
	 * @param {Object} [opts={}] - Boolean op, smoothness, transform, and mirror flags.
	 * @return {SDFSculptor} This sculptor for chaining.
	 */
	cone( rBottom, rTop, height, opts = {} ) {

		const h = _parseCommonOpts( opts );
		return this._pushOp(
			SDF_PRIMITIVES.CONE,
			h,
			Math.max( 0, Number( rBottom ) || 0 ),
			Math.max( 0, Number( rTop ) || 0 ),
			Math.max( 1e-6, ( Number( height ) || 0 ) * 0.5 )
		);

	}

	/**
	 * Adds an oriented half-space plane (`dot(localP, normalize(normal)) - offset`).
	 * Points on the positive normal side (`> offset`) are outside (`d > 0`); points behind
	 * (`< offset`) are inside (`d < 0`).
	 *
	 * @param {(Array<number>|Vector3|{x:number,y:number,z:number})} normal - Outward plane normal.
	 * @param {number} [offset=0] - Signed plane offset along `normal`.
	 * @param {Object} [opts={}] - Boolean op, smoothness, transform, and mirror flags.
	 * @return {SDFSculptor} This sculptor for chaining.
	 */
	plane( normal, offset = 0, opts = {} ) {

		const h = _parseCommonOpts( opts );
		const n = _parseVec3( normal, [ 0, 1, 0 ] );
		const len = Math.sqrt( n[ 0 ] * n[ 0 ] + n[ 1 ] * n[ 1 ] + n[ 2 ] * n[ 2 ] );
		const inv = len > 1e-12 ? 1.0 / len : 0.0;
		const nx = inv > 0 ? n[ 0 ] * inv : 0.0;
		const ny = inv > 0 ? n[ 1 ] * inv : 1.0;
		const nz = inv > 0 ? n[ 2 ] * inv : 0.0;

		return this._pushOp(
			SDF_PRIMITIVES.PLANE,
			h,
			nx,
			ny,
			nz,
			Number.isFinite( offset ) ? Number( offset ) : 0.0
		);

	}

	/**
	 * Applies a global shell modifier (`d <- abs(d) - thickness`) to the accumulated SDF so far,
	 * hollowing the solid into a wall of half-thickness `thickness` (`2 * thickness` total wall).
	 *
	 * @param {number} thickness - Shell offset radius (`>= 0`).
	 * @return {SDFSculptor} This sculptor for chaining.
	 */
	shell( thickness ) {

		const header = {
			combOp: SDF_COMBINATORS.UNION,
			smoothness: 0,
			flags: 0,
			tx: 0, ty: 0, tz: 0,
			rx: 0, ry: 0, rz: 0
		};
		return this._pushOp( SDF_PRIMITIVES.SHELL_MODIFIER, header, Math.abs( Number( thickness ) || 0 ) );

	}

	/**
	 * Encodes all queued operations into flat `Float32Array` C ABI bytecode (`opCount * 16` floats)
	 * and computes a tight, padded conservative `autoBounds` `Box3`.
	 *
	 * @param {?number} [paddingOverride=null] - Optional padding override for `autoBounds`.
	 * @return {{ ops: Float32Array, opCount: number, autoBounds: Box3 }} Encoded bytecode and auto-bounds.
	 */
	encodeOps( paddingOverride = null ) {

		const opCount = this._ops.length;
		const ops = new Float32Array( opCount * SDF_OP_STRIDE );

		let hasBox = false;
		let minX = Infinity;
		let minY = Infinity;
		let minZ = Infinity;
		let maxX = - Infinity;
		let maxY = - Infinity;
		let maxZ = - Infinity;

		for ( let i = 0; i < opCount; i ++ ) {

			const r = this._ops[ i ];
			const b = i * SDF_OP_STRIDE;

			ops[ b ] = r.primType;
			ops[ b + 1 ] = r.combOp;
			ops[ b + 2 ] = r.smoothness;
			ops[ b + 3 ] = r.flags;
			ops[ b + 4 ] = r.tx;
			ops[ b + 5 ] = r.ty;
			ops[ b + 6 ] = r.tz;
			ops[ b + 7 ] = r.rx;
			ops[ b + 8 ] = r.ry;
			ops[ b + 9 ] = r.rz;
			ops[ b + 10 ] = r.p0;
			ops[ b + 11 ] = r.p1;
			ops[ b + 12 ] = r.p2;
			ops[ b + 13 ] = r.p3;
			ops[ b + 14 ] = r.p4;
			ops[ b + 15 ] = r.p5;

			if ( r.primType === SDF_PRIMITIVES.SHELL_MODIFIER ) {

				if ( hasBox ) {

					const th = Math.abs( r.p0 );
					minX -= th; minY -= th; minZ -= th;
					maxX += th; maxY += th; maxZ += th;

				}

				continue;

			}

			const isAdditive = ! hasBox ||
				r.combOp === SDF_COMBINATORS.UNION ||
				r.combOp === SDF_COMBINATORS.SMOOTH_UNION ||
				r.combOp === SDF_COMBINATORS.CHAMFER_UNION;

			if ( isAdditive ) {

				const aabb = _computeOpAABB( r );

				if ( aabb ) {

					if ( ! hasBox ) {

						minX = aabb.minX; minY = aabb.minY; minZ = aabb.minZ;
						maxX = aabb.maxX; maxY = aabb.maxY; maxZ = aabb.maxZ;
						hasBox = true;

					} else {

						if ( aabb.minX < minX ) minX = aabb.minX;
						if ( aabb.minY < minY ) minY = aabb.minY;
						if ( aabb.minZ < minZ ) minZ = aabb.minZ;
						if ( aabb.maxX > maxX ) maxX = aabb.maxX;
						if ( aabb.maxY > maxY ) maxY = aabb.maxY;
						if ( aabb.maxZ > maxZ ) maxZ = aabb.maxZ;

						if ( r.combOp === SDF_COMBINATORS.SMOOTH_UNION && r.smoothness > 0 ) {

							const bulge = r.smoothness * 0.25;
							minX -= bulge; minY -= bulge; minZ -= bulge;
							maxX += bulge; maxY += bulge; maxZ += bulge;

						} else if ( r.combOp === SDF_COMBINATORS.CHAMFER_UNION && r.smoothness > 0 ) {

							const bulge = r.smoothness * 0.75;
							minX -= bulge; minY -= bulge; minZ -= bulge;
							maxX += bulge; maxY += bulge; maxZ += bulge;

						}

					}

				}

			}

		}

		if ( ! hasBox ) {

			minX = - 1; minY = - 1; minZ = - 1;
			maxX = 1; maxY = 1; maxZ = 1;

		}

		const spanX = Math.max( 1e-4, maxX - minX );
		const spanY = Math.max( 1e-4, maxY - minY );
		const spanZ = Math.max( 1e-4, maxZ - minZ );
		const maxSpan = Math.max( spanX, spanY, spanZ );

		const effectivePadding = ( typeof paddingOverride === 'number' && Number.isFinite( paddingOverride ) && paddingOverride >= 0 )
			? paddingOverride
			: ( this.padding !== null ? this.padding : Math.max( 1e-3, maxSpan * 0.12 ) );

		const autoBounds = new Box3(
			new Vector3( minX - effectivePadding, minY - effectivePadding, minZ - effectivePadding ),
			new Vector3( maxX + effectivePadding, maxY + effectivePadding, maxZ + effectivePadding )
		);

		return { ops, opCount, autoBounds };

	}

	/**
	 * Evaluates the exact signed distance of this sculpted field at world point `( x, y, z )`
	 * (or a `Vector3`-like object). Returns `< 0` inside, `0` on the surface, and `> 0` outside.
	 *
	 * @param {(number|Vector3|{x:number,y:number,z:number})} x - World X coordinate or point vector.
	 * @param {number} [y=0] - World Y coordinate.
	 * @param {number} [z=0] - World Z coordinate.
	 * @return {number} Signed distance at the query point.
	 */
	evaluatePoint( x, y = 0, z = 0 ) {

		if ( this._ops.length === 0 ) return 1e9;

		if ( this._compiledCache === null ) {

			const { ops, opCount } = this.encodeOps();
			this._compiledCache = _compileOpsJS( ops, opCount );

		}

		let px = x;
		let py = y;
		let pz = z;

		if ( x && typeof x === 'object' ) {

			px = x.x;
			py = x.y;
			pz = x.z;

		}

		return _evalOpsJS( this._compiledCache, px, py, pz );

	}

	/**
	 * Extracts a 100% watertight, outward-CCW, all-quad Dual Surface Nets `BufferGeometry` with
	 * Newton-projected vertices, analytical SDF gradient normals, and clean triplanar box UVs.
	 * Dispatches through the registered Rust/WASM bridge when available (unless `useWasm: false`).
	 *
	 * @param {Object} [options={}] - Meshing options.
	 * @param {?(Box3|{min:any,max:any})} [options.bounds] - Optional bounds override.
	 * @param {(number|Array<number>)} [options.resolution] - Optional voxel grid resolution override.
	 * @param {?number} [options.padding] - Optional auto-bounds padding override.
	 * @param {boolean} [options.useWasm=true] - Use Rust/WASM bridge when registered.
	 * @param {string} [options.uvMode='box'] - UV mode passed to `generateCleanUVs` (`'box' | 'cylindrical' | 'spherical'`).
	 * @param {number} [options.uvScale=1] - Uniform UV scale multiplier.
	 * @return {{ geometry: BufferGeometry, vertexCount: number, triangleCount: number, quadCount: number, backend: ('wasm'|'js'), elapsedMs: number, bounds: Box3, resolution: Array<number> }} Built mesh and statistics.
	 */
	build( options = {} ) {

		const opts = options || {};
		const startMs = _nowMs();

		const resolution = opts.resolution !== undefined
			? _resolveResolution( opts.resolution, 2 )
			: this.resolution.slice();

		const { ops, opCount, autoBounds } = this.encodeOps( opts.padding );
		const bounds = _parseBounds( opts.bounds ) || this.bounds || autoBounds;

		const [ nx, ny, nz ] = resolution;
		const minX = Math.fround( bounds.min.x );
		const minY = Math.fround( bounds.min.y );
		const minZ = Math.fround( bounds.min.z );
		const maxX = Math.fround( bounds.max.x );
		const maxY = Math.fround( bounds.max.y );
		const maxZ = Math.fround( bounds.max.z );

		let result = null;
		let backend = 'js';

		if ( opts.useWasm !== false && _wasmBridge !== null && typeof _wasmBridge.meshSurfaceNets === 'function' && opCount > 0 ) {

			result = _wasmBridge.meshSurfaceNets(
				ops, opCount,
				minX, minY, minZ,
				maxX, maxY, maxZ,
				nx, ny, nz
			);

			if ( result !== null ) {

				backend = 'wasm';

			}

		}

		if ( result === null ) {

			result = _meshSurfaceNetsJS(
				ops, opCount,
				minX, minY, minZ,
				maxX, maxY, maxZ,
				nx, ny, nz
			);

		}

		const { positions, normals, indices } = result;
		const vertexCount = ( positions.length / 3 ) | 0;
		const triangleCount = ( indices.length / 3 ) | 0;
		const quadCount = ( indices.length / 6 ) | 0;

		const geometry = new BufferGeometry();
		geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
		geometry.setAttribute( 'normal', new Float32BufferAttribute( normals, 3 ) );

		if ( vertexCount <= 65535 ) {

			geometry.setIndex( new Uint16BufferAttribute( new Uint16Array( indices ), 1 ) );

		} else {

			geometry.setIndex( new Uint32BufferAttribute( indices, 1 ) );

		}

		if ( vertexCount > 0 ) {

			const uvMode = opts.uvMode !== undefined ? opts.uvMode : 'box';
			const uvScale = opts.uvScale !== undefined ? opts.uvScale : 1.0;
			generateCleanUVs( geometry, { mode: uvMode, scale: uvScale, inPlace: true } );

		}

		geometry.computeBoundingBox();
		geometry.computeBoundingSphere();

		const elapsedMs = Math.max( 0, _nowMs() - startMs );

		return {
			geometry,
			vertexCount,
			triangleCount,
			quadCount,
			backend,
			elapsedMs,
			bounds: bounds.clone(),
			resolution
		};

	}

	/**
	 * Bakes the sculpted signed distance field into a hardware-trilinearly filtered single-channel
	 * floating-point `Data3DTexture` (`RedFormat`, `FloatType`, `LinearFilter`), ready for UE5-style
	 * GPU raymarching, ambient occlusion, or volumetric effects.
	 *
	 * Texel `( ix, iy, iz )` samples world position `min + ( i + 0.5 ) * ( max - min ) / n` in
	 * flat `( ix + iy * nx + iz * nx * ny )` storage order.
	 *
	 * @param {Object} [options={}] - Volume baking options.
	 * @param {?(Box3|{min:any,max:any})} [options.bounds] - Optional bounds override.
	 * @param {(number|Array<number>)} [options.resolution] - Optional volume grid resolution override.
	 * @param {?number} [options.padding] - Optional auto-bounds padding override.
	 * @param {boolean} [options.useWasm=true] - Use Rust/WASM bridge when registered.
	 * @return {{ texture: Data3DTexture, data: Float32Array, bounds: Box3, resolution: Array<number>, backend: ('wasm'|'js'), elapsedMs: number }} Baked 3D SDF texture and raw float volume.
	 */
	bakeSDFVolume( options = {} ) {

		const opts = options || {};
		const startMs = _nowMs();

		const resolution = opts.resolution !== undefined
			? _resolveResolution( opts.resolution, 1 )
			: this.resolution.slice();

		const { ops, opCount, autoBounds } = this.encodeOps( opts.padding );
		const bounds = _parseBounds( opts.bounds ) || this.bounds || autoBounds;

		const [ nx, ny, nz ] = resolution;
		const minX = Math.fround( bounds.min.x );
		const minY = Math.fround( bounds.min.y );
		const minZ = Math.fround( bounds.min.z );
		const maxX = Math.fround( bounds.max.x );
		const maxY = Math.fround( bounds.max.y );
		const maxZ = Math.fround( bounds.max.z );

		let data = null;
		let backend = 'js';

		if ( opts.useWasm !== false && _wasmBridge !== null && typeof _wasmBridge.sampleGrid === 'function' && opCount > 0 ) {

			data = _wasmBridge.sampleGrid(
				ops, opCount,
				minX, minY, minZ,
				maxX, maxY, maxZ,
				nx, ny, nz
			);

			if ( data !== null ) {

				backend = 'wasm';

			}

		}

		if ( data === null ) {

			data = opCount > 0
				? _sampleGridJS( ops, opCount, minX, minY, minZ, maxX, maxY, maxZ, nx, ny, nz )
				: new Float32Array( nx * ny * nz ).fill( 1e9 );

		}

		const texture = new Data3DTexture( data, nx, ny, nz );
		texture.format = RedFormat;
		texture.type = FloatType;
		texture.minFilter = LinearFilter;
		texture.magFilter = LinearFilter;
		texture.wrapS = ClampToEdgeWrapping;
		texture.wrapT = ClampToEdgeWrapping;
		texture.wrapR = ClampToEdgeWrapping;
		texture.generateMipmaps = false;
		texture.flipY = false;
		texture.needsUpdate = true;

		const elapsedMs = Math.max( 0, _nowMs() - startMs );

		return {
			texture,
			data,
			bounds: bounds.clone(),
			resolution,
			backend,
			elapsedMs
		};

	}

	/**
	 * Constructs an `SDFSculptor` directly from a plain JSON specification object or op array,
	 * enabling AI agents and serialized scene blueprints to declare smooth-boolean sculpts.
	 *
	 * @param {(Object|Array<Object>)} spec - JSON descriptor `{ bounds?, resolution?, padding?, ops: [...] }` or array of ops.
	 * @return {SDFSculptor} Populated `SDFSculptor` instance.
	 */
	static fromJSON( spec ) {

		if ( ! spec || typeof spec !== 'object' ) {

			throw new Error( 'SDFSculptor.fromJSON: Expected an object or array specification.' );

		}

		const isArr = Array.isArray( spec );
		const sculptor = new SDFSculptor( isArr ? {} : {
			bounds: spec.bounds,
			resolution: spec.resolution,
			padding: spec.padding
		} );

		const list = isArr ? spec : ( Array.isArray( spec.ops ) ? spec.ops : ( Array.isArray( spec.operations ) ? spec.operations : [] ) );

		for ( let i = 0; i < list.length; i ++ ) {

			const item = list[ i ];
			if ( ! item || typeof item !== 'object' ) continue;

			const type = String( item.type || '' ).trim().toLowerCase();

			switch ( type ) {

				case 'sphere':
					sculptor.sphere( item.radius !== undefined ? item.radius : 0.5, item );
					break;

				case 'box': {

					const sz = Array.isArray( item.size ) ? item.size : null;
					const w = item.width !== undefined ? item.width : ( sz ? sz[ 0 ] : 1 );
					const h = item.height !== undefined ? item.height : ( sz ? sz[ 1 ] : 1 );
					const d = item.depth !== undefined ? item.depth : ( sz ? sz[ 2 ] : 1 );
					sculptor.box( w, h, d, item );
					break;

				}

				case 'roundedbox':
				case 'rounded_box': {

					const sz = Array.isArray( item.size ) ? item.size : null;
					const w = item.width !== undefined ? item.width : ( sz ? sz[ 0 ] : 1 );
					const h = item.height !== undefined ? item.height : ( sz ? sz[ 1 ] : 1 );
					const d = item.depth !== undefined ? item.depth : ( sz ? sz[ 2 ] : 1 );
					const rr = item.roundRadius !== undefined ? item.roundRadius : ( item.bevel !== undefined ? item.bevel : 0.05 );
					sculptor.roundedBox( w, h, d, rr, item );
					break;

				}

				case 'capsule': {

					const a = item.pointA !== undefined ? item.pointA : item.a;
					const b = item.pointB !== undefined ? item.pointB : item.b;
					sculptor.capsule( a, b, item.radius !== undefined ? item.radius : 0.1, item );
					break;

				}

				case 'cylinder':
					sculptor.cylinder(
						item.radius !== undefined ? item.radius : 0.5,
						item.height !== undefined ? item.height : 1.0,
						item
					);
					break;

				case 'torus':
					sculptor.torus(
						item.majorRadius !== undefined ? item.majorRadius : 0.5,
						item.minorRadius !== undefined ? item.minorRadius : 0.15,
						item
					);
					break;

				case 'ellipsoid': {

					const rad = Array.isArray( item.radii ) ? item.radii : null;
					const rx = item.rx !== undefined ? item.rx : ( rad ? rad[ 0 ] : 0.5 );
					const ry = item.ry !== undefined ? item.ry : ( rad ? rad[ 1 ] : 0.5 );
					const rz = item.rz !== undefined ? item.rz : ( rad ? rad[ 2 ] : 0.5 );
					sculptor.ellipsoid( rx, ry, rz, item );
					break;

				}

				case 'cone':
					sculptor.cone(
						item.rBottom !== undefined ? item.rBottom : 0.5,
						item.rTop !== undefined ? item.rTop : 0.0,
						item.height !== undefined ? item.height : 1.0,
						item
					);
					break;

				case 'plane':
					sculptor.plane(
						item.normal !== undefined ? item.normal : [ 0, 1, 0 ],
						item.offset !== undefined ? item.offset : 0.0,
						item
					);
					break;

				case 'shell':
				case 'shell_modifier':
					sculptor.shell( item.thickness !== undefined ? item.thickness : 0.05 );
					break;

				default:
					throw new Error( `SDFSculptor.fromJSON: Unknown primitive type "${ item.type }".` );

			}

		}

		return sculptor;

	}

}

// ---------------------------------------------------------------------------
// Showcase SDF Sculpt Presets
// ---------------------------------------------------------------------------

/**
 * Deeply frozen showcase catalog of smooth-boolean SDF sculpt blueprints demonstrating
 * organic smooth unions, carved recesses, chamfered transitions, and `mirrorX` symmetry.
 *
 * @type {Readonly<Object>}
 * @constant
 */
export const SDF_SCULPT_PRESETS = _deepFreeze( {

	SCIFI_HELMET: {
		name: 'SCIFI_HELMET',
		description: 'Smooth-blended aerodynamic sci-fi helmet dome with hollowed visor recess, chamfered chin vent, neck collar, and mirrored comm ear pods.',
		resolution: [ 38, 38, 40 ],
		ops: [
			{
				type: 'ellipsoid',
				rx: 0.24,
				ry: 0.27,
				rz: 0.28,
				position: [ 0, 0.04, - 0.02 ]
			},
			{
				type: 'roundedBox',
				width: 0.34,
				height: 0.24,
				depth: 0.34,
				roundRadius: 0.08,
				op: 'smoothUnion',
				smoothness: 0.09,
				position: [ 0, - 0.10, 0.06 ]
			},
			{
				type: 'roundedBox',
				width: 0.06,
				height: 0.08,
				depth: 0.36,
				roundRadius: 0.025,
				op: 'smoothUnion',
				smoothness: 0.04,
				position: [ 0, 0.28, - 0.04 ],
				rotationDeg: [ - 8, 0, 0 ]
			},
			{
				type: 'ellipsoid',
				rx: 0.21,
				ry: 0.10,
				rz: 0.16,
				op: 'smoothSubtract',
				smoothness: 0.04,
				position: [ 0, 0.03, 0.23 ]
			},
			{
				type: 'roundedBox',
				width: 0.16,
				height: 0.06,
				depth: 0.12,
				roundRadius: 0.015,
				op: 'chamferSubtract',
				smoothness: 0.02,
				position: [ 0, - 0.14, 0.23 ]
			},
			{
				type: 'cylinder',
				radius: 0.075,
				height: 0.09,
				roundRadius: 0.02,
				op: 'smoothUnion',
				smoothness: 0.03,
				position: [ 0.24, - 0.01, - 0.02 ],
				rotationDeg: [ 0, 0, 90 ],
				mirrorX: true
			},
			{
				type: 'capsule',
				pointA: [ 0.17, - 0.08, 0.04 ],
				pointB: [ 0.13, - 0.15, 0.18 ],
				radius: 0.032,
				op: 'smoothUnion',
				smoothness: 0.025,
				mirrorX: true
			},
			{
				type: 'cylinder',
				radius: 0.14,
				height: 0.16,
				op: 'smoothSubtract',
				smoothness: 0.03,
				position: [ 0, - 0.23, - 0.03 ]
			}
		]
	},

	MODERN_LOUNGE_CHAIR: {
		name: 'MODERN_LOUNGE_CHAIR',
		description: 'Organic molded lounge chair with smooth-blended scoop seat, reclined backrest, wrap armrests, and mirrored arched sled legs.',
		resolution: [ 38, 40, 38 ],
		ops: [
			{
				type: 'roundedBox',
				width: 0.72,
				height: 0.11,
				depth: 0.64,
				roundRadius: 0.045,
				position: [ 0, 0.42, 0.04 ],
				rotationDeg: [ - 6, 0, 0 ]
			},
			{
				type: 'roundedBox',
				width: 0.70,
				height: 0.56,
				depth: 0.11,
				roundRadius: 0.048,
				op: 'smoothUnion',
				smoothness: 0.12,
				position: [ 0, 0.68, - 0.26 ],
				rotationDeg: [ - 16, 0, 0 ]
			},
			{
				type: 'capsule',
				pointA: [ 0.34, 0.58, - 0.22 ],
				pointB: [ 0.34, 0.54, 0.26 ],
				radius: 0.055,
				op: 'smoothUnion',
				smoothness: 0.07,
				mirrorX: true
			},
			{
				type: 'ellipsoid',
				rx: 0.28,
				ry: 0.14,
				rz: 0.28,
				op: 'smoothSubtract',
				smoothness: 0.06,
				position: [ 0, 0.54, 0.06 ]
			},
			{
				type: 'capsule',
				pointA: [ 0.29, 0.40, 0.22 ],
				pointB: [ 0.32, 0.05, 0.28 ],
				radius: 0.042,
				op: 'smoothUnion',
				smoothness: 0.05,
				mirrorX: true
			},
			{
				type: 'capsule',
				pointA: [ 0.29, 0.44, - 0.20 ],
				pointB: [ 0.32, 0.05, - 0.28 ],
				radius: 0.042,
				op: 'smoothUnion',
				smoothness: 0.05,
				mirrorX: true
			},
			{
				type: 'capsule',
				pointA: [ 0.32, 0.05, - 0.28 ],
				pointB: [ 0.32, 0.05, 0.28 ],
				radius: 0.042,
				op: 'smoothUnion',
				smoothness: 0.05,
				mirrorX: true
			}
		]
	},

	ORGANIC_ARCH_PAVILION: {
		name: 'ORGANIC_ARCH_PAVILION',
		description: 'Sculptural architectural archway pavilion with chamfered plinth base, domed crown, central walkthrough vault, mirrored side oculus windows, and skylight.',
		resolution: [ 44, 38, 32 ],
		ops: [
			{
				type: 'roundedBox',
				width: 2.1,
				height: 0.22,
				depth: 1.35,
				roundRadius: 0.03,
				position: [ 0, 0.11, 0 ]
			},
			{
				type: 'roundedBox',
				width: 1.85,
				height: 1.32,
				depth: 1.10,
				roundRadius: 0.22,
				op: 'chamferUnion',
				smoothness: 0.10,
				position: [ 0, 0.80, 0 ]
			},
			{
				type: 'ellipsoid',
				rx: 0.92,
				ry: 0.42,
				rz: 0.58,
				op: 'smoothUnion',
				smoothness: 0.18,
				position: [ 0, 1.32, 0 ]
			},
			{
				type: 'cylinder',
				radius: 0.48,
				height: 1.50,
				op: 'smoothSubtract',
				smoothness: 0.10,
				position: [ 0, 0.72, 0 ],
				rotationDeg: [ 90, 0, 0 ]
			},
			{
				type: 'roundedBox',
				width: 0.96,
				height: 0.56,
				depth: 1.50,
				roundRadius: 0.06,
				op: 'smoothSubtract',
				smoothness: 0.08,
				position: [ 0, 0.46, 0 ]
			},
			{
				type: 'cylinder',
				radius: 0.24,
				height: 1.10,
				op: 'smoothSubtract',
				smoothness: 0.06,
				position: [ 0.72, 0.88, 0 ],
				rotationDeg: [ 0, 0, 90 ],
				mirrorX: true
			},
			{
				type: 'cylinder',
				radius: 0.24,
				height: 0.90,
				op: 'smoothSubtract',
				smoothness: 0.07,
				position: [ 0, 1.52, 0 ]
			}
		]
	}

} );

/**
 * Builds one of the built-in {@link SDF_SCULPT_PRESETS} into a watertight all-quad mesh.
 *
 * @param {string} presetName - Key in `SDF_SCULPT_PRESETS` (`'SCIFI_HELMET' | 'MODERN_LOUNGE_CHAIR' | 'ORGANIC_ARCH_PAVILION'`).
 * @param {Object} [options={}] - Optional overrides forwarded to `SDFSculptor#build`.
 * @return {{ geometry: BufferGeometry, vertexCount: number, triangleCount: number, quadCount: number, backend: ('wasm'|'js'), elapsedMs: number, bounds: Box3, resolution: Array<number>, preset: string, sculptor: SDFSculptor }} Built mesh result with preset metadata.
 */
export function buildSDFPreset( presetName, options = {} ) {

	const key = String( presetName || '' ).trim().toUpperCase();
	const spec = SDF_SCULPT_PRESETS[ key ];

	if ( ! spec ) {

		throw new Error( `buildSDFPreset: Unknown preset "${ presetName }". Available: ${ Object.keys( SDF_SCULPT_PRESETS ).join( ', ' ) }.` );

	}

	const sculptor = SDFSculptor.fromJSON( spec );
	const built = sculptor.build( options );

	return {
		...built,
		preset: key,
		sculptor
	};

}
