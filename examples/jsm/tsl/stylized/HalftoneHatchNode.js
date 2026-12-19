import { Color } from 'three/webgpu';
import {
	Fn,
	abs,
	clamp,
	convertToTexture,
	cos,
	depthToViewZ,
	float,
	fract,
	fwidth,
	length,
	luminance,
	max,
	mix,
	nodeObject,
	reference,
	screenSize,
	screenUV,
	sin,
	smoothstep,
	sqrt,
	uv,
	vec2,
	vec3,
	vec4
} from 'three/tsl';

const _TWO_THIRDS_PI = ( 2.0 * Math.PI ) / 3.0;

/**
 * Converts a color, vector, hex number, or array into a `vec3` TSL node.
 *
 * @private
 * @param {any} value - Input color/vector/hex/array or existing node.
 * @param {number} r - Fallback R.
 * @param {number} g - Fallback G.
 * @param {number} b - Fallback B.
 * @return {Node<vec3>} Resolved `vec3` node.
 */
function _toColorNode( value, r, g, b ) {

	if ( value === undefined || value === null ) return vec3( r, g, b );
	if ( value.isNode ) return vec3( value );
	if ( value.isColor ) return vec3( value.r, value.g, value.b );
	if ( value.isVector3 ) return vec3( value.x, value.y, value.z );

	if ( typeof value === 'number' ) {

		const c = new Color( value );
		return vec3( c.r, c.g, c.b );

	}

	if ( Array.isArray( value ) ) {

		return vec3(
			value[ 0 ] !== undefined ? value[ 0 ] : r,
			value[ 1 ] !== undefined ? value[ 1 ] : g,
			value[ 2 ] !== undefined ? value[ 2 ] : b
		);

	}

	return vec3(
		value.x !== undefined ? value.x : r,
		value.y !== undefined ? value.y : g,
		value.z !== undefined ? value.z : b
	);

}

/**
 * Converts a scalar or `Node` into a `Node<float>`.
 *
 * @private
 * @param {any} value - Number or node.
 * @param {number} fallback - Default value.
 * @return {Node<float>} Resolved float node.
 */
function _toFloatNode( value, fallback ) {

	if ( value !== undefined && value !== null ) {

		return float( nodeObject( value ) );

	}

	return float( fallback );

}

/**
 * Resolves aspect-corrected screen coordinates or mesh UV coordinates for pattern synthesis.
 *
 * @private
 * @param {Object} opts - Pattern options.
 * @return {Node<vec2>} Aspect-preserving 2D coordinate node.
 */
function _resolvePatternCoord( opts ) {

	if ( opts.uvNode !== undefined && opts.uvNode !== null ) {

		return vec2( nodeObject( opts.uvNode ) );

	}

	if ( opts.space === 'uv' ) {

		return uv();

	}

	const aspect = screenSize.x.div( max( screenSize.y, float( 1.0 ) ) );

	return vec2( screenUV.x.mul( aspect ), screenUV.y );

}

/**
 * Applies *Spider-Verse*-style rotated Ben-Day halftone dots in shadow regions with
 * derivative (`fwidth`) anti-aliased dot edges for clean realtime and offline SSAA rendering.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} colorNode - Input color node (`vec4` or `vec3`).
 * @param {?Node<float>} [lumaNode=null] - Optional luminance driver node; defaults to Rec.709 luminance of `colorNode`.
 * @param {Object} [options={}] - Halftone dot configuration.
 * @param {(number|Node<float>)} [options.dotScale=120.0] - Halftone lattice frequency per screen height (or UV unit).
 * @param {(number|Node<float>)} [options.dotAngle=Math.PI/4] - Lattice rotation angle in radians.
 * @param {(number|Node<float>)} [options.shadowThreshold=0.55] - Luminance threshold below which halftone dots appear.
 * @param {(Color|Vector3|Array<number>|number|Node<vec3>)} [options.dotColor=[0.06, 0.05, 0.12]] - Halftone ink color.
 * @param {(number|Node<float>)} [options.dotIntensity=0.85] - Blend intensity of halftone dots in `[0, 1]`.
 * @param {(number|Node<float>)} [options.maxDotRadius=0.48] - Maximum dot radius in cell units `[0, 0.5]`.
 * @param {(number|Node<float>)} [options.softness=0.0] - Extra dot edge softness added to derivative anti-aliasing.
 * @param {('screen'|'uv')} [options.space='screen'] - Coordinate domain for the halftone screen.
 * @param {?Node<vec2>} [options.uvNode=null] - Optional explicit UV node overriding `space`.
 * @return {Node<vec4>} Color node composited with Ben-Day shadow halftone dots.
 */
