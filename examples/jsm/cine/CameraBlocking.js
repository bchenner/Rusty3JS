/**
 * Film Grammar Multi-Camera Blocking & 180-Degree Line-of-Action Solver for
 * two-handers, interviews, and ensemble animated dialogue scenes.
 *
 * Guarantees strict 180-degree hemisphere compliance across all 10 standard
 * cinema coverage setups and compiles human-readable dialogue beat scripts
 * directly into validated {@link ShotManifest} JSON objects.
 *
 * @module CameraBlocking
 */

import {
	Box3,
	MathUtils,
	Vector3
} from 'three';

import { SENSOR_PRESETS } from './CineCamera.js';
import { validateShotManifest } from '../offline/ShotManifest.js';

// Module-scoped scratch objects
const _worldUp = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _tmpBox = /*@__PURE__*/ new Box3();
const _tmpBaseA = /*@__PURE__*/ new Vector3();
const _tmpBaseB = /*@__PURE__*/ new Vector3();
const _tmpEyeA = /*@__PURE__*/ new Vector3();
const _tmpEyeB = /*@__PURE__*/ new Vector3();
const _tmpMidEye = /*@__PURE__*/ new Vector3();
const _tmpDelta = /*@__PURE__*/ new Vector3();

/**
 * Recursively freezes a plain configuration object or array.
 *
 * @private
 * @param {any} value - Value to freeze.
 * @return {any} Deeply frozen value.
 */
function _deepFreeze( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		for ( let i = 0; i < value.length; i ++ ) {

			_deepFreeze( value[ i ] );

		}

	} else {

		const keys = Object.keys( value );

		for ( let i = 0; i < keys.length; i ++ ) {

			_deepFreeze( value[ keys[ i ] ] );

		}

	}

	return Object.freeze( value );

}

/**
 * Deeply frozen catalog of all 10 standard film-grammar coverage shot types
 * supported by {@link CameraBlockingRig}.
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const BLOCKING_SHOT_TYPES = /*@__PURE__*/ _deepFreeze( {

	MASTER_WIDE: {
		name: 'MASTER_WIDE',
		label: 'Master Wide',
		subject: 'BOTH',
		focalLength: 28,
		fStop: 4.0,
		description: 'Wide establishing master framing both actors and set geography from the legal camera hemisphere.'
	},

	TWO_SHOT: {
		name: 'TWO_SHOT',
		label: 'Two-Shot',
		subject: 'BOTH',
		focalLength: 40,
		fStop: 2.8,
		description: 'Balanced medium two-shot framing both actors across the center line of action.'
	},

	OTS_A_TO_B: {
		name: 'OTS_A_TO_B',
		label: 'Over-the-Shoulder (A to B)',
		subject: 'B',
		foreground: 'A',
		focalLength: 50,
		fStop: 2.2,
		description: 'Camera positioned behind actor A on the legal side looking past A toward actor B.'
	},

	OTS_B_TO_A: {
		name: 'OTS_B_TO_A',
		label: 'Over-the-Shoulder (B to A)',
		subject: 'A',
		foreground: 'B',
		focalLength: 50,
		fStop: 2.2,
		description: 'Matched reverse over actor B shoulder looking toward actor A on the same side of the line.'
	},

	CU_A: {
		name: 'CU_A',
		label: 'Close-Up (Actor A)',
		subject: 'A',
		focalLength: 85,
		fStop: 2.0,
		description: 'Tight portrait close-up on actor A preserving consistent screen-direction eyeline.'
	},

	CU_B: {
		name: 'CU_B',
		label: 'Close-Up (Actor B)',
		subject: 'B',
		focalLength: 85,
		fStop: 2.0,
		description: 'Tight portrait close-up on actor B preserving consistent screen-direction eyeline.'
	},

	MCU_A: {
		name: 'MCU_A',
		label: 'Medium Close-Up (Actor A)',
		subject: 'A',
		focalLength: 65,
		fStop: 2.4,
		description: 'Conversational chest-up medium close-up on actor A from the legal camera hemisphere.'
	},

	MCU_B: {
		name: 'MCU_B',
		label: 'Medium Close-Up (Actor B)',
		subject: 'B',
		focalLength: 65,
		fStop: 2.4,
		description: 'Conversational chest-up medium close-up on actor B from the legal camera hemisphere.'
	},

	LOW_HERO_A: {
		name: 'LOW_HERO_A',
		label: 'Low-Angle Hero (Actor A)',
		subject: 'A',
		focalLength: 35,
		fStop: 2.4,
		description: 'Dramatic low-angle upward hero shot on actor A obeying the 180-degree line.'
	},

	HIGH_ESTABLISHING: {
		name: 'HIGH_ESTABLISHING',
		label: 'High Establishing',
		subject: 'BOTH',
		focalLength: 24,
		fStop: 5.6,
		description: 'Elevated crane/establishing overview looking down across both actors from the legal hemisphere.'
	}

} );

