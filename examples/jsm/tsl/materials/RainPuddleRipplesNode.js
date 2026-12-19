import {
	Color,
	FrontSide,
	MeshPhysicalNodeMaterial
} from 'three/webgpu';
import {
	Fn,
	Loop,
	abs,
	clamp,
	cos,
	cross,
	dot,
	exp,
	float,
	floor,
	fract,
	int,
	max,
	mix,
	normalLocal,
	normalWorldGeometry,
	positionWorld,
	select,
	sin,
	smoothstep,
	sqrt,
	transformNormalToView,
	uniform,
	vec2,
	vec3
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
 * NaN-safe 3D vector normalization with guaranteed unit fallback.
 *
 * @private
 * @param {Node<vec3>} v - Input vector.
 * @param {Node<vec3>} fallback - Unit fallback vector when input length is near zero.
 * @return {Node<vec3>} Unit-length normalized vector.
 */
const _safeNormalize3 = /*@__PURE__*/ Fn( ( [ v, fallback ] ) => {

	const lenSq = dot( v, v ).toConst();
	return select( lenSq.greaterThan( 1e-8 ), v.div( sqrt( max( lenSq, float( 1e-8 ) ) ) ), fallback );

}, { v: 'vec3', fallback: 'vec3', return: 'vec3' } );

/**
 * Deterministic 2D-to-3D hash-without-sine returning pseudo-random values in `[0, 1)^3`.
 * Identical across GPU vendors and free of trigonometric drift.
 *
 * @private
 * @param {Node<vec2>} p - 2D cell coordinate.
 * @return {Node<vec3>} Deterministic hash vector in `[0, 1)^3`.
 */
const _hash23 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const p3 = fract( vec3( p.x, p.y, p.x ).mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( p3, p3.yzx.add( vec3( 33.33 ) ) );
	p3.addAssign( vec3( d ) );
	return fract( vec3(
		p3.x.add( p3.y ).mul( p3.z ),
		p3.x.add( p3.z ).mul( p3.y ),
		p3.y.add( p3.z ).mul( p3.x )
	) );

}, { p: 'vec2', return: 'vec3' } );

/**
 * Smooth quintic 2D value noise in `[0, 1]` with zero `pow()` calls.
 *
 * @private
 * @param {Node<vec2>} p - 2D sample coordinate.
 * @return {Node<float>} Smooth noise value in `[0, 1]`.
 */
const _valueNoise2D = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const i = floor( p ).toConst();
	const f = fract( p ).toConst();
	const u = f.mul( f ).mul( f ).mul( f.mul( f.mul( 6.0 ).sub( 15.0 ) ).add( 10.0 ) ).toConst();

	const a = _hash23( i ).x;
	const b = _hash23( i.add( vec2( 1.0, 0.0 ) ) ).x;
	const c = _hash23( i.add( vec2( 0.0, 1.0 ) ) ).x;
	const d = _hash23( i.add( vec2( 1.0, 1.0 ) ) ).x;

	return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );

}, { p: 'vec2', return: 'float' } );

/**
 * Multi-octave rotated 2D fBm value noise in `[0, 1]` for organic standing puddle shapes.
 *
 * @private
 * @param {Node<vec2>} coord - Scaled 2D world coordinate.
 * @return {Node<float>} Normalized fBm noise value in `[0, 1]`.
 */
const _fbmPuddle2D = /*@__PURE__*/ Fn( ( [ coord ] ) => {

	const p = vec2( coord ).toVar();
	const sum = float( 0.0 ).toVar();
	const amp = float( 0.55 ).toVar();
	const norm = float( 0.0 ).toVar();

	Loop( 3, () => {

		sum.addAssign( _valueNoise2D( p ).mul( amp ) );
		norm.addAssign( amp );

		// Orthogonal rotation (~36.87 deg) + lacunarity 2.05 eliminates axial grid artifacts
		const rx = p.x.mul( 0.8 ).sub( p.y.mul( 0.6 ) ).mul( 2.05 ).add( 13.7 );
		const ry = p.x.mul( 0.6 ).add( p.y.mul( 0.8 ) ).mul( 2.05 ).add( 29.3 );
		p.assign( vec2( rx, ry ) );
		amp.mulAssign( 0.48 );

	} );

	return sum.div( max( norm, float( 1e-5 ) ) );

}, { coord: 'vec2', return: 'float' } );

