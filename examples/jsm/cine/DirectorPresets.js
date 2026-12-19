import {
	Box3,
	CatmullRomCurve3,
	LineCurve3,
	MathUtils,
	Matrix4,
	Quaternion,
	Vector3
} from 'three';
import { CameraRig } from './CameraRig.js';

const _worldUp = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _fallbackUp = /*@__PURE__*/ new Vector3( 0, 0, - 1 );
const _zAxis = /*@__PURE__*/ new Vector3( 0, 0, 1 );
const _tmpBox = /*@__PURE__*/ new Box3();
const _tmpCenter = /*@__PURE__*/ new Vector3();
const _tmpSize = /*@__PURE__*/ new Vector3();
const _tmpCamDir = /*@__PURE__*/ new Vector3();
const _tmpForward = /*@__PURE__*/ new Vector3();
const _tmpRight = /*@__PURE__*/ new Vector3();
const _tmpCamUp = /*@__PURE__*/ new Vector3();
const _tmpTarget = /*@__PURE__*/ new Vector3();
const _tmpPos = /*@__PURE__*/ new Vector3();
const _tmpLookMat = /*@__PURE__*/ new Matrix4();
const _tmpQuat = /*@__PURE__*/ new Quaternion();
const _tmpRollQuat = /*@__PURE__*/ new Quaternion();
const _tmpFromDir = /*@__PURE__*/ new Vector3();
const _tmpToDir = /*@__PURE__*/ new Vector3();
const _tmpRotQuat = /*@__PURE__*/ new Quaternion();
const _tmpSlerpQuat = /*@__PURE__*/ new Quaternion();
const _identityQuat = /*@__PURE__*/ new Quaternion();

/**
 * Standard cinema shot-grammar framing catalog.
 *
 * Each preset defines the vertical fraction of the frame filled by the subject's height
 * (`frameFraction`), recommended lens `focalLength` (mm, Full Frame 36x24mm reference),
 * normalized `verticalAnchor` along the subject's height (`0` bottom to `1` top),
 * default `headroom` fraction, camera `elevationDeg`, `azimuthDeg`, `dutchRollDeg`,
 * and horizontal `ruleOfThirdsX` placement in `[-1, 1]`.
 *
 * @constant
 * @type {Object<string, Object>}
 */
const SHOT_SIZES = Object.freeze( {
	EXTREME_CLOSE_UP: Object.freeze( {
		name: 'EXTREME_CLOSE_UP',
		code: 'ECU',
		frameFraction: 0.92,
		focalLength: 100,
		verticalAnchor: 0.85,
		headroom: 0.04,
		elevationDeg: 0,
		azimuthDeg: 0,
		dutchRollDeg: 0,
		ruleOfThirdsX: 0
	} ),
	CLOSE_UP: Object.freeze( {
		name: 'CLOSE_UP',
		code: 'CU',
		frameFraction: 0.80,
		focalLength: 85,
		verticalAnchor: 0.80,
		headroom: 0.08,
		elevationDeg: 0,
		azimuthDeg: 0,
		dutchRollDeg: 0,
		ruleOfThirdsX: 0
	} ),
	MEDIUM_CLOSE_UP: Object.freeze( {
		name: 'MEDIUM_CLOSE_UP',
		code: 'MCU',
		frameFraction: 0.72,
		focalLength: 65,
		verticalAnchor: 0.72,
		headroom: 0.10,
		elevationDeg: 0,
		azimuthDeg: 0,
		dutchRollDeg: 0,
		ruleOfThirdsX: 0
	} ),
	MEDIUM: Object.freeze( {
		name: 'MEDIUM',
		code: 'MS',
		frameFraction: 0.62,
		focalLength: 50,
		verticalAnchor: 0.60,
		headroom: 0.12,
		elevationDeg: 0,
		azimuthDeg: 0,
		dutchRollDeg: 0,
		ruleOfThirdsX: 0
	} ),
	MEDIUM_WIDE: Object.freeze( {
		name: 'MEDIUM_WIDE',
		code: 'MWS',
		frameFraction: 0.50,
		focalLength: 40,
		verticalAnchor: 0.55,
		headroom: 0.14,
		elevationDeg: 0,
		azimuthDeg: 0,
		dutchRollDeg: 0,
		ruleOfThirdsX: 0
	} ),
	WIDE: Object.freeze( {
		name: 'WIDE',
		code: 'WS',
		frameFraction: 0.36,
		focalLength: 28,
		verticalAnchor: 0.50,
		headroom: 0.16,
		elevationDeg: 0,
		azimuthDeg: 0,
		dutchRollDeg: 0,
		ruleOfThirdsX: 0
	} ),
	ESTABLISHING: Object.freeze( {
		name: 'ESTABLISHING',
		code: 'ELS',
		frameFraction: 0.20,
		focalLength: 21,
		verticalAnchor: 0.50,
		headroom: 0.22,
		elevationDeg: 6,
		azimuthDeg: 0,
		dutchRollDeg: 0,
		ruleOfThirdsX: 0
	} ),
	LOW_ANGLE_HERO: Object.freeze( {
		name: 'LOW_ANGLE_HERO',
		code: 'LOW',
		frameFraction: 0.68,
		focalLength: 35,
		verticalAnchor: 0.52,
		headroom: 0.10,
		elevationDeg: - 18,
		azimuthDeg: 15,
		dutchRollDeg: 0,
		ruleOfThirdsX: 0
	} ),
	HIGH_ANGLE: Object.freeze( {
		name: 'HIGH_ANGLE',
		code: 'HIGH',
		frameFraction: 0.55,
		focalLength: 40,
		verticalAnchor: 0.50,
		headroom: 0.15,
		elevationDeg: 28,
		azimuthDeg: 0,
		dutchRollDeg: 0,
		ruleOfThirdsX: 0
	} ),
	OVER_THE_SHOULDER: Object.freeze( {
		name: 'OVER_THE_SHOULDER',
		code: 'OTS',
		frameFraction: 0.68,
		focalLength: 50,
		verticalAnchor: 0.72,
		headroom: 0.11,
		elevationDeg: 2,
		azimuthDeg: 32,
		dutchRollDeg: 0,
		ruleOfThirdsX: 0.5
	} ),
	TWO_SHOT: Object.freeze( {
		name: 'TWO_SHOT',
		code: '2S',
		frameFraction: 0.56,
		focalLength: 40,
		verticalAnchor: 0.55,
		headroom: 0.14,
		elevationDeg: 0,
		azimuthDeg: 0,
		dutchRollDeg: 0,
		ruleOfThirdsX: 0
	} ),
	DUTCH_TILT: Object.freeze( {
		name: 'DUTCH_TILT',
		code: 'DUTCH',
		frameFraction: 0.64,
		focalLength: 35,
		verticalAnchor: 0.55,
		headroom: 0.12,
		elevationDeg: - 4,
		azimuthDeg: 12,
		dutchRollDeg: 15,
		ruleOfThirdsX: 0
	} )
} );

