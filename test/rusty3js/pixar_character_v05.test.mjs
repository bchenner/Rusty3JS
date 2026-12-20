import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	CatmullRomCurve3,
	Vector3
} from 'three';

import { buildStylizedCharacter } from '../../examples/jsm/animation/StylizedCharacterBuilder.js';
import { CharacterLocomotion } from '../../examples/jsm/animation/CharacterLocomotion.js';
import { ExpressiveGazeRig } from '../../examples/jsm/animation/ExpressiveGazeRig.js';
import {
	CLOTH_GARMENT_PRESETS,
	attachCharacterCloth
} from '../../examples/jsm/fx/CharacterClothAttachment.js';

describe( 'Rusty3JS v0.5.0 Pixar Character Animation Polish (Locomotion, Gaze, Cloth CFX)', () => {

	it( 'CharacterLocomotion grounds feet cleanly onto uneven sloped terrain with pelvis drop, banking, and pure-time determinism', () => {

		const rig = buildStylizedCharacter( 'HERO_STYLIZED', { height: 1.75 } );
		const path = new CatmullRomCurve3( [
			new Vector3( - 4, 0, - 3 ),
			new Vector3( 0, 0, 0 ),
			new Vector3( 4, 0, 2 ),
			new Vector3( 6, 0, - 2 )
		] );

		// Sloped rolling hill height function
		const heightFn = ( x, z ) => 0.25 * x + 0.35 * Math.sin( z * 0.5 );

		const loco = new CharacterLocomotion( rig, {
			gait: 'WALK_CASUAL',
			path,
			pathDuration: 6.0,
			heightFn,
			bankStrength: 0.3,
			slopeLean: 0.4,
			footConform: 0.8
		} );

		const s1 = loco.evaluate( 1.25 );
		const pos1 = rig.root.position.clone();
		const rot1 = rig.root.rotation.clone();

		assert.ok( Number.isFinite( s1.rootGroundY ) );
		assert.ok( Math.abs( rig.root.position.y - heightFn( rig.root.position.x, rig.root.position.z ) ) < 0.05 );
		assert.ok( Number.isFinite( s1.leftFootY ) && Number.isFinite( s1.rightFootY ) );
		assert.ok( Math.abs( s1.leftFootY - s1.leftGroundY ) < 0.45, `Left foot must stay grounded near terrain (footY=${ s1.leftFootY }, groundY=${ s1.leftGroundY })` );
		assert.ok( Math.abs( s1.rightFootY - s1.rightGroundY ) < 0.45, `Right foot must stay grounded near terrain (footY=${ s1.rightFootY }, groundY=${ s1.rightGroundY })` );
		assert.ok( Math.abs( s1.slopePitchRad ) > 0.01, 'Expected non-zero uphill slope pitch on sloped hill' );

		// Random seek elsewhere then return to t=1.25 -> must match bit-for-bit
		loco.evaluate( 4.1 );
		const s2 = loco.evaluate( 1.25 );

		assert.ok( rig.root.position.distanceTo( pos1 ) < 1e-6 );
		assert.ok( Math.abs( rig.root.rotation.x - rot1.x ) < 1e-6 );
		assert.ok( Math.abs( rig.root.rotation.y - rot1.y ) < 1e-6 );
		assert.ok( Math.abs( rig.root.rotation.z - rot1.z ) < 1e-6 );
		assert.ok( Math.abs( s2.rootGroundY - s1.rootGroundY ) < 1e-6 );

		rig.dispose();

	} );

	it( 'ExpressiveGazeRig delivers eye-first Disney anticipation, deterministic micro-saccades, and blink-on-large-shift reflex', () => {

		const rig = buildStylizedCharacter( 'EXPLAINER_HOST', { height: 1.72 } );
		const gaze = new ExpressiveGazeRig( rig, {
			seed: 99,
			eyeLeadSeconds: 0.14,
			saccadeAmplitudeDeg: 3.0,
			saccadeIntervalSeconds: 1.0,
			blinkThresholdDeg: 20,
			additive: false
		} );

		// Cue 1: Look left; Cue 2 at t=2.0: abrupt snap to far right (> 45 deg shift)
		gaze.lookAt( [ - 3.0, 1.6, 3.0 ], 0.0, { transitionSeconds: 0.35 } );
		gaze.lookAt( [ 3.5, 1.6, 3.0 ], 2.0, { transitionSeconds: 0.35 } );

		// Before shift (t=1.0): looking left
		const before = gaze.evaluate( 1.0 );
		assert.ok( Math.abs( before.headYaw ) > 0.15, `Expected head turned toward left target (headYaw=${ before.headYaw })` );

		// At t=1.92 (within eyeLeadSeconds before t=2.0 shift): eyes lead head toward the upcoming right target
		const lead = gaze.evaluate( 1.92 );
		const after = gaze.evaluate( 2.55 );
		assert.ok( Math.sign( before.headYaw ) !== Math.sign( after.headYaw ), 'Expected head to switch side from left target to right target' );
		assert.ok(
			Math.abs( lead.eyeYaw - before.eyeYaw ) > 0.005 || Math.sign( lead.eyeYaw ) === Math.sign( after.headYaw ),
			'Expected eyes to anticipate upcoming gaze shift'
		);

		// During the large gaze shift around t=2.06: blink reflex must trigger
		let peakBlink = 0;

		for ( let t = 1.95; t <= 2.30; t += 0.02 ) {

			const st = gaze.evaluate( t );
			if ( st.gazeBlink > peakBlink ) peakBlink = st.gazeBlink;

		}

		assert.ok( peakBlink > 0.4, `Expected blink-on-large-gaze-shift reflex > 0.4, got ${ peakBlink.toFixed( 3 ) }` );

		// Pure-time determinism check across random seeks
		const a1 = gaze.evaluate( 1.37 );
		gaze.evaluate( 4.8 );
		const a2 = gaze.evaluate( 1.37 );
		assert.equal( a1.headYaw, a2.headYaw );
		assert.equal( a1.eyeYaw, a2.eyeYaw );
		assert.equal( a1.saccadeYaw, a2.saccadeYaw );
		assert.equal( a1.gazeBlink, a2.gazeBlink );

		rig.dispose();

	} );

	it( 'attachCharacterCloth creates XPBD garments for all 3 presets, tracks character motion, and evaluates deterministically', () => {

		const presets = Object.keys( CLOTH_GARMENT_PRESETS );
		assert.deepEqual( presets, [ 'HERO_CAPE', 'FLOWING_SCARF', 'TRAVEL_PONCHO' ] );

		for ( const preset of presets ) {

			const rig = buildStylizedCharacter( 'HERO_STYLIZED', { height: 1.75 } );
			const handle = attachCharacterCloth( rig, null, {
				preset,
				wind: [ 0.6, 0.0, - 1.4 ]
			} );

			assert.equal( handle.preset, preset );
			assert.ok( handle.mesh && handle.mesh.isMesh );
			assert.ok( handle.clothBody && handle.clothBody.isClothBody );
			assert.ok( handle.physicsWorld && handle.physicsWorld.isPhysicsWorld );
			assert.equal( handle.ownsWorld, true );
			assert.ok( handle.colliders.torso && handle.colliders.pelvis && handle.colliders.head );

			// Move character forward along +Z and evaluate deterministically
			const poseAt = ( t ) => {

				rig.root.position.set( 0, 0, t * 1.1 );
				rig.root.updateMatrixWorld( true );

			};

			handle.evaluate( 0.45, poseAt, { preRollSeconds: 0.15 } );
			const snap1 = new Float32Array( handle.clothBody.positions );

			// Collar pinned vertices must have tracked near the character's moved Z (~0.495)
			const pinZ = snap1[ 2 ];
			assert.ok( Math.abs( pinZ - 0.495 ) < 0.35, `${ preset } collar pin Z=${ pinZ.toFixed( 3 ) } failed to track character` );

			// Second deterministic evaluation at t=0.45 must match snap1
			handle.evaluate( 0.45, poseAt, { preRollSeconds: 0.15 } );
			const snap2 = handle.clothBody.positions;
			let maxDiff = 0;

			for ( let i = 0; i < snap1.length; i ++ ) {

				maxDiff = Math.max( maxDiff, Math.abs( snap1[ i ] - snap2[ i ] ) );

			}

			assert.ok( maxDiff < 1e-4, `${ preset } deterministic evaluate diff ${ maxDiff } exceeded 1e-4` );

			handle.dispose();
			rig.dispose();

		}

	} );

} );
