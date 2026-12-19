/**
 * Modular kitbashing placement toolkit and proxy/hero asset swap manager.
 *
 * Provides:
 * - Named socket discovery (`socket_*` child `Object3D`s) and programmatic `registerSockets`
 * - `snapSocketToSocket` computing exact world position and quaternion with `flipForward` & `yawOffset`
 * - `snapToSurface` using `Box3` bottom pivot with optional normal alignment, offset, and yaw
 * - `snapToGrid` & `snapAngle` for modular grid and angular quantization
 * - `ProxyHeroManager` swapping proxy <-> hero meshes while preserving transforms, visibility,
 *   shadow flags, and hierarchy placement
 *
 * @module KitPlacement
 */

import {
	Box3,
	Euler,
	Matrix4,
	Quaternion,
	Vector3
} from 'three';

const _up = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _v1 = /*@__PURE__*/ new Vector3();
const _v2 = /*@__PURE__*/ new Vector3();
const _v3 = /*@__PURE__*/ new Vector3();
const _tSockWorldPos = /*@__PURE__*/ new Vector3();
const _pPieceWorld = /*@__PURE__*/ new Vector3();
const _pieceWorldScale = /*@__PURE__*/ new Vector3();
const _scaledOffset = /*@__PURE__*/ new Vector3();
const _hitPoint = /*@__PURE__*/ new Vector3();
const _hitNormal = /*@__PURE__*/ new Vector3();
const _worldPos = /*@__PURE__*/ new Vector3();
const _currWorldPos = /*@__PURE__*/ new Vector3();

const _q1 = /*@__PURE__*/ new Quaternion();
const _tWorldQuat = /*@__PURE__*/ new Quaternion();
const _tSockWorldQuat = /*@__PURE__*/ new Quaternion();
const _qDesired = /*@__PURE__*/ new Quaternion();
const _qYaw = /*@__PURE__*/ new Quaternion();
const _qInvPSock = /*@__PURE__*/ new Quaternion();
const _qPieceWorld = /*@__PURE__*/ new Quaternion();
const _qParent = /*@__PURE__*/ new Quaternion();
const _qAlign = /*@__PURE__*/ new Quaternion();

const _euler = /*@__PURE__*/ new Euler();
const _m1 = /*@__PURE__*/ new Matrix4();
const _invRoot = /*@__PURE__*/ new Matrix4();
const _invParent = /*@__PURE__*/ new Matrix4();
const _relMatrix = /*@__PURE__*/ new Matrix4();
const _box3 = /*@__PURE__*/ new Box3();
const _meshBox = /*@__PURE__*/ new Box3();

const SOCKET_PREFIX = 'socket_';

function _readVec3( input, target, fallbackX = 0, fallbackY = 0, fallbackZ = 0 ) {

	if ( ! input ) return target.set( fallbackX, fallbackY, fallbackZ );
	if ( input.isVector3 ) return target.copy( input );
	if ( Array.isArray( input ) ) return target.set( input[ 0 ] || 0, input[ 1 ] || 0, input[ 2 ] || 0 );
	return target.set( input.x || 0, input.y || 0, input.z || 0 );

}

function _specToQuaternion( spec, target ) {

	if ( spec.quaternion ) {

		const q = spec.quaternion;

		if ( q.isQuaternion ) return target.copy( q ).normalize();
		if ( Array.isArray( q ) ) return target.set( q[ 0 ] || 0, q[ 1 ] || 0, q[ 2 ] || 0, q[ 3 ] !== undefined ? q[ 3 ] : 1 ).normalize();
		return target.set( q.x || 0, q.y || 0, q.z || 0, q.w !== undefined ? q.w : 1 ).normalize();

	}

	if ( spec.rotation ) {

		const r = spec.rotation;

		if ( r.isEuler ) {

			return target.setFromEuler( r );

		}

		if ( Array.isArray( r ) ) {

			_euler.set( r[ 0 ] || 0, r[ 1 ] || 0, r[ 2 ] || 0, r[ 3 ] || 'XYZ' );
			return target.setFromEuler( _euler );

		}

		_euler.set( r.x || 0, r.y || 0, r.z || 0, r.order || 'XYZ' );
		return target.setFromEuler( _euler );

	}

	if ( spec.forward ) {

		// Build right-handed orthonormal frame with local +Z along forward and +Y toward up
		_readVec3( spec.forward, _v3, 0, 0, 1 ).normalize();
		_readVec3( spec.up, _v2, 0, 1, 0 ).normalize();

		if ( Math.abs( _v3.dot( _v2 ) ) > 0.9999 ) {

			_v2.set( 1, 0, 0 );

		}

		_v1.crossVectors( _v2, _v3 ).normalize();
		_v2.crossVectors( _v3, _v1 ).normalize();
		_m1.makeBasis( _v1, _v2, _v3 );
		return target.setFromRotationMatrix( _m1 );

	}

	return target.identity();

}

