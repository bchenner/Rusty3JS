import {
	Color,
	DoubleSide,
	Mesh,
	MeshBasicNodeMaterial,
	PlaneGeometry,
	Vector2,
	Vector4
} from 'three/webgpu';
import {
	Fn,
	If,
	abs,
	atan,
	clamp,
	cos,
	dot,
	float,
	floor,
	fwidth,
	length,
	max,
	min,
	mix,
	select,
	sin,
	smoothstep,
	uniform,
	uv,
	vec2,
	vec3,
	vec4
} from 'three/tsl';

const TWO_PI = Math.PI * 2;

/**
 * Recursively freezes a plain object or array.
 *
 * @private
 * @param {any} value - Value to freeze.
 * @return {any} Deeply frozen value.
 */
function _deepFreeze( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		for ( let i = 0; i < value.length; i ++ ) {

			_deepFreeze( value[ i ] );

		}

	} else {

		const keys = Object.keys( value );

		for ( let i = 0; i < keys.length; i ++ ) {

			_deepFreeze( value[ keys[ i ] ] );

		}

	}

	return Object.freeze( value );

}

/**
 * Deeply frozen catalog of analytic 2D GPU vector SDF primitive types supported by
 * {@link createSDFShapeMaterial} and {@link SDFShape2D}.
 *
 * @constant
 * @type {Object<string, number>}
 */
export const SDF_SHAPE_TYPES = /*@__PURE__*/ _deepFreeze( {
	ROUNDED_RECT: 0,
	CIRCLE: 1,
	PILL: 2,
	RING: 3,
	POLYGON: 4,
	STAR: 5
} );

/**
 * Deeply frozen catalog of fill gradient modes supported by
 * {@link createSDFShapeMaterial} and {@link SDFShape2D}.
 *
 * @constant
 * @type {Object<string, number>}
 */
export const SDF_GRADIENT_MODES = /*@__PURE__*/ _deepFreeze( {
	SOLID: 0,
	LINEAR: 1,
	RADIAL: 2
} );

const _SHAPE_TYPE_NAMES = /*@__PURE__*/ Object.freeze( [
	'ROUNDED_RECT',
	'CIRCLE',
	'PILL',
	'RING',
	'POLYGON',
	'STAR'
] );

/**
 * Resolves a shape type name or numeric code to an integer index in `[0, 5]`.
 *
 * @private
 * @param {(string|number|undefined)} type - Shape type key or enum value.
 * @return {number} Canonical numeric shape type in `[0, 5]`.
 */
function _resolveShapeType( type ) {

	if ( type === undefined || type === null ) return SDF_SHAPE_TYPES.ROUNDED_RECT;

	if ( typeof type === 'number' ) {

		const idx = Math.round( type );

		if ( ! Number.isFinite( idx ) || idx < 0 || idx >= _SHAPE_TYPE_NAMES.length ) {

			throw new Error( `SDFShape2D: Invalid shape type index "${ type }". Expected integer in [0, 5].` );

		}

		return idx;

	}

	if ( typeof type === 'string' && type.trim().length > 0 ) {

		const key = type.trim().toUpperCase().replace( /-/g, '_' );

		if ( SDF_SHAPE_TYPES[ key ] !== undefined ) {

			return SDF_SHAPE_TYPES[ key ];

		}

	}

	throw new Error( `SDFShape2D: Unknown shape type "${ type }". Available types: ${ _SHAPE_TYPE_NAMES.join( ', ' ) }.` );

}

/**
 * Resolves a gradient mode name or numeric code to `0` (solid), `1` (linear), or `2` (radial).
 *
 * @private
 * @param {(string|number|undefined)} mode - Gradient mode key or numeric enum value.
 * @return {number} Canonical numeric gradient mode (`0`, `1`, or `2`).
 */
function _resolveGradientMode( mode ) {

	if ( mode === undefined || mode === null ) return SDF_GRADIENT_MODES.SOLID;

	if ( typeof mode === 'number' ) {

		const idx = Math.round( mode );

		if ( ! Number.isFinite( idx ) || idx < 0 || idx > 2 ) {

			throw new Error( `SDFShape2D: Invalid gradient mode "${ mode }". Expected 0 (solid), 1 (linear), or 2 (radial).` );

		}

		return idx;

	}

	if ( typeof mode === 'string' && mode.trim().length > 0 ) {

		const key = mode.trim().toUpperCase();

		if ( SDF_GRADIENT_MODES[ key ] !== undefined ) {

			return SDF_GRADIENT_MODES[ key ];

		}

	}

	throw new Error( `SDFShape2D: Unknown gradient mode "${ mode }". Available modes: solid, linear, radial.` );

}

/**
 * Copies a hex integer, CSS string, `[ r, g, b ]` array, `Vector3`, or `Color`
 * directly into a target `Color` instance without heap allocations.
 *
 * @private
 * @param {Color} target - Destination `Color` instance.
 * @param {any} value - Source color input.
 * @return {Color} Mutated target `Color`.
 */
function _applyColor( target, value ) {

	if ( value.isColor ) {

		target.copy( value );

	} else if ( Array.isArray( value ) ) {

		target.setRGB(
			value[ 0 ] !== undefined ? value[ 0 ] : 0,
			value[ 1 ] !== undefined ? value[ 1 ] : 0,
			value[ 2 ] !== undefined ? value[ 2 ] : 0
		);

	} else if ( value.isVector3 ) {

		target.setRGB( value.x, value.y, value.z );

	} else {

		target.set( value );

	}

	return target;

}

/**
 * Normalizes a color input into a fresh Three.js `Color`.
 *
 * @private
 * @param {any} value - Color input.
 * @param {number} fallbackHex - Fallback sRGB hex integer.
 * @return {Color} Resolved `Color` instance.
 */
function _resolveColor( value, fallbackHex ) {

	const c = new Color();

	if ( value === undefined || value === null ) {

		c.setHex( fallbackHex );
		return c;

	}

	return _applyColor( c, value );

}

/**
 * Normalizes a 2D vector input (`Vector2`, `[ x, y ]`, `{ x, y }`) into a `Vector2`.
 *
 * @private
 * @param {any} value - Input vector value.
 * @param {number} fallbackX - Default X component.
 * @param {number} fallbackY - Default Y component.
 * @return {Vector2} Resolved `Vector2`.
 */
function _resolveVec2( value, fallbackX, fallbackY ) {

	if ( value === undefined || value === null ) return new Vector2( fallbackX, fallbackY );

	if ( value.isVector2 ) return value.clone();

	if ( Array.isArray( value ) ) {

		return new Vector2(
			value[ 0 ] !== undefined ? Number( value[ 0 ] ) : fallbackX,
			value[ 1 ] !== undefined ? Number( value[ 1 ] ) : fallbackY
		);

	}

	return new Vector2(
		value.x !== undefined ? Number( value.x ) : fallbackX,
		value.y !== undefined ? Number( value.y ) : fallbackY
	);

}

