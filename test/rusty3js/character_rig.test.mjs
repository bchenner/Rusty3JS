import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Bone,
	Box3,
	CatmullRomCurve3,
	Euler,
	Group,
	MeshStandardMaterial,
	Quaternion,
	Vector3
} from 'three';

import {
	CHARACTER_ARCHETYPES,
	buildStylizedCharacter
} from '../../examples/jsm/animation/StylizedCharacterBuilder.js';
import {
	GAIT_PRESETS,
	WalkCycleGenerator
} from '../../examples/jsm/animation/WalkCycleGenerator.js';
import {
	STANDARD_POSES,
	PoseLibrary
} from '../../examples/jsm/animation/PoseLibrary.js';
import { AutoBlink } from '../../examples/jsm/animation/LipSync.js';

function assertClose( actual, expected, eps = 1e-4, msg = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${msg ? msg + ': ' : ''}expected ${expected} (±${eps}), got ${actual}`
	);

}

function assertVec3Close( actual, expected, eps = 1e-4, msg = '' ) {

	assertClose( actual.x, expected.x, eps, `${msg} x` );
	assertClose( actual.y, expected.y, eps, `${msg} y` );
	assertClose( actual.z, expected.z, eps, `${msg} z` );

}

function assertFiniteVec3( v, label = 'vec3' ) {

	assert.ok( Number.isFinite( v.x ) && Number.isFinite( v.y ) && Number.isFinite( v.z ), `${label} must be finite, got (${v.x}, ${v.y}, ${v.z})` );

}

function assertQuatEquivalent( qA, qB, eps = 1e-4, msg = '' ) {

	const dot = Math.abs( qA.x * qB.x + qA.y * qB.y + qA.z * qB.z + qA.w * qB.w );
	assert.ok( dot >= 1 - eps, `${msg ? msg + ': ' : ''}quaternions differ (|dot| = ${dot})` );

}

function snapshotRigExact( rig ) {

	rig.root.updateWorldMatrix( true, true );
	const out = {
		rootPos: rig.root.position.toArray(),
		rootQuat: rig.root.quaternion.toArray(),
		bones: {},
		targets: {}
	};

	for ( const [ key, value ] of Object.entries( rig.bones ) ) {

		if ( Array.isArray( value ) ) continue;

		out.bones[ key ] = {
			pos: value.position.toArray(),
			quat: value.quaternion.toArray()
		};

	}

	for ( const [ key, target ] of Object.entries( rig.targets ) ) {

		out.targets[ key ] = target.position.toArray();

	}

	return out;

}

// ---------------------------------------------------------------------------
// 1. StylizedCharacterBuilder
// ---------------------------------------------------------------------------

describe( 'StylizedCharacterBuilder', () => {

	it( 'exports frozen CHARACTER_ARCHETYPES and builds all 4 archetypes cleanly', () => {

		assert.ok( Object.isFrozen( CHARACTER_ARCHETYPES ) );
		const expectedArchetypes = [ 'EXPLAINER_HOST', 'HERO_STYLIZED', 'CHIBI_MASCOT', 'MANNEQUIN_PREVIS' ];

		for ( const key of expectedArchetypes ) {

			assert.ok( CHARACTER_ARCHETYPES[ key ], `missing archetype ${key}` );
			assert.ok( Object.isFrozen( CHARACTER_ARCHETYPES[ key ] ), `archetype ${key} must be frozen` );

			const rig = buildStylizedCharacter( { archetype: key, name: `Test_${key}` } );

			assert.equal( rig.archetype, key );
			assert.equal( rig.root.name, `Test_${key}` );
			assert.equal( rig.height, CHARACTER_ARCHETYPES[ key ].defaultHeight );

			// Full bone hierarchy checks
			const requiredBones = [
				'hips', 'spine', 'chest', 'neck', 'head', 'jaw',
				'shoulderL', 'upperArmL', 'forearmL', 'handL',
				'shoulderR', 'upperArmR', 'forearmR', 'handR',
				'thighL', 'shinL', 'footL',
				'thighR', 'shinR', 'footR'
			];

			for ( const boneKey of requiredBones ) {

				assert.ok( rig.bones[ boneKey ] && rig.bones[ boneKey ].isBone, `${key}: missing bone ${boneKey}` );

			}

			assert.ok( Array.isArray( rig.bones.scarf ) && rig.bones.scarf.length >= 4, `${key}: scarf bone chain missing` );
			assert.ok( rig.springChain !== null, `${key}: springChain should be pre-wired` );

			// Facial rig checks
			for ( const part of [ 'eyeL', 'eyeR', 'pupilL', 'pupilR', 'lidL', 'lidR', 'browL', 'browR', 'jawPivot' ] ) {

				assert.ok( rig.face[ part ], `${key}: missing face.${part}` );

			}

			// Pre-wired IK targets, poles, solvers, and footLocks
			for ( const tKey of [ 'handL', 'handR', 'footL', 'footR', 'lookAt' ] ) {

				assert.ok( rig.targets[ tKey ] && rig.targets[ tKey ].isObject3D, `${key}: missing targets.${tKey}` );

			}

			for ( const pKey of [ 'elbowL', 'elbowR', 'kneeL', 'kneeR' ] ) {

				assert.ok( rig.poles[ pKey ] && rig.poles[ pKey ].isObject3D, `${key}: missing poles.${pKey}` );

			}

			assert.equal( rig.ikRig.solvers.length, 4, `${key}: ikRig should have 4 limb solvers` );
			assert.ok( rig.footLocks.left && rig.footLocks.right, `${key}: footLocks missing` );

			// Grounded sole check: bounding box min Y rests at y = 0
			rig.root.updateMatrixWorld( true );
			const bounds = new Box3().setFromObject( rig.root );
			assertClose( bounds.min.y, 0, 0.015, `${key} sole grounded at y=0` );
			assert.ok( bounds.max.y >= rig.height * 0.95, `${key} head reaches expected height` );

			rig.dispose();

		}

	} );

	it( 'defaults to EXPLAINER_HOST at 1.72m and respects custom height & addScarf=false', () => {

		const defRig = buildStylizedCharacter();
		assert.equal( defRig.archetype, 'EXPLAINER_HOST' );
		assertClose( defRig.height, 1.72, 1e-6 );
		defRig.dispose();

		const customRig = buildStylizedCharacter( {
			archetype: 'CHIBI_MASCOT',
			height: 1.4,
			addScarf: false
		} );
		assert.equal( customRig.archetype, 'CHIBI_MASCOT' );
		assertClose( customRig.height, 1.4, 1e-6 );
		assert.equal( customRig.bones.scarf.length, 0 );
		assert.equal( customRig.springChain, null );
		customRig.dispose();

	} );

	it( 'solves pre-wired 4-limb IKRig accurately toward arbitrary reachable targets', () => {

		const rig = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', height: 1.72 } );
		const worldPos = new Vector3();

		// Move all 4 limb targets to distinct reachable poses
		const targetHandL = new Vector3( 0.28, 1.28, 0.32 );
		const targetHandR = new Vector3( - 0.30, 1.16, 0.28 );
		const targetFootL = new Vector3( 0.14, 0.22, 0.20 );
		const targetFootR = new Vector3( - 0.14, 0.14, - 0.15 );

		rig.targets.handL.position.copy( targetHandL );
		rig.targets.handR.position.copy( targetHandR );
		rig.targets.footL.position.copy( targetFootL );
		rig.targets.footR.position.copy( targetFootR );

		rig.updateIK();

		rig.bones.handL.getWorldPosition( worldPos );
		assertVec3Close( worldPos, targetHandL, 5e-3, 'handL IK reach' );

		rig.bones.handR.getWorldPosition( worldPos );
		assertVec3Close( worldPos, targetHandR, 5e-3, 'handR IK reach' );

		rig.bones.footL.getWorldPosition( worldPos );
		assertVec3Close( worldPos, targetFootL, 5e-3, 'footL IK reach' );

		rig.bones.footR.getWorldPosition( worldPos );
		assertVec3Close( worldPos, targetFootR, 5e-3, 'footR IK reach' );

		// Knee pole keeps left knee bending forward (+Z)
		const shinPos = new Vector3();
		rig.bones.shinL.getWorldPosition( shinPos );
		assert.ok( shinPos.z > 0.05, `left knee should bend forward (+Z), got z=${shinPos.z}` );

		rig.dispose();

	} );

	it( 'supports setExpression, setBlink (with AutoBlink), and clean resetPose', () => {

		const rig = buildStylizedCharacter();

		const restBrowY = rig.face.browL.position.y;
		const restLidX = rig.face.lidL.rotation.x;
		const restJawX = rig.bones.jaw.rotation.x;

		// Expressions produce distinct facial transforms
		rig.setExpression( 'surprised', 1 );
		assert.ok( rig.face.browL.position.y > restBrowY, 'surprised raises eyebrows' );
		assert.ok( rig.bones.jaw.rotation.x > restJawX + 0.1, 'surprised opens jaw' );

		rig.setExpression( 'serious', 1 );
		assert.ok( rig.face.browL.position.y < restBrowY, 'serious lowers eyebrows' );
		assert.ok( rig.face.browL.rotation.z > 0.1, 'serious furrows left brow inward' );
		assert.ok( rig.face.browR.rotation.z < - 0.1, 'serious furrows right brow inward' );

		rig.setExpression( 'happy', 1 );
		assert.ok( rig.face.browL.position.y > restBrowY, 'happy lifts eyebrows' );

		rig.setExpression( 'focused', 0.5 );
		assert.ok( rig.face.browL.position.y < restBrowY, 'focused lowers brows at partial weight' );

		// Blink closure pairs directly with AutoBlink.evaluate(t)
		rig.setExpression( 'neutral' );
		rig.setBlink( 0 );
		assertClose( rig.face.lidL.rotation.x, restLidX, 1e-5 );

		rig.setBlink( 1 );
		const closedLidX = rig.face.lidL.rotation.x;
		assert.ok( closedLidX > restLidX + 0.5, 'blink=1 closes upper eyelids' );
		assertClose( rig.face.lidR.rotation.x, closedLidX, 1e-6 );

		const blinker = new AutoBlink( { seed: 42 } );
		const blinkVal = blinker.evaluate( 3.1 );
		rig.setBlink( blinkVal );
		assert.ok( Number.isFinite( rig.face.lidL.rotation.x ) );

		// Mutate bones & resetPose() restores everything cleanly
		rig.bones.spine.rotation.set( 0.3, 0.4, 0.2 );
		rig.bones.hips.position.y -= 0.2;
		rig.targets.handL.position.set( 0.5, 1.4, 0.4 );
		rig.updateIK();

		rig.resetPose();

		assertClose( rig.bones.spine.quaternion.w, 1, 1e-6, 'spine reset' );
		assertClose( rig.bones.hips.position.y, rig.bindHipsPosition.y, 1e-6, 'hips position reset' );
		assertClose( rig.face.browL.position.y, restBrowY, 1e-6, 'brow reset' );
		assertClose( rig.face.lidL.rotation.x, restLidX, 1e-6, 'lid reset' );
		assertClose( rig.bones.jaw.rotation.x, restJawX, 1e-6, 'jaw reset' );

		rig.dispose();

	} );

	it( 'wires SpringChain onto scarf and preserves injected custom materials on dispose', () => {

		const customPrimary = new MeshStandardMaterial( { color: 0xff00aa, roughness: 0.3 } );
		let customDisposed = false;
		const origDispose = customPrimary.dispose.bind( customPrimary );
		customPrimary.dispose = () => {

			customDisposed = true;
			origDispose();

		};

		const rig = buildStylizedCharacter( {
			addScarf: true,
			materials: { primary: customPrimary }
		} );

		// Custom material was injected onto torso meshes
		const chestMesh = rig.root.getObjectByName( 'ChestMesh' );
		assert.equal( chestMesh.material, customPrimary );

		// SpringChain steps scarf bones deterministically under wind/motion
		const tipBefore = new Vector3();
		const tipBone = rig.bones.scarf[ rig.bones.scarf.length - 1 ];
		tipBone.getWorldPosition( tipBefore );

		rig.springChain.wind.set( 0, 0, - 14 );
		rig.springChain.step( 0.25 );

		const tipAfter = new Vector3();
		tipBone.getWorldPosition( tipAfter );
		assert.ok( tipAfter.z < tipBefore.z - 0.01, 'wind blows scarf tail backward' );

		// Dispose cleans up owned resources without disposing user-injected materials
		rig.dispose();
		assert.equal( customDisposed, false, 'user-supplied material must not be disposed by rig.dispose()' );
		origDispose();

	} );

	it( 'grounds subterranean foot targets via pre-wired footLocks', () => {

		const rig = buildStylizedCharacter( { height: 1.72 } );

		rig.targets.footL.position.set( 0.12, - 0.3, 0.1 );
		rig.footLocks.left.floorY = 0.25;
		rig.footLocks.left.update();

		assertClose( rig.targets.footL.position.y, 0.25 + rig.footHeight, 1e-5, 'footLock clamps target above floorY + footHeight' );
		assert.equal( rig.footLocks.left.isGrounded, true );

		rig.updateIK();
		const worldPos = new Vector3();
		rig.bones.footL.getWorldPosition( worldPos );
		assert.ok( worldPos.y >= 0.25 - 1e-4, 'solved footL remains above floorY' );

		rig.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 2. WalkCycleGenerator
// ---------------------------------------------------------------------------

describe( 'WalkCycleGenerator', () => {

	it( 'exports frozen GAIT_PRESETS and evaluates all 5 presets cleanly with distinct kinematics', () => {

		assert.ok( Object.isFrozen( GAIT_PRESETS ) );
		const presetNames = [ 'WALK_CASUAL', 'WALK_CONFIDENT', 'RUN_ENERGETIC', 'SNEAK', 'IDLE_TALK' ];

		const rig = buildStylizedCharacter();
		const walker = new WalkCycleGenerator( rig, { inPlace: true } );
		const hipsYByGait = {};
		const maxFootLiftByGait = {};

		for ( const name of presetNames ) {

			assert.ok( GAIT_PRESETS[ name ], `missing gait preset ${name}` );
			assert.ok( Object.isFrozen( GAIT_PRESETS[ name ] ), `gait preset ${name} must be frozen` );

			walker.setGait( name );
			let minHipsY = Infinity;
			let maxFootY = - Infinity;
			const vFootL = new Vector3();
			const vFootR = new Vector3();

			for ( let i = 0; i < 24; i ++ ) {

				walker.evaluate( i * 0.08 );
				rig.bones.footL.getWorldPosition( vFootL );
				rig.bones.footR.getWorldPosition( vFootR );

				assertFiniteVec3( rig.root.position, `${name} root` );
				assertFiniteVec3( vFootL, `${name} footL` );
				assertFiniteVec3( vFootR, `${name} footR` );

				assert.ok( vFootL.y >= walker.floorY - 1e-4, `${name}: footL.y (${vFootL.y}) < floorY` );
				assert.ok( vFootR.y >= walker.floorY - 1e-4, `${name}: footR.y (${vFootR.y}) < floorY` );

				if ( rig.bones.hips.position.y < minHipsY ) minHipsY = rig.bones.hips.position.y;
				if ( vFootL.y > maxFootY ) maxFootY = vFootL.y;

			}

			hipsYByGait[ name ] = minHipsY;
			maxFootLiftByGait[ name ] = maxFootY;

		}

		// Biomechanical sanity across gaits
		assert.ok( hipsYByGait.SNEAK < hipsYByGait.WALK_CONFIDENT - 0.05, 'SNEAK should crouch lower than WALK_CONFIDENT' );
		assert.ok( maxFootLiftByGait.RUN_ENERGETIC > maxFootLiftByGait.WALK_CASUAL + 0.05, 'RUN_ENERGETIC should lift feet higher than WALK_CASUAL' );
		assertClose( maxFootLiftByGait.IDLE_TALK, rig.footHeight, 5e-3, 'IDLE_TALK keeps feet planted' );

		rig.dispose();

	} );

	it( 'is bit-for-bit deterministic under arbitrary random-access seeking', () => {

		const rig = buildStylizedCharacter( { archetype: 'HERO_STYLIZED' } );
		const path = new CatmullRomCurve3( [
			new Vector3( 0, 0, 0 ),
			new Vector3( 3, 0, 2 ),
			new Vector3( 5, 0, 6 ),
			new Vector3( 1, 0, 9 )
		] );
		const walker = new WalkCycleGenerator( rig, {
			gait: 'WALK_CONFIDENT',
			path,
			pathDuration: 6.0,
			loop: true
		} );

		walker.evaluate( 1.25 );
		const snapFirst = snapshotRigExact( rig );

		// Scrub forward, backward, and sub-frame motion blur offset
		walker.evaluate( 4.8 );
		walker.evaluate( 0.2 );
		walker.evaluate( 1.016 );
		walker.evaluate( 7.625 );

		// Return to t = 1.25 — must be bit-for-bit identical
		walker.evaluate( 1.25 );
		const snapSecond = snapshotRigExact( rig );

		assert.deepEqual( snapSecond, snapFirst );

		rig.dispose();

	} );

	it( 'follows CatmullRomCurve3 with smooth heading, zero foot sliding, and foot.y >= floorY invariant', () => {

		const floorY = 0.75;
		const rig = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', height: 1.72 } );
		const path = new CatmullRomCurve3( [
			new Vector3( 0, floorY, 0 ),
			new Vector3( 2.5, floorY, 3.0 ),
			new Vector3( - 1.5, floorY, 6.5 ),
			new Vector3( 1.0, floorY, 10.0 )
		] );

		const walker = new WalkCycleGenerator( rig, {
			gait: 'WALK_CASUAL',
			path,
			pathDuration: 8.0,
			loop: false,
			floorY
		} );

		const footLWorld = new Vector3();
		const footRWorld = new Vector3();
		const targetLWorld = new Vector3();
		const targetRWorld = new Vector3();
		const forward = new Vector3();

		for ( let i = 0; i <= 80; i ++ ) {

			const t = ( i / 80 ) * 8.0;
			walker.evaluate( t );

			rig.bones.footL.getWorldPosition( footLWorld );
			rig.bones.footR.getWorldPosition( footRWorld );
			rig.targets.footL.getWorldPosition( targetLWorld );
			rig.targets.footR.getWorldPosition( targetRWorld );

			assertFiniteVec3( rig.root.position, `t=${t} root` );
			assertFiniteVec3( footLWorld, `t=${t} footL` );
			assertFiniteVec3( footRWorld, `t=${t} footR` );

			assert.ok( footLWorld.y >= floorY - 1e-4, `t=${t}: footL.y (${footLWorld.y}) < floorY (${floorY})` );
			assert.ok( footRWorld.y >= floorY - 1e-4, `t=${t}: footR.y (${footRWorld.y}) < floorY (${floorY})` );
			assert.ok( targetLWorld.y >= floorY - 1e-4, `t=${t}: targetL.y (${targetLWorld.y}) < floorY (${floorY})` );
			assert.ok( targetRWorld.y >= floorY - 1e-4, `t=${t}: targetR.y (${targetRWorld.y}) < floorY (${floorY})` );

			// Heading roughly aligns with curve tangent
			if ( t > 0.2 && t < 7.5 ) {

				const tangent = path.getTangentAt( t / 8.0 );
				tangent.y = 0;
				tangent.normalize();
				forward.set( 0, 0, 1 ).applyQuaternion( rig.root.quaternion );
				assert.ok( forward.dot( tangent ) > 0.9, `t=${t}: character yaw should align with path tangent` );

			}

		}

		// Zero foot-sliding check on straight walk: during planted stance, world foot Z stays locked while root moves forward
		const rigStraight = buildStylizedCharacter();
		const straightWalker = new WalkCycleGenerator( rigStraight, {
			gait: 'WALK_CASUAL',
			speed: 1.4,
			floorY: 0
		} );

		const fA = new Vector3();
		const fB = new Vector3();
		straightWalker.evaluate( 0.05 );
		const rootZ0 = rigStraight.root.position.z;
		rigStraight.bones.footL.getWorldPosition( fA );

		straightWalker.evaluate( 0.25 );
		const rootZ1 = rigStraight.root.position.z;
		rigStraight.bones.footL.getWorldPosition( fB );

		assert.ok( rootZ1 - rootZ0 > 0.25, 'root advanced forward along +Z' );
		assertClose( fB.z, fA.z, 0.015, 'planted stance foot world Z must not slide' );

		// setGait overrides, setPath(null), inPlace, and CHIBI_MASCOT scaling
		const chibi = buildStylizedCharacter( { archetype: 'CHIBI_MASCOT' } );
		const chibiWalker = new WalkCycleGenerator( chibi, { gait: 'WALK_CASUAL', inPlace: true } );
		chibiWalker.setGait( 'RUN_ENERGETIC', { speed: 2.2, stepHeight: 0.28 } );
		assertClose( chibiWalker.speed, 2.2, 1e-6 );
		chibiWalker.setPath( null, { floorY: 0.1, inPlace: true } );
		chibiWalker.evaluate( 0.75 );
		const chibiFoot = new Vector3();
		chibi.bones.footL.getWorldPosition( chibiFoot );
		assertClose( chibi.root.position.z, 0, 1e-6, 'inPlace keeps root Z fixed' );
		assert.ok( chibiFoot.y >= 0.1 - 1e-4, 'chibi foot remains above floorY' );

		rig.dispose();
		rigStraight.dispose();
		chibi.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 3. PoseLibrary
// ---------------------------------------------------------------------------

describe( 'PoseLibrary', () => {

	it( 'exports frozen STANDARD_POSES and applies all 8 poses cleanly onto stylized characters', () => {

		assert.ok( Object.isFrozen( STANDARD_POSES ) );
		const expectedPoses = [
			'NEUTRAL',
			'IDLE_RELAXED',
			'PRESENTING_RIGHT',
			'THINKING',
			'CELEBRATE',
			'HERO_LANDING',
			'POINTING',
			'SHRUG'
		];

		const rig = buildStylizedCharacter();
		const lib = new PoseLibrary();

		assert.deepEqual( lib.listPoses(), expectedPoses );

		for ( const poseName of expectedPoses ) {

			assert.ok( STANDARD_POSES[ poseName ], `missing STANDARD_POSES.${poseName}` );
			assert.ok( Object.isFrozen( STANDARD_POSES[ poseName ] ), `pose ${poseName} must be frozen` );

			rig.resetPose();
			lib.applyPose( rig, poseName, 1.0 );

			const handLPos = new Vector3();
			const handRPos = new Vector3();
			const headPos = new Vector3();
			rig.bones.handL.getWorldPosition( handLPos );
			rig.bones.handR.getWorldPosition( handRPos );
			rig.bones.head.getWorldPosition( headPos );

			assertFiniteVec3( handLPos, `${poseName} handL` );
			assertFiniteVec3( handRPos, `${poseName} handR` );

			if ( poseName === 'CELEBRATE' ) {

				assert.ok( handLPos.y > headPos.y, 'CELEBRATE raises left hand above head base' );
				assert.ok( handRPos.y > headPos.y, 'CELEBRATE raises right hand above head base' );
				assert.equal( rig.getExpressionState().name, 'happy' );

			}

			if ( poseName === 'HERO_LANDING' ) {

				assert.ok( rig.bones.hips.position.y < rig.bindHipsPosition.y - 0.25, 'HERO_LANDING drops hips deeply' );
				assert.equal( rig.getExpressionState().name, 'serious' );

			}

		}

		rig.dispose();

	} );

	it( 'captures poses, applies partial-weight slerp, and supports plain Object3D skeletons', () => {

		const rig = buildStylizedCharacter();
		const lib = new PoseLibrary();

		// Pose arm 90 degrees forward, capture, reset, then verify exact 50% slerp (45 degrees)
		const q90 = new Quaternion().setFromEuler( new Euler( - Math.PI / 2, 0, 0, 'YXZ' ) );
		rig.bones.upperArmR.quaternion.copy( q90 );
		rig.bones.hips.position.y = rig.bindHipsPosition.y - 0.20;
		rig.setExpression( 'surprised', 0.8 );

		const captured = lib.capturePose( rig, 'CUSTOM_REACH', { author: 'studio' } );
		assert.equal( captured.name, 'CUSTOM_REACH' );
		assert.equal( captured.metadata.author, 'studio' );
		assertClose( captured.hipsOffset.y, - 0.20, 1e-5 );
		assert.equal( captured.expression.name, 'surprised' );
		assert.ok( lib.hasPose( 'CUSTOM_REACH' ) );

		rig.resetPose();
		const qIdentity = new Quaternion();

		lib.applyPose( rig, 'CUSTOM_REACH', 0.5 );
		assertClose( qIdentity.angleTo( rig.bones.upperArmR.quaternion ), Math.PI / 4, 1e-4, '50% weight slerp angle' );
		assertClose( rig.bones.hips.position.y, rig.bindHipsPosition.y - 0.10, 1e-5, '50% hips offset lerp' );

		// Plain Three.js Group/Bone skeleton compatibility
		const plainRoot = new Group();
		const plainHips = new Bone();
		plainHips.name = 'hips';
		plainHips.position.set( 0, 1.0, 0 );
		plainRoot.add( plainHips );

		const plainArm = new Bone();
		plainArm.name = 'upperArmR';
		plainHips.add( plainArm );

		lib.applyPose( plainRoot, 'CUSTOM_REACH', 1.0 );
		assertQuatEquivalent( plainArm.quaternion, q90, 1e-4, 'plain skeleton bone rotation' );

		rig.dispose();

	} );

	it( 'blends multiple weighted poses with normalized quaternion blending', () => {

		const rig = buildStylizedCharacter();
		const lib = new PoseLibrary();

		const qA = new Quaternion().setFromEuler( new Euler( - Math.PI / 2, 0, 0, 'YXZ' ) );
		const qB = new Quaternion().setFromEuler( new Euler( 0, 0, 0, 'YXZ' ) );
		const qC = new Quaternion().setFromEuler( new Euler( 0, 0, Math.PI / 2, 'YXZ' ) );

		lib.registerPose( 'POSE_A', { bones: { upperArmL: { x: qA.x, y: qA.y, z: qA.z, w: qA.w } } } );
		lib.registerPose( 'POSE_B', { bones: { upperArmL: { x: qB.x, y: qB.y, z: qB.z, w: qB.w } } } );
		lib.registerPose( 'POSE_C', { bones: { upperArmL: { x: qC.x, y: qC.y, z: qC.z, w: qC.w } } } );

		// 2-pose 50/50 blend -> exact 45-degree halfway geodesic slerp
		lib.blendPoses( rig, [
			{ pose: 'POSE_A', weight: 0.5 },
			{ pose: 'POSE_B', weight: 0.5 }
		] );
		assertClose( qB.angleTo( rig.bones.upperArmL.quaternion ), Math.PI / 4, 1e-4, '2-pose 50/50 angle' );
		assertClose( rig.bones.upperArmL.quaternion.length(), 1, 1e-6, 'unit quaternion' );

		// 3-pose weighted blend produces normalized finite intermediate quaternion
		lib.blendPoses( rig, [
			{ pose: 'POSE_A', weight: 0.5 },
			{ pose: 'POSE_B', weight: 0.25 },
			{ pose: 'POSE_C', weight: 0.25 }
		] );
		assertClose( rig.bones.upperArmL.quaternion.length(), 1, 1e-6, '3-pose unit quaternion' );
		assert.ok( qA.angleTo( rig.bones.upperArmL.quaternion ) < qA.angleTo( qC ), 'blended closer to heavier POSE_A' );

		rig.dispose();

	} );

	it( 'mirrors poses symmetrically across left/right bones and round-trips via toJSON / fromJSON', () => {

		const lib = new PoseLibrary();

		// Mirror PRESENTING_RIGHT -> right arm gesture transfers cleanly to left arm with mirrored Y/Z
		const original = lib.getPose( 'PRESENTING_RIGHT' );
		const mirrored = lib.mirrorPose( original );

		assertClose( mirrored.bones.upperArmL.x, original.bones.upperArmR.x, 1e-6, 'pitch X preserved across mirror' );
		assertClose( mirrored.bones.upperArmL.y, - original.bones.upperArmR.y, 1e-6, 'yaw Y inverted across mirror' );
		assertClose( mirrored.bones.upperArmL.z, - original.bones.upperArmR.z, 1e-6, 'roll Z inverted across mirror' );
		assertClose( mirrored.bones.upperArmL.w, original.bones.upperArmR.w, 1e-6, 'scalar W preserved across mirror' );

		// Involution: mirroring twice recovers exact original pose
		const twiceMirrored = PoseLibrary.mirrorPose( mirrored );

		for ( const key of Object.keys( original.bones ) ) {

			assertQuatEquivalent( twiceMirrored.bones[ key ], original.bones[ key ], 1e-6, `involution ${key}` );

		}

		// Symmetric CELEBRATE mirrors onto itself cleanly
		const celOrig = lib.getPose( 'CELEBRATE' );
		const celMir = lib.mirrorPose( celOrig );
		assertQuatEquivalent( celMir.bones.upperArmL, celOrig.bones.upperArmL, 1e-5, 'CELEBRATE left arm symmetric' );
		assertQuatEquivalent( celMir.bones.upperArmR, celOrig.bones.upperArmR, 1e-5, 'CELEBRATE right arm symmetric' );

		// Custom hipsOffset X mirrors cleanly
		const shifted = {
			name: 'SHIFTED',
			bones: { upperArmL: { x: 0.1, y: 0.2, z: 0.3, w: 0.92736185 } },
			hipsOffset: { x: 0.15, y: - 0.05, z: 0.08 }
		};
		const shiftedMirrored = lib.mirrorPose( shifted );
		assertClose( shiftedMirrored.hipsOffset.x, - 0.15, 1e-6 );
		assertClose( shiftedMirrored.hipsOffset.y, - 0.05, 1e-6 );
		assertClose( shiftedMirrored.hipsOffset.z, 0.08, 1e-6 );
		assert.ok( shiftedMirrored.bones.upperArmR, 'upperArmL swapped to upperArmR' );

		// Full JSON round-trip
		lib.registerPose( 'PRESENTING_LEFT', mirrored );
		const serialized = JSON.stringify( lib.toJSON() );
		const restored = PoseLibrary.fromJSON( serialized );

		assert.deepEqual( restored.listPoses(), lib.listPoses() );
		const restoredPose = restored.getPose( 'PRESENTING_LEFT' );
		assertQuatEquivalent( restoredPose.bones.upperArmL, mirrored.bones.upperArmL, 1e-6, 'JSON round-trip bone quat' );
		assert.deepEqual( restoredPose.expression, mirrored.expression );

		// Also verify fromJSON accepts already-parsed object
		const restoredFromObj = PoseLibrary.fromJSON( lib.toJSON() );
		assert.deepEqual( restoredFromObj.listPoses(), lib.listPoses() );

	} );

} );
