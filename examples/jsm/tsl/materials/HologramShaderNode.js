import {
	AdditiveBlending,
	Color,
	DoubleSide,
	MeshBasicNodeMaterial
} from 'three/webgpu';
import {
	Fn,
	abs,
	clamp,
	cos,
	dot,
	float,
	floor,
	fract,
	max,
	mix,
	modelWorldMatrix,
	normalLocal,
	normalView,
	positionLocal,
	positionViewDirection,
	positionWorld,
	select,
	sin,
	smoothstep,
	sqrt,
	uniform,
	vec2,
	vec3,
	vec4
} from 'three/tsl';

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
 * Deterministic 1D hash-without-sine returning a pseudo-random scalar in `[0, 1)`.
 * Pure-time deterministic across GPUs for repeatable holographic glitch timing.
 *
 * @private
 * @param {Node<float>} n - Scalar seed value.
 * @return {Node<float>} Deterministic hash in `[0, 1)`.
 */
const _hash11 = /*@__PURE__*/ Fn( ( [ n ] ) => {

	const p = fract( n.mul( 0.1031 ) ).toVar();
	p.mulAssign( p.add( 33.33 ) );
	p.mulAssign( p.add( p ) );
	return fract( p );

}, { n: 'float', return: 'float' } );

/**
 * Seamless 2D hexagonal lattice and center-dot micro-interference pattern evaluator
 * with zero `pow()` calls and guarded Euclidean center-dot distance.
 *
 * @private
 * @param {Node<vec2>} p - Scaled 2D lattice coordinate.
 * @return {Node<float>} Combined hexagonal grid and dot interference mask in `[0, 1]`.
 */
const _hexInterference = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const r = vec2( 1.0, 1.7320508 ).toConst();
	const h = r.mul( 0.5 ).toConst();

	// Dual staggered rectangular lattices form an exact hexagonal Voronoi honeycomb
	const a = p.sub( floor( p.div( r ) ).mul( r ) ).sub( h ).toConst();
	const pOff = p.sub( h );
	const b = pOff.sub( floor( pOff.div( r ) ).mul( r ) ).sub( h ).toConst();

	const da = dot( a, a );
	const db = dot( b, b );
	const gv = select( da.lessThan( db ), a, b ).toConst();

	const absGv = abs( gv );
	const hexEdgeDist = max( absGv.x, dot( absGv, vec2( 0.5, 0.8660254 ) ) );
	const hexEdge = smoothstep( float( 0.41 ), float( 0.49 ), hexEdgeDist );

	const dotDist = sqrt( max( dot( gv, gv ), float( 1e-6 ) ) );
	const centerDot = float( 1.0 ).sub( smoothstep( float( 0.07 ), float( 0.16 ), dotDist ) );

	return clamp( hexEdge.mul( 0.68 ).add( centerDot.mul( 0.52 ) ), float( 0.0 ), float( 1.0 ) );

}, { p: 'vec2', return: 'float' } );

/**
 * Evaluates view-dependent `abs( dot( N, V ) )` in camera-aware material builds,
 * falling back cleanly to `abs( normalLocal.z )` in camera-less standalone snippet builds.
 *
 * @private
 * @return {Node<float>} Clamped grazing cosine in `[0, 1]`.
 */
const _safeHoloNdv = /*@__PURE__*/ Fn( ( builder ) => {

	if ( builder && builder.camera && builder.context && typeof builder.context.setupNormal === 'function' ) {

		return clamp( abs( dot( normalView, positionViewDirection ) ), float( 0.0 ), float( 1.0 ) );

	}

	return clamp( abs( normalLocal.z ), float( 0.0 ), float( 1.0 ) );

} );

/**
 * Frozen catalog of sci-fi holographic projection presets for {@link createHologramMaterial}.
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const HOLOGRAM_PRESETS = /*@__PURE__*/ _deepFreeze( {

	CYAN_HUD: {
		name: 'CYAN_HUD',
		label: 'Cyan Tactical HUD',
		color: 0x38e8ff,
		rimColor: 0xbcf8ff,
		scanlineDensity: 36.0,
		scanlineSpeed: 2.2,
		glitchAmount: 0.14,
		fresnelStrength: 1.35,
		opacity: 0.72,
		hexScale: 24.0,
		hexIntensity: 0.24
	},

	AMBER_TACTICAL: {
		name: 'AMBER_TACTICAL',
		label: 'Amber Tactical Projection',
		color: 0xffa629,
		rimColor: 0xffe49e,
		scanlineDensity: 28.0,
		scanlineSpeed: 1.6,
		glitchAmount: 0.18,
		fresnelStrength: 1.40,
		opacity: 0.76,
		hexScale: 20.0,
		hexIntensity: 0.28
	},

	CRIMSON_ALERT: {
		name: 'CRIMSON_ALERT',
		label: 'Crimson Threat Alert',
		color: 0xff2a48,
		rimColor: 0xffadb9,
		scanlineDensity: 44.0,
		scanlineSpeed: 3.8,
		glitchAmount: 0.34,
		fresnelStrength: 1.60,
		opacity: 0.80,
		hexScale: 28.0,
		hexIntensity: 0.26
	},

	EMERALD_DATA: {
		name: 'EMERALD_DATA',
		label: 'Emerald Data Stream',
		color: 0x26f296,
		rimColor: 0xb8ffde,
		scanlineDensity: 40.0,
		scanlineSpeed: 2.6,
		glitchAmount: 0.12,
		fresnelStrength: 1.30,
		opacity: 0.70,
		hexScale: 30.0,
		hexIntensity: 0.30
	}

} );

