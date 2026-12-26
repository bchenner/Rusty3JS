import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	BoxGeometry,
	BufferAttribute,
	Color,
	DirectionalLight,
	Group,
	InstancedMesh,
	Matrix4,
	Mesh,
	MeshPhysicalMaterial,
	MeshStandardMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	PointLight,
	RectAreaLight,
	Scene,
	SphereGeometry,
	TorusGeometry
} from 'three';
import {
	AGX_PATH_TRACER_LOOKS,
	PATH_TRACER_ENVS,
	PATH_TRACER_MATERIALS,
	WebGPUPathTracer,
	buildBVH_SAH,
	extractSceneForPathTracing,
	generateDenoiserWGSL,
	generateDisplayWGSL,
	generatePathTracerWGSL,
	getPathTracerWasmBridge,
	intersectBVHRay,
	setPathTracerWasmBridge,
	traceReferenceCPU
} from '../../examples/jsm/cine/WebGPUPathTracer.js';

const INTERNAL_FLAG = 0x80000000;

/**
 * Deterministic LCG PRNG for reproducible ray-equivalence tests.
 *
 * @param {number} initialSeed - Initial 32-bit seed.
 * @return {Function} Next uniform float in `[ 0, 1 )`.
 */
function makeRng( initialSeed ) {

	let s = initialSeed >>> 0;
	return () => {

		s = ( Math.imul( s, 1664525 ) + 1013904223 ) >>> 0;
		return ( s >>> 8 ) / 16777216.0;

	};

}

/**
 * Brute-force Möller-Trumbore closest-hit reference intersector over flat triangle vertices.
 *
 * @param {Float32Array} verts - Flat triangle vertices (`triCount * 9`).
 * @param {number} triCount - Number of triangles.
 * @param {Array<number>} orig - Ray origin `[ x, y, z ]`.
 * @param {Array<number>} dir - Ray direction `[ x, y, z ]`.
 * @param {number} [tMin=1e-4] - Minimum hit distance.
 * @param {number} [tMax=1e30] - Maximum hit distance.
 * @return {?{ t: number, triIndex: number }} Closest hit or `null`.
 */
function bruteForceIntersect( verts, triCount, orig, dir, tMin = 1e-4, tMax = 1e30 ) {

	const [ ox, oy, oz ] = orig;
	const [ dx, dy, dz ] = dir;
	let bestT = tMax;
	let bestTri = - 1;

	for ( let ti = 0; ti < triCount; ti ++ ) {

		const p = ti * 9;
		const v0x = verts[ p ];
		const v0y = verts[ p + 1 ];
		const v0z = verts[ p + 2 ];
		const e1x = verts[ p + 3 ] - v0x;
		const e1y = verts[ p + 4 ] - v0y;
		const e1z = verts[ p + 5 ] - v0z;
		const e2x = verts[ p + 6 ] - v0x;
		const e2y = verts[ p + 7 ] - v0y;
		const e2z = verts[ p + 8 ] - v0z;

		const hx = dy * e2z - dz * e2y;
		const hy = dz * e2x - dx * e2z;
		const hz = dx * e2y - dy * e2x;

		const det = e1x * hx + e1y * hy + e1z * hz;
		if ( Math.abs( det ) < 1e-9 ) continue;

		const invDet = 1.0 / det;
		const sx = ox - v0x;
		const sy = oy - v0y;
		const sz = oz - v0z;
		const u = ( sx * hx + sy * hy + sz * hz ) * invDet;
		if ( u < - 1e-6 || u > 1.0 + 1e-6 ) continue;

		const qx = sy * e1z - sz * e1y;
		const qy = sz * e1x - sx * e1z;
		const qz = sx * e1y - sy * e1x;
		const v = ( dx * qx + dy * qy + dz * qz ) * invDet;
		if ( v < - 1e-6 || u + v > 1.0 + 1e-6 ) continue;

		const t = ( e2x * qx + e2y * qy + e2z * qz ) * invDet;
		if ( t > tMin && t < bestT ) {

			bestT = t;
			bestTri = ti;

		}

	}

	return bestTri >= 0 ? { t: bestT, triIndex: bestTri } : null;

}

/**
 * Verifies balanced delimiters `{}`, `()`, `[]` in a WGSL shader string.
 *
 * @param {string} code - Shader source.
 * @return {boolean} `true` if all delimiters are balanced.
 */
function hasBalancedDelimiters( code ) {

	const stack = [];
	const pairs = { '}': '{', ')': '(', ']': '[' };

	for ( let i = 0; i < code.length; i ++ ) {

		const ch = code[ i ];
		if ( ch === '{' || ch === '(' || ch === '[' ) {

			stack.push( ch );

		} else if ( ch === '}' || ch === ')' || ch === ']' ) {

			if ( stack.length === 0 || stack.pop() !== pairs[ ch ] ) return false;

		}

	}

	return stack.length === 0;

}

