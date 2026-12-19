import {
	AnimationClip,
	Matrix4,
	PropertyBinding,
	Quaternion,
	QuaternionKeyframeTrack,
	Vector3,
	VectorKeyframeTrack
} from 'three';

import { BoneMask } from './BoneMask.js';

const _mSrcRootInv = /*@__PURE__*/ new Matrix4();
const _mTgtRootInv = /*@__PURE__*/ new Matrix4();
const _mSrcParentInRoot = /*@__PURE__*/ new Matrix4();
const _mTgtParentInRoot = /*@__PURE__*/ new Matrix4();
const _mTgtParentInRootInv = /*@__PURE__*/ new Matrix4();

const _qSrcRootInv = /*@__PURE__*/ new Quaternion();
const _qTgtRootInv = /*@__PURE__*/ new Quaternion();
const _qSrcParentWorldRest = /*@__PURE__*/ new Quaternion();
const _qTgtParentWorldRest = /*@__PURE__*/ new Quaternion();
const _qSrcRest = /*@__PURE__*/ new Quaternion();
const _qSrcRestInv = /*@__PURE__*/ new Quaternion();
const _qTgtRest = /*@__PURE__*/ new Quaternion();
const _qPre = /*@__PURE__*/ new Quaternion();
const _qPost = /*@__PURE__*/ new Quaternion();
const _qSrcLocal = /*@__PURE__*/ new Quaternion();
const _qSrcDelta = /*@__PURE__*/ new Quaternion();
const _qOut = /*@__PURE__*/ new Quaternion();
const _qPrev = /*@__PURE__*/ new Quaternion();

const _vSrcRestPos = /*@__PURE__*/ new Vector3();
const _vTgtRestPos = /*@__PURE__*/ new Vector3();
const _vSrcKeyPos = /*@__PURE__*/ new Vector3();
const _vDeltaLocal = /*@__PURE__*/ new Vector3();
const _vDeltaRoot = /*@__PURE__*/ new Vector3();
const _vOutPos = /*@__PURE__*/ new Vector3();
const _vHipsRoot = /*@__PURE__*/ new Vector3();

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
 * Frozen ordered list of canonical humanoid skeleton bone identifiers shared across
 * Mixamo, Blender Rigify, VRM / Unity Humanoid, ReadyPlayerMe / glTF, and Rusty3JS rigs.
 *
 * @constant
 * @type {ReadonlyArray<string>}
 */
const CANONICAL_HUMANOID_BONES = Object.freeze( [
	'hips',
	'spine',
	'chest',
	'neck',
	'head',
	'jaw',
	'shoulderL',
	'upperArmL',
	'forearmL',
	'handL',
	'shoulderR',
	'upperArmR',
	'forearmR',
	'handR',
	'thighL',
	'shinL',
	'footL',
	'thighR',
	'shinR',
	'footR'
] );

/**
 * Frozen alias map from each canonical humanoid bone key to prioritized normalized base tokens
 * covering Mixamo, Blender Rigify, VRM / Unity Humanoid, ReadyPlayerMe / glTF, ValveBiped,
 * and Rusty3JS `StylizedCharacterBuilder` skeletons.
 *
 * @constant
 * @type {Readonly<Object<string, ReadonlyArray<string>>>}
 */
const HUMANOID_BONE_ALIASES = _deepFreeze( {
	hips: [ 'hips', 'pelvis', 'hip', 'cog', 'waist' ],
	spine: [ 'spine', 'spine0', 'spine01', 'spine001', 'abdomen', 'lowerback', 'torso' ],
	chest: [ 'chest', 'upperchest', 'spine2', 'spine1', 'spine02', 'spine03', 'spine003', 'spine002', 'ribcage', 'thorax' ],
	neck: [ 'neck', 'neck1', 'neck01', 'spine004', 'cervical' ],
	head: [ 'head', 'cranium', 'skull', 'spine006' ],
	jaw: [ 'jaw', 'jawmaster', 'lowerjaw', 'chin', 'mandible' ],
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
	thighR: [ 'thigh', 'upperleg', 'upleg', 'uleg', 'femur' ],
	shinR: [ 'shin', 'lowerleg', 'lowleg', 'leg', 'calf', 'knee', 'tibia' ],
	footR: [ 'foot', 'ankle' ]
} );

const _RESERVED_TRACK_CHARS_RE = /[:\/\[\]]/;

function _resolveRootObject( rootOrRig ) {

	if ( rootOrRig && rootOrRig.root && rootOrRig.root.isObject3D ) {

		return rootOrRig.root;

	}

	return rootOrRig;

}

function _expectedSide( canonicalKey ) {

	if ( canonicalKey.endsWith( 'L' ) ) return 'L';
	if ( canonicalKey.endsWith( 'R' ) ) return 'R';
	return null;

}

