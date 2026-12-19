import {
	Bone,
	MathUtils,
	Matrix3,
	Vector3
} from 'three';

import { SpringChain } from './SpringChain.js';
import { SquashStretchModifier } from './SquashStretch.js';

const _vWindDir = /*@__PURE__*/ new Vector3();
const _vWindRight = /*@__PURE__*/ new Vector3();
const _vWindUp = /*@__PURE__*/ new Vector3();
const _vRefUp = /*@__PURE__*/ new Vector3();
const _vSimWind = /*@__PURE__*/ new Vector3();
const _vAnchorPos = /*@__PURE__*/ new Vector3();
const _vPosPrev = /*@__PURE__*/ new Vector3();
const _vPosCurr = /*@__PURE__*/ new Vector3();
const _vPosNext = /*@__PURE__*/ new Vector3();
const _vVelBefore = /*@__PURE__*/ new Vector3();
const _vVelAfter = /*@__PURE__*/ new Vector3();
const _vWorldVel = /*@__PURE__*/ new Vector3();
const _vLocalVel = /*@__PURE__*/ new Vector3();
const _vImpulse = /*@__PURE__*/ new Vector3();
const _mParentNormal = /*@__PURE__*/ new Matrix3();
const _mParentInv = /*@__PURE__*/ new Matrix3();
const _cleanupRegistry = /*@__PURE__*/ new WeakMap();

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

function _toVector3( input, fallbackX, fallbackY, fallbackZ, out ) {

	if ( input && input.isVector3 ) {

		return out.copy( input );

	}

	if ( Array.isArray( input ) && input.length >= 3 ) {

		const x = Number.isFinite( input[ 0 ] ) ? input[ 0 ] : fallbackX;
		const y = Number.isFinite( input[ 1 ] ) ? input[ 1 ] : fallbackY;
		const z = Number.isFinite( input[ 2 ] ) ? input[ 2 ] : fallbackZ;
		return out.set( x, y, z );

	}

	if ( input && typeof input === 'object' && typeof input.x === 'number' && typeof input.y === 'number' && typeof input.z === 'number' ) {

		return out.set(
			Number.isFinite( input.x ) ? input.x : fallbackX,
			Number.isFinite( input.y ) ? input.y : fallbackY,
			Number.isFinite( input.z ) ? input.z : fallbackZ
		);

	}

	return out.set( fallbackX, fallbackY, fallbackZ );

}

function _isStylizedCharacterRig( value ) {

	return Boolean(
		value &&
		typeof value === 'object' &&
		! value.isObject3D &&
		! Array.isArray( value ) &&
		value.root &&
		value.root.isObject3D &&
		value.bones &&
		typeof value.bones === 'object'
	);

}

/**
 * Deeply frozen Pixar/studio-calibrated catalog of secondary motion and overlapping-action
 * physics presets for capes, hair, coat tails, mascot/vehicle antennas, and reactive props.
 *
 * Each preset bundles spring-damper tuning (`stiffness`, `damping`, `gravity`, `drag`,
 * `windCoupling`, `substepHz`, `preRollSeconds`), default multi-harmonic wind parameters,
 * character attachment hints, and squash-and-stretch tuning.
 *
 * @constant
 * @type {Readonly<Object>}
 */