function _setWorldQuaternion( object, worldQuat ) {

	if ( object.parent ) {

		object.parent.updateMatrixWorld( true );
		object.parent.getWorldQuaternion( _qParent );
		object.quaternion.copy( _qParent ).invert().multiply( worldQuat ).normalize();

	} else {

		object.quaternion.copy( worldQuat );

	}

}

function _setWorldPosition( object, worldPos ) {

	if ( object.parent ) {

		object.parent.updateMatrixWorld( true );
		_invParent.copy( object.parent.matrixWorld ).invert();
		object.position.copy( worldPos ).applyMatrix4( _invParent );

	} else {

		object.position.copy( worldPos );

	}

}

function _computeLocalBox3( object, target ) {

	target.makeEmpty();
	object.updateMatrixWorld( true );

	const det = object.matrixWorld.determinant();
	if ( Math.abs( det ) < 1e-12 ) return target;

	_invRoot.copy( object.matrixWorld ).invert();

	object.traverse( ( child ) => {

		if ( ! child.isMesh || ! child.geometry ) return;

		if ( child.geometry.boundingBox === null ) {

			child.geometry.computeBoundingBox();

		}

		if ( ! child.geometry.boundingBox || child.geometry.boundingBox.isEmpty() ) return;

		_relMatrix.multiplyMatrices( _invRoot, child.matrixWorld );
		_meshBox.copy( child.geometry.boundingBox ).applyMatrix4( _relMatrix );
		target.union( _meshBox );

	} );

	return target;

}

/**
 * Registers named modular placement sockets on an `Object3D` (stored in `object.userData.sockets`).
 * Each entry can be an `Object3D` or a `{ position, rotation?, quaternion?, forward?, up? }` descriptor.
 *
 * @param {Object3D} object - Target kit piece.
 * @param {Object<string, Object|Object3D>} sockets - Map of socket name to socket transform descriptor.
 * @return {Object3D} The same `object` for chaining.
 */
function registerSockets( object, sockets ) {

	if ( ! object || ! sockets ) return object;

	if ( ! object.userData.sockets || typeof object.userData.sockets !== 'object' ) {

		object.userData.sockets = {};

	}

	for ( const name of Object.keys( sockets ) ) {

		const spec = sockets[ name ];
		if ( ! spec ) continue;

		if ( spec.isObject3D ) {

			object.userData.sockets[ name ] = {
				position: [ spec.position.x, spec.position.y, spec.position.z ],
				quaternion: [ spec.quaternion.x, spec.quaternion.y, spec.quaternion.z, spec.quaternion.w ]
			};

		} else {

			_readVec3( spec.position, _v1 );
			_specToQuaternion( spec, _q1 );

			object.userData.sockets[ name ] = {
				position: [ _v1.x, _v1.y, _v1.z ],
				quaternion: [ _q1.x, _q1.y, _q1.z, _q1.w ]
			};

		}

	}

	return object;

}

/**
 * Discovers all sockets on `object`, combining descendant `socket_*` `Object3D`s and any
 * sockets registered via `registerSockets`.
 *
 * @param {Object3D} object - Kit piece to inspect.
 * @return {Object<string, { name: string, position: Vector3, quaternion: Quaternion, object: Object3D|null }>} Map of socket name to local socket frame.
 */
