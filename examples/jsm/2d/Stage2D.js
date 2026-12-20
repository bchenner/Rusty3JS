/**
 * Pixel-space 2D stage, orthographic `Camera2D`, and 2.5D `ParallaxLayer2D` stack.
 *
 * Pure core Three.js (`three` + `MotionCurves.js`) with zero Node-only or backend-specific
 * imports, so the same 2D composition runs identically in Node tests, WebGL, and WebGPU.
 *
 * @module Stage2D
 */

import {
	Color,
	Group,
	OrthographicCamera,
	Scene,
	Vector2,
	Vector3
} from 'three';

import { evaluateEasing } from '../animation/MotionCurves.js';

const DEFAULT_NEAR = - 2000;
const DEFAULT_FAR = 2000;
const MIN_ZOOM = 1e-6;
const DUPLICATE_TIME_EPS = 1e-12;
const LAYER_RENDER_ORDER_STRIDE = 1000;
const LAYER_Z_SLOTS = 500;

/**
 * Deeply frozen standard 2D video stage dimension presets in pixels.
 *
 * @constant
 * @type {Readonly<Object<string, Readonly<{ width: number, height: number }>>>}
 */
const STAGE_PRESETS = Object.freeze( {
	HD_1080P: Object.freeze( { width: 1920, height: 1080 } ),
	HD_720P: Object.freeze( { width: 1280, height: 720 } ),
	VERTICAL_1080P: Object.freeze( { width: 1080, height: 1920 } ),
	VERTICAL_720P: Object.freeze( { width: 720, height: 1280 } ),
	SQUARE_1080: Object.freeze( { width: 1080, height: 1080 } ),
	UHD_4K: Object.freeze( { width: 3840, height: 2160 } )
} );

/**
 * Resolves a named stage dimension preset from {@link STAGE_PRESETS}.
 *
 * @private
 * @param {string} presetName - Preset key in {@link STAGE_PRESETS}.
 * @return {Readonly<{ width: number, height: number }>} Frozen preset dimensions.
 */
function _resolvePreset( presetName ) {

	if ( typeof presetName === 'string' && Object.prototype.hasOwnProperty.call( STAGE_PRESETS, presetName ) ) {

		return STAGE_PRESETS[ presetName ];

	}

	throw new Error( `Stage2D: Unknown stage preset "${ presetName }".` );

}

/**
 * Validates a positive finite dimension value.
 *
 * @private
 * @param {number} value - Dimension value to validate.
 * @param {string} label - Descriptive field name for error reporting.
 * @return {number} Validated dimension value.
 */
function _validateDimension( value, label ) {

	if ( typeof value !== 'number' || ! Number.isFinite( value ) || value <= 0 ) {

		throw new Error( `Stage2D: Invalid ${ label } (${ value }). Expected a positive finite number.` );

	}

	return value;

}

/**
 * Validates the 2D coordinate origin mode.
 *
 * @private
 * @param {string} origin - Requested origin convention (`'center'` or `'top-left'`).
 * @return {string} Validated origin string.
 */
function _validateOrigin( origin ) {

	if ( origin !== 'center' && origin !== 'top-left' ) {

		throw new Error( `Stage2D: Invalid origin "${ origin }". Expected 'center' or 'top-left'.` );

	}

	return origin;

}

/**
 * Normalizes signed `-0` to `+0`.
 *
 * @private
 * @param {number} value - Numeric value.
 * @return {number} Value with `-0` replaced by `0`.
 */
function _normalizeZero( value ) {

	return value === 0 ? 0 : value;

}

/**
 * 2.5D parallax depth layer extending Three.js {@link Group}.
 *
 * Manages monotonic intra-layer Z micro-offsets and `renderOrder` assignments so sibling
 * 2D primitives never Z-fight, and synchronizes deterministically with {@link Camera2D}
 * via `depthFactor`:
 * - `0`: locked sky/background (tracks camera 1:1, stationary in viewport)
 * - `0.5`: distant parallax (moves at half camera speed)
 * - `1.0`: hero plane (exact 1:1 world space)
 * - `> 1.0`: foreground parallax (moves faster than camera)
 *
 * @augments Group
 * @three_import import { ParallaxLayer2D } from 'three/addons/2d/Stage2D.js';
 */
class ParallaxLayer2D extends Group {