/**
 * Normalizes a 4D vector input (`Vector4`, `[ x, y, z, w ]`, `{ x, y, z, w }`) into a `Vector4`.
 *
 * @private
 * @param {any} value - Input vector value.
 * @param {number} fx - Default X component.
 * @param {number} fy - Default Y component.
 * @param {number} fz - Default Z component.
 * @param {number} fw - Default W component.
 * @return {Vector4} Resolved `Vector4`.
 */
function _resolveVec4( value, fx, fy, fz, fw ) {

	if ( value === undefined || value === null ) return new Vector4( fx, fy, fz, fw );

	if ( value.isVector4 ) return value.clone();

	if ( Array.isArray( value ) ) {

		return new Vector4(
			value[ 0 ] !== undefined ? Number( value[ 0 ] ) : fx,
			value[ 1 ] !== undefined ? Number( value[ 1 ] ) : fy,
			value[ 2 ] !== undefined ? Number( value[ 2 ] ) : fz,
			value[ 3 ] !== undefined ? Number( value[ 3 ] ) : fw
		);

	}

	return new Vector4(
		value.x !== undefined ? Number( value.x ) : fx,
		value.y !== undefined ? Number( value.y ) : fy,
		value.z !== undefined ? Number( value.z ) : fz,
		value.w !== undefined ? Number( value.w ) : fw
	);

}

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

	return uniform( value !== undefined ? Number( value ) : fallback );

}

/**
 * Wraps a color input into a live `UniformNode<color>` or returns an existing TSL `Node`.
 *
 * @private
 * @param {any} value - Color input or TSL node.
 * @param {number} fallbackHex - Fallback sRGB hex integer.
 * @return {Node<vec3>} Color uniform or node.
 */
function _toColorUniform( value, fallbackHex ) {

	if ( value && value.isNode ) return value;

	return uniform( _resolveColor( value, fallbackHex ) );

}

/**
 * Computes conservative quad padding in pixels so strokes, anti-aliased edges,
 * and soft drop shadows never clip against the quad boundary.
 *
 * @private
 * @param {number} strokeWidth - Stroke thickness in pixels.
 * @param {number} shadowOpacity - Drop shadow opacity in `[0, 1]`.
 * @param {number} shadowBlur - Drop shadow blur radius in pixels.
 * @param {number} shadowOffsetX - Drop shadow horizontal offset in pixels.
 * @param {number} shadowOffsetY - Drop shadow vertical offset in pixels.
 * @param {number} [aaPixels=1.25] - Anti-aliasing edge width in pixels.
 * @return {number} Required padding per side in pixels.
 */
function _computeAutoPadding( strokeWidth, shadowOpacity, shadowBlur, shadowOffsetX, shadowOffsetY, aaPixels = 1.25 ) {

	const strokeReach = Math.max( 0, Number( strokeWidth ) || 0 ) * 0.5;
	const aaMargin = Math.max( 2, ( Number( aaPixels ) || 1.25 ) * 2 );
	let shadowReach = 0;

	if ( ( Number( shadowOpacity ) || 0 ) > 0 ) {

		const maxOffset = Math.max(
			Math.abs( Number( shadowOffsetX ) || 0 ),
			Math.abs( Number( shadowOffsetY ) || 0 )
		);
		shadowReach = maxOffset + Math.max( 0, Number( shadowBlur ) || 0 ) * 2.0;

	}

	return Math.ceil( strokeReach + shadowReach + aaMargin );

}

/**
 * Evaluates the exact analytical Inigo Quilez 2D signed distance field in pixel
 * coordinates for all 6 supported primitives (`ROUNDED_RECT`, `CIRCLE`, `PILL`,
 * `RING`, `POLYGON`, `STAR`) with zero `pow()` calls and strictly guarded `atan2`
 * and denominators.
 *
 * Negative values are inside the shape; zero is on the boundary; positive values
 * are outside in pixel units.
 *
 * @private
 * @param {Node<vec2>} p - Pixel coordinate relative to shape center.
 * @param {Node<vec2>} shapeSize - Inner shape width/height in pixels.
 * @param {Node<float>} shapeType - Primitive selector in `[0, 5]`.
 * @param {Node<float>} cornerRadius - Corner rounding radius in pixels.
 * @param {Node<float>} ringThickness - Ring band thickness in pixels.
 * @param {Node<float>} arcStart - Radial arc start angle in radians.
 * @param {Node<float>} arcEnd - Radial arc end angle in radians.
 * @param {Node<float>} polygonSides - Polygon/star symmetry count in `[3, 12]`.
 * @param {Node<float>} innerRadiusRatio - Star inner valley radius ratio in `(0, 1)`.
 * @return {Node<float>} Analytical signed distance in pixels.
 */
