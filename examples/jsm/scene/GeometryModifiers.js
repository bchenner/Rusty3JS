/**
 * Blender-style non-destructive 3D Geometry Modifiers for Rusty3JS with optional
 * Rust/WASM kernel acceleration (`modeling.rs`) and bit-accurate pure-JS fallbacks.
 *
 * Includes:
 * - {@link subdivideMesh} — Loop (1987) triangle subdivision & Catmull-Clark (1978) quad-aware subdivision
 * - {@link bevelMesh} & {@link createBeveledBoxGeometry} — Edge bevel / chamfer with circular-arc fillets
 * - {@link smoothMesh} — Taubin (1995) volume-preserving `(lambda, mu)` Laplacian fairing
 * - {@link solidifyMesh} — Watertight double-sided shell extrusion with clean rim quads
 * - {@link displaceMesh} — Deterministic 3D quintic value-noise fBm or custom function displacement
 * - {@link ModifierStack} — Chainable, toggleable, non-destructive modifier stack
 *
 * 100% WebGL + WebGPU safe (imports exclusively from `'three'`).
 *
 * @module GeometryModifiers
 */

import {
	BoxGeometry,
	BufferGeometry,
	Float32BufferAttribute,
	Uint16BufferAttribute,
	Uint32BufferAttribute
} from 'three';
import {
	wasmDisplaceMeshFbm,
	wasmRecomputeSmoothNormals,
	wasmSmoothTaubinMesh,
	wasmSubdivideLoopMesh
} from '../wasm/RustyWasmCore.js';

const _DEFAULT_MODELING_WASM_BRIDGE = Object.freeze( {
	subdivideLoopMesh: wasmSubdivideLoopMesh,
	smoothTaubinMesh: wasmSmoothTaubinMesh,
	displaceMeshFbm: wasmDisplaceMeshFbm,
	recomputeSmoothNormals: wasmRecomputeSmoothNormals
} );

const TWO_PI = Math.PI * 2.0;
const EDGE_KEY_STRIDE = 16777216; // 2^24 (exact integer keys up to 16.7M vertices in f64)

/**
 * Optional Rust/WASM bridge registered via {@link setModelingWasmBridge}.
 *
 * @private
 * @type {?Object}
 */
let _wasmBridge = _DEFAULT_MODELING_WASM_BRIDGE;

/**
 * Registers an optional Rust/WASM acceleration bridge for geometry modeling kernels.
 * Pass `null` to disable WASM dispatch and force pure-JS fallbacks.
 *
 * Bridge methods (all optional; return `null`/`false` to fall back to JS):
 * - `subdivideLoopMesh( positions, indices, levels ) => ?{ positions: Float32Array, indices: Uint32Array }`
 * - `smoothTaubinMesh( positions, indices, iterations, lambda, mu ) => ?(Float32Array|boolean)`
 * - `displaceMeshFbm( positions, normals, strength, frequency, octaves, seed ) => ?(Float32Array|boolean)`
 * - `recomputeSmoothNormals( positions, indices ) => ?Float32Array`
 *
 * @param {?Object} bridge - Bridge implementation or `null` to clear.
 */
export function setModelingWasmBridge( bridge ) {

	_wasmBridge = bridge || null;

}

/**
 * Returns the currently registered modeling WASM bridge, or `null` when using pure JS.
 *
 * @return {?Object} Active bridge object or `null`.
 */
export function getModelingWasmBridge() {

	return _wasmBridge;

}

/**
 * Creates a modeling bridge wrapper around raw `rusty3js-wasm` WebAssembly exports
 * (`memory`, `wasm_alloc`, `wasm_dealloc`, `subdivide_loop_counts`, `subdivide_loop_mesh`,
 * `smooth_taubin_mesh`, `displace_mesh_fbm`, `recompute_smooth_normals`).
 *
 * @param {Object|Function} exportsOrGetter - WASM exports object or `() => ?exports` getter.
 * @return {Object} Bridge object compatible with {@link setModelingWasmBridge}.
 */
export function createModelingWasmBridge( exportsOrGetter ) {

	const getExp = typeof exportsOrGetter === 'function' ? exportsOrGetter : () => exportsOrGetter;

	function alloc( exp, byteLength ) {

		const size = Math.max( 8, byteLength );
		const ptr = exp.wasm_alloc( size );
		if ( ! ptr ) throw new Error( `GeometryModifiers: Failed to allocate ${ size } bytes in WASM memory.` );
		return ptr;

	}

	function dealloc( exp, ptr, byteLength ) {

		if ( ptr ) exp.wasm_dealloc( ptr, Math.max( 8, byteLength ) );

	}

	return {

		subdivideLoopMesh( positions, indices, levels ) {

			const exp = getExp();
			if ( ! exp || typeof exp.subdivide_loop_mesh !== 'function' || typeof exp.subdivide_loop_counts !== 'function' ) {

				return null;

			}

			const vCount = ( positions.length / 3 ) | 0;
			const iCount = indices.length;
			const ptrCounts = alloc( exp, 8 );

			try {

				const okCounts = exp.subdivide_loop_counts( vCount, iCount, levels >>> 0, ptrCounts );
				if ( ! okCounts ) return null;

				const bounds = new Uint32Array( exp.memory.buffer, ptrCounts, 2 );
				const maxV = bounds[ 0 ];
				const maxI = bounds[ 1 ];
				if ( maxV === 0 || maxI === 0 ) {

					return { positions: new Float32Array( 0 ), indices: new Uint32Array( 0 ) };

				}

				const inPosBytes = vCount * 3 * 4;
				const inIdxBytes = iCount * 4;
				const outPosBytes = maxV * 3 * 4;
				const outIdxBytes = maxI * 4;

				const ptrInPos = alloc( exp, inPosBytes );
				const ptrInIdx = alloc( exp, inIdxBytes );
				const ptrOutPos = alloc( exp, outPosBytes );
				const ptrOutIdx = alloc( exp, outIdxBytes );

				try {

					new Float32Array( exp.memory.buffer, ptrInPos, vCount * 3 ).set( positions );
					new Uint32Array( exp.memory.buffer, ptrInIdx, iCount ).set( indices );

					const ok = exp.subdivide_loop_mesh(
						ptrInPos, vCount, ptrInIdx, iCount, levels >>> 0,
						ptrOutPos, ptrOutIdx, ptrCounts
					);
					if ( ! ok ) return null;

					const actual = new Uint32Array( exp.memory.buffer, ptrCounts, 2 );
					const outV = actual[ 0 ];
					const outI = actual[ 1 ];

					const outPos = new Float32Array( outV * 3 );
					const outIdx = new Uint32Array( outI );
					outPos.set( new Float32Array( exp.memory.buffer, ptrOutPos, outV * 3 ) );
					outIdx.set( new Uint32Array( exp.memory.buffer, ptrOutIdx, outI ) );
					return { positions: outPos, indices: outIdx };

				} finally {

					dealloc( exp, ptrOutIdx, outIdxBytes );
					dealloc( exp, ptrOutPos, outPosBytes );
					dealloc( exp, ptrInIdx, inIdxBytes );
					dealloc( exp, ptrInPos, inPosBytes );

				}

			} finally {

				dealloc( exp, ptrCounts, 8 );

			}

		},

		smoothTaubinMesh( positions, indices, iterations, lambda, mu ) {

			const exp = getExp();
			if ( ! exp || typeof exp.smooth_taubin_mesh !== 'function' ) return null;

			const vCount = ( positions.length / 3 ) | 0;
			const iCount = indices.length;
			const posBytes = vCount * 3 * 4;
			const idxBytes = iCount * 4;

			const ptrPos = alloc( exp, posBytes );
			const ptrIdx = alloc( exp, idxBytes );

			try {

				new Float32Array( exp.memory.buffer, ptrPos, vCount * 3 ).set( positions );
				new Uint32Array( exp.memory.buffer, ptrIdx, iCount ).set( indices );

				exp.smooth_taubin_mesh( ptrPos, vCount, ptrIdx, iCount, iterations >>> 0, lambda, mu );

				const out = new Float32Array( vCount * 3 );
				out.set( new Float32Array( exp.memory.buffer, ptrPos, vCount * 3 ) );
				return out;

			} finally {

				dealloc( exp, ptrIdx, idxBytes );
				dealloc( exp, ptrPos, posBytes );

			}

		},

		displaceMeshFbm( positions, normals, strength, frequency, octaves, seed ) {

			const exp = getExp();
			if ( ! exp || typeof exp.displace_mesh_fbm !== 'function' ) return null;

			const vCount = ( positions.length / 3 ) | 0;
			const bytes = vCount * 3 * 4;
			const ptrPos = alloc( exp, bytes );
			const ptrNorm = alloc( exp, bytes );

			try {

				new Float32Array( exp.memory.buffer, ptrPos, vCount * 3 ).set( positions );
				new Float32Array( exp.memory.buffer, ptrNorm, vCount * 3 ).set( normals );

				exp.displace_mesh_fbm( ptrPos, ptrNorm, vCount, strength, frequency, octaves >>> 0, seed >>> 0 );

				const out = new Float32Array( vCount * 3 );
				out.set( new Float32Array( exp.memory.buffer, ptrPos, vCount * 3 ) );
				return out;

			} finally {

				dealloc( exp, ptrNorm, bytes );
				dealloc( exp, ptrPos, bytes );

			}

		},

		recomputeSmoothNormals( positions, indices ) {

			const exp = getExp();
			if ( ! exp || typeof exp.recompute_smooth_normals !== 'function' ) return null;

			const vCount = ( positions.length / 3 ) | 0;
			const iCount = indices.length;
			const posBytes = vCount * 3 * 4;
			const idxBytes = iCount * 4;

			const ptrPos = alloc( exp, posBytes );
			const ptrIdx = alloc( exp, idxBytes );
			const ptrNorm = alloc( exp, posBytes );

			try {

				new Float32Array( exp.memory.buffer, ptrPos, vCount * 3 ).set( positions );
				new Uint32Array( exp.memory.buffer, ptrIdx, iCount ).set( indices );

				exp.recompute_smooth_normals( ptrPos, vCount, ptrIdx, iCount, ptrNorm );

				const out = new Float32Array( vCount * 3 );
				out.set( new Float32Array( exp.memory.buffer, ptrNorm, vCount * 3 ) );
				return out;

			} finally {

				dealloc( exp, ptrNorm, posBytes );
				dealloc( exp, ptrIdx, idxBytes );
				dealloc( exp, ptrPos, posBytes );

			}

		}

	};

}

// ---------------------------------------------------------------------------
// Internal Geometry & Topology Helpers
// ---------------------------------------------------------------------------

/**
 * Computes a collision-free undirected edge key for vertex pair `(a, b)`.
 *
 * @private
 * @param {number} a - First vertex index.
 * @param {number} b - Second vertex index.
 * @return {number|string} Undirected edge key.
 */
function _undirectedEdgeKey( a, b ) {

	const lo = a < b ? a : b;
	const hi = a < b ? b : a;
	if ( hi < EDGE_KEY_STRIDE ) return lo * EDGE_KEY_STRIDE + hi;
	return `${ lo }_${ hi }`;

}

/**
 * Computes a directed half-edge key `a -> b`.
 *
 * @private
 * @param {number} a - Origin vertex index.
 * @param {number} b - Target vertex index.
 * @return {number|string} Directed edge key.
 */
function _directedEdgeKey( a, b ) {

	if ( a < EDGE_KEY_STRIDE && b < EDGE_KEY_STRIDE ) return a * EDGE_KEY_STRIDE + b;
	return `${ a }>${ b }`;

}

/**
 * Computes area-weighted smooth vertex normals from flat position and index buffers.
 * Uses WASM bridge when registered, falling back to exact JS double-precision accumulation.
 *
 * @private
 * @param {Float32Array} positions - Flat vertex positions (`vCount * 3`).
 * @param {Uint32Array} indices - Flat triangle indices (`fCount * 3`).
 * @return {Float32Array} Normalized vertex normals (`vCount * 3`).
 */
function _computeSmoothNormals( positions, indices ) {

	const vCount = ( positions.length / 3 ) | 0;
	if ( vCount === 0 ) return new Float32Array( 0 );

	if ( _wasmBridge && typeof _wasmBridge.recomputeSmoothNormals === 'function' ) {

		const wasmNorm = _wasmBridge.recomputeSmoothNormals( positions, indices );
		if ( wasmNorm instanceof Float32Array && wasmNorm.length === positions.length ) {

			return wasmNorm;

		}

	}

	const acc = new Float64Array( vCount * 3 );
	const fCount = ( indices.length / 3 ) | 0;

	for ( let t = 0; t < fCount; t ++ ) {

		const base = t * 3;
		const ia = indices[ base ];
		const ib = indices[ base + 1 ];
		const ic = indices[ base + 2 ];
		if ( ia >= vCount || ib >= vCount || ic >= vCount ) continue;

		const a3 = ia * 3;
		const b3 = ib * 3;
		const c3 = ic * 3;

		const ax = positions[ a3 ];
		const ay = positions[ a3 + 1 ];
		const az = positions[ a3 + 2 ];

		const abx = positions[ b3 ] - ax;
		const aby = positions[ b3 + 1 ] - ay;
		const abz = positions[ b3 + 2 ] - az;

		const acx = positions[ c3 ] - ax;
		const acy = positions[ c3 + 1 ] - ay;
		const acz = positions[ c3 + 2 ] - az;

		const nx = aby * acz - abz * acy;
		const ny = abz * acx - abx * acz;
		const nz = abx * acy - aby * acx;

		acc[ a3 ] += nx;
		acc[ a3 + 1 ] += ny;
		acc[ a3 + 2 ] += nz;

		acc[ b3 ] += nx;
		acc[ b3 + 1 ] += ny;
		acc[ b3 + 2 ] += nz;

		acc[ c3 ] += nx;
		acc[ c3 + 1 ] += ny;
		acc[ c3 + 2 ] += nz;

	}

	const normals = new Float32Array( vCount * 3 );

	for ( let i = 0; i < vCount; i ++ ) {

		const o = i * 3;
		const nx = acc[ o ];
		const ny = acc[ o + 1 ];
		const nz = acc[ o + 2 ];
		const len = Math.sqrt( nx * nx + ny * ny + nz * nz );

		if ( len > 1e-12 ) {

			const inv = 1.0 / len;
			normals[ o ] = nx * inv;
			normals[ o + 1 ] = ny * inv;
			normals[ o + 2 ] = nz * inv;

		} else {

			normals[ o ] = 0.0;
			normals[ o + 1 ] = 1.0;
			normals[ o + 2 ] = 0.0;

		}

	}

	return normals;

}

/**
 * Welds coincident vertices by spatial quantization so split-normal Three.js primitives
 * (like `BoxGeometry` or `CylinderGeometry`) form clean watertight topological meshes.
 *
 * @private
 * @param {BufferGeometry} geometry - Source geometry.
 * @param {number} [tolerance=1e-5] - Spatial welding tolerance (`<= 0` disables welding).
 * @return {{ positions: Float32Array, indices: Uint32Array, uvs: ?Float32Array }} Welded buffers.
 */
