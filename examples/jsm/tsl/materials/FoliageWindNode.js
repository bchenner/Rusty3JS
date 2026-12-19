import { Vector3 } from 'three';
import {
	Fn,
	clamp,
	cos,
	dot,
	float,
	max,
	mix,
	modelWorldMatrix,
	normalLocal,
	positionLocal,
	select,
	sin,
	sqrt,
	uniform,
	vec2,
	vec3,
	vec4
} from 'three/tsl';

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
 * Resolves a 3D vector input (`Vector3`, `[ x, y, z ]`, `{ x, y, z }`, or TSL `Node`) into a
 * live `UniformNode<vec3>` or passes through an existing TSL `Node`.
 *
 * @private
 * @param {any} value - Direction vector input or TSL node.
 * @param {Array<number>} fallback - Default `[ x, y, z ]` components.
 * @return {Node<vec3>} Vector3 uniform or node.
 */
function _toVec3Uniform( value, fallback ) {

	if ( value && value.isNode ) return value;

	const v = new Vector3( fallback[ 0 ], fallback[ 1 ], fallback[ 2 ] );

	if ( value !== undefined && value !== null ) {

		if ( value.isVector3 ) {

			v.copy( value );

		} else if ( Array.isArray( value ) ) {

			v.set(
				value[ 0 ] !== undefined ? value[ 0 ] : fallback[ 0 ],
				value[ 1 ] !== undefined ? value[ 1 ] : fallback[ 1 ],
				value[ 2 ] !== undefined ? value[ 2 ] : fallback[ 2 ]
			);

		} else if ( typeof value === 'object' ) {

			v.set(
				value.x !== undefined ? value.x : fallback[ 0 ],
				value.y !== undefined ? value.y : fallback[ 1 ],
				value.z !== undefined ? value.z : fallback[ 2 ]
			);

		}

	}

	return uniform( v );

}

/**
 * NaN-safe 3D vector normalization with guaranteed unit fallback.
 *
 * @private
 * @param {Node<vec3>} v - Input vector.
 * @param {Node<vec3>} fallback - Unit fallback vector when input length is near zero.
 * @return {Node<vec3>} Unit-length vector.
 */
const _safeNormalize3 = /*@__PURE__*/ Fn( ( [ v, fallback ] ) => {

	const lenSq = dot( v, v ).toConst();
	return select( lenSq.greaterThan( 1e-8 ), v.div( sqrt( max( lenSq, float( 1e-8 ) ) ) ), fallback );

}, { v: 'vec3', fallback: 'vec3', return: 'vec3' } );

/**
 * Multi-scale pure-time deterministic GPU tree, grass, and foliage wind sway TSL node.
 *
 * Combines three physically inspired motion scales phased by object world position
 * (`modelWorldMatrix` translation + vertex world coordinates) so neighboring trees and
 * grass blades sway asynchronously:
 * 1. Primary trunk/stem bend weighted smoothly by normalized height above root
 *    (`max( positionLocal.y, 0 ) / heightScale`), using explicit `h^2`/`h^3` polynomials
 *    with zero `pow(0, y)` hazards,
 * 2. Secondary branch sway along and across the wind vector,
 * 3. High-frequency leaf tip flutter (`edgeFlutter`).
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Foliage wind configuration.
 * @param {(number|Node<float>)} [options.time=0.0] - Simulation time in seconds.
 * @param {(number|Node<float>)} [options.windSpeed=1.8] - Primary trunk/branch sway frequency.
 * @param {(number|Node<float>)} [options.windStrength=0.25] - Primary horizontal bend amplitude in local units.
 * @param {(number|Node<float>)} [options.bendStiffness=0.5] - Stiffness blend in `[0, 1]` (`0` flexible quadratic grass, `1` stiffer cubic trunk).
 * @param {(number|Node<float>)} [options.flutterAmplitude=0.045] - High-frequency leaf tip flutter displacement amplitude.
 * @param {(number|Node<float>)} [options.flutterFrequency=5.5] - High-frequency leaf tip oscillation speed.
 * @param {(number|Node<float>)} [options.heightScale=2.0] - Characteristic foliage height above root (`y = 0`) for normalized bend weighting.
 * @param {(Vector3|Array<number>|Object|Node<vec3>)} [options.windDirection=[1,0,0.35]] - Prevailing wind direction vector.
 * @return {{positionNode: Node<vec3>, uniforms: {time: Node<float>, windSpeed: Node<float>, windStrength: Node<float>, bendStiffness: Node<float>, flutterAmplitude: Node<float>, flutterFrequency: Node<float>, heightScale: Node<float>, windDirection: Node<vec3>}}} Foliage wind output position node and live uniforms.
 */
