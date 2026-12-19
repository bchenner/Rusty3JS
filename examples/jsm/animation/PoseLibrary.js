import {
	MathUtils,
	Quaternion,
	Vector3
} from 'three';

const _qTarget = /*@__PURE__*/ new Quaternion();
const _qCurrent = /*@__PURE__*/ new Quaternion();
const _qRef = /*@__PURE__*/ new Quaternion();
const _qTmp = /*@__PURE__*/ new Quaternion();
const _qAccum = /*@__PURE__*/ new Quaternion();
const _vHipsTarget = /*@__PURE__*/ new Vector3();

const _DEFAULT_HIPS_BIND_CACHE = new WeakMap();

const _CORE_BONE_KEYS = Object.freeze( [
	'hips', 'spine', 'chest', 'neck', 'head', 'jaw',
	'shoulderL', 'upperArmL', 'forearmL', 'handL',
	'shoulderR', 'upperArmR', 'forearmR', 'handR',
	'thighL', 'shinL', 'footL',
	'thighR', 'shinR', 'footR'
] );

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

function _quatFromYXZ( x, y, z ) {

	const c1 = Math.cos( x * 0.5 );
	const c2 = Math.cos( y * 0.5 );
	const c3 = Math.cos( z * 0.5 );
	const s1 = Math.sin( x * 0.5 );
	const s2 = Math.sin( y * 0.5 );
	const s3 = Math.sin( z * 0.5 );

	const qx = s1 * c2 * c3 + c1 * s2 * s3;
	const qy = c1 * s2 * c3 - s1 * c2 * s3;
	const qz = c1 * c2 * s3 - s1 * s2 * c3;
	const qw = c1 * c2 * c3 + s1 * s2 * s3;

	const len = Math.hypot( qx, qy, qz, qw ) || 1;
	return { x: qx / len, y: qy / len, z: qz / len, w: qw / len };

}

function _normalizeQuatObj( q ) {

	if ( ! q || typeof q !== 'object' ) {

		return { x: 0, y: 0, z: 0, w: 1 };

	}

	const x = Number.isFinite( q.x ) ? q.x : 0;
	const y = Number.isFinite( q.y ) ? q.y : 0;
	const z = Number.isFinite( q.z ) ? q.z : 0;
	const w = Number.isFinite( q.w ) ? q.w : 1;
	const len = Math.hypot( x, y, z, w );

	if ( len < 1e-8 ) {

		return { x: 0, y: 0, z: 0, w: 1 };

	}

	return { x: x / len, y: y / len, z: z / len, w: w / len };

}

function _buildStandardPose( name, eulerMap, hipsOffset, expression, description ) {

	const bones = {};

	for ( let i = 0; i < _CORE_BONE_KEYS.length; i ++ ) {

		const key = _CORE_BONE_KEYS[ i ];
		const e = eulerMap[ key ];

		if ( e ) {

			bones[ key ] = _quatFromYXZ( e[ 0 ], e[ 1 ], e[ 2 ] );

		} else {

			bones[ key ] = { x: 0, y: 0, z: 0, w: 1 };

		}

	}

	return {
		name,
		bones,
		hipsOffset: {
			x: hipsOffset ? hipsOffset.x : 0,
			y: hipsOffset ? hipsOffset.y : 0,
			z: hipsOffset ? hipsOffset.z : 0
		},
		hipsOffsetSpace: 'delta',
		referenceHeight: 1.72,
		expression: expression ? { name: expression.name, weight: expression.weight ?? 1 } : null,
		metadata: {
			builtIn: true,
			description: description || ''
		}
	};

}

/**
 * Frozen studio pose library containing expressive full-body key poses with
 * bone quaternion rotations, hips offsets, and facial expression presets.
 *
 * @constant
 * @type {Readonly<Object>}
 */
