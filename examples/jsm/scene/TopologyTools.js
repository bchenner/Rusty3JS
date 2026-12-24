/**
 * Studio-grade 3D mesh topology analysis, auto-repair, UV generation, and all-quad
 * procedural modeling library for Rusty3JS.
 *
 * Inspired by Pixar SubD, Blender modeling conventions, and recent topology research
 * (`QuadLoom`, `LCQRemesh`, `TopGen`), designed to eliminate UV-sphere pinching poles,
 * non-manifold edges, winding inversions, and zero-area slivers.
 *
 * Includes:
 * - {@link analyzeMeshTopology} — Spatial-welded manifold, winding, quad-pair, pole, and sliver audit
 * - {@link generateCleanUVs} — Distortion-minimized triplanar box, cylindrical, and spherical UV unwrap
 * - {@link repairMeshTopology} — One-call auto-repairer (weld, strip degenerates, unify winding & outward shells, optional Taubin smooth, crease-aware normals, UVs)
 * - {@link createQuadSphere} — Spherified-cube all-quad sphere (zero triangle poles, max valence 4)
 * - {@link createQuadLoft} — All-quad profile loft with automatic SubD support loops & Coons grid-fill caps
 * - {@link createQuadLathe} — Pole-safe all-quad surface of revolution with bend holding loops
 * - {@link createQuadExtrude} — Clean beveled 2D-to-3D extrusion with outward winding & box UVs
 * - {@link createQuadTube} — Twist-free parallel-transport (Bishop frame) all-quad tube with tapering
 * - {@link mirrorSymmetryMesh} — Blender-style Mirror Modifier with plane clipping & seam welding
 *
 * 100% WebGL + WebGPU safe (imports exclusively from `'three'` and `'./GeometryModifiers.js'`).
 *
 * @module TopologyTools
 */

import {
	BufferGeometry,
	CatmullRomCurve3,
	Float32BufferAttribute,
	Uint16BufferAttribute,
	Uint32BufferAttribute,
	Vector3
} from 'three';

import { smoothMesh } from './GeometryModifiers.js';
import { numberEdges, PairTable } from '../utils/FastEdges.js';
import { averageGroups, getPoints, weldPoints } from '../wasm/RustyWeld.js';
import { applyCorners, readCorners, takeCorners } from './CornerData.js';

const TWO_PI = Math.PI * 2.0;
const DEG_TO_RAD = Math.PI / 180.0;

// ---------------------------------------------------------------------------
// Internal Geometry & Spatial Welding Helpers
// ---------------------------------------------------------------------------

/**
 * Computes area-weighted smooth vertex normals from flat position and index buffers.
 *
 * @private
 * @param {Float32Array} positions - Flat vertex positions (`vCount * 3`).
 * @param {Uint32Array} indices - Flat triangle indices (`fCount * 3`).
 * @return {Float32Array} Normalized vertex normals (`vCount * 3`).
 */
function _computeSmoothNormals( positions, indices ) {

	const vCount = ( positions.length / 3 ) | 0;
	if ( vCount === 0 ) return new Float32Array( 0 );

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
 * Builds an indexed `BufferGeometry` from flat arrays and computes bounds and normals.
 *
 * @private
 * @param {Float32Array} positions - Vertex positions (`vCount * 3`).
 * @param {Uint32Array} indices - Triangle indices (`fCount * 3`).
 * @param {?Float32Array} [normals=null] - Precomputed unit normals (computed when `null`).
 * @param {?Float32Array} [uvs=null] - Optional UV attribute (`vCount * 2`).
 * @return {BufferGeometry} Constructed indexed geometry.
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

/**
 * Computes exact signed volume of a closed indexed triangle mesh relative to its centroid.
 *
 * @private
 * @param {Float32Array|Array<number>} positions - Flat vertex positions.
 * @param {Uint32Array|Array<number>} indices - Flat triangle indices.
 * @return {number} Signed volume (`> 0` indicates outward CCW orientation).
 */
function _computeSignedVolume( positions, indices ) {

	const fCount = ( indices.length / 3 ) | 0;
	const vCount = ( positions.length / 3 ) | 0;
	if ( fCount === 0 || vCount === 0 ) return 0;

	let cx = 0;
	let cy = 0;
	let cz = 0;

	for ( let i = 0; i < vCount; i ++ ) {

		const o = i * 3;
		cx += positions[ o ];
		cy += positions[ o + 1 ];
		cz += positions[ o + 2 ];

	}

	const invV = 1.0 / vCount;
	cx *= invV;
	cy *= invV;
	cz *= invV;

	let vol6 = 0;

	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const a3 = indices[ b ] * 3;
		const b3 = indices[ b + 1 ] * 3;
		const c3 = indices[ b + 2 ] * 3;

		const ax = positions[ a3 ] - cx;
		const ay = positions[ a3 + 1 ] - cy;
		const az = positions[ a3 + 2 ] - cz;

		const bx = positions[ b3 ] - cx;
		const by = positions[ b3 + 1 ] - cy;
		const bz = positions[ b3 + 2 ] - cz;

		const px = positions[ c3 ] - cx;
		const py = positions[ c3 + 1 ] - cy;
		const pz = positions[ c3 + 2 ] - cz;

		vol6 += ax * ( by * pz - bz * py ) + ay * ( bz * px - bx * pz ) + az * ( bx * py - by * px );

	}

	return vol6 / 6.0;

}

/**
 * Reverses triangle winding in place and optionally negates precomputed normals.
 *
 * @private
 * @param {Uint32Array|Array<number>} indices - Flat triangle index buffer.
 * @param {?Float32Array} [normals=null] - Optional normal buffer to invert.
 */
function _flipWindingInPlace( indices, normals = null ) {

	const fCount = ( indices.length / 3 ) | 0;

	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const tmp = indices[ b + 1 ];
		indices[ b + 1 ] = indices[ b + 2 ];
		indices[ b + 2 ] = tmp;

	}

	if ( normals ) {

		for ( let i = 0; i < normals.length; i ++ ) {

			normals[ i ] = - normals[ i ];

		}

	}

}

/**
 * Returns the next corner of the same triangle.
 *
 * @private
 * @param {number} corner - A corner, three for each triangle.
 * @return {number} The next one.
 */
function _nextCorner( corner ) {

	return corner % 3 === 2 ? corner - 2 : corner + 1;

}

/**
 * Computes the length of a vector, several times faster than `Math.hypot()`.
 *
 * @private
 * @param {number} x - The x component.
 * @param {number} y - The y component.
 * @param {number} z - The z component.
 * @return {number} The length.
 */
function _length( x, y, z ) {

	return Math.sqrt( x * x + y * y + z * z );

}

/**
 * Spatially welds vertices within Euclidean distance `tolerance` using a 27-neighbor
 * spatial hash grid so seam vertices straddling quantization boundaries still merge cleanly.
 * Preserves ALL input triangles (including collapsed/degenerate ones) so callers can inspect
 * or filter them explicitly.
 *
 * @private
 * @param {BufferGeometry} geometry - Source geometry.
 * @param {number} [tolerance=1e-5] - Spatial merge distance (`<= 0` disables merging).
 * @return {{ positions: Float32Array, indices: Uint32Array, uvs: ?Float32Array, remap: Uint32Array, srcVertexCount: number, weldedVertexCount: number }} Welded buffers.
 */
function _weldSpatialBuffers( geometry, tolerance = 1e-5 ) {

	const posAttr = geometry && geometry.attributes ? geometry.attributes.position : null;

	if ( ! posAttr || posAttr.count === 0 ) {

		return {
			positions: new Float32Array( 0 ),
			indices: new Uint32Array( 0 ),
			uvs: null,
			remap: new Uint32Array( 0 ),
			srcVertexCount: 0,
			weldedVertexCount: 0
		};

	}

	const srcCount = posAttr.count;
	const uvAttr = geometry.attributes.uv && geometry.attributes.uv.count === srcCount
		? geometry.attributes.uv
		: null;
	const idxAttr = geometry.index;
	const srcIdxCount = idxAttr ? idxAttr.count : srcCount;
	const triCount = ( srcIdxCount / 3 ) | 0;

	if ( ! ( tolerance > 0 ) ) {

		const positions = new Float32Array( srcCount * 3 );
		const remap = new Uint32Array( srcCount );

		for ( let i = 0; i < srcCount; i ++ ) {

			const o = i * 3;
			positions[ o ] = posAttr.getX( i );
			positions[ o + 1 ] = posAttr.getY( i );
			positions[ o + 2 ] = posAttr.getZ( i );
			remap[ i ] = i;

		}

		let uvs = null;

		if ( uvAttr ) {

			uvs = new Float32Array( srcCount * 2 );

			for ( let i = 0; i < srcCount; i ++ ) {

				uvs[ i * 2 ] = uvAttr.getX( i );
				uvs[ i * 2 + 1 ] = uvAttr.getY( i );

			}

		}

		const indices = new Uint32Array( triCount * 3 );

		for ( let i = 0; i < triCount * 3; i ++ ) {

			indices[ i ] = idxAttr ? idxAttr.getX( i ) : i;

		}

		return {
			positions,
			indices,
			uvs,
			remap,
			srcVertexCount: srcCount,
			weldedVertexCount: srcCount
		};

	}

	const points = getPoints( posAttr );
	const { groups: remap, count: uniqueCount } = weldPoints( points, tolerance );
	const positions = averageGroups( points, 3, remap, uniqueCount );
	const uvs = uvAttr ? new Float32Array( uniqueCount * 2 ) : null;

	if ( uvs ) {

		for ( let i = 0, id = 0; id < uniqueCount; i ++ ) {

			if ( remap[ i ] !== id ) continue;

			// first vertex of the group
			uvs[ id * 2 ] = uvAttr.getX( i );
			uvs[ id * 2 + 1 ] = uvAttr.getY( i );
			id ++;

		}

	}

	const indices = new Uint32Array( triCount * 3 );

	for ( let t = 0; t < triCount; t ++ ) {

		const b = t * 3;
		indices[ b ] = remap[ idxAttr ? idxAttr.getX( b ) : b ];
		indices[ b + 1 ] = remap[ idxAttr ? idxAttr.getX( b + 1 ) : b + 1 ];
		indices[ b + 2 ] = remap[ idxAttr ? idxAttr.getX( b + 2 ) : b + 2 ];

	}

	return {
		positions,
		indices,
		uvs,
		remap,
		srcVertexCount: srcCount,
		weldedVertexCount: uniqueCount
	};

}

/**
 * Computes crease-aware normals (Blender *Shade Smooth by Angle*): keeps vertices shared
 * across smooth faces and splits vertices only across edges whose dihedral angle exceeds
 * `creaseAngle` degrees.
 *
 * @private
 * @param {Float32Array} positions - Welded vertex positions (`vCount * 3`).
 * @param {Uint32Array} indices - Triangle indices (`fCount * 3`).
 * @param {number} [creaseAngle=45] - Hard-edge crease angle threshold in degrees.
 * @param {?Float32Array} [uvs=null] - Optional UV attribute per welded vertex (`vCount * 2`).
 * @return {{ positions: Float32Array, indices: Uint32Array, normals: Float32Array, uvs: ?Float32Array }} Split buffers.
 */
function _computeCreaseAwareBuffers( positions, indices, creaseAngle = 45, uvs = null ) {

	const vCount = ( positions.length / 3 ) | 0;
	const fCount = ( indices.length / 3 ) | 0;

	if ( vCount === 0 || fCount === 0 ) {

		return {
			positions: new Float32Array( positions ),
			indices: new Uint32Array( indices ),
			normals: new Float32Array( positions.length ),
			uvs: uvs ? new Float32Array( uvs ) : null
		};

	}

	if ( creaseAngle >= 180 ) {

		return {
			positions: new Float32Array( positions ),
			indices: new Uint32Array( indices ),
			normals: _computeSmoothNormals( positions, indices ),
			uvs: uvs ? new Float32Array( uvs ) : null
		};

	}

	// Precompute unit face normals and double-areas (cross magnitudes)
	const faceNx = new Float64Array( fCount );
	const faceNy = new Float64Array( fCount );
	const faceNz = new Float64Array( fCount );
	const faceWeight = new Float64Array( fCount );

	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const ia = indices[ b ];
		const ib = indices[ b + 1 ];
		const ic = indices[ b + 2 ];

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
		const len = Math.sqrt( nx * nx + ny * ny + nz * nz );

		if ( len > 1e-12 ) {

			const inv = 1.0 / len;
			faceNx[ t ] = nx * inv;
			faceNy[ t ] = ny * inv;
			faceNz[ t ] = nz * inv;
			faceWeight[ t ] = len;

		} else {

			faceNx[ t ] = 0;
			faceNy[ t ] = 1;
			faceNz[ t ] = 0;
			faceWeight[ t ] = 1e-12;

		}

	}

	// The corners at each vertex: those of vertex v are vertCorners[ starts[ v ] ] to vertCorners[ starts[ v + 1 ] - 1 ]
	const starts = new Uint32Array( vCount + 1 );
	for ( let i = 0; i < fCount * 3; i ++ ) starts[ indices[ i ] + 1 ] ++;

	let maxCorners = 0;

	for ( let v = 0; v < vCount; v ++ ) {

		maxCorners = Math.max( maxCorners, starts[ v + 1 ] );
		starts[ v + 1 ] += starts[ v ];

	}

	const vertCorners = new Uint32Array( fCount * 3 );
	const ends = starts.slice();
	for ( let i = 0; i < fCount * 3; i ++ ) vertCorners[ ends[ indices[ i ] ] ++ ] = i;

	const cosThreshold = creaseAngle <= 0 ? 1.0001 : Math.cos( creaseAngle * DEG_TO_RAD );

	// There are at most as many new vertices as corners
	const outPos = new Float32Array( fCount * 9 );
	const outNorm = new Float32Array( fCount * 9 );
	const outUV = uvs ? new Float32Array( fCount * 6 ) : null;
	const outIdx = new Uint32Array( fCount * 3 );
	let outCount = 0;

	const visited = new Uint8Array( maxCorners );
	const group = new Uint32Array( maxCorners );

	for ( let v = 0; v < vCount; v ++ ) {

		const begin = starts[ v ];
		const kCount = starts[ v + 1 ] - begin;
		visited.fill( 0, 0, kCount );

		// Quick check: are all faces at the vertex within creaseAngle of the first one?
		let allSmooth = kCount === 1 || creaseAngle > 0;
		const refF = kCount > 0 ? ( vertCorners[ begin ] / 3 ) | 0 : 0;

		for ( let i = 1; i < kCount && allSmooth; i ++ ) {

			const fi = ( vertCorners[ begin + i ] / 3 ) | 0;
			const dot = faceNx[ refF ] * faceNx[ fi ] + faceNy[ refF ] * faceNy[ fi ] + faceNz[ refF ] * faceNz[ fi ];
			if ( dot < cosThreshold ) allSmooth = false;

		}

		// Cluster the faces into smooth groups via BFS over smooth dihedral neighbors
		for ( let start = 0; start < kCount; start ++ ) {

			if ( visited[ start ] ) continue;

			let groupSize = 0;

			if ( allSmooth ) {

				while ( groupSize < kCount ) group[ groupSize ] = groupSize ++;
				visited.fill( 1, 0, kCount );

			} else {

				group[ groupSize ++ ] = start;
				visited[ start ] = 1;

			}

			for ( let head = 0; ! allSmooth && creaseAngle > 0 && head < groupSize; head ++ ) {

				const curF = ( vertCorners[ begin + group[ head ] ] / 3 ) | 0;
				const cnx = faceNx[ curF ];
				const cny = faceNy[ curF ];
				const cnz = faceNz[ curF ];

				for ( let other = 0; other < kCount; other ++ ) {

					if ( visited[ other ] ) continue;
					const othF = ( vertCorners[ begin + other ] / 3 ) | 0;
					const dot = cnx * faceNx[ othF ] + cny * faceNy[ othF ] + cnz * faceNz[ othF ];

					if ( dot >= cosThreshold ) {

						visited[ other ] = 1;
						group[ groupSize ++ ] = other;

					}

				}

			}

			let sx = 0;
			let sy = 0;
			let sz = 0;

			for ( let g = 0; g < groupSize; g ++ ) {

				const corner = vertCorners[ begin + group[ g ] ];
				const fi = ( corner / 3 ) | 0;
				const w = faceWeight[ fi ];
				sx += faceNx[ fi ] * w;
				sy += faceNy[ fi ] * w;
				sz += faceNz[ fi ] * w;
				outIdx[ corner ] = outCount;

			}

			const nLen = Math.sqrt( sx * sx + sy * sy + sz * sz );
			const inv = nLen > 1e-12 ? 1.0 / nLen : 0;
			const o = outCount * 3;

			outPos[ o ] = positions[ v * 3 ];
			outPos[ o + 1 ] = positions[ v * 3 + 1 ];
			outPos[ o + 2 ] = positions[ v * 3 + 2 ];
			outNorm[ o ] = inv > 0 ? sx * inv : 0;
			outNorm[ o + 1 ] = inv > 0 ? sy * inv : 1;
			outNorm[ o + 2 ] = inv > 0 ? sz * inv : 0;

			if ( outUV ) {

				outUV[ outCount * 2 ] = uvs[ v * 2 ];
				outUV[ outCount * 2 + 1 ] = uvs[ v * 2 + 1 ];

			}

			outCount ++;

		}

	}

	return {
		positions: outPos.slice( 0, outCount * 3 ),
		indices: outIdx,
		normals: outNorm.slice( 0, outCount * 3 ),
		uvs: outUV ? outUV.slice( 0, outCount * 2 ) : null
	};

}

// ---------------------------------------------------------------------------
// 1. Mesh Topology Analysis
// ---------------------------------------------------------------------------

/**
 * Converts a numeric topology score (`0..100`) into a studio letter grade.
 *
 * @private
 * @param {number} score - Score in `[0, 100]`.
 * @return {string} Grade string (`'A+' | 'A' | 'B' | 'C' | 'D' | 'F'`).
 */
function _scoreToGrade( score ) {

	if ( score >= 95 ) return 'A+';
	if ( score >= 88 ) return 'A';
	if ( score >= 78 ) return 'B';
	if ( score >= 65 ) return 'C';
	if ( score >= 50 ) return 'D';
	return 'F';

}

/**
 * Computes aspect-ratio percentile statistics from an array of triangle aspect ratios.
 *
 * @private
 * @param {ArrayLike<number>} ratios - Per-triangle `maxEdge / altitude` values.
 * @param {number} sliverThreshold - Ratio above which a triangle counts as a sliver.
 * @return {{ median: number, p95: number, max: number, sliverCount: number }} Aspect ratio summary.
 */
function _summarizeAspectRatios( ratios, sliverThreshold ) {

	const n = ratios.length;
	if ( n === 0 ) return { median: 0, p95: 0, max: 0, sliverCount: 0 };

	const sorted = new Float64Array( ratios ).sort();
	const mid = Math.floor( n * 0.5 );
	const median = ( n % 2 === 1 ) ? sorted[ mid ] : 0.5 * ( sorted[ mid - 1 ] + sorted[ mid ] );
	const p95Idx = Math.min( n - 1, Math.floor( ( n - 1 ) * 0.95 ) );
	const p95 = sorted[ p95Idx ];
	const max = sorted[ n - 1 ];

	let sliverCount = 0;

	for ( let i = 0; i < n; i ++ ) {

		if ( sorted[ i ] > sliverThreshold ) sliverCount ++;

	}

	return {
		median: Math.round( median * 1000 ) / 1000,
		p95: Math.round( p95 * 1000 ) / 1000,
		max: Math.round( max * 1000 ) / 1000,
		sliverCount
	};

}

/**
 * Evaluates score, letter grade, pass flag, issues, and agent-actionable suggestions
 * from aggregated topology counts.
 *
 * @private
 * @param {Object} metrics - Aggregated mesh topology metrics.
 * @param {Object} options - Analysis options.
 * @return {{ score: number, grade: string, passed: boolean, issues: Array<Object>, suggestions: Array<string> }} Audit evaluation.
 */