const SECONDARY_MOTION_PRESETS = _deepFreeze( {
	SILK_CAPE: {
		id: 'SILK_CAPE',
		label: 'Silk Cape',
		description: 'Flowing low-stiffness billowing cape or scarf with strong wind coupling.',
		mode: 'spring',
		stiffness: 34,
		damping: 4.8,
		gravity: [ 0, - 6.8, 0 ],
		drag: 0.35,
		windCoupling: 1.45,
		lengthConstraint: true,
		pinRoot: true,
		substepHz: 240,
		preRollSeconds: 0.45,
		attachBone: 'chest',
		defaultWind: {
			direction: [ 1, 0.12, - 0.35 ],
			strength: 6.5,
			gustiness: 0.65,
			frequency: 1.35,
			turbulence: 0.45,
			spatialFrequency: 0.90,
			seed: 11
		},
		squash: {
			enabled: false,
			axis: 'y',
			sensitivity: 0,
			maxStretch: 0,
			minScale: 0.5,
			maxScale: 2.0,
			alignToVelocity: false,
			pivotBottom: false,
			impactSensitivity: 0,
			maxSquash: 0,
			velocitySampleDt: 1 / 120
		}
	},
	PONYTAIL_HAIR: {
		id: 'PONYTAIL_HAIR',
		label: 'Ponytail Hair',
		description: 'Bouncy medium-stiffness hair chain with crisp follow-through and subtle bounce.',
		mode: 'spring',
		stiffness: 115,
		damping: 6.5,
		gravity: [ 0, - 9.81, 0 ],
		drag: 0.12,
		windCoupling: 0.85,
		lengthConstraint: true,
		pinRoot: true,
		substepHz: 240,
		preRollSeconds: 0.35,
		attachBone: 'head',
		defaultWind: {
			direction: [ 1, 0.05, - 0.25 ],
			strength: 3.2,
			gustiness: 0.45,
			frequency: 1.80,
			turbulence: 0.30,
			spatialFrequency: 1.10,
			seed: 23
		},
		squash: {
			enabled: false,
			axis: 'y',
			sensitivity: 0,
			maxStretch: 0,
			minScale: 0.5,
			maxScale: 2.0,
			alignToVelocity: false,
			pivotBottom: false,
			impactSensitivity: 0,
			maxSquash: 0,
			velocitySampleDt: 1 / 120
		}
	},
	COAT_TAILS: {
		id: 'COAT_TAILS',
		label: 'Coat Tails',
		description: 'Heavier damped fabric trailing smoothly behind torso movement.',
		mode: 'spring',
		stiffness: 78,
		damping: 11.2,
		gravity: [ 0, - 11.8, 0 ],
		drag: 0.22,
		windCoupling: 0.55,
		lengthConstraint: true,
		pinRoot: true,
		substepHz: 240,
		preRollSeconds: 0.40,
		attachBone: 'chest',
		defaultWind: {
			direction: [ 0.9, - 0.05, - 0.4 ],
			strength: 3.0,
			gustiness: 0.35,
			frequency: 0.95,
			turbulence: 0.20,
			spatialFrequency: 0.75,
			seed: 37
		},
		squash: {
			enabled: false,
			axis: 'y',
			sensitivity: 0,
			maxStretch: 0,
			minScale: 0.5,
			maxScale: 2.0,
			alignToVelocity: false,
			pivotBottom: false,
			impactSensitivity: 0,
			maxSquash: 0,
			velocitySampleDt: 1 / 120
		}
	},
	BOUNCY_ANTENNA: {
		id: 'BOUNCY_ANTENNA',
		label: 'Bouncy Antenna',
		description: 'High-stiffness lively mascot antenna or spring plume with crisp elastic overshoot.',
		mode: 'spring',
		stiffness: 240,
		damping: 4.2,
		gravity: [ 0, - 4.2, 0 ],
		drag: 0.06,
		windCoupling: 1.15,
		lengthConstraint: true,
		pinRoot: true,
		substepHz: 240,
		preRollSeconds: 0.30,
		attachBone: 'head',
		defaultWind: {
			direction: [ 1, 0.15, 0.2 ],
			strength: 4.8,
			gustiness: 0.55,
			frequency: 2.20,
			turbulence: 0.35,
			spatialFrequency: 1.25,
			seed: 53
		},
		squash: {
			enabled: false,
			axis: 'y',
			sensitivity: 0,
			maxStretch: 0,
			minScale: 0.5,
			maxScale: 2.0,
			alignToVelocity: false,
			pivotBottom: false,
			impactSensitivity: 0,
			maxSquash: 0,
			velocitySampleDt: 1 / 120
		}
	},
	CAR_ANTENNA: {
		id: 'CAR_ANTENNA',
		label: 'Car Antenna',
		description: 'Whippy vehicle roof antenna reactive to acceleration, braking, and cornering.',
		mode: 'spring',
		stiffness: 185,
		damping: 3.1,
		gravity: [ 0, - 2.4, 0 ],
		drag: 0.08,
		windCoupling: 1.35,
		lengthConstraint: true,
		pinRoot: true,
		substepHz: 240,
		preRollSeconds: 0.25,
		attachBone: 'head',
		defaultWind: {
			direction: [ 0, 0.04, - 1 ],
			strength: 7.2,
			gustiness: 0.40,
			frequency: 2.60,
			turbulence: 0.25,
			spatialFrequency: 1.00,
			seed: 71
		},
		squash: {
			enabled: false,
			axis: 'y',
			sensitivity: 0,
			maxStretch: 0,
			minScale: 0.5,
			maxScale: 2.0,
			alignToVelocity: false,
			pivotBottom: false,
			impactSensitivity: 0,
			maxSquash: 0,
			velocitySampleDt: 1 / 120
		}
	},
	PROP_SQUASH_POP: {
		id: 'PROP_SQUASH_POP',
		label: 'Prop Squash Pop',
		description: 'Volume-preserving squash-and-stretch elastic follow-through for icons, props, and bouncing characters.',
		mode: 'squash',
		stiffness: 190,
		damping: 8.5,
		gravity: [ 0, - 9.81, 0 ],
		drag: 0.05,
		windCoupling: 0.0,
		lengthConstraint: false,
		pinRoot: false,
		substepHz: 240,
		preRollSeconds: 0.0,
		attachBone: 'root',
		defaultWind: {
			direction: [ 1, 0, 0 ],
			strength: 0.0,
			gustiness: 0.0,
			frequency: 1.0,
			turbulence: 0.0,
			spatialFrequency: 0.85,
			seed: 89
		},
		squash: {
			enabled: true,
			axis: 'y',
			sensitivity: 0.10,
			maxStretch: 0.85,
			minScale: 0.45,
			maxScale: 1.95,
			alignToVelocity: true,
			pivotBottom: false,
			impactSensitivity: 0.045,
			maxSquash: 0.42,
			velocitySampleDt: 1 / 120
		}
	}
} );

function _resolvePreset( presetName ) {

	const key = ( presetName === undefined || presetName === null ) ? 'SILK_CAPE' : presetName;

	if ( typeof key !== 'string' || ! Object.prototype.hasOwnProperty.call( SECONDARY_MOTION_PRESETS, key ) ) {

		throw new Error(
			`SecondaryMotionPresets: Unknown preset "${ String( key ) }". ` +
			`Expected one of: ${ Object.keys( SECONDARY_MOTION_PRESETS ).join( ', ' ) }.`
		);

	}

	return SECONDARY_MOTION_PRESETS[ key ];

}

/**
 * Evaluates a pure-time deterministic multi-harmonic directional wind gust field with
 * smooth traveling gusts and swirling cross-axis eddies.
 *
 * Bit-for-bit identical across arbitrary timeline seeks, and zero-allocation when `options.target`
 * is provided.
 *
 * @param {number} timeSeconds - Timeline timestamp in seconds.
 * @param {Object} [options={}] - Wind field parameters.
 * @param {(Vector3|Array<number>)} [options.direction=[1,0,0]] - Primary wind direction (normalized internally).
 * @param {number} [options.strength=5.0] - Base wind acceleration magnitude (`m / s^2`).
 * @param {number} [options.gustiness=0.45] - Longitudinal multi-harmonic gust modulation amplitude (`>= 0`).
 * @param {number} [options.frequency=1.0] - Base gust cycle frequency in Hz (`>= 0`).
 * @param {number} [options.turbulence=0.30] - Swirling lateral/vertical eddy amplitude fraction (`>= 0`).
 * @param {?Vector3} [options.position=null] - Optional world sample position for spatial wave ripples.
 * @param {number} [options.spatialFrequency=0.85] - Spatial phase wavenumber (`rad / m`) when `position` is supplied.
 * @param {number} [options.seed=0] - Deterministic phase offset seed.
 * @param {?Vector3} [options.target=null] - Optional output `Vector3` to populate without allocation.
 * @return {Vector3} Evaluated world-space wind acceleration vector.
 */
