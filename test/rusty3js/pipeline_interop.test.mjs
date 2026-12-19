import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	AnimationClip,
	AnimationMixer,
	Bone,
	Box3,
	BoxGeometry,
	BufferAttribute,
	BufferGeometry,
	DataTexture,
	Euler,
	Group,
	InstancedMesh,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	NumberKeyframeTrack,
	PointLight,
	Quaternion,
	QuaternionKeyframeTrack,
	RGBAFormat,
	SphereGeometry,
	Vector3,
	VectorKeyframeTrack
} from 'three';

import { BoneMask } from '../../examples/jsm/animation/BoneMask.js';
import { buildStylizedCharacter } from '../../examples/jsm/animation/StylizedCharacterBuilder.js';
import {
	CANONICAL_HUMANOID_BONES,
	HUMANOID_BONE_ALIASES,
	detectHumanoidBoneMap,
	retargetClip,
	createHumanoidBoneMasks
} from '../../examples/jsm/animation/RigRetargeter.js';
import {
	INSPECT_SEVERITY,
	inspectAsset,
	prepareAssetForStudio,
	formatInspectReport
} from '../../examples/jsm/scene/AssetInspector.js';
import {
	channelsToMask,
	matchesLightChannel,
	setLightChannels
} from '../../examples/jsm/lights/LightLinking.js';

