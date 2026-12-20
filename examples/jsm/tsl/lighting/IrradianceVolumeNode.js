/**
 * WebGPU TSL 3D Bounce-Light Irradiance Volume Shader Nodes (DDGI / EEVEE Next style).
 *
 * Samples the three hardware-trilinearly interpolated L1 Spherical Harmonics `Data3DTexture`s
 * (`texR`, `texG`, `texB`) baked by {@link IrradianceProbeVolume} in just 3 texture fetches per
 * fragment, applying DDGI-style normal biasing, non-negative Ramamoorthi L1 irradiance evaluation,
 * and smooth volume-edge border feathering with zero `pow()` hazards.
 *
 * @module IrradianceVolumeNode
 */

import {
	MeshPhysicalNodeMaterial,
	Vector3
} from 'three/webgpu';
import {
	Fn,
	clamp,
	dot,
	float,
	materialColor,
	materialEmissive,
	materialMetalness,
	max,
	min,
	normalLocal,
	normalWorld,
	positionWorld,
	select,
	smoothstep,
	sqrt,
	texture3D,
	uniform,
	vec3,
	vec4
} from 'three/tsl';

const INV_PI = 1.0 / Math.PI;

/**
 * Wraps a scalar number in a live `UniformNode<float>` or returns an existing TSL `Node`.
 *
 * @private
 * @param {any} value - Scalar or TSL node.
 * @param {number} fallback - Default scalar when `value` is omitted.
 * @return {Node<float>} Float uniform or node.
 */
function _toFloatUniform( value, fallback ) {

	if ( value && value.isNode === true ) return value;

	return uniform( typeof value === 'number' ? value : fallback );

}

/**
 * NaN-safe 3D vector normalization with guaranteed unit fallback and zero `pow()` calls.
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
 * Resolves `normalWorld` in camera-aware full material builds and falls back cleanly to
 * `normalLocal` in camera-less standalone snippet compiles.
 *
 * @private
 * @return {Node<vec3>} World-space (or local fallback) surface normal.
 */
const _safeNormalWorld = /*@__PURE__*/ Fn( ( builder ) => {

	if ( builder && builder.camera && builder.context && typeof builder.context.setupNormal === 'function' ) {

		return normalWorld;

	}

	return normalLocal;

} );

/**
 * Validates that `volume` provides the required 3D SH textures, bounds, and resolution.
 *
 * @private
 * @param {any} volume - Candidate `IrradianceProbeVolume`.
 * @param {string} caller - Calling function name for diagnostics.
 */
function _validateVolume( volume, caller ) {

	if ( ! volume || typeof volume !== 'object' || ! volume.texR || ! volume.texG || ! volume.texB || ! volume.bounds || ! volume.resolution ) {

		throw new TypeError( `${ caller }(): Expected a valid IrradianceProbeVolume with texR, texG, texB, bounds, and resolution.` );

	}

}

