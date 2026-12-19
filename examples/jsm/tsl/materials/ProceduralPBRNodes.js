import { Color } from 'three';
import {
	Fn,
	Loop,
	abs,
	clamp,
	cross,
	dFdx,
	dFdy,
	dot,
	float,
	floor,
	fract,
	int,
	max,
	min,
	mix,
	normalView,
	normalize,
	positionViewDirection,
	positionWorld,
	pow,
	select,
	sin,
	smoothstep,
	sqrt,
	uniform,
	vec2,
	vec3
} from 'three/tsl';

import { curvatureWearNode } from '../stylized/CurvatureMask.js';

const _fbmCache = new Map();

/**
 * Wraps a scalar or `Node` in a live `UniformNode<float>` or returns the passed node.
 *
 * @private
 * @param {any} value - Scalar or node.
 * @param {number} fallback - Default scalar value.
 * @return {Node<float>} Float uniform or node.
 */
function _toFloatNode( value, fallback ) {

	if ( value && value.isNode ) return float( value );

	return uniform( value !== undefined ? value : fallback );

}

/**
 * Normalizes a color hex, CSS string, `[ r, g, b ]` array, `Color`, or TSL `Node` into a `Node<vec3>`.
 *
 * @private
 * @param {any} value - Color input or node.
 * @param {number} fallbackHex - Fallback sRGB hex integer.
 * @return {Node<vec3>} Linear RGB color node.
 */
function _toColorNode( value, fallbackHex ) {

	if ( value && value.isNode ) return vec3( value );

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

	return uniform( c );

}

/**
 * Deterministic pure-TSL 3D hash returning a pseudo-random scalar in `[0, 1)`.
 * Uses hash-without-sine arithmetic so results are identical across GPU vendors.
 *
 * @tsl
 * @function
 * @param {Node<vec3>} p - 3D coordinate.
 * @return {Node<float>} Deterministic hash in `[0, 1)`.
 */
export const proceduralHash3 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const q = fract( p.mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( q, q.yzx.add( vec3( 33.33 ) ) );
	q.addAssign( vec3( d ) );
	return fract( q.x.add( q.y ).mul( q.z ) );

}, { p: 'vec3', return: 'float' } );

/**
 * Deterministic pure-TSL 3D vector hash returning jitter offsets in `[0, 1)^3`.
 *
 * @private
 * @param {Node<vec3>} p - 3D integer cell coordinate.
 * @return {Node<vec3>} Deterministic 3D vector hash in `[0, 1)^3`.
 */
const _hash3Vec3 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const q = fract( p.mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( q, q.yxz.add( vec3( 33.33 ) ) );
	q.addAssign( vec3( d ) );
	return fract( q.xxy.add( q.yxx ).mul( q.zyx ) );

}, { p: 'vec3', return: 'vec3' } );

/**
 * Smooth trilinearly interpolated 3D world-space value noise in `[0, 1]` using
 * quintic Hermite smoothing for seamless, crease-free surface variation.
 *
 * @tsl
 * @function
 * @param {Node<vec3>} p - 3D sample position.
 * @return {Node<float>} Smooth value noise in `[0, 1]`.
 */
export const proceduralNoise3D = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const i = floor( p ).toConst();
	const f = fract( p ).toConst();

	// Quintic smoothstep: f^3 * ( f * ( 6f - 15 ) + 10 )
	const u = f.mul( f ).mul( f ).mul( f.mul( f.mul( 6.0 ).sub( 15.0 ) ).add( 10.0 ) ).toConst();

	const n000 = proceduralHash3( i );
	const n100 = proceduralHash3( i.add( vec3( 1.0, 0.0, 0.0 ) ) );
	const n010 = proceduralHash3( i.add( vec3( 0.0, 1.0, 0.0 ) ) );
	const n110 = proceduralHash3( i.add( vec3( 1.0, 1.0, 0.0 ) ) );
	const n001 = proceduralHash3( i.add( vec3( 0.0, 0.0, 1.0 ) ) );
	const n101 = proceduralHash3( i.add( vec3( 1.0, 0.0, 1.0 ) ) );
	const n011 = proceduralHash3( i.add( vec3( 0.0, 1.0, 1.0 ) ) );
	const n111 = proceduralHash3( i.add( vec3( 1.0, 1.0, 1.0 ) ) );

	const nx00 = mix( n000, n100, u.x );
	const nx10 = mix( n010, n110, u.x );
	const nx01 = mix( n001, n101, u.x );
	const nx11 = mix( n011, n111, u.x );

	const nxy0 = mix( nx00, nx10, u.y );
	const nxy1 = mix( nx01, nx11, u.y );

	return mix( nxy0, nxy1, u.z );

}, { p: 'vec3', return: 'float' } );

/**
 * Returns a cached multi-octave 3D FBM TSL function for a fixed integer octave count.
 *
 * @private
 * @param {number} count - Clamped positive integer octave count.
 * @return {Function} TSL `Fn` taking `vec3` and returning normalized `[0, 1]` `float`.
 */
