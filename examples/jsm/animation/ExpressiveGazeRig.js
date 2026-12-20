/**
 * Pixar / Disney Biomimetic Eye Gaze, Micro-Saccades & Head-Leads-Body Anticipation Rig.
 *
 * Brings life to stylized 3D characters without manual keyframing:
 * - **Head-Leads-Body Anticipation:** Eyes dart first toward an upcoming target (`~0.12 s` early),
 *   followed smoothly by head/neck, then subtle upper-chest follow-through.
 * - **Biomimetic Micro-Saccades:** Seeded deterministic ballistic eye darts (`40 ms` shift every
 *   `0.6–2.4 s`) so characters never have a robotic dead stare.
 * - **Gaze-Shift Blink Reflex:** Automatically triggers a crisp natural eyelid blink whenever
 *   gaze shifts by more than `blinkThresholdDeg` (default `22°`).
 * - **100% Pure-Time Deterministic:** `evaluate( timeSeconds )` requires zero prior frames,
 *   making it safe for random timeline seeks and offline MRQ motion-blur sub-frames.
 *
 * @module ExpressiveGazeRig
 */

import {
	Euler,
	MathUtils,
	Matrix4,
	Quaternion,
	Vector3
} from 'three';

const _vHeadWorld = /*@__PURE__*/ new Vector3();
const _vTargetWorld = /*@__PURE__*/ new Vector3();
const _vLocalDir = /*@__PURE__*/ new Vector3();
const _mHeadParentInv = /*@__PURE__*/ new Matrix4();
const _qAdd = /*@__PURE__*/ new Quaternion();
const _eAdd = /*@__PURE__*/ new Euler( 0, 0, 0, 'YXZ' );

function _hashUnit( n, seed ) {

	let h = ( Math.imul( n | 0, 374761393 ) ^ Math.imul( seed | 0, 668265263 ) ) >>> 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 ) >>> 0;
	return ( ( h ^ ( h >>> 16 ) ) >>> 0 ) / 4294967296;

}

function _smoothstep( edge0, edge1, x ) {

	const t = MathUtils.clamp( ( x - edge0 ) / Math.max( 1e-6, edge1 - edge0 ), 0, 1 );
	return t * t * ( 3 - 2 * t );

}

function _resolveTargetWorld( target, timeSeconds, out ) {

	if ( ! target ) return false;

	if ( typeof target === 'function' ) {

		const res = target( timeSeconds );
		return _resolveTargetWorld( res, timeSeconds, out );

	}

	if ( target.isObject3D ) {

		target.updateWorldMatrix( true, false );
		target.getWorldPosition( out );
		return true;

	}

	if ( target.isVector3 ) {

		out.copy( target );
		return true;

	}

	if ( Array.isArray( target ) && target.length >= 3 ) {

		out.set( Number( target[ 0 ] ) || 0, Number( target[ 1 ] ) || 0, Number( target[ 2 ] ) || 0 );
		return true;

	}

	if ( typeof target === 'object' && 'x' in target ) {

		out.set( Number( target.x ) || 0, Number( target.y ) || 0, Number( target.z ) || 0 );
		return true;

	}

	return false;

}

/**
 * Pure-time deterministic expressive gaze, micro-saccade, and head-anticipation controller.
 */
class ExpressiveGazeRig {

