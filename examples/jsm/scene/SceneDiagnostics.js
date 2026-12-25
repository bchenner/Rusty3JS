import {
	BackSide,
	Box3,
	BufferAttribute,
	BufferGeometry,
	Float32BufferAttribute,
	Group,
	LineBasicMaterial,
	LineSegments,
	Matrix4,
	Mesh,
	MeshBasicMaterial,
	Ray,
	SphereGeometry,
	Vector3
} from 'three';
import { TreeRaycaster } from '../utils/TreeRaycaster.js';

/**
 * Frozen diagnostic severity constants used across camera blockage and mesh phasing reports.
 *
 * @constant
 * @type {Readonly<{ CLEAR: 'CLEAR', PARTIAL_OCCLUSION: 'PARTIAL_OCCLUSION', BLOCKED: 'BLOCKED', LENS_INSIDE_GEOMETRY: 'LENS_INSIDE_GEOMETRY', GRAZING: 'GRAZING', PHASING: 'PHASING', DEEP_EMBED: 'DEEP_EMBED' }>}
 */
const DIAGNOSTIC_SEVERITY = Object.freeze( {
	CLEAR: 'CLEAR',
	PARTIAL_OCCLUSION: 'PARTIAL_OCCLUSION',
	BLOCKED: 'BLOCKED',
	LENS_INSIDE_GEOMETRY: 'LENS_INSIDE_GEOMETRY',
	GRAZING: 'GRAZING',
	PHASING: 'PHASING',
	DEEP_EMBED: 'DEEP_EMBED'
} );

const _BLOCKAGE_SEVERITY_RANK = Object.freeze( {
	CLEAR: 0,
	PARTIAL_OCCLUSION: 1,
	BLOCKED: 2,
	LENS_INSIDE_GEOMETRY: 3
} );

const _PHASING_SEVERITY_RANK = Object.freeze( {
	GRAZING: 1,
	PHASING: 2,
	DEEP_EMBED: 3
} );

// 6 irrational, non-axis-aligned opposite unit ray directions for robust solid-containment parity tests
const _PARITY_DIRS = [
	/*@__PURE__*/ new Vector3( 0.913721, 0.311243, 0.261422 ).normalize(),
	/*@__PURE__*/ new Vector3( - 0.913721, - 0.311243, - 0.261422 ).normalize(),
	/*@__PURE__*/ new Vector3( - 0.371109, 0.892314, - 0.257098 ).normalize(),
	/*@__PURE__*/ new Vector3( 0.371109, - 0.892314, 0.257098 ).normalize(),
	/*@__PURE__*/ new Vector3( 0.214517, - 0.351904, 0.911245 ).normalize(),
	/*@__PURE__*/ new Vector3( - 0.214517, 0.351904, - 0.911245 ).normalize()
];

// Module-scoped scratch objects (avoid hot-path allocations)
const _raycaster = /*@__PURE__*/ new TreeRaycaster();
const _rayTmp = /*@__PURE__*/ new Ray();
const _boxTmp = /*@__PURE__*/ new Box3();
const _boxTmp2 = /*@__PURE__*/ new Box3();
const _boxSub = /*@__PURE__*/ new Box3();
const _vCamPos = /*@__PURE__*/ new Vector3();
const _vCamForward = /*@__PURE__*/ new Vector3();
const _vCamRight = /*@__PURE__*/ new Vector3();
const _vCamUp = /*@__PURE__*/ new Vector3();
const _vWorldUp = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _vAltUp = /*@__PURE__*/ new Vector3( 1, 0, 0 );
const _vDir = /*@__PURE__*/ new Vector3();
const _vCenter = /*@__PURE__*/ new Vector3();
const _vSize = /*@__PURE__*/ new Vector3();
const _vA = /*@__PURE__*/ new Vector3();
const _vB = /*@__PURE__*/ new Vector3();
const _vC = /*@__PURE__*/ new Vector3();
const _vHit = /*@__PURE__*/ new Vector3();
const _vLocalOrigin = /*@__PURE__*/ new Vector3();
const _vSample = /*@__PURE__*/ new Vector3();
const _mInv = /*@__PURE__*/ new Matrix4();
const _mInstance = /*@__PURE__*/ new Matrix4();
const _mWorldInst = /*@__PURE__*/ new Matrix4();

// Scratch buffers for zero-allocation triangle-triangle intersection
const _seg1 = new Float64Array( 6 );
const _seg2 = new Float64Array( 6 );
const _isectOut = new Float64Array( 7 ); // [ midX, midY, midZ, duMin, duMax, dvMin, dvMax ]
const _triTmp = new Float64Array( 9 );
const _parityHits = [];

const _FLOOR_NAME_REGEX = /floor|ground|terrain/i;

// ---------------------------------------------------------------------------
// Internal Geometry & Hierarchy Utilities
// ---------------------------------------------------------------------------

function _roundCoord( v ) {

	return Math.abs( v ) < 1e-12 ? 0 : v;

}

function _vecToTuple( v ) {

	return [ _roundCoord( v.x ), _roundCoord( v.y ), _roundCoord( v.z ) ];

}

function _resolveObject3D( item ) {

	if ( ! item ) return null;
	if ( item.isObject3D === true ) return item;
	if ( item.root && item.root.isObject3D === true ) return item.root;
	return null;

}

function _getObjectLabel( obj ) {

	if ( ! obj ) return 'Unknown';
	if ( typeof obj.name === 'string' && obj.name.length > 0 ) return obj.name;

	let cur = obj.parent;

	while ( cur && ! cur.isScene ) {

		if ( typeof cur.name === 'string' && cur.name.length > 0 ) return cur.name;
		cur = cur.parent;

	}

	const shortId = obj.uuid ? obj.uuid.slice( 0, 8 ) : 'unknown';
	return `${ obj.type || 'Object3D' }#${ shortId }`;

}

function _resolveBlockerEntity( mesh ) {

	if ( typeof mesh.name === 'string' && mesh.name.length > 0 ) {

		return { object: mesh, name: mesh.name, uuid: mesh.uuid };

	}

	let cur = mesh.parent;

	while ( cur && ! cur.isScene ) {

		if ( typeof cur.name === 'string' && cur.name.length > 0 ) {

			return { object: cur, name: cur.name, uuid: cur.uuid };

		}

		cur = cur.parent;

	}

	return { object: mesh, name: _getObjectLabel( mesh ), uuid: mesh.uuid };

}

function _isMaterialNonBlockingVFX( material ) {

	if ( ! material ) return false;

	if ( Array.isArray( material ) ) {

		if ( material.length === 0 ) return false;

		for ( let i = 0; i < material.length; i ++ ) {

			const m = material[ i ];

			if ( m && m.visible !== false && ! ( m.transparent === true && m.depthWrite === false ) ) {

				return false;

			}

		}

		return true;

	}

	if ( material.visible === false ) return true;
	return material.transparent === true && material.depthWrite === false;

}

function _isBackSideOnlyMaterial( material ) {

	if ( ! material ) return false;

	if ( Array.isArray( material ) ) {

		if ( material.length === 0 ) return false;

		for ( let i = 0; i < material.length; i ++ ) {

			const m = material[ i ];
			if ( ! m || m.side !== BackSide ) return false;

		}

		return true;

	}

	return material.side === BackSide;

}

function _buildIgnoreSet( ignoreList ) {

	const set = new Set();

	if ( ! ignoreList ) return set;

	const arr = Array.isArray( ignoreList ) ? ignoreList : [ ignoreList ];

	for ( let i = 0; i < arr.length; i ++ ) {

		const resolved = _resolveObject3D( arr[ i ] );
		if ( resolved ) set.add( resolved );

	}

	return set;

}

function _hasUserDataFlag( obj, flagName ) {

	return Boolean( obj && obj.userData && obj.userData[ flagName ] === true );

}

function _isDescendantOf( obj, ancestor ) {

	let cur = obj;

	while ( cur ) {

		if ( cur === ancestor ) return true;
		cur = cur.parent;

	}

	return false;

}

function _hasValidMeshGeometry( mesh ) {

	if ( ! mesh || mesh.isMesh !== true ) return false;
	if ( mesh.isSprite === true || mesh.isPoints === true || mesh.isLine === true ) return false;

	const geom = mesh.geometry;
	if ( ! geom ) return false;

	const pos = geom.attributes ? geom.attributes.position : null;
	return Boolean( pos && pos.count >= 3 );

}

function _collectEligibleMeshes( root, ignoreSet, flagKey, outList ) {

	if ( ! root || root.visible === false ) return;
	if ( ignoreSet && ignoreSet.has( root ) ) return;
	if ( _hasUserDataFlag( root, 'isDiagnosticsOverlay' ) ) return;
	if ( flagKey && _hasUserDataFlag( root, flagKey ) ) return;

	if ( _hasValidMeshGeometry( root ) && ! _isMaterialNonBlockingVFX( root.material ) ) {

		outList.push( root );

	}

	const children = root.children;

	if ( children ) {

		for ( let i = 0; i < children.length; i ++ ) {

			_collectEligibleMeshes( children[ i ], ignoreSet, flagKey, outList );

		}

	}

}

function _computeMeshWorldBox( mesh, targetBox, posed = null ) {

	targetBox.makeEmpty();
	const geom = mesh.geometry;
	if ( ! geom ) return targetBox;

	if ( geom.boundingBox === null ) geom.computeBoundingBox();
	if ( ! geom.boundingBox || geom.boundingBox.isEmpty() ) return targetBox;

	if ( mesh.isInstancedMesh === true ) {

		const count = mesh.count || 0;

		for ( let i = 0; i < count; i ++ ) {

			mesh.getMatrixAt( i, _mInstance );
			_mWorldInst.multiplyMatrices( mesh.matrixWorld, _mInstance );
			_boxSub.copy( geom.boundingBox ).applyMatrix4( _mWorldInst );
			targetBox.union( _boxSub );

		}

		return targetBox;

	}

	if ( posed === null ) posed = _getPosedGeometry( mesh );

	if ( posed !== geom ) {

		const pos = posed.attributes.position;

		for ( let i = 0; i < pos.count; i ++ ) {

			_vA.fromBufferAttribute( pos, i ).applyMatrix4( mesh.matrixWorld );
			targetBox.expandByPoint( _vA );

		}

		return targetBox;

	}

	targetBox.copy( geom.boundingBox ).applyMatrix4( mesh.matrixWorld );
	return targetBox;

}

function _computeSubjectWorldBox( subject, targetBox ) {

	targetBox.makeEmpty();
	const meshes = [];
	_collectEligibleMeshes( subject, null, null, meshes );

	if ( meshes.length === 0 ) {

		// Fallback: include any visible mesh descendant even if VFX
		subject.traverseVisible( ( child ) => {

			if ( _hasUserDataFlag( child, 'isDiagnosticsOverlay' ) ) return;

			if ( _hasValidMeshGeometry( child ) ) {

				_computeMeshWorldBox( child, _boxTmp2 );
				targetBox.union( _boxTmp2 );

			}

		} );

	} else {

		for ( let i = 0; i < meshes.length; i ++ ) {

			_computeMeshWorldBox( meshes[ i ], _boxTmp2 );
			targetBox.union( _boxTmp2 );

		}

	}

	return targetBox;

}

function _getMeshDrawRange( geom ) {

	const index = geom.index;
	const pos = geom.attributes.position;
	const total = index ? index.count : pos.count;
	const dr = geom.drawRange;
	const start = dr ? Math.max( 0, dr.start ) : 0;
	const rawEnd = ( dr && Number.isFinite( dr.count ) ) ? Math.min( total, start + Math.max( 0, dr.count ) ) : total;
	const triCount = Math.floor( Math.max( 0, rawEnd - start ) / 3 );

	return { index, pos, start, triCount };

}

/**
 * Returns the geometry of a mesh, for a skinned or morphed one as it is posed now.
 *
 * @private
 * @param {Mesh} mesh - The mesh.
 * @return {BufferGeometry} Its own geometry, or a new one with the index, the draw range and the posed vertices.
 */
function _getPosedGeometry( mesh ) {

	const geom = mesh.geometry;

	if ( mesh.isSkinnedMesh !== true && ! ( mesh.morphTargetInfluences && geom.morphAttributes && geom.morphAttributes.position ) ) return geom;

	const count = geom.attributes.position.count;
	const vertices = new Float64Array( count * 3 );
	for ( let i = 0; i < count; i ++ ) mesh.getVertexPosition( i, _vA ).toArray( vertices, i * 3 );

	const posed = new BufferGeometry();
	posed.setAttribute( 'position', new BufferAttribute( vertices, 3 ) );
	posed.index = geom.index;
	posed.drawRange = geom.drawRange;
	return posed;

}

function _isPointInsideSolidMatrix( worldPoint, geom, worldMatrix, eps = 1e-5 ) {

	// Check local bounding box first (O(1) rejection)
	_mInv.copy( worldMatrix );

	if ( Math.abs( _mInv.determinant() ) < 1e-12 ) return false;

	_mInv.invert();
	_vLocalOrigin.copy( worldPoint ).applyMatrix4( _mInv );

	if ( geom.boundingBox === null ) geom.computeBoundingBox();

	if ( ! geom.boundingBox || geom.boundingBox.isEmpty() ) return false;

	if (
		_vLocalOrigin.x < geom.boundingBox.min.x - eps ||
		_vLocalOrigin.x > geom.boundingBox.max.x + eps ||
		_vLocalOrigin.y < geom.boundingBox.min.y - eps ||
		_vLocalOrigin.y > geom.boundingBox.max.y + eps ||
		_vLocalOrigin.z < geom.boundingBox.min.z - eps ||
		_vLocalOrigin.z > geom.boundingBox.max.z + eps
	) {

		return false;

	}

	const { index, pos, start, triCount } = _getMeshDrawRange( geom );
	if ( triCount < 4 ) return false; // Closed 3D solid requires at least 4 triangles (tetrahedron)

	// A few triangles are tested in less time than it takes to find those close to a ray
	const firstTri = triCount >= 150 && start % 3 === 0 ? start / 3 : - 1;
	let oddVotes = 0;

	for ( let d = 0; d < _PARITY_DIRS.length; d ++ ) {

		_rayTmp.origin.copy( _vLocalOrigin );
		_rayTmp.direction.copy( _PARITY_DIRS[ d ] );

		_parityHits.length = 0;

		const closeTris = firstTri >= 0 ? _raycaster.findTriangles( geom, _rayTmp ) : null;
		const testCount = closeTris !== null ? closeTris.length : triCount;

		for ( let n = 0; n < testCount; n ++ ) {

			const t = closeTris !== null ? closeTris[ n ] - firstTri : n;
			if ( t < 0 || t >= triCount ) continue;

			const base = start + t * 3;
			const i0 = index ? index.getX( base ) : base;
			const i1 = index ? index.getX( base + 1 ) : base + 1;
			const i2 = index ? index.getX( base + 2 ) : base + 2;

			_vA.fromBufferAttribute( pos, i0 );
			_vB.fromBufferAttribute( pos, i1 );
			_vC.fromBufferAttribute( pos, i2 );

			const hit = _rayTmp.intersectTriangle( _vA, _vB, _vC, false, _vHit );

			if ( hit !== null ) {

				const dist = _vLocalOrigin.distanceTo( hit );

				if ( dist > 1e-6 ) {

					// Deduplicate hits at nearly identical distances (shared edge grazing)
					let duplicate = false;

					for ( let h = 0; h < _parityHits.length; h ++ ) {

						if ( Math.abs( _parityHits[ h ] - dist ) <= 1e-5 ) {

							duplicate = true;
							break;

						}

					}

					if ( ! duplicate ) _parityHits.push( dist );

				}

			}

		}

		if ( ( _parityHits.length & 1 ) === 1 ) {

			oddVotes ++;

		} else if ( d - oddVotes >= 2 ) {

			// Impossible to reach 5/6 odd votes — early exit
			return false;

		}

	}

	return oddVotes >= 5;

}