function _parseBoneName( rawName ) {

	let name = String( rawName || '' ).trim();
	let rigHint = null;
	let isDeform = false;
	let isOrg = false;
	let isControlOrHelper = false;
	let isTwistSegment = false;
	let side = null;

	// Detect rig-specific prefixes before stripping
	if ( /^mixamorig\d*[:_.-]?/i.test( name ) ) {

		rigHint = 'mixamo';
		name = name.replace( /^mixamorig\d*[:_.-]?/i, '' );

	} else if ( /^J_Bip_/i.test( name ) ) {

		rigHint = 'vrm';
		name = name.replace( /^J_Bip_/i, '' );

	} else if ( /^J_(Sec|Adj)_/i.test( name ) ) {

		rigHint = 'vrm';

		if ( /^J_Sec_/i.test( name ) ) isControlOrHelper = true;

		name = name.replace( /^J_(Sec|Adj)_/i, '' );

	} else if ( /^(DEF|ORG|MCH|WGT|VIS)[_.:-]/i.test( name ) ) {

		const match = /^(DEF|ORG|MCH|WGT|VIS)[_.:-]/i.exec( name );
		const tag = match[ 1 ].toUpperCase();
		rigHint = 'rigify';

		if ( tag === 'DEF' ) isDeform = true;
		else if ( tag === 'ORG' ) isOrg = true;
		else isControlOrHelper = true;

		name = name.slice( match[ 0 ].length );

	}

	// Strip generic namespace / armature prefixes iteratively
	let prev = '';

	while ( prev !== name ) {

		prev = name;
		name = name.replace( /^[^:]+:/, '' );
		name = name.replace( /^ValveBiped[_.:]?Bip01[_.:]?/i, '' );
		name = name.replace( /^ValveBiped[_.:]?/i, '' );
		name = name.replace( /^Bip0[01][_.: ]?/i, '' );
		name = name.replace( /^(Armature|Rig|Skeleton|CC_Base|SK|SM|Character\d*)[_.:/-]/i, '' );

	}

	// Flag helper / control / end-effector nodes so real deform bones win
	if (
		/^(Target|Pole|IK|CTRL|Ctrl)[_.-]?[A-Z]/.test( name ) ||
		/(?:^|[_.-])(ik|fk|ctrl|tweak|helper|end|nub|socket|pole|target)(?:$|[_.-])/i.test( name )
	) {

		isControlOrHelper = true;

	}

	if ( /(?:^|[_.-])(twist|roll)(?:$|[_.-]|\d)/i.test( name ) ) {

		isTwistSegment = true;

	}

	// Handle Blender Rigify twist sub-segments such as `upper_arm.L.001`
	const rigifyTwistMatch = /[._-]([LR])\.(\d{3})$/i.exec( name );

	if ( rigifyTwistMatch ) {

		side = rigifyTwistMatch[ 1 ].toUpperCase();
		isTwistSegment = true;

		if ( rigHint === null ) rigHint = 'rigify';

		name = name.slice( 0, rigifyTwistMatch.index );

	}

	// Extract side markers (suffixes and prefixes)
	if ( side === null ) {

		const suffixDelimMatch = /[._\-\s](left|right|l|r)$/i.exec( name );

		if ( suffixDelimMatch ) {

			const tok = suffixDelimMatch[ 1 ].toLowerCase();
			side = ( tok === 'l' || tok === 'left' ) ? 'L' : 'R';

			if ( rigHint === null && name[ suffixDelimMatch.index ] === '.' && tok.length === 1 ) {

				rigHint = 'rigify';

			}

			name = name.slice( 0, suffixDelimMatch.index );

		}

	}

	if ( side === null ) {

		const prefixDelimMatch = /^(left|right|l|r)[._\-\s]/i.exec( name );

		if ( prefixDelimMatch ) {

			const tok = prefixDelimMatch[ 1 ].toLowerCase();
			side = ( tok === 'l' || tok === 'left' ) ? 'L' : 'R';
			name = name.slice( prefixDelimMatch[ 0 ].length );

		} else if ( /^c[._\-\s]/i.test( name ) ) {

			// Center marker (e.g. VRM `J_Bip_C_Hips` -> `C_Hips`)
			name = name.replace( /^c[._\-\s]/i, '' );

		}

	}

	if ( side === null ) {

		const camelPrefixMatch = /^(left|right)(?=[A-Z_])/i.exec( name );

		if ( camelPrefixMatch ) {

			side = camelPrefixMatch[ 1 ].toLowerCase() === 'left' ? 'L' : 'R';
			name = name.slice( camelPrefixMatch[ 1 ].length );

		}

	}

	if ( side === null ) {

		const camelWordSuffixMatch = /([a-z0-9])(Left|Right)$/.exec( name );

		if ( camelWordSuffixMatch ) {

			side = camelWordSuffixMatch[ 2 ] === 'Left' ? 'L' : 'R';
			name = name.slice( 0, name.length - camelWordSuffixMatch[ 2 ].length );

		}

	}

	if ( side === null ) {

		const camelLetterSuffixMatch = /([a-z])(L|R)$/.exec( name );

		if ( camelLetterSuffixMatch ) {

			side = camelLetterSuffixMatch[ 2 ];
			name = name.slice( 0, name.length - 1 );

		}

	}

	if ( side === null ) {

		const camelLetterPrefixMatch = /^([lr])(?=[A-Z])/.exec( name );

		if ( camelLetterPrefixMatch ) {

			side = camelLetterPrefixMatch[ 1 ].toUpperCase();
			name = name.slice( 1 );

		}

	}

	const base = name.toLowerCase().replace( /[^a-z0-9]/g, '' );

	return {
		rawName,
		base,
		side,
		rigHint,
		isDeform,
		isOrg,
		isControlOrHelper,
		isTwistSegment
	};

}

