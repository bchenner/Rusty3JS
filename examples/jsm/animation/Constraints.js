import {
	MathUtils,
	Matrix3,
	Matrix4,
	Quaternion,
	Vector3
} from 'three';
import { TreeRaycaster } from '../utils/TreeRaycaster.js';

const _vObjPos = /*@__PURE__*/ new Vector3();
const _vTargetPos = /*@__PURE__*/ new Vector3();
const _vAimWorld = /*@__PURE__*/ new Vector3();
const _vUpWorld = /*@__PURE__*/ new Vector3();
const _vXw = /*@__PURE__*/ new Vector3();
const _vYw = /*@__PURE__*/ new Vector3();
const _vXl = /*@__PURE__*/ new Vector3();
const _vYl = /*@__PURE__*/ new Vector3();
const _vZl = /*@__PURE__*/ new Vector3();
const _vTmpPos = /*@__PURE__*/ new Vector3();
const _vTmpScale = /*@__PURE__*/ new Vector3();
const _vPosBlend = /*@__PURE__*/ new Vector3();
const _vScaleBlend = /*@__PURE__*/ new Vector3();
const _vOrigPos = /*@__PURE__*/ new Vector3();
const _vOrigScale = /*@__PURE__*/ new Vector3();
const _vParentScale = /*@__PURE__*/ new Vector3();
const _vRayOrigin = /*@__PURE__*/ new Vector3();
const _vRayDown = /*@__PURE__*/ new Vector3( 0, - 1, 0 );
const _vGroundNormal = /*@__PURE__*/ new Vector3();
const _vFootUpWorld = /*@__PURE__*/ new Vector3();

const _qWorldTarget = /*@__PURE__*/ new Quaternion();
const _qLocalTarget = /*@__PURE__*/ new Quaternion();
const _qParentWorld = /*@__PURE__*/ new Quaternion();
const _qParentInv = /*@__PURE__*/ new Quaternion();
const _qUpObj = /*@__PURE__*/ new Quaternion();
const _qTmp = /*@__PURE__*/ new Quaternion();
const _qBlend = /*@__PURE__*/ new Quaternion();
const _qOrig = /*@__PURE__*/ new Quaternion();
const _qTilt = /*@__PURE__*/ new Quaternion();

const _mTargetWorld = /*@__PURE__*/ new Matrix4();
const _mLocalBasis = /*@__PURE__*/ new Matrix4();
const _mWorldRot = /*@__PURE__*/ new Matrix4();
const _mCandidate = /*@__PURE__*/ new Matrix4();
const _mParentInv = /*@__PURE__*/ new Matrix4();
const _mNormal = /*@__PURE__*/ new Matrix3();

function _readWorldPosition( source, out ) {

	if ( source.isObject3D ) {

		source.updateWorldMatrix( true, false );
		return out.setFromMatrixPosition( source.matrixWorld );

	}

	return out.copy( source );

}

function _buildOrthonormalBasis( zAxis, upHint, xOut, yOut, zOut ) {

	zOut.copy( zAxis ).normalize();
	xOut.crossVectors( upHint, zOut );

	if ( xOut.lengthSq() < 1e-10 ) {

		if ( Math.abs( zOut.x ) < 0.9 ) {

			xOut.set( 1, 0, 0 ).cross( zOut );

		} else {

			xOut.set( 0, 0, 1 ).cross( zOut );

		}

	}

	xOut.normalize();
	yOut.crossVectors( zOut, xOut ).normalize();

}

/**
 * Aims an object's local `aimAxis` toward a world-space `target` (`Object3D` or `Vector3`),
 * aligning its local `upAxis` with `worldUpVector` or `worldUpObject`.
 *
 * Supports blend `weight` in `[0, 1]` and optional angular clamping (`maxAngle` in radians)
 * relative to the object's pre-constraint orientation.
 *
 * @three_import import { AimConstraint } from 'three/addons/animation/Constraints.js';
 */
class AimConstraint {