/**
 * Single cellular Voronoi-style raindrop ripple layer across a 3x3 neighborhood.
 * Emits expanding concentric Gaussian-windowed damped sine rings and analytical
 * radial slopes with zero `pow()` calls and strictly guarded `sqrt()` / division.
 *
 * @private
 * @param {Node<vec2>} uv - Scaled 2D raindrop grid coordinate.
 * @param {Node<float>} t - Pure-time phase driver.
 * @param {Node<float>} intensity - Rain intensity multiplier in `[0, 2]`.
 * @return {Node<vec3>} Packed `vec3( gradX, gradZ, height )`.
 */
const _rainRippleLayer = /*@__PURE__*/ Fn( ( [ uv, t, intensity ] ) => {

	const cell = floor( uv ).toConst();
	const frac = fract( uv ).toConst();
	const totalGrad = vec2( 0.0, 0.0 ).toVar();
	const totalHeight = float( 0.0 ).toVar();

	const clampedIntensity = clamp( intensity, float( 0.0 ), float( 2.0 ) ).toConst();
	const intensityGate = smoothstep( float( 0.0 ), float( 0.05 ), clampedIntensity ).toConst();

	Loop(
		{ start: int( - 1 ), end: int( 1 ), type: 'int', condition: '<=', name: 'dy' },
		{ start: int( - 1 ), end: int( 1 ), type: 'int', condition: '<=', name: 'dx' },
		( { dy, dx } ) => {

			const neighbor = vec2( float( dx ), float( dy ) );
			const cellId = cell.add( neighbor ).toConst();
			const baseHash = _hash23( cellId ).toConst();

			// Asynchronous per-cell raindrop cycle driven strictly by explicit time
			const rate = float( 0.85 ).add( baseHash.z.mul( 0.45 ) );
			const cycleTime = t.mul( rate ).add( baseHash.x.mul( 5.17 ) ).add( baseHash.y.mul( 3.41 ) ).toConst();
			const epoch = floor( cycleTime ).toConst();
			const age = fract( cycleTime ).toConst();

			// Fresh randomized impact location and rain-rate activation per drop epoch
			const epochSeed = cellId.add( vec2( epoch.mul( 19.37 ), epoch.mul( 43.11 ) ) );
			const dropHash = _hash23( epochSeed ).toConst();
			const dropCenter = vec2( 0.16, 0.16 ).add( vec2( dropHash.x, dropHash.y ).mul( 0.68 ) );

			const dropChance = clampedIntensity.mul( 0.78 ).sub( dropHash.z.mul( 0.62 ) );
			const active = smoothstep( float( 0.0 ), float( 0.22 ), dropChance ).mul( intensityGate ).toConst();

			const delta = frac.sub( neighbor.add( dropCenter ) ).toConst();
			const distSq = dot( delta, delta ).toConst();
			const dist = sqrt( max( distSq, float( 1e-6 ) ) ).toConst();
			const radialDir = select( distSq.greaterThan( 1e-7 ), delta.div( dist ), vec2( 0.0, 0.0 ) ).toConst();

			// Expanding concentric Gaussian wave packet (strictly zero pow())
			const waveRadius = age.mul( 0.82 );
			const diff = dist.sub( waveRadius ).toConst();
			const invWidth = float( 1.0 ).div( float( 0.15 ).add( age.mul( 0.07 ) ) );
			const u = diff.mul( invWidth ).toConst();
			const ringEnvelope = exp( u.mul( u ).mul( - 3.2 ) );

			// Smooth radial cutoff strictly inside the 3x3 reach + smooth birth/quadratic decay
			const reachFade = float( 1.0 ).sub( smoothstep( float( 0.58 ), float( 0.92 ), dist ) );
			const birthFade = smoothstep( float( 0.0 ), float( 0.07 ), age );
			const lifeLeft = max( float( 1.0 ).sub( age ), float( 0.0 ) ).toConst();
			const decayFade = lifeLeft.mul( lifeLeft ).mul( birthFade );

			const weight = ringEnvelope.mul( reachFade ).mul( decayFade ).mul( active ).toConst();
			const wavePhase = diff.mul( 28.0 ).toConst();

			totalGrad.addAssign( radialDir.mul( cos( wavePhase ).mul( weight ) ) );
			totalHeight.addAssign( sin( wavePhase ).mul( weight ) );

		}
	);

	return vec3( totalGrad.x, totalGrad.y, totalHeight );

}, { uv: 'vec2', t: 'float', intensity: 'float', return: 'vec3' } );