describe( 'WebGPUPathTracer — Presets & Catalogs', () => {

	it( 'exposes frozen environment, procedural material, and AgX look catalogs', () => {

		assert.equal( Object.isFrozen( PATH_TRACER_ENVS ), true );
		assert.equal( Object.isFrozen( PATH_TRACER_MATERIALS ), true );
		assert.equal( Object.isFrozen( AGX_PATH_TRACER_LOOKS ), true );

		const envKeys = [ 'GALLERY_STUDIO', 'GOLDEN_DAYLIGHT', 'DARK_DRAMATIC', 'OVERCAST_SOFT', 'NIGHT_ARCHITECTURAL' ];
		const seenIds = new Set();

		for ( const key of envKeys ) {

			assert.ok( PATH_TRACER_ENVS[ key ], `Missing environment preset ${ key }` );
			assert.equal( seenIds.has( PATH_TRACER_ENVS[ key ].id ), false );
			seenIds.add( PATH_TRACER_ENVS[ key ].id );

		}

		assert.equal( PATH_TRACER_MATERIALS.STANDARD, 0 );
		assert.equal( PATH_TRACER_MATERIALS.TRAVERTINE_ASHLAR, 1 );
		assert.equal( PATH_TRACER_MATERIALS.BOARD_CONCRETE, 2 );
		assert.equal( PATH_TRACER_MATERIALS.BRUSHED_METAL, 3 );
		assert.equal( PATH_TRACER_MATERIALS.DARK_WALNUT, 4 );
		assert.equal( PATH_TRACER_MATERIALS.HAMMERED_BRONZE, 5 );
		assert.equal( PATH_TRACER_MATERIALS.CARBON_TWILL, 6 );
		assert.equal( PATH_TRACER_MATERIALS.CHECKER_MARBLE, 7 );

		assert.ok( AGX_PATH_TRACER_LOOKS.BASE );
		assert.ok( AGX_PATH_TRACER_LOOKS.MEDIUM_HIGH_CONTRAST );
		assert.ok( AGX_PATH_TRACER_LOOKS.PUNCHY );
		assert.ok( AGX_PATH_TRACER_LOOKS.HIGH_CONTRAST );

	} );

} );

