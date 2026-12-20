import {
	BackSide,
	BufferGeometry,
	Color,
	DoubleSide,
	Float32BufferAttribute,
	Mesh,
	MeshBasicMaterial,
	PMREMGenerator,
	PlaneGeometry,
	Scene,
	SphereGeometry
} from 'three';

/**
 * Recursively freezes a plain configuration object or array.
 *
 * @private
 * @param {any} value - Value to freeze.
 * @return {any} The deeply frozen value.
 */
function _deepFreeze( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		for ( let i = 0; i < value.length; i ++ ) {

			_deepFreeze( value[ i ] );

		}

	} else {

		const keys = Object.keys( value );

		for ( let i = 0; i < keys.length; i ++ ) {

			_deepFreeze( value[ keys[ i ] ] );

		}

	}

	return Object.freeze( value );

}

/**
 * Applies linear saturation and exposure scaling to a linear RGB triplet.
 *
 * @private
 * @param {Array<number>} rgb - Base linear RGB `[ r, g, b ]`.
 * @param {number} intensity - Radiance multiplier.
 * @param {number} exposure - Scene exposure multiplier.
 * @param {number} saturation - Chromatic saturation multiplier (`1.0` = neutral, `0.0` = grayscale).
 * @param {Color} target - Destination `Color` instance.
 * @return {Color} Populated HDR linear `Color`.
 */
function _computeLinearHDRColor( rgb, intensity, exposure, saturation, target ) {

	const r = rgb[ 0 ];
	const g = rgb[ 1 ];
	const b = rgb[ 2 ];

	const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	const sr = Math.max( 0, luma + ( r - luma ) * saturation );
	const sg = Math.max( 0, luma + ( g - luma ) * saturation );
	const sb = Math.max( 0, luma + ( b - luma ) * saturation );
	const scale = Math.max( 0, intensity * exposure );

	return target.setRGB( sr * scale, sg * scale, sb * scale );

}

/**
 * Builds a spherical enclosure geometry whose vertex colors smoothly interpolate
 * between zenith, horizon band, and ground bounce in unclamped linear HDR RGB.
 *
 * @private
 * @param {Object} domeConfig - Preset dome color definition.
 * @param {number} exposure - Exposure multiplier.
 * @param {number} saturation - Saturation multiplier.
 * @return {SphereGeometry} Vertex-colored dome geometry.
 */
function _createDomeGeometry( domeConfig, exposure, saturation ) {

	const geometry = new SphereGeometry( 30, 32, 24 );
	geometry.deleteAttribute( 'uv' );

	const positionAttr = geometry.getAttribute( 'position' );
	const vertexCount = positionAttr.count;
	const colors = new Float32Array( vertexCount * 3 );

	const zenithColor = _computeLinearHDRColor( domeConfig.zenith, domeConfig.intensity, exposure, saturation, new Color() );
	const horizonColor = _computeLinearHDRColor( domeConfig.horizon, domeConfig.intensity, exposure, saturation, new Color() );
	const groundColor = _computeLinearHDRColor( domeConfig.ground, domeConfig.intensity, exposure, saturation, new Color() );
	const horizonExponent = domeConfig.horizonExponent !== undefined ? domeConfig.horizonExponent : 1.8;

	for ( let i = 0; i < vertexCount; i ++ ) {

		const y = positionAttr.getY( i ) / 30;
		let r, g, b;

		if ( y >= 0 ) {

			const t = Math.pow( Math.min( 1, Math.max( 0, y ) ), 1 / horizonExponent );
			r = horizonColor.r + ( zenithColor.r - horizonColor.r ) * t;
			g = horizonColor.g + ( zenithColor.g - horizonColor.g ) * t;
			b = horizonColor.b + ( zenithColor.b - horizonColor.b ) * t;

		} else {

			const t = Math.pow( Math.min( 1, Math.max( 0, - y ) ), 0.7 );
			r = horizonColor.r + ( groundColor.r - horizonColor.r ) * t;
			g = horizonColor.g + ( groundColor.g - horizonColor.g ) * t;
			b = horizonColor.b + ( groundColor.b - horizonColor.b ) * t;

		}

		colors[ i * 3 ] = r;
		colors[ i * 3 + 1 ] = g;
		colors[ i * 3 + 2 ] = b;

	}

	geometry.setAttribute( 'color', new Float32BufferAttribute( colors, 3 ) );

	return geometry;

}

