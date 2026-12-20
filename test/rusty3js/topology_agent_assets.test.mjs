import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Box3,
	BoxGeometry,
	BufferGeometry,
	CatmullRomCurve3,
	Float32BufferAttribute,
	Group,
	Mesh,
	MeshStandardMaterial,
	SphereGeometry,
	Uint16BufferAttribute,
	Vector3
} from 'three';

import {
	analyzeMeshTopology,
	createQuadExtrude,
	createQuadLathe,
	createQuadLoft,
	createQuadSphere,
	createQuadTube,
	generateCleanUVs,
	mirrorSymmetryMesh,
	repairMeshTopology
} from '../../examples/jsm/scene/TopologyTools.js';

import {
	STUDIO_ASSET_TEMPLATES,
	buildStudioAsset,
	prepareAI3DAsset
} from '../../examples/jsm/scene/AgentAssetBuilder.js';

function assertClose( actual, expected, eps = 1e-4, msg = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ msg ? msg + ': ' : '' }expected ${ expected } (±${ eps }), got ${ actual }`
	);

}

function computeSignedVolume( geometry ) {

	const pos = geometry.attributes.position;
	const idx = geometry.index;
	const triCount = idx ? ( idx.count / 3 ) | 0 : ( pos.count / 3 ) | 0;
	let vol6 = 0;

	for ( let t = 0; t < triCount; t ++ ) {

		const b = t * 3;
		const ia = idx ? idx.getX( b ) : b;
		const ib = idx ? idx.getX( b + 1 ) : b + 1;
		const ic = idx ? idx.getX( b + 2 ) : b + 2;

		const ax = pos.getX( ia );
		const ay = pos.getY( ia );
		const az = pos.getZ( ia );
		const bx = pos.getX( ib );
		const by = pos.getY( ib );
		const bz = pos.getZ( ib );
		const cx = pos.getX( ic );
		const cy = pos.getY( ic );
		const cz = pos.getZ( ic );

		vol6 += ax * ( by * cz - bz * cy ) + ay * ( bz * cx - bx * cz ) + az * ( bx * cy - by * cx );

	}

	return vol6 / 6.0;

}

function assertCleanGeometryBuffers( geometry, label = 'geometry' ) {

	assert.ok( geometry, `${ label } must exist` );
	const pos = geometry.attributes.position;
	assert.ok( pos && pos.count > 0, `${ label } must have vertices` );

	for ( let i = 0; i < pos.array.length; i ++ ) {

		assert.ok( Number.isFinite( pos.array[ i ] ), `${ label }.position[${ i }] must be finite` );

	}

	const norm = geometry.attributes.normal;
	assert.ok( norm && norm.count === pos.count, `${ label } must have vertex normals` );

	for ( let i = 0; i < norm.count; i ++ ) {

		const nx = norm.getX( i );
		const ny = norm.getY( i );
		const nz = norm.getZ( i );
		assert.ok( Number.isFinite( nx ) && Number.isFinite( ny ) && Number.isFinite( nz ), `${ label } normal ${ i } must be finite` );
		assertClose( Math.hypot( nx, ny, nz ), 1.0, 1e-3, `${ label } normal ${ i } unit length` );

	}

	const uv = geometry.attributes.uv;
	assert.ok( uv && uv.count === pos.count, `${ label } must have UVs` );

	for ( let i = 0; i < uv.array.length; i ++ ) {

		assert.ok( Number.isFinite( uv.array[ i ] ), `${ label }.uv[${ i }] must be finite` );

	}

	assert.ok( geometry.boundingBox, `${ label } must have boundingBox` );
	assert.ok( geometry.boundingSphere, `${ label } must have boundingSphere` );

}

/**
 * Computes minimum Euclidean surface-to-surface gap between two Box3 volumes (`0` when touching or overlapping).
 *
 * @param {Box3} a - First box.
 * @param {Box3} b - Second box.
 * @return {number} Separation distance (`>= 0`).
 */
function boxGapDistance( a, b ) {

	const dx = Math.max( 0, a.min.x - b.max.x, b.min.x - a.max.x );
	const dy = Math.max( 0, a.min.y - b.max.y, b.min.y - a.max.y );
	const dz = Math.max( 0, a.min.z - b.max.z, b.min.z - a.max.z );
	return Math.hypot( dx, dy, dz );

}

// ---------------------------------------------------------------------------
// 1. TopologyTools: analyzeMeshTopology
// ---------------------------------------------------------------------------

describe( 'TopologyTools: analyzeMeshTopology', () => {

	it( 'gives createQuadSphere an A+/A grade with 0 non-manifold edges, 0 winding issues, and max valence 4', () => {

		const sphere = createQuadSphere( 1.0, 4 );
		const report = analyzeMeshTopology( sphere );

		assert.equal( report.isWatertight, true );
		assert.equal( report.nonManifoldEdges, 0 );
		assert.equal( report.boundaryEdges, 0 );
		assert.equal( report.windingInconsistencies, 0 );
		assert.equal( report.degenerateTriangles, 0 );
		assert.equal( report.hasNormals, true );
		assert.equal( report.hasUVs, true );
		assert.ok( report.quadRatio >= 0.99, `expected quadRatio ~1.0, got ${ report.quadRatio }` );
		assert.equal( report.poles.valence3, 8, 'spherified cube has exactly 8 valence-3 cube corners' );
		assert.equal( report.poles.highValence, 0 );
		assert.equal( report.poles.maxValence, 4 );
		assert.ok( report.grade === 'A+' || report.grade === 'A', `expected grade A/A+, got ${ report.grade }` );
		assert.ok( report.score >= 95, `expected score >= 95, got ${ report.score }` );
		assert.equal( report.passed, true );
		assert.equal( report.issues.length, 0 );

		sphere.dispose();

	} );

	it( 'welds UV-split BoxGeometry vertices accurately and inspects Object3D hierarchies', () => {

		const box = new BoxGeometry( 1, 1, 1 );
		const repBox = analyzeMeshTopology( box );

		assert.equal( repBox.vertexCount, 24 );
		assert.equal( repBox.weldedVertexCount, 8 );
		assert.equal( repBox.isWatertight, true );
		assert.equal( repBox.estimatedQuadCount, 6 );
		assert.equal( repBox.quadRatio, 1 );
		assert.equal( repBox.passed, true );

		const group = new Group();
		const m1 = new Mesh( box, new MeshStandardMaterial() );
		m1.name = 'box_part';
		const sphere = createQuadSphere( 0.5, 3 );
		const m2 = new Mesh( sphere, new MeshStandardMaterial() );
		m2.name = 'sphere_part';
		group.add( m1, m2 );

		const repGroup = analyzeMeshTopology( group );
		assert.equal( repGroup.meshCount, 2 );
		assert.equal( repGroup.perMesh.length, 2 );
		assert.equal( repGroup.isWatertight, true );
		assert.equal( repGroup.nonManifoldEdges, 0 );
		assert.equal( repGroup.passed, true );

		box.dispose();
		sphere.dispose();
		m1.material.dispose();
		m2.material.dispose();

	} );

	it( 'detects high-valence poles on standard UV SphereGeometry', () => {

		const uvSphere = new SphereGeometry( 1, 24, 16 );
		const report = analyzeMeshTopology( uvSphere );

		assert.ok( report.poles.highValence >= 2, 'UV sphere must report north and south pinching poles' );
		assert.ok( report.poles.maxValence >= 12, `expected high pole valence, got ${ report.poles.maxValence }` );
		assert.ok( report.issues.some( ( i ) => i.code === 'HIGH_VALENCE_POLES' ) );

		uvSphere.dispose();

	} );

	it( 'catches degenerate sliver, flipped face, non-manifold T-junction, and open hole with exact issue codes', () => {

		// Build a deliberately broken cube:
		// - Missing 1 face (open hole -> boundary edges)
		// - 1 face flipped (-> winding inconsistency)
		// - 1 extra fin triangle attached to an existing manifold edge (-> non-manifold T-junction)
		// - 1 zero-area collinear sliver triangle (-> degenerate triangle)
		// - Missing normals and UVs
		const verts = [
			0, 0, 0, // 0
			1, 0, 0, // 1
			1, 1, 0, // 2
			0, 1, 0, // 3
			0, 0, 1, // 4
			1, 0, 1, // 5
			1, 1, 1, // 6
			0, 1, 1, // 7
			2, 0.5, 0.5, // 8 (fin apex for T-junction)
			0.5, 0, 0 // 9 (collinear with 0 and 1 for zero-area sliver)
		];

		const indices = [
			// Front (+Z): outward
			4, 5, 6, 4, 6, 7,
			// Back (-Z): intentionally FLIPPED one triangle (0, 2, 1 vs 0, 2, 3)
			0, 1, 2, 0, 3, 2,
			// Right (+X): outward
			1, 5, 6, 1, 6, 2,
			// Left (-X): outward
			4, 0, 3, 4, 3, 7,
			// Bottom (-Y): outward
			0, 1, 5, 0, 5, 4,
			// Top (+Y): OMITTED => open hole!
			// Non-manifold T-junction fin sharing edge (5, 6) which already belongs to Front & Right
			5, 6, 8,
			// Degenerate zero-area collinear sliver (0, 9, 1)
			0, 9, 1
		];

		const broken = new BufferGeometry();
		broken.setAttribute( 'position', new Float32BufferAttribute( verts, 3 ) );
		broken.setIndex( new Uint16BufferAttribute( indices, 1 ) );

		const report = analyzeMeshTopology( broken );
		const codes = new Set( report.issues.map( ( i ) => i.code ) );

		assert.equal( report.isWatertight, false );
		assert.ok( report.degenerateTriangles >= 1, 'must catch degenerate sliver' );
		assert.ok( report.nonManifoldEdges >= 1, 'must catch non-manifold T-junction' );
		assert.ok( report.windingInconsistencies >= 1, 'must catch flipped face winding' );
		assert.ok( report.boundaryEdges >= 1, 'must catch open hole boundary edges' );

		assert.ok( codes.has( 'DEGENERATE_TRIANGLES' ) );
		assert.ok( codes.has( 'NON_MANIFOLD_EDGES' ) );
		assert.ok( codes.has( 'INCONSISTENT_WINDING' ) );
		assert.ok( codes.has( 'OPEN_BOUNDARIES' ) );
		assert.ok( codes.has( 'MISSING_NORMALS' ) );
		assert.ok( codes.has( 'MISSING_UVS' ) );

		assert.equal( report.passed, false );
		assert.ok( report.score < 50, `expected low score < 50, got ${ report.score }` );
		assert.ok( report.suggestions.length >= 3 );

		broken.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 2. TopologyTools: generateCleanUVs & repairMeshTopology
// ---------------------------------------------------------------------------

describe( 'TopologyTools: generateCleanUVs & repairMeshTopology', () => {

	it( 'generates finite distortion-minimized UVs in box, cylindrical, and spherical modes', () => {

		const raw = createQuadSphere( 1.2, 3 );
		raw.deleteAttribute( 'uv' );
		assert.equal( raw.attributes.uv, undefined );

		const boxUV = generateCleanUVs( raw, { mode: 'box', scale: 1 } );
		assert.equal( raw.attributes.uv, undefined, 'default generateCleanUVs must be non-destructive' );
		assert.ok( boxUV.attributes.uv );

		for ( let i = 0; i < boxUV.attributes.uv.count; i ++ ) {

			const u = boxUV.attributes.uv.getX( i );
			const v = boxUV.attributes.uv.getY( i );
			assert.ok( u >= - 1e-5 && u <= 1.0001 && v >= - 1e-5 && v <= 1.0001 );

		}

		const cylUV = generateCleanUVs( raw, { mode: 'cylindrical', scale: 2 } );
		assert.ok( cylUV.attributes.uv );
		assert.ok( Math.max( ...cylUV.attributes.uv.array ) <= 2.0001 );

		const sphUV = generateCleanUVs( raw, { mode: 'spherical', inPlace: true } );
		assert.equal( sphUV, raw, 'inPlace: true should mutate and return same geometry' );
		assert.ok( raw.attributes.uv );

		raw.dispose();
		boxUV.dispose();
		cylUV.dispose();

	} );

	it( 'repairs inside-out unwelded box with flipped faces, degenerate slivers, and missing UVs', () => {

		// Start from a non-indexed BoxGeometry (36 duplicated vertices), invert ALL faces (inside-out),
		// flip 2 extra triangles to break consistency, strip normals & UVs, and append 2 degenerate slivers.
		const base = new BoxGeometry( 2, 1.5, 1 ).toNonIndexed();
		const srcPos = Array.from( base.attributes.position.array );
		base.dispose();

		// Invert entire box (swap vertex 1 & 2 of every triangle -> negative volume)
		for ( let t = 0; t < srcPos.length; t += 9 ) {

			for ( let c = 0; c < 3; c ++ ) {

				const tmp = srcPos[ t + 3 + c ];
				srcPos[ t + 3 + c ] = srcPos[ t + 6 + c ];
				srcPos[ t + 6 + c ] = tmp;

			}

		}

		// Flip triangles 2 and 5 back (keeping seed triangle 0 inward) so winding is inconsistent AND shell starts inside-out
		for ( const triIdx of [ 2, 5 ] ) {

			const off = triIdx * 9;

			for ( let c = 0; c < 3; c ++ ) {

				const tmp = srcPos[ off + 3 + c ];
				srcPos[ off + 3 + c ] = srcPos[ off + 6 + c ];
				srcPos[ off + 6 + c ] = tmp;

			}

		}

		// Append 2 zero-area degenerate slivers
		srcPos.push(
			0, 0, 0, 0.5, 0, 0, 1, 0, 0,
			- 1, 0, 0, - 1, 0, 0, 0, 1, 0
		);

		const messy = new BufferGeometry();
		messy.setAttribute( 'position', new Float32BufferAttribute( srcPos, 3 ) );

		const res = repairMeshTopology( messy, {
			weldTolerance: 1e-5,
			removeDegenerates: true,
			unifyWinding: true,
			creaseAngle: 45,
			generateUVs: 'if-missing'
		} );

		assert.equal( res.before.passed, false );
		assert.equal( res.before.hasUVs, false );
		assert.ok( res.before.degenerateTriangles >= 2 );
		assert.ok( res.before.windingInconsistencies > 0 );

		assert.ok( res.stats.weldedVertices > 20, 'should weld duplicated non-indexed vertices' );
		assert.equal( res.stats.removedDegenerates, 2 );
		assert.ok( res.stats.flippedFaces > 0 );
		assert.equal( res.stats.shellsFlipped, 1, 'should detect and flip inside-out closed shell outward' );

		assert.equal( res.after.isWatertight, true );
		assert.equal( res.after.nonManifoldEdges, 0 );
		assert.equal( res.after.degenerateTriangles, 0 );
		assert.equal( res.after.windingInconsistencies, 0 );
		assert.equal( res.after.hasNormals, true );
		assert.equal( res.after.hasUVs, true );
		assert.equal( res.after.passed, true );
		assert.ok( res.after.score > res.before.score + 30 );
		assert.ok( res.after.grade === 'A+' || res.after.grade === 'A' );

		const vol = computeSignedVolume( res.geometry );
		assertClose( vol, 3.0, 1e-3, 'repaired box should have positive outward volume 2 * 1.5 * 1 = 3.0' );
		assertCleanGeometryBuffers( res.geometry, 'repaired box' );

		messy.dispose();
		res.geometry.dispose();

	} );

	it( 'supports optional Taubin smoothing inside repairMeshTopology', () => {

		const sphere = createQuadSphere( 1.0, 4 );
		const pos = sphere.attributes.position;

		// Add deterministic spatial voxel-like jitter (same displacement on coincident cube-seam vertices)
		for ( let i = 0; i < pos.count; i ++ ) {

			const x = pos.getX( i );
			const y = pos.getY( i );
			const z = pos.getZ( i );
			const jitter = Math.sin( x * 13.0 + y * 17.0 + z * 19.0 ) * 0.03;
			pos.setXYZ( i, x * ( 1 + jitter ), y * ( 1 + jitter ), z * ( 1 + jitter ) );

		}

		const res = repairMeshTopology( sphere, { smoothIterations: 3, creaseAngle: 60 } );
		assert.equal( res.after.isWatertight, true );
		assert.equal( res.after.passed, true );
		assert.ok( computeSignedVolume( res.geometry ) > 3.5 );

		sphere.dispose();
		res.geometry.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 3. TopologyTools: All 6 All-Quad Clean Procedural Primitives
// ---------------------------------------------------------------------------

describe( 'TopologyTools: All-Quad Procedural Primitives', () => {

	it( 'createQuadSphere builds uniform watertight all-quad sphere with exact analytical radius', () => {

		const g = createQuadSphere( 1.5, 4 );
		assertCleanGeometryBuffers( g, 'createQuadSphere' );

		const pos = g.attributes.position;

		for ( let i = 0; i < pos.count; i ++ ) {

			assertClose( Math.hypot( pos.getX( i ), pos.getY( i ), pos.getZ( i ) ), 1.5, 1e-4, 'vertex radius' );

		}

		const rep = analyzeMeshTopology( g );
		assert.equal( rep.isWatertight, true );
		assert.equal( rep.nonManifoldEdges, 0 );
		assert.equal( rep.windingInconsistencies, 0 );
		assert.equal( rep.degenerateTriangles, 0 );
		assert.equal( rep.poles.highValence, 0 );
		assert.ok( rep.quadRatio >= 0.99 );
		assert.ok( computeSignedVolume( g ) > 13.0 );

		g.dispose();

	} );

	it( 'createQuadLoft builds watertight all-quad lofts (roundedRect/oval/circle/polygon + closed torus)', () => {

		const loft = createQuadLoft( [
			{ shape: 'roundedRect', width: 0.8, depth: 0.6, cornerRadius: 0.12, y: 0 },
			{ shape: 'oval', radiusX: 0.45, radiusZ: 0.35, y: 0.5, supportLoop: true },
			{ shape: 'circle', radius: 0.32, y: 1.0 }
		], { radialSegments: 16, capStart: true, capEnd: true, supportLoops: true } );

		assertCleanGeometryBuffers( loft, 'createQuadLoft' );
		const rep = analyzeMeshTopology( loft );
		assert.equal( rep.isWatertight, true );
		assert.equal( rep.nonManifoldEdges, 0 );
		assert.equal( rep.windingInconsistencies, 0 );
		assert.equal( rep.degenerateTriangles, 0 );
		assert.equal( rep.poles.highValence, 0 );
		assert.ok( rep.quadRatio >= 0.9, `expected high quadRatio, got ${ rep.quadRatio }` );
		assert.ok( computeSignedVolume( loft ) > 0 );
		assert.equal( rep.passed, true );

		// Closed toroidal loft
		const ringProfiles = [];
		const majorR = 0.6;
		const minorR = 0.15;
		const steps = 16;

		for ( let i = 0; i < steps; i ++ ) {

			const a = ( i / steps ) * Math.PI * 2;
			ringProfiles.push( {
				shape: 'circle',
				radius: minorR,
				rotation: [ Math.PI * 0.5, a, 0 ],
				position: [ Math.cos( a ) * majorR, 0, - Math.sin( a ) * majorR ]
			} );

		}

		const closedLoft = createQuadLoft( ringProfiles, { radialSegments: 12, closed: true, supportLoops: false } );
		assertCleanGeometryBuffers( closedLoft, 'closedQuadLoft' );
		const repClosed = analyzeMeshTopology( closedLoft );
		assert.equal( repClosed.isWatertight, true );
		assert.equal( repClosed.nonManifoldEdges, 0 );
		assert.equal( repClosed.windingInconsistencies, 0 );
		assert.ok( repClosed.quadRatio >= 0.95 );
		assert.ok( computeSignedVolume( closedLoft ) > 0 );

		loft.dispose();
		closedLoft.dispose();

	} );

	it( 'createQuadLathe builds pole-safe all-quad revolution surface with zero high-valence poles', () => {

		const vase = createQuadLathe( [
			[ 0, 0 ],
			[ 0.25, 0 ],
			[ 0.35, 0.25 ],
			[ 0.32, 0.55 ],
			[ 0.16, 0.78 ],
			[ 0.22, 0.95 ],
			[ 0, 1.0 ]
		], { radialSegments: 24, supportLoops: true } );

		assertCleanGeometryBuffers( vase, 'createQuadLathe' );
		const rep = analyzeMeshTopology( vase );

		assert.equal( rep.isWatertight, true );
		assert.equal( rep.nonManifoldEdges, 0 );
		assert.equal( rep.windingInconsistencies, 0 );
		assert.equal( rep.degenerateTriangles, 0 );
		assert.equal( rep.poles.highValence, 0, 'pole-safe Coons grid-fill caps must have zero high-valence poles' );
		assert.ok( rep.quadRatio >= 0.9, `expected high quadRatio, got ${ rep.quadRatio }` );
		assert.ok( computeSignedVolume( vase ) > 0 );
		assert.equal( rep.passed, true );

		vase.dispose();

	} );

	it( 'createQuadExtrude builds watertight beveled extrusions for roundedRect and concave polygons', () => {

		const plaque = createQuadExtrude(
			{ shape: 'roundedRect', width: 1.0, height: 0.6, cornerRadius: 0.12 },
			{ depth: 0.2, bevelThickness: 0.025, bevelSize: 0.025, bevelSegments: 2, center: true }
		);

		assertCleanGeometryBuffers( plaque, 'createQuadExtrude roundedRect' );
		const rep = analyzeMeshTopology( plaque );
		assert.equal( rep.isWatertight, true );
		assert.equal( rep.nonManifoldEdges, 0 );
		assert.equal( rep.windingInconsistencies, 0 );
		assert.equal( rep.degenerateTriangles, 0 );
		assert.ok( rep.quadRatio >= 0.85, `expected high quadRatio, got ${ rep.quadRatio }` );
		assert.ok( computeSignedVolume( plaque ) > 0 );
		assert.equal( rep.passed, true );
		assertClose( plaque.boundingBox.min.z, - 0.125, 1e-3 );
		assertClose( plaque.boundingBox.max.z, 0.125, 1e-3 );

		// Concave L-shape polygon fallback via ear-clipping
		const lShape = createQuadExtrude(
			[[ 0, 0 ], [ 1, 0 ], [ 1, 0.3 ], [ 0.3, 0.3 ], [ 0.3, 1 ], [ 0, 1 ]],
			{ depth: 0.25, bevelThickness: 0.015, bevelSize: 0.015, bevelSegments: 1 }
		);
		assertCleanGeometryBuffers( lShape, 'createQuadExtrude concave' );
		const repL = analyzeMeshTopology( lShape );
		assert.equal( repL.isWatertight, true );
		assert.equal( repL.nonManifoldEdges, 0 );
		assert.equal( repL.windingInconsistencies, 0 );
		assert.ok( computeSignedVolume( lShape ) > 0 );
		assert.equal( repL.passed, true );

		plaque.dispose();
		lShape.dispose();

	} );

	it( 'createQuadTube builds twist-free parallel-transport tapered and closed tubes', () => {

		// Tapered 3D S-curve passing through vertical & horizontal tangents
		const tapered = createQuadTube( [
			[ 0, 0, 0 ],
			[ 0, 0.4, 0.1 ],
			[ 0.3, 0.8, 0.2 ],
			[ 0.5, 0.8, 0.6 ]
		], {
			radius: ( t ) => 0.08 * ( 1.0 - 0.45 * t ),
			tubularSegments: 24,
			radialSegments: 12,
			capStart: true,
			capEnd: true
		} );

		assertCleanGeometryBuffers( tapered, 'createQuadTube tapered' );
		const rep = analyzeMeshTopology( tapered );
		assert.equal( rep.isWatertight, true );
		assert.equal( rep.nonManifoldEdges, 0 );
		assert.equal( rep.windingInconsistencies, 0 );
		assert.equal( rep.degenerateTriangles, 0 );
		assert.equal( rep.poles.highValence, 0 );
		assert.ok( rep.quadRatio >= 0.9, `expected high quadRatio, got ${ rep.quadRatio }` );
		assert.ok( computeSignedVolume( tapered ) > 0 );
		assert.equal( rep.passed, true );

		// Closed CatmullRomCurve3 loop
		const curve = new CatmullRomCurve3( [
			new Vector3( 0.5, 0, 0 ),
			new Vector3( 0, 0.2, 0.5 ),
			new Vector3( - 0.5, 0, 0 ),
			new Vector3( 0, - 0.2, - 0.5 )
		], true );

		const closedTube = createQuadTube( curve, {
			radius: 0.07,
			tubularSegments: 32,
			radialSegments: 12,
			closed: true
		} );

		assertCleanGeometryBuffers( closedTube, 'createQuadTube closed' );
		const repClosed = analyzeMeshTopology( closedTube );
		assert.equal( repClosed.isWatertight, true );
		assert.equal( repClosed.nonManifoldEdges, 0 );
		assert.equal( repClosed.windingInconsistencies, 0 );
		assert.equal( repClosed.poles.maxValence, 4 );
		assert.ok( repClosed.quadRatio >= 0.98 );
		assert.ok( computeSignedVolume( closedTube ) > 0 );

		tapered.dispose();
		closedTube.dispose();

	} );

	it( 'mirrorSymmetryMesh clips across symmetry plane, welds seam, and preserves outward winding', () => {

		// Half box on +X side spanning [0, 1] x [-0.5, 0.5] x [-0.5, 0.5]
		const halfBox = new BoxGeometry( 1, 1, 1 );
		halfBox.translate( 0.5, 0, 0 );

		const mirroredX = mirrorSymmetryMesh( halfBox, { axis: 'x', clipCenter: true } );
		assertCleanGeometryBuffers( mirroredX, 'mirrorSymmetryMesh X' );

		const rep = analyzeMeshTopology( mirroredX );
		assert.equal( rep.isWatertight, true );
		assert.equal( rep.nonManifoldEdges, 0 );
		assert.equal( rep.windingInconsistencies, 0 );
		assert.equal( rep.degenerateTriangles, 0 );
		assert.equal( rep.passed, true );
		assertClose( mirroredX.boundingBox.min.x, - 1.0, 1e-4 );
		assertClose( mirroredX.boundingBox.max.x, 1.0, 1e-4 );
		assertClose( computeSignedVolume( mirroredX ), 2.0, 1e-3, 'mirrored box volume must be 2.0' );

		// Sphere straddling X = 0 plane (tests Sutherland-Hodgman plane clipping; even subdiv=4 puts exact vertex on equator)
		const straddle = createQuadSphere( 0.6, 4 );
		straddle.translate( 0.2, 0, 0 );
		const mirroredStraddle = mirrorSymmetryMesh( straddle, { axis: 'x', clipCenter: true } );
		assertCleanGeometryBuffers( mirroredStraddle, 'mirrorSymmetryMesh straddle' );
		const repS = analyzeMeshTopology( mirroredStraddle );
		assert.equal( repS.isWatertight, true );
		assert.equal( repS.nonManifoldEdges, 0 );
		assert.equal( repS.windingInconsistencies, 0 );
		assert.ok( computeSignedVolume( mirroredStraddle ) > 0 );
		assertClose( mirroredStraddle.boundingBox.min.x, - 0.8, 1e-3 );
		assertClose( mirroredStraddle.boundingBox.max.x, 0.8, 1e-3 );

		halfBox.dispose();
		mirroredX.dispose();
		straddle.dispose();
		mirroredStraddle.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 4. AgentAssetBuilder: buildStudioAsset & STUDIO_ASSET_TEMPLATES
// ---------------------------------------------------------------------------

describe( 'AgentAssetBuilder: buildStudioAsset & STUDIO_ASSET_TEMPLATES', () => {

	it( 'compiles all 5 STUDIO_ASSET_TEMPLATES grounded at Y=0 with zero floating gaps and passing topology audits', () => {

		const templateNames = [
			'STUDIO_MICROPHONE',
			'DESIGNER_ARMCHAIR',
			'CINEMA_CAMERA_PROP',
			'ROBOT_MASCOT',
			'CERAMIC_VASE_SET'
		];

		assert.ok( Object.isFrozen( STUDIO_ASSET_TEMPLATES ) );

		for ( const key of templateNames ) {

			const blueprint = STUDIO_ASSET_TEMPLATES[ key ];
			assert.ok( blueprint, `template ${ key } must exist` );

			const asset = buildStudioAsset( blueprint );
			assert.ok( asset.root.isGroup === true );
			assert.ok( asset.parts.size >= blueprint.parts.length );
			assert.ok( asset.materials.size > 0 );

			// Flush grounding at Y = 0
			assertClose( asset.bounds.min.y, 0.0, 1e-4, `${ key } must sit flush on Y=0` );
			assert.ok( asset.bounds.max.y > 0.1, `${ key } must have positive height` );

			// Topology audit passes with zero non-manifold parts
			assert.ok( asset.topologyReport, `${ key } must include topologyReport` );
			assert.equal( asset.topologyReport.nonManifoldParts, 0, `${ key } must have 0 non-manifold parts` );
			assert.equal( asset.topologyReport.passed, true, `${ key } topology audit failed (score=${ asset.topologyReport.overallScore })` );
			assert.ok( asset.topologyReport.overallScore >= 85, `${ key } expected score >= 85, got ${ asset.topologyReport.overallScore }` );
			assert.ok( asset.topologyReport.totalTriangles > 100 );

			// Verify zero floating gaps for every anchored part
			asset.root.updateMatrixWorld( true );

			for ( const partSpec of blueprint.parts ) {

				if ( ! partSpec.attachTo ) continue;
				const targetId = partSpec.attachTo.split( '.' )[ 0 ];
				const childMesh = asset.parts.get( partSpec.id );
				const parentMesh = asset.parts.get( targetId );
				assert.ok( childMesh && parentMesh );

				const childBox = new Box3().setFromObject( childMesh );
				const parentBox = new Box3().setFromObject( parentMesh );
				const gap = boxGapDistance( childBox, parentBox );
				assert.ok( gap <= 1e-3, `${ key }.${ partSpec.id } attached to ${ targetId } has floating gap ${ gap }` );

			}

			// Verify clean idempotent dispose
			asset.dispose();
			asset.dispose();
			assert.equal( asset.root.userData.disposed, true );

		}

	} );

	it( 'supports semantic anchoring, mirror symmetry, modifiers, PBR clamping, and targetHeight normalization', () => {

		const asset = buildStudioAsset( {
			name: 'CustomTestProp',
			materials: {
				tooGlossyWhite: { color: 0xffffff, roughness: 0.01, metalness: 0.0 }
			},
			parts: [
				{
					id: 'pedestal',
					type: 'beveledBox',
					params: { width: 0.8, height: 0.2, depth: 0.8, bevel: 0.02, segments: 2 },
					material: 'tooGlossyWhite'
				},
				{
					id: 'orb',
					type: 'quadSphere',
					params: { radius: 0.22, subdivisions: 3 },
					modifiers: [
						{ type: 'subdivide', levels: 1, scheme: 'loop' },
						{ type: 'smooth', iterations: 1 }
					],
					attachTo: 'pedestal.top',
					material: { color: 0x336699, roughness: 0.02, clearcoat: 0.4 }
				},
				{
					id: 'fin',
					type: 'beveledBox',
					params: { width: 0.08, height: 0.25, depth: 0.12, bevel: 0.01, segments: 2 },
					rotationDeg: [ 0, 0, 12 ],
					attachTo: 'pedestal.topLeft',
					align: 'bottomLeft',
					mirror: 'x',
					material: 'tooGlossyWhite'
				}
			],
			normalize: { targetHeight: 2.0, groundToY: 0, centerXZ: true }
		} );

		// Normalized height = 2.0 grounded at Y = 0
		assertClose( asset.bounds.min.y, 0.0, 1e-4 );
		assertClose( asset.bounds.max.y, 2.0, 1e-4 );

		// Mirrored part created with symmetric X bounds and positive outward volume
		assert.ok( asset.parts.has( 'fin' ) );
		assert.ok( asset.parts.has( 'fin_mirror' ) );
		const finBox = new Box3().setFromObject( asset.parts.get( 'fin' ) );
		const finMirrorBox = new Box3().setFromObject( asset.parts.get( 'fin_mirror' ) );
		assertClose( finBox.min.x, - finMirrorBox.max.x, 1e-3 );
		assertClose( finBox.max.x, - finMirrorBox.min.x, 1e-3 );
		assert.ok( computeSignedVolume( asset.parts.get( 'fin_mirror' ).geometry ) > 0, 'mirrored part must preserve outward winding' );

		// Anchored orb touches pedestal top with zero gap
		const pedBox = new Box3().setFromObject( asset.parts.get( 'pedestal' ) );
		const orbBox = new Box3().setFromObject( asset.parts.get( 'orb' ) );
		assertClose( orbBox.min.y, pedBox.max.y, 1e-3 );

		// Studio PBR clamping verified
		const mat = asset.materials.get( 'tooGlossyWhite' );
		assert.ok( mat.roughness >= 0.08, `expected roughness >= 0.08, got ${ mat.roughness }` );
		assert.ok( mat.color.r <= 0.861 && mat.color.g <= 0.861 && mat.color.b <= 0.861, 'dielectric white must be clamped <= 0.86' );

		const orbMat = asset.materials.get( 'orb_mat' );
		assert.equal( orbMat.isMeshPhysicalMaterial, true );
		assert.ok( orbMat.roughness >= 0.08 );

		assert.equal( asset.topologyReport.passed, true );
		assert.equal( asset.topologyReport.nonManifoldParts, 0 );

		asset.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 5. AgentAssetBuilder: prepareAI3DAsset
// ---------------------------------------------------------------------------

describe( 'AgentAssetBuilder: prepareAI3DAsset', () => {

	it( 'repairs a messy synthetic AI Marching-Cubes mesh into a clean grounded studio asset', () => {

		// Synthesize a raw AI-mesh export: unwelded non-indexed vertices, inverted winding,
		// inconsistent flipped triangles, zero-area slivers, missing UVs, floating at Y = +4,
		// with mirror-glossy roughness = 0.01.
		const src = createQuadSphere( 0.65, 3 ).toNonIndexed();
		const posArr = Array.from( src.attributes.position.array );
		src.dispose();

		// Flip every triangle inside-out, then flip a subset back so winding is inconsistent
		for ( let i = 0; i < posArr.length; i += 9 ) {

			if ( ( ( i / 9 ) % 7 ) !== 0 ) {

				for ( let c = 0; c < 3; c ++ ) {

					const tmp = posArr[ i + 3 + c ];
					posArr[ i + 3 + c ] = posArr[ i + 6 + c ];
					posArr[ i + 6 + c ] = tmp;

				}

			}

		}

		// Inject 3 zero-area degenerate slivers
		posArr.push(
			0, 0, 0, 0.2, 0, 0, 0.4, 0, 0,
			0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.3, 0.2, 0.1,
			- 0.2, 0, 0, 0, 0, 0, 0.2, 0, 0
		);

		const rawGeom = new BufferGeometry();
		rawGeom.setAttribute( 'position', new Float32BufferAttribute( posArr, 3 ) );

		const rawMat = new MeshStandardMaterial( { name: 'ai_clay_sculpt', color: 0xb8a692, roughness: 0.01, metalness: 0.0 } );
		const rawMesh = new Mesh( rawGeom, rawMat );
		rawMesh.name = 'tripo_mesh_0';
		rawMesh.position.set( 3.0, 4.5, - 2.0 );

		const group = new Group();
		group.add( rawMesh );

		const prepared = prepareAI3DAsset( group, {
			targetHeight: 1.4,
			groundToY: 0,
			centerXZ: true,
			smoothIterations: 2,
			creaseAngle: 50,
			minRoughness: 0.14
		} );

		// Topology significantly improved
		assert.equal( prepared.topologyBefore.passed, false );
		assert.ok( prepared.topologyBefore.degenerateTriangles >= 3 );
		assert.ok( prepared.topologyBefore.windingInconsistencies > 0 );
		assert.equal( prepared.topologyBefore.hasUVs, false );

		assert.equal( prepared.topologyAfter.passed, true );
		assert.equal( prepared.topologyAfter.isWatertight, true );
		assert.equal( prepared.topologyAfter.nonManifoldEdges, 0 );
		assert.equal( prepared.topologyAfter.degenerateTriangles, 0 );
		assert.equal( prepared.topologyAfter.windingInconsistencies, 0 );
		assert.equal( prepared.topologyAfter.hasNormals, true );
		assert.equal( prepared.topologyAfter.hasUVs, true );
		assert.ok( prepared.topologyAfter.score > prepared.topologyBefore.score + 30 );
		assert.ok( computeSignedVolume( rawMesh.geometry ) > 0, 'repaired mesh must have positive outward volume' );

		// Grounded to Y = 0 and scaled to targetHeight = 1.4, centered on XZ
		assertClose( prepared.bounds.finalBounds.min.y, 0.0, 1e-4 );
		assertClose( prepared.bounds.height, 1.4, 1e-3 );
		const center = new Vector3();
		prepared.bounds.finalBounds.getCenter( center );
		assertClose( center.x, 0.0, 1e-3 );
		assertClose( center.z, 0.0, 1e-3 );

		// Material roughness sanitized
		assert.ok( prepared.materialReport.roughnessClampedCount >= 1 );
		assertClose( rawMat.roughness, 0.14, 1e-5 );
		assert.equal( rawMesh.castShadow, true );
		assert.equal( rawMesh.receiveShadow, true );

		rawGeom.dispose();
		prepared.dispose();

	} );

	it( 'accepts a raw BufferGeometry directly and wraps it in a studio Group', () => {

		const raw = new BoxGeometry( 0.5, 0.5, 0.5 );
		raw.deleteAttribute( 'uv' );
		raw.translate( 0, 2, 0 );

		const res = prepareAI3DAsset( raw, { targetHeight: 1.0 } );
		assert.equal( res.root.isGroup, true );
		assert.equal( res.topologyAfter.passed, true );
		assert.equal( res.topologyAfter.hasUVs, true );
		assertClose( res.bounds.finalBounds.min.y, 0.0, 1e-4 );
		assertClose( res.bounds.height, 1.0, 1e-3 );

		raw.dispose();
		res.dispose();

	} );

} );
