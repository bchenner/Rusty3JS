/**
 * Blender-style non-destructive 3D Geometry Modifiers for Rusty3JS with optional
 * WASM kernels (Schrimp, `smp/modeling.smp`) and JavaScript versions that give the same.
 *
 * The modifiers join vertices at the same place, so that split primitives such as `BoxGeometry` stay closed. Where the
 * texture has a seam there, the result has a vertex for each side of it, with the same position and normal. The same goes
 * for vertex colors and more texture coordinates (`uv1` to `uv3`). Triangles with the same material become one group.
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
	BufferAttribute,
	BufferGeometry,
	Float32BufferAttribute,
	Triangle,
	Vector3
} from 'three';
import {
	wasmDisplaceMeshFbm,
	wasmRecomputeSmoothNormals,
	wasmSmoothTaubinMesh,
	wasmSubdivideMesh
} from '../wasm/RustyWasmCore.js';
import { groupHalfEdges, NO_EDGE } from '../wasm/RustyTopology.js';
import { averageGroups, getPoints, groupPoints } from '../wasm/RustyWeld.js';
import { applyCorners, numberCorners, readCorners, takeCorners } from './CornerData.js';

const _DEFAULT_MODELING_WASM_BRIDGE = Object.freeze( {
	subdivideMesh: wasmSubdivideMesh,
	smoothTaubinMesh: wasmSmoothTaubinMesh,
	displaceMeshFbm: wasmDisplaceMeshFbm,
	recomputeSmoothNormals: wasmRecomputeSmoothNormals
} );

const TWO_PI = Math.PI * 2.0;
const EDGE_KEY_STRIDE = 16777216; // 2^24 (exact integer keys up to 16.7M vertices in f64)
const UV_TOLERANCE = 1e-5; // texture coordinates that are closer count as one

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
 * - `subdivideMesh( positions, indices, levels, quads, texture ) => ?{ positions, normals, uvs, indices }`, see
 *   `wasmSubdivideMesh()` in `RustyWasmCore.js`
 * - `smoothTaubinMesh( positions, indices, iterations, lambda, mu, preserveBoundary ) => ?(Float32Array|boolean)`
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
 * (`memory`, `wasm_alloc`, `wasm_dealloc`, `subdivide`, `smooth_taubin`, `displace_fbm`, `smooth_normals`).
 *
 * @param {Object|Function} exportsOrGetter - WASM exports object or `() => ?exports` getter.
 * @return {Object} Bridge object compatible with {@link setModelingWasmBridge}.
 */
