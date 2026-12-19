/**
 * Authentic Hollywood cinema lens profile library calibrating focal length, sensor gate,
 * T-stop, focus breathing, aperture blade count, Brown-Conrady radial distortion (`k1`/`k2`),
 * lateral chromatic aberration, optical veiling bloom, anamorphic streak flare characteristics,
 * bokeh response, and warm/cool lens glass coating tint.
 *
 * Renderer-agnostic: drives `CineCamera`, `PerspectiveCamera`, `LensEffectsNode`,
 * `AnamorphicFlareNode`, `BokehDoFNode`, `CinePostNode`, and offline accumulators cleanly.
 *
 * @module LensPresetLibrary
 */

/**
 * Recursively freezes a plain configuration object or array.
 *
 * @private
 * @param {any} value - Value to freeze.
 * @return {any} Deeply frozen value.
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
 * Deep-clones a plain JSON-compatible lens profile structure.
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
 * Returns `true` if `value` is a non-null, non-array plain object.
 *
 * @private
 * @param {any} value - Value to inspect.
 * @return {boolean} Whether `value` is a plain object.
 */
function _isPlainObject( value ) {

	return value !== null && typeof value === 'object' && ! Array.isArray( value );

}

/**
 * Deep-merges override fields into a cloned lens profile without mutating `overrides`.
 *
 * @private
 * @param {Object} base - Cloned base profile object (mutated in place).
 * @param {Object} overrides - User override object.
 * @return {Object} Merged profile object.
 */
function _mergeProfileOverrides( base, overrides ) {

	if ( ! _isPlainObject( overrides ) ) return base;

	const nestedSections = [ 'lensEffects', 'anamorphicFlare', 'bokeh', 'coating' ];
	const keys = Object.keys( overrides );

	for ( let i = 0; i < keys.length; i ++ ) {

		const key = keys[ i ];
		const val = overrides[ key ];

		if ( val === undefined ) continue;
		if ( key === 'applyCoating' || key === 'blendCoating' || key === 'coatingMode' ) continue;

		if ( key === 'bokehDoF' && _isPlainObject( val ) ) {

			base.bokeh = _isPlainObject( base.bokeh ) ? Object.assign( base.bokeh, _deepClone( val ) ) : _deepClone( val );
			continue;

		}

		if ( key === 'cinePost' && _isPlainObject( val ) ) {

			base.coating = _isPlainObject( base.coating ) ? Object.assign( base.coating, _deepClone( val ) ) : _deepClone( val );
			continue;

		}

		if ( nestedSections.indexOf( key ) !== - 1 && _isPlainObject( val ) ) {

			base[ key ] = _isPlainObject( base[ key ] )
				? Object.assign( base[ key ], _deepClone( val ) )
				: _deepClone( val );

		} else {

			base[ key ] = _deepClone( val );

		}

	}

	// Keep fStop and tStop synchronized when only one is overridden
	if ( overrides.tStop !== undefined && overrides.fStop === undefined ) {

		base.fStop = overrides.tStop;

	} else if ( overrides.fStop !== undefined && overrides.tStop === undefined ) {

		base.tStop = overrides.fStop;

	}

	return base;

}

/**
 * Sets a live `UniformNode<float>` or scalar property safely.
 *
 * @private
 * @param {Object} target - Host node or object.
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
 * Multiplies a live `UniformNode<float>` or scalar property safely.
 *
 * @private
 * @param {Object} target - Host node or object.
 * @param {string} key - Property name.
 * @param {number} factor - Multiplier value.
 */
function _mulUniformScalar( target, key, factor ) {

	if ( factor === undefined || target[ key ] === undefined || target[ key ] === null ) return;

	if ( typeof target[ key ] === 'object' && 'value' in target[ key ] ) {

		if ( typeof target[ key ].value === 'number' ) {

			target[ key ].value *= factor;

		}

	} else if ( typeof target[ key ] === 'number' ) {

		target[ key ] *= factor;

	}

}

/**
 * Sets a live `UniformNode<vec3>` (backed by `Vector3` or `Color`) or vector property safely.
 *
 * @private
 * @param {Object} target - Host node or object.
 * @param {string} key - Property name.
 * @param {Array<number>} triple - `[ x, y, z ]` or `[ r, g, b ]` values.
 */
