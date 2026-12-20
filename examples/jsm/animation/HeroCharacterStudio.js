/**
 * Studio-Grade Sculpted Organic Hero Character & Layered 3D Wardrobe Builder.
 *
 * Crafts appealing Pixar, Anime, and cinematic-stylized organic 3D characters
 * with zero external assets:
 * - Vertex-sculpted organic heads (smooth cranium, cheekbones, orbital eye sockets,
 *   tapered jawline & soft chin, sculpted ears, arched 3D brows, curved upper/lower
 *   eyelids with crisp lash arcs, recessed expressive eyes, and articulated mouths).
 * - Smooth lofted/Lathe organic torsos, sloped shoulders, tapered anatomical limbs,
 *   sculpted 5-digit hands, and multi-part grounded footwear (`y = 0` sole invariant).
 * - 6 complete layered 3D wardrobe sets mapped cleanly onto articulated character bones.
 * - 6 wearable 3D accessories (`GLASSES_ROUND`, `CYBER_VISOR`, `HEADPHONES`,
 *   `SCARF_KNIT`, `BACKPACK`, `HALO_CROWN`).
 * - Seamless integration with 3-layer {@link StylizedHairRig}, WebGPU
 *   `HeroCharacterShaders` (`hairMaterial`, `eyePair`, `eyeMaterial`),
 *   `CharacterLocomotion`, `ExpressiveGazeRig`, and `attachCharacterCloth`.
 * - 100% WebGL + WebGPU safe (imports strictly from `'three'` and `'./StylizedHairBuilder.js'`).
 *
 * @module HeroCharacterStudio
 */

import {
	Bone,
	BoxGeometry,
	CatmullRomCurve3,
	Color,
	ConeGeometry,
	CylinderGeometry,
	DoubleSide,
	Euler,
	Group,
	LatheGeometry,
	MathUtils,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	Object3D,
	Quaternion,
	SphereGeometry,
	TorusGeometry,
	TubeGeometry,
	Vector2,
	Vector3
} from 'three';

import { HAIR_STYLES, StylizedHairRig } from './StylizedHairBuilder.js';

const TWO_PI = Math.PI * 2;

// Module-scoped scratch objects for zero-allocation evaluation, sculpting, and analytical 2-bone IK
const _vA = /*@__PURE__*/ new Vector3();
const _vB = /*@__PURE__*/ new Vector3();
const _vC = /*@__PURE__*/ new Vector3();
const _vT = /*@__PURE__*/ new Vector3();
const _vPole = /*@__PURE__*/ new Vector3();
const _vDirAT = /*@__PURE__*/ new Vector3();
const _vBendDir = /*@__PURE__*/ new Vector3();
const _vBNew = /*@__PURE__*/ new Vector3();
const _vDirCur = /*@__PURE__*/ new Vector3();
const _vDirNew = /*@__PURE__*/ new Vector3();
const _vAxis = /*@__PURE__*/ new Vector3();
const _vTmpPos = /*@__PURE__*/ new Vector3();
const _vTmpScale = /*@__PURE__*/ new Vector3();
const _vSculpt = /*@__PURE__*/ new Vector3();
const _vEyeTargetWorld = /*@__PURE__*/ new Vector3();
const _vEyeTargetLocal = /*@__PURE__*/ new Vector3();
const _vEyeDir = /*@__PURE__*/ new Vector3();

const _qWorld = /*@__PURE__*/ new Quaternion();
const _qParentWorld = /*@__PURE__*/ new Quaternion();
const _qParentInv = /*@__PURE__*/ new Quaternion();
const _qDelta = /*@__PURE__*/ new Quaternion();
const _qLocalNew = /*@__PURE__*/ new Quaternion();
const _qFootWorld = /*@__PURE__*/ new Quaternion();
const _qFootPitch = /*@__PURE__*/ new Quaternion();
const _qShinWorld = /*@__PURE__*/ new Quaternion();
const _qShinInv = /*@__PURE__*/ new Quaternion();

const _eScratch = /*@__PURE__*/ new Euler( 0, 0, 0, 'YXZ' );
const _mInv = /*@__PURE__*/ new Matrix4();

/**
 * Recursively freezes a plain object or array.
 *
 * @private
 * @param {any} obj - Target object.
 * @return {any} Deeply frozen object.
 */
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
 * Deterministic cubic Hermite smoothstep in `[ 0, 1 ]`.
 *
 * @private
 * @param {number} edge0 - Lower threshold.
 * @param {number} edge1 - Upper threshold.
 * @param {number} x - Input value.
 * @return {number} Smoothly interpolated scalar in `[ 0, 1 ]`.
 */
function _smoothstep( edge0, edge1, x ) {

	const t = MathUtils.clamp( ( x - edge0 ) / ( edge1 - edge0 ), 0, 1 );
	return t * t * ( 3 - 2 * t );

}

/**
 * Deterministic unit hash in `[ 0, 1 )` for seeded micro-blink & micro-variation timings.
 *
 * @private
 * @param {number} n - Integer index.
 * @param {number} seed - Numeric seed.
 * @return {number} Uniform deterministic scalar in `[ 0, 1 )`.
 */
function _hashUnit( n, seed ) {

	let h = ( Math.imul( n | 0, 374761393 ) ^ Math.imul( seed | 0, 668265263 ) ) >>> 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 ) >>> 0;
	return ( ( h ^ ( h >>> 16 ) ) >>> 0 ) / 4294967296;

}

/**
 * Resolves a color hex, CSS string, `[ r, g, b ]` tuple, or `Color` into a new `Color`.
 *
 * @private
 * @param {any} value - Color input.
 * @param {number} fallbackHex - Fallback sRGB hex integer.
 * @return {Color} Resolved `Color`.
 */
function _resolveColor( value, fallbackHex ) {

	const c = new Color();

	if ( value === undefined || value === null ) {

		c.setHex( fallbackHex );

	} else if ( value.isColor ) {

		c.copy( value );

	} else if ( Array.isArray( value ) && value.length >= 3 ) {

		c.setRGB(
			Number.isFinite( value[ 0 ] ) ? value[ 0 ] : 0.5,
			Number.isFinite( value[ 1 ] ) ? value[ 1 ] : 0.5,
			Number.isFinite( value[ 2 ] ) ? value[ 2 ] : 0.5
		);

	} else {

		c.set( value );

	}

	return c;

}

/**
 * Creates or retrieves a named material slot, registering newly created materials for disposal.
 *
 * @private
 * @param {string} slot - Slot key in `customMaterials`.
 * @param {Object} customMaterials - Optional caller-supplied material overrides.
 * @param {Object} params - `MeshStandardMaterial` parameters.
 * @param {Array<Material>} ownedMaterials - Disposal registry.
 * @return {Material} Resolved material.
 */
function _resolveMaterial( slot, customMaterials, params, ownedMaterials ) {

	if ( customMaterials && customMaterials[ slot ] ) {

		return customMaterials[ slot ];

	}

	const mat = new MeshStandardMaterial( params );
	mat.name = `HeroMat_${ slot }`;
	ownedMaterials.push( mat );
	return mat;

}

/**
 * Instantiates a mesh and registers its geometry for automatic disposal.
 *
 * @private
 * @param {BufferGeometry} geometry - Mesh geometry.
 * @param {Material} material - Mesh material.
 * @param {string} name - Mesh name.
 * @param {boolean} castShadow - Shadow cast flag.
 * @param {boolean} receiveShadow - Shadow receive flag.
 * @param {Array<BufferGeometry>} ownedGeometries - Disposal registry.
 * @return {Mesh} Constructed mesh.
 */
function _createMesh( geometry, material, name, castShadow, receiveShadow, ownedGeometries ) {

	ownedGeometries.push( geometry );
	const mesh = new Mesh( geometry, material );
	mesh.name = name;
	mesh.castShadow = castShadow;
	mesh.receiveShadow = receiveShadow;
	return mesh;

}

/**
 * Reads a world position from an `Object3D` or `Vector3` into `out`.
 *
 * @private
 * @param {(Object3D|Vector3)} source - World position source.
 * @param {Vector3} out - Output vector.
 * @return {Vector3} Populated output vector.
 */
function _readWorldPos( source, out ) {

	if ( source && source.isObject3D ) {

		source.updateWorldMatrix( true, false );
		return out.setFromMatrixPosition( source.matrixWorld );

	}

	return out.copy( source );

}

/**
 * Extracts world quaternion without per-frame allocations.
 *
 * @private
 * @param {Object3D} obj - Source object.
 * @param {Quaternion} out - Output quaternion.
 * @return {Quaternion} World quaternion.
 */
function _getWorldQuat( obj, out ) {

	obj.matrixWorld.decompose( _vTmpPos, out, _vTmpScale );
	return out;

}

/**
 * Safe quaternion rotation from unit vector `from` to `to` with anti-parallel fallback.
 *
 * @private
 * @param {Vector3} from - Unit start direction.
 * @param {Vector3} to - Unit target direction.
 * @param {Vector3} fallbackAxis - Axis hint when `from === -to`.
 * @param {Quaternion} out - Output quaternion.
 * @return {Quaternion} Populated rotation quaternion.
 */
function _quatFromUnitsSafe( from, to, fallbackAxis, out ) {

	const d = from.dot( to );

	if ( d > 0.999999 ) return out.identity();

	if ( d < - 0.999999 ) {

		if ( fallbackAxis && fallbackAxis.lengthSq() > 1e-8 ) {

			_vAxis.copy( fallbackAxis ).addScaledVector( from, - fallbackAxis.dot( from ) );

			if ( _vAxis.lengthSq() > 1e-8 ) {

				_vAxis.normalize();
				return out.setFromAxisAngle( _vAxis, Math.PI );

			}

		}

		if ( Math.abs( from.z ) < 0.9 ) _vAxis.set( 0, 0, 1 );
		else _vAxis.set( 1, 0, 0 );
		_vAxis.cross( from ).normalize();
		return out.setFromAxisAngle( _vAxis, Math.PI );

	}

	return out.setFromUnitVectors( from, to );

}

/**
 * Rotates a bone cleanly so the segment `bone -> child` aligns with world-space `desiredDir`.
 *
 * @private
 * @param {Object3D} bone - Parent joint.
 * @param {Object3D} child - Child joint.
 * @param {Vector3} desiredDir - Unit world target direction.
 * @param {Vector3} fallbackAxis - Anti-parallel fallback axis.
 */
function _aimBoneWorldDir( bone, child, desiredDir, fallbackAxis ) {

	_vA.setFromMatrixPosition( bone.matrixWorld );
	_vB.setFromMatrixPosition( child.matrixWorld );
	_vDirCur.subVectors( _vB, _vA );
	if ( _vDirCur.lengthSq() < 1e-12 ) return;
	_vDirCur.normalize();

	_quatFromUnitsSafe( _vDirCur, desiredDir, fallbackAxis, _qDelta );
	_getWorldQuat( bone, _qWorld );
	_qWorld.premultiply( _qDelta );

	if ( bone.parent ) {

		_getWorldQuat( bone.parent, _qParentWorld );
		_qParentInv.copy( _qParentWorld ).invert();
		_qLocalNew.copy( _qParentInv ).multiply( _qWorld ).normalize();

	} else {

		_qLocalNew.copy( _qWorld ).normalize();

	}

	bone.quaternion.copy( _qLocalNew );
	bone.updateMatrixWorld( true );

}

/**
 * Self-contained analytical 2-bone Inverse Kinematics solver (exact law of cosines)
 * with pole-vector plane control and soft-limit reach clamping.
 * Zero external imports — keeps `HeroCharacterStudio.js` strictly dependent on `'three'`.
 *
 * @private
 * @param {Object3D} rootBone - Hip or shoulder bone.
 * @param {Object3D} midBone - Knee or elbow bone.
 * @param {Object3D} endBone - Foot or hand bone.
 * @param {(Object3D|Vector3)} targetObj - Desired world end position.
 * @param {(Object3D|Vector3|null)} poleObj - Optional pole vector object controlling bend plane.
 * @param {number} [softLimit=0.998] - Max extension fraction preventing knee/elbow pop.
 */
function _solveTwoBoneIK( rootBone, midBone, endBone, targetObj, poleObj, softLimit = 0.998 ) {

	rootBone.updateWorldMatrix( true, true );
	_vA.setFromMatrixPosition( rootBone.matrixWorld );
	_vB.setFromMatrixPosition( midBone.matrixWorld );
	_vC.setFromMatrixPosition( endBone.matrixWorld );

	const len1 = _vA.distanceTo( _vB );
	const len2 = _vB.distanceTo( _vC );
	if ( len1 < 1e-5 || len2 < 1e-5 ) return;

	_readWorldPos( targetObj, _vT );
	_vDirAT.subVectors( _vT, _vA );
	let dist = _vDirAT.length();

	if ( dist < 1e-5 ) {

		_vDirAT.set( 0, - 1, 0 );
		dist = 1e-5;

	} else {

		_vDirAT.multiplyScalar( 1 / dist );

	}

	const maxReach = ( len1 + len2 ) * MathUtils.clamp( softLimit, 0.5, 0.9995 );
	const minReach = Math.abs( len1 - len2 ) + 1e-4;
	const clampedDist = MathUtils.clamp( dist, minReach, maxReach );

	// Determine bend plane direction from pole target (projected orthogonal to root->target axis)
	if ( poleObj ) {

		_readWorldPos( poleObj, _vPole );
		_vBendDir.subVectors( _vPole, _vA );
		_vBendDir.addScaledVector( _vDirAT, - _vBendDir.dot( _vDirAT ) );

	} else {

		_vBendDir.subVectors( _vB, _vA );
		_vBendDir.addScaledVector( _vDirAT, - _vBendDir.dot( _vDirAT ) );

	}

	if ( _vBendDir.lengthSq() < 1e-8 ) {

		if ( Math.abs( _vDirAT.z ) < 0.9 ) _vBendDir.set( 0, 0, 1 );
		else _vBendDir.set( 1, 0, 0 );
		_vBendDir.addScaledVector( _vDirAT, - _vBendDir.dot( _vDirAT ) );

	}

	_vBendDir.normalize();

	// Exact law of cosines for shoulder/hip angle alpha
	const cosAlpha = MathUtils.clamp(
		( len1 * len1 + clampedDist * clampedDist - len2 * len2 ) / ( 2 * len1 * clampedDist ),
		- 1,
		1
	);
	const sinAlpha = Math.sqrt( Math.max( 0, 1 - cosAlpha * cosAlpha ) );

	// Desired mid-joint world position & upper bone direction
	_vDirNew.copy( _vDirAT ).multiplyScalar( cosAlpha ).addScaledVector( _vBendDir, sinAlpha ).normalize();
	_aimBoneWorldDir( rootBone, midBone, _vDirNew, _vBendDir );

	// Desired lower bone direction from updated mid-joint to clamped target
	_vBNew.setFromMatrixPosition( midBone.matrixWorld );
	_vT.copy( _vA ).addScaledVector( _vDirAT, clampedDist );
	_vDirNew.subVectors( _vT, _vBNew );

	if ( _vDirNew.lengthSq() > 1e-10 ) {

		_vDirNew.normalize();
		_aimBoneWorldDir( midBone, endBone, _vDirNew, _vBendDir );

	}

}

/**
 * Levels a foot bone in root space with optional pitch and toe-out yaw.
 *
 * @private
 * @param {Bone} footBone - Foot bone.
 * @param {Quaternion} rootQuat - Character root world quaternion.
 * @param {number} [pitchRad=0] - Foot pitch in radians.
 * @param {number} [yawRad=0] - Natural toe-out yaw in radians.
 */
function _orientFootLevel( footBone, rootQuat, pitchRad = 0, yawRad = 0 ) {

	if ( ! footBone || ! footBone.parent ) return;

	_eScratch.set( pitchRad, yawRad, 0, 'YXZ' );
	_qFootPitch.setFromEuler( _eScratch );
	_qFootWorld.copy( rootQuat ).multiply( _qFootPitch );

	footBone.parent.updateWorldMatrix( true, false );
	_getWorldQuat( footBone.parent, _qShinWorld );
	_qShinInv.copy( _qShinWorld ).invert();
	footBone.quaternion.copy( _qShinInv ).multiply( _qFootWorld ).normalize();

}

// =============================================================================
// EXPORTED FROZEN CATALOGS
// =============================================================================

/**
 * Deeply frozen catalog of 4 studio-calibrated organic hero character archetypes
 * spanning anime, Pixar, chibi, and cinematic film proportions.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const CHARACTER_ARCHETYPES = /*@__PURE__*/ _deepFreeze( {

	ANIME_HERO: {
		id: 'ANIME_HERO',
		label: 'Anime Hero',
		defaultHeight: 1.72,
		headCount: 7.25,
		defaultHairStyle: HAIR_STYLES.ANIME_SPIKY,
		defaultOutfit: 'ANIME_JACKET',
		proportions: {
			footHeight: 0.048,
			shinLength: 0.242,
			thighLength: 0.252,
			pelvisToSpine: 0.044,
			spineLength: 0.098,
			chestLength: 0.132,
			neckLength: 0.046,
			hipHalfWidth: 0.062,
			clavicleX: 0.044,
			shoulderHalfWidth: 0.126,
			upperArmLength: 0.166,
			forearmLength: 0.156,
			chestRadiusX: 0.108,
			chestRadiusZ: 0.076,
			waistRadiusX: 0.078,
			waistRadiusZ: 0.060,
			pelvisRadiusX: 0.092,
			pelvisRadiusZ: 0.072,
			headWidthRatio: 0.84,
			headDepthRatio: 0.90,
			limbThickness: 0.94
		},
		face: {
			jawTaper: 0.72,
			chinPoint: 0.62,
			cheekFullness: 0.34,
			browRidge: 0.032,
			browY: 0.25,
			socketDepth: 0.115,
			eyeUx: 0.36,
			eyeUy: 0.02,
			eyeRadiusRatio: 0.215,
			eyeSocketRx: 0.28,
			eyeSocketRy: 0.24,
			noseScale: 0.80,
			mouthWidthRatio: 0.30,
			mouthY: - 0.39,
			earScale: 0.92,
			blushIntensity: 0.26
		},
		colors: {
			skin: 0xf6d3ba,
			lip: 0xd98a7c,
			blush: 0xf0a092,
			hair: 0x1b2033,
			hairSecondary: 0x2e3656,
			iris: 0x3b9eff,
			irisInner: 0x8be2ff,
			lash: 0x141520,
			brow: 0x1c2135
		}
	},

	PIXAR_ADVENTURER: {
		id: 'PIXAR_ADVENTURER',
		label: 'Pixar Adventurer',
		defaultHeight: 1.78,
		headCount: 6.33,
		defaultHairStyle: HAIR_STYLES.PIXAR_SWEPT_BOB,
		defaultOutfit: 'ADVENTURER_TUNIC',
		proportions: {
			footHeight: 0.052,
			shinLength: 0.228,
			thighLength: 0.236,
			pelvisToSpine: 0.046,
			spineLength: 0.102,
			chestLength: 0.136,
			neckLength: 0.042,
			hipHalfWidth: 0.068,
			clavicleX: 0.048,
			shoulderHalfWidth: 0.140,
			upperArmLength: 0.168,
			forearmLength: 0.158,
			chestRadiusX: 0.122,
			chestRadiusZ: 0.086,
			waistRadiusX: 0.086,
			waistRadiusZ: 0.068,
			pelvisRadiusX: 0.098,
			pelvisRadiusZ: 0.078,
			headWidthRatio: 0.89,
			headDepthRatio: 0.93,
			limbThickness: 1.06
		},
		face: {
			jawTaper: 0.50,
			chinPoint: 0.42,
			cheekFullness: 0.72,
			browRidge: 0.048,
			browY: 0.27,
			socketDepth: 0.130,
			eyeUx: 0.35,
			eyeUy: 0.04,
			eyeRadiusRatio: 0.210,
			eyeSocketRx: 0.28,
			eyeSocketRy: 0.23,
			noseScale: 1.08,
			mouthWidthRatio: 0.36,
			mouthY: - 0.37,
			earScale: 1.06,
			blushIntensity: 0.30
		},
		colors: {
			skin: 0xf1c2a0,
			lip: 0xcf7c6c,
			blush: 0xe8937e,
			hair: 0x543120,
			hairSecondary: 0x76472f,
			iris: 0xd98a2b,
			irisInner: 0xffd270,
			lash: 0x201512,
			brow: 0x47281a
		}
	},

	CHIBI_STYLIZED: {
		id: 'CHIBI_STYLIZED',
		label: 'Chibi Stylized',
		defaultHeight: 1.25,
		headCount: 3.51,
		defaultHairStyle: HAIR_STYLES.HERO_PONYTAIL,
		defaultOutfit: 'STREETWEAR_HOODIE',
		proportions: {
			footHeight: 0.068,
			shinLength: 0.160,
			thighLength: 0.168,
			pelvisToSpine: 0.046,
			spineLength: 0.106,
			chestLength: 0.134,
			neckLength: 0.033,
			hipHalfWidth: 0.078,
			clavicleX: 0.046,
			shoulderHalfWidth: 0.134,
			upperArmLength: 0.132,
			forearmLength: 0.122,
			chestRadiusX: 0.114,
			chestRadiusZ: 0.092,
			waistRadiusX: 0.104,
			waistRadiusZ: 0.088,
			pelvisRadiusX: 0.112,
			pelvisRadiusZ: 0.094,
			headWidthRatio: 0.98,
			headDepthRatio: 0.96,
			limbThickness: 1.22
		},
		face: {
			jawTaper: 0.36,
			chinPoint: 0.26,
			cheekFullness: 0.95,
			browRidge: 0.024,
			browY: 0.26,
			socketDepth: 0.105,
			eyeUx: 0.38,
			eyeUy: - 0.02,
			eyeRadiusRatio: 0.245,
			eyeSocketRx: 0.31,
			eyeSocketRy: 0.26,
			noseScale: 0.68,
			mouthWidthRatio: 0.28,
			mouthY: - 0.41,
			earScale: 0.96,
			blushIntensity: 0.42
		},
		colors: {
			skin: 0xffdfc5,
			lip: 0xe38c84,
			blush: 0xf79ba2,
			hair: 0x8e2736,
			hairSecondary: 0xb64252,
			iris: 0x2ec48a,
			irisInner: 0x98f7cf,
			lash: 0x1d141c,
			brow: 0x6c202c
		}
	},

	STUDIO_PROTAGONIST: {
		id: 'STUDIO_PROTAGONIST',
		label: 'Studio Protagonist',
		defaultHeight: 1.80,
		headCount: 7.52,
		defaultHairStyle: HAIR_STYLES.SIDE_PART_SHORT,
		defaultOutfit: 'STUDIO_CASUAL',
		proportions: {
			footHeight: 0.048,
			shinLength: 0.240,
			thighLength: 0.252,
			pelvisToSpine: 0.046,
			spineLength: 0.104,
			chestLength: 0.134,
			neckLength: 0.043,
			hipHalfWidth: 0.064,
			clavicleX: 0.048,
			shoulderHalfWidth: 0.136,
			upperArmLength: 0.168,
			forearmLength: 0.158,
			chestRadiusX: 0.116,
			chestRadiusZ: 0.082,
			waistRadiusX: 0.084,
			waistRadiusZ: 0.065,
			pelvisRadiusX: 0.095,
			pelvisRadiusZ: 0.075,
			headWidthRatio: 0.83,
			headDepthRatio: 0.91,
			limbThickness: 0.98
		},
		face: {
			jawTaper: 0.58,
			chinPoint: 0.52,
			cheekFullness: 0.44,
			browRidge: 0.044,
			browY: 0.26,
			socketDepth: 0.125,
			eyeUx: 0.34,
			eyeUy: 0.04,
			eyeRadiusRatio: 0.185,
			eyeSocketRx: 0.26,
			eyeSocketRy: 0.21,
			noseScale: 0.96,
			mouthWidthRatio: 0.34,
			mouthY: - 0.38,
			earScale: 0.98,
			blushIntensity: 0.20
		},
		colors: {
			skin: 0xe9ba98,
			lip: 0xc97b6d,
			blush: 0xdf9280,
			hair: 0x35251d,
			hairSecondary: 0x52392d,
			iris: 0x457d5d,
			irisInner: 0x9bd69a,
			lash: 0x1a1514,
			brow: 0x30211a
		}
	}

} );

/**
 * Deeply frozen catalog of 6 layered 3D wardrobe presets with curated color palettes.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const OUTFIT_PRESETS = /*@__PURE__*/ _deepFreeze( {

	STREETWEAR_HOODIE: {
		id: 'STREETWEAR_HOODIE',
		label: 'Streetwear Hoodie',
		footwearStyle: 'sneaker',
		palette: {
			primary: 0x345995,
			secondary: 0x262c3a,
			inner: 0xf4f5f7,
			accent: 0xff784f,
			trim: 0xe6e8ee,
			metal: 0xcfd6e0,
			shoe: 0x232936,
			sole: 0xf5f6fa
		}
	},

	ANIME_JACKET: {
		id: 'ANIME_JACKET',
		label: 'Anime Tech Bomber',
		footwearStyle: 'laceBoot',
		palette: {
			primary: 0xb8293d,
			secondary: 0x1f2430,
			inner: 0xf2f4f8,
			accent: 0xf4a836,
			trim: 0x2c3244,
			metal: 0xd6dce6,
			shoe: 0x1c1e26,
			sole: 0x111218
		}
	},

	ADVENTURER_TUNIC: {
		id: 'ADVENTURER_TUNIC',
		label: 'Adventurer Tunic',
		footwearStyle: 'cuffedBoot',
		palette: {
			primary: 0x2c5e4f,
			secondary: 0x3d3129,
			inner: 0xefe3ce,
			accent: 0x7c4a28,
			trim: 0x9c6838,
			metal: 0xd9ad52,
			shoe: 0x5c361e,
			sole: 0x2a1a10
		}
	},

	CYBER_TECHWEAR: {
		id: 'CYBER_TECHWEAR',
		label: 'Cyber Techwear',
		footwearStyle: 'techBoot',
		palette: {
			primary: 0x1c202c,
			secondary: 0x141720,
			inner: 0x272d3d,
			accent: 0x24e6ff,
			trim: 0xf5b83d,
			metal: 0x7d8ca3,
			shoe: 0x181c26,
			sole: 0x2d3546
		}
	},

	STUDIO_CASUAL: {
		id: 'STUDIO_CASUAL',
		label: 'Studio Casual',
		footwearStyle: 'loafer',
		palette: {
			primary: 0x4a5568,
			secondary: 0x8f775c,
			inner: 0xf4f0e8,
			accent: 0x7a482c,
			trim: 0x374151,
			metal: 0xc9b48a,
			shoe: 0x4f3020,
			sole: 0x261810
		}
	},

	SCHOOL_UNIFORM: {
		id: 'SCHOOL_UNIFORM',
		label: 'School Uniform',
		footwearStyle: 'oxford',
		palette: {
			primary: 0x1d2d4a,
			secondary: 0x2c3648,
			inner: 0xf8f9fc,
			accent: 0xb82436,
			trim: 0xdcb45c,
			metal: 0xe3c26d,
			shoe: 0x1f1918,
			sole: 0x120f0e
		}
	}

} );

/**
 * Deeply frozen catalog of 6 wearable 3D character accessories.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const ACCESSORY_PRESETS = /*@__PURE__*/ _deepFreeze( {

	GLASSES_ROUND: {
		id: 'GLASSES_ROUND',
		label: 'Round Studio Glasses',
		mount: 'head',
		palette: {
			frame: 0x2c2e38,
			lens: 0xdaf2ff,
			accent: 0xcbb074
		}
	},

	CYBER_VISOR: {
		id: 'CYBER_VISOR',
		label: 'Cyber Holo Visor',
		mount: 'head',
		palette: {
			frame: 0x1c212e,
			lens: 0x28e8ff,
			accent: 0xf5b83d
		}
	},

	HEADPHONES: {
		id: 'HEADPHONES',
		label: 'Studio Over-Ear Headphones',
		mount: 'head',
		palette: {
			frame: 0x222633,
			cushion: 0x353b4a,
			accent: 0xff6b4a
		}
	},

	SCARF_KNIT: {
		id: 'SCARF_KNIT',
		label: 'Cozy Knit Scarf',
		mount: 'chest',
		palette: {
			primary: 0xc43b46,
			accent: 0xf2dcc4
		}
	},

	BACKPACK: {
		id: 'BACKPACK',
		label: 'Studio Explorer Backpack',
		mount: 'chest',
		palette: {
			primary: 0x3b5848,
			secondary: 0x6e472b,
			accent: 0xd9a84e
		}
	},

	HALO_CROWN: {
		id: 'HALO_CROWN',
		label: 'Radiant Halo Crown',
		mount: 'head',
		palette: {
			primary: 0xffd564,
			accent: 0xfff5cc
		}
	}

} );

