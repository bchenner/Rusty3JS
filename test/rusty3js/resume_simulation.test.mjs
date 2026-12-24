import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Bone, Object3D, Vector3 } from 'three';

import { SpringChain } from '../../examples/jsm/animation/SpringChain.js';
import { buildStylizedCharacter } from '../../examples/jsm/animation/StylizedCharacterBuilder.js';
import { attachCharacterCloth } from '../../examples/jsm/fx/CharacterClothAttachment.js';

function createCape() {

	const rig = buildStylizedCharacter( 'HERO_STYLIZED', { height: 1.75 } );
	const cape = attachCharacterCloth( rig, null, { wind: [ 0.6, 0, - 1.4 ] } );
	const poses = [];
	const state = { speed: 1.1 };
	const pose = ( time ) => {

		poses.push( time );
		rig.root.position.set( 0, 0, time * state.speed );
		rig.root.updateMatrixWorld( true );

	};

	return { ...cape, pose, poses, state, result: () => [ ...cape.clothBody.positions, ...cape.mesh.geometry.attributes.position.array, ...cape.mesh.geometry.attributes.normal.array ] };

}

function createChain() {

	const root = new Object3D();
	const bones = [];
	const ball = new Object3D();
	const poses = [];
	const state = { speed: 2, gust: 3 };

	ball.position.set( 0.1, - 0.4, 0 );
	root.add( ball );

	for ( let i = 0; i < 4; i ++ ) {

		const bone = new Bone();
		bone.position.y = - 0.2;
		( bones[ i - 1 ] ?? root ).add( bone );
		bones.push( bone );

	}

	const chain = new SpringChain( bones, {
		colliders: [ { type: 'sphere', center: ball, radius: 0.15 }, { type: 'plane', normal: { x: 0, y: 1, z: 0 }, constant: 2 } ],
		wind: ( time ) => new Vector3( Math.sin( time * 4 ) * state.gust, 0, 0 )
	} );
	const pose = ( time ) => {

		poses.push( time );
		root.position.set( Math.sin( time * state.speed ), 0, time );

	};

	return { chain, pose, poses, state, ball, evaluate: ( time ) => chain.evaluateDeterministic( time, pose, { preRollSeconds: 0.1 } ), result: () => bones.flatMap( ( bone ) => bone.matrixWorld.elements ) };

}

describe( 'Simulations that go on from the last frame', () => {

	it( 'attachCharacterCloth: gives the garment of a simulation from the start', () => {

		const video = createCape();

		for ( const time of [ 0, 1 / 24, 2 / 24, 3 / 24, 0.5, 0.52, 0.51, 0.2, 0.21, 0.8 ] ) {

			const alone = createCape();

			video.evaluate( time, video.pose );
			alone.evaluate( time, alone.pose );

			assert.deepStrictEqual( video.result(), alone.result(), `at ${ time } s` );

		}

	} );

	it( 'attachCharacterCloth: simulates only the new steps of a video', () => {

		const cape = createCape();

		cape.evaluate( 2, cape.pose );
		cape.poses.length = 0;
		cape.evaluate( 2 + 1 / 30, cape.pose );

		assert.ok( cape.poses.length <= 6, `${ cape.poses.length } poses for one frame` );

	} );

	it( 'attachCharacterCloth: starts again when something has changed', () => {

		const changes = {
			wind: ( cape ) => cape.clothBody.setWind( { strength: 6 } ),
			animation: ( cape ) => cape.state.speed = 0.4,
			gravity: ( cape ) => cape.physicsWorld.gravity.set( 0, - 3, 0 ),
			collider: ( cape ) => cape.physicsWorld.addSphereCollider( new Vector3( 0, 1, - 0.4 ), 0.3 )
		};

		for ( const name in changes ) {

			const video = createCape();
			const alone = createCape();

			video.evaluate( 0.5, video.pose );
			changes[ name ]( video );
			changes[ name ]( alone );
			video.evaluate( 0.6, video.pose );
			alone.evaluate( 0.6, alone.pose );

			assert.deepStrictEqual( video.result(), alone.result(), name );

		}

	} );

	it( 'attachCharacterCloth: takes the settling time as a number and as an option', () => {

		const [ none, number, option ] = [ 0, 0.4, { preRollSeconds: 0.4 } ].map( ( preRoll ) => {

			const cape = createCape();
			cape.evaluate( 0.1, cape.pose, preRoll );
			return cape.result();

		} );

		assert.deepStrictEqual( option, number );
		assert.notDeepStrictEqual( option, none );

	} );

	it( 'SpringChain: gives the pose of a simulation from the start', () => {

		const video = createChain();

		for ( const time of [ 0, 0.001, 1 / 24, 2 / 24, 3 / 24, 0.5, 0.5, 0.501, 0.2, 0.21, 0.8 ] ) {

			const alone = createChain();

			video.evaluate( time );
			alone.evaluate( time );

			assert.deepStrictEqual( video.result(), alone.result(), `at ${ time } s` );

		}

	} );

	it( 'SpringChain: simulates only the new steps of a video', () => {

		const video = createChain();

		video.evaluate( 5 );
		video.poses.length = 0;
		video.evaluate( 5 + 1 / 30 );

		assert.ok( video.poses.length <= 12, `${ video.poses.length } poses for one frame` );

	} );

	it( 'SpringChain: starts again when something has changed', () => {

		const changes = {
			wind: ( { state } ) => state.gust = 9,
			animation: ( { state } ) => state.speed = 3,
			stiffness: ( { chain } ) => chain.stiffness = 30,
			gravity: ( { chain } ) => chain.gravity.y = 0,
			collider: ( { ball } ) => ball.position.x = 0.05,
			reset: ( { chain } ) => chain.reset()
		};

		for ( const name in changes ) {

			const video = createChain();
			const alone = createChain();

			video.evaluate( 0.5 );
			changes[ name ]( video );
			changes[ name ]( alone );
			video.evaluate( 0.6 );
			alone.evaluate( 0.6 );

			assert.deepStrictEqual( video.result(), alone.result(), name );

		}

	} );

} );
