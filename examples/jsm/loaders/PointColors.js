import { Color, SRGBColorSpace } from 'three';

/**
 * Colors of point clouds, for the loaders.
 *
 * @module PointColors
 */

/**
 * Converts colors from 0 to 255 in sRGB to linear light, with a table for whole numbers.
 *
 * @return {function(number): number} The conversion of one component.
 */
function createByteToLinear() {

	const color = new Color();
	const convert = ( value ) => color.setRGB( value / 255, 0, 0, SRGBColorSpace ).r;
	const table = Float64Array.from( { length: 256 }, ( _, value ) => convert( value ) );

	return ( value ) => table[ value ] ?? convert( value );

}

export { createByteToLinear };