const STANDARD_POSES = _deepFreeze( {
	NEUTRAL: _buildStandardPose(
		'NEUTRAL',
		{},
		{ x: 0, y: 0, z: 0 },
		{ name: 'neutral', weight: 1 },
		'Upright neutral bind pose.'
	),
	IDLE_RELAXED: _buildStandardPose(
		'IDLE_RELAXED',
		{
			hips: [ 0, 0.08, - 0.04 ],
			spine: [ 0.03, - 0.04, 0.03 ],
			chest: [ 0.02, - 0.04, 0.02 ],
			head: [ 0.03, - 0.06, - 0.05 ],
			shoulderL: [ 0, 0, - 0.05 ],
			upperArmL: [ - 0.08, 0.06, 0.12 ],
			forearmL: [ - 0.28, 0, 0 ],
			shoulderR: [ 0, 0, 0.05 ],
			upperArmR: [ - 0.10, - 0.06, - 0.14 ],
			forearmR: [ - 0.32, 0, 0 ],
			thighL: [ - 0.06, 0.08, 0.05 ],
			shinL: [ 0.12, 0, 0 ],
			thighR: [ 0.04, - 0.06, - 0.04 ],
			shinR: [ 0.08, 0, 0 ]
		},
		{ x: 0.02, y: - 0.02, z: 0 },
		{ name: 'happy', weight: 0.25 },
		'Relaxed contrapposto standing pose.'
	),
	PRESENTING_RIGHT: _buildStandardPose(
		'PRESENTING_RIGHT',
		{
			hips: [ 0, - 0.12, 0 ],
			spine: [ 0.02, - 0.08, 0.03 ],
			chest: [ 0.02, - 0.10, 0.04 ],
			neck: [ 0, 0.08, 0 ],
			head: [ - 0.03, 0.14, - 0.04 ],
			shoulderR: [ 0, 0, - 0.12 ],
			upperArmR: [ - 0.62, - 0.25, - 0.95 ],
			forearmR: [ - 0.42, - 0.30, 0 ],
			handR: [ 0.15, 0, - 0.18 ],
			shoulderL: [ 0, 0, 0.04 ],
			upperArmL: [ - 0.25, 0.18, 0.16 ],
			forearmL: [ - 0.92, 0.28, 0 ],
			thighL: [ - 0.05, 0.08, 0.05 ],
			shinL: [ 0.10, 0, 0 ],
			thighR: [ 0.04, - 0.10, - 0.06 ],
			shinR: [ 0.08, 0, 0 ]
		},
		{ x: 0, y: - 0.01, z: 0 },
		{ name: 'happy', weight: 0.8 },
		'Open welcoming presenter gesture to character right.'
	),
	THINKING: _buildStandardPose(
		'THINKING',
		{
			hips: [ 0, 0.06, - 0.03 ],
			spine: [ 0.05, - 0.05, 0.03 ],
			chest: [ 0.06, - 0.06, 0.04 ],
			neck: [ 0.06, 0.04, 0.04 ],
			head: [ 0.10, 0.08, 0.14 ],
			shoulderR: [ 0, 0, - 0.08 ],
			upperArmR: [ - 1.05, 0.35, - 0.18 ],
			forearmR: [ - 1.85, 0.22, 0.12 ],
			handR: [ - 0.18, 0, 0.10 ],
			shoulderL: [ 0, 0, 0.06 ],
			upperArmL: [ - 0.55, - 0.35, 0.12 ],
			forearmL: [ - 1.45, - 0.65, 0 ],
			thighL: [ - 0.04, 0.06, 0.04 ],
			shinL: [ 0.08, 0, 0 ],
			thighR: [ 0.03, - 0.06, - 0.04 ],
			shinR: [ 0.06, 0, 0 ]
		},
		{ x: 0.01, y: - 0.015, z: 0 },
		{ name: 'focused', weight: 0.75 },
		'Pondering chin-rest pose with crossed supporting arm.'
	),
	CELEBRATE: _buildStandardPose(
		'CELEBRATE',
		{
			hips: [ - 0.04, 0, 0 ],
			spine: [ - 0.08, 0, 0 ],
			chest: [ - 0.12, 0, 0 ],
			neck: [ - 0.08, 0, 0 ],
			head: [ - 0.14, 0, 0 ],
			shoulderL: [ 0, 0, 0.24 ],
			upperArmL: [ - 0.22, 0.15, 2.52 ],
			forearmL: [ - 0.24, 0, - 0.12 ],
			shoulderR: [ 0, 0, - 0.24 ],
			upperArmR: [ - 0.22, - 0.15, - 2.52 ],
			forearmR: [ - 0.24, 0, 0.12 ],
			thighL: [ - 0.08, 0.12, 0.14 ],
			shinL: [ 0.16, 0, 0 ],
			thighR: [ - 0.08, - 0.12, - 0.14 ],
			shinR: [ 0.16, 0, 0 ]
		},
		{ x: 0, y: 0.02, z: 0 },
		{ name: 'happy', weight: 1.0 },
		'Joyful victory pose with both arms raised overhead.'
	),
	HERO_LANDING: _buildStandardPose(
		'HERO_LANDING',
		{
			hips: [ 0.28, - 0.18, 0.06 ],
			spine: [ 0.36, 0.10, - 0.04 ],
			chest: [ 0.34, 0.18, - 0.05 ],
			neck: [ - 0.32, - 0.05, 0 ],
			head: [ - 0.46, - 0.08, 0.04 ],
			shoulderR: [ 0, 0, - 0.12 ],
			upperArmR: [ - 0.88, - 0.15, - 0.20 ],
			forearmR: [ - 0.18, 0, 0 ],
			handR: [ 0.25, 0, 0 ],
			shoulderL: [ 0, 0, 0.18 ],
			upperArmL: [ 0.95, - 0.25, 0.85 ],
			forearmL: [ - 0.45, 0, 0 ],
			thighR: [ - 1.42, - 0.15, - 0.18 ],
			shinR: [ 1.55, 0, 0 ],
			footR: [ - 0.18, 0, 0 ],
			thighL: [ 0.32, 0.12, 0.18 ],
			shinL: [ 1.48, 0, 0 ],
			footL: [ - 0.45, 0, 0 ]
		},
		{ x: 0, y: - 0.34, z: 0 },
		{ name: 'serious', weight: 0.9 },
		'Three-point cinematic superhero landing crouch.'
	),
	POINTING: _buildStandardPose(
		'POINTING',
		{
			hips: [ 0, 0.14, 0 ],
			spine: [ 0.04, 0.06, 0 ],
			chest: [ 0.04, 0.10, 0 ],
			neck: [ 0, - 0.12, 0 ],
			head: [ - 0.02, - 0.16, 0 ],
			shoulderR: [ 0, 0, - 0.10 ],
			upperArmR: [ - 1.48, - 0.18, - 0.12 ],
			forearmR: [ - 0.08, 0, 0 ],
			shoulderL: [ 0, 0, 0.06 ],
			upperArmL: [ 0.14, 0.08, 0.18 ],
			forearmL: [ - 0.45, 0, 0 ],
			thighL: [ - 0.12, 0.10, 0.06 ],
			shinL: [ 0.16, 0, 0 ],
			thighR: [ 0.10, - 0.10, - 0.06 ],
			shinR: [ 0.14, 0, 0 ]
		},
		{ x: 0, y: - 0.015, z: 0 },
		{ name: 'focused', weight: 0.7 },
		'Confident forward directional pointing stance.'
	),
	SHRUG: _buildStandardPose(
		'SHRUG',
		{
			hips: [ 0, 0, 0 ],
			spine: [ - 0.03, 0, 0 ],
			chest: [ - 0.04, 0, 0 ],
			neck: [ 0.05, 0, 0.08 ],
			head: [ 0.04, 0.06, 0.16 ],
			shoulderL: [ 0, 0, 0.34 ],
			upperArmL: [ - 0.22, - 0.20, 0.58 ],
			forearmL: [ - 1.28, - 0.45, 0.18 ],
			handL: [ 0.22, 0, 0.25 ],
			shoulderR: [ 0, 0, - 0.34 ],
			upperArmR: [ - 0.22, 0.20, - 0.58 ],
			forearmR: [ - 1.28, 0.45, - 0.18 ],
			handR: [ 0.22, 0, - 0.25 ],
			thighL: [ - 0.04, 0.08, 0.06 ],
			shinL: [ 0.08, 0, 0 ],
			thighR: [ - 0.04, - 0.08, - 0.06 ],
			shinR: [ 0.08, 0, 0 ]
		},
		{ x: 0, y: - 0.01, z: 0 },
		{ name: 'surprised', weight: 0.6 },
		'Expressive open-palmed shrug.'
	)
} );

