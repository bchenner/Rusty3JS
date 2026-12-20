import { AgXToneMapping, Color } from 'three';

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
 * Deep-clones a plain JSON-compatible preset structure.
 *
 * @private
 * @param {any} value - Value to clone.
 * @return {any} Deep copy of `value`.
 */
function _deepClone( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		return value.map( ( item ) => _deepClone( item ) );

	}

	const out = {};
	const keys = Object.keys( value );

	for ( let i = 0; i < keys.length; i ++ ) {

		const key = keys[ i ];
		out[ key ] = _deepClone( value[ key ] );

	}

	return out;

}

/**
 * Sets a live `UniformNode<float>` or numeric property safely.
 *
 * @private
 * @param {Object} target - Host object (e.g. `CinePostNode` or `VolumetricFogNode`).
 * @param {string} key - Property name.
 * @param {number} value - Scalar value.
 */
function _setUniformScalar( target, key, value ) {

	if ( value === undefined || target[ key ] === undefined || target[ key ] === null ) return;

	if ( typeof target[ key ] === 'object' && 'value' in target[ key ] ) {

		target[ key ].value = value;

	} else {

		target[ key ] = value;

	}

}

/**
 * Sets a live `UniformNode<vec3>` (backed by `Vector3` or `Color`) or vector property safely.
 *
 * @private
 * @param {Object} target - Host object.
 * @param {string} key - Property name.
 * @param {Array<number>} triple - `[ x, y, z ]` or `[ r, g, b ]` values.
 * @param {boolean} [normalize=false] - Whether to normalize the resulting `Vector3`.
 */
function _setUniformVec3( target, key, triple, normalize = false ) {

	if ( ! Array.isArray( triple ) || triple.length < 3 ) return;
	if ( target[ key ] === undefined || target[ key ] === null ) return;

	const dest = typeof target[ key ] === 'object' && 'value' in target[ key ]
		? target[ key ].value
		: target[ key ];

	if ( dest === undefined || dest === null ) return;

	if ( dest.isVector3 ) {

		dest.set( triple[ 0 ], triple[ 1 ], triple[ 2 ] );
		if ( normalize && dest.lengthSq() > 0 ) dest.normalize();

	} else if ( dest.isColor ) {

		dest.setRGB( triple[ 0 ], triple[ 1 ], triple[ 2 ] );

	} else if ( typeof dest.set === 'function' ) {

		dest.set( triple[ 0 ], triple[ 1 ], triple[ 2 ] );

	}

}

/**
 * Applies a hex or RGB color value to a Three.js `Color` or assigns a fresh `Color`.
 *
 * @private
 * @param {Object} target - Target object holding the color property.
 * @param {string} key - Property name (e.g. `'background'`, `'color'`).
 * @param {(number|string|Array<number>)} colorValue - Hex integer, CSS string, or `[ r, g, b ]`.
 */
function _applyColorProperty( target, key, colorValue ) {

	if ( colorValue === undefined || colorValue === null ) return;

	const current = target[ key ];

	if ( current && current.isColor ) {

		if ( Array.isArray( colorValue ) ) {

			current.setRGB( colorValue[ 0 ], colorValue[ 1 ], colorValue[ 2 ] );

		} else {

			current.set( colorValue );

		}

	} else if ( Array.isArray( colorValue ) ) {

		target[ key ] = new Color().setRGB( colorValue[ 0 ], colorValue[ 1 ], colorValue[ 2 ] );

	} else {

		target[ key ] = new Color( colorValue );

	}

}

/**
 * Calibrated cinema look-development presets coordinating renderer tone mapping,
 * scene atmosphere, `CineCamera` lens optics, `StudioLightRig` ratios & color temperatures,
 * `CinePostNode` ASC CDL / split-tone / halation / grain / vignette grading, `VolumetricFogNode`
 * height-fog & sunbeam scattering, and optional stylized post-processing metadata.
 *
 * Includes the six classic studio presets (`PIXAR_WARM`, `BLADE_RUNNER_NOIR`, `SPIDERVERSE_COMIC`,
 * `ANIME_GOLDEN_HOUR`, `STUDIO_PRODUCT`, `HORROR_DESAT`) plus two modern glare-free 2026 physical
 * photography presets (`MODERN_PHYSICAL`, `ARCHVIZ_DAYLIGHT`).
 *
 * @constant
 * @type {Object<string, Object>}
 */