function _getFbmFn( count ) {

	let fn = _fbmCache.get( count );

	if ( fn === undefined ) {

		fn = Fn( ( [ pos ] ) => {

			const p = vec3( pos ).toVar();
			const sum = float( 0.0 ).toVar();
			const amp = float( 0.5 ).toVar();
			const norm = float( 0.0 ).toVar();

			Loop( count, () => {

				sum.addAssign( proceduralNoise3D( p ).mul( amp ) );
				norm.addAssign( amp );
				p.mulAssign( 2.03 );
				p.addAssign( vec3( 17.1, 31.7, 13.3 ) );
				amp.mulAssign( 0.5 );

			} );

			return sum.div( max( norm, float( 1e-5 ) ) );

		}, { pos: 'vec3', return: 'float' } );

		_fbmCache.set( count, fn );

	}

	return fn;

}

const _fbmDynamic = /*@__PURE__*/ Fn( ( [ pos, octavesNode ] ) => {

	const p = vec3( pos ).toVar();
	const sum = float( 0.0 ).toVar();
	const amp = float( 0.5 ).toVar();
	const norm = float( 0.0 ).toVar();

	Loop( { start: int( 0 ), end: int( octavesNode ), type: 'int', condition: '<' }, () => {

		sum.addAssign( proceduralNoise3D( p ).mul( amp ) );
		norm.addAssign( amp );
		p.mulAssign( 2.03 );
		p.addAssign( vec3( 17.1, 31.7, 13.3 ) );
		amp.mulAssign( 0.5 );

	} );

	return sum.div( max( norm, float( 1e-5 ) ) );

}, { pos: 'vec3', octavesNode: 'int', return: 'float' } );

/**
 * Multi-octave deterministic 3D fractional Brownian motion (FBM) in `[0, 1]`.
 *
 * @tsl
 * @function
 * @param {Node<vec3>} p - 3D sample position.
 * @param {(number|Node<int>)} [octaves=4] - Number of noise octaves (clamped to `1..8` when numeric).
 * @return {Node<float>} Normalized FBM noise in `[0, 1]`.
 */
export function proceduralFbm3D( p, octaves = 4 ) {

	if ( octaves && octaves.isNode ) {

		return _fbmDynamic( vec3( p ), int( octaves ) );

	}

	const count = Math.max( 1, Math.min( 8, Math.floor( octaves ) ) );

	return _getFbmFn( count )( vec3( p ) );

}

/**
 * Deterministic 3D cellular Voronoi noise returning normalized F1 distance to the
 * nearest jittered cell feature point in `[0, 1]`. Seamless across arbitrary 3D geometry.
 *
 * @tsl
 * @function
 * @param {Node<vec3>} p - 3D sample position.
 * @return {Node<float>} Cellular F1 distance in `[0, 1]`.
 */
export const proceduralVoronoi3D = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const cell = floor( p ).toConst();
	const frac = fract( p ).toConst();
	const minDistSq = float( 8.0 ).toVar();

	Loop(
		{ start: int( - 1 ), end: int( 1 ), type: 'int', condition: '<=', name: 'dz' },
		{ start: int( - 1 ), end: int( 1 ), type: 'int', condition: '<=', name: 'dy' },
		{ start: int( - 1 ), end: int( 1 ), type: 'int', condition: '<=', name: 'dx' },
		( { dz, dy, dx } ) => {

			const neighbor = vec3( float( dx ), float( dy ), float( dz ) );
			const jitter = _hash3Vec3( cell.add( neighbor ) );
			const diff = neighbor.add( jitter ).sub( frac );
			const distSq = dot( diff, diff );
			minDistSq.assign( min( minDistSq, distSq ) );

		}
	);

	return clamp( sqrt( minDistSq ), float( 0.0 ), float( 1.0 ) );

}, { p: 'vec3', return: 'float' } );

/**
 * Scales world-space fragment coordinates (`positionWorld`) by `scale` so architectural
 * walls, floors, ceilings, and greybox blocks maintain consistent real-world texel density
 * regardless of mesh UV layout or object transforms.
 *
 * @tsl
 * @function
 * @param {(number|Node<float>|Node<vec3>)} [scale=1.0] - World-space frequency scale.
 * @return {Node<vec3>} Scaled world-space 3D coordinate.
 */
export function worldSpaceUVScale( scale = 1.0 ) {

	if ( scale && scale.isNode ) {

		return positionWorld.mul( scale );

	}

	return positionWorld.mul( uniform( scale ) );

}

/**
 * Projects a 3D world-space coordinate onto the dominant architectural plane using
 * screen-space position derivatives so floors, walls, and side faces receive distortion-free
 * 2D coordinates `( x, y )` plus orthogonal slice depth `( z )`.
 *
 * @private
 * @param {Node<vec3>} p - Scaled world-space position.
 * @return {Node<vec3>} Dominant-plane coordinates `( u, v, slice )`.
 */
const _triplanarDominantCoord = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const dpx = dFdx( p );
	const dpy = dFdy( p );
	const rawN = cross( dpx, dpy ).toConst();
	const nLenSq = dot( rawN, rawN );
	const safeN = select( nLenSq.greaterThan( 1e-12 ), normalize( rawN ), vec3( 0.0, 1.0, 0.0 ) );
	const absN = abs( safeN ).toConst();

	const useXZ = absN.y.greaterThanEqual( absN.x ).and( absN.y.greaterThanEqual( absN.z ) );
	const useXY = absN.z.greaterThanEqual( absN.x );

	return select(
		useXZ,
		vec3( p.x, p.z, p.y ),
		select( useXY, vec3( p.x, p.y, p.z ), vec3( p.z, p.y, p.x ) )
	);

}, { p: 'vec3', return: 'vec3' } );

