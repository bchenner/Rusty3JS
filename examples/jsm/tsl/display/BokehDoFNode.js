import { Node } from 'three/webgpu';
import {
	Fn,
	Loop,
	abs,
	clamp,
	convertToTexture,
	cos,
	dot,
	float,
	int,
	interleavedGradientNoise,
	max,
	mix,
	nodeObject,
	screenUV,
	sin,
	smoothstep,
	sqrt,
	uniform,
	vec2,
	vec3,
	vec4
} from 'three/tsl';
import { noiseCoordinate } from '../utils/SampleNoise.js';

const _GOLDEN_ANGLE = 2.399963229728653;
const _TAU = 6.283185307179586;
const _LUMA_WEIGHTS = /*@__PURE__*/ vec3( 0.2126, 0.7152, 0.0722 );

/**
 * Wraps a scalar or existing `Node` in a live `UniformNode<float>`.
 *
 * @private
 * @param {any} value - Initial scalar or node.
 * @param {number} fallback - Default value.
 * @return {Node<float>} Uniform or passed node.
 */
function _toUniformFloat( value, fallback ) {

	if ( value && value.isNode ) return value;

	return uniform( value !== undefined ? value : fallback );

}

/**
 * Resolves sensor height in millimeters from a `CineCamera` or `PerspectiveCamera`.
 *
 * @private
 * @param {?Object} camera - Camera instance or descriptor.
 * @return {number} Physical sensor height in millimeters.
 */
function _readSensorHeight( camera ) {

	if ( ! camera ) return 24.0;
	if ( typeof camera.sensorHeight === 'number' && Number.isFinite( camera.sensorHeight ) ) return camera.sensorHeight;
	if ( typeof camera.getFilmHeight === 'function' ) {

		const h = camera.getFilmHeight();
		if ( typeof h === 'number' && Number.isFinite( h ) && h > 0 ) return h;

	}

	return 24.0;

}

/**
 * Fast WebGPU TSL Physical Circle-of-Confusion Vogel-Spiral Bokeh Depth-of-Field node.
 *
 * Linearizes WebGPU/WebGL standard or reversed perspective depth buffers into view-space
 * meters, computes physical thin-lens signed Circle of Confusion (`coc < 0` foreground,
 * `coc > 0` background) from camera `focalLength`, `fStop`, `sensorHeight`, and `focusDistance`,
 * and gathers golden-angle Vogel disk taps with depth-aware background/foreground bleed
 * protection (`smoothstep`) and bright-highlight bokeh boost.
 *
 * Designed for 1-sample interactive previews and fast offline cinema shots without
 * requiring 32x spatial multi-pass aperture accumulation.
 *
 * @augments Node
 * @three_import import { bokehDoF, BokehDoFNode } from 'three/addons/tsl/display/BokehDoFNode.js';
 */
class BokehDoFNode extends Node {

	static get type() {

		return 'BokehDoFNode';

	}

