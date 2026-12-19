import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Box3, MeshStandardMaterial, Vector3 } from 'three';

import {
	ArchitecturalKit,
	buildCityBlock,
	buildCorridor,
	buildRoom,
	buildStaircase,
	getSocket,
	getSockets,
	snapSocketToSocket
} from '../../examples/jsm/scene/Scene.js';

describe( 'Rusty3JS ArchitecturalKit', () => {

	it( 'buildRoom generates CSG-free window & door openings, open 4th wall, role tags, and KitPlacement sockets', () => {

		const room = buildRoom( {
			name: 'HeroStudioRoom',
			width: 8,
			depth: 6,
			height: 3.6,
			omitWalls: [ 'south' ],
			windows: [ { wall: 'west', offset: 0, width: 2.0, height: 1.4, sill: 0.9 } ],
			doors: [ { wall: 'east', offset: - 0.5, width: 1.0, height: 2.2, openAngle: 0.5 } ]
		} );

		assert.strictEqual( room.name, 'HeroStudioRoom' );
		assert.ok( room.getObjectByName( 'Floor' ) );
		assert.ok( room.getObjectByName( 'Ceiling' ) );
		assert.ok( room.getObjectByName( 'Wall_North' ) );
		assert.ok( room.getObjectByName( 'Wall_East' ) );
		assert.ok( room.getObjectByName( 'Wall_West' ) );
		assert.strictEqual( room.getObjectByName( 'Wall_South' ), undefined, 'omitted south wall should not exist' );

		// Floor top sits strictly at Y = 0
		const floorBox = new Box3().setFromObject( room.getObjectByName( 'Floor' ) );
		assert.ok( Math.abs( floorBox.max.y ) < 1e-5 );

		// Window glass & hinged door leaf present
		assert.ok( room.getObjectByName( 'Wall_West_WindowGlass_0' ) );
		assert.ok( room.getObjectByName( 'Wall_East_DoorHinge_0' ) );
		assert.ok( Math.abs( room.getObjectByName( 'Wall_East_DoorHinge_0' ).rotation.y - 0.5 ) < 1e-6 );

		// Named sockets discoverable by KitPlacement
		const sockets = getSockets( room );
		assert.ok( sockets.center || sockets.socket_center );
		assert.ok( sockets.ceiling_light || sockets.socket_ceiling_light );
		assert.ok( sockets.north || sockets.socket_north );
		assert.ok( sockets.east || sockets.socket_east );
		assert.ok( sockets.west || sockets.socket_west );

	} );

	it( 'buildCorridor snaps flush onto buildRoom via KitPlacement.snapSocketToSocket', () => {

		const room = buildRoom( { width: 6, depth: 6, omitWalls: [] } );
		const corridor = buildCorridor( { segments: 4, segmentLength: 3.0, width: 4.5, neonStrips: true } );

		room.updateMatrixWorld( true );
		corridor.updateMatrixWorld( true );

		const snapped = snapSocketToSocket( corridor, 'socket_start', room, 'socket_north' );
		assert.ok( snapped && snapped.position && snapped.quaternion );

		room.updateMatrixWorld( true );
		corridor.updateMatrixWorld( true );

		const a = new Vector3();
		const b = new Vector3();
		room.getObjectByName( 'socket_north' ).getWorldPosition( a );
		corridor.getObjectByName( 'socket_start' ).getWorldPosition( b );
		assert.ok( a.distanceTo( b ) < 1e-5, `Expected corridor start socket to meet room north socket, dist=${ a.distanceTo( b ) }` );

	} );

	it( 'buildStaircase generates exact totalRise, totalRun, handrails, and bottom/top sockets', () => {

		const stairs = buildStaircase( { steps: 10, width: 1.5, stepRise: 0.2, stepRun: 0.3, handrails: true } );
		assert.strictEqual( stairs.userData.architecturalKit.totalRise, 2.0 );
		assert.strictEqual( stairs.userData.architecturalKit.totalRun, 3.0 );

		const topSock = getSocket( stairs, 'socket_top' );
		assert.ok( topSock );
		assert.ok( Math.abs( topSock.position.y - 2.0 ) < 1e-6 );
		assert.ok( Math.abs( topSock.position.z + 3.0 ) < 1e-6 );
		assert.ok( stairs.getObjectByName( 'Handrail_L' ) );
		assert.ok( stairs.getObjectByName( 'Handrail_R' ) );

	} );

	it( 'buildCityBlock is deterministic for the same seed and respects custom role materials', () => {

		const customRoad = new MeshStandardMaterial( { color: 0x111111 } );
		const c1 = buildCityBlock( { seed: 42, buildingsPerSide: 5, materials: { road: customRoad } } );
		const c2 = buildCityBlock( { seed: 42, buildingsPerSide: 5 } );

		assert.strictEqual( c1.getObjectByName( 'StreetRoad' ).material, customRoad );
		assert.strictEqual( ArchitecturalKit.buildCityBlock, buildCityBlock );

		for ( let i = 0; i < 5; i ++ ) {

			const b1 = c1.getObjectByName( `Building_E_${ i }` );
			const b2 = c2.getObjectByName( `Building_E_${ i }` );
			assert.ok( b1 && b2 );
			assert.ok( Math.abs( b1.position.y - b2.position.y ) < 1e-6 );
			assert.ok( Math.abs( b1.position.x - b2.position.x ) < 1e-6 );

		}

	} );

} );