/**
 * Evaluates view-dependent cloth grazing Fresnel when built in a full material context
 * (camera + material present), falling back cleanly to macro fold highlight in standalone
 * fragment-only shader compilation tests.
 *
 * @private
 * @param {Node<float>} fallbackMask - Procedural fallback mask in `[0, 1]`.
 * @return {Node<float>} Grazing sheen factor in `[0, 1]`.
 */
const _safeGrazingSheen = /*@__PURE__*/ Fn( ( [ fallbackMask ], builder ) => {

	if ( builder && builder.camera && builder.material ) {

		const ndv = clamp( abs( dot( normalize( normalView ), normalize( positionViewDirection ) ) ), float( 0.0 ), float( 1.0 ) );
		return pow( max( float( 1.0 ).sub( ndv ), float( 1e-4 ) ), float( 3.0 ) );

	}

	return clamp( fallbackMask.mul( 0.35 ), float( 0.0 ), float( 1.0 ) );

} );

/**
 * Procedural anisotropic brushed metal micro-detail nodes (streaked directional micro-roughness,
 * subtle rolled-sheet tonal modulation, and high-metalness surface response).
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Brushed metal configuration.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.baseColor=0xc8cfd6] - Base metallic F0 albedo color.
 * @param {(number|Node<float>)} [options.roughness=0.24] - Mean surface roughness.
 * @param {(number|Node<float>)} [options.roughnessVariation=0.1] - Peak-to-peak streak roughness variation amplitude.
 * @param {(number|Node<float>)} [options.metalness=0.94] - Base metalness factor.
 * @param {(number|Node<float>)} [options.streakScale=28] - Cross-grain brushing frequency.
 * @param {(number|Node<float>)} [options.anisotropyStretch=14] - Elongation ratio along the brushed axis.
 * @param {(number|Node<float>)} [options.scale=1.0] - Global world-space scale multiplier.
 * @param {('x'|'y'|'z')} [options.axis='x'] - World axis along which brush streaks elongate.
 * @return {{colorNode: Node<vec3>, roughnessNode: Node<float>, metalnessNode: Node<float>}} Procedural PBR output nodes.
 */
export function brushedMetalNodes( options = {} ) {

	const opts = options || {};
	const baseColor = _toColorNode( opts.baseColor, 0xc8cfd6 );
	const baseRoughness = _toFloatNode( opts.roughness, 0.24 );
	const roughnessVariation = _toFloatNode( opts.roughnessVariation, 0.1 );
	const baseMetalness = _toFloatNode( opts.metalness, 0.94 );
	const streakScale = _toFloatNode( opts.streakScale, 28 );
	const anisotropyStretch = max( _toFloatNode( opts.anisotropyStretch, 14 ), float( 0.1 ) );
	const scale = _toFloatNode( opts.scale, 1.0 );
	const axis = opts.axis || 'x';

	const p = worldSpaceUVScale( scale );
	const alongFreq = streakScale.div( anisotropyStretch );

	let streakCoord;
	let fineStretch;

	if ( axis === 'y' ) {

		streakCoord = vec3( p.x.mul( streakScale ), p.y.mul( alongFreq ), p.z.mul( streakScale ) );
		fineStretch = vec3( 2.7, 1.0, 2.7 );

	} else if ( axis === 'z' ) {

		streakCoord = vec3( p.x.mul( streakScale ), p.y.mul( streakScale ), p.z.mul( alongFreq ) );
		fineStretch = vec3( 2.7, 2.7, 1.0 );

	} else {

		streakCoord = vec3( p.x.mul( alongFreq ), p.y.mul( streakScale ), p.z.mul( streakScale ) );
		fineStretch = vec3( 1.0, 2.7, 2.7 );

	}

	const primaryStreak = proceduralFbm3D( streakCoord, 3 );
	const fineStreak = proceduralNoise3D( streakCoord.mul( fineStretch ).add( vec3( 11.3, 5.7, 19.1 ) ) );
	const streak = mix( primaryStreak, fineStreak, float( 0.45 ) );
	const macroRoll = proceduralNoise3D( p.mul( 1.6 ) );

	const albedoMod = float( 1.0 )
		.add( streak.sub( 0.5 ).mul( 0.12 ) )
		.add( macroRoll.sub( 0.5 ).mul( 0.06 ) );

	const colorNode = max( baseColor.mul( albedoMod ), vec3( 0.0 ) );
	const roughnessNode = clamp(
		baseRoughness
			.add( streak.sub( 0.5 ).mul( roughnessVariation ).mul( 2.0 ) )
			.add( macroRoll.sub( 0.5 ).mul( roughnessVariation ).mul( 0.45 ) ),
		float( 0.04 ),
		float( 0.98 )
	);
	const metalnessNode = clamp(
		baseMetalness.sub( float( 1.0 ).sub( streak ).mul( 0.03 ) ),
		float( 0.0 ),
		float( 1.0 )
	);

	return { colorNode, roughnessNode, metalnessNode };

}