function _matchesCustomPattern( candidate, pattern ) {

	if ( typeof pattern === 'string' ) {

		const trimmed = pattern.trim();

		if ( candidate.node.name === trimmed ) return true;
		if ( candidate.node.name.toLowerCase() === trimmed.toLowerCase() ) return true;

		const parsedPattern = _parseBoneName( trimmed );

		if ( parsedPattern.base === candidate.parsed.base && parsedPattern.side === candidate.parsed.side ) {

			return true;

		}

		return false;

	}

	if ( pattern instanceof RegExp ) {

		return pattern.test( candidate.node.name );

	}

	return false;

}

function _normalizeCustomPatterns( customValue ) {

	if ( customValue === undefined || customValue === null ) return [];
	if ( Array.isArray( customValue ) ) return customValue;
	return [ customValue ];

}

function _classifyRig( mappedBones, candidates ) {

	let mixamoHits = 0;
	let vrmPrefixHits = 0;
	let vrmUnityHits = 0;
	let rigifyPrefixHits = 0;
	let rigifyBlenderHits = 0;
	let rustyExactHits = 0;
	let rustySidedHits = 0;

	const vrmNames = new Set( [
		'leftupperarm', 'rightupperarm',
		'leftlowerarm', 'rightlowerarm',
		'leftupperleg', 'rightupperleg',
		'leftlowerleg', 'rightlowerleg'
	] );

	for ( let i = 0; i < candidates.length; i ++ ) {

		const raw = candidates[ i ].node.name;

		if ( /^mixamorig/i.test( raw ) ) mixamoHits ++;
		if ( /^J_Bip_/i.test( raw ) ) vrmPrefixHits ++;
		if ( /^(DEF|ORG|MCH)[_.-]/i.test( raw ) ) rigifyPrefixHits ++;
		if ( /[._][LR](?:\.\d{3})?$/.test( raw ) ) rigifyBlenderHits ++;
		if ( vrmNames.has( raw.toLowerCase().replace( /[^a-z]/g, '' ) ) ) vrmUnityHits ++;

	}

	for ( let i = 0; i < CANONICAL_HUMANOID_BONES.length; i ++ ) {

		const key = CANONICAL_HUMANOID_BONES[ i ];
		const bone = mappedBones[ key ];

		if ( bone && bone.name === key ) {

			rustyExactHits ++;

			if ( key.endsWith( 'L' ) || key.endsWith( 'R' ) ) {

				rustySidedHits ++;

			}

		}

	}

	if ( mixamoHits >= 1 ) return 'mixamo';
	if ( vrmPrefixHits >= 1 || vrmUnityHits >= 4 ) return 'vrm';
	if ( rigifyPrefixHits >= 1 || rigifyBlenderHits >= 4 ) return 'rigify';
	if ( rustyExactHits >= 6 && rustySidedHits >= 2 ) return 'rusty3js';

	return 'generic';

}

/**
 * Automatically discovers and maps humanoid skeleton bones on `root` to the canonical
 * Rusty3JS humanoid bone schema across Mixamo, Blender Rigify, VRM / Unity Humanoid,
 * ReadyPlayerMe / glTF, and `StylizedCharacterBuilder` rigs.
 *
 * Strips common namespace and armature prefixes (`mixamorig:`, `DEF-`, `ORG-`, `J_Bip_`,
 * `Armature_`, `ValveBiped_`, etc.), normalizes separators and left/right markers, and
 * prioritizes deform `Bone` instances over control or non-bone helper nodes.
 *
 * @param {Object3D|Object} root - Skeleton root `Object3D` (or `buildStylizedCharacter()` rig handle).
 * @param {Object<string, (string|RegExp|Array<string|RegExp>)>} [customAliases={}] - Optional per-canonical-bone alias overrides.
 * @return {{ bones: Object<string, Object3D>, names: Object<string, string>, reverseMap: Map<string, string>, unmapped: Array<string>, coverage: number, detectedRig: ('mixamo'|'rigify'|'vrm'|'rusty3js'|'generic') }} Detected bone mapping summary.
 */
