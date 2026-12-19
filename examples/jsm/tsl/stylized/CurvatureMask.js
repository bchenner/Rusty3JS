import { BufferAttribute } from 'three';
import {
	attribute,
	clamp,
	float,
	max,
	mx_noise_float,
	normalWorld,
	positionWorld,
	smoothstep,
	uniform,
	vec3
} from 'three/tsl';

/**
 * Wraps a scalar or `Node` in a live `UniformNode<float>`.
 *
 * @private
 * @param {any} value - Scalar or node.
 * @param {number} fallback - Default value.
 * @return {Node<float>} Uniform or passed node.
 */
function _toUniformFloat( value, fallback ) {

	if ( value && value.isNode ) return value;

	return uniform( value !== undefined ? value : fallback );

}

/**
 * Clamps a scalar to `[-1, 1]` before `Math.acos` to avoid numerical `NaN`.
 *
 * @private
 * @param {number} v - Cosine value.
 * @return {number} Clamped cosine.
 */
function _clampUnit( v ) {

	return v < - 1.0 ? - 1.0 : ( v > 1.0 ? 1.0 : v );

}

/**
 * Computes per-vertex signed mean curvature and cavity masks directly on a `BufferGeometry`.
 *
 * Pure CPU geometry processor with zero GPU dependency (works identically for WebGL and WebGPU).
 * Builds spatial position-welded 1-ring adjacency so non-indexed meshes, hard-edged primitives
 * (`BoxGeometry`), and UV-seam-split assets compute seamless signed curvature across shared corners.
 *
 * Writes two normalized `[0, 1]` vertex `BufferAttribute`s directly onto `geometry`:
 * - `aCurvature` (default): `0.5` = flat, `> 0.5` = convex ridge / edge wear, `< 0.5` = concave crease / cavity
 * - `aCavity` (default): `0.0` = flat or convex, `(0, 1]` = concave crevice depth
 *
 * @param {BufferGeometry} geometry - Target geometry to analyze and annotate.
 * @param {Object} [options={}] - Curvature baking configuration.
 * @param {number} [options.weldTolerance=1e-5] - Spatial quantization tolerance for welding split vertices.
 * @param {number} [options.scale=1.5] - Curvature contrast multiplier before hyperbolic normalization.
 * @param {number} [options.cavityGain=1.0] - Multiplier on the normalized `[0, 1]` cavity mask.
 * @param {number} [options.smoothingIterations=0] - Number of 1-ring Laplacian smoothing passes over raw curvature.
 * @param {string} [options.curvatureAttribute='aCurvature'] - Name of the output curvature attribute.
 * @param {string} [options.cavityAttribute='aCavity'] - Name of the output cavity attribute.
 * @return {BufferAttribute} The generated `aCurvature` buffer attribute attached to `geometry`.
 */