const _DEFAULT_ACTOR_HEIGHT = 1.72;
const _COVERAGE_CYCLE_A = Object.freeze( [ 'OTS_B_TO_A', 'MCU_A', 'CU_A' ] );
const _COVERAGE_CYCLE_B = Object.freeze( [ 'OTS_A_TO_B', 'MCU_B', 'CU_B' ] );

/**
 * Resolves a blocking shot type string case-insensitively against {@link BLOCKING_SHOT_TYPES}.
 *
 * @private
 * @param {string} shotType - Shot type key.
 * @return {string} Canonical uppercase shot type key.
 */
function _resolveShotType( shotType ) {

	if ( typeof shotType !== 'string' || shotType.trim().length === 0 ) {

		throw new Error( 'CameraBlocking: shotType must be a non-empty string.' );

	}

	const key = shotType.trim().toUpperCase();

	if ( ! BLOCKING_SHOT_TYPES[ key ] ) {

		const available = Object.keys( BLOCKING_SHOT_TYPES ).join( ', ' );
		throw new Error( `CameraBlocking: Unknown blocking shotType "${ shotType }". Expected one of: ${ available }.` );

	}

	return key;

}

/**
 * Resolves and validates a sensor preset key against {@link SENSOR_PRESETS}.
 *
 * @private
 * @param {string} sensorName - Sensor preset identifier.
 * @return {string} Canonical uppercase sensor preset key.
 */
function _resolveSensorPreset( sensorName ) {

	if ( typeof sensorName !== 'string' || sensorName.trim().length === 0 ) {

		throw new Error( 'CameraBlocking: defaultSensor must be a non-empty string.' );

	}

	const key = sensorName.trim().toUpperCase();

	if ( ! SENSOR_PRESETS[ key ] ) {

		const available = Object.keys( SENSOR_PRESETS ).join( ', ' );
		throw new Error( `CameraBlocking: Unknown sensor preset "${ sensorName }". Expected one of: ${ available }.` );

	}

	return key;

}

/**
 * Extracts grounded world-space base position, eye position, and total height from an
 * `Object3D`, a `StylizedCharacterBuilder` rig (`{ root, height }`), or a plain
 * `{ position, height }` actor descriptor.
 *
 * @private
 * @param {Object} actor - Actor handle (`Object3D`, character rig, or plain descriptor).
 * @param {number} eyeHeightRatio - Ratio of actor height from base to eye line.
 * @param {Vector3} outBase - Output grounded base world position.
 * @param {Vector3} outEye - Output eye-line world position.
 * @return {number} Actor height in meters.
 */
function _extractActorMetrics( actor, eyeHeightRatio, outBase, outEye ) {

	if ( ! actor || typeof actor !== 'object' ) {

		throw new Error( 'CameraBlockingRig: Actors must be an Object3D, StylizedCharacterBuilder rig, or { position, height } descriptor.' );

	}

	let height = _DEFAULT_ACTOR_HEIGHT;

	if ( actor.root && actor.root.isObject3D ) {

		// StylizedCharacterBuilder rig or wrapper exposing `.root`
		actor.root.updateWorldMatrix( true, true );
		outBase.setFromMatrixPosition( actor.root.matrixWorld );

		if ( typeof actor.height === 'number' && Number.isFinite( actor.height ) && actor.height > 0 ) {

			height = actor.height;

		} else {

			_tmpBox.setFromObject( actor.root );

			if ( ! _tmpBox.isEmpty() ) {

				outBase.set(
					( _tmpBox.min.x + _tmpBox.max.x ) * 0.5,
					_tmpBox.min.y,
					( _tmpBox.min.z + _tmpBox.max.z ) * 0.5
				);
				height = Math.max( 0.25, _tmpBox.max.y - _tmpBox.min.y );

			}

		}

	} else if ( actor.isObject3D ) {

		actor.updateWorldMatrix( true, true );
		_tmpBox.setFromObject( actor );

		if ( ! _tmpBox.isEmpty() ) {

			outBase.set(
				( _tmpBox.min.x + _tmpBox.max.x ) * 0.5,
				_tmpBox.min.y,
				( _tmpBox.min.z + _tmpBox.max.z ) * 0.5
			);
			height = Math.max( 0.25, _tmpBox.max.y - _tmpBox.min.y );

		} else {

			outBase.setFromMatrixPosition( actor.matrixWorld );

			if ( actor.userData && typeof actor.userData.height === 'number' && Number.isFinite( actor.userData.height ) && actor.userData.height > 0 ) {

				height = actor.userData.height;

			}

		}

	} else if ( actor.position !== undefined && actor.position !== null ) {

		const pos = actor.position;

		if ( pos.isVector3 ) {

			outBase.copy( pos );

		} else if ( Array.isArray( pos ) ) {

			outBase.set( pos[ 0 ] || 0, pos[ 1 ] || 0, pos[ 2 ] || 0 );

		} else if ( typeof pos === 'object' ) {

			outBase.set( pos.x || 0, pos.y || 0, pos.z || 0 );

		} else {

			throw new Error( 'CameraBlockingRig: Actor descriptor "position" must be a Vector3, array, or { x, y, z } object.' );

		}

		if ( typeof actor.height === 'number' && Number.isFinite( actor.height ) && actor.height > 0 ) {

			height = actor.height;

		}

	} else {

		throw new Error( 'CameraBlockingRig: Unsupported actor specification. Pass an Object3D, StylizedCharacterBuilder rig, or { position, height }.' );

	}

	outEye.set( outBase.x, outBase.y + height * eyeHeightRatio, outBase.z );

	return height;

}

