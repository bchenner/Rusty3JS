import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	Box3,
	ClampToEdgeWrapping,
	FloatType,
	LinearFilter,
	RedFormat,
	Vector3
} from 'three';

import {
	SDF_COMBINATORS,
	SDF_OP_STRIDE,
	SDF_PRIMITIVES,
	SDF_SCULPT_PRESETS,
	SDFSculptor,
	buildSDFPreset,
	createSDFWasmBridge,
	getSDFWasmBridge,
	setSDFWasmBridge
} from '../../examples/jsm/scene/SDFSculptor.js';

import { analyzeMeshTopology } from '../../examples/jsm/scene/TopologyTools.js';

const ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '../..' );
const SDF_RS_PATH = path.join( ROOT, 'rust', 'rusty3js-wasm', 'src', 'sdf.rs' );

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

function resolveRustcPath() {

	const home = os.homedir();
	const candidates = [
		path.join( home, '.cargo', 'bin', process.platform === 'win32' ? 'rustc.exe' : 'rustc' ),
		'rustc'
	];

	for ( const bin of candidates ) {

		if ( bin === 'rustc' || fs.existsSync( bin ) ) {

			return bin;

		}

	}

	return 'rustc';

}

function compileSdfRsToWasm() {

	const tmpDir = fs.mkdtempSync( path.join( os.tmpdir(), 'rusty3js-sdf-wasm-' ) );
	const harnessPath = path.join( tmpDir, 'harness.rs' );
	const wasmPath = path.join( tmpDir, 'sdf_kernel.wasm' );
	const escapedSdfPath = SDF_RS_PATH.replace( /\\/g, '/' );

	const harnessSrc = [
		`#[path = "${ escapedSdfPath }"]`,
		'mod sdf;',
		'pub use sdf::*;',
		'use std::alloc::{alloc, dealloc, Layout};',
		'#[no_mangle]',
		'pub extern "C" fn wasm_alloc(size: usize) -> *mut u8 {',
		'    if size == 0 { return std::ptr::null_mut(); }',
		'    let layout = match Layout::from_size_align(size, 8) {',
		'        Ok(l) => l,',
		'        Err(_) => return std::ptr::null_mut(),',
		'    };',
		'    unsafe { alloc(layout) }',
		'}',
		'#[no_mangle]',
		'pub extern "C" fn wasm_dealloc(ptr: *mut u8, size: usize) {',
		'    if ptr.is_null() || size == 0 { return; }',
		'    if let Ok(layout) = Layout::from_size_align(size, 8) {',
		'        unsafe { dealloc(ptr, layout) };',
		'    }',
		'}'
	].join( '\n' );

	fs.writeFileSync( harnessPath, harnessSrc, 'utf8' );

	const rustc = resolveRustcPath();
	const env = { ...process.env };
	const cargoBin = path.join( os.homedir(), '.cargo', 'bin' );
	env.PATH = `${ cargoBin }${ path.delimiter }${ env.PATH || '' }`;

	execFileSync(
		rustc,
		[
			'--edition=2021',
			'--target', 'wasm32-unknown-unknown',
			'--crate-type', 'cdylib',
			'-C', 'opt-level=3',
			'-C', 'panic=abort',
			'-C', 'target-feature=+simd128',
			'-D', 'warnings',
			harnessPath,
			'-o', wasmPath
		],
		{ env, stdio: 'pipe' }
	);

	const bytes = fs.readFileSync( wasmPath );
	return { bytes, tmpDir };

}

// ---------------------------------------------------------------------------
// 1. Exact Signed Distance Field Math: All 8 Primitives + Shell + Combinators
// ---------------------------------------------------------------------------

