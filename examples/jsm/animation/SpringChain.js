import {
	Matrix4,
	Quaternion,
	Vector3
} from 'three';

const _vAcc = /*@__PURE__*/ new Vector3();
const _vDelta = /*@__PURE__*/ new Vector3();
const _vDirCur = /*@__PURE__*/ new Vector3();
const _vDirNew = /*@__PURE__*/ new Vector3();
const _vA = /*@__PURE__*/ new Vector3();
const _vB = /*@__PURE__*/ new Vector3();
const _vCenter = /*@__PURE__*/ new Vector3();
const _vNormal = /*@__PURE__*/ new Vector3();
const _vAxis = /*@__PURE__*/ new Vector3();
const _vTmpPos = /*@__PURE__*/ new Vector3();
const _vTmpScale = /*@__PURE__*/ new Vector3();

const _qWorld = /*@__PURE__*/ new Quaternion();
const _qParentWorld = /*@__PURE__*/ new Quaternion();
const _qParentInv = /*@__PURE__*/ new Quaternion();
const _qDelta = /*@__PURE__*/ new Quaternion();

const _mChain = /*@__PURE__*/ new Matrix4();
const _mLocal = /*@__PURE__*/ new Matrix4();
const _mParentInv = /*@__PURE__*/ new Matrix4();

function _quatFromUnitVectorsSafe( from, to, out ) {

	const dot = from.dot( to );

	if ( dot > 0.9999999 ) {

		return out.identity();

	}

	if ( dot < - 0.9999999 ) {

		if ( Math.abs( from.z ) < 0.9 ) {

			_vAxis.set( 0, 0, 1 );

		} else {

			_vAxis.set( 1, 0, 0 );

		}

		_vAxis.cross( from ).normalize();
		return out.setFromAxisAngle( _vAxis, Math.PI );

	}

	return out.setFromUnitVectors( from, to );

}

/**
 * Deterministic fixed-substep (`substepHz = 240`) spring-damper / Verlet secondary
 * motion solver for bone chains (capes, ponytails, tails, ears) or standalone `Object3D`s.
 *
 * Designed for offline animation rendering with bit-for-bit deterministic random-access
 * evaluation via {@link SpringChain#preRoll} and {@link SpringChain#evaluateDeterministic}.
 *
 * @three_import import { SpringChain } from 'three/addons/animation/SpringChain.js';
 */
class SpringChain {