/**
 * Film-grammar multi-camera blocking rig enforcing the 180-degree line-of-action rule
 * across two actors (`actorA` and `actorB`) regardless of their world position or orientation.
 */
export class CameraBlockingRig {

	/**
	 * Constructs a 180-degree line-of-action camera blocking rig.
	 *
	 * @param {(Object3D|Object)} actorA - First actor (`Object3D`, `StylizedCharacterBuilder` rig, or `{ position, height }`).
	 * @param {(Object3D|Object)} actorB - Second actor (`Object3D`, `StylizedCharacterBuilder` rig, or `{ position, height }`).
	 * @param {Object} [options={}] - Blocking configuration.
	 * @param {number} [options.lineSide=1] - Hemisphere lock (`+1` or `-1`) keeping all cameras strictly on one side of the A-to-B axis.
	 * @param {number} [options.eyeHeightRatio=0.88] - Normalized height from actor base to eye line.
	 * @param {string} [options.defaultSensor='FULL_FRAME'] - Default sensor preset key from {@link SENSOR_PRESETS}.
	 */
	constructor( actorA, actorB, options = {} ) {

		if ( ! actorA || ! actorB ) {

			throw new Error( 'CameraBlockingRig: Both actorA and actorB are required.' );

		}

		const opts = options || {};
		const rawSide = opts.lineSide !== undefined ? opts.lineSide : 1;

		if ( typeof rawSide !== 'number' || ! Number.isFinite( rawSide ) || rawSide === 0 ) {

			throw new Error( `CameraBlockingRig: lineSide must be +1 or -1 (received ${ rawSide }).` );

		}

		const eyeHeightRatio = opts.eyeHeightRatio !== undefined ? opts.eyeHeightRatio : 0.88;

		if ( typeof eyeHeightRatio !== 'number' || ! Number.isFinite( eyeHeightRatio ) || eyeHeightRatio <= 0 || eyeHeightRatio > 1.2 ) {

			throw new Error( `CameraBlockingRig: eyeHeightRatio must be in (0, 1.2] (received ${ eyeHeightRatio }).` );

		}

		const defaultSensor = _resolveSensorPreset( opts.defaultSensor !== undefined ? opts.defaultSensor : 'FULL_FRAME' );

		/**
		 * Type test flag.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isCameraBlockingRig = true;

		/**
		 * First actor reference.
		 *
		 * @type {(Object3D|Object)}
		 */
		this.actorA = actorA;

		/**
		 * Second actor reference.
		 *
		 * @type {(Object3D|Object)}
		 */
		this.actorB = actorB;

		/**
		 * Locked 180-degree camera hemisphere side (`+1` or `-1`).
		 *
		 * @type {number}
		 * @default 1
		 */
		this.lineSide = rawSide < 0 ? - 1 : 1;

		/**
		 * Normalized actor eye height fraction from grounded base.
		 *
		 * @type {number}
		 * @default 0.88
		 */
		this.eyeHeightRatio = eyeHeightRatio;

		/**
		 * Default sensor gate preset key from {@link SENSOR_PRESETS}.
		 *
		 * @type {string}
		 * @default 'FULL_FRAME'
		 */
		this.defaultSensor = defaultSensor;

	}