/**
 * Facial expression targets supporting neutral, happy, surprised, determined, talking,
 * plus compatibility aliases (`focused`, `serious`).
 *
 * @private
 */
const _FACE_EXPRESSIONS = /*@__PURE__*/ _deepFreeze( {
	neutral: {
		browY: 0.0,
		browTilt: 0.0,
		browArch: 0.0,
		lidClose: 0.0,
		mouthOpen: 0.0,
		mouthWidth: 1.0,
		mouthCurve: 0.12,
		cheekLift: 0.0
	},
	happy: {
		browY: 0.048,
		browTilt: 0.12,
		browArch: 0.04,
		lidClose: 0.18,
		mouthOpen: 0.24,
		mouthWidth: 1.28,
		mouthCurve: 0.95,
		cheekLift: 0.85
	},
	surprised: {
		browY: 0.105,
		browTilt: 0.08,
		browArch: 0.08,
		lidClose: - 0.16,
		mouthOpen: 0.82,
		mouthWidth: 0.72,
		mouthCurve: - 0.15,
		cheekLift: 0.15
	},
	determined: {
		browY: - 0.048,
		browTilt: - 0.28,
		browArch: - 0.02,
		lidClose: 0.24,
		mouthOpen: 0.05,
		mouthWidth: 0.96,
		mouthCurve: - 0.22,
		cheekLift: 0.10
	},
	talking: {
		browY: 0.026,
		browTilt: 0.05,
		browArch: 0.02,
		lidClose: 0.04,
		mouthOpen: 0.48,
		mouthWidth: 1.04,
		mouthCurve: 0.35,
		cheekLift: 0.25
	},
	focused: {
		browY: - 0.042,
		browTilt: - 0.22,
		browArch: - 0.02,
		lidClose: 0.20,
		mouthOpen: 0.02,
		mouthWidth: 0.94,
		mouthCurve: - 0.10,
		cheekLift: 0.05
	},
	serious: {
		browY: - 0.055,
		browTilt: - 0.32,
		browArch: - 0.03,
		lidClose: 0.28,
		mouthOpen: 0.0,
		mouthWidth: 0.88,
		mouthCurve: - 0.32,
		cheekLift: 0.0
	}
} );

// =============================================================================
// SCULPTED ORGANIC GEOMETRY BUILDERS
// =============================================================================

/**
 * Evaluates the exact analytic vertex-sculpted Pixar/anime organic head surface
 * for any unit-sphere direction `( nx, ny, nz )` (character faces `+Z`, up `+Y`).
 * Used both to deform the cranium mesh AND to seat eyes, lashes, nose, lips,
 * cheeks, ears, and glasses flush with zero floating or clipping.
 *
 * @private
 * @param {number} nx - Unit X.
 * @param {number} ny - Unit Y.
 * @param {number} nz - Unit Z.
 * @param {Object} faceCfg - Archetype facial sculpting traits.
 * @param {number} rx - Head X half-extent.
 * @param {number} ry - Head Y half-extent.
 * @param {number} rz - Head Z half-extent.
 * @param {Vector3} out - Output sculpted position relative to cranium center.
 * @return {Vector3} Populated `out`.
 */
function _sculptHeadPoint( nx, ny, nz, faceCfg, rx, ry, rz, out ) {

	let x = nx;
	let y = ny;
	let z = nz;

	const absX = Math.abs( nx );

	// 1. Occipital back-of-skull fullness for natural head silhouette & hair drape
	const backSkull = _smoothstep( 0.0, 0.85, - nz ) * _smoothstep( - 0.25, 0.50, ny );
	z -= 0.052 * backSkull;

	// 2. Clean slightly verticalized forehead plane above the brow
	const foreheadMask = _smoothstep( 0.25, 0.88, nz ) * _smoothstep( 0.16, 0.68, ny );
	z -= 0.044 * foreheadMask;

	// 3. Soft expressive brow arch ridge
	const browDeltaY = ( ny - faceCfg.browY ) / 0.105;
	const browMask = Math.exp( - browDeltaY * browDeltaY )
		* _smoothstep( 0.42, 0.86, nz )
		* ( 1.0 - _smoothstep( 0.56, 0.84, absX ) );
	z += faceCfg.browRidge * browMask;

	// 4. Recessed orbital eye sockets (eliminates bug-eyed protrusion!)
	const frontEyeGate = _smoothstep( 0.34, 0.78, nz );

	if ( frontEyeGate > 1e-4 ) {

		const dxL = ( nx - faceCfg.eyeUx ) / faceCfg.eyeSocketRx;
		const dxR = ( nx + faceCfg.eyeUx ) / faceCfg.eyeSocketRx;
		const dyE = ( ny - faceCfg.eyeUy ) / faceCfg.eyeSocketRy;
		const recessL = Math.exp( - ( dxL * dxL + dyE * dyE ) * 1.75 );
		const recessR = Math.exp( - ( dxR * dxR + dyE * dyE ) * 1.75 );
		z -= faceCfg.socketDepth * ( recessL + recessR ) * frontEyeGate;

	}

	// 5. Appealing rounded zygomatic cheekbones & Pixar/chibi soft cheek contour
	const dxC = ( absX - 0.52 ) / 0.26;
	const dyC = ( ny + 0.18 ) / 0.24;
	const cheekMask = Math.exp( - ( dxC * dxC + dyC * dyC ) ) * _smoothstep( - 0.05, 0.65, nz );
	x += Math.sign( nx ) * faceCfg.cheekFullness * 0.072 * cheekMask;
	z += faceCfg.cheekFullness * 0.052 * cheekMask;

	// 6. Sculpted tapered jawline, gentle muzzle curve, soft pointed chin & clean under-jaw tuck
	if ( ny < 0.06 ) {

		const jawT = MathUtils.clamp( ( 0.06 - ny ) / 1.06, 0, 1 );
		const jawCurve = Math.pow( jawT, 1.32 );
		const jawWidthScale = 1.0 - faceCfg.jawTaper * jawCurve * 0.50;
		x *= jawWidthScale;

		// Subtle front mouth muzzle fullness
		const dyM = ( ny + 0.38 ) / 0.22;
		const dxM = nx / 0.36;
		const muzzleMask = Math.exp( - ( dxM * dxM + dyM * dyM ) ) * _smoothstep( 0.38, 0.86, nz );
		z += 0.062 * muzzleMask;

		// Delicate forward-rounded sculpted chin tip
		const chinMask = _smoothstep( - 0.50, - 0.92, ny ) * _smoothstep( 0.0, 0.68, nz );
		y -= faceCfg.chinPoint * 0.088 * chinMask;
		z += faceCfg.chinPoint * 0.052 * chinMask;

		// Clean under-jaw & nape tuck so neck joins seamlessly beneath the skull
		const underTuck = _smoothstep( - 0.28, - 0.88, ny ) * _smoothstep( 0.38, - 0.32, nz );
		y += 0.155 * underTuck;
		z += 0.095 * underTuck;

	}

	return out.set( x * rx, y * ry, z * rz );

}

/**
 * Builds the smooth vertex-sculpted organic cranium & face `BufferGeometry`.
 *
 * @private
 * @param {Object} faceCfg - Archetype facial traits.
 * @param {number} rx - Head X half-extent.
 * @param {number} ry - Head Y half-extent.
 * @param {number} rz - Head Z half-extent.
 * @return {SphereGeometry} Sculpted organic head geometry.
 */
function _createSculptedHeadGeometry( faceCfg, rx, ry, rz ) {

	const geo = new SphereGeometry( 1, 44, 34 );
	const pos = geo.getAttribute( 'position' );

	for ( let i = 0; i < pos.count; i ++ ) {

		const nx = pos.getX( i );
		const ny = pos.getY( i );
		const nz = pos.getZ( i );
		_sculptHeadPoint( nx, ny, nz, faceCfg, rx, ry, rz, _vSculpt );
		pos.setXYZ( i, _vSculpt.x, _vSculpt.y, _vSculpt.z );

	}

	pos.needsUpdate = true;
	geo.computeVertexNormals();
	geo.computeBoundingSphere();
	geo.computeBoundingBox();
	return geo;

}

/**
 * Builds an eyeball sphere with distortion-free front-hemisphere azimuthal UVs centered
 * on `+Z` at `( 0.5, 0.5 )`, matching `HeroCharacterShaders.createExpressiveEyeMaterial`.
 *
 * @private
 * @param {number} radius - Eyeball radius in meters.
 * @param {number} [widthSegments=26] - Longitude segments.
 * @param {number} [heightSegments=18] - Latitude segments.
 * @return {SphereGeometry} Azimuthal front-UV eyeball geometry.
 */
function _createAzimuthalEyeGeometry( radius, widthSegments = 26, heightSegments = 18 ) {

	const geo = new SphereGeometry( radius, widthSegments, heightSegments );
	const pos = geo.getAttribute( 'position' );
	const uvAttr = geo.getAttribute( 'uv' );
	const invR = 1 / Math.max( 1e-6, radius );

	for ( let i = 0; i < pos.count; i ++ ) {

		const nx = pos.getX( i ) * invR;
		const ny = pos.getY( i ) * invR;
		const nz = pos.getZ( i ) * invR;

		const angle = Math.acos( MathUtils.clamp( nz, - 1, 1 ) );
		const rProj = ( angle / Math.PI ) * 1.98;
		const lenXY = Math.hypot( nx, ny );

		if ( lenXY > 1e-6 ) {

			uvAttr.setXY( i, 0.5 + ( nx / lenXY ) * rProj, 0.5 + ( ny / lenXY ) * rProj );

		} else {

			uvAttr.setXY( i, 0.5, 0.5 );

		}

	}

	uvAttr.needsUpdate = true;
	return geo;

}

/**
 * Builds a smooth elliptically-scaled `LatheGeometry` from `[ radius, y ]` profile knots.
 * Produces organic contoured torsos, sleeves, thighs, calves, hoodies, and pleated skirts.
 *
 * @private
 * @param {Array<Array<number>>} profile - Ordered `[ radius, y ]` contour points from bottom to top.
 * @param {Object} [options={}] - Lathe options (`segments`, `scaleX`, `scaleZ`, `phiStart`, `phiLength`).
 * @return {LatheGeometry} Smooth contoured geometry.
 */
function _createOrganicLatheGeometry( profile, options = {} ) {

	const pts = [];

	for ( let i = 0; i < profile.length; i ++ ) {

		pts.push( new Vector2( Math.max( 0.0005, profile[ i ][ 0 ] ), profile[ i ][ 1 ] ) );

	}

	const segments = options.segments !== undefined ? options.segments : 22;
	const phiStart = options.phiStart !== undefined ? options.phiStart : 0;
	const phiLength = options.phiLength !== undefined ? options.phiLength : TWO_PI;

	const geo = new LatheGeometry( pts, segments, phiStart, phiLength );

	const sx = options.scaleX !== undefined ? options.scaleX : 1;
	const sz = options.scaleZ !== undefined ? options.scaleZ : 1;

	if ( sx !== 1 || sz !== 1 ) {

		geo.scale( sx, 1, sz );

	}

	geo.computeVertexNormals();
	return geo;

}

/**
 * Builds an open-front curved 3D jacket / cardigan / vest shell that wraps around
 * the back and sides while leaving a genuine open center gap along `+Z` showing the
 * inner shirt or tee underneath.
 *
 * @private
 * @param {Array<Array<number>>} profile - `[ radius, y ]` contour profile.
 * @param {number} openHalfAngleRad - Half-angle of front opening around `+Z` in radians.
 * @param {number} scaleX - Elliptical X ratio.
 * @param {number} scaleZ - Elliptical Z ratio.
 * @param {number} [segments=24] - Circumferential subdivisions.
 * @return {LatheGeometry} Open-front layered garment shell.
 */
function _createOpenFrontShellGeometry( profile, openHalfAngleRad, scaleX, scaleZ, segments = 24 ) {

	// In Three.js LatheGeometry: x = r * sin(phi), z = r * cos(phi), so +Z is phi = 0.
	const phiStart = MathUtils.clamp( openHalfAngleRad, 0.08, 1.25 );
	const phiLength = TWO_PI - phiStart * 2;
	return _createOrganicLatheGeometry( profile, {
		segments,
		scaleX,
		scaleZ,
		phiStart,
		phiLength
	} );

}

/**
 * Builds a tapered 3D curved tube along a `CatmullRomCurve3` (used for arched 3D eyebrows,
 * winged upper lash lines, sculpted lips, and hoodie drawstrings).
 *
 * @private
 * @param {Array<Array<number>>} pts - Control points `[ x, y, z ]`.
 * @param {number} radius - Nominal tube radius.
 * @param {number} [tubularSegments=16] - Spline steps.
 * @param {number} [radialSegments=8] - Cross-section vertices.
 * @param {number} [taperStart=0.55] - Radius multiplier at `t = 0`.
 * @param {number} [taperEnd=0.45] - Radius multiplier at `t = 1`.
 * @param {number} [flattenZ=1.0] - Optional Z-axis depth flattening.
 * @return {TubeGeometry} Tapered curved 3D ribbon/tube geometry.
 */
function _createTaperedTubeGeometry( pts, radius, tubularSegments = 16, radialSegments = 8, taperStart = 0.55, taperEnd = 0.45, flattenZ = 1.0 ) {

	const vectors = [];

	for ( let i = 0; i < pts.length; i ++ ) {

		vectors.push( new Vector3( pts[ i ][ 0 ], pts[ i ][ 1 ], pts[ i ][ 2 ] ) );

	}

	const curve = new CatmullRomCurve3( vectors );
	const geo = new TubeGeometry( curve, tubularSegments, radius, radialSegments, false );
	const pos = geo.getAttribute( 'position' );
	const ringVerts = radialSegments + 1;

	for ( let i = 0; i <= tubularSegments; i ++ ) {

		const t = i / tubularSegments;
		curve.getPointAt( t, _vA );

		// Smooth arch taper: thicker through middle, tapering elegantly toward ends
		const arch = Math.sin( t * Math.PI );
		const endLerp = MathUtils.lerp( taperStart, taperEnd, t );
		const scale = MathUtils.lerp( endLerp, 1.0, Math.pow( arch, 0.55 ) );

		for ( let j = 0; j < ringVerts; j ++ ) {

			const idx = i * ringVerts + j;
			const dx = ( pos.getX( idx ) - _vA.x ) * scale;
			const dy = ( pos.getY( idx ) - _vA.y ) * scale;
			const dz = ( pos.getZ( idx ) - _vA.z ) * scale * flattenZ;
			pos.setXYZ( idx, _vA.x + dx, _vA.y + dy, _vA.z + dz );

		}

	}

	pos.needsUpdate = true;
	geo.computeVertexNormals();
	return geo;

}

/**
 * Resolves an archetype preset case-insensitively.
 *
 * @private
 * @param {(string|Object)} [archetype='ANIME_HERO'] - Archetype key or preset object.
 * @return {Object} Frozen archetype definition.
 */
function _resolveArchetype( archetype ) {

	if ( archetype && typeof archetype === 'object' && archetype.id && CHARACTER_ARCHETYPES[ archetype.id ] ) {

		return CHARACTER_ARCHETYPES[ archetype.id ];

	}

	if ( typeof archetype === 'string' && archetype.trim().length > 0 ) {

		const key = archetype.trim().toUpperCase();
		if ( CHARACTER_ARCHETYPES[ key ] ) return CHARACTER_ARCHETYPES[ key ];

	}

	return CHARACTER_ARCHETYPES.ANIME_HERO;

}

/**
 * Resolves an outfit preset key case-insensitively.
 *
 * @private
 * @param {(string|Object)} [outfitName='STREETWEAR_HOODIE'] - Outfit key or preset object.
 * @return {Object} Frozen outfit preset definition.
 */
function _resolveOutfitPreset( outfitName ) {

	if ( outfitName && typeof outfitName === 'object' && outfitName.id && OUTFIT_PRESETS[ outfitName.id ] ) {

		return OUTFIT_PRESETS[ outfitName.id ];

	}

	if ( typeof outfitName === 'string' && outfitName.trim().length > 0 ) {

		const key = outfitName.trim().toUpperCase();
		if ( OUTFIT_PRESETS[ key ] ) return OUTFIT_PRESETS[ key ];

	}

	return OUTFIT_PRESETS.STREETWEAR_HOODIE;

}

/**
 * Resolves an accessory preset key case-insensitively.
 *
 * @private
 * @param {(string|Object)} accessoryName - Accessory key or preset object.
 * @return {?Object} Frozen accessory preset or `null` if unknown.
 */
function _resolveAccessoryPreset( accessoryName ) {

	if ( accessoryName && typeof accessoryName === 'object' && accessoryName.id && ACCESSORY_PRESETS[ accessoryName.id ] ) {

		return ACCESSORY_PRESETS[ accessoryName.id ];

	}

	if ( typeof accessoryName === 'string' && accessoryName.trim().length > 0 ) {

		const key = accessoryName.trim().toUpperCase();
		if ( ACCESSORY_PRESETS[ key ] ) return ACCESSORY_PRESETS[ key ];

	}

	return null;

}

// =============================================================================
// SCULPTED ORGANIC PIXAR / ANIME HEAD BUILDER
// =============================================================================

/**
 * Builds a genuinely appealing sculpted organic Pixar / Anime character head `Group`
 * with vertex-sculpted cranium, cheekbones, orbital eye sockets, tapered jawline,
 * sculpted anatomical ears, soft curved nose, arched 3D eyebrows, curved upper/lower
 * eyelids with crisp dark lash lines framing recessed eyes, subtle warm cheek blush,
 * and an expressive sculpted mouth.
 *
 * 100% WebGL + WebGPU safe. Accepts optional WebGPU `eyePair` (`buildExpressiveEyePair`)
 * or `eyeMaterial` (`createExpressiveEyeMaterial`), falling back cleanly to rich
 * multi-layered procedural eyes (sclera + limbal ring + colored iris + inner glow +
 * dark pupil + dual white catchlight sparkles).
 *
 * @param {Object} [options={}] - Head sculpting and appearance options.
 * @param {(string|Object)} [options.archetype='ANIME_HERO'] - Archetype key from {@link CHARACTER_ARCHETYPES}.
 * @param {number} [options.headHeight] - Total head height in meters (defaults to archetype proportion).
 * @param {Object} [options.colors={}] - Color overrides `{ skin, lip, blush, iris, irisInner, lash, brow, hair }`.
 * @param {Object} [options.materials={}] - Custom material overrides `{ skin, lip, blush, lash, brow, mouthInterior }`.
 * @param {?Object3D} [options.eyePair=null] - Optional pre-built eye pair (e.g. `buildExpressiveEyePair()`).
 * @param {?Material} [options.eyeMaterial=null] - Optional custom eyeball material (e.g. `createExpressiveEyeMaterial()`).
 * @param {boolean} [options.fitEyePair=true] - Automatically align injected `eyePair` spacing/radius to sculpted eye sockets.
 * @param {boolean} [options.castShadow=true] - Whether head meshes cast shadows.
 * @param {boolean} [options.receiveShadow=true] - Whether head meshes receive shadows.
 * @return {{
 *   group: Group,
 *   headMesh: Mesh,
 *   face: Object,
 *   eyeAnchor: Group,
 *   hairAnchor: Group,
 *   accessoryAnchor: Group,
 *   headRadius: number,
 *   headMetrics: Object,
 *   setExpression: Function,
 *   setBlink: Function,
 *   setMouthOpen: Function,
 *   getExpressionState: Function,
 *   lookAtTarget: Function,
 *   dispose: Function
 * }} Sculpted head rig handle.
 */
