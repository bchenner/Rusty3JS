import {
	DirectionalLight,
	Group,
	MathUtils,
	RectAreaLight,
	SpotLight,
	Vector3
} from 'three';

const _offset = /*@__PURE__*/ new Vector3();

/**
 * Built-in studio lighting presets defining spherical azimuth/elevation angles (degrees),
 * light intensities, and color temperatures for key, fill, rim, and eye-catch lights.
 *
 * @constant
 * @type {Object<string, Object>}
 */
const STUDIO_LIGHT_PRESETS = Object.freeze( {
	THREE_POINT: Object.freeze( {
		key: Object.freeze( { azimuth: 40, elevation: 35, intensity: 3.4, color: 0xfff1de } ),
		fill: Object.freeze( { azimuth: - 48, elevation: 18, intensity: 0.48, color: 0xc7dfff } ),
		rim: Object.freeze( { azimuth: - 148, elevation: 38, intensity: 2.0, color: 0xdfeeff } ),
		eyeCatch: Object.freeze( { azimuth: 15, elevation: 18, intensity: 0.9, color: 0xffffff } )
	} ),
	REMBRANDT: Object.freeze( {
		key: Object.freeze( { azimuth: 52, elevation: 44, intensity: 4.2, color: 0xffe6c7 } ),
		fill: Object.freeze( { azimuth: - 52, elevation: 14, intensity: 0.22, color: 0xb4d0ff } ),
		rim: Object.freeze( { azimuth: - 145, elevation: 35, intensity: 1.5, color: 0xffe4c2 } ),
		eyeCatch: Object.freeze( { azimuth: 20, elevation: 20, intensity: 0.55, color: 0xfff5e6 } )
	} ),
	DRAMATIC_RIM: Object.freeze( {
		key: Object.freeze( { azimuth: 72, elevation: 30, intensity: 2.6, color: 0xffe2c4 } ),
		fill: Object.freeze( { azimuth: - 62, elevation: 10, intensity: 0.08, color: 0x8fb0e8 } ),
		rim: Object.freeze( { azimuth: 175, elevation: 34, intensity: 4.8, color: 0xd4ebff } ),
		eyeCatch: Object.freeze( { azimuth: 10, elevation: 15, intensity: 0.35, color: 0xffffff } )
	} ),
	SOFT_COMMERCIAL: Object.freeze( {
		key: Object.freeze( { azimuth: 32, elevation: 30, intensity: 3.0, color: 0xfff8ee } ),
		fill: Object.freeze( { azimuth: - 36, elevation: 24, intensity: 0.85, color: 0xeaf4ff } ),
		rim: Object.freeze( { azimuth: - 160, elevation: 42, intensity: 1.5, color: 0xffffff } ),
		eyeCatch: Object.freeze( { azimuth: 0, elevation: 22, intensity: 1.4, color: 0xffffff } )
	} ),
	HIGH_KEY: Object.freeze( {
		key: Object.freeze( { azimuth: 25, elevation: 35, intensity: 3.2, color: 0xffffff } ),
		fill: Object.freeze( { azimuth: - 30, elevation: 30, intensity: 1.6, color: 0xf4f8ff } ),
		rim: Object.freeze( { azimuth: 180, elevation: 40, intensity: 1.8, color: 0xffffff } ),
		eyeCatch: Object.freeze( { azimuth: 0, elevation: 20, intensity: 1.8, color: 0xffffff } )
	} )
} );

/**
 * Computes a spherical offset vector from azimuth and elevation angles in degrees.
 *
 * @private
 * @param {number} azimuthDeg - Azimuth around +Y in degrees (`0` = +Z, `+90` = +X).
 * @param {number} elevationDeg - Elevation above XZ plane in degrees.
 * @param {number} distance - Radius from target.
 * @param {Vector3} target - Output vector.
 * @return {Vector3} Output vector.
 */
function _sphericalOffset( azimuthDeg, elevationDeg, distance, target ) {

	const az = azimuthDeg * MathUtils.DEG2RAD;
	const el = elevationDeg * MathUtils.DEG2RAD;
	const cosEl = Math.cos( el );

	return target.set(
		distance * cosEl * Math.sin( az ),
		distance * Math.sin( el ),
		distance * cosEl * Math.cos( az )
	);

}

/**
 * Cinematic studio lighting rig grouping a shadow-casting key `DirectionalLight`,
 * a soft fill `DirectionalLight`, a rim `SpotLight`, and an optional eye-catch `RectAreaLight`.
 *
 * @augments Group
 */
class StudioLightRig extends Group {

