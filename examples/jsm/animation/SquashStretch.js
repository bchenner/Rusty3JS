import {
	Box3,
	MathUtils,
	Matrix4,
	Quaternion,
	Vector3
} from 'three';

const _vAxis = /*@__PURE__*/ new Vector3();
const _vRestAxis = /*@__PURE__*/ new Vector3();
const _vDir = /*@__PURE__*/ new Vector3();
const _vOrtho = /*@__PURE__*/ new Vector3();
const _qAlign = /*@__PURE__*/ new Quaternion();
const _box = /*@__PURE__*/ new Box3();
const _childBox = /*@__PURE__*/ new Box3();
const _mChild = /*@__PURE__*/ new Matrix4();

function _setAxisVector( axis, out ) {

	if ( axis === 'x' ) return out.set( 1, 0, 0 );
	if ( axis === 'z' ) return out.set( 0, 0, 1 );
	return out.set( 0, 1, 0 );

}

function _quatFromUnitVectorsSafe( from, to, out ) {

	const dot = from.dot( to );

	if ( dot > 0.9999999 ) {

		return out.identity();

	}

	if ( dot < - 0.9999999 ) {

		if ( Math.abs( from.z ) < 0.9 ) {

			_vOrtho.set( 0, 0, 1 );

		} else {

			_vOrtho.set( 1, 0, 0 );

		}

		_vOrtho.cross( from ).normalize();
		return out.setFromAxisAngle( _vOrtho, Math.PI );

	}

	return out.setFromUnitVectors( from, to );

}

function _computeLocalMinBounds( object, out ) {

	if ( object.geometry ) {

		if ( ! object.geometry.boundingBox ) {

			object.geometry.computeBoundingBox();

		}

		if ( object.geometry.boundingBox && ! object.geometry.boundingBox.isEmpty() ) {

			return out.copy( object.geometry.boundingBox.min );

		}

	}

	// Fallback: inspect direct/nested child meshes in object-local space
	_box.makeEmpty();

	if ( object.children && object.children.length > 0 ) {

		object.traverse( ( child ) => {

			if ( child === object || ! child.geometry ) return;

			if ( ! child.geometry.boundingBox ) {

				child.geometry.computeBoundingBox();

			}

			if ( ! child.geometry.boundingBox || child.geometry.boundingBox.isEmpty() ) return;

			// Compose local matrix relative to object
			_mChild.identity();
			let node = child;

			while ( node && node !== object ) {

				node.updateMatrix();
				_mChild.premultiply( node.matrix );
				node = node.parent;

			}

			_childBox.copy( child.geometry.boundingBox ).applyMatrix4( _mChild );
			_box.union( _childBox );

		} );

	}

	if ( ! _box.isEmpty() ) {

		return out.copy( _box.min );

	}

	// Default unit-centered bounds when no geometry is present
	return out.set( - 0.5, - 0.5, - 0.5 );

}

/**
 * Volume-preserving squash & stretch and velocity-smear modifier.
 *
 * Preserves exact volume (`det(S) = sx * sy * sz === 1.0` relative to each object's
 * captured `restScale`): given stretch factor `s` along `axis` (`'x' | 'y' | 'z'`),
 * axial scale is `k = clamp( 1 + s, minScale, maxScale )` and both transverse axes
 * scale by `1 / Math.sqrt( k )`.
 *
 * Supports explicit keyframeable squash/stretch with optional `pivotBottom` floor-contact
 * compensation via {@link SquashStretchModifier#applyFactor} and procedural velocity smear
 * via {@link SquashStretchModifier#applyFromVelocity}.
 *
 * @three_import import { SquashStretchModifier } from 'three/addons/animation/SquashStretch.js';
 */
class SquashStretchModifier {