const _evalShapeSDF = /*@__PURE__*/ Fn( ( [
	p,
	shapeSize,
	shapeType,
	cornerRadius,
	ringThickness,
	arcStart,
	arcEnd,
	polygonSides,
	innerRadiusRatio
] ) => {

	const halfSize = max( shapeSize.mul( 0.5 ), vec2( 1e-4, 1e-4 ) ).toConst();
	const minHalf = min( halfSize.x, halfSize.y ).toConst();
	const d = float( 1e6 ).toVar();

	// 0: ROUNDED_RECT — IQ sdRoundedBox
	If( shapeType.lessThan( 0.5 ), () => {

		const r = clamp( cornerRadius, float( 0.0 ), minHalf ).toConst();
		const q = abs( p ).sub( halfSize ).add( vec2( r, r ) ).toConst();
		d.assign(
			length( max( q, vec2( 0.0, 0.0 ) ) )
				.add( min( max( q.x, q.y ), float( 0.0 ) ) )
				.sub( r )
		);

	} ).ElseIf( shapeType.lessThan( 1.5 ), () => {

		// 1: CIRCLE — IQ sdCircle inscribed in shapeSize
		d.assign( length( p ).sub( minHalf ) );

	} ).ElseIf( shapeType.lessThan( 2.5 ), () => {

		// 2: PILL — Stadium / capsule with full semicircular endcaps
		const q = abs( p ).sub( halfSize ).add( vec2( minHalf, minHalf ) ).toConst();
		d.assign(
			length( max( q, vec2( 0.0, 0.0 ) ) )
				.add( min( max( q.x, q.y ), float( 0.0 ) ) )
				.sub( minHalf )
		);

	} ).ElseIf( shapeType.lessThan( 3.5 ), () => {

		// 3: RING — Annulus with exact IQ sdArc radial sweep [arcStart, arcEnd] (zero atan2!)
		const sweep = abs( arcEnd.sub( arcStart ) ).toConst();

		If( sweep.lessThanEqual( 1e-5 ).or( ringThickness.lessThanEqual( 1e-5 ) ), () => {

			d.assign( float( 1e6 ) );

		} ).Else( () => {

			const halfThick = clamp( ringThickness.mul( 0.5 ), float( 0.0 ), minHalf.mul( 0.5 ) ).toConst();
			const ra = max( minHalf.sub( halfThick ), float( 1e-4 ) ).toConst();

			If( sweep.greaterThanEqual( float( TWO_PI - 1e-4 ) ), () => {

				d.assign( abs( length( p ).sub( ra ) ).sub( halfThick ) );

			} ).Else( () => {

				const midAngle = arcStart.add( arcEnd ).mul( 0.5 ).toConst();
				const halfSweep = clamp( sweep.mul( 0.5 ), float( 1e-5 ), float( Math.PI ) ).toConst();
				const cM = cos( midAngle ).toConst();
				const sM = sin( midAngle ).toConst();

				// Rotate p by -midAngle so arc is symmetric across +X, then mirror into y >= 0
				const prX = cM.mul( p.x ).add( sM.mul( p.y ) ).toConst();
				const prY = abs( cM.mul( p.y ).sub( sM.mul( p.x ) ) ).toConst();
				const pr = vec2( prX, prY ).toConst();

				const sc = vec2( cos( halfSweep ), sin( halfSweep ) ).toConst();
				const inSector = sc.x.mul( prY ).lessThan( sc.y.mul( prX ) );
				const dArcBody = abs( length( pr ).sub( ra ) );
				const dArcCap = length( pr.sub( sc.mul( ra ) ) );

				d.assign( select( inSector, dArcBody, dArcCap ).sub( halfThick ) );

			} );

		} );

	} ).ElseIf( shapeType.lessThan( 4.5 ), () => {

		// 4: POLYGON — Regular N-sided polygon (3..12) with optional corner rounding
		const n = clamp( floor( polygonSides.add( 0.5 ) ), float( 3.0 ), float( 12.0 ) ).toConst();
		const an = float( Math.PI ).div( n ).toConst();
		const sector = an.mul( 2.0 ).toConst();

		const r = clamp( cornerRadius, float( 0.0 ), minHalf.mul( 0.99 ) ).toConst();
		const innerR = max( minHalf.sub( r ), float( 1e-4 ) ).toConst();

		// Strictly guard atan2 against (0, 0) NaN
		const lenSq = dot( p, p ).toConst();
		const safeP = select( lenSq.greaterThan( 1e-8 ), p, vec2( 0.0, 1.0 ) ).toConst();
		const angle = atan( safeP.x, safeP.y ).toConst();

		// Fold into nearest edge wedge [0, an] where alpha=0 is edge midpoint and alpha=an is vertex
		const shifted = angle.sub( an ).toConst();
		const folded = shifted.sub( sector.mul( floor( shifted.div( sector ).add( 0.5 ) ) ) );
		const alpha = abs( folded ).toConst();

		const dist = length( p ).toConst();
		const qx = dist.mul( cos( alpha ) ).toConst();
		const qy = dist.mul( sin( alpha ) ).toConst();

		const apothem = innerR.mul( cos( an ) ).toConst();
		const halfEdge = innerR.mul( sin( an ) ).toConst();

		const dx = qx.sub( apothem ).toConst();
		const dy = qy.sub( halfEdge ).toConst();

		d.assign(
			length( max( vec2( dx, dy ), vec2( 0.0, 0.0 ) ) )
				.add( min( dx, float( 0.0 ) ) )
				.sub( r )
		);

	} ).Else( () => {

		// 5: STAR — Exact crisp 2D N-point star via mirror-wedge segment SDF
		const n = clamp( floor( polygonSides.add( 0.5 ) ), float( 3.0 ), float( 12.0 ) ).toConst();
		const an = float( Math.PI ).div( n ).toConst();
		const sector = an.mul( 2.0 ).toConst();

		const rOut = minHalf;
		const rIn = rOut.mul( clamp( innerRadiusRatio, float( 0.05 ), float( 0.99 ) ) ).toConst();

		// Strictly guard atan2 against (0, 0) NaN
		const lenSq = dot( p, p ).toConst();
		const safeP = select( lenSq.greaterThan( 1e-8 ), p, vec2( 0.0, 1.0 ) ).toConst();
		const angle = atan( safeP.x, safeP.y ).toConst();

		// Fold into tip-to-valley wedge [0, an] where alpha=0 is outer tip and alpha=an is inner valley
		const folded = angle.sub( sector.mul( floor( angle.div( sector ).add( 0.5 ) ) ) );
		const alpha = abs( folded ).toConst();

		const dist = length( p ).toConst();
		const q = vec2( dist.mul( cos( alpha ) ), dist.mul( sin( alpha ) ) ).toConst();

		const tipA = vec2( rOut, float( 0.0 ) ).toConst();
		const valleyB = vec2( rIn.mul( cos( an ) ), rIn.mul( sin( an ) ) ).toConst();
		const e = valleyB.sub( tipA ).toConst();
		const w = q.sub( tipA ).toConst();

		const eLenSq = max( dot( e, e ), float( 1e-5 ) ).toConst();
		const h = clamp( dot( w, e ).div( eLenSq ), float( 0.0 ), float( 1.0 ) ).toConst();
		const segDist = length( w.sub( e.mul( h ) ) ).toConst();

		// Outward normal of AB is (e.y, -e.x); negative dot product indicates interior
		const sideSign = w.x.mul( e.y ).sub( w.y.mul( e.x ) );
		d.assign( select( sideSign.lessThan( 0.0 ), segDist.negate(), segDist ) );

	} );

	return d;

}, {
	p: 'vec2',
	shapeSize: 'vec2',
	shapeType: 'float',
	cornerRadius: 'float',
	ringThickness: 'float',
	arcStart: 'float',
	arcEnd: 'float',
	polygonSides: 'float',
	innerRadiusRatio: 'float',
	return: 'float'
} );

/**
 * Evaluates screen-space pixel AA width using `fwidth( p )` in fragment shaders
 * with an `aaPixels` uniform fallback so vertex/non-fragment builds remain valid.
 *
 * @private
 * @param {Node<vec2>} p - Pixel-space coordinate on the quad.
 * @param {Node<float>} aaPixels - Desired crisp anti-aliasing edge width in pixels.
 * @return {Node<float>} Resolution-independent AA transition width in SDF pixels.
 */
const _safeAAWidth = /*@__PURE__*/ Fn( ( [ p, aaPixels ], builder ) => {

	const safeAA = max( aaPixels, float( 1e-4 ) );

	if ( builder && builder.shaderStage === 'fragment' ) {

		const fw = max( fwidth( p.x ), fwidth( p.y ) ).toConst();
		const pixelScale = select( fw.greaterThan( 1e-5 ), fw, float( 1.0 ) );
		return max( pixelScale.mul( safeAA ), float( 1e-4 ) );

	}

	return safeAA;

} );

/**
 * Evaluates the full composited RGBA vector graphic:
 * drop shadow -> solid/linear/radial gradient fill -> stroke -> clip track-matte reveal.
 *
 * @private
 * @param {Array<Node>} inputs - Uniform and UV node inputs.
 * @return {Node<vec4>} Straight RGB (`xyz`) and composited alpha (`w`).
 */