	/**
	 * Computes the horizontal 180-degree line of action connecting `actorA` to `actorB`
	 * along with the unit horizontal normal pointing strictly into the legal camera hemisphere.
	 *
	 * @return {{
	 *   origin: Vector3,
	 *   axis: Vector3,
	 *   cameraSideNormal: Vector3,
	 *   separation: number,
	 *   lineSide: number
	 * }} Line-of-action basis vectors and midpoint.
	 */
	getLineOfAction() {

		_extractActorMetrics( this.actorA, this.eyeHeightRatio, _tmpBaseA, _tmpEyeA );
		_extractActorMetrics( this.actorB, this.eyeHeightRatio, _tmpBaseB, _tmpEyeB );

		const origin = new Vector3(
			( _tmpBaseA.x + _tmpBaseB.x ) * 0.5,
			( _tmpBaseA.y + _tmpBaseB.y ) * 0.5,
			( _tmpBaseA.z + _tmpBaseB.z ) * 0.5
		);

		const dx = _tmpBaseB.x - _tmpBaseA.x;
		const dz = _tmpBaseB.z - _tmpBaseA.z;
		const separation = Math.hypot( dx, dz );

		const axis = separation > 1e-5
			? new Vector3( dx / separation, 0, dz / separation )
			: new Vector3( 1, 0, 0 );

		// Right-handed horizontal normal: (axis x worldUp) * lineSide -> +Z when axis is +X and lineSide is +1
		const cameraSideNormal = new Vector3(
			- axis.z * this.lineSide,
			0,
			axis.x * this.lineSide
		).normalize();

		return {
			origin,
			axis,
			cameraSideNormal,
			separation,
			lineSide: this.lineSide
		};

	}

