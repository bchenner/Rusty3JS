import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BoxGeometry,
	CylinderGeometry,
	IcosahedronGeometry,
	Mesh,
	MeshStandardMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	SphereGeometry,
	Vector3
} from 'three';

import {
	ModifierStack,
	bevelMesh,
	createBeveledBoxGeometry,
	displaceMesh,
	getModelingWasmBridge,
	setModelingWasmBridge,
	smoothMesh,
	solidifyMesh,
	subdivideMesh
} from '../../examples/jsm/scene/GeometryModifiers.js';

import {
	GREASE_PENCIL_BRUSHES,
	GreasePencil3D,
	GreasePencilStroke
} from '../../examples/jsm/scene/GreasePencil3D.js';

function assertClose( actual, expected, eps = 1e-4, msg = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ msg ? msg + ': ' : '' }expected ${ expected } (±${ eps }), got ${ actual }`
	);

}

function assertValidGeometry( geometry, label = 'geometry' ) {

	assert.ok( geometry, `${ label } must exist` );
	const pos = geometry.attributes.position;
	assert.ok( pos && pos.count > 0, `${ label } must have vertices` );

	for ( let i = 0; i < pos.array.length; i ++ ) {

		assert.ok( Number.isFinite( pos.array[ i ] ), `${ label }.position[${ i }] must be finite` );

	}

	const norm = geometry.attributes.normal;
	assert.ok( norm && norm.count === pos.count, `${ label } must have matching vertex normals` );

	for ( let i = 0; i < norm.count; i ++ ) {

		const nx = norm.getX( i );
		const ny = norm.getY( i );
		const nz = norm.getZ( i );
		assert.ok( Number.isFinite( nx ) && Number.isFinite( ny ) && Number.isFinite( nz ), `${ label } normal ${ i } must be finite` );
		const len = Math.hypot( nx, ny, nz );
		assertClose( len, 1.0, 1e-3, `${ label } normal ${ i } length` );

	}

	if ( geometry.index ) {

		const idx = geometry.index.array;
		assert.equal( idx.length % 3, 0, `${ label } index length must be a multiple of 3` );

		for ( let i = 0; i < idx.length; i ++ ) {

			assert.ok( idx[ i ] >= 0 && idx[ i ] < pos.count, `${ label } index[${ i }] out of bounds` );

		}

	}

	assert.ok( geometry.boundingBox, `${ label } must compute boundingBox` );
	assert.ok( geometry.boundingSphere, `${ label } must compute boundingSphere` );
	assert.ok( Number.isFinite( geometry.boundingSphere.radius ), `${ label } boundingSphere radius must be finite` );

}

function getTriangleCount( geometry ) {

	if ( geometry.index ) return geometry.index.count / 3;
	return geometry.attributes.position.count / 3;

}

function computeSignedVolume( geometry ) {

	const pos = geometry.attributes.position;
	const idx = geometry.index;
	const triCount = getTriangleCount( geometry );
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

		const crossX = by * cz - bz * cy;
		const crossY = bz * cx - bx * cz;
		const crossZ = bx * cy - by * cx;
		vol6 += ax * crossX + ay * crossY + az * crossZ;

	}

	return vol6 / 6.0;

}

function countOpenBoundaryEdges( geometry ) {

	const idx = geometry.index;
	const triCount = getTriangleCount( geometry );
	const edgeCounts = new Map();

	// Both sides of a texture seam have vertices at the same place
	const pos = geometry.attributes.position;
	const places = new Map();
	const place = ( i ) => {

		const key = `${ pos.getX( i ) }_${ pos.getY( i ) }_${ pos.getZ( i ) }`;
		if ( ! places.has( key ) ) places.set( key, places.size );
		return places.get( key );

	};

	for ( let t = 0; t < triCount; t ++ ) {

		const b = t * 3;
		const v = [
			place( idx ? idx.getX( b ) : b ),
			place( idx ? idx.getX( b + 1 ) : b + 1 ),
			place( idx ? idx.getX( b + 2 ) : b + 2 )
		];

		for ( let k = 0; k < 3; k ++ ) {

			const a = v[ k ];
			const c = v[ ( k + 1 ) % 3 ];
			const key = a < c ? `${ a }_${ c }` : `${ c }_${ a }`;
			edgeCounts.set( key, ( edgeCounts.get( key ) || 0 ) + 1 );

		}

	}

	let open = 0;

	for ( const cnt of edgeCounts.values() ) {

		if ( cnt !== 2 ) open ++;

	}

	return open;

}

function getStrokeSegmentWidth( stroke, sampleIdx ) {

	const pos = stroke.geometry.attributes.position.array;
	const l = sampleIdx * 6;
	const r = l + 3;
	return Math.hypot(
		pos[ r ] - pos[ l ],
		pos[ r + 1 ] - pos[ l + 1 ],
		pos[ r + 2 ] - pos[ l + 2 ]
	);

}

// ---------------------------------------------------------------------------
// 1. subdivideMesh (Loop & Catmull-Clark)
// ---------------------------------------------------------------------------

describe( 'GeometryModifiers: subdivideMesh', () => {

	it( 'performs exact Loop subdivision with 4^levels triangle multiplication, smooth curvature, and valid unit normals', () => {

		const box = new BoxGeometry( 2, 2, 2 );
		const baseTris = getTriangleCount( box ); // 12

		for ( const levels of [ 1, 2, 3 ] ) {

			const sub = subdivideMesh( box, { levels, algorithm: 'loop' } );
			assertValidGeometry( sub, `loop_box_L${ levels }` );
			assert.equal( getTriangleCount( sub ), baseTris * Math.pow( 4, levels ) );
			assert.equal( countOpenBoundaryEdges( sub ), 0, 'Subdivided closed box must remain watertight' );

			// Smoothness: original cube corners at radius sqrt(3) ~ 1.732 pull inward toward organic sphere
			const pos = sub.attributes.position;
			let maxR = 0;
			let minR = Infinity;

			for ( let i = 0; i < pos.count; i ++ ) {

				const r = Math.hypot( pos.getX( i ), pos.getY( i ), pos.getZ( i ) );
				if ( r > maxR ) maxR = r;
				if ( r < minR ) minR = r;

			}

			assert.ok( maxR < 1.5, `Loop subdivision L${ levels } should round cube corners inward (got maxR=${ maxR })` );
			assert.ok( minR > 0.7, `Loop subdivision L${ levels } should preserve volume radius (got minR=${ minR })` );
			assert.ok( computeSignedVolume( sub ) > 2.5, 'Subdivided cube must retain positive outward volume' );
			sub.dispose();

		}

		box.dispose();

	} );

	it( 'preserves open boundary edges cleanly during Loop subdivision of an open PlaneGeometry', () => {

		const plane = new PlaneGeometry( 2, 2, 2, 2 );
		const sub = subdivideMesh( plane, { levels: 2, algorithm: 'loop' } );
		assertValidGeometry( sub, 'loop_plane_L2' );
		assert.equal( getTriangleCount( sub ), getTriangleCount( plane ) * 16 );

		// Plane remains in z = 0 and retains outer boundary extents cleanly
		assertClose( sub.boundingBox.min.z, 0, 1e-5 );
		assertClose( sub.boundingBox.max.z, 0, 1e-5 );
		assert.ok( sub.boundingBox.max.x > 0.9, 'Open boundary should not collapse' );
		assert.ok( sub.boundingBox.min.x < - 0.9, 'Open boundary should not collapse' );

		sub.dispose();
		plane.dispose();

	} );

	it( 'supports quad-aware Catmull-Clark on BoxGeometry and falls back cleanly to Loop on pure triangle meshes', () => {

		const box = new BoxGeometry( 2, 2, 2 );
		const cc = subdivideMesh( box, { levels: 2, algorithm: 'catmull-clark' } );
		assertValidGeometry( cc, 'cc_box_L2' );
		assert.equal( getTriangleCount( cc ), 12 * 16 );
		assert.equal( countOpenBoundaryEdges( cc ), 0, 'Catmull-Clark box must stay watertight' );
		assert.ok( computeSignedVolume( cc ) > 2.5, 'Catmull-Clark box must have positive outward volume' );

		// Verify symmetric rounding on all 3 axes
		assertClose( cc.boundingBox.max.x, cc.boundingBox.max.y, 1e-4 );
		assertClose( cc.boundingBox.max.y, cc.boundingBox.max.z, 1e-4 );

		// Icosahedron has zero coplanar adjacent faces -> clean fallback to Loop
		const ico = new IcosahedronGeometry( 1, 0 );
		const fallback = subdivideMesh( ico, { levels: 2, algorithm: 'catmull-clark' } );
		assertValidGeometry( fallback, 'cc_fallback_ico_L2' );
		assert.equal( getTriangleCount( fallback ), getTriangleCount( ico ) * 16 );
		assert.equal( countOpenBoundaryEdges( fallback ), 0 );

		cc.dispose();
		fallback.dispose();
		box.dispose();
		ico.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 2. bevelMesh & createBeveledBoxGeometry
// ---------------------------------------------------------------------------

describe( 'GeometryModifiers: bevelMesh & createBeveledBoxGeometry', () => {

	it( 'bevels box edges with crisp multi-segment strips, angled corner normals, and bounded extents', () => {

		const box = new BoxGeometry( 2, 2, 2 );
		box.computeBoundingBox();

		for ( const segments of [ 1, 2, 3 ] ) {

			const bev = bevelMesh( box, { width: 0.15, segments, angleThreshold: 30, clampOverlap: true } );
			assertValidGeometry( bev, `bevel_box_s${ segments }` );

			assert.ok( bev.attributes.position.count > 8, 'Bevel should increase vertex count' );
			assert.ok( getTriangleCount( bev ) > 12, 'Bevel should increase triangle count' );
			assert.equal( countOpenBoundaryEdges( bev ), 0, `Beveled box (segments=${ segments }) must be watertight` );

			// Stays strictly within original bounding box [-1, 1]^3
			assert.ok( bev.boundingBox.min.x >= - 1.0 - 1e-4 );
			assert.ok( bev.boundingBox.min.y >= - 1.0 - 1e-4 );
			assert.ok( bev.boundingBox.min.z >= - 1.0 - 1e-4 );
			assert.ok( bev.boundingBox.max.x <= 1.0 + 1e-4 );
			assert.ok( bev.boundingBox.max.y <= 1.0 + 1e-4 );
			assert.ok( bev.boundingBox.max.z <= 1.0 + 1e-4 );

			// Positive outward volume slightly less than full cube volume (8.0)
			const vol = computeSignedVolume( bev );
			assert.ok( vol > 6.5 && vol < 8.0, `Expected beveled cube volume in (6.5, 8.0), got ${ vol }` );

			// Verify presence of angled beveled edge/corner vertex normals and 45-deg/corner face normals
			const norm = bev.attributes.normal;
			const maxCompLimit = segments === 1 ? 0.995 : 0.85;
			let angledNormals = 0;

			for ( let i = 0; i < norm.count; i ++ ) {

				const ax = Math.abs( norm.getX( i ) );
				const ay = Math.abs( norm.getY( i ) );
				const az = Math.abs( norm.getZ( i ) );
				const maxComp = Math.max( ax, ay, az );
				if ( maxComp < maxCompLimit ) angledNormals ++;

			}

			assert.ok( angledNormals >= 8, `Expected beveled corner/edge vertex normals (segments=${ segments }), found ${ angledNormals }` );

			// Also verify beveled face normals are strictly non-axis-aligned
			const bPos = bev.attributes.position;
			const bIdx = bev.index;
			let angledFaces = 0;

			for ( let t = 0; t < getTriangleCount( bev ); t ++ ) {

				const ia = bIdx.getX( t * 3 );
				const ib = bIdx.getX( t * 3 + 1 );
				const ic = bIdx.getX( t * 3 + 2 );
				const abx = bPos.getX( ib ) - bPos.getX( ia );
				const aby = bPos.getY( ib ) - bPos.getY( ia );
				const abz = bPos.getZ( ib ) - bPos.getZ( ia );
				const acx = bPos.getX( ic ) - bPos.getX( ia );
				const acy = bPos.getY( ic ) - bPos.getY( ia );
				const acz = bPos.getZ( ic ) - bPos.getZ( ia );
				const fnx = aby * acz - abz * acy;
				const fny = abz * acx - abx * acz;
				const fnz = abx * acy - aby * acx;
				const fl = Math.hypot( fnx, fny, fnz );
				if ( fl > 1e-8 && Math.max( Math.abs( fnx ), Math.abs( fny ), Math.abs( fnz ) ) / fl < 0.88 ) {

					angledFaces ++;

				}

			}

			assert.ok( angledFaces >= 32, `Expected beveled strip & corner faces (segments=${ segments }), found ${ angledFaces }` );
			bev.dispose();

		}

		// High angleThreshold (> 90 deg) leaves 90-degree box edges unbeveled
		const untouched = bevelMesh( box, { width: 0.15, segments: 2, angleThreshold: 100 } );
		assert.equal( getTriangleCount( untouched ), 12 );
		untouched.dispose();
		box.dispose();

	} );

	it( 'bevels CylinderGeometry hard cap rims cleanly while keeping curved wall intact', () => {

		const cyl = new CylinderGeometry( 1, 1, 2, 16 );
		const bev = bevelMesh( cyl, { width: 0.08, segments: 2, angleThreshold: 35 } );
		assertValidGeometry( bev, 'bevel_cylinder' );
		assert.ok( getTriangleCount( bev ) > getTriangleCount( cyl ) );
		assert.equal( countOpenBoundaryEdges( bev ), 0, 'Beveled cylinder must stay watertight' );
		assert.ok( bev.boundingBox.max.y <= 1.0 + 1e-4 && bev.boundingBox.min.y >= - 1.0 - 1e-4 );
		bev.dispose();
		cyl.dispose();

	} );

	it( 'generates an analytical beveled box via createBeveledBoxGeometry with exact dimensions and UVs', () => {

		const g = createBeveledBoxGeometry( 2.4, 1.2, 0.8, { bevel: 0.1, segments: 3 } );
		assertValidGeometry( g, 'parametric_beveled_box' );
		assert.ok( g.attributes.uv && g.attributes.uv.count === g.attributes.position.count );

		assertClose( g.boundingBox.min.x, - 1.2, 1e-4 );
		assertClose( g.boundingBox.max.x, 1.2, 1e-4 );
		assertClose( g.boundingBox.min.y, - 0.6, 1e-4 );
		assertClose( g.boundingBox.max.y, 0.6, 1e-4 );
		assertClose( g.boundingBox.min.z, - 0.4, 1e-4 );
		assertClose( g.boundingBox.max.z, 0.4, 1e-4 );

		const vol = computeSignedVolume( g );
		assert.ok( vol > 1.8 && vol < 2.4 * 1.2 * 0.8, `Unexpected beveled box volume: ${ vol }` );
		g.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 3. smoothMesh (Taubin non-shrinking fairing)
// ---------------------------------------------------------------------------

describe( 'GeometryModifiers: smoothMesh (Taubin fairing)', () => {

	it( 'preserves mesh volume within < 3% while smoothing high-frequency noise, unlike shrinking Laplacian', () => {

		const base = new IcosahedronGeometry( 1.0, 2 );
		// Add deterministic high-frequency radial bumps
		const noisy = displaceMesh( base, { strength: 0.14, frequency: 4.5, octaves: 2, seed: 77 } );
		const baseVol = computeSignedVolume( noisy );

		const radialStd = ( geom ) => {

			const p = geom.attributes.position;
			let sum = 0;

			for ( let i = 0; i < p.count; i ++ ) sum += Math.hypot( p.getX( i ), p.getY( i ), p.getZ( i ) );
			const mean = sum / p.count;
			let v = 0;

			for ( let i = 0; i < p.count; i ++ ) {

				const d = Math.hypot( p.getX( i ), p.getY( i ), p.getZ( i ) ) - mean;
				v += d * d;

			}

			return Math.sqrt( v / p.count );

		};

		const noisyStd = radialStd( noisy );

		// Taubin (lambda = 0.5, mu = -0.53)
		const taubin = smoothMesh( noisy, { iterations: 12, lambda: 0.5, mu: - 0.53 } );
		assertValidGeometry( taubin, 'taubin_smooth' );
		const taubinVol = computeSignedVolume( taubin );
		const taubinVolDrift = Math.abs( taubinVol - baseVol ) / Math.abs( baseVol );
		const taubinStd = radialStd( taubin );

		// Pure shrinking Laplacian (mu = 0)
		const laplacian = smoothMesh( noisy, { iterations: 12, lambda: 0.5, mu: 0.0 } );
		const lapVol = computeSignedVolume( laplacian );
		const lapShrink = ( baseVol - lapVol ) / baseVol;

		assert.ok( taubinStd < noisyStd * 0.65, `Taubin must smooth surface roughness (${ taubinStd } vs ${ noisyStd })` );
		assert.ok( taubinVolDrift < 0.03, `Taubin volume drift must be < 3%, got ${ ( taubinVolDrift * 100 ).toFixed( 2 ) }%` );
		assert.ok( lapShrink > 0.15, `Plain Laplacian should shrink substantially for contrast, got ${ ( lapShrink * 100 ).toFixed( 2 ) }%` );

		taubin.dispose();
		laplacian.dispose();
		noisy.dispose();
		base.dispose();

	} );

	it( 'pins open boundary vertices when preserveBoundary is true', () => {

		const plane = new PlaneGeometry( 2, 2, 4, 4 );
		const pos = plane.attributes.position;
		// Raise center vertex into a sharp spike
		for ( let i = 0; i < pos.count; i ++ ) {

			if ( Math.abs( pos.getX( i ) ) < 1e-4 && Math.abs( pos.getY( i ) ) < 1e-4 ) {

				pos.setZ( i, 1.0 );

			}

		}

		const smoothed = smoothMesh( plane, { iterations: 6, lambda: 0.5, mu: - 0.53, preserveBoundary: true } );
		assertValidGeometry( smoothed, 'taubin_open_plane' );
		assertClose( smoothed.boundingBox.min.x, - 1.0, 1e-5 );
		assertClose( smoothed.boundingBox.max.x, 1.0, 1e-5 );
		assert.ok( smoothed.boundingBox.max.z < 0.75, 'Interior spike should smooth down' );

		smoothed.dispose();
		plane.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 4. solidifyMesh
// ---------------------------------------------------------------------------

describe( 'GeometryModifiers: solidifyMesh', () => {

	it( 'extrudes an open shell into a watertight double-sided solid with rim quads and exact thickness', () => {

		const plane = new PlaneGeometry( 2, 3, 2, 2 );
		const solid = solidifyMesh( plane, { thickness: 0.1, offset: 0, rim: true } );
		assertValidGeometry( solid, 'solidified_plane' );

		// Watertight: zero open boundary edges!
		assert.equal( countOpenBoundaryEdges( solid ), 0, 'Solidified plane with rim must be watertight' );
		assertClose( solid.boundingBox.min.z, - 0.05, 1e-4 );
		assertClose( solid.boundingBox.max.z, 0.05, 1e-4 );

		// Exact solid volume = 2 * 3 * 0.1 = 0.6
		assertClose( computeSignedVolume( solid ), 0.6, 1e-3, 'Solidified slab volume' );

		// Offset = +1 shifts outward [0, +0.1], offset = -1 shifts inward [-0.1, 0]
		const outSolid = solidifyMesh( plane, { thickness: 0.1, offset: 1, rim: true } );
		assertClose( outSolid.boundingBox.min.z, 0.0, 1e-4 );
		assertClose( outSolid.boundingBox.max.z, 0.1, 1e-4 );

		const inSolid = solidifyMesh( plane, { thickness: 0.1, offset: - 1, rim: true } );
		assertClose( inSolid.boundingBox.min.z, - 0.1, 1e-4 );
		assertClose( inSolid.boundingBox.max.z, 0.0, 1e-4 );

		// rim = false omits rim triangles (exact 2x original triangles)
		const noRim = solidifyMesh( plane, { thickness: 0.1, offset: 0, rim: false } );
		assert.equal( getTriangleCount( noRim ), getTriangleCount( plane ) * 2 );

		solid.dispose();
		outSolid.dispose();
		inSolid.dispose();
		noRim.dispose();
		plane.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 5. displaceMesh
// ---------------------------------------------------------------------------

describe( 'GeometryModifiers: displaceMesh', () => {

	it( 'produces deterministic seeded 3D fBm displacement and supports custom heightFn', () => {

		const sphere = new SphereGeometry( 1.0, 16, 12 );

		const d1 = displaceMesh( sphere, { strength: 0.18, frequency: 2.0, octaves: 4, seed: 123 } );
		const d2 = displaceMesh( sphere, { strength: 0.18, frequency: 2.0, octaves: 4, seed: 123 } );
		const d3 = displaceMesh( sphere, { strength: 0.18, frequency: 2.0, octaves: 4, seed: 999 } );

		assertValidGeometry( d1, 'displace_fbm_1' );
		assertValidGeometry( d3, 'displace_fbm_3' );

		// Bit-identical for identical seed
		assert.deepEqual( Array.from( d1.attributes.position.array ), Array.from( d2.attributes.position.array ) );

		// Distinct displacement for different seed
		let maxSeedDiff = 0;

		for ( let i = 0; i < d1.attributes.position.array.length; i ++ ) {

			maxSeedDiff = Math.max( maxSeedDiff, Math.abs( d1.attributes.position.array[ i ] - d3.attributes.position.array[ i ] ) );

		}

		assert.ok( maxSeedDiff > 0.02, 'Different seeds must produce distinct displacements' );

		// Custom heightFn: uniform radial expansion of +0.25
		const custom = displaceMesh( sphere, { strength: 0.25, heightFn: () => 1.0 } );
		assertValidGeometry( custom, 'displace_custom' );
		assertClose( custom.boundingBox.max.x, 1.25, 1e-2 );

		d1.dispose();
		d2.dispose();
		d3.dispose();
		custom.dispose();
		sphere.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 6. ModifierStack & WASM Bridge Hook
// ---------------------------------------------------------------------------

describe( 'GeometryModifiers: ModifierStack & WASM bridge', () => {

	it( 'chains bevel -> subdivide -> smooth non-destructively and supports live toggling, updating, and cloning', () => {

		const base = new BoxGeometry( 2, 2, 2 );
		const baseSnapshot = Array.from( base.attributes.position.array );

		const stack = new ModifierStack( base )
			.addBevel( { width: 0.12, segments: 1 }, 'bevel' )
			.addSubdivide( { levels: 1, algorithm: 'loop' }, 'subdiv' )
			.addSmooth( { iterations: 4, lambda: 0.5, mu: - 0.53 }, 'smooth' );

		const full = stack.evaluate();
		assertValidGeometry( full, 'stack_full' );
		assert.equal( countOpenBoundaryEdges( full ), 0 );

		// Base geometry must remain completely unmodified
		assert.deepEqual( Array.from( base.attributes.position.array ), baseSnapshot );

		// Toggle off subdivide -> much fewer triangles
		stack.setEnabled( 'subdiv', false );
		const noSubdiv = stack.evaluate();
		assertValidGeometry( noSubdiv, 'stack_no_subdiv' );
		assert.ok( getTriangleCount( noSubdiv ) < getTriangleCount( full ) );
		assert.equal( getTriangleCount( full ), getTriangleCount( noSubdiv ) * 4 );

		// Clone stack independently and update modifier option
		const copy = stack.clone();
		copy.toggle( 'subdiv' );
		copy.updateModifier( 'smooth', { iterations: 8 } );
		const copyEval = copy.evaluate();
		assertValidGeometry( copyEval, 'stack_clone_eval' );
		assert.equal( getTriangleCount( copyEval ), getTriangleCount( full ) );

		// applyTo replaces mesh geometry cleanly
		const mesh = new Mesh( new BoxGeometry( 1, 1, 1 ), new MeshStandardMaterial() );
		const applied = stack.applyTo( mesh );
		assert.strictEqual( mesh.geometry, applied );

		mesh.material.dispose();
		applied.dispose();
		full.dispose();
		noSubdiv.dispose();
		copyEval.dispose();
		copy.dispose();
		stack.dispose();
		base.dispose();

	} );

	it( 'routes modeling kernels through setModelingWasmBridge and falls back transparently to pure JS', () => {

		const calls = [];
		const mockBridge = {
			subdivideMesh( positions, indices, levels ) {

				calls.push( `subdivide:${ levels }` );
				return null; // delegate to JS fallback

			},
			smoothTaubinMesh( positions, indices, iterations ) {

				calls.push( `smooth:${ iterations }` );
				return null;

			},
			displaceMeshFbm( positions, normals, strength ) {

				calls.push( `displace:${ strength }` );
				return null;

			},
			recomputeSmoothNormals() {

				calls.push( 'normals' );
				return null;

			}
		};

		try {

			setModelingWasmBridge( mockBridge );
			assert.strictEqual( getModelingWasmBridge(), mockBridge );

			const box = new BoxGeometry( 1, 1, 1 );
			const g1 = subdivideMesh( box, { levels: 1 } );
			const g2 = smoothMesh( g1, { iterations: 2 } );
			const g3 = displaceMesh( g2, { strength: 0.05 } );

			assert.ok( calls.includes( 'subdivide:1' ) );
			assert.ok( calls.includes( 'smooth:2' ) );
			assert.ok( calls.includes( 'displace:0.05' ) );
			assert.ok( calls.includes( 'normals' ) );

			g1.dispose();
			g2.dispose();
			g3.dispose();
			box.dispose();

		} finally {

			setModelingWasmBridge( null );
			assert.strictEqual( getModelingWasmBridge(), null );

		}

	} );

} );

// ---------------------------------------------------------------------------
// 7. GreasePencil3D & GreasePencilStroke
// ---------------------------------------------------------------------------

describe( 'GreasePencil3D: 3D vector strokes, brushes, trim, wobble, billboard, and layers', () => {

	it( 'draws variable-width pressure-sensitive tapered strokes with Catmull-Rom, Chaikin, and closed loops', () => {

		const gp = new GreasePencil3D();
		const pts = [
			new Vector3( - 2, 0, 0 ),
			new Vector3( - 1, 0.8, 0.2 ),
			new Vector3( 0, 0.2, - 0.2 ),
			new Vector3( 1, 0.9, 0.1 ),
			new Vector3( 2, 0, 0 )
		];

		const stroke = gp.addStroke( pts, {
			width: 0.2,
			pressureCurve: 'bell',
			taperStart: 0.2,
			taperEnd: 0.2,
			color: 0x1e293b,
			brush: 'INK',
			smoothing: 'catmull-rom',
			subdivisions: 6
		} );

		assert.ok( stroke instanceof GreasePencilStroke );
		assertValidGeometry( stroke.geometry, 'gp_ink_stroke' );

		const midIdx = Math.floor( stroke.sampleCount / 2 );
		const startW = getStrokeSegmentWidth( stroke, 0 );
		const midW = getStrokeSegmentWidth( stroke, midIdx );
		const endW = getStrokeSegmentWidth( stroke, stroke.sampleCount - 1 );

		assert.ok( midW > 0.15, `Mid-stroke width should reflect base width + bell peak, got ${ midW }` );
		assert.ok( startW < midW * 0.2, `Start tip should taper sharply (${ startW } vs ${ midW })` );
		assert.ok( endW < midW * 0.2, `End tip should taper sharply (${ endW } vs ${ midW })` );

		// Chaikin closed loop across all brush presets
		const loopPts = [
			[ 0, 0, 0 ],
			[ 1, 0, 0 ],
			[ 1, 1, 0 ],
			[ 0, 1, 0 ]
		];

		for ( const brushName of Object.keys( GREASE_PENCIL_BRUSHES ) ) {

			const s = gp.addStroke( loopPts, {
				width: 0.08,
				brush: brushName,
				smoothing: 'chaikin',
				subdivisions: 3,
				closed: true,
				seed: 17
			} );
			assertValidGeometry( s.geometry, `gp_brush_${ brushName }` );
			assert.ok( s.sampleCount >= 16 );

		}

		gp.dispose();

	} );

	it( 'supports smooth Trim-Path draw-on animation (setTrim) without NaNs or geometry corruption', () => {

		const gp = new GreasePencil3D();
		const line = [
			new Vector3( 0, 0, 0 ),
			new Vector3( 2, 0, 0 ),
			new Vector3( 4, 0, 0 )
		];

		const stroke = gp.addStroke( line, {
			width: 0.1,
			taperStart: 0,
			taperEnd: 0,
			smoothing: 'catmull-rom',
			subdivisions: 8
		} );

		const fullDrawCount = stroke.geometry.drawRange.count;
		assert.ok( fullDrawCount > 0 );
		assertClose( stroke.geometry.boundingBox.max.x, 4.0, 0.05 );

		// Trim to 0 -> empty drawRange & hidden
		gp.setTrim( 0, 0 );
		assert.equal( stroke.geometry.drawRange.count, 0 );
		assert.equal( stroke.visible, false );

		// Trim to first half [0, 0.5] -> tip lands at x ~ 2.0
		gp.setTrim( 0, 0.5 );
		assert.equal( stroke.visible, true );
		assert.ok( stroke.geometry.drawRange.count > 0 && stroke.geometry.drawRange.count < fullDrawCount );
		assertClose( stroke.geometry.boundingBox.min.x, 0.0, 0.05 );
		assertClose( stroke.geometry.boundingBox.max.x, 2.0, 0.08 );

		// Trim mid-slice [0.25, 0.75] -> spans x ~ [1.0, 3.0]
		gp.setTrim( 0.25, 0.75 );
		assertClose( stroke.geometry.boundingBox.min.x, 1.0, 0.08 );
		assertClose( stroke.geometry.boundingBox.max.x, 3.0, 0.08 );

		// Restore full stroke [0, 1]
		gp.setTrim( 0, 1 );
		assert.equal( stroke.geometry.drawRange.count, fullDrawCount );
		assertValidGeometry( stroke.geometry, 'gp_trim_restored' );

		gp.dispose();

	} );

	it( 'evaluates deterministic stepped hand-drawn wobble (setWobbleFrame & setTime)', () => {

		const gp = new GreasePencil3D();
		const stroke = gp.addStroke(
			[ new Vector3( 0, 0, 0 ), new Vector3( 1, 0.5, 0 ), new Vector3( 2, 0, 0 ) ],
			{ width: 0.06, jitter: 0.05, seed: 42, brush: 'CHARCOAL' }
		);

		gp.setWobbleFrame( 0 );
		const snap0 = Array.from( stroke.geometry.attributes.position.array );

		gp.setWobbleFrame( 5 );
		const snap5 = Array.from( stroke.geometry.attributes.position.array );

		let maxDiff = 0;

		for ( let i = 0; i < snap0.length; i ++ ) {

			maxDiff = Math.max( maxDiff, Math.abs( snap0[ i ] - snap5[ i ] ) );

		}

		assert.ok( maxDiff > 0.005, 'Different wobble frames must displace stroke organically' );

		// Seeking back to frame 0 and frame 5 must reproduce bit-identical buffers
		gp.setWobbleFrame( 0 );
		assert.deepEqual( Array.from( stroke.geometry.attributes.position.array ), snap0 );

		// setTime at 8 fps -> t = 0.65s => floor(5.2) = frame 5
		gp.setTime( 0.65, { fps: 8 } );
		assert.deepEqual( Array.from( stroke.geometry.attributes.position.array ), snap5 );

		gp.dispose();

	} );

	it( 'supports billboard orientation toward camera, multi-layer Z-offset, onion-skinning, and clean dispose', () => {

		const gp = new GreasePencil3D( { layerOffset: 0.01 } );
		gp.createLayer( 1 );
		gp.createLayer( 2 );

		const s0 = gp.addStroke( [[ - 1, 0, 0 ], [ 1, 0, 0 ]], { layer: 0, width: 0.1, mode: 'billboard', color: 0x000000 } );
		const s1 = gp.addStroke( [[ - 1, 0.5, 0 ], [ 1, 0.5, 0 ]], { layer: 1, width: 0.1, color: 0x000000 } );
		const s2 = gp.addStroke( [[ - 1, 1.0, 0 ], [ 1, 1.0, 0 ]], { layer: 2, width: 0.1, color: 0x000000 } );

		// Layer Z-offsets applied cleanly
		assertClose( gp.getLayer( 0 ).group.position.z, 0.0, 1e-6 );
		assertClose( gp.getLayer( 1 ).group.position.z, 0.01, 1e-6 );
		assertClose( gp.getLayer( 2 ).group.position.z, 0.02, 1e-6 );

		// Billboard orientation faces camera placed at +Y
		const cam = new PerspectiveCamera( 50, 1, 0.1, 100 );
		cam.position.set( 0, 5, 0 );
		cam.lookAt( 0, 0, 0 );
		gp.update( cam );

		const ny = s0.geometry.attributes.normal.getY( 0 );
		assert.ok( ny > 0.95, `Billboard normal should face +Y camera, got ny=${ ny }` );

		// Move camera to +Z and re-orient
		cam.position.set( 0, 0, 5 );
		cam.lookAt( 0, 0, 0 );
		gp.update( cam );

		const nz = s0.geometry.attributes.normal.getZ( 0 );
		assert.ok( nz > 0.95, `Billboard normal should face +Z camera, got nz=${ nz }` );

		// Onion-skinning centered on layer 1
		gp.setOnionSkin( 1, { prevOpacity: 0.35, nextOpacity: 0.25, range: 1 } );
		assertClose( s0.material.opacity, 0.35, 1e-4 );
		assertClose( s1.material.opacity, 1.0, 1e-4 );
		assertClose( s2.material.opacity, 0.25, 1e-4 );

		gp.clearOnionSkin();
		assertClose( s0.material.opacity, 1.0, 1e-4 );
		assertClose( s2.material.opacity, 1.0, 1e-4 );

		gp.dispose();
		assert.equal( typeof gp.layers.test, 'function' );
		assert.equal( gp.strokes.length, 0 );
		assert.equal( gp.drawingLayers.size, 0 );

	} );

} );
