/**
 * Pure-time deterministic 4-wheel cinema vehicle animation rig.
 *
 * Wraps `buildStylizedCar()` from `StudioPropKit` out of the box (or any custom
 * 4-wheel vehicle group) with physically grounded wheel spin, true Ackermann steering,
 * cornering suspension roll, acceleration/braking pitch, brake-light emissive response,
 * and optional terrain height & slope following — supporting bit-for-bit deterministic
 * random-access timeline scrubbing with zero per-frame scratch allocations.
 *
 * @module VehicleRig
 */

import {
	Euler,
	Group,
	MathUtils,
	Matrix4,
	Quaternion,
	Vector3
} from 'three';

// Module-scoped scratch objects for zero-allocation pure-time evaluation
const _vPos = /*@__PURE__*/ new Vector3();
const _vTan = /*@__PURE__*/ new Vector3();
const _vTanMinus = /*@__PURE__*/ new Vector3();
const _vTanPlus = /*@__PURE__*/ new Vector3();
const _vHub = /*@__PURE__*/ new Vector3();
const _mInv = /*@__PURE__*/ new Matrix4();
const _qScratch = /*@__PURE__*/ new Quaternion();
const _eScratch = /*@__PURE__*/ new Euler( 0, 0, 0, 'YXZ' );

const _WHEEL_IDS = Object.freeze( [ 'FL', 'FR', 'RL', 'RR' ] );

/**
 * Computes signed shortest angular difference `b - a` wrapped to `[-PI, PI]`.
 *
 * @private
 * @param {number} a - Starting angle in radians.
 * @param {number} b - Ending angle in radians.
 * @return {number} Signed angular delta in radians.
 */
function _shortestAngleDelta( a, b ) {

	return Math.atan2( Math.sin( b - a ), Math.cos( b - a ) );

}

/**
 * Normalizes a single object or array of objects into a clean array of truthy `Object3D`s.
 *
 * @private
 * @param {Object3D|Array<Object3D>|undefined|null} value - Input specification.
 * @return {Array<Object3D>} Normalized list of objects.
 */
function _toObjectList( value ) {

	if ( ! value ) return [];

	if ( Array.isArray( value ) ) {

		const out = [];

		for ( let i = 0; i < value.length; i ++ ) {

			if ( value[ i ] ) out.push( value[ i ] );

		}

		return out;

	}

	return [ value ];

}

/**
 * Pure-time deterministic 4-wheel stylized cinema vehicle rig.
 *
 * Automatically discovers `buildStylizedCar()` tire/rim/hub/taillight meshes, reparents
 * wheels into centered steer & spin pivots and chassis meshes into an axle-height
 * suspension pivot so the four tires remain strictly planted on the road while the body
 * pitches and rolls dynamically.
 *
 * @three_import import { VehicleRig } from 'three/addons/animation/VehicleRig.js';
 */
class VehicleRig {