/**
 * Builds a subdivided rectangular studio softbox geometry with smooth cosine-feathered
 * scrim falloff baked into vertex colors (`1.0` at center -> `0.0` at edges) so glossy
 * surfaces reflect realistic silk-diffused softboxes rather than hard flat quads.
 *
 * @private
 * @param {number} [segX=12] - Horizontal mesh subdivisions.
 * @param {number} [segY=12] - Vertical mesh subdivisions.
 * @return {PlaneGeometry} Feathered rectangular softbox geometry.
 */
function _createFeatheredRectGeometry( segX = 12, segY = 12 ) {

	const geometry = new PlaneGeometry( 1, 1, segX, segY );
	geometry.deleteAttribute( 'uv' );

	const pos = geometry.getAttribute( 'position' );
	const count = pos.count;
	const colors = new Float32Array( count * 3 );

	for ( let i = 0; i < count; i ++ ) {

		// Normalized coordinates in [-1, 1] across the unit plane
		const nx = Math.min( 1, Math.abs( pos.getX( i ) * 2 ) );
		const ny = Math.min( 1, Math.abs( pos.getY( i ) * 2 ) );

		// Real studio softbox scrim profile: broad flat hot core (0..0.55) with smooth cosine edge feather
		const fx = nx <= 0.55 ? 1.0 : Math.cos( ( ( nx - 0.55 ) / 0.45 ) * Math.PI * 0.5 );
		const fy = ny <= 0.55 ? 1.0 : Math.cos( ( ( ny - 0.55 ) / 0.45 ) * Math.PI * 0.5 );
		const falloff = Math.max( 0, fx * fx * fy * fy );

		// Subtle center hotspot (+0% at rim, full 1.0 at center) keeps reflections sculpted
		const r2 = Math.min( 1, ( nx * nx + ny * ny ) * 0.5 );
		const scrim = falloff * ( 0.72 + 0.28 * ( 1.0 - r2 ) );

		colors[ i * 3 ] = scrim;
		colors[ i * 3 + 1 ] = scrim;
		colors[ i * 3 + 2 ] = scrim;

	}

	geometry.setAttribute( 'color', new Float32BufferAttribute( colors, 3 ) );
	return geometry;

}

/**
 * Builds a multi-ring circular light/sun-disk geometry with smooth radial Gaussian scrim
 * falloff in vertex colors (`1.0` at center -> `0.0` at perimeter).
 *
 * @private
 * @param {number} [radialSegments=32] - Angular segments.
 * @param {number} [rings=8] - Concentric rings from center to rim.
 * @return {BufferGeometry} Feathered circular emitter geometry.
 */
function _createFeatheredCircleGeometry( radialSegments = 32, rings = 8 ) {

	const positions = [];
	const normals = [];
	const colors = [];
	const indices = [];

	// Center vertex (index 0)
	positions.push( 0, 0, 0 );
	normals.push( 0, 0, 1 );
	colors.push( 1, 1, 1 );

	for ( let r = 1; r <= rings; r ++ ) {

		const frac = r / rings;
		const radius = 0.5 * frac;
		const cosTerm = Math.cos( frac * Math.PI * 0.5 );
		const scrim = Math.max( 0, cosTerm * cosTerm * Math.exp( - 1.15 * frac * frac ) );

		for ( let s = 0; s < radialSegments; s ++ ) {

			const theta = ( s / radialSegments ) * Math.PI * 2;
			positions.push( Math.cos( theta ) * radius, Math.sin( theta ) * radius, 0 );
			normals.push( 0, 0, 1 );
			colors.push( scrim, scrim, scrim );

		}

	}

	// Inner fan
	for ( let s = 0; s < radialSegments; s ++ ) {

		const next = ( s + 1 ) % radialSegments;
		indices.push( 0, 1 + s, 1 + next );

	}

	// Concentric quads
	for ( let r = 1; r < rings; r ++ ) {

		const ringStart = 1 + ( r - 1 ) * radialSegments;
		const nextRingStart = 1 + r * radialSegments;

		for ( let s = 0; s < radialSegments; s ++ ) {

			const next = ( s + 1 ) % radialSegments;
			const a = ringStart + s;
			const b = ringStart + next;
			const c = nextRingStart + s;
			const d = nextRingStart + next;
			indices.push( a, c, d, a, d, b );

		}

	}

	const geometry = new BufferGeometry();
	geometry.setIndex( indices );
	geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
	geometry.setAttribute( 'normal', new Float32BufferAttribute( normals, 3 ) );
	geometry.setAttribute( 'color', new Float32BufferAttribute( colors, 3 ) );
	return geometry;

}

