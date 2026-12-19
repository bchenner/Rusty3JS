import {
	Color,
	FrontSide,
	MeshPhysicalNodeMaterial
} from 'three/webgpu';
import {
	Fn,
	abs,
	clamp,
	cos,
	dot,
	exp,
	float,
	floor,
	fract,
	max,
	mix,
	normalLocal,
	normalView,
	positionViewDirection,
	positionWorld,
	uniform,
	vec3
} from 'three/tsl';

const DEFAULT_GLASS_IOR = 1.52;

/**
 * Recursively freezes a plain object or array.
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
 * Wraps a scalar in a live `UniformNode<float>` or passes through an existing TSL `Node`.
 *
 * @private
 * @param {any} value - Scalar number or TSL node.
 * @param {number} fallback - Default numeric value.
 * @return {Node<float>} Float uniform or node.
 */
function _toFloatUniform( value, fallback ) {

	if ( value && value.isNode ) return value;

	return uniform( value !== undefined ? value : fallback );

}

/**
 * Normalizes a hex integer, CSS string, `[ r, g, b ]` array, `Vector3`, or `Color`
 * into a fresh Three.js `Color`.
 *
 * @private
 * @param {any} value - Color input.
 * @param {number} fallbackHex - Fallback sRGB hex integer.
 * @return {Color} Resolved `Color` instance.
 */
function _resolveColor( value, fallbackHex ) {

	const c = new Color();

	if ( value === undefined || value === null ) {

		c.setHex( fallbackHex );

	} else if ( value.isColor ) {

		c.copy( value );

	} else if ( Array.isArray( value ) ) {

		c.setRGB(
			value[ 0 ] !== undefined ? value[ 0 ] : 0.5,
			value[ 1 ] !== undefined ? value[ 1 ] : 0.5,
			value[ 2 ] !== undefined ? value[ 2 ] : 0.5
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
 * @param {any} value - Color input or TSL node.
 * @param {number} fallbackHex - Fallback sRGB hex integer.
 * @return {Node<vec3>} Color uniform or node.
 */
function _toColorUniform( value, fallbackHex ) {

	if ( value && value.isNode ) return value;

	return uniform( _resolveColor( value, fallbackHex ) );

}

/**
 * Deterministic 3D hash-without-sine returning a pseudo-random scalar in `[0, 1)`.
 * Identical across GPU vendors and free of trigonometric drift.
 *
 * @private
 * @param {Node<vec3>} p - 3D lattice coordinate.
 * @return {Node<float>} Deterministic hash in `[0, 1)`.
 */
const _hash31 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const q = fract( p.mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( q, q.yzx.add( vec3( 33.33 ) ) );
	q.addAssign( vec3( d ) );
	return fract( q.x.add( q.y ).mul( q.z ) );

}, { p: 'vec3', return: 'float' } );

/**
 * Smooth trilinear quintic 3D value noise in `[0, 1]` for procedural frosted glass
 * micro-roughness grain without UV seams or `pow()` calls.
 *
 * @private
 * @param {Node<vec3>} p - 3D world-space sample coordinate.
 * @return {Node<float>} Smooth value noise in `[0, 1]`.
 */
const _valueNoise3D = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const i = floor( p ).toConst();
	const f = fract( p ).toConst();
	const u = f.mul( f ).mul( f ).mul( f.mul( f.mul( 6.0 ).sub( 15.0 ) ).add( 10.0 ) ).toConst();

	const n000 = _hash31( i );
	const n100 = _hash31( i.add( vec3( 1.0, 0.0, 0.0 ) ) );
	const n010 = _hash31( i.add( vec3( 0.0, 1.0, 0.0 ) ) );
	const n110 = _hash31( i.add( vec3( 1.0, 1.0, 0.0 ) ) );
	const n001 = _hash31( i.add( vec3( 0.0, 0.0, 1.0 ) ) );
	const n101 = _hash31( i.add( vec3( 1.0, 0.0, 1.0 ) ) );
	const n011 = _hash31( i.add( vec3( 0.0, 1.0, 1.0 ) ) );
	const n111 = _hash31( i.add( vec3( 1.0, 1.0, 1.0 ) ) );

	const nx00 = mix( n000, n100, u.x );
	const nx10 = mix( n010, n110, u.x );
	const nx01 = mix( n001, n101, u.x );
	const nx11 = mix( n011, n111, u.x );

	const nxy0 = mix( nx00, nx10, u.y );
	const nxy1 = mix( nx01, nx11, u.y );

	return mix( nxy0, nxy1, u.z );

}, { p: 'vec3', return: 'float' } );