function getSockets( object ) {

	const result = {};
	if ( ! object ) return result;

	object.updateMatrixWorld( true );

	const det = object.matrixWorld.determinant();
	const hasValidInv = Math.abs( det ) >= 1e-12;
	if ( hasValidInv ) _invRoot.copy( object.matrixWorld ).invert();

	// 1. Registered sockets in userData
	const registered = object.userData && object.userData.sockets;

	if ( registered && typeof registered === 'object' ) {

		for ( const name of Object.keys( registered ) ) {

			const spec = registered[ name ];
			if ( ! spec ) continue;

			const pos = _readVec3( spec.position, new Vector3() );
			const quat = _specToQuaternion( spec, new Quaternion() );
			result[ name ] = { name, position: pos, quaternion: quat, object: null };

		}

	}

	// 2. Named child `socket_*` Object3Ds (override registered sockets of same name)
	object.traverse( ( child ) => {

		if ( child === object ) return;
		if ( ! child.name || ! child.name.startsWith( SOCKET_PREFIX ) ) return;

		const pos = new Vector3();
		const quat = new Quaternion();

		if ( hasValidInv ) {

			_relMatrix.multiplyMatrices( _invRoot, child.matrixWorld );
			_relMatrix.decompose( pos, quat, _v1 );

		} else {

			pos.copy( child.position );
			quat.copy( child.quaternion );

		}

		result[ child.name ] = { name: child.name, position: pos, quaternion: quat, object: child };

	} );

	return result;

}

/**
 * Looks up a single socket on `object` by exact name, with or without the `'socket_'` prefix.
 *
 * @param {Object3D} object - Kit piece to inspect.
 * @param {string} socketName - Socket name (e.g. `'socket_north'` or `'north'`).
 * @return {{ name: string, position: Vector3, quaternion: Quaternion, object: Object3D|null }|null} Socket frame or `null`.
 */
function getSocket( object, socketName ) {

	if ( ! object || ! socketName ) return null;

	const sockets = getSockets( object );

	if ( sockets[ socketName ] ) return sockets[ socketName ];

	if ( ! socketName.startsWith( SOCKET_PREFIX ) && sockets[ SOCKET_PREFIX + socketName ] ) {

		return sockets[ SOCKET_PREFIX + socketName ];

	}

	if ( socketName.startsWith( SOCKET_PREFIX ) ) {

		const stripped = socketName.slice( SOCKET_PREFIX.length );
		if ( sockets[ stripped ] ) return sockets[ stripped ];

	}

	return null;

}

/**
 * Snaps `piece` so its named socket (`pieceSocketName`) aligns exactly with `target`'s named
 * socket (`targetSocketName`) in world space, respecting parent transforms and scales.
 *
 * @param {Object3D} piece - Kit piece to move and rotate.
 * @param {string} pieceSocketName - Socket name on `piece`.
 * @param {Object3D} target - Reference target piece.
 * @param {string} targetSocketName - Socket name on `target`.
 * @param {Object} [options={}] - Alignment options.
 * @param {boolean} [options.flipForward=false] - Rotate 180 degrees around the target socket's local Y axis (for outward-facing mating sockets).
 * @param {number} [options.yawOffset=0] - Additional yaw rotation in radians around the target socket's local Y axis.
 * @return {{ position: Vector3, quaternion: Quaternion }} Computed exact world position and quaternion of `piece`.
 */