	/**
	 * Constructs a new `ParallaxLayer2D`.
	 *
	 * @param {string} [name=''] - Layer identifier.
	 * @param {Object} [options={}] - Layer configuration.
	 * @param {number} [options.zIndex=0] - Coarse stacking order index for the layer.
	 * @param {number} [options.depthFactor=1.0] - Parallax rate (`0` locked background, `1.0` hero plane, `> 1.0` foreground).
	 * @param {number} [options.baseZ=0] - Base world Z elevation of the layer group.
	 * @param {number} [options.zStep=0.01] - Per-item Z micro-offset stride within the layer.
	 */
	constructor( name = '', options = {} ) {

		super();

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isParallaxLayer2D = true;

		this.type = 'ParallaxLayer2D';
		this.name = name;

		/**
		 * Coarse layer stacking index used to compute deterministic `renderOrder` bands.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.zIndex = options.zIndex ?? 0;

		/**
		 * Parallax depth rate (`0` = camera-locked background, `1` = 1:1 world plane, `> 1` = foreground).
		 *
		 * @type {number}
		 * @default 1.0
		 */
		this.depthFactor = options.depthFactor ?? 1.0;

		/**
		 * Base Z coordinate of the layer group.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.baseZ = options.baseZ ?? 0;

		/**
		 * Monotonic per-item Z increment within this layer to prevent Z-fighting.
		 *
		 * @type {number}
		 * @default 0.01
		 */
		this.zStep = options.zStep ?? 0.01;

		this.position.z = this.baseZ;
		this.renderOrder = Math.round( this.zIndex * LAYER_RENDER_ORDER_STRIDE );

		this._nextOrder = 0;

	}

	/**
	 * Deterministically positions this layer for the given `Camera2D` pose:
	 * `( camera2D.x * ( 1 - depthFactor ), camera2D.y * ( 1 - depthFactor ) )`.
	 *
	 * @param {Camera2D} camera2D - Active 2D stage camera.
	 * @return {ParallaxLayer2D} A reference to this layer.
	 */
	syncCamera( camera2D ) {

		if ( ! camera2D ) return this;

		const factor = 1 - this.depthFactor;
		this.position.x = _normalizeZero( camera2D.x * factor );
		this.position.y = _normalizeZero( camera2D.y * factor );
		this.position.z = this.baseZ;

		return this;

	}

	/**
	 * Adds a 2D object to this layer with a strictly monotonic local Z micro-offset
	 * and deterministic `renderOrder` so sibling elements never Z-fight.
	 *
	 * @param {Object3D} obj - Three.js object or group to attach.
	 * @param {number} [localOrder] - Optional explicit intra-layer stacking order; defaults to the next monotonic slot.
	 * @return {Object3D} The added object.
	 */
	addItem( obj, localOrder ) {

		if ( ! obj || ! obj.isObject3D ) {

			throw new Error( 'ParallaxLayer2D.addItem(): Expected a valid Three.js Object3D.' );

		}

		let order;

		if ( localOrder !== undefined && localOrder !== null ) {

			if ( typeof localOrder !== 'number' || ! Number.isFinite( localOrder ) ) {

				throw new Error( `ParallaxLayer2D.addItem(): Invalid localOrder (${ localOrder }).` );

			}

			order = localOrder;

			if ( order >= this._nextOrder ) {

				this._nextOrder = Math.floor( order ) + 1;

			}

		} else {

			order = this._nextOrder;
			this._nextOrder += 1;

		}

		obj.position.z = _normalizeZero( order * this.zStep );

		const resolvedRenderOrder = Math.round( this.zIndex * LAYER_RENDER_ORDER_STRIDE ) + Math.round( order );

		obj.traverse( ( child ) => {

			child.renderOrder = resolvedRenderOrder;

		} );

		this.add( obj );

		return obj;

	}

}

/**
 * Pixel-space orthographic 2D camera controller with exact bidirectional screen/world
 * transforms, automatic bounds framing, and pure-time deterministic keyframe animation
 * featuring log-space zoom interpolation.
 *
 * @three_import import { Camera2D } from 'three/addons/2d/Stage2D.js';
 */
class Camera2D {

