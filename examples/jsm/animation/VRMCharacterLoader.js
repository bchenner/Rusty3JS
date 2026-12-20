/**
 * Native Zero-Dependency VRM 0.x & VRM 1.0 (VRoid Studio / Blender VRM) + Mixamo/GLB
 * Humanoid Character Adapter & Deterministic Spring-Bone Physics Bridge.
 *
 * Parses VRM 1.0 (`VRMC_vrm`, `VRMC_springBone`, `VRMC_materials_mtoon`), VRM 0.x (`VRM`
 * humanoid, `blendShapeMaster`, `secondaryAnimation`, `materialProperties`), and plain
 * Mixamo/GLB humanoid rigs with zero external npm dependencies, wiring bones, facial
 * expressions, Oculus/VRM lip-sync visemes, auto-blink, and deterministic `SpringChain`
 * hair/skirt physics directly into Rusty3JS's offline animation pipeline.
 *
 * 100% WebGL + WebGPU safe (imports strictly from `'three'`, `'../loaders/GLTFLoader.js'`,
 * and `'./SpringChain.js'`).
 *
 * @module VRMCharacterLoader
 */

import {
	Box3,
	Color,
	DoubleSide,
	Euler,
	MathUtils,
	Object3D,
	Quaternion,
	Vector3
} from 'three';

import { GLTFLoader } from '../loaders/GLTFLoader.js';
import { SpringChain } from './SpringChain.js';

// Module-scoped scratch objects for zero-allocation evaluation
const _box = /*@__PURE__*/ new Box3();
const _vSize = /*@__PURE__*/ new Vector3();
const _vHeadPos = /*@__PURE__*/ new Vector3();
const _vFootPos = /*@__PURE__*/ new Vector3();
const _eJaw = /*@__PURE__*/ new Euler( 0, 0, 0, 'XYZ' );
const _qJawDelta = /*@__PURE__*/ new Quaternion();
const _cWhite = /*@__PURE__*/ new Color( 0xffffff );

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
 * Frozen canonical mapping table from VRM 0.x / VRM 1.0 standard humanoid bone names,
 * VRoid Studio (`J_Bip_*` / `J_Adj_*`) names, and Mixamo equivalents to Rusty3JS
 * `rig.bones` keys.
 *
 * @constant
 * @type {Readonly<Object<string, string>>}
 */
const VRM_HUMANOID_BONES = _deepFreeze( {
	// VRM 0.x & VRM 1.0 canonical humanoid bones (torso, head, eyes)
	hips: 'hips',
	spine: 'spine',
	chest: 'chest',
	upperChest: 'upperChest',
	neck: 'neck',
	head: 'head',
	jaw: 'jaw',
	leftEye: 'eyeL',
	rightEye: 'eyeR',
	eyeL: 'eyeL',
	eyeR: 'eyeR',

	// VRM 0.x & VRM 1.0 arms
	leftShoulder: 'shoulderL',
	leftUpperArm: 'upperArmL',
	leftLowerArm: 'forearmL',
	leftHand: 'handL',
	rightShoulder: 'shoulderR',
	rightUpperArm: 'upperArmR',
	rightLowerArm: 'forearmR',
	rightHand: 'handR',

	// VRM 0.x & VRM 1.0 legs
	leftUpperLeg: 'thighL',
	leftLowerLeg: 'shinL',
	leftFoot: 'footL',
	leftToes: 'toesL',
	rightUpperLeg: 'thighR',
	rightLowerLeg: 'shinR',
	rightFoot: 'footR',
	rightToes: 'toesR',

	// VRM 0.x & VRM 1.0 finger bones
	leftThumbMetacarpal: 'thumbMetacarpalL',
	leftThumbProximal: 'thumbProximalL',
	leftThumbIntermediate: 'thumbIntermediateL',
	leftThumbDistal: 'thumbDistalL',
	leftIndexProximal: 'indexProximalL',
	leftIndexIntermediate: 'indexIntermediateL',
	leftIndexDistal: 'indexDistalL',
	leftMiddleProximal: 'middleProximalL',
	leftMiddleIntermediate: 'middleIntermediateL',
	leftMiddleDistal: 'middleDistalL',
	leftRingProximal: 'ringProximalL',
	leftRingIntermediate: 'ringIntermediateL',
	leftRingDistal: 'ringDistalL',
	leftLittleProximal: 'littleProximalL',
	leftLittleIntermediate: 'littleIntermediateL',
	leftLittleDistal: 'littleDistalL',
	rightThumbMetacarpal: 'thumbMetacarpalR',
	rightThumbProximal: 'thumbProximalR',
	rightThumbIntermediate: 'thumbIntermediateR',
	rightThumbDistal: 'thumbDistalR',
	rightIndexProximal: 'indexProximalR',
	rightIndexIntermediate: 'indexIntermediateR',
	rightIndexDistal: 'indexDistalR',
	rightMiddleProximal: 'middleProximalR',
	rightMiddleIntermediate: 'middleIntermediateR',
	rightMiddleDistal: 'middleDistalR',
	rightRingProximal: 'ringProximalR',
	rightRingIntermediate: 'ringIntermediateR',
	rightRingDistal: 'ringDistalR',
	rightLittleProximal: 'littleProximalR',
	rightLittleIntermediate: 'littleIntermediateR',
	rightLittleDistal: 'littleDistalR',

	// Mixamo standard & prefixed bone equivalents
	Hips: 'hips',
	Spine: 'spine',
	Spine1: 'chest',
	Spine2: 'upperChest',
	Neck: 'neck',
	Head: 'head',
	Jaw: 'jaw',
	LeftEye: 'eyeL',
	RightEye: 'eyeR',
	LeftShoulder: 'shoulderL',
	LeftArm: 'upperArmL',
	LeftForeArm: 'forearmL',
	LeftHand: 'handL',
	RightShoulder: 'shoulderR',
	RightArm: 'upperArmR',
	RightForeArm: 'forearmR',
	RightHand: 'handR',
	LeftUpLeg: 'thighL',
	LeftLeg: 'shinL',
	LeftFoot: 'footL',
	LeftToeBase: 'toesL',
	RightUpLeg: 'thighR',
	RightLeg: 'shinR',
	RightFoot: 'footR',
	RightToeBase: 'toesR',

	mixamorigHips: 'hips',
	mixamorigSpine: 'spine',
	mixamorigSpine1: 'chest',
	mixamorigSpine2: 'upperChest',
	mixamorigNeck: 'neck',
	mixamorigHead: 'head',
	mixamorigJaw: 'jaw',
	mixamorigLeftEye: 'eyeL',
	mixamorigRightEye: 'eyeR',
	mixamorigLeftShoulder: 'shoulderL',
	mixamorigLeftArm: 'upperArmL',
	mixamorigLeftForeArm: 'forearmL',
	mixamorigLeftHand: 'handL',
	mixamorigRightShoulder: 'shoulderR',
	mixamorigRightArm: 'upperArmR',
	mixamorigRightForeArm: 'forearmR',
	mixamorigRightHand: 'handR',
	mixamorigLeftUpLeg: 'thighL',
	mixamorigLeftLeg: 'shinL',
	mixamorigLeftFoot: 'footL',
	mixamorigLeftToeBase: 'toesL',
	mixamorigRightUpLeg: 'thighR',
	mixamorigRightLeg: 'shinR',
	mixamorigRightFoot: 'footR',
	mixamorigRightToeBase: 'toesR',

	// VRoid Studio standard bone equivalents
	J_Bip_C_Hips: 'hips',
	J_Bip_C_Spine: 'spine',
	J_Bip_C_Chest: 'chest',
	J_Bip_C_UpperChest: 'upperChest',
	J_Bip_C_Neck: 'neck',
	J_Bip_C_Head: 'head',
	J_Adj_L_FaceEye: 'eyeL',
	J_Adj_R_FaceEye: 'eyeR',
	J_Bip_L_Shoulder: 'shoulderL',
	J_Bip_L_UpperArm: 'upperArmL',
	J_Bip_L_LowerArm: 'forearmL',
	J_Bip_L_Hand: 'handL',
	J_Bip_R_Shoulder: 'shoulderR',
	J_Bip_R_UpperArm: 'upperArmR',
	J_Bip_R_LowerArm: 'forearmR',
	J_Bip_R_Hand: 'handR',
	J_Bip_L_UpperLeg: 'thighL',
	J_Bip_L_LowerLeg: 'shinL',
	J_Bip_L_Foot: 'footL',
	J_Bip_L_ToeBase: 'toesL',
	J_Bip_R_UpperLeg: 'thighR',
	J_Bip_R_LowerLeg: 'shinR',
	J_Bip_R_Foot: 'footR',
	J_Bip_R_ToeBase: 'toesR'
} );

/**
 * Frozen mapping from Rusty3JS expressions & Oculus/LipSync visemes to VRM 1.0
 * (`VRMC_vrm.expressions`), VRM 0.x (`VRM.blendShapeMaster`) preset names, and
 * fallback morph target aliases.
 *
 * @constant
 * @type {Readonly<Object<string, Readonly<{vrm1: string, vrm0: string, aliases: ReadonlyArray<string>}>>>}
 */
const VRM_EXPRESSION_MAP = _deepFreeze( {
	// Lip-sync vowel visemes
	aa: {
		vrm1: 'aa',
		vrm0: 'a',
		aliases: [ 'aa', 'a', 'viseme_aa', 'viseme_a', 'vrc.v_aa', 'Fcl_MTH_A', 'MTH_A', 'mouth_a', 'Mouth_A', 'jawOpen' ]
	},
	ih: {
		vrm1: 'ih',
		vrm0: 'i',
		aliases: [ 'ih', 'i', 'viseme_ih', 'viseme_I', 'viseme_i', 'vrc.v_ih', 'Fcl_MTH_I', 'MTH_I', 'mouth_i', 'Mouth_I' ]
	},
	ou: {
		vrm1: 'ou',
		vrm0: 'u',
		aliases: [ 'ou', 'u', 'viseme_ou', 'viseme_U', 'viseme_u', 'vrc.v_ou', 'Fcl_MTH_U', 'MTH_U', 'mouth_u', 'Mouth_U', 'mouthFunnel' ]
	},
	E: {
		vrm1: 'ee',
		vrm0: 'e',
		aliases: [ 'ee', 'E', 'e', 'viseme_E', 'viseme_ee', 'viseme_e', 'vrc.v_e', 'Fcl_MTH_E', 'MTH_E', 'mouth_e', 'Mouth_E' ]
	},
	ee: {
		vrm1: 'ee',
		vrm0: 'e',
		aliases: [ 'ee', 'E', 'e', 'viseme_E', 'viseme_ee', 'viseme_e', 'vrc.v_e', 'Fcl_MTH_E', 'MTH_E', 'mouth_e', 'Mouth_E' ]
	},
	oh: {
		vrm1: 'oh',
		vrm0: 'o',
		aliases: [ 'oh', 'o', 'viseme_oh', 'viseme_O', 'viseme_o', 'vrc.v_oh', 'Fcl_MTH_O', 'MTH_O', 'mouth_o', 'Mouth_O' ]
	},

	// Eye blink controls
	blink: {
		vrm1: 'blink',
		vrm0: 'blink',
		aliases: [ 'blink', 'Blink', 'Fcl_EYE_Close', 'EYE_Close', 'eyeBlink', 'eyesClosed', 'EyesClosed' ]
	},
	blinkLeft: {
		vrm1: 'blinkLeft',
		vrm0: 'blink_l',
		aliases: [ 'blinkLeft', 'blink_l', 'Blink_L', 'Fcl_EYE_Close_L', 'EYE_Close_L', 'eyeBlinkLeft', 'eyeBlink_L', 'Wink_L', 'wink_l' ]
	},
	blinkRight: {
		vrm1: 'blinkRight',
		vrm0: 'blink_r',
		aliases: [ 'blinkRight', 'blink_r', 'Blink_R', 'Fcl_EYE_Close_R', 'EYE_Close_R', 'eyeBlinkRight', 'eyeBlink_R', 'Wink_R', 'wink_r' ]
	},

	// Core emotions
	happy: {
		vrm1: 'happy',
		vrm0: 'joy',
		aliases: [ 'happy', 'Happy', 'joy', 'Joy', 'smile', 'Smile', 'Fcl_ALL_Joy', 'Fcl_MTH_Joy', 'Fcl_EYE_Joy', 'mouthSmile' ]
	},
	angry: {
		vrm1: 'angry',
		vrm0: 'angry',
		aliases: [ 'angry', 'Angry', 'anger', 'Anger', 'Fcl_ALL_Angry', 'Fcl_BRW_Angry', 'Fcl_MTH_Angry', 'browDown' ]
	},
	sad: {
		vrm1: 'sad',
		vrm0: 'sorrow',
		aliases: [ 'sad', 'Sad', 'sorrow', 'Sorrow', 'Fcl_ALL_Sorrow', 'Fcl_BRW_Sorrow', 'Fcl_MTH_Sorrow', 'mouthFrown' ]
	},
	relaxed: {
		vrm1: 'relaxed',
		vrm0: 'fun',
		aliases: [ 'relaxed', 'Relaxed', 'fun', 'Fun', 'Fcl_ALL_Fun', 'Fcl_MTH_Fun', 'Fcl_EYE_Fun' ]
	},
	surprised: {
		vrm1: 'surprised',
		vrm0: 'surprised',
		aliases: [ 'surprised', 'Surprised', 'surprise', 'Surprise', 'Fcl_ALL_Surprised', 'Fcl_EYE_Surprised', 'Fcl_BRW_Surprised', 'browInnerUp' ]
	},
	neutral: {
		vrm1: 'neutral',
		vrm0: 'neutral',
		aliases: [ 'neutral', 'Neutral', 'Fcl_ALL_Neutral', 'default' ]
	},

	// LookAt morph expressions
	lookUp: {
		vrm1: 'lookUp',
		vrm0: 'lookup',
		aliases: [ 'lookUp', 'lookup', 'LookUp', 'eyeLookUp' ]
	},
	lookDown: {
		vrm1: 'lookDown',
		vrm0: 'lookdown',
		aliases: [ 'lookDown', 'lookdown', 'LookDown', 'eyeLookDown' ]
	},
	lookLeft: {
		vrm1: 'lookLeft',
		vrm0: 'lookleft',
		aliases: [ 'lookLeft', 'lookleft', 'LookLeft', 'eyeLookLeft' ]
	},
	lookRight: {
		vrm1: 'lookRight',
		vrm0: 'lookright',
		aliases: [ 'lookRight', 'lookright', 'LookRight', 'eyeLookRight' ]
	}
} );

// Canonical expression key normalization (maps VRM 0.x presets, Oculus 'E', and Rusty3JS aliases)
const _CANONICAL_EXPRESSION_ALIAS = Object.freeze( {
	aa: 'aa',
	a: 'aa',
	ih: 'ih',
	i: 'ih',
	ou: 'ou',
	u: 'ou',
	ee: 'ee',
	e: 'ee',
	oh: 'oh',
	o: 'oh',
	blink: 'blink',
	blinkleft: 'blinkLeft',
	blink_l: 'blinkLeft',
	blinkright: 'blinkRight',
	blink_r: 'blinkRight',
	happy: 'happy',
	joy: 'happy',
	smile: 'happy',
	excited: 'happy',
	angry: 'angry',
	anger: 'angry',
	serious: 'angry',
	sad: 'sad',
	sorrow: 'sad',
	worried: 'sad',
	relaxed: 'relaxed',
	fun: 'relaxed',
	calm: 'relaxed',
	surprised: 'surprised',
	surprise: 'surprised',
	neutral: 'neutral',
	focused: 'neutral',
	lookup: 'lookUp',
	lookdown: 'lookDown',
	lookleft: 'lookLeft',
	lookright: 'lookRight'
} );