export function foliageWindNode( options = {} ) {

	const opts = options || {};

	const time = _toFloatUniform( opts.time, 0.0 );
	const windSpeed = _toFloatUniform( opts.windSpeed, 1.8 );
	const windStrength = _toFloatUniform( opts.windStrength, 0.25 );
	const bendStiffness = _toFloatUniform( opts.bendStiffness, 0.5 );
	const flutterAmplitude = _toFloatUniform( opts.flutterAmplitude, 0.045 );
	const flutterFrequency = _toFloatUniform( opts.flutterFrequency, 5.5 );
	const heightScale = _toFloatUniform( opts.heightScale, 2.0 );
	const windDirection = _toVec3Uniform( opts.windDirection, [ 1.0, 0.0, 0.35 ] );

	// World-space object origin & vertex coordinates via modelWorldMatrix (safe inside vertex positionNode)
	const worldOrigin = modelWorldMatrix.mul( vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
	const vertexWorld = modelWorldMatrix.mul( vec4( positionLocal, 1.0 ) ).xyz;

	const safeWindDir = _safeNormalize3( windDirection, vec3( 1.0, 0.0, 0.0 ) );
	const windSideDir = _safeNormalize3(
		vec3( safeWindDir.z.negate(), float( 0.0 ), safeWindDir.x ),
		vec3( 0.0, 0.0, 1.0 )
	);

	// Spatial wind-field phase keyed to object world position so adjacent trees/blades desync organically
	const worldGustPhase = dot( vec2( worldOrigin.x, worldOrigin.z ), vec2( safeWindDir.x, safeWindDir.z ) ).mul( 0.37 )
		.add( dot( vec2( worldOrigin.x, worldOrigin.z ), vec2( 0.61, 0.89 ) ).mul( 0.23 ) );

	// Normalized height above root y = 0; roots remain strictly anchored (h = 0)
	const safeHeightScale = max( heightScale, float( 1e-4 ) );
	const h = clamp( max( positionLocal.y, float( 0.0 ) ).div( safeHeightScale ), float( 0.0 ), float( 1.0 ) );
	const h2 = h.mul( h );
	const h3 = h2.mul( h );
	const stiff = clamp( bendStiffness, float( 0.0 ), float( 1.0 ) );

	// Explicit quadratic-to-cubic stiffness blend: ZERO pow(0, y) hazard
	const primaryWeight = mix( h2, h3, stiff );

	// Outer canopy / leaf tip mask (edgeFlutter): zero at root, ramps up at upper outer tips
	const radialSq = positionLocal.x.mul( positionLocal.x ).add( positionLocal.z.mul( positionLocal.z ) );
	const radialDist = sqrt( max( radialSq, float( 1e-8 ) ) );
	const tipWeight = clamp( radialDist.div( max( safeHeightScale.mul( 0.45 ), float( 0.1 ) ) ), float( 0.0 ), float( 1.0 ) );
	const edgeFlutter = h.mul( float( 0.35 ).add( tipWeight.mul( 0.65 ) ) );

	// 1. Primary trunk / stem bend with prevailing downwind lean + slow atmospheric gust envelope
	const trunkPhase = time.mul( windSpeed ).sub( worldGustPhase );
	const gustMod = float( 0.65 ).add(
		sin( time.mul( windSpeed.mul( 0.31 ) ).sub( worldGustPhase.mul( 0.5 ) ) ).mul( 0.35 )
	);
	const primarySway = sin( trunkPhase ).mul( 0.65 )
		.add( sin( trunkPhase.mul( 0.53 ).add( 1.3 ) ).mul( 0.35 ) )
		.add( 0.32 );

	const bendMag = primarySway.mul( windStrength ).mul( gustMod ).mul( primaryWeight );
	const primaryOffsetXZ = safeWindDir.mul( bendMag );
	// Natural arc-length vertical dip so bending stems arc instead of stretching
	const arcDropY = bendMag.mul( bendMag ).div( max( safeHeightScale.mul( 2.0 ), float( 0.2 ) ) ).negate();

	// 2. Secondary branch sway phased by vertex world coordinates
	const branchSpatial = dot( vertexWorld, vec3( 1.13, 0.71, 1.37 ) );
	const branchPhase = time.mul( windSpeed.mul( 1.75 ) ).add( branchSpatial );
	const branchWeight = h.mul( float( 0.25 ).add( tipWeight.mul( 0.75 ) ) )
		.mul( float( 1.0 ).sub( stiff.mul( 0.35 ) ) );
	const branchOffset = safeWindDir.mul( sin( branchPhase ).mul( 0.24 ) )
		.add( windSideDir.mul( cos( branchPhase.mul( 0.83 ).add( 0.9 ) ).mul( 0.18 ) ) )
		.add( vec3( float( 0.0 ), sin( branchPhase.mul( 1.17 ) ).mul( 0.08 ), float( 0.0 ) ) )
		.mul( windStrength )
		.mul( gustMod )
		.mul( branchWeight );

	// 3. High-frequency leaf flutter concentrated at outer branch/blade tips
	const leafSpatial = dot( vertexWorld, vec3( 3.71, 2.93, 4.19 ) );
	const leafPhaseA = time.mul( flutterFrequency ).add( leafSpatial );
	const leafPhaseB = time.mul( flutterFrequency.mul( 1.37 ) ).sub( leafSpatial.mul( 0.81 ) ).add( 2.1 );
	const leafNormal = _safeNormalize3( normalLocal, vec3( 0.0, 1.0, 0.0 ) );

	const flutterVec = leafNormal.mul( sin( leafPhaseA ).mul( 0.65 ) )
		.add( windSideDir.mul( cos( leafPhaseB ).mul( 0.55 ) ) )
		.add( vec3( float( 0.0 ), sin( leafPhaseB.mul( 1.25 ) ).mul( 0.35 ), float( 0.0 ) ) );
	const leafOffset = flutterVec.mul( flutterAmplitude )
		.mul( edgeFlutter )
		.mul( float( 0.55 ).add( gustMod.mul( 0.45 ) ) );

	const positionNode = positionLocal
		.add( primaryOffsetXZ )
		.add( vec3( float( 0.0 ), arcDropY, float( 0.0 ) ) )
		.add( branchOffset )
		.add( leafOffset );

	return {
		positionNode,
		uniforms: {
			time,
			windSpeed,
			windStrength,
			bendStiffness,
			flutterAmplitude,
			flutterFrequency,
			heightScale,
			windDirection
		}
	};

}

/**
 * Attaches multi-scale deterministic foliage wind displacement onto any WebGPU `NodeMaterial`
 * and exposes `material.userData.foliageUniforms` and `material.userData.setTime( t )`.
 *
 * @param {NodeMaterial} material - Target WebGPU node material to augment.
 * @param {Object} [options={}] - Foliage wind configuration forwarded to {@link foliageWindNode}.
 * @return {NodeMaterial} The modified material instance (for chaining).
 */
export function applyFoliageWind( material, options = {} ) {

	if ( ! material || material.isNodeMaterial !== true ) {

		throw new TypeError( 'FoliageWindNode: applyFoliageWind requires a WebGPU NodeMaterial instance.' );

	}

	const wind = foliageWindNode( options );

	material.positionNode = wind.positionNode;
	material.userData.foliageUniforms = wind.uniforms;
	material.userData.setTime = ( t ) => {

		if ( wind.uniforms.time.isUniformNode ) wind.uniforms.time.value = t;

	};

	material.needsUpdate = true;

	return material;

}
