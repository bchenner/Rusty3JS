import {
	Bone,
	CapsuleGeometry,
	Color,
	CylinderGeometry,
	Group,
	MathUtils,
	Mesh,
	MeshStandardMaterial,
	Object3D,
	Quaternion,
	SphereGeometry,
	TorusGeometry,
	Vector3
} from 'three';

import { IKRig, TwoBoneIKSolver } from './IKRig.js';
import { FootLockConstraint } from './Constraints.js';
import { SpringChain } from './SpringChain.js';

const _vTmpA = /*@__PURE__*/ new Vector3();
const _vTmpB = /*@__PURE__*/ new Vector3();
const _vTmpC = /*@__PURE__*/ new Vector3();
const _qTmpA = /*@__PURE__*/ new Quaternion();

function _deepFreeze( obj ) {

	if ( obj && typeof obj === 'object' && ! Object.isFrozen( obj ) ) {

		Object.freeze( obj );
		const keys = Object.keys( obj );

		for ( let i = 0; i < keys.length; i ++ ) {

			_deepFreeze( obj[ keys[ i ] ] );

		}

	}

	return obj;

}

/**
 * Frozen stylized character archetype definitions controlling silhouette proportions,
 * default height, hair style, and default color palette.
 *
 * @constant
 * @type {Readonly<Object>}
 */
const CHARACTER_ARCHETYPES = _deepFreeze( {
	EXPLAINER_HOST: {
		id: 'EXPLAINER_HOST',
		defaultHeight: 1.72,
		proportions: {
			footHeight: 0.055,
			shinLength: 0.215,
			thighLength: 0.220,
			pelvisToSpine: 0.045,
			spineLength: 0.095,
			chestLength: 0.120,
			neckLength: 0.040,
			hipHalfWidth: 0.068,
			clavicleX: 0.045,
			shoulderHalfWidth: 0.124,
			upperArmLength: 0.155,
			forearmLength: 0.145,
			torsoTopRadius: 0.105,
			torsoBottomRadius: 0.082,
			pelvisRadius: 0.088,
			headWidthRatio: 0.86,
			headDepthRatio: 0.90,
			limbThickness: 1.0
		},
		hairStyle: 'swept',
		mannequinJoints: false,
		colors: {
			skin: 0xf4c7a1,
			primary: 0x2f6feb,
			secondary: 0x263248,
			accent: 0xff7b54,
			hair: 0x3b2820,
			shoe: 0x1e242b
		}
	},
	HERO_STYLIZED: {
		id: 'HERO_STYLIZED',
		defaultHeight: 1.85,
		proportions: {
			footHeight: 0.050,
			shinLength: 0.235,
			thighLength: 0.245,
			pelvisToSpine: 0.045,
			spineLength: 0.100,
			chestLength: 0.130,
			neckLength: 0.040,
			hipHalfWidth: 0.066,
			clavicleX: 0.054,
			shoulderHalfWidth: 0.148,
			upperArmLength: 0.170,
			forearmLength: 0.160,
			torsoTopRadius: 0.126,
			torsoBottomRadius: 0.078,
			pelvisRadius: 0.086,
			headWidthRatio: 0.82,
			headDepthRatio: 0.88,
			limbThickness: 1.08
		},
		hairStyle: 'spiky',
		mannequinJoints: false,
		colors: {
			skin: 0xeec09b,
			primary: 0x1f3a60,
			secondary: 0x172030,
			accent: 0xe63946,
			hair: 0x1d1a26,
			shoe: 0x2b2d42
		}
	},
	CHIBI_MASCOT: {
		id: 'CHIBI_MASCOT',
		defaultHeight: 1.15,
		proportions: {
			footHeight: 0.065,
			shinLength: 0.135,
			thighLength: 0.140,
			pelvisToSpine: 0.040,
			spineLength: 0.090,
			chestLength: 0.115,
			neckLength: 0.025,
			hipHalfWidth: 0.082,
			clavicleX: 0.045,
			shoulderHalfWidth: 0.135,
			upperArmLength: 0.120,
			forearmLength: 0.110,
			torsoTopRadius: 0.112,
			torsoBottomRadius: 0.120,
			pelvisRadius: 0.116,
			headWidthRatio: 1.04,
			headDepthRatio: 0.98,
			limbThickness: 1.24
		},
		hairStyle: 'bob',
		mannequinJoints: false,
		colors: {
			skin: 0xffe0c4,
			primary: 0x3ec6b8,
			secondary: 0x354f6b,
			accent: 0xffb703,
			hair: 0x5c374c,
			shoe: 0xef476f
		}
	},
	MANNEQUIN_PREVIS: {
		id: 'MANNEQUIN_PREVIS',
		defaultHeight: 1.75,
		proportions: {
			footHeight: 0.052,
			shinLength: 0.225,
			thighLength: 0.233,
			pelvisToSpine: 0.048,
			spineLength: 0.102,
			chestLength: 0.135,
			neckLength: 0.045,
			hipHalfWidth: 0.066,
			clavicleX: 0.048,
			shoulderHalfWidth: 0.130,
			upperArmLength: 0.165,
			forearmLength: 0.155,
			torsoTopRadius: 0.108,
			torsoBottomRadius: 0.084,
			pelvisRadius: 0.088,
			headWidthRatio: 0.80,
			headDepthRatio: 0.88,
			limbThickness: 0.94
		},
		hairStyle: 'mannequin',
		mannequinJoints: true,
		colors: {
			skin: 0xd8c3a5,
			primary: 0xcbb698,
			secondary: 0x8d8072,
			accent: 0x4a4e69,
			hair: 0x6b6054,
			shoe: 0x544d46
		}
	}
} );