	/**
	 * Constructs a deterministic 4-wheel vehicle animation rig around `vehicleGroup`.
	 *
	 * @param {Object3D} vehicleGroup - Root vehicle group (e.g. from `buildStylizedCar()`).
	 * @param {Object} [options={}] - Rig and path configuration.
	 * @param {?Curve} [options.curve=null] - Optional 3D curve (`CatmullRomCurve3` or any `Curve`); defaults to a straight `+Z` path when omitted.
	 * @param {number} [options.duration=8] - Curve traversal duration in seconds when neither `speed` nor `distanceFn` is supplied.
	 * @param {?number} [options.speed=null] - Optional constant linear speed in meters/second.
	 * @param {?Function} [options.distanceFn=null] - Optional pure function `( timeSeconds ) => distanceMeters` for custom acceleration/braking profiles.
	 * @param {boolean} [options.loop=true] - Whether traversal wraps continuously around `curve`.
	 * @param {number} [options.wheelRadius=0.34] - Tire outer radius in meters used for `wheelSpinAngle = distance / wheelRadius`.
	 * @param {number} [options.wheelbase=2.46] - Longitudinal axle-to-axle wheelbase in meters.
	 * @param {number} [options.trackWidth=1.68] - Lateral center-to-center wheel track width in meters.
	 * @param {number} [options.maxSteerAngle=0.58] - Maximum absolute front steering angle in radians.
	 * @param {number} [options.rollStiffness=0.045] - Cornering suspension roll sensitivity (radians per m/s^2 lateral acceleration).
	 * @param {number} [options.pitchStiffness=0.032] - Longitudinal acceleration/braking pitch sensitivity (radians per m/s^2).
	 * @param {number} [options.bankingAngle=0] - Additional road banking angle in radians around the vehicle's longitudinal axis.
	 * @param {?Function} [options.groundHeightFn=null] - Optional terrain elevation function `( x, z ) => y`.
	 * @param {number} [options.baseTaillightIntensity=3.1] - Resting taillight `emissiveIntensity`.
	 * @param {number} [options.brakeTaillightIntensity=7.5] - Elevated taillight `emissiveIntensity` when decelerating (`acceleration < -0.5`).
	 * @param {?Object} [options.wheels=null] - Optional explicit wheel mesh map `{ FL, FR, RL, RR }` (each an `Object3D` or `Array<Object3D>`).
	 * @param {Object3D|Array<Object3D>|null} [options.chassis=null] - Optional explicit chassis mesh(es) to place inside `chassisPivot`.
	 * @param {Object3D|Array<Object3D>|null} [options.taillights=null] - Optional explicit taillight mesh(es) for brake-light glow.
	 */
	constructor( vehicleGroup, options = {} ) {

		if ( ! vehicleGroup || ! vehicleGroup.isObject3D ) {

			throw new Error( 'VehicleRig: Expected a valid Three.js Object3D/Group as vehicleGroup.' );

		}

		/**
		 * Root vehicle `Object3D` / `Group` controlled by this rig.
		 *
		 * @type {Object3D}
		 */
		this.vehicleGroup = vehicleGroup;

		/**
		 * Optional path curve (`CatmullRomCurve3` or compatible `Curve`).
		 *
		 * @type {?Curve}
		 * @default null
		 */
		this.curve = options.curve || null;

		/**
		 * Cached total arc length of `curve` in meters (`0` when using default straight path).
		 *
		 * @type {number}
		 */
		this.pathLength = this.curve ? this.curve.getLength() : 0;

		/**
		 * Traversal duration in seconds when advancing along `curve` without `speed` or `distanceFn`.
		 *
		 * @type {number}
		 * @default 8
		 */
		this.duration = options.duration !== undefined && options.duration > 0 ? options.duration : 8;

		/**
		 * Optional constant linear speed in meters/second.
		 *
		 * @type {?number}
		 * @default null
		 */
		this.speed = ( typeof options.speed === 'number' && Number.isFinite( options.speed ) ) ? options.speed : null;

		/**
		 * Optional pure signed arc-length function `( timeSeconds ) => distanceMeters`.
		 *
		 * @type {?Function}
		 * @default null
		 */
		this.distanceFn = typeof options.distanceFn === 'function' ? options.distanceFn : null;

		/**
		 * Whether curve traversal loops seamlessly.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.loop = options.loop !== undefined ? Boolean( options.loop ) : true;

		/**
		 * Tire outer radius in meters.
		 *
		 * @type {number}
		 * @default 0.34
		 */
		this.wheelRadius = options.wheelRadius !== undefined && options.wheelRadius > 0 ? options.wheelRadius : 0.34;

		/**
		 * Longitudinal wheelbase in meters.
		 *
		 * @type {number}
		 * @default 2.46
		 */
		this.wheelbase = options.wheelbase !== undefined && options.wheelbase > 0 ? options.wheelbase : 2.46;

		/**
		 * Lateral wheel track width in meters.
		 *
		 * @type {number}
		 * @default 1.68
		 */
		this.trackWidth = options.trackWidth !== undefined && options.trackWidth > 0 ? options.trackWidth : 1.68;

		/**
		 * Maximum front-wheel steering angle in radians.
		 *
		 * @type {number}
		 * @default 0.58
		 */
		this.maxSteerAngle = options.maxSteerAngle !== undefined && options.maxSteerAngle >= 0 ? options.maxSteerAngle : 0.58;

		/**
		 * Cornering body roll sensitivity (radians per m/s^2 lateral acceleration).
		 *
		 * @type {number}
		 * @default 0.045
		 */
		this.rollStiffness = options.rollStiffness !== undefined ? options.rollStiffness : 0.045;

		/**
		 * Acceleration/braking body pitch sensitivity (radians per m/s^2 longitudinal acceleration).
		 *
		 * @type {number}
		 * @default 0.032
		 */
		this.pitchStiffness = options.pitchStiffness !== undefined ? options.pitchStiffness : 0.032;

		/**
		 * Road banking angle in radians around local longitudinal axis.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.bankingAngle = options.bankingAngle !== undefined ? options.bankingAngle : 0;

		/**
		 * Optional terrain height callback `( x, z ) => y`.
		 *
		 * @type {?Function}
		 * @default null
		 */
		this.groundHeightFn = typeof options.groundHeightFn === 'function' ? options.groundHeightFn : null;

		/**
		 * Resting taillight emissive intensity.
		 *
		 * @type {number}
		 * @default 3.1
		 */
		this.baseTaillightIntensity = options.baseTaillightIntensity !== undefined ? options.baseTaillightIntensity : 3.1;

		/**
		 * Active braking taillight emissive intensity (`acceleration < -0.5`).
		 *
		 * @type {number}
		 * @default 7.5
		 */
		this.brakeTaillightIntensity = options.brakeTaillightIntensity !== undefined ? options.brakeTaillightIntensity : 7.5;

		/**
		 * Suspension chassis pivot positioned at axle height inside `vehicleGroup`.
		 *
		 * @type {Group}
		 */
		this.chassisPivot = null;

		/**
		 * Front-left steering pivot.
		 *
		 * @type {?Group}
		 */
		this.steerPivotFL = null;

		/**
		 * Front-right steering pivot.
		 *
		 * @type {?Group}
		 */
		this.steerPivotFR = null;

		/**
		 * Front-left rolling wheel pivot.
		 *
		 * @type {?Group}
		 */
		this.spinPivotFL = null;

		/**
		 * Front-right rolling wheel pivot.
		 *
		 * @type {?Group}
		 */
		this.spinPivotFR = null;

		/**
		 * Rear-left rolling wheel pivot.
		 *
		 * @type {?Group}
		 */
		this.spinPivotRL = null;

		/**
		 * Rear-right rolling wheel pivot.
		 *
		 * @type {?Group}
		 */
		this.spinPivotRR = null;

		/**
		 * Discovered or supplied taillight meshes modulated during braking.
		 *
		 * @type {Array<Object3D>}
		 */
		this.taillights = [];

		this._wheelXFL = - this.trackWidth * 0.5;
		this._wheelXFR = this.trackWidth * 0.5;
		this._slopePitch = 0;
		this._slopeRoll = 0;
		this._suspensionPitch = 0;
		this._suspensionRoll = 0;
		this._reparented = [];
		this._ownedPivots = [];
		this._disposed = false;

		this._setupHierarchy( options );

	}

