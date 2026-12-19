import { Euler, Matrix4, Quaternion, Vector3 } from 'three';

const _pos = /*@__PURE__*/ new Vector3();
const _target = /*@__PURE__*/ new Vector3();
const _focusTarget = /*@__PURE__*/ new Vector3();
const _tangent = /*@__PURE__*/ new Vector3();
const _lookMat = /*@__PURE__*/ new Matrix4();
const _lookQuat = /*@__PURE__*/ new Quaternion();
const _headEuler = /*@__PURE__*/ new Euler( 0, 0, 0, 'YXZ' );
const _headQuat = /*@__PURE__*/ new Quaternion();
const _shakePos = /*@__PURE__*/ new Vector3();
const _shakeEuler = /*@__PURE__*/ new Euler( 0, 0, 0, 'YXZ' );
const _shakeQuat = /*@__PURE__*/ new Quaternion();

/**
 * Deterministic 1D integer hash mapping `(i, seed)` to `[-1, 1]`.
 *
 * @private
 * @param {number} i - Integer lattice coordinate.
 * @param {number} seed - Integer seed.
 * @return {number} Deterministic pseudo-random value in `[-1, 1]`.
 */
function _hash1D( i, seed ) {

	let h = ( Math.imul( i | 0, 0x27D4EB2D ) ^ Math.imul( seed | 0, 0x165667B1 ) ) | 0;
	h = Math.imul( h ^ ( h >>> 15 ), 0x85EBCA6B );
	h = Math.imul( h ^ ( h >>> 13 ), 0xC2B2AE35 );
	h = ( h ^ ( h >>> 16 ) ) >>> 0;

	return ( h / 2147483647.5 ) - 1.0;

}

/**
 * Smooth cubic Hermite interpolated 1D value noise in `[-1, 1]`.
 *
 * @private
 * @param {number} x - Sample coordinate.
 * @param {number} seed - Integer seed.
 * @return {number} Noise value in `[-1, 1]`.
 */
function _valueNoise1D( x, seed ) {

	const i0 = Math.floor( x );
	const f = x - i0;
	const u = f * f * ( 3.0 - 2.0 * f );
	const v0 = _hash1D( i0, seed );
	const v1 = _hash1D( i0 + 1, seed );

	return v0 + ( v1 - v0 ) * u;

}

/**
 * Deterministic 3-octave fractional Brownian motion (fBm) in `[-1, 1]` evaluated purely at `x`.
 *
 * @private
 * @param {number} x - Sample coordinate.
 * @param {number} seed - Integer seed.
 * @return {number} Normalized 3-octave fBm value in `[-1, 1]`.
 */
function _fbm1D( x, seed ) {

	let sum = 0.0;
	let amp = 1.0;
	let freq = 1.0;
	let norm = 0.0;

	for ( let o = 0; o < 3; o ++ ) {

		sum += amp * _valueNoise1D( x * freq, ( seed + o * 1013 ) | 0 );
		norm += amp;
		amp *= 0.5;
		freq *= 2.0;

	}

	return sum / norm;

}

/**
 * Samples a Three.js `Curve` at parameter `u` preferring arc-length parameterization.
 *
 * @private
 * @param {Object} curve - Three.js Curve.
 * @param {number} u - Parameter in `[0, 1]`.
 * @param {Vector3} target - Output vector.
 * @return {Vector3} Output vector.
 */
function _sampleCurvePoint( curve, u, target ) {

	const clamped = Math.max( 0, Math.min( 1, u ) );

	if ( typeof curve.getPointAt === 'function' ) {

		return curve.getPointAt( clamped, target );

	}

	return curve.getPoint( clamped, target );

}

/**
 * Samples a Three.js `Curve` tangent at parameter `u`.
 *
 * @private
 * @param {Object} curve - Three.js Curve.
 * @param {number} u - Parameter in `[0, 1]`.
 * @param {Vector3} target - Output vector.
 * @return {Vector3} Output vector.
 */
function _sampleCurveTangent( curve, u, target ) {

	const clamped = Math.max( 0, Math.min( 1, u ) );

	if ( typeof curve.getTangentAt === 'function' ) {

		return curve.getTangentAt( clamped, target );

	}

	return curve.getTangent( clamped, target );

}

