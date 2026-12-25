/**
 * Terrain-Aware, Foot-Locked IK Character Locomotion Controller for Rusty3JS.
 *
 * Extends {@link WalkCycleGenerator} with Pixar/UE5-style uneven-ground adaptation:
 * - Samples terrain height and surface normals independently at root, left foot, and right foot
 * - Snaps stance feet cleanly onto sloped or bumpy ground with zero foot-sliding
 * - Adjusts pelvis elevation dynamically so the lower stance leg never hyper-extends
 * - Tilts feet to conform to ground slope normals and adds natural turn banking & uphill/downhill lean
 * - 100% pure-time deterministic across arbitrary random timeline seeks and MRQ sub-frames
 *
 * @module CharacterLocomotion
 */

import {
	Euler,
	MathUtils,
	Matrix4,
	Quaternion,
	Vector3
} from 'three';
import { TreeRaycaster } from '../utils/TreeRaycaster.js';

import { WalkCycleGenerator } from './WalkCycleGenerator.js';

const _RAY_DIR = /*@__PURE__*/ new Vector3( 0, - 1, 0 );
const _rayOrigin = /*@__PURE__*/ new Vector3();
const _raycaster = /*@__PURE__*/ new TreeRaycaster();
const _vFootL = /*@__PURE__*/ new Vector3();
const _vFootR = /*@__PURE__*/ new Vector3();
const _vNormalRoot = /*@__PURE__*/ new Vector3();
const _vNormalL = /*@__PURE__*/ new Vector3();
const _vNormalR = /*@__PURE__*/ new Vector3();
const _vPosPrev = /*@__PURE__*/ new Vector3();
const _vPosNext = /*@__PURE__*/ new Vector3();
const _vForward = /*@__PURE__*/ new Vector3();
const _mInv = /*@__PURE__*/ new Matrix4();
const _qExtra = /*@__PURE__*/ new Quaternion();
const _eExtra = /*@__PURE__*/ new Euler( 0, 0, 0, 'YXZ' );

function _setWorldPosition( obj, worldPos ) {

	if ( obj.parent ) {

		obj.parent.updateWorldMatrix( true, false );
		_mInv.copy( obj.parent.matrixWorld ).invert();
		obj.position.copy( worldPos ).applyMatrix4( _mInv );

	} else {

		obj.position.copy( worldPos );

	}

}

/**
 * Pure-time deterministic terrain-aware locomotion controller wrapping {@link WalkCycleGenerator}.
 */
class CharacterLocomotion {

	/**
	 * Constructs a terrain-aware foot-locked locomotion controller.
	 *
	 * @param {Object} characterRig - Character rig returned by `buildStylizedCharacter()`.
	 * @param {Object} [options={}] - Locomotion & terrain grounding options.
	 * @param {(string|Object)} [options.gait='WALK_CASUAL'] - Gait preset name or custom gait object.
	 * @param {number} [options.speed] - Linear speed in meters/second.
	 * @param {?Object} [options.path=null] - Optional Three.js `Curve` path.
	 * @param {number} [options.pathDuration=6.0] - Seconds to traverse `path`.
	 * @param {boolean} [options.loop=true] - Loop traversal cleanly.
	 * @param {?function(number, number): number} [options.heightFn=null] - Analytical ground height `( x, z ) => y`.
	 * @param {?function(number, number, Vector3): Vector3} [options.normalFn=null] - Optional ground normal `( x, z, target ) => Vector3`.
	 * @param {?Object} [options.terrain=null] - Optional `TerrainGenerator` result (`{ mesh, getHeightAt, getNormalAt }`) or Three.js `Object3D`.
	 * @param {number} [options.floorY=0] - Fallback flat floor Y when no terrain/heightFn is provided.
	 * @param {number} [options.bankStrength=0.22] - Body roll banking intensity on curved turns (radians per rad/s).
	 * @param {number} [options.maxBankRad=0.28] - Maximum cornering roll angle in radians.
	 * @param {number} [options.slopeLean=0.35] - Uphill/downhill spine lean compensation factor.
	 * @param {number} [options.footConform=0.75] - Blend factor in `[ 0, 1 ]` conforming planted foot pitch to ground slope.
	 * @param {number} [options.pelvisDropFactor=1.0] - Pelvis drop allowance when striding across elevation changes.
	 * @param {number} [options.raycastHeight=200] - Raycast origin Y when raycasting a raw terrain mesh.
	 */
	constructor( characterRig, options = {} ) {

		if ( ! characterRig || ! characterRig.root ) {

			throw new Error( 'CharacterLocomotion: characterRig from buildStylizedCharacter() is required.' );

		}

		this.isCharacterLocomotion = true;
		this.rig = characterRig;
		this.walker = new WalkCycleGenerator( characterRig, options );

		this.heightFn = typeof options.heightFn === 'function' ? options.heightFn : null;
		this.normalFn = typeof options.normalFn === 'function' ? options.normalFn : null;
		this.terrain = options.terrain || null;
		this.floorY = options.floorY !== undefined ? options.floorY : 0;
		this.bankStrength = options.bankStrength !== undefined ? options.bankStrength : 0.22;
		this.maxBankRad = options.maxBankRad !== undefined ? options.maxBankRad : 0.28;
		this.slopeLean = options.slopeLean !== undefined ? options.slopeLean : 0.35;
		this.footConform = options.footConform !== undefined ? MathUtils.clamp( options.footConform, 0, 1 ) : 0.75;
		this.pelvisDropFactor = options.pelvisDropFactor !== undefined ? options.pelvisDropFactor : 1.0;
		this.raycastHeight = options.raycastHeight !== undefined ? options.raycastHeight : 200;

		this._footHeight = characterRig.footHeight !== undefined ? characterRig.footHeight : 0.09;

	}