	/**
	 * Constructs an expressive gaze controller bound to a `buildStylizedCharacter()` rig or custom bones.
	 *
	 * @param {Object} characterRig - Character rig handle or `{ head, neck, chest, eyeL, eyeR, pupilL, pupilR, setBlink }`.
	 * @param {Object} [options={}] - Biomimetic oculomotor tuning parameters.
	 * @param {number} [options.seed=42] - Deterministic seed for micro-saccades.
	 * @param {number} [options.maxHeadYawDeg=48] - Maximum head yaw angle in degrees.
	 * @param {number} [options.maxHeadPitchDeg=28] - Maximum head pitch angle in degrees.
	 * @param {number} [options.maxEyeYawDeg=24] - Maximum eye/pupil yaw offset in degrees.
	 * @param {number} [options.maxEyePitchDeg=16] - Maximum eye/pupil pitch offset in degrees.
	 * @param {number} [options.eyeLeadSeconds=0.12] - How early eyes dart ahead of head turn (Disney anticipation).
	 * @param {number} [options.chestFollowWeight=0.18] - Fraction of head turn absorbed subtly by upper chest.
	 * @param {number} [options.neckShare=0.38] - Fraction of head turn distributed into neck bone.
	 * @param {number} [options.saccadeAmplitudeDeg=2.4] - Micro-saccade angular radius in degrees.
	 * @param {number} [options.saccadeIntervalSeconds=1.35] - Average time between micro-saccade darts.
	 * @param {number} [options.blinkThresholdDeg=22] - Gaze jump threshold in degrees that triggers an automatic blink reflex.
	 * @param {boolean} [options.additive=true] - Layer rotations additively on top of existing locomotion pose.
	 */
	constructor( characterRig, options = {} ) {

		if ( ! characterRig ) {

			throw new Error( 'ExpressiveGazeRig: characterRig is required.' );

		}

		this.isExpressiveGazeRig = true;
		this.rig = characterRig;
		this.bones = characterRig.bones || characterRig;
		this.face = characterRig.face || characterRig;
		this.seed = options.seed !== undefined ? options.seed : 42;

		this.maxHeadYaw = MathUtils.degToRad( options.maxHeadYawDeg !== undefined ? options.maxHeadYawDeg : 48 );
		this.maxHeadPitch = MathUtils.degToRad( options.maxHeadPitchDeg !== undefined ? options.maxHeadPitchDeg : 28 );
		this.maxEyeYaw = MathUtils.degToRad( options.maxEyeYawDeg !== undefined ? options.maxEyeYawDeg : 24 );
		this.maxEyePitch = MathUtils.degToRad( options.maxEyePitchDeg !== undefined ? options.maxEyePitchDeg : 16 );
		this.eyeLeadSeconds = options.eyeLeadSeconds !== undefined ? Math.max( 0, options.eyeLeadSeconds ) : 0.12;
		this.chestFollowWeight = options.chestFollowWeight !== undefined ? MathUtils.clamp( options.chestFollowWeight, 0, 0.5 ) : 0.18;
		this.neckShare = options.neckShare !== undefined ? MathUtils.clamp( options.neckShare, 0, 0.7 ) : 0.38;
		this.saccadeAmplitudeRad = MathUtils.degToRad( options.saccadeAmplitudeDeg !== undefined ? options.saccadeAmplitudeDeg : 2.4 );
		this.saccadeInterval = Math.max( 0.25, options.saccadeIntervalSeconds !== undefined ? options.saccadeIntervalSeconds : 1.35 );
		this.blinkThresholdRad = MathUtils.degToRad( options.blinkThresholdDeg !== undefined ? options.blinkThresholdDeg : 22 );
		this.additive = options.additive !== undefined ? Boolean( options.additive ) : true;

		this._defaultTarget = options.target || null;
		this._cues = [];
		this._pupilBaseL = this.face && this.face.pupilL ? this.face.pupilL.position.clone() : null;
		this._pupilBaseR = this.face && this.face.pupilR ? this.face.pupilR.position.clone() : null;

	}

	/**
	 * Sets a live default gaze target (Three.js `Object3D`, `Vector3`, `[x, y, z]`, or `(t) => pos`).
	 *
	 * @param {any} target - Target position, `Object3D`, or function.
	 * @return {ExpressiveGazeRig} This rig for chaining.
	 */
	setTarget( target ) {

		this._defaultTarget = target || null;
		return this;

	}