export function buildSculptedHead( options = {} ) {

	const opts = options || {};
	const preset = _resolveArchetype( opts.archetype );
	const p = preset.proportions;
	const faceCfg = preset.face;

	const defaultHeadHeight = preset.defaultHeight * (
		1 - ( p.footHeight + p.shinLength + p.thighLength + p.pelvisToSpine + p.spineLength + p.chestLength + p.neckLength )
	);
	const headHeight = ( typeof opts.headHeight === 'number' && Number.isFinite( opts.headHeight ) && opts.headHeight > 0 )
		? opts.headHeight
		: Math.max( 0.14, defaultHeadHeight );

	const rx = headHeight * 0.5 * p.headWidthRatio;
	const ry = headHeight * 0.5;
	const rz = headHeight * 0.5 * p.headDepthRatio;
	const headCenterY = ry;

	const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
	const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;
	const colorOv = opts.colors || {};
	const customMats = opts.materials || {};

	const ownedGeometries = [];
	const ownedMaterials = [];

	const skinCol = _resolveColor( colorOv.skin, preset.colors.skin );
	const lipCol = _resolveColor( colorOv.lip, preset.colors.lip );
	const blushCol = _resolveColor( colorOv.blush, preset.colors.blush );
	const browCol = _resolveColor( colorOv.brow !== undefined ? colorOv.brow : colorOv.hair, preset.colors.brow );
	const lashCol = _resolveColor( colorOv.lash, preset.colors.lash );
	const irisCol = _resolveColor( colorOv.iris, preset.colors.iris );
	const irisInnerCol = _resolveColor( colorOv.irisInner, preset.colors.irisInner );

	const matSkin = _resolveMaterial( 'skin', customMats, {
		color: skinCol,
		roughness: 0.56,
		metalness: 0.01
	}, ownedMaterials );

	const earInnerCol = skinCol.clone().multiplyScalar( 0.84 );
	const matEarInner = _resolveMaterial( 'earInner', customMats, {
		color: earInnerCol,
		roughness: 0.64,
		metalness: 0.01
	}, ownedMaterials );

	const matLip = _resolveMaterial( 'lip', customMats, {
		color: lipCol,
		roughness: 0.42,
		metalness: 0.02
	}, ownedMaterials );

	const blushBlend = skinCol.clone().lerp( blushCol, faceCfg.blushIntensity );
	const matBlush = _resolveMaterial( 'blush', customMats, {
		color: blushBlend,
		roughness: 0.82,
		metalness: 0.0
	}, ownedMaterials );

	const matBrow = _resolveMaterial( 'brow', customMats, {
		color: browCol,
		roughness: 0.52,
		metalness: 0.02
	}, ownedMaterials );

	const matLash = _resolveMaterial( 'lash', customMats, {
		color: lashCol,
		roughness: 0.36,
		metalness: 0.04
	}, ownedMaterials );

	const matMouthInner = _resolveMaterial( 'mouthInterior', customMats, {
		color: new Color( 0x5c1f29 ),
		roughness: 0.55,
		metalness: 0.0
	}, ownedMaterials );

	const matTeeth = _resolveMaterial( 'teeth', customMats, {
		color: new Color( 0xfaf7f2 ),
		roughness: 0.24,
		metalness: 0.02
	}, ownedMaterials );

	const group = new Group();
	group.name = opts.name || `SculptedHead_${ preset.id }`;

	// 1. Vertex-sculpted organic cranium & tapered jaw/cheekbone mesh
	const headGeo = _createSculptedHeadGeometry( faceCfg, rx, ry, rz );
	const headMesh = _createMesh( headGeo, matSkin, 'SculptedHeadMesh', castShadow, receiveShadow, ownedGeometries );
	headMesh.position.set( 0, headCenterY, 0 );
	headMesh.userData.role = 'skin';
	group.add( headMesh );

	// 2. Hair & accessory anchors (hairAnchor adapts elliptical skull ratio cleanly for StylizedHairRig)
	const hairAnchor = new Group();
	hairAnchor.name = 'HairAnchor';
	hairAnchor.position.set( 0, headCenterY, 0 );
	hairAnchor.scale.set( rx / ry, 1.0, rz / ry );
	group.add( hairAnchor );

	const accessoryAnchor = new Group();
	accessoryAnchor.name = 'AccessoryAnchor';
	accessoryAnchor.position.set( 0, headCenterY, 0 );
	group.add( accessoryAnchor );

	// 3. Query exact sculpted orbital socket positions so eyes sit cleanly recessed!
	const eyeNz = Math.sqrt( Math.max( 0.1, 1 - faceCfg.eyeUx * faceCfg.eyeUx - faceCfg.eyeUy * faceCfg.eyeUy ) );
	_sculptHeadPoint( faceCfg.eyeUx, faceCfg.eyeUy, eyeNz, faceCfg, rx, ry, rz, _vSculpt );

	const eyeOffsetX = _vSculpt.x;
	const eyeY = headCenterY + _vSculpt.y;
	const eyeRadius = rx * faceCfg.eyeRadiusRatio;
	// Seat eyeball center behind orbital floor so only the glossy front cornea dome emerges cleanly
	const eyeZ = _vSculpt.z - eyeRadius * 0.42;

	const eyeAnchor = new Group();
	eyeAnchor.name = 'EyeAnchor';
	eyeAnchor.position.set( 0, eyeY, eyeZ );
	group.add( eyeAnchor );

	let eyeL = null;
	let eyeR = null;
	let injectedEyePair = null;

	if ( opts.eyePair && opts.eyePair.isObject3D ) {

		injectedEyePair = opts.eyePair;
		eyeAnchor.add( injectedEyePair );

		const fitEyePair = opts.fitEyePair !== undefined ? Boolean( opts.fitEyePair ) : true;

		if ( fitEyePair && injectedEyePair.leftEye && injectedEyePair.rightEye ) {

			injectedEyePair.leftEye.position.set( eyeOffsetX, 0, 0 );
			injectedEyePair.rightEye.position.set( - eyeOffsetX, 0, 0 );

			if ( typeof injectedEyePair.eyeRadius === 'number' && injectedEyePair.eyeRadius > 1e-4 ) {

				const rScale = eyeRadius / injectedEyePair.eyeRadius;
				injectedEyePair.leftEye.scale.setScalar( rScale );
				injectedEyePair.rightEye.scale.setScalar( rScale );

			}

		}

		eyeL = injectedEyePair.leftEye || null;
		eyeR = injectedEyePair.rightEye || null;

	} else if ( opts.eyeMaterial ) {

		const eyeGeo = _createAzimuthalEyeGeometry( eyeRadius, 26, 18 );
		ownedGeometries.push( eyeGeo );

		eyeL = new Mesh( eyeGeo, opts.eyeMaterial );
		eyeL.name = 'EyeL';
		eyeL.position.set( eyeOffsetX, 0, 0 );
		eyeL.rotation.order = 'YXZ';
		eyeL.castShadow = false;
		eyeL.receiveShadow = receiveShadow;
		eyeAnchor.add( eyeL );

		eyeR = new Mesh( eyeGeo, opts.eyeMaterial );
		eyeR.name = 'EyeR';
		eyeR.position.set( - eyeOffsetX, 0, 0 );
		eyeR.rotation.order = 'YXZ';
		eyeR.castShadow = false;
		eyeR.receiveShadow = receiveShadow;
		eyeAnchor.add( eyeR );

	} else {

		// Multi-layered procedural Pixar / Anime eyes (sclera + limbal ring + iris + inner caustic + pupil + dual catchlights)
		const matSclera = _resolveMaterial( 'sclera', customMats, {
			color: new Color( 0xfaf8f5 ),
			roughness: 0.16,
			metalness: 0.01
		}, ownedMaterials );
		const matLimbus = _resolveMaterial( 'limbus', customMats, {
			color: irisCol.clone().multiplyScalar( 0.22 ),
			roughness: 0.14,
			metalness: 0.02
		}, ownedMaterials );
		const matIris = _resolveMaterial( 'iris', customMats, {
			color: irisCol,
			emissive: irisCol.clone().multiplyScalar( 0.16 ),
			roughness: 0.12,
			metalness: 0.04
		}, ownedMaterials );
		const matIrisGlow = _resolveMaterial( 'irisGlow', customMats, {
			color: irisInnerCol,
			emissive: irisInnerCol.clone().multiplyScalar( 0.35 ),
			roughness: 0.14,
			metalness: 0.02
		}, ownedMaterials );
		const matPupil = _resolveMaterial( 'pupil', customMats, {
			color: new Color( 0x0b0c14 ),
			roughness: 0.08,
			metalness: 0.04
		}, ownedMaterials );
		const matCatchlight = _resolveMaterial( 'catchlight', customMats, {
			color: new Color( 0xffffff ),
			emissive: new Color( 0xffffff ),
			emissiveIntensity: 0.85,
			roughness: 0.05,
			metalness: 0.0
		}, ownedMaterials );

		const scleraGeo = new SphereGeometry( eyeRadius, 22, 16 );
		const limbusGeo = new SphereGeometry( eyeRadius * 1.012, 20, 12, 0, TWO_PI, 0, 0.56 );
		limbusGeo.rotateX( Math.PI / 2 );
		const irisGeo = new SphereGeometry( eyeRadius * 1.016, 20, 12, 0, TWO_PI, 0, 0.49 );
		irisGeo.rotateX( Math.PI / 2 );
		const glowGeo = new SphereGeometry( eyeRadius * 1.020, 16, 10, 0, TWO_PI, 0, 0.34 );
		glowGeo.rotateX( Math.PI / 2 );
		const pupilGeo = new SphereGeometry( eyeRadius * 1.025, 16, 10, 0, TWO_PI, 0, 0.25 );
		pupilGeo.rotateX( Math.PI / 2 );
		const catch1Geo = new SphereGeometry( eyeRadius * 0.115, 10, 8 );
		catch1Geo.scale( 1.15, 0.92, 0.45 );
		const catch2Geo = new SphereGeometry( eyeRadius * 0.058, 8, 6 );
		catch2Geo.scale( 1.0, 1.0, 0.45 );

		ownedGeometries.push( scleraGeo, limbusGeo, irisGeo, glowGeo, pupilGeo, catch1Geo, catch2Geo );

		const buildProceduralEye = ( sideSign, suffix ) => {

			const eyeGrp = new Group();
			eyeGrp.name = `Eye${ suffix }`;
			eyeGrp.position.set( sideSign * eyeOffsetX, 0, 0 );
			eyeGrp.rotation.order = 'YXZ';
			eyeAnchor.add( eyeGrp );

			const sclera = new Mesh( scleraGeo, matSclera );
			sclera.name = `Sclera${ suffix }`;
			sclera.receiveShadow = receiveShadow;
			eyeGrp.add( sclera );

			const limbus = new Mesh( limbusGeo, matLimbus );
			limbus.name = `Limbus${ suffix }`;
			eyeGrp.add( limbus );

			const iris = new Mesh( irisGeo, matIris );
			iris.name = `Iris${ suffix }`;
			eyeGrp.add( iris );

			const glow = new Mesh( glowGeo, matIrisGlow );
			glow.name = `IrisGlow${ suffix }`;
			glow.position.set( 0, - eyeRadius * 0.08, 0.0002 );
			eyeGrp.add( glow );

			const pupil = new Mesh( pupilGeo, matPupil );
			pupil.name = `Pupil${ suffix }`;
			eyeGrp.add( pupil );

			const c1 = new Mesh( catch1Geo, matCatchlight );
			c1.name = `CatchlightPrimary${ suffix }`;
			c1.position.set( eyeRadius * 0.20, eyeRadius * 0.22, eyeRadius * 0.985 );
			eyeGrp.add( c1 );

			const c2 = new Mesh( catch2Geo, matCatchlight );
			c2.name = `CatchlightFill${ suffix }`;
			c2.position.set( - eyeRadius * 0.18, - eyeRadius * 0.16, eyeRadius * 0.995 );
			eyeGrp.add( c2 );

			return eyeGrp;

		};

		eyeL = buildProceduralEye( 1, 'L' );
		eyeR = buildProceduralEye( - 1, 'R' );

	}

	// 4. Sculpted Curved Upper/Lower Eyelids & Crisp Dark Winged Lash Arcs
	const lidOpenRotX = - 0.64;
	const lidClosedRotX = 0.64;

	const buildEyelidAssembly = ( sideSign, suffix ) => {

		const socketCenter = new Group();
		socketCenter.name = `EyeSocketFrame${ suffix }`;
		socketCenter.position.set( sideSign * eyeOffsetX, eyeY, eyeZ );
		group.add( socketCenter );

		// Articulated upper eyelid hood pivoting cleanly around eyeball center
		const lidPivot = new Group();
		lidPivot.name = `UpperLidPivot${ suffix }`;
		lidPivot.rotation.x = lidOpenRotX;
		socketCenter.add( lidPivot );

		const upperLidGeo = new SphereGeometry( eyeRadius * 1.12, 20, 12, 0, TWO_PI, 0, Math.PI * 0.52 );
		upperLidGeo.scale( 1.06, 1.04, 1.04 );
		const upperLidMesh = _createMesh( upperLidGeo, matSkin, `UpperLidSkin${ suffix }`, castShadow, receiveShadow, ownedGeometries );
		lidPivot.add( upperLidMesh );

		// Crisp dark curved upper lash line hugging the exact front rim of the upper eyelid
		const lashR = eyeRadius * 1.14;
		const lashPts = [
			[ - sideSign * lashR * 0.88, - lashR * 0.14, lashR * 0.50 ],
			[ - sideSign * lashR * 0.42, lashR * 0.02, lashR * 0.96 ],
			[ 0, lashR * 0.06, lashR * 1.06 ],
			[ sideSign * lashR * 0.52, lashR * 0.01, lashR * 0.94 ],
			[ sideSign * lashR * 1.04, - lashR * 0.02, lashR * 0.48 ]
		];
		const lashGeo = _createTaperedTubeGeometry( lashPts, eyeRadius * 0.135, 16, 7, 0.42, 0.85, 0.72 );
		const lashMesh = _createMesh( lashGeo, matLash, `UpperLashArc${ suffix }`, false, false, ownedGeometries );
		lidPivot.add( lashMesh );

		// Subtle curved lower eyelid rim & delicate lower lash crease
		const lowerRimPts = [
			[ - sideSign * lashR * 0.78, - lashR * 0.42, lashR * 0.56 ],
			[ - sideSign * lashR * 0.30, - lashR * 0.58, lashR * 0.86 ],
			[ sideSign * lashR * 0.25, - lashR * 0.56, lashR * 0.88 ],
			[ sideSign * lashR * 0.82, - lashR * 0.36, lashR * 0.56 ]
		];
		const lowerRimGeo = _createTaperedTubeGeometry( lowerRimPts, eyeRadius * 0.095, 14, 6, 0.45, 0.50, 0.75 );
		const lowerRimMesh = _createMesh( lowerRimGeo, matSkin, `LowerLidRim${ suffix }`, false, receiveShadow, ownedGeometries );
		socketCenter.add( lowerRimMesh );

		const lowerLashGeo = _createTaperedTubeGeometry( [
			[ - sideSign * lashR * 0.52, - lashR * 0.48, lashR * 0.78 ],
			[ 0, - lashR * 0.55, lashR * 0.93 ],
			[ sideSign * lashR * 0.62, - lashR * 0.40, lashR * 0.74 ]
		], eyeRadius * 0.045, 10, 5, 0.35, 0.65, 0.7 );
		const lowerLashMesh = _createMesh( lowerLashGeo, matLash, `LowerLashAccent${ suffix }`, false, false, ownedGeometries );
		socketCenter.add( lowerLashMesh );

		// Curved arched 3D eyebrow sitting cleanly on the brow ridge above socket
		const browZ = _sculptHeadPoint(
			sideSign * faceCfg.eyeUx,
			faceCfg.browY,
			Math.sqrt( Math.max( 0.1, 1 - faceCfg.eyeUx * faceCfg.eyeUx - faceCfg.browY * faceCfg.browY ) ),
			faceCfg,
			rx,
			ry,
			rz,
			_vSculpt
		).z;
		const browBaseY = headCenterY + _vSculpt.y + eyeRadius * 0.18;

		const browPivot = new Group();
		browPivot.name = `Brow${ suffix }`;
		browPivot.position.set( sideSign * eyeOffsetX * 1.02, browBaseY, browZ + eyeRadius * 0.16 );
		group.add( browPivot );

		const bw = eyeRadius * 1.28;
		const browPts = [
			[ - sideSign * bw * 0.88, - eyeRadius * 0.10, eyeRadius * 0.08 ],
			[ - sideSign * bw * 0.25, eyeRadius * 0.16, eyeRadius * 0.14 ],
			[ sideSign * bw * 0.40, eyeRadius * 0.12, - eyeRadius * 0.04 ],
			[ sideSign * bw * 0.92, - eyeRadius * 0.14, - eyeRadius * 0.34 ]
		];
		const browGeo = _createTaperedTubeGeometry( browPts, eyeRadius * 0.165, 14, 7, 0.95, 0.38, 0.68 );
		const browMesh = _createMesh( browGeo, matBrow, `BrowMesh${ suffix }`, castShadow, receiveShadow, ownedGeometries );
		browPivot.add( browMesh );

		return { lidPivot, browPivot, browBaseY };

	};

	const lidAssemblyL = buildEyelidAssembly( 1, 'L' );
	const lidAssemblyR = buildEyelidAssembly( - 1, 'R' );

	// 5. Soft Curved Sculpted Nose Bridge & Tip
	const noseBridgeP = _sculptHeadPoint( 0, faceCfg.eyeUy + 0.02, Math.sqrt( 1 - Math.pow( faceCfg.eyeUy + 0.02, 2 ) ), faceCfg, rx, ry, rz, new Vector3() );
	const noseTipP = _sculptHeadPoint( 0, - 0.17, Math.sqrt( 1 - 0.17 * 0.17 ), faceCfg, rx, ry, rz, new Vector3() );
	const noseSubP = _sculptHeadPoint( 0, - 0.24, Math.sqrt( 1 - 0.24 * 0.24 ), faceCfg, rx, ry, rz, new Vector3() );

	const noseProtrude = rx * 0.165 * faceCfg.noseScale;
	const nosePts = [
		[ 0, headCenterY + noseBridgeP.y, noseBridgeP.z - rx * 0.02 ],
		[ 0, headCenterY + MathUtils.lerp( noseBridgeP.y, noseTipP.y, 0.55 ), noseTipP.z + noseProtrude * 0.45 ],
		[ 0, headCenterY + noseTipP.y, noseTipP.z + noseProtrude ],
		[ 0, headCenterY + noseSubP.y, noseSubP.z + noseProtrude * 0.15 ]
	];
	const noseRidgeGeo = _createTaperedTubeGeometry( nosePts, rx * 0.072 * faceCfg.noseScale, 14, 8, 0.68, 0.52, 0.95 );
	const noseRidgeMesh = _createMesh( noseRidgeGeo, matSkin, 'SculptedNoseBridge', castShadow, receiveShadow, ownedGeometries );
	group.add( noseRidgeMesh );

	const noseTipBallGeo = new SphereGeometry( rx * 0.088 * faceCfg.noseScale, 12, 10 );
	noseTipBallGeo.scale( 1.15, 0.88, 0.95 );
	const noseTipMesh = _createMesh( noseTipBallGeo, matSkin, 'SculptedNoseTip', castShadow, receiveShadow, ownedGeometries );
	noseTipMesh.position.set( 0, headCenterY + noseTipP.y, noseTipP.z + noseProtrude * 0.86 );
	group.add( noseTipMesh );

	// Subtle soft nostril wings for Pixar / Studio archetypes
	if ( faceCfg.noseScale >= 0.90 ) {

		const wingGeo = new SphereGeometry( rx * 0.056 * faceCfg.noseScale, 10, 8 );
		wingGeo.scale( 1.0, 0.72, 0.85 );
		ownedGeometries.push( wingGeo );

		for ( let side = - 1; side <= 1; side += 2 ) {

			const wing = new Mesh( wingGeo, matSkin );
			wing.name = side > 0 ? 'NoseWingL' : 'NoseWingR';
			wing.position.set( side * rx * 0.078 * faceCfg.noseScale, headCenterY + noseTipP.y - ry * 0.032, noseTipP.z + noseProtrude * 0.42 );
			wing.castShadow = castShadow;
			wing.receiveShadow = receiveShadow;
			group.add( wing );

		}

	}

	// 6. Sculpted Anatomical Ears with Outer Helix & Warm Inner Recess
	const earUnitY = - 0.04;
	const earPosL = _sculptHeadPoint( 0.96, earUnitY, - 0.12, faceCfg, rx, ry, rz, new Vector3() );
	const earScale = faceCfg.earScale;

	const buildEar = ( sideSign, suffix ) => {

		const earGroup = new Group();
		earGroup.name = `Ear${ suffix }`;
		earGroup.position.set( sideSign * ( earPosL.x - rx * 0.02 ), headCenterY + earPosL.y, earPosL.z );
		earGroup.rotation.set( 0.08, - sideSign * 0.34, - sideSign * 0.12 );
		group.add( earGroup );

		const outerR = rx * 0.215 * earScale;
		const outerGeo = new SphereGeometry( outerR, 14, 12 );
		outerGeo.scale( 0.42, 1.32, 0.86 );
		const outerMesh = _createMesh( outerGeo, matSkin, `EarOuter${ suffix }`, castShadow, receiveShadow, ownedGeometries );
		earGroup.add( outerMesh );

		const helixGeo = new TorusGeometry( outerR * 0.78, outerR * 0.22, 8, 16, Math.PI * 1.45 );
		helixGeo.scale( 0.78, 1.24, 0.56 );
		helixGeo.rotateY( sideSign * Math.PI * 0.5 );
		const helixMesh = _createMesh( helixGeo, matSkin, `EarHelix${ suffix }`, castShadow, receiveShadow, ownedGeometries );
		helixMesh.position.set( sideSign * outerR * 0.14, outerR * 0.06, - outerR * 0.04 );
		earGroup.add( helixMesh );

		const innerGeo = new SphereGeometry( outerR * 0.62, 10, 8 );
		innerGeo.scale( 0.24, 1.05, 0.68 );
		const innerMesh = _createMesh( innerGeo, matEarInner, `EarConcha${ suffix }`, false, receiveShadow, ownedGeometries );
		innerMesh.position.set( sideSign * outerR * 0.24, - outerR * 0.04, outerR * 0.10 );
		earGroup.add( innerMesh );

		return earGroup;

	};

	const earL = buildEar( 1, 'L' );
	const earR = buildEar( - 1, 'R' );

	// 7. Subtle Warm Cheek-Blush Accents conforming flush on upper cheeks
	const cheekPosL = _sculptHeadPoint( 0.48, - 0.19, Math.sqrt( 1 - 0.48 * 0.48 - 0.19 * 0.19 ), faceCfg, rx, ry, rz, new Vector3() );
	const blushGeo = new SphereGeometry( rx * 0.18, 12, 10 );
	blushGeo.scale( 1.25, 0.62, 0.24 );
	ownedGeometries.push( blushGeo );

	const cheekL = new Mesh( blushGeo, matBlush );
	cheekL.name = 'CheekBlushL';
	cheekL.position.set( cheekPosL.x, headCenterY + cheekPosL.y, cheekPosL.z - rx * 0.015 );
	cheekL.rotation.set( 0.12, 0.48, - 0.08 );
	group.add( cheekL );

	const cheekR = new Mesh( blushGeo, matBlush );
	cheekR.name = 'CheekBlushR';
	cheekR.position.set( - cheekPosL.x, headCenterY + cheekPosL.y, cheekPosL.z - rx * 0.015 );
	cheekR.rotation.set( 0.12, - 0.48, 0.08 );
	group.add( cheekR );

	// 8. Expressive Sculpted Mouth (Cupid's-bow upper lip + pillow lower lip + hidden interior & teeth)
	const mouthSurf = _sculptHeadPoint( 0, faceCfg.mouthY, Math.sqrt( Math.max( 0.1, 1 - faceCfg.mouthY * faceCfg.mouthY ) ), faceCfg, rx, ry, rz, new Vector3() );
	const mouthGroup = new Group();
	mouthGroup.name = 'SculptedMouth';
	mouthGroup.position.set( 0, headCenterY + mouthSurf.y, mouthSurf.z + rx * 0.008 );
	group.add( mouthGroup );

	const mw = rx * faceCfg.mouthWidthRatio;
	const lipR = rx * 0.036;

	const upperLipPts = [
		[ - mw, - lipR * 0.35, - mw * 0.34 ],
		[ - mw * 0.42, lipR * 0.42, - mw * 0.06 ],
		[ 0, lipR * 0.18, 0 ],
		[ mw * 0.42, lipR * 0.42, - mw * 0.06 ],
		[ mw, - lipR * 0.35, - mw * 0.34 ]
	];
	const upperLipGeo = _createTaperedTubeGeometry( upperLipPts, lipR, 16, 7, 0.40, 0.40, 0.72 );
	const upperLip = _createMesh( upperLipGeo, matLip, 'UpperLip', false, receiveShadow, ownedGeometries );
	upperLip.position.set( 0, lipR * 0.35, 0 );
	mouthGroup.add( upperLip );

	const lowerLipPts = [
		[ - mw * 0.92, lipR * 0.15, - mw * 0.30 ],
		[ - mw * 0.42, - lipR * 0.42, - mw * 0.05 ],
		[ 0, - lipR * 0.56, lipR * 0.12 ],
		[ mw * 0.42, - lipR * 0.42, - mw * 0.05 ],
		[ mw * 0.92, lipR * 0.15, - mw * 0.30 ]
	];
	const lowerLipGeo = _createTaperedTubeGeometry( lowerLipPts, lipR * 1.15, 16, 7, 0.38, 0.38, 0.78 );
	const lowerLip = _createMesh( lowerLipGeo, matLip, 'LowerLip', false, receiveShadow, ownedGeometries );
	lowerLip.position.set( 0, - lipR * 0.35, 0 );
	mouthGroup.add( lowerLip );

	const mouthInteriorGeo = new SphereGeometry( mw * 0.74, 14, 10 );
	mouthInteriorGeo.scale( 1.0, 0.72, 0.45 );
	const mouthInterior = _createMesh( mouthInteriorGeo, matMouthInner, 'MouthInterior', false, false, ownedGeometries );
	mouthInterior.position.set( 0, 0, - lipR * 1.2 );
	mouthInterior.visible = false;
	mouthGroup.add( mouthInterior );

	const teethGeo = new CylinderGeometry( mw * 0.62, mw * 0.62, lipR * 1.5, 12, 1, true, - 0.85, 1.7 );
	const teethMesh = _createMesh( teethGeo, matTeeth, 'UpperTeeth', false, false, ownedGeometries );
	teethMesh.position.set( 0, lipR * 0.25, - mw * 0.56 );
	teethMesh.visible = false;
	mouthGroup.add( teethMesh );

	// 9. Expression, Blink & MouthOpen Controller (non-destructive & order-independent)
	let currentExpression = 'neutral';
	let currentExpressionWeight = 0;
	let currentBlink = 0;
	let explicitMouthOpen = null;

	const upperLipBaseY = upperLip.position.y;
	const lowerLipBaseY = lowerLip.position.y;
	const cheekBaseY = cheekL.position.y;

	function _applyHeadExpression() {

		const expr = _FACE_EXPRESSIONS[ currentExpression ] || _FACE_EXPRESSIONS.neutral;
		const w = currentExpressionWeight;

		// Eyebrows: height, tilt & subtle expressive arch
		const browOffsetY = expr.browY * headHeight * w;
		const browTilt = expr.browTilt * w;
		lidAssemblyL.browPivot.position.y = lidAssemblyL.browBaseY + browOffsetY;
		lidAssemblyR.browPivot.position.y = lidAssemblyR.browBaseY + browOffsetY;
		lidAssemblyL.browPivot.rotation.z = - browTilt;
		lidAssemblyR.browPivot.rotation.z = browTilt;

		// Upper eyelid + attached lash arc closure (combines expression squint + blink cleanly)
		const exprLid = expr.lidClose * w;
		const lidClosure = MathUtils.clamp( exprLid + ( 1 - Math.max( 0, exprLid ) ) * currentBlink, - 0.22, 1.0 );
		const lidRotX = MathUtils.lerp( lidOpenRotX, lidClosedRotX, lidClosure );
		lidAssemblyL.lidPivot.rotation.x = lidRotX;
		lidAssemblyR.lidPivot.rotation.x = lidRotX;

		// Mouth open, smile curve & lip width
		const baseOpen = expr.mouthOpen * w;
		const openAmt = explicitMouthOpen !== null
			? MathUtils.clamp( explicitMouthOpen, 0, 1 )
			: MathUtils.clamp( baseOpen, 0, 1 );
		const widthScale = MathUtils.lerp( 1.0, expr.mouthWidth, w ) * MathUtils.lerp( 1.0, 0.90, openAmt * 0.45 );
		const smileCurve = MathUtils.lerp( _FACE_EXPRESSIONS.neutral.mouthCurve, expr.mouthCurve, w );

		mouthGroup.scale.set( widthScale, 1.0, 1.0 );
		upperLip.position.y = upperLipBaseY + openAmt * lipR * 1.15;
		upperLip.rotation.x = - smileCurve * 0.14;
		lowerLip.position.y = lowerLipBaseY - openAmt * lipR * 2.85;
		lowerLip.rotation.x = smileCurve * 0.24 + openAmt * 0.18;

		// Reveal interior cavity & subtle upper teeth strip when mouth opens
		const showInterior = openAmt > 0.06;
		mouthInterior.visible = showInterior;
		teethMesh.visible = openAmt > 0.14;

		if ( showInterior ) {

			mouthInterior.scale.set(
				MathUtils.lerp( 0.65, 1.0, openAmt ),
				MathUtils.lerp( 0.20, 1.05, openAmt ),
				0.48
			);
			mouthInterior.position.y = - openAmt * lipR * 0.82;
			teethMesh.position.y = upperLip.position.y - lipR * 0.95;

		}

		// Subtle cheek lift on warm smiles
		const cheekOffset = expr.cheekLift * ry * 0.045 * w;
		cheekL.position.y = cheekBaseY + cheekOffset;
		cheekR.position.y = cheekBaseY + cheekOffset;

	}

	function setExpression( exprName, weight = 1 ) {

		const key = ( typeof exprName === 'string' && _FACE_EXPRESSIONS[ exprName.toLowerCase() ] )
			? exprName.toLowerCase()
			: 'neutral';
		currentExpression = key;
		currentExpressionWeight = key === 'neutral' ? 0 : MathUtils.clamp( Number.isFinite( weight ) ? weight : 1, 0, 1 );
		_applyHeadExpression();
		return headHandle;

	}

	function setBlink( amount ) {

		currentBlink = MathUtils.clamp( Number.isFinite( amount ) ? amount : 0, 0, 1 );
		_applyHeadExpression();
		return headHandle;

	}

	function setMouthOpen( amount ) {

		explicitMouthOpen = ( amount === null || amount === undefined )
			? null
			: MathUtils.clamp( Number.isFinite( amount ) ? amount : 0, 0, 1 );
		_applyHeadExpression();
		return headHandle;

	}

	function getExpressionState() {

		return {
			name: currentExpression,
			weight: currentExpression === 'neutral' ? 1 : currentExpressionWeight,
			blink: currentBlink,
			mouthOpen: explicitMouthOpen !== null ? explicitMouthOpen : ( ( _FACE_EXPRESSIONS[ currentExpression ] || _FACE_EXPRESSIONS.neutral ).mouthOpen * currentExpressionWeight )
		};

	}

	function lookAtTarget( targetVec3 ) {

		if ( ! targetVec3 ) return headHandle;

		if ( injectedEyePair && typeof injectedEyePair.lookAtTarget === 'function' ) {

			injectedEyePair.lookAtTarget( targetVec3 );
			return headHandle;

		}

		if ( targetVec3.isVector3 ) {

			_vEyeTargetWorld.copy( targetVec3 );

		} else if ( Array.isArray( targetVec3 ) && targetVec3.length >= 3 ) {

			_vEyeTargetWorld.set( Number( targetVec3[ 0 ] ) || 0, Number( targetVec3[ 1 ] ) || 0, Number( targetVec3[ 2 ] ) || 0 );

		} else if ( typeof targetVec3 === 'object' && 'x' in targetVec3 ) {

			_vEyeTargetWorld.set( Number( targetVec3.x ) || 0, Number( targetVec3.y ) || 0, Number( targetVec3.z ) || 0 );

		} else {

			return headHandle;

		}

		eyeAnchor.updateWorldMatrix( true, false );
		_mInv.copy( eyeAnchor.matrixWorld ).invert();
		_vEyeTargetLocal.copy( _vEyeTargetWorld ).applyMatrix4( _mInv );

		const maxYaw = MathUtils.degToRad( 28 );
		const maxPitch = MathUtils.degToRad( 18 );
		const eyes = [ eyeL, eyeR ];

		for ( let i = 0; i < eyes.length; i ++ ) {

			const e = eyes[ i ];
			if ( ! e ) continue;
			_vEyeDir.subVectors( _vEyeTargetLocal, e.position );
			if ( _vEyeDir.lengthSq() < 1e-10 ) continue;
			const hDist = Math.hypot( _vEyeDir.x, _vEyeDir.z );
			const yaw = Math.atan2( _vEyeDir.x, Math.max( 1e-4, _vEyeDir.z ) );
			const pitch = - Math.atan2( _vEyeDir.y, Math.max( 1e-4, hDist ) );
			e.rotation.set(
				MathUtils.clamp( pitch, - maxPitch, maxPitch ),
				MathUtils.clamp( yaw, - maxYaw, maxYaw ),
				0,
				'YXZ'
			);

		}

		return headHandle;

	}

	function dispose() {

		for ( let i = 0; i < ownedGeometries.length; i ++ ) {

			ownedGeometries[ i ].dispose();

		}

		for ( let i = 0; i < ownedMaterials.length; i ++ ) {

			ownedMaterials[ i ].dispose();

		}

		ownedGeometries.length = 0;
		ownedMaterials.length = 0;

	}

	const face = {
		eyeL,
		eyeR,
		pupilL: null,
		pupilR: null,
		lidL: lidAssemblyL.lidPivot,
		lidR: lidAssemblyR.lidPivot,
		browL: lidAssemblyL.browPivot,
		browR: lidAssemblyR.browPivot,
		earL,
		earR,
		cheekL,
		cheekR,
		mouth: mouthGroup,
		upperLip,
		lowerLip,
		mouthInterior,
		eyePair: injectedEyePair
	};

	const headMetrics = {
		headHeight,
		headRadius: ry,
		headRadiusX: rx,
		headRadiusY: ry,
		headRadiusZ: rz,
		headCenterY,
		eyeY,
		eyeZ,
		eyeOffsetX,
		eyeRadius,
		noseTipZ: noseTipP.z + noseProtrude,
		earX: earPosL.x,
		earY: headCenterY + earPosL.y,
		earZ: earPosL.z
	};

	const headHandle = {
		group,
		headMesh,
		face,
		eyeAnchor,
		hairAnchor,
		accessoryAnchor,
		headRadius: ry,
		headMetrics,
		setExpression,
		setBlink,
		setMouthOpen,
		getExpressionState,
		lookAtTarget,
		dispose
	};

	_applyHeadExpression();
	return headHandle;

}

// =============================================================================
// MULTI-PART SCULPTED FOOTWEAR BUILDER (SOLE STRICTLY AT LOCAL y = -footHeight)
// =============================================================================

/**
 * Builds detailed multi-part shoes/sneakers/boots mounted in `foot` bone local space
 * with the bottom of the outsole strictly flush at `y = -footHeight` (world `y = 0`).
 *
 * @private
 * @param {string} style - Footwear variant (`sneaker`, `laceBoot`, `cuffedBoot`, `techBoot`, `loafer`, `oxford`).
 * @param {Object} m - Body metrics.
 * @param {Object} mats - Outfit materials (`shoe`, `sole`, `accent`, `trim`, `metal`, `inner`).
 * @param {number} sideSign - `+1` for Left, `-1` for Right.
 * @param {string} suffix - `'L'` or `'R'`.
 * @param {boolean} castShadow - Cast shadow flag.
 * @param {boolean} receiveShadow - Receive shadow flag.
 * @param {Array<BufferGeometry>} ownedGeometries - Disposal registry.
 * @return {Group} Multi-part footwear `Group`.
 */
