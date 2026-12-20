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
	min,
	mix,
	positionGeometry,
	positionLocal,
	positionViewDirection,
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

const TWO_PI = Math.PI * 2.0;
const GRAVITY = 9.81;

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
 * Deterministic 2D hash-without-sine returning pseudo-random offsets in `[0, 1)^2`.
 * Identical across GPU vendors and free of trig precision drift.
 *
 * @private
 * @param {Node<vec2>} p - 2D cell coordinate.
 * @return {Node<vec2>} Deterministic hash vector in `[0, 1)^2`.
 */
const _hash22 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const p3 = fract( vec3( p.x, p.y, p.x ).mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( p3, p3.yzx.add( vec3( 33.33 ) ) );
	p3.addAssign( vec3( d ) );
	return fract( vec2( p3.x.add( p3.y ).mul( p3.z ), p3.x.add( p3.z ).mul( p3.y ) ) );

}, { p: 'vec2', return: 'vec2' } );

/**
 * Smooth 2D quintic value noise in `[0, 1]` for organic water foam breakup and micro-ripples.
 *
 * @private
 * @param {Node<vec2>} p - 2D sample coordinate.
 * @return {Node<float>} Smooth noise value in `[0, 1]`.
 */
const _valueNoise2D = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const i = floor( p ).toConst();
	const f = fract( p ).toConst();
	const u = f.mul( f ).mul( f ).mul( f.mul( f.mul( 6.0 ).sub( 15.0 ) ).add( 10.0 ) ).toConst();

	const a = _hash22( i ).x;
	const b = _hash22( i.add( vec2( 1.0, 0.0 ) ) ).x;
	const c = _hash22( i.add( vec2( 0.0, 1.0 ) ) ).x;
	const d = _hash22( i.add( vec2( 1.0, 1.0 ) ) ).x;

	return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );

}, { p: 'vec2', return: 'float' } );

/**
 * Single animated 2D Voronoi cellular caustic ridge layer using branchless F2 - F1
 * cell-edge detection sharpened by explicit cubic multiplication (zero `pow()`).
 *
 * @private
 * @param {Node<vec2>} uv - Scaled 2D caustic projection coordinate.
 * @param {Node<float>} phase - Animated orbital cell phase.
 * @param {Node<float>} sharpness - Inverse ridge width controlling filament crispness.
 * @return {Node<float>} Caustic filament intensity in `[0, 1]`.
 */
const _voronoiCausticLayer = /*@__PURE__*/ Fn( ( [ uv, phase, sharpness ] ) => {

	const cell = floor( uv ).toConst();
	const frac = fract( uv ).toConst();
	const d1 = float( 8.0 ).toVar();
	const d2 = float( 8.0 ).toVar();

	Loop(
		{ start: int( - 1 ), end: int( 1 ), type: 'int', condition: '<=', name: 'dy' },
		{ start: int( - 1 ), end: int( 1 ), type: 'int', condition: '<=', name: 'dx' },
		( { dy, dx } ) => {

			const neighbor = vec2( float( dx ), float( dy ) );
			const h = _hash22( cell.add( neighbor ) ).toConst();
			const orbit = vec2(
				sin( phase.add( h.x.mul( 6.2831853 ) ) ),
				cos( phase.mul( 0.87 ).add( h.y.mul( 6.2831853 ) ) )
			).mul( 0.38 ).add( 0.5 );

			const diff = neighbor.add( orbit ).sub( frac );
			const dist = sqrt( max( dot( diff, diff ), float( 1e-6 ) ) ).toConst();

			const isCloser = dist.lessThan( d1 );
			d2.assign( select( isCloser, d1, min( d2, dist ) ) );
			d1.assign( select( isCloser, dist, d1 ) );

		}
	);

	const edgeDist = max( d2.sub( d1 ), float( 0.0 ) );
	const filament = clamp( float( 1.0 ).sub( edgeDist.mul( sharpness ) ), float( 0.0 ), float( 1.0 ) ).toConst();
	const filament2 = filament.mul( filament ).toConst();

	return filament2.mul( filament );

}, { uv: 'vec2', phase: 'float', sharpness: 'float', return: 'float' } );

/**
 * Dual-layer counter-drifting interference Voronoi caustic intensity evaluator.
 *
 * @private
 * @param {Node<vec2>} baseUV - Projected 2D coordinate.
 * @param {Node<float>} t - Scaled animation time.
 * @param {Node<float>} sharpness - Filament sharpness parameter.
 * @return {Node<float>} Combined caustic intensity.
 */
const _dualCausticIntensity = /*@__PURE__*/ Fn( ( [ baseUV, t, sharpness ] ) => {

	const uvA = baseUV.add( vec2( t.mul( 0.24 ), t.mul( 0.17 ) ) );
	// Rotate layer B by ~37 degrees and scale 1.37x for interference web breakup
	const rotB = vec2(
		baseUV.x.mul( 0.7986 ).sub( baseUV.y.mul( 0.6018 ) ),
		baseUV.x.mul( 0.6018 ).add( baseUV.y.mul( 0.7986 ) )
	).mul( 1.37 ).add( vec2( t.mul( - 0.19 ), t.mul( 0.27 ) ) );

	const layerA = _voronoiCausticLayer( uvA, t.mul( 1.35 ), sharpness ).toConst();
	const layerB = _voronoiCausticLayer( rotB, t.mul( 1.05 ).add( 2.1 ), sharpness ).toConst();

	return clamp(
		layerA.add( layerB ).mul( 0.65 ).add( layerA.mul( layerB ).mul( 1.85 ) ),
		float( 0.0 ),
		float( 1.6 )
	);

}, { baseUV: 'vec2', t: 'float', sharpness: 'float', return: 'float' } );

