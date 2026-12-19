import {
	Color,
	FrontSide,
	MeshStandardNodeMaterial
} from 'three/webgpu';
import {
	Fn,
	Loop,
	abs,
	clamp,
	dot,
	float,
	floor,
	fract,
	max,
	mix,
	normalLocal,
	normalWorld,
	positionWorld,
	sin,
	smoothstep,
	uniform,
	vec2,
	vec3
} from 'three/tsl';

const _fbm2DCache = /*@__PURE__*/ new Map();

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
 * Deterministic 2D hash-without-sine returning a pseudo-random scalar in `[0, 1)`.
 * Identical across GPU vendors and free of trigonometric drift.
 *
 * @private
 * @param {Node<vec2>} p - 2D cell coordinate.
 * @return {Node<float>} Deterministic scalar hash in `[0, 1)`.
 */
const _hash21 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const p3 = fract( vec3( p.x, p.y, p.x ).mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( p3, p3.yzx.add( vec3( 33.33 ) ) );
	p3.addAssign( vec3( d ) );
	return fract( p3.x.add( p3.y ).mul( p3.z ) );

}, { p: 'vec2', return: 'float' } );

/**
 * Smooth quintic 2D value noise in `[0, 1]` with zero `pow()` calls.
 *
 * @private
 * @param {Node<vec2>} p - 2D sample coordinate.
 * @return {Node<float>} Smooth value noise in `[0, 1]`.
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
 * Returns a cached multi-octave rotated 2D fBm TSL function for a fixed integer octave count.
 *
 * @private
 * @param {number} count - Clamped positive integer octave count in `1..6`.
 * @return {Function} TSL `Fn` taking `vec2` and returning normalized `[0, 1]` `float`.
 */
function _getFbm2DFn( count ) {

	let fn = _fbm2DCache.get( count );

	if ( fn === undefined ) {

		fn = Fn( ( [ coord ] ) => {

			const p = vec2( coord ).toVar();
			const sum = float( 0.0 ).toVar();
			const amp = float( 0.5 ).toVar();
			const norm = float( 0.0 ).toVar();

			Loop( count, () => {

				sum.addAssign( _valueNoise2D( p ).mul( amp ) );
				norm.addAssign( amp );

				// Orthogonal rotation (~36.87 deg) + lacunarity 2.02 eliminates axial grid artifacts
				const rx = p.x.mul( 0.8 ).sub( p.y.mul( 0.6 ) ).mul( 2.02 ).add( 17.1 );
				const ry = p.x.mul( 0.6 ).add( p.y.mul( 0.8 ) ).mul( 2.02 ).add( 31.7 );
				p.assign( vec2( rx, ry ) );
				amp.mulAssign( 0.5 );

			} );

			return sum.div( max( norm, float( 1e-5 ) ) );

		}, { coord: 'vec2', return: 'float' } );

		_fbm2DCache.set( count, fn );

	}

	return fn;

}

/**
 * Evaluates world-space shading normal (`normalWorld`) in full camera-aware material builds,
 * falling back cleanly to `normalLocal` in camera-less standalone snippet compiles.
 *
 * @private
 * @return {Node<vec3>} World-space surface normal (or local normal when camera-less).
 */
const _safeNormalWorld = /*@__PURE__*/ Fn( ( builder ) => {

	if ( builder && builder.camera && builder.context && typeof builder.context.setupNormal === 'function' ) {

		return normalWorld;

	}

	return normalLocal;

} );