export function createModelingWasmBridge( exportsOrGetter ) {

	const getExp = typeof exportsOrGetter === 'function' ? exportsOrGetter : () => exportsOrGetter;

	return {

		subdivideMesh: ( positions, indices, levels, quads, texture ) => wasmSubdivideMesh( positions, indices, levels, quads, texture, getExp() ),
		smoothTaubinMesh: ( positions, indices, iterations, lambda, mu, preserveBoundary ) => wasmSmoothTaubinMesh( positions, indices, iterations, lambda, mu, preserveBoundary, getExp() ),
		displaceMeshFbm: ( positions, normals, strength, frequency, octaves, seed ) => wasmDisplaceMeshFbm( positions, normals, strength, frequency, octaves, seed, getExp() ),
		recomputeSmoothNormals: ( positions, indices ) => wasmRecomputeSmoothNormals( positions, indices, getExp() )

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
 * Computes area-weighted smooth vertex normals from flat position and index buffers.
 * Uses the WASM bridge when registered, and else JavaScript, which gives the same.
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
 * Texture coordinates of a welded mesh. Where the texture has a seam, more than one of them belongs to the same point:
 * then `corners` has the coordinate of each corner of the faces, and `points` the point of each coordinate. Without
 * seams both are `null`, and there is one coordinate for each point.
 *
 * @private
 * @typedef {{ uvs: Float32Array, corners: ?Uint32Array, points: ?Uint32Array }} Texture
 */

/**
 * Welds coincident vertices by spatial quantization so split-normal Three.js primitives
 * (like `BoxGeometry` or `CylinderGeometry`) form clean watertight topological meshes.
 *
 * @private
 * @param {BufferGeometry} geometry - Source geometry.
 * @param {number} [tolerance=1e-5] - Spatial welding tolerance (`<= 0` disables welding).
 * @return {{ positions: Float32Array, indices: Uint32Array, texture: ?Texture, paint: ?CornerData }} Welded buffers. The
 * paint has the vertex colors, materials and further texture coordinates of the corners.
 */
function _weldGeometry( geometry, tolerance = 1e-5 ) {

	const posAttr = geometry && geometry.attributes ? geometry.attributes.position : null;
	if ( ! posAttr || posAttr.count === 0 ) {

		return { positions: new Float32Array( 0 ), indices: new Uint32Array( 0 ), texture: null, paint: null };

	}

	const points = getPoints( posAttr );
	const { groups, count } = tolerance > 0 ? groupPoints( points, 1.0 / tolerance, 0.1337 ) : { groups: null, count: posAttr.count };
	const positions = groups !== null ? averageGroups( points, 3, groups, count ) : new Float32Array( points );

	const index = geometry.index ? geometry.index.array : null;
	const cornerCount = index !== null ? geometry.index.count : posAttr.count;
	const indices = new Uint32Array( cornerCount );
	const vertices = new Uint32Array( cornerCount ); // of the source
	const sources = new Uint32Array( cornerCount ); // the corners of the source
	let size = 0;

	for ( let c = 0; c + 2 < cornerCount; c += 3 ) {

		const a = index !== null ? index[ c ] : c;
		const b = index !== null ? index[ c + 1 ] : c + 1;
		const d = index !== null ? index[ c + 2 ] : c + 2;
		const ga = groups !== null ? groups[ a ] : a;
		const gb = groups !== null ? groups[ b ] : b;
		const gd = groups !== null ? groups[ d ] : d;
		if ( ga === gb || gb === gd || gd === ga ) continue;

		vertices[ size ] = a;
		vertices[ size + 1 ] = b;
		vertices[ size + 2 ] = d;
		sources[ size ] = c;
		sources[ size + 1 ] = c + 1;
		sources[ size + 2 ] = c + 2;
		indices[ size ++ ] = ga;
		indices[ size ++ ] = gb;
		indices[ size ++ ] = gd;

	}

	const uvAttr = geometry.attributes.uv;
	const texture = uvAttr && uvAttr.count === posAttr.count ? _weldTexture( uvAttr, groups, count, vertices.subarray( 0, size ) ) : null;

	const paint = takeCorners( readCorners( geometry, [ 'uv' ] ), sources.subarray( 0, size ) );

	return { positions, indices: indices.slice( 0, size ), texture, paint };

}

/**
 * Welds texture coordinates that are the same at the same point.
 *
 * @private
 * @param {BufferAttribute} attribute - Texture coordinates of the vertices.
 * @param {?Uint32Array} groups - The point of each vertex, or `null` if every vertex is one.
 * @param {number} count - Number of points.
 * @param {Uint32Array} vertices - The vertex of each corner.
 * @return {Texture} The texture coordinates.
 */
function _weldTexture( attribute, groups, count, vertices ) {

	const uvs = new Float64Array( attribute.count * 2 );

	for ( let i = 0; i < attribute.count; i ++ ) {

		uvs[ i * 2 ] = attribute.getX( i );
		uvs[ i * 2 + 1 ] = attribute.getY( i );

	}

	if ( groups === null ) return { uvs: new Float32Array( uvs ), corners: null, points: null };

	const firsts = new Int32Array( count ).fill( - 1 );
	let seams = false;

	for ( let i = 0; i < groups.length && ! seams; i ++ ) {

		const first = firsts[ groups[ i ] ];
		if ( first === - 1 ) firsts[ groups[ i ] ] = i;
		else seams = Math.abs( uvs[ i * 2 ] - uvs[ first * 2 ] ) > UV_TOLERANCE || Math.abs( uvs[ i * 2 + 1 ] - uvs[ first * 2 + 1 ] ) > UV_TOLERANCE;

	}

	if ( ! seams ) return { uvs: averageGroups( uvs, 2, groups, count ), corners: null, points: null };

	const keys = new Float64Array( groups.length * 3 );

	for ( let i = 0; i < groups.length; i ++ ) {

		keys[ i * 3 ] = groups[ i ];
		keys[ i * 3 + 1 ] = uvs[ i * 2 ];
		keys[ i * 3 + 2 ] = uvs[ i * 2 + 1 ];

	}

	const sides = groupPoints( keys, 1.0 / UV_TOLERANCE, 0.1337 );
	const points = new Uint32Array( sides.count );
	for ( let i = 0; i < groups.length; i ++ ) points[ sides.groups[ i ] ] = groups[ i ];

	return { uvs: averageGroups( uvs, 2, sides.groups, sides.count ), corners: vertices.map( ( vertex ) => sides.groups[ vertex ] ), points };

}

/**
 * Takes three numbers for each item of a list.
 *
 * @private
 * @param {Float32Array} values - The numbers.
 * @param {Uint32Array} items - Where to take them, in steps of three.
 * @return {Float32Array} The numbers of the items.
 */
function _takeThree( values, items ) {

	const taken = new Float32Array( items.length * 3 );

	for ( let i = 0; i < items.length; i ++ ) {

		taken[ i * 3 ] = values[ items[ i ] * 3 ];
		taken[ i * 3 + 1 ] = values[ items[ i ] * 3 + 1 ];
		taken[ i * 3 + 2 ] = values[ items[ i ] * 3 + 2 ];

	}

	return taken;

}

/**
 * Builds a `BufferGeometry` with smooth normals from a welded mesh.
 *
 * @private
 * @param {Float32Array} positions - Point positions (`count * 3`).
 * @param {Uint32Array} indices - The points of each triangle.
 * @param {?Texture} [texture=null] - Texture coordinates.
 * @return {BufferGeometry} Constructed geometry.
 */
function _buildGeometry( positions, indices, texture = null ) {

	const normals = _computeSmoothNormals( positions, indices );
	if ( texture === null || texture.corners === null ) return _createGeometry( positions, normals, texture && texture.uvs, indices );

	return _createGeometry( _takeThree( positions, texture.points ), _takeThree( normals, texture.points ), texture.uvs, texture.corners );

}

/**
 * Creates an indexed `BufferGeometry` that uses the arrays, with bounds.
 *
 * @private
 * @param {Float32Array} positions - Vertex positions.
 * @param {Float32Array} normals - Vertex normals.
 * @param {?Float32Array} uvs - Texture coordinates.
 * @param {Uint32Array} indices - Triangle indices.
 * @return {BufferGeometry} The geometry.
 */
function _createGeometry( positions, normals, uvs, indices ) {

	const geom = new BufferGeometry();
	geom.setAttribute( 'position', new BufferAttribute( positions, 3 ) );
	geom.setAttribute( 'normal', new BufferAttribute( normals, 3 ) );
	if ( uvs !== null ) geom.setAttribute( 'uv', new BufferAttribute( uvs, 2 ) );
	geom.setIndex( new BufferAttribute( positions.length <= 65535 * 3 ? new Uint16Array( indices ) : indices, 1 ) );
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

// A mesh is a list of corners here: first `quads` faces with four, then triangles. The edge at a corner goes to the next
// corner of its face.
const NONE = - 1; // the second corner of an edge that belongs to one face
const MANY = - 2; // ... and of one that belongs to more than two

function _cornerAfter( corner, quads ) {

	if ( corner < 4 * quads ) return corner % 4 === 3 ? corner - 3 : corner + 1;
	return ( corner - quads ) % 3 === 2 ? corner - 2 : corner + 1;

}

/**
 * Lists the edges of a mesh in the order in which they occur.
 *
 * @private
 * @param {Uint32Array} corners - The points of the faces.
 * @param {number} quads - Number of faces with four corners.
 * @return {{ ids: Uint32Array, low: Array<number>, high: Array<number>, first: Array<number>, second: Array<number> }}
 * The edge at each corner; and for each edge its two points and its first two corners.
 */
function _listEdges( corners, quads ) {

	const ids = new Uint32Array( corners.length ), known = new Map();
	const low = [], high = [], first = [], second = [];

	for ( let c = 0; c < corners.length; c ++ ) {

		const a = corners[ c ], b = corners[ _cornerAfter( c, quads ) ];
		const key = _undirectedEdgeKey( a, b );
		let id = known.get( key );

		if ( id === undefined ) {

			id = low.length;
			known.set( key, id );
			low.push( Math.min( a, b ) );
			high.push( Math.max( a, b ) );
			first.push( c );
			second.push( NONE );

		} else {

			second[ id ] = second[ id ] === NONE ? c : MANY;

		}

		ids[ c ] = id;

	}

	return { ids, low, high, first, second };

}

/**
 * Loop (1987): the old points, moved, then one for each edge.
 *
 * @private
 * @param {Float32Array} positions - The points.
 * @param {Uint32Array} corners - The points of the triangles.
 * @param {Object} edges - The edges, see `_listEdges()`.
 * @return {Float32Array} The new points.
 */
function _loopPoints( positions, corners, edges ) {

	const { low, high, first, second } = edges;
	const count = positions.length / 3;
	const out = new Float32Array( positions.length + low.length * 3 );
	const sums = new Float64Array( positions.length ), near = new Uint32Array( count );
	const rims = new Float64Array( positions.length ), open = new Uint32Array( count );

	for ( let e = 0; e < low.length; e ++ ) {

		const a = low[ e ], b = high[ e ];
		near[ a ] ++;
		near[ b ] ++;

		if ( second[ e ] === NONE ) {

			open[ a ] ++;
			open[ b ] ++;

		}

		// The points opposite to the edge
		const r = second[ e ] >= 0 ? corners[ _cornerAfter( _cornerAfter( first[ e ], 0 ), 0 ) ] : 0;
		const s = second[ e ] >= 0 ? corners[ _cornerAfter( _cornerAfter( second[ e ], 0 ), 0 ) ] : 0;

		for ( let k = 0; k < 3; k ++ ) {

			const p = positions[ a * 3 + k ], q = positions[ b * 3 + k ];
			sums[ a * 3 + k ] += q;
			sums[ b * 3 + k ] += p;

			if ( second[ e ] === NONE ) {

				rims[ a * 3 + k ] += q;
				rims[ b * 3 + k ] += p;

			}

			out[ ( count + e ) * 3 + k ] = second[ e ] >= 0
				? 0.375 * ( p + q ) + 0.125 * ( positions[ r * 3 + k ] + positions[ s * 3 + k ] )
				: 0.5 * ( p + q );

		}

	}

	for ( let i = 0; i < count; i ++ ) {

		const weight = _loopBeta( near[ i ] );

		for ( let k = i * 3; k < i * 3 + 3; k ++ ) {

			if ( open[ i ] === 2 ) out[ k ] = 0.75 * positions[ k ] + 0.125 * rims[ k ];
			else if ( open[ i ] > 0 || near[ i ] === 0 ) out[ k ] = positions[ k ];
			else out[ k ] = ( 1.0 - near[ i ] * weight ) * positions[ k ] + weight * sums[ k ];

		}

	}

	return out;

}

/**
 * Catmull and Clark (1978): the old points, moved, then one for each face, then one for each edge.
 *
 * @private
 * @param {Float32Array} positions - The points.
 * @param {Uint32Array} corners - The points of the faces.
 * @param {number} quads - Number of faces with four corners.
 * @param {Object} edges - The edges, see `_listEdges()`.
 * @return {Float32Array} The new points.
 */
function _quadPoints( positions, corners, quads, edges ) {

	const { low, high, first, second } = edges;
	const count = positions.length / 3, faces = ( corners.length - quads ) / 3;
	const out = new Float32Array( ( count + faces + low.length ) * 3 );
	const middles = new Float64Array( faces * 3 );
	const around = new Float64Array( positions.length ), near = new Uint32Array( count );
	const sums = new Float64Array( positions.length ), ends = new Uint32Array( count );
	const rims = new Float64Array( positions.length ), open = new Uint32Array( count );
	const faceOf = ( corner ) => corner < 4 * quads ? corner >> 2 : ( corner - quads ) / 3 | 0;

	for ( let f = 0; f < faces; f ++ ) {

		const size = f < quads ? 4 : 3, start = f < quads ? 4 * f : 3 * f + quads;
		for ( let c = start; c < start + size; c ++ ) near[ corners[ c ] ] ++;

		for ( let k = 0; k < 3; k ++ ) {

			let sum = 0;
			for ( let c = start; c < start + size; c ++ ) sum += positions[ corners[ c ] * 3 + k ];

			const middle = sum * ( 1.0 / size );
			middles[ f * 3 + k ] = middle;
			out[ ( count + f ) * 3 + k ] = middle;
			for ( let c = start; c < start + size; c ++ ) around[ corners[ c ] * 3 + k ] += middle;

		}

	}

	for ( let e = 0; e < low.length; e ++ ) {

		const a = low[ e ], b = high[ e ];
		ends[ a ] ++;
		ends[ b ] ++;

		if ( second[ e ] === NONE ) {

			open[ a ] ++;
			open[ b ] ++;

		}

		const f = second[ e ] >= 0 ? faceOf( first[ e ] ) : 0, g = second[ e ] >= 0 ? faceOf( second[ e ] ) : 0;

		for ( let k = 0; k < 3; k ++ ) {

			const p = positions[ a * 3 + k ], q = positions[ b * 3 + k ];
			const middle = 0.5 * ( p + q );
			sums[ a * 3 + k ] += middle;
			sums[ b * 3 + k ] += middle;

			if ( second[ e ] === NONE ) {

				rims[ a * 3 + k ] += q;
				rims[ b * 3 + k ] += p;

			}

			out[ ( count + faces + e ) * 3 + k ] = second[ e ] >= 0 ? 0.25 * ( p + q + middles[ f * 3 + k ] + middles[ g * 3 + k ] ) : middle;

		}

	}

	for ( let i = 0; i < count; i ++ ) {

		const n = near[ i ];

		for ( let k = i * 3; k < i * 3 + 3; k ++ ) {

			if ( open[ i ] === 2 ) out[ k ] = 0.75 * positions[ k ] + 0.125 * rims[ k ];
			else if ( open[ i ] > 0 || n < 3 || ends[ i ] === 0 ) out[ k ] = positions[ k ];
			else out[ k ] = ( around[ k ] / n + 2.0 * ( sums[ k ] / ends[ i ] ) + ( n - 3.0 ) * positions[ k ] ) * ( 1.0 / n );

		}

	}

	return out;

}

/**
 * Joins pairs of flat triangles to convex quads, always the best pair that is left.
 *
 * @private
 * @param {Float32Array} positions - The points.
 * @param {Uint32Array} indices - The points of the triangles.
 * @param {?Uint32Array} uvCorners - The texture coordinates of the triangles, to leave seams alone.
 * @return {{ order: Uint32Array, quads: number }} The corners in their new order, and the number of quads.
 */
function _joinQuads( positions, indices, uvCorners ) {

	const { ids, first } = _listEdges( indices, 0 );
	const triangles = indices.length / 3;
	const minus = ( a, b ) => [ positions[ a * 3 ] - positions[ b * 3 ], positions[ a * 3 + 1 ] - positions[ b * 3 + 1 ], positions[ a * 3 + 2 ] - positions[ b * 3 + 2 ] ];
	const cross = ( a, b ) => [ a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ], a[ 2 ] * b[ 0 ] - a[ 0 ] * b[ 2 ], a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ] ];
	const dot = ( a, b ) => a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ];

	// The last corner of each edge in each direction
	const up = new Int32Array( first.length ).fill( NONE ), down = new Int32Array( first.length ).fill( NONE );
	const normals = [];

	for ( let c = 0; c < indices.length; c ++ ) {

		( indices[ c ] < indices[ _cornerAfter( c, 0 ) ] ? up : down )[ ids[ c ] ] = c;

		if ( c % 3 === 0 ) {

			const normal = cross( minus( indices[ c + 1 ], indices[ c ] ), minus( indices[ c + 2 ], indices[ c ] ) );
			const length = Math.sqrt( dot( normal, normal ) );
			normals.push( length > 1e-12 ? normal.map( ( x ) => x / length ) : [ 0, 0, 0 ] );

		}

	}

	const pairs = [];

	for ( let e = 0; e < first.length; e ++ ) {

		// The common edge goes from p to q; r and s are the points opposite to it
		const p0 = first[ e ], q0 = _cornerAfter( p0, 0 ), s = _cornerAfter( q0, 0 );
		const q1 = ( indices[ p0 ] < indices[ q0 ] ? down : up )[ e ];
		if ( q1 === NONE ) continue;

		const p1 = _cornerAfter( q1, 0 ), r = _cornerAfter( p1, 0 );
		const one = p0 / 3 | 0, other = q1 / 3 | 0;
		if ( one === other || indices[ r ] === indices[ s ] || dot( normals[ one ], normals[ other ] ) < 0.999 ) continue;
		if ( uvCorners !== null && ( uvCorners[ p0 ] !== uvCorners[ p1 ] || uvCorners[ q0 ] !== uvCorners[ q1 ] ) ) continue;

		const quad = [ p1, r, q0, s ];
		const sides = quad.map( ( c, i ) => minus( indices[ quad[ ( i + 1 ) % 4 ] ], indices[ c ] ) );
		if ( sides.some( ( side, i ) => dot( cross( side, sides[ ( i + 1 ) % 4 ] ), normals[ one ] ) <= 1e-10 ) ) continue;

		const squares = sides.map( ( side ) => dot( side, side ) ), lengths = squares.map( Math.sqrt );
		const around = squares[ 0 ] + squares[ 1 ] + squares[ 2 ] + squares[ 3 ];
		if ( around <= 1e-12 ) continue;

		const across = minus( indices[ p0 ], indices[ q0 ] );
		const uneven = Math.abs( lengths[ 0 ] - lengths[ 2 ] ) + Math.abs( lengths[ 1 ] - lengths[ 3 ] );
		pairs.push( { one, other, quad, score: dot( across, across ) / ( 0.25 * around ) / ( 1.0 + uneven ) } );

	}

	pairs.sort( ( a, b ) => b.score - a.score );

	const joined = new Array( triangles ).fill( null );

	for ( const pair of pairs ) {

		if ( joined[ pair.one ] === null && joined[ pair.other ] === null ) joined[ pair.one ] = joined[ pair.other ] = pair;

	}

	const order = [];
	joined.forEach( ( pair, t ) => pair !== null && pair.one === t && order.push( ...pair.quad ) );

	const quads = order.length / 4;
	joined.forEach( ( pair, t ) => pair === null && order.push( 3 * t, 3 * t + 1, 3 * t + 2 ) );

	return { order: new Uint32Array( order ), quads };

}