function detectHumanoidBoneMap( root, customAliases = {} ) {

	const targetRoot = _resolveRootObject( root );
	const candidates = [];

	if ( targetRoot && typeof targetRoot.traverse === 'function' ) {

		targetRoot.traverse( ( node ) => {

			if (
				! node.name ||
				node.isMesh ||
				node.isLight ||
				node.isCamera ||
				node.isPoints ||
				node.isLine ||
				node.isSprite
			) {

				return;

			}

			candidates.push( {
				node,
				isBone: node.isBone === true,
				parsed: _parseBoneName( node.name )
			} );

		} );

	}

	const bones = {};
	const names = {};
	const reverseMap = new Map();
	const usedNodes = new Set();

	function _assign( canonicalKey, candidate ) {

		bones[ canonicalKey ] = candidate.node;
		names[ canonicalKey ] = candidate.node.name;
		reverseMap.set( candidate.node.name, canonicalKey );
		usedNodes.add( candidate.node );

	}

	function _scoreCandidate( canonicalKey, candidate, aliases, customPatterns ) {

		if ( usedNodes.has( candidate.node ) ) return - Infinity;

		const boneBonus = candidate.isBone ? 500 : 0;

		// 1. Explicit custom alias match
		for ( let i = 0; i < customPatterns.length; i ++ ) {

			if ( _matchesCustomPattern( candidate, customPatterns[ i ] ) ) {

				return 10000 - i * 10 + boneBonus;

			}

		}

		if ( candidate.parsed.isControlOrHelper ) return - Infinity;

		const expected = _expectedSide( canonicalKey );

		if ( candidate.parsed.side !== expected ) return - Infinity;

		const aliasIndex = aliases.indexOf( candidate.parsed.base );

		if ( aliasIndex === - 1 ) return - Infinity;

		let score = 1000 - aliasIndex * 20 + boneBonus;

		if ( candidate.parsed.isDeform ) score += 200;
		if ( candidate.parsed.isOrg ) score -= 50;
		if ( candidate.parsed.isTwistSegment ) score -= 300;
		if ( candidate.node.name === canonicalKey ) score += 100;

		return score;

	}

	function _pickBest( canonicalKey, aliases, customPatterns ) {

		let best = null;
		let bestScore = - Infinity;

		for ( let i = 0; i < candidates.length; i ++ ) {

			const candidate = candidates[ i ];
			const score = _scoreCandidate( canonicalKey, candidate, aliases, customPatterns );

			if ( score > bestScore ) {

				bestScore = score;
				best = candidate;

			}

		}

		return best;

	}

	// Pass 1: Check explicit hips first so Blender Rigify's numbered spine (`DEF-spine` = pelvis,
	// `DEF-spine.001` = lumbar spine, `DEF-spine.003` = chest, `DEF-spine.004` = neck, `DEF-spine.006` = head)
	// can be detected unambiguously when no explicit `hips`/`pelvis` bone is present.
	const hipsCustom = _normalizeCustomPatterns( customAliases.hips );
	const explicitHips = _pickBest( 'hips', HUMANOID_BONE_ALIASES.hips, hipsCustom );

	if ( explicitHips ) {

		_assign( 'hips', explicitHips );

	} else {

		const rigifyRootSpine = _pickBest( 'hips', [ 'spine' ], [] );
		const hasNumberedRigifySpine = candidates.some( ( c ) =>
			! c.parsed.isControlOrHelper &&
			c.parsed.side === null &&
			( c.parsed.base === 'spine001' || c.parsed.base === 'spine002' || c.parsed.base === 'spine003' )
		);

		if ( rigifyRootSpine && hasNumberedRigifySpine ) {

			_assign( 'hips', rigifyRootSpine );

		}

	}

	// Pass 2: Map all remaining canonical humanoid bones in priority order
	for ( let i = 0; i < CANONICAL_HUMANOID_BONES.length; i ++ ) {

		const canonicalKey = CANONICAL_HUMANOID_BONES[ i ];

		if ( bones[ canonicalKey ] ) continue;

		const customPatterns = _normalizeCustomPatterns( customAliases[ canonicalKey ] );
		const aliases = HUMANOID_BONE_ALIASES[ canonicalKey ] || [];
		const best = _pickBest( canonicalKey, aliases, customPatterns );

		if ( best ) {

			_assign( canonicalKey, best );

		}

	}

	const unmapped = [];

	for ( let i = 0; i < CANONICAL_HUMANOID_BONES.length; i ++ ) {

		const canonicalKey = CANONICAL_HUMANOID_BONES[ i ];

		if ( ! bones[ canonicalKey ] ) {

			unmapped.push( canonicalKey );

		}

	}

	const mappedCount = CANONICAL_HUMANOID_BONES.length - unmapped.length;
	const coverage = mappedCount / CANONICAL_HUMANOID_BONES.length;
	const detectedRig = _classifyRig( bones, candidates );

	return {
		bones,
		names,
		reverseMap,
		unmapped,
		coverage,
		detectedRig
	};

}

function _buildSanitizedLookup( boneMap ) {

	const sanitized = new Map();

	for ( const [ rawName, canonicalKey ] of boneMap.reverseMap.entries() ) {

		sanitized.set( PropertyBinding.sanitizeNodeName( rawName ), canonicalKey );

	}

	return sanitized;

}