/**
 * Evaluates view-dependent `abs( dot( N, V ) )` when compiled inside a full camera-aware
 * material context, falling back smoothly to `localNormal.y` in standalone fragment tests.
 *
 * @private
 * @param {Node<vec3>} viewNormal - Unit surface normal in view space.
 * @param {Node<vec3>} localNormal - Unit surface normal in local space.
 * @return {Node<float>} Clamped grazing cosine in `[0, 1]`.
 */
const _safeWaterNdv = /*@__PURE__*/ Fn( ( [ viewNormal, localNormal ], builder ) => {

	if ( builder && builder.camera ) {

		return clamp( abs( dot( viewNormal, positionViewDirection ) ), float( 0.0 ), float( 1.0 ) );

	}

	return clamp( abs( localNormal.y ), float( 0.0 ), float( 1.0 ) );

} );

/**
 * Transforms a local-space surface normal to view space when compiled with an active camera,
 * falling back cleanly to the local normal in camera-less standalone snippet builds.
 *
 * @private
 * @param {Node<vec3>} localNormal - Unit surface normal in local space.
 * @return {Node<vec3>} Surface normal in view space (or local space when camera-less).
 */
const _safeTransformNormalToView = /*@__PURE__*/ Fn( ( [ localNormal ], builder ) => {

	if ( builder && builder.camera ) {

		return transformNormalToView( localNormal );

	}

	return localNormal;

} );

const DEFAULT_WAVES = [
	{ dir: [ 0.86, 0.51 ], steepness: 0.18, wavelength: 14.0, speed: 1.0, phase: 0.0 },
	{ dir: [ 0.34, 0.94 ], steepness: 0.14, wavelength: 8.2, speed: 1.08, phase: 1.3 },
	{ dir: [ - 0.62, 0.78 ], steepness: 0.11, wavelength: 4.6, speed: 1.16, phase: 2.7 },
	{ dir: [ 0.95, - 0.31 ], steepness: 0.08, wavelength: 2.3, speed: 1.25, phase: 4.1 }
];

/**
 * Frozen catalog of physically calibrated WebGPU water presets for {@link createWaterMaterial}.
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const WATER_PRESETS = /*@__PURE__*/ _deepFreeze( {

	OCEAN_GOLDEN: {
		name: 'OCEAN_GOLDEN',
		label: 'Golden Hour Ocean',
		deepColor: 0x052038,
		shallowColor: 0x167486,
		skyColor: 0xffc688,
		foamColor: 0xf7f2e8,
		amplitude: 0.34,
		choppiness: 0.72,
		speed: 1.0,
		foamThreshold: 0.72,
		opacity: 0.94,
		roughness: 0.06,
		clearcoat: 0.96,
		clearcoatRoughness: 0.04,
		ior: 1.333,
		rippleScale: 2.2,
		rippleStrength: 0.22,
		depthAttenuation: 0.65,
		fresnelStrength: 0.28,
		waves: DEFAULT_WAVES
	},

	POOL_STUDIO: {
		name: 'POOL_STUDIO',
		label: 'Studio Swimming Pool',
		deepColor: 0x0a6c8e,
		shallowColor: 0x4ad8e8,
		skyColor: 0xdff4ff,
		foamColor: 0xf4fcff,
		amplitude: 0.065,
		choppiness: 0.38,
		speed: 0.85,
		foamThreshold: 0.78,
		opacity: 0.82,
		roughness: 0.04,
		clearcoat: 1.0,
		clearcoatRoughness: 0.03,
		ior: 1.333,
		rippleScale: 6.0,
		rippleStrength: 0.12,
		depthAttenuation: 0.35,
		fresnelStrength: 0.65,
		waves: [
			{ dir: [ 0.91, 0.41 ], steepness: 0.12, wavelength: 4.2, speed: 0.95, phase: 0.2 },
			{ dir: [ - 0.45, 0.89 ], steepness: 0.10, wavelength: 2.6, speed: 1.05, phase: 1.7 },
			{ dir: [ 0.58, - 0.81 ], steepness: 0.08, wavelength: 1.5, speed: 1.15, phase: 3.1 },
			{ dir: [ - 0.88, - 0.47 ], steepness: 0.06, wavelength: 0.85, speed: 1.28, phase: 4.8 }
		]
	},

	POND_STILL: {
		name: 'POND_STILL',
		label: 'Still Reflective Pond',
		deepColor: 0x0d2822,
		shallowColor: 0x2c5c4a,
		skyColor: 0xc2d8df,
		foamColor: 0xe6ece4,
		amplitude: 0.025,
		choppiness: 0.22,
		speed: 0.55,
		foamThreshold: 0.88,
		opacity: 0.90,
		roughness: 0.03,
		clearcoat: 1.0,
		clearcoatRoughness: 0.02,
		ior: 1.333,
		rippleScale: 4.5,
		rippleStrength: 0.07,
		depthAttenuation: 0.72,
		fresnelStrength: 0.90,
		waves: [
			{ dir: [ 0.78, 0.62 ], steepness: 0.08, wavelength: 5.6, speed: 0.85, phase: 0.5 },
			{ dir: [ - 0.36, 0.93 ], steepness: 0.07, wavelength: 3.4, speed: 0.96, phase: 2.1 },
			{ dir: [ 0.92, - 0.39 ], steepness: 0.05, wavelength: 2.0, speed: 1.08, phase: 3.4 },
			{ dir: [ - 0.71, - 0.70 ], steepness: 0.04, wavelength: 1.1, speed: 1.18, phase: 5.0 }
		]
	},

	STORM_CHOP: {
		name: 'STORM_CHOP',
		label: 'Stormy Ocean Chop',
		deepColor: 0x06151e,
		shallowColor: 0x1a4854,
		skyColor: 0x768999,
		foamColor: 0xeef3f6,
		amplitude: 0.68,
		choppiness: 0.92,
		speed: 1.45,
		foamThreshold: 0.38,
		opacity: 0.97,
		roughness: 0.16,
		clearcoat: 0.75,
		clearcoatRoughness: 0.14,
		ior: 1.333,
		rippleScale: 4.8,
		rippleStrength: 0.24,
		depthAttenuation: 0.82,
		fresnelStrength: 0.78,
		waves: [
			{ dir: [ 0.94, 0.34 ], steepness: 0.22, wavelength: 18.0, speed: 1.05, phase: 0.0 },
			{ dir: [ 0.55, 0.83 ], steepness: 0.19, wavelength: 10.5, speed: 1.14, phase: 1.1 },
			{ dir: [ - 0.38, 0.92 ], steepness: 0.16, wavelength: 5.4, speed: 1.24, phase: 2.6 },
			{ dir: [ 0.82, - 0.57 ], steepness: 0.13, wavelength: 2.6, speed: 1.38, phase: 3.9 }
		]
	}

} );

