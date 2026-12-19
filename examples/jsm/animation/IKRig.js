import {
	MathUtils,
	Quaternion,
	Vector3
} from 'three';

const _vA = /*@__PURE__*/ new Vector3();
const _vB = /*@__PURE__*/ new Vector3();
const _vC = /*@__PURE__*/ new Vector3();
const _vT = /*@__PURE__*/ new Vector3();
const _vPole = /*@__PURE__*/ new Vector3();
const _vDirAT = /*@__PURE__*/ new Vector3();
const _vBendDir = /*@__PURE__*/ new Vector3();
const _vBNew = /*@__PURE__*/ new Vector3();
const _vCNew = /*@__PURE__*/ new Vector3();
const _vDirCur = /*@__PURE__*/ new Vector3();
const _vDirNew = /*@__PURE__*/ new Vector3();
const _vAxis = /*@__PURE__*/ new Vector3();
const _vPerp = /*@__PURE__*/ new Vector3();
const _vTmpPos = /*@__PURE__*/ new Vector3();
const _vTmpScale = /*@__PURE__*/ new Vector3();

const _qWorld = /*@__PURE__*/ new Quaternion();
const _qParentWorld = /*@__PURE__*/ new Quaternion();
const _qParentInv = /*@__PURE__*/ new Quaternion();
const _qDelta = /*@__PURE__*/ new Quaternion();
const _qLocalNew = /*@__PURE__*/ new Quaternion();
const _qRootOrig = /*@__PURE__*/ new Quaternion();
const _qMidOrig = /*@__PURE__*/ new Quaternion();
const _qEndOrig = /*@__PURE__*/ new Quaternion();

function _readWorldPosition( source, target ) {

	if ( source.isObject3D ) {

		source.updateWorldMatrix( true, false );
		return target.setFromMatrixPosition( source.matrixWorld );

	}

	return target.copy( source );

}

function _getWorldQuaternionFast( object, target ) {

	object.matrixWorld.decompose( _vTmpPos, target, _vTmpScale );
	return target;

}

function _findOrthogonalUnitVector( unitVec, out ) {

	if ( Math.abs( unitVec.z ) < 0.9 ) {

		out.set( 0, 0, 1 );

	} else {

		out.set( 1, 0, 0 );

	}

	out.cross( unitVec ).normalize();
	return out;

}

function _quatFromUnitVectorsSafe( from, to, fallbackAxis, out ) {

	const dot = from.dot( to );

	if ( dot > 0.9999999 ) {

		return out.identity();

	}

	if ( dot < - 0.9999999 ) {

		if ( fallbackAxis && fallbackAxis.lengthSq() > 1e-8 ) {

			_vAxis.copy( fallbackAxis ).addScaledVector( from, - fallbackAxis.dot( from ) );

			if ( _vAxis.lengthSq() > 1e-8 ) {

				_vAxis.normalize();
				return out.setFromAxisAngle( _vAxis, Math.PI );

			}

		}

		_findOrthogonalUnitVector( from, _vAxis );
		return out.setFromAxisAngle( _vAxis, Math.PI );

	}

	return out.setFromUnitVectors( from, to );

}

function _clampDirectionToCone( dir, axis, maxAngle ) {

	const cosAngle = MathUtils.clamp( dir.dot( axis ), - 1, 1 );
	const cosMax = Math.cos( maxAngle );

	if ( cosAngle >= cosMax ) return;

	_vPerp.copy( dir ).addScaledVector( axis, - cosAngle );

	if ( _vPerp.lengthSq() < 1e-12 ) {

		_findOrthogonalUnitVector( axis, _vPerp );

	} else {

		_vPerp.normalize();

	}

	const sinMax = Math.sin( maxAngle );
	dir.copy( axis ).multiplyScalar( cosMax ).addScaledVector( _vPerp, sinMax ).normalize();

}

