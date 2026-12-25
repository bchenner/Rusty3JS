/**
 * Toggleable Deterministic 3D Collision Physics & Camera Clearance System
 * for Rusty3JS offline cinematic rendering and interactive previews.
 *
 * Designed around studio DCC workflows (Blender, Maya, Houdini, Unreal SpringArm):
 * collision resolution is cleanly **OFF by default** so stylized, motion-graphics,
 * ghosting, and portal shots are never disrupted, and a single `setEnabled( true )`
 * call activates deterministic 3D narrowphase collision, impulse + positional solving,
 * kinematic anti-phasing, and camera spring-arm clearance.
 *
 * 100% WebGL + WebGPU + Node.js safe (imports exclusively from `'three'`).
 *
 * @module SceneCollisionSystem
 */

import {
	Box3,
	Matrix4,
	Quaternion,
	Vector3
} from 'three';

/**
 * Simulation modes for registered collision bodies.
 *
 * @type {Readonly<{ STATIC: 'STATIC', DYNAMIC: 'DYNAMIC', KINEMATIC: 'KINEMATIC' }>}
 */
const COLLISION_MODES = Object.freeze( {
	STATIC: 'STATIC',
	DYNAMIC: 'DYNAMIC',
	KINEMATIC: 'KINEMATIC'
} );

/**
 * Supported primitive collision shape types.
 *
 * @type {Readonly<{ AUTO: 'AUTO', BOX: 'BOX', SPHERE: 'SPHERE', CAPSULE: 'CAPSULE' }>}
 */
const COLLISION_SHAPES = Object.freeze( {
	AUTO: 'AUTO',
	BOX: 'BOX',
	SPHERE: 'SPHERE',
	CAPSULE: 'CAPSULE'
} );

/**
 * Bitmask collision layer flags for selective collision filtering.
 *
 * @type {Readonly<{ NONE: number, DEFAULT: number, ENVIRONMENT: number, CHARACTER: number, PROP: number, CAMERA: number, VFX: number, ALL: number }>}
 */
const COLLISION_LAYERS = Object.freeze( {
	NONE: 0,
	DEFAULT: 1,
	ENVIRONMENT: 2,
	CHARACTER: 4,
	PROP: 8,
	CAMERA: 16,
	VFX: 32,
	ALL: 0xFFFF
} );

const MIN_HALF_EXTENT = 1e-4;
const DYNAMIC_SLOP = 1e-5;
const DYNAMIC_BAUMGARTE = 0.85;
const RESTITUTION_VEL_THRESHOLD = 0.35;
const STATE_STRIDE = 13; // px, py, pz, vx, vy, vz, qx, qy, qz, qw, lpx, lpy, lpz

// Module-scoped scratch objects (zero per-frame allocations)
const _v1 = /*@__PURE__*/ new Vector3();
const _v2 = /*@__PURE__*/ new Vector3();
const _v3 = /*@__PURE__*/ new Vector3();
const _v4 = /*@__PURE__*/ new Vector3();
const _v5 = /*@__PURE__*/ new Vector3();
const _q1 = /*@__PURE__*/ new Quaternion();
const _q2 = /*@__PURE__*/ new Quaternion();
const _m1 = /*@__PURE__*/ new Matrix4();
const _m2 = /*@__PURE__*/ new Matrix4();
const _box1 = /*@__PURE__*/ new Box3();
const _box2 = /*@__PURE__*/ new Box3();

const _rotA = new Float64Array( 9 );
const _rotB = new Float64Array( 9 );
const _segBreaks = new Float64Array( 8 );

// Reusable OBB SAT scratch state (zero allocations)
const _satState = {
	minPen: Infinity,
	bestNx: 0,
	bestNy: 1,
	bestNz: 0
};

// Reusable narrowphase contact output (zero allocations)
const _manifold = {
	hit: false,
	nx: 0,
	ny: 1,
	nz: 0,
	penetration: 0,
	px: 0,
	py: 0,
	pz: 0
};

// Reusable camera sweep output (zero allocations)
const _sweepHit = {
	hit: false,
	t: Infinity,
	nx: 0,
	ny: 1,
	nz: 0
};

/**
 * Reads a 3D vector from an Array `[x, y, z]` or `{ x, y, z }` object into `target`.
 *
 * @private
 * @param {Array<number>|Object|undefined} input - Vector source.
 * @param {number} fx - Fallback X.
 * @param {number} fy - Fallback Y.
 * @param {number} fz - Fallback Z.
 * @param {Vector3} target - Destination Vector3.
 * @return {Vector3} Populated `target`.
 */
function _readVec3( input, fx, fy, fz, target ) {

	if ( Array.isArray( input ) ) {

		target.set(
			Number.isFinite( input[ 0 ] ) ? input[ 0 ] : fx,
			Number.isFinite( input[ 1 ] ) ? input[ 1 ] : fy,
			Number.isFinite( input[ 2 ] ) ? input[ 2 ] : fz
		);
		return target;

	}

	if ( input && typeof input === 'object' ) {

		target.set(
			Number.isFinite( input.x ) ? input.x : fx,
			Number.isFinite( input.y ) ? input.y : fy,
			Number.isFinite( input.z ) ? input.z : fz
		);
		return target;

	}

	target.set( fx, fy, fz );
	return target;

}

/**
 * Reads vector arguments passed either as `( x, y, z )`, `( Vector3 )`, or `( [ x, y, z ] )`.
 *
 * @private
 * @param {number|Array<number>|Object} xOrVec - X component, vector, or array.
 * @param {number|undefined} y - Y component.
 * @param {number|undefined} z - Z component.
 * @param {Vector3} target - Destination Vector3.
 * @return {Vector3} Populated `target`.
 */
function _readVec3Args( xOrVec, y, z, target ) {

	if ( typeof xOrVec === 'number' ) {

		target.set(
			Number.isFinite( xOrVec ) ? xOrVec : 0,
			Number.isFinite( y ) ? y : 0,
			Number.isFinite( z ) ? z : 0
		);
		return target;

	}

	return _readVec3( xOrVec, 0, 0, 0, target );

}

/**
 * Checks whether a 4x4 matrix is identity within tolerance.
 *
 * @private
 * @param {Matrix4} mat - Matrix to inspect.
 * @return {boolean} `true` if `mat` is identity.
 */
function _isIdentityMatrix4( mat ) {

	const e = mat.elements;
	return Math.abs( e[ 0 ] - 1 ) < 1e-7 && Math.abs( e[ 1 ] ) < 1e-7 && Math.abs( e[ 2 ] ) < 1e-7 && Math.abs( e[ 3 ] ) < 1e-7
		&& Math.abs( e[ 4 ] ) < 1e-7 && Math.abs( e[ 5 ] - 1 ) < 1e-7 && Math.abs( e[ 6 ] ) < 1e-7 && Math.abs( e[ 7 ] ) < 1e-7
		&& Math.abs( e[ 8 ] ) < 1e-7 && Math.abs( e[ 9 ] ) < 1e-7 && Math.abs( e[ 10 ] - 1 ) < 1e-7 && Math.abs( e[ 11 ] ) < 1e-7
		&& Math.abs( e[ 12 ] ) < 1e-7 && Math.abs( e[ 13 ] ) < 1e-7 && Math.abs( e[ 14 ] ) < 1e-7 && Math.abs( e[ 15 ] - 1 ) < 1e-7;

}

/**
 * Checks whether a quaternion represents an identity rotation within tolerance.
 *
 * @private
 * @param {Quaternion} q - Quaternion to inspect.
 * @return {boolean} `true` if `q` is identity.
 */
function _isIdentityQuaternion( q ) {

	return Math.abs( q.x ) < 1e-6 && Math.abs( q.y ) < 1e-6 && Math.abs( q.z ) < 1e-6;

}

/**
 * Writes the 3x3 column-major rotation basis of unit quaternion `q` into `out` (length 9).
 * Columns are `[0..2] = local X`, `[3..5] = local Y`, `[6..8] = local Z`.
 *
 * @private
 * @param {Quaternion} q - Unit quaternion.
 * @param {Float64Array} out - 9-element destination array.
 */
function _quatToRotMat3( q, out ) {

	const x = q.x;
	const y = q.y;
	const z = q.z;
	const w = q.w;
	const x2 = x + x;
	const y2 = y + y;
	const z2 = z + z;
	const xx = x * x2;
	const xy = x * y2;
	const xz = x * z2;
	const yy = y * y2;
	const yz = y * z2;
	const zz = z * z2;
	const wx = w * x2;
	const wy = w * y2;
	const wz = w * z2;

	// Column 0 (local X)
	out[ 0 ] = 1 - ( yy + zz );
	out[ 1 ] = xy + wz;
	out[ 2 ] = xz - wy;
	// Column 1 (local Y)
	out[ 3 ] = xy - wz;
	out[ 4 ] = 1 - ( xx + zz );
	out[ 5 ] = yz + wx;
	// Column 2 (local Z)
	out[ 6 ] = xz + wy;
	out[ 7 ] = yz - wx;
	out[ 8 ] = 1 - ( xx + yy );

}

/**
 * Rotates `( vx, vy, vz )` by unit quaternion `q` into `target`.
 *
 * @private
 * @param {number} vx - Input X.
 * @param {number} vy - Input Y.
 * @param {number} vz - Input Z.
 * @param {Quaternion} q - Rotation quaternion.
 * @param {Vector3} target - Output vector.
 * @return {Vector3} Rotated `target`.
 */
function _rotateByQuat( vx, vy, vz, q, target ) {

	const qx = q.x;
	const qy = q.y;
	const qz = q.z;
	const qw = q.w;

	const tx = 2 * ( qy * vz - qz * vy );
	const ty = 2 * ( qz * vx - qx * vz );
	const tz = 2 * ( qx * vy - qy * vx );

	target.set(
		vx + qw * tx + ( qy * tz - qz * ty ),
		vy + qw * ty + ( qz * tx - qx * tz ),
		vz + qw * tz + ( qx * ty - qy * tx )
	);
	return target;

}

/**
 * Rotates `( vx, vy, vz )` by the inverse (conjugate) of unit quaternion `q` into `target`.
 *
 * @private
 * @param {number} vx - Input X.
 * @param {number} vy - Input Y.
 * @param {number} vz - Input Z.
 * @param {Quaternion} q - Rotation quaternion.
 * @param {Vector3} target - Output vector.
 * @return {Vector3} Inverse-rotated `target`.
 */
function _invRotateByQuat( vx, vy, vz, q, target ) {

	const qx = - q.x;
	const qy = - q.y;
	const qz = - q.z;
	const qw = q.w;

	const tx = 2 * ( qy * vz - qz * vy );
	const ty = 2 * ( qz * vx - qx * vz );
	const tz = 2 * ( qx * vy - qy * vx );

	target.set(
		vx + qw * tx + ( qy * tz - qz * ty ),
		vy + qw * ty + ( qz * tx - qx * tz ),
		vz + qw * tz + ( qx * ty - qy * tx )
	);
	return target;

}

/**
 * Normalizes a collision mode string to a valid `COLLISION_MODES` member.
 *
 * @private
 * @param {string|undefined} mode - Input mode.
 * @return {'STATIC'|'DYNAMIC'|'KINEMATIC'} Normalized mode.
 */
function _normalizeMode( mode ) {

	if ( typeof mode === 'string' ) {

		const upper = mode.toUpperCase();
		if ( upper === COLLISION_MODES.STATIC ) return COLLISION_MODES.STATIC;
		if ( upper === COLLISION_MODES.KINEMATIC ) return COLLISION_MODES.KINEMATIC;
		if ( upper === COLLISION_MODES.DYNAMIC ) return COLLISION_MODES.DYNAMIC;

	}

	return COLLISION_MODES.DYNAMIC;

}

/**
 * Normalizes a collision shape string to a valid `COLLISION_SHAPES` member.
 *
 * @private
 * @param {string|undefined} shape - Input shape.
 * @return {'AUTO'|'BOX'|'SPHERE'|'CAPSULE'} Normalized shape.
 */
function _normalizeShape( shape ) {

	if ( typeof shape === 'string' ) {

		const upper = shape.toUpperCase();
		if ( upper === COLLISION_SHAPES.BOX ) return COLLISION_SHAPES.BOX;
		if ( upper === COLLISION_SHAPES.SPHERE ) return COLLISION_SHAPES.SPHERE;
		if ( upper === COLLISION_SHAPES.CAPSULE ) return COLLISION_SHAPES.CAPSULE;
		if ( upper === COLLISION_SHAPES.AUTO ) return COLLISION_SHAPES.AUTO;

	}

	return COLLISION_SHAPES.AUTO;

}

/**
 * Evaluates collision layer/mask compatibility between two bodies.
 *
 * @private
 * @param {CollisionBody} a - First body.
 * @param {CollisionBody} b - Second body.
 * @return {boolean} `true` if `a` and `b` may collide.
 */
function _layersCompatible( a, b ) {

	return ( ( a.layer & b.mask ) !== 0 ) && ( ( b.layer & a.mask ) !== 0 );

}

/**
 * Computes tight local-frame bounds (with world scale applied, without world rotation/translation)
 * for a single Mesh or hierarchical Object3D.
 *
 * @private
 * @param {Object} object3D - Three.js `Object3D`.
 * @param {Vector3} worldPos - Decomposed world position.
 * @param {Quaternion} worldQuat - Decomposed world quaternion.
 * @param {Vector3} worldScale - Decomposed world scale.
 * @param {Box3} outBox - Output local bounding box.
 * @return {boolean} `true` if valid non-empty geometry bounds were found.
 */
function _extractLocalBounds( object3D, worldPos, worldQuat, worldScale, outBox ) {

	outBox.makeEmpty();

	if ( object3D.isMesh && object3D.geometry && ( ! object3D.children || object3D.children.length === 0 ) ) {

		const geom = object3D.geometry;
		if ( geom.boundingBox === null ) geom.computeBoundingBox();

		if ( geom.boundingBox && ! geom.boundingBox.isEmpty() ) {

			const bMin = geom.boundingBox.min;
			const bMax = geom.boundingBox.max;
			const sx = worldScale.x;
			const sy = worldScale.y;
			const sz = worldScale.z;

			const x0 = bMin.x * sx;
			const x1 = bMax.x * sx;
			const y0 = bMin.y * sy;
			const y1 = bMax.y * sy;
			const z0 = bMin.z * sz;
			const z1 = bMax.z * sz;

			outBox.min.set( Math.min( x0, x1 ), Math.min( y0, y1 ), Math.min( z0, z1 ) );
			outBox.max.set( Math.max( x0, x1 ), Math.max( y0, y1 ), Math.max( z0, z1 ) );
			return true;

		}

		return false;

	}

	// Hierarchical Object3D / Group: transform descendant mesh bounding boxes into rigid unrotated frame
	_v5.set( 1, 1, 1 );
	_m1.compose( worldPos, worldQuat, _v5 ).invert();

	object3D.traverse( ( child ) => {

		if ( ! child.isMesh || ! child.geometry ) return;

		const geom = child.geometry;
		if ( geom.boundingBox === null ) geom.computeBoundingBox();
		if ( ! geom.boundingBox || geom.boundingBox.isEmpty() ) return;

		_m2.multiplyMatrices( _m1, child.matrixWorld );
		_box2.copy( geom.boundingBox ).applyMatrix4( _m2 );
		outBox.union( _box2 );

	} );

	return ! outBox.isEmpty();

}

/**
 * Resolves concrete shape type, halfExtents, radius, halfHeight, and centerOffset from
 * an `Object3D` and registration options.
 *
 * @private
 * @param {Object} object3D - Three.js `Object3D`.
 * @param {Object} options - Registration options.
 * @param {Vector3} worldPos - Decomposed world position.
 * @param {Quaternion} worldQuat - Decomposed world quaternion.
 * @param {Vector3} worldScale - Decomposed world scale.
 * @return {{ shape: 'BOX'|'SPHERE'|'CAPSULE', halfExtents: Vector3, radius: number, halfHeight: number, centerOffset: Vector3 }} Resolved shape parameters.
 */