function _extractTrackBindingInfo( trackName ) {

	const parsed = PropertyBinding.parseTrackName( trackName );
	const propertyName = parsed.propertyName;
	const propertyIndex = parsed.propertyIndex;

	if ( parsed.objectName === 'bones' && parsed.objectIndex !== undefined ) {

		return {
			rawBoneName: parsed.objectIndex,
			parsedNodeName: parsed.objectIndex,
			propertyName,
			propertyIndex,
			objectName: parsed.objectName
		};

	}

	// PropertyBinding.parseTrackName discards colon/slash prefixes (`directoryName`), so recover
	// the raw node path before `.propertyName` (e.g. `mixamorig:Hips` from `mixamorig:Hips.quaternion`).
	const suffix = propertyIndex !== undefined
		? `.${ propertyName }[${ propertyIndex }]`
		: `.${ propertyName }`;
	let rawPrefix = trackName.endsWith( suffix )
		? trackName.slice( 0, trackName.length - suffix.length )
		: ( parsed.nodeName || '' );

	if ( parsed.objectName ) {

		const objSuffix = parsed.objectIndex !== undefined
			? `.${ parsed.objectName }[${ parsed.objectIndex }]`
			: `.${ parsed.objectName }`;

		if ( rawPrefix.endsWith( objSuffix ) ) {

			rawPrefix = rawPrefix.slice( 0, rawPrefix.length - objSuffix.length );

		}

	}

	return {
		rawBoneName: rawPrefix,
		parsedNodeName: parsed.nodeName || '',
		propertyName,
		propertyIndex,
		objectName: parsed.objectName
	};

}

function _resolveCanonicalFromTrack( info, sourceMap, sanitizedLookup ) {

	const candidatesToTry = [];

	if ( info.rawBoneName ) {

		candidatesToTry.push( info.rawBoneName );

		if ( info.rawBoneName.includes( '/' ) ) {

			const parts = info.rawBoneName.split( '/' );
			candidatesToTry.push( parts[ parts.length - 1 ] );

		}

	}

	if ( info.parsedNodeName && info.parsedNodeName !== info.rawBoneName ) {

		candidatesToTry.push( info.parsedNodeName );

	}

	for ( let i = 0; i < candidatesToTry.length; i ++ ) {

		const name = candidatesToTry[ i ];

		if ( sourceMap.reverseMap.has( name ) ) {

			return sourceMap.reverseMap.get( name );

		}

		const sanitizedName = PropertyBinding.sanitizeNodeName( name );

		if ( sanitizedLookup.has( sanitizedName ) ) {

			return sanitizedLookup.get( sanitizedName );

		}

	}

	// Fallback: normalize track bone name and match against mapped canonical slots
	for ( let i = 0; i < candidatesToTry.length; i ++ ) {

		const parsed = _parseBoneName( candidatesToTry[ i ] );

		if ( ! parsed.base || parsed.isControlOrHelper ) continue;

		for ( let k = 0; k < CANONICAL_HUMANOID_BONES.length; k ++ ) {

			const canonicalKey = CANONICAL_HUMANOID_BONES[ k ];

			if ( ! sourceMap.bones[ canonicalKey ] ) continue;
			if ( _expectedSide( canonicalKey ) !== parsed.side ) continue;

			const aliases = HUMANOID_BONE_ALIASES[ canonicalKey ];

			if ( aliases && aliases.indexOf( parsed.base ) !== - 1 ) {

				return canonicalKey;

			}

		}

	}

	return null;

}

function _getParentWorldRestInRoot( bone, rootObj, qRootInv, targetQuat ) {

	if ( bone === rootObj || ! bone.parent ) {

		return targetQuat.identity();

	}

	bone.parent.getWorldQuaternion( targetQuat );
	return targetQuat.premultiply( qRootInv ).normalize();

}

function _getParentMatrixInRoot( bone, rootObj, mRootInv, targetMatrix ) {

	if ( bone === rootObj || ! bone.parent ) {

		return targetMatrix.identity();

	}

	return targetMatrix.multiplyMatrices( mRootInv, bone.parent.matrixWorld );

}

function _getBoneHeightInRoot( bone, rootObj, mRootInv ) {

	if ( ! bone ) return 0;

	if ( bone === rootObj ) {

		return bone.position.y;

	}

	_vHipsRoot.setFromMatrixPosition( bone.matrixWorld ).applyMatrix4( mRootInv );
	return _vHipsRoot.y;

}

function _formatTargetTrackName( targetBone, propertyName, propertyIndex ) {

	const safeNode = _RESERVED_TRACK_CHARS_RE.test( targetBone.name )
		? targetBone.uuid
		: targetBone.name;

	if ( propertyIndex !== undefined ) {

		return `${ safeNode }.${ propertyName }[${ propertyIndex }]`;

	}

	return `${ safeNode }.${ propertyName }`;

}