	/**
	 * Auto-discovers wheels, arches, chassis meshes, and taillights, then creates
	 * centered steer, spin, and suspension pivots without shifting initial geometry poses.
	 *
	 * @private
	 * @param {Object} options - Constructor options.
	 */
	_setupHierarchy( options ) {

		const root = this.vehicleGroup;
		root.updateMatrixWorld( true );
		_mInv.copy( root.matrixWorld ).invert();

		const initialChildren = root.children.slice();
		const excludedFromChassis = new Set();
		const wheelHubYs = [];

		// 1. Discover and reparent the four wheels into steer + spin pivots at exact hub centers
		for ( let i = 0; i < _WHEEL_IDS.length; i ++ ) {

			const id = _WHEEL_IDS[ i ];
			const wheelMeshes = [];

			if ( options.wheels && options.wheels[ id ] ) {

				const list = _toObjectList( options.wheels[ id ] );

				for ( let j = 0; j < list.length; j ++ ) {

					wheelMeshes.push( list[ j ] );

				}

			} else {

				const tire = root.getObjectByName( `Car_Tire_${ id }` );
				const rim = root.getObjectByName( `Car_Rim_${ id }` );
				const hub = root.getObjectByName( `Car_HubCap_${ id }` );

				if ( tire ) wheelMeshes.push( tire );
				if ( rim ) wheelMeshes.push( rim );
				if ( hub ) wheelMeshes.push( hub );

			}

			// Keep wheel arches directly on vehicleGroup so they never clip into tires on body roll
			const arch = root.getObjectByName( `Car_WheelArch_${ id }` );
			if ( arch ) excludedFromChassis.add( arch );

			if ( wheelMeshes.length === 0 ) continue;

			// Compute exact wheel hub coordinates in vehicleGroup local space
			const anchor = wheelMeshes[ 0 ];
			_vHub.setFromMatrixPosition( anchor.matrixWorld ).applyMatrix4( _mInv );

			if ( _vHub.lengthSq() <= 1e-10 && anchor.geometry ) {

				if ( ! anchor.geometry.boundingBox ) anchor.geometry.computeBoundingBox();

				if ( anchor.geometry.boundingBox ) {

					anchor.geometry.boundingBox.getCenter( _vHub );

				}

			}

			wheelHubYs.push( _vHub.y );

			if ( id === 'FL' ) this._wheelXFL = _vHub.x;
			if ( id === 'FR' ) this._wheelXFR = _vHub.x;

			const isFront = id === 'FL' || id === 'FR';
			const spinPivot = new Group();
			spinPivot.name = `VehicleRig_SpinPivot_${ id }`;

			if ( isFront ) {

				const steerPivot = new Group();
				steerPivot.name = `VehicleRig_SteerPivot_${ id }`;
				steerPivot.position.copy( _vHub );
				steerPivot.add( spinPivot );
				root.add( steerPivot );
				this._ownedPivots.push( steerPivot );

				if ( id === 'FL' ) {

					this.steerPivotFL = steerPivot;
					this.spinPivotFL = spinPivot;

				} else {

					this.steerPivotFR = steerPivot;
					this.spinPivotFR = spinPivot;

				}

			} else {

				spinPivot.position.copy( _vHub );
				root.add( spinPivot );
				this._ownedPivots.push( spinPivot );

				if ( id === 'RL' ) {

					this.spinPivotRL = spinPivot;

				} else {

					this.spinPivotRR = spinPivot;

				}

			}

			root.updateMatrixWorld( true );

			for ( let j = 0; j < wheelMeshes.length; j ++ ) {

				const mesh = wheelMeshes[ j ];
				excludedFromChassis.add( mesh );
				const origParent = mesh.parent || root;
				spinPivot.attach( mesh );
				this._reparented.push( { object: mesh, originalParent: origParent } );

			}

		}

		// 2. Group chassis meshes into an axle-height suspension pivot
		let axleHeight = this.wheelRadius;

		if ( wheelHubYs.length > 0 ) {

			let sumY = 0;

			for ( let i = 0; i < wheelHubYs.length; i ++ ) {

				sumY += wheelHubYs[ i ];

			}

			axleHeight = sumY / wheelHubYs.length;

		}

		const chassisPivot = new Group();
		chassisPivot.name = 'VehicleRig_ChassisPivot';
		chassisPivot.position.set( 0, axleHeight, 0 );
		root.add( chassisPivot );
		this.chassisPivot = chassisPivot;
		this._ownedPivots.push( chassisPivot );

		root.updateMatrixWorld( true );

		let chassisList;

		if ( options.chassis ) {

			chassisList = _toObjectList( options.chassis );

		} else {

			chassisList = [];

			for ( let i = 0; i < initialChildren.length; i ++ ) {

				const child = initialChildren[ i ];

				if ( excludedFromChassis.has( child ) ) continue;
				if ( typeof child.name === 'string' && child.name.startsWith( 'Car_WheelArch_' ) ) continue;

				chassisList.push( child );

			}

		}

		for ( let i = 0; i < chassisList.length; i ++ ) {

			const obj = chassisList[ i ];
			if ( excludedFromChassis.has( obj ) ) continue;
			const origParent = obj.parent || root;
			chassisPivot.attach( obj );
			this._reparented.push( { object: obj, originalParent: origParent } );

		}

		// 3. Discover or register taillights (after reparenting, traversal finds them inside chassisPivot)
		if ( options.taillights ) {

			this.taillights = _toObjectList( options.taillights );

		} else {

			const tailL = root.getObjectByName( 'Car_Taillight_L' );
			const tailR = root.getObjectByName( 'Car_Taillight_R' );
			if ( tailL ) this.taillights.push( tailL );
			if ( tailR ) this.taillights.push( tailR );

		}

		root.updateMatrixWorld( true );

	}

