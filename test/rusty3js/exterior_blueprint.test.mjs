import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Box3,
	Euler,
	Group,
	MeshStandardMaterial,
	Object3D,
	Scene,
	Vector3
} from 'three';

import {
	EXTERIOR_WORLD_PRESETS,
	buildExteriorWorld
} from '../../examples/jsm/scene/ExteriorDecorator.js';

import {
	BLUEPRINT_SCHEMA_VERSION,
	validateMovieBlueprint,
	compileMovieBlueprint
} from '../../examples/jsm/scene/MovieBlueprint.js';

import { CROWD_FORMATIONS } from '../../examples/jsm/animation/CrowdDirector.js';
import { CineCamera } from '../../examples/jsm/cine/CineCamera.js';
import { validateShotManifest } from '../../examples/jsm/offline/ShotManifest.js';

const EXPECTED_EXTERIOR_PRESETS = [
	'COASTAL_SUNSET_BAY',
	'CYBERPUNK_RAIN_AVENUE',
	'ALPINE_OVERLOOK',
	'URBAN_PLAZA_DAWN'
];

function collectMeshes( root ) {

	const meshes = [];
	root.traverse( ( obj ) => {

		if ( obj.isMesh ) meshes.push( obj );

	} );
	return meshes;

}

function snapshotCharacterRig( rig ) {

	const boneKeys = Object.keys( rig.bones ).filter( ( k ) => ! Array.isArray( rig.bones[ k ] ) );
	const bones = {};

	for ( let i = 0; i < boneKeys.length; i ++ ) {

		const key = boneKeys[ i ];
		const b = rig.bones[ key ];
		bones[ key ] = [
			b.position.x, b.position.y, b.position.z,
			b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w
		];

	}

	return {
		bones,
		jawRotX: rig.bones.jaw.rotation.x,
		lidLRotX: rig.face.lidL.rotation.x,
		lidRRotX: rig.face.lidR.rotation.x,
		browLY: rig.face.browL.position.y,
		browRY: rig.face.browR.position.y
	};

}

function snapshotCamera( camera ) {

	return {
		position: camera.position.toArray(),
		quaternion: camera.quaternion.toArray(),
		focalLength: camera.focalLength,
		fStop: camera.fStop,
		focusDistance: camera.focusDistance,
		fov: camera.fov
	};

}

function snapshotCrowdMatrices( crowd ) {

	return crowd.instancer.parts.map( ( p ) => Array.from( p.mesh.instanceMatrix.array ) );

}