	/**
	 * Constructs a new `Camera2D` wrapping a Three.js {@link OrthographicCamera}
	 * sized in exact stage pixel units (`[-width/2, width/2]` × `[-height/2, height/2]`).
	 *
	 * @param {Object} [options={}] - Camera configuration.
	 * @param {number} [options.width] - Stage width in pixels (defaults to preset width or `1920`).
	 * @param {number} [options.height] - Stage height in pixels (defaults to preset height or `1080`).
	 * @param {string} [options.preset] - Optional preset name from {@link STAGE_PRESETS}.
	 * @param {number} [options.x=0] - Initial camera X center in Three.js stage world pixels.
	 * @param {number} [options.y=0] - Initial camera Y center in Three.js stage world pixels.
	 * @param {number} [options.zoom=1] - Initial zoom factor (`> 1` zooms in).
	 * @param {number} [options.rotation=0] - Initial camera roll in radians around Z.
	 * @param {('center'|'top-left')} [options.origin='center'] - 2D stage coordinate origin convention.
	 * @param {number} [options.near=-2000] - Orthographic near clipping plane.
	 * @param {number} [options.far=2000] - Orthographic far clipping plane.
	 */
	constructor( options = {} ) {

		const preset = options.preset !== undefined && options.preset !== null
			? _resolvePreset( options.preset )
			: null;

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isCamera2D = true;

		/**
		 * Stage viewport width in pixels.
		 *
		 * @type {number}
		 */
		this.width = _validateDimension(
			options.width ?? ( preset ? preset.width : STAGE_PRESETS.HD_1080P.width ),
			'width'
		);

		/**
		 * Stage viewport height in pixels.
		 *
		 * @type {number}
		 */
		this.height = _validateDimension(
			options.height ?? ( preset ? preset.height : STAGE_PRESETS.HD_1080P.height ),
			'height'
		);

		/**
		 * Camera horizontal center in Three.js stage world coordinates.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.x = options.x ?? 0;

		/**
		 * Camera vertical center in Three.js stage world coordinates.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.y = options.y ?? 0;

		/**
		 * Camera zoom magnification (`1` = 1:1 stage pixels, `> 1` zooms in).
		 *
		 * @type {number}
		 * @default 1
		 */
		this.zoom = Math.max( MIN_ZOOM, options.zoom ?? 1 );

		/**
		 * Camera roll angle in radians around the Z axis.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.rotation = options.rotation ?? 0;

		/**
		 * 2D stage coordinate origin mode (`'center'` or `'top-left'`).
		 *
		 * @type {string}
		 * @default 'center'
		 */
		this.origin = _validateOrigin( options.origin ?? 'center' );

		const near = options.near ?? DEFAULT_NEAR;
		const far = options.far ?? DEFAULT_FAR;

		/**
		 * Underlying Three.js {@link OrthographicCamera}.
		 *
		 * @type {OrthographicCamera}
		 */
		this.camera = new OrthographicCamera(
			- this.width * 0.5,
			this.width * 0.5,
			this.height * 0.5,
			- this.height * 0.5,
			near,
			far
		);

		this._keyframes = [];

		this.update();

	}

	/**
	 * Resizes the camera frustum to the given stage pixel dimensions.
	 *
	 * @param {number} width - New stage width in pixels.
	 * @param {number} height - New stage height in pixels.
	 * @return {Camera2D} A reference to this camera.
	 */
	setSize( width, height ) {

		this.width = _validateDimension( width, 'width' );
		this.height = _validateDimension( height, 'height' );

		return this.update();

	}

	/**
	 * Updates one or more camera pose parameters and synchronizes the underlying
	 * {@link OrthographicCamera}.
	 *
	 * @param {Object} [pose={}] - Partial or full pose update.
	 * @param {number} [pose.x] - Camera X position.
	 * @param {number} [pose.y] - Camera Y position.
	 * @param {number} [pose.zoom] - Camera zoom factor (`> 0`).
	 * @param {number} [pose.rotation] - Camera Z rotation in radians.
	 * @return {Camera2D} A reference to this camera.
	 */
	setPose( pose = {} ) {

		if ( pose.x !== undefined ) this.x = pose.x;
		if ( pose.y !== undefined ) this.y = pose.y;
		if ( pose.zoom !== undefined ) this.zoom = Math.max( MIN_ZOOM, pose.zoom );
		if ( pose.rotation !== undefined ) this.rotation = pose.rotation;

		return this.update();

	}

	/**
	 * Synchronizes `camera.left/right/top/bottom`, `camera.position`, `camera.zoom`,
	 * `camera.rotation.z`, projection matrix, and world matrix from this `Camera2D`'s state.
	 *
	 * @return {Camera2D} A reference to this camera.
	 */
	update() {

		const halfW = this.width * 0.5;
		const halfH = this.height * 0.5;

		this.camera.left = - halfW;
		this.camera.right = halfW;
		this.camera.top = halfH;
		this.camera.bottom = - halfH;

		this.camera.position.x = this.x;
		this.camera.position.y = this.y;
		this.camera.zoom = this.zoom;
		this.camera.rotation.z = this.rotation;

		this.camera.updateProjectionMatrix();
		this.camera.updateMatrixWorld();

		return this;

	}