/**
 * Splits every face into four triangles, or into a quad for each of its corners.
 *
 * @private
 * @param {Uint32Array} corners - The points or texture coordinates of the faces.
 * @param {number} quads - Number of faces with four corners.
 * @param {Uint32Array} ids - The edge at each corner.
 * @param {number} count - Number of old points or texture coordinates.
 * @param {boolean} intoQuads - Whether to split into quads.
 * @return {Uint32Array} The corners of the new faces.
 */
function _splitFaces( corners, quads, ids, count, intoQuads ) {

	const out = new Uint32Array( corners.length * 4 );
	const faces = ( corners.length - quads ) / 3;

	for ( let f = 0; f < faces; f ++ ) {

		const size = f < quads ? 4 : 3, start = f < quads ? 4 * f : 3 * f + quads;
		const edges = intoQuads ? count + faces : count;

		if ( intoQuads ) {

			for ( let j = 0; j < size; j ++ ) {

				const c = start + j;
				out.set( [ corners[ c ], edges + ids[ c ], count + f, edges + ids[ start + ( j + size - 1 ) % size ] ], c * 4 );

			}

		} else {

			const a = edges + ids[ start ], b = edges + ids[ start + 1 ], c = edges + ids[ start + 2 ];
			out.set( [ corners[ start ], a, c, a, corners[ start + 1 ], b, c, b, corners[ start + 2 ], a, b, c ], start * 4 );

		}

	}

	return out;

}

