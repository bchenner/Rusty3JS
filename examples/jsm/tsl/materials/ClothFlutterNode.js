import { Vector3 } from 'three';
import {
	Fn,
	clamp,
	cos,
	dot,
	float,
	materialColor,
	materialRoughness,
	max,
	normalLocal,
	positionGeometry,
	positionLocal,
	select,
	sin,
	smoothstep,
	sqrt,
	uniform,
	uv,
	vec3
} from 'three/tsl';

/**
 * Frozen enumeration of supported UV pin-constraint modes for {@link clothFlutterNode}.
 *
 * - `LEFT`: Pinned along the left edge (`u = 0`), free hem at right (`u = 1`) — flags, pennants.
 * - `RIGHT`: Pinned along the right edge (`u = 1`), free hem at left (`u = 0`).
 * - `TOP`: Pinned along the top edge (`v = 1`), free hem at bottom (`v = 0`) — curtains, banners, capes.
 * - `BOTTOM`: Pinned along the bottom edge (`v = 0`), free hem at top (`v = 1`) — upright pennants.
 * - `TOP_CORNERS`: Pinned at top-left `(0, 1)` and top-right `(1, 1)` corners — sails, stage festoons.
 *
 * @constant
 * @type {Readonly<{LEFT: string, RIGHT: string, TOP: string, BOTTOM: string, TOP_CORNERS: string}>}
 */
export const CLOTH_PIN_MODES = /*@__PURE__*/ Object.freeze( {
	LEFT: 'LEFT',
	RIGHT: 'RIGHT',
	TOP: 'TOP',
	BOTTOM: 'BOTTOM',
	TOP_CORNERS: 'TOP_CORNERS'
} );

/**
 * Wraps a scalar in a live `UniformNode<float>` or returns an existing TSL `Node`.
 *
 * @private
 * @param {any} value - Scalar number or TSL node.
 * @param {number} fallback - Default scalar fallback.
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
 * Resolves and validates a cloth pin mode string against {@link CLOTH_PIN_MODES}.
 *
 * @private
 * @param {string} [pinMode='LEFT'] - Requested pin mode.
 * @return {string} Canonical uppercase pin mode key.
 */