function snapSocketToSocket( piece, pieceSocketName, target, targetSocketName, options = {} ) {

	if ( ! piece || ! target ) {

		throw new Error( 'KitPlacement.snapSocketToSocket: both piece and target Object3Ds are required.' );

	}

	target.updateMatrixWorld( true );
	piece.updateMatrixWorld( true );

	const pieceSocket = getSocket( piece, pieceSocketName );

	if ( ! pieceSocket ) {

		throw new Error( `KitPlacement.snapSocketToSocket: socket "${ pieceSocketName }" not found on piece "${ piece.name || '(unnamed)' }".` );

	}

	const targetSocket = getSocket( target, targetSocketName );

	if ( ! targetSocket ) {

		throw new Error( `KitPlacement.snapSocketToSocket: socket "${ targetSocketName }" not found on target "${ target.name || '(unnamed)' }".` );

	}

	// Target socket world transform
	if ( targetSocket.object ) {

		targetSocket.object.getWorldPosition( _tSockWorldPos );
		targetSocket.object.getWorldQuaternion( _tSockWorldQuat );

	} else {

		_tSockWorldPos.copy( targetSocket.position ).applyMatrix4( target.matrixWorld );
		target.getWorldQuaternion( _tWorldQuat );
		_tSockWorldQuat.copy( _tWorldQuat ).multiply( targetSocket.quaternion ).normalize();

	}

	// Desired world orientation of piece's socket
	_qDesired.copy( _tSockWorldQuat );

	const totalYaw = ( options.flipForward ? Math.PI : 0 ) + ( options.yawOffset || 0 );

	if ( totalYaw !== 0 ) {

		_qYaw.setFromAxisAngle( _up, totalYaw );
		_qDesired.multiply( _qYaw ).normalize();

	}

	// Solve Q_piece_world * Q_piece_socket_local = Q_desired  =>  Q_piece_world = Q_desired * inv(Q_piece_socket_local)
	_qInvPSock.copy( pieceSocket.quaternion ).invert();
	_qPieceWorld.copy( _qDesired ).multiply( _qInvPSock ).normalize();

	// Solve P_piece_world + Q_piece_world * (S_piece_world * p_piece_socket_local) = P_target_socket_world
	piece.getWorldScale( _pieceWorldScale );
	_scaledOffset.copy( pieceSocket.position ).multiply( _pieceWorldScale ).applyQuaternion( _qPieceWorld );
	_pPieceWorld.copy( _tSockWorldPos ).sub( _scaledOffset );

	// Apply in local space respecting piece.parent
	_setWorldQuaternion( piece, _qPieceWorld );
	_setWorldPosition( piece, _pPieceWorld );
	piece.updateMatrixWorld( true );

	return {
		position: _pPieceWorld.clone(),
		quaternion: _qPieceWorld.clone()
	};

}

/**
 * Places `object` flush against a surface at `hitPoint` using its `Box3` bottom pivot, with
 * optional surface normal alignment, normal offset, and yaw rotation.
 *
 * @param {Object3D} object - Object to snap onto the surface.
 * @param {Vector3|Array<number>|Object} hitPoint - World-space contact point on the surface.
 * @param {Vector3|Array<number>|Object} [hitNormal] - World-space surface normal (defaults to `(0, 1, 0)`).
 * @param {Object} [options={}] - Surface placement options.
 * @param {boolean} [options.alignNormal=false] - Align object local `+Y` to `hitNormal`.
 * @param {number} [options.offset=0] - Extra lift (or sink if negative) along `hitNormal`.
 * @param {number} [options.yaw] - Optional yaw rotation in radians around local `+Y` (or world `+Y` when `alignNormal` is false).
 * @return {{ position: Vector3, quaternion: Quaternion }} Resulting world position and quaternion of `object`.
 */
function snapToSurface( object, hitPoint, hitNormal, options = {} ) {

	if ( ! object ) {

		throw new Error( 'KitPlacement.snapToSurface: object is required.' );

	}

	_readVec3( hitPoint, _hitPoint, 0, 0, 0 );
	_readVec3( hitNormal, _hitNormal, 0, 1, 0 );

	if ( _hitNormal.lengthSq() > 1e-12 ) {

		_hitNormal.normalize();

	} else {

		_hitNormal.copy( _up );

	}

	const alignNormal = Boolean( options.alignNormal );
	const offset = options.offset !== undefined ? options.offset : 0;

	if ( alignNormal ) {

		_qAlign.setFromUnitVectors( _up, _hitNormal );

		if ( options.yaw ) {

			_qYaw.setFromAxisAngle( _up, options.yaw );
			_qAlign.multiply( _qYaw ).normalize();

		}

		_setWorldQuaternion( object, _qAlign );

	} else if ( options.yaw !== undefined ) {

		_qYaw.setFromAxisAngle( _up, options.yaw );
		_setWorldQuaternion( object, _qYaw );

	}

	object.updateMatrixWorld( true );

	if ( alignNormal ) {

		_computeLocalBox3( object, _box3 );
		object.getWorldScale( _pieceWorldScale );
		const bottomLift = _box3.isEmpty() ? 0 : - _box3.min.y * _pieceWorldScale.y;
		_worldPos.copy( _hitPoint ).addScaledVector( _hitNormal, bottomLift + offset );

	} else {

		_box3.setFromObject( object );
		object.getWorldPosition( _currWorldPos );
		const bottomLift = _box3.isEmpty() ? 0 : ( _currWorldPos.y - _box3.min.y );
		_worldPos.copy( _hitPoint );
		_worldPos.y += bottomLift;

		if ( offset !== 0 ) {

			_worldPos.addScaledVector( _hitNormal, offset );

		}

	}

	_setWorldPosition( object, _worldPos );
	object.updateMatrixWorld( true );

	return {
		position: _worldPos.clone(),
		quaternion: object.getWorldQuaternion( new Quaternion() )
	};

}