/**
 * Texture coordinates of the next level: in the middle between the old ones.
 *
 * @private
 * @param {Texture} texture - The old coordinates.
 * @param {Uint32Array} corners - The points of the old faces.
 * @param {number} quads - Number of faces with four corners.
 * @param {Object} edges - The edges, see `_listEdges()`.
 * @param {number} count - Number of old points.
 * @param {boolean} intoQuads - Whether to split into quads.
 * @return {Texture} The new coordinates.
 */
function _splitTexture( texture, corners, quads, edges, count, intoQuads ) {

	const { ids, low, high, first } = edges;
	const seams = texture.corners !== null, old = texture.uvs;
	const at = seams ? texture.corners : corners;
	const uvs = Array.from( old ), points = seams ? Array.from( texture.points ) : null;
	const faces = ( corners.length - quads ) / 3;

	if ( intoQuads ) {

		for ( let f = 0; f < faces; f ++ ) {

			const size = f < quads ? 4 : 3, start = f < quads ? 4 * f : 3 * f + quads;
			let u = 0, v = 0;

			for ( let c = start; c < start + size; c ++ ) {

				u += old[ at[ c ] * 2 ];
				v += old[ at[ c ] * 2 + 1 ];

			}

			uvs.push( u * ( 1.0 / size ), v * ( 1.0 / size ) );
			if ( seams ) points.push( count + f );

		}

	}

	const addMiddle = ( a, b ) => uvs.push( 0.5 * ( old[ a * 2 ] + old[ b * 2 ] ), 0.5 * ( old[ a * 2 + 1 ] + old[ b * 2 + 1 ] ) );

	if ( ! seams ) {

		for ( let e = 0; e < low.length; e ++ ) addMiddle( low[ e ], high[ e ] );
		return { uvs: new Float32Array( uvs ), corners: null, points: null };

	}

	// An edge on a seam has a middle for each side
	const own = new Uint32Array( corners.length );
	let middles = 0;

	for ( let c = 0; c < corners.length; c ++ ) {

		const a = at[ c ], b = at[ _cornerAfter( c, quads ) ];
		const same = first[ ids[ c ] ];
		const p = at[ same ], q = at[ _cornerAfter( same, quads ) ];

		if ( same !== c && ( ( a === p && b === q ) || ( a === q && b === p ) ) ) {

			own[ c ] = own[ same ];

		} else {

			own[ c ] = middles ++;
			addMiddle( a, b );
			points.push( count + ( intoQuads ? faces : 0 ) + ids[ c ] );

		}

	}

	return { uvs: new Float32Array( uvs ), corners: _splitFaces( at, quads, own, old.length / 2, intoQuads ), points: new Uint32Array( points ) };

}

/**
 * Subdivision surfaces in JavaScript, the same as the kernel in `modeling.smp`.
 *
 * @private
 * @param {Float32Array} positions - The points.
 * @param {Uint32Array} indices - The points of the triangles.
 * @param {?Texture} texture - Texture coordinates.
 * @param {number} levels - How often to subdivide.
 * @param {boolean} intoQuads - Use the scheme of Catmull and Clark if there are triangles to join.
 * @return {BufferGeometry} The surface.
 */
function _subdivideJS( positions, indices, texture, levels, intoQuads ) {

	const seams = texture !== null && texture.corners !== null;
	let corners = indices, quads = 0;

	if ( intoQuads ) {

		const uvCorners = seams ? texture.corners : null;
		const joined = _joinQuads( positions, indices, uvCorners );
		quads = joined.quads;
		intoQuads = quads > 0;

		if ( intoQuads ) {

			corners = joined.order.map( ( c ) => indices[ c ] );
			if ( seams ) texture = { ...texture, corners: joined.order.map( ( c ) => uvCorners[ c ] ) };

		}

	}

	for ( let level = 0; level < levels; level ++ ) {

		const edges = _listEdges( corners, quads ), count = positions.length / 3;

		positions = intoQuads ? _quadPoints( positions, corners, quads, edges ) : _loopPoints( positions, corners, edges );
		if ( texture !== null ) texture = _splitTexture( texture, corners, quads, edges, count, intoQuads );
		corners = _splitFaces( corners, quads, edges.ids, count, intoQuads );
		quads = intoQuads ? corners.length / 4 : 0;

	}

	if ( intoQuads ) {

		const halves = [ 0, 1, 2, 0, 2, 3 ];
		const triangulate = ( list ) => new Uint32Array( quads * 6 ).map( ( _, i ) => list[ Math.floor( i / 6 ) * 4 + halves[ i % 6 ] ] );
		corners = triangulate( corners );
		if ( seams ) texture.corners = triangulate( texture.corners );

	}

	return _buildGeometry( positions, corners, texture );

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

	const { positions, indices, texture, paint } = _weldGeometry( geometry, weldTolerance );
	if ( indices.length === 0 || levels === 0 ) return applyCorners( _buildGeometry( positions, indices, texture ), paint );

	const quads = algorithm === 'catmull-clark';
	const result = _subdivide( positions, indices, texture, levels, quads );
	return paint === null ? result : _subdividePaint( result, positions, indices, texture, paint, levels, quads );

}

function _subdivide( positions, indices, texture, levels, quads ) {

	if ( _wasmBridge && typeof _wasmBridge.subdivideMesh === 'function' ) {

		const result = _wasmBridge.subdivideMesh( positions, indices, levels, quads, texture );
		if ( result ) return _createGeometry( result.positions, result.normals, result.uvs, result.indices );

	}

	return _subdivideJS( positions, indices, texture, levels, quads );

}

/**
 * Subdivides colors and materials the way texture coordinates are, two numbers at a time.
 *
 * @private
 * @param {BufferGeometry} result - The subdivided mesh.
 * @param {Float32Array} positions - The points of the mesh.
 * @param {Uint32Array} indices - The points of its triangles.
 * @param {?Texture} texture - Its texture coordinates.
 * @param {CornerData} paint - Its colors and materials.
 * @param {number} levels - How often it was subdivided.
 * @param {boolean} quads - Whether with the scheme of Catmull and Clark.
 * @return {BufferGeometry} The subdivided mesh with them.
 */
