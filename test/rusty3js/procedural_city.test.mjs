import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Box3,
	CatmullRomCurve3,
	MeshStandardMaterial,
	Vector3
} from 'three';

import {
	CITY_STYLES,
	buildProceduralCity
} from '../../examples/jsm/scene/ProceduralCityGenerator.js';

import { buildStreetLamp, buildStylizedCar, buildStylizedTree } from '../../examples/jsm/scene/StudioPropKit.js';
import { VehicleRig } from '../../examples/jsm/animation/VehicleRig.js';

const EXPECTED_STYLES = [
	'CYBER_NOIR',
	'SUNLIT_SUBURB',
	'DOWNTOWN_EXPLAINER',
	'SOLARPUNK_PLAZA'
];

const EXPECTED_ANCHORS = [
	'skylineHero',
	'streetLevel',
	'rooftopOverlook',
	'aerialGrid'
];

const VALID_ROLES = new Set( [
	'asphalt',
	'concrete',
	'glass',
	'emissive',
	'metal',
	'foliage',
	'wood',
	'plastic'
] );

function collectMeshes( root ) {

	const meshes = [];
	root.traverse( ( obj ) => {

		if ( obj.isMesh ) meshes.push( obj );

	} );
	return meshes;

}

function assertDeepFrozen( value, path = 'root' ) {

	if ( value === null || typeof value !== 'object' ) return;

	assert.strictEqual( Object.isFrozen( value ), true, `Expected ${ path } to be frozen` );

	if ( Array.isArray( value ) ) {

		for ( let i = 0; i < value.length; i ++ ) {

			assertDeepFrozen( value[ i ], `${ path }[${ i }]` );

		}

	} else {

		for ( const key of Object.keys( value ) ) {

			assertDeepFrozen( value[ key ], `${ path }.${ key }` );

		}

	}

}

function assertFiniteVector3( vec, label ) {

	assert.ok( vec instanceof Vector3, `${ label } must be a Vector3` );
	assert.ok( Number.isFinite( vec.x ), `${ label }.x must be finite (got ${ vec.x })` );
	assert.ok( Number.isFinite( vec.y ), `${ label }.y must be finite (got ${ vec.y })` );
	assert.ok( Number.isFinite( vec.z ), `${ label }.z must be finite (got ${ vec.z })` );

}