const _SHOT_CODE_MAP = Object.freeze( {
	ECU: 'EXTREME_CLOSE_UP',
	CU: 'CLOSE_UP',
	MCU: 'MEDIUM_CLOSE_UP',
	MS: 'MEDIUM',
	MWS: 'MEDIUM_WIDE',
	WS: 'WIDE',
	ELS: 'ESTABLISHING',
	LOW: 'LOW_ANGLE_HERO',
	HIGH: 'HIGH_ANGLE',
	OTS: 'OVER_THE_SHOULDER',
	'2S': 'TWO_SHOT',
	DUTCH: 'DUTCH_TILT'
} );

/**
 * Supported deterministic camera move types for {@link createCameraMove}.
 *
 * @constant
 * @type {ReadonlyArray<string>}
 */
const CAMERA_MOVE_TYPES = Object.freeze( [
	'dollyIn',
	'dollyOut',
	'orbitArc',
	'craneReveal',
	'pushInTrack',
	'whipPan',
	'dollyZoom'
] );

/**
 * C2 quintic smootherstep easing in `[0, 1]`.
 *
 * @private
 * @param {number} u - Normalized parameter in `[0, 1]`.
 * @return {number} Eased value in `[0, 1]`.
 */
function _smootherstep( u ) {

	const t = Math.max( 0, Math.min( 1, u ) );
	return t * t * t * ( t * ( t * 6 - 15 ) + 10 );

}

/**
 * High-velocity quartic S-curve easing tailored for whip-pan motion blur.
 *
 * @private
 * @param {number} u - Normalized parameter in `[0, 1]`.
 * @return {number} Eased value in `[0, 1]`.
 */
function _whipCurve( u ) {

	const t = Math.max( 0, Math.min( 1, u ) );

	if ( t < 0.5 ) {

		const a = 2 * t;
		return 0.5 * a * a * a * a;

	}

	const b = 2 * ( 1 - t );
	return 1 - 0.5 * b * b * b * b;

}

/**
 * Resolves a shot size specification (preset key, short cinema code, preset object,
 * or numeric vertical frame fraction) into a normalized framing preset descriptor.
 *
 * @private
 * @param {(string|number|Object)} [shotSize='MEDIUM'] - Shot size identifier or fraction.
 * @return {Object} Resolved preset parameters.
 */
function _resolveShotSize( shotSize = 'MEDIUM' ) {

	if ( typeof shotSize === 'number' ) {

		if ( ! Number.isFinite( shotSize ) || shotSize <= 0 ) {

			throw new Error( `DirectorPresets: Numeric shotSize must be finite and > 0 (got ${ shotSize }).` );

		}

		return {
			name: 'CUSTOM',
			code: 'CUSTOM',
			frameFraction: shotSize,
			focalLength: 50,
			verticalAnchor: 0.5,
			headroom: 0.12,
			elevationDeg: 0,
			azimuthDeg: 0,
			dutchRollDeg: 0,
			ruleOfThirdsX: 0
		};

	}

	if ( typeof shotSize === 'object' && shotSize !== null && typeof shotSize.frameFraction === 'number' ) {

		return shotSize;

	}

	if ( typeof shotSize === 'string' ) {

		const key = shotSize.trim().toUpperCase();
		const canonical = SHOT_SIZES[ key ] ? key : _SHOT_CODE_MAP[ key ];

		if ( canonical && SHOT_SIZES[ canonical ] ) {

			return SHOT_SIZES[ canonical ];

		}

	}

	throw new Error( `DirectorPresets: Unknown shotSize "${ shotSize }".` );

}

/**
 * Computes the exact world-space `Box3` bounding a subject `Object3D`, array of `Object3D`s,
 * or existing `Box3`.
 *
 * @private
 * @param {(Object3D|Array<Object3D>|Box3)} subjectOrBox - Subject target.
 * @param {Box3} [target] - Optional output `Box3`.
 * @return {Box3} World-space bounding box.
 */