	/**
	 * Evaluates signed cumulative arc-length distance along the path at `timeSeconds`.
	 *
	 * @private
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @return {number} Signed distance traveled in meters.
	 */
	_getDistance( timeSeconds ) {

		if ( this.distanceFn ) {

			const raw = this.distanceFn( timeSeconds );
			const dist = Number.isFinite( raw ) ? raw : 0;

			if ( ! this.loop && this.curve && this.pathLength > 0 ) {

				return MathUtils.clamp( dist, 0, this.pathLength );

			}

			return dist;

		}

		let rawDist;

		if ( this.speed !== null ) {

			rawDist = this.speed * timeSeconds;

		} else if ( this.curve && this.pathLength > 0 ) {

			rawDist = ( timeSeconds / this.duration ) * this.pathLength;

		} else {

			rawDist = 6.0 * timeSeconds;

		}

		if ( ! this.loop && this.curve && this.pathLength > 0 ) {

			return MathUtils.clamp( rawDist, 0, this.pathLength );

		}

		return rawDist;

	}

	/**
	 * Maps cumulative arc-length `distance` to normalized curve parameter `u` in `[0, 1]`.
	 *
	 * @private
	 * @param {number} distance - Signed cumulative arc length in meters.
	 * @return {number} Normalized curve parameter `u`.
	 */
	_distanceToU( distance ) {

		const len = this.pathLength;
		if ( len <= 1e-8 ) return 0;

		if ( this.loop ) {

			const wrapped = ( ( distance % len ) + len ) % len;
			return wrapped / len;

		}

		return MathUtils.clamp( distance / len, 0, 1 );

	}