function _weldGeometry( geometry, tolerance = 1e-5 ) {

	const posAttr = geometry && geometry.attributes ? geometry.attributes.position : null;
	if ( ! posAttr || posAttr.count === 0 ) {

		return { positions: new Float32Array( 0 ), indices: new Uint32Array( 0 ), uvs: null };

	}

	const srcCount = posAttr.count;
	const uvAttr = geometry.attributes.uv || null;
	const idxAttr = geometry.index;
	const srcIdxCount = idxAttr ? idxAttr.count : srcCount;

	if ( ! ( tolerance > 0 ) ) {

		const positions = new Float32Array( srcCount * 3 );

		for ( let i = 0; i < srcCount; i ++ ) {

			const o = i * 3;
			positions[ o ] = posAttr.getX( i );
			positions[ o + 1 ] = posAttr.getY( i );
			positions[ o + 2 ] = posAttr.getZ( i );

		}

		let uvs = null;

		if ( uvAttr && uvAttr.count === srcCount ) {

			uvs = new Float32Array( srcCount * 2 );

			for ( let i = 0; i < srcCount; i ++ ) {

				uvs[ i * 2 ] = uvAttr.getX( i );
				uvs[ i * 2 + 1 ] = uvAttr.getY( i );

			}

		}

		const triCount = ( srcIdxCount / 3 ) | 0;
		const cleanIdx = [];

		for ( let t = 0; t < triCount; t ++ ) {

			const b = t * 3;
			const a = idxAttr ? idxAttr.getX( b ) : b;
			const c1 = idxAttr ? idxAttr.getX( b + 1 ) : b + 1;
			const c2 = idxAttr ? idxAttr.getX( b + 2 ) : b + 2;
			if ( a !== c1 && c1 !== c2 && c2 !== a ) {

				cleanIdx.push( a, c1, c2 );

			}

		}

		return { positions, indices: new Uint32Array( cleanIdx ), uvs };

	}

	const invTol = 1.0 / tolerance;
	const remap = new Uint32Array( srcCount );
	const map = new Map();
	const sumPos = [];
	const sumUV = uvAttr ? [] : null;
	const counts = [];
	let uniqueCount = 0;

	for ( let i = 0; i < srcCount; i ++ ) {

		const x = posAttr.getX( i );
		const y = posAttr.getY( i );
		const z = posAttr.getZ( i );

		const qx = Math.round( x * invTol + 0.1337 );
		const qy = Math.round( y * invTol + 0.1337 );
		const qz = Math.round( z * invTol + 0.1337 );
		const key = `${ qx },${ qy },${ qz }`;

		let id = map.get( key );

		if ( id === undefined ) {

			id = uniqueCount ++;
			map.set( key, id );
			sumPos.push( x, y, z );
			if ( sumUV ) sumUV.push( uvAttr.getX( i ), uvAttr.getY( i ) );
			counts.push( 1 );

		} else {

			const o = id * 3;
			sumPos[ o ] += x;
			sumPos[ o + 1 ] += y;
			sumPos[ o + 2 ] += z;

			if ( sumUV ) {

				const uo = id * 2;
				sumUV[ uo ] += uvAttr.getX( i );
				sumUV[ uo + 1 ] += uvAttr.getY( i );

			}

			counts[ id ] ++;

		}

		remap[ i ] = id;

	}

	const positions = new Float32Array( uniqueCount * 3 );
	const uvs = sumUV ? new Float32Array( uniqueCount * 2 ) : null;

	for ( let i = 0; i < uniqueCount; i ++ ) {

		const inv = 1.0 / counts[ i ];
		const o = i * 3;
		positions[ o ] = sumPos[ o ] * inv;
		positions[ o + 1 ] = sumPos[ o + 1 ] * inv;
		positions[ o + 2 ] = sumPos[ o + 2 ] * inv;

		if ( uvs ) {

			const uo = i * 2;
			uvs[ uo ] = sumUV[ uo ] * inv;
			uvs[ uo + 1 ] = sumUV[ uo + 1 ] * inv;

		}

	}

	const triCount = ( srcIdxCount / 3 ) | 0;
	const cleanIdx = [];

	for ( let t = 0; t < triCount; t ++ ) {

		const b = t * 3;
		const ia = remap[ idxAttr ? idxAttr.getX( b ) : b ];
		const ib = remap[ idxAttr ? idxAttr.getX( b + 1 ) : b + 1 ];
		const ic = remap[ idxAttr ? idxAttr.getX( b + 2 ) : b + 2 ];
		if ( ia !== ib && ib !== ic && ic !== ia ) {

			cleanIdx.push( ia, ib, ic );

		}

	}

	return { positions, indices: new Uint32Array( cleanIdx ), uvs };

}

/**
 * Builds an indexed `BufferGeometry` from flat arrays and computes bounds + normals.
 *
 * @private
 * @param {Float32Array} positions - Vertex positions (`vCount * 3`).
 * @param {Uint32Array} indices - Triangle indices (`fCount * 3`).
 * @param {?Float32Array} [normals=null] - Precomputed vertex normals (computed when `null`).
 * @param {?Float32Array} [uvs=null] - Optional UV attribute (`vCount * 2`).
 * @return {BufferGeometry} Constructed geometry.
 */
function _buildGeometry( positions, indices, normals = null, uvs = null ) {

	const geom = new BufferGeometry();
	const vCount = ( positions.length / 3 ) | 0;

	geom.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );

	const finalNormals = normals && normals.length === positions.length
		? normals
		: _computeSmoothNormals( positions, indices );
	geom.setAttribute( 'normal', new Float32BufferAttribute( finalNormals, 3 ) );

	if ( uvs && uvs.length === vCount * 2 ) {

		geom.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );

	}

	if ( vCount <= 65535 ) {

		geom.setIndex( new Uint16BufferAttribute( new Uint16Array( indices ), 1 ) );

	} else {

		geom.setIndex( new Uint32BufferAttribute( indices, 1 ) );

	}

	geom.computeBoundingBox();
	geom.computeBoundingSphere();
	return geom;

}

// ---------------------------------------------------------------------------
// 1. Subdivision Modifier (Loop + Quad-Aware Catmull-Clark)
// ---------------------------------------------------------------------------

/**
 * Evaluates Loop (1987) vertex weight `beta(n)` for an interior vertex of valence `n`.
 *
 * @private
 * @param {number} n - Interior vertex valence.
 * @return {number} Loop smoothing weight.
 */
function _loopBeta( n ) {

	if ( n <= 1 ) return 0.0;
	if ( n === 2 ) return 0.125;
	if ( n === 3 ) return 0.1875;
	if ( n === 6 ) return 0.0625;
	const t = 0.375 + 0.25 * Math.cos( TWO_PI / n );
	return ( 0.625 - t * t ) / n;

}

/**
 * Pure-JS single iteration of exact Loop (1987) triangle subdivision (matches `modeling.rs`).
 *
 * @private
 * @param {Float32Array} posIn - Input positions.
 * @param {Uint32Array} idxIn - Input triangle indices.
 * @param {?Float32Array} uvIn - Optional UVs.
 * @return {{ positions: Float32Array, indices: Uint32Array, uvs: ?Float32Array }} Subdivided buffers.
 */
function _loopSubdivideOnceJS( posIn, idxIn, uvIn ) {

	const vCount = ( posIn.length / 3 ) | 0;
	const fCount = ( idxIn.length / 3 ) | 0;
	if ( vCount === 0 || fCount === 0 ) {

		return { positions: new Float32Array( posIn ), indices: new Uint32Array( idxIn ), uvs: uvIn ? new Float32Array( uvIn ) : null };

	}

	const edgeMap = new Map();
	const edgeU = [];
	const edgeV = [];
	const edgeOpp0 = [];
	const edgeOpp1 = [];
	const edgeCnt = [];
	const triEdgeIds = new Uint32Array( fCount * 3 );

	for ( let t = 0; t < fCount; t ++ ) {

		const base = t * 3;
		const a = idxIn[ base ];
		const b = idxIn[ base + 1 ];
		const c = idxIn[ base + 2 ];

		const uArr = [ a, b, c ];
		const vArr = [ b, c, a ];
		const oArr = [ c, a, b ];

		for ( let k = 0; k < 3; k ++ ) {

			const u = uArr[ k ];
			const v = vArr[ k ];
			const opp = oArr[ k ];
			const key = _undirectedEdgeKey( u, v );
			let eid = edgeMap.get( key );

			if ( eid === undefined ) {

				eid = edgeU.length;
				edgeMap.set( key, eid );
				edgeU.push( u < v ? u : v );
				edgeV.push( u < v ? v : u );
				edgeOpp0.push( opp );
				edgeOpp1.push( opp );
				edgeCnt.push( 1 );

			} else {

				if ( edgeCnt[ eid ] === 1 ) edgeOpp1[ eid ] = opp;
				edgeCnt[ eid ] ++;

			}

			triEdgeIds[ base + k ] = eid;

		}

	}

	const eCount = edgeU.length;
	const outV = vCount + eCount;
	const posOut = new Float32Array( outV * 3 );
	const uvOut = uvIn ? new Float32Array( outV * 2 ) : null;

	const adjSum = new Float64Array( vCount * 3 );
	const valence = new Uint32Array( vCount );
	const bndSum = new Float64Array( vCount * 3 );
	const bndCount = new Uint32Array( vCount );

	for ( let eid = 0; eid < eCount; eid ++ ) {

		const ui = edgeU[ eid ];
		const vi = edgeV[ eid ];
		const u3 = ui * 3;
		const v3 = vi * 3;

		const ux = posIn[ u3 ];
		const uy = posIn[ u3 + 1 ];
		const uz = posIn[ u3 + 2 ];
		const vx = posIn[ v3 ];
		const vy = posIn[ v3 + 1 ];
		const vz = posIn[ v3 + 2 ];

		adjSum[ u3 ] += vx;
		adjSum[ u3 + 1 ] += vy;
		adjSum[ u3 + 2 ] += vz;
		valence[ ui ] ++;

		adjSum[ v3 ] += ux;
		adjSum[ v3 + 1 ] += uy;
		adjSum[ v3 + 2 ] += uz;
		valence[ vi ] ++;

		const midOut = ( vCount + eid ) * 3;

		if ( edgeCnt[ eid ] === 2 ) {

			const o0 = edgeOpp0[ eid ] * 3;
			const o1 = edgeOpp1[ eid ] * 3;
			posOut[ midOut ] = 0.375 * ( ux + vx ) + 0.125 * ( posIn[ o0 ] + posIn[ o1 ] );
			posOut[ midOut + 1 ] = 0.375 * ( uy + vy ) + 0.125 * ( posIn[ o0 + 1 ] + posIn[ o1 + 1 ] );
			posOut[ midOut + 2 ] = 0.375 * ( uz + vz ) + 0.125 * ( posIn[ o0 + 2 ] + posIn[ o1 + 2 ] );

		} else {

			posOut[ midOut ] = 0.5 * ( ux + vx );
			posOut[ midOut + 1 ] = 0.5 * ( uy + vy );
			posOut[ midOut + 2 ] = 0.5 * ( uz + vz );

			if ( edgeCnt[ eid ] === 1 ) {

				bndSum[ u3 ] += vx;
				bndSum[ u3 + 1 ] += vy;
				bndSum[ u3 + 2 ] += vz;
				bndCount[ ui ] ++;

				bndSum[ v3 ] += ux;
				bndSum[ v3 + 1 ] += uy;
				bndSum[ v3 + 2 ] += uz;
				bndCount[ vi ] ++;

			}

		}

		if ( uvOut ) {

			const mu = ( vCount + eid ) * 2;
			uvOut[ mu ] = 0.5 * ( uvIn[ ui * 2 ] + uvIn[ vi * 2 ] );
			uvOut[ mu + 1 ] = 0.5 * ( uvIn[ ui * 2 + 1 ] + uvIn[ vi * 2 + 1 ] );

		}

	}

	for ( let i = 0; i < vCount; i ++ ) {

		const o = i * 3;
		const px = posIn[ o ];
		const py = posIn[ o + 1 ];
		const pz = posIn[ o + 2 ];
		const bc = bndCount[ i ];

		if ( bc > 0 ) {

			if ( bc === 2 ) {

				posOut[ o ] = 0.75 * px + 0.125 * bndSum[ o ];
				posOut[ o + 1 ] = 0.75 * py + 0.125 * bndSum[ o + 1 ];
				posOut[ o + 2 ] = 0.75 * pz + 0.125 * bndSum[ o + 2 ];

			} else {

				posOut[ o ] = px;
				posOut[ o + 1 ] = py;
				posOut[ o + 2 ] = pz;

			}

		} else {

			const n = valence[ i ];

			if ( n === 0 ) {

				posOut[ o ] = px;
				posOut[ o + 1 ] = py;
				posOut[ o + 2 ] = pz;

			} else {

				const beta = _loopBeta( n );
				const selfW = 1.0 - n * beta;
				posOut[ o ] = selfW * px + beta * adjSum[ o ];
				posOut[ o + 1 ] = selfW * py + beta * adjSum[ o + 1 ];
				posOut[ o + 2 ] = selfW * pz + beta * adjSum[ o + 2 ];

			}

		}

		if ( uvOut ) {

			uvOut[ i * 2 ] = uvIn[ i * 2 ];
			uvOut[ i * 2 + 1 ] = uvIn[ i * 2 + 1 ];

		}

	}

	const idxOut = new Uint32Array( fCount * 12 );
	let w = 0;

	for ( let t = 0; t < fCount; t ++ ) {

		const base = t * 3;
		const a = idxIn[ base ];
		const b = idxIn[ base + 1 ];
		const c = idxIn[ base + 2 ];
		const mab = vCount + triEdgeIds[ base ];
		const mbc = vCount + triEdgeIds[ base + 1 ];
		const mca = vCount + triEdgeIds[ base + 2 ];

		idxOut[ w ++ ] = a; idxOut[ w ++ ] = mab; idxOut[ w ++ ] = mca;
		idxOut[ w ++ ] = mab; idxOut[ w ++ ] = b; idxOut[ w ++ ] = mbc;
		idxOut[ w ++ ] = mca; idxOut[ w ++ ] = mbc; idxOut[ w ++ ] = c;
		idxOut[ w ++ ] = mab; idxOut[ w ++ ] = mbc; idxOut[ w ++ ] = mca;

	}

	return { positions: posOut, indices: idxOut, uvs: uvOut };

}

/**
 * Recovers coplanar quad faces from a triangulated mesh (e.g. `BoxGeometry`, `PlaneGeometry`).
 * Returns `null` when no coplanar quads are detected (general triangle mesh).
 *
 * @private
 * @param {Float32Array} positions - Vertex positions.
 * @param {Uint32Array} indices - Triangle indices.
 * @return {?Array<Array<number>>} Polygon face list (quads + remaining triangles) or `null`.
 */