/**
 * Procedural matte architectural plaster / stucco nodes with macro hand-trowel variation,
 * medium limewash mottling, and fine mineral grain roughness.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Architectural plaster configuration.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.baseColor=0xe6dcd0] - Plaster wall albedo color.
 * @param {(number|Node<float>)} [options.roughness=0.84] - Mean matte plaster roughness.
 * @param {(number|Node<float>)} [options.variation=0.08] - Strength of trowel and grain tonal/roughness variation.
 * @param {(number|Node<float>)} [options.scale=2.5] - World-space coordinate frequency scale.
 * @return {{colorNode: Node<vec3>, roughnessNode: Node<float>}} Procedural PBR output nodes.
 */
export function architecturalPlasterNodes( options = {} ) {

	const opts = options || {};
	const baseColor = _toColorNode( opts.baseColor, 0xe6dcd0 );
	const baseRoughness = _toFloatNode( opts.roughness, 0.84 );
	const variation = _toFloatNode( opts.variation, 0.08 );
	const scale = _toFloatNode( opts.scale, 2.5 );

	const p = worldSpaceUVScale( scale );

	// Subtle domain warp simulates overlapping hand-trowel plaster passes
	const warp = proceduralNoise3D( p.mul( 0.35 ) ).sub( 0.5 ).mul( 0.9 );
	const trowel = proceduralFbm3D( p.mul( 0.45 ).add( vec3( warp, warp.mul( 0.5 ), warp.negate() ) ), 4 );
	const mottle = proceduralFbm3D( p.mul( 1.45 ).add( vec3( 7.3, 19.1, 3.7 ) ), 3 );
	const grain = proceduralNoise3D( p.mul( 18.0 ) );

	const colorMod = float( 1.0 )
		.add( trowel.sub( 0.5 ).mul( variation ).mul( 1.4 ) )
		.add( mottle.sub( 0.5 ).mul( variation ).mul( 0.7 ) )
		.sub( grain.sub( 0.5 ).mul( variation ).mul( 0.35 ) );

	const colorNode = max( baseColor.mul( colorMod ), vec3( 0.0 ) );
	const roughnessNode = clamp(
		baseRoughness
			.add( float( 0.5 ).sub( trowel ).mul( variation ).mul( 1.2 ) )
			.add( grain.sub( 0.5 ).mul( variation ).mul( 0.9 ) ),
		float( 0.45 ),
		float( 0.99 )
	);

	return { colorNode, roughnessNode };

}

/**
 * Procedural polished studio concrete nodes combining multi-scale hydration blotches,
 * cellular Voronoi aggregate speckles, and power-trowel sheen variation.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Polished concrete configuration.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.baseColor=0x878b90] - Concrete base albedo color.
 * @param {(number|Node<float>)} [options.roughness=0.42] - Mean polished concrete roughness.
 * @param {(number|Node<float>)} [options.variation=0.18] - Trowel sheen and blotch roughness variation.
 * @param {(number|Node<float>)} [options.scale=1.6] - World-space coordinate frequency scale.
 * @return {{colorNode: Node<vec3>, roughnessNode: Node<float>}} Procedural PBR output nodes.
 */
export function polishedConcreteNodes( options = {} ) {

	const opts = options || {};
	const baseColor = _toColorNode( opts.baseColor, 0x878b90 );
	const baseRoughness = _toFloatNode( opts.roughness, 0.42 );
	const variation = _toFloatNode( opts.variation, 0.18 );
	const scale = _toFloatNode( opts.scale, 1.6 );

	const p = worldSpaceUVScale( scale );

	const macroBlotch = proceduralFbm3D( p.mul( 0.55 ), 4 );
	const midBlotch = proceduralFbm3D( p.mul( 2.1 ).add( vec3( 9.4, 3.1, 14.7 ) ), 3 );
	const vor = proceduralVoronoi3D( p.mul( 9.5 ) );
	const speckle = float( 1.0 ).sub( smoothstep( float( 0.08 ), float( 0.24 ), vor ) );
	const grit = proceduralNoise3D( p.mul( 24.0 ) );
	const trowelSheen = smoothstep( float( 0.30 ), float( 0.74 ), macroBlotch );

	const blotchShade = float( 0.86 )
		.add( macroBlotch.mul( 0.20 ) )
		.add( midBlotch.sub( 0.5 ).mul( 0.12 ) )
		.add( grit.sub( 0.5 ).mul( 0.05 ) );

	const concreteCol = baseColor.mul( blotchShade );
	const aggregateCol = mix( baseColor.mul( 0.68 ), baseColor.mul( 1.24 ), grit );
	const colorNode = max( mix( concreteCol, aggregateCol, speckle.mul( 0.42 ) ), vec3( 0.0 ) );

	const roughnessNode = clamp(
		baseRoughness
			.add( float( 0.5 ).sub( trowelSheen ).mul( variation ).mul( 1.3 ) )
			.add( midBlotch.sub( 0.5 ).mul( variation ).mul( 0.75 ) )
			.add( speckle.mul( variation ).mul( 0.35 ) )
			.add( grit.sub( 0.5 ).mul( 0.05 ) ),
		float( 0.08 ),
		float( 0.96 )
	);

	return { colorNode, roughnessNode };

}