/**
 * Creates a DOM canvas overlay rendering cinema framing guides (rule of thirds,
 * center crosshair, action-safe 90%, title-safe 80%, and aspect letterbox bars).
 * Safely returns `null` in non-DOM environments such as Node.js.
 *
 * @param {HTMLElement} container - Host DOM container element.
 * @param {Object} [options] - Overlay display options.
 * @param {number} [options.aspect=16/9] - Target frame aspect ratio (e.g. `16 / 9`, `9 / 16`, `2.39`).
 * @param {boolean} [options.ruleOfThirds=true] - Draw rule-of-thirds grid lines.
 * @param {boolean} [options.centerCrosshair=true] - Draw center crosshair reticle.
 * @param {boolean} [options.actionSafe=true] - Draw 90% action-safe boundary.
 * @param {boolean} [options.titleSafe=true] - Draw 80% title-safe boundary.
 * @param {boolean} [options.letterbox=true] - Draw dark letterbox / pillarbox matte bars.
 * @param {number} [options.letterboxOpacity=0.65] - Matte bar opacity in `[0, 1]`.
 * @param {string} [options.guideColor='rgba(255, 255, 255, 0.55)'] - Stroke color for guide lines.
 * @return {?{ element: HTMLCanvasElement, update: function(number=, number=): void, dispose: function(): void }} Overlay controller or `null`.
 */
function createFrameGuideOverlay( container, options = {} ) {

	if ( typeof document === 'undefined' || ! container ) {

		return null;

	}

	const aspect = options.aspect !== undefined ? options.aspect : 16 / 9;
	const ruleOfThirds = options.ruleOfThirds !== undefined ? options.ruleOfThirds : true;
	const centerCrosshair = options.centerCrosshair !== undefined ? options.centerCrosshair : true;
	const actionSafe = options.actionSafe !== undefined ? options.actionSafe : true;
	const titleSafe = options.titleSafe !== undefined ? options.titleSafe : true;
	const letterbox = options.letterbox !== undefined ? options.letterbox : true;
	const letterboxOpacity = options.letterboxOpacity !== undefined ? options.letterboxOpacity : 0.65;
	const guideColor = options.guideColor !== undefined ? options.guideColor : 'rgba(255, 255, 255, 0.55)';

	const canvas = document.createElement( 'canvas' );
	canvas.style.position = 'absolute';
	canvas.style.top = '0';
	canvas.style.left = '0';
	canvas.style.width = '100%';
	canvas.style.height = '100%';
	canvas.style.pointerEvents = 'none';
	canvas.style.zIndex = '10';

	if ( container.style && ( ! container.style.position || container.style.position === 'static' ) ) {

		container.style.position = 'relative';

	}

	container.appendChild( canvas );

	const ctx = canvas.getContext( '2d' );

	function update( width, height ) {

		const w = Math.max( 1, Math.round( width !== undefined ? width : ( container.clientWidth || 1 ) ) );
		const h = Math.max( 1, Math.round( height !== undefined ? height : ( container.clientHeight || 1 ) ) );

		canvas.width = w;
		canvas.height = h;

		if ( ! ctx ) return;

		ctx.clearRect( 0, 0, w, h );

		// Compute active letterboxed / pillarboxed frame rectangle
		const containerAspect = w / h;
		let frameW = w;
		let frameH = h;

		if ( containerAspect > aspect ) {

			frameH = h;
			frameW = h * aspect;

		} else {

			frameW = w;
			frameH = w / aspect;

		}

		const frameX = ( w - frameW ) * 0.5;
		const frameY = ( h - frameH ) * 0.5;

		// Letterbox / pillarbox matte bars
		if ( letterbox ) {

			ctx.fillStyle = `rgba(0, 0, 0, ${ letterboxOpacity })`;

			if ( frameY > 0.5 ) {

				ctx.fillRect( 0, 0, w, frameY );
				ctx.fillRect( 0, frameY + frameH, w, h - ( frameY + frameH ) );

			}

			if ( frameX > 0.5 ) {

				ctx.fillRect( 0, 0, frameX, h );
				ctx.fillRect( frameX + frameW, 0, w - ( frameX + frameW ), h );

			}

		}

		ctx.strokeStyle = guideColor;
		ctx.lineWidth = 1;
		ctx.setLineDash( [] );

		// Active frame outline
		ctx.strokeRect( frameX + 0.5, frameY + 0.5, frameW - 1, frameH - 1 );

		// Rule of thirds
		if ( ruleOfThirds ) {

			ctx.beginPath();

			for ( let i = 1; i <= 2; i ++ ) {

				const gx = frameX + ( frameW * i ) / 3;
				const gy = frameY + ( frameH * i ) / 3;
				ctx.moveTo( gx, frameY );
				ctx.lineTo( gx, frameY + frameH );
				ctx.moveTo( frameX, gy );
				ctx.lineTo( frameX + frameW, gy );

			}

			ctx.stroke();

		}

		// Action-safe (90%)
		if ( actionSafe ) {

			const aw = frameW * 0.9;
			const ah = frameH * 0.9;
			const ax = frameX + ( frameW - aw ) * 0.5;
			const ay = frameY + ( frameH - ah ) * 0.5;
			ctx.setLineDash( [ 6, 4 ] );
			ctx.strokeRect( ax, ay, aw, ah );

		}

		// Title-safe (80%)
		if ( titleSafe ) {

			const tw = frameW * 0.8;
			const th = frameH * 0.8;
			const tx = frameX + ( frameW - tw ) * 0.5;
			const ty = frameY + ( frameH - th ) * 0.5;
			ctx.setLineDash( [ 3, 3 ] );
			ctx.strokeRect( tx, ty, tw, th );

		}

		// Center crosshair
		if ( centerCrosshair ) {

			const cx = frameX + frameW * 0.5;
			const cy = frameY + frameH * 0.5;
			const arm = Math.max( 6, Math.min( frameW, frameH ) * 0.025 );
			ctx.setLineDash( [] );
			ctx.beginPath();
			ctx.moveTo( cx - arm, cy );
			ctx.lineTo( cx + arm, cy );
			ctx.moveTo( cx, cy - arm );
			ctx.lineTo( cx, cy + arm );
			ctx.stroke();

		}

	}

	function dispose() {

		if ( canvas.parentNode ) {

			canvas.parentNode.removeChild( canvas );

		}

	}

	update();

	return { element: canvas, update, dispose };

}