/**
 * Resolves a preset key case-insensitively against {@link HOLOGRAM_PRESETS}.
 *
 * @private
 * @param {string} [presetName='CYAN_HUD'] - Requested preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolveHologramPresetKey( presetName = 'CYAN_HUD' ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( 'HologramShaderNode: Preset name must be a non-empty string.' );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! HOLOGRAM_PRESETS[ key ] ) {

		const available = Object.keys( HOLOGRAM_PRESETS ).join( ', ' );
		throw new Error( `HologramShaderNode: Unknown hologram preset "${ presetName }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Creates a pure-time deterministic sci-fi holographic projection WebGPU
 * `MeshBasicNodeMaterial` (additive transparent, double-sided, `depthWrite: false` by default).
 *
 * Combines animated horizontal CRT scanlines, world-space vertical glitch pulse wave
 * with deterministic vertex micro-jitter displacement, explicit cubic Fresnel rim glow
 * (`om * om * om`, zero `pow()`), and a subtle hexagonal/dot micro-interference lattice.
 *
 * Exposes live uniforms on `material.userData.hologramUniforms` and
 * `material.userData.setTime( t )` for deterministic frame-by-frame animation and
 * offline sub-frame motion blur.
 *
 * @param {(Object|string)} [options={}] - Configuration options or preset name from {@link HOLOGRAM_PRESETS}.
 * @param {Object} [presetOverrides] - Optional overrides when the first argument is a preset name string.
 * @return {MeshBasicNodeMaterial} Configured WebGPU hologram material.
 */
