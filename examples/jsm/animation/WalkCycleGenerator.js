import {
	Euler,
	MathUtils,
	Matrix4,
	Quaternion,
	Vector3
} from 'three';

const _UP = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _vPathPos = /*@__PURE__*/ new Vector3();
const _vPathAhead = /*@__PURE__*/ new Vector3();
const _vPathDir = /*@__PURE__*/ new Vector3();
const _vWorldPos = /*@__PURE__*/ new Vector3();
const _vTmpPos = /*@__PURE__*/ new Vector3();
const _vTmpScale = /*@__PURE__*/ new Vector3();
const _vHipA = /*@__PURE__*/ new Vector3();
const _vHipB = /*@__PURE__*/ new Vector3();

const _eScratch = /*@__PURE__*/ new Euler( 0, 0, 0, 'YXZ' );
const _qRoot = /*@__PURE__*/ new Quaternion();
const _qPitch = /*@__PURE__*/ new Quaternion();
const _qWorldFoot = /*@__PURE__*/ new Quaternion();
const _qShinWorld = /*@__PURE__*/ new Quaternion();
const _qShinInv = /*@__PURE__*/ new Quaternion();
const _mParentInv = /*@__PURE__*/ new Matrix4();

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
 * Frozen procedural locomotion and acting gait preset definitions.
 *
 * @constant
 * @type {Readonly<Object>}
 */
const GAIT_PRESETS = _deepFreeze( {
	WALK_CASUAL: {
		id: 'WALK_CASUAL',
		speed: 1.35,
		idleRateHz: 0.45,
		strideLegRatio: 1.38,
		stanceFraction: 0.58,
		stepHeight: 0.14,
		hipBob: 0.042,
		crouch: 0.058,
		hipSway: 0.32,
		pelvisTwist: 0.12,
		hipDrop: 0.045,
		chestCounterTwist: 0.16,
		forwardLean: 0.05,
		armSwing: 0.48,
		armBendLift: 0.06,
		armArcLift: 0.10,
		armOutward: 0.04,
		footPitchMax: 0.24,
		headStabilize: 0.72,
		isIdle: false
	},
	WALK_CONFIDENT: {
		id: 'WALK_CONFIDENT',
		speed: 1.55,
		idleRateHz: 0.45,
		strideLegRatio: 1.56,
		stanceFraction: 0.55,
		stepHeight: 0.17,
		hipBob: 0.052,
		crouch: 0.048,
		hipSway: 0.40,
		pelvisTwist: 0.18,
		hipDrop: 0.065,
		chestCounterTwist: 0.24,
		forwardLean: 0.02,
		armSwing: 0.64,
		armBendLift: 0.08,
		armArcLift: 0.14,
		armOutward: 0.06,
		footPitchMax: 0.28,
		headStabilize: 0.80,
		isIdle: false
	},
	RUN_ENERGETIC: {
		id: 'RUN_ENERGETIC',
		speed: 3.15,
		idleRateHz: 0.45,
		strideLegRatio: 2.15,
		stanceFraction: 0.38,
		stepHeight: 0.32,
		hipBob: 0.095,
		crouch: 0.115,
		hipSway: 0.22,
		pelvisTwist: 0.22,
		hipDrop: 0.055,
		chestCounterTwist: 0.30,
		forwardLean: 0.22,
		armSwing: 0.88,
		armBendLift: 0.36,
		armArcLift: 0.22,
		armOutward: 0.05,
		footPitchMax: 0.40,
		headStabilize: 0.65,
		isIdle: false
	},
	SNEAK: {
		id: 'SNEAK',
		speed: 0.72,
		idleRateHz: 0.45,
		strideLegRatio: 0.96,
		stanceFraction: 0.66,
		stepHeight: 0.20,
		hipBob: 0.022,
		crouch: 0.24,
		hipSway: 0.45,
		pelvisTwist: 0.14,
		hipDrop: 0.03,
		chestCounterTwist: 0.14,
		forwardLean: 0.28,
		armSwing: 0.24,
		armBendLift: 0.28,
		armArcLift: 0.06,
		armOutward: 0.12,
		footPitchMax: 0.32,
		headStabilize: 0.85,
		isIdle: false
	},
	IDLE_TALK: {
		id: 'IDLE_TALK',
		speed: 0,
		idleRateHz: 0.42,
		strideLegRatio: 1.0,
		stanceFraction: 1.0,
		stepHeight: 0,
		hipBob: 0.012,
		crouch: 0.025,
		hipSway: 0.28,
		pelvisTwist: 0.04,
		hipDrop: 0.02,
		chestCounterTwist: 0.08,
		forwardLean: 0.02,
		armSwing: 0.22,
		armBendLift: 0.34,
		armArcLift: 0.12,
		armOutward: 0.09,
		footPitchMax: 0,
		headStabilize: 0.50,
		isIdle: true
	}
} );