/**
 * Transforms a local-space surface normal into view space when compiled with an active
 * camera, falling back cleanly to the local normal in camera-less snippet builds.
 *
 * @private
 * @param {Node<vec3>} localNormal - Unit normal in local space.
 * @return {Node<vec3>} Surface normal in view space (or local space when camera-less).
 */
const _safeTransformNormalToView = /*@__PURE__*/ Fn( ( [ localNormal ], builder ) => {

	if ( builder && builder.camera ) {

		return transformNormalToView( localNormal );

	}

	return localNormal;

} );

/**
 * Evaluates unperturbed geometric world-up factor `[0, 1]` without referencing `normalView`
 * (preventing normal-setup recursion when called inside `material.normalNode`).
 *
 * @private
 * @return {Node<float>} Smooth upward-facing puddle support mask in `[0, 1]`.
 */
const _safeUpwardSupportMask = /*@__PURE__*/ Fn( ( builder ) => {

	if ( builder && builder.camera ) {

		return smoothstep( float( 0.35 ), float( 0.85 ), normalWorldGeometry.y );

	}

	return float( 1.0 );

} );

/**
 * Frozen catalog of physically calibrated wet street and patio surface presets
 * for {@link createRainPuddleMaterial}.
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const RAIN_SURFACE_PRESETS = /*@__PURE__*/ _deepFreeze( {

	WET_ASPHALT: {
		name: 'WET_ASPHALT',
		label: 'Wet City Asphalt',
		baseColor: 0x35383d,
		puddleTint: 0x1c232e,
		rainIntensity: 1.0,
		puddleCoverage: 0.48,
		rippleScale: 2.4,
		rippleStrength: 0.32,
		puddleScale: 0.28,
		wetDarken: 0.52,
		dryRoughness: 0.78,
		puddleRoughness: 0.04,
		clearcoatStrength: 0.90,
		clearcoatRoughness: 0.04,
		grainScale: 18.0,
		grainStrength: 0.14,
		ior: 1.333
	},

	RAINY_COBBLESTONE: {
		name: 'RAINY_COBBLESTONE',
		label: 'Rainy Cobblestone Plaza',
		baseColor: 0x56514b,
		puddleTint: 0x262930,
		rainIntensity: 0.85,
		puddleCoverage: 0.42,
		rippleScale: 2.8,
		rippleStrength: 0.28,
		puddleScale: 0.36,
		wetDarken: 0.46,
		dryRoughness: 0.82,
		puddleRoughness: 0.05,
		clearcoatStrength: 0.88,
		clearcoatRoughness: 0.05,
		grainScale: 10.0,
		grainStrength: 0.22,
		ior: 1.333
	},

	MONSOON_CONCRETE: {
		name: 'MONSOON_CONCRETE',
		label: 'Monsoon Soaked Concrete',
		baseColor: 0x6c6e70,
		puddleTint: 0x2a333d,
		rainIntensity: 1.65,
		puddleCoverage: 0.68,
		rippleScale: 3.4,
		rippleStrength: 0.44,
		puddleScale: 0.22,
		wetDarken: 0.55,
		dryRoughness: 0.84,
		puddleRoughness: 0.035,
		clearcoatStrength: 0.95,
		clearcoatRoughness: 0.03,
		grainScale: 14.0,
		grainStrength: 0.16,
		ior: 1.333
	},

	NIGHT_NEON_STREET: {
		name: 'NIGHT_NEON_STREET',
		label: 'Night Neon Rain Street',
		baseColor: 0x262a33,
		puddleTint: 0x131a26,
		rainIntensity: 1.2,
		puddleCoverage: 0.62,
		rippleScale: 2.6,
		rippleStrength: 0.36,
		puddleScale: 0.24,
		wetDarken: 0.58,
		dryRoughness: 0.74,
		puddleRoughness: 0.025,
		clearcoatStrength: 0.96,
		clearcoatRoughness: 0.025,
		grainScale: 22.0,
		grainStrength: 0.12,
		ior: 1.333
	}

} );