function _resolveShapeParameters( object3D, options, worldPos, worldQuat, worldScale ) {

	const requested = _normalizeShape( options.shape );
	const hasBounds = _extractLocalBounds( object3D, worldPos, worldQuat, worldScale, _box1 );
	const geom = ( object3D.isMesh && object3D.geometry ) ? object3D.geometry : null;
	const geomType = geom ? geom.type : '';
	const params = ( geom && geom.parameters ) ? geom.parameters : null;

	const absSx = Math.abs( worldScale.x );
	const absSy = Math.abs( worldScale.y );
	const absSz = Math.abs( worldScale.z );

	const halfExtents = new Vector3( 0.5, 0.5, 0.5 );
	const centerOffset = new Vector3( 0, 0, 0 );

	if ( hasBounds ) {

		_box1.getSize( _v1 );
		_box1.getCenter( centerOffset );
		halfExtents.set(
			Math.max( MIN_HALF_EXTENT, _v1.x * 0.5 ),
			Math.max( MIN_HALF_EXTENT, _v1.y * 0.5 ),
			Math.max( MIN_HALF_EXTENT, _v1.z * 0.5 )
		);

	}

	if ( options.centerOffset !== undefined ) {

		_readVec3( options.centerOffset, 0, 0, 0, centerOffset );

	}

	// Resolve AUTO -> concrete primitive
	let shape = requested;

	if ( shape === COLLISION_SHAPES.AUTO ) {

		if ( geomType === 'SphereGeometry' ) {

			shape = COLLISION_SHAPES.SPHERE;

		} else if ( geomType === 'CapsuleGeometry' ) {

			shape = COLLISION_SHAPES.CAPSULE;

		} else {

			shape = COLLISION_SHAPES.BOX;

		}

	}

	// Explicit BOX overrides
	if ( options.halfExtents !== undefined ) {

		_readVec3( options.halfExtents, halfExtents.x, halfExtents.y, halfExtents.z, halfExtents );
		halfExtents.set(
			Math.max( MIN_HALF_EXTENT, Math.abs( halfExtents.x ) ),
			Math.max( MIN_HALF_EXTENT, Math.abs( halfExtents.y ) ),
			Math.max( MIN_HALF_EXTENT, Math.abs( halfExtents.z ) )
		);

	} else if ( options.size !== undefined ) {

		_readVec3( options.size, halfExtents.x * 2, halfExtents.y * 2, halfExtents.z * 2, halfExtents );
		halfExtents.set(
			Math.max( MIN_HALF_EXTENT, Math.abs( halfExtents.x ) * 0.5 ),
			Math.max( MIN_HALF_EXTENT, Math.abs( halfExtents.y ) * 0.5 ),
			Math.max( MIN_HALF_EXTENT, Math.abs( halfExtents.z ) * 0.5 )
		);

	}

	// Radius & capsule inner-segment halfHeight
	let radius = Math.max( halfExtents.x, halfExtents.y, halfExtents.z );
	let halfHeight = 0;

	if ( shape === COLLISION_SHAPES.SPHERE ) {

		if ( typeof options.radius === 'number' && Number.isFinite( options.radius ) && options.radius > 0 ) {

			radius = options.radius;

		} else if ( geomType === 'SphereGeometry' && params && Number.isFinite( params.radius ) ) {

			radius = Math.max( MIN_HALF_EXTENT, params.radius * Math.max( absSx, absSy, absSz ) );

		} else if ( hasBounds ) {

			radius = Math.max( MIN_HALF_EXTENT, Math.max( halfExtents.x, halfExtents.y, halfExtents.z ) );

		} else {

			radius = 0.5;

		}

		halfExtents.set( radius, radius, radius );

	} else if ( shape === COLLISION_SHAPES.CAPSULE ) {

		if ( typeof options.radius === 'number' && Number.isFinite( options.radius ) && options.radius > 0 ) {

			radius = options.radius;

		} else if ( geomType === 'CapsuleGeometry' && params && Number.isFinite( params.radius ) ) {

			radius = Math.max( MIN_HALF_EXTENT, params.radius * Math.max( absSx, absSz ) );

		} else if ( hasBounds ) {

			radius = Math.max( MIN_HALF_EXTENT, Math.min( Math.max( halfExtents.x, halfExtents.z ), halfExtents.y ) );

		} else {

			radius = 0.35;

		}

		if ( typeof options.halfHeight === 'number' && Number.isFinite( options.halfHeight ) && options.halfHeight >= 0 ) {

			halfHeight = options.halfHeight;

		} else if ( typeof options.height === 'number' && Number.isFinite( options.height ) && options.height > 0 ) {

			halfHeight = Math.max( 0, options.height * 0.5 - radius );

		} else if ( geomType === 'CapsuleGeometry' && params && ( Number.isFinite( params.height ) || Number.isFinite( params.length ) ) ) {

			const midLen = Number.isFinite( params.height ) ? params.height : params.length;
			halfHeight = Math.max( 0, midLen * 0.5 * absSy );

		} else if ( hasBounds ) {

			halfHeight = Math.max( 0, halfExtents.y - radius );

		} else {

			halfHeight = 0.5;

		}

		halfExtents.set( radius, halfHeight + radius, radius );

	}

	return {
		shape,
		halfExtents,
		radius,
		halfHeight,
		centerOffset
	};

}

// ============================================================================
// Exact 3D Narrowphase Collision Routines (Zero-Allocation)
// Convention: `_manifold.normal` always points from B -> A.
// ============================================================================

/**
 * Narrowphase `SPHERE(A)` vs `SPHERE(B)` using explicit center coordinates and radii.
 *
 * @private
 * @param {number} ax - Sphere A X.
 * @param {number} ay - Sphere A Y.
 * @param {number} az - Sphere A Z.
 * @param {number} rA - Sphere A radius.
 * @param {number} bx - Sphere B X.
 * @param {number} by - Sphere B Y.
 * @param {number} bz - Sphere B Z.
 * @param {number} rB - Sphere B radius.
 * @return {boolean} `true` on overlap.
 */
function _collideSpherePointSpherePoint( ax, ay, az, rA, bx, by, bz, rB ) {

	const dx = ax - bx;
	const dy = ay - by;
	const dz = az - bz;
	const rSum = rA + rB;
	const distSq = dx * dx + dy * dy + dz * dz;

	if ( distSq >= rSum * rSum ) return false;

	if ( distSq > 1e-12 ) {

		const dist = Math.sqrt( distSq );
		const invDist = 1 / dist;
		const nx = dx * invDist;
		const ny = dy * invDist;
		const nz = dz * invDist;
		const pen = rSum - dist;
		const offset = rB - pen * 0.5;

		_manifold.hit = true;
		_manifold.nx = nx;
		_manifold.ny = ny;
		_manifold.nz = nz;
		_manifold.penetration = pen;
		_manifold.px = bx + nx * offset;
		_manifold.py = by + ny * offset;
		_manifold.pz = bz + nz * offset;
		return true;

	}

	_manifold.hit = true;
	_manifold.nx = 0;
	_manifold.ny = 1;
	_manifold.nz = 0;
	_manifold.penetration = rSum;
	_manifold.px = ax;
	_manifold.py = ay;
	_manifold.pz = az;
	return true;

}

/**
 * Narrowphase `SPHERE(A)` vs `BOX(B)` (supports both fast AABB and rotated OBB).
 *
 * @private
 * @param {number} sx - Sphere world center X.
 * @param {number} sy - Sphere world center Y.
 * @param {number} sz - Sphere world center Z.
 * @param {number} rA - Sphere radius.
 * @param {CollisionBody} b - Box body.
 * @return {boolean} `true` on overlap.
 */
function _collideSpherePointBox( sx, sy, sz, rA, b ) {

	const hx = b.halfExtents.x;
	const hy = b.halfExtents.y;
	const hz = b.halfExtents.z;

	let lx = sx - b._cx;
	let ly = sy - b._cy;
	let lz = sz - b._cz;

	if ( ! b.isAxisAligned ) {

		_invRotateByQuat( lx, ly, lz, b.quaternion, _v1 );
		lx = _v1.x;
		ly = _v1.y;
		lz = _v1.z;

	}

	// Clamped closest point in box-local frame
	let cx = lx < - hx ? - hx : ( lx > hx ? hx : lx );
	let cy = ly < - hy ? - hy : ( ly > hy ? hy : ly );
	let cz = lz < - hz ? - hz : ( lz > hz ? hz : lz );

	const dx = lx - cx;
	const dy = ly - cy;
	const dz = lz - cz;
	const distSq = dx * dx + dy * dy + dz * dz;

	let nx, ny, nz, pen;

	if ( distSq > 1e-12 ) {

		if ( distSq >= rA * rA ) return false;

		const dist = Math.sqrt( distSq );
		const invDist = 1 / dist;
		nx = dx * invDist;
		ny = dy * invDist;
		nz = dz * invDist;
		pen = rA - dist;

	} else {

		// Sphere center is inside or on the surface of the box: push out through nearest face
		const ox = hx - Math.abs( lx );
		const oy = hy - Math.abs( ly );
		const oz = hz - Math.abs( lz );

		if ( ox <= oy && ox <= oz ) {

			const sign = lx >= 0 ? 1 : - 1;
			nx = sign;
			ny = 0;
			nz = 0;
			pen = ox + rA;
			cx = sign * hx;

		} else if ( oy <= oz ) {

			const sign = ly >= 0 ? 1 : - 1;
			nx = 0;
			ny = sign;
			nz = 0;
			pen = oy + rA;
			cy = sign * hy;

		} else {

			const sign = lz >= 0 ? 1 : - 1;
			nx = 0;
			ny = 0;
			nz = sign;
			pen = oz + rA;
			cz = sign * hz;

		}

	}

	if ( b.isAxisAligned ) {

		_manifold.hit = true;
		_manifold.nx = nx;
		_manifold.ny = ny;
		_manifold.nz = nz;
		_manifold.penetration = pen;
		_manifold.px = b._cx + cx;
		_manifold.py = b._cy + cy;
		_manifold.pz = b._cz + cz;

	} else {

		_rotateByQuat( nx, ny, nz, b.quaternion, _v1 );
		_rotateByQuat( cx, cy, cz, b.quaternion, _v2 );
		_manifold.hit = true;
		_manifold.nx = _v1.x;
		_manifold.ny = _v1.y;
		_manifold.nz = _v1.z;
		_manifold.penetration = pen;
		_manifold.px = b._cx + _v2.x;
		_manifold.py = b._cy + _v2.y;
		_manifold.pz = b._cz + _v2.z;

	}

	return true;

}

/**
 * Tests one candidate separating axis for OBB-vs-OBB SAT, updating `_satState` in place.
 *
 * @private
 * @param {number} lx - Unnormalized axis X.
 * @param {number} ly - Unnormalized axis Y.
 * @param {number} lz - Unnormalized axis Z.
 * @param {number} bias - Axis preference multiplier (`1.0` for face axes, `< 1` for edge axes).
 * @param {number} ahx - Box A half-extent X.
 * @param {number} ahy - Box A half-extent Y.
 * @param {number} ahz - Box A half-extent Z.
 * @param {number} bhx - Box B half-extent X.
 * @param {number} bhy - Box B half-extent Y.
 * @param {number} bhz - Box B half-extent Z.
 * @param {number} tx - Relative center delta X (`cA.x - cB.x`).
 * @param {number} ty - Relative center delta Y (`cA.y - cB.y`).
 * @param {number} tz - Relative center delta Z (`cA.z - cB.z`).
 * @return {boolean} `true` if overlapping on this axis, `false` if separated.
 */
function _testOBBSATAxis( lx, ly, lz, bias, ahx, ahy, ahz, bhx, bhy, bhz, tx, ty, tz ) {

	const lenSq = lx * lx + ly * ly + lz * lz;
	if ( lenSq < 1e-8 ) return true;

	const invLen = 1 / Math.sqrt( lenSq );
	const ux = lx * invLen;
	const uy = ly * invLen;
	const uz = lz * invLen;

	const pA = ahx * Math.abs( _rotA[ 0 ] * ux + _rotA[ 1 ] * uy + _rotA[ 2 ] * uz )
		+ ahy * Math.abs( _rotA[ 3 ] * ux + _rotA[ 4 ] * uy + _rotA[ 5 ] * uz )
		+ ahz * Math.abs( _rotA[ 6 ] * ux + _rotA[ 7 ] * uy + _rotA[ 8 ] * uz );

	const pB = bhx * Math.abs( _rotB[ 0 ] * ux + _rotB[ 1 ] * uy + _rotB[ 2 ] * uz )
		+ bhy * Math.abs( _rotB[ 3 ] * ux + _rotB[ 4 ] * uy + _rotB[ 5 ] * uz )
		+ bhz * Math.abs( _rotB[ 6 ] * ux + _rotB[ 7 ] * uy + _rotB[ 8 ] * uz );

	const dist = Math.abs( tx * ux + ty * uy + tz * uz );
	const overlap = pA + pB - dist;

	if ( overlap <= 0 ) return false;

	if ( overlap < _satState.minPen * bias ) {

		_satState.minPen = overlap;
		_satState.bestNx = ux;
		_satState.bestNy = uy;
		_satState.bestNz = uz;

	}

	return true;

}

/**
 * Narrowphase `BOX(A)` vs `BOX(B)` — fast exact 3-axis SAT when both boxes are axis-aligned,
 * and full 15-axis SAT when either box is rotated.
 *
 * @private
 * @param {CollisionBody} a - Box A.
 * @param {CollisionBody} b - Box B.
 * @return {boolean} `true` on overlap.
 */
function _collideBoxBox( a, b ) {

	const ahx = a.halfExtents.x;
	const ahy = a.halfExtents.y;
	const ahz = a.halfExtents.z;
	const bhx = b.halfExtents.x;
	const bhy = b.halfExtents.y;
	const bhz = b.halfExtents.z;

	if ( a.isAxisAligned && b.isAxisAligned ) {

		const dx = a._cx - b._cx;
		const dy = a._cy - b._cy;
		const dz = a._cz - b._cz;

		const ox = ( ahx + bhx ) - Math.abs( dx );
		if ( ox <= 0 ) return false;

		const oy = ( ahy + bhy ) - Math.abs( dy );
		if ( oy <= 0 ) return false;

		const oz = ( ahz + bhz ) - Math.abs( dz );
		if ( oz <= 0 ) return false;

		let nx = 0;
		let ny = 0;
		let nz = 0;
		let pen;

		if ( oy <= ox && oy <= oz ) {

			ny = dy >= 0 ? 1 : - 1;
			pen = oy;

		} else if ( ox <= oz ) {

			nx = dx >= 0 ? 1 : - 1;
			pen = ox;

		} else {

			nz = dz >= 0 ? 1 : - 1;
			pen = oz;

		}

		// Contact point at exact center of the 3D overlap region
		const minX = Math.max( a._cx - ahx, b._cx - bhx );
		const maxX = Math.min( a._cx + ahx, b._cx + bhx );
		const minY = Math.max( a._cy - ahy, b._cy - bhy );
		const maxY = Math.min( a._cy + ahy, b._cy + bhy );
		const minZ = Math.max( a._cz - ahz, b._cz - bhz );
		const maxZ = Math.min( a._cz + ahz, b._cz + bhz );

		_manifold.hit = true;
		_manifold.nx = nx;
		_manifold.ny = ny;
		_manifold.nz = nz;
		_manifold.penetration = pen;
		_manifold.px = 0.5 * ( minX + maxX );
		_manifold.py = 0.5 * ( minY + maxY );
		_manifold.pz = 0.5 * ( minZ + maxZ );
		return true;

	}

	// Full 15-axis OBB SAT (zero heap allocations)
	_quatToRotMat3( a.quaternion, _rotA );
	_quatToRotMat3( b.quaternion, _rotB );

	const tx = a._cx - b._cx;
	const ty = a._cy - b._cy;
	const tz = a._cz - b._cz;

	_satState.minPen = Infinity;
	_satState.bestNx = 0;
	_satState.bestNy = 1;
	_satState.bestNz = 0;

	// 6 face axes (A0..A2, B0..B2)
	for ( let i = 0; i < 3; i ++ ) {

		const o = i * 3;
		if ( ! _testOBBSATAxis( _rotA[ o ], _rotA[ o + 1 ], _rotA[ o + 2 ], 1.0, ahx, ahy, ahz, bhx, bhy, bhz, tx, ty, tz ) ) return false;

	}

	for ( let j = 0; j < 3; j ++ ) {

		const o = j * 3;
		if ( ! _testOBBSATAxis( _rotB[ o ], _rotB[ o + 1 ], _rotB[ o + 2 ], 1.0, ahx, ahy, ahz, bhx, bhy, bhz, tx, ty, tz ) ) return false;

	}

	// 9 edge cross-product axes (Ai x Bj)
	for ( let i = 0; i < 3; i ++ ) {

		const oa = i * 3;
		const ax = _rotA[ oa ];
		const ay = _rotA[ oa + 1 ];
		const az = _rotA[ oa + 2 ];

		for ( let j = 0; j < 3; j ++ ) {

			const ob = j * 3;
			const bx = _rotB[ ob ];
			const by = _rotB[ ob + 1 ];
			const bz = _rotB[ ob + 2 ];

			const cx = ay * bz - az * by;
			const cy = az * bx - ax * bz;
			const cz = ax * by - ay * bx;

			if ( ! _testOBBSATAxis( cx, cy, cz, 0.999, ahx, ahy, ahz, bhx, bhy, bhz, tx, ty, tz ) ) return false;

		}

	}

	let bestNx = _satState.bestNx;
	let bestNy = _satState.bestNy;
	let bestNz = _satState.bestNz;
	const minPen = _satState.minPen;

	// Orient normal to point from B -> A
	if ( tx * bestNx + ty * bestNy + tz * bestNz < 0 ) {

		bestNx = - bestNx;
		bestNy = - bestNy;
		bestNz = - bestNz;

	}

	// Contact point: midpoint of opposing extreme support points
	const sa0 = ( _rotA[ 0 ] * bestNx + _rotA[ 1 ] * bestNy + _rotA[ 2 ] * bestNz ) >= 0 ? - ahx : ahx;
	const sa1 = ( _rotA[ 3 ] * bestNx + _rotA[ 4 ] * bestNy + _rotA[ 5 ] * bestNz ) >= 0 ? - ahy : ahy;
	const sa2 = ( _rotA[ 6 ] * bestNx + _rotA[ 7 ] * bestNy + _rotA[ 8 ] * bestNz ) >= 0 ? - ahz : ahz;

	const sb0 = ( _rotB[ 0 ] * bestNx + _rotB[ 1 ] * bestNy + _rotB[ 2 ] * bestNz ) >= 0 ? bhx : - bhx;
	const sb1 = ( _rotB[ 3 ] * bestNx + _rotB[ 4 ] * bestNy + _rotB[ 5 ] * bestNz ) >= 0 ? bhy : - bhy;
	const sb2 = ( _rotB[ 6 ] * bestNx + _rotB[ 7 ] * bestNy + _rotB[ 8 ] * bestNz ) >= 0 ? bhz : - bhz;

	const pax = a._cx + _rotA[ 0 ] * sa0 + _rotA[ 3 ] * sa1 + _rotA[ 6 ] * sa2;
	const pay = a._cy + _rotA[ 1 ] * sa0 + _rotA[ 4 ] * sa1 + _rotA[ 7 ] * sa2;
	const paz = a._cz + _rotA[ 2 ] * sa0 + _rotA[ 5 ] * sa1 + _rotA[ 8 ] * sa2;

	const pbx = b._cx + _rotB[ 0 ] * sb0 + _rotB[ 3 ] * sb1 + _rotB[ 6 ] * sb2;
	const pby = b._cy + _rotB[ 1 ] * sb0 + _rotB[ 4 ] * sb1 + _rotB[ 7 ] * sb2;
	const pbz = b._cz + _rotB[ 2 ] * sb0 + _rotB[ 5 ] * sb1 + _rotB[ 8 ] * sb2;

	_manifold.hit = true;
	_manifold.nx = bestNx;
	_manifold.ny = bestNy;
	_manifold.nz = bestNz;
	_manifold.penetration = minPen;
	_manifold.px = 0.5 * ( pax + pbx );
	_manifold.py = 0.5 * ( pay + pby );
	_manifold.pz = 0.5 * ( paz + pbz );
	return true;

}

