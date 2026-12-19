import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Box3,
	BoxGeometry,
	Group,
	Mesh,
	MeshStandardMaterial,
	Object3D,
	PerspectiveCamera,
	Vector3
} from 'three';

import {
	STUDIO_SET_PRESETS,
	buildFurnishedStudio
} from '../../examples/jsm/scene/InteriorDecorator.js';

import {
	BLOCKING_SHOT_TYPES,
	CameraBlockingRig,
	compileDialogueManifest
} from '../../examples/jsm/cine/CameraBlocking.js';

import { CineCamera } from '../../examples/jsm/cine/CineCamera.js';
import { applyStudioMaterialsByRole } from '../../examples/jsm/cine/MaterialLibrary.js';
import { buildStylizedCharacter } from '../../examples/jsm/animation/StylizedCharacterBuilder.js';
import { resolveShotAtFrame, validateShotManifest } from '../../examples/jsm/offline/ShotManifest.js';

const EXPECTED_SET_PRESETS = [
	'EXPLAINER_DESK_STUDIO',
	'PODCAST_LOUNGE',
	'ARCHITECT_LOFT',
	'CYBERPUNK_CONTROL_ROOM',
	'GALLERY_ATELIER'
];

const EXPECTED_SHOT_TYPES = [
	'MASTER_WIDE',
	'TWO_SHOT',
	'OTS_A_TO_B',
	'OTS_B_TO_A',
	'CU_A',
	'CU_B',
	'MCU_A',
	'MCU_B',
	'LOW_HERO_A',
	'HIGH_ESTABLISHING'
];

function collectMeshes( root ) {

	const meshes = [];
	root.traverse( ( obj ) => {

		if ( obj.isMesh ) meshes.push( obj );

	} );
	return meshes;

}

function collectObstacleBoxes( set ) {

	const boxes = [];
	const roots = [ set.propsGroup, set.fixturesGroup ];

	for ( let r = 0; r < roots.length; r ++ ) {

		const container = roots[ r ];

		for ( let i = 0; i < container.children.length; i ++ ) {

			const child = container.children[ i ];
			if ( child.userData.isFloorCovering || child.userData.isWallMounted || child.userData.isCeilingMounted ) continue;

			const box = new Box3().setFromObject( child );
			if ( box.isEmpty() ) continue;
			if ( box.max.y < 0.05 || box.min.y > 1.75 ) continue;

			boxes.push( { name: child.name, box } );

		}

	}

	return boxes;

}