describe( 'Rusty3JS ExteriorDecorator', () => {

	it( 'exports deeply frozen EXTERIOR_WORLD_PRESETS with all 4 presets and validates presetName', () => {

		assert.strictEqual( Object.isFrozen( EXTERIOR_WORLD_PRESETS ), true );
		assert.deepStrictEqual( Object.keys( EXTERIOR_WORLD_PRESETS ), EXPECTED_EXTERIOR_PRESETS );

		for ( const key of EXPECTED_EXTERIOR_PRESETS ) {

			const preset = EXTERIOR_WORLD_PRESETS[ key ];
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.strictEqual( Object.isFrozen( preset.palette ), true );
			assert.strictEqual( Object.isFrozen( preset.lighting ), true );
			assert.strictEqual( Object.isFrozen( preset.actorSpots ), true );
			assert.strictEqual( Object.isFrozen( preset.cameraAnchors ), true );

		}

		assert.throws( () => buildExteriorWorld( 'MARS_CRATER' ), /Unknown exterior world preset/ );
		assert.throws( () => buildExteriorWorld( '' ), /non-empty string/ );

	} );

	it( 'builds COASTAL_SUNSET_BAY with COASTAL_ISLAND terrain, water/cloth roles, oak pier, grounded props, sun/hemi lights, spots/anchors, deterministic update(), and dispose()', () => {

		const world = buildExteriorWorld( 'COASTAL_SUNSET_BAY', { seed: 42 } );

		assert.strictEqual( world.preset, 'COASTAL_SUNSET_BAY' );
		assert.ok( world.root instanceof Group );
		assert.ok( world.terrain && typeof world.terrain.sampleHeight === 'function' );
		assert.strictEqual( world.crowd, null );
		assert.ok( world.lights.length >= 2 );

		// Water & cloth tagged meshes exist
		const meshes = collectMeshes( world.root );
		const waterMeshes = meshes.filter( ( m ) => m.userData.role === 'water' );
		const clothMeshes = meshes.filter( ( m ) => m.userData.role === 'cloth' );
		assert.ok( waterMeshes.length >= 1, 'COASTAL_SUNSET_BAY must include a water-role ocean plane' );
		assert.ok( clothMeshes.length >= 1, 'COASTAL_SUNSET_BAY must include a cloth-role waving flag mesh' );

		// Every mesh carries a clean non-empty userData.role
		for ( let i = 0; i < meshes.length; i ++ ) {

			assert.ok(
				typeof meshes[ i ].userData.role === 'string' && meshes[ i ].userData.role.length > 0,
				`COASTAL_SUNSET_BAY mesh "${ meshes[ i ].name }" missing userData.role`
			);

		}

		// Oak pier exists
		assert.ok( world.root.getObjectByName( 'Coastal_OakPier' ) );

		// Hero car & stylized trees are grounded to terrain.sampleHeight
		const heroCar = world.props.find( ( p ) => p.userData.propType === 'stylizedCar' );
		const trees = world.props.filter( ( p ) => p.userData.propType === 'stylizedTree' );
		assert.ok( heroCar, 'COASTAL_SUNSET_BAY must include buildStylizedCar' );
		assert.ok( trees.length >= 4, 'COASTAL_SUNSET_BAY must include grounded buildStylizedTrees' );

		const expectedCarY = world.terrain.sampleHeight( heroCar.position.x, heroCar.position.z );
		assert.ok( Math.abs( heroCar.position.y - expectedCarY ) < 1e-5, 'Hero car must ground strictly to terrain.sampleHeight' );

		for ( let i = 0; i < trees.length; i ++ ) {

			const ty = world.terrain.sampleHeight( trees[ i ].position.x, trees[ i ].position.z );
			assert.ok( Math.abs( trees[ i ].position.y - ty ) < 1e-5, `Tree ${ i } must ground strictly to terrain.sampleHeight` );

		}

		// Required actorSpots & cameraAnchors
		for ( const spotKey of [ 'pier', 'overlook', 'shore' ] ) {

			const spot = world.actorSpots[ spotKey ];
			assert.ok( spot && spot.position instanceof Vector3 && Number.isFinite( spot.rotationY ), `Missing actorSpot "${ spotKey }"` );
			assert.ok( world.root.getObjectByName( `actor_${ spotKey }` ) );

		}

		const expectedOverlookY = world.terrain.sampleHeight( world.actorSpots.overlook.position.x, world.actorSpots.overlook.position.z );
		assert.ok( Math.abs( world.actorSpots.overlook.position.y - expectedOverlookY ) < 1e-5 );

		const expectedShoreY = world.terrain.sampleHeight( world.actorSpots.shore.position.x, world.actorSpots.shore.position.z );
		assert.ok( Math.abs( world.actorSpots.shore.position.y - expectedShoreY ) < 1e-5 );

		for ( const anchorKey of [ 'wide', 'medium', 'heroCar', 'craneStart', 'craneEnd' ] ) {

			const anchor = world.cameraAnchors[ anchorKey ];
			assert.ok( anchor && anchor.position instanceof Vector3 && anchor.target instanceof Vector3, `Missing cameraAnchor "${ anchorKey }"` );
			assert.ok( anchor.focalLength > 0 && anchor.fStop > 0 );
			assert.ok( world.root.getObjectByName( `camera_${ anchorKey }` ) );

		}

		// Deterministic waving flag cloth animation across seeks
		const flagMesh = clothMeshes[ 0 ];
		world.update( 0.0 );
		const flagT0 = Array.from( flagMesh.geometry.getAttribute( 'position' ).array );
		world.update( 1.25 );
		const flagT1 = Array.from( flagMesh.geometry.getAttribute( 'position' ).array );
		assert.notDeepStrictEqual( flagT0, flagT1, 'Waving flag cloth should animate over time' );
		world.update( 0.0 );
		assert.deepStrictEqual( Array.from( flagMesh.geometry.getAttribute( 'position' ).array ), flagT0 );
		world.update( 1.25 );
		assert.deepStrictEqual( Array.from( flagMesh.geometry.getAttribute( 'position' ).array ), flagT1 );

		// Idempotent clean dispose()
		world.dispose();
		world.dispose();
		assert.strictEqual( world.root.userData.disposed, true );

	} );

	it( 'builds CYBERPUNK_RAIN_AVENUE with city block, street lamps, parked cars, deterministic AVENUE_LANES crowd, neon lights, and clean dispose()', () => {

		const world = buildExteriorWorld( 'CYBERPUNK_RAIN_AVENUE', { seed: 77 } );

		assert.strictEqual( world.preset, 'CYBERPUNK_RAIN_AVENUE' );
		assert.strictEqual( world.terrain, null );
		assert.ok( world.root.getObjectByName( 'Cyberpunk_CityBlock' ) );
		assert.ok( world.crowd && world.crowd.formation === CROWD_FORMATIONS.AVENUE_LANES );
		assert.ok( world.crowd.count > 0 );
		assert.ok( world.lights.length >= 6, 'Should include moonlight, hemisphere, and practical cyan/magenta point lights' );

		const lamps = world.props.filter( ( p ) => p.userData.propType === 'streetLamp' );
		const cars = world.props.filter( ( p ) => p.userData.propType === 'stylizedCar' );
		assert.ok( lamps.length >= 4 );
		assert.ok( cars.length >= 2 );

		// Verify street cars are strictly grounded at y = 0 and lamps on sidewalk at y = 0.12
		for ( let i = 0; i < cars.length; i ++ ) {

			assert.strictEqual( cars[ i ].position.y, 0 );

		}

		for ( let i = 0; i < lamps.length; i ++ ) {

			assert.ok( Math.abs( lamps[ i ].position.y - 0.12 ) < 1e-6 );

		}

		// Required actorSpots & cameraAnchors
		for ( const spotKey of [ 'center', 'curbLeft', 'curbRight' ] ) {

			const spot = world.actorSpots[ spotKey ];
			assert.ok( spot && spot.position instanceof Vector3 );
			assert.strictEqual( spot.position.y, 0 );

		}

		for ( const anchorKey of [ 'wide', 'medium', 'lowHero', 'alleyEnd' ] ) {

			assert.ok( world.cameraAnchors[ anchorKey ], `Missing cameraAnchor "${ anchorKey }"` );

		}

		// Bit-for-bit deterministic CrowdDirector update(t) across arbitrary seeks
		world.update( 0.0 );
		const snap0 = snapshotCrowdMatrices( world.crowd );
		world.update( 3.2 );
		const snap3 = snapshotCrowdMatrices( world.crowd );
		assert.notDeepStrictEqual( snap0, snap3, 'AVENUE_LANES crowd must advance over time' );

		world.update( 0.0 );
		assert.deepStrictEqual( snapshotCrowdMatrices( world.crowd ), snap0 );
		world.update( 3.2 );
		assert.deepStrictEqual( snapshotCrowdMatrices( world.crowd ), snap3 );

		world.dispose();
		assert.strictEqual( world.root.userData.disposed, true );

		// Option flags includeCrowd: false and includeLights: false work cleanly
		const quiet = buildExteriorWorld( 'CYBERPUNK_RAIN_AVENUE', { includeCrowd: false, includeLights: false } );
		assert.strictEqual( quiet.crowd, null );
		assert.strictEqual( quiet.lights.length, 0 );
		quiet.dispose();

	} );

	it( 'builds ALPINE_OVERLOOK with ALPINE_RIDGE terrain, ProceduralScatter grove grounded via terrain.sampleHeight, camp props, and morning sun', () => {

		const world = buildExteriorWorld( 'ALPINE_OVERLOOK', { seed: 108 } );

		assert.strictEqual( world.preset, 'ALPINE_OVERLOOK' );
		assert.ok( world.terrain && typeof world.terrain.sampleHeight === 'function' );
		assert.strictEqual( world.crowd, null );
		assert.ok( world.lights.length >= 2 );

		// ProceduralScatter instanced conifer layers exist
		const groveTrunks = world.root.getObjectByName( 'Alpine_GroveTrunks' );
		const groveCanopyLower = world.root.getObjectByName( 'Alpine_GroveCanopyLower' );
		assert.ok( groveTrunks && groveTrunks.isInstancedMesh && groveTrunks.count > 0 );
		assert.ok( groveCanopyLower && groveCanopyLower.isInstancedMesh && groveCanopyLower.count === groveTrunks.count );

		// Verify every instanced grove tree's Y matches terrain.sampleHeight(x, z)
		const pos = new Vector3();

		for ( let i = 0; i < groveTrunks.count; i ++ ) {

			const mOffset = i * 16;
			const arr = groveTrunks.instanceMatrix.array;
			pos.set( arr[ mOffset + 12 ], arr[ mOffset + 13 ], arr[ mOffset + 14 ] );
			const expectedY = world.terrain.sampleHeight( pos.x, pos.z );
			assert.ok(
				Math.abs( pos.y - expectedY ) < 1e-4,
				`Scattered alpine tree ${ i } must ground strictly to terrain.sampleHeight (got ${ pos.y }, expected ${ expectedY })`
			);

		}

		// Expedition crates grounded to terrain.sampleHeight
		const crates = world.props.filter( ( p ) => p.userData.propType === 'crate' );
		assert.ok( crates.length >= 2 );

		for ( let i = 0; i < crates.length; i ++ ) {

			const cy = world.terrain.sampleHeight( crates[ i ].position.x, crates[ i ].position.z );
			assert.ok( Math.abs( crates[ i ].position.y - cy ) < 1e-5 );

		}

		// Required actorSpots (summit, trail) & cameraAnchors (wide, medium, vista)
		for ( const spotKey of [ 'summit', 'trail' ] ) {

			const spot = world.actorSpots[ spotKey ];
			assert.ok( spot && spot.position instanceof Vector3 );
			const sy = world.terrain.sampleHeight( spot.position.x, spot.position.z );
			assert.ok( Math.abs( spot.position.y - sy ) < 1e-5 );

		}

		for ( const anchorKey of [ 'wide', 'medium', 'vista' ] ) {

			const anchor = world.cameraAnchors[ anchorKey ];
			assert.ok( anchor );
			const groundBelowCam = world.terrain.sampleHeight( anchor.position.x, anchor.position.z );
			assert.ok( anchor.position.y > groundBelowCam + 0.5, `Camera anchor "${ anchorKey }" must stay cleanly above terrain` );

		}

		world.dispose();
		assert.strictEqual( world.root.userData.disposed, true );

	} );

	it( 'builds URBAN_PLAZA_DAWN with grounded plaza floor, buildings/benches, lamps, trees, deterministic PLAZA_MILLING crowd, and honors materialResolver & skyBuilder hooks', () => {

		const customWoodMat = new MeshStandardMaterial( { color: 0xa05a2c, roughness: 0.4 } );
		let customMatDisposed = false;
		const origDispose = customWoodMat.dispose.bind( customWoodMat );
		customWoodMat.dispose = () => {

			customMatDisposed = true;
			origDispose();

		};

		let skyUpdatedCount = 0;
		let skyDisposed = false;

		const world = buildExteriorWorld( 'URBAN_PLAZA_DAWN', {
			seed: 2026,
			materialResolver: ( role ) => ( role === 'wood' ? customWoodMat : null ),
			skyBuilder: ( { preset } ) => {

				assert.strictEqual( preset, 'URBAN_PLAZA_DAWN' );
				const skyObj = new Object3D();
				skyObj.name = 'MockWebGPUSky';
				return {
					mesh: skyObj,
					update() {

						skyUpdatedCount ++;

					},
					dispose() {

						skyDisposed = true;

					}
				};

			}
		} );

		assert.strictEqual( world.preset, 'URBAN_PLAZA_DAWN' );
		assert.strictEqual( world.terrain, null );
		assert.ok( world.crowd && world.crowd.formation === CROWD_FORMATIONS.PLAZA_MILLING );
		assert.ok( world.root.getObjectByName( 'MockWebGPUSky' ) );

		// Plaza floor top strictly at y = 0
		const floor = world.root.getObjectByName( 'Plaza_LimestoneFloor' );
		assert.ok( floor );
		const floorBox = new Box3().setFromObject( floor );
		assert.ok( Math.abs( floorBox.max.y ) < 1e-5 );

		// Street lamps & stylized trees present
		const lamps = world.props.filter( ( p ) => p.userData.propType === 'streetLamp' );
		const trees = world.props.filter( ( p ) => p.userData.propType === 'stylizedTree' );
		assert.ok( lamps.length >= 4 );
		assert.ok( trees.length >= 4 );

		// Required actorSpots & cameraAnchors
		for ( const spotKey of [ 'center', 'north', 'south' ] ) {

			assert.ok( world.actorSpots[ spotKey ] && world.actorSpots[ spotKey ].position.y === 0 );

		}

		for ( const anchorKey of [ 'wide', 'medium', 'highEstablishing' ] ) {

			assert.ok( world.cameraAnchors[ anchorKey ] );

		}

		// Deterministic PLAZA_MILLING crowd + sky hook update
		world.update( 0.0 );
		const snap0 = snapshotCrowdMatrices( world.crowd );
		world.update( 2.4 );
		const snap2 = snapshotCrowdMatrices( world.crowd );
		assert.notDeepStrictEqual( snap0, snap2 );
		world.update( 0.0 );
		assert.deepStrictEqual( snapshotCrowdMatrices( world.crowd ), snap0 );
		assert.strictEqual( skyUpdatedCount, 3 );

		// External materialResolver material must NOT be disposed by world.dispose()
		world.dispose();
		assert.strictEqual( customMatDisposed, false, 'world.dispose() must not dispose external materialResolver materials' );
		assert.strictEqual( skyDisposed, true, 'world.dispose() must dispose skyBuilder handle' );

		origDispose();

	} );

} );