function _evaluateTopologyScore( metrics, options ) {

	const issues = [];
	const suggestions = [];
	let score = 100;

	if ( metrics.triangleCount === 0 ) {

		issues.push( {
			severity: 'error',
			code: 'EMPTY_MESH',
			message: 'Mesh contains zero triangles.',
			fixHint: 'Provide a non-empty BufferGeometry or Object3D with at least one Mesh.'
		} );
		suggestions.push( 'Populate the geometry with valid triangles before studio export.' );

		return {
			score: 0,
			grade: 'F',
			passed: false,
			issues,
			suggestions
		};

	}

	if ( metrics.nonManifoldEdges > 0 ) {

		const penalty = Math.min( 40, 18 + metrics.nonManifoldEdges * 5 );
		score -= penalty;
		issues.push( {
			severity: 'error',
			code: 'NON_MANIFOLD_EDGES',
			message: `Detected ${ metrics.nonManifoldEdges } non-manifold edge(s) shared by more than 2 faces.`,
			fixHint: 'Remove overlapping T-junction faces or run repairMeshTopology() to clean duplicate faces.'
		} );
		suggestions.push( 'Eliminate non-manifold edges so subdivision, shadows, and booleans behave deterministically.' );

	}

	if ( metrics.degenerateTriangles > 0 ) {

		const frac = metrics.degenerateTriangles / metrics.triangleCount;
		const penalty = Math.min( 30, 12 + Math.ceil( frac * 60 ) );
		score -= penalty;
		issues.push( {
			severity: 'error',
			code: 'DEGENERATE_TRIANGLES',
			message: `Detected ${ metrics.degenerateTriangles } degenerate zero-area triangle(s).`,
			fixHint: 'Run repairMeshTopology( geometry, { removeDegenerates: true } ) to strip zero-area slivers.'
		} );
		suggestions.push( 'Strip degenerate triangles with repairMeshTopology() to avoid NaN normals and shadow acne.' );

	}

	if ( metrics.windingInconsistencies > 0 ) {

		const frac = metrics.windingInconsistencies / Math.max( 1, metrics.manifoldEdges );
		const penalty = Math.min( 30, 12 + Math.ceil( frac * 55 ) );
		score -= penalty;
		issues.push( {
			severity: 'error',
			code: 'INCONSISTENT_WINDING',
			message: `Detected ${ metrics.windingInconsistencies } manifold edge(s) with flipped face winding.`,
			fixHint: 'Run repairMeshTopology( geometry, { unifyWinding: true } ) to align all face normals consistently.'
		} );
		suggestions.push( 'Unify triangle winding across manifold edges with repairMeshTopology({ unifyWinding: true }).' );

	}

	if ( metrics.boundaryEdges > 0 && ! options.expectOpen ) {

		const totalEdges = Math.max( 1, metrics.manifoldEdges + metrics.boundaryEdges );
		const penalty = Math.min( 15, 4 + Math.ceil( ( metrics.boundaryEdges / totalEdges ) * 18 ) );
		score -= penalty;
		issues.push( {
			severity: 'warning',
			code: 'OPEN_BOUNDARIES',
			message: `Mesh is not watertight (${ metrics.boundaryEdges } open boundary edge(s)).`,
			fixHint: 'Cap open holes, apply solidifyMesh(), or verify intentional open-shell geometry.'
		} );
		suggestions.push( 'Close open boundary loops or solidify thin shells for watertight GI and refraction.' );

	}

	if ( metrics.poles.highValence > 0 ) {

		const severe = metrics.poles.maxValence >= 8;
		const penalty = severe
			? Math.min( 12, 3 + metrics.poles.highValence * 2 )
			: Math.min( 4, metrics.poles.highValence );
		score -= penalty;
		issues.push( {
			severity: severe ? 'warning' : 'info',
			code: 'HIGH_VALENCE_POLES',
			message: `Detected ${ metrics.poles.highValence } high-valence pole(s) (max valence ${ metrics.poles.maxValence }).`,
			fixHint: 'Replace UV-sphere/fan poles with all-quad primitives such as createQuadSphere() or Coons grid-fill caps.'
		} );
		suggestions.push( 'Eliminate high-valence poles using createQuadSphere(), createQuadLoft(), or createQuadLathe().' );

	}

	if ( metrics.quadRatio < 0.5 ) {

		const penalty = Math.round( ( 0.5 - metrics.quadRatio ) * 16 );
		score -= penalty;
		issues.push( {
			severity: 'info',
			code: 'LOW_QUAD_RATIO',
			message: `Low estimated quad ratio (${ Math.round( metrics.quadRatio * 100 ) }%).`,
			fixHint: 'Author assets with all-quad generators (createQuadSphere, createQuadLoft, createQuadLathe, createQuadTube).'
		} );
		suggestions.push( 'Increase quad dominance for cleaner Catmull-Clark subdivision and silhouette shading.' );

	}

	const sliverFrac = metrics.aspectRatio.sliverCount / Math.max( 1, metrics.triangleCount );

	if ( metrics.aspectRatio.sliverCount > 0 && ( sliverFrac > 0.08 || metrics.aspectRatio.max > 60 ) ) {

		const penalty = Math.min( 8, Math.ceil( sliverFrac * 16 ) );
		score -= penalty;
		issues.push( {
			severity: sliverFrac > 0.25 ? 'warning' : 'info',
			code: 'SLIVER_TRIANGLES',
			message: `Found ${ metrics.aspectRatio.sliverCount } high-aspect-ratio triangle(s) (p95=${ metrics.aspectRatio.p95 }, max=${ metrics.aspectRatio.max }).`,
			fixHint: 'Add supporting edge loops or balance segment density to reduce thin sliver triangles.'
		} );
		suggestions.push( 'Balance edge-loop spacing to avoid thin sliver triangles.' );

	}

	if ( ! metrics.hasNormals ) {

		score -= 8;
		issues.push( {
			severity: 'warning',
			code: 'MISSING_NORMALS',
			message: 'Geometry is missing vertex normals.',
			fixHint: 'Run repairMeshTopology() or computeVertexNormals() to generate shading normals.'
		} );
		suggestions.push( 'Generate crease-aware vertex normals via repairMeshTopology().' );

	}

	if ( ! metrics.hasUVs ) {

		score -= 7;
		issues.push( {
			severity: 'warning',
			code: 'MISSING_UVS',
			message: 'Geometry is missing texture UV coordinates.',
			fixHint: 'Run generateCleanUVs( geometry ) to create distortion-minimized UVs.'
		} );
		suggestions.push( 'Generate clean triplanar UVs with generateCleanUVs().' );

	}

	score = Math.max( 0, Math.min( 100, Math.round( score ) ) );
	const grade = _scoreToGrade( score );
	const passed = score >= 70 && metrics.nonManifoldEdges === 0 && metrics.degenerateTriangles === 0;

	return { score, grade, passed, issues, suggestions };

}

/**
 * Analyzes a single `BufferGeometry` and returns raw metrics plus full topology report.
 *
 * @private
 * @param {BufferGeometry} geometry - Target geometry.
 * @param {Object} options - Analysis options.
 * @param {?Object} [welded=null] - What `_weldSpatialBuffers()` returned for the geometry and `options.weldTolerance`, if known.
 * @return {{ report: Object, aspectRatios: Float64Array }} Report and raw triangle aspect ratios.
 */
function _analyzeSingleGeometry( geometry, options, welded = null ) {

	const weldTolerance = options.weldTolerance !== undefined ? options.weldTolerance : 1e-5;
	const degenerateAreaThreshold = options.degenerateAreaThreshold !== undefined ? options.degenerateAreaThreshold : 1e-10;
	const maxQuadDihedralDeg = options.maxQuadDihedralDeg !== undefined ? options.maxQuadDihedralDeg : 38;
	const sliverThreshold = options.sliverThreshold !== undefined ? options.sliverThreshold : 15;

	const posAttr = geometry && geometry.attributes ? geometry.attributes.position : null;
	const vertexCount = posAttr ? posAttr.count : 0;
	const hasNormals = Boolean( geometry && geometry.attributes && geometry.attributes.normal && geometry.attributes.normal.count === vertexCount && vertexCount > 0 );
	const hasUVs = Boolean( geometry && geometry.attributes && geometry.attributes.uv && geometry.attributes.uv.count === vertexCount && vertexCount > 0 );

	if ( welded === null ) welded = _weldSpatialBuffers( geometry, weldTolerance );
	const positions = welded.positions;
	const indices = welded.indices;
	const weldedVertexCount = welded.weldedVertexCount;
	const triangleCount = ( indices.length / 3 ) | 0;

	// Triangles with three different, finite points, in their order
	const corners = new Uint32Array( triangleCount * 3 );
	const faceNx = new Float64Array( triangleCount );
	const faceNy = new Float64Array( triangleCount );
	const faceNz = new Float64Array( triangleCount );
	const faceValid = new Uint8Array( triangleCount );
	let faceCount = 0;

	const aspectRatios = new Float64Array( triangleCount );
	let aspectRatioCount = 0;
	let degenerateTriangles = 0;

	for ( let t = 0; t < triangleCount; t ++ ) {

		const b = t * 3;
		const ia = indices[ b ];
		const ib = indices[ b + 1 ];
		const ic = indices[ b + 2 ];

		if ( ia === ib || ib === ic || ic === ia ) {

			degenerateTriangles ++;
			continue;

		}

		const a3 = ia * 3;
		const b3 = ib * 3;
		const c3 = ic * 3;

		const ax = positions[ a3 ];
		const ay = positions[ a3 + 1 ];
		const az = positions[ a3 + 2 ];
		const bx = positions[ b3 ];
		const by = positions[ b3 + 1 ];
		const bz = positions[ b3 + 2 ];
		const cx = positions[ c3 ];
		const cy = positions[ c3 + 1 ];
		const cz = positions[ c3 + 2 ];

		if (
			! Number.isFinite( ax ) || ! Number.isFinite( ay ) || ! Number.isFinite( az ) ||
			! Number.isFinite( bx ) || ! Number.isFinite( by ) || ! Number.isFinite( bz ) ||
			! Number.isFinite( cx ) || ! Number.isFinite( cy ) || ! Number.isFinite( cz )
		) {

			degenerateTriangles ++;
			continue;

		}

		const abx = bx - ax;
		const aby = by - ay;
		const abz = bz - az;
		const acx = cx - ax;
		const acy = cy - ay;
		const acz = cz - az;
		const bcx = cx - bx;
		const bcy = cy - by;
		const bcz = cz - bz;

		const nx = aby * acz - abz * acy;
		const ny = abz * acx - abx * acz;
		const nz = abx * acy - aby * acx;
		const doubleArea = Math.sqrt( nx * nx + ny * ny + nz * nz );
		const area = 0.5 * doubleArea;

		const f = faceCount ++;
		corners[ f * 3 ] = ia;
		corners[ f * 3 + 1 ] = ib;
		corners[ f * 3 + 2 ] = ic;

		if ( area < degenerateAreaThreshold ) {

			degenerateTriangles ++;
			continue;

		}

		faceValid[ f ] = 1;
		const invDA = 1.0 / doubleArea;
		faceNx[ f ] = nx * invDA;
		faceNy[ f ] = ny * invDA;
		faceNz[ f ] = nz * invDA;

		const l0 = _length( abx, aby, abz );
		const l1 = _length( bcx, bcy, bcz );
		const l2 = _length( acx, acy, acz );
		const maxEdge = Math.max( l0, l1, l2 );
		const altitude = doubleArea / maxEdge;
		if ( altitude > 1e-12 ) {

			aspectRatios[ aspectRatioCount ++ ] = maxEdge / altitude;

		}

	}

	let manifoldEdges = 0;
	let boundaryEdges = 0;
	let nonManifoldEdges = 0;
	let windingInconsistencies = 0;

	const cosMaxDihedral = Math.cos( maxQuadDihedralDeg * DEG_TO_RAD );
	const { count: edgeCount, uses, first, second } = numberEdges( corners.subarray( 0, faceCount * 3 ) );

	// Pairs of triangles that could be quads
	const candidateEdges = new Uint32Array( edgeCount );
	const candidateScores = new Float64Array( edgeCount );
	let candidateCount = 0;

	for ( let e = 0; e < edgeCount; e ++ ) {

		const cnt = uses[ e ];

		if ( cnt === 1 ) {

			boundaryEdges ++;

		} else if ( cnt === 2 ) {

			manifoldEdges ++;

			// The first triangle uses the edge from q0 to q2 and the second one from q2 to q0: quad (q0, q1, q2, q3)
			const h0 = first[ e ];
			const h1 = second[ e ];
			const q0 = corners[ h0 ];
			const q2 = corners[ _nextCorner( h0 ) ];

			if ( corners[ h1 ] === q0 ) {

				windingInconsistencies ++;
				continue;

			}

			const t0 = ( h0 / 3 ) | 0;
			const t1 = ( h1 / 3 ) | 0;
			if ( ! faceValid[ t0 ] || ! faceValid[ t1 ] ) continue;

			const n0x = faceNx[ t0 ];
			const n0y = faceNy[ t0 ];
			const n0z = faceNz[ t0 ];
			const n1x = faceNx[ t1 ];
			const n1y = faceNy[ t1 ];
			const n1z = faceNz[ t1 ];

			const dotN = n0x * n1x + n0y * n1y + n0z * n1z;
			if ( dotN < cosMaxDihedral ) continue;

			const q1 = corners[ _nextCorner( _nextCorner( h1 ) ) ];
			const q3 = corners[ _nextCorner( _nextCorner( h0 ) ) ];

			if ( q1 === q3 || q1 === q0 || q1 === q2 || q3 === q0 || q3 === q2 ) continue;

			const p0 = q0 * 3;
			const p1 = q1 * 3;
			const p2 = q2 * 3;
			const p3 = q3 * 3;

			const ax = positions[ p0 ];
			const ay = positions[ p0 + 1 ];
			const az = positions[ p0 + 2 ];
			const bx = positions[ p1 ];
			const by = positions[ p1 + 1 ];
			const bz = positions[ p1 + 2 ];
			const cx = positions[ p2 ];
			const cy = positions[ p2 + 1 ];
			const cz = positions[ p2 + 2 ];
			const dx = positions[ p3 ];
			const dy = positions[ p3 + 1 ];
			const dz = positions[ p3 + 2 ];

			const e0x = bx - ax;
			const e0y = by - ay;
			const e0z = bz - az;
			const e1x = cx - bx;
			const e1y = cy - by;
			const e1z = cz - bz;
			const e2x = dx - cx;
			const e2y = dy - cy;
			const e2z = dz - cz;
			const e3x = ax - dx;
			const e3y = ay - dy;
			const e3z = az - dz;

			const l0 = _length( e0x, e0y, e0z );
			const l1 = _length( e1x, e1y, e1z );
			const l2 = _length( e2x, e2y, e2z );
			const l3 = _length( e3x, e3y, e3z );
			if ( l0 < 1e-10 || l1 < 1e-10 || l2 < 1e-10 || l3 < 1e-10 ) continue;

			// Average normal for convexity check
			const anx = n0x + n1x;
			const any = n0y + n1y;
			const anz = n0z + n1z;

			const c0 = ( e0y * e1z - e0z * e1y ) * anx + ( e0z * e1x - e0x * e1z ) * any + ( e0x * e1y - e0y * e1x ) * anz;
			const c1 = ( e1y * e2z - e1z * e2y ) * anx + ( e1z * e2x - e1x * e2z ) * any + ( e1x * e2y - e1y * e2x ) * anz;
			const c2 = ( e2y * e3z - e2z * e3y ) * anx + ( e2z * e3x - e2x * e3z ) * any + ( e2x * e3y - e2y * e3x ) * anz;
			const c3 = ( e3y * e0z - e3z * e0y ) * anx + ( e3z * e0x - e3x * e0z ) * any + ( e3x * e0y - e3y * e0x ) * anz;

			if ( c0 <= 0 || c1 <= 0 || c2 <= 0 || c3 <= 0 ) continue;

			// Corner right-angle fidelity: |cos(cornerAngle)| near 0 for rectangular/trapezoidal quads
			const cos0 = Math.abs( ( - e3x * e0x - e3y * e0y - e3z * e0z ) / ( l3 * l0 ) );
			const cos1 = Math.abs( ( - e0x * e1x - e0y * e1y - e0z * e1z ) / ( l0 * l1 ) );
			const cos2 = Math.abs( ( - e1x * e2x - e1y * e2y - e1z * e2z ) / ( l1 * l2 ) );
			const cos3 = Math.abs( ( - e2x * e3x - e2y * e3y - e2z * e3z ) / ( l2 * l3 ) );
			const meanAbsCos = 0.25 * ( cos0 + cos1 + cos2 + cos3 );

			const lDiag = _length( cx - ax, cy - ay, cz - az );
			const avgOuter = 0.25 * ( l0 + l1 + l2 + l3 );
			const diagRatio = lDiag / avgOuter;

			// Reject equilateral-triangle rhombuses (60/120 deg with diagRatio ~1.0 & meanAbsCos ~0.5)
			if ( meanAbsCos > 0.48 && diagRatio < 1.15 ) continue;
			if ( diagRatio < 0.78 ) continue;

			const sym02 = Math.min( l0, l2 ) / Math.max( l0, l2 );
			const sym13 = Math.min( l1, l3 ) / Math.max( l1, l3 );
			const symmetry = 0.5 * ( sym02 + sym13 );
			const angleScore = 1.0 - meanAbsCos;
			const diagBonus = Math.min( 1.6, diagRatio );

			const quadScore = dotN * 2.2 + angleScore * 2.6 + diagBonus * 1.5 + symmetry * 0.5;
			candidateEdges[ candidateCount ] = e;
			candidateScores[ candidateCount ++ ] = quadScore;

		} else if ( cnt > 2 ) {

			nonManifoldEdges ++;

		}

	}

	// Greedy maximum-weight matching of triangle pairs into quads
	const order = new Uint32Array( candidateCount );
	for ( let i = 0; i < candidateCount; i ++ ) order[ i ] = i;
	order.sort( ( a, b ) => candidateScores[ b ] - candidateScores[ a ] );

	const triMatched = new Uint8Array( faceCount );
	const hiddenDiagonalEdge = new Uint8Array( edgeCount );
	let estimatedQuadCount = 0;

	for ( let i = 0; i < candidateCount; i ++ ) {

		const e = candidateEdges[ order[ i ] ];
		const t0 = ( first[ e ] / 3 ) | 0;
		const t1 = ( second[ e ] / 3 ) | 0;
		if ( triMatched[ t0 ] || triMatched[ t1 ] ) continue;
		triMatched[ t0 ] = 1;
		triMatched[ t1 ] = 1;
		hiddenDiagonalEdge[ e ] = 1;
		estimatedQuadCount ++;

	}

	const validTriCount = Math.max( 0, triangleCount - degenerateTriangles );
	const quadRatio = validTriCount > 0 ? Math.min( 1.0, ( estimatedQuadCount * 2 ) / validTriCount ) : 0;

	// Compute vertex valence on the quad/polygon edge graph (excluding hidden internal quad diagonals)
	const valence = new Uint32Array( weldedVertexCount );
	const referenced = new Uint8Array( weldedVertexCount );

	for ( let e = 0; e < edgeCount; e ++ ) {

		const u = corners[ first[ e ] ];
		const v = corners[ _nextCorner( first[ e ] ) ];
		referenced[ u ] = 1;
		referenced[ v ] = 1;

		if ( hiddenDiagonalEdge[ e ] ) continue;
		valence[ u ] ++;
		valence[ v ] ++;

	}

	let regular = 0;
	let valence3 = 0;
	let valence5 = 0;
	let highValence = 0;
	let maxValence = 0;
	const highValencePositions = [];

	for ( let v = 0; v < weldedVertexCount; v ++ ) {

		if ( ! referenced[ v ] ) continue;
		const val = valence[ v ];
		if ( val > maxValence ) maxValence = val;

		if ( val === 4 ) {

			regular ++;

		} else if ( val === 3 ) {

			valence3 ++;

		} else if ( val === 5 ) {

			valence5 ++;

		} else if ( val > 5 ) {

			highValence ++;

			if ( highValencePositions.length < 128 ) {

				const o = v * 3;
				highValencePositions.push( [ positions[ o ], positions[ o + 1 ], positions[ o + 2 ] ] );

			}

		}

	}

	const poles = {
		regular,
		valence3,
		valence5,
		highValence,
		maxValence,
		highValencePositions
	};

	const aspectRatio = _summarizeAspectRatios( aspectRatios.subarray( 0, aspectRatioCount ), sliverThreshold );
	const isWatertight = boundaryEdges === 0 && nonManifoldEdges === 0 && triangleCount > 0;

	const metrics = {
		vertexCount,
		weldedVertexCount,
		triangleCount,
		estimatedQuadCount,
		quadRatio: Math.round( quadRatio * 10000 ) / 10000,
		manifoldEdges,
		boundaryEdges,
		nonManifoldEdges,
		isWatertight,
		degenerateTriangles,
		windingInconsistencies,
		poles,
		aspectRatio,
		hasNormals,
		hasUVs
	};

	const evaluation = _evaluateTopologyScore( metrics, options );

	return {
		report: {
			...metrics,
			...evaluation
		},
		aspectRatios: aspectRatios.subarray( 0, aspectRatioCount )
	};

}