	/**
	 * Constructs a new physical Vogel-spiral bokeh depth-of-field node.
	 *
	 * @param {Node<vec4>} colorNode - Input color node (texture or arbitrary upstream TSL graph).
	 * @param {?Node} depthNode - Scene depth texture node (hardware perspective depth `[0, 1]`) or linear view-space depth node.
	 * @param {?Camera} [camera=null] - Optional `CineCamera` or `PerspectiveCamera` used to seed physical lens uniforms.
	 * @param {Object} [options={}] - Optical depth-of-field parameters.
	 * @param {(number|Node<float>)} [options.focusDistance] - Focus plane distance in meters (`camera?.focusDistance ?? 5.0`).
	 * @param {(number|Node<float>)} [options.focalLength] - Lens focal length in millimeters (`camera?.focalLength ?? 50.0`).
	 * @param {(number|Node<float>)} [options.fStop] - Lens aperture f-number (`camera?.fStop ?? 2.8`).
	 * @param {(number|Node<float>)} [options.sensorHeight] - Physical sensor height in millimeters (`camera?.sensorHeight ?? camera?.getFilmHeight?.() ?? 24.0`).
	 * @param {(number|Node<float>)} [options.cameraNear] - Camera near clipping plane in meters (`camera?.near ?? 0.1`).
	 * @param {(number|Node<float>)} [options.cameraFar] - Camera far clipping plane in meters (`camera?.far ?? 200.0`).
	 * @param {(number|Node<float>)} [options.maxBlurRadius=0.022] - Maximum Circle-of-Confusion gather radius in vertical UV units.
	 * @param {(number|Node<float>)} [options.bokehGain=1.35] - Bright-highlight bokeh specular weight pop multiplier.
	 * @param {(number|Node<float>)} [options.bokehThreshold=0.85] - Luminance threshold above which bright highlights receive bokeh boost.
	 * @param {(number|Node<float>)} [options.aspect] - Viewport aspect ratio (`camera?.aspect ?? 16 / 9`).
	 * @param {number} [options.samples=16] - Compile-time Vogel disk tap count clamped to `[8, 32]`.
	 * @param {boolean} [options.isLinearDepth=false] - Set `true` if `depthNode` already supplies positive linear view-space depth in meters.
	 * @param {?Node<vec2>} [options.uvNode=null] - Optional custom UV node (defaults to `screenUV`).
	 */
	constructor( colorNode, depthNode, camera = null, options = {} ) {

		super( 'vec4' );

		let resolvedCamera = camera;
		let resolvedOptions = options;

		if (
			camera !== null &&
			camera !== undefined &&
			! camera.isCamera &&
			camera.projectionMatrix === undefined &&
			camera.near === undefined &&
			camera.fov === undefined &&
			camera.focusDistance === undefined &&
			typeof camera.getFilmHeight !== 'function' &&
			( options === undefined || Object.keys( options ).length === 0 )
		) {

			resolvedCamera = null;
			resolvedOptions = camera;

		}

		const opts = resolvedOptions || {};

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isBokehDoFNode = true;

		/**
		 * Input color node.
		 *
		 * @type {Node<vec4>}
		 */
		this.colorNode = nodeObject( colorNode );

		/**
		 * Scene depth node (hardware perspective depth texture or linear depth scalar).
		 *
		 * @type {?Node}
		 */
		let resolvedDepth = depthNode !== undefined && depthNode !== null ? nodeObject( depthNode ) : null;

		if ( resolvedDepth && resolvedDepth.isPassNode === true && typeof resolvedDepth.getTextureNode === 'function' ) {

			resolvedDepth = resolvedDepth.getTextureNode( 'depth' );

		}

		this.depthNode = resolvedDepth;

		/**
		 * Optional associated camera reference.
		 *
		 * @type {?Camera}
		 */
		this.camera = resolvedCamera || null;

		const defaultFocus = resolvedCamera && typeof resolvedCamera.focusDistance === 'number' ? resolvedCamera.focusDistance : 5.0;
		const defaultFocal = resolvedCamera && typeof resolvedCamera.focalLength === 'number' ? resolvedCamera.focalLength : 50.0;
		const defaultFStop = resolvedCamera && typeof resolvedCamera.fStop === 'number' ? resolvedCamera.fStop : 2.8;
		const defaultSensorH = _readSensorHeight( resolvedCamera );
		const defaultNear = resolvedCamera && typeof resolvedCamera.near === 'number' ? resolvedCamera.near : 0.1;
		const defaultFar = resolvedCamera && typeof resolvedCamera.far === 'number' ? resolvedCamera.far : 200.0;
		const defaultAspect = resolvedCamera && typeof resolvedCamera.aspect === 'number' ? resolvedCamera.aspect : ( 16 / 9 );

		// Live physical lens & depth-of-field uniforms
		this.focusDistance = _toUniformFloat( opts.focusDistance, defaultFocus );
		this.focalLength = _toUniformFloat( opts.focalLength, defaultFocal );
		this.fStop = _toUniformFloat( opts.fStop, defaultFStop );
		this.sensorHeight = _toUniformFloat( opts.sensorHeight, defaultSensorH );
		this.cameraNear = _toUniformFloat( opts.cameraNear, defaultNear );
		this.cameraFar = _toUniformFloat( opts.cameraFar, defaultFar );
		this.maxBlurRadius = _toUniformFloat( opts.maxBlurRadius, 0.022 );
		this.bokehGain = _toUniformFloat( opts.bokehGain, 1.35 );
		this.bokehThreshold = _toUniformFloat( opts.bokehThreshold, 0.85 );
		this.aspect = _toUniformFloat( opts.aspect, defaultAspect );

		/**
		 * Compile-time Vogel-spiral tap count clamped to `[8, 32]`.
		 *
		 * @type {number}
		 * @default 16
		 */
		const rawSamples = opts.samples !== undefined ? Math.round( Number( opts.samples ) ) : 16;
		this.samples = Math.min( 32, Math.max( 8, Number.isFinite( rawSamples ) ? rawSamples : 16 ) );

		/**
		 * Whether `depthNode` supplies positive linear view-space depth in meters (`true`)
		 * rather than hardware perspective depth `[0, 1]` (`false`).
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.isLinearDepth = opts.isLinearDepth !== undefined ? Boolean( opts.isLinearDepth ) : false;

		/**
		 * Optional custom UV node (defaults to `screenUV`).
		 *
		 * @type {?Node<vec2>}
		 * @default null
		 */
		this.uvNode = opts.uvNode !== undefined && opts.uvNode !== null ? nodeObject( opts.uvNode ) : null;

	}

