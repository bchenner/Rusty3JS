import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Box3,
	MeshStandardMaterial,
	Raycaster,
	Vector3
} from 'three';

import {
	TERRAIN_PRESETS,
	buildTerrain,
	sampleTerrainHeight,
	sampleTerrainNormal
} from '../../examples/jsm/scene/TerrainGenerator.js';

import {
	PROP_CATALOG,
	StudioPropKit,
	buildDesk,
	buildChair,
	buildBookshelf,
	buildLamp,
	buildMonitor,
	buildStylizedTree,
	buildStreetLamp,
	buildStylizedCar,
	buildCrate,
	buildPlantPot
} from '../../examples/jsm/scene/StudioPropKit.js';

import { applyStudioMaterialsByRole } from '../../examples/jsm/cine/MaterialLibrary.js';

const EXPECTED_TERRAIN_PRESETS = [
	'ROLLING_HILLS',
	'COASTAL_ISLAND',
	'ALPINE_RIDGE',
	'CANYON_MESA',
	'STUDIO_PLINTH'
];

const EXPECTED_PROP_CATALOG = [
	'buildDesk',
	'buildChair',
	'buildBookshelf',
	'buildLamp',
	'buildMonitor',
	'buildStylizedTree',
	'buildStreetLamp',
	'buildStylizedCar',
	'buildCrate',
	'buildPlantPot'
];

const VALID_PROP_ROLES = new Set( [
	'wood',
	'metal',
	'fabric',
	'glass',
	'emissive',
	'foliage',
	'plastic',
	'concrete'
] );

function collectMeshes( root ) {

	const meshes = [];
	root.traverse( ( obj ) => {

		if ( obj.isMesh ) meshes.push( obj );

	} );
	return meshes;

}