function _buildMultiPartFootwear( style, m, mats, sideSign, suffix, castShadow, receiveShadow, ownedGeometries ) {

	const footGrp = new Group();
	footGrp.name = `Footwear_${ style }_${ suffix }`;

	const fh = m.footHeight;
	const shoeLen = m.shoeLen;
	const shoeW = m.shoeWidth;
	const ankleR = m.shinBotR;
	const zCenter = shoeLen * 0.22;

	const isBoot = style === 'laceBoot' || style === 'cuffedBoot' || style === 'techBoot';
	const isChunky = style === 'sneaker' || style === 'techBoot';
	const soleH = fh * ( isChunky ? 0.36 : 0.26 );
	const treadH = soleH * 0.34;
	const midSoleH = soleH - treadH;
	const upperH = fh - soleH;

	// 1. Dark rubber tread outsole strictly flush at y = -fh
	const treadGeo = new CylinderGeometry( shoeW * 0.98, shoeW * 1.04, treadH, 16 );
	treadGeo.scale( 1.0, 1.0, shoeLen / ( shoeW * 2.0 ) );
	const treadMesh = _createMesh( treadGeo, style === 'sneaker' ? mats.shoe : mats.sole, `ShoeTread${ suffix }`, castShadow, receiveShadow, ownedGeometries );
	treadMesh.position.set( 0, - fh + treadH * 0.5, zCenter );
	footGrp.add( treadMesh );

	// 2. Sculpted midsole wedge
	const midGeo = new CylinderGeometry( shoeW * 0.95, shoeW * 0.99, midSoleH, 16 );
	midGeo.scale( 1.0, 1.0, ( shoeLen * 0.98 ) / ( shoeW * 2.0 ) );
	const midMesh = _createMesh( midGeo, style === 'sneaker' ? mats.sole : mats.sole, `ShoeMidsole${ suffix }`, castShadow, receiveShadow, ownedGeometries );
	midMesh.position.set( 0, - fh + treadH + midSoleH * 0.5, zCenter );
	footGrp.add( midMesh );

	// 3. Sculpted shoe vamp / upper body
	const vampGeo = new SphereGeometry( 1, 16, 12, 0, TWO_PI, 0, Math.PI * 0.54 );
	vampGeo.scale( shoeW * 0.92, upperH * 1.24, shoeLen * 0.49 );
	const vampMesh = _createMesh( vampGeo, mats.shoe, `ShoeVamp${ suffix }`, castShadow, receiveShadow, ownedGeometries );
	vampMesh.position.set( 0, - fh + soleH * 0.90, zCenter );
	footGrp.add( vampMesh );

	// 4. Sculpted toe cap dome
	const toeGeo = new SphereGeometry( shoeW * 0.78, 14, 10, 0, TWO_PI, 0, Math.PI * 0.52 );
	toeGeo.scale( 1.04, ( upperH * 0.78 ) / ( shoeW * 0.78 ), 1.15 );
	const toeMat = style === 'sneaker' ? mats.sole : ( style === 'techBoot' ? mats.trim : mats.shoe );
	const toeMesh = _createMesh( toeGeo, toeMat, `ShoeToeCap${ suffix }`, castShadow, receiveShadow, ownedGeometries );
	toeMesh.position.set( 0, - fh + soleH * 0.92, zCenter + shoeLen * 0.24 );
	footGrp.add( toeMesh );

	// 5. Style-specific ankle collars, tongues, laces, buckles, and glowing vents
	if ( style === 'sneaker' ) {

		// Padded sneaker ankle collar + contrast tongue + side swoop + lace bars
		const collarGeo = new TorusGeometry( ankleR * 1.18, ankleR * 0.34, 8, 16 );
		collarGeo.rotateX( Math.PI / 2 );
		const collarMesh = _createMesh( collarGeo, mats.accent, `SneakerCollar${ suffix }`, castShadow, receiveShadow, ownedGeometries );
		collarMesh.position.set( 0, - fh * 0.08, - shoeLen * 0.04 );
		footGrp.add( collarMesh );

		const tongueGeo = new BoxGeometry( shoeW * 0.90, fh * 0.55, shoeW * 0.28 );
		const tongueMesh = _createMesh( tongueGeo, mats.sole, `SneakerTongue${ suffix }`, castShadow, receiveShadow, ownedGeometries );
		tongueMesh.position.set( 0, - fh * 0.14, shoeLen * 0.16 );
		tongueMesh.rotation.x = 0.48;
		footGrp.add( tongueMesh );

		for ( let l = 0; l < 3; l ++ ) {

			const laceGeo = new CylinderGeometry( shoeW * 0.075, shoeW * 0.075, shoeW * 0.96, 8 );
			laceGeo.rotateZ( Math.PI / 2 );
			const lace = _createMesh( laceGeo, mats.sole, `SneakerLace_${ l }_${ suffix }`, false, false, ownedGeometries );
			lace.position.set( 0, - fh + soleH + upperH * ( 0.85 - l * 0.18 ), zCenter + shoeLen * ( 0.02 + l * 0.09 ) );
			footGrp.add( lace );

		}

		const stripeGeo = new BoxGeometry( shoeW * 0.18, upperH * 0.36, shoeLen * 0.44 );
		const stripe = _createMesh( stripeGeo, mats.accent, `SneakerStripe${ suffix }`, false, receiveShadow, ownedGeometries );
		stripe.position.set( sideSign * shoeW * 0.86, - fh + soleH + upperH * 0.38, zCenter );
		footGrp.add( stripe );

	} else if ( isBoot ) {

		// Tall structured boot shaft rising smoothly over the ankle
		const shaftH = fh * ( style === 'cuffedBoot' ? 1.55 : 1.40 );
		const shaftGeo = _createOrganicLatheGeometry( [
			[ ankleR * 1.18, 0 ],
			[ ankleR * 1.12, shaftH * 0.45 ],
			[ ankleR * 1.24, shaftH ]
		], { segments: 18, scaleX: 1.0, scaleZ: 1.08 } );
		const shaft = _createMesh( shaftGeo, mats.shoe, `BootShaft${ suffix }`, castShadow, receiveShadow, ownedGeometries );
		shaft.position.set( 0, - fh * 0.35, - shoeLen * 0.02 );
		footGrp.add( shaft );

		if ( style === 'cuffedBoot' ) {

			// Folded adventurer leather cuff
			const cuffGeo = new TorusGeometry( ankleR * 1.22, ankleR * 0.32, 10, 18 );
			cuffGeo.rotateX( Math.PI / 2 );
			const cuff = _createMesh( cuffGeo, mats.accent, `BootCuff${ suffix }`, castShadow, receiveShadow, ownedGeometries );
			cuff.position.set( 0, - fh * 0.35 + shaftH * 0.92, - shoeLen * 0.02 );
			footGrp.add( cuff );

		} else if ( style === 'laceBoot' ) {

			// Lace bars + metallic ankle buckle
			for ( let l = 0; l < 4; l ++ ) {

				const laceGeo = new CylinderGeometry( ankleR * 0.08, ankleR * 0.08, ankleR * 1.15, 8 );
				laceGeo.rotateZ( Math.PI / 2 );
				const lace = _createMesh( laceGeo, mats.accent, `BootLace_${ l }_${ suffix }`, false, false, ownedGeometries );
				lace.position.set( 0, - fh * 0.10 + l * shaftH * 0.20, ankleR * 1.16 );
				footGrp.add( lace );

			}

			const buckleGeo = new BoxGeometry( ankleR * 0.38, ankleR * 0.42, ankleR * 0.24 );
			const buckle = _createMesh( buckleGeo, mats.metal, `BootBuckle${ suffix }`, false, false, ownedGeometries );
			buckle.position.set( sideSign * ankleR * 1.22, - fh * 0.35 + shaftH * 0.78, 0 );
			footGrp.add( buckle );

		} else {

			// Cyber tech boot glowing ankle conduit + heel stabilizer
			const glowBandGeo = new TorusGeometry( ankleR * 1.22, ankleR * 0.10, 8, 18 );
			glowBandGeo.rotateX( Math.PI / 2 );
			const glowBand = _createMesh( glowBandGeo, mats.emissiveAccent || mats.accent, `TechBootGlow${ suffix }`, false, false, ownedGeometries );
			glowBand.position.set( 0, - fh * 0.35 + shaftH * 0.80, - shoeLen * 0.02 );
			footGrp.add( glowBand );

		}

	} else {

		// Refined loafer / school oxford with clean saddle strap & crisp sock ankle
		const sockGeo = new CylinderGeometry( ankleR * 1.04, ankleR * 1.00, fh * 0.65, 14 );
		const sock = _createMesh( sockGeo, mats.inner, `AnkleSock${ suffix }`, castShadow, receiveShadow, ownedGeometries );
		sock.position.set( 0, fh * 0.08, 0 );
		footGrp.add( sock );

		const strapGeo = new BoxGeometry( shoeW * 1.65, upperH * 0.24, shoeLen * 0.16 );
		const strap = _createMesh( strapGeo, style === 'loafer' ? mats.accent : mats.trim, `ShoeStrap${ suffix }`, false, receiveShadow, ownedGeometries );
		strap.position.set( 0, - fh + soleH + upperH * 0.85, zCenter + shoeLen * 0.05 );
		footGrp.add( strap );

	}

	return footGrp;

}

// =============================================================================
// LAYERED 3D OUTFIT BUILDER (6 COMPLETE WARDROBE SETS)
// =============================================================================

/**
 * Computes normalized default body metrics for standalone `buildLayeredOutfit` calls
 * when a partial or omitted `bodyMetrics` object is passed.
 *
 * @private
 * @param {Object} [metrics={}] - Partial body metrics.
 * @param {(string|Object)} [archetype='ANIME_HERO'] - Fallback archetype.
 * @return {Object} Complete dimensional body metrics object.
 */
function _normalizeBodyMetrics( metrics = {}, archetype = 'ANIME_HERO' ) {

	const preset = _resolveArchetype( archetype );
	const p = preset.proportions;
	const H = ( typeof metrics.height === 'number' && metrics.height > 0 ) ? metrics.height : preset.defaultHeight;
	const thick = p.limbThickness;

	const footHeight = metrics.footHeight ?? p.footHeight * H;
	const shinLen = metrics.shinLen ?? p.shinLength * H;
	const thighLen = metrics.thighLen ?? p.thighLength * H;
	const hipsY = metrics.hipsY ?? ( footHeight + shinLen + thighLen );
	const pelvisToSpine = metrics.pelvisToSpine ?? p.pelvisToSpine * H;
	const spineLen = metrics.spineLen ?? p.spineLength * H;
	const chestLen = metrics.chestLen ?? p.chestLength * H;
	const neckLen = metrics.neckLen ?? p.neckLength * H;

	const hipHalfWidth = metrics.hipHalfWidth ?? p.hipHalfWidth * H;
	const clavicleX = metrics.clavicleX ?? p.clavicleX * H;
	const shoulderHalfWidth = metrics.shoulderHalfWidth ?? p.shoulderHalfWidth * H;
	const shoulderY = metrics.shoulderY ?? chestLen * 0.86;
	const upperArmLen = metrics.upperArmLen ?? p.upperArmLength * H;
	const forearmLen = metrics.forearmLen ?? p.forearmLength * H;

	const chestRadiusX = metrics.chestRadiusX ?? p.chestRadiusX * H;
	const chestRadiusZ = metrics.chestRadiusZ ?? p.chestRadiusZ * H;
	const waistRadiusX = metrics.waistRadiusX ?? p.waistRadiusX * H;
	const waistRadiusZ = metrics.waistRadiusZ ?? p.waistRadiusZ * H;
	const pelvisRadiusX = metrics.pelvisRadiusX ?? p.pelvisRadiusX * H;
	const pelvisRadiusZ = metrics.pelvisRadiusZ ?? p.pelvisRadiusZ * H;
	const neckRadius = metrics.neckRadius ?? chestRadiusX * 0.34;

	const upperArmTopR = metrics.upperArmTopR ?? 0.028 * H * thick;
	const upperArmBotR = metrics.upperArmBotR ?? 0.023 * H * thick;
	const forearmTopR = metrics.forearmTopR ?? 0.023 * H * thick;
	const forearmBotR = metrics.forearmBotR ?? 0.017 * H * thick;

	const thighTopR = metrics.thighTopR ?? 0.044 * H * thick;
	const thighBotR = metrics.thighBotR ?? 0.030 * H * thick;
	const shinTopR = metrics.shinTopR ?? 0.030 * H * thick;
	const shinBotR = metrics.shinBotR ?? 0.021 * H * thick;

	const shoeLen = metrics.shoeLen ?? Math.max( footHeight * 2.25, 0.115 * H );
	const shoeWidth = metrics.shoeWidth ?? Math.max( shinBotR * 1.65, 0.038 * H );

	return {
		height: H,
		footHeight,
		shinLen,
		thighLen,
		hipsY,
		pelvisToSpine,
		spineLen,
		chestLen,
		neckLen,
		hipHalfWidth,
		clavicleX,
		shoulderHalfWidth,
		shoulderY,
		upperArmLen,
		forearmLen,
		chestRadiusX,
		chestRadiusZ,
		waistRadiusX,
		waistRadiusZ,
		pelvisRadiusX,
		pelvisRadiusZ,
		neckRadius,
		upperArmTopR,
		upperArmBotR,
		forearmTopR,
		forearmBotR,
		thighTopR,
		thighBotR,
		shinTopR,
		shinBotR,
		shoeLen,
		shoeWidth
	};

}

/**
 * Builds a complete dimensional layered 3D outfit mapped cleanly onto the character's
 * bone slots (`chest`, `spine`, `hips`, `shoulderL/R`, `upperArmL/R`, `forearmL/R`,
 * `thighL/R`, `shinL/R`, `footL/R`) with custom color palette and material overrides.
 *
 * Works both standalone (all bone groups arranged in rest pose inside `group`) and
 * bone-mounted (pass `options.bones` or call `outfit.attachToBones( bones )`).
 *
 * @param {(string|Object)} [outfitName='STREETWEAR_HOODIE'] - Key from {@link OUTFIT_PRESETS}.
 * @param {Object} [bodyMetrics={}] - Character dimensional metrics (auto-populated if omitted).
 * @param {Object} [options={}] - Styling, palette, material, and mounting options.
 * @param {Object} [options.palette={}] - Color overrides `{ primary, secondary, inner, accent, trim, metal, shoe, sole }`.
 * @param {Object} [options.colors={}] - Alias for `options.palette`.
 * @param {Object} [options.materials={}] - Custom material overrides.
 * @param {('slacks'|'skirt')} [options.bottomStyle='slacks'] - School uniform bottom variant.
 * @param {('tie'|'ribbon')} [options.tieStyle='tie'] - School uniform neckwear variant.
 * @param {?Object} [options.bones=null] - Optional bone map to mount garment groups immediately.
 * @param {boolean} [options.castShadow=true] - Cast shadow flag.
 * @param {boolean} [options.receiveShadow=true] - Receive shadow flag.
 * @return {{
 *   preset: string,
 *   group: Group,
 *   boneGroups: Object<string, Group>,
 *   materials: Object<string, Material>,
 *   attachToBones: Function,
 *   dispose: Function
 * }} Layered 3D outfit handle.
 */