function _isPointInsideSolidMesh( worldPoint, mesh, includeBackSide = false ) {

	if ( ! includeBackSide && _isBackSideOnlyMaterial( mesh.material ) ) return false;

	const geom = _getPosedGeometry( mesh );

	if ( mesh.isInstancedMesh === true ) {

		const count = mesh.count || 0;

		for ( let i = 0; i < count; i ++ ) {

			mesh.getMatrixAt( i, _mInstance );
			_mWorldInst.multiplyMatrices( mesh.matrixWorld, _mInstance );

			if ( _isPointInsideSolidMatrix( worldPoint, geom, _mWorldInst ) ) return true;

		}

		return false;

	}

	return _isPointInsideSolidMatrix( worldPoint, geom, mesh.matrixWorld );

}

// ---------------------------------------------------------------------------
// Exact 3D Triangle-Triangle Intersection (Möller 1997 + Coplanar Fallback)
// ---------------------------------------------------------------------------

function _orient2D( ax, ay, bx, by, cx, cy ) {

	return ( bx - ax ) * ( cy - ay ) - ( by - ay ) * ( cx - ax );

}

function _pointInSegment2D( px, py, ax, ay, bx, by, eps ) {

	return (
		px >= Math.min( ax, bx ) - eps &&
		px <= Math.max( ax, bx ) + eps &&
		py >= Math.min( ay, by ) - eps &&
		py <= Math.max( ay, by ) + eps
	);

}

function _segmentsIntersect2D( ax, ay, bx, by, cx, cy, dx, dy, eps ) {

	const o1 = _orient2D( ax, ay, bx, by, cx, cy );
	const o2 = _orient2D( ax, ay, bx, by, dx, dy );
	const o3 = _orient2D( cx, cy, dx, dy, ax, ay );
	const o4 = _orient2D( cx, cy, dx, dy, bx, by );

	if (
		( ( o1 > eps && o2 < - eps ) || ( o1 < - eps && o2 > eps ) ) &&
		( ( o3 > eps && o4 < - eps ) || ( o3 < - eps && o4 > eps ) )
	) {

		return true;

	}

	if ( Math.abs( o1 ) <= eps && _pointInSegment2D( cx, cy, ax, ay, bx, by, eps ) ) return true;
	if ( Math.abs( o2 ) <= eps && _pointInSegment2D( dx, dy, ax, ay, bx, by, eps ) ) return true;
	if ( Math.abs( o3 ) <= eps && _pointInSegment2D( ax, ay, cx, cy, dx, dy, eps ) ) return true;
	if ( Math.abs( o4 ) <= eps && _pointInSegment2D( bx, by, cx, cy, dx, dy, eps ) ) return true;

	return false;

}

function _pointInTriangle2D( px, py, ax, ay, bx, by, cx, cy, eps ) {

	const d1 = _orient2D( ax, ay, bx, by, px, py );
	const d2 = _orient2D( bx, by, cx, cy, px, py );
	const d3 = _orient2D( cx, cy, ax, ay, px, py );

	const hasNeg = ( d1 < - eps ) || ( d2 < - eps ) || ( d3 < - eps );
	const hasPos = ( d1 > eps ) || ( d2 > eps ) || ( d3 > eps );

	return ! ( hasNeg && hasPos );

}

function _coplanarTrianglesIntersect(
	nx, ny, nz,
	ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2,
	bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2,
	eps
) {

	const anx = Math.abs( nx );
	const any = Math.abs( ny );
	const anz = Math.abs( nz );

	let a0u, a0v, a1u, a1v, a2u, a2v;
	let b0u, b0v, b1u, b1v, b2u, b2v;

	if ( anx >= any && anx >= anz ) {

		a0u = ay0; a0v = az0; a1u = ay1; a1v = az1; a2u = ay2; a2v = az2;
		b0u = by0; b0v = bz0; b1u = by1; b1v = bz1; b2u = by2; b2v = bz2;

	} else if ( any >= anz ) {

		a0u = ax0; a0v = az0; a1u = ax1; a1v = az1; a2u = ax2; a2v = az2;
		b0u = bx0; b0v = bz0; b1u = bx1; b1v = bz1; b2u = bx2; b2v = bz2;

	} else {

		a0u = ax0; a0v = ay0; a1u = ax1; a1v = ay1; a2u = ax2; a2v = ay2;
		b0u = bx0; b0v = by0; b1u = bx1; b1v = by1; b2u = bx2; b2v = by2;

	}

	// Fast 2D bounding-box rejection
	if (
		Math.max( a0u, a1u, a2u ) < Math.min( b0u, b1u, b2u ) - eps ||
		Math.max( b0u, b1u, b2u ) < Math.min( a0u, a1u, a2u ) - eps ||
		Math.max( a0v, a1v, a2v ) < Math.min( b0v, b1v, b2v ) - eps ||
		Math.max( b0v, b1v, b2v ) < Math.min( a0v, a1v, a2v ) - eps
	) {

		return false;

	}

	// Test all 9 edge-edge pairs
	if ( _segmentsIntersect2D( a0u, a0v, a1u, a1v, b0u, b0v, b1u, b1v, eps ) ) return true;
	if ( _segmentsIntersect2D( a0u, a0v, a1u, a1v, b1u, b1v, b2u, b2v, eps ) ) return true;
	if ( _segmentsIntersect2D( a0u, a0v, a1u, a1v, b2u, b2v, b0u, b0v, eps ) ) return true;

	if ( _segmentsIntersect2D( a1u, a1v, a2u, a2v, b0u, b0v, b1u, b1v, eps ) ) return true;
	if ( _segmentsIntersect2D( a1u, a1v, a2u, a2v, b1u, b1v, b2u, b2v, eps ) ) return true;
	if ( _segmentsIntersect2D( a1u, a1v, a2u, a2v, b2u, b2v, b0u, b0v, eps ) ) return true;

	if ( _segmentsIntersect2D( a2u, a2v, a0u, a0v, b0u, b0v, b1u, b1v, eps ) ) return true;
	if ( _segmentsIntersect2D( a2u, a2v, a0u, a0v, b1u, b1v, b2u, b2v, eps ) ) return true;
	if ( _segmentsIntersect2D( a2u, a2v, a0u, a0v, b2u, b2v, b0u, b0v, eps ) ) return true;

	// Complete 2D containment (one triangle fully inside the other)
	if ( _pointInTriangle2D( a0u, a0v, b0u, b0v, b1u, b1v, b2u, b2v, eps ) ) return true;
	if ( _pointInTriangle2D( b0u, b0v, a0u, a0v, a1u, a1v, a2u, a2v, eps ) ) return true;

	return false;

}

function _clipTriToPlane(
	p0x, p0y, p0z, p1x, p1y, p1z, p2x, p2y, p2z,
	d0, d1, d2,
	dx, dy, dz,
	outSeg
) {

	let hasMin = false;
	let minProj = Infinity;
	let maxProj = - Infinity;
	let minX = 0, minY = 0, minZ = 0;
	let maxX = 0, maxY = 0, maxZ = 0;

	// Helper inlined for zero closure allocation: evaluate candidate point (cx, cy, cz)
	// Vertices directly on plane
	if ( d0 === 0 ) {

		const proj = p0x * dx + p0y * dy + p0z * dz;
		hasMin = true;
		minProj = proj; maxProj = proj;
		minX = p0x; minY = p0y; minZ = p0z;
		maxX = p0x; maxY = p0y; maxZ = p0z;

	}

	if ( d1 === 0 ) {

		const proj = p1x * dx + p1y * dy + p1z * dz;

		if ( ! hasMin || proj < minProj ) {

			minProj = proj; minX = p1x; minY = p1y; minZ = p1z;

		}

		if ( ! hasMin || proj > maxProj ) {

			maxProj = proj; maxX = p1x; maxY = p1y; maxZ = p1z;

		}

		hasMin = true;

	}

	if ( d2 === 0 ) {

		const proj = p2x * dx + p2y * dy + p2z * dz;

		if ( ! hasMin || proj < minProj ) {

			minProj = proj; minX = p2x; minY = p2y; minZ = p2z;

		}

		if ( ! hasMin || proj > maxProj ) {

			maxProj = proj; maxX = p2x; maxY = p2y; maxZ = p2z;

		}

		hasMin = true;

	}

	// Edge 0-1
	if ( ( d0 > 0 && d1 < 0 ) || ( d0 < 0 && d1 > 0 ) ) {

		const t = d0 / ( d0 - d1 );
		const cx = p0x + t * ( p1x - p0x );
		const cy = p0y + t * ( p1y - p0y );
		const cz = p0z + t * ( p1z - p0z );
		const proj = cx * dx + cy * dy + cz * dz;

		if ( ! hasMin || proj < minProj ) {

			minProj = proj; minX = cx; minY = cy; minZ = cz;

		}

		if ( ! hasMin || proj > maxProj ) {

			maxProj = proj; maxX = cx; maxY = cy; maxZ = cz;

		}

		hasMin = true;

	}

	// Edge 1-2
	if ( ( d1 > 0 && d2 < 0 ) || ( d1 < 0 && d2 > 0 ) ) {

		const t = d1 / ( d1 - d2 );
		const cx = p1x + t * ( p2x - p1x );
		const cy = p1y + t * ( p2y - p1y );
		const cz = p1z + t * ( p2z - p1z );
		const proj = cx * dx + cy * dy + cz * dz;

		if ( ! hasMin || proj < minProj ) {

			minProj = proj; minX = cx; minY = cy; minZ = cz;

		}

		if ( ! hasMin || proj > maxProj ) {

			maxProj = proj; maxX = cx; maxY = cy; maxZ = cz;

		}

		hasMin = true;

	}

	// Edge 2-0
	if ( ( d2 > 0 && d0 < 0 ) || ( d2 < 0 && d0 > 0 ) ) {

		const t = d2 / ( d2 - d0 );
		const cx = p2x + t * ( p0x - p2x );
		const cy = p2y + t * ( p0y - p2y );
		const cz = p2z + t * ( p0z - p2z );
		const proj = cx * dx + cy * dy + cz * dz;

		if ( ! hasMin || proj < minProj ) {

			minProj = proj; minX = cx; minY = cy; minZ = cz;

		}

		if ( ! hasMin || proj > maxProj ) {

			maxProj = proj; maxX = cx; maxY = cy; maxZ = cz;

		}

		hasMin = true;

	}

	if ( ! hasMin ) return false;

	outSeg[ 0 ] = minX; outSeg[ 1 ] = minY; outSeg[ 2 ] = minZ;
	outSeg[ 3 ] = maxX; outSeg[ 4 ] = maxY; outSeg[ 5 ] = maxZ;
	return true;

}

