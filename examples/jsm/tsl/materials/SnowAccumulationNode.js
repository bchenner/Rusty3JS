import {
	Color,
	MeshPhysicalNodeMaterial
} from 'three/webgpu';
import {
	Fn,
	cameraPosition,
	clamp,
	dot,
	float,
	floor,
	fract,
	materialColor,
	materialEmissive,
	materialMetalness,
	materialRoughness,
	max,
	mix,
	normalLocal,
	normalWorld,
	positionWorld,
	select,
	smoothstep,
	sqrt,
	uniform,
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
 * Deterministic 3D-to-1D hash-without-sine returning a pseudo-random scalar in `[0, 1)`.
 * Identical across GPU vendors and free of trigonometric drift.
 *
 * @private
 * @param {Node<vec3>} p - 3D lattice coordinate.
 * @return {Node<float>} Deterministic scalar hash in `[0, 1)`.
 */
const _hash31 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const q = fract( p.mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( q, q.yzx.add( vec3( 33.33 ) ) );
	q.addAssign( vec3( d ) );
	return fract( q.x.add( q.y ).mul( q.z ) );

}, { p: 'vec3', return: 'float' } );

/**
 * Deterministic 3D-to-3D hash-without-sine returning pseudo-random vectors in `[0, 1)^3`
 * for random ice-crystal micro-facet orientations.
 *
 * @private
 * @param {Node<vec3>} p - 3D crystal cell coordinate.
 * @return {Node<vec3>} Deterministic hash vector in `[0, 1)^3`.
 */
const _hash33 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const q = fract( p.mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( q, q.yxz.add( vec3( 33.33 ) ) );
	q.addAssign( vec3( d ) );
	return fract( vec3(
		q.x.add( q.y ).mul( q.z ),
		q.x.add( q.z ).mul( q.y ),
		q.y.add( q.z ).mul( q.x )
	) );

}, { p: 'vec3', return: 'vec3' } );

/**
 * Smooth trilinear quintic 3D value noise in `[0, 1]` with zero UV seams and zero `pow()` calls.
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
 * Evaluates a single world-space sparkling ice-crystal micro-facet glint layer
 * using explicit iterative squaring (16th power via multiplications, zero `pow()`).
 *
 * @private
 * @param {Node<vec3>} sCoord - Scaled 3D crystal coordinate.
 * @param {Node<vec3>} wNormal - World-space surface normal.
 * @param {Node<vec3>} halfVec - Normalized view/sky directional glint alignment vector.
 * @return {Node<float>} Pinpoint micro-crystal sparkle intensity in `[0, 1]`.
 */
const _crystalSparkleLayer = /*@__PURE__*/ Fn( ( [ sCoord, wNormal, halfVec ] ) => {

	const cell = floor( sCoord ).toConst();
	const sub = fract( sCoord ).sub( 0.5 ).toConst();

	const h = _hash33( cell ).toConst();
	const facetDir = _safeNormalize3(
		h.mul( 2.0 ).sub( 1.0 ).add( wNormal.mul( 0.35 ) ),
		wNormal
	);

	// 16th-power directional micro-facet sharpness via explicit squaring (ZERO pow())
	const align = max( dot( facetDir, halfVec ), float( 0.0 ) ).toConst();
	const a2 = align.mul( align ).toConst();
	const a4 = a2.mul( a2 ).toConst();
	const a8 = a4.mul( a4 ).toConst();
	const a16 = a8.mul( a8 );

	// Circular pinpoint mask inside each crystal cell prevents boxy voxel edges
	const pinDistSq = dot( sub, sub );
	const pinMask = float( 1.0 ).sub( smoothstep( float( 0.04 ), float( 0.22 ), pinDistSq ) );

	return smoothstep( float( 0.22 ), float( 0.92 ), a16 ).mul( pinMask );

}, { sCoord: 'vec3', wNormal: 'vec3', halfVec: 'vec3', return: 'float' } );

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
 * Evaluates world-space view direction toward the active camera, falling back cleanly
 * to a fixed unit vector in camera-less standalone snippet compiles.
 *
 * @private
 * @param {Node<vec3>} worldPos - Fragment position in world space.
 * @return {Node<vec3>} Unit view direction pointing from fragment to camera.
 */