function evaluateWindField( timeSeconds, options = {} ) {

	const opts = options || {};
	const out = ( opts.target && opts.target.isVector3 ) ? opts.target : new Vector3();

	const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
	const strength = ( typeof opts.strength === 'number' && Number.isFinite( opts.strength ) ) ? opts.strength : 5.0;

	if ( Math.abs( strength ) < 1e-12 ) {

		return out.set( 0, 0, 0 );

	}

	_toVector3( opts.direction, 1, 0, 0, _vWindDir );
	const dirLen = _vWindDir.length();

	if ( dirLen > 1e-8 ) {

		_vWindDir.divideScalar( dirLen );

	} else {

		_vWindDir.set( 1, 0, 0 );

	}

	const gustiness = ( typeof opts.gustiness === 'number' && Number.isFinite( opts.gustiness ) )
		? Math.max( 0, opts.gustiness )
		: 0.45;
	const frequency = ( typeof opts.frequency === 'number' && Number.isFinite( opts.frequency ) )
		? Math.max( 0, opts.frequency )
		: 1.0;
	const turbulence = ( typeof opts.turbulence === 'number' && Number.isFinite( opts.turbulence ) )
		? Math.max( 0, opts.turbulence )
		: 0.30;
	const spatialFrequency = ( typeof opts.spatialFrequency === 'number' && Number.isFinite( opts.spatialFrequency ) )
		? opts.spatialFrequency
		: 0.85;
	const seed = ( typeof opts.seed === 'number' && Number.isFinite( opts.seed ) ) ? opts.seed : 0;

	// Build deterministic orthonormal basis (forward, right, up) around wind direction
	if ( Math.abs( _vWindDir.y ) < 0.95 ) {

		_vRefUp.set( 0, 1, 0 );

	} else {

		_vRefUp.set( 1, 0, 0 );

	}

	_vWindRight.crossVectors( _vRefUp, _vWindDir ).normalize();
	_vWindUp.crossVectors( _vWindDir, _vWindRight ).normalize();

	let along = 0;
	let cross = 0;
	let vert = 0;
	const pos = opts.position;

	if ( pos && Number.isFinite( pos.x ) && Number.isFinite( pos.y ) && Number.isFinite( pos.z ) ) {

		along = ( pos.x * _vWindDir.x + pos.y * _vWindDir.y + pos.z * _vWindDir.z ) * spatialFrequency;
		cross = ( pos.x * _vWindRight.x + pos.y * _vWindRight.y + pos.z * _vWindRight.z ) * spatialFrequency;
		vert = ( pos.x * _vWindUp.x + pos.y * _vWindUp.y + pos.z * _vWindUp.z ) * spatialFrequency;

	}

	const omega = Math.PI * 2 * frequency;
	const phase0 = seed * 1.618033988749895;

	// Multi-harmonic longitudinal gust wave (incommensurate harmonics, bounded in [-1, 1])
	let gustMod = 1.0;

	if ( gustiness > 0 ) {

		const p1 = t * omega * 0.53 - along * 0.90 + phase0;
		const p2 = t * omega * 1.17 - along * 1.45 + cross * 0.40 + phase0 * 1.7 + 1.13;
		const p3 = t * omega * 2.41 - along * 2.10 - vert * 0.60 + phase0 * 2.3 + 2.71;
		const gustWave = 0.52 * Math.sin( p1 ) + 0.31 * Math.sin( p2 ) + 0.17 * Math.sin( p3 );
		gustMod = 1.0 + gustiness * gustWave;

	}

	out.copy( _vWindDir ).multiplyScalar( strength * gustMod );

	// Swirling cross-axis eddies perpendicular to primary wind direction
	if ( turbulence > 0 ) {

		const eddyLat =
			0.60 * Math.sin( t * omega * 0.89 + along * 1.10 - vert * 0.80 + phase0 * 1.3 + 0.67 ) +
			0.40 * Math.cos( t * omega * 1.93 - cross * 1.30 + phase0 * 2.1 + 1.91 );
		const eddyUp =
			0.58 * Math.cos( t * omega * 0.71 - along * 1.25 + cross * 0.75 + phase0 * 1.9 + 0.41 ) +
			0.42 * Math.sin( t * omega * 1.67 + vert * 1.10 + phase0 * 0.8 + 2.33 );

		out.addScaledVector( _vWindRight, strength * turbulence * 0.65 * eddyLat );
		out.addScaledVector( _vWindUp, strength * turbulence * 0.45 * eddyUp );

	}

	return out;

}

function _buildProceduralCharacterChain( charRig, preset, options ) {

	const height = ( typeof charRig.height === 'number' && Number.isFinite( charRig.height ) && charRig.height > 0 )
		? charRig.height
		: 1.72;
	const requestedSlot = options.attachBone || preset.attachBone;
	const useHead = requestedSlot === 'head' && charRig.bones.head && charRig.bones.head.isObject3D;
	const parentBone = useHead
		? charRig.bones.head
		: ( charRig.bones.chest || charRig.bones.head || charRig.root );

	const segmentCount = Math.max( 2, Math.floor( options.segmentCount ?? 4 ) );
	const bones = [];

	let rootX = 0;
	let rootY;
	let rootZ;
	let stepX = 0;
	let stepY;
	let stepZ;

	if ( useHead ) {

		const isAntenna = preset.id === 'BOUNCY_ANTENNA' || preset.id === 'CAR_ANTENNA';

		if ( isAntenna ) {

			rootY = 0.16 * height;
			rootZ = 0;
			stepY = 0.055 * height;
			stepZ = - 0.004 * height;

		} else {

			// Ponytail / hair chain trailing behind back of head
			rootY = 0.08 * height;
			rootZ = - 0.095 * height;
			stepY = - 0.052 * height;
			stepZ = - 0.024 * height;

		}

	} else {

		// Cape / coat tail chain trailing behind upper chest
		rootY = 0.11 * height;
		rootZ = - 0.098 * height;
		stepY = - 0.072 * height;
		stepZ = - 0.018 * height;

	}

	if ( options.rootOffset ) {

		_toVector3( options.rootOffset, rootX, rootY, rootZ, _vPosCurr );
		rootX = _vPosCurr.x;
		rootY = _vPosCurr.y;
		rootZ = _vPosCurr.z;

	}

	if ( options.segmentOffset ) {

		_toVector3( options.segmentOffset, stepX, stepY, stepZ, _vPosCurr );
		stepX = _vPosCurr.x;
		stepY = _vPosCurr.y;
		stepZ = _vPosCurr.z;

	}

	for ( let i = 0; i <= segmentCount; i ++ ) {

		const bone = new Bone();
		bone.name = `secondary_${ preset.id.toLowerCase() }_${ i }`;

		if ( i === 0 ) {

			bone.position.set( rootX, rootY, rootZ );
			parentBone.add( bone );

		} else {

			bone.position.set( stepX, stepY, stepZ );
			bones[ i - 1 ].add( bone );

		}

		bones.push( bone );

	}

	charRig.root.updateWorldMatrix( true, true );

	return {
		bones,
		ownedRootBone: bones[ 0 ],
		ownedParent: parentBone
	};

}