/**
 * Inspects true topological health of a `BufferGeometry` or `Object3D` hierarchy by spatially
 * welding vertices (immune to UV-seam splits), checking manifoldness, watertightness, face
 * winding consistency, degenerate slivers, quad dominance, quad-graph pole valences, and
 * triangle aspect ratios.
 *
 * @param {BufferGeometry|Object3D} geometryOrObject - Input `BufferGeometry` or `Object3D`.
 * @param {Object} [options={}] - Analysis configuration.
 * @param {number} [options.weldTolerance=1e-5] - Spatial vertex weld tolerance for connectivity analysis.
 * @param {number} [options.degenerateAreaThreshold=1e-10] - Area threshold below which a triangle is degenerate.
 * @param {number} [options.maxQuadDihedralDeg=38] - Maximum dihedral angle (degrees) for pairing coplanar triangles into quads.
 * @param {number} [options.sliverThreshold=15] - Aspect ratio threshold above which a triangle counts as a sliver.
 * @param {boolean} [options.expectOpen=false] - Suppresses open-boundary penalty for intentional open shells.
 * @return {Object} Comprehensive topology audit report including score (`0..100`), grade, pass status, issues, and suggestions.
 */
export function analyzeMeshTopology( geometryOrObject, options = {} ) {

	const opts = options || {};

	if ( geometryOrObject && geometryOrObject.isObject3D === true ) {

		const meshes = [];
		geometryOrObject.traverse( ( node ) => {

			if ( node.isMesh === true && node.geometry ) {

				meshes.push( node );

			}

		} );

		if ( meshes.length === 0 ) {

			const empty = _analyzeSingleGeometry( new BufferGeometry(), opts );
			return {
				...empty.report,
				meshCount: 0,
				perMesh: []
			};

		}

		if ( meshes.length === 1 ) {

			const single = _analyzeSingleGeometry( meshes[ 0 ].geometry, opts );
			return {
				...single.report,
				meshCount: 1,
				perMesh: [ { name: meshes[ 0 ].name || 'mesh_0', ...single.report } ]
			};

		}

		let vertexCount = 0;
		let weldedVertexCount = 0;
		let triangleCount = 0;
		let estimatedQuadCount = 0;
		let manifoldEdges = 0;
		let boundaryEdges = 0;
		let nonManifoldEdges = 0;
		let degenerateTriangles = 0;
		let windingInconsistencies = 0;
		let hasNormals = true;
		let hasUVs = true;

		let regular = 0;
		let valence3 = 0;
		let valence5 = 0;
		let highValence = 0;
		let maxValence = 0;
		const highValencePositions = [];
		const allRatios = [];
		const perMesh = [];

		for ( let i = 0; i < meshes.length; i ++ ) {

			const mesh = meshes[ i ];
			const { report, aspectRatios } = _analyzeSingleGeometry( mesh.geometry, opts );
			perMesh.push( { name: mesh.name || `mesh_${ i }`, ...report } );

			vertexCount += report.vertexCount;
			weldedVertexCount += report.weldedVertexCount;
			triangleCount += report.triangleCount;
			estimatedQuadCount += report.estimatedQuadCount;
			manifoldEdges += report.manifoldEdges;
			boundaryEdges += report.boundaryEdges;
			nonManifoldEdges += report.nonManifoldEdges;
			degenerateTriangles += report.degenerateTriangles;
			windingInconsistencies += report.windingInconsistencies;
			if ( ! report.hasNormals ) hasNormals = false;
			if ( ! report.hasUVs ) hasUVs = false;

			regular += report.poles.regular;
			valence3 += report.poles.valence3;
			valence5 += report.poles.valence5;
			highValence += report.poles.highValence;
			if ( report.poles.maxValence > maxValence ) maxValence = report.poles.maxValence;

			for ( let p = 0; p < report.poles.highValencePositions.length && highValencePositions.length < 128; p ++ ) {

				highValencePositions.push( report.poles.highValencePositions[ p ] );

			}

			for ( let r = 0; r < aspectRatios.length; r ++ ) {

				allRatios.push( aspectRatios[ r ] );

			}

		}

		const validTriCount = Math.max( 0, triangleCount - degenerateTriangles );
		const quadRatio = validTriCount > 0 ? Math.min( 1.0, ( estimatedQuadCount * 2 ) / validTriCount ) : 0;
		const sliverThreshold = opts.sliverThreshold !== undefined ? opts.sliverThreshold : 15;
		const aspectRatio = _summarizeAspectRatios( allRatios, sliverThreshold );
		const isWatertight = boundaryEdges === 0 && nonManifoldEdges === 0 && triangleCount > 0;

		const metrics = {
			vertexCount,
			weldedVertexCount,
			triangleCount,
			estimatedQuadCount,
			quadRatio: Math.round( quadRatio * 10000 ) / 10000,
			manifoldEdges,
			boundaryEdges,
			nonManifoldEdges,
			isWatertight,
			degenerateTriangles,
			windingInconsistencies,
			poles: {
				regular,
				valence3,
				valence5,
				highValence,
				maxValence,
				highValencePositions
			},
			aspectRatio,
			hasNormals,
			hasUVs
		};

		const evaluation = _evaluateTopologyScore( metrics, opts );

		return {
			...metrics,
			...evaluation,
			meshCount: meshes.length,
			perMesh
		};

	}

	return _analyzeSingleGeometry( geometryOrObject, opts ).report;

}

// ---------------------------------------------------------------------------
// 2. Distortion-Minimized UV Generation
// ---------------------------------------------------------------------------

/**
 * Generates distortion-minimized UVs for any `BufferGeometry` in `'box'` (triplanar
 * dominant-normal projection), `'cylindrical'`, or `'spherical'` mode.
 *
 * Non-destructive by default (clones input geometry unless `options.inPlace === true`).
 *
 * @param {BufferGeometry} geometry - Source geometry.
 * @param {Object} [options={}] - UV projection options.
 * @param {string} [options.mode='box'] - Projection mode (`'box' | 'cylindrical' | 'spherical'`).
 * @param {number} [options.scale=1] - Uniform UV scale multiplier.
 * @param {boolean} [options.inPlace=false] - Mutate `geometry` directly when `true`; clone otherwise.
 * @return {BufferGeometry} Geometry with clean `uv` attribute.
 */
export function generateCleanUVs( geometry, options = {} ) {

	const opts = options || {};
	const mode = opts.mode || 'box';
	const scale = ( typeof opts.scale === 'number' && Number.isFinite( opts.scale ) ) ? opts.scale : 1.0;
	const target = opts.inPlace === true ? geometry : geometry.clone();

	const posAttr = target && target.attributes ? target.attributes.position : null;
	if ( ! posAttr || posAttr.count === 0 ) return target;

	const vCount = posAttr.count;
	let minX = Infinity;
	let minY = Infinity;
	let minZ = Infinity;
	let maxX = - Infinity;
	let maxY = - Infinity;
	let maxZ = - Infinity;

	for ( let i = 0; i < vCount; i ++ ) {

		const x = posAttr.getX( i );
		const y = posAttr.getY( i );
		const z = posAttr.getZ( i );
		if ( x < minX ) minX = x;
		if ( y < minY ) minY = y;
		if ( z < minZ ) minZ = z;
		if ( x > maxX ) maxX = x;
		if ( y > maxY ) maxY = y;
		if ( z > maxZ ) maxZ = z;

	}

	const sx = Math.max( 1e-6, maxX - minX );
	const sy = Math.max( 1e-6, maxY - minY );
	const sz = Math.max( 1e-6, maxZ - minZ );
	const maxSpan = Math.max( sx, sy, sz );
	const invSpan = 1.0 / maxSpan;
	const cx = 0.5 * ( minX + maxX );
	const cy = 0.5 * ( minY + maxY );
	const cz = 0.5 * ( minZ + maxZ );

	const uvs = new Float32Array( vCount * 2 );

	if ( mode === 'cylindrical' ) {

		const invSy = 1.0 / sy;

		for ( let i = 0; i < vCount; i ++ ) {

			const x = posAttr.getX( i ) - cx;
			const y = posAttr.getY( i );
			const z = posAttr.getZ( i ) - cz;
			const u = ( Math.atan2( x, z ) / TWO_PI + 0.5 ) * scale;
			const v = ( ( y - minY ) * invSy ) * scale;
			uvs[ i * 2 ] = u;
			uvs[ i * 2 + 1 ] = v;

		}

	} else if ( mode === 'spherical' ) {

		for ( let i = 0; i < vCount; i ++ ) {

			const dx = posAttr.getX( i ) - cx;
			const dy = posAttr.getY( i ) - cy;
			const dz = posAttr.getZ( i ) - cz;
			const len = Math.hypot( dx, dy, dz );
			const ny = len > 1e-12 ? Math.max( - 1, Math.min( 1, dy / len ) ) : 0;
			const u = ( Math.atan2( dx, dz ) / TWO_PI + 0.5 ) * scale;
			const v = ( 0.5 + Math.asin( ny ) / Math.PI ) * scale;
			uvs[ i * 2 ] = u;
			uvs[ i * 2 + 1 ] = v;

		}

	} else {

		// Triplanar dominant-normal box projection normalized cleanly into [0, scale]
		let normAttr = target.attributes.normal;

		if ( ! normAttr || normAttr.count !== vCount ) {

			target.computeVertexNormals();
			normAttr = target.attributes.normal;

		}

		for ( let i = 0; i < vCount; i ++ ) {

			const x = posAttr.getX( i );
			const y = posAttr.getY( i );
			const z = posAttr.getZ( i );
			const nx = normAttr ? normAttr.getX( i ) : 0;
			const ny = normAttr ? normAttr.getY( i ) : 1;
			const nz = normAttr ? normAttr.getZ( i ) : 0;

			const ax = Math.abs( nx );
			const ay = Math.abs( ny );
			const az = Math.abs( nz );

			let u;
			let v;

			if ( ax >= ay && ax >= az ) {

				u = ( nx >= 0 ? ( maxZ - z ) : ( z - minZ ) ) * invSpan;
				v = ( y - minY ) * invSpan;

			} else if ( ay >= ax && ay >= az ) {

				u = ( x - minX ) * invSpan;
				v = ( ny >= 0 ? ( maxZ - z ) : ( z - minZ ) ) * invSpan;

			} else {

				u = ( nz >= 0 ? ( x - minX ) : ( maxX - x ) ) * invSpan;
				v = ( y - minY ) * invSpan;

			}

			uvs[ i * 2 ] = u * scale;
			uvs[ i * 2 + 1 ] = v * scale;

		}

	}

	target.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
	return target;

}

// ---------------------------------------------------------------------------
// 3. One-Call Auto-Repairer for Messy / AI-Generated Meshes
// ---------------------------------------------------------------------------

/**
 * One-call topology auto-repairer for raw AI-generated meshes (Tripo / TRELLIS / Hunyuan3D
 * Marching-Cubes exports) or procedural meshes.
 *
 * Executes spatial welding, degenerate/duplicate triangle removal, BFS manifold winding
 * unification, closed-shell signed-volume outward flipping, optional volume-preserving Taubin
 * smoothing, crease-aware auto-smooth normal splitting, and clean UV generation.
 *
 * @param {BufferGeometry} geometry - Source geometry (not mutated).
 * @param {Object} [options={}] - Repair options.
 * @param {number} [options.weldTolerance=1e-5] - Spatial vertex weld tolerance.
 * @param {boolean} [options.removeDegenerates=true] - Remove zero-area slivers, duplicate faces, and unreferenced vertices.
 * @param {number} [options.degenerateAreaThreshold=1e-10] - Minimum triangle area to preserve.
 * @param {boolean} [options.unifyWinding=true] - BFS-unify face orientation and flip inside-out closed shells outward.
 * @param {number} [options.smoothIterations=0] - Optional Taubin fairing cycles (`> 0` removes voxel stair-stepping).
 * @param {number} [options.creaseAngle=45] - Hard-edge crease angle in degrees (Blender Shade Smooth by Angle).
 * @param {string|boolean} [options.generateUVs='if-missing'] - `'if-missing' | 'box' | 'cylindrical' | 'spherical' | false`.
 * @return {{ geometry: BufferGeometry, before: Object, after: Object, stats: { weldedVertices: number, removedDegenerates: number, flippedFaces: number, shellsFlipped: number } }} Repaired geometry, before/after audits, and repair stats.
 */
export function repairMeshTopology( geometry, options = {} ) {

	const opts = options || {};
	const weldTolerance = opts.weldTolerance !== undefined ? opts.weldTolerance : 1e-5;
	const removeDegenerates = opts.removeDegenerates !== undefined ? Boolean( opts.removeDegenerates ) : true;
	const degenerateAreaThreshold = opts.degenerateAreaThreshold !== undefined ? opts.degenerateAreaThreshold : 1e-10;
	const unifyWinding = opts.unifyWinding !== undefined ? Boolean( opts.unifyWinding ) : true;
	const smoothIterations = Math.max( 0, Math.floor( opts.smoothIterations !== undefined ? opts.smoothIterations : 0 ) );
	const creaseAngle = opts.creaseAngle !== undefined ? opts.creaseAngle : 45;
	const uvMode = opts.generateUVs !== undefined ? opts.generateUVs : 'if-missing';

	const welded = _weldSpatialBuffers( geometry, weldTolerance );
	const before = _analyzeSingleGeometry( geometry, { weldTolerance, degenerateAreaThreshold }, welded ).report;
	const hadUVs = before.hasUVs;

	let positions = welded.positions;
	let indices = welded.indices;

	// The corner of the source for each corner that is left, to find its texture coordinates, colors and material
	const forceUVs = uvMode === 'box' || uvMode === 'cylindrical' || uvMode === 'spherical';
	const cornerData = welded.srcVertexCount > 0 ? readCorners( geometry, forceUVs ? [ 'uv' ] : [] ) : null;
	let sources = indices.map( ( _, i ) => i );

	const weldedVertices = Math.max( 0, welded.srcVertexCount - welded.weldedVertexCount );
	let removedDegenerates = 0;
	let flippedFaces = 0;
	let shellsFlipped = 0;

	// Step 1: Strip degenerates, exact duplicate faces, and unreferenced vertices
	if ( removeDegenerates && indices.length > 0 ) {

		const triCount = ( indices.length / 3 ) | 0;
		const keptIdx = new Uint32Array( triCount * 3 );
		let keptCount = 0;

		// A triangle is known by the number of its two lowest points and its highest one
		const seenPairs = new PairTable( triCount );
		const seenFaces = new PairTable( triCount );

		for ( let t = 0; t < triCount; t ++ ) {

			const b = t * 3;
			const ia = indices[ b ];
			const ib = indices[ b + 1 ];
			const ic = indices[ b + 2 ];

			if ( ia === ib || ib === ic || ic === ia ) {

				removedDegenerates ++;
				continue;

			}

			const a3 = ia * 3;
			const b3 = ib * 3;
			const c3 = ic * 3;

			const ax = positions[ a3 ];
			const ay = positions[ a3 + 1 ];
			const az = positions[ a3 + 2 ];
			const bx = positions[ b3 ];
			const by = positions[ b3 + 1 ];
			const bz = positions[ b3 + 2 ];
			const cx = positions[ c3 ];
			const cy = positions[ c3 + 1 ];
			const cz = positions[ c3 + 2 ];

			if (
				! Number.isFinite( ax ) || ! Number.isFinite( ay ) || ! Number.isFinite( az ) ||
				! Number.isFinite( bx ) || ! Number.isFinite( by ) || ! Number.isFinite( bz ) ||
				! Number.isFinite( cx ) || ! Number.isFinite( cy ) || ! Number.isFinite( cz )
			) {

				removedDegenerates ++;
				continue;

			}

			const abx = bx - ax;
			const aby = by - ay;
			const abz = bz - az;
			const acx = cx - ax;
			const acy = cy - ay;
			const acz = cz - az;
			const nx = aby * acz - abz * acy;
			const ny = abz * acx - abx * acz;
			const nz = abx * acy - aby * acx;
			const area = 0.5 * Math.sqrt( nx * nx + ny * ny + nz * nz );

			if ( area < degenerateAreaThreshold ) {

				removedDegenerates ++;
				continue;

			}

			// Canonical sorted triple key to eliminate duplicate overlapping triangles
			let s0 = ia;
			let s1 = ib;
			let s2 = ic;

			if ( s0 > s1 ) {

				const tmp = s0;
				s0 = s1;
				s1 = tmp;

			}

			if ( s1 > s2 ) {

				const tmp = s1;
				s1 = s2;
				s2 = tmp;

			}

			if ( s0 > s1 ) {

				const tmp = s0;
				s0 = s1;
				s1 = tmp;

			}

			const seenCount = seenFaces.count;
			seenFaces.number( seenPairs.number( s0, s1 ), s2 );

			if ( seenFaces.count === seenCount ) {

				removedDegenerates ++;
				continue;

			}

			sources[ keptCount ] = b;
			sources[ keptCount + 1 ] = b + 1;
			sources[ keptCount + 2 ] = b + 2;
			keptIdx[ keptCount ++ ] = ia;
			keptIdx[ keptCount ++ ] = ib;
			keptIdx[ keptCount ++ ] = ic;

		}

		sources = sources.slice( 0, keptCount );

		// Compact referenced vertices only
		const oldVCount = ( positions.length / 3 ) | 0;
		const compactRemap = new Int32Array( oldVCount ).fill( - 1 );
		const newPos = new Float32Array( positions.length );
		let nextId = 0;

		for ( let i = 0; i < keptCount; i ++ ) {

			const oldId = keptIdx[ i ];
			let mapped = compactRemap[ oldId ];

			if ( mapped === - 1 ) {

				mapped = nextId ++;
				compactRemap[ oldId ] = mapped;
				const o = oldId * 3;
				newPos[ mapped * 3 ] = positions[ o ];
				newPos[ mapped * 3 + 1 ] = positions[ o + 1 ];
				newPos[ mapped * 3 + 2 ] = positions[ o + 2 ];

			}

			keptIdx[ i ] = mapped;

		}

		positions = newPos.slice( 0, nextId * 3 );
		indices = keptIdx.slice( 0, keptCount );

	}

	const flipFace = ( face ) => {

		for ( const corners of [ indices, sources ] ) {

			const tmp = corners[ face * 3 + 1 ];
			corners[ face * 3 + 1 ] = corners[ face * 3 + 2 ];
			corners[ face * 3 + 2 ] = tmp;

		}

	};

	// Step 2: BFS manifold winding unification + signed-volume outward check per closed shell
	if ( unifyWinding && indices.length > 0 ) {

		const fCount = ( indices.length / 3 ) | 0;
		const { edges, uses, first, second } = numberEdges( indices );

		const visited = new Uint8Array( fCount );
		const flipFlag = new Uint8Array( fCount );
		const queue = new Uint32Array( fCount );
		let qTail = 0;

		for ( let seed = 0; seed < fCount; seed ++ ) {

			if ( visited[ seed ] ) continue;

			visited[ seed ] = 1;
			flipFlag[ seed ] = 0;

			const shellStart = qTail;
			queue[ qTail ++ ] = seed;
			let shellClosed = true;

			for ( let qHead = shellStart; qHead < qTail; qHead ++ ) {

				const cur = queue[ qHead ];

				// Edges in the order of their numbers
				let c0 = cur * 3;
				let c1 = c0 + 1;
				let c2 = c0 + 2;
				if ( edges[ c0 ] > edges[ c1 ] ) [ c0, c1 ] = [ c1, c0 ];
				if ( edges[ c1 ] > edges[ c2 ] ) [ c1, c2 ] = [ c2, c1 ];
				if ( edges[ c0 ] > edges[ c1 ] ) [ c0, c1 ] = [ c1, c0 ];

				for ( let j = 0; j < 3; j ++ ) {

					const corner = j === 0 ? c0 : ( j === 1 ? c1 : c2 );
					const edge = edges[ corner ];

					if ( uses[ edge ] !== 2 ) {

						shellClosed = false;
						continue;

					}

					const other = first[ edge ] === corner ? second[ edge ] : first[ edge ];
					const nb = ( other / 3 ) | 0;

					if ( ! visited[ nb ] ) {

						visited[ nb ] = 1;
						// Flip neighbor when effective half-edges match direction
						const sameDir = indices[ corner ] === indices[ other ];
						flipFlag[ nb ] = sameDir ? ( flipFlag[ cur ] ^ 1 ) : flipFlag[ cur ];
						queue[ qTail ++ ] = nb;

					}

				}

			}

			const shellFaces = queue.subarray( shellStart, qTail );

			// Apply per-face BFS flips to this shell
			for ( let i = 0; i < shellFaces.length; i ++ ) {

				const f = shellFaces[ i ];

				if ( flipFlag[ f ] ) flipFace( f );

			}

			// If this connected shell is closed, verify positive outward signed volume
			if ( shellClosed && shellFaces.length >= 4 ) {

				// Compute centroid of shell vertices for numeric stability
				let cx = 0;
				let cy = 0;
				let cz = 0;
				const shellN = shellFaces.length;

				for ( let i = 0; i < shellN; i ++ ) {

					const b = shellFaces[ i ] * 3;
					const a3 = indices[ b ] * 3;
					const b3 = indices[ b + 1 ] * 3;
					const c3 = indices[ b + 2 ] * 3;
					cx += positions[ a3 ] + positions[ b3 ] + positions[ c3 ];
					cy += positions[ a3 + 1 ] + positions[ b3 + 1 ] + positions[ c3 + 1 ];
					cz += positions[ a3 + 2 ] + positions[ b3 + 2 ] + positions[ c3 + 2 ];

				}

				const invCnt = 1.0 / ( shellN * 3 );
				cx *= invCnt;
				cy *= invCnt;
				cz *= invCnt;

				let vol6 = 0;

				for ( let i = 0; i < shellN; i ++ ) {

					const b = shellFaces[ i ] * 3;
					const a3 = indices[ b ] * 3;
					const b3 = indices[ b + 1 ] * 3;
					const c3 = indices[ b + 2 ] * 3;

					const ax = positions[ a3 ] - cx;
					const ay = positions[ a3 + 1 ] - cy;
					const az = positions[ a3 + 2 ] - cz;
					const bx = positions[ b3 ] - cx;
					const by = positions[ b3 + 1 ] - cy;
					const bz = positions[ b3 + 2 ] - cz;
					const px = positions[ c3 ] - cx;
					const py = positions[ c3 + 1 ] - cy;
					const pz = positions[ c3 + 2 ] - cz;

					vol6 += ax * ( by * pz - bz * py ) + ay * ( bz * px - bx * pz ) + az * ( bx * py - by * px );

				}

				if ( vol6 < 0 ) {

					shellsFlipped ++;

					for ( let i = 0; i < shellN; i ++ ) {

						flipFace( shellFaces[ i ] );
						flipFlag[ shellFaces[ i ] ] ^= 1;

					}

				}

			}

		}

		for ( let f = 0; f < fCount; f ++ ) {

			if ( flipFlag[ f ] ) flippedFaces ++;

		}

	}

	// Step 3: Optional Taubin volume-preserving fairing
	if ( smoothIterations > 0 && positions.length > 0 && indices.length > 0 ) {

		const tempGeo = _buildGeometry( positions, indices );
		const smoothed = smoothMesh( tempGeo, {
			iterations: smoothIterations,
			weldTolerance: 0
		} );
		tempGeo.dispose();

		const sPos = smoothed.attributes.position;
		positions = new Float32Array( sPos.array );
		smoothed.dispose();

		// Smoothing leaves out triangles that have a point twice
		const isWhole = ( _, i ) => {

			const b = i - i % 3;
			return indices[ b ] !== indices[ b + 1 ] && indices[ b + 1 ] !== indices[ b + 2 ] && indices[ b + 2 ] !== indices[ b ];

		};

		sources = sources.filter( isWhole );
		indices = indices.filter( isWhole );

	}

	// Step 4: Crease-aware auto-smooth normals
	const creased = _computeCreaseAwareBuffers( positions, indices, creaseAngle );
	const repaired = applyCorners( _buildGeometry( creased.positions, creased.indices, creased.normals ), takeCorners( cornerData, sources ) );

	// Step 5: Generate clean UVs if requested or missing
	if ( uvMode === 'if-missing' && ! hadUVs ) {

		generateCleanUVs( repaired, { mode: 'box', inPlace: true } );

	} else if ( forceUVs ) {

		generateCleanUVs( repaired, { mode: uvMode, inPlace: true } );

	}

	const after = analyzeMeshTopology( repaired, { weldTolerance, degenerateAreaThreshold } );

	return {
		geometry: repaired,
		before,
		after,
		stats: {
			weldedVertices,
			removedDegenerates,
			flippedFaces,
			shellsFlipped
		}
	};

}