/**
 * Normalizes a 4-wave Gerstner wave train definition array on the CPU so directions are
 * unit length, wavelengths are strictly positive, and relative amplitude shares sum to `1`.
 *
 * @private
 * @param {Array<Object>} [rawWaves] - Optional user wave definitions.
 * @return {Array<{dx: number, dz: number, k: number, omega: number, steepness: number, ampShare: number, phase: number}>} Normalized 4-wave list.
 */
function _normalizeWaves( rawWaves ) {

	const source = Array.isArray( rawWaves ) && rawWaves.length > 0 ? rawWaves : DEFAULT_WAVES;
	const waves = [];
	let shareSum = 0;

	for ( let i = 0; i < 4; i ++ ) {

		const fallback = DEFAULT_WAVES[ i ];
		const w = source[ i ] || fallback;
		const dir = w.dir || fallback.dir;
		const rawX = Array.isArray( dir ) ? dir[ 0 ] : ( dir.x !== undefined ? dir.x : fallback.dir[ 0 ] );
		const rawZ = Array.isArray( dir ) ? dir[ 1 ] : ( dir.y !== undefined ? dir.y : ( dir.z !== undefined ? dir.z : fallback.dir[ 1 ] ) );
		const len = Math.hypot( rawX, rawZ ) || 1.0;

		const wavelength = Math.max( Number( w.wavelength !== undefined ? w.wavelength : fallback.wavelength ), 0.05 );
		const k = TWO_PI / wavelength;
		const steepness = Math.max( Number( w.steepness !== undefined ? w.steepness : fallback.steepness ), 0.0 );
		const speedMul = Number( w.speed !== undefined ? w.speed : fallback.speed );
		const omega = Math.sqrt( GRAVITY * k ) * speedMul;
		const phase = Number( w.phase !== undefined ? w.phase : fallback.phase );
		const rawAmp = steepness / k;

		shareSum += rawAmp;
		waves.push( { dx: rawX / len, dz: rawZ / len, k, omega, steepness, rawAmp, phase } );

	}

	const invSum = shareSum > 1e-6 ? 1.0 / shareSum : 0.25;

	return waves.map( ( w ) => ( {
		dx: w.dx,
		dz: w.dz,
		k: w.k,
		omega: w.omega,
		steepness: w.steepness,
		ampShare: w.rawAmp * invSum,
		phase: w.phase
	} ) );

}