	/**
	 * Updates the active locomotion gait preset.
	 *
	 * @param {(string|Object)} gait - Gait preset key or custom gait config.
	 * @return {CharacterLocomotion} This controller for chaining.
	 */
	setGait( gait ) {

		this.walker.setGait( gait );
		return this;

	}

	/**
	 * Sets or replaces the world-space spline path.
	 *
	 * @param {?Object} curve - Three.js `Curve` or `null`.
	 * @param {Object} [options] - Optional path overrides (`pathDuration`, `loop`, `lookAhead`).
	 * @return {CharacterLocomotion} This controller for chaining.
	 */
	setPath( curve, options ) {

		this.walker.setPath( curve, options );
		return this;

	}

	/**
	 * Samples ground elevation and unit surface normal at world `( x, z )`.
	 *
	 * @param {number} x - World X.
	 * @param {number} z - World Z.
	 * @param {Vector3} [normalOut] - Optional normal destination vector.
	 * @return {number} Ground Y elevation.
	 */
	sampleGround( x, z, normalOut = null ) {

		let y = this.floorY;

		if ( normalOut ) normalOut.set( 0, 1, 0 );

		if ( this.heightFn !== null ) {

			y = this.heightFn( x, z );

			if ( normalOut ) {

				if ( this.normalFn !== null ) {

					this.normalFn( x, z, normalOut );
					normalOut.normalize();

				} else {

					const eps = 0.12;
					const hx0 = this.heightFn( x - eps, z );
					const hx1 = this.heightFn( x + eps, z );
					const hz0 = this.heightFn( x, z - eps );
					const hz1 = this.heightFn( x, z + eps );
					normalOut.set( ( hx0 - hx1 ) / ( 2 * eps ), 1, ( hz0 - hz1 ) / ( 2 * eps ) ).normalize();

				}

			}

		} else if ( this.terrain && typeof this.terrain.getHeightAt === 'function' ) {

			y = this.terrain.getHeightAt( x, z );

			if ( normalOut ) {

				if ( typeof this.terrain.getNormalAt === 'function' ) {

					const n = this.terrain.getNormalAt( x, z );
					if ( n && n.isVector3 ) normalOut.copy( n ).normalize();

				} else {

					const eps = 0.12;
					const hx0 = this.terrain.getHeightAt( x - eps, z );
					const hx1 = this.terrain.getHeightAt( x + eps, z );
					const hz0 = this.terrain.getHeightAt( x, z - eps );
					const hz1 = this.terrain.getHeightAt( x, z + eps );
					normalOut.set( ( hx0 - hx1 ) / ( 2 * eps ), 1, ( hz0 - hz1 ) / ( 2 * eps ) ).normalize();

				}

			}

		} else if ( this.terrain ) {

			const mesh = this.terrain.mesh || this.terrain;

			if ( mesh && mesh.isObject3D ) {

				mesh.updateMatrixWorld( true );
				_rayOrigin.set( x, this.raycastHeight, z );
				_raycaster.set( _rayOrigin, _RAY_DIR );
				const hits = _raycaster.intersectObject( mesh, true );

				if ( hits.length > 0 ) {

					y = hits[ 0 ].point.y;

					if ( normalOut && hits[ 0 ].face ) {

						normalOut.copy( hits[ 0 ].face.normal ).transformDirection( hits[ 0 ].object.matrixWorld ).normalize();
						if ( normalOut.y < 0 ) normalOut.negate();

					}

				}

			}

		}

		return y;

	}