export function computeCurvatureAttribute( geometry, options = {} ) {

	const opts = options || {};
	const weldTolerance = opts.weldTolerance !== undefined ? opts.weldTolerance : 1e-5;
	const scale = opts.scale !== undefined ? opts.scale : 1.5;
	const cavityGain = opts.cavityGain !== undefined ? opts.cavityGain : 1.0;
	const smoothingIterations = opts.smoothingIterations !== undefined ? Math.max( 0, Math.floor( opts.smoothingIterations ) ) : 0;
	const curvatureAttrName = opts.curvatureAttribute || 'aCurvature';
	const cavityAttrName = opts.cavityAttribute || 'aCavity';

	const posAttr = geometry.getAttribute( 'position' );

	if ( ! posAttr || posAttr.count === 0 ) {

		const emptyCurvature = new BufferAttribute( new Float32Array( 0 ), 1 );
		const emptyCavity = new BufferAttribute( new Float32Array( 0 ), 1 );
		geometry.setAttribute( curvatureAttrName, emptyCurvature );
		geometry.setAttribute( cavityAttrName, emptyCavity );

		return emptyCurvature;

	}

	const vertexCount = posAttr.count;
	const invTol = weldTolerance > 0.0 ? 1.0 / weldTolerance : 1e5;

	// 1. Spatial position welding for seamless adjacency across hard normals & UV seams
	const weldIndexByKey = new Map();
	const weldMap = new Uint32Array( vertexCount );
	const weldedPos = [];

	for ( let i = 0; i < vertexCount; i ++ ) {

		const px = posAttr.getX( i );
		const py = posAttr.getY( i );
		const pz = posAttr.getZ( i );

		const qx = Math.round( px * invTol ) + 0;
		const qy = Math.round( py * invTol ) + 0;
		const qz = Math.round( pz * invTol ) + 0;
		const key = `${ qx },${ qy },${ qz }`;

		let w = weldIndexByKey.get( key );

		if ( w === undefined ) {

			w = weldedPos.length / 3;
			weldIndexByKey.set( key, w );
			weldedPos.push( px, py, pz );

		}

		weldMap[ i ] = w;

	}

	const weldedCount = weldedPos.length / 3;
	const weldedNormals = new Float64Array( weldedCount * 3 );
	const neighbors = new Array( weldedCount );

	for ( let w = 0; w < weldedCount; w ++ ) {

		neighbors[ w ] = new Set();

	}

	// 2. Accumulate angle-weighted smooth normals & build welded 1-ring adjacency
	const indexAttr = geometry.getIndex();
	const triCount = indexAttr !== null ? Math.floor( indexAttr.count / 3 ) : Math.floor( vertexCount / 3 );

	for ( let t = 0; t < triCount; t ++ ) {

		const base = t * 3;
		const i0 = indexAttr !== null ? indexAttr.getX( base ) : base;
		const i1 = indexAttr !== null ? indexAttr.getX( base + 1 ) : base + 1;
		const i2 = indexAttr !== null ? indexAttr.getX( base + 2 ) : base + 2;

		const w0 = weldMap[ i0 ];
		const w1 = weldMap[ i1 ];
		const w2 = weldMap[ i2 ];

		if ( w0 === w1 || w1 === w2 || w2 === w0 ) continue;

		const o0 = w0 * 3;
		const o1 = w1 * 3;
		const o2 = w2 * 3;

		const p0x = weldedPos[ o0 ], p0y = weldedPos[ o0 + 1 ], p0z = weldedPos[ o0 + 2 ];
		const p1x = weldedPos[ o1 ], p1y = weldedPos[ o1 + 1 ], p1z = weldedPos[ o1 + 2 ];
		const p2x = weldedPos[ o2 ], p2y = weldedPos[ o2 + 1 ], p2z = weldedPos[ o2 + 2 ];

		const e01x = p1x - p0x, e01y = p1y - p0y, e01z = p1z - p0z;
		const e02x = p2x - p0x, e02y = p2y - p0y, e02z = p2z - p0z;
		const e12x = p2x - p1x, e12y = p2y - p1y, e12z = p2z - p1z;

		// Triangle face normal
		const fnx = e01y * e02z - e01z * e02y;
		const fny = e01z * e02x - e01x * e02z;
		const fnz = e01x * e02y - e01y * e02x;
		const fnLen = Math.hypot( fnx, fny, fnz );

		if ( fnLen <= 1e-12 ) continue;

		const invFnLen = 1.0 / fnLen;
		const ux = fnx * invFnLen;
		const uy = fny * invFnLen;
		const uz = fnz * invFnLen;

		const len01 = Math.hypot( e01x, e01y, e01z );
		const len02 = Math.hypot( e02x, e02y, e02z );
		const len12 = Math.hypot( e12x, e12y, e12z );

		if ( len01 <= 1e-12 || len02 <= 1e-12 || len12 <= 1e-12 ) continue;

		// Corner interior angles for tessellation-invariant vertex normal weighting
		const cos0 = _clampUnit( ( e01x * e02x + e01y * e02y + e01z * e02z ) / ( len01 * len02 ) );
		const cos1 = _clampUnit( ( - e01x * e12x - e01y * e12y - e01z * e12z ) / ( len01 * len12 ) );
		const cos2 = _clampUnit( ( e02x * e12x + e02y * e12y + e02z * e12z ) / ( len02 * len12 ) );

		const a0 = Math.acos( cos0 );
		const a1 = Math.acos( cos1 );
		const a2 = Math.acos( cos2 );

		weldedNormals[ o0 ] += ux * a0;
		weldedNormals[ o0 + 1 ] += uy * a0;
		weldedNormals[ o0 + 2 ] += uz * a0;

		weldedNormals[ o1 ] += ux * a1;
		weldedNormals[ o1 + 1 ] += uy * a1;
		weldedNormals[ o1 + 2 ] += uz * a1;

		weldedNormals[ o2 ] += ux * a2;
		weldedNormals[ o2 + 1 ] += uy * a2;
		weldedNormals[ o2 + 2 ] += uz * a2;

		// Undirected 1-ring adjacency
		neighbors[ w0 ].add( w1 );
		neighbors[ w0 ].add( w2 );
		neighbors[ w1 ].add( w0 );
		neighbors[ w1 ].add( w2 );
		neighbors[ w2 ].add( w0 );
		neighbors[ w2 ].add( w1 );

	}

	// Normalize welded smooth vertex normals
	for ( let w = 0; w < weldedCount; w ++ ) {

		const o = w * 3;
		const nLen = Math.hypot( weldedNormals[ o ], weldedNormals[ o + 1 ], weldedNormals[ o + 2 ] );

		if ( nLen > 1e-12 ) {

			const invLen = 1.0 / nLen;
			weldedNormals[ o ] *= invLen;
			weldedNormals[ o + 1 ] *= invLen;
			weldedNormals[ o + 2 ] *= invLen;

		}

	}

	// 3. Evaluate scale-invariant signed normal-deviation curvature over each 1-ring neighborhood
	// Positive: convex edge/ridge (normals diverge along outgoing edges)
	// Negative: concave crease/cavity (normals converge along outgoing edges)
	let rawCurvature = new Float64Array( weldedCount );

	for ( let w = 0; w < weldedCount; w ++ ) {

		const ring = neighbors[ w ];

		if ( ring.size === 0 ) continue;

		const ow = w * 3;
		const pwx = weldedPos[ ow ], pwy = weldedPos[ ow + 1 ], pwz = weldedPos[ ow + 2 ];
		const nwx = weldedNormals[ ow ], nwy = weldedNormals[ ow + 1 ], nwz = weldedNormals[ ow + 2 ];

		let accum = 0.0;
		let count = 0;

		for ( const u of ring ) {

			const ou = u * 3;
			const ex = weldedPos[ ou ] - pwx;
			const ey = weldedPos[ ou + 1 ] - pwy;
			const ez = weldedPos[ ou + 2 ] - pwz;
			const eLen = Math.hypot( ex, ey, ez );

			if ( eLen <= 1e-12 ) continue;

			const dnx = weldedNormals[ ou ] - nwx;
			const dny = weldedNormals[ ou + 1 ] - nwy;
			const dnz = weldedNormals[ ou + 2 ] - nwz;

			accum += ( dnx * ex + dny * ey + dnz * ez ) / eLen;
			count ++;

		}

		if ( count > 0 ) {

			rawCurvature[ w ] = accum / count;

		}

	}

	// 4. Optional Laplacian smoothing over welded adjacency
	if ( smoothingIterations > 0 ) {

		let nextCurvature = new Float64Array( weldedCount );

		for ( let iter = 0; iter < smoothingIterations; iter ++ ) {

			for ( let w = 0; w < weldedCount; w ++ ) {

				const ring = neighbors[ w ];

				if ( ring.size === 0 ) {

					nextCurvature[ w ] = rawCurvature[ w ];
					continue;

				}

				let sum = rawCurvature[ w ];

				for ( const u of ring ) {

					sum += rawCurvature[ u ];

				}

				nextCurvature[ w ] = sum / ( ring.size + 1 );

			}

			const tmp = rawCurvature;
			rawCurvature = nextCurvature;
			nextCurvature = tmp;

		}

	}

	// 5. Normalize signed curvature to [0, 1] (0.5 = flat) and derive [0, 1] cavity mask
	const weldedCurvature = new Float32Array( weldedCount );
	const weldedCavity = new Float32Array( weldedCount );

	for ( let w = 0; w < weldedCount; w ++ ) {

		const normCurv = 0.5 + 0.5 * Math.tanh( rawCurvature[ w ] * scale );
		weldedCurvature[ w ] = normCurv;
		weldedCavity[ w ] = Math.min( 1.0, Math.max( 0.0, ( 0.5 - normCurv ) * 2.0 * cavityGain ) );

	}

	// 6. Scatter welded values back to all original geometry vertices
	const curvatureArray = new Float32Array( vertexCount );
	const cavityArray = new Float32Array( vertexCount );

	for ( let i = 0; i < vertexCount; i ++ ) {

		const w = weldMap[ i ];
		curvatureArray[ i ] = weldedCurvature[ w ];
		cavityArray[ i ] = weldedCavity[ w ];

	}

	const curvatureAttribute = new BufferAttribute( curvatureArray, 1 );
	const cavityAttribute = new BufferAttribute( cavityArray, 1 );

	geometry.setAttribute( curvatureAttrName, curvatureAttribute );
	geometry.setAttribute( cavityAttrName, cavityAttribute );

	return curvatureAttribute;

}