/**
 * Resolves a preset key case-insensitively against {@link WATER_PRESETS}.
 *
 * @private
 * @param {string} [presetName='OCEAN_GOLDEN'] - Requested preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolveWaterPresetKey( presetName = 'OCEAN_GOLDEN' ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( 'WaterSurfaceNode: Preset name must be a non-empty string.' );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! WATER_PRESETS[ key ] ) {

		const available = Object.keys( WATER_PRESETS ).join( ', ' );
		throw new Error( `WaterSurfaceNode: Unknown water preset "${ presetName }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Evaluates the 4-wave analytical Gerstner wave sum (displacement, tangent/binormal
 * cross-product surface normal, Jacobian foam mask, and normalized elevation) at a given
 * 2D horizontal coordinate `( x, z )`.
 *
 * @private
 * @param {Array<Object>} normalizedWaves - Pre-normalized 4-wave parameters.
 * @param {Node<float>} timeNode - Live time uniform.
 * @param {Node<float>} amplitudeNode - Live wave amplitude uniform.
 * @param {Node<float>} choppinessNode - Live choppiness uniform.
 * @param {Node<float>} speedNode - Live speed uniform.
 * @param {Node<vec2>} sampleXZ - Horizontal coordinate `( x, z )` to sample.
 * @return {{offset: Node<vec3>, normal: Node<vec3>, foamMask: Node<float>, heightNorm: Node<float>}} Analytical wave outputs.
 */
function _buildGerstnerEvaluation( normalizedWaves, timeNode, amplitudeNode, choppinessNode, speedNode, sampleXZ ) {

	const safeAmp = max( amplitudeNode, float( 0.0 ) );
	const safeChop = max( choppinessNode, float( 0.0 ) );
	const tScaled = timeNode.mul( speedNode );

	let offX = float( 0.0 );
	let offY = float( 0.0 );
	let offZ = float( 0.0 );

	let tx = float( 1.0 );
	let ty = float( 0.0 );
	let tz = float( 0.0 );

	let bx = float( 0.0 );
	let by = float( 0.0 );
	let bz = float( 1.0 );

	let sumPinch = float( 0.0 );

	for ( let i = 0; i < normalizedWaves.length; i ++ ) {

		const w = normalizedWaves[ i ];
		const dx = float( w.dx );
		const dz = float( w.dz );
		const k = float( w.k );
		const invK = float( 1.0 / w.k );

		// Vertical amplitude and exact slope alpha = k * A
		const ampI = safeAmp.mul( w.ampShare );
		const alphaI = ampI.mul( k );

		// Clamp horizontal Jacobian steepness beta <= 0.21 per wave so 4-wave sum <= 0.84 < 1.0
		// Guaranteeing zero trochoid self-intersection and strictly positive N.y > 0.16
		const betaI = min( alphaI.mul( safeChop ).mul( 1.6 ), float( 0.21 ) );
		const horizI = betaI.mul( invK );

		const theta = sampleXZ.x.mul( dx ).add( sampleXZ.y.mul( dz ) ).mul( k )
			.sub( tScaled.mul( w.omega ) )
			.add( w.phase );

		const s = sin( theta );
		const c = cos( theta );

		// Gerstner trochoidal displacement
		offX = offX.add( dx.mul( horizI ).mul( c ) );
		offY = offY.add( ampI.mul( s ) );
		offZ = offZ.add( dz.mul( horizI ).mul( c ) );

		// Analytical partial derivatives T = dP/dx and B = dP/dz
		const betaSin = betaI.mul( s );
		const alphaCos = alphaI.mul( c );
		const dxx = float( w.dx * w.dx );
		const dzz = float( w.dz * w.dz );
		const dxz = float( w.dx * w.dz );

		tx = tx.sub( dxx.mul( betaSin ) );
		ty = ty.add( dx.mul( alphaCos ) );
		tz = tz.sub( dxz.mul( betaSin ) );

		bx = bx.sub( dxz.mul( betaSin ) );
		by = by.add( dz.mul( alphaCos ) );
		bz = bz.sub( dzz.mul( betaSin ) );

		// Horizontal wave crest convergence (Jacobian pinch)
		sumPinch = sumPinch.add( max( betaSin, float( 0.0 ) ) );

	}

	const offset = vec3( offX, offY, offZ );
	const tangent = vec3( tx, ty, tz );
	const binormal = vec3( bx, by, bz );

	// Right-handed Y-up cross product: B x T points +Y at rest
	const rawNormal = cross( binormal, tangent );
	const normal = _safeNormalize3( rawNormal, vec3( 0.0, 1.0, 0.0 ) );

	// Normalized crest elevation in [0, 1] (0.5 at mean water line, 1.0 at peak crests)
	const heightNorm = clamp(
		offY.div( max( safeAmp, float( 1e-4 ) ) ).mul( 0.5 ).add( 0.5 ),
		float( 0.0 ),
		float( 1.0 )
	);

	// Continuous crest foam mask in [0, 1] combining horizontal Jacobian compression + crest elevation
	const pinchNorm = clamp( sumPinch.mul( 1.55 ), float( 0.0 ), float( 1.0 ) );
	const crestBoost = smoothstep( float( 0.42 ), float( 0.96 ), heightNorm );
	const foamMask = clamp( pinchNorm.mul( 0.65 ).add( crestBoost.mul( 0.45 ) ), float( 0.0 ), float( 1.0 ) );

	return { offset, normal, foamMask, heightNorm };

}