const _EMOTION_EXPRESSION_KEYS = Object.freeze( [ 'happy', 'angry', 'sad', 'relaxed', 'surprised' ] );
const _VISEME_EXPRESSION_KEYS = Object.freeze( [ 'aa', 'ih', 'ou', 'ee', 'oh' ] );
const _BLINK_EXPRESSION_KEYS = Object.freeze( [ 'blink', 'blinkLeft', 'blinkRight' ] );
const _LOOKAT_EXPRESSION_KEYS = Object.freeze( [ 'lookUp', 'lookDown', 'lookLeft', 'lookRight' ] );

// Projection from 15 Oculus / Preston Blair visemes to VRM's 5 core vowel visemes
const _OCULUS_TO_VRM_PROJECTION = _deepFreeze( {
	sil: null,
	PP: null,
	FF: { ih: 0.22 },
	TH: { ee: 0.25, ih: 0.15 },
	DD: { ee: 0.22, aa: 0.15 },
	kk: { aa: 0.30, ee: 0.15 },
	CH: { ou: 0.35, ee: 0.15 },
	SS: { ih: 0.42 },
	nn: { ee: 0.22, aa: 0.15 },
	RR: { ou: 0.40, oh: 0.18 },
	aa: { aa: 1.0 },
	E: { ee: 1.0 },
	ee: { ee: 1.0 },
	ih: { ih: 1.0 },
	oh: { oh: 1.0 },
	ou: { ou: 1.0 }
} );

const _OCULUS_CONSONANT_VISEMES = Object.freeze( [ 'PP', 'FF', 'TH', 'DD', 'kk', 'CH', 'SS', 'nn', 'RR' ] );

// Prioritized normalized base tokens for generic / Mixamo / Blender / VRoid humanoid bone auto-detection
const _GENERIC_BONE_ALIASES = _deepFreeze( {
	hips: [ 'hips', 'pelvis', 'hip', 'cog', 'waist' ],
	spine: [ 'spine', 'spine0', 'spine00', 'abdomen', 'lowerback' ],
	chest: [ 'chest', 'spine1', 'spine01', 'spine001', 'thorax', 'ribcage' ],
	upperChest: [ 'upperchest', 'spine2', 'spine02', 'spine002', 'spine3', 'spine03', 'spine003' ],
	neck: [ 'neck', 'neck1', 'neck01', 'cervical' ],
	head: [ 'head', 'cranium', 'skull' ],
	jaw: [ 'jaw', 'lowerjaw', 'jawmaster', 'chin', 'mandible' ],
	eyeL: [ 'eye', 'faceeye', 'eyeball' ],
	eyeR: [ 'eye', 'faceeye', 'eyeball' ],
	shoulderL: [ 'shoulder', 'clavicle', 'collar', 'collarbone' ],
	upperArmL: [ 'upperarm', 'arm', 'uparm', 'uarm', 'shldr', 'bicep', 'humerus' ],
	forearmL: [ 'forearm', 'lowerarm', 'lowarm', 'larm', 'elbow', 'ulna', 'radius' ],
	handL: [ 'hand', 'wrist', 'palm' ],
	shoulderR: [ 'shoulder', 'clavicle', 'collar', 'collarbone' ],
	upperArmR: [ 'upperarm', 'arm', 'uparm', 'uarm', 'shldr', 'bicep', 'humerus' ],
	forearmR: [ 'forearm', 'lowerarm', 'lowarm', 'larm', 'elbow', 'ulna', 'radius' ],
	handR: [ 'hand', 'wrist', 'palm' ],
	thighL: [ 'thigh', 'upperleg', 'upleg', 'uleg', 'femur' ],
	shinL: [ 'shin', 'lowerleg', 'lowleg', 'leg', 'calf', 'knee', 'tibia' ],
	footL: [ 'foot', 'ankle' ],
	toesL: [ 'toes', 'toebase', 'toe', 'ball', 'foottoe' ],
	thighR: [ 'thigh', 'upperleg', 'upleg', 'uleg', 'femur' ],
	shinR: [ 'shin', 'lowerleg', 'lowleg', 'leg', 'calf', 'knee', 'tibia' ],
	footR: [ 'foot', 'ankle' ],
	toesR: [ 'toes', 'toebase', 'toe', 'ball', 'foottoe' ]
} );

const _CORE_HUMANOID_KEYS = Object.freeze( Object.keys( _GENERIC_BONE_ALIASES ) );

const _HAIR_NAME_RE = /(?:hair|bangs|ponytail|twintail|twin_?tail|ahoge|braid|fringe|scalp|groom|locks|kami|maegami|ushirogami)/i;
const _NON_HAIR_NAME_RE = /(?:eyebrow|eyelash|eye_?brow|eye_?lash|eye_?line|brow|lash|iris|sclera|cornea|pupil|teeth|tongue)/i;
const _SECONDARY_SPRING_NAME_RE = /^(?:j_sec_|hair|ponytail|twintail|twin_?tail|ahoge|bangs|skirt|cape|cloak|ribbon|scarf|tail|coat|sleeve|ear)/i;
const _FINGER_TOKEN_RE = /(?:thumb|index|middle|ring|pinky|little|finger)/i;

// -----------------------------------------------------------------------------
// Low-level Normalization & Helper Utilities
// -----------------------------------------------------------------------------

function _readVec3Array( input, fx = 0, fy = 0, fz = 0 ) {

	if ( Array.isArray( input ) && input.length >= 3 ) {

		return [
			Number.isFinite( input[ 0 ] ) ? input[ 0 ] : fx,
			Number.isFinite( input[ 1 ] ) ? input[ 1 ] : fy,
			Number.isFinite( input[ 2 ] ) ? input[ 2 ] : fz
		];

	}

	if ( input && typeof input === 'object' && ( 'x' in input || 'y' in input || 'z' in input ) ) {

		return [
			Number.isFinite( input.x ) ? input.x : fx,
			Number.isFinite( input.y ) ? input.y : fy,
			Number.isFinite( input.z ) ? input.z : fz
		];

	}

	return [ fx, fy, fz ];

}

function _normalizeExpressionName( rawName ) {

	if ( typeof rawName !== 'string' ) return '';

	const trimmed = rawName.trim();

	if ( trimmed.length === 0 ) return '';

	if ( trimmed === 'E' ) return 'ee';

	const lower = trimmed.toLowerCase();

	if ( Object.prototype.hasOwnProperty.call( _CANONICAL_EXPRESSION_ALIAS, lower ) ) {

		return _CANONICAL_EXPRESSION_ALIAS[ lower ];

	}

	const compact = lower.replace( /[^a-z0-9]/g, '' );

	if ( Object.prototype.hasOwnProperty.call( _CANONICAL_EXPRESSION_ALIAS, compact ) ) {

		return _CANONICAL_EXPRESSION_ALIAS[ compact ];

	}

	return trimmed;

}

function _expectedSideForKey( key ) {

	if ( key.endsWith( 'L' ) ) return 'L';
	if ( key.endsWith( 'R' ) ) return 'R';
	return null;

}

function _detectHumanoidBoneKey( rawName ) {

	if ( typeof rawName !== 'string' || rawName.trim().length === 0 ) return null;

	const trimmed = rawName.trim();

	// 1. Direct canonical table match (VRM 0.x/1.0, Mixamo, VRoid)
	if ( Object.prototype.hasOwnProperty.call( VRM_HUMANOID_BONES, trimmed ) ) {

		return { key: VRM_HUMANOID_BONES[ trimmed ], score: 1000 };

	}

	// Exclude secondary hair/cloth physics bones immediately
	if ( /^J_Sec_/i.test( trimmed ) ) return null;

	let name = trimmed;
	let side = null;
	let isControlOrEnd = false;
	let isTwist = false;

	// Strip common rig prefixes while extracting VRoid side markers
	if ( /^mixamorig\d*[:_.-]?/i.test( name ) ) {

		name = name.replace( /^mixamorig\d*[:_.-]?/i, '' );

	} else if ( /^J_Bip_([CLR])_/i.test( name ) ) {

		const m = /^J_Bip_([CLR])_/i.exec( name );
		const tag = m[ 1 ].toUpperCase();
		if ( tag === 'L' || tag === 'R' ) side = tag;
		name = name.slice( m[ 0 ].length );

	} else if ( /^J_Adj_([CLR])_/i.test( name ) ) {

		const m = /^J_Adj_([CLR])_/i.exec( name );
		const tag = m[ 1 ].toUpperCase();
		if ( tag === 'L' || tag === 'R' ) side = tag;
		name = name.slice( m[ 0 ].length );

	} else if ( /^(DEF|ORG|MCH|WGT|VIS)[_.:-]/i.test( name ) ) {

		const m = /^(DEF|ORG|MCH|WGT|VIS)[_.:-]/i.exec( name );
		const tag = m[ 1 ].toUpperCase();
		if ( tag !== 'DEF' && tag !== 'ORG' ) isControlOrEnd = true;
		name = name.slice( m[ 0 ].length );

	}

	// Strip generic namespace / armature prefixes
	let prev = '';

	while ( prev !== name ) {

		prev = name;
		name = name.replace( /^[^:]+:/, '' );
		name = name.replace( /^ValveBiped[_.:]?Bip01[_.:]?/i, '' );
		name = name.replace( /^Bip0[01][_.: ]?/i, '' );
		name = name.replace( /^(Armature|Rig|Skeleton|CC_Base|SK|Character\d*)[_.:/-]/i, '' );

	}

	// Direct check after namespace/prefix stripping
	if ( side === null && Object.prototype.hasOwnProperty.call( VRM_HUMANOID_BONES, name ) ) {

		return { key: VRM_HUMANOID_BONES[ name ], score: 950 };

	}

	// Skip finger bones when matching core humanoid keys
	if ( _FINGER_TOKEN_RE.test( name ) ) return null;

	// Detect helper / end-effector / twist bones so real deform bones win
	if (
		/^(Target|Pole|IK|CTRL|Ctrl)[_.-]?[A-Z]/.test( name ) ||
		/(?:^|[_.-])(ik|fk|ctrl|tweak|helper|end|nub|socket|pole|target|top_end)(?:$|[_.-])/i.test( name ) ||
		/HeadTop_End|Toe_End$/i.test( name )
	) {

		isControlOrEnd = true;

	}

	if ( /(?:^|[_.-])(twist|roll)(?:$|[_.-]|\d)/i.test( name ) ) {

		isTwist = true;

	}

	// Handle Blender Rigify twist suffixes (e.g. `upper_arm.L.001`)
	const rigifyTwist = /[._-]([LR])\.(\d{3})$/i.exec( name );

	if ( rigifyTwist ) {

		side = rigifyTwist[ 1 ].toUpperCase();
		isTwist = true;
		name = name.slice( 0, rigifyTwist.index );

	}

	// Extract side from delimited suffix (`_L`, `.R`, `_Left`, `-right`)
	if ( side === null ) {

		const suffixMatch = /[._\-\s](left|right|l|r)$/i.exec( name );

		if ( suffixMatch ) {

			const tok = suffixMatch[ 1 ].toLowerCase();
			side = ( tok === 'l' || tok === 'left' ) ? 'L' : 'R';
			name = name.slice( 0, suffixMatch.index );

		}

	}

	// Extract side from delimited prefix (`L_Arm`, `Right_Hand`, `left-leg`)
	if ( side === null ) {

		const prefixDelimMatch = /^(left|right|l|r)[._\-\s]/i.exec( name );

		if ( prefixDelimMatch ) {

			const tok = prefixDelimMatch[ 1 ].toLowerCase();
			side = ( tok === 'l' || tok === 'left' ) ? 'L' : 'R';
			name = name.slice( prefixDelimMatch[ 0 ].length );

		}

	}

	// Extract side from camelCase / concatenated prefix (`LeftArm`, `rightUpperLeg`, `lefteye`)
	if ( side === null ) {

		const prefixWordMatch = /^(left|right)([A-Z]|arm|forearm|upperarm|lowerarm|hand|shoulder|clavicle|leg|upleg|upperleg|lowerleg|thigh|shin|calf|foot|toe|eye|faceeye)/i.exec( name );

		if ( prefixWordMatch ) {

			side = prefixWordMatch[ 1 ].toLowerCase() === 'left' ? 'L' : 'R';
			name = name.slice( prefixWordMatch[ 1 ].length );

		}

	}

	// Extract side from camelCase suffix (`upperArmL`, `eyeR`, `toesL`)
	if ( side === null ) {

		const camelSuffix = /([a-z])([LR])$/.exec( name );

		if ( camelSuffix ) {

			side = camelSuffix[ 2 ];
			name = name.slice( 0, - 1 );

		}

	}

	const token = name.toLowerCase().replace( /[^a-z0-9]/g, '' );

	if ( token.length === 0 ) return null;

	let bestKey = null;
	let bestScore = - Infinity;

	for ( let i = 0; i < _CORE_HUMANOID_KEYS.length; i ++ ) {

		const key = _CORE_HUMANOID_KEYS[ i ];
		const expectedSide = _expectedSideForKey( key );

		if ( expectedSide !== side ) continue;

		const aliases = _GENERIC_BONE_ALIASES[ key ];

		for ( let j = 0; j < aliases.length; j ++ ) {

			if ( token === aliases[ j ] ) {

				let score = 500 - j * 15;
				if ( isControlOrEnd ) score -= 350;
				if ( isTwist ) score -= 250;

				if ( score > bestScore ) {

					bestScore = score;
					bestKey = key;

				}

				break;

			}

		}

	}

	if ( bestKey === null || bestScore <= 0 ) return null;

	return { key: bestKey, score: bestScore };

}

function _matchMorphNameToExpressionKey( morphName ) {

	if ( typeof morphName !== 'string' || morphName.trim().length === 0 ) return null;

	const raw = morphName.trim();
	const lower = raw.toLowerCase();
	const compact = lower.replace( /[^a-z0-9]/g, '' );

	// 1. Exact case-insensitive match against all VRM_EXPRESSION_MAP aliases
	const exprKeys = Object.keys( VRM_EXPRESSION_MAP );

	for ( let i = 0; i < exprKeys.length; i ++ ) {

		const mapKey = exprKeys[ i ];
		const entry = VRM_EXPRESSION_MAP[ mapKey ];
		const canonical = _normalizeExpressionName( mapKey );

		for ( let j = 0; j < entry.aliases.length; j ++ ) {

			const alias = entry.aliases[ j ];
			const aliasLower = alias.toLowerCase();

			if ( lower === aliasLower ) {

				return canonical;

			}

			// Compact match for multi-character aliases (never bare single letters!)
			if ( aliasLower.length >= 2 ) {

				const aliasCompact = aliasLower.replace( /[^a-z0-9]/g, '' );

				if ( compact === aliasCompact ) {

					return canonical;

				}

			}

		}

	}

	// 2. Delimited suffix regex for VRoid / ARKit / Oculus naming conventions
	if ( /(?:^|[._:\-\s])(?:viseme|vrc\.v|mth|mouth)[._:\-\s]?(?:aa|a)$/i.test( raw ) ) return 'aa';
	if ( /(?:^|[._:\-\s])(?:viseme|vrc\.v|mth|mouth)[._:\-\s]?(?:ih|i)$/i.test( raw ) ) return 'ih';
	if ( /(?:^|[._:\-\s])(?:viseme|vrc\.v|mth|mouth)[._:\-\s]?(?:ou|u)$/i.test( raw ) ) return 'ou';
	if ( /(?:^|[._:\-\s])(?:viseme|vrc\.v|mth|mouth)[._:\-\s]?(?:ee|e)$/i.test( raw ) ) return 'ee';
	if ( /(?:^|[._:\-\s])(?:viseme|vrc\.v|mth|mouth)[._:\-\s]?(?:oh|o)$/i.test( raw ) ) return 'oh';

	if ( /(?:eye_?blink|eye_?close|blink)[._:\-\s]?(?:l|left)$/i.test( raw ) ) return 'blinkLeft';
	if ( /(?:eye_?blink|eye_?close|blink)[._:\-\s]?(?:r|right)$/i.test( raw ) ) return 'blinkRight';
	if ( /(?:^|[._:\-\s])(?:eye_?blink|eye_?close|blink)$/i.test( raw ) ) return 'blink';

	if ( /(?:^|[._:\-\s])(?:happy|joy|smile)(?:$|[._:\-\s])/i.test( raw ) ) return 'happy';
	if ( /(?:^|[._:\-\s])(?:angry|anger)(?:$|[._:\-\s])/i.test( raw ) ) return 'angry';
	if ( /(?:^|[._:\-\s])(?:sad|sorrow)(?:$|[._:\-\s])/i.test( raw ) ) return 'sad';
	if ( /(?:^|[._:\-\s])(?:relaxed|fun)(?:$|[._:\-\s])/i.test( raw ) ) return 'relaxed';
	if ( /(?:^|[._:\-\s])(?:surprised|surprise)(?:$|[._:\-\s])/i.test( raw ) ) return 'surprised';

	return null;

}