/**
 * Frozen catalog of world-space triplanar terrain biome presets designed to pair
 * directly with `TerrainGenerator` or any sculpted landscape/rock geometry.
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const BIOME_MATERIAL_PRESETS = /*@__PURE__*/ _deepFreeze( {

	COASTAL_ISLAND: {
		name: 'COASTAL_ISLAND',
		label: 'Coastal Island Biomes',
		shoreLevel: 1.2,
		snowLevel: 7.4,
		cliffSlope: 0.68,
		detailScale: 0.32,
		shoreColor: 0xdcc796,
		meadowColor: 0x4b873d,
		rockColor: 0x67635d,
		snowColor: 0xeef3f7,
		shoreRoughness: 0.34,
		meadowRoughness: 0.86,
		rockRoughness: 0.92,
		snowRoughness: 0.56
	},

	ALPINE_PEAKS: {
		name: 'ALPINE_PEAKS',
		label: 'Alpine Mountain Peaks',
		shoreLevel: 0.6,
		snowLevel: 6.2,
		cliffSlope: 0.72,
		detailScale: 0.28,
		shoreColor: 0x8e8677,
		meadowColor: 0x3b6335,
		rockColor: 0x5c6066,
		snowColor: 0xf4f8fc,
		shoreRoughness: 0.42,
		meadowRoughness: 0.88,
		rockRoughness: 0.94,
		snowRoughness: 0.48
	},

	DESERT_CANYON: {
		name: 'DESERT_CANYON',
		label: 'Red-Rock Desert Canyon',
		shoreLevel: 1.0,
		snowLevel: 11.5,
		cliffSlope: 0.74,
		detailScale: 0.25,
		shoreColor: 0xd8b17b,
		meadowColor: 0xb97b4b,
		rockColor: 0x9b4d32,
		snowColor: 0xe8d6bc,
		shoreRoughness: 0.68,
		meadowRoughness: 0.88,
		rockRoughness: 0.90,
		snowRoughness: 0.76
	},

	MOSSY_HIGHLANDS: {
		name: 'MOSSY_HIGHLANDS',
		label: 'Mossy Nordic Highlands',
		shoreLevel: 0.8,
		snowLevel: 8.8,
		cliffSlope: 0.64,
		detailScale: 0.38,
		shoreColor: 0x6f6859,
		meadowColor: 0x4f7836,
		rockColor: 0x525754,
		snowColor: 0xe6edf2,
		shoreRoughness: 0.32,
		meadowRoughness: 0.90,
		rockRoughness: 0.86,
		snowRoughness: 0.58
	}

} );

/**
 * Resolves a preset key case-insensitively against {@link BIOME_MATERIAL_PRESETS}.
 *
 * @private
 * @param {string} [presetName='COASTAL_ISLAND'] - Requested preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolveBiomePresetKey( presetName = 'COASTAL_ISLAND' ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( 'TriplanarBlendNode: Preset name must be a non-empty string.' );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! BIOME_MATERIAL_PRESETS[ key ] ) {

		const available = Object.keys( BIOME_MATERIAL_PRESETS ).join( ', ' );
		throw new Error( `TriplanarBlendNode: Unknown biome preset "${ presetName }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Seamless 3-axis world-space triplanar procedural 2D fBm value noise TSL node.
 *
 * Projects rotated multi-octave 2D value noise independently onto YZ, XZ, and XY planes
 * and blends them using sharpened cubic normal weights (`w = abs(N)^3 / sum`, zero `pow()`),
 * completely eliminating UV stretching on vertical cliff faces and sculpted props.
 *
 * @tsl
 * @function
 * @param {(Node<vec3>|Object|null)} [worldPosNode=positionWorld] - World-space 3D position node (or options object if omitted).
 * @param {(Node<vec3>|null)} [worldNormalNode=normalWorld] - World-space surface normal node.
 * @param {Object} [options={}] - Triplanar noise configuration.
 * @param {(number|Node<float>)} [options.scale=0.35] - World-space spatial frequency scale.
 * @param {number} [options.octaves=4] - Integer octave count clamped to `1..6`.
 * @return {Node<float>} Triplanar fBm noise node in `[0, 1]` with `.uniforms` attached.
 */