	/**
	 * Constructs a new aim constraint.
	 *
	 * Accepts either a configuration object `{ object, target, ... }` or
	 * positional arguments `( object, target, options )`.
	 *
	 * @param {(Object3D|Object)} objectOrConfig - Constrained object or configuration object.
	 * @param {(Object3D|Vector3)} [target] - Aim target (`Object3D` or world-space `Vector3`).
	 * @param {Object} [options={}] - Optional parameters when using positional arguments.
	 */
	constructor( objectOrConfig, target, options = {} ) {

		let cfg;

		if ( objectOrConfig && ! objectOrConfig.isObject3D && objectOrConfig.object ) {

			cfg = objectOrConfig;

		} else {

			cfg = {
				object: objectOrConfig,
				target,
				...options
			};

		}

		/**
		 * The object whose orientation is constrained.
		 *
		 * @type {Object3D}
		 */
		this.object = cfg.object;

		/**
		 * Target `Object3D` or world-space `Vector3` to aim toward.
		 *
		 * @type {(Object3D|Vector3)}
		 */
		this.target = cfg.target ?? new Vector3();

		/**
		 * Local axis of `object` that should point toward `target`.
		 *
		 * @type {Vector3}
		 * @default (0, 0, 1)
		 */
		this.aimAxis = cfg.aimAxis ? cfg.aimAxis.clone() : new Vector3( 0, 0, 1 );

		/**
		 * Local up axis of `object`.
		 *
		 * @type {Vector3}
		 * @default (0, 1, 0)
		 */
		this.upAxis = cfg.upAxis ? cfg.upAxis.clone() : new Vector3( 0, 1, 0 );

		/**
		 * World up reference vector (or local axis of `worldUpObject` when set).
		 *
		 * @type {Vector3}
		 * @default (0, 1, 0)
		 */
		this.worldUpVector = cfg.worldUpVector ? cfg.worldUpVector.clone() : new Vector3( 0, 1, 0 );

		/**
		 * Optional reference object whose world orientation provides the up direction.
		 *
		 * @type {?Object3D}
		 */
		this.worldUpObject = cfg.worldUpObject ?? null;

		/**
		 * Constraint blend weight in `[0, 1]`.
		 *
		 * @type {number}
		 * @default 1
		 */
		this.weight = cfg.weight ?? 1;

		/**
		 * Optional maximum angular rotation in radians from `object`'s current orientation.
		 *
		 * @type {?number}
		 */
		this.maxAngle = cfg.maxAngle ?? null;

		/**
		 * Whether this constraint is active.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.enabled = cfg.enabled ?? true;

	}

	/**
	 * Evaluates the aim constraint and updates `object.quaternion`.
	 *
	 * @return {AimConstraint} A reference to this instance.
	 */
	update() {

		if ( ! this.enabled || this.weight <= 0 || ! this.object || ! this.target ) {

			return this;

		}

		const object = this.object;
		object.updateWorldMatrix( true, false );

		_vObjPos.setFromMatrixPosition( object.matrixWorld );
		_readWorldPosition( this.target, _vTargetPos );

		_vAimWorld.subVectors( _vTargetPos, _vObjPos );

		if ( _vAimWorld.lengthSq() < 1e-12 ) {

			return this;

		}

		_vAimWorld.normalize();

		// Resolve world up reference direction
		if ( this.worldUpObject !== null ) {

			this.worldUpObject.updateWorldMatrix( true, false );
			this.worldUpObject.matrixWorld.decompose( _vTmpPos, _qUpObj, _vTmpScale );
			_vUpWorld.copy( this.worldUpVector ).normalize().applyQuaternion( _qUpObj );

		} else {

			_vUpWorld.copy( this.worldUpVector ).normalize();

		}

		// Build world target basis and local object basis
		_buildOrthonormalBasis( _vAimWorld, _vUpWorld, _vXw, _vYw, _vAimWorld );
		_buildOrthonormalBasis( this.aimAxis, this.upAxis, _vXl, _vYl, _vZl );

		// R_world = M_targetWorld * transpose( M_localBasis )
		_mTargetWorld.makeBasis( _vXw, _vYw, _vAimWorld );
		_mLocalBasis.makeBasis( _vXl, _vYl, _vZl ).transpose();
		_mWorldRot.multiplyMatrices( _mTargetWorld, _mLocalBasis );

		_qWorldTarget.setFromRotationMatrix( _mWorldRot ).normalize();

		// Convert into parent local space
		if ( object.parent ) {

			object.parent.matrixWorld.decompose( _vTmpPos, _qParentWorld, _vTmpScale );
			_qParentInv.copy( _qParentWorld ).invert();
			_qLocalTarget.copy( _qParentInv ).multiply( _qWorldTarget ).normalize();

		} else {

			_qLocalTarget.copy( _qWorldTarget );

		}

		// Optional angular deviation clamp from pre-constraint orientation
		if ( this.maxAngle !== null && this.maxAngle >= 0 ) {

			const angle = object.quaternion.angleTo( _qLocalTarget );

			if ( angle > this.maxAngle && angle > 1e-8 ) {

				_qTmp.copy( _qLocalTarget );
				_qLocalTarget.slerpQuaternions( object.quaternion, _qTmp, this.maxAngle / angle );

			}

		}

		const weight = MathUtils.clamp( this.weight, 0, 1 );

		if ( weight < 1 ) {

			object.quaternion.slerpQuaternions( object.quaternion, _qLocalTarget, weight );

		} else {

			object.quaternion.copy( _qLocalTarget );

		}

		object.updateMatrixWorld( true );

		return this;

	}

}

/**
 * Weighted multi-parent space-switching constraint for clean prop pickups,
 * handoffs, and multi-parent attachments without reparenting in the scene graph.
 *
 * @three_import import { ParentConstraint } from 'three/addons/animation/Constraints.js';
 */
class ParentConstraint {