function _createDefaultLookAt() {

	return {
		type: 'bone',
		offsetFromHeadBone: [ 0, 0.06, 0 ],
		rangeMapHorizontalInner: { inputMaxValue: 90, outputScale: 10 },
		rangeMapHorizontalOuter: { inputMaxValue: 90, outputScale: 10 },
		rangeMapVerticalDown: { inputMaxValue: 90, outputScale: 10 },
		rangeMapVerticalUp: { inputMaxValue: 90, outputScale: 10 }
	};

}

function _parseVRM1Extensions( vrm1, springBoneExt, json ) {

	const rawMeta = vrm1.meta || {};
	const meta = {
		name: rawMeta.name || '',
		version: rawMeta.version || '',
		authors: Array.isArray( rawMeta.authors ) ? rawMeta.authors.slice() : [],
		licenseUrl: rawMeta.licenseUrl || rawMeta.otherLicenseUrl || '',
		licenseName: rawMeta.avatarPermission || '',
		commercialUsage: rawMeta.commercialUsage || '',
		raw: rawMeta
	};

	// Humanoid bones: { [vrmBoneName]: { node: number } }
	const boneNodeIndices = {};
	const humanBones = vrm1.humanoid && vrm1.humanoid.humanBones ? vrm1.humanoid.humanBones : {};
	const boneNames = Object.keys( humanBones );

	for ( let i = 0; i < boneNames.length; i ++ ) {

		const vrmBone = boneNames[ i ];
		const entry = humanBones[ vrmBone ];

		if ( entry && typeof entry.node === 'number' ) {

			const rustyKey = VRM_HUMANOID_BONES[ vrmBone ] || vrmBone;
			boneNodeIndices[ rustyKey ] = entry.node;

		}

	}

	// Expressions: preset + custom
	const expressions = {};
	const exprRoot = vrm1.expressions || {};

	const parseExprGroup = ( groupObj, isCustom ) => {

		if ( ! groupObj || typeof groupObj !== 'object' ) return;

		const keys = Object.keys( groupObj );

		for ( let i = 0; i < keys.length; i ++ ) {

			const rawKey = keys[ i ];
			const def = groupObj[ rawKey ];

			if ( ! def || typeof def !== 'object' ) continue;

			const canonicalKey = isCustom ? rawKey : _normalizeExpressionName( rawKey );
			const rawBinds = Array.isArray( def.morphTargetBinds ) ? def.morphTargetBinds : [];
			const binds = [];

			for ( let b = 0; b < rawBinds.length; b ++ ) {

				const bind = rawBinds[ b ];

				if ( ! bind || typeof bind.node !== 'number' || typeof bind.index !== 'number' ) continue;

				binds.push( {
					node: bind.node,
					index: bind.index,
					weight: Number.isFinite( bind.weight ) ? MathUtils.clamp( bind.weight, 0, 1 ) : 1
				} );

			}

			expressions[ canonicalKey ] = {
				name: rawKey,
				presetName: isCustom ? 'custom' : rawKey,
				isBinary: Boolean( def.isBinary ),
				overrideBlink: def.overrideBlink || 'none',
				overrideLookAt: def.overrideLookAt || 'none',
				overrideMouth: def.overrideMouth || 'none',
				binds,
				materialColorBinds: Array.isArray( def.materialColorBinds ) ? def.materialColorBinds.slice() : [],
				textureTransformBinds: Array.isArray( def.textureTransformBinds ) ? def.textureTransformBinds.slice() : []
			};

		}

	};

	parseExprGroup( exprRoot.preset, false );
	parseExprGroup( exprRoot.custom, true );

	// LookAt
	const rawLookAt = vrm1.lookAt || {};
	const lookAt = {
		type: rawLookAt.type === 'expression' ? 'expression' : 'bone',
		offsetFromHeadBone: _readVec3Array( rawLookAt.offsetFromHeadBone, 0, 0.06, 0 ),
		rangeMapHorizontalInner: {
			inputMaxValue: rawLookAt.rangeMapHorizontalInner?.inputMaxValue ?? 90,
			outputScale: rawLookAt.rangeMapHorizontalInner?.outputScale ?? 10
		},
		rangeMapHorizontalOuter: {
			inputMaxValue: rawLookAt.rangeMapHorizontalOuter?.inputMaxValue ?? 90,
			outputScale: rawLookAt.rangeMapHorizontalOuter?.outputScale ?? 10
		},
		rangeMapVerticalDown: {
			inputMaxValue: rawLookAt.rangeMapVerticalDown?.inputMaxValue ?? 90,
			outputScale: rawLookAt.rangeMapVerticalDown?.outputScale ?? 10
		},
		rangeMapVerticalUp: {
			inputMaxValue: rawLookAt.rangeMapVerticalUp?.inputMaxValue ?? 90,
			outputScale: rawLookAt.rangeMapVerticalUp?.outputScale ?? 10
		}
	};

	// Spring bones (`VRMC_springBone`)
	const springBoneGroups = [];

	if ( springBoneExt && typeof springBoneExt === 'object' ) {

		const rawColliders = Array.isArray( springBoneExt.colliders ) ? springBoneExt.colliders : [];
		const rawColliderGroups = Array.isArray( springBoneExt.colliderGroups ) ? springBoneExt.colliderGroups : [];
		const rawSprings = Array.isArray( springBoneExt.springs ) ? springBoneExt.springs : [];

		for ( let s = 0; s < rawSprings.length; s ++ ) {

			const spring = rawSprings[ s ];

			if ( ! spring || ! Array.isArray( spring.joints ) || spring.joints.length === 0 ) continue;

			const joints = [];
			const jointNodeIndices = [];
			let stiffnessSum = 0;
			let dragSum = 0;
			let gravPowSum = 0;
			let hitRadiusSum = 0;
			let firstGravDir = [ 0, - 1, 0 ];

			for ( let j = 0; j < spring.joints.length; j ++ ) {

				const jt = spring.joints[ j ];

				if ( ! jt || typeof jt.node !== 'number' ) continue;

				const stiffness = Number.isFinite( jt.stiffness ) ? jt.stiffness : 1.0;
				const dragForce = Number.isFinite( jt.dragForce ) ? jt.dragForce : 0.5;
				const gravityPower = Number.isFinite( jt.gravityPower ) ? jt.gravityPower : 0.0;
				const gravityDir = _readVec3Array( jt.gravityDir, 0, - 1, 0 );
				const hitRadius = Number.isFinite( jt.hitRadius ) ? jt.hitRadius : 0.0;

				if ( joints.length === 0 ) firstGravDir = gravityDir;

				joints.push( {
					node: jt.node,
					stiffness,
					dragForce,
					gravityPower,
					gravityDir,
					hitRadius
				} );
				jointNodeIndices.push( jt.node );

				stiffnessSum += stiffness;
				dragSum += dragForce;
				gravPowSum += gravityPower;
				hitRadiusSum += hitRadius;

			}

			if ( joints.length === 0 ) continue;

			// Resolve colliders referenced by this spring's colliderGroups
			const colliders = [];
			const cgIndices = Array.isArray( spring.colliderGroups ) ? spring.colliderGroups : [];

			for ( let c = 0; c < cgIndices.length; c ++ ) {

				const cg = rawColliderGroups[ cgIndices[ c ] ];

				if ( ! cg || ! Array.isArray( cg.colliders ) ) continue;

				for ( let k = 0; k < cg.colliders.length; k ++ ) {

					const colDef = rawColliders[ cg.colliders[ k ] ];

					if ( ! colDef || typeof colDef.node !== 'number' || ! colDef.shape ) continue;

					if ( colDef.shape.sphere ) {

						colliders.push( {
							node: colDef.node,
							type: 'sphere',
							offset: _readVec3Array( colDef.shape.sphere.offset, 0, 0, 0 ),
							radius: Number.isFinite( colDef.shape.sphere.radius ) ? colDef.shape.sphere.radius : 0.05
						} );

					} else if ( colDef.shape.capsule ) {

						colliders.push( {
							node: colDef.node,
							type: 'capsule',
							offset: _readVec3Array( colDef.shape.capsule.offset, 0, 0, 0 ),
							tail: _readVec3Array( colDef.shape.capsule.tail, 0, 0.1, 0 ),
							radius: Number.isFinite( colDef.shape.capsule.radius ) ? colDef.shape.capsule.radius : 0.05
						} );

					}

				}

			}

			const count = joints.length;

			springBoneGroups.push( {
				name: spring.name || `Spring_${ s }`,
				stiffness: stiffnessSum / count,
				dragForce: dragSum / count,
				gravityPower: gravPowSum / count,
				gravityDir: firstGravDir,
				hitRadius: hitRadiusSum / count,
				centerNodeIndex: typeof spring.center === 'number' ? spring.center : null,
				jointNodeIndices,
				rootBoneNodeIndices: [ jointNodeIndices[ 0 ] ],
				joints,
				colliders
			} );

		}

	}

	// Material properties (`VRMC_materials_mtoon`)
	const materialProperties = [];

	if ( json && Array.isArray( json.materials ) ) {

		for ( let i = 0; i < json.materials.length; i ++ ) {

			const matDef = json.materials[ i ];
			const mtoon = matDef && matDef.extensions && matDef.extensions.VRMC_materials_mtoon;

			if ( mtoon ) {

				materialProperties.push( {
					index: i,
					name: matDef.name || '',
					shader: 'VRMC_materials_mtoon',
					mtoon
				} );

			}

		}

	}

	return {
		specVersion: '1.0',
		meta,
		boneNodeIndices,
		expressions,
		springBoneGroups,
		lookAt,
		materialProperties
	};

}

function _parseVRM0Extensions( vrm0 ) {

	const rawMeta = vrm0.meta || {};
	const meta = {
		name: rawMeta.title || rawMeta.name || '',
		version: rawMeta.version || '',
		authors: rawMeta.author ? [ String( rawMeta.author ) ] : [],
		licenseUrl: rawMeta.otherLicenseUrl || '',
		licenseName: rawMeta.licenseName || '',
		commercialUsage: rawMeta.commercialUssageName || rawMeta.commercialUsageName || '',
		raw: rawMeta
	};

	// Humanoid bones: Array<{ bone: string, node: number }>
	const boneNodeIndices = {};
	const rawBones = vrm0.humanoid && Array.isArray( vrm0.humanoid.humanBones ) ? vrm0.humanoid.humanBones : [];

	for ( let i = 0; i < rawBones.length; i ++ ) {

		const entry = rawBones[ i ];

		if ( entry && typeof entry.bone === 'string' && typeof entry.node === 'number' ) {

			const rustyKey = VRM_HUMANOID_BONES[ entry.bone ] || entry.bone;
			boneNodeIndices[ rustyKey ] = entry.node;

		}

	}

	// Expressions (`blendShapeMaster.blendShapeGroups`)
	const expressions = {};
	const groups = vrm0.blendShapeMaster && Array.isArray( vrm0.blendShapeMaster.blendShapeGroups )
		? vrm0.blendShapeMaster.blendShapeGroups
		: [];

	for ( let i = 0; i < groups.length; i ++ ) {

		const grp = groups[ i ];

		if ( ! grp || typeof grp !== 'object' ) continue;

		const presetRaw = typeof grp.presetName === 'string' ? grp.presetName.trim() : '';
		const nameRaw = typeof grp.name === 'string' ? grp.name.trim() : '';
		const usePreset = presetRaw.length > 0 && presetRaw.toLowerCase() !== 'unknown';
		const sourceKey = usePreset ? presetRaw : nameRaw;

		if ( sourceKey.length === 0 ) continue;

		const canonicalKey = _normalizeExpressionName( sourceKey );
		const rawBinds = Array.isArray( grp.binds ) ? grp.binds : [];
		const binds = [];

		for ( let b = 0; b < rawBinds.length; b ++ ) {

			const bind = rawBinds[ b ];

			if ( ! bind || typeof bind.mesh !== 'number' || typeof bind.index !== 'number' ) continue;

			// VRM 0.x blendshape weights are in [0, 100]; normalize to [0, 1]
			const rawW = Number.isFinite( bind.weight ) ? bind.weight : 100;
			const normalizedWeight = rawW > 1 ? MathUtils.clamp( rawW / 100, 0, 1 ) : MathUtils.clamp( rawW, 0, 1 );

			binds.push( {
				mesh: bind.mesh,
				index: bind.index,
				weight: normalizedWeight
			} );

		}

		// Preserve existing bindings if duplicate preset names appear by merging
		if ( expressions[ canonicalKey ] && expressions[ canonicalKey ].binds.length > 0 && binds.length === 0 ) {

			continue;

		}

		expressions[ canonicalKey ] = {
			name: nameRaw || presetRaw,
			presetName: presetRaw || 'unknown',
			isBinary: Boolean( grp.isBinary ),
			overrideBlink: 'none',
			overrideLookAt: 'none',
			overrideMouth: 'none',
			binds,
			materialValues: Array.isArray( grp.materialValues ) ? grp.materialValues.slice() : []
		};

	}

	// LookAt (`firstPerson`)
	const fp = vrm0.firstPerson || {};
	const lookAt = {
		type: fp.lookAtTypeName === 'BlendShape' ? 'expression' : 'bone',
		offsetFromHeadBone: _readVec3Array( fp.firstPersonBoneOffset, 0, 0.06, 0 ),
		rangeMapHorizontalInner: {
			inputMaxValue: fp.lookAtHorizontalInner?.xRange ?? 90,
			outputScale: fp.lookAtHorizontalInner?.yRange ?? 10
		},
		rangeMapHorizontalOuter: {
			inputMaxValue: fp.lookAtHorizontalOuter?.xRange ?? 90,
			outputScale: fp.lookAtHorizontalOuter?.yRange ?? 10
		},
		rangeMapVerticalDown: {
			inputMaxValue: fp.lookAtVerticalDown?.xRange ?? 90,
			outputScale: fp.lookAtVerticalDown?.yRange ?? 10
		},
		rangeMapVerticalUp: {
			inputMaxValue: fp.lookAtVerticalUp?.xRange ?? 90,
			outputScale: fp.lookAtVerticalUp?.yRange ?? 10
		}
	};

	// Secondary animation spring bones (`secondaryAnimation`)
	const springBoneGroups = [];
	const secAnim = vrm0.secondaryAnimation || {};
	const rawBoneGroups = Array.isArray( secAnim.boneGroups ) ? secAnim.boneGroups : [];
	const rawColliderGroups = Array.isArray( secAnim.colliderGroups ) ? secAnim.colliderGroups : [];

	for ( let g = 0; g < rawBoneGroups.length; g ++ ) {

		const bg = rawBoneGroups[ g ];

		if ( ! bg || ! Array.isArray( bg.bones ) || bg.bones.length === 0 ) continue;

		const rootBoneNodeIndices = [];

		for ( let b = 0; b < bg.bones.length; b ++ ) {

			if ( typeof bg.bones[ b ] === 'number' ) {

				rootBoneNodeIndices.push( bg.bones[ b ] );

			}

		}

		if ( rootBoneNodeIndices.length === 0 ) continue;

		// VRM 0.x famously spells stiffness as `stiffiness`; support both spellings cleanly
		const stiffness = Number.isFinite( bg.stiffiness )
			? bg.stiffiness
			: ( Number.isFinite( bg.stiffness ) ? bg.stiffness : 1.0 );
		const dragForce = Number.isFinite( bg.dragForce ) ? bg.dragForce : 0.4;
		const gravityPower = Number.isFinite( bg.gravityPower ) ? bg.gravityPower : 0.0;
		const gravityDir = _readVec3Array( bg.gravityDir, 0, - 1, 0 );
		const hitRadius = Number.isFinite( bg.hitRadius ) ? bg.hitRadius : 0.02;

		const colliders = [];
		const cgIndices = Array.isArray( bg.colliderGroups ) ? bg.colliderGroups : [];

		for ( let c = 0; c < cgIndices.length; c ++ ) {

			const cg = rawColliderGroups[ cgIndices[ c ] ];

			if ( ! cg || typeof cg.node !== 'number' || ! Array.isArray( cg.colliders ) ) continue;

			for ( let k = 0; k < cg.colliders.length; k ++ ) {

				const col = cg.colliders[ k ];

				if ( ! col ) continue;

				colliders.push( {
					node: cg.node,
					type: 'sphere',
					offset: _readVec3Array( col.offset, 0, 0, 0 ),
					radius: Number.isFinite( col.radius ) ? col.radius : 0.05
				} );

			}

		}

		springBoneGroups.push( {
			name: bg.comment || `SpringGroup_${ g }`,
			stiffness,
			dragForce,
			gravityPower,
			gravityDir,
			hitRadius,
			centerNodeIndex: ( typeof bg.center === 'number' && bg.center >= 0 ) ? bg.center : null,
			jointNodeIndices: [],
			rootBoneNodeIndices,
			joints: [],
			colliders
		} );

	}

	const materialProperties = Array.isArray( vrm0.materialProperties )
		? vrm0.materialProperties.map( ( m, index ) => ( {
			index,
			name: m && m.name ? m.name : '',
			shader: m && m.shader ? m.shader : '',
			mtoon: m || null
		} ) )
		: [];

	return {
		specVersion: '0.0',
		meta,
		boneNodeIndices,
		expressions,
		springBoneGroups,
		lookAt,
		materialProperties
	};

}