/**
 * Retargets an {@link AnimationClip} from a source humanoid skeleton onto a target humanoid
 * skeleton with world-aligned rest-pose delta quaternion conversion and proportional hips
 * height scaling.
 *
 * Quaternion retargeting computes for every keyframe:
 * `qTargetLocal(t) = qTargetParentWorldRest^-1 * qSrcParentWorldRest * qSrcDelta * qSrcParentWorldRest^-1 * qTargetParentWorldRest * qTargetRest`
 * where `qSrcDelta = qSrcLocal(t) * qSrcRest^-1`, ensuring identical world-space rotations
 * even across skeletons with differing local bone roll or T-pose vs A-pose rest axes.
 *
 * @param {AnimationClip} sourceClip - Source animation clip to retarget.
 * @param {Object3D|Object} sourceRoot - Source skeleton root `Object3D` (or character rig handle) in rest pose.
 * @param {Object3D|Object} targetRoot - Target skeleton root `Object3D` (or character rig handle) in rest pose.
 * @param {Object} [options={}] - Retargeting options.
 * @param {string} [options.name] - Output clip name (defaults to `sourceClip.name + '_retargeted'`).
 * @param {Object} [options.sourceMap] - Optional precomputed `detectHumanoidBoneMap( sourceRoot )` result.
 * @param {Object} [options.targetMap] - Optional precomputed `detectHumanoidBoneMap( targetRoot )` result.
 * @param {Object} [options.sourceAliases] - Optional custom aliases passed to `detectHumanoidBoneMap( sourceRoot )`.
 * @param {Object} [options.targetAliases] - Optional custom aliases passed to `detectHumanoidBoneMap( targetRoot )`.
 * @param {number} [options.hipScale] - Explicit hips position scale multiplier (defaults to `targetHipsY / sourceHipsY`).
 * @param {boolean} [options.preserveRootXZ=true] - When `true`, preserves scaled horizontal XZ root motion on hips `.position` tracks; when `false`, locks XZ to target rest position.
 * @param {boolean} [options.includeUnmappedTracks=false] - When `true`, preserves morph-target or custom scalar tracks that do not map to a canonical bone.
 * @return {AnimationClip} A new retargeted animation clip ready for `AnimationMixer` on `targetRoot`.
 */