	/**
	 * Constructs a new parent constraint.
	 *
	 * Accepts either a configuration object `{ object, ... }` or
	 * positional arguments `( object, options )`.
	 *
	 * @param {(Object3D|Object)} objectOrConfig - Constrained object or configuration object.
	 * @param {Object} [options={}] - Optional parameters when using positional arguments.
	 */
	constructor( objectOrConfig, options = {} ) {

		let cfg;

		if ( objectOrConfig && ! objectOrConfig.isObject3D && objectOrConfig.object ) {

			cfg = objectOrConfig;

		} else {

			cfg = {
				object: objectOrConfig,
				...options
			};

		}

		/**
		 * The constrained child/prop object.
		 *
		 * @type {Object3D}
		 */
		this.object = cfg.object;

		/**
		 * Registered parent space sources `{ object, weight, maintainOffset, offsetMatrix }`.
		 *
		 * @type {Array<Object>}
		 */
		this.sources = [];

		/**
		 * Global constraint weight in `[0, 1]`.
		 *
		 * @type {number}
		 * @default 1
		 */
		this.weight = cfg.weight ?? 1;

		/**
		 * Whether to constrain position.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.affectPosition = cfg.affectPosition ?? true;

		/**
		 * Whether to constrain rotation.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.affectRotation = cfg.affectRotation ?? true;

		/**
		 * Whether to constrain scale.
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.affectScale = cfg.affectScale ?? false;

		/**
		 * Whether this constraint is active.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.enabled = cfg.enabled ?? true;

	}

	/**
	 * Adds a parent source to this constraint.
	 *
	 * @param {Object3D} object3D - The parent/space source object.
	 * @param {number} [weight=1] - Influence weight for this parent source.
	 * @param {boolean} [maintainOffset=false] - If `true`, captures the current world transform offset relative to `object3D`.
	 * @return {ParentConstraint} A reference to this instance.
	 */
	addSource( object3D, weight = 1, maintainOffset = false ) {

		const offsetMatrix = new Matrix4();

		if ( maintainOffset && this.object ) {

			object3D.updateWorldMatrix( true, false );
			this.object.updateWorldMatrix( true, false );
			offsetMatrix.copy( object3D.matrixWorld ).invert().multiply( this.object.matrixWorld );

		}

		this.sources.push( {
			object: object3D,
			weight,
			maintainOffset,
			offsetMatrix
		} );

		return this;

	}

	/**
	 * Sets the weight of a registered parent source by index or Object3D reference.
	 *
	 * @param {(number|Object3D)} indexOrObject - Source index or source `Object3D`.
	 * @param {number} weight - New weight (`>= 0`).
	 * @return {ParentConstraint} A reference to this instance.
	 */
	setSourceWeight( indexOrObject, weight ) {

		if ( typeof indexOrObject === 'number' ) {

			if ( this.sources[ indexOrObject ] ) {

				this.sources[ indexOrObject ].weight = Math.max( 0, weight );

			}

		} else {

			for ( let i = 0, n = this.sources.length; i < n; i ++ ) {

				if ( this.sources[ i ].object === indexOrObject ) {

					this.sources[ i ].weight = Math.max( 0, weight );

				}

			}

		}

		return this;

	}

	/**
	 * Removes a parent source by index or Object3D reference.
	 *
	 * @param {(number|Object3D)} indexOrObject - Source index or source `Object3D`.
	 * @return {ParentConstraint} A reference to this instance.
	 */
	removeSource( indexOrObject ) {

		if ( typeof indexOrObject === 'number' ) {

			if ( indexOrObject >= 0 && indexOrObject < this.sources.length ) {

				this.sources.splice( indexOrObject, 1 );

			}

		} else {

			const index = this.sources.findIndex( ( s ) => s.object === indexOrObject );

			if ( index !== - 1 ) {

				this.sources.splice( index, 1 );

			}

		}

		return this;

	}

	/**
	 * Removes all registered parent sources.
	 *
	 * @return {ParentConstraint} A reference to this instance.
	 */
	clearSources() {

		this.sources.length = 0;

		return this;

	}

	/**
	 * Evaluates the weighted blend of all active parent sources and updates `object`.
	 *
	 * @return {ParentConstraint} A reference to this instance.
	 */
	update() {

		if ( ! this.enabled || this.weight <= 0 || ! this.object || this.sources.length === 0 ) {

			return this;

		}

		const sources = this.sources;
		let totalWeight = 0;

		for ( let i = 0, n = sources.length; i < n; i ++ ) {

			if ( sources[ i ].weight > 0 ) {

				totalWeight += sources[ i ].weight;

			}

		}

		if ( totalWeight <= 1e-8 ) {

			return this;

		}

		const object = this.object;
		object.updateWorldMatrix( true, false );
		object.matrixWorld.decompose( _vOrigPos, _qOrig, _vOrigScale );

		_vPosBlend.set( 0, 0, 0 );
		_vScaleBlend.set( 0, 0, 0 );

		let accumRotWeight = 0;
		let firstActive = true;

		for ( let i = 0, n = sources.length; i < n; i ++ ) {

			const src = sources[ i ];

			if ( src.weight <= 0 || ! src.object ) continue;

			const w = src.weight / totalWeight;
			src.object.updateWorldMatrix( true, false );

			_mCandidate.multiplyMatrices( src.object.matrixWorld, src.offsetMatrix );
			_mCandidate.decompose( _vTmpPos, _qTmp, _vTmpScale );

			_vPosBlend.addScaledVector( _vTmpPos, w );
			_vScaleBlend.addScaledVector( _vTmpScale, w );

			if ( firstActive ) {

				_qBlend.copy( _qTmp );
				accumRotWeight = w;
				firstActive = false;

			} else {

				if ( _qBlend.dot( _qTmp ) < 0 ) {

					_qTmp.set( - _qTmp.x, - _qTmp.y, - _qTmp.z, - _qTmp.w );

				}

				accumRotWeight += w;
				_qBlend.slerp( _qTmp, w / accumRotWeight );

			}

		}

		_qBlend.normalize();

		// Smooth blend when total source weight is in (0, 1) or global weight < 1
		const effectiveBlend = MathUtils.clamp( this.weight, 0, 1 ) * Math.min( 1, totalWeight );

		if ( effectiveBlend < 1 ) {

			_vPosBlend.lerpVectors( _vOrigPos, _vPosBlend, effectiveBlend );
			_qTmp.copy( _qBlend );
			_qBlend.slerpQuaternions( _qOrig, _qTmp, effectiveBlend );
			_vScaleBlend.lerpVectors( _vOrigScale, _vScaleBlend, effectiveBlend );

		}

		// Convert world transform into parent's local space
		if ( object.parent ) {

			object.parent.updateWorldMatrix( true, false );

			if ( this.affectPosition ) {

				_mParentInv.copy( object.parent.matrixWorld ).invert();
				object.position.copy( _vPosBlend ).applyMatrix4( _mParentInv );

			}

			if ( this.affectRotation || this.affectScale ) {

				object.parent.matrixWorld.decompose( _vTmpPos, _qParentWorld, _vParentScale );

				if ( this.affectRotation ) {

					_qParentInv.copy( _qParentWorld ).invert();
					object.quaternion.copy( _qParentInv ).multiply( _qBlend ).normalize();

				}

				if ( this.affectScale ) {

					object.scale.set(
						Math.abs( _vParentScale.x ) > 1e-8 ? _vScaleBlend.x / _vParentScale.x : _vScaleBlend.x,
						Math.abs( _vParentScale.y ) > 1e-8 ? _vScaleBlend.y / _vParentScale.y : _vScaleBlend.y,
						Math.abs( _vParentScale.z ) > 1e-8 ? _vScaleBlend.z / _vParentScale.z : _vScaleBlend.z
					);

				}

			}

		} else {

			if ( this.affectPosition ) object.position.copy( _vPosBlend );
			if ( this.affectRotation ) object.quaternion.copy( _qBlend );
			if ( this.affectScale ) object.scale.copy( _vScaleBlend );

		}

		object.updateMatrixWorld( true );

		return this;

	}

}

/**
 * Grounds a foot bone or foot IK target against a horizontal `floorY` plane or
 * raycasted `colliders` meshes, with world-space anti-sliding pin locking
 * (`lockWeight` + `pinPosition`) and optional surface-normal ankle tilt alignment.
 *
 * @three_import import { FootLockConstraint } from 'three/addons/animation/Constraints.js';
 */
class FootLockConstraint {