function _setTargetInRootSpace( target, root, x, y, z ) {

	if ( ! target ) return;

	if ( target.parent === root ) {

		target.position.set( x, y, z );

	} else {

		_vWorldPos.set( x, y, z ).applyMatrix4( root.matrixWorld );

		if ( target.parent ) {

			target.parent.updateWorldMatrix( true, false );
			_mParentInv.copy( target.parent.matrixWorld ).invert();
			target.position.copy( _vWorldPos ).applyMatrix4( _mParentInv );

		} else {

			target.position.copy( _vWorldPos );

		}

	}

}

function _alignFootWorldOrientation( footBone, rootQuat, pitchRad ) {

	if ( ! footBone ) return;

	_eScratch.set( pitchRad, 0, 0, 'YXZ' );
	_qPitch.setFromEuler( _eScratch );
	_qWorldFoot.copy( rootQuat ).multiply( _qPitch );

	if ( footBone.parent ) {

		footBone.parent.matrixWorld.decompose( _vTmpPos, _qShinWorld, _vTmpScale );
		_qShinInv.copy( _qShinWorld ).invert();
		footBone.quaternion.copy( _qShinInv ).multiply( _qWorldFoot ).normalize();

	} else {

		footBone.quaternion.copy( _qWorldFoot ).normalize();

	}

}

/**
 * Pure-time deterministic procedural locomotion and acting generator for
 * {@link buildStylizedCharacter} rigs (or compatible humanoid IK rigs).
 *
 * Holds zero accumulated playback state so random-access timeline seeking,
 * sub-frame motion blur sampling, and parallel chunk rendering produce
 * bit-for-bit identical character poses.
 *
 * @three_import import { WalkCycleGenerator, GAIT_PRESETS } from 'three/addons/animation/WalkCycleGenerator.js';
 */
class WalkCycleGenerator {