const _evalSDFComposite = /*@__PURE__*/ Fn( ( [
	uvCoord,
	quadSize,
	shapeSize,
	shapeType,
	cornerRadius,
	strokeWidth,
	fillColor,
	fillColorEnd,
	gradientMode,
	gradientAngle,
	strokeColor,
	opacity,
	ringThickness,
	arcStart,
	arcEnd,
	polygonSides,
	innerRadiusRatio,
	shadowColor,
	shadowOpacity,
	shadowBlur,
	shadowOffset,
	clipBounds,
	aaPixels
] ) => {

	const safeQuadSize = max( quadSize, vec2( 1e-4, 1e-4 ) ).toConst();
	const safeShapeSize = max( shapeSize, vec2( 1e-4, 1e-4 ) ).toConst();
	const p = uvCoord.sub( 0.5 ).mul( safeQuadSize ).toConst();

	const aaWidth = _safeAAWidth( p, aaPixels ).toConst();
	const halfAA = aaWidth.mul( 0.5 ).toConst();

	// 1. Primary analytic SDF
	const d = _evalShapeSDF(
		p,
		safeShapeSize,
		shapeType,
		cornerRadius,
		ringThickness,
		arcStart,
		arcEnd,
		polygonSides,
		innerRadiusRatio
	).toConst();

	const fillAlpha = float( 1.0 ).sub( smoothstep( halfAA.negate(), halfAA, d ) ).toConst();

	// 2. Gradient fill color (0 = solid, 1 = linear, 2 = radial) in normalized shape space
	const halfShape = max( safeShapeSize.mul( 0.5 ), vec2( 1e-4, 1e-4 ) ).toConst();
	const qNorm = p.div( halfShape ).toConst();

	const gradDir = vec2( cos( gradientAngle ), sin( gradientAngle ) ).toConst();
	const dirNorm = max( abs( gradDir.x ).add( abs( gradDir.y ) ), float( 1e-5 ) ).toConst();
	const linearT = clamp( dot( qNorm, gradDir ).div( dirNorm ).mul( 0.5 ).add( 0.5 ), float( 0.0 ), float( 1.0 ) );
	const radialT = clamp( length( qNorm ), float( 0.0 ), float( 1.0 ) );

	const isLinear = abs( gradientMode.sub( 1.0 ) ).lessThan( 0.5 );
	const isRadial = abs( gradientMode.sub( 2.0 ) ).lessThan( 0.5 );
	const gradT = select( isRadial, radialT, select( isLinear, linearT, float( 0.0 ) ) );
	const fillRgb = mix( fillColor, fillColorEnd, gradT ).toConst();

	// 3. Crisp centered stroke border
	const hasStroke = strokeWidth.greaterThan( 1e-4 );
	const halfStroke = max( strokeWidth, float( 0.0 ) ).mul( 0.5 ).toConst();
	const dStroke = abs( d ).sub( halfStroke );
	const thinFade = clamp( strokeWidth.div( max( halfAA, float( 1e-4 ) ) ), float( 0.0 ), float( 1.0 ) );
	const strokeCoverage = float( 1.0 ).sub( smoothstep( halfAA.negate(), halfAA, dStroke ) ).mul( thinFade );
	const strokeAlpha = select( hasStroke, strokeCoverage, float( 0.0 ) ).toConst();

	// 4. Optional soft GPU drop shadow evaluated from the same analytic SDF
	const shadowAlpha = float( 0.0 ).toVar();

	If( shadowOpacity.greaterThan( 1e-4 ), () => {

		const dShadow = _evalShapeSDF(
			p.sub( shadowOffset ),
			safeShapeSize,
			shapeType,
			cornerRadius,
			ringThickness,
			arcStart,
			arcEnd,
			polygonSides,
			innerRadiusRatio
		).toConst();

		const dShadowOuter = dShadow.sub( select( hasStroke, halfStroke, float( 0.0 ) ) ).toConst();
		const hasBlur = shadowBlur.greaterThan( 1e-4 );
		const blurSpan = max( shadowBlur, aaWidth ).toConst();
		const sLo = select( hasBlur, blurSpan.mul( - 0.5 ), halfAA.negate() );
		const sHi = select( hasBlur, blurSpan.mul( 1.5 ), halfAA );
		const shadowRaw = float( 1.0 ).sub( smoothstep( sLo, sHi, dShadowOuter ) ).toConst();
		// Smooth Gaussian-like tail roll-off without pow()
		const shadowFalloff = select(
			hasBlur,
			shadowRaw.mul( shadowRaw ).mul( float( 1.5 ).sub( shadowRaw.mul( 0.5 ) ) ),
			shadowRaw
		);
		shadowAlpha.assign(
			clamp( shadowFalloff, float( 0.0 ), float( 1.0 ) )
				.mul( clamp( shadowOpacity, float( 0.0 ), float( 1.0 ) ) )
		);

	} );

	// 5. Premultiplied Porter-Duff "over" compositing: Shadow -> Fill -> Stroke
	const compPremul = shadowColor.mul( shadowAlpha ).toVar();
	const compA = float( shadowAlpha ).toVar();

	const invFillA = float( 1.0 ).sub( fillAlpha ).toConst();
	compPremul.assign( fillRgb.mul( fillAlpha ).add( compPremul.mul( invFillA ) ) );
	compA.assign( fillAlpha.add( compA.mul( invFillA ) ) );

	const invStrokeA = float( 1.0 ).sub( strokeAlpha ).toConst();
	compPremul.assign( strokeColor.mul( strokeAlpha ).add( compPremul.mul( invStrokeA ) ) );
	compA.assign( strokeAlpha.add( compA.mul( invStrokeA ) ) );

	// Guard un-premultiplication against / 0
	const finalRgb = compPremul.div( max( compA, float( 1e-5 ) ) );

	// 6. Anti-aliased rectangular UV clip / track-matte wipe mask
	const clipValid = clipBounds.z.greaterThan( clipBounds.x ).and( clipBounds.w.greaterThan( clipBounds.y ) );
	const leftMask = select(
		clipBounds.x.lessThanEqual( 1e-5 ),
		float( 1.0 ),
		smoothstep( halfAA.negate(), halfAA, uvCoord.x.sub( clipBounds.x ).mul( safeQuadSize.x ) )
	);
	const rightMask = select(
		clipBounds.z.greaterThanEqual( float( 1.0 - 1e-5 ) ),
		float( 1.0 ),
		smoothstep( halfAA.negate(), halfAA, clipBounds.z.sub( uvCoord.x ).mul( safeQuadSize.x ) )
	);
	const bottomMask = select(
		clipBounds.y.lessThanEqual( 1e-5 ),
		float( 1.0 ),
		smoothstep( halfAA.negate(), halfAA, uvCoord.y.sub( clipBounds.y ).mul( safeQuadSize.y ) )
	);
	const topMask = select(
		clipBounds.w.greaterThanEqual( float( 1.0 - 1e-5 ) ),
		float( 1.0 ),
		smoothstep( halfAA.negate(), halfAA, clipBounds.w.sub( uvCoord.y ).mul( safeQuadSize.y ) )
	);
	const clipMask = select(
		clipValid,
		leftMask.mul( rightMask ).mul( bottomMask ).mul( topMask ),
		float( 0.0 )
	);

	const finalAlpha = clamp( compA, float( 0.0 ), float( 1.0 ) )
		.mul( clamp( opacity, float( 0.0 ), float( 1.0 ) ) )
		.mul( clipMask );

	return vec4( max( finalRgb, vec3( 0.0, 0.0, 0.0 ) ), finalAlpha );

} );