function _setUniformVec3( target, key, triple ) {

	if ( ! Array.isArray( triple ) || triple.length < 3 ) return;
	if ( target[ key ] === undefined || target[ key ] === null ) return;

	const dest = typeof target[ key ] === 'object' && 'value' in target[ key ]
		? target[ key ].value
		: target[ key ];

	if ( dest === undefined || dest === null ) return;

	if ( dest.isVector3 ) {

		dest.set( triple[ 0 ], triple[ 1 ], triple[ 2 ] );

	} else if ( dest.isColor ) {

		dest.setRGB( triple[ 0 ], triple[ 1 ], triple[ 2 ] );

	} else if ( typeof dest.set === 'function' ) {

		dest.set( triple[ 0 ], triple[ 1 ], triple[ 2 ] );

	} else if ( Array.isArray( dest ) ) {

		dest[ 0 ] = triple[ 0 ];
		dest[ 1 ] = triple[ 1 ];
		dest[ 2 ] = triple[ 2 ];

	}

}

/**
 * Multiplies a live `UniformNode<vec3>` (backed by `Vector3`, `Color`, or array) component-wise.
 *
 * @private
 * @param {Object} target - Host node or object.
 * @param {string} key - Property name.
 * @param {Array<number>} triple - `[ r, g, b ]` multiplier.
 */
function _mulUniformVec3( target, key, triple ) {

	if ( ! Array.isArray( triple ) || triple.length < 3 ) return;
	if ( target[ key ] === undefined || target[ key ] === null ) return;

	const dest = typeof target[ key ] === 'object' && 'value' in target[ key ]
		? target[ key ].value
		: target[ key ];

	if ( dest === undefined || dest === null ) return;

	if ( dest.isVector3 ) {

		dest.set( dest.x * triple[ 0 ], dest.y * triple[ 1 ], dest.z * triple[ 2 ] );

	} else if ( dest.isColor ) {

		dest.setRGB( dest.r * triple[ 0 ], dest.g * triple[ 1 ], dest.b * triple[ 2 ] );

	} else if ( Array.isArray( dest ) ) {

		dest[ 0 ] *= triple[ 0 ];
		dest[ 1 ] *= triple[ 1 ];
		dest[ 2 ] *= triple[ 2 ];

	}

}

/**
 * Deeply frozen catalog of 8 iconic Hollywood cinema lens optical profiles.
 *
 * Each profile specifies physical camera gate & iris calibration (`sensorPreset`, `focalLength`,
 * `tStop`, `fStop`, `anamorphicSqueeze`, `focusBreathing`, `apertureBlades`, `apertureRotation`),
 * Brown-Conrady distortion & dispersion (`lensEffects`), horizontal streak & ghost flare profile
 * (`anamorphicFlare`), bokeh specular character (`bokeh`), and optical glass coating tint (`coating`).
 *
 * @constant
 * @type {Object<string, Object>}
 */