export function createHologramMaterial( options = {}, presetOverrides = undefined ) {

	let opts;

	if ( typeof options === 'string' ) {

		opts = Object.assign( {}, presetOverrides || {}, { preset: options } );

	} else {

		opts = options || {};

	}

	const presetKey = _resolveHologramPresetKey( opts.preset !== undefined ? opts.preset : 'CYAN_HUD' );
	const preset = HOLOGRAM_PRESETS[ presetKey ];

	const time = _toFloatUniform( opts.time, 0.0 );
	const color = _toColorUniform( opts.color, preset.color );
	const rimColor = _toColorUniform( opts.rimColor, preset.rimColor );
	const scanlineDensity = _toFloatUniform( opts.scanlineDensity, preset.scanlineDensity );
	const scanlineSpeed = _toFloatUniform( opts.scanlineSpeed, preset.scanlineSpeed );
	const glitchAmount = _toFloatUniform( opts.glitchAmount, preset.glitchAmount );
	const fresnelStrength = _toFloatUniform( opts.fresnelStrength, preset.fresnelStrength );
	const opacity = _toFloatUniform( opts.opacity, preset.opacity );
	const hexScale = _toFloatUniform( opts.hexScale, preset.hexScale );
	const hexIntensity = _toFloatUniform( opts.hexIntensity, preset.hexIntensity );

	const material = new MeshBasicNodeMaterial( {
		transparent: opts.transparent !== undefined ? Boolean( opts.transparent ) : true,
		blending: opts.blending !== undefined ? opts.blending : AdditiveBlending,
		side: opts.side !== undefined ? opts.side : DoubleSide,
		depthWrite: opts.depthWrite !== undefined ? Boolean( opts.depthWrite ) : false
	} );
	material.name = `Rusty3JS_HOLOGRAM_${ presetKey }`;

	// 1. Vertex stage: world-space vertical glitch pulse wave + deterministic micro-jitter displacement
	const vertexWorld = modelWorldMatrix.mul( vec4( positionLocal, 1.0 ) ).xyz;
	const safeGlitch = max( glitchAmount, float( 0.0 ) );

	const vPulseWave = sin( vertexWorld.y.mul( 2.4 ).sub( time.mul( 5.0 ) ) ).mul( 0.5 ).add( 0.5 );
	const vPulseMask = smoothstep( float( 0.84 ), float( 0.995 ), vPulseWave );

	const vBurstGate = smoothstep( float( 0.66 ), float( 0.94 ), _hash11( floor( time.mul( 7.0 ) ) ) );
	const vBandSeed = floor( vertexWorld.y.mul( 10.0 ) ).add( floor( time.mul( 16.0 ) ).mul( 13.7 ) );
	const vBandMask = smoothstep( float( 0.72 ), float( 0.96 ), _hash11( vBandSeed ) ).mul( vBurstGate );
	const vGlitchEnv = clamp( vPulseMask.mul( 0.65 ).add( vBandMask ), float( 0.0 ), float( 1.0 ) );

	const jitterX = sin( vertexWorld.y.mul( 43.0 ).add( time.mul( 37.0 ) ) ).mul( 0.75 )
		.add( cos( vertexWorld.z.mul( 29.0 ).sub( time.mul( 23.0 ) ) ).mul( 0.25 ) );
	const jitterZ = cos( vertexWorld.y.mul( 39.0 ).sub( time.mul( 31.0 ) ) ).mul( 0.65 )
		.add( sin( vertexWorld.x.mul( 27.0 ).add( time.mul( 19.0 ) ) ).mul( 0.35 ) );

	const glitchOffset = vec3( jitterX, float( 0.0 ), jitterZ )
		.mul( safeGlitch )
		.mul( vGlitchEnv )
		.mul( 0.08 );

	material.positionNode = positionLocal.add( glitchOffset );

	// 2. Fragment stage: explicit cubic Fresnel rim glow (om * om * om, zero pow()!)
	const ndv = _safeHoloNdv().toConst();
	const om = clamp( float( 1.0 ).sub( ndv ), float( 0.0 ), float( 1.0 ) ).toConst();
	const fresnelCubic = om.mul( om ).mul( om ).toConst();
	const rimGlow = clamp( fresnelCubic.mul( max( fresnelStrength, float( 0.0 ) ) ), float( 0.0 ), float( 2.0 ) ).toConst();

	// 3. Animated horizontal CRT/holographic scanlines + slow refresh sweep bar
	const scanPhase = positionWorld.y.mul( max( scanlineDensity, float( 0.1 ) ) ).sub( time.mul( scanlineSpeed ) );
	const scanWave = sin( scanPhase.mul( 6.2831853 ) ).mul( 0.5 ).add( 0.5 ).toConst();
	const scanSharp = scanWave.mul( scanWave );

	const sweepWave = sin( positionWorld.y.mul( 1.85 ).sub( time.mul( scanlineSpeed.mul( 0.45 ) ) ) ).mul( 0.5 ).add( 0.5 );
	const sweepBand = smoothstep( float( 0.78 ), float( 0.99 ), sweepWave );
	const scanMask = mix( float( 0.38 ), float( 1.0 ), scanSharp ).add( sweepBand.mul( 0.28 ) ).toConst();

	// 4. Subtle hexagonal / dot micro-interference lattice projected in world space
	const hexUV = vec2(
		positionWorld.x.add( positionWorld.z.mul( 0.7071 ) ),
		positionWorld.y
	).mul( max( hexScale, float( 0.1 ) ) );
	const hexShimmer = sin( positionWorld.y.mul( 5.5 ).add( time.mul( 3.5 ) ) ).mul( 0.15 ).add( 0.85 );
	const hexPattern = _hexInterference( hexUV ).mul( hexShimmer ).toConst();
	const clampedHexIntensity = clamp( hexIntensity, float( 0.0 ), float( 1.0 ) ).toConst();

	// 5. Fragment vertical glitch pulse brightening & subtle projection carrier flicker
	const fPulseWave = sin( positionWorld.y.mul( 2.4 ).sub( time.mul( 5.0 ) ) ).mul( 0.5 ).add( 0.5 );
	const fPulseMask = smoothstep( float( 0.84 ), float( 0.995 ), fPulseWave );
	const glitchFlash = fPulseMask.mul( safeGlitch ).mul( 0.95 ).toConst();
	const carrierFlicker = float( 1.0 ).sub(
		safeGlitch.mul( 0.16 ).mul( sin( time.mul( 29.0 ) ).mul( 0.5 ).add( 0.5 ) )
	);

	// Combine core projection tint, bright Fresnel silhouette rim, scanlines, and hex interference
	const rimMix = clamp( fresnelCubic.mul( 0.85 ).add( glitchFlash.mul( 0.5 ) ), float( 0.0 ), float( 1.0 ) );
	const holoTint = mix( color, rimColor, rimMix );
	const patternEnergy = scanMask.add( hexPattern.mul( clampedHexIntensity ) ).add( glitchFlash );
	const totalEnergy = float( 0.22 ).add( rimGlow ).mul( patternEnergy ).mul( carrierFlicker );

	material.colorNode = max( holoTint.mul( totalEnergy ), vec3( 0.0 ) );

	const alphaPattern = clamp(
		scanMask.mul( 0.85 ).add( hexPattern.mul( clampedHexIntensity ).mul( 0.35 ) ).add( glitchFlash.mul( 0.5 ) ),
		float( 0.0 ),
		float( 1.35 )
	);
	material.opacityNode = clamp(
		clamp( opacity, float( 0.0 ), float( 1.0 ) )
			.mul( float( 0.22 ).add( rimGlow.mul( 0.78 ) ) )
			.mul( alphaPattern ),
		float( 0.02 ),
		float( 1.0 )
	);

	material.userData.hologramPreset = presetKey;
	material.userData.hologramUniforms = {
		time,
		color,
		rimColor,
		scanlineDensity,
		scanlineSpeed,
		glitchAmount,
		fresnelStrength,
		opacity,
		hexScale,
		hexIntensity
	};
	material.userData.setTime = ( t ) => {

		if ( time.isUniformNode ) time.value = t;

	};

	return material;

}