function _computeSubjectBox( subjectOrBox, target = new Box3() ) {

	target.makeEmpty();

	if ( ! subjectOrBox ) {

		throw new Error( 'DirectorPresets: subjectOrBox is required.' );

	}

	if ( subjectOrBox.isBox3 ) {

		target.copy( subjectOrBox );

	} else if ( Array.isArray( subjectOrBox ) ) {

		if ( subjectOrBox.length === 0 ) {

			throw new Error( 'DirectorPresets: subjectOrBox array must not be empty.' );

		}

		for ( let i = 0; i < subjectOrBox.length; i ++ ) {

			const item = subjectOrBox[ i ];

			if ( ! item ) continue;

			if ( item.isBox3 ) {

				target.union( item );

			} else if ( item.isObject3D ) {

				item.updateWorldMatrix( true, true );
				_tmpBox.setFromObject( item );

				if ( _tmpBox.isEmpty() ) {

					_tmpCenter.setFromMatrixPosition( item.matrixWorld );
					_tmpBox.setFromCenterAndSize( _tmpCenter, _tmpSize.set( 1, 1, 1 ) );

				}

				target.union( _tmpBox );

			} else if ( item.isVector3 ) {

				target.expandByPoint( item );

			}

		}

	} else if ( subjectOrBox.isObject3D ) {

		subjectOrBox.updateWorldMatrix( true, true );
		target.setFromObject( subjectOrBox );

		if ( target.isEmpty() ) {

			_tmpCenter.setFromMatrixPosition( subjectOrBox.matrixWorld );
			target.setFromCenterAndSize( _tmpCenter, _tmpSize.set( 1, 1, 1 ) );

		}

	} else if ( subjectOrBox.isVector3 ) {

		target.setFromCenterAndSize( subjectOrBox, _tmpSize.set( 1, 1, 1 ) );

	} else {

		throw new Error( 'DirectorPresets: Unsupported subjectOrBox type.' );

	}

	if ( target.isEmpty() ) {

		target.setFromCenterAndSize( _tmpCenter.set( 0, 0, 0 ), _tmpSize.set( 1, 1, 1 ) );

	}

	return target;

}

/**
 * Extracts a world-space point from a `Vector3`, `Object3D`, or `Box3`.
 *
 * @private
 * @param {(Vector3|Object3D|Box3)} targetSpec - Target specification.
 * @param {Vector3} out - Output vector.
 * @return {Vector3} Resolved world position.
 */
function _resolvePoint( targetSpec, out ) {

	if ( targetSpec.isVector3 ) {

		return out.copy( targetSpec );

	}

	if ( targetSpec.isBox3 ) {

		return targetSpec.getCenter( out );

	}

	if ( targetSpec.isObject3D ) {

		const box = _computeSubjectBox( targetSpec, _tmpBox );
		return box.getCenter( out );

	}

	if ( Array.isArray( targetSpec ) ) {

		return out.set( targetSpec[ 0 ] || 0, targetSpec[ 1 ] || 0, targetSpec[ 2 ] || 0 );

	}

	throw new Error( 'DirectorPresets: Invalid target point specification.' );

}

/**
 * Computes orthonormal camera basis vectors (`camDir` from target to camera,
 * `right`, and `camUp`) from spherical `(azimuthDeg, elevationDeg)`.
 *
 * @private
 * @param {number} azimuthDeg - Azimuth angle in degrees (`0` places camera on `+Z`).
 * @param {number} elevationDeg - Elevation angle in degrees (`0` level, `+` high angle, `-` low angle).
 * @param {Vector3} outCamDir - Unit vector from target toward camera.
 * @param {Vector3} outRight - Camera right unit vector.
 * @param {Vector3} outCamUp - Camera true up unit vector.
 */
function _computeCameraBasis( azimuthDeg, elevationDeg, outCamDir, outRight, outCamUp ) {

	const az = MathUtils.DEG2RAD * azimuthDeg;
	const el = MathUtils.DEG2RAD * Math.max( - 89.5, Math.min( 89.5, elevationDeg ) );
	const cosEl = Math.cos( el );

	outCamDir.set(
		cosEl * Math.sin( az ),
		Math.sin( el ),
		cosEl * Math.cos( az )
	).normalize();

	_tmpForward.copy( outCamDir ).negate();

	const upRef = Math.abs( outCamDir.y ) > 0.999 ? _fallbackUp : _worldUp;
	outRight.crossVectors( _tmpForward, upRef ).normalize();
	outCamUp.crossVectors( outRight, _tmpForward ).normalize();

}

/**
 * Returns the camera's effective vertical FOV in radians (accounting for `zoom` and `CineCamera` lens).
 *
 * @private
 * @param {PerspectiveCamera} camera - Perspective or cinema camera.
 * @return {number} Effective vertical FOV in radians.
 */
function _getEffectiveVerticalFovRad( camera ) {

	const fovDeg = typeof camera.getEffectiveFOV === 'function' ? camera.getEffectiveFOV() : camera.fov;
	return MathUtils.DEG2RAD * Math.max( 1e-3, fovDeg );

}

/**
 * Computes the analytic vertical-FOV framing distance, accounting for `CineCamera` focus
 * breathing via fixed-point iteration when `syncCameraLens` is enabled.
 *
 * @private
 * @param {PerspectiveCamera} camera - Camera instance.
 * @param {number} subjectHeight - Subject vertical height in world units.
 * @param {number} frameFraction - Target vertical fraction of the frame (`> 0`).
 * @param {boolean} syncCameraLens - Whether to update `camera.focusDistance` and `updateLens()`.
 * @param {number} [subjectWidth=0] - Optional subject width for horizontal fit.
 * @param {boolean} [fitWidth=false] - Whether to also pull back to fit subject width.
 * @return {number} Exact framing distance in world units.
 */