const _safeWorldViewDir = /*@__PURE__*/ Fn( ( [ worldPos ], builder ) => {

	if ( builder && builder.camera ) {

		return _safeNormalize3( cameraPosition.sub( worldPos ), vec3( 0.0, 1.0, 0.0 ) );

	}

	return vec3( 0.0, 0.85, 0.5268 );

} );

/**
 * Frozen catalog of world-up surface accumulation presets for {@link accumulationMaskNode}
 * and {@link applyTopAccumulation}.
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const ACCUMULATION_PRESETS = /*@__PURE__*/ _deepFreeze( {

	SNOW: {
		name: 'SNOW',
		label: 'Fresh Alpine Snow',
		tintColor: 0xeef5fc,
		sparkleColor: 0xffffff,
		roughness: 0.52,
		threshold: 0.55,
		softness: 0.16,
		amount: 1.0,
		noiseScale: 1.6,
		noiseStrength: 0.24,
		sparkleScale: 38.0,
		sparkleStrength: 0.42
	},

	MOSS: {
		name: 'MOSS',
		label: 'Velvet Forest Moss',
		tintColor: 0x355e28,
		sparkleColor: 0x567d38,
		roughness: 0.92,
		threshold: 0.45,
		softness: 0.22,
		amount: 1.0,
		noiseScale: 2.2,
		noiseStrength: 0.32,
		sparkleScale: 24.0,
		sparkleStrength: 0.0
	},

	DUST: {
		name: 'DUST',
		label: 'Warm Studio Dust',
		tintColor: 0xb9aa96,
		sparkleColor: 0xd6c7b2,
		roughness: 0.88,
		threshold: 0.62,
		softness: 0.26,
		amount: 0.72,
		noiseScale: 2.8,
		noiseStrength: 0.28,
		sparkleScale: 30.0,
		sparkleStrength: 0.0
	},

	FROST: {
		name: 'FROST',
		label: 'Morning Crystal Frost',
		tintColor: 0xd2e6f5,
		sparkleColor: 0xe6f7ff,
		roughness: 0.28,
		threshold: 0.35,
		softness: 0.20,
		amount: 0.85,
		noiseScale: 3.6,
		noiseStrength: 0.30,
		sparkleScale: 52.0,
		sparkleStrength: 0.65
	}

} );

/**
 * Resolves a preset key case-insensitively against {@link ACCUMULATION_PRESETS}.
 *
 * @private
 * @param {string} [presetName='SNOW'] - Requested preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolveAccumulationPresetKey( presetName = 'SNOW' ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( 'SnowAccumulationNode: Preset name must be a non-empty string.' );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! ACCUMULATION_PRESETS[ key ] ) {

		const available = Object.keys( ACCUMULATION_PRESETS ).join( ', ' );
		throw new Error( `SnowAccumulationNode: Unknown accumulation preset "${ presetName }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Pure TSL world-up surface accumulation mask and ice-crystal sparkle micro-glint
 * evaluator. Computes a smooth `[0, 1]` coverage mask from `normalWorld.y` modulated
 * by 2-octave 3D organic value noise so transitions look naturally drifted and hand-painted.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Accumulation mask configuration.
 * @param {string} [options.preset] - Optional preset key from {@link ACCUMULATION_PRESETS} supplying defaults.
 * @param {Node<vec3>} [options.worldPosNode=positionWorld] - Optional world-space 3D position node.
 * @param {Node<vec3>} [options.worldNormalNode=normalWorld] - Optional world-space normal node.
 * @param {(number|Node<float>)} [options.amount=1.0] - Global accumulation blend strength in `[0, 1]`.
 * @param {(number|Node<float>)} [options.threshold=0.55] - Minimum `normalWorld.y` slope threshold for accumulation.
 * @param {(number|Node<float>)} [options.softness=0.16] - Feather transition width across the slope threshold.
 * @param {(number|Node<float>)} [options.noiseScale=1.6] - World-space 3D noise frequency for organic edge breakup.
 * @param {(number|Node<float>)} [options.noiseStrength=0.24] - Strength of organic noise modulation on the slope edge.
 * @param {(number|Node<float>)} [options.sparkleScale=38.0] - World-space micro-crystal density for ice glints.
 * @param {(number|Node<float>)} [options.sparkleStrength=0.42] - Intensity multiplier for directional sparkle micro-glints.
 * @return {{mask: Node<float>, sparkle: Node<float>, uniforms: {amount: Node<float>, threshold: Node<float>, softness: Node<float>, noiseScale: Node<float>, noiseStrength: Node<float>, sparkleScale: Node<float>, sparkleStrength: Node<float>}}} World-up accumulation mask, sparkle glint node, and live uniforms.
 */