/**
 * Builds a resolution-independent WebGPU `MeshBasicNodeMaterial` evaluating
 * exact Inigo Quilez 2D analytical SDF vector shapes, solid/linear/radial
 * gradients, crisp strokes, soft GPU drop shadows, radial arc sweeps, and
 * UV track-matte wipe masks on a single quad.
 *
 * Exposes all live TSL uniforms on `material.userData.sdfUniforms`.
 *
 * @param {Object} [options={}] - Shape, fill, stroke, shadow, and clip configuration.
 * @param {(string|number)} [options.type='ROUNDED_RECT'] - Shape primitive from {@link SDF_SHAPE_TYPES}.
 * @param {(string|number)} [options.shapeType] - Alias for `options.type`.
 * @param {number} [options.width=200] - Inner shape width in pixels (used when `shapeSize` is omitted).
 * @param {number} [options.height=120] - Inner shape height in pixels (used when `shapeSize` is omitted).
 * @param {(Vector2|Array<number>|Object)} [options.shapeSize] - Explicit inner shape `( width, height )` in pixels.
 * @param {(Vector2|Array<number>|Object)} [options.quadSize] - Explicit padded quad `( width, height )` in pixels.
 * @param {number} [options.padding] - Explicit per-side quad padding in pixels when `quadSize` is omitted.
 * @param {number} [options.cornerRadius] - Corner radius in pixels (defaults to `16` for rounded rect, `0` for polygon).
 * @param {number} [options.strokeWidth=0] - Centered stroke thickness in pixels.
 * @param {(Color|number|string|Array<number>)} [options.fillColor=0xffffff] - Primary fill / gradient start color.
 * @param {(Color|number|string|Array<number>)} [options.fillColorEnd] - Secondary gradient end color (defaults to `fillColor`).
 * @param {(string|number)} [options.gradientMode='solid'] - Gradient mode (`'solid'`, `'linear'`, `'radial'` or `0..2`).
 * @param {number} [options.gradientAngle=0] - Linear gradient direction angle in radians.
 * @param {(Color|number|string|Array<number>)} [options.strokeColor=0xffffff] - Stroke border color.
 * @param {number} [options.opacity=1] - Master opacity in `[0, 1]`.
 * @param {number} [options.ringThickness=16] - Ring band thickness in pixels (`RING`).
 * @param {number} [options.arcStart=0] - Radial arc start angle in radians (`RING`).
 * @param {number} [options.arcEnd=Math.PI*2] - Radial arc end angle in radians (`RING`).
 * @param {number} [options.polygonSides=6] - Number of sides or points (`3..12`) for `POLYGON` / `STAR`.
 * @param {number} [options.innerRadiusRatio=0.48] - Inner valley radius ratio in `(0, 1)` for `STAR`.
 * @param {(Color|number|string|Array<number>)} [options.shadowColor=0x000000] - Drop shadow tint color.
 * @param {number} [options.shadowOpacity=0] - Drop shadow opacity in `[0, 1]`.
 * @param {number} [options.shadowBlur=16] - Drop shadow blur radius in pixels.
 * @param {number} [options.shadowOffsetX=0] - Drop shadow X offset in pixels.
 * @param {number} [options.shadowOffsetY=0] - Drop shadow Y offset in pixels.
 * @param {(Vector2|Array<number>|Object)} [options.shadowOffset] - Drop shadow `( x, y )` offset in pixels.
 * @param {(Vector4|Array<number>|Object)} [options.clipBounds] - Track-matte UV clip rect `[ minU, minV, maxU, maxV ]`.
 * @param {number} [options.aaPixels=1.25] - Anti-aliasing edge softness in screen pixels.
 * @return {MeshBasicNodeMaterial} Configured WebGPU vector SDF material.
 */