function _parseGenericGLTF( gltf, json ) {

	const asset = ( json && json.asset ) || ( gltf && gltf.asset ) || {};
	const meta = {
		name: asset.title || ( gltf && gltf.scene && gltf.scene.name ) || '',
		version: asset.version || '',
		authors: asset.copyright ? [ String( asset.copyright ) ] : [],
		licenseUrl: '',
		licenseName: '',
		commercialUsage: '',
		raw: asset
	};

	// Auto-detect humanoid bone node indices from glTF JSON nodes (if present)
	const boneNodeIndices = {};
	const bestScores = {};

	if ( json && Array.isArray( json.nodes ) ) {

		for ( let i = 0; i < json.nodes.length; i ++ ) {

			const nodeDef = json.nodes[ i ];

			if ( ! nodeDef || ! nodeDef.name ) continue;

			const detected = _detectHumanoidBoneKey( nodeDef.name );

			if ( detected && ( bestScores[ detected.key ] === undefined || detected.score > bestScores[ detected.key ] ) ) {

				bestScores[ detected.key ] = detected.score;
				boneNodeIndices[ detected.key ] = i;

			}

		}

	}

	// Auto-detect morph target expressions from glTF JSON mesh targetNames and/or scene morph dictionaries
	const expressions = {};

	const registerMorphBind = ( exprKey, bindSpec ) => {

		if ( ! expressions[ exprKey ] ) {

			expressions[ exprKey ] = {
				name: exprKey,
				presetName: exprKey,
				isBinary: false,
				overrideBlink: 'none',
				overrideLookAt: 'none',
				overrideMouth: 'none',
				binds: []
			};

		}

		expressions[ exprKey ].binds.push( bindSpec );

	};

	if ( json && Array.isArray( json.meshes ) ) {

		for ( let m = 0; m < json.meshes.length; m ++ ) {

			const meshDef = json.meshes[ m ];
			const targetNames = ( meshDef && meshDef.extras && Array.isArray( meshDef.extras.targetNames ) )
				? meshDef.extras.targetNames
				: null;

			if ( ! targetNames ) continue;

			for ( let t = 0; t < targetNames.length; t ++ ) {

				const exprKey = _matchMorphNameToExpressionKey( targetNames[ t ] );

				if ( exprKey ) {

					registerMorphBind( exprKey, { mesh: m, index: t, morphName: targetNames[ t ], weight: 1 } );

				}

			}

		}

	}

	// Also scan scene meshes' morphTargetDictionary when JSON metadata wasn't provided
	const scene = gltf && ( gltf.scene || ( gltf.isObject3D ? gltf : null ) );

	if ( scene && typeof scene.traverse === 'function' && Object.keys( expressions ).length === 0 ) {

		scene.traverse( ( obj ) => {

			if ( ! obj.isMesh || ! obj.morphTargetDictionary ) return;

			const dict = obj.morphTargetDictionary;
			const names = Object.keys( dict );

			for ( let i = 0; i < names.length; i ++ ) {

				const morphName = names[ i ];
				const exprKey = _matchMorphNameToExpressionKey( morphName );

				if ( exprKey ) {

					registerMorphBind( exprKey, { morphName, index: dict[ morphName ], weight: 1 } );

				}

			}

		} );

	}

	return {
		specVersion: 'generic',
		meta,
		boneNodeIndices,
		expressions,
		springBoneGroups: [],
		lookAt: _createDefaultLookAt(),
		materialProperties: []
	};

}

/**
 * Inspects a loaded `gltf` result (`gltf.parser?.json?.extensions`,
 * `gltf.userData?.gltfExtensions`, or `gltf.json?.extensions`) and normalizes
 * VRM 1.0 (`VRMC_vrm` + `VRMC_springBone` + `VRMC_materials_mtoon`), VRM 0.x (`VRM`),
 * or generic Mixamo/GLB metadata into a unified descriptor.
 *
 * @param {Object} gltf - Loaded glTF result from `GLTFLoader` or synthetic glTF descriptor.
 * @return {{
 *   specVersion: ('1.0'|'0.0'|'generic'),
 *   meta: Object,
 *   boneNodeIndices: Object<string, number>,
 *   expressions: Object<string, Object>,
 *   springBoneGroups: Array<Object>,
 *   lookAt: Object,
 *   materialProperties: Array<Object>
 * }} Normalized VRM/character extension data.
 */
function parseVRMExtensions( gltf ) {

	if ( ! gltf || typeof gltf !== 'object' ) {

		return _parseGenericGLTF( null, null );

	}

	const json = ( gltf.parser && gltf.parser.json ) || gltf.json || null;
	const extensions = ( json && json.extensions )
		|| ( gltf.userData && gltf.userData.gltfExtensions )
		|| ( gltf.scene && gltf.scene.userData && gltf.scene.userData.gltfExtensions )
		|| gltf.extensions
		|| {};

	if ( extensions.VRMC_vrm ) {

		return _parseVRM1Extensions( extensions.VRMC_vrm, extensions.VRMC_springBone || null, json );

	}

	if ( extensions.VRM ) {

		return _parseVRM0Extensions( extensions.VRM );

	}

	return _parseGenericGLTF( gltf, json );

}

// -----------------------------------------------------------------------------
// Scene Graph Lookup, Bone Resolution, Spring Chains & Hair Material Upgrade
// -----------------------------------------------------------------------------

function _buildSceneLookups( gltf, root, json ) {

	const nodeByIndex = new Map();
	const meshesByIndex = new Map();
	const materialByIndex = new Map();
	const objectsByName = new Map();
	const meshesByName = new Map();
	const allObjects = [];
	const allBones = [];
	const morphMeshes = [];

	const addMeshToIndex = ( meshIdx, meshObj ) => {

		let list = meshesByIndex.get( meshIdx );

		if ( ! list ) {

			list = [];
			meshesByIndex.set( meshIdx, list );

		}

		if ( ! list.includes( meshObj ) ) {

			list.push( meshObj );

		}

	};

	const collectMeshesFromObject = ( obj, out ) => {

		if ( ! obj ) return;

		if ( obj.isMesh ) {

			out.push( obj );
			return;

		}

		if ( Array.isArray( obj.children ) ) {

			for ( let i = 0; i < obj.children.length; i ++ ) {

				if ( obj.children[ i ].isMesh ) {

					out.push( obj.children[ i ] );

				}

			}

		}

	};

	// 1. Exact GLTFLoader parser associations
	const associations = gltf && gltf.parser && gltf.parser.associations;

	if ( associations && typeof associations.forEach === 'function' ) {

		associations.forEach( ( assoc, obj ) => {

			if ( ! assoc || ! obj ) return;

			if ( typeof assoc.nodes === 'number' && obj.isObject3D ) {

				nodeByIndex.set( assoc.nodes, obj );

			}

			if ( typeof assoc.meshes === 'number' && obj.isMesh ) {

				addMeshToIndex( assoc.meshes, obj );

			}

			if ( typeof assoc.materials === 'number' && obj.isMaterial ) {

				materialByIndex.set( assoc.materials, obj );

			}

		} );

	}

	// 2. Optional direct synthetic arrays (`gltf.nodes`, `gltf.meshes`)
	if ( gltf && Array.isArray( gltf.nodes ) ) {

		for ( let i = 0; i < gltf.nodes.length; i ++ ) {

			const n = gltf.nodes[ i ];

			if ( n && n.isObject3D && ! nodeByIndex.has( i ) ) {

				nodeByIndex.set( i, n );

			}

		}

	}

	if ( gltf && Array.isArray( gltf.meshes ) ) {

		for ( let i = 0; i < gltf.meshes.length; i ++ ) {

			const m = gltf.meshes[ i ];

			if ( m ) {

				const resolved = [];
				collectMeshesFromObject( m, resolved );

				for ( let j = 0; j < resolved.length; j ++ ) {

					addMeshToIndex( i, resolved[ j ] );

				}

			}

		}

	}

	// 3. Traverse scene graph
	root.traverse( ( obj ) => {

		allObjects.push( obj );

		if ( obj.isBone ) allBones.push( obj );

		if ( obj.userData ) {

			if ( typeof obj.userData.gltfNodeIndex === 'number' && ! nodeByIndex.has( obj.userData.gltfNodeIndex ) ) {

				nodeByIndex.set( obj.userData.gltfNodeIndex, obj );

			} else if ( typeof obj.userData.nodeIndex === 'number' && ! nodeByIndex.has( obj.userData.nodeIndex ) ) {

				nodeByIndex.set( obj.userData.nodeIndex, obj );

			}

		}

		if ( obj.name ) {

			let list = objectsByName.get( obj.name );

			if ( ! list ) {

				list = [];
				objectsByName.set( obj.name, list );

			}

			list.push( obj );

			if ( obj.isMesh ) {

				let mList = meshesByName.get( obj.name );

				if ( ! mList ) {

					mList = [];
					meshesByName.set( obj.name, mList );

				}

				mList.push( obj );

			}

		}

		if ( obj.isMesh && Array.isArray( obj.morphTargetInfluences ) && obj.morphTargetInfluences.length > 0 ) {

			morphMeshes.push( obj );

		}

	} );

	// 4. Fallback name resolution from `json.nodes` & `json.meshes`
	if ( json && Array.isArray( json.nodes ) ) {

		for ( let i = 0; i < json.nodes.length; i ++ ) {

			const nodeDef = json.nodes[ i ];

			if ( ! nodeDef ) continue;

			let resolvedObj = nodeByIndex.get( i ) || null;

			if ( ! resolvedObj && nodeDef.name ) {

				const candidates = objectsByName.get( nodeDef.name );

				if ( candidates && candidates.length > 0 ) {

					resolvedObj = candidates[ 0 ];
					nodeByIndex.set( i, resolvedObj );

				} else {

					// GLTFLoader sanitizes spaces/colons/periods to underscores in unique names
					const sanitized = nodeDef.name.replace( /[\s.:/[\]]/g, '_' );
					const altCandidates = objectsByName.get( sanitized );

					if ( altCandidates && altCandidates.length > 0 ) {

						resolvedObj = altCandidates[ 0 ];
						nodeByIndex.set( i, resolvedObj );

					}

				}

			}

			if ( resolvedObj && typeof nodeDef.mesh === 'number' ) {

				const prims = [];
				collectMeshesFromObject( resolvedObj, prims );

				for ( let p = 0; p < prims.length; p ++ ) {

					addMeshToIndex( nodeDef.mesh, prims[ p ] );

				}

			}

		}

	}

	if ( json && Array.isArray( json.meshes ) ) {

		for ( let i = 0; i < json.meshes.length; i ++ ) {

			if ( meshesByIndex.has( i ) ) continue;

			const meshDef = json.meshes[ i ];

			if ( meshDef && meshDef.name ) {

				const mCandidates = meshesByName.get( meshDef.name );

				if ( mCandidates && mCandidates.length > 0 ) {

					for ( let j = 0; j < mCandidates.length; j ++ ) {

						addMeshToIndex( i, mCandidates[ j ] );

					}

				} else {

					const oCandidates = objectsByName.get( meshDef.name );

					if ( oCandidates && oCandidates.length > 0 ) {

						const prims = [];
						collectMeshesFromObject( oCandidates[ 0 ], prims );

						for ( let j = 0; j < prims.length; j ++ ) {

							addMeshToIndex( i, prims[ j ] );

						}

					}

				}

			}

		}

	}

	return {
		nodeByIndex,
		meshesByIndex,
		materialByIndex,
		objectsByName,
		meshesByName,
		allObjects,
		allBones,
		morphMeshes
	};

}

function _isSpringJointCandidate( obj ) {

	if ( ! obj || ! obj.isObject3D ) return false;
	if ( obj.isMesh || obj.isLight || obj.isCamera ) return false;
	if ( obj.userData && obj.userData.isVRMColliderProxy ) return false;
	return true;

}

function _expandVRM0SpringChains( rootObj ) {

	const chains = [];

	const walk = ( current, chain ) => {

		const nextChain = chain.concat( [ current ] );
		const children = [];

		for ( let i = 0; i < current.children.length; i ++ ) {

			if ( _isSpringJointCandidate( current.children[ i ] ) ) {

				children.push( current.children[ i ] );

			}

		}

		if ( children.length === 0 ) {

			if ( nextChain.length >= 2 ) {

				chains.push( nextChain );

			}

			return;

		}

		if ( children.length === 1 ) {

			walk( children[ 0 ], nextChain );
			return;

		}

		// Branching joint: finalize current stem if >= 2 bones, then start a clean chain per branch
		if ( nextChain.length >= 2 ) {

			chains.push( nextChain );

			for ( let i = 0; i < children.length; i ++ ) {

				walk( children[ i ], [] );

			}

		} else {

			// Immediate branching at root: each child becomes its own chain starting from child if deep, else [root, child]
			for ( let i = 0; i < children.length; i ++ ) {

				const child = children[ i ];
				const hasGrandchild = child.children.some( _isSpringJointCandidate );

				if ( hasGrandchild ) {

					walk( child, [] );

				} else {

					chains.push( [ current, child ] );

				}

			}

		}

	};

	walk( rootObj, [] );
	return chains;

}