const _EXPRESSIONS = Object.freeze( {
	neutral: Object.freeze( {
		browY: 0,
		browTilt: 0,
		lidClose: 0,
		jawAngle: 0,
		mouthScaleX: 1.0,
		mouthScaleY: 1.0,
		mouthY: 0
	} ),
	happy: Object.freeze( {
		browY: 0.045,
		browTilt: 0.14,
		lidClose: 0.18,
		jawAngle: 0.10,
		mouthScaleX: 1.32,
		mouthScaleY: 1.25,
		mouthY: 0.015
	} ),
	surprised: Object.freeze( {
		browY: 0.095,
		browTilt: 0.08,
		lidClose: - 0.18,
		jawAngle: 0.28,
		mouthScaleX: 0.78,
		mouthScaleY: 1.85,
		mouthY: - 0.018
	} ),
	focused: Object.freeze( {
		browY: - 0.042,
		browTilt: - 0.22,
		lidClose: 0.26,
		jawAngle: 0.02,
		mouthScaleX: 0.92,
		mouthScaleY: 0.82,
		mouthY: 0
	} ),
	serious: Object.freeze( {
		browY: - 0.062,
		browTilt: - 0.34,
		lidClose: 0.34,
		jawAngle: 0.01,
		mouthScaleX: 0.86,
		mouthScaleY: 0.72,
		mouthY: - 0.014
	} )
} );

function _resolveMaterial( slot, customMaterials, colorValue, roughness, metalness, ownedMaterials ) {

	if ( customMaterials && customMaterials[ slot ] ) {

		return customMaterials[ slot ];

	}

	const mat = new MeshStandardMaterial( {
		color: new Color( colorValue ),
		roughness,
		metalness
	} );
	ownedMaterials.push( mat );
	return mat;

}

function _createMesh( geometry, material, name, castShadow, receiveShadow, ownedGeometries ) {

	ownedGeometries.push( geometry );
	const mesh = new Mesh( geometry, material );
	mesh.name = name;
	mesh.castShadow = castShadow;
	mesh.receiveShadow = receiveShadow;
	return mesh;

}

/**
 * Builds a fully articulated, stylized 3D procedural character rig with rounded seamless
 * joints, expressive face (brows, eyes, pupils, blinking eyelids, articulated jaw),
 * optional spring-driven scarf chain, and pre-wired 4-limb `IKRig` and `FootLockConstraint`s.
 *
 * Works identically on both WebGL and WebGPU renderers; custom materials (such as
 * `MaterialLibrary` WebGPU procedural PBR or `StylizedToonNodeMaterial`) can be injected
 * via `options.materials`.
 *
 * @param {Object} [options={}] - Character build options.
 * @param {string} [options.archetype='EXPLAINER_HOST'] - Key from {@link CHARACTER_ARCHETYPES}.
 * @param {string} [options.name='Character'] - Name assigned to the root `Group`.
 * @param {number} [options.height] - Total standing height in meters (defaults to the archetype's default height, `1.72` for `EXPLAINER_HOST`).
 * @param {Object} [options.colors={}] - Color overrides `{ skin, primary, secondary, accent, hair, shoe }`.
 * @param {Object} [options.materials={}] - Custom Three.js material overrides `{ skin, primary, secondary, accent, hair, shoe, eyeWhite, pupil, mouth, scarf }`.
 * @param {boolean} [options.addScarf=true] - Whether to attach a spring-simulated scarf bone chain.
 * @param {boolean} [options.castShadow=true] - Whether generated meshes cast shadows.
 * @param {boolean} [options.receiveShadow=true] - Whether generated meshes receive shadows.
 * @return {Object} Articulated character rig handle with `root`, `bones`, `face`, `targets`, `poles`, `ikRig`, `footLocks`, `springChain`, expression/blink controls, `resetPose()`, `updateIK()`, and `dispose()`.
 */