/**
 * Evaluates view-dependent `abs( dot( N, V ) )` in camera-aware material builds,
 * falling back cleanly to `abs( normalLocal.z )` in camera-less standalone snippet builds.
 *
 * @private
 * @return {Node<float>} Clamped grazing cosine in `[0, 1]`.
 */
const _safeGlassNdv = /*@__PURE__*/ Fn( ( builder ) => {

	if ( builder && builder.camera && builder.context && typeof builder.context.setupNormal === 'function' ) {

		return clamp( abs( dot( normalView, positionViewDirection ) ), float( 0.0 ), float( 1.0 ) );

	}

	return clamp( abs( normalLocal.z ), float( 0.0 ), float( 1.0 ) );

} );

/**
 * Frozen catalog of physically calibrated offline cinema crystal and architectural
 * glass presets for {@link createCrystalGlassMaterial}.
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const GLASS_PRESETS = /*@__PURE__*/ _deepFreeze( {

	OPTICAL_CRYSTAL: {
		name: 'OPTICAL_CRYSTAL',
		label: 'Optical Lead Crystal',
		tint: 0xdff6ff,
		frostAmount: 0.0,
		frostScale: 12.0,
		dispersion: 0.08,
		iridescence: 0.22,
		opacity: 0.24,
		fresnelPower: 5.0,
		ior: 1.75,
		roughness: 0.02,
		clearcoat: 1.0,
		clearcoatRoughness: 0.02
	},

	FROSTED_ARCHITECTURAL: {
		name: 'FROSTED_ARCHITECTURAL',
		label: 'Frosted Architectural Glass',
		tint: 0xd8eaef,
		frostAmount: 0.58,
		frostScale: 18.0,
		dispersion: 0.015,
		iridescence: 0.06,
		opacity: 0.62,
		fresnelPower: 4.0,
		ior: 1.52,
		roughness: 0.14,
		clearcoat: 0.45,
		clearcoatRoughness: 0.16
	},

	DICHROIC_PRISM: {
		name: 'DICHROIC_PRISM',
		label: 'Dichroic Spectral Prism',
		tint: 0xeaf4ff,
		frostAmount: 0.04,
		frostScale: 14.0,
		dispersion: 0.24,
		iridescence: 0.92,
		opacity: 0.34,
		fresnelPower: 4.2,
		ior: 1.65,
		roughness: 0.03,
		clearcoat: 1.0,
		clearcoatRoughness: 0.02
	},

	SMOKED_STUDIO: {
		name: 'SMOKED_STUDIO',
		label: 'Smoked Studio Architectural Glass',
		tint: 0x2d353e,
		frostAmount: 0.08,
		frostScale: 10.0,
		dispersion: 0.02,
		iridescence: 0.10,
		opacity: 0.54,
		fresnelPower: 5.0,
		ior: 1.52,
		roughness: 0.05,
		clearcoat: 0.95,
		clearcoatRoughness: 0.04
	}

} );

/**
 * Resolves a preset key case-insensitively against {@link GLASS_PRESETS}.
 *
 * @private
 * @param {string} [presetName='OPTICAL_CRYSTAL'] - Requested preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolveGlassPresetKey( presetName = 'OPTICAL_CRYSTAL' ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( 'GlassRefractionNode: Preset name must be a non-empty string.' );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! GLASS_PRESETS[ key ] ) {

		const available = Object.keys( GLASS_PRESETS ).join( ', ' );
		throw new Error( `GlassRefractionNode: Unknown glass preset "${ presetName }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Creates a physically calibrated WebGPU `MeshPhysicalNodeMaterial` for crystal,
 * frosted architectural, dichroic prism, and smoked studio glass.
 *
 * Combines explicit 5th-power Schlick Fresnel (`om2 * om2 * om`, zero `pow()`),
 * thin-film dichroic/prismatic spectral iridescence along grazing rims,
 * Beer-Lambert interior tint absorption, procedural 3D value-noise frosted
 * micro-roughness, crisp clearcoat, and calibrated physical IOR (`1.52` default,
 * `1.75` for `OPTICAL_CRYSTAL`).
 *
 * Exposes live uniforms on `material.userData.glassUniforms`:
 * `{ tint, frostAmount, frostScale, dispersion, iridescence, opacity, fresnelPower }`.
 *
 * @param {(Object|string)} [options={}] - Configuration options or preset name from {@link GLASS_PRESETS}.
 * @param {Object} [presetOverrides] - Optional overrides when the first argument is a preset name string.
 * @return {MeshPhysicalNodeMaterial} Configured WebGPU crystal/architectural glass material.
 */