/**
 * TSL material helper reading vertex `aCurvature`, world-space `normalWorld.y`, and
 * procedural MaterialX Perlin noise (`mx_noise_float`) to generate procedural surface wear masks.
 *
 * Outputs `{ edgeWear, cavityDirt, topDust, curvature, uniforms }` ready to drive PBR or
 * stylized roughness, metallic edge scratches, crevice grime, and upward-facing dust/snow.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Wear mask tuning options.
 * @param {string} [options.curvatureAttribute='aCurvature'] - Vertex curvature attribute name.
 * @param {string} [options.cavityAttribute='aCavity'] - Optional vertex cavity attribute name.
 * @param {boolean} [options.useCavityAttribute=false] - Read `cavityAttribute` directly instead of deriving concavity from `aCurvature`.
 * @param {(number|Node<float>)} [options.noiseScale=4.0] - World-space frequency of procedural breakup noise.
 * @param {(number|Node<float>)} [options.edgeThreshold=0.25] - Convexity cutoff for edge wear scratches.
 * @param {(number|Node<float>)} [options.edgeSoftness=0.18] - Edge wear smoothstep feather.
 * @param {(number|Node<float>)} [options.edgeNoiseStrength=0.22] - Procedural noise modulation on convex edges.
 * @param {(number|Node<float>)} [options.edgeStrength=1.0] - Overall multiplier on `edgeWear`.
 * @param {(number|Node<float>)} [options.cavityThreshold=0.18] - Concavity cutoff for crevice dirt.
 * @param {(number|Node<float>)} [options.cavitySoftness=0.20] - Cavity dirt smoothstep feather.
 * @param {(number|Node<float>)} [options.cavityNoiseStrength=0.18] - Procedural noise modulation in crevices.
 * @param {(number|Node<float>)} [options.cavityStrength=1.0] - Overall multiplier on `cavityDirt`.
 * @param {(number|Node<float>)} [options.dustThreshold=0.55] - Upward normal threshold for top dust/snow accumulation.
 * @param {(number|Node<float>)} [options.dustSoftness=0.22] - Top dust transition softness.
 * @param {(number|Node<float>)} [options.dustNoiseStrength=0.20] - Procedural noise breakup on upward dust.
 * @param {(number|Node<float>)} [options.dustCavityBoost=0.35] - Extra dust accumulation in upward-facing crevices.
 * @param {(number|Node<float>)} [options.dustStrength=1.0] - Overall multiplier on `topDust`.
 * @param {?Node<vec3>} [options.noisePosition=null] - Optional custom 3D noise coordinate (defaults to `positionWorld`).
 * @return {{edgeWear: Node<float>, cavityDirt: Node<float>, topDust: Node<float>, curvature: Node<float>, uniforms: Object}} Wear mask nodes and live uniforms.
 */