/**
 * Narrowphase vertical `CAPSULE(A)` vs `SPHERE(B)`.
 *
 * @private
 * @param {CollisionBody} a - Capsule body.
 * @param {CollisionBody} b - Sphere body.
 * @return {boolean} `true` on overlap.
 */
function _collideCapsuleSphere( a, b ) {

	const minY = a._cy - a.halfHeight;
	const maxY = a._cy + a.halfHeight;
	const closestY = b._cy < minY ? minY : ( b._cy > maxY ? maxY : b._cy );

	return _collideSpherePointSpherePoint( a._cx, closestY, a._cz, a.radius, b._cx, b._cy, b._cz, b.radius );

}

/**
 * Narrowphase vertical `CAPSULE(A)` vs vertical `CAPSULE(B)`.
 *
 * @private
 * @param {CollisionBody} a - Capsule A.
 * @param {CollisionBody} b - Capsule B.
 * @return {boolean} `true` on overlap.
 */
function _collideCapsuleCapsule( a, b ) {

	const aMinY = a._cy - a.halfHeight;
	const aMaxY = a._cy + a.halfHeight;
	const bMinY = b._cy - b.halfHeight;
	const bMaxY = b._cy + b.halfHeight;

	let yA, yB;

	if ( aMaxY < bMinY ) {

		yA = aMaxY;
		yB = bMinY;

	} else if ( bMaxY < aMinY ) {

		yA = aMinY;
		yB = bMaxY;

	} else {

		const mid = 0.5 * ( Math.max( aMinY, bMinY ) + Math.min( aMaxY, bMaxY ) );
		yA = mid;
		yB = mid;

	}

	const dx = a._cx - b._cx;
	const dy = yA - yB;
	const dz = a._cz - b._cz;

	if ( dx * dx + dy * dy + dz * dz <= 1e-12 ) {

		// Coincident vertical axes with overlapping Y segments: pick true MTV (horizontal vs vertical)
		const rSum = a.radius + b.radius;
		const vertOverlap = ( a.halfHeight + a.radius + b.halfHeight + b.radius ) - Math.abs( a._cy - b._cy );

		_manifold.hit = true;

		if ( vertOverlap > 0 && vertOverlap < rSum ) {

			_manifold.nx = 0;
			_manifold.ny = a._cy >= b._cy ? 1 : - 1;
			_manifold.nz = 0;
			_manifold.penetration = vertOverlap;

		} else {

			_manifold.nx = 1;
			_manifold.ny = 0;
			_manifold.nz = 0;
			_manifold.penetration = rSum;

		}

		_manifold.px = a._cx;
		_manifold.py = 0.5 * ( yA + yB );
		_manifold.pz = a._cz;
		return true;

	}

	return _collideSpherePointSpherePoint( a._cx, yA, a._cz, a.radius, b._cx, yB, b._cz, b.radius );

}

/**
 * Finds the exact parameter `t in [0, 1]` on 3D segment `s0 -> s1` that minimizes squared
 * distance to the centered AABB `[-hx, hx] x [-hy, hy] x [-hz, hz]`.
 *
 * @private
 * @param {number} s0x - Start X.
 * @param {number} s0y - Start Y.
 * @param {number} s0z - Start Z.
 * @param {number} dx - Segment delta X.
 * @param {number} dy - Segment delta Y.
 * @param {number} dz - Segment delta Z.
 * @param {number} hx - Box half-extent X.
 * @param {number} hy - Box half-extent Y.
 * @param {number} hz - Box half-extent Z.
 * @return {number} Exact minimizing parameter `t in [0, 1]`.
 */
function _closestSegmentParamToAABB( s0x, s0y, s0z, dx, dy, dz, hx, hy, hz ) {

	let count = 2;
	_segBreaks[ 0 ] = 0;
	_segBreaks[ 1 ] = 1;

	if ( Math.abs( dx ) > 1e-12 ) {

		const t0 = ( - hx - s0x ) / dx;
		if ( t0 > 0 && t0 < 1 ) _segBreaks[ count ++ ] = t0;
		const t1 = ( hx - s0x ) / dx;
		if ( t1 > 0 && t1 < 1 ) _segBreaks[ count ++ ] = t1;

	}

	if ( Math.abs( dy ) > 1e-12 ) {

		const t0 = ( - hy - s0y ) / dy;
		if ( t0 > 0 && t0 < 1 ) _segBreaks[ count ++ ] = t0;
		const t1 = ( hy - s0y ) / dy;
		if ( t1 > 0 && t1 < 1 ) _segBreaks[ count ++ ] = t1;

	}

	if ( Math.abs( dz ) > 1e-12 ) {

		const t0 = ( - hz - s0z ) / dz;
		if ( t0 > 0 && t0 < 1 ) _segBreaks[ count ++ ] = t0;
		const t1 = ( hz - s0z ) / dz;
		if ( t1 > 0 && t1 < 1 ) _segBreaks[ count ++ ] = t1;

	}

	// Insertion sort tiny breakpoint array (<= 8 entries)
	for ( let i = 1; i < count; i ++ ) {

		const key = _segBreaks[ i ];
		let j = i - 1;
		while ( j >= 0 && _segBreaks[ j ] > key ) {

			_segBreaks[ j + 1 ] = _segBreaks[ j ];
			j --;

		}

		_segBreaks[ j + 1 ] = key;

	}

	let bestT = 0;
	let bestDistSq = Infinity;

	for ( let i = 0; i < count; i ++ ) {

		const t = _segBreaks[ i ];
		const px = s0x + dx * t;
		const py = s0y + dy * t;
		const pz = s0z + dz * t;
		const ex = px < - hx ? ( px + hx ) : ( px > hx ? ( px - hx ) : 0 );
		const ey = py < - hy ? ( py + hy ) : ( py > hy ? ( py - hy ) : 0 );
		const ez = pz < - hz ? ( pz + hz ) : ( pz > hz ? ( pz - hz ) : 0 );
		const d2 = ex * ex + ey * ey + ez * ez;

		if ( d2 < bestDistSq ) {

			bestDistSq = d2;
			bestT = t;

		}

	}

	// Evaluate exact quadratic minimum inside each sub-interval
	for ( let i = 0; i < count - 1; i ++ ) {

		const ta = _segBreaks[ i ];
		const tb = _segBreaks[ i + 1 ];
		if ( tb - ta < 1e-12 ) continue;

		const tm = 0.5 * ( ta + tb );
		const mx = s0x + dx * tm;
		const my = s0y + dy * tm;
		const mz = s0z + dz * tm;

		let qa = 0;
		let qb = 0;

		if ( mx < - hx ) {

			qa += dx * dx;
			qb += ( s0x + hx ) * dx;

		} else if ( mx > hx ) {

			qa += dx * dx;
			qb += ( s0x - hx ) * dx;

		}

		if ( my < - hy ) {

			qa += dy * dy;
			qb += ( s0y + hy ) * dy;

		} else if ( my > hy ) {

			qa += dy * dy;
			qb += ( s0y - hy ) * dy;

		}

		if ( mz < - hz ) {

			qa += dz * dz;
			qb += ( s0z + hz ) * dz;

		} else if ( mz > hz ) {

			qa += dz * dz;
			qb += ( s0z - hz ) * dz;

		}

		let tc = tm;

		if ( qa > 1e-12 ) {

			tc = - qb / qa;
			if ( tc < ta ) tc = ta;
			else if ( tc > tb ) tc = tb;

		}

		const px = s0x + dx * tc;
		const py = s0y + dy * tc;
		const pz = s0z + dz * tc;
		const ex = px < - hx ? ( px + hx ) : ( px > hx ? ( px - hx ) : 0 );
		const ey = py < - hy ? ( py + hy ) : ( py > hy ? ( py - hy ) : 0 );
		const ez = pz < - hz ? ( pz + hz ) : ( pz > hz ? ( pz - hz ) : 0 );
		const d2 = ex * ex + ey * ey + ez * ez;

		if ( d2 < bestDistSq ) {

			bestDistSq = d2;
			bestT = tc;

		}

	}

	return bestT;

}

/**
 * Narrowphase vertical `CAPSULE(A)` vs `BOX(B)` (exact for both AABB and OBB).
 *
 * @private
 * @param {CollisionBody} a - Vertical capsule A.
 * @param {CollisionBody} b - Box B.
 * @return {boolean} `true` on overlap.
 */
function _collideCapsuleBox( a, b ) {

	const hx = b.halfExtents.x;
	const hy = b.halfExtents.y;
	const hz = b.halfExtents.z;
	const rA = a.radius;
	const hA = a.halfHeight;

	if ( b.isAxisAligned ) {

		const lx = a._cx - b._cx;
		const lz = a._cz - b._cz;
		const segMinY = ( a._cy - hA ) - b._cy;
		const segMaxY = ( a._cy + hA ) - b._cy;

		let ySeg;

		if ( segMaxY < - hy ) {

			ySeg = segMaxY;

		} else if ( segMinY > hy ) {

			ySeg = segMinY;

		} else {

			ySeg = 0.5 * ( Math.max( segMinY, - hy ) + Math.min( segMaxY, hy ) );

		}

		// Check if vertical segment itself penetrates inside the box
		if ( Math.abs( lx ) <= hx && Math.abs( lz ) <= hz && segMaxY >= - hy && segMinY <= hy ) {

			const pPosX = ( hx - lx ) + rA;
			const pNegX = ( hx + lx ) + rA;
			const pPosY = ( hy - segMinY ) + rA;
			const pNegY = ( hy + segMaxY ) + rA;
			const pPosZ = ( hz - lz ) + rA;
			const pNegZ = ( hz + lz ) + rA;

			let minPen = pPosX;
			let nx = 1;
			let ny = 0;
			let nz = 0;
			let cpx = hx;
			let cpy = ySeg;
			let cpz = lz;

			if ( pNegX < minPen ) {

				minPen = pNegX;
				nx = - 1;
				ny = 0;
				nz = 0;
				cpx = - hx;
				cpy = ySeg;
				cpz = lz;

			}

			if ( pPosY < minPen ) {

				minPen = pPosY;
				nx = 0;
				ny = 1;
				nz = 0;
				cpx = lx;
				cpy = hy;
				cpz = lz;

			}

			if ( pNegY < minPen ) {

				minPen = pNegY;
				nx = 0;
				ny = - 1;
				nz = 0;
				cpx = lx;
				cpy = - hy;
				cpz = lz;

			}

			if ( pPosZ < minPen ) {

				minPen = pPosZ;
				nx = 0;
				ny = 0;
				nz = 1;
				cpx = lx;
				cpy = ySeg;
				cpz = hz;

			}

			if ( pNegZ < minPen ) {

				minPen = pNegZ;
				nx = 0;
				ny = 0;
				nz = - 1;
				cpx = lx;
				cpy = ySeg;
				cpz = - hz;

			}

			_manifold.hit = true;
			_manifold.nx = nx;
			_manifold.ny = ny;
			_manifold.nz = nz;
			_manifold.penetration = minPen;
			_manifold.px = b._cx + cpx;
			_manifold.py = b._cy + cpy;
			_manifold.pz = b._cz + cpz;
			return true;

		}

		return _collideSpherePointBox( a._cx, b._cy + ySeg, a._cz, rA, b );

	}

	// OBB path: transform vertical segment endpoints into box B local frame
	_invRotateByQuat( a._cx - b._cx, ( a._cy - hA ) - b._cy, a._cz - b._cz, b.quaternion, _v1 );
	_invRotateByQuat( a._cx - b._cx, ( a._cy + hA ) - b._cy, a._cz - b._cz, b.quaternion, _v2 );

	const dx = _v2.x - _v1.x;
	const dy = _v2.y - _v1.y;
	const dz = _v2.z - _v1.z;

	const bestT = _closestSegmentParamToAABB( _v1.x, _v1.y, _v1.z, dx, dy, dz, hx, hy, hz );
	const qx = _v1.x + dx * bestT;
	const qy = _v1.y + dy * bestT;
	const qz = _v1.z + dz * bestT;

	const cx = qx < - hx ? - hx : ( qx > hx ? hx : qx );
	const cy = qy < - hy ? - hy : ( qy > hy ? hy : qy );
	const cz = qz < - hz ? - hz : ( qz > hz ? hz : qz );

	const ex = qx - cx;
	const ey = qy - cy;
	const ez = qz - cz;
	const distSq = ex * ex + ey * ey + ez * ez;

	if ( distSq > 1e-12 ) {

		if ( distSq >= rA * rA ) return false;

		const dist = Math.sqrt( distSq );
		const invDist = 1 / dist;
		_rotateByQuat( ex * invDist, ey * invDist, ez * invDist, b.quaternion, _v3 );
		_rotateByQuat( cx, cy, cz, b.quaternion, _v4 );

		_manifold.hit = true;
		_manifold.nx = _v3.x;
		_manifold.ny = _v3.y;
		_manifold.nz = _v3.z;
		_manifold.penetration = rA - dist;
		_manifold.px = b._cx + _v4.x;
		_manifold.py = b._cy + _v4.y;
		_manifold.pz = b._cz + _v4.z;
		return true;

	}

	// Segment penetrates OBB interior: evaluate exact MTV along the 6 local box face normals
	const minX = Math.min( _v1.x, _v2.x );
	const maxX = Math.max( _v1.x, _v2.x );
	const minY = Math.min( _v1.y, _v2.y );
	const maxY = Math.max( _v1.y, _v2.y );
	const minZ = Math.min( _v1.z, _v2.z );
	const maxZ = Math.max( _v1.z, _v2.z );

	const pPosX = ( hx - minX ) + rA;
	const pNegX = ( hx + maxX ) + rA;
	const pPosY = ( hy - minY ) + rA;
	const pNegY = ( hy + maxY ) + rA;
	const pPosZ = ( hz - minZ ) + rA;
	const pNegZ = ( hz + maxZ ) + rA;

	let minPen = pPosX;
	let lnx = 1;
	let lny = 0;
	let lnz = 0;
	let cpx = hx;
	let cpy = qy;
	let cpz = qz;

	if ( pNegX < minPen ) {

		minPen = pNegX;
		lnx = - 1;
		lny = 0;
		lnz = 0;
		cpx = - hx;
		cpy = qy;
		cpz = qz;

	}

	if ( pPosY < minPen ) {

		minPen = pPosY;
		lnx = 0;
		lny = 1;
		lnz = 0;
		cpx = qx;
		cpy = hy;
		cpz = qz;

	}

	if ( pNegY < minPen ) {

		minPen = pNegY;
		lnx = 0;
		lny = - 1;
		lnz = 0;
		cpx = qx;
		cpy = - hy;
		cpz = qz;

	}

	if ( pPosZ < minPen ) {

		minPen = pPosZ;
		lnx = 0;
		lny = 0;
		lnz = 1;
		cpx = qx;
		cpy = qy;
		cpz = hz;

	}

	if ( pNegZ < minPen ) {

		minPen = pNegZ;
		lnx = 0;
		lny = 0;
		lnz = - 1;
		cpx = qx;
		cpy = qy;
		cpz = - hz;

	}

	_rotateByQuat( lnx, lny, lnz, b.quaternion, _v3 );
	_rotateByQuat( cpx, cpy, cpz, b.quaternion, _v4 );

	_manifold.hit = true;
	_manifold.nx = _v3.x;
	_manifold.ny = _v3.y;
	_manifold.nz = _v3.z;
	_manifold.penetration = minPen;
	_manifold.px = b._cx + _v4.x;
	_manifold.py = b._cy + _v4.y;
	_manifold.pz = b._cz + _v4.z;
	return true;

}