	/**
	 * Constructs a new foot-lock grounding constraint.
	 *
	 * Accepts either a configuration object `{ object, ... }` or
	 * positional arguments `( object, options )`.
	 *
	 * @param {(Object3D|Object)} objectOrConfig - Foot bone/IK target or configuration object.
	 * @param {Object} [options={}] - Optional parameters when using positional arguments.
	 */
	constructor( objectOrConfig, options = {} ) {

		let cfg;

		if ( objectOrConfig && ! objectOrConfig.isObject3D && objectOrConfig.object ) {

			cfg = objectOrConfig;

		} else {

			cfg = {
				object: objectOrConfig,
				...options
			};

		}

		/**
		 * Foot bone or foot IK target object.
		 *
		 * @type {Object3D}
		 */
		this.object = cfg.object;

		/**
		 * Fallback horizontal ground elevation in world space (set `null` to disable fallback).
		 *
		 * @type {?number}
		 * @default 0
		 */
		this.floorY = cfg.floorY !== undefined ? cfg.floorY : 0;

		/**
		 * Optional array of collider meshes/groups to raycast downward against.
		 *
		 * @type {Array<Object3D>}
		 */
		this.colliders = cfg.colliders ?? [];

		/**
		 * Height above the foot's world Y where the downward ground ray starts.
		 *
		 * @type {number}
		 * @default 1.0
		 */
		this.rayHeight = cfg.rayHeight ?? 1.0;

		/**
		 * Maximum downward raycast length.
		 *
		 * @type {number}
		 * @default 4.0
		 */
		this.rayDistance = cfg.rayDistance ?? 4.0;

		/**
		 * Ankle height offset above the ground contact surface.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.footHeight = cfg.footHeight ?? 0;

		/**
		 * Foot-plant lock blend weight in `[0, 1]` to prevent foot sliding.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.lockWeight = cfg.lockWeight ?? 0;

		/**
		 * World-space position to pin the foot toward when `lockWeight > 0`.
		 * Auto-captured on first lock if left `null`.
		 *
		 * @type {?Vector3}
		 */
		this.pinPosition = cfg.pinPosition ? cfg.pinPosition.clone() : null;

		/**
		 * Whether to tilt the foot/ankle orientation to align with the ground surface normal.
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.alignNormal = cfg.alignNormal ?? false;

		/**
		 * Local up axis of the foot aligned to the ground normal when `alignNormal` is enabled.
		 *
		 * @type {Vector3}
		 * @default (0, 1, 0)
		 */
		this.upAxis = cfg.upAxis ? cfg.upAxis.clone() : new Vector3( 0, 1, 0 );

		/**
		 * Blend weight for normal tilt alignment in `[0, 1]`.
		 *
		 * @type {number}
		 * @default 1
		 */
		this.normalWeight = cfg.normalWeight ?? 1;

		/**
		 * Overall constraint weight in `[0, 1]`.
		 *
		 * @type {number}
		 * @default 1
		 */
		this.weight = cfg.weight ?? 1;

		/**
		 * Whether this constraint is active.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.enabled = cfg.enabled ?? true;

		/**
		 * Whether the foot was in ground contact on the most recent {@link FootLockConstraint#update}.
		 *
		 * @type {boolean}
		 */
		this.isGrounded = false;

		/**
		 * Most recently detected world ground Y (`null` if no surface was found).
		 *
		 * @type {?number}
		 */
		this.lastGroundY = null;

		/**
		 * Most recently detected world ground surface normal.
		 *
		 * @type {Vector3}
		 */
		this.lastGroundNormal = new Vector3( 0, 1, 0 );

		this._raycaster = new TreeRaycaster();

	}