function _clonePoseData( poseData, nameOverride ) {

	if ( ! poseData || typeof poseData !== 'object' ) return null;

	const bonesOut = {};
	const srcBones = poseData.bones || {};
	const keys = Object.keys( srcBones );

	for ( let i = 0; i < keys.length; i ++ ) {

		const k = keys[ i ];
		bonesOut[ k ] = _normalizeQuatObj( srcBones[ k ] );

	}

	let hipsOffset = null;

	if ( poseData.hipsOffset && typeof poseData.hipsOffset === 'object' ) {

		hipsOffset = {
			x: Number.isFinite( poseData.hipsOffset.x ) ? poseData.hipsOffset.x : 0,
			y: Number.isFinite( poseData.hipsOffset.y ) ? poseData.hipsOffset.y : 0,
			z: Number.isFinite( poseData.hipsOffset.z ) ? poseData.hipsOffset.z : 0
		};

	}

	let expression = null;

	if ( typeof poseData.expression === 'string' ) {

		expression = { name: poseData.expression, weight: 1 };

	} else if ( poseData.expression && typeof poseData.expression === 'object' && typeof poseData.expression.name === 'string' ) {

		expression = {
			name: poseData.expression.name,
			weight: Number.isFinite( poseData.expression.weight ) ? MathUtils.clamp( poseData.expression.weight, 0, 1 ) : 1
		};

	}

	const result = {
		name: nameOverride ?? poseData.name ?? 'UnnamedPose',
		bones: bonesOut,
		hipsOffset,
		hipsOffsetSpace: poseData.hipsOffsetSpace === 'local' ? 'local' : 'delta',
		expression,
		metadata: poseData.metadata && typeof poseData.metadata === 'object'
			? JSON.parse( JSON.stringify( poseData.metadata ) )
			: {}
	};

	if ( typeof poseData.referenceHeight === 'number' && Number.isFinite( poseData.referenceHeight ) && poseData.referenceHeight > 0 ) {

		result.referenceHeight = poseData.referenceHeight;

	}

	return result;

}