/**
 * Dispatches exact 3D narrowphase collision for any pair of `CollisionBody` shapes.
 * Guarantees `_manifold.normal` always points from `b -> a`.
 *
 * @private
 * @param {CollisionBody} a - Body A.
 * @param {CollisionBody} b - Body B.
 * @return {boolean} `true` if bodies overlap.
 */
function _collideBodyPair( a, b ) {

	_manifold.hit = false;

	const sA = a.shape;
	const sB = b.shape;

	if ( sA === COLLISION_SHAPES.SPHERE ) {

		if ( sB === COLLISION_SHAPES.SPHERE ) {

			return _collideSpherePointSpherePoint( a._cx, a._cy, a._cz, a.radius, b._cx, b._cy, b._cz, b.radius );

		}

		if ( sB === COLLISION_SHAPES.BOX ) {

			return _collideSpherePointBox( a._cx, a._cy, a._cz, a.radius, b );

		}

		if ( sB === COLLISION_SHAPES.CAPSULE ) {

			const hit = _collideCapsuleSphere( b, a );

			if ( hit ) {

				_manifold.nx = - _manifold.nx;
				_manifold.ny = - _manifold.ny;
				_manifold.nz = - _manifold.nz;

			}

			return hit;

		}

	} else if ( sA === COLLISION_SHAPES.BOX ) {

		if ( sB === COLLISION_SHAPES.BOX ) {

			return _collideBoxBox( a, b );

		}

		if ( sB === COLLISION_SHAPES.SPHERE ) {

			const hit = _collideSpherePointBox( b._cx, b._cy, b._cz, b.radius, a );

			if ( hit ) {

				_manifold.nx = - _manifold.nx;
				_manifold.ny = - _manifold.ny;
				_manifold.nz = - _manifold.nz;

			}

			return hit;

		}

		if ( sB === COLLISION_SHAPES.CAPSULE ) {

			const hit = _collideCapsuleBox( b, a );

			if ( hit ) {

				_manifold.nx = - _manifold.nx;
				_manifold.ny = - _manifold.ny;
				_manifold.nz = - _manifold.nz;

			}

			return hit;

		}

	} else if ( sA === COLLISION_SHAPES.CAPSULE ) {

		if ( sB === COLLISION_SHAPES.SPHERE ) {

			return _collideCapsuleSphere( a, b );

		}

		if ( sB === COLLISION_SHAPES.BOX ) {

			return _collideCapsuleBox( a, b );

		}

		if ( sB === COLLISION_SHAPES.CAPSULE ) {

			return _collideCapsuleCapsule( a, b );

		}

	}

	return false;

}

/**
 * Narrowphase collision between any body shape and the infinite horizontal plane `y = floorY`.
 *
 * @private
 * @param {CollisionBody} body - Body to test.
 * @param {number} floorY - Ground plane Y elevation.
 * @return {boolean} `true` if `body` penetrates `floorY`.
 */
function _collideFloor( body, floorY ) {

	let supportY;
	let px = body._cx;
	let pz = body._cz;

	if ( body.shape === COLLISION_SHAPES.SPHERE ) {

		supportY = body.radius;

	} else if ( body.shape === COLLISION_SHAPES.CAPSULE ) {

		supportY = body.halfHeight + body.radius;

	} else if ( body.isAxisAligned ) {

		supportY = body.halfExtents.y;

	} else {

		const q = body.quaternion;
		const r10 = 2 * ( q.x * q.y + q.w * q.z );
		const r11 = 1 - 2 * ( q.x * q.x + q.z * q.z );
		const r12 = 2 * ( q.y * q.z - q.w * q.x );
		const hx = body.halfExtents.x;
		const hy = body.halfExtents.y;
		const hz = body.halfExtents.z;

		supportY = Math.abs( r10 ) * hx + Math.abs( r11 ) * hy + Math.abs( r12 ) * hz;

		const lx = r10 >= 0 ? - hx : hx;
		const ly = r11 >= 0 ? - hy : hy;
		const lz = r12 >= 0 ? - hz : hz;
		_rotateByQuat( lx, ly, lz, q, _v1 );
		px = body._cx + _v1.x;
		pz = body._cz + _v1.z;

	}

	const lowestY = body._cy - supportY;
	if ( lowestY >= floorY ) return false;

	_manifold.hit = true;
	_manifold.nx = 0;
	_manifold.ny = 1;
	_manifold.nz = 0;
	_manifold.penetration = floorY - lowestY;
	_manifold.px = px;
	_manifold.py = floorY;
	_manifold.pz = pz;
	return true;

}

// ============================================================================
// Swept-Sphere Raycast Routines for Camera Collision Spring-Arm (Zero-Alloc)
// ============================================================================

/**
 * Exact swept-sphere intersection against a sphere centered at `( cx, cy, cz )`.
 *
 * @private
 * @param {number} ox - Ray origin X.
 * @param {number} oy - Ray origin Y.
 * @param {number} oz - Ray origin Z.
 * @param {number} dx - Unit ray direction X.
 * @param {number} dy - Unit ray direction Y.
 * @param {number} dz - Unit ray direction Z.
 * @param {number} maxDist - Maximum cast distance.
 * @param {number} cx - Target sphere center X.
 * @param {number} cy - Target sphere center Y.
 * @param {number} cz - Target sphere center Z.
 * @param {number} radius - Combined radius (`body.radius + cameraRadius`).
 * @return {boolean} `true` if hit within `[0, maxDist]`.
 */
function _sweepSphereAgainstSphere( ox, oy, oz, dx, dy, dz, maxDist, cx, cy, cz, radius ) {

	const mx = ox - cx;
	const my = oy - cy;
	const mz = oz - cz;
	const b = mx * dx + my * dy + mz * dz;
	const c = ( mx * mx + my * my + mz * mz ) - radius * radius;

	if ( c > 0 && b > 0 ) return false;

	const discr = b * b - c;
	if ( discr < 0 ) return false;

	let t = - b - Math.sqrt( discr );

	if ( t < 0 ) {

		// Origin starts inside inflated sphere: only block if moving deeper into obstacle
		if ( b >= 0 ) return false;
		t = 0;

	}

	if ( t > maxDist ) return false;

	const hx = ox + dx * t - cx;
	const hy = oy + dy * t - cy;
	const hz = oz + dz * t - cz;
	const len = Math.sqrt( hx * hx + hy * hy + hz * hz );

	_sweepHit.hit = true;
	_sweepHit.t = t;

	if ( len > 1e-8 ) {

		_sweepHit.nx = hx / len;
		_sweepHit.ny = hy / len;
		_sweepHit.nz = hz / len;

	} else {

		_sweepHit.nx = - dx;
		_sweepHit.ny = - dy;
		_sweepHit.nz = - dz;

	}

	return true;

}

/**
 * Computes exact Euclidean distance from local point `( px, py, pz )` to the centered AABB
 * `[-hx, hx] x [-hy, hy] x [-hz, hz]`.
 *
 * @private
 * @param {number} px - Local X.
 * @param {number} py - Local Y.
 * @param {number} pz - Local Z.
 * @param {number} hx - Half-extent X.
 * @param {number} hy - Half-extent Y.
 * @param {number} hz - Half-extent Z.
 * @return {number} Distance to AABB (`0` if inside).
 */
function _distPointToCenteredAABB( px, py, pz, hx, hy, hz ) {

	const cx = px < - hx ? - hx : ( px > hx ? hx : px );
	const cy = py < - hy ? - hy : ( py > hy ? hy : py );
	const cz = pz < - hz ? - hz : ( pz > hz ? hz : pz );
	const rx = px - cx;
	const ry = py - cy;
	const rz = pz - cz;
	return Math.sqrt( rx * rx + ry * ry + rz * rz );

}

/**
 * Exact swept-sphere intersection against a `BOX` (AABB or OBB) using expanded-slab
 * rejection followed by conservative sphere-tracing on the rounded-box SDF.
 *
 * @private
 * @param {number} ox - Ray origin X.
 * @param {number} oy - Ray origin Y.
 * @param {number} oz - Ray origin Z.
 * @param {number} dx - Unit ray direction X.
 * @param {number} dy - Unit ray direction Y.
 * @param {number} dz - Unit ray direction Z.
 * @param {number} maxDist - Maximum cast distance.
 * @param {number} camRadius - Camera clearance radius.
 * @param {CollisionBody} body - Static box body.
 * @return {boolean} `true` if hit within `[0, maxDist]`.
 */
function _sweepSphereAgainstBox( ox, oy, oz, dx, dy, dz, maxDist, camRadius, body ) {

	const hx = body.halfExtents.x;
	const hy = body.halfExtents.y;
	const hz = body.halfExtents.z;

	let lox = ox - body._cx;
	let loy = oy - body._cy;
	let loz = oz - body._cz;
	let ldx = dx;
	let ldy = dy;
	let ldz = dz;

	if ( ! body.isAxisAligned ) {

		_invRotateByQuat( lox, loy, loz, body.quaternion, _v1 );
		lox = _v1.x;
		loy = _v1.y;
		loz = _v1.z;

		_invRotateByQuat( ldx, ldy, ldz, body.quaternion, _v2 );
		ldx = _v2.x;
		ldy = _v2.y;
		ldz = _v2.z;

	}

	// Slab test against expanded AABB (bounding volume of exact rounded Minkowski box)
	const ex = hx + camRadius;
	const ey = hy + camRadius;
	const ez = hz + camRadius;

	let tMin = - Infinity;
	let tMax = Infinity;

	if ( Math.abs( ldx ) < 1e-12 ) {

		if ( lox < - ex || lox > ex ) return false;

	} else {

		const inv = 1 / ldx;
		let t0 = ( - ex - lox ) * inv;
		let t1 = ( ex - lox ) * inv;

		if ( t0 > t1 ) {

			const tmp = t0;
			t0 = t1;
			t1 = tmp;

		}

		if ( t0 > tMin ) tMin = t0;
		if ( t1 < tMax ) tMax = t1;
		if ( tMin > tMax ) return false;

	}

	if ( Math.abs( ldy ) < 1e-12 ) {

		if ( loy < - ey || loy > ey ) return false;

	} else {

		const inv = 1 / ldy;
		let t0 = ( - ey - loy ) * inv;
		let t1 = ( ey - loy ) * inv;

		if ( t0 > t1 ) {

			const tmp = t0;
			t0 = t1;
			t1 = tmp;

		}

		if ( t0 > tMin ) tMin = t0;
		if ( t1 < tMax ) tMax = t1;
		if ( tMin > tMax ) return false;

	}

	if ( Math.abs( ldz ) < 1e-12 ) {

		if ( loz < - ez || loz > ez ) return false;

	} else {

		const inv = 1 / ldz;
		let t0 = ( - ez - loz ) * inv;
		let t1 = ( ez - loz ) * inv;

		if ( t0 > t1 ) {

			const tmp = t0;
			t0 = t1;
			t1 = tmp;

		}

		if ( t0 > tMin ) tMin = t0;
		if ( t1 < tMax ) tMax = t1;
		if ( tMin > tMax ) return false;

	}

	if ( tMax < 0 || tMin > maxDist ) return false;

	let t = tMin > 0 ? tMin : 0;

	// If ray starts inside the inflated margin, check if moving away from box
	if ( tMin < 0 ) {

		const d0 = _distPointToCenteredAABB( lox, loy, loz, hx, hy, hz );

		if ( d0 <= camRadius + 1e-6 ) {

			const stepEps = Math.min( 1e-3, maxDist * 0.25 );
			const d1 = _distPointToCenteredAABB( lox + ldx * stepEps, loy + ldy * stepEps, loz + ldz * stepEps, hx, hy, hz );
			if ( d1 > d0 + 1e-9 ) return false;

		}

	}

	// Exact conservative advancement on rounded-box SDF (finishes in 1 step on flat faces!)
	const tEnd = Math.min( tMax, maxDist );
	let hit = false;

	for ( let iter = 0; iter < 20; iter ++ ) {

		const px = lox + ldx * t;
		const py = loy + ldy * t;
		const pz = loz + ldz * t;
		const gap = _distPointToCenteredAABB( px, py, pz, hx, hy, hz ) - camRadius;

		if ( gap <= 1e-5 ) {

			hit = true;
			break;

		}

		t += gap;
		if ( t > tEnd ) return false;

	}

	if ( ! hit || t > maxDist ) return false;

	const px = lox + ldx * t;
	const py = loy + ldy * t;
	const pz = loz + ldz * t;
	const cx = px < - hx ? - hx : ( px > hx ? hx : px );
	const cy = py < - hy ? - hy : ( py > hy ? hy : py );
	const cz = pz < - hz ? - hz : ( pz > hz ? hz : pz );

	let lnx = px - cx;
	let lny = py - cy;
	let lnz = pz - cz;
	const nLen = Math.sqrt( lnx * lnx + lny * lny + lnz * lnz );

	if ( nLen > 1e-8 ) {

		lnx /= nLen;
		lny /= nLen;
		lnz /= nLen;

	} else {

		lnx = - ldx;
		lny = - ldy;
		lnz = - ldz;

	}

	_sweepHit.hit = true;
	_sweepHit.t = t;

	if ( body.isAxisAligned ) {

		_sweepHit.nx = lnx;
		_sweepHit.ny = lny;
		_sweepHit.nz = lnz;

	} else {

		_rotateByQuat( lnx, lny, lnz, body.quaternion, _v3 );
		_sweepHit.nx = _v3.x;
		_sweepHit.ny = _v3.y;
		_sweepHit.nz = _v3.z;

	}

	return true;

}

/**
 * Exact swept-sphere intersection against a vertical `CAPSULE`.
 *
 * @private
 * @param {number} ox - Ray origin X.
 * @param {number} oy - Ray origin Y.
 * @param {number} oz - Ray origin Z.
 * @param {number} dx - Unit ray direction X.
 * @param {number} dy - Unit ray direction Y.
 * @param {number} dz - Unit ray direction Z.
 * @param {number} maxDist - Maximum cast distance.
 * @param {number} camRadius - Camera clearance radius.
 * @param {CollisionBody} body - Static capsule body.
 * @return {boolean} `true` if hit within `[0, maxDist]`.
 */
function _sweepSphereAgainstCapsule( ox, oy, oz, dx, dy, dz, maxDist, camRadius, body ) {

	const r = body.radius + camRadius;
	const cx = body._cx;
	const cz = body._cz;
	const minY = body._cy - body.halfHeight;
	const maxY = body._cy + body.halfHeight;

	let bestT = Infinity;
	let bnx = 0;
	let bny = 1;
	let bnz = 0;

	// 1. Cylindrical body shaft (2D ray-circle in XZ, clamped to Y in [minY, maxY])
	const mx = ox - cx;
	const mz = oz - cz;
	const a2d = dx * dx + dz * dz;

	if ( a2d > 1e-12 ) {

		const b2d = mx * dx + mz * dz;
		const c2d = ( mx * mx + mz * mz ) - r * r;
		const discr = b2d * b2d - a2d * c2d;

		if ( discr >= 0 ) {

			let t = ( - b2d - Math.sqrt( discr ) ) / a2d;

			if ( t < 0 && b2d < 0 ) {

				t = 0;

			}

			if ( t >= 0 && t <= maxDist ) {

				const hy = oy + dy * t;

				if ( hy >= minY && hy <= maxY ) {

					bestT = t;
					const hx = ox + dx * t - cx;
					const hz = oz + dz * t - cz;
					const len = Math.sqrt( hx * hx + hz * hz );
					bnx = len > 1e-8 ? hx / len : - dx;
					bny = 0;
					bnz = len > 1e-8 ? hz / len : - dz;

				}

			}

		}

	}

	// 2. Bottom & top hemispherical end-caps
	if ( _sweepSphereAgainstSphere( ox, oy, oz, dx, dy, dz, Math.min( maxDist, bestT ), cx, minY, cz, r ) ) {

		if ( _sweepHit.t < bestT ) {

			bestT = _sweepHit.t;
			bnx = _sweepHit.nx;
			bny = _sweepHit.ny;
			bnz = _sweepHit.nz;

		}

	}

	if ( _sweepSphereAgainstSphere( ox, oy, oz, dx, dy, dz, Math.min( maxDist, bestT ), cx, maxY, cz, r ) ) {

		if ( _sweepHit.t < bestT ) {

			bestT = _sweepHit.t;
			bnx = _sweepHit.nx;
			bny = _sweepHit.ny;
			bnz = _sweepHit.nz;

		}

	}

	if ( bestT > maxDist ) return false;

	_sweepHit.hit = true;
	_sweepHit.t = bestT;
	_sweepHit.nx = bnx;
	_sweepHit.ny = bny;
	_sweepHit.nz = bnz;
	return true;

}