function retargetClip( sourceClip, sourceRoot, targetRoot, options = {} ) {

	const srcObj = _resolveRootObject( sourceRoot );
	const tgtObj = _resolveRootObject( targetRoot );

	srcObj.updateWorldMatrix( true, true );
	tgtObj.updateWorldMatrix( true, true );

	const sourceMap = options.sourceMap || detectHumanoidBoneMap( srcObj, options.sourceAliases );
	const targetMap = options.targetMap || detectHumanoidBoneMap( tgtObj, options.targetAliases );
	const sanitizedLookup = _buildSanitizedLookup( sourceMap );

	const preserveRootXZ = options.preserveRootXZ !== false;
	const includeUnmappedTracks = options.includeUnmappedTracks === true;

	_mSrcRootInv.copy( srcObj.matrixWorld ).invert();
	_mTgtRootInv.copy( tgtObj.matrixWorld ).invert();
	srcObj.getWorldQuaternion( _qSrcRootInv ).invert();
	tgtObj.getWorldQuaternion( _qTgtRootInv ).invert();

	const sourceHipsY = _getBoneHeightInRoot( sourceMap.bones.hips, srcObj, _mSrcRootInv );
	const targetHipsY = _getBoneHeightInRoot( targetMap.bones.hips, tgtObj, _mTgtRootInv );
	const defaultHipScale = ( Math.abs( sourceHipsY ) > 1e-6 ) ? ( targetHipsY / sourceHipsY ) : 1;
	const hipScale = ( typeof options.hipScale === 'number' && Number.isFinite( options.hipScale ) )
		? options.hipScale
		: defaultHipScale;

	const outTracks = [];
	const emittedTrackNames = new Set();

	for ( let i = 0, n = sourceClip.tracks.length; i < n; i ++ ) {

		const track = sourceClip.tracks[ i ];
		const info = _extractTrackBindingInfo( track.name );
		const canonicalKey = _resolveCanonicalFromTrack( info, sourceMap, sanitizedLookup );

		if ( canonicalKey && sourceMap.bones[ canonicalKey ] && targetMap.bones[ canonicalKey ] ) {

			const srcBone = sourceMap.bones[ canonicalKey ];
			const tgtBone = targetMap.bones[ canonicalKey ];
			const targetTrackName = _formatTargetTrackName( tgtBone, info.propertyName, info.propertyIndex );

			if ( emittedTrackNames.has( targetTrackName ) ) continue;

			if ( info.propertyName === 'quaternion' && track.ValueTypeName === 'quaternion' ) {

				_getParentWorldRestInRoot( srcBone, srcObj, _qSrcRootInv, _qSrcParentWorldRest );
				_getParentWorldRestInRoot( tgtBone, tgtObj, _qTgtRootInv, _qTgtParentWorldRest );

				_qSrcRest.copy( srcBone.quaternion ).normalize();
				_qSrcRestInv.copy( _qSrcRest ).invert();
				_qTgtRest.copy( tgtBone.quaternion ).normalize();

				// qPre  = qTargetParentWorldRest^-1 * qSrcParentWorldRest
				// qPost = qSrcParentWorldRest^-1 * qTargetParentWorldRest * qTargetRest
				_qPre.copy( _qTgtParentWorldRest ).invert().multiply( _qSrcParentWorldRest );
				_qPost.copy( _qPre ).invert().multiply( _qTgtRest );

				const isCubicSpline = Boolean(
					track.createInterpolant &&
					track.createInterpolant.isInterpolantFactoryMethodGLTFCubicSpline
				);

				const times = track.times;
				const values = track.values;
				const keyCount = times.length;
				const outValues = new Float32Array( keyCount * 4 );

				for ( let k = 0; k < keyCount; k ++ ) {

					const srcOffset = isCubicSpline ? ( k * 12 + 4 ) : ( k * 4 );
					_qSrcLocal.fromArray( values, srcOffset ).normalize();

					// qSrcDelta = qSrcLocal(t) * qSrcRest^-1
					_qSrcDelta.copy( _qSrcLocal ).multiply( _qSrcRestInv );

					// qTargetLocal(t) = qPre * qSrcDelta * qPost
					_qOut.copy( _qPre ).multiply( _qSrcDelta ).multiply( _qPost ).normalize();

					// Enforce quaternion hemisphere continuity for shortest-arc slerp playback
					if ( k > 0 && _qOut.dot( _qPrev ) < 0 ) {

						_qOut.set( - _qOut.x, - _qOut.y, - _qOut.z, - _qOut.w );

					}

					_qPrev.copy( _qOut );
					_qOut.toArray( outValues, k * 4 );

				}

				const outTrack = new QuaternionKeyframeTrack(
					targetTrackName,
					times.slice(),
					outValues,
					track.getInterpolation()
				);
				outTracks.push( outTrack );
				emittedTrackNames.add( targetTrackName );

			} else if ( info.propertyName === 'position' && track.ValueTypeName === 'vector' ) {

				// Retarget hips translation proportionally; skip non-hips bone positions whose lengths differ per rig
				if ( canonicalKey !== 'hips' ) continue;

				_getParentMatrixInRoot( srcBone, srcObj, _mSrcRootInv, _mSrcParentInRoot );
				_getParentMatrixInRoot( tgtBone, tgtObj, _mTgtRootInv, _mTgtParentInRoot );
				_mTgtParentInRootInv.copy( _mTgtParentInRoot ).invert();

				_vSrcRestPos.copy( srcBone.position );
				_vTgtRestPos.copy( tgtBone.position );

				const isCubicSpline = Boolean(
					track.createInterpolant &&
					track.createInterpolant.isInterpolantFactoryMethodGLTFCubicSpline
				);

				const times = track.times;
				const values = track.values;
				const keyCount = times.length;
				const outValues = new Float32Array( keyCount * 3 );

				for ( let k = 0; k < keyCount; k ++ ) {

					const srcOffset = isCubicSpline ? ( k * 9 + 3 ) : ( k * 3 );
					_vSrcKeyPos.fromArray( values, srcOffset );

					// Transform source local displacement into rig-root space, scale proportionally,
					// optionally zero horizontal XZ drift, and project back to target hips parent space
					_vDeltaLocal.subVectors( _vSrcKeyPos, _vSrcRestPos );
					_vDeltaRoot.copy( _vDeltaLocal ).applyMatrix4( _mSrcParentInRoot ).sub(
						_vOutPos.setFromMatrixPosition( _mSrcParentInRoot )
					);
					_vDeltaRoot.multiplyScalar( hipScale );

					if ( ! preserveRootXZ ) {

						_vDeltaRoot.x = 0;
						_vDeltaRoot.z = 0;

					}

					// Transform root-space displacement into target parent local space (preserving parent scale)
					_vOutPos.copy( _vDeltaRoot ).applyMatrix4( _mTgtParentInRootInv ).sub(
						_vDeltaLocal.setFromMatrixPosition( _mTgtParentInRootInv )
					);
					_vOutPos.add( _vTgtRestPos );
					_vOutPos.toArray( outValues, k * 3 );

				}

				const outTrack = new VectorKeyframeTrack(
					targetTrackName,
					times.slice(),
					outValues,
					track.getInterpolation()
				);
				outTracks.push( outTrack );
				emittedTrackNames.add( targetTrackName );

			} else if ( includeUnmappedTracks ) {

				const clonedTrack = track.clone();
				clonedTrack.name = targetTrackName;
				outTracks.push( clonedTrack );
				emittedTrackNames.add( targetTrackName );

			}

		} else if ( includeUnmappedTracks ) {

			if ( ! emittedTrackNames.has( track.name ) ) {

				outTracks.push( track.clone() );
				emittedTrackNames.add( track.name );

			}

		}

	}

	const outName = options.name || `${ sourceClip.name || 'clip' }_retargeted`;
	const result = new AnimationClip( outName, sourceClip.duration, outTracks, sourceClip.blendMode );

	if ( sourceClip.userData ) {

		result.userData = JSON.parse( JSON.stringify( sourceClip.userData ) );

	}

	return result;

}

function _markBoneKeys( mask, bones, keys, weight = 1 ) {

	for ( let i = 0; i < keys.length; i ++ ) {

		const bone = bones[ keys[ i ] ];

		if ( bone && bone.name ) {

			mask.setBone( bone.name, weight );

		}

	}

}