describe( 'SDFSculptor: Exact SDF Primitives, Combinators, Symmetry & JSON', () => {

	it( 'evaluates exact signed distances for all 8 primitives (inside < 0, surface ~ 0, outside > 0)', () => {

		assert.equal( SDF_OP_STRIDE, 16 );
		assert.equal( Object.isFrozen( SDF_PRIMITIVES ), true );
		assert.equal( Object.isFrozen( SDF_COMBINATORS ), true );

		// 1. Sphere
		const sph = new SDFSculptor().sphere( 1.0, { position: [ 0.5, 0, 0 ] } );
		assertClose( sph.evaluatePoint( 0.5, 0, 0 ), - 1.0, 1e-5, 'sphere center' );
		assertClose( sph.evaluatePoint( 1.5, 0, 0 ), 0.0, 1e-5, 'sphere surface' );
		assertClose( sph.evaluatePoint( 2.5, 0, 0 ), 1.0, 1e-5, 'sphere outside' );
		assertClose( sph.evaluatePoint( new Vector3( 0.5, 1.0, 0 ) ), 0.0, 1e-5, 'sphere Vector3 query' );

		// 2. Box & RoundedBox
		const box = new SDFSculptor().box( 2.0, 1.0, 4.0 );
		assertClose( box.evaluatePoint( 0, 0, 0 ), - 0.5, 1e-5, 'box center' );
		assertClose( box.evaluatePoint( 1.0, 0, 0 ), 0.0, 1e-5, 'box +X face' );
		assertClose( box.evaluatePoint( 0, 0.5, 0 ), 0.0, 1e-5, 'box +Y face' );
		assertClose( box.evaluatePoint( 2.0, 0, 0 ), 1.0, 1e-5, 'box outside' );

		const rbox = new SDFSculptor().roundedBox( 2.0, 2.0, 2.0, 0.2 );
		assertClose( rbox.evaluatePoint( 0, 0, 0 ), - 1.0, 1e-5, 'roundedBox center' );
		assertClose( rbox.evaluatePoint( 1.0, 0, 0 ), 0.0, 1e-5, 'roundedBox face center' );
		assert.ok( rbox.evaluatePoint( 1.0, 1.0, 1.0 ) > 0.1, 'roundedBox corner is clipped outside' );
		assertClose( rbox.evaluatePoint( 1.0, 1.0, 1.0 ), ( Math.sqrt( 3 ) - 1 ) * 0.2, 1e-5, 'roundedBox corner exact SDF' );

		// 3. Capsule (including rotation & position)
		const cap = new SDFSculptor().capsule( [ 0, - 1, 0 ], [ 0, 1, 0 ], 0.25 );
		assertClose( cap.evaluatePoint( 0, 0, 0 ), - 0.25, 1e-5, 'capsule axis center' );
		assertClose( cap.evaluatePoint( 0.25, 0.5, 0 ), 0.0, 1e-5, 'capsule side surface' );
		assertClose( cap.evaluatePoint( 0, 1.25, 0 ), 0.0, 1e-5, 'capsule tip surface' );
		assertClose( cap.evaluatePoint( 0, 2.25, 0 ), 1.0, 1e-5, 'capsule outside tip' );

		const rotCap = new SDFSculptor().capsule( [ 0, - 1, 0 ], [ 0, 1, 0 ], 0.2, { rotationDeg: [ 0, 0, 90 ], position: [ 0, 0.5, 0 ] } );
		assertClose( rotCap.evaluatePoint( 1.2, 0.5, 0 ), 0.0, 1e-4, 'rotated capsule tip on +X' );
		assertClose( rotCap.evaluatePoint( - 1.0, 0.5, 0 ), - 0.2, 1e-4, 'rotated capsule inside on -X' );

		// 4. Cylinder (sharp and rounded)
		const cyl = new SDFSculptor().cylinder( 0.5, 2.0 );
		assertClose( cyl.evaluatePoint( 0, 0, 0 ), - 0.5, 1e-5, 'cylinder center' );
		assertClose( cyl.evaluatePoint( 0.5, 0, 0 ), 0.0, 1e-5, 'cylinder side surface' );
		assertClose( cyl.evaluatePoint( 0, 1.0, 0 ), 0.0, 1e-5, 'cylinder top cap' );
		assertClose( cyl.evaluatePoint( 1.5, 0, 0 ), 1.0, 1e-5, 'cylinder outside' );

		const rcyl = new SDFSculptor().cylinder( 0.5, 2.0, { roundRadius: 0.1 } );
		assertClose( rcyl.evaluatePoint( 0.5, 0, 0 ), 0.0, 1e-5, 'rounded cylinder side' );
		assertClose( rcyl.evaluatePoint( 0, 1.0, 0 ), 0.0, 1e-5, 'rounded cylinder top' );
		assertClose( rcyl.evaluatePoint( 0.5, 1.0, 0 ), ( Math.SQRT2 - 1 ) * 0.1, 1e-5, 'rounded cylinder rim bevel' );

		// 5. Torus (XZ plane, axis along Y)
		const tor = new SDFSculptor().torus( 1.0, 0.25 );
		assertClose( tor.evaluatePoint( 1.0, 0, 0 ), - 0.25, 1e-5, 'torus tube core' );
		assertClose( tor.evaluatePoint( 1.25, 0, 0 ), 0.0, 1e-5, 'torus outer rim' );
		assertClose( tor.evaluatePoint( 0.75, 0, 0 ), 0.0, 1e-5, 'torus inner rim' );
		assertClose( tor.evaluatePoint( 0, 0, 0 ), 0.75, 1e-5, 'torus center hole' );

		// 6. Ellipsoid
		const ell = new SDFSculptor().ellipsoid( 2.0, 1.0, 0.5 );
		assert.ok( ell.evaluatePoint( 0, 0, 0 ) < 0, 'ellipsoid center inside' );
		assertClose( ell.evaluatePoint( 2.0, 0, 0 ), 0.0, 1e-5, 'ellipsoid +X pole' );
		assertClose( ell.evaluatePoint( 0, 1.0, 0 ), 0.0, 1e-5, 'ellipsoid +Y pole' );
		assertClose( ell.evaluatePoint( 0, 0, 0.5 ), 0.0, 1e-5, 'ellipsoid +Z pole' );
		assert.ok( ell.evaluatePoint( 3.0, 0, 0 ) > 0.5, 'ellipsoid outside' );

		// 7. Capped Cone (frustum and pointed)
		const cone = new SDFSculptor().cone( 1.0, 0.0, 2.0 );
		assert.ok( cone.evaluatePoint( 0, 0, 0 ) < 0, 'cone center inside' );
		assertClose( cone.evaluatePoint( 0, - 1.0, 0 ), 0.0, 1e-5, 'cone bottom center' );
		assertClose( cone.evaluatePoint( 0, 1.0, 0 ), 0.0, 1e-5, 'cone apex' );
		assertClose( cone.evaluatePoint( 0.5, 0.0, 0 ), 0.0, 1e-5, 'cone mid-slant surface' );
		assertClose( cone.evaluatePoint( 0, 2.0, 0 ), 1.0, 1e-5, 'cone above apex' );

		// 8. Plane
		const pl = new SDFSculptor().plane( [ 0, 2, 0 ], 0.5 );
		assertClose( pl.evaluatePoint( 0, 0.5, 0 ), 0.0, 1e-5, 'plane surface' );
		assertClose( pl.evaluatePoint( 0, 1.5, 0 ), 1.0, 1e-5, 'plane outside (+normal)' );
		assertClose( pl.evaluatePoint( 0, - 0.5, 0 ), - 1.0, 1e-5, 'plane inside (-normal)' );

	} );

	it( 'evaluates smooth union, subtract, intersect, chamfer union/subtract, shell, and mirrorX accurately', () => {

		// Smooth Union: two tangent spheres at x = ±0.5, r = 0.5 -> origin has d1 = d2 = 0 => smin = -k/6
		const k = 0.3;
		const su = new SDFSculptor()
			.sphere( 0.5, { position: [ - 0.5, 0, 0 ] } )
			.sphere( 0.5, { position: [ 0.5, 0, 0 ], op: 'smoothUnion', smoothness: k } );
		assertClose( su.evaluatePoint( 0, 0, 0 ), - k / 6.0, 1e-5, 'cubic smin exact value at d1=d2=0' );

		// Hard Union vs Subtract vs Intersect
		const sub = new SDFSculptor()
			.sphere( 1.0 )
			.sphere( 0.5, { position: [ 0.7, 0, 0 ], op: 'subtract' } );
		assert.ok( sub.evaluatePoint( 0.8, 0, 0 ) > 0, 'carved pocket must be outside' );
		assert.ok( sub.evaluatePoint( - 0.5, 0, 0 ) < 0, 'uncarved side must remain inside' );

		const inter = new SDFSculptor()
			.sphere( 1.0, { position: [ - 0.4, 0, 0 ] } )
			.sphere( 1.0, { position: [ 0.4, 0, 0 ], op: 'intersect' } );
		assert.ok( inter.evaluatePoint( 0, 0, 0 ) < 0, 'overlap region inside' );
		assert.ok( inter.evaluatePoint( 0.8, 0, 0 ) > 0, 'non-overlap region outside' );

		// Smooth Subtract & Smooth Intersect
		const ssub = new SDFSculptor()
			.box( 2, 2, 2 )
			.box( 1, 2.5, 1, { position: [ 0.5, 0, 0 ], op: 'smoothSubtract', smoothness: 0.24 } );
		assert.ok( ssub.evaluatePoint( 0.5, 0, 0 ) > 0, 'smoothSubtract hole is empty' );
		assertClose( ssub.evaluatePoint( 0, 1.0, 0 ), 0.24 / 6.0, 1e-5, 'smoothSubtract rounds rim outward by k/6 at d1=d2=0' );

		const sinter = new SDFSculptor()
			.sphere( 1.0 )
			.box( 1.5, 1.5, 1.5, { op: 'smoothIntersect', smoothness: 0.18 } );
		assert.ok( sinter.evaluatePoint( 0, 0, 0 ) < 0 );
		assert.ok( sinter.evaluatePoint( 1.0, 0, 0 ) > 0 );

		// Chamfer Union & Chamfer Subtract (45-degree bevel)
		const cu = new SDFSculptor()
			.plane( [ 1, 0, 0 ], 0 )
			.plane( [ 0, 1, 0 ], 0, { op: 'chamferUnion', smoothness: 0.2 } );
		// At (0.1, 0.1, 0): d1 = 0.1, d2 = 0.1 -> (0.1 + 0.1 - 0.2) * SQRT1_2 = 0.0 (exact 45° chamfer!)
		assertClose( cu.evaluatePoint( 0.1, 0.1, 0 ), 0.0, 1e-5, 'chamferUnion 45° diagonal zero' );

		const cs = new SDFSculptor()
			.plane( [ 1, 0, 0 ], 0 )
			.plane( [ 0, - 1, 0 ], 0, { op: 'chamferSubtract', smoothness: 0.2 } );
		// Base is x <= 0; cutter is -y <= 0 (i.e. y >= 0), subtracted leaves x <= 0 AND y <= 0, beveled at x + y = -0.2
		assertClose( cs.evaluatePoint( - 0.1, - 0.1, 0 ), 0.0, 1e-5, 'chamferSubtract 45° bevel zero' );
		assert.ok( cs.evaluatePoint( 0, 0, 0 ) > 0.1, 'chamferSubtract bevels corner' );

		// Shell Modifier: abs(d) - thickness
		const shell = new SDFSculptor().sphere( 1.0 ).shell( 0.1 );
		assertClose( shell.evaluatePoint( 0, 0, 0 ), 0.9, 1e-5, 'hollow center outside' );
		assertClose( shell.evaluatePoint( 1.0, 0, 0 ), - 0.1, 1e-5, 'wall midline inside' );
		assertClose( shell.evaluatePoint( 1.1, 0, 0 ), 0.0, 1e-5, 'outer shell wall' );
		assertClose( shell.evaluatePoint( 0.9, 0, 0 ), 0.0, 1e-5, 'inner shell wall' );

		// MirrorX Symmetry
		const mir = new SDFSculptor().sphere( 0.3, { position: [ 0.8, 0.1, 0 ], mirrorX: true } );
		assertClose( mir.evaluatePoint( 0.8, 0.1, 0 ), - 0.3, 1e-5, 'mirrored +X center' );
		assertClose( mir.evaluatePoint( - 0.8, 0.1, 0 ), - 0.3, 1e-5, 'mirrored -X center' );
		assertClose( mir.evaluatePoint( 0, 0.1, 0 ), 0.5, 1e-5, 'midpoint between mirrored spheres' );

	} );

	it( 'supports fromJSON (object and array), encodeOps autoBounds, clone, clear, and input validation', () => {

		const sculptor = SDFSculptor.fromJSON( {
			resolution: 24,
			ops: [
				{ type: 'sphere', radius: 0.6, position: [ 0, 0, 0 ] },
				{ type: 'box', size: [ 0.5, 0.5, 0.5 ], roundRadius: 0.05, position: [ 0.4, 0, 0 ], op: 'smoothUnion', smoothness: 0.15 },
				{ type: 'capsule', a: [ 0, 0.4, 0 ], b: [ 0, 0.8, 0 ], radius: 0.12, op: 'union' },
				{ type: 'cylinder', radius: 0.15, height: 1.4, op: 'subtract' },
				{ type: 'torus', majorRadius: 0.45, minorRadius: 0.08, op: 'smoothUnion', smoothness: 0.05 },
				{ type: 'ellipsoid', radii: [ 0.3, 0.2, 0.25 ], position: [ 0, - 0.5, 0 ], op: 'union' },
				{ type: 'cone', rBottom: 0.25, rTop: 0.05, height: 0.4, position: [ - 0.5, 0, 0 ], op: 'union' },
				{ type: 'plane', normal: [ 0, - 1, 0 ], offset: 0.7, op: 'intersect' },
				{ type: 'shell', thickness: 0.04 }
			]
		} );

		assert.equal( sculptor.opCount, 9 );
		const encoded = sculptor.encodeOps();
		assert.equal( encoded.opCount, 9 );
		assert.equal( encoded.ops.length, 9 * SDF_OP_STRIDE );
		assert.ok( encoded.autoBounds instanceof Box3 );
		assert.ok( encoded.autoBounds.min.x < - 0.7 && encoded.autoBounds.max.x > 0.7 );

		const cloned = sculptor.clone();
		assert.equal( cloned.opCount, 9 );
		assertClose( cloned.evaluatePoint( 0.2, 0.1, - 0.1 ), sculptor.evaluatePoint( 0.2, 0.1, - 0.1 ), 1e-12 );

		cloned.clear();
		assert.equal( cloned.opCount, 0 );

		// Array-form fromJSON
		const arrSculpt = SDFSculptor.fromJSON( [ { type: 'sphere', radius: 0.5 } ] );
		assertClose( arrSculpt.evaluatePoint( 0, 0, 0 ), - 0.5, 1e-5 );

		assert.throws( () => SDFSculptor.fromJSON( [ { type: 'hypercube' } ] ), /Unknown primitive type/ );
		assert.throws( () => new SDFSculptor().sphere( 1, { op: 'xor_magic' } ), /Unknown combinator/ );
		assert.throws( () => buildSDFPreset( 'NON_EXISTENT_PRESET' ), /Unknown preset/ );

	} );

} );