/**
 * Represents a single registered collision body managed by `SceneCollisionSystem`.
 */
class CollisionBody {

	/**
	 * Constructs a collision body handle. Normally created via `SceneCollisionSystem.registerObject()`.
	 *
	 * @param {SceneCollisionSystem} system - Owning collision system.
	 * @param {number} id - Unique monotonic body ID.
	 * @param {Object} object3D - Bound Three.js `Object3D`.
	 * @param {Object} config - Resolved configuration.
	 */
	constructor( system, id, object3D, config ) {

		this._system = system;
		this.id = id;
		this.object = object3D;

		this.mode = config.mode;
		this.shape = config.shape;
		this.requestedShape = config.requestedShape;
		this.collisionEnabled = config.collisionEnabled;
		this.layer = config.layer;
		this.mask = config.mask;
		this.mass = config.mass;
		this.invMass = ( this.mode === COLLISION_MODES.DYNAMIC && this.mass > 0 ) ? ( 1 / this.mass ) : 0;
		this.restitution = config.restitution;
		this.friction = config.friction;
		this.linearDamping = config.linearDamping;
		this.preventPhasing = config.preventPhasing;
		this.userData = config.userData;

		this.position = config.position.clone();
		this.quaternion = config.quaternion.clone();
		this.velocity = config.velocity.clone();
		this.centerOffset = config.centerOffset.clone();
		this.halfExtents = config.halfExtents.clone();
		this.radius = config.radius;
		this.halfHeight = config.halfHeight;
		this.isAxisAligned = _isIdentityQuaternion( this.quaternion );

		// Initial registration snapshot (for deterministic reset() & evaluate())
		this._initialPosition = this.position.clone();
		this._initialQuaternion = this.quaternion.clone();
		this._initialVelocity = this.velocity.clone();

		// Kinematic tracking
		this._lastSyncedPos = this.position.clone();
		this._useKinematicVelocity = this.mode === COLLISION_MODES.KINEMATIC && this.velocity.lengthSq() > 0;
		this._subDeltaX = 0;
		this._subDeltaY = 0;
		this._subDeltaZ = 0;
		this._stepStartX = this.position.x;
		this._stepStartY = this.position.y;
		this._stepStartZ = this.position.z;

		// Cached world collider center & broadphase AABB (flat numeric fields for fast access)
		this._cx = 0;
		this._cy = 0;
		this._cz = 0;
		this._aabbMinX = 0;
		this._aabbMinY = 0;
		this._aabbMinZ = 0;
		this._aabbMaxX = 0;
		this._aabbMaxY = 0;
		this._aabbMaxZ = 0;

		// The space around that box in which the pairs of `_findPairs()` stay complete
		this._reachMinX = 0;
		this._reachMinY = 0;
		this._reachMinZ = 0;
		this._reachMaxX = 0;
		this._reachMaxY = 0;
		this._reachMaxZ = 0;

		this._unregistered = false;
		this._refreshWorldBounds();

	}

	/**
	 * Alias for `this.object`.
	 *
	 * @return {Object} Bound Three.js `Object3D`.
	 */
	get object3D() {

		return this.object;

	}

	/**
	 * Toggles collision participation for this specific body without affecting other bodies.
	 *
	 * @param {boolean} enabled - Whether this body participates in collision detection/resolution.
	 * @return {CollisionBody} This body handle for chaining.
	 */
	setCollisionEnabled( enabled ) {

		const next = Boolean( enabled );

		if ( this.collisionEnabled !== next ) {

			this.collisionEnabled = next;
			if ( this._system ) this._system._invalidateSnapshotCache();

		}

		return this;

	}

	/**
	 * Returns whether collision is currently enabled for this body.
	 *
	 * @return {boolean} Active per-body collision flag.
	 */
	isCollisionEnabled() {

		return this.collisionEnabled;

	}

	/**
	 * Sets linear velocity (meters/second). Accepts `( x, y, z )`, `Vector3`, or `[ x, y, z ]`.
	 *
	 * @param {number|Array<number>|Object} x - X component, vector, or array.
	 * @param {number} [y] - Y component.
	 * @param {number} [z] - Z component.
	 * @return {CollisionBody} This body handle for chaining.
	 */
	setVelocity( x, y, z ) {

		if ( this.mode === COLLISION_MODES.STATIC ) {

			this.velocity.set( 0, 0, 0 );
			return this;

		}

		_readVec3Args( x, y, z, this.velocity );

		if ( this.mode === COLLISION_MODES.KINEMATIC ) {

			this._useKinematicVelocity = this.velocity.lengthSq() > 0;

		}

		if ( this._system ) {

			if ( this._system._currentStep === 0 && this._system.time === 0 ) {

				this._initialVelocity.copy( this.velocity );

			}

			this._system._invalidateSnapshotCache();

		}

		return this;

	}

	/**
	 * Applies an instantaneous linear impulse (kg*m/s) to a `DYNAMIC` body.
	 * Accepts `( x, y, z )`, `Vector3`, or `[ x, y, z ]`.
	 *
	 * @param {number|Array<number>|Object} x - Impulse X, vector, or array.
	 * @param {number} [y] - Impulse Y.
	 * @param {number} [z] - Impulse Z.
	 * @return {CollisionBody} This body handle for chaining.
	 */
	applyImpulse( x, y, z ) {

		if ( this.invMass <= 0 ) return this;

		_readVec3Args( x, y, z, _v1 );
		this.velocity.addScaledVector( _v1, this.invMass );

		if ( this._system ) {

			if ( this._system._currentStep === 0 && this._system.time === 0 ) {

				this._initialVelocity.copy( this.velocity );

			}

			this._system._invalidateSnapshotCache();

		}

		return this;

	}

	/**
	 * Switches the body's simulation mode (`STATIC`, `DYNAMIC`, or `KINEMATIC`).
	 *
	 * @param {'STATIC'|'DYNAMIC'|'KINEMATIC'} mode - New simulation mode.
	 * @return {CollisionBody} This body handle for chaining.
	 */
	setMode( mode ) {

		const next = _normalizeMode( mode );
		this.mode = next;

		if ( next === COLLISION_MODES.DYNAMIC ) {

			if ( ! Number.isFinite( this.mass ) || this.mass <= 0 ) this.mass = 1.0;
			this.invMass = 1 / this.mass;
			this._useKinematicVelocity = false;

		} else {

			this.invMass = 0;

			if ( next === COLLISION_MODES.STATIC ) {

				this.velocity.set( 0, 0, 0 );
				this._useKinematicVelocity = false;

			} else {

				this._lastSyncedPos.copy( this.position );

			}

		}

		if ( this._system ) this._system._invalidateSnapshotCache();
		return this;

	}

	/**
	 * Updates this body's collision layer bitmask.
	 *
	 * @param {number} layer - Bitmask from `COLLISION_LAYERS`.
	 * @return {CollisionBody} This body handle for chaining.
	 */
	setLayer( layer ) {

		this.layer = layer | 0;
		if ( this._system ) this._system._invalidateSnapshotCache();
		return this;

	}

	/**
	 * Updates this body's collision mask bitmask.
	 *
	 * @param {number} mask - Bitmask from `COLLISION_LAYERS`.
	 * @return {CollisionBody} This body handle for chaining.
	 */
	setMask( mask ) {

		this.mask = mask | 0;
		if ( this._system ) this._system._invalidateSnapshotCache();
		return this;

	}

	/**
	 * Unregisters this body from its owning `SceneCollisionSystem`.
	 *
	 * @return {boolean} `true` if successfully removed.
	 */
	unregister() {

		if ( this._unregistered || ! this._system ) return false;
		return this._system.unregisterObject( this );

	}

	/**
	 * Reads current world position and quaternion from the bound `Object3D`.
	 *
	 * @private
	 */
	_readTransformFromObject() {

		const obj = this.object;

		if ( obj.parent === null ) {

			this.position.copy( obj.position );
			this.quaternion.copy( obj.quaternion );

		} else {

			obj.updateWorldMatrix( true, false );

			if ( _isIdentityMatrix4( obj.parent.matrixWorld ) ) {

				this.position.copy( obj.position );
				this.quaternion.copy( obj.quaternion );

			} else {

				obj.matrixWorld.decompose( this.position, this.quaternion, _v1 );

			}

		}

		this.isAxisAligned = _isIdentityQuaternion( this.quaternion );

	}

	/**
	 * Writes simulated world position back to the bound `Object3D`.
	 *
	 * @private
	 */
	_writeTransformToObject() {

		const obj = this.object;

		if ( obj.parent === null ) {

			obj.position.copy( this.position );

		} else {

			obj.parent.updateWorldMatrix( true, false );

			if ( _isIdentityMatrix4( obj.parent.matrixWorld ) ) {

				obj.position.copy( this.position );

			} else {

				_v1.copy( this.position );
				obj.parent.worldToLocal( _v1 );
				obj.position.copy( _v1 );

			}

		}

	}

	/**
	 * Recomputes world-space collider center and broadphase AABB from current transform.
	 *
	 * @private
	 */
	_refreshWorldBounds() {

		const co = this.centerOffset;

		if ( co.x === 0 && co.y === 0 && co.z === 0 ) {

			this._cx = this.position.x;
			this._cy = this.position.y;
			this._cz = this.position.z;

		} else if ( this.isAxisAligned ) {

			this._cx = this.position.x + co.x;
			this._cy = this.position.y + co.y;
			this._cz = this.position.z + co.z;

		} else {

			_rotateByQuat( co.x, co.y, co.z, this.quaternion, _v1 );
			this._cx = this.position.x + _v1.x;
			this._cy = this.position.y + _v1.y;
			this._cz = this.position.z + _v1.z;

		}

		if ( this.shape === COLLISION_SHAPES.SPHERE ) {

			const r = this.radius;
			this._aabbMinX = this._cx - r;
			this._aabbMinY = this._cy - r;
			this._aabbMinZ = this._cz - r;
			this._aabbMaxX = this._cx + r;
			this._aabbMaxY = this._cy + r;
			this._aabbMaxZ = this._cz + r;

		} else if ( this.shape === COLLISION_SHAPES.CAPSULE ) {

			const r = this.radius;
			const hy = this.halfHeight + r;
			this._aabbMinX = this._cx - r;
			this._aabbMinY = this._cy - hy;
			this._aabbMinZ = this._cz - r;
			this._aabbMaxX = this._cx + r;
			this._aabbMaxY = this._cy + hy;
			this._aabbMaxZ = this._cz + r;

		} else if ( this.isAxisAligned ) {

			const hx = this.halfExtents.x;
			const hy = this.halfExtents.y;
			const hz = this.halfExtents.z;
			this._aabbMinX = this._cx - hx;
			this._aabbMinY = this._cy - hy;
			this._aabbMinZ = this._cz - hz;
			this._aabbMaxX = this._cx + hx;
			this._aabbMaxY = this._cy + hy;
			this._aabbMaxZ = this._cz + hz;

		} else {

			_quatToRotMat3( this.quaternion, _rotA );
			const hx = this.halfExtents.x;
			const hy = this.halfExtents.y;
			const hz = this.halfExtents.z;
			const ex = Math.abs( _rotA[ 0 ] ) * hx + Math.abs( _rotA[ 3 ] ) * hy + Math.abs( _rotA[ 6 ] ) * hz;
			const ey = Math.abs( _rotA[ 1 ] ) * hx + Math.abs( _rotA[ 4 ] ) * hy + Math.abs( _rotA[ 7 ] ) * hz;
			const ez = Math.abs( _rotA[ 2 ] ) * hx + Math.abs( _rotA[ 5 ] ) * hy + Math.abs( _rotA[ 8 ] ) * hz;

			this._aabbMinX = this._cx - ex;
			this._aabbMinY = this._cy - ey;
			this._aabbMinZ = this._cz - ez;
			this._aabbMaxX = this._cx + ex;
			this._aabbMaxY = this._cy + ey;
			this._aabbMaxZ = this._cz + ez;

		}

	}

}

/**
 * Toggleable Deterministic 3D Collision Physics & Camera Clearance System.
 *
 * Disabled by default (`enabled: false`) so motion-graphics, stylized, or ghosted
 * animations run undisturbed. Toggle on at any time with `setEnabled( true )` or `toggle()`.
 */
class SceneCollisionSystem {

	/**
	 * Constructs a new `SceneCollisionSystem`.
	 *
	 * @param {Object} [options={}] - Configuration options.
	 * @param {boolean} [options.enabled=false] - Master collision toggle (OFF by default).
	 * @param {Array<number>|Object} [options.gravity=[0,-9.81,0]] - World gravity acceleration (m/s^2).
	 * @param {?number} [options.floorY=null] - Optional infinite horizontal ground plane elevation.
	 * @param {number} [options.floorRestitution=0.25] - Ground plane restitution coefficient.
	 * @param {number} [options.floorFriction=0.6] - Ground plane Coulomb friction coefficient.
	 * @param {number} [options.substeps=4] - Physics substeps per `step( dt )`.
	 * @param {number} [options.solverIterations=4] - Contact solver iterations per substep.
	 * @param {?Function} [options.onCollision=null] - Optional callback `( contact ) => void`.
	 * @param {number} [options.snapshotInterval=0.5] - Keyframe cache spacing in seconds for `evaluate()`.
	 */
	constructor( options = {} ) {

		this.enabled = Boolean( options.enabled );
		this.gravity = _readVec3( options.gravity, 0, - 9.81, 0, new Vector3() );
		this.floorY = ( typeof options.floorY === 'number' && Number.isFinite( options.floorY ) ) ? options.floorY : null;
		this.floorRestitution = ( typeof options.floorRestitution === 'number' && Number.isFinite( options.floorRestitution ) )
			? Math.max( 0, Math.min( 1, options.floorRestitution ) )
			: 0.25;
		this.floorFriction = ( typeof options.floorFriction === 'number' && Number.isFinite( options.floorFriction ) )
			? Math.max( 0, options.floorFriction )
			: 0.6;
		this.substeps = ( typeof options.substeps === 'number' && Number.isFinite( options.substeps ) )
			? Math.max( 1, Math.floor( options.substeps ) )
			: 4;
		this.solverIterations = ( typeof options.solverIterations === 'number' && Number.isFinite( options.solverIterations ) )
			? Math.max( 1, Math.floor( options.solverIterations ) )
			: 4;
		this.onCollision = ( typeof options.onCollision === 'function' ) ? options.onCollision : null;
		this.snapshotInterval = ( typeof options.snapshotInterval === 'number' && Number.isFinite( options.snapshotInterval ) && options.snapshotInterval > 0 )
			? options.snapshotInterval
			: 0.5;

		this.time = 0;

		/** @private */
		this._nextBodyId = 1;
		/** @private */
		this._bodies = [];
		/** @private */
		this._objectMap = new Map();
		/** @private */
		this._contacts = [];
		/** @private */
		this._stepContactIndex = new Map();

		// Pairs of bodies that can touch, as `i * bodies.length + j` in ascending order
		/** @private */
		this._kinematicStaticPairs = [];
		/** @private */
		this._dynamicPairs = [];
		/** @private */
		this._dynamicStaticPairs = [];
		/** @private */
		this._sweepOrder = [];
		/** @private */
		this._pairsStale = true;
		/** @private */
		this._reach = 0;

		// Deterministic offline evaluation state & keyframe snapshot cache
		/** @private */
		this._currentStep = 0;
		/** @private */
		this._evalFixedDt = 1 / 60;
		/** @private */
		this._evalTimelineValid = false;
		/** @private */
		this._snapshots = new Map();
		/** @private */
		this._displayIsInterpolated = false;
		/** @private */
		this._interpStep = - 1;
		/** @private */
		this._interpSnapA = null;
		/** @private */
		this._interpSnapB = null;

	}