function _triTriIntersectRaw(
	ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2,
	bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2,
	eps,
	strictPiercing,
	outInfo
) {

	// Plane of triangle A
	const e1x = ax1 - ax0, e1y = ay1 - ay0, e1z = az1 - az0;
	const e2x = ax2 - ax0, e2y = ay2 - ay0, e2z = az2 - az0;

	let n1x = e1y * e2z - e1z * e2y;
	let n1y = e1z * e2x - e1x * e2z;
	let n1z = e1x * e2y - e1y * e2x;

	const n1LenSq = n1x * n1x + n1y * n1y + n1z * n1z;
	if ( n1LenSq <= 1e-24 ) return false;

	const invN1 = 1 / Math.sqrt( n1LenSq );
	n1x *= invN1; n1y *= invN1; n1z *= invN1;

	const d1 = - ( n1x * ax0 + n1y * ay0 + n1z * az0 );

	const rawDu0 = n1x * bx0 + n1y * by0 + n1z * bz0 + d1;
	const rawDu1 = n1x * bx1 + n1y * by1 + n1z * bz1 + d1;
	const rawDu2 = n1x * bx2 + n1y * by2 + n1z * bz2 + d1;

	const du0 = Math.abs( rawDu0 ) <= eps ? 0 : rawDu0;
	const du1 = Math.abs( rawDu1 ) <= eps ? 0 : rawDu1;
	const du2 = Math.abs( rawDu2 ) <= eps ? 0 : rawDu2;

	if ( ( du0 > 0 && du1 > 0 && du2 > 0 ) || ( du0 < 0 && du1 < 0 && du2 < 0 ) ) {

		return false;

	}

	// Plane of triangle B
	const f1x = bx1 - bx0, f1y = by1 - by0, f1z = bz1 - bz0;
	const f2x = bx2 - bx0, f2y = by2 - by0, f2z = bz2 - bz0;

	let n2x = f1y * f2z - f1z * f2y;
	let n2y = f1z * f2x - f1x * f2z;
	let n2z = f1x * f2y - f1y * f2x;

	const n2LenSq = n2x * n2x + n2y * n2y + n2z * n2z;
	if ( n2LenSq <= 1e-24 ) return false;

	const invN2 = 1 / Math.sqrt( n2LenSq );
	n2x *= invN2; n2y *= invN2; n2z *= invN2;

	const d2 = - ( n2x * bx0 + n2y * by0 + n2z * bz0 );

	const rawDv0 = n2x * ax0 + n2y * ay0 + n2z * az0 + d2;
	const rawDv1 = n2x * ax1 + n2y * ay1 + n2z * az1 + d2;
	const rawDv2 = n2x * ax2 + n2y * ay2 + n2z * az2 + d2;

	const dv0 = Math.abs( rawDv0 ) <= eps ? 0 : rawDv0;
	const dv1 = Math.abs( rawDv1 ) <= eps ? 0 : rawDv1;
	const dv2 = Math.abs( rawDv2 ) <= eps ? 0 : rawDv2;

	if ( ( dv0 > 0 && dv1 > 0 && dv2 > 0 ) || ( dv0 < 0 && dv1 < 0 && dv2 < 0 ) ) {

		return false;

	}

	// Line of intersection direction D = N1 x N2
	let dx = n1y * n2z - n1z * n2y;
	let dy = n1z * n2x - n1x * n2z;
	let dz = n1x * n2y - n1y * n2x;

	const dLenSq = dx * dx + dy * dy + dz * dz;

	if ( dLenSq <= 1e-12 || ( du0 === 0 && du1 === 0 && du2 === 0 ) || ( dv0 === 0 && dv1 === 0 && dv2 === 0 ) ) {

		// Parallel / coplanar case
		if ( strictPiercing ) return false;

		if ( du0 !== 0 || du1 !== 0 || du2 !== 0 ) return false;

		const coplanarHit = _coplanarTrianglesIntersect(
			n1x, n1y, n1z,
			ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2,
			bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2,
			eps
		);

		if ( coplanarHit && outInfo ) {

			outInfo[ 0 ] = ( ax0 + ax1 + ax2 + bx0 + bx1 + bx2 ) / 6;
			outInfo[ 1 ] = ( ay0 + ay1 + ay2 + by0 + by1 + by2 ) / 6;
			outInfo[ 2 ] = ( az0 + az1 + az2 + bz0 + bz1 + bz2 ) / 6;
			outInfo[ 3 ] = 0; outInfo[ 4 ] = 0;
			outInfo[ 5 ] = 0; outInfo[ 6 ] = 0;

		}

		return coplanarHit;

	}

	if ( strictPiercing ) {

		const duMin = Math.min( rawDu0, rawDu1, rawDu2 );
		const duMax = Math.max( rawDu0, rawDu1, rawDu2 );
		const dvMin = Math.min( rawDv0, rawDv1, rawDv2 );
		const dvMax = Math.max( rawDv0, rawDv1, rawDv2 );

		// Both triangles must strictly straddle each other's plane beyond tolerance
		if ( ! ( duMin < - eps && duMax > eps && dvMin < - eps && dvMax > eps ) ) {

			return false;

		}

	}

	const invD = 1 / Math.sqrt( dLenSq );
	dx *= invD; dy *= invD; dz *= invD;

	if ( ! _clipTriToPlane( ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2, dv0, dv1, dv2, dx, dy, dz, _seg1 ) ) {

		return false;

	}

	if ( ! _clipTriToPlane( bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2, du0, du1, du2, dx, dy, dz, _seg2 ) ) {

		return false;

	}

	const t1Min = _seg1[ 0 ] * dx + _seg1[ 1 ] * dy + _seg1[ 2 ] * dz;
	const t1Max = _seg1[ 3 ] * dx + _seg1[ 4 ] * dy + _seg1[ 5 ] * dz;
	const t2Min = _seg2[ 0 ] * dx + _seg2[ 1 ] * dy + _seg2[ 2 ] * dz;
	const t2Max = _seg2[ 3 ] * dx + _seg2[ 4 ] * dy + _seg2[ 5 ] * dz;

	const intervalEps = strictPiercing ? - 1e-6 : eps;

	if ( t1Max < t2Min - intervalEps || t2Max < t1Min - intervalEps ) {

		return false;

	}

	if ( outInfo ) {

		const oax = t1Min >= t2Min ? _seg1[ 0 ] : _seg2[ 0 ];
		const oay = t1Min >= t2Min ? _seg1[ 1 ] : _seg2[ 1 ];
		const oaz = t1Min >= t2Min ? _seg1[ 2 ] : _seg2[ 2 ];

		const obx = t1Max <= t2Max ? _seg1[ 3 ] : _seg2[ 3 ];
		const oby = t1Max <= t2Max ? _seg1[ 4 ] : _seg2[ 4 ];
		const obz = t1Max <= t2Max ? _seg1[ 5 ] : _seg2[ 5 ];

		outInfo[ 0 ] = 0.5 * ( oax + obx );
		outInfo[ 1 ] = 0.5 * ( oay + oby );
		outInfo[ 2 ] = 0.5 * ( oaz + obz );
		outInfo[ 3 ] = Math.min( rawDu0, rawDu1, rawDu2 );
		outInfo[ 4 ] = Math.max( rawDu0, rawDu1, rawDu2 );
		outInfo[ 5 ] = Math.min( rawDv0, rawDv1, rawDv2 );
		outInfo[ 6 ] = Math.max( rawDv0, rawDv1, rawDv2 );

	}

	return true;

}

/**
 * Exact, allocation-free 3D triangle-triangle intersection test (Möller 1997 with coplanar 2D fallback).
 *
 * Accepts vertices as `Vector3`, `{ x, y, z }` objects, or 3-element numeric arrays.
 *
 * @param {Vector3|Array<number>} a0 - First vertex of triangle A.
 * @param {Vector3|Array<number>} a1 - Second vertex of triangle A.
 * @param {Vector3|Array<number>} a2 - Third vertex of triangle A.
 * @param {Vector3|Array<number>} b0 - First vertex of triangle B.
 * @param {Vector3|Array<number>} b1 - Second vertex of triangle B.
 * @param {Vector3|Array<number>} b2 - Third vertex of triangle B.
 * @param {number} [eps=1e-6] - Geometric epsilon tolerance.
 * @return {boolean} `true` if the two 3D triangles intersect (including coplanar overlap).
 */
function trianglesIntersect3D( a0, a1, a2, b0, b1, b2, eps = 1e-6 ) {

	const ax0 = a0.x !== undefined ? a0.x : a0[ 0 ];
	const ay0 = a0.y !== undefined ? a0.y : a0[ 1 ];
	const az0 = a0.z !== undefined ? a0.z : a0[ 2 ];

	const ax1 = a1.x !== undefined ? a1.x : a1[ 0 ];
	const ay1 = a1.y !== undefined ? a1.y : a1[ 1 ];
	const az1 = a1.z !== undefined ? a1.z : a1[ 2 ];

	const ax2 = a2.x !== undefined ? a2.x : a2[ 0 ];
	const ay2 = a2.y !== undefined ? a2.y : a2[ 1 ];
	const az2 = a2.z !== undefined ? a2.z : a2[ 2 ];

	const bx0 = b0.x !== undefined ? b0.x : b0[ 0 ];
	const by0 = b0.y !== undefined ? b0.y : b0[ 1 ];
	const bz0 = b0.z !== undefined ? b0.z : b0[ 2 ];

	const bx1 = b1.x !== undefined ? b1.x : b1[ 0 ];
	const by1 = b1.y !== undefined ? b1.y : b1[ 1 ];
	const bz1 = b1.z !== undefined ? b1.z : b1[ 2 ];

	const bx2 = b2.x !== undefined ? b2.x : b2[ 0 ];
	const by2 = b2.y !== undefined ? b2.y : b2[ 1 ];
	const bz2 = b2.z !== undefined ? b2.z : b2[ 2 ];

	// Fast 3D AABB rejection
	if (
		Math.max( ax0, ax1, ax2 ) < Math.min( bx0, bx1, bx2 ) - eps ||
		Math.max( bx0, bx1, bx2 ) < Math.min( ax0, ax1, ax2 ) - eps ||
		Math.max( ay0, ay1, ay2 ) < Math.min( by0, by1, by2 ) - eps ||
		Math.max( by0, by1, by2 ) < Math.min( ay0, ay1, ay2 ) - eps ||
		Math.max( az0, az1, az2 ) < Math.min( bz0, bz1, bz2 ) - eps ||
		Math.max( bz0, bz1, bz2 ) < Math.min( az0, az1, az2 ) - eps
	) {

		return false;

	}

	return _triTriIntersectRaw(
		ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2,
		bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2,
		eps,
		false,
		null
	);

}

// ---------------------------------------------------------------------------
// 1. Camera Blockage Detection
// ---------------------------------------------------------------------------

function _pushUniqueSamplePoint( list, x, y, z ) {

	for ( let i = 0; i < list.length; i ++ ) {

		const p = list[ i ];
		const dx = p.x - x;
		const dy = p.y - y;
		const dz = p.z - z;
		if ( dx * dx + dy * dy + dz * dz < 1e-8 ) return;

	}

	list.push( new Vector3( x, y, z ) );

}

function _buildSubjectSamplePoints( subject, cornerScale, faceScale ) {

	const points = [];
	_computeSubjectWorldBox( subject, _boxTmp );

	if ( _boxTmp.isEmpty() ) {

		const p = new Vector3();
		subject.getWorldPosition( p );
		points.push( p );
		return points;

	}

	_boxTmp.getCenter( _vCenter );
	_boxTmp.getSize( _vSize );

	const cx = _vCenter.x, cy = _vCenter.y, cz = _vCenter.z;
	const hx = _vSize.x * 0.5, hy = _vSize.y * 0.5, hz = _vSize.z * 0.5;

	// 1. Center
	_pushUniqueSamplePoint( points, cx, cy, cz );

	// 2. 8 inset corners (0.55 half-extent stays inside inscribed sphere: 0.55 * sqrt(3) < 1)
	const sx = hx * cornerScale;
	const sy = hy * cornerScale;
	const sz = hz * cornerScale;

	for ( let ix = - 1; ix <= 1; ix += 2 ) {

		for ( let iy = - 1; iy <= 1; iy += 2 ) {

			for ( let iz = - 1; iz <= 1; iz += 2 ) {

				_pushUniqueSamplePoint( points, cx + ix * sx, cy + iy * sy, cz + iz * sz );

			}

		}

	}

	// 3. 4 cardinal face-center points along the two broadest axes (total up to 13 stratified points)
	const fx = hx * faceScale;
	const fy = hy * faceScale;
	const fz = hz * faceScale;

	if ( hx >= hz && hy >= hz ) {

		_pushUniqueSamplePoint( points, cx + fx, cy, cz );
		_pushUniqueSamplePoint( points, cx - fx, cy, cz );
		_pushUniqueSamplePoint( points, cx, cy + fy, cz );
		_pushUniqueSamplePoint( points, cx, cy - fy, cz );

	} else if ( hz >= hy ) {

		_pushUniqueSamplePoint( points, cx + fx, cy, cz );
		_pushUniqueSamplePoint( points, cx - fx, cy, cz );
		_pushUniqueSamplePoint( points, cx, cy, cz + fz );
		_pushUniqueSamplePoint( points, cx, cy, cz - fz );

	} else {

		_pushUniqueSamplePoint( points, cx, cy + fy, cz );
		_pushUniqueSamplePoint( points, cx, cy - fy, cz );
		_pushUniqueSamplePoint( points, cx, cy, cz + fz );
		_pushUniqueSamplePoint( points, cx, cy, cz - fz );

	}

	return points;

}

function _buildForwardProbeTargets( camPos, camForward, probeDistance, coneAngleRad ) {

	const points = [];
	const upRef = Math.abs( camForward.y ) > 0.95 ? _vAltUp : _vWorldUp;
	_vCamRight.crossVectors( camForward, upRef ).normalize();
	_vCamUp.crossVectors( _vCamRight, camForward ).normalize();

	// Center forward ray
	points.push( camPos.clone().addScaledVector( camForward, probeDistance ) );

	// 8 cone rays around forward axis
	const spread = Math.tan( coneAngleRad ) * probeDistance;

	for ( let i = 0; i < 8; i ++ ) {

		const angle = ( i / 8 ) * Math.PI * 2;
		const target = camPos.clone()
			.addScaledVector( camForward, probeDistance )
			.addScaledVector( _vCamRight, Math.cos( angle ) * spread )
			.addScaledVector( _vCamUp, Math.sin( angle ) * spread );
		points.push( target );

	}

	return points;

}

function _normalizeCameraTargets( targetOrSubjects, camPos, camForward, probeDistance, coneAngleRad, cornerScale, faceScale ) {

	if ( targetOrSubjects === null || targetOrSubjects === undefined ) {

		return {
			mode: 'forward',
			label: 'Camera Forward',
			groups: [
				{
					subject: null,
					label: 'Camera Forward',
					points: _buildForwardProbeTargets( camPos, camForward, probeDistance, coneAngleRad )
				}
			]
		};

	}

	// Numeric [ x, y, z ] tuple
	if ( Array.isArray( targetOrSubjects ) && targetOrSubjects.length === 3 && typeof targetOrSubjects[ 0 ] === 'number' ) {

		const pt = new Vector3( targetOrSubjects[ 0 ], targetOrSubjects[ 1 ], targetOrSubjects[ 2 ] );
		const label = `[${ pt.x.toFixed( 2 ) }, ${ pt.y.toFixed( 2 ) }, ${ pt.z.toFixed( 2 ) }]`;

		return {
			mode: 'point',
			label,
			groups: [ { subject: null, label, points: [ pt ] } ]
		};

	}

	// Vector3 or { x, y, z }
	if ( ! Array.isArray( targetOrSubjects ) && targetOrSubjects.isObject3D !== true && ! ( targetOrSubjects.root && targetOrSubjects.root.isObject3D ) && typeof targetOrSubjects.x === 'number' && typeof targetOrSubjects.y === 'number' && typeof targetOrSubjects.z === 'number' ) {

		const pt = new Vector3( targetOrSubjects.x, targetOrSubjects.y, targetOrSubjects.z );
		const label = `[${ pt.x.toFixed( 2 ) }, ${ pt.y.toFixed( 2 ) }, ${ pt.z.toFixed( 2 ) }]`;

		return {
			mode: 'point',
			label,
			groups: [ { subject: null, label, points: [ pt ] } ]
		};

	}

	// Single Object3D or Array<Object3D>
	const rawList = Array.isArray( targetOrSubjects ) ? targetOrSubjects : [ targetOrSubjects ];
	const groups = [];
	const labels = [];

	for ( let i = 0; i < rawList.length; i ++ ) {

		const obj = _resolveObject3D( rawList[ i ] );
		if ( ! obj ) continue;

		const label = _getObjectLabel( obj );
		labels.push( label );
		groups.push( {
			subject: obj,
			label,
			points: _buildSubjectSamplePoints( obj, cornerScale, faceScale )
		} );

	}

	if ( groups.length === 0 ) {

		return {
			mode: 'forward',
			label: 'Camera Forward',
			groups: [
				{
					subject: null,
					label: 'Camera Forward',
					points: _buildForwardProbeTargets( camPos, camForward, probeDistance, coneAngleRad )
				}
			]
		};

	}

	return {
		mode: 'subjects',
		label: labels.length === 1 ? labels[ 0 ] : labels.join( ', ' ),
		groups
	};

}