function _detectGenericSpringBoneChains( allObjects, mappedBoneSet ) {

	const chains = [];
	const claimed = new Set();

	for ( let i = 0; i < allObjects.length; i ++ ) {

		const obj = allObjects[ i ];

		if ( ! _isSpringJointCandidate( obj ) ) continue;
		if ( mappedBoneSet.has( obj ) || claimed.has( obj ) ) continue;
		if ( ! obj.name || ! _SECONDARY_SPRING_NAME_RE.test( obj.name ) ) continue;

		// Only start from root of a secondary chain (parent is not itself a matching secondary chain bone)
		if ( obj.parent && obj.parent.name && _SECONDARY_SPRING_NAME_RE.test( obj.parent.name ) && ! mappedBoneSet.has( obj.parent ) ) {

			continue;

		}

		const expanded = _expandVRM0SpringChains( obj );

		for ( let c = 0; c < expanded.length; c ++ ) {

			const boneChain = expanded[ c ];

			if ( boneChain.length >= 2 ) {

				chains.push( { name: obj.name, bones: boneChain } );

				for ( let b = 0; b < boneChain.length; b ++ ) {

					claimed.add( boneChain[ b ] );

				}

			}

		}

	}

	return chains;

}

function _isHairMeshOrMaterial( mesh, material, vrmHairMatNames, options ) {

	if ( options && typeof options.predicate === 'function' ) {

		return Boolean( options.predicate( mesh, material ) );

	}

	if ( material && material.userData && material.userData.role === 'hair' ) {

		return true;

	}

	const matName = ( material && material.name ) ? String( material.name ) : '';
	const meshName = ( mesh && mesh.name ) ? String( mesh.name ) : '';
	const parentName = ( mesh && mesh.parent && mesh.parent.name ) ? String( mesh.parent.name ) : '';

	if ( Array.isArray( options?.materialNames ) && options.materialNames.includes( matName ) ) {

		return true;

	}

	if ( Array.isArray( options?.meshNames ) && options.meshNames.includes( meshName ) ) {

		return true;

	}

	if ( matName && vrmHairMatNames && vrmHairMatNames.has( matName ) ) {

		return true;

	}

	// Reject eye/brow/lash/mouth false positives unless explicitly matched above
	if ( _NON_HAIR_NAME_RE.test( matName ) || _NON_HAIR_NAME_RE.test( meshName ) ) {

		return false;

	}

	return _HAIR_NAME_RE.test( matName ) || _HAIR_NAME_RE.test( meshName ) || _HAIR_NAME_RE.test( parentName );

}

function _buildHairUpgradeInfo( mesh, oldMat, mtoonMap ) {

	const baseColor = ( oldMat && oldMat.color && oldMat.color.isColor )
		? oldMat.color.clone()
		: new Color( 0x3b2820 );

	const rootColor = baseColor.clone().multiplyScalar( 0.55 );
	const tipColor = baseColor.clone().lerp( _cWhite, 0.16 );

	return {
		color: baseColor,
		baseColor,
		rootColor,
		tipColor,
		map: ( oldMat && oldMat.map ) || null,
		normalMap: ( oldMat && oldMat.normalMap ) || null,
		alphaMap: ( oldMat && oldMat.alphaMap ) || null,
		roughnessMap: ( oldMat && oldMat.roughnessMap ) || null,
		emissiveMap: ( oldMat && oldMat.emissiveMap ) || null,
		side: ( oldMat && oldMat.side !== undefined ) ? oldMat.side : DoubleSide,
		transparent: Boolean( oldMat && oldMat.transparent ),
		alphaTest: ( oldMat && Number.isFinite( oldMat.alphaTest ) ) ? oldMat.alphaTest : 0,
		opacity: ( oldMat && Number.isFinite( oldMat.opacity ) ) ? oldMat.opacity : 1,
		name: ( oldMat && oldMat.name ) || mesh.name || 'Hair',
		material: oldMat,
		mesh,
		mtoon: ( oldMat && oldMat.name && mtoonMap ) ? ( mtoonMap.get( oldMat.name ) || null ) : null
	};

}

function _preserveMaterialAppearance( nextMat, oldMat, options, wasTemplateMaterial ) {

	if ( ! nextMat || ! oldMat ) return;

	const preserveColor = options.preserveColor !== false;
	const preserveTextures = options.preserveTextures !== false;

	if ( preserveColor && oldMat.color && oldMat.color.isColor ) {

		if ( wasTemplateMaterial ) {

			if ( nextMat.color && nextMat.color.isColor ) {

				nextMat.color.copy( oldMat.color );

			}

			if (
				nextMat.userData &&
				nextMat.userData.hairUniforms &&
				nextMat.userData.hairUniforms.baseColor &&
				nextMat.userData.hairUniforms.baseColor.value &&
				nextMat.userData.hairUniforms.baseColor.value.isColor
			) {

				nextMat.userData.hairUniforms.baseColor.value.copy( oldMat.color );

			}

		}

	}

	if ( preserveTextures ) {

		const hasCustomColorNode = Boolean( nextMat.colorNode );

		if ( ! hasCustomColorNode && ! nextMat.map && oldMat.map && 'map' in nextMat ) {

			nextMat.map = oldMat.map;

		}

		if ( ! nextMat.normalMap && oldMat.normalMap && 'normalMap' in nextMat ) {

			nextMat.normalMap = oldMat.normalMap;

		}

		if ( ! nextMat.alphaMap && oldMat.alphaMap && 'alphaMap' in nextMat ) {

			nextMat.alphaMap = oldMat.alphaMap;

		}

		if ( wasTemplateMaterial ) {

			if ( oldMat.alphaTest > 0 && nextMat.alphaTest === 0 ) {

				nextMat.alphaTest = oldMat.alphaTest;

			}

			if ( oldMat.transparent && ! nextMat.transparent ) {

				nextMat.transparent = true;
				nextMat.opacity = oldMat.opacity;

			}

		}

	}

	nextMat.needsUpdate = true;

}

/**
 * Standalone utility to upgrade hair/groom materials on any VRM or GLB character scene
 * while preserving original base albedo colors and textures.
 *
 * Accepts either a factory callback `( info, mesh, oldMaterial ) => Material` (compatible
 * directly with Rusty3JS's `createAnisotropicHairMaterial`) or a template `Material` instance.
 *
 * @param {Object3D} root - Character root scene or `VRMCharacterHandle`.
 * @param {(Function|Material)} materialOrFactory - Material factory `( info ) => Material` or template `Material`.
 * @param {Object} [options={}] - Upgrade options (`preserveColor`, `preserveTextures`, `predicate`, `materialNames`, `meshNames`, `uniquePerMesh`, `clone`, `disposeOld`, `vrmMaterialProperties`).
 * @return {{upgradedMeshes: Array<Mesh>, upgradedMaterials: Array<Material>, replacedMaterials: Array<Material>, count: number}} Upgrade summary.
 */
function upgradeVRMHairMaterials( root, materialOrFactory, options = {} ) {

	const targetRoot = ( root && root.isVRMCharacter && root.root ) ? root.root : root;

	if ( ! targetRoot || typeof targetRoot.traverse !== 'function' ) {

		throw new Error( 'upgradeVRMHairMaterials: a valid Object3D root or VRMCharacterHandle is required.' );

	}

	const isFactory = typeof materialOrFactory === 'function';
	const isTemplate = Boolean( materialOrFactory && materialOrFactory.isMaterial );

	if ( ! isFactory && ! isTemplate ) {

		throw new Error( 'upgradeVRMHairMaterials: materialOrFactory must be a Material instance or factory function.' );

	}

	const vrmProps = Array.isArray( options.vrmMaterialProperties )
		? options.vrmMaterialProperties
		: ( ( root && root.parsed && Array.isArray( root.parsed.materialProperties ) ) ? root.parsed.materialProperties : [] );

	const vrmHairMatNames = new Set();
	const mtoonMap = new Map();

	for ( let i = 0; i < vrmProps.length; i ++ ) {

		const entry = vrmProps[ i ];

		if ( entry && entry.name ) {

			mtoonMap.set( entry.name, entry.mtoon || entry );

			if ( _HAIR_NAME_RE.test( entry.name ) && ! _NON_HAIR_NAME_RE.test( entry.name ) ) {

				vrmHairMatNames.add( entry.name );

			}

		}

	}

	const uniquePerMesh = Boolean( options.uniquePerMesh );
	const shouldCloneTemplate = options.clone !== false;
	const cache = new Map();
	const upgradedMeshes = [];
	const upgradedMaterials = [];
	const replacedMaterials = [];
	const replacedSet = new Set();
	const upgradedSet = new Set();

	const resolveReplacement = ( mesh, oldMat ) => {

		if ( ! uniquePerMesh && oldMat && cache.has( oldMat ) ) {

			return cache.get( oldMat );

		}

		let nextMat = null;

		if ( isFactory ) {

			const info = _buildHairUpgradeInfo( mesh, oldMat, mtoonMap );
			nextMat = materialOrFactory( info, mesh, oldMat );

		} else {

			nextMat = shouldCloneTemplate ? materialOrFactory.clone() : materialOrFactory;

		}

		if ( ! nextMat || ! nextMat.isMaterial ) return null;

		_preserveMaterialAppearance( nextMat, oldMat, options, isTemplate );

		if ( ! uniquePerMesh && oldMat ) {

			cache.set( oldMat, nextMat );

		}

		if ( ! upgradedSet.has( nextMat ) ) {

			upgradedSet.add( nextMat );
			upgradedMaterials.push( nextMat );

		}

		if ( oldMat && ! replacedSet.has( oldMat ) ) {

			replacedSet.add( oldMat );
			replacedMaterials.push( oldMat );

		}

		return nextMat;

	};

	targetRoot.traverse( ( obj ) => {

		if ( ! obj.isMesh || ! obj.material ) return;

		if ( Array.isArray( obj.material ) ) {

			let changed = false;
			const nextArr = obj.material.slice();

			for ( let i = 0; i < nextArr.length; i ++ ) {

				const oldMat = nextArr[ i ];

				if ( ! _isHairMeshOrMaterial( obj, oldMat, vrmHairMatNames, options ) ) continue;

				const nextMat = resolveReplacement( obj, oldMat );

				if ( nextMat ) {

					nextArr[ i ] = nextMat;
					changed = true;

				}

			}

			if ( changed ) {

				obj.material = nextArr;
				upgradedMeshes.push( obj );

			}

		} else if ( _isHairMeshOrMaterial( obj, obj.material, vrmHairMatNames, options ) ) {

			const nextMat = resolveReplacement( obj, obj.material );

			if ( nextMat ) {

				obj.material = nextMat;
				upgradedMeshes.push( obj );

			}

		}

	} );

	if ( options.disposeOld === true ) {

		for ( let i = 0; i < replacedMaterials.length; i ++ ) {

			if ( typeof replacedMaterials[ i ].dispose === 'function' ) {

				replacedMaterials[ i ].dispose();

			}

		}

	}

	return {
		upgradedMeshes,
		upgradedMaterials,
		replacedMaterials,
		count: upgradedMeshes.length
	};

}

// -----------------------------------------------------------------------------
// Deterministic Pure-Time Auto-Blink
// -----------------------------------------------------------------------------

function _hashUnit( n, seed ) {

	let h = ( Math.imul( n | 0, 374761393 ) ^ Math.imul( seed | 0, 668265263 ) ) >>> 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 ) >>> 0;
	return ( ( h ^ ( h >>> 16 ) ) >>> 0 ) / 4294967296;

}

function _blinkPulse( localT, duration ) {

	if ( localT <= 0 || localT >= duration ) return 0;

	const closeDur = duration * 0.36;

	if ( localT < closeDur ) {

		const u = localT / closeDur;
		return Math.sin( u * Math.PI * 0.5 );

	}

	const u = ( localT - closeDur ) / ( duration - closeDur );
	return Math.cos( u * Math.PI * 0.5 );

}

function _evaluateDeterministicBlink( timeSeconds, config ) {

	const t = Number.isFinite( timeSeconds ) ? Math.max( 0, timeSeconds ) : 0;
	const interval = Math.max( 0.6, ( config && Number.isFinite( config.interval ) ) ? config.interval : 3.6 );
	const duration = Math.max( 0.06, ( config && Number.isFinite( config.duration ) ) ? config.duration : 0.16 );
	const seed = ( config && Number.isFinite( config.seed ) ) ? config.seed : 42;
	const doubleChance = ( config && Number.isFinite( config.doubleBlinkChance ) ) ? config.doubleBlinkChance : 0.18;

	const slot = Math.floor( t / interval );
	const slotStart = slot * interval;
	const jitter = _hashUnit( slot * 3 + 1, seed );
	const blinkStart = slotStart + interval * ( 0.25 + jitter * 0.45 );

	let weight = _blinkPulse( t - blinkStart, duration );

	if ( _hashUnit( slot * 3 + 2, seed ) < doubleChance ) {

		const secondStart = blinkStart + duration + 0.08;
		const secondWeight = _blinkPulse( t - secondStart, duration * 0.9 );
		if ( secondWeight > weight ) weight = secondWeight;

	}

	return MathUtils.clamp( weight, 0, 1 );

}

// -----------------------------------------------------------------------------
// VRM Character Handle Builder
// -----------------------------------------------------------------------------

function _measureCharacterHeight( root, bones ) {

	root.updateMatrixWorld( true );
	_box.setFromObject( root );

	if ( ! _box.isEmpty() ) {

		_box.getSize( _vSize );

		if ( Number.isFinite( _vSize.y ) && _vSize.y > 1e-4 ) {

			return { height: _vSize.y, minY: _box.min.y };

		}

	}

	// Fallback for skeleton-only synthetic scenes without mesh geometry
	if ( bones.head && ( bones.footL || bones.footR || bones.hips ) ) {

		bones.head.getWorldPosition( _vHeadPos );
		const lowBone = bones.footL || bones.footR || bones.hips;
		lowBone.getWorldPosition( _vFootPos );
		const dist = Math.abs( _vHeadPos.y - _vFootPos.y );

		if ( dist > 1e-4 ) {

			return { height: dist * 1.12, minY: Math.min( _vHeadPos.y, _vFootPos.y ) };

		}

	}

	return { height: 0, minY: 0 };

}

/**
 * Wraps any loaded `gltf` result (from `GLTFLoader` or a synthetic test scene) into
 * a full Rusty3JS character handle with mapped humanoid bones, VRM 0.x/1.0 & generic
 * facial expression / viseme controls, deterministic `SpringChain` hair/cloth physics,
 * lip-sync integration, and hair material upgrading.
 *
 * @param {Object} gltf - Loaded glTF object (`{ scene, parser, userData, json, animations }`) or bare `Object3D`.
 * @param {Object} [options={}] - Character adapter options.
 * @param {boolean} [options.faceForward=false] - When `true`, rotates VRM 0.x characters (`-Z` forward) by `Math.PI` around Y to face `+Z`.
 * @param {(number|boolean|null)} [options.normalizeHeight=null] - Target standing height in meters (`true` defaults to `1.72`).
 * @param {boolean} [options.groundToFloor=true] - Aligns lowest bounding point to `y = 0` when `normalizeHeight` is set.
 * @param {number} [options.substepHz=240] - Physics substep rate for created `SpringChain` solvers.
 * @param {number} [options.stiffnessScale=1.0] - Global scale multiplier for VRM spring bone stiffness.
 * @param {number} [options.gravityScale=1.0] - Global scale multiplier for VRM spring bone gravity.
 * @param {boolean} [options.autoDetectSpringBones=true] - Enables conservative hair/skirt spring chain auto-detection on generic GLB rigs.
 * @param {?Object} [options.lipSync=null] - Optional default `LipSyncTrack` evaluated during `handle.evaluate( t )`.
 * @param {(boolean|Object)} [options.autoBlink=false] - Optional default auto-blink setting for `handle.evaluate( t )`.
 * @return {Object} Full Rusty3JS `VRMCharacterHandle`.
 */