	/**
	 * Enables or disables all collision physics and camera clearance.
	 *
	 * @param {boolean} enabled - New master switch state.
	 * @return {SceneCollisionSystem} This instance for chaining.
	 */
	setEnabled( enabled ) {

		this.enabled = Boolean( enabled );
		return this;

	}

	/**
	 * Returns whether collision physics is currently enabled.
	 *
	 * @return {boolean} Current master switch state.
	 */
	isEnabled() {

		return this.enabled;

	}

	/**
	 * Toggles the master collision switch ON or OFF.
	 *
	 * @return {boolean} New master switch state.
	 */
	toggle() {

		this.enabled = ! this.enabled;
		return this.enabled;

	}

	/**
	 * Registers a Three.js `Object3D` as a `STATIC`, `DYNAMIC`, or `KINEMATIC` collision body.
	 *
	 * Captures an initial transform & velocity snapshot so `reset()` and `evaluate()` are
	 * 100% deterministic across random timeline seeks.
	 *
	 * @param {Object} object3D - Three.js `Object3D` (Mesh, Group, etc.).
	 * @param {Object} [options={}] - Body configuration.
	 * @param {'STATIC'|'DYNAMIC'|'KINEMATIC'} [options.mode='DYNAMIC'] - Simulation mode.
	 * @param {'AUTO'|'BOX'|'SPHERE'|'CAPSULE'} [options.shape='AUTO'] - Collision primitive shape.
	 * @param {boolean} [options.collisionEnabled=true] - Per-object collision toggle.
	 * @param {number} [options.layer=COLLISION_LAYERS.DEFAULT] - Layer bitmask.
	 * @param {number} [options.mask=COLLISION_LAYERS.ALL] - Interaction mask bitmask.
	 * @param {number} [options.mass=1.0] - Body mass in kg (for `DYNAMIC` bodies).
	 * @param {number} [options.restitution=0.3] - Bounciness `[0..1]`.
	 * @param {number} [options.friction=0.5] - Coulomb friction coefficient `>= 0`.
	 * @param {number} [options.linearDamping=0.02] - Exponential linear damping rate (1/s).
	 * @param {Array<number>|Object} [options.velocity=[0,0,0]] - Initial linear velocity (m/s).
	 * @param {boolean} [options.preventPhasing=true] - Clamps/slides `KINEMATIC` bodies out of `STATIC` geometry & `floorY`.
	 * @param {number} [options.radius] - Optional explicit radius (for `SPHERE` / `CAPSULE`).
	 * @param {number} [options.halfHeight] - Optional explicit inner-segment half-height (for `CAPSULE`).
	 * @param {number} [options.height] - Optional explicit total height (for `CAPSULE`).
	 * @param {Array<number>|Object} [options.halfExtents] - Optional explicit half-extents (for `BOX`).
	 * @param {Array<number>|Object} [options.size] - Optional explicit full dimensions (for `BOX`).
	 * @param {Array<number>|Object} [options.centerOffset] - Optional local collider center offset.
	 * @param {Object} [options.userData] - Optional user metadata.
	 * @return {CollisionBody} Body control handle.
	 */
	registerObject( object3D, options = {} ) {

		if ( ! object3D || typeof object3D !== 'object' ) {

			throw new Error( 'SceneCollisionSystem.registerObject: object3D must be a valid Three.js Object3D.' );

		}

		// Replace any prior registration for the same Object3D cleanly
		if ( this._objectMap.has( object3D ) ) {

			this.unregisterObject( object3D );

		}

		object3D.updateWorldMatrix( true, true );
		object3D.matrixWorld.decompose( _v2, _q1, _v3 );

		const mode = _normalizeMode( options.mode );
		const requestedShape = _normalizeShape( options.shape );
		const shapeParams = _resolveShapeParameters( object3D, options, _v2, _q1, _v3 );

		const velocity = _readVec3( options.velocity, 0, 0, 0, new Vector3() );
		if ( mode === COLLISION_MODES.STATIC ) velocity.set( 0, 0, 0 );

		const mass = ( typeof options.mass === 'number' && Number.isFinite( options.mass ) && options.mass > 0 )
			? options.mass
			: 1.0;

		const body = new CollisionBody( this, this._nextBodyId ++, object3D, {
			mode,
			shape: shapeParams.shape,
			requestedShape,
			collisionEnabled: options.collisionEnabled !== undefined ? Boolean( options.collisionEnabled ) : true,
			layer: ( typeof options.layer === 'number' && Number.isFinite( options.layer ) ) ? ( options.layer | 0 ) : COLLISION_LAYERS.DEFAULT,
			mask: ( typeof options.mask === 'number' && Number.isFinite( options.mask ) ) ? ( options.mask | 0 ) : COLLISION_LAYERS.ALL,
			mass: mode === COLLISION_MODES.DYNAMIC ? mass : 0,
			restitution: ( typeof options.restitution === 'number' && Number.isFinite( options.restitution ) )
				? Math.max( 0, Math.min( 1, options.restitution ) )
				: 0.3,
			friction: ( typeof options.friction === 'number' && Number.isFinite( options.friction ) )
				? Math.max( 0, options.friction )
				: 0.5,
			linearDamping: ( typeof options.linearDamping === 'number' && Number.isFinite( options.linearDamping ) )
				? Math.max( 0, options.linearDamping )
				: 0.02,
			preventPhasing: options.preventPhasing !== undefined ? Boolean( options.preventPhasing ) : true,
			userData: options.userData || {},
			position: _v2,
			quaternion: _q1,
			velocity,
			centerOffset: shapeParams.centerOffset,
			halfExtents: shapeParams.halfExtents,
			radius: shapeParams.radius,
			halfHeight: shapeParams.halfHeight
		} );

		this._bodies.push( body );
		this._objectMap.set( object3D, body );
		this._invalidateSnapshotCache();
		return body;

	}

	/**
	 * Convenience helper that traverses a Three.js `Scene` or `Group` and registers static
	 * architectural meshes as `STATIC` environment colliders.
	 *
	 * @param {Object} scene - Root `Scene`, `Group`, or `Mesh`.
	 * @param {Object} [options={}] - Registration defaults and filter options.
	 * @param {'AUTO'|'BOX'|'SPHERE'|'CAPSULE'} [options.shape='AUTO'] - Shape mode for discovered meshes.
	 * @param {number} [options.layer=COLLISION_LAYERS.ENVIRONMENT] - Layer bitmask.
	 * @param {number} [options.mask=COLLISION_LAYERS.ALL] - Interaction mask bitmask.
	 * @param {number} [options.restitution=0.25] - Surface restitution.
	 * @param {number} [options.friction=0.6] - Surface friction.
	 * @param {boolean} [options.includeHidden=false] - Whether to include `visible === false` meshes.
	 * @param {boolean} [options.skipRegistered=true] - Skip meshes already registered in this system.
	 * @param {?Function} [options.filter=null] - Optional predicate `( mesh ) => boolean`.
	 * @return {Array<CollisionBody>} Array of newly registered static body handles.
	 */
	registerSceneStatic( scene, options = {} ) {

		if ( ! scene || typeof scene.traverse !== 'function' ) return [];

		const includeHidden = Boolean( options.includeHidden );
		const skipRegistered = options.skipRegistered !== false;
		const filter = ( typeof options.filter === 'function' ) ? options.filter : null;
		const layer = ( typeof options.layer === 'number' && Number.isFinite( options.layer ) )
			? ( options.layer | 0 )
			: COLLISION_LAYERS.ENVIRONMENT;
		const mask = ( typeof options.mask === 'number' && Number.isFinite( options.mask ) )
			? ( options.mask | 0 )
			: COLLISION_LAYERS.ALL;
		const restitution = ( typeof options.restitution === 'number' && Number.isFinite( options.restitution ) )
			? options.restitution
			: 0.25;
		const friction = ( typeof options.friction === 'number' && Number.isFinite( options.friction ) )
			? options.friction
			: 0.6;
		const shape = options.shape !== undefined ? options.shape : COLLISION_SHAPES.AUTO;

		const registered = [];

		scene.traverse( ( child ) => {

			if ( ! child.isMesh || ! child.geometry ) return;
			if ( ! includeHidden && child.visible === false ) return;
			if ( child.userData && ( child.userData.ignoreCollision || child.userData.noCollision ) ) return;
			if ( skipRegistered && this._objectMap.has( child ) ) return;

			const posAttr = child.geometry.getAttribute ? child.geometry.getAttribute( 'position' ) : null;
			if ( ! posAttr || posAttr.count === 0 ) return;

			if ( filter !== null && ! filter( child ) ) return;

			const body = this.registerObject( child, {
				mode: COLLISION_MODES.STATIC,
				shape,
				layer,
				mask,
				restitution,
				friction
			} );
			registered.push( body );

		} );

		return registered;

	}

	/**
	 * Looks up the `CollisionBody` handle for a registered `Object3D` or handle.
	 *
	 * @param {Object} objectOrHandle - Three.js `Object3D` or `CollisionBody`.
	 * @return {?CollisionBody} Matching body handle or `null`.
	 */
	getBody( objectOrHandle ) {

		if ( ! objectOrHandle ) return null;

		if ( objectOrHandle instanceof CollisionBody ) {

			return ( objectOrHandle._system === this && ! objectOrHandle._unregistered ) ? objectOrHandle : null;

		}

		return this._objectMap.get( objectOrHandle ) || null;

	}

	/**
	 * Returns a shallow array of all currently registered bodies.
	 *
	 * @return {Array<CollisionBody>} Registered bodies.
	 */
	getBodies() {

		return this._bodies.slice();

	}

	/**
	 * Enables or disables collision on a specific registered object or handle.
	 *
	 * @param {Object} objectOrHandle - Three.js `Object3D` or `CollisionBody`.
	 * @param {boolean} enabled - Per-object collision state.
	 * @return {SceneCollisionSystem} This instance for chaining.
	 */
	setObjectCollisionEnabled( objectOrHandle, enabled ) {

		const body = this.getBody( objectOrHandle );
		if ( body ) body.setCollisionEnabled( enabled );
		return this;

	}

	/**
	 * Unregisters a previously registered `Object3D` or `CollisionBody` handle.
	 *
	 * @param {Object} objectOrHandle - Three.js `Object3D` or `CollisionBody`.
	 * @return {boolean} `true` if a body was removed.
	 */
	unregisterObject( objectOrHandle ) {

		const body = this.getBody( objectOrHandle );
		if ( ! body ) return false;

		const idx = this._bodies.indexOf( body );
		if ( idx !== - 1 ) this._bodies.splice( idx, 1 );

		this._objectMap.delete( body.object );
		body._unregistered = true;
		body._system = null;
		this._invalidateSnapshotCache();
		return true;

	}

	/**
	 * Toggleable camera spring-arm clearance solver.
	 *
	 * When `this.enabled === false` (or `options.enabled === false`), returns immediately
	 * without touching `camera.position`. When active, sweeps a sphere of `cameraRadius`
	 * from `targetPos` toward `camera.position` against qualifying `STATIC` bodies and pulls
	 * `camera.position` forward along the sightline to prevent wall/pillar clipping.
	 *
	 * @param {Object} camera - Three.js `Camera` (or any `Object3D` with `.position`).
	 * @param {Array<number>|Object} targetPos - World-space subject/focus position.
	 * @param {Object} [options={}] - Spring-arm configuration.
	 * @param {boolean} [options.enabled=true] - Optional per-call toggle override.
	 * @param {number} [options.cameraRadius=0.22] - Clearance sphere radius in meters.
	 * @param {number} [options.mask] - Layer mask to collide against (defaults to `ENVIRONMENT | DEFAULT`).
	 * @param {number} [options.minDistance=0.05] - Minimum pull-in distance from `targetPos`.
	 * @return {{ adjusted: boolean, distance: number, position: Vector3, hitBody: ?CollisionBody, hitNormal: ?Vector3 }} Resolution result.
	 */
	resolveCameraCollision( camera, targetPos, options = {} ) {

		const hasParentTransform = camera.parent !== null && ( camera.parent.updateWorldMatrix( true, false ), ! _isIdentityMatrix4( camera.parent.matrixWorld ) );

		if ( hasParentTransform ) {

			camera.updateWorldMatrix( true, false );
			_v4.setFromMatrixPosition( camera.matrixWorld );

		} else {

			_v4.copy( camera.position );

		}

		_readVec3( targetPos, 0, 0, 0, _v5 );

		const ox = _v5.x;
		const oy = _v5.y;
		const oz = _v5.z;
		const dxRaw = _v4.x - ox;
		const dyRaw = _v4.y - oy;
		const dzRaw = _v4.z - oz;
		const fullDist = Math.sqrt( dxRaw * dxRaw + dyRaw * dyRaw + dzRaw * dzRaw );

		if ( ! this.enabled || options.enabled === false || fullDist < 1e-6 ) {

			return {
				adjusted: false,
				distance: fullDist,
				position: _v4.clone(),
				hitBody: null,
				hitNormal: null
			};

		}

		const invDist = 1 / fullDist;
		const dx = dxRaw * invDist;
		const dy = dyRaw * invDist;
		const dz = dzRaw * invDist;

		const rawRadius = ( typeof options.cameraRadius === 'number' ) ? options.cameraRadius : options.radius;
		const camRadius = ( typeof rawRadius === 'number' && Number.isFinite( rawRadius ) && rawRadius >= 0 ) ? rawRadius : 0.22;
		const mask = ( typeof options.mask === 'number' && Number.isFinite( options.mask ) )
			? ( options.mask | 0 )
			: ( COLLISION_LAYERS.ENVIRONMENT | COLLISION_LAYERS.DEFAULT );
		const minDistance = ( typeof options.minDistance === 'number' && Number.isFinite( options.minDistance ) && options.minDistance >= 0 )
			? Math.min( options.minDistance, fullDist )
			: Math.min( 0.05, fullDist );

		let bestT = fullDist;
		let bestBody = null;
		let bestNx = 0;
		let bestNy = 1;
		let bestNz = 0;

		const bodies = this._bodies;

		for ( let i = 0; i < bodies.length; i ++ ) {

			const body = bodies[ i ];
			if ( body.mode !== COLLISION_MODES.STATIC ) continue;
			if ( ! body.collisionEnabled ) continue;
			if ( ( body.layer & mask ) === 0 ) continue;
			if ( ( body.mask & COLLISION_LAYERS.CAMERA ) === 0 ) continue;

			_sweepHit.hit = false;
			let hit = false;

			if ( body.shape === COLLISION_SHAPES.BOX ) {

				hit = _sweepSphereAgainstBox( ox, oy, oz, dx, dy, dz, bestT, camRadius, body );

			} else if ( body.shape === COLLISION_SHAPES.SPHERE ) {

				hit = _sweepSphereAgainstSphere( ox, oy, oz, dx, dy, dz, bestT, body._cx, body._cy, body._cz, body.radius + camRadius );

			} else if ( body.shape === COLLISION_SHAPES.CAPSULE ) {

				hit = _sweepSphereAgainstCapsule( ox, oy, oz, dx, dy, dz, bestT, camRadius, body );

			}

			if ( hit && _sweepHit.t < bestT ) {

				bestT = _sweepHit.t;
				bestBody = body;
				bestNx = _sweepHit.nx;
				bestNy = _sweepHit.ny;
				bestNz = _sweepHit.nz;

			}

		}

		if ( bestBody === null ) {

			return {
				adjusted: false,
				distance: fullDist,
				position: _v4.clone(),
				hitBody: null,
				hitNormal: null
			};

		}

		const clampedDist = Math.max( minDistance, Math.min( fullDist, bestT ) );
		const newPos = new Vector3(
			ox + dx * clampedDist,
			oy + dy * clampedDist,
			oz + dz * clampedDist
		);

		if ( hasParentTransform ) {

			_v1.copy( newPos );
			camera.parent.worldToLocal( _v1 );
			camera.position.copy( _v1 );

		} else {

			camera.position.copy( newPos );

		}

		return {
			adjusted: true,
			distance: clampedDist,
			position: newPos,
			hitBody: bestBody,
			hitNormal: new Vector3( bestNx, bestNy, bestNz )
		};

	}

	/**
	 * Alias for `resolveCameraCollision( camera, targetPos, options )`.
	 *
	 * @param {Object} camera - Three.js `Camera`.
	 * @param {Array<number>|Object} targetPos - World-space subject/focus position.
	 * @param {Object} [options={}] - Spring-arm configuration.
	 * @return {{ adjusted: boolean, distance: number, position: Vector3, hitBody: ?CollisionBody, hitNormal: ?Vector3 }} Resolution result.
	 */
	resolveCamera( camera, targetPos, options = {} ) {

		return this.resolveCameraCollision( camera, targetPos, options );

	}

	/**
	 * Returns the list of contacts recorded during the most recent simulation step.
	 *
	 * @return {Array<{ bodyA: CollisionBody, bodyB: ?CollisionBody, normal: Vector3, penetration: number, point: Vector3, relativeSpeed: number }>} Active contacts.
	 */
	getContacts() {

		return this._contacts;

	}