/**
 * Detects camera sightline occlusions, near-lens clearance violations, and solid-geometry burial.
 *
 * Casts deterministic stratified multi-ray cones from `camera.position` to target subjects (or along the
 * camera's forward axis when `targetOrSubjects` is `null`), filters out non-blocking VFX/overlays/ignored
 * hierarchies, strictly excludes each target subject from blocking itself, and performs a 6-ray parity check
 * to detect when the lens sits inside opaque solid geometry.
 *
 * @param {Object3D} scene - Scene or root `Object3D` containing potential occluders.
 * @param {Object3D} camera - Camera whose position and forward direction define the lens.
 * @param {Object3D|Array<Object3D>|Vector3|Array<number>|null} [targetOrSubjects=null] - Target subject(s), world point, or `null` for forward near-lens probing.
 * @param {Object} [options={}] - Detection thresholds and filtering options.
 * @param {number} [options.minClearance=0.15] - Minimum safe clearance in meters between lens and foreground occluders.
 * @param {number} [options.blockThreshold=0.25] - Occluded ray fraction `[0..1]` at or above which `blocked` becomes `true`.
 * @param {number} [options.epsilon=1e-3] - Distance margin before the target surface to avoid self/grazing hits.
 * @param {number} [options.probeDistance] - Forward probe reach when `targetOrSubjects` is `null` (defaults to `minClearance`).
 * @param {number} [options.probeConeAngle=0.18] - Half-cone angle in radians for forward near-lens probes.
 * @param {number} [options.cornerScale=0.55] - Half-extent scale for the 8 inset box corner samples.
 * @param {number} [options.faceScale=0.72] - Half-extent scale for the 4 cardinal face-center samples.
 * @param {Object3D|Array<Object3D>} [options.ignore] - Object(s) (and their descendants) excluded as blockers.
 * @param {boolean} [options.includeBackSideContainment=false] - Whether `BackSide`-only shells count for `lensInsideSolid`.
 * @return {Object} Structured camera blockage report.
 */
function detectCameraBlockage( scene, camera, targetOrSubjects = null, options = {} ) {

	const minClearance = options.minClearance !== undefined ? options.minClearance : 0.15;
	const blockThreshold = options.blockThreshold !== undefined ? options.blockThreshold : 0.25;
	const epsilon = options.epsilon !== undefined ? options.epsilon : 1e-3;
	const probeConeAngle = options.probeConeAngle !== undefined ? options.probeConeAngle : 0.18;
	const cornerScale = options.cornerScale !== undefined ? options.cornerScale : 0.55;
	const faceScale = options.faceScale !== undefined ? options.faceScale : 0.72;
	const includeBackSide = options.includeBackSideContainment === true;
	const ignoreSet = _buildIgnoreSet( options.ignore );

	if ( scene && typeof scene.updateMatrixWorld === 'function' ) scene.updateMatrixWorld( true );
	if ( camera && typeof camera.updateMatrixWorld === 'function' ) camera.updateMatrixWorld( true );

	camera.getWorldPosition( _vCamPos );
	camera.getWorldDirection( _vCamForward );

	if ( _vCamForward.lengthSq() < 1e-12 ) _vCamForward.set( 0, 0, - 1 );
	else _vCamForward.normalize();

	const camOriginTuple = _vecToTuple( _vCamPos );

	// Collect all eligible occluder meshes in the scene
	const candidateMeshes = [];
	if ( scene ) _collectEligibleMeshes( scene, ignoreSet, 'ignoreCameraBlockage', candidateMeshes );

	const forwardProbeLimit = options.probeDistance !== undefined ? options.probeDistance : minClearance;
	const targetSpec = _normalizeCameraTargets(
		targetOrSubjects,
		_vCamPos,
		_vCamForward,
		Math.max( forwardProbeLimit, minClearance, 0.5 ),
		probeConeAngle,
		cornerScale,
		faceScale
	);

	// Build a set of target subject roots for containment check (never treat a subject as trapping lens if it's ignored)
	// Note: even if a camera is buried inside a solid cube that isn't the subject, or inside any non-ignored solid mesh
	let lensInsideSolid = false;
	let enclosingEntity = null;

	for ( let i = 0; i < candidateMeshes.length; i ++ ) {

		const mesh = candidateMeshes[ i ];

		if ( _isPointInsideSolidMesh( _vCamPos, mesh, includeBackSide ) ) {

			lensInsideSolid = true;
			enclosingEntity = _resolveBlockerEntity( mesh );
			break;

		}

	}

	const rays = [];
	const blockerMap = new Map();
	let blockedRayCount = 0;
	let clearRayCount = 0;
	let minBlockerDist = Infinity;
	let minAnyForegroundDist = Infinity;

	const recordBlocker = ( entity, distance, hitPointTuple ) => {

		let entry = blockerMap.get( entity.uuid );

		if ( ! entry ) {

			entry = {
				name: entity.name,
				uuid: entity.uuid,
				object: entity.object,
				minDistance: distance,
				hitPoint: hitPointTuple,
				occludedRays: 0,
				coverageFraction: 0
			};
			blockerMap.set( entity.uuid, entry );

		}

		entry.occludedRays ++;

		if ( distance < entry.minDistance ) {

			entry.minDistance = distance;
			entry.hitPoint = hitPointTuple;

		}

	};

	for ( let g = 0; g < targetSpec.groups.length; g ++ ) {

		const group = targetSpec.groups[ g ];
		const subject = group.subject;
		const points = group.points;

		// Build list of occluder meshes excluding this subject and its descendants
		const rayMeshes = subject
			? candidateMeshes.filter( ( m ) => ! _isDescendantOf( m, subject ) )
			: candidateMeshes;

		const subjectMeshes = subject
			? candidateMeshes.filter( ( m ) => _isDescendantOf( m, subject ) )
			: null;

		for ( let p = 0; p < points.length; p ++ ) {

			const targetPt = points[ p ];
			const targetTuple = _vecToTuple( targetPt );

			if ( lensInsideSolid && enclosingEntity ) {

				blockedRayCount ++;
				recordBlocker( enclosingEntity, 0, camOriginTuple );
				rays.push( {
					origin: camOriginTuple,
					target: targetTuple,
					blocked: true,
					hitDistance: 0,
					blockerName: enclosingEntity.name,
					hitPoint: camOriginTuple
				} );
				continue;

			}

			_vDir.subVectors( targetPt, _vCamPos );
			const rawDist = _vDir.length();

			if ( rawDist <= 1e-6 ) {

				clearRayCount ++;
				rays.push( {
					origin: camOriginTuple,
					target: targetTuple,
					blocked: false,
					hitDistance: null,
					blockerName: null,
					hitPoint: null
				} );
				continue;

			}

			_vDir.multiplyScalar( 1 / rawDist );

			// Clamp effective target distance to the subject's front-most surface so objects behind the subject never count as blockers
			let effectiveTargetDist = targetSpec.mode === 'forward' ? forwardProbeLimit : rawDist;

			if ( subjectMeshes && subjectMeshes.length > 0 ) {

				_raycaster.set( _vCamPos, _vDir );
				_raycaster.near = 0;
				_raycaster.far = rawDist + epsilon;
				const subjectHits = _raycaster.intersectObjects( subjectMeshes, false );

				if ( subjectHits.length > 0 ) {

					const frontDist = subjectHits[ 0 ].distance;
					if ( frontDist < minAnyForegroundDist ) minAnyForegroundDist = frontDist;
					if ( frontDist < effectiveTargetDist ) effectiveTargetDist = frontDist;

				}

			}

			// Cast ray against non-subject candidate occluders
			let hitRecord = null;

			if ( rayMeshes.length > 0 ) {

				_raycaster.set( _vCamPos, _vDir );
				_raycaster.near = 0;
				_raycaster.far = targetSpec.mode === 'forward' ? rawDist : Math.max( 0, effectiveTargetDist - epsilon );

				const hits = _raycaster.intersectObjects( rayMeshes, false );

				for ( let h = 0; h < hits.length; h ++ ) {

					const hit = hits[ h ];

					if ( hit.distance < minAnyForegroundDist ) {

						minAnyForegroundDist = hit.distance;

					}

					const isBlocking = targetSpec.mode === 'forward'
						? hit.distance <= forwardProbeLimit + epsilon
						: hit.distance < effectiveTargetDist - epsilon;

					if ( isBlocking ) {

						hitRecord = hit;
						break;

					}

				}

			}

			if ( hitRecord ) {

				const entity = _resolveBlockerEntity( hitRecord.object );
				const hitTuple = _vecToTuple( hitRecord.point );
				blockedRayCount ++;

				if ( hitRecord.distance < minBlockerDist ) minBlockerDist = hitRecord.distance;

				recordBlocker( entity, hitRecord.distance, hitTuple );

				rays.push( {
					origin: camOriginTuple,
					target: targetTuple,
					blocked: true,
					hitDistance: hitRecord.distance,
					blockerName: entity.name,
					hitPoint: hitTuple
				} );

			} else {

				clearRayCount ++;
				rays.push( {
					origin: camOriginTuple,
					target: targetTuple,
					blocked: false,
					hitDistance: null,
					blockerName: null,
					hitPoint: null
				} );

			}

		}

	}

	// Supplemental forward near-lens clearance probe (for subject/point mode, detect close lens obstacles even outside sightlines)
	let nearClearanceViolation = false;

	if ( ! lensInsideSolid && targetSpec.mode !== 'forward' && candidateMeshes.length > 0 && minClearance > 0 ) {

		const nonSubjectMeshes = targetSpec.mode === 'subjects'
			? candidateMeshes.filter( ( m ) => {

				for ( let g = 0; g < targetSpec.groups.length; g ++ ) {

					if ( targetSpec.groups[ g ].subject && _isDescendantOf( m, targetSpec.groups[ g ].subject ) ) {

						return false;

					}

				}

				return true;

			} )
			: candidateMeshes;

		if ( nonSubjectMeshes.length > 0 ) {

			const probeTargets = _buildForwardProbeTargets( _vCamPos, _vCamForward, minClearance, probeConeAngle );

			for ( let i = 0; i < probeTargets.length; i ++ ) {

				_vDir.subVectors( probeTargets[ i ], _vCamPos ).normalize();
				_raycaster.set( _vCamPos, _vDir );
				_raycaster.near = 0;
				_raycaster.far = minClearance;
				const nearHits = _raycaster.intersectObjects( nonSubjectMeshes, false );

				if ( nearHits.length > 0 && nearHits[ 0 ].distance < minClearance ) {

					const nh = nearHits[ 0 ];
					nearClearanceViolation = true;

					if ( nh.distance < minBlockerDist ) minBlockerDist = nh.distance;
					if ( nh.distance < minAnyForegroundDist ) minAnyForegroundDist = nh.distance;

					const entity = _resolveBlockerEntity( nh.object );

					if ( ! blockerMap.has( entity.uuid ) ) {

						blockerMap.set( entity.uuid, {
							name: entity.name,
							uuid: entity.uuid,
							object: entity.object,
							minDistance: nh.distance,
							hitPoint: _vecToTuple( nh.point ),
							occludedRays: 0,
							coverageFraction: 0
						} );

					} else {

						const existing = blockerMap.get( entity.uuid );

						if ( nh.distance < existing.minDistance ) {

							existing.minDistance = nh.distance;
							existing.hitPoint = _vecToTuple( nh.point );

						}

					}

				}

			}

		}

	}

	const totalRays = rays.length;
	const occludedFraction = lensInsideSolid
		? 1
		: ( totalRays > 0 ? blockedRayCount / totalRays : 0 );

	const lensClearance = lensInsideSolid
		? 0
		: ( Number.isFinite( minBlockerDist ) ? minBlockerDist : minAnyForegroundDist );

	const blockers = Array.from( blockerMap.values() );

	for ( let i = 0; i < blockers.length; i ++ ) {

		blockers[ i ].coverageFraction = totalRays > 0
			? blockers[ i ].occludedRays / totalRays
			: ( lensInsideSolid ? 1 : 0 );

	}

	blockers.sort( ( a, b ) => {

		if ( b.occludedRays !== a.occludedRays ) return b.occludedRays - a.occludedRays;
		if ( a.minDistance !== b.minDistance ) return a.minDistance - b.minDistance;
		return a.name.localeCompare( b.name );

	} );

	if ( minBlockerDist < minClearance ) {

		nearClearanceViolation = true;

	}

	const blocked = lensInsideSolid || occludedFraction >= blockThreshold || nearClearanceViolation;

	let severity;

	if ( lensInsideSolid ) {

		severity = DIAGNOSTIC_SEVERITY.LENS_INSIDE_GEOMETRY;

	} else if ( blocked ) {

		severity = DIAGNOSTIC_SEVERITY.BLOCKED;

	} else if ( blockedRayCount > 0 ) {

		severity = DIAGNOSTIC_SEVERITY.PARTIAL_OCCLUSION;

	} else {

		severity = DIAGNOSTIC_SEVERITY.CLEAR;

	}

	const primary = blockers.length > 0 ? blockers[ 0 ] : null;
	let suggestedFix = 'Clear';
	let summary = '';

	if ( severity === DIAGNOSTIC_SEVERITY.LENS_INSIDE_GEOMETRY ) {

		const name = primary ? primary.name : 'solid geometry';
		suggestedFix = `Camera lens is buried inside '${ name }' — move camera outside geometry or ignore '${ name }'`;
		summary = `LENS_INSIDE_GEOMETRY: camera sits inside '${ name }' (clearance 0.00m)`;

	} else if ( severity === DIAGNOSTIC_SEVERITY.BLOCKED || severity === DIAGNOSTIC_SEVERITY.PARTIAL_OCCLUSION ) {

		const name = primary ? primary.name : 'obstacle';
		const pct = Math.round( ( primary && primary.coverageFraction > 0 ? primary.coverageFraction : occludedFraction ) * 100 );
		const distStr = primary ? primary.minDistance.toFixed( 2 ) : lensClearance.toFixed( 2 );

		if ( nearClearanceViolation && occludedFraction < blockThreshold ) {

			suggestedFix = `Foreground occluder '${ name }' is ${ distStr }m from lens (< ${ minClearance.toFixed( 2 ) }m minClearance) — pull camera away or clear obstacle`;
			summary = `${ severity }: foreground occluder '${ name }' violates lens clearance (${ distStr }m < ${ minClearance.toFixed( 2 ) }m)`;

		} else {

			suggestedFix = `Blocker '${ name }' occludes ${ pct }% of '${ targetSpec.label }' at ${ distStr }m from camera — pull camera forward or clear obstacle`;
			summary = `${ severity }: ${ blockedRayCount }/${ totalRays } sightlines (${ Math.round( occludedFraction * 100 ) }%) occluded by '${ name }' at ${ distStr }m`;

		}

	} else {

		const clearStr = Number.isFinite( lensClearance ) ? `${ lensClearance.toFixed( 2 ) }m` : 'open';
		summary = `CLEAR: ${ clearRayCount }/${ totalRays } sightlines clear to '${ targetSpec.label }' (clearance ${ clearStr })`;

	}

	return {
		blocked,
		lensInsideSolid,
		lensClearance,
		occludedFraction,
		clearRayCount,
		blockedRayCount,
		totalRays,
		severity,
		blockers,
		rays,
		suggestedFix,
		summary
	};

}

