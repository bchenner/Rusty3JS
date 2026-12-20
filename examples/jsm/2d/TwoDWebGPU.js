/**
 * Rusty3JS WebGPU + TSL 2D & 2.5D motion-graphics engine barrel (`rusty3js/2d/webgpu`).
 *
 * Re-exports all core 2D primitives from `rusty3js/2d` and adds resolution-independent
 * WebGPU TSL analytical 2D SDF vector shapes (`SDFShape2D`, `createSDFShapeMaterial`).
 *
 * @module TwoDWebGPU
 */

export * from './TwoD.js';

export {
	SDF_SHAPE_TYPES,
	SDF_GRADIENT_MODES,
	createSDFShapeMaterial,
	SDFShape2D
} from './SDFShape2D.js';
