import { MathUtils, PerspectiveCamera } from 'three';

/**
 * Physical cinema camera sensor gate presets (dimensions in millimeters).
 *
 * @constant
 * @type {Object<string, { width: number, height: number, anamorphicSqueeze: number }>}
 */
const SENSOR_PRESETS = Object.freeze( {
	FULL_FRAME: Object.freeze( { width: 36.0, height: 24.0, anamorphicSqueeze: 1.0 } ),
	SUPER_35: Object.freeze( { width: 24.89, height: 18.66, anamorphicSqueeze: 1.0 } ),
	ARRI_ALEXA_65: Object.freeze( { width: 54.12, height: 25.58, anamorphicSqueeze: 1.0 } ),
	RED_MONSTRO_8K: Object.freeze( { width: 40.96, height: 21.60, anamorphicSqueeze: 1.0 } ),
	SIXTEEN_MM: Object.freeze( { width: 10.26, height: 7.49, anamorphicSqueeze: 1.0 } ),
	ANAMORPHIC_2X: Object.freeze( { width: 36.0, height: 24.0, anamorphicSqueeze: 2.0 } )
} );

/**
 * Physically based cinema camera with filmback sensor presets, focus breathing,
 * Frostbite/Lagarde physical exposure (EV100), circle-of-confusion optics, and
 * aperture/anamorphic parameters compatible with `OfflineAccumulator`.
 *
 * @augments PerspectiveCamera
 */
class CineCamera extends PerspectiveCamera {