	/**
	 * Solves the exact camera position, look target, focal length, aperture f-stop,
	 * focus plane distance, and 180-degree side dot product for a named coverage shot.
	 *
	 * Guarantees `sideDot = ( position - origin ).dot( cameraSideNormal ) > 0` for every
	 * shot in {@link BLOCKING_SHOT_TYPES}.
	 *
	 * @param {string} shotType - Shot type key from {@link BLOCKING_SHOT_TYPES}.
	 * @param {Object} [options={}] - Optional per-shot overrides.
	 * @param {number} [options.focalLength] - Override lens focal length in millimeters.
	 * @param {number} [options.fStop] - Override lens aperture f-stop.
	 * @param {number} [options.distanceScale=1] - Multiplier scaling camera pullback distance.
	 * @param {number} [options.heightOffset=0] - Vertical camera height offset in meters.
	 * @param {number} [options.sideMargin=0] - Extra lateral clearance into the legal camera hemisphere.
	 * @return {{
	 *   shotType: string,
	 *   subject: string,
	 *   position: Vector3,
	 *   target: Vector3,
	 *   focalLength: number,
	 *   fStop: number,
	 *   focusDistance: number,
	 *   sideDot: number,
	 *   sensorPreset: string,
	 *   lineSide: number
	 * }} Computed camera blocking setup.
	 */
	computeShot( shotType, options = {} ) {

		const canonicalType = _resolveShotType( shotType );
		const spec = BLOCKING_SHOT_TYPES[ canonicalType ];
		const opts = options || {};

		const heightA = _extractActorMetrics( this.actorA, this.eyeHeightRatio, _tmpBaseA, _tmpEyeA );
		const heightB = _extractActorMetrics( this.actorB, this.eyeHeightRatio, _tmpBaseB, _tmpEyeB );

		const origin = new Vector3(
			( _tmpBaseA.x + _tmpBaseB.x ) * 0.5,
			( _tmpBaseA.y + _tmpBaseB.y ) * 0.5,
			( _tmpBaseA.z + _tmpBaseB.z ) * 0.5
		);

		const dx = _tmpBaseB.x - _tmpBaseA.x;
		const dz = _tmpBaseB.z - _tmpBaseA.z;
		const separation = Math.hypot( dx, dz );
		const effectiveSep = Math.max( 1.2, separation );

		const axis = separation > 1e-5
			? new Vector3( dx / separation, 0, dz / separation )
			: new Vector3( 1, 0, 0 );

		const normal = new Vector3(
			- axis.z * this.lineSide,
			0,
			axis.x * this.lineSide
		).normalize();

		const avgHeight = ( heightA + heightB ) * 0.5;
		const avgBaseY = origin.y;
		_tmpMidEye.addVectors( _tmpEyeA, _tmpEyeB ).multiplyScalar( 0.5 );

		const distScale = opts.distanceScale !== undefined ? Math.max( 0.25, opts.distanceScale ) : 1.0;
		const heightOffset = opts.heightOffset !== undefined ? opts.heightOffset : 0.0;
		const sideMargin = opts.sideMargin !== undefined ? Math.max( 0.0, opts.sideMargin ) : 0.0;

		const position = new Vector3();
		const target = new Vector3();
		let focusPoint = null;

		if ( canonicalType === 'MASTER_WIDE' ) {

			const v = ( Math.max( 3.2, effectiveSep * 1.9 + avgHeight * 0.65 ) + sideMargin ) * distScale;
			position.copy( origin )
				.addScaledVector( normal, v )
				.addScaledVector( _worldUp, avgHeight * 0.85 + heightOffset );
			target.set( origin.x, avgBaseY + avgHeight * 0.60, origin.z );
			focusPoint = target;

		} else if ( canonicalType === 'TWO_SHOT' ) {

			const v = ( Math.max( 2.2, effectiveSep * 1.35 + avgHeight * 0.35 ) + sideMargin ) * distScale;
			position.copy( origin )
				.addScaledVector( normal, v )
				.addScaledVector( _worldUp, ( _tmpMidEye.y - avgBaseY ) - avgHeight * 0.05 + heightOffset );
			target.set( _tmpMidEye.x, _tmpMidEye.y - avgHeight * 0.12, _tmpMidEye.z );
			focusPoint = target;

		} else if ( canonicalType === 'OTS_A_TO_B' ) {

			const behindOffset = Math.max( 0.85, effectiveSep * 0.45 ) * distScale;
			const sideOffset = ( Math.max( 0.55, effectiveSep * 0.32 ) + sideMargin ) * distScale;
			position.copy( _tmpBaseA )
				.addScaledVector( axis, - behindOffset )
				.addScaledVector( normal, sideOffset )
				.addScaledVector( _worldUp, ( _tmpEyeA.y - _tmpBaseA.y ) + 0.04 + heightOffset );
			target.copy( _tmpEyeB );
			focusPoint = _tmpEyeB;

		} else if ( canonicalType === 'OTS_B_TO_A' ) {

			const behindOffset = Math.max( 0.85, effectiveSep * 0.45 ) * distScale;
			const sideOffset = ( Math.max( 0.55, effectiveSep * 0.32 ) + sideMargin ) * distScale;
			position.copy( _tmpBaseB )
				.addScaledVector( axis, behindOffset )
				.addScaledVector( normal, sideOffset )
				.addScaledVector( _worldUp, ( _tmpEyeB.y - _tmpBaseB.y ) + 0.04 + heightOffset );
			target.copy( _tmpEyeA );
			focusPoint = _tmpEyeA;

		} else if ( canonicalType === 'CU_A' ) {

			const dist = Math.max( 1.25, heightA * 0.85 ) * distScale;
			const angle = MathUtils.DEG2RAD * 35;
			position.copy( _tmpBaseA )
				.addScaledVector( axis, dist * Math.cos( angle ) )
				.addScaledVector( normal, dist * Math.sin( angle ) + sideMargin )
				.addScaledVector( _worldUp, ( _tmpEyeA.y - _tmpBaseA.y ) + heightOffset );
			target.copy( _tmpEyeA );
			focusPoint = _tmpEyeA;

		} else if ( canonicalType === 'CU_B' ) {

			const dist = Math.max( 1.25, heightB * 0.85 ) * distScale;
			const angle = MathUtils.DEG2RAD * 35;
			position.copy( _tmpBaseB )
				.addScaledVector( axis, - dist * Math.cos( angle ) )
				.addScaledVector( normal, dist * Math.sin( angle ) + sideMargin )
				.addScaledVector( _worldUp, ( _tmpEyeB.y - _tmpBaseB.y ) + heightOffset );
			target.copy( _tmpEyeB );
			focusPoint = _tmpEyeB;

		} else if ( canonicalType === 'MCU_A' ) {

			const dist = Math.max( 1.65, heightA * 1.15 ) * distScale;
			const angle = MathUtils.DEG2RAD * 42;
			position.copy( _tmpBaseA )
				.addScaledVector( axis, dist * Math.cos( angle ) )
				.addScaledVector( normal, dist * Math.sin( angle ) + sideMargin )
				.addScaledVector( _worldUp, ( _tmpEyeA.y - _tmpBaseA.y ) - heightA * 0.04 + heightOffset );
			target.set( _tmpBaseA.x, _tmpEyeA.y - heightA * 0.08, _tmpBaseA.z );
			focusPoint = _tmpEyeA;

		} else if ( canonicalType === 'MCU_B' ) {

			const dist = Math.max( 1.65, heightB * 1.15 ) * distScale;
			const angle = MathUtils.DEG2RAD * 42;
			position.copy( _tmpBaseB )
				.addScaledVector( axis, - dist * Math.cos( angle ) )
				.addScaledVector( normal, dist * Math.sin( angle ) + sideMargin )
				.addScaledVector( _worldUp, ( _tmpEyeB.y - _tmpBaseB.y ) - heightB * 0.04 + heightOffset );
			target.set( _tmpBaseB.x, _tmpEyeB.y - heightB * 0.08, _tmpBaseB.z );
			focusPoint = _tmpEyeB;

		} else if ( canonicalType === 'LOW_HERO_A' ) {

			const dist = Math.max( 1.55, heightA * 1.0 ) * distScale;
			const angle = MathUtils.DEG2RAD * 48;
			position.copy( _tmpBaseA )
				.addScaledVector( axis, dist * Math.cos( angle ) )
				.addScaledVector( normal, dist * Math.sin( angle ) + sideMargin )
				.addScaledVector( _worldUp, heightA * 0.42 + heightOffset );
			target.set( _tmpBaseA.x, _tmpEyeA.y - heightA * 0.06, _tmpBaseA.z );
			focusPoint = _tmpEyeA;

		} else if ( canonicalType === 'HIGH_ESTABLISHING' ) {

			const v = ( Math.max( 3.4, effectiveSep * 1.85 + avgHeight * 0.60 ) + sideMargin ) * distScale;
			const elevY = Math.max( 2.8, avgHeight * 1.85 + effectiveSep * 0.35 ) + heightOffset;
			position.copy( origin )
				.addScaledVector( normal, v )
				.addScaledVector( _worldUp, elevY );
			target.set( origin.x, avgBaseY + avgHeight * 0.55, origin.z );
			focusPoint = target;

		}

		const focalLength = typeof opts.focalLength === 'number' && Number.isFinite( opts.focalLength ) && opts.focalLength > 0
			? opts.focalLength
			: spec.focalLength;

		const fStop = typeof opts.fStop === 'number' && Number.isFinite( opts.fStop ) && opts.fStop > 0
			? opts.fStop
			: spec.fStop;

		const focusDistance = Math.max( 0.05, position.distanceTo( focusPoint ) );
		const sideDot = _tmpDelta.subVectors( position, origin ).dot( normal );

		return {
			shotType: canonicalType,
			subject: spec.subject,
			position,
			target,
			focalLength,
			fStop,
			focusDistance,
			sideDot,
			sensorPreset: this.defaultSensor,
			lineSide: this.lineSide
		};

	}