function _createWindState( preset, overrides ) {

	const dw = preset.defaultWind;
	const state = {
		direction: new Vector3( dw.direction[ 0 ], dw.direction[ 1 ], dw.direction[ 2 ] ).normalize(),
		strength: dw.strength,
		gustiness: dw.gustiness,
		frequency: dw.frequency,
		turbulence: dw.turbulence,
		spatialFrequency: dw.spatialFrequency,
		seed: dw.seed
	};

	if ( overrides ) {

		_applyWindUpdates( state, overrides );

	}

	return state;

}

function _applyWindUpdates( state, windOptions ) {

	if ( ! windOptions ) return state;

	if ( windOptions.isVector3 ) {

		const len = windOptions.length();
		state.strength = len;

		if ( len > 1e-8 ) {

			state.direction.copy( windOptions ).divideScalar( len );

		}

		return state;

	}

	if ( windOptions.direction !== undefined ) {

		_toVector3( windOptions.direction, state.direction.x, state.direction.y, state.direction.z, state.direction );
		const len = state.direction.length();

		if ( len > 1e-8 ) {

			state.direction.divideScalar( len );

		} else {

			state.direction.set( 1, 0, 0 );

		}

	}

	if ( typeof windOptions.strength === 'number' && Number.isFinite( windOptions.strength ) ) {

		state.strength = windOptions.strength;

	}

	if ( typeof windOptions.gustiness === 'number' && Number.isFinite( windOptions.gustiness ) ) {

		state.gustiness = Math.max( 0, windOptions.gustiness );

	}

	if ( typeof windOptions.frequency === 'number' && Number.isFinite( windOptions.frequency ) ) {

		state.frequency = Math.max( 0, windOptions.frequency );

	}

	if ( typeof windOptions.turbulence === 'number' && Number.isFinite( windOptions.turbulence ) ) {

		state.turbulence = Math.max( 0, windOptions.turbulence );

	}

	if ( typeof windOptions.spatialFrequency === 'number' && Number.isFinite( windOptions.spatialFrequency ) ) {

		state.spatialFrequency = windOptions.spatialFrequency;

	}

	if ( typeof windOptions.seed === 'number' && Number.isFinite( windOptions.seed ) ) {

		state.seed = windOptions.seed;

	}

	return state;

}

function _createSquashConfig( preset, overrides ) {

	const base = preset.squash;
	const sq = ( overrides && overrides.squash ) ? overrides.squash : {};

	return {
		axis: sq.axis ?? overrides?.axis ?? base.axis,
		sensitivity: sq.sensitivity ?? overrides?.sensitivity ?? base.sensitivity,
		maxStretch: sq.maxStretch ?? overrides?.maxStretch ?? base.maxStretch,
		minScale: sq.minScale ?? overrides?.minScale ?? base.minScale,
		maxScale: sq.maxScale ?? overrides?.maxScale ?? base.maxScale,
		alignToVelocity: sq.alignToVelocity ?? overrides?.alignToVelocity ?? base.alignToVelocity,
		pivotBottom: sq.pivotBottom ?? overrides?.pivotBottom ?? base.pivotBottom,
		objectHeight: sq.objectHeight ?? overrides?.objectHeight ?? null,
		bottomOffset: sq.bottomOffset ?? overrides?.bottomOffset ?? null,
		impactSensitivity: sq.impactSensitivity ?? overrides?.impactSensitivity ?? base.impactSensitivity,
		maxSquash: sq.maxSquash ?? overrides?.maxSquash ?? base.maxSquash,
		velocitySampleDt: Math.max( 1e-4, sq.velocitySampleDt ?? overrides?.velocitySampleDt ?? base.velocitySampleDt )
	};

}

/**
 * Creates a deterministic, one-call secondary motion rig configured from
 * {@link SECONDARY_MOTION_PRESETS}.
 *
 * Accepts:
 * - A `StylizedCharacterBuilder` rig handle (automatically resolves `rig.bones.scarf` when
 *   present, or builds and attaches a tuned bone chain to `head`/`chest` when no scarf exists).
 * - An array of `Bone` / `Object3D` chain nodes (creates a calibrated {@link SpringChain}).
 * - A single `Object3D` (creates either a standalone follow {@link SpringChain} or a
 *   volume-preserving velocity-reactive {@link SquashStretchModifier} for `PROP_SQUASH_POP`).
 *
 * @param {(Object|Array<Object3D>|Object3D)} targetOrBones - Stylized character rig handle, bone chain array, or single `Object3D`.
 * @param {string} [presetName='SILK_CAPE'] - Preset key from {@link SECONDARY_MOTION_PRESETS}.
 * @param {Object} [options={}] - Optional overrides for physics, wind, colliders, squash parameters, or attachment.
 * @return {Object} Secondary motion rig handle with `evaluate`, `setPreset`, `setWind`, `getWindConfig`, `reset`, and `dispose`.
 */