	/**
	 * Schedules a timed gaze cue (speaker switch, prop glance, camera look) with automatic
	 * eye-first anticipation and blink-on-large-shift reflex.
	 *
	 * @param {any} target - World position, `Object3D`, or `(t) => pos`.
	 * @param {number} startTime - Cue start time in seconds.
	 * @param {Object} [options={}] - `{ transitionSeconds = 0.35, weight = 1.0 }`.
	 * @return {ExpressiveGazeRig} This rig for chaining.
	 */
	lookAt( target, startTime = 0, options = {} ) {

		this._cues.push( {
			target,
			startTime: Number( startTime ) || 0,
			transitionSeconds: Math.max( 0.05, options.transitionSeconds !== undefined ? options.transitionSeconds : 0.35 ),
			weight: options.weight !== undefined ? MathUtils.clamp( options.weight, 0, 1 ) : 1.0
		} );
		this._cues.sort( ( a, b ) => a.startTime - b.startTime );
		return this;

	}

	/**
	 * Removes all scheduled gaze cues.
	 *
	 * @return {ExpressiveGazeRig} This rig for chaining.
	 */
	clearCues() {

		this._cues.length = 0;
		return this;

	}

	_computeLocalLookAngles( target, timeSeconds ) {

		const head = this.bones.head;
		if ( ! head || ! _resolveTargetWorld( target, timeSeconds, _vTargetWorld ) ) {

			return { yaw: 0, pitch: 0, valid: false };

		}

		const refObj = head.parent || this.rig.root || head;
		refObj.updateWorldMatrix( true, false );
		head.updateWorldMatrix( true, false );
		head.getWorldPosition( _vHeadWorld );

		_mHeadParentInv.copy( refObj.matrixWorld ).invert();
		_vLocalDir.copy( _vTargetWorld ).sub( _vHeadWorld ).transformDirection( _mHeadParentInv ).normalize();

		// StylizedCharacterBuilder faces +Z
		const yaw = Math.atan2( _vLocalDir.x, Math.max( 1e-4, _vLocalDir.z ) );
		const pitch = Math.atan2( - _vLocalDir.y, Math.max( 1e-4, Math.hypot( _vLocalDir.x, _vLocalDir.z ) ) );

		return { yaw, pitch, valid: true };

	}

	_evaluateTargetAnglesAt( tSample ) {

		if ( this._cues.length === 0 ) {

			if ( ! this._defaultTarget ) return { yaw: 0, pitch: 0, weight: 0, shiftAngle: 0, shiftProgress: 1 };
			const a = this._computeLocalLookAngles( this._defaultTarget, tSample );
			return { yaw: a.yaw, pitch: a.pitch, weight: a.valid ? 1 : 0, shiftAngle: 0, shiftProgress: 1 };

		}

		// Find active cue at tSample
		let activeIdx = - 1;

		for ( let i = 0; i < this._cues.length; i ++ ) {

			if ( tSample >= this._cues[ i ].startTime ) activeIdx = i;
			else break;

		}

		if ( activeIdx < 0 ) {

			if ( ! this._defaultTarget ) return { yaw: 0, pitch: 0, weight: 0, shiftAngle: 0, shiftProgress: 1 };
			const a = this._computeLocalLookAngles( this._defaultTarget, tSample );
			return { yaw: a.yaw, pitch: a.pitch, weight: a.valid ? 1 : 0, shiftAngle: 0, shiftProgress: 1 };

		}

		const cur = this._cues[ activeIdx ];
		const curAngles = this._computeLocalLookAngles( cur.target, tSample );
		const elapsed = tSample - cur.startTime;
		const blend = _smoothstep( 0, cur.transitionSeconds, elapsed );

		if ( activeIdx === 0 && ! this._defaultTarget ) {

			return {
				yaw: curAngles.yaw * blend,
				pitch: curAngles.pitch * blend,
				weight: curAngles.valid ? cur.weight * blend : 0,
				shiftAngle: Math.hypot( curAngles.yaw, curAngles.pitch ),
				shiftProgress: MathUtils.clamp( elapsed / cur.transitionSeconds, 0, 1 )
			};

		}

		const prevTarget = activeIdx > 0 ? this._cues[ activeIdx - 1 ].target : this._defaultTarget;
		const prevWeight = activeIdx > 0 ? this._cues[ activeIdx - 1 ].weight : 1.0;
		const prevAngles = this._computeLocalLookAngles( prevTarget, tSample );
		const shiftAngle = Math.hypot( curAngles.yaw - prevAngles.yaw, curAngles.pitch - prevAngles.pitch );

		return {
			yaw: MathUtils.lerp( prevAngles.yaw, curAngles.yaw, blend ),
			pitch: MathUtils.lerp( prevAngles.pitch, curAngles.pitch, blend ),
			weight: MathUtils.lerp( prevWeight, cur.weight, blend ),
			shiftAngle,
			shiftProgress: MathUtils.clamp( elapsed / cur.transitionSeconds, 0, 1 )
		};

	}