function _markIntermediateChain( mask, startBone, endBone, weight = 1 ) {

	if ( ! startBone || ! endBone ) return;

	let curr = endBone.parent;
	let guard = 0;

	while ( curr && curr !== startBone && guard < 16 ) {

		if ( curr.name ) mask.setBone( curr.name, weight );
		curr = curr.parent;
		guard ++;

	}

}

/**
 * Builds a ready-to-use set of layered {@link BoneMask} instances for a humanoid rig
 * (`fullBody`, `upperBody`, `lowerBody`, `leftArm`, `rightArm`, `arms`, `head`, `spine`)
 * using {@link detectHumanoidBoneMap}.
 *
 * @param {Object3D|Object} root - Humanoid skeleton root `Object3D` (or character rig handle).
 * @param {Object} [options={}] - Optional configuration.
 * @param {Object} [options.boneMap] - Optional precomputed `detectHumanoidBoneMap( root )` result.
 * @param {Object} [options.customAliases] - Optional custom aliases passed to `detectHumanoidBoneMap( root )`.
 * @return {{ fullBody: BoneMask, upperBody: BoneMask, lowerBody: BoneMask, leftArm: BoneMask, rightArm: BoneMask, arms: BoneMask, head: BoneMask, spine: BoneMask }} Layered humanoid bone masks.
 */
function createHumanoidBoneMasks( root, options = {} ) {

	const boneMap = options.boneMap || detectHumanoidBoneMap( root, options.customAliases );
	const bones = boneMap.bones;

	const upperKeys = [
		'spine', 'chest', 'neck', 'head', 'jaw',
		'shoulderL', 'upperArmL', 'forearmL', 'handL',
		'shoulderR', 'upperArmR', 'forearmR', 'handR'
	];
	const lowerKeys = [
		'hips', 'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'
	];
	const leftArmKeys = [ 'shoulderL', 'upperArmL', 'forearmL', 'handL' ];
	const rightArmKeys = [ 'shoulderR', 'upperArmR', 'forearmR', 'handR' ];
	const headKeys = [ 'neck', 'head', 'jaw' ];
	const spineKeys = [ 'spine', 'chest' ];

	// Full body mask
	const fullBody = new BoneMask( 0 );

	if ( bones.hips ) fullBody.setBranch( bones.hips, 1 );

	_markBoneKeys( fullBody, bones, CANONICAL_HUMANOID_BONES, 1 );

	// Upper body mask (spine upward, explicitly excluding hips & legs)
	const upperBody = new BoneMask( 0 );

	if ( bones.spine ) upperBody.setBranch( bones.spine, 1 );
	else if ( bones.chest ) upperBody.setBranch( bones.chest, 1 );

	_markBoneKeys( upperBody, bones, upperKeys, 1 );
	_markIntermediateChain( upperBody, bones.spine, bones.chest, 1 );
	_markBoneKeys( upperBody, bones, lowerKeys, 0 );

	// Lower body mask (hips + both leg branches)
	const lowerBody = new BoneMask( 0 );

	if ( bones.hips && bones.hips.name ) lowerBody.setBone( bones.hips.name, 1 );
	if ( bones.thighL ) lowerBody.setBranch( bones.thighL, 1 );
	if ( bones.thighR ) lowerBody.setBranch( bones.thighR, 1 );

	_markBoneKeys( lowerBody, bones, lowerKeys, 1 );

	// Left arm mask
	const leftArm = new BoneMask( 0 );

	if ( bones.shoulderL ) leftArm.setBranch( bones.shoulderL, 1 );
	else if ( bones.upperArmL ) leftArm.setBranch( bones.upperArmL, 1 );

	_markBoneKeys( leftArm, bones, leftArmKeys, 1 );

	// Right arm mask
	const rightArm = new BoneMask( 0 );

	if ( bones.shoulderR ) rightArm.setBranch( bones.shoulderR, 1 );
	else if ( bones.upperArmR ) rightArm.setBranch( bones.upperArmR, 1 );

	_markBoneKeys( rightArm, bones, rightArmKeys, 1 );

	// Combined arms mask
	const arms = new BoneMask( 0 );

	for ( const [ name, weight ] of leftArm.weights.entries() ) {

		arms.setBone( name, weight );

	}

	for ( const [ name, weight ] of rightArm.weights.entries() ) {

		arms.setBone( name, weight );

	}

	// Head mask (neck, head, jaw, facial attachments)
	const head = new BoneMask( 0 );

	if ( bones.neck ) head.setBranch( bones.neck, 1 );
	else if ( bones.head ) head.setBranch( bones.head, 1 );

	_markBoneKeys( head, bones, headKeys, 1 );

	// Spine core mask (spine + intermediate vertebrae + chest, without arm/head bleed)
	const spine = new BoneMask( 0 );
	_markBoneKeys( spine, bones, spineKeys, 1 );
	_markIntermediateChain( spine, bones.spine, bones.chest, 1 );

	return {
		fullBody,
		upperBody,
		lowerBody,
		leftArm,
		rightArm,
		arms,
		head,
		spine
	};

}

export {
	CANONICAL_HUMANOID_BONES,
	HUMANOID_BONE_ALIASES,
	detectHumanoidBoneMap,
	retargetClip,
	createHumanoidBoneMasks
};