function assertClose( actual, expected, eps = 1e-4, msg = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ msg ? msg + ': ' : '' }expected ${ expected } (±${ eps }), got ${ actual }`
	);

}

function assertQuatEquivalent( qA, qB, eps = 1e-4, msg = '' ) {

	const dot = Math.abs( qA.x * qB.x + qA.y * qB.y + qA.z * qB.z + qA.w * qB.w );
	assert.ok( dot >= 1 - eps, `${ msg ? msg + ': ' : '' }quaternions differ (|dot| = ${ dot })` );

}

function createBone( name, parent, x = 0, y = 0, z = 0 ) {

	const bone = new Bone();
	bone.name = name;
	bone.position.set( x, y, z );

	if ( parent ) parent.add( bone );

	return bone;

}

function buildSyntheticMixamoRig( height = 1.80, withRotatedRestAxes = false ) {

	const root = new Group();
	root.name = 'MixamoCharacter';

	const hipsY = height * ( 0.96 / 1.80 );
	const hips = createBone( 'mixamorig:Hips', root, 0, hipsY, 0 );
	const spine = createBone( 'mixamorig:Spine', hips, 0, 0.12, 0 );
	const spine1 = createBone( 'mixamorig:Spine1', spine, 0, 0.14, 0 );
	const spine2 = createBone( 'mixamorig:Spine2', spine1, 0, 0.16, 0 );
	const neck = createBone( 'mixamorig:Neck', spine2, 0, 0.14, 0 );
	const head = createBone( 'mixamorig:Head', neck, 0, 0.10, 0 );
	createBone( 'mixamorig:HeadTop_End', head, 0, 0.22, 0 );

	const shoulderL = createBone( 'mixamorig:LeftShoulder', spine2, 0.06, 0.10, 0 );
	const armL = createBone( 'mixamorig:LeftArm', shoulderL, 0.12, 0, 0 );
	const foreArmL = createBone( 'mixamorig:LeftForeArm', armL, 0.28, 0, 0 );
	const handL = createBone( 'mixamorig:LeftHand', foreArmL, 0.25, 0, 0 );
	createBone( 'mixamorig:LeftHandIndex1', handL, 0.06, 0, 0 );

	const shoulderR = createBone( 'mixamorig:RightShoulder', spine2, - 0.06, 0.10, 0 );
	const armR = createBone( 'mixamorig:RightArm', shoulderR, - 0.12, 0, 0 );
	const foreArmR = createBone( 'mixamorig:RightForeArm', armR, - 0.28, 0, 0 );
	const handR = createBone( 'mixamorig:RightHand', foreArmR, - 0.25, 0, 0 );

	const upLegL = createBone( 'mixamorig:LeftUpLeg', hips, 0.10, - 0.04, 0 );
	const legL = createBone( 'mixamorig:LeftLeg', upLegL, 0, - 0.44, 0 );
	const footL = createBone( 'mixamorig:LeftFoot', legL, 0, - 0.42, 0 );

	const upLegR = createBone( 'mixamorig:RightUpLeg', hips, - 0.10, - 0.04, 0 );
	const legR = createBone( 'mixamorig:RightLeg', upLegR, 0, - 0.44, 0 );
	const footR = createBone( 'mixamorig:RightFoot', legR, 0, - 0.42, 0 );

	if ( withRotatedRestAxes ) {

		// Simulate Mixamo T-pose & non-trivial local bone roll along the arm chain
		shoulderL.quaternion.setFromEuler( new Euler( 0.12, 0.45, - 0.18, 'XYZ' ) );
		armL.quaternion.setFromEuler( new Euler( 0.25, - 0.35, Math.PI / 2, 'XYZ' ) );
		foreArmL.quaternion.setFromEuler( new Euler( - 0.15, 0.65, 0.20, 'XYZ' ) );
		armR.quaternion.setFromEuler( new Euler( 0.10, 0.30, - Math.PI / 2, 'XYZ' ) );
		spine.quaternion.setFromEuler( new Euler( 0.05, 0.18, - 0.08, 'XYZ' ) );

	}

	root.updateWorldMatrix( true, true );

	return {
		root,
		hipsY,
		bones: {
			hips, spine, spine1, spine2, neck, head,
			shoulderL, armL, foreArmL, handL,
			shoulderR, armR, foreArmR, handR,
			upLegL, legL, footL,
			upLegR, legR, footR
		}
	};

}

function buildSyntheticRigifyRig() {

	const root = new Group();
	root.name = 'RigifyArmature';

	const hips = createBone( 'DEF-spine', root, 0, 0.95, 0 );
	const spine1 = createBone( 'DEF-spine.001', hips, 0, 0.12, 0 );
	const spine2 = createBone( 'DEF-spine.002', spine1, 0, 0.12, 0 );
	const spine3 = createBone( 'DEF-spine.003', spine2, 0, 0.14, 0 );
	const neck = createBone( 'DEF-spine.004', spine3, 0, 0.12, 0 );
	const head = createBone( 'DEF-spine.006', neck, 0, 0.10, 0 );
	createBone( 'DEF-jaw', head, 0, - 0.04, 0.06 );

	const shL = createBone( 'DEF-shoulder.L', spine3, 0.05, 0.10, 0 );
	const uArmL = createBone( 'DEF-upper_arm.L', shL, 0.12, 0, 0 );
	createBone( 'DEF-upper_arm.L.001', uArmL, 0.14, 0, 0 ); // twist decoy
	createBone( 'ORG-upper_arm.L', shL, 0.12, 0, 0 ); // ORG decoy
	const fArmL = createBone( 'DEF-forearm.L', uArmL, 0.28, 0, 0 );
	createBone( 'DEF-hand.L', fArmL, 0.24, 0, 0 );
	createBone( 'MCH-hand.L', fArmL, 0.24, 0, 0 ); // MCH helper decoy

	const shR = createBone( 'DEF-shoulder.R', spine3, - 0.05, 0.10, 0 );
	const uArmR = createBone( 'DEF-upper_arm.R', shR, - 0.12, 0, 0 );
	const fArmR = createBone( 'DEF-forearm.R', uArmR, - 0.28, 0, 0 );
	createBone( 'DEF-hand.R', fArmR, - 0.24, 0, 0 );

	const thighL = createBone( 'DEF-thigh.L', hips, 0.10, 0, 0 );
	const shinL = createBone( 'DEF-shin.L', thighL, 0, - 0.44, 0 );
	createBone( 'DEF-foot.L', shinL, 0, - 0.42, 0 );

	const thighR = createBone( 'DEF-thigh.R', hips, - 0.10, 0, 0 );
	const shinR = createBone( 'DEF-shin.R', thighR, 0, - 0.44, 0 );
	createBone( 'DEF-foot.R', shinR, 0, - 0.42, 0 );

	root.updateWorldMatrix( true, true );
	return root;

}

function buildSyntheticVRMRig() {

	const root = new Group();
	root.name = 'VRMCharacter';

	const hips = createBone( 'J_Bip_C_Hips', root, 0, 0.90, 0 );
	const spine = createBone( 'J_Bip_C_Spine', hips, 0, 0.12, 0 );
	const chest = createBone( 'J_Bip_C_Chest', spine, 0, 0.14, 0 );
	const upperChest = createBone( 'J_Bip_C_UpperChest', chest, 0, 0.12, 0 );
	const neck = createBone( 'J_Bip_C_Neck', upperChest, 0, 0.10, 0 );
	createBone( 'J_Bip_C_Head', neck, 0, 0.10, 0 );

	const shL = createBone( 'J_Bip_L_Shoulder', upperChest, 0.05, 0.08, 0 );
	const uArmL = createBone( 'J_Bip_L_UpperArm', shL, 0.11, 0, 0 );
	const lArmL = createBone( 'J_Bip_L_LowerArm', uArmL, 0.24, 0, 0 );
	createBone( 'J_Bip_L_Hand', lArmL, 0.22, 0, 0 );

	const shR = createBone( 'J_Bip_R_Shoulder', upperChest, - 0.05, 0.08, 0 );
	const uArmR = createBone( 'J_Bip_R_UpperArm', shR, - 0.11, 0, 0 );
	const lArmR = createBone( 'J_Bip_R_LowerArm', uArmR, - 0.24, 0, 0 );
	createBone( 'J_Bip_R_Hand', lArmR, - 0.22, 0, 0 );

	const uLegL = createBone( 'J_Bip_L_UpperLeg', hips, 0.09, 0, 0 );
	const lLegL = createBone( 'J_Bip_L_LowerLeg', uLegL, 0, - 0.40, 0 );
	createBone( 'J_Bip_L_Foot', lLegL, 0, - 0.38, 0 );

	const uLegR = createBone( 'J_Bip_R_UpperLeg', hips, - 0.09, 0, 0 );
	const lLegR = createBone( 'J_Bip_R_LowerLeg', uLegR, 0, - 0.40, 0 );
	createBone( 'J_Bip_R_Foot', lLegR, 0, - 0.38, 0 );

	root.updateWorldMatrix( true, true );
	return root;

}

// ---------------------------------------------------------------------------
// 1. RigRetargeter — Bone Auto-Detection
// ---------------------------------------------------------------------------

describe( 'RigRetargeter: detectHumanoidBoneMap', () => {

	it( 'exports frozen CANONICAL_HUMANOID_BONES and HUMANOID_BONE_ALIASES', () => {

		assert.ok( Object.isFrozen( CANONICAL_HUMANOID_BONES ) );
		assert.equal( CANONICAL_HUMANOID_BONES.length, 20 );
		assert.deepEqual( [ ...CANONICAL_HUMANOID_BONES ], [
			'hips', 'spine', 'chest', 'neck', 'head', 'jaw',
			'shoulderL', 'upperArmL', 'forearmL', 'handL',
			'shoulderR', 'upperArmR', 'forearmR', 'handR',
			'thighL', 'shinL', 'footL',
			'thighR', 'shinR', 'footR'
		] );

		assert.ok( Object.isFrozen( HUMANOID_BONE_ALIASES ) );

		for ( const key of CANONICAL_HUMANOID_BONES ) {

			assert.ok( Array.isArray( HUMANOID_BONE_ALIASES[ key ] ), `missing aliases for ${ key }` );
			assert.ok( Object.isFrozen( HUMANOID_BONE_ALIASES[ key ] ), `aliases for ${ key } must be frozen` );
			assert.ok( HUMANOID_BONE_ALIASES[ key ].length > 0 );

		}

	} );

	it( 'auto-maps synthetic Mixamo, Blender Rigify, VRM, and real StylizedCharacterBuilder rigs with high coverage', () => {

		// Mixamo
		const mixamo = buildSyntheticMixamoRig( 1.80 );
		const mixamoMap = detectHumanoidBoneMap( mixamo.root );
		assert.equal( mixamoMap.detectedRig, 'mixamo' );
		assertClose( mixamoMap.coverage, 19 / 20, 1e-6 );
		assert.equal( mixamoMap.names.hips, 'mixamorig:Hips' );
		assert.equal( mixamoMap.names.spine, 'mixamorig:Spine' );
		assert.equal( mixamoMap.names.chest, 'mixamorig:Spine2' );
		assert.equal( mixamoMap.names.head, 'mixamorig:Head' );
		assert.equal( mixamoMap.names.upperArmL, 'mixamorig:LeftArm' );
		assert.equal( mixamoMap.names.forearmL, 'mixamorig:LeftForeArm' );
		assert.equal( mixamoMap.names.handL, 'mixamorig:LeftHand' );
		assert.equal( mixamoMap.names.thighL, 'mixamorig:LeftUpLeg' );
		assert.equal( mixamoMap.names.shinL, 'mixamorig:LeftLeg' );
		assert.equal( mixamoMap.reverseMap.get( 'mixamorig:LeftArm' ), 'upperArmL' );
		assert.deepEqual( mixamoMap.unmapped, [ 'jaw' ] );

		// Blender Rigify (DEF-spine numbered chain + twist/ORG/MCH decoys)
		const rigifyRoot = buildSyntheticRigifyRig();
		const rigifyMap = detectHumanoidBoneMap( rigifyRoot );
		assert.equal( rigifyMap.detectedRig, 'rigify' );
		assertClose( rigifyMap.coverage, 1.0, 1e-6 );
		assert.equal( rigifyMap.names.hips, 'DEF-spine' );
		assert.equal( rigifyMap.names.spine, 'DEF-spine.001' );
		assert.equal( rigifyMap.names.chest, 'DEF-spine.003' );
		assert.equal( rigifyMap.names.neck, 'DEF-spine.004' );
		assert.equal( rigifyMap.names.head, 'DEF-spine.006' );
		assert.equal( rigifyMap.names.jaw, 'DEF-jaw' );
		assert.equal( rigifyMap.names.upperArmL, 'DEF-upper_arm.L' );
		assert.equal( rigifyMap.names.handL, 'DEF-hand.L' );
		assert.equal( rigifyMap.unmapped.length, 0 );

		// VRM / VRoid
		const vrmRoot = buildSyntheticVRMRig();
		const vrmMap = detectHumanoidBoneMap( vrmRoot );
		assert.equal( vrmMap.detectedRig, 'vrm' );
		assertClose( vrmMap.coverage, 19 / 20, 1e-6 );
		assert.equal( vrmMap.names.hips, 'J_Bip_C_Hips' );
		assert.equal( vrmMap.names.chest, 'J_Bip_C_Chest' );
		assert.equal( vrmMap.names.upperArmL, 'J_Bip_L_UpperArm' );
		assert.equal( vrmMap.names.forearmL, 'J_Bip_L_LowerArm' );
		assert.equal( vrmMap.names.thighR, 'J_Bip_R_UpperLeg' );
		assert.equal( vrmMap.names.shinR, 'J_Bip_R_LowerLeg' );

		// Real Rusty3JS StylizedCharacterBuilder rig
		const rusty = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST' } );
		const rustyMap = detectHumanoidBoneMap( rusty.root );
		assert.equal( rustyMap.detectedRig, 'rusty3js' );
		assertClose( rustyMap.coverage, 1.0, 1e-6 );
		assert.equal( rustyMap.unmapped.length, 0 );

		for ( const key of CANONICAL_HUMANOID_BONES ) {

			assert.strictEqual( rustyMap.bones[ key ], rusty.bones[ key ], `exact bone ref mismatch for ${ key }` );

		}

		// ReadyPlayerMe / glTF naming (`Armature_` prefix, no colon)
		const rpmRoot = new Group();
		const rpmHips = createBone( 'Armature_Hips', rpmRoot, 0, 0.94, 0 );
		const rpmSpine = createBone( 'Armature_Spine', rpmHips, 0, 0.12, 0 );
		const rpmSpine2 = createBone( 'Armature_Spine2', rpmSpine, 0, 0.20, 0 );
		const rpmNeck = createBone( 'Armature_Neck', rpmSpine2, 0, 0.14, 0 );
		createBone( 'Armature_Head', rpmNeck, 0, 0.10, 0 );
		const rpmArmL = createBone( 'Armature_LeftArm', rpmSpine2, 0.16, 0.10, 0 );
		createBone( 'Armature_LeftForeArm', rpmArmL, 0.26, 0, 0 );
		const rpmUpLegL = createBone( 'Armature_LeftUpLeg', rpmHips, 0.09, 0, 0 );
		createBone( 'Armature_LeftLeg', rpmUpLegL, 0, - 0.42, 0 );
		const rpmMap = detectHumanoidBoneMap( rpmRoot );
		assert.equal( rpmMap.names.hips, 'Armature_Hips' );
		assert.equal( rpmMap.names.chest, 'Armature_Spine2' );
		assert.equal( rpmMap.names.upperArmL, 'Armature_LeftArm' );
		assert.equal( rpmMap.names.forearmL, 'Armature_LeftForeArm' );
		assert.equal( rpmMap.names.thighL, 'Armature_LeftUpLeg' );
		assert.equal( rpmMap.names.shinL, 'Armature_LeftLeg' );

		// Custom alias override on generic skeleton
		const genericRoot = new Group();
		const customPelvis = createBone( 'BipPelvisCustom', genericRoot, 0, 1, 0 );
		const customHead = createBone( 'MyWeirdSkullNode', customPelvis, 0, 0.7, 0 );
		const genericMap = detectHumanoidBoneMap( genericRoot, {
			hips: 'BipPelvisCustom',
			head: /WeirdSkull/
		} );
		assert.equal( genericMap.detectedRig, 'generic' );
		assert.strictEqual( genericMap.bones.hips, customPelvis );
		assert.strictEqual( genericMap.bones.head, customHead );

		rusty.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 2. RigRetargeter — Cross-Rig AnimationClip Retargeting & Playback
// ---------------------------------------------------------------------------

describe( 'RigRetargeter: retargetClip & AnimationMixer playback', () => {

	it( 'retargets Mixamo (1.80m, rotated rest axes) onto CHIBI_MASCOT (1.15m) with exact hip scaling & world-aligned rotations', () => {

		const mixamo = buildSyntheticMixamoRig( 1.80, true );
		const chibi = buildStylizedCharacter( { archetype: 'CHIBI_MASCOT', height: 1.15 } );

		const sourceHipsY = mixamo.hipsY;
		const targetHipsY = chibi.bones.hips.position.y;
		const expectedScale = targetHipsY / sourceHipsY;
		assert.ok( expectedScale < 0.65 && expectedScale > 0.30, `expected chibi hipScale ~0.4, got ${ expectedScale }` );

		// Capture world rest quaternions for world-space rotation delta verification
		mixamo.root.updateWorldMatrix( true, true );
		chibi.root.updateWorldMatrix( true, true );

		const qSrcArmParentRestW = new Quaternion();
		mixamo.bones.armL.parent.getWorldQuaternion( qSrcArmParentRestW );
		const qSrcArmRestW = new Quaternion();
		mixamo.bones.armL.getWorldQuaternion( qSrcArmRestW );

		const qSrcForeArmRestW = new Quaternion();
		mixamo.bones.foreArmL.getWorldQuaternion( qSrcForeArmRestW );

		const qTgtArmRestW = new Quaternion();
		chibi.bones.upperArmL.getWorldQuaternion( qTgtArmRestW );
		const qTgtForeArmRestW = new Quaternion();
		chibi.bones.forearmL.getWorldQuaternion( qTgtForeArmRestW );

		// Construct desired world-space deltas at t = 0.5:
		//  - upperArmL rotates in world space by -60 deg around world X and +20 deg around world Y
		//  - forearmL adds an additional +45 deg bend around world Z
		const qWorldDeltaArm = new Quaternion().setFromEuler( new Euler( - Math.PI / 3, 0.35, 0, 'XYZ' ) );
		const qWorldDeltaForeArm = new Quaternion().setFromEuler( new Euler( 0, 0, Math.PI / 4, 'XYZ' ) );

		// Compute corresponding source local quaternions at t = 0.5
		// Arm: qSrcArmWorld(0.5) = qWorldDeltaArm * qSrcArmRestW
		const qSrcArmLocalMid = qSrcArmParentRestW.clone().invert()
			.multiply( qWorldDeltaArm )
			.multiply( qSrcArmRestW )
			.normalize();

		// ForeArm (child of arm): qSrcForeArmWorld(0.5) = qWorldDeltaArm * qWorldDeltaForeArm * qSrcForeArmRestW
		const qSrcArmWorldMid = qWorldDeltaArm.clone().multiply( qSrcArmRestW ).normalize();
		const qSrcForeArmWorldMid = qWorldDeltaArm.clone().multiply( qWorldDeltaForeArm ).multiply( qSrcForeArmRestW ).normalize();
		const qSrcForeArmLocalMid = qSrcArmWorldMid.clone().invert().multiply( qSrcForeArmWorldMid ).normalize();

		const qSrcHipsRest = mixamo.bones.hips.quaternion.clone();
		const qSrcHipsMid = new Quaternion().setFromEuler( new Euler( 0, 0.4, 0 ) ).multiply( qSrcHipsRest ).normalize();

		const times = [ 0, 0.5, 1.0 ];
		const hipsPosTrack = new VectorKeyframeTrack(
			'mixamorig:Hips.position',
			times,
			[
				0, sourceHipsY, 0,
				0.24, sourceHipsY - 0.18, 0.42,
				0, sourceHipsY, 0
			]
		);
		const hipsQuatTrack = new QuaternionKeyframeTrack(
			'mixamorig:Hips.quaternion',
			times,
			[
				...qSrcHipsRest.toArray(),
				...qSrcHipsMid.toArray(),
				...qSrcHipsRest.toArray()
			]
		);
		const armQuatTrack = new QuaternionKeyframeTrack(
			'mixamorig:LeftArm.quaternion',
			times,
			[
				...mixamo.bones.armL.quaternion.toArray(),
				...qSrcArmLocalMid.toArray(),
				...mixamo.bones.armL.quaternion.toArray()
			]
		);
		const foreArmQuatTrack = new QuaternionKeyframeTrack(
			'mixamorig:LeftForeArm.quaternion',
			times,
			[
				...mixamo.bones.foreArmL.quaternion.toArray(),
				...qSrcForeArmLocalMid.toArray(),
				...mixamo.bones.foreArmL.quaternion.toArray()
			]
		);
		const morphTrack = new NumberKeyframeTrack(
			'FaceMesh.morphTargetInfluences[0]',
			times,
			[ 0, 0.85, 0 ]
		);

		const sourceClip = new AnimationClip( 'MixamoWave', 1.0, [
			hipsPosTrack,
			hipsQuatTrack,
			armQuatTrack,
			foreArmQuatTrack,
			morphTrack
		] );

		const retargeted = retargetClip( sourceClip, mixamo.root, chibi.root );
		assert.equal( retargeted.name, 'MixamoWave_retargeted' );
		assert.equal( retargeted.duration, 1.0 );

		// Unmapped morph track omitted by default
		assert.equal( retargeted.tracks.length, 4 );
		const retargetedPosTrack = retargeted.tracks.find( ( t ) => t.name === 'hips.position' );
		assert.ok( retargetedPosTrack, 'missing retargeted hips.position track' );

		// Exact proportional hips Y & XZ scaling
		assertClose( retargetedPosTrack.values[ 0 ], 0, 1e-5, 't=0 hips.x' );
		assertClose( retargetedPosTrack.values[ 1 ], targetHipsY, 1e-5, 't=0 hips.y' );
		assertClose( retargetedPosTrack.values[ 2 ], 0, 1e-5, 't=0 hips.z' );

		assertClose( retargetedPosTrack.values[ 3 ], 0.24 * expectedScale, 1e-5, 't=0.5 hips.x' );
		assertClose( retargetedPosTrack.values[ 4 ], ( sourceHipsY - 0.18 ) * expectedScale, 1e-5, 't=0.5 hips.y' );
		assertClose( retargetedPosTrack.values[ 5 ], 0.42 * expectedScale, 1e-5, 't=0.5 hips.z' );

		// Play back via THREE.AnimationMixer on chibi.root and verify world-space rotation alignment!
		// First isolate arm chain without hips yaw to compare exact world-space arm & forearm deltas
		const armOnlyClip = new AnimationClip( 'ArmOnly', 1.0, [ armQuatTrack, foreArmQuatTrack ] );
		const armRetargeted = retargetClip( armOnlyClip, mixamo.root, chibi.root, { name: 'ChibiArmOnly' } );
		assert.equal( armRetargeted.name, 'ChibiArmOnly' );

		const armMixer = new AnimationMixer( chibi.root );
		const armAction = armMixer.clipAction( armRetargeted );
		armAction.play();
		armMixer.setTime( 0.5 );
		chibi.root.updateWorldMatrix( true, true );

		const qTgtArmWorldMid = new Quaternion();
		chibi.bones.upperArmL.getWorldQuaternion( qTgtArmWorldMid );
		const qTgtArmDeltaW = qTgtArmWorldMid.clone().multiply( qTgtArmRestW.clone().invert() ).normalize();
		assertQuatEquivalent( qTgtArmDeltaW, qWorldDeltaArm, 1e-4, 'upperArmL world-space delta alignment' );

		const qTgtForeArmWorldMid = new Quaternion();
		chibi.bones.forearmL.getWorldQuaternion( qTgtForeArmWorldMid );
		const qTgtForeArmDeltaW = qTgtForeArmWorldMid.clone().multiply( qTgtForeArmRestW.clone().invert() ).normalize();
		const qExpectedForeArmDeltaW = qWorldDeltaArm.clone().multiply( qWorldDeltaForeArm ).normalize();
		assertQuatEquivalent( qTgtForeArmDeltaW, qExpectedForeArmDeltaW, 1e-4, 'forearmL hierarchical world-space delta alignment' );

		// Play full retargeted clip across sample timestamps via AnimationMixer -> finite valid unit quaternions
		chibi.resetPose();
		const fullMixer = new AnimationMixer( chibi.root );
		fullMixer.clipAction( retargeted ).play();

		for ( const t of [ 0, 0.125, 0.25, 0.5, 0.75, 1.0 ] ) {

			fullMixer.setTime( t );
			chibi.root.updateWorldMatrix( true, true );

			for ( const boneKey of [ 'hips', 'upperArmL', 'forearmL' ] ) {

				const b = chibi.bones[ boneKey ];
				assert.ok( Number.isFinite( b.quaternion.x ) && Number.isFinite( b.quaternion.y ) && Number.isFinite( b.quaternion.z ) && Number.isFinite( b.quaternion.w ) );
				assertClose( b.quaternion.length(), 1, 1e-4, `${ boneKey } unit quat at t=${ t }` );
				assert.ok( Number.isFinite( b.position.x ) && Number.isFinite( b.position.y ) && Number.isFinite( b.position.z ) );

			}

		}

		// Verify preserveRootXZ = false, hipScale override, and includeUnmappedTracks = true
		chibi.resetPose();
		const inPlaceClip = retargetClip( sourceClip, mixamo.root, chibi.root, {
			preserveRootXZ: false,
			hipScale: 0.5,
			includeUnmappedTracks: true
		} );
		assert.equal( inPlaceClip.tracks.length, 5 );
		assert.ok( inPlaceClip.tracks.some( ( t ) => t.name === 'FaceMesh.morphTargetInfluences[0]' ) );
		const inPlaceHips = inPlaceClip.tracks.find( ( t ) => t.name === 'hips.position' );
		assertClose( inPlaceHips.values[ 3 ], 0, 1e-5, 'preserveRootXZ=false locks X' );
		assertClose( inPlaceHips.values[ 4 ], targetHipsY - 0.18 * 0.5, 1e-5, 'explicit hipScale applied to Y delta' );
		assertClose( inPlaceHips.values[ 5 ], 0, 1e-5, 'preserveRootXZ=false locks Z' );

		chibi.dispose();

	} );

	it( 'retargets Blender Rigify clip with dotted .L/.R bone names cleanly onto EXPLAINER_HOST', () => {

		const rigifyRoot = buildSyntheticRigifyRig();
		const host = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', height: 1.72 } );

		const qRest = new Quaternion();
		const qTurn = new Quaternion().setFromEuler( new Euler( 0, 0.5, 0 ) );
		const rigifyClip = new AnimationClip( 'RigifyTurn', 1.0, [
			new QuaternionKeyframeTrack( 'DEF-spine.001.quaternion', [ 0, 0.5, 1.0 ], [ ...qRest.toArray(), ...qTurn.toArray(), ...qRest.toArray() ] ),
			new QuaternionKeyframeTrack( 'DEF-upper_arm.L.quaternion', [ 0, 0.5, 1.0 ], [ ...qRest.toArray(), ...qTurn.toArray(), ...qRest.toArray() ] )
		] );

		const retargeted = retargetClip( rigifyClip, rigifyRoot, host.root );
		assert.deepEqual( retargeted.tracks.map( ( t ) => t.name ), [ 'spine.quaternion', 'upperArmL.quaternion' ] );

		const mixer = new AnimationMixer( host.root );
		mixer.clipAction( retargeted ).play();
		mixer.setTime( 0.5 );
		assertQuatEquivalent( host.bones.spine.quaternion, qTurn, 1e-4, 'Rigify spine retargeted rotation' );
		assertQuatEquivalent( host.bones.upperArmL.quaternion, qTurn, 1e-4, 'Rigify upperArmL retargeted rotation' );

		host.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 3. RigRetargeter — createHumanoidBoneMasks
// ---------------------------------------------------------------------------

describe( 'RigRetargeter: createHumanoidBoneMasks', () => {

	it( 'creates ready-to-use BoneMask layers cleanly isolating upperBody, lowerBody, arms, head, and spine', () => {

		const rig = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST' } );
		const masks = createHumanoidBoneMasks( rig.root );

		const maskNames = [ 'fullBody', 'upperBody', 'lowerBody', 'leftArm', 'rightArm', 'arms', 'head', 'spine' ];

		for ( const name of maskNames ) {

			assert.ok( masks[ name ] instanceof BoneMask, `masks.${ name } must be a BoneMask instance` );

		}

		// Full body covers all canonical bones
		for ( const key of CANONICAL_HUMANOID_BONES ) {

			assert.equal( masks.fullBody.getWeight( key ), 1, `fullBody missing ${ key }` );

		}

		// Upper body vs lower body clean separation
		assert.equal( masks.upperBody.getWeight( 'spine' ), 1 );
		assert.equal( masks.upperBody.getWeight( 'chest' ), 1 );
		assert.equal( masks.upperBody.getWeight( 'upperArmL' ), 1 );
		assert.equal( masks.upperBody.getWeight( 'handR' ), 1 );
		assert.equal( masks.upperBody.getWeight( 'head' ), 1 );
		assert.equal( masks.upperBody.getWeight( 'hips' ), 0 );
		assert.equal( masks.upperBody.getWeight( 'thighL' ), 0 );
		assert.equal( masks.upperBody.getWeight( 'footR' ), 0 );

		assert.equal( masks.lowerBody.getWeight( 'hips' ), 1 );
		assert.equal( masks.lowerBody.getWeight( 'thighL' ), 1 );
		assert.equal( masks.lowerBody.getWeight( 'shinL' ), 1 );
		assert.equal( masks.lowerBody.getWeight( 'footR' ), 1 );
		assert.equal( masks.lowerBody.getWeight( 'spine' ), 0 );
		assert.equal( masks.lowerBody.getWeight( 'upperArmL' ), 0 );
		assert.equal( masks.lowerBody.getWeight( 'head' ), 0 );

		// Arms isolation
		assert.equal( masks.leftArm.getWeight( 'upperArmL' ), 1 );
		assert.equal( masks.leftArm.getWeight( 'handL' ), 1 );
		assert.equal( masks.leftArm.getWeight( 'upperArmR' ), 0 );

		assert.equal( masks.rightArm.getWeight( 'upperArmR' ), 1 );
		assert.equal( masks.rightArm.getWeight( 'handR' ), 1 );
		assert.equal( masks.rightArm.getWeight( 'upperArmL' ), 0 );

		assert.equal( masks.arms.getWeight( 'upperArmL' ), 1 );
		assert.equal( masks.arms.getWeight( 'upperArmR' ), 1 );
		assert.equal( masks.arms.getWeight( 'spine' ), 0 );
		assert.equal( masks.arms.getWeight( 'thighL' ), 0 );

		// Head & spine masks
		assert.equal( masks.head.getWeight( 'neck' ), 1 );
		assert.equal( masks.head.getWeight( 'head' ), 1 );
		assert.equal( masks.head.getWeight( 'jaw' ), 1 );
		assert.equal( masks.head.getWeight( 'chest' ), 0 );

		assert.equal( masks.spine.getWeight( 'spine' ), 1 );
		assert.equal( masks.spine.getWeight( 'chest' ), 1 );
		assert.equal( masks.spine.getWeight( 'upperArmL' ), 0 );
		assert.equal( masks.spine.getWeight( 'hips' ), 0 );

		// Verify BoneMask.filterClip works directly with created masks
		const testClip = new AnimationClip( 'LayerTest', 1, [
			new QuaternionKeyframeTrack( 'hips.quaternion', [ 0, 1 ], [ 0, 0, 0, 1, 0, 0.2, 0, 0.98 ] ),
			new QuaternionKeyframeTrack( 'thighL.quaternion', [ 0, 1 ], [ 0, 0, 0, 1, 0.2, 0, 0, 0.98 ] ),
			new QuaternionKeyframeTrack( 'upperArmL.quaternion', [ 0, 1 ], [ 0, 0, 0, 1, 0, 0, 0.2, 0.98 ] ),
			new QuaternionKeyframeTrack( 'head.quaternion', [ 0, 1 ], [ 0, 0, 0, 1, 0.1, 0, 0, 0.995 ] )
		] );

		const upperClip = masks.upperBody.filterClip( testClip );
		assert.deepEqual( upperClip.tracks.map( ( t ) => t.name ), [ 'upperArmL.quaternion', 'head.quaternion' ] );

		const lowerClip = masks.lowerBody.filterClip( testClip );
		assert.deepEqual( lowerClip.tracks.map( ( t ) => t.name ), [ 'hips.quaternion', 'thighL.quaternion' ] );

		const armsClip = masks.arms.filterClip( testClip );
		assert.deepEqual( armsClip.tracks.map( ( t ) => t.name ), [ 'upperArmL.quaternion' ] );

		rig.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 4. AssetInspector — inspectAsset & formatInspectReport
// ---------------------------------------------------------------------------

describe( 'AssetInspector: inspectAsset & formatInspectReport', () => {

	it( 'exports frozen INSPECT_SEVERITY and passes clean studio assets', () => {

		assert.ok( Object.isFrozen( INSPECT_SEVERITY ) );
		assert.equal( INSPECT_SEVERITY.ERROR, 'error' );
		assert.equal( INSPECT_SEVERITY.WARN, 'warn' );
		assert.equal( INSPECT_SEVERITY.INFO, 'info' );

		const root = new Group();
		root.name = 'CleanProp';

		const geo = new BoxGeometry( 1, 2, 1 );
		const mat = new MeshStandardMaterial( { name: 'StudioClay', roughness: 0.55 } );
		const mesh = new Mesh( geo, mat );
		mesh.name = 'HeroBox';
		mesh.position.set( 0, 1, 0 );
		root.add( mesh );

		const light = new PointLight( 0xffffff, 5 );
		root.add( light );

		const report = inspectAsset( root );
		assert.equal( report.passed, true );
		assert.equal( report.issues.length, 0 );
		assert.equal( report.summary.meshes, 1 );
		assert.equal( report.summary.geometries, 1 );
		assert.equal( report.summary.triangles, 12 );
		assert.equal( report.summary.materials, 1 );
		assert.equal( report.summary.lights, 1 );
		assert.equal( report.summary.drawCalls, 1 );
		assertClose( report.size.y, 2.0, 1e-5 );
		assertClose( report.center.y, 1.0, 1e-5 );

		const formatted = formatInspectReport( report );
		assert.ok( formatted.includes( 'PASS' ) );
		assert.ok( formatted.includes( '12 tris' ) );
		assert.ok( formatted.includes( 'Issues    : none' ) );

		// Multi-material BoxGeometry emits 6 draw calls (1 per group), matching Three.js renderer
		const multiMatMesh = new Mesh( geo, [ mat, mat, mat, mat, mat, mat ] );
		const multiReport = inspectAsset( multiMatMesh );
		assert.equal( multiReport.summary.drawCalls, 6 );
		assert.equal( multiReport.summary.materials, 1 );

		// Real StylizedCharacterBuilder character passes pre-flight inspection cleanly
		const character = buildStylizedCharacter( { archetype: 'HERO_STYLIZED' } );
		const charReport = inspectAsset( character.root );
		assert.equal( charReport.passed, true );
		assert.ok( charReport.summary.bones >= 20 );
		assert.ok( charReport.summary.triangles > 1000 );
		character.dispose();

		geo.dispose();
		mat.dispose();

	} );

	it( 'detects ZERO_SCALE, NEGATIVE_SCALE, MISSING_NORMALS, MISSING_UVS, MIRROR_ROUGHNESS, OVERSIZED_TEXTURE, HIGH_TRIANGLE_COUNT, HIGH_DRAW_CALLS, and FAR_FROM_ORIGIN', () => {

		const root = new Group();
		root.name = 'BrokenImport';

		// 1. ZERO_SCALE node
		const zeroNode = new Group();
		zeroNode.name = 'CollapsedNode';
		zeroNode.scale.set( 1, 0, 1 );
		root.add( zeroNode );

		// 2. NEGATIVE_SCALE node
		const mirrorNode = new Group();
		mirrorNode.name = 'MirroredNode';
		mirrorNode.scale.set( - 1, 1, 1 );
		root.add( mirrorNode );

		// 3. MISSING_NORMALS + MISSING_UVS (non-indexed raw triangle soup)
		const rawGeo = new BufferGeometry();
		rawGeo.setAttribute( 'position', new BufferAttribute( new Float32Array( [
			0, 0, 0,
			1, 0, 0,
			0, 1, 0
		] ), 3 ) );

		// 4. MIRROR_ROUGHNESS + OVERSIZED_TEXTURE (8192x4096)
		const oversizedTex = new DataTexture( new Uint8Array( 4 ), 1, 1, RGBAFormat );
		oversizedTex.name = 'HugeAlbedo8K';
		oversizedTex.image = { width: 8192, height: 4096 };

		const mirrorMat = new MeshStandardMaterial( {
			name: 'ChromeFireflyMat',
			roughness: 0.01,
			map: oversizedTex
		} );

		const rawMesh = new Mesh( rawGeo, mirrorMat );
		rawMesh.name = 'RawNoNormalsMesh';
		root.add( rawMesh );

		// 5. High-poly mesh + InstancedMesh far from origin
		const sphereGeo = new SphereGeometry( 1, 48, 32 );
		const okMat = new MeshStandardMaterial( { name: 'PlasticMat', roughness: 0.4 } );
		const instanced = new InstancedMesh( sphereGeo, okMat, 4 );
		instanced.name = 'DenseInstancedCluster';
		const m = new Matrix4();

		for ( let i = 0; i < 4; i ++ ) {

			m.makeTranslation( 1200 + i * 2, 0, 0 );
			instanced.setMatrixAt( i, m );

		}

		root.add( instanced );

		const report = inspectAsset( root, {
			maxTriangles: 5000,
			maxDrawCalls: 1,
			maxTextureSize: 4096,
			minRoughness: 0.04,
			maxOriginDistance: 500
		} );

		assert.equal( report.passed, false );
		const codes = new Set( report.issues.map( ( i ) => i.code ) );
		const byCode = new Map( report.issues.map( ( i ) => [ i.code, i ] ) );

		assert.ok( codes.has( 'ZERO_SCALE' ), 'expected ZERO_SCALE' );
		assert.equal( byCode.get( 'ZERO_SCALE' ).severity, INSPECT_SEVERITY.ERROR );

		assert.ok( codes.has( 'NEGATIVE_SCALE' ), 'expected NEGATIVE_SCALE' );
		assert.equal( byCode.get( 'NEGATIVE_SCALE' ).severity, INSPECT_SEVERITY.WARN );

		assert.ok( codes.has( 'MISSING_NORMALS' ), 'expected MISSING_NORMALS' );
		assert.equal( byCode.get( 'MISSING_NORMALS' ).severity, INSPECT_SEVERITY.ERROR );

		assert.ok( codes.has( 'MISSING_UVS' ), 'expected MISSING_UVS' );
		assert.equal( byCode.get( 'MISSING_UVS' ).severity, INSPECT_SEVERITY.INFO );

		assert.ok( codes.has( 'MIRROR_ROUGHNESS' ), 'expected MIRROR_ROUGHNESS' );
		assert.equal( byCode.get( 'MIRROR_ROUGHNESS' ).severity, INSPECT_SEVERITY.WARN );

		assert.ok( codes.has( 'OVERSIZED_TEXTURE' ), 'expected OVERSIZED_TEXTURE' );
		assert.equal( byCode.get( 'OVERSIZED_TEXTURE' ).severity, INSPECT_SEVERITY.WARN );

		assert.ok( codes.has( 'HIGH_TRIANGLE_COUNT' ), 'expected HIGH_TRIANGLE_COUNT' );
		assert.equal( byCode.get( 'HIGH_TRIANGLE_COUNT' ).severity, INSPECT_SEVERITY.WARN );

		assert.ok( codes.has( 'HIGH_DRAW_CALLS' ), 'expected HIGH_DRAW_CALLS' );
		assert.equal( byCode.get( 'HIGH_DRAW_CALLS' ).severity, INSPECT_SEVERITY.WARN );

		assert.ok( codes.has( 'FAR_FROM_ORIGIN' ), 'expected FAR_FROM_ORIGIN' );
		assert.equal( byCode.get( 'FAR_FROM_ORIGIN' ).severity, INSPECT_SEVERITY.INFO );

		assert.equal( report.summary.instancedMeshes, 1 );
		assert.equal( report.summary.textures, 1 );
		assert.ok( report.summary.triangles > 5000 );

		const text = formatInspectReport( report );
		assert.ok( text.includes( 'FAIL' ) );
		assert.ok( text.includes( 'ZERO_SCALE' ) );
		assert.ok( text.includes( 'MISSING_NORMALS' ) );
		assert.ok( text.includes( 'MIRROR_ROUGHNESS' ) );
		assert.ok( text.includes( 'OVERSIZED_TEXTURE' ) );
		assert.ok( text.includes( 'HIGH_TRIANGLE_COUNT' ) );

		rawGeo.dispose();
		sphereGeo.dispose();
		mirrorMat.dispose();
		okMat.dispose();
		oversizedTex.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 5. AssetInspector — prepareAssetForStudio
// ---------------------------------------------------------------------------

describe( 'AssetInspector: prepareAssetForStudio', () => {

	it( 'fixes missing normals, clamps mirror roughness, grounds to y=0, normalizes height, bakes curvature, and binds lightChannel', () => {

		const root = new Group();
		root.name = 'ImportedHeroStatue';

		// Start with a box geometry missing its normal attribute, offset off-center and hovering in air
		const geo = new BoxGeometry( 1.2, 2.5, 0.8 );
		geo.deleteAttribute( 'normal' );

		const mat = new MeshStandardMaterial( {
			name: 'ShinyMetal',
			roughness: 0.005,
			metalness: 0.9
		} );

		const mesh = new Mesh( geo, mat );
		mesh.name = 'StatueMesh';
		mesh.castShadow = false;
		mesh.receiveShadow = false;
		mesh.position.set( 4.0, 3.25, - 2.5 ); // min.y = 2.0, max.y = 4.5, height = 2.5
		root.add( mesh );

		// Pre-flight inspection should fail due to MISSING_NORMALS and warn on MIRROR_ROUGHNESS
		const beforeReport = inspectAsset( root );
		assert.equal( beforeReport.passed, false );
		assert.ok( beforeReport.issues.some( ( i ) => i.code === 'MISSING_NORMALS' ) );
		assert.ok( beforeReport.issues.some( ( i ) => i.code === 'MIRROR_ROUGHNESS' ) );

		// Prepare asset for studio look-dev
		const prep = prepareAssetForStudio( root, {
			castShadow: true,
			receiveShadow: true,
			clampRoughness: 0.06,
			computeMissingNormals: true,
			computeCurvature: true,
			groundToFloor: true,
			centerXZ: true,
			targetHeight: 1.80,
			lightChannel: [ 2 ]
		} );

		assert.equal( prep.modifiedMeshes, 1 );
		assert.equal( prep.modifiedMaterials, 1 );
		assert.equal( prep.computedCurvatures, 1 );
		assertClose( prep.scaleFactor, 1.80 / 2.5, 1e-5 );
		assert.ok( prep.offsetApplied instanceof Vector3 );

		// 1. Shadows enabled
		assert.equal( mesh.castShadow, true );
		assert.equal( mesh.receiveShadow, true );

		// 2. Missing normals computed and unit-length
		const normalAttr = geo.getAttribute( 'normal' );
		assert.ok( normalAttr && normalAttr.count === geo.getAttribute( 'position' ).count );
		const nLen = Math.hypot( normalAttr.getX( 0 ), normalAttr.getY( 0 ), normalAttr.getZ( 0 ) );
		assertClose( nLen, 1.0, 1e-4, 'computed vertex normal unit length' );

		// 3. Mirror roughness clamped
		assertClose( mat.roughness, 0.06, 1e-6 );

		// 4. Curvature & cavity vertex attributes baked via CurvatureMask.computeCurvatureAttribute
		const curvAttr = geo.getAttribute( 'aCurvature' );
		const cavAttr = geo.getAttribute( 'aCavity' );
		assert.ok( curvAttr && curvAttr.count === geo.getAttribute( 'position' ).count );
		assert.ok( cavAttr && cavAttr.count === geo.getAttribute( 'position' ).count );

		for ( let i = 0; i < curvAttr.count; i ++ ) {

			const v = curvAttr.getX( i );
			assert.ok( Number.isFinite( v ) && v >= 0 && v <= 1, `aCurvature[${ i }] out of [0,1]: ${ v }` );

		}

		// 5. Normalized height = 1.80m, grounded to y = 0, centered at XZ = (0, 0)
		root.updateMatrixWorld( true );
		const finalBounds = new Box3().setFromObject( root );
		const finalSize = new Vector3();
		const finalCenter = new Vector3();
		finalBounds.getSize( finalSize );
		finalBounds.getCenter( finalCenter );

		assertClose( finalSize.y, 1.80, 1e-4, 'targetHeight normalized' );
		assertClose( finalBounds.min.y, 0.0, 1e-4, 'grounded to y=0' );
		assertClose( finalCenter.x, 0.0, 1e-4, 'centered X' );
		assertClose( finalCenter.z, 0.0, 1e-4, 'centered Z' );

		// 6. Light channel bound via LightLinking.setLightChannels
		assert.equal( mesh.userData.lightChannels, channelsToMask( [ 2 ] ) );
		const keyLightCh2 = new PointLight();
		setLightChannels( keyLightCh2, [ 2 ] );
		const bgLightCh0 = new PointLight();
		setLightChannels( bgLightCh0, [ 0 ] );
		assert.equal( matchesLightChannel( mesh, keyLightCh2 ), true );
		assert.equal( matchesLightChannel( mesh, bgLightCh0 ), false );

		// 7. Post-prep inspection now passes cleanly with zero errors/warnings
		const afterReport = inspectAsset( root );
		assert.equal( afterReport.passed, true );
		assert.equal( afterReport.issues.length, 0 );

		geo.dispose();
		mat.dispose();

	} );

} );
