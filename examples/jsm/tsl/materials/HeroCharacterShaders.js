/**
 * Hero Character WebGPU TSL Shaders: Kajiya-Kay / Marschner Anisotropic Hair &
 * Pixar / UE5 MetaHuman–Style Expressive Anatomical Eyes.
 *
 * - {@link createAnisotropicHairMaterial}: Dual-lobe shifted Kajiya-Kay / Marschner
 *   anisotropic hair shader along the strand V-axis (`bitangentView`) featuring a
 *   crisp primary glossy angel-ring band, warm shifted secondary internal-scatter sheen,
 *   root-to-tip ambient occlusion darkening, and procedural UV strand-grain jitter.
 * - {@link createExpressiveEyeMaterial}: Procedural UV-space anatomical eye shader
 *   with radial iris stroma fiber rings, dual-tone inner/outer iris gradient, warm
 *   collarette & Pixar lower-iris caustic bounce, crisp dark limbal ring, live
 *   `pupilRadius` dilation uniform, subtle sclera edge vascular tinting, and twin
 *   corneal specular catchlights.
 * - {@link buildExpressiveEyePair}: Paired left/right eyeball `Group` with azimuthal
 *   front-hemisphere UVs, physiological binocular `lookAtTarget( vec3 )`, live
 *   `setPupilDilation( v )`, and leak-free `dispose()`.
 *
 * Strictly uses repeated squaring multiplications with zero exponential power calls
 * so WGSL compilation is guaranteed NaN-free across all WebGPU hardware backends.
 *
 * @module HeroCharacterShaders
 */

import {
	Color,
	FrontSide,
	Group,
	MathUtils,
	Matrix4,
	Mesh,
	MeshStandardNodeMaterial,
	SphereGeometry,
	Vector2,
	Vector3
} from 'three/webgpu';
import {
	Fn,
	atan,
	bitangentView,
	clamp,
	cos,
	dot,
	float,
	floor,
	fract,
	max,
	mix,
	normalView,
	positionViewDirection,
	select,
	sin,
	smoothstep,
	sqrt,
	uniform,
	uv,
	vec2,
	vec3
} from 'three/tsl';

// Module-scoped scratch objects for zero-allocation binocular gaze updates
const _mEyeParentInv = /*@__PURE__*/ new Matrix4();
const _vTargetWorld = /*@__PURE__*/ new Vector3();
const _vTargetLocal = /*@__PURE__*/ new Vector3();
const _vEyeDir = /*@__PURE__*/ new Vector3();

/**
 * Recursively freezes a plain object or array.
 *
 * @private
 * @param {any} value - Value to deep-freeze.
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
 * Wraps a scalar in a live `UniformNode<float>` or returns an existing TSL `Node`.
 *
 * @private
 * @param {any} value - Scalar number or node.
 * @param {number} fallback - Default scalar value.
 * @return {Node<float>} Float uniform or node.
 */
function _toFloatUniform( value, fallback ) {

	if ( value && value.isNode ) return value;

	return uniform( Number.isFinite( value ) ? value : fallback );

}

/**
 * Resolves a color hex, CSS string, `[ r, g, b ]` array, `Vector3`, or `Color`
 * into a fresh Three.js `Color`.
 *
 * @private
 * @param {any} value - Color input.
 * @param {number} fallbackHex - Fallback sRGB hex integer.
 * @return {Color} Resolved `Color`.
 */
function _resolveColor( value, fallbackHex ) {

	const c = new Color();

	if ( value === undefined || value === null ) {

		c.setHex( fallbackHex );

	} else if ( value.isColor ) {

		c.copy( value );

	} else if ( Array.isArray( value ) && value.length >= 3 ) {

		c.setRGB(
			Number.isFinite( value[ 0 ] ) ? value[ 0 ] : 0.5,
			Number.isFinite( value[ 1 ] ) ? value[ 1 ] : 0.5,
			Number.isFinite( value[ 2 ] ) ? value[ 2 ] : 0.5
		);

	} else if ( value.isVector3 ) {

		c.setRGB( value.x, value.y, value.z );

	} else {

		c.set( value );

	}

	return c;

}

/**
 * Wraps a color input into a live `UniformNode<color>` or returns an existing TSL `Node`.
 *
 * @private
 * @param {any} value - Color input or node.
 * @param {number} fallbackHex - Fallback sRGB hex integer.
 * @return {Node<vec3>} Color uniform or node.
 */
function _toColorUniform( value, fallbackHex ) {

	if ( value && value.isNode ) return value;

	return uniform( _resolveColor( value, fallbackHex ) );

}

/**
 * Wraps a 2D vector input into a live `UniformNode<vec2>` or returns an existing TSL `Node`.
 *
 * @private
 * @param {any} value - Vector2, `[ x, y ]`, `{ x, y }`, or TSL node.
 * @param {number} fx - Default X.
 * @param {number} fy - Default Y.
 * @return {Node<vec2>} Vector2 uniform or node.
 */
function _toVec2Uniform( value, fx, fy ) {

	if ( value && value.isNode ) return value;

	const v = new Vector2( fx, fy );

	if ( value && value.isVector2 ) {

		v.copy( value );

	} else if ( Array.isArray( value ) && value.length >= 2 ) {

		v.set(
			Number.isFinite( value[ 0 ] ) ? value[ 0 ] : fx,
			Number.isFinite( value[ 1 ] ) ? value[ 1 ] : fy
		);

	} else if ( value && typeof value === 'object' && 'x' in value ) {

		v.set(
			Number.isFinite( value.x ) ? value.x : fx,
			Number.isFinite( value.y ) ? value.y : fy
		);

	}

	return uniform( v );

}

/**
 * Wraps a 3D vector input into a live `UniformNode<vec3>` or returns an existing TSL `Node`.
 *
 * @private
 * @param {any} value - Vector3, `[ x, y, z ]`, `{ x, y, z }`, or TSL node.
 * @param {number} fx - Default X.
 * @param {number} fy - Default Y.
 * @param {number} fz - Default Z.
 * @return {Node<vec3>} Vector3 uniform or node.
 */