export function buildLayeredOutfit( outfitName = 'STREETWEAR_HOODIE', bodyMetrics = {}, options = {} ) {

	const opts = options || {};
	const preset = _resolveOutfitPreset( outfitName );
	const m = _normalizeBodyMetrics( bodyMetrics, opts.archetype );
	const H = m.height;

	const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
	const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;
	const palOv = { ...( opts.colors || {} ), ...( opts.palette || {} ) };
	const customMats = opts.materials || {};

	const ownedGeometries = [];
	const ownedMaterials = [];

	const pCol = ( key ) => _resolveColor( palOv[ key ], preset.palette[ key ] );
	const isCyber = preset.id === 'CYBER_TECHWEAR';
	const isLeatherPrimary = preset.id === 'ANIME_JACKET' || preset.id === 'CYBER_TECHWEAR';

	const mats = {
		primary: _resolveMaterial( 'outfitPrimary', customMats, {
			color: pCol( 'primary' ),
			roughness: isLeatherPrimary ? 0.48 : 0.78,
			metalness: isLeatherPrimary ? 0.10 : 0.03,
			side: DoubleSide
		}, ownedMaterials ),
		secondary: _resolveMaterial( 'outfitSecondary', customMats, {
			color: pCol( 'secondary' ),
			roughness: 0.76,
			metalness: 0.04,
			side: DoubleSide
		}, ownedMaterials ),
		inner: _resolveMaterial( 'outfitInner', customMats, {
			color: pCol( 'inner' ),
			roughness: 0.82,
			metalness: 0.02
		}, ownedMaterials ),
		accent: _resolveMaterial( 'outfitAccent', customMats, {
			color: pCol( 'accent' ),
			roughness: preset.id === 'ADVENTURER_TUNIC' ? 0.50 : 0.62,
			metalness: 0.06,
			side: DoubleSide
		}, ownedMaterials ),
		trim: _resolveMaterial( 'outfitTrim', customMats, {
			color: pCol( 'trim' ),
			roughness: 0.54,
			metalness: 0.08,
			side: DoubleSide
		}, ownedMaterials ),
		metal: _resolveMaterial( 'outfitMetal', customMats, {
			color: pCol( 'metal' ),
			roughness: 0.24,
			metalness: 0.84
		}, ownedMaterials ),
		shoe: _resolveMaterial( 'shoe', customMats, {
			color: pCol( 'shoe' ),
			roughness: preset.id === 'SCHOOL_UNIFORM' ? 0.28 : 0.48,
			metalness: 0.08
		}, ownedMaterials ),
		sole: _resolveMaterial( 'sole', customMats, {
			color: pCol( 'sole' ),
			roughness: 0.72,
			metalness: 0.02
		}, ownedMaterials ),
		emissiveAccent: isCyber
			? _resolveMaterial( 'cyberGlow', customMats, {
				color: pCol( 'accent' ),
				emissive: pCol( 'accent' ),
				emissiveIntensity: 1.35,
				roughness: 0.22,
				metalness: 0.20
			}, ownedMaterials )
			: null
	};

	const boneNames = [
		'hips', 'spine', 'chest',
		'shoulderL', 'upperArmL', 'forearmL',
		'shoulderR', 'upperArmR', 'forearmR',
		'thighL', 'shinL', 'footL',
		'thighR', 'shinR', 'footR'
	];

	const group = new Group();
	group.name = `LayeredOutfit_${ preset.id }`;

	const boneGroups = {};

	for ( let i = 0; i < boneNames.length; i ++ ) {

		const bn = boneNames[ i ];
		const bg = new Group();
		bg.name = `OutfitSlot_${ bn }`;
		boneGroups[ bn ] = bg;
		group.add( bg );

	}

	// Rest world offsets for standalone preview when not attached to bones
	const restOffsets = {
		hips: [ 0, m.hipsY, 0 ],
		spine: [ 0, m.hipsY + m.pelvisToSpine, 0 ],
		chest: [ 0, m.hipsY + m.pelvisToSpine + m.spineLen, 0 ],
		shoulderL: [ m.clavicleX, m.hipsY + m.pelvisToSpine + m.spineLen + m.shoulderY, 0 ],
		upperArmL: [ m.shoulderHalfWidth, m.hipsY + m.pelvisToSpine + m.spineLen + m.shoulderY, 0 ],
		forearmL: [ m.shoulderHalfWidth, m.hipsY + m.pelvisToSpine + m.spineLen + m.shoulderY - m.upperArmLen, 0 ],
		shoulderR: [ - m.clavicleX, m.hipsY + m.pelvisToSpine + m.spineLen + m.shoulderY, 0 ],
		upperArmR: [ - m.shoulderHalfWidth, m.hipsY + m.pelvisToSpine + m.spineLen + m.shoulderY, 0 ],
		forearmR: [ - m.shoulderHalfWidth, m.hipsY + m.pelvisToSpine + m.spineLen + m.shoulderY - m.upperArmLen, 0 ],
		thighL: [ m.hipHalfWidth, m.hipsY, 0 ],
		shinL: [ m.hipHalfWidth, m.hipsY - m.thighLen, 0 ],
		footL: [ m.hipHalfWidth, m.footHeight, 0 ],
		thighR: [ - m.hipHalfWidth, m.hipsY, 0 ],
		shinR: [ - m.hipHalfWidth, m.hipsY - m.thighLen, 0 ],
		footR: [ - m.hipHalfWidth, m.footHeight, 0 ]
	};

	const padIn = 0.004 * H;
	const padOut = 0.011 * H;
	const zRatioChest = m.chestRadiusZ / m.chestRadiusX;
	const zRatioWaist = m.waistRadiusZ / m.waistRadiusX;
	const zRatioPelvis = m.pelvisRadiusZ / m.pelvisRadiusX;
	const midTorsoR = MathUtils.lerp( m.waistRadiusX, m.chestRadiusX, 0.45 );

	// Helper: build full or cuffed garment sleeves on both arms
	const addSleeves = ( matUpper, matLower, matCuff, sleeveType = 'full' ) => {

		for ( let side = - 1; side <= 1; side += 2 ) {

			const suf = side > 0 ? 'L' : 'R';
			const upGrp = boneGroups[ `upperArm${ suf }` ];
			const loGrp = boneGroups[ `forearm${ suf }` ];

			const upPad = sleeveType === 'hoodie' ? padOut * 1.25 : padOut * 0.72;
			const upCapGeo = new SphereGeometry( m.upperArmTopR + upPad, 14, 12 );
			const upCap = _createMesh( upCapGeo, matUpper, `SleeveShoulderCap${ suf }`, castShadow, receiveShadow, ownedGeometries );
			upGrp.add( upCap );

			const upGeo = _createOrganicLatheGeometry( [
				[ m.upperArmBotR + upPad * 0.92, - m.upperArmLen ],
				[ MathUtils.lerp( m.upperArmBotR, m.upperArmTopR, 0.55 ) + upPad * 1.06, - m.upperArmLen * 0.48 ],
				[ m.upperArmTopR + upPad, 0 ]
			], { segments: 16 } );
			const upMesh = _createMesh( upGeo, matUpper, `SleeveUpper${ suf }`, castShadow, receiveShadow, ownedGeometries );
			upGrp.add( upMesh );

			if ( sleeveType === 'rolled' ) {

				// Mid-forearm tailored sleeve + thick rolled-up fabric cuff exposing lower forearm skin
				const halfLen = m.forearmLen * 0.46;
				const elbowCap = _createMesh( new SphereGeometry( m.forearmTopR + upPad * 0.85, 12, 10 ), matLower, `SleeveElbow${ suf }`, castShadow, receiveShadow, ownedGeometries );
				loGrp.add( elbowCap );

				const loGeo = _createOrganicLatheGeometry( [
					[ MathUtils.lerp( m.forearmTopR, m.forearmBotR, 0.45 ) + upPad * 0.85, - halfLen ],
					[ m.forearmTopR + upPad * 0.88, 0 ]
				], { segments: 16 } );
				loGrp.add( _createMesh( loGeo, matLower, `SleeveRolledUpper${ suf }`, castShadow, receiveShadow, ownedGeometries ) );

				const rollGeo = new TorusGeometry( MathUtils.lerp( m.forearmTopR, m.forearmBotR, 0.45 ) + upPad * 0.96, upPad * 0.82, 8, 16 );
				rollGeo.rotateX( Math.PI / 2 );
				const rollMesh = _createMesh( rollGeo, matCuff, `SleeveRolledCuff${ suf }`, castShadow, receiveShadow, ownedGeometries );
				rollMesh.position.set( 0, - halfLen, 0 );
				loGrp.add( rollMesh );

			} else if ( sleeveType === 'bracer' ) {

				// Sleeveless/short tech sleeve + armored cyber forearm bracer
				const elbowCap = _createMesh( new SphereGeometry( m.forearmTopR + padIn, 12, 10 ), mats.inner, `TechElbow${ suf }`, castShadow, receiveShadow, ownedGeometries );
				loGrp.add( elbowCap );

				const baseSleeveGeo = _createOrganicLatheGeometry( [
					[ m.forearmBotR + padIn * 0.9, - m.forearmLen * 0.92 ],
					[ m.forearmTopR + padIn, 0 ]
				], { segments: 14 } );
				loGrp.add( _createMesh( baseSleeveGeo, mats.inner, `TechUndersleeve${ suf }`, castShadow, receiveShadow, ownedGeometries ) );

				const bracerGeo = _createOrganicLatheGeometry( [
					[ m.forearmBotR + padOut * 0.95, - m.forearmLen * 0.92 ],
					[ MathUtils.lerp( m.forearmBotR, m.forearmTopR, 0.48 ) + padOut * 1.12, - m.forearmLen * 0.56 ],
					[ MathUtils.lerp( m.forearmBotR, m.forearmTopR, 0.72 ) + padOut * 1.05, - m.forearmLen * 0.24 ]
				], { segments: 14, scaleX: 1.06, scaleZ: 1.12 } );
				loGrp.add( _createMesh( bracerGeo, matLower, `CyberBracer${ suf }`, castShadow, receiveShadow, ownedGeometries ) );

				const glowStripGeo = new BoxGeometry( m.forearmBotR * 0.32, m.forearmLen * 0.46, m.forearmBotR * 0.26 );
				const glowStrip = _createMesh( glowStripGeo, mats.emissiveAccent || mats.accent, `CyberBracerGlow${ suf }`, false, false, ownedGeometries );
				glowStrip.position.set( side * ( m.forearmTopR + padOut * 0.98 ), - m.forearmLen * 0.58, 0 );
				loGrp.add( glowStrip );

			} else {

				// Full-length sleeve with distinct wrist cuff or flared adventurer gauntlet
				const elbowCap = _createMesh( new SphereGeometry( m.forearmTopR + upPad * 0.88, 12, 10 ), matLower, `SleeveElbow${ suf }`, castShadow, receiveShadow, ownedGeometries );
				loGrp.add( elbowCap );

				const wristFlare = sleeveType === 'gauntlet' ? upPad * 1.45 : upPad * 0.72;
				const loGeo = _createOrganicLatheGeometry( [
					[ m.forearmBotR + wristFlare * 0.85, - m.forearmLen * 0.92 ],
					[ MathUtils.lerp( m.forearmBotR, m.forearmTopR, 0.50 ) + upPad * 0.95, - m.forearmLen * 0.45 ],
					[ m.forearmTopR + upPad * 0.90, 0 ]
				], { segments: 16 } );
				loGrp.add( _createMesh( loGeo, matLower, `SleeveForearm${ suf }`, castShadow, receiveShadow, ownedGeometries ) );

				if ( sleeveType === 'gauntlet' ) {

					const gauntGeo = _createOrganicLatheGeometry( [
						[ m.forearmBotR + upPad * 0.95, - m.forearmLen * 0.92 ],
						[ m.forearmBotR + upPad * 1.15, - m.forearmLen * 0.55 ],
						[ m.forearmTopR + upPad * 1.42, - m.forearmLen * 0.30 ]
					], { segments: 16 } );
					loGrp.add( _createMesh( gauntGeo, matCuff, `GauntletCuff${ suf }`, castShadow, receiveShadow, ownedGeometries ) );

				} else {

					const cuffGeo = new CylinderGeometry( m.forearmBotR + upPad * 0.92, m.forearmBotR + upPad * 0.72, m.forearmLen * 0.22, 16 );
					const cuff = _createMesh( cuffGeo, matCuff, `SleeveCuff${ suf }`, castShadow, receiveShadow, ownedGeometries );
					cuff.position.set( 0, - m.forearmLen * 0.84, 0 );
					loGrp.add( cuff );

				}

			}

		}

	};

	// Helper: build trousers / joggers / chinos / tech pants on hips + legs
	const addTrousers = ( matPants, styleType = 'tapered' ) => {

		const hipPad = styleType === 'relaxed' ? padOut * 1.05 : padIn * 1.5;

		const pelvisShellGeo = _createOrganicLatheGeometry( [
			[ m.pelvisRadiusX * 0.78 + hipPad, - m.pelvisToSpine * 0.32 ],
			[ m.pelvisRadiusX + hipPad, m.pelvisToSpine * 0.25 ],
			[ m.waistRadiusX + hipPad * 0.95, m.pelvisToSpine * 1.02 ]
		], { segments: 20, scaleX: 1.02, scaleZ: zRatioPelvis } );
		boneGroups.hips.add( _createMesh( pelvisShellGeo, matPants, 'PantsPelvis', castShadow, receiveShadow, ownedGeometries ) );

		const thighPad = styleType === 'relaxed' ? padOut * 1.12 : padIn * 1.45;
		const shinPad = styleType === 'relaxed' ? padOut * 0.92 : padIn * 1.35;

		for ( let side = - 1; side <= 1; side += 2 ) {

			const suf = side > 0 ? 'L' : 'R';
			const thGrp = boneGroups[ `thigh${ suf }` ];
			const shGrp = boneGroups[ `shin${ suf }` ];

			thGrp.add( _createMesh( new SphereGeometry( m.thighTopR + thighPad, 14, 12 ), matPants, `PantsHipCap${ suf }`, castShadow, receiveShadow, ownedGeometries ) );

			const thGeo = _createOrganicLatheGeometry( [
				[ m.thighBotR + thighPad * 0.88, - m.thighLen ],
				[ MathUtils.lerp( m.thighBotR, m.thighTopR, 0.55 ) + thighPad * 1.05, - m.thighLen * 0.45 ],
				[ m.thighTopR + thighPad, 0 ]
			], { segments: 18 } );
			thGrp.add( _createMesh( thGeo, matPants, `PantsThigh${ suf }`, castShadow, receiveShadow, ownedGeometries ) );

			shGrp.add( _createMesh( new SphereGeometry( m.shinTopR + shinPad, 14, 10 ), matPants, `PantsKneeCap${ suf }`, castShadow, receiveShadow, ownedGeometries ) );

			const shGeo = _createOrganicLatheGeometry( [
				[ m.shinBotR + shinPad * 0.80, - m.shinLen * 0.95 ],
				[ MathUtils.lerp( m.shinBotR, m.shinTopR, 0.62 ) + shinPad * 1.02, - m.shinLen * 0.36 ],
				[ m.shinTopR + shinPad, 0 ]
			], { segments: 18 } );
			shGrp.add( _createMesh( shGeo, matPants, `PantsShin${ suf }`, castShadow, receiveShadow, ownedGeometries ) );

			if ( styleType === 'relaxed' ) {

				const ankleCuffGeo = new TorusGeometry( m.shinBotR + shinPad * 0.82, shinPad * 0.58, 8, 16 );
				ankleCuffGeo.rotateX( Math.PI / 2 );
				const ankleCuff = _createMesh( ankleCuffGeo, mats.trim, `JoggerCuff${ suf }`, castShadow, receiveShadow, ownedGeometries );
				ankleCuff.position.set( 0, - m.shinLen * 0.92, 0 );
				shGrp.add( ankleCuff );

			} else if ( styleType === 'cyber' ) {

				// Sculpted tactical knee armor plate & glowing cyber calf strip
				const kneeGuardGeo = new SphereGeometry( m.shinTopR * 1.12, 12, 10, - Math.PI * 0.38, Math.PI * 0.76, Math.PI * 0.20, Math.PI * 0.55 );
				const kneeGuard = _createMesh( kneeGuardGeo, mats.primary, `CyberKneePad${ suf }`, castShadow, receiveShadow, ownedGeometries );
				kneeGuard.position.set( 0, - m.shinLen * 0.02, m.shinTopR * 0.42 );
				shGrp.add( kneeGuard );

				const thighStrapGeo = new TorusGeometry( MathUtils.lerp( m.thighBotR, m.thighTopR, 0.55 ) + thighPad * 1.06, 0.005 * H, 6, 16 );
				thighStrapGeo.rotateX( Math.PI / 2 );
				const strap = _createMesh( thighStrapGeo, mats.trim, `CyberThighStrap${ suf }`, false, false, ownedGeometries );
				strap.position.set( 0, - m.thighLen * 0.48, 0 );
				thGrp.add( strap );

			}

		}

	};

	// Helper: sculpted waist belt + gleaming metallic buckle
	const addWaistBelt = ( matBelt, matBuckle, yOffset = m.pelvisToSpine * 0.92 ) => {

		const beltH = Math.max( 0.022 * H, m.pelvisToSpine * 0.52 );
		const beltGeo = new CylinderGeometry( m.waistRadiusX + padOut * 0.95, m.waistRadiusX + padOut * 0.98, beltH, 24 );
		beltGeo.scale( 1.02, 1.0, zRatioWaist * 1.04 );
		const beltMesh = _createMesh( beltGeo, matBelt, 'WaistBeltBand', castShadow, receiveShadow, ownedGeometries );
		beltMesh.position.set( 0, yOffset, 0 );
		boneGroups.hips.add( beltMesh );

		const buckleW = beltH * 1.38;
		const buckleGeo = new BoxGeometry( buckleW, beltH * 1.18, beltH * 0.42 );
		const buckle = _createMesh( buckleGeo, matBuckle, 'WaistBeltBuckle', castShadow, receiveShadow, ownedGeometries );
		buckle.position.set( 0, yOffset, ( m.waistRadiusX + padOut * 0.98 ) * zRatioWaist * 1.04 );
		boneGroups.hips.add( buckle );

	};

	// -------------------------------------------------------------------------
	// Construct Specific Layered 3D Outfit Pieces per Preset
	// -------------------------------------------------------------------------

	if ( preset.id === 'STREETWEAR_HOODIE' ) {

		// Layered white inner tee hem peeking below the hoodie rib!
		const innerHemGeo = _createOrganicLatheGeometry( [
			[ m.pelvisRadiusX + padIn * 1.8, - m.pelvisToSpine * 0.15 ],
			[ m.waistRadiusX + padIn * 1.6, m.pelvisToSpine * 0.95 ]
		], { segments: 22, scaleX: 1.03, scaleZ: zRatioPelvis } );
		boneGroups.hips.add( _createMesh( innerHemGeo, mats.inner, 'HoodieInnerTeeHem', castShadow, receiveShadow, ownedGeometries ) );

		// Sculpted relaxed hoodie waist & ribbed bottom hem band
		const hoodieWaistGeo = _createOrganicLatheGeometry( [
			[ m.waistRadiusX + padOut * 1.15, - m.spineLen * 0.08 ],
			[ m.waistRadiusX + padOut * 1.55, m.spineLen * 0.25 ],
			[ midTorsoR + padOut * 1.38, m.spineLen * 1.08 ]
		], { segments: 24, scaleX: 1.04, scaleZ: zRatioWaist * 1.06 } );
		boneGroups.spine.add( _createMesh( hoodieWaistGeo, mats.primary, 'HoodieWaistTorso', castShadow, receiveShadow, ownedGeometries ) );

		const ribHemGeo = new TorusGeometry( m.waistRadiusX + padOut * 1.15, 0.011 * H, 8, 24 );
		ribHemGeo.rotateX( Math.PI / 2 );
		ribHemGeo.scale( 1.03, 1.0, zRatioWaist * 1.05 );
		const ribHem = _createMesh( ribHemGeo, mats.trim, 'HoodieRibbedHem', castShadow, receiveShadow, ownedGeometries );
		ribHem.position.set( 0, - m.spineLen * 0.06, 0 );
		boneGroups.spine.add( ribHem );

		// Upper hoodie chest shell + smooth shoulder yoke covering clavicles cleanly
		const hoodieChestGeo = _createOrganicLatheGeometry( [
			[ midTorsoR + padOut * 1.32, - m.chestLen * 0.06 ],
			[ m.chestRadiusX + padOut * 1.28, m.chestLen * 0.56 ],
			[ m.chestRadiusX + padOut * 1.18, m.chestLen * 0.88 ],
			[ m.neckRadius * 1.48, m.chestLen * 1.06 ]
		], { segments: 24, scaleX: 1.08, scaleZ: zRatioChest * 1.10 } );
		boneGroups.chest.add( _createMesh( hoodieChestGeo, mats.primary, 'HoodieChestShell', castShadow, receiveShadow, ownedGeometries ) );

		const hoodieYokeGeo = new SphereGeometry( m.chestRadiusX + padOut * 1.22, 20, 12 );
		hoodieYokeGeo.scale( 1.12, 0.36, zRatioChest * 1.08 );
		const hoodieYoke = _createMesh( hoodieYokeGeo, mats.primary, 'HoodieShoulderYoke', castShadow, receiveShadow, ownedGeometries );
		hoodieYoke.position.set( 0, m.chestLen * 0.88, 0 );
		boneGroups.chest.add( hoodieYoke );

		// Dimensional front kangaroo pocket
		const pocketW = m.waistRadiusX * 1.38;
		const pocketH = m.spineLen * 0.86;
		const pocketZ = ( m.waistRadiusX + padOut * 1.48 ) * zRatioWaist * 1.05;
		const pocketGeo = new BoxGeometry( pocketW, pocketH, 0.016 * H );
		const pocketMesh = _createMesh( pocketGeo, mats.primary, 'HoodieKangarooPocket', castShadow, receiveShadow, ownedGeometries );
		pocketMesh.position.set( 0, m.spineLen * 0.42, pocketZ );
		boneGroups.spine.add( pocketMesh );

		const pocketTrimGeo = new BoxGeometry( pocketW * 1.02, 0.008 * H, 0.018 * H );
		const pocketTrim = _createMesh( pocketTrimGeo, mats.accent, 'HoodiePocketTrim', false, receiveShadow, ownedGeometries );
		pocketTrim.position.set( 0, m.spineLen * 0.42 + pocketH * 0.46, pocketZ );
		boneGroups.spine.add( pocketTrim );

		// Dimensional folded 3D hood & layered cowl collar behind neck/shoulders
		const cowlGeo = new TorusGeometry( m.neckRadius * 1.42, m.neckRadius * 0.46, 10, 22 );
		cowlGeo.rotateX( Math.PI / 2 + 0.14 );
		cowlGeo.scale( 1.08, 1.0, 1.12 );
		const cowl = _createMesh( cowlGeo, mats.primary, 'HoodieCowlCollar', castShadow, receiveShadow, ownedGeometries );
		cowl.position.set( 0, m.chestLen * 1.02, - m.neckRadius * 0.10 );
		boneGroups.chest.add( cowl );

		const foldedHoodGeo = new SphereGeometry( m.chestRadiusX * 0.62, 16, 12, 0, TWO_PI, 0, Math.PI * 0.62 );
		foldedHoodGeo.scale( 1.18, 0.68, 0.94 );
		const foldedHood = _createMesh( foldedHoodGeo, mats.primary, 'HoodieFoldedBackHood', castShadow, receiveShadow, ownedGeometries );
		foldedHood.position.set( 0, m.chestLen * 0.90, - m.chestRadiusZ * 0.96 );
		foldedHood.rotation.x = - 1.15;
		boneGroups.chest.add( foldedHood );

		const hoodLinerGeo = new TorusGeometry( m.chestRadiusX * 0.44, 0.008 * H, 8, 18 );
		hoodLinerGeo.rotateX( 0.42 );
		const hoodLiner = _createMesh( hoodLinerGeo, mats.accent, 'HoodieInnerLinerRim', false, receiveShadow, ownedGeometries );
		hoodLiner.position.set( 0, m.chestLen * 0.98, - m.chestRadiusZ * 0.72 );
		boneGroups.chest.add( hoodLiner );

		// Hanging hoodie drawstrings with metallic aglet tips!
		const stringZ = ( m.chestRadiusX + padOut * 1.25 ) * zRatioChest * 1.08;

		for ( let side = - 1; side <= 1; side += 2 ) {

			const suf = side > 0 ? 'L' : 'R';
			const sx = side * m.neckRadius * 0.65;
			const cordPts = [
				[ sx, m.chestLen * 0.96, stringZ * 0.78 ],
				[ sx * 1.12, m.chestLen * 0.68, stringZ + 0.008 * H ],
				[ sx * 1.05 + side * 0.006 * H, m.chestLen * 0.34, stringZ + 0.005 * H ],
				[ sx * 1.18, m.chestLen * 0.10, stringZ ]
			];
			const cordGeo = _createTaperedTubeGeometry( cordPts, 0.0038 * H, 12, 6, 1.0, 0.95 );
			boneGroups.chest.add( _createMesh( cordGeo, mats.trim, `HoodieDrawstring${ suf }`, false, false, ownedGeometries ) );

			const agletGeo = new CylinderGeometry( 0.0044 * H, 0.0040 * H, 0.016 * H, 8 );
			const aglet = _createMesh( agletGeo, mats.metal, `HoodieAglet${ suf }`, false, false, ownedGeometries );
			aglet.position.set( sx * 1.18, m.chestLen * 0.07, stringZ );
			boneGroups.chest.add( aglet );

		}

		addSleeves( mats.primary, mats.primary, mats.trim, 'hoodie' );
		addTrousers( mats.secondary, 'relaxed' );

	} else if ( preset.id === 'ANIME_JACKET' ) {

		// Inner contrast fitted tee visible through open front lapels!
		const teeWaistGeo = _createOrganicLatheGeometry( [
			[ m.waistRadiusX + padIn, - m.spineLen * 0.12 ],
			[ midTorsoR + padIn, m.spineLen * 1.05 ]
		], { segments: 20, scaleX: 1.02, scaleZ: zRatioWaist } );
		boneGroups.spine.add( _createMesh( teeWaistGeo, mats.inner, 'JacketInnerTeeWaist', castShadow, receiveShadow, ownedGeometries ) );

		const teeChestGeo = _createOrganicLatheGeometry( [
			[ midTorsoR + padIn, - m.chestLen * 0.04 ],
			[ m.chestRadiusX + padIn, m.chestLen * 0.62 ],
			[ m.neckRadius * 1.24, m.chestLen * 1.02 ]
		], { segments: 20, scaleX: 1.03, scaleZ: zRatioChest } );
		boneGroups.chest.add( _createMesh( teeChestGeo, mats.inner, 'JacketInnerTeeChest', castShadow, receiveShadow, ownedGeometries ) );

		// Open cropped bomber/techwear jacket shell (genuine open front showing inner contrast tee!)
		const jacketWaistGeo = _createOpenFrontShellGeometry( [
			[ m.waistRadiusX + padOut * 1.25, m.spineLen * 0.12 ],
			[ midTorsoR + padOut * 1.30, m.spineLen * 1.06 ]
		], 0.42, 1.06, zRatioWaist * 1.08 );
		boneGroups.spine.add( _createMesh( jacketWaistGeo, mats.primary, 'AnimeJacketWaistOpen', castShadow, receiveShadow, ownedGeometries ) );

		const jacketChestGeo = _createOpenFrontShellGeometry( [
			[ midTorsoR + padOut * 1.30, - m.chestLen * 0.05 ],
			[ m.chestRadiusX + padOut * 1.35, m.chestLen * 0.60 ],
			[ m.chestRadiusX + padOut * 1.12, m.chestLen * 0.90 ],
			[ m.neckRadius * 1.48, m.chestLen * 1.04 ]
		], 0.44, 1.08, zRatioChest * 1.10 );
		boneGroups.chest.add( _createMesh( jacketChestGeo, mats.primary, 'AnimeJacketChestOpen', castShadow, receiveShadow, ownedGeometries ) );

		// Real 3D standing collar wrapping back & sides of neck
		const standCollarGeo = _createOpenFrontShellGeometry( [
			[ m.neckRadius * 1.42, m.chestLen * 0.95 ],
			[ m.neckRadius * 1.56, m.chestLen * 1.26 ],
			[ m.neckRadius * 1.62, m.chestLen * 1.42 ]
		], 0.56, 1.08, 1.10, 20 );
		boneGroups.chest.add( _createMesh( standCollarGeo, mats.trim, 'AnimeStandingCollar', castShadow, receiveShadow, ownedGeometries ) );

		// Sculpted open front lapels + zipper metallic piping
		const lapelZ = ( m.chestRadiusX + padOut * 1.35 ) * zRatioChest * 1.06;

		for ( let side = - 1; side <= 1; side += 2 ) {

			const suf = side > 0 ? 'L' : 'R';
			const lapelGeo = new BoxGeometry( m.chestRadiusX * 0.24, m.chestLen * 0.86, 0.012 * H );
			const lapel = _createMesh( lapelGeo, mats.trim, `JacketLapel${ suf }`, castShadow, receiveShadow, ownedGeometries );
			lapel.position.set( side * m.chestRadiusX * 0.44, m.chestLen * 0.52, lapelZ );
			lapel.rotation.set( - 0.06, side * 0.34, - side * 0.10 );
			boneGroups.chest.add( lapel );

			const zipGeo = new BoxGeometry( 0.006 * H, m.chestLen * 0.88, 0.008 * H );
			const zip = _createMesh( zipGeo, mats.metal, `JacketZipTrack${ suf }`, false, false, ownedGeometries );
			zip.position.set( side * m.chestRadiusX * 0.34, m.chestLen * 0.50, lapelZ + 0.005 * H );
			boneGroups.chest.add( zip );

		}

		// Accent shoulder patches
		for ( let side = - 1; side <= 1; side += 2 ) {

			const patchGeo = new BoxGeometry( m.chestRadiusX * 0.38, 0.016 * H, m.chestRadiusZ * 0.52 );
			const patch = _createMesh( patchGeo, mats.accent, `JacketShoulderPatch${ side > 0 ? 'L' : 'R' }`, castShadow, receiveShadow, ownedGeometries );
			patch.position.set( side * m.chestRadiusX * 0.84, m.chestLen * 0.94, 0 );
			patch.rotation.z = - side * 0.22;
			boneGroups.chest.add( patch );

		}

		addWaistBelt( mats.trim, mats.metal );
		addSleeves( mats.primary, mats.primary, mats.accent, 'full' );
		addTrousers( mats.secondary, 'tapered' );

	} else if ( preset.id === 'ADVENTURER_TUNIC' ) {

		// Layered inner linen tunic collar + sculpted adventurer tunic torso
		const collarGeo = new TorusGeometry( m.neckRadius * 1.32, 0.011 * H, 8, 20 );
		collarGeo.rotateX( Math.PI / 2 );
		const collar = _createMesh( collarGeo, mats.inner, 'TunicInnerCollar', castShadow, receiveShadow, ownedGeometries );
		collar.position.set( 0, m.chestLen * 1.02, 0 );
		boneGroups.chest.add( collar );

		const tunicChestGeo = _createOrganicLatheGeometry( [
			[ midTorsoR + padOut * 0.95, - m.chestLen * 0.05 ],
			[ m.chestRadiusX + padOut * 1.02, m.chestLen * 0.62 ],
			[ m.neckRadius * 1.36, m.chestLen * 1.02 ]
		], { segments: 24, scaleX: 1.05, scaleZ: zRatioChest * 1.04 } );
		boneGroups.chest.add( _createMesh( tunicChestGeo, mats.primary, 'TunicChest', castShadow, receiveShadow, ownedGeometries ) );

		const tunicWaistGeo = _createOrganicLatheGeometry( [
			[ m.waistRadiusX + padOut * 0.92, - m.spineLen * 0.06 ],
			[ midTorsoR + padOut * 0.98, m.spineLen * 1.05 ]
		], { segments: 22, scaleX: 1.04, scaleZ: zRatioWaist * 1.04 } );
		boneGroups.spine.add( _createMesh( tunicWaistGeo, mats.primary, 'TunicWaist', castShadow, receiveShadow, ownedGeometries ) );

		// Flared adventurer tunic skirt tasset hanging over upper thighs
		const skirtH = m.thighLen * 0.44;
		const tunicSkirtGeo = _createOrganicLatheGeometry( [
			[ m.pelvisRadiusX + padOut * 2.15, - skirtH ],
			[ m.pelvisRadiusX + padOut * 1.45, - skirtH * 0.35 ],
			[ m.waistRadiusX + padOut * 1.02, m.pelvisToSpine * 0.92 ]
		], { segments: 24, scaleX: 1.06, scaleZ: zRatioPelvis * 1.08 } );
		boneGroups.hips.add( _createMesh( tunicSkirtGeo, mats.primary, 'TunicFlaredSkirt', castShadow, receiveShadow, ownedGeometries ) );

		const hemTrimGeo = new TorusGeometry( m.pelvisRadiusX + padOut * 2.15, 0.006 * H, 6, 24 );
		hemTrimGeo.rotateX( Math.PI / 2 );
		hemTrimGeo.scale( 1.06, 1.0, zRatioPelvis * 1.08 );
		const hemTrim = _createMesh( hemTrimGeo, mats.trim, 'TunicHemTrim', false, receiveShadow, ownedGeometries );
		hemTrim.position.set( 0, - skirtH, 0 );
		boneGroups.hips.add( hemTrim );

		// Sculpted layered leather shoulder pauldron on left shoulder (+ rivets!)
		const pauldronGeo = new SphereGeometry( m.upperArmTopR * 2.15, 16, 12, 0, TWO_PI, 0, Math.PI * 0.56 );
		pauldronGeo.scale( 1.12, 0.85, 1.05 );
		const pauldron = _createMesh( pauldronGeo, mats.accent, 'AdventurerPauldronL', castShadow, receiveShadow, ownedGeometries );
		pauldron.position.set( m.upperArmTopR * 0.18, m.upperArmTopR * 0.28, 0 );
		pauldron.rotation.z = - 0.36;
		boneGroups.upperArmL.add( pauldron );

		const pauldronTrimGeo = new TorusGeometry( m.upperArmTopR * 2.08, 0.0055 * H, 6, 18 );
		pauldronTrimGeo.rotateX( Math.PI / 2 );
		const pauldronTrim = _createMesh( pauldronTrimGeo, mats.metal, 'AdventurerPauldronTrimL', false, false, ownedGeometries );
		pauldronTrim.position.set( m.upperArmTopR * 0.24, - m.upperArmTopR * 0.04, 0 );
		pauldronTrim.rotation.z = - 0.36;
		boneGroups.upperArmL.add( pauldronTrim );

		// Diagonal leather chest baldric belt & brass buckle
		const baldricR = Math.hypot( m.chestRadiusX, m.chestLen * 0.65 );
		const baldricGeo = new TorusGeometry( baldricR * 0.92, 0.011 * H, 8, 26 );
		baldricGeo.scale( 0.88, 1.04, ( m.chestRadiusZ + padOut * 1.55 ) / ( baldricR * 0.92 ) );
		const baldric = _createMesh( baldricGeo, mats.accent, 'AdventurerChestBelt', castShadow, receiveShadow, ownedGeometries );
		baldric.position.set( 0, m.chestLen * 0.42, 0 );
		baldric.rotation.set( 0.08, 0, - 0.68 );
		boneGroups.chest.add( baldric );

		const chestBuckleGeo = new BoxGeometry( 0.024 * H, 0.022 * H, 0.012 * H );
		const chestBuckle = _createMesh( chestBuckleGeo, mats.metal, 'AdventurerChestBuckle', castShadow, false, ownedGeometries );
		chestBuckle.position.set( m.chestRadiusX * 0.24, m.chestLen * 0.56, m.chestRadiusZ + padOut * 1.55 );
		chestBuckle.rotation.z = - 0.68;
		boneGroups.chest.add( chestBuckle );

		// Hip pouch on waist belt
		addWaistBelt( mats.accent, mats.metal );
		const pouchGeo = new BoxGeometry( 0.042 * H, 0.048 * H, 0.028 * H );
		const pouch = _createMesh( pouchGeo, mats.trim, 'AdventurerHipPouch', castShadow, receiveShadow, ownedGeometries );
		pouch.position.set( - ( m.pelvisRadiusX + padOut * 1.4 ), m.pelvisToSpine * 0.55, m.pelvisRadiusZ * 0.35 );
		boneGroups.hips.add( pouch );

		addSleeves( mats.primary, mats.primary, mats.accent, 'gauntlet' );
		addTrousers( mats.secondary, 'tapered' );

	} else if ( preset.id === 'CYBER_TECHWEAR' ) {

		// Inner dark tech under-layer
		const underWaistGeo = _createOrganicLatheGeometry( [
			[ m.waistRadiusX + padIn, - m.spineLen * 0.06 ],
			[ midTorsoR + padIn, m.spineLen * 1.04 ]
		], { segments: 20, scaleX: 1.02, scaleZ: zRatioWaist } );
		boneGroups.spine.add( _createMesh( underWaistGeo, mats.inner, 'CyberUnderWaist', castShadow, receiveShadow, ownedGeometries ) );

		// Sleek dark structured tactical tech vest
		const vestChestGeo = _createOrganicLatheGeometry( [
			[ midTorsoR + padOut * 1.25, - m.chestLen * 0.08 ],
			[ m.chestRadiusX + padOut * 1.32, m.chestLen * 0.64 ],
			[ m.chestRadiusX + padOut * 1.05, m.chestLen * 0.92 ],
			[ m.neckRadius * 1.48, m.chestLen * 1.02 ]
		], { segments: 20, scaleX: 1.08, scaleZ: zRatioChest * 1.12 } );
		boneGroups.chest.add( _createMesh( vestChestGeo, mats.primary, 'CyberTechVest', castShadow, receiveShadow, ownedGeometries ) );

		// High structured cyberpunk collar with glowing inner accent piping!
		const highCollarGeo = _createOpenFrontShellGeometry( [
			[ m.neckRadius * 1.46, m.chestLen * 0.94 ],
			[ m.neckRadius * 1.66, m.chestLen * 1.34 ],
			[ m.neckRadius * 1.72, m.chestLen * 1.54 ]
		], 0.42, 1.08, 1.14, 20 );
		boneGroups.chest.add( _createMesh( highCollarGeo, mats.primary, 'CyberHighCollar', castShadow, receiveShadow, ownedGeometries ) );

		const collarGlowGeo = new TorusGeometry( m.neckRadius * 1.64, 0.0042 * H, 8, 22, TWO_PI - 0.88 );
		collarGlowGeo.rotateX( Math.PI / 2 );
		collarGlowGeo.rotateY( 0.44 - Math.PI / 2 );
		const collarGlow = _createMesh( collarGlowGeo, mats.emissiveAccent, 'CyberCollarGlowRim', false, false, ownedGeometries );
		collarGlow.position.set( 0, m.chestLen * 1.48, 0 );
		boneGroups.chest.add( collarGlow );

		// Angled chest armor chevron & glowing cyan/gold accent piping!
		const plateZ = ( m.chestRadiusX + padOut * 1.32 ) * zRatioChest * 1.12;
		const chestPlateGeo = new BoxGeometry( m.chestRadiusX * 1.18, m.chestLen * 0.46, 0.016 * H );
		const chestPlate = _createMesh( chestPlateGeo, mats.secondary, 'CyberChestArmorPlate', castShadow, receiveShadow, ownedGeometries );
		chestPlate.position.set( 0, m.chestLen * 0.56, plateZ );
		boneGroups.chest.add( chestPlate );

		for ( let side = - 1; side <= 1; side += 2 ) {

			const pipePts = [
				[ side * m.chestRadiusX * 0.56, m.chestLen * 0.86, plateZ * 0.94 ],
				[ side * m.chestRadiusX * 0.42, m.chestLen * 0.52, plateZ + 0.010 * H ],
				[ side * m.chestRadiusX * 0.14, m.chestLen * 0.34, plateZ + 0.012 * H ]
			];
			const pipeGeo = _createTaperedTubeGeometry( pipePts, 0.0045 * H, 10, 6, 1.0, 1.0 );
			boneGroups.chest.add( _createMesh( pipeGeo, mats.emissiveAccent, `CyberChestGlowPipe${ side > 0 ? 'L' : 'R' }`, false, false, ownedGeometries ) );

		}

		// Gold accent harness bar
		const goldBarGeo = new BoxGeometry( m.chestRadiusX * 0.42, 0.010 * H, 0.014 * H );
		const goldBar = _createMesh( goldBarGeo, mats.trim, 'CyberChestGoldAccent', false, false, ownedGeometries );
		goldBar.position.set( 0, m.chestLen * 0.72, plateZ + 0.008 * H );
		boneGroups.chest.add( goldBar );

		addWaistBelt( mats.primary, mats.emissiveAccent );
		addSleeves( mats.primary, mats.primary, mats.accent, 'bracer' );
		addTrousers( mats.secondary, 'cyber' );

	} else if ( preset.id === 'STUDIO_CASUAL' ) {

		// Clean crew-neck inner shirt
		const shirtWaistGeo = _createOrganicLatheGeometry( [
			[ m.waistRadiusX + padIn, - m.spineLen * 0.10 ],
			[ midTorsoR + padIn, m.spineLen * 1.05 ]
		], { segments: 20, scaleX: 1.02, scaleZ: zRatioWaist } );
		boneGroups.spine.add( _createMesh( shirtWaistGeo, mats.inner, 'CasualCrewWaist', castShadow, receiveShadow, ownedGeometries ) );

		const shirtChestGeo = _createOrganicLatheGeometry( [
			[ midTorsoR + padIn, - m.chestLen * 0.04 ],
			[ m.chestRadiusX + padIn, m.chestLen * 0.62 ],
			[ m.neckRadius * 1.24, m.chestLen * 1.02 ]
		], { segments: 20, scaleX: 1.03, scaleZ: zRatioChest } );
		boneGroups.chest.add( _createMesh( shirtChestGeo, mats.inner, 'CasualCrewChest', castShadow, receiveShadow, ownedGeometries ) );

		const crewRibGeo = new TorusGeometry( m.neckRadius * 1.24, 0.0065 * H, 8, 18 );
		crewRibGeo.rotateX( Math.PI / 2 );
		const crewRib = _createMesh( crewRibGeo, mats.inner, 'CasualCrewCollar', false, receiveShadow, ownedGeometries );
		crewRib.position.set( 0, m.chestLen * 1.00, 0 );
		boneGroups.chest.add( crewRib );

		// Tailored open cardigan / blazer draped cleanly over crew shirt
		const blazerHipsGeo = _createOpenFrontShellGeometry( [
			[ m.pelvisRadiusX + padOut * 1.28, - m.pelvisToSpine * 0.42 ],
			[ m.waistRadiusX + padOut * 1.15, m.pelvisToSpine * 1.02 ]
		], 0.56, 1.06, zRatioPelvis * 1.08 );
		boneGroups.hips.add( _createMesh( blazerHipsGeo, mats.primary, 'BlazerHemSkirt', castShadow, receiveShadow, ownedGeometries ) );

		const blazerWaistGeo = _createOpenFrontShellGeometry( [
			[ m.waistRadiusX + padOut * 1.15, - m.spineLen * 0.04 ],
			[ midTorsoR + padOut * 1.20, m.spineLen * 1.05 ]
		], 0.52, 1.06, zRatioWaist * 1.08 );
		boneGroups.spine.add( _createMesh( blazerWaistGeo, mats.primary, 'BlazerWaistOpen', castShadow, receiveShadow, ownedGeometries ) );

		const blazerChestGeo = _createOpenFrontShellGeometry( [
			[ midTorsoR + padOut * 1.20, - m.chestLen * 0.05 ],
			[ m.chestRadiusX + padOut * 1.22, m.chestLen * 0.62 ],
			[ m.neckRadius * 1.44, m.chestLen * 1.02 ]
		], 0.46, 1.07, zRatioChest * 1.08 );
		boneGroups.chest.add( _createMesh( blazerChestGeo, mats.primary, 'BlazerChestOpen', castShadow, receiveShadow, ownedGeometries ) );

		// Tailored notched lapels
		const lapZ = ( m.chestRadiusX + padOut * 1.22 ) * zRatioChest * 1.06;

		for ( let side = - 1; side <= 1; side += 2 ) {

			const lapGeo = new BoxGeometry( m.chestRadiusX * 0.24, m.chestLen * 0.90, 0.010 * H );
			const lap = _createMesh( lapGeo, mats.trim, `BlazerLapel${ side > 0 ? 'L' : 'R' }`, castShadow, receiveShadow, ownedGeometries );
			lap.position.set( side * m.chestRadiusX * 0.44, m.chestLen * 0.52, lapZ );
			lap.rotation.set( - 0.05, side * 0.30, - side * 0.14 );
			boneGroups.chest.add( lap );

		}

		addWaistBelt( mats.accent, mats.metal );
		addSleeves( mats.primary, mats.primary, mats.inner, 'rolled' );
		addTrousers( mats.secondary, 'tapered' );

	} else {

		// SCHOOL_UNIFORM: Crisp white collared shirt + tied tie/ribbon + tailored blazer + slacks or pleated skirt
		const shirtWaistGeo = _createOrganicLatheGeometry( [
			[ m.waistRadiusX + padIn, - m.spineLen * 0.08 ],
			[ midTorsoR + padIn, m.spineLen * 1.05 ]
		], { segments: 20, scaleX: 1.02, scaleZ: zRatioWaist } );
		boneGroups.spine.add( _createMesh( shirtWaistGeo, mats.inner, 'UniformShirtWaist', castShadow, receiveShadow, ownedGeometries ) );

		const shirtChestGeo = _createOrganicLatheGeometry( [
			[ midTorsoR + padIn, - m.chestLen * 0.04 ],
			[ m.chestRadiusX + padIn, m.chestLen * 0.62 ],
			[ m.neckRadius * 1.26, m.chestLen * 1.04 ]
		], { segments: 20, scaleX: 1.03, scaleZ: zRatioChest } );
		boneGroups.chest.add( _createMesh( shirtChestGeo, mats.inner, 'UniformShirtChest', castShadow, receiveShadow, ownedGeometries ) );

		// Crisp white folded dress-shirt collar wings
		const collarZ = m.neckRadius * 1.24;

		for ( let side = - 1; side <= 1; side += 2 ) {

			const wingGeo = new BoxGeometry( m.neckRadius * 0.95, m.neckRadius * 0.68, 0.008 * H );
			const wing = _createMesh( wingGeo, mats.inner, `UniformCollarWing${ side > 0 ? 'L' : 'R' }`, castShadow, receiveShadow, ownedGeometries );
			wing.position.set( side * m.neckRadius * 0.58, m.chestLen * 0.98, collarZ * 0.95 );
			wing.rotation.set( 0.24, side * 0.42, - side * 0.34 );
			boneGroups.chest.add( wing );

		}

		// Tied crimson/navy tie or stylized bow ribbon!
		const tieZ = ( m.chestRadiusX + padIn * 1.4 ) * zRatioChest + 0.012 * H;

		if ( opts.tieStyle === 'ribbon' ) {

			const knotGeo = new SphereGeometry( 0.014 * H, 10, 8 );
			const knot = _createMesh( knotGeo, mats.accent, 'UniformRibbonKnot', castShadow, false, ownedGeometries );
			knot.position.set( 0, m.chestLen * 0.88, tieZ );
			boneGroups.chest.add( knot );

			for ( let side = - 1; side <= 1; side += 2 ) {

				const bowGeo = new ConeGeometry( 0.022 * H, 0.042 * H, 8 );
				bowGeo.scale( 1.0, 1.0, 0.42 );
				const bow = _createMesh( bowGeo, mats.accent, `UniformRibbonWing${ side > 0 ? 'L' : 'R' }`, castShadow, false, ownedGeometries );
				bow.position.set( side * 0.024 * H, m.chestLen * 0.88, tieZ );
				bow.rotation.z = side * Math.PI * 0.52;
				boneGroups.chest.add( bow );

			}

		} else {

			const knotGeo = new ConeGeometry( 0.014 * H, 0.022 * H, 6 );
			knotGeo.rotateX( Math.PI );
			const knot = _createMesh( knotGeo, mats.accent, 'UniformTieKnot', castShadow, false, ownedGeometries );
			knot.position.set( 0, m.chestLen * 0.88, tieZ );
			boneGroups.chest.add( knot );

			const bladeGeo = new ConeGeometry( 0.018 * H, m.chestLen * 0.72, 6 );
			bladeGeo.scale( 1.0, 1.0, 0.28 );
			const blade = _createMesh( bladeGeo, mats.accent, 'UniformTieBlade', castShadow, false, ownedGeometries );
			blade.position.set( 0, m.chestLen * 0.48, tieZ + 0.002 * H );
			boneGroups.chest.add( blade );

		}

		// Tailored school blazer jacket (open V neckline showcasing collar & tie!)
		const blazerWaistGeo = _createOrganicLatheGeometry( [
			[ m.waistRadiusX + padOut * 1.08, - m.spineLen * 0.06 ],
			[ midTorsoR + padOut * 1.12, m.spineLen * 1.04 ]
		], { segments: 24, scaleX: 1.05, scaleZ: zRatioWaist * 1.06 } );
		boneGroups.spine.add( _createMesh( blazerWaistGeo, mats.primary, 'UniformBlazerWaist', castShadow, receiveShadow, ownedGeometries ) );

		const blazerChestGeo = _createOpenFrontShellGeometry( [
			[ midTorsoR + padOut * 1.12, - m.chestLen * 0.05 ],
			[ m.chestRadiusX + padOut * 1.16, m.chestLen * 0.62 ],
			[ m.neckRadius * 1.42, m.chestLen * 1.02 ]
		], 0.36, 1.06, zRatioChest * 1.08 );
		boneGroups.chest.add( _createMesh( blazerChestGeo, mats.primary, 'UniformBlazerChest', castShadow, receiveShadow, ownedGeometries ) );

		// Brass buttons & pocket crest accent
		const btnZ = ( m.waistRadiusX + padOut * 1.12 ) * zRatioWaist * 1.06;

		for ( let b = 0; b < 2; b ++ ) {

			const btnGeo = new CylinderGeometry( 0.0065 * H, 0.0065 * H, 0.005 * H, 10 );
			btnGeo.rotateX( Math.PI / 2 );
			const btn = _createMesh( btnGeo, mats.metal, `UniformButton_${ b }`, false, false, ownedGeometries );
			btn.position.set( 0, m.spineLen * ( 0.72 - b * 0.34 ), btnZ + 0.002 * H );
			boneGroups.spine.add( btn );

		}

		const crestGeo = new BoxGeometry( 0.022 * H, 0.026 * H, 0.006 * H );
		const crest = _createMesh( crestGeo, mats.trim, 'UniformPocketCrest', false, false, ownedGeometries );
		crest.position.set( m.chestRadiusX * 0.56, m.chestLen * 0.58, ( m.chestRadiusX + padOut * 1.16 ) * zRatioChest * 1.04 );
		crest.rotation.y = 0.25;
		boneGroups.chest.add( crest );

		addSleeves( mats.primary, mats.primary, mats.primary, 'full' );

		if ( opts.bottomStyle === 'skirt' ) {

			// Sculpted pleated 3D flared school skirt + knee socks
			const skirtLen = m.thighLen * 0.78;
			const pleatCount = 16;
			const skirtGeo = _createOrganicLatheGeometry( [
				[ m.pelvisRadiusX + padOut * 2.95, - skirtLen ],
				[ m.pelvisRadiusX + padOut * 1.75, - skirtLen * 0.35 ],
				[ m.waistRadiusX + padOut * 1.08, m.pelvisToSpine * 0.94 ]
			], { segments: pleatCount * 2, scaleX: 1.06, scaleZ: zRatioPelvis * 1.08 } );

			// Sculpt crisp radial accordion pleats into the skirt geometry!
			const sp = skirtGeo.getAttribute( 'position' );

			for ( let i = 0; i < sp.count; i ++ ) {

				const vx = sp.getX( i );
				const vy = sp.getY( i );
				const vz = sp.getZ( i );
				const dropFrac = MathUtils.clamp( ( m.pelvisToSpine * 0.94 - vy ) / Math.max( 1e-4, skirtLen + m.pelvisToSpine ), 0, 1 );
				const ang = Math.atan2( vx, vz );
				const pleat = Math.cos( ang * pleatCount ) * 0.012 * H * dropFrac;
				const r = Math.hypot( vx, vz ) || 1;
				sp.setX( i, vx + ( vx / r ) * pleat );
				sp.setZ( i, vz + ( vz / r ) * pleat );

			}

			sp.needsUpdate = true;
			skirtGeo.computeVertexNormals();
			boneGroups.hips.add( _createMesh( skirtGeo, mats.secondary, 'UniformPleatedSkirt', castShadow, receiveShadow, ownedGeometries ) );

			// Crisp school knee socks on shins
			for ( let side = - 1; side <= 1; side += 2 ) {

				const suf = side > 0 ? 'L' : 'R';
				const sockGeo = _createOrganicLatheGeometry( [
					[ m.shinBotR + padIn * 0.65, - m.shinLen * 0.96 ],
					[ MathUtils.lerp( m.shinBotR, m.shinTopR, 0.70 ) + padIn * 0.75, - m.shinLen * 0.24 ]
				], { segments: 16 } );
				boneGroups[ `shin${ suf }` ].add( _createMesh( sockGeo, mats.inner, `UniformKneeSock${ suf }`, castShadow, receiveShadow, ownedGeometries ) );

			}

		} else {

			// Tailored uniform slacks + jacket hem
			const jacketHemGeo = _createOrganicLatheGeometry( [
				[ m.pelvisRadiusX + padOut * 1.25, - m.pelvisToSpine * 0.34 ],
				[ m.waistRadiusX + padOut * 1.08, m.pelvisToSpine * 1.02 ]
			], { segments: 22, scaleX: 1.05, scaleZ: zRatioPelvis * 1.06 } );
			boneGroups.hips.add( _createMesh( jacketHemGeo, mats.primary, 'UniformBlazerHem', castShadow, receiveShadow, ownedGeometries ) );

			addTrousers( mats.secondary, 'tapered' );

		}

	}

	// Build matching multi-part footwear on footL & footR
	const footLMesh = _buildMultiPartFootwear( preset.footwearStyle, m, mats, 1, 'L', castShadow, receiveShadow, ownedGeometries );
	const footRMesh = _buildMultiPartFootwear( preset.footwearStyle, m, mats, - 1, 'R', castShadow, receiveShadow, ownedGeometries );
	boneGroups.footL.add( footLMesh );
	boneGroups.footR.add( footRMesh );

	// Position bone groups in standalone rest pose initially
	for ( let i = 0; i < boneNames.length; i ++ ) {

		const bn = boneNames[ i ];
		const off = restOffsets[ bn ];
		boneGroups[ bn ].position.set( off[ 0 ], off[ 1 ], off[ 2 ] );

	}

	function attachToBones( bones ) {

		if ( ! bones ) return outfitHandle;

		for ( let i = 0; i < boneNames.length; i ++ ) {

			const bn = boneNames[ i ];
			const bone = bones[ bn ];

			if ( bone ) {

				boneGroups[ bn ].position.set( 0, 0, 0 );
				boneGroups[ bn ].rotation.set( 0, 0, 0 );
				bone.add( boneGroups[ bn ] );

			}

		}

		return outfitHandle;

	}

	function dispose() {

		for ( let i = 0; i < ownedGeometries.length; i ++ ) {

			ownedGeometries[ i ].dispose();

		}

		for ( let i = 0; i < ownedMaterials.length; i ++ ) {

			ownedMaterials[ i ].dispose();

		}

		ownedGeometries.length = 0;
		ownedMaterials.length = 0;

	}

	const outfitHandle = {
		preset: preset.id,
		group,
		boneGroups,
		materials: mats,
		attachToBones,
		dispose
	};

	if ( opts.bones ) {

		attachToBones( opts.bones );

	}

	return outfitHandle;

}