export const halftoneShadow = ( colorNode, lumaNode = null, options = {} ) => {

	const opts = options || {};
	const inputColor = vec4( nodeObject( colorNode ) );
	const lumaInput = lumaNode !== undefined && lumaNode !== null ? float( nodeObject( lumaNode ) ) : null;

	const dotScale = _toFloatNode( opts.dotScale, 120.0 );
	const dotAngle = _toFloatNode( opts.dotAngle, Math.PI * 0.25 );
	const shadowThreshold = _toFloatNode( opts.shadowThreshold, 0.55 );
	const dotColor = _toColorNode( opts.dotColor, 0.06, 0.05, 0.12 );
	const dotIntensity = _toFloatNode( opts.dotIntensity, 0.85 );
	const maxDotRadius = _toFloatNode( opts.maxDotRadius, 0.48 );
	const softness = _toFloatNode( opts.softness, 0.0 );
	const baseCoord = _resolvePatternCoord( opts );

	const halftoneFn = Fn( () => {

		const col = inputColor;
		const luma = lumaInput !== null ? lumaInput : luminance( col.rgb );

		// Rotate pattern coordinates by dotAngle
		const c = cos( dotAngle );
		const s = sin( dotAngle );
		const rotated = vec2(
			c.mul( baseCoord.x ).sub( s.mul( baseCoord.y ) ),
			s.mul( baseCoord.x ).add( c.mul( baseCoord.y ) )
		).mul( dotScale );

		// Local cell distance from dot center
		const cell = fract( rotated ).sub( 0.5 );
		const dist = length( cell );

		// Area-proportional Ben-Day radius driven by shadow darkness
		const darkness = clamp(
			shadowThreshold.sub( luma ).div( max( shadowThreshold, float( 1e-4 ) ) ),
			0.0,
			1.0
		);
		const radius = sqrt( darkness ).mul( maxDotRadius );

		// Smooth fwidth anti-aliased edge for crisp offline SSAA convergence
		const aa = max( fwidth( dist ), float( 0.002 ) ).add( softness );
		const dotCoverage = float( 1.0 ).sub( smoothstep( radius.sub( aa ), radius.add( aa ), dist ) );
		const activeMask = smoothstep( float( 0.0 ), float( 0.02 ), darkness );
		const dotMask = dotCoverage.mul( activeMask ).mul( clamp( dotIntensity, 0.0, 1.0 ) );

		return vec4( mix( col.rgb, dotColor, dotMask ), col.a );

	} );

	return halftoneFn();

};

/**
 * Applies 3-tier luminance-driven procedural comic cross-hatching in shadows:
 * - Tier 1 (mid-shadows): 45° primary parallel hatch lines
 * - Tier 2 (deep shadows): -45° secondary cross-hatch lines
 * - Tier 3 (core shadows): denser horizontal hatch strokes
 *
 * @tsl
 * @function
 * @param {Node<vec4>} colorNode - Input color node (`vec4` or `vec3`).
 * @param {?Node<float>} [lumaNode=null] - Optional luminance driver node; defaults to Rec.709 luminance of `colorNode`.
 * @param {Object} [options={}] - Cross-hatching configuration.
 * @param {(number|Node<float>)} [options.lineScale=140.0] - Primary hatch line frequency.
 * @param {(number|Node<float>)} [options.lineWidth=0.14] - Normalized ink line thickness in `(0, 0.5)`.
 * @param {(Color|Vector3|Array<number>|number|Node<vec3>)} [options.inkColor=[0.05, 0.04, 0.09]] - Hatch ink color.
 * @param {(number|Node<float>)} [options.intensity=0.85] - Overall ink opacity in `[0, 1]`.
 * @param {Array<number>} [options.thresholds=[0.62, 0.38, 0.18]] - Luminance cutoffs for tiers 1, 2, and 3.
 * @param {(number|Node<float>)} [options.softness=0.0] - Extra edge softness added to derivative anti-aliasing.
 * @param {('screen'|'uv')} [options.space='screen'] - Coordinate domain for hatch lines.
 * @param {?Node<vec2>} [options.uvNode=null] - Optional explicit UV node overriding `space`.
 * @return {Node<vec4>} Color node composited with 3-tier procedural cross-hatching.
 */