function createSecondaryMotionRig( targetOrBones, presetName = 'SILK_CAPE', options = {} ) {

	let currentPreset = _resolvePreset( presetName );
	const initOptions = options || {};

	let hostObject = null;
	let squashTarget = null;
	let bones = [];
	let ownedRootBone = null;
	let ownedParent = null;
	let defaultColliders = [];
	let isCharacterRig = false;

	if ( _isStylizedCharacterRig( targetOrBones ) ) {

		isCharacterRig = true;
		hostObject = targetOrBones.root;
		squashTarget = initOptions.targetObject && initOptions.targetObject.isObject3D
			? initOptions.targetObject
			: targetOrBones.root;

		if ( Array.isArray( initOptions.colliders ) ) {

			defaultColliders = initOptions.colliders.slice();

		} else if ( targetOrBones.springChain && Array.isArray( targetOrBones.springChain.colliders ) ) {

			defaultColliders = targetOrBones.springChain.colliders.slice();

		}

		const hasScarf = Array.isArray( targetOrBones.bones.scarf ) && targetOrBones.bones.scarf.length >= 2;
		const forceNewChain = typeof initOptions.attachBone === 'string';

		if ( currentPreset.mode === 'squash' && ! forceNewChain ) {

			bones = hasScarf ? targetOrBones.bones.scarf.slice() : [ squashTarget ];

		} else if ( hasScarf && ! forceNewChain ) {

			bones = targetOrBones.bones.scarf.slice();

		} else {

			const built = _buildProceduralCharacterChain( targetOrBones, currentPreset, initOptions );
			bones = built.bones;
			ownedRootBone = built.ownedRootBone;
			ownedParent = built.ownedParent;

		}

	} else if ( Array.isArray( targetOrBones ) ) {

		bones = targetOrBones.filter( ( b ) => b && b.isObject3D );

		if ( bones.length === 0 ) {

			throw new Error( 'SecondaryMotionPresets: Bone array must contain at least one Object3D or Bone.' );

		}

		hostObject = bones[ 0 ];
		squashTarget = bones[ 0 ];

		if ( Array.isArray( initOptions.colliders ) ) {

			defaultColliders = initOptions.colliders.slice();

		}

	} else if ( targetOrBones && targetOrBones.isObject3D ) {

		hostObject = targetOrBones;
		squashTarget = targetOrBones;
		bones = [ targetOrBones ];

		if ( Array.isArray( initOptions.colliders ) ) {

			defaultColliders = initOptions.colliders.slice();

		}

	} else {

		throw new Error(
			'SecondaryMotionPresets: Expected a StylizedCharacterBuilder rig, an array of Bones/Object3Ds, or a single Object3D.'
		);

	}

	let activeMode = initOptions.mode === 'spring' || initOptions.mode === 'squash'
		? initOptions.mode
		: currentPreset.mode;

	let windState = _createWindState( currentPreset, initOptions.wind );
	let windCoupling = ( typeof initOptions.windCoupling === 'number' && Number.isFinite( initOptions.windCoupling ) )
		? initOptions.windCoupling
		: currentPreset.windCoupling;
	let startTime = ( typeof initOptions.startTime === 'number' && Number.isFinite( initOptions.startTime ) )
		? initOptions.startTime
		: 0;
	let preRollSeconds = ( typeof initOptions.preRollSeconds === 'number' && Number.isFinite( initOptions.preRollSeconds ) )
		? Math.max( 0, initOptions.preRollSeconds )
		: currentPreset.preRollSeconds;
	let squashConfig = _createSquashConfig( currentPreset, initOptions );

	// Capture initial rest transform of squashTarget for order-independent pure-time finite differences
	const initialRestPosition = squashTarget.position.clone();
	const initialRestQuaternion = squashTarget.quaternion.clone();
	const initialRestScale = squashTarget.scale.clone();

	let springChain = null;
	let squashModifier = null;
	let disposed = false;
	const cleanupCallbacks = [];

	function _windCallback( simTime, pos ) {

		const effectiveStrength = windState.strength * windCoupling;

		if ( Math.abs( effectiveStrength ) < 1e-12 ) {

			return _vSimWind.set( 0, 0, 0 );

		}

		return evaluateWindField( simTime, {
			direction: windState.direction,
			strength: effectiveStrength,
			gustiness: windState.gustiness,
			frequency: windState.frequency,
			turbulence: windState.turbulence,
			position: pos,
			spatialFrequency: windState.spatialFrequency,
			seed: windState.seed,
			target: _vSimWind
		} );

	}

	function _ensureSpringChain( overrides = {} ) {

		if ( ! springChain ) {

			// If character rig originally started in squash mode without scarf, create chain on demand
			if ( isCharacterRig && bones.length <= 1 && bones[ 0 ] === hostObject ) {

				const built = _buildProceduralCharacterChain( targetOrBones, currentPreset, initOptions );
				bones = built.bones;
				ownedRootBone = built.ownedRootBone;
				ownedParent = built.ownedParent;

			}

			const gravityVec = _toVector3(
				overrides.gravity ?? initOptions.gravity ?? currentPreset.gravity,
				0, - 9.81, 0,
				new Vector3()
			);

			const defaultPinRoot = bones.length > 1 ? currentPreset.pinRoot : false;

			springChain = new SpringChain( bones, {
				stiffness: overrides.stiffness ?? initOptions.stiffness ?? currentPreset.stiffness,
				damping: overrides.damping ?? initOptions.damping ?? currentPreset.damping,
				gravity: gravityVec,
				drag: overrides.drag ?? initOptions.drag ?? currentPreset.drag,
				wind: _windCallback,
				lengthConstraint: overrides.lengthConstraint ?? initOptions.lengthConstraint ?? ( bones.length > 1 ? currentPreset.lengthConstraint : false ),
				pinRoot: overrides.pinRoot ?? initOptions.pinRoot ?? defaultPinRoot,
				substepHz: overrides.substepHz ?? initOptions.substepHz ?? currentPreset.substepHz,
				colliders: Array.isArray( overrides.colliders ) ? overrides.colliders : defaultColliders
			} );

		}

		return springChain;

	}

	function _ensureSquashModifier() {

		if ( ! squashModifier ) {

			squashModifier = new SquashStretchModifier( {
				axis: squashConfig.axis,
				minScale: squashConfig.minScale,
				maxScale: squashConfig.maxScale,
				pivotBottom: squashConfig.pivotBottom,
				objectHeight: squashConfig.objectHeight,
				bottomOffset: squashConfig.bottomOffset,
				sensitivity: squashConfig.sensitivity,
				maxStretch: squashConfig.maxStretch,
				alignToVelocity: squashConfig.alignToVelocity
			} );
			squashModifier.captureRest( squashTarget );

		}

		return squashModifier;

	}

	function _syncSpringChainParams( preset, overrides = {} ) {

		if ( ! springChain ) return;

		springChain.stiffness = ( typeof overrides.stiffness === 'number' && Number.isFinite( overrides.stiffness ) )
			? overrides.stiffness
			: preset.stiffness;
		springChain.damping = ( typeof overrides.damping === 'number' && Number.isFinite( overrides.damping ) )
			? overrides.damping
			: preset.damping;
		springChain.drag = ( typeof overrides.drag === 'number' && Number.isFinite( overrides.drag ) )
			? overrides.drag
			: preset.drag;
		springChain.substepHz = ( typeof overrides.substepHz === 'number' && Number.isFinite( overrides.substepHz ) )
			? overrides.substepHz
			: preset.substepHz;
		springChain.lengthConstraint = overrides.lengthConstraint !== undefined
			? Boolean( overrides.lengthConstraint )
			: ( bones.length > 1 ? preset.lengthConstraint : false );
		springChain.pinRoot = overrides.pinRoot !== undefined
			? Boolean( overrides.pinRoot )
			: ( bones.length > 1 ? preset.pinRoot : false );

		_toVector3( overrides.gravity ?? preset.gravity, 0, - 9.81, 0, springChain.gravity );
		springChain.wind = _windCallback;

		if ( Array.isArray( overrides.colliders ) ) {

			springChain.colliders = overrides.colliders.slice();

		}

	}

	function _syncSquashModifierParams() {

		if ( ! squashModifier ) return;

		squashModifier.axis = squashConfig.axis;
		squashModifier.minScale = squashConfig.minScale;
		squashModifier.maxScale = squashConfig.maxScale;
		squashModifier.pivotBottom = squashConfig.pivotBottom;
		squashModifier.objectHeight = squashConfig.objectHeight;
		squashModifier.bottomOffset = squashConfig.bottomOffset;
		squashModifier.sensitivity = squashConfig.sensitivity;
		squashModifier.maxStretch = squashConfig.maxStretch;
		squashModifier.alignToVelocity = squashConfig.alignToVelocity;

	}

	// Initialize primary solver immediately
	if ( activeMode === 'squash' ) {

		_ensureSquashModifier();

	} else {

		_ensureSpringChain( initOptions );

	}

	function _restoreSquashTargetInitialRest() {

		squashTarget.position.copy( initialRestPosition );
		squashTarget.quaternion.copy( initialRestQuaternion );
		squashTarget.scale.copy( initialRestScale );

	}

	function _evaluateSquashMode( t, poseCallback, evalOptions ) {

		const modifier = _ensureSquashModifier();
		const dt = squashConfig.velocitySampleDt;
		let squashFactor = 0;

		if ( typeof poseCallback === 'function' ) {

			// Probe t - dt from clean initial rest pose
			_restoreSquashTargetInitialRest();
			poseCallback( t - dt );
			squashTarget.updateWorldMatrix( true, false );
			_vPosPrev.setFromMatrixPosition( squashTarget.matrixWorld );

			// Probe t + dt from clean initial rest pose
			_restoreSquashTargetInitialRest();
			poseCallback( t + dt );
			squashTarget.updateWorldMatrix( true, false );
			_vPosNext.setFromMatrixPosition( squashTarget.matrixWorld );

			// Evaluate exact base pose at t last so final transform matches t
			_restoreSquashTargetInitialRest();
			poseCallback( t );
			squashTarget.updateWorldMatrix( true, false );
			_vPosCurr.setFromMatrixPosition( squashTarget.matrixWorld );

			// Capture the exact animated base pose at t into modifier rest state
			modifier.captureRest( squashTarget );

			// Central finite-difference velocity + one-sided velocities for bounce impact detection
			const invDt = 1 / dt;
			_vVelBefore.subVectors( _vPosCurr, _vPosPrev ).multiplyScalar( invDt );
			_vVelAfter.subVectors( _vPosNext, _vPosCurr ).multiplyScalar( invDt );
			_vWorldVel.subVectors( _vPosNext, _vPosPrev ).multiplyScalar( 0.5 * invDt );
			_vImpulse.subVectors( _vVelAfter, _vVelBefore );

			const isBounceReversal = _vVelBefore.dot( _vVelAfter ) < 0;
			const impactMag = _vImpulse.length();

			if ( isBounceReversal && impactMag > 0.5 && squashConfig.impactSensitivity > 0 && squashConfig.maxSquash > 0 ) {

				const rawSquash = - Math.min( squashConfig.maxSquash, impactMag * squashConfig.impactSensitivity );
				const minS = Math.max( 1e-4, modifier.minScale );
				const maxS = Math.max( minS, modifier.maxScale );
				const k = MathUtils.clamp( 1 + rawSquash, minS, maxS );
				squashFactor = k - 1;

				modifier.applyFactor( squashTarget, squashFactor, {
					axis: squashConfig.axis,
					pivotBottom: squashConfig.pivotBottom
				} );

			} else {

				// Convert world velocity into target's parent space
				if ( squashTarget.parent ) {

					squashTarget.parent.updateWorldMatrix( true, false );
					_mParentNormal.setFromMatrix4( squashTarget.parent.matrixWorld );
					const det = _mParentNormal.determinant();

					if ( Math.abs( det ) > 1e-10 ) {

						_mParentInv.copy( _mParentNormal ).invert();
						_vLocalVel.copy( _vWorldVel ).applyMatrix3( _mParentInv );

					} else {

						_vLocalVel.copy( _vWorldVel );

					}

				} else {

					_vLocalVel.copy( _vWorldVel );

				}

				const speed = _vLocalVel.length();

				if ( speed >= 1e-6 ) {

					const stretch = Math.min(
						Math.max( 0, speed * squashConfig.sensitivity ),
						Math.max( 0, squashConfig.maxStretch )
					);
					const minS = Math.max( 1e-4, modifier.minScale );
					const maxS = Math.max( minS, modifier.maxScale );
					const k = MathUtils.clamp( 1 + stretch, minS, maxS );
					squashFactor = k - 1;

				} else {

					squashFactor = 0;

				}

				modifier.applyFromVelocity( squashTarget, _vLocalVel, {
					axis: squashConfig.axis,
					sensitivity: squashConfig.sensitivity,
					maxStretch: squashConfig.maxStretch,
					alignToVelocity: squashConfig.alignToVelocity,
					pivotBottom: squashConfig.pivotBottom
				} );

			}

			squashTarget.updateMatrixWorld( true );

		} else if ( evalOptions && typeof evalOptions.squashFactor === 'number' && Number.isFinite( evalOptions.squashFactor ) ) {

			const minS = Math.max( 1e-4, modifier.minScale );
			const maxS = Math.max( minS, modifier.maxScale );
			const k = MathUtils.clamp( 1 + evalOptions.squashFactor, minS, maxS );
			squashFactor = k - 1;

			modifier.applyFactor( squashTarget, squashFactor, {
				axis: squashConfig.axis,
				pivotBottom: squashConfig.pivotBottom
			} );
			squashTarget.updateMatrixWorld( true );

		} else if ( evalOptions && evalOptions.velocity ) {

			_toVector3( evalOptions.velocity, 0, 0, 0, _vLocalVel );
			const speed = _vLocalVel.length();

			if ( speed >= 1e-6 ) {

				const stretch = Math.min(
					Math.max( 0, speed * squashConfig.sensitivity ),
					Math.max( 0, squashConfig.maxStretch )
				);
				const minS = Math.max( 1e-4, modifier.minScale );
				const maxS = Math.max( minS, modifier.maxScale );
				const k = MathUtils.clamp( 1 + stretch, minS, maxS );
				squashFactor = k - 1;

			} else {

				squashFactor = 0;

			}

			modifier.applyFromVelocity( squashTarget, _vLocalVel, {
				axis: squashConfig.axis,
				sensitivity: squashConfig.sensitivity,
				maxStretch: squashConfig.maxStretch,
				alignToVelocity: squashConfig.alignToVelocity,
				pivotBottom: squashConfig.pivotBottom
			} );
			squashTarget.updateMatrixWorld( true );

		} else {

			// Stationary prop with no callback: restore clean rest scale
			modifier.applyFromVelocity( squashTarget, _vLocalVel.set( 0, 0, 0 ), {
				axis: squashConfig.axis,
				alignToVelocity: squashConfig.alignToVelocity,
				pivotBottom: squashConfig.pivotBottom
			} );
			squashTarget.updateMatrixWorld( true );
			squashFactor = 0;

		}

		return squashFactor;

	}

	const handle = {

		/**
		 * Active preset key name from {@link SECONDARY_MOTION_PRESETS}.
		 *
		 * @type {string}
		 */
		get presetName() {

			return currentPreset.id;

		},

		/**
		 * Active frozen preset definition object.
		 *
		 * @type {Readonly<Object>}
		 */
		get preset() {

			return currentPreset;

		},

		/**
		 * Active evaluation mode (`'spring'` or `'squash'`).
		 *
		 * @type {string}
		 */
		get activeMode() {

			return activeMode;

		},

		/**
		 * Primary host `Object3D` associated with this secondary motion rig.
		 *
		 * @type {Object3D}
		 */
		get target() {

			return hostObject;

		},

		/**
		 * Simulated chain bones (or `[target]` for single-object rigs).
		 *
		 * @type {Array<Object3D>}
		 */
		get bones() {

			return bones;

		},

		/**
		 * Underlying {@link SpringChain} solver when active or initialized, else `null`.
		 *
		 * @type {?SpringChain}
		 */
		get springChain() {

			return springChain;

		},

		/**
		 * Underlying {@link SquashStretchModifier} when active or initialized, else `null`.
		 *
		 * @type {?SquashStretchModifier}
		 */
		get squashModifier() {

			return squashModifier;

		},

		/**
		 * Whether this rig has been disposed.
		 *
		 * @type {boolean}
		 */
		get isDisposed() {

			return disposed;

		},

		/**
		 * Pure-time deterministic evaluation of secondary motion at `timeSeconds`.
		 *
		 * In `'spring'` mode, drives {@link SpringChain#evaluateDeterministic} with the
		 * deterministic multi-harmonic wind field. In `'squash'` mode, evaluates pure-time
		 * finite-difference velocity and bounce impact impulses via `poseCallback` and drives
		 * {@link SquashStretchModifier}.
		 *
		 * @param {number} timeSeconds - Target timeline timestamp in seconds.
		 * @param {?Function} [poseCallback=null] - Pure callback `( t ) => void` that poses the character/prop at time `t`.
		 * @param {Object} [evalOptions={}] - Optional per-evaluation overrides (`startTime`, `preRollSeconds`, `velocity`, `squashFactor`, `windTarget`).
		 * @return {{preset: string, time: number, wind: Vector3, squashFactor: number, activeMode: string}} Deterministic evaluation report.
		 */
		evaluate( timeSeconds, poseCallback = null, evalOptions = {} ) {

			const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
			const opts = evalOptions || {};
			const windOut = ( opts.windTarget && opts.windTarget.isVector3 ) ? opts.windTarget : new Vector3();

			if ( disposed ) {

				return {
					preset: currentPreset.id,
					time: t,
					wind: windOut.set( 0, 0, 0 ),
					squashFactor: 0,
					activeMode
				};

			}

			let squashFactor = 0;

			if ( activeMode === 'squash' ) {

				squashFactor = _evaluateSquashMode( t, poseCallback, opts );
				squashTarget.updateWorldMatrix( true, false );
				_vAnchorPos.setFromMatrixPosition( squashTarget.matrixWorld );

			} else {

				const chain = _ensureSpringChain();
				const evalStart = ( typeof opts.startTime === 'number' && Number.isFinite( opts.startTime ) )
					? opts.startTime
					: startTime;
				const evalPreRoll = ( typeof opts.preRollSeconds === 'number' && Number.isFinite( opts.preRollSeconds ) )
					? Math.max( 0, opts.preRollSeconds )
					: preRollSeconds;

				chain.evaluateDeterministic( t, poseCallback, {
					startTime: evalStart,
					preRollSeconds: evalPreRoll
				} );

				if ( bones.length > 0 ) {

					bones[ 0 ].updateWorldMatrix( true, false );
					_vAnchorPos.setFromMatrixPosition( bones[ 0 ].matrixWorld );

				} else {

					_vAnchorPos.set( 0, 0, 0 );

				}

			}

			const effectiveStrength = windState.strength * windCoupling;

			if ( Math.abs( effectiveStrength ) < 1e-12 ) {

				windOut.set( 0, 0, 0 );

			} else {

				evaluateWindField( t, {
					direction: windState.direction,
					strength: effectiveStrength,
					gustiness: windState.gustiness,
					frequency: windState.frequency,
					turbulence: windState.turbulence,
					position: _vAnchorPos,
					spatialFrequency: windState.spatialFrequency,
					seed: windState.seed,
					target: windOut
				} );

			}

			return {
				preset: currentPreset.id,
				time: t,
				wind: windOut,
				squashFactor,
				activeMode
			};

		},

		/**
		 * Dynamically swaps the active physics preset and applies optional overrides cleanly.
		 *
		 * @param {string} nextPresetName - Preset key from {@link SECONDARY_MOTION_PRESETS}.
		 * @param {Object} [overrides={}] - Optional physics, wind, mode, or squash overrides.
		 * @return {Object} This secondary motion rig handle.
		 */
		setPreset( nextPresetName, overrides = {} ) {

			if ( disposed ) return handle;

			const nextPreset = _resolvePreset( nextPresetName );
			const ov = overrides || {};
			const prevMode = activeMode;
			const nextMode = ( ov.mode === 'spring' || ov.mode === 'squash' ) ? ov.mode : nextPreset.mode;

			// Restore clean rest pose before switching solver modes so no deformation leaks across modes
			if ( prevMode !== nextMode ) {

				if ( prevMode === 'spring' && springChain ) {

					springChain.reset();

				} else if ( prevMode === 'squash' && squashModifier ) {

					squashModifier.reset( squashTarget );
					_restoreSquashTargetInitialRest();

				}

			}

			currentPreset = nextPreset;
			activeMode = nextMode;

			windCoupling = ( typeof ov.windCoupling === 'number' && Number.isFinite( ov.windCoupling ) )
				? ov.windCoupling
				: nextPreset.windCoupling;

			if ( typeof ov.startTime === 'number' && Number.isFinite( ov.startTime ) ) {

				startTime = ov.startTime;

			}

			preRollSeconds = ( typeof ov.preRollSeconds === 'number' && Number.isFinite( ov.preRollSeconds ) )
				? Math.max( 0, ov.preRollSeconds )
				: nextPreset.preRollSeconds;

			if ( ov.preserveWind !== true ) {

				windState = _createWindState( nextPreset, ov.wind );

			} else if ( ov.wind ) {

				_applyWindUpdates( windState, ov.wind );

			}

			squashConfig = _createSquashConfig( nextPreset, ov );

			if ( activeMode === 'squash' ) {

				_ensureSquashModifier();
				_syncSquashModifierParams();

			} else {

				_ensureSpringChain( ov );
				_syncSpringChainParams( nextPreset, ov );

			}

			return handle;

		},

		/**
		 * Updates the deterministic wind field direction, strength, gustiness, frequency,
		 * turbulence, spatial frequency, or seed.
		 *
		 * @param {(Object|Vector3)} [windOptions={}] - Partial wind config object or `Vector3` velocity/direction.
		 * @return {Object} This secondary motion rig handle.
		 */
		setWind( windOptions = {} ) {

			if ( disposed ) return handle;

			_applyWindUpdates( windState, windOptions );
			return handle;

		},

		/**
		 * Returns a snapshot of the active wind field settings and preset wind coupling.
		 *
		 * @return {{direction: Vector3, strength: number, gustiness: number, frequency: number, turbulence: number, spatialFrequency: number, seed: number, windCoupling: number}} Wind configuration snapshot.
		 */
		getWindConfig() {

			return {
				direction: windState.direction.clone(),
				strength: windState.strength,
				gustiness: windState.gustiness,
				frequency: windState.frequency,
				turbulence: windState.turbulence,
				spatialFrequency: windState.spatialFrequency,
				seed: windState.seed,
				windCoupling
			};

		},

		/**
		 * Resets simulated bones / object transforms cleanly back to rest pose.
		 *
		 * @return {Object} This secondary motion rig handle.
		 */
		reset() {

			if ( disposed ) return handle;

			if ( springChain ) {

				springChain.reset();

			}

			if ( squashModifier ) {

				_restoreSquashTargetInitialRest();
				squashModifier.captureRest( squashTarget );
				squashModifier.reset( squashTarget );

			}

			return handle;

		},

		/**
		 * Restores rest transforms, detaches any procedurally generated bones, and cleans up
		 * userData registrations. Idempotent when called more than once.
		 */
		dispose() {

			if ( disposed ) return;

			if ( springChain ) {

				springChain.reset();
				springChain.enabled = false;

			}

			if ( squashModifier ) {

				_restoreSquashTargetInitialRest();
				squashModifier.reset( squashTarget );

			}

			if ( ownedRootBone && ownedParent && ownedRootBone.parent === ownedParent ) {

				ownedParent.remove( ownedRootBone );

			}

			for ( let i = 0; i < cleanupCallbacks.length; i ++ ) {

				cleanupCallbacks[ i ]();

			}

			cleanupCallbacks.length = 0;
			_cleanupRegistry.delete( handle );
			disposed = true;

		}

	};

	_cleanupRegistry.set( handle, cleanupCallbacks );

	return handle;

}