	/**
	 * Advances the collision physics simulation forward by `dt` seconds.
	 *
	 * Clean zero-overhead no-op when `this.enabled === false`.
	 *
	 * @param {number} dt - Time step in seconds.
	 * @return {SceneCollisionSystem} This instance for chaining.
	 */
	step( dt ) {

		if ( ! this.enabled ) return this;
		if ( typeof dt !== 'number' || ! Number.isFinite( dt ) || dt <= 0 ) return this;

		this._evalTimelineValid = false;
		this._displayIsInterpolated = false;
		this._interpStep = - 1;
		this._interpSnapA = null;
		this._interpSnapB = null;

		this._stepInternal( dt, true, true );
		this.time += dt;
		this._syncAllVisuals();
		return this;

	}

	/**
	 * Pure-time deterministic offline evaluator.
	 *
	 * Uses a periodic `Float64` keyframe snapshot cache (default every `0.5s`) and fixed-step
	 * replay so random timeline seeks (forward, backward, or sub-frame) produce bit-for-bit
	 * identical positions and velocities.
	 *
	 * Clean zero-overhead no-op when `this.enabled === false`.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds (clamped to `>= 0`).
	 * @param {number} [fixedDt=1/60] - Fixed simulation step size in seconds.
	 * @return {SceneCollisionSystem} This instance for chaining.
	 */
	evaluate( timeSeconds, fixedDt = 1 / 60 ) {

		if ( ! this.enabled ) return this;

		const dt = ( typeof fixedDt === 'number' && Number.isFinite( fixedDt ) && fixedDt > 0 ) ? fixedDt : ( 1 / 60 );

		if ( Math.abs( dt - this._evalFixedDt ) > 1e-12 ) {

			this._evalFixedDt = dt;
			this._invalidateSnapshotCache();

		}

		const t = ( typeof timeSeconds === 'number' && Number.isFinite( timeSeconds ) && timeSeconds > 0 ) ? timeSeconds : 0;
		const exactSteps = t / dt;
		let k = Math.floor( exactSteps );
		let alpha = exactSteps - k;

		if ( alpha < 1e-9 ) {

			alpha = 0;

		} else if ( 1 - alpha < 1e-9 ) {

			k += 1;
			alpha = 0;

		}

		this._ensureStepZeroSnapshot();

		if ( alpha === 0 ) {

			this._seekToStep( k, dt );
			this.time = k * dt;
			this._displayIsInterpolated = false;
			this._syncAllVisuals();
			return this;

		}

		if ( this._interpStep !== k || this._interpSnapA === null || this._interpSnapB === null ) {

			this._seekToStep( k, dt );
			const snapA = this._captureSnapshot( k );
			this._advanceSingleEvalStep( dt );
			const snapB = this._captureSnapshot( k + 1 );
			this._restoreSnapshot( snapA );
			this._interpStep = k;
			this._interpSnapA = snapA;
			this._interpSnapB = snapB;

		}

		this._applyInterpolatedDisplay( this._interpSnapA, this._interpSnapB, alpha );
		this.time = t;
		return this;

	}

	/**
	 * Restores all registered bodies to their exact initial registration snapshot
	 * and syncs `Object3D` transforms.
	 *
	 * @return {SceneCollisionSystem} This instance for chaining.
	 */
	reset() {

		const bodies = this._bodies;

		for ( let i = 0; i < bodies.length; i ++ ) {

			const body = bodies[ i ];
			body.position.copy( body._initialPosition );
			body.quaternion.copy( body._initialQuaternion );
			body.velocity.copy( body._initialVelocity );
			body._lastSyncedPos.copy( body._initialPosition );
			body.isAxisAligned = _isIdentityQuaternion( body.quaternion );
			body._useKinematicVelocity = body.mode === COLLISION_MODES.KINEMATIC && body.velocity.lengthSq() > 0;
			body._refreshWorldBounds();

		}

		this._contacts.length = 0;
		this._stepContactIndex.clear();
		this._currentStep = 0;
		this.time = 0;
		this._invalidateSnapshotCache();
		this._syncAllVisuals();
		return this;

	}

	/**
	 * Unregisters all bodies and clears cached snapshots and contacts.
	 *
	 * @return {SceneCollisionSystem} This instance for chaining.
	 */
	clear() {

		const bodies = this._bodies;

		for ( let i = 0; i < bodies.length; i ++ ) {

			bodies[ i ]._unregistered = true;
			bodies[ i ]._system = null;

		}

		this._bodies.length = 0;
		this._objectMap.clear();
		this._contacts.length = 0;
		this._stepContactIndex.clear();
		this._currentStep = 0;
		this.time = 0;
		this._invalidateSnapshotCache();
		return this;

	}

	/**
	 * Releases all bodies, cached snapshots, and callback references.
	 *
	 * @return {SceneCollisionSystem} This instance for chaining.
	 */
	dispose() {

		this.clear();
		this.onCollision = null;
		return this;

	}

	// ========================================================================
	// Internal Solver & Snapshot Machinery
	// ========================================================================

	/**
	 * Invalidates cached `evaluate()` keyframe snapshots.
	 *
	 * @private
	 */
	_invalidateSnapshotCache() {

		this._snapshots.clear();
		this._evalTimelineValid = false;
		this._displayIsInterpolated = false;
		this._interpStep = - 1;
		this._interpSnapA = null;
		this._interpSnapB = null;

	}

	/**
	 * Ensures step-0 initial snapshot exists in the snapshot cache.
	 *
	 * @private
	 */
	_ensureStepZeroSnapshot() {

		if ( this._snapshots.has( 0 ) ) return;

		const bodies = this._bodies;
		const data = new Float64Array( bodies.length * STATE_STRIDE );

		for ( let i = 0; i < bodies.length; i ++ ) {

			const b = bodies[ i ];
			const o = i * STATE_STRIDE;
			data[ o ] = b._initialPosition.x;
			data[ o + 1 ] = b._initialPosition.y;
			data[ o + 2 ] = b._initialPosition.z;
			data[ o + 3 ] = b._initialVelocity.x;
			data[ o + 4 ] = b._initialVelocity.y;
			data[ o + 5 ] = b._initialVelocity.z;
			data[ o + 6 ] = b._initialQuaternion.x;
			data[ o + 7 ] = b._initialQuaternion.y;
			data[ o + 8 ] = b._initialQuaternion.z;
			data[ o + 9 ] = b._initialQuaternion.w;
			data[ o + 10 ] = b._initialPosition.x;
			data[ o + 11 ] = b._initialPosition.y;
			data[ o + 12 ] = b._initialPosition.z;

		}

		this._snapshots.set( 0, {
			step: 0,
			data,
			contacts: []
		} );

	}

	/**
	 * Captures an exact 64-bit IEEE-754 state snapshot at `stepIndex`.
	 *
	 * @private
	 * @param {number} stepIndex - Integer step index.
	 * @return {{ step: number, data: Float64Array, contacts: Array<Object> }} Captured snapshot.
	 */
	_captureSnapshot( stepIndex ) {

		const bodies = this._bodies;
		const data = new Float64Array( bodies.length * STATE_STRIDE );

		for ( let i = 0; i < bodies.length; i ++ ) {

			const b = bodies[ i ];
			const o = i * STATE_STRIDE;
			data[ o ] = b.position.x;
			data[ o + 1 ] = b.position.y;
			data[ o + 2 ] = b.position.z;
			data[ o + 3 ] = b.velocity.x;
			data[ o + 4 ] = b.velocity.y;
			data[ o + 5 ] = b.velocity.z;
			data[ o + 6 ] = b.quaternion.x;
			data[ o + 7 ] = b.quaternion.y;
			data[ o + 8 ] = b.quaternion.z;
			data[ o + 9 ] = b.quaternion.w;
			data[ o + 10 ] = b._lastSyncedPos.x;
			data[ o + 11 ] = b._lastSyncedPos.y;
			data[ o + 12 ] = b._lastSyncedPos.z;

		}

		const contactsCopy = new Array( this._contacts.length );

		for ( let i = 0; i < this._contacts.length; i ++ ) {

			const c = this._contacts[ i ];
			contactsCopy[ i ] = {
				bodyA: c.bodyA,
				bodyB: c.bodyB,
				normal: c.normal.clone(),
				penetration: c.penetration,
				point: c.point.clone(),
				relativeSpeed: c.relativeSpeed
			};

		}

		return {
			step: stepIndex,
			data,
			contacts: contactsCopy
		};

	}

	/**
	 * Restores exact 64-bit state from a cached snapshot.
	 *
	 * @private
	 * @param {{ step: number, data: Float64Array, contacts: Array<Object> }} snap - Snapshot to restore.
	 */
	_restoreSnapshot( snap ) {

		const bodies = this._bodies;
		const data = snap.data;

		for ( let i = 0; i < bodies.length; i ++ ) {

			const b = bodies[ i ];
			const o = i * STATE_STRIDE;
			b.position.set( data[ o ], data[ o + 1 ], data[ o + 2 ] );
			b.velocity.set( data[ o + 3 ], data[ o + 4 ], data[ o + 5 ] );
			b.quaternion.set( data[ o + 6 ], data[ o + 7 ], data[ o + 8 ], data[ o + 9 ] );
			b._lastSyncedPos.set( data[ o + 10 ], data[ o + 11 ], data[ o + 12 ] );
			b.isAxisAligned = _isIdentityQuaternion( b.quaternion );
			b._refreshWorldBounds();

		}

		this._contacts.length = 0;

		for ( let i = 0; i < snap.contacts.length; i ++ ) {

			const c = snap.contacts[ i ];
			this._contacts.push( {
				bodyA: c.bodyA,
				bodyB: c.bodyB,
				normal: c.normal.clone(),
				penetration: c.penetration,
				point: c.point.clone(),
				relativeSpeed: c.relativeSpeed
			} );

		}

		this._currentStep = snap.step;
		this._evalTimelineValid = true;
		this._displayIsInterpolated = false;

	}

	/**
	 * Advances canonical `evaluate()` state by one fixed step and caches periodic snapshots.
	 *
	 * @private
	 * @param {number} fixedDt - Fixed step duration.
	 */
	_advanceSingleEvalStep( fixedDt ) {

		this._stepInternal( fixedDt, true, false );
		this._currentStep ++;

		const intervalSteps = Math.max( 1, Math.round( this.snapshotInterval / fixedDt ) );

		if ( this._currentStep % intervalSteps === 0 && ! this._snapshots.has( this._currentStep ) ) {

			this._snapshots.set( this._currentStep, this._captureSnapshot( this._currentStep ) );

		}

	}

	/**
	 * Seeks canonical deterministic simulation state to integer step `targetStep`.
	 *
	 * @private
	 * @param {number} targetStep - Non-negative integer step index.
	 * @param {number} fixedDt - Fixed step duration.
	 */
	_seekToStep( targetStep, fixedDt ) {

		if ( this._displayIsInterpolated && this._interpSnapA !== null ) {

			this._restoreSnapshot( this._interpSnapA );

		}

		if ( this._evalTimelineValid && this._currentStep === targetStep ) return;

		let bestStep = - 1;
		let bestSnap = null;

		if ( this._evalTimelineValid && this._currentStep <= targetStep ) {

			bestStep = this._currentStep;

		}

		for ( const [ stepKey, snap ] of this._snapshots.entries() ) {

			if ( stepKey <= targetStep && stepKey > bestStep ) {

				bestStep = stepKey;
				bestSnap = snap;

			}

		}

		if ( bestSnap !== null ) {

			this._restoreSnapshot( bestSnap );

		} else if ( ! this._evalTimelineValid || this._currentStep > targetStep ) {

			const snap0 = this._snapshots.get( 0 );
			if ( snap0 ) this._restoreSnapshot( snap0 );

		}

		while ( this._currentStep < targetStep ) {

			this._advanceSingleEvalStep( fixedDt );

		}

	}

	/**
	 * Applies linear / slerp display interpolation between adjacent snapshots for sub-frame seeks.
	 *
	 * @private
	 * @param {Object} snapA - Snapshot at step `k`.
	 * @param {Object} snapB - Snapshot at step `k + 1`.
	 * @param {number} alpha - Interpolation weight in `(0, 1)`.
	 */
	_applyInterpolatedDisplay( snapA, snapB, alpha ) {

		const invAlpha = 1 - alpha;
		const da = snapA.data;
		const db = snapB.data;
		const bodies = this._bodies;

		for ( let i = 0; i < bodies.length; i ++ ) {

			const b = bodies[ i ];
			const o = i * STATE_STRIDE;

			b.position.set(
				da[ o ] * invAlpha + db[ o ] * alpha,
				da[ o + 1 ] * invAlpha + db[ o + 1 ] * alpha,
				da[ o + 2 ] * invAlpha + db[ o + 2 ] * alpha
			);
			b.velocity.set(
				da[ o + 3 ] * invAlpha + db[ o + 3 ] * alpha,
				da[ o + 4 ] * invAlpha + db[ o + 4 ] * alpha,
				da[ o + 5 ] * invAlpha + db[ o + 5 ] * alpha
			);
			_q1.set( da[ o + 6 ], da[ o + 7 ], da[ o + 8 ], da[ o + 9 ] );
			_q2.set( db[ o + 6 ], db[ o + 7 ], db[ o + 8 ], db[ o + 9 ] );
			b.quaternion.copy( _q1 ).slerp( _q2, alpha );
			b.isAxisAligned = _isIdentityQuaternion( b.quaternion );
			b._refreshWorldBounds();

		}

		this._displayIsInterpolated = true;
		this._syncAllVisuals();

	}

	/**
	 * Syncs all simulated body transforms back to their Three.js `Object3D`s.
	 *
	 * @private
	 */
	_syncAllVisuals() {

		const bodies = this._bodies;

		for ( let i = 0; i < bodies.length; i ++ ) {

			const b = bodies[ i ];
			if ( b.mode === COLLISION_MODES.STATIC ) continue;
			b._writeTransformToObject();

		}

	}

	/**
	 * Records or updates a deduplicated contact entry for the active step.
	 *
	 * @private
	 * @param {CollisionBody} bodyA - First body.
	 * @param {?CollisionBody} bodyB - Second body or `null` for floor.
	 * @param {number} nx - Normal X (B -> A).
	 * @param {number} ny - Normal Y (B -> A).
	 * @param {number} nz - Normal Z (B -> A).
	 * @param {number} penetration - Overlap depth.
	 * @param {number} px - Contact point X.
	 * @param {number} py - Contact point Y.
	 * @param {number} pz - Contact point Z.
	 * @param {number} relativeSpeed - Pre-impulse closing speed along normal.
	 */
	_recordContact( bodyA, bodyB, nx, ny, nz, penetration, px, py, pz, relativeSpeed ) {

		const idA = bodyA.id;
		const idB = bodyB ? bodyB.id : 0;
		const lo = idA < idB ? idA : idB;
		const hi = idA < idB ? idB : idA;
		const key = lo * 1048576 + hi;

		const existingIdx = this._stepContactIndex.get( key );

		if ( existingIdx === undefined ) {

			this._stepContactIndex.set( key, this._contacts.length );
			this._contacts.push( {
				bodyA,
				bodyB,
				normal: new Vector3( nx, ny, nz ),
				penetration,
				point: new Vector3( px, py, pz ),
				relativeSpeed
			} );

		} else {

			const rec = this._contacts[ existingIdx ];

			if ( relativeSpeed > rec.relativeSpeed ) {

				rec.relativeSpeed = relativeSpeed;

			}

			if ( penetration > rec.penetration ) {

				rec.penetration = penetration;
				rec.normal.set( nx, ny, nz );
				rec.point.set( px, py, pz );

			}

		}

	}