/**
 * Procedural architectural wood plank nodes with staggered running-bond board seams,
 * warped wood-ring growth fibers (`sin( p + fbm )`), per-plank tonal variation, and
 * matte recessed seams versus satin wood faces.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Wood plank configuration.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.baseColor=0xa67c52] - Primary wood albedo color.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.grainColor=0x6b4728] - Darker wood-ring fiber color.
 * @param {(number|Node<float>)} [options.plankWidth=0.22] - Individual plank width in world meters.
 * @param {(number|Node<float>)} [options.plankLength=1.4] - Individual plank length in world meters.
 * @param {(number|Node<float>)} [options.roughness=0.48] - Mean satin plank surface roughness.
 * @param {(number|Node<float>)} [options.scale=1.0] - Global world-space scale multiplier.
 * @return {{colorNode: Node<vec3>, roughnessNode: Node<float>}} Procedural PBR output nodes.
 */
export function woodPlankNodes( options = {} ) {

	const opts = options || {};
	const baseColor = _toColorNode( opts.baseColor, 0xa67c52 );
	const grainColor = _toColorNode( opts.grainColor, 0x6b4728 );
	const plankWidth = max( _toFloatNode( opts.plankWidth, 0.22 ), float( 0.01 ) );
	const plankLength = max( _toFloatNode( opts.plankLength, 1.4 ), float( 0.05 ) );
	const baseRoughness = _toFloatNode( opts.roughness, 0.48 );
	const scale = _toFloatNode( opts.scale, 1.0 );

	const p = worldSpaceUVScale( scale );
	const dom = _triplanarDominantCoord( p );

	// Staggered running-bond plank grid
	const across = dom.x.div( plankWidth );
	const plankRow = floor( across );
	const rowStagger = proceduralHash3( vec3( plankRow, 13.7, 7.3 ) ).mul( 0.65 );
	const alongStaggered = dom.y.div( plankLength ).add( rowStagger );
	const plankCol = floor( alongStaggered );
	const sliceId = floor( dom.z.mul( 2.0 ).add( 0.5 ) );
	const plankId = vec3( plankRow, plankCol, sliceId );

	const plankTone = proceduralHash3( plankId );
	const plankWarmth = proceduralHash3( plankId.add( vec3( 19.2, 41.8, 3.1 ) ) );
	const plankSeed = proceduralHash3( plankId.add( vec3( 31.4, 17.2, 5.9 ) ) ).mul( 12.0 );

	// Recessed board bevel/seam mask (0 in seam, 1 on plank surface)
	const localU = fract( across );
	const localV = fract( alongStaggered );
	const edgeU = min( localU, float( 1.0 ).sub( localU ) );
	const edgeV = min( localV, float( 1.0 ).sub( localV ) );
	const seamU = clamp( float( 0.005 ).div( plankWidth ), float( 0.008 ), float( 0.06 ) );
	const seamV = clamp( float( 0.005 ).div( plankLength ), float( 0.002 ), float( 0.03 ) );
	const seamMask = min( smoothstep( float( 0.0 ), seamU, edgeU ), smoothstep( float( 0.0 ), seamV, edgeV ) );

	// Cathedral growth rings: sin( p + fbm ) + fine longitudinal pore fibers
	const grainPos = vec3( dom.x.mul( 16.0 ), dom.y.mul( 2.2 ), dom.z.mul( 16.0 ) )
		.add( vec3( plankSeed, plankSeed.mul( 0.35 ), plankSeed.mul( 0.7 ) ) );
	const fbmWarp = proceduralFbm3D( grainPos.mul( vec3( 0.45, 0.25, 0.45 ) ), 4 );
	const ringWave = sin( grainPos.x.mul( 1.9 ).add( fbmWarp.mul( 7.8 ) ) ).mul( 0.5 ).add( 0.5 );
	const rings = pow( max( ringWave, float( 1e-4 ) ), float( 1.55 ) );
	const fibers = proceduralNoise3D( vec3( dom.x.mul( 72.0 ), dom.y.mul( 6.5 ), dom.z.mul( 72.0 ) ).add( vec3( plankSeed ) ) );

	const ringCol = mix( grainColor, baseColor, rings );
	const plankTint = vec3(
		float( 0.90 ).add( plankTone.mul( 0.22 ) ).add( plankWarmth.sub( 0.5 ).mul( 0.06 ) ),
		float( 0.88 ).add( plankTone.mul( 0.22 ) ),
		float( 0.86 ).add( plankTone.mul( 0.20 ) ).sub( plankWarmth.sub( 0.5 ).mul( 0.05 ) )
	);
	const plankColor = ringCol.mul( plankTint ).mul( float( 0.94 ).add( fibers.mul( 0.11 ) ) );
	const seamCol = grainColor.mul( 0.28 );

	const colorNode = max( mix( seamCol, plankColor, seamMask ), vec3( 0.0 ) );

	const plankRough = clamp(
		baseRoughness
			.add( float( 0.5 ).sub( rings ).mul( 0.12 ) )
			.add( fibers.sub( 0.5 ).mul( 0.06 ) )
			.add( plankTone.sub( 0.5 ).mul( 0.08 ) ),
		float( 0.12 ),
		float( 0.92 )
	);
	const roughnessNode = mix( float( 0.92 ), plankRough, seamMask );

	return { colorNode, roughnessNode };

}