	/**
	 * Computes true Ackermann steering angle for a front wheel at lateral offset `wheelX`
	 * given signed horizontal path curvature `curvature` (`dHeading / ds`).
	 *
	 * @private
	 * @param {number} curvature - Signed horizontal curvature in rad/m (`> 0` turns toward `+X`).
	 * @param {number} wheelX - Wheel hub lateral X coordinate in vehicle local space.
	 * @return {number} Steering rotation angle around `+Y` in radians.
	 */
	_ackermannAngle( curvature, wheelX ) {

		const absK = Math.abs( curvature );

		if ( absK < 1e-7 ) return 0;

		const sign = curvature > 0 ? 1 : - 1;
		const turnRadius = 1 / absK;
		const minDenom = Math.max( 0.15, this.wheelbase * 0.25 );
		const denom = Math.max( minDenom, turnRadius - sign * wheelX );
		const rawAngle = sign * Math.atan( this.wheelbase / denom );

		return MathUtils.clamp( rawAngle, - this.maxSteerAngle, this.maxSteerAngle );

	}

	/**
	 * Purely evaluates the deterministic vehicle kinematic and suspension state at `timeSeconds`.
	 * Holds no frame-to-frame integration state and supports arbitrary random-access seeks.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @param {?Object} [target=null] - Optional reusable state object `{ position: Vector3, ... }` to avoid allocations in hot loops.
	 * @return {{position: Vector3, heading: number, speed: number, acceleration: number, curvature: number, wheelSpinAngle: number, steerAngleL: number, steerAngleR: number, bodyRoll: number, bodyPitch: number, braking: boolean}} Evaluated vehicle state.
	 */
	evaluate( timeSeconds, target = null ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const dt = 1e-3;
		const distance = this._getDistance( t );

		// Evaluate instantaneous linear speed and longitudinal acceleration via pure-time finite differences
		let speed;
		let acceleration;

		if ( this.distanceFn === null && this.speed !== null && ( this.loop || ! this.curve ) ) {

			speed = this.speed;
			acceleration = 0;

		} else if ( this.distanceFn === null && this.speed === null && ( this.loop || ! this.curve ) ) {

			speed = ( this.curve && this.pathLength > 0 ) ? ( this.pathLength / this.duration ) : 6.0;
			acceleration = 0;

		} else if ( t < dt ) {

			// Forward 2nd-order stencil near t = 0 to avoid sampling negative timestamps
			const s0 = distance;
			const s1 = this._getDistance( t + dt );
			const s2 = this._getDistance( t + 2 * dt );
			speed = ( - 3 * s0 + 4 * s1 - s2 ) / ( 2 * dt );
			acceleration = ( s0 - 2 * s1 + s2 ) / ( dt * dt );

		} else if ( ! this.loop && this.curve && this.pathLength > 0 && distance >= this.pathLength - 1e-7 ) {

			// Backward stencil if clamped at the end of a non-looping curve
			const s0 = distance;
			const sm1 = this._getDistance( t - dt );
			const sm2 = this._getDistance( t - 2 * dt );
			speed = ( 3 * s0 - 4 * sm1 + sm2 ) / ( 2 * dt );
			acceleration = ( s0 - 2 * sm1 + sm2 ) / ( dt * dt );

		} else {

			const sMinus = this._getDistance( t - dt );
			const sPlus = this._getDistance( t + dt );
			speed = ( sPlus - sMinus ) / ( 2 * dt );
			acceleration = ( sPlus - 2 * distance + sMinus ) / ( dt * dt );

		}

		// Evaluate position, heading, horizontal curvature, and natural slope
		let heading = 0;
		let curvature = 0;
		let slopePitch = 0;
		let slopeRoll = 0;

		if ( this.curve && this.pathLength > 0 ) {

			const u = this._distanceToU( distance );
			this.curve.getPointAt( u, _vPos );
			this.curve.getTangentAt( u, _vTan );

			heading = Math.atan2( _vTan.x, _vTan.z );

			// Finite-difference signed horizontal curvature kappa = dHeading / ds
			const ds = Math.min( 0.15, this.pathLength * 0.01 );
			const du = ds / this.pathLength;
			let uMinus;
			let uPlus;
			let actualDs;

			if ( this.curve.closed ) {

				uMinus = ( ( u - du ) % 1 + 1 ) % 1;
				uPlus = ( ( u + du ) % 1 + 1 ) % 1;
				actualDs = 2 * ds;

			} else {

				uMinus = Math.max( 0, u - du );
				uPlus = Math.min( 1, u + du );
				actualDs = ( uPlus - uMinus ) * this.pathLength;

			}

			if ( actualDs > 1e-6 ) {

				this.curve.getTangentAt( uMinus, _vTanMinus );
				this.curve.getTangentAt( uPlus, _vTanPlus );

				const hMinus = Math.atan2( _vTanMinus.x, _vTanMinus.z );
				const hPlus = Math.atan2( _vTanPlus.x, _vTanPlus.z );
				curvature = _shortestAngleDelta( hMinus, hPlus ) / actualDs;

			}

			// Inherit 3D curve slope pitch when no groundHeightFn overrides elevation
			const horizLen = Math.hypot( _vTan.x, _vTan.z );

			if ( horizLen > 1e-6 && Math.abs( _vTan.y ) > 1e-7 ) {

				slopePitch = - Math.atan2( _vTan.y, horizLen );

			}

		} else {

			// Default straight path along +Z
			_vPos.set( 0, 0, distance );
			heading = 0;
			curvature = 0;

		}

		// Optional terrain elevation & slope matching
		if ( this.groundHeightFn ) {

			const fwdX = Math.sin( heading );
			const fwdZ = Math.cos( heading );
			const latX = Math.cos( heading );
			const latZ = - Math.sin( heading );
			const halfWB = this.wheelbase * 0.5;
			const halfTW = this.trackWidth * 0.5;

			const yCenter = this.groundHeightFn( _vPos.x, _vPos.z );
			const yFront = this.groundHeightFn( _vPos.x + fwdX * halfWB, _vPos.z + fwdZ * halfWB );
			const yRear = this.groundHeightFn( _vPos.x - fwdX * halfWB, _vPos.z - fwdZ * halfWB );
			const yPlusX = this.groundHeightFn( _vPos.x + latX * halfTW, _vPos.z + latZ * halfTW );
			const yMinusX = this.groundHeightFn( _vPos.x - latX * halfTW, _vPos.z - latZ * halfTW );

			_vPos.y = Number.isFinite( yCenter ) ? yCenter : 0;

			if ( Number.isFinite( yFront ) && Number.isFinite( yRear ) ) {

				slopePitch = - Math.atan2( yFront - yRear, this.wheelbase );

			}

			if ( Number.isFinite( yPlusX ) && Number.isFinite( yMinusX ) ) {

				slopeRoll = Math.atan2( yPlusX - yMinusX, this.trackWidth );

			}

		}

		// Exact arc-length wheel spin, Ackermann steering, suspension roll/pitch, and braking state
		const wheelSpinAngle = distance / this.wheelRadius;
		const steerAngleL = this._ackermannAngle( curvature, this._wheelXFL );
		const steerAngleR = this._ackermannAngle( curvature, this._wheelXFR );

		const lateralAccel = speed * speed * curvature;
		const suspensionRoll = MathUtils.clamp( lateralAccel * this.rollStiffness, - 0.35, 0.35 );
		const suspensionPitch = MathUtils.clamp( - acceleration * this.pitchStiffness, - 0.25, 0.25 );
		const braking = acceleration < - 0.5;

		this._slopePitch = slopePitch;
		this._slopeRoll = slopeRoll;
		this._suspensionPitch = suspensionPitch;
		this._suspensionRoll = suspensionRoll;

		const bodyRoll = suspensionRoll + slopeRoll + this.bankingAngle;
		const bodyPitch = suspensionPitch + slopePitch;

		const out = target || {
			position: new Vector3(),
			heading: 0,
			speed: 0,
			acceleration: 0,
			curvature: 0,
			wheelSpinAngle: 0,
			steerAngleL: 0,
			steerAngleR: 0,
			bodyRoll: 0,
			bodyPitch: 0,
			braking: false
		};

		if ( ! out.position ) {

			out.position = new Vector3();

		}

		out.position.copy( _vPos );
		out.heading = heading;
		out.speed = speed;
		out.acceleration = acceleration;
		out.curvature = curvature;
		out.wheelSpinAngle = wheelSpinAngle;
		out.steerAngleL = steerAngleL;
		out.steerAngleR = steerAngleR;
		out.bodyRoll = bodyRoll;
		out.bodyPitch = bodyPitch;
		out.braking = braking;

		return out;

	}