function _applyWorldDirectionToBone( bone, child, desiredDir, fallbackAxis, weight, origLocalQuat ) {

	_vA.setFromMatrixPosition( bone.matrixWorld );
	_vB.setFromMatrixPosition( child.matrixWorld );
	_vDirCur.subVectors( _vB, _vA );

	if ( _vDirCur.lengthSq() < 1e-12 ) return;

	_vDirCur.normalize();

	_quatFromUnitVectorsSafe( _vDirCur, desiredDir, fallbackAxis, _qDelta );
	_getWorldQuaternionFast( bone, _qWorld );

	// New world orientation = qDelta * qWorld
	_qWorld.premultiply( _qDelta );

	if ( bone.parent ) {

		_getWorldQuaternionFast( bone.parent, _qParentWorld );
		_qParentInv.copy( _qParentWorld ).invert();
		_qLocalNew.copy( _qParentInv ).multiply( _qWorld ).normalize();

	} else {

		_qLocalNew.copy( _qWorld ).normalize();

	}

	if ( weight < 1 ) {

		bone.quaternion.slerpQuaternions( origLocalQuat, _qLocalNew, weight );

	} else {

		bone.quaternion.copy( _qLocalNew );

	}

	bone.updateMatrixWorld( true );

}

/**
 * Analytical 2-bone Inverse Kinematics solver using the exact law of cosines.
 *
 * Solves a 3-joint hierarchy (`root -> mid -> end`) toward a world-space `target`
 * with optional pole vector control (`poleTarget`), extension `softLimit`, blend
 * `weight`, and optional world-space `endRotationTarget`.
 *
 * @three_import import { TwoBoneIKSolver } from 'three/addons/animation/IKRig.js';
 */
class TwoBoneIKSolver {