export function triplanarFbmNode( worldPosNode = null, worldNormalNode = null, options = undefined ) {

	let posNode = worldPosNode;
	const normNode = worldNormalNode;
	let opts = options;

	if ( worldPosNode && ! worldPosNode.isNode && typeof worldPosNode === 'object' && worldNormalNode === null && options === undefined ) {

		opts = worldPosNode;
		posNode = null;

	}

	opts = opts || {};

	const samplePos = ( posNode && posNode.isNode ) ? vec3( posNode ) : positionWorld;
	const sampleNormal = ( normNode && normNode.isNode ) ? vec3( normNode ) : _safeNormalWorld();
	const scale = _toFloatUniform( opts.scale, 0.35 );
	const rawOctaves = opts.octaves !== undefined ? Number( opts.octaves ) : 4;
	const octaves = Math.max( 1, Math.min( 6, Math.floor( Number.isFinite( rawOctaves ) ? rawOctaves : 4 ) ) );

	const fbm2D = _getFbm2DFn( octaves );

	// Sharpened triplanar weights via explicit cubic multiply: w = abs(N)^3 / sum (ZERO pow())
	const absN = abs( sampleNormal ).toConst();
	const w3 = absN.mul( absN ).mul( absN ).toConst();
	const wSum = max( w3.x.add( w3.y ).add( w3.z ), float( 1e-5 ) ).toConst();
	const weights = w3.div( wSum ).toConst();

	const scaledPos = samplePos.mul( max( scale, float( 1e-4 ) ) ).toConst();

	// Decorrelated per-axis offsets prevent mirrored diagonal seam artifacts
	const nX = fbm2D( vec2( scaledPos.z, scaledPos.y ) );
	const nY = fbm2D( vec2( scaledPos.x, scaledPos.z ).add( vec2( 37.2, 19.8 ) ) );
	const nZ = fbm2D( vec2( scaledPos.x, scaledPos.y ).add( vec2( 73.5, 51.3 ) ) );

	const resultNode = nX.mul( weights.x )
		.add( nY.mul( weights.y ) )
		.add( nZ.mul( weights.z ) );

	resultNode.uniforms = { scale };

	return resultNode;

}

/**
 * Creates a UV-free world-space triplanar biome `MeshStandardNodeMaterial` designed to
 * pair directly with `TerrainGenerator` or any sculpted landscape/rock mesh.
 *
 * Samples `positionWorld.y` (altitude) and `normalWorld.y` (flatness vs cliff slope)
 * modulated by multi-scale {@link triplanarFbmNode} organic detail breakup to smoothly
 * splat 4 physical strata (`shoreColor` -> `meadowColor` -> `rockColor` -> `snowColor`)
 * and modulate per-biome `roughnessNode`.
 *
 * Exposes live uniforms on `material.userData.biomeUniforms`:
 * `{ shoreLevel, snowLevel, cliffSlope, detailScale, shoreColor, meadowColor, rockColor, snowColor }`.
 *
 * @param {(Object|string)} [options={}] - Configuration options or preset name from {@link BIOME_MATERIAL_PRESETS}.
 * @param {Object} [presetOverrides] - Optional overrides when the first argument is a preset name string.
 * @return {MeshStandardNodeMaterial} Configured WebGPU triplanar biome terrain material.
 */