export function curvatureWearNode( options = {} ) {

	const opts = options || {};
	const curvatureAttrName = opts.curvatureAttribute || 'aCurvature';
	const cavityAttrName = opts.cavityAttribute || 'aCavity';

	const uniforms = {
		noiseScale: _toUniformFloat( opts.noiseScale, 4.0 ),
		edgeThreshold: _toUniformFloat( opts.edgeThreshold, 0.25 ),
		edgeSoftness: _toUniformFloat( opts.edgeSoftness, 0.18 ),
		edgeNoiseStrength: _toUniformFloat( opts.edgeNoiseStrength, 0.22 ),
		edgeStrength: _toUniformFloat( opts.edgeStrength, 1.0 ),
		cavityThreshold: _toUniformFloat( opts.cavityThreshold, 0.18 ),
		cavitySoftness: _toUniformFloat( opts.cavitySoftness, 0.20 ),
		cavityNoiseStrength: _toUniformFloat( opts.cavityNoiseStrength, 0.18 ),
		cavityStrength: _toUniformFloat( opts.cavityStrength, 1.0 ),
		dustThreshold: _toUniformFloat( opts.dustThreshold, 0.55 ),
		dustSoftness: _toUniformFloat( opts.dustSoftness, 0.22 ),
		dustNoiseStrength: _toUniformFloat( opts.dustNoiseStrength, 0.20 ),
		dustCavityBoost: _toUniformFloat( opts.dustCavityBoost, 0.35 ),
		dustStrength: _toUniformFloat( opts.dustStrength, 1.0 )
	};

	const curvature = attribute( curvatureAttrName, 'float' );
	const convex = clamp( curvature.sub( 0.5 ).mul( 2.0 ), 0.0, 1.0 );
	const concave = opts.useCavityAttribute === true
		? clamp( attribute( cavityAttrName, 'float' ), 0.0, 1.0 )
		: clamp( float( 0.5 ).sub( curvature ).mul( 2.0 ), 0.0, 1.0 );

	const samplePos = ( opts.noisePosition !== undefined && opts.noisePosition !== null ? opts.noisePosition : positionWorld ).mul( uniforms.noiseScale );
	const edgeNoise = mx_noise_float( samplePos );
	const cavityNoise = mx_noise_float( samplePos.add( vec3( 17.3, 41.9, 7.1 ) ) );
	const dustNoise = mx_noise_float( samplePos.mul( 0.65 ).add( vec3( 53.1, 11.7, 29.4 ) ) );

	// 1. Convex edge-wear / metallic scratch mask
	const edgeSignal = convex.add( edgeNoise.mul( uniforms.edgeNoiseStrength ) );
	const edgeSoft = max( uniforms.edgeSoftness, float( 0.001 ) );
	const edgeWear = clamp(
		smoothstep( uniforms.edgeThreshold.sub( edgeSoft ), uniforms.edgeThreshold.add( edgeSoft ), edgeSignal ).mul( uniforms.edgeStrength ),
		0.0,
		1.0
	);

	// 2. Concave cavity-dirt / crevice grime mask
	const cavitySignal = concave.add( cavityNoise.mul( uniforms.cavityNoiseStrength ) );
	const cavitySoft = max( uniforms.cavitySoftness, float( 0.001 ) );
	const cavityDirt = clamp(
		smoothstep( uniforms.cavityThreshold.sub( cavitySoft ), uniforms.cavityThreshold.add( cavitySoft ), cavitySignal ).mul( uniforms.cavityStrength ),
		0.0,
		1.0
	);

	// 3. Upward-facing top-dust / snow accumulation mask (boosted in crevices)
	const upMask = clamp( normalWorld.y, 0.0, 1.0 );
	const dustSignal = upMask.add( concave.mul( uniforms.dustCavityBoost ) ).add( dustNoise.mul( uniforms.dustNoiseStrength ) );
	const dustSoft = max( uniforms.dustSoftness, float( 0.001 ) );
	const topDust = clamp(
		smoothstep( uniforms.dustThreshold.sub( dustSoft ), uniforms.dustThreshold.add( dustSoft ), dustSignal ).mul( uniforms.dustStrength ),
		0.0,
		1.0
	);

	return {
		edgeWear,
		cavityDirt,
		topDust,
		curvature,
		uniforms
	};

}