	/**
	 * Transforms top-left canvas pixel coordinates `[0..width, 0..height]` into
	 * 2D stage world coordinates, accounting for `x`, `y`, `zoom`, `rotation`, and `origin`.
	 *
	 * @param {number} screenX - Horizontal canvas pixel coordinate (`0` at left edge).
	 * @param {number} screenY - Vertical canvas pixel coordinate (`0` at top edge).
	 * @param {Vector2} [target=new Vector2()] - Optional output vector to avoid allocations.
	 * @return {Vector2} Stage world coordinates in `target`.
	 */
	screenToWorld( screenX, screenY, target = new Vector2() ) {

		const halfW = this.width * 0.5;
		const halfH = this.height * 0.5;
		const invZoom = 1 / this.zoom;

		const lx = ( screenX - halfW ) * invZoom;
		const ly = ( halfH - screenY ) * invZoom;

		const cos = Math.cos( this.rotation );
		const sin = Math.sin( this.rotation );

		const worldX = this.x + lx * cos - ly * sin;
		const worldY = this.y + lx * sin + ly * cos;

		if ( this.origin === 'top-left' ) {

			target.x = _normalizeZero( worldX + halfW );
			target.y = _normalizeZero( halfH - worldY );

		} else {

			target.x = _normalizeZero( worldX );
			target.y = _normalizeZero( worldY );

		}

		return target;

	}

	/**
	 * Transforms 2D stage world coordinates into top-left canvas pixel coordinates `[0..width, 0..height]`,
	 * accounting for `x`, `y`, `zoom`, `rotation`, and `origin`.
	 *
	 * @param {number} worldX - Stage world X coordinate (in `this.origin` convention).
	 * @param {number} worldY - Stage world Y coordinate (in `this.origin` convention).
	 * @param {Vector2} [target=new Vector2()] - Optional output vector to avoid allocations.
	 * @return {Vector2} Top-left canvas pixel coordinates in `target`.
	 */
	worldToScreen( worldX, worldY, target = new Vector2() ) {

		const halfW = this.width * 0.5;
		const halfH = this.height * 0.5;

		let tx = worldX;
		let ty = worldY;

		if ( this.origin === 'top-left' ) {

			tx = worldX - halfW;
			ty = halfH - worldY;

		}

		const dx = tx - this.x;
		const dy = ty - this.y;

		const cos = Math.cos( this.rotation );
		const sin = Math.sin( this.rotation );

		const lx = dx * cos + dy * sin;
		const ly = - dx * sin + dy * cos;

		target.x = _normalizeZero( halfW + lx * this.zoom );
		target.y = _normalizeZero( halfH - ly * this.zoom );

		return target;

	}

	/**
	 * Pure helper that computes `{ x, y, zoom }` to frame an axis-aligned 2D rectangle
	 * `{ minX, minY, maxX, maxY }` or Three.js {@link Box3} inside the viewport with
	 * `padding` pixels on all sides.
	 *
	 * Plain `{ minX, minY, maxX, maxY }` rectangles are interpreted in this camera's
	 * `origin` convention; Three.js {@link Box3} instances are interpreted in Three.js world space.
	 *
	 * @param {({ minX: number, minY: number, maxX: number, maxY: number }|Box3)} bounds - Target rectangle or Three.js `Box3`.
	 * @param {number} [padding=40] - Uniform viewport pixel padding on each side.
	 * @return {{ x: number, y: number, zoom: number }} Computed camera pose.
	 */
	computeFitPose( bounds, padding = 40 ) {

		if ( ! bounds ) {

			throw new Error( 'Camera2D.computeFitPose(): Expected bounds object or Box3.' );

		}

		let minX;
		let minY;
		let maxX;
		let maxY;
		let isThreeWorldBox = false;

		if ( bounds.isBox3 ) {

			if ( bounds.isEmpty() ) {

				return { x: this.x, y: this.y, zoom: this.zoom };

			}

			minX = bounds.min.x;
			minY = bounds.min.y;
			maxX = bounds.max.x;
			maxY = bounds.max.y;
			isThreeWorldBox = true;

		} else {

			if (
				! Number.isFinite( bounds.minX ) ||
				! Number.isFinite( bounds.minY ) ||
				! Number.isFinite( bounds.maxX ) ||
				! Number.isFinite( bounds.maxY )
			) {

				throw new Error( 'Camera2D.computeFitPose(): Bounds must contain finite minX, minY, maxX, maxY.' );

			}

			minX = Math.min( bounds.minX, bounds.maxX );
			maxX = Math.max( bounds.minX, bounds.maxX );
			minY = Math.min( bounds.minY, bounds.maxY );
			maxY = Math.max( bounds.minY, bounds.maxY );

		}

		const centerX = ( minX + maxX ) * 0.5;
		const centerY = ( minY + maxY ) * 0.5;

		let x;
		let y;

		if ( ! isThreeWorldBox && this.origin === 'top-left' ) {

			x = _normalizeZero( centerX - this.width * 0.5 );
			y = _normalizeZero( this.height * 0.5 - centerY );

		} else {

			x = _normalizeZero( centerX );
			y = _normalizeZero( centerY );

		}

		const pad = Math.max( 0, padding );
		const availW = Math.max( 1, this.width - pad * 2 );
		const availH = Math.max( 1, this.height - pad * 2 );

		const boundsW = maxX - minX;
		const boundsH = maxY - minY;

		let zoom;

		if ( boundsW <= 1e-9 && boundsH <= 1e-9 ) {

			zoom = 1;

		} else if ( boundsW <= 1e-9 ) {

			zoom = availH / boundsH;

		} else if ( boundsH <= 1e-9 ) {

			zoom = availW / boundsW;

		} else {

			zoom = Math.min( availW / boundsW, availH / boundsH );

		}

		zoom = Math.max( MIN_ZOOM, zoom );

		return { x, y, zoom };

	}