const CINEMA_LENS_PROFILES = /*@__PURE__*/ _deepFreeze( {

	ZEISS_MASTER_PRIME_35: {
		name: 'ZEISS_MASTER_PRIME_35',
		label: 'Zeiss Master Prime 35mm T1.3',
		manufacturer: 'ARRI / ZEISS',
		category: 'modern_spherical',
		description: 'Ultra-fast modern spherical 35mm cinema prime with virtually zero focus breathing, clinical edge-to-edge sharpness, negligible distortion, and crisp T* multi-coating.',
		sensorPreset: 'SUPER_35',
		focalLength: 35,
		tStop: 1.3,
		fStop: 1.3,
		anamorphicSqueeze: 1.0,
		focusBreathing: 0.02,
		apertureBlades: 9,
		apertureRotation: 0.0,
		lensEffects: {
			distortion: - 0.008,
			distortionCubic: 0.0,
			chromaticAberration: 0.0008,
			bloomStrength: 0.06,
			bloomThreshold: 1.35,
			bloomRadius: 0.008
		},
		anamorphicFlare: {
			intensity: 0.0,
			stretch: 0.10,
			streakTint: [ 0.78, 0.88, 1.0 ],
			threshold: 1.5,
			ghostIntensity: 0.01
		},
		bokeh: {
			bokehGain: 1.25,
			bokehThreshold: 0.92,
			maxBlurRadius: 0.020,
			swirl: 0.0
		},
		coating: {
			label: 'Zeiss T* Neutral-Cool',
			warmth: - 0.08,
			gain: [ 0.99, 1.0, 1.015 ],
			saturation: 1.02
		}
	},

	ZEISS_MASTER_PRIME_50: {
		name: 'ZEISS_MASTER_PRIME_50',
		label: 'Zeiss Master Prime 50mm T1.3',
		manufacturer: 'ARRI / ZEISS',
		category: 'modern_spherical',
		description: 'Reference-grade 50mm Hollywood prime delivering razor-sharp micro-contrast, near-zero rectilinear distortion, practically absent focus breathing, and clinical neutral rendering.',
		sensorPreset: 'SUPER_35',
		focalLength: 50,
		tStop: 1.3,
		fStop: 1.3,
		anamorphicSqueeze: 1.0,
		focusBreathing: 0.015,
		apertureBlades: 9,
		apertureRotation: 0.0,
		lensEffects: {
			distortion: - 0.002,
			distortionCubic: 0.0,
			chromaticAberration: 0.0005,
			bloomStrength: 0.05,
			bloomThreshold: 1.40,
			bloomRadius: 0.008
		},
		anamorphicFlare: {
			intensity: 0.0,
			stretch: 0.10,
			streakTint: [ 0.80, 0.90, 1.0 ],
			threshold: 1.5,
			ghostIntensity: 0.01
		},
		bokeh: {
			bokehGain: 1.30,
			bokehThreshold: 0.90,
			maxBlurRadius: 0.022,
			swirl: 0.0
		},
		coating: {
			label: 'Zeiss T* Clinical Neutral',
			warmth: - 0.05,
			gain: [ 0.992, 1.0, 1.012 ],
			saturation: 1.01
		}
	},

	COOKE_S4_50: {
		name: 'COOKE_S4_50',
		label: 'Cooke S4/i 50mm T2.0',
		manufacturer: 'Cooke Optics',
		category: 'classic_spherical',
		description: 'Iconic "Cooke Look" 50mm spherical prime prized for warm flattering skin tones, gentle highlight roll-off, subtle organic barrel curvature, and smooth focus transitions.',
		sensorPreset: 'SUPER_35',
		focalLength: 50,
		tStop: 2.0,
		fStop: 2.0,
		anamorphicSqueeze: 1.0,
		focusBreathing: 0.12,
		apertureBlades: 8,
		apertureRotation: 0.0,
		lensEffects: {
			distortion: - 0.018,
			distortionCubic: - 0.004,
			chromaticAberration: 0.0022,
			bloomStrength: 0.16,
			bloomThreshold: 1.05,
			bloomRadius: 0.014
		},
		anamorphicFlare: {
			intensity: 0.0,
			stretch: 0.12,
			streakTint: [ 1.0, 0.84, 0.64 ],
			threshold: 1.3,
			ghostIntensity: 0.02
		},
		bokeh: {
			bokehGain: 1.42,
			bokehThreshold: 0.84,
			maxBlurRadius: 0.024,
			swirl: 0.08
		},
		coating: {
			label: 'Cooke Warm Amber',
			warmth: 0.38,
			gain: [ 1.035, 1.008, 0.962 ],
			saturation: 1.04
		}
	},

	PANAVISION_C_SERIES_40: {
		name: 'PANAVISION_C_SERIES_40',
		label: 'Panavision C-Series 40mm T2.0 Anamorphic',
		manufacturer: 'Panavision',
		category: 'anamorphic',
		description: 'Legendary 1970s Hollywood 2x front-anamorphic scope lens with signature cobalt-blue horizontal streak flares, pronounced barrel mumps, elliptical bokeh, and expressive focus breathing.',
		sensorPreset: 'ANAMORPHIC_2X',
		focalLength: 40,
		tStop: 2.0,
		fStop: 2.0,
		anamorphicSqueeze: 2.0,
		focusBreathing: 0.28,
		apertureBlades: 7,
		apertureRotation: 0.0,
		lensEffects: {
			distortion: - 0.068,
			distortionCubic: - 0.018,
			chromaticAberration: 0.0065,
			bloomStrength: 0.24,
			bloomThreshold: 0.95,
			bloomRadius: 0.016
		},
		anamorphicFlare: {
			intensity: 0.52,
			stretch: 0.28,
			streakTint: [ 0.36, 0.68, 1.0 ],
			threshold: 1.05,
			ghostIntensity: 0.09
		},
		bokeh: {
			bokehGain: 1.65,
			bokehThreshold: 0.78,
			maxBlurRadius: 0.028,
			swirl: 0.15
		},
		coating: {
			label: 'Panavision Vintage Blue-Magenta',
			warmth: - 0.14,
			gain: [ 0.985, 0.995, 1.028 ],
			saturation: 0.97
		}
	},

	LEICA_SUMMILUX_85: {
		name: 'LEICA_SUMMILUX_85',
		label: 'Leica Summilux-C 85mm T1.4',
		manufacturer: 'Leitz / Leica',
		category: 'portrait_spherical',
		description: 'Ultra-fast 85mm portrait cinema prime delivering creamy shallow depth of field, subtle flattering pincushion compression, luminous highlight micro-bloom, and rich natural color.',
		sensorPreset: 'FULL_FRAME',
		focalLength: 85,
		tStop: 1.4,
		fStop: 1.4,
		anamorphicSqueeze: 1.0,
		focusBreathing: 0.06,
		apertureBlades: 9,
		apertureRotation: 0.0,
		lensEffects: {
			distortion: 0.012,
			distortionCubic: 0.002,
			chromaticAberration: 0.0014,
			bloomStrength: 0.14,
			bloomThreshold: 1.12,
			bloomRadius: 0.012
		},
		anamorphicFlare: {
			intensity: 0.0,
			stretch: 0.10,
			streakTint: [ 0.96, 0.88, 0.80 ],
			threshold: 1.4,
			ghostIntensity: 0.015
		},
		bokeh: {
			bokehGain: 1.72,
			bokehThreshold: 0.80,
			maxBlurRadius: 0.030,
			swirl: 0.04
		},
		coating: {
			label: 'Leitz Summilux Subtle Warm',
			warmth: 0.16,
			gain: [ 1.018, 1.004, 0.986 ],
			saturation: 1.05
		}
	},

	ARRI_SIGNATURE_24: {
		name: 'ARRI_SIGNATURE_24',
		label: 'ARRI Signature Prime 24mm T1.8',
		manufacturer: 'ARRI',
		category: 'large_format_wide',
		description: 'Large-format 24mm wide-angle cinema prime engineered for ALEXA 65 / Mini LF sensors with majestic vista geometry, 11-blade silky bokeh falloff, minimal CA, and gentle organic warmth.',
		sensorPreset: 'ARRI_ALEXA_65',
		focalLength: 24,
		tStop: 1.8,
		fStop: 1.8,
		anamorphicSqueeze: 1.0,
		focusBreathing: 0.04,
		apertureBlades: 11,
		apertureRotation: 0.0,
		lensEffects: {
			distortion: - 0.028,
			distortionCubic: - 0.004,
			chromaticAberration: 0.0012,
			bloomStrength: 0.10,
			bloomThreshold: 1.22,
			bloomRadius: 0.011
		},
		anamorphicFlare: {
			intensity: 0.0,
			stretch: 0.10,
			streakTint: [ 0.95, 0.92, 0.88 ],
			threshold: 1.45,
			ghostIntensity: 0.015
		},
		bokeh: {
			bokehGain: 1.38,
			bokehThreshold: 0.86,
			maxBlurRadius: 0.022,
			swirl: 0.02
		},
		coating: {
			label: 'ARRI Signature Balanced Warm',
			warmth: 0.12,
			gain: [ 1.012, 1.003, 0.990 ],
			saturation: 1.02
		}
	},

	VINTAGE_HELIOS_58: {
		name: 'VINTAGE_HELIOS_58',
		label: 'Vintage Helios 44-2 58mm T2.0',
		manufacturer: 'KMZ / Vintage Biotar',
		category: 'vintage_character',
		description: 'Classic 1960s Biotar-formula 58mm vintage prime celebrated for dramatic cat-eye swirly bokeh, heavy corner lateral chromatic aberration, dreamy amber veiling glare, and golden flares.',
		sensorPreset: 'FULL_FRAME',
		focalLength: 58,
		tStop: 2.0,
		fStop: 2.0,
		anamorphicSqueeze: 1.0,
		focusBreathing: 0.26,
		apertureBlades: 8,
		apertureRotation: 0.22,
		lensEffects: {
			distortion: - 0.045,
			distortionCubic: - 0.022,
			chromaticAberration: 0.0095,
			bloomStrength: 0.34,
			bloomThreshold: 0.82,
			bloomRadius: 0.020
		},
		anamorphicFlare: {
			intensity: 0.24,
			stretch: 0.16,
			streakTint: [ 1.0, 0.72, 0.34 ],
			threshold: 1.0,
			ghostIntensity: 0.11
		},
		bokeh: {
			bokehGain: 1.82,
			bokehThreshold: 0.74,
			maxBlurRadius: 0.032,
			swirl: 0.78
		},
		coating: {
			label: 'Vintage Single-Coat Amber',
			warmth: 0.55,
			gain: [ 1.045, 1.012, 0.935 ],
			saturation: 0.90
		}
	},

	MACRO_100: {
		name: 'MACRO_100',
		label: 'Cinema Macro 100mm T2.8 1:1',
		manufacturer: 'ARRI / ZEISS Master Macro',
		category: 'macro',
		description: 'Apochromatic 100mm 1:1 cinema macro prime engineered for tabletop and miniature product close-ups with flat-field zero-distortion geometry, apochromatic CA suppression, and crisp contrast.',
		sensorPreset: 'FULL_FRAME',
		focalLength: 100,
		tStop: 2.8,
		fStop: 2.8,
		anamorphicSqueeze: 1.0,
		focusBreathing: 0.18,
		apertureBlades: 9,
		apertureRotation: 0.0,
		lensEffects: {
			distortion: 0.001,
			distortionCubic: 0.0,
			chromaticAberration: 0.0004,
			bloomStrength: 0.04,
			bloomThreshold: 1.45,
			bloomRadius: 0.007
		},
		anamorphicFlare: {
			intensity: 0.0,
			stretch: 0.08,
			streakTint: [ 0.94, 0.96, 1.0 ],
			threshold: 1.6,
			ghostIntensity: 0.01
		},
		bokeh: {
			bokehGain: 1.35,
			bokehThreshold: 0.88,
			maxBlurRadius: 0.026,
			swirl: 0.0
		},
		coating: {
			label: 'Apochromatic High-Contrast Neutral',
			warmth: 0.0,
			gain: [ 1.0, 1.0, 1.0 ],
			saturation: 1.03
		}
	}

} );