/**
 * Resolves a preset key case-insensitively against {@link RAIN_SURFACE_PRESETS}.
 *
 * @private
 * @param {string} [presetName='WET_ASPHALT'] - Requested preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolveRainPresetKey( presetName = 'WET_ASPHALT' ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( 'RainPuddleRipplesNode: Preset name must be a non-empty string.' );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! RAIN_SURFACE_PRESETS[ key ] ) {

		const available = Object.keys( RAIN_SURFACE_PRESETS ).join( ', ' );
		throw new Error( `RainPuddleRipplesNode: Unknown rain surface preset "${ presetName }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Pure-time deterministic multi-layer cellular Voronoi raindrop ripple and organic
 * standing puddle mask TSL node generator.
 *
 * Evaluates two offset, rotated cellular raindrop layers at staggered phase frequencies
 * over `positionWorld.xz` with expanding concentric damped sine waves and zero `pow()`
 * NaN hazards.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Ripple and puddle configuration.
 * @param {Node<vec3>} [options.worldPosNode=positionWorld] - Optional world-space 3D position node.
 * @param {(number|Node<float>)} [options.time=0.0] - Deterministic animation time in seconds.
 * @param {(number|Node<float>)} [options.rainIntensity=1.0] - Rain intensity multiplier (`0` = calm puddles, `1` = steady rain, `2` = heavy downpour).
 * @param {(number|Node<float>)} [options.puddleCoverage=0.48] - Fraction of ground covered by standing puddles in `[0, 1]`.
 * @param {(number|Node<float>)} [options.rippleScale=2.4] - World-space frequency of the raindrop cellular grid.
 * @param {(number|Node<float>)} [options.rippleStrength=0.32] - Normal perturbation strength of concentric raindrop rings.
 * @param {(number|Node<float>)} [options.puddleScale=0.28] - World-space spatial frequency of organic puddle shapes.
 * @return {{normalOffset: Node<vec3>, rippleHeight: Node<float>, puddleMask: Node<float>, uniforms: {time: Node<float>, rainIntensity: Node<float>, puddleCoverage: Node<float>, rippleScale: Node<float>, rippleStrength: Node<float>, puddleScale: Node<float>}}} Animated ripple perturbation nodes and live uniforms.
 */