// =============================================================================
// WEARABLE 3D ACCESSORIES BUILDER (6 STUDIO PRESETS)
// =============================================================================

/**
 * Builds one of the 6 wearable 3D accessories (`GLASSES_ROUND`, `CYBER_VISOR`,
 * `HEADPHONES`, `SCARF_KNIT`, `BACKPACK`, `HALO_CROWN`) scaled proportionally
 * to head and body metrics.
 *
 * @param {(string|Object)} accessoryName - Key from {@link ACCESSORY_PRESETS}.
 * @param {Object} [metrics={}] - Head and body metrics (`headMetrics`, `bodyMetrics`).
 * @param {Object} [options={}] - Color, material, and shadow options.
 * @return {?{preset: string, mount: string, group: Group, evaluate: Function, dispose: Function}} Built accessory handle or `null` if invalid.
 */
export function buildAccessory( accessoryName, metrics = {}, options = {} ) {

	const preset = _resolveAccessoryPreset( accessoryName );
	if ( ! preset ) return null;

	const opts = options || {};
	const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
	const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;
	const palOv = opts.palette || opts.colors || {};
	const customMats = opts.materials || {};

	const bm = _normalizeBodyMetrics( metrics.bodyMetrics || metrics, opts.archetype );
	const hm = metrics.headMetrics || {
		headRadiusX: 0.098 * ( bm.height / 1.72 ),
		headRadiusY: 0.118 * ( bm.height / 1.72 ),
		headRadiusZ: 0.105 * ( bm.height / 1.72 ),
		headCenterY: 0.118 * ( bm.height / 1.72 ),
		eyeY: 0.120 * ( bm.height / 1.72 ),
		eyeZ: 0.088 * ( bm.height / 1.72 ),
		eyeOffsetX: 0.036 * ( bm.height / 1.72 ),
		eyeRadius: 0.020 * ( bm.height / 1.72 ),
		noseTipZ: 0.114 * ( bm.height / 1.72 ),
		earX: 0.094 * ( bm.height / 1.72 ),
		earY: 0.112 * ( bm.height / 1.72 ),
		earZ: - 0.012 * ( bm.height / 1.72 )
	};

	const ownedGeometries = [];
	const ownedMaterials = [];
	const grp = new Group();
	grp.name = `Accessory_${ preset.id }`;

	let haloRingGroup = null;
	let haloBaseY = 0;

	// Local offsets relative to accessoryAnchor (which is at cranium center (0, headCenterY, 0))
	const localEyeY = hm.eyeY - hm.headCenterY;
	const localEarY = hm.earY - hm.headCenterY;
	const rx = hm.headRadiusX;
	const ry = hm.headRadiusY;
	const rz = hm.headRadiusZ;

	if ( preset.id === 'GLASSES_ROUND' ) {

		const matFrame = _resolveMaterial( 'glassesFrame', customMats, {
			color: _resolveColor( palOv.frame, preset.palette.frame ),
			roughness: 0.28,
			metalness: 0.80
		}, ownedMaterials );
		const matLens = _resolveMaterial( 'glassesLens', customMats, {
			color: _resolveColor( palOv.lens, preset.palette.lens ),
			roughness: 0.08,
			metalness: 0.10,
			transparent: true,
			opacity: 0.24
		}, ownedMaterials );

		const lensR = hm.eyeRadius * 1.48;
		const frameZ = hm.noseTipZ + hm.eyeRadius * 0.24;
		const rimGeo = new TorusGeometry( lensR, lensR * 0.095, 10, 26 );
		const lensGeo = new CylinderGeometry( lensR * 0.96, lensR * 0.96, 0.002, 22 );
		lensGeo.rotateX( Math.PI / 2 );
		ownedGeometries.push( rimGeo, lensGeo );

		for ( let side = - 1; side <= 1; side += 2 ) {

			const suf = side > 0 ? 'L' : 'R';
			const rim = new Mesh( rimGeo, matFrame );
			rim.name = `GlassesRim${ suf }`;
			rim.position.set( side * hm.eyeOffsetX, localEyeY, frameZ );
			rim.castShadow = castShadow;
			grp.add( rim );

			const lens = new Mesh( lensGeo, matLens );
			lens.name = `GlassesLens${ suf }`;
			lens.position.set( side * hm.eyeOffsetX, localEyeY, frameZ );
			grp.add( lens );

			// Slender temple arm curving gracefully over each ear
			const templePts = [
				[ side * ( hm.eyeOffsetX + lensR ), localEyeY + lensR * 0.14, frameZ ],
				[ side * ( rx * 1.06 ), localEyeY + lensR * 0.10, hm.earZ + rz * 0.42 ],
				[ side * ( hm.earX + rx * 0.06 ), localEarY + ry * 0.16, hm.earZ ],
				[ side * ( hm.earX + rx * 0.02 ), localEarY - ry * 0.04, hm.earZ - rz * 0.22 ]
			];
			const templeGeo = _createTaperedTubeGeometry( templePts, lensR * 0.078, 12, 6, 1.0, 0.85 );
			grp.add( _createMesh( templeGeo, matFrame, `GlassesTemple${ suf }`, castShadow, false, ownedGeometries ) );

		}

		// Curved nose bridge connecting both circular rims
		const bridgeSpan = Math.max( 0.004, hm.eyeOffsetX - lensR );
		const bridgeGeo = _createTaperedTubeGeometry( [
			[ - bridgeSpan, localEyeY + lensR * 0.12, frameZ ],
			[ 0, localEyeY + lensR * 0.28, frameZ + lensR * 0.14 ],
			[ bridgeSpan, localEyeY + lensR * 0.12, frameZ ]
		], lensR * 0.085, 10, 6, 1.0, 1.0 );
		grp.add( _createMesh( bridgeGeo, matFrame, 'GlassesBridge', false, false, ownedGeometries ) );

	} else if ( preset.id === 'CYBER_VISOR' ) {

		const matFrame = _resolveMaterial( 'visorFrame', customMats, {
			color: _resolveColor( palOv.frame, preset.palette.frame ),
			roughness: 0.34,
			metalness: 0.65
		}, ownedMaterials );
		const lensCol = _resolveColor( palOv.lens, preset.palette.lens );
		const matVisor = _resolveMaterial( 'visorLens', customMats, {
			color: lensCol,
			emissive: lensCol,
			emissiveIntensity: 0.72,
			roughness: 0.10,
			metalness: 0.18,
			transparent: true,
			opacity: 0.66,
			side: DoubleSide
		}, ownedMaterials );
		const accentCol = _resolveColor( palOv.accent, preset.palette.accent );
		const matAccent = _resolveMaterial( 'visorAccent', customMats, {
			color: accentCol,
			emissive: accentCol,
			emissiveIntensity: 1.0,
			roughness: 0.24,
			metalness: 0.4
		}, ownedMaterials );

		// Sleek curved wrap-around holographic shield
		const shieldR = rx * 1.12;
		const shieldH = hm.eyeRadius * 2.65;
		const shieldGeo = new CylinderGeometry( shieldR, shieldR * 0.96, shieldH, 24, 1, true, - Math.PI * 0.42, Math.PI * 0.84 );
		shieldGeo.scale( 1.0, 1.0, ( hm.noseTipZ + hm.eyeRadius * 0.48 ) / shieldR );
		const shield = _createMesh( shieldGeo, matVisor, 'CyberVisorShield', false, false, ownedGeometries );
		shield.position.set( 0, localEyeY, 0 );
		grp.add( shield );

		// Structured top brow frame & glowing accent rail
		const railGeo = new TorusGeometry( shieldR * 1.01, hm.eyeRadius * 0.20, 8, 24, Math.PI * 0.88 );
		railGeo.rotateX( Math.PI / 2 );
		railGeo.rotateY( - Math.PI * 0.94 );
		railGeo.scale( 1.0, 1.0, ( hm.noseTipZ + hm.eyeRadius * 0.52 ) / shieldR );
		const rail = _createMesh( railGeo, matFrame, 'CyberVisorTopRail', castShadow, receiveShadow, ownedGeometries );
		rail.position.set( 0, localEyeY + shieldH * 0.50, 0 );
		grp.add( rail );

		for ( let side = - 1; side <= 1; side += 2 ) {

			const podGeo = new BoxGeometry( rx * 0.18, shieldH * 0.72, rz * 0.52 );
			const pod = _createMesh( podGeo, matFrame, `CyberVisorPod${ side > 0 ? 'L' : 'R' }`, castShadow, receiveShadow, ownedGeometries );
			pod.position.set( side * rx * 1.08, localEyeY, hm.earZ + rz * 0.22 );
			grp.add( pod );

			const ledGeo = new BoxGeometry( rx * 0.05, shieldH * 0.42, rz * 0.24 );
			const led = _createMesh( ledGeo, matAccent, `CyberVisorLed${ side > 0 ? 'L' : 'R' }`, false, false, ownedGeometries );
			led.position.set( side * rx * 1.16, localEyeY, hm.earZ + rz * 0.22 );
			grp.add( led );

		}

	} else if ( preset.id === 'HEADPHONES' ) {

		const matFrame = _resolveMaterial( 'hpFrame', customMats, {
			color: _resolveColor( palOv.frame, preset.palette.frame ),
			roughness: 0.34,
			metalness: 0.62
		}, ownedMaterials );
		const matCushion = _resolveMaterial( 'hpCushion', customMats, {
			color: _resolveColor( palOv.cushion, preset.palette.cushion ),
			roughness: 0.76,
			metalness: 0.04
		}, ownedMaterials );
		const matAccent = _resolveMaterial( 'hpAccent', customMats, {
			color: _resolveColor( palOv.accent, preset.palette.accent ),
			emissive: _resolveColor( palOv.accent, preset.palette.accent ).multiplyScalar( 0.35 ),
			roughness: 0.28,
			metalness: 0.42
		}, ownedMaterials );

		// Arched headband clearing hair crown gracefully
		const bandPts = [
			[ - rx * 1.18, localEarY + ry * 0.14, hm.earZ ],
			[ - rx * 1.24, ry * 0.76, hm.earZ - rz * 0.04 ],
			[ - rx * 0.68, ry * 1.30, hm.earZ - rz * 0.06 ],
			[ 0, ry * 1.42, hm.earZ - rz * 0.06 ],
			[ rx * 0.68, ry * 1.30, hm.earZ - rz * 0.06 ],
			[ rx * 1.24, ry * 0.76, hm.earZ - rz * 0.04 ],
			[ rx * 1.18, localEarY + ry * 0.14, hm.earZ ]
		];
		const bandGeo = _createTaperedTubeGeometry( bandPts, rx * 0.14, 24, 10, 0.72, 0.72, 1.35 );
		grp.add( _createMesh( bandGeo, matFrame, 'HeadphonesBand', castShadow, receiveShadow, ownedGeometries ) );

		// Over-ear plush cushions + brushed metallic outer shells + accent rings
		for ( let side = - 1; side <= 1; side += 2 ) {

			const suf = side > 0 ? 'L' : 'R';
			const cupR = ry * 0.36;

			const cushionGeo = new TorusGeometry( cupR * 0.78, cupR * 0.28, 10, 20 );
			cushionGeo.rotateY( Math.PI / 2 );
			cushionGeo.scale( 0.85, 1.18, 1.0 );
			const cushion = _createMesh( cushionGeo, matCushion, `HeadphoneCushion${ suf }`, castShadow, receiveShadow, ownedGeometries );
			cushion.position.set( side * ( rx * 1.12 ), localEarY, hm.earZ );
			grp.add( cushion );

			const shellGeo = new CylinderGeometry( cupR * 0.82, cupR * 0.98, rx * 0.26, 20 );
			shellGeo.rotateZ( - side * Math.PI / 2 );
			shellGeo.scale( 1.0, 1.16, 1.0 );
			const shell = _createMesh( shellGeo, matFrame, `HeadphoneShell${ suf }`, castShadow, receiveShadow, ownedGeometries );
			shell.position.set( side * ( rx * 1.26 ), localEarY, hm.earZ );
			grp.add( shell );

			const ringGeo = new TorusGeometry( cupR * 0.62, cupR * 0.08, 8, 20 );
			ringGeo.rotateY( Math.PI / 2 );
			ringGeo.scale( 1.0, 1.14, 1.0 );
			const ring = _createMesh( ringGeo, matAccent, `HeadphoneAccentRing${ suf }`, false, false, ownedGeometries );
			ring.position.set( side * ( rx * 1.40 ), localEarY, hm.earZ );
			grp.add( ring );

		}

	} else if ( preset.id === 'SCARF_KNIT' ) {

		const matPrimary = _resolveMaterial( 'scarfPrimary', customMats, {
			color: _resolveColor( palOv.primary, preset.palette.primary ),
			roughness: 0.90,
			metalness: 0.01
		}, ownedMaterials );
		const matAccent = _resolveMaterial( 'scarfAccent', customMats, {
			color: _resolveColor( palOv.accent, preset.palette.accent ),
			roughness: 0.88,
			metalness: 0.01
		}, ownedMaterials );

		// Mounted on chest bone: chunky dual-wrap knit cowl + overlapping draped front & back scarf tails
		const cowlY = bm.chestLen * 1.02;
		const cowlR = bm.neckRadius * 1.66;

		for ( let r = 0; r < 2; r ++ ) {

			const ringGeo = new TorusGeometry( cowlR * ( 1.0 + r * 0.08 ), bm.neckRadius * 0.56, 10, 24 );
			ringGeo.rotateX( Math.PI / 2 + ( r === 0 ? 0.10 : - 0.06 ) );
			const ring = _createMesh( ringGeo, r === 0 ? matPrimary : matPrimary, `KnitScarfCowl_${ r }`, castShadow, receiveShadow, ownedGeometries );
			ring.position.set( 0, cowlY + r * bm.neckRadius * 0.46, 0 );
			grp.add( ring );

		}

		// Draped front scarf tail over left chest with knit stripe accent
		const frontZ = bm.chestRadiusZ + 0.022 * bm.height;
		const frontTailPts = [
			[ bm.neckRadius * 0.72, cowlY, bm.neckRadius * 1.35 ],
			[ bm.chestRadiusX * 0.42, bm.chestLen * 0.56, frontZ ],
			[ bm.chestRadiusX * 0.48, bm.chestLen * 0.05, frontZ + 0.006 * bm.height ],
			[ bm.chestRadiusX * 0.44, - bm.spineLen * 0.35, frontZ ]
		];
		const frontTailGeo = _createTaperedTubeGeometry( frontTailPts, 0.020 * bm.height, 14, 8, 0.92, 1.05, 0.45 );
		grp.add( _createMesh( frontTailGeo, matPrimary, 'KnitScarfTailFront', castShadow, receiveShadow, ownedGeometries ) );

		const stripeGeo = new BoxGeometry( 0.044 * bm.height, 0.014 * bm.height, 0.022 * bm.height );
		const stripe = _createMesh( stripeGeo, matAccent, 'KnitScarfStripeFront', false, receiveShadow, ownedGeometries );
		stripe.position.set( bm.chestRadiusX * 0.45, - bm.spineLen * 0.20, frontZ + 0.002 * bm.height );
		grp.add( stripe );

		// Shorter draped back scarf tail
		const backZ = - ( bm.chestRadiusZ + 0.024 * bm.height );
		const backTailPts = [
			[ - bm.neckRadius * 0.55, cowlY, - bm.neckRadius * 1.35 ],
			[ - bm.chestRadiusX * 0.32, bm.chestLen * 0.58, backZ ],
			[ - bm.chestRadiusX * 0.36, bm.chestLen * 0.10, backZ - 0.008 * bm.height ]
		];
		const backTailGeo = _createTaperedTubeGeometry( backTailPts, 0.018 * bm.height, 12, 8, 0.92, 1.0, 0.45 );
		grp.add( _createMesh( backTailGeo, matPrimary, 'KnitScarfTailBack', castShadow, receiveShadow, ownedGeometries ) );

	} else if ( preset.id === 'BACKPACK' ) {

		const matMain = _resolveMaterial( 'backpackMain', customMats, {
			color: _resolveColor( palOv.primary, preset.palette.primary ),
			roughness: 0.78,
			metalness: 0.04
		}, ownedMaterials );
		const matLeather = _resolveMaterial( 'backpackTrim', customMats, {
			color: _resolveColor( palOv.secondary, preset.palette.secondary ),
			roughness: 0.52,
			metalness: 0.06
		}, ownedMaterials );
		const matBuckle = _resolveMaterial( 'backpackBuckle', customMats, {
			color: _resolveColor( palOv.accent, preset.palette.accent ),
			roughness: 0.26,
			metalness: 0.80
		}, ownedMaterials );

		// Mounted on chest bone behind upper/mid back
		const packW = bm.chestRadiusX * 1.62;
		const packH = ( bm.chestLen + bm.spineLen ) * 0.88;
		const packD = bm.chestRadiusZ * 1.05;
		const packZ = - ( bm.chestRadiusZ + packD * 0.62 );
		const packY = bm.chestLen * 0.28;

		// Rounded main pack body
		const bodyGeo = new SphereGeometry( 1, 18, 14 );
		bodyGeo.scale( packW * 0.52, packH * 0.54, packD * 0.56 );
		const body = _createMesh( bodyGeo, matMain, 'BackpackBody', castShadow, receiveShadow, ownedGeometries );
		body.position.set( 0, packY, packZ );
		grp.add( body );

		// Top flap & carry handle loop
		const flapGeo = new SphereGeometry( 1, 16, 10, 0, TWO_PI, 0, Math.PI * 0.55 );
		flapGeo.scale( packW * 0.54, packH * 0.28, packD * 0.60 );
		const flap = _createMesh( flapGeo, matLeather, 'BackpackTopFlap', castShadow, receiveShadow, ownedGeometries );
		flap.position.set( 0, packY + packH * 0.26, packZ );
		grp.add( flap );

		const handleGeo = new TorusGeometry( packW * 0.16, 0.006 * bm.height, 8, 16, Math.PI );
		const handle = _createMesh( handleGeo, matLeather, 'BackpackHandle', castShadow, false, ownedGeometries );
		handle.position.set( 0, packY + packH * 0.54, packZ + packD * 0.14 );
		grp.add( handle );

		// Lower front zippered pouch
		const pouchGeo = new BoxGeometry( packW * 0.72, packH * 0.34, packD * 0.34 );
		const pouch = _createMesh( pouchGeo, matMain, 'BackpackFrontPocket', castShadow, receiveShadow, ownedGeometries );
		pouch.position.set( 0, packY - packH * 0.16, packZ - packD * 0.48 );
		grp.add( pouch );

		// Twin leather clasp straps + brass buckles
		for ( let side = - 1; side <= 1; side += 2 ) {

			const strapGeo = new BoxGeometry( packW * 0.12, packH * 0.54, 0.010 * bm.height );
			const strap = _createMesh( strapGeo, matLeather, `BackpackFlapStrap${ side > 0 ? 'L' : 'R' }`, false, receiveShadow, ownedGeometries );
			strap.position.set( side * packW * 0.24, packY + packH * 0.10, packZ - packD * 0.58 );
			grp.add( strap );

			const bklGeo = new BoxGeometry( packW * 0.14, 0.018 * bm.height, 0.014 * bm.height );
			const bkl = _createMesh( bklGeo, matBuckle, `BackpackBuckle${ side > 0 ? 'L' : 'R' }`, false, false, ownedGeometries );
			bkl.position.set( side * packW * 0.24, packY - packH * 0.08, packZ - packD * 0.60 );
			grp.add( bkl );

			// Curved shoulder straps wrapping cleanly over shoulders
			const shStrapPts = [
				[ side * packW * 0.36, packY + packH * 0.42, packZ + packD * 0.42 ],
				[ side * bm.chestRadiusX * 0.72, bm.chestLen * 1.02, 0 ],
				[ side * bm.chestRadiusX * 0.68, bm.chestLen * 0.54, bm.chestRadiusZ + 0.018 * bm.height ],
				[ side * bm.chestRadiusX * 0.80, packY - packH * 0.26, - bm.chestRadiusZ * 0.55 ]
			];
			const shStrapGeo = _createTaperedTubeGeometry( shStrapPts, 0.011 * bm.height, 16, 6, 1.0, 0.9, 0.48 );
			grp.add( _createMesh( shStrapGeo, matLeather, `BackpackShoulderStrap${ side > 0 ? 'L' : 'R' }`, castShadow, receiveShadow, ownedGeometries ) );

		}

	} else if ( preset.id === 'HALO_CROWN' ) {

		const goldCol = _resolveColor( palOv.primary, preset.palette.primary );
		const glowCol = _resolveColor( palOv.accent, preset.palette.accent );

		const matHalo = _resolveMaterial( 'haloGold', customMats, {
			color: goldCol,
			emissive: goldCol,
			emissiveIntensity: 0.92,
			roughness: 0.18,
			metalness: 0.88
		}, ownedMaterials );
		const matStar = _resolveMaterial( 'haloAccent', customMats, {
			color: glowCol,
			emissive: glowCol,
			emissiveIntensity: 1.35,
			roughness: 0.12,
			metalness: 0.50
		}, ownedMaterials );

		haloRingGroup = new Group();
		haloRingGroup.name = 'HaloCrownRingGroup';
		haloBaseY = ry * 1.56;
		haloRingGroup.position.set( 0, haloBaseY, - rz * 0.08 );
		haloRingGroup.rotation.x = - 0.14;
		grp.add( haloRingGroup );

		const outerHaloGeo = new TorusGeometry( rx * 0.94, rx * 0.055, 12, 36 );
		outerHaloGeo.rotateX( Math.PI / 2 );
		haloRingGroup.add( _createMesh( outerHaloGeo, matHalo, 'HaloOuterRing', false, false, ownedGeometries ) );

		const innerHaloGeo = new TorusGeometry( rx * 0.72, rx * 0.028, 10, 32 );
		innerHaloGeo.rotateX( Math.PI / 2 );
		haloRingGroup.add( _createMesh( innerHaloGeo, matStar, 'HaloInnerRing', false, false, ownedGeometries ) );

		// Orbiting diamond star finials around the celestial halo
		const starGeo = new ConeGeometry( rx * 0.095, rx * 0.24, 4 );
		ownedGeometries.push( starGeo );

		for ( let k = 0; k < 4; k ++ ) {

			const ang = ( k / 4 ) * TWO_PI + Math.PI * 0.25;
			const star = new Mesh( starGeo, matStar );
			star.name = `HaloStar_${ k }`;
			star.position.set( Math.cos( ang ) * rx * 0.94, rx * 0.09, Math.sin( ang ) * rx * 0.94 );
			haloRingGroup.add( star );

		}

	}

	function evaluate( timeSeconds = 0 ) {

		if ( haloRingGroup ) {

			const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
			haloRingGroup.position.y = haloBaseY + Math.sin( t * 2.2 ) * ry * 0.065;
			haloRingGroup.rotation.y = t * 0.55;

		}

	}

	function dispose() {

		for ( let i = 0; i < ownedGeometries.length; i ++ ) {

			ownedGeometries[ i ].dispose();

		}

		for ( let i = 0; i < ownedMaterials.length; i ++ ) {

			ownedMaterials[ i ].dispose();

		}

		ownedGeometries.length = 0;
		ownedMaterials.length = 0;

	}

	return {
		preset: preset.id,
		mount: preset.mount,
		group: grp,
		evaluate,
		dispose
	};

}

