/**
 * Modern 2026 Cinema & Studio Lookdev Lighting Rig (UE5 Lumen / Blender Cycles / Octane grade).
 *
 * Replaces flat 2010s uniform directional + bright ambient lighting with physical studio light
 * shaping:
 * - Physical Planckian Kelvin color temperatures (`kelvinToColor`: `1500K..12000K`)
 * - Large close-proximity `AreaLightShadowRig` softboxes that produce true graduated penumbra
 *   shadows via low-discrepancy R2 sub-sample jittering in `OfflineAccumulatorWebGPU` AND emit
 *   physical softbox area lights natively in `WebGPUPathTracer`
 * - Opposite-side camera-invisible `LightBlocker` Negative-Fill flags that carve rich 6:1–12:1
 *   shadow contrast instead of milky grey ambient wash
 * - Optional sculpted Hollywood `GoboLightProjector` cookies (window mullions / Venetian blinds)
 * - Calibrated `scene.environmentIntensity` ceilings so 360° HDRIs provide realistic reflections
 *   without flooding shadows flat.
 *
 * Pure core `'three'` imports only — 100% WebGL2, WebGPU, PathTracer, and headless Node compatible.
 *
 * @module ModernLightingRig
 */

import {
	Color,
	Group,
	MathUtils,
	RectAreaLight,
	SpotLight,
	Vector3
} from 'three';

import { AreaLightShadowRig } from './AreaLightShadowRig.js';
import { LightBlocker } from './LightBlocker.js';
import { GoboLightProjector } from './GoboLightProjector.js';

const _offset = /*@__PURE__*/ new Vector3();

/**
 * Recursively freezes a plain configuration object or array.
 *
 * @private
 * @param {any} value - Input value.
 * @return {any} Deeply frozen value.
 */
function _deepFreeze( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		for ( let i = 0; i < value.length; i ++ ) _deepFreeze( value[ i ] );

	} else {

		const keys = Object.keys( value );
		for ( let i = 0; i < keys.length; i ++ ) _deepFreeze( value[ keys[ i ] ] );

	}

	return Object.freeze( value );

}

/**
 * Converts a physical blackbody color temperature in Kelvin (`1500K..12000K`) into a linear-ready
 * Three.js `Color` using the Tanner Helland Planckian locus approximation.
 *
 * Reference Kelvin anchors:
 * - `1900K`: Candle / molten forge embers
 * - `2700K`: Warm tungsten practical bulb
 * - `3800K`: Golden hour late sun
 * - `5500K`: Neutral studio daylight softbox
 * - `6800K`: Overcast north-facing skylight
 * - `9000K`: Deep twilight / cobalt moonlight rim
 *
 * @param {number} [kelvin=5500] - Color temperature in Kelvin (`1500..15000`).
 * @param {Color} [target] - Optional output `Color` instance.
 * @return {Color} Calibrated RGB `Color`.
 */
function kelvinToColor( kelvin = 5500, target = new Color() ) {

	const k = Math.max( 1500, Math.min( 15000, Number.isFinite( kelvin ) ? kelvin : 5500 ) );
	const temp = k / 100.0;

	let r;
	let g;
	let b;

	if ( temp <= 66.0 ) {

		r = 255.0;
		g = 99.4708025861 * Math.log( Math.max( temp, 1.0 ) ) - 161.1195681661;

		if ( temp <= 19.0 ) {

			b = 0.0;

		} else {

			b = 138.5177312231 * Math.log( temp - 10.0 ) - 305.0447927307;

		}

	} else {

		r = 329.698727446 * Math.pow( temp - 60.0, - 0.1332047592 );
		g = 288.1221695283 * Math.pow( temp - 60.0, - 0.0755148492 );
		b = 255.0;

	}

	const sr = Math.max( 0.0, Math.min( 1.0, r / 255.0 ) );
	const sg = Math.max( 0.0, Math.min( 1.0, g / 255.0 ) );
	const sb = Math.max( 0.0, Math.min( 1.0, b / 255.0 ) );

	return target.setRGB( sr, sg, sb ).convertSRGBToLinear();

}