function _toVec3Uniform( value, fx, fy, fz ) {

	if ( value && value.isNode ) return value;

	const v = new Vector3( fx, fy, fz );

	if ( value && value.isVector3 ) {

		v.copy( value );

	} else if ( Array.isArray( value ) && value.length >= 3 ) {

		v.set(
			Number.isFinite( value[ 0 ] ) ? value[ 0 ] : fx,
			Number.isFinite( value[ 1 ] ) ? value[ 1 ] : fy,
			Number.isFinite( value[ 2 ] ) ? value[ 2 ] : fz
		);

	} else if ( value && typeof value === 'object' && 'x' in value ) {

		v.set(
			Number.isFinite( value.x ) ? value.x : fx,
			Number.isFinite( value.y ) ? value.y : fy,
			Number.isFinite( value.z ) ? value.z : fz
		);

	}

	return uniform( v );

}

/**
 * NaN-safe 3D vector normalization with guaranteed unit fallback.
 *
 * @private
 * @param {Node<vec3>} v - Input vector.
 * @param {Node<vec3>} fallback - Unit fallback vector.
 * @return {Node<vec3>} Normalized vector.
 */
const _safeNormalize3 = /*@__PURE__*/ Fn( ( [ v, fallback ] ) => {

	const lenSq = dot( v, v ).toConst();
	return select( lenSq.greaterThan( 1e-8 ), v.div( sqrt( max( lenSq, float( 1e-8 ) ) ) ), fallback );

}, { v: 'vec3', fallback: 'vec3', return: 'vec3' } );

/**
 * Deterministic 2D hash-without-sine returning a uniform scalar in `[ 0, 1 )`.
 *
 * @private
 * @param {Node<vec2>} p - 2D integer lattice coordinate.
 * @return {Node<float>} Deterministic hash in `[ 0, 1 )`.
 */
const _hash21 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const q = fract( vec3( p.x, p.y, p.x ).mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( q, q.yzx.add( vec3( 33.33 ) ) );
	q.addAssign( vec3( d ) );
	return fract( q.x.add( q.y ).mul( q.z ) );

}, { p: 'vec2', return: 'float' } );

/**
 * Smooth 2D quintic value noise in `[ 0, 1 ]` with zero textures and zero exponential calls.
 *
 * @private
 * @param {Node<vec2>} p - 2D sample coordinate.
 * @return {Node<float>} Smooth noise value in `[ 0, 1 ]`.
 */
const _valueNoise2D = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const i = floor( p ).toConst();
	const f = fract( p ).toConst();
	const u = f.mul( f ).mul( f ).mul( f.mul( f.mul( 6.0 ).sub( 15.0 ) ).add( 10.0 ) ).toConst();

	const a = _hash21( i );
	const b = _hash21( i.add( vec2( 1.0, 0.0 ) ) );
	const c = _hash21( i.add( vec2( 0.0, 1.0 ) ) );
	const d = _hash21( i.add( vec2( 1.0, 1.0 ) ) );

	return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );

}, { p: 'vec2', return: 'float' } );

/**
 * Deeply frozen catalog of 5 hero anisotropic hair shader presets calibrated for
 * anime, Pixar, and cinematic character look-dev.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const HAIR_SHADER_PRESETS = /*@__PURE__*/ _deepFreeze( {

	ANIME_JET_BLACK: {
		name: 'ANIME_JET_BLACK',
		label: 'Anime Jet Black',
		baseColor: 0x131622,
		rootColor: 0x07080e,
		tipColor: 0x262c44,
		primarySpecularColor: 0xc2d4ff,
		secondarySpecularColor: 0x5268bd,
		primaryShift: - 0.08,
		secondaryShift: 0.16,
		primaryIntensity: 0.40,
		secondaryIntensity: 0.18,
		primarySharpness: 0.78,
		secondarySharpness: 0.50,
		roughness: 0.40,
		strandScale: 34.0,
		shiftNoiseStrength: 0.16,
		rootAoStrength: 0.50,
		rimSheen: 0.20
	},

	GOLDEN_SUNSET: {
		name: 'GOLDEN_SUNSET',
		label: 'Golden Sunset',
		baseColor: 0xc88928,
		rootColor: 0x6e3f0e,
		tipColor: 0xedb84e,
		primarySpecularColor: 0xffefc8,
		secondarySpecularColor: 0xe68428,
		primaryShift: - 0.06,
		secondaryShift: 0.18,
		primaryIntensity: 0.38,
		secondaryIntensity: 0.22,
		primarySharpness: 0.72,
		secondarySharpness: 0.46,
		roughness: 0.41,
		strandScale: 30.0,
		shiftNoiseStrength: 0.18,
		rootAoStrength: 0.44,
		rimSheen: 0.22
	},

	CRIMSON_HERO: {
		name: 'CRIMSON_HERO',
		label: 'Crimson Hero',
		baseColor: 0x8f1422,
		rootColor: 0x3b060d,
		tipColor: 0xc72838,
		primarySpecularColor: 0xffc9d0,
		secondarySpecularColor: 0xd9382e,
		primaryShift: - 0.07,
		secondaryShift: 0.17,
		primaryIntensity: 0.38,
		secondaryIntensity: 0.22,
		primarySharpness: 0.75,
		secondarySharpness: 0.48,
		roughness: 0.42,
		strandScale: 32.0,
		shiftNoiseStrength: 0.17,
		rootAoStrength: 0.48,
		rimSheen: 0.21
	},

	CHESTNUT_PIXAR: {
		name: 'CHESTNUT_PIXAR',
		label: 'Chestnut Pixar',
		baseColor: 0x4d2817,
		rootColor: 0x220f08,
		tipColor: 0x784227,
		primarySpecularColor: 0xf5ddc4,
		secondarySpecularColor: 0xb55c32,
		primaryShift: - 0.09,
		secondaryShift: 0.15,
		primaryIntensity: 0.35,
		secondaryIntensity: 0.20,
		primarySharpness: 0.64,
		secondarySharpness: 0.42,
		roughness: 0.45,
		strandScale: 36.0,
		shiftNoiseStrength: 0.20,
		rootAoStrength: 0.46,
		rimSheen: 0.18
	},

	SILVER_MYSTIC: {
		name: 'SILVER_MYSTIC',
		label: 'Silver Mystic',
		baseColor: 0xadb8ca,
		rootColor: 0x5c6982,
		tipColor: 0xdbe5f7,
		primarySpecularColor: 0xf4f8ff,
		secondarySpecularColor: 0x8eaaf5,
		primaryShift: - 0.06,
		secondaryShift: 0.16,
		primaryIntensity: 0.42,
		secondaryIntensity: 0.19,
		primarySharpness: 0.78,
		secondarySharpness: 0.48,
		roughness: 0.39,
		strandScale: 28.0,
		shiftNoiseStrength: 0.15,
		rootAoStrength: 0.44,
		rimSheen: 0.24
	}

} );