	/**
	 * Positions, aims, and applies lens focal length, f-stop, and focus distance from
	 * `shotType` onto any `CineCamera` or `PerspectiveCamera`, updating both the projection
	 * matrix and world matrix.
	 *
	 * @param {PerspectiveCamera} camera - Target `CineCamera` or `PerspectiveCamera`.
	 * @param {(string|Object)} shotType - Shot type key from {@link BLOCKING_SHOT_TYPES} or a precomputed shot object.
	 * @param {Object} [options={}] - Optional overrides forwarded to {@link CameraBlockingRig#computeShot}.
	 * @return {Object} The computed and applied shot descriptor.
	 */
	applyShotToCamera( camera, shotType, options = {} ) {

		if ( ! camera || ! camera.position || typeof camera.lookAt !== 'function' ) {

			throw new Error( 'CameraBlockingRig.applyShotToCamera: Valid Three.js camera is required.' );

		}

		const shot = typeof shotType === 'object' && shotType !== null && shotType.position && shotType.target
			? shotType
			: this.computeShot( shotType, options );

		const sensorKey = shot.sensorPreset && SENSOR_PRESETS[ shot.sensorPreset ]
			? shot.sensorPreset
			: this.defaultSensor;
		const sensor = SENSOR_PRESETS[ sensorKey ];

		camera.position.copy( shot.position );
		camera.lookAt( shot.target );

		if ( camera.isCineCamera ) {

			if ( options && options.applySensor === true && camera.sensorPreset !== sensorKey ) {

				camera.setSensorPreset( sensorKey );

			}

			camera.focalLength = shot.focalLength;
			camera.fStop = shot.fStop;
			camera.focusDistance = shot.focusDistance;
			camera.updateLens();

		} else {

			if ( 'filmGauge' in camera ) {

				camera.filmGauge = sensor.width;

			}

			if ( typeof camera.setFocalLength === 'function' ) {

				camera.setFocalLength( shot.focalLength );

			} else if ( 'fov' in camera ) {

				camera.fov = MathUtils.RAD2DEG * 2 * Math.atan( ( 0.5 * sensor.height ) / shot.focalLength );

			}

			if ( 'focus' in camera ) {

				camera.focus = shot.focusDistance;

			}

			if ( camera.userData ) {

				camera.userData.focalLength = shot.focalLength;
				camera.userData.fStop = shot.fStop;
				camera.userData.focusDistance = shot.focusDistance;
				camera.userData.blockingShot = shot.shotType;

			}

			if ( typeof camera.updateProjectionMatrix === 'function' ) {

				camera.updateProjectionMatrix();

			}

		}

		camera.updateMatrixWorld( true );

		return shot;

	}

	/**
	 * Computes all 10 coverage setups defined in {@link BLOCKING_SHOT_TYPES} at once.
	 *
	 * @param {Object} [options={}] - Optional overrides forwarded to {@link CameraBlockingRig#computeShot}.
	 * @return {Object<string, Object>} Map of shot type names to computed shot descriptors.
	 */
	getCoverageSet( options = {} ) {

		const keys = Object.keys( BLOCKING_SHOT_TYPES );
		const set = {};

		for ( let i = 0; i < keys.length; i ++ ) {

			const key = keys[ i ];
			set[ key ] = this.computeShot( key, options );

		}

		return set;

	}

}