/**
 * 4-wave analytical Gerstner displacement and surface normal TSL node generator.
 * Pure-time deterministic: driven strictly by live `time`, `amplitude`, `choppiness`, and
 * `speed` uniforms so sub-frame motion blur renders identically across frames.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Gerstner wave configuration.
 * @param {Array<{dir: Array<number>, steepness: number, wavelength: number, speed: number, phase?: number}>} [options.waves] - Optional 4-wave train definitions.
 * @param {(number|Node<float>)} [options.time=0.0] - Simulation time in seconds.
 * @param {(number|Node<float>)} [options.amplitude=0.34] - Peak wave amplitude in world units.
 * @param {(number|Node<float>)} [options.choppiness=0.72] - Horizontal trochoidal steepness multiplier.
 * @param {(number|Node<float>)} [options.speed=1.0] - Global wave phase speed multiplier.
 * @return {{positionNode: Node<vec3>, normalNode: Node<vec3>, foamMaskNode: Node<float>, uniforms: {time: Node<float>, amplitude: Node<float>, choppiness: Node<float>, speed: Node<float>}}} Analytical Gerstner output nodes and live uniforms.
 */
export function gerstnerWavesNode( options = {} ) {

	const opts = options || {};
	const normalizedWaves = _normalizeWaves( opts.waves );

	const time = _toFloatUniform( opts.time, 0.0 );
	const amplitude = _toFloatUniform( opts.amplitude, WATER_PRESETS.OCEAN_GOLDEN.amplitude );
	const choppiness = _toFloatUniform( opts.choppiness, WATER_PRESETS.OCEAN_GOLDEN.choppiness );
	const speed = _toFloatUniform( opts.speed, WATER_PRESETS.OCEAN_GOLDEN.speed );

	// Vertex displacement evaluates at pre-displacement positionLocal.xz
	const vertexEval = _buildGerstnerEvaluation(
		normalizedWaves,
		time,
		amplitude,
		choppiness,
		speed,
		vec2( positionLocal.x, positionLocal.z )
	);

	// Analytical normal & foam mask evaluate per-fragment at undisplaced positionGeometry.xz
	const fragEval = _buildGerstnerEvaluation(
		normalizedWaves,
		time,
		amplitude,
		choppiness,
		speed,
		vec2( positionGeometry.x, positionGeometry.z )
	);

	const positionNode = positionLocal.add( vertexEval.offset );
	const normalNode = fragEval.normal;
	const foamMaskNode = fragEval.foamMask;

	return {
		positionNode,
		normalNode,
		foamMaskNode,
		uniforms: { time, amplitude, choppiness, speed }
	};

}

/**
 * Animated dual-layer interference Voronoi procedural water caustics TSL node.
 * Projectable onto pool floors, ocean beds, or submerged architecture with optional
 * prismatic chromatic dispersion and live `time` / `scale` uniforms.
 *
 * @tsl
 * @function
 * @param {(Node<vec3>|Object|null)} [worldPosNode=positionWorld] - World-space 3D position node (or options object if omitted).
 * @param {Object} [options={}] - Caustics configuration.
 * @param {(number|Node<float>)} [options.time=0.0] - Animation time in seconds.
 * @param {(number|Node<float>)} [options.scale=1.2] - World-space caustic cell frequency.
 * @param {(number|Node<float>)} [options.speed=1.0] - Animation drift speed multiplier.
 * @param {(number|Node<float>)} [options.intensity=1.0] - Overall luminous intensity multiplier.
 * @param {(number|Node<float>)} [options.sharpness=2.8] - Filament sharpness controlling caustic web thinness.
 * @param {boolean} [options.chromatic=true] - When `true`, returns a `vec3` with subtle RGB dispersion; when `false`, returns a `float`.
 * @param {(number|Node<float>)} [options.dispersion=0.022] - Chromatic UV offset between R/G/B channels when `chromatic` is enabled.
 * @return {Node<(vec3|float)>} Procedural water caustics node with `.uniforms` and `.setTime( t )` attached.
 */
export function causticsPatternNode( worldPosNode = null, options = undefined ) {

	let posNode = worldPosNode;
	let opts = options;

	if ( worldPosNode && ! worldPosNode.isNode && typeof worldPosNode === 'object' && options === undefined ) {

		opts = worldPosNode;
		posNode = null;

	}

	opts = opts || {};

	const samplePos = posNode && posNode.isNode ? vec3( posNode ) : positionWorld;
	const time = _toFloatUniform( opts.time, 0.0 );
	const scale = _toFloatUniform( opts.scale, 1.2 );
	const speed = _toFloatUniform( opts.speed, 1.0 );
	const intensity = _toFloatUniform( opts.intensity, 1.0 );
	const sharpness = _toFloatUniform( opts.sharpness, 2.8 );
	const dispersion = _toFloatUniform( opts.dispersion, 0.022 );
	const chromatic = opts.chromatic !== false;

	// Angled sunlight projection maps both horizontal floors and vertical pool walls cleanly
	const projUV = vec2( samplePos.x, samplePos.z )
		.add( vec2( samplePos.y.mul( 0.28 ), samplePos.y.mul( - 0.19 ) ) )
		.mul( scale );

	const t = time.mul( speed );

	let resultNode;

	if ( chromatic ) {

		const dispVec = vec2( dispersion, dispersion.mul( 0.65 ) );
		const r = _dualCausticIntensity( projUV.add( dispVec ), t, sharpness );
		const g = _dualCausticIntensity( projUV, t, sharpness );
		const b = _dualCausticIntensity( projUV.sub( dispVec ), t, sharpness );

		resultNode = vec3( r, g, b ).mul( intensity );

	} else {

		resultNode = _dualCausticIntensity( projUV, t, sharpness ).mul( intensity );

	}

	const uniforms = { time, scale, speed, intensity, sharpness, dispersion };
	resultNode.uniforms = uniforms;
	resultNode.setTime = ( tVal ) => {

		if ( time.isUniformNode ) time.value = tVal;

	};

	return resultNode;

}

