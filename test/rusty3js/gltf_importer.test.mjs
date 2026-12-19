import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	AnimationClip,
	AnimationMixer,
	Bone,
	Box3,
	BoxGeometry,
	Color,
	DataTexture,
	Euler,
	Group,
	Mesh,
	MeshBasicMaterial,
	MeshPhysicalMaterial,
	MeshStandardMaterial,
	PerspectiveCamera,
	Quaternion,
	QuaternionKeyframeTrack,
	SphereGeometry,
	Vector3,
	VectorKeyframeTrack
} from 'three';

import {
	STUDIO_IMPORT_PROFILES,
	normalizeAssetScaleAndGround,
	sanitizeStudioMaterials,
	prepareStudioGLTF
} from '../../examples/jsm/scene/GLTFStudioImporter.js';

import { ARKIT_BLENDSHAPES, FacialRig } from '../../examples/jsm/animation/FacialRig.js';
import { buildStylizedCharacter } from '../../examples/jsm/animation/StylizedCharacterBuilder.js';

function assertClose( actual, expected, eps = 1e-5, msg = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ msg ? msg + ': ' : '' }expected ${ expected } (±${ eps }), got ${ actual }`
	);

}

function createBone( name, parent, x = 0, y = 0, z = 0 ) {

	const bone = new Bone();
	bone.name = name;
	bone.position.set( x, y, z );

	if ( parent ) parent.add( bone );

	return bone;

}

/**
 * Builds a synthetic Mixamo glTF-like `{ scene, animations, cameras, asset }` character
 * standing 3.5m tall (2x standard height), positioned far off origin, with an optional
 * ARKit 52-blendshape head mesh, rough/mirror materials, and missing normals on one mesh.
 */
function buildSyntheticMixamoGLTF( options = {} ) {

	const includeMorphs = options.includeMorphs !== undefined ? options.includeMorphs : true;
	const removeNormalsOnTorso = options.removeNormalsOnTorso !== undefined ? options.removeNormalsOnTorso : true;
	const height = options.height !== undefined ? options.height : 3.5;
	const scaleRatio = height / 1.75;

	const scene = new Group();
	scene.name = 'MixamoHeroScene';

	// Mixamo-named humanoid skeleton
	const hips = createBone( 'mixamorig:Hips', scene, 0, 0.94 * scaleRatio, 0 );
	const spine = createBone( 'mixamorig:Spine', hips, 0, 0.12 * scaleRatio, 0 );
	const spine1 = createBone( 'mixamorig:Spine1', spine, 0, 0.14 * scaleRatio, 0 );
	const spine2 = createBone( 'mixamorig:Spine2', spine1, 0, 0.15 * scaleRatio, 0 );
	const neck = createBone( 'mixamorig:Neck', spine2, 0, 0.14 * scaleRatio, 0 );
	createBone( 'mixamorig:Head', neck, 0, 0.10 * scaleRatio, 0 );

	const shoulderL = createBone( 'mixamorig:LeftShoulder', spine2, 0.06 * scaleRatio, 0.08 * scaleRatio, 0 );
	const armL = createBone( 'mixamorig:LeftArm', shoulderL, 0.12 * scaleRatio, 0, 0 );
	const foreArmL = createBone( 'mixamorig:LeftForeArm', armL, 0.26 * scaleRatio, 0, 0 );
	createBone( 'mixamorig:LeftHand', foreArmL, 0.24 * scaleRatio, 0, 0 );

	const shoulderR = createBone( 'mixamorig:RightShoulder', spine2, - 0.06 * scaleRatio, 0.08 * scaleRatio, 0 );
	const armR = createBone( 'mixamorig:RightArm', shoulderR, - 0.12 * scaleRatio, 0, 0 );
	const foreArmR = createBone( 'mixamorig:RightForeArm', armR, - 0.26 * scaleRatio, 0, 0 );
	createBone( 'mixamorig:RightHand', foreArmR, - 0.24 * scaleRatio, 0, 0 );

	const upLegL = createBone( 'mixamorig:LeftUpLeg', hips, 0.10 * scaleRatio, - 0.04 * scaleRatio, 0 );
	const legL = createBone( 'mixamorig:LeftLeg', upLegL, 0, - 0.44 * scaleRatio, 0 );
	createBone( 'mixamorig:LeftFoot', legL, 0, - 0.42 * scaleRatio, 0 );

	const upLegR = createBone( 'mixamorig:RightUpLeg', hips, - 0.10 * scaleRatio, - 0.04 * scaleRatio, 0 );
	const legR = createBone( 'mixamorig:RightLeg', upLegR, 0, - 0.44 * scaleRatio, 0 );
	createBone( 'mixamorig:RightFoot', legR, 0, - 0.42 * scaleRatio, 0 );

	// Character visual meshes spanning exact [0, height] in local Y
	const albedoTex = new DataTexture( new Uint8Array( [ 220, 180, 150, 255 ] ), 1, 1 );
	albedoTex.name = 'SkinAlbedo';

	// Torso / outfit spanning y = [0, height * 0.80]
	const torsoHeight = height * 0.80;
	const torsoGeo = new BoxGeometry( 0.48 * scaleRatio, torsoHeight, 0.28 * scaleRatio );

	if ( removeNormalsOnTorso ) {

		torsoGeo.deleteAttribute( 'normal' );

	}

	const fabricMat = new MeshStandardMaterial( {
		name: 'Jacket_Fabric_Mat',
		color: 0x335588,
		roughness: 0.01
	} );
	const torsoMesh = new Mesh( torsoGeo, fabricMat );
	torsoMesh.name = 'Hero_Jacket';
	torsoMesh.position.set( 0, torsoHeight * 0.5, 0 );
	torsoMesh.castShadow = false;
	torsoMesh.receiveShadow = false;
	scene.add( torsoMesh );

	// Head mesh spanning top of character up to exact local y = height
	const headHeight = height * 0.20;
	const headGeo = new BoxGeometry( 0.22 * scaleRatio, headHeight, 0.24 * scaleRatio );
	const skinMat = new MeshStandardMaterial( {
		name: 'Face_Skin_Mat',
		color: 0xf1c2a0,
		roughness: 0.02,
		map: albedoTex
	} );
	const headMesh = new Mesh( headGeo, skinMat );
	headMesh.name = 'Wolf3D_Head';
	headMesh.position.set( 0, torsoHeight + headHeight * 0.5, 0 );

	if ( includeMorphs ) {

		headMesh.morphTargetDictionary = {};
		headMesh.morphTargetInfluences = new Array( ARKIT_BLENDSHAPES.length ).fill( 0 );

		for ( let i = 0; i < ARKIT_BLENDSHAPES.length; i ++ ) {

			headMesh.morphTargetDictionary[ ARKIT_BLENDSHAPES[ i ] ] = i;

		}

	}

	scene.add( headMesh );

	// Hair cap mesh (does not exceed head max Y)
	const hairGeo = new SphereGeometry( 0.08 * scaleRatio, 8, 6 );
	const hairMat = new MeshStandardMaterial( {
		name: 'Character_Hair_Mat',
		color: 0x221a14,
		roughness: 0.45
	} );
	const hairMesh = new Mesh( hairGeo, hairMat );
	hairMesh.name = 'Hero_Hair';
	hairMesh.position.set( 0, torsoHeight + headHeight * 0.5, - 0.04 * scaleRatio );
	scene.add( hairMesh );

	// Eyeglasses mesh (glass exemption — roughness 0.01 must be preserved!)
	const glassesGeo = new BoxGeometry( 0.18 * scaleRatio, 0.04 * scaleRatio, 0.02 * scaleRatio );
	const glassesMat = new MeshStandardMaterial( {
		name: 'Eyeglass_Glass_Mat',
		color: 0xddeeff,
		roughness: 0.01,
		metalness: 0.1
	} );
	const glassesMesh = new Mesh( glassesGeo, glassesMat );
	glassesMesh.name = 'Hero_Glasses';
	glassesMesh.position.set( 0, torsoHeight + headHeight * 0.55, 0.12 * scaleRatio );
	scene.add( glassesMesh );

	// Offset far from origin and elevated above floor
	scene.position.set( 620, 4.25, - 410 );
	scene.updateMatrixWorld( true );

	const idleClip = new AnimationClip( 'IdleBase', 1.0, [
		new QuaternionKeyframeTrack(
			'mixamorig:Spine.quaternion',
			[ 0, 0.5, 1.0 ],
			[ 0, 0, 0, 1, 0, 0.05, 0, 0.99875, 0, 0, 0, 1 ]
		)
	] );

	return {
		gltf: {
			scene,
			scenes: [ scene ],
			animations: [ idleClip ],
			cameras: [ new PerspectiveCamera( 45, 16 / 9, 0.1, 100 ) ],
			asset: { version: '2.0', generator: 'SyntheticMixamoGLTF' }
		},
		headMesh,
		torsoMesh,
		hairMesh,
		glassesMesh,
		albedoTex,
		skinMat,
		fabricMat,
		glassesMat
	};

}

/**
 * Builds a synthetic Blender Rigify source skeleton + wave animation clip for retargeting tests.
 */
function buildSyntheticRigifySource() {

	const root = new Group();
	root.name = 'RigifySource';

	const hips = createBone( 'DEF-spine', root, 0, 0.95, 0 );
	const spine1 = createBone( 'DEF-spine.001', hips, 0, 0.12, 0 );
	const spine3 = createBone( 'DEF-spine.003', spine1, 0, 0.24, 0 );
	const neck = createBone( 'DEF-spine.004', spine3, 0, 0.14, 0 );
	createBone( 'DEF-spine.006', neck, 0, 0.10, 0 );

	const shL = createBone( 'DEF-shoulder.L', spine3, 0.06, 0.08, 0 );
	const uArmL = createBone( 'DEF-upper_arm.L', shL, 0.12, 0, 0 );
	const fArmL = createBone( 'DEF-forearm.L', uArmL, 0.26, 0, 0 );
	createBone( 'DEF-hand.L', fArmL, 0.24, 0, 0 );

	const shR = createBone( 'DEF-shoulder.R', spine3, - 0.06, 0.08, 0 );
	const uArmR = createBone( 'DEF-upper_arm.R', shR, - 0.12, 0, 0 );
	const fArmR = createBone( 'DEF-forearm.R', uArmR, - 0.26, 0, 0 );
	createBone( 'DEF-hand.R', fArmR, - 0.24, 0, 0 );

	const thighL = createBone( 'DEF-thigh.L', hips, 0.10, - 0.04, 0 );
	const shinL = createBone( 'DEF-shin.L', thighL, 0, - 0.44, 0 );
	createBone( 'DEF-foot.L', shinL, 0, - 0.42, 0 );

	const thighR = createBone( 'DEF-thigh.R', hips, - 0.10, - 0.04, 0 );
	const shinR = createBone( 'DEF-shin.R', thighR, 0, - 0.44, 0 );
	createBone( 'DEF-foot.R', shinR, 0, - 0.42, 0 );

	root.updateWorldMatrix( true, true );

	const qIdent = new Quaternion();
	const qArmRaised = new Quaternion().setFromEuler( new Euler( 0, 0, Math.PI / 3, 'XYZ' ) );

	const clip = new AnimationClip( 'RigifyWave', 1.0, [
		new QuaternionKeyframeTrack(
			'DEF-upper_arm.L.quaternion',
			[ 0, 0.5, 1.0 ],
			[
				qIdent.x, qIdent.y, qIdent.z, qIdent.w,
				qArmRaised.x, qArmRaised.y, qArmRaised.z, qArmRaised.w,
				qIdent.x, qIdent.y, qIdent.z, qIdent.w
			]
		),
		new VectorKeyframeTrack(
			'DEF-spine.position',
			[ 0, 0.5, 1.0 ],
			[ 0, 0.95, 0, 0, 1.05, 0, 0, 0.95, 0 ]
		)
	] );

	return { root, clip };

}

/**
 * Builds an off-origin giant prop with mirror-like roughness `0.01` and no skeleton.
 */
function buildOffOriginGiantProp() {

	const root = new Group();
	root.name = 'GiantPropScene';

	const crateGeo = new BoxGeometry( 4.0, 6.0, 3.0 );
	const crateMat = new MeshStandardMaterial( {
		name: 'OakWood_Mat',
		color: 0x8b5a2b,
		roughness: 0.01
	} );
	const crateMesh = new Mesh( crateGeo, crateMat );
	crateMesh.name = 'Giant_Wooden_Crate';
	crateMesh.position.set( 0, 3.0, 0 );
	crateMesh.castShadow = false;
	crateMesh.receiveShadow = false;
	root.add( crateMesh );

	root.position.set( - 750, 18.5, 640 );
	root.updateMatrixWorld( true );

	return { root, crateMesh, crateMat };

}

// ---------------------------------------------------------------------------
// 1. STUDIO_IMPORT_PROFILES
// ---------------------------------------------------------------------------

describe( 'GLTFStudioImporter — STUDIO_IMPORT_PROFILES', () => {

	it( 'exports deeply frozen calibration profiles with exact studio defaults', () => {

		assert.strictEqual( Object.isFrozen( STUDIO_IMPORT_PROFILES ), true );
		assert.deepStrictEqual(
			Object.keys( STUDIO_IMPORT_PROFILES ),
			[ 'CHARACTER_HERO', 'PROP_STUDIO', 'ENVIRONMENT_SET', 'PRODUCT_PACKSHOT' ]
		);

		for ( const key of Object.keys( STUDIO_IMPORT_PROFILES ) ) {

			assert.strictEqual( Object.isFrozen( STUDIO_IMPORT_PROFILES[ key ] ), true, `${ key } must be frozen` );
			assert.throws( () => {

				STUDIO_IMPORT_PROFILES[ key ].minRoughness = 0.99;

			}, TypeError );

		}

		assert.throws( () => {

			STUDIO_IMPORT_PROFILES.EXTRA = {};

		}, TypeError );

		assert.deepStrictEqual( STUDIO_IMPORT_PROFILES.CHARACTER_HERO, {
			targetHeight: 1.75,
			groundToY: 0,
			centerXZ: true,
			minRoughness: 0.14,
			enableCurvature: true,
			detectRig: true,
			buildFacialRig: true,
			castShadow: true,
			receiveShadow: true
		} );

		assert.deepStrictEqual( STUDIO_IMPORT_PROFILES.PROP_STUDIO, {
			targetHeight: null,
			groundToY: 0,
			centerXZ: true,
			minRoughness: 0.12,
			enableCurvature: true,
			detectRig: false,
			buildFacialRig: false,
			castShadow: true,
			receiveShadow: true
		} );

		assert.deepStrictEqual( STUDIO_IMPORT_PROFILES.ENVIRONMENT_SET, {
			targetHeight: null,
			groundToY: 0,
			centerXZ: false,
			minRoughness: 0.18,
			enableCurvature: false,
			detectRig: false,
			buildFacialRig: false,
			castShadow: true,
			receiveShadow: true
		} );

		assert.deepStrictEqual( STUDIO_IMPORT_PROFILES.PRODUCT_PACKSHOT, {
			targetHeight: 0.50,
			groundToY: 0,
			centerXZ: true,
			minRoughness: 0.06,
			enableCurvature: true,
			detectRig: false,
			buildFacialRig: false,
			castShadow: true,
			receiveShadow: true
		} );

	} );

} );

// ---------------------------------------------------------------------------
// 2. normalizeAssetScaleAndGround
// ---------------------------------------------------------------------------

describe( 'GLTFStudioImporter — normalizeAssetScaleAndGround()', () => {

	it( 'scales a 3.5m off-origin character to exact 1.75m, grounds min.y === 0, and centers XZ', () => {

		const { gltf } = buildSyntheticMixamoGLTF( { height: 3.5 } );
		const result = normalizeAssetScaleAndGround( gltf.scene, {
			targetHeight: 1.75,
			groundToY: 0,
			centerXZ: true
		} );

		assertClose( result.scaleFactor, 0.5, 1e-6, 'scaleFactor' );
		assertClose( result.originalBounds.max.y - result.originalBounds.min.y, 3.5, 1e-5, 'originalHeight' );
		assertClose( result.height, 1.75, 1e-5, 'final height' );
		assertClose( result.finalBounds.min.y, 0, 1e-5, 'grounded min.y' );
		assertClose( result.finalBounds.max.y, 1.75, 1e-5, 'grounded max.y' );

		const finalCenter = result.finalBounds.getCenter( new Vector3() );
		assertClose( finalCenter.x, 0, 1e-5, 'centered X' );
		assertClose( finalCenter.z, 0, 1e-5, 'centered Z' );

		// Verify fresh Box3 matches reported finalBounds
		gltf.scene.updateMatrixWorld( true );
		const verifyBox = new Box3().setFromObject( gltf.scene );
		assertClose( verifyBox.min.y, 0, 1e-5, 'verified Box3.min.y' );
		assertClose( verifyBox.max.y - verifyBox.min.y, 1.75, 1e-5, 'verified Box3 height' );

	} );

	it( 'supports custom groundToY, centerXZ: false, and transformed parent hierarchies', () => {

		const parent = new Group();
		parent.position.set( 10, - 3, 5 );
		parent.scale.setScalar( 2 );

		const child = new Group();
		const box = new Mesh( new BoxGeometry( 1, 2, 1 ), new MeshStandardMaterial() );
		box.position.set( 4, 5, - 6 );
		child.add( box );
		parent.add( child );
		parent.updateMatrixWorld( true );

		// World height before scaling is 2 * 2 = 4m
		const res = normalizeAssetScaleAndGround( child, {
			targetHeight: 1.0,
			groundToY: 2.5,
			centerXZ: false
		} );

		assertClose( res.scaleFactor, 0.25, 1e-5, 'scaleFactor in scaled parent' );
		assertClose( res.height, 1.0, 1e-5, 'normalized height in scaled parent' );
		assertClose( res.finalBounds.min.y, 2.5, 1e-5, 'custom groundToY' );

		const finalCenter = res.finalBounds.getCenter( new Vector3() );
		assert.ok( Math.abs( finalCenter.x ) > 1.0, 'centerXZ: false must preserve non-zero X' );
		assert.ok( Math.abs( finalCenter.z ) > 1.0, 'centerXZ: false must preserve non-zero Z' );

	} );

	it( 'handles empty groups safely and throws TypeError on invalid input', () => {

		const empty = new Group();
		const res = normalizeAssetScaleAndGround( empty, { targetHeight: 1.75 } );

		assert.strictEqual( res.scaleFactor, 1 );
		assert.strictEqual( res.height, 0 );
		assert.strictEqual( res.originalBounds.isEmpty(), true );
		assert.strictEqual( res.finalBounds.isEmpty(), true );

		assert.throws( () => normalizeAssetScaleAndGround( null ), TypeError );
		assert.throws( () => normalizeAssetScaleAndGround( {} ), TypeError );

	} );

} );

// ---------------------------------------------------------------------------
// 3. sanitizeStudioMaterials
// ---------------------------------------------------------------------------

describe( 'GLTFStudioImporter — sanitizeStudioMaterials()', () => {

	it( 'clamps mirror roughness < minRoughness, skips glass/mirror/chrome, calibrates envMapIntensity, and assigns roles', () => {

		const root = new Group();

		const skinMat = new MeshStandardMaterial( { name: 'Hero_Skin', roughness: 0.01 } );
		skinMat.envMapIntensity = undefined;
		const skinMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), skinMat );
		skinMesh.name = 'Head_Skin';
		skinMesh.castShadow = false;
		skinMesh.receiveShadow = false;

		const metalMat = new MeshStandardMaterial( { name: 'BrushedSteel', roughness: 0.02, metalness: 0.9 } );
		const metalMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), metalMat );
		metalMesh.name = 'Armor_Plate';

		const woodMat = new MeshStandardMaterial( { name: 'OakPlank', roughness: 0.55 } );
		const woodMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), woodMat );
		woodMesh.name = 'Desk_Top';

		const fabricMat = new MeshStandardMaterial( { name: 'WoolCoat', roughness: 0.03 } );
		const fabricMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), fabricMat );
		fabricMesh.name = 'Hero_Jacket';

		const hairMat = new MeshStandardMaterial( { name: 'Hair_Strands', roughness: 0.4 } );
		const hairMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), hairMat );
		hairMesh.name = 'Character_Hair';

		const emissiveMat = new MeshStandardMaterial( {
			name: 'NeonSign',
			roughness: 0.2,
			emissive: new Color( 0x00ffff ),
			emissiveIntensity: 2.0
		} );
		const emissiveMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), emissiveMat );
		emissiveMesh.name = 'Sign_Panel';

		const concreteMat = new MeshStandardMaterial( { name: 'Concrete_Raw', roughness: 0.85 } );
		const concreteMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), concreteMat );
		concreteMesh.name = 'Pillar_Base';

		// Exempt reflective surfaces: glass, mirror, chrome, and physical transmission glass
		const glassMat = new MeshStandardMaterial( { name: 'WindowGlass', roughness: 0.01 } );
		const glassMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), glassMat );
		glassMesh.name = 'Front_Window';

		const mirrorMat = new MeshStandardMaterial( { name: 'Mat_Unnamed', roughness: 0.005, metalness: 1.0 } );
		const mirrorMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), mirrorMat );
		mirrorMesh.name = 'VanityMirror';

		const chromeMat = new MeshStandardMaterial( { name: 'ChromeTrim', roughness: 0.01, metalness: 1.0 } );
		const chromeMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), chromeMat );
		chromeMesh.name = 'Bumper_Trim';

		const transmissiveMat = new MeshPhysicalMaterial( { name: 'CrystalOrb', roughness: 0.01, transmission: 0.95 } );
		const transmissiveMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), transmissiveMat );
		transmissiveMesh.name = 'Orb_01';

		// Existing role must NOT be overwritten
		const pretaggedMat = new MeshStandardMaterial( { name: 'Oak_Ignore', roughness: 0.5 } );
		const pretaggedMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), pretaggedMat );
		pretaggedMesh.name = 'Custom_Hero_Prop';
		pretaggedMesh.userData.role = 'custom_preserved';

		// Non-PBR BasicMaterial should not crash or gain spurious properties
		const basicMat = new MeshBasicMaterial( { color: 0xffffff } );
		const basicMesh = new Mesh( new BoxGeometry( 1, 1, 1 ), basicMat );
		basicMesh.name = 'Generic_Card';

		root.add(
			skinMesh,
			metalMesh,
			woodMesh,
			fabricMesh,
			hairMesh,
			emissiveMesh,
			concreteMesh,
			glassMesh,
			mirrorMesh,
			chromeMesh,
			transmissiveMesh,
			pretaggedMesh,
			basicMesh
		);

		const report = sanitizeStudioMaterials( root, { minRoughness: 0.14 } );

		assert.strictEqual( report.meshCount, 13 );
		assert.strictEqual( report.materialCount, 13 );
		// Clamped: skinMat (0.01), metalMat (0.02), fabricMat (0.03) => 3 materials clamped
		assert.strictEqual( report.roughnessClampedCount, 3 );

		assertClose( skinMat.roughness, 0.14, 1e-6, 'skin clamped' );
		assertClose( metalMat.roughness, 0.14, 1e-6, 'metal clamped' );
		assertClose( fabricMat.roughness, 0.14, 1e-6, 'fabric clamped' );
		assertClose( woodMat.roughness, 0.55, 1e-6, 'wood untouched' );

		// Exempt glass / mirror / chrome / transmission preserved
		assertClose( glassMat.roughness, 0.01, 1e-6, 'glass roughness preserved' );
		assertClose( mirrorMat.roughness, 0.005, 1e-6, 'mirror roughness preserved' );
		assertClose( chromeMat.roughness, 0.01, 1e-6, 'chrome roughness preserved' );
		assertClose( transmissiveMat.roughness, 0.01, 1e-6, 'transmissive crystal preserved' );

		// envMapIntensity calibrated to 1.0 when missing
		assert.strictEqual( skinMat.envMapIntensity, 1.0 );
		assert.strictEqual( 'envMapIntensity' in basicMat, false );

		// Shadows applied
		assert.strictEqual( skinMesh.castShadow, true );
		assert.strictEqual( skinMesh.receiveShadow, true );

		// Canonical userData.role assignments
		assert.strictEqual( skinMesh.userData.role, 'skin' );
		assert.strictEqual( metalMesh.userData.role, 'metal' );
		assert.strictEqual( woodMesh.userData.role, 'wood' );
		assert.strictEqual( fabricMesh.userData.role, 'fabric' );
		assert.strictEqual( hairMesh.userData.role, 'hair' );
		assert.strictEqual( emissiveMesh.userData.role, 'emissive' );
		assert.strictEqual( concreteMesh.userData.role, 'concrete' );
		assert.strictEqual( glassMesh.userData.role, 'glass' );
		assert.strictEqual( mirrorMesh.userData.role, 'glass' );
		assert.strictEqual( chromeMesh.userData.role, 'metal' );
		assert.strictEqual( transmissiveMesh.userData.role, 'glass' );
		assert.strictEqual( pretaggedMesh.userData.role, 'custom_preserved' );
		assert.strictEqual( basicMesh.userData.role, undefined );

		assert.strictEqual( report.rolesAssigned.skin, 1 );
		assert.strictEqual( report.rolesAssigned.metal, 2 );
		assert.strictEqual( report.rolesAssigned.wood, 1 );
		assert.strictEqual( report.rolesAssigned.fabric, 1 );
		assert.strictEqual( report.rolesAssigned.hair, 1 );
		assert.strictEqual( report.rolesAssigned.emissive, 1 );
		assert.strictEqual( report.rolesAssigned.concrete, 1 );
		assert.strictEqual( report.rolesAssigned.glass, 3 );

	} );

	it( 'deduplicates shared materials, handles material arrays, and respects explicit envMapIntensity & assignRoles: false', () => {

		const root = new Group();
		const sharedMat = new MeshStandardMaterial( { name: 'Wood_Shared', roughness: 0.02 } );
		const secondMat = new MeshStandardMaterial( { name: 'Steel_Secondary', roughness: 0.05 } );

		const meshA = new Mesh( new BoxGeometry( 1, 1, 1 ), sharedMat );
		meshA.name = 'Chair_Leg_A';
		const meshB = new Mesh( new BoxGeometry( 1, 1, 1 ), [ sharedMat, secondMat ] );
		meshB.name = 'Chair_Frame';
		root.add( meshA, meshB );

		const report = sanitizeStudioMaterials( root, {
			minRoughness: 0.15,
			envMapIntensity: 0.75,
			castShadow: null,
			receiveShadow: false,
			assignRoles: false
		} );

		assert.strictEqual( report.meshCount, 2 );
		assert.strictEqual( report.materialCount, 2 );
		assert.strictEqual( report.roughnessClampedCount, 2 );
		assert.deepStrictEqual( report.rolesAssigned, {} );
		assertClose( sharedMat.roughness, 0.15, 1e-6 );
		assertClose( secondMat.roughness, 0.15, 1e-6 );
		assert.strictEqual( sharedMat.envMapIntensity, 0.75 );
		assert.strictEqual( secondMat.envMapIntensity, 0.75 );
		assert.strictEqual( meshA.userData.role, undefined );
		assert.strictEqual( meshA.receiveShadow, false );

	} );

} );

// ---------------------------------------------------------------------------
// 4. prepareStudioGLTF
// ---------------------------------------------------------------------------

describe( 'GLTFStudioImporter — prepareStudioGLTF()', () => {

	it( 'auto-upgrades Mixamo glTF with profile: AUTO to CHARACTER_HERO, detects rig/masks/FacialRig, reduces audit issues, and disposes cleanly', () => {

		const {
			gltf,
			headMesh,
			torsoMesh,
			glassesMesh,
			albedoTex,
			skinMat,
			fabricMat,
			glassesMat
		} = buildSyntheticMixamoGLTF( { height: 3.5, includeMorphs: true, removeNormalsOnTorso: true } );

		const prepared = prepareStudioGLTF( gltf, { profile: 'AUTO' } );

		// Auto-upgraded to CHARACTER_HERO
		assert.strictEqual( prepared.root, gltf.scene );
		assert.strictEqual( prepared.profile, 'CHARACTER_HERO' );
		assert.strictEqual( prepared.root.userData.studioProfile, 'CHARACTER_HERO' );

		// Normalized scale & grounded
		assertClose( prepared.bounds.scaleFactor, 0.5, 1e-5, 'hero scaleFactor' );
		assertClose( prepared.bounds.height, 1.75, 1e-5, 'hero height' );
		assertClose( prepared.bounds.finalBounds.min.y, 0, 1e-5, 'hero min.y' );
		const center = prepared.bounds.finalBounds.getCenter( new Vector3() );
		assertClose( center.x, 0, 1e-5, 'hero center.x' );
		assertClose( center.z, 0, 1e-5, 'hero center.z' );

		// Rig detection & layered BoneMasks
		assert.ok( prepared.rigMap !== null );
		assert.strictEqual( prepared.rigMap.detectedRig, 'mixamo' );
		assert.ok( prepared.rigMap.coverage >= 0.45, `expected coverage >= 0.45, got ${ prepared.rigMap.coverage }` );

		assert.ok( prepared.masks !== null );
		for ( const maskKey of [ 'fullBody', 'upperBody', 'lowerBody', 'leftArm', 'rightArm', 'arms', 'head', 'spine' ] ) {

			assert.ok( prepared.masks[ maskKey ], `missing mask "${ maskKey }"` );

		}

		assert.strictEqual( prepared.masks.upperBody.getWeight( 'mixamorig:Spine' ), 1 );
		assert.strictEqual( prepared.masks.upperBody.getWeight( 'mixamorig:Hips' ), 0 );
		assert.strictEqual( prepared.masks.head.getWeight( 'mixamorig:Head' ), 1 );
		assert.strictEqual( prepared.masks.arms.getWeight( 'mixamorig:LeftArm' ), 1 );
		assert.strictEqual( prepared.masks.arms.getWeight( 'mixamorig:RightArm' ), 1 );

		// FacialRig bound to ARKit morph targets and functional
		assert.ok( prepared.facialRig instanceof FacialRig );
		assert.strictEqual( prepared.facialRig.mode, 'arkit' );
		assert.strictEqual( prepared.facialRig.morphMeshes.length, 1 );

		prepared.facialRig.setEmotion( 'happy', 1.0 );
		prepared.facialRig.evaluate( 0.5, { saccades: false, headMicroMotion: false } );
		const smileIdx = headMesh.morphTargetDictionary.mouthSmileLeft;
		assert.ok( headMesh.morphTargetInfluences[ smileIdx ] > 0.7, 'FacialRig happy emotion should drive mouthSmileLeft' );

		// Materials & curvature & normals
		assertClose( skinMat.roughness, 0.14, 1e-6, 'skin clamped to CHARACTER_HERO minRoughness' );
		assertClose( fabricMat.roughness, 0.14, 1e-6, 'fabric clamped to CHARACTER_HERO minRoughness' );
		assertClose( glassesMat.roughness, 0.01, 1e-6, 'glasses preserved at mirror roughness' );
		assert.strictEqual( headMesh.userData.role, 'skin' );
		assert.strictEqual( torsoMesh.userData.role, 'fabric' );
		assert.strictEqual( glassesMesh.userData.role, 'glass' );
		assert.ok( torsoMesh.geometry.getAttribute( 'normal' ), 'missing torso normals must be computed' );
		assert.ok( torsoMesh.geometry.getAttribute( 'aCurvature' ), 'CHARACTER_HERO should bake aCurvature' );
		assert.ok( torsoMesh.geometry.getAttribute( 'aCavity' ), 'CHARACTER_HERO should bake aCavity' );

		// Bundled glTF animations preserved
		assert.strictEqual( prepared.animations.length, 1 );
		assert.strictEqual( prepared.animations[ 0 ].name, 'IdleBase' );

		// Audit reduction: missing normals (ERROR), non-glass mirror roughness (WARN), far from origin (INFO)
		assert.ok( prepared.auditBefore.summary.errors >= 1, 'pre-audit should flag MISSING_NORMALS error' );
		assert.strictEqual( prepared.auditAfter.summary.errors, 0, 'post-audit should have 0 errors' );
		assert.strictEqual( prepared.auditAfter.passed, true );
		assert.ok(
			prepared.auditAfter.summary.warnings < prepared.auditBefore.summary.warnings,
			`expected warnings to decrease (${ prepared.auditBefore.summary.warnings } -> ${ prepared.auditAfter.summary.warnings })`
		);
		assert.ok(
			prepared.auditAfter.issues.length < prepared.auditBefore.issues.length,
			'total audit issues should decrease after studio preparation'
		);

		// Clean, idempotent dispose()
		let texDisposeCount = 0;
		let matDisposeCount = 0;
		let geoDisposeCount = 0;

		const origTexDispose = albedoTex.dispose.bind( albedoTex );
		albedoTex.dispose = () => {

			texDisposeCount ++;
			origTexDispose();

		};

		const origMatDispose = skinMat.dispose.bind( skinMat );
		skinMat.dispose = () => {

			matDisposeCount ++;
			origMatDispose();

		};

		const origGeoDispose = headMesh.geometry.dispose.bind( headMesh.geometry );
		headMesh.geometry.dispose = () => {

			geoDisposeCount ++;
			origGeoDispose();

		};

		prepared.dispose();
		assert.strictEqual( headMesh.morphTargetInfluences[ smileIdx ], 0, 'dispose must reset FacialRig morphs' );
		assert.strictEqual( texDisposeCount, 1 );
		assert.strictEqual( matDisposeCount, 1 );
		assert.strictEqual( geoDisposeCount, 1 );
		assert.strictEqual( prepared.root.userData.disposed, true );

		// Second dispose call is a safe idempotent no-op
		prepared.dispose();
		assert.strictEqual( texDisposeCount, 1 );
		assert.strictEqual( matDisposeCount, 1 );
		assert.strictEqual( geoDisposeCount, 1 );

	} );

	it( 'keeps profile PROP_STUDIO for non-rigged off-origin giant prop with profile: AUTO and resolves warnings', () => {

		const { root, crateMesh, crateMat } = buildOffOriginGiantProp();

		const prepared = prepareStudioGLTF( root, { profile: 'AUTO' } );

		assert.strictEqual( prepared.profile, 'PROP_STUDIO' );
		assert.strictEqual( prepared.rigMap, null );
		assert.strictEqual( prepared.masks, null );
		assert.strictEqual( prepared.facialRig, null );

		// PROP_STUDIO preserves authored scale (targetHeight: null) but centers XZ and grounds to y = 0
		assertClose( prepared.bounds.scaleFactor, 1.0, 1e-6 );
		assertClose( prepared.bounds.height, 6.0, 1e-5 );
		assertClose( prepared.bounds.finalBounds.min.y, 0, 1e-5 );
		const center = prepared.bounds.finalBounds.getCenter( new Vector3() );
		assertClose( center.x, 0, 1e-5 );
		assertClose( center.z, 0, 1e-5 );

		// Roughness clamped 0.01 -> 0.12 and role assigned
		assertClose( crateMat.roughness, 0.12, 1e-6 );
		assert.strictEqual( crateMesh.userData.role, 'wood' );
		assert.strictEqual( prepared.materialReport.roughnessClampedCount, 1 );

		assert.ok( prepared.auditBefore.summary.warnings >= 1 );
		assert.strictEqual( prepared.auditAfter.summary.warnings, 0 );
		assert.strictEqual( prepared.auditAfter.summary.infos, 0 );

		prepared.dispose();

	} );

	it( 'returns facialRig: null safely when a character has no morph targets or procedural face parts', () => {

		const { gltf } = buildSyntheticMixamoGLTF( { includeMorphs: false } );
		const prepared = prepareStudioGLTF( gltf, { profile: 'CHARACTER_HERO' } );

		assert.strictEqual( prepared.profile, 'CHARACTER_HERO' );
		assert.strictEqual( prepared.rigMap.detectedRig, 'mixamo' );
		assert.ok( prepared.masks !== null );
		assert.strictEqual( prepared.facialRig, null );

		prepared.dispose();

	} );

	it( 'retargets external Rigify animation clips onto an imported Mixamo character', () => {

		const { gltf } = buildSyntheticMixamoGLTF( { includeMorphs: false } );
		const rigify = buildSyntheticRigifySource();

		const prepared = prepareStudioGLTF( gltf, {
			profile: 'AUTO',
			retargetClips: [ rigify.clip ],
			retargetSourceRoot: rigify.root
		} );

		assert.strictEqual( prepared.profile, 'CHARACTER_HERO' );
		// 1 bundled IdleBase clip + 1 retargeted RigifyWave clip
		assert.strictEqual( prepared.animations.length, 2 );

		const retargetedClip = prepared.animations[ 1 ];
		assert.strictEqual( retargetedClip.name, 'RigifyWave_retargeted' );
		assert.ok( retargetedClip.tracks.length >= 2, 'retargeted clip should include arm rotation and hips position' );

		// Verify AnimationMixer playback drives Mixamo LeftArm bone
		const mixer = new AnimationMixer( prepared.root );
		const action = mixer.clipAction( retargetedClip );
		action.play();
		mixer.setTime( 0.5 );

		const mixamoLeftArm = prepared.rigMap.bones.upperArmL;
		const angleMoved = mixamoLeftArm.quaternion.angleTo( new Quaternion() );
		assert.ok( angleMoved > 0.5, `expected Mixamo LeftArm to rotate during retargeted clip, got ${ angleMoved } rad` );

		prepared.dispose();

	} );

	it( 'supports ENVIRONMENT_SET and PRODUCT_PACKSHOT calibration profiles accurately', () => {

		// ENVIRONMENT_SET: preserves XZ offset, skips curvature, minRoughness 0.18
		const envProp = buildOffOriginGiantProp();
		const envRes = prepareStudioGLTF( envProp.root, { profile: 'ENVIRONMENT_SET' } );

		assert.strictEqual( envRes.profile, 'ENVIRONMENT_SET' );
		assertClose( envRes.bounds.finalBounds.min.y, 0, 1e-5 );
		const envCenter = envRes.bounds.finalBounds.getCenter( new Vector3() );
		assertClose( envCenter.x, - 750, 1e-3, 'ENVIRONMENT_SET preserves authored X' );
		assertClose( envCenter.z, 640, 1e-3, 'ENVIRONMENT_SET preserves authored Z' );
		assertClose( envProp.crateMat.roughness, 0.18, 1e-6 );
		assert.strictEqual( envProp.crateMesh.geometry.getAttribute( 'aCurvature' ), undefined );
		envRes.dispose();

		// PRODUCT_PACKSHOT: scales to 0.50m, centers XZ, grounds Y=0, minRoughness 0.06
		const packProp = buildOffOriginGiantProp();
		const packRes = prepareStudioGLTF( packProp.root, { profile: 'PRODUCT_PACKSHOT' } );

		assert.strictEqual( packRes.profile, 'PRODUCT_PACKSHOT' );
		assertClose( packRes.bounds.height, 0.50, 1e-5 );
		assertClose( packRes.bounds.finalBounds.min.y, 0, 1e-5 );
		const packCenter = packRes.bounds.finalBounds.getCenter( new Vector3() );
		assertClose( packCenter.x, 0, 1e-5 );
		assertClose( packCenter.z, 0, 1e-5 );
		assertClose( packProp.crateMat.roughness, 0.06, 1e-6 );
		assert.ok( packProp.crateMesh.geometry.getAttribute( 'aCurvature' ) );
		packRes.dispose();

	} );

	it( 'initializes FacialRig in stylized mode when passed a StylizedCharacterBuilder rig handle', () => {

		const character = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'StudioHost' } );
		const prepared = prepareStudioGLTF( character, { profile: 'AUTO' } );

		assert.strictEqual( prepared.profile, 'CHARACTER_HERO' );
		assert.strictEqual( prepared.rigMap.detectedRig, 'rusty3js' );
		assert.ok( prepared.facialRig instanceof FacialRig );
		assert.strictEqual( prepared.facialRig.mode, 'stylized' );
		assertClose( prepared.bounds.height, 1.75, 1e-4 );
		assertClose( prepared.bounds.finalBounds.min.y, 0, 1e-4 );

		prepared.dispose();

	} );

	it( 'throws descriptive errors for unknown profiles or missing retargetSourceRoot', () => {

		const prop = buildOffOriginGiantProp();
		assert.throws(
			() => prepareStudioGLTF( prop.root, { profile: 'UNKNOWN_PROFILE' } ),
			/Unknown profile/
		);

		const dummyClip = new AnimationClip( 'Dummy', 1, [] );
		assert.throws(
			() => prepareStudioGLTF( prop.root, { retargetClips: [ dummyClip ] } ),
			/retargetSourceRoot/
		);

	} );

	it( 'defaults to PROP_STUDIO when options are omitted and supports profile objects & overrides', () => {

		const propA = buildOffOriginGiantProp();
		const resDefault = prepareStudioGLTF( propA.root );
		assert.strictEqual( resDefault.profile, 'PROP_STUDIO' );
		assertClose( propA.crateMat.roughness, 0.12, 1e-6 );
		resDefault.dispose();

		const propB = buildOffOriginGiantProp();
		const resObj = prepareStudioGLTF( propB.root, {
			profile: STUDIO_IMPORT_PROFILES.PRODUCT_PACKSHOT,
			targetHeight: 0.80
		} );
		assert.strictEqual( resObj.profile, 'PRODUCT_PACKSHOT' );
		assertClose( resObj.bounds.height, 0.80, 1e-5 );
		assertClose( propB.crateMat.roughness, 0.06, 1e-6 );
		resObj.dispose();

		const propC = buildOffOriginGiantProp();
		const resCustom = prepareStudioGLTF( propC.root, {
			profile: { targetHeight: 1.20, minRoughness: 0.25, centerXZ: false }
		} );
		assert.strictEqual( resCustom.profile, 'CUSTOM' );
		assertClose( resCustom.bounds.height, 1.20, 1e-5 );
		assertClose( propC.crateMat.roughness, 0.25, 1e-6 );
		resCustom.dispose();

	} );

} );