	/**
	 * Solves a single contact pair (positional separation + Coulomb impulse).
	 *
	 * @private
	 * @param {CollisionBody} a - Body A.
	 * @param {?CollisionBody} b - Body B, or `null` for floor plane.
	 * @param {number} nx - Normal X (B -> A).
	 * @param {number} ny - Normal Y (B -> A).
	 * @param {number} nz - Normal Z (B -> A).
	 * @param {number} penetration - Overlap depth.
	 * @param {number} px - Contact point X.
	 * @param {number} py - Contact point Y.
	 * @param {number} pz - Contact point Z.
	 */
	_solveContact( a, b, nx, ny, nz, penetration, px, py, pz ) {

		const aMode = a.mode;
		const bMode = b ? b.mode : COLLISION_MODES.STATIC;

		// Kinematic vs Static / Floor anti-phasing (exact full MTV projection)
		if ( aMode === COLLISION_MODES.KINEMATIC && bMode === COLLISION_MODES.STATIC ) {

			if ( ! a.preventPhasing ) return;

			const vn = a.velocity.x * nx + a.velocity.y * ny + a.velocity.z * nz;
			const closingSpeed = vn < 0 ? - vn : 0;
			this._recordContact( a, b, nx, ny, nz, penetration, px, py, pz, closingSpeed );

			a.position.x += nx * penetration;
			a.position.y += ny * penetration;
			a.position.z += nz * penetration;
			this._refreshBounds( a );
			return;

		}

		if ( bMode === COLLISION_MODES.KINEMATIC && aMode === COLLISION_MODES.STATIC ) {

			if ( ! b.preventPhasing ) return;

			const vn = - ( b.velocity.x * nx + b.velocity.y * ny + b.velocity.z * nz );
			const closingSpeed = vn < 0 ? - vn : 0;
			this._recordContact( b, a, - nx, - ny, - nz, penetration, px, py, pz, closingSpeed );

			b.position.x -= nx * penetration;
			b.position.y -= ny * penetration;
			b.position.z -= nz * penetration;
			this._refreshBounds( b );
			return;

		}

		const invMassA = a.invMass;
		const invMassB = b ? b.invMass : 0;
		const invMassSum = invMassA + invMassB;
		if ( invMassSum <= 0 ) return;

		const vbx = b ? b.velocity.x : 0;
		const vby = b ? b.velocity.y : 0;
		const vbz = b ? b.velocity.z : 0;

		const rvx = a.velocity.x - vbx;
		const rvy = a.velocity.y - vby;
		const rvz = a.velocity.z - vbz;
		const vn = rvx * nx + rvy * ny + rvz * nz;
		const closingSpeed = vn < 0 ? - vn : 0;

		this._recordContact( a, b, nx, ny, nz, penetration, px, py, pz, closingSpeed );

		// 1. Positional separation along MTV normal
		const bothDynamic = invMassA > 0 && invMassB > 0;
		const corrMag = bothDynamic
			? ( Math.max( 0, penetration - DYNAMIC_SLOP ) * DYNAMIC_BAUMGARTE / invMassSum )
			: ( penetration / invMassSum );

		if ( corrMag > 0 ) {

			if ( invMassA > 0 ) {

				const da = corrMag * invMassA;
				a.position.x += nx * da;
				a.position.y += ny * da;
				a.position.z += nz * da;
				this._refreshBounds( a );

			}

			if ( invMassB > 0 ) {

				const db = corrMag * invMassB;
				b.position.x -= nx * db;
				b.position.y -= ny * db;
				b.position.z -= nz * db;
				this._refreshBounds( b );

			}

		}

		// 2. Normal restitution impulse + Coulomb tangential friction impulse
		if ( vn >= 0 ) return;

		const eA = a.restitution;
		const eB = b ? b.restitution : this.floorRestitution;
		const eBase = Math.sqrt( Math.max( 0, eA ) * Math.max( 0, eB ) );
		const e = ( - vn < RESTITUTION_VEL_THRESHOLD ) ? 0 : Math.min( 1, eBase );

		const j = - ( 1 + e ) * vn / invMassSum;

		if ( invMassA > 0 ) {

			const ja = j * invMassA;
			a.velocity.x += nx * ja;
			a.velocity.y += ny * ja;
			a.velocity.z += nz * ja;

		}

		if ( invMassB > 0 ) {

			const jb = j * invMassB;
			b.velocity.x -= nx * jb;
			b.velocity.y -= ny * jb;
			b.velocity.z -= nz * jb;

		}

		// Coulomb friction along tangential relative velocity
		const vbx2 = b ? b.velocity.x : 0;
		const vby2 = b ? b.velocity.y : 0;
		const vbz2 = b ? b.velocity.z : 0;
		const rvx2 = a.velocity.x - vbx2;
		const rvy2 = a.velocity.y - vby2;
		const rvz2 = a.velocity.z - vbz2;
		const vn2 = rvx2 * nx + rvy2 * ny + rvz2 * nz;

		const tx = rvx2 - nx * vn2;
		const ty = rvy2 - ny * vn2;
		const tz = rvz2 - nz * vn2;
		const tLenSq = tx * tx + ty * ty + tz * tz;

		if ( tLenSq > 1e-12 ) {

			const tLen = Math.sqrt( tLenSq );
			const invTLen = 1 / tLen;
			const ux = tx * invTLen;
			const uy = ty * invTLen;
			const uz = tz * invTLen;

			const muA = a.friction;
			const muB = b ? b.friction : this.floorFriction;
			const mu = Math.sqrt( Math.max( 0, muA ) * Math.max( 0, muB ) );

			let jt = - tLen / invMassSum;
			const maxJt = mu * j;
			if ( jt < - maxJt ) jt = - maxJt;
			else if ( jt > maxJt ) jt = maxJt;

			if ( invMassA > 0 ) {

				const fa = jt * invMassA;
				a.velocity.x += ux * fa;
				a.velocity.y += uy * fa;
				a.velocity.z += uz * fa;

			}

			if ( invMassB > 0 ) {

				const fb = jt * invMassB;
				b.velocity.x -= ux * fb;
				b.velocity.y -= uy * fb;
				b.velocity.z -= uz * fb;

			}

		}

	}

	/**
	 * Updates the bounds of a body that has moved, and notices when it leaves its reach.
	 *
	 * @private
	 * @param {CollisionBody} body - The body.
	 */
	_refreshBounds( body ) {

		body._refreshWorldBounds();

		if ( ! ( body._aabbMinX >= body._reachMinX && body._aabbMaxX <= body._reachMaxX
			&& body._aabbMinY >= body._reachMinY && body._aabbMaxY <= body._reachMaxY
			&& body._aabbMinZ >= body._reachMinZ && body._aabbMaxZ <= body._reachMaxZ ) ) this._pairsStale = true;

	}

	/**
	 * Finds all pairs of bodies that can touch before one of them leaves its reach, by sorting the
	 * bodies along x. The lists have the order in which loops over all bodies would find the pairs.
	 *
	 * @private
	 */
	_findPairs() {

		const bodies = this._bodies;
		const count = bodies.length;
		const order = this._sweepOrder;
		const lists = [ this._kinematicStaticPairs, this._dynamicPairs, this._dynamicStaticPairs ];

		for ( const list of lists ) list.length = 0;

		for ( let i = 0; i < count; i ++ ) {

			const b = bodies[ i ];
			const size = Math.max( b._aabbMaxX - b._aabbMinX, b._aabbMaxY - b._aabbMinY, b._aabbMaxZ - b._aabbMinZ );
			const margin = b.mode === COLLISION_MODES.STATIC ? 0 : this._reach * ( b.velocity.length() + 3 * size );

			b._reachMinX = b._aabbMinX - margin;
			b._reachMinY = b._aabbMinY - margin;
			b._reachMinZ = b._aabbMinZ - margin;
			b._reachMaxX = b._aabbMaxX + margin;
			b._reachMaxY = b._aabbMaxY + margin;
			b._reachMaxZ = b._aabbMaxZ + margin;

		}

		if ( order.length !== count ) {

			order.length = 0;
			for ( let i = 0; i < count; i ++ ) order.push( i );

		}

		order.sort( ( i, j ) => bodies[ i ]._reachMinX - bodies[ j ]._reachMinX );

		for ( let m = 0; m < count; m ++ ) {

			const a = bodies[ order[ m ] ];
			if ( ! a.collisionEnabled ) continue;

			for ( let n = m + 1; n < count; n ++ ) {

				const b = bodies[ order[ n ] ];
				if ( b._reachMinX > a._reachMaxX ) break;
				if ( a._reachMaxY < b._reachMinY || a._reachMinY > b._reachMaxY ) continue;
				if ( a._reachMaxZ < b._reachMinZ || a._reachMinZ > b._reachMaxZ ) continue;
				if ( ! b.collisionEnabled || ! _layersCompatible( a, b ) ) continue;

				const isStaticA = a.mode === COLLISION_MODES.STATIC;
				const isStaticB = b.mode === COLLISION_MODES.STATIC;

				if ( isStaticA && isStaticB ) continue;

				if ( isStaticA || isStaticB ) {

					const mover = isStaticA ? b : a;
					const key = isStaticA ? order[ n ] * count + order[ m ] : order[ m ] * count + order[ n ];

					if ( mover.mode === COLLISION_MODES.DYNAMIC ) this._dynamicStaticPairs.push( key );
					else if ( mover.preventPhasing ) this._kinematicStaticPairs.push( key );

				} else if ( a.mode === COLLISION_MODES.DYNAMIC || b.mode === COLLISION_MODES.DYNAMIC ) {

					this._dynamicPairs.push( Math.min( order[ m ], order[ n ] ) * count + Math.max( order[ m ], order[ n ] ) );

				}

			}

		}

		for ( const list of lists ) list.sort( ( a, b ) => a - b );

		this._reach *= 2; // in case that this was not enough
		this._pairsStale = false;

	}

	/**
	 * Solves the contacts of a list of pairs, one after the other.
	 *
	 * @private
	 * @param {Array<number>} pairs - One of the lists of `_findPairs()`.
	 */
	_solvePairs( pairs ) {

		const bodies = this._bodies;
		const count = bodies.length;
		let last = - 1;
		let k = 0;

		while ( true ) {

			if ( this._pairsStale ) {

				this._findPairs();
				k = 0;
				while ( k < pairs.length && pairs[ k ] <= last ) k ++;

			}

			if ( k >= pairs.length ) return;

			last = pairs[ k ++ ];

			const i = Math.floor( last / count );
			const a = bodies[ i ];
			const b = bodies[ last - i * count ];

			if ( a._aabbMaxX < b._aabbMinX || a._aabbMinX > b._aabbMaxX ) continue;
			if ( a._aabbMaxY < b._aabbMinY || a._aabbMinY > b._aabbMaxY ) continue;
			if ( a._aabbMaxZ < b._aabbMinZ || a._aabbMinZ > b._aabbMaxZ ) continue;

			if ( _collideBodyPair( a, b ) ) {

				this._solveContact(
					a,
					b,
					_manifold.nx,
					_manifold.ny,
					_manifold.nz,
					_manifold.penetration,
					_manifold.px,
					_manifold.py,
					_manifold.pz
				);

			}

		}

	}

	/**
	 * Executes one full collision physics step of length `dt` across `this.substeps` substeps.
	 *
	 * @private
	 * @param {number} dt - Total step duration (seconds).
	 * @param {boolean} fireCallbacks - Whether to invoke `this.onCollision`.
	 * @param {boolean} readExternalObjects - Whether to poll external `Object3D` transforms for `KINEMATIC` bodies.
	 */
	_stepInternal( dt, fireCallbacks, readExternalObjects ) {

		const bodies = this._bodies;
		const count = bodies.length;
		if ( count === 0 ) return;

		this._contacts.length = 0;
		this._stepContactIndex.clear();

		const substeps = this.substeps;
		const subDt = dt / substeps;
		const invDt = 1 / dt;
		const gx = this.gravity.x;
		const gy = this.gravity.y;
		const gz = this.gravity.z;
		const hasFloor = this.floorY !== null;
		const floorY = hasFloor ? this.floorY : 0;

		// Prepare kinematic displacement deltas (supports both external animation & explicit velocity)
		for ( let i = 0; i < count; i ++ ) {

			const b = bodies[ i ];

			if ( b.mode === COLLISION_MODES.KINEMATIC ) {

				b._stepStartX = b.position.x;
				b._stepStartY = b.position.y;
				b._stepStartZ = b.position.z;

				if ( readExternalObjects ) {

					_v3.copy( b.position );
					b._readTransformFromObject();

					const movedSq = b.position.distanceToSquared( b._lastSyncedPos );

					if ( movedSq > 1e-12 ) {

						// Externally animated kinematic body: finite-difference velocity + substep sweep
						const dispX = b.position.x - b._lastSyncedPos.x;
						const dispY = b.position.y - b._lastSyncedPos.y;
						const dispZ = b.position.z - b._lastSyncedPos.z;
						b.velocity.set( dispX * invDt, dispY * invDt, dispZ * invDt );
						b._subDeltaX = dispX / substeps;
						b._subDeltaY = dispY / substeps;
						b._subDeltaZ = dispZ / substeps;
						b._useKinematicVelocity = false;
						// Rewind to start of frame so substeps sweep continuously without tunneling
						b.position.copy( b._lastSyncedPos );
						b._stepStartX = b.position.x;
						b._stepStartY = b.position.y;
						b._stepStartZ = b.position.z;

					} else if ( b._useKinematicVelocity ) {

						b._subDeltaX = b.velocity.x * subDt;
						b._subDeltaY = b.velocity.y * subDt;
						b._subDeltaZ = b.velocity.z * subDt;

					} else {

						b.velocity.set( 0, 0, 0 );
						b._subDeltaX = 0;
						b._subDeltaY = 0;
						b._subDeltaZ = 0;

					}

				} else if ( b._useKinematicVelocity ) {

					b._subDeltaX = b.velocity.x * subDt;
					b._subDeltaY = b.velocity.y * subDt;
					b._subDeltaZ = b.velocity.z * subDt;

				} else {

					b._subDeltaX = 0;
					b._subDeltaY = 0;
					b._subDeltaZ = 0;

				}

				b._refreshWorldBounds();

			}

		}

		this._reach = dt;
		this._pairsStale = true;

		// Substep loop
		for ( let s = 0; s < substeps; s ++ ) {

			// 1. Integrate DYNAMIC and advance KINEMATIC bodies
			for ( let i = 0; i < count; i ++ ) {

				const b = bodies[ i ];

				if ( b.mode === COLLISION_MODES.DYNAMIC ) {

					b.velocity.x += gx * subDt;
					b.velocity.y += gy * subDt;
					b.velocity.z += gz * subDt;

					if ( b.linearDamping > 0 ) {

						const damp = Math.exp( - b.linearDamping * subDt );
						b.velocity.x *= damp;
						b.velocity.y *= damp;
						b.velocity.z *= damp;

					}

					b.position.x += b.velocity.x * subDt;
					b.position.y += b.velocity.y * subDt;
					b.position.z += b.velocity.z * subDt;
					this._refreshBounds( b );

				} else if ( b.mode === COLLISION_MODES.KINEMATIC ) {

					b.position.x += b._subDeltaX;
					b.position.y += b._subDeltaY;
					b.position.z += b._subDeltaZ;
					this._refreshBounds( b );

				}

			}

			// 2. Iterative Gauss-Seidel contact solver
			// Pass order: (a) KINEMATIC vs STATIC, (b) DYNAMIC vs DYNAMIC/KINEMATIC,
			// (c) DYNAMIC vs STATIC, (d) floorY — prevents wall reach-through and plinth/floor sinking.
			for ( let iter = 0; iter < this.solverIterations; iter ++ ) {

				// 2a. KINEMATIC vs STATIC anti-phasing
				this._solvePairs( this._kinematicStaticPairs );

				// 2b. DYNAMIC vs DYNAMIC and DYNAMIC vs KINEMATIC
				this._solvePairs( this._dynamicPairs );

				// 2c. DYNAMIC vs STATIC (resolved after dynamic-dynamic for zero sinking on plinths/walls)
				this._solvePairs( this._dynamicStaticPairs );

				// 2d. Infinite floor plane collisions (resolved last in each iteration for zero sinking)
				if ( hasFloor ) {

					for ( let i = 0; i < count; i ++ ) {

						const b = bodies[ i ];
						if ( ! b.collisionEnabled ) continue;
						if ( b.mode === COLLISION_MODES.STATIC ) continue;
						if ( b.mode === COLLISION_MODES.KINEMATIC && ! b.preventPhasing ) continue;
						if ( b.layer === COLLISION_LAYERS.NONE || ( b.mask & COLLISION_LAYERS.ENVIRONMENT ) === 0 ) continue;
						if ( b._aabbMinY >= floorY ) continue;

						if ( _collideFloor( b, floorY ) ) {

							this._solveContact(
								b,
								null,
								_manifold.nx,
								_manifold.ny,
								_manifold.nz,
								_manifold.penetration,
								_manifold.px,
								_manifold.py,
								_manifold.pz
							);

						}

					}

				}

			}

		}

		// Record post-step kinematic anchor so next step computes clean finite-difference velocity
		for ( let i = 0; i < count; i ++ ) {

			const b = bodies[ i ];

			if ( b.mode === COLLISION_MODES.KINEMATIC ) {

				b._lastSyncedPos.copy( b.position );

				if ( ! b._useKinematicVelocity ) {

					b.velocity.set(
						( b.position.x - b._stepStartX ) * invDt,
						( b.position.y - b._stepStartY ) * invDt,
						( b.position.z - b._stepStartZ ) * invDt
					);

				}

			}

		}

		// Fire collision callbacks once per colliding pair for this step
		if ( fireCallbacks && this.onCollision !== null && this._contacts.length > 0 ) {

			const contacts = this._contacts;

			for ( let i = 0; i < contacts.length; i ++ ) {

				this.onCollision( contacts[ i ] );

			}

		}

	}

}

export {
	COLLISION_MODES,
	COLLISION_SHAPES,
	COLLISION_LAYERS,
	CollisionBody,
	SceneCollisionSystem
};