// ---------------------------------------------------------------------------
// 4. All-Quad Clean Procedural Primitives
// ---------------------------------------------------------------------------

/**
 * Generates an analytical spherified-cube all-quad sphere with uniform face areas,
 * zero triangle pinching poles, max vertex valence 4 (8 valence-3 cube corners),
 * outward normals, and clean per-face UVs.
 *
 * Uses the analytical cube-to-sphere mapping:
 * `x' = x * sqrt(1 - y^2 / 2 - z^2 / 2 + y^2 * z^2 / 3)`.
 *
 * @param {number} [radius=1] - Sphere radius.
 * @param {number} [subdivisions=4] - Quad subdivisions per cube face edge (`>= 1`).
 * @return {BufferGeometry} Watertight all-quad sphere geometry.
 */
export function createQuadSphere( radius = 1, subdivisions = 4 ) {

	const r = Math.max( 1e-5, Number.isFinite( radius ) ? radius : 1 );
	const n = Math.max( 1, Math.floor( Number.isFinite( subdivisions ) ? subdivisions : 4 ) );
	const stride = n + 1;
	const vertsPerFace = stride * stride;
	const totalVerts = 6 * vertsPerFace;
	const totalQuads = 6 * n * n;

	const positions = new Float32Array( totalVerts * 3 );
	const normals = new Float32Array( totalVerts * 3 );
	const uvs = new Float32Array( totalVerts * 2 );
	const indices = new Uint32Array( totalQuads * 6 );

	// Six cube faces with right-handed (u x v = normal) orientation
	const faces = [
		{ n: [ 1, 0, 0 ], u: [ 0, 0, - 1 ], v: [ 0, 1, 0 ] },
		{ n: [ - 1, 0, 0 ], u: [ 0, 0, 1 ], v: [ 0, 1, 0 ] },
		{ n: [ 0, 1, 0 ], u: [ 1, 0, 0 ], v: [ 0, 0, - 1 ] },
		{ n: [ 0, - 1, 0 ], u: [ 1, 0, 0 ], v: [ 0, 0, 1 ] },
		{ n: [ 0, 0, 1 ], u: [ 1, 0, 0 ], v: [ 0, 1, 0 ] },
		{ n: [ 0, 0, - 1 ], u: [ - 1, 0, 0 ], v: [ 0, 1, 0 ] }
	];

	let vWrite = 0;
	let iWrite = 0;

	for ( let f = 0; f < 6; f ++ ) {

		const cfg = faces[ f ];
		const baseVert = vWrite;

		for ( let iy = 0; iy <= n; iy ++ ) {

			const tv = iy / n;
			const sv = tv * 2.0 - 1.0;

			for ( let ix = 0; ix <= n; ix ++ ) {

				const tu = ix / n;
				const su = tu * 2.0 - 1.0;

				const cx = cfg.n[ 0 ] + cfg.u[ 0 ] * su + cfg.v[ 0 ] * sv;
				const cy = cfg.n[ 1 ] + cfg.u[ 1 ] * su + cfg.v[ 1 ] * sv;
				const cz = cfg.n[ 2 ] + cfg.u[ 2 ] * su + cfg.v[ 2 ] * sv;

				const x2 = cx * cx;
				const y2 = cy * cy;
				const z2 = cz * cz;

				let sx = cx * Math.sqrt( Math.max( 0.0, 1.0 - y2 * 0.5 - z2 * 0.5 + ( y2 * z2 ) / 3.0 ) );
				let sy = cy * Math.sqrt( Math.max( 0.0, 1.0 - z2 * 0.5 - x2 * 0.5 + ( z2 * x2 ) / 3.0 ) );
				let sz = cz * Math.sqrt( Math.max( 0.0, 1.0 - x2 * 0.5 - y2 * 0.5 + ( x2 * y2 ) / 3.0 ) );

				const len = Math.hypot( sx, sy, sz );
				if ( len > 1e-12 ) {

					const inv = 1.0 / len;
					sx *= inv;
					sy *= inv;
					sz *= inv;

				}

				const vo = vWrite * 3;
				positions[ vo ] = sx * r;
				positions[ vo + 1 ] = sy * r;
				positions[ vo + 2 ] = sz * r;

				normals[ vo ] = sx;
				normals[ vo + 1 ] = sy;
				normals[ vo + 2 ] = sz;

				const uo = vWrite * 2;
				uvs[ uo ] = tu;
				uvs[ uo + 1 ] = tv;

				vWrite ++;

			}

		}

		for ( let iy = 0; iy < n; iy ++ ) {

			for ( let ix = 0; ix < n; ix ++ ) {

				const a = baseVert + iy * stride + ix;
				const b = a + 1;
				const c = a + stride;
				const d = c + 1;

				indices[ iWrite ++ ] = a;
				indices[ iWrite ++ ] = b;
				indices[ iWrite ++ ] = d;

				indices[ iWrite ++ ] = a;
				indices[ iWrite ++ ] = d;
				indices[ iWrite ++ ] = c;

			}

		}

	}

	return _buildGeometry( positions, indices, normals, uvs );

}

// ---------------------------------------------------------------------------
// All-Quad Coons Grid-Fill Cap Helper & 2D Polygon Helpers
// ---------------------------------------------------------------------------

/**
 * Emits a clean all-quad Coons Grid-Fill cap (with one concentric SubD holding loop)
 * closing an even-count 3D ring `ringPoints` (`M >= 4`, even) with zero high-valence poles.
 *
 * @private
 * @param {Array<Array<number>>} ringPoints - Ordered 3D boundary ring points (`M` points, even).
 * @param {Array<number>} desiredNormal - Desired unit outward normal `[nx, ny, nz]`.
 * @param {Array<number>} outPos - Destination flat position array.
 * @param {Array<number>} outNorm - Destination flat normal array.
 * @param {Array<number>} outUV - Destination flat UV array.
 * @param {Array<number>} outIdx - Destination flat index array.
 * @param {number} [insetRatio=0.78] - Concentric holding-loop scale toward ring centroid.
 * @param {?Array<number>} [domeApex=null] - Optional smooth dome apex `[x, y, z]` for pole-safe curved caps.
 */
function _appendQuadGridFillCap( ringPoints, desiredNormal, outPos, outNorm, outUV, outIdx, insetRatio = 0.78, domeApex = null ) {

	const m = ringPoints.length;
	if ( m < 4 || ( m % 2 ) !== 0 ) return;

	// Compute ring centroid
	let cx = 0;
	let cy = 0;
	let cz = 0;

	for ( let i = 0; i < m; i ++ ) {

		cx += ringPoints[ i ][ 0 ];
		cy += ringPoints[ i ][ 1 ];
		cz += ringPoints[ i ][ 2 ];

	}

	cx /= m;
	cy /= m;
	cz /= m;

	// Compute signed area vector to orient ring CCW relative to desiredNormal
	let sax = 0;
	let say = 0;
	let saz = 0;

	for ( let i = 0; i < m; i ++ ) {

		const a = ringPoints[ i ];
		const b = ringPoints[ ( i + 1 ) % m ];
		const ax = a[ 0 ] - cx;
		const ay = a[ 1 ] - cy;
		const az = a[ 2 ] - cz;
		const bx = b[ 0 ] - cx;
		const by = b[ 1 ] - cy;
		const bz = b[ 2 ] - cz;
		sax += ay * bz - az * by;
		say += az * bx - ax * bz;
		saz += ax * by - ay * bx;

	}

	const nLen = Math.hypot( desiredNormal[ 0 ], desiredNormal[ 1 ], desiredNormal[ 2 ] );
	const nx = nLen > 1e-12 ? desiredNormal[ 0 ] / nLen : 0;
	const ny = nLen > 1e-12 ? desiredNormal[ 1 ] / nLen : 1;
	const nz = nLen > 1e-12 ? desiredNormal[ 2 ] / nLen : 0;

	const areaDot = sax * nx + say * ny + saz * nz;
	const ring = areaDot >= 0 ? ringPoints.slice() : ringPoints.slice().reverse();

	// Tangent basis for planar cap UVs
	const refX = Math.abs( ny ) < 0.9 ? 0 : 1;
	const refY = Math.abs( ny ) < 0.9 ? 1 : 0;
	const refZ = 0;
	let tx = refY * nz - refZ * ny;
	let ty = refZ * nx - refX * nz;
	let tz = refX * ny - refY * nx;
	const tLen = Math.hypot( tx, ty, tz ) || 1;
	tx /= tLen;
	ty /= tLen;
	tz /= tLen;
	const bx = ny * tz - nz * ty;
	const by = nz * tx - nx * tz;
	const bz = nx * ty - ny * tx;

	let maxRadius = 1e-6;

	for ( let i = 0; i < m; i ++ ) {

		const d = Math.hypot( ring[ i ][ 0 ] - cx, ring[ i ][ 1 ] - cy, ring[ i ][ 2 ] - cz );
		if ( d > maxRadius ) maxRadius = d;

	}

	const invDiam = 0.5 / maxRadius;

	const pushVert = ( x, y, z, vnx = nx, vny = ny, vnz = nz ) => {

		const id = ( outPos.length / 3 ) | 0;
		outPos.push( x, y, z );
		outNorm.push( vnx, vny, vnz );
		const dx = x - cx;
		const dy = y - cy;
		const dz = z - cz;
		outUV.push(
			Math.max( 0, Math.min( 1, 0.5 + ( dx * tx + dy * ty + dz * tz ) * invDiam ) ),
			Math.max( 0, Math.min( 1, 0.5 + ( dx * bx + dy * by + dz * bz ) * invDiam ) )
		);
		return id;

	};

	// Outer cap ring vertices (coincident with side-wall rim for watertight welding)
	const outerIds = new Int32Array( m );

	for ( let i = 0; i < m; i ++ ) {

		outerIds[ i ] = pushVert( ring[ i ][ 0 ], ring[ i ][ 1 ], ring[ i ][ 2 ] );

	}

	// Trivial 4-vertex ring -> single quad
	if ( m === 4 ) {

		outIdx.push( outerIds[ 0 ], outerIds[ 1 ], outerIds[ 2 ] );
		outIdx.push( outerIds[ 0 ], outerIds[ 2 ], outerIds[ 3 ] );
		return;

	}

	// Dome interpolation helper when capping curved poles (e.g. lathe profile ending at r = 0)
	const apexX = domeApex ? domeApex[ 0 ] : cx;
	const apexY = domeApex ? domeApex[ 1 ] : cy;
	const apexZ = domeApex ? domeApex[ 2 ] : cz;

	const applyDome = ( px, py, pz ) => {

		if ( ! domeApex ) return [ px, py, pz ];
		const dist = Math.hypot( px - cx, py - cy, pz - cz );
		const t = Math.max( 0, Math.min( 1, dist / maxRadius ) );
		const lift = Math.cos( t * Math.PI * 0.5 );
		return [
			px + ( apexX - cx ) * lift,
			py + ( apexY - cy ) * lift,
			pz + ( apexZ - cz ) * lift
		];

	};

	// Concentric holding loop inside the outer ring
	const innerPts = [];
	const innerIds = new Int32Array( m );

	for ( let i = 0; i < m; i ++ ) {

		const ix = cx + ( ring[ i ][ 0 ] - cx ) * insetRatio;
		const iy = cy + ( ring[ i ][ 1 ] - cy ) * insetRatio;
		const iz = cz + ( ring[ i ][ 2 ] - cz ) * insetRatio;
		const pt = applyDome( ix, iy, iz );
		innerPts.push( pt );
		innerIds[ i ] = pushVert( pt[ 0 ], pt[ 1 ], pt[ 2 ] );

	}

	// Connect outer ring to inner holding ring with M clean perimeter quads
	for ( let i = 0; i < m; i ++ ) {

		const next = ( i + 1 ) % m;
		const a = outerIds[ i ];
		const b = outerIds[ next ];
		const c = innerIds[ next ];
		const d = innerIds[ i ];
		outIdx.push( a, b, c );
		outIdx.push( a, c, d );

	}

	// Adaptive curvature-aware W x H Coons grid-fill selection (2 * (W + H) === M)
	// Places the 4 grid corners at the sharpest turns of the ring so roundedRect / oval caps
	// align their grid axes with the shape sides (zero collinear 180-degree corner degenerates).
	const half = m / 2;
	const turns = new Float64Array( m );

	for ( let i = 0; i < m; i ++ ) {

		const pPrev = innerPts[ ( i - 1 + m ) % m ];
		const pCurr = innerPts[ i ];
		const pNext = innerPts[ ( i + 1 ) % m ];

		const e0x = pCurr[ 0 ] - pPrev[ 0 ];
		const e0y = pCurr[ 1 ] - pPrev[ 1 ];
		const e0z = pCurr[ 2 ] - pPrev[ 2 ];
		const e1x = pNext[ 0 ] - pCurr[ 0 ];
		const e1y = pNext[ 1 ] - pCurr[ 1 ];
		const e1z = pNext[ 2 ] - pCurr[ 2 ];
		const l0 = Math.hypot( e0x, e0y, e0z );
		const l1 = Math.hypot( e1x, e1y, e1z );

		if ( l0 > 1e-12 && l1 > 1e-12 ) {

			const dot = Math.max( - 1, Math.min( 1, ( e0x * e1x + e0y * e1y + e0z * e1z ) / ( l0 * l1 ) ) );
			turns[ i ] = 1.0 - dot;

		}

	}

	let bestW = Math.ceil( half / 2 );
	let bestH = half - bestW;
	let bestOffset = 0;
	let bestScore = - Infinity;

	for ( let candW = Math.ceil( half / 2 ); candW <= half - 1; candW ++ ) {

		const candH = half - candW;
		const squareBonus = 1e-3 * ( 1.0 - Math.abs( candW - candH ) / half );

		for ( let off = 0; off < m; off ++ ) {

			const c0 = off;
			const c1 = ( off + candW ) % m;
			const c2 = ( off + candW + candH ) % m;
			const c3 = ( off + 2 * candW + candH ) % m;
			const t0 = turns[ c0 ];
			const t1 = turns[ c1 ];
			const t2 = turns[ c2 ];
			const t3 = turns[ c3 ];
			const minTurn = Math.min( t0, t1, t2, t3 );
			const score = ( t0 + t1 + t2 + t3 ) + minTurn * 1.5 + squareBonus;

			if ( score > bestScore ) {

				bestScore = score;
				bestW = candW;
				bestH = candH;
				bestOffset = off;

			}

		}

	}

	const W = bestW;
	const H = bestH;

	// Build (W + 1) x (H + 1) grid of vertex IDs and 3D coordinates
	const gridIds = Array.from( { length: W + 1 }, () => new Int32Array( H + 1 ).fill( - 1 ) );
	const gridPos = Array.from( { length: W + 1 }, () => new Array( H + 1 ) );

	// Map rotated perimeter of innerIds onto the 4 sides of the W x H grid
	for ( let i = 0; i <= W; i ++ ) {

		const idx = ( bestOffset + i ) % m;
		gridIds[ i ][ 0 ] = innerIds[ idx ];
		gridPos[ i ][ 0 ] = innerPts[ idx ];

	}

	for ( let j = 1; j <= H; j ++ ) {

		const idx = ( bestOffset + W + j ) % m;
		gridIds[ W ][ j ] = innerIds[ idx ];
		gridPos[ W ][ j ] = innerPts[ idx ];

	}

	for ( let i = W - 1; i >= 0; i -- ) {

		const idx = ( bestOffset + W + H + ( W - i ) ) % m;
		gridIds[ i ][ H ] = innerIds[ idx ];
		gridPos[ i ][ H ] = innerPts[ idx ];

	}

	for ( let j = H - 1; j >= 1; j -- ) {

		const idx = ( bestOffset + 2 * W + H + ( H - j ) ) % m;
		gridIds[ 0 ][ j ] = innerIds[ idx ];
		gridPos[ 0 ][ j ] = innerPts[ idx ];

	}

	// Evaluate Coons patch at interior points (1..W-1, 1..H-1)
	const p00 = gridPos[ 0 ][ 0 ];
	const p10 = gridPos[ W ][ 0 ];
	const p01 = gridPos[ 0 ][ H ];
	const p11 = gridPos[ W ][ H ];

	for ( let i = 1; i < W; i ++ ) {

		const u = i / W;

		for ( let j = 1; j < H; j ++ ) {

			const v = j / H;
			const bPt = gridPos[ i ][ 0 ];
			const tPt = gridPos[ i ][ H ];
			const lPt = gridPos[ 0 ][ j ];
			const rPt = gridPos[ W ][ j ];

			const px = ( 1 - v ) * bPt[ 0 ] + v * tPt[ 0 ] + ( 1 - u ) * lPt[ 0 ] + u * rPt[ 0 ] -
				( 1 - u ) * ( 1 - v ) * p00[ 0 ] - u * ( 1 - v ) * p10[ 0 ] - ( 1 - u ) * v * p01[ 0 ] - u * v * p11[ 0 ];
			const py = ( 1 - v ) * bPt[ 1 ] + v * tPt[ 1 ] + ( 1 - u ) * lPt[ 1 ] + u * rPt[ 1 ] -
				( 1 - u ) * ( 1 - v ) * p00[ 1 ] - u * ( 1 - v ) * p10[ 1 ] - ( 1 - u ) * v * p01[ 1 ] - u * v * p11[ 1 ];
			const pz = ( 1 - v ) * bPt[ 2 ] + v * tPt[ 2 ] + ( 1 - u ) * lPt[ 2 ] + u * rPt[ 2 ] -
				( 1 - u ) * ( 1 - v ) * p00[ 2 ] - u * ( 1 - v ) * p10[ 2 ] - ( 1 - u ) * v * p01[ 2 ] - u * v * p11[ 2 ];

			gridPos[ i ][ j ] = [ px, py, pz ];

		}

	}

	// 3 iterations of pinned Laplacian relaxation on interior grid points for ultra-regular quads
	for ( let iter = 0; iter < 3; iter ++ ) {

		for ( let i = 1; i < W; i ++ ) {

			for ( let j = 1; j < H; j ++ ) {

				const a = gridPos[ i - 1 ][ j ];
				const b = gridPos[ i + 1 ][ j ];
				const c = gridPos[ i ][ j - 1 ];
				const d = gridPos[ i ][ j + 1 ];
				gridPos[ i ][ j ] = [
					0.25 * ( a[ 0 ] + b[ 0 ] + c[ 0 ] + d[ 0 ] ),
					0.25 * ( a[ 1 ] + b[ 1 ] + c[ 1 ] + d[ 1 ] ),
					0.25 * ( a[ 2 ] + b[ 2 ] + c[ 2 ] + d[ 2 ] )
				];

			}

		}

	}

	// Emit interior grid vertices (with optional dome lift)
	for ( let i = 1; i < W; i ++ ) {

		for ( let j = 1; j < H; j ++ ) {

			const pt = applyDome( gridPos[ i ][ j ][ 0 ], gridPos[ i ][ j ][ 1 ], gridPos[ i ][ j ][ 2 ] );
			gridPos[ i ][ j ] = pt;
			gridIds[ i ][ j ] = pushVert( pt[ 0 ], pt[ 1 ], pt[ 2 ] );

		}

	}

	const triDoubleArea = ( pA, pB, pC ) => {

		const u0 = pB[ 0 ] - pA[ 0 ];
		const u1 = pB[ 1 ] - pA[ 1 ];
		const u2 = pB[ 2 ] - pA[ 2 ];
		const v0 = pC[ 0 ] - pA[ 0 ];
		const v1 = pC[ 1 ] - pA[ 1 ];
		const v2 = pC[ 2 ] - pA[ 2 ];
		const cx0 = u1 * v2 - u2 * v1;
		const cy0 = u2 * v0 - u0 * v2;
		const cz0 = u0 * v1 - u1 * v0;
		return Math.hypot( cx0, cy0, cz0 );

	};

	// Emit W * H interior quads using max-min-area diagonal selection (prevents collinear 0-area triangles)
	for ( let i = 0; i < W; i ++ ) {

		for ( let j = 0; j < H; j ++ ) {

			const a = gridIds[ i ][ j ];
			const b = gridIds[ i + 1 ][ j ];
			const c = gridIds[ i + 1 ][ j + 1 ];
			const d = gridIds[ i ][ j + 1 ];

			const pa = gridPos[ i ][ j ];
			const pb = gridPos[ i + 1 ][ j ];
			const pc = gridPos[ i + 1 ][ j + 1 ];
			const pd = gridPos[ i ][ j + 1 ];

			const minAreaAC = Math.min( triDoubleArea( pa, pb, pc ), triDoubleArea( pa, pc, pd ) );
			const minAreaBD = Math.min( triDoubleArea( pa, pb, pd ), triDoubleArea( pb, pc, pd ) );

			if ( minAreaAC >= minAreaBD ) {

				outIdx.push( a, b, c );
				outIdx.push( a, c, d );

			} else {

				outIdx.push( a, b, d );
				outIdx.push( b, c, d );

			}

		}

	}

}