function _swapBoneSideName( name ) {

	// Suffix *L <-> *R (e.g. upperArmL <-> upperArmR, foot_L <-> foot_R, hand.L <-> hand.R)
	if ( /([a-z0-9_.-])L$/.test( name ) ) {

		return name.slice( 0, - 1 ) + 'R';

	}

	if ( /([a-z0-9_.-])R$/.test( name ) ) {

		return name.slice( 0, - 1 ) + 'L';

	}

	// Prefix Left* <-> Right* or left* <-> right*
	if ( /^Left([A-Z_.-]|$)/.test( name ) ) {

		return 'Right' + name.slice( 4 );

	}

	if ( /^Right([A-Z_.-]|$)/.test( name ) ) {

		return 'Left' + name.slice( 5 );

	}

	if ( /^left([A-Z_.-])/.test( name ) ) {

		return 'right' + name.slice( 4 );

	}

	if ( /^right([A-Z_.-])/.test( name ) ) {

		return 'left' + name.slice( 5 );

	}

	return name;

}

function _mirrorPoseObject( poseData ) {

	const cloned = _clonePoseData( poseData );

	if ( ! cloned ) return null;

	const mirroredBones = {};
	const keys = Object.keys( cloned.bones );

	for ( let i = 0; i < keys.length; i ++ ) {

		const srcKey = keys[ i ];
		const dstKey = _swapBoneSideName( srcKey );
		const q = cloned.bones[ srcKey ];

		// Exact YZ-plane reflection automorphism of SO(3): (qx, -qy, -qz, qw)
		// Preserves pitch around X, mirrors yaw around Y and lateral roll around Z
		mirroredBones[ dstKey ] = _normalizeQuatObj( {
			x: q.x,
			y: - q.y,
			z: - q.z,
			w: q.w
		} );

	}

	cloned.bones = mirroredBones;

	if ( cloned.hipsOffset ) {

		cloned.hipsOffset = {
			x: - cloned.hipsOffset.x,
			y: cloned.hipsOffset.y,
			z: cloned.hipsOffset.z
		};

	}

	return cloned;

}

function _extractRigInfo( characterOrRoot ) {

	const exactMap = new Map();
	const lowerMap = new Map();
	let root = null;
	let hipsBone = null;
	let bindHipsPos = null;
	let rigHeight = null;
	let rigHandle = null;

	if ( ! characterOrRoot ) {

		return { root, exactMap, lowerMap, hipsBone, bindHipsPos, rigHeight, rigHandle };

	}

	if ( characterOrRoot.bones && characterOrRoot.root ) {

		rigHandle = characterOrRoot;
		root = characterOrRoot.root;
		rigHeight = typeof characterOrRoot.height === 'number' ? characterOrRoot.height : null;

		const keys = Object.keys( characterOrRoot.bones );

		for ( let i = 0; i < keys.length; i ++ ) {

			const key = keys[ i ];
			const entry = characterOrRoot.bones[ key ];

			if ( Array.isArray( entry ) ) {

				for ( let j = 0; j < entry.length; j ++ ) {

					const sb = entry[ j ];

					if ( sb && sb.isObject3D ) {

						const bName = sb.name || `${key}${j}`;
						exactMap.set( bName, sb );
						lowerMap.set( bName.toLowerCase(), sb );

					}

				}

			} else if ( entry && entry.isObject3D ) {

				exactMap.set( key, entry );
				lowerMap.set( key.toLowerCase(), entry );

				if ( entry.name && entry.name !== key ) {

					exactMap.set( entry.name, entry );
					lowerMap.set( entry.name.toLowerCase(), entry );

				}

			}

		}

		hipsBone = characterOrRoot.bones.hips || exactMap.get( 'hips' ) || lowerMap.get( 'hips' ) || null;

		if ( characterOrRoot.bindHipsPosition ) {

			bindHipsPos = characterOrRoot.bindHipsPosition;

		} else if ( hipsBone && hipsBone.userData && hipsBone.userData.bindPosition ) {

			bindHipsPos = hipsBone.userData.bindPosition;

		}

	} else if ( characterOrRoot.isObject3D ) {

		root = characterOrRoot;
		root.traverse( ( obj ) => {

			if ( obj.isBone && obj.name ) {

				exactMap.set( obj.name, obj );
				lowerMap.set( obj.name.toLowerCase(), obj );

			}

		} );

		hipsBone = exactMap.get( 'hips' ) || lowerMap.get( 'hips' ) || null;

		if ( hipsBone && hipsBone.userData && hipsBone.userData.bindPosition ) {

			bindHipsPos = hipsBone.userData.bindPosition;

		}

	}

	return { root, exactMap, lowerMap, hipsBone, bindHipsPos, rigHeight, rigHandle };

}