// ---------------------------------------------------------------------------
// 2. Surface Nets Mesh Extraction, Watertightness & Grade A / A+ Topology
// ---------------------------------------------------------------------------

describe( 'SDFSculptor: Dual Surface Nets All-Quad Extraction & Topology Audit', () => {

	it( 'extracts a watertight all-quad sphere sitting accurately on the analytical surface with outward gradient normals', () => {

		const sculptor = new SDFSculptor( { resolution: 28 } ).sphere( 1.0 );
		const res = sculptor.build();

		assert.ok( res.backend === 'wasm' || res.backend === 'js' );
		assert.ok( res.vertexCount > 400 );
		assert.equal( res.quadCount * 2, res.triangleCount, 'Surface Nets must emit pure quad pairs' );
		assertCleanGeometryBuffers( res.geometry, 'SDF sphere' );

		// Verify Newton-projected vertices sit tightly on r = 1.0 and normals point radially outward
		const pos = res.geometry.attributes.position;
		const norm = res.geometry.attributes.normal;
		let maxRadialErr = 0;
		let minNormalDot = 1.0;

		for ( let i = 0; i < pos.count; i ++ ) {

			const x = pos.getX( i );
			const y = pos.getY( i );
			const z = pos.getZ( i );
			const r = Math.hypot( x, y, z );
			maxRadialErr = Math.max( maxRadialErr, Math.abs( r - 1.0 ) );

			const dot = ( x * norm.getX( i ) + y * norm.getY( i ) + z * norm.getZ( i ) ) / r;
			if ( dot < minNormalDot ) minNormalDot = dot;

		}

		assert.ok( maxRadialErr < 0.015, `Newton-projected vertices should lie near r=1.0, maxRadialErr=${ maxRadialErr }` );
		assert.ok( minNormalDot > 0.999, `Analytical gradient normals should align radially outward, minDot=${ minNormalDot }` );

		// Positive outward signed volume close to (4/3) * PI ≈ 4.1888
		const vol = computeSignedVolume( res.geometry );
		assert.ok( vol > 4.0 && vol < 4.35, `expected sphere volume ~4.189, got ${ vol }` );

		const report = analyzeMeshTopology( res.geometry );
		assert.equal( report.isWatertight, true );
		assert.equal( report.nonManifoldEdges, 0 );
		assert.equal( report.boundaryEdges, 0 );
		assert.equal( report.windingInconsistencies, 0 );
		assert.equal( report.degenerateTriangles, 0 );
		assert.ok( report.quadRatio >= 0.9, `expected high quadRatio, got ${ report.quadRatio }` );
		assert.ok( report.grade === 'A+' || report.grade === 'A', `expected grade A/A+, got ${ report.grade } (score=${ report.score })` );
		assert.equal( report.passed, true );

		res.geometry.dispose();

	} );

	it( 'extracts watertight Grade A/A+ smooth-boolean CSG sculptures (smoothUnion + smoothSubtract + chamfer + mirrorX)', () => {

		const sculptor = new SDFSculptor( { resolution: 32 } )
			.roundedBox( 1.2, 0.9, 0.9, 0.14 )
			.sphere( 0.45, { position: [ 0.55, 0.25, 0 ], op: 'smoothUnion', smoothness: 0.18, mirrorX: true } )
			.cylinder( 0.26, 1.4, { position: [ 0, 0, 0 ], rotationDeg: [ 90, 0, 0 ], op: 'smoothSubtract', smoothness: 0.08 } )
			.box( 0.35, 0.25, 1.4, { position: [ 0, - 0.35, 0 ], op: 'chamferSubtract', smoothness: 0.04 } );

		const res = sculptor.build();
		assertCleanGeometryBuffers( res.geometry, 'CSG smooth boolean sculpt' );

		// Verify mirrorX symmetry of extracted bounds
		const bb = res.geometry.boundingBox;
		assertClose( bb.min.x, - bb.max.x, 1e-3, 'mirrorX sculpt must be symmetric along X' );

		const vol = computeSignedVolume( res.geometry );
		assert.ok( vol > 0.5, `expected positive outward volume, got ${ vol }` );

		const report = analyzeMeshTopology( res.geometry );
		assert.equal( report.isWatertight, true );
		assert.equal( report.nonManifoldEdges, 0 );
		assert.equal( report.boundaryEdges, 0 );
		assert.equal( report.windingInconsistencies, 0 );
		assert.equal( report.degenerateTriangles, 0 );
		assert.ok( report.grade === 'A+' || report.grade === 'A', `expected grade A/A+, got ${ report.grade } (score=${ report.score })` );
		assert.equal( report.passed, true );

		res.geometry.dispose();

	} );

	it( 'extracts watertight meshes across all remaining primitives (capsule, cylinder, torus, ellipsoid, cone, plane-cut, shell)', () => {

		const shapes = [
			[ 'capsule', new SDFSculptor( { resolution: 24 } ).capsule( [ - 0.4, - 0.3, 0 ], [ 0.4, 0.3, 0 ], 0.25 ) ],
			[ 'cylinder', new SDFSculptor( { resolution: 24 } ).cylinder( 0.45, 1.1, { roundRadius: 0.08 } ) ],
			[ 'torus', new SDFSculptor( { resolution: 28 } ).torus( 0.65, 0.22 ) ],
			[ 'ellipsoid', new SDFSculptor( { resolution: 24 } ).ellipsoid( 0.8, 0.45, 0.55 ) ],
			[ 'cone', new SDFSculptor( { resolution: 26 } ).cone( 0.55, 0.15, 1.0 ) ],
			[ 'planeCutSphere', new SDFSculptor( { resolution: 26 } ).sphere( 0.8 ).plane( [ 0, 1, 0 ], 0.1, { op: 'smoothIntersect', smoothness: 0.06 } ) ],
			[ 'hollowShell', new SDFSculptor( { resolution: 30 } ).sphere( 0.8 ).shell( 0.14 ).box( 0.7, 0.7, 1.2, { position: [ 0, 0, 0.7 ], op: 'smoothSubtract', smoothness: 0.05 } ) ]
		];

		for ( const [ name, sculptor ] of shapes ) {

			const res = sculptor.build();
			assertCleanGeometryBuffers( res.geometry, name );
			const vol = computeSignedVolume( res.geometry );
			assert.ok( vol > 0.05, `${ name } expected positive outward volume, got ${ vol }` );

			const report = analyzeMeshTopology( res.geometry );
			assert.equal( report.isWatertight, true, `${ name } must be watertight` );
			assert.equal( report.nonManifoldEdges, 0, `${ name } must have 0 non-manifold edges` );
			assert.equal( report.windingInconsistencies, 0, `${ name } must have 0 winding inconsistencies` );
			assert.equal( report.degenerateTriangles, 0, `${ name } must have 0 degenerate triangles` );
			assert.ok( report.grade === 'A+' || report.grade === 'A', `${ name } expected grade A/A+, got ${ report.grade } (score=${ report.score })` );

			res.geometry.dispose();

		}

	} );

} );