function _snapScalar( value, step ) {

	if ( ! step || step <= 0 ) return value;
	const snapped = Math.round( value / step ) * step;
	return snapped === 0 ? 0 : snapped;

}

/**
 * Quantizes an angle in radians to the nearest multiple of `angleSnapRad`.
 *
 * @param {number} angleRad - Input angle in radians.
 * @param {number} angleSnapRad - Angular increment in radians (values `<= 0` leave angle unchanged).
 * @return {number} Snapped angle in radians.
 */
function snapAngle( angleRad, angleSnapRad ) {

	return _snapScalar( angleRad, angleSnapRad );

}

/**
 * Snaps a `Vector3`, `Object3D`, coordinate array, or `{ position, rotation/yaw }` object to
 * a spatial grid (`gridSize`) and optional angular snap increment (`angleSnapRad`).
 *
 * @param {Vector3|Object3D|Array<number>|Object} position - Target vector, `Object3D`, array, or transform record.
 * @param {number|Vector3|Array<number>|Object} [gridSize=1] - Grid increment (scalar or per-axis `[gx, gy, gz]` / `{ x, y, z }`).
 * @param {number} [angleSnapRad=0] - Optional angular snap increment in radians for `Object3D.rotation`, `rotation`, or `yaw`.
 * @param {Euler|Object} [rotation] - Optional separate `Euler` to snap alongside a `Vector3`.
 * @return {Vector3|Object3D|Array<number>|Object} Snapped result.
 */