describe( 'Rusty3JS MovieBlueprint', () => {

	it( 'validates blueprints cleanly and catches invalid sets, archetypes, prop types, and missing dialogue speakers', () => {

		assert.strictEqual( BLUEPRINT_SCHEMA_VERSION, 1 );

		// Non-object root
		assert.strictEqual( validateMovieBlueprint( null ).valid, false );

		// Multiple targeted validation failures caught simultaneously
		const badBlueprint = {
			schemaVersion: 99,
			title: '',
			fps: - 24,
			width: 1281,
			height: 720,
			renderer: 'vulkan',
			look: 'NON_EXISTENT_LOOK',
			lens: 'FAKE_LENS_999',
			lut: 'FAKE_LUT',
			set: { type: 'interior', preset: 'UNDERWATER_VAULT' },
			cast: [
				{ id: 'host', archetype: 'ALIEN_OCTOPUS', spot: 'host' },
				{ id: 'host', archetype: 'EXPLAINER_HOST', spot: 'guest' }
			],
			props: [
				{ type: 'laserCannon', position: [ 0, 0, 0 ] }
			],
			dialogue: [
				{ id: 'd1', speaker: 'ghostNarrator', shot: 'INVALID_SHOT', start: - 1, duration: 0, text: 'Hello' },
				{ id: 'd2', speaker: '', duration: 1.5, text: 'No speaker' }
			],
			blocking: { lineSide: 0 }
		};

		const result = validateMovieBlueprint( badBlueprint );
		assert.strictEqual( result.valid, false );
		assert.strictEqual( result.normalized, null );

		const joined = result.errors.join( '\n' );
		assert.match( joined, /schemaVersion/ );
		assert.match( joined, /title/ );
		assert.match( joined, /fps/ );
		assert.match( joined, /renderer/ );
		assert.match( joined, /look/ );
		assert.match( joined, /lens/ );
		assert.match( joined, /lut/ );
		assert.match( joined, /unknown interior preset/ );
		assert.match( joined, /unknown archetype/ );
		assert.match( joined, /duplicated in cast/ );
		assert.match( joined, /StudioPropKit catalog/ );
		assert.match( joined, /not declared in cast/ );
		assert.match( joined, /speaker is required/ );
		assert.match( joined, /lineSide/ );

		// Unknown exterior preset caught cleanly
		const badExterior = validateMovieBlueprint( {
			title: 'Bad Exterior',
			set: { type: 'exterior', preset: 'VOLCANIC_CORE' }
		} );
		assert.strictEqual( badExterior.valid, false );
		assert.match( badExterior.errors.join( '\n' ), /unknown exterior preset/ );

		// compileMovieBlueprint throws on invalid blueprint
		assert.throws( () => compileMovieBlueprint( badExterior ), /Invalid blueprint/ );

	} );

	it( 'compiles a complete 2-actor interior dialogue movie with validated ShotManifest, 180-deg OTS camera cuts, lip-sync, listener gaze tracking, and bit-for-bit seek determinism', () => {

		const json = {
			schemaVersion: 1,
			title: 'My Explainer Short',
			fps: 30,
			width: 1280,
			height: 720,
			renderer: 'webgpu',
			look: 'PIXAR_WARM',
			lens: 'COOKE_S4_50',
			lut: 'KODAK_2383',
			set: { type: 'interior', preset: 'PODCAST_LOUNGE', seed: 42 },
			cast: [
				{ id: 'host', archetype: 'EXPLAINER_HOST', spot: 'host', height: 1.72, colors: { primary: 0x3b82f6 } },
				{ id: 'guest', archetype: 'HERO_STYLIZED', spot: 'guest', height: 1.82 }
			],
			props: [
				{ type: 'plantPot', position: [ 0, 0, - 1.2 ], rotationY: 0.4, scale: 1.0 }
			],
			dialogue: [
				{
					id: 's01',
					speaker: 'host',
					shot: 'OTS_B_TO_A',
					start: 0,
					duration: 2.0,
					text: 'Welcome to Rusty3JS deterministic cinema!',
					emotion: 'happy',
					pose: 'PRESENTING_RIGHT'
				},
				{
					id: 's02',
					speaker: 'guest',
					shot: 'OTS_A_TO_B',
					start: 2.0,
					duration: 2.0,
					text: 'Offline WebGPU cinema at one hundred frames per second!',
					emotion: 'confident',
					pose: 'POINTING'
				}
			],
			blocking: { lineSide: 1 }
		};

		const val = validateMovieBlueprint( json );
		assert.strictEqual( val.valid, true, `Expected valid blueprint, got errors: ${ val.errors.join( '; ' ) }` );
		assert.strictEqual( val.errors.length, 0 );

		const movie = compileMovieBlueprint( json );

		// Structural checks
		assert.ok( movie.scene instanceof Scene );
		assert.ok( movie.camera instanceof CineCamera );
		assert.strictEqual( movie.set.preset, 'PODCAST_LOUNGE' );
		assert.ok( movie.cast.host && movie.cast.guest );
		assert.strictEqual( movie.props.length, 1 );
		assert.strictEqual( movie.props[ 0 ].userData.propType, 'plantPot' );
		assert.ok( movie.choreographer );
		assert.ok( movie.blockingRig && movie.blockingRig.isCameraBlockingRig );
		assert.strictEqual( movie.totalFrames, 120 );
		assert.strictEqual( movie.duration, 4.0 );

		// Manifest passes validateShotManifest cleanly
		const mVal = validateShotManifest( movie.manifest );
		assert.strictEqual( mVal.valid, true, `Compiled ShotManifest errors: ${ mVal.errors.join( '; ' ) }` );
		assert.strictEqual( mVal.errors.length, 0 );
		assert.strictEqual( mVal.warnings.length, 0 );
		assert.strictEqual( movie.manifest.shots.length, 2 );
		assert.strictEqual( movie.manifest.shots[ 0 ].camera.blockingShot, 'OTS_B_TO_A' );
		assert.strictEqual( movie.manifest.shots[ 1 ].camera.blockingShot, 'OTS_A_TO_B' );

		// Frame 0 (Beat 0: host speaks, OTS_B_TO_A) vs Frame 60 (Beat 1: guest speaks, OTS_A_TO_B)
		const line = movie.blockingRig.getLineOfAction();

		const f0 = movie.evaluateFrame( 0 );
		assert.strictEqual( f0.shotIndex, 0 );
		assert.strictEqual( f0.shot.id, 's01' );
		assert.strictEqual( f0.isShotCut, true );
		assert.strictEqual( f0.time, 0 );
		const camPos0 = movie.camera.position.clone();
		const dot0 = new Vector3().subVectors( camPos0, line.origin ).dot( line.cameraSideNormal );
		assert.ok( dot0 > 0, 'Shot 0 (OTS_B_TO_A) must obey 180-degree lineSide = +1' );

		const f60 = movie.evaluateFrame( 60 );
		assert.strictEqual( f60.shotIndex, 1 );
		assert.strictEqual( f60.shot.id, 's02' );
		assert.strictEqual( f60.isShotCut, true );
		assert.strictEqual( f60.time, 2.0 );
		const camPos60 = movie.camera.position.clone();
		const dot60 = new Vector3().subVectors( camPos60, line.origin ).dot( line.cameraSideNormal );
		assert.ok( dot60 > 0, 'Shot 1 (OTS_A_TO_B) must obey 180-degree lineSide = +1' );

		// Real camera cut across OTS reverse angles (cam moved from behind guest (+X) to behind host (-X))
		assert.ok( camPos0.distanceTo( camPos60 ) > 2.0, 'OTS_B_TO_A -> OTS_A_TO_B must execute a real reverse camera cut' );
		assert.ok( camPos0.x > 0 && camPos60.x < 0, `Expected OTS_B_TO_A at +X and OTS_A_TO_B at -X (got ${ camPos0.x }, ${ camPos60.x })` );

		// Speaker jaw lip-sync active while silent listener jaw remains closed
		let maxHostJawS01 = 0;

		for ( let frame = 6; frame <= 54; frame += 3 ) {

			const res = movie.evaluateFrame( frame );
			assert.strictEqual( res.shotIndex, 0 );
			assert.strictEqual( res.isShotCut, false );
			if ( movie.cast.host.bones.jaw.rotation.x > maxHostJawS01 ) {

				maxHostJawS01 = movie.cast.host.bones.jaw.rotation.x;

			}

			assert.ok( Math.abs( movie.cast.guest.bones.jaw.rotation.x ) < 1e-6, `Silent listener guest jaw must stay neutral at frame ${ frame }` );

		}

		assert.ok( maxHostJawS01 > 0.08, `Speaking host jaw must open significantly during s01 (max=${ maxHostJawS01 })` );

		let maxGuestJawS02 = 0;

		for ( let frame = 66; frame <= 114; frame += 3 ) {

			const res = movie.evaluateFrame( frame );
			assert.strictEqual( res.shotIndex, 1 );
			assert.strictEqual( res.choreography.actorStates.guest.isSpeaking, true );
			assert.strictEqual( res.choreography.actorStates.host.isSpeaking, false );

			if ( movie.cast.guest.bones.jaw.rotation.x > maxGuestJawS02 ) {

				maxGuestJawS02 = movie.cast.guest.bones.jaw.rotation.x;

			}

			// After the 0.35s smooth emotion crossfade from beat 0 ("happy") finishes (t >= 2.4s, frame >= 72), silent listener host jaw is neutral
			if ( frame >= 72 ) {

				assert.ok( Math.abs( movie.cast.host.bones.jaw.rotation.x ) < 1e-6, `Silent listener host jaw must stay neutral at frame ${ frame }` );

			}

		}

		assert.ok( maxGuestJawS02 > 0.08, `Speaking guest jaw must open significantly during s02 (max=${ maxGuestJawS02 })` );

		// Listener gaze tracking: guest turns neck+head toward host in s01; host turns toward guest in s02
		const eulerNeck = new Euler( 0, 0, 0, 'YXZ' );
		const eulerHead = new Euler( 0, 0, 0, 'YXZ' );

		const midS01 = movie.evaluateFrame( 30 );
		assert.strictEqual( midS01.choreography.actorStates.guest.gazeTargetActorId, 'host' );
		assert.ok( midS01.choreography.actorStates.guest.gazeYaw < - 0.1, `Guest should turn right (-yaw) toward host, got ${ midS01.choreography.actorStates.guest.gazeYaw }` );
		eulerNeck.setFromQuaternion( movie.cast.guest.bones.neck.quaternion, 'YXZ' );
		eulerHead.setFromQuaternion( movie.cast.guest.bones.head.quaternion, 'YXZ' );
		assert.ok( eulerNeck.y + eulerHead.y < - 0.1 );

		const midS02 = movie.evaluateFrame( 90 );
		assert.strictEqual( midS02.choreography.actorStates.host.gazeTargetActorId, 'guest' );
		assert.ok( midS02.choreography.actorStates.host.gazeYaw > 0.1, `Host should turn left (+yaw) toward guest, got ${ midS02.choreography.actorStates.host.gazeYaw }` );
		eulerNeck.setFromQuaternion( movie.cast.host.bones.neck.quaternion, 'YXZ' );
		eulerHead.setFromQuaternion( movie.cast.host.bones.head.quaternion, 'YXZ' );
		assert.ok( eulerNeck.y + eulerHead.y > 0.1 );

		// Bit-for-bit seek determinism across random timeline jumps
		movie.evaluateFrame( 25 );
		const snapF25Cam = snapshotCamera( movie.camera );
		const snapF25Host = snapshotCharacterRig( movie.cast.host );
		const snapF25Guest = snapshotCharacterRig( movie.cast.guest );

		movie.evaluateFrame( 95 );
		const snapF95Cam = snapshotCamera( movie.camera );
		const snapF95Host = snapshotCharacterRig( movie.cast.host );
		const snapF95Guest = snapshotCharacterRig( movie.cast.guest );

		// Seek backwards to 25 and forward to 95 again
		movie.evaluateFrame( 0 );
		movie.evaluateFrame( 25 );
		assert.deepStrictEqual( snapshotCamera( movie.camera ), snapF25Cam );
		assert.deepStrictEqual( snapshotCharacterRig( movie.cast.host ), snapF25Host );
		assert.deepStrictEqual( snapshotCharacterRig( movie.cast.guest ), snapF25Guest );

		movie.evaluateFrame( 95 );
		assert.deepStrictEqual( snapshotCamera( movie.camera ), snapF95Cam );
		assert.deepStrictEqual( snapshotCharacterRig( movie.cast.host ), snapF95Host );
		assert.deepStrictEqual( snapshotCharacterRig( movie.cast.guest ), snapF95Guest );

		// evaluateTime( 2.0 ) matches evaluateFrame( 60 ) exactly
		const byTime = movie.evaluateTime( 2.0 );
		assert.strictEqual( byTime.shotIndex, 1 );
		assert.strictEqual( byTime.isShotCut, true );
		assert.deepStrictEqual( movie.camera.position.toArray(), camPos60.toArray() );

		// Clean idempotent dispose()
		movie.dispose();
		movie.dispose();
		assert.strictEqual( movie.scene.userData.disposed, true );
		assert.strictEqual( movie.set.root.userData.disposed, true );

	} );

	it( 'compiles exterior showcase movies (COASTAL_SUNSET_BAY crane & CYBERPUNK_RAIN_AVENUE crowd) with valid manifests, dynamic set.update(), seek determinism, and clean dispose()', () => {

		// 1. Coastal Sunset Bay showcase (no dialogue: auto-synthesized wide + craneStart->craneEnd)
		const coastalMovie = compileMovieBlueprint( {
			schemaVersion: 1,
			title: 'Coastal Sunset Showcase',
			fps: 24,
			width: 1920,
			height: 1080,
			renderer: 'webgpu',
			look: 'ANIME_GOLDEN_HOUR',
			set: { type: 'exterior', preset: 'COASTAL_SUNSET_BAY', seed: 42 },
			duration: 4.0,
			cast: [
				{ id: 'explorer', archetype: 'HERO_STYLIZED', spot: 'pier' }
			],
			props: [
				{ type: 'crate', position: [ - 2.0, 0, 2.0 ], rotationY: 0.25, scale: 0.9 }
			]
		} );

		assert.strictEqual( validateShotManifest( coastalMovie.manifest ).valid, true );
		assert.strictEqual( coastalMovie.blockingRig, null, 'Single-actor showcase should not create a 2-actor blockingRig' );
		assert.strictEqual( coastalMovie.totalFrames, 96 );
		assert.strictEqual( coastalMovie.manifest.shots.length, 2 );

		// Verify explorer grounded cleanly on pier deck & extra crate grounded to terrain
		assert.ok( coastalMovie.cast.explorer.root.position.distanceTo( coastalMovie.set.actorSpots.pier.position ) < 1e-6 );
		const expectedCrateY = coastalMovie.set.terrain.sampleHeight( - 2.0, 2.0 );
		assert.ok( Math.abs( coastalMovie.props[ 0 ].position.y - expectedCrateY ) < 1e-5 );

		// Crane shot smoothly moves camera between craneStart and craneEnd
		const craneShot = coastalMovie.manifest.shots[ 1 ];
		coastalMovie.evaluateFrame( craneShot.startFrame );
		const craneStartPos = coastalMovie.camera.position.clone();
		coastalMovie.evaluateFrame( craneShot.endFrame );
		const craneEndPos = coastalMovie.camera.position.clone();
		assert.ok( craneStartPos.distanceTo( craneEndPos ) > 5.0, 'Crane shot must sweep camera smoothly from craneStart to craneEnd' );
		assert.ok( craneStartPos.distanceTo( coastalMovie.set.cameraAnchors.craneStart.position ) < 1e-4 );
		assert.ok( craneEndPos.distanceTo( coastalMovie.set.cameraAnchors.craneEnd.position ) < 1e-4 );

		coastalMovie.dispose();
		assert.strictEqual( coastalMovie.scene.userData.disposed, true );

		// 2. Cyberpunk Rain Avenue showcase with explicit anchor shots & CrowdDirector deterministic updates
		const cyberMovie = compileMovieBlueprint( {
			schemaVersion: 1,
			title: 'Neon Rain Walkthrough',
			fps: 30,
			width: 1280,
			height: 720,
			renderer: 'webgpu',
			look: 'BLADE_RUNNER_NOIR',
			lens: 'PANAVISION_C_SERIES_40',
			lut: 'TEAL_ORANGE',
			set: { type: 'exterior', preset: 'CYBERPUNK_RAIN_AVENUE', seed: 99, crowdCount: 20 },
			shots: [
				{ id: 'cyber_wide', anchor: 'wide', duration: 1.5 },
				{ id: 'cyber_low', anchor: 'lowHero', duration: 1.5 }
			]
		} );

		assert.strictEqual( validateShotManifest( cyberMovie.manifest ).valid, true );
		assert.strictEqual( cyberMovie.totalFrames, 90 );
		assert.ok( cyberMovie.set.crowd && cyberMovie.set.crowd.count === 20 );

		const c0 = cyberMovie.evaluateFrame( 0 );
		assert.strictEqual( c0.shot.id, 'cyber_wide' );
		assert.strictEqual( c0.isShotCut, true );
		const crowdAt0 = snapshotCrowdMatrices( cyberMovie.set.crowd );
		const camAt0 = snapshotCamera( cyberMovie.camera );

		const c45 = cyberMovie.evaluateFrame( 45 );
		assert.strictEqual( c45.shot.id, 'cyber_low' );
		assert.strictEqual( c45.isShotCut, true );
		const crowdAt45 = snapshotCrowdMatrices( cyberMovie.set.crowd );
		const camAt45 = snapshotCamera( cyberMovie.camera );

		assert.notDeepStrictEqual( crowdAt0, crowdAt45, 'Crowd must advance deterministically between frame 0 and frame 45' );
		assert.notDeepStrictEqual( camAt0.position, camAt45.position, 'Camera must cut from wide to lowHero anchor' );

		// Bit-for-bit seek determinism back to frame 0 and forward to frame 45
		cyberMovie.evaluateFrame( 0 );
		assert.deepStrictEqual( snapshotCrowdMatrices( cyberMovie.set.crowd ), crowdAt0 );
		assert.deepStrictEqual( snapshotCamera( cyberMovie.camera ), camAt0 );

		cyberMovie.evaluateFrame( 45 );
		assert.deepStrictEqual( snapshotCrowdMatrices( cyberMovie.set.crowd ), crowdAt45 );
		assert.deepStrictEqual( snapshotCamera( cyberMovie.camera ), camAt45 );

		cyberMovie.dispose();
		assert.strictEqual( cyberMovie.scene.userData.disposed, true );

	} );

	it( 'compiles a 2-actor dialogue movie on uneven ALPINE_OVERLOOK terrain and respects autoFace: false', () => {

		const alpineMovie = compileMovieBlueprint( {
			schemaVersion: 1,
			title: 'Alpine Summit Dialogue',
			fps: 24,
			width: 1280,
			height: 720,
			set: { type: 'exterior', preset: 'ALPINE_OVERLOOK', seed: 12 },
			cast: [
				{ id: 'guide', archetype: 'HERO_STYLIZED', spot: 'summit' },
				{ id: 'hiker', archetype: 'EXPLAINER_HOST', spot: 'trail' }
			],
			dialogue: [
				{ id: 'a1', speaker: 'guide', duration: 1.5, text: 'Look at that alpine ridge!', emotion: 'confident' },
				{ id: 'a2', speaker: 'hiker', duration: 1.5, text: 'Every tree is grounded right onto the heightfield!', emotion: 'happy' }
			]
		} );

		assert.strictEqual( validateShotManifest( alpineMovie.manifest ).valid, true );
		assert.ok( alpineMovie.blockingRig );
		assert.strictEqual( alpineMovie.totalFrames, 72 );

		// Both actors grounded strictly to terrain.sampleHeight
		const guidePos = alpineMovie.cast.guide.root.position;
		const hikerPos = alpineMovie.cast.hiker.root.position;
		assert.ok( Math.abs( guidePos.y - alpineMovie.set.terrain.sampleHeight( guidePos.x, guidePos.z ) ) < 1e-5 );
		assert.ok( Math.abs( hikerPos.y - alpineMovie.set.terrain.sampleHeight( hikerPos.x, hikerPos.z ) ) < 1e-5 );

		// Smart automatic coverage progression on uneven terrain
		assert.strictEqual( alpineMovie.manifest.shots[ 0 ].camera.blockingShot, 'MASTER_WIDE' );
		assert.strictEqual( alpineMovie.manifest.shots[ 1 ].camera.blockingShot, 'OTS_A_TO_B' );

		const f0 = alpineMovie.evaluateFrame( 0 );
		const f36 = alpineMovie.evaluateFrame( 36 );
		assert.strictEqual( f0.shotIndex, 0 );
		assert.strictEqual( f36.shotIndex, 1 );
		assert.strictEqual( f36.isShotCut, true );

		alpineMovie.dispose();

		// autoFace: false preserves set spot rotations without overwriting
		const manualFace = compileMovieBlueprint( {
			title: 'Manual Facing Check',
			set: { type: 'interior', preset: 'PODCAST_LOUNGE', seed: 7 },
			cast: [
				{ id: 'a', archetype: 'EXPLAINER_HOST', spot: 'host' },
				{ id: 'b', archetype: 'HERO_STYLIZED', spot: 'guest', rotationY: 1.25 }
			],
			blocking: { autoFace: false }
		} );

		assert.ok( Math.abs( manualFace.cast.a.root.rotation.y - manualFace.set.actorSpots.host.rotationY ) < 1e-6 );
		assert.ok( Math.abs( manualFace.cast.b.root.rotation.y - 1.25 ) < 1e-6 );
		manualFace.dispose();

	} );

} );