	/**
	 * Synchronizes live optical uniforms (`focusDistance`, `focalLength`, `fStop`,
	 * `sensorHeight`, `cameraNear`, `cameraFar`, `aspect`) from a `CineCamera` or
	 * `PerspectiveCamera` without recompiling the shader.
	 *
	 * @param {?Camera} [camera=this.camera] - Camera to sync uniforms from.
	 * @return {BokehDoFNode} A reference to this node.
	 */
	syncCamera( camera = this.camera ) {

		if ( ! camera ) return this;

		this.camera = camera;

		if ( this.focusDistance.isUniformNode && typeof camera.focusDistance === 'number' && Number.isFinite( camera.focusDistance ) ) {

			this.focusDistance.value = camera.focusDistance;

		}

		if ( this.focalLength.isUniformNode ) {

			if ( typeof camera.focalLength === 'number' && Number.isFinite( camera.focalLength ) ) {

				this.focalLength.value = camera.focalLength;

			} else if ( typeof camera.getFocalLength === 'function' ) {

				const fl = camera.getFocalLength();

				if ( typeof fl === 'number' && Number.isFinite( fl ) && fl > 0 ) {

					this.focalLength.value = fl;

				}

			}

		}

		if ( this.fStop.isUniformNode && typeof camera.fStop === 'number' && Number.isFinite( camera.fStop ) ) {

			this.fStop.value = camera.fStop;

		}

		if ( this.sensorHeight.isUniformNode ) {

			if ( typeof camera.sensorHeight === 'number' && Number.isFinite( camera.sensorHeight ) ) {

				this.sensorHeight.value = camera.sensorHeight;

			} else if ( typeof camera.getFilmHeight === 'function' ) {

				const fh = camera.getFilmHeight();

				if ( typeof fh === 'number' && Number.isFinite( fh ) && fh > 0 ) {

					this.sensorHeight.value = fh;

				}

			}

		}

		if ( this.cameraNear.isUniformNode && typeof camera.near === 'number' && Number.isFinite( camera.near ) ) {

			this.cameraNear.value = camera.near;

		}

		if ( this.cameraFar.isUniformNode && typeof camera.far === 'number' && Number.isFinite( camera.far ) ) {

			this.cameraFar.value = camera.far;

		}

		if ( this.aspect.isUniformNode && typeof camera.aspect === 'number' && Number.isFinite( camera.aspect ) && camera.aspect > 0 ) {

			this.aspect.value = camera.aspect;

		}

		return this;

	}