/**
 * Deeply frozen catalog of 5 Pixar / UE5 MetaHuman–style expressive anatomical eye presets.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const EYE_SHADER_PRESETS = /*@__PURE__*/ _deepFreeze( {

	WARM_AMBER: {
		name: 'WARM_AMBER',
		label: 'Warm Amber',
		irisInnerColor: 0xf4ad34,
		irisOuterColor: 0x8f4312,
		limbalColor: 0x2a1106,
		scleraColor: 0xfbf8f4,
		scleraEdgeColor: 0xd9c2bc,
		pupilRadius: 0.145,
		irisRadius: 0.345,
		limbalWidth: 0.048,
		fiberIntensity: 0.44,
		causticIntensity: 0.52,
		upperShadow: 0.34,
		scleraTintStrength: 0.58,
		catchlightIntensity: 1.60,
		catchlightSize: 0.056
	},

	OCEAN_BLUE: {
		name: 'OCEAN_BLUE',
		label: 'Ocean Blue',
		irisInnerColor: 0x54ccf5,
		irisOuterColor: 0x164a8c,
		limbalColor: 0x081b3b,
		scleraColor: 0xf8fbff,
		scleraEdgeColor: 0xcfd2dc,
		pupilRadius: 0.140,
		irisRadius: 0.348,
		limbalWidth: 0.050,
		fiberIntensity: 0.48,
		causticIntensity: 0.58,
		upperShadow: 0.32,
		scleraTintStrength: 0.52,
		catchlightIntensity: 1.68,
		catchlightSize: 0.058
	},

	EMERALD_BRIGHT: {
		name: 'EMERALD_BRIGHT',
		label: 'Emerald Bright',
		irisInnerColor: 0x7ae37d,
		irisOuterColor: 0x146844,
		limbalColor: 0x072619,
		scleraColor: 0xfafcf9,
		scleraEdgeColor: 0xd3cbc7,
		pupilRadius: 0.142,
		irisRadius: 0.348,
		limbalWidth: 0.050,
		fiberIntensity: 0.46,
		causticIntensity: 0.55,
		upperShadow: 0.33,
		scleraTintStrength: 0.54,
		catchlightIntensity: 1.64,
		catchlightSize: 0.058
	},

	CRIMSON_ANIME: {
		name: 'CRIMSON_ANIME',
		label: 'Crimson Anime',
		irisInnerColor: 0xff5c6c,
		irisOuterColor: 0x8f0d24,
		limbalColor: 0x29030b,
		scleraColor: 0xfcfafb,
		scleraEdgeColor: 0xdac7cd,
		pupilRadius: 0.152,
		irisRadius: 0.368,
		limbalWidth: 0.056,
		fiberIntensity: 0.52,
		causticIntensity: 0.65,
		upperShadow: 0.36,
		scleraTintStrength: 0.48,
		catchlightIntensity: 1.85,
		catchlightSize: 0.064
	},

	HAZEL_PIXAR: {
		name: 'HAZEL_PIXAR',
		label: 'Hazel Pixar',
		irisInnerColor: 0xdca748,
		irisOuterColor: 0x3b643c,
		limbalColor: 0x1a2618,
		scleraColor: 0xfbf9f6,
		scleraEdgeColor: 0xd9c6bf,
		pupilRadius: 0.142,
		irisRadius: 0.342,
		limbalWidth: 0.046,
		fiberIntensity: 0.45,
		causticIntensity: 0.50,
		upperShadow: 0.34,
		scleraTintStrength: 0.56,
		catchlightIntensity: 1.56,
		catchlightSize: 0.056
	}

} );

/**
 * Resolves a preset string, preset object, or options bag against a preset dictionary.
 *
 * @private
 * @param {Object} catalog - Preset dictionary (`HAIR_SHADER_PRESETS` or `EYE_SHADER_PRESETS`).
 * @param {string} defaultKey - Fallback canonical key.
 * @param {(string|Object)} [options={}] - Preset name, preset object, or options object.
 * @param {Object} [presetOverrides] - Optional overrides when `options` is a string.
 * @return {{presetKey: string, merged: Object}} Resolved preset key and merged option bag.
 */
function _resolvePresetOptions( catalog, defaultKey, options = {}, presetOverrides = undefined ) {

	if ( typeof options === 'string' ) {

		const key = options.trim().toUpperCase();
		const preset = catalog[ key ] || catalog[ defaultKey ];
		return {
			presetKey: preset.name,
			merged: { ...preset, ...( presetOverrides || {} ) }
		};

	}

	const opts = options || {};
	let presetKey = defaultKey;

	if ( typeof opts.preset === 'string' ) {

		const candidate = opts.preset.trim().toUpperCase();
		if ( catalog[ candidate ] ) presetKey = candidate;

	} else if ( opts.preset && typeof opts.preset === 'object' && typeof opts.preset.name === 'string' && catalog[ opts.preset.name ] ) {

		presetKey = opts.preset.name;

	} else if ( typeof opts.name === 'string' && catalog[ opts.name ] ) {

		presetKey = opts.name;

	}

	return {
		presetKey,
		merged: { ...catalog[ presetKey ], ...opts }
	};

}

/**
 * Creates a WebGPU `MeshStandardNodeMaterial` implementing **Kajiya-Kay / Marschner
 * dual-lobe shifted anisotropic hair specular** along the strand V-axis (`bitangentView`).
 *
 * Features:
 * - Crisp primary glossy specular band (`R` lobe shifted toward roots)
 * - Warm color-tinted secondary internal-scatter sheen (`TRT` lobe shifted toward tips)
 * - Procedural UV strand-grain micro-variation breaking up tangent shifts organically
 * - Root-to-tip gradient and subtle scalp-root ambient occlusion darkening
 * - Pure repeated-squaring specular exponents (strictly zero `pow()` calls)
 * - Live mutable uniforms exposed on `material.userData.hairUniforms`
 *
 * @param {(Object|string)} [options={}] - Hair shader options or preset name from {@link HAIR_SHADER_PRESETS}.
 * @param {Object} [presetOverrides] - Optional overrides when the first argument is a preset name string.
 * @return {MeshStandardNodeMaterial} Configured WebGPU anisotropic hair material.
 */