	/**
	 * Constructs a new deterministic walk cycle generator.
	 *
	 * @param {Object} characterRig - Character rig handle returned by `buildStylizedCharacter()`.
	 * @param {Object} [options={}] - Locomotion configuration.
	 * @param {(string|Object)} [options.gait='WALK_CASUAL'] - Preset name from {@link GAIT_PRESETS} or custom gait object.
	 * @param {number} [options.speed] - Linear walking speed in meters/second (defaults to the gait preset's speed, `1.35` for `WALK_CASUAL`).
	 * @param {?Object} [options.path=null] - Optional `THREE.Curve` (e.g. `CatmullRomCurve3`) for arc-length path following.
	 * @param {number} [options.pathDuration=6.0] - Seconds required to traverse `path` once.
	 * @param {boolean} [options.loop=true] - Whether to wrap `path` traversal cleanly when `timeSeconds` exceeds `pathDuration`.
	 * @param {number} [options.floorY=0] - World floor elevation in meters (`foot.y >= floorY` invariant).
	 * @param {number} [options.lookAhead=0.35] - Look-ahead arc distance in meters for smooth heading alignment along `path`.
	 * @param {boolean} [options.inPlace=false] - When `true`, cycles the gait in place without translating `root`.
	 */
	constructor( characterRig, options = {} ) {

		/**
		 * Target character rig handle.
		 *
		 * @type {Object}
		 */
		this.rig = characterRig;

		/**
		 * Active gait configuration object.
		 *
		 * @type {Object}
		 */
		this.gait = { ...GAIT_PRESETS.WALK_CASUAL };

		/**
		 * Linear locomotion speed in meters/second (used when `path === null` or `inPlace === true`).
		 *
		 * @type {number}
		 * @default 1.35
		 */
		this.speed = 1.35;

		/**
		 * Optional world-space `Curve` path to follow.
		 *
		 * @type {?Object}
		 * @default null
		 */
		this.path = null;

		/**
		 * Duration in seconds to traverse the full `path`.
		 *
		 * @type {number}
		 * @default 6.0
		 */
		this.pathDuration = options.pathDuration ?? 6.0;

		/**
		 * Whether path traversal loops seamlessly.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.loop = options.loop ?? true;

		/**
		 * World floor Y elevation in meters.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.floorY = options.floorY ?? 0;

		/**
		 * Look-ahead arc distance along `path` in meters for smooth yaw alignment.
		 *
		 * @type {number}
		 * @default 0.35
		 */
		this.lookAhead = options.lookAhead ?? 0.35;

		/**
		 * Whether to cycle the gait in place without translating `root`.
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.inPlace = options.inPlace ?? false;

		this._pathLength = 0;
		this._hasCustomSpeed = options.speed !== undefined;

		// Capture deterministic bind metrics and origin transforms once (zero per-frame allocations)
		const root = characterRig.root;
		const bones = characterRig.bones || {};
		const targets = characterRig.targets || {};
		const poles = characterRig.poles || {};

		root.updateWorldMatrix( true, true );

		this._originPosition = root.position.clone();
		this._originQuaternion = root.quaternion.clone();
		this._originForward = new Vector3( 0, 0, 1 ).applyQuaternion( this._originQuaternion ).normalize();

		this._height = characterRig.height || 1.72;
		this._scale = this._height / 1.72;

		const hipsBindPos = characterRig.bindHipsPosition
			? characterRig.bindHipsPosition.clone()
			: ( bones.hips ? bones.hips.position.clone() : new Vector3( 0, 0.49 * this._height, 0 ) );
		this._bindHipsPos = hipsBindPos;

		this._footHeight = typeof characterRig.footHeight === 'number'
			? characterRig.footHeight
			: ( targets.footL ? Math.max( 0.01, targets.footL.position.y ) : 0.055 * this._height );

		this._hipHalfWidth = bones.thighL ? Math.abs( bones.thighL.position.x ) : 0.068 * this._height;

		// Measure exact bone lengths from bind hierarchy
		let legLength = 0.435 * this._height;

		if ( bones.thighL && bones.shinL && bones.footL ) {

			_vHipA.setFromMatrixPosition( bones.thighL.matrixWorld );
			_vHipB.setFromMatrixPosition( bones.shinL.matrixWorld );
			const len1 = _vHipA.distanceTo( _vHipB );
			_vHipA.setFromMatrixPosition( bones.footL.matrixWorld );
			const len2 = _vHipB.distanceTo( _vHipA );

			if ( len1 + len2 > 1e-4 ) legLength = len1 + len2;

		}

		this._legLength = legLength;

		let armLength = 0.30 * this._height;

		if ( bones.upperArmL && bones.forearmL && bones.handL ) {

			_vHipA.setFromMatrixPosition( bones.upperArmL.matrixWorld );
			_vHipB.setFromMatrixPosition( bones.forearmL.matrixWorld );
			const len1 = _vHipA.distanceTo( _vHipB );
			_vHipA.setFromMatrixPosition( bones.handL.matrixWorld );
			const len2 = _vHipB.distanceTo( _vHipA );

			if ( len1 + len2 > 1e-4 ) armLength = len1 + len2;

		}

		this._armLength = armLength;

		this._bindHandL = targets.handL ? targets.handL.position.clone() : new Vector3( 0.14 * this._height, 0.50 * this._height, 0 );
		this._bindHandR = targets.handR ? targets.handR.position.clone() : new Vector3( - 0.14 * this._height, 0.50 * this._height, 0 );
		this._bindElbowL = poles.elbowL ? poles.elbowL.position.clone() : new Vector3( 0.22 * this._height, 0.64 * this._height, - 0.35 * this._height );
		this._bindElbowR = poles.elbowR ? poles.elbowR.position.clone() : new Vector3( - 0.22 * this._height, 0.64 * this._height, - 0.35 * this._height );
		this._bindKneeL = poles.kneeL ? poles.kneeL.position.clone() : new Vector3( this._hipHalfWidth, 0.28 * this._height, 0.45 * this._height );
		this._bindKneeR = poles.kneeR ? poles.kneeR.position.clone() : new Vector3( - this._hipHalfWidth, 0.28 * this._height, 0.45 * this._height );

		// Snapshot bind bone quaternions so IK solves are 100% independent of previous frame twist
		const resetKeys = [
			'hips', 'spine', 'chest', 'neck', 'head',
			'shoulderL', 'upperArmL', 'forearmL', 'handL',
			'shoulderR', 'upperArmR', 'forearmR', 'handR',
			'thighL', 'shinL', 'footL',
			'thighR', 'shinR', 'footR'
		];
		this._bindBoneQuats = [];

		for ( let i = 0; i < resetKeys.length; i ++ ) {

			const b = bones[ resetKeys[ i ] ];

			if ( b ) {

				this._bindBoneQuats.push( { bone: b, quat: b.quaternion.clone() } );

			}

		}

		// Reusable per-foot evaluation result container (zero heap allocations in evaluate())
		this._footEval = { y: 0, z: 0, pitch: 0, isStance: true };

		this.setGait( options.gait ?? 'WALK_CASUAL' );

		if ( this._hasCustomSpeed ) {

			this.speed = options.speed;

		}

		if ( options.path ) {

			this.setPath( options.path, {
				pathDuration: this.pathDuration,
				loop: this.loop,
				lookAhead: this.lookAhead,
				floorY: this.floorY,
				inPlace: this.inPlace
			} );

		}

	}

	/**
	 * Configures the active gait preset with optional numeric overrides.
	 *
	 * @param {(string|Object)} presetName - Preset key from {@link GAIT_PRESETS} or custom gait parameter object.
	 * @param {Object} [overrides={}] - Optional per-parameter overrides.
	 * @return {WalkCycleGenerator} A reference to this instance.
	 */
	setGait( presetName, overrides = {} ) {

		let base = GAIT_PRESETS.WALK_CASUAL;

		if ( typeof presetName === 'string' && GAIT_PRESETS[ presetName ] ) {

			base = GAIT_PRESETS[ presetName ];

		} else if ( presetName && typeof presetName === 'object' ) {

			base = { ...GAIT_PRESETS.WALK_CASUAL, ...presetName };

		}

		this.gait = { ...base, ...( overrides || {} ) };

		if ( overrides && typeof overrides.speed === 'number' ) {

			this.speed = overrides.speed;
			this._hasCustomSpeed = true;

		} else if ( typeof presetName === 'object' && presetName !== null && typeof presetName.speed === 'number' ) {

			this.speed = presetName.speed;

		} else if ( ! this._hasCustomSpeed || typeof presetName === 'string' ) {

			this.speed = this.gait.speed;
			this._hasCustomSpeed = false;

		}

		return this;

	}

	/**
	 * Attaches, replaces, or clears (`null`) the world-space `Curve` path followed during evaluation.
	 *
	 * @param {?Object} curve - A `THREE.Curve` (e.g. `CatmullRomCurve3`) or `null` to walk straight.
	 * @param {Object} [options={}] - Optional path overrides `{ pathDuration, loop, lookAhead, floorY, inPlace }`.
	 * @return {WalkCycleGenerator} A reference to this instance.
	 */
	setPath( curve, options = {} ) {

		this.path = curve || null;
		this._pathLength = ( this.path && typeof this.path.getLength === 'function' )
			? Math.max( 0, this.path.getLength() )
			: 0;

		if ( options ) {

			if ( typeof options.pathDuration === 'number' ) this.pathDuration = options.pathDuration;
			if ( typeof options.loop === 'boolean' ) this.loop = options.loop;
			if ( typeof options.lookAhead === 'number' ) this.lookAhead = options.lookAhead;
			if ( typeof options.floorY === 'number' ) this.floorY = options.floorY;
			if ( typeof options.inPlace === 'boolean' ) this.inPlace = options.inPlace;

		}

		return this;

	}

	_evaluateFootCycle( phase, strideLength, stanceFraction, stepHeight, footPitchMax, out ) {

		const sf = MathUtils.clamp( stanceFraction, 0.15, 0.99 );
		const halfSweep = 0.5 * strideLength * sf;

		if ( phase < sf ) {

			// Grounded stance phase: linear backward sweep in local space cancels root forward velocity (zero foot sliding)
			const uStance = phase / sf;
			out.z = MathUtils.lerp( halfSweep, - halfSweep, uStance );
			out.y = this._footHeight;
			out.pitch = 0;
			out.isStance = true;

		} else {

			// Swing phase: smooth cosine forward return + strict >= 0 parabolic ground clearance arc
			const uSwing = ( phase - sf ) / Math.max( 1e-4, 1 - sf );
			const ease = 0.5 - 0.5 * Math.cos( Math.PI * uSwing );
			const lift = 4 * uSwing * ( 1 - uSwing );
			out.z = MathUtils.lerp( - halfSweep, halfSweep, ease );
			out.y = this._footHeight + lift * stepHeight;

			// Subtle toe-off followed by heel-strike anticipation
			out.pitch = Math.sin( uSwing * Math.PI * 2 ) * footPitchMax * 0.5;
			out.isStance = false;

		}

		return out;

	}

	/**
	 * Purely evaluates the procedural walk/run/sneak/idle pose strictly at `timeSeconds`.
	 * Performs zero heap allocations and guarantees bit-for-bit identical output under any seek order.
	 *
	 * @param {number} timeSeconds - Timeline time in seconds.
	 * @return {WalkCycleGenerator} A reference to this instance.
	 */
	evaluate( timeSeconds ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const rig = this.rig;
		const root = rig.root;
		const bones = rig.bones;
		const targets = rig.targets;
		const poles = rig.poles;
		const g = this.gait;

		// 1. Reset core bone rotations to canonical bind pose so IK solve is 100% order-independent
		const bindQuats = this._bindBoneQuats;

		for ( let i = 0, n = bindQuats.length; i < n; i ++ ) {

			bindQuats[ i ].bone.quaternion.copy( bindQuats[ i ].quat );

		}

		// 2. Deterministic root placement & arc-length distance traveled
		const legLen = this._legLength;
		const armLen = this._armLength;
		const scale = this._scale;
		const maxReach = legLen * 0.985;
		const rawStride = Math.max( 0.15, g.strideLegRatio * legLen );
		const stanceFrac = MathUtils.clamp( g.stanceFraction, 0.2, 1.0 );
		// Keep stance sweep safely within leg reach while locking cycle count strictly to actual strideLength
		const maxSafeStride = ( 2 * legLen * 0.78 ) / Math.max( 0.2, stanceFrac );
		const strideLength = Math.min( rawStride, maxSafeStride );

		let totalDist = 0;
		let moving = ! g.isIdle;

		if ( this.path && this._pathLength > 1e-5 && ! this.inPlace ) {

			const dur = Math.max( 1e-4, this.pathDuration );
			let u;

			if ( this.loop ) {

				u = ( ( ( t / dur ) % 1 ) + 1 ) % 1;
				totalDist = ( t / dur ) * this._pathLength;

			} else {

				u = MathUtils.clamp( t / dur, 0, 1 );
				totalDist = u * this._pathLength;

			}

			this.path.getPointAt( u, _vPathPos );
			const groundY = Math.max( this.floorY, _vPathPos.y );
			root.position.set( _vPathPos.x, groundY, _vPathPos.z );

			// Smooth heading alignment via lookAhead along curve
			const du = MathUtils.clamp( this.lookAhead / this._pathLength, 0.002, 0.25 );

			if ( this.loop ) {

				const uAhead = ( u + du ) % 1;
				this.path.getPointAt( uAhead, _vPathAhead );
				_vPathDir.subVectors( _vPathAhead, _vPathPos );

			} else if ( u + du <= 1 ) {

				this.path.getPointAt( u + du, _vPathAhead );
				_vPathDir.subVectors( _vPathAhead, _vPathPos );

			} else {

				const uBack = Math.max( 0, u - du );
				this.path.getPointAt( uBack, _vPathAhead );
				_vPathDir.subVectors( _vPathPos, _vPathAhead );

			}

			const planarLenSq = _vPathDir.x * _vPathDir.x + _vPathDir.z * _vPathDir.z;

			if ( planarLenSq > 1e-10 ) {

				const yaw = Math.atan2( _vPathDir.x, _vPathDir.z );
				root.quaternion.setFromAxisAngle( _UP, yaw );

			} else {

				this.path.getTangentAt( u, _vPathDir );

				if ( _vPathDir.x * _vPathDir.x + _vPathDir.z * _vPathDir.z > 1e-10 ) {

					root.quaternion.setFromAxisAngle( _UP, Math.atan2( _vPathDir.x, _vPathDir.z ) );

				} else {

					root.quaternion.copy( this._originQuaternion );

				}

			}

		} else {

			const speed = g.isIdle ? 0 : this.speed;
			totalDist = t * speed;

			if ( ! this.inPlace && ! g.isIdle ) {

				root.position.set(
					this._originPosition.x + this._originForward.x * totalDist,
					this.floorY,
					this._originPosition.z + this._originForward.z * totalDist
				);

			} else {

				root.position.set( this._originPosition.x, this.floorY, this._originPosition.z );

			}

			root.quaternion.copy( this._originQuaternion );

			if ( Math.abs( speed ) < 1e-5 ) moving = false;

		}

		root.updateWorldMatrix( true, false );
		root.matrixWorld.decompose( _vTmpPos, _qRoot, _vTmpScale );

		// 3. Stride / acting phase locked strictly to arc-length distance (zero foot sliding)
		let phase;

		if ( g.isIdle || ! moving ) {

			const rate = g.idleRateHz || 0.42;
			phase = ( ( ( t * rate ) % 1 ) + 1 ) % 1;

		} else {

			const cycles = totalDist / strideLength;
			phase = ( ( cycles % 1 ) + 1 ) % 1;

		}

		const theta = phase * Math.PI * 2;
		const footEval = this._footEval;

		// 4. Evaluate Left & Right foot trajectories (y >= footHeight => world y >= floorY + footHeight >= floorY)
		let footLY, footLZ, footLPitch, stanceL;
		let footRY, footRZ, footRPitch, stanceR;

		if ( g.isIdle || ! moving ) {

			footLY = this._footHeight;
			footLZ = 0.02 * legLen;
			footLPitch = 0;
			stanceL = true;

			footRY = this._footHeight;
			footRZ = - 0.02 * legLen;
			footRPitch = 0;
			stanceR = true;

		} else {

			const stepHeight = g.stepHeight * legLen;

			this._evaluateFootCycle( phase, strideLength, stanceFrac, stepHeight, g.footPitchMax, footEval );
			footLY = footEval.y;
			footLZ = footEval.z;
			footLPitch = footEval.pitch;
			stanceL = footEval.isStance;

			const phaseR = ( phase + 0.5 ) % 1;
			this._evaluateFootCycle( phaseR, strideLength, stanceFrac, stepHeight, g.footPitchMax, footEval );
			footRY = footEval.y;
			footRZ = footEval.z;
			footRPitch = footEval.pitch;
			stanceR = footEval.isStance;

		}

		const stanceWidth = this._hipHalfWidth * ( g.isIdle ? 1.12 : 1.04 );

		// 5. Hip bob (2x stride frequency), lateral weight shift (1x), pelvis twist & drop
		const motionScale = ( g.isIdle || moving ) ? 1 : 0;
		const hipBobY = - Math.cos( 2 * theta ) * g.hipBob * legLen * motionScale;
		const hipSwayX = Math.sin( theta ) * g.hipSway * this._hipHalfWidth * motionScale;
		let hipsY = this._bindHipsPos.y - g.crouch * legLen + hipBobY;

		// Guarantee planted stance feet remain reachable without hyper-extending or lifting off the ground
		if ( stanceL || stanceR ) {

			let maxVerticalForStance = this._bindHipsPos.y;

			if ( stanceL ) {

				const dx = stanceWidth - ( this._hipHalfWidth + hipSwayX );
				const horizSq = dx * dx + footLZ * footLZ;
				const reachY = this._footHeight + Math.sqrt( Math.max( 0.0025, maxReach * maxReach - horizSq ) );
				if ( reachY < maxVerticalForStance ) maxVerticalForStance = reachY;

			}

			if ( stanceR ) {

				const dx = - stanceWidth - ( - this._hipHalfWidth + hipSwayX );
				const horizSq = dx * dx + footRZ * footRZ;
				const reachY = this._footHeight + Math.sqrt( Math.max( 0.0025, maxReach * maxReach - horizSq ) );
				if ( reachY < maxVerticalForStance ) maxVerticalForStance = reachY;

			}

			if ( hipsY > maxVerticalForStance ) hipsY = maxVerticalForStance;

		}

		hipsY = Math.max( this._footHeight + 0.25 * legLen, hipsY );

		const pelvisYaw = - Math.cos( theta ) * g.pelvisTwist * motionScale;
		const pelvisRoll = Math.sin( theta ) * g.hipDrop * motionScale;
		const pelvisPitch = g.forwardLean * 0.25;

		if ( bones.hips ) {

			bones.hips.position.set( this._bindHipsPos.x + hipSwayX, hipsY, this._bindHipsPos.z );
			_eScratch.set( pelvisPitch, pelvisYaw, pelvisRoll, 'YXZ' );
			bones.hips.quaternion.setFromEuler( _eScratch );

		}

		// 6. Spine & chest counter-rotation + forward locomotion lean
		const chestCounterYaw = Math.cos( theta ) * g.chestCounterTwist * motionScale;
		const chestRoll = - pelvisRoll * 0.65;
		const spineLean = g.forwardLean * 0.75;

		if ( bones.spine ) {

			_eScratch.set( spineLean * 0.45, chestCounterYaw * 0.40, chestRoll * 0.45, 'YXZ' );
			bones.spine.quaternion.setFromEuler( _eScratch );

		}

		if ( bones.chest ) {

			const breathPitch = g.isIdle ? Math.sin( theta ) * 0.025 : 0;
			_eScratch.set( spineLean * 0.55 + breathPitch, chestCounterYaw * 0.60, chestRoll * 0.55, 'YXZ' );
			bones.chest.quaternion.setFromEuler( _eScratch );

		}

		// 7. Subtle head & neck counter-stabilization (keeps gaze steady along path)
		const totalTorsoYaw = pelvisYaw + chestCounterYaw;
		const totalTorsoRoll = pelvisRoll + chestRoll;
		const totalTorsoPitch = pelvisPitch + spineLean;
		const stab = g.headStabilize;

		if ( bones.neck ) {

			_eScratch.set(
				- totalTorsoPitch * stab * 0.45,
				- totalTorsoYaw * stab * 0.45,
				- totalTorsoRoll * stab * 0.45,
				'YXZ'
			);
			bones.neck.quaternion.setFromEuler( _eScratch );

		}

		if ( bones.head ) {

			const talkNod = g.isIdle ? Math.sin( theta * 2 ) * 0.045 : 0;
			const talkTurn = g.isIdle ? Math.sin( theta ) * 0.08 : 0;
			_eScratch.set(
				- totalTorsoPitch * stab * 0.55 + talkNod,
				- totalTorsoYaw * stab * 0.55 + talkTurn,
				- totalTorsoRoll * stab * 0.55,
				'YXZ'
			);
			bones.head.quaternion.setFromEuler( _eScratch );

		}

		// 8. Place foot IK targets & knee poles (strictly grounded >= floorY + footHeight)
		const hipsDeltaY = hipsY - this._bindHipsPos.y;
		_setTargetInRootSpace( targets.footL, root, stanceWidth, footLY, footLZ );
		_setTargetInRootSpace( targets.footR, root, - stanceWidth, footRY, footRZ );
		_setTargetInRootSpace( poles.kneeL, root, this._bindKneeL.x, this._bindKneeL.y + hipsDeltaY * 0.5, this._bindKneeL.z + footLZ * 0.4 );
		_setTargetInRootSpace( poles.kneeR, root, this._bindKneeR.x, this._bindKneeR.y + hipsDeltaY * 0.5, this._bindKneeR.z + footRZ * 0.4 );

		// 9. Opposite arm swing (or rhythmic presenter gestures in IDLE_TALK) via hand IK targets
		let handLX, handLY, handLZ;
		let handRX, handRY, handRZ;

		if ( g.isIdle ) {

			const gestL = Math.sin( theta );
			const gestR = Math.sin( theta + 1.15 );
			handLX = this._bindHandL.x + g.armOutward * scale + Math.cos( theta ) * 0.04 * scale;
			handLY = this._bindHandL.y + hipsDeltaY + g.armBendLift * armLen + gestL * g.armArcLift * armLen;
			handLZ = this._bindHandL.z + 0.34 * armLen + gestL * g.armSwing * armLen * 0.4;

			handRX = this._bindHandR.x - g.armOutward * scale - Math.cos( theta + 0.8 ) * 0.05 * scale;
			handRY = this._bindHandR.y + hipsDeltaY + ( g.armBendLift + 0.08 ) * armLen + gestR * g.armArcLift * armLen;
			handRZ = this._bindHandR.z + 0.38 * armLen + gestR * g.armSwing * armLen * 0.45;

		} else {

			// Left arm swings opposite to left leg (back when left leg strikes forward)
			const swingL = - Math.cos( theta ) * motionScale;
			const swingR = Math.cos( theta ) * motionScale;

			handLX = this._bindHandL.x + hipSwayX * 0.6 + g.armOutward * scale;
			handLY = this._bindHandL.y + hipsDeltaY + g.armBendLift * armLen + Math.abs( swingL ) * g.armArcLift * armLen;
			handLZ = this._bindHandL.z + swingL * g.armSwing * armLen + g.forwardLean * 0.25 * armLen;

			handRX = this._bindHandR.x + hipSwayX * 0.6 - g.armOutward * scale;
			handRY = this._bindHandR.y + hipsDeltaY + g.armBendLift * armLen + Math.abs( swingR ) * g.armArcLift * armLen;
			handRZ = this._bindHandR.z + swingR * g.armSwing * armLen + g.forwardLean * 0.25 * armLen;

		}

		_setTargetInRootSpace( targets.handL, root, handLX, handLY, handLZ );
		_setTargetInRootSpace( targets.handR, root, handRX, handRY, handRZ );
		_setTargetInRootSpace( poles.elbowL, root, this._bindElbowL.x + hipSwayX * 0.5, this._bindElbowL.y + hipsDeltaY, this._bindElbowL.z );
		_setTargetInRootSpace( poles.elbowR, root, this._bindElbowR.x + hipSwayX * 0.5, this._bindElbowR.y + hipsDeltaY, this._bindElbowR.z );

		// 10. Solve 4-limb IK cleanly and level feet onto floor / heel-toe pitch
		rig.updateIK();

		if ( bones.footL && bones.footR ) {

			_alignFootWorldOrientation( bones.footL, _qRoot, footLPitch );
			_alignFootWorldOrientation( bones.footR, _qRoot, footRPitch );
			root.updateMatrixWorld( true );

		}

		// Sync FootLockConstraint state for downstream inspection if present
		if ( rig.footLocks ) {

			if ( rig.footLocks.left ) {

				rig.footLocks.left.floorY = this.floorY;
				rig.footLocks.left.isGrounded = stanceL;

			}

			if ( rig.footLocks.right ) {

				rig.footLocks.right.floorY = this.floorY;
				rig.footLocks.right.isGrounded = stanceR;

			}

		}

		return this;

	}

}

export {
	GAIT_PRESETS,
	WalkCycleGenerator
};