export const crossHatchShadow = ( colorNode, lumaNode = null, options = {} ) => {

	const opts = options || {};
	const inputColor = vec4( nodeObject( colorNode ) );
	const lumaInput = lumaNode !== undefined && lumaNode !== null ? float( nodeObject( lumaNode ) ) : null;

	const lineScale = _toFloatNode( opts.lineScale, 140.0 );
	const lineWidth = _toFloatNode( opts.lineWidth, 0.14 );
	const inkColor = _toColorNode( opts.inkColor, 0.05, 0.04, 0.09 );
	const intensity = _toFloatNode( opts.intensity, 0.85 );
	const softness = _toFloatNode( opts.softness, 0.0 );
	const thresholds = Array.isArray( opts.thresholds ) ? opts.thresholds : [ 0.62, 0.38, 0.18 ];
	const t1 = _toFloatNode( thresholds[ 0 ], 0.62 );
	const t2 = _toFloatNode( thresholds[ 1 ], 0.38 );
	const t3 = _toFloatNode( thresholds[ 2 ], 0.18 );
	const baseCoord = _resolvePatternCoord( opts );

	const hatchStroke = ( coord, halfWidth ) => {

		const stripeDist = abs( fract( coord ).sub( 0.5 ) );
		const aa = max( fwidth( coord ).mul( 0.75 ), float( 0.002 ) ).add( softness );

		return float( 1.0 ).sub( smoothstep( halfWidth.sub( aa ), halfWidth.add( aa ), stripeDist ) );

	};

	const crossHatchFn = Fn( () => {

		const col = inputColor;
		const luma = lumaInput !== null ? lumaInput : luminance( col.rgb );
		const halfW = clamp( lineWidth.mul( 0.5 ), 0.005, 0.48 );

		// 45 deg and -45 deg diagonal projections + dense horizontal projection
		const diag45 = baseCoord.x.add( baseCoord.y ).mul( 0.70710678 ).mul( lineScale );
		const diagNeg45 = baseCoord.x.sub( baseCoord.y ).mul( 0.70710678 ).mul( lineScale );
		const horizDense = baseCoord.y.mul( lineScale ).mul( 1.5 );

		// Smooth shadow tier activations (strictly increasing smoothstep bounds for WGSL compliance)
		const weight1 = float( 1.0 ).sub( smoothstep( t1.sub( 0.12 ), t1, luma ) );
		const weight2 = float( 1.0 ).sub( smoothstep( t2.sub( 0.12 ), t2, luma ) );
		const weight3 = float( 1.0 ).sub( smoothstep( t3.sub( 0.10 ), t3, luma ) );

		const tier1 = hatchStroke( diag45, halfW ).mul( weight1 );
		const tier2 = hatchStroke( diagNeg45, halfW ).mul( weight2 );
		const tier3 = hatchStroke( horizDense, halfW.mul( 1.15 ) ).mul( weight3 );

		// Probabilistic union deepens overlapping cross-hatch intersections cleanly
		const invUnion = float( 1.0 ).sub( tier1 ).mul( float( 1.0 ).sub( tier2 ) ).mul( float( 1.0 ).sub( tier3 ) );
		const hatchMask = clamp( float( 1.0 ).sub( invUnion ).mul( clamp( intensity, 0.0, 1.0 ) ), 0.0, 1.0 );

		return vec4( mix( col.rgb, inkColor, hatchMask ), col.a );

	} );

	return crossHatchFn();

};

/**
 * Applies subtle *Spider-Verse*-inspired out-of-focus CMYK / RGB chromatic print plate
 * misregistration proportional to distance from the focal plane.
 *
 * When `depthNode` is provided, circle-of-confusion defocus drives plate separation so
 * in-focus subjects stay crisp while foreground/background planes exhibit print offset.
 * When `depthNode` is omitted, radial distance from screen center drives the offset.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} colorNode - Input color/pass node (automatically converted to texture for offset sampling).
 * @param {?Node<float>} [depthNode=null] - Optional scene depth texture or linear depth node.
 * @param {Object} [options={}] - Print misregistration configuration.
 * @param {(number|Node<float>)} [options.focusDepth=0.5] - Focal plane depth matching `depthNode` units.
 * @param {(number|Node<float>)} [options.focusRange=0.25] - Depth distance over which misregistration ramps to `maxOffset`.
 * @param {(number|Node<float>)} [options.maxOffset=0.004] - Maximum UV plate offset at full defocus.
 * @param {(number|Node<float>)} [options.angle=0.35] - Print misregistration primary axis in radians.
 * @param {(number|Node<float>)} [options.strength=1.0] - Overall effect blend strength in `[0, 1]`.
 * @param {('cmyk'|'rgb')} [options.mode='cmyk'] - Plate shift geometry: 120° tri-plate `'cmyk'` or opposing `'rgb'`.
 * @param {?Camera} [options.camera=null] - Optional scene camera for linearizing hardware depth buffers.
 * @param {boolean} [options.isLinearDepth=false] - Set `true` if `depthNode` already stores linear depth values.
 * @param {?Node<vec2>} [options.uvNode=null] - Optional custom UV node.
 * @return {Node<vec4>} Chromatically misregistered color node.
 */