	/**
	 * Computes and immediately applies `{ x, y, zoom }` framing `bounds` cleanly inside
	 * the viewport with `padding` pixels on each side.
	 *
	 * @param {({ minX: number, minY: number, maxX: number, maxY: number }|Box3)} bounds - Target rectangle or Three.js `Box3`.
	 * @param {number} [padding=40] - Uniform viewport pixel padding on each side.
	 * @return {{ x: number, y: number, zoom: number }} Applied camera pose.
	 */
	fitToBounds( bounds, padding = 40 ) {

		const pose = this.computeFitPose( bounds, padding );
		this.setPose( pose );
		return pose;

	}

	/**
	 * Adds or replaces a deterministic camera pose keyframe at `timeSeconds`.
	 * Keyframes are kept automatically sorted by `timeSeconds`, and duplicate timestamps
	 * replace the existing keyframe at that timestamp.
	 *
	 * @param {number} timeSeconds - Keyframe timestamp in seconds.
	 * @param {Object} [pose={}] - Camera pose and optional transition easing.
	 * @param {number} [pose.x=0] - Camera X position.
	 * @param {number} [pose.y=0] - Camera Y position.
	 * @param {number} [pose.zoom=1] - Camera zoom factor (`> 0`).
	 * @param {number} [pose.rotation=0] - Camera roll angle in radians.
	 * @param {(string|Function)} [pose.easing] - Named easing from `MotionCurves.EASINGS` or custom `( t ) => number` function.
	 * @return {Camera2D} A reference to this camera.
	 */
	addKeyframe( timeSeconds, pose = {} ) {

		if ( typeof timeSeconds !== 'number' || ! Number.isFinite( timeSeconds ) ) {

			throw new Error( `Camera2D.addKeyframe(): Invalid timeSeconds (${ timeSeconds }).` );

		}

		const explicitEasing = pose.easing !== undefined && pose.easing !== null;
		const easing = explicitEasing ? pose.easing : 'linear';

		if ( typeof easing === 'string' ) {

			evaluateEasing( easing, 0 );

		} else if ( typeof easing !== 'function' ) {

			throw new Error( `Camera2D.addKeyframe(): Invalid easing (${ easing }).` );

		}

		const keyframe = {
			time: timeSeconds,
			x: pose.x ?? 0,
			y: pose.y ?? 0,
			zoom: Math.max( MIN_ZOOM, pose.zoom ?? 1 ),
			rotation: pose.rotation ?? 0,
			easing,
			explicitEasing
		};

		const keys = this._keyframes;

		for ( let i = 0; i < keys.length; i ++ ) {

			if ( Math.abs( keys[ i ].time - timeSeconds ) <= DUPLICATE_TIME_EPS ) {

				keys[ i ] = keyframe;
				return this;

			}

		}

		keys.push( keyframe );
		keys.sort( ( a, b ) => a.time - b.time );

		return this;

	}

	/**
	 * Removes all registered keyframes from the camera track.
	 *
	 * @return {Camera2D} A reference to this camera.
	 */
	clearKeyframes() {

		this._keyframes.length = 0;
		return this;

	}

	/**
	 * Returns a defensive copy of all registered camera keyframes in chronological order.
	 *
	 * @return {Array<{ time: number, x: number, y: number, zoom: number, rotation: number, easing: (string|Function) }>} Sorted keyframe snapshots.
	 */
	getKeyframes() {

		return this._keyframes.map( ( kf ) => ( {
			time: kf.time,
			x: kf.x,
			y: kf.y,
			zoom: kf.zoom,
			rotation: kf.rotation,
			easing: kf.easing
		} ) );

	}