/**
 * Frozen catalog of six physically calibrated procedural studio HDRI presets
 * for zero-asset Image-Based Lighting (IBL) in both `WebGPURenderer` and `WebGLRenderer`.
 *
 * @constant
 * @type {Object<string, Object>}
 */
const STUDIO_HDRI_PRESETS = _deepFreeze( {

	SOFTBOX_GALLERY: {
		name: 'SOFTBOX_GALLERY',
		description: 'Sculpted cinema softbox rig with feathered warm key softbox, restrained cool fill scrim, dark grounded floor skirt, and rim kicker for 4:1+ studio contrast.',
		dome: {
			zenith: [ 0.24, 0.27, 0.32 ],
			horizon: [ 0.16, 0.18, 0.21 ],
			ground: [ 0.04, 0.04, 0.05 ],
			intensity: 0.44,
			horizonExponent: 1.8
		},
		panels: [
			{
				name: 'overhead_diffuser',
				shape: 'rect',
				position: [ 0, 16, 0 ],
				size: [ 14, 7 ],
				color: [ 1.0, 0.98, 0.95 ],
				intensity: 4.8
			},
			{
				name: 'key_softbox_warm',
				shape: 'rect',
				position: [ - 14, 8, 9 ],
				size: [ 9, 7 ],
				color: [ 1.0, 0.90, 0.76 ],
				intensity: 9.2
			},
			{
				name: 'fill_softbox_cool',
				shape: 'rect',
				position: [ 15, 6, 7 ],
				size: [ 8, 6 ],
				color: [ 0.72, 0.87, 1.0 ],
				intensity: 2.0
			},
			{
				name: 'rim_panel_warm',
				shape: 'rect',
				position: [ 3, 10, - 15 ],
				size: [ 10, 4.0 ],
				color: [ 1.0, 0.88, 0.72 ],
				intensity: 5.2
			},
			{
				name: 'floor_bounce',
				shape: 'rect',
				position: [ 0, - 12, 2 ],
				size: [ 18, 18 ],
				color: [ 0.85, 0.84, 0.82 ],
				intensity: 0.22
			}
		]
	},

	WARM_STUDIO: {
		name: 'WARM_STUDIO',
		description: 'Golden tungsten overhead scrim, restrained warm bounce floor, and feathered specular catchlights for rich portrait depth, wood, brass, and skin SSS.',
		dome: {
			zenith: [ 0.24, 0.17, 0.12 ],
			horizon: [ 0.18, 0.13, 0.09 ],
			ground: [ 0.06, 0.04, 0.03 ],
			intensity: 0.38,
			horizonExponent: 1.7
		},
		panels: [
			{
				name: 'tungsten_cyclorama',
				shape: 'rect',
				position: [ 0, 15, 3 ],
				size: [ 16, 10 ],
				color: [ 1.0, 0.78, 0.50 ],
				intensity: 4.4
			},
			{
				name: 'warm_bounce_floor',
				shape: 'rect',
				position: [ 0, - 10, 4 ],
				size: [ 20, 16 ],
				color: [ 1.0, 0.78, 0.52 ],
				intensity: 0.45
			},
			{
				name: 'catchlight_key_disc',
				shape: 'circle',
				position: [ - 11, 7, 11 ],
				size: [ 5.5, 5.5 ],
				color: [ 1.0, 0.88, 0.70 ],
				intensity: 11.5
			},
			{
				name: 'catchlight_accent_disc',
				shape: 'circle',
				position: [ 10, 5, 12 ],
				size: [ 2.6, 2.6 ],
				color: [ 0.82, 0.90, 1.0 ],
				intensity: 3.8
			},
			{
				name: 'amber_kicker',
				shape: 'rect',
				position: [ 12, 9, - 12 ],
				size: [ 7, 5 ],
				color: [ 1.0, 0.68, 0.38 ],
				intensity: 6.2
			}
		]
	},

	COOL_PRODUCT: {
		name: 'COOL_PRODUCT',
		description: 'High-contrast luxury automotive and product photography feathered light strips with dark studio void for crisp edge reflections on chrome and glass.',
		dome: {
			zenith: [ 0.04, 0.05, 0.07 ],
			horizon: [ 0.03, 0.04, 0.055 ],
			ground: [ 0.015, 0.018, 0.025 ],
			intensity: 0.35,
			horizonExponent: 1.8
		},
		panels: [
			{
				name: 'top_hero_strip',
				shape: 'rect',
				position: [ 0, 15, 0 ],
				size: [ 24, 2.6 ],
				color: [ 0.92, 0.97, 1.0 ],
				intensity: 14.0
			},
			{
				name: 'left_edge_strip',
				shape: 'rect',
				position: [ - 16, 5, 4 ],
				size: [ 2.2, 16 ],
				color: [ 0.82, 0.93, 1.0 ],
				intensity: 11.5
			},
			{
				name: 'right_edge_strip',
				shape: 'rect',
				position: [ 16, 6, - 3 ],
				size: [ 2.2, 16 ],
				color: [ 0.88, 0.95, 1.0 ],
				intensity: 10.5
			},
			{
				name: 'front_horizon_blade',
				shape: 'rect',
				position: [ 0, 2.5, 17 ],
				size: [ 20, 1.6 ],
				color: [ 0.90, 0.96, 1.0 ],
				intensity: 7.5
			},
			{
				name: 'rear_rim_blade',
				shape: 'rect',
				position: [ 0, 9, - 16 ],
				size: [ 22, 1.8 ],
				color: [ 0.78, 0.92, 1.0 ],
				intensity: 9.0
			}
		]
	},

	GOLDEN_HOUR: {
		name: 'GOLDEN_HOUR',
		description: 'Low warm amber sun glow disk, peach horizon band, and deep cerulean zenith dome.',
		dome: {
			zenith: [ 0.07, 0.22, 0.58 ],
			horizon: [ 1.15, 0.52, 0.26 ],
			ground: [ 0.14, 0.10, 0.08 ],
			intensity: 1.0,
			horizonExponent: 3.5
		},
		panels: [
			{
				name: 'sun_glow_disk',
				shape: 'circle',
				position: [ - 19, 3.6, - 11 ],
				size: [ 3.4, 3.4 ],
				color: [ 1.0, 0.62, 0.22 ],
				intensity: 18.0
			},
			{
				name: 'sun_corona_halo',
				shape: 'circle',
				position: [ - 21, 4.2, - 12 ],
				size: [ 11.0, 11.0 ],
				color: [ 1.0, 0.56, 0.24 ],
				intensity: 4.8
			},
			{
				name: 'peach_horizon_glow',
				shape: 'rect',
				position: [ - 14, 1.5, 12 ],
				size: [ 20, 4.5 ],
				color: [ 1.0, 0.66, 0.44 ],
				intensity: 2.6
			},
			{
				name: 'cerulean_sky_fill',
				shape: 'rect',
				position: [ 14, 12, 10 ],
				size: [ 16, 10 ],
				color: [ 0.32, 0.58, 1.0 ],
				intensity: 2.2
			},
			{
				name: 'warm_ground_bounce',
				shape: 'rect',
				position: [ - 6, - 11, - 4 ],
				size: [ 18, 18 ],
				color: [ 0.55, 0.34, 0.20 ],
				intensity: 0.85
			}
		]
	},

	NIGHT_NEON: {
		name: 'NIGHT_NEON',
		description: 'Deep indigo night dome with vivid cyan and magenta neon storefront panels and warm streetlamp bounce for Blade Runner noir.',
		dome: {
			zenith: [ 0.015, 0.022, 0.065 ],
			horizon: [ 0.05, 0.04, 0.12 ],
			ground: [ 0.02, 0.02, 0.035 ],
			intensity: 0.9,
			horizonExponent: 2.2
		},
		panels: [
			{
				name: 'neon_cyan_sign',
				shape: 'rect',
				position: [ - 15, 4.5, 7 ],
				size: [ 4.5, 11 ],
				color: [ 0.06, 0.95, 1.0 ],
				intensity: 11.0
			},
			{
				name: 'neon_magenta_sign',
				shape: 'rect',
				position: [ 15, 5.5, 5 ],
				size: [ 5.0, 10 ],
				color: [ 1.0, 0.08, 0.68 ],
				intensity: 10.5
			},
			{
				name: 'neon_cyan_strip_back',
				shape: 'rect',
				position: [ 7, 11, - 15 ],
				size: [ 12, 2.4 ],
				color: [ 0.08, 0.88, 1.0 ],
				intensity: 7.5
			},
			{
				name: 'neon_magenta_strip_back',
				shape: 'rect',
				position: [ - 9, 9, - 15 ],
				size: [ 8, 2.2 ],
				color: [ 1.0, 0.14, 0.58 ],
				intensity: 7.0
			},
			{
				name: 'warm_streetlamp_bounce',
				shape: 'circle',
				position: [ - 4, 12, 12 ],
				size: [ 4.0, 4.0 ],
				color: [ 1.0, 0.58, 0.18 ],
				intensity: 6.5
			},
			{
				name: 'wet_asphalt_bounce',
				shape: 'rect',
				position: [ 0, - 11, 3 ],
				size: [ 18, 16 ],
				color: [ 0.72, 0.42, 0.24 ],
				intensity: 1.1
			}
		]
	},

	OVERCAST_DAY: {
		name: 'OVERCAST_DAY',
		description: 'Soft balanced architectural skylight dome with gentle ground bounce and zero harsh highlights.',
		dome: {
			zenith: [ 0.78, 0.83, 0.90 ],
			horizon: [ 0.68, 0.72, 0.77 ],
			ground: [ 0.24, 0.25, 0.26 ],
			intensity: 1.05,
			horizonExponent: 1.4
		},
		panels: [
			{
				name: 'overcast_zenith_canopy',
				shape: 'circle',
				position: [ 0, 17, 0 ],
				size: [ 24, 24 ],
				color: [ 0.92, 0.96, 1.0 ],
				intensity: 2.1
			},
			{
				name: 'overcast_north_window',
				shape: 'rect',
				position: [ - 16, 8, 6 ],
				size: [ 18, 10 ],
				color: [ 0.90, 0.94, 0.98 ],
				intensity: 1.65
			},
			{
				name: 'overcast_south_fill',
				shape: 'rect',
				position: [ 16, 7, - 6 ],
				size: [ 18, 10 ],
				color: [ 0.96, 0.95, 0.93 ],
				intensity: 1.5
			},
			{
				name: 'gentle_ground_bounce',
				shape: 'rect',
				position: [ 0, - 13, 0 ],
				size: [ 24, 24 ],
				color: [ 0.62, 0.60, 0.57 ],
				intensity: 0.65
			}
		]
	}

} );