describe( 'Rusty3JS ProceduralCityGenerator', () => {

	it( 'exports deeply frozen CITY_STYLES containing all 4 archetypes and validates unknown styles', () => {

		assertDeepFrozen( CITY_STYLES, 'CITY_STYLES' );
		assert.deepStrictEqual( Object.keys( CITY_STYLES ), EXPECTED_STYLES );

		for ( const key of EXPECTED_STYLES ) {

			const cfg = CITY_STYLES[ key ];
			assert.strictEqual( cfg.name, key );
			assert.strictEqual( typeof cfg.label, 'string' );
			assert.ok( cfg.minHeight > 0 && cfg.maxHeight > cfg.minHeight );
			assert.ok( cfg.palette && Array.isArray( cfg.palette.buildingPrimary ) && cfg.palette.buildingPrimary.length >= 3 );

		}

		assert.throws( () => buildProceduralCity( { style: 'ATLANTIS_UNDERWATER' } ), /Unknown city style/ );
		assert.throws( () => buildProceduralCity( { style: '' } ), /non-empty string/ );

	} );

	it( 'all 4 styles build cleanly with grounded road plane, valid buildings, cameraAnchors, and non-overlapping layout', () => {

		const propBox = new Box3();

		for ( const style of EXPECTED_STYLES ) {

			const city = buildProceduralCity( { style, seed: 42 } );

			assert.strictEqual( city.style, style );
			assert.strictEqual( city.seed, 42 );
			assert.strictEqual( city.group.isGroup, true );
			assert.ok( city.bounds instanceof Box3 );
			assert.ok(
				city.bounds.min.y >= - 0.05 && city.bounds.min.y <= 0.05,
				`${ style } road ground min.y=${ city.bounds.min.y } must lie in [-0.05, 0.05]`
			);
			assert.ok( city.bounds.max.y > CITY_STYLES[ style ].minHeight, `${ style } skyline must rise above minHeight` );

			assert.strictEqual( city.blocks.length, 9, `${ style } default 3x3 grid must create 9 blocks` );
			assert.strictEqual( city.roads.length, 8, `${ style } default 3x3 grid must create 8 road corridors` );
			assert.ok( city.buildings.length >= 9, `${ style } must generate buildings (got ${ city.buildings.length })` );
			assert.strictEqual( city.stats.buildingCount, city.buildings.length );
			assert.ok( city.stats.propCount > 0, `${ style } must dress sidewalks with street props` );
			assert.ok( city.stats.totalTriangles > 1000, `${ style } must report positive totalTriangles` );

			// Verify asphalt plane, lane markings, crosswalks, and sidewalks exist
			const asphalt = city.group.getObjectByName( 'City_RoadAsphalt' );
			assert.ok( asphalt && asphalt.isMesh && asphalt.userData.role === 'asphalt' );
			assert.ok( city.group.getObjectByName( 'City_RoadLaneMarkings' ), `${ style } must include dashed lane markings` );
			assert.ok( city.group.getObjectByName( 'City_Crosswalks' ), `${ style } must include intersection crosswalks` );

			// Every building must be grounded at sidewalk top (y = 0.16), stay inside its block lot, and never overlap roads or siblings
			for ( let i = 0; i < city.buildings.length; i ++ ) {

				const b = city.buildings[ i ];
				assert.ok( Math.abs( b.position.y - 0.16 ) < 1e-6, `${ style } ${ b.id } must rest on sidewalk y=0.16` );
				assert.ok(
					b.height >= CITY_STYLES[ style ].minHeight - 1e-4 && b.height <= CITY_STYLES[ style ].maxHeight + 1e-4,
					`${ style } ${ b.id } height=${ b.height } out of style bounds`
				);

				const block = city.blocks.find( ( blk ) => blk.gridX === b.blockIndex.x && blk.gridZ === b.blockIndex.z );
				assert.ok( block, `Missing parent block for ${ b.id }` );
				assert.ok(
					b.bounds.min.x >= block.lotBounds.min.x - 1e-4 &&
					b.bounds.max.x <= block.lotBounds.max.x + 1e-4 &&
					b.bounds.min.z >= block.lotBounds.min.z - 1e-4 &&
					b.bounds.max.z <= block.lotBounds.max.z + 1e-4,
					`${ style } ${ b.id } exceeds interior buildable lot bounds`
				);

				// Guaranteed zero overlap with every road corridor
				for ( let r = 0; r < city.roads.length; r ++ ) {

					const rd = city.roads[ r ];
					const overlapX = b.bounds.min.x < rd.bounds.max.x - 1e-4 && b.bounds.max.x > rd.bounds.min.x + 1e-4;
					const overlapZ = b.bounds.min.z < rd.bounds.max.z - 1e-4 && b.bounds.max.z > rd.bounds.min.z + 1e-4;
					assert.strictEqual( overlapX && overlapZ, false, `${ style } ${ b.id } overlaps road ${ rd.id }` );

				}

				// Guaranteed zero overlap with sibling buildings
				for ( let j = i + 1; j < city.buildings.length; j ++ ) {

					const other = city.buildings[ j ];
					const overlapX = b.bounds.min.x < other.bounds.max.x - 1e-4 && b.bounds.max.x > other.bounds.min.x + 1e-4;
					const overlapZ = b.bounds.min.z < other.bounds.max.z - 1e-4 && b.bounds.max.z > other.bounds.min.z + 1e-4;
					assert.strictEqual( overlapX && overlapZ, false, `${ style } ${ b.id } overlaps ${ other.id }` );

				}

			}

			// Verify street props are strictly grounded on sidewalk top (y = 0.16) and clear of buildings
			const propsGroup = city.group.getObjectByName( 'City_Props' );
			assert.ok( propsGroup && propsGroup.children.length === city.stats.propCount );

			for ( let p = 0; p < propsGroup.children.length; p ++ ) {

				const prop = propsGroup.children[ p ];
				assert.ok( Math.abs( prop.position.y - 0.16 ) < 1e-6, `${ style } prop ${ prop.name } must rest at y=0.16` );
				propBox.setFromObject( prop );
				assert.ok(
					propBox.min.y >= 0.14 && propBox.min.y <= 0.18,
					`${ style } prop ${ prop.name } min.y=${ propBox.min.y } must be grounded at sidewalk top 0.16`
				);

				// Prop base position must never fall inside any building footprint
				for ( let i = 0; i < city.buildings.length; i ++ ) {

					const bb = city.buildings[ i ].bounds;
					const insideBuilding = prop.position.x >= bb.min.x && prop.position.x <= bb.max.x &&
						prop.position.z >= bb.min.z && prop.position.z <= bb.max.z;
					assert.strictEqual( insideBuilding, false, `${ style } prop ${ prop.name } sits inside building ${ city.buildings[ i ].id }` );

				}

			}

			// Verify all 4 cameraAnchors have finite Vector3 positions & targets
			assert.deepStrictEqual( Object.keys( city.cameraAnchors ), EXPECTED_ANCHORS );

			for ( const anchorName of EXPECTED_ANCHORS ) {

				const anchor = city.cameraAnchors[ anchorName ];
				assertFiniteVector3( anchor.position, `${ style }.cameraAnchors.${ anchorName }.position` );
				assertFiniteVector3( anchor.target, `${ style }.cameraAnchors.${ anchorName }.target` );
				assert.ok(
					anchor.position.distanceTo( anchor.target ) > 2.0,
					`${ style }.cameraAnchors.${ anchorName } camera position & target must be distinct`
				);

			}

			city.dispose();

		}

	} );

	it( 'drivePath is a valid closed CatmullRomCurve3 on road centerlines (y === 0) that never intersects buildings and drives VehicleRig', () => {

		const configs = [
			{ style: 'CYBER_NOIR', blocksX: 3, blocksZ: 3, roadWidth: 7 },
			{ style: 'SUNLIT_SUBURB', blocksX: 2, blocksZ: 2, roadWidth: 6.5 },
			{ style: 'DOWNTOWN_EXPLAINER', blocksX: 1, blocksZ: 1, roadWidth: 7 },
			{ style: 'SOLARPUNK_PLAZA', blocksX: 4, blocksZ: 2, roadWidth: 8 }
		];

		for ( const cfg of configs ) {

			const city = buildProceduralCity( cfg );
			const { drivePath, roads, buildings } = city;

			assert.ok( drivePath instanceof CatmullRomCurve3, `${ cfg.style } drivePath must be CatmullRomCurve3` );
			assert.strictEqual( drivePath.closed, true, `${ cfg.style } drivePath must be closed` );
			assert.ok( drivePath.getLength() > 40, `${ cfg.style } drivePath must have substantial loop length` );

			const vertRoads = roads.filter( ( r ) => r.axis === 'z' ).map( ( r ) => r.centerline );
			const horizRoads = roads.filter( ( r ) => r.axis === 'x' ).map( ( r ) => r.centerline );
			const samples = 200;
			let exactCenterlineHits = 0;

			for ( let i = 0; i < samples; i ++ ) {

				const u = i / samples;
				const pt = drivePath.getPoint( u );

				assertFiniteVector3( pt, `${ cfg.style } drivePath(${ u })` );
				assert.strictEqual( Math.abs( pt.y ), 0, `${ cfg.style } drivePath point y must be exactly 0 (got ${ pt.y })` );

				let minDx = Infinity;
				let minDz = Infinity;

				for ( let j = 0; j < vertRoads.length; j ++ ) {

					const d = Math.abs( pt.x - vertRoads[ j ] );
					if ( d < minDx ) minDx = d;

				}

				for ( let j = 0; j < horizRoads.length; j ++ ) {

					const d = Math.abs( pt.z - horizRoads[ j ] );
					if ( d < minDz ) minDz = d;

				}

				const distToCenterline = Math.min( minDx, minDz );
				assert.ok(
					distToCenterline <= cfg.roadWidth * 0.25,
					`${ cfg.style } drivePath(${ u }) strayed off road centerline (dist=${ distToCenterline }, roadWidth=${ cfg.roadWidth })`
				);

				if ( distToCenterline < 0.02 ) exactCenterlineHits ++;

				// Must NEVER intersect any building bounding box (checked in XZ with generous 1.0m vehicle clearance)
				for ( let b = 0; b < buildings.length; b ++ ) {

					const bb = buildings[ b ].bounds;
					const hitsBuilding =
						pt.x >= bb.min.x - 1.0 && pt.x <= bb.max.x + 1.0 &&
						pt.z >= bb.min.z - 1.0 && pt.z <= bb.max.z + 1.0;
					assert.strictEqual(
						hitsBuilding,
						false,
						`${ cfg.style } drivePath(${ u })=(${ pt.x.toFixed( 2 ) }, ${ pt.z.toFixed( 2 ) }) intersects building ${ buildings[ b ].id }`
					);

				}

			}

			assert.ok(
				exactCenterlineHits > samples * 0.55,
				`${ cfg.style } majority of drivePath straightaways must track exact road centerlines (${ exactCenterlineHits }/${ samples })`
			);

			city.dispose();

		}

		// End-to-end VehicleRig integration smoke check on default CYBER_NOIR boulevard loop
		const noirCity = buildProceduralCity( { style: 'CYBER_NOIR', seed: 42 } );
		const car = buildStylizedCar();
		const rig = new VehicleRig( car, { curve: noirCity.drivePath, duration: 12, wheelRadius: 0.34 } );
		const carWorldPos = new Vector3();

		for ( const t of [ 0, 1.5, 3.0, 6.0, 9.25, 11.5 ] ) {

			const state = rig.apply( t );
			car.getWorldPosition( carWorldPos );
			assertFiniteVector3( carWorldPos, `VehicleRig car position at t=${ t }` );
			assert.ok( Math.abs( carWorldPos.y ) < 1e-4, `Car must stay grounded on road at t=${ t }` );
			assert.ok( Number.isFinite( state.wheelSpinAngle ) && Number.isFinite( state.steerAngleL ) );

		}

		rig.dispose();
		car.dispose();
		noirCity.dispose();

	} );

	it( 'is bit-identical for identical (style, seed) and produces distinct layouts for different seeds', () => {

		for ( const style of EXPECTED_STYLES ) {

			const c1 = buildProceduralCity( { style, seed: 101 } );
			const c2 = buildProceduralCity( { style, seed: 101 } );
			const cDiff = buildProceduralCity( { style, seed: 9001 } );

			assert.strictEqual( c1.buildings.length, c2.buildings.length );
			assert.deepStrictEqual( c1.stats, c2.stats );

			for ( let i = 0; i < c1.buildings.length; i ++ ) {

				const b1 = c1.buildings[ i ];
				const b2 = c2.buildings[ i ];
				assert.strictEqual( b1.id, b2.id );
				assert.strictEqual( b1.position.x, b2.position.x );
				assert.strictEqual( b1.position.y, b2.position.y );
				assert.strictEqual( b1.position.z, b2.position.z );
				assert.strictEqual( b1.width, b2.width );
				assert.strictEqual( b1.depth, b2.depth );
				assert.strictEqual( b1.height, b2.height );
				assert.strictEqual( b1.stories, b2.stories );
				assert.strictEqual( b1.hasSetback, b2.hasSetback );

			}

			// Verify different seed produces measurably distinct layout
			const layoutDiffers =
				c1.buildings.length !== cDiff.buildings.length ||
				c1.buildings.some( ( b, idx ) => {

					const other = cDiff.buildings[ idx ];
					return ! other ||
						Math.abs( b.height - other.height ) > 1e-2 ||
						Math.abs( b.position.x - other.position.x ) > 1e-2 ||
						Math.abs( b.position.z - other.position.z ) > 1e-2;

				} );

			assert.strictEqual( layoutDiffers, true, `${ style } different seeds must produce distinct building layouts` );

			c1.dispose();
			c2.dispose();
			cDiff.dispose();

		}

	} );

	it( 'produces zero NaN/Infinity vertices or instance matrices and tags every mesh with a canonical userData.role', () => {

		for ( const style of EXPECTED_STYLES ) {

			const city = buildProceduralCity( { style, seed: 77 } );
			const meshes = collectMeshes( city.group );
			assert.ok( meshes.length > 10, `${ style } expected multiple meshes` );

			const seenGeos = new Set();

			for ( let m = 0; m < meshes.length; m ++ ) {

				const mesh = meshes[ m ];
				assert.strictEqual(
					typeof mesh.userData.role,
					'string',
					`${ style } mesh "${ mesh.name }" missing userData.role`
				);
				assert.ok(
					VALID_ROLES.has( mesh.userData.role ),
					`${ style } mesh "${ mesh.name }" has unrecognized role "${ mesh.userData.role }"`
				);

				if ( ! seenGeos.has( mesh.geometry ) ) {

					seenGeos.add( mesh.geometry );
					const pos = mesh.geometry.getAttribute( 'position' );
					assert.ok( pos && pos.count > 0, `${ style } mesh "${ mesh.name }" must have position vertices` );

					for ( let i = 0; i < pos.array.length; i ++ ) {

						assert.ok(
							Number.isFinite( pos.array[ i ] ),
							`${ style } mesh "${ mesh.name }" has non-finite position at index ${ i }`
						);

					}

					const norm = mesh.geometry.getAttribute( 'normal' );

					if ( norm ) {

						for ( let i = 0; i < norm.array.length; i ++ ) {

							assert.ok(
								Number.isFinite( norm.array[ i ] ),
								`${ style } mesh "${ mesh.name }" has non-finite normal at index ${ i }`
							);

						}

					}

				}

				if ( mesh.isInstancedMesh ) {

					assert.ok( mesh.count > 0, `${ style } InstancedMesh "${ mesh.name }" must have count > 0` );
					const arr = mesh.instanceMatrix.array;

					for ( let i = 0; i < mesh.count * 16; i ++ ) {

						assert.ok(
							Number.isFinite( arr[ i ] ),
							`${ style } InstancedMesh "${ mesh.name }" has non-finite matrix element at ${ i }`
						);

					}

				}

			}

			city.dispose();

		}

	} );

	it( 'honors custom height bounds, propDensity, material overrides without disposing caller materials, and idempotent dispose()', () => {

		const customAsphalt = new MeshStandardMaterial( { color: 0x111111 } );
		const customGlass = new MeshStandardMaterial( { color: 0x224466 } );
		const customEmissive = new MeshStandardMaterial( { color: 0x00ffff, emissive: 0x00ffff } );

		let asphaltDisposed = false;
		const origAsphaltDispose = customAsphalt.dispose.bind( customAsphalt );
		customAsphalt.dispose = () => {

			asphaltDisposed = true;
			origAsphaltDispose();

		};

		const city = buildProceduralCity( {
			style: 'CYBER_NOIR',
			blocksX: 2,
			blocksZ: 2,
			minHeight: 8,
			maxHeight: 14,
			propDensity: 0,
			castShadow: false,
			receiveShadow: false,
			materials: {
				asphalt: customAsphalt,
				glass: customGlass,
				emissive: customEmissive
			}
		} );

		assert.strictEqual( city.stats.propCount, 0, 'propDensity=0 must place zero street props' );

		for ( const b of city.buildings ) {

			assert.ok( b.height >= 8 - 1e-4 && b.height <= 14 + 1e-4, `Custom height bounds violated: ${ b.height }` );

		}

		const meshes = collectMeshes( city.group );
		const asphaltMeshes = meshes.filter( ( m ) => m.userData.role === 'asphalt' );
		const glassMeshes = meshes.filter( ( m ) => m.userData.role === 'glass' );
		const emissiveMeshes = meshes.filter( ( m ) => m.userData.role === 'emissive' );

		assert.ok( asphaltMeshes.length > 0 && asphaltMeshes.every( ( m ) => m.material === customAsphalt ) );
		assert.ok( glassMeshes.length > 0 && glassMeshes.every( ( m ) => m.material === customGlass ) );
		assert.ok( emissiveMeshes.length > 0 && emissiveMeshes.every( ( m ) => m.material === customEmissive ) );
		assert.ok( meshes.every( ( m ) => m.castShadow === false && m.receiveShadow === false ) );

		city.dispose();
		city.dispose(); // idempotent
		assert.strictEqual( city.group.userData.disposed, true );
		assert.strictEqual( asphaltDisposed, false, 'city.dispose() must never dispose caller-supplied materials' );

		origAsphaltDispose();
		customGlass.dispose();
		customEmissive.dispose();

	} );

	it( 'differentiates all 4 architectural archetypes with style-specific silhouettes and rooftop/street details', () => {

		const noir = buildProceduralCity( { style: 'CYBER_NOIR', seed: 42 } );
		const suburb = buildProceduralCity( { style: 'SUNLIT_SUBURB', seed: 42 } );
		const downtown = buildProceduralCity( { style: 'DOWNTOWN_EXPLAINER', seed: 42 } );
		const solar = buildProceduralCity( { style: 'SOLARPUNK_PLAZA', seed: 42 } );

		const avgHeight = ( c ) => c.buildings.reduce( ( acc, b ) => acc + b.height, 0 ) / c.buildings.length;

		// Cyber Noir towers rise significantly taller than Sunlit Suburb townhouses and feature neon + antennas
		assert.ok( avgHeight( noir ) > avgHeight( suburb ) * 1.8, 'CYBER_NOIR skyline should tower over SUNLIT_SUBURB' );
		assert.ok( noir.buildings.some( ( b ) => b.hasSetback ), 'CYBER_NOIR should include stepped upper setbacks' );
		assert.ok(
			collectMeshes( noir.group ).some( ( m ) => m.name.startsWith( 'City_NeonAccent_' ) ),
			'CYBER_NOIR must generate neon spire/trim emissive strips'
		);
		assert.ok( noir.group.getObjectByName( 'City_Antennas' ), 'CYBER_NOIR must generate rooftop antennas/spires' );

		// Sunlit Suburb features pitched gable roofs and leafy tree-lined sidewalks
		assert.ok(
			collectMeshes( suburb.group ).some( ( m ) => m.name.endsWith( '_PitchedRoof' ) ),
			'SUNLIT_SUBURB must generate pitched townhouse roofs'
		);
		const suburbTrees = suburb.group.getObjectByName( 'City_Props' ).children.filter( ( p ) => p.userData.cityPropType === 'stylizedTree' );
		assert.ok( suburbTrees.length >= 6, `SUNLIT_SUBURB should have leafy tree-lined sidewalks (found ${ suburbTrees.length })` );

		// Downtown Explainer features architectural window ribbons and manicured plaza planters
		assert.ok( downtown.group.getObjectByName( 'City_WindowGlass' ), 'DOWNTOWN_EXPLAINER must generate glass window ribbons' );
		assert.ok( downtown.group.getObjectByName( 'City_PlazaPlanters' ), 'DOWNTOWN_EXPLAINER must generate manicured plaza planters' );

		// Solarpunk Plaza features curved eco-towers, golden solar louvers, rooftop greenery & abundant street trees
		assert.ok(
			collectMeshes( solar.group ).some( ( m ) => m.name.endsWith( '_CurvedBase' ) ),
			'SOLARPUNK_PLAZA must include curved eco-towers'
		);
		assert.ok(
			collectMeshes( solar.group ).some( ( m ) => m.name.startsWith( 'City_RooftopFoliage_' ) ),
			'SOLARPUNK_PLAZA must include lush rooftop garden greenery'
		);
		const solarTrees = solar.group.getObjectByName( 'City_Props' ).children.filter( ( p ) => p.userData.cityPropType === 'stylizedTree' );
		assert.ok( solarTrees.length >= 8, `SOLARPUNK_PLAZA should feature abundant street trees (found ${ solarTrees.length })` );

		noir.dispose();
		suburb.dispose();
		downtown.dispose();
		solar.dispose();

	} );

	it( 'arc-length drivePath.getPointAt() stays clear of all sidewalks and street props stay off roads', () => {

		const city = buildProceduralCity( { style: 'DOWNTOWN_EXPLAINER', seed: 19, propDensity: 1.0 } );

		// Verify arc-length getPointAt() sampling (used by VehicleRig) stays on road y=0 and clear of every block sidewalk
		for ( let i = 0; i < 120; i ++ ) {

			const pt = city.drivePath.getPointAt( i / 120 );
			assert.strictEqual( Math.abs( pt.y ), 0 );

			for ( let b = 0; b < city.blocks.length; b ++ ) {

				const blk = city.blocks[ b ].bounds;
				const insideSidewalk =
					pt.x >= blk.min.x && pt.x <= blk.max.x &&
					pt.z >= blk.min.z && pt.z <= blk.max.z;
				assert.strictEqual( insideSidewalk, false, `drivePath.getPointAt(${ i / 120 }) encroached on sidewalk ${ city.blocks[ b ].id }` );

			}

		}

		// Verify every street prop base lies on a block sidewalk and strictly off road corridors
		const propsGroup = city.group.getObjectByName( 'City_Props' );
		assert.ok( propsGroup.children.length > 0 );

		for ( const prop of propsGroup.children ) {

			const onSomeBlock = city.blocks.some( ( blk ) =>
				prop.position.x >= blk.bounds.min.x + 0.15 &&
				prop.position.x <= blk.bounds.max.x - 0.15 &&
				prop.position.z >= blk.bounds.min.z + 0.15 &&
				prop.position.z <= blk.bounds.max.z - 0.15
			);
			assert.strictEqual( onSomeBlock, true, `Prop ${ prop.name } base must rest strictly inside a sidewalk block` );

		}

		city.dispose();

	} );


	it( 'gives all street lamps the geometries of the first one, and each looks like a lamp of its own', () => {

		const city = buildProceduralCity( { seed: 42 } );
		const lamps = city.group.getObjectByName( 'City_Props' ).children.filter( ( prop ) => prop.userData.cityPropType === 'streetLamp' );
		const single = buildStreetLamp( { scale: lamps[ 0 ].scale.x } );

		assert.ok( lamps.length > 5 );
		assert.equal( new Set( lamps.map( ( lamp ) => lamp.name ) ).size, lamps.length );
		assert.ok( new Set( lamps.map( ( lamp ) => lamp.userData.seed ) ).size > 1 );

		for ( const lamp of lamps ) {

			assert.deepEqual( lamp.userData.bounds, single.userData.bounds );
			assert.deepEqual( lamp.userData.lightAnchor, single.userData.lightAnchor );
			assert.equal( lamp.children.length, single.children.length );

			lamp.children.forEach( ( mesh, i ) => {

				assert.equal( mesh.geometry, lamps[ 0 ].children[ i ].geometry );
				assert.deepEqual( mesh.matrix.elements, single.children[ i ].matrix.elements );
				if ( mesh.isMesh ) assert.deepEqual( mesh.geometry.attributes.position.array, single.children[ i ].geometry.attributes.position.array );

			} );

		}

		city.dispose();

	} );

	it( 'keeps the canopies of trees closed', () => {

		const tree = buildStylizedTree( { seed: 7 } );

		for ( const { geometry } of tree.children.filter( ( mesh ) => mesh.userData.role === 'foliage' ) ) {

			// every edge of a closed surface is used by two triangles, once in each direction
			const corners = [], edges = new Set(), { array } = geometry.attributes.position;
			for ( let i = 0; i < array.length; i += 3 ) corners.push( [ array[ i ], array[ i + 1 ], array[ i + 2 ] ].map( ( v ) => Math.round( v * 1e4 ) ).join() );
			for ( let i = 0; i < corners.length; i ++ ) edges.add( corners[ i ] + '|' + corners[ i % 3 === 2 ? i - 2 : i + 1 ] );

			assert.equal( edges.size, corners.length );
			for ( const edge of edges ) assert.ok( edges.has( edge.split( '|' ).reverse().join( '|' ) ) );

		}

		tree.dispose();

	} );

} );