	/**
	 * Pure-time deterministic evaluation of the camera keyframe track at `timeSeconds`.
	 *
	 * Interpolates `x`, `y`, and `rotation` linearly under the segment's {@link evaluateEasing}
	 * curve, and interpolates `zoom` in log-space (`exp( lerp( log( z0 ), log( z1 ), e ) )`)
	 * for physically constant perceptual zoom velocity. Calls {@link Camera2D#update} and
	 * returns the evaluated pose.
	 *
	 * @param {number} [timeSeconds=0] - Timeline time in seconds.
	 * @return {{ x: number, y: number, zoom: number, rotation: number }} Evaluated camera pose.
	 */
	evaluate( timeSeconds = 0 ) {

		if ( typeof timeSeconds !== 'number' || ! Number.isFinite( timeSeconds ) ) {

			throw new Error( `Camera2D.evaluate(): Invalid timeSeconds (${ timeSeconds }).` );

		}

		const keys = this._keyframes;
		const count = keys.length;

		if ( count === 0 ) {

			this.update();
			return { x: this.x, y: this.y, zoom: this.zoom, rotation: this.rotation };

		}

		if ( count === 1 || timeSeconds <= keys[ 0 ].time ) {

			const k = keys[ 0 ];
			this.x = k.x;
			this.y = k.y;
			this.zoom = k.zoom;
			this.rotation = k.rotation;
			this.update();
			return { x: this.x, y: this.y, zoom: this.zoom, rotation: this.rotation };

		}

		const last = keys[ count - 1 ];

		if ( timeSeconds >= last.time ) {

			this.x = last.x;
			this.y = last.y;
			this.zoom = last.zoom;
			this.rotation = last.rotation;
			this.update();
			return { x: this.x, y: this.y, zoom: this.zoom, rotation: this.rotation };

		}

		// Binary search for segment [i, i + 1] bracketing timeSeconds
		let lo = 0;
		let hi = count - 2;

		while ( lo <= hi ) {

			const mid = ( lo + hi ) >> 1;

			if ( timeSeconds < keys[ mid ].time ) {

				hi = mid - 1;

			} else if ( timeSeconds > keys[ mid + 1 ].time ) {

				lo = mid + 1;

			} else {

				lo = mid;
				break;

			}

		}

		const i = lo;
		const k0 = keys[ i ];
		const k1 = keys[ i + 1 ];
		const dt = k1.time - k0.time;
		const u = dt > 0 ? ( timeSeconds - k0.time ) / dt : 1;

		const easing = k1.explicitEasing
			? k1.easing
			: ( i === 0 && k0.explicitEasing ? k0.easing : 'linear' );

		const e = evaluateEasing( easing, u );

		this.x = k0.x + ( k1.x - k0.x ) * e;
		this.y = k0.y + ( k1.y - k0.y ) * e;
		this.rotation = k0.rotation + ( k1.rotation - k0.rotation ) * e;

		if ( k0.zoom === k1.zoom || e === 0 ) {

			this.zoom = k0.zoom;

		} else if ( e === 1 ) {

			this.zoom = k1.zoom;

		} else {

			const logZ0 = Math.log( k0.zoom );
			const logZ1 = Math.log( k1.zoom );
			this.zoom = Math.max( MIN_ZOOM, Math.exp( logZ0 + ( logZ1 - logZ0 ) * e ) );

		}

		this.update();

		return { x: this.x, y: this.y, zoom: this.zoom, rotation: this.rotation };

	}

}

/**
 * Self-contained pixel-space 2D composition stage owning a Three.js {@link Scene},
 * orthographic {@link Camera2D}, root {@link Group}, and ordered {@link ParallaxLayer2D} stack.
 *
 * @three_import import { Stage2D } from 'three/addons/2d/Stage2D.js';
 */
class Stage2D {