function _findBone( info, name ) {

	return info.exactMap.get( name ) || info.lowerMap.get( name.toLowerCase() ) || null;

}

function _getOrCacheBindHipsPos( hipsBone, explicitBindPos ) {

	if ( explicitBindPos ) return explicitBindPos;

	if ( ! hipsBone ) return null;

	let cached = _DEFAULT_HIPS_BIND_CACHE.get( hipsBone );

	if ( ! cached ) {

		cached = hipsBone.position.clone();
		_DEFAULT_HIPS_BIND_CACHE.set( hipsBone, cached );

	}

	return cached;

}

/**
 * Studio character pose library supporting pose capture, registration, slerp-weighted
 * application, multi-pose normalized quaternion blending, left/right mirroring, and
 * JSON serialization.
 *
 * Pre-populated with {@link STANDARD_POSES} by default (`includeStandard = true`).
 *
 * @three_import import { PoseLibrary, STANDARD_POSES } from 'three/addons/animation/PoseLibrary.js';
 */
class PoseLibrary {

	/**
	 * Constructs a new pose library.
	 *
	 * @param {Object} [options={}] - Library options.
	 * @param {boolean} [options.includeStandard=true] - Whether to pre-register all built-in {@link STANDARD_POSES}.
	 */
	constructor( options = {} ) {

		this._poses = new Map();

		if ( options.includeStandard !== false ) {

			const names = Object.keys( STANDARD_POSES );

			for ( let i = 0; i < names.length; i ++ ) {

				const key = names[ i ];
				this._poses.set( key, _clonePoseData( STANDARD_POSES[ key ], key ) );

			}

		}

	}

	/**
	 * Snapshots all bone local rotations (`{ x, y, z, w }` quaternions) and hips offset
	 * from `characterOrRoot` into a clean JSON-serializable pose object.
	 *
	 * When `name` is provided, the captured pose is also registered in this library.
	 *
	 * @param {Object} characterOrRoot - Character rig handle from `buildStylizedCharacter()` or a Three.js `Object3D` skeleton root.
	 * @param {string} [name='CapturedPose'] - Pose identifier.
	 * @param {Object} [metadata={}] - Optional arbitrary JSON-serializable metadata.
	 * @return {Object} Clean JSON-serializable pose object.
	 */
	capturePose( characterOrRoot, name = 'CapturedPose', metadata = {} ) {

		const info = _extractRigInfo( characterOrRoot );
		const bones = {};

		// Collect unique bones cleanly (avoid duplicate alias keys)
		const seenBones = new Set();

		for ( const [ boneName, bone ] of info.exactMap.entries() ) {

			if ( seenBones.has( bone ) ) continue;

			seenBones.add( bone );
			const q = bone.quaternion;
			bones[ boneName ] = _normalizeQuatObj( { x: q.x, y: q.y, z: q.z, w: q.w } );

		}

		let hipsOffset = { x: 0, y: 0, z: 0 };
		let hipsOffsetSpace = 'delta';

		if ( info.hipsBone ) {

			if ( info.bindHipsPos ) {

				hipsOffset = {
					x: info.hipsBone.position.x - info.bindHipsPos.x,
					y: info.hipsBone.position.y - info.bindHipsPos.y,
					z: info.hipsBone.position.z - info.bindHipsPos.z
				};
				hipsOffsetSpace = 'delta';

			} else {

				hipsOffset = {
					x: info.hipsBone.position.x,
					y: info.hipsBone.position.y,
					z: info.hipsBone.position.z
				};
				hipsOffsetSpace = 'local';

			}

		}

		let expression = null;

		if ( info.rigHandle && typeof info.rigHandle.getExpressionState === 'function' ) {

			const exprState = info.rigHandle.getExpressionState();

			if ( exprState && typeof exprState.name === 'string' ) {

				expression = { name: exprState.name, weight: exprState.weight ?? 1 };

			}

		}

		const poseData = {
			name: String( name ),
			bones,
			hipsOffset,
			hipsOffsetSpace,
			expression,
			metadata: metadata && typeof metadata === 'object'
				? JSON.parse( JSON.stringify( metadata ) )
				: {}
		};

		if ( info.rigHeight !== null ) {

			poseData.referenceHeight = info.rigHeight;

		}

		if ( name ) {

			this.registerPose( name, poseData );

		}

		return _clonePoseData( poseData, String( name ) );

	}