function _recoverQuads( positions, indices ) {

	const fCount = ( indices.length / 3 ) | 0;
	if ( fCount < 2 ) return null;

	const triNormals = new Float64Array( fCount * 3 );

	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const a3 = indices[ b ] * 3;
		const b3 = indices[ b + 1 ] * 3;
		const c3 = indices[ b + 2 ] * 3;

		const abx = positions[ b3 ] - positions[ a3 ];
		const aby = positions[ b3 + 1 ] - positions[ a3 + 1 ];
		const abz = positions[ b3 + 2 ] - positions[ a3 + 2 ];
		const acx = positions[ c3 ] - positions[ a3 ];
		const acy = positions[ c3 + 1 ] - positions[ a3 + 1 ];
		const acz = positions[ c3 + 2 ] - positions[ a3 + 2 ];

		const nx = aby * acz - abz * acy;
		const ny = abz * acx - abx * acz;
		const nz = abx * acy - aby * acx;
		const len = Math.sqrt( nx * nx + ny * ny + nz * nz );

		if ( len > 1e-12 ) {

			triNormals[ b ] = nx / len;
			triNormals[ b + 1 ] = ny / len;
			triNormals[ b + 2 ] = nz / len;

		}

	}

	// Map directed half-edges `u -> v` to `(triIndex, oppVertex)`
	const halfEdgeMap = new Map();

	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const a = indices[ b ];
		const v1 = indices[ b + 1 ];
		const c = indices[ b + 2 ];
		halfEdgeMap.set( _directedEdgeKey( a, v1 ), { t, p: a, q: v1, opp: c } );
		halfEdgeMap.set( _directedEdgeKey( v1, c ), { t, p: v1, q: c, opp: a } );
		halfEdgeMap.set( _directedEdgeKey( c, a ), { t, p: c, q: a, opp: v1 } );

	}

	const candidates = [];
	const seenUndirected = new Set();

	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const verts = [ indices[ b ], indices[ b + 1 ], indices[ b + 2 ] ];

		for ( let k = 0; k < 3; k ++ ) {

			const p = verts[ k ];
			const q = verts[ ( k + 1 ) % 3 ];
			const o0 = verts[ ( k + 2 ) % 3 ];
			const uKey = _undirectedEdgeKey( p, q );
			if ( seenUndirected.has( uKey ) ) continue;
			seenUndirected.add( uKey );

			const twin = halfEdgeMap.get( _directedEdgeKey( q, p ) );
			if ( ! twin || twin.t === t || twin.opp === o0 ) continue;

			const t1 = twin.t;
			const o1 = twin.opp;
			const n0x = triNormals[ t * 3 ];
			const n0y = triNormals[ t * 3 + 1 ];
			const n0z = triNormals[ t * 3 + 2 ];
			const dot = n0x * triNormals[ t1 * 3 ] + n0y * triNormals[ t1 * 3 + 1 ] + n0z * triNormals[ t1 * 3 + 2 ];
			if ( dot < 0.999 ) continue;

			// Quad in exact CCW winding: [ p, o1, q, o0 ]
			const quad = [ p, o1, q, o0 ];

			// Verify strict convexity
			let convex = true;
			let perimSqSum = 0;
			const edgeLens = [ 0, 0, 0, 0 ];

			for ( let i = 0; i < 4; i ++ ) {

				const i0 = quad[ i ] * 3;
				const i1 = quad[ ( i + 1 ) % 4 ] * 3;
				const i2 = quad[ ( i + 2 ) % 4 ] * 3;

				const e1x = positions[ i1 ] - positions[ i0 ];
				const e1y = positions[ i1 + 1 ] - positions[ i0 + 1 ];
				const e1z = positions[ i1 + 2 ] - positions[ i0 + 2 ];
				const e2x = positions[ i2 ] - positions[ i1 ];
				const e2y = positions[ i2 + 1 ] - positions[ i1 + 1 ];
				const e2z = positions[ i2 + 2 ] - positions[ i1 + 2 ];

				const cx = e1y * e2z - e1z * e2y;
				const cy = e1z * e2x - e1x * e2z;
				const cz = e1x * e2y - e1y * e2x;

				if ( cx * n0x + cy * n0y + cz * n0z <= 1e-10 ) {

					convex = false;
					break;

				}

				const lsq = e1x * e1x + e1y * e1y + e1z * e1z;
				perimSqSum += lsq;
				edgeLens[ i ] = Math.sqrt( lsq );

			}

			if ( ! convex || perimSqSum <= 1e-12 ) continue;

			const dp = positions[ p * 3 ] - positions[ q * 3 ];
			const dq = positions[ p * 3 + 1 ] - positions[ q * 3 + 1 ];
			const dr = positions[ p * 3 + 2 ] - positions[ q * 3 + 2 ];
			const diagSq = dp * dp + dq * dq + dr * dr;
			const symDiff = Math.abs( edgeLens[ 0 ] - edgeLens[ 2 ] ) + Math.abs( edgeLens[ 1 ] - edgeLens[ 3 ] );
			const score = ( diagSq / ( 0.25 * perimSqSum ) ) / ( 1.0 + symDiff );

			candidates.push( { t0: t, t1, quad, score } );

		}

	}

	if ( candidates.length === 0 ) return null;

	candidates.sort( ( a, b ) => b.score - a.score );

	const used = new Uint8Array( fCount );
	const faces = [];
	let quadCount = 0;

	for ( let i = 0; i < candidates.length; i ++ ) {

		const c = candidates[ i ];
		if ( used[ c.t0 ] || used[ c.t1 ] ) continue;
		used[ c.t0 ] = 1;
		used[ c.t1 ] = 1;
		faces.push( c.quad );
		quadCount ++;

	}

	if ( quadCount === 0 ) return null;

	for ( let t = 0; t < fCount; t ++ ) {

		if ( ! used[ t ] ) {

			const b = t * 3;
			faces.push( [ indices[ b ], indices[ b + 1 ], indices[ b + 2 ] ] );

		}

	}

	return faces;

}

/**
 * Pure-JS Catmull-Clark (1978) subdivision on a polygon face mesh (quads/triangles).
 *
 * @private
 * @param {Float32Array} posIn - Welded vertex positions.
 * @param {Array<Array<number>>} facesIn - Polygon faces.
 * @param {number} levels - Number of subdivision levels.
 * @param {?Float32Array} uvIn - Optional vertex UVs.
 * @return {{ positions: Float32Array, indices: Uint32Array, uvs: ?Float32Array }} Triangulated smooth mesh.
 */
function _catmullClarkJS( posIn, facesIn, levels, uvIn ) {

	let curPos = posIn;
	let curUV = uvIn;
	let curFaces = facesIn;

	for ( let lvl = 0; lvl < levels; lvl ++ ) {

		const vCount = ( curPos.length / 3 ) | 0;
		const fCount = curFaces.length;

		// 1. Face points
		const facePos = new Float64Array( fCount * 3 );
		const faceUV = curUV ? new Float64Array( fCount * 2 ) : null;

		for ( let f = 0; f < fCount; f ++ ) {

			const poly = curFaces[ f ];
			const k = poly.length;
			let sx = 0;
			let sy = 0;
			let sz = 0;
			let su = 0;
			let sv = 0;

			for ( let j = 0; j < k; j ++ ) {

				const vi = poly[ j ];
				const o = vi * 3;
				sx += curPos[ o ];
				sy += curPos[ o + 1 ];
				sz += curPos[ o + 2 ];

				if ( faceUV ) {

					su += curUV[ vi * 2 ];
					sv += curUV[ vi * 2 + 1 ];

				}

			}

			const invK = 1.0 / k;
			facePos[ f * 3 ] = sx * invK;
			facePos[ f * 3 + 1 ] = sy * invK;
			facePos[ f * 3 + 2 ] = sz * invK;

			if ( faceUV ) {

				faceUV[ f * 2 ] = su * invK;
				faceUV[ f * 2 + 1 ] = sv * invK;

			}

		}

		// 2. Collect unique edges
		const edgeMap = new Map();
		const edgeU = [];
		const edgeV = [];
		const edgeF0 = [];
		const edgeF1 = [];
		const edgeCnt = [];

		for ( let f = 0; f < fCount; f ++ ) {

			const poly = curFaces[ f ];
			const k = poly.length;

			for ( let j = 0; j < k; j ++ ) {

				const u = poly[ j ];
				const v = poly[ ( j + 1 ) % k ];
				const key = _undirectedEdgeKey( u, v );
				let eid = edgeMap.get( key );

				if ( eid === undefined ) {

					eid = edgeU.length;
					edgeMap.set( key, eid );
					edgeU.push( u < v ? u : v );
					edgeV.push( u < v ? v : u );
					edgeF0.push( f );
					edgeF1.push( f );
					edgeCnt.push( 1 );

				} else {

					if ( edgeCnt[ eid ] === 1 ) edgeF1[ eid ] = f;
					edgeCnt[ eid ] ++;

				}

			}

		}

		const eCount = edgeU.length;
		const faceVertBase = vCount;
		const edgeVertBase = vCount + fCount;
		const outV = vCount + fCount + eCount;
		const nextPos = new Float32Array( outV * 3 );
		const nextUV = curUV ? new Float32Array( outV * 2 ) : null;

		// Write face points
		for ( let f = 0; f < fCount; f ++ ) {

			const dst = ( faceVertBase + f ) * 3;
			nextPos[ dst ] = facePos[ f * 3 ];
			nextPos[ dst + 1 ] = facePos[ f * 3 + 1 ];
			nextPos[ dst + 2 ] = facePos[ f * 3 + 2 ];

			if ( nextUV ) {

				const udst = ( faceVertBase + f ) * 2;
				nextUV[ udst ] = faceUV[ f * 2 ];
				nextUV[ udst + 1 ] = faceUV[ f * 2 + 1 ];

			}

		}

		// 3. Edge points + original vertex accumulators
		const faceSum = new Float64Array( vCount * 3 );
		const faceVal = new Uint32Array( vCount );
		const edgeMidSum = new Float64Array( vCount * 3 );
		const edgeVal = new Uint32Array( vCount );
		const bndSum = new Float64Array( vCount * 3 );
		const bndCnt = new Uint32Array( vCount );

		for ( let f = 0; f < fCount; f ++ ) {

			const poly = curFaces[ f ];
			const fx = facePos[ f * 3 ];
			const fy = facePos[ f * 3 + 1 ];
			const fz = facePos[ f * 3 + 2 ];

			for ( let j = 0; j < poly.length; j ++ ) {

				const vi = poly[ j ];
				const o = vi * 3;
				faceSum[ o ] += fx;
				faceSum[ o + 1 ] += fy;
				faceSum[ o + 2 ] += fz;
				faceVal[ vi ] ++;

			}

		}

		for ( let eid = 0; eid < eCount; eid ++ ) {

			const ui = edgeU[ eid ];
			const vi = edgeV[ eid ];
			const u3 = ui * 3;
			const v3 = vi * 3;

			const ux = curPos[ u3 ];
			const uy = curPos[ u3 + 1 ];
			const uz = curPos[ u3 + 2 ];
			const vx = curPos[ v3 ];
			const vy = curPos[ v3 + 1 ];
			const vz = curPos[ v3 + 2 ];

			const mx = 0.5 * ( ux + vx );
			const my = 0.5 * ( uy + vy );
			const mz = 0.5 * ( uz + vz );

			edgeMidSum[ u3 ] += mx;
			edgeMidSum[ u3 + 1 ] += my;
			edgeMidSum[ u3 + 2 ] += mz;
			edgeVal[ ui ] ++;

			edgeMidSum[ v3 ] += mx;
			edgeMidSum[ v3 + 1 ] += my;
			edgeMidSum[ v3 + 2 ] += mz;
			edgeVal[ vi ] ++;

			const dst = ( edgeVertBase + eid ) * 3;

			if ( edgeCnt[ eid ] === 2 ) {

				const f0 = edgeF0[ eid ] * 3;
				const f1 = edgeF1[ eid ] * 3;
				nextPos[ dst ] = 0.25 * ( ux + vx + facePos[ f0 ] + facePos[ f1 ] );
				nextPos[ dst + 1 ] = 0.25 * ( uy + vy + facePos[ f0 + 1 ] + facePos[ f1 + 1 ] );
				nextPos[ dst + 2 ] = 0.25 * ( uz + vz + facePos[ f0 + 2 ] + facePos[ f1 + 2 ] );

			} else {

				nextPos[ dst ] = mx;
				nextPos[ dst + 1 ] = my;
				nextPos[ dst + 2 ] = mz;

				if ( edgeCnt[ eid ] === 1 ) {

					bndSum[ u3 ] += vx;
					bndSum[ u3 + 1 ] += vy;
					bndSum[ u3 + 2 ] += vz;
					bndCnt[ ui ] ++;

					bndSum[ v3 ] += ux;
					bndSum[ v3 + 1 ] += uy;
					bndSum[ v3 + 2 ] += uz;
					bndCnt[ vi ] ++;

				}

			}

			if ( nextUV ) {

				const udst = ( edgeVertBase + eid ) * 2;
				nextUV[ udst ] = 0.5 * ( curUV[ ui * 2 ] + curUV[ vi * 2 ] );
				nextUV[ udst + 1 ] = 0.5 * ( curUV[ ui * 2 + 1 ] + curUV[ vi * 2 + 1 ] );

			}

		}

		// 4. Updated original vertices: (F + 2R + (n - 3)P) / n
		for ( let i = 0; i < vCount; i ++ ) {

			const o = i * 3;
			const px = curPos[ o ];
			const py = curPos[ o + 1 ];
			const pz = curPos[ o + 2 ];
			const bc = bndCnt[ i ];

			if ( bc > 0 ) {

				if ( bc === 2 ) {

					nextPos[ o ] = 0.75 * px + 0.125 * bndSum[ o ];
					nextPos[ o + 1 ] = 0.75 * py + 0.125 * bndSum[ o + 1 ];
					nextPos[ o + 2 ] = 0.75 * pz + 0.125 * bndSum[ o + 2 ];

				} else {

					nextPos[ o ] = px;
					nextPos[ o + 1 ] = py;
					nextPos[ o + 2 ] = pz;

				}

			} else {

				const nf = faceVal[ i ];
				const ne = edgeVal[ i ];

				if ( nf >= 3 && ne > 0 ) {

					const fx = faceSum[ o ] / nf;
					const fy = faceSum[ o + 1 ] / nf;
					const fz = faceSum[ o + 2 ] / nf;
					const rx = edgeMidSum[ o ] / ne;
					const ry = edgeMidSum[ o + 1 ] / ne;
					const rz = edgeMidSum[ o + 2 ] / ne;
					const invN = 1.0 / nf;

					nextPos[ o ] = ( fx + 2.0 * rx + ( nf - 3.0 ) * px ) * invN;
					nextPos[ o + 1 ] = ( fy + 2.0 * ry + ( nf - 3.0 ) * py ) * invN;
					nextPos[ o + 2 ] = ( fz + 2.0 * rz + ( nf - 3.0 ) * pz ) * invN;

				} else {

					nextPos[ o ] = px;
					nextPos[ o + 1 ] = py;
					nextPos[ o + 2 ] = pz;

				}

			}

			if ( nextUV ) {

				nextUV[ i * 2 ] = curUV[ i * 2 ];
				nextUV[ i * 2 + 1 ] = curUV[ i * 2 + 1 ];

			}

		}

		// 5. Split every k-gon into k quads
		const nextFaces = [];

		for ( let f = 0; f < fCount; f ++ ) {

			const poly = curFaces[ f ];
			const k = poly.length;
			const fv = faceVertBase + f;

			for ( let j = 0; j < k; j ++ ) {

				const curr = poly[ j ];
				const next = poly[ ( j + 1 ) % k ];
				const prev = poly[ ( j + k - 1 ) % k ];
				const eNext = edgeVertBase + edgeMap.get( _undirectedEdgeKey( curr, next ) );
				const ePrev = edgeVertBase + edgeMap.get( _undirectedEdgeKey( prev, curr ) );
				nextFaces.push( [ curr, eNext, fv, ePrev ] );

			}

		}

		curPos = nextPos;
		curUV = nextUV;
		curFaces = nextFaces;

	}

	// Triangulate final quad/polygon mesh cleanly
	const outIndices = [];

	for ( let f = 0; f < curFaces.length; f ++ ) {

		const poly = curFaces[ f ];

		if ( poly.length === 4 ) {

			const a = poly[ 0 ];
			const b = poly[ 1 ];
			const c = poly[ 2 ];
			const d = poly[ 3 ];
			outIndices.push( a, b, c, a, c, d );

		} else if ( poly.length >= 3 ) {

			for ( let j = 1; j < poly.length - 1; j ++ ) {

				outIndices.push( poly[ 0 ], poly[ j ], poly[ j + 1 ] );

			}

		}

	}

	return { positions: curPos, indices: new Uint32Array( outIndices ), uvs: curUV };

}

/**
 * Blender-style Subdivision Surface modifier supporting exact Loop (1987) triangle subdivision
 * and quad-aware Catmull-Clark (1978) subdivision (with automatic Loop fallback on triangle meshes).
 *
 * @param {BufferGeometry} geometry - Input mesh geometry (not mutated).
 * @param {Object} [options={}] - Subdivision configuration.
 * @param {number} [options.levels=1] - Subdivision levels (`0` returns welded copy).
 * @param {'loop'|'catmull-clark'} [options.algorithm='loop'] - Subdivision scheme.
 * @param {number} [options.weldTolerance=1e-5] - Spatial vertex weld tolerance before subdivision.
 * @return {BufferGeometry} Smooth subdivided geometry with recomputed smooth normals and bounds.
 */