	/**
	 * Constructs a new `Stage2D`.
	 *
	 * @param {Object} [options={}] - Stage configuration.
	 * @param {number} [options.width] - Stage width in pixels (defaults to preset width or `1920`).
	 * @param {number} [options.height] - Stage height in pixels (defaults to preset height or `1080`).
	 * @param {string} [options.preset] - Optional preset key from {@link STAGE_PRESETS}.
	 * @param {('center'|'top-left')} [options.origin='center'] - 2D coordinate origin convention.
	 * @param {(Color|number|string|null)} [options.background=null] - Optional scene background color (`null` for transparent).
	 * @param {number} [options.zStep=0.02] - Default per-item Z micro-offset stride for created layers.
	 */
	constructor( options = {} ) {

		const preset = options.preset !== undefined && options.preset !== null
			? _resolvePreset( options.preset )
			: null;

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isStage2D = true;

		/**
		 * Stage width in pixels.
		 *
		 * @type {number}
		 */
		this.width = _validateDimension(
			options.width ?? ( preset ? preset.width : STAGE_PRESETS.HD_1080P.width ),
			'width'
		);

		/**
		 * Stage height in pixels.
		 *
		 * @type {number}
		 */
		this.height = _validateDimension(
			options.height ?? ( preset ? preset.height : STAGE_PRESETS.HD_1080P.height ),
			'height'
		);

		/**
		 * Stage coordinate origin convention (`'center'` or `'top-left'`).
		 *
		 * @type {string}
		 * @default 'center'
		 */
		this.origin = _validateOrigin( options.origin ?? 'center' );

		/**
		 * Default Z micro-offset stride passed to layers created on this stage.
		 *
		 * @type {number}
		 * @default 0.02
		 */
		this.zStep = _validateDimension( options.zStep ?? 0.02, 'zStep' );

		/**
		 * Three.js {@link Scene} containing all stage layers.
		 *
		 * @type {Scene}
		 */
		this.scene = new Scene();

		if ( options.background !== undefined && options.background !== null ) {

			this.scene.background = options.background.isColor
				? options.background.clone()
				: new Color( options.background );

		} else {

			this.scene.background = null;

		}

		/**
		 * Pixel-space orthographic camera controller.
		 *
		 * @type {Camera2D}
		 */
		this.camera2D = new Camera2D( {
			width: this.width,
			height: this.height,
			origin: this.origin
		} );

		/**
		 * Direct alias to `this.camera2D.camera` for passing straight into Three.js renderers.
		 *
		 * @type {OrthographicCamera}
		 */
		this.camera = this.camera2D.camera;

		/**
		 * Root {@link Group} holding all {@link ParallaxLayer2D} instances.
		 *
		 * @type {Group}
		 */
		this.root = new Group();
		this.root.name = 'Stage2DRoot';
		this.scene.add( this.root );

		/**
		 * Registry of named {@link ParallaxLayer2D} instances.
		 *
		 * @type {Map<string, ParallaxLayer2D>}
		 */
		this.layers = new Map();

		this._layerZStride = Math.max( 10, this.zStep * LAYER_Z_SLOTS );
		this._nextLayerZIndex = 0;

	}

	/**
	 * Creates and registers a new {@link ParallaxLayer2D} on this stage.
	 *
	 * @param {string} name - Unique layer name.
	 * @param {Object} [options={}] - Layer configuration forwarded to {@link ParallaxLayer2D}.
	 * @param {number} [options.zIndex] - Coarse layer stacking index; auto-increments monotonically if omitted.
	 * @param {number} [options.depthFactor=1.0] - Parallax depth rate.
	 * @param {number} [options.baseZ] - Explicit base Z elevation; defaults to `zIndex * layerZStride`.
	 * @param {number} [options.zStep] - Per-item Z micro-offset stride; defaults to `this.zStep`.
	 * @return {ParallaxLayer2D} The created layer.
	 */
	createLayer( name, options = {} ) {

		if ( typeof name !== 'string' || name.length === 0 ) {

			throw new Error( 'Stage2D.createLayer(): Layer name must be a non-empty string.' );

		}

		if ( this.layers.has( name ) ) {

			throw new Error( `Stage2D.createLayer(): Layer "${ name }" already exists.` );

		}

		let zIndex;

		if ( options.zIndex !== undefined && options.zIndex !== null ) {

			if ( typeof options.zIndex !== 'number' || ! Number.isFinite( options.zIndex ) ) {

				throw new Error( `Stage2D.createLayer(): Invalid zIndex (${ options.zIndex }).` );

			}

			zIndex = options.zIndex;

			if ( zIndex >= this._nextLayerZIndex ) {

				this._nextLayerZIndex = Math.floor( zIndex ) + 1;

			}

		} else {

			zIndex = this._nextLayerZIndex;
			this._nextLayerZIndex += 1;

		}

		const baseZ = options.baseZ !== undefined ? options.baseZ : zIndex * this._layerZStride;
		const zStep = options.zStep !== undefined ? options.zStep : this.zStep;

		const layer = new ParallaxLayer2D( name, {
			zIndex,
			depthFactor: options.depthFactor ?? 1.0,
			baseZ,
			zStep
		} );

		layer.syncCamera( this.camera2D );

		this.layers.set( name, layer );
		this.root.add( layer );

		return layer;

	}

	/**
	 * Looks up a layer by name.
	 *
	 * @param {string} name - Layer name.
	 * @return {?ParallaxLayer2D} The matching layer, or `null` if not found.
	 */
	getLayer( name ) {

		return this.layers.get( name ) || null;

	}

	/**
	 * Removes a named layer from the stage and detaches it from `this.root`.
	 *
	 * @param {string} name - Layer name.
	 * @return {?ParallaxLayer2D} The removed layer, or `null` if not found.
	 */
	removeLayer( name ) {

		const layer = this.layers.get( name );

		if ( ! layer ) return null;

		this.layers.delete( name );
		this.root.remove( layer );

		return layer;

	}