/**
 * Promotes an omitted or classic Three.js material to a `MeshPhysicalNodeMaterial`,
 * preserving base PBR properties while leaving existing `NodeMaterial` instances in-place.
 *
 * @private
 * @param {any} material - Existing node material, classic material, or `null`.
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
		if ( material.normalScale && material.normalScale.isVector2 ) params.normalScale = material.normalScale.clone();
		if ( material.roughnessMap ) params.roughnessMap = material.roughnessMap;
		if ( material.metalnessMap ) params.metalnessMap = material.metalnessMap;
		if ( material.emissiveMap ) params.emissiveMap = material.emissiveMap;
		if ( material.aoMap ) params.aoMap = material.aoMap;
		if ( typeof material.aoMapIntensity === 'number' ) params.aoMapIntensity = material.aoMapIntensity;
		if ( material.alphaMap ) params.alphaMap = material.alphaMap;
		if ( typeof material.alphaTest === 'number' && material.alphaTest > 0 ) params.alphaTest = material.alphaTest;
		if ( material.vertexColors === true ) params.vertexColors = true;
		if ( material.side !== undefined ) params.side = material.side;
		if ( material.transparent !== undefined ) params.transparent = material.transparent;
		if ( typeof material.opacity === 'number' ) params.opacity = material.opacity;
		if ( material.depthWrite !== undefined ) params.depthWrite = material.depthWrite;
		if ( material.polygonOffset === true ) {

			params.polygonOffset = true;
			params.polygonOffsetFactor = material.polygonOffsetFactor;
			params.polygonOffsetUnits = material.polygonOffsetUnits;

		}

		if ( typeof material.clearcoat === 'number' ) params.clearcoat = material.clearcoat;
		if ( typeof material.clearcoatRoughness === 'number' ) params.clearcoatRoughness = material.clearcoatRoughness;

	}

	return new MeshPhysicalNodeMaterial( params );

}

/**
 * Samples a baked 3D {@link IrradianceProbeVolume} in WebGPU TSL using 3 hardware-trilinearly
 * filtered `Data3DTexture` fetches (`texR`, `texG`, `texB`).
 *
 * Applies DDGI-style `normalBias` offset (`worldPos + worldNormal * normalBias`), maps into
 * `[ 0.5 / res, 1 - 0.5 / res ]` 3D texel-center UVW coordinates, evaluates non-negative L1
 * Spherical Harmonics irradiance (`max( 0, dot( sh, vec4( 1, ny, nz, nx ) ) ) * intensity`),
 * and smoothly fades out outside the volume bounds via `smoothstep` with zero `pow()` calls.
 *
 * Also attaches `node.irradianceUniforms` containing live uniform handles (`min`, `max`,
 * `resolution`, `intensity`, `normalBias`, `borderFade`, `syncFromVolume()`).
 *
 * @tsl
 * @function
 * @param {?Node<vec3>} [worldPosNode=positionWorld] - Fragment world-space position node (or `volume` shorthand).
 * @param {?Node<vec3>} [worldNormalNode=normalWorld] - Fragment world-space normal node.
 * @param {IrradianceProbeVolume} volume - Baked 3D irradiance probe volume.
 * @param {Object} [options={}] - Sampling overrides.
 * @param {(number|Node<float>)} [options.intensity] - Bounce irradiance intensity multiplier (defaults to `volume.intensity`).
 * @param {(number|Node<float>)} [options.normalBias] - DDGI normal bias offset in world units (defaults to `volume.normalBias`).
 * @param {(number|Node<float>)} [options.borderFade] - Normalized volume-edge smoothstep feather width (defaults to `volume.borderFade`).
 * @return {Node<vec3>} Non-negative linear RGB indirect irradiance node.
 */