function _subdividePaint( result, positions, indices, texture, paint, levels, quads ) {

	const { layout, size, materials } = paint;
	const width = size + ( materials !== null ? 1 : 0 );
	const all = new Float32Array( indices.length * width );

	for ( let c = 0; c < indices.length; c ++ ) {

		for ( let k = 0; k < size; k ++ ) all[ c * width + k ] = paint.values[ c * size + k ];
		if ( materials !== null ) all[ c * width + size ] = materials[ Math.floor( c / 3 ) ];

	}

	// A seam wherever the texture or the paint has one
	const sides = texture !== null && texture.corners !== null ? texture.corners : indices;
	const { groups: corners, count } = numberCorners( { size: width, values: all }, sides );
	const points = new Uint32Array( count );
	for ( let c = 0; c < corners.length; c ++ ) points[ corners[ c ] ] = indices[ c ];

	const subdivide = ( list, from, step, stride ) => {

		const uvs = new Float32Array( count * 2 );

		for ( let c = 0; c < corners.length; c ++ ) {

			const i = list === all ? c : sides[ c ];
			uvs[ corners[ c ] * 2 ] = list[ i * stride + from ];
			uvs[ corners[ c ] * 2 + 1 ] = list[ i * stride + from + step ];

		}

		return _subdivide( positions, indices, { uvs, corners, points }, levels, quads );

	};

	let part = subdivide( all, 0, width > 1 ? 1 : 0, width );

	if ( quads && ! _isSameSurface( result, part ) ) {

		// Some quads went across a seam of the paint
		result = subdivide( texture !== null ? texture.uvs : new Float32Array( positions.length ), 0, 1, 2 );
		if ( texture === null ) result.deleteAttribute( 'uv' );

	}

	const cornerCount = result.index.count;
	const values = new Float32Array( cornerCount * size );
	const faces = materials !== null ? new Int32Array( cornerCount / 3 ) : null;

	for ( let k = 0; k < width; k += 2 ) {

		const step = k + 1 < width ? 1 : 0;
		if ( k > 0 ) part = subdivide( all, k, step, width );
		const vertices = part.index.array, uvs = part.attributes.uv.array;

		for ( let c = 0; c < cornerCount; c ++ ) {

			for ( let j = 0; j <= step; j ++ ) {

				if ( k + j < size ) values[ c * size + k + j ] = uvs[ vertices[ c ] * 2 + j ];
				else if ( c % 3 === 0 ) faces[ c / 3 ] = Math.round( uvs[ vertices[ c ] * 2 + j ] );

			}

		}

	}

	return applyCorners( result, { layout, size, values, materials: faces } );

}