/**
 * Procedural architectural ceramic tile nodes with crisp recessed matte grout lines,
 * subtle per-tile tonal firing variation, and glossy ceramic glaze sheen.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Ceramic tile configuration.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.tileColor=0xd8d5ce] - Glazed tile albedo color.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.groutColor=0x6c6a66] - Recessed mortar grout color.
 * @param {(number|Node<float>)} [options.tileSize=0.4] - Tile pitch in world meters.
 * @param {(number|Node<float>)} [options.groutWidth=0.025] - Normalized grout joint fraction relative to tile pitch.
 * @param {(number|Node<float>)} [options.roughness=0.18] - Glossy ceramic tile face roughness.
 * @param {(number|Node<float>)} [options.scale=1.0] - Global world-space scale multiplier.
 * @return {{colorNode: Node<vec3>, roughnessNode: Node<float>}} Procedural PBR output nodes.
 */
export function ceramicTileNodes( options = {} ) {

	const opts = options || {};
	const tileColor = _toColorNode( opts.tileColor, 0xd8d5ce );
	const groutColor = _toColorNode( opts.groutColor, 0x6c6a66 );
	const tileSize = max( _toFloatNode( opts.tileSize, 0.4 ), float( 0.01 ) );
	const groutWidth = _toFloatNode( opts.groutWidth, 0.025 );
	const baseRoughness = _toFloatNode( opts.roughness, 0.18 );
	const scale = _toFloatNode( opts.scale, 1.0 );

	const p = worldSpaceUVScale( scale );
	const dom = _triplanarDominantCoord( p );

	const tileUV = vec2( dom.x, dom.y ).div( tileSize );
	const tileId = vec3( floor( tileUV.x ), floor( tileUV.y ), floor( dom.z.mul( 2.0 ).add( 0.5 ) ) );
	const localUV = fract( tileUV );

	const edgeDist = min(
		min( localUV.x, float( 1.0 ).sub( localUV.x ) ),
		min( localUV.y, float( 1.0 ).sub( localUV.y ) )
	);
	const halfGrout = clamp( groutWidth.mul( 0.5 ), float( 0.002 ), float( 0.42 ) );
	const tileMask = smoothstep( halfGrout, halfGrout.add( 0.012 ), edgeDist );

	const tileRand = proceduralHash3( tileId );
	const glazeWave = proceduralFbm3D( p.mul( 3.2 ), 3 );
	const groutGrain = proceduralNoise3D( p.mul( 38.0 ) );

	const faceCol = tileColor
		.mul( float( 0.93 ).add( tileRand.mul( 0.14 ) ) )
		.mul( float( 0.96 ).add( glazeWave.mul( 0.08 ) ) );
	const mortarCol = groutColor.mul( float( 0.88 ).add( groutGrain.mul( 0.24 ) ) );

	const colorNode = max( mix( mortarCol, faceCol, tileMask ), vec3( 0.0 ) );

	const tileRough = clamp(
		baseRoughness
			.add( glazeWave.sub( 0.5 ).mul( 0.07 ) )
			.add( tileRand.sub( 0.5 ).mul( 0.04 ) ),
		float( 0.04 ),
		float( 0.88 )
	);
	const roughnessNode = mix( float( 0.92 ), tileRough, tileMask );

	return { colorNode, roughnessNode };

}

/**
 * Procedural woven fabric / velvet nodes combining orthogonal warp/weft thread micro-patterns,
 * subtle macro drape folds, and grazing cloth sheen.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Fabric weave configuration.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.baseColor=0x5c2434] - Fabric base dye color.
 * @param {(number|Node<float>)} [options.threadScale=45] - Thread density in threads per meter.
 * @param {(number|Node<float>)} [options.roughness=0.88] - Matte cloth micro-roughness.
 * @param {(number|Node<float>)} [options.scale=1.0] - Global world-space scale multiplier.
 * @param {(number|Node<float>)} [options.sheenStrength=0.18] - Grazing velvet sheen lift strength.
 * @return {{colorNode: Node<vec3>, roughnessNode: Node<float>}} Procedural PBR output nodes.
 */