export function createAnisotropicHairMaterial( options = {}, presetOverrides = undefined ) {

	const { presetKey, merged } = _resolvePresetOptions(
		HAIR_SHADER_PRESETS,
		'CHESTNUT_PIXAR',
		options,
		presetOverrides
	);

	const baseColorInput = merged.baseColor !== undefined ? merged.baseColor : merged.color;
	const baseColor = _toColorUniform( baseColorInput, 0x4d2817 );
	const rootColor = _toColorUniform( merged.rootColor, 0x220f08 );
	const tipColor = _toColorUniform( merged.tipColor, 0x784227 );
	const primarySpecularColor = _toColorUniform( merged.primarySpecularColor, 0xf5ddc4 );
	const secondarySpecularColor = _toColorUniform( merged.secondarySpecularColor, 0xb55c32 );

	const primaryShift = _toFloatUniform( merged.primaryShift, - 0.08 );
	const secondaryShift = _toFloatUniform( merged.secondaryShift, 0.16 );
	const primaryIntensity = _toFloatUniform( merged.primaryIntensity, 0.38 );
	const secondaryIntensity = _toFloatUniform( merged.secondaryIntensity, 0.20 );
	const primarySharpness = _toFloatUniform( merged.primarySharpness, 0.72 );
	const secondarySharpness = _toFloatUniform( merged.secondarySharpness, 0.46 );
	const roughness = _toFloatUniform( merged.roughness, 0.42 );
	const strandScale = _toFloatUniform( merged.strandScale, 32.0 );
	const shiftNoiseStrength = _toFloatUniform( merged.shiftNoiseStrength, 0.18 );
	const rootAoStrength = _toFloatUniform( merged.rootAoStrength, 0.46 );
	const rimSheen = _toFloatUniform( merged.rimSheen, 0.20 );
	const lightDirection = _toVec3Uniform( merged.lightDirection, 0.35, 0.78, 0.52 );

	// UV layout from StylizedHairBuilder: u around lock width, v strictly 0 (root) -> 1 (tip)
	const hairUv = uv();
	const uCoord = hairUv.x;
	const vCoord = clamp( hairUv.y, float( 0.0 ), float( 1.0 ) );

	// Procedural combed hair strand micro-grain in UV space (zero textures)
	const grainFine = _valueNoise2D( vec2( uCoord.mul( strandScale ), vCoord.mul( 3.2 ) ) );
	const grainCoarse = _valueNoise2D( vec2( uCoord.mul( strandScale.mul( 0.38 ) ).add( 7.1 ), vCoord.mul( 1.6 ) ) );
	const grain = mix( grainFine, grainCoarse, float( 0.35 ) );

	// Root-to-tip natural pigment gradient & scalp-root ambient occlusion darkening
	const rootBlend = smoothstep( float( 0.0 ), float( 0.30 ), vCoord );
	const tipBlend = smoothstep( float( 0.42 ), float( 1.0 ), vCoord );
	const rootToBase = mix( rootColor, baseColor, rootBlend );
	const gradAlbedo = mix( rootToBase, tipColor, tipBlend.mul( 0.72 ) );
	const fiberMod = float( 0.88 ).add( grain.mul( 0.24 ) );
	const rootAo = mix( float( 1.0 ).sub( clamp( rootAoStrength, float( 0.0 ), float( 0.9 ) ) ), float( 1.0 ), smoothstep( float( 0.0 ), float( 0.34 ), vCoord ) );

	const colorNode = gradAlbedo.mul( fiberMod ).mul( rootAo );

	// View-space orthonormal hair tangent frame (T flows strictly root-to-tip along +V)
	const N = _safeNormalize3( normalView, vec3( 0.0, 0.0, 1.0 ) );
	const V = _safeNormalize3( positionViewDirection, vec3( 0.0, 0.0, 1.0 ) );
	const rawT = _safeNormalize3( bitangentView, vec3( 0.0, - 1.0, 0.0 ) );
	const T = _safeNormalize3( rawT.sub( N.mul( dot( rawT, N ) ) ), rawT );

	const L = _safeNormalize3( lightDirection, vec3( 0.35, 0.78, 0.52 ) );
	const H = _safeNormalize3( L.add( V ), vec3( 0.0, 0.0, 1.0 ) );

	// Scheuermann tangent-shift micro-jitter breaking the angel-ring into fine fibers
	const shiftJitter = grain.sub( 0.5 ).mul( shiftNoiseStrength );
	const T1 = _safeNormalize3( T.add( N.mul( primaryShift.add( shiftJitter ) ) ), T );
	const T2 = _safeNormalize3( T.add( N.mul( secondaryShift.add( shiftJitter.mul( 1.35 ) ) ) ), T );

	// Primary Kajiya-Kay glossy lobe (R): repeated squaring s2 -> s4 -> s8 -> s16 -> s32 -> s64
	const dotT1H = clamp( dot( T1, H ), float( - 0.9999 ), float( 0.9999 ) );
	const sinT1H = sqrt( max( float( 1.0 ).sub( dotT1H.mul( dotT1H ) ), float( 0.0 ) ) );
	const atten1 = smoothstep( float( - 1.0 ), float( 0.0 ), dotT1H );
	const p2 = sinT1H.mul( sinT1H );
	const p4 = p2.mul( p2 );
	const p8 = p4.mul( p4 );
	const p16 = p8.mul( p8 );
	const p32 = p16.mul( p16 );
	const p64 = p32.mul( p32 );
	const specPrimary = mix( p32, p64, clamp( primarySharpness, float( 0.0 ), float( 1.0 ) ) ).mul( atten1 );

	// Secondary shifted Marschner-inspired colored sheen (TRT): broader s8..s16 lobe
	const dotT2H = clamp( dot( T2, H ), float( - 0.9999 ), float( 0.9999 ) );
	const sinT2H = sqrt( max( float( 1.0 ).sub( dotT2H.mul( dotT2H ) ), float( 0.0 ) ) );
	const atten2 = smoothstep( float( - 1.0 ), float( 0.0 ), dotT2H );
	const q2 = sinT2H.mul( sinT2H );
	const q4 = q2.mul( q2 );
	const q8 = q4.mul( q4 );
	const q16 = q8.mul( q8 );
	const specSecondary = mix( q8, q16, clamp( secondarySharpness, float( 0.0 ), float( 1.0 ) ) ).mul( atten2 );

	// Soft wrap illumination gate so shadow-side clumps stay grounded while sunlit crowns gleam
	const ndotlWrap = clamp( dot( N, L ).mul( 0.72 ).add( 0.32 ), float( 0.0 ), float( 1.0 ) );

	// Pure multiplication 4th-order Fresnel backlit halo rim
	const ndotv = clamp( dot( N, V ), float( 0.0 ), float( 1.0 ) );
	const om = float( 1.0 ).sub( ndotv );
	const om2 = om.mul( om );
	const om4 = om2.mul( om2 );
	const rimColor = mix( gradAlbedo, secondarySpecularColor, float( 0.62 ) );
	const rimContrib = rimColor.mul( om4 ).mul( rimSheen ).mul( rootAo );

	const primaryContrib = primarySpecularColor.mul( specPrimary ).mul( primaryIntensity ).mul( ndotlWrap );
	const secondaryContrib = secondarySpecularColor.mul( specSecondary ).mul( secondaryIntensity ).mul( ndotlWrap )
		.mul( float( 0.72 ).add( grain.mul( 0.48 ) ) );

	// Clamp additive HDR sheen so hair preserves rich saturation under strong daylight + envMap
	const rawEmissive = primaryContrib.add( secondaryContrib ).mul( rootAo ).add( rimContrib );
	const emissiveNode = clamp( rawEmissive, vec3( 0.0 ), vec3( 0.85 ) );
	const roughnessNode = clamp( roughness.add( float( 0.5 ).sub( grain ).mul( 0.14 ) ), float( 0.12 ), float( 0.95 ) );

	const material = new MeshStandardNodeMaterial( {
		side: merged.side !== undefined ? merged.side : FrontSide
	} );
	material.name = merged.name || `AnisotropicHair_${ presetKey }`;
	material.colorNode = colorNode;
	material.emissiveNode = emissiveNode;
	material.roughnessNode = roughnessNode;
	material.metalnessNode = float( 0.0 );

	material.userData.preset = presetKey;
	material.userData.role = 'hair';
	material.userData.hairUniforms = {
		baseColor,
		rootColor,
		tipColor,
		primarySpecularColor,
		secondarySpecularColor,
		primaryShift,
		secondaryShift,
		primaryIntensity,
		secondaryIntensity,
		primarySharpness,
		secondarySharpness,
		roughness,
		strandScale,
		shiftNoiseStrength,
		rootAoStrength,
		rimSheen,
		lightDirection
	};

	return material;

}