	/**
	 * Constructs a new squash & stretch modifier.
	 *
	 * @param {Object} [options={}] - Modifier configuration.
	 * @param {string} [options.axis='y'] - Default local stretch axis (`'x'`, `'y'`, or `'z'`).
	 * @param {number} [options.minScale=0.2] - Minimum clamped axial scale factor (`> 0`).
	 * @param {number} [options.maxScale=3.0] - Maximum clamped axial scale factor.
	 * @param {boolean} [options.pivotBottom=false] - Whether `applyFactor` compensates position along `axis` to keep the bottom planted.
	 * @param {?number} [options.objectHeight=null] - Optional explicit rest height along `axis` for `pivotBottom` (auto-measured from geometry when `null`).
	 * @param {?number} [options.bottomOffset=null] - Optional explicit local-space bottom coordinate along `axis` (overrides `objectHeight` and geometry bounds).
	 * @param {number} [options.sensitivity=0.15] - Default stretch-per-unit-speed factor for `applyFromVelocity`.
	 * @param {number} [options.maxStretch=1.5] - Default maximum velocity-induced stretch factor `s`.
	 * @param {boolean} [options.alignToVelocity=true] - Default velocity-alignment flag for `applyFromVelocity`.
	 */
	constructor( options = {} ) {

		/**
		 * Default local stretch axis (`'x'`, `'y'`, or `'z'`).
		 *
		 * @type {string}
		 * @default 'y'
		 */
		this.axis = options.axis ?? 'y';

		/**
		 * Minimum allowed axial scale multiplier (`> 0`).
		 *
		 * @type {number}
		 * @default 0.2
		 */
		this.minScale = options.minScale ?? 0.2;

		/**
		 * Maximum allowed axial scale multiplier.
		 *
		 * @type {number}
		 * @default 3.0
		 */
		this.maxScale = options.maxScale ?? 3.0;

		/**
		 * Whether to compensate position along `axis` to keep the bottom of the object fixed.
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.pivotBottom = options.pivotBottom ?? false;

		/**
		 * Optional explicit rest height along `axis` used for `pivotBottom` compensation.
		 *
		 * @type {?number}
		 * @default null
		 */
		this.objectHeight = options.objectHeight ?? null;

		/**
		 * Optional explicit local-space bottom coordinate along `axis`.
		 *
		 * @type {?number}
		 * @default null
		 */
		this.bottomOffset = options.bottomOffset ?? null;

		/**
		 * Default speed-to-stretch multiplier for {@link SquashStretchModifier#applyFromVelocity}.
		 *
		 * @type {number}
		 * @default 0.15
		 */
		this.sensitivity = options.sensitivity ?? 0.15;

		/**
		 * Default maximum stretch factor `s` for {@link SquashStretchModifier#applyFromVelocity}.
		 *
		 * @type {number}
		 * @default 1.5
		 */
		this.maxStretch = options.maxStretch ?? 1.5;

		/**
		 * Default velocity-alignment setting for {@link SquashStretchModifier#applyFromVelocity}.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.alignToVelocity = options.alignToVelocity ?? true;

		this._restStates = new WeakMap();

	}

	/**
	 * Captures (or recaptures) the current scale, position, quaternion, and local bounding
	 * box minimum of `object` as its rest pose.
	 *
	 * @param {Object3D} object - Target 3D object.
	 * @return {SquashStretchModifier} A reference to this instance.
	 */
	captureRest( object ) {

		if ( ! object ) return this;

		const existing = this._restStates.get( object );

		if ( existing ) {

			existing.restScale.copy( object.scale );
			existing.restPosition.copy( object.position );
			existing.restQuaternion.copy( object.quaternion );
			_computeLocalMinBounds( object, existing.restMinLocal );

		} else {

			const restMinLocal = new Vector3();
			_computeLocalMinBounds( object, restMinLocal );

			this._restStates.set( object, {
				restScale: object.scale.clone(),
				restPosition: object.position.clone(),
				restQuaternion: object.quaternion.clone(),
				restMinLocal
			} );

		}

		return this;

	}

	/**
	 * Restores `object` to its captured rest scale, position, and quaternion.
	 *
	 * @param {Object3D} object - Target 3D object.
	 * @return {SquashStretchModifier} A reference to this instance.
	 */
	reset( object ) {

		if ( ! object ) return this;

		const state = this._restStates.get( object );

		if ( state ) {

			object.scale.copy( state.restScale );
			object.position.copy( state.restPosition );
			object.quaternion.copy( state.restQuaternion );

		}

		return this;

	}

	_getOrCaptureRest( object ) {

		let state = this._restStates.get( object );

		if ( ! state ) {

			this.captureRest( object );
			state = this._restStates.get( object );

		}

		return state;

	}

	_resolveBottomMinLocal( state, axis, options ) {

		if ( options && options.bottomOffset !== undefined && options.bottomOffset !== null ) {

			return options.bottomOffset;

		}

		if ( this.bottomOffset !== null ) {

			return this.bottomOffset;

		}

		if ( options && options.objectHeight !== undefined && options.objectHeight !== null ) {

			return - options.objectHeight * 0.5;

		}

		if ( this.objectHeight !== null ) {

			return - this.objectHeight * 0.5;

		}

		return state.restMinLocal[ axis ];

	}

	_applyScale( object, state, axis, k ) {

		const invSqrtK = 1 / Math.sqrt( k );
		const rs = state.restScale;

		if ( axis === 'x' ) {

			object.scale.set( rs.x * k, rs.y * invSqrtK, rs.z * invSqrtK );

		} else if ( axis === 'z' ) {

			object.scale.set( rs.x * invSqrtK, rs.y * invSqrtK, rs.z * k );

		} else {

			object.scale.set( rs.x * invSqrtK, rs.y * k, rs.z * invSqrtK );

		}

	}

	/**
	 * Applies an explicit keyframeable volume-preserving squash (`factor < 0`) or stretch
	 * (`factor > 0`) to `object` along `axis`, with optional `pivotBottom` floor-contact
	 * compensation.
	 *
	 * @param {Object3D} object - Target 3D object.
	 * @param {number} factor - Stretch factor `s` (`0` = rest pose, `< 0` = squash, `> 0` = stretch).
	 * @param {Object} [options={}] - Optional per-call overrides.
	 * @param {string} [options.axis] - Override stretch axis (`'x'`, `'y'`, or `'z'`).
	 * @param {boolean} [options.pivotBottom] - Override floor-contact pivot compensation.
	 * @param {number} [options.objectHeight] - Optional rest height override for `pivotBottom`.
	 * @param {number} [options.bottomOffset] - Optional local-space bottom offset override for `pivotBottom`.
	 * @return {SquashStretchModifier} A reference to this instance.
	 */
	applyFactor( object, factor, options ) {

		if ( ! object ) return this;

		const state = this._getOrCaptureRest( object );
		const axis = ( options && options.axis !== undefined ) ? options.axis : this.axis;
		const pivotBottom = ( options && options.pivotBottom !== undefined ) ? options.pivotBottom : this.pivotBottom;

		const minS = Math.max( 1e-4, this.minScale );
		const maxS = Math.max( minS, this.maxScale );
		const k = MathUtils.clamp( 1 + factor, minS, maxS );

		this._applyScale( object, state, axis, k );

		if ( pivotBottom ) {

			const minLocal = this._resolveBottomMinLocal( state, axis, options );
			const delta = - minLocal * state.restScale[ axis ] * ( k - 1 );
			object.position[ axis ] = state.restPosition[ axis ] + delta;

		}

		return this;

	}

	/**
	 * Applies procedural volume-preserving velocity stretch/smear to `object` based on
	 * `velocityVec3`, optionally aligning the object's stretch axis to the direction of motion.
	 *
	 * @param {Object3D} object - Target 3D object.
	 * @param {Vector3} velocityVec3 - Instantaneous velocity vector in the object's parent space.
	 * @param {Object} [options={}] - Velocity smear options.
	 * @param {number} [options.sensitivity] - Stretch factor added per unit speed.
	 * @param {number} [options.maxStretch] - Maximum velocity-induced stretch factor `s`.
	 * @param {boolean} [options.alignToVelocity] - Whether to rotate `object` so its stretch axis aligns with `velocityVec3`.
	 * @param {string} [options.axis] - Override stretch axis (`'x'`, `'y'`, or `'z'`).
	 * @param {boolean} [options.pivotBottom=false] - Optional floor-contact compensation.
	 * @return {SquashStretchModifier} A reference to this instance.
	 */
	applyFromVelocity( object, velocityVec3, options ) {

		if ( ! object ) return this;

		const state = this._getOrCaptureRest( object );
		const axis = ( options && options.axis !== undefined ) ? options.axis : this.axis;
		const sensitivity = ( options && options.sensitivity !== undefined ) ? options.sensitivity : this.sensitivity;
		const maxStretch = ( options && options.maxStretch !== undefined ) ? options.maxStretch : this.maxStretch;
		const alignToVelocity = ( options && options.alignToVelocity !== undefined ) ? options.alignToVelocity : this.alignToVelocity;
		const pivotBottom = ( options && options.pivotBottom !== undefined ) ? options.pivotBottom : false;

		const speed = velocityVec3 ? velocityVec3.length() : 0;

		if ( speed < 1e-6 ) {

			object.scale.copy( state.restScale );

			if ( alignToVelocity ) {

				object.quaternion.copy( state.restQuaternion );

			}

			if ( pivotBottom ) {

				object.position[ axis ] = state.restPosition[ axis ];

			}

			return this;

		}

		const stretch = Math.min( Math.max( 0, speed * sensitivity ), Math.max( 0, maxStretch ) );
		const minS = Math.max( 1e-4, this.minScale );
		const maxS = Math.max( minS, this.maxScale );
		const k = MathUtils.clamp( 1 + stretch, minS, maxS );

		this._applyScale( object, state, axis, k );

		if ( alignToVelocity ) {

			_setAxisVector( axis, _vAxis );
			_vRestAxis.copy( _vAxis ).applyQuaternion( state.restQuaternion ).normalize();
			_vDir.copy( velocityVec3 ).divideScalar( speed );
			_quatFromUnitVectorsSafe( _vRestAxis, _vDir, _qAlign );
			object.quaternion.multiplyQuaternions( _qAlign, state.restQuaternion );

		}

		if ( pivotBottom ) {

			const minLocal = this._resolveBottomMinLocal( state, axis, options );
			const delta = - minLocal * state.restScale[ axis ] * ( k - 1 );
			object.position[ axis ] = state.restPosition[ axis ] + delta;

		}

		return this;

	}

}

export { SquashStretchModifier };