const PRESET_NAMES = Object.freeze( Object.keys( STUDIO_HDRI_PRESETS ) );

/**
 * Resolves and validates a preset name against `STUDIO_HDRI_PRESETS`.
 *
 * @private
 * @param {string} presetName - Requested preset identifier.
 * @return {Object} Frozen preset definition.
 */
function _resolvePreset( presetName ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( `StudioHDRIEnvironment: Unknown preset "${ presetName }". Available presets: ${ PRESET_NAMES.join( ', ' ) }.` );

	}

	const key = presetName.trim().toUpperCase();
	const preset = STUDIO_HDRI_PRESETS[ key ];

	if ( ! preset ) {

		throw new Error( `StudioHDRIEnvironment: Unknown preset "${ presetName }". Available presets: ${ PRESET_NAMES.join( ', ' ) }.` );

	}

	return preset;

}

/**
 * Zero-asset procedural studio HDRI environment scene for `PMREMGenerator`.
 *
 * Builds an unclamped linear-HDR enclosure dome and calibrated emissive light panels
 * using `MeshBasicMaterial` with linear RGB radiance values `> 1.0`, compatible with
 * both `WebGPURenderer` and `WebGLRenderer` without external `.hdr` downloads.
 *
 * ```js
 * const envScene = new StudioHDRIEnvironment( 'SOFTBOX_GALLERY', { exposure: 1.1 } );
 * const envRT = envScene.generatePMREM( renderer );
 * scene.environment = envRT.texture;
 * ```
 *
 * @augments Scene
 * @three_import import { StudioHDRIEnvironment } from 'three/addons/environments/StudioHDRIEnvironment.js';
 */