describe( 'WebGPUPathTracer — 12-Bin SAH-BVH Builder & Invariants', () => {

	it( 'handles empty, single-triangle, degenerate, NaN, and coincident-centroid inputs safely', () => {

		const empty = buildBVH_SAH( new Float32Array( 0 ), 0, 4 );
		assert.equal( empty.nodeCount, 0 );
		assert.equal( empty.triCount, 0 );
		assert.equal( intersectBVHRay( empty, new Float32Array( 0 ), [ 0, 0, 5 ], [ 0, 0, - 1 ] ), null );

		// Single triangle
		const singleVerts = new Float32Array( [ - 1, - 1, 0, 1, - 1, 0, 0, 1, 0 ] );
		const singleBvh = buildBVH_SAH( singleVerts, 1, 4 );
		assert.equal( singleBvh.nodeCount, 1 );
		assert.equal( singleBvh.nodesU32[ 7 ], 1 );
		const singleHit = intersectBVHRay( singleBvh, singleVerts, [ 0, 0, 3 ], [ 0, 0, - 1 ] );
		assert.ok( singleHit );
		assert.ok( Math.abs( singleHit.t - 3.0 ) < 1e-5 );

		// Coincident zero-area + NaN/Inf triangles
		const degCount = 16;
		const degVerts = new Float32Array( degCount * 9 );
		for ( let i = 0; i < 14; i ++ ) {

			degVerts.set( [ 2, 3, 4, 2, 3, 4, 2, 3, 4 ], i * 9 );

		}

		degVerts.set( [ NaN, 0, 0, Infinity, 1, 0, 0, - Infinity, 1 ], 14 * 9 );
		degVerts.set( [ - 2, - 2, 0, 2, - 2, 0, 0, 2, 0 ], 15 * 9 );

		const degBvh = buildBVH_SAH( degVerts, degCount, 2 );
		assert.ok( degBvh.nodeCount >= 1 && degBvh.nodeCount <= degCount * 2 );

		// Every AABB float must be finite
		for ( let n = 0; n < degBvh.nodeCount; n ++ ) {

			const b = n * 8;
			assert.ok( Number.isFinite( degBvh.nodes[ b ] ) );
			assert.ok( Number.isFinite( degBvh.nodes[ b + 1 ] ) );
			assert.ok( Number.isFinite( degBvh.nodes[ b + 2 ] ) );
			assert.ok( Number.isFinite( degBvh.nodes[ b + 4 ] ) );
			assert.ok( Number.isFinite( degBvh.nodes[ b + 5 ] ) );
			assert.ok( Number.isFinite( degBvh.nodes[ b + 6 ] ) );

		}

		// Valid triangle #15 must still be hit accurately
		const degHit = intersectBVHRay( degBvh, degVerts, [ 0, 0, 5 ], [ 0, 0, - 1 ] );
		assert.ok( degHit );
		assert.equal( degHit.triIndex, 15 );
		assert.ok( Math.abs( degHit.t - 5.0 ) < 1e-5 );

	} );

	it( 'preserves strict binary-tree, AABB enclosure, and complete triangle permutation invariants', () => {

		const scene = new Scene();
		const box = new Mesh( new BoxGeometry( 2, 2, 2 ), new MeshStandardMaterial() );
		box.position.set( - 2, 1, 0 );
		scene.add( box );

		const sphere = new Mesh( new SphereGeometry( 1.2, 16, 12 ), new MeshStandardMaterial() );
		sphere.position.set( 2, 1.2, - 1 );
		scene.add( sphere );

		const extracted = extractSceneForPathTracing( scene, { maxLeafTris: 4 } );
		const { bvh, triCount } = extracted;
		assert.ok( triCount > 100 );
		assert.ok( bvh.nodeCount > 1 && bvh.nodeCount <= triCount * 2 );

		const visitedTris = new Uint8Array( triCount );
		let leafCount = 0;
		let internalCount = 0;

		function validateNode( idx ) {

			const b = idx * 8;
			const minX = bvh.nodes[ b ];
			const minY = bvh.nodes[ b + 1 ];
			const minZ = bvh.nodes[ b + 2 ];
			const maxX = bvh.nodes[ b + 4 ];
			const maxY = bvh.nodes[ b + 5 ];
			const maxZ = bvh.nodes[ b + 6 ];
			assert.ok( minX <= maxX && minY <= maxY && minZ <= maxZ );

			const rightOrCount = bvh.nodesU32[ b + 7 ];
			if ( ( rightOrCount & INTERNAL_FLAG ) !== 0 ) {

				internalCount ++;
				const leftIdx = bvh.nodesU32[ b + 3 ];
				const rightIdx = ( rightOrCount & 0x7fffffff ) >>> 0;
				assert.ok( leftIdx < bvh.nodeCount && rightIdx < bvh.nodeCount );

				for ( const childIdx of [ leftIdx, rightIdx ] ) {

					const cb = childIdx * 8;
					assert.ok( bvh.nodes[ cb ] >= minX - 1e-5 );
					assert.ok( bvh.nodes[ cb + 1 ] >= minY - 1e-5 );
					assert.ok( bvh.nodes[ cb + 2 ] >= minZ - 1e-5 );
					assert.ok( bvh.nodes[ cb + 4 ] <= maxX + 1e-5 );
					assert.ok( bvh.nodes[ cb + 5 ] <= maxY + 1e-5 );
					assert.ok( bvh.nodes[ cb + 6 ] <= maxZ + 1e-5 );
					validateNode( childIdx );

				}

			} else {

				leafCount ++;
				const first = bvh.nodesU32[ b + 3 ];
				const cnt = rightOrCount;
				assert.ok( cnt >= 1 && cnt <= 4 );
				for ( let k = first; k < first + cnt; k ++ ) {

					const origIdx = bvh.triOrder[ k ];
					assert.ok( origIdx < triCount );
					assert.equal( visitedTris[ origIdx ], 0, `Duplicate triangle ${ origIdx } in BVH leaves` );
					visitedTris[ origIdx ] = 1;

				}

			}

		}

		validateNode( 0 );
		assert.equal( internalCount + leafCount, bvh.nodeCount );
		for ( let i = 0; i < triCount; i ++ ) {

			assert.equal( visitedTris[ i ], 1, `Missing triangle ${ i } in BVH leaves` );

		}

	} );

	it( 'matches brute-force Möller-Trumbore intersection across 500 random rays (< 1e-5 error)', () => {

		const scene = new Scene();
		const mat = new MeshStandardMaterial( { color: 0xcccccc } );

		const floor = new Mesh( new PlaneGeometry( 12, 12 ), mat );
		floor.rotation.x = - Math.PI / 2;
		scene.add( floor );

		const sphere = new Mesh( new SphereGeometry( 1.1, 16, 12 ), mat );
		sphere.position.set( - 1.5, 1.1, 0.5 );
		scene.add( sphere );

		const torus = new Mesh( new TorusGeometry( 0.9, 0.3, 10, 20 ), mat );
		torus.position.set( 1.6, 1.3, - 0.6 );
		torus.rotation.set( 0.4, 0.7, 0.0 );
		scene.add( torus );

		const inst = new InstancedMesh( new BoxGeometry( 0.6, 0.6, 0.6 ), mat, 12 );
		const m = new Matrix4();
		for ( let i = 0; i < 12; i ++ ) {

			const ang = ( i / 12 ) * Math.PI * 2;
			m.makeTranslation( Math.cos( ang ) * 3.2, 0.3 + ( i % 3 ) * 0.5, Math.sin( ang ) * 3.2 );
			inst.setMatrixAt( i, m );

		}

		inst.instanceMatrix.needsUpdate = true;
		scene.add( inst );

		const extracted = extractSceneForPathTracing( scene );
		const { bvh, rawTriVerts, triCount } = extracted;
		const rand = makeRng( 0x20260900 );
		let hitCount = 0;

		for ( let i = 0; i < 500; i ++ ) {

			const orig = [
				( rand() - 0.5 ) * 10.0,
				0.2 + rand() * 5.0,
				( rand() - 0.5 ) * 10.0
			];
			let dx = ( rand() - 0.5 ) * 2.0;
			let dy = ( rand() - 0.5 ) * 2.0 - 0.35;
			let dz = ( rand() - 0.5 ) * 2.0;
			const len = Math.hypot( dx, dy, dz ) || 1.0;
			dx /= len;
			dy /= len;
			dz /= len;

			const bvhHit = intersectBVHRay( bvh, rawTriVerts, orig, [ dx, dy, dz ], 1e-4, 1e30 );
			const bfHit = bruteForceIntersect( rawTriVerts, triCount, orig, [ dx, dy, dz ], 1e-4, 1e30 );

			if ( bfHit === null ) {

				assert.equal( bvhHit, null, `Ray ${ i } false positive hit in BVH` );

			} else {

				assert.ok( bvhHit !== null, `Ray ${ i } missed triangle ${ bfHit.triIndex } at t=${ bfHit.t }` );
				assert.ok(
					Math.abs( bvhHit.t - bfHit.t ) < 1e-5,
					`Ray ${ i } distance mismatch: bvh=${ bvhHit.t } vs bf=${ bfHit.t }`
				);
				hitCount ++;

			}

		}

		assert.ok( hitCount > 200, `Expected >200 ray hits across 500 rays, got ${ hitCount }` );

	} );

	it( 'supports optional Rust/WASM bridge registration and clean pure-JS fallback', () => {

		const verts = new Float32Array( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ] );
		let bridgeCalled = 0;

		try {

			setPathTracerWasmBridge( ( triVerts, triCount, maxLeaf ) => {

				bridgeCalled ++;
				assert.equal( triCount, 1 );
				assert.equal( maxLeaf, 4 );
				const jsRef = buildBVH_SAH_withoutBridge( triVerts, triCount, maxLeaf );
				return { nodes: jsRef.nodes, triOrder: jsRef.triOrder, nodeCount: jsRef.nodeCount };

			} );

			assert.ok( getPathTracerWasmBridge() !== null );
			const res = buildBVH_SAH( verts, 1, 4 );
			assert.equal( bridgeCalled, 1 );
			assert.equal( res.backend, 'wasm' );
			assert.equal( res.nodeCount, 1 );

			// Throwing bridge falls back transparently to pure JS
			setPathTracerWasmBridge( () => {

				throw new Error( 'Simulated WASM unavailability' );

			} );
			const fallback = buildBVH_SAH( verts, 1, 4 );
			assert.equal( fallback.backend, 'js' );
			assert.equal( fallback.nodeCount, 1 );

		} finally {

			setPathTracerWasmBridge( null );
			assert.equal( getPathTracerWasmBridge(), null );

		}

	} );

} );