	/**
	 * Constructs a new analytical 2-bone IK solver.
	 *
	 * Accepts either a configuration object `{ root, mid, end, target, ... }` or
	 * positional arguments `( root, mid, end, target, options )`.
	 *
	 * @param {(Object3D|Object)} rootOrConfig - Root joint or configuration object.
	 * @param {Object3D} [mid] - Middle joint (knee/elbow).
	 * @param {Object3D} [end] - End effector joint (ankle/wrist).
	 * @param {(Vector3|Object3D)} [target] - World-space target position or Object3D.
	 * @param {Object} [options={}] - Optional solver parameters when using positional arguments.
	 */
	constructor( rootOrConfig, mid, end, target, options = {} ) {

		let cfg;

		if ( rootOrConfig && ! rootOrConfig.isObject3D && rootOrConfig.root ) {

			cfg = rootOrConfig;

		} else {

			cfg = {
				root: rootOrConfig,
				mid,
				end,
				target,
				...options
			};

		}

		/**
		 * Root joint (e.g. hip or shoulder).
		 *
		 * @type {Object3D}
		 */
		this.root = cfg.root;

		/**
		 * Middle joint (e.g. knee or elbow).
		 *
		 * @type {Object3D}
		 */
		this.mid = cfg.mid;

		/**
		 * End joint (e.g. ankle or wrist).
		 *
		 * @type {Object3D}
		 */
		this.end = cfg.end;

		/**
		 * World-space IK target (`Vector3` or `Object3D`).
		 *
		 * @type {(Vector3|Object3D)}
		 */
		this.target = cfg.target ?? new Vector3();

		/**
		 * Optional world-space pole vector target (`Vector3` or `Object3D`) controlling bend direction.
		 *
		 * @type {?(Vector3|Object3D)}
		 */
		this.poleTarget = cfg.poleTarget ?? null;

		/**
		 * Solver blend weight in `[0, 1]`.
		 *
		 * @type {number}
		 * @default 1
		 */
		this.weight = cfg.weight ?? 1;

		/**
		 * Maximum reach fraction of total limb length `(L1 + L2)` to prevent straight-limb popping.
		 *
		 * @type {number}
		 * @default 0.999
		 */
		this.softLimit = cfg.softLimit ?? 0.999;

		/**
		 * Optional world-space target orientation for the `end` joint.
		 *
		 * @type {?Quaternion}
		 */
		this.endRotationTarget = cfg.endRotationTarget ?? null;

		/**
		 * Whether this solver is active.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.enabled = cfg.enabled ?? true;

	}

	/**
	 * Analytically solves the 2-bone chain and updates bone quaternions.
	 *
	 * @return {TwoBoneIKSolver} A reference to this instance.
	 */
	solve() {

		if ( ! this.enabled || this.weight <= 0 || ! this.root || ! this.mid || ! this.end ) {

			return this;

		}

		const weight = MathUtils.clamp( this.weight, 0, 1 );
		const root = this.root;
		const mid = this.mid;
		const end = this.end;

		// Ensure ancestor and chain world matrices are up to date
		root.updateWorldMatrix( true, true );

		_qRootOrig.copy( root.quaternion );
		_qMidOrig.copy( mid.quaternion );
		_qEndOrig.copy( end.quaternion );

		_vA.setFromMatrixPosition( root.matrixWorld );
		_vB.setFromMatrixPosition( mid.matrixWorld );
		_vC.setFromMatrixPosition( end.matrixWorld );
		_readWorldPosition( this.target, _vT );

		const len1 = _vA.distanceTo( _vB );
		const len2 = _vB.distanceTo( _vC );

		if ( len1 < 1e-8 || len2 < 1e-8 ) {

			return this;

		}

		_vDirAT.subVectors( _vT, _vA );
		const distRaw = _vDirAT.length();

		if ( distRaw > 1e-8 ) {

			_vDirAT.divideScalar( distRaw );

		} else {

			_vDirAT.subVectors( _vC, _vA );

			if ( _vDirAT.lengthSq() > 1e-12 ) {

				_vDirAT.normalize();

			} else {

				_vDirAT.set( 0, 1, 0 );

			}

		}

		const soft = MathUtils.clamp( this.softLimit, 0.001, 1.0 );
		const maxReach = ( len1 + len2 ) * soft;
		const minReach = Math.abs( len1 - len2 ) + 1e-5;
		const dist = MathUtils.clamp( distRaw, minReach, Math.max( minReach, maxReach ) );

		// Law of cosines at the root joint
		const cosAlpha = MathUtils.clamp(
			( len1 * len1 + dist * dist - len2 * len2 ) / ( 2 * len1 * dist ),
			- 1,
			1
		);
		const sinAlpha = Math.sqrt( Math.max( 0, 1 - cosAlpha * cosAlpha ) );

		// Determine orthonormal bend direction perpendicular to A -> T
		let hasBendDir = false;

		if ( this.poleTarget !== null ) {

			_readWorldPosition( this.poleTarget, _vPole );
			_vBendDir.subVectors( _vPole, _vA );
			_vBendDir.addScaledVector( _vDirAT, - _vBendDir.dot( _vDirAT ) );

			if ( _vBendDir.lengthSq() > 1e-10 ) {

				_vBendDir.normalize();
				hasBendDir = true;

			}

		}

		if ( ! hasBendDir ) {

			// Fall back to current chain bend plane
			_vBendDir.subVectors( _vB, _vA );
			_vBendDir.addScaledVector( _vDirAT, - _vBendDir.dot( _vDirAT ) );

			if ( _vBendDir.lengthSq() > 1e-10 ) {

				_vBendDir.normalize();
				hasBendDir = true;

			}

		}

		if ( ! hasBendDir ) {

			_findOrthogonalUnitVector( _vDirAT, _vBendDir );

		}

		// Compute exact solved joint positions
		_vBNew.copy( _vA )
			.addScaledVector( _vDirAT, len1 * cosAlpha )
			.addScaledVector( _vBendDir, len1 * sinAlpha );

		_vCNew.copy( _vA )
			.addScaledVector( _vDirAT, dist );

		// Plane normal for deterministic anti-parallel fallbacks
		_vAxis.crossVectors( _vDirAT, _vBendDir );

		if ( _vAxis.lengthSq() > 1e-10 ) {

			_vAxis.normalize();

		} else {

			_findOrthogonalUnitVector( _vDirAT, _vAxis );

		}

		// Apply solved world direction to root (full solve first, then blend weight cleanly)
		_vDirNew.subVectors( _vBNew, _vA ).normalize();
		_applyWorldDirectionToBone( root, mid, _vDirNew, _vAxis, 1, _qRootOrig );

		// Apply solved world direction to mid
		_vDirNew.subVectors( _vCNew, _vBNew ).normalize();
		_applyWorldDirectionToBone( mid, end, _vDirNew, _vAxis, 1, _qMidOrig );

		// Optional world-space orientation target for end joint
		if ( this.endRotationTarget !== null ) {

			if ( end.parent ) {

				_getWorldQuaternionFast( end.parent, _qParentWorld );
				_qParentInv.copy( _qParentWorld ).invert();
				_qLocalNew.copy( _qParentInv ).multiply( this.endRotationTarget ).normalize();

			} else {

				_qLocalNew.copy( this.endRotationTarget ).normalize();

			}

			end.quaternion.copy( _qLocalNew );

		}

		// Blend final local quaternions by solver weight
		if ( weight < 1 ) {

			_qRootOrig.slerp( root.quaternion, weight );
			root.quaternion.copy( _qRootOrig );

			_qMidOrig.slerp( mid.quaternion, weight );
			mid.quaternion.copy( _qMidOrig );

			if ( this.endRotationTarget !== null ) {

				_qEndOrig.slerp( end.quaternion, weight );
				end.quaternion.copy( _qEndOrig );

			}

		}

		root.updateMatrixWorld( true );

		return this;

	}

}

/**
 * Forward And Backward Reaching Inverse Kinematics (FABRIK) solver for arbitrary-length bone chains.
 *
 * Iteratively solves joint world positions while preserving exact bone lengths, optionally
 * applying per-joint cone angle limits (`maxAngle`) and pole-plane biasing (`poleTarget`),
 * then writes back cleanly to local bone `quaternion` transforms.
 *
 * @three_import import { FABRIKSolver } from 'three/addons/animation/IKRig.js';
 */
class FABRIKSolver {

