import {
	Group,
	Matrix4,
	Quaternion,
	RectAreaLight,
	SpotLight,
	Vector3
} from 'three';

const _position = /*@__PURE__*/ new Vector3();
const _target = /*@__PURE__*/ new Vector3();
const _m1 = /*@__PURE__*/ new Matrix4();
const _q1 = /*@__PURE__*/ new Quaternion();

/**
 * Paired rectangular area light and shadow-casting spotlight rig.
 *
 * Combines physically accurate `RectAreaLight` LTC diffuse/specular illumination with a
 * synchronized shadow-casting `SpotLight` whose origin jitters across the emitting rectangle
 * `[-width/2, width/2] x [-height/2, height/2]` during offline multi-sample accumulation
 * (`OfflineAccumulator` `lightJitters`) to produce true soft area-light penumbra shadows.
 *
 * @augments Group
 */
class AreaLightShadowRig extends Group {

	/**
	 * Constructs a new area light shadow rig.
	 *
	 * @param {Object} [options] - Rig configuration.
	 * @param {(number|Color|string)} [options.color=0xffffff] - Light color.
	 * @param {number} [options.intensity=5] - `RectAreaLight` intensity in nits (cd/m^2).
	 * @param {number} [options.width=2] - Area light emitter width in meters.
	 * @param {number} [options.height=2] - Area light emitter height in meters.
	 * @param {number} [options.targetDistance=5] - Local `-Z` distance to shadow spotlight target.
	 * @param {number} [options.shadowIntensityScale=1] - Multiplier converting area light intensity to shadow spotlight intensity.
	 * @param {number} [options.shadowDistance=0] - Maximum shadow spotlight distance (`0` = unlimited).
	 * @param {number} [options.shadowAngle=Math.PI/3] - Shadow spotlight cone half-angle in radians.
	 * @param {number} [options.shadowPenumbra=0.5] - Shadow spotlight edge penumbra in `[0, 1]`.
	 * @param {number} [options.shadowDecay=2] - Shadow spotlight distance decay exponent.
	 * @param {number} [options.shadowMapSize=1024] - Shadow map width and height in pixels.
	 * @param {number} [options.shadowBias=-0.0005] - Shadow depth bias.
	 * @param {number} [options.shadowNormalBias=0.02] - Shadow normal bias.
	 */
	constructor( options = {} ) {

		super();

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isAreaLightShadowRig = true;

		this.type = 'AreaLightShadowRig';

		const color = options.color !== undefined ? options.color : 0xffffff;
		const intensity = options.intensity !== undefined ? options.intensity : 5;
		const width = options.width !== undefined ? options.width : 2;
		const height = options.height !== undefined ? options.height : 2;

		/**
		 * Distance along local `-Z` to the paired spotlight's aim target.
		 *
		 * @type {number}
		 * @default 5
		 */
		this.targetDistance = options.targetDistance !== undefined ? options.targetDistance : 5;

		/**
		 * Scale factor applied when syncing `shadowLight.intensity` from `areaLight.intensity`.
		 *
		 * @type {number}
		 * @default 1
		 */
		this.shadowIntensityScale = options.shadowIntensityScale !== undefined ? options.shadowIntensityScale : 1;

		/**
		 * Physical LTC rectangular area light emitting along local `-Z`.
		 *
		 * @type {RectAreaLight}
		 */
		this.areaLight = new RectAreaLight( color, intensity, width, height );
		this.areaLight.name = 'AreaLightShadowRig_AreaLight';
		this.add( this.areaLight );

		const shadowDistance = options.shadowDistance !== undefined ? options.shadowDistance : 0;
		const shadowAngle = options.shadowAngle !== undefined ? options.shadowAngle : Math.PI / 3;
		const shadowPenumbra = options.shadowPenumbra !== undefined ? options.shadowPenumbra : 0.5;
		const shadowDecay = options.shadowDecay !== undefined ? options.shadowDecay : 2;
		const shadowMapSize = options.shadowMapSize !== undefined ? options.shadowMapSize : 1024;

		/**
		 * Synchronized shadow-casting spotlight jittered across the area light's surface.
		 *
		 * @type {SpotLight}
		 */
		this.shadowLight = new SpotLight( color, intensity * this.shadowIntensityScale, shadowDistance, shadowAngle, shadowPenumbra, shadowDecay );
		this.shadowLight.name = 'AreaLightShadowRig_ShadowLight';
		this.shadowLight.position.set( 0, 0, 0 );
		this.shadowLight.castShadow = true;
		this.shadowLight.shadow.mapSize.set( shadowMapSize, shadowMapSize );
		this.shadowLight.shadow.bias = options.shadowBias !== undefined ? options.shadowBias : - 0.0005;
		this.shadowLight.shadow.normalBias = options.shadowNormalBias !== undefined ? options.shadowNormalBias : 0.02;

		this.add( this.shadowLight, this.shadowLight.target );

		this.sync();

	}