describe( 'Rusty3JS TerrainGenerator', () => {

	it( 'exports deeply frozen TERRAIN_PRESETS with all 5 presets', () => {

		assert.strictEqual( Object.isFrozen( TERRAIN_PRESETS ), true );
		assert.deepStrictEqual( Object.keys( TERRAIN_PRESETS ), EXPECTED_TERRAIN_PRESETS );

		for ( const key of EXPECTED_TERRAIN_PRESETS ) {

			const preset = TERRAIN_PRESETS[ key ];
			assert.ok( preset, `Missing terrain preset ${ key }` );
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.strictEqual( Object.isFrozen( preset.palette ), true );
			assert.ok( preset.heightScale > 0 );
			assert.ok( preset.octaves >= 1 );

		}

		assert.throws( () => buildTerrain( { preset: 'VOLCANIC_MOON' } ), /Unknown terrain preset/ );
		assert.throws( () => buildTerrain( { preset: '' } ), /non-empty string/ );

	} );

	it( 'all 5 TERRAIN_PRESETS are deterministic for identical seeds and vary for different seeds', () => {

		for ( const preset of EXPECTED_TERRAIN_PRESETS ) {

			const t1 = buildTerrain( { preset, width: 32, depth: 32, segmentsX: 24, segmentsZ: 24, seed: 101 } );
			const t2 = buildTerrain( { preset, width: 32, depth: 32, segmentsX: 24, segmentsZ: 24, seed: 101 } );
			const tDiff = buildTerrain( { preset, width: 32, depth: 32, segmentsX: 24, segmentsZ: 24, seed: 999 } );

			const pos1 = t1.geometry.getAttribute( 'position' ).array;
			const pos2 = t2.geometry.getAttribute( 'position' ).array;
			const posDiff = tDiff.geometry.getAttribute( 'position' ).array;
			const col1 = t1.geometry.getAttribute( 'color' ).array;
			const col2 = t2.geometry.getAttribute( 'color' ).array;

			assert.strictEqual( pos1.length, pos2.length );
			assert.deepStrictEqual( Array.from( pos1 ), Array.from( pos2 ), `${ preset } positions must be deterministic` );
			assert.deepStrictEqual( Array.from( col1 ), Array.from( col2 ), `${ preset } vertex colors must be deterministic` );

			let maxDiff = 0;

			for ( let i = 1; i < pos1.length; i += 3 ) {

				const d = Math.abs( pos1[ i ] - posDiff[ i ] );
				if ( d > maxDiff ) maxDiff = d;

			}

			assert.ok( maxDiff > 1e-2, `${ preset } should vary across seeds (maxDiff=${ maxDiff })` );

			t1.dispose();
			t2.dispose();
			tDiff.dispose();

		}

	} );

	it( 'populates valid altitude, slope, and biome color attributes in [0, 1] for all 5 presets', () => {

		for ( const preset of EXPECTED_TERRAIN_PRESETS ) {

			const terrain = buildTerrain( { preset, width: 40, depth: 40, segmentsX: 32, segmentsZ: 32, seed: 42 } );
			const geo = terrain.geometry;

			assert.ok( geo.index, `${ preset } must be indexed BufferGeometry` );
			assert.ok( geo.getAttribute( 'position' ) );
			assert.ok( geo.getAttribute( 'normal' ) );
			assert.ok( geo.getAttribute( 'uv' ) );

			const altAttr = geo.getAttribute( 'altitude' );
			const slopeAttr = geo.getAttribute( 'slope' );
			const colorAttr = geo.getAttribute( 'color' );

			assert.ok( altAttr && altAttr.array instanceof Float32Array, `${ preset } altitude must be Float32Array` );
			assert.ok( slopeAttr && slopeAttr.array instanceof Float32Array, `${ preset } slope must be Float32Array` );
			assert.ok( colorAttr && colorAttr.array instanceof Float32Array, `${ preset } color must be Float32Array` );

			let minAlt = Infinity;
			let maxAlt = - Infinity;
			let maxSlope = - Infinity;

			for ( let i = 0; i < altAttr.count; i ++ ) {

				const a = altAttr.array[ i ];
				const s = slopeAttr.array[ i ];

				assert.ok( Number.isFinite( a ) && a >= 0 && a <= 1, `${ preset } altitude[${ i }]=${ a } out of [0, 1]` );
				assert.ok( Number.isFinite( s ) && s >= 0 && s <= 1, `${ preset } slope[${ i }]=${ s } out of [0, 1]` );

				if ( a < minAlt ) minAlt = a;
				if ( a > maxAlt ) maxAlt = a;
				if ( s > maxSlope ) maxSlope = s;

			}

			for ( let i = 0; i < colorAttr.array.length; i ++ ) {

				const c = colorAttr.array[ i ];
				assert.ok( Number.isFinite( c ) && c >= 0 && c <= 1, `${ preset } color[${ i }]=${ c } out of [0, 1]` );

			}

			assert.ok( minAlt <= 1e-5 && maxAlt >= 1 - 1e-5, `${ preset } altitude should span [0, 1]` );
			assert.ok( maxSlope > 0.01, `${ preset } should exhibit non-zero terrain slope` );
			assert.ok( terrain.maxHeight > terrain.minHeight );
			assert.strictEqual( terrain.mesh.material.vertexColors, true );

			terrain.dispose();

		}

	} );

	it( 'sampleHeight matches every rendered mesh vertex to < 1e-5 and sampleNormal returns unit upward normals reusing target', () => {

		for ( const preset of EXPECTED_TERRAIN_PRESETS ) {

			const terrain = buildTerrain( { preset, width: 48, depth: 36, segmentsX: 28, segmentsZ: 24, seed: 77 } );
			const pos = terrain.geometry.getAttribute( 'position' );
			const scratch = new Vector3();

			for ( let i = 0; i < pos.count; i ++ ) {

				const vx = pos.getX( i );
				const vy = pos.getY( i );
				const vz = pos.getZ( i );

				const sampledY = terrain.sampleHeight( vx, vz );
				const standaloneY = sampleTerrainHeight( terrain.heightField, vx, vz );

				assert.ok(
					Math.abs( sampledY - vy ) < 1e-5,
					`${ preset } vertex ${ i } height mismatch: sampled=${ sampledY }, vertex=${ vy }`
				);
				assert.strictEqual( sampledY, standaloneY );

			}

			// Verify interior sub-cell triangle queries match Raycaster hits and reuse target vector
			terrain.mesh.updateMatrixWorld( true );
			const raycaster = new Raycaster();
			const rayOrigin = new Vector3();
			const rayDown = new Vector3( 0, - 1, 0 );

			const probes = [
				[ - 17.3, - 11.4 ],
				[ 0.13, - 0.27 ],
				[ 9.82, 7.64 ],
				[ 23.9, 17.9 ],
				[ - 99.0, 99.0 ] // out-of-bounds clamped query
			];

			for ( const [ px, pz ] of probes ) {

				const h = terrain.sampleHeight( px, pz );
				assert.ok( Number.isFinite( h ), `${ preset } sampled height finite at (${ px }, ${ pz })` );

				if ( Math.abs( px ) <= 24 && Math.abs( pz ) <= 18 ) {

					rayOrigin.set( px, 100, pz );
					raycaster.set( rayOrigin, rayDown );
					const hits = raycaster.intersectObject( terrain.mesh );
					assert.ok( hits.length > 0, `${ preset } raycast should hit mesh at (${ px }, ${ pz })` );
					assert.ok(
						Math.abs( hits[ 0 ].point.y - h ) < 1e-5,
						`${ preset } sub-cell sampleHeight must match Raycaster hit (${ h } vs ${ hits[ 0 ].point.y })`
					);

				}

				const ret = terrain.sampleNormal( px, pz, scratch );
				assert.strictEqual( ret, scratch, 'sampleNormal must populate and return supplied target' );
				assert.ok( Math.abs( ret.length() - 1.0 ) < 1e-5, `${ preset } normal must be unit length (${ ret.length() })` );
				assert.ok( ret.y > 0, `${ preset } normal must point upward (y=${ ret.y })` );

				const standaloneN = sampleTerrainNormal( terrain, px, pz );
				assert.ok( standaloneN.distanceTo( ret ) < 1e-6 );

			}

			// Also verify analytical triangle-normal fallback when normals array is omitted
			const rawField = { ...terrain.heightField, normals: null };
			const fallbackN = sampleTerrainNormal( rawField, 2.3, - 4.1, scratch );
			assert.strictEqual( fallbackN, scratch );
			assert.ok( Math.abs( fallbackN.length() - 1.0 ) < 1e-5 );
			assert.ok( fallbackN.y > 0 );

			terrain.dispose();

		}

	} );

	it( 'COASTAL_ISLAND edges fall off strictly below center peak and seaLevel', () => {

		const island = buildTerrain( {
			preset: 'COASTAL_ISLAND',
			width: 60,
			depth: 60,
			segmentsX: 48,
			segmentsZ: 48,
			seaLevel: 0.0,
			seed: 42
		} );

		const centerY = island.sampleHeight( 0, 0 );
		const edgePoints = [
			[ - 30, 0 ],
			[ 30, 0 ],
			[ 0, - 30 ],
			[ 0, 30 ],
			[ - 30, - 30 ],
			[ 30, 30 ],
			[ - 30, 30 ],
			[ 30, - 30 ]
		];

		assert.ok( centerY > 1.5, `COASTAL_ISLAND center peak should rise well above seaLevel, got ${ centerY }` );

		for ( const [ ex, ez ] of edgePoints ) {

			const edgeY = island.sampleHeight( ex, ez );
			assert.ok( edgeY < 0.0, `COASTAL_ISLAND edge (${ ex }, ${ ez }) should sink below seaLevel, got ${ edgeY }` );
			assert.ok( edgeY < centerY - 2.0, `COASTAL_ISLAND edge (${ ex }, ${ ez })=${ edgeY } must fall below center=${ centerY }` );

		}

		island.dispose();

	} );

	it( 'supports custom material without disposing caller material, vertexColors=false, and idempotent dispose()', () => {

		const customMat = new MeshStandardMaterial( { color: 0x557799 } );
		let customDisposed = false;
		const origDispose = customMat.dispose.bind( customMat );
		customMat.dispose = () => {

			customDisposed = true;
			origDispose();

		};

		const terrain = buildTerrain( {
			preset: 'STUDIO_PLINTH',
			segmentsX: 16,
			segmentsZ: 16,
			vertexColors: false,
			material: customMat
		} );

		assert.strictEqual( terrain.mesh.material, customMat );
		assert.strictEqual( terrain.geometry.getAttribute( 'color' ), undefined );

		terrain.dispose();
		terrain.dispose(); // idempotent
		assert.strictEqual( customDisposed, false, 'Caller-supplied material must not be disposed by terrain.dispose()' );

		origDispose();

	} );

} );