	/**
	 * Constructs a new FABRIK multi-joint IK solver.
	 *
	 * Accepts either a configuration object `{ bones, target, ... }` or
	 * positional arguments `( bones, target, options )`.
	 *
	 * @param {(Array<Object3D>|Object)} bonesOrConfig - Ordered bone chain `[root, ..., end]` or configuration object.
	 * @param {(Vector3|Object3D)} [target] - World-space target position or Object3D.
	 * @param {Object} [options={}] - Optional solver parameters when using positional arguments.
	 */
	constructor( bonesOrConfig, target, options = {} ) {

		let cfg;

		if ( bonesOrConfig && ! Array.isArray( bonesOrConfig ) && bonesOrConfig.bones ) {

			cfg = bonesOrConfig;

		} else {

			cfg = {
				bones: bonesOrConfig || [],
				target,
				...options
			};

		}

		/**
		 * Ordered chain of joints from root (`bones[0]`) to end effector (`bones[bones.length - 1]`).
		 *
		 * @type {Array<Object3D>}
		 */
		this.bones = cfg.bones;

		/**
		 * World-space IK target (`Vector3` or `Object3D`).
		 *
		 * @type {(Vector3|Object3D)}
		 */
		this.target = cfg.target ?? new Vector3();

		/**
		 * Maximum FABRIK forward/backward iterations per solve.
		 *
		 * @type {number}
		 * @default 15
		 */
		this.maxIterations = cfg.maxIterations ?? 15;

		/**
		 * End-effector convergence distance threshold.
		 *
		 * @type {number}
		 * @default 1e-4
		 */
		this.tolerance = cfg.tolerance ?? 1e-4;

		/**
		 * Solver blend weight in `[0, 1]`.
		 *
		 * @type {number}
		 * @default 1
		 */
		this.weight = cfg.weight ?? 1;

		/**
		 * Optional cone angle limit in radians — either a uniform scalar for all joints
		 * or an array of per-joint limits (`null`/`undefined` entries are unconstrained).
		 *
		 * @type {?(number|Array<?number>)}
		 */
		this.maxAngle = cfg.maxAngle ?? cfg.maxAngles ?? null;

		/**
		 * Optional world-space pole target (`Vector3` or `Object3D`) biasing intermediate joints.
		 *
		 * @type {?(Vector3|Object3D)}
		 */
		this.poleTarget = cfg.poleTarget ?? null;

		/**
		 * Whether this solver is active.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.enabled = cfg.enabled ?? true;

		// Pre-allocated solver buffers to avoid per-frame allocations
		this._positions = [];
		this._lengths = [];
		this._refDirs = [];
		this._origQuats = [];
		this._rootPos = new Vector3();
		this._rootRestDirLocal = new Vector3( 0, 1, 0 );
		this._hasRootRestDir = false;

		this._syncBuffers();

	}

	_syncBuffers() {

		const n = this.bones.length;

		while ( this._positions.length < n ) {

			this._positions.push( new Vector3() );

		}

		this._positions.length = n;

		const segCount = Math.max( 0, n - 1 );

		while ( this._refDirs.length < segCount ) {

			this._refDirs.push( new Vector3() );
			this._origQuats.push( new Quaternion() );

		}

		this._refDirs.length = segCount;
		this._origQuats.length = segCount;
		this._lengths.length = segCount;

		if ( ! this._hasRootRestDir && n >= 2 ) {

			const root = this.bones[ 0 ];
			const next = this.bones[ 1 ];
			root.updateWorldMatrix( true, true );
			_vA.setFromMatrixPosition( root.matrixWorld );
			_vB.setFromMatrixPosition( next.matrixWorld );
			_vDirCur.subVectors( _vB, _vA );

			if ( _vDirCur.lengthSq() > 1e-12 ) {

				_vDirCur.normalize();

				if ( root.parent ) {

					_getWorldQuaternionFast( root.parent, _qParentWorld );
					_qParentInv.copy( _qParentWorld ).invert();
					this._rootRestDirLocal.copy( _vDirCur ).applyQuaternion( _qParentInv ).normalize();

				} else {

					this._rootRestDirLocal.copy( _vDirCur );

				}

				this._hasRootRestDir = true;

			}

		}

	}

	_getJointMaxAngle( index ) {

		const limit = this.maxAngle;

		if ( limit === null || limit === undefined ) return null;

		if ( Array.isArray( limit ) ) {

			const val = limit[ index ];
			return ( typeof val === 'number' && val >= 0 ) ? val : null;

		}

		if ( typeof limit === 'number' && limit >= 0 ) {

			return limit;

		}

		return null;

	}

	/**
	 * Runs FABRIK iterations and updates bone quaternions cleanly in local space.
	 *
	 * @return {FABRIKSolver} A reference to this instance.
	 */
	solve() {

		const bones = this.bones;
		const n = bones.length;

		if ( ! this.enabled || this.weight <= 0 || n < 2 ) {

			return this;

		}

		this._syncBuffers();

		const weight = MathUtils.clamp( this.weight, 0, 1 );
		const positions = this._positions;
		const lengths = this._lengths;
		const refDirs = this._refDirs;
		const origQuats = this._origQuats;

		bones[ 0 ].updateWorldMatrix( true, true );

		for ( let i = 0; i < n; i ++ ) {

			positions[ i ].setFromMatrixPosition( bones[ i ].matrixWorld );

		}

		this._rootPos.copy( positions[ 0 ] );

		let totalLength = 0;

		for ( let i = 0; i < n - 1; i ++ ) {

			origQuats[ i ].copy( bones[ i ].quaternion );
			_vDirCur.subVectors( positions[ i + 1 ], positions[ i ] );
			const len = _vDirCur.length();
			lengths[ i ] = len;
			totalLength += len;

			if ( len > 1e-8 ) {

				refDirs[ i ].copy( _vDirCur ).divideScalar( len );

			} else {

				refDirs[ i ].set( 0, 1, 0 );

			}

		}

		if ( totalLength < 1e-8 ) {

			return this;

		}

		// Compute drift-free root cone reference direction in world space
		if ( bones[ 0 ].parent ) {

			_getWorldQuaternionFast( bones[ 0 ].parent, _qParentWorld );
			_vDirCur.copy( this._rootRestDirLocal ).applyQuaternion( _qParentWorld ).normalize();
			refDirs[ 0 ].copy( _vDirCur );

		} else {

			refDirs[ 0 ].copy( this._rootRestDirLocal );

		}

		_readWorldPosition( this.target, _vT );
		_vDirAT.subVectors( _vT, this._rootPos );
		const distToTarget = _vDirAT.length();

		if ( distToTarget > 1e-8 ) {

			_vDirAT.divideScalar( distToTarget );

		} else {

			_vDirAT.copy( refDirs[ 0 ] );

		}

		// Determine pole bend direction perpendicular to root -> target if poleTarget is provided
		let hasPoleDir = false;

		if ( this.poleTarget !== null ) {

			_readWorldPosition( this.poleTarget, _vPole );
			_vBendDir.subVectors( _vPole, this._rootPos );
			_vBendDir.addScaledVector( _vDirAT, - _vBendDir.dot( _vDirAT ) );

			if ( _vBendDir.lengthSq() > 1e-10 ) {

				_vBendDir.normalize();
				hasPoleDir = true;

			}

		}

		// Break exact straight-line collinearity when target is within reach
		if ( n >= 3 && distToTarget < totalLength - 1e-5 ) {

			let maxPerpSq = 0;

			for ( let i = 1; i < n - 1; i ++ ) {

				_vPerp.subVectors( positions[ i ], this._rootPos );
				_vPerp.addScaledVector( _vDirAT, - _vPerp.dot( _vDirAT ) );
				const dSq = _vPerp.lengthSq();
				if ( dSq > maxPerpSq ) maxPerpSq = dSq;

			}

			if ( maxPerpSq < 1e-6 ) {

				if ( hasPoleDir ) {

					_vAxis.copy( _vBendDir );

				} else {

					_findOrthogonalUnitVector( _vDirAT, _vAxis );

				}

				const nudgeScale = totalLength * 0.1;

				for ( let i = 1; i < n - 1; i ++ ) {

					const factor = Math.sin( ( i / ( n - 1 ) ) * Math.PI );
					positions[ i ].addScaledVector( _vAxis, factor * nudgeScale );

				}

			}

		}

		const toleranceSq = this.tolerance * this.tolerance;
		const maxIter = Math.max( 1, this.maxIterations );

		for ( let iter = 0; iter < maxIter; iter ++ ) {

			// Rotate intermediate joints into the pole half-plane while preserving radial distance
			if ( hasPoleDir && n >= 3 ) {

				for ( let i = 1; i < n - 1; i ++ ) {

					_vPerp.subVectors( positions[ i ], this._rootPos );
					const along = _vPerp.dot( _vDirAT );
					_vPerp.addScaledVector( _vDirAT, - along );
					const radial = _vPerp.length();

					if ( radial > 1e-8 ) {

						positions[ i ].copy( this._rootPos )
							.addScaledVector( _vDirAT, along )
							.addScaledVector( _vBendDir, radial );

					}

				}

			}

			// Backward reaching: place end effector at target and pull joints backward
			positions[ n - 1 ].copy( _vT );

			for ( let i = n - 2; i >= 0; i -- ) {

				_vDirNew.subVectors( positions[ i ], positions[ i + 1 ] );
				const len = _vDirNew.length();

				if ( len > 1e-8 ) {

					_vDirNew.divideScalar( len );

				} else {

					_vDirNew.copy( refDirs[ i ] ).negate();

				}

				positions[ i ].copy( positions[ i + 1 ] ).addScaledVector( _vDirNew, lengths[ i ] );

			}

			// Forward reaching: anchor root and push joints forward with optional cone limits
			positions[ 0 ].copy( this._rootPos );

			for ( let i = 0; i < n - 1; i ++ ) {

				_vDirNew.subVectors( positions[ i + 1 ], positions[ i ] );
				const len = _vDirNew.length();

				if ( len > 1e-8 ) {

					_vDirNew.divideScalar( len );

				} else {

					_vDirNew.copy( refDirs[ i ] );

				}

				const limit = this._getJointMaxAngle( i );

				if ( limit !== null ) {

					if ( i === 0 ) {

						_vAxis.copy( refDirs[ 0 ] );

					} else {

						_vAxis.subVectors( positions[ i ], positions[ i - 1 ] );

						if ( _vAxis.lengthSq() > 1e-12 ) {

							_vAxis.normalize();

						} else {

							_vAxis.copy( refDirs[ i - 1 ] );

						}

					}

					_clampDirectionToCone( _vDirNew, _vAxis, limit );

				}

				positions[ i + 1 ].copy( positions[ i ] ).addScaledVector( _vDirNew, lengths[ i ] );

			}

			if ( positions[ n - 1 ].distanceToSquared( _vT ) <= toleranceSq ) {

				break;

			}

		}

		// Write solved directions back to bone local quaternions (preserving bone lengths)
		for ( let i = 0; i < n - 1; i ++ ) {

			_vDirNew.subVectors( positions[ i + 1 ], positions[ i ] );

			if ( _vDirNew.lengthSq() < 1e-12 ) continue;

			_vDirNew.normalize();
			_applyWorldDirectionToBone( bones[ i ], bones[ i + 1 ], _vDirNew, null, weight, origQuats[ i ] );

		}

		return this;

	}

}

/**
 * Manages an ordered list of IK solvers (`TwoBoneIKSolver`, `FABRIKSolver`, or custom solvers)
 * and evaluates them deterministically via {@link IKRig#solve}.
 *
 * @three_import import { IKRig } from 'three/addons/animation/IKRig.js';
 */
class IKRig {

