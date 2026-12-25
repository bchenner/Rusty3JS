import { BasicShadowMap, VSMShadowMap } from 'three/webgpu';
import { Fn, PCFShadowFilter, PointShadowFilter, screenCoordinate } from 'three/tsl';
import { noiseCoordinate } from '../utils/SampleNoise.js';

/**
 * The PCF filter of the renderer with other noise in each sample of a picture, for `shadow.filterNode`.
 *
 * @tsl
 * @function
 * @param {Object} inputs - The inputs of a shadow filter.
 * @return {Node<float>} The light, from 0 to 1.
 */
export const SampledShadowFilter = /*@__PURE__*/ Fn( ( { depthTexture, shadowCoord, shadow, depthLayer } ) => {

	return PCFShadowFilter( { depthTexture, shadowCoord, shadow, depthLayer } ).overrideNode( screenCoordinate, () => noiseCoordinate );

} );

/**
 * The same for the shadow of a `PointLight`.
 *
 * @tsl
 * @function
 * @param {Object} inputs - The inputs of a shadow filter.
 * @return {Node<float>} The light, from 0 to 1.
 */
export const SampledPointShadowFilter = /*@__PURE__*/ Fn( ( { depthTexture, bd3D, dp, distance, shadow } ) => {

	return PointShadowFilter( { depthTexture, bd3D, dp, distance, shadow } ).overrideNode( screenCoordinate, () => noiseCoordinate );

} );

/**
 * Gives the shadows of a scene other noise in each sample. A filter that a shadow has already stays.
 *
 * @param {Object3D} scene - The scene.
 * @param {Renderer} renderer - The renderer.
 */
export function useSampledShadows( scene, renderer ) {

	const { enabled, type } = renderer.shadowMap;

	if ( enabled === false || type === BasicShadowMap || type === VSMShadowMap ) return;

	scene.traverse( ( object ) => {

		if ( object.isLight === true && object.castShadow === true && object.shadow && ! object.shadow.filterNode ) {

			object.shadow.filterNode = object.isPointLight === true ? SampledPointShadowFilter : SampledShadowFilter;

		}

	} );

}