/**
 * Resamples a closed 2D or 3D polyline uniformly by arc length into `count` points.
 *
 * @private
 * @param {Array<Array<number>>} pts - Input closed polyline points (`[x, y, z]`).
 * @param {number} count - Desired output sample count.
 * @return {Array<Array<number>>} Uniformly resampled points.
 */
function _resampleClosedRing( pts, count ) {

	const n = pts.length;
	if ( n === 0 || count <= 0 ) return [];
	if ( n === count ) return pts.map( ( p ) => [ p[ 0 ], p[ 1 ], p[ 2 ] ] );

	const cumLen = new Float64Array( n + 1 );

	for ( let i = 0; i < n; i ++ ) {

		const a = pts[ i ];
		const b = pts[ ( i + 1 ) % n ];
		cumLen[ i + 1 ] = cumLen[ i ] + Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ], b[ 2 ] - a[ 2 ] );

	}

	const totalLen = cumLen[ n ];
	if ( totalLen < 1e-12 ) {

		return Array.from( { length: count }, () => [ pts[ 0 ][ 0 ], pts[ 0 ][ 1 ], pts[ 0 ][ 2 ] ] );

	}

	const out = [];
	let seg = 0;

	for ( let k = 0; k < count; k ++ ) {

		const target = ( k / count ) * totalLen;

		while ( seg < n - 1 && cumLen[ seg + 1 ] < target ) seg ++;

		const segStart = cumLen[ seg ];
		const segLen = cumLen[ seg + 1 ] - segStart;
		const t = segLen > 1e-12 ? ( target - segStart ) / segLen : 0;
		const a = pts[ seg ];
		const b = pts[ ( seg + 1 ) % n ];
		out.push( [
			a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t,
			a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t,
			a[ 2 ] + ( b[ 2 ] - a[ 2 ] ) * t
		] );

	}

	return out;

}

/**
 * Generates a closed CCW 2D rounded rectangle polyline in `(x, y)` coordinates.
 *
 * @private
 * @param {number} width - Full width.
 * @param {number} height - Full height/depth.
 * @param {number} cornerRadius - Fillet radius at corners.
 * @param {number} [cornerSegs=4] - Arc steps per corner quadrant.
 * @return {Array<Array<number>>} Closed CCW 2D points `[x, y]`.
 */
function _sampleRoundedRect2D( width, height, cornerRadius, cornerSegs = 4 ) {

	const hw = Math.max( 1e-5, width * 0.5 );
	const hd = Math.max( 1e-5, height * 0.5 );
	const cr = Math.max( 0, Math.min( cornerRadius, hw * 0.95, hd * 0.95 ) );

	if ( cr <= 1e-6 ) {

		return [
			[ hw, - hd ],
			[ hw, hd ],
			[ - hw, hd ],
			[ - hw, - hd ]
		];

	}

	const pts = [];
	const ix = hw - cr;
	const iy = hd - cr;
	const corners = [
		{ cx: ix, cy: iy, a0: 0, a1: Math.PI * 0.5 },
		{ cx: - ix, cy: iy, a0: Math.PI * 0.5, a1: Math.PI },
		{ cx: - ix, cy: - iy, a0: Math.PI, a1: Math.PI * 1.5 },
		{ cx: ix, cy: - iy, a0: Math.PI * 1.5, a1: TWO_PI }
	];

	for ( let c = 0; c < 4; c ++ ) {

		const cfg = corners[ c ];

		for ( let s = 0; s <= cornerSegs; s ++ ) {

			const a = cfg.a0 + ( cfg.a1 - cfg.a0 ) * ( s / cornerSegs );
			pts.push( [ cfg.cx + Math.cos( a ) * cr, cfg.cy + Math.sin( a ) * cr ] );

		}

	}

	return pts;

}

/**
 * Samples a loft profile specification into `radialSegments` ordered 3D points `[x, y, z]`.
 *
 * @private
 * @param {Object} profile - Profile descriptor.
 * @param {number} radialSegments - Even ring sample count (`>= 4`).
 * @return {Array<Array<number>>} Sampled 3D ring points.
 */
function _sampleLoftProfile( profile, radialSegments ) {

	let ring;

	if ( Array.isArray( profile.points ) && profile.points.length >= 3 ) {

		const raw = profile.points.map( ( p ) => {

			if ( Array.isArray( p ) ) {

				return p.length >= 3 ? [ p[ 0 ], p[ 1 ], p[ 2 ] ] : [ p[ 0 ], 0, p[ 1 ] ];

			}

			return [ p.x || 0, p.y || 0, p.z || 0 ];

		} );
		ring = _resampleClosedRing( raw, radialSegments );

	} else {

		const shape = profile.shape || 'circle';

		if ( shape === 'roundedRect' ) {

			const w = profile.width !== undefined ? profile.width : ( profile.radiusX !== undefined ? profile.radiusX * 2 : ( profile.radius !== undefined ? profile.radius * 2 : 1 ) );
			const d = profile.depth !== undefined ? profile.depth : ( profile.radiusZ !== undefined ? profile.radiusZ * 2 : ( profile.radius !== undefined ? profile.radius * 2 : 1 ) );
			const cr = profile.cornerRadius !== undefined ? profile.cornerRadius : Math.min( w, d ) * 0.2;
			const raw2D = _sampleRoundedRect2D( w, d, cr, 6 );
			// Map 2D (x, y) -> XZ (x, 0, -y) to preserve CCW orientation viewed from +Y
			const raw3D = raw2D.map( ( p ) => [ p[ 0 ], 0, - p[ 1 ] ] );
			ring = _resampleClosedRing( raw3D, radialSegments );

		} else if ( shape === 'polygon' ) {

			const sides = Math.max( 3, Math.floor( profile.sides !== undefined ? profile.sides : 6 ) );
			const r = Math.max( 1e-5, profile.radius !== undefined ? profile.radius : 0.5 );
			const raw3D = [];

			for ( let s = 0; s < sides; s ++ ) {

				const a = ( s / sides ) * TWO_PI;
				raw3D.push( [ Math.cos( a ) * r, 0, - Math.sin( a ) * r ] );

			}

			ring = _resampleClosedRing( raw3D, radialSegments );

		} else {

			// 'circle' or 'oval'
			const rx = Math.max( 1e-5, profile.radiusX !== undefined ? profile.radiusX : ( profile.width !== undefined ? profile.width * 0.5 : ( profile.radius !== undefined ? profile.radius : 0.5 ) ) );
			const rz = Math.max( 1e-5, profile.radiusZ !== undefined ? profile.radiusZ : ( profile.depth !== undefined ? profile.depth * 0.5 : ( profile.radius !== undefined ? profile.radius : ( shape === 'oval' ? rx * 0.7 : rx ) ) ) );
			ring = [];

			for ( let k = 0; k < radialSegments; k ++ ) {

				const a = ( k / radialSegments ) * TWO_PI;
				ring.push( [ Math.cos( a ) * rx, 0, - Math.sin( a ) * rz ] );

			}

		}

	}

	// Apply optional scale, rotation, and position/y transform
	let sx = 1;
	let sy = 1;
	let sz = 1;

	if ( typeof profile.scale === 'number' ) {

		sx = sy = sz = profile.scale;

	} else if ( Array.isArray( profile.scale ) ) {

		sx = profile.scale[ 0 ] !== undefined ? profile.scale[ 0 ] : 1;
		sy = profile.scale[ 1 ] !== undefined ? profile.scale[ 1 ] : 1;
		sz = profile.scale[ 2 ] !== undefined ? profile.scale[ 2 ] : 1;

	}

	let rx = 0;
	let ry = 0;
	let rz = 0;

	if ( typeof profile.rotation === 'number' ) {

		ry = profile.rotation;

	} else if ( Array.isArray( profile.rotation ) ) {

		rx = profile.rotation[ 0 ] || 0;
		ry = profile.rotation[ 1 ] || 0;
		rz = profile.rotation[ 2 ] || 0;

	}

	let tx = 0;
	let ty = profile.y !== undefined ? profile.y : 0;
	let tz = 0;

	if ( Array.isArray( profile.position ) ) {

		tx = profile.position[ 0 ] || 0;
		ty = profile.position[ 1 ] !== undefined ? profile.position[ 1 ] : ty;
		tz = profile.position[ 2 ] || 0;

	} else if ( profile.position && typeof profile.position === 'object' ) {

		tx = profile.position.x || 0;
		ty = profile.position.y !== undefined ? profile.position.y : ty;
		tz = profile.position.z || 0;

	}

	const cx = Math.cos( rx );
	const sxR = Math.sin( rx );
	const cy = Math.cos( ry );
	const syR = Math.sin( ry );
	const cz = Math.cos( rz );
	const szR = Math.sin( rz );
	const hasRot = rx !== 0 || ry !== 0 || rz !== 0;

	for ( let k = 0; k < ring.length; k ++ ) {

		let x = ring[ k ][ 0 ] * sx;
		let y = ring[ k ][ 1 ] * sy;
		let z = ring[ k ][ 2 ] * sz;

		if ( hasRot ) {

			// XYZ Euler rotation
			const y1 = y * cx - z * sxR;
			const z1 = y * sxR + z * cx;
			const x2 = x * cy + z1 * syR;
			const z2 = - x * syR + z1 * cy;
			const x3 = x2 * cz - y1 * szR;
			const y3 = x2 * szR + y1 * cz;
			x = x3;
			y = y3;
			z = z2;

		}

		ring[ k ][ 0 ] = x + tx;
		ring[ k ][ 1 ] = y + ty;
		ring[ k ][ 2 ] = z + tz;

	}

	return ring;

}

/**
 * Linearly interpolates between two rings of equal vertex count.
 *
 * @private
 * @param {Array<Array<number>>} ringA - First ring.
 * @param {Array<Array<number>>} ringB - Second ring.
 * @param {number} t - Blend factor in `[0, 1]`.
 * @return {Array<Array<number>>} Interpolated ring.
 */
function _lerpRing( ringA, ringB, t ) {

	const out = new Array( ringA.length );

	for ( let i = 0; i < ringA.length; i ++ ) {

		const a = ringA[ i ];
		const b = ringB[ i ];
		out[ i ] = [
			a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t,
			a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t,
			a[ 2 ] + ( b[ 2 ] - a[ 2 ] ) * t
		];

	}

	return out;

}

/**
 * Computes centroid of a 3D ring.
 *
 * @private
 * @param {Array<Array<number>>} ring - Ring vertices.
 * @return {Array<number>} Centroid `[cx, cy, cz]`.
 */
function _ringCentroid( ring ) {

	let x = 0;
	let y = 0;
	let z = 0;
	const n = ring.length || 1;

	for ( let i = 0; i < ring.length; i ++ ) {

		x += ring[ i ][ 0 ];
		y += ring[ i ][ 1 ];
		z += ring[ i ][ 2 ];

	}

	return [ x / n, y / n, z / n ];

}

/**
 * All-quad cross-section loft generator supporting parametric shapes (`'circle'`, `'oval'`,
 * `'roundedRect'`, `'polygon'`) or raw point loops, automatic SubD support holding loops,
 * toroidal closed lofts, Coons grid-fill all-quad caps, and clean cylindrical UVs.
 *
 * @param {Array<Object>} profiles - Ordered cross-section profile descriptors (`length >= 2`).
 * @param {Object} [options={}] - Loft options.
 * @param {number} [options.radialSegments=16] - Even ring vertex count (`>= 4`).
 * @param {boolean} [options.capStart=true] - Close start ring with all-quad Coons grid fill.
 * @param {boolean} [options.capEnd=true] - Close end ring with all-quad Coons grid fill.
 * @param {boolean} [options.supportLoops=true] - Insert holding loops near caps and sharp transitions.
 * @param {boolean} [options.closed=false] - Connect last profile back to first to form a closed torus-like loop.
 * @return {BufferGeometry} Clean all-quad lofted geometry.
 */