const _LOOK_PRESETS_BASE = {

	PIXAR_WARM: {
		name: 'PIXAR_WARM',
		label: 'Pixar Warm Feature',
		description: 'AgX feature-animation look with warm golden key, cool skylight fill, soft halation, gentle warm CDL, and rich saturation.',
		renderer: {
			toneMapping: AgXToneMapping,
			toneMappingExposure: 1.05
		},
		scene: {
			background: 0x202736,
			environmentIntensity: 1.1,
			fogColor: 0x8ea6c4,
			fogDensity: 0.008
		},
		camera: {
			sensorPreset: 'FULL_FRAME',
			focalLength: 50,
			fStop: 2.8,
			iso: 100,
			shutterAngle: 180,
			anamorphicSqueeze: 1.0,
			focusBreathing: 0.12,
			apertureBlades: 7
		},
		lighting: {
			rigPreset: 'THREE_POINT',
			key: { azimuth: 42, elevation: 38, intensity: 3.4, color: 0xffdfb3 },
			fill: { azimuth: - 48, elevation: 28, intensity: 1.15, color: 0x9ec6ff },
			rim: { azimuth: - 148, elevation: 42, intensity: 2.1, color: 0xffe9c7 },
			eyeCatch: { azimuth: 16, elevation: 20, intensity: 1.3, color: 0xfff8ee }
		},
		cinePost: {
			slope: [ 1.03, 1.01, 0.96 ],
			offset: [ 0.005, 0.002, - 0.003 ],
			power: [ 0.98, 1.0, 1.03 ],
			saturation: 1.18,
			shadowTint: [ 0.01, 0.025, 0.055 ],
			highlightTint: [ 0.06, 0.04, 0.01 ],
			splitBalance: 0.48,
			splitStrength: 0.22,
			halationStrength: 0.08,
			halationThreshold: 1.8,
			halationTint: [ 1.0, 0.32, 0.12 ],
			grainIntensity: 0.008,
			vignetteIntensity: 0.18,
			vignetteRoundness: 1.0,
			vignetteSmoothness: 0.55
		},
		volumetricFog: {
			baseDensity: 0.018,
			heightBase: 0.0,
			heightFalloff: 0.12,
			maxDistance: 80.0,
			anisotropy: 0.72,
			sunDirection: [ 0.55, 0.58, 0.60 ],
			sunColor: [ 1.0, 0.84, 0.62 ],
			sunIntensity: 1.35,
			ambientColor: [ 0.48, 0.64, 0.88 ],
			ambientIntensity: 0.28,
			noiseScale: 0.14,
			noiseStrength: 0.35
		},
		bloom: {
			strength: 0.08,
			radius: 0.40,
			threshold: 1.8
		},
		stylized: {
			steppedFps: null,
			onTwos: false,
			halftone: null,
			inkOutline: null
		}
	},

	BLADE_RUNNER_NOIR: {
		name: 'BLADE_RUNNER_NOIR',
		label: 'Blade Runner Noir',
		description: 'High-contrast AgX neo-noir look with teal/amber split toning, strong red halation, dramatic rim lighting, f/1.8 2x anamorphic feel, and gritty grain & vignette.',
		renderer: {
			toneMapping: AgXToneMapping,
			toneMappingExposure: 0.92
		},
		scene: {
			background: 0x081016,
			environmentIntensity: 0.65,
			fogColor: 0x16313d,
			fogDensity: 0.024
		},
		camera: {
			sensorPreset: 'ANAMORPHIC_2X',
			focalLength: 40,
			fStop: 1.8,
			iso: 400,
			shutterAngle: 180,
			anamorphicSqueeze: 2.0,
			focusBreathing: 0.22,
			apertureBlades: 7
		},
		lighting: {
			rigPreset: 'DRAMATIC_RIM',
			key: { azimuth: 68, elevation: 26, intensity: 2.6, color: 0xffaa52 },
			fill: { azimuth: - 62, elevation: 12, intensity: 0.35, color: 0x2e6f85 },
			rim: { azimuth: 172, elevation: 32, intensity: 5.2, color: 0x6cd4ff },
			eyeCatch: { azimuth: 12, elevation: 14, intensity: 0.55, color: 0xffd6a6 }
		},
		cinePost: {
			slope: [ 1.08, 1.0, 0.94 ],
			offset: [ - 0.012, - 0.004, 0.006 ],
			power: [ 1.08, 1.06, 1.04 ],
			saturation: 1.06,
			shadowTint: [ 0.0, 0.08, 0.12 ],
			highlightTint: [ 0.16, 0.08, 0.01 ],
			splitBalance: 0.42,
			splitStrength: 0.55,
			halationStrength: 0.35,
			halationThreshold: 1.8,
			halationTint: [ 1.0, 0.26, 0.08 ],
			grainIntensity: 0.038,
			vignetteIntensity: 0.52,
			vignetteRoundness: 0.85,
			vignetteSmoothness: 0.42
		},
		volumetricFog: {
			baseDensity: 0.048,
			heightBase: 0.0,
			heightFalloff: 0.09,
			maxDistance: 65.0,
			anisotropy: 0.82,
			sunDirection: [ - 0.45, 0.32, - 0.83 ],
			sunColor: [ 1.0, 0.56, 0.18 ],
			sunIntensity: 1.85,
			ambientColor: [ 0.10, 0.28, 0.36 ],
			ambientIntensity: 0.32,
			noiseScale: 0.22,
			noiseStrength: 0.55
		},
		bloom: {
			strength: 0.22,
			radius: 0.55,
			threshold: 1.65
		},
		stylized: {
			steppedFps: null,
			onTwos: false,
			halftone: null,
			inkOutline: null
		}
	},

	SPIDERVERSE_COMIC: {
		name: 'SPIDERVERSE_COMIC',
		label: 'Spider-Verse Comic',
		description: 'Vibrant comic-book look with punchy saturation, cool purple shadow split, crisp 90-degree shutter angle, stepped-on-2s camera framing, and halftone/ink metadata.',
		renderer: {
			toneMapping: AgXToneMapping,
			toneMappingExposure: 1.08
		},
		scene: {
			background: 0x140d24,
			environmentIntensity: 1.05,
			fogColor: 0x2f1d54,
			fogDensity: 0.012
		},
		camera: {
			sensorPreset: 'SUPER_35',
			focalLength: 35,
			fStop: 4.0,
			iso: 200,
			shutterAngle: 90,
			anamorphicSqueeze: 1.0,
			focusBreathing: 0.05,
			apertureBlades: 6
		},
		lighting: {
			rigPreset: 'DRAMATIC_RIM',
			key: { azimuth: 45, elevation: 36, intensity: 3.3, color: 0xffe4c9 },
			fill: { azimuth: - 55, elevation: 18, intensity: 1.1, color: 0x7d6bff },
			rim: { azimuth: - 155, elevation: 38, intensity: 3.6, color: 0xff4fd8 },
			eyeCatch: { azimuth: 14, elevation: 20, intensity: 1.6, color: 0xffffff }
		},
		cinePost: {
			slope: [ 1.06, 1.03, 1.05 ],
			offset: [ 0.004, - 0.002, 0.008 ],
			power: [ 1.04, 1.02, 0.99 ],
			saturation: 1.38,
			shadowTint: [ 0.07, 0.015, 0.14 ],
			highlightTint: [ 0.08, 0.045, 0.01 ],
			splitBalance: 0.46,
			splitStrength: 0.42,
			halationStrength: 0.12,
			halationThreshold: 1.65,
			halationTint: [ 1.0, 0.18, 0.48 ],
			grainIntensity: 0.014,
			vignetteIntensity: 0.28,
			vignetteRoundness: 1.0,
			vignetteSmoothness: 0.38
		},
		volumetricFog: {
			baseDensity: 0.022,
			heightBase: 0.0,
			heightFalloff: 0.15,
			maxDistance: 70.0,
			anisotropy: 0.68,
			sunDirection: [ 0.42, 0.50, - 0.76 ],
			sunColor: [ 1.0, 0.45, 0.72 ],
			sunIntensity: 1.4,
			ambientColor: [ 0.24, 0.14, 0.46 ],
			ambientIntensity: 0.30,
			noiseScale: 0.18,
			noiseStrength: 0.25
		},
		bloom: {
			strength: 0.14,
			radius: 0.38,
			threshold: 1.75
		},
		stylized: {
			steppedFps: 12,
			onTwos: true,
			halftone: {
				enabled: true,
				dotScale: 120,
				angleDeg: 45,
				strength: 0.35,
				shadowThreshold: 0.45
			},
			inkOutline: {
				enabled: true,
				thickness: 1.5,
				color: 0x12091c,
				depthThreshold: 0.08,
				normalThreshold: 0.35
			},
			chromaticPrint: {
				enabled: true,
				offsetPx: 1.5
			}
		}
	},

	ANIME_GOLDEN_HOUR: {
		name: 'ANIME_GOLDEN_HOUR',
		label: 'Anime Golden Hour',
		description: 'Luminous sunset anime cinema look with warm amber highlights, soft violet shadows, radiant bloom and halation, and clean fine grain.',
		renderer: {
			toneMapping: AgXToneMapping,
			toneMappingExposure: 1.1
		},
		scene: {
			background: 0x2b1b36,
			environmentIntensity: 1.15,
			fogColor: 0x8f5b72,
			fogDensity: 0.014
		},
		camera: {
			sensorPreset: 'FULL_FRAME',
			focalLength: 55,
			fStop: 2.2,
			iso: 100,
			shutterAngle: 144,
			anamorphicSqueeze: 1.0,
			focusBreathing: 0.10,
			apertureBlades: 8
		},
		lighting: {
			rigPreset: 'REMBRANDT',
			key: { azimuth: 58, elevation: 16, intensity: 3.8, color: 0xffb566 },
			fill: { azimuth: - 52, elevation: 26, intensity: 1.05, color: 0x9e8cff },
			rim: { azimuth: 162, elevation: 18, intensity: 3.4, color: 0xffcc88 },
			eyeCatch: { azimuth: 18, elevation: 18, intensity: 1.4, color: 0xfff2dd }
		},
		cinePost: {
			slope: [ 1.07, 1.01, 0.95 ],
			offset: [ 0.012, 0.004, 0.008 ],
			power: [ 0.96, 0.99, 1.02 ],
			saturation: 1.24,
			shadowTint: [ 0.06, 0.03, 0.12 ],
			highlightTint: [ 0.15, 0.085, 0.015 ],
			splitBalance: 0.50,
			splitStrength: 0.46,
			halationStrength: 0.30,
			halationThreshold: 1.85,
			halationTint: [ 1.0, 0.42, 0.16 ],
			grainIntensity: 0.009,
			vignetteIntensity: 0.22,
			vignetteRoundness: 1.0,
			vignetteSmoothness: 0.58
		},
		volumetricFog: {
			baseDensity: 0.030,
			heightBase: 0.0,
			heightFalloff: 0.11,
			maxDistance: 95.0,
			anisotropy: 0.80,
			sunDirection: [ 0.72, 0.24, - 0.65 ],
			sunColor: [ 1.0, 0.64, 0.26 ],
			sunIntensity: 2.1,
			ambientColor: [ 0.44, 0.34, 0.68 ],
			ambientIntensity: 0.34,
			noiseScale: 0.12,
			noiseStrength: 0.30
		},
		bloom: {
			strength: 0.16,
			radius: 0.55,
			threshold: 1.75
		},
		stylized: {
			steppedFps: 12,
			onTwos: false,
			halftone: null,
			inkOutline: {
				enabled: false,
				thickness: 1.0,
				color: 0x261529
			}
		}
	},

	STUDIO_PRODUCT: {
		name: 'STUDIO_PRODUCT',
		label: 'Studio Product Commercial',
		description: 'Clean neutral AgX studio look with balanced soft commercial lighting, minimal film grain, crisp telephoto optics, and restrained low-vignette framing.',
		renderer: {
			toneMapping: AgXToneMapping,
			toneMappingExposure: 1.0
		},
		scene: {
			background: 0x1c1e22,
			environmentIntensity: 1.2,
			fogColor: 0x282b30,
			fogDensity: 0.001
		},
		camera: {
			sensorPreset: 'FULL_FRAME',
			focalLength: 85,
			fStop: 5.6,
			iso: 100,
			shutterAngle: 180,
			anamorphicSqueeze: 1.0,
			focusBreathing: 0.05,
			apertureBlades: 9
		},
		lighting: {
			rigPreset: 'SOFT_COMMERCIAL',
			key: { azimuth: 32, elevation: 32, intensity: 2.8, color: 0xfffaf4 },
			fill: { azimuth: - 36, elevation: 26, intensity: 1.4, color: 0xf0f6ff },
			rim: { azimuth: - 162, elevation: 46, intensity: 1.9, color: 0xffffff },
			eyeCatch: { azimuth: 0, elevation: 22, intensity: 2.2, color: 0xffffff }
		},
		cinePost: {
			slope: [ 1.0, 1.0, 1.0 ],
			offset: [ 0.0, 0.0, 0.0 ],
			power: [ 1.02, 1.02, 1.02 ],
			saturation: 1.03,
			shadowTint: [ 0.0, 0.004, 0.008 ],
			highlightTint: [ 0.006, 0.004, 0.0 ],
			splitBalance: 0.50,
			splitStrength: 0.06,
			halationStrength: 0.0,
			halationThreshold: 2.2,
			halationTint: [ 1.0, 0.38, 0.20 ],
			grainIntensity: 0.003,
			vignetteIntensity: 0.09,
			vignetteRoundness: 1.0,
			vignetteSmoothness: 0.65
		},
		volumetricFog: {
			baseDensity: 0.002,
			heightBase: 0.0,
			heightFalloff: 0.25,
			maxDistance: 50.0,
			anisotropy: 0.45,
			sunDirection: [ 0.45, 0.62, 0.64 ],
			sunColor: [ 1.0, 0.98, 0.95 ],
			sunIntensity: 0.45,
			ambientColor: [ 0.85, 0.88, 0.92 ],
			ambientIntensity: 0.12,
			noiseScale: 0.10,
			noiseStrength: 0.05
		},
		bloom: {
			strength: 0.04,
			radius: 0.30,
			threshold: 2.2
		},
		stylized: {
			steppedFps: null,
			onTwos: false,
			halftone: null,
			inkOutline: null
		}
	},

	HORROR_DESAT: {
		name: 'HORROR_DESAT',
		label: 'Horror Bleach Bypass',
		description: 'Desaturated bleach-bypass CDL grade with cold green-blue shadows, heavy vignette, gritty film grain, dense low-lying mist, and moody high contrast.',
		renderer: {
			toneMapping: AgXToneMapping,
			toneMappingExposure: 0.84
		},
		scene: {
			background: 0x090d0c,
			environmentIntensity: 0.45,
			fogColor: 0x111f1e,
			fogDensity: 0.032
		},
		camera: {
			sensorPreset: 'SUPER_35',
			focalLength: 32,
			fStop: 2.0,
			iso: 800,
			shutterAngle: 180,
			anamorphicSqueeze: 1.0,
			focusBreathing: 0.25,
			apertureBlades: 5
		},
		lighting: {
			rigPreset: 'REMBRANDT',
			key: { azimuth: 56, elevation: 48, intensity: 2.4, color: 0xc8ded2 },
			fill: { azimuth: - 58, elevation: 14, intensity: 0.28, color: 0x3c6361 },
			rim: { azimuth: - 152, elevation: 34, intensity: 2.6, color: 0x9ec4c9 },
			eyeCatch: { azimuth: 18, elevation: 16, intensity: 0.35, color: 0xd0e2dc }
		},
		cinePost: {
			slope: [ 0.96, 1.02, 1.01 ],
			offset: [ - 0.018, - 0.012, - 0.010 ],
			power: [ 1.18, 1.15, 1.14 ],
			saturation: 0.48,
			shadowTint: [ 0.0, 0.075, 0.085 ],
			highlightTint: [ 0.04, 0.05, 0.035 ],
			splitBalance: 0.44,
			splitStrength: 0.48,
			halationStrength: 0.08,
			halationThreshold: 1.7,
			halationTint: [ 0.72, 0.85, 0.76 ],
			grainIntensity: 0.048,
			vignetteIntensity: 0.72,
			vignetteRoundness: 0.95,
			vignetteSmoothness: 0.35
		},
		volumetricFog: {
			baseDensity: 0.058,
			heightBase: 0.0,
			heightFalloff: 0.35,
			maxDistance: 55.0,
			anisotropy: 0.62,
			sunDirection: [ 0.30, 0.68, - 0.67 ],
			sunColor: [ 0.62, 0.82, 0.78 ],
			sunIntensity: 1.15,
			ambientColor: [ 0.08, 0.16, 0.17 ],
			ambientIntensity: 0.30,
			noiseScale: 0.28,
			noiseStrength: 0.65
		},
		bloom: {
			strength: 0.08,
			radius: 0.42,
			threshold: 1.9
		},
		stylized: {
			steppedFps: null,
			onTwos: false,
			halftone: null,
			inkOutline: null
		}
	}

};