/**
 * Creates a physically based WebGPU `MeshPhysicalNodeMaterial` for animated water surfaces,
 * combining 4-wave analytical Gerstner displacement, Beer-Lambert shallow-to-deep absorption,
 * NaN-safe 5th-power Schlick Fresnel sky tint, high-frequency ripple micro-normals, and
 * organic crest whitecap foam.
 *
 * Exposes `material.userData.waterUniforms` and `material.userData.setTime( t )` for
 * deterministic frame-by-frame animation and offline sub-frame motion blur.
 *
 * @param {(Object|string)} [options={}] - Configuration options or preset name string from {@link WATER_PRESETS}.
 * @param {Object} [presetOverrides] - Optional overrides when the first argument is a preset name string.
 * @return {MeshPhysicalNodeMaterial} Configured WebGPU water material.
 */
export function createWaterMaterial( options = {}, presetOverrides = undefined ) {

	let opts;

	if ( typeof options === 'string' ) {

		opts = Object.assign( {}, presetOverrides || {}, { preset: options } );

	} else {

		opts = options || {};

	}

	const presetKey = _resolveWaterPresetKey( opts.preset !== undefined ? opts.preset : 'OCEAN_GOLDEN' );
	const preset = WATER_PRESETS[ presetKey ];
	const normalizedWaves = _normalizeWaves( opts.waves || preset.waves );

	const time = _toFloatUniform( opts.time, 0.0 );
	const amplitude = _toFloatUniform( opts.amplitude, preset.amplitude );
	const choppiness = _toFloatUniform( opts.choppiness, preset.choppiness );
	const speed = _toFloatUniform( opts.speed, preset.speed );
	const deepColor = _toColorUniform( opts.deepColor, preset.deepColor );
	const shallowColor = _toColorUniform( opts.shallowColor, preset.shallowColor );
	const skyColor = _toColorUniform( opts.skyColor, preset.skyColor );
	const foamColor = _toColorUniform( opts.foamColor, preset.foamColor );
	const foamThreshold = _toFloatUniform( opts.foamThreshold, preset.foamThreshold );
	const opacity = _toFloatUniform( opts.opacity, preset.opacity );
	const rippleScale = _toFloatUniform( opts.rippleScale, preset.rippleScale );
	const rippleStrength = _toFloatUniform( opts.rippleStrength, preset.rippleStrength );
	const depthAttenuation = _toFloatUniform( opts.depthAttenuation, preset.depthAttenuation );
	const fresnelStrength = _toFloatUniform( opts.fresnelStrength, preset.fresnelStrength );

	const baseRoughness = opts.roughness !== undefined ? opts.roughness : preset.roughness;
	const clearcoat = opts.clearcoat !== undefined ? opts.clearcoat : preset.clearcoat;
	const clearcoatRoughness = opts.clearcoatRoughness !== undefined ? opts.clearcoatRoughness : preset.clearcoatRoughness;
	const ior = opts.ior !== undefined ? opts.ior : preset.ior;
	const initialOpacity = typeof opts.opacity === 'number' ? opts.opacity : preset.opacity;

	const material = new MeshPhysicalNodeMaterial( {
		roughness: baseRoughness,
		metalness: 0.0,
		ior,
		clearcoat,
		clearcoatRoughness,
		transparent: opts.transparent !== undefined ? Boolean( opts.transparent ) : ( initialOpacity < 0.995 ),
		side: opts.side !== undefined ? opts.side : FrontSide
	} );
	material.name = `Rusty3JS_WATER_${ presetKey }`;

	// 1. 4-wave analytical Gerstner vertex displacement + fragment surface derivatives
	const vertexWave = _buildGerstnerEvaluation(
		normalizedWaves,
		time,
		amplitude,
		choppiness,
		speed,
		vec2( positionLocal.x, positionLocal.z )
	);
	const fragWave = _buildGerstnerEvaluation(
		normalizedWaves,
		time,
		amplitude,
		choppiness,
		speed,
		vec2( positionGeometry.x, positionGeometry.z )
	);

	material.positionNode = positionLocal.add( vertexWave.offset );

	// 2. Organic dual-octave value-noise gradient capillary ripples (zero periodic grid artifacts)
	const tRipple = time.mul( speed );
	const baseXZ = vec2( positionGeometry.x, positionGeometry.z );
	const ripCoordA = baseXZ.mul( rippleScale )
		.add( vec2( tRipple.mul( 0.55 ), tRipple.mul( 0.38 ) ) );
	const ripCoordB = vec2(
		baseXZ.x.mul( 0.7986 ).sub( baseXZ.y.mul( 0.6018 ) ),
		baseXZ.x.mul( 0.6018 ).add( baseXZ.y.mul( 0.7986 ) )
	).mul( rippleScale.mul( 2.15 ) ).add( vec2( tRipple.mul( - 0.62 ), tRipple.mul( 0.74 ) ) );

	const eps = float( 0.12 );
	const hA0 = _valueNoise2D( ripCoordA ).toConst();
	const hAx = _valueNoise2D( ripCoordA.add( vec2( eps, float( 0.0 ) ) ) );
	const hAz = _valueNoise2D( ripCoordA.add( vec2( float( 0.0 ), eps ) ) );

	const hB0 = _valueNoise2D( ripCoordB ).toConst();
	const hBx = _valueNoise2D( ripCoordB.add( vec2( eps, float( 0.0 ) ) ) );
	const hBz = _valueNoise2D( ripCoordB.add( vec2( float( 0.0 ), eps ) ) );

	const gradX = hAx.sub( hA0 ).add( hBx.sub( hB0 ).mul( 0.55 ) ).div( eps );
	const gradZ = hAz.sub( hA0 ).add( hBz.sub( hB0 ).mul( 0.55 ) ).div( eps );
	const ripDx = gradX.mul( rippleStrength ).mul( 0.35 );
	const ripDz = gradZ.mul( rippleStrength ).mul( 0.35 );

	const blendedLocalNormal = _safeNormalize3(
		fragWave.normal.add( vec3( ripDx, float( 0.0 ), ripDz ) ),
		vec3( 0.0, 1.0, 0.0 )
	);
	const viewNormal = _safeTransformNormalToView( blendedLocalNormal );
	material.normalNode = viewNormal;

	// 3. Beer-Lambert shallow-to-deep subsurface absorption + subtle grazing sky scatter
	// (PBR clearcoat + IOR 1.333 + scene.environment HDRI handles crisp specular Fresnel reflection)
	const ndv = _safeWaterNdv( viewNormal, blendedLocalNormal );
	const om = clamp( float( 1.0 ).sub( ndv ), float( 0.0 ), float( 1.0 ) ).toConst();
	const om2 = om.mul( om ).toConst();
	const om5 = om2.mul( om2 ).mul( om ); // Explicit 5th-power multiply: ZERO pow(0, y) hazard
	const fresnel = clamp(
		float( 0.02 ).add( float( 0.98 ).mul( om5 ) ).mul( fresnelStrength ),
		float( 0.0 ),
		float( 0.55 )
	);

	// Optical path length grows at grazing angles and in wave troughs; sunlit crests scatter shallow turquoise
	const opticalDepth = float( 1.0 ).sub( fragWave.heightNorm ).mul( 1.35 )
		.add( float( 1.0 ).sub( ndv ).mul( 0.85 ) )
		.add( 0.2 );
	const beerTransmittance = clamp( exp( opticalDepth.negate().mul( depthAttenuation ) ), float( 0.0 ), float( 1.0 ) );
	const bodyColor = mix( deepColor, shallowColor, beerTransmittance );
	const reflectedColor = mix( bodyColor, skyColor, fresnel );

	// 4. Organic crest foam breakup and blending (whitecaps strictly on sharp crests)
	const foamNoiseCoord = baseXZ
		.mul( rippleScale.mul( 0.9 ) )
		.add( vec2( tRipple.mul( 0.35 ), tRipple.mul( - 0.25 ) ) );
	const foamNoiseA = _valueNoise2D( foamNoiseCoord );
	const foamNoiseB = _valueNoise2D( foamNoiseCoord.mul( 2.3 ).add( vec2( 7.1, 3.4 ) ) );
	const foamBreakup = foamNoiseA.mul( 0.65 ).add( foamNoiseB.mul( 0.35 ) ).mul( 0.34 ).sub( 0.17 );
	const foamFactor = smoothstep(
		foamThreshold.sub( 0.12 ),
		foamThreshold.add( 0.12 ),
		fragWave.foamMask.add( foamBreakup )
	).mul( smoothstep( float( 0.35 ), float( 0.72 ), foamNoiseA ) );

	// 5. Optional UE5-style shoreline intersection foam & wet-edge froth (zero pow() calls)
	const shoreOpts = ( opts.shorelineFoam && typeof opts.shorelineFoam === 'object' )
		? opts.shorelineFoam
		: ( opts.shorelineFoam === true ? {} : null );

	let combinedFoam = foamFactor;
	let shoreUniforms = null;

	if ( shoreOpts !== null || opts.shoreDistanceNode !== undefined ) {

		const sOpts = shoreOpts || {};
		const shoreDepthU = _toFloatUniform( sOpts.depthThreshold, 0.85 );
		const shoreStrengthU = _toFloatUniform( sOpts.strength, 0.85 );
		const shoreScaleU = _toFloatUniform( sOpts.scale, 1.4 );
		const shoreSpeedU = _toFloatUniform( sOpts.speed, 1.1 );

		let shoreDistNode = opts.shoreDistanceNode || sOpts.distanceNode || null;

		if ( shoreDistNode === null ) {

			// Analytical radial shoreline / island proximity fallback when no external depth node is supplied
			const centerX = Array.isArray( sOpts.shoreCenter ) ? ( sOpts.shoreCenter[ 0 ] || 0 ) : 0;
			const centerZ = Array.isArray( sOpts.shoreCenter ) ? ( sOpts.shoreCenter[ 1 ] || 0 ) : 0;
			const radiusVal = sOpts.islandRadius !== undefined ? Math.max( 0.01, sOpts.islandRadius ) : 4.5;
			const dVec = vec2( positionWorld.x.sub( centerX ), positionWorld.z.sub( centerZ ) );
			shoreDistNode = abs( sqrt( dot( dVec, dVec ).add( 1e-6 ) ).sub( radiusVal ) );

		}

		const shoreFoam = shorelineFoamNode( shoreDistNode, {
			time,
			depthThreshold: shoreDepthU,
			strength: shoreStrengthU,
			scale: shoreScaleU,
			speed: shoreSpeedU
		} );
		combinedFoam = clamp( max( foamFactor, shoreFoam ), float( 0.0 ), float( 1.0 ) );
		shoreUniforms = {
			depthThreshold: shoreDepthU,
			strength: shoreStrengthU,
			scale: shoreScaleU,
			speed: shoreSpeedU
		};

	}

	material.colorNode = max( mix( reflectedColor, foamColor, combinedFoam ), vec3( 0.0 ) );
	material.roughnessNode = clamp(
		mix( float( baseRoughness ), float( 0.78 ), combinedFoam ),
		float( 0.02 ),
		float( 0.98 )
	);
	material.opacityNode = clamp(
		max( mix( opacity, float( 1.0 ), fresnel.mul( 0.65 ) ), combinedFoam ),
		float( 0.05 ),
		float( 1.0 )
	);

	material.userData.waterPreset = presetKey;
	material.userData.waterUniforms = {
		time,
		amplitude,
		choppiness,
		speed,
		deepColor,
		shallowColor,
		skyColor,
		foamColor,
		foamThreshold,
		opacity,
		rippleScale,
		rippleStrength,
		depthAttenuation,
		fresnelStrength,
		shoreline: shoreUniforms
	};
	material.userData.setTime = ( t ) => {

		if ( time.isUniformNode ) time.value = t;

	};

	return material;

}