function _solveFramingDistance( camera, subjectHeight, frameFraction, syncCameraLens, subjectWidth = 0, fitWidth = false ) {

	const safeH = Math.max( 1e-4, subjectHeight );
	const safeFrac = Math.max( 1e-4, frameFraction );
	const aspect = Math.max( 1e-3, camera.aspect || 1 );

	const computeDistForFov = ( vfovRad ) => {

		const tanHalfV = Math.max( 1e-6, Math.tan( 0.5 * vfovRad ) );
		let d = safeH / ( 2 * safeFrac * tanHalfV );

		if ( fitWidth && subjectWidth > 0 ) {

			const dWidth = subjectWidth / ( 2 * safeFrac * tanHalfV * aspect );
			if ( dWidth > d ) d = dWidth;

		}

		return Math.max( ( camera.near || 0.01 ) * 1.1, d );

	};

	if ( camera.isCineCamera && syncCameraLens ) {

		camera.updateLens();
		let dist = computeDistForFov( _getEffectiveVerticalFovRad( camera ) );

		// Fixed-point iteration converges CineCamera focus breathing to < 1e-12 in 4 passes
		for ( let i = 0; i < 5; i ++ ) {

			camera.focusDistance = dist;
			camera.updateLens();
			dist = computeDistForFov( _getEffectiveVerticalFovRad( camera ) );

		}

		camera.focusDistance = dist;
		camera.updateLens();

		return dist;

	}

	const dist = computeDistForFov( _getEffectiveVerticalFovRad( camera ) );

	if ( syncCameraLens ) {

		camera.focus = dist;

	}

	return dist;

}

/**
 * Pure framing calculation given a `subjectBox`, camera, and resolved options.
 *
 * @private
 * @param {PerspectiveCamera} camera - Camera instance.
 * @param {Box3} subjectBox - Subject world bounding box.
 * @param {Object} options - Framing options.
 * @param {boolean} mutateCamera - Whether to write transform and focus to `camera`.
 * @return {{ position: Vector3, target: Vector3, distance: number, focusDistance: number, subjectBox: Box3, frameFraction: number, headroom: number, azimuthDeg: number, elevationDeg: number, dutchRollDeg: number, ruleOfThirdsX: number }} Computed framing result.
 */
function _computeFraming( camera, subjectBox, options, mutateCamera ) {

	const preset = _resolveShotSize( options.shotSize !== undefined ? options.shotSize : 'MEDIUM' );
	const frameFraction = preset.frameFraction;
	const headroom = options.headroom !== undefined ? options.headroom : ( preset.headroom !== undefined ? preset.headroom : 0.12 );
	const ruleOfThirdsX = Math.max( - 1, Math.min( 1, options.ruleOfThirdsX !== undefined ? options.ruleOfThirdsX : ( preset.ruleOfThirdsX || 0 ) ) );
	const azimuthDeg = options.azimuthDeg !== undefined ? options.azimuthDeg : ( preset.azimuthDeg || 0 );
	const elevationDeg = options.elevationDeg !== undefined ? options.elevationDeg : ( preset.elevationDeg || 0 );
	const dutchRollDeg = options.dutchRollDeg !== undefined ? options.dutchRollDeg : ( preset.dutchRollDeg || 0 );
	const fitWidth = Boolean( options.fitWidth );

	if ( mutateCamera ) {

		const targetFocal = options.focalLength !== undefined
			? options.focalLength
			: ( options.applyPresetLens === true ? preset.focalLength : undefined );

		if ( targetFocal !== undefined ) {

			if ( camera.isCineCamera ) {

				camera.focalLength = targetFocal;
				camera.updateLens();

			} else if ( typeof camera.setFocalLength === 'function' ) {

				camera.setFocalLength( targetFocal );

			}

		}

	}

	subjectBox.getCenter( _tmpCenter );
	subjectBox.getSize( _tmpSize );

	const subjectHeight = Math.max( 1e-4, _tmpSize.y );
	const subjectWidth = Math.max( _tmpSize.x, _tmpSize.z );

	const distance = _solveFramingDistance( camera, subjectHeight, frameFraction, mutateCamera, subjectWidth, fitWidth );
	const vfovRad = _getEffectiveVerticalFovRad( camera );
	const tanHalfV = Math.max( 1e-6, Math.tan( 0.5 * vfovRad ) );
	const visibleHeight = 2 * distance * tanHalfV;
	const visibleWidth = visibleHeight * Math.max( 1e-3, camera.aspect || 1 );

	_computeCameraBasis( azimuthDeg, elevationDeg, _tmpCamDir, _tmpRight, _tmpCamUp );

	// Vertical aim shift placing subject top at exact `headroom` below top frame edge
	const verticalOffset = ( 0.5 * frameFraction + headroom - 0.5 ) * visibleHeight;

	// Horizontal aim shift placing subject at x_NDC = ruleOfThirdsX / 3
	const horizontalOffset = ( ruleOfThirdsX / 3 ) * ( 0.5 * visibleWidth );

	_tmpTarget.copy( _tmpCenter )
		.addScaledVector( _tmpCamUp, verticalOffset )
		.addScaledVector( _tmpRight, - horizontalOffset );

	_tmpPos.copy( _tmpTarget ).addScaledVector( _tmpCamDir, distance );

	if ( mutateCamera ) {

		const upRef = Math.abs( _tmpCamDir.y ) > 0.999 ? _fallbackUp : _worldUp;
		_tmpLookMat.lookAt( _tmpPos, _tmpTarget, upRef );
		_tmpQuat.setFromRotationMatrix( _tmpLookMat );

		if ( dutchRollDeg !== 0 ) {

			_tmpRollQuat.setFromAxisAngle( _zAxis, MathUtils.DEG2RAD * dutchRollDeg );
			_tmpQuat.multiply( _tmpRollQuat );

		}

		camera.position.copy( _tmpPos );
		camera.quaternion.copy( _tmpQuat );
		camera.updateMatrixWorld( true );

	}

	return {
		position: _tmpPos.clone(),
		target: _tmpTarget.clone(),
		distance,
		focusDistance: distance,
		subjectBox: subjectBox.clone(),
		frameFraction,
		headroom,
		azimuthDeg,
		elevationDeg,
		dutchRollDeg,
		ruleOfThirdsX
	};

}