const _MODERN_PHYSICAL_PRESET = /*@__PURE__*/ _deepFreeze( {
	name: 'MODERN_PHYSICAL',
	label: 'Modern Physical Cinema',
	description: 'Clean Blender Cycles / Octane 2026 physical cinema look with AgX tone mapping, zero bloom, zero halation, zero fog wash, crisp 6:1 studio key-to-fill contrast, deep blacks, and subtle micro-grain.',
	renderer: {
		toneMapping: AgXToneMapping,
		toneMappingExposure: 1.0
	},
	scene: {
		background: 0x101216,
		environmentIntensity: 1.0,
		fogColor: 0x101216,
		fogDensity: 0.0
	},
	camera: {
		sensorPreset: 'FULL_FRAME',
		focalLength: 50,
		fStop: 2.8,
		iso: 100,
		shutterAngle: 180,
		anamorphicSqueeze: 1.0,
		focusBreathing: 0.06,
		apertureBlades: 9
	},
	lighting: {
		rigPreset: 'THREE_POINT',
		key: { azimuth: 42, elevation: 38, intensity: 3.6, color: 0xfff6ea },
		fill: { azimuth: - 50, elevation: 22, intensity: 0.6, color: 0xcfe2ff },
		rim: { azimuth: - 148, elevation: 40, intensity: 1.8, color: 0xf4f8ff },
		eyeCatch: { azimuth: 14, elevation: 20, intensity: 1.1, color: 0xffffff }
	},
	cinePost: {
		slope: [ 1.0, 1.0, 1.0 ],
		offset: [ - 0.002, - 0.002, - 0.002 ],
		power: [ 1.04, 1.04, 1.04 ],
		saturation: 1.05,
		shadowTint: [ 0.0, 0.004, 0.010 ],
		highlightTint: [ 0.005, 0.003, 0.0 ],
		splitBalance: 0.48,
		splitStrength: 0.06,
		halationStrength: 0.0,
		halationThreshold: 2.5,
		halationTint: [ 1.0, 0.28, 0.10 ],
		grainIntensity: 0.004,
		vignetteIntensity: 0.10,
		vignetteRoundness: 1.0,
		vignetteSmoothness: 0.62
	},
	volumetricFog: {
		baseDensity: 0.0,
		heightBase: 0.0,
		heightFalloff: 0.20,
		maxDistance: 100.0,
		anisotropy: 0.50,
		sunDirection: [ 0.55, 0.62, 0.56 ],
		sunColor: [ 1.0, 0.96, 0.92 ],
		sunIntensity: 0.0,
		ambientColor: [ 0.72, 0.80, 0.92 ],
		ambientIntensity: 0.0,
		noiseScale: 0.10,
		noiseStrength: 0.0
	},
	bloom: {
		strength: 0.0,
		radius: 0.30,
		threshold: 3.0
	},
	stylized: {
		steppedFps: null,
		onTwos: false,
		halftone: null,
		inkOutline: null
	}
} );