export function fabricWeaveNodes( options = {} ) {

	const opts = options || {};
	const baseColor = _toColorNode( opts.baseColor, 0x5c2434 );
	const threadScale = _toFloatNode( opts.threadScale, 45 );
	const baseRoughness = _toFloatNode( opts.roughness, 0.88 );
	const scale = _toFloatNode( opts.scale, 1.0 );
	const sheenStrength = _toFloatNode( opts.sheenStrength, 0.18 );

	const p = worldSpaceUVScale( scale );
	const dom = _triplanarDominantCoord( p );
	const uv = vec2( dom.x, dom.y ).mul( threadScale );

	// Alternating plain-weave warp and weft thread profile
	const warp = sin( uv.x.mul( 6.2831853 ) ).mul( 0.5 ).add( 0.5 );
	const weft = sin( uv.y.mul( 6.2831853 ) ).mul( 0.5 ).add( 0.5 );
	const checker = sin( uv.x.mul( 3.14159265 ) ).mul( sin( uv.y.mul( 3.14159265 ) ) );
	const weaveHeight = mix( warp, weft, smoothstep( float( - 0.35 ), float( 0.35 ), checker ) );

	const fuzz = proceduralNoise3D( p.mul( threadScale.mul( 1.6 ) ) );
	const macroFold = proceduralFbm3D( p.mul( 2.4 ), 3 );
	const grazing = _safeGrazingSheen( macroFold );

	const wovenCol = baseColor
		.mul( float( 0.86 ).add( weaveHeight.mul( 0.18 ) ).add( fuzz.sub( 0.5 ).mul( 0.06 ) ) )
		.mul( float( 0.90 ).add( macroFold.mul( 0.20 ) ) );

	const sheenTint = wovenCol.mul( 1.32 ).add( vec3( 0.045 ) );
	const colorNode = max( mix( wovenCol, sheenTint, clamp( grazing.mul( sheenStrength ), float( 0.0 ), float( 1.0 ) ) ), vec3( 0.0 ) );

	const roughnessNode = clamp(
		baseRoughness
			.add( float( 0.5 ).sub( weaveHeight ).mul( 0.09 ) )
			.add( fuzz.sub( 0.5 ).mul( 0.05 ) )
			.sub( grazing.mul( 0.08 ) ),
		float( 0.45 ),
		float( 0.99 )
	);

	return { colorNode, roughnessNode };

}

/**
 * Procedural exterior studio asphalt nodes with granular crushed-stone aggregate,
 * bitumen wear mottling, damp absorption halos, and smooth reflective wet rain puddles.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Wet asphalt configuration.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.baseColor=0x26282c] - Dry asphalt albedo color.
 * @param {(number|Node<float>)} [options.wetness=0.45] - Rain puddle coverage in `[0, 1]`.
 * @param {(number|Node<float>)} [options.puddleScale=0.45] - World-space frequency of puddle contours.
 * @param {(number|Node<float>)} [options.scale=1.0] - Global world-space scale multiplier.
 * @return {{colorNode: Node<vec3>, roughnessNode: Node<float>}} Procedural PBR output nodes.
 */
export function asphaltPuddleNodes( options = {} ) {

	const opts = options || {};
	const baseColor = _toColorNode( opts.baseColor, 0x26282c );
	const wetness = clamp( _toFloatNode( opts.wetness, 0.45 ), float( 0.0 ), float( 1.0 ) );
	const puddleScale = _toFloatNode( opts.puddleScale, 0.45 );
	const scale = _toFloatNode( opts.scale, 1.0 );

	const p = worldSpaceUVScale( scale );

	const aggregateVor = proceduralVoronoi3D( p.mul( 26.0 ) );
	const stoneSpeck = float( 1.0 ).sub( smoothstep( float( 0.05 ), float( 0.35 ), aggregateVor ) );
	const grit = proceduralNoise3D( p.mul( 64.0 ) );
	const wear = proceduralFbm3D( p.mul( 1.8 ), 4 );

	const puddleCoord = vec3( p.x, p.y.mul( 0.25 ), p.z ).mul( puddleScale );
	const puddleNoise = proceduralFbm3D( puddleCoord, 4 );
	const wetEnable = smoothstep( float( 0.0 ), float( 0.05 ), wetness );
	const threshold = float( 1.0 ).sub( wetness );

	const puddleMask = smoothstep( threshold.sub( 0.08 ), threshold.add( 0.06 ), puddleNoise ).mul( wetEnable );
	const dampMask = smoothstep( threshold.sub( 0.24 ), threshold.sub( 0.02 ), puddleNoise ).mul( wetEnable );

	const dryCol = baseColor.mul(
		float( 0.78 )
			.add( wear.mul( 0.32 ) )
			.add( stoneSpeck.mul( 0.24 ) )
			.add( grit.sub( 0.5 ).mul( 0.14 ) )
	);
	const wetDarken = max( dampMask.mul( 0.65 ), puddleMask );
	const colorNode = max( mix( dryCol, dryCol.mul( 0.52 ), wetDarken ), vec3( 0.0 ) );

	const dryRough = clamp(
		float( 0.84 )
			.add( grit.sub( 0.5 ).mul( 0.14 ) )
			.sub( stoneSpeck.mul( 0.08 ) ),
		float( 0.55 ),
		float( 0.98 )
	);
	const dampRough = mix( dryRough, float( 0.42 ), dampMask.mul( 0.7 ) );
	const roughnessNode = clamp( mix( dampRough, float( 0.04 ), puddleMask ), float( 0.03 ), float( 0.98 ) );

	return { colorNode, roughnessNode };

}