export function createSDFShapeMaterial( options = {} ) {

	const opts = options || {};

	const rawType = opts.shapeType !== undefined ? opts.shapeType : opts.type;
	const resolvedType = ( rawType && rawType.isNode ) ? SDF_SHAPE_TYPES.ROUNDED_RECT : _resolveShapeType( rawType );
	const resolvedGradMode = ( opts.gradientMode && opts.gradientMode.isNode )
		? SDF_GRADIENT_MODES.SOLID
		: _resolveGradientMode( opts.gradientMode );

	const defaultW = opts.width !== undefined ? Math.max( 0.001, Number( opts.width ) ) : 200;
	const defaultH = opts.height !== undefined ? Math.max( 0.001, Number( opts.height ) ) : 120;
	const shapeSizeVec = ( opts.shapeSize && opts.shapeSize.isNode )
		? null
		: _resolveVec2( opts.shapeSize, defaultW, defaultH );

	const defaultCornerRadius = opts.cornerRadius !== undefined
		? opts.cornerRadius
		: ( resolvedType === SDF_SHAPE_TYPES.POLYGON ? 0 : 16 );

	const strokeWNum = ( opts.strokeWidth && opts.strokeWidth.isNode ) ? 0 : Math.max( 0, Number( opts.strokeWidth || 0 ) );
	const shadowOpacityNum = ( opts.shadowOpacity && opts.shadowOpacity.isNode ) ? 0 : Math.max( 0, Number( opts.shadowOpacity || 0 ) );
	const shadowBlurNum = ( opts.shadowBlur && opts.shadowBlur.isNode ) ? 16 : Math.max( 0, opts.shadowBlur !== undefined ? Number( opts.shadowBlur ) : 16 );
	const aaPixelsNum = ( opts.aaPixels && opts.aaPixels.isNode ) ? 1.25 : Math.max( 1e-4, opts.aaPixels !== undefined ? Number( opts.aaPixels ) : 1.25 );

	const shadowOffsetVec = ( opts.shadowOffset && opts.shadowOffset.isNode )
		? null
		: _resolveVec2(
			opts.shadowOffset,
			opts.shadowOffsetX !== undefined ? Number( opts.shadowOffsetX ) : 0,
			opts.shadowOffsetY !== undefined ? Number( opts.shadowOffsetY ) : 0
		);

	const autoPad = opts.padding !== undefined
		? Math.max( 0, Number( opts.padding ) )
		: _computeAutoPadding(
			strokeWNum,
			shadowOpacityNum,
			shadowBlurNum,
			shadowOffsetVec ? shadowOffsetVec.x : 0,
			shadowOffsetVec ? shadowOffsetVec.y : 0,
			aaPixelsNum
		);

	const quadSizeVec = ( opts.quadSize && opts.quadSize.isNode )
		? null
		: _resolveVec2(
			opts.quadSize,
			( shapeSizeVec ? shapeSizeVec.x : defaultW ) + autoPad * 2,
			( shapeSizeVec ? shapeSizeVec.y : defaultH ) + autoPad * 2
		);

	const fillColorResolved = ( opts.fillColor && opts.fillColor.isNode )
		? null
		: _resolveColor( opts.fillColor, 0xffffff );

	const quadSize = ( opts.quadSize && opts.quadSize.isNode ) ? opts.quadSize : uniform( quadSizeVec );
	const shapeSize = ( opts.shapeSize && opts.shapeSize.isNode ) ? opts.shapeSize : uniform( shapeSizeVec );
	const shapeType = ( rawType && rawType.isNode ) ? rawType : uniform( resolvedType );
	const cornerRadius = _toFloatUniform( defaultCornerRadius, 16 );
	const strokeWidth = _toFloatUniform( opts.strokeWidth, 0 );
	const fillColor = ( opts.fillColor && opts.fillColor.isNode ) ? opts.fillColor : uniform( fillColorResolved );
	const fillColorEnd = ( opts.fillColorEnd && opts.fillColorEnd.isNode )
		? opts.fillColorEnd
		: uniform(
			opts.fillColorEnd !== undefined && opts.fillColorEnd !== null
				? _resolveColor( opts.fillColorEnd, 0xffffff )
				: ( fillColorResolved ? fillColorResolved.clone() : new Color( 0xffffff ) )
		);
	const gradientMode = ( opts.gradientMode && opts.gradientMode.isNode ) ? opts.gradientMode : uniform( resolvedGradMode );
	const gradientAngle = _toFloatUniform( opts.gradientAngle, 0 );
	const strokeColor = _toColorUniform( opts.strokeColor, 0xffffff );
	const opacity = _toFloatUniform( opts.opacity, 1 );
	const ringThickness = _toFloatUniform( opts.ringThickness, 16 );
	const arcStart = _toFloatUniform( opts.arcStart, 0 );
	const arcEnd = _toFloatUniform( opts.arcEnd, TWO_PI );
	const polygonSides = _toFloatUniform( opts.polygonSides, 6 );
	const innerRadiusRatio = _toFloatUniform( opts.innerRadiusRatio, 0.48 );
	const shadowColor = _toColorUniform( opts.shadowColor, 0x000000 );
	const shadowOpacity = _toFloatUniform( opts.shadowOpacity, 0 );
	const shadowBlur = _toFloatUniform( opts.shadowBlur, 16 );
	const shadowOffset = ( opts.shadowOffset && opts.shadowOffset.isNode ) ? opts.shadowOffset : uniform( shadowOffsetVec );
	const clipBounds = ( opts.clipBounds && opts.clipBounds.isNode )
		? opts.clipBounds
		: uniform( _resolveVec4( opts.clipBounds, 0, 0, 1, 1 ) );
	const aaPixels = _toFloatUniform( opts.aaPixels, 1.25 );

	const material = new MeshBasicNodeMaterial( {
		transparent: opts.transparent !== undefined ? opts.transparent : true,
		depthWrite: opts.depthWrite !== undefined ? opts.depthWrite : false,
		side: opts.side !== undefined ? opts.side : DoubleSide
	} );
	material.name = `Rusty3JS_SDFShape2D_${ _SHAPE_TYPE_NAMES[ resolvedType ] }`;

	const uvNode = ( opts.uvNode && opts.uvNode.isNode ) ? opts.uvNode : uv();

	const sdfComposite = _evalSDFComposite(
		uvNode,
		quadSize,
		shapeSize,
		shapeType,
		cornerRadius,
		strokeWidth,
		fillColor,
		fillColorEnd,
		gradientMode,
		gradientAngle,
		strokeColor,
		opacity,
		ringThickness,
		arcStart,
		arcEnd,
		polygonSides,
		innerRadiusRatio,
		shadowColor,
		shadowOpacity,
		shadowBlur,
		shadowOffset,
		clipBounds,
		aaPixels
	).toConst();

	material.colorNode = sdfComposite.rgb;
	material.opacityNode = sdfComposite.a;

	material.userData.sdfUniforms = {
		quadSize,
		shapeSize,
		shapeType,
		cornerRadius,
		strokeWidth,
		fillColor,
		fillColorEnd,
		gradientMode,
		gradientAngle,
		strokeColor,
		opacity,
		ringThickness,
		arcStart,
		arcEnd,
		polygonSides,
		innerRadiusRatio,
		shadowColor,
		shadowOpacity,
		shadowBlur,
		shadowOffset,
		clipBounds,
		aaPixels
	};

	return material;

}

/**
 * Resolution-independent 2D GPU vector shape mesh rendered on a single 2-triangle
 * padded quad with analytic SDF anti-aliasing, solid/linear/radial gradients,
 * crisp strokes, soft GPU drop shadows, radial arc progress sweeps, and animated
 * rectangular clip/track-matte reveal masks.
 *
 * All live animation methods mutate uniforms (and update the 4 quad vertex
 * coordinates in-place when dimensions change) with zero shader rebuilds and
 * zero geometry reallocations.
 *
 * @augments Mesh
 */
export class SDFShape2D extends Mesh {