class StudioHDRIEnvironment extends Scene {

	/**
	 * Constructs a new procedural studio HDRI environment scene.
	 *
	 * @param {string} [presetName='SOFTBOX_GALLERY'] - One of `STUDIO_HDRI_PRESETS`.
	 * @param {Object} [options={}] - Environment configuration options.
	 * @param {number} [options.exposure=1.0] - Linear HDR radiance multiplier applied to dome and panels.
	 * @param {number} [options.rotationY=0] - Y-axis rotation of the studio rig in radians.
	 * @param {number} [options.saturation=1.0] - Chromatic saturation multiplier (`1.0` = calibrated, `0.0` = neutral grayscale).
	 */
	constructor( presetName = 'SOFTBOX_GALLERY', options = {} ) {

		super();

		/**
		 * Type guard flag for `StudioHDRIEnvironment`.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isStudioHDRIEnvironment = true;

		this.name = 'StudioHDRIEnvironment';

		/**
		 * Active canonical preset key from `STUDIO_HDRI_PRESETS`.
		 *
		 * @type {string}
		 */
		this.presetName = 'SOFTBOX_GALLERY';

		/**
		 * Linear HDR exposure multiplier.
		 *
		 * @type {number}
		 * @default 1.0
		 */
		this.exposure = options.exposure !== undefined ? options.exposure : 1.0;

		/**
		 * Y-axis rotation of the environment scene in radians.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.rotationY = options.rotationY !== undefined ? options.rotationY : 0;

		/**
		 * Linear chromatic saturation multiplier.
		 *
		 * @type {number}
		 * @default 1.0
		 */
		this.saturation = options.saturation !== undefined ? options.saturation : 1.0;

		this._rectGeometry = null;
		this._circleGeometry = null;

		this.setPreset( presetName, options );

	}