	_evaluateMicroSaccade( timeSeconds ) {

		if ( this.saccadeAmplitudeRad <= 0 ) return { yaw: 0, pitch: 0 };

		const slot = Math.floor( Math.max( 0, timeSeconds ) / this.saccadeInterval );
		const localT = Math.max( 0, timeSeconds ) - slot * this.saccadeInterval;
		const jumpBlend = _smoothstep( 0, 0.045, localT );

		const prevYaw = ( _hashUnit( slot * 2 - 2, this.seed ) * 2 - 1 ) * this.saccadeAmplitudeRad;
		const prevPitch = ( _hashUnit( slot * 2 - 1, this.seed ) * 2 - 1 ) * this.saccadeAmplitudeRad * 0.65;
		const curYaw = ( _hashUnit( slot * 2, this.seed ) * 2 - 1 ) * this.saccadeAmplitudeRad;
		const curPitch = ( _hashUnit( slot * 2 + 1, this.seed ) * 2 - 1 ) * this.saccadeAmplitudeRad * 0.65;

		return {
			yaw: MathUtils.lerp( prevYaw, curYaw, jumpBlend ),
			pitch: MathUtils.lerp( prevPitch, curPitch, jumpBlend )
		};

	}

	/**
	 * Purely evaluates eye saccades, eye-first anticipation, head/neck/chest gaze follow,
	 * and automatic large-shift blink reflex strictly at `timeSeconds`.
	 *
	 * @param {number} timeSeconds - Timeline time in seconds.
	 * @return {{
	 *   headYaw: number,
	 *   headPitch: number,
	 *   eyeYaw: number,
	 *   eyePitch: number,
	 *   saccadeYaw: number,
	 *   saccadePitch: number,
	 *   gazeBlink: number
	 * }} Evaluated gaze state in radians and blink closure `[ 0, 1 ]`.
	 */
	evaluate( timeSeconds ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;

		// Eyes anticipate upcoming target shift earlier than head/neck/chest!
		const eyeSample = this._evaluateTargetAnglesAt( t + this.eyeLeadSeconds );
		const headSample = this._evaluateTargetAnglesAt( t );
		const chestSample = this._evaluateTargetAnglesAt( Math.max( 0, t - 0.08 ) );
		const saccade = this._evaluateMicroSaccade( t );

		const headYaw = MathUtils.clamp( headSample.yaw * headSample.weight, - this.maxHeadYaw, this.maxHeadYaw );
		const headPitch = MathUtils.clamp( headSample.pitch * headSample.weight, - this.maxHeadPitch, this.maxHeadPitch );

		const desiredEyeYaw = eyeSample.yaw * eyeSample.weight + saccade.yaw;
		const desiredEyePitch = eyeSample.pitch * eyeSample.weight + saccade.pitch;
		const eyeYaw = MathUtils.clamp( desiredEyeYaw - headYaw * 0.72, - this.maxEyeYaw, this.maxEyeYaw );
		const eyePitch = MathUtils.clamp( desiredEyePitch - headPitch * 0.72, - this.maxEyePitch, this.maxEyePitch );

		// Apply upper chest subtle follow-through
		if ( this.bones.chest && this.chestFollowWeight > 0 ) {

			const cYaw = MathUtils.clamp( chestSample.yaw * chestSample.weight, - this.maxHeadYaw, this.maxHeadYaw ) * this.chestFollowWeight;
			const cPitch = MathUtils.clamp( chestSample.pitch * chestSample.weight, - this.maxHeadPitch, this.maxHeadPitch ) * this.chestFollowWeight * 0.5;
			_eAdd.set( cPitch, cYaw, 0, 'YXZ' );
			_qAdd.setFromEuler( _eAdd );
			if ( this.additive ) this.bones.chest.quaternion.multiply( _qAdd );
			else this.bones.chest.quaternion.copy( _qAdd );

		}

		// Distribute head turn cleanly across neck + head
		const neckYaw = headYaw * this.neckShare;
		const neckPitch = headPitch * this.neckShare;
		const skullYaw = headYaw * ( 1 - this.neckShare );
		const skullPitch = headPitch * ( 1 - this.neckShare );

		if ( this.bones.neck ) {

			_eAdd.set( neckPitch, neckYaw, 0, 'YXZ' );
			_qAdd.setFromEuler( _eAdd );
			if ( this.additive ) this.bones.neck.quaternion.multiply( _qAdd );
			else this.bones.neck.quaternion.copy( _qAdd );

		}

		if ( this.bones.head ) {

			_eAdd.set( skullPitch, skullYaw, 0, 'YXZ' );
			_qAdd.setFromEuler( _eAdd );
			if ( this.additive ) this.bones.head.quaternion.multiply( _qAdd );
			else this.bones.head.quaternion.copy( _qAdd );

		}

		// Drive stylized eyes/pupils directly
		const shiftScale = 0.018;

		if ( this.face && this.face.pupilL && this._pupilBaseL ) {

			this.face.pupilL.position.set(
				this._pupilBaseL.x + Math.sin( eyeYaw ) * shiftScale,
				this._pupilBaseL.y - Math.sin( eyePitch ) * shiftScale,
				this._pupilBaseL.z
			);

		} else if ( this.face && this.face.eyeL ) {

			this.face.eyeL.rotation.set( eyePitch, eyeYaw, 0 );

		}

		if ( this.face && this.face.pupilR && this._pupilBaseR ) {

			this.face.pupilR.position.set(
				this._pupilBaseR.x + Math.sin( eyeYaw ) * shiftScale,
				this._pupilBaseR.y - Math.sin( eyePitch ) * shiftScale,
				this._pupilBaseR.z
			);

		} else if ( this.face && this.face.eyeR ) {

			this.face.eyeR.rotation.set( eyePitch, eyeYaw, 0 );

		}

		// Automatic oculomotor blink reflex during large gaze shifts (> blinkThresholdDeg)
		let gazeBlink = 0;

		if ( eyeSample.shiftAngle >= this.blinkThresholdRad && eyeSample.shiftProgress > 0 && eyeSample.shiftProgress < 0.65 ) {

			const u = eyeSample.shiftProgress / 0.65;
			gazeBlink = Math.sin( u * Math.PI );

		}

		if ( gazeBlink > 0.01 && typeof this.rig.setBlink === 'function' ) {

			const curBlink = typeof this.rig.getExpressionState === 'function'
				? ( this.rig.getExpressionState().blink || 0 )
				: 0;
			this.rig.setBlink( Math.max( curBlink, gazeBlink ) );

		}

		if ( this.rig.root ) this.rig.root.updateMatrixWorld( true );

		return {
			headYaw,
			headPitch,
			eyeYaw,
			eyePitch,
			saccadeYaw: saccade.yaw,
			saccadePitch: saccade.pitch,
			gazeBlink
		};

	}

}

export { ExpressiveGazeRig };
export default ExpressiveGazeRig;