	_computePathYawRate( timeSeconds ) {

		const path = this.walker.path;
		if ( ! path || this.walker._pathLength <= 1e-4 || this.walker.inPlace ) return 0;

		const dur = Math.max( 1e-4, this.walker.pathDuration );
		const dt = 0.08;

		const sampleYaw = ( ts ) => {

			let u;

			if ( this.walker.loop ) {

				u = ( ( ( ts / dur ) % 1 ) + 1 ) % 1;

			} else {

				u = MathUtils.clamp( ts / dur, 0, 1 );

			}

			const du = MathUtils.clamp( 0.015, 0.002, 0.1 );
			const u0 = this.walker.loop ? ( ( u - du + 1 ) % 1 ) : Math.max( 0, u - du );
			const u1 = this.walker.loop ? ( ( u + du ) % 1 ) : Math.min( 1, u + du );
			path.getPointAt( u0, _vPosPrev );
			path.getPointAt( u1, _vPosNext );
			return Math.atan2( _vPosNext.x - _vPosPrev.x, _vPosNext.z - _vPosPrev.z );

		};

		const yawA = sampleYaw( timeSeconds - dt );
		const yawB = sampleYaw( timeSeconds + dt );
		let diff = yawB - yawA;
		while ( diff > Math.PI ) diff -= Math.PI * 2;
		while ( diff < - Math.PI ) diff += Math.PI * 2;
		return diff / ( 2 * dt );

	}