/**
 * Selects a film-grammar coverage shot type for a dialogue beat when `beat.shot` is omitted.
 *
 * Beat 0 defaults to `MASTER_WIDE`; subsequent beats progress through speaker-matched
 * over-the-shoulder, medium close-up, and close-up setups while avoiding consecutive
 * identical-angle cuts.
 *
 * @private
 * @param {number} index - Zero-based beat index.
 * @param {string} speaker - Normalized speaker (`'A'`, `'B'`, or `'BOTH'`).
 * @param {?string} previousShot - Shot type used on the immediately preceding beat.
 * @param {{ A: number, B: number, BOTH: number }} counters - Mutable per-speaker progression counters.
 * @return {string} Selected shot type from {@link BLOCKING_SHOT_TYPES}.
 */
function _pickSmartCoverageShot( index, speaker, previousShot, counters ) {

	if ( index === 0 ) {

		return 'MASTER_WIDE';

	}

	if ( speaker === 'A' ) {

		let candidate = _COVERAGE_CYCLE_A[ counters.A % _COVERAGE_CYCLE_A.length ];
		counters.A ++;

		if ( candidate === previousShot ) {

			candidate = _COVERAGE_CYCLE_A[ counters.A % _COVERAGE_CYCLE_A.length ];
			counters.A ++;

		}

		return candidate;

	}

	if ( speaker === 'B' ) {

		let candidate = _COVERAGE_CYCLE_B[ counters.B % _COVERAGE_CYCLE_B.length ];
		counters.B ++;

		if ( candidate === previousShot ) {

			candidate = _COVERAGE_CYCLE_B[ counters.B % _COVERAGE_CYCLE_B.length ];
			counters.B ++;

		}

		return candidate;

	}

	const groupShots = [ 'TWO_SHOT', 'MASTER_WIDE' ];
	let candidate = groupShots[ counters.BOTH % groupShots.length ];
	counters.BOTH ++;

	if ( candidate === previousShot ) {

		candidate = groupShots[ counters.BOTH % groupShots.length ];
		counters.BOTH ++;

	}

	return candidate;

}

/**
 * Compiles a human-readable dialogue beat script into a validated {@link ShotManifest}
 * JSON object with automatic 180-degree-compliant film-grammar coverage defaults and
 * embedded camera blocking transforms.
 *
 * @param {Array<{ id?: string, speaker?: ('A'|'B'|'BOTH'), shot?: string, duration?: number, durationFrames?: number, line?: string, look?: string, set?: string, stepFps?: number, quality?: Object }>} scriptBeats - Ordered dialogue script beats.
 * @param {CameraBlockingRig} blockingRig - Configured 180-degree camera blocking rig.
 * @param {Object} [options={}] - Manifest compilation options.
 * @param {string} [options.name='DialogueSequence'] - Manifest sequence name.
 * @param {number} [options.width=1920] - Output render width in pixels.
 * @param {number} [options.height=1080] - Output render height in pixels.
 * @param {number} [options.fps=24] - Timeline frame rate.
 * @param {('webgpu'|'webgl')} [options.renderer='webgpu'] - Target offline renderer backend.
 * @param {Object} [options.quality] - Optional manifest-level quality settings.
 * @param {Array<string|Object>} [options.sets] - Optional declared set list.
 * @param {string} [options.set] - Optional default set ID assigned to each shot.
 * @param {?string} [options.defaultLook=null] - Optional default `LOOK_PRESETS` key applied when a beat omits `look`.
 * @param {string} [options.sensorPreset] - Optional sensor preset override (defaults to `blockingRig.defaultSensor`).
 * @return {Object} Validated and normalized {@link ShotManifest} JSON object passing `validateShotManifest()`.
 */