/**
 * Analytically positions and aims `camera` to frame `subjectOrBox` using cinema shot grammar.
 *
 * Computes the exact world `Box3` of an `Object3D`, array of `Object3D`s (e.g. `TWO_SHOT`),
 * or existing `Box3`, solves the distance from the camera's vertical FOV so the subject fills
 * the requested `shotSize` fraction with accurate headroom, horizontal rule-of-thirds offset,
 * spherical azimuth/elevation, and optional Dutch roll. Automatically sets `camera.focusDistance`
 * (and solves focus-breathing convergence) when `camera.isCineCamera` is true.
 *
 * @param {PerspectiveCamera} camera - Target `PerspectiveCamera` or `CineCamera`.
 * @param {(Object3D|Array<Object3D>|Box3)} subjectOrBox - Subject mesh/group, array of subjects, or world `Box3`.
 * @param {Object} [options] - Framing configuration.
 * @param {(string|number|Object)} [options.shotSize='MEDIUM'] - Key or short code from {@link SHOT_SIZES}, preset object, or custom vertical frame fraction.
 * @param {number} [options.headroom] - Fraction of frame height above subject top (defaults to preset headroom or `0.12`).
 * @param {number} [options.ruleOfThirdsX] - Horizontal rule-of-thirds offset in `[-1, 1]` (`-1` left third, `0` center, `+1` right third).
 * @param {number} [options.azimuthDeg] - Camera azimuth angle in degrees (`0` places camera on `+Z`).
 * @param {number} [options.elevationDeg] - Camera elevation angle in degrees (`+` high angle, `-` low angle).
 * @param {number} [options.dutchRollDeg] - Camera roll tilt in degrees around optical axis.
 * @param {number} [options.focalLength] - Optional focal length override in millimeters.
 * @param {boolean} [options.applyPresetLens=false] - Whether to apply the preset's recommended `focalLength`.
 * @param {boolean} [options.fitWidth=false] - Whether to pull back further if subject width exceeds horizontal framing.
 * @return {{ position: Vector3, target: Vector3, distance: number, focusDistance: number, subjectBox: Box3 }} Computed framing pose and metrics.
 */
function frameSubject( camera, subjectOrBox, options = {} ) {

	if ( ! camera ) {

		throw new Error( 'DirectorPresets.frameSubject: camera is required.' );

	}

	const subjectBox = _computeSubjectBox( subjectOrBox );
	const result = _computeFraming( camera, subjectBox, options, true );

	return {
		position: result.position,
		target: result.target,
		distance: result.distance,
		focusDistance: result.focusDistance,
		subjectBox: result.subjectBox
	};

}

/**
 * Generates deterministic pure-time cinematic camera choreography backed by {@link CameraRig}.
 *
 * Supported `moveType` presets:
 * - `'dollyIn'` — Smooth rail push-in tightening from `startShotSize` to `endShotSize` with continuous rack focus.
 * - `'dollyOut'` — Smooth pull-back reveal from `startShotSize` to `endShotSize` with continuous rack focus.
 * - `'orbitArc'` — Smooth spline arc around the subject (`arcDeg = 45`, optional elevation rise).
 * - `'craneReveal'` — Dramatic crane boom rise and sweep using `CameraRig` `'crane'` mode.
 * - `'pushInTrack'` — Lateral trucking move pushing slightly inward while locking subject on rule-of-thirds.
 * - `'whipPan'` — Fast S-curve swish pan from `fromTarget` to `toTarget` (ideal for real shutter motion blur).
 * - `'dollyZoom'` — True Hitchcock Vertigo dolly-zoom varying `focalLength` while tracking distance analytically to keep the subject's screen height pixel-constant.
 *
 * @param {PerspectiveCamera} camera - Target `PerspectiveCamera` or `CineCamera`.
 * @param {(Object3D|Array<Object3D>|Box3)} subjectOrBox - Hero subject(s) or world bounding box.
 * @param {string} moveType - One of {@link CAMERA_MOVE_TYPES}.
 * @param {Object} [options] - Move-specific choreography options.
 * @return {{ rig: CameraRig, evaluate: function(number): PerspectiveCamera, duration: number, moveType: string }} Deterministic camera move controller.
 */