export function createQuadLoft( profiles, options = {} ) {

	if ( ! Array.isArray( profiles ) || profiles.length < 2 ) {

		throw new Error( 'createQuadLoft: Expected at least 2 profile entries.' );

	}

	const opts = options || {};
	let radialSegments = Math.max( 4, Math.floor( opts.radialSegments !== undefined ? opts.radialSegments : 16 ) );
	if ( radialSegments % 2 !== 0 ) radialSegments ++;

	const closed = Boolean( opts.closed );
	const capStart = ! closed && ( opts.capStart !== undefined ? Boolean( opts.capStart ) : true );
	const capEnd = ! closed && ( opts.capEnd !== undefined ? Boolean( opts.capEnd ) : true );
	const supportLoops = opts.supportLoops !== undefined ? Boolean( opts.supportLoops ) : true;
	const supportOffset = Math.max( 0.02, Math.min( 0.2, opts.supportOffset !== undefined ? opts.supportOffset : 0.08 ) );

	const baseRings = profiles.map( ( p ) => _sampleLoftProfile( p, radialSegments ) );

	// Insert holding loops cleanly for crisp SubD creases near caps & marked profiles
	const rings = [];

	for ( let i = 0; i < baseRings.length; i ++ ) {

		if ( i > 0 && supportLoops && ( profiles[ i ].supportLoop === true ) ) {

			rings.push( _lerpRing( baseRings[ i - 1 ], baseRings[ i ], 1.0 - supportOffset ) );

		}

		rings.push( baseRings[ i ] );

		if ( i === 0 && supportLoops && capStart && baseRings.length >= 2 ) {

			rings.push( _lerpRing( baseRings[ 0 ], baseRings[ 1 ], supportOffset ) );

		} else if ( i < baseRings.length - 1 && supportLoops && ( profiles[ i ].supportLoop === true ) ) {

			rings.push( _lerpRing( baseRings[ i ], baseRings[ i + 1 ], supportOffset ) );

		}

		if ( i === baseRings.length - 2 && supportLoops && capEnd && baseRings.length >= 2 ) {

			rings.push( _lerpRing( baseRings[ i ], baseRings[ i + 1 ], 1.0 - supportOffset ) );

		}

	}

	const numRings = rings.length;
	const cols = radialSegments + 1;

	// Cumulative arc length along spine centroids for distortion-free V coordinates
	const centroids = rings.map( _ringCentroid );
	const vCoords = new Float64Array( numRings + ( closed ? 1 : 0 ) );

	for ( let r = 1; r < numRings; r ++ ) {

		const a = centroids[ r - 1 ];
		const b = centroids[ r ];
		vCoords[ r ] = vCoords[ r - 1 ] + Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ], b[ 2 ] - a[ 2 ] );

	}

	if ( closed ) {

		const a = centroids[ numRings - 1 ];
		const b = centroids[ 0 ];
		vCoords[ numRings ] = vCoords[ numRings - 1 ] + Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ], b[ 2 ] - a[ 2 ] );

	}

	const totalSpineLen = vCoords[ vCoords.length - 1 ] > 1e-9 ? vCoords[ vCoords.length - 1 ] : 1.0;

	const outPos = [];
	const outNorm = [];
	const outUV = [];
	const outIdx = [];

	const ringRowCount = closed ? numRings + 1 : numRings;

	for ( let r = 0; r < ringRowCount; r ++ ) {

		const ring = rings[ r % numRings ];
		const vCoord = vCoords[ r ] / totalSpineLen;

		for ( let k = 0; k < cols; k ++ ) {

			const pt = ring[ k % radialSegments ];
			outPos.push( pt[ 0 ], pt[ 1 ], pt[ 2 ] );
			outNorm.push( 0, 1, 0 );
			outUV.push( k / radialSegments, vCoord );

		}

	}

	// Emit side-wall quads
	for ( let r = 0; r < ringRowCount - 1; r ++ ) {

		const rowA = r * cols;
		const rowB = ( r + 1 ) * cols;

		for ( let k = 0; k < radialSegments; k ++ ) {

			const a = rowA + k;
			const b = rowA + k + 1;
			const c = rowB + k + 1;
			const d = rowB + k;

			outIdx.push( a, b, c );
			outIdx.push( a, c, d );

		}

	}

	// Compute smooth side-wall normals with seam wrap averaging
	const sidePosF32 = new Float32Array( outPos );
	const sideIdxU32 = new Uint32Array( outIdx );
	const sideNorms = _computeSmoothNormals( sidePosF32, sideIdxU32 );

	// Average UV seam column normals (k = 0 and k = radialSegments)
	for ( let r = 0; r < ringRowCount; r ++ ) {

		const i0 = ( r * cols ) * 3;
		const iLast = ( r * cols + radialSegments ) * 3;
		let nx = sideNorms[ i0 ] + sideNorms[ iLast ];
		let ny = sideNorms[ i0 + 1 ] + sideNorms[ iLast + 1 ];
		let nz = sideNorms[ i0 + 2 ] + sideNorms[ iLast + 2 ];
		const len = Math.hypot( nx, ny, nz );

		if ( len > 1e-12 ) {

			nx /= len;
			ny /= len;
			nz /= len;
			sideNorms[ i0 ] = sideNorms[ iLast ] = nx;
			sideNorms[ i0 + 1 ] = sideNorms[ iLast + 1 ] = ny;
			sideNorms[ i0 + 2 ] = sideNorms[ iLast + 2 ] = nz;

		}

	}

	if ( closed ) {

		// Average wrap row normals (r = 0 and r = numRings)
		for ( let k = 0; k < cols; k ++ ) {

			const i0 = k * 3;
			const iLast = ( numRings * cols + k ) * 3;
			let nx = sideNorms[ i0 ] + sideNorms[ iLast ];
			let ny = sideNorms[ i0 + 1 ] + sideNorms[ iLast + 1 ];
			let nz = sideNorms[ i0 + 2 ] + sideNorms[ iLast + 2 ];
			const len = Math.hypot( nx, ny, nz );

			if ( len > 1e-12 ) {

				nx /= len;
				ny /= len;
				nz /= len;
				sideNorms[ i0 ] = sideNorms[ iLast ] = nx;
				sideNorms[ i0 + 1 ] = sideNorms[ iLast + 1 ] = ny;
				sideNorms[ i0 + 2 ] = sideNorms[ iLast + 2 ] = nz;

			}

		}

	}

	for ( let i = 0; i < sideNorms.length; i ++ ) outNorm[ i ] = sideNorms[ i ];

	// Emit crisp all-quad start & end caps
	if ( capStart ) {

		const c0 = centroids[ 0 ];
		const c1 = centroids[ 1 ];
		let dx = c0[ 0 ] - c1[ 0 ];
		let dy = c0[ 1 ] - c1[ 1 ];
		let dz = c0[ 2 ] - c1[ 2 ];

		if ( Math.hypot( dx, dy, dz ) < 1e-9 ) {

			dx = 0;
			dy = - 1;
			dz = 0;

		}

		_appendQuadGridFillCap( rings[ 0 ], [ dx, dy, dz ], outPos, outNorm, outUV, outIdx );

	}

	if ( capEnd ) {

		const cLast = centroids[ numRings - 1 ];
		const cPrev = centroids[ numRings - 2 ];
		let dx = cLast[ 0 ] - cPrev[ 0 ];
		let dy = cLast[ 1 ] - cPrev[ 1 ];
		let dz = cLast[ 2 ] - cPrev[ 2 ];

		if ( Math.hypot( dx, dy, dz ) < 1e-9 ) {

			dx = 0;
			dy = 1;
			dz = 0;

		}

		_appendQuadGridFillCap( rings[ numRings - 1 ], [ dx, dy, dz ], outPos, outNorm, outUV, outIdx );

	}

	const finalPos = new Float32Array( outPos );
	const finalNorm = new Float32Array( outNorm );
	const finalUV = new Float32Array( outUV );
	const finalIdx = new Uint32Array( outIdx );

	// Ensure outward CCW orientation for closed or fully capped volumes
	if ( closed || ( capStart && capEnd ) ) {

		if ( _computeSignedVolume( finalPos, finalIdx ) < 0 ) {

			_flipWindingInPlace( finalIdx, finalNorm );

		}

	}

	return _buildGeometry( finalPos, finalIdx, finalNorm, finalUV );

}

/**
 * Clean all-quad surface of revolution around the Y axis from a 2D profile `Array<[radius, y]>`
 * (or `{ r, y }` / `{ radius, y }`), featuring automatic holding loops at sharp profile bends,
 * pole-safe Coons grid-fill capping (zero pinching triangle fans at `r = 0`), outward normals,
 * and clean UVs.
 *
 * @param {Array<Array<number>|Object>} profile2D - Ordered 2D profile points (`length >= 2`).
 * @param {Object} [options={}] - Lathe configuration.
 * @param {number} [options.radialSegments=24] - Even circumferential segment count (`>= 4`).
 * @param {boolean} [options.supportLoops=true] - Insert holding loops around sharp profile bends (`> 30°`).
 * @param {boolean} [options.capStart=true] - Cap open start radius (`r > 0`) with all-quad grid fill.
 * @param {boolean} [options.capEnd=true] - Cap open end radius (`r > 0`) with all-quad grid fill.
 * @param {number} [options.creaseAngle=45] - Hard-edge crease angle for crisp lathe shoulders.
 * @return {BufferGeometry} Clean all-quad lathe geometry.
 */
export function createQuadLathe( profile2D, options = {} ) {

	if ( ! Array.isArray( profile2D ) || profile2D.length < 2 ) {

		throw new Error( 'createQuadLathe: Expected at least 2 profile points.' );

	}

	const opts = options || {};
	let radialSegments = Math.max( 4, Math.floor( opts.radialSegments !== undefined ? opts.radialSegments : 24 ) );
	if ( radialSegments % 2 !== 0 ) radialSegments ++;

	const supportLoops = opts.supportLoops !== undefined ? Boolean( opts.supportLoops ) : true;
	const capStartOpt = opts.capStart !== undefined ? Boolean( opts.capStart ) : true;
	const capEndOpt = opts.capEnd !== undefined ? Boolean( opts.capEnd ) : true;
	const creaseAngle = opts.creaseAngle !== undefined ? opts.creaseAngle : 45;

	// Normalize profile points to [r, y] and drop consecutive duplicates
	const rawPts = [];

	for ( let i = 0; i < profile2D.length; i ++ ) {

		const entry = profile2D[ i ];
		let r;
		let y;

		if ( Array.isArray( entry ) ) {

			r = entry[ 0 ];
			y = entry[ 1 ];

		} else {

			r = entry.r !== undefined ? entry.r : ( entry.radius !== undefined ? entry.radius : entry.x );
			y = entry.y;

		}

		r = Math.max( 0, Number.isFinite( r ) ? r : 0 );
		y = Number.isFinite( y ) ? y : 0;

		if ( rawPts.length > 0 ) {

			const prev = rawPts[ rawPts.length - 1 ];
			if ( Math.hypot( r - prev[ 0 ], y - prev[ 1 ] ) < 1e-6 ) continue;

		}

		rawPts.push( [ r, y ] );

	}

	if ( rawPts.length < 2 ) {

		throw new Error( 'createQuadLathe: Profile must contain at least 2 distinct points.' );

	}

	// Ensure profile flows bottom-to-top so outward normals point radially away from Y axis
	if ( rawPts[ rawPts.length - 1 ][ 1 ] < rawPts[ 0 ][ 1 ] ) {

		rawPts.reverse();

	}

	// Detect pole endpoints (r <= 1e-4) and convert them to pole-safe Coons grid-fill caps
	let startDomeApex = null;
	let endDomeApex = null;
	let capStart = capStartOpt;
	let capEnd = capEndOpt;

	if ( rawPts[ 0 ][ 0 ] <= 1e-4 && rawPts.length >= 3 ) {

		startDomeApex = [ 0, rawPts[ 0 ][ 1 ], 0 ];
		rawPts.shift();
		capStart = true;

	}

	if ( rawPts[ rawPts.length - 1 ][ 0 ] <= 1e-4 && rawPts.length >= 3 ) {

		endDomeApex = [ 0, rawPts[ rawPts.length - 1 ][ 1 ], 0 ];
		rawPts.pop();
		capEnd = true;

	}

	// Clamp any remaining interior zero-radius points to a tiny positive collar
	for ( let i = 0; i < rawPts.length; i ++ ) {

		if ( rawPts[ i ][ 0 ] < 1e-4 ) rawPts[ i ][ 0 ] = 1e-4;

	}

	// Insert holding loops around sharp 2D profile bends (> 30 degrees)
	let pts = rawPts;

	if ( supportLoops && rawPts.length >= 3 ) {

		pts = [ rawPts[ 0 ] ];
		const cosBend = Math.cos( 30 * DEG_TO_RAD );

		for ( let i = 1; i < rawPts.length - 1; i ++ ) {

			const prev = rawPts[ i - 1 ];
			const curr = rawPts[ i ];
			const next = rawPts[ i + 1 ];

			const d0r = curr[ 0 ] - prev[ 0 ];
			const d0y = curr[ 1 ] - prev[ 1 ];
			const d1r = next[ 0 ] - curr[ 0 ];
			const d1y = next[ 1 ] - curr[ 1 ];
			const len0 = Math.hypot( d0r, d0y );
			const len1 = Math.hypot( d1r, d1y );

			if ( len0 > 1e-5 && len1 > 1e-5 ) {

				const dot = ( d0r * d1r + d0y * d1y ) / ( len0 * len1 );

				if ( dot < cosBend ) {

					const tIn = Math.min( 0.12, 0.015 / len0 );
					const tOut = Math.min( 0.12, 0.015 / len1 );
					pts.push( [ curr[ 0 ] - d0r * tIn, curr[ 1 ] - d0y * tIn ] );
					pts.push( curr );
					pts.push( [ curr[ 0 ] + d1r * tOut, curr[ 1 ] + d1y * tOut ] );
					continue;

				}

			}

			pts.push( curr );

		}

		pts.push( rawPts[ rawPts.length - 1 ] );

	}

	const numRings = pts.length;
	const cols = radialSegments + 1;

	const arcLen = new Float64Array( numRings );

	for ( let r = 1; r < numRings; r ++ ) {

		arcLen[ r ] = arcLen[ r - 1 ] + Math.hypot( pts[ r ][ 0 ] - pts[ r - 1 ][ 0 ], pts[ r ][ 1 ] - pts[ r - 1 ][ 1 ] );

	}

	const totalArc = arcLen[ numRings - 1 ] > 1e-9 ? arcLen[ numRings - 1 ] : 1.0;

	const rings3D = [];
	const outPos = [];
	const outNorm = [];
	const outUV = [];
	const outIdx = [];

	for ( let r = 0; r < numRings; r ++ ) {

		const rad = pts[ r ][ 0 ];
		const y = pts[ r ][ 1 ];
		const vCoord = arcLen[ r ] / totalArc;
		const ring = [];

		for ( let k = 0; k < cols; k ++ ) {

			const a = ( k / radialSegments ) * TWO_PI;
			const x = Math.cos( a ) * rad;
			const z = - Math.sin( a ) * rad;
			outPos.push( x, y, z );
			outNorm.push( Math.cos( a ), 0, - Math.sin( a ) );
			outUV.push( k / radialSegments, vCoord );
			if ( k < radialSegments ) ring.push( [ x, y, z ] );

		}

		rings3D.push( ring );

	}

	for ( let r = 0; r < numRings - 1; r ++ ) {

		const rowA = r * cols;
		const rowB = ( r + 1 ) * cols;

		for ( let k = 0; k < radialSegments; k ++ ) {

			const a = rowA + k;
			const b = rowA + k + 1;
			const c = rowB + k + 1;
			const d = rowB + k;

			outIdx.push( a, b, c );
			outIdx.push( a, c, d );

		}

	}

	// Recompute side-wall crease-aware normals cleanly before appending caps
	const sidePosF32 = new Float32Array( outPos );
	const sideIdxU32 = new Uint32Array( outIdx );
	const sideNorms = _computeSmoothNormals( sidePosF32, sideIdxU32 );

	// Average UV seam column normals
	for ( let r = 0; r < numRings; r ++ ) {

		const i0 = ( r * cols ) * 3;
		const iLast = ( r * cols + radialSegments ) * 3;
		let nx = sideNorms[ i0 ] + sideNorms[ iLast ];
		let ny = sideNorms[ i0 + 1 ] + sideNorms[ iLast + 1 ];
		let nz = sideNorms[ i0 + 2 ] + sideNorms[ iLast + 2 ];
		const len = Math.hypot( nx, ny, nz );

		if ( len > 1e-12 ) {

			nx /= len;
			ny /= len;
			nz /= len;
			sideNorms[ i0 ] = sideNorms[ iLast ] = nx;
			sideNorms[ i0 + 1 ] = sideNorms[ iLast + 1 ] = ny;
			sideNorms[ i0 + 2 ] = sideNorms[ iLast + 2 ] = nz;

		}

	}

	for ( let i = 0; i < sideNorms.length; i ++ ) outNorm[ i ] = sideNorms[ i ];

	if ( capStart ) {

		_appendQuadGridFillCap( rings3D[ 0 ], [ 0, - 1, 0 ], outPos, outNorm, outUV, outIdx, 0.78, startDomeApex );

	}

	if ( capEnd ) {

		_appendQuadGridFillCap( rings3D[ numRings - 1 ], [ 0, 1, 0 ], outPos, outNorm, outUV, outIdx, 0.78, endDomeApex );

	}

	const finalPos = new Float32Array( outPos );
	const finalNorm = new Float32Array( outNorm );
	const finalUV = new Float32Array( outUV );
	const finalIdx = new Uint32Array( outIdx );

	if ( capStart && capEnd ) {

		if ( _computeSignedVolume( finalPos, finalIdx ) < 0 ) {

			_flipWindingInPlace( finalIdx, finalNorm );

		}

	}

	// Optional sharp-shoulder crease split when requested and mesh has sharp bends
	if ( creaseAngle > 0 && creaseAngle < 180 && opts.splitCreases === true ) {

		const creased = _computeCreaseAwareBuffers( finalPos, finalIdx, creaseAngle, finalUV );
		return _buildGeometry( creased.positions, creased.indices, creased.normals, creased.uvs );

	}

	return _buildGeometry( finalPos, finalIdx, finalNorm, finalUV );

}

/**
 * Checks whether a 2D CCW simple polygon is strictly convex.
 *
 * @private
 * @param {Array<Array<number>>} poly - 2D CCW polygon vertices `[x, y]`.
 * @return {boolean} True when every turn is convex (`cross >= -1e-9`).
 */
function _isConvex2D( poly ) {

	const n = poly.length;
	if ( n < 3 ) return false;

	for ( let i = 0; i < n; i ++ ) {

		const a = poly[ i ];
		const b = poly[ ( i + 1 ) % n ];
		const c = poly[ ( i + 2 ) % n ];
		const cross = ( b[ 0 ] - a[ 0 ] ) * ( c[ 1 ] - b[ 1 ] ) - ( b[ 1 ] - a[ 1 ] ) * ( c[ 0 ] - b[ 0 ] );
		if ( cross < - 1e-7 ) return false;

	}

	return true;

}

/**
 * Ear-clipping triangulator for arbitrary simple 2D CCW polygons (handles concave and odd-sided shapes).
 *
 * @private
 * @param {Array<Array<number>>} poly - 2D CCW polygon vertices `[x, y]`.
 * @return {Array<number>} Flat triangle vertex indices referencing `poly`.
 */
function _earClip2D( poly ) {

	const n = poly.length;
	if ( n < 3 ) return [];
	if ( n === 3 ) return [ 0, 1, 2 ];

	const indices = [];
	const verts = [];
	for ( let i = 0; i < n; i ++ ) verts.push( i );

	const pointInTriangle = ( px, py, ax, ay, bx, by, cx, cy ) => {

		const c1 = ( bx - ax ) * ( py - ay ) - ( by - ay ) * ( px - ax );
		const c2 = ( cx - bx ) * ( py - by ) - ( cy - by ) * ( px - bx );
		const c3 = ( ax - cx ) * ( py - cy ) - ( ay - cy ) * ( px - cx );
		return c1 >= - 1e-9 && c2 >= - 1e-9 && c3 >= - 1e-9;

	};

	let guard = n * n;

	while ( verts.length > 3 && guard -- > 0 ) {

		const m = verts.length;
		let earFound = false;

		for ( let i = 0; i < m; i ++ ) {

			const iPrev = verts[ ( i - 1 + m ) % m ];
			const iCurr = verts[ i ];
			const iNext = verts[ ( i + 1 ) % m ];

			const a = poly[ iPrev ];
			const b = poly[ iCurr ];
			const c = poly[ iNext ];

			const cross = ( b[ 0 ] - a[ 0 ] ) * ( c[ 1 ] - a[ 1 ] ) - ( b[ 1 ] - a[ 1 ] ) * ( c[ 0 ] - a[ 0 ] );
			if ( cross <= 1e-10 ) continue;

			let containsPoint = false;

			for ( let j = 0; j < m; j ++ ) {

				const idx = verts[ j ];
				if ( idx === iPrev || idx === iCurr || idx === iNext ) continue;
				const p = poly[ idx ];

				if ( pointInTriangle( p[ 0 ], p[ 1 ], a[ 0 ], a[ 1 ], b[ 0 ], b[ 1 ], c[ 0 ], c[ 1 ] ) ) {

					containsPoint = true;
					break;

				}

			}

			if ( ! containsPoint ) {

				indices.push( iPrev, iCurr, iNext );
				verts.splice( i, 1 );
				earFound = true;
				break;

			}

		}

		if ( ! earFound ) break;

	}

	if ( verts.length === 3 ) {

		indices.push( verts[ 0 ], verts[ 1 ], verts[ 2 ] );

	}

	return indices;

}