function createVRMCharacterHandle( gltf, options = {} ) {

	if ( ! gltf || typeof gltf !== 'object' ) {

		throw new Error( 'VRMCharacterLoader: gltf object with a scene is required.' );

	}

	const root = gltf.scene || ( gltf.isObject3D ? gltf : null );

	if ( ! root || ! root.isObject3D ) {

		throw new Error( 'VRMCharacterLoader: gltf.scene must be a valid THREE.Object3D.' );

	}

	const json = ( gltf.parser && gltf.parser.json ) || gltf.json || null;
	const parsed = parseVRMExtensions( gltf );
	const lookups = _buildSceneLookups( gltf, root, json );

	// 1. Resolve humanoid bones (VRM extension indices first, then scene auto-detection fallback)
	const bones = {};
	const boneKeys = Object.keys( parsed.boneNodeIndices );

	for ( let i = 0; i < boneKeys.length; i ++ ) {

		const key = boneKeys[ i ];
		const nodeIdx = parsed.boneNodeIndices[ key ];
		const obj = lookups.nodeByIndex.get( nodeIdx );

		if ( obj ) {

			bones[ key ] = obj;

		}

	}

	// Fill any missing humanoid bones by scanning the scene graph (essential for Mixamo / generic / synthetic rigs)
	const sceneScores = {};

	for ( let i = 0; i < lookups.allObjects.length; i ++ ) {

		const obj = lookups.allObjects[ i ];

		if ( ! obj.name || obj.isMesh || obj.isLight || obj.isCamera ) continue;

		const detected = _detectHumanoidBoneKey( obj.name );

		if ( ! detected ) continue;
		if ( bones[ detected.key ] && sceneScores[ detected.key ] === undefined ) continue; // Already explicitly bound by VRM

		const score = detected.score + ( obj.isBone ? 120 : 0 );

		if ( sceneScores[ detected.key ] === undefined || score > sceneScores[ detected.key ] ) {

			sceneScores[ detected.key ] = score;
			bones[ detected.key ] = obj;

		}

	}

	// Mirror eye aliases (`eyeL` <-> `leftEye`, `eyeR` <-> `rightEye`) and chest fallback
	if ( bones.eyeL && ! bones.leftEye ) bones.leftEye = bones.eyeL;
	if ( bones.leftEye && ! bones.eyeL ) bones.eyeL = bones.leftEye;
	if ( bones.eyeR && ! bones.rightEye ) bones.rightEye = bones.eyeR;
	if ( bones.rightEye && ! bones.eyeR ) bones.eyeR = bones.rightEye;
	if ( ! bones.chest && bones.upperChest ) bones.chest = bones.upperChest;

	const face = {
		eyeL: bones.eyeL || null,
		eyeR: bones.eyeR || null,
		jawPivot: bones.jaw || null
	};

	// 2. Apply VRM 0.x face-forward (`-Z` -> `+Z`) & optional height normalization BEFORE rest-pose capture
	if ( options.faceForward === true && parsed.specVersion === '0.0' && ! root.userData._vrmFaceForwardApplied ) {

		root.rotation.y += Math.PI;
		root.userData._vrmFaceForwardApplied = true;
		root.updateMatrixWorld( true );

	}

	let measured = _measureCharacterHeight( root, bones );

	if ( options.normalizeHeight ) {

		const targetHeight = typeof options.normalizeHeight === 'number' && options.normalizeHeight > 0
			? options.normalizeHeight
			: 1.72;

		if ( measured.height > 1e-4 ) {

			const scaleFactor = targetHeight / measured.height;
			root.scale.multiplyScalar( scaleFactor );
			root.updateMatrixWorld( true );

			if ( options.groundToFloor !== false ) {

				measured = _measureCharacterHeight( root, bones );
				root.position.y -= measured.minY;
				root.updateMatrixWorld( true );

			}

			measured = _measureCharacterHeight( root, bones );

		}

	}

	const height = measured.height;

	// 3. Resolve expression & viseme morph target bindings
	const expressionRegistry = new Map();
	const controlledMorphSlots = new Map(); // Mesh -> Set<number>

	const registerControlledSlot = ( mesh, index ) => {

		let set = controlledMorphSlots.get( mesh );

		if ( ! set ) {

			set = new Set();
			controlledMorphSlots.set( mesh, set );

		}

		set.add( index );

	};

	const addResolvedExpression = ( key, metaDef, resolvedBinds ) => {

		if ( resolvedBinds.length === 0 ) return;

		let entry = expressionRegistry.get( key );

		if ( ! entry ) {

			entry = {
				name: ( metaDef && metaDef.name ) || key,
				presetName: ( metaDef && metaDef.presetName ) || key,
				isBinary: Boolean( metaDef && metaDef.isBinary ),
				overrideBlink: ( metaDef && metaDef.overrideBlink ) || 'none',
				overrideLookAt: ( metaDef && metaDef.overrideLookAt ) || 'none',
				overrideMouth: ( metaDef && metaDef.overrideMouth ) || 'none',
				binds: []
			};
			expressionRegistry.set( key, entry );

		}

		for ( let i = 0; i < resolvedBinds.length; i ++ ) {

			const rb = resolvedBinds[ i ];
			const exists = entry.binds.some( ( b ) => b.mesh === rb.mesh && b.index === rb.index );

			if ( ! exists ) {

				entry.binds.push( rb );
				registerControlledSlot( rb.mesh, rb.index );

			}

		}

	};

	// 3a. Bind explicit expressions from VRM 1.0 / VRM 0.x / parsed metadata
	const parsedExprKeys = Object.keys( parsed.expressions );

	for ( let i = 0; i < parsedExprKeys.length; i ++ ) {

		const exprKey = parsedExprKeys[ i ];
		const exprDef = parsed.expressions[ exprKey ];
		const resolvedBinds = [];

		for ( let b = 0; b < exprDef.binds.length; b ++ ) {

			const bind = exprDef.binds[ b ];
			const candidateMeshes = [];

			if ( typeof bind.node === 'number' ) {

				// VRM 1.0 binds target a glTF node (which may be a Mesh or multi-primitive Group)
				const nodeObj = lookups.nodeByIndex.get( bind.node );

				if ( nodeObj ) {

					if ( nodeObj.isMesh ) {

						candidateMeshes.push( nodeObj );

					} else {

						for ( let c = 0; c < nodeObj.children.length; c ++ ) {

							if ( nodeObj.children[ c ].isMesh ) {

								candidateMeshes.push( nodeObj.children[ c ] );

							}

						}

					}

				}

			} else if ( typeof bind.mesh === 'number' ) {

				// VRM 0.x binds target a glTF mesh index
				const meshList = lookups.meshesByIndex.get( bind.mesh );

				if ( meshList && meshList.length > 0 ) {

					for ( let m = 0; m < meshList.length; m ++ ) {

						candidateMeshes.push( meshList[ m ] );

					}

				} else if ( bind.mesh >= 0 && bind.mesh < lookups.morphMeshes.length ) {

					candidateMeshes.push( lookups.morphMeshes[ bind.mesh ] );

				}

			} else if ( typeof bind.morphName === 'string' ) {

				for ( let m = 0; m < lookups.morphMeshes.length; m ++ ) {

					const mm = lookups.morphMeshes[ m ];

					if ( mm.morphTargetDictionary && mm.morphTargetDictionary[ bind.morphName ] !== undefined ) {

						candidateMeshes.push( mm );

					}

				}

			}

			for ( let m = 0; m < candidateMeshes.length; m ++ ) {

				const mesh = candidateMeshes[ m ];

				if ( ! mesh || ! Array.isArray( mesh.morphTargetInfluences ) ) continue;

				const idx = ( typeof bind.index === 'number' )
					? bind.index
					: ( mesh.morphTargetDictionary ? mesh.morphTargetDictionary[ bind.morphName ] : - 1 );

				if ( idx >= 0 && idx < mesh.morphTargetInfluences.length ) {

					resolvedBinds.push( {
						mesh,
						index: idx,
						weight: Number.isFinite( bind.weight ) ? bind.weight : 1
					} );

				}

			}

		}

		addResolvedExpression( exprKey, exprDef, resolvedBinds );

	}

	// 3b. Auto-bind any remaining morph targets from `morphMeshes` (covers Mixamo/RPM/ARKit + VRM 0.x `surprised`)
	const explicitExpressionKeys = new Set( expressionRegistry.keys() );
	const oculusConsonantBinds = new Map();

	const getAliasPriority = ( exprKey, morphName ) => {

		const mapEntry = VRM_EXPRESSION_MAP[ exprKey ];
		if ( ! mapEntry ) return 999;

		const lower = morphName.trim().toLowerCase();
		const compact = lower.replace( /[^a-z0-9]/g, '' );

		for ( let a = 0; a < mapEntry.aliases.length; a ++ ) {

			const aliasLower = mapEntry.aliases[ a ].toLowerCase();
			if ( lower === aliasLower ) return a;
			if ( aliasLower.length >= 2 && compact === aliasLower.replace( /[^a-z0-9]/g, '' ) ) return a + 50;

		}

		return 500;

	};

	for ( let m = 0; m < lookups.morphMeshes.length; m ++ ) {

		const mesh = lookups.morphMeshes[ m ];
		const dict = mesh.morphTargetDictionary;

		if ( ! dict ) continue;

		const morphNames = Object.keys( dict );
		const bestPerMesh = new Map();

		for ( let i = 0; i < morphNames.length; i ++ ) {

			const morphName = morphNames[ i ];
			const index = dict[ morphName ];

			if ( index < 0 || index >= mesh.morphTargetInfluences.length ) continue;

			const matchedKey = _matchMorphNameToExpressionKey( morphName );

			if ( matchedKey && ! explicitExpressionKeys.has( matchedKey ) ) {

				const priority = getAliasPriority( matchedKey, morphName );
				const prev = bestPerMesh.get( matchedKey );

				if ( ! prev || priority < prev.priority ) {

					bestPerMesh.set( matchedKey, { index, priority } );

				}

			}

			// Direct Oculus consonant viseme detection (e.g. `viseme_PP`, `viseme_SS`, `PP`)
			for ( let c = 0; c < _OCULUS_CONSONANT_VISEMES.length; c ++ ) {

				const code = _OCULUS_CONSONANT_VISEMES[ c ];
				const low = morphName.toLowerCase();

				if ( low === code.toLowerCase() || low === `viseme_${ code.toLowerCase() }` || low === `vrc.v_${ code.toLowerCase() }` ) {

					let list = oculusConsonantBinds.get( code );

					if ( ! list ) {

						list = [];
						oculusConsonantBinds.set( code, list );

					}

					list.push( { mesh, index, weight: 1 } );
					registerControlledSlot( mesh, index );

				}

			}

		}

		bestPerMesh.forEach( ( best, matchedKey ) => {

			addResolvedExpression( matchedKey, { name: matchedKey, presetName: matchedKey }, [ { mesh, index: best.index, weight: 1 } ] );

		} );

	}

	const expressions = Array.from( expressionRegistry.keys() );

	// 4. Build deterministic `SpringChain` hair/cloth solvers + dynamic bone-attached colliders
	const springChains = [];
	const colliderProxies = [];
	const substepHz = options.substepHz ?? 240;
	const stiffnessScale = options.stiffnessScale ?? 1.0;
	const gravityScale = options.gravityScale ?? 1.0;

	const buildCollidersForGroup = ( group ) => {

		const resolvedColliders = [];
		const hitRadius = Math.max( 0, group.hitRadius || 0 );

		for ( let i = 0; i < group.colliders.length; i ++ ) {

			const col = group.colliders[ i ];
			const colNode = lookups.nodeByIndex.get( col.node );

			if ( ! colNode ) continue;

			const effRadius = Math.max( 0.001, ( col.radius || 0.05 ) + hitRadius );
			const off = col.offset || [ 0, 0, 0 ];

			if ( col.type === 'capsule' && Array.isArray( col.tail ) ) {

				// Represent capsule collider cleanly with 3 bone-attached sphere proxies (head, mid, tail)
				const tail = col.tail;
				const fracs = [ 0, 0.5, 1.0 ];

				for ( let f = 0; f < fracs.length; f ++ ) {

					const t = fracs[ f ];
					const px = MathUtils.lerp( off[ 0 ], tail[ 0 ], t );
					const py = MathUtils.lerp( off[ 1 ], tail[ 1 ], t );
					const pz = MathUtils.lerp( off[ 2 ], tail[ 2 ], t );

					if ( Math.hypot( px, py, pz ) < 1e-6 ) {

						resolvedColliders.push( { type: 'sphere', center: colNode, radius: effRadius } );

					} else {

						const proxy = new Object3D();
						proxy.name = `__vrmColliderProxy_cap_${ colliderProxies.length }`;
						proxy.userData.isVRMColliderProxy = true;
						proxy.position.set( px, py, pz );
						colNode.add( proxy );
						colliderProxies.push( proxy );
						resolvedColliders.push( { type: 'sphere', center: proxy, radius: effRadius } );

					}

				}

			} else if ( Math.hypot( off[ 0 ], off[ 1 ], off[ 2 ] ) < 1e-6 ) {

				resolvedColliders.push( { type: 'sphere', center: colNode, radius: effRadius } );

			} else {

				const proxy = new Object3D();
				proxy.name = `__vrmColliderProxy_sph_${ colliderProxies.length }`;
				proxy.userData.isVRMColliderProxy = true;
				proxy.position.set( off[ 0 ], off[ 1 ], off[ 2 ] );
				colNode.add( proxy );
				colliderProxies.push( proxy );
				resolvedColliders.push( { type: 'sphere', center: proxy, radius: effRadius } );

			}

		}

		return resolvedColliders;

	};

	const registerSpringChain = ( boneList, groupName, vrmStiffness, vrmDrag, vrmGravityPower, vrmGravityDir, colliders ) => {

		if ( ! Array.isArray( boneList ) || boneList.length < 2 ) return;

		const stiffness = MathUtils.clamp( vrmStiffness, 0.05, 6.0 ) * 120 * stiffnessScale;
		const clampedDrag = MathUtils.clamp( vrmDrag, 0.02, 1.0 );
		const damping = 4 + clampedDrag * 22;
		const drag = clampedDrag * 2.0;

		const gravVec = new Vector3( vrmGravityDir[ 0 ], vrmGravityDir[ 1 ], vrmGravityDir[ 2 ] );
		const gravLen = gravVec.length();

		if ( gravLen > 1e-6 && vrmGravityPower > 0 && gravityScale > 0 ) {

			gravVec.divideScalar( gravLen ).multiplyScalar( vrmGravityPower * 9.81 * gravityScale );

		} else {

			gravVec.set( 0, 0, 0 );

		}

		const chain = new SpringChain( boneList, {
			substepHz,
			stiffness,
			damping,
			drag,
			gravity: gravVec,
			colliders,
			lengthConstraint: true,
			pinRoot: true
		} );

		chain.name = groupName || `SpringChain_${ springChains.length }`;
		chain.userData = {
			groupName: chain.name,
			specVersion: parsed.specVersion
		};

		// Pre-allocate cached final transforms & wind vector so multi-chain evaluation is zero-allocation
		chain._cachedFinalPositions = boneList.map( () => new Vector3() );
		chain._cachedFinalQuats = boneList.map( () => new Quaternion() );
		chain._windVecScratch = new Vector3();

		springChains.push( chain );

	};

	if ( parsed.springBoneGroups.length > 0 ) {

		for ( let g = 0; g < parsed.springBoneGroups.length; g ++ ) {

			const group = parsed.springBoneGroups[ g ];
			const colliders = buildCollidersForGroup( group );

			if ( group.jointNodeIndices.length >= 2 ) {

				// VRM 1.0 explicit joint list
				const chainBones = [];

				for ( let j = 0; j < group.jointNodeIndices.length; j ++ ) {

					const boneObj = lookups.nodeByIndex.get( group.jointNodeIndices[ j ] );
					if ( boneObj ) chainBones.push( boneObj );

				}

				registerSpringChain(
					chainBones,
					group.name,
					group.stiffness,
					group.dragForce,
					group.gravityPower,
					group.gravityDir,
					colliders
				);

			} else if ( group.rootBoneNodeIndices.length > 0 ) {

				// VRM 0.x root bone expansion down child hierarchies
				for ( let r = 0; r < group.rootBoneNodeIndices.length; r ++ ) {

					const rootBone = lookups.nodeByIndex.get( group.rootBoneNodeIndices[ r ] );

					if ( ! rootBone ) continue;

					const expanded = _expandVRM0SpringChains( rootBone );

					for ( let c = 0; c < expanded.length; c ++ ) {

						registerSpringChain(
							expanded[ c ],
							expanded.length > 1 ? `${ group.name }_${ r }_${ c }` : ( group.rootBoneNodeIndices.length > 1 ? `${ group.name }_${ r }` : group.name ),
							group.stiffness,
							group.dragForce,
							group.gravityPower,
							group.gravityDir,
							colliders
						);

					}

				}

			}

		}

	} else if ( parsed.specVersion === 'generic' && options.autoDetectSpringBones !== false ) {

		const mappedBoneSet = new Set( Object.values( bones ) );
		const genericChains = _detectGenericSpringBoneChains( lookups.allObjects, mappedBoneSet );

		for ( let i = 0; i < genericChains.length; i ++ ) {

			registerSpringChain(
				genericChains[ i ].bones,
				genericChains[ i ].name,
				1.0,
				0.4,
				0.25,
				[ 0, - 1, 0 ],
				[]
			);

		}

	}

	// 5. Capture bind transforms for deterministic `resetPose()` and jaw lip-sync articulation
	const bindBoneSet = new Set();
	const boneValues = Object.values( bones );

	for ( let i = 0; i < boneValues.length; i ++ ) {

		if ( boneValues[ i ] && boneValues[ i ].isObject3D ) bindBoneSet.add( boneValues[ i ] );

	}

	for ( let i = 0; i < springChains.length; i ++ ) {

		const chainBones = springChains[ i ].bones;

		for ( let j = 0; j < chainBones.length; j ++ ) {

			bindBoneSet.add( chainBones[ j ] );

		}

	}

	const bindTransforms = [];

	bindBoneSet.forEach( ( bone ) => {

		bindTransforms.push( {
			bone,
			position: bone.position.clone(),
			quaternion: bone.quaternion.clone(),
			scale: bone.scale.clone()
		} );

	} );

	const jawBindQuaternion = bones.jaw ? bones.jaw.quaternion.clone() : null;

	// 6. Non-destructive expression, blink & lip-sync state compositing
	const expressionWeights = new Map();
	const consonantWeights = new Map();
	let blinkLeftWeight = 0;
	let blinkRightWeight = 0;
	let blinkUnifiedWeight = 0;
	let activeEmotionName = 'neutral';
	let activeEmotionWeight = 0;

	const defaultLipSync = options.lipSync || null;
	const defaultAutoBlink = options.autoBlink !== undefined ? options.autoBlink : false;
	const upgradedMaterialsOwned = new Set();

	function _applyAllMorphWeights() {

		// Step A: zero all controlled morph target indices cleanly for deterministic scrubbing
		controlledMorphSlots.forEach( ( indexSet, mesh ) => {

			const influences = mesh.morphTargetInfluences;

			indexSet.forEach( ( idx ) => {

				if ( idx >= 0 && idx < influences.length ) {

					influences[ idx ] = 0;

				}

			} );

		} );

		// Step B: compute VRM 1.0 override factors from active expressions
		let blinkFactor = 1;
		let mouthFactor = 1;
		let lookAtFactor = 1;

		expressionWeights.forEach( ( rawW, key ) => {

			if ( rawW <= 0 ) return;

			const def = expressionRegistry.get( key );

			if ( ! def ) return;

			const w = def.isBinary ? ( rawW >= 0.5 ? 1 : 0 ) : rawW;

			if ( w <= 0 ) return;

			if ( def.overrideBlink === 'block' ) blinkFactor = 0;
			else if ( def.overrideBlink === 'blend' ) blinkFactor *= ( 1 - w );

			if ( def.overrideMouth === 'block' ) mouthFactor = 0;
			else if ( def.overrideMouth === 'blend' ) mouthFactor *= ( 1 - w );

			if ( def.overrideLookAt === 'block' ) lookAtFactor = 0;
			else if ( def.overrideLookAt === 'blend' ) lookAtFactor *= ( 1 - w );

		} );

		const applyEntryWeight = ( key, weight ) => {

			if ( weight <= 0 ) return;

			const def = expressionRegistry.get( key );

			if ( ! def ) return;

			const effW = def.isBinary ? ( weight >= 0.5 ? 1 : 0 ) : MathUtils.clamp( weight, 0, 1 );

			if ( effW <= 0 ) return;

			for ( let i = 0; i < def.binds.length; i ++ ) {

				const bind = def.binds[ i ];
				const influences = bind.mesh.morphTargetInfluences;
				const next = influences[ bind.index ] + effW * bind.weight;
				influences[ bind.index ] = MathUtils.clamp( next, 0, 1 );

			}

		};

		// Step C: apply registered expression weights (respecting override scales)
		expressionWeights.forEach( ( weight, key ) => {

			if ( weight <= 0 ) return;

			let scale = 1;

			if ( _BLINK_EXPRESSION_KEYS.includes( key ) ) scale = blinkFactor;
			else if ( _VISEME_EXPRESSION_KEYS.includes( key ) ) scale = mouthFactor;
			else if ( _LOOKAT_EXPRESSION_KEYS.includes( key ) ) scale = lookAtFactor;

			applyEntryWeight( key, weight * scale );

		} );

		// Step D: apply dedicated blink channels (supports unified `blink` OR split `blinkLeft`/`blinkRight`)
		if ( blinkFactor > 0 ) {

			const symBlink = ( Math.abs( blinkLeftWeight - blinkRightWeight ) < 1e-5 )
				? Math.max( blinkUnifiedWeight, blinkLeftWeight )
				: 0;

			if ( symBlink > 0 && expressionRegistry.has( 'blink' ) && ! ( expressionWeights.get( 'blink' ) > 0 ) ) {

				applyEntryWeight( 'blink', symBlink * blinkFactor );

			} else {

				if ( blinkLeftWeight > 0 && expressionRegistry.has( 'blinkLeft' ) && ! ( expressionWeights.get( 'blinkLeft' ) > 0 ) ) {

					applyEntryWeight( 'blinkLeft', blinkLeftWeight * blinkFactor );

				}

				if ( blinkRightWeight > 0 && expressionRegistry.has( 'blinkRight' ) && ! ( expressionWeights.get( 'blinkRight' ) > 0 ) ) {

					applyEntryWeight( 'blinkRight', blinkRightWeight * blinkFactor );

				}

				if (
					blinkUnifiedWeight > 0 &&
					! expressionRegistry.has( 'blink' ) &&
					! expressionRegistry.has( 'blinkLeft' ) &&
					! expressionRegistry.has( 'blinkRight' )
				) {

					// No blink morph available on this mesh; no-op cleanly

				} else if (
					symBlink === 0 &&
					( blinkLeftWeight > 0 || blinkRightWeight > 0 ) &&
					! expressionRegistry.has( 'blinkLeft' ) &&
					! expressionRegistry.has( 'blinkRight' ) &&
					expressionRegistry.has( 'blink' )
				) {

					applyEntryWeight( 'blink', Math.max( blinkLeftWeight, blinkRightWeight ) * blinkFactor );

				}

			}

		}

		// Step E: apply any direct Oculus consonant viseme morph targets if the model provides them
		if ( mouthFactor > 0 && consonantWeights.size > 0 ) {

			consonantWeights.forEach( ( w, code ) => {

				if ( w <= 0 ) return;

				const binds = oculusConsonantBinds.get( code );

				if ( ! binds ) return;

				for ( let i = 0; i < binds.length; i ++ ) {

					const bind = binds[ i ];
					const influences = bind.mesh.morphTargetInfluences;
					influences[ bind.index ] = MathUtils.clamp( influences[ bind.index ] + w * mouthFactor * bind.weight, 0, 1 );

				}

			} );

		}

	}

	/**
	 * Smoothly applies a VRM 1.0 / VRM 0.x expression or viseme weight in `[ 0, 1 ]`.
	 *
	 * @param {string} name - Canonical expression name, VRM 0.x preset (`'joy'`, `'a'`), or custom VRM expression name.
	 * @param {number} [weight=1] - Expression weight in `[ 0, 1 ]`.
	 * @return {Object} This character handle for chaining.
	 */
	function setExpression( name, weight = 1 ) {

		if ( typeof name !== 'string' || name.trim().length === 0 ) return handle;

		const clamped = MathUtils.clamp( Number.isFinite( weight ) ? weight : 0, 0, 1 );
		const exactKey = expressionRegistry.has( name ) ? name : _normalizeExpressionName( name );

		if ( exactKey === 'neutral' ) {

			for ( let i = 0; i < _EMOTION_EXPRESSION_KEYS.length; i ++ ) {

				expressionWeights.set( _EMOTION_EXPRESSION_KEYS[ i ], 0 );

			}

			activeEmotionName = 'neutral';
			activeEmotionWeight = 0;

			if ( expressionRegistry.has( 'neutral' ) ) {

				expressionWeights.set( 'neutral', clamped );

			}

			_applyAllMorphWeights();
			return handle;

		}

		if ( _EMOTION_EXPRESSION_KEYS.includes( exactKey ) ) {

			activeEmotionName = clamped > 0 ? exactKey : 'neutral';
			activeEmotionWeight = clamped;

		}

		if ( exactKey === 'blink' ) {

			blinkLeftWeight = clamped;
			blinkRightWeight = clamped;
			blinkUnifiedWeight = clamped;
			expressionWeights.delete( 'blink' );
			expressionWeights.delete( 'blinkLeft' );
			expressionWeights.delete( 'blinkRight' );
			_applyAllMorphWeights();
			return handle;

		}

		if ( exactKey === 'blinkLeft' ) {

			blinkLeftWeight = clamped;
			blinkUnifiedWeight = ( blinkLeftWeight + blinkRightWeight ) * 0.5;
			expressionWeights.delete( 'blink' );
			expressionWeights.delete( 'blinkLeft' );
			_applyAllMorphWeights();
			return handle;

		}

		if ( exactKey === 'blinkRight' ) {

			blinkRightWeight = clamped;
			blinkUnifiedWeight = ( blinkLeftWeight + blinkRightWeight ) * 0.5;
			expressionWeights.delete( 'blink' );
			expressionWeights.delete( 'blinkRight' );
			_applyAllMorphWeights();
			return handle;

		}

		expressionWeights.set( exactKey, clamped );
		_applyAllMorphWeights();

		return handle;

	}

	/**
	 * Reads the current active weight for a named expression or viseme.
	 *
	 * @param {string} name - Expression or viseme name.
	 * @return {number} Current weight in `[ 0, 1 ]`.
	 */
	function getExpression( name ) {

		if ( typeof name !== 'string' ) return 0;

		const key = expressionRegistry.has( name ) ? name : _normalizeExpressionName( name );

		if ( key === 'blink' ) return blinkUnifiedWeight;
		if ( key === 'blinkLeft' ) return blinkLeftWeight;
		if ( key === 'blinkRight' ) return blinkRightWeight;

		return expressionWeights.get( key ) || 0;

	}

	/**
	 * Returns a snapshot of the active facial expression & blink state
	 * (compatible with `ExpressiveGazeRig`).
	 *
	 * @return {{name: string, weight: number, blink: number, weights: Object<string, number>}} Expression state snapshot.
	 */
	function getExpressionState() {

		const weights = {};
		expressionWeights.forEach( ( w, k ) => {

			weights[ k ] = w;

		} );

		return {
			name: activeEmotionName,
			weight: activeEmotionName === 'neutral' ? 1 : activeEmotionWeight,
			blink: Math.max( blinkUnifiedWeight, blinkLeftWeight, blinkRightWeight ),
			weights
		};

	}

	/**
	 * Zeroes all active expressions, visemes, and blink channels cleanly.
	 *
	 * @return {Object} This character handle for chaining.
	 */
	function resetExpressions() {

		expressionWeights.clear();
		consonantWeights.clear();
		blinkLeftWeight = 0;
		blinkRightWeight = 0;
		blinkUnifiedWeight = 0;
		activeEmotionName = 'neutral';
		activeEmotionWeight = 0;

		if ( bones.jaw && jawBindQuaternion ) {

			bones.jaw.quaternion.copy( jawBindQuaternion );

		}

		_applyAllMorphWeights();
		return handle;

	}

	/**
	 * Drives eyelid blink closure in `[ 0, 1 ]`, automatically targeting `blink` or
	 * `blinkLeft` + `blinkRight` morphs cleanly.
	 *
	 * @param {(number|Object)} weight - Unified blink weight `[ 0, 1 ]`, or `{ left, right }`.
	 * @param {number} [rightWeight] - Optional independent right-eye blink weight.
	 * @return {Object} This character handle for chaining.
	 */
	function setBlink( weight, rightWeight ) {

		expressionWeights.delete( 'blink' );
		expressionWeights.delete( 'blinkLeft' );
		expressionWeights.delete( 'blinkRight' );

		if ( weight && typeof weight === 'object' ) {

			const l = MathUtils.clamp( Number.isFinite( weight.left ) ? weight.left : 0, 0, 1 );
			const r = MathUtils.clamp( Number.isFinite( weight.right ) ? weight.right : l, 0, 1 );
			blinkLeftWeight = l;
			blinkRightWeight = r;
			blinkUnifiedWeight = ( l + r ) * 0.5;

		} else {

			const l = MathUtils.clamp( Number.isFinite( weight ) ? weight : 0, 0, 1 );
			const r = Number.isFinite( rightWeight ) ? MathUtils.clamp( rightWeight, 0, 1 ) : l;
			blinkLeftWeight = l;
			blinkRightWeight = r;
			blinkUnifiedWeight = ( l + r ) * 0.5;

		}

		_applyAllMorphWeights();
		return handle;

	}

	/**
	 * Evaluates a `LipSyncTrack` (or pre-evaluated lip-sync state) at `timeSeconds` and
	 * drives VRM `aa / ih / ou / ee / oh` viseme morphs plus optional jaw bone rotation.
	 *
	 * @param {Object} lipSyncTrack - `LipSyncTrack` instance (with `.evaluate( t )`) or evaluated lip-sync state.
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @param {Object} [lipSyncOptions={}] - Optional overrides (`driveJaw`, `jawAxis`, `maxJawAngle`, `weight`).
	 * @return {?Object} Evaluated lip-sync state augmented with `vrmVisemes`.
	 */
	function applyLipSync( lipSyncTrack, timeSeconds, lipSyncOptions = {} ) {

		if ( ! lipSyncTrack ) return null;

		const state = typeof lipSyncTrack.evaluate === 'function'
			? lipSyncTrack.evaluate( timeSeconds )
			: lipSyncTrack;

		if ( ! state || typeof state !== 'object' ) return null;

		const scale = lipSyncOptions.weight !== undefined ? MathUtils.clamp( lipSyncOptions.weight, 0, 2 ) : 1;
		const vrmVisemes = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
		const srcVisemes = state.visemes || {};

		consonantWeights.clear();

		const srcKeys = Object.keys( srcVisemes );

		for ( let i = 0; i < srcKeys.length; i ++ ) {

			const code = srcKeys[ i ];
			const w = Number.isFinite( srcVisemes[ code ] ) ? srcVisemes[ code ] * scale : 0;

			if ( w <= 0 ) continue;

			if ( oculusConsonantBinds.has( code ) ) {

				consonantWeights.set( code, MathUtils.clamp( w, 0, 1 ) );

			}

			const proj = _OCULUS_TO_VRM_PROJECTION[ code ];

			if ( proj ) {

				const targets = Object.keys( proj );

				for ( let j = 0; j < targets.length; j ++ ) {

					const tKey = targets[ j ];
					vrmVisemes[ tKey ] = MathUtils.clamp( vrmVisemes[ tKey ] + w * proj[ tKey ], 0, 1 );

				}

			}

		}

		for ( let i = 0; i < _VISEME_EXPRESSION_KEYS.length; i ++ ) {

			const vKey = _VISEME_EXPRESSION_KEYS[ i ];
			expressionWeights.set( vKey, vrmVisemes[ vKey ] );

		}

		_applyAllMorphWeights();

		// Optional deterministic jaw bone rotation relative to bind pose
		if ( bones.jaw && jawBindQuaternion && lipSyncOptions.driveJaw !== false ) {

			const jawOpen = MathUtils.clamp( ( Number.isFinite( state.jawOpen ) ? state.jawOpen : 0 ) * scale, 0, 1 );
			const maxAngle = lipSyncOptions.maxJawAngle ?? 0.28;
			const axis = lipSyncOptions.jawAxis ?? 'x';
			const angle = jawOpen * maxAngle;

			_eJaw.set(
				axis === 'x' ? angle : 0,
				axis === 'y' ? angle : 0,
				axis === 'z' ? angle : 0,
				'XYZ'
			);
			_qJawDelta.setFromEuler( _eJaw );
			bones.jaw.quaternion.copy( jawBindQuaternion ).multiply( _qJawDelta );

		}

		return {
			...state,
			vrmVisemes
		};

	}

	/**
	 * Deterministically evaluates secondary `SpringChain` hair/skirt physics (with optional
	 * wind, pre-roll, and base pose callback), lip-sync visemes, expressions, and auto-blink
	 * at `timeSeconds`.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @param {Object} [evalOptions={}] - Evaluation options.
	 * @param {?Function} [evalOptions.basePoseCallback=null] - Callback `( t ) => void` posing the character at time `t`.
	 * @param {?Function} [evalOptions.evaluateBasePoseAtTime=null] - Alias for `basePoseCallback`.
	 * @param {(Vector3|Function|null)} [evalOptions.wind=null] - Optional wind vector or `( t, pos ) => Vector3` field.
	 * @param {number} [evalOptions.preRoll=0] - Pre-roll settle duration in seconds (also accepts `preRollSeconds`).
	 * @param {number} [evalOptions.startTime=0] - Simulation start timestamp in seconds.
	 * @param {boolean} [evalOptions.deterministic=true] - When `false` and `dt` is provided, steps sequentially instead of full deterministic seek.
	 * @param {number} [evalOptions.dt] - Step delta in seconds when `deterministic === false`.
	 * @param {?Object} [evalOptions.lipSync] - Optional `LipSyncTrack` override.
	 * @param {Object} [evalOptions.lipSyncOptions] - Optional options passed to `applyLipSync`.
	 * @param {(boolean|Object)} [evalOptions.autoBlink] - Auto-blink flag, config `{ interval, duration, seed }`, or `AutoBlink` instance.
	 * @param {number} [evalOptions.blink] - Explicit numeric blink override `[ 0, 1 ]`.
	 * @param {(string|Object)} [evalOptions.expression] - Optional expression name or `{ name, weight }` to apply.
	 * @return {{time: number, blink: number, lipSync: ?Object, springChainCount: number}} Evaluation summary.
	 */
	function evaluate( timeSeconds, evalOptions = {} ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const poseCb = typeof evalOptions.basePoseCallback === 'function'
			? evalOptions.basePoseCallback
			: ( typeof evalOptions.evaluateBasePoseAtTime === 'function' ? evalOptions.evaluateBasePoseAtTime : null );

		const startTime = Number.isFinite( evalOptions.startTime ) ? evalOptions.startTime : 0;
		const preRollSeconds = Number.isFinite( evalOptions.preRoll )
			? evalOptions.preRoll
			: ( Number.isFinite( evalOptions.preRollSeconds ) ? evalOptions.preRollSeconds : 0 );

		const useDeterministic = evalOptions.deterministic !== false;
		const hasWind = evalOptions.wind !== undefined && evalOptions.wind !== null;
		let activeSpringCount = 0;

		if ( springChains.length > 0 ) {

			for ( let i = 0; i < springChains.length; i ++ ) {

				const chain = springChains[ i ];

				if ( ! chain.enabled ) continue;

				activeSpringCount ++;

				if ( hasWind ) {

					if ( typeof evalOptions.wind === 'function' ) {

						chain.wind = evalOptions.wind;

					} else if ( evalOptions.wind.isVector3 ) {

						chain._windVecScratch.copy( evalOptions.wind );
						chain.wind = chain._windVecScratch;

					} else {

						const wArr = _readVec3Array( evalOptions.wind, 0, 0, 0 );
						chain._windVecScratch.set( wArr[ 0 ], wArr[ 1 ], wArr[ 2 ] );
						chain.wind = chain._windVecScratch;

					}

				}

				if ( useDeterministic ) {

					chain.evaluateDeterministic( t, poseCb, { startTime, preRollSeconds } );

				} else {

					if ( poseCb ) poseCb( t );
					chain.step( Number.isFinite( evalOptions.dt ) ? evalOptions.dt : ( 1 / 60 ), t );

				}

				// Cache this chain's final simulated bone transforms
				for ( let b = 0; b < chain.bones.length; b ++ ) {

					chain._cachedFinalPositions[ b ].copy( chain.bones[ b ].position );
					chain._cachedFinalQuats[ b ].copy( chain.bones[ b ].quaternion );

				}

			}

			// Ensure base skeleton is posed strictly at `t`, then re-apply every spring chain's cached result
			if ( poseCb ) poseCb( t );

			for ( let i = 0; i < springChains.length; i ++ ) {

				const chain = springChains[ i ];

				if ( ! chain.enabled ) continue;

				for ( let b = 0; b < chain.bones.length; b ++ ) {

					chain.bones[ b ].position.copy( chain._cachedFinalPositions[ b ] );
					chain.bones[ b ].quaternion.copy( chain._cachedFinalQuats[ b ] );

				}

			}

		} else if ( poseCb ) {

			poseCb( t );

		}

		// Optional expression application
		if ( evalOptions.expression ) {

			if ( typeof evalOptions.expression === 'string' ) {

				setExpression( evalOptions.expression, 1 );

			} else if ( typeof evalOptions.expression === 'object' && typeof evalOptions.expression.name === 'string' ) {

				setExpression( evalOptions.expression.name, evalOptions.expression.weight ?? 1 );

			}

		}

		// Optional lip-sync evaluation
		const lipSync = evalOptions.lipSync !== undefined ? evalOptions.lipSync : defaultLipSync;
		let lipSyncState = null;

		if ( lipSync ) {

			lipSyncState = applyLipSync( lipSync, t, evalOptions.lipSyncOptions );

		}

		// Optional auto-blink or explicit blink override
		let blinkValue = Math.max( blinkUnifiedWeight, blinkLeftWeight, blinkRightWeight );
		const autoBlinkSpec = evalOptions.autoBlink !== undefined ? evalOptions.autoBlink : defaultAutoBlink;

		if ( typeof evalOptions.blink === 'number' ) {

			blinkValue = MathUtils.clamp( evalOptions.blink, 0, 1 );
			setBlink( blinkValue );

		} else if ( autoBlinkSpec ) {

			if ( typeof autoBlinkSpec === 'object' && typeof autoBlinkSpec.evaluate === 'function' ) {

				const res = autoBlinkSpec.evaluate( t );
				blinkValue = typeof res === 'number' ? res : ( res?.blink ?? res?.weight ?? 0 );

			} else {

				blinkValue = _evaluateDeterministicBlink( t, typeof autoBlinkSpec === 'object' ? autoBlinkSpec : null );

			}

			setBlink( blinkValue );

		}

		root.updateMatrixWorld( true );

		return {
			time: t,
			blink: blinkValue,
			lipSync: lipSyncState,
			springChainCount: activeSpringCount
		};

	}

	/**
	 * Traverses hair/groom meshes (by name heuristic or `VRM.materialProperties`) and
	 * upgrades them using `materialOrFactory` (e.g. Rusty3JS's Kajiya-Kay anisotropic
	 * hair factory or a custom material) while preserving original colors/textures.
	 *
	 * @param {(Function|Material)} materialOrFactory - Hair material factory `( info ) => Material` or template `Material`.
	 * @param {Object} [upgradeOptions={}] - Optional `upgradeVRMHairMaterials` configuration.
	 * @return {{upgradedMeshes: Array<Mesh>, upgradedMaterials: Array<Material>, replacedMaterials: Array<Material>, count: number}} Upgrade summary.
	 */
	function upgradeHairMaterials( materialOrFactory, upgradeOptions = {} ) {

		const result = upgradeVRMHairMaterials( root, materialOrFactory, {
			vrmMaterialProperties: parsed.materialProperties,
			...upgradeOptions
		} );

		for ( let i = 0; i < result.upgradedMaterials.length; i ++ ) {

			upgradedMaterialsOwned.add( result.upgradedMaterials[ i ] );

		}

		return result;

	}

	/**
	 * Restores captured bind poses on all mapped humanoid & spring bones, clears active
	 * facial expressions/blink, and resets all `SpringChain` states.
	 *
	 * @return {Object} This character handle for chaining.
	 */
	function resetPose() {

		for ( let i = 0; i < bindTransforms.length; i ++ ) {

			const entry = bindTransforms[ i ];
			entry.bone.position.copy( entry.position );
			entry.bone.quaternion.copy( entry.quaternion );
			entry.bone.scale.copy( entry.scale );

		}

		resetExpressions();
		root.updateMatrixWorld( true );

		for ( let i = 0; i < springChains.length; i ++ ) {

			springChains[ i ].reset();

		}

		return handle;

	}

	/**
	 * Cleans up internally attached collider proxies and disposes owned geometries,
	 * materials, and textures on the character scene.
	 *
	 * @param {Object} [disposeOptions={}] - Disposal options (`disposeResources = true`).
	 */
	function dispose( disposeOptions = {} ) {

		for ( let i = 0; i < colliderProxies.length; i ++ ) {

			const proxy = colliderProxies[ i ];

			if ( proxy.parent ) {

				proxy.parent.remove( proxy );

			}

		}

		colliderProxies.length = 0;

		if ( disposeOptions.disposeResources !== false ) {

			const geometries = new Set();
			const materials = new Set( upgradedMaterialsOwned );
			const textures = new Set();

			const collectTexturesFromMaterial = ( mat ) => {

				if ( ! mat || typeof mat !== 'object' ) return;

				const keys = Object.keys( mat );

				for ( let i = 0; i < keys.length; i ++ ) {

					const val = mat[ keys[ i ] ];

					if ( val && val.isTexture ) {

						textures.add( val );

					}

				}

			};

			root.traverse( ( obj ) => {

				if ( obj.isMesh ) {

					if ( obj.geometry ) geometries.add( obj.geometry );

					if ( Array.isArray( obj.material ) ) {

						for ( let i = 0; i < obj.material.length; i ++ ) {

							if ( obj.material[ i ] ) {

								materials.add( obj.material[ i ] );
								collectTexturesFromMaterial( obj.material[ i ] );

							}

						}

					} else if ( obj.material ) {

						materials.add( obj.material );
						collectTexturesFromMaterial( obj.material );

					}

				}

			} );

			geometries.forEach( ( g ) => {

				if ( typeof g.dispose === 'function' ) g.dispose();

			} );

			materials.forEach( ( m ) => {

				if ( typeof m.dispose === 'function' ) m.dispose();

			} );

			textures.forEach( ( tex ) => {

				if ( typeof tex.dispose === 'function' ) tex.dispose();

			} );

		}

		upgradedMaterialsOwned.clear();
		expressionRegistry.clear();
		expressionWeights.clear();
		consonantWeights.clear();
		controlledMorphSlots.clear();
		springChains.length = 0;

	}

	const handle = {
		isVRMCharacter: true,
		specVersion: parsed.specVersion,
		meta: parsed.meta,
		parsed,
		root,
		bones,
		face,
		morphMeshes: lookups.morphMeshes,
		expressions,
		springChains,
		lookAt: parsed.lookAt,
		animations: Array.isArray( gltf.animations ) ? gltf.animations : [],
		height,
		setExpression,
		getExpression,
		getExpressionState,
		resetExpressions,
		setBlink,
		applyLipSync,
		evaluate,
		upgradeHairMaterials,
		resetPose,
		dispose
	};

	root.updateMatrixWorld( true );

	return handle;

}