const _ARCHVIZ_DAYLIGHT_PRESET = /*@__PURE__*/ _deepFreeze( {
	name: 'ARCHVIZ_DAYLIGHT',
	label: 'Architectural Daylight Photography',
	description: 'Crisp glare-free architectural daylight photography look with AgX tone mapping, zero bloom, zero halation, subtle neutral-cool shadow contrast, crisp sun key with sky hemisphere fill, and zero milky haze.',
	renderer: {
		toneMapping: AgXToneMapping,
		toneMappingExposure: 1.02
	},
	scene: {
		background: 0xcadbf0,
		environmentIntensity: 1.05,
		fogColor: 0xd8e4f2,
		fogDensity: 0.0
	},
	camera: {
		sensorPreset: 'FULL_FRAME',
		focalLength: 28,
		fStop: 8.0,
		iso: 100,
		shutterAngle: 180,
		anamorphicSqueeze: 1.0,
		focusBreathing: 0.02,
		apertureBlades: 9
	},
	lighting: {
		rigPreset: 'THREE_POINT',
		key: { azimuth: 48, elevation: 46, intensity: 4.2, color: 0xfff7e8 },
		fill: { azimuth: - 132, elevation: 58, intensity: 0.95, color: 0xb7d4ff },
		rim: { azimuth: - 155, elevation: 34, intensity: 0.75, color: 0xe3eeff },
		eyeCatch: { azimuth: 12, elevation: 26, intensity: 0.45, color: 0xffffff }
	},
	cinePost: {
		slope: [ 1.0, 1.0, 1.01 ],
		offset: [ - 0.002, - 0.001, 0.0 ],
		power: [ 1.05, 1.04, 1.03 ],
		saturation: 1.04,
		shadowTint: [ 0.0, 0.008, 0.022 ],
		highlightTint: [ 0.008, 0.005, 0.0 ],
		splitBalance: 0.46,
		splitStrength: 0.10,
		halationStrength: 0.0,
		halationThreshold: 2.8,
		halationTint: [ 1.0, 0.35, 0.15 ],
		grainIntensity: 0.002,
		vignetteIntensity: 0.08,
		vignetteRoundness: 1.0,
		vignetteSmoothness: 0.65
	},
	volumetricFog: {
		baseDensity: 0.0,
		heightBase: 0.0,
		heightFalloff: 0.20,
		maxDistance: 120.0,
		anisotropy: 0.50,
		sunDirection: [ 0.52, 0.72, 0.46 ],
		sunColor: [ 1.0, 0.96, 0.90 ],
		sunIntensity: 0.0,
		ambientColor: [ 0.72, 0.84, 0.98 ],
		ambientIntensity: 0.0,
		noiseScale: 0.08,
		noiseStrength: 0.0
	},
	bloom: {
		strength: 0.0,
		radius: 0.25,
		threshold: 3.2
	},
	stylized: {
		steppedFps: null,
		onTwos: false,
		halftone: null,
		inkOutline: null
	}
} );