/**
 * Creates a WebGPU `MeshStandardNodeMaterial` implementing a **Pixar / UE5 MetaHuman–style
 * anatomical eye shader** purely in procedural UV space.
 *
 * Features:
 * - Polar radial iris stroma fiber rings, organic spokes & collarette band
 * - Rich dual-tone inner/outer iris gradient with Pixar lower-iris internal caustic bounce
 * - Crisp dark limbal ring framing the iris-sclera boundary
 * - Live adjustable `pupilRadius` uniform (`mat.userData.eyeUniforms.pupilRadius`)
 * - Soft sclera edge vascular shading & gentle upper-eyelid occlusion shadow
 * - Twin crisp corneal specular catchlights & pure-multiplication Fresnel wet sheen
 * - Strictly zero `pow()` calls
 *
 * @param {(Object|string)} [options={}] - Eye shader options or preset name from {@link EYE_SHADER_PRESETS}.
 * @param {Object} [presetOverrides] - Optional overrides when the first argument is a preset name string.
 * @return {MeshStandardNodeMaterial} Configured WebGPU expressive anatomical eye material.
 */
export function createExpressiveEyeMaterial( options = {}, presetOverrides = undefined ) {

	const { presetKey, merged } = _resolvePresetOptions(
		EYE_SHADER_PRESETS,
		'WARM_AMBER',
		options,
		presetOverrides
	);

	const irisInnerColor = _toColorUniform( merged.irisInnerColor, 0xf4ad34 );
	const irisOuterColor = _toColorUniform( merged.irisOuterColor, 0x8f4312 );
	const limbalColor = _toColorUniform( merged.limbalColor, 0x2a1106 );
	const scleraColor = _toColorUniform( merged.scleraColor, 0xfbf8f4 );
	const scleraEdgeColor = _toColorUniform( merged.scleraEdgeColor, 0xd9c2bc );

	const pupilRadius = _toFloatUniform( merged.pupilRadius, 0.145 );
	const irisRadius = _toFloatUniform( merged.irisRadius, 0.345 );
	const limbalWidth = _toFloatUniform( merged.limbalWidth, 0.048 );
	const fiberIntensity = _toFloatUniform( merged.fiberIntensity, 0.44 );
	const causticIntensity = _toFloatUniform( merged.causticIntensity, 0.52 );
	const upperShadow = _toFloatUniform( merged.upperShadow, 0.34 );
	const scleraTintStrength = _toFloatUniform( merged.scleraTintStrength, 0.58 );
	const catchlightIntensity = _toFloatUniform( merged.catchlightIntensity, 1.60 );
	const catchlightSize = _toFloatUniform( merged.catchlightSize, 0.056 );
	const catchlightOffset1 = _toVec2Uniform( merged.catchlightOffset1, 0.115, 0.125 );
	const catchlightOffset2 = _toVec2Uniform( merged.catchlightOffset2, - 0.105, - 0.095 );
	const uvScale = _toVec2Uniform( merged.uvScale, 1.0, 1.0 );

	// Centered procedural polar UV coordinates (origin at (0.5, 0.5) facing +Z on eye spheres)
	const eyeUv = uv();
	const centered = eyeUv.sub( vec2( 0.5, 0.5 ) ).mul( uvScale );
	const rSq = dot( centered, centered );
	const r = sqrt( max( rSq, float( 1e-8 ) ) );

	// Guard atan2(0, 0) singularity at exact pupil center
	const safeX = select( centered.x.abs().add( centered.y.abs() ).greaterThan( 1e-5 ), centered.x, float( 1e-5 ) );
	const theta = atan( centered.y, safeX );

	// Clamp pupil safely inside iris boundary
	const safeIrisR = max( irisRadius, float( 0.12 ) );
	const safePupilR = clamp( pupilRadius, float( 0.03 ), safeIrisR.mul( 0.82 ) );

	// Normalized radial coordinate inside the iris ring [ 0 (pupil edge) -> 1 (limbal edge) ]
	const irisSpan = max( safeIrisR.sub( safePupilR ), float( 0.04 ) );
	const irisT = clamp( r.sub( safePupilR ).div( irisSpan ), float( 0.0 ), float( 1.0 ) );

	// Multi-harmonic radial iris stroma fibers + concentric collagen fiber rings
	const spokeA = sin( theta.mul( 28.0 ).add( sin( theta.mul( 7.0 ) ).mul( 1.6 ) ) ).mul( 0.5 ).add( 0.5 );
	const spokeB = sin( theta.mul( 53.0 ).sub( irisT.mul( 5.5 ) ).add( 1.3 ) ).mul( 0.5 ).add( 0.5 );
	const spokeFine = cos( theta.mul( 89.0 ).add( irisT.mul( 3.0 ) ) ).mul( 0.5 ).add( 0.5 );
	const stromaNoise = _valueNoise2D( vec2( theta.mul( 5.5 ).add( 12.0 ), irisT.mul( 7.0 ).add( 3.0 ) ) );

	// Concentric collarette ring around inner iris third (signature UE5 MetaHuman / Pixar detail)
	const collaretteDist = irisT.sub( 0.28 ).abs();
	const collaretteBand = float( 1.0 ).sub( smoothstep( float( 0.0 ), float( 0.22 ), collaretteDist ) );
	const concentricRing = sin( irisT.mul( 18.0 ).add( stromaNoise.mul( 2.4 ) ) ).mul( 0.5 ).add( 0.5 );

	const fiberPattern = spokeA.mul( 0.44 ).add( spokeB.mul( 0.30 ) ).add( spokeFine.mul( 0.14 ) ).add( concentricRing.mul( 0.12 ) );
	const cryptDarkening = float( 0.76 ).add( stromaNoise.mul( 0.36 ) );

	// Rich dual-tone inner-to-outer iris gradient modulated by stroma fibers & collarette warmth
	const irisGradT = smoothstep( float( 0.04 ), float( 0.92 ), irisT );
	const baseIris = mix( irisInnerColor, irisOuterColor, irisGradT );
	const fiberLift = float( 1.0 ).sub( fiberIntensity.mul( 0.45 ) ).add( fiberPattern.mul( fiberIntensity ) );
	const collaretteGlow = mix( baseIris, irisInnerColor.mul( 1.28 ), collaretteBand.mul( 0.38 ) );
	const texturedIris = collaretteGlow.mul( fiberLift ).mul( cryptDarkening );

	// Pixar lower-iris internal refracted caustic crescent (brings instant warmth & soul!)
	const lowerCrescentY = clamp( centered.y.negate().div( safeIrisR ), float( 0.0 ), float( 1.0 ) );
	const lowerRadialBand = smoothstep( float( 0.15 ), float( 0.55 ), irisT )
		.mul( float( 1.0 ).sub( smoothstep( float( 0.72 ), float( 1.0 ), irisT ) ) );
	const causticMask = lowerCrescentY.mul( lowerCrescentY ).mul( lowerRadialBand );
	const causticColor = mix( irisInnerColor, vec3( 1.0, 0.96, 0.84 ), float( 0.35 ) );

	// Subtle upper-eyelid occlusion shadow across top hemisphere of iris & upper sclera
	const upperGrad = smoothstep( float( - 0.05 ), safeIrisR.mul( 1.15 ), centered.y );
	const lidShadow = float( 1.0 ).sub( upperGrad.mul( clamp( upperShadow, float( 0.0 ), float( 0.75 ) ) ) );

	const litIris = texturedIris.add( causticColor.mul( causticMask ).mul( causticIntensity ) ).mul( lidShadow );

	// Crisp dark limbal ring framing outer iris boundary
	const limbalInner = max( safeIrisR.sub( limbalWidth ), safePupilR.add( 0.02 ) );
	const limbalOuter = safeIrisR.add( limbalWidth.mul( 0.32 ) );
	const limbalMask = smoothstep( limbalInner, safeIrisR.sub( limbalWidth.mul( 0.15 ) ), r )
		.mul( float( 1.0 ).sub( smoothstep( safeIrisR.sub( 0.004 ), limbalOuter, r ) ) );
	const irisWithLimbus = mix( litIris, limbalColor.mul( lidShadow ), limbalMask.mul( 0.88 ) );

	// Soft sclera with subtle vascular blush & socket occlusion toward outer eyeball edge
	const scleraEdgeT = smoothstep( safeIrisR.add( 0.04 ), safeIrisR.add( 0.42 ), r );
	const scleraVeinNoise = _valueNoise2D( vec2( theta.mul( 4.0 ).add( 3.7 ), r.mul( 9.5 ) ) );
	const scleraBlush = scleraEdgeT.mul( scleraTintStrength ).mul( float( 0.75 ).add( scleraVeinNoise.mul( 0.45 ) ) );
	const shadedSclera = mix( scleraColor, scleraEdgeColor, clamp( scleraBlush, float( 0.0 ), float( 0.92 ) ) )
		.mul( float( 1.0 ).sub( upperGrad.mul( clamp( upperShadow, float( 0.0 ), float( 0.75 ) ) ).mul( 0.42 ) ) );

	// Composite sclera -> iris+limbus -> pitch-black velvet pupil
	const insideIrisMask = float( 1.0 ).sub( smoothstep( safeIrisR.sub( 0.012 ), safeIrisR.add( 0.014 ), r ) );
	const pupilMask = float( 1.0 ).sub( smoothstep( safePupilR.sub( 0.010 ), safePupilR.add( 0.008 ), r ) );
	const pupilColor = vec3( 0.007, 0.007, 0.012 );

	const eyeSurfaceColor = mix( shadedSclera, irisWithLimbus, insideIrisMask );
	const colorNode = mix( eyeSurfaceColor, pupilColor, pupilMask );

	// Twin crisp corneal specular catchlights + gentle view-dependent wet corneal Fresnel
	const N = _safeNormalize3( normalView, vec3( 0.0, 0.0, 1.0 ) );
	const V = _safeNormalize3( positionViewDirection, vec3( 0.0, 0.0, 1.0 ) );
	const viewParallax = vec2( V.x, V.y ).mul( 0.025 );

	// Primary key catchlight (slightly elliptical crisp studio softbox sparkle)
	const d1 = centered.sub( catchlightOffset1.add( viewParallax ) ).mul( vec2( 0.88, 1.12 ) );
	const dist1 = sqrt( max( dot( d1, d1 ), float( 1e-8 ) ) );
	const catch1Size = max( catchlightSize, float( 0.012 ) );
	const catch1Core = float( 1.0 ).sub( smoothstep( catch1Size.mul( 0.52 ), catch1Size, dist1 ) );
	const catch1Halo = float( 1.0 ).sub( smoothstep( catch1Size.mul( 0.75 ), catch1Size.mul( 1.75 ), dist1 ) );

	// Secondary opposite fill catchlight (smaller jewel sparkle for immediate character life)
	const d2 = centered.sub( catchlightOffset2.add( viewParallax.mul( 0.7 ) ) );
	const dist2 = sqrt( max( dot( d2, d2 ), float( 1e-8 ) ) );
	const catch2Size = catch1Size.mul( 0.46 );
	const catch2Core = float( 1.0 ).sub( smoothstep( catch2Size.mul( 0.48 ), catch2Size, dist2 ) );

	// Confine catchlights cleanly to the wet corneal dome
	const corneaMask = float( 1.0 ).sub( smoothstep( safeIrisR.mul( 0.92 ), safeIrisR.mul( 1.18 ), r ) );
	const catchlightEnergy = catch1Core.add( catch1Halo.mul( 0.24 ) ).add( catch2Core.mul( 0.72 ) )
		.mul( catchlightIntensity )
		.mul( corneaMask );

	// Pure multiplication 5th-order Schlick corneal wet Fresnel (zero pow())
	const ndotv = clamp( dot( N, V ), float( 0.0 ), float( 1.0 ) );
	const om = float( 1.0 ).sub( ndotv );
	const om2 = om.mul( om );
	const fresnel5 = om2.mul( om2 ).mul( om );

	// Subtle iris internal luminescence + crisp white catchlights + wet Fresnel glint
	const irisSelfGlow = causticColor.mul( causticMask ).mul( causticIntensity.mul( 0.28 ) ).mul( insideIrisMask ).mul( float( 1.0 ).sub( pupilMask ) );
	const emissiveNode = vec3( 1.0, 0.99, 0.97 ).mul( catchlightEnergy )
		.add( irisSelfGlow )
		.add( vec3( 0.85, 0.92, 1.0 ).mul( fresnel5 ).mul( 0.16 ) );

	// Glossy tear-film cornea over iris/pupil, slightly softer wet sclera
	const roughnessNode = mix( float( 0.16 ), float( 0.05 ), insideIrisMask );

	const material = new MeshStandardNodeMaterial( {
		side: merged.side !== undefined ? merged.side : FrontSide
	} );
	material.name = merged.name || `ExpressiveEye_${ presetKey }`;
	material.colorNode = colorNode;
	material.emissiveNode = emissiveNode;
	material.roughnessNode = roughnessNode;
	material.metalnessNode = float( 0.0 );

	material.userData.preset = presetKey;
	material.userData.role = 'eye';
	material.userData.eyeUniforms = {
		irisInnerColor,
		irisOuterColor,
		limbalColor,
		scleraColor,
		scleraEdgeColor,
		pupilRadius,
		irisRadius,
		limbalWidth,
		fiberIntensity,
		causticIntensity,
		upperShadow,
		scleraTintStrength,
		catchlightIntensity,
		catchlightSize,
		catchlightOffset1,
		catchlightOffset2,
		uvScale
	};

	return material;

}