export function subdivideMesh( geometry, options = {} ) {

	const opts = options || {};
	const levels = Math.max( 0, Math.floor( opts.levels !== undefined ? opts.levels : 1 ) );
	const algorithm = opts.algorithm || 'loop';
	const weldTolerance = opts.weldTolerance !== undefined ? opts.weldTolerance : 1e-5;

	const welded = _weldGeometry( geometry, weldTolerance );
	if ( welded.positions.length === 0 || welded.indices.length === 0 ) {

		return _buildGeometry( welded.positions, welded.indices, null, welded.uvs );

	}

	if ( levels === 0 ) {

		return _buildGeometry( welded.positions, welded.indices, null, welded.uvs );

	}

	if ( algorithm === 'catmull-clark' ) {

		const quadFaces = _recoverQuads( welded.positions, welded.indices );

		if ( quadFaces !== null ) {

			const res = _catmullClarkJS( welded.positions, quadFaces, levels, welded.uvs );
			return _buildGeometry( res.positions, res.indices, null, res.uvs );

		}

	}

	// Loop subdivision: prefer WASM bridge when registered (no UV requirement or UV rebuilt separately)
	if ( _wasmBridge && typeof _wasmBridge.subdivideLoopMesh === 'function' ) {

		const wasmRes = _wasmBridge.subdivideLoopMesh( welded.positions, welded.indices, levels );

		if ( wasmRes && wasmRes.positions instanceof Float32Array && wasmRes.indices instanceof Uint32Array ) {

			return _buildGeometry( wasmRes.positions, wasmRes.indices, null, null );

		}

	}

	let curPos = welded.positions;
	let curIdx = welded.indices;
	let curUV = welded.uvs;

	for ( let lvl = 0; lvl < levels; lvl ++ ) {

		const step = _loopSubdivideOnceJS( curPos, curIdx, curUV );
		curPos = step.positions;
		curIdx = step.indices;
		curUV = step.uvs;

	}

	return _buildGeometry( curPos, curIdx, null, curUV );

}

// ---------------------------------------------------------------------------
// 2. Edge Bevel / Chamfer Modifier & Parametric Rounded Box
// ---------------------------------------------------------------------------

/**
 * Evaluates a circular-arc rational quadratic Bezier point between `A` and `B`
 * with sharp corner control point `C` and arc weight `wArc = cos(theta / 2)`.
 *
 * @private
 * @param {Array<number>} a - Start point `[x, y, z]`.
 * @param {Array<number>} c - Tangent intersection control point `[x, y, z]`.
 * @param {Array<number>} b - End point `[x, y, z]`.
 * @param {number} wArc - Rational control weight.
 * @param {number} t - Parameter in `[0, 1]`.
 * @return {Array<number>} Evaluated point `[x, y, z]`.
 */
function _evalRationalArc( a, c, b, wArc, t ) {

	const omt = 1.0 - t;
	const w0 = omt * omt;
	const w1 = 2.0 * omt * t * wArc;
	const w2 = t * t;
	const invW = 1.0 / Math.max( 1e-12, w0 + w1 + w2 );

	return [
		( w0 * a[ 0 ] + w1 * c[ 0 ] + w2 * b[ 0 ] ) * invW,
		( w0 * a[ 1 ] + w1 * c[ 1 ] + w2 * b[ 1 ] ) * invW,
		( w0 * a[ 2 ] + w1 * c[ 2 ] + w2 * b[ 2 ] ) * invW
	];

}

/**
 * Blender-style Edge Bevel / Chamfer modifier.
 *
 * Automatically detects hard edges whose adjacent face normals differ by more than
 * `angleThreshold` degrees, insets face corners along adjacent hard edges, generates
 * smooth circular-arc multi-segment bevel strips, and fills multi-edge corner fillets
 * with seamless manifold topology.
 *
 * @param {BufferGeometry} geometry - Input mesh geometry (not mutated).
 * @param {Object} [options={}] - Bevel configuration.
 * @param {number} [options.width=0.04] - Bevel inset width in world units.
 * @param {number} [options.segments=2] - Bevel profile subdivisions (`1` = flat chamfer, `>= 2` = curved fillet).
 * @param {number} [options.angleThreshold=30] - Dihedral angle threshold in degrees above which edges are beveled.
 * @param {boolean} [options.clampOverlap=true] - Clamps bevel inset to avoid overlapping adjacent edges.
 * @param {number} [options.weldTolerance=1e-5] - Spatial vertex weld tolerance.
 * @return {BufferGeometry} Beveled geometry with smooth normals and bounds.
 */