/**
 * Procedural weathered painted metal nodes combining optional geometry curvature masks
 * (`curvatureWearNode` from `../stylized/CurvatureMask.js`) or pure 3D world-space noise
 * fallback to reveal chipped bare metallic edges and matte cavity grime.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Weathered paint configuration.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.paintColor=0x4c606c] - Topcoat enamel paint color.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.underColor=0xa4acb4] - Exposed bare metal substrate color.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.dirtColor=0x231e19] - Crevice grime / oil dirt color.
 * @param {(number|Node<float>)} [options.roughness=0.55] - Topcoat paint roughness.
 * @param {(number|Node<float>)} [options.wearAmount=0.55] - Edge chipping / bare-metal exposure strength in `[0, 1]`.
 * @param {(number|Node<float>)} [options.dirtAmount=0.35] - Cavity grime / dirt accumulation strength in `[0, 1]`.
 * @param {boolean} [options.useCurvature=false] - Enable `curvatureWearNode` reading `aCurvature` vertex attribute.
 * @param {(number|Node<float>)} [options.scale=1.0] - Global world-space scale multiplier.
 * @return {{colorNode: Node<vec3>, roughnessNode: Node<float>, metalnessNode: Node<float>}} Procedural PBR output nodes.
 */
export function weatheredPaintNodes( options = {} ) {

	const opts = options || {};
	const paintColor = _toColorNode( opts.paintColor, 0x4c606c );
	const underColor = _toColorNode( opts.underColor, 0xa4acb4 );
	const dirtColor = _toColorNode( opts.dirtColor, 0x231e19 );
	const baseRoughness = _toFloatNode( opts.roughness, 0.55 );
	const wearAmount = clamp( _toFloatNode( opts.wearAmount, 0.55 ), float( 0.0 ), float( 1.0 ) );
	const dirtAmount = clamp( _toFloatNode( opts.dirtAmount, 0.35 ), float( 0.0 ), float( 1.0 ) );
	const useCurvature = opts.useCurvature === true;
	const scale = _toFloatNode( opts.scale, 1.0 );

	const p = worldSpaceUVScale( scale );

	const chipNoise = proceduralFbm3D( p.mul( 3.2 ), 4 );
	const flakeVor = proceduralVoronoi3D( p.mul( 11.0 ) );
	const grimeNoise = proceduralFbm3D( p.mul( 2.1 ).add( vec3( 19.3, 7.1, 43.5 ) ), 4 );
	const paintDetail = proceduralNoise3D( p.mul( 18.0 ) );

	let wearMask;
	let dirtMask;

	if ( useCurvature ) {

		const curv = curvatureWearNode( {
			noisePosition: p,
			noiseScale: 3.5,
			edgeStrength: 1.0,
			cavityStrength: 1.0
		} );

		const edgeSignal = curv.edgeWear.mul( 0.80 )
			.add( float( 1.0 ).sub( flakeVor ).mul( 0.32 ) )
			.add( chipNoise.mul( 0.18 ) );
		wearMask = clamp( smoothstep( float( 0.32 ), float( 0.62 ), edgeSignal ).mul( wearAmount ), float( 0.0 ), float( 1.0 ) );

		const cavSignal = curv.cavityDirt.mul( 0.85 ).add( grimeNoise.mul( 0.35 ) );
		dirtMask = clamp( smoothstep( float( 0.25 ), float( 0.65 ), cavSignal ).mul( dirtAmount ), float( 0.0 ), float( 1.0 ) );

	} else {

		const chipSignal = chipNoise.mul( 0.65 ).add( float( 1.0 ).sub( flakeVor ).mul( 0.35 ) );
		const wearEnable = smoothstep( float( 0.0 ), float( 0.05 ), wearAmount );
		const wearThreshold = float( 1.0 ).sub( wearAmount.mul( 0.65 ) );
		wearMask = smoothstep( wearThreshold.sub( 0.08 ), wearThreshold.add( 0.06 ), chipSignal ).mul( wearEnable );

		const dirtEnable = smoothstep( float( 0.0 ), float( 0.05 ), dirtAmount );
		const dirtThreshold = float( 1.0 ).sub( dirtAmount.mul( 0.70 ) );
		dirtMask = smoothstep( dirtThreshold.sub( 0.14 ), dirtThreshold.add( 0.14 ), grimeNoise ).mul( dirtEnable );

	}

	const coatCol = paintColor.mul( float( 0.92 ).add( paintDetail.mul( 0.16 ) ) );
	const bareCol = underColor.mul( float( 0.88 ).add( chipNoise.mul( 0.22 ) ) );
	const surfaceCol = mix( coatCol, bareCol, wearMask );
	const colorNode = max( mix( surfaceCol, dirtColor, dirtMask.mul( 0.78 ) ), vec3( 0.0 ) );

	const coatRough = clamp( baseRoughness.add( paintDetail.sub( 0.5 ).mul( 0.14 ) ), float( 0.10 ), float( 0.96 ) );
	const bareRough = clamp( float( 0.26 ).add( float( 1.0 ).sub( chipNoise ).mul( 0.16 ) ), float( 0.08 ), float( 0.65 ) );
	const roughnessNode = clamp( mix( mix( coatRough, bareRough, wearMask ), float( 0.91 ), dirtMask.mul( 0.85 ) ), float( 0.06 ), float( 0.98 ) );

	const baseMetal = mix( float( 0.08 ), float( 0.92 ), wearMask );
	const metalnessNode = clamp( baseMetal.mul( float( 1.0 ).sub( dirtMask.mul( 0.80 ) ) ), float( 0.0 ), float( 1.0 ) );

	return { colorNode, roughnessNode, metalnessNode };

}