	/**
	 * Rebuilds the environment dome and HDR emissive light panels for the given preset.
	 *
	 * @param {string} presetName - One of `STUDIO_HDRI_PRESETS`.
	 * @param {Object} [options] - Optional overrides for `{ exposure, rotationY, saturation }`.
	 * @return {StudioHDRIEnvironment} A reference to this environment scene.
	 */
	setPreset( presetName, options = {} ) {

		const preset = _resolvePreset( presetName );

		if ( options.exposure !== undefined ) this.exposure = options.exposure;
		if ( options.rotationY !== undefined ) this.rotationY = options.rotationY;
		if ( options.saturation !== undefined ) this.saturation = options.saturation;

		this._clearEnvironment();

		this.presetName = preset.name;
		this.rotation.y = this.rotationY;

		// Enclosure dome with linear HDR vertex-color gradient
		const domeGeometry = _createDomeGeometry( preset.dome, this.exposure, this.saturation );
		const domeMaterial = new MeshBasicMaterial( {
			color: 0xffffff,
			vertexColors: true,
			side: BackSide,
			toneMapped: false
		} );

		const domeMesh = new Mesh( domeGeometry, domeMaterial );
		domeMesh.name = 'studio_dome';
		domeMesh.userData.role = 'dome';
		this.add( domeMesh );

		// Shared unit feathered softbox scrim geometries for realistic reflections (no harsh quad borders)
		const rectGeometry = _createFeatheredRectGeometry( 12, 12 );
		this._rectGeometry = rectGeometry;

		const circleGeometry = _createFeatheredCircleGeometry( 32, 8 );
		this._circleGeometry = circleGeometry;

		for ( let i = 0; i < preset.panels.length; i ++ ) {

			const panel = preset.panels[ i ];
			const linearHDRColor = _computeLinearHDRColor(
				panel.color,
				panel.intensity,
				this.exposure,
				this.saturation,
				new Color()
			);

			const material = new MeshBasicMaterial( {
				color: linearHDRColor,
				vertexColors: true,
				side: DoubleSide,
				toneMapped: false
			} );

			const geometry = panel.shape === 'circle' ? circleGeometry : rectGeometry;
			const mesh = new Mesh( geometry, material );
			mesh.name = panel.name;

			const px = panel.position[ 0 ];
			const py = panel.position[ 1 ];
			const pz = panel.position[ 2 ];

			mesh.position.set( px, py, pz );
			mesh.scale.set( panel.size[ 0 ], panel.size[ 1 ], 1 );

			if ( Math.abs( px ) < 1e-4 && Math.abs( pz ) < 1e-4 ) {

				mesh.up.set( 0, 0, py >= 0 ? 1 : - 1 );

			}

			mesh.lookAt( 0, 0, 0 );

			if ( panel.roll ) {

				mesh.rotateZ( panel.roll );

			}

			mesh.userData = {
				role: 'panel',
				shape: panel.shape || 'rect',
				intensity: panel.intensity
			};

			this.add( mesh );

		}

		return this;

	}