/**
 * Pure-TSL shoreline intersection foam & wave-wash froth node (zero `pow()` hazards).
 *
 * Accepts any positive distance-to-shoreline scalar node (analytical distance, terrain height
 * difference `waterY - terrainY`, or linearized depth delta) and emits animated breaking-wave
 * shoreline foam ribbons in `[ 0, 1 ]`.
 *
 * @tsl
 * @function
 * @param {Node<float>|number} distanceToShoreNode - Non-negative distance to shoreline/obstacle in meters.
 * @param {Object} [options={}] - `{ time, depthThreshold = 0.85, strength = 0.85, scale = 1.4, speed = 1.1 }`.
 * @return {Node<float>} Animated shoreline foam mask in `[ 0, 1 ]`.
 */
export function shorelineFoamNode( distanceToShoreNode, options = {} ) {

	const opts = options || {};
	const tNode = _toFloatUniform( opts.time, 0.0 );
	const depthThreshold = _toFloatUniform( opts.depthThreshold, 0.85 );
	const strength = _toFloatUniform( opts.strength, 0.85 );
	const scale = _toFloatUniform( opts.scale, 1.4 );
	const speed = _toFloatUniform( opts.speed, 1.1 );

	const dist = max( float( distanceToShoreNode ), float( 0.0 ) );
	const prox = float( 1.0 ).sub( smoothstep( float( 0.0 ), max( depthThreshold, float( 0.05 ) ), dist ) );

	const nCoord = vec2( positionWorld.x, positionWorld.z ).mul( scale ).add( vec2( tNode.mul( 0.28 ), tNode.mul( - 0.19 ) ) );
	const breakup = _valueNoise2D( nCoord ).mul( 0.65 ).add( _valueNoise2D( nCoord.mul( 2.4 ).add( vec2( 4.2, 9.7 ) ) ).mul( 0.35 ) );

	// Animated shoreline lapping wave ribbons + solid contact edge right at dist ~ 0
	const waveLines = sin( dist.mul( 14.0 ).sub( tNode.mul( speed ).mul( 3.2 ) ).add( breakup.mul( 4.0 ) ) ).mul( 0.5 ).add( 0.5 );
	const contactEdge = float( 1.0 ).sub( smoothstep( float( 0.0 ), max( depthThreshold.mul( 0.25 ), float( 0.04 ) ), dist ) );
	const ribbonMask = smoothstep( float( 0.42 ), float( 0.84 ), waveLines.mul( 0.65 ).add( breakup.mul( 0.55 ) ) );

	return clamp( max( contactEdge, prox.mul( ribbonMask ) ).mul( strength ), float( 0.0 ), float( 1.0 ) );

}