	/**
	 * Constructs a new `SDFShape2D` mesh.
	 *
	 * @param {Object} [options={}] - Shape geometry, appearance, and effect options.
	 * @param {(string|number)} [options.type='ROUNDED_RECT'] - Shape primitive (`'ROUNDED_RECT'`, `'CIRCLE'`, `'PILL'`, `'RING'`, `'POLYGON'`, `'STAR'`).
	 * @param {number} [options.width=200] - Inner shape width in pixels.
	 * @param {number} [options.height=120] - Inner shape height in pixels.
	 * @param {number} [options.cornerRadius] - Corner radius in pixels (`16` default for `ROUNDED_RECT`, `0` for `POLYGON`).
	 * @param {(Color|number|string|Array<number>)} [options.fillColor=0xffffff] - Primary fill / gradient start color.
	 * @param {(Color|number|string|Array<number>)} [options.fillColorEnd] - Secondary gradient end color.
	 * @param {(string|number)} [options.gradientMode='solid'] - Gradient mode (`'solid'`, `'linear'`, `'radial'`).
	 * @param {number} [options.gradientAngle=0] - Linear gradient angle in radians.
	 * @param {number} [options.strokeWidth=0] - Stroke thickness in pixels.
	 * @param {(Color|number|string|Array<number>)} [options.strokeColor=0xffffff] - Stroke color.
	 * @param {number} [options.opacity=1] - Master opacity in `[0, 1]`.
	 * @param {number} [options.ringThickness=16] - Ring thickness in pixels (`RING`).
	 * @param {number} [options.arcStart=0] - Arc start angle in radians (`RING`).
	 * @param {number} [options.arcEnd=Math.PI*2] - Arc end angle in radians (`RING`).
	 * @param {number} [options.polygonSides=6] - Polygon/star sides (`3..12`).
	 * @param {number} [options.innerRadiusRatio=0.48] - Star inner valley radius ratio (`STAR`).
	 * @param {(Color|number|string|Array<number>)} [options.shadowColor=0x000000] - Drop shadow color.
	 * @param {number} [options.shadowOpacity=0] - Drop shadow opacity in `[0, 1]`.
	 * @param {number} [options.shadowBlur=16] - Drop shadow blur radius in pixels.
	 * @param {number} [options.shadowOffsetX=0] - Drop shadow X offset in pixels.
	 * @param {number} [options.shadowOffsetY=0] - Drop shadow Y offset in pixels.
	 * @param {number} [options.padding] - Explicit per-side quad padding in pixels (auto-calculated if omitted).
	 * @param {number} [options.aaPixels=1.25] - Anti-aliasing edge width in screen pixels.
	 * @param {(Vector4|Array<number>|Object)} [options.clipBounds] - Initial UV clip bounds `[ minU, minV, maxU, maxV ]`.
	 */
	constructor( options = {} ) {

		const opts = options || {};
		const width = opts.width !== undefined ? Math.max( 0.001, Number( opts.width ) ) : 200;
		const height = opts.height !== undefined ? Math.max( 0.001, Number( opts.height ) ) : 120;
		const explicitPadding = opts.padding !== undefined ? Math.max( 0, Number( opts.padding ) ) : null;

		const material = createSDFShapeMaterial( Object.assign( {}, opts, { width, height } ) );
		const u = material.userData.sdfUniforms;

		const pad = explicitPadding !== null
			? explicitPadding
			: _computeAutoPadding(
				u.strokeWidth.value,
				u.shadowOpacity.value,
				u.shadowBlur.value,
				u.shadowOffset.value.x,
				u.shadowOffset.value.y,
				u.aaPixels.value
			);

		const quadW = width + pad * 2;
		const quadH = height + pad * 2;
		u.quadSize.value.set( quadW, quadH );

		const geometry = new PlaneGeometry( quadW, quadH, 1, 1 );

		super( geometry, material );

		/**
		 * Type flag for runtime identification.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isSDFShape2D = true;

		/**
		 * Explicit per-side padding in pixels, or `null` when auto-computed.
		 *
		 * @private
		 * @type {?number}
		 */
		this._explicitPadding = explicitPadding;

		/**
		 * Current per-side quad padding in pixels.
		 *
		 * @type {number}
		 */
		this._padding = pad;

		/**
		 * Live TSL uniform table shared with `this.material.userData.sdfUniforms`.
		 *
		 * @type {Object}
		 */
		this.sdfUniforms = u;

		this.name = opts.name || material.name;

	}

	/**
	 * Synchronizes the padded quad uniform and updates the 4 existing `PlaneGeometry`
	 * vertex positions in-place with zero geometry reallocation or shader rebuild.
	 *
	 * @private
	 * @return {void}
	 */
	_syncQuadGeometry() {

		const u = this.sdfUniforms;
		const shapeW = u.shapeSize.value.x;
		const shapeH = u.shapeSize.value.y;

		const pad = this._explicitPadding !== null
			? this._explicitPadding
			: _computeAutoPadding(
				u.strokeWidth.value,
				u.shadowOpacity.value,
				u.shadowBlur.value,
				u.shadowOffset.value.x,
				u.shadowOffset.value.y,
				u.aaPixels.value
			);

		this._padding = pad;

		const quadW = shapeW + pad * 2;
		const quadH = shapeH + pad * 2;

		if (
			Math.abs( u.quadSize.value.x - quadW ) <= 1e-6 &&
			Math.abs( u.quadSize.value.y - quadH ) <= 1e-6
		) {

			return;

		}

		u.quadSize.value.set( quadW, quadH );

		const pos = this.geometry && this.geometry.attributes ? this.geometry.attributes.position : null;

		if ( pos && pos.count === 4 ) {

			const halfW = quadW * 0.5;
			const halfH = quadH * 0.5;

			pos.setXYZ( 0, - halfW, halfH, 0 );
			pos.setXYZ( 1, halfW, halfH, 0 );
			pos.setXYZ( 2, - halfW, - halfH, 0 );
			pos.setXYZ( 3, halfW, - halfH, 0 );
			pos.needsUpdate = true;

			this.geometry.computeBoundingBox();
			this.geometry.computeBoundingSphere();

		}

	}

	/**
	 * Updates the inner shape width and height in pixels and resizes the padded quad
	 * in-place with zero geometry reallocation or shader rebuild.
	 *
	 * @param {number} width - New shape width in pixels.
	 * @param {number} height - New shape height in pixels.
	 * @return {SDFShape2D} This shape instance for chaining.
	 */
	setSize( width, height ) {

		const w = Math.max( 0.001, Number( width ) );
		const h = Math.max( 0.001, Number( height ) );

		this.sdfUniforms.shapeSize.value.set( w, h );
		this._syncQuadGeometry();

		return this;

	}

	/**
	 * Updates the active shape primitive type live without rebuilding the shader.
	 *
	 * @param {(string|number)} type - Shape type name or value from {@link SDF_SHAPE_TYPES}.
	 * @return {SDFShape2D} This shape instance for chaining.
	 */
	setShapeType( type ) {

		this.sdfUniforms.shapeType.value = _resolveShapeType( type );
		return this;

	}

	/**
	 * Updates corner rounding radius in pixels (`ROUNDED_RECT` and `POLYGON`).
	 *
	 * @param {number} radius - Corner radius in pixels.
	 * @return {SDFShape2D} This shape instance for chaining.
	 */
	setCornerRadius( radius ) {

		this.sdfUniforms.cornerRadius.value = Math.max( 0, Number( radius ) );
		return this;

	}

	/**
	 * Updates solid or linear/radial gradient fill colors and gradient orientation.
	 *
	 * @param {(Color|number|string|Array<number>)} color - Primary fill or gradient start color.
	 * @param {(Color|number|string|Array<number>)} [colorEnd] - Optional gradient end color.
	 * @param {(string|number)} [gradientMode] - Optional gradient mode (`'solid'`, `'linear'`, `'radial'` or `0..2`).
	 * @param {number} [gradientAngle] - Optional linear gradient angle in radians.
	 * @return {SDFShape2D} This shape instance for chaining.
	 */
	setFill( color, colorEnd = undefined, gradientMode = undefined, gradientAngle = undefined ) {

		const u = this.sdfUniforms;

		if ( color !== undefined && color !== null ) {

			_applyColor( u.fillColor.value, color );

		}

		if ( colorEnd !== undefined && colorEnd !== null ) {

			_applyColor( u.fillColorEnd.value, colorEnd );

		}

		if ( gradientMode !== undefined && gradientMode !== null ) {

			u.gradientMode.value = _resolveGradientMode( gradientMode );

		} else if ( colorEnd !== undefined && colorEnd !== null ) {

			if ( u.gradientMode.value < 0.5 ) {

				u.gradientMode.value = SDF_GRADIENT_MODES.LINEAR;

			}

		} else {

			u.gradientMode.value = SDF_GRADIENT_MODES.SOLID;
			u.fillColorEnd.value.copy( u.fillColor.value );

		}

		if ( gradientAngle !== undefined ) {

			u.gradientAngle.value = Number( gradientAngle );

		}

		return this;

	}