/**
 * Returns a fresh list of all available cinema lens profile keys in {@link CINEMA_LENS_PROFILES}.
 *
 * @return {Array<string>} Array of canonical cinema lens profile names.
 */
function listCinemaLenses() {

	return Object.keys( CINEMA_LENS_PROFILES );

}

/**
 * Resolves and deep-clones a cinema lens profile from {@link CINEMA_LENS_PROFILES}.
 * Performs case-insensitive lookup (also normalizing hyphens/spaces to underscores).
 * Throws an informative error listing available lenses if the profile is unknown.
 *
 * @param {string} profileName - Lens profile key (e.g. `'ZEISS_MASTER_PRIME_50'`, `'panavision_c_series_40'`).
 * @return {Object} Deep-cloned cinema lens profile configuration object.
 */
function getCinemaLensProfile( profileName ) {

	if ( typeof profileName !== 'string' || profileName.trim().length === 0 ) {

		const available = listCinemaLenses().join( ', ' );
		throw new Error( `LensPresetLibrary: Lens profile name must be a non-empty string. Available lenses: ${ available }.` );

	}

	const trimmed = profileName.trim();
	const upper = trimmed.toUpperCase();
	const normalized = upper.replace( /[\s-]+/g, '_' );

	const profile = CINEMA_LENS_PROFILES[ trimmed ]
		|| CINEMA_LENS_PROFILES[ upper ]
		|| CINEMA_LENS_PROFILES[ normalized ];

	if ( ! profile ) {

		const available = listCinemaLenses().join( ', ' );
		throw new Error( `LensPresetLibrary: Unknown cinema lens profile "${ profileName }". Available lenses: ${ available }.` );

	}

	return _deepClone( profile );

}