export function bevelMesh( geometry, options = {} ) {

	const opts = options || {};
	const width = Math.max( 0, opts.width !== undefined ? opts.width : 0.04 );
	const segments = Math.max( 1, Math.floor( opts.segments !== undefined ? opts.segments : 2 ) );
	const angleThresholdDeg = opts.angleThreshold !== undefined ? opts.angleThreshold : 30;
	const clampOverlap = opts.clampOverlap !== undefined ? Boolean( opts.clampOverlap ) : true;
	const weldTolerance = opts.weldTolerance !== undefined ? opts.weldTolerance : 1e-5;

	const welded = _weldGeometry( geometry, weldTolerance );
	const pos = welded.positions;
	const idx = welded.indices;
	const vCount = ( pos.length / 3 ) | 0;
	const fCount = ( idx.length / 3 ) | 0;

	if ( vCount === 0 || fCount === 0 || width <= 1e-9 ) {

		return _buildGeometry( pos, idx, null, welded.uvs );

	}

	// 1. Compute unit face normals & areas
	const triNormals = new Float64Array( fCount * 3 );
	const triAreas = new Float64Array( fCount );

	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const a3 = idx[ b ] * 3;
		const b3 = idx[ b + 1 ] * 3;
		const c3 = idx[ b + 2 ] * 3;

		const abx = pos[ b3 ] - pos[ a3 ];
		const aby = pos[ b3 + 1 ] - pos[ a3 + 1 ];
		const abz = pos[ b3 + 2 ] - pos[ a3 + 2 ];
		const acx = pos[ c3 ] - pos[ a3 ];
		const acy = pos[ c3 + 1 ] - pos[ a3 + 1 ];
		const acz = pos[ c3 + 2 ] - pos[ a3 + 2 ];

		const nx = aby * acz - abz * acy;
		const ny = abz * acx - abx * acz;
		const nz = abx * acy - aby * acx;
		const len = Math.sqrt( nx * nx + ny * ny + nz * nz );

		if ( len > 1e-12 ) {

			triNormals[ b ] = nx / len;
			triNormals[ b + 1 ] = ny / len;
			triNormals[ b + 2 ] = nz / len;
			triAreas[ t ] = len * 0.5;

		}

	}

	// 2. Build undirected edges & detect hard edges exceeding angleThreshold
	const cosThreshold = Math.cos( ( Math.max( 0, Math.min( 180, angleThresholdDeg ) ) * Math.PI ) / 180.0 );
	const edgeMap = new Map();
	const edges = [];

	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const verts = [ idx[ b ], idx[ b + 1 ], idx[ b + 2 ] ];

		for ( let k = 0; k < 3; k ++ ) {

			const u = verts[ k ];
			const v = verts[ ( k + 1 ) % 3 ];
			const key = _undirectedEdgeKey( u, v );
			let e = edgeMap.get( key );

			if ( ! e ) {

				e = {
					id: edges.length,
					u,
					v,
					t0: t,
					t1: - 1,
					count: 1,
					hard: false,
					angle: 0,
					length: 0
				};
				edgeMap.set( key, e );
				edges.push( e );

			} else {

				if ( e.count === 1 ) {

					// Ensure e.u -> e.v belongs to e.t0 and e.v -> e.u belongs to e.t1
					if ( e.u === v && e.v === u ) {

						e.t1 = t;

					} else {

						// Non-consistently oriented shared edge: treat as non-manifold crease
						e.t1 = - 1;

					}

				}

				e.count ++;

			}

		}

	}

	let hardEdgeCount = 0;

	for ( let i = 0; i < edges.length; i ++ ) {

		const e = edges[ i ];
		const dx = pos[ e.v * 3 ] - pos[ e.u * 3 ];
		const dy = pos[ e.v * 3 + 1 ] - pos[ e.u * 3 + 1 ];
		const dz = pos[ e.v * 3 + 2 ] - pos[ e.u * 3 + 2 ];
		e.length = Math.sqrt( dx * dx + dy * dy + dz * dz );

		if ( e.count === 2 && e.t1 !== - 1 && e.length > 1e-9 ) {

			const dot = Math.max( - 1, Math.min( 1,
				triNormals[ e.t0 * 3 ] * triNormals[ e.t1 * 3 ] +
				triNormals[ e.t0 * 3 + 1 ] * triNormals[ e.t1 * 3 + 1 ] +
				triNormals[ e.t0 * 3 + 2 ] * triNormals[ e.t1 * 3 + 2 ]
			) );

			if ( dot < cosThreshold - 1e-7 ) {

				e.hard = true;
				e.angle = Math.acos( dot );
				hardEdgeCount ++;

			}

		}

	}

	if ( hardEdgeCount === 0 ) {

		return _buildGeometry( pos, idx, null, welded.uvs );

	}

	// 3. Build per-vertex incident triangle lists and partition into ordered CCW smooth fans
	const vertTris = Array.from( { length: vCount }, () => [] );

	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const a = idx[ b ];
		const v1 = idx[ b + 1 ];
		const c = idx[ b + 2 ];
		vertTris[ a ].push( { t, a: v1, b: c } ); // CCW wedge at `a` sweeps from `v1` to `c`
		vertTris[ v1 ].push( { t, a: c, b: a } );
		vertTris[ c ].push( { t, a, b: v1 } );

	}

	const outPos = [];

	function pushVert( x, y, z ) {

		const id = ( outPos.length / 3 ) | 0;
		outPos.push( x, y, z );
		return id;

	}

	// Map `(v, t)` -> output corner vertex index, and store fan rings per vertex
	const triVertCorner = new Int32Array( fCount * 3 );
	triVertCorner.fill( - 1 );

	const vertFanRings = new Array( vCount );

	for ( let v = 0; v < vCount; v ++ ) {

		const inc = vertTris[ v ];
		const px = pos[ v * 3 ];
		const py = pos[ v * 3 + 1 ];
		const pz = pos[ v * 3 + 2 ];

		if ( inc.length === 0 ) {

			vertFanRings[ v ] = null;
			continue;

		}

		// Check if any hard edge touches vertex `v`
		let hardTouchCount = 0;
		let minIncidentLen = Infinity;

		for ( let i = 0; i < inc.length; i ++ ) {

			const ea = edgeMap.get( _undirectedEdgeKey( v, inc[ i ].a ) );
			const eb = edgeMap.get( _undirectedEdgeKey( v, inc[ i ].b ) );
			if ( ea && ea.length < minIncidentLen ) minIncidentLen = ea.length;
			if ( eb && eb.length < minIncidentLen ) minIncidentLen = eb.length;
			if ( ea && ea.hard ) hardTouchCount ++;

		}

		if ( hardTouchCount === 0 ) {

			const vid = pushVert( px, py, pz );

			for ( let i = 0; i < inc.length; i ++ ) {

				const t = inc[ i ].t;
				const base = t * 3;
				if ( idx[ base ] === v ) triVertCorner[ base ] = vid;
				else if ( idx[ base + 1 ] === v ) triVertCorner[ base + 1 ] = vid;
				else triVertCorner[ base + 2 ] = vid;

			}

			vertFanRings[ v ] = null;
			continue;

		}

		// Order incident triangles in exact CCW ring: triangle `(v, a, b)` -> next triangle starts at `b`
		const byEntry = new Map();
		const exitSet = new Set();

		for ( let i = 0; i < inc.length; i ++ ) {

			byEntry.set( inc[ i ].a, inc[ i ] );
			exitSet.add( inc[ i ].b );

		}

		// Find boundary start (an entry `a` that is not any triangle's exit `b`), else closed ring
		let startItem = null;
		let isClosedRing = true;

		for ( let i = 0; i < inc.length; i ++ ) {

			if ( ! exitSet.has( inc[ i ].a ) ) {

				startItem = inc[ i ];
				isClosedRing = false;
				break;

			}

		}

		if ( ! startItem ) {

			// Start at a triangle whose entry edge `(v, a)` is a hard edge so fans don't split across wrap
			for ( let i = 0; i < inc.length; i ++ ) {

				const ea = edgeMap.get( _undirectedEdgeKey( v, inc[ i ].a ) );
				if ( ea && ea.hard ) {

					startItem = inc[ i ];
					break;

				}

			}

			if ( ! startItem ) startItem = inc[ 0 ];

		}

		const ordered = [];
		const visited = new Set();
		let cur = startItem;

		while ( cur && ! visited.has( cur.t ) ) {

			visited.add( cur.t );
			ordered.push( cur );
			cur = byEntry.get( cur.b ) || null;

		}

		// Non-manifold / disconnected fan safety fallback
		if ( ordered.length !== inc.length ) {

			const vid = pushVert( px, py, pz );

			for ( let i = 0; i < inc.length; i ++ ) {

				const t = inc[ i ].t;
				const base = t * 3;
				if ( idx[ base ] === v ) triVertCorner[ base ] = vid;
				else if ( idx[ base + 1 ] === v ) triVertCorner[ base + 1 ] = vid;
				else triVertCorner[ base + 2 ] = vid;

			}

			vertFanRings[ v ] = null;
			continue;

		}

		// Partition ordered CCW triangles into smooth fans separated by hard edges
		const fans = [];
		let currentFan = [ ordered[ 0 ] ];

		for ( let i = 1; i < ordered.length; i ++ ) {

			const prev = ordered[ i - 1 ];
			const sharedEdge = edgeMap.get( _undirectedEdgeKey( v, prev.b ) );

			if ( sharedEdge && sharedEdge.hard ) {

				fans.push( currentFan );
				currentFan = [ ordered[ i ] ];

			} else {

				currentFan.push( ordered[ i ] );

			}

		}

		fans.push( currentFan );

		if ( fans.length < 2 ) {

			const vid = pushVert( px, py, pz );

			for ( let i = 0; i < inc.length; i ++ ) {

				const t = inc[ i ].t;
				const base = t * 3;
				if ( idx[ base ] === v ) triVertCorner[ base ] = vid;
				else if ( idx[ base + 1 ] === v ) triVertCorner[ base + 1 ] = vid;
				else triVertCorner[ base + 2 ] = vid;

			}

			vertFanRings[ v ] = null;
			continue;

		}

		// Compute inset vertex position for each smooth fan around `v`
		const fanInfos = [];

		for ( let fi = 0; fi < fans.length; fi ++ ) {

			const fanTris = fans[ fi ];
			let nx = 0;
			let ny = 0;
			let nz = 0;
			let cx = 0;
			let cy = 0;
			let cz = 0;
			let areaSum = 0;

			for ( let j = 0; j < fanTris.length; j ++ ) {

				const t = fanTris[ j ].t;
				const area = Math.max( 1e-12, triAreas[ t ] );
				nx += triNormals[ t * 3 ] * area;
				ny += triNormals[ t * 3 + 1 ] * area;
				nz += triNormals[ t * 3 + 2 ] * area;

				const a3 = fanTris[ j ].a * 3;
				const b3 = fanTris[ j ].b * 3;
				cx += ( ( pos[ a3 ] + pos[ b3 ] ) * 0.5 - px ) * area;
				cy += ( ( pos[ a3 + 1 ] + pos[ b3 + 1 ] ) * 0.5 - py ) * area;
				cz += ( ( pos[ a3 + 2 ] + pos[ b3 + 2 ] ) * 0.5 - pz ) * area;
				areaSum += area;

			}

			const nLen = Math.sqrt( nx * nx + ny * ny + nz * nz );

			if ( nLen > 1e-12 ) {

				nx /= nLen;
				ny /= nLen;
				nz /= nLen;

			} else {

				nx = 0;
				ny = 1;
				nz = 0;

			}

			if ( areaSum > 1e-12 ) {

				cx /= areaSum;
				cy /= areaSum;
				cz /= areaSum;

			}

			const startNbr = fanTris[ 0 ].a;
			const endNbr = fanTris[ fanTris.length - 1 ].b;
			const eStart = edgeMap.get( _undirectedEdgeKey( v, startNbr ) );
			const eEnd = edgeMap.get( _undirectedEdgeKey( v, endNbr ) );

			let dSx = pos[ startNbr * 3 ] - px;
			let dSy = pos[ startNbr * 3 + 1 ] - py;
			let dSz = pos[ startNbr * 3 + 2 ] - pz;
			const lS = Math.sqrt( dSx * dSx + dSy * dSy + dSz * dSz );
			if ( lS > 1e-12 ) {

				dSx /= lS;
				dSy /= lS;
				dSz /= lS;

			}

			let dEx = pos[ endNbr * 3 ] - px;
			let dEy = pos[ endNbr * 3 + 1 ] - py;
			let dEz = pos[ endNbr * 3 + 2 ] - pz;
			const lE = Math.sqrt( dEx * dEx + dEy * dEy + dEz * dEz );
			if ( lE > 1e-12 ) {

				dEx /= lE;
				dEy /= lE;
				dEz /= lE;

			}

			// Project edge directions onto fan tangent plane
			const dotSN = dSx * nx + dSy * ny + dSz * nz;
			dSx -= dotSN * nx; dSy -= dotSN * ny; dSz -= dotSN * nz;
			const pSLen = Math.sqrt( dSx * dSx + dSy * dSy + dSz * dSz );
			if ( pSLen > 1e-12 ) {

				dSx /= pSLen;
				dSy /= pSLen;
				dSz /= pSLen;

			}

			const dotEN = dEx * nx + dEy * ny + dEz * nz;
			dEx -= dotEN * nx; dEy -= dotEN * ny; dEz -= dotEN * nz;
			const pELen = Math.sqrt( dEx * dEx + dEy * dEy + dEz * dEz );
			if ( pELen > 1e-12 ) {

				dEx /= pELen;
				dEy /= pELen;
				dEz /= pELen;

			}

			// Inward edge normals in fan plane: nS = N x dS, nE = dE x N
			const nSx = ny * dSz - nz * dSy;
			const nSy = nz * dSx - nx * dSz;
			const nSz = nx * dSy - ny * dSx;

			const nEx = dEy * nz - dEz * ny;
			const nEy = dEz * nx - dEx * nz;
			const nEz = dEx * ny - dEy * nx;

			const wS = ( eStart && eStart.hard )
				? ( clampOverlap ? Math.min( width, 0.45 * minIncidentLen ) : width )
				: 0;
			const wE = ( eEnd && eEnd.hard )
				? ( clampOverlap ? Math.min( width, 0.45 * minIncidentLen ) : width )
				: 0;

			let ox = 0;
			let oy = 0;
			let oz = 0;

			const denom = dEx * nSx + dEy * nSy + dEz * nSz;

			if ( wS > 0 && wE > 0 && Math.abs( denom ) > 0.15 ) {

				// Exact 2-line offset intersection in fan plane: delta = alpha * dS + beta * dE
				const denom2 = dSx * nEx + dSy * nEy + dSz * nEz;
				let alpha = Math.abs( denom2 ) > 1e-6 ? wE / denom2 : 0;
				let beta = wS / denom;

				if ( clampOverlap ) {

					const maxA = 0.45 * lS;
					const maxB = 0.45 * lE;
					alpha = Math.max( - maxA, Math.min( maxA, alpha ) );
					beta = Math.max( - maxB, Math.min( maxB, beta ) );

				}

				ox = alpha * dSx + beta * dEx;
				oy = alpha * dSy + beta * dEy;
				oz = alpha * dSz + beta * dEz;

			} else {

				// Collinear crease (2-fan ridge / cylinder rim) or single hard edge: move along inward perpendicular
				let ix = nSx + nEx;
				let iy = nSy + nEy;
				let iz = nSz + nEz;
				let iLen = Math.sqrt( ix * ix + iy * iy + iz * iz );

				if ( iLen < 1e-6 ) {

					// Fallback to projected fan centroid direction
					const cDot = cx * nx + cy * ny + cz * nz;
					ix = cx - cDot * nx;
					iy = cy - cDot * ny;
					iz = cz - cDot * nz;
					iLen = Math.sqrt( ix * ix + iy * iy + iz * iz );

				}

				if ( iLen > 1e-9 ) {

					const wEff = Math.max( wS, wE );
					const inv = wEff / iLen;
					ox = ix * inv;
					oy = iy * inv;
					oz = iz * inv;

				}

			}

			// Verify offset moves toward fan interior if centroid dot strongly opposes
			if ( clampOverlap ) {

				const maxStep = 0.48 * minIncidentLen;
				const stepLen = Math.sqrt( ox * ox + oy * oy + oz * oz );

				if ( stepLen > maxStep && stepLen > 1e-12 ) {

					const sc = maxStep / stepLen;
					ox *= sc;
					oy *= sc;
					oz *= sc;

				}

			}

			const vid = pushVert( px + ox, py + oy, pz + oz );

			for ( let j = 0; j < fanTris.length; j ++ ) {

				const t = fanTris[ j ].t;
				const base = t * 3;
				if ( idx[ base ] === v ) triVertCorner[ base ] = vid;
				else if ( idx[ base + 1 ] === v ) triVertCorner[ base + 1 ] = vid;
				else triVertCorner[ base + 2 ] = vid;

			}

			fanInfos.push( {
				vid,
				normal: [ nx, ny, nz ],
				pos: [ px + ox, py + oy, pz + oz ],
				exitEdge: eEnd
			} );

		}

		vertFanRings[ v ] = {
			closed: isClosedRing,
			fans: fanInfos,
			origPos: [ px, py, pz ]
		};

	}

	const outIdx = [];

	// 4. Emit inset original triangles
	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const a = triVertCorner[ b ];
		const v1 = triVertCorner[ b + 1 ];
		const c = triVertCorner[ b + 2 ];
		if ( a >= 0 && v1 >= 0 && c >= 0 && a !== v1 && v1 !== c && c !== a ) {

			outIdx.push( a, v1, c );

		}

	}

	// Helper to locate output corner vertex for `(vertex, triangle)`
	function getCornerVertex( v, t ) {

		const b = t * 3;
		if ( idx[ b ] === v ) return triVertCorner[ b ];
		if ( idx[ b + 1 ] === v ) return triVertCorner[ b + 1 ];
		return triVertCorner[ b + 2 ];

	}

	// 5. Build multi-segment circular-arc bevel strips along every hard edge
	// Store profile chains keyed by `(vertex, hardEdgeId)` for seamless corner fillets
	// and deduplicate chains between identical corner pairs `(vertex, lo, hi)` on 2-fan ridges
	const edgeChainsAtVert = new Map();
	const sharedPairChains = new Map();

	function getOrCreateProfileChain( vert, c0, c1, p0, p1, ctrl, wArc ) {

		if ( segments <= 1 ) return [ c0, c1 ];

		const lo = c0 < c1 ? c0 : c1;
		const hi = c0 < c1 ? c1 : c0;
		const pairKey = `${ vert }:${ lo }:${ hi }`;
		const cached = sharedPairChains.get( pairKey );

		if ( cached ) {

			return c0 === lo ? cached.slice() : cached.slice().reverse();

		}

		// On 2-fan ridge vertices (e.g. cylinder rims), use original vertex position as shared arc apex
		const ring = vertFanRings[ vert ];
		const useCtrl = ( ring && ring.fans.length === 2 ) ? ring.origPos : ctrl;
		const pLo = c0 === lo ? p0 : p1;
		const pHi = c0 === lo ? p1 : p0;

		const chainLoHi = new Array( segments + 1 );
		chainLoHi[ 0 ] = lo;
		chainLoHi[ segments ] = hi;

		for ( let s = 1; s < segments; s ++ ) {

			const pt = _evalRationalArc( pLo, useCtrl, pHi, wArc, s / segments );
			chainLoHi[ s ] = pushVert( pt[ 0 ], pt[ 1 ], pt[ 2 ] );

		}

		sharedPairChains.set( pairKey, chainLoHi );
		return c0 === lo ? chainLoHi.slice() : chainLoHi.slice().reverse();

	}

	for ( let i = 0; i < edges.length; i ++ ) {

		const e = edges[ i ];
		if ( ! e.hard ) continue;

		const u = e.u;
		const v = e.v;
		const a0 = getCornerVertex( u, e.t0 );
		const a1 = getCornerVertex( u, e.t1 );
		const b0 = getCornerVertex( v, e.t0 );
		const b1 = getCornerVertex( v, e.t1 );
		if ( a0 < 0 || a1 < 0 || b0 < 0 || b1 < 0 ) continue;

		// Unit edge direction d = normalize(P_v - P_u)
		const ex = pos[ v * 3 ] - pos[ u * 3 ];
		const ey = pos[ v * 3 + 1 ] - pos[ u * 3 + 1 ];
		const ez = pos[ v * 3 + 2 ] - pos[ u * 3 + 2 ];
		const invEL = 1.0 / Math.max( 1e-12, e.length );
		const dx = ex * invEL;
		const dy = ey * invEL;
		const dz = ez * invEL;

		const pA0 = [ outPos[ a0 * 3 ], outPos[ a0 * 3 + 1 ], outPos[ a0 * 3 + 2 ] ];
		const pA1 = [ outPos[ a1 * 3 ], outPos[ a1 * 3 + 1 ], outPos[ a1 * 3 + 2 ] ];
		const pB0 = [ outPos[ b0 * 3 ], outPos[ b0 * 3 + 1 ], outPos[ b0 * 3 + 2 ] ];
		const pB1 = [ outPos[ b1 * 3 ], outPos[ b1 * 3 + 1 ], outPos[ b1 * 3 + 2 ] ];

		// Project original endpoints P_u and P_v onto the bevel planes passing through mid(A0,A1) and mid(B0,B1)
		const midAx = 0.5 * ( pA0[ 0 ] + pA1[ 0 ] );
		const midAy = 0.5 * ( pA0[ 1 ] + pA1[ 1 ] );
		const midAz = 0.5 * ( pA0[ 2 ] + pA1[ 2 ] );
		const projU = ( midAx - pos[ u * 3 ] ) * dx + ( midAy - pos[ u * 3 + 1 ] ) * dy + ( midAz - pos[ u * 3 + 2 ] ) * dz;
		const ctrlU = [ pos[ u * 3 ] + projU * dx, pos[ u * 3 + 1 ] + projU * dy, pos[ u * 3 + 2 ] + projU * dz ];

		const midBx = 0.5 * ( pB0[ 0 ] + pB1[ 0 ] );
		const midBy = 0.5 * ( pB0[ 1 ] + pB1[ 1 ] );
		const midBz = 0.5 * ( pB0[ 2 ] + pB1[ 2 ] );
		const projV = ( midBx - pos[ v * 3 ] ) * dx + ( midBy - pos[ v * 3 + 1 ] ) * dy + ( midBz - pos[ v * 3 + 2 ] ) * dz;
		const ctrlV = [ pos[ v * 3 ] + projV * dx, pos[ v * 3 + 1 ] + projV * dy, pos[ v * 3 + 2 ] + projV * dz ];

		const wArc = Math.max( 0.05, Math.cos( e.angle * 0.5 ) );

		const chainU = getOrCreateProfileChain( u, a0, a1, pA0, pA1, ctrlU, wArc );
		const chainV = getOrCreateProfileChain( v, b0, b1, pB0, pB1, ctrlV, wArc );

		// Store chains in CCW order around each endpoint vertex:
		// Around `u`: f1 -> f0 is CCW, so reverse(chainU). Around `v`: f0 -> f1 is CCW, so chainV.
		edgeChainsAtVert.set( `${ u }:${ e.id }`, chainU.slice().reverse() );
		edgeChainsAtVert.set( `${ v }:${ e.id }`, chainV );

		// Emit outward-facing bevel strip quads: (chainU[s], chainU[s+1], chainV[s+1], chainV[s])
		for ( let s = 0; s < segments; s ++ ) {

			const u0 = chainU[ s ];
			const u1 = chainU[ s + 1 ];
			const v0 = chainV[ s ];
			const v1 = chainV[ s + 1 ];
			outIdx.push( u0, u1, v1, u0, v1, v0 );

		}

	}

	// 6. Fill multi-edge corner fillets at every closed vertex ring with k >= 3 smooth fans
	for ( let v = 0; v < vCount; v ++ ) {

		const ring = vertFanRings[ v ];
		if ( ! ring || ! ring.closed || ring.fans.length < 3 ) continue;

		const fans = ring.fans;
		const k = fans.length;
		const chains = [];
		let allChainsPresent = true;

		for ( let j = 0; j < k; j ++ ) {

			const exitE = fans[ j ].exitEdge;
			if ( ! exitE || ! exitE.hard ) {

				allChainsPresent = false;
				break;

			}

			const ch = edgeChainsAtVert.get( `${ v }:${ exitE.id }` );
			if ( ! ch || ch.length !== segments + 1 ) {

				allChainsPresent = false;
				break;

			}

			chains.push( ch );

		}

		if ( ! allChainsPresent ) continue;

		if ( segments === 1 ) {

			// Flat chamfer polygon (fan-triangulated in exact CCW order)
			const c0 = fans[ 0 ].vid;

			for ( let j = 1; j < k - 1; j ++ ) {

				outIdx.push( c0, fans[ j ].vid, fans[ j + 1 ].vid );

			}

			continue;

		}

		// Check if corner forms a clean convex spherical fillet (e.g. box / prism corners)
		const orig = ring.origPos;
		let avgNx = 0;
		let avgNy = 0;
		let avgNz = 0;
		let avgCx = 0;
		let avgCy = 0;
		let avgCz = 0;

		for ( let j = 0; j < k; j ++ ) {

			avgNx += fans[ j ].normal[ 0 ];
			avgNy += fans[ j ].normal[ 1 ];
			avgNz += fans[ j ].normal[ 2 ];
			avgCx += fans[ j ].pos[ 0 ];
			avgCy += fans[ j ].pos[ 1 ];
			avgCz += fans[ j ].pos[ 2 ];

		}

		avgCx /= k;
		avgCy /= k;
		avgCz /= k;
		const anLen = Math.sqrt( avgNx * avgNx + avgNy * avgNy + avgNz * avgNz );

		if ( anLen > 1e-9 ) {

			avgNx /= anLen;
			avgNy /= anLen;
			avgNz /= anLen;

		}

		const isConvex = ( ( orig[ 0 ] - avgCx ) * avgNx + ( orig[ 1 ] - avgCy ) * avgNy + ( orig[ 2 ] - avgCz ) * avgNz ) > 1e-7;

		// Estimate spherical fillet center O and radius R for convex corners
		let ox = 0;
		let oy = 0;
		let oz = 0;

		if ( isConvex ) {

			// Estimate effective radius from boundary chains
			let chordSum = 0;
			let halfSinSum = 0;

			for ( let j = 0; j < k; j ++ ) {

				const cA = fans[ j ].pos;
				const cB = fans[ ( j + 1 ) % k ].pos;
				const nA = fans[ j ].normal;
				const nB = fans[ ( j + 1 ) % k ].normal;
				const chord = Math.hypot( cB[ 0 ] - cA[ 0 ], cB[ 1 ] - cA[ 1 ], cB[ 2 ] - cA[ 2 ] );
				const dotN = Math.max( - 1, Math.min( 1, nA[ 0 ] * nB[ 0 ] + nA[ 1 ] * nB[ 1 ] + nA[ 2 ] * nB[ 2 ] ) );
				const sinHalf = Math.sqrt( Math.max( 1e-6, ( 1.0 - dotN ) * 0.5 ) );
				chordSum += chord;
				halfSinSum += 2.0 * sinHalf;

			}

			const estR = halfSinSum > 1e-6 ? chordSum / halfSinSum : width;

			for ( let j = 0; j < k; j ++ ) {

				ox += fans[ j ].pos[ 0 ] - fans[ j ].normal[ 0 ] * estR;
				oy += fans[ j ].pos[ 1 ] - fans[ j ].normal[ 1 ] * estR;
				oz += fans[ j ].pos[ 2 ] - fans[ j ].normal[ 2 ] * estR;

			}

			ox /= k;
			oy /= k;
			oz /= k;

		}

		if ( k === 3 ) {

			// Seamless barycentric triangular fillet patch matching all 3 boundary chains with zero T-junctions
			const S = segments;
			const grid = Array.from( { length: S + 1 }, ( _, row ) => new Int32Array( S + 1 - row ) );

			// Fill exact shared boundary indices:
			// Corner 0 = (0, 0), Corner 1 = (S, 0), Corner 2 = (0, S)
			// chains[0]: corner 0 -> corner 1 => grid[i][0]
			// chains[1]: corner 1 -> corner 2 => grid[S - j][j]
			// chains[2]: corner 2 -> corner 0 => grid[0][S - j]
			for ( let i = 0; i <= S; i ++ ) {

				grid[ i ][ 0 ] = chains[ 0 ][ i ];
				grid[ S - i ][ i ] = chains[ 1 ][ i ];
				grid[ 0 ][ S - i ] = chains[ 2 ][ i ];

			}

			// Compute fillet sphere radius if convex
			let rSphere = 0;

			if ( isConvex ) {

				for ( let j = 0; j < 3; j ++ ) {

					const p = fans[ j ].pos;
					rSphere += Math.hypot( p[ 0 ] - ox, p[ 1 ] - oy, p[ 2 ] - oz );

				}

				rSphere /= 3.0;

			}

			// Interior vertices (i > 0, j > 0, i + j < S)
			const n0 = fans[ 0 ].normal;
			const n1 = fans[ 1 ].normal;
			const n2 = fans[ 2 ].normal;
			const p0 = fans[ 0 ].pos;
			const p1 = fans[ 1 ].pos;
			const p2 = fans[ 2 ].pos;

			for ( let i = 1; i < S; i ++ ) {

				for ( let j = 1; j < S - i; j ++ ) {

					const b1 = i / S;
					const b2 = j / S;
					const b0 = 1.0 - b1 - b2;

					let vx;
					let vy;
					let vz;

					if ( isConvex && rSphere > 1e-9 ) {

						let nnx = b0 * n0[ 0 ] + b1 * n1[ 0 ] + b2 * n2[ 0 ];
						let nny = b0 * n0[ 1 ] + b1 * n1[ 1 ] + b2 * n2[ 1 ];
						let nnz = b0 * n0[ 2 ] + b1 * n1[ 2 ] + b2 * n2[ 2 ];
						const nl = Math.sqrt( nnx * nnx + nny * nny + nnz * nnz );

						if ( nl > 1e-9 ) {

							nnx /= nl;
							nny /= nl;
							nnz /= nl;
							vx = ox + nnx * rSphere;
							vy = oy + nny * rSphere;
							vz = oz + nnz * rSphere;

						} else {

							vx = b0 * p0[ 0 ] + b1 * p1[ 0 ] + b2 * p2[ 0 ];
							vy = b0 * p0[ 1 ] + b1 * p1[ 1 ] + b2 * p2[ 1 ];
							vz = b0 * p0[ 2 ] + b1 * p1[ 2 ] + b2 * p2[ 2 ];

						}

					} else {

						// Smooth transfinite fallback toward apex for concave / non-spherical corners
						const midWeight = 4.0 * b0 * b1 * b2 * 2.25;
						const flatX = b0 * p0[ 0 ] + b1 * p1[ 0 ] + b2 * p2[ 0 ];
						const flatY = b0 * p0[ 1 ] + b1 * p1[ 1 ] + b2 * p2[ 1 ];
						const flatZ = b0 * p0[ 2 ] + b1 * p1[ 2 ] + b2 * p2[ 2 ];
						const pull = Math.min( 0.5, midWeight * 0.35 );
						vx = flatX + ( orig[ 0 ] - flatX ) * pull;
						vy = flatY + ( orig[ 1 ] - flatY ) * pull;
						vz = flatZ + ( orig[ 2 ] - flatZ ) * pull;

					}

					grid[ i ][ j ] = pushVert( vx, vy, vz );

				}

			}

			// Triangulate barycentric grid in exact CCW order
			for ( let i = 0; i < S; i ++ ) {

				const maxJ = S - i;

				for ( let j = 0; j < maxJ; j ++ ) {

					outIdx.push( grid[ i ][ j ], grid[ i + 1 ][ j ], grid[ i ][ j + 1 ] );

					if ( j < maxJ - 1 ) {

						outIdx.push( grid[ i + 1 ][ j ], grid[ i + 1 ][ j + 1 ], grid[ i ][ j + 1 ] );

					}

				}

			}

		} else {

			// General k >= 4 corner: smooth apex fan over closed boundary loop
			const loop = [];

			for ( let j = 0; j < k; j ++ ) {

				for ( let s = 0; s < segments; s ++ ) {

					loop.push( chains[ j ][ s ] );

				}

			}

			let apexX = avgCx;
			let apexY = avgCy;
			let apexZ = avgCz;

			if ( isConvex && anLen > 1e-9 ) {

				let rSum = 0;

				for ( let j = 0; j < k; j ++ ) {

					const p = fans[ j ].pos;
					rSum += Math.hypot( p[ 0 ] - ox, p[ 1 ] - oy, p[ 2 ] - oz );

				}

				const r = rSum / k;
				apexX = ox + avgNx * r;
				apexY = oy + avgNy * r;
				apexZ = oz + avgNz * r;

			} else {

				apexX = avgCx + ( orig[ 0 ] - avgCx ) * 0.35;
				apexY = avgCy + ( orig[ 1 ] - avgCy ) * 0.35;
				apexZ = avgCz + ( orig[ 2 ] - avgCz ) * 0.35;

			}

			const apexId = pushVert( apexX, apexY, apexZ );
			const m = loop.length;

			for ( let i = 0; i < m; i ++ ) {

				outIdx.push( apexId, loop[ i ], loop[ ( i + 1 ) % m ] );

			}

		}

	}

	return _buildGeometry( new Float32Array( outPos ), new Uint32Array( outIdx ) );

}