function createCameraMove( camera, subjectOrBox, moveType, options = {} ) {

	if ( ! camera ) {

		throw new Error( 'DirectorPresets.createCameraMove: camera is required.' );

	}

	if ( ! CAMERA_MOVE_TYPES.includes( moveType ) ) {

		throw new Error( `DirectorPresets.createCameraMove: Unknown moveType "${ moveType }". Expected one of: ${ CAMERA_MOVE_TYPES.join( ', ' ) }.` );

	}

	const subjectBox = _computeSubjectBox( subjectOrBox );
	const subjectCenter = subjectBox.getCenter( new Vector3() );
	const subjectSize = subjectBox.getSize( new Vector3() );
	const subjectHeight = Math.max( 1e-4, subjectSize.y );

	const loop = Boolean( options.loop );
	const handheld = options.handheld;
	const focusOffset = options.focusOffset || 0;

	if ( moveType === 'dollyIn' || moveType === 'dollyOut' ) {

		const isIn = moveType === 'dollyIn';
		const duration = options.duration !== undefined ? options.duration : 3.0;
		const easing = options.easing !== undefined ? options.easing : _smootherstep;
		const startShotSize = options.startShotSize !== undefined ? options.startShotSize : ( isIn ? 'WIDE' : 'CLOSE_UP' );
		const endShotSize = options.endShotSize !== undefined ? options.endShotSize : ( isIn ? 'CLOSE_UP' : 'WIDE' );

		const startFrame = _computeFraming( camera, subjectBox, { ...options, shotSize: startShotSize }, false );
		const endFrame = _computeFraming( camera, subjectBox, {
			...options,
			shotSize: endShotSize,
			azimuthDeg: options.endAzimuthDeg !== undefined ? options.endAzimuthDeg : startFrame.azimuthDeg,
			elevationDeg: options.endElevationDeg !== undefined ? options.endElevationDeg : startFrame.elevationDeg,
			dutchRollDeg: options.endDutchRollDeg !== undefined ? options.endDutchRollDeg : startFrame.dutchRollDeg
		}, false );

		const startRollRad = MathUtils.DEG2RAD * startFrame.dutchRollDeg;
		const endRollRad = MathUtils.DEG2RAD * endFrame.dutchRollDeg;

		const rig = new CameraRig( camera, {
			mode: 'spline',
			positionCurve: new LineCurve3( startFrame.position, endFrame.position ),
			targetCurve: new LineCurve3( startFrame.target, endFrame.target ),
			duration,
			easing,
			loop,
			rollFn: ( u ) => MathUtils.lerp( startRollRad, endRollRad, u ),
			rackFocus: { enabled: true, target: subjectCenter.clone(), offset: focusOffset },
			handheld
		} );

		return {
			rig,
			evaluate: ( t ) => rig.evaluate( t ),
			duration,
			moveType
		};

	}

	if ( moveType === 'orbitArc' ) {

		const duration = options.duration !== undefined ? options.duration : 4.0;
		const easing = options.easing !== undefined ? options.easing : _smootherstep;
		const shotSize = options.shotSize !== undefined ? options.shotSize : 'MEDIUM';
		const arcDeg = options.arcDeg !== undefined ? options.arcDeg : 45;
		const baseFrame = _computeFraming( camera, subjectBox, { ...options, shotSize }, false );
		const startAz = options.startAzimuthDeg !== undefined ? options.startAzimuthDeg : baseFrame.azimuthDeg;
		const startEl = options.startElevationDeg !== undefined ? options.startElevationDeg : baseFrame.elevationDeg;
		const endEl = options.endElevationDeg !== undefined
			? options.endElevationDeg
			: startEl + ( options.elevationRiseDeg !== undefined ? options.elevationRiseDeg : 0 );
		const sampleCount = Math.max( 4, Math.round( options.samples !== undefined ? options.samples : 16 ) );

		const posPoints = [];
		const targetPoints = [];

		for ( let i = 0; i <= sampleCount; i ++ ) {

			const frac = i / sampleCount;
			const az = startAz + arcDeg * frac;
			const el = MathUtils.lerp( startEl, endEl, frac );
			const f = _computeFraming( camera, subjectBox, {
				...options,
				shotSize,
				azimuthDeg: az,
				elevationDeg: el
			}, false );
			posPoints.push( f.position );
			targetPoints.push( f.target );

		}

		const rig = new CameraRig( camera, {
			mode: 'spline',
			positionCurve: new CatmullRomCurve3( posPoints ),
			targetCurve: new CatmullRomCurve3( targetPoints ),
			duration,
			easing,
			loop,
			roll: MathUtils.DEG2RAD * baseFrame.dutchRollDeg,
			rackFocus: { enabled: true, target: subjectCenter.clone(), offset: focusOffset },
			handheld
		} );

		return {
			rig,
			evaluate: ( t ) => rig.evaluate( t ),
			duration,
			moveType
		};

	}

	if ( moveType === 'craneReveal' ) {

		const duration = options.duration !== undefined ? options.duration : 4.0;
		const easing = options.easing !== undefined ? options.easing : _smootherstep;
		const shotSize = options.shotSize !== undefined ? options.shotSize : 'MEDIUM_WIDE';
		const baseFrame = _computeFraming( camera, subjectBox, { ...options, shotSize }, false );

		const pivot = options.pivot ? options.pivot.clone() : baseFrame.target.clone();
		const startArm = options.startArmLength !== undefined ? options.startArmLength : ( options.armLength !== undefined ? options.armLength : baseFrame.distance );
		const endArm = options.endArmLength !== undefined ? options.endArmLength : ( options.armLength !== undefined ? options.armLength : baseFrame.distance * 1.45 );

		const startBoomRad = MathUtils.DEG2RAD * ( options.startBoomDeg !== undefined ? options.startBoomDeg : 5 );
		const endBoomRad = MathUtils.DEG2RAD * ( options.endBoomDeg !== undefined ? options.endBoomDeg : 38 );
		const startSwingRad = MathUtils.DEG2RAD * ( options.startSwingDeg !== undefined ? options.startSwingDeg : ( baseFrame.azimuthDeg - 15 ) );
		const endSwingRad = MathUtils.DEG2RAD * ( options.endSwingDeg !== undefined ? options.endSwingDeg : ( baseFrame.azimuthDeg + 25 ) );
		const rollRad = MathUtils.DEG2RAD * baseFrame.dutchRollDeg;

		const rig = new CameraRig( camera, {
			mode: 'crane',
			pivot,
			armLength: startArm,
			duration,
			easing,
			loop,
			boomAngleFn: ( u ) => MathUtils.lerp( startBoomRad, endBoomRad, u ),
			swingAngleFn: ( u ) => MathUtils.lerp( startSwingRad, endSwingRad, u ),
			headRoll: rollRad,
			targetPosition: baseFrame.target.clone(),
			rackFocus: { enabled: true, target: subjectCenter.clone(), offset: focusOffset },
			handheld
		} );

		const evaluate = ( t ) => {

			const dur = Math.max( 1e-6, rig.duration );
			let uRaw = t / dur;
			uRaw = rig.loop ? ( ( uRaw % 1 ) + 1 ) % 1 : Math.max( 0, Math.min( 1, uRaw ) );
			const u = typeof rig.easing === 'function' ? rig.easing( uRaw ) : uRaw;

			rig.armLength = MathUtils.lerp( startArm, endArm, u );
			return rig.evaluate( t );

		};

		return {
			rig,
			evaluate,
			duration,
			moveType
		};

	}

	if ( moveType === 'pushInTrack' ) {

		const duration = options.duration !== undefined ? options.duration : 3.5;
		const easing = options.easing !== undefined ? options.easing : _smootherstep;
		const shotSize = options.shotSize !== undefined ? options.shotSize : 'MEDIUM';
		const ruleOfThirdsX = options.ruleOfThirdsX !== undefined ? options.ruleOfThirdsX : - 0.75;
		const baseFrame = _computeFraming( camera, subjectBox, { ...options, shotSize, ruleOfThirdsX }, false );

		const trackDistance = options.trackDistance !== undefined ? options.trackDistance : baseFrame.distance * 0.65;
		const pushInRatio = options.pushInRatio !== undefined ? options.pushInRatio : 0.2;
		const sampleCount = Math.max( 4, Math.round( options.samples !== undefined ? options.samples : 12 ) );

		const baseCamDir = new Vector3();
		const baseRight = new Vector3();
		const baseUp = new Vector3();
		_computeCameraBasis( baseFrame.azimuthDeg, baseFrame.elevationDeg, baseCamDir, baseRight, baseUp );

		const vfovRad = _getEffectiveVerticalFovRad( camera );
		const tanHalfV = Math.max( 1e-6, Math.tan( 0.5 * vfovRad ) );
		const aspect = Math.max( 1e-3, camera.aspect || 1 );

		const posPoints = [];
		const targetPoints = [];

		for ( let i = 0; i <= sampleCount; i ++ ) {

			const frac = i / sampleCount;
			const lateral = ( frac - 0.5 ) * trackDistance;
			const forwardDist = Math.max( ( camera.near || 0.01 ) * 2, baseFrame.distance * ( 1 - pushInRatio * frac ) );

			// Position moves laterally along track rail while pushing forward
			const pos = subjectCenter.clone()
				.addScaledVector( baseCamDir, forwardDist )
				.addScaledVector( baseRight, lateral );

			// Compute local look frame toward subject and apply rule-of-thirds + headroom offset
			const toSubj = subjectCenter.clone().sub( pos );
			const dist = Math.max( 1e-4, toSubj.length() );
			const fwd = toSubj.clone().divideScalar( dist );
			const right = new Vector3().crossVectors( fwd, _worldUp ).normalize();
			const up = new Vector3().crossVectors( right, fwd ).normalize();

			const visH = 2 * dist * tanHalfV;
			const visW = visH * aspect;
			const curFrac = subjectHeight / Math.max( 1e-4, visH );
			const vOff = ( 0.5 * curFrac + baseFrame.headroom - 0.5 ) * visH;
			const hOff = ( ruleOfThirdsX / 3 ) * ( 0.5 * visW );

			const tgt = subjectCenter.clone()
				.addScaledVector( up, vOff )
				.addScaledVector( right, - hOff );

			posPoints.push( pos );
			targetPoints.push( tgt );

		}

		const rig = new CameraRig( camera, {
			mode: 'spline',
			positionCurve: new CatmullRomCurve3( posPoints ),
			targetCurve: new CatmullRomCurve3( targetPoints ),
			duration,
			easing,
			loop,
			roll: MathUtils.DEG2RAD * baseFrame.dutchRollDeg,
			rackFocus: { enabled: true, target: subjectCenter.clone(), offset: focusOffset },
			handheld
		} );

		return {
			rig,
			evaluate: ( t ) => rig.evaluate( t ),
			duration,
			moveType
		};

	}

	if ( moveType === 'whipPan' ) {

		const duration = options.duration !== undefined ? options.duration : 0.6;
		const easing = options.easing !== undefined ? options.easing : _whipCurve;
		const shotSize = options.shotSize !== undefined ? options.shotSize : 'MEDIUM';
		const baseFrame = _computeFraming( camera, subjectBox, { ...options, shotSize }, false );

		const camPos = options.position ? options.position.clone() : baseFrame.position.clone();
		const fromTarget = options.fromTarget ? _resolvePoint( options.fromTarget, new Vector3() ) : baseFrame.target.clone();
		let toTarget;

		if ( options.toTarget ) {

			toTarget = _resolvePoint( options.toTarget, new Vector3() );

		} else {

			const panAngleRad = MathUtils.DEG2RAD * ( options.panAngleDeg !== undefined ? options.panAngleDeg : 90 );
			const offset = fromTarget.clone().sub( camPos ).applyAxisAngle( _worldUp, panAngleRad );
			toTarget = camPos.clone().add( offset );

		}

		// Spherical interpolation of view directions so angular velocity profile stays pure
		const fromVec = fromTarget.clone().sub( camPos );
		const toVec = toTarget.clone().sub( camPos );
		const fromDist = Math.max( 1e-4, fromVec.length() );
		const toDist = Math.max( 1e-4, toVec.length() );
		_tmpFromDir.copy( fromVec ).divideScalar( fromDist );
		_tmpToDir.copy( toVec ).divideScalar( toDist );
		_tmpRotQuat.setFromUnitVectors( _tmpFromDir, _tmpToDir );

		const sampleCount = 16;
		const targetPoints = [];

		for ( let i = 0; i <= sampleCount; i ++ ) {

			const frac = i / sampleCount;
			_tmpSlerpQuat.copy( _identityQuat ).slerp( _tmpRotQuat, frac );
			const dir = _tmpFromDir.clone().applyQuaternion( _tmpSlerpQuat );
			const dist = MathUtils.lerp( fromDist, toDist, frac );
			targetPoints.push( camPos.clone().addScaledVector( dir, dist ) );

		}

		const rig = new CameraRig( camera, {
			mode: 'spline',
			basePosition: camPos,
			targetCurve: new CatmullRomCurve3( targetPoints ),
			duration,
			easing,
			loop,
			roll: MathUtils.DEG2RAD * baseFrame.dutchRollDeg,
			rackFocus: { enabled: true, offset: focusOffset },
			handheld
		} );

		return {
			rig,
			evaluate: ( t ) => rig.evaluate( t ),
			duration,
			moveType
		};

	}

	// 'dollyZoom' — True Hitchcock Vertigo Dolly-Zoom!
	const duration = options.duration !== undefined ? options.duration : 3.5;
	const easing = options.easing !== undefined ? options.easing : _smootherstep;
	const startFocalLength = options.startFocalLength !== undefined ? options.startFocalLength : 24;
	const endFocalLength = options.endFocalLength !== undefined ? options.endFocalLength : 85;
	const shotSize = options.shotSize !== undefined ? options.shotSize : 'MEDIUM';
	const preset = _resolveShotSize( shotSize );

	const frameFraction = preset.frameFraction;
	const headroom = options.headroom !== undefined ? options.headroom : ( preset.headroom !== undefined ? preset.headroom : 0.12 );
	const ruleOfThirdsX = Math.max( - 1, Math.min( 1, options.ruleOfThirdsX !== undefined ? options.ruleOfThirdsX : ( preset.ruleOfThirdsX || 0 ) ) );
	const azimuthDeg = options.azimuthDeg !== undefined ? options.azimuthDeg : ( preset.azimuthDeg || 0 );
	const elevationDeg = options.elevationDeg !== undefined ? options.elevationDeg : ( preset.elevationDeg || 0 );
	const dutchRollDeg = options.dutchRollDeg !== undefined ? options.dutchRollDeg : ( preset.dutchRollDeg || 0 );

	const camDir = new Vector3();
	const camRight = new Vector3();
	const camUp = new Vector3();
	_computeCameraBasis( azimuthDeg, elevationDeg, camDir, camRight, camUp );

	// Visible vertical span at subject plane is invariant throughout the dolly-zoom!
	const halfFramedHeight = subjectHeight / ( 2 * Math.max( 1e-4, frameFraction ) );
	const visibleHeight = 2 * halfFramedHeight;
	const verticalOffset = ( 0.5 * frameFraction + headroom - 0.5 ) * visibleHeight;

	const rig = new CameraRig( camera, {
		mode: 'spline',
		duration,
		easing,
		loop,
		roll: MathUtils.DEG2RAD * dutchRollDeg,
		targetPosition: subjectCenter.clone(),
		handheld
	} );

	const evaluate = ( t ) => {

		const dur = Math.max( 1e-6, rig.duration );
		let uRaw = t / dur;
		uRaw = rig.loop ? ( ( uRaw % 1 ) + 1 ) % 1 : Math.max( 0, Math.min( 1, uRaw ) );
		const u = typeof rig.easing === 'function' ? rig.easing( uRaw ) : uRaw;

		const focalLength = MathUtils.lerp( startFocalLength, endFocalLength, u );
		let dist;

		if ( camera.isCineCamera ) {

			camera.focalLength = focalLength;
			// Analytic unbreathed initial estimate ensures bit-for-bit determinism independent of prior state
			const sensorH = Math.max( 1e-3, camera.sensorHeight );
			dist = halfFramedHeight * ( 2 * focalLength / sensorH );

			// Converge coupled (focusDistance, focusBreathing -> vfov, distance) fixed point to < 1e-12
			for ( let i = 0; i < 6; i ++ ) {

				camera.focusDistance = Math.max( 0.01, dist + focusOffset );
				camera.updateLens();
				const tanHalfV = Math.max( 1e-6, Math.tan( 0.5 * _getEffectiveVerticalFovRad( camera ) ) );
				dist = halfFramedHeight / tanHalfV;

			}

			camera.focusDistance = Math.max( 0.01, dist + focusOffset );
			camera.updateLens();

		} else {

			if ( typeof camera.setFocalLength === 'function' ) {

				camera.setFocalLength( focalLength );

			}

			const tanHalfV = Math.max( 1e-6, Math.tan( 0.5 * _getEffectiveVerticalFovRad( camera ) ) );
			dist = halfFramedHeight / tanHalfV;
			camera.focus = Math.max( 0.01, dist );

		}

		const visibleWidth = visibleHeight * Math.max( 1e-3, camera.aspect || 1 );
		const horizontalOffset = ( ruleOfThirdsX / 3 ) * ( 0.5 * visibleWidth );

		rig.targetPosition.copy( subjectCenter )
			.addScaledVector( camUp, verticalOffset )
			.addScaledVector( camRight, - horizontalOffset );

		rig.basePosition.copy( rig.targetPosition ).addScaledVector( camDir, dist );
		rig.focusFn = () => dist + focusOffset;

		return rig.evaluate( t );

	};

	return {
		rig,
		evaluate,
		duration,
		moveType
	};

}

export {
	SHOT_SIZES,
	CAMERA_MOVE_TYPES,
	frameSubject,
	createCameraMove
};