/**
 * Computes a spherical world-space offset from azimuth/elevation angles (degrees).
 *
 * @private
 * @param {number} azimuthDeg - Azimuth around `+Y` (`0` = `+Z`, `+90` = `+X`).
 * @param {number} elevationDeg - Elevation above XZ plane.
 * @param {number} distance - Distance from target.
 * @param {Vector3} out - Output vector.
 * @return {Vector3} Output vector.
 */
function _sphericalOffset( azimuthDeg, elevationDeg, distance, out ) {

	const az = azimuthDeg * MathUtils.DEG2RAD;
	const el = elevationDeg * MathUtils.DEG2RAD;
	const cosEl = Math.cos( el );
	return out.set(
		distance * cosEl * Math.sin( az ),
		distance * Math.sin( el ),
		distance * cosEl * Math.cos( az )
	);

}

/**
 * Deeply frozen catalog of 5 modern 2026 studio & cinema lighting presets modeled after
 * Blender Cycles, Cinema 4D Octane, and Unreal Engine 5 Lumen architectural/product workflows.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
const MODERN_LIGHTING_PRESETS = _deepFreeze( {
	ARCHITECTURAL_DAYLIGHT: {
		name: 'ARCHITECTURAL_DAYLIGHT',
		label: 'Architectural Daylight Window',
		description: 'Large close side-window softbox with cool zenith fill, opposite negative-fill flag, and 6.5:1 sculpted shadow ratio.',
		contrastRatio: 6.5,
		recommendedEnvIntensity: 0.36,
		key: {
			azimuth: 54,
			elevation: 36,
			distanceFactor: 2.35,
			widthFactor: 1.65,
			heightFactor: 1.35,
			kelvin: 5200,
			intensity: 5.4,
			shadowIntensityScale: 6.8,
			shadowAngle: Math.PI / 2.8,
			shadowPenumbra: 0.72
		},
		fill: {
			azimuth: - 58,
			elevation: 28,
			distanceFactor: 3.1,
			widthFactor: 1.8,
			heightFactor: 1.2,
			kelvin: 7600,
			intensity: 0.82
		},
		rim: {
			azimuth: - 138,
			elevation: 34,
			distanceFactor: 2.6,
			widthFactor: 0.55,
			heightFactor: 1.6,
			kelvin: 8200,
			intensity: 3.4,
			spotIntensity: 5.5
		},
		negativeFill: {
			enabled: true,
			azimuth: - 82,
			elevation: 16,
			distanceFactor: 1.65,
			widthFactor: 2.2,
			heightFactor: 2.0
		},
		gobo: null
	},
	GALLERY_EDITORIAL: {
		name: 'GALLERY_EDITORIAL',
		label: 'Gallery Editorial Softbox',
		description: 'Overhead silk diffuser with warm directional side key, crisp cool rim strip, and twin negative-fill flags.',
		contrastRatio: 7.5,
		recommendedEnvIntensity: 0.28,
		key: {
			azimuth: 46,
			elevation: 48,
			distanceFactor: 2.25,
			widthFactor: 1.85,
			heightFactor: 1.10,
			kelvin: 4800,
			intensity: 5.8,
			shadowIntensityScale: 7.4,
			shadowAngle: Math.PI / 2.7,
			shadowPenumbra: 0.68
		},
		fill: {
			azimuth: - 44,
			elevation: 54,
			distanceFactor: 2.9,
			widthFactor: 1.6,
			heightFactor: 1.0,
			kelvin: 6800,
			intensity: 0.75
		},
		rim: {
			azimuth: - 148,
			elevation: 36,
			distanceFactor: 2.4,
			widthFactor: 0.45,
			heightFactor: 1.7,
			kelvin: 7800,
			intensity: 4.2,
			spotIntensity: 6.2
		},
		negativeFill: {
			enabled: true,
			azimuth: - 76,
			elevation: 14,
			distanceFactor: 1.55,
			widthFactor: 2.4,
			heightFactor: 2.1
		},
		gobo: null
	},
	DRAMATIC_FORGE: {
		name: 'DRAMATIC_FORGE',
		label: 'Dramatic Forge Chiaroscuro',
		description: 'Deep cobalt architectural moonlight key balanced against warm 2200K molten bounce with dark velvety shadow anchor.',
		contrastRatio: 10.0,
		recommendedEnvIntensity: 0.22,
		key: {
			azimuth: - 56,
			elevation: 44,
			distanceFactor: 2.6,
			widthFactor: 1.4,
			heightFactor: 1.6,
			kelvin: 8600,
			intensity: 4.4,
			shadowIntensityScale: 8.2,
			shadowAngle: Math.PI / 2.9,
			shadowPenumbra: 0.65
		},
		fill: {
			azimuth: 22,
			elevation: 14,
			distanceFactor: 2.2,
			widthFactor: 1.1,
			heightFactor: 0.9,
			kelvin: 2300,
			intensity: 1.35
		},
		rim: {
			azimuth: 142,
			elevation: 38,
			distanceFactor: 2.5,
			widthFactor: 0.50,
			heightFactor: 1.5,
			kelvin: 7800,
			intensity: 3.6,
			spotIntensity: 5.8
		},
		negativeFill: {
			enabled: true,
			azimuth: 86,
			elevation: 18,
			distanceFactor: 1.75,
			widthFactor: 2.4,
			heightFactor: 2.2
		},
		gobo: null
	},
	PRODUCT_MACRO_OCTANE: {
		name: 'PRODUCT_MACRO_OCTANE',
		label: 'Product Macro Octane Strips',
		description: 'Feathered overhead softbox with crisp architectural vertical strip catchlights and velvet negative-fill flank flags.',
		contrastRatio: 8.0,
		recommendedEnvIntensity: 0.30,
		key: {
			azimuth: 38,
			elevation: 54,
			distanceFactor: 2.1,
			widthFactor: 1.9,
			heightFactor: 1.2,
			kelvin: 5600,
			intensity: 5.5,
			shadowIntensityScale: 7.0,
			shadowAngle: Math.PI / 2.6,
			shadowPenumbra: 0.78
		},
		fill: {
			azimuth: - 72,
			elevation: 22,
			distanceFactor: 2.4,
			widthFactor: 0.42,
			heightFactor: 1.85,
			kelvin: 6800,
			intensity: 2.2
		},
		rim: {
			azimuth: 132,
			elevation: 28,
			distanceFactor: 2.3,
			widthFactor: 0.38,
			heightFactor: 1.85,
			kelvin: 4400,
			intensity: 4.5,
			spotIntensity: 4.8
		},
		negativeFill: {
			enabled: true,
			azimuth: - 108,
			elevation: 14,
			distanceFactor: 1.5,
			widthFactor: 2.0,
			heightFactor: 1.9
		},
		gobo: null
	},
	CINEMA_NOIR_GOBO: {
		name: 'CINEMA_NOIR_GOBO',
		label: 'Cinema Noir Window Gobo',
		description: 'Projected architectural window mullions gobo key with crisp rim separation and deep 12:1 dramatic contrast.',
		contrastRatio: 12.0,
		recommendedEnvIntensity: 0.16,
		key: {
			azimuth: 58,
			elevation: 34,
			distanceFactor: 2.8,
			widthFactor: 1.25,
			heightFactor: 1.45,
			kelvin: 4200,
			intensity: 5.2,
			shadowIntensityScale: 10.5,
			shadowAngle: Math.PI / 3.2,
			shadowPenumbra: 0.45
		},
		fill: {
			azimuth: - 54,
			elevation: 24,
			distanceFactor: 3.4,
			widthFactor: 1.5,
			heightFactor: 1.2,
			kelvin: 8400,
			intensity: 0.42
		},
		rim: {
			azimuth: - 152,
			elevation: 32,
			distanceFactor: 2.5,
			widthFactor: 0.42,
			heightFactor: 1.6,
			kelvin: 8800,
			intensity: 4.6,
			spotIntensity: 7.0
		},
		negativeFill: {
			enabled: true,
			azimuth: - 80,
			elevation: 16,
			distanceFactor: 1.55,
			widthFactor: 2.4,
			heightFactor: 2.2
		},
		gobo: {
			preset: 'WINDOW_MULLIONS',
			intensity: 26.0,
			kelvin: 4100,
			azimuth: 62,
			elevation: 30,
			distanceFactor: 3.0
		}
	}
} );

/**
 * Resolves a modern lighting preset key case-insensitively.
 *
 * @private
 * @param {string} presetName - Preset name.
 * @return {Object} Frozen preset definition.
 */