	/**
	 * Constructs a new IK rig container.
	 *
	 * @param {Array<Object>} [solvers=[]] - Optional initial list of IK solvers.
	 */
	constructor( solvers = [] ) {

		/**
		 * Ordered list of IK solvers evaluated during {@link IKRig#solve}.
		 *
		 * @type {Array<Object>}
		 */
		this.solvers = solvers.slice();

	}

	/**
	 * Appends an IK solver to the rig.
	 *
	 * @param {Object} solver - A solver implementing `.solve()`.
	 * @return {IKRig} A reference to this instance.
	 */
	add( solver ) {

		this.solvers.push( solver );

		return this;

	}

	/**
	 * Removes a solver from the rig.
	 *
	 * @param {Object} solver - The solver instance to remove.
	 * @return {IKRig} A reference to this instance.
	 */
	remove( solver ) {

		const index = this.solvers.indexOf( solver );

		if ( index !== - 1 ) {

			this.solvers.splice( index, 1 );

		}

		return this;

	}

	/**
	 * Removes all solvers from the rig.
	 *
	 * @return {IKRig} A reference to this instance.
	 */
	clear() {

		this.solvers.length = 0;

		return this;

	}

	/**
	 * Evaluates all enabled solvers in registration order.
	 *
	 * @return {IKRig} A reference to this instance.
	 */
	solve() {

		const solvers = this.solvers;

		for ( let i = 0, n = solvers.length; i < n; i ++ ) {

			const solver = solvers[ i ];

			if ( solver && solver.enabled !== false ) {

				solver.solve();

			}

		}

		return this;

	}

}

export { TwoBoneIKSolver, FABRIKSolver, IKRig };