export function compileDialogueManifest( scriptBeats, blockingRig, options = {} ) {

	if ( ! Array.isArray( scriptBeats ) || scriptBeats.length === 0 ) {

		throw new Error( 'compileDialogueManifest: scriptBeats must be a non-empty array.' );

	}

	if ( ! blockingRig || typeof blockingRig.computeShot !== 'function' ) {

		throw new Error( 'compileDialogueManifest: A valid CameraBlockingRig instance is required.' );

	}

	const opts = options || {};
	const name = typeof opts.name === 'string' && opts.name.trim().length > 0 ? opts.name.trim() : 'DialogueSequence';
	const width = opts.width !== undefined ? opts.width : 1920;
	const height = opts.height !== undefined ? opts.height : 1080;
	const fps = opts.fps !== undefined ? opts.fps : 24;
	const renderer = opts.renderer !== undefined ? opts.renderer : 'webgpu';
	const sensorPreset = _resolveSensorPreset( opts.sensorPreset !== undefined ? opts.sensorPreset : ( blockingRig.defaultSensor || 'FULL_FRAME' ) );

	if ( typeof fps !== 'number' || ! Number.isFinite( fps ) || fps <= 0 ) {

		throw new Error( `compileDialogueManifest: fps must be a positive finite number (received ${ fps }).` );

	}

	const counters = { A: 0, B: 0, BOTH: 0 };
	const usedIds = new Set();
	const shots = [];
	let previousShot = null;

	for ( let i = 0; i < scriptBeats.length; i ++ ) {

		const beat = scriptBeats[ i ];

		if ( ! beat || typeof beat !== 'object' ) {

			throw new Error( `compileDialogueManifest: scriptBeats[${ i }] must be an object.` );

		}

		const speakerRaw = beat.speaker !== undefined && beat.speaker !== null ? String( beat.speaker ).trim().toUpperCase() : 'BOTH';
		const speaker = ( speakerRaw === 'A' || speakerRaw === 'B' ) ? speakerRaw : 'BOTH';

		const shotType = beat.shot !== undefined && beat.shot !== null
			? _resolveShotType( beat.shot )
			: _pickSmartCoverageShot( i, speaker, previousShot, counters );

		previousShot = shotType;

		let durationFrames;

		if ( Number.isInteger( beat.durationFrames ) && beat.durationFrames > 0 ) {

			durationFrames = beat.durationFrames;

		} else if ( typeof beat.duration === 'number' && Number.isFinite( beat.duration ) && beat.duration > 0 ) {

			durationFrames = Math.max( 1, Math.round( beat.duration * fps ) );

		} else {

			throw new Error( `compileDialogueManifest: scriptBeats[${ i }] requires a positive finite "duration" (seconds) or integer "durationFrames".` );

		}

		const solved = blockingRig.computeShot( shotType, beat.cameraOptions );

		let id = typeof beat.id === 'string' && beat.id.trim().length > 0
			? beat.id.trim()
			: `beat_${ String( i + 1 ).padStart( 2, '0' ) }_${ shotType.toLowerCase() }`;

		if ( usedIds.has( id ) ) {

			let suffix = 2;

			while ( usedIds.has( `${ id }_${ suffix }` ) ) {

				suffix ++;

			}

			id = `${ id }_${ suffix }`;

		}

		usedIds.add( id );

		const shotEntry = {
			id,
			durationFrames,
			camera: {
				preset: sensorPreset,
				focalLength: solved.focalLength,
				fStop: solved.fStop,
				focusDistance: solved.focusDistance,
				position: solved.position.toArray(),
				target: solved.target.toArray(),
				blockingShot: solved.shotType,
				sideDot: solved.sideDot,
				lineSide: solved.lineSide
			},
			meta: {
				beatIndex: i,
				speaker,
				line: beat.line !== undefined && beat.line !== null ? String( beat.line ) : '',
				blockingShot: solved.shotType,
				lineSide: solved.lineSide,
				sideDot: solved.sideDot,
				cameraPosition: solved.position.toArray(),
				cameraTarget: solved.target.toArray()
			}
		};

		const look = beat.look !== undefined ? beat.look : ( opts.defaultLook !== undefined ? opts.defaultLook : null );

		if ( look !== null && look !== undefined ) {

			shotEntry.look = look;

		}

		const shotSet = beat.set !== undefined ? beat.set : ( opts.set !== undefined ? opts.set : null );

		if ( shotSet !== null && shotSet !== undefined ) {

			shotEntry.set = shotSet;

		}

		if ( beat.stepFps !== undefined && beat.stepFps !== null ) {

			shotEntry.stepFps = beat.stepFps;

		}

		if ( beat.quality !== undefined && beat.quality !== null ) {

			shotEntry.quality = beat.quality;

		}

		shots.push( shotEntry );

	}

	const rawManifest = {
		name,
		width,
		height,
		fps,
		renderer,
		shots
	};

	if ( opts.quality !== undefined ) {

		rawManifest.quality = opts.quality;

	}

	if ( opts.sets !== undefined ) {

		rawManifest.sets = opts.sets;

	} else if ( typeof opts.set === 'string' && opts.set.trim().length > 0 ) {

		rawManifest.sets = [ opts.set.trim() ];

	}

	const validation = validateShotManifest( rawManifest );

	if ( ! validation.valid || ! validation.normalized ) {

		throw new Error( `compileDialogueManifest: Produced invalid ShotManifest — ${ validation.errors.join( '; ' ) }` );

	}

	return validation.normalized;

}

export default {
	BLOCKING_SHOT_TYPES,
	CameraBlockingRig,
	compileDialogueManifest
};