function _resolvePreset( presetName = 'ARCHITECTURAL_DAYLIGHT' ) {

	const key = typeof presetName === 'string' ? presetName.trim().toUpperCase() : '';
	const preset = MODERN_LIGHTING_PRESETS[ key ];

	if ( ! preset ) {

		throw new Error( `ModernLightingRig: Unknown preset "${ presetName }". Available presets: ${ Object.keys( MODERN_LIGHTING_PRESETS ).join( ', ' ) }.` );

	}

	return preset;

}

/**
 * Modern 2026 Cinema & Studio Lookdev Lighting Rig combining physical softbox area shadows,
 * Kelvin-calibrated strip rims, camera-invisible negative-fill flags, and optional gobo projection.
 *
 * @augments Group
 */
class ModernLightingRig extends Group {

	/**
	 * Constructs a new `ModernLightingRig`.
	 *
	 * @param {Object} [options={}] - Rig configuration.
	 * @param {string} [options.preset='ARCHITECTURAL_DAYLIGHT'] - Preset from {@link MODERN_LIGHTING_PRESETS}.
	 * @param {(Vector3|Array<number>)} [options.target] - World-space subject aim center.
	 * @param {number} [options.subjectRadius=1.6] - Subject radius in meters (scales distances, softbox areas, and shadow frustums).
	 * @param {number} [options.shadowMapSize=2048] - Key softbox shadow map resolution.
	 * @param {number} [options.contrastRatio] - Optional contrast ratio override (`2..20`).
	 * @param {boolean} [options.enableNegativeFill=true] - Include camera-invisible black negative-fill flags.
	 * @param {boolean} [options.enableRimSpot=true] - Include subtle specular rim kicker spotlight for WebGL2/WebGPU rasterizers.
	 * @param {?string} [options.goboPreset] - Optional override preset from `GOBO_PRESETS` (or `null` to disable).
	 */
	constructor( options = {} ) {

		super();

		/**
		 * Type-guard flag recognized by `CinemaPipeline` and `ScreenSpaceContactShadowsNode`.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isModernLightingRig = true;
		this.type = 'ModernLightingRig';
		this.name = options.name || 'ModernLightingRig';

		this.target = new Vector3();

		if ( options.target ) {

			if ( options.target.isVector3 ) this.target.copy( options.target );
			else if ( Array.isArray( options.target ) ) this.target.set( options.target[ 0 ] || 0, options.target[ 1 ] || 0, options.target[ 2 ] || 0 );

		}

		this.subjectRadius = Math.max( 0.25, Number.isFinite( options.subjectRadius ) ? options.subjectRadius : 1.6 );
		this.shadowMapSize = Math.max( 512, Math.floor( options.shadowMapSize || 2048 ) );
		this.enableNegativeFill = options.enableNegativeFill !== false;
		this.enableRimSpot = options.enableRimSpot !== false;
		this._contrastOverride = Number.isFinite( options.contrastRatio ) ? Math.max( 1.5, options.contrastRatio ) : null;
		this._goboOverride = options.goboPreset !== undefined ? options.goboPreset : undefined;

		// Primary physical softbox area light + jitterable shadow spotlight
		this.keyRig = new AreaLightShadowRig( {
			color: 0xffffff,
			intensity: 5.0,
			width: this.subjectRadius * 1.6,
			height: this.subjectRadius * 1.3,
			targetDistance: this.subjectRadius * 2.4,
			shadowIntensityScale: 7.0,
			shadowMapSize: this.shadowMapSize,
			shadowBias: - 0.00035,
			shadowNormalBias: 0.025
		} );
		this.keyRig.name = 'ModernKeySoftboxRig';
		this.add( this.keyRig );

		// Convenience alias for CinemaPipeline / ScreenSpaceContactShadowsNode
		this.keyLight = this.keyRig.shadowLight;

		// Secondary soft fill / skylight area panel
		this.fillLight = new RectAreaLight( 0xcce0ff, 0.8, this.subjectRadius * 1.6, this.subjectRadius * 1.1 );
		this.fillLight.name = 'ModernFillSoftbox';
		this.add( this.fillLight );

		// Sculpted vertical strip rim light (native RectAreaLight + optional grazing SpotLight kicker)
		this.rimStrip = new RectAreaLight( 0xd8ecff, 3.5, this.subjectRadius * 0.45, this.subjectRadius * 1.6 );
		this.rimStrip.name = 'ModernRimStrip';
		this.add( this.rimStrip );

		this.rimSpot = new SpotLight( 0xd8ecff, 5.0, this.subjectRadius * 8.0, Math.PI / 3.4, 0.72, 1.4 );
		this.rimSpot.name = 'ModernRimKickerSpot';
		this.rimSpot.castShadow = false;
		this.rimSpot.visible = this.enableRimSpot;
		this.add( this.rimSpot, this.rimSpot.target );

		// Camera-invisible Negative Fill flag (casts shadows / absorbs indirect bounce in PathTracer & shadow maps!)
		this.negativeFillFlag = new LightBlocker( {
			mode: 'flag',
			width: this.subjectRadius * 2.2,
			height: this.subjectRadius * 2.0
		} );
		this.negativeFillFlag.name = 'ModernNegativeFillFlag';
		this.negativeFillFlag.visible = this.enableNegativeFill;
		this.add( this.negativeFillFlag );

		// Optional Gobo light projector (activated by CINEMA_NOIR_GOBO or explicit options.goboPreset)
		this.goboProjector = null;

		this.preset = 'ARCHITECTURAL_DAYLIGHT';
		this.recommendedEnvIntensity = 0.32;
		this.contrastRatio = 6.5;

		this.setPreset( options.preset || 'ARCHITECTURAL_DAYLIGHT' );

	}

	/**
	 * Applies a named preset from {@link MODERN_LIGHTING_PRESETS}, updating Kelvin colors,
	 * softbox physical dimensions, positions, negative-fill placement, and contrast ratio.
	 *
	 * @param {string} presetName - Preset key.
	 * @return {ModernLightingRig} This rig instance.
	 */
	setPreset( presetName ) {

		const p = _resolvePreset( presetName );
		this.preset = p.name;
		this.contrastRatio = this._contrastOverride !== null ? this._contrastOverride : p.contrastRatio;
		this.recommendedEnvIntensity = p.recommendedEnvIntensity;

		const r = this.subjectRadius;
		const fillRatioScale = p.contrastRatio / Math.max( this.contrastRatio, 1.5 );

		// 1. Key Softbox AreaLightShadowRig
		const keyDist = r * p.key.distanceFactor;
		_sphericalOffset( p.key.azimuth, p.key.elevation, keyDist, _offset );
		this.keyRig.position.copy( this.target ).add( _offset );
		this.keyRig.width = r * p.key.widthFactor;
		this.keyRig.height = r * p.key.heightFactor;
		this.keyRig.targetDistance = keyDist;
		this.keyRig.shadowIntensityScale = p.key.shadowIntensityScale;
		kelvinToColor( p.key.kelvin, this.keyRig.areaLight.color );
		this.keyRig.areaLight.intensity = p.key.intensity;
		this.keyRig.shadowLight.angle = p.key.shadowAngle;
		this.keyRig.shadowLight.penumbra = p.key.shadowPenumbra;
		this.keyRig.shadowLight.distance = keyDist * 4.5;
		this.keyRig.shadowLight.decay = 1.35;
		this.keyRig.lookAt( this.target );
		this.keyRig.sync();

		// 2. Soft Fill Area Panel (scaled inversely by contrastRatio so shadows stay velvety!)
		const fillDist = r * p.fill.distanceFactor;
		_sphericalOffset( p.fill.azimuth, p.fill.elevation, fillDist, _offset );
		this.fillLight.position.copy( this.target ).add( _offset );
		this.fillLight.width = r * p.fill.widthFactor;
		this.fillLight.height = r * p.fill.heightFactor;
		kelvinToColor( p.fill.kelvin, this.fillLight.color );
		this.fillLight.intensity = p.fill.intensity * fillRatioScale;
		this.fillLight.lookAt( this.target );

		// 3. Sculpted Rim Strip + Optional Kicker Spot
		const rimDist = r * p.rim.distanceFactor;
		_sphericalOffset( p.rim.azimuth, p.rim.elevation, rimDist, _offset );
		this.rimStrip.position.copy( this.target ).add( _offset );
		this.rimStrip.width = r * p.rim.widthFactor;
		this.rimStrip.height = r * p.rim.heightFactor;
		kelvinToColor( p.rim.kelvin, this.rimStrip.color );
		this.rimStrip.intensity = p.rim.intensity;
		this.rimStrip.lookAt( this.target );

		this.rimSpot.position.copy( this.rimStrip.position );
		this.rimSpot.target.position.copy( this.target );
		this.rimSpot.target.updateMatrixWorld( true );
		kelvinToColor( p.rim.kelvin, this.rimSpot.color );
		this.rimSpot.intensity = p.rim.spotIntensity;
		this.rimSpot.distance = rimDist * 4.0;
		this.rimSpot.visible = this.enableRimSpot;

		// 4. Camera-Invisible Negative Fill Flag opposite the key light
		const nf = p.negativeFill;
		this.negativeFillFlag.visible = Boolean( this.enableNegativeFill && nf && nf.enabled );

		if ( nf ) {

			const nfDist = r * nf.distanceFactor;
			_sphericalOffset( nf.azimuth, nf.elevation, nfDist, _offset );
			this.negativeFillFlag.position.copy( this.target ).add( _offset );
			this.negativeFillFlag.scale.set(
				( r * nf.widthFactor ) / Math.max( this.negativeFillFlag.width, 1e-4 ),
				( r * nf.heightFactor ) / Math.max( this.negativeFillFlag.height, 1e-4 ),
				1.0
			);
			this.negativeFillFlag.lookAt( this.target );

		}

		// 5. Optional Hollywood Gobo Light Projector
		const activeGoboPreset = this._goboOverride !== undefined
			? this._goboOverride
			: ( p.gobo ? p.gobo.preset : null );

		if ( this.goboProjector ) {

			this.remove( this.goboProjector );
			this.goboProjector.dispose();
			this.goboProjector = null;

		}

		if ( activeGoboPreset ) {

			const gCfg = p.gobo || {
				intensity: 22.0,
				kelvin: p.key.kelvin,
				azimuth: p.key.azimuth + 6,
				elevation: p.key.elevation - 4,
				distanceFactor: p.key.distanceFactor * 1.15
			};
			const gColor = kelvinToColor( gCfg.kelvin );
			const gDist = r * gCfg.distanceFactor;
			this.goboProjector = new GoboLightProjector( {
				preset: activeGoboPreset,
				color: gColor.getHex(),
				intensity: gCfg.intensity,
				distance: gDist * 4.5,
				angle: Math.PI / 3.4,
				penumbra: 0.42,
				decay: 1.4,
				castShadow: true,
				shadowMapSize: Math.min( 1024, this.shadowMapSize )
			} );
			_sphericalOffset( gCfg.azimuth, gCfg.elevation, gDist, _offset );
			this.goboProjector.position.copy( this.target ).add( _offset );
			this.goboProjector.aimAt( this.target );
			this.add( this.goboProjector );

		}

		this.updateMatrixWorld( true );
		return this;

	}

	/**
	 * Attaches this lighting rig to `scene` and calibrates `scene.environmentIntensity` so 360°
	 * HDRIs provide realistic reflections without washing out sculpted shadow contrast.
	 *
	 * @param {Object} scene - Target Three.js `Scene`.
	 * @param {Object} [options={}] - Application options (`envIntensityScale = 1.0`, `overrideEnvIntensity`).
	 * @return {ModernLightingRig} This rig instance.
	 */
	applyToScene( scene, options = {} ) {

		if ( ! scene ) return this;

		if ( this.parent !== scene && typeof scene.add === 'function' ) {

			scene.add( this );

		}

		const envScale = Number.isFinite( options.envIntensityScale ) ? Math.max( 0.0, options.envIntensityScale ) : 1.0;

		if ( options.overrideEnvIntensity !== false ) {

			scene.environmentIntensity = this.recommendedEnvIntensity * envScale;

		}

		return this;

	}

	/**
	 * Jitters the key softbox's shadow-casting spotlight across its physical emitting rectangle
	 * using deterministic low-discrepancy R2 sampling so `OfflineAccumulatorWebGPU` renders true
	 * distance-softening area-light penumbra shadows.
	 *
	 * @param {number} sampleIndex - Zero-based sub-sample index.
	 * @param {number} [totalSamples=16] - Total offline sub-samples (informational).
	 * @return {Vector3} Local offset applied to the shadow spotlight.
	 */
	applySubSampleJitter( sampleIndex, totalSamples = 16 ) {

		const s = Math.max( 0, Math.floor( sampleIndex ) );
		if ( totalSamples <= 1 ) {

			return this.resetSubSample();

		}

		// Golden-ratio R2 low-discrepancy sequence across [0.06, 0.94]^2 emitter surface
		const u = 0.06 + 0.88 * ( ( ( s + 1 ) * 0.7548776662 ) % 1 );
		const v = 0.06 + 0.88 * ( ( ( s + 1 ) * 0.5698402910 ) % 1 );
		return this.keyRig.applySubSample( u, v );

	}

	/**
	 * Resets the softbox shadow jitter back to the area light center.
	 *
	 * @return {Vector3} Reset local offset `(0, 0, 0)`.
	 */
	resetSubSample() {

		return this.keyRig.resetSubSample();

	}

	/**
	 * Disposes all owned lights, shadow rigs, negative-fill flags, and gobo projectors cleanly.
	 */
	dispose() {

		this.keyRig.dispose();
		this.fillLight.dispose();
		this.rimStrip.dispose();
		this.rimSpot.dispose();
		this.negativeFillFlag.dispose();

		if ( this.goboProjector ) {

			this.goboProjector.dispose();
			this.goboProjector = null;

		}

	}

}

/**
 * Convenience factory creating a configured {@link ModernLightingRig}.
 *
 * @param {(string|Object)} [presetOrOptions='ARCHITECTURAL_DAYLIGHT'] - Preset key or options object.
 * @param {Object} [options={}] - Additional options when first argument is a preset key.
 * @return {ModernLightingRig} Configured modern studio lighting rig.
 */
function createModernLightingRig( presetOrOptions = 'ARCHITECTURAL_DAYLIGHT', options = {} ) {

	if ( typeof presetOrOptions === 'string' ) {

		return new ModernLightingRig( { ...options, preset: presetOrOptions } );

	}

	return new ModernLightingRig( presetOrOptions || {} );

}

export {
	MODERN_LIGHTING_PRESETS,
	ModernLightingRig,
	createModernLightingRig,
	kelvinToColor
};
export default ModernLightingRig;