export function createTerrainBiomeMaterial( options = {}, presetOverrides = undefined ) {

	let opts;

	if ( typeof options === 'string' ) {

		opts = Object.assign( {}, presetOverrides || {}, { preset: options } );

	} else {

		opts = options || {};

	}

	const presetKey = _resolveBiomePresetKey( opts.preset !== undefined ? opts.preset : 'COASTAL_ISLAND' );
	const preset = BIOME_MATERIAL_PRESETS[ presetKey ];

	const shoreLevel = _toFloatUniform( opts.shoreLevel, preset.shoreLevel );
	const snowLevel = _toFloatUniform( opts.snowLevel, preset.snowLevel );
	const cliffSlope = _toFloatUniform( opts.cliffSlope, preset.cliffSlope );
	const detailScale = _toFloatUniform( opts.detailScale, preset.detailScale );
	const shoreColor = _toColorUniform( opts.shoreColor, preset.shoreColor );
	const meadowColor = _toColorUniform( opts.meadowColor, preset.meadowColor );
	const rockColor = _toColorUniform( opts.rockColor, preset.rockColor );
	const snowColor = _toColorUniform( opts.snowColor, preset.snowColor );

	const shoreRoughness = opts.shoreRoughness !== undefined ? opts.shoreRoughness : preset.shoreRoughness;
	const meadowRoughness = opts.meadowRoughness !== undefined ? opts.meadowRoughness : preset.meadowRoughness;
	const rockRoughness = opts.rockRoughness !== undefined ? opts.rockRoughness : preset.rockRoughness;
	const snowRoughness = opts.snowRoughness !== undefined ? opts.snowRoughness : preset.snowRoughness;

	const material = new MeshStandardNodeMaterial( {
		roughness: meadowRoughness,
		metalness: opts.metalness !== undefined ? opts.metalness : 0.0,
		side: opts.side !== undefined ? opts.side : FrontSide
	} );
	material.name = `Rusty3JS_BIOME_${ presetKey }`;

	// 1. World-space normal & multi-scale UV-free triplanar detail breakup
	const wNormal = _safeNormalWorld().toConst();
	const macroNoise = triplanarFbmNode( positionWorld, wNormal, {
		scale: detailScale,
		octaves: 4
	} ).toConst();
	const microNoise = triplanarFbmNode( positionWorld.add( vec3( 19.3, 7.1, 31.7 ) ), wNormal, {
		scale: detailScale.mul( 3.1 ),
		octaves: 3
	} ).toConst();

	const breakup = macroNoise.sub( 0.5 ).mul( 0.72 )
		.add( microNoise.sub( 0.5 ).mul( 0.28 ) )
		.toConst();

	// 2. Altitude & slope biome splat weights (world positionWorld.y + normalWorld.y)
	const altitude = positionWorld.y.add( breakup.mul( 1.6 ) ).toConst();
	const upness = clamp( wNormal.y, float( 0.0 ), float( 1.0 ) ).toConst();

	// Shore -> Meadow transition above shoreLevel
	const meadowMask = smoothstep(
		shoreLevel.sub( 0.75 ),
		shoreLevel.add( 0.95 ),
		altitude
	).toConst();

	// Steep cliff exposure where normalWorld.y falls below cliffSlope
	const slopeWithBreakup = upness.add( breakup.mul( 0.16 ) );
	const cliffMask = float( 1.0 ).sub(
		smoothstep( cliffSlope.sub( 0.14 ), cliffSlope.add( 0.14 ), slopeWithBreakup )
	).toConst();

	// High-altitude snowpack above snowLevel favoring flatter ledges over vertical cliffs
	const snowAltMask = smoothstep( snowLevel.sub( 1.15 ), snowLevel.add( 1.25 ), altitude );
	const snowLedgeMask = smoothstep( float( 0.35 ), float( 0.72 ), upness.add( breakup.mul( 0.12 ) ) );
	const snowMask = clamp( snowAltMask.mul( snowLedgeMask ), float( 0.0 ), float( 1.0 ) ).toConst();

	// 3. Per-stratum organic triplanar tonal variation & rock sedimentary striations
	const rockStrata = sin( positionWorld.y.mul( 2.8 ).add( macroNoise.mul( 4.2 ) ) ).mul( 0.5 ).add( 0.5 );

	const shoreShaded = shoreColor.mul( float( 0.88 ).add( microNoise.mul( 0.24 ) ) );
	const meadowShaded = meadowColor.mul( float( 0.82 ).add( macroNoise.mul( 0.26 ) ).add( microNoise.mul( 0.14 ) ) );
	const rockShaded = rockColor.mul( float( 0.72 ).add( macroNoise.mul( 0.30 ) ).add( rockStrata.mul( 0.18 ) ) );
	const snowShaded = snowColor.mul( float( 0.92 ).add( microNoise.mul( 0.10 ) ) );

	const groundColor = mix( shoreShaded, meadowShaded, meadowMask );
	const cliffBlendedColor = mix( groundColor, rockShaded, cliffMask );
	const biomeColor = mix( cliffBlendedColor, snowShaded, snowMask );

	material.colorNode = max( biomeColor, vec3( 0.0 ) );

	// 4. Per-biome roughness modulation (wet shore smooth -> matte grass -> craggy rock -> crisp snow)
	const shoreR = float( shoreRoughness ).add( microNoise.sub( 0.5 ).mul( 0.14 ) );
	const meadowR = float( meadowRoughness ).add( macroNoise.sub( 0.5 ).mul( 0.10 ) );
	const rockR = float( rockRoughness ).add( microNoise.sub( 0.5 ).mul( 0.14 ) );
	const snowR = float( snowRoughness ).add( microNoise.sub( 0.5 ).mul( 0.12 ) );

	const groundR = mix( shoreR, meadowR, meadowMask );
	const cliffBlendedR = mix( groundR, rockR, cliffMask );
	const biomeRoughness = mix( cliffBlendedR, snowR, snowMask );

	material.roughnessNode = clamp( biomeRoughness, float( 0.08 ), float( 0.98 ) );

	material.userData.biomePreset = presetKey;
	material.userData.biomeUniforms = {
		shoreLevel,
		snowLevel,
		cliffSlope,
		detailScale,
		shoreColor,
		meadowColor,
		rockColor,
		snowColor
	};

	return material;

}