/**
 * Builds an eyeball `SphereGeometry` with distortion-free azimuthal-equidistant front
 * UVs centered squarely on `+Z` at `( 0.5, 0.5 )` so the procedural iris has exact
 * circular symmetry and zero polar pinching.
 *
 * @private
 * @param {number} radius - Eyeball radius in meters.
 * @param {number} [widthSegments=28] - Longitude segments.
 * @param {number} [heightSegments=20] - Latitude segments.
 * @return {SphereGeometry} Eyeball geometry with front-projected `+Z` UVs.
 */
function _createEyeSphereGeometry( radius, widthSegments = 28, heightSegments = 20 ) {

	const geo = new SphereGeometry( radius, widthSegments, heightSegments );
	const posAttr = geo.getAttribute( 'position' );
	const uvAttr = geo.getAttribute( 'uv' );
	const invR = 1 / Math.max( 1e-6, radius );

	for ( let i = 0; i < posAttr.count; i ++ ) {

		const nx = posAttr.getX( i ) * invR;
		const ny = posAttr.getY( i ) * invR;
		const nz = posAttr.getZ( i ) * invR;

		// Angular distance from front pole +Z (0 at front center, PI/2 at equator)
		const angle = Math.acos( MathUtils.clamp( nz, - 1, 1 ) );
		// Map 31 deg iris radius directly to r_uv ~= 0.345 matching EYE_SHADER_PRESETS
		const rProj = ( angle / Math.PI ) * 1.98;
		const lenXY = Math.hypot( nx, ny );

		if ( lenXY > 1e-6 ) {

			uvAttr.setXY( i, 0.5 + ( nx / lenXY ) * rProj, 0.5 + ( ny / lenXY ) * rProj );

		} else {

			uvAttr.setXY( i, 0.5, 0.5 );

		}

	}

	uvAttr.needsUpdate = true;
	return geo;

}