export function rainRipplesNormalNode( options = {} ) {

	const opts = options || {};
	const defaults = RAIN_SURFACE_PRESETS.WET_ASPHALT;

	const samplePos = ( opts.worldPosNode && opts.worldPosNode.isNode ) ? vec3( opts.worldPosNode ) : positionWorld;
	const worldXZ = vec2( samplePos.x, samplePos.z ).toConst();

	const time = _toFloatUniform( opts.time, 0.0 );
	const rainIntensity = _toFloatUniform( opts.rainIntensity, defaults.rainIntensity );
	const puddleCoverage = _toFloatUniform( opts.puddleCoverage, defaults.puddleCoverage );
	const rippleScale = _toFloatUniform( opts.rippleScale, defaults.rippleScale );
	const rippleStrength = _toFloatUniform( opts.rippleStrength, defaults.rippleStrength );
	const puddleScale = _toFloatUniform( opts.puddleScale, defaults.puddleScale );

	// 1. Multi-octave rotated 2D value noise puddle mask on positionWorld.xz
	const safePuddleScale = max( puddleScale, float( 1e-4 ) );
	const puddleNoise = _fbmPuddle2D( worldXZ.mul( safePuddleScale ) ).toConst();
	const cov = clamp( puddleCoverage, float( 0.0 ), float( 1.0 ) ).toConst();
	const threshold = float( 0.88 ).sub( cov.mul( 0.76 ) ).toConst();
	const rawPuddle = smoothstep( threshold.sub( 0.11 ), threshold.add( 0.11 ), puddleNoise );
	const dryGate = smoothstep( float( 0.0 ), float( 0.04 ), cov );
	const floodedBoost = smoothstep( float( 0.96 ), float( 1.0 ), cov );
	const puddleMask = clamp(
		mix( rawPuddle.mul( dryGate ), float( 1.0 ), floodedBoost ),
		float( 0.0 ),
		float( 1.0 )
	).toConst();

	// 2. Dual staggered cellular Voronoi raindrop layers at offset scales and phase frequencies
	const safeRippleScale = max( rippleScale, float( 0.05 ) );
	const safeIntensity = clamp( rainIntensity, float( 0.0 ), float( 2.0 ) ).toConst();
	const uvLayer1 = worldXZ.mul( safeRippleScale ).toConst();

	// Rotate layer 2 by ~37 degrees, scale 1.63x, and offset so rings never align on a grid
	const cosR = float( 0.7986 );
	const sinR = float( 0.6018 );
	const uvLayer2 = vec2(
		uvLayer1.x.mul( cosR ).sub( uvLayer1.y.mul( sinR ) ),
		uvLayer1.x.mul( sinR ).add( uvLayer1.y.mul( cosR ) )
	).mul( 1.63 ).add( vec2( 13.7, 29.4 ) ).toConst();

	const t1 = time.mul( float( 0.85 ).add( safeIntensity.mul( 0.35 ) ) );
	const t2 = time.mul( float( 1.28 ).add( safeIntensity.mul( 0.48 ) ) ).add( 0.53 );

	const layer1 = _rainRippleLayer( uvLayer1, t1, safeIntensity ).toConst();
	const layer2 = _rainRippleLayer( uvLayer2, t2, safeIntensity ).toConst();

	// Inverse-rotate layer 2 gradient back into world XZ frame
	const grad2X = layer2.x.mul( cosR ).add( layer2.y.mul( sinR ) );
	const grad2Z = layer2.y.mul( cosR ).sub( layer2.x.mul( sinR ) );

	const combinedGradX = layer1.x.add( grad2X.mul( 0.68 ) );
	const combinedGradZ = layer1.y.add( grad2Z.mul( 0.68 ) );
	const combinedHeight = layer1.z.add( layer2.z.mul( 0.68 ) );

	const clampedStrength = max( rippleStrength, float( 0.0 ) ).toConst();
	const normalOffset = vec3( combinedGradX, float( 0.0 ), combinedGradZ )
		.mul( clampedStrength )
		.mul( puddleMask );
	const rippleHeight = combinedHeight.mul( clampedStrength ).mul( puddleMask );

	return {
		normalOffset,
		rippleHeight,
		puddleMask,
		uniforms: {
			time,
			rainIntensity,
			puddleCoverage,
			rippleScale,
			rippleStrength,
			puddleScale
		}
	};

}

/**
 * Builds a ready-to-render WebGPU `MeshPhysicalNodeMaterial` for rainy streets, wet
 * plazas, and damp architectural stone with porous water-film darkening, mirror-smooth
 * puddles, wet clearcoat, and animated concentric raindrop normal ripples.
 *
 * Exposes `material.userData.rainUniforms` and `material.setTime( t )` (as well as
 * `material.userData.setTime( t )`) for deterministic offline animation.
 *
 * @param {(Object|string)} [options={}] - Configuration options or preset name from {@link RAIN_SURFACE_PRESETS}.
 * @param {Object} [presetOverrides] - Optional overrides when the first argument is a preset name string.
 * @return {MeshPhysicalNodeMaterial} Configured WebGPU rain puddle surface material.
 */