export function sampleIrradianceVolume( worldPosNode, worldNormalNode, volume, options = {} ) {

	let posArg = worldPosNode;
	let normalArg = worldNormalNode;
	let volArg = volume;
	let opts = options;

	// Ergonomic shorthand: sampleIrradianceVolume( volume, options )
	if ( posArg && posArg.isIrradianceProbeVolume === true && volArg === undefined ) {

		volArg = posArg;
		opts = ( normalArg && typeof normalArg === 'object' && ! normalArg.isNode ) ? normalArg : {};
		posArg = null;
		normalArg = null;

	}

	opts = opts || {};
	_validateVolume( volArg, 'sampleIrradianceVolume' );

	const samplePos = ( posArg && posArg.isNode === true ) ? vec3( posArg ) : positionWorld;
	const rawNormal = ( normalArg && normalArg.isNode === true && normalArg !== normalWorld ) ? vec3( normalArg ) : _safeNormalWorld();
	const wNormal = _safeNormalize3( rawNormal, vec3( 0.0, 1.0, 0.0 ) ).toConst();

	const res = volArg.resolution;
	const resVec = Array.isArray( res )
		? new Vector3( res[ 0 ], res[ 1 ], res[ 2 ] )
		: new Vector3( res.x, res.y, res.z );

	const uMin = uniform( volArg.bounds.min.clone() );
	const uMax = uniform( volArg.bounds.max.clone() );
	const uResolution = uniform( resVec );
	const uIntensity = _toFloatUniform( opts.intensity, typeof volArg.intensity === 'number' ? volArg.intensity : 1.0 );
	const uNormalBias = _toFloatUniform( opts.normalBias, typeof volArg.normalBias === 'number' ? volArg.normalBias : 0.15 );
	const uBorderFade = _toFloatUniform( opts.borderFade, typeof volArg.borderFade === 'number' ? volArg.borderFade : 0.1 );

	// 1. DDGI-style normal bias offset prevents light leaking through thin walls
	const biasedPos = samplePos.add( wNormal.mul( uNormalBias ) );

	// 2. Map biased world position into normalized [ 0.5 / res, 1 - 0.5 / res ] 3D UVW coordinates
	const boundsSpan = max( uMax.sub( uMin ), vec3( 1e-4 ) );
	const rawUVW = biasedPos.sub( uMin ).div( boundsSpan ).toConst();
	const safeRes = max( uResolution, vec3( 1.0 ) );
	const halfTexel = vec3( 0.5 ).div( safeRes ).toConst();
	const clampedUVW = clamp( rawUVW, halfTexel, halfTexel.oneMinus() ).toConst();

	// 3. Three hardware trilinear 3D texture fetches (one per RGB channel: [L0, L1y, L1z, L1x])
	const shR = texture3D( volArg.texR ).sample( clampedUVW ).level( 0 );
	const shG = texture3D( volArg.texG ).sample( clampedUVW ).level( 0 );
	const shB = texture3D( volArg.texB ).sample( clampedUVW ).level( 0 );

	// 4. Non-negative L1 Spherical Harmonics irradiance evaluation (zero pow() calls)
	const shBasis = vec4( float( 1.0 ), wNormal.y, wNormal.z, wNormal.x ).toConst();
	const irrR = max( dot( shR, shBasis ), float( 0.0 ) );
	const irrG = max( dot( shG, shBasis ), float( 0.0 ) );
	const irrB = max( dot( shB, shBasis ), float( 0.0 ) );
	const rawIrradiance = vec3( irrR, irrG, irrB );

	// 5. Smooth volume-edge border fade outside [0, 1]^3 via smoothstep (zero pow() calls)
	const edgeDist = min( rawUVW, rawUVW.oneMinus() );
	const minEdge = min( edgeDist.x, min( edgeDist.y, edgeDist.z ) );
	const fadeWidth = max( uBorderFade, float( 1e-4 ) );
	const borderWeight = smoothstep( fadeWidth.negate(), float( 0.0 ), minEdge );

	const irradiance = rawIrradiance.mul( max( uIntensity, float( 0.0 ) ) ).mul( borderWeight );

	irradiance.irradianceUniforms = {
		min: uMin,
		max: uMax,
		resolution: uResolution,
		intensity: uIntensity,
		normalBias: uNormalBias,
		borderFade: uBorderFade,
		syncFromVolume: () => {

			uMin.value.copy( volArg.bounds.min );
			uMax.value.copy( volArg.bounds.max );

			if ( Array.isArray( volArg.resolution ) ) {

				uResolution.value.set( volArg.resolution[ 0 ], volArg.resolution[ 1 ], volArg.resolution[ 2 ] );

			} else {

				uResolution.value.copy( volArg.resolution );

			}

			if ( uIntensity.isUniformNode === true ) uIntensity.value = volArg.intensity;
			if ( uNormalBias.isUniformNode === true ) uNormalBias.value = volArg.normalBias;
			if ( uBorderFade.isUniformNode === true ) uBorderFade.value = volArg.borderFade;

		}
	};

	return irradiance;

}

/**
 * Adds multi-bounce indirect diffuse irradiance (`albedo * ( 1 - metalness ) * ( 1 / PI ) * irradiance`)
 * from a baked {@link IrradianceProbeVolume} into any `MeshStandardNodeMaterial` or
 * `MeshPhysicalNodeMaterial` via `emissiveNode`, preserving any existing `emissiveNode`,
 * `colorNode`, and `metalnessNode`.
 *
 * Classic non-node materials (or `null`) are promoted cleanly to `MeshPhysicalNodeMaterial`.
 *
 * @param {?(NodeMaterial|Material)} material - Target WebGPU node material (or classic material to promote).
 * @param {IrradianceProbeVolume} volume - Baked 3D irradiance probe volume.
 * @param {Object} [options={}] - Injection options.
 * @param {Node<vec3>} [options.worldPosNode] - Optional custom world position node (defaults to `positionWorld`).
 * @param {Node<vec3>} [options.worldNormalNode] - Optional custom world normal node (defaults to `normalWorld`).
 * @param {(number|Node<float>)} [options.intensity] - Optional bounce intensity override.
 * @param {(number|Node<float>)} [options.normalBias] - Optional DDGI normal bias override.
 * @param {(number|Node<float>)} [options.borderFade] - Optional volume-edge smoothstep feather width override.
 * @return {NodeMaterial} The updated (or promoted) WebGPU node material.
 */