/**
 * Builds a paired left/right expressive anatomical eyeball `Group` powered by
 * {@link createExpressiveEyeMaterial}, ready to drop directly onto any character head.
 *
 * Returned `Group` exposes:
 * - `leftEye` (`Mesh` at `+X` facing `+Z`) and `rightEye` (`Mesh` at `-X` facing `+Z`)
 * - `material` (shared `MeshStandardNodeMaterial` with `material.userData.eyeUniforms`)
 * - `lookAtTarget( vec3 )`: converges both eyes toward a world-space target with anatomical limits
 * - `setPupilDilation( v )`: smoothly dilates pupils for normalized `v in [ 0, 1 ]`
 * - `dispose()`: cleans up owned sphere geometry and material
 *
 * @param {Object} [options={}] - Eye pair configuration (also forwards shader options to {@link createExpressiveEyeMaterial}).
 * @param {(string|Object)} [options.preset='WARM_AMBER'] - Key or preset object from {@link EYE_SHADER_PRESETS}.
 * @param {number} [options.eyeRadius=0.018] - Individual eyeball radius in meters.
 * @param {number} [options.eyeSeparation] - Center-to-center interpupillary distance (defaults to `eyeRadius * 4.2`).
 * @param {number} [options.eyeOffsetX] - Optional half-separation override (`±eyeOffsetX`).
 * @param {number} [options.maxYawDeg=32] - Maximum horizontal ocular rotation in degrees.
 * @param {number} [options.maxPitchDeg=22] - Maximum vertical ocular rotation in degrees.
 * @param {Material} [options.material] - Optional external eye material (caller-owned, not disposed).
 * @param {boolean} [options.castShadow=false] - Whether eyeballs cast shadows.
 * @param {boolean} [options.receiveShadow=true] - Whether eyeballs receive shadows.
 * @return {Group} Configured expressive eye pair `Group`.
 */