	/**
	 * Registers or overwrites a pose in this library.
	 *
	 * @param {string} name - Pose name.
	 * @param {Object} poseData - Pose definition object.
	 * @return {PoseLibrary} A reference to this instance.
	 */
	registerPose( name, poseData ) {

		if ( typeof name !== 'string' || name.length === 0 ) return this;

		const cloned = _clonePoseData( poseData, name );

		if ( cloned ) {

			this._poses.set( name, cloned );

		}

		return this;

	}

	/**
	 * Retrieves a registered pose by name (returns a safe copy or `null` if missing).
	 *
	 * @param {string} name - Pose name.
	 * @return {?Object} Pose object or `null`.
	 */
	getPose( name ) {

		const found = this._poses.get( name );
		return found ? _clonePoseData( found, name ) : null;

	}

	/**
	 * Checks whether a pose is registered under `name`.
	 *
	 * @param {string} name - Pose name.
	 * @return {boolean} `true` if registered.
	 */
	hasPose( name ) {

		return this._poses.has( name );

	}

	/**
	 * Removes a pose by name.
	 *
	 * @param {string} name - Pose name.
	 * @return {boolean} `true` if a pose was removed.
	 */
	removePose( name ) {

		return this._poses.delete( name );

	}

	/**
	 * Returns an ordered array of all registered pose names.
	 *
	 * @return {Array<string>} Registered pose names.
	 */
	listPoses() {

		return Array.from( this._poses.keys() );

	}

	_resolvePose( poseNameOrData ) {

		if ( typeof poseNameOrData === 'string' ) {

			return this._poses.get( poseNameOrData ) || STANDARD_POSES[ poseNameOrData ] || null;

		}

		if ( poseNameOrData && typeof poseNameOrData === 'object' ) {

			return poseNameOrData;

		}

		return null;

	}

	/**
	 * Applies a pose to `characterOrRoot`, spherically interpolating (`slerp`) bone
	 * rotations by `weight` in `[0, 1]` and applying any optional facial expression.
	 *
	 * @param {Object} characterOrRoot - Character rig handle or Three.js `Object3D` skeleton root.
	 * @param {(string|Object)} poseNameOrData - Registered pose name or pose data object.
	 * @param {number} [weight=1.0] - Blend weight in `[0, 1]`.
	 * @return {PoseLibrary} A reference to this instance.
	 */
	applyPose( characterOrRoot, poseNameOrData, weight = 1.0 ) {

		const pose = this._resolvePose( poseNameOrData );
		const w = MathUtils.clamp( Number.isFinite( weight ) ? weight : 1, 0, 1 );

		if ( ! pose || w <= 0 ) return this;

		const info = _extractRigInfo( characterOrRoot );

		if ( ! info.root ) return this;

		const srcBones = pose.bones || {};
		const boneNames = Object.keys( srcBones );

		for ( let i = 0; i < boneNames.length; i ++ ) {

			const bName = boneNames[ i ];
			const bone = _findBone( info, bName );

			if ( ! bone ) continue;

			const qData = srcBones[ bName ];
			_qTarget.set( qData.x, qData.y, qData.z, qData.w ).normalize();

			if ( w >= 1 ) {

				bone.quaternion.copy( _qTarget );

			} else {

				bone.quaternion.slerp( _qTarget, w );

			}

		}

		// Apply hips offset cleanly
		if ( pose.hipsOffset && info.hipsBone ) {

			const off = pose.hipsOffset;

			if ( pose.hipsOffsetSpace === 'local' ) {

				_vHipsTarget.set( off.x, off.y, off.z );

			} else {

				const bindPos = _getOrCacheBindHipsPos( info.hipsBone, info.bindHipsPos );
				const hScale = ( info.rigHeight && pose.referenceHeight )
					? ( info.rigHeight / pose.referenceHeight )
					: 1;
				_vHipsTarget.set(
					bindPos.x + off.x * hScale,
					bindPos.y + off.y * hScale,
					bindPos.z + off.z * hScale
				);

			}

			if ( w >= 1 ) {

				info.hipsBone.position.copy( _vHipsTarget );

			} else {

				info.hipsBone.position.lerp( _vHipsTarget, w );

			}

		}

		// Apply optional stylized facial expression
		if ( pose.expression && info.rigHandle && typeof info.rigHandle.setExpression === 'function' ) {

			const exprName = typeof pose.expression === 'string' ? pose.expression : pose.expression.name;
			const exprWeight = typeof pose.expression === 'string' ? 1 : ( pose.expression.weight ?? 1 );

			if ( exprName ) {

				info.rigHandle.setExpression( exprName, exprWeight * w );

			}

		}

		info.root.updateMatrixWorld( true );

		return this;

	}