// ---------------------------------------------------------------------------
// 3. All 3 Showcase SDF_SCULPT_PRESETS
// ---------------------------------------------------------------------------

describe( 'SDFSculptor: Showcase SDF_SCULPT_PRESETS', () => {

	it( 'exports deeply frozen SDF_SCULPT_PRESETS and builds all 3 presets with watertight Grade A/A+ topology', () => {

		assert.equal( Object.isFrozen( SDF_SCULPT_PRESETS ), true );

		const presetNames = [
			'SCIFI_HELMET',
			'MODERN_LOUNGE_CHAIR',
			'ORGANIC_ARCH_PAVILION'
		];

		assert.deepEqual( Object.keys( SDF_SCULPT_PRESETS ), presetNames );

		for ( const name of presetNames ) {

			const spec = SDF_SCULPT_PRESETS[ name ];
			assert.equal( Object.isFrozen( spec ), true );
			assert.equal( Object.isFrozen( spec.ops ), true );
			assert.equal( Object.isFrozen( spec.ops[ 0 ] ), true );

			const built = buildSDFPreset( name );
			assert.equal( built.preset, name );
			assert.ok( built.sculptor instanceof SDFSculptor );
			assert.ok( built.vertexCount > 500, `${ name } must produce rich surface geometry` );
			assert.equal( built.quadCount * 2, built.triangleCount );
			assertCleanGeometryBuffers( built.geometry, name );

			// Mirror symmetry verification on X
			const bb = built.geometry.boundingBox;
			assertClose( bb.min.x, - bb.max.x, 5e-3, `${ name } must be X-symmetric` );

			const vol = computeSignedVolume( built.geometry );
			assert.ok( vol > 0.01, `${ name } must have positive outward volume, got ${ vol }` );

			const report = analyzeMeshTopology( built.geometry );
			assert.equal( report.isWatertight, true, `${ name } must be watertight (boundary=${ report.boundaryEdges }, nonManifold=${ report.nonManifoldEdges })` );
			assert.equal( report.nonManifoldEdges, 0, `${ name } must have 0 non-manifold edges` );
			assert.equal( report.windingInconsistencies, 0, `${ name } must have 0 winding inconsistencies` );
			assert.equal( report.degenerateTriangles, 0, `${ name } must have 0 degenerate triangles` );
			assert.ok( report.grade === 'A+' || report.grade === 'A', `${ name } expected grade A/A+, got ${ report.grade } (score=${ report.score })` );
			assert.equal( report.passed, true );

			built.geometry.dispose();

		}

	} );

} );