function snapToGrid( position, gridSize = 1, angleSnapRad = 0, rotation ) {

	let gx = 0;
	let gy = 0;
	let gz = 0;

	if ( typeof gridSize === 'number' ) {

		gx = gy = gz = gridSize;

	} else if ( Array.isArray( gridSize ) ) {

		gx = gridSize[ 0 ] || 0;
		gy = gridSize[ 1 ] || 0;
		gz = gridSize[ 2 ] || 0;

	} else if ( gridSize && typeof gridSize === 'object' ) {

		gx = gridSize.x || 0;
		gy = gridSize.y || 0;
		gz = gridSize.z || 0;

	}

	if ( ! position ) return position;

	if ( position.isObject3D ) {

		position.position.set(
			_snapScalar( position.position.x, gx ),
			_snapScalar( position.position.y, gy ),
			_snapScalar( position.position.z, gz )
		);

		if ( angleSnapRad > 0 ) {

			position.rotation.set(
				_snapScalar( position.rotation.x, angleSnapRad ),
				_snapScalar( position.rotation.y, angleSnapRad ),
				_snapScalar( position.rotation.z, angleSnapRad ),
				position.rotation.order
			);

		}

		return position;

	}

	if ( position.isVector3 ) {

		position.set(
			_snapScalar( position.x, gx ),
			_snapScalar( position.y, gy ),
			_snapScalar( position.z, gz )
		);

		if ( rotation && angleSnapRad > 0 ) {

			if ( rotation.isEuler ) {

				rotation.set(
					_snapScalar( rotation.x, angleSnapRad ),
					_snapScalar( rotation.y, angleSnapRad ),
					_snapScalar( rotation.z, angleSnapRad ),
					rotation.order
				);

			} else if ( typeof rotation === 'object' ) {

				if ( typeof rotation.x === 'number' ) rotation.x = _snapScalar( rotation.x, angleSnapRad );
				if ( typeof rotation.y === 'number' ) rotation.y = _snapScalar( rotation.y, angleSnapRad );
				if ( typeof rotation.z === 'number' ) rotation.z = _snapScalar( rotation.z, angleSnapRad );

			}

		}

		return position;

	}

	if ( Array.isArray( position ) ) {

		return [
			_snapScalar( position[ 0 ] || 0, gx ),
			_snapScalar( position[ 1 ] || 0, gy ),
			_snapScalar( position[ 2 ] || 0, gz )
		];

	}

	if ( typeof position === 'object' ) {

		if ( position.position ) {

			position.position = snapToGrid( position.position, gridSize, 0 );

			if ( angleSnapRad > 0 ) {

				if ( position.rotation && position.rotation.isEuler ) {

					position.rotation.set(
						_snapScalar( position.rotation.x, angleSnapRad ),
						_snapScalar( position.rotation.y, angleSnapRad ),
						_snapScalar( position.rotation.z, angleSnapRad ),
						position.rotation.order
					);

				} else if ( typeof position.yaw === 'number' ) {

					position.yaw = _snapScalar( position.yaw, angleSnapRad );

				} else if ( typeof position.angle === 'number' ) {

					position.angle = _snapScalar( position.angle, angleSnapRad );

				}

			}

			return position;

		}

		if ( typeof position.x === 'number' ) position.x = _snapScalar( position.x, gx );
		if ( typeof position.y === 'number' ) position.y = _snapScalar( position.y, gy );
		if ( typeof position.z === 'number' ) position.z = _snapScalar( position.z, gz );
		if ( angleSnapRad > 0 && typeof position.yaw === 'number' ) position.yaw = _snapScalar( position.yaw, angleSnapRad );

	}

	return position;

}

function _applyShadowFlags( object, castShadow, receiveShadow, propagate ) {

	object.castShadow = castShadow;
	object.receiveShadow = receiveShadow;

	if ( propagate ) {

		object.traverse( ( child ) => {

			if ( child.isMesh ) {

				child.castShadow = castShadow;
				child.receiveShadow = receiveShadow;

			}

		} );

	}

}

function _swapObjects( outgoing, incoming, options ) {

	incoming.position.copy( outgoing.position );
	incoming.quaternion.copy( outgoing.quaternion );
	incoming.scale.copy( outgoing.scale );
	incoming.visible = outgoing.visible;
	incoming.renderOrder = outgoing.renderOrder;
	incoming.layers.mask = outgoing.layers.mask;

	const propagateShadows = options.propagateShadows !== false;
	_applyShadowFlags( incoming, outgoing.castShadow, outgoing.receiveShadow, propagateShadows );

	if ( options.preserveName !== false && outgoing.name ) {

		incoming.name = outgoing.name;

	}

	const parent = outgoing.parent;

	if ( parent ) {

		const index = parent.children.indexOf( outgoing );
		parent.remove( outgoing );
		parent.add( incoming );

		if ( index >= 0 && index < parent.children.length - 1 ) {

			const currentIdx = parent.children.indexOf( incoming );

			if ( currentIdx !== - 1 ) {

				parent.children.splice( currentIdx, 1 );
				parent.children.splice( index, 0, incoming );

			}

		}

	}

	incoming.updateMatrixWorld( true );

}

/**
 * Manages non-destructive swapping between lightweight proxy meshes and high-detail hero assets
 * while preserving transforms, visibility, shadow flags, and parent hierarchy placement.
 */
class ProxyHeroManager {

	/**
	 * Constructs a new `ProxyHeroManager`.
	 */
	constructor() {

		/**
		 * Registered proxy/hero entries keyed by identifier.
		 *
		 * @private
		 * @type {Map<string, Object>}
		 */
		this._entries = new Map();

	}