// =============================================================================
// SCULPTED 5-DIGIT ORGANIC HAND BUILDER
// =============================================================================

/**
 * Builds a sculpted stylized anatomical hand (contoured palm + angled opposable thumb
 * + 4 curved length-graded fingers in a relaxed natural grip curl).
 *
 * @private
 * @param {number} sideSign - `+1` for Left hand, `-1` for Right hand.
 * @param {string} suffix - `'L'` or `'R'`.
 * @param {number} wristR - Wrist radius in meters.
 * @param {number} H - Character height in meters.
 * @param {number} thick - Archetype limb thickness multiplier.
 * @param {Material} matSkin - Skin material.
 * @param {boolean} castShadow - Cast shadow flag.
 * @param {boolean} receiveShadow - Receive shadow flag.
 * @param {Array<BufferGeometry>} ownedGeometries - Disposal registry.
 * @return {Group} Sculpted hand group mounted at wrist bone origin `( 0, 0, 0 )`.
 */
function _buildSculptedHand( sideSign, suffix, wristR, H, thick, matSkin, castShadow, receiveShadow, ownedGeometries ) {

	const handGrp = new Group();
	handGrp.name = `SculptedHand_${ suffix }`;

	const palmLen = 0.046 * H * MathUtils.lerp( 1.0, thick, 0.55 );
	const palmW = wristR * 1.48;
	const palmThick = wristR * 0.72;

	// Wrist transition sphere
	const wristCap = _createMesh( new SphereGeometry( wristR * 0.96, 12, 10 ), matSkin, `WristCap${ suffix }`, castShadow, receiveShadow, ownedGeometries );
	handGrp.add( wristCap );

	// Contoured palm wedge (tapered from knuckles back to wrist, gently cupped inward)
	const palmGeo = _createOrganicLatheGeometry( [
		[ palmW * 0.96, - palmLen ],
		[ palmW * 1.04, - palmLen * 0.62 ],
		[ palmW * 0.86, - palmLen * 0.22 ],
		[ wristR * 0.95, 0 ]
	], { segments: 16, scaleX: palmThick / palmW, scaleZ: 1.0 } );
	handGrp.add( _createMesh( palmGeo, matSkin, `HandPalm${ suffix }`, castShadow, receiveShadow, ownedGeometries ) );

	// Sculpted 2-segment opposable thumb resting naturally forward/inward
	const thumbR = wristR * 0.34;
	const thumbPts = [
		[ - sideSign * palmThick * 0.35, - palmLen * 0.28, palmW * 0.74 ],
		[ - sideSign * palmThick * 0.72, - palmLen * 0.58, palmW * 1.05 ],
		[ - sideSign * palmThick * 0.95, - palmLen * 0.96, palmW * 1.02 ]
	];
	const thumbGeo = _createTaperedTubeGeometry( thumbPts, thumbR, 10, 7, 1.05, 0.72 );
	handGrp.add( _createMesh( thumbGeo, matSkin, `HandThumb${ suffix }`, castShadow, receiveShadow, ownedGeometries ) );

	const thumbTip = _createMesh( new SphereGeometry( thumbR * 0.72, 8, 8 ), matSkin, `HandThumbTip${ suffix }`, false, receiveShadow, ownedGeometries );
	thumbTip.position.set( thumbPts[ 2 ][ 0 ], thumbPts[ 2 ][ 1 ], thumbPts[ 2 ][ 2 ] );
	handGrp.add( thumbTip );

	// 4 anatomically length-graded fingers (Index, Middle, Ring, Pinky) with graceful relaxed curl!
	const fingerSpecs = [
		{ name: 'Index', zFrac: 0.64, len: palmLen * 0.84, r: wristR * 0.25, curl: 0.32 },
		{ name: 'Middle', zFrac: 0.22, len: palmLen * 0.94, r: wristR * 0.26, curl: 0.38 },
		{ name: 'Ring', zFrac: - 0.22, len: palmLen * 0.85, r: wristR * 0.24, curl: 0.44 },
		{ name: 'Pinky', zFrac: - 0.64, len: palmLen * 0.68, r: wristR * 0.21, curl: 0.52 }
	];

	for ( let f = 0; f < fingerSpecs.length; f ++ ) {

		const fs = fingerSpecs[ f ];
		const fz = fs.zFrac * palmW * 0.92;
		const curlX = - sideSign * fs.len * fs.curl;
		const fPts = [
			[ 0, - palmLen * 0.92, fz ],
			[ curlX * 0.30, - palmLen * 0.92 - fs.len * 0.44, fz ],
			[ curlX * 0.85, - palmLen * 0.92 - fs.len * 0.82, fz ],
			[ curlX * 1.15, - palmLen * 0.92 - fs.len * 1.00, fz ]
		];
		const fGeo = _createTaperedTubeGeometry( fPts, fs.r, 10, 6, 1.0, 0.64 );
		handGrp.add( _createMesh( fGeo, matSkin, `HandFinger_${ fs.name }_${ suffix }`, castShadow, receiveShadow, ownedGeometries ) );

		const tip = _createMesh( new SphereGeometry( fs.r * 0.64, 7, 6 ), matSkin, `HandFingerTip_${ fs.name }_${ suffix }`, false, receiveShadow, ownedGeometries );
		tip.position.set( fPts[ 3 ][ 0 ], fPts[ 3 ][ 1 ], fPts[ 3 ][ 2 ] );
		handGrp.add( tip );

	}

	return handGrp;

}

// =============================================================================
// COMPLETE SCULPTED ARTICULATED HERO CHARACTER BUILDER
// =============================================================================

/**
 * Builds a complete, studio-grade sculpted organic hero character with:
 * - Vertex-sculpted Pixar / Anime head (`buildSculptedHead`), optional WebGPU `eyePair` / `eyeMaterial`
 * - Smooth lofted/Lathe organic torso, sloped trapezius shoulders, tapered anatomical arms & legs,
 *   5-digit sculpted hands, and multi-part grounded footwear (sole strictly at `y = 0`)
 * - Full standard humanoid bone hierarchy (`hips`, `spine`, `chest`, `neck`, `head`, `jaw`,
 *   `shoulderL/R`, `upperArmL/R`, `forearmL/R`, `handL/R`, `thighL/R`, `shinL/R`, `footL/R`)
 *   100% compatible with `CharacterLocomotion`, `ExpressiveGazeRig`, and `attachCharacterCloth`
 * - Mounted 3-layer {@link StylizedHairRig} (`hairStyle`, `hairColor`, `hairMaterial`)
 * - Mounted layered 3D outfit (`outfit`, `outfitPalette`, `outfitOptions`)
 * - Mounted 3D accessories array (`accessories`)
 * - Natural heroic contrapposto idle pose on creation (grounded feet, relaxed bent elbows)
 * - Pure-time deterministic `evaluate( timeSeconds, options )` and leak-free `dispose()`
 *
 * @param {Object} [options={}] - Hero character configuration options.
 * @param {(string|Object)} [options.archetype='ANIME_HERO'] - Archetype from {@link CHARACTER_ARCHETYPES}.
 * @param {string} [options.name] - Root group name.
 * @param {number} [options.height] - Standing height in meters (defaults to archetype height).
 * @param {(string|Object)} [options.outfit] - Outfit preset from {@link OUTFIT_PRESETS} (defaults to archetype's default outfit).
 * @param {Object} [options.outfitPalette={}] - Outfit color palette overrides.
 * @param {Object} [options.outfitOptions={}] - Extra options forwarded to {@link buildLayeredOutfit} (e.g. `bottomStyle: 'skirt'`, `tieStyle: 'ribbon'`).
 * @param {(string|Object|null)} [options.hairStyle] - Hair preset from {@link HAIR_STYLES} (pass `null` to omit hair).
 * @param {(number|string|Color)} [options.hairColor] - Primary hair color override.
 * @param {(number|string|Color)} [options.hairSecondaryColor] - Secondary/accent hair color override.
 * @param {?Material} [options.hairMaterial=null] - Optional custom hair material (e.g. `createAnisotropicHairMaterial`).
 * @param {?Material} [options.hairSecondaryMaterial=null] - Optional custom secondary hair material.
 * @param {?Object3D} [options.eyePair=null] - Optional pre-built eye pair (e.g. `buildExpressiveEyePair`).
 * @param {?Material} [options.eyeMaterial=null] - Optional custom eye material (e.g. `createExpressiveEyeMaterial`).
 * @param {Array<(string|Object)>} [options.accessories=[]] - Array of accessory preset names from {@link ACCESSORY_PRESETS}.
 * @param {Object} [options.colors={}] - Skin / face color overrides `{ skin, lip, blush, iris, irisInner, brow, lash }`.
 * @param {Object} [options.materials={}] - Custom material overrides.
 * @param {string} [options.expression='neutral'] - Initial facial expression (`'neutral'`, `'happy'`, `'surprised'`, `'determined'`, `'talking'`).
 * @param {number} [options.seed=42] - Deterministic seed for hair variation and natural auto-blink cadence.
 * @param {boolean} [options.castShadow=true] - Cast shadow flag.
 * @param {boolean} [options.receiveShadow=true] - Receive shadow flag.
 * @return {Object} Complete articulated hero character handle.
 */