export function accumulationMaskNode( options = {} ) {

	const opts = options || {};
	const presetKey = opts.preset !== undefined ? _resolveAccumulationPresetKey( opts.preset ) : 'SNOW';
	const preset = ACCUMULATION_PRESETS[ presetKey ];

	const samplePos = ( opts.worldPosNode && opts.worldPosNode.isNode ) ? vec3( opts.worldPosNode ) : positionWorld;
	const sampleNormal = ( opts.worldNormalNode && opts.worldNormalNode.isNode ) ? vec3( opts.worldNormalNode ) : _safeNormalWorld();
	const wNormal = _safeNormalize3( sampleNormal, vec3( 0.0, 1.0, 0.0 ) ).toConst();

	const amount = _toFloatUniform( opts.amount, preset.amount );
	const threshold = _toFloatUniform( opts.threshold, preset.threshold );
	const softness = _toFloatUniform( opts.softness, preset.softness );
	const noiseScale = _toFloatUniform( opts.noiseScale, preset.noiseScale );
	const noiseStrength = _toFloatUniform( opts.noiseStrength, preset.noiseStrength );
	const sparkleScale = _toFloatUniform( opts.sparkleScale, preset.sparkleScale );
	const sparkleStrength = _toFloatUniform( opts.sparkleStrength, preset.sparkleStrength );

	// 1. Two-octave 3D organic value noise breakup (zero UV seams, zero pow())
	const safeNoiseScale = max( noiseScale, float( 1e-4 ) ).toConst();
	const macroNoise = _valueNoise3D( samplePos.mul( safeNoiseScale ) ).toConst();
	const detailNoise = _valueNoise3D( samplePos.mul( safeNoiseScale.mul( 2.37 ) ).add( vec3( 19.3, 7.1, 31.7 ) ) ).toConst();
	const organicNoise = macroNoise.mul( 0.68 ).add( detailNoise.mul( 0.32 ) ).toConst();
	const edgeBreakup = organicNoise.sub( 0.5 ).mul( 2.0 ).mul( noiseStrength );

	// 2. Smooth world-up accumulation mask from normalWorld.y modulated by 3D edge breakup
	const upDot = clamp( wNormal.y, float( - 1.0 ), float( 1.0 ) );
	const modulatedUp = upDot.add( edgeBreakup );
	const halfSoft = max( softness, float( 0.01 ) ).mul( 0.5 );
	const slopeMask = smoothstep( threshold.sub( halfSoft ), threshold.add( halfSoft ), modulatedUp );
	const mask = clamp(
		slopeMask.mul( clamp( amount, float( 0.0 ), float( 1.0 ) ) ),
		float( 0.0 ),
		float( 1.0 )
	).toConst();

	// 3. View-dependent dual-layer sparkling ice crystal micro-glints
	const worldViewDir = _safeWorldViewDir( samplePos ).toConst();
	const halfVec = _safeNormalize3(
		worldViewDir.add( vec3( 0.35, 0.88, 0.32 ) ),
		vec3( 0.0, 1.0, 0.0 )
	).toConst();

	const safeSparkleScale = max( sparkleScale, float( 1.0 ) ).toConst();
	const sparkleCoordA = samplePos.mul( safeSparkleScale ).add( worldViewDir.mul( 0.35 ) );
	const sparkleCoordB = samplePos.mul( safeSparkleScale.mul( 1.73 ) )
		.add( vec3( 17.3, 41.9, 11.7 ) )
		.sub( worldViewDir.mul( 0.25 ) );

	const glintA = _crystalSparkleLayer( sparkleCoordA, wNormal, halfVec );
	const glintB = _crystalSparkleLayer( sparkleCoordB, wNormal, halfVec );
	const sparkle = clamp(
		glintA.add( glintB.mul( 0.72 ) ).mul( mask ).mul( max( sparkleStrength, float( 0.0 ) ) ),
		float( 0.0 ),
		float( 1.5 )
	);

	return {
		mask,
		sparkle,
		uniforms: {
			amount,
			threshold,
			softness,
			noiseScale,
			noiseStrength,
			sparkleScale,
			sparkleStrength
		}
	};

}