	/**
	 * Number of registered proxy/hero pairs.
	 *
	 * @return {number} Registered entry count.
	 */
	get size() {

		return this._entries.size;

	}

	/**
	 * Registers a proxy/hero pair under `id`.
	 *
	 * @param {string} id - Unique identifier for this asset pair.
	 * @param {Object3D} proxy - Lightweight proxy mesh or group (initially active unless `options.mode === 'hero'`).
	 * @param {Object3D|Function} heroOrLoader - Hero `Object3D` or factory/async loader function returning the hero `Object3D`.
	 * @param {Object} [options={}] - Swap options (`propagateShadows=true`, `preserveName=true`, `mode='proxy'`).
	 * @return {ProxyHeroManager} This manager for chaining.
	 */
	register( id, proxy, heroOrLoader, options = {} ) {

		if ( ! id || ! proxy ) {

			throw new Error( 'ProxyHeroManager.register: id and proxy Object3D are required.' );

		}

		const isLoader = typeof heroOrLoader === 'function';
		const entry = {
			id: String( id ),
			proxy,
			hero: isLoader ? null : heroOrLoader,
			heroLoader: isLoader ? heroOrLoader : null,
			mode: options.mode === 'hero' ? 'hero' : 'proxy',
			options: {
				propagateShadows: options.propagateShadows !== false,
				preserveName: options.preserveName !== false
			}
		};

		this._entries.set( entry.id, entry );

		if ( entry.mode === 'hero' && entry.hero && proxy.parent && ! entry.hero.parent ) {

			_swapObjects( proxy, entry.hero, entry.options );

		}

		return this;

	}

	/**
	 * Unregisters an asset pair by `id`.
	 *
	 * @param {string} id - Registered pair identifier.
	 * @return {boolean} `true` if the entry existed and was removed.
	 */
	unregister( id ) {

		return this._entries.delete( String( id ) );

	}

	/**
	 * Returns all registered pair identifiers.
	 *
	 * @return {Array<string>} Array of ids.
	 */
	getIds() {

		return Array.from( this._entries.keys() );

	}

	/**
	 * Returns the current mode (`'proxy'` or `'hero'`) for `id`, or `null` if unregistered.
	 *
	 * @param {string} id - Pair identifier.
	 * @return {'proxy'|'hero'|null} Current active mode.
	 */
	getMode( id ) {

		const entry = this._entries.get( String( id ) );
		return entry ? entry.mode : null;

	}

	/**
	 * Returns the currently active `Object3D` (`proxy` or `hero`) for `id`, or `null`.
	 *
	 * @param {string} id - Pair identifier.
	 * @return {Object3D|null} Active `Object3D`.
	 */
	getActive( id ) {

		const entry = this._entries.get( String( id ) );
		if ( ! entry ) return null;
		return entry.mode === 'hero' ? entry.hero : entry.proxy;

	}

	/**
	 * Returns the registered entry metadata for `id`.
	 *
	 * @param {string} id - Pair identifier.
	 * @return {{ id: string, proxy: Object3D, hero: Object3D|null, mode: string }|null} Entry descriptor or `null`.
	 */
	getEntry( id ) {

		const entry = this._entries.get( String( id ) );
		if ( ! entry ) return null;

		return {
			id: entry.id,
			proxy: entry.proxy,
			hero: entry.hero,
			mode: entry.mode
		};

	}