export function createRainPuddleMaterial( options = {}, presetOverrides = undefined ) {

	let opts;

	if ( typeof options === 'string' ) {

		opts = Object.assign( {}, presetOverrides || {}, { preset: options } );

	} else {

		opts = options || {};

	}

	const presetKey = _resolveRainPresetKey( opts.preset !== undefined ? opts.preset : 'WET_ASPHALT' );
	const preset = RAIN_SURFACE_PRESETS[ presetKey ];

	const ripples = rainRipplesNormalNode( {
		worldPosNode: opts.worldPosNode,
		time: opts.time !== undefined ? opts.time : 0.0,
		rainIntensity: opts.rainIntensity !== undefined ? opts.rainIntensity : preset.rainIntensity,
		puddleCoverage: opts.puddleCoverage !== undefined ? opts.puddleCoverage : preset.puddleCoverage,
		rippleScale: opts.rippleScale !== undefined ? opts.rippleScale : preset.rippleScale,
		rippleStrength: opts.rippleStrength !== undefined ? opts.rippleStrength : preset.rippleStrength,
		puddleScale: opts.puddleScale !== undefined ? opts.puddleScale : preset.puddleScale
	} );

	const wetDarken = _toFloatUniform( opts.wetDarken, preset.wetDarken );
	const dryRoughness = _toFloatUniform( opts.dryRoughness, preset.dryRoughness );
	const puddleRoughness = _toFloatUniform( opts.puddleRoughness, preset.puddleRoughness );
	const clearcoatStrength = _toFloatUniform( opts.clearcoatStrength, preset.clearcoatStrength );
	const baseColor = _toColorUniform( opts.baseColor !== undefined ? opts.baseColor : opts.color, preset.baseColor );
	const puddleTint = _toColorUniform( opts.puddleTint, preset.puddleTint );

	const grainScale = opts.grainScale !== undefined ? Number( opts.grainScale ) : preset.grainScale;
	const grainStrength = opts.grainStrength !== undefined ? Number( opts.grainStrength ) : preset.grainStrength;
	const clearcoatRoughness = opts.clearcoatRoughness !== undefined ? opts.clearcoatRoughness : preset.clearcoatRoughness;
	const ior = opts.ior !== undefined ? opts.ior : preset.ior;

	const material = new MeshPhysicalNodeMaterial( {
		roughness: preset.dryRoughness,
		metalness: opts.metalness !== undefined ? opts.metalness : 0.0,
		ior,
		clearcoat: preset.clearcoatStrength,
		clearcoatRoughness,
		side: opts.side !== undefined ? opts.side : FrontSide
	} );
	material.name = `Rusty3JS_RAIN_${ presetKey }`;

	// Gate standing puddles to upward-facing geometry so vertical curbs/walls stay wet-damp without horizontal ripples
	const upSupport = _safeUpwardSupportMask().toConst();
	const puddleMask = ripples.puddleMask.mul( upSupport ).toConst();

	// 1. Porous asphalt/stone micro-grain & capillary damp halo around puddle edges
	const samplePos = ( opts.worldPosNode && opts.worldPosNode.isNode ) ? vec3( opts.worldPosNode ) : positionWorld;
	const worldXZ = vec2( samplePos.x, samplePos.z ).toConst();
	const grainCoord = worldXZ.mul( Math.max( grainScale, 0.1 ) );
	const grainA = _valueNoise2D( grainCoord ).toConst();
	const grainB = _valueNoise2D( grainCoord.mul( 2.31 ).add( vec2( 17.4, 9.2 ) ) ).toConst();
	const microGrain = grainA.mul( 0.65 ).add( grainB.mul( 0.35 ) ).sub( 0.5 ).toConst();

	const rainPresence = smoothstep( float( 0.0 ), float( 0.08 ), ripples.uniforms.puddleCoverage.add( ripples.uniforms.rainIntensity.mul( 0.25 ) ) );
	const dampMask = clamp(
		puddleMask.mul( 1.55 ).add( grainA.mul( 0.22 ).mul( rainPresence ) ),
		float( 0.0 ),
		float( 1.0 )
	).toConst();

	// 2. Physical water-film index-of-refraction darkening on porous wet stone/asphalt
	const drySource = ( opts.colorNode && opts.colorNode.isNode ) ? vec3( opts.colorNode ) : baseColor;
	const dryAlbedo = drySource.mul( float( 1.0 ).add( microGrain.mul( grainStrength ) ) );
	const darkenFactor = float( 1.0 ).sub( dampMask.mul( clamp( wetDarken, float( 0.0 ), float( 0.88 ) ) ) );
	const darkenedAlbedo = dryAlbedo.mul( darkenFactor );
	const finalAlbedo = mix( darkenedAlbedo, puddleTint, puddleMask.mul( 0.32 ) );

	material.colorNode = max( finalAlbedo, vec3( 0.0 ) );

	// 3. Smooth roughness drop from dry porous surface (~0.78) down to mirror-smooth puddles (0.04)
	const dryR = dryRoughness.add( microGrain.mul( grainStrength * 0.65 ) );
	const dampR = mix( dryR, dryR.mul( 0.62 ), dampMask );
	const surfaceRoughness = mix( dampR, puddleRoughness, puddleMask );
	material.roughnessNode = clamp( surfaceRoughness, float( 0.02 ), float( 0.98 ) );

	// 4. Wet water-film clearcoat over puddles (clearcoatNode = puddleMask * clearcoatStrength)
	material.clearcoatNode = clamp( puddleMask.mul( clearcoatStrength ), float( 0.0 ), float( 1.0 ) );

	// 5. Orthonormal local-tangent normal perturbation + transformNormalToView for physically rippled lighting & SSR
	const baseLocalNormal = _safeNormalize3( normalLocal, vec3( 0.0, 1.0, 0.0 ) ).toConst();
	const refAxis = select( abs( baseLocalNormal.y ).lessThan( 0.99 ), vec3( 0.0, 1.0, 0.0 ), vec3( 0.0, 0.0, 1.0 ) );
	const localTangent = _safeNormalize3( cross( refAxis, baseLocalNormal ), vec3( 1.0, 0.0, 0.0 ) ).toConst();
	const localBitangent = _safeNormalize3( cross( baseLocalNormal, localTangent ), vec3( 0.0, 0.0, 1.0 ) ).toConst();

	// Subtle porous aggregate micro-bump on dry areas blended seamlessly into rippled mirror water in puddles
	const dryBumpAmp = float( grainStrength * 0.35 ).mul( float( 1.0 ).sub( puddleMask ) );
	const perturbU = ripples.normalOffset.x.mul( upSupport ).add( grainA.sub( 0.5 ).mul( dryBumpAmp ) );
	const perturbV = ripples.normalOffset.z.mul( upSupport ).add( grainB.sub( 0.5 ).mul( dryBumpAmp ) );

	const perturbedLocalNormal = _safeNormalize3(
		baseLocalNormal
			.add( localTangent.mul( perturbU ) )
			.add( localBitangent.mul( perturbV ) ),
		baseLocalNormal
	);
	const rippledViewNormal = _safeTransformNormalToView( perturbedLocalNormal );

	material.normalNode = rippledViewNormal;
	material.clearcoatNormalNode = rippledViewNormal;

	const rainUniforms = {
		time: ripples.uniforms.time,
		rainIntensity: ripples.uniforms.rainIntensity,
		puddleCoverage: ripples.uniforms.puddleCoverage,
		rippleScale: ripples.uniforms.rippleScale,
		rippleStrength: ripples.uniforms.rippleStrength,
		puddleScale: ripples.uniforms.puddleScale,
		wetDarken,
		dryRoughness,
		puddleRoughness,
		clearcoatStrength,
		baseColor,
		puddleTint
	};

	const setTime = ( t ) => {

		if ( ripples.uniforms.time.isUniformNode ) ripples.uniforms.time.value = t;

	};

	material.userData.rainPreset = presetKey;
	material.userData.rainUniforms = rainUniforms;
	material.userData.puddleMaskNode = puddleMask;
	material.userData.rippleHeightNode = ripples.rippleHeight;
	material.userData.setTime = setTime;
	material.setTime = setTime;

	return material;

}