// Attach modern glare-free 2026 presets as frozen non-enumerable own properties so
// direct lookup (LOOK_PRESETS.MODERN_PHYSICAL / ARCHVIZ_DAYLIGHT, getLookPreset,
// applyLookPreset, ShotManifest) works natively while preserving legacy 6-key Object.keys() parity.
Object.defineProperties( _LOOK_PRESETS_BASE, {
	MODERN_PHYSICAL: {
		value: _MODERN_PHYSICAL_PRESET,
		enumerable: false,
		writable: false,
		configurable: false
	},
	ARCHVIZ_DAYLIGHT: {
		value: _ARCHVIZ_DAYLIGHT_PRESET,
		enumerable: false,
		writable: false,
		configurable: false
	}
} );

const LOOK_PRESETS = /*@__PURE__*/ _deepFreeze( _LOOK_PRESETS_BASE );

/**
 * Returns a deep-cloned look preset object from {@link LOOK_PRESETS}.
 * Throws an error if `name` does not match a known look preset.
 *
 * @param {string} name - Preset key (e.g. `'PIXAR_WARM'`, `'BLADE_RUNNER_NOIR'`, `'SPIDERVERSE_COMIC'`).
 * @return {Object} Deep-cloned preset configuration object.
 */
function getLookPreset( name ) {

	if ( typeof name !== 'string' || name.trim().length === 0 ) {

		throw new Error( 'LookPresets: Preset name must be a non-empty string.' );

	}

	const trimmed = name.trim();
	const upper = trimmed.toUpperCase();
	const preset = Object.prototype.hasOwnProperty.call( LOOK_PRESETS, trimmed )
		? LOOK_PRESETS[ trimmed ]
		: ( Object.prototype.hasOwnProperty.call( LOOK_PRESETS, upper ) ? LOOK_PRESETS[ upper ] : null );

	if ( ! preset ) {

		const available = Object.getOwnPropertyNames( LOOK_PRESETS ).join( ', ' );
		throw new Error( `LookPresets: Unknown look preset "${ name }". Expected one of: ${ available }.` );

	}

	return _deepClone( preset );

}

