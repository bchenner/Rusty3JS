/**
 * Rusty3JS native 2D & 2.5D motion-graphics engine barrel (`rusty3js/2d`).
 *
 * Pure core Three.js (`three`) — runs identically in Node.js, WebGL, and WebGPU.
 * For WebGPU TSL analytical 2D SDF vector shapes (`SDFShape2D`), import from `rusty3js/2d/webgpu`.
 *
 * @module TwoD
 */

export {
	STAGE_PRESETS,
	ParallaxLayer2D,
	Camera2D,
	Stage2D
} from './Stage2D.js';

export {
	ARROW_STYLES,
	LINE_CAPS,
	parseSVGPathData,
	StrokePath2D,
	createArrow2D,
	createSVGIcon2D
} from './StrokePath2D.js';

export {
	RichText2D,
	FlexContainer2D,
	FlowDiagram2D
} from './LayoutAndText2D.js';

export {
	PUPPET_2D_ARCHETYPES,
	solveIK2D,
	Puppet2D
} from './Puppet2D.js';

export {
	MASK_SHAPE_PRESETS,
	evaluateCubicBezier2D,
	sampleClosedMaskContour,
	createPresetMaskKnots,
	BezierMask2D
} from './BezierMask2D.js';

export {
	SURFACE_2D_PROJECTIONS,
	createConformalSurfaceGeometry,
	Surface2DAnimation
} from './Surface2DAnimation.js';

export {
	FACE_2D_STYLES,
	FACE_2D_EXPRESSIONS,
	VISEME_2D_SHAPES,
	Animated2DFaceRig,
	attach2DFaceToCharacter
} from './Animated2DFaceRig.js';
