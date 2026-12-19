import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Bone,
	BoxGeometry,
	Group,
	Mesh,
	MeshStandardMaterial,
	Object3D,
	Vector3
} from 'three';

import {
	SECONDARY_MOTION_PRESETS,
	evaluateWindField,
	createSecondaryMotionRig,
	attachSecondaryMotion
} from '../../examples/jsm/animation/SecondaryMotionPresets.js';
import { buildStylizedCharacter } from '../../examples/jsm/animation/StylizedCharacterBuilder.js';

function assertClose( actual, expected, eps = 1e-5, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, diff=${ Math.abs( actual - expected ) }, eps=${ eps }`
	);

}

function assertFiniteVec3( v, label = 'Vector3' ) {

	assert.ok(
		v && v.isVector3 && Number.isFinite( v.x ) && Number.isFinite( v.y ) && Number.isFinite( v.z ),
		`${ label } must be a finite Vector3, got (${ v?.x }, ${ v?.y }, ${ v?.z })`
	);

}

function snapshotBoneQuaternions( bones ) {

	return bones.map( ( bone ) => ( [
		bone.quaternion.x,
		bone.quaternion.y,
		bone.quaternion.z,
		bone.quaternion.w
	] ) );

}

function assertBitIdenticalQuaternions( snapA, snapB, label = 'quaternions' ) {

	assert.equal( snapA.length, snapB.length, `${ label }: chain length mismatch` );

	for ( let i = 0; i < snapA.length; i ++ ) {

		for ( let c = 0; c < 4; c ++ ) {

			assert.equal(
				snapA[ i ][ c ],
				snapB[ i ][ c ],
				`${ label }[ ${ i } ][ ${ c } ] must be bit-for-bit identical`
			);

		}

	}

}

function measureSegmentLengths( bones ) {

	bones[ 0 ].updateWorldMatrix( true, true );
	const lengths = [];
	const a = new Vector3();
	const b = new Vector3();

	for ( let i = 0; i < bones.length - 1; i ++ ) {

		a.setFromMatrixPosition( bones[ i ].matrixWorld );
		b.setFromMatrixPosition( bones[ i + 1 ].matrixWorld );
		lengths.push( a.distanceTo( b ) );

	}

	return lengths;

}

function buildAntennaBoneChain( segmentCount = 3, segmentLength = 0.28 ) {

	const rootParent = new Group();
	rootParent.name = 'AntennaMount';

	const bones = [];

	for ( let i = 0; i <= segmentCount; i ++ ) {

		const bone = new Bone();
		bone.name = `antenna_${ i }`;

		if ( i === 0 ) {

			bone.position.set( 0, 0, 0 );
			rootParent.add( bone );

		} else {

			bone.position.set( 0, segmentLength, 0 );
			bones[ i - 1 ].add( bone );

		}

		bones.push( bone );

	}

	rootParent.updateWorldMatrix( true, true );
	return { rootParent, bones };

}

describe( 'Rusty3JS SecondaryMotionPresets — Pixar-Style Secondary Motion & Overlapping Action', () => {

	it( 'SECONDARY_MOTION_PRESETS is deeply frozen with all 6 calibrated presets and valid physical ranges', () => {

		assert.ok( Object.isFrozen( SECONDARY_MOTION_PRESETS ), 'Top-level preset catalog must be frozen' );

		const expectedKeys = [
			'SILK_CAPE',
			'PONYTAIL_HAIR',
			'COAT_TAILS',
			'BOUNCY_ANTENNA',
			'CAR_ANTENNA',
			'PROP_SQUASH_POP'
		];

		assert.deepEqual( Object.keys( SECONDARY_MOTION_PRESETS ), expectedKeys );

		for ( const key of expectedKeys ) {

			const p = SECONDARY_MOTION_PRESETS[ key ];
			assert.equal( p.id, key );
			assert.ok( Object.isFrozen( p ), `Preset ${ key } must be frozen` );
			assert.ok( Object.isFrozen( p.gravity ), `Preset ${ key }.gravity must be frozen` );
			assert.ok( Object.isFrozen( p.defaultWind ), `Preset ${ key }.defaultWind must be frozen` );
			assert.ok( Object.isFrozen( p.defaultWind.direction ), `Preset ${ key }.defaultWind.direction must be frozen` );
			assert.ok( Object.isFrozen( p.squash ), `Preset ${ key }.squash must be frozen` );

			// Mutation attempts must throw in strict mode
			assert.throws( () => {

				p.stiffness = 999;

			}, TypeError );
			assert.throws( () => {

				p.defaultWind.strength = 999;

			}, TypeError );
			assert.throws( () => {

				p.gravity[ 1 ] = 0;

			}, TypeError );

			// Physical range validation
			assert.ok( p.mode === 'spring' || p.mode === 'squash' );
			assert.ok( Number.isFinite( p.stiffness ) && p.stiffness > 0 && p.stiffness <= 1000 );
			assert.ok( Number.isFinite( p.damping ) && p.damping > 0 && p.damping <= 100 );
			assert.ok( Number.isFinite( p.drag ) && p.drag >= 0 && p.drag <= 5 );
			assert.ok( Number.isFinite( p.windCoupling ) && p.windCoupling >= 0 && p.windCoupling <= 5 );
			assert.ok( Number.isFinite( p.substepHz ) && p.substepHz >= 60 );
			assert.ok( Number.isFinite( p.preRollSeconds ) && p.preRollSeconds >= 0 );
			assert.equal( p.gravity.length, 3 );
			assert.ok( p.gravity[ 1 ] < 0, `Preset ${ key } gravity Y should act downward` );
			assert.ok( p.squash.minScale > 0 && p.squash.minScale < 1 && p.squash.maxScale > 1 );

		}

		// Relative physical calibration checks
		assert.ok( SECONDARY_MOTION_PRESETS.SILK_CAPE.stiffness < SECONDARY_MOTION_PRESETS.PONYTAIL_HAIR.stiffness );
		assert.ok( SECONDARY_MOTION_PRESETS.PONYTAIL_HAIR.stiffness < SECONDARY_MOTION_PRESETS.BOUNCY_ANTENNA.stiffness );
		assert.ok( SECONDARY_MOTION_PRESETS.SILK_CAPE.windCoupling > SECONDARY_MOTION_PRESETS.COAT_TAILS.windCoupling );
		assert.ok( SECONDARY_MOTION_PRESETS.COAT_TAILS.damping > SECONDARY_MOTION_PRESETS.SILK_CAPE.damping );
		assert.equal( SECONDARY_MOTION_PRESETS.PROP_SQUASH_POP.mode, 'squash' );
		assert.equal( SECONDARY_MOTION_PRESETS.PROP_SQUASH_POP.squash.enabled, true );

	} );

	it( 'evaluateWindField is pure-time deterministic, zero-NaN, respects options, and reuses target Vector3', () => {

		// Zero gustiness & turbulence produces exact direction * strength
		const steady = evaluateWindField( 1.25, {
			direction: [ 0, 3, 4 ],
			strength: 10,
			gustiness: 0,
			turbulence: 0
		} );
		assertClose( steady.x, 0, 1e-12 );
		assertClose( steady.y, 6, 1e-12 );
		assertClose( steady.z, 8, 1e-12 );

		// Zero strength produces exact zero vector
		const calm = evaluateWindField( 3.7, { direction: [ 1, 0, 0 ], strength: 0, gustiness: 0.9, turbulence: 0.8 } );
		assert.equal( calm.x, 0 );
		assert.equal( calm.y, 0 );
		assert.equal( calm.z, 0 );

		// Bit-for-bit determinism across random seeks and target reuse
		const target = new Vector3();
		const windOpts = {
			direction: new Vector3( 1, 0.1, - 0.5 ),
			strength: 7.5,
			gustiness: 0.6,
			frequency: 1.4,
			turbulence: 0.35,
			position: new Vector3( 0.5, 1.2, - 0.3 ),
			seed: 42,
			target
		};

		const refA = evaluateWindField( 2.0, windOpts );
		assert.strictEqual( refA, target, 'Must reuse and return provided target Vector3' );
		const snapT2 = refA.clone();

		const refMid = evaluateWindField( 0.5, windOpts );
		assert.strictEqual( refMid, target );
		assert.ok( refMid.distanceTo( snapT2 ) > 1e-3, 'Wind must vary smoothly over time when gustiness/turbulence > 0' );

		const refB = evaluateWindField( 2.0, windOpts );
		assert.strictEqual( refB, target );
		assert.equal( refB.x, snapT2.x );
		assert.equal( refB.y, snapT2.y );
		assert.equal( refB.z, snapT2.z );

		// Respects stronger gusts & higher strength scaling
		const weak = evaluateWindField( 1.1, { direction: [ 1, 0, 0 ], strength: 2.0, gustiness: 0.4, turbulence: 0.25 } );
		const strong = evaluateWindField( 1.1, { direction: [ 1, 0, 0 ], strength: 8.0, gustiness: 0.4, turbulence: 0.25 } );
		assertClose( strong.length() / weak.length(), 4.0, 1e-9, 'Wind vector scales linearly with strength' );

		// Spatial wave variation when position changes
		const wPosA = evaluateWindField( 1.7, { direction: [ 1, 0, 0 ], strength: 6, gustiness: 0.5, turbulence: 0.3, position: new Vector3( 0, 0, 0 ) } );
		const wPosB = evaluateWindField( 1.7, { direction: [ 1, 0, 0 ], strength: 6, gustiness: 0.5, turbulence: 0.3, position: new Vector3( 2, 1, - 1 ) } );
		assert.ok( wPosA.distanceTo( wPosB ) > 1e-3, 'Spatial position should modulate traveling gusts/eddies' );

		// Zero-NaN on edge inputs (negative time, huge time, zero direction, NaN/Infinity time)
		const edgeTimes = [ - 10, 0, 1e4, NaN, Infinity ];

		for ( const et of edgeTimes ) {

			const v = evaluateWindField( et, { direction: [ 0, 0, 0 ], strength: 5, gustiness: 0.5, turbulence: 0.5 } );
			assertFiniteVec3( v, `edge wind at t=${ et }` );

		}

	} );

	it( 'createSecondaryMotionRig works on StylizedCharacterBuilder(addScarf:true) with SILK_CAPE and PONYTAIL_HAIR with bit-identical random timeline seeks', () => {

		const charRig = buildStylizedCharacter( { archetype: 'HERO_STYLIZED', addScarf: true } );
		assert.ok( charRig.bones.scarf.length >= 4, 'Expected built-in scarf chain on character rig' );

		const animateCharacter = ( t ) => {

			charRig.root.position.set( Math.sin( t * 2.1 ) * 0.65, Math.abs( Math.sin( t * 4.2 ) ) * 0.14, t * 0.8 );
			charRig.bones.chest.rotation.set( Math.sin( t * 3.0 ) * 0.12, Math.cos( t * 2.0 ) * 0.22, 0 );

		};

		// 1. SILK_CAPE on scarf chain
		const capeRig = createSecondaryMotionRig( charRig, 'SILK_CAPE' );
		assert.equal( capeRig.presetName, 'SILK_CAPE' );
		assert.equal( capeRig.activeMode, 'spring' );
		assert.equal( capeRig.bones.length, charRig.bones.scarf.length );
		assert.strictEqual( capeRig.bones[ 0 ], charRig.bones.scarf[ 0 ] );

		const capeResT2First = capeRig.evaluate( 2.0, animateCharacter );
		assert.equal( capeResT2First.preset, 'SILK_CAPE' );
		assert.equal( capeResT2First.time, 2.0 );
		assert.equal( capeResT2First.activeMode, 'spring' );
		assert.equal( capeResT2First.squashFactor, 0 );
		assertFiniteVec3( capeResT2First.wind, 'SILK_CAPE wind' );
		assert.ok( capeResT2First.wind.length() > 1.0, 'SILK_CAPE should have active wind' );

		const capeSnapT2First = snapshotBoneQuaternions( charRig.bones.scarf );

		// Seek backwards to t = 0.5
		const capeResT05 = capeRig.evaluate( 0.5, animateCharacter );
		assert.equal( capeResT05.time, 0.5 );
		const capeSnapT05 = snapshotBoneQuaternions( charRig.bones.scarf );

		// Ensure pose actually changed between t = 2.0 and t = 0.5
		let maxDiffBetweenTimes = 0;

		for ( let i = 0; i < capeSnapT2First.length; i ++ ) {

			for ( let c = 0; c < 4; c ++ ) {

				maxDiffBetweenTimes = Math.max( maxDiffBetweenTimes, Math.abs( capeSnapT2First[ i ][ c ] - capeSnapT05[ i ][ c ] ) );

			}

		}

		assert.ok( maxDiffBetweenTimes > 0.01, `Expected distinct scarf pose between t=2.0 and t=0.5, got diff=${ maxDiffBetweenTimes }` );

		// Seek forward again to t = 2.0: must be BIT-FOR-BIT identical!
		const capeResT2Second = capeRig.evaluate( 2.0, animateCharacter );
		const capeSnapT2Second = snapshotBoneQuaternions( charRig.bones.scarf );
		assertBitIdenticalQuaternions( capeSnapT2First, capeSnapT2Second, 'SILK_CAPE seek 2.0 -> 0.5 -> 2.0' );
		assert.equal( capeResT2First.wind.x, capeResT2Second.wind.x );
		assert.equal( capeResT2First.wind.y, capeResT2Second.wind.y );
		assert.equal( capeResT2First.wind.z, capeResT2Second.wind.z );

		// 2. PONYTAIL_HAIR on the same StylizedCharacterBuilder rig
		const hairRig = createSecondaryMotionRig( charRig, 'PONYTAIL_HAIR' );
		assert.equal( hairRig.presetName, 'PONYTAIL_HAIR' );
		assert.equal( hairRig.activeMode, 'spring' );

		const hairResT2First = hairRig.evaluate( 2.0, animateCharacter );
		const hairSnapT2First = snapshotBoneQuaternions( charRig.bones.scarf );
		assert.equal( hairResT2First.preset, 'PONYTAIL_HAIR' );

		hairRig.evaluate( 0.5, animateCharacter );
		hairRig.evaluate( 2.0, animateCharacter );
		const hairSnapT2Second = snapshotBoneQuaternions( charRig.bones.scarf );
		assertBitIdenticalQuaternions( hairSnapT2First, hairSnapT2Second, 'PONYTAIL_HAIR seek 2.0 -> 0.5 -> 2.0' );

		// Verify SILK_CAPE and PONYTAIL_HAIR produce measurably distinct physics poses at t = 2.0
		let presetPoseDelta = 0;

		for ( let i = 0; i < capeSnapT2First.length; i ++ ) {

			for ( let c = 0; c < 4; c ++ ) {

				presetPoseDelta = Math.max( presetPoseDelta, Math.abs( capeSnapT2First[ i ][ c ] - hairSnapT2First[ i ][ c ] ) );

			}

		}

		assert.ok( presetPoseDelta > 0.01, `SILK_CAPE and PONYTAIL_HAIR should yield visibly different physics, got delta=${ presetPoseDelta }` );

		capeRig.dispose();
		hairRig.dispose();
		charRig.dispose();

	} );

	it( 'createSecondaryMotionRig builds and cleans up procedural head/chest chains on scarf-less StylizedCharacterBuilder rigs', () => {

		const charNoScarf = buildStylizedCharacter( { archetype: 'CHIBI_MASCOT', addScarf: false } );
		assert.equal( charNoScarf.bones.scarf.length, 0 );

		const initialHeadChildren = charNoScarf.bones.head.children.length;
		const initialChestChildren = charNoScarf.bones.chest.children.length;

		// PONYTAIL_HAIR attaches procedural chain to head
		const hairRig = createSecondaryMotionRig( charNoScarf, 'PONYTAIL_HAIR' );
		assert.ok( hairRig.bones.length >= 4 );
		assert.strictEqual( hairRig.bones[ 0 ].parent, charNoScarf.bones.head );
		assert.equal( charNoScarf.bones.head.children.length, initialHeadChildren + 1 );

		const resHair = hairRig.evaluate( 1.2 );
		assert.equal( resHair.activeMode, 'spring' );
		assertFiniteVec3( resHair.wind );

		// SILK_CAPE attaches procedural chain to chest
		const capeRig = createSecondaryMotionRig( charNoScarf, 'SILK_CAPE' );
		assert.ok( capeRig.bones.length >= 4 );
		assert.strictEqual( capeRig.bones[ 0 ].parent, charNoScarf.bones.chest );
		assert.equal( charNoScarf.bones.chest.children.length, initialChestChildren + 1 );

		capeRig.evaluate( 1.2 );

		// Disposing removes procedurally created bone chains cleanly
		hairRig.dispose();
		capeRig.dispose();
		assert.equal( charNoScarf.bones.head.children.length, initialHeadChildren );
		assert.equal( charNoScarf.bones.chest.children.length, initialChestChildren );

		charNoScarf.dispose();

	} );

	it( 'createSecondaryMotionRig drives bone chain [b0, b1, b2, b3] with BOUNCY_ANTENNA while strictly preserving segment lengths', () => {

		const { rootParent, bones } = buildAntennaBoneChain( 3, 0.28 );
		assert.equal( bones.length, 4 );

		const restLengths = measureSegmentLengths( bones );
		const restTipWorld = new Vector3().setFromMatrixPosition( bones[ 3 ].matrixWorld );

		const antennaRig = createSecondaryMotionRig( bones, 'BOUNCY_ANTENNA' );
		assert.equal( antennaRig.presetName, 'BOUNCY_ANTENNA' );
		assert.equal( antennaRig.activeMode, 'spring' );

		const animateMount = ( t ) => {

			rootParent.position.set( Math.sin( t * 5.0 ) * 0.45, 0, Math.cos( t * 3.5 ) * 0.25 );
			rootParent.rotation.z = Math.sin( t * 4.0 ) * 0.15;

		};

		// Evaluate under motion + default wind
		const res = antennaRig.evaluate( 1.4, animateMount );
		assert.equal( res.preset, 'BOUNCY_ANTENNA' );
		assert.equal( res.activeMode, 'spring' );
		assertFiniteVec3( res.wind );

		// Tip must deflect relative to un-simulated rest position at t = 1.4
		bones[ 0 ].updateWorldMatrix( true, true );
		const simTipWorld = new Vector3().setFromMatrixPosition( bones[ 3 ].matrixWorld );

		// Compute what rigid rest tip position would have been at t = 1.4
		const simSnap = snapshotBoneQuaternions( bones );
		antennaRig.reset();
		animateMount( 1.4 );
		rootParent.updateWorldMatrix( true, true );
		const rigidTipWorld = new Vector3().setFromMatrixPosition( bones[ 3 ].matrixWorld );

		const deflection = simTipWorld.distanceTo( rigidTipWorld );
		assert.ok( deflection > 0.02, `Expected clear antenna deflection from wind & motion, got ${ deflection } (restTip=${ restTipWorld.y })` );

		// Re-evaluate at t = 1.4 and verify exact determinism + segment length preservation
		antennaRig.evaluate( 1.4, animateMount );
		const simSnapAgain = snapshotBoneQuaternions( bones );
		assertBitIdenticalQuaternions( simSnap, simSnapAgain, 'BOUNCY_ANTENNA deterministic seek' );

		const evalTimes = [ 0.25, 0.75, 1.4, 2.1 ];

		for ( const t of evalTimes ) {

			antennaRig.evaluate( t, animateMount );
			const currentLengths = measureSegmentLengths( bones );

			for ( let i = 0; i < restLengths.length; i ++ ) {

				assertClose( currentLengths[ i ], restLengths[ i ], 1e-5, `Segment ${ i } length at t=${ t }` );

			}

		}

		// Stronger directional wind via setWind visibly increases deflection in wind direction
		rootParent.position.set( 0, 0, 0 );
		rootParent.rotation.set( 0, 0, 0 );
		rootParent.updateWorldMatrix( true, true );

		antennaRig.setWind( { direction: [ 1, 0, 0 ], strength: 0, gustiness: 0, turbulence: 0 } );
		antennaRig.evaluate( 1.0, null );
		bones[ 0 ].updateWorldMatrix( true, true );
		const calmTip = new Vector3().setFromMatrixPosition( bones[ 3 ].matrixWorld );

		antennaRig.setWind( { direction: [ 1, 0, 0 ], strength: 18, gustiness: 0, turbulence: 0 } );
		antennaRig.evaluate( 1.0, null );
		bones[ 0 ].updateWorldMatrix( true, true );
		const windyTip = new Vector3().setFromMatrixPosition( bones[ 3 ].matrixWorld );
		assert.ok( windyTip.x - calmTip.x > 0.08, `Expected strong +X wind to bend antenna toward +X, got deltaX=${ windyTip.x - calmTip.x }` );

		antennaRig.dispose();

	} );

	it( 'CAR_ANTENNA reacts to vehicle acceleration/cornering and COAT_TAILS exhibits heavier damped trailing than SILK_CAPE', () => {

		// 1. CAR_ANTENNA on accelerating/cornering vehicle roof
		const { rootParent: carRoof, bones: carAntenna } = buildAntennaBoneChain( 3, 0.24 );
		const carRig = createSecondaryMotionRig( carAntenna, 'CAR_ANTENNA' );
		assert.equal( carRig.presetName, 'CAR_ANTENNA' );
		assert.equal( carRig.activeMode, 'spring' );

		const animateCar = ( t ) => {

			// Strong forward (+Z) acceleration + lateral S-curve cornering
			carRoof.position.set( Math.sin( t * 2.5 ) * 1.2, 1.4, 0.5 * 6.0 * t * t );

		};

		carRig.setWind( { strength: 0, gustiness: 0, turbulence: 0 } );
		const carRes = carRig.evaluate( 1.0, animateCar );
		assert.equal( carRes.preset, 'CAR_ANTENNA' );
		carAntenna[ 0 ].updateWorldMatrix( true, true );
		const basePos = new Vector3().setFromMatrixPosition( carAntenna[ 0 ].matrixWorld );
		const tipPos = new Vector3().setFromMatrixPosition( carAntenna[ 3 ].matrixWorld );

		// Accelerating forward (+Z) whips the antenna tip backward (-Z relative to base)
		assert.ok( tipPos.z < basePos.z - 0.01, `Expected CAR_ANTENNA to whip backward under +Z acceleration, got tipZ - baseZ = ${ tipPos.z - basePos.z }` );
		carRig.dispose();

		// 2. COAT_TAILS vs SILK_CAPE under identical breeze on identical chains
		const makeHangingChain = () => {

			const mount = new Group();
			const chain = [];

			for ( let i = 0; i < 5; i ++ ) {

				const b = new Bone();

				if ( i === 0 ) {

					b.position.set( 0, 1.4, 0 );
					mount.add( b );

				} else {

					b.position.set( 0, - 0.16, 0 );
					chain[ i - 1 ].add( b );

				}

				chain.push( b );

			}

			mount.updateWorldMatrix( true, true );
			return chain;

		};

		const silkChain = makeHangingChain();
		const coatChain = makeHangingChain();
		const sharedWind = { direction: [ 1, 0, 0 ], strength: 6.0, gustiness: 0.2, turbulence: 0.1, seed: 7 };

		const silkRig = createSecondaryMotionRig( silkChain, 'SILK_CAPE', { wind: sharedWind } );
		const coatRig = createSecondaryMotionRig( coatChain, 'COAT_TAILS', { wind: sharedWind } );

		silkRig.evaluate( 1.5, null );
		coatRig.evaluate( 1.5, null );

		silkChain[ 0 ].updateWorldMatrix( true, true );
		coatChain[ 0 ].updateWorldMatrix( true, true );
		const silkTip = new Vector3().setFromMatrixPosition( silkChain[ 4 ].matrixWorld );
		const coatTip = new Vector3().setFromMatrixPosition( coatChain[ 4 ].matrixWorld );

		assert.ok( silkTip.x > coatTip.x + 0.05, `SILK_CAPE should billow further in wind than heavier COAT_TAILS (silk.x=${ silkTip.x }, coat.x=${ coatTip.x })` );
		assert.ok( coatTip.x > 0.02, `COAT_TAILS should still visibly respond to breeze (coat.x=${ coatTip.x })` );

		silkRig.dispose();
		coatRig.dispose();

	} );

	it( 'createSecondaryMotionRig drives a single moving Object3D with PROP_SQUASH_POP preserving volume and returning to (1,1,1) at rest', () => {

		const geo = new BoxGeometry( 0.8, 0.8, 0.8 );
		const mat = new MeshStandardMaterial();
		const prop = new Mesh( geo, mat );
		prop.name = 'BouncingIconProp';

		const propRig = createSecondaryMotionRig( prop, 'PROP_SQUASH_POP' );
		assert.equal( propRig.presetName, 'PROP_SQUASH_POP' );
		assert.equal( propRig.activeMode, 'squash' );
		assert.ok( propRig.squashModifier !== null );

		// Trajectory:
		//  - t in [0, 1): fast upward/parabolic bounce flight
		//  - t = 1.0: sharp floor bounce cusp (velocity reversal!)
		//  - t in (1, 1.5): second hop
		//  - t >= 2.0: completely at rest
		const animateProp = ( t ) => {

			if ( t < 0 ) {

				prop.position.set( 0, 0, 0 );

			} else if ( t < 1.5 ) {

				prop.position.set( t * 4.5, Math.abs( Math.sin( t * Math.PI ) ) * 3.0, 0 );

			} else {

				prop.position.set( 6.75, 0, 0 );

			}

		};

		// 1. High-velocity flight at t = 0.25: stretches along velocity, det(scale) === 1.0
		const fastRes = propRig.evaluate( 0.25, animateProp );
		assert.equal( fastRes.preset, 'PROP_SQUASH_POP' );
		assert.equal( fastRes.activeMode, 'squash' );
		assert.ok( fastRes.squashFactor > 0.25, `Expected positive velocity stretch at t=0.25, got ${ fastRes.squashFactor }` );
		assert.ok( prop.scale.y > 1.25, `Expected axial scale > 1.25, got ${ prop.scale.y }` );
		assert.ok( prop.scale.x < 1.0 && prop.scale.z < 1.0, 'Transverse scales must thin to preserve volume' );
		assertClose( prop.scale.x * prop.scale.y * prop.scale.z, 1.0, 1e-10, 'Volume preservation during fast flight' );

		const fastScaleSnap = prop.scale.clone();
		const fastQuatSnap = prop.quaternion.clone();

		// 2. Slower speed near apex (t = 0.5): less stretch than t = 0.25, still volume-preserving
		const apexRes = propRig.evaluate( 0.5, animateProp );
		assert.ok( apexRes.squashFactor > 0 && apexRes.squashFactor < fastRes.squashFactor, 'Stretch should decrease smoothly as speed drops near apex' );
		assertClose( prop.scale.x * prop.scale.y * prop.scale.z, 1.0, 1e-10, 'Volume preservation near apex' );

		// 3. Sharp floor bounce impact at t = 1.0: volume-preserving impact squash (factor < 0)
		const impactRes = propRig.evaluate( 1.0, animateProp );
		assert.ok( impactRes.squashFactor < - 0.1, `Expected negative impact squash at bounce cusp t=1.0, got ${ impactRes.squashFactor }` );
		assert.ok( prop.scale.y < 0.9 && prop.scale.x > 1.05 && prop.scale.z > 1.05, 'Impact squash should flatten Y and widen X/Z' );
		assertClose( prop.scale.x * prop.scale.y * prop.scale.z, 1.0, 1e-10, 'Volume preservation on impact squash' );

		// 4. At rest (t = 2.0): returns cleanly to (1, 1, 1) and squashFactor === 0
		const restRes = propRig.evaluate( 2.0, animateProp );
		assert.equal( restRes.squashFactor, 0 );
		assertClose( prop.scale.x, 1.0, 1e-12, 'Rest scale.x' );
		assertClose( prop.scale.y, 1.0, 1e-12, 'Rest scale.y' );
		assertClose( prop.scale.z, 1.0, 1e-12, 'Rest scale.z' );
		assertClose( prop.position.x, 6.75, 1e-12, 'Rest position.x' );

		// 5. Random-access seek back to t = 0.25: bit-for-bit identical scale & quaternion
		const fastResAgain = propRig.evaluate( 0.25, animateProp );
		assert.equal( fastResAgain.squashFactor, fastRes.squashFactor );
		assert.equal( prop.scale.x, fastScaleSnap.x );
		assert.equal( prop.scale.y, fastScaleSnap.y );
		assert.equal( prop.scale.z, fastScaleSnap.z );
		assert.equal( prop.quaternion.x, fastQuatSnap.x );
		assert.equal( prop.quaternion.y, fastQuatSnap.y );
		assert.equal( prop.quaternion.z, fastQuatSnap.z );
		assert.equal( prop.quaternion.w, fastQuatSnap.w );

		propRig.dispose();
		geo.dispose();
		mat.dispose();

	} );

	it( 'attachSecondaryMotion registers array-safely on userData.secondaryMotion, setPreset swaps tuning cleanly, and dispose cleans up', () => {

		const prop = new Object3D();
		prop.name = 'MultiRigProp';

		// Attach first rig (PROP_SQUASH_POP)
		const rig1 = attachSecondaryMotion( prop, 'PROP_SQUASH_POP' );
		assert.ok( Array.isArray( prop.userData.secondaryMotion ) );
		assert.equal( prop.userData.secondaryMotion.length, 1 );
		assert.strictEqual( prop.userData.secondaryMotion[ 0 ], rig1 );

		// Attach second rig (CAR_ANTENNA follow spring on same object) — array-safe!
		const rig2 = attachSecondaryMotion( prop, 'CAR_ANTENNA' );
		assert.equal( prop.userData.secondaryMotion.length, 2 );
		assert.strictEqual( prop.userData.secondaryMotion[ 0 ], rig1 );
		assert.strictEqual( prop.userData.secondaryMotion[ 1 ], rig2 );

		// setPreset swaps physics parameters cleanly within spring mode
		assert.equal( rig2.springChain.stiffness, SECONDARY_MOTION_PRESETS.CAR_ANTENNA.stiffness );
		rig2.setPreset( 'COAT_TAILS', { drag: 0.33 } );
		assert.equal( rig2.presetName, 'COAT_TAILS' );
		assert.equal( rig2.activeMode, 'spring' );
		assert.equal( rig2.springChain.stiffness, SECONDARY_MOTION_PRESETS.COAT_TAILS.stiffness );
		assert.equal( rig2.springChain.damping, SECONDARY_MOTION_PRESETS.COAT_TAILS.damping );
		assert.equal( rig2.springChain.drag, 0.33 );

		// setPreset swaps cleanly across modes (squash -> spring -> squash)
		rig1.setPreset( 'BOUNCY_ANTENNA' );
		assert.equal( rig1.presetName, 'BOUNCY_ANTENNA' );
		assert.equal( rig1.activeMode, 'spring' );
		assert.ok( rig1.springChain !== null );
		const springEval = rig1.evaluate( 0.6 );
		assert.equal( springEval.activeMode, 'spring' );
		assert.equal( springEval.preset, 'BOUNCY_ANTENNA' );

		rig1.setPreset( 'PROP_SQUASH_POP' );
		assert.equal( rig1.presetName, 'PROP_SQUASH_POP' );
		assert.equal( rig1.activeMode, 'squash' );
		const squashEval = rig1.evaluate( 0.6, null, { velocity: new Vector3( 0, 5, 0 ) } );
		assert.equal( squashEval.activeMode, 'squash' );
		assert.ok( squashEval.squashFactor > 0.2 );
		assertClose( prop.scale.x * prop.scale.y * prop.scale.z, 1.0, 1e-10 );

		// setWind updates wind config cleanly (both object and Vector3 forms)
		rig2.setWind( { direction: [ 0, 0, - 1 ], strength: 9.5, gustiness: 0.2 } );
		const windCfg = rig2.getWindConfig();
		assertClose( windCfg.direction.z, - 1, 1e-12 );
		assert.equal( windCfg.strength, 9.5 );
		assert.equal( windCfg.gustiness, 0.2 );

		rig2.setWind( new Vector3( 0, 6, 8 ) );
		const windCfgVec = rig2.getWindConfig();
		assertClose( windCfgVec.strength, 10, 1e-12 );
		assertClose( windCfgVec.direction.y, 0.6, 1e-12 );
		assertClose( windCfgVec.direction.z, 0.8, 1e-12 );

		// Character rig attachSecondaryMotion registers on rig.root.userData.secondaryMotion
		const charRig = buildStylizedCharacter( { addScarf: true } );
		const charAttached = attachSecondaryMotion( charRig, 'SILK_CAPE' );
		assert.ok( Array.isArray( charRig.root.userData.secondaryMotion ) );
		assert.strictEqual( charRig.root.userData.secondaryMotion[ 0 ], charAttached );
		charAttached.dispose();
		assert.equal( charRig.root.userData.secondaryMotion.length, 0 );
		charRig.dispose();

		// Disposing removes entries cleanly and is idempotent
		rig1.dispose();
		assert.equal( rig1.isDisposed, true );
		assert.equal( prop.userData.secondaryMotion.length, 1 );
		assert.strictEqual( prop.userData.secondaryMotion[ 0 ], rig2 );

		// Second dispose is a safe no-op; evaluate after dispose returns zero wind/squash
		rig1.dispose();
		const afterDispose = rig1.evaluate( 1.0 );
		assert.equal( afterDispose.squashFactor, 0 );
		assert.equal( afterDispose.wind.length(), 0 );

		rig2.dispose();
		assert.equal( prop.userData.secondaryMotion.length, 0 );

		// Error handling for unknown preset & invalid target
		assert.throws( () => createSecondaryMotionRig( prop, 'NOT_A_REAL_PRESET' ), /Unknown preset/ );
		assert.throws( () => createSecondaryMotionRig( null, 'SILK_CAPE' ), /Expected a StylizedCharacterBuilder rig/ );
		assert.throws( () => createSecondaryMotionRig( [], 'SILK_CAPE' ), /Bone array must contain/ );

	} );

} );