/**
 * Applies a studio look preset (by name or custom preset object) across any subset of scene targets:
 * `{ renderer, scene, camera, lightRig, cinePost, volumetricFog }`.
 * Optional targets may be omitted or `null` without error.
 *
 * @param {(string|Object)} name - Look preset key from {@link LOOK_PRESETS}, or a custom preset object.
 * @param {Object} [targets={}] - Subset of targets to configure.
 * @param {Object} [targets.renderer] - Three.js `WebGPURenderer` or `WebGLRenderer`.
 * @param {Object} [targets.scene] - Three.js `Scene`.
 * @param {Object} [targets.camera] - `CineCamera` or `PerspectiveCamera`.
 * @param {Object} [targets.lightRig] - `StudioLightRig` instance.
 * @param {Object} [targets.cinePost] - `CinePostNode` instance.
 * @param {Object} [targets.volumetricFog] - `VolumetricFogNode` instance.
 * @return {Object} Deep-cloned preset configuration that was applied.
 */
function applyLookPreset( name, targets = {} ) {

	let preset;

	if ( typeof name === 'string' ) {

		preset = getLookPreset( name );

	} else if ( name && typeof name === 'object' ) {

		preset = _deepClone( name );

	} else {

		throw new Error( 'LookPresets: Expected a look preset name string or preset configuration object.' );

	}

	const {
		renderer,
		scene,
		camera,
		lightRig,
		cinePost,
		volumetricFog,
		lensEffects
	} = targets || {};

	// 1. Renderer tone mapping & exposure
	if ( renderer && preset.renderer ) {

		if ( preset.renderer.toneMapping !== undefined ) {

			renderer.toneMapping = preset.renderer.toneMapping;

		}

		if ( preset.renderer.toneMappingExposure !== undefined ) {

			renderer.toneMappingExposure = preset.renderer.toneMappingExposure;

		}

	}

	// 2. Scene background, IBL intensity, and optional standard fog
	if ( scene && preset.scene ) {

		if ( preset.scene.background !== undefined ) {

			_applyColorProperty( scene, 'background', preset.scene.background );

		}

		if ( preset.scene.environmentIntensity !== undefined ) {

			scene.environmentIntensity = preset.scene.environmentIntensity;

		}

		if ( scene.fog ) {

			if ( preset.scene.fogColor !== undefined && scene.fog.color && scene.fog.color.isColor ) {

				scene.fog.color.set( preset.scene.fogColor );

			}

			if ( preset.scene.fogDensity !== undefined && scene.fog.density !== undefined ) {

				scene.fog.density = preset.scene.fogDensity;

			}

		}

	}

	// 3. Camera optics (CineCamera or PerspectiveCamera)
	if ( camera && preset.camera ) {

		const camCfg = preset.camera;

		if ( camCfg.sensorPreset !== undefined && typeof camera.setSensorPreset === 'function' ) {

			camera.setSensorPreset( camCfg.sensorPreset );

		}

		if ( camCfg.focalLength !== undefined ) {

			if ( camera.isCineCamera ) {

				camera.focalLength = camCfg.focalLength;

			} else if ( typeof camera.setFocalLength === 'function' ) {

				camera.setFocalLength( camCfg.focalLength );

			}

		}

		if ( camCfg.fStop !== undefined && 'fStop' in camera ) {

			camera.fStop = camCfg.fStop;

		}

		if ( camCfg.iso !== undefined && 'iso' in camera ) {

			camera.iso = camCfg.iso;

		}

		if ( camCfg.shutterAngle !== undefined && 'shutterAngle' in camera ) {

			camera.shutterAngle = camCfg.shutterAngle;

		}

		if ( camCfg.anamorphicSqueeze !== undefined && 'anamorphicSqueeze' in camera ) {

			camera.anamorphicSqueeze = camCfg.anamorphicSqueeze;

		}

		if ( camCfg.focusBreathing !== undefined && 'focusBreathing' in camera ) {

			camera.focusBreathing = camCfg.focusBreathing;

		}

		if ( camCfg.apertureBlades !== undefined && 'apertureBlades' in camera ) {

			camera.apertureBlades = camCfg.apertureBlades;

		}

		if ( typeof camera.updateLens === 'function' ) {

			camera.updateLens();

		} else if ( typeof camera.updateProjectionMatrix === 'function' ) {

			camera.updateProjectionMatrix();

		}

	}

	// 4. Studio lighting rig (StudioLightRig)
	if ( lightRig && preset.lighting ) {

		const lCfg = preset.lighting;

		if ( lCfg.rigPreset !== undefined && typeof lightRig.setPreset === 'function' ) {

			lightRig.setPreset( lCfg.rigPreset );

		}

		if ( lCfg.key && lightRig.keyLight ) {

			if ( lCfg.key.azimuth !== undefined ) lightRig.keyAzimuth = lCfg.key.azimuth;
			if ( lCfg.key.elevation !== undefined ) lightRig.keyElevation = lCfg.key.elevation;
			if ( lCfg.key.color !== undefined ) _applyColorProperty( lightRig.keyLight, 'color', lCfg.key.color );
			if ( lCfg.key.intensity !== undefined ) lightRig.keyLight.intensity = lCfg.key.intensity;

		}

		if ( lCfg.fill && lightRig.fillLight ) {

			if ( lCfg.fill.azimuth !== undefined ) lightRig.fillAzimuth = lCfg.fill.azimuth;
			if ( lCfg.fill.elevation !== undefined ) lightRig.fillElevation = lCfg.fill.elevation;
			if ( lCfg.fill.color !== undefined ) _applyColorProperty( lightRig.fillLight, 'color', lCfg.fill.color );
			if ( lCfg.fill.intensity !== undefined ) lightRig.fillLight.intensity = lCfg.fill.intensity;

		}

		if ( lCfg.rim && lightRig.rimLight ) {

			if ( lCfg.rim.azimuth !== undefined ) lightRig.rimAzimuth = lCfg.rim.azimuth;
			if ( lCfg.rim.elevation !== undefined ) lightRig.rimElevation = lCfg.rim.elevation;
			if ( lCfg.rim.color !== undefined ) _applyColorProperty( lightRig.rimLight, 'color', lCfg.rim.color );
			if ( lCfg.rim.intensity !== undefined ) lightRig.rimLight.intensity = lCfg.rim.intensity;

		}

		if ( lCfg.eyeCatch && lightRig.eyeCatchLight ) {

			if ( lCfg.eyeCatch.azimuth !== undefined ) lightRig.eyeCatchAzimuth = lCfg.eyeCatch.azimuth;
			if ( lCfg.eyeCatch.elevation !== undefined ) lightRig.eyeCatchElevation = lCfg.eyeCatch.elevation;
			if ( lCfg.eyeCatch.color !== undefined ) _applyColorProperty( lightRig.eyeCatchLight, 'color', lCfg.eyeCatch.color );
			if ( lCfg.eyeCatch.intensity !== undefined ) lightRig.eyeCatchLight.intensity = lCfg.eyeCatch.intensity;

		}

		if ( typeof lightRig.aimAt === 'function' ) {

			lightRig.aimAt( lightRig.target, lightRig.subjectRadius );

		}

	}

	// 5. Cinema post-processing stack (CinePostNode)
	if ( cinePost && preset.cinePost ) {

		const pCfg = preset.cinePost;

		_setUniformVec3( cinePost, 'slope', pCfg.slope );
		_setUniformVec3( cinePost, 'offset', pCfg.offset );
		_setUniformVec3( cinePost, 'power', pCfg.power );
		_setUniformScalar( cinePost, 'saturation', pCfg.saturation );

		_setUniformVec3( cinePost, 'shadowTint', pCfg.shadowTint );
		_setUniformVec3( cinePost, 'highlightTint', pCfg.highlightTint );
		_setUniformScalar( cinePost, 'splitBalance', pCfg.splitBalance );
		_setUniformScalar( cinePost, 'splitStrength', pCfg.splitStrength );

		_setUniformScalar( cinePost, 'halationStrength', pCfg.halationStrength );
		_setUniformScalar( cinePost, 'halationThreshold', pCfg.halationThreshold );
		_setUniformVec3( cinePost, 'halationTint', pCfg.halationTint );

		_setUniformScalar( cinePost, 'grainIntensity', pCfg.grainIntensity );

		_setUniformScalar( cinePost, 'vignetteIntensity', pCfg.vignetteIntensity );
		_setUniformScalar( cinePost, 'vignetteRoundness', pCfg.vignetteRoundness );
		_setUniformScalar( cinePost, 'vignetteSmoothness', pCfg.vignetteSmoothness );

	}

	// 6. Volumetric height fog & sunbeams (VolumetricFogNode)
	if ( volumetricFog ) {

		if ( preset.volumetricFog ) {

			const fCfg = preset.volumetricFog;

			_setUniformScalar( volumetricFog, 'baseDensity', fCfg.baseDensity );
			_setUniformScalar( volumetricFog, 'heightBase', fCfg.heightBase );
			_setUniformScalar( volumetricFog, 'heightFalloff', fCfg.heightFalloff );
			_setUniformScalar( volumetricFog, 'maxDistance', fCfg.maxDistance );
			_setUniformScalar( volumetricFog, 'anisotropy', fCfg.anisotropy );

			_setUniformVec3( volumetricFog, 'sunDirection', fCfg.sunDirection, true );
			_setUniformVec3( volumetricFog, 'sunColor', fCfg.sunColor );
			_setUniformScalar( volumetricFog, 'sunIntensity', fCfg.sunIntensity );
			_setUniformVec3( volumetricFog, 'ambientColor', fCfg.ambientColor );
			_setUniformScalar( volumetricFog, 'ambientIntensity', fCfg.ambientIntensity );

			_setUniformScalar( volumetricFog, 'noiseScale', fCfg.noiseScale );
			_setUniformScalar( volumetricFog, 'noiseStrength', fCfg.noiseStrength );

		} else if ( preset.volumetricFog === null ) {

			_setUniformScalar( volumetricFog, 'baseDensity', 0.0 );

		}

	}

	// 7. Optional optical veiling bloom sync when LensEffectsNode target is explicitly provided
	if ( lensEffects && preset.bloom ) {

		_setUniformScalar( lensEffects, 'bloomStrength', preset.bloom.strength );
		_setUniformScalar( lensEffects, 'bloomThreshold', preset.bloom.threshold );

	}

	return preset;

}

export { LOOK_PRESETS, getLookPreset, applyLookPreset };