// ---------------------------------------------------------------------------
// 4. 3D SDF Volume Baking (Data3DTexture)
// ---------------------------------------------------------------------------

describe( 'SDFSculptor: bakeSDFVolume (Data3DTexture)', () => {

	it( 'bakes a valid RedFormat FloatType Data3DTexture matching evaluatePoint at every texel center', () => {

		const sculptor = new SDFSculptor()
			.sphere( 0.7 )
			.box( 0.6, 0.6, 0.6, { position: [ 0.4, 0, 0 ], op: 'smoothUnion', smoothness: 0.15 } );

		const bounds = new Box3( new Vector3( - 1.2, - 1.2, - 1.2 ), new Vector3( 1.2, 1.2, 1.2 ) );
		const baked = sculptor.bakeSDFVolume( { bounds, resolution: [ 12, 10, 8 ] } );

		assert.ok( baked.backend === 'wasm' || baked.backend === 'js' );
		assert.deepEqual( baked.resolution, [ 12, 10, 8 ] );
		assert.equal( baked.data.length, 12 * 10 * 8 );

		const tex = baked.texture;
		assert.equal( tex.isData3DTexture, true );
		assert.equal( tex.format, RedFormat );
		assert.equal( tex.type, FloatType );
		assert.equal( tex.minFilter, LinearFilter );
		assert.equal( tex.magFilter, LinearFilter );
		assert.equal( tex.wrapS, ClampToEdgeWrapping );
		assert.equal( tex.wrapT, ClampToEdgeWrapping );
		assert.equal( tex.wrapR, ClampToEdgeWrapping );
		assert.equal( tex.image.width, 12 );
		assert.equal( tex.image.height, 10 );
		assert.equal( tex.image.depth, 8 );
		assert.equal( tex.image.data, baked.data );

		// Verify exact texel-center SDF accuracy across the entire 3D grid
		const dx = ( bounds.max.x - bounds.min.x ) / 12;
		const dy = ( bounds.max.y - bounds.min.y ) / 10;
		const dz = ( bounds.max.z - bounds.min.z ) / 8;
		let insideCount = 0;
		let outsideCount = 0;

		for ( let iz = 0; iz < 8; iz ++ ) {

			const pz = bounds.min.z + ( iz + 0.5 ) * dz;

			for ( let iy = 0; iy < 10; iy ++ ) {

				const py = bounds.min.y + ( iy + 0.5 ) * dy;

				for ( let ix = 0; ix < 12; ix ++ ) {

					const px = bounds.min.x + ( ix + 0.5 ) * dx;
					const val = baked.data[ ix + iy * 12 + iz * 12 * 10 ];
					const expected = sculptor.evaluatePoint( px, py, pz );
					assertClose( val, expected, 1e-5, `texel (${ ix },${ iy },${ iz })` );
					if ( val < 0 ) insideCount ++; else outsideCount ++;

				}

			}

		}

		assert.ok( insideCount > 20 && outsideCount > 100 );
		tex.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 5. Rust/WASM Compilation & Bit/Numerical Parity (sdf.rs vs JS Fallback)
// ---------------------------------------------------------------------------

describe( 'SDFSculptor: Rust/WASM Compilation & Parity (sdf.rs)', () => {

	it( 'compiles sdf.rs with zero warnings and matches pure-JS Surface Nets & bakeSDFVolume identically', () => {

		const prevBridge = getSDFWasmBridge();
		const { bytes, tmpDir } = compileSdfRsToWasm();

		try {

			const mod = new WebAssembly.Module( bytes );
			const inst = new WebAssembly.Instance( mod, {} );
			const exp = inst.exports;

			assert.equal( typeof exp.sdf_sample_grid, 'function' );
			assert.equal( typeof exp.sdf_mesh_surface_nets, 'function' );

			const bridge = createSDFWasmBridge( inst );
			setSDFWasmBridge( bridge );
			assert.equal( getSDFWasmBridge(), bridge );

			// 1. Complex multi-primitive smooth-boolean + chamfer + rotation + mirrorX + shell scene
			const complex = new SDFSculptor( { resolution: [ 28, 28, 28 ] } )
				.ellipsoid( 0.65, 0.55, 0.6 )
				.roundedBox( 0.7, 0.5, 0.6, 0.08, { position: [ 0.25, - 0.15, 0.1 ], rotationDeg: [ 15, - 22, 10 ], op: 'smoothUnion', smoothness: 0.14 } )
				.capsule( [ 0.45, 0.1, - 0.2 ], [ 0.55, 0.45, 0.15 ], 0.12, { op: 'smoothUnion', smoothness: 0.08, mirrorX: true } )
				.cylinder( 0.22, 1.3, { position: [ 0, 0.05, 0 ], rotationDeg: [ 90, 0, 0 ], op: 'smoothSubtract', smoothness: 0.06 } )
				.torus( 0.5, 0.1, { position: [ 0, - 0.3, 0 ], op: 'chamferUnion', smoothness: 0.05 } )
				.cone( 0.22, 0.06, 0.45, { position: [ 0, 0.58, - 0.05 ], op: 'smoothUnion', smoothness: 0.06 } )
				.plane( [ 0, - 1, 0 ], 0.55, { op: 'smoothIntersect', smoothness: 0.05 } );

			const jsBuild = complex.build( { useWasm: false } );
			const wasmBuild = complex.build( { useWasm: true } );

			assert.equal( jsBuild.backend, 'js' );
			assert.equal( wasmBuild.backend, 'wasm' );
			assert.equal( wasmBuild.vertexCount, jsBuild.vertexCount, 'WASM and JS vertex counts must match identically' );
			assert.equal( wasmBuild.triangleCount, jsBuild.triangleCount, 'WASM and JS triangle counts must match identically' );
			assert.equal( wasmBuild.quadCount, jsBuild.quadCount, 'WASM and JS quad counts must match identically' );

			const jsPos = jsBuild.geometry.attributes.position.array;
			const wPos = wasmBuild.geometry.attributes.position.array;
			const jsNorm = jsBuild.geometry.attributes.normal.array;
			const wNorm = wasmBuild.geometry.attributes.normal.array;
			const jsIdx = jsBuild.geometry.index.array;
			const wIdx = wasmBuild.geometry.index.array;

			let maxPosDiff = 0;
			let maxNormDiff = 0;

			for ( let i = 0; i < jsPos.length; i ++ ) {

				maxPosDiff = Math.max( maxPosDiff, Math.abs( wPos[ i ] - jsPos[ i ] ) );
				maxNormDiff = Math.max( maxNormDiff, Math.abs( wNorm[ i ] - jsNorm[ i ] ) );

			}

			assert.ok( maxPosDiff < 1e-4, `WASM vs JS maxPosDiff ${ maxPosDiff } exceeded 1e-4` );
			assert.ok( maxNormDiff < 1e-4, `WASM vs JS maxNormDiff ${ maxNormDiff } exceeded 1e-4` );
			assert.equal( wIdx.length, jsIdx.length );

			for ( let i = 0; i < jsIdx.length; i ++ ) {

				assert.equal( wIdx[ i ], jsIdx[ i ], `Index mismatch at ${ i }` );

			}

			// 2. Showcase preset SCIFI_HELMET parity check
			const helmetJS = buildSDFPreset( 'SCIFI_HELMET', { resolution: [ 28, 28, 30 ], useWasm: false } );
			const helmetWasm = buildSDFPreset( 'SCIFI_HELMET', { resolution: [ 28, 28, 30 ], useWasm: true } );

			assert.equal( helmetWasm.backend, 'wasm' );
			assert.equal( helmetWasm.vertexCount, helmetJS.vertexCount );
			assert.equal( helmetWasm.triangleCount, helmetJS.triangleCount );

			let helmetMaxDiff = 0;
			const hpJS = helmetJS.geometry.attributes.position.array;
			const hpW = helmetWasm.geometry.attributes.position.array;

			for ( let i = 0; i < hpJS.length; i ++ ) {

				helmetMaxDiff = Math.max( helmetMaxDiff, Math.abs( hpW[ i ] - hpJS[ i ] ) );

			}

			assert.ok( helmetMaxDiff < 1e-4, `SCIFI_HELMET WASM vs JS maxPosDiff ${ helmetMaxDiff } exceeded 1e-4` );

			// 3. bakeSDFVolume WASM vs JS parity
			const volJS = complex.bakeSDFVolume( { resolution: [ 14, 14, 14 ], useWasm: false } );
			const volWasm = complex.bakeSDFVolume( { resolution: [ 14, 14, 14 ], useWasm: true } );

			assert.equal( volJS.backend, 'js' );
			assert.equal( volWasm.backend, 'wasm' );
			assert.equal( volWasm.data.length, volJS.data.length );

			let maxSdfDiff = 0;

			for ( let i = 0; i < volJS.data.length; i ++ ) {

				maxSdfDiff = Math.max( maxSdfDiff, Math.abs( volWasm.data[ i ] - volJS.data[ i ] ) );

			}

			assert.ok( maxSdfDiff < 1e-5, `bakeSDFVolume WASM vs JS maxSdfDiff ${ maxSdfDiff } exceeded 1e-5` );

			// 4. Verify C ABI buffer overflow reports exact required counts for clean caller retry
			const enc = complex.encodeOps();
			const ptrOps = exp.wasm_alloc( enc.ops.byteLength );
			const ptrCounts = exp.wasm_alloc( 8 );
			const ptrTinyPos = exp.wasm_alloc( 4 * 3 * 4 );
			const ptrTinyNorm = exp.wasm_alloc( 4 * 3 * 4 );
			const ptrTinyIdx = exp.wasm_alloc( 6 * 4 );

			try {

				new Float32Array( exp.memory.buffer, ptrOps, enc.ops.length ).set( enc.ops );
				const b = enc.autoBounds;
				const status = exp.sdf_mesh_surface_nets(
					ptrOps, enc.opCount,
					b.min.x, b.min.y, b.min.z,
					b.max.x, b.max.y, b.max.z,
					28, 28, 28,
					4, 6,
					ptrTinyPos, ptrTinyNorm, ptrTinyIdx, ptrCounts
				);
				assert.equal( status, 0, 'undersized output buffer must return 0' );
				const req = new Uint32Array( exp.memory.buffer, ptrCounts, 2 );
				assert.equal( req[ 0 ], wasmBuild.vertexCount, 'overflow must still write exact required vertex count' );
				assert.equal( req[ 1 ], wasmBuild.triangleCount * 3, 'overflow must still write exact required index count' );

			} finally {

				exp.wasm_dealloc( ptrTinyIdx, 6 * 4 );
				exp.wasm_dealloc( ptrTinyNorm, 4 * 3 * 4 );
				exp.wasm_dealloc( ptrTinyPos, 4 * 3 * 4 );
				exp.wasm_dealloc( ptrCounts, 8 );
				exp.wasm_dealloc( ptrOps, enc.ops.byteLength );

			}

			jsBuild.geometry.dispose();
			wasmBuild.geometry.dispose();
			helmetJS.geometry.dispose();
			helmetWasm.geometry.dispose();
			volJS.texture.dispose();
			volWasm.texture.dispose();

		} finally {

			setSDFWasmBridge( null );
			assert.equal( getSDFWasmBridge(), null );
			setSDFWasmBridge( prevBridge );
			fs.rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

} );