/**
 * Applies a Hollywood cinema lens profile (by name or custom profile object) across any subset of
 * optical and post-processing targets:
 * `{ camera, lensEffects, anamorphicFlare, bokehDoF, cinePost, accumulator }`.
 *
 * Gracefully ignores omitted or `null` targets and supports both `CineCamera` and standard
 * Three.js `PerspectiveCamera`.
 *
 * @param {(string|Object)} profileName - Lens profile key from {@link CINEMA_LENS_PROFILES}, or a custom profile object.
 * @param {Object} [targets={}] - Subset of scene/post-processing targets to configure.
 * @param {Object} [targets.camera] - `CineCamera` or `PerspectiveCamera` instance.
 * @param {Object} [targets.lensEffects] - `LensEffectsNode` instance.
 * @param {Object} [targets.anamorphicFlare] - `AnamorphicFlareNode` instance.
 * @param {Object} [targets.bokehDoF] - `BokehDoFNode` instance.
 * @param {Object} [targets.cinePost] - `CinePostNode` (or compatible grading node) instance.
 * @param {Object} [targets.accumulator] - `OfflineAccumulator` / `OfflineAccumulatorWebGPU` (or compatible object).
 * @param {Object} [overrides={}] - Optional per-call parameter overrides merged onto the resolved profile.
 * @param {boolean} [overrides.applyCoating=true] - When `false`, skips applying optical coating tint to `cinePost`.
 * @param {boolean} [overrides.blendCoating=false] - When `true`, multiplies coating `gain`/`saturation` onto existing `cinePost` values instead of replacing them.
 * @return {Object} The resolved applied cinema lens profile object.
 */