	/**
	 * Captures the foot's current world position into {@link FootLockConstraint#pinPosition}.
	 *
	 * @param {Vector3} [position] - Optional explicit world position to store as pin target.
	 * @return {FootLockConstraint} A reference to this instance.
	 */
	capturePin( position ) {

		if ( ! this.pinPosition ) {

			this.pinPosition = new Vector3();

		}

		if ( position ) {

			this.pinPosition.copy( position );

		} else if ( this.object ) {

			this.object.updateWorldMatrix( true, false );
			this.pinPosition.setFromMatrixPosition( this.object.matrixWorld );

		}

		return this;

	}

	/**
	 * Releases the active foot pin and resets `lockWeight` to `0`.
	 *
	 * @return {FootLockConstraint} A reference to this instance.
	 */
	releasePin() {

		this.pinPosition = null;
		this.lockWeight = 0;

		return this;

	}

	/**
	 * Evaluates foot grounding, anti-sliding pinning, and optional ankle tilt alignment.
	 *
	 * @return {FootLockConstraint} A reference to this instance.
	 */
	update() {

		if ( ! this.enabled || this.weight <= 0 || ! this.object ) {

			return this;

		}

		const object = this.object;
		const weight = MathUtils.clamp( this.weight, 0, 1 );
		const lw = MathUtils.clamp( this.lockWeight, 0, 1 );

		object.updateWorldMatrix( true, false );
		object.matrixWorld.decompose( _vOrigPos, _qOrig, _vOrigScale );

		_vTargetPos.copy( _vOrigPos );

		// Apply world-space anti-sliding pin when lockWeight > 0
		if ( lw > 0 ) {

			if ( this.pinPosition === null ) {

				this.pinPosition = _vOrigPos.clone();

			}

			_vTargetPos.lerp( this.pinPosition, lw );

		}

		// Detect ground surface via raycasted colliders or floorY fallback
		let groundY = null;
		_vGroundNormal.set( 0, 1, 0 );

		if ( this.colliders && this.colliders.length > 0 ) {

			for ( let i = 0, n = this.colliders.length; i < n; i ++ ) {

				this.colliders[ i ].updateMatrixWorld();

			}

			_vRayOrigin.set( _vTargetPos.x, _vTargetPos.y + this.rayHeight, _vTargetPos.z );
			this._raycaster.set( _vRayOrigin, _vRayDown );
			this._raycaster.near = 0;
			this._raycaster.far = this.rayDistance;

			const hits = this._raycaster.intersectObjects( this.colliders, true );

			if ( hits.length > 0 ) {

				const hit = hits[ 0 ];
				groundY = hit.point.y;

				if ( hit.face ) {

					_mNormal.getNormalMatrix( hit.object.matrixWorld );
					_vGroundNormal.copy( hit.face.normal ).applyMatrix3( _mNormal ).normalize();

					if ( _vGroundNormal.y < 0 ) {

						_vGroundNormal.negate();

					}

				}

			}

		}

		if ( groundY === null && this.floorY !== null && this.floorY !== undefined ) {

			groundY = this.floorY;
			_vGroundNormal.set( 0, 1, 0 );

		}

		this.lastGroundY = groundY;
		this.lastGroundNormal.copy( _vGroundNormal );

		if ( groundY !== null ) {

			const minY = groundY + this.footHeight;

			if ( lw > 0 ) {

				_vTargetPos.y = MathUtils.lerp( _vTargetPos.y, minY, lw );

			}

			if ( _vTargetPos.y < minY ) {

				_vTargetPos.y = minY;

			}

			this.isGrounded = _vTargetPos.y <= minY + 1e-4;

		} else {

			this.isGrounded = false;

		}

		// Blend final world position by overall constraint weight
		_vPosBlend.lerpVectors( _vOrigPos, _vTargetPos, weight );

		if ( object.parent ) {

			object.parent.updateWorldMatrix( true, false );
			_mParentInv.copy( object.parent.matrixWorld ).invert();
			object.position.copy( _vPosBlend ).applyMatrix4( _mParentInv );

		} else {

			object.position.copy( _vPosBlend );

		}

		// Optional ankle tilt alignment to detected surface normal
		if ( this.alignNormal && groundY !== null ) {

			const nw = MathUtils.clamp( this.normalWeight * weight, 0, 1 );

			if ( nw > 0 ) {

				_vFootUpWorld.copy( this.upAxis ).normalize().applyQuaternion( _qOrig );
				_qTilt.setFromUnitVectors( _vFootUpWorld, _vGroundNormal );
				_qWorldTarget.copy( _qOrig ).premultiply( _qTilt ).normalize();
				_qBlend.slerpQuaternions( _qOrig, _qWorldTarget, nw );

				if ( object.parent ) {

					object.parent.matrixWorld.decompose( _vTmpPos, _qParentWorld, _vTmpScale );
					_qParentInv.copy( _qParentWorld ).invert();
					object.quaternion.copy( _qParentInv ).multiply( _qBlend ).normalize();

				} else {

					object.quaternion.copy( _qBlend );

				}

			}

		}

		object.updateMatrixWorld( true );

		return this;

	}

}

/**
 * Evaluates an ordered stack of animation constraints deterministically.
 *
 * @three_import import { ConstraintStack } from 'three/addons/animation/Constraints.js';
 */
class ConstraintStack {