describe( 'Rusty3JS StudioPropKit', () => {

	it( 'exports frozen PROP_CATALOG matching all 10 builders on StudioPropKit and named exports', () => {

		assert.strictEqual( Object.isFrozen( PROP_CATALOG ), true );
		assert.strictEqual( Object.isFrozen( StudioPropKit ), true );
		assert.deepStrictEqual( PROP_CATALOG, EXPECTED_PROP_CATALOG );

		const namedMap = {
			buildDesk,
			buildChair,
			buildBookshelf,
			buildLamp,
			buildMonitor,
			buildStylizedTree,
			buildStreetLamp,
			buildStylizedCar,
			buildCrate,
			buildPlantPot
		};

		for ( const name of PROP_CATALOG ) {

			assert.strictEqual( typeof StudioPropKit[ name ], 'function', `StudioPropKit.${ name } must be a function` );
			assert.strictEqual( StudioPropKit[ name ], namedMap[ name ], `StudioPropKit.${ name } must match named export` );

		}

	} );

	it( 'all 10 builders produce multi-part grounded props (min.y in [-0.02, 0.02]) with valid role tags, bounds, shadow flags, and clean dispose()', () => {

		const box = new Box3();
		const size = new Vector3();

		for ( const builderName of PROP_CATALOG ) {

			const builder = StudioPropKit[ builderName ];
			const prop = builder( { seed: 7 } );

			assert.strictEqual( prop.isGroup, true, `${ builderName } must return a Group` );
			assert.strictEqual( prop.position.y, 0, `${ builderName } must leave root group.position.y at 0` );
			assert.strictEqual( typeof prop.userData.propType, 'string' );
			assert.ok( prop.userData.bounds, `${ builderName } must populate userData.bounds` );
			assert.strictEqual( typeof prop.dispose, 'function', `${ builderName } must expose dispose()` );

			const meshes = collectMeshes( prop );
			assert.ok( meshes.length >= 4, `${ builderName } must be multi-part (found ${ meshes.length } meshes)` );

			for ( const mesh of meshes ) {

				assert.ok(
					VALID_PROP_ROLES.has( mesh.userData.role ),
					`${ builderName } mesh "${ mesh.name }" has invalid role "${ mesh.userData.role }"`
				);
				assert.strictEqual( mesh.castShadow, true, `${ builderName } mesh "${ mesh.name }" castShadow default` );
				assert.strictEqual( mesh.receiveShadow, true, `${ builderName } mesh "${ mesh.name }" receiveShadow default` );

			}

			prop.updateMatrixWorld( true );
			box.setFromObject( prop );
			box.getSize( size );

			assert.ok(
				box.min.y >= - 0.02 && box.min.y <= 0.02,
				`${ builderName } base must sit at y=0 (min.y=${ box.min.y })`
			);
			assert.ok( size.x > 0.1 && size.y > 0.2 && size.z > 0.1, `${ builderName } must have non-trivial dimensions` );
			assert.ok( Math.abs( prop.userData.bounds.width - size.x ) < 1e-4 );
			assert.ok( Math.abs( prop.userData.bounds.height - size.y ) < 1e-4 );
			assert.ok( Math.abs( prop.userData.bounds.depth - size.z ) < 1e-4 );

			// Verify shadow flag overrides and uniform scale grounding
			const scaled = builder( { seed: 7, scale: 2.0, castShadow: false, receiveShadow: false } );
			scaled.updateMatrixWorld( true );
			box.setFromObject( scaled );
			assert.ok( box.min.y >= - 0.02 && box.min.y <= 0.02, `${ builderName } scaled prop must remain grounded at y=0` );
			assert.ok( Math.abs( scaled.userData.bounds.height - prop.userData.bounds.height * 2.0 ) < 1e-3 );

			for ( const mesh of collectMeshes( scaled ) ) {

				assert.strictEqual( mesh.castShadow, false );
				assert.strictEqual( mesh.receiveShadow, false );

			}

			prop.dispose();
			prop.dispose(); // idempotent
			assert.strictEqual( prop.userData.disposed, true );
			scaled.dispose();

		}

	} );

	it( 'honors custom role material overrides without disposing caller materials and works with applyStudioMaterialsByRole()', () => {

		const customWood = new MeshStandardMaterial( { color: 0x332211 } );
		const customMetal = new MeshStandardMaterial( { color: 0x8899aa } );
		const customEmissive = new MeshStandardMaterial( { color: 0xffeeaa, emissive: 0xffaa33 } );

		let customDisposed = false;
		const origWoodDispose = customWood.dispose.bind( customWood );
		customWood.dispose = () => {

			customDisposed = true;
			origWoodDispose();

		};

		const desk = buildDesk( { materials: { wood: customWood, metal: customMetal } } );
		const deskMeshes = collectMeshes( desk );
		const woodMeshes = deskMeshes.filter( ( m ) => m.userData.role === 'wood' );
		const metalMeshes = deskMeshes.filter( ( m ) => m.userData.role === 'metal' );

		assert.ok( woodMeshes.length > 0 && metalMeshes.length > 0 );
		assert.ok( woodMeshes.every( ( m ) => m.material === customWood ) );
		assert.ok( metalMeshes.every( ( m ) => m.material === customMetal ) );

		desk.dispose();
		assert.strictEqual( customDisposed, false, 'prop.dispose() must not dispose caller-provided materials' );

		const car = buildStylizedCar( { materials: { emissive: customEmissive } } );
		const carEmissives = collectMeshes( car ).filter( ( m ) => m.userData.role === 'emissive' );
		assert.strictEqual( carEmissives.length, 4, 'Car should have 2 headlights + 2 taillights' );
		assert.ok( carEmissives.every( ( m ) => m.material === customEmissive ) );
		car.dispose();

		// End-to-end integration with MaterialLibrary.applyStudioMaterialsByRole()
		const roleMap = {
			wood: 'WOOD_OAK',
			metal: 'BRUSHED_STEEL',
			fabric: 'FABRIC_VELVET',
			glass: 'FROSTED_GLASS',
			emissive: 'NEON_LIGHT_BAR',
			concrete: 'CONCRETE_STUDIO',
			plastic: 'TILE_CERAMIC',
			foliage: 'PLASTER_WARM'
		};

		const streetLamp = buildStreetLamp();
		const totalMeshes = collectMeshes( streetLamp ).length;
		const applied = applyStudioMaterialsByRole( streetLamp, roleMap, { rendererType: 'webgl' } );
		assert.strictEqual( applied.assignedCount, totalMeshes, 'applyStudioMaterialsByRole should match every mesh in streetLamp' );
		assert.ok( streetLamp.getObjectByName( 'socket_light' ) );
		assert.ok( streetLamp.userData.lightAnchor && streetLamp.userData.lightAnchor.y > 3.0 );

		streetLamp.dispose();
		for ( const mat of applied.materials.values() ) mat.dispose();
		origWoodDispose();
		customMetal.dispose();
		customEmissive.dispose();

	} );

	it( 'generates deterministic seeded bookshelf, stylized tree, and plant pot variations', () => {

		// Bookshelf determinism & seed variation
		const bs1 = buildBookshelf( { seed: 42 } );
		const bs2 = buildBookshelf( { seed: 42 } );
		const bsDiff = buildBookshelf( { seed: 777 } );

		const books1 = collectMeshes( bs1 ).filter( ( m ) => m.name.startsWith( 'Bookshelf_Book_' ) );
		const books2 = collectMeshes( bs2 ).filter( ( m ) => m.name.startsWith( 'Bookshelf_Book_' ) );
		const booksDiff = collectMeshes( bsDiff ).filter( ( m ) => m.name.startsWith( 'Bookshelf_Book_' ) );

		assert.ok( books1.length >= 16, `Bookshelf should populate rich book rows (found ${ books1.length })` );
		assert.strictEqual( books1.length, books2.length );

		for ( let i = 0; i < books1.length; i ++ ) {

			assert.ok( books1[ i ].position.distanceTo( books2[ i ].position ) < 1e-6 );
			assert.strictEqual( books1[ i ].rotation.z, books2[ i ].rotation.z );

		}

		const shelfDiffers = books1.length !== booksDiff.length ||
			books1.some( ( b, idx ) => booksDiff[ idx ] && b.position.distanceTo( booksDiff[ idx ].position ) > 1e-3 );
		assert.ok( shelfDiffers, 'Bookshelf should produce distinct layouts for different seeds' );

		bs1.dispose();
		bs2.dispose();
		bsDiff.dispose();

		// StylizedTree determinism, seed variation & FoliageWindNode root-local readiness
		const t1 = buildStylizedTree( { seed: 12 } );
		const t2 = buildStylizedTree( { seed: 12 } );
		const tDiff = buildStylizedTree( { seed: 99 } );

		const canopy1 = collectMeshes( t1 ).filter( ( m ) => m.userData.role === 'foliage' );
		const canopy2 = collectMeshes( t2 ).filter( ( m ) => m.userData.role === 'foliage' );
		const canopyDiff = collectMeshes( tDiff ).filter( ( m ) => m.userData.role === 'foliage' );

		assert.ok( canopy1.length >= 6 );
		assert.strictEqual( canopy1.length, canopy2.length );

		for ( let i = 0; i < canopy1.length; i ++ ) {

			assert.deepStrictEqual(
				Array.from( canopy1[ i ].geometry.getAttribute( 'position' ).array ),
				Array.from( canopy2[ i ].geometry.getAttribute( 'position' ).array )
			);
			// Every canopy mesh sits at local origin with vertices strictly above root y = 0 for applyFoliageWind
			assert.strictEqual( canopy1[ i ].position.y, 0 );
			canopy1[ i ].geometry.computeBoundingBox();
			assert.ok( canopy1[ i ].geometry.boundingBox.min.y > 0.5 );

		}

		const treeDiffers = canopy1.length !== canopyDiff.length ||
			Math.abs( t1.userData.bounds.height - tDiff.userData.bounds.height ) > 1e-3;
		assert.ok( treeDiffers, 'StylizedTree should vary across seeds' );

		t1.dispose();
		t2.dispose();
		tDiff.dispose();

		// PlantPot determinism & seed variation
		const p1 = buildPlantPot( { seed: 5 } );
		const p2 = buildPlantPot( { seed: 5 } );
		const pDiff = buildPlantPot( { seed: 55 } );

		const leaves1 = collectMeshes( p1 ).filter( ( m ) => m.userData.role === 'foliage' );
		const leaves2 = collectMeshes( p2 ).filter( ( m ) => m.userData.role === 'foliage' );
		const leavesDiff = collectMeshes( pDiff ).filter( ( m ) => m.userData.role === 'foliage' );

		assert.ok( leaves1.length >= 10 );
		assert.strictEqual( leaves1.length, leaves2.length );
		assert.deepStrictEqual(
			Array.from( leaves1[ 0 ].geometry.getAttribute( 'position' ).array ),
			Array.from( leaves2[ 0 ].geometry.getAttribute( 'position' ).array )
		);

		const potDiffers = leaves1.length !== leavesDiff.length ||
			Math.abs( leaves1[ 0 ].geometry.getAttribute( 'position' ).array[ 0 ] - leavesDiff[ 0 ].geometry.getAttribute( 'position' ).array[ 0 ] ) > 1e-4;
		assert.ok( potDiffers, 'PlantPot foliage should vary across seeds' );

		p1.dispose();
		p2.dispose();
		pDiff.dispose();

	} );

} );