export function applyIrradianceVolume( material, volume, options = {} ) {

	_validateVolume( volume, 'applyIrradianceVolume' );

	const opts = options || {};
	const target = _ensureNodeMaterial( material );

	const irradiance = sampleIrradianceVolume(
		opts.worldPosNode || null,
		opts.worldNormalNode || null,
		volume,
		opts
	);

	// Preserve existing colorNode & metalnessNode when computing diffuse bounce reflectance
	const baseAlbedo = target.colorNode ? vec3( target.colorNode ) : materialColor.rgb;
	const baseMetalness = ( 'metalnessNode' in target && target.metalnessNode )
		? clamp( float( target.metalnessNode ), float( 0.0 ), float( 1.0 ) )
		: ( 'metalness' in target ? clamp( materialMetalness, float( 0.0 ), float( 1.0 ) ) : float( 0.0 ) );

	const indirectDiffuse = baseAlbedo
		.mul( baseMetalness.oneMinus() )
		.mul( float( INV_PI ) )
		.mul( irradiance );

	// Preserve existing emissiveNode or classic materialEmissive (guarded for unlit materials lacking .emissive)
	const baseEmissive = target.emissiveNode
		? vec3( target.emissiveNode )
		: ( target.emissive && target.emissive.isColor ? materialEmissive : vec3( 0.0 ) );
	target.emissiveNode = max( baseEmissive.add( indirectDiffuse ), vec3( 0.0 ) );

	target.userData.irradianceVolume = volume;
	target.userData.irradianceNode = irradiance;
	target.userData.irradianceVolumeUniforms = irradiance.irradianceUniforms;
	target.needsUpdate = true;

	return target;

}

/**
 * Convenience helper that applies a baked {@link IrradianceProbeVolume} to every eligible
 * mesh material inside a Three.js `Scene`, deduplicating shared materials and skipping
 * probe debug helpers.
 *
 * @param {Object3D} scene - Three.js `Scene` or group.
 * @param {IrradianceProbeVolume} volume - Baked 3D irradiance probe volume.
 * @param {Object} [options={}] - Options forwarded to {@link applyIrradianceVolume}.
 * @return {{appliedMaterials:number,promotedMaterials:number,uniformsList:Array<Object>}} Application summary.
 */
export function applyIrradianceVolumeToScene( scene, volume, options = {} ) {

	_validateVolume( volume, 'applyIrradianceVolumeToScene' );

	const materialMap = new Map();
	const uniformsList = [];
	let appliedMaterials = 0;
	let promotedMaterials = 0;

	const convertOne = ( mat ) => {

		if ( ! mat ) return mat;
		if ( mat.isMeshBasicMaterial === true || mat.isMeshBasicNodeMaterial === true || mat.isSpriteMaterial === true || mat.isSpriteNodeMaterial === true || mat.isPointsMaterial === true || mat.isPointsNodeMaterial === true || mat.isLineBasicMaterial === true ) {

			return mat;

		}

		if ( materialMap.has( mat ) ) return materialMap.get( mat );

		const wasNode = mat.isNodeMaterial === true;
		const updated = applyIrradianceVolume( mat, volume, options );
		materialMap.set( mat, updated );
		appliedMaterials ++;
		if ( ! wasNode ) promotedMaterials ++;
		if ( updated.userData && updated.userData.irradianceVolumeUniforms ) {

			uniformsList.push( updated.userData.irradianceVolumeUniforms );

		}

		return updated;

	};

	if ( scene && typeof scene.traverse === 'function' ) {

		scene.traverse( ( obj ) => {

			if ( obj.isMesh !== true || ! obj.material ) return;
			if ( obj.userData && obj.userData.isIrradianceProbeDebugHelper === true ) return;

			if ( Array.isArray( obj.material ) ) {

				obj.material = obj.material.map( convertOne );

			} else {

				obj.material = convertOne( obj.material );

			}

		} );

	}

	return { appliedMaterials, promotedMaterials, uniformsList };

}