export function buildExpressiveEyePair( options = {} ) {

	const opts = options || {};
	const eyeRadius = ( typeof opts.eyeRadius === 'number' && Number.isFinite( opts.eyeRadius ) && opts.eyeRadius > 0 )
		? opts.eyeRadius
		: 0.018;
	const halfSep = ( typeof opts.eyeOffsetX === 'number' && Number.isFinite( opts.eyeOffsetX ) && opts.eyeOffsetX > 0 )
		? opts.eyeOffsetX
		: ( ( typeof opts.eyeSeparation === 'number' && Number.isFinite( opts.eyeSeparation ) && opts.eyeSeparation > 0 )
			? opts.eyeSeparation * 0.5
			: eyeRadius * 2.1 );

	const maxYaw = MathUtils.degToRad( Number.isFinite( opts.maxYawDeg ) ? opts.maxYawDeg : 32 );
	const maxPitch = MathUtils.degToRad( Number.isFinite( opts.maxPitchDeg ) ? opts.maxPitchDeg : 22 );
	const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : false;
	const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;

	const ownsMaterial = ! opts.material;
	const material = opts.material || createExpressiveEyeMaterial( opts );
	const eyeGeo = _createEyeSphereGeometry( eyeRadius, 28, 20 );

	const group = new Group();
	group.name = opts.name || 'ExpressiveEyePair';
	group.isExpressiveEyePair = true;

	const leftEye = new Mesh( eyeGeo, material );
	leftEye.name = 'LeftEye';
	leftEye.position.set( halfSep, 0, 0 );
	leftEye.rotation.order = 'YXZ';
	leftEye.castShadow = castShadow;
	leftEye.receiveShadow = receiveShadow;
	leftEye.userData.role = 'eye';
	group.add( leftEye );

	const rightEye = new Mesh( eyeGeo, material );
	rightEye.name = 'RightEye';
	rightEye.position.set( - halfSep, 0, 0 );
	rightEye.rotation.order = 'YXZ';
	rightEye.castShadow = castShadow;
	rightEye.receiveShadow = receiveShadow;
	rightEye.userData.role = 'eye';
	group.add( rightEye );

	group.leftEye = leftEye;
	group.rightEye = rightEye;
	group.material = material;
	group.eyeRadius = eyeRadius;

	/**
	 * Converges both left and right eyeballs toward a world-space target point
	 * with physiological binocular vergence and anatomical yaw/pitch limits.
	 *
	 * @param {(Vector3|Array<number>|Object)} targetVec3 - World-space look target.
	 * @return {Group} This eye pair group for chaining.
	 */
	group.lookAtTarget = function lookAtTarget( targetVec3 ) {

		if ( ! targetVec3 ) return group;

		if ( targetVec3.isVector3 ) {

			_vTargetWorld.copy( targetVec3 );

		} else if ( Array.isArray( targetVec3 ) && targetVec3.length >= 3 ) {

			_vTargetWorld.set(
				Number( targetVec3[ 0 ] ) || 0,
				Number( targetVec3[ 1 ] ) || 0,
				Number( targetVec3[ 2 ] ) || 0
			);

		} else if ( typeof targetVec3 === 'object' && 'x' in targetVec3 ) {

			_vTargetWorld.set(
				Number( targetVec3.x ) || 0,
				Number( targetVec3.y ) || 0,
				Number( targetVec3.z ) || 0
			);

		} else {

			return group;

		}

		group.updateWorldMatrix( true, false );
		_mEyeParentInv.copy( group.matrixWorld ).invert();
		_vTargetLocal.copy( _vTargetWorld ).applyMatrix4( _mEyeParentInv );

		const eyes = [ leftEye, rightEye ];

		for ( let i = 0; i < eyes.length; i ++ ) {

			const eye = eyes[ i ];
			_vEyeDir.subVectors( _vTargetLocal, eye.position );

			if ( _vEyeDir.lengthSq() < 1e-10 ) continue;

			const horizDist = Math.hypot( _vEyeDir.x, _vEyeDir.z );
			const rawYaw = Math.atan2( _vEyeDir.x, Math.max( 1e-4, _vEyeDir.z ) );
			const rawPitch = - Math.atan2( _vEyeDir.y, Math.max( 1e-4, horizDist ) );

			eye.rotation.set(
				MathUtils.clamp( rawPitch, - maxPitch, maxPitch ),
				MathUtils.clamp( rawYaw, - maxYaw, maxYaw ),
				0,
				'YXZ'
			);

		}

		return group;

	};

	/**
	 * Adjusts live pupil dilation smoothly across `[ 0, 1 ]` (`0` = constricted bright light,
	 * `0.5` = relaxed neutral, `1` = wide emotional/low-light dilation).
	 *
	 * @param {number} v - Normalized dilation factor in `[ 0, 1 ]`.
	 * @return {Group} This eye pair group for chaining.
	 */
	group.setPupilDilation = function setPupilDilation( v ) {

		const uniforms = material && material.userData ? material.userData.eyeUniforms : null;
		if ( ! uniforms || ! uniforms.pupilRadius ) return group;

		const clamped = MathUtils.clamp( Number.isFinite( v ) ? v : 0.5, 0, 1 );
		const currentIrisR = uniforms.irisRadius && typeof uniforms.irisRadius.value === 'number'
			? uniforms.irisRadius.value
			: 0.345;
		const minPupil = 0.068;
		const maxPupil = Math.max( minPupil + 0.05, currentIrisR * 0.72 );
		uniforms.pupilRadius.value = MathUtils.lerp( minPupil, maxPupil, clamped );

		return group;

	};

	/**
	 * Disposes eyeball geometry and internally created material.
	 */
	group.dispose = function dispose() {

		eyeGeo.dispose();

		if ( ownsMaterial && material && typeof material.dispose === 'function' ) {

			material.dispose();

		}

	};

	return group;

}