/**
 * Helper used in WASM bridge mock test to compute JS reference nodes without recursion.
 *
 * @param {Float32Array} verts - Triangle vertices.
 * @param {number} count - Triangle count.
 * @param {number} maxLeaf - Leaf cap.
 * @return {Object} Pure-JS BVH result.
 */
function buildBVH_SAH_withoutBridge( verts, count, maxLeaf ) {

	const saved = getPathTracerWasmBridge();
	setPathTracerWasmBridge( null );
	try {

		return buildBVH_SAH( verts, count, maxLeaf );

	} finally {

		setPathTracerWasmBridge( saved );

	}

}

describe( 'WebGPUPathTracer — Scene, Material & Light Extraction', () => {

	it( 'extracts MeshPhysicalMaterial optical properties, procedural material IDs, InstancedMesh, hidden exclusion, and lights', () => {

		const scene = new Scene();

		// 1. Crystal glass sphere with Beer-Lambert attenuation & dispersion
		const glassMat = new MeshPhysicalMaterial( {
			name: 'crystal_vessel',
			color: 0xffffff,
			roughness: 0.04,
			metalness: 0.0,
			transmission: 0.96,
			ior: 1.52,
			clearcoat: 0.8,
			clearcoatRoughness: 0.05,
			attenuationColor: new Color( 0x44ccaa ),
			attenuationDistance: 1.8
		} );
		glassMat.userData.dispersion = 0.25;
		const glassSphere = new Mesh( new SphereGeometry( 0.8, 12, 8 ), glassMat );
		glassSphere.position.set( 0, 0.8, 0 );
		scene.add( glassSphere );

		// 2. Procedural materials (both name auto-detection and explicit userData)
		const travMat = new MeshStandardMaterial( { name: 'Roman_Travertine_Wall', color: 0xd8cdb8, roughness: 0.65 } );
		const walnutMat = new MeshStandardMaterial( { name: 'table_surface', color: 0x4c2d19, roughness: 0.35 } );
		walnutMat.userData.ptProcedural = 'DARK_WALNUT';
		const bronzeMat = new MeshStandardMaterial( { name: 'artisan_hammered_bronze', color: 0xb87333, metalness: 0.9, roughness: 0.28 } );
		const marbleMat = new MeshStandardMaterial( { name: 'gallery_marble_floor', color: 0xeeeeee, roughness: 0.12 } );

		scene.add( new Mesh( new BoxGeometry( 1, 2, 0.2 ), travMat ) );
		scene.add( new Mesh( new BoxGeometry( 2, 0.1, 1 ), walnutMat ) );
		scene.add( new Mesh( new BoxGeometry( 0.5, 0.5, 0.5 ), bronzeMat ) );
		scene.add( new Mesh( new PlaneGeometry( 8, 8 ), marbleMat ) );

		// 3. InstancedMesh with per-instance color tint
		const instMat = new MeshStandardMaterial( { name: 'brushed_titanium', color: 0xffffff, metalness: 0.95, roughness: 0.22 } );
		const instMesh = new InstancedMesh( new BoxGeometry( 0.4, 0.4, 0.4 ), instMat, 3 );
		const m = new Matrix4();
		for ( let i = 0; i < 3; i ++ ) {

			m.makeTranslation( i * 1.0 - 1.0, 0.2, 2.0 );
			instMesh.setMatrixAt( i, m );
			instMesh.setColorAt( i, new Color().setRGB( 0.9 - i * 0.2, 0.5, 0.3 + i * 0.2 ) );

		}

		scene.add( instMesh );

		// 4. Hidden group must be skipped completely
		const hiddenGroup = new Group();
		hiddenGroup.visible = false;
		hiddenGroup.add( new Mesh( new BoxGeometry( 10, 10, 10 ), new MeshStandardMaterial( { name: 'hidden_should_not_exist' } ) ) );
		scene.add( hiddenGroup );

		// 5. Physical RectAreaLight, DirectionalLight, PointLight, and Emissive mesh
		const rectLight = new RectAreaLight( 0xfff0dd, 12.0, 3.0, 2.0 );
		rectLight.position.set( 0, 4, 2 );
		rectLight.lookAt( 0, 0, 0 );
		scene.add( rectLight );

		const dirLight = new DirectionalLight( 0xffe4c4, 4.0 );
		dirLight.position.set( 5, 8, 4 );
		dirLight.userData.angularRadius = 0.03;
		scene.add( dirLight );

		const pointLight = new PointLight( 0x88bbff, 15.0 );
		pointLight.position.set( - 3, 2, 1 );
		pointLight.userData.radius = 0.22;
		scene.add( pointLight );

		const emMat = new MeshStandardMaterial( {
			name: 'neon_strip',
			color: 0x000000,
			emissive: new Color( 0xff8822 ),
			emissiveIntensity: 8.0
		} );
		const emPanel = new Mesh( new PlaneGeometry( 1.0, 0.2 ), emMat );
		emPanel.position.set( 0, 2.5, - 2 );
		scene.add( emPanel );

		const extracted = extractSceneForPathTracing( scene );

		// Hidden material excluded
		assert.equal( extracted.materialList.some( ( x ) => x.name === 'hidden_should_not_exist' ), false );

		// Verify crystal glass material fields
		const glassRec = extracted.materialList.find( ( x ) => x.name === 'crystal_vessel' );
		assert.ok( glassRec );
		assert.ok( Math.abs( glassRec.transmission - 0.96 ) < 1e-5 );
		assert.ok( Math.abs( glassRec.ior - 1.52 ) < 1e-5 );
		assert.ok( Math.abs( glassRec.clearcoat - 0.8 ) < 1e-5 );
		assert.ok( Math.abs( glassRec.attenuationDistance - 1.8 ) < 1e-5 );
		assert.ok( Math.abs( glassRec.dispersion - 0.25 ) < 1e-5 );
		assert.equal( glassRec.proceduralType, PATH_TRACER_MATERIALS.STANDARD );

		// Verify procedural material IDs
		assert.equal( extracted.materialList.find( ( x ) => x.name === 'Roman_Travertine_Wall' ).proceduralType, PATH_TRACER_MATERIALS.TRAVERTINE_ASHLAR );
		assert.equal( extracted.materialList.find( ( x ) => x.name === 'table_surface' ).proceduralType, PATH_TRACER_MATERIALS.DARK_WALNUT );
		assert.equal( extracted.materialList.find( ( x ) => x.name === 'artisan_hammered_bronze' ).proceduralType, PATH_TRACER_MATERIALS.HAMMERED_BRONZE );
		assert.equal( extracted.materialList.find( ( x ) => x.name === 'gallery_marble_floor' ).proceduralType, PATH_TRACER_MATERIALS.CHECKER_MARBLE );
		assert.equal( extracted.materialList.filter( ( x ) => x.name === 'brushed_titanium' ).length, 3 );
		assert.equal( extracted.materialList.find( ( x ) => x.name === 'brushed_titanium' ).proceduralType, PATH_TRACER_MATERIALS.BRUSHED_METAL );

		// Verify lights extraction
		const rectRec = extracted.lightList.find( ( l ) => l.typeName === 'RECT_AREA' );
		assert.ok( rectRec );
		assert.ok( Math.abs( rectRec.area - 6.0 ) < 1e-3, `Expected RectAreaLight area 6.0, got ${ rectRec.area }` );
		// Verify cross(uHalf, vHalf) aligns with emission normal (pointing downward toward origin)
		const cx = rectRec.uHalf[ 1 ] * rectRec.vHalf[ 2 ] - rectRec.uHalf[ 2 ] * rectRec.vHalf[ 1 ];
		const cy = rectRec.uHalf[ 2 ] * rectRec.vHalf[ 0 ] - rectRec.uHalf[ 0 ] * rectRec.vHalf[ 2 ];
		const cz = rectRec.uHalf[ 0 ] * rectRec.vHalf[ 1 ] - rectRec.uHalf[ 1 ] * rectRec.vHalf[ 0 ];
		const dotEmit = cx * rectRec.normal[ 0 ] + cy * rectRec.normal[ 1 ] + cz * rectRec.normal[ 2 ];
		assert.ok( dotEmit > 0.0, 'RectAreaLight cross(uHalf, vHalf) must align with emission normal' );
		assert.ok( rectRec.normal[ 1 ] < - 0.5, 'RectAreaLight looking at origin from y=4 must emit downward' );

		const dirRec = extracted.lightList.find( ( l ) => l.typeName === 'DIRECTIONAL' );
		assert.ok( dirRec );
		assert.ok( Math.abs( dirRec.radius - 0.03 ) < 1e-5 );
		const dLen = Math.hypot( dirRec.uHalf[ 0 ], dirRec.uHalf[ 1 ], dirRec.uHalf[ 2 ] );
		assert.ok( Math.abs( dLen - 1.0 ) < 1e-5 );

		const ptRec = extracted.lightList.find( ( l ) => l.typeName === 'POINT' );
		assert.ok( ptRec );
		assert.ok( Math.abs( ptRec.radius - 0.22 ) < 1e-5 );

		const emRecs = extracted.lightList.filter( ( l ) => l.typeName === 'EMISSIVE_TRI' );
		assert.ok( emRecs.length >= 2 );

		// Verify smooth normals on unit sphere are unit-length
		for ( let k = 0; k < extracted.triCount; k ++ ) {

			const sb = k * 16;
			const n0Len = Math.hypot( extracted.triShade[ sb ], extracted.triShade[ sb + 1 ], extracted.triShade[ sb + 2 ] );
			const n1Len = Math.hypot( extracted.triShade[ sb + 4 ], extracted.triShade[ sb + 5 ], extracted.triShade[ sb + 6 ] );
			const n2Len = Math.hypot( extracted.triShade[ sb + 8 ], extracted.triShade[ sb + 9 ], extracted.triShade[ sb + 10 ] );
			assert.ok( Math.abs( n0Len - 1.0 ) < 1e-3 );
			assert.ok( Math.abs( n1Len - 1.0 ) < 1e-3 );
			assert.ok( Math.abs( n2Len - 1.0 ) < 1e-3 );

		}

	} );

} );