/**
 * Fast parametric beveled / rounded box generator producing an analytical watertight
 * rounded cuboid with exact circular-arc edges, spherical corner octants, analytical
 * unit smooth normals, and clean box-projected UVs.
 *
 * @param {number} [w=1] - Box width along X.
 * @param {number} [h=1] - Box height along Y.
 * @param {number} [d=1] - Box depth along Z.
 * @param {Object} [options={}] - Bevel options.
 * @param {number} [options.bevel=0.04] - Corner and edge fillet radius.
 * @param {number} [options.segments=3] - Number of curved arc segments per fillet quadrant.
 * @return {BufferGeometry} Analytical beveled box geometry.
 */
export function createBeveledBoxGeometry( w = 1, h = 1, d = 1, options = {} ) {

	const opts = options || {};
	const width = Math.max( 1e-5, w );
	const height = Math.max( 1e-5, h );
	const depth = Math.max( 1e-5, d );
	const rawBevel = opts.bevel !== undefined ? opts.bevel : 0.04;
	const r = Math.max( 0, Math.min( rawBevel, width * 0.499, height * 0.499, depth * 0.499 ) );
	const segs = Math.max( 1, Math.floor( opts.segments !== undefined ? opts.segments : 3 ) );

	if ( r <= 1e-7 ) {

		const box = new BoxGeometry( width, height, depth );
		box.computeBoundingBox();
		box.computeBoundingSphere();
		return box;

	}

	const hx = width * 0.5 - r;
	const hy = height * 0.5 - r;
	const hz = depth * 0.5 - r;

	// Build uniform-angle tangent samples along each axis: 2 * segs + 2 ticks
	// Ticks 0..segs cover negative fillet [-1..0], ticks segs+1..2*segs+1 cover positive fillet [0..+1]
	const ticks = 2 * segs + 2;
	const axisInner = ( halfInner ) => {

		const arr = new Float64Array( ticks );

		for ( let i = 0; i <= segs; i ++ ) arr[ i ] = - halfInner;
		for ( let i = segs + 1; i < ticks; i ++ ) arr[ i ] = halfInner;
		return arr;

	};

	const axisNormal = new Float64Array( ticks );

	for ( let i = 0; i <= segs; i ++ ) {

		const theta = ( ( segs - i ) / segs ) * ( Math.PI * 0.25 );
		axisNormal[ i ] = - Math.tan( theta );

	}

	for ( let i = 0; i <= segs; i ++ ) {

		const theta = ( i / segs ) * ( Math.PI * 0.25 );
		axisNormal[ segs + 1 + i ] = Math.tan( theta );

	}

	const innerX = axisInner( hx );
	const innerY = axisInner( hy );
	const innerZ = axisInner( hz );

	const vertsPerFace = ticks * ticks;
	const totalVerts = 6 * vertsPerFace;
	const positions = new Float32Array( totalVerts * 3 );
	const normals = new Float32Array( totalVerts * 3 );
	const uvs = new Float32Array( totalVerts * 2 );
	const quadCount = 6 * ( ticks - 1 ) * ( ticks - 1 );
	const indices = new Uint32Array( quadCount * 6 );

	// Six faces defined by (uAxis, vAxis, wAxis, wSign, uFlip) matching right-handed CCW winding
	const faces = [
		{ u: 2, v: 1, w: 0, wSign: 1, uSign: - 1, vSign: 1, uSpan: depth, vSpan: height }, // +X
		{ u: 2, v: 1, w: 0, wSign: - 1, uSign: 1, vSign: 1, uSpan: depth, vSpan: height }, // -X
		{ u: 0, v: 2, w: 1, wSign: 1, uSign: 1, vSign: - 1, uSpan: width, vSpan: depth }, // +Y
		{ u: 0, v: 2, w: 1, wSign: - 1, uSign: 1, vSign: 1, uSpan: width, vSpan: depth }, // -Y
		{ u: 0, v: 1, w: 2, wSign: 1, uSign: 1, vSign: 1, uSpan: width, vSpan: height }, // +Z
		{ u: 0, v: 1, w: 2, wSign: - 1, uSign: - 1, vSign: 1, uSpan: width, vSpan: height } // -Z
	];

	const inners = [ innerX, innerY, innerZ ];
	const halfInners = [ hx, hy, hz ];

	let vWrite = 0;
	let iWrite = 0;
	const pVec = [ 0, 0, 0 ];
	const nVec = [ 0, 0, 0 ];

	for ( let f = 0; f < 6; f ++ ) {

		const cfg = faces[ f ];
		const baseVert = vWrite;

		for ( let iy = 0; iy < ticks; iy ++ ) {

			const vi = cfg.vSign > 0 ? iy : ( ticks - 1 - iy );

			for ( let ix = 0; ix < ticks; ix ++ ) {

				const ui = cfg.uSign > 0 ? ix : ( ticks - 1 - ix );

				pVec[ cfg.u ] = inners[ cfg.u ][ ui ];
				pVec[ cfg.v ] = inners[ cfg.v ][ vi ];
				pVec[ cfg.w ] = cfg.wSign * halfInners[ cfg.w ];

				nVec[ cfg.u ] = axisNormal[ ui ];
				nVec[ cfg.v ] = axisNormal[ vi ];
				nVec[ cfg.w ] = cfg.wSign;

				const nLen = Math.sqrt( nVec[ 0 ] * nVec[ 0 ] + nVec[ 1 ] * nVec[ 1 ] + nVec[ 2 ] * nVec[ 2 ] );
				const invN = 1.0 / nLen;
				const nx = nVec[ 0 ] * invN;
				const ny = nVec[ 1 ] * invN;
				const nz = nVec[ 2 ] * invN;

				const px = pVec[ 0 ] + r * nx;
				const py = pVec[ 1 ] + r * ny;
				const pz = pVec[ 2 ] + r * nz;

				const vo = vWrite * 3;
				positions[ vo ] = px;
				positions[ vo + 1 ] = py;
				positions[ vo + 2 ] = pz;

				normals[ vo ] = nx;
				normals[ vo + 1 ] = ny;
				normals[ vo + 2 ] = nz;

				const uCoord = ( ( cfg.uSign > 0 ? px : - px ) * ( cfg.u === 0 ? 1 : 0 ) +
					( cfg.uSign > 0 ? py : - py ) * ( cfg.u === 1 ? 1 : 0 ) +
					( cfg.uSign > 0 ? pz : - pz ) * ( cfg.u === 2 ? 1 : 0 ) ) / cfg.uSpan + 0.5;
				const vCoord = ( ( cfg.vSign > 0 ? px : - px ) * ( cfg.v === 0 ? 1 : 0 ) +
					( cfg.vSign > 0 ? py : - py ) * ( cfg.v === 1 ? 1 : 0 ) +
					( cfg.vSign > 0 ? pz : - pz ) * ( cfg.v === 2 ? 1 : 0 ) ) / cfg.vSpan + 0.5;

				const uo = vWrite * 2;
				uvs[ uo ] = Math.max( 0, Math.min( 1, uCoord ) );
				uvs[ uo + 1 ] = Math.max( 0, Math.min( 1, vCoord ) );

				vWrite ++;

			}

		}

		for ( let iy = 0; iy < ticks - 1; iy ++ ) {

			for ( let ix = 0; ix < ticks - 1; ix ++ ) {

				const a = baseVert + iy * ticks + ix;
				const b = a + 1;
				const c = a + ticks;
				const dIdx = c + 1;

				indices[ iWrite ++ ] = a;
				indices[ iWrite ++ ] = b;
				indices[ iWrite ++ ] = dIdx;

				indices[ iWrite ++ ] = a;
				indices[ iWrite ++ ] = dIdx;
				indices[ iWrite ++ ] = c;

			}

		}

	}

	return _buildGeometry( positions, indices, normals, uvs );

}

// ---------------------------------------------------------------------------
// 3. Volume-Preserving Taubin (1995) Smoothing Modifier
// ---------------------------------------------------------------------------

/**
 * Pure-JS Taubin (1995) non-shrinking `(lambda, mu)` Laplacian smoothing (matches `modeling.rs`).
 *
 * @private
 * @param {Float32Array} positions - Vertex positions (`vCount * 3`).
 * @param {Uint32Array} indices - Triangle indices (`fCount * 3`).
 * @param {number} iterations - Smoothing cycle count.
 * @param {number} lambda - Positive shrinking weight.
 * @param {number} mu - Negative inflating weight.
 * @param {boolean} preserveBoundary - Keep open boundary vertices fixed.
 * @return {Float32Array} Smoothed vertex positions.
 */