/**
 * Promotes an omitted or classic non-node Three.js material into a `MeshPhysicalNodeMaterial`,
 * preserving base PBR properties when cloning from a plain material.
 *
 * @private
 * @param {any} material - Existing node material, classic material, or omitted value.
 * @return {NodeMaterial} Ready-to-modify WebGPU `NodeMaterial`.
 */
function _ensureNodeMaterial( material ) {

	if ( material && material.isNodeMaterial === true ) {

		return material;

	}

	const params = {};

	if ( material && material.isMaterial === true ) {

		if ( material.color && material.color.isColor ) params.color = material.color.clone();
		if ( typeof material.roughness === 'number' ) params.roughness = material.roughness;
		if ( typeof material.metalness === 'number' ) params.metalness = material.metalness;
		if ( material.emissive && material.emissive.isColor ) params.emissive = material.emissive.clone();
		if ( typeof material.emissiveIntensity === 'number' ) params.emissiveIntensity = material.emissiveIntensity;
		if ( material.map ) params.map = material.map;
		if ( material.normalMap ) params.normalMap = material.normalMap;
		if ( material.roughnessMap ) params.roughnessMap = material.roughnessMap;
		if ( material.metalnessMap ) params.metalnessMap = material.metalnessMap;
		if ( material.emissiveMap ) params.emissiveMap = material.emissiveMap;
		if ( material.side !== undefined ) params.side = material.side;
		if ( material.transparent !== undefined ) params.transparent = material.transparent;
		if ( typeof material.opacity === 'number' ) params.opacity = material.opacity;

	}

	return new MeshPhysicalNodeMaterial( params );

}

/**
 * One-call UE5-style procedural world-up surface accumulation modifier. Blankets any
 * `MeshStandardNodeMaterial` or `MeshPhysicalNodeMaterial` (or creates a new
 * `MeshPhysicalNodeMaterial` if omitted or passed a plain material/options object) with
 * fresh snow, forest moss, studio dust, or morning frost on upward-facing surfaces.
 *
 * Smoothly preserves existing `material.color` / `material.colorNode`,
 * `material.roughness` / `material.roughnessNode`, and `material.emissive` / `material.emissiveNode`,
 * while attaching live uniforms on `material.userData.accumulationUniforms`.
 *
 * @param {(NodeMaterial|Material|Object|null)} [material] - Existing node material, plain material, or options object when creating a new material.
 * @param {(Object|string)} [options={}] - Accumulation options or preset name from {@link ACCUMULATION_PRESETS}.
 * @return {NodeMaterial} The modified (or newly created) WebGPU node material.
 */