describe( 'WebGPUPathTracer — WGSL Shader Generation & Static Safety Invariants', () => {

	it( 'generates syntactically balanced, zero-NaN-guarded WGSL shaders within WebGPU baseline storage limits', () => {

		const ptWGSL = generatePathTracerWGSL();
		const dnWGSL = generateDenoiserWGSL();
		const dispWGSL = generateDisplayWGSL();

		const shaders = [
			[ 'PathTracer', ptWGSL ],
			[ 'Denoiser', dnWGSL ],
			[ 'Display', dispWGSL ]
		];

		for ( const [ label, src ] of shaders ) {

			assert.ok( src.length > 500, `${ label } WGSL unexpectedly short` );
			assert.equal( src.includes( 'undefined' ), false, `${ label } WGSL contains "undefined"` );
			assert.equal( src.includes( 'NaN' ), false, `${ label } WGSL contains "NaN"` );
			assert.equal( hasBalancedDelimiters( src ), true, `${ label } WGSL has unbalanced delimiters` );

			// Verify zero reversed smoothstep(low, high, x) where numeric literal low >= high
			const smoothMatches = [ ...src.matchAll( /smoothstep\(\s*([+-]?\d*\.?\d+)\s*,\s*([+-]?\d*\.?\d+)\s*,/g ) ];
			for ( const m of smoothMatches ) {

				const low = Number( m[ 1 ] );
				const high = Number( m[ 2 ] );
				assert.ok( low < high, `${ label } WGSL has invalid reversed smoothstep(${ low }, ${ high }, ...)` );

			}

			// Verify storage buffer count <= 8 (WebGPU baseline spec guarantee)
			const storageBindings = src.match( /var<storage/g ) || [];
			assert.ok( storageBindings.length <= 8, `${ label } WGSL exceeds 8 storage buffers (${ storageBindings.length })` );

		}

		// Path tracer required features
		assert.ok( ptWGSL.includes( '@compute @workgroup_size( 8, 8, 1 )' ) );
		assert.ok( ptWGSL.includes( 'sampleGGX_VNDF' ) );
		assert.ok( ptWGSL.includes( 'misPowerHeuristic' ) );
		assert.ok( ptWGSL.includes( 'fresnelDielectric' ) );
		assert.ok( ptWGSL.includes( 'evalProceduralMaterial' ) );
		assert.ok( ptWGSL.includes( 'traceBVHClosest' ) );
		assert.ok( ptWGSL.includes( 'traceShadowTransmittance' ) );
		assert.ok( ptWGSL.includes( 'intersectAreaLights' ) );
		assert.ok( ptWGSL.includes( 'gbufAlbedo' ) );
		assert.ok( ptWGSL.includes( 'gbufNormalDepth' ) );

		// Denoiser required features (including var-declared array for dynamic indexing in Tint/Dawn)
		assert.ok( dnWGSL.includes( '@compute @workgroup_size( 8, 8, 1 )' ) );
		assert.ok( dnWGSL.includes( 'var kernel = array<f32, 3>' ) );
		assert.ok( dnWGSL.includes( 'gbufAlbedo' ) );
		assert.ok( dnWGSL.includes( 'gbufNormalDepth' ) );

		// Display AgX shader required features
		assert.ok( dispWGSL.includes( '@vertex' ) );
		assert.ok( dispWGSL.includes( '@fragment' ) );
		assert.ok( dispWGSL.includes( 'evaluateBlenderAgX' ) );
		assert.ok( dispWGSL.includes( 'agxDefaultContrastApprox' ) );

	} );

} );

describe( 'WebGPUPathTracer — Pure-JS CPU Reference Path Tracer & Lifecycle', () => {

	it( 'renders a valid, finite, physically lit & shadowed studio image via traceReferenceCPU', () => {

		const scene = new Scene();

		// Matte studio floor
		const floor = new Mesh(
			new PlaneGeometry( 16, 16 ),
			new MeshStandardMaterial( { color: 0xd0d0d0, roughness: 0.7 } )
		);
		floor.rotation.x = - Math.PI / 2;
		scene.add( floor );

		// Opaque occluder box casting a crisp shadow onto the floor
		const blocker = new Mesh(
			new BoxGeometry( 1.6, 1.8, 1.6 ),
			new MeshStandardMaterial( { color: 0xb8553a, roughness: 0.45 } )
		);
		blocker.position.set( - 0.8, 0.9, 0.0 );
		scene.add( blocker );

		// Refractive crystal glass sphere
		const crystal = new Mesh(
			new SphereGeometry( 0.75, 16, 12 ),
			new MeshPhysicalMaterial( {
				color: 0xffffff,
				roughness: 0.05,
				transmission: 0.95,
				ior: 1.5,
				attenuationColor: new Color( 0x88ddff )
			} )
		);
		crystal.position.set( 1.4, 0.75, 0.4 );
		scene.add( crystal );

		// Strong overhead directional light angled from +X/+Y so shadow falls toward -X
		const sun = new DirectionalLight( 0xfff2e0, 5.0 );
		sun.position.set( 6, 8, 3 );
		scene.add( sun );

		const camera = new PerspectiveCamera( 45, 32 / 24, 0.1, 100 );
		camera.position.set( 0, 3.2, 6.2 );
		camera.lookAt( 0, 0.7, 0 );

		const extracted = extractSceneForPathTracing( scene );
		const res = traceReferenceCPU( extracted, camera, {
			width: 32,
			height: 24,
			samples: 6,
			maxBounces: 3,
			exposure: 1.0,
			agxLook: 'MEDIUM_HIGH_CONTRAST'
		} );

		assert.equal( res.hdr.length, 32 * 24 * 4 );
		assert.equal( res.rgba.length, 32 * 24 * 4 );
		assert.ok( res.hitRatio > 0.5, `Expected >50% primary hits, got ${ res.hitRatio }` );
		assert.ok( res.meanLuminance > 0.15 && res.meanLuminance < 0.95, `Unexpected mean luminance: ${ res.meanLuminance }` );

		// Zero NaN/Inf invariants across all pixels
		for ( let i = 0; i < res.hdr.length; i ++ ) {

			assert.ok( Number.isFinite( res.hdr[ i ] ), `Non-finite HDR value at index ${ i }` );
			assert.ok( res.hdr[ i ] >= 0.0 );

		}

		for ( let i = 3; i < res.rgba.length; i += 4 ) {

			assert.equal( res.rgba[ i ], 255 );

		}

		// Monotonic brightness response: increasing sun intensity increases mean luminance
		sun.intensity = 14.0;
		const brighter = traceReferenceCPU( extractSceneForPathTracing( scene ), camera, {
			width: 32,
			height: 24,
			samples: 4,
			maxBounces: 2
		} );
		assert.ok( brighter.meanLuminance > res.meanLuminance, 'Higher light intensity must increase scene luminance' );

	} );

	it( 'traces vertex colours like the same colour of the material', () => {

		const camera = new PerspectiveCamera( 45, 1, 0.1, 100 );
		camera.position.set( 0, 2, 5 );
		camera.lookAt( 0, 0, 0 );

		const trace = ( material, r, g, b ) => {

			const geometry = new BoxGeometry( 2, 2, 2 );
			geometry.setAttribute( 'color', new BufferAttribute( Float32Array.from( { length: 72 }, ( _, i ) => [ r, g, b ][ i % 3 ] ), 3 ) );

			const scene = new Scene();
			scene.add( new Mesh( geometry, material ) );
			return traceReferenceCPU( extractSceneForPathTracing( scene ), camera, { width: 16, height: 16, samples: 4, maxBounces: 3 } ).hdr;

		};

		const same = trace( new MeshStandardMaterial( { color: new Color( 0.2, 0.25, 0.8 ) } ), 1, 0.5, 0.25 );
		const painted = trace( new MeshStandardMaterial( { color: new Color( 0.2, 0.5, 1 ), vertexColors: true } ), 1, 0.5, 0.8 );
		assert.ok( painted.every( ( value, i ) => Math.abs( value - same[ i ] ) < 1e-5 ) );

	} );

	it( 'executes full WebGPUPathTracer pipeline lifecycle cleanly against a mock GPUDevice', async () => {

		const scene = new Scene();
		scene.add( new Mesh( new BoxGeometry( 1, 1, 1 ), new MeshStandardMaterial( { color: 0xccaa88 } ) ) );
		scene.add( new RectAreaLight( 0xffffff, 8.0, 2, 2 ) );

		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camera.position.set( 0, 1.5, 4 );
		camera.lookAt( 0, 0, 0 );

		const stats = {
			computeDispatches: 0,
			renderDraws: 0,
			submits: 0,
			buffersCreated: 0,
			buffersDestroyed: 0
		};

		const mockDevice = {
			createShaderModule: ( desc ) => ( { label: desc.label } ),
			createComputePipeline: ( desc ) => ( {
				label: desc.label,
				getBindGroupLayout: () => ( {} )
			} ),
			createRenderPipeline: ( desc ) => ( {
				label: desc.label,
				getBindGroupLayout: () => ( {} )
			} ),
			createBuffer: ( desc ) => {

				stats.buffersCreated ++;
				const data = new ArrayBuffer( desc.size );
				return {
					label: desc.label,
					size: desc.size,
					destroy: () => {

						stats.buffersDestroyed ++;

					},
					mapAsync: async () => {},
					getMappedRange: () => data,
					unmap: () => {}
				};

			},
			createBindGroup: () => ( {} ),
			createCommandEncoder: () => ( {
				beginComputePass: () => ( {
					setPipeline: () => {},
					setBindGroup: () => {},
					dispatchWorkgroups: () => {

						stats.computeDispatches ++;

					},
					end: () => {}
				} ),
				beginRenderPass: () => ( {
					setPipeline: () => {},
					setBindGroup: () => {},
					draw: () => {

						stats.renderDraws ++;

					},
					end: () => {}
				} ),
				copyBufferToBuffer: () => {},
				finish: () => ( {} )
			} ),
			queue: {
				writeBuffer: () => {},
				submit: () => {

					stats.submits ++;

				},
				onSubmittedWorkDone: async () => {}
			}
		};

		const mockContext = {
			getCurrentTexture: () => ( {
				createView: () => ( {} )
			} )
		};

		const mockRenderer = {
			backend: {
				device: mockDevice,
				context: mockContext,
				utils: { getPreferredCanvasFormat: () => 'bgra8unorm' }
			},
			domElement: {}
		};

		// Inject WebGPU global flags for Node environment if missing
		const prevBufUsage = globalThis.GPUBufferUsage;
		const prevMapMode = globalThis.GPUMapMode;
		if ( ! globalThis.GPUBufferUsage ) {

			globalThis.GPUBufferUsage = { UNIFORM: 64, STORAGE: 128, COPY_SRC: 4, COPY_DST: 8, MAP_READ: 1 };

		}

		if ( ! globalThis.GPUMapMode ) {

			globalThis.GPUMapMode = { READ: 1 };

		}

		try {

			const pt = new WebGPUPathTracer( mockRenderer, scene, camera, {
				width: 64,
				height: 36,
				samplesPerDispatch: 2,
				denoise: true,
				denoisePasses: 4,
				agxLook: 'MEDIUM_HIGH_CONTRAST',
				environment: 'GALLERY_STUDIO'
			} );

			// Light that rough metals return in one bounce: roughness by row, view angle by column
			const energy = pt._ptUniformF32.subarray( 44, 300 );
			assert.equal( pt._ptUniformF32.length, 556 );
			assert.ok( Math.abs( energy[ 255 ] - ( 1 - Math.log( 2 ) ) ) < 1e-3, 'roughness 1, straight view' );
			assert.ok( energy[ 15 ] > 0.999 && energy.every( ( e ) => e > 0.3 && e <= 1 ) );

			// The part of it from flat angles: nearly all for a mirror, little for a rough surface, whose facets are not seen flat
			const flat = pt._ptUniformF32.subarray( 300 );
			assert.ok( flat[ 0 ] > 0.8 && flat[ 240 ] < 0.1 && flat[ 15 ] < 1e-6 );
			assert.ok( flat.every( ( e, i ) => e >= 0 && e <= energy[ i ] ) );

			const synced = pt.syncScene( scene );
			assert.equal( synced.triCount, 12 );
			assert.equal( synced.lightCount, 1 );

			const progressEvents = [];
			const res = await pt.renderSamples( 8, {
				onProgress: ( ev ) => progressEvents.push( ev )
			} );

			assert.equal( res.samples, 8 );
			assert.equal( res.denoised, true );
			assert.equal( progressEvents.length, 4 );
			// 4 path-tracing dispatches + 4 denoiser passes with one before and one after them = 10 compute dispatches
			assert.equal( stats.computeDispatches, 10 );
			assert.equal( pt._halfCount, 4, 'half of the samples are summed on their own' );
			await pt.renderSamples( 1, { reset: false } );
			await pt.renderSamples( 1, { reset: false } );
			pt.dispatchBatch( 3 );
			assert.deepEqual( [ pt.sampleCount, pt._halfCount ], [ 13, 7 ], 'also of samples that follow' );
			// AgX display blits
			assert.equal( stats.renderDraws, 3 );

			const pixels = await pt.renderToRGBA();
			assert.equal( pixels.length, 64 * 36 * 4 );

			// Motion blur: each half of the samples covers the exposure
			const times = [], box = scene.children[ 0 ], places = [];
			const upload = pt._uploadSceneBuffers;
			pt._uploadSceneBuffers = function () {

				places.push( this.sceneData.triPos[ 0 ] );
				upload.call( this );

			};

			const shutter = ( t ) => {

				times.push( t );
				box.position.x = 100 * t;

			};

			await pt.renderSamples( 24, { shutter, shutterSteps: 8 } );
			assert.deepEqual( times, [ 0, 4, 2, 6, 1, 5, 3, 7 ].map( ( i ) => ( i + 0.5 ) / 8 ) );
			assert.deepEqual( places.map( Math.round ), times.map( ( t ) => Math.round( 100 * t + places[ 0 ] - 100 * times[ 0 ] ) ) );
			assert.equal( pt.sampleCount, 24 );

			await pt.renderSamples( 4, { shutter: () => false } );
			assert.equal( places.length, 8, 'only the camera moved' );

			times.length = 0;
			await pt.renderSamples( 16, { shutter } );
			assert.equal( times.length, 16, 'at most one step per sample' );
			pt._uploadSceneBuffers = upload;

			pt.setEnvironment( 'GOLDEN_DAYLIGHT', true );
			assert.equal( pt.environment, 'GOLDEN_DAYLIGHT' );
			assert.equal( pt.sampleCount, 0 );

			pt.setSize( 32, 18 );
			assert.equal( pt.width, 32 );
			assert.equal( pt.height, 18 );

			pt.dispose();
			assert.ok( stats.buffersDestroyed > 0 );

		} finally {

			if ( prevBufUsage === undefined ) delete globalThis.GPUBufferUsage;
			else globalThis.GPUBufferUsage = prevBufUsage;
			if ( prevMapMode === undefined ) delete globalThis.GPUMapMode;
			else globalThis.GPUMapMode = prevMapMode;

		}

	} );

} );