describe( 'Rusty3JS InteriorDecorator', () => {

	it( 'exports deeply frozen STUDIO_SET_PRESETS with all 5 presets and validates presetName', () => {

		assert.strictEqual( Object.isFrozen( STUDIO_SET_PRESETS ), true );
		assert.deepStrictEqual( Object.keys( STUDIO_SET_PRESETS ), EXPECTED_SET_PRESETS );

		for ( const key of EXPECTED_SET_PRESETS ) {

			const preset = STUDIO_SET_PRESETS[ key ];
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.strictEqual( Object.isFrozen( preset.room ), true );
			assert.strictEqual( Object.isFrozen( preset.room.omitWalls ), true );
			assert.strictEqual( Object.isFrozen( preset.palette ), true );
			assert.strictEqual( Object.isFrozen( preset.lighting ), true );
			assert.strictEqual( Object.isFrozen( preset.actorSpots ), true );
			assert.strictEqual( Object.isFrozen( preset.actorSpots.host ), true );
			assert.strictEqual( Object.isFrozen( preset.cameraAnchors ), true );
			assert.strictEqual( Object.isFrozen( preset.cameraAnchors.wide ), true );

		}

		assert.throws( () => buildFurnishedStudio( 'UNDERWATER_CAVE' ), /Unknown studio set preset/ );
		assert.throws( () => buildFurnishedStudio( '' ), /non-empty string/ );

	} );

	it( 'builds all 5 studio presets grounded at y = 0 with collision-free actorSpots, cameraAnchors, lightRig, role tags, and clean dispose()', () => {

		for ( const presetName of EXPECTED_SET_PRESETS ) {

			const set = buildFurnishedStudio( presetName, { seed: 42 } );

			assert.strictEqual( set.preset, presetName );
			assert.ok( set.root instanceof Group );
			assert.ok( set.room instanceof Group );
			assert.ok( set.props.length >= 3, `${ presetName } should include curated StudioPropKit props` );

			// Open south camera wall & floor top strictly at y = 0
			assert.strictEqual( set.room.getObjectByName( 'Wall_South' ), undefined, `${ presetName } must omit south wall` );
			assert.ok( set.room.getObjectByName( 'Wall_North' ), `${ presetName } must have north wall` );

			const floorMesh = set.room.getObjectByName( 'Floor' );
			assert.ok( floorMesh );
			const floorBox = new Box3().setFromObject( floorMesh );
			assert.ok( Math.abs( floorBox.max.y ) < 1e-5, `${ presetName } floor top must sit at y = 0 (got ${ floorBox.max.y })` );

			// All props and fixtures grounded cleanly above or on y = 0
			const propsBox = new Box3().setFromObject( set.propsGroup );
			assert.ok( ! propsBox.isEmpty() );
			assert.ok( propsBox.min.y >= - 1e-4 && propsBox.min.y <= 1e-3, `${ presetName } props must ground cleanly at y = 0 (got min.y = ${ propsBox.min.y })` );

			const fixturesBox = new Box3().setFromObject( set.fixturesGroup );
			assert.ok( ! fixturesBox.isEmpty() );
			assert.ok( fixturesBox.min.y >= - 1e-4, `${ presetName } fixtures must not penetrate below y = 0 (got min.y = ${ fixturesBox.min.y })` );

			// Every child mesh must have a clean non-empty userData.role string
			const meshes = collectMeshes( set.root );
			assert.ok( meshes.length > 20, `${ presetName } should contain rich multi-mesh interior geometry` );

			for ( let i = 0; i < meshes.length; i ++ ) {

				const m = meshes[ i ];
				assert.strictEqual(
					typeof m.userData.role === 'string' && m.userData.role.length > 0,
					true,
					`${ presetName } mesh "${ m.name }" is missing userData.role`
				);

			}

			// Valid actorSpots inside room walls with ZERO furniture collisions
			const halfW = set.presetConfig.room.width * 0.5;
			const halfD = set.presetConfig.room.depth * 0.5;
			const ceilingY = set.presetConfig.room.height;

			// Every non-rug prop & fixture fits inside interior room bounds and has zero 3D overlaps
			const placedItems = [];

			for ( const container of [ set.propsGroup, set.fixturesGroup ] ) {

				for ( let i = 0; i < container.children.length; i ++ ) {

					const child = container.children[ i ];
					if ( child.userData.isFloorCovering ) continue;

					const box = new Box3().setFromObject( child );
					assert.ok( ! box.isEmpty() );
					assert.ok(
						box.min.x >= - halfW - 0.02 && box.max.x <= halfW + 0.02 &&
						box.min.z >= - halfD - 0.02 && box.max.z <= halfD + 0.02 &&
						box.min.y >= - 0.01 && box.max.y <= ceilingY + 0.01,
						`${ presetName } item "${ child.name }" exceeds room interior bounds`
					);
					placedItems.push( { name: child.name, box } );

				}

			}

			for ( let i = 0; i < placedItems.length; i ++ ) {

				for ( let j = i + 1; j < placedItems.length; j ++ ) {

					const a = placedItems[ i ];
					const b = placedItems[ j ];
					const ox = Math.min( a.box.max.x, b.box.max.x ) - Math.max( a.box.min.x, b.box.min.x );
					const oy = Math.min( a.box.max.y, b.box.max.y ) - Math.max( a.box.min.y, b.box.min.y );
					const oz = Math.min( a.box.max.z, b.box.max.z ) - Math.max( a.box.min.z, b.box.min.z );
					assert.strictEqual(
						ox > 0.03 && oy > 0.03 && oz > 0.03,
						false,
						`${ presetName } overlap between "${ a.name }" and "${ b.name }"`
					);

				}

			}

			const obstacles = collectObstacleBoxes( set );
			const actorRadius = 0.28;

			for ( const spotKey of [ 'host', 'guest', 'center', 'hero' ] ) {

				const spot = set.actorSpots[ spotKey ];
				assert.ok( spot, `${ presetName } missing actorSpot "${ spotKey }"` );
				assert.ok( spot.position instanceof Vector3 );
				assert.strictEqual( spot.position.y, 0, `${ presetName }.actorSpots.${ spotKey } must be grounded at y = 0` );
				assert.ok( Number.isFinite( spot.rotationY ) );
				assert.ok(
					Math.abs( spot.position.x ) < halfW - 0.35 && Math.abs( spot.position.z ) < halfD - 0.35,
					`${ presetName }.actorSpots.${ spotKey } must lie comfortably inside room interior`
				);
				assert.ok( set.root.getObjectByName( `actor_${ spotKey }` ), `${ presetName } missing scene marker actor_${ spotKey }` );

				for ( let o = 0; o < obstacles.length; o ++ ) {

					const ob = obstacles[ o ];
					const overlapsX = spot.position.x + actorRadius > ob.box.min.x && spot.position.x - actorRadius < ob.box.max.x;
					const overlapsZ = spot.position.z + actorRadius > ob.box.min.z && spot.position.z - actorRadius < ob.box.max.z;
					assert.strictEqual(
						overlapsX && overlapsZ,
						false,
						`${ presetName }.actorSpots.${ spotKey } collides with obstacle "${ ob.name }"`
					);

				}

			}

			// Valid cameraAnchors
			for ( const anchorKey of [ 'wide', 'medium', 'closeUp', 'sideAngle' ] ) {

				const anchor = set.cameraAnchors[ anchorKey ];
				assert.ok( anchor, `${ presetName } missing cameraAnchor "${ anchorKey }"` );
				assert.ok( anchor.position instanceof Vector3 );
				assert.ok( anchor.target instanceof Vector3 );
				assert.ok( anchor.focalLength > 0 && Number.isFinite( anchor.focalLength ) );
				assert.ok( anchor.fStop > 0 && Number.isFinite( anchor.fStop ) );
				assert.ok( anchor.position.distanceTo( anchor.target ) > 0.5 );
				assert.ok( set.root.getObjectByName( `camera_${ anchorKey }` ), `${ presetName } missing scene marker camera_${ anchorKey }` );

			}

			assert.ok( set.cameraAnchors.wide.focalLength <= 35 );
			assert.ok( set.cameraAnchors.closeUp.focalLength >= 75 );

			// StudioLightRig attached cleanly
			assert.ok( set.lightRig && set.lightRig.isStudioLightRig === true );
			assert.strictEqual( set.lightRig.parent, set.root );

			// Clean idempotent dispose()
			let disposedGeoCount = 0;
			const sampleMesh = set.room.getObjectByName( 'Floor' );
			const origDispose = sampleMesh.geometry.dispose.bind( sampleMesh.geometry );
			sampleMesh.geometry.dispose = () => {

				disposedGeoCount ++;
				origDispose();

			};

			set.dispose();
			set.dispose(); // idempotent second call
			assert.strictEqual( set.root.userData.disposed, true );
			assert.strictEqual( disposedGeoCount, 1 );

		}

	} );

	it( 'supports includeLightRig: false, custom materialResolver without disposing external materials, and 1-line applyStudioMaterialsByRole()', () => {

		const customFloorMat = new MeshStandardMaterial( { color: 0x112233 } );
		const customWoodMat = new MeshStandardMaterial( { color: 0x443322 } );
		let customFloorDisposed = false;
		customFloorMat.dispose = () => {

			customFloorDisposed = true;

		};

		const queriedRoles = new Set();

		const set = buildFurnishedStudio( 'explainer_desk_studio', {
			seed: 77,
			includeLightRig: false,
			materialResolver: ( role ) => {

				queriedRoles.add( role );
				if ( role === 'floor' ) return customFloorMat;
				if ( role === 'wood' ) return customWoodMat;
				return null;

			}
		} );

		assert.strictEqual( set.preset, 'EXPLAINER_DESK_STUDIO' );
		assert.strictEqual( set.lightRig, null );
		assert.ok( queriedRoles.has( 'floor' ) );
		assert.ok( queriedRoles.has( 'wood' ) );
		assert.strictEqual( set.room.getObjectByName( 'Floor' ).material, customFloorMat );

		const woodMeshes = collectMeshes( set.propsGroup ).filter( ( m ) => m.userData.role === 'wood' );
		assert.ok( woodMeshes.length > 0 );

		for ( let i = 0; i < woodMeshes.length; i ++ ) {

			assert.strictEqual( woodMeshes[ i ].material, customWoodMat );

		}

		// Disposing set must NOT dispose caller-owned materials returned by materialResolver
		set.dispose();
		assert.strictEqual( customFloorDisposed, false );
		customWoodMat.dispose();

		// One-line upgrade to procedural WebGPU PBR materials via applyStudioMaterialsByRole()
		const upgradeSet = buildFurnishedStudio( 'CYBERPUNK_CONTROL_ROOM', { includeLightRig: false } );
		const upgraded = applyStudioMaterialsByRole( upgradeSet.root, undefined, { rendererType: 'webgpu' } );
		assert.ok( upgraded.assignedCount >= 10, `Expected procedural role upgrades, got ${ upgraded.assignedCount }` );
		assert.ok( upgraded.materials.size >= 4 );

		for ( const mat of upgraded.materials.values() ) {

			mat.dispose();

		}

		upgradeSet.dispose();

	} );

} );