/**
 * Pure-time deterministic cinematic camera motion controller.
 *
 * `evaluate( t )` computes the exact camera transform and focus distance from time `t` alone,
 * ensuring zero temporal drift and physically smooth sub-frame shutter velocities for
 * offline motion-blur accumulation.
 */
class CameraRig {

	/**
	 * Constructs a new camera rig.
	 *
	 * @param {Camera} camera - Target Three.js `Camera` or `CineCamera`.
	 * @param {Object} [options] - Rig configuration.
	 * @param {string} [options.mode='spline'] - Motion mode: `'spline'` or `'crane'`.
	 * @param {number} [options.duration=1] - Shot duration in seconds.
	 * @param {boolean} [options.loop=false] - Whether normalized time wraps cyclically.
	 * @param {?function(number): number} [options.easing=null] - Easing function mapping `[0, 1] -> [0, 1]`.
	 * @param {Vector3} [options.up] - World up reference vector.
	 * @param {?Object} [options.positionCurve=null] - Spline rail path (`Curve`) for `'spline'` mode.
	 * @param {?Object} [options.targetCurve=null] - Optional target path (`Curve`).
	 * @param {?Object3D} [options.targetObject=null] - Optional look-at `Object3D`.
	 * @param {?Vector3} [options.targetPosition=null] - Optional static look-at position.
	 * @param {number} [options.roll=0] - Camera Dutch roll in radians (`'spline'` mode).
	 * @param {?function(number, number): number} [options.rollFn=null] - Optional roll function `(u, t)`.
	 * @param {Vector3} [options.pivot] - Crane pivot world position (`'crane'` mode).
	 * @param {number} [options.armLength=5] - Crane boom arm length in meters (`'crane'` mode).
	 * @param {number} [options.boomAngle=0] - Crane elevation angle in radians (`'crane'` mode).
	 * @param {?function(number, number): number} [options.boomAngleFn=null] - Crane boom angle callback `(u, t)`.
	 * @param {number} [options.swingAngle=0] - Crane swing azimuth angle in radians (`'crane'` mode).
	 * @param {?function(number, number): number} [options.swingAngleFn=null] - Crane swing angle callback `(u, t)`.
	 * @param {number} [options.headPitch=0] - Crane head pitch offset in radians.
	 * @param {?function(number, number): number} [options.headPitchFn=null] - Crane head pitch callback `(u, t)`.
	 * @param {number} [options.headYaw=0] - Crane head yaw offset in radians.
	 * @param {?function(number, number): number} [options.headYawFn=null] - Crane head yaw callback `(u, t)`.
	 * @param {number} [options.headRoll=0] - Crane head roll offset in radians.
	 * @param {?function(number, number): number} [options.headRollFn=null] - Crane head roll callback `(u, t)`.
	 * @param {Object} [options.rackFocus] - Automatic rack focus configuration `{ enabled, target, offset }`.
	 * @param {?function(number, number): number} [options.focusFn=null] - Custom focus distance callback `(t, u)` in meters.
	 * @param {Object} [options.handheld] - Deterministic handheld shake `{ enabled, seed, amplitudePos, amplitudeRot, frequency }`.
	 */
	constructor( camera, options = {} ) {

		/**
		 * Camera controlled by this rig.
		 *
		 * @type {Camera}
		 */
		this.camera = camera;

		/**
		 * Rig kinematic mode (`'spline'` or `'crane'`).
		 *
		 * @type {string}
		 * @default 'spline'
		 */
		this.mode = options.mode !== undefined ? options.mode : 'spline';

		/**
		 * Nominal duration in seconds mapping `t` to `[0, 1]`.
		 *
		 * @type {number}
		 * @default 1
		 */
		this.duration = options.duration !== undefined ? options.duration : 1;

		/**
		 * Whether normalized time wraps cyclically instead of clamping.
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.loop = options.loop !== undefined ? options.loop : false;

		/**
		 * Optional easing function `( u ) => number`.
		 *
		 * @type {?function(number): number}
		 * @default null
		 */
		this.easing = options.easing !== undefined ? options.easing : null;

		/**
		 * Reference up vector used when computing camera orientation.
		 *
		 * @type {Vector3}
		 */
		this.up = options.up ? options.up.clone() : new Vector3( 0, 1, 0 );

		// Spline rail / static tripod properties
		const basePos = options.basePosition || options.position || ( camera ? camera.position : null );
		this.basePosition = basePos ? basePos.clone() : new Vector3();
		this.baseQuaternion = options.baseQuaternion ? options.baseQuaternion.clone() : ( camera ? camera.quaternion.clone() : new Quaternion() );
		this.positionCurve = options.positionCurve !== undefined ? options.positionCurve : null;
		this.targetCurve = options.targetCurve !== undefined ? options.targetCurve : null;
		this.targetObject = options.targetObject !== undefined ? options.targetObject : null;
		this.targetPosition = options.targetPosition ? options.targetPosition.clone() : null;
		this.roll = options.roll !== undefined ? options.roll : 0;
		this.rollFn = options.rollFn !== undefined ? options.rollFn : null;

		// Crane arm properties
		this.pivot = options.pivot ? options.pivot.clone() : new Vector3();
		this.armLength = options.armLength !== undefined ? options.armLength : 5;
		this.boomAngle = options.boomAngle !== undefined ? options.boomAngle : 0;
		this.boomAngleFn = options.boomAngleFn !== undefined ? options.boomAngleFn : null;
		this.swingAngle = options.swingAngle !== undefined ? options.swingAngle : 0;
		this.swingAngleFn = options.swingAngleFn !== undefined ? options.swingAngleFn : null;
		this.headPitch = options.headPitch !== undefined ? options.headPitch : 0;
		this.headPitchFn = options.headPitchFn !== undefined ? options.headPitchFn : null;
		this.headYaw = options.headYaw !== undefined ? options.headYaw : 0;
		this.headYawFn = options.headYawFn !== undefined ? options.headYawFn : null;
		this.headRoll = options.headRoll !== undefined ? options.headRoll : 0;
		this.headRollFn = options.headRollFn !== undefined ? options.headRollFn : null;

		// Rack focus configuration
		const rf = options.rackFocus || {};
		this.rackFocus = {
			enabled: Boolean( rf.enabled ),
			target: rf.target !== undefined ? rf.target : null,
			offset: rf.offset !== undefined ? rf.offset : 0
		};
		this.focusFn = options.focusFn !== undefined ? options.focusFn : null;

		// Deterministic procedural handheld micro-shake
		const hh = options.handheld || {};
		this.handheld = {
			enabled: Boolean( hh.enabled ),
			seed: hh.seed !== undefined ? hh.seed : 1337,
			amplitudePos: hh.amplitudePos !== undefined ? hh.amplitudePos : 0.02,
			amplitudeRot: hh.amplitudeRot !== undefined ? hh.amplitudeRot : 0.005,
			frequency: hh.frequency !== undefined ? hh.frequency : 1.5
		};

	}