function applyCinemaLens( profileName, targets = {}, overrides = {} ) {

	let profile;

	if ( typeof profileName === 'string' ) {

		profile = getCinemaLensProfile( profileName );

	} else if ( _isPlainObject( profileName ) ) {

		profile = _deepClone( profileName );

	} else {

		const available = listCinemaLenses().join( ', ' );
		throw new Error( `LensPresetLibrary: Expected a lens profile name string or profile object. Available lenses: ${ available }.` );

	}

	const opts = _isPlainObject( overrides ) ? overrides : {};
	_mergeProfileOverrides( profile, opts );

	const {
		camera,
		lensEffects,
		anamorphicFlare,
		bokehDoF,
		cinePost,
		accumulator
	} = targets || {};

	const effectiveFStop = profile.fStop !== undefined ? profile.fStop : profile.tStop;

	// 1. Camera optics (CineCamera or plain PerspectiveCamera)
	if ( camera ) {

		if ( profile.sensorPreset !== undefined && typeof camera.setSensorPreset === 'function' ) {

			camera.setSensorPreset( profile.sensorPreset );

		}

		if ( profile.anamorphicSqueeze !== undefined && 'anamorphicSqueeze' in camera ) {

			camera.anamorphicSqueeze = profile.anamorphicSqueeze;

		}

		if ( profile.focalLength !== undefined ) {

			if ( camera.isCineCamera ) {

				camera.focalLength = profile.focalLength;

			} else if ( typeof camera.setFocalLength === 'function' ) {

				camera.setFocalLength( profile.focalLength );

			} else if ( 'focalLength' in camera ) {

				camera.focalLength = profile.focalLength;

			}

		}

		if ( effectiveFStop !== undefined && 'fStop' in camera ) {

			camera.fStop = effectiveFStop;

		}

		if ( profile.focusBreathing !== undefined && 'focusBreathing' in camera ) {

			camera.focusBreathing = profile.focusBreathing;

		}

		if ( profile.apertureBlades !== undefined && 'apertureBlades' in camera ) {

			camera.apertureBlades = profile.apertureBlades;

		}

		if ( profile.apertureRotation !== undefined && 'apertureRotation' in camera ) {

			camera.apertureRotation = profile.apertureRotation;

		}

		if ( typeof camera.updateLens === 'function' ) {

			camera.updateLens();

		} else if ( typeof camera.updateProjectionMatrix === 'function' ) {

			camera.updateProjectionMatrix();

		}

	}

	// 2. Optical radial distortion, lateral CA, and veiling bloom (LensEffectsNode)
	if ( lensEffects && profile.lensEffects ) {

		const le = profile.lensEffects;

		_setUniformScalar( lensEffects, 'distortion', le.distortion );
		_setUniformScalar( lensEffects, 'distortionCubic', le.distortionCubic );
		_setUniformScalar( lensEffects, 'chromaticAberration', le.chromaticAberration );
		_setUniformScalar( lensEffects, 'bloomStrength', le.bloomStrength );
		_setUniformScalar( lensEffects, 'bloomThreshold', le.bloomThreshold );
		_setUniformScalar( lensEffects, 'bloomRadius', le.bloomRadius );

	}

	// 3. Anamorphic streak flare & optical ghosting (AnamorphicFlareNode)
	if ( anamorphicFlare && profile.anamorphicFlare ) {

		const af = profile.anamorphicFlare;

		_setUniformScalar( anamorphicFlare, 'intensity', af.intensity );
		_setUniformScalar( anamorphicFlare, 'stretch', af.stretch );
		_setUniformVec3( anamorphicFlare, 'streakTint', af.streakTint );
		_setUniformScalar( anamorphicFlare, 'threshold', af.threshold );
		_setUniformScalar( anamorphicFlare, 'ghostIntensity', af.ghostIntensity );

	}

	// 4. Physical Vogel-spiral bokeh depth-of-field (BokehDoFNode)
	if ( bokehDoF ) {

		if ( camera && typeof bokehDoF.syncCamera === 'function' ) {

			bokehDoF.syncCamera( camera );

		}

		if ( ! camera && profile.focalLength !== undefined ) {

			_setUniformScalar( bokehDoF, 'focalLength', profile.focalLength );

		}

		if ( ( ! camera || ! ( 'fStop' in camera ) ) && effectiveFStop !== undefined ) {

			_setUniformScalar( bokehDoF, 'fStop', effectiveFStop );

		}

		if ( profile.bokeh ) {

			_setUniformScalar( bokehDoF, 'bokehGain', profile.bokeh.bokehGain );
			_setUniformScalar( bokehDoF, 'bokehThreshold', profile.bokeh.bokehThreshold );
			_setUniformScalar( bokehDoF, 'maxBlurRadius', profile.bokeh.maxBlurRadius );

		}

	}

	// 5. Subtle optical glass coating tint (CinePostNode slope/gain & saturation)
	if ( cinePost && profile.coating && opts.applyCoating !== false ) {

		const coating = profile.coating;
		const rgbKey = ( 'gain' in cinePost && cinePost.gain !== undefined && cinePost.gain !== null )
			? 'gain'
			: 'slope';
		const shouldBlend = opts.blendCoating === true || opts.coatingMode === 'multiply';

		if ( shouldBlend ) {

			_mulUniformVec3( cinePost, rgbKey, coating.gain );
			_mulUniformScalar( cinePost, 'saturation', coating.saturation );

		} else {

			_setUniformVec3( cinePost, rgbKey, coating.gain );
			_setUniformScalar( cinePost, 'saturation', coating.saturation );

		}

	}

	// 6. Offline multi-sample accumulator bokeh iris & anamorphic squeeze
	if ( accumulator ) {

		if ( profile.apertureBlades !== undefined ) {

			accumulator.apertureBlades = profile.apertureBlades;

		}

		if ( profile.anamorphicSqueeze !== undefined ) {

			accumulator.anamorphicSqueeze = profile.anamorphicSqueeze;

		}

		if ( profile.apertureRotation !== undefined && 'apertureRotation' in accumulator ) {

			accumulator.apertureRotation = profile.apertureRotation;

		}

	}

	return profile;

}

export {
	CINEMA_LENS_PROFILES,
	listCinemaLenses,
	getCinemaLensProfile,
	applyCinemaLens
};
