import { fract, interleavedGradientNoise, renderGroup, screenCoordinate, uniform, vec2 } from 'three/tsl';

const GOLDEN = 0.6180339887498949;

/**
 * Noise for pictures that are the mean of several samples.
 *
 * An effect that takes its noise from the place of the pixel alone has the same noise in each sample, so the mean of all
 * samples is as noisy as one of them. Here each sample has other noise.
 *
 * ```js
 * const start = sampleNoise(); // of a ray that goes in steps
 * const angle = interleavedGradientNoise( noiseCoordinate ).mul( PI2 ); // of a pattern of points
 * ```
 *
 * @module SampleNoise
 */

/**
 * The number of the sample that is drawn. `OfflineAccumulatorWebGPU` sets it. It is `0` in a picture with one sample.
 *
 * @tsl
 * @type {UniformNode<float>}
 */
export const sampleIndex = /*@__PURE__*/ uniform( 0 ).setGroup( renderGroup );

/**
 * The pixel coordinate for `interleavedGradientNoise()`, moved on for each sample.
 *
 * @tsl
 * @type {Node<vec2>}
 */
export const noiseCoordinate = /*@__PURE__*/ screenCoordinate.xy.add( vec2( 5.588238, 3.14159265 ).mul( sampleIndex ) );

/**
 * Noise from 0 to 1 for the start of a ray that goes in steps. The numbers that a pixel gets in its samples are spread
 * evenly.
 *
 * @tsl
 * @function
 * @param {Node<float>} [index=sampleIndex] - The number of the sample, a whole number.
 * @param {Node<float>} [noise] - The noise of the pixel in the first sample.
 * @return {Node<float>} The noise.
 */
export const sampleNoise = ( index = sampleIndex, noise = interleavedGradientNoise( screenCoordinate.xy ) ) => fract( noise.add( index.mul( GOLDEN ) ) );