	/**
	 * Builds the TSL shader graph for physical CoC Vogel-spiral bokeh depth-of-field.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 * @return {Node<vec4>} Depth-of-field blurred output color node.
	 */
	setup( builder ) {

		const colorTex = convertToTexture( this.colorNode );
		const uvNode = this.uvNode !== null ? this.uvNode : screenUV;

		if ( this.depthNode === null ) {

			return colorTex.sample( uvNode );

		}

		const depthIsTexture = this.depthNode.isTextureNode === true || this.depthNode.isSampleNode === true;
		const depthType = ! depthIsTexture ? this.depthNode.getNodeType( builder ) : 'float';
		const isReversedDepth = Boolean( builder && builder.renderer && builder.renderer.reversedDepthBuffer === true );
		const isLinearDepth = this.isLinearDepth === true;
		const sampleCount = this.samples;

		const linearizeDepth = Fn( ( [ rawDepth ] ) => {

			if ( isLinearDepth ) {

				return max( rawDepth, float( 0.01 ) );

			}

			const safeNear = max( this.cameraNear, float( 1e-4 ) );
			const safeFar = max( this.cameraFar, safeNear.add( 0.01 ) );
			const d = clamp( rawDepth, float( 0.0 ), float( 1.0 ) );

			const denom = isReversedDepth
				? max( safeNear.add( safeFar.sub( safeNear ).mul( d ) ), float( 1e-5 ) )
				: max( safeFar.sub( safeFar.sub( safeNear ).mul( d ) ), float( 1e-5 ) );

			return clamp( safeNear.mul( safeFar ).div( denom ), safeNear, safeFar );

		}, { rawDepth: 'float', return: 'float' } );

		const computeSignedCoC = Fn( ( [ depthMeters ] ) => {

			const safeFocalMm = max( this.focalLength, float( 1.0 ) );
			const fMeters = safeFocalMm.mul( 0.001 );
			const safeFStop = max( this.fStop, float( 0.5 ) );
			const safeSensorH = max( this.sensorHeight, float( 1.0 ) );
			const safeFocus = max( this.focusDistance, fMeters.add( 0.01 ) );
			const maxRadius = max( this.maxBlurRadius, float( 0.0 ) );

			// Thin-lens CoC radius normalized to vertical UV units (sensorHeight mm = 1.0 UV)
			const cocScale = float( 0.5 ).mul( fMeters ).mul( safeFocalMm )
				.div( safeFStop.mul( safeSensorH ).mul( max( safeFocus.sub( fMeters ), float( 0.01 ) ) ) );

			const rawCoC = depthMeters.sub( safeFocus ).div( max( depthMeters, float( 0.01 ) ) ).mul( cocScale );

			return clamp( rawCoC, maxRadius.negate(), maxRadius );

		}, { depthMeters: 'float', return: 'float' } );

		const readScalarDepth = () => {

			if ( depthType === 'float' || depthType === 'int' || depthType === 'uint' ) {

				return float( this.depthNode );

			}

			return this.depthNode.r;

		};

		const bokehDoFFn = Fn( () => {

			const centerColor = colorTex.sample( uvNode );
			const centerRawDepth = depthIsTexture ? this.depthNode.sample( uvNode ).r : readScalarDepth();
			const centerDepth = linearizeDepth( centerRawDepth ).toConst();
			const centerCoC = computeSignedCoC( centerDepth ).toConst();
			const centerRadius = abs( centerCoC ).toConst();

			const safeAspect = max( this.aspect, float( 0.1 ) ).toConst();
			const maxRadius = max( this.maxBlurRadius, float( 1e-4 ) ).toConst();
			const blurStrength = smoothstep( float( 0.0005 ), maxRadius, centerRadius ).toConst();
			const highlightBoost = max( this.bokehGain.sub( 1.0 ), float( 0.0 ) ).mul( blurStrength ).toConst();

			// Per-pixel deterministic golden-spiral phase jitter breaks concentric ring banding
			const phaseJitter = interleavedGradientNoise( noiseCoordinate ).mul( _TAU ).toConst();

			// Seed accumulator with center sample so weightSum is strictly positive and sharp pixels stay crisp
			const centerWeight = float( 0.25 );
			const accumRGB = max( centerColor.rgb, vec3( 0.0 ) ).mul( centerWeight ).toVar();
			const weightSum = float( centerWeight ).toVar();

			const invSamples = float( 1.0 / sampleCount );

			Loop( { start: int( 0 ), end: int( sampleCount ), type: 'int', condition: '<' }, ( { i } ) => {

				const fi = float( i );
				const r = sqrt( fi.add( 0.5 ).mul( invSamples ) );
				const theta = fi.mul( _GOLDEN_ANGLE ).add( phaseJitter );

				const diskOffset = vec2( cos( theta ).div( safeAspect ), sin( theta ) ).mul( r ).mul( centerRadius );
				const tapUV = clamp( uvNode.add( diskOffset ), vec2( 0.0 ), vec2( 1.0 ) );

				const tapSample = colorTex.sample( tapUV );
				const tapRGB = max( tapSample.rgb, vec3( 0.0 ) );

				const tapRawDepth = depthIsTexture ? this.depthNode.sample( tapUV ).r : centerRawDepth;
				const tapDepth = linearizeDepth( tapRawDepth );
				const tapCoC = computeSignedCoC( tapDepth );
				const tapRadius = abs( tapCoC );

				// Depth-aware bleed weighting: prevent sharp foreground from leaking onto blurry background,
				// while permitting soft foreground bokeh and background taps to blend cleanly.
				const depthBand = max( centerDepth.mul( 0.02 ), float( 0.05 ) );
				const behindOrSame = smoothstep( centerDepth.sub( depthBand ), centerDepth.add( depthBand ), tapDepth );
				const fgBleed = smoothstep( float( 0.0 ), max( centerRadius, float( 1e-4 ) ), tapRadius );
				const depthWeight = mix( fgBleed, float( 1.0 ), behindOrSame );

				// Energy-stable bright-highlight specular bokeh pop weighting
				const tapLuma = dot( tapRGB, _LUMA_WEIGHTS );
				const highlightMask = smoothstep( this.bokehThreshold, this.bokehThreshold.add( 0.5 ), tapLuma );
				const bokehWeight = float( 1.0 ).add( highlightMask.mul( highlightBoost ) );

				const w = max( depthWeight, float( 0.001 ) ).mul( bokehWeight );
				accumRGB.addAssign( tapRGB.mul( w ) );
				weightSum.addAssign( w );

			} );

			const finalRGB = accumRGB.div( max( weightSum, float( 1e-4 ) ) );

			return vec4( finalRGB, centerColor.a );

		} );

		return bokehDoFFn();

	}

}

/**
 * TSL factory function for creating a {@link BokehDoFNode} physical Vogel-spiral bokeh
 * depth-of-field node.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} colorNode - Input color node (texture or upstream TSL graph).
 * @param {?Node} depthNode - Scene depth texture node or linear view-space depth node.
 * @param {?Camera} [camera=null] - Optional `CineCamera` or `PerspectiveCamera`.
 * @param {Object} [options={}] - Optional optical depth-of-field parameters.
 * @return {BokehDoFNode} Configured physical bokeh depth-of-field node.
 */
export const bokehDoF = ( colorNode, depthNode, camera = null, options = {} ) => nodeObject( new BokehDoFNode( colorNode, depthNode, camera, options ) );

export { BokehDoFNode };
export default BokehDoFNode;