	/**
	 * Blends multiple weighted poses `[{ pose, weight }]` cleanly onto `characterOrRoot`
	 * using hemisphere-aligned normalized quaternion blending.
	 *
	 * @param {Object} characterOrRoot - Character rig handle or Three.js `Object3D` skeleton root.
	 * @param {Array<{pose: (string|Object), weight: number}>} entries - Weighted pose list.
	 * @return {PoseLibrary} A reference to this instance.
	 */
	blendPoses( characterOrRoot, entries ) {

		if ( ! Array.isArray( entries ) || entries.length === 0 ) return this;

		const info = _extractRigInfo( characterOrRoot );

		if ( ! info.root ) return this;

		const active = [];
		let totalWeight = 0;

		for ( let i = 0; i < entries.length; i ++ ) {

			const item = entries[ i ];

			if ( ! item ) continue;

			const rawWeight = Number.isFinite( item.weight ) ? Math.max( 0, item.weight ) : 0;

			if ( rawWeight <= 0 ) continue;

			const pose = this._resolvePose( item.pose !== undefined ? item.pose : item.name );

			if ( ! pose ) continue;

			active.push( { pose, weight: rawWeight } );
			totalWeight += rawWeight;

		}

		if ( active.length === 0 || totalWeight <= 1e-8 ) return this;

		// Single active pose fast-path delegates to exact slerp
		if ( active.length === 1 ) {

			return this.applyPose( characterOrRoot, active[ 0 ].pose, Math.min( 1, active[ 0 ].weight ) );

		}

		// Collect union of all bones referenced by active poses
		const boneNamesSet = new Set();

		for ( let i = 0; i < active.length; i ++ ) {

			const srcBones = active[ i ].pose.bones;

			if ( ! srcBones ) continue;

			const keys = Object.keys( srcBones );

			for ( let j = 0; j < keys.length; j ++ ) {

				boneNamesSet.add( keys[ j ] );

			}

		}

		const invTotal = totalWeight >= 1 ? ( 1 / totalWeight ) : 1;
		const baseWeight = totalWeight < 1 ? ( 1 - totalWeight ) : 0;

		// Blend each bone's quaternion cleanly
		for ( const bName of boneNamesSet ) {

			const bone = _findBone( info, bName );

			if ( ! bone ) continue;

			if ( active.length === 2 && baseWeight === 0 ) {

				const q0Data = active[ 0 ].pose.bones && active[ 0 ].pose.bones[ bName ];
				const q1Data = active[ 1 ].pose.bones && active[ 1 ].pose.bones[ bName ];

				if ( q0Data ) {

					_qRef.set( q0Data.x, q0Data.y, q0Data.z, q0Data.w ).normalize();

				} else {

					_qRef.identity();

				}

				if ( q1Data ) {

					_qTmp.set( q1Data.x, q1Data.y, q1Data.z, q1Data.w ).normalize();

				} else {

					_qTmp.identity();

				}

				const t = active[ 1 ].weight * invTotal;
				bone.quaternion.slerpQuaternions( _qRef, _qTmp, t );
				continue;

			}

			// Hemisphere-aligned normalized linear quaternion blend (order-independent)
			let hasRef = false;
			let ax = 0;
			let ay = 0;
			let az = 0;
			let aw = 0;

			if ( baseWeight > 0 ) {

				_qCurrent.copy( bone.quaternion ).normalize();
				_qRef.copy( _qCurrent );
				hasRef = true;
				ax += _qCurrent.x * baseWeight;
				ay += _qCurrent.y * baseWeight;
				az += _qCurrent.z * baseWeight;
				aw += _qCurrent.w * baseWeight;

			}

			for ( let i = 0; i < active.length; i ++ ) {

				const w = active[ i ].weight * invTotal;
				const qData = active[ i ].pose.bones && active[ i ].pose.bones[ bName ];

				if ( qData ) {

					_qTmp.set( qData.x, qData.y, qData.z, qData.w ).normalize();

				} else {

					_qTmp.identity();

				}

				if ( ! hasRef ) {

					_qRef.copy( _qTmp );
					hasRef = true;

				}

				const sign = _qRef.dot( _qTmp ) < 0 ? - 1 : 1;
				ax += _qTmp.x * sign * w;
				ay += _qTmp.y * sign * w;
				az += _qTmp.z * sign * w;
				aw += _qTmp.w * sign * w;

			}

			const len = Math.hypot( ax, ay, az, aw );

			if ( len > 1e-8 ) {

				_qAccum.set( ax / len, ay / len, az / len, aw / len );
				bone.quaternion.copy( _qAccum );

			}

		}

		// Blend hips offset linearly
		if ( info.hipsBone ) {

			let hasHipsOffset = false;

			for ( let i = 0; i < active.length; i ++ ) {

				if ( active[ i ].pose.hipsOffset ) {

					hasHipsOffset = true;
					break;

				}

			}

			if ( hasHipsOffset ) {

				let hx = baseWeight > 0 ? info.hipsBone.position.x * baseWeight : 0;
				let hy = baseWeight > 0 ? info.hipsBone.position.y * baseWeight : 0;
				let hz = baseWeight > 0 ? info.hipsBone.position.z * baseWeight : 0;

				const bindPos = _getOrCacheBindHipsPos( info.hipsBone, info.bindHipsPos );

				for ( let i = 0; i < active.length; i ++ ) {

					const w = active[ i ].weight * invTotal;
					const pose = active[ i ].pose;
					const off = pose.hipsOffset;

					if ( off ) {

						if ( pose.hipsOffsetSpace === 'local' ) {

							hx += off.x * w;
							hy += off.y * w;
							hz += off.z * w;

						} else {

							const hScale = ( info.rigHeight && pose.referenceHeight )
								? ( info.rigHeight / pose.referenceHeight )
								: 1;
							hx += ( bindPos.x + off.x * hScale ) * w;
							hy += ( bindPos.y + off.y * hScale ) * w;
							hz += ( bindPos.z + off.z * hScale ) * w;

						}

					} else {

						hx += bindPos.x * w;
						hy += bindPos.y * w;
						hz += bindPos.z * w;

					}

				}

				info.hipsBone.position.set( hx, hy, hz );

			}

		}

		// Apply dominant weighted facial expression if supported
		if ( info.rigHandle && typeof info.rigHandle.setExpression === 'function' ) {

			let bestExprName = null;
			let bestExprScore = 0;

			for ( let i = 0; i < active.length; i ++ ) {

				const expr = active[ i ].pose.expression;

				if ( ! expr ) continue;

				const eName = typeof expr === 'string' ? expr : expr.name;
				const eWeight = typeof expr === 'string' ? 1 : ( expr.weight ?? 1 );
				const score = eWeight * active[ i ].weight * invTotal;

				if ( eName && score > bestExprScore ) {

					bestExprName = eName;
					bestExprScore = score;

				}

			}

			if ( bestExprName ) {

				info.rigHandle.setExpression( bestExprName, MathUtils.clamp( bestExprScore, 0, 1 ) );

			}

		}

		info.root.updateMatrixWorld( true );

		return this;

	}