	/**
	 * Emitter width in meters (proxied to `areaLight.width`).
	 *
	 * @type {number}
	 */
	get width() {

		return this.areaLight.width;

	}

	set width( value ) {

		this.areaLight.width = value;

	}

	/**
	 * Emitter height in meters (proxied to `areaLight.height`).
	 *
	 * @type {number}
	 */
	get height() {

		return this.areaLight.height;

	}

	set height( value ) {

		this.areaLight.height = value;

	}

	/**
	 * Orients the rig so its local `-Z` emission axis (matching `RectAreaLight` and `SpotLight`)
	 * points directly at the given world-space target.
	 *
	 * @param {(number|Vector3)} x - Target vector or world X coordinate.
	 * @param {number} [y] - Target world Y coordinate.
	 * @param {number} [z] - Target world Z coordinate.
	 */
	lookAt( x, y, z ) {

		if ( x && x.isVector3 ) {

			_target.copy( x );

		} else {

			_target.set( x, y, z );

		}

		const parent = this.parent;

		this.updateWorldMatrix( true, false );
		_position.setFromMatrixPosition( this.matrixWorld );

		// Match Light/Camera -Z forward convention so areaLight & shadowLight face the target
		_m1.lookAt( _position, _target, this.up );
		this.quaternion.setFromRotationMatrix( _m1 );

		if ( parent ) {

			_m1.extractRotation( parent.matrixWorld );
			_q1.setFromRotationMatrix( _m1 );
			this.quaternion.premultiply( _q1.invert() );

		}

		this.updateMatrixWorld( true );

	}

	/**
	 * Synchronizes `shadowLight` color, intensity, and local target placement with `areaLight`.
	 *
	 * @return {AreaLightShadowRig} A reference to this rig.
	 */
	sync() {

		this.shadowLight.color.copy( this.areaLight.color );
		this.shadowLight.intensity = this.areaLight.intensity * this.shadowIntensityScale;
		this.shadowLight.target.position.set( 0, 0, - Math.max( 0.01, this.targetDistance ) );
		this.shadowLight.target.updateMatrixWorld( true );

		return this;

	}

	/**
	 * Jitters the shadow-casting spotlight across the emitting rectangle
	 * `[-width/2, width/2] x [-height/2, height/2]` from normalized coordinates `(u, v)` in `[0, 1]`.
	 *
	 * @param {number} u - Normalized horizontal surface sample in `[0, 1]`.
	 * @param {number} v - Normalized vertical surface sample in `[0, 1]`.
	 * @return {Vector3} The updated local position of `shadowLight`.
	 */
	applySubSample( u, v ) {

		const jx = ( u - 0.5 ) * this.areaLight.width;
		const jy = ( v - 0.5 ) * this.areaLight.height;

		this.shadowLight.position.set( jx, jy, 0 );
		this.shadowLight.updateMatrixWorld( true );

		return this.shadowLight.position;

	}

	/**
	 * Resets the jittered shadow spotlight back to the area light center `(0, 0, 0)`.
	 *
	 * @return {AreaLightShadowRig} A reference to this rig.
	 */
	resetSubSample() {

		this.shadowLight.position.set( 0, 0, 0 );
		this.shadowLight.updateMatrixWorld( true );

		return this;

	}

	/**
	 * Returns a jitter callback `( u, v ) => void` ready to be passed to
	 * `OfflineAccumulator`'s `lightJitters` array.
	 *
	 * @return {function(number, number): void} Sub-sample jitter callback.
	 */
	createJitterCallback() {

		return ( u, v ) => {

			this.applySubSample( u, v );

		};

	}

	/**
	 * Disposes the underlying area light and shadow spotlight resources.
	 */
	dispose() {

		this.areaLight.dispose();
		this.shadowLight.dispose();

	}

}

export { AreaLightShadowRig };