	/**
	 * Pure-time deterministic camera evaluation at time `t` (seconds).
	 * Updates `camera.position`, `camera.quaternion`, world matrices, and optional rack focus.
	 *
	 * @param {number} t - Evaluation time in seconds.
	 * @return {Camera} The updated camera instance.
	 */
	evaluate( t ) {

		const duration = Math.max( 1e-6, this.duration );
		let uRaw = t / duration;

		if ( this.loop ) {

			uRaw = ( ( uRaw % 1 ) + 1 ) % 1;

		} else {

			uRaw = Math.max( 0, Math.min( 1, uRaw ) );

		}

		const u = typeof this.easing === 'function' ? this.easing( uRaw ) : uRaw;

		// Resolve optional look target
		let hasTarget = false;

		if ( this.targetCurve !== null ) {

			_sampleCurvePoint( this.targetCurve, u, _target );
			hasTarget = true;

		} else if ( this.targetObject !== null ) {

			this.targetObject.updateWorldMatrix( true, false );
			_target.setFromMatrixPosition( this.targetObject.matrixWorld );
			hasTarget = true;

		} else if ( this.targetPosition !== null ) {

			_target.copy( this.targetPosition );
			hasTarget = true;

		}

		// Compute base camera pose from mode
		if ( this.mode === 'crane' ) {

			const boom = typeof this.boomAngleFn === 'function' ? this.boomAngleFn( u, t ) : this.boomAngle;
			const swing = typeof this.swingAngleFn === 'function' ? this.swingAngleFn( u, t ) : this.swingAngle;
			const headPitch = typeof this.headPitchFn === 'function' ? this.headPitchFn( u, t ) : this.headPitch;
			const headYaw = typeof this.headYawFn === 'function' ? this.headYawFn( u, t ) : this.headYaw;
			const headRoll = typeof this.headRollFn === 'function' ? this.headRollFn( u, t ) : this.headRoll;

			const cosBoom = Math.cos( boom );

			_pos.set(
				this.pivot.x + this.armLength * cosBoom * Math.sin( swing ),
				this.pivot.y + this.armLength * Math.sin( boom ),
				this.pivot.z + this.armLength * cosBoom * Math.cos( swing )
			);

			if ( hasTarget ) {

				_lookMat.lookAt( _pos, _target, this.up );
				_lookQuat.setFromRotationMatrix( _lookMat );

				if ( headPitch !== 0 || headYaw !== 0 || headRoll !== 0 ) {

					_headEuler.set( headPitch, headYaw, headRoll, 'YXZ' );
					_headQuat.setFromEuler( _headEuler );
					_lookQuat.multiply( _headQuat );

				}

			} else {

				_headEuler.set( headPitch, swing + headYaw, headRoll, 'YXZ' );
				_lookQuat.setFromEuler( _headEuler );

			}

		} else {

			if ( this.positionCurve !== null ) {

				_sampleCurvePoint( this.positionCurve, u, _pos );

			} else {

				_pos.copy( this.basePosition );

			}

			if ( hasTarget ) {

				_lookMat.lookAt( _pos, _target, this.up );
				_lookQuat.setFromRotationMatrix( _lookMat );

			} else if ( this.positionCurve !== null && ( typeof this.positionCurve.getTangentAt === 'function' || typeof this.positionCurve.getTangent === 'function' ) ) {

				_sampleCurveTangent( this.positionCurve, u, _tangent );
				_target.copy( _pos ).add( _tangent );
				_lookMat.lookAt( _pos, _target, this.up );
				_lookQuat.setFromRotationMatrix( _lookMat );

			} else {

				_lookQuat.copy( this.baseQuaternion );

			}

			const roll = typeof this.rollFn === 'function' ? this.rollFn( u, t ) : this.roll;

			if ( roll !== 0 ) {

				_headEuler.set( 0, 0, roll, 'YXZ' );
				_headQuat.setFromEuler( _headEuler );
				_lookQuat.multiply( _headQuat );

			}

		}

		// Deterministic procedural handheld micro-shake (pure function of t)
		if ( this.handheld && this.handheld.enabled ) {

			const freq = this.handheld.frequency;
			const seed = this.handheld.seed | 0;
			const x = t * freq;

			const ampPos = this.handheld.amplitudePos;
			const apx = typeof ampPos === 'number' ? ampPos : ( ampPos.x || 0 );
			const apy = typeof ampPos === 'number' ? ampPos : ( ampPos.y || 0 );
			const apz = typeof ampPos === 'number' ? ampPos : ( ampPos.z || 0 );

			if ( apx !== 0 || apy !== 0 || apz !== 0 ) {

				_shakePos.set(
					_fbm1D( x, seed + 17 ) * apx,
					_fbm1D( x, seed + 131 ) * apy,
					_fbm1D( x, seed + 257 ) * apz
				).applyQuaternion( _lookQuat );

				_pos.add( _shakePos );

			}

			const ampRot = this.handheld.amplitudeRot;
			const arx = typeof ampRot === 'number' ? ampRot : ( ampRot.x || 0 );
			const ary = typeof ampRot === 'number' ? ampRot : ( ampRot.y || 0 );
			const arz = typeof ampRot === 'number' ? ampRot : ( ampRot.z || 0 );

			if ( arx !== 0 || ary !== 0 || arz !== 0 ) {

				_shakeEuler.set(
					_fbm1D( x, seed + 521 ) * arx,
					_fbm1D( x, seed + 769 ) * ary,
					_fbm1D( x, seed + 1031 ) * arz,
					'YXZ'
				);
				_shakeQuat.setFromEuler( _shakeEuler );
				_lookQuat.multiply( _shakeQuat );

			}

		}

		this.camera.position.copy( _pos );
		this.camera.quaternion.copy( _lookQuat );
		this.camera.updateMatrixWorld( true );

		// Automatic rack focus
		let focusDist = null;

		if ( typeof this.focusFn === 'function' ) {

			focusDist = this.focusFn( t, u );

		} else if ( this.rackFocus && this.rackFocus.enabled ) {

			const rfTarget = this.rackFocus.target;

			if ( rfTarget !== null && rfTarget !== undefined ) {

				if ( rfTarget.isObject3D ) {

					rfTarget.updateWorldMatrix( true, false );
					_focusTarget.setFromMatrixPosition( rfTarget.matrixWorld );

				} else {

					_focusTarget.copy( rfTarget );

				}

			} else if ( hasTarget ) {

				_focusTarget.copy( _target );

			} else {

				_focusTarget.copy( this.pivot );

			}

			focusDist = _pos.distanceTo( _focusTarget ) + ( this.rackFocus.offset || 0 );

		}

		if ( focusDist !== null && Number.isFinite( focusDist ) ) {

			const clampedFocus = Math.max( 0.01, focusDist );

			if ( this.camera.isCineCamera ) {

				this.camera.focusDistance = clampedFocus;
				this.camera.updateLens();

			} else {

				this.camera.focus = clampedFocus;

			}

		}

		return this.camera;

	}

	/**
	 * Creates a DOM framing guide overlay attached to `container`.
	 * Returns `null` safely when running outside a browser DOM (e.g. Node.js).
	 *
	 * @param {HTMLElement} container - Host DOM container.
	 * @param {Object} [options] - Guide display options (aspect, ruleOfThirds, centerCrosshair, actionSafe, titleSafe, letterbox).
	 * @return {?{ element: HTMLCanvasElement, update: function(number=, number=): void, dispose: function(): void }} Overlay controller or `null`.
	 */
	createFrameGuideOverlay( container, options = {} ) {

		return createFrameGuideOverlay( container, options );

	}

	/**
	 * Static helper to create a DOM framing guide overlay without constructing a rig.
	 *
	 * @param {HTMLElement} container - Host DOM container.
	 * @param {Object} [options] - Guide display options.
	 * @return {?{ element: HTMLCanvasElement, update: function(number=, number=): void, dispose: function(): void }} Overlay controller or `null`.
	 */
	static createFrameGuideOverlay( container, options = {} ) {

		return createFrameGuideOverlay( container, options );

	}

}

export { CameraRig, createFrameGuideOverlay };