	/**
	 * Evaluates the deterministic vehicle state at `timeSeconds` and applies all transforms
	 * directly to `vehicleGroup`, `chassisPivot`, steering pivots, spinning wheel pivots,
	 * and brake-light taillight emissive intensity.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @param {?Object} [target=null] - Optional reusable state object forwarded to {@link VehicleRig#evaluate}.
	 * @return {{position: Vector3, heading: number, speed: number, acceleration: number, curvature: number, wheelSpinAngle: number, steerAngleL: number, steerAngleR: number, bodyRoll: number, bodyPitch: number, braking: boolean}} Evaluated vehicle state.
	 */
	apply( timeSeconds, target = null ) {

		const state = this.evaluate( timeSeconds, target );

		if ( this._disposed || ! this.vehicleGroup ) {

			return state;

		}

		// Position & orient root vehicle on road surface (heading yaw, terrain slope pitch/roll, banking)
		this.vehicleGroup.position.copy( state.position );
		_eScratch.set( this._slopePitch, state.heading, this._slopeRoll + this.bankingAngle, 'YXZ' );
		_qScratch.setFromEuler( _eScratch );
		this.vehicleGroup.quaternion.copy( _qScratch );

		// Apply suspension pitch (X) and cornering roll (Z) to chassis while wheels remain planted
		if ( this.chassisPivot ) {

			this.chassisPivot.rotation.set( this._suspensionPitch, 0, this._suspensionRoll, 'YXZ' );

		}

		// Apply Ackermann steering to front wheel steer pivots
		if ( this.steerPivotFL ) this.steerPivotFL.rotation.y = state.steerAngleL;
		if ( this.steerPivotFR ) this.steerPivotFR.rotation.y = state.steerAngleR;

		// Apply exact arc-length spin around local X to all four wheel pivots
		if ( this.spinPivotFL ) this.spinPivotFL.rotation.x = state.wheelSpinAngle;
		if ( this.spinPivotFR ) this.spinPivotFR.rotation.x = state.wheelSpinAngle;
		if ( this.spinPivotRL ) this.spinPivotRL.rotation.x = state.wheelSpinAngle;
		if ( this.spinPivotRR ) this.spinPivotRR.rotation.x = state.wheelSpinAngle;

		// Modulate taillight emissive glow on braking deceleration
		const taillightIntensity = state.braking ? this.brakeTaillightIntensity : this.baseTaillightIntensity;

		for ( let i = 0; i < this.taillights.length; i ++ ) {

			const mesh = this.taillights[ i ];
			const mat = mesh && mesh.material;

			if ( Array.isArray( mat ) ) {

				for ( let m = 0; m < mat.length; m ++ ) {

					if ( mat[ m ] && 'emissiveIntensity' in mat[ m ] ) {

						mat[ m ].emissiveIntensity = taillightIntensity;

					}

				}

			} else if ( mat && 'emissiveIntensity' in mat ) {

				mat.emissiveIntensity = taillightIntensity;

			}

		}

		this.vehicleGroup.updateMatrixWorld( true );

		return state;

	}