/**
 * Sweeps an animated camera/scene track across `[startTime, endTime]` and audits every sampled frame
 * for camera blockage or lens containment.
 *
 * @param {Object3D} scene - Scene containing occluders and subjects.
 * @param {Object3D} camera - Camera being animated across the track.
 * @param {Object3D|Array<Object3D>|Vector3|Array<number>|null} targetOrSubjects - Target subject(s) or world point.
 * @param {Function} evaluateAtTime - Callback `( time, frameIndex ) => void` that poses scene & camera at `time`.
 * @param {Object} [options={}] - Sweep timing plus `detectCameraBlockage` options.
 * @param {number} [options.startTime=0] - Start time in seconds.
 * @param {number} [options.endTime=1] - End time in seconds.
 * @param {number} [options.fps=12] - Sampling frequency in frames per second (ignored when `sampleCount` is set).
 * @param {number} [options.sampleCount] - Explicit total number of frames to sample.
 * @return {Object} Aggregated camera track audit report.
 */
function auditCameraTrackBlockage( scene, camera, targetOrSubjects, evaluateAtTime, options = {} ) {

	const startTime = options.startTime !== undefined ? options.startTime : 0;
	const endTime = options.endTime !== undefined ? options.endTime : 1;
	const fps = options.fps !== undefined ? options.fps : 12;

	let totalFrames;

	if ( options.sampleCount !== undefined ) {

		totalFrames = Math.max( 1, Math.floor( options.sampleCount ) );

	} else if ( endTime > startTime ) {

		totalFrames = Math.max( 1, Math.round( ( endTime - startTime ) * fps ) + 1 );

	} else {

		totalFrames = 1;

	}

	const blockedFrames = [];
	let worstFrame = null;
	let worstRank = - 1;
	let worstClearance = Infinity;
	let maxOccludedFraction = 0;

	for ( let frame = 0; frame < totalFrames; frame ++ ) {

		const time = totalFrames === 1
			? startTime
			: startTime + ( endTime - startTime ) * ( frame / ( totalFrames - 1 ) );

		if ( typeof evaluateAtTime === 'function' ) evaluateAtTime( time, frame );

		if ( scene && typeof scene.updateMatrixWorld === 'function' ) scene.updateMatrixWorld( true );
		if ( camera && typeof camera.updateMatrixWorld === 'function' ) camera.updateMatrixWorld( true );

		const report = detectCameraBlockage( scene, camera, targetOrSubjects, options );

		if ( report.occludedFraction > maxOccludedFraction ) {

			maxOccludedFraction = report.occludedFraction;

		}

		const entry = {
			frame,
			time,
			severity: report.severity,
			occludedFraction: report.occludedFraction,
			primaryBlocker: report.blockers.length > 0 ? report.blockers[ 0 ].name : null
		};

		if ( report.blocked ) {

			blockedFrames.push( entry );

		}

		const rank = _BLOCKAGE_SEVERITY_RANK[ report.severity ] || 0;

		if (
			( report.blocked || report.occludedFraction > 0 ) &&
			(
				worstFrame === null ||
				rank > worstRank ||
				( rank === worstRank && report.occludedFraction > worstFrame.occludedFraction ) ||
				( rank === worstRank && report.occludedFraction === worstFrame.occludedFraction && report.lensClearance < worstClearance )
			)
		) {

			worstFrame = entry;
			worstRank = rank;
			worstClearance = report.lensClearance;

		}

	}

	const blockedFrameCount = blockedFrames.length;
	const passed = blockedFrameCount === 0;

	const summary = passed
		? `PASS: 0/${ totalFrames } frames blocked across ${ startTime.toFixed( 2 ) }s–${ endTime.toFixed( 2 ) }s`
		: `FAIL: ${ blockedFrameCount }/${ totalFrames } frames blocked (worst frame ${ worstFrame.frame } at ${ worstFrame.time.toFixed( 2 ) }s: ${ worstFrame.severity }, blocker '${ worstFrame.primaryBlocker || 'unknown' }', ${ Math.round( maxOccludedFraction * 100 ) }% max occlusion)`;

	return {
		passed,
		totalFrames,
		blockedFrameCount,
		blockedFrames,
		worstFrame,
		maxOccludedFraction,
		summary
	};

}

// ---------------------------------------------------------------------------
// 2. Mesh Phasing / Interpenetration Detection
// ---------------------------------------------------------------------------

function _axesOverlapBeyondTolerance( boxA, boxB, tol ) {

	const aEx = boxA.max.x - boxA.min.x;
	const aEy = boxA.max.y - boxA.min.y;
	const aEz = boxA.max.z - boxA.min.z;

	const bEx = boxB.max.x - boxB.min.x;
	const bEy = boxB.max.y - boxB.min.y;
	const bEz = boxB.max.z - boxB.min.z;

	const ovX = Math.min( boxA.max.x, boxB.max.x ) - Math.max( boxA.min.x, boxB.min.x );
	const ovY = Math.min( boxA.max.y, boxB.max.y ) - Math.max( boxA.min.y, boxB.min.y );
	const ovZ = Math.min( boxA.max.z, boxB.max.z ) - Math.max( boxA.min.z, boxB.min.z );

	const xPass = ovX > tol ||
		( aEx <= tol && boxB.min.x < boxA.min.x - tol && boxB.max.x > boxA.max.x + tol ) ||
		( bEx <= tol && boxA.min.x < boxB.min.x - tol && boxA.max.x > boxB.max.x + tol );

	if ( ! xPass ) return false;

	const yPass = ovY > tol ||
		( aEy <= tol && boxB.min.y < boxA.min.y - tol && boxB.max.y > boxA.max.y + tol ) ||
		( bEy <= tol && boxA.min.y < boxB.min.y - tol && boxA.max.y > boxB.max.y + tol );

	if ( ! yPass ) return false;

	const zPass = ovZ > tol ||
		( aEz <= tol && boxB.min.z < boxA.min.z - tol && boxB.max.z > boxA.max.z + tol ) ||
		( bEz <= tol && boxA.min.z < boxB.min.z - tol && boxA.max.z > boxB.max.z + tol );

	return zPass;

}

function _computeEffectivePenetrationAndNormal( boxA, boxB, tol ) {

	const aEx = boxA.max.x - boxA.min.x;
	const aEy = boxA.max.y - boxA.min.y;
	const aEz = boxA.max.z - boxA.min.z;
	const bEx = boxB.max.x - boxB.min.x;
	const bEy = boxB.max.y - boxB.min.y;
	const bEz = boxB.max.z - boxB.min.z;

	const axisDepth = ( aMin, aMax, aExt, bMin, bMax, bExt ) => {

		const ov = Math.min( aMax, bMax ) - Math.max( aMin, bMin );

		if ( aExt <= tol && bMin < aMin - tol && bMax > aMax + tol ) {

			const mid = 0.5 * ( aMin + aMax );
			return Math.min( bMax - mid, mid - bMin );

		}

		if ( bExt <= tol && aMin < bMin - tol && aMax > bMax + tol ) {

			const mid = 0.5 * ( bMin + bMax );
			return Math.min( aMax - mid, mid - aMin );

		}

		return Math.max( 0, ov );

	};

	const dx = axisDepth( boxA.min.x, boxA.max.x, aEx, boxB.min.x, boxB.max.x, bEx );
	const dy = axisDepth( boxA.min.y, boxA.max.y, aEy, boxB.min.y, boxB.max.y, bEy );
	const dz = axisDepth( boxA.min.z, boxA.max.z, aEz, boxB.min.z, boxB.max.z, bEz );

	const cAx = 0.5 * ( boxA.min.x + boxA.max.x );
	const cAy = 0.5 * ( boxA.min.y + boxA.max.y );
	const cAz = 0.5 * ( boxA.min.z + boxA.max.z );
	const cBx = 0.5 * ( boxB.min.x + boxB.max.x );
	const cBy = 0.5 * ( boxB.min.y + boxB.max.y );
	const cBz = 0.5 * ( boxB.min.z + boxB.max.z );

	let depth;
	let nx = 0, ny = 0, nz = 0;

	if ( dx <= dy && dx <= dz ) {

		depth = dx;
		nx = cBx >= cAx ? 1 : - 1;

	} else if ( dy <= dz ) {

		depth = dy;
		ny = cBy >= cAy ? 1 : - 1;

	} else {

		depth = dz;
		nz = cBz >= cAz ? 1 : - 1;

	}

	return { depth, normal: [ nx, ny, nz ] };

}

function _extractClippedWorldTriangles( geom, worldMatrix, queryBox, maxTrianglesPerMesh ) {

	const { index, pos, start, triCount } = _getMeshDrawRange( geom );
	if ( triCount === 0 ) return new Float64Array( 0 );

	const stride = triCount > maxTrianglesPerMesh ? Math.ceil( triCount / maxTrianglesPerMesh ) : 1;

	const qMinX = queryBox.min.x, qMinY = queryBox.min.y, qMinZ = queryBox.min.z;
	const qMaxX = queryBox.max.x, qMaxY = queryBox.max.y, qMaxZ = queryBox.max.z;

	const e = worldMatrix.elements;
	const out = [];

	for ( let t = 0; t < triCount; t += stride ) {

		for ( let k = 0; k < 3; k ++ ) {

			// As in Vector3.applyMatrix4()
			const i = index ? index.getX( start + t * 3 + k ) : start + t * 3 + k;
			const x = pos.getX( i ), y = pos.getY( i ), z = pos.getZ( i );
			const w = 1 / ( e[ 3 ] * x + e[ 7 ] * y + e[ 11 ] * z + e[ 15 ] );
			_triTmp[ k * 3 ] = ( e[ 0 ] * x + e[ 4 ] * y + e[ 8 ] * z + e[ 12 ] ) * w;
			_triTmp[ k * 3 + 1 ] = ( e[ 1 ] * x + e[ 5 ] * y + e[ 9 ] * z + e[ 13 ] ) * w;
			_triTmp[ k * 3 + 2 ] = ( e[ 2 ] * x + e[ 6 ] * y + e[ 10 ] * z + e[ 14 ] ) * w;

		}

		const ax = _triTmp[ 0 ], ay = _triTmp[ 1 ], az = _triTmp[ 2 ];
		const bx = _triTmp[ 3 ], by = _triTmp[ 4 ], bz = _triTmp[ 5 ];
		const cx = _triTmp[ 6 ], cy = _triTmp[ 7 ], cz = _triTmp[ 8 ];

		const minX = Math.min( ax, bx, cx );
		const maxX = Math.max( ax, bx, cx );
		if ( ! ( maxX >= qMinX && minX <= qMaxX ) ) continue;

		const minY = Math.min( ay, by, cy );
		const maxY = Math.max( ay, by, cy );
		if ( ! ( maxY >= qMinY && minY <= qMaxY ) ) continue;

		const minZ = Math.min( az, bz, cz );
		const maxZ = Math.max( az, bz, cz );
		if ( ! ( maxZ >= qMinZ && minZ <= qMaxZ ) ) continue;

		out.push(
			ax, ay, az,
			bx, by, bz,
			cx, cy, cz,
			minX, minY, minZ,
			maxX, maxY, maxZ
		);

	}

	return new Float64Array( out );

}

/**
 * Sorts triangles by where they start along an axis.
 *
 * @private
 * @param {Float64Array} tris - The corners, the minimum and the maximum of each triangle: 15 numbers.
 * @param {number} axis - 0 for x, 1 for y and 2 for z.
 * @return {{ triangles: Float64Array, starts: Float64Array, size: number }} The triangles in the new order, where they
 * start, and the size of the longest one along the axis.
 */
function _sortTriangles( tris, axis ) {

	const count = tris.length / 15;
	const order = new Uint32Array( count );
	for ( let i = 0; i < count; i ++ ) order[ i ] = i * 15;
	order.sort( ( a, b ) => tris[ a + 9 + axis ] - tris[ b + 9 + axis ] );

	const triangles = new Float64Array( tris.length );
	const starts = new Float64Array( count );
	let size = 0;

	for ( let i = 0; i < count; i ++ ) {

		for ( let k = 0; k < 15; k ++ ) triangles[ i * 15 + k ] = tris[ order[ i ] + k ];

		starts[ i ] = triangles[ i * 15 + 9 + axis ];
		size = Math.max( size, triangles[ i * 15 + 12 + axis ] - starts[ i ] );

	}

	return { triangles, starts, size };

}