	/**
	 * Purely evaluates terrain-adapted, foot-locked character locomotion strictly at `timeSeconds`.
	 *
	 * @param {number} timeSeconds - Timeline time in seconds.
	 * @return {{
	 *   position: Vector3,
	 *   rootGroundY: number,
	 *   leftGroundY: number,
	 *   rightGroundY: number,
	 *   leftFootY: number,
	 *   rightFootY: number,
	 *   bankAngleRad: number,
	 *   slopePitchRad: number
	 * }} Evaluated grounding and dynamic lean telemetry.
	 */
	evaluate( timeSeconds ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const rig = this.rig;
		const root = rig.root;
		const bones = rig.bones;
		const targets = rig.targets;

		// 1. Evaluate pure-time flat WalkCycleGenerator baseline
		this.walker.evaluate( t );

		// 2. Ground root onto actual terrain elevation at root XZ
		const rootX = root.position.x;
		const rootZ = root.position.z;
		const rootGroundY = this.sampleGround( rootX, rootZ, _vNormalRoot );
		root.position.y = rootGroundY;
		root.updateWorldMatrix( true, true );

		// 3. Measure left & right foot target world positions and snap each foot independently to terrain
		let leftGroundY = rootGroundY;
		let rightGroundY = rootGroundY;
		let leftFootY = rootGroundY + this._footHeight;
		let rightFootY = rootGroundY + this._footHeight;

		const footTargetL = targets && targets.footL ? targets.footL : null;
		const footTargetR = targets && targets.footR ? targets.footR : null;

		let deltaL = 0;
		let deltaR = 0;

		if ( footTargetL ) {

			footTargetL.getWorldPosition( _vFootL );
			const liftAboveFlat = Math.max( 0, ( _vFootL.y - rootGroundY ) - this._footHeight );
			leftGroundY = this.sampleGround( _vFootL.x, _vFootL.z, _vNormalL );
			leftFootY = leftGroundY + this._footHeight + liftAboveFlat;
			deltaL = leftGroundY - rootGroundY;
			_vFootL.y = leftFootY;
			_setWorldPosition( footTargetL, _vFootL );

		}

		if ( footTargetR ) {

			footTargetR.getWorldPosition( _vFootR );
			const liftAboveFlat = Math.max( 0, ( _vFootR.y - rootGroundY ) - this._footHeight );
			rightGroundY = this.sampleGround( _vFootR.x, _vFootR.z, _vNormalR );
			rightFootY = rightGroundY + this._footHeight + liftAboveFlat;
			deltaR = rightGroundY - rootGroundY;
			_vFootR.y = rightFootY;
			_setWorldPosition( footTargetR, _vFootR );

		}

		// 4. Lower pelvis when either foot steps onto lower ground so legs stay comfortably bent & grounded
		const lowestFootDelta = Math.min( 0, deltaL, deltaR );

		if ( bones && bones.hips && lowestFootDelta < - 1e-4 ) {

			bones.hips.position.y += lowestFootDelta * this.pelvisDropFactor;

		}

		// 5. Compute cornering bank roll & uphill/downhill slope pitch lean
		const yawRate = this._computePathYawRate( t );
		const bankAngleRad = MathUtils.clamp( - yawRate * this.bankStrength, - this.maxBankRad, this.maxBankRad );

		_vForward.set( 0, 0, 1 ).applyQuaternion( root.quaternion );
		const slopeForwardDot = _vForward.x * _vNormalRoot.x + _vForward.z * _vNormalRoot.z;
		// Uphill => normal leans back against forward => slopeForwardDot < 0 => lean forward (+X pitch)
		const slopePitchRad = MathUtils.clamp( - slopeForwardDot * this.slopeLean, - 0.35, 0.35 );

		if ( bones && bones.spine && ( Math.abs( bankAngleRad ) > 1e-5 || Math.abs( slopePitchRad ) > 1e-5 ) ) {

			_eExtra.set( slopePitchRad * 0.55, 0, bankAngleRad * 0.65, 'YXZ' );
			_qExtra.setFromEuler( _eExtra );
			bones.spine.quaternion.multiply( _qExtra );

		}

		if ( bones && bones.chest && ( Math.abs( bankAngleRad ) > 1e-5 || Math.abs( slopePitchRad ) > 1e-5 ) ) {

			_eExtra.set( slopePitchRad * 0.45, 0, bankAngleRad * 0.35, 'YXZ' );
			_qExtra.setFromEuler( _eExtra );
			bones.chest.quaternion.multiply( _qExtra );

		}

		// 6. Re-solve 4-limb IK with terrain-snapped foot targets & updated hips
		if ( typeof rig.updateIK === 'function' ) {

			rig.updateIK();

		}

		// 7. Conform planted feet slightly to terrain slope normal
		if ( this.footConform > 0 && bones ) {

			if ( bones.footL && Math.abs( _vNormalL.y ) < 0.9995 ) {

				const pitchL = - ( _vForward.x * _vNormalL.x + _vForward.z * _vNormalL.z ) * this.footConform;
				_eExtra.set( MathUtils.clamp( pitchL, - 0.45, 0.45 ), 0, 0, 'YXZ' );
				_qExtra.setFromEuler( _eExtra );
				bones.footL.quaternion.multiply( _qExtra );

			}

			if ( bones.footR && Math.abs( _vNormalR.y ) < 0.9995 ) {

				const pitchR = - ( _vForward.x * _vNormalR.x + _vForward.z * _vNormalR.z ) * this.footConform;
				_eExtra.set( MathUtils.clamp( pitchR, - 0.45, 0.45 ), 0, 0, 'YXZ' );
				_qExtra.setFromEuler( _eExtra );
				bones.footR.quaternion.multiply( _qExtra );

			}

			root.updateMatrixWorld( true );

		}

		return {
			position: root.position.clone(),
			rootGroundY,
			leftGroundY,
			rightGroundY,
			leftFootY,
			rightFootY,
			bankAngleRad,
			slopePitchRad
		};

	}

}

export { CharacterLocomotion };
export default CharacterLocomotion;