	/**
	 * Constructs a new studio lighting rig.
	 *
	 * @param {Object} [options] - Rig configuration.
	 * @param {string} [options.preset='THREE_POINT'] - Initial preset key from {@link STUDIO_LIGHT_PRESETS}.
	 * @param {Vector3} [options.target] - Initial aim target position.
	 * @param {number} [options.subjectRadius=1] - Subject bounding radius in meters (scales light distances and shadow frustum).
	 * @param {number} [options.distanceFactor=3.5] - Multiplier from `subjectRadius` to light placement radius.
	 * @param {number} [options.shadowMapSize=2048] - Key light shadow map resolution (width and height).
	 * @param {boolean} [options.eyeCatchLight=true] - Whether to include a rectangular specular eye-catch light.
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
		this.isStudioLightRig = true;

		this.type = 'StudioLightRig';

		/**
		 * Active studio preset name.
		 *
		 * @type {string}
		 */
		this.preset = options.preset !== undefined ? options.preset : 'THREE_POINT';

		/**
		 * Current aim target position in local rig space.
		 *
		 * @type {Vector3}
		 */
		this.target = options.target ? options.target.clone() : new Vector3();

		/**
		 * Subject bounding radius used to size light distances and shadow camera bounds.
		 *
		 * @type {number}
		 * @default 1
		 */
		this.subjectRadius = Math.max( 0.01, options.subjectRadius !== undefined ? options.subjectRadius : 1 );

		/**
		 * Multiplier from `subjectRadius` to light orbital distance.
		 *
		 * @type {number}
		 * @default 3.5
		 */
		this.distanceFactor = options.distanceFactor !== undefined ? options.distanceFactor : 3.5;

		const shadowMapSize = options.shadowMapSize !== undefined ? options.shadowMapSize : 2048;

		// Primary shadow-casting key light
		this.keyLight = new DirectionalLight( 0xfff4e6, 3.0 );
		this.keyLight.name = 'StudioKeyLight';
		this.keyLight.castShadow = true;
		this.keyLight.shadow.mapSize.set( shadowMapSize, shadowMapSize );
		this.keyLight.shadow.bias = - 0.0005;
		this.keyLight.shadow.normalBias = 0.02;
		this.add( this.keyLight, this.keyLight.target );

		// Soft fill light
		this.fillLight = new DirectionalLight( 0xdbeaff, 1.0 );
		this.fillLight.name = 'StudioFillLight';
		this.fillLight.castShadow = false;
		this.add( this.fillLight, this.fillLight.target );

		// Rim / hair backlight cone (decay 0 keeps consistent rim strength across subject scales)
		this.rimLight = new SpotLight( 0xe6f0ff, 2.2, 0, Math.PI / 3, 0.65, 0 );
		this.rimLight.name = 'StudioRimLight';
		this.rimLight.castShadow = false;
		this.add( this.rimLight, this.rimLight.target );

		// Optional specular eye-catch softbox
		const enableEyeCatch = options.eyeCatchLight !== undefined ? options.eyeCatchLight : true;

		if ( enableEyeCatch ) {

			this.eyeCatchLight = new RectAreaLight( 0xffffff, 1.2, 0.5, 0.35 );
			this.eyeCatchLight.name = 'StudioEyeCatchLight';
			this.add( this.eyeCatchLight );

		} else {

			this.eyeCatchLight = null;

		}

		// Spherical placement angles (degrees)
		this.keyAzimuth = 40;
		this.keyElevation = 35;
		this.fillAzimuth = - 45;
		this.fillElevation = 20;
		this.rimAzimuth = - 150;
		this.rimElevation = 40;
		this.eyeCatchAzimuth = 15;
		this.eyeCatchElevation = 18;