/**
 * Counts the values below a limit.
 *
 * @private
 * @param {Float64Array} values - The values in ascending order.
 * @param {number} limit - The limit.
 * @return {number} How many of them are smaller.
 */
function _countBelow( values, limit ) {

	let low = 0;
	let high = values.length;

	while ( low < high ) {

		const middle = ( low + high ) >>> 1;
		if ( values[ middle ] < limit ) low = middle + 1;
		else high = middle;

	}

	return low;

}

function _buildSubMeshEntries( meshes ) {

	const entries = [];

	for ( let i = 0; i < meshes.length; i ++ ) {

		const mesh = meshes[ i ];
		const geom = mesh.geometry;
		if ( ! geom ) continue;
		if ( geom.boundingBox === null ) geom.computeBoundingBox();
		if ( ! geom.boundingBox || geom.boundingBox.isEmpty() ) continue;

		const geometry = _getPosedGeometry( mesh );

		if ( mesh.isInstancedMesh === true ) {

			const count = mesh.count || 0;

			for ( let k = 0; k < count; k ++ ) {

				const wm = new Matrix4();
				mesh.getMatrixAt( k, _mInstance );
				wm.multiplyMatrices( mesh.matrixWorld, _mInstance );
				const box = new Box3().copy( geom.boundingBox ).applyMatrix4( wm );
				entries.push( { mesh, geometry, worldMatrix: wm, box } );

			}

		} else {

			const box = new Box3();
			_computeMeshWorldBox( mesh, box, geometry );
			if ( ! box.isEmpty() ) entries.push( { mesh, geometry, worldMatrix: mesh.matrixWorld, box } );

		}

	}

	return entries;

}

function _testSubMeshPair( subA, subB, contactTolerance, maxTrianglesPerMesh ) {

	if ( ! _axesOverlapBeyondTolerance( subA.box, subB.box, contactTolerance ) ) {

		return null;

	}

	// Build overlap query box (expanded slightly so thin-sheet triangles at the plane boundary are retained)
	const ovMinX = Math.max( subA.box.min.x, subB.box.min.x );
	const ovMinY = Math.max( subA.box.min.y, subB.box.min.y );
	const ovMinZ = Math.max( subA.box.min.z, subB.box.min.z );
	const ovMaxX = Math.min( subA.box.max.x, subB.box.max.x );
	const ovMaxY = Math.min( subA.box.max.y, subB.box.max.y );
	const ovMaxZ = Math.min( subA.box.max.z, subB.box.max.z );

	const pad = Math.max( contactTolerance, 1e-4 );
	_boxTmp.min.set( ovMinX - pad, ovMinY - pad, ovMinZ - pad );
	_boxTmp.max.set( ovMaxX + pad, ovMaxY + pad, ovMaxZ + pad );

	const trisA = _extractClippedWorldTriangles( subA.geometry, subA.worldMatrix, _boxTmp, maxTrianglesPerMesh );
	const trisB = _extractClippedWorldTriangles( subB.geometry, subB.worldMatrix, _boxTmp, maxTrianglesPerMesh );

	let strictHits = 0;
	let sumX = 0, sumY = 0, sumZ = 0;
	let maxCrossDepth = 0;

	const lenA = trisA.length;
	const lenB = trisB.length;
	const strictEps = Math.max( 1e-5, contactTolerance * 0.25 );

	// With many triangles, only those of B that are close along the longest side of the overlap are compared
	const extents = [ ovMaxX - ovMinX, ovMaxY - ovMinY, ovMaxZ - ovMinZ ];
	const axis = extents.indexOf( Math.max( ...extents ) );
	const sweep = lenA * lenB > 15 * 15 * 20000 ? _sortTriangles( trisB, axis ) : null;
	const closeB = sweep !== null ? sweep.triangles : trisB;

	for ( let i = 0; i < lenA; i += 15 ) {

		const aMinX = trisA[ i + 9 ], aMinY = trisA[ i + 10 ], aMinZ = trisA[ i + 11 ];
		const aMaxX = trisA[ i + 12 ], aMaxY = trisA[ i + 13 ], aMaxZ = trisA[ i + 14 ];

		const begin = sweep !== null ? _countBelow( sweep.starts, trisA[ i + 9 + axis ] - sweep.size ) * 15 : 0;

		for ( let j = begin; j < lenB; j += 15 ) {

			if ( sweep !== null && closeB[ j + 9 + axis ] > trisA[ i + 12 + axis ] ) break;

			if (
				aMaxX < closeB[ j + 9 ] || aMinX > closeB[ j + 12 ] ||
				aMaxY < closeB[ j + 10 ] || aMinY > closeB[ j + 13 ] ||
				aMaxZ < closeB[ j + 11 ] || aMinZ > closeB[ j + 14 ]
			) {

				continue;

			}

			const pierced = _triTriIntersectRaw(
				trisA[ i ], trisA[ i + 1 ], trisA[ i + 2 ],
				trisA[ i + 3 ], trisA[ i + 4 ], trisA[ i + 5 ],
				trisA[ i + 6 ], trisA[ i + 7 ], trisA[ i + 8 ],
				closeB[ j ], closeB[ j + 1 ], closeB[ j + 2 ],
				closeB[ j + 3 ], closeB[ j + 4 ], closeB[ j + 5 ],
				closeB[ j + 6 ], closeB[ j + 7 ], closeB[ j + 8 ],
				strictEps,
				true,
				_isectOut
			);

			if ( pierced ) {

				const depthU = Math.min( - _isectOut[ 3 ], _isectOut[ 4 ] );
				const depthV = Math.min( - _isectOut[ 5 ], _isectOut[ 6 ] );
				const pairDepth = Math.min( depthU, depthV );

				if ( pairDepth > contactTolerance ) {

					strictHits ++;
					sumX += _isectOut[ 0 ];
					sumY += _isectOut[ 1 ];
					sumZ += _isectOut[ 2 ];
					if ( pairDepth > maxCrossDepth ) maxCrossDepth = pairDepth;

				}

			}

		}

	}

	let enclosed = false;

	// Test 2: Fallback solid-containment test for aligned coplanar-face overlaps or complete enclosure
	// (Zero false positives on concave archways or flush contact because sample points lie strictly inside both solids!)
	if ( strictHits === 0 ) {

		const aSolid = ! _isBackSideOnlyMaterial( subA.mesh.material );
		const bSolid = ! _isBackSideOnlyMaterial( subB.mesh.material );

		const ovCx = 0.5 * ( ovMinX + ovMaxX );
		const ovCy = 0.5 * ( ovMinY + ovMaxY );
		const ovCz = 0.5 * ( ovMinZ + ovMaxZ );
		const ovHx = Math.max( 0, 0.5 * ( ovMaxX - ovMinX ) );
		const ovHy = Math.max( 0, 0.5 * ( ovMaxY - ovMinY ) );
		const ovHz = Math.max( 0, 0.5 * ( ovMaxZ - ovMinZ ) );

		// Test overlap center + 8 inset overlap corners
		const offsets = [
			[ 0, 0, 0 ],
			[ - 0.5, - 0.5, - 0.5 ], [ 0.5, - 0.5, - 0.5 ],
			[ - 0.5, 0.5, - 0.5 ], [ 0.5, 0.5, - 0.5 ],
			[ - 0.5, - 0.5, 0.5 ], [ 0.5, - 0.5, 0.5 ],
			[ - 0.5, 0.5, 0.5 ], [ 0.5, 0.5, 0.5 ]
		];

		let insideBothCount = 0;

		if ( aSolid && bSolid ) {

			for ( let k = 0; k < offsets.length; k ++ ) {

				const off = offsets[ k ];
				_vSample.set(
					ovCx + off[ 0 ] * ovHx,
					ovCy + off[ 1 ] * ovHy,
					ovCz + off[ 2 ] * ovHz
				);

				if (
					_isPointInsideSolidMatrix( _vSample, subA.geometry, subA.worldMatrix ) &&
					_isPointInsideSolidMatrix( _vSample, subB.geometry, subB.worldMatrix )
				) {

					insideBothCount ++;
					sumX += _vSample.x;
					sumY += _vSample.y;
					sumZ += _vSample.z;

				}

			}

		}

		// Also check if a thin sheet's triangles lie strictly inside the other solid
		if ( insideBothCount === 0 && ( aSolid || bSolid ) ) {

			const checkTriCentroids = ( tris, targetSub ) => {

				const step = Math.max( 1, Math.floor( ( tris.length / 15 ) / 16 ) ) * 15;

				for ( let i = 0; i < tris.length; i += step ) {

					_vSample.set(
						( tris[ i ] + tris[ i + 3 ] + tris[ i + 6 ] ) / 3,
						( tris[ i + 1 ] + tris[ i + 4 ] + tris[ i + 7 ] ) / 3,
						( tris[ i + 2 ] + tris[ i + 5 ] + tris[ i + 8 ] ) / 3
					);

					if ( _isPointInsideSolidMatrix( _vSample, targetSub.geometry, targetSub.worldMatrix ) ) {

						insideBothCount ++;
						sumX += _vSample.x;
						sumY += _vSample.y;
						sumZ += _vSample.z;
						if ( insideBothCount >= 4 ) break;

					}

				}

			};

			if ( bSolid && lenA > 0 ) checkTriCentroids( trisA, subB );
			if ( insideBothCount === 0 && aSolid && lenB > 0 ) checkTriCentroids( trisB, subA );

		}

		if ( insideBothCount === 0 ) return null;

		strictHits = insideBothCount;
		enclosed = true;

	}

	const { depth, normal } = _computeEffectivePenetrationAndNormal( subA.box, subB.box, contactTolerance );
	const penetrationDepth = Math.max( depth, maxCrossDepth );

	if ( penetrationDepth <= contactTolerance ) return null;

	return {
		intersectionCount: strictHits,
		penetrationDepth,
		contactCenter: [
			_roundCoord( sumX / strictHits ),
			_roundCoord( sumY / strictHits ),
			_roundCoord( sumZ / strictHits )
		],
		separationNormal: normal,
		enclosed
	};

}

function _isFloorObject( root, box ) {

	if ( _hasUserDataFlag( root, 'isFloor' ) ) return true;

	let hasFloorChild = false;

	root.traverse( ( child ) => {

		if ( _hasUserDataFlag( child, 'isFloor' ) ) hasFloorChild = true;

	} );

	if ( hasFloorChild ) return true;

	const thickness = box.max.y - box.min.y;
	const label = _getObjectLabel( root );
	return thickness < 0.05 && _FLOOR_NAME_REGEX.test( label );

}

function _collectPhasingCandidates( sceneOrObjects, ignoreSet, includeSelfParts ) {

	const roots = [];

	if ( Array.isArray( sceneOrObjects ) ) {

		for ( let i = 0; i < sceneOrObjects.length; i ++ ) {

			const resolved = _resolveObject3D( sceneOrObjects[ i ] );
			if ( resolved ) roots.push( resolved );

		}

	} else {

		const rootObj = _resolveObject3D( sceneOrObjects );

		if ( rootObj ) {

			if ( rootObj.children && rootObj.children.length > 0 ) {

				for ( let i = 0; i < rootObj.children.length; i ++ ) {

					roots.push( rootObj.children[ i ] );

				}

			} else if ( _hasValidMeshGeometry( rootObj ) ) {

				roots.push( rootObj );

			}

		}

	}

	const groups = [];

	for ( let i = 0; i < roots.length; i ++ ) {

		const root = roots[ i ];
		if ( ! root || root.visible === false ) continue;
		if ( ignoreSet.has( root ) ) continue;
		if ( _hasUserDataFlag( root, 'isDiagnosticsOverlay' ) || _hasUserDataFlag( root, 'ignorePhasing' ) ) continue;

		const meshes = [];
		_collectEligibleMeshes( root, ignoreSet, 'ignorePhasing', meshes );
		if ( meshes.length === 0 ) continue;

		if ( includeSelfParts ) {

			for ( let m = 0; m < meshes.length; m ++ ) {

				const mesh = meshes[ m ];
				const subEntries = _buildSubMeshEntries( [ mesh ] );
				if ( subEntries.length === 0 ) continue;

				const box = new Box3();

				for ( let s = 0; s < subEntries.length; s ++ ) box.union( subEntries[ s ].box );

				groups.push( {
					object: mesh,
					name: _getObjectLabel( mesh ),
					uuid: mesh.uuid,
					box,
					subEntries
				} );

			}

		} else {

			const subEntries = _buildSubMeshEntries( meshes );
			if ( subEntries.length === 0 ) continue;

			const box = new Box3();

			for ( let s = 0; s < subEntries.length; s ++ ) box.union( subEntries[ s ].box );

			groups.push( {
				object: root,
				name: _getObjectLabel( root ),
				uuid: root.uuid,
				box,
				subEntries
			} );

		}

	}

	return groups;

}

function _classifyPhasingSeverity( penetrationDepth, enclosed, boxA, boxB, options ) {

	const phasingThreshold = options.phasingThreshold !== undefined ? options.phasingThreshold : 0.05;
	const deepEmbedThreshold = options.deepEmbedThreshold !== undefined ? options.deepEmbedThreshold : 0.25;

	const minExtentA = Math.min(
		Math.max( boxA.max.x - boxA.min.x, 1e-4 ),
		Math.max( boxA.max.y - boxA.min.y, 1e-4 ),
		Math.max( boxA.max.z - boxA.min.z, 1e-4 )
	);
	const minExtentB = Math.min(
		Math.max( boxB.max.x - boxB.min.x, 1e-4 ),
		Math.max( boxB.max.y - boxB.min.y, 1e-4 ),
		Math.max( boxB.max.z - boxB.min.z, 1e-4 )
	);
	const refExtent = Math.min( minExtentA, minExtentB );

	if ( enclosed || penetrationDepth >= deepEmbedThreshold || penetrationDepth / refExtent >= 0.45 ) {

		return DIAGNOSTIC_SEVERITY.DEEP_EMBED;

	}

	if ( penetrationDepth >= phasingThreshold ) {

		return DIAGNOSTIC_SEVERITY.PHASING;

	}

	return DIAGNOSTIC_SEVERITY.GRAZING;

}