/**
 * Asynchronously loads a VRM 0.x (`.vrm`), VRM 1.0 (`.vrm`), or Mixamo/GLB (`.glb`/`.gltf`)
 * character using `GLTFLoader` and returns a ready-to-animate Rusty3JS `VRMCharacterHandle`.
 *
 * Automatically handles VRM 0.x `-Z` -> `+Z` forward orientation (`faceForward = true`)
 * and optional standing-height normalization (`normalizeHeight`).
 *
 * @param {string} url - URL or path to the `.vrm`, `.glb`, or `.gltf` character asset.
 * @param {Object} [options={}] - Loader & character setup options.
 * @param {GLTFLoader} [options.loader] - Optional pre-configured `GLTFLoader` instance (e.g. with DRACOLoader / KTX2Loader).
 * @param {?Function} [options.onProgress=null] - Optional download progress callback.
 * @param {(number|boolean|null)} [options.normalizeHeight=null] - Optional standing height normalization in meters.
 * @param {boolean} [options.faceForward=true] - Automatically rotates VRM 0.x characters (`-Z`) to face `+Z`.
 * @return {Promise<Object>} Promise resolving to the configured `VRMCharacterHandle`.
 */
async function loadVRMCharacter( url, options = {} ) {

	if ( typeof url !== 'string' || url.trim().length === 0 ) {

		throw new Error( 'loadVRMCharacter: a valid asset URL string is required.' );

	}

	const loader = options.loader || new GLTFLoader();
	const onProgress = typeof options.onProgress === 'function' ? options.onProgress : undefined;

	let gltf;

	if ( typeof loader.loadAsync === 'function' ) {

		gltf = await loader.loadAsync( url, onProgress );

	} else if ( typeof loader.load === 'function' ) {

		gltf = await new Promise( ( resolve, reject ) => {

			loader.load( url, resolve, onProgress, reject );

		} );

	} else {

		throw new Error( 'loadVRMCharacter: options.loader must implement loadAsync() or load().' );

	}

	return createVRMCharacterHandle( gltf, {
		...options,
		faceForward: options.faceForward !== undefined ? options.faceForward : true
	} );

}

export {
	VRM_HUMANOID_BONES,
	VRM_EXPRESSION_MAP,
	parseVRMExtensions,
	createVRMCharacterHandle,
	loadVRMCharacter,
	upgradeVRMHairMaterials
};