export function applyTopAccumulation( material = null, options = undefined ) {

	let targetInput = material;
	let opts = options;

	if (
		material &&
		typeof material === 'object' &&
		material.isMaterial !== true &&
		material.isNodeMaterial !== true &&
		options === undefined
	) {

		opts = material;
		targetInput = null;

	} else if ( typeof options === 'string' ) {

		opts = { preset: options };

	}

	opts = opts || {};

	const target = _ensureNodeMaterial( targetInput );
	const presetKey = _resolveAccumulationPresetKey( opts.preset !== undefined ? opts.preset : 'SNOW' );
	const preset = ACCUMULATION_PRESETS[ presetKey ];

	const accum = accumulationMaskNode( {
		preset: presetKey,
		worldPosNode: opts.worldPosNode,
		worldNormalNode: opts.worldNormalNode,
		amount: opts.amount !== undefined ? opts.amount : preset.amount,
		threshold: opts.threshold !== undefined ? opts.threshold : preset.threshold,
		softness: opts.softness !== undefined ? opts.softness : preset.softness,
		noiseScale: opts.noiseScale !== undefined ? opts.noiseScale : preset.noiseScale,
		noiseStrength: opts.noiseStrength !== undefined ? opts.noiseStrength : preset.noiseStrength,
		sparkleScale: opts.sparkleScale !== undefined ? opts.sparkleScale : preset.sparkleScale,
		sparkleStrength: opts.sparkleStrength !== undefined ? opts.sparkleStrength : preset.sparkleStrength
	} );

	const tintInput = opts.tintColor !== undefined ? opts.tintColor : opts.color;
	const roughnessInput = opts.targetRoughness !== undefined ? opts.targetRoughness : opts.roughness;

	const tintColor = _toColorUniform( tintInput, preset.tintColor );
	const sparkleColor = _toColorUniform( opts.sparkleColor, preset.sparkleColor );
	const targetRoughness = _toFloatUniform( roughnessInput, preset.roughness );

	// Subtle world-space micro-tonal variation keeps accumulated snow/moss/dust sculpted rather than flat
	const samplePos = ( opts.worldPosNode && opts.worldPosNode.isNode ) ? vec3( opts.worldPosNode ) : positionWorld;
	const surfaceGrain = _valueNoise3D( samplePos.mul( max( accum.uniforms.noiseScale, float( 1e-4 ) ).mul( 2.8 ) ) ).toConst();
	const shadedTint = tintColor.mul( float( 0.91 ).add( surfaceGrain.mul( 0.14 ) ) );

	// 1. Preserve & blend albedo colorNode
	const baseColor = target.colorNode ? vec3( target.colorNode ) : materialColor.rgb;
	target.colorNode = max( mix( baseColor, shadedTint, accum.mask ), vec3( 0.0 ) );

	// 2. Preserve & blend roughnessNode
	if ( 'roughnessNode' in target ) {

		const baseRoughness = target.roughnessNode ? float( target.roughnessNode ) : materialRoughness;
		const variedTargetRoughness = targetRoughness.add( surfaceGrain.sub( 0.5 ).mul( 0.08 ) );
		target.roughnessNode = clamp(
			mix( baseRoughness, variedTargetRoughness, accum.mask ),
			float( 0.04 ),
			float( 0.99 )
		);

	}

	// 3. Dampen metalness under dielectric snow / moss / dust / frost layer
	if ( 'metalnessNode' in target ) {

		const baseMetalness = target.metalnessNode ? float( target.metalnessNode ) : materialMetalness;
		target.metalnessNode = clamp(
			mix( baseMetalness, float( 0.0 ), accum.mask ),
			float( 0.0 ),
			float( 1.0 )
		);

	}

	// 4. Preserve & add subtle directional snow/frost ice-crystal sparkle glints onto emissiveNode
	if ( opts.enableSparkle !== false && 'emissiveNode' in target ) {

		const baseEmissive = target.emissiveNode ? vec3( target.emissiveNode ) : materialEmissive;
		target.emissiveNode = max(
			baseEmissive.add( sparkleColor.mul( accum.sparkle ) ),
			vec3( 0.0 )
		);

	}

	target.userData.accumulationPreset = presetKey;
	target.userData.accumulationMaskNode = accum.mask;
	target.userData.accumulationSparkleNode = accum.sparkle;
	target.userData.accumulationUniforms = {
		amount: accum.uniforms.amount,
		threshold: accum.uniforms.threshold,
		softness: accum.uniforms.softness,
		noiseScale: accum.uniforms.noiseScale,
		noiseStrength: accum.uniforms.noiseStrength,
		sparkleStrength: accum.uniforms.sparkleStrength,
		tintColor,
		targetRoughness,
		sparkleScale: accum.uniforms.sparkleScale,
		sparkleColor
	};

	target.needsUpdate = true;

	return target;

}