	/**
	 * Constructs a new cinema camera.
	 *
	 * @param {Object} [options] - Camera and lens configuration.
	 * @param {string} [options.sensorPreset='FULL_FRAME'] - Key from {@link SENSOR_PRESETS}.
	 * @param {number} [options.sensorWidth] - Sensor width in millimeters (defaults to preset width).
	 * @param {number} [options.sensorHeight] - Sensor height in millimeters (defaults to preset height).
	 * @param {number} [options.aspect] - Output aspect ratio (defaults to desqueezed sensor aspect).
	 * @param {number} [options.near=0.1] - Near clipping plane in meters.
	 * @param {number} [options.far=2000] - Far clipping plane in meters.
	 * @param {number} [options.focalLength=50] - Nominal lens focal length in millimeters.
	 * @param {number} [options.focusDistance=5] - Focus plane distance in meters.
	 * @param {number} [options.fStop=2.8] - Lens aperture f-number (e.g. 1.4, 2.8, 5.6).
	 * @param {number} [options.iso=100] - Sensor ISO sensitivity.
	 * @param {number} [options.shutterAngle=180] - Rotary shutter angle in degrees.
	 * @param {number} [options.fps=30] - Sequence frame rate in frames per second.
	 * @param {number} [options.anamorphicSqueeze] - Horizontal anamorphic squeeze factor (defaults to preset).
	 * @param {number} [options.focusBreathing=0.15] - Focus breathing intensity in `[0, 1]`.
	 * @param {number} [options.apertureBlades=7] - Iris blade count (`0` for circular, or `>= 5`).
	 * @param {number} [options.apertureRotation=0] - Iris blade rotation in radians.
	 */
	constructor( options = {} ) {

		const presetName = options.sensorPreset !== undefined ? options.sensorPreset : 'FULL_FRAME';
		const preset = SENSOR_PRESETS[ presetName ];

		if ( ! preset ) {

			throw new Error( `CineCamera: Unknown sensor preset "${ presetName }".` );

		}

		const sensorWidth = options.sensorWidth !== undefined ? options.sensorWidth : preset.width;
		const sensorHeight = options.sensorHeight !== undefined ? options.sensorHeight : preset.height;
		const anamorphicSqueeze = options.anamorphicSqueeze !== undefined ? options.anamorphicSqueeze : preset.anamorphicSqueeze;
		const aspect = options.aspect !== undefined ? options.aspect : ( sensorWidth * anamorphicSqueeze ) / sensorHeight;
		const near = options.near !== undefined ? options.near : 0.1;
		const far = options.far !== undefined ? options.far : 2000;

		super( 50, aspect, near, far );

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isCineCamera = true;

		this.type = 'CineCamera';

		/**
		 * Active sensor gate preset name.
		 *
		 * @type {string}
		 * @default 'FULL_FRAME'
		 */
		this.sensorPreset = presetName;

		/**
		 * Physical sensor width in millimeters.
		 *
		 * @type {number}
		 * @default 36
		 */
		this.sensorWidth = sensorWidth;

		/**
		 * Physical sensor height in millimeters.
		 *
		 * @type {number}
		 * @default 24
		 */
		this.sensorHeight = sensorHeight;

		/**
		 * Nominal lens focal length in millimeters.
		 *
		 * @type {number}
		 * @default 50
		 */
		this.focalLength = options.focalLength !== undefined ? options.focalLength : 50;

		/**
		 * Focus plane distance in meters.
		 *
		 * @type {number}
		 * @default 5
		 */
		this.focusDistance = options.focusDistance !== undefined ? options.focusDistance : 5;

		/**
		 * Lens aperture f-stop number.
		 *
		 * @type {number}
		 * @default 2.8
		 */
		this.fStop = options.fStop !== undefined ? options.fStop : 2.8;

		/**
		 * Sensor ISO speed rating.
		 *
		 * @type {number}
		 * @default 100
		 */
		this.iso = options.iso !== undefined ? options.iso : 100;

		/**
		 * Rotary shutter angle in degrees (180 degrees = 1 / (2 * fps) exposure).
		 *
		 * @type {number}
		 * @default 180
		 */
		this.shutterAngle = options.shutterAngle !== undefined ? options.shutterAngle : 180;

		/**
		 * Frame rate in frames per second.
		 *
		 * @type {number}
		 * @default 30
		 */
		this.fps = options.fps !== undefined ? options.fps : 30;

		/**
		 * Horizontal anamorphic squeeze factor (`1.0` for spherical, `2.0` for 2x anamorphic).
		 *
		 * @type {number}
		 * @default 1
		 */
		this.anamorphicSqueeze = anamorphicSqueeze;

		/**
		 * Focus breathing strength in `[0, 1]`. Simulates effective focal length extension
		 * when focusing closely.
		 *
		 * @type {number}
		 * @default 0.15
		 */
		this.focusBreathing = options.focusBreathing !== undefined ? options.focusBreathing : 0.15;

		/**
		 * Number of diaphragm blades (`0` = circular aperture, `>= 5` = polygonal bokeh).
		 *
		 * @type {number}
		 * @default 7
		 */
		this.apertureBlades = options.apertureBlades !== undefined ? options.apertureBlades : 7;

		/**
		 * Diaphragm blade rotation in radians.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.apertureRotation = options.apertureRotation !== undefined ? options.apertureRotation : 0;

		this.updateLens();

	}

	/**
	 * Applies a named sensor gate preset from {@link SENSOR_PRESETS} and updates the lens projection.
	 *
	 * @param {string} name - Preset key (e.g. `'FULL_FRAME'`, `'SUPER_35'`, `'ANAMORPHIC_2X'`).
	 * @return {CineCamera} A reference to this camera.
	 */
	setSensorPreset( name ) {

		const preset = SENSOR_PRESETS[ name ];

		if ( ! preset ) {

			throw new Error( `CineCamera: Unknown sensor preset "${ name }".` );

		}

		this.sensorPreset = name;
		this.sensorWidth = preset.width;
		this.sensorHeight = preset.height;
		this.anamorphicSqueeze = preset.anamorphicSqueeze;

		this.updateLens();

		return this;

	}

	/**
	 * Computes the effective focal length in millimeters accounting for thin-lens focus breathing.
	 *
	 * @return {number} Effective focal length in millimeters.
	 */
	getEffectiveFocalLength() {

		const fMm = Math.max( 1e-3, this.focalLength );
		const breathing = Math.max( 0, Math.min( 1, this.focusBreathing ) );

		if ( breathing === 0 || ! Number.isFinite( this.focusDistance ) ) {

			return fMm;

		}

		const fMeters = fMm * 0.001;
		const dist = Math.max( fMeters * 1.1, this.focusDistance );
		const magnification = fMeters / ( dist - fMeters );

		return fMm * ( 1 + breathing * magnification );

	}

	/**
	 * Returns the physical horizontal field of view in degrees across the sensor gate,
	 * accounting for `anamorphicSqueeze` and focus breathing.
	 *
	 * @return {number} Horizontal field of view in degrees.
	 */
	getHorizontalFOV() {

		const effectiveFocalLength = this.getEffectiveFocalLength();
		const desqueezedWidth = this.sensorWidth * Math.max( 0.25, this.anamorphicSqueeze );

		return MathUtils.RAD2DEG * 2 * Math.atan( ( 0.5 * desqueezedWidth ) / effectiveFocalLength );

	}

	/**
	 * Recomputes vertical FOV (with focus breathing), syncs `focus` and `filmGauge`,
	 * and updates the camera's projection matrix.
	 *
	 * @return {CineCamera} A reference to this camera.
	 */
	updateLens() {

		const effectiveFocalLength = this.getEffectiveFocalLength();

		this.fov = MathUtils.RAD2DEG * 2 * Math.atan( ( 0.5 * this.sensorHeight ) / effectiveFocalLength );
		this.focus = this.focusDistance;
		this.filmGauge = this.sensorWidth;

		this.updateProjectionMatrix();

		return this;

	}

	/**
	 * Returns the physical shutter exposure time in seconds from `shutterAngle` and `fps`.
	 *
	 * @return {number} Exposure duration in seconds.
	 */
	getShutterSpeed() {

		return ( this.shutterAngle / 360 ) / Math.max( 1e-4, this.fps );

	}

	/**
	 * Computes Exposure Value at ISO 100 using the Lagarde / Frostbite (2014) physical camera model.
	 *
	 * @return {number} EV100 value.
	 */
	getEV100() {

		const shutterSpeed = Math.max( 1e-8, this.getShutterSpeed() );
		const iso = Math.max( 1e-4, this.iso );

		return Math.log2( ( ( this.fStop * this.fStop ) / shutterSpeed ) * ( 100 / iso ) );

	}

	/**
	 * Computes linear photographic exposure multiplier (`1 / (1.2 * 2^EV100)`).
	 *
	 * @return {number} Linear exposure scale factor.
	 */
	getExposure() {

		return 1.0 / ( 1.2 * Math.pow( 2, this.getEV100() ) );

	}

	/**
	 * Returns the physical entrance pupil (aperture) radius in meters.
	 *
	 * @return {number} Aperture radius in meters.
	 */
	getApertureRadius() {

		return ( this.focalLength * 0.001 ) / ( 2 * Math.max( 1e-4, this.fStop ) );

	}

	/**
	 * Computes the physical thin-lens Circle of Confusion diameter on the sensor in millimeters
	 * for a subject at `subjectDistance` meters from the camera.
	 *
	 * @param {number} subjectDistance - Distance from camera to subject in meters.
	 * @return {number} Circle of Confusion diameter on the sensor in millimeters.
	 */
	getCircleOfConfusion( subjectDistance ) {

		const f = this.focalLength * 0.001;
		const dist = Math.max( 1e-4, subjectDistance );
		const denom = this.fStop * Math.max( 1e-4, this.focusDistance - f );

		return ( Math.abs( subjectDistance - this.focusDistance ) / dist ) * ( f * f ) / denom * 1000;

	}

	/**
	 * Applies this camera's physical exposure directly to a renderer's `toneMappingExposure`.
	 *
	 * @param {Object} renderer - Three.js `WebGLRenderer` or `WebGPURenderer`.
	 * @return {number} The applied linear exposure value.
	 */
	applyExposure( renderer ) {

		const exposure = this.getExposure();
		renderer.toneMappingExposure = exposure;

		return exposure;

	}

	/**
	 * Copies another `CineCamera`'s properties into this instance.
	 *
	 * @param {CineCamera} source - Source camera.
	 * @param {boolean} [recursive] - Whether to recursively copy children.
	 * @return {CineCamera} A reference to this camera.
	 */
	copy( source, recursive ) {

		super.copy( source, recursive );

		this.sensorPreset = source.sensorPreset;
		this.sensorWidth = source.sensorWidth;
		this.sensorHeight = source.sensorHeight;
		this.focalLength = source.focalLength;
		this.focusDistance = source.focusDistance;
		this.fStop = source.fStop;
		this.iso = source.iso;
		this.shutterAngle = source.shutterAngle;
		this.fps = source.fps;
		this.anamorphicSqueeze = source.anamorphicSqueeze;
		this.focusBreathing = source.focusBreathing;
		this.apertureBlades = source.apertureBlades;
		this.apertureRotation = source.apertureRotation;

		this.updateLens();

		return this;

	}

}

export { CineCamera, SENSOR_PRESETS };