/**
 * Detects exact 3D mesh phasing / interpenetration and optional floor-sinking across a scene or object list.
 *
 * Uses a tolerance-aware AABB broadphase followed by an exact Möller 1997 triangle-triangle narrowphase and
 * 6-ray solid-containment fallback so flush surface contact (e.g. resting on `y = 0`) and concave enclosures
 * (e.g. an object floating inside a U-shaped archway) produce zero false positives.
 *
 * @param {Object3D|Array<Object3D>} sceneOrObjects - Scene (uses direct children as logical objects) or explicit array of objects.
 * @param {Object} [options={}] - Phasing tolerances and filtering options.
 * @param {number} [options.contactTolerance=0.015] - Flush surface-contact margin in meters below which contact is clean.
 * @param {number} [options.maxTrianglesPerMesh=4000] - Per-mesh triangle cap (uniform stride sampling above cap).
 * @param {boolean} [options.includeSelfParts=false] - Test sub-meshes inside the same logical parent against each other.
 * @param {number|null} [options.floorY=null] - When set to a finite number, detects objects sinking below `floorY - floorTolerance`.
 * @param {number} [options.floorTolerance=0.02] - Allowable floor resting tolerance in meters.
 * @param {number} [options.phasingThreshold=0.05] - Minimum penetration depth for `PHASING` severity.
 * @param {number} [options.deepEmbedThreshold=0.25] - Minimum penetration depth for `DEEP_EMBED` severity.
 * @param {Object3D|Array<Object3D>} [options.ignore] - Object(s) (and their descendants) to exclude from detection.
 * @return {Object} Structured mesh phasing and floor-sinking report.
 */
function detectMeshPhasing( sceneOrObjects, options = {} ) {

	const contactTolerance = options.contactTolerance !== undefined ? options.contactTolerance : 0.015;
	const maxTrianglesPerMesh = options.maxTrianglesPerMesh !== undefined ? options.maxTrianglesPerMesh : 4000;
	const includeSelfParts = options.includeSelfParts === true;
	const floorY = options.floorY !== undefined ? options.floorY : null;
	const floorTolerance = options.floorTolerance !== undefined ? options.floorTolerance : 0.02;
	const ignoreSet = _buildIgnoreSet( options.ignore );

	// Ensure fresh world transforms
	if ( Array.isArray( sceneOrObjects ) ) {

		for ( let i = 0; i < sceneOrObjects.length; i ++ ) {

			const obj = _resolveObject3D( sceneOrObjects[ i ] );

			if ( obj ) {

				let root = obj;
				while ( root.parent ) root = root.parent;
				root.updateMatrixWorld( true );

			}

		}

	} else {

		const rootObj = _resolveObject3D( sceneOrObjects );
		if ( rootObj ) rootObj.updateMatrixWorld( true );

	}

	const groups = _collectPhasingCandidates( sceneOrObjects, ignoreSet, includeSelfParts );
	const pairs = [];

	// Pairwise broadphase + exact triangle-triangle narrowphase
	for ( let i = 0; i < groups.length; i ++ ) {

		const gA = groups[ i ];

		for ( let j = i + 1; j < groups.length; j ++ ) {

			const gB = groups[ j ];

			if ( ! _axesOverlapBeyondTolerance( gA.box, gB.box, contactTolerance ) ) continue;

			let totalIntersections = 0;
			let maxDepth = 0;
			let bestNormal = [ 0, 1, 0 ];
			let weightedCx = 0, weightedCy = 0, weightedCz = 0;
			let anyEnclosed = false;

			for ( let sa = 0; sa < gA.subEntries.length; sa ++ ) {

				const subA = gA.subEntries[ sa ];

				for ( let sb = 0; sb < gB.subEntries.length; sb ++ ) {

					const subB = gB.subEntries[ sb ];
					const hit = _testSubMeshPair( subA, subB, contactTolerance, maxTrianglesPerMesh );

					if ( hit ) {

						totalIntersections += hit.intersectionCount;
						weightedCx += hit.contactCenter[ 0 ] * hit.intersectionCount;
						weightedCy += hit.contactCenter[ 1 ] * hit.intersectionCount;
						weightedCz += hit.contactCenter[ 2 ] * hit.intersectionCount;

						if ( hit.enclosed ) anyEnclosed = true;

						if ( hit.penetrationDepth > maxDepth ) {

							maxDepth = hit.penetrationDepth;
							bestNormal = hit.separationNormal;

						}

					}

				}

			}

			if ( totalIntersections > 0 ) {

				const severity = _classifyPhasingSeverity( maxDepth, anyEnclosed, gA.box, gB.box, options );

				pairs.push( {
					objectA: { name: gA.name, uuid: gA.uuid, object: gA.object },
					objectB: { name: gB.name, uuid: gB.uuid, object: gB.object },
					nameA: gA.name,
					nameB: gB.name,
					intersectionCount: totalIntersections,
					penetrationDepth: maxDepth,
					contactCenter: [
						_roundCoord( weightedCx / totalIntersections ),
						_roundCoord( weightedCy / totalIntersections ),
						_roundCoord( weightedCz / totalIntersections )
					],
					separationNormal: bestNormal,
					severity
				} );

			}

		}

	}

	pairs.sort( ( a, b ) => {

		if ( b.penetrationDepth !== a.penetrationDepth ) return b.penetrationDepth - a.penetrationDepth;
		const cmpA = a.nameA.localeCompare( b.nameA );
		if ( cmpA !== 0 ) return cmpA;
		return a.nameB.localeCompare( b.nameB );

	} );

	// Optional floor-sinking check
	const floorSinking = [];

	if ( typeof floorY === 'number' && Number.isFinite( floorY ) ) {

		for ( let i = 0; i < groups.length; i ++ ) {

			const g = groups[ i ];

			if ( _isFloorObject( g.object, g.box ) ) continue;

			const lowestY = g.box.min.y;

			if ( lowestY < floorY - floorTolerance ) {

				floorSinking.push( {
					name: g.name,
					uuid: g.uuid,
					object: g.object,
					lowestY,
					floorY,
					sinkDepth: floorY - lowestY
				} );

			}

		}

		floorSinking.sort( ( a, b ) => {

			if ( b.sinkDepth !== a.sinkDepth ) return b.sinkDepth - a.sinkDepth;
			return a.name.localeCompare( b.name );

		} );

	}

	const pairCount = pairs.length;
	const floorSinkCount = floorSinking.length;
	const hasPhasing = pairCount > 0 || floorSinkCount > 0;

	let summary;

	if ( ! hasPhasing ) {

		summary = `CLEAR: 0 phasing pairs and 0 floor-sinking objects across ${ groups.length } objects`;

	} else {

		const parts = [];

		if ( pairCount > 0 ) {

			const top = pairs[ 0 ];
			parts.push( `${ pairCount } phasing pair${ pairCount === 1 ? '' : 's' } (worst: '${ top.nameA }' <-> '${ top.nameB }' depth ${ top.penetrationDepth.toFixed( 3 ) }m, ${ top.severity })` );

		}

		if ( floorSinkCount > 0 ) {

			const topFloor = floorSinking[ 0 ];
			parts.push( `${ floorSinkCount } floor-sinking object${ floorSinkCount === 1 ? '' : 's' } (worst: '${ topFloor.name }' sunk ${ topFloor.sinkDepth.toFixed( 3 ) }m below y=${ floorY })` );

		}

		summary = `PHASING DETECTED: ${ parts.join( '; ' ) }`;

	}

	return {
		hasPhasing,
		pairCount,
		floorSinkCount,
		pairs,
		floorSinking,
		summary
	};

}

/**
 * Sweeps animated frames across `[startTime, endTime]` and audits each frame for mesh phasing and floor sinking.
 *
 * @param {Object3D|Array<Object3D>} sceneOrObjects - Scene or explicit array of objects to audit.
 * @param {Function} evaluateAtTime - Callback `( time, frameIndex ) => void` that poses objects at `time`.
 * @param {Object} [options={}] - Sweep timing plus `detectMeshPhasing` options.
 * @param {number} [options.startTime=0] - Start time in seconds.
 * @param {number} [options.endTime=1] - End time in seconds.
 * @param {number} [options.fps=12] - Sampling frequency in frames per second (ignored when `sampleCount` is set).
 * @param {number} [options.sampleCount] - Explicit total number of frames to sample.
 * @return {Object} Aggregated animation phasing audit report.
 */
function auditAnimationPhasing( sceneOrObjects, evaluateAtTime, options = {} ) {

	const startTime = options.startTime !== undefined ? options.startTime : 0;
	const endTime = options.endTime !== undefined ? options.endTime : 1;
	const fps = options.fps !== undefined ? options.fps : 12;

	let totalFrames;

	if ( options.sampleCount !== undefined ) {

		totalFrames = Math.max( 1, Math.floor( options.sampleCount ) );

	} else if ( endTime > startTime ) {

		totalFrames = Math.max( 1, Math.round( ( endTime - startTime ) * fps ) + 1 );

	} else {

		totalFrames = 1;

	}

	const phasingFrames = [];
	let worstFrame = null;
	let maxPenetrationDepth = 0;

	for ( let frame = 0; frame < totalFrames; frame ++ ) {

		const time = totalFrames === 1
			? startTime
			: startTime + ( endTime - startTime ) * ( frame / ( totalFrames - 1 ) );

		if ( typeof evaluateAtTime === 'function' ) evaluateAtTime( time, frame );

		const report = detectMeshPhasing( sceneOrObjects, options );

		let frameMaxDepth = 0;
		let frameSeverity = DIAGNOSTIC_SEVERITY.CLEAR;
		let primaryIssue = null;

		if ( report.pairs.length > 0 ) {

			const topPair = report.pairs[ 0 ];
			frameMaxDepth = topPair.penetrationDepth;
			frameSeverity = topPair.severity;
			primaryIssue = `${ topPair.nameA } <-> ${ topPair.nameB }`;

		}

		if ( report.floorSinking.length > 0 ) {

			const topFloor = report.floorSinking[ 0 ];

			if ( topFloor.sinkDepth > frameMaxDepth ) {

				frameMaxDepth = topFloor.sinkDepth;
				if ( primaryIssue === null ) primaryIssue = `${ topFloor.name } (floor sink)`;

			}

			if ( ( _PHASING_SEVERITY_RANK[ frameSeverity ] || 0 ) < _PHASING_SEVERITY_RANK.PHASING ) {

				frameSeverity = topFloor.sinkDepth >= 0.25 ? DIAGNOSTIC_SEVERITY.DEEP_EMBED : DIAGNOSTIC_SEVERITY.PHASING;

			}

		}

		if ( frameMaxDepth > maxPenetrationDepth ) maxPenetrationDepth = frameMaxDepth;

		if ( report.hasPhasing ) {

			const entry = {
				frame,
				time,
				pairCount: report.pairCount,
				floorSinkCount: report.floorSinkCount,
				maxPenetrationDepth: frameMaxDepth,
				severity: frameSeverity,
				primaryIssue
			};
			phasingFrames.push( entry );

			if ( worstFrame === null || frameMaxDepth > worstFrame.maxPenetrationDepth ) {

				worstFrame = entry;

			}

		}

	}

	const phasingFrameCount = phasingFrames.length;
	const passed = phasingFrameCount === 0;

	const summary = passed
		? `PASS: 0/${ totalFrames } frames with mesh phasing across ${ startTime.toFixed( 2 ) }s–${ endTime.toFixed( 2 ) }s`
		: `FAIL: ${ phasingFrameCount }/${ totalFrames } frames have phasing (worst frame ${ worstFrame.frame } at ${ worstFrame.time.toFixed( 2 ) }s: ${ worstFrame.primaryIssue }, depth ${ maxPenetrationDepth.toFixed( 3 ) }m)`;

	return {
		passed,
		totalFrames,
		phasingFrameCount,
		phasingFrames,
		worstFrame,
		maxPenetrationDepth,
		summary
	};

}

// ---------------------------------------------------------------------------
// 3. Unified Scene Integrity Check & 3D Visual Debug Overlay
// ---------------------------------------------------------------------------

/**
 * Runs both camera blockage detection and mesh phasing / floor-sinking detection in a single call.
 *
 * @param {Object3D} scene - Scene to inspect.
 * @param {Object3D|null} camera - Camera to check for sightline blockage (pass `null` to skip camera check).
 * @param {Object} [options={}] - Combined options for both diagnostics.
 * @param {Object3D|Array<Object3D>|Vector3|Array<number>|null} [options.target=null] - Camera target or subject(s) (alias: `options.subjects`).
 * @param {Array<Object3D>} [options.objects] - Optional explicit object list for `detectMeshPhasing` (defaults to `scene`).
 * @param {Object} [options.blockageOptions] - Optional overrides forwarded to `detectCameraBlockage`.
 * @param {Object} [options.phasingOptions] - Optional overrides forwarded to `detectMeshPhasing`.
 * @return {{ passed: boolean, blockage: Object|null, phasing: Object, issueCount: number, summary: string }} Unified scene integrity report.
 */
function diagnoseSceneIntegrity( scene, camera, options = {} ) {

	const targetOrSubjects = options.target !== undefined
		? options.target
		: ( options.subjects !== undefined ? options.subjects : null );

	const blockageOpts = options.blockageOptions
		? Object.assign( {}, options, options.blockageOptions )
		: options;

	const phasingOpts = options.phasingOptions
		? Object.assign( {}, options, options.phasingOptions )
		: options;

	const blockage = camera
		? detectCameraBlockage( scene, camera, targetOrSubjects, blockageOpts )
		: null;

	const phasingTarget = options.objects !== undefined ? options.objects : scene;
	const phasing = detectMeshPhasing( phasingTarget, phasingOpts );

	const blockageIssues = ( blockage && blockage.blocked ) ? Math.max( 1, blockage.blockers.length ) : 0;
	const issueCount = blockageIssues + phasing.pairCount + phasing.floorSinkCount;
	const passed = ! ( blockage && blockage.blocked ) && ! phasing.hasPhasing;

	const summaryParts = [];
	if ( blockage ) summaryParts.push( `Camera[${ blockage.summary }]` );
	summaryParts.push( `Phasing[${ phasing.summary }]` );

	const summary = `${ passed ? 'PASS' : 'FAIL' } (${ issueCount } issue${ issueCount === 1 ? '' : 's' }): ${ summaryParts.join( ' | ' ) }`;

	return {
		passed,
		blockage,
		phasing,
		issueCount,
		summary
	};

}