export const comicChromaticPrint = ( colorNode, depthNode = null, options = {} ) => {

	const opts = options || {};
	const colorTex = convertToTexture( nodeObject( colorNode ) );
	const depthTex = depthNode !== undefined && depthNode !== null ? convertToTexture( nodeObject( depthNode ) ) : null;
	const uvNode = opts.uvNode !== undefined && opts.uvNode !== null ? vec2( nodeObject( opts.uvNode ) ) : ( colorTex.uvNode || uv() );

	const focusDepth = _toFloatNode( opts.focusDepth, 0.5 );
	const focusRange = _toFloatNode( opts.focusRange, 0.25 );
	const maxOffset = _toFloatNode( opts.maxOffset, 0.004 );
	const angle = _toFloatNode( opts.angle, 0.35 );
	const strength = _toFloatNode( opts.strength, 1.0 );
	const isRgbMode = opts.mode === 'rgb';

	const camera = opts.camera || ( depthNode && depthNode.passNode ? depthNode.passNode.camera : null );
	const useCameraDepth = depthTex !== null && opts.isLinearDepth !== true && camera !== null;
	const cameraNear = useCameraDepth ? reference( 'near', 'float', camera ) : null;
	const cameraFar = useCameraDepth ? reference( 'far', 'float', camera ) : null;

	const chromaticPrintFn = Fn( () => {

		const centerSample = colorTex.sample( uvNode );
		let defocus;

		if ( depthTex !== null ) {

			const rawDepth = depthTex.sample( uvNode ).r;
			const linearD = useCameraDepth
				? depthToViewZ( rawDepth, cameraNear, cameraFar, camera ).negate()
				: rawDepth;
			defocus = clamp( abs( linearD.sub( focusDepth ) ).div( max( focusRange, float( 1e-4 ) ) ), 0.0, 1.0 );

		} else {

			defocus = clamp( length( uvNode.sub( vec2( 0.5, 0.5 ) ) ).mul( 2.0 ), 0.0, 1.0 );

		}

		const shiftMag = defocus.mul( maxOffset );
		const aspect = screenSize.y.div( max( screenSize.x, float( 1.0 ) ) );

		let dirR, dirG, dirB;

		if ( isRgbMode ) {

			const axis = vec2( cos( angle ).mul( aspect ), sin( angle ) );
			dirR = axis;
			dirG = vec2( 0.0, 0.0 );
			dirB = axis.negate();

		} else {

			// Tri-plate 120-degree CMY offset (Cyan -> R, Magenta -> G, Yellow -> B)
			const a0 = angle;
			const a1 = angle.add( _TWO_THIRDS_PI );
			const a2 = angle.add( _TWO_THIRDS_PI * 2.0 );
			dirR = vec2( cos( a0 ).mul( aspect ), sin( a0 ) );
			dirG = vec2( cos( a1 ).mul( aspect ), sin( a1 ) );
			dirB = vec2( cos( a2 ).mul( aspect ), sin( a2 ) );

		}

		const uvR = clamp( uvNode.add( dirR.mul( shiftMag ) ), vec2( 0.0 ), vec2( 1.0 ) );
		const uvG = clamp( uvNode.add( dirG.mul( shiftMag ) ), vec2( 0.0 ), vec2( 1.0 ) );
		const uvB = clamp( uvNode.add( dirB.mul( shiftMag ) ), vec2( 0.0 ), vec2( 1.0 ) );

		const shiftedRgb = vec3(
			colorTex.sample( uvR ).r,
			colorTex.sample( uvG ).g,
			colorTex.sample( uvB ).b
		);

		return vec4( mix( centerSample.rgb, shiftedRgb, clamp( strength, 0.0, 1.0 ) ), centerSample.a );

	} );

	return chromaticPrintFn();

};