	/**
	 * Mirrors a pose across the sagittal (YZ) plane by swapping left/right bone keys
	 * (`*L` <-> `*R`, `Left*` <-> `Right*`) and reflecting lateral rotations cleanly.
	 *
	 * @param {(string|Object)} poseData - Pose object or registered pose name to mirror.
	 * @return {?Object} New mirrored JSON-serializable pose object, or `null` if invalid.
	 */
	mirrorPose( poseData ) {

		const resolved = this._resolvePose( poseData );
		return _mirrorPoseObject( resolved );

	}

	/**
	 * Static helper that mirrors a pose object across the sagittal (YZ) plane.
	 *
	 * @param {Object} poseData - Pose object to mirror.
	 * @return {?Object} New mirrored JSON-serializable pose object, or `null` if invalid.
	 */
	static mirrorPose( poseData ) {

		return _mirrorPoseObject( poseData );

	}

	/**
	 * Serializes all registered poses in this library to a clean JSON-compatible object.
	 *
	 * @return {{version: number, poses: Object}} Serialized library data.
	 */
	toJSON() {

		const poses = {};

		for ( const [ name, pose ] of this._poses.entries() ) {

			poses[ name ] = _clonePoseData( pose, name );

		}

		return {
			version: 1,
			poses
		};

	}

	/**
	 * Restores a {@link PoseLibrary} instance from a serialized JSON object or JSON string.
	 *
	 * @param {(Object|string)} json - Serialized payload produced by {@link PoseLibrary#toJSON}.
	 * @return {PoseLibrary} Newly populated pose library instance.
	 */
	static fromJSON( json ) {

		const lib = new PoseLibrary( { includeStandard: false } );

		if ( ! json ) return lib;

		const data = typeof json === 'string' ? JSON.parse( json ) : json;

		if ( data && data.poses && typeof data.poses === 'object' ) {

			const names = Object.keys( data.poses );

			for ( let i = 0; i < names.length; i ++ ) {

				const name = names[ i ];
				lib.registerPose( name, data.poses[ name ] );

			}

		}

		return lib;

	}

}

export {
	STANDARD_POSES,
	PoseLibrary
};