/**
 * Clean beveled extrusion from a 2D closed polygon or shape descriptor
 * (`{ shape: 'rect' | 'roundedRect' | 'circle' | 'polygon', ... }` or `Array<[x, y]>`),
 * featuring quad-strip bevel arcs, all-quad Coons grid-fill caps for even convex polygons
 * (with ear-clipping fallback for odd/concave polygons), guaranteed outward winding,
 * crease-aware normals, and clean box UVs.
 *
 * @param {Array<Array<number>|Object>|Object} points2D - 2D polygon points or parametric shape descriptor.
 * @param {Object} [options={}] - Extrusion options.
 * @param {number} [options.depth=0.2] - Straight body extrusion depth along Z.
 * @param {number} [options.bevelThickness=0.02] - Bevel extension along Z on each cap.
 * @param {number} [options.bevelSize=0.02] - Inward bevel inset distance in XY.
 * @param {number} [options.bevelSegments=2] - Curved bevel segments per front/back edge.
 * @param {boolean} [options.center=true] - Center geometry along Z around `z = 0`.
 * @param {number} [options.creaseAngle=45] - Hard-edge crease angle in degrees.
 * @return {BufferGeometry} Watertight beveled extruded geometry.
 */
export function createQuadExtrude( points2D, options = {} ) {

	const opts = options || {};
	let poly = [];

	if ( Array.isArray( points2D ) ) {

		for ( let i = 0; i < points2D.length; i ++ ) {

			const p = points2D[ i ];
			const x = Array.isArray( p ) ? p[ 0 ] : p.x;
			const y = Array.isArray( p ) ? p[ 1 ] : p.y;
			if ( Number.isFinite( x ) && Number.isFinite( y ) ) poly.push( [ x, y ] );

		}

	} else if ( points2D && typeof points2D === 'object' ) {

		const shape = points2D.shape || 'rect';
		const w = Math.max( 1e-5, points2D.width !== undefined ? points2D.width : 1 );
		const h = Math.max( 1e-5, points2D.height !== undefined ? points2D.height : ( points2D.depth2D !== undefined ? points2D.depth2D : 1 ) );

		if ( shape === 'roundedRect' ) {

			const cr = points2D.cornerRadius !== undefined ? points2D.cornerRadius : Math.min( w, h ) * 0.2;
			const segs = Math.max( 1, Math.floor( points2D.cornerSegments !== undefined ? points2D.cornerSegments : 3 ) );
			poly = _sampleRoundedRect2D( w, h, cr, segs );

		} else if ( shape === 'circle' ) {

			const r = Math.max( 1e-5, points2D.radius !== undefined ? points2D.radius : 0.5 );
			let segs = Math.max( 4, Math.floor( points2D.segments !== undefined ? points2D.segments : 16 ) );
			if ( segs % 2 !== 0 ) segs ++;

			for ( let i = 0; i < segs; i ++ ) {

				const a = ( i / segs ) * TWO_PI;
				poly.push( [ Math.cos( a ) * r, Math.sin( a ) * r ] );

			}

		} else if ( shape === 'polygon' ) {

			const r = Math.max( 1e-5, points2D.radius !== undefined ? points2D.radius : 0.5 );
			const sides = Math.max( 3, Math.floor( points2D.sides !== undefined ? points2D.sides : 6 ) );

			for ( let i = 0; i < sides; i ++ ) {

				const a = ( i / sides ) * TWO_PI;
				poly.push( [ Math.cos( a ) * r, Math.sin( a ) * r ] );

			}

		} else {

			// 'rect'
			const hw = w * 0.5;
			const hd = h * 0.5;
			poly = [
				[ - hw, - hd ],
				[ hw, - hd ],
				[ hw, hd ],
				[ - hw, hd ]
			];

		}

	}

	// Deduplicate consecutive identical points
	const cleaned = [];

	for ( let i = 0; i < poly.length; i ++ ) {

		const curr = poly[ i ];
		const prev = cleaned.length > 0 ? cleaned[ cleaned.length - 1 ] : null;
		if ( ! prev || Math.hypot( curr[ 0 ] - prev[ 0 ], curr[ 1 ] - prev[ 1 ] ) > 1e-6 ) {

			cleaned.push( curr );

		}

	}

	if ( cleaned.length > 1 ) {

		const first = cleaned[ 0 ];
		const last = cleaned[ cleaned.length - 1 ];
		if ( Math.hypot( first[ 0 ] - last[ 0 ], first[ 1 ] - last[ 1 ] ) <= 1e-6 ) {

			cleaned.pop();

		}

	}

	if ( cleaned.length < 3 ) {

		throw new Error( 'createQuadExtrude: Expected a 2D polygon with at least 3 distinct vertices.' );

	}

	// Ensure CCW 2D winding
	let area2 = 0;

	for ( let i = 0; i < cleaned.length; i ++ ) {

		const a = cleaned[ i ];
		const b = cleaned[ ( i + 1 ) % cleaned.length ];
		area2 += a[ 0 ] * b[ 1 ] - b[ 0 ] * a[ 1 ];

	}

	if ( area2 < 0 ) cleaned.reverse();

	// Compute 2D bounding extent for safe bevel clamping
	let minX = Infinity;
	let minY = Infinity;
	let maxX = - Infinity;
	let maxY = - Infinity;

	for ( let i = 0; i < cleaned.length; i ++ ) {

		const p = cleaned[ i ];
		if ( p[ 0 ] < minX ) minX = p[ 0 ];
		if ( p[ 1 ] < minY ) minY = p[ 1 ];
		if ( p[ 0 ] > maxX ) maxX = p[ 0 ];
		if ( p[ 1 ] > maxY ) maxY = p[ 1 ];

	}

	const minSpan2D = Math.max( 1e-5, Math.min( maxX - minX, maxY - minY ) );
	const depth = Math.max( 1e-5, opts.depth !== undefined ? opts.depth : 0.2 );
	const bevelSegments = Math.max( 0, Math.floor( opts.bevelSegments !== undefined ? opts.bevelSegments : 2 ) );
	const rawBevelSize = opts.bevelSize !== undefined ? opts.bevelSize : 0.02;
	const rawBevelThick = opts.bevelThickness !== undefined ? opts.bevelThickness : 0.02;
	const useBevel = bevelSegments > 0 && rawBevelSize > 1e-6 && rawBevelThick > 1e-6;
	const bevelSize = useBevel ? Math.min( rawBevelSize, minSpan2D * 0.35 ) : 0;
	const bevelThickness = useBevel ? rawBevelThick : 0;
	const center = opts.center !== undefined ? Boolean( opts.center ) : true;
	const creaseAngle = opts.creaseAngle !== undefined ? opts.creaseAngle : 45;

	const m = cleaned.length;

	// Compute miter-clamped inward offset vectors for each 2D CCW vertex
	const inwardDirs = new Array( m );

	for ( let i = 0; i < m; i ++ ) {

		const prev = cleaned[ ( i - 1 + m ) % m ];
		const curr = cleaned[ i ];
		const next = cleaned[ ( i + 1 ) % m ];

		let e0x = curr[ 0 ] - prev[ 0 ];
		let e0y = curr[ 1 ] - prev[ 1 ];
		const l0 = Math.hypot( e0x, e0y ) || 1;
		e0x /= l0;
		e0y /= l0;

		let e1x = next[ 0 ] - curr[ 0 ];
		let e1y = next[ 1 ] - curr[ 1 ];
		const l1 = Math.hypot( e1x, e1y ) || 1;
		e1x /= l1;
		e1y /= l1;

		// Left-hand inward normals for CCW polygon
		const n0x = - e0y;
		const n0y = e0x;
		const n1x = - e1y;
		const n1y = e1x;

		let mx = n0x + n1x;
		let my = n0y + n1y;
		const mLen = Math.hypot( mx, my );

		if ( mLen > 1e-6 ) {

			mx /= mLen;
			my /= mLen;
			const cosHalf = Math.max( 0.4, mx * n0x + my * n0y );
			const miterScale = Math.min( 2.2, 1.0 / cosHalf );
			inwardDirs[ i ] = [ mx * miterScale, my * miterScale ];

		} else {

			inwardDirs[ i ] = [ n0x, n0y ];

		}

	}

	const zOffset = center ? 0 : ( depth * 0.5 + bevelThickness );
	const halfBody = depth * 0.5;

	// Build Z-ordered rings from back (-Z) to front (+Z)
	const slices = [];

	if ( useBevel ) {

		// Back bevel from cap (angle=0, inset=bevelSize, z=-halfBody-bevelThickness) to body (angle=PI/2, inset=0, z=-halfBody)
		for ( let s = 0; s <= bevelSegments; s ++ ) {

			const a = ( s / bevelSegments ) * ( Math.PI * 0.5 );
			const inset = bevelSize * ( 1.0 - Math.sin( a ) );
			const z = zOffset - halfBody - bevelThickness * Math.cos( a );
			slices.push( { inset, z } );

		}

		// Front bevel from body (angle=0, inset=0, z=+halfBody) to cap (angle=PI/2, inset=bevelSize, z=+halfBody+bevelThickness)
		for ( let s = 0; s <= bevelSegments; s ++ ) {

			const a = ( s / bevelSegments ) * ( Math.PI * 0.5 );
			const inset = bevelSize * ( 1.0 - Math.cos( a ) );
			const z = zOffset + halfBody + bevelThickness * Math.sin( a );
			slices.push( { inset, z } );

		}

	} else {

		slices.push( { inset: 0, z: zOffset - halfBody } );
		slices.push( { inset: 0, z: zOffset + halfBody } );

	}

	const rings3D = slices.map( ( sl ) => {

		const ring = new Array( m );

		for ( let i = 0; i < m; i ++ ) {

			ring[ i ] = [
				cleaned[ i ][ 0 ] + inwardDirs[ i ][ 0 ] * sl.inset,
				cleaned[ i ][ 1 ] + inwardDirs[ i ][ 1 ] * sl.inset,
				sl.z
			];

		}

		return ring;

	} );

	const outPos = [];
	const outNorm = [];
	const outUV = [];
	const outIdx = [];

	const numRings = rings3D.length;

	for ( let r = 0; r < numRings; r ++ ) {

		const ring = rings3D[ r ];

		for ( let i = 0; i < m; i ++ ) {

			outPos.push( ring[ i ][ 0 ], ring[ i ][ 1 ], ring[ i ][ 2 ] );
			outNorm.push( 0, 0, 1 );
			outUV.push( 0, 0 );

		}

	}

	// Side & bevel quad strips: CCW ring in XY extruding toward +Z => outward normal is (b - a) x (d - a)
	// Since ring goes CCW in XY (tangent T) and +Z is along (d - a), T x (+Z) points OUTWARD!
	for ( let r = 0; r < numRings - 1; r ++ ) {

		const rowA = r * m;
		const rowB = ( r + 1 ) * m;

		for ( let i = 0; i < m; i ++ ) {

			const next = ( i + 1 ) % m;
			const a = rowA + i;
			const b = rowA + next;
			const c = rowB + next;
			const d = rowB + i;
			outIdx.push( a, b, c );
			outIdx.push( a, c, d );

		}

	}

	// Cap back (-Z) and front (+Z)
	const canQuadCap = ( m % 2 === 0 ) && m >= 4 && _isConvex2D( cleaned );
	const backRing = rings3D[ 0 ];
	const frontRing = rings3D[ numRings - 1 ];

	if ( canQuadCap ) {

		_appendQuadGridFillCap( backRing, [ 0, 0, - 1 ], outPos, outNorm, outUV, outIdx, 0.78 );
		_appendQuadGridFillCap( frontRing, [ 0, 0, 1 ], outPos, outNorm, outUV, outIdx, 0.78 );

	} else {

		const backPoly2D = backRing.map( ( p ) => [ p[ 0 ], p[ 1 ] ] );
		const frontPoly2D = frontRing.map( ( p ) => [ p[ 0 ], p[ 1 ] ] );
		const backTris = _earClip2D( backPoly2D );
		const frontTris = _earClip2D( frontPoly2D );

		const backBase = ( outPos.length / 3 ) | 0;

		for ( let i = 0; i < m; i ++ ) {

			outPos.push( backRing[ i ][ 0 ], backRing[ i ][ 1 ], backRing[ i ][ 2 ] );
			outNorm.push( 0, 0, - 1 );
			outUV.push( 0, 0 );

		}

		// Reverse winding for -Z face
		for ( let t = 0; t < backTris.length; t += 3 ) {

			outIdx.push( backBase + backTris[ t ], backBase + backTris[ t + 2 ], backBase + backTris[ t + 1 ] );

		}

		const frontBase = ( outPos.length / 3 ) | 0;

		for ( let i = 0; i < m; i ++ ) {

			outPos.push( frontRing[ i ][ 0 ], frontRing[ i ][ 1 ], frontRing[ i ][ 2 ] );
			outNorm.push( 0, 0, 1 );
			outUV.push( 0, 0 );

		}

		for ( let t = 0; t < frontTris.length; t += 3 ) {

			outIdx.push( frontBase + frontTris[ t ], frontBase + frontTris[ t + 1 ], frontBase + frontTris[ t + 2 ] );

		}

	}

	const rawPos = new Float32Array( outPos );
	const rawIdx = new Uint32Array( outIdx );

	if ( _computeSignedVolume( rawPos, rawIdx ) < 0 ) {

		_flipWindingInPlace( rawIdx );

	}

	// Weld and compute crisp crease-aware normals + clean box UVs
	const tempGeo = _buildGeometry( rawPos, rawIdx );
	const welded = _weldSpatialBuffers( tempGeo, 1e-6 );
	tempGeo.dispose();

	const creased = _computeCreaseAwareBuffers( welded.positions, welded.indices, creaseAngle );
	const finalGeo = _buildGeometry( creased.positions, creased.indices, creased.normals );
	generateCleanUVs( finalGeo, { mode: 'box', inPlace: true } );
	return finalGeo;

}

/**
 * Parallel-transport (Bishop frame) twist-free all-quad tube/pipe/handle/limb generator
 * along a 3D point array or Three.js `Curve`, supporting radius tapering `( t ) => number`,
 * closed twist-compensated loops, all-quad Coons grid-fill caps, and clean UVs.
 *
 * @param {Array<Array<number>|Vector3>|Object} pointsOrCurve - Array of 3D points (`>= 2`) or Three.js `Curve`.
 * @param {Object} [options={}] - Tube configuration.
 * @param {number|Function} [options.radius=0.05] - Constant tube radius or `( t ) => number` taper function (`t in [0, 1]`).
 * @param {number} [options.tubularSegments=24] - Spine segment count (`>= 2`).
 * @param {number} [options.radialSegments=12] - Even cross-section ring count (`>= 4`).
 * @param {boolean} [options.closed=false] - Connect end back to start with distributed twist compensation.
 * @param {boolean} [options.capStart=true] - Close start end with all-quad grid fill (ignored when `closed`).
 * @param {boolean} [options.capEnd=true] - Close end with all-quad grid fill (ignored when `closed`).
 * @param {boolean} [options.smooth=true] - Fit a `CatmullRomCurve3` when given `>= 3` control points.
 * @return {BufferGeometry} Twist-free all-quad tube geometry.
 */