	/**
	 * Updates the centered stroke border width in pixels and optional stroke color.
	 * Automatically expands quad padding when needed so the stroke never clips.
	 *
	 * @param {number} width - Stroke thickness in pixels (`0` disables stroke).
	 * @param {(Color|number|string|Array<number>)} [color] - Optional stroke color.
	 * @return {SDFShape2D} This shape instance for chaining.
	 */
	setStroke( width, color = undefined ) {

		const u = this.sdfUniforms;
		u.strokeWidth.value = Math.max( 0, Number( width ) );

		if ( color !== undefined && color !== null ) {

			_applyColor( u.strokeColor.value, color );

		}

		this._syncQuadGeometry();

		return this;

	}

	/**
	 * Updates radial arc start/end angles (in radians) and optional ring thickness
	 * for `RING` shapes.
	 *
	 * @param {number} startRad - Arc start angle in radians.
	 * @param {number} endRad - Arc end angle in radians.
	 * @param {number} [thickness] - Optional ring band thickness in pixels.
	 * @return {SDFShape2D} This shape instance for chaining.
	 */
	setArc( startRad, endRad, thickness = undefined ) {

		const u = this.sdfUniforms;
		u.arcStart.value = Number( startRad );
		u.arcEnd.value = Number( endRad );

		if ( thickness !== undefined ) {

			u.ringThickness.value = Math.max( 0, Number( thickness ) );

		}

		return this;

	}

	/**
	 * Animates radial progress in `[0, 1]` on a `RING` shape by sweeping `arcEnd`
	 * from `arcStart` across `[0, 2 * Math.PI]`.
	 *
	 * @param {number} progress - Normalized progress value in `[0, 1]`.
	 * @param {number} [startRad] - Optional override for `arcStart` in radians.
	 * @return {SDFShape2D} This shape instance for chaining.
	 */
	setProgress( progress, startRad = undefined ) {

		const u = this.sdfUniforms;
		const clamped = Math.max( 0, Math.min( 1, Number( progress ) ) );

		if ( startRad !== undefined ) {

			u.arcStart.value = Number( startRad );

		}

		u.arcEnd.value = u.arcStart.value + clamped * TWO_PI;

		return this;

	}

	/**
	 * Updates polygon/star symmetry side count (`3..12`) and optional star inner valley ratio.
	 *
	 * @param {number} sides - Number of polygon sides or star points (`3..12`).
	 * @param {number} [innerRadiusRatio] - Optional inner valley ratio in `(0.05, 0.99)` for `STAR`.
	 * @return {SDFShape2D} This shape instance for chaining.
	 */
	setPolygon( sides, innerRadiusRatio = undefined ) {

		const u = this.sdfUniforms;
		u.polygonSides.value = Math.max( 3, Math.min( 12, Math.round( Number( sides ) ) ) );

		if ( innerRadiusRatio !== undefined ) {

			u.innerRadiusRatio.value = Math.max( 0.05, Math.min( 0.99, Number( innerRadiusRatio ) ) );

		}

		return this;

	}

	/**
	 * Updates soft GPU drop shadow properties live and adjusts quad padding
	 * automatically so the shadow never clips at quad boundaries.
	 *
	 * @param {Object} [options={}] - Shadow properties to update.
	 * @param {number} [options.blur] - Blur radius in pixels.
	 * @param {number} [options.offsetX] - Horizontal offset in pixels.
	 * @param {number} [options.offsetY] - Vertical offset in pixels.
	 * @param {number} [options.opacity] - Shadow opacity in `[0, 1]`.
	 * @param {(Color|number|string|Array<number>)} [options.color] - Shadow tint color.
	 * @return {SDFShape2D} This shape instance for chaining.
	 */
	setShadow( options = {} ) {

		const opts = options || {};
		const u = this.sdfUniforms;

		if ( opts.blur !== undefined ) {

			u.shadowBlur.value = Math.max( 0, Number( opts.blur ) );

		}

		if ( opts.offsetX !== undefined ) {

			u.shadowOffset.value.x = Number( opts.offsetX );

		}

		if ( opts.offsetY !== undefined ) {

			u.shadowOffset.value.y = Number( opts.offsetY );

		}

		if ( opts.opacity !== undefined ) {

			u.shadowOpacity.value = Math.max( 0, Math.min( 1, Number( opts.opacity ) ) );

		}

		if ( opts.color !== undefined && opts.color !== null ) {

			_applyColor( u.shadowColor.value, opts.color );

		}

		this._syncQuadGeometry();

		return this;

	}

	/**
	 * Animates the built-in zero-cost UV rectangular wipe / track-matte reveal mask.
	 *
	 * @param {number} progress - Reveal progress in `[0, 1]` (`0` hidden, `1` fully visible).
	 * @param {('left-to-right'|'right-to-left'|'bottom-to-top'|'top-to-bottom'|'center-out')} [direction='left-to-right'] - Wipe direction.
	 * @return {SDFShape2D} This shape instance for chaining.
	 */
	setClipReveal( progress, direction = 'left-to-right' ) {

		const p = Math.max( 0, Math.min( 1, Number( progress ) ) );
		const dir = typeof direction === 'string' ? direction.trim().toLowerCase() : '';
		const clip = this.sdfUniforms.clipBounds.value;

		if ( dir === 'left-to-right' ) {

			clip.set( 0, 0, p, 1 );

		} else if ( dir === 'right-to-left' ) {

			clip.set( 1 - p, 0, 1, 1 );

		} else if ( dir === 'bottom-to-top' ) {

			clip.set( 0, 0, 1, p );

		} else if ( dir === 'top-to-bottom' ) {

			clip.set( 0, 1 - p, 1, 1 );

		} else if ( dir === 'center-out' ) {

			const half = p * 0.5;
			clip.set( 0.5 - half, 0.5 - half, 0.5 + half, 0.5 + half );

		} else {

			throw new Error(
				`SDFShape2D: Unknown clip reveal direction "${ direction }". ` +
				'Expected "left-to-right", "right-to-left", "bottom-to-top", "top-to-bottom", or "center-out".'
			);

		}

		return this;

	}

	/**
	 * Updates master opacity in `[0, 1]` live without rebuilding the shader.
	 *
	 * @param {number} opacity - Master opacity in `[0, 1]`.
	 * @return {SDFShape2D} This shape instance for chaining.
	 */
	setOpacity( opacity ) {

		this.sdfUniforms.opacity.value = Math.max( 0, Math.min( 1, Number( opacity ) ) );
		return this;

	}

	/**
	 * Disposes the shape's `PlaneGeometry` and `MeshBasicNodeMaterial`.
	 *
	 * @return {void}
	 */
	dispose() {

		if ( this.geometry ) {

			this.geometry.dispose();

		}

		if ( this.material ) {

			if ( Array.isArray( this.material ) ) {

				for ( let i = 0; i < this.material.length; i ++ ) {

					this.material[ i ].dispose();

				}

			} else {

				this.material.dispose();

			}

		}

	}

}