function _taubinSmoothJS( positions, indices, iterations, lambda, mu, preserveBoundary ) {

	const vCount = ( positions.length / 3 ) | 0;
	const fCount = ( indices.length / 3 ) | 0;
	const out = new Float32Array( positions );
	if ( vCount === 0 || fCount === 0 || iterations <= 0 ) return out;

	const edgeMap = new Map();
	const edgeU = [];
	const edgeV = [];
	const edgeCnt = [];

	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const a = indices[ b ];
		const v1 = indices[ b + 1 ];
		const c = indices[ b + 2 ];
		const pairs = [[ a, v1 ], [ v1, c ], [ c, a ]];

		for ( let k = 0; k < 3; k ++ ) {

			const u = pairs[ k ][ 0 ];
			const v = pairs[ k ][ 1 ];
			if ( u === v || u >= vCount || v >= vCount ) continue;
			const key = _undirectedEdgeKey( u, v );
			let eid = edgeMap.get( key );

			if ( eid === undefined ) {

				eid = edgeU.length;
				edgeMap.set( key, eid );
				edgeU.push( u < v ? u : v );
				edgeV.push( u < v ? v : u );
				edgeCnt.push( 1 );

			} else {

				edgeCnt[ eid ] ++;

			}

		}

	}

	const degree = new Uint32Array( vCount );
	const isBoundary = new Uint8Array( vCount );

	for ( let e = 0; e < edgeU.length; e ++ ) {

		const u = edgeU[ e ];
		const v = edgeV[ e ];
		degree[ u ] ++;
		degree[ v ] ++;

		if ( preserveBoundary && edgeCnt[ e ] === 1 ) {

			isBoundary[ u ] = 1;
			isBoundary[ v ] = 1;

		}

	}

	const offsets = new Uint32Array( vCount + 1 );

	for ( let i = 0; i < vCount; i ++ ) {

		offsets[ i + 1 ] = offsets[ i ] + degree[ i ];

	}

	const neighbors = new Uint32Array( offsets[ vCount ] );
	const cursor = new Uint32Array( offsets.subarray( 0, vCount ) );

	for ( let e = 0; e < edgeU.length; e ++ ) {

		const u = edgeU[ e ];
		const v = edgeV[ e ];
		neighbors[ cursor[ u ] ++ ] = v;
		neighbors[ cursor[ v ] ++ ] = u;

	}

	const bufA = new Float64Array( vCount * 3 );
	const bufB = new Float64Array( vCount * 3 );

	for ( let i = 0; i < vCount * 3; i ++ ) bufA[ i ] = positions[ i ];

	function applyPass( src, dst, factor ) {

		for ( let i = 0; i < vCount; i ++ ) {

			const o = i * 3;
			const start = offsets[ i ];
			const end = offsets[ i + 1 ];
			const deg = end - start;

			if ( isBoundary[ i ] || deg === 0 ) {

				dst[ o ] = src[ o ];
				dst[ o + 1 ] = src[ o + 1 ];
				dst[ o + 2 ] = src[ o + 2 ];
				continue;

			}

			let sx = 0;
			let sy = 0;
			let sz = 0;

			for ( let k = start; k < end; k ++ ) {

				const no = neighbors[ k ] * 3;
				sx += src[ no ];
				sy += src[ no + 1 ];
				sz += src[ no + 2 ];

			}

			const invDeg = 1.0 / deg;
			dst[ o ] = src[ o ] + factor * ( sx * invDeg - src[ o ] );
			dst[ o + 1 ] = src[ o + 1 ] + factor * ( sy * invDeg - src[ o + 1 ] );
			dst[ o + 2 ] = src[ o + 2 ] + factor * ( sz * invDeg - src[ o + 2 ] );

		}

	}

	for ( let it = 0; it < iterations; it ++ ) {

		applyPass( bufA, bufB, lambda );

		if ( mu !== 0 ) {

			applyPass( bufB, bufA, mu );

		} else {

			bufA.set( bufB );

		}

	}

	for ( let i = 0; i < vCount * 3; i ++ ) out[ i ] = bufA[ i ];
	return out;

}

/**
 * Volume-preserving Taubin (1995) `(lambda, mu)` Laplacian smoothing modifier.
 *
 * Alternates positive shrinking (`lambda`, default `0.5`) and negative inflating
 * (`mu`, default `-0.53`) passes so meshes become organic and smooth with virtually
 * zero volume loss.
 *
 * @param {BufferGeometry} geometry - Input mesh geometry (not mutated).
 * @param {Object} [options={}] - Smoothing configuration.
 * @param {number} [options.iterations=4] - Number of `(lambda, mu)` fairing cycles.
 * @param {number} [options.lambda=0.5] - Positive smoothing factor.
 * @param {number} [options.mu=-0.53] - Negative inflation factor (`0` for standard shrinking Laplacian).
 * @param {boolean} [options.preserveBoundary=true] - Pin open boundary vertices cleanly.
 * @param {number} [options.weldTolerance=1e-5] - Spatial vertex weld tolerance before fairing.
 * @return {BufferGeometry} Smoothed geometry with recomputed smooth normals and bounds.
 */
export function smoothMesh( geometry, options = {} ) {

	const opts = options || {};
	const iterations = Math.max( 0, Math.floor( opts.iterations !== undefined ? opts.iterations : 4 ) );
	const lambda = opts.lambda !== undefined ? opts.lambda : 0.5;
	const mu = opts.mu !== undefined ? opts.mu : - 0.53;
	const preserveBoundary = opts.preserveBoundary !== undefined ? Boolean( opts.preserveBoundary ) : true;
	const weldTolerance = opts.weldTolerance !== undefined ? opts.weldTolerance : 1e-5;

	const welded = _weldGeometry( geometry, weldTolerance );
	if ( welded.positions.length === 0 || welded.indices.length === 0 || iterations === 0 ) {

		return _buildGeometry( welded.positions, welded.indices, null, welded.uvs );

	}

	let smoothedPos = null;

	if ( preserveBoundary && _wasmBridge && typeof _wasmBridge.smoothTaubinMesh === 'function' ) {

		const posCopy = new Float32Array( welded.positions );
		const res = _wasmBridge.smoothTaubinMesh( posCopy, welded.indices, iterations, lambda, mu );

		if ( res instanceof Float32Array && res.length === welded.positions.length ) {

			smoothedPos = res;

		} else if ( res === true ) {

			smoothedPos = posCopy;

		}

	}

	if ( ! smoothedPos ) {

		smoothedPos = _taubinSmoothJS( welded.positions, welded.indices, iterations, lambda, mu, preserveBoundary );

	}

	return _buildGeometry( smoothedPos, welded.indices, null, welded.uvs );

}

// ---------------------------------------------------------------------------
// 4. Solidify Modifier
// ---------------------------------------------------------------------------

/**
 * Blender-style Solidify modifier: thickens open surface shells (bowls, capes, leaves,
 * canopies) into watertight double-sided solid walls with clean manifold rim quads.
 *
 * @param {BufferGeometry} geometry - Input surface geometry (not mutated).
 * @param {Object} [options={}] - Solidify configuration.
 * @param {number} [options.thickness=0.05] - Wall thickness along vertex normals.
 * @param {number} [options.offset=0] - Thickness centering in `[-1, 1]` (`0` = centered, `-1` = inward, `+1` = outward).
 * @param {boolean} [options.rim=true] - Generate watertight rim quads along open boundaries.
 * @param {number} [options.weldTolerance=1e-5] - Spatial vertex weld tolerance before extrusion.
 * @return {BufferGeometry} Solidified geometry with smooth normals and bounds.
 */
export function solidifyMesh( geometry, options = {} ) {

	const opts = options || {};
	const thickness = opts.thickness !== undefined ? opts.thickness : 0.05;
	const offset = opts.offset !== undefined ? opts.offset : 0;
	const rim = opts.rim !== undefined ? Boolean( opts.rim ) : true;
	const weldTolerance = opts.weldTolerance !== undefined ? opts.weldTolerance : 1e-5;

	const welded = _weldGeometry( geometry, weldTolerance );
	const srcPos = welded.positions;
	const srcIdx = welded.indices;
	const srcUV = welded.uvs;
	const vCount = ( srcPos.length / 3 ) | 0;
	const fCount = ( srcIdx.length / 3 ) | 0;

	if ( vCount === 0 || fCount === 0 || Math.abs( thickness ) <= 1e-9 ) {

		return _buildGeometry( srcPos, srcIdx, null, srcUV );

	}

	const normals = _computeSmoothNormals( srcPos, srcIdx );

	let outerShift = thickness * ( 1.0 + offset ) * 0.5;
	let innerShift = - thickness * ( 1.0 - offset ) * 0.5;

	// Ensure outer shell always sits above inner shell along normal direction for outward winding
	if ( outerShift < innerShift ) {

		const tmp = outerShift;
		outerShift = innerShift;
		innerShift = tmp;

	}

	const outPos = new Float32Array( vCount * 2 * 3 );
	const outUV = srcUV ? new Float32Array( vCount * 2 * 2 ) : null;

	for ( let i = 0; i < vCount; i ++ ) {

		const o = i * 3;
		const px = srcPos[ o ];
		const py = srcPos[ o + 1 ];
		const pz = srcPos[ o + 2 ];
		const nx = normals[ o ];
		const ny = normals[ o + 1 ];
		const nz = normals[ o + 2 ];

		// Outer shell [0 .. vCount - 1]
		outPos[ o ] = px + nx * outerShift;
		outPos[ o + 1 ] = py + ny * outerShift;
		outPos[ o + 2 ] = pz + nz * outerShift;

		// Inner shell [vCount .. 2 * vCount - 1]
		const io = ( vCount + i ) * 3;
		outPos[ io ] = px + nx * innerShift;
		outPos[ io + 1 ] = py + ny * innerShift;
		outPos[ io + 2 ] = pz + nz * innerShift;

		if ( outUV ) {

			const u = srcUV[ i * 2 ];
			const v = srcUV[ i * 2 + 1 ];
			outUV[ i * 2 ] = u;
			outUV[ i * 2 + 1 ] = v;
			outUV[ ( vCount + i ) * 2 ] = u;
			outUV[ ( vCount + i ) * 2 + 1 ] = v;

		}

	}

	const outIdx = [];

	// Outer shell faces (original winding) + inner shell faces (reversed winding)
	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const a = srcIdx[ b ];
		const v1 = srcIdx[ b + 1 ];
		const c = srcIdx[ b + 2 ];

		outIdx.push( a, v1, c );
		outIdx.push( a + vCount, c + vCount, v1 + vCount );

	}

	// Rim quads along every open boundary half-edge (u -> v without twin v -> u)
	if ( rim ) {

		const directedSet = new Set();

		for ( let t = 0; t < fCount; t ++ ) {

			const b = t * 3;
			const a = srcIdx[ b ];
			const v1 = srcIdx[ b + 1 ];
			const c = srcIdx[ b + 2 ];
			directedSet.add( _directedEdgeKey( a, v1 ) );
			directedSet.add( _directedEdgeKey( v1, c ) );
			directedSet.add( _directedEdgeKey( c, a ) );

		}

		for ( let t = 0; t < fCount; t ++ ) {

			const b = t * 3;
			const verts = [ srcIdx[ b ], srcIdx[ b + 1 ], srcIdx[ b + 2 ] ];

			for ( let k = 0; k < 3; k ++ ) {

				const u = verts[ k ];
				const v = verts[ ( k + 1 ) % 3 ];

				if ( ! directedSet.has( _directedEdgeKey( v, u ) ) ) {

					const uIn = u + vCount;
					const vIn = v + vCount;
					// Outward-facing watertight rim quad connecting outer (v -> u) to inner (uIn -> vIn)
					outIdx.push( v, u, uIn, v, uIn, vIn );

				}

			}

		}

	}

	return _buildGeometry( outPos, new Uint32Array( outIdx ), null, outUV );

}

// ---------------------------------------------------------------------------
// 5. Procedural 3D fBm / Custom Function Displace Modifier
// ---------------------------------------------------------------------------

/**
 * Quintic C2 Hermite fade curve.
 *
 * @private
 * @param {number} t - Fractional coordinate in `[0, 1]`.
 * @return {number} Smoothed factor in `[0, 1]`.
 */
function _quintic( t ) {

	return t * t * t * ( t * ( t * 6.0 - 15.0 ) + 10.0 );

}

/**
 * Deterministic 3D integer lattice hash matching `modeling.rs::hash_lattice_3d` bit-for-bit.
 *
 * @private
 * @param {number} ix - Lattice X.
 * @param {number} iy - Lattice Y.
 * @param {number} iz - Lattice Z.
 * @param {number} seed - Unsigned 32-bit seed.
 * @return {number} Pseudo-random scalar in `[0, 1]`.
 */
function _hashLattice3D( ix, iy, iz, seed ) {

	let h = (
		Math.imul( ix | 0, 374761393 ) +
		Math.imul( iy | 0, 668265263 ) +
		Math.imul( iz | 0, 1597334677 ) +
		Math.imul( seed >>> 0, 1442695041 )
	) >>> 0;
	h = Math.imul( ( h ^ ( h >>> 13 ) ) >>> 0, 1274126177 ) >>> 0;
	return ( ( h ^ ( h >>> 16 ) ) >>> 0 ) / 4294967295.0;

}

/**
 * Deterministic 3D quintic value noise in `[0, 1]` matching `modeling.rs::value_noise_3d`.
 *
 * @private
 * @param {number} x - X coordinate.
 * @param {number} y - Y coordinate.
 * @param {number} z - Z coordinate.
 * @param {number} seed - Unsigned 32-bit seed.
 * @return {number} Smooth noise value in `[0, 1]`.
 */
function _valueNoise3D( x, y, z, seed ) {

	const ix = Math.floor( x ) | 0;
	const iy = Math.floor( y ) | 0;
	const iz = Math.floor( z ) | 0;
	const fx = x - ix;
	const fy = y - iy;
	const fz = z - iz;

	const u = _quintic( fx );
	const v = _quintic( fy );
	const w = _quintic( fz );

	const ix1 = ( ix + 1 ) | 0;
	const iy1 = ( iy + 1 ) | 0;
	const iz1 = ( iz + 1 ) | 0;

	const n000 = _hashLattice3D( ix, iy, iz, seed );
	const n100 = _hashLattice3D( ix1, iy, iz, seed );
	const n010 = _hashLattice3D( ix, iy1, iz, seed );
	const n110 = _hashLattice3D( ix1, iy1, iz, seed );
	const n001 = _hashLattice3D( ix, iy, iz1, seed );
	const n101 = _hashLattice3D( ix1, iy, iz1, seed );
	const n011 = _hashLattice3D( ix, iy1, iz1, seed );
	const n111 = _hashLattice3D( ix1, iy1, iz1, seed );

	const nx00 = n000 + ( n100 - n000 ) * u;
	const nx10 = n010 + ( n110 - n010 ) * u;
	const nx01 = n001 + ( n101 - n001 ) * u;
	const nx11 = n011 + ( n111 - n011 ) * u;

	const nxy0 = nx00 + ( nx10 - nx00 ) * v;
	const nxy1 = nx01 + ( nx11 - nx01 ) * v;

	return nxy0 + ( nxy1 - nxy0 ) * w;

}

/**
 * Deterministic 3D fBm value noise in `[0, 1]` matching `modeling.rs::fbm_3d`.
 *
 * @private
 * @param {number} x - X coordinate.
 * @param {number} y - Y coordinate.
 * @param {number} z - Z coordinate.
 * @param {number} octaves - Octave count.
 * @param {number} frequency - Base frequency.
 * @param {number} baseSeed - Unsigned 32-bit seed.
 * @return {number} fBm value in `[0, 1]`.
 */
function _fbm3D( x, y, z, octaves, frequency, baseSeed ) {

	let freq = frequency;
	let amp = 1.0;
	let sum = 0.0;
	let norm = 0.0;

	for ( let o = 0; o < octaves; o ++ ) {

		const s = ( baseSeed + Math.imul( o, 1013904223 ) ) >>> 0;
		sum += _valueNoise3D( x * freq, y * freq, z * freq, s ) * amp;
		norm += amp;
		freq *= 2.0;
		amp *= 0.5;

	}

	return norm > 0.0 ? sum / norm : 0.5;

}