		this.setPreset( this.preset );

	}

	/**
	 * Applies a named lighting preset from {@link STUDIO_LIGHT_PRESETS} and repositions all lights.
	 *
	 * @param {string} name - Preset name (`'THREE_POINT'`, `'REMBRANDT'`, `'DRAMATIC_RIM'`, `'SOFT_COMMERCIAL'`, `'HIGH_KEY'`).
	 * @return {StudioLightRig} A reference to this rig.
	 */
	setPreset( name ) {

		const cfg = STUDIO_LIGHT_PRESETS[ name ];

		if ( ! cfg ) {

			throw new Error( `StudioLightRig: Unknown studio lighting preset "${ name }".` );

		}

		this.preset = name;

		this.keyAzimuth = cfg.key.azimuth;
		this.keyElevation = cfg.key.elevation;
		this.keyLight.color.setHex( cfg.key.color );
		this.keyLight.intensity = cfg.key.intensity;

		this.fillAzimuth = cfg.fill.azimuth;
		this.fillElevation = cfg.fill.elevation;
		this.fillLight.color.setHex( cfg.fill.color );
		this.fillLight.intensity = cfg.fill.intensity;

		this.rimAzimuth = cfg.rim.azimuth;
		this.rimElevation = cfg.rim.elevation;
		this.rimLight.color.setHex( cfg.rim.color );
		this.rimLight.intensity = cfg.rim.intensity;

		this.eyeCatchAzimuth = cfg.eyeCatch.azimuth;
		this.eyeCatchElevation = cfg.eyeCatch.elevation;

		if ( this.eyeCatchLight !== null ) {

			this.eyeCatchLight.color.setHex( cfg.eyeCatch.color );
			this.eyeCatchLight.intensity = cfg.eyeCatch.intensity;

		}

		this.aimAt( this.target, this.subjectRadius );

		return this;

	}

	/**
	 * Aims all rig lights at `target` and fits orbital distances and key shadow frustum to `subjectRadius`.
	 *
	 * @param {Vector3} target - Target center point.
	 * @param {number} [subjectRadius=this.subjectRadius] - Subject bounding radius in meters.
	 * @return {StudioLightRig} A reference to this rig.
	 */
	aimAt( target, subjectRadius = this.subjectRadius ) {

		if ( target ) {

			this.target.copy( target );

		}

		this.subjectRadius = Math.max( 0.01, subjectRadius );
		const distance = this.subjectRadius * this.distanceFactor;

		// Key light
		_sphericalOffset( this.keyAzimuth, this.keyElevation, distance, _offset );
		this.keyLight.position.copy( this.target ).add( _offset );
		this.keyLight.target.position.copy( this.target );

		// Tightly fit key orthographic shadow frustum to subject
		const extent = this.subjectRadius * 1.5;
		const shadowCam = this.keyLight.shadow.camera;
		shadowCam.left = - extent;
		shadowCam.right = extent;
		shadowCam.top = extent;
		shadowCam.bottom = - extent;
		shadowCam.near = Math.max( 0.05, distance - this.subjectRadius * 2.5 );
		shadowCam.far = distance + this.subjectRadius * 3.0;
		shadowCam.updateProjectionMatrix();

		// Fill light
		_sphericalOffset( this.fillAzimuth, this.fillElevation, distance, _offset );
		this.fillLight.position.copy( this.target ).add( _offset );
		this.fillLight.target.position.copy( this.target );

		// Rim light
		_sphericalOffset( this.rimAzimuth, this.rimElevation, distance, _offset );
		this.rimLight.position.copy( this.target ).add( _offset );
		this.rimLight.target.position.copy( this.target );

		// Eye-catch light
		if ( this.eyeCatchLight !== null ) {

			_sphericalOffset( this.eyeCatchAzimuth, this.eyeCatchElevation, distance * 0.85, _offset );
			this.eyeCatchLight.position.copy( this.target ).add( _offset );
			this.eyeCatchLight.width = this.subjectRadius * 0.5;
			this.eyeCatchLight.height = this.subjectRadius * 0.35;
			this.eyeCatchLight.lookAt( this.target );

		}

		this.updateMatrixWorld( true );

		return this;

	}

	/**
	 * Moves the key light to exact spherical azimuth and elevation angles (degrees)
	 * around the active `target`.
	 *
	 * @param {number} azDeg - Key light azimuth in degrees.
	 * @param {number} elDeg - Key light elevation in degrees.
	 * @return {StudioLightRig} A reference to this rig.
	 */
	setKeyAzimuthElevation( azDeg, elDeg ) {

		this.keyAzimuth = azDeg;
		this.keyElevation = elDeg;

		const distance = this.subjectRadius * this.distanceFactor;
		_sphericalOffset( azDeg, elDeg, distance, _offset );
		this.keyLight.position.copy( this.target ).add( _offset );
		this.keyLight.target.position.copy( this.target );
		this.keyLight.updateMatrixWorld( true );

		return this;

	}

	/**
	 * Sets the key-to-fill contrast ratio (`keyLight.intensity / fillLight.intensity`)
	 * by adjusting `fillLight.intensity` relative to the current `keyLight.intensity`.
	 *
	 * @param {number} ratio - Key-to-fill contrast ratio (e.g. `2`, `4`, `8`).
	 * @return {StudioLightRig} A reference to this rig.
	 */
	setContrastRatio( ratio ) {

		const safeRatio = Math.max( 1e-4, ratio );
		this.fillLight.intensity = this.keyLight.intensity / safeRatio;

		return this;

	}

	/**
	 * Disposes shadow maps and GPU resources owned by this rig's lights.
	 */
	dispose() {

		this.keyLight.dispose();
		this.fillLight.dispose();
		this.rimLight.dispose();

		if ( this.eyeCatchLight !== null ) {

			this.eyeCatchLight.dispose();

		}

	}

}

StudioLightRig.PRESETS = STUDIO_LIGHT_PRESETS;

export { StudioLightRig, STUDIO_LIGHT_PRESETS };