describe( 'Rusty3JS CameraBlocking & 180-Degree Line-of-Action Solver', () => {

	it( 'exports deeply frozen BLOCKING_SHOT_TYPES with all 10 coverage setups', () => {

		assert.strictEqual( Object.isFrozen( BLOCKING_SHOT_TYPES ), true );
		assert.deepStrictEqual( Object.keys( BLOCKING_SHOT_TYPES ), EXPECTED_SHOT_TYPES );

		for ( const key of EXPECTED_SHOT_TYPES ) {

			const spec = BLOCKING_SHOT_TYPES[ key ];
			assert.strictEqual( spec.name, key );
			assert.strictEqual( Object.isFrozen( spec ), true );
			assert.ok( spec.focalLength > 0 );
			assert.ok( spec.fStop > 0 );

		}

	} );

	it( 'mathematically enforces the 180-degree rule across all 10 shots on rotated/diagonal Object3D actors for both lineSide = +1 and -1', () => {

		// Rotated diagonal A-B line offset from world origin
		const geoA = new BoxGeometry( 0.45, 1.80, 0.35 );
		const geoB = new BoxGeometry( 0.45, 1.68, 0.35 );
		const mat = new MeshStandardMaterial();

		const actorA = new Mesh( geoA, mat );
		actorA.position.set( 1.2, 0.90, - 2.4 ); // base at y = 0, height = 1.80
		actorA.rotation.y = 0.65;

		const actorB = new Mesh( geoB, mat );
		actorB.position.set( 3.1, 0.84, - 0.8 ); // diagonal separation ~2.48m, base at y = 0, height = 1.68
		actorB.rotation.y = - 2.3;

		const normals = {};

		for ( const lineSide of [ 1, - 1 ] ) {

			const rig = new CameraBlockingRig( actorA, actorB, { lineSide, eyeHeightRatio: 0.88 } );
			const line = rig.getLineOfAction();

			assert.strictEqual( line.lineSide, lineSide );
			assert.ok( Math.abs( line.axis.y ) < 1e-6, 'line-of-action axis must be horizontal' );
			assert.ok( Math.abs( line.cameraSideNormal.y ) < 1e-6, 'cameraSideNormal must be horizontal' );
			assert.ok( Math.abs( line.axis.length() - 1 ) < 1e-6 );
			assert.ok( Math.abs( line.cameraSideNormal.length() - 1 ) < 1e-6 );
			assert.ok( Math.abs( line.axis.dot( line.cameraSideNormal ) ) < 1e-6, 'cameraSideNormal must be strictly perpendicular to A-B axis' );

			normals[ lineSide ] = line.cameraSideNormal.clone();

			const coverage = rig.getCoverageSet();
			assert.deepStrictEqual( Object.keys( coverage ), EXPECTED_SHOT_TYPES );

			const posA = new Vector3( 1.2, 0, - 2.4 );
			const posB = new Vector3( 3.1, 0, - 0.8 );
			const eyeA = new Vector3( 1.2, 1.80 * 0.88, - 2.4 );
			const eyeB = new Vector3( 3.1, 1.68 * 0.88, - 0.8 );
			const mid = new Vector3().addVectors( posA, posB ).multiplyScalar( 0.5 );

			for ( const shotKey of EXPECTED_SHOT_TYPES ) {

				const shot = coverage[ shotKey ];
				assert.strictEqual( shot.shotType, shotKey );
				assert.ok( shot.position instanceof Vector3 );
				assert.ok( shot.target instanceof Vector3 );

				// Strict 180-degree mathematical proof: (camPos - mid) . cameraSideNormal > 0
				const dot = new Vector3().subVectors( shot.position, mid ).dot( line.cameraSideNormal );
				assert.ok( dot > 0.25, `lineSide=${ lineSide } shot ${ shotKey } violated 180-degree line (dot = ${ dot })` );
				assert.ok( Math.abs( shot.sideDot - dot ) < 1e-6, `sideDot mismatch on ${ shotKey }` );
				assert.ok( shot.focusDistance > 0.1 );

			}

			// Distinct film-grammar focal lengths
			assert.ok( coverage.CU_A.focalLength >= 75 );
			assert.ok( coverage.CU_B.focalLength >= 75 );
			assert.ok( coverage.MASTER_WIDE.focalLength <= 35 );
			assert.ok( coverage.HIGH_ESTABLISHING.focalLength <= 30 );
			assert.ok( coverage.CU_A.focalLength > coverage.MCU_A.focalLength );
			assert.ok( coverage.MCU_A.focalLength > coverage.OTS_A_TO_B.focalLength );
			assert.ok( coverage.OTS_A_TO_B.focalLength > coverage.MASTER_WIDE.focalLength );

			// OTS_A_TO_B must sit strictly behind A looking toward B, focused on B
			const otsAB = coverage.OTS_A_TO_B;
			assert.ok( new Vector3().subVectors( otsAB.position, posA ).dot( line.axis ) < - 0.5, 'OTS_A_TO_B must be behind actor A' );
			assert.ok( new Vector3().subVectors( otsAB.target, otsAB.position ).dot( line.axis ) > 1.0, 'OTS_A_TO_B must look toward actor B' );
			assert.ok( otsAB.target.distanceTo( eyeB ) < 1e-5, 'OTS_A_TO_B target should aim at actor B eyes' );
			assert.ok( Math.abs( otsAB.focusDistance - otsAB.position.distanceTo( eyeB ) ) < 1e-5 );

			// OTS_B_TO_A must sit strictly behind B looking toward A, focused on A
			const otsBA = coverage.OTS_B_TO_A;
			assert.ok( new Vector3().subVectors( otsBA.position, posB ).dot( line.axis ) > 0.5, 'OTS_B_TO_A must be behind actor B' );
			assert.ok( new Vector3().subVectors( otsBA.target, otsBA.position ).dot( line.axis ) < - 1.0, 'OTS_B_TO_A must look toward actor A' );
			assert.ok( otsBA.target.distanceTo( eyeA ) < 1e-5 );
			assert.ok( Math.abs( otsBA.focusDistance - otsBA.position.distanceTo( eyeA ) ) < 1e-5 );

			// Close-ups focus directly on speaking actor's eyes
			assert.ok( Math.abs( coverage.CU_A.focusDistance - coverage.CU_A.position.distanceTo( eyeA ) ) < 1e-5 );
			assert.ok( Math.abs( coverage.CU_B.focusDistance - coverage.CU_B.position.distanceTo( eyeB ) ) < 1e-5 );

			// Low hero looks upward; High establishing looks downward
			assert.ok( coverage.LOW_HERO_A.position.y < coverage.LOW_HERO_A.target.y );
			assert.ok( coverage.HIGH_ESTABLISHING.position.y > coverage.HIGH_ESTABLISHING.target.y );

		}

		// Flipping lineSide from +1 to -1 exactly negates cameraSideNormal
		assert.ok( Math.abs( normals[ 1 ].dot( normals[ - 1 ] ) + 1 ) < 1e-6 );

		geoA.dispose();
		geoB.dispose();
		mat.dispose();

	} );

	it( 'works with buildStylizedCharacter() rigs, plain descriptors, CineCamera, and PerspectiveCamera', () => {

		const charA = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'HostA' } );
		const charB = buildStylizedCharacter( { archetype: 'HERO_STYLIZED', name: 'GuestB' } );

		charA.root.position.set( - 1.1, 0, 0.6 );
		charA.root.rotation.y = 0.5;
		charB.root.position.set( 1.1, 0, 0.6 );
		charB.root.rotation.y = - 0.5;

		const rig = new CameraBlockingRig( charA, charB, { lineSide: 1, defaultSensor: 'SUPER_35' } );
		const line = rig.getLineOfAction();

		// Actor A at -X, Actor B at +X -> lineSide +1 points along +Z (open studio wall)
		assert.ok( Math.abs( line.axis.x - 1 ) < 1e-6 );
		assert.ok( Math.abs( line.cameraSideNormal.z - 1 ) < 1e-6 );

		const coverage = rig.getCoverageSet();

		for ( const key of EXPECTED_SHOT_TYPES ) {

			assert.ok( coverage[ key ].sideDot > 0, `Character rig ${ key } must stay on +Z side` );
			assert.strictEqual( coverage[ key ].sensorPreset, 'SUPER_35' );

		}

		// Apply shot to CineCamera
		const cineCam = new CineCamera( { aspect: 16 / 9 } );
		const appliedCine = rig.applyShotToCamera( cineCam, 'CU_A' );
		assert.strictEqual( cineCam.focalLength, appliedCine.focalLength );
		assert.strictEqual( cineCam.fStop, appliedCine.fStop );
		assert.ok( Math.abs( cineCam.focusDistance - appliedCine.focusDistance ) < 1e-6 );
		assert.ok( cineCam.position.distanceTo( appliedCine.position ) < 1e-6 );

		// Apply shot to plain PerspectiveCamera
		const perspCam = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		const appliedPersp = rig.applyShotToCamera( perspCam, 'MASTER_WIDE' );
		assert.ok( perspCam.position.distanceTo( appliedPersp.position ) < 1e-6 );
		assert.ok( Math.abs( perspCam.focus - appliedPersp.focusDistance ) < 1e-6 );
		assert.ok( perspCam.fov > cineCam.fov, 'MASTER_WIDE (28mm) must have wider FOV than CU_A (85mm)' );

		// Plain { position, height } descriptors + empty Object3D also work
		const plainRig = new CameraBlockingRig(
			{ position: new Vector3( 0, 0, - 1 ), height: 1.70 },
			{ position: [ 0, 0, 1 ], height: 1.80 }
		);
		const plainShot = plainRig.computeShot( 'TWO_SHOT' );
		assert.ok( plainShot.sideDot > 0 );

		const markerA = new Object3D();
		const markerB = new Object3D();
		markerA.position.set( - 1, 0, 0 );
		markerB.position.set( 1, 0, 0 );
		const markerRig = new CameraBlockingRig( markerA, markerB );
		assert.ok( markerRig.computeShot( 'OTS_A_TO_B' ).sideDot > 0 );

		// Input validation
		assert.throws( () => new CameraBlockingRig( markerA, markerB, { lineSide: 0 } ), /lineSide/ );
		assert.throws( () => markerRig.computeShot( 'BIRD_SPIN' ), /Unknown blocking shotType/ );

		charA.dispose();
		charB.dispose();

	} );

	it( 'compileDialogueManifest produces a ShotManifest passing validateShotManifest() with exact frame counts, smart coverage, and full studio integration', () => {

		// End-to-end integration: place two characters on PODCAST_LOUNGE actorSpots
		const studio = buildFurnishedStudio( 'PODCAST_LOUNGE', { seed: 99 } );
		const host = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'PodcastHost' } );
		const guest = buildStylizedCharacter( { archetype: 'HERO_STYLIZED', name: 'PodcastGuest' } );

		host.root.position.copy( studio.actorSpots.host.position );
		host.root.rotation.y = studio.actorSpots.host.rotationY;
		guest.root.position.copy( studio.actorSpots.guest.position );
		guest.root.rotation.y = studio.actorSpots.guest.rotationY;

		const blockingRig = new CameraBlockingRig( host, guest, { lineSide: 1 } );
		const line = blockingRig.getLineOfAction();

		const scriptBeats = [
			{ speaker: 'A', duration: 2.5, line: 'Welcome back to the studio!', look: 'PIXAR_WARM' },
			{ speaker: 'B', duration: 3.0, line: 'Thanks for having me on the show.' },
			{ speaker: 'A', duration: 2.0, line: 'Let us dive right into film grammar.' },
			{ speaker: 'B', duration: 2.5, line: 'Keeping every lens on one side of the axis is key.' },
			{ speaker: 'A', duration: 1.5, line: 'And close-ups amplify the punchline.' },
			{ id: 'hero_outro', speaker: 'A', shot: 'LOW_HERO_A', duration: 2.0, line: 'See you next episode!' }
		];

		const manifest = compileDialogueManifest( scriptBeats, blockingRig, {
			name: 'PodcastDialogueEpisode01',
			width: 1920,
			height: 1080,
			fps: 24,
			set: studio.preset,
			defaultLook: 'PIXAR_WARM'
		} );

		// Must pass validateShotManifest cleanly with zero errors & zero warnings
		const validation = validateShotManifest( manifest );
		assert.strictEqual( validation.valid, true, `Manifest validation errors: ${ validation.errors.join( '; ' ) }` );
		assert.strictEqual( validation.errors.length, 0 );
		assert.strictEqual( validation.warnings.length, 0 );

		// Round-trip pure JSON serialization
		const roundTripped = JSON.parse( JSON.stringify( manifest ) );
		assert.strictEqual( validateShotManifest( roundTripped ).valid, true );

		// Exact frame counts at 24fps: 60 + 72 + 48 + 60 + 36 + 48 = 324 frames
		const expectedFrames = [ 60, 72, 48, 60, 36, 48 ];
		assert.strictEqual( manifest.shots.length, scriptBeats.length );
		assert.strictEqual( manifest.durationInFrames, 324 );

		// Smart automatic coverage progression obeying 180-degree rule + explicit override
		assert.strictEqual( manifest.shots[ 0 ].camera.blockingShot, 'MASTER_WIDE' );
		assert.strictEqual( manifest.shots[ 1 ].camera.blockingShot, 'OTS_A_TO_B' );
		assert.strictEqual( manifest.shots[ 2 ].camera.blockingShot, 'OTS_B_TO_A' );
		assert.strictEqual( manifest.shots[ 3 ].camera.blockingShot, 'MCU_B' );
		assert.strictEqual( manifest.shots[ 4 ].camera.blockingShot, 'MCU_A' );
		assert.strictEqual( manifest.shots[ 5 ].id, 'hero_outro' );
		assert.strictEqual( manifest.shots[ 5 ].camera.blockingShot, 'LOW_HERO_A' );

		for ( let i = 0; i < manifest.shots.length; i ++ ) {

			const s = manifest.shots[ i ];
			assert.strictEqual( s.durationFrames, expectedFrames[ i ] );
			assert.strictEqual( s.look, 'PIXAR_WARM' );
			assert.ok( Array.isArray( s.camera.position ) && s.camera.position.length === 3 );
			assert.ok( Array.isArray( s.camera.target ) && s.camera.target.length === 3 );
			assert.ok( s.camera.sideDot > 0, `Shot ${ s.id } must stay strictly on legal 180-degree side` );

			// Verify embedded world camera position mathematically obeys the 180-degree line
			const camPos = new Vector3().fromArray( s.camera.position );
			const dot = new Vector3().subVectors( camPos, line.origin ).dot( line.cameraSideNormal );
			assert.ok( dot > 0 );
			assert.strictEqual( s.meta.line, scriptBeats[ i ].line );

		}

		// resolveShotAtFrame works seamlessly across cut boundaries
		const frame0 = resolveShotAtFrame( manifest, 0 );
		assert.strictEqual( frame0.shotIndex, 0 );
		assert.strictEqual( frame0.isShotCut, true );

		const frame60 = resolveShotAtFrame( manifest, 60 );
		assert.strictEqual( frame60.shotIndex, 1 );
		assert.strictEqual( frame60.isShotCut, true );

		const frame323 = resolveShotAtFrame( manifest, 323 );
		assert.strictEqual( frame323.shotIndex, 5 );

		assert.strictEqual( resolveShotAtFrame( manifest, 324 ), null );

		host.dispose();
		guest.dispose();
		studio.dispose();

	} );

} );