function _isSameSurface( { attributes: { position: p }, index: i }, { attributes: { position: q }, index: j } ) {

	if ( i.count !== j.count ) return false;

	for ( let c = 0; c < i.count; c ++ ) {

		const a = i.array[ c ] * 3, b = j.array[ c ] * 3;
		if ( p.array[ a ] !== q.array[ b ] || p.array[ a + 1 ] !== q.array[ b + 1 ] || p.array[ a + 2 ] !== q.array[ b + 2 ] ) return false;

	}

	return true;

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
 * with seamless manifold topology. Keeps texture coordinates: a bevel shows the texture that was
 * next to its edge, and each half of it follows its own face where the texture has a seam.
 *
 * @param {BufferGeometry} geometry - Input mesh geometry (not mutated).
 * @param {Object} [options={}] - Bevel configuration.
 * @param {number} [options.width=0.04] - Bevel inset width in world units.
 * @param {number} [options.segments=2] - Bevel profile subdivisions (`1` = flat chamfer, `>= 2` = curved fillet).
 * @param {number} [options.angleThreshold=30] - Dihedral angle threshold in degrees above which edges are beveled.
 * @param {boolean} [options.clampOverlap=true] - Clamps bevel inset to avoid overlapping adjacent edges. Each edge keeps a tenth of its length.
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

	const { positions: pos, indices: idx, texture, paint } = _weldGeometry( geometry, weldTolerance );
	const vCount = ( pos.length / 3 ) | 0;
	const fCount = ( idx.length / 3 ) | 0;

	if ( vCount === 0 || fCount === 0 || width <= 1e-9 ) {

		return applyCorners( _buildGeometry( pos, idx, texture ), paint );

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
	const ends = new Uint32Array( idx.length );
	for ( let h = 0; h < idx.length; h ++ ) ends[ h ] = idx[ h % 3 === 2 ? h - 2 : h + 1 ];

	const { first, next } = groupHalfEdges( idx, ends );
	const edges = [];
	const cornerEdges = new Array( idx.length ); // from each corner of a triangle to the next

	for ( let i = 0; i < first.length; i ++ ) {

		const u = idx[ first[ i ] ];
		const v = ends[ first[ i ] ];
		const other = next[ first[ i ] ];

		const e = {
			u,
			v,
			t0: Math.floor( first[ i ] / 3 ),
			// e.u -> e.v belongs to e.t0 and e.v -> e.u to e.t1. A second triangle in the same direction is a non-manifold crease
			t1: other !== NO_EDGE && idx[ other ] === v ? Math.floor( other / 3 ) : - 1,
			count: 0,
			hard: false,
			angle: 0,
			length: 0,
			chainU: null, // the profiles at both ends, in CCW order around them
			chainV: null
		};
		edges.push( e );

		for ( let h = first[ i ]; h !== NO_EDGE; h = next[ h ] ) {

			cornerEdges[ h ] = e;
			e.count ++;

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

		return applyCorners( _buildGeometry( pos, idx, texture ), paint );

	}

	// 3. Build per-vertex incident triangle lists and partition into ordered CCW smooth fans
	const vertTris = Array.from( { length: vCount }, () => [] );

	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const a = idx[ b ];
		const v1 = idx[ b + 1 ];
		const c = idx[ b + 2 ];
		const e0 = cornerEdges[ b ];
		const e1 = cornerEdges[ b + 1 ];
		const e2 = cornerEdges[ b + 2 ];
		vertTris[ a ].push( { t, a: v1, b: c, ea: e0, eb: e2, visited: false } ); // CCW wedge at `a` sweeps from `v1` to `c`
		vertTris[ v1 ].push( { t, a: c, b: a, ea: e1, eb: e0, visited: false } );
		vertTris[ c ].push( { t, a, b: v1, ea: e2, eb: e1, visited: false } );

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
	const roomy = new Map(); // vertices with a clamped inset that have room for a wider one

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

			const { ea, eb } = inc[ i ];
			if ( ea.length < minIncidentLen ) minIncidentLen = ea.length;
			if ( eb.length < minIncidentLen ) minIncidentLen = eb.length;
			if ( ea.hard ) hardTouchCount ++;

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
		// Find boundary start (an entry `a` that is not any triangle's exit `b`), else closed ring
		let startItem = null;
		let isClosedRing = true;

		for ( let i = 0; i < inc.length; i ++ ) {

			if ( ! inc.some( ( { b } ) => b === inc[ i ].a ) ) {

				startItem = inc[ i ];
				isClosedRing = false;
				break;

			}

		}

		if ( ! startItem ) {

			// Start at a triangle whose entry edge `(v, a)` is a hard edge so fans don't split across wrap
			for ( let i = 0; i < inc.length; i ++ ) {

				if ( inc[ i ].ea.hard ) {

					startItem = inc[ i ];
					break;

				}

			}

			if ( ! startItem ) startItem = inc[ 0 ];

		}

		const ordered = [];
		let cur = startItem;

		while ( cur && ! cur.visited ) {

			const { b } = cur;
			cur.visited = true;
			ordered.push( cur );
			cur = inc.findLast( ( { a } ) => a === b );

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

			if ( ordered[ i - 1 ].eb.hard ) {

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
		let room = clampOverlap && isClosedRing ? width : 0; // the widest inset that leaves each edge a tenth of its length
		let least = Infinity; // the insets in use, as widths
		let most = 0;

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
			const eStart = fanTris[ 0 ].ea;
			const eEnd = fanTris[ fanTris.length - 1 ].eb;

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

			const wS = eStart.hard
				? ( clampOverlap ? Math.min( width, 0.45 * minIncidentLen ) : width )
				: 0;
			const wE = eEnd.hard
				? ( clampOverlap ? Math.min( width, 0.45 * minIncidentLen ) : width )
				: 0;

			let ox = 0;
			let oy = 0;
			let oz = 0;
			let ux = 0; // the same for a width of 1, without a clamp
			let uy = 0;
			let uz = 0;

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
				ux = dSx / denom2 + dEx / denom;
				uy = dSy / denom2 + dEy / denom;
				uz = dSz / denom2 + dEz / denom;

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
					ux = ix / iLen;
					uy = iy / iLen;
					uz = iz / iLen;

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

			const uLen = Math.sqrt( ux * ux + uy * uy + uz * uz );
			const taken = uLen > 0 ? Math.sqrt( ox * ox + oy * oy + oz * oz ) / uLen : width;
			least = Math.min( least, taken );
			most = Math.max( most, taken );

			for ( let j = 0; j <= fanTris.length; j ++ ) {

				const nbr = ( j < fanTris.length ? fanTris[ j ].a : endNbr ) * 3;
				const ex = pos[ nbr ] - px;
				const ey = pos[ nbr + 1 ] - py;
				const ez = pos[ nbr + 2 ] - pz;
				const along = ux * ex + uy * ey + uz * ez; // times the length of the edge
				if ( along > 0 ) room = Math.min( room, 0.45 * ( ex * ex + ey * ey + ez * ez ) / along );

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
				inset: [ ux, uy, uz ],
				triangle: fanTris[ 0 ].t,
				exitEdge: eEnd
			} );

		}

		vertFanRings[ v ] = {
			closed: isClosedRing,
			fans: fanInfos,
			origPos: [ px, py, pz ]
		};

		if ( room > least * ( 1 + 1e-6 ) && room >= most * ( 1 - 1e-6 ) ) roomy.set( v, room );

	}

	if ( roomy.size > 0 ) _widenInsets( roomy, vertFanRings, vertTris, idx, triVertCorner, triNormals, triAreas, outPos );

	const outIdx = [];
	const outSource = []; // the corner of the source triangles that has the texture of each output corner

	// 4. Emit inset original triangles
	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const a = triVertCorner[ b ];
		const v1 = triVertCorner[ b + 1 ];
		const c = triVertCorner[ b + 2 ];
		if ( a >= 0 && v1 >= 0 && c >= 0 && a !== v1 && v1 !== c && c !== a ) {

			outIdx.push( a, v1, c );
			outSource.push( b, b + 1, b + 2 );

		}

	}

	// Helper to locate the corner of a triangle at a vertex
	function getCorner( v, t ) {

		const b = t * 3;
		if ( idx[ b ] === v ) return b;
		if ( idx[ b + 1 ] === v ) return b + 1;
		return b + 2;

	}

	// 5. Build multi-segment circular-arc bevel strips along every hard edge
	// and deduplicate profile chains between identical corner pairs `(lo, hi)` on 2-fan ridges
	const sharedPairChains = new Map();

	function getOrCreateProfileChain( vert, c0, c1, p0, p1, ctrl, wArc ) {

		if ( segments <= 1 ) return [ c0, c1 ];

		const lo = c0 < c1 ? c0 : c1;
		const hi = c0 < c1 ? c1 : c0;
		const pairKey = _undirectedEdgeKey( lo, hi ); // each corner belongs to one vertex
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
		const a0 = triVertCorner[ getCorner( u, e.t0 ) ];
		const a1 = triVertCorner[ getCorner( u, e.t1 ) ];
		const b0 = triVertCorner[ getCorner( v, e.t0 ) ];
		const b1 = triVertCorner[ getCorner( v, e.t1 ) ];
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

		// Around `u`: f1 -> f0 is CCW, so reverse(chainU). Around `v`: f0 -> f1 is CCW, so chainV.
		e.chainU = chainU.slice().reverse();
		e.chainV = chainV;

		// Emit outward-facing bevel strip quads: (chainU[s], chainU[s+1], chainV[s+1], chainV[s])
		for ( let s = 0; s < segments; s ++ ) {

			const u0 = chainU[ s ];
			const u1 = chainU[ s + 1 ];
			const v0 = chainV[ s ];
			const v1 = chainV[ s + 1 ];
			outIdx.push( u0, u1, v1, u0, v1, v0 );

			// Each half of the strip belongs to the face next to it
			const t = s < segments / 2 ? e.t0 : e.t1;
			const cu = getCorner( u, t );
			const cv = getCorner( v, t );
			outSource.push( cu, cu, cv, cu, cv, cv );

		}

	}

	// Adds a triangle of a corner fillet, which belongs to the closest face
	function pushFilletTriangle( v, fans, a, b, c ) {

		outIdx.push( a, b, c );

		let closest = null;
		let least = Infinity;

		for ( let j = 0; j < fans.length; j ++ ) {

			let distance = 0;

			for ( let k = 0; k < 3; k ++ ) {

				distance += ( ( outPos[ a * 3 + k ] + outPos[ b * 3 + k ] + outPos[ c * 3 + k ] ) / 3 - fans[ j ].pos[ k ] ) ** 2;

			}

			if ( distance < least ) {

				least = distance;
				closest = fans[ j ];

			}

		}

		const corner = getCorner( v, closest.triangle );
		outSource.push( corner, corner, corner );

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

			const ch = exitE.u === v ? exitE.chainU : exitE.chainV;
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

				pushFilletTriangle( v, fans, c0, fans[ j ].vid, fans[ j + 1 ].vid );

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

		// A sphere fits if all edges are convex, or all concave. Then no face, or each, rises above the one before it
		let convex = true;
		let concave = true;

		for ( let j = 0; j < k; j ++ ) {

			const next = fans[ ( j + 1 ) % k ].pos;
			const { normal } = fans[ j ];
			const rise = ( next[ 0 ] - orig[ 0 ] ) * normal[ 0 ] + ( next[ 1 ] - orig[ 1 ] ) * normal[ 1 ] + ( next[ 2 ] - orig[ 2 ] ) * normal[ 2 ];
			if ( rise > 1e-7 ) convex = false;
			if ( rise < - 1e-7 ) concave = false;

		}

		const isSpherical = convex !== concave;
		const outward = convex ? 1 : - 1; // the normals point away from the center of the sphere, or to it

		// Estimate spherical fillet center O and radius R
		let ox = 0;
		let oy = 0;
		let oz = 0;

		if ( isSpherical ) {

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

			const estR = outward * ( halfSinSum > 1e-6 ? chordSum / halfSinSum : width );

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

			// Compute fillet sphere radius
			let rSphere = 0;

			if ( isSpherical ) {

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

					if ( isSpherical && rSphere > 1e-9 ) {

						let nnx = b0 * n0[ 0 ] + b1 * n1[ 0 ] + b2 * n2[ 0 ];
						let nny = b0 * n0[ 1 ] + b1 * n1[ 1 ] + b2 * n2[ 1 ];
						let nnz = b0 * n0[ 2 ] + b1 * n1[ 2 ] + b2 * n2[ 2 ];
						const nl = Math.sqrt( nnx * nnx + nny * nny + nnz * nnz );

						if ( nl > 1e-9 ) {

							nnx /= nl;
							nny /= nl;
							nnz /= nl;
							vx = ox + nnx * rSphere * outward;
							vy = oy + nny * rSphere * outward;
							vz = oz + nnz * rSphere * outward;

						} else {

							vx = b0 * p0[ 0 ] + b1 * p1[ 0 ] + b2 * p2[ 0 ];
							vy = b0 * p0[ 1 ] + b1 * p1[ 1 ] + b2 * p2[ 1 ];
							vz = b0 * p0[ 2 ] + b1 * p1[ 2 ] + b2 * p2[ 2 ];

						}

					} else {

						// Smooth transfinite fallback toward apex for non-spherical corners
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

					pushFilletTriangle( v, fans, grid[ i ][ j ], grid[ i + 1 ][ j ], grid[ i ][ j + 1 ] );

					if ( j < maxJ - 1 ) {

						pushFilletTriangle( v, fans, grid[ i + 1 ][ j ], grid[ i + 1 ][ j + 1 ], grid[ i ][ j + 1 ] );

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

			if ( isSpherical && anLen > 1e-9 ) {

				let rSum = 0;

				for ( let j = 0; j < k; j ++ ) {

					const p = fans[ j ].pos;
					rSum += Math.hypot( p[ 0 ] - ox, p[ 1 ] - oy, p[ 2 ] - oz );

				}

				const r = outward * rSum / k;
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

				pushFilletTriangle( v, fans, apexId, loop[ i ], loop[ ( i + 1 ) % m ] );

			}

		}

	}

	const beveled = _buildGeometry( new Float32Array( outPos ), new Uint32Array( outIdx ) );
	const corners = _joinTexture( texture, idx, paint );
	return corners === null ? beveled : applyCorners( beveled, _bevelCorners( pos, idx, corners, vertTris, outPos, outIdx, outSource ) );

}

// Texture coordinates and paint of a mesh in one
function _joinTexture( texture, indices, paint ) {

	if ( texture === null ) return paint;

	const { uvs } = texture;
	const sides = texture.corners || indices;
	const { layout, size, values, materials } = paint || { layout: [], size: 0, values: null, materials: null };
	const joined = new Float32Array( indices.length * ( size + 2 ) );

	for ( let c = 0; c < indices.length; c ++ ) {

		joined[ c * ( size + 2 ) ] = uvs[ sides[ c ] * 2 ];
		joined[ c * ( size + 2 ) + 1 ] = uvs[ sides[ c ] * 2 + 1 ];
		for ( let k = 0; k < size; k ++ ) joined[ c * ( size + 2 ) + 2 + k ] = values[ c * size + k ];

	}

	return { layout: [ { name: 'uv', itemSize: 2 }, ...layout ], size: size + 2, values: joined, materials };

}

/**
 * Moves the corners of a bevel to a wider inset, except where that would fold a triangle.
 *
 * @private
 * @param {Map<number, number>} roomy - The width for each vertex that has room.
 * @param {Array<?Object>} rings - The smooth fans around each vertex. Their positions are updated.
 * @param {Array<Array<Object>>} vertTris - The triangles around each vertex.
 * @param {Uint32Array} idx - The source triangles.
 * @param {Int32Array} corners - The inset corner for each corner of the source triangles.
 * @param {Float64Array} normals - The normals of the source triangles.
 * @param {Float64Array} areas - The areas of the source triangles.
 * @param {Array<number>} outPos - The points of the beveled mesh, which are updated.
 */
function _widenInsets( roomy, rings, vertTris, idx, corners, normals, areas, outPos ) {

	function place( { vid, pos }, x, y, z ) {

		pos[ 0 ] = outPos[ vid * 3 ] = x;
		pos[ 1 ] = outPos[ vid * 3 + 1 ] = y;
		pos[ 2 ] = outPos[ vid * 3 + 2 ] = z;

	}

	const clamped = new Map();
	const open = new Set(); // the triangles to look at

	for ( const [ v, width ] of roomy ) {

		const { fans, origPos } = rings[ v ];
		clamped.set( v, fans.map( ( { pos } ) => pos.slice() ) );
		for ( const fan of fans ) place( fan, origPos[ 0 ] + fan.inset[ 0 ] * width, origPos[ 1 ] + fan.inset[ 1 ] * width, origPos[ 2 ] + fan.inset[ 2 ] * width );
		for ( const { t } of vertTris[ v ] ) open.add( t );

	}

	for ( const t of open ) {

		open.delete( t );

		const b = t * 3;
		const p = corners[ b ] * 3;
		const q = corners[ b + 1 ] * 3;
		const r = corners[ b + 2 ] * 3;
		const abx = outPos[ q ] - outPos[ p ];
		const aby = outPos[ q + 1 ] - outPos[ p + 1 ];
		const abz = outPos[ q + 2 ] - outPos[ p + 2 ];
		const acx = outPos[ r ] - outPos[ p ];
		const acy = outPos[ r + 1 ] - outPos[ p + 1 ];
		const acz = outPos[ r + 2 ] - outPos[ p + 2 ];
		const area = 0.5 * ( ( aby * acz - abz * acy ) * normals[ b ] + ( abz * acx - abx * acz ) * normals[ b + 1 ] + ( abx * acy - aby * acx ) * normals[ b + 2 ] );

		// A tenth of each edge is a hundredth of the area
		if ( area >= 0.009 * areas[ t ] ) continue;

		for ( let k = 0; k < 3; k ++ ) {

			const v = idx[ b + k ];
			const before = clamped.get( v );
			if ( before === undefined ) continue;

			clamped.delete( v );
			rings[ v ].fans.forEach( ( fan, i ) => place( fan, before[ i ][ 0 ], before[ i ][ 1 ], before[ i ][ 2 ] ) );
			for ( const { t: other } of vertTris[ v ] ) open.add( other );

		}

	}

}

/**
 * Finds the texture coordinates and colors of a beveled mesh: those of the closest point on the source triangles around the
 * vertex. Only triangles that look the same at the vertex as the source corner count, so that no triangle crosses a seam.
 *
 * @private
 * @param {Float32Array} points - The points of the source mesh.
 * @param {Uint32Array} triangles - The points of its triangles.
 * @param {CornerData} data - Its texture coordinates, colors and materials.
 * @param {Array<Array<Object>>} vertTris - The triangles around each of its points.
 * @param {Array<number>} positions - The points of the beveled mesh.
 * @param {Array<number>} indices - The points of its triangles.
 * @param {Array<number>} sources - The source corner of each corner of its triangles.
 * @return {CornerData} The data of the beveled mesh.
 */
function _bevelCorners( points, triangles, data, vertTris, positions, indices, sources ) {

	const result = takeCorners( data, sources );
	const { size, values } = result;
	if ( size === 0 ) return result;

	const { groups: sides, count } = numberCorners( data, triangles );
	const known = new Map();

	const triangle = new Triangle();
	const point = new Vector3();
	const closest = new Vector3();
	const weights = new Vector3();

	for ( let i = 0; i < indices.length; i ++ ) {

		const vertex = triangles[ sources[ i ] ];
		const side = sides[ sources[ i ] ];
		const key = indices[ i ] * count + side;
		const same = known.get( key );

		if ( same !== undefined ) {

			for ( let k = 0; k < size; k ++ ) values[ i * size + k ] = values[ same * size + k ];
			continue;

		}

		known.set( key, i );
		point.fromArray( positions, indices[ i ] * 3 );
		let least = closest.fromArray( points, vertex * 3 ).distanceToSquared( point );

		for ( const { t } of least > 0 ? vertTris[ vertex ] : [] ) {

			const a = t * 3;
			if ( sides[ a ] !== side && sides[ a + 1 ] !== side && sides[ a + 2 ] !== side ) continue;

			triangle.a.fromArray( points, triangles[ a ] * 3 );
			triangle.b.fromArray( points, triangles[ a + 1 ] * 3 );
			triangle.c.fromArray( points, triangles[ a + 2 ] * 3 );
			const distance = triangle.closestPointToPoint( point, closest ).distanceToSquared( point );
			if ( distance >= least || triangle.getBarycoord( closest, weights ) === null ) continue;

			least = distance;

			for ( let k = 0; k < size; k ++ ) {

				values[ i * size + k ] = weights.x * data.values[ a * size + k ] + weights.y * data.values[ ( a + 1 ) * size + k ] + weights.z * data.values[ ( a + 2 ) * size + k ];

			}

		}

	}

	return result;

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

	return _createGeometry( positions, normals, uvs, indices );

}

// ---------------------------------------------------------------------------
// 3. Volume-Preserving Taubin (1995) Smoothing Modifier
// ---------------------------------------------------------------------------

/**
 * Pure-JS Taubin (1995) non-shrinking `(lambda, mu)` Laplacian smoothing (matches `modeling.smp`).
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

	const { low, high, second } = _listEdges( indices, 0 );
	const degree = new Uint32Array( vCount );
	const isBoundary = new Uint8Array( vCount );

	for ( let e = 0; e < low.length; e ++ ) {

		degree[ low[ e ] ] ++;
		degree[ high[ e ] ] ++;

		if ( preserveBoundary && second[ e ] === NONE ) {

			isBoundary[ low[ e ] ] = 1;
			isBoundary[ high[ e ] ] = 1;

		}

	}

	const offsets = new Uint32Array( vCount + 1 );

	for ( let i = 0; i < vCount; i ++ ) {

		offsets[ i + 1 ] = offsets[ i ] + degree[ i ];

	}

	const neighbors = new Uint32Array( offsets[ vCount ] );
	const cursor = new Uint32Array( offsets.subarray( 0, vCount ) );

	for ( let e = 0; e < low.length; e ++ ) {

		neighbors[ cursor[ low[ e ] ] ++ ] = high[ e ];
		neighbors[ cursor[ high[ e ] ] ++ ] = low[ e ];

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

		return applyCorners( _buildGeometry( welded.positions, welded.indices, welded.texture ), welded.paint );

	}

	let smoothedPos = null;

	if ( _wasmBridge && typeof _wasmBridge.smoothTaubinMesh === 'function' ) {

		const posCopy = new Float32Array( welded.positions );
		const res = _wasmBridge.smoothTaubinMesh( posCopy, welded.indices, iterations, lambda, mu, preserveBoundary );

		if ( res instanceof Float32Array && res.length === welded.positions.length ) {

			smoothedPos = res;

		} else if ( res === true ) {

			smoothedPos = posCopy;

		}

	}

	if ( ! smoothedPos ) {

		smoothedPos = _taubinSmoothJS( welded.positions, welded.indices, iterations, lambda, mu, preserveBoundary );

	}

	return applyCorners( _buildGeometry( smoothedPos, welded.indices, welded.texture ), welded.paint );

}

// ---------------------------------------------------------------------------
// 4. Solidify Modifier
// ---------------------------------------------------------------------------

/**
 * Finds the edges of triangles that no other triangle has in the opposite direction.
 *
 * @private
 * @param {Uint32Array} indices - The points of each triangle.
 * @return {Uint32Array} The corners at which these edges start.
 */
function _findOpenEdges( indices ) {

	const ends = indices.map( ( _, c ) => indices[ c % 3 === 2 ? c - 2 : c + 1 ] );
	const { first, next } = groupHalfEdges( indices, ends );
	const open = [];

	for ( let i = 0; i < first.length; i ++ ) {

		const start = indices[ first[ i ] ];
		let both = false;

		for ( let c = next[ first[ i ] ]; c !== NO_EDGE && ! both; c = next[ c ] ) both = indices[ c ] !== start;
		if ( both ) continue;

		for ( let c = first[ i ]; c !== NO_EDGE; c = next[ c ] ) open.push( c );

	}

	return new Uint32Array( open ).sort();

}

/**
 * The corners of the two sides of a shell, and of the walls between them.
 *
 * @private
 * @param {Uint32Array} corners - The corners of the outer side.
 * @param {number} count - What to add to a corner to get the one on the inner side.
 * @param {Uint32Array} open - The corners at which the open edges start.
 * @return {Uint32Array} All corners.
 */
function _solidCorners( corners, count, open ) {

	const all = new Uint32Array( corners.length * 2 + open.length * 6 );
	let w = 0;

	for ( let c = 0; c < corners.length; c += 3 ) {

		all[ w ++ ] = corners[ c ];
		all[ w ++ ] = corners[ c + 1 ];
		all[ w ++ ] = corners[ c + 2 ];
		all[ w ++ ] = corners[ c ] + count;
		all[ w ++ ] = corners[ c + 2 ] + count;
		all[ w ++ ] = corners[ c + 1 ] + count;

	}

	for ( let i = 0; i < open.length; i ++ ) {

		const u = corners[ open[ i ] ];
		const v = corners[ open[ i ] % 3 === 2 ? open[ i ] - 2 : open[ i ] + 1 ];

		all[ w ++ ] = v;
		all[ w ++ ] = u;
		all[ w ++ ] = u + count;
		all[ w ++ ] = v;
		all[ w ++ ] = u + count;
		all[ w ++ ] = v + count;

	}

	return all;

}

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
	const srcTexture = welded.texture;
	const vCount = ( srcPos.length / 3 ) | 0;
	const fCount = ( srcIdx.length / 3 ) | 0;

	if ( vCount === 0 || fCount === 0 || Math.abs( thickness ) <= 1e-9 ) {

		return applyCorners( _buildGeometry( srcPos, srcIdx, srcTexture ), welded.paint );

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

	}

	const open = rim ? _findOpenEdges( srcIdx ) : new Uint32Array( 0 );
	let texture = null;

	if ( srcTexture !== null ) {

		const { uvs, corners, points } = srcTexture;
		const outUV = new Float32Array( uvs.length * 2 );
		outUV.set( uvs );
		outUV.set( uvs, uvs.length );
		texture = { uvs: outUV, corners: null, points: null };

		if ( corners !== null ) {

			texture.corners = _solidCorners( corners, points.length, open );
			texture.points = new Uint32Array( points.length * 2 );
			texture.points.set( points );
			texture.points.set( points.map( ( point ) => point + vCount ), points.length );

		}

	}

	const paint = takeCorners( welded.paint, _solidCorners( srcIdx.map( ( _, c ) => c ), 0, open ) );
	return applyCorners( _buildGeometry( outPos, _solidCorners( srcIdx, vCount, open ), texture ), paint );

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
 * Deterministic 3D integer lattice hash as in `modeling.smp`.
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
 * Deterministic 3D quintic value noise in `[0, 1]` as in `modeling.smp`.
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
 * Deterministic 3D fBm value noise in `[0, 1]` as in `modeling.smp`.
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