/**
 * Convenience helper that builds a secondary motion rig via {@link createSecondaryMotionRig}
 * and attaches the handle onto `target.userData.secondaryMotion` (array-safe when multiple
 * secondary motion rigs are attached to the same target).
 *
 * Calling `handle.dispose()` automatically removes the handle from `target.userData.secondaryMotion`.
 *
 * @param {(Object|Array<Object3D>|Object3D)} rigOrObject - Stylized character rig handle, bone chain array, or single `Object3D`.
 * @param {string} [presetName='SILK_CAPE'] - Preset key from {@link SECONDARY_MOTION_PRESETS}.
 * @param {Object} [options={}] - Optional overrides passed to {@link createSecondaryMotionRig}.
 * @return {Object} Attached secondary motion rig handle.
 */
function attachSecondaryMotion( rigOrObject, presetName = 'SILK_CAPE', options = {} ) {

	const handle = createSecondaryMotionRig( rigOrObject, presetName, options );
	const host = handle.target;

	if ( host ) {

		if ( ! host.userData ) {

			host.userData = {};

		}

		if ( Array.isArray( host.userData.secondaryMotion ) ) {

			host.userData.secondaryMotion.push( handle );

		} else if ( host.userData.secondaryMotion ) {

			host.userData.secondaryMotion = [ host.userData.secondaryMotion, handle ];

		} else {

			host.userData.secondaryMotion = [ handle ];

		}

		const callbacks = _cleanupRegistry.get( handle );

		if ( callbacks ) {

			callbacks.push( () => {

				if ( host.userData && Array.isArray( host.userData.secondaryMotion ) ) {

					const idx = host.userData.secondaryMotion.indexOf( handle );

					if ( idx !== - 1 ) {

						host.userData.secondaryMotion.splice( idx, 1 );

					}

				}

			} );

		}

	}

	return handle;

}

export {
	SECONDARY_MOTION_PRESETS,
	evaluateWindField,
	createSecondaryMotionRig,
	attachSecondaryMotion
};