function _resolvePinMode( pinMode = CLOTH_PIN_MODES.LEFT ) {

	if ( typeof pinMode !== 'string' || pinMode.trim().length === 0 ) {

		throw new Error( 'ClothFlutterNode: pinMode must be a non-empty string.' );

	}

	const key = pinMode.trim().toUpperCase();

	if ( ! CLOTH_PIN_MODES[ key ] ) {

		const available = Object.keys( CLOTH_PIN_MODES ).join( ', ' );
		throw new Error( `ClothFlutterNode: Unknown pinMode "${ pinMode }". Available pin modes: ${ available }.` );

	}

	return key;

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
 * Computes a smooth UV pin weight in `[0, 1]` (`0` at pinned edges/corners, `1` at free hem)
 * using smoothstep and explicit polynomial multiplication (zero `pow()` calls).
 *
 * @private
 * @param {Node<vec2>} clothUV - Mesh UV coordinate node.
 * @param {string} pinMode - Canonical pin mode key from {@link CLOTH_PIN_MODES}.
 * @return {Node<float>} Smooth pin weight in `[0, 1]`.
 */
function _computePinWeight( clothUV, pinMode ) {

	const u = clamp( clothUV.x, float( 0.0 ), float( 1.0 ) );
	const v = clamp( clothUV.y, float( 0.0 ), float( 1.0 ) );

	if ( pinMode === CLOTH_PIN_MODES.RIGHT ) {

		const d = float( 1.0 ).sub( u );
		return smoothstep( float( 0.0 ), float( 1.0 ), d ).mul( d );

	}

	if ( pinMode === CLOTH_PIN_MODES.TOP ) {

		const d = float( 1.0 ).sub( v );
		return smoothstep( float( 0.0 ), float( 1.0 ), d ).mul( d );

	}

	if ( pinMode === CLOTH_PIN_MODES.BOTTOM ) {

		return smoothstep( float( 0.0 ), float( 1.0 ), v ).mul( v );

	}

	if ( pinMode === CLOTH_PIN_MODES.TOP_CORNERS ) {

		const dv = float( 1.0 ).sub( v );
		const duRight = float( 1.0 ).sub( u );
		const distLeftSq = u.mul( u ).add( dv.mul( dv ) );
		const distRightSq = duRight.mul( duRight ).add( dv.mul( dv ) );

		// Guard sqrt inputs >= 1e-8 to guarantee zero NaN derivatives near corners
		const distLeft = sqrt( max( distLeftSq, float( 1e-8 ) ) );
		const distRight = sqrt( max( distRightSq, float( 1e-8 ) ) );

		const cornerMask = smoothstep( float( 0.02 ), float( 0.52 ), distLeft )
			.mul( smoothstep( float( 0.02 ), float( 0.52 ), distRight ) );
		const drapeFreedom = float( 0.35 ).add( dv.mul( 0.65 ) );

		return clamp( cornerMask.mul( drapeFreedom ), float( 0.0 ), float( 1.0 ) );

	}

	// Default: CLOTH_PIN_MODES.LEFT
	return smoothstep( float( 0.0 ), float( 1.0 ), u ).mul( u );

}

/**
 * Pure-time deterministic GPU vertex wind-flutter TSL node for flags, banners, curtains,
 * sails, and capes. Guaranteed 100% deterministic under sub-frame motion blur accumulation
 * and free of unguarded `pow(0, y)` NaN hazards.
 *
 * @tsl
 * @function
 * @param {Object} [options={}] - Cloth flutter configuration.
 * @param {string} [options.pinMode='LEFT'] - Pin constraint mode from {@link CLOTH_PIN_MODES}.
 * @param {(number|Node<float>)} [options.time=0.0] - Simulation time in seconds.
 * @param {(number|Node<float>)} [options.windSpeed=3.2] - Travelling wave phase speed.
 * @param {(number|Node<float>)} [options.windStrength=0.18] - Peak billow displacement amplitude.
 * @param {(number|Node<float>)} [options.waveFrequency=6.0] - Primary spatial wave frequency along wind direction.
 * @param {(number|Node<float>)} [options.gustStrength=0.35] - Low-frequency wind gust modulation strength.
 * @param {(Vector3|Array<number>|Object|Node<vec3>)} [options.windDirection=[1,0,0.25]] - Wind travel direction in local cloth space.
 * @return {{positionNode: Node<vec3>, wrinkleFactorNode: Node<float>, uniforms: {time: Node<float>, windSpeed: Node<float>, windStrength: Node<float>, waveFrequency: Node<float>, gustStrength: Node<float>, windDirection: Node<vec3>}}} Cloth flutter output nodes and live uniforms.
 */
export function clothFlutterNode( options = {} ) {

	const opts = options || {};
	const pinMode = _resolvePinMode( opts.pinMode );

	const time = _toFloatUniform( opts.time, 0.0 );
	const windSpeed = _toFloatUniform( opts.windSpeed, 3.2 );
	const windStrength = _toFloatUniform( opts.windStrength, 0.18 );
	const waveFrequency = _toFloatUniform( opts.waveFrequency, 6.0 );
	const gustStrength = _toFloatUniform( opts.gustStrength, 0.35 );
	const windDirection = _toVec3Uniform( opts.windDirection, [ 1.0, 0.0, 0.25 ] );

	const clothUV = uv();
	const pinWeight = _computePinWeight( clothUV, pinMode );
	const safeDir = _safeNormalize3( windDirection, vec3( 1.0, 0.0, 0.0 ) );
	const safeNormal = _safeNormalize3( normalLocal, vec3( 0.0, 0.0, 1.0 ) );

	// Vertex-stage displacement evaluated on pre-displaced positionLocal
	const travelV = dot( positionLocal, safeDir );
	const crossCoord = clothUV.y.mul( 1.35 ).sub( clothUV.x.mul( 0.45 ) );

	const gustWaveV = sin( time.mul( 0.73 ).add( travelV.mul( 0.35 ) ) ).mul( 0.6 )
		.add( sin( time.mul( 1.61 ).add( 1.7 ) ).mul( 0.4 ) );
	const gustEnvelopeV = max( float( 1.0 ).add( gustWaveV.mul( gustStrength ) ), float( 0.0 ) );

	// Multi-harmonic travelling cloth waves
	const phase1V = travelV.mul( waveFrequency ).sub( time.mul( windSpeed ) );
	const phase2V = travelV.mul( waveFrequency.mul( 1.87 ) )
		.add( crossCoord.mul( waveFrequency.mul( 0.62 ) ) )
		.sub( time.mul( windSpeed.mul( 1.43 ) ) )
		.add( 1.1 );
	const phase3V = travelV.mul( waveFrequency.mul( 3.65 ) )
		.sub( crossCoord.mul( waveFrequency.mul( 1.15 ) ) )
		.sub( time.mul( windSpeed.mul( 2.35 ) ) )
		.add( 2.4 );

	const wave1V = sin( phase1V );
	const wave2V = sin( phase2V ).mul( 0.42 );
	const wave3V = sin( phase3V ).mul( 0.18 ).mul( pinWeight );

	const combinedWave = wave1V.add( wave2V ).add( wave3V );
	const billowOffset = safeNormal.mul( combinedWave.mul( windStrength ).mul( gustEnvelopeV ).mul( pinWeight ) );

	// Aerodynamic downwind pull + subtle cross-wave billowing lift
	const dragPull = safeDir.mul(
		windStrength.mul( 0.22 ).mul( gustEnvelopeV ).mul( pinWeight )
			.mul( float( 0.5 ).add( wave1V.mul( 0.25 ) ) )
	);
	const crossLiftY = cos( phase1V.mul( 0.5 ).add( phase2V.mul( 0.5 ) ) )
		.mul( windStrength.mul( 0.12 ) )
		.mul( gustEnvelopeV )
		.mul( pinWeight );

	const positionNode = positionLocal
		.add( billowOffset )
		.add( dragPull )
		.add( vec3( float( 0.0 ), crossLiftY, float( 0.0 ) ) );

	// Per-fragment analytical wrinkle/fold derivative factor in [0, 1] (0.5 = neutral flat cloth)
	const travelF = dot( positionGeometry, safeDir );
	const gustWaveF = sin( time.mul( 0.73 ).add( travelF.mul( 0.35 ) ) ).mul( 0.6 )
		.add( sin( time.mul( 1.61 ).add( 1.7 ) ).mul( 0.4 ) );
	const gustEnvelopeF = max( float( 1.0 ).add( gustWaveF.mul( gustStrength ) ), float( 0.0 ) );

	const phase1F = travelF.mul( waveFrequency ).sub( time.mul( windSpeed ) );
	const phase2F = travelF.mul( waveFrequency.mul( 1.87 ) )
		.add( crossCoord.mul( waveFrequency.mul( 0.62 ) ) )
		.sub( time.mul( windSpeed.mul( 1.43 ) ) )
		.add( 1.1 );
	const phase3F = travelF.mul( waveFrequency.mul( 3.65 ) )
		.sub( crossCoord.mul( waveFrequency.mul( 1.15 ) ) )
		.sub( time.mul( windSpeed.mul( 2.35 ) ) )
		.add( 2.4 );

	const rawSlope = cos( phase1F )
		.add( cos( phase2F ).mul( 0.78 ) )
		.add( cos( phase3F ).mul( 0.65 ).mul( pinWeight ) );
	const wrinkleSignal = rawSlope.mul( pinWeight ).mul( gustEnvelopeF ).mul( 0.28 );
	const wrinkleFactorNode = clamp( float( 0.5 ).add( wrinkleSignal ), float( 0.0 ), float( 1.0 ) );

	return {
		positionNode,
		wrinkleFactorNode,
		uniforms: {
			time,
			windSpeed,
			windStrength,
			waveFrequency,
			gustStrength,
			windDirection
		}
	};

}

/**
 * Attaches deterministic GPU cloth wind-flutter vertex displacement and optional wrinkle
 * shading modulation onto any WebGPU `NodeMaterial` (`MeshStandardNodeMaterial`,
 * `MeshPhysicalNodeMaterial`, `MeshBasicNodeMaterial`, etc.).
 *
 * Exposes `material.userData.clothUniforms` and `material.userData.setTime( t )`.
 *
 * @param {NodeMaterial} material - Target WebGPU node material to augment.
 * @param {Object} [options={}] - Cloth flutter and shading modulation options.
 * @param {string} [options.pinMode='LEFT'] - Pin constraint mode from {@link CLOTH_PIN_MODES}.
 * @param {boolean} [options.modulateShading=true] - When `true`, subtly modulates albedo and roughness with `wrinkleFactorNode`.
 * @param {number} [options.wrinkleAlbedoStrength=0.14] - Peak crease shading modulation on albedo color.
 * @param {number} [options.wrinkleRoughnessStrength=0.10] - Peak crease modulation on material roughness (when supported).
 * @return {NodeMaterial} The modified material instance (for chaining).
 */
export function applyClothFlutter( material, options = {} ) {

	if ( ! material || material.isNodeMaterial !== true ) {

		throw new TypeError( 'ClothFlutterNode: applyClothFlutter requires a WebGPU NodeMaterial instance.' );

	}

	const opts = options || {};
	const pinMode = _resolvePinMode( opts.pinMode );
	const flutter = clothFlutterNode( opts );

	material.positionNode = flutter.positionNode;

	if ( opts.modulateShading !== false ) {

		const albedoStrength = opts.wrinkleAlbedoStrength !== undefined ? opts.wrinkleAlbedoStrength : 0.14;
		const roughnessStrength = opts.wrinkleRoughnessStrength !== undefined ? opts.wrinkleRoughnessStrength : 0.10;

		if ( albedoStrength > 0 ) {

			const creaseMod = float( 1.0 ).add( flutter.wrinkleFactorNode.sub( 0.5 ).mul( albedoStrength * 2.0 ) );
			const baseColor = material.colorNode ? vec3( material.colorNode ) : materialColor.rgb;
			material.colorNode = max( baseColor.mul( creaseMod ), vec3( 0.0 ) );

		}

		if ( roughnessStrength > 0 && 'roughnessNode' in material ) {

			const baseRough = material.roughnessNode ? float( material.roughnessNode ) : materialRoughness;
			material.roughnessNode = clamp(
				baseRough.add( float( 0.5 ).sub( flutter.wrinkleFactorNode ).mul( roughnessStrength * 2.0 ) ),
				float( 0.04 ),
				float( 0.99 )
			);

		}

	}

	material.userData.clothPinMode = pinMode;
	material.userData.clothUniforms = flutter.uniforms;
	material.userData.clothWrinkleNode = flutter.wrinkleFactorNode;
	material.userData.setTime = ( t ) => {

		if ( flutter.uniforms.time.isUniformNode ) flutter.uniforms.time.value = t;

	};

	material.needsUpdate = true;

	return material;

}