export function buildHeroCharacter( options = {} ) {

	const opts = options || {};
	const preset = _resolveArchetype( opts.archetype );
	const p = preset.proportions;

	const name = opts.name || `HeroCharacter_${ preset.id }`;
	const H = ( typeof opts.height === 'number' && Number.isFinite( opts.height ) && opts.height > 0 )
		? opts.height
		: preset.defaultHeight;
	const seed = Number.isFinite( opts.seed ) ? opts.seed : 42;
	const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
	const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;

	const colorOv = opts.colors || {};
	const customMats = opts.materials || {};
	const ownedGeometries = [];
	const ownedMaterials = [];

	const skinCol = _resolveColor( colorOv.skin, preset.colors.skin );
	const matSkin = _resolveMaterial( 'skin', customMats, {
		color: skinCol,
		roughness: 0.56,
		metalness: 0.01
	}, ownedMaterials );

	// Dimensional body metrics (sole strictly at y = 0, skull crown at y = H)
	const m = _normalizeBodyMetrics( { height: H }, preset.id );
	const headBottomY = m.hipsY + m.pelvisToSpine + m.spineLen + m.chestLen + m.neckLen;
	const headHeight = Math.max( 0.11 * H, H - headBottomY );
	const thick = p.limbThickness;

	const root = new Group();
	root.name = name;

	// -------------------------------------------------------------------------
	// 1. Core Organic Spine, Pelvis, Ribcage, Sloped Shoulders & Neck
	// -------------------------------------------------------------------------

	const hips = new Bone();
	hips.name = 'hips';
	hips.position.set( 0, m.hipsY, 0 );
	root.add( hips );

	const zRatioPelvis = m.pelvisRadiusZ / m.pelvisRadiusX;
	const zRatioWaist = m.waistRadiusZ / m.waistRadiusX;
	const zRatioChest = m.chestRadiusZ / m.chestRadiusX;

	const pelvisGeo = _createOrganicLatheGeometry( [
		[ m.pelvisRadiusX * 0.58, - m.pelvisToSpine * 0.42 ],
		[ m.pelvisRadiusX * 0.98, m.pelvisToSpine * 0.18 ],
		[ m.waistRadiusX * 0.98, m.pelvisToSpine * 1.04 ]
	], { segments: 20, scaleX: 1.0, scaleZ: zRatioPelvis } );
	hips.add( _createMesh( pelvisGeo, matSkin, 'OrganicPelvisMesh', castShadow, receiveShadow, ownedGeometries ) );

	const spine = new Bone();
	spine.name = 'spine';
	spine.position.set( 0, m.pelvisToSpine, 0 );
	hips.add( spine );

	const midTorsoR = MathUtils.lerp( m.waistRadiusX, m.chestRadiusX, 0.45 );
	const waistGeo = _createOrganicLatheGeometry( [
		[ m.waistRadiusX * 0.96, - m.spineLen * 0.08 ],
		[ m.waistRadiusX * 0.94, m.spineLen * 0.35 ],
		[ midTorsoR, m.spineLen * 1.06 ]
	], { segments: 20, scaleX: 1.0, scaleZ: zRatioWaist } );
	spine.add( _createMesh( waistGeo, matSkin, 'OrganicWaistMesh', castShadow, receiveShadow, ownedGeometries ) );

	const chest = new Bone();
	chest.name = 'chest';
	chest.position.set( 0, m.spineLen, 0 );
	spine.add( chest );

	// Smooth organic ribcage tapering cleanly into sloped trapezius shoulders & neck base
	const chestGeo = _createOrganicLatheGeometry( [
		[ midTorsoR * 0.98, - m.chestLen * 0.06 ],
		[ m.chestRadiusX * 1.02, m.chestLen * 0.56 ],
		[ m.chestRadiusX * 0.94, m.chestLen * 0.84 ],
		[ m.chestRadiusX * 0.62, m.chestLen * 0.98 ],
		[ m.neckRadius * 1.06, m.chestLen * 1.08 ]
	], { segments: 22, scaleX: 1.0, scaleZ: zRatioChest } );
	chest.add( _createMesh( chestGeo, matSkin, 'OrganicChestMesh', castShadow, receiveShadow, ownedGeometries ) );

	// Soft sculpted trapezius / collarbone slope tucked cleanly beneath layered garments
	const yokeGeo = new SphereGeometry( m.chestRadiusX * 0.84, 18, 12 );
	yokeGeo.scale( 0.96, 0.28, zRatioChest * 0.88 );
	const yokeMesh = _createMesh( yokeGeo, matSkin, 'ShoulderYokeMesh', castShadow, receiveShadow, ownedGeometries );
	yokeMesh.position.set( 0, m.chestLen * 0.86, 0 );
	chest.add( yokeMesh );

	const neck = new Bone();
	neck.name = 'neck';
	neck.position.set( 0, m.chestLen, 0 );
	chest.add( neck );

	const neckGeo = _createOrganicLatheGeometry( [
		[ m.neckRadius * 1.12, - m.neckLen * 0.14 ],
		[ m.neckRadius * 0.94, m.neckLen * 0.48 ],
		[ m.neckRadius * 1.00, m.neckLen * 1.24 ]
	], { segments: 18 } );
	neck.add( _createMesh( neckGeo, matSkin, 'OrganicNeckMesh', castShadow, receiveShadow, ownedGeometries ) );

	// -------------------------------------------------------------------------
	// 2. Sculpted Pixar / Anime Head, Articulated Jaw & 3-Layer StylizedHairRig
	// -------------------------------------------------------------------------

	const head = new Bone();
	head.name = 'head';
	head.position.set( 0, m.neckLen, 0 );
	neck.add( head );

	const headRig = buildSculptedHead( {
		archetype: preset.id,
		headHeight,
		colors: {
			...colorOv,
			brow: colorOv.brow !== undefined ? colorOv.brow : ( opts.hairColor !== undefined ? opts.hairColor : preset.colors.brow )
		},
		materials: { ...customMats, skin: matSkin },
		eyePair: opts.eyePair || null,
		eyeMaterial: opts.eyeMaterial || null,
		fitEyePair: opts.fitEyePair,
		castShadow,
		receiveShadow
	} );
	head.add( headRig.group );

	// Articulated jaw bone for LipSyncTrack & standard bone-hierarchy compatibility
	const jaw = new Bone();
	jaw.name = 'jaw';
	jaw.position.set( 0, headRig.headMetrics.headCenterY - headRig.headMetrics.headRadiusY * 0.36, headRig.headMetrics.headRadiusZ * 0.14 );
	head.add( jaw );

	// Mount 3-layer StylizedHairRig cleanly onto hairAnchor (unless explicitly null/false)
	let hairRig = null;
	const requestedHairStyle = opts.hairStyle === undefined ? preset.defaultHairStyle : opts.hairStyle;

	if ( requestedHairStyle !== null && requestedHairStyle !== false ) {

		hairRig = new StylizedHairRig( {
			style: requestedHairStyle,
			color: opts.hairColor !== undefined ? opts.hairColor : ( colorOv.hair !== undefined ? colorOv.hair : preset.colors.hair ),
			secondaryColor: opts.hairSecondaryColor !== undefined ? opts.hairSecondaryColor : ( colorOv.hairSecondary !== undefined ? colorOv.hairSecondary : preset.colors.hairSecondary ),
			headRadius: headRig.headRadius,
			material: opts.hairMaterial || customMats.hair || null,
			secondaryMaterial: opts.hairSecondaryMaterial || customMats.hairSecondary || null,
			seed,
			castShadow,
			receiveShadow
		} );
		headRig.hairAnchor.add( hairRig );

	}

	// -------------------------------------------------------------------------
	// 3. Articulated Tapered Organic Arms & Sculpted 5-Digit Hands
	// -------------------------------------------------------------------------

	const buildArm = ( sideSign, suffix ) => {

		const shoulder = new Bone();
		shoulder.name = `shoulder${ suffix }`;
		shoulder.position.set( sideSign * m.clavicleX, m.shoulderY, 0 );
		chest.add( shoulder );

		const upperArm = new Bone();
		upperArm.name = `upperArm${ suffix }`;
		upperArm.position.set( sideSign * ( m.shoulderHalfWidth - m.clavicleX ), 0, 0 );
		shoulder.add( upperArm );

		// Rounded deltoid shoulder cap
		const deltoid = _createMesh( new SphereGeometry( m.upperArmTopR * 1.04, 14, 12 ), matSkin, `DeltoidCap${ suffix }`, castShadow, receiveShadow, ownedGeometries );
		upperArm.add( deltoid );

		// Tapered organic upper arm (deltoid swell -> bicep -> tapered elbow)
		const upperArmGeo = _createOrganicLatheGeometry( [
			[ m.upperArmBotR * 0.96, - m.upperArmLen ],
			[ MathUtils.lerp( m.upperArmBotR, m.upperArmTopR, 0.45 ) * 1.04, - m.upperArmLen * 0.48 ],
			[ m.upperArmTopR * 1.06, - m.upperArmLen * 0.16 ],
			[ m.upperArmTopR * 0.98, 0 ]
		], { segments: 16 } );
		upperArm.add( _createMesh( upperArmGeo, matSkin, `OrganicUpperArm${ suffix }`, castShadow, receiveShadow, ownedGeometries ) );

		const forearm = new Bone();
		forearm.name = `forearm${ suffix }`;
		forearm.position.set( 0, - m.upperArmLen, 0 );
		upperArm.add( forearm );

		const elbowCap = _createMesh( new SphereGeometry( m.forearmTopR * 0.98, 12, 10 ), matSkin, `ElbowCap${ suffix }`, castShadow, receiveShadow, ownedGeometries );
		forearm.add( elbowCap );

		// Tapered anatomical forearm (proximal muscle swell -> slender wrist)
		const forearmGeo = _createOrganicLatheGeometry( [
			[ m.forearmBotR * 0.94, - m.forearmLen ],
			[ MathUtils.lerp( m.forearmBotR, m.forearmTopR, 0.34 ), - m.forearmLen * 0.62 ],
			[ m.forearmTopR * 1.04, - m.forearmLen * 0.22 ],
			[ m.forearmTopR * 0.96, 0 ]
		], { segments: 16 } );
		forearm.add( _createMesh( forearmGeo, matSkin, `OrganicForearm${ suffix }`, castShadow, receiveShadow, ownedGeometries ) );

		const hand = new Bone();
		hand.name = `hand${ suffix }`;
		hand.position.set( 0, - m.forearmLen, 0 );
		forearm.add( hand );

		const sculptedHand = _buildSculptedHand( sideSign, suffix, m.forearmBotR, H, thick, matSkin, castShadow, receiveShadow, ownedGeometries );
		hand.add( sculptedHand );

		return { shoulder, upperArm, forearm, hand };

	};

	const armL = buildArm( 1, 'L' );
	const armR = buildArm( - 1, 'R' );

	// -------------------------------------------------------------------------
	// 4. Articulated Tapered Organic Thighs, Sculpted Calves & Grounded Feet
	// -------------------------------------------------------------------------

	const buildLeg = ( sideSign, suffix ) => {

		const thigh = new Bone();
		thigh.name = `thigh${ suffix }`;
		thigh.position.set( sideSign * m.hipHalfWidth, 0, 0 );
		hips.add( thigh );

		const hipCap = _createMesh( new SphereGeometry( m.thighTopR * 0.98, 14, 12 ), matSkin, `HipCap${ suffix }`, castShadow, receiveShadow, ownedGeometries );
		thigh.add( hipCap );

		const thighGeo = _createOrganicLatheGeometry( [
			[ m.thighBotR * 0.96, - m.thighLen ],
			[ MathUtils.lerp( m.thighBotR, m.thighTopR, 0.56 ) * 1.04, - m.thighLen * 0.44 ],
			[ m.thighTopR * 1.02, - m.thighLen * 0.14 ],
			[ m.thighTopR * 0.96, 0 ]
		], { segments: 18 } );
		thigh.add( _createMesh( thighGeo, matSkin, `OrganicThigh${ suffix }`, castShadow, receiveShadow, ownedGeometries ) );

		const shin = new Bone();
		shin.name = `shin${ suffix }`;
		shin.position.set( 0, - m.thighLen, 0 );
		thigh.add( shin );

		const kneeCap = _createMesh( new SphereGeometry( m.shinTopR * 0.98, 14, 10 ), matSkin, `KneeCap${ suffix }`, castShadow, receiveShadow, ownedGeometries );
		shin.add( kneeCap );

		// Anatomical gastrocnemius calf contour tapering cleanly to slender ankle
		const shinGeo = _createOrganicLatheGeometry( [
			[ m.shinBotR * 0.94, - m.shinLen ],
			[ MathUtils.lerp( m.shinBotR, m.shinTopR, 0.30 ), - m.shinLen * 0.72 ],
			[ m.shinTopR * 1.08, - m.shinLen * 0.32 ],
			[ m.shinTopR * 0.96, 0 ]
		], { segments: 18 } );
		shin.add( _createMesh( shinGeo, matSkin, `OrganicShin${ suffix }`, castShadow, receiveShadow, ownedGeometries ) );

		const foot = new Bone();
		foot.name = `foot${ suffix }`;
		foot.position.set( 0, - m.shinLen, 0 );
		shin.add( foot );

		const ankleCap = _createMesh( new SphereGeometry( m.shinBotR * 0.94, 10, 8 ), matSkin, `AnkleCap${ suffix }`, castShadow, receiveShadow, ownedGeometries );
		foot.add( ankleCap );

		return { thigh, shin, foot };

	};

	const legL = buildLeg( 1, 'L' );
	const legR = buildLeg( - 1, 'R' );

	// Assemble complete standard humanoid bone registry
	const bones = {
		hips,
		spine,
		chest,
		neck,
		head,
		jaw,
		shoulderL: armL.shoulder,
		upperArmL: armL.upperArm,
		forearmL: armL.forearm,
		handL: armL.hand,
		shoulderR: armR.shoulder,
		upperArmR: armR.upperArm,
		forearmR: armR.forearm,
		handR: armR.hand,
		thighL: legL.thigh,
		shinL: legL.shin,
		footL: legL.foot,
		thighR: legR.thigh,
		shinR: legR.shin,
		footR: legR.foot
	};

	// -------------------------------------------------------------------------
	// 5. Mount Layered 3D Outfit & Wearable 3D Accessories
	// -------------------------------------------------------------------------

	const requestedOutfit = opts.outfit === undefined ? preset.defaultOutfit : opts.outfit;
	let outfitRig = null;

	if ( requestedOutfit !== null && requestedOutfit !== false ) {

		outfitRig = buildLayeredOutfit( requestedOutfit, m, {
			archetype: preset.id,
			palette: opts.outfitPalette || {},
			materials: customMats,
			bones,
			castShadow,
			receiveShadow,
			...( opts.outfitOptions || {} )
		} );

	}

	const mountedAccessories = [];
	const accessoryList = Array.isArray( opts.accessories )
		? opts.accessories
		: ( typeof opts.accessories === 'string' ? [ opts.accessories ] : [] );

	for ( let i = 0; i < accessoryList.length; i ++ ) {

		const entry = accessoryList[ i ];
		const accName = typeof entry === 'string' ? entry : ( entry && ( entry.preset || entry.name || entry.id ) );
		const accOpts = ( entry && typeof entry === 'object' ) ? entry : {};
		const acc = buildAccessory( accName, { headMetrics: headRig.headMetrics, bodyMetrics: m }, {
			archetype: preset.id,
			castShadow,
			receiveShadow,
			materials: customMats,
			...accOpts
		} );

		if ( acc ) {

			if ( acc.mount === 'chest' ) {

				chest.add( acc.group );

			} else {

				headRig.accessoryAnchor.add( acc.group );

			}

			mountedAccessories.push( acc );

		}

	}

	// -------------------------------------------------------------------------
	// 6. Snapshot Clean Bind Pose, IK Targets, Poles & FootLocks
	//    (100% Compatible with CharacterLocomotion, WalkCycleGenerator,
	//    ExpressiveGazeRig & attachCharacterCloth!)
	// -------------------------------------------------------------------------

	root.updateWorldMatrix( true, true );

	const createTargetAt = ( bone, targetName ) => {

		const obj = new Object3D();
		obj.name = targetName;
		_vTmpPos.setFromMatrixPosition( bone.matrixWorld );
		obj.position.copy( _vTmpPos );
		root.add( obj );
		return obj;

	};

	const targets = {
		handL: createTargetAt( bones.handL, 'TargetHandL' ),
		handR: createTargetAt( bones.handR, 'TargetHandR' ),
		footL: createTargetAt( bones.footL, 'TargetFootL' ),
		footR: createTargetAt( bones.footR, 'TargetFootR' ),
		lookAt: new Object3D()
	};
	targets.lookAt.name = 'TargetLookAt';
	targets.lookAt.position.set( 0, headBottomY + headRig.headMetrics.eyeY, 2.2 * H );
	root.add( targets.lookAt );

	const elbowY = _vTmpPos.setFromMatrixPosition( bones.forearmL.matrixWorld ).y;
	const kneeY = _vTmpPos.setFromMatrixPosition( bones.shinL.matrixWorld ).y;

	const poles = {
		elbowL: new Object3D(),
		elbowR: new Object3D(),
		kneeL: new Object3D(),
		kneeR: new Object3D()
	};
	poles.elbowL.name = 'PoleElbowL';
	poles.elbowL.position.set( m.shoulderHalfWidth * 1.55, elbowY, - 0.36 * H );
	poles.elbowR.name = 'PoleElbowR';
	poles.elbowR.position.set( - m.shoulderHalfWidth * 1.55, elbowY, - 0.36 * H );
	poles.kneeL.name = 'PoleKneeL';
	poles.kneeL.position.set( m.hipHalfWidth, kneeY, 0.45 * H );
	poles.kneeR.name = 'PoleKneeR';
	poles.kneeR.position.set( - m.hipHalfWidth, kneeY, 0.45 * H );
	root.add( poles.elbowL, poles.elbowR, poles.kneeL, poles.kneeR );

	const footLocks = {
		left: { floorY: 0, footHeight: m.footHeight, isGrounded: true },
		right: { floorY: 0, footHeight: m.footHeight, isGrounded: true }
	};

	const allBones = [
		bones.hips, bones.spine, bones.chest, bones.neck, bones.head, bones.jaw,
		bones.shoulderL, bones.upperArmL, bones.forearmL, bones.handL,
		bones.shoulderR, bones.upperArmR, bones.forearmR, bones.handR,
		bones.thighL, bones.shinL, bones.footL,
		bones.thighR, bones.shinR, bones.footR
	];

	const bindBoneTransforms = allBones.map( ( b ) => ( {
		bone: b,
		position: b.position.clone(),
		quaternion: b.quaternion.clone(),
		scale: b.scale.clone()
	} ) );

	const bindAuxTransforms = [
		targets.handL, targets.handR, targets.footL, targets.footR, targets.lookAt,
		poles.elbowL, poles.elbowR, poles.kneeL, poles.kneeR
	].map( ( o ) => ( {
		object: o,
		position: o.position.clone(),
		quaternion: o.quaternion.clone(),
		scale: o.scale.clone()
	} ) );

	const bindHipsPosition = hips.position.clone();
	hips.userData.bindPosition = bindHipsPosition.clone();

	// Expose face object compatible with ExpressiveGazeRig + jawPivot
	const face = {
		...headRig.face,
		jawPivot: jaw
	};

	/**
	 * Updates world matrices and solves all 4 analytical 2-bone limb IK chains cleanly.
	 *
	 * @return {Object} This hero character handle.
	 */
	function updateIK() {

		root.updateWorldMatrix( true, true );
		_solveTwoBoneIK( bones.upperArmL, bones.forearmL, bones.handL, targets.handL, poles.elbowL, 0.998 );
		_solveTwoBoneIK( bones.upperArmR, bones.forearmR, bones.handR, targets.handR, poles.elbowR, 0.998 );
		_solveTwoBoneIK( bones.thighL, bones.shinL, bones.footL, targets.footL, poles.kneeL, 0.998 );
		_solveTwoBoneIK( bones.thighR, bones.shinR, bones.footR, targets.footR, poles.kneeR, 0.998 );
		root.updateMatrixWorld( true );
		return characterHandle;

	}

	/**
	 * Restores the neutral bind skeleton pose and clears facial overrides.
	 *
	 * @return {Object} This hero character handle.
	 */
	function resetPose() {

		for ( let i = 0; i < bindBoneTransforms.length; i ++ ) {

			const e = bindBoneTransforms[ i ];
			e.bone.position.copy( e.position );
			e.bone.quaternion.copy( e.quaternion );
			e.bone.scale.copy( e.scale );

		}

		for ( let i = 0; i < bindAuxTransforms.length; i ++ ) {

			const e = bindAuxTransforms[ i ];
			e.object.position.copy( e.position );
			e.object.quaternion.copy( e.quaternion );
			e.object.scale.copy( e.scale );

		}

		headRig.setExpression( 'neutral', 0 );
		headRig.setBlink( 0 );
		headRig.setMouthOpen( null );
		root.updateWorldMatrix( true, true );
		return characterHandle;

	}

	// -------------------------------------------------------------------------
	// 7. Pure-Time Deterministic Natural Contrapposto Idle + Face + Hair Evaluate
	// -------------------------------------------------------------------------

	/**
	 * Deterministic natural auto-blink curve in `[ 0, 1 ]` at arbitrary `timeSeconds`.
	 * Fires organic 160 ms blinks every ~3.2–4.4 seconds with occasional natural double-blinks.
	 *
	 * @private
	 * @param {number} t - Time in seconds.
	 * @return {number} Eyelid blink closure in `[ 0, 1 ]`.
	 */
	function _computeAutoBlink( t ) {

		const cycle = 3.75;
		const shifted = Math.max( 0, t ) + _hashUnit( 7, seed ) * 1.9;
		const slot = Math.floor( shifted / cycle );
		const localT = shifted - slot * cycle;
		const offset = 0.45 + _hashUnit( slot * 3 + 1, seed ) * ( cycle - 1.1 );
		const blinkDur = 0.165;

		let b = 0;
		const d1 = localT - offset;

		if ( d1 >= 0 && d1 <= blinkDur ) {

			const u = d1 / blinkDur;
			// Fast natural close (first 38%), gentle open (remaining 62%)
			b = u < 0.38 ? _smoothstep( 0, 0.38, u ) : 1 - _smoothstep( 0.38, 1.0, u );

		}

		// Occasional natural double-blink (~22% of cycles)
		if ( _hashUnit( slot * 3 + 2, seed ) < 0.22 ) {

			const d2 = localT - ( offset + 0.28 );

			if ( d2 >= 0 && d2 <= blinkDur * 0.9 ) {

				const u2 = d2 / ( blinkDur * 0.9 );
				const b2 = u2 < 0.40 ? _smoothstep( 0, 0.40, u2 ) : 1 - _smoothstep( 0.40, 1.0, u2 );
				b = Math.max( b, b2 * 0.92 );

			}

		}

		return b;

	}

	let defaultExpression = typeof opts.expression === 'string' ? opts.expression : 'neutral';

	function setExpression( exprName, weight = 1 ) {

		defaultExpression = exprName;
		headRig.setExpression( exprName, weight );
		return characterHandle;

	}

	function setBlink( amount ) {

		headRig.setBlink( amount );
		return characterHandle;

	}

	function setMouthOpen( amount ) {

		headRig.setMouthOpen( amount );
		return characterHandle;

	}

	/**
	 * Pure-time deterministic character animation driver:
	 * - Natural heroic contrapposto idle stance with grounded feet (`y = 0`), relaxed slightly
	 *   bent elbows, natural shoulder droop, and subtle chest counter-rotation
	 * - Smooth thoracic breathing & gentle contrapposto weight shift
	 * - Organic micro-head motion
	 * - Seeded natural auto-blink, expression & syllabic lip-sync / `mouthOpen` drive
	 * - 3-layer {@link StylizedHairRig} wind sway & accessory animations (e.g. `HALO_CROWN`)
	 *
	 * Safe for random-access timeline seeks and offline motion-blur sub-frames.
	 * Pass `options.bodyMotion = false` when driving body locomotion externally via
	 * `CharacterLocomotion` so face, blink, lip-sync, and hair still animate seamlessly.
	 *
	 * @param {number} [timeSeconds=0] - Evaluation time in seconds.
	 * @param {Object} [evalOptions={}] - Evaluation options.
	 * @param {boolean} [evalOptions.bodyMotion=true] - Apply heroic contrapposto idle body pose & breathing.
	 * @param {number} [evalOptions.breathing=1.0] - Breathing amplitude multiplier.
	 * @param {number} [evalOptions.weightShift=1.0] - Contrapposto sway multiplier.
	 * @param {number} [evalOptions.headMotion=1.0] - Micro-head animation multiplier.
	 * @param {boolean} [evalOptions.autoBlink=true] - Enable deterministic natural eye blinking.
	 * @param {number} [evalOptions.blink] - Optional explicit blink closure override in `[ 0, 1 ]`.
	 * @param {string} [evalOptions.expression] - Optional expression preset override.
	 * @param {number} [evalOptions.expressionWeight=1.0] - Expression blend weight.
	 * @param {number} [evalOptions.mouthOpen] - Explicit mouth aperture `[ 0, 1 ]` (lip-sync).
	 * @param {number} [evalOptions.talkEnergy=0] - Audio / speech amplitude `[ 0, 1 ]` driving syllabic jaw & mouth motion.
	 * @param {number} [evalOptions.windStrength=0.25] - Hair wind force amplitude.
	 * @param {(Vector3|Array<number>|Object)} [evalOptions.windDir] - Wind direction vector for hair sway.
	 * @param {(Vector3|Array<number>|Object)} [evalOptions.headVelocity] - Head velocity vector for hair lag.
	 * @param {(Vector3|Array<number>|Object)} [evalOptions.lookTarget] - Optional world-space look target for eyes.
	 * @return {Object} This hero character handle for chaining.
	 */
	function evaluate( timeSeconds = 0, evalOptions = {} ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const eOpts = evalOptions || {};
		const bodyMotion = eOpts.bodyMotion !== undefined ? Boolean( eOpts.bodyMotion ) : true;
		const breathAmp = Number.isFinite( eOpts.breathing ) ? eOpts.breathing : 1.0;
		const swayAmp = Number.isFinite( eOpts.weightShift ) ? eOpts.weightShift : 1.0;
		const headAmp = Number.isFinite( eOpts.headMotion ) ? eOpts.headMotion : 1.0;

		if ( bodyMotion ) {

			// Natural multi-harmonic breathing (~0.26 Hz) and slow contrapposto weight shift (~0.14 Hz)
			const breath = ( Math.sin( t * 1.65 ) * 0.5 + 0.5 ) * breathAmp;
			const weightWave = Math.sin( t * 0.88 + 0.45 ) * swayAmp;
			const microIdle = Math.sin( t * 1.32 + 1.15 ) * swayAmp;

			// 1. Heroic contrapposto pelvis: weight settled gently onto right leg (-X), relaxed left knee slightly forward
			const shiftX = - 0.014 * H + weightWave * 0.0085 * H;
			const dropY = - 0.011 * H - Math.abs( weightWave ) * 0.003 * H;
			const hipYaw = - 0.095 + weightWave * 0.025;
			const hipRoll = - 0.044 + weightWave * 0.018;
			const hipPitch = 0.016;

			bones.hips.position.set( bindHipsPosition.x + shiftX, bindHipsPosition.y + dropY, bindHipsPosition.z );
			_eScratch.set( hipPitch, hipYaw, hipRoll, 'YXZ' );
			bones.hips.quaternion.setFromEuler( _eScratch );

			// 2. Counter-balanced S-curve spine & proud chest lift with thoracic breathing
			_eScratch.set( - 0.018 - breath * 0.014, 0.055 - weightWave * 0.016, 0.022 - weightWave * 0.010, 'YXZ' );
			bones.spine.quaternion.setFromEuler( _eScratch );

			_eScratch.set( - 0.024 - breath * 0.026, 0.068 - weightWave * 0.014, 0.024 - weightWave * 0.010, 'YXZ' );
			bones.chest.quaternion.setFromEuler( _eScratch );

			// 3. Natural relaxed shoulder droop + subtle breathing clavicular lift (NEVER stiff T-pose!)
			const shoulderDrop = - 0.068 + breath * 0.022;
			_eScratch.set( 0.02, 0.03, shoulderDrop, 'YXZ' );
			bones.shoulderL.quaternion.setFromEuler( _eScratch );
			_eScratch.set( 0.02, - 0.03, - shoulderDrop - 0.012, 'YXZ' );
			bones.shoulderR.quaternion.setFromEuler( _eScratch );

			// 4. Head & neck counter-oriented toward viewer (+Z) with charming micro-head tilt & nod
			const nod = ( Math.sin( t * 0.95 + 0.3 ) * 0.022 + Math.sin( t * 1.85 ) * 0.008 ) * headAmp;
			const glanceYaw = ( Math.sin( t * 0.62 + 0.9 ) * 0.042 ) * headAmp;
			const charmTilt = ( 0.032 + Math.sin( t * 0.74 + 2.0 ) * 0.018 ) * headAmp;

			_eScratch.set( 0.012 + nod * 0.35, - 0.012 + glanceYaw * 0.35, - 0.010 + charmTilt * 0.35, 'YXZ' );
			bones.neck.quaternion.setFromEuler( _eScratch );

			_eScratch.set( 0.018 + nod * 0.65, - 0.016 + glanceYaw * 0.65, charmTilt * 0.65, 'YXZ' );
			bones.head.quaternion.setFromEuler( _eScratch );

			// 5. Relaxed naturally bent heroic arms (graceful outward elbow curve, soft wrist poise!)
			_eScratch.set( - 0.04 + microIdle * 0.02, 0.06, 0.14 + breath * 0.015, 'YXZ' );
			bones.upperArmL.quaternion.setFromEuler( _eScratch );
			_eScratch.set( - 0.28 - breath * 0.03, 0.04, - 0.06, 'YXZ' );
			bones.forearmL.quaternion.setFromEuler( _eScratch );
			_eScratch.set( 0.04, - 0.08, - 0.05, 'YXZ' );
			bones.handL.quaternion.setFromEuler( _eScratch );

			// Asymmetric contrapposto right arm: slightly more poised elbow bend for organic life
			_eScratch.set( 0.05 - microIdle * 0.02, - 0.08, - 0.16 - breath * 0.015, 'YXZ' );
			bones.upperArmR.quaternion.setFromEuler( _eScratch );
			_eScratch.set( - 0.36 - breath * 0.035, - 0.05, 0.07, 'YXZ' );
			bones.forearmR.quaternion.setFromEuler( _eScratch );
			_eScratch.set( 0.05, 0.10, 0.06, 'YXZ' );
			bones.handR.quaternion.setFromEuler( _eScratch );

			// 6. Grounded contrapposto stance feet (planted flat strictly at y = 0 via analytical 2-bone leg IK!)
			const stanceW = m.hipHalfWidth * 1.32;
			targets.footL.position.set( stanceW + 0.012 * H, m.footHeight, 0.042 * H );
			targets.footR.position.set( - stanceW * 0.92, m.footHeight, - 0.020 * H );
			poles.kneeL.position.set( stanceW + 0.045 * H, kneeY, 0.45 * H );
			poles.kneeR.position.set( - stanceW, kneeY, 0.45 * H );

			// Reset thighs/shins to clean bind before analytical leg IK solve (zero frame-order drift!)
			bones.thighL.quaternion.identity();
			bones.shinL.quaternion.identity();
			bones.thighR.quaternion.identity();
			bones.shinR.quaternion.identity();
			root.updateWorldMatrix( true, true );

			_solveTwoBoneIK( bones.thighL, bones.shinL, bones.footL, targets.footL, poles.kneeL, 0.996 );
			_solveTwoBoneIK( bones.thighR, bones.shinR, bones.footR, targets.footR, poles.kneeR, 0.996 );

			// Level both soles strictly flat onto ground plane y = 0 with natural slight toe-out
			_getWorldQuat( root, _qParentWorld );
			_orientFootLevel( bones.footL, _qParentWorld, 0, 0.20 );
			_orientFootLevel( bones.footR, _qParentWorld, 0, - 0.10 );

			// Sync hand IK targets to follow posed hands so downstream tools read accurate positions
			root.updateWorldMatrix( true, true );
			_mInv.copy( root.matrixWorld ).invert();
			_vTmpPos.setFromMatrixPosition( bones.handL.matrixWorld ).applyMatrix4( _mInv );
			targets.handL.position.copy( _vTmpPos );
			_vTmpPos.setFromMatrixPosition( bones.handR.matrixWorld ).applyMatrix4( _mInv );
			targets.handR.position.copy( _vTmpPos );

		}

		// 7. Facial Expression, Seeded Auto-Blink & Lip-Sync / Mouth Drive
		const exprName = eOpts.expression !== undefined ? eOpts.expression : defaultExpression;
		const exprWeight = eOpts.expressionWeight !== undefined ? eOpts.expressionWeight : 1.0;
		headRig.setExpression( exprName, exprWeight );

		const autoBlinkEnabled = eOpts.autoBlink !== undefined ? Boolean( eOpts.autoBlink ) : true;
		const autoBlinkVal = autoBlinkEnabled ? _computeAutoBlink( t ) : 0;
		const finalBlink = typeof eOpts.blink === 'number' && Number.isFinite( eOpts.blink )
			? MathUtils.clamp( eOpts.blink, 0, 1 )
			: autoBlinkVal;
		headRig.setBlink( finalBlink );

		let resolvedMouthOpen = null;

		if ( typeof eOpts.mouthOpen === 'number' && Number.isFinite( eOpts.mouthOpen ) ) {

			resolvedMouthOpen = MathUtils.clamp( eOpts.mouthOpen, 0, 1 );

		} else if ( typeof eOpts.talkEnergy === 'number' && eOpts.talkEnergy > 0.001 ) {

			const syllable = Math.max( 0, Math.sin( t * 14.5 ) * 0.55 + Math.sin( t * 23.2 + 0.8 ) * 0.45 );
			resolvedMouthOpen = MathUtils.clamp( eOpts.talkEnergy * ( 0.35 + syllable * 0.65 ), 0, 1 );

		} else if ( exprName === 'talking' ) {

			const syllable = Math.max( 0, Math.sin( t * 12.8 ) * 0.52 + Math.sin( t * 21.4 + 1.2 ) * 0.36 + 0.24 );
			resolvedMouthOpen = MathUtils.clamp( syllable * 0.72 * exprWeight, 0, 1 );

		}

		headRig.setMouthOpen( resolvedMouthOpen );

		// Subtle articulated jaw sync with mouth aperture
		const curOpen = headRig.getExpressionState().mouthOpen || 0;
		bones.jaw.rotation.x = curOpen * 0.24;

		if ( eOpts.lookTarget ) {

			headRig.lookAtTarget( eOpts.lookTarget );

		}

		// 8. 3-Layer StylizedHairRig Wind Sway & Accessory Secondary Animation
		if ( hairRig ) {

			hairRig.evaluate( t, {
				windStrength: eOpts.windStrength !== undefined ? eOpts.windStrength : 0.25,
				windDir: eOpts.windDir,
				headVelocity: eOpts.headVelocity
			} );

		}

		for ( let i = 0; i < mountedAccessories.length; i ++ ) {

			mountedAccessories[ i ].evaluate( t );

		}

		root.updateMatrixWorld( true );
		return characterHandle;

	}

	/**
	 * Disposes all internally owned geometries, materials, head, hair, outfit, and accessories.
	 * External caller-supplied `hairMaterial`, `eyePair`, `eyeMaterial`, and `materials` are preserved.
	 */
	function dispose() {

		headRig.dispose();

		if ( hairRig ) {

			hairRig.dispose();

		}

		if ( outfitRig ) {

			outfitRig.dispose();

		}

		for ( let i = 0; i < mountedAccessories.length; i ++ ) {

			mountedAccessories[ i ].dispose();

		}

		for ( let i = 0; i < ownedGeometries.length; i ++ ) {

			ownedGeometries[ i ].dispose();

		}

		for ( let i = 0; i < ownedMaterials.length; i ++ ) {

			ownedMaterials[ i ].dispose();

		}

		ownedGeometries.length = 0;
		ownedMaterials.length = 0;

	}

	const characterHandle = {
		isHeroCharacter: true,
		root,
		archetype: preset.id,
		outfitPreset: outfitRig ? outfitRig.preset : null,
		hairStyle: hairRig ? hairRig.style : null,
		height: H,
		footHeight: m.footHeight,
		bodyMetrics: m,
		bindHipsPosition,
		bones,
		face,
		head: headRig,
		hair: hairRig,
		outfit: outfitRig,
		accessories: mountedAccessories,
		targets,
		poles,
		footLocks,
		setExpression,
		setBlink,
		setMouthOpen,
		getExpressionState: headRig.getExpressionState,
		lookAtTarget: headRig.lookAtTarget,
		evaluate,
		updateIK,
		resetPose,
		dispose
	};

	// Initialize character directly into its appealing heroic contrapposto idle stance at t = 0
	evaluate( 0 );

	return characterHandle;

}