	/**
	 * Generates a prefiltered mipmapped radiance environment map (PMREM) from this studio scene.
	 *
	 * Creates a `PMREMGenerator` for the provided renderer (`WebGPURenderer` or `WebGLRenderer`),
	 * invokes `fromScene( this, sigma )`, disposes the generator, and returns the resulting
	 * `RenderTarget` (whose `.texture` can be assigned to `scene.environment`).
	 *
	 * @param {(WebGLRenderer|Renderer)} renderer - Active Three.js WebGPU or WebGL renderer.
	 * @param {number} [sigma=0.04] - Pre-blur radius in radians passed to `PMREMGenerator.fromScene`.
	 * @param {Object} [options={}] - Optional generator overrides.
	 * @param {Function} [options.PMREMGenerator] - Optional custom `PMREMGenerator` constructor override.
	 * @return {RenderTarget} The generated PMREM render target (caller owns `.dispose()`).
	 */
	generatePMREM( renderer, sigma = 0.04, options = {} ) {

		if ( ! renderer ) {

			throw new TypeError( 'StudioHDRIEnvironment.generatePMREM(): A valid renderer is required.' );

		}

		const GeneratorClass = options.PMREMGenerator || renderer.PMREMGenerator || PMREMGenerator;
		const pmremGenerator = new GeneratorClass( renderer );

		try {

			return pmremGenerator.fromScene( this, sigma );

		} finally {

			pmremGenerator.dispose();

		}

	}

	/**
	 * Removes and disposes all child meshes, geometries, and materials created by this environment.
	 *
	 * @private
	 */
	_clearEnvironment() {

		const resources = new Set();

		this.traverse( ( object ) => {

			if ( object.isMesh ) {

				if ( object.geometry ) resources.add( object.geometry );
				if ( object.material ) resources.add( object.material );

			}

		} );

		if ( this._rectGeometry ) resources.add( this._rectGeometry );
		if ( this._circleGeometry ) resources.add( this._circleGeometry );

		this.clear();

		for ( const resource of resources ) {

			resource.dispose();

		}

		this._rectGeometry = null;
		this._circleGeometry = null;

	}

	/**
	 * Frees all internal geometries and materials owned by this environment scene.
	 */
	dispose() {

		this._clearEnvironment();
		super.dispose();

	}

}

/**
 * Convenience helper that builds a `StudioHDRIEnvironment`, bakes its PMREM environment
 * texture via `PMREMGenerator`, and returns a handle with a single `dispose()` cleanup method.
 *
 * @param {(WebGLRenderer|Renderer)} renderer - Active Three.js WebGPU or WebGL renderer.
 * @param {string} [presetName='SOFTBOX_GALLERY'] - One of `STUDIO_HDRI_PRESETS`.
 * @param {Object} [options={}] - Combined environment and PMREM options.
 * @param {number} [options.exposure=1.0] - Linear HDR radiance multiplier.
 * @param {number} [options.rotationY=0] - Y-axis rotation in radians.
 * @param {number} [options.saturation=1.0] - Chromatic saturation multiplier.
 * @param {number} [options.sigma=0.04] - Pre-blur radius in radians passed to `PMREMGenerator.fromScene`.
 * @param {Function} [options.PMREMGenerator] - Optional custom `PMREMGenerator` constructor override.
 * @return {{ renderTarget: RenderTarget, texture: Texture, environmentScene: StudioHDRIEnvironment, dispose: Function }} Baked IBL handle.
 */
function createStudioEnvironmentTexture( renderer, presetName = 'SOFTBOX_GALLERY', options = {} ) {

	const {
		sigma = 0.04,
		PMREMGenerator: CustomPMREMGenerator,
		...envOptions
	} = options;

	const environmentScene = new StudioHDRIEnvironment( presetName, envOptions );
	const renderTarget = environmentScene.generatePMREM(
		renderer,
		sigma,
		CustomPMREMGenerator ? { PMREMGenerator: CustomPMREMGenerator } : {}
	);

	let disposed = false;

	const dispose = () => {

		if ( disposed ) return;
		disposed = true;

		if ( renderTarget && typeof renderTarget.dispose === 'function' ) {

			renderTarget.dispose();

		}

		environmentScene.dispose();

	};

	return {
		renderTarget,
		texture: renderTarget.texture,
		environmentScene,
		dispose
	};

}

export default StudioHDRIEnvironment;
export {
	STUDIO_HDRI_PRESETS,
	StudioHDRIEnvironment,
	createStudioEnvironmentTexture
};