	/**
	 * Constructs a new spring chain solver.
	 *
	 * Accepts either `( bonesOrObject, options )` or a single configuration object
	 * `{ bones, object, substepHz, stiffness, damping, gravity, drag, wind, lengthConstraint, colliders, pinRoot }`.
	 *
	 * @param {(Array<Object3D>|Object3D|Object)} bonesOrConfig - Ordered bone chain, standalone `Object3D`, or configuration object.
	 * @param {Object} [options={}] - Optional solver parameters when using positional arguments.
	 */
	constructor( bonesOrConfig, options = {} ) {

		let cfg;

		if ( Array.isArray( bonesOrConfig ) ) {

			cfg = { bones: bonesOrConfig, ...options };

		} else if ( bonesOrConfig && bonesOrConfig.isObject3D ) {

			cfg = { bones: [ bonesOrConfig ], ...options };

		} else {

			cfg = bonesOrConfig || {};

			if ( ! cfg.bones && cfg.object ) {

				cfg = { ...cfg, bones: [ cfg.object ] };

			}

		}

		/**
		 * Ordered array of simulated bones or a single standalone `Object3D`.
		 *
		 * @type {Array<Object3D>}
		 */
		this.bones = cfg.bones ? cfg.bones.slice() : [];

		/**
		 * Fixed internal physics substep frequency in Hz.
		 *
		 * @type {number}
		 * @default 240
		 */
		this.substepHz = cfg.substepHz ?? 240;

		/**
		 * Spring stiffness restoring particles toward their animated rest pose.
		 *
		 * @type {number}
		 * @default 120
		 */
		this.stiffness = cfg.stiffness ?? 120;

		/**
		 * Exponential velocity damping coefficient (`1 / s`).
		 *
		 * @type {number}
		 * @default 12
		 */
		this.damping = cfg.damping ?? 12;

		/**
		 * World-space gravity acceleration vector (`m / s^2`).
		 *
		 * @type {Vector3}
		 * @default (0, -9.81, 0)
		 */
		this.gravity = cfg.gravity ? cfg.gravity.clone() : new Vector3( 0, - 9.81, 0 );

		/**
		 * Aerodynamic velocity drag coefficient (`1 / s`).
		 *
		 * @type {number}
		 * @default 0.02
		 */
		this.drag = cfg.drag ?? 0.02;

		/**
		 * Wind acceleration vector (`Vector3`) or procedural field `( t, pos ) => Vector3`.
		 *
		 * @type {(Vector3|Function)}
		 * @default (0, 0, 0)
		 */
		this.wind = typeof cfg.wind === 'function'
			? cfg.wind
			: ( cfg.wind ? cfg.wind.clone() : new Vector3( 0, 0, 0 ) );

		/**
		 * Whether to enforce exact segment bone lengths during simulation.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.lengthConstraint = cfg.lengthConstraint ?? true;

		/**
		 * Optional sphere and plane colliders.
		 *
		 * Supported collider shapes:
		 * - Sphere: `{ type: 'sphere', center: Vector3 | Object3D, radius: number }` or `THREE.Sphere`
		 * - Plane: `{ type: 'plane', normal: Vector3, constant?: number, point?: Vector3 }` or `THREE.Plane`
		 *
		 * @type {Array<Object>}
		 */
		this.colliders = cfg.colliders ? cfg.colliders.slice() : [];

		/**
		 * Whether `bones[0]` is pinned to its animated parent/base world position.
		 * Defaults to `true` for multi-bone chains and `false` for standalone `Object3D`s.
		 *
		 * @type {boolean}
		 */
		this.pinRoot = cfg.pinRoot !== undefined ? cfg.pinRoot : ( this.bones.length > 1 );

		/**
		 * Whether this spring chain is active.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.enabled = cfg.enabled ?? true;

		const n = this.bones.length;

		this._positions = [];
		this._prevPositions = [];
		this._velocities = [];
		this._targetPositions = [];
		this._restLocalPositions = [];
		this._restLocalQuats = [];
		this._restLocalScales = [];
		this._restDirs = [];
		this._lengths = new Float64Array( Math.max( 0, n - 1 ) );
		this._time = 0;
		this._resume = null;

		for ( let i = 0; i < n; i ++ ) {

			this._positions.push( new Vector3() );
			this._prevPositions.push( new Vector3() );
			this._velocities.push( new Vector3() );
			this._targetPositions.push( new Vector3() );
			this._restLocalPositions.push( new Vector3() );
			this._restLocalQuats.push( new Quaternion() );
			this._restLocalScales.push( new Vector3( 1, 1, 1 ) );

		}

		for ( let i = 0; i < n - 1; i ++ ) {

			this._restDirs.push( new Vector3( 0, - 1, 0 ) );

		}

		this.captureRestPose();
		this.reset();

	}

	/**
	 * Captures the current local transforms and segment lengths of `bones` as the rest pose.
	 *
	 * @return {SpringChain} A reference to this instance.
	 */
	captureRestPose() {

		const bones = this.bones;
		const n = bones.length;

		if ( n === 0 ) return this;

		bones[ 0 ].updateWorldMatrix( true, true );

		for ( let i = 0; i < n; i ++ ) {

			const b = bones[ i ];
			this._restLocalPositions[ i ].copy( b.position );
			this._restLocalQuats[ i ].copy( b.quaternion );
			this._restLocalScales[ i ].copy( b.scale );

		}

		this._measureSegmentLengths();

		return this;

	}

	/**
	 * Resets bone transforms to their rest pose, snaps all particles to the current
	 * world positions, and zeroes all velocities.
	 *
	 * @return {SpringChain} A reference to this instance.
	 */
	reset() {

		const bones = this.bones;
		const n = bones.length;

		if ( n === 0 ) return this;

		this._restoreRestLocalPose();
		this._updateChainWorldMatrices();
		this._measureSegmentLengths();

		for ( let i = 0; i < n; i ++ ) {

			this._positions[ i ].setFromMatrixPosition( bones[ i ].matrixWorld );
			this._prevPositions[ i ].copy( this._positions[ i ] );
			this._targetPositions[ i ].copy( this._positions[ i ] );
			this._velocities[ i ].set( 0, 0, 0 );

		}

		this._time = 0;
		this._resume = null;

		return this;

	}

	/**
	 * Advances the simulation by `dt` seconds using fixed `1 / substepHz` substeps.
	 *
	 * @param {number} dt - Elapsed step duration in seconds.
	 * @param {number} [t=this._time] - Start simulation timestamp in seconds (passed to wind functions).
	 * @return {SpringChain} A reference to this instance.
	 */
	step( dt, t = this._time ) {

		if ( ! this.enabled || dt <= 0 || this.bones.length === 0 ) {

			return this;

		}

		this._computeRestTargetsFromParent( this._targetPositions );

		const h = 1 / Math.max( 1, this.substepHz );
		const numFull = Math.floor( dt * this.substepHz + 1e-9 );
		const rem = dt - numFull * h;

		for ( let i = 1; i <= numFull; i ++ ) {

			this._substep( h, t + i * h, this._targetPositions );

		}

		if ( rem > 1e-9 ) {

			this._substep( rem, t + dt, this._targetPositions );

		}

		this._time = t + dt;
		this._writeBackToBones();

		return this;

	}

	/**
	 * Resets the chain to the base pose at `startTime` and simulates `durationSeconds`
	 * of warm-up settle time under gravity and wind before shot start.
	 *
	 * @param {number} durationSeconds - Pre-roll duration in seconds.
	 * @param {?Function} [evaluateBasePoseAtTime=null] - Callback `( t ) => void` that poses the character/parent at time `t`.
	 * @param {number} [startTime=0] - Shot start timestamp in seconds.
	 * @return {SpringChain} A reference to this instance.
	 */
	preRoll( durationSeconds, evaluateBasePoseAtTime = null, startTime = 0 ) {

		const n = this.bones.length;

		if ( n === 0 ) return this;

		this._evaluateBaseTargets( startTime, evaluateBasePoseAtTime );
		this._measureSegmentLengths();

		for ( let i = 0; i < n; i ++ ) {

			this._positions[ i ].copy( this._targetPositions[ i ] );
			this._prevPositions[ i ].copy( this._targetPositions[ i ] );
			this._velocities[ i ].set( 0, 0, 0 );

		}

		if ( durationSeconds > 0 && this.enabled ) {

			const h = 1 / Math.max( 1, this.substepHz );
			const numFull = Math.floor( durationSeconds * this.substepHz + 1e-9 );
			const rem = durationSeconds - numFull * h;
			const preStart = startTime - durationSeconds;

			for ( let i = 1; i <= numFull; i ++ ) {

				this._substep( h, preStart + i * h, this._targetPositions );

			}

			if ( rem > 1e-9 ) {

				this._substep( rem, startTime, this._targetPositions );

			}

		}

		this._time = startTime;
		this._writeBackToBones();

		return this;

	}

	/**
	 * Deterministically evaluates the secondary motion state strictly at `targetTime`
	 * by pre-rolling at `startTime` and integrating forward in fixed `1 / substepHz`
	 * steps up to `targetTime`.
	 *
	 * Guarantees bit-for-bit identical poses under arbitrary random-access seeking,
	 * parallel chunk rendering, and sub-frame motion blur sampling.
	 *
	 * When a later time follows, only the steps in between are simulated. The result is the same.
	 * After a change to the animation between `startTime` and now, call `reset()` first.
	 *
	 * @param {number} targetTime - Target timeline time in seconds.
	 * @param {Function} evaluateBasePoseAtTime - Callback `( t ) => void` that updates the base animated pose at time `t`.
	 * @param {Object} [options={}] - Determinism window options.
	 * @param {number} [options.startTime=0] - Simulation start time in seconds.
	 * @param {number} [options.preRollSeconds=0] - Pre-roll settle duration before `startTime`.
	 * @return {SpringChain} A reference to this instance.
	 */
	evaluateDeterministic( targetTime, evaluateBasePoseAtTime, { startTime = 0, preRollSeconds = 0 } = {} ) {

		if ( this.bones.length === 0 ) return this;

		let done = this._resumeAt( targetTime, evaluateBasePoseAtTime, startTime, preRollSeconds );
		let start = null;

		if ( done === - 1 ) {

			this.preRoll( preRollSeconds, evaluateBasePoseAtTime, startTime );

			start = this._readSurroundings( startTime );
			done = 0;

		} else {

			start = this._resume.start;

		}

		const elapsed = targetTime - startTime;

		if ( elapsed > 0 && this.enabled ) {

			const h = 1 / Math.max( 1, this.substepHz );
			const numFull = Math.floor( elapsed * this.substepHz + 1e-9 );
			const rem = elapsed - numFull * h;

			for ( let i = done + 1; i <= numFull; i ++ ) {

				const simT = startTime + i * h;
				this._evaluateBaseTargets( simT, evaluateBasePoseAtTime );
				this._substep( h, simT, this._targetPositions );

			}

			if ( numFull > 0 ) {

				this._resume = {
					evaluateBasePoseAtTime, startTime, preRollSeconds, start,
					done: numFull, end: this._readSurroundings( startTime + numFull * h ),
					state: [ this._positions, this._prevPositions, this._velocities ].map( ( list ) => list.map( ( v ) => v.clone() ) )
				};

			}

			if ( rem > 1e-9 ) {

				this._evaluateBaseTargets( targetTime, evaluateBasePoseAtTime );
				this._substep( rem, targetTime, this._targetPositions );

			}

		}

		this._time = targetTime;
		this._writeBackToBones();

		return this;

	}

	// Goes back to the last full step of the evaluation before, if it is on the way to the target time. Returns the number of the step or - 1.
	_resumeAt( targetTime, evaluateBasePoseAtTime, startTime, preRollSeconds ) {

		const resume = this._resume;

		if ( resume === null || ! this.enabled || resume.startTime !== startTime || resume.preRollSeconds !== preRollSeconds ) return - 1;
		if ( resume.done > Math.floor( ( targetTime - startTime ) * this.substepHz + 1e-9 ) ) return - 1;
		if ( String( resume.evaluateBasePoseAtTime ) !== String( evaluateBasePoseAtTime ) ) return - 1;

		const isSame = ( a, b ) => a.length === b.length && a.every( ( value, i ) => value === b[ i ] );

		this._evaluateBaseTargets( startTime, evaluateBasePoseAtTime );
		this._measureSegmentLengths();

		if ( isSame( resume.start, this._readSurroundings( startTime ) ) === false ) return - 1;

		const time = startTime + resume.done * ( 1 / Math.max( 1, this.substepHz ) );

		this._evaluateBaseTargets( time, evaluateBasePoseAtTime );

		if ( isSame( resume.end, this._readSurroundings( time ) ) === false ) return - 1;

		[ this._positions, this._prevPositions, this._velocities ].forEach( ( list, k ) => list.forEach( ( v, i ) => v.copy( resume.state[ k ][ i ] ) ) );

		return resume.done;

	}

	// Everything the particles react to, for the current pose
	_readSurroundings( time ) {

		const values = [
			this.substepHz, this.stiffness, this.damping, this.drag, Number( this.lengthConstraint ), Number( this.pinRoot ),
			...this._lengths
		];

		const add = ( v ) => values.push( v.x, v.y, v.z );

		add( this.gravity );

		for ( const position of this._targetPositions ) {

			const wind = typeof this.wind === 'function' ? this.wind( time, position ) : this.wind;

			add( position );
			if ( wind ) add( wind );

		}

		for ( const { type, isSphere, isPlane, center, radius, normal, point, constant } of this.colliders ) {

			if ( type === 'sphere' || isSphere ) {

				if ( center && center.isObject3D ) {

					center.updateWorldMatrix( true, false );
					add( _vCenter.setFromMatrixPosition( center.matrixWorld ) );

				} else if ( center ) {

					add( center );

				}

				values.push( radius );

			} else if ( ( type === 'plane' || isPlane ) && normal ) {

				add( normal );
				add( point ?? { x: constant } );

			}

		}

		return values;

	}

	_restoreRestLocalPose() {

		const bones = this.bones;

		for ( let i = 0, n = bones.length; i < n; i ++ ) {

			bones[ i ].position.copy( this._restLocalPositions[ i ] );
			bones[ i ].quaternion.copy( this._restLocalQuats[ i ] );
			bones[ i ].scale.copy( this._restLocalScales[ i ] );

		}

	}

	_updateChainWorldMatrices() {

		const bones = this.bones;

		for ( let i = 0, n = bones.length; i < n; i ++ ) {

			bones[ i ].updateWorldMatrix( true, false );

		}

	}

	_measureSegmentLengths() {

		const bones = this.bones;
		const n = bones.length;

		for ( let i = 0; i < n - 1; i ++ ) {

			_vA.setFromMatrixPosition( bones[ i ].matrixWorld );
			_vB.setFromMatrixPosition( bones[ i + 1 ].matrixWorld );
			_vDelta.subVectors( _vB, _vA );
			const len = _vDelta.length();
			this._lengths[ i ] = len;

			if ( len > 1e-8 ) {

				this._restDirs[ i ].copy( _vDelta ).divideScalar( len );

			}

		}

	}

	_evaluateBaseTargets( t, evaluateBasePoseAtTime ) {

		this._restoreRestLocalPose();

		if ( typeof evaluateBasePoseAtTime === 'function' ) {

			evaluateBasePoseAtTime( t );

		}

		this._updateChainWorldMatrices();

		for ( let i = 0, n = this.bones.length; i < n; i ++ ) {

			this._targetPositions[ i ].setFromMatrixPosition( this.bones[ i ].matrixWorld );

		}

	}

	_computeRestTargetsFromParent( targetsOut ) {

		const bones = this.bones;
		const n = bones.length;

		for ( let i = 0; i < n; i ++ ) {

			const bone = bones[ i ];
			_mLocal.compose(
				this._restLocalPositions[ i ],
				this._restLocalQuats[ i ],
				this._restLocalScales[ i ]
			);

			if ( i === 0 || bone.parent !== bones[ i - 1 ] ) {

				if ( bone.parent ) {

					bone.parent.updateWorldMatrix( true, false );
					_mChain.multiplyMatrices( bone.parent.matrixWorld, _mLocal );

				} else {

					_mChain.copy( _mLocal );

				}

			} else {

				_mChain.multiply( _mLocal );

			}

			targetsOut[ i ].setFromMatrixPosition( _mChain );

		}

	}

	_substep( h, t, targets ) {

		const n = this.bones.length;
		const positions = this._positions;
		const prevPositions = this._prevPositions;
		const velocities = this._velocities;

		const startIdx = ( this.pinRoot && n > 1 ) ? 1 : 0;
		const decay = Math.exp( - Math.max( 0, this.damping + this.drag ) * h );
		const isWindFn = typeof this.wind === 'function';

		if ( startIdx === 1 ) {

			prevPositions[ 0 ].copy( positions[ 0 ] );
			positions[ 0 ].copy( targets[ 0 ] );
			velocities[ 0 ].set( 0, 0, 0 );

		}

		for ( let i = startIdx; i < n; i ++ ) {

			const pos = positions[ i ];
			const vel = velocities[ i ];

			prevPositions[ i ].copy( pos );

			// Spring restoring acceleration toward animated base/rest target
			_vAcc.subVectors( targets[ i ], pos ).multiplyScalar( this.stiffness );
			_vAcc.add( this.gravity );

			if ( isWindFn ) {

				const windVec = this.wind( t, pos );

				if ( windVec ) {

					_vAcc.add( windVec );

				}

			} else if ( this.wind ) {

				_vAcc.add( this.wind );

			}

			// Semi-implicit Euler with unconditionally stable exponential damping/drag
			vel.addScaledVector( _vAcc, h ).multiplyScalar( decay );
			pos.addScaledVector( vel, h );

		}

		const hasColliders = this.colliders.length > 0;
		const enforceLength = this.lengthConstraint && n > 1;
		const constraintPasses = ( hasColliders && enforceLength ) ? 2 : 1;

		for ( let pass = 0; pass < constraintPasses; pass ++ ) {

			if ( enforceLength ) {

				this._enforceLengthConstraints();

			}

			if ( hasColliders ) {

				this._resolveColliders( startIdx );

			}

		}

		// Verlet-consistent velocity projection after positional constraints
		const invH = 1 / h;

		for ( let i = startIdx; i < n; i ++ ) {

			velocities[ i ].subVectors( positions[ i ], prevPositions[ i ] ).multiplyScalar( invH );

		}

	}

	_enforceLengthConstraints() {

		const positions = this._positions;
		const lengths = this._lengths;
		const n = positions.length;

		for ( let i = 1; i < n; i ++ ) {

			const restLen = lengths[ i - 1 ];

			if ( restLen < 1e-8 ) continue;

			_vDelta.subVectors( positions[ i ], positions[ i - 1 ] );
			const len = _vDelta.length();

			if ( len > 1e-8 ) {

				positions[ i ].copy( positions[ i - 1 ] ).addScaledVector( _vDelta, restLen / len );

			} else {

				positions[ i ].copy( positions[ i - 1 ] ).addScaledVector( this._restDirs[ i - 1 ], restLen );

			}

		}

	}

	_resolveColliders( startIdx ) {

		const colliders = this.colliders;
		const positions = this._positions;
		const n = positions.length;

		for ( let c = 0, nc = colliders.length; c < nc; c ++ ) {

			const col = colliders[ c ];

			if ( ! col ) continue;

			if ( col.type === 'sphere' || col.isSphere ) {

				if ( col.center && col.center.isObject3D ) {

					col.center.updateWorldMatrix( true, false );
					_vCenter.setFromMatrixPosition( col.center.matrixWorld );

				} else if ( col.center ) {

					_vCenter.copy( col.center );

				} else {

					_vCenter.set( 0, 0, 0 );

				}

				const radius = col.radius ?? 0;
				const radiusSq = radius * radius;

				for ( let i = startIdx; i < n; i ++ ) {

					_vDelta.subVectors( positions[ i ], _vCenter );
					const distSq = _vDelta.lengthSq();

					if ( distSq < radiusSq ) {

						const dist = Math.sqrt( distSq );

						if ( dist > 1e-8 ) {

							positions[ i ].copy( _vCenter ).addScaledVector( _vDelta, radius / dist );

						} else {

							positions[ i ].copy( _vCenter ).addScaledVector( _vNormal.set( 0, 1, 0 ), radius );

						}

					}

				}

			} else if ( col.type === 'plane' || col.isPlane ) {

				if ( ! col.normal ) continue;

				_vNormal.copy( col.normal ).normalize();

				for ( let i = startIdx; i < n; i ++ ) {

					let signedDist;

					if ( col.point ) {

						_vDelta.subVectors( positions[ i ], col.point );
						signedDist = _vDelta.dot( _vNormal );

					} else {

						signedDist = positions[ i ].dot( _vNormal ) + ( col.constant ?? 0 );

					}

					if ( signedDist < 0 ) {

						positions[ i ].addScaledVector( _vNormal, - signedDist );

					}

				}

			}

		}

	}

	_writeBackToBones() {

		const bones = this.bones;
		const positions = this._positions;
		const n = bones.length;

		if ( n === 0 ) return;

		if ( n === 1 ) {

			const obj = bones[ 0 ];

			if ( obj.parent ) {

				obj.parent.updateWorldMatrix( true, false );
				_mParentInv.copy( obj.parent.matrixWorld ).invert();
				obj.position.copy( positions[ 0 ] ).applyMatrix4( _mParentInv );

			} else {

				obj.position.copy( positions[ 0 ] );

			}

			obj.updateMatrixWorld( true );
			return;

		}

		// Multi-bone chain: write simulated directions cleanly to bone local quaternions
		bones[ 0 ].updateWorldMatrix( true, true );

		for ( let i = 0; i < n - 1; i ++ ) {

			const bone = bones[ i ];
			const child = bones[ i + 1 ];

			_vA.setFromMatrixPosition( bone.matrixWorld );
			_vB.setFromMatrixPosition( child.matrixWorld );
			_vDirCur.subVectors( _vB, _vA );

			_vDirNew.subVectors( positions[ i + 1 ], positions[ i ] );

			if ( _vDirCur.lengthSq() < 1e-12 || _vDirNew.lengthSq() < 1e-12 ) continue;

			_vDirCur.normalize();
			_vDirNew.normalize();

			_quatFromUnitVectorsSafe( _vDirCur, _vDirNew, _qDelta );
			bone.matrixWorld.decompose( _vTmpPos, _qWorld, _vTmpScale );
			_qWorld.premultiply( _qDelta );

			if ( bone.parent ) {

				bone.parent.matrixWorld.decompose( _vTmpPos, _qParentWorld, _vTmpScale );
				_qParentInv.copy( _qParentWorld ).invert();
				bone.quaternion.copy( _qParentInv ).multiply( _qWorld ).normalize();

			} else {

				bone.quaternion.copy( _qWorld ).normalize();

			}

			bone.updateMatrixWorld( true );

		}

	}

}

export { SpringChain };