function buildStylizedCharacter( options = {} ) {

	const archetypeKey = ( typeof options.archetype === 'string' && CHARACTER_ARCHETYPES[ options.archetype ] )
		? options.archetype
		: 'EXPLAINER_HOST';
	const preset = CHARACTER_ARCHETYPES[ archetypeKey ];

	const name = options.name ?? 'Character';
	const height = ( typeof options.height === 'number' && Number.isFinite( options.height ) && options.height > 0 )
		? options.height
		: preset.defaultHeight;
	const addScarf = options.addScarf ?? true;
	const castShadow = options.castShadow ?? true;
	const receiveShadow = options.receiveShadow ?? true;

	const colorOverrides = options.colors || {};
	const customMaterials = options.materials || {};
	const colors = {
		skin: colorOverrides.skin ?? preset.colors.skin,
		primary: colorOverrides.primary ?? preset.colors.primary,
		secondary: colorOverrides.secondary ?? preset.colors.secondary,
		accent: colorOverrides.accent ?? preset.colors.accent,
		hair: colorOverrides.hair ?? preset.colors.hair,
		shoe: colorOverrides.shoe ?? preset.colors.shoe
	};

	const ownedGeometries = [];
	const ownedMaterials = [];

	const matSkin = _resolveMaterial( 'skin', customMaterials, colors.skin, 0.58, 0.02, ownedMaterials );
	const matPrimary = _resolveMaterial( 'primary', customMaterials, colors.primary, 0.65, 0.05, ownedMaterials );
	const matSecondary = _resolveMaterial( 'secondary', customMaterials, colors.secondary, 0.72, 0.06, ownedMaterials );
	const matAccent = _resolveMaterial( 'accent', customMaterials, colors.accent, 0.55, 0.08, ownedMaterials );
	const matHair = _resolveMaterial( 'hair', customMaterials, colors.hair, 0.62, 0.04, ownedMaterials );
	const matShoe = _resolveMaterial( 'shoe', customMaterials, colors.shoe, 0.50, 0.10, ownedMaterials );
	const matJoint = preset.mannequinJoints ? matAccent : matPrimary;
	const matLegJoint = preset.mannequinJoints ? matAccent : matSecondary;
	const matScarf = customMaterials.scarf ? customMaterials.scarf : matAccent;

	const matEyeWhite = _resolveMaterial( 'eyeWhite', customMaterials, 0xfafafa, 0.22, 0.02, ownedMaterials );
	const matPupil = _resolveMaterial( 'pupil', customMaterials, 0x161b22, 0.14, 0.05, ownedMaterials );
	const matMouth = _resolveMaterial( 'mouth', customMaterials, 0x7a2e3a, 0.45, 0.02, ownedMaterials );

	// Scaled anatomical dimensions (sole at y = 0, crown at y = height)
	const p = preset.proportions;
	const H = height;
	const footHeight = p.footHeight * H;
	const shinLen = p.shinLength * H;
	const thighLen = p.thighLength * H;
	const hipsY = footHeight + shinLen + thighLen;
	const pelvisToSpine = p.pelvisToSpine * H;
	const spineLen = p.spineLength * H;
	const chestLen = p.chestLength * H;
	const neckLen = p.neckLength * H;
	const headBottomY = hipsY + pelvisToSpine + spineLen + chestLen + neckLen;
	const headHeight = Math.max( 0.08 * H, H - headBottomY );
	const headRadiusY = headHeight * 0.5;
	const headRadiusX = headRadiusY * p.headWidthRatio;
	const headRadiusZ = headRadiusY * p.headDepthRatio;

	const hipHalfWidth = p.hipHalfWidth * H;
	const clavicleX = p.clavicleX * H;
	const shoulderHalfWidth = p.shoulderHalfWidth * H;
	const upperArmLen = p.upperArmLength * H;
	const forearmLen = p.forearmLength * H;
	const torsoTopR = p.torsoTopRadius * H;
	const torsoBottomR = p.torsoBottomRadius * H;
	const pelvisR = p.pelvisRadius * H;
	const thick = p.limbThickness;

	const root = new Group();
	root.name = name;

	// -------------------------------------------------------------------------
	// Core Spine & Torso Bones
	// -------------------------------------------------------------------------

	const hips = new Bone();
	hips.name = 'hips';
	hips.position.set( 0, hipsY, 0 );
	root.add( hips );

	// Sculpted rounded pelvis + waist belt
	const pelvisGeo = new SphereGeometry( pelvisR, 16, 12 );
	pelvisGeo.scale( 1.05, 0.68, 0.78 );
	const pelvisMesh = _createMesh( pelvisGeo, matSecondary, 'PelvisMesh', castShadow, receiveShadow, ownedGeometries );
	pelvisMesh.position.set( 0, pelvisToSpine * 0.35, 0 );
	hips.add( pelvisMesh );

	const beltGeo = new CylinderGeometry( torsoBottomR * 1.04, pelvisR * 0.98, pelvisToSpine * 0.72, 16 );
	beltGeo.scale( 1.02, 1, 0.78 );
	const beltMesh = _createMesh( beltGeo, matAccent, 'BeltMesh', castShadow, receiveShadow, ownedGeometries );
	beltMesh.position.set( 0, pelvisToSpine * 0.85, 0 );
	hips.add( beltMesh );

	const spine = new Bone();
	spine.name = 'spine';
	spine.position.set( 0, pelvisToSpine, 0 );
	hips.add( spine );

	const waistGeo = new CylinderGeometry(
		MathUtils.lerp( torsoBottomR, torsoTopR, 0.42 ),
		torsoBottomR * 0.96,
		spineLen * 1.18,
		16
	);
	waistGeo.scale( 1.04, 1, 0.76 );
	const waistMesh = _createMesh( waistGeo, matPrimary, 'WaistMesh', castShadow, receiveShadow, ownedGeometries );
	waistMesh.position.set( 0, spineLen * 0.52, 0 );
	spine.add( waistMesh );

	const chest = new Bone();
	chest.name = 'chest';
	chest.position.set( 0, spineLen, 0 );
	spine.add( chest );

	// Stylized tapered upper torso + rounded shoulder yoke
	const chestGeo = new CylinderGeometry(
		torsoTopR,
		MathUtils.lerp( torsoBottomR, torsoTopR, 0.40 ),
		chestLen * 1.08,
		18
	);
	chestGeo.scale( 1.08, 1, 0.74 );
	const chestMesh = _createMesh( chestGeo, matPrimary, 'ChestMesh', castShadow, receiveShadow, ownedGeometries );
	chestMesh.position.set( 0, chestLen * 0.50, 0 );
	chest.add( chestMesh );

	const chestCapGeo = new SphereGeometry( torsoTopR * 0.96, 16, 12 );
	chestCapGeo.scale( 1.10, 0.42, 0.74 );
	const chestCapMesh = _createMesh( chestCapGeo, matPrimary, 'ChestCapMesh', castShadow, receiveShadow, ownedGeometries );
	chestCapMesh.position.set( 0, chestLen * 0.95, 0 );
	chest.add( chestCapMesh );

	const collarGeo = new TorusGeometry( torsoTopR * 0.42, torsoTopR * 0.11, 10, 18 );
	collarGeo.rotateX( Math.PI / 2 );
	const collarMesh = _createMesh( collarGeo, matAccent, 'CollarMesh', castShadow, receiveShadow, ownedGeometries );
	collarMesh.position.set( 0, chestLen * 1.02, 0 );
	chest.add( collarMesh );

	const neck = new Bone();
	neck.name = 'neck';
	neck.position.set( 0, chestLen, 0 );
	chest.add( neck );

	const neckRadius = torsoTopR * 0.34;
	const neckGeo = new CylinderGeometry( neckRadius * 0.92, neckRadius * 1.06, neckLen * 1.35, 14 );
	const neckMesh = _createMesh( neckGeo, matSkin, 'NeckMesh', castShadow, receiveShadow, ownedGeometries );
	neckMesh.position.set( 0, neckLen * 0.55, 0 );
	neck.add( neckMesh );

	// -------------------------------------------------------------------------
	// Expressive Head, Hair, Eyes, Brows, Eyelids & Articulated Jaw
	// -------------------------------------------------------------------------

	const head = new Bone();
	head.name = 'head';
	head.position.set( 0, neckLen, 0 );
	neck.add( head );

	const headCenterY = headRadiusY;

	const craniumGeo = new SphereGeometry( 1, 22, 18 );
	craniumGeo.scale( headRadiusX, headRadiusY, headRadiusZ );
	const craniumMesh = _createMesh( craniumGeo, matSkin, 'HeadMesh', castShadow, receiveShadow, ownedGeometries );
	craniumMesh.position.set( 0, headCenterY, 0 );
	head.add( craniumMesh );

	// Ears
	const earRadius = headRadiusX * 0.22;
	const earGeoL = new SphereGeometry( earRadius, 10, 10 );
	earGeoL.scale( 0.55, 1.15, 0.72 );
	const earL = _createMesh( earGeoL, matSkin, 'EarL', castShadow, receiveShadow, ownedGeometries );
	earL.position.set( headRadiusX * 0.95, headCenterY - headRadiusY * 0.04, - headRadiusZ * 0.05 );
	head.add( earL );

	const earGeoR = new SphereGeometry( earRadius, 10, 10 );
	earGeoR.scale( 0.55, 1.15, 0.72 );
	const earR = _createMesh( earGeoR, matSkin, 'EarR', castShadow, receiveShadow, ownedGeometries );
	earR.position.set( - headRadiusX * 0.95, headCenterY - headRadiusY * 0.04, - headRadiusZ * 0.05 );
	head.add( earR );

	// Sculpted stylized nose
	const noseGeo = new CapsuleGeometry( headRadiusX * 0.10, headRadiusY * 0.14, 6, 10 );
	const noseMesh = _createMesh( noseGeo, matSkin, 'NoseMesh', castShadow, receiveShadow, ownedGeometries );
	noseMesh.position.set( 0, headCenterY - headRadiusY * 0.04, headRadiusZ * 0.98 );
	noseMesh.rotation.x = 0.22;
	head.add( noseMesh );

	// Hair volume tailored per archetype
	if ( preset.hairStyle === 'mannequin' ) {

		const bandGeo = new TorusGeometry( headRadiusX * 0.94, headRadiusY * 0.075, 8, 22 );
		bandGeo.rotateX( Math.PI / 2 );
		const bandMesh = _createMesh( bandGeo, matHair, 'HeadBandMesh', castShadow, receiveShadow, ownedGeometries );
		bandMesh.position.set( 0, headCenterY + headRadiusY * 0.34, - headRadiusZ * 0.04 );
		head.add( bandMesh );

	} else {

		const hairCapGeo = new SphereGeometry( 1, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.50 );
		hairCapGeo.scale( headRadiusX * 1.07, headRadiusY * 1.04, headRadiusZ * 1.07 );
		const hairCapMesh = _createMesh( hairCapGeo, matHair, 'HairCapMesh', castShadow, receiveShadow, ownedGeometries );
		hairCapMesh.position.set( 0, headCenterY + headRadiusY * 0.14, - headRadiusZ * 0.12 );
		hairCapMesh.rotation.x = - 0.42;
		head.add( hairCapMesh );

		if ( preset.hairStyle === 'spiky' ) {

			for ( let s = - 1; s <= 1; s ++ ) {

				const tuftGeo = new CylinderGeometry( 0.002, headRadiusX * 0.24, headRadiusY * 0.48, 8 );
				const tuftMesh = _createMesh( tuftGeo, matHair, `HairSpike_${s + 1}`, castShadow, receiveShadow, ownedGeometries );
				tuftMesh.position.set(
					s * headRadiusX * 0.34,
					headCenterY + headRadiusY * 0.98,
					headRadiusZ * ( 0.32 - Math.abs( s ) * 0.14 )
				);
				tuftMesh.rotation.set( 0.32, 0, - s * 0.32 );
				head.add( tuftMesh );

			}

		} else if ( preset.hairStyle === 'bob' ) {

			const fringeGeo = new CapsuleGeometry( headRadiusX * 0.20, headRadiusX * 0.88, 6, 12 );
			fringeGeo.rotateZ( Math.PI / 2 );
			const fringeMesh = _createMesh( fringeGeo, matHair, 'HairFringeMesh', castShadow, receiveShadow, ownedGeometries );
			fringeMesh.position.set( 0, headCenterY + headRadiusY * 0.68, headRadiusZ * 0.62 );
			head.add( fringeMesh );

		} else {

			const swooshGeo = new CapsuleGeometry( headRadiusX * 0.18, headRadiusX * 0.72, 6, 12 );
			swooshGeo.rotateZ( Math.PI / 2 - 0.18 );
			const swooshMesh = _createMesh( swooshGeo, matHair, 'HairWaveMesh', castShadow, receiveShadow, ownedGeometries );
			swooshMesh.position.set( headRadiusX * 0.12, headCenterY + headRadiusY * 0.74, headRadiusZ * 0.56 );
			head.add( swooshMesh );

		}

	}

	// Eyes, pupils, blinking upper eyelids & eyebrows
	const eyeRadius = headRadiusX * ( archetypeKey === 'CHIBI_MASCOT' ? 0.21 : 0.16 );
	const eyeOffsetX = headRadiusX * 0.36;
	const eyeOffsetY = headCenterY + headRadiusY * 0.08;
	const eyeOffsetZ = headRadiusZ * 0.84;

	const lidOpenRotationX = - 1.05;
	const lidClosedRotationX = 0.04;

	function _buildEyeSide( sideSign, suffix ) {

		const eyeGroup = new Group();
		eyeGroup.name = `eye${suffix}`;
		eyeGroup.position.set( sideSign * eyeOffsetX, eyeOffsetY, eyeOffsetZ );
		head.add( eyeGroup );

		const scleraGeo = new SphereGeometry( eyeRadius, 14, 12 );
		scleraGeo.scale( 1, 1.05, 0.82 );
		const scleraMesh = _createMesh( scleraGeo, matEyeWhite, `Sclera${suffix}`, false, receiveShadow, ownedGeometries );
		eyeGroup.add( scleraMesh );

		const pupilGroup = new Group();
		pupilGroup.name = `pupil${suffix}`;
		pupilGroup.position.set( 0, 0, eyeRadius * 0.68 );
		eyeGroup.add( pupilGroup );

		const pupilGeo = new SphereGeometry( eyeRadius * 0.54, 12, 10 );
		pupilGeo.scale( 1, 1.05, 0.42 );
		const pupilMesh = _createMesh( pupilGeo, matPupil, `PupilMesh${suffix}`, false, false, ownedGeometries );
		pupilGroup.add( pupilMesh );

		const glintGeo = new SphereGeometry( eyeRadius * 0.16, 8, 8 );
		const glintMesh = _createMesh( glintGeo, matEyeWhite, `EyeGlint${suffix}`, false, false, ownedGeometries );
		glintMesh.position.set( eyeRadius * 0.20, eyeRadius * 0.22, eyeRadius * 0.22 );
		pupilGroup.add( glintMesh );

		// Curved upper eyelid hemisphere centered at eye origin so X-rotation closes seamlessly
		const lidPivot = new Group();
		lidPivot.name = `lid${suffix}`;
		lidPivot.position.set( 0, 0, 0 );
		lidPivot.rotation.x = lidOpenRotationX;
		eyeGroup.add( lidPivot );

		const lidGeo = new SphereGeometry( eyeRadius * 1.14, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.54 );
		lidGeo.scale( 1.04, 1.08, 0.92 );
		const lidMesh = _createMesh( lidGeo, matSkin, `LidMesh${suffix}`, castShadow, receiveShadow, ownedGeometries );
		lidPivot.add( lidMesh );

		const browGeo = new CapsuleGeometry( eyeRadius * 0.22, eyeRadius * 1.15, 5, 10 );
		browGeo.rotateZ( Math.PI / 2 );
		const browMesh = _createMesh( browGeo, matHair, `brow${suffix}`, castShadow, receiveShadow, ownedGeometries );
		const browBaseY = eyeOffsetY + eyeRadius * 1.48;
		browMesh.position.set( sideSign * eyeOffsetX, browBaseY, eyeOffsetZ + eyeRadius * 0.45 );
		head.add( browMesh );

		return { eyeGroup, pupilGroup, lidPivot, browMesh, browBaseY };

	}

	const leftEyeParts = _buildEyeSide( 1, 'L' );
	const rightEyeParts = _buildEyeSide( - 1, 'R' );

	// Articulated jaw bone (positive X rotation opens mouth cleanly, pairing with LipSyncTrack.applyToJaw)
	const jaw = new Bone();
	jaw.name = 'jaw';
	jaw.position.set( 0, headCenterY - headRadiusY * 0.34, headRadiusZ * 0.16 );
	head.add( jaw );

	const chinGeo = new SphereGeometry( headRadiusX * 0.48, 12, 10 );
	chinGeo.scale( 1.08, 0.62, 0.88 );
	const chinMesh = _createMesh( chinGeo, matSkin, 'ChinMesh', castShadow, receiveShadow, ownedGeometries );
	chinMesh.position.set( 0, - headRadiusY * 0.20, headRadiusZ * 0.46 );
	jaw.add( chinMesh );

	const mouthBaseY = - headRadiusY * 0.04;
	const mouthGeo = new CapsuleGeometry( headRadiusY * 0.055, headRadiusX * 0.38, 5, 10 );
	mouthGeo.rotateZ( Math.PI / 2 );
	const mouthMesh = _createMesh( mouthGeo, matMouth, 'MouthMesh', false, receiveShadow, ownedGeometries );
	mouthMesh.position.set( 0, mouthBaseY, headRadiusZ * 0.78 );
	jaw.add( mouthMesh );

	// -------------------------------------------------------------------------
	// Articulated Arms (Left = +X, Right = -X)
	// -------------------------------------------------------------------------

	const shoulderY = chestLen * 0.84;
	const shoulderJointR = 0.029 * H * thick;
	const elbowJointR = 0.024 * H * thick;
	const wristJointR = 0.020 * H * thick;

	function _buildArm( sideSign, suffix ) {

		const shoulder = new Bone();
		shoulder.name = `shoulder${suffix}`;
		shoulder.position.set( sideSign * clavicleX, shoulderY, 0 );
		chest.add( shoulder );

		const upperArm = new Bone();
		upperArm.name = `upperArm${suffix}`;
		upperArm.position.set( sideSign * ( shoulderHalfWidth - clavicleX ), 0, 0 );
		shoulder.add( upperArm );

		const shoulderBall = _createMesh(
			new SphereGeometry( shoulderJointR, 14, 12 ),
			matJoint,
			`ShoulderJoint${suffix}`,
			castShadow,
			receiveShadow,
			ownedGeometries
		);
		upperArm.add( shoulderBall );

		const upperArmGeo = new CylinderGeometry( shoulderJointR * 0.90, elbowJointR * 0.96, upperArmLen, 14 );
		const upperArmMesh = _createMesh( upperArmGeo, matPrimary, `UpperArmMesh${suffix}`, castShadow, receiveShadow, ownedGeometries );
		upperArmMesh.position.set( 0, - upperArmLen * 0.5, 0 );
		upperArm.add( upperArmMesh );

		const forearm = new Bone();
		forearm.name = `forearm${suffix}`;
		forearm.position.set( 0, - upperArmLen, 0 );
		upperArm.add( forearm );

		const elbowBall = _createMesh(
			new SphereGeometry( elbowJointR, 12, 10 ),
			matJoint,
			`ElbowJoint${suffix}`,
			castShadow,
			receiveShadow,
			ownedGeometries
		);
		forearm.add( elbowBall );

		const forearmGeo = new CylinderGeometry( elbowJointR * 0.92, wristJointR * 0.92, forearmLen, 14 );
		const forearmMesh = _createMesh( forearmGeo, matSkin, `ForearmMesh${suffix}`, castShadow, receiveShadow, ownedGeometries );
		forearmMesh.position.set( 0, - forearmLen * 0.5, 0 );
		forearm.add( forearmMesh );

		const sleeveCuffGeo = new CylinderGeometry( elbowJointR * 0.98, elbowJointR * 0.95, forearmLen * 0.36, 14 );
		const sleeveCuffMesh = _createMesh( sleeveCuffGeo, matPrimary, `SleeveCuff${suffix}`, castShadow, receiveShadow, ownedGeometries );
		sleeveCuffMesh.position.set( 0, - forearmLen * 0.18, 0 );
		forearm.add( sleeveCuffMesh );

		const hand = new Bone();
		hand.name = `hand${suffix}`;
		hand.position.set( 0, - forearmLen, 0 );
		forearm.add( hand );

		const wristBall = _createMesh(
			new SphereGeometry( wristJointR, 10, 10 ),
			preset.mannequinJoints ? matAccent : matSkin,
			`WristJoint${suffix}`,
			castShadow,
			receiveShadow,
			ownedGeometries
		);
		hand.add( wristBall );

		const palmLen = 0.048 * H * thick;
		const palmGeo = new SphereGeometry( wristJointR * 1.18, 12, 10 );
		palmGeo.scale( 0.82, 1.35, 1.02 );
		const palmMesh = _createMesh( palmGeo, matSkin, `HandPalm${suffix}`, castShadow, receiveShadow, ownedGeometries );
		palmMesh.position.set( 0, - palmLen * 0.55, 0 );
		hand.add( palmMesh );

		const thumbGeo = new CapsuleGeometry( wristJointR * 0.34, palmLen * 0.32, 5, 8 );
		const thumbMesh = _createMesh( thumbGeo, matSkin, `HandThumb${suffix}`, castShadow, receiveShadow, ownedGeometries );
		thumbMesh.position.set( - sideSign * wristJointR * 0.65, - palmLen * 0.38, wristJointR * 0.55 );
		thumbMesh.rotation.set( 0.45, 0, sideSign * 0.35 );
		hand.add( thumbMesh );

		return { shoulder, upperArm, forearm, hand };

	}

	const armL = _buildArm( 1, 'L' );
	const armR = _buildArm( - 1, 'R' );

	// -------------------------------------------------------------------------
	// Articulated Legs & Grounded Shoes (Sole rests strictly at y = 0)
	// -------------------------------------------------------------------------

	const hipJointR = 0.036 * H * thick;
	const kneeJointR = 0.029 * H * thick;
	const ankleJointR = 0.023 * H * thick;

	function _buildLeg( sideSign, suffix ) {

		const thigh = new Bone();
		thigh.name = `thigh${suffix}`;
		thigh.position.set( sideSign * hipHalfWidth, 0, 0 );
		hips.add( thigh );

		const hipBall = _createMesh(
			new SphereGeometry( hipJointR, 14, 12 ),
			matLegJoint,
			`HipJoint${suffix}`,
			castShadow,
			receiveShadow,
			ownedGeometries
		);
		thigh.add( hipBall );

		const thighGeo = new CylinderGeometry( hipJointR * 0.96, kneeJointR * 0.98, thighLen, 14 );
		const thighMesh = _createMesh( thighGeo, matSecondary, `ThighMesh${suffix}`, castShadow, receiveShadow, ownedGeometries );
		thighMesh.position.set( 0, - thighLen * 0.5, 0 );
		thigh.add( thighMesh );

		const shin = new Bone();
		shin.name = `shin${suffix}`;
		shin.position.set( 0, - thighLen, 0 );
		thigh.add( shin );

		const kneeBall = _createMesh(
			new SphereGeometry( kneeJointR, 12, 10 ),
			matLegJoint,
			`KneeJoint${suffix}`,
			castShadow,
			receiveShadow,
			ownedGeometries
		);
		shin.add( kneeBall );

		const shinGeo = new CylinderGeometry( kneeJointR * 0.94, ankleJointR * 0.95, shinLen, 14 );
		const shinMesh = _createMesh( shinGeo, matSecondary, `ShinMesh${suffix}`, castShadow, receiveShadow, ownedGeometries );
		shinMesh.position.set( 0, - shinLen * 0.5, 0 );
		shin.add( shinMesh );

		const foot = new Bone();
		foot.name = `foot${suffix}`;
		foot.position.set( 0, - shinLen, 0 );
		shin.add( foot );

		const ankleBall = _createMesh(
			new SphereGeometry( ankleJointR, 12, 10 ),
			preset.mannequinJoints ? matAccent : matShoe,
			`AnkleJoint${suffix}`,
			castShadow,
			receiveShadow,
			ownedGeometries
		);
		foot.add( ankleBall );

		// Sculpted shoe whose sole bottom sits exactly at local y = -footHeight (world y = 0)
		const shoeLen = Math.max( footHeight * 2.15, 0.10 * H );
		const shoeWidth = Math.max( ankleJointR * 1.45, 0.036 * H );
		const soleH = footHeight * 0.34;
		const upperH = footHeight - soleH;

		const soleGeo = new CylinderGeometry( shoeWidth * 0.96, shoeWidth, soleH, 14 );
		soleGeo.scale( 1.0, 1.0, shoeLen / ( shoeWidth * 2 ) );
		const soleMesh = _createMesh( soleGeo, matShoe, `ShoeSole${suffix}`, castShadow, receiveShadow, ownedGeometries );
		soleMesh.position.set( 0, - footHeight + soleH * 0.5, shoeLen * 0.22 );
		foot.add( soleMesh );

		const upperGeo = new SphereGeometry( 1, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55 );
		upperGeo.scale( shoeWidth * 0.94, upperH * 1.15, shoeLen * 0.50 );
		const upperMesh = _createMesh( upperGeo, matShoe, `ShoeUpper${suffix}`, castShadow, receiveShadow, ownedGeometries );
		upperMesh.position.set( 0, - footHeight + soleH * 0.92, shoeLen * 0.22 );
		foot.add( upperMesh );

		return { thigh, shin, foot };

	}

	const legL = _buildLeg( 1, 'L' );
	const legR = _buildLeg( - 1, 'R' );

	// -------------------------------------------------------------------------
	// Optional Spring-Simulated Scarf Chain
	// -------------------------------------------------------------------------

	const scarfBones = [];
	let springChain = null;

	if ( addScarf ) {

		const wrapGeo = new TorusGeometry( torsoTopR * 0.52, torsoTopR * 0.18, 10, 20 );
		wrapGeo.rotateX( Math.PI / 2 );
		const wrapMesh = _createMesh( wrapGeo, matScarf, 'ScarfCollarWrap', castShadow, receiveShadow, ownedGeometries );
		wrapMesh.position.set( 0, chestLen * 1.02, 0 );
		chest.add( wrapMesh );

		const segmentCount = 4;
		const segLen = 0.068 * H;
		const segBack = - 0.018 * H;
		const segOffset = _vTmpA.set( 0, - segLen, segBack );
		const segDir = _vTmpB.copy( segOffset ).normalize();
		const segLength = segOffset.length();
		const qSegAlign = _qTmpA.setFromUnitVectors( _vTmpC.set( 0, - 1, 0 ), segDir );

		for ( let i = 0; i <= segmentCount; i ++ ) {

			const sb = new Bone();
			sb.name = `scarf${i}`;

			if ( i === 0 ) {

				sb.position.set( 0, chestLen * 0.96, - torsoTopR * 0.96 );
				chest.add( sb );

			} else {

				sb.position.copy( segOffset );
				scarfBones[ i - 1 ].add( sb );

			}

			if ( i < segmentCount ) {

				const width = ( 0.044 - i * 0.004 ) * H;
				const depth = 0.012 * H;
				const panelGeo = new CapsuleGeometry( depth, Math.max( 0.005, segLength - depth ), 5, 10 );
				panelGeo.scale( width / depth, 1, 1 );
				const panelMesh = _createMesh( panelGeo, matScarf, `ScarfSegment_${i}`, castShadow, receiveShadow, ownedGeometries );
				panelMesh.position.copy( segOffset ).multiplyScalar( 0.5 );
				panelMesh.quaternion.copy( qSegAlign );
				sb.add( panelMesh );

			}

			scarfBones.push( sb );

		}

		root.updateWorldMatrix( true, true );

		springChain = new SpringChain( scarfBones, {
			stiffness: 90,
			damping: 10,
			gravity: new Vector3( 0, - 9.81, 0 ),
			drag: 0.04,
			pinRoot: true,
			colliders: [
				{
					type: 'sphere',
					center: chest,
					radius: torsoTopR * 0.82
				}
			]
		} );

	}

	// -------------------------------------------------------------------------
	// Assemble Bones Registry, IK Targets, Pole Vectors, IKRig & FootLocks
	// -------------------------------------------------------------------------

	const bones = {
		hips,
		spine,
		chest,
		neck,
		head,
		jaw,
		shoulderL: armL.shoulder,
		upperArmL: armL.upperArm,
		forearmL: armL.forearm,
		handL: armL.hand,
		shoulderR: armR.shoulder,
		upperArmR: armR.upperArm,
		forearmR: armR.forearm,
		handR: armR.hand,
		thighL: legL.thigh,
		shinL: legL.shin,
		footL: legL.foot,
		thighR: legR.thigh,
		shinR: legR.shin,
		footR: legR.foot,
		scarf: scarfBones
	};

	root.updateWorldMatrix( true, true );

	function _createTargetAtBone( bone, targetName ) {

		const target = new Object3D();
		target.name = targetName;
		_vTmpA.setFromMatrixPosition( bone.matrixWorld );
		target.position.copy( _vTmpA );
		root.add( target );
		return target;

	}

	const targets = {
		handL: _createTargetAtBone( bones.handL, 'TargetHandL' ),
		handR: _createTargetAtBone( bones.handR, 'TargetHandR' ),
		footL: _createTargetAtBone( bones.footL, 'TargetFootL' ),
		footR: _createTargetAtBone( bones.footR, 'TargetFootR' ),
		lookAt: new Object3D()
	};
	targets.lookAt.name = 'TargetLookAt';
	targets.lookAt.position.set( 0, headBottomY + headCenterY, 2.0 * H );
	root.add( targets.lookAt );

	const elbowY = _vTmpA.setFromMatrixPosition( bones.forearmL.matrixWorld ).y;
	const kneeY = _vTmpA.setFromMatrixPosition( bones.shinL.matrixWorld ).y;

	const poles = {
		elbowL: new Object3D(),
		elbowR: new Object3D(),
		kneeL: new Object3D(),
		kneeR: new Object3D()
	};
	poles.elbowL.name = 'PoleElbowL';
	poles.elbowL.position.set( shoulderHalfWidth * 1.55, elbowY, - 0.38 * H );
	poles.elbowR.name = 'PoleElbowR';
	poles.elbowR.position.set( - shoulderHalfWidth * 1.55, elbowY, - 0.38 * H );
	poles.kneeL.name = 'PoleKneeL';
	poles.kneeL.position.set( hipHalfWidth, kneeY, 0.45 * H );
	poles.kneeR.name = 'PoleKneeR';
	poles.kneeR.position.set( - hipHalfWidth, kneeY, 0.45 * H );

	root.add( poles.elbowL, poles.elbowR, poles.kneeL, poles.kneeR );

	const solverArmL = new TwoBoneIKSolver( {
		root: bones.upperArmL,
		mid: bones.forearmL,
		end: bones.handL,
		target: targets.handL,
		poleTarget: poles.elbowL,
		softLimit: 0.999
	} );
	solverArmL.name = 'armL';

	const solverArmR = new TwoBoneIKSolver( {
		root: bones.upperArmR,
		mid: bones.forearmR,
		end: bones.handR,
		target: targets.handR,
		poleTarget: poles.elbowR,
		softLimit: 0.999
	} );
	solverArmR.name = 'armR';

	const solverLegL = new TwoBoneIKSolver( {
		root: bones.thighL,
		mid: bones.shinL,
		end: bones.footL,
		target: targets.footL,
		poleTarget: poles.kneeL,
		softLimit: 0.999
	} );
	solverLegL.name = 'legL';

	const solverLegR = new TwoBoneIKSolver( {
		root: bones.thighR,
		mid: bones.shinR,
		end: bones.footR,
		target: targets.footR,
		poleTarget: poles.kneeR,
		softLimit: 0.999
	} );
	solverLegR.name = 'legR';

	const ikRig = new IKRig( [ solverArmL, solverArmR, solverLegL, solverLegR ] );

	const footLocks = {
		left: new FootLockConstraint( targets.footL, { floorY: 0, footHeight, lockWeight: 0 } ),
		right: new FootLockConstraint( targets.footR, { floorY: 0, footHeight, lockWeight: 0 } )
	};

	const face = {
		eyeL: leftEyeParts.eyeGroup,
		eyeR: rightEyeParts.eyeGroup,
		pupilL: leftEyeParts.pupilGroup,
		pupilR: rightEyeParts.pupilGroup,
		lidL: leftEyeParts.lidPivot,
		lidR: rightEyeParts.lidPivot,
		browL: leftEyeParts.browMesh,
		browR: rightEyeParts.browMesh,
		jawPivot: jaw
	};

	// Record clean bind transforms for deterministic resetPose() and PoseLibrary delta offsets
	const allCoreBones = [
		bones.hips, bones.spine, bones.chest, bones.neck, bones.head, bones.jaw,
		bones.shoulderL, bones.upperArmL, bones.forearmL, bones.handL,
		bones.shoulderR, bones.upperArmR, bones.forearmR, bones.handR,
		bones.thighL, bones.shinL, bones.footL,
		bones.thighR, bones.shinR, bones.footR,
		...scarfBones
	];

	const bindBoneTransforms = allCoreBones.map( ( bone ) => ( {
		bone,
		position: bone.position.clone(),
		quaternion: bone.quaternion.clone(),
		scale: bone.scale.clone()
	} ) );

	const bindAuxObjects = [
		targets.handL, targets.handR, targets.footL, targets.footR, targets.lookAt,
		poles.elbowL, poles.elbowR, poles.kneeL, poles.kneeR
	].map( ( obj ) => ( {
		object: obj,
		position: obj.position.clone(),
		quaternion: obj.quaternion.clone(),
		scale: obj.scale.clone()
	} ) );

	hips.userData.bindPosition = hips.position.clone();

	// -------------------------------------------------------------------------
	// Expression & Blink Controller (non-destructive, order-independent)
	// -------------------------------------------------------------------------

	let currentExpression = 'neutral';
	let currentExpressionWeight = 0;
	let currentBlink = 0;

	function _applyFaceState() {

		const expr = _EXPRESSIONS[ currentExpression ] || _EXPRESSIONS.neutral;
		const w = currentExpressionWeight;

		const browOffsetY = expr.browY * headHeight * w;
		const browTilt = expr.browTilt * w;

		face.browL.position.y = leftEyeParts.browBaseY + browOffsetY;
		face.browR.position.y = rightEyeParts.browBaseY + browOffsetY;
		face.browL.rotation.z = - browTilt;
		face.browR.rotation.z = browTilt;

		const exprLid = expr.lidClose * w;
		const lidClosure = MathUtils.clamp( exprLid + ( 1 - Math.max( 0, exprLid ) ) * currentBlink, - 0.25, 1 );
		const lidRotX = MathUtils.lerp( lidOpenRotationX, lidClosedRotationX, lidClosure );
		face.lidL.rotation.x = lidRotX;
		face.lidR.rotation.x = lidRotX;

		jaw.rotation.x = expr.jawAngle * w;
		mouthMesh.scale.set(
			MathUtils.lerp( 1, expr.mouthScaleX, w ),
			MathUtils.lerp( 1, expr.mouthScaleY, w ),
			1
		);
		mouthMesh.position.y = mouthBaseY + expr.mouthY * headHeight * w;

	}

	/**
	 * Applies a named stylized facial expression (`'neutral'`, `'happy'`, `'surprised'`, `'focused'`, `'serious'`).
	 *
	 * @param {string} exprName - Expression preset name.
	 * @param {number} [weight=1] - Blend weight in `[0, 1]`.
	 * @return {Object} The character rig handle.
	 */
	function setExpression( exprName, weight = 1 ) {

		const key = typeof exprName === 'string' && _EXPRESSIONS[ exprName ] ? exprName : 'neutral';
		currentExpression = key;
		currentExpressionWeight = key === 'neutral' ? 0 : MathUtils.clamp( weight, 0, 1 );
		_applyFaceState();
		return rig;

	}

	/**
	 * Sets eyelid blink closure in `[0, 1]` (pairs directly with `AutoBlink.evaluate(t)`).
	 *
	 * @param {number} blinkAmount - Eyelid closure amount (`0` = open, `1` = fully closed).
	 * @return {Object} The character rig handle.
	 */
	function setBlink( blinkAmount ) {

		currentBlink = MathUtils.clamp( Number.isFinite( blinkAmount ) ? blinkAmount : 0, 0, 1 );
		_applyFaceState();
		return rig;

	}

	/**
	 * Restores bind local transforms on all bones, targets, poles, and facial expression state.
	 *
	 * @return {Object} The character rig handle.
	 */
	function resetPose() {

		for ( let i = 0; i < bindBoneTransforms.length; i ++ ) {

			const entry = bindBoneTransforms[ i ];
			entry.bone.position.copy( entry.position );
			entry.bone.quaternion.copy( entry.quaternion );
			entry.bone.scale.copy( entry.scale );

		}

		for ( let i = 0; i < bindAuxObjects.length; i ++ ) {

			const entry = bindAuxObjects[ i ];
			entry.object.position.copy( entry.position );
			entry.object.quaternion.copy( entry.quaternion );
			entry.object.scale.copy( entry.scale );

		}

		currentExpression = 'neutral';
		currentExpressionWeight = 0;
		currentBlink = 0;
		_applyFaceState();

		root.updateWorldMatrix( true, true );

		if ( springChain ) {

			springChain.reset();

		}

		return rig;

	}

	/**
	 * Updates world matrices and solves all enabled 4-limb IK solvers cleanly.
	 *
	 * @return {Object} The character rig handle.
	 */
	function updateIK() {

		root.updateWorldMatrix( true, true );
		ikRig.solve();
		root.updateMatrixWorld( true );
		return rig;

	}

	/**
	 * Disposes all internally generated geometries and owned materials (user-supplied materials are preserved).
	 */
	function dispose() {

		for ( let i = 0; i < ownedGeometries.length; i ++ ) {

			ownedGeometries[ i ].dispose();

		}

		for ( let i = 0; i < ownedMaterials.length; i ++ ) {

			ownedMaterials[ i ].dispose();

		}

	}

	const rig = {
		root,
		archetype: archetypeKey,
		height,
		footHeight,
		bindHipsPosition: hips.position.clone(),
		bones,
		face,
		targets,
		poles,
		ikRig,
		footLocks,
		springChain,
		getExpressionState() {

			return {
				name: currentExpression,
				weight: currentExpression === 'neutral' ? 1 : currentExpressionWeight,
				blink: currentBlink
			};

		},
		setExpression,
		setBlink,
		resetPose,
		updateIK,
		dispose
	};

	root.updateWorldMatrix( true, true );

	return rig;

}

export {
	CHARACTER_ARCHETYPES,
	buildStylizedCharacter
};