export function createCrystalGlassMaterial( options = {}, presetOverrides = undefined ) {

	let opts;

	if ( typeof options === 'string' ) {

		opts = Object.assign( {}, presetOverrides || {}, { preset: options } );

	} else {

		opts = options || {};

	}

	const presetKey = _resolveGlassPresetKey( opts.preset !== undefined ? opts.preset : 'OPTICAL_CRYSTAL' );
	const preset = GLASS_PRESETS[ presetKey ];

	const tint = _toColorUniform( opts.tint, preset.tint );
	const frostAmount = _toFloatUniform( opts.frostAmount, preset.frostAmount );
	const frostScale = _toFloatUniform( opts.frostScale, preset.frostScale );
	const dispersion = _toFloatUniform( opts.dispersion, preset.dispersion );
	const iridescence = _toFloatUniform( opts.iridescence, preset.iridescence );
	const opacity = _toFloatUniform( opts.opacity, preset.opacity );
	const fresnelPower = _toFloatUniform( opts.fresnelPower, preset.fresnelPower );

	const baseRoughness = opts.roughness !== undefined ? opts.roughness : preset.roughness;
	const clearcoat = opts.clearcoat !== undefined ? opts.clearcoat : preset.clearcoat;
	const clearcoatRoughness = opts.clearcoatRoughness !== undefined ? opts.clearcoatRoughness : preset.clearcoatRoughness;
	const ior = opts.ior !== undefined ? opts.ior : ( preset.ior !== undefined ? preset.ior : DEFAULT_GLASS_IOR );

	const material = new MeshPhysicalNodeMaterial( {
		roughness: baseRoughness,
		metalness: 0.0,
		ior,
		clearcoat,
		clearcoatRoughness,
		transparent: opts.transparent !== undefined ? Boolean( opts.transparent ) : true,
		depthWrite: opts.depthWrite !== undefined ? Boolean( opts.depthWrite ) : false,
		side: opts.side !== undefined ? opts.side : FrontSide
	} );
	material.name = `Rusty3JS_GLASS_${ presetKey }`;

	// 1. Explicit 5th-power Schlick Fresnel (om2 * om2 * om) shaped smoothly by fresnelPower — ZERO pow()
	const ndv = _safeGlassNdv().toConst();
	const om = clamp( float( 1.0 ).sub( ndv ), float( 0.0 ), float( 1.0 ) ).toConst();
	const om2 = om.mul( om ).toConst();
	const om3 = om2.mul( om ).toConst();
	const om5 = om2.mul( om2 ).mul( om ).toConst();
	const om7 = om5.mul( om2 ).toConst();

	const pClamped = clamp( fresnelPower, float( 1.0 ), float( 7.0 ) ).toConst();
	const f12 = mix( om, om2, clamp( pClamped.sub( 1.0 ), float( 0.0 ), float( 1.0 ) ) );
	const f23 = mix( f12, om3, clamp( pClamped.sub( 2.0 ), float( 0.0 ), float( 1.0 ) ) );
	const f35 = mix( f23, om5, clamp( pClamped.sub( 3.0 ).mul( 0.5 ), float( 0.0 ), float( 1.0 ) ) );
	const fresnelCurve = mix( f35, om7, clamp( pClamped.sub( 5.0 ).mul( 0.5 ), float( 0.0 ), float( 1.0 ) ) ).toConst();

	const f0Ratio = ( ior - 1.0 ) / ( ior + 1.0 );
	const f0 = f0Ratio * f0Ratio;
	const fresnel = clamp( float( f0 ).add( float( 1.0 - f0 ).mul( fresnelCurve ) ), float( 0.0 ), float( 1.0 ) ).toConst();

	// 2. Procedural 3D value-noise frosted micro-roughness grain
	const clampedFrost = clamp( frostAmount, float( 0.0 ), float( 1.0 ) ).toConst();
	const frostCoord = positionWorld.mul( max( frostScale, float( 0.01 ) ) ).toConst();
	const frostNoiseA = _valueNoise3D( frostCoord ).toConst();
	const frostNoiseB = _valueNoise3D( frostCoord.mul( 2.17 ).add( vec3( 13.7, 29.3, 7.1 ) ) ).toConst();
	const frostGrain = frostNoiseA.mul( 0.65 ).add( frostNoiseB.mul( 0.35 ) ).toConst();

	// 3. Beer-Lambert interior tint absorption (thicker optical path at grazing angles)
	const opticalPath = float( 0.45 ).add( om.mul( 1.65 ) ).add( clampedFrost.mul( 0.4 ) ).toConst();
	const absorptionCoeff = clamp( vec3( 1.0 ).sub( tint ), vec3( 0.0 ), vec3( 1.0 ) ).toConst();
	const beerBody = exp( absorptionCoeff.negate().mul( opticalPath ).mul( 1.65 ) ).toConst();

	// Subtle frosted internal scatter brightens etched architectural glass
	const frostScatter = clampedFrost.mul( float( 0.55 ).add( frostGrain.mul( 0.45 ) ) ).toConst();
	const interiorColor = mix( beerBody, mix( beerBody, vec3( 0.94, 0.97, 1.0 ), float( 0.36 ) ), frostScatter );

	// 4. Thin-film dichroic / prismatic spectral iridescence along grazing rims
	const safeDispersion = max( dispersion, float( 0.0 ) ).toConst();
	const safeIridescence = max( iridescence, float( 0.0 ) ).toConst();
	const spectralPhase = om.mul( float( 1.15 ).add( safeDispersion.mul( 7.5 ) ) )
		.add( dot( positionWorld, vec3( 0.19, 0.27, 0.13 ) ).mul( safeDispersion ).mul( 1.4 ) )
		.add( frostGrain.mul( 0.08 ) )
		.toConst();
	const spectralColor = cos( vec3( 0.0, 0.33, 0.67 ).add( spectralPhase ).mul( 6.28318 ) )
		.mul( 0.5 )
		.add( 0.5 )
		.toConst();

	const rimSpectralWeight = clamp(
		safeIridescence.add( safeDispersion.mul( 1.8 ) ).mul( fresnel ),
		float( 0.0 ),
		float( 1.0 )
	).toConst();

	material.colorNode = max(
		mix( interiorColor, spectralColor, rimSpectralWeight.mul( 0.72 ) ),
		vec3( 0.0 )
	);

	// Subtle luminous thin-film grazing rim fire attenuated on heavily frosted surfaces
	const rimFire = safeIridescence.mul( 0.48 ).add( safeDispersion.mul( 0.55 ) )
		.mul( fresnel )
		.mul( float( 1.0 ).sub( clampedFrost.mul( 0.55 ) ) );
	material.emissiveNode = max( spectralColor.mul( rimFire ), vec3( 0.0 ) );

	material.roughnessNode = clamp(
		float( baseRoughness ).add( clampedFrost.mul( float( 0.44 ).add( frostGrain.mul( 0.32 ) ) ) ),
		float( 0.01 ),
		float( 0.96 )
	);

	const rimOpacityBlend = clamp(
		fresnel.mul( 0.88 ).add( clampedFrost.mul( 0.22 ) ),
		float( 0.0 ),
		float( 1.0 )
	);
	material.opacityNode = clamp(
		mix( clamp( opacity, float( 0.02 ), float( 1.0 ) ), float( 1.0 ), rimOpacityBlend ),
		float( 0.04 ),
		float( 1.0 )
	);

	material.userData.glassPreset = presetKey;
	material.userData.glassUniforms = {
		tint,
		frostAmount,
		frostScale,
		dispersion,
		iridescence,
		opacity,
		fresnelPower
	};

	return material;

}