/**
 * 3D visual debugging overlay for camera blockage sightlines and mesh phasing contact markers.
 *
 * Automatically tagged with `userData.isDiagnosticsOverlay = true`, `ignoreCameraBlockage = true`,
 * and `ignorePhasing = true` so diagnostic passes never detect their own debug geometry.
 *
 * @augments Group
 */
class SceneDiagnosticsOverlay extends Group {

	/**
	 * Constructs a new `SceneDiagnosticsOverlay`.
	 *
	 * @param {Object} [options={}] - Visual styling options.
	 * @param {string} [options.name='SceneDiagnosticsOverlay'] - Group name.
	 * @param {number} [options.clearRayColor=0x22dd66] - Hex color for unblocked sightline rays.
	 * @param {number} [options.blockedRayColor=0xff2244] - Hex color for blocked sightline rays.
	 * @param {number} [options.hitMarkerColor=0xff2244] - Hex color for ray hit marker spheres.
	 * @param {number} [options.phasingMarkerColor=0xff00ff] - Hex color for mesh phasing contact spheres.
	 * @param {number} [options.floorSinkMarkerColor=0xffaa00] - Hex color for floor-sinking marker spheres.
	 * @param {number} [options.markerRadius=0.06] - Base radius for marker spheres.
	 */
	constructor( options = {} ) {

		super();

		this.name = options.name || 'SceneDiagnosticsOverlay';
		this.userData.isDiagnosticsOverlay = true;
		this.userData.ignoreCameraBlockage = true;
		this.userData.ignorePhasing = true;

		this.markerRadius = options.markerRadius !== undefined ? options.markerRadius : 0.06;
		this.xray = options.xray !== undefined ? Boolean( options.xray ) : true;
		this.showBoundingBoxes = options.showBoundingBoxes !== undefined ? Boolean( options.showBoundingBoxes ) : true;

		const xrayDepthTest = ! this.xray;
		const phasingColor = options.phasingMarkerColor !== undefined ? options.phasingMarkerColor : 0xff00ff;
		const floorSinkColor = options.floorSinkMarkerColor !== undefined ? options.floorSinkMarkerColor : 0xffaa00;
		const blockedColor = options.blockedRayColor !== undefined ? options.blockedRayColor : 0xff2244;

		this._sphereGeometry = new SphereGeometry( this.markerRadius, 12, 8 );
		this._clearLineMaterial = new LineBasicMaterial( {
			color: options.clearRayColor !== undefined ? options.clearRayColor : 0x22dd66,
			depthTest: true
		} );
		this._blockedLineMaterial = new LineBasicMaterial( {
			color: blockedColor,
			depthTest: xrayDepthTest,
			depthWrite: ! this.xray,
			transparent: this.xray,
			opacity: 0.95
		} );
		this._hitMarkerMaterial = new MeshBasicMaterial( {
			color: options.hitMarkerColor !== undefined ? options.hitMarkerColor : 0xff2244,
			depthTest: xrayDepthTest,
			depthWrite: ! this.xray,
			transparent: this.xray,
			opacity: 0.95
		} );
		this._phasingMarkerMaterial = new MeshBasicMaterial( {
			color: phasingColor,
			depthTest: xrayDepthTest,
			depthWrite: ! this.xray,
			transparent: this.xray,
			opacity: 0.95
		} );
		this._phasingBoxMaterial = new LineBasicMaterial( {
			color: phasingColor,
			depthTest: xrayDepthTest,
			depthWrite: ! this.xray,
			transparent: this.xray,
			opacity: 0.92
		} );
		this._floorSinkMarkerMaterial = new MeshBasicMaterial( {
			color: floorSinkColor,
			depthTest: xrayDepthTest,
			depthWrite: ! this.xray,
			transparent: this.xray,
			opacity: 0.95
		} );
		this._floorSinkBoxMaterial = new LineBasicMaterial( {
			color: floorSinkColor,
			depthTest: xrayDepthTest,
			depthWrite: ! this.xray,
			transparent: this.xray,
			opacity: 0.92
		} );

		this._ownedGeometries = [];

	}

	_tagChild( child, name ) {

		child.name = name;
		child.userData.isDiagnosticsOverlay = true;
		child.userData.ignoreCameraBlockage = true;
		child.userData.ignorePhasing = true;
		if ( this.xray ) child.renderOrder = 999;
		return child;

	}

	_pushBoxEdges( targetPositions, box ) {

		const minX = box.min.x, minY = box.min.y, minZ = box.min.z;
		const maxX = box.max.x, maxY = box.max.y, maxZ = box.max.z;

		targetPositions.push(
			// Bottom face
			minX, minY, minZ, maxX, minY, minZ,
			maxX, minY, minZ, maxX, minY, maxZ,
			maxX, minY, maxZ, minX, minY, maxZ,
			minX, minY, maxZ, minX, minY, minZ,
			// Top face
			minX, maxY, minZ, maxX, maxY, minZ,
			maxX, maxY, minZ, maxX, maxY, maxZ,
			maxX, maxY, maxZ, minX, maxY, maxZ,
			minX, maxY, maxZ, minX, maxY, minZ,
			// Vertical pillars
			minX, minY, minZ, minX, maxY, minZ,
			maxX, minY, minZ, maxX, maxY, minZ,
			maxX, minY, maxZ, maxX, maxY, maxZ,
			minX, minY, maxZ, minX, maxY, maxZ
		);

	}

	/**
	 * Rebuilds visual sightlines and contact markers from a `diagnoseSceneIntegrity`,
	 * `detectCameraBlockage`, or `detectMeshPhasing` report.
	 *
	 * @param {Object|null} report - Diagnostic report object.
	 * @return {SceneDiagnosticsOverlay} This overlay instance for chaining.
	 */
	updateFromReport( report ) {

		this.clear();

		if ( ! report ) return this;

		const blockage = report.blockage !== undefined
			? report.blockage
			: ( Array.isArray( report.rays ) ? report : null );

		const phasing = report.phasing !== undefined
			? report.phasing
			: ( Array.isArray( report.pairs ) ? report : null );

		// 1. Camera sightlines + hit markers
		if ( blockage && Array.isArray( blockage.rays ) && blockage.rays.length > 0 ) {

			const clearPositions = [];
			const blockedPositions = [];
			const hitPointsSeen = [];

			for ( let i = 0; i < blockage.rays.length; i ++ ) {

				const ray = blockage.rays[ i ];

				if ( ray.blocked ) {

					const end = ray.hitPoint || ray.target;
					blockedPositions.push(
						ray.origin[ 0 ], ray.origin[ 1 ], ray.origin[ 2 ],
						end[ 0 ], end[ 1 ], end[ 2 ]
					);

					if ( ray.hitPoint ) {

						let dup = false;

						for ( let k = 0; k < hitPointsSeen.length; k ++ ) {

							const hp = hitPointsSeen[ k ];
							const dx = hp[ 0 ] - ray.hitPoint[ 0 ];
							const dy = hp[ 1 ] - ray.hitPoint[ 1 ];
							const dz = hp[ 2 ] - ray.hitPoint[ 2 ];

							if ( dx * dx + dy * dy + dz * dz < 1e-6 ) {

								dup = true;
								break;

							}

						}

						if ( ! dup ) hitPointsSeen.push( ray.hitPoint );

					}

				} else {

					clearPositions.push(
						ray.origin[ 0 ], ray.origin[ 1 ], ray.origin[ 2 ],
						ray.target[ 0 ], ray.target[ 1 ], ray.target[ 2 ]
					);

				}

			}

			if ( clearPositions.length > 0 ) {

				const geo = new BufferGeometry();
				geo.setAttribute( 'position', new Float32BufferAttribute( clearPositions, 3 ) );
				this._ownedGeometries.push( geo );
				const lines = new LineSegments( geo, this._clearLineMaterial );
				this.add( this._tagChild( lines, 'ClearSightlines' ) );

			}

			if ( blockedPositions.length > 0 ) {

				const geo = new BufferGeometry();
				geo.setAttribute( 'position', new Float32BufferAttribute( blockedPositions, 3 ) );
				this._ownedGeometries.push( geo );
				const lines = new LineSegments( geo, this._blockedLineMaterial );
				this.add( this._tagChild( lines, 'BlockedSightlines' ) );

			}

			for ( let i = 0; i < hitPointsSeen.length; i ++ ) {

				const hp = hitPointsSeen[ i ];
				const marker = new Mesh( this._sphereGeometry, this._hitMarkerMaterial );
				marker.position.set( hp[ 0 ], hp[ 1 ], hp[ 2 ] );
				this.add( this._tagChild( marker, `BlockageHitMarker_${ i }` ) );

			}

			if ( this.showBoundingBoxes && Array.isArray( blockage.blockers ) && blockage.blockers.length > 0 ) {

				const blockerBoxPositions = [];

				for ( let i = 0; i < blockage.blockers.length; i ++ ) {

					const obj = blockage.blockers[ i ].object;

					if ( obj && obj.isObject3D ) {

						_computeSubjectWorldBox( obj, _boxTmp );
						if ( ! _boxTmp.isEmpty() ) this._pushBoxEdges( blockerBoxPositions, _boxTmp );

					}

				}

				if ( blockerBoxPositions.length > 0 ) {

					const geo = new BufferGeometry();
					geo.setAttribute( 'position', new Float32BufferAttribute( blockerBoxPositions, 3 ) );
					this._ownedGeometries.push( geo );
					const lines = new LineSegments( geo, this._blockedLineMaterial );
					this.add( this._tagChild( lines, 'BlockerBoundingBoxes' ) );

				}

			}

		}

		// 2. Mesh phasing contact markers (X-ray magenta spheres + wireframe bounding boxes)
		if ( phasing && Array.isArray( phasing.pairs ) && phasing.pairs.length > 0 ) {

			const phasingBoxPositions = [];
			const boxedPhasing = new Set();

			for ( let i = 0; i < phasing.pairs.length; i ++ ) {

				const pair = phasing.pairs[ i ];
				const c = pair.contactCenter;
				const marker = new Mesh( this._sphereGeometry, this._phasingMarkerMaterial );
				marker.position.set( c[ 0 ], c[ 1 ], c[ 2 ] );
				const scale = Math.min( 3.0, Math.max( 1.0, ( pair.penetrationDepth / Math.max( this.markerRadius * 2, 1e-3 ) ) ) );
				marker.scale.setScalar( scale );
				this.add( this._tagChild( marker, `PhasingContactMarker_${ i }` ) );

				if ( this.showBoundingBoxes ) {

					for ( const obj of [ pair.objectA, pair.objectB ] ) {

						if ( obj && obj.isObject3D && ! boxedPhasing.has( obj ) ) {

							boxedPhasing.add( obj );
							_computeSubjectWorldBox( obj, _boxTmp );
							if ( ! _boxTmp.isEmpty() ) this._pushBoxEdges( phasingBoxPositions, _boxTmp );

						}

					}

				}

			}

			if ( phasingBoxPositions.length > 0 ) {

				const geo = new BufferGeometry();
				geo.setAttribute( 'position', new Float32BufferAttribute( phasingBoxPositions, 3 ) );
				this._ownedGeometries.push( geo );
				const lines = new LineSegments( geo, this._phasingBoxMaterial );
				this.add( this._tagChild( lines, 'PhasingBoundingBoxes' ) );

			}

		}

		// 3. Floor-sinking markers (X-ray amber spheres + wireframe bounding boxes)
		if ( phasing && Array.isArray( phasing.floorSinking ) && phasing.floorSinking.length > 0 ) {

			const sinkBoxPositions = [];

			for ( let i = 0; i < phasing.floorSinking.length; i ++ ) {

				const sink = phasing.floorSinking[ i ];
				const marker = new Mesh( this._sphereGeometry, this._floorSinkMarkerMaterial );

				if ( sink.object && sink.object.isObject3D ) {

					_computeSubjectWorldBox( sink.object, _boxTmp );
					_boxTmp.getCenter( _vCenter );
					marker.position.set( _vCenter.x, sink.lowestY, _vCenter.z );
					if ( this.showBoundingBoxes && ! _boxTmp.isEmpty() ) this._pushBoxEdges( sinkBoxPositions, _boxTmp );

				} else {

					marker.position.set( 0, sink.lowestY, 0 );

				}

				this.add( this._tagChild( marker, `FloorSinkMarker_${ i }` ) );

			}

			if ( sinkBoxPositions.length > 0 ) {

				const geo = new BufferGeometry();
				geo.setAttribute( 'position', new Float32BufferAttribute( sinkBoxPositions, 3 ) );
				this._ownedGeometries.push( geo );
				const lines = new LineSegments( geo, this._floorSinkBoxMaterial );
				this.add( this._tagChild( lines, 'FloorSinkBoundingBoxes' ) );

			}

		}

		return this;

	}

	/**
	 * Removes all generated overlay children and disposes per-update line geometries.
	 *
	 * @return {SceneDiagnosticsOverlay} This overlay instance for chaining.
	 */
	clear() {

		for ( let i = 0; i < this._ownedGeometries.length; i ++ ) {

			this._ownedGeometries[ i ].dispose();

		}

		this._ownedGeometries.length = 0;
		super.clear();
		return this;

	}

	/**
	 * Clears overlay geometry and disposes all shared marker geometries and materials.
	 */
	dispose() {

		this.clear();

		if ( this._sphereGeometry ) this._sphereGeometry.dispose();
		if ( this._clearLineMaterial ) this._clearLineMaterial.dispose();
		if ( this._blockedLineMaterial ) this._blockedLineMaterial.dispose();
		if ( this._hitMarkerMaterial ) this._hitMarkerMaterial.dispose();
		if ( this._phasingMarkerMaterial ) this._phasingMarkerMaterial.dispose();
		if ( this._phasingBoxMaterial ) this._phasingBoxMaterial.dispose();
		if ( this._floorSinkMarkerMaterial ) this._floorSinkMarkerMaterial.dispose();
		if ( this._floorSinkBoxMaterial ) this._floorSinkBoxMaterial.dispose();

	}

}

export {
	DIAGNOSTIC_SEVERITY,
	trianglesIntersect3D,
	detectCameraBlockage,
	auditCameraTrackBlockage,
	detectMeshPhasing,
	auditAnimationPhasing,
	diagnoseSceneIntegrity,
	SceneDiagnosticsOverlay
};