	/**
	 * Constructs a new constraint stack.
	 *
	 * @param {Array<Object>} [constraints=[]] - Optional initial constraints list.
	 */
	constructor( constraints = [] ) {

		/**
		 * Ordered list of constraints evaluated during {@link ConstraintStack#evaluate}.
		 *
		 * @type {Array<Object>}
		 */
		this.constraints = constraints.slice();

	}

	/**
	 * Appends a constraint to the stack.
	 *
	 * @param {Object} constraint - A constraint implementing `.update()`.
	 * @return {ConstraintStack} A reference to this instance.
	 */
	add( constraint ) {

		this.constraints.push( constraint );

		return this;

	}

	/**
	 * Removes a constraint from the stack.
	 *
	 * @param {Object} constraint - The constraint instance to remove.
	 * @return {ConstraintStack} A reference to this instance.
	 */
	remove( constraint ) {

		const index = this.constraints.indexOf( constraint );

		if ( index !== - 1 ) {

			this.constraints.splice( index, 1 );

		}

		return this;

	}

	/**
	 * Removes all constraints from the stack.
	 *
	 * @return {ConstraintStack} A reference to this instance.
	 */
	clear() {

		this.constraints.length = 0;

		return this;

	}

	/**
	 * Evaluates all enabled constraints in registration order.
	 *
	 * @return {ConstraintStack} A reference to this instance.
	 */
	evaluate() {

		const constraints = this.constraints;

		for ( let i = 0, n = constraints.length; i < n; i ++ ) {

			const c = constraints[ i ];

			if ( c && c.enabled !== false ) {

				c.update();

			}

		}

		return this;

	}

	/**
	 * Alias for {@link ConstraintStack#evaluate}.
	 *
	 * @return {ConstraintStack} A reference to this instance.
	 */
	update() {

		return this.evaluate();

	}

}

export { AimConstraint, ParentConstraint, FootLockConstraint, ConstraintStack };