export function createQuadTube( pointsOrCurve, options = {} ) {

	const opts = options || {};
	const closed = Boolean( opts.closed );
	const tubularSegments = Math.max( 2, Math.floor( opts.tubularSegments !== undefined ? opts.tubularSegments : 24 ) );
	let radialSegments = Math.max( 4, Math.floor( opts.radialSegments !== undefined ? opts.radialSegments : 12 ) );
	if ( radialSegments % 2 !== 0 ) radialSegments ++;

	const capStart = ! closed && ( opts.capStart !== undefined ? Boolean( opts.capStart ) : true );
	const capEnd = ! closed && ( opts.capEnd !== undefined ? Boolean( opts.capEnd ) : true );
	const smooth = opts.smooth !== undefined ? Boolean( opts.smooth ) : true;
	const radiusOpt = opts.radius !== undefined ? opts.radius : 0.05;
	const evalRadius = typeof radiusOpt === 'function'
		? ( t ) => Math.max( 1e-4, radiusOpt( t ) )
		: () => Math.max( 1e-4, Number.isFinite( radiusOpt ) ? radiusOpt : 0.05 );

	// Build uniform spine samples P[0 .. numRings - 1]
	const numRings = closed ? tubularSegments : tubularSegments + 1;
	const spine = new Array( numRings );

	if ( pointsOrCurve && typeof pointsOrCurve.getPoint === 'function' ) {

		for ( let i = 0; i < numRings; i ++ ) {

			const t = closed ? ( i / tubularSegments ) : ( i / tubularSegments );
			const p = pointsOrCurve.getPoint( t );
			spine[ i ] = [ p.x, p.y, p.z ];

		}

	} else if ( Array.isArray( pointsOrCurve ) && pointsOrCurve.length >= 2 ) {

		const ctrl = pointsOrCurve.map( ( p ) => {

			if ( Array.isArray( p ) ) return new Vector3( p[ 0 ] || 0, p[ 1 ] || 0, p[ 2 ] || 0 );
			return new Vector3( p.x || 0, p.y || 0, p.z || 0 );

		} );

		if ( ctrl.length >= 3 && smooth ) {

			const curve = new CatmullRomCurve3( ctrl, closed, 'centripetal', 0.5 );

			for ( let i = 0; i < numRings; i ++ ) {

				const t = i / tubularSegments;
				const p = curve.getPoint( t );
				spine[ i ] = [ p.x, p.y, p.z ];

			}

		} else {

			// Piecewise linear arc-length resampling
			const segCount = closed ? ctrl.length : ctrl.length - 1;
			const cumLen = new Float64Array( segCount + 1 );

			for ( let s = 0; s < segCount; s ++ ) {

				const a = ctrl[ s ];
				const b = ctrl[ ( s + 1 ) % ctrl.length ];
				cumLen[ s + 1 ] = cumLen[ s ] + a.distanceTo( b );

			}

			const totalLen = cumLen[ segCount ] > 1e-9 ? cumLen[ segCount ] : 1.0;
			let seg = 0;

			for ( let i = 0; i < numRings; i ++ ) {

				const target = ( i / tubularSegments ) * totalLen;
				while ( seg < segCount - 1 && cumLen[ seg + 1 ] < target ) seg ++;
				const span = cumLen[ seg + 1 ] - cumLen[ seg ];
				const u = span > 1e-12 ? ( target - cumLen[ seg ] ) / span : 0;
				const a = ctrl[ seg ];
				const b = ctrl[ ( seg + 1 ) % ctrl.length ];
				spine[ i ] = [
					a.x + ( b.x - a.x ) * u,
					a.y + ( b.y - a.y ) * u,
					a.z + ( b.z - a.z ) * u
				];

			}

		}

	} else {

		throw new Error( 'createQuadTube: Expected a Three.js Curve or an array of at least 2 3D points.' );

	}

	// Compute unit tangents T[i]
	const T = new Array( numRings );

	for ( let i = 0; i < numRings; i ++ ) {

		const prev = closed ? spine[ ( i - 1 + numRings ) % numRings ] : spine[ Math.max( 0, i - 1 ) ];
		const next = closed ? spine[ ( i + 1 ) % numRings ] : spine[ Math.min( numRings - 1, i + 1 ) ];
		let tx = next[ 0 ] - prev[ 0 ];
		let ty = next[ 1 ] - prev[ 1 ];
		let tz = next[ 2 ] - prev[ 2 ];
		const len = Math.hypot( tx, ty, tz );

		if ( len > 1e-12 ) {

			tx /= len;
			ty /= len;
			tz /= len;

		} else {

			tx = 0;
			ty = 1;
			tz = 0;

		}

		T[ i ] = [ tx, ty, tz ];

	}

	// Parallel-transport (Bishop) frame propagation
	const N = new Array( numRings );
	const B = new Array( numRings );

	const t0 = T[ 0 ];
	const ref = Math.abs( t0[ 1 ] ) < 0.9 ? [ 0, 1, 0 ] : [ 1, 0, 0 ];
	let n0x = ref[ 1 ] * t0[ 2 ] - ref[ 2 ] * t0[ 1 ];
	let n0y = ref[ 2 ] * t0[ 0 ] - ref[ 0 ] * t0[ 2 ];
	let n0z = ref[ 0 ] * t0[ 1 ] - ref[ 1 ] * t0[ 0 ];
	const n0Len = Math.hypot( n0x, n0y, n0z ) || 1;
	n0x /= n0Len;
	n0y /= n0Len;
	n0z /= n0Len;
	N[ 0 ] = [ n0x, n0y, n0z ];
	B[ 0 ] = [
		t0[ 1 ] * n0z - t0[ 2 ] * n0y,
		t0[ 2 ] * n0x - t0[ 0 ] * n0z,
		t0[ 0 ] * n0y - t0[ 1 ] * n0x
	];

	const transportNormal = ( prevN, prevT, currT ) => {

		const ax = prevT[ 1 ] * currT[ 2 ] - prevT[ 2 ] * currT[ 1 ];
		const ay = prevT[ 2 ] * currT[ 0 ] - prevT[ 0 ] * currT[ 2 ];
		const az = prevT[ 0 ] * currT[ 1 ] - prevT[ 1 ] * currT[ 0 ];
		const aLen = Math.hypot( ax, ay, az );

		let nx = prevN[ 0 ];
		let ny = prevN[ 1 ];
		let nz = prevN[ 2 ];

		if ( aLen > 1e-9 ) {

			const kx = ax / aLen;
			const ky = ay / aLen;
			const kz = az / aLen;
			const dot = Math.max( - 1, Math.min( 1, prevT[ 0 ] * currT[ 0 ] + prevT[ 1 ] * currT[ 1 ] + prevT[ 2 ] * currT[ 2 ] ) );
			const angle = Math.acos( dot );
			const cosA = Math.cos( angle );
			const sinA = Math.sin( angle );
			const kDotN = kx * nx + ky * ny + kz * nz;
			const cx = ky * nz - kz * ny;
			const cy = kz * nx - kx * nz;
			const cz = kx * ny - ky * nx;

			nx = nx * cosA + cx * sinA + kx * kDotN * ( 1 - cosA );
			ny = ny * cosA + cy * sinA + ky * kDotN * ( 1 - cosA );
			nz = nz * cosA + cz * sinA + kz * kDotN * ( 1 - cosA );

		}

		// Re-orthonormalize against currT
		const proj = nx * currT[ 0 ] + ny * currT[ 1 ] + nz * currT[ 2 ];
		nx -= proj * currT[ 0 ];
		ny -= proj * currT[ 1 ];
		nz -= proj * currT[ 2 ];
		const len = Math.hypot( nx, ny, nz ) || 1;
		return [ nx / len, ny / len, nz / len ];

	};

	for ( let i = 1; i < numRings; i ++ ) {

		const ni = transportNormal( N[ i - 1 ], T[ i - 1 ], T[ i ] );
		const ti = T[ i ];
		N[ i ] = ni;
		B[ i ] = [
			ti[ 1 ] * ni[ 2 ] - ti[ 2 ] * ni[ 1 ],
			ti[ 2 ] * ni[ 0 ] - ti[ 0 ] * ni[ 2 ],
			ti[ 0 ] * ni[ 1 ] - ti[ 1 ] * ni[ 0 ]
		];

	}

	// Closed-loop twist compensation so seam aligns seamlessly
	if ( closed ) {

		const nWrap = transportNormal( N[ numRings - 1 ], T[ numRings - 1 ], T[ 0 ] );
		const cosTwist = Math.max( - 1, Math.min( 1, nWrap[ 0 ] * N[ 0 ][ 0 ] + nWrap[ 1 ] * N[ 0 ][ 1 ] + nWrap[ 2 ] * N[ 0 ][ 2 ] ) );
		const sinTwist = nWrap[ 0 ] * B[ 0 ][ 0 ] + nWrap[ 1 ] * B[ 0 ][ 1 ] + nWrap[ 2 ] * B[ 0 ][ 2 ];
		const twist = Math.atan2( sinTwist, cosTwist );

		for ( let i = 1; i < numRings; i ++ ) {

			const corr = - twist * ( i / numRings );
			const c = Math.cos( corr );
			const s = Math.sin( corr );
			const ni = N[ i ];
			const bi = B[ i ];
			N[ i ] = [ ni[ 0 ] * c + bi[ 0 ] * s, ni[ 1 ] * c + bi[ 1 ] * s, ni[ 2 ] * c + bi[ 2 ] * s ];
			B[ i ] = [ - ni[ 0 ] * s + bi[ 0 ] * c, - ni[ 1 ] * s + bi[ 1 ] * c, - ni[ 2 ] * s + bi[ 2 ] * c ];

		}

	}

	const cols = radialSegments + 1;
	const rowCount = closed ? numRings + 1 : numRings;
	const rings3D = new Array( numRings );

	const outPos = [];
	const outNorm = [];
	const outUV = [];
	const outIdx = [];

	for ( let r = 0; r < rowCount; r ++ ) {

		const idx = r % numRings;
		const t = r / tubularSegments;
		const rad = evalRadius( closed ? ( idx / numRings ) : t );
		const p = spine[ idx ];
		const ni = N[ idx ];
		const bi = B[ idx ];
		const ring = r < numRings ? new Array( radialSegments ) : null;

		for ( let k = 0; k < cols; k ++ ) {

			const a = ( k / radialSegments ) * TWO_PI;
			const cosA = Math.cos( a );
			const sinA = Math.sin( a );

			const nx = cosA * ni[ 0 ] + sinA * bi[ 0 ];
			const ny = cosA * ni[ 1 ] + sinA * bi[ 1 ];
			const nz = cosA * ni[ 2 ] + sinA * bi[ 2 ];

			const px = p[ 0 ] + rad * nx;
			const py = p[ 1 ] + rad * ny;
			const pz = p[ 2 ] + rad * nz;

			outPos.push( px, py, pz );
			outNorm.push( nx, ny, nz );
			outUV.push( k / radialSegments, t );

			if ( ring && k < radialSegments ) ring[ k ] = [ px, py, pz ];

		}

		if ( ring ) rings3D[ r ] = ring;

	}

	for ( let r = 0; r < rowCount - 1; r ++ ) {

		const rowA = r * cols;
		const rowB = ( r + 1 ) * cols;

		for ( let k = 0; k < radialSegments; k ++ ) {

			const a = rowA + k;
			const b = rowA + k + 1;
			const c = rowB + k + 1;
			const d = rowB + k;
			outIdx.push( a, b, c );
			outIdx.push( a, c, d );

		}

	}

	// Recompute exact smooth normals accounting for radius taper
	const sideNorms = _computeSmoothNormals( new Float32Array( outPos ), new Uint32Array( outIdx ) );

	for ( let r = 0; r < rowCount; r ++ ) {

		const i0 = ( r * cols ) * 3;
		const iLast = ( r * cols + radialSegments ) * 3;
		const nx = sideNorms[ i0 ] + sideNorms[ iLast ];
		const ny = sideNorms[ i0 + 1 ] + sideNorms[ iLast + 1 ];
		const nz = sideNorms[ i0 + 2 ] + sideNorms[ iLast + 2 ];
		const len = Math.hypot( nx, ny, nz );

		if ( len > 1e-12 ) {

			sideNorms[ i0 ] = sideNorms[ iLast ] = nx / len;
			sideNorms[ i0 + 1 ] = sideNorms[ iLast + 1 ] = ny / len;
			sideNorms[ i0 + 2 ] = sideNorms[ iLast + 2 ] = nz / len;

		}

	}

	if ( closed ) {

		for ( let k = 0; k < cols; k ++ ) {

			const i0 = k * 3;
			const iLast = ( numRings * cols + k ) * 3;
			const nx = sideNorms[ i0 ] + sideNorms[ iLast ];
			const ny = sideNorms[ i0 + 1 ] + sideNorms[ iLast + 1 ];
			const nz = sideNorms[ i0 + 2 ] + sideNorms[ iLast + 2 ];
			const len = Math.hypot( nx, ny, nz );

			if ( len > 1e-12 ) {

				sideNorms[ i0 ] = sideNorms[ iLast ] = nx / len;
				sideNorms[ i0 + 1 ] = sideNorms[ iLast + 1 ] = ny / len;
				sideNorms[ i0 + 2 ] = sideNorms[ iLast + 2 ] = nz / len;

			}

		}

	}

	for ( let i = 0; i < sideNorms.length; i ++ ) outNorm[ i ] = sideNorms[ i ];

	if ( capStart ) {

		const tStart = T[ 0 ];
		_appendQuadGridFillCap( rings3D[ 0 ], [ - tStart[ 0 ], - tStart[ 1 ], - tStart[ 2 ] ], outPos, outNorm, outUV, outIdx );

	}

	if ( capEnd ) {

		const tEnd = T[ numRings - 1 ];
		_appendQuadGridFillCap( rings3D[ numRings - 1 ], [ tEnd[ 0 ], tEnd[ 1 ], tEnd[ 2 ] ], outPos, outNorm, outUV, outIdx );

	}

	const finalPos = new Float32Array( outPos );
	const finalNorm = new Float32Array( outNorm );
	const finalUV = new Float32Array( outUV );
	const finalIdx = new Uint32Array( outIdx );

	if ( closed || ( capStart && capEnd ) ) {

		if ( _computeSignedVolume( finalPos, finalIdx ) < 0 ) {

			_flipWindingInPlace( finalIdx, finalNorm );

		}

	}

	return _buildGeometry( finalPos, finalIdx, finalNorm, finalUV );

}

/**
 * Blender-style Mirror Modifier: clips geometry across the chosen symmetry plane
 * (`'x' | 'y' | 'z'`), strips internal septum triangles lying strictly on the symmetry plane,
 * reflects faces with reversed winding so outward normals stay valid, welds seam vertices,
 * and recomputes clean crease-aware normals.
 *
 * @param {BufferGeometry} geometry - Input half-mesh or mesh geometry (not mutated).
 * @param {Object} [options={}] - Mirror modifier configuration.
 * @param {string} [options.axis='x'] - Reflection axis (`'x' | 'y' | 'z'`).
 * @param {boolean} [options.clipCenter=true] - Clip faces crossing the symmetry plane and remove coplanar center walls.
 * @param {number} [options.clipTolerance=1e-4] - Tolerance for snapping vertices onto the symmetry plane.
 * @param {number} [options.mergeThreshold=1e-4] - Seam vertex welding threshold after mirroring.
 * @param {string} [options.side='auto'] - Side to preserve when clipping (`'auto' | 'positive' | 'negative'`).
 * @param {number} [options.creaseAngle=45] - Hard-edge crease angle for final normals.
 * @return {BufferGeometry} Symmetrically mirrored geometry.
 */
export function mirrorSymmetryMesh( geometry, options = {} ) {

	const opts = options || {};
	const axisChar = typeof opts.axis === 'string' ? opts.axis.toLowerCase() : 'x';
	const axisIdx = axisChar === 'y' ? 1 : ( axisChar === 'z' ? 2 : 0 );
	const clipCenter = opts.clipCenter !== undefined ? Boolean( opts.clipCenter ) : true;
	const clipTolerance = Math.max( 0, opts.clipTolerance !== undefined ? opts.clipTolerance : 1e-4 );
	const mergeThreshold = Math.max( 1e-7, opts.mergeThreshold !== undefined ? opts.mergeThreshold : 1e-4 );
	const creaseAngle = opts.creaseAngle !== undefined ? opts.creaseAngle : 45;

	const posAttr = geometry && geometry.attributes ? geometry.attributes.position : null;

	if ( ! posAttr || posAttr.count === 0 ) {

		return new BufferGeometry();

	}

	const cornerData = readCorners( geometry );
	const { size, values, materials } = cornerData || { size: 0, values: null, materials: null };
	const stride = 3 + size;
	const idxAttr = geometry.index;
	const triCount = ( ( idxAttr ? idxAttr.count : posAttr.count ) / 3 ) | 0;

	// Determine preserved half-space sign (+1 keeps coord >= 0, -1 keeps coord <= 0)
	let sideSign = 1;

	if ( opts.side === 'negative' ) {

		sideSign = - 1;

	} else if ( opts.side !== 'positive' ) {

		let minC = Infinity;
		let maxC = - Infinity;

		for ( let i = 0; i < posAttr.count; i ++ ) {

			const c = axisIdx === 0 ? posAttr.getX( i ) : ( axisIdx === 1 ? posAttr.getY( i ) : posAttr.getZ( i ) );
			if ( c < minC ) minC = c;
			if ( c > maxC ) maxC = c;

		}

		if ( maxC <= clipTolerance && minC < - clipTolerance ) {

			sideSign = - 1;

		}

	}

	// Clipping leaves at most two triangles, and each of them gets a mirrored copy
	const rawPos = new Float32Array( triCount * 36 );
	const rawValues = new Float32Array( triCount * 12 * size );
	const rawMaterials = materials && new Int32Array( triCount * 4 );
	let rawCount = 0;

	// x, y, z, texture coordinates and colors for the corners of a triangle, and of what is left of it
	const input = new Float64Array( 3 * stride );
	const poly = new Float64Array( 4 * stride );
	const dists = [ 0, 0, 0 ];

	const emitVert = ( verts, i, mirrored ) => {

		for ( let k = 0; k < 3; k ++ ) {

			const value = verts[ i * stride + k ];
			rawPos[ rawCount * 3 + k ] = mirrored && k === axisIdx ? - value : value;

		}

		for ( let k = 0; k < size; k ++ ) rawValues[ rawCount * size + k ] = verts[ i * stride + 3 + k ];

		rawCount ++;

	};

	const emitTri = ( verts, a, b, c, material ) => {

		if ( materials !== null ) rawMaterials.fill( material, rawCount / 3, rawCount / 3 + 2 );
		emitVert( verts, a, false );
		emitVert( verts, b, false );
		emitVert( verts, c, false );
		// Mirrored copy with reversed winding (a', c', b') to keep outward normal
		emitVert( verts, a, true );
		emitVert( verts, c, true );
		emitVert( verts, b, true );

	};

	for ( let t = 0; t < triCount; t ++ ) {

		const material = materials !== null ? materials[ t ] : - 1;

		for ( let i = 0; i < 3; i ++ ) {

			const idx = idxAttr ? idxAttr.getX( t * 3 + i ) : t * 3 + i;
			const o = i * stride;
			input[ o ] = posAttr.getX( idx );
			input[ o + 1 ] = posAttr.getY( idx );
			input[ o + 2 ] = posAttr.getZ( idx );

			for ( let k = 0; k < size; k ++ ) input[ o + 3 + k ] = values[ ( t * 3 + i ) * size + k ];

			if ( clipCenter && Math.abs( input[ o + axisIdx ] ) <= clipTolerance ) input[ o + axisIdx ] = 0;
			dists[ i ] = input[ o + axisIdx ] * sideSign;

		}

		if ( clipCenter ) {

			const [ d0, d1, d2 ] = dists;

			// Skip septum triangles lying strictly on the symmetry plane, and those on the clipped side
			if ( d0 <= 0 && d1 <= 0 && d2 <= 0 ) continue;

			if ( ! ( d0 >= 0 && d1 >= 0 && d2 >= 0 ) ) {

				// Clip triangle polygon against plane d >= 0 (Sutherland-Hodgman)
				let polyCount = 0;

				for ( let i = 0; i < 3; i ++ ) {

					const next = ( i + 1 ) % 3;
					const dCur = dists[ i ];
					const dNxt = dists[ next ];

					if ( dCur >= 0 ) {

						for ( let k = 0; k < stride; k ++ ) poly[ polyCount * stride + k ] = input[ i * stride + k ];
						polyCount ++;

					}

					if ( ( dCur > 0 && dNxt < 0 ) || ( dCur < 0 && dNxt > 0 ) ) {

						const alpha = dCur / ( dCur - dNxt );
						for ( let k = 0; k < stride; k ++ ) poly[ polyCount * stride + k ] = input[ i * stride + k ] + ( input[ next * stride + k ] - input[ i * stride + k ] ) * alpha;
						poly[ polyCount * stride + axisIdx ] = 0;
						polyCount ++;

					}

				}

				if ( polyCount >= 3 ) emitTri( poly, 0, 1, 2, material );
				if ( polyCount === 4 ) emitTri( poly, 0, 2, 3, material );
				continue;

			}

		}

		emitTri( input, 0, 1, 2, material );

	}

	const rawIdx = new Uint32Array( rawCount );
	for ( let i = 0; i < rawCount; i ++ ) rawIdx[ i ] = i;

	const tempGeo = _buildGeometry(
		rawPos.subarray( 0, rawCount * 3 ),
		rawIdx
	);

	// Weld seam vertices cleanly and recompute crease-aware normals
	const welded = _weldSpatialBuffers( tempGeo, mergeThreshold );
	tempGeo.dispose();

	// Strip any zero-area sliver introduced by clipping
	const cleanIdx = new Uint32Array( welded.indices.length );
	const sources = new Uint32Array( welded.indices.length );
	let cleanCount = 0;
	const fCount = ( welded.indices.length / 3 ) | 0;

	for ( let t = 0; t < fCount; t ++ ) {

		const b = t * 3;
		const ia = welded.indices[ b ];
		const ib = welded.indices[ b + 1 ];
		const ic = welded.indices[ b + 2 ];
		if ( ia === ib || ib === ic || ic === ia ) continue;

		const a3 = ia * 3;
		const b3 = ib * 3;
		const c3 = ic * 3;
		const abx = welded.positions[ b3 ] - welded.positions[ a3 ];
		const aby = welded.positions[ b3 + 1 ] - welded.positions[ a3 + 1 ];
		const abz = welded.positions[ b3 + 2 ] - welded.positions[ a3 + 2 ];
		const acx = welded.positions[ c3 ] - welded.positions[ a3 ];
		const acy = welded.positions[ c3 + 1 ] - welded.positions[ a3 + 1 ];
		const acz = welded.positions[ c3 + 2 ] - welded.positions[ a3 + 2 ];
		const nx = aby * acz - abz * acy;
		const ny = abz * acx - abx * acz;
		const nz = abx * acy - aby * acx;
		if ( 0.5 * Math.sqrt( nx * nx + ny * ny + nz * nz ) < 1e-10 ) continue;
		sources[ cleanCount ] = b;
		sources[ cleanCount + 1 ] = b + 1;
		sources[ cleanCount + 2 ] = b + 2;
		cleanIdx[ cleanCount ++ ] = ia;
		cleanIdx[ cleanCount ++ ] = ib;
		cleanIdx[ cleanCount ++ ] = ic;

	}

	const finalIndices = cleanIdx.slice( 0, cleanCount );
	const creased = _computeCreaseAwareBuffers( welded.positions, finalIndices, creaseAngle );
	const mirrored = takeCorners( cornerData && { ...cornerData, values: rawValues, materials: rawMaterials }, sources.subarray( 0, cleanCount ) );
	const result = applyCorners( _buildGeometry( creased.positions, creased.indices, creased.normals ), mirrored );

	if ( ! result.attributes.uv ) {

		generateCleanUVs( result, { mode: 'box', inPlace: true } );

	}

	return result;

}