	/**
	 * Safely restores reparented vehicle meshes to their original parents, resets taillight
	 * intensity, removes rig-created pivot groups, and releases callbacks. Idempotent.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		// Restore base taillight intensity before clearing references
		for ( let i = 0; i < this.taillights.length; i ++ ) {

			const mesh = this.taillights[ i ];
			const mat = mesh && mesh.material;

			if ( Array.isArray( mat ) ) {

				for ( let m = 0; m < mat.length; m ++ ) {

					if ( mat[ m ] && 'emissiveIntensity' in mat[ m ] ) {

						mat[ m ].emissiveIntensity = this.baseTaillightIntensity;

					}

				}

			} else if ( mat && 'emissiveIntensity' in mat ) {

				mat.emissiveIntensity = this.baseTaillightIntensity;

			}

		}

		// Reset pivot transforms so re-attaching restores exact original local coordinates
		if ( this.chassisPivot ) this.chassisPivot.rotation.set( 0, 0, 0 );
		if ( this.steerPivotFL ) this.steerPivotFL.rotation.set( 0, 0, 0 );
		if ( this.steerPivotFR ) this.steerPivotFR.rotation.set( 0, 0, 0 );
		if ( this.spinPivotFL ) this.spinPivotFL.rotation.set( 0, 0, 0 );
		if ( this.spinPivotFR ) this.spinPivotFR.rotation.set( 0, 0, 0 );
		if ( this.spinPivotRL ) this.spinPivotRL.rotation.set( 0, 0, 0 );
		if ( this.spinPivotRR ) this.spinPivotRR.rotation.set( 0, 0, 0 );

		if ( this.vehicleGroup ) {

			this.vehicleGroup.updateMatrixWorld( true );

			for ( let i = 0; i < this._reparented.length; i ++ ) {

				const entry = this._reparented[ i ];
				const targetParent = entry.originalParent || this.vehicleGroup;

				if ( entry.object && entry.object.parent ) {

					targetParent.attach( entry.object );

				}

			}

			for ( let i = 0; i < this._ownedPivots.length; i ++ ) {

				const pivot = this._ownedPivots[ i ];

				if ( pivot && pivot.parent ) {

					pivot.parent.remove( pivot );

				}

			}

			this.vehicleGroup.updateMatrixWorld( true );

		}

		this._reparented.length = 0;
		this._ownedPivots.length = 0;
		this.taillights.length = 0;
		this.chassisPivot = null;
		this.steerPivotFL = null;
		this.steerPivotFR = null;
		this.spinPivotFL = null;
		this.spinPivotFR = null;
		this.spinPivotRL = null;
		this.spinPivotRR = null;
		this.curve = null;
		this.distanceFn = null;
		this.groundHeightFn = null;

	}

}

export {
	VehicleRig
};