/**
 * Procedural 3D fBm or custom height-function displacement modifier along vertex normals.
 *
 * @param {BufferGeometry} geometry - Input mesh geometry (not mutated).
 * @param {Object} [options={}] - Displacement configuration.
 * @param {number} [options.strength=0.1] - Displacement amplitude along vertex normals.
 * @param {number} [options.frequency=1.5] - Base 3D fBm noise frequency.
 * @param {number} [options.octaves=4] - Number of fBm octaves (`1..16`).
 * @param {number} [options.seed=42] - Deterministic integer seed.
 * @param {?Function} [options.heightFn=null] - Optional custom `( x, y, z, nx, ny, nz, index ) => number` height callback.
 * @return {BufferGeometry} Displaced geometry with recomputed vertex normals and bounds.
 */
export function displaceMesh( geometry, options = {} ) {

	const opts = options || {};
	const strength = opts.strength !== undefined ? opts.strength : 0.1;
	const frequency = opts.frequency !== undefined ? opts.frequency : 1.5;
	const octaves = Math.max( 1, Math.min( 16, Math.floor( opts.octaves !== undefined ? opts.octaves : 4 ) ) );
	const seed = ( opts.seed !== undefined ? opts.seed : 42 ) >>> 0;
	const heightFn = typeof opts.heightFn === 'function' ? opts.heightFn : null;

	const cloned = geometry.clone();
	const posAttr = cloned.attributes.position;
	if ( ! posAttr || posAttr.count === 0 ) {

		cloned.computeBoundingBox();
		cloned.computeBoundingSphere();
		return cloned;

	}

	if ( ! cloned.attributes.normal ) {

		cloned.computeVertexNormals();

	}

	const normAttr = cloned.attributes.normal;
	const vCount = posAttr.count;

	if ( strength === 0 || ! Number.isFinite( strength ) ) {

		cloned.computeBoundingBox();
		cloned.computeBoundingSphere();
		return cloned;

	}

	const posArr = new Float32Array( vCount * 3 );
	const normArr = new Float32Array( vCount * 3 );

	for ( let i = 0; i < vCount; i ++ ) {

		const o = i * 3;
		posArr[ o ] = posAttr.getX( i );
		posArr[ o + 1 ] = posAttr.getY( i );
		posArr[ o + 2 ] = posAttr.getZ( i );
		normArr[ o ] = normAttr.getX( i );
		normArr[ o + 1 ] = normAttr.getY( i );
		normArr[ o + 2 ] = normAttr.getZ( i );

	}

	if ( heightFn ) {

		for ( let i = 0; i < vCount; i ++ ) {

			const o = i * 3;
			const px = posArr[ o ];
			const py = posArr[ o + 1 ];
			const pz = posArr[ o + 2 ];
			const nx = normArr[ o ];
			const ny = normArr[ o + 1 ];
			const nz = normArr[ o + 2 ];
			const rawH = heightFn( px, py, pz, nx, ny, nz, i );
			const d = ( Number.isFinite( rawH ) ? rawH : 0 ) * strength;

			posArr[ o ] = px + nx * d;
			posArr[ o + 1 ] = py + ny * d;
			posArr[ o + 2 ] = pz + nz * d;

		}

	} else {

		let displaced = null;

		if ( _wasmBridge && typeof _wasmBridge.displaceMeshFbm === 'function' ) {

			const copy = new Float32Array( posArr );
			const res = _wasmBridge.displaceMeshFbm( copy, normArr, strength, frequency, octaves, seed );
			if ( res instanceof Float32Array && res.length === posArr.length ) displaced = res;
			else if ( res === true ) displaced = copy;

		}

		if ( displaced ) {

			posArr.set( displaced );

		} else {

			for ( let i = 0; i < vCount; i ++ ) {

				const o = i * 3;
				const px = posArr[ o ];
				const py = posArr[ o + 1 ];
				const pz = posArr[ o + 2 ];
				const signedH = _fbm3D( px, py, pz, octaves, frequency, seed ) * 2.0 - 1.0;
				const d = signedH * strength;

				posArr[ o ] = px + normArr[ o ] * d;
				posArr[ o + 1 ] = py + normArr[ o + 1 ] * d;
				posArr[ o + 2 ] = pz + normArr[ o + 2 ] * d;

			}

		}

	}

	cloned.setAttribute( 'position', new Float32BufferAttribute( posArr, 3 ) );
	cloned.computeVertexNormals();

	// Sanitize any unreferenced / degenerate-pole normals (e.g. SphereGeometry poles)
	const outNorm = cloned.attributes.normal;

	for ( let i = 0; i < vCount; i ++ ) {

		const nx = outNorm.getX( i );
		const ny = outNorm.getY( i );
		const nz = outNorm.getZ( i );

		if ( nx * nx + ny * ny + nz * nz < 1e-12 ) {

			const o = i * 3;
			const ox = normArr[ o ];
			const oy = normArr[ o + 1 ];
			const oz = normArr[ o + 2 ];
			const ol = Math.hypot( ox, oy, oz );

			if ( ol > 1e-6 ) {

				outNorm.setXYZ( i, ox / ol, oy / ol, oz / ol );

			} else {

				outNorm.setXYZ( i, 0, 1, 0 );

			}

		}

	}

	cloned.computeBoundingBox();
	cloned.computeBoundingSphere();
	return cloned;

}

// ---------------------------------------------------------------------------
// 6. Non-Destructive Blender-Style ModifierStack
// ---------------------------------------------------------------------------

/**
 * Non-destructive Blender-style Geometry Modifier Stack.
 *
 * Keeps an immutable cloned snapshot of `baseGeometry`, allows chaining, toggling,
 * reordering, updating, and removing modifiers, and evaluates cleanly without leaking
 * intermediate GPU geometry buffers.
 */
export class ModifierStack {

	/**
	 * Creates a new non-destructive modifier stack over `baseGeometry`.
	 *
	 * @param {BufferGeometry} baseGeometry - Source geometry (cloned internally; never mutated).
	 */
	constructor( baseGeometry ) {

		this._baseGeometry = baseGeometry ? baseGeometry.clone() : new BufferGeometry();
		this.modifiers = [];
		this._nextId = 1;

	}

	/**
	 * Internal helper that appends a modifier entry to the stack.
	 *
	 * @private
	 * @param {string} type - Modifier type identifier.
	 * @param {Function} fn - Pure `( geometry, options ) => BufferGeometry` evaluator.
	 * @param {Object} [options={}] - Modifier parameters.
	 * @param {string} [name] - Optional unique modifier name.
	 * @return {ModifierStack} This stack for chaining.
	 */
	_add( type, fn, options = {}, name = '' ) {

		const id = this._nextId ++;
		const resolvedName = name || `${ type }_${ id }`;
		this.modifiers.push( {
			id,
			name: resolvedName,
			type,
			enabled: true,
			options: { ...options },
			fn
		} );
		return this;

	}

	/**
	 * Resolves a modifier index by numeric index or modifier name.
	 *
	 * @private
	 * @param {number|string} indexOrName - Zero-based index or modifier name.
	 * @return {number} Resolved index, or `-1` if not found.
	 */
	_resolveIndex( indexOrName ) {

		if ( typeof indexOrName === 'number' ) {

			return ( indexOrName >= 0 && indexOrName < this.modifiers.length ) ? indexOrName : - 1;

		}

		for ( let i = 0; i < this.modifiers.length; i ++ ) {

			if ( this.modifiers[ i ].name === indexOrName ) return i;

		}

		return - 1;

	}

	/**
	 * Replaces the base geometry non-destructively (clones input).
	 *
	 * @param {BufferGeometry} geometry - New base geometry.
	 * @return {ModifierStack} This stack for chaining.
	 */
	setBaseGeometry( geometry ) {

		if ( this._baseGeometry ) this._baseGeometry.dispose();
		this._baseGeometry = geometry ? geometry.clone() : new BufferGeometry();
		return this;

	}

	/**
	 * Appends an Edge Bevel modifier to the stack.
	 *
	 * @param {Object} [options={}] - Options passed to {@link bevelMesh}.
	 * @param {string} [name] - Optional modifier name.
	 * @return {ModifierStack} This stack for chaining.
	 */
	addBevel( options = {}, name = '' ) {

		return this._add( 'bevel', bevelMesh, options, name );

	}

	/**
	 * Appends a Subdivision Surface modifier to the stack.
	 *
	 * @param {Object} [options={}] - Options passed to {@link subdivideMesh}.
	 * @param {string} [name] - Optional modifier name.
	 * @return {ModifierStack} This stack for chaining.
	 */
	addSubdivide( options = {}, name = '' ) {

		return this._add( 'subdivide', subdivideMesh, options, name );

	}

	/**
	 * Appends a volume-preserving Taubin Smooth modifier to the stack.
	 *
	 * @param {Object} [options={}] - Options passed to {@link smoothMesh}.
	 * @param {string} [name] - Optional modifier name.
	 * @return {ModifierStack} This stack for chaining.
	 */
	addSmooth( options = {}, name = '' ) {

		return this._add( 'smooth', smoothMesh, options, name );

	}

	/**
	 * Appends a procedural fBm / custom Displace modifier to the stack.
	 *
	 * @param {Object} [options={}] - Options passed to {@link displaceMesh}.
	 * @param {string} [name] - Optional modifier name.
	 * @return {ModifierStack} This stack for chaining.
	 */
	addDisplace( options = {}, name = '' ) {

		return this._add( 'displace', displaceMesh, options, name );

	}

	/**
	 * Appends a Solidify shell extrusion modifier to the stack.
	 *
	 * @param {Object} [options={}] - Options passed to {@link solidifyMesh}.
	 * @param {string} [name] - Optional modifier name.
	 * @return {ModifierStack} This stack for chaining.
	 */
	addSolidify( options = {}, name = '' ) {

		return this._add( 'solidify', solidifyMesh, options, name );

	}

	/**
	 * Appends a custom modifier function `( geometry, options ) => BufferGeometry`.
	 *
	 * @param {Function} fn - Pure modifier function.
	 * @param {Object} [options={}] - Options forwarded to `fn`.
	 * @param {string} [name] - Optional modifier name.
	 * @return {ModifierStack} This stack for chaining.
	 */
	addCustom( fn, options = {}, name = '' ) {

		if ( typeof fn !== 'function' ) {

			throw new TypeError( 'ModifierStack.addCustom: modifier fn must be a function.' );

		}

		return this._add( 'custom', fn, options, name );

	}

	/**
	 * Returns the modifier descriptor at `indexOrName`, or `null` if missing.
	 *
	 * @param {number|string} indexOrName - Zero-based index or modifier name.
	 * @return {?Object} Modifier entry or `null`.
	 */
	getModifier( indexOrName ) {

		const idx = this._resolveIndex( indexOrName );
		return idx >= 0 ? this.modifiers[ idx ] : null;

	}

	/**
	 * Enables or disables a modifier non-destructively.
	 *
	 * @param {number|string} indexOrName - Zero-based index or modifier name.
	 * @param {boolean} enabled - Desired enabled state.
	 * @return {ModifierStack} This stack for chaining.
	 */
	setEnabled( indexOrName, enabled ) {

		const idx = this._resolveIndex( indexOrName );
		if ( idx >= 0 ) this.modifiers[ idx ].enabled = Boolean( enabled );
		return this;

	}

	/**
	 * Toggles the enabled state of a modifier.
	 *
	 * @param {number|string} indexOrName - Zero-based index or modifier name.
	 * @return {ModifierStack} This stack for chaining.
	 */
	toggle( indexOrName ) {

		const idx = this._resolveIndex( indexOrName );
		if ( idx >= 0 ) this.modifiers[ idx ].enabled = ! this.modifiers[ idx ].enabled;
		return this;

	}

	/**
	 * Shallow-merges updated parameters into an existing modifier's options.
	 *
	 * @param {number|string} indexOrName - Zero-based index or modifier name.
	 * @param {Object} optionsPatch - Partial options to merge.
	 * @return {ModifierStack} This stack for chaining.
	 */
	updateModifier( indexOrName, optionsPatch ) {

		const idx = this._resolveIndex( indexOrName );
		if ( idx >= 0 && optionsPatch ) {

			this.modifiers[ idx ].options = { ...this.modifiers[ idx ].options, ...optionsPatch };

		}

		return this;

	}

	/**
	 * Removes a modifier from the stack.
	 *
	 * @param {number|string} indexOrName - Zero-based index or modifier name.
	 * @return {ModifierStack} This stack for chaining.
	 */
	removeModifier( indexOrName ) {

		const idx = this._resolveIndex( indexOrName );
		if ( idx >= 0 ) this.modifiers.splice( idx, 1 );
		return this;

	}

	/**
	 * Moves a modifier from `fromIndex` to `toIndex`.
	 *
	 * @param {number} fromIndex - Current index.
	 * @param {number} toIndex - Destination index.
	 * @return {ModifierStack} This stack for chaining.
	 */
	moveModifier( fromIndex, toIndex ) {

		const len = this.modifiers.length;
		if ( fromIndex < 0 || fromIndex >= len || toIndex < 0 || toIndex >= len || fromIndex === toIndex ) {

			return this;

		}

		const [ item ] = this.modifiers.splice( fromIndex, 1 );
		this.modifiers.splice( toIndex, 0, item );
		return this;

	}

	/**
	 * Clears all modifiers from the stack while keeping the base geometry intact.
	 *
	 * @return {ModifierStack} This stack for chaining.
	 */
	clearModifiers() {

		this.modifiers.length = 0;
		return this;

	}

	/**
	 * Evaluates all enabled modifiers sequentially from the base geometry and returns
	 * the resulting `BufferGeometry` (owned by caller; intermediate geometries are disposed).
	 *
	 * @return {BufferGeometry} Freshly evaluated geometry.
	 */
	evaluate() {

		let current = this._baseGeometry.clone();

		for ( let i = 0; i < this.modifiers.length; i ++ ) {

			const mod = this.modifiers[ i ];
			if ( ! mod.enabled ) continue;

			const next = mod.fn( current, mod.options );

			if ( next && next !== current ) {

				current.dispose();
				current = next;

			}

		}

		if ( ! current.boundingBox ) current.computeBoundingBox();
		if ( ! current.boundingSphere ) current.computeBoundingSphere();
		return current;

	}

	/**
	 * Evaluates the stack and assigns the resulting geometry to a Three.js `Mesh`,
	 * disposing the mesh's previous geometry when `disposePrevious` is true.
	 *
	 * @param {Object} mesh - Target mesh with `.geometry`.
	 * @param {boolean} [disposePrevious=true] - Whether to dispose `mesh.geometry` before replacing.
	 * @return {BufferGeometry} The newly assigned geometry.
	 */
	applyTo( mesh, disposePrevious = true ) {

		const next = this.evaluate();

		if ( mesh ) {

			if ( disposePrevious && mesh.geometry && typeof mesh.geometry.dispose === 'function' ) {

				mesh.geometry.dispose();

			}

			mesh.geometry = next;

		}

		return next;

	}

	/**
	 * Deep-clones this modifier stack (base geometry, modifier order, enabled states, and options).
	 *
	 * @return {ModifierStack} Independent cloned stack.
	 */
	clone() {

		const copy = new ModifierStack( this._baseGeometry );
		copy._nextId = this._nextId;

		for ( let i = 0; i < this.modifiers.length; i ++ ) {

			const m = this.modifiers[ i ];
			copy.modifiers.push( {
				id: m.id,
				name: m.name,
				type: m.type,
				enabled: m.enabled,
				options: { ...m.options },
				fn: m.fn
			} );

		}

		return copy;

	}

	/**
	 * Releases internal owned base geometry and clears modifiers.
	 */
	dispose() {

		if ( this._baseGeometry ) {

			this._baseGeometry.dispose();
			this._baseGeometry = null;

		}

		this.modifiers.length = 0;

	}

}