	/**
	 * Synchronously switches `id` to `'proxy'` or `'hero'` mode, swapping the mesh in the
	 * scene graph while preserving transforms, visibility, and shadow flags.
	 *
	 * @param {string} id - Pair identifier.
	 * @param {'proxy'|'hero'} mode - Target mode.
	 * @return {Object3D} The newly active `Object3D`.
	 */
	setMode( id, mode ) {

		const entry = this._entries.get( String( id ) );

		if ( ! entry ) {

			throw new Error( `ProxyHeroManager.setMode: unknown id "${ id }".` );

		}

		if ( mode !== 'proxy' && mode !== 'hero' ) {

			throw new Error( `ProxyHeroManager.setMode: invalid mode "${ mode }" (expected "proxy" or "hero").` );

		}

		if ( entry.mode === mode ) {

			return mode === 'hero' ? entry.hero : entry.proxy;

		}

		if ( mode === 'hero' ) {

			if ( ! entry.hero && entry.heroLoader ) {

				const loaded = entry.heroLoader( entry.proxy, entry.id );

				if ( loaded && typeof loaded.then === 'function' ) {

					throw new Error( `ProxyHeroManager.setMode: hero loader for "${ id }" returned a Promise; use setModeAsync() instead.` );

				}

				entry.hero = loaded;

			}

			if ( ! entry.hero ) {

				throw new Error( `ProxyHeroManager.setMode: no hero Object3D available for "${ id }".` );

			}

			_swapObjects( entry.proxy, entry.hero, entry.options );
			entry.mode = 'hero';
			return entry.hero;

		}

		_swapObjects( entry.hero, entry.proxy, entry.options );
		entry.mode = 'proxy';
		return entry.proxy;

	}

	/**
	 * Asynchronously switches `id` to `'proxy'` or `'hero'` mode (supports async hero loaders).
	 *
	 * @param {string} id - Pair identifier.
	 * @param {'proxy'|'hero'} mode - Target mode.
	 * @return {Promise<Object3D>} Promise resolving to the active `Object3D`.
	 */
	async setModeAsync( id, mode ) {

		const entry = this._entries.get( String( id ) );

		if ( ! entry ) {

			throw new Error( `ProxyHeroManager.setModeAsync: unknown id "${ id }".` );

		}

		if ( mode === 'hero' && ! entry.hero && entry.heroLoader ) {

			entry.hero = await entry.heroLoader( entry.proxy, entry.id );

		}

		return this.setMode( id, mode );

	}

	/**
	 * Switches `id` to hero mode.
	 *
	 * @param {string} id - Pair identifier.
	 * @return {Object3D} Active hero `Object3D`.
	 */
	useHero( id ) {

		return this.setMode( id, 'hero' );

	}

	/**
	 * Switches `id` to proxy mode.
	 *
	 * @param {string} id - Pair identifier.
	 * @return {Object3D} Active proxy `Object3D`.
	 */
	useProxy( id ) {

		return this.setMode( id, 'proxy' );

	}

	/**
	 * Toggles `id` between `'proxy'` and `'hero'` mode.
	 *
	 * @param {string} id - Pair identifier.
	 * @return {Object3D} Newly active `Object3D`.
	 */
	toggle( id ) {

		const current = this.getMode( id );
		return this.setMode( id, current === 'hero' ? 'proxy' : 'hero' );

	}

	/**
	 * Switches every registered entry to `'proxy'` or `'hero'` mode synchronously.
	 *
	 * @param {'proxy'|'hero'} mode - Target mode.
	 * @return {Array<Object3D>} Active `Object3D`s in registration order.
	 */
	setAllMode( mode ) {

		const out = [];

		for ( const id of this._entries.keys() ) {

			out.push( this.setMode( id, mode ) );

		}

		return out;

	}

	/**
	 * Switches every registered entry to `'proxy'` or `'hero'` mode asynchronously.
	 *
	 * @param {'proxy'|'hero'} mode - Target mode.
	 * @return {Promise<Array<Object3D>>} Promise resolving to active `Object3D`s.
	 */
	async setAllModeAsync( mode ) {

		const out = [];

		for ( const id of this._entries.keys() ) {

			out.push( await this.setModeAsync( id, mode ) );

		}

		return out;

	}

	/**
	 * Switches all registered pairs to hero mode.
	 *
	 * @return {Array<Object3D>} Active hero `Object3D`s.
	 */
	useAllHero() {

		return this.setAllMode( 'hero' );

	}

	/**
	 * Switches all registered pairs to proxy mode.
	 *
	 * @return {Array<Object3D>} Active proxy `Object3D`s.
	 */
	useAllProxy() {

		return this.setAllMode( 'proxy' );

	}

}

export {
	registerSockets,
	getSockets,
	getSocket,
	snapSocketToSocket,
	snapToSurface,
	snapToGrid,
	snapAngle,
	ProxyHeroManager
};