	/**
	 * Adds a Three.js object to the specified named layer (creating the layer on demand
	 * with default hero-plane `depthFactor = 1.0` if it does not yet exist).
	 *
	 * @param {Object3D} object - Three.js object to add.
	 * @param {string} [layerName='main'] - Target layer name.
	 * @param {number} [zOrder] - Optional explicit intra-layer order passed to {@link ParallaxLayer2D#addItem}.
	 * @return {Object3D} The added object.
	 */
	add( object, layerName = 'main', zOrder ) {

		let layer = this.layers.get( layerName );

		if ( ! layer ) {

			layer = this.createLayer( layerName );

		}

		return layer.addItem( object, zOrder );

	}

	/**
	 * Resizes the stage and its underlying {@link Camera2D} to the given pixel dimensions.
	 *
	 * @param {number} width - New stage width in pixels.
	 * @param {number} height - New stage height in pixels.
	 * @return {Stage2D} A reference to this stage.
	 */
	setSize( width, height ) {

		this.width = _validateDimension( width, 'width' );
		this.height = _validateDimension( height, 'height' );
		this.camera2D.setSize( this.width, this.height );

		return this;

	}

	/**
	 * Converts 2D coordinates in this stage's `origin` convention into Three.js world-space
	 * XY coordinates on the stage plane:
	 * - `'center'`: `( x, y ) -> ( x, y )`
	 * - `'top-left'`: `( x, y ) -> ( x - width / 2, height / 2 - y )`
	 *
	 * When `target` is an existing `Object3D.position` (`Vector3`), only `.x` and `.y` are
	 * written so any layer Z ordering is preserved.
	 *
	 * @param {number} x - Horizontal coordinate in the stage's `origin` space.
	 * @param {number} y - Vertical coordinate in the stage's `origin` space.
	 * @param {(Vector3|Vector2)} [target=new Vector3()] - Optional output vector to avoid allocations.
	 * @return {(Vector3|Vector2)} Converted Three.js stage position.
	 */
	toStagePosition( x, y, target = new Vector3() ) {

		if ( this.origin === 'top-left' ) {

			target.x = _normalizeZero( x - this.width * 0.5 );
			target.y = _normalizeZero( this.height * 0.5 - y );

		} else {

			target.x = _normalizeZero( x );
			target.y = _normalizeZero( y );

		}

		return target;

	}

	/**
	 * Deterministically evaluates `camera2D` at `timeSeconds`, synchronizes every
	 * {@link ParallaxLayer2D} to the resulting camera pose, and refreshes world matrices.
	 *
	 * @param {number} [timeSeconds=0] - Timeline time in seconds.
	 * @return {{ x: number, y: number, zoom: number, rotation: number }} Evaluated camera pose.
	 */
	evaluate( timeSeconds = 0 ) {

		const pose = this.camera2D.evaluate( timeSeconds );

		for ( const layer of this.layers.values() ) {

			layer.syncCamera( this.camera2D );

		}

		this.scene.updateMatrixWorld( true );
		this.camera.updateMatrixWorld( true );

		return pose;

	}

	/**
	 * Tears down stage layers, clears camera keyframes, and detaches stage hierarchy
	 * from `this.scene`. Safe to call multiple times.
	 *
	 * @param {Object} [options={}] - Disposal options.
	 * @param {boolean} [options.disposeResources=false] - When `true`, also disposes geometries and materials of attached meshes.
	 */
	dispose( options = {} ) {

		if ( options.disposeResources === true ) {

			const geometries = new Set();
			const materials = new Set();

			this.root.traverse( ( child ) => {

				if ( child.geometry && typeof child.geometry.dispose === 'function' ) {

					geometries.add( child.geometry );

				}

				if ( child.material ) {

					if ( Array.isArray( child.material ) ) {

						for ( let i = 0; i < child.material.length; i ++ ) {

							const mat = child.material[ i ];
							if ( mat && typeof mat.dispose === 'function' ) materials.add( mat );

						}

					} else if ( typeof child.material.dispose === 'function' ) {

						materials.add( child.material );

					}

				}

			} );

			for ( const geo of geometries ) geo.dispose();
			for ( const mat of materials ) mat.dispose();

		}

		for ( const layer of this.layers.values() ) {

			layer.clear();

		}

		this.layers.clear();
		this.root.clear();
		this.scene.remove( this.root );
		this.scene.background = null;
		this.camera2D.clearKeyframes();
		this._nextLayerZIndex = 0;

	}

}

export {
	STAGE_PRESETS,
	ParallaxLayer2D,
	Camera2D,
	Stage2D
};
