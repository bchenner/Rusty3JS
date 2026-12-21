/**
 * Heitz & Neyret (2018) Histogram-Preserving Stochastic Hex-Tiling
 * (Morten Mikkelsen 2022, *Practical Real-Time Hex-Tiling*) and
 * Parallax Occlusion Mapping (POM) for Rusty3JS WebGPU TSL.
 *
 * Eliminates visible texture tiling repetition across large architectural surfaces,
 * terrains, plaster walls, and metals via equilateral triangular simplex lattice
 * decomposition, deterministic per-cell UV offset + rotation, explicit rotated
 * screen-space gradients (`textureSampleGrad`), variance-preserving contrast
 * renormalization (`1 / sqrt( w1^2 + w2^2 + w3^2 )`), physically accurate
 * tangent-space normal counter-rotation (`-cellAngle`), and multi-step tangent-space
 * Parallax Occlusion Mapping with linear-intersection height refinement.
 *
 * Strictly uses zero `pow()` calls (relying on polynomial / exponential sharpening
 * and strictly guarded `sqrt()` / divisions) so WGSL compilation is guaranteed
 * NaN-free across all WebGPU hardware backends.
 *
 * @module HexTilingNode
 */

import {
	Color,
	NearestFilter,
	RepeatWrapping,
	Vector2
} from 'three/webgpu';
import {
	Fn,
	If,
	Loop,
	abs,
	bitangentView,
	bool,
	clamp,
	cos,
	cross,
	dFdx,
	dFdy,
	dot,
	exp,
	float,
	floor,
	fract,
	max,
	min,
	mix,
	negateOnBackSide,
	normalMap,
	normalView,
	normalViewGeometry,
	positionView,
	positionViewDirection,
	positionWorld,
	select,
	sin,
	smoothstep,
	sqrt,
	tangentGeometry,
	tangentView,
	texture,
	uniform,
	uv,
	vec2,
	vec3,
	vec4
} from 'three/tsl';

const _INV_SQRT3 = 0.5773502691896258;
const _TWO_INV_SQRT3 = 1.1547005383792515;
const _HALF_SQRT3 = 0.8660254037844386;
const _TWO_PI = Math.PI * 2.0;

/**
 * Recursively freezes a plain object or array.
 *
 * @private
 * @param {any} value - Value to deep-freeze.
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
 * Wraps a scalar number in a live `UniformNode<float>` or returns an existing TSL `Node`.
 *
 * @private
 * @param {any} value - Scalar number or TSL node.
 * @param {number} fallback - Default numeric value.
 * @return {Node<float>} Float uniform or node.
 */
function _toFloatUniform( value, fallback ) {

	if ( value && value.isNode ) return value;

	return uniform( Number.isFinite( value ) ? value : fallback );

}

/**
 * Wraps a 2D vector input into a live `UniformNode<vec2>` or returns an existing TSL `Node`.
 *
 * @private
 * @param {any} value - `Vector2`, scalar, `[ x, y ]`, `{ x, y }`, or TSL node.
 * @param {number} fx - Default X component.
 * @param {number} fy - Default Y component.
 * @return {Node<vec2>} Vector2 uniform or node.
 */
function _toVec2Uniform( value, fx, fy ) {

	if ( value && value.isNode ) return value;

	const v = new Vector2( fx, fy );

	if ( typeof value === 'number' && Number.isFinite( value ) ) {

		v.set( value, value );

	} else if ( value && value.isVector2 ) {

		v.copy( value );

	} else if ( Array.isArray( value ) && value.length >= 2 ) {

		v.set(
			Number.isFinite( value[ 0 ] ) ? value[ 0 ] : fx,
			Number.isFinite( value[ 1 ] ) ? value[ 1 ] : fy
		);

	} else if ( value && typeof value === 'object' && 'x' in value ) {

		v.set(
			Number.isFinite( value.x ) ? value.x : fx,
			Number.isFinite( value.y ) ? value.y : fy
		);

	}

	return uniform( v );

}

/**
 * Converts a color, scalar, array, `Vector3`, or TSL `Node` into a `Node<vec3>`.
 *
 * @private
 * @param {any} value - Color/scalar input or node.
 * @param {number} fallbackScalar - Default grayscale scalar when unspecified.
 * @return {Node<vec3>} Resolved RGB vec3 node.
 */
function _toMeanVec3Node( value, fallbackScalar = 0.5 ) {

	if ( value && value.isNode ) return vec3( value );

	if ( typeof value === 'number' && Number.isFinite( value ) ) {

		return vec3( float( value ) );

	}

	const c = new Color();

	if ( value === undefined || value === null ) {

		c.setRGB( fallbackScalar, fallbackScalar, fallbackScalar );

	} else if ( value.isColor ) {

		c.copy( value );

	} else if ( Array.isArray( value ) && value.length >= 3 ) {

		c.setRGB(
			Number.isFinite( value[ 0 ] ) ? value[ 0 ] : fallbackScalar,
			Number.isFinite( value[ 1 ] ) ? value[ 1 ] : fallbackScalar,
			Number.isFinite( value[ 2 ] ) ? value[ 2 ] : fallbackScalar
		);

	} else if ( value.isVector3 ) {

		c.setRGB( value.x, value.y, value.z );

	} else {

		c.set( value );

	}

	return uniform( c );

}

/**
 * Validates that a texture argument is a valid Three.js `Texture` or TSL `TextureNode`
 * and returns a base `TextureNode` plus the underlying `Texture` reference.
 *
 * @private
 * @param {any} tex - Texture or TextureNode input.
 * @param {string} caller - Diagnostic caller name.
 * @return {{baseTex: Node, rawTexture: ?Object}} Normalized base texture node and raw texture.
 */
function _resolveTextureInput( tex, caller ) {

	if ( tex && tex.isTextureNode === true ) {

		return { baseTex: tex, rawTexture: tex.value || null };

	}

	if ( tex && tex.isTexture === true ) {

		return { baseTex: texture( tex ), rawTexture: tex };

	}

	throw new Error( `HexTilingNode.${ caller }: Expected a valid THREE.Texture or TSL TextureNode.` );

}

/**
 * Ensures a Three.js `Texture` uses `RepeatWrapping` so rotated and offset hex cell UVs
 * wrap seamlessly across `[0, 1]` tile borders.
 *
 * @private
 * @param {?Object} tex - Three.js texture instance.
 */
function _ensureRepeatWrapping( tex ) {

	if ( ! tex || tex.isTexture !== true ) return;

	if ( tex.wrapS !== RepeatWrapping || tex.wrapT !== RepeatWrapping ) {

		tex.wrapS = RepeatWrapping;
		tex.wrapT = RepeatWrapping;
		tex.needsUpdate = true;

	}

}

/**
 * Selects a scalar channel (`r`, `g`, `b`, or `a`) from a sampled `vec4` node.
 *
 * @private
 * @param {Node<vec4>} sample - Sampled RGBA texture value.
 * @param {string} channel - Channel selector.
 * @return {Node<float>} Extracted channel node.
 */
function _selectChannel( sample, channel ) {

	if ( channel === 'g' ) return sample.g;
	if ( channel === 'b' ) return sample.b;
	if ( channel === 'a' ) return sample.a;
	return sample.r;

}

/**
 * Resolves a preset key case-insensitively against {@link HEX_TILING_PRESETS}.
 *
 * @private
 * @param {string} [presetName='ARCHITECTURAL_STONE'] - Requested preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolvePresetKey( presetName = 'ARCHITECTURAL_STONE' ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( 'HexTilingNode: Preset name must be a non-empty string.' );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! HEX_TILING_PRESETS[ key ] ) {

		const available = Object.keys( HEX_TILING_PRESETS ).join( ', ' );
		throw new Error( `HexTilingNode: Unknown hex-tiling preset "${ presetName }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Deterministic CPU fractional part matching WGSL `fract( x ) = x - floor( x )`.
 *
 * @private
 * @param {number} x - Real input.
 * @return {number} Fractional part in `[0, 1)`.
 */
function _fractCPU( x ) {

	return x - Math.floor( x );

}

/**
 * Deterministic CPU 2D-to-3D hash-without-sine numerically equivalent to `_hash23` in TSL.
 *
 * @private
 * @param {number} ix - Integer lattice X coordinate.
 * @param {number} iy - Integer lattice Y coordinate.
 * @return {Array<number>} Three pseudo-random scalars `[ hx, hy, hz ]` in `[0, 1)`.
 */
function _hash23CPU( ix, iy ) {

	let px = _fractCPU( ( ix + 17.13 ) * 0.1031 );
	let py = _fractCPU( ( iy + 31.71 ) * 0.1030 );
	let pz = _fractCPU( ( ix + iy + 53.19 ) * 0.0973 );

	const d = px * ( py + 33.33 ) + py * ( pz + 33.33 ) + pz * ( px + 33.33 );
	px += d;
	py += d;
	pz += d;

	return [
		_fractCPU( ( px + py ) * pz ),
		_fractCPU( ( px + pz ) * py ),
		_fractCPU( ( py + pz ) * px )
	];

}

/**
 * CPU `pow()`-free barycentric weight sharpening function matching `_sharpenWeight` in TSL.
 * Guarantees exact `g( 0 ) = 0` ($C^0$/$C^1$ seam-free continuity across triangle boundaries),
 * exact linear barycentric weights at `sharpness = 1.0`, and smooth Voronoi-like cell
 * sharpening for `sharpness > 1.0`.
 *
 * @private
 * @param {number} b - Raw barycentric weight in `[0, 1]`.
 * @param {number} sharpness - Blend sharpness clamped to `[1, 12]`.
 * @return {number} Sharpened non-negative weight.
 */
function _sharpenWeightCPU( b, sharpness ) {

	const s = Math.max( 1.0, Math.min( 12.0, sharpness ) );
	const quadMix = Math.min( s - 1.0, 1.0 );
	const expRate = Math.max( s - 2.0, 0.0 );
	const bc = Math.max( 0.0, Math.min( 1.0, b ) );
	const poly = 1.0 + ( bc - 1.0 ) * quadMix;
	return bc * poly * Math.exp( expRate * ( bc - 1.0 ) );

}

// -----------------------------------------------------------------------------
// Pure-TSL Mathematical Helpers (Zero pow() WGSL Hazards)
// -----------------------------------------------------------------------------

/**
 * NaN-safe 3D vector normalization with guaranteed unit fallback.
 *
 * @private
 * @param {Node<vec3>} v - Input vector.
 * @param {Node<vec3>} fallback - Unit fallback vector when input length is near zero.
 * @return {Node<vec3>} Normalized unit vector.
 */
const _safeNormalize3 = /*@__PURE__*/ Fn( ( [ v, fallback ] ) => {

	const lenSq = dot( v, v ).toConst();
	return select( lenSq.greaterThan( 1e-8 ), v.div( sqrt( max( lenSq, float( 1e-8 ) ) ) ), fallback );

}, { v: 'vec3', fallback: 'vec3', return: 'vec3' } );

/**
 * Deterministic 2D-to-3D hash-without-sine returning `[ offX, offY, rotRand ]` in `[0, 1)^3`.
 * Identical across GPU vendors and matches `_hash23CPU`.
 *
 * @private
 * @param {Node<vec2>} cellId - Integer triangular lattice vertex ID.
 * @return {Node<vec3>} Deterministic hash triple in `[0, 1)^3`.
 */
const _hash23 = /*@__PURE__*/ Fn( ( [ cellId ] ) => {

	const seeded = vec3(
		cellId.x.add( 17.13 ),
		cellId.y.add( 31.71 ),
		cellId.x.add( cellId.y ).add( 53.19 )
	);
	const p3 = fract( seeded.mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( p3, p3.yzx.add( vec3( 33.33 ) ) );
	p3.addAssign( vec3( d ) );
	return fract( vec3(
		p3.x.add( p3.y ).mul( p3.z ),
		p3.x.add( p3.z ).mul( p3.y ),
		p3.y.add( p3.z ).mul( p3.x )
	) );

}, { cellId: 'vec2', return: 'vec3' } );

/**
 * Deterministic 3D-to-1D hash-without-sine for seamless world-space macro tonal breakup.
 *
 * @private
 * @param {Node<vec3>} p - 3D integer cell coordinate.
 * @return {Node<float>} Deterministic scalar hash in `[0, 1)`.
 */
const _hash31 = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const q = fract( p.mul( vec3( 0.1031, 0.1030, 0.0973 ) ) ).toVar();
	const d = dot( q, q.yzx.add( vec3( 33.33 ) ) );
	q.addAssign( vec3( d ) );
	return fract( q.x.add( q.y ).mul( q.z ) );

}, { p: 'vec3', return: 'float' } );

/**
 * Smooth trilinear quintic 3D value noise in `[0, 1]` with zero `pow()` calls.
 *
 * @private
 * @param {Node<vec3>} p - 3D world-space sample position.
 * @return {Node<float>} Smooth noise value in `[0, 1]`.
 */
const _valueNoise3D = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const i = floor( p ).toConst();
	const f = fract( p ).toConst();
	const u = f.mul( f ).mul( f ).mul( f.mul( f.mul( 6.0 ).sub( 15.0 ) ).add( 10.0 ) ).toConst();

	const n000 = _hash31( i );
	const n100 = _hash31( i.add( vec3( 1.0, 0.0, 0.0 ) ) );
	const n010 = _hash31( i.add( vec3( 0.0, 1.0, 0.0 ) ) );
	const n110 = _hash31( i.add( vec3( 1.0, 1.0, 0.0 ) ) );
	const n001 = _hash31( i.add( vec3( 0.0, 0.0, 1.0 ) ) );
	const n101 = _hash31( i.add( vec3( 1.0, 0.0, 1.0 ) ) );
	const n011 = _hash31( i.add( vec3( 0.0, 1.0, 1.0 ) ) );
	const n111 = _hash31( i.add( vec3( 1.0, 1.0, 1.0 ) ) );

	const nx00 = mix( n000, n100, u.x );
	const nx10 = mix( n010, n110, u.x );
	const nx01 = mix( n001, n101, u.x );
	const nx11 = mix( n011, n111, u.x );

	const nxy0 = mix( nx00, nx10, u.y );
	const nxy1 = mix( nx01, nx11, u.y );

	return mix( nxy0, nxy1, u.z );

}, { p: 'vec3', return: 'float' } );

/**
 * Two-octave world-space 3D fBm for low-frequency architectural macro tonal variation.
 *
 * @private
 * @param {Node<vec3>} p - Scaled 3D world position.
 * @return {Node<float>} Normalized fBm noise in `[0, 1]`.
 */
const _macroFbm3D = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const n0 = _valueNoise3D( p );
	const n1 = _valueNoise3D( p.mul( 2.13 ).add( vec3( 17.3, 31.7, 11.9 ) ) );
	return n0.mul( 0.68 ).add( n1.mul( 0.32 ) );

}, { p: 'vec3', return: 'float' } );

/**
 * `pow()`-free barycentric weight sharpening function matching `_sharpenWeightCPU`.
 *
 * @private
 * @param {Node<float>} b - Raw barycentric weight in `[0, 1]`.
 * @param {Node<float>} sharpness - Blend sharpness clamped to `[1, 12]`.
 * @return {Node<float>} Sharpened non-negative weight.
 */
const _sharpenWeight = /*@__PURE__*/ Fn( ( [ b, sharpness ] ) => {

	const s = clamp( sharpness, float( 1.0 ), float( 12.0 ) );
	const quadMix = min( s.sub( 1.0 ), float( 1.0 ) );
	const expRate = max( s.sub( 2.0 ), float( 0.0 ) );
	const bc = clamp( b, float( 0.0 ), float( 1.0 ) );
	return bc.mul( mix( float( 1.0 ), bc, quadMix ) ).mul( exp( expRate.mul( bc.sub( 1.0 ) ) ) );

}, { b: 'float', sharpness: 'float', return: 'float' } );

/**
 * Applies a 2D counter-clockwise rotation `R( +theta )` using precomputed `cos` and `sin`.
 *
 * @private
 * @param {Node<vec2>} v - 2D vector or derivative.
 * @param {Node<float>} c - `cos( theta )`.
 * @param {Node<float>} s - `sin( theta )`.
 * @return {Node<vec2>} Rotated 2D vector.
 */
const _rot2D = /*@__PURE__*/ Fn( ( [ v, c, s ] ) => {

	return vec2(
		v.x.mul( c ).sub( v.y.mul( s ) ),
		v.x.mul( s ).add( v.y.mul( c ) )
	);

}, { v: 'vec2', c: 'float', s: 'float', return: 'vec2' } );

/**
 * Applies the inverse 2D rotation `R( -theta )` to counter-rotate tangent-space normal XY vectors
 * so normal map lighting orientation remains physically invariant under random hex cell rotations.
 *
 * @private
 * @param {Node<vec2>} v - Tangent-space normal XY vector.
 * @param {Node<float>} c - `cos( theta )`.
 * @param {Node<float>} s - `sin( theta )`.
 * @return {Node<vec2>} Counter-rotated XY normal vector.
 */
const _invRot2D = /*@__PURE__*/ Fn( ( [ v, c, s ] ) => {

	return vec2(
		v.x.mul( c ).add( v.y.mul( s ) ),
		v.y.mul( c ).sub( v.x.mul( s ) )
	);

}, { v: 'vec2', c: 'float', s: 'float', return: 'vec2' } );

/**
 * Projects `positionViewDirection` onto the view-space tangent frame `( T, B, N )`
 * for Parallax Occlusion Mapping.
 *
 * Inlined (no explicit WGSL function layout) so fragment varyings and screen-space
 * derivatives remain cleanly in scope. Automatically uses the unperturbed geometric
 * view normal (`normalViewGeometry`) when `material.normalNode` is present so POM UV
 * computation never creates a cyclic dependency with `material.normalNode`, and falls
 * back gracefully in camera-less standalone shader snippet compiles.
 *
 * @private
 * @param {Node<vec2>} uvIn - Base UV coordinate node used for dynamic cotangent frame derivation.
 * @return {Node<vec3>} View direction in tangent space `( dot(V,T), dot(V,B), dot(V,N) )`.
 */
const _computeViewTangentDir = /*@__PURE__*/ Fn( ( [ uvIn ], builder ) => {

	if ( builder && builder.camera && builder.context && typeof builder.context.setupPositionView === 'function' ) {

		const viewDir = positionViewDirection.toConst();
		const hasCustomNormalNode = Boolean( builder.material && builder.material.normalNode !== null );

		if ( ! hasCustomNormalNode ) {

			const T = tangentView;
			const B = bitangentView;
			const N = normalView;

			return vec3( dot( viewDir, T ), dot( viewDir, B ), dot( viewDir, N ) );

		}

		let geomN = normalViewGeometry;

		if ( builder.material && builder.isFlatShading() !== true ) {

			geomN = negateOnBackSide( geomN );

		}

		geomN = _safeNormalize3( geomN, vec3( 0.0, 0.0, 1.0 ) ).toConst();

		if ( builder.geometry && builder.geometry.hasAttribute( 'tangent' ) ) {

			const geomT = _safeNormalize3( tangentView, vec3( 1.0, 0.0, 0.0 ) ).toConst();
			const geomB = _safeNormalize3( cross( geomN, geomT ).mul( tangentGeometry.w ), vec3( 0.0, 1.0, 0.0 ) ).toConst();

			return vec3( dot( viewDir, geomT ), dot( viewDir, geomB ), dot( viewDir, geomN ) );

		}

		// Dynamic cotangent frame (Schuler / Mikkelsen) from screen-space view-position & UV derivatives
		const dp1 = dFdx( positionView ).toConst();
		const dp2 = dFdy( positionView ).toConst();
		const duv1 = dFdx( uvIn ).toConst();
		const duv2 = dFdy( uvIn ).toConst();

		const dp2perp = cross( dp2, geomN ).toConst();
		const dp1perp = cross( geomN, dp1 ).toConst();

		const rawT = dp2perp.mul( duv1.x ).add( dp1perp.mul( duv2.x ) ).toConst();
		const rawB = dp2perp.mul( duv1.y ).add( dp1perp.mul( duv2.y ) ).toConst();

		const maxDot = max( dot( rawT, rawT ), dot( rawB, rawB ) ).toConst();
		const invMax = select(
			maxDot.greaterThan( float( 1e-12 ) ),
			float( 1.0 ).div( sqrt( max( maxDot, float( 1e-12 ) ) ) ),
			float( 0.0 )
		).toConst();

		const geomT = rawT.mul( invMax ).toConst();
		const geomB = rawB.mul( invMax ).toConst();

		return vec3( dot( viewDir, geomT ), dot( viewDir, geomB ), dot( viewDir, geomN ) );

	}

	// Safe fallback for camera-less standalone snippet compilation
	return vec3( 0.0, 0.0, 1.0 );

} );

/**
 * Evaluates Mikkelsen's equilateral triangular/hexagonal simplex lattice decomposition
 * in WebGPU TSL, producing 3 deterministic rotated/offset cell UVs, sharpened normalized
 * barycentric weights, and the Heitz-Neyret variance renormalization factor.
 *
 * @private
 * @param {Node<vec2>} scaledUV - Pre-scaled 2D UV coordinate node.
 * @param {Node<float>} rotStrengthNode - Per-cell rotation strength in `[0, 1]`.
 * @param {Node<float>} blendSharpnessNode - Barycentric blend sharpness in `[1, 12]`.
 * @return {Object} Lattice decomposition nodes `{ p, w1, w2, w3, invNorm, c1, c2, c3 }`.
 */
function _buildHexLatticeTSL( scaledUV, rotStrengthNode, blendSharpnessNode ) {

	const p = vec2( scaledUV ).toConst();
	const sx = p.x.sub( p.y.mul( _INV_SQRT3 ) );
	const sy = p.y.mul( _TWO_INV_SQRT3 );
	const skewed = vec2( sx, sy ).toConst();

	const baseId = floor( skewed ).toConst();
	const f = fract( skewed ).toConst();
	const fz = float( 1.0 ).sub( f.x ).sub( f.y ).toConst();
	const isLower = fz.greaterThan( float( 0.0 ) ).toConst();

	const v1 = select( isLower, baseId, baseId.add( vec2( 1.0, 1.0 ) ) ).toConst();
	const v2 = baseId.add( vec2( 1.0, 0.0 ) ).toConst();
	const v3 = baseId.add( vec2( 0.0, 1.0 ) ).toConst();

	const b1 = select( isLower, fz, fz.negate() ).toConst();
	const b2 = select( isLower, f.x, float( 1.0 ).sub( f.y ) ).toConst();
	const b3 = select( isLower, f.y, float( 1.0 ).sub( f.x ) ).toConst();

	const r1 = _sharpenWeight( b1, blendSharpnessNode );
	const r2 = _sharpenWeight( b2, blendSharpnessNode );
	const r3 = _sharpenWeight( b3, blendSharpnessNode );
	const wSum = max( r1.add( r2 ).add( r3 ), float( 1e-6 ) ).toConst();

	const w1 = r1.div( wSum ).toConst();
	const w2 = r2.div( wSum ).toConst();
	const w3 = r3.div( wSum ).toConst();

	const wSqSum = max( w1.mul( w1 ).add( w2.mul( w2 ) ).add( w3.mul( w3 ) ), float( 1e-6 ) );
	const invNorm = float( 1.0 ).div( sqrt( wSqSum ) ).toConst();

	const clampedRot = clamp( rotStrengthNode, float( 0.0 ), float( 1.0 ) ).toConst();
	const angleScale = clampedRot.mul( _TWO_PI ).toConst();

	const buildCell = ( vertexId ) => {

		const h = _hash23( vertexId ).toConst();
		const angle = h.z.sub( 0.5 ).mul( angleScale ).toConst();
		const c = cos( angle ).toConst();
		const s = sin( angle ).toConst();
		const center = vec2( vertexId.x.add( vertexId.y.mul( 0.5 ) ), vertexId.y.mul( _HALF_SQRT3 ) );
		const local = p.sub( center );
		const cellUV = _rot2D( local, c, s ).add( h.xy ).toConst();
		return { cellUV, c, s, angle };

	};

	const c1 = buildCell( v1 );
	const c2 = buildCell( v2 );
	const c3 = buildCell( v3 );

	return { p, w1, w2, w3, invNorm, c1, c2, c3 };

}

/**
 * Checks whether a texture can be safely sampled via coarse mipmap level for automatic
 * global texture mean estimation.
 *
 * @private
 * @param {?Object} rawTexture - Underlying Three.js `Texture`.
 * @return {boolean} `true` if mipmapped & linearly filterable.
 */
function _canUseMipMean( rawTexture ) {

	if ( ! rawTexture || rawTexture.isTexture !== true ) return false;

	return rawTexture.generateMipmaps !== false &&
		rawTexture.minFilter !== NearestFilter &&
		rawTexture.magFilter !== NearestFilter;

}

// -----------------------------------------------------------------------------
// Public Exports
// -----------------------------------------------------------------------------

/**
 * Deeply frozen catalog of artist-calibrated stochastic hex-tiling and Parallax Occlusion
 * Mapping presets spanning architectural stone, organic terrain, directional wood planks,
 * industrial metal, and fine architectural plaster.
 *
 * Each preset specifies:
 * `{ scale, rotStrength, contrastBoost, blendSharpness, macroBreakupStrength, macroScale, pomScale, pomSteps }`.
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const HEX_TILING_PRESETS = /*@__PURE__*/ _deepFreeze( {

	ARCHITECTURAL_STONE: {
		name: 'ARCHITECTURAL_STONE',
		label: 'Architectural Stone & Masonry',
		scale: 2.0,
		rotStrength: 0.25,
		contrastBoost: 0.85,
		blendSharpness: 4.0,
		macroBreakupStrength: 0.16,
		macroScale: 0.22,
		pomScale: 0.032,
		pomSteps: 12
	},

	ORGANIC_TERRAIN: {
		name: 'ORGANIC_TERRAIN',
		label: 'Organic Terrain & Soil',
		scale: 3.0,
		rotStrength: 1.0,
		contrastBoost: 0.90,
		blendSharpness: 3.5,
		macroBreakupStrength: 0.24,
		macroScale: 0.14,
		pomScale: 0.025,
		pomSteps: 10
	},

	WOOD_PLANKS_SUBTLE: {
		name: 'WOOD_PLANKS_SUBTLE',
		label: 'Subtle Directional Wood Planks',
		scale: 1.5,
		rotStrength: 0.03,
		contrastBoost: 0.75,
		blendSharpness: 5.0,
		macroBreakupStrength: 0.12,
		macroScale: 0.28,
		pomScale: 0.015,
		pomSteps: 8
	},

	INDUSTRIAL_METAL: {
		name: 'INDUSTRIAL_METAL',
		label: 'Industrial Weathered Metal',
		scale: 2.5,
		rotStrength: 0.35,
		contrastBoost: 0.80,
		blendSharpness: 4.5,
		macroBreakupStrength: 0.18,
		macroScale: 0.30,
		pomScale: 0.018,
		pomSteps: 8
	},

	FINE_PLASTER: {
		name: 'FINE_PLASTER',
		label: 'Fine Architectural Plaster',
		scale: 2.2,
		rotStrength: 0.85,
		contrastBoost: 0.70,
		blendSharpness: 3.0,
		macroBreakupStrength: 0.15,
		macroScale: 0.18,
		pomScale: 0.012,
		pomSteps: 8
	}

} );

/**
 * Pure-JS mathematical reference implementation of Morten Mikkelsen's (2022)
 * triangular/hexagonal simplex lattice decomposition and Heitz & Neyret's (2018)
 * histogram-preserving variance renormalization factor.
 *
 * Numerically identical to the WebGPU TSL implementation in {@link hexTileTextureNode}
 * and {@link hexTileNormalNode}.
 *
 * @param {number} u - Horizontal UV coordinate.
 * @param {number} v - Vertical UV coordinate.
 * @param {Object} [options={}] - Lattice evaluation options.
 * @param {string} [options.preset] - Optional preset key from {@link HEX_TILING_PRESETS}.
 * @param {number} [options.scale=1.0] - UV tiling scale factor.
 * @param {number} [options.rotStrength=1.0] - Per-cell stochastic rotation factor in `[0, 1]`.
 * @param {number} [options.blendSharpness=4.0] - Blend sharpening exponent control in `[1, 12]`.
 * @return {{
 *   v1: Array<number>,
 *   v2: Array<number>,
 *   v3: Array<number>,
 *   w1: number,
 *   w2: number,
 *   w3: number,
 *   uv1: Array<number>,
 *   uv2: Array<number>,
 *   uv3: Array<number>,
 *   rot1: number,
 *   rot2: number,
 *   rot3: number,
 *   invNorm: number
 * }} Simplex vertices, normalized barycentric weights, rotated cell UVs, cell angles (radians), and variance renormalization factor.
 */
export function evaluateHexLatticeCPU( u, v, options = {} ) {

	const opts = options || {};
	const preset = opts.preset !== undefined ? HEX_TILING_PRESETS[ _resolvePresetKey( opts.preset ) ] : null;

	const rawScale = opts.scale !== undefined ? Number( opts.scale ) : ( preset ? preset.scale : 1.0 );
	const scale = Number.isFinite( rawScale ) ? Math.max( rawScale, 1e-4 ) : 1.0;

	const rawRot = opts.rotStrength !== undefined ? Number( opts.rotStrength ) : ( preset ? preset.rotStrength : 1.0 );
	const rotStrength = Math.max( 0.0, Math.min( 1.0, Number.isFinite( rawRot ) ? rawRot : 1.0 ) );

	const rawSharp = opts.blendSharpness !== undefined ? Number( opts.blendSharpness ) : ( preset ? preset.blendSharpness : 4.0 );
	const blendSharpness = Math.max( 1.0, Math.min( 12.0, Number.isFinite( rawSharp ) ? rawSharp : 4.0 ) );

	const px = u * scale;
	const py = v * scale;

	// Inverse equilateral lattice matrix: [ 1, -1/sqrt(3) ; 0, 2/sqrt(3) ]
	const sx = px - _INV_SQRT3 * py;
	const sy = _TWO_INV_SQRT3 * py;

	const ix = Math.floor( sx );
	const iy = Math.floor( sy );
	const fx = sx - ix;
	const fy = sy - iy;
	const fz = 1.0 - fx - fy;

	let v1;
	let b1;
	let b2;
	let b3;

	const v2 = [ ix + 1, iy ];
	const v3 = [ ix, iy + 1 ];

	if ( fz > 0.0 ) {

		v1 = [ ix, iy ];
		b1 = fz;
		b2 = fx;
		b3 = fy;

	} else {

		v1 = [ ix + 1, iy + 1 ];
		b1 = - fz;
		b2 = 1.0 - fy;
		b3 = 1.0 - fx;

	}

	const r1 = _sharpenWeightCPU( b1, blendSharpness );
	const r2 = _sharpenWeightCPU( b2, blendSharpness );
	const r3 = _sharpenWeightCPU( b3, blendSharpness );
	const wSum = Math.max( r1 + r2 + r3, 1e-12 );

	const w1 = r1 / wSum;
	const w2 = r2 / wSum;
	const w3 = r3 / wSum;

	const invNorm = 1.0 / Math.sqrt( Math.max( w1 * w1 + w2 * w2 + w3 * w3, 1e-12 ) );

	const evalCell = ( vertex ) => {

		const [ hx, hy, hz ] = _hash23CPU( vertex[ 0 ], vertex[ 1 ] );
		const angle = ( hz - 0.5 ) * _TWO_PI * rotStrength;
		const c = Math.cos( angle );
		const s = Math.sin( angle );
		const cx = vertex[ 0 ] + 0.5 * vertex[ 1 ];
		const cy = _HALF_SQRT3 * vertex[ 1 ];
		const lx = px - cx;
		const ly = py - cy;
		const cellUV = [
			c * lx - s * ly + hx,
			s * lx + c * ly + hy
		];
		return { cellUV, angle };

	};

	const c1 = evalCell( v1 );
	const c2 = evalCell( v2 );
	const c3 = evalCell( v3 );

	return {
		v1,
		v2,
		v3,
		w1,
		w2,
		w3,
		uv1: c1.cellUV,
		uv2: c2.cellUV,
		uv3: c3.cellUV,
		rot1: c1.angle,
		rot2: c2.angle,
		rot3: c3.angle,
		invNorm
	};

}

/**
 * Pure WebGPU TSL node implementing Morten Mikkelsen's (2022) Stochastic Hex-Tiling
 * with Heitz & Neyret (2018) histogram-preserving variance renormalization:
 *
 * `mean + ( weightedSample - mean ) * mix( 1.0, 1.0 / sqrt( w1^2 + w2^2 + w3^2 ), contrastBoost )`
 *
 * Uses explicit analytically rotated screen-space UV gradients (`textureSampleGrad`)
 * to prevent mipmap seam artifacts across hex triangle edges.
 *
 * @tsl
 * @function
 * @param {(Texture|TextureNode)} tex - Source 2D texture or TSL TextureNode.
 * @param {(Node<vec2>|Object|null)} [uvNode=null] - UV coordinate node (defaults to `uv()`, or accepts options object).
 * @param {Object} [options={}] - Hex-tiling configuration.
 * @param {string} [options.preset] - Optional preset key from {@link HEX_TILING_PRESETS}.
 * @param {(number|Node<float>)} [options.scale=1.0] - UV tiling scale factor.
 * @param {(number|Node<float>)} [options.rotStrength=1.0] - Per-cell rotation strength in `[0, 1]`.
 * @param {(number|Node<float>)} [options.contrastBoost=0.85] - Variance-preservation contrast boost in `[0, 1]`.
 * @param {(number|Node<float>)} [options.blendSharpness=4.0] - Barycentric transition sharpness in `[1, 12]`.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.mean] - Optional explicit texture mean RGB for variance preservation.
 * @param {(number|string|Color|Array<number>|Node<vec3>)} [options.meanColor] - Alias for `options.mean`.
 * @param {boolean} [options.clampOutput=true] - Clamp output RGB to `[0, 1]` for energy-conserving PBR maps.
 * @param {Node<vec2>} [options.ddxNode] - Optional precomputed screen-space `dFdx` of scaled UV.
 * @param {Node<vec2>} [options.ddyNode] - Optional precomputed screen-space `dFdy` of scaled UV.
 * @return {Node<vec4>} Histogram-preserved hex-tiled RGBA color node with `.uniforms` attached.
 */
export function hexTileTextureNode( tex, uvNode = null, options = undefined ) {

	const { baseTex, rawTexture } = _resolveTextureInput( tex, 'hexTileTextureNode' );

	let resolvedUV = uvNode;
	let opts = options;

	if ( uvNode && ! uvNode.isNode && typeof uvNode === 'object' && options === undefined ) {

		opts = uvNode;
		resolvedUV = null;

	}

	opts = opts || {};

	const preset = opts.preset !== undefined ? HEX_TILING_PRESETS[ _resolvePresetKey( opts.preset ) ] : null;
	const scaleNode = _toFloatUniform( opts.scale, preset ? preset.scale : 1.0 );
	const rotStrengthNode = _toFloatUniform( opts.rotStrength, preset ? preset.rotStrength : 1.0 );
	const contrastBoostNode = _toFloatUniform( opts.contrastBoost, preset ? preset.contrastBoost : 0.85 );
	const blendSharpnessNode = _toFloatUniform( opts.blendSharpness, preset ? preset.blendSharpness : 4.0 );
	const clampOutput = opts.clampOutput !== undefined ? Boolean( opts.clampOutput ) : true;

	const inputUV = ( resolvedUV && resolvedUV.isNode ) ? vec2( resolvedUV ) : uv();
	const scaledUV = inputUV.mul( max( scaleNode, float( 1e-4 ) ) );

	const { p, w1, w2, w3, invNorm, c1, c2, c3 } = _buildHexLatticeTSL(
		scaledUV,
		rotStrengthNode,
		blendSharpnessNode
	);

	const ddxP = ( opts.ddxNode && opts.ddxNode.isNode ) ? vec2( opts.ddxNode ).toConst() : dFdx( p ).toConst();
	const ddyP = ( opts.ddyNode && opts.ddyNode.isNode ) ? vec2( opts.ddyNode ).toConst() : dFdy( p ).toConst();

	const s1 = baseTex.sample( c1.cellUV ).grad( _rot2D( ddxP, c1.c, c1.s ), _rot2D( ddyP, c1.c, c1.s ) );
	const s2 = baseTex.sample( c2.cellUV ).grad( _rot2D( ddxP, c2.c, c2.s ), _rot2D( ddyP, c2.c, c2.s ) );
	const s3 = baseTex.sample( c3.cellUV ).grad( _rot2D( ddxP, c3.c, c3.s ), _rot2D( ddyP, c3.c, c3.s ) );

	const blended = s1.mul( w1 ).add( s2.mul( w2 ) ).add( s3.mul( w3 ) ).toConst();

	let meanRGB;

	if ( opts.mean !== undefined || opts.meanColor !== undefined ) {

		meanRGB = _toMeanVec3Node( opts.mean !== undefined ? opts.mean : opts.meanColor, 0.5 );

	} else if ( _canUseMipMean( rawTexture ) ) {

		// Coarsest mipmap tap gives the exact global texture mean for variance preservation
		meanRGB = baseTex.sample( vec2( 0.5, 0.5 ) ).level( float( 10.0 ) ).rgb;

	} else {

		meanRGB = vec3( 0.5, 0.5, 0.5 );

	}

	const gain = mix( float( 1.0 ), invNorm, clamp( contrastBoostNode, float( 0.0 ), float( 1.0 ) ) );
	const preservedRGB = meanRGB.add( blended.rgb.sub( meanRGB ).mul( gain ) );
	const finalRGB = clampOutput
		? clamp( preservedRGB, vec3( 0.0 ), vec3( 1.0 ) )
		: max( preservedRGB, vec3( 0.0 ) );

	const resultNode = vec4( finalRGB, clamp( blended.a, float( 0.0 ), float( 1.0 ) ) );
	resultNode.uniforms = {
		scale: scaleNode,
		rotStrength: rotStrengthNode,
		contrastBoost: contrastBoostNode,
		blendSharpness: blendSharpnessNode
	};

	return resultNode;

}

/**
 * Pure WebGPU TSL stochastic hex-tiling normal map sampler with physically accurate
 * per-cell tangent-space counter-rotation.
 *
 * Samples the tangent-space normal map across all 3 hex lattice cells using analytically
 * rotated gradients (`textureSampleGrad`), unpacks each normal to `[-1, 1]^3`,
 * **counter-rotates each cell's XY normal vector by `-cellAngle`** so lighting response
 * remains physically consistent under arbitrary cell rotations, blends with Heitz-Neyret
 * variance preservation, and re-normalizes cleanly.
 *
 * @tsl
 * @function
 * @param {(Texture|TextureNode)} normalTex - Tangent-space normal map texture or TextureNode.
 * @param {(Node<vec2>|Object|null)} [uvNode=null] - UV coordinate node (defaults to `uv()`, or accepts options object).
 * @param {Object} [options={}] - Hex-tiled normal configuration.
 * @param {string} [options.preset] - Optional preset key from {@link HEX_TILING_PRESETS}.
 * @param {(number|Node<float>)} [options.scale=1.0] - UV tiling scale factor.
 * @param {(number|Node<float>)} [options.rotStrength=1.0] - Per-cell rotation strength in `[0, 1]`.
 * @param {(number|Node<float>)} [options.contrastBoost=0.85] - Variance-preservation contrast boost in `[0, 1]`.
 * @param {(number|Node<float>)} [options.blendSharpness=4.0] - Barycentric transition sharpness in `[1, 12]`.
 * @param {(number|Vector2|Array<number>|Node<vec2>)} [options.normalScale] - Optional XY normal strength scale.
 * @param {('tangent'|'encoded'|'view')} [options.space='tangent'] - Output normal representation:
 *   `'tangent'` returns a unit tangent-space `vec3` in `[-1, 1]^3`;
 *   `'encoded'` returns `[0, 1]^3` tangent-space map encoding ready for `normalMap(...)`;
 *   `'view'` returns a view-space shading normal via `normalMap(...)`.
 * @param {Node<vec2>} [options.ddxNode] - Optional precomputed screen-space `dFdx` of scaled UV.
 * @param {Node<vec2>} [options.ddyNode] - Optional precomputed screen-space `dFdy` of scaled UV.
 * @return {Node<vec3>} Re-normalized hex-tiled normal node with `.uniforms` attached.
 */
export function hexTileNormalNode( normalTex, uvNode = null, options = undefined ) {

	const { baseTex } = _resolveTextureInput( normalTex, 'hexTileNormalNode' );

	let resolvedUV = uvNode;
	let opts = options;

	if ( uvNode && ! uvNode.isNode && typeof uvNode === 'object' && options === undefined ) {

		opts = uvNode;
		resolvedUV = null;

	}

	opts = opts || {};

	const preset = opts.preset !== undefined ? HEX_TILING_PRESETS[ _resolvePresetKey( opts.preset ) ] : null;
	const scaleNode = _toFloatUniform( opts.scale, preset ? preset.scale : 1.0 );
	const rotStrengthNode = _toFloatUniform( opts.rotStrength, preset ? preset.rotStrength : 1.0 );
	const contrastBoostNode = _toFloatUniform( opts.contrastBoost, preset ? preset.contrastBoost : 0.85 );
	const blendSharpnessNode = _toFloatUniform( opts.blendSharpness, preset ? preset.blendSharpness : 4.0 );
	const space = opts.space !== undefined ? opts.space : 'tangent';

	const inputUV = ( resolvedUV && resolvedUV.isNode ) ? vec2( resolvedUV ) : uv();
	const scaledUV = inputUV.mul( max( scaleNode, float( 1e-4 ) ) );

	const { p, w1, w2, w3, invNorm, c1, c2, c3 } = _buildHexLatticeTSL(
		scaledUV,
		rotStrengthNode,
		blendSharpnessNode
	);

	const ddxP = ( opts.ddxNode && opts.ddxNode.isNode ) ? vec2( opts.ddxNode ).toConst() : dFdx( p ).toConst();
	const ddyP = ( opts.ddyNode && opts.ddyNode.isNode ) ? vec2( opts.ddyNode ).toConst() : dFdy( p ).toConst();

	const sampleAndUnrotate = ( cell ) => {

		const raw = baseTex.sample( cell.cellUV ).grad(
			_rot2D( ddxP, cell.c, cell.s ),
			_rot2D( ddyP, cell.c, cell.s )
		).xyz;
		const unpacked = raw.mul( 2.0 ).sub( 1.0 ).toConst();
		const rotXY = _invRot2D( unpacked.xy, cell.c, cell.s );
		return vec3( rotXY, max( unpacked.z, float( 0.01 ) ) );

	};

	const n1 = sampleAndUnrotate( c1 ).toConst();
	const n2 = sampleAndUnrotate( c2 ).toConst();
	const n3 = sampleAndUnrotate( c3 ).toConst();

	// Mean tangent-space slope is (0, 0), so variance preservation scales blended XY by gain
	const gain = mix( float( 1.0 ), invNorm, clamp( contrastBoostNode, float( 0.0 ), float( 1.0 ) ) );
	let blendedXY = n1.xy.mul( w1 ).add( n2.xy.mul( w2 ) ).add( n3.xy.mul( w3 ) ).mul( gain );
	const blendedZ = max( n1.z.mul( w1 ).add( n2.z.mul( w2 ) ).add( n3.z.mul( w3 ) ), float( 0.01 ) );

	if ( opts.normalScale !== undefined ) {

		const normalScaleNode = _toVec2Uniform( opts.normalScale, 1.0, 1.0 );
		blendedXY = blendedXY.mul( normalScaleNode );

	}

	const unitTangentNormal = _safeNormalize3( vec3( blendedXY, blendedZ ), vec3( 0.0, 0.0, 1.0 ) );

	let resultNode;

	if ( space === 'encoded' ) {

		resultNode = unitTangentNormal.mul( 0.5 ).add( 0.5 );

	} else if ( space === 'view' ) {

		resultNode = normalMap( unitTangentNormal.mul( 0.5 ).add( 0.5 ) );

	} else {

		resultNode = unitTangentNormal;

	}

	resultNode.uniforms = {
		scale: scaleNode,
		rotStrength: rotStrengthNode,
		contrastBoost: contrastBoostNode,
		blendSharpness: blendSharpnessNode
	};

	return resultNode;

}

/**
 * Pure WebGPU TSL Parallax Occlusion Mapping (POM) UV displacement node.
 *
 * Projects `positionViewDirection` into tangent space (`tangentView` / `bitangentView` /
 * `normalView`, or unperturbed geometric TBN when feeding `material.normalNode`), ray-marches
 * across the height map using uniform-safe `textureSampleGrad` fetches inside a fixed-step
 * loop, and performs secant linear-intersection height refinement to produce crisp 3D surface
 * relief on brick, stone, masonry, and concrete height maps.
 *
 * @tsl
 * @function
 * @param {(Texture|TextureNode)} heightTex - Grayscale height map (`1.0` = peak, `0.0` = recessed depth).
 * @param {(Node<vec2>|Object|null)} [uvNode=null] - Base UV coordinate node (defaults to `uv()`, or accepts options object).
 * @param {Object} [options={}] - Parallax Occlusion Mapping configuration.
 * @param {(number|Node<float>)} [options.scale=0.025] - Relief depth scale in UV units.
 * @param {number} [options.steps=10] - Ray-march step count (integer clamped to `2..32`).
 * @param {('r'|'g'|'b'|'a')} [options.heightChannel='r'] - Texture channel containing height values.
 * @param {boolean} [options.invertHeight=false] - Set `true` when supplying a depth map (`0` = top, `1` = deep).
 * @return {Node<vec2>} Parallax-displaced UV coordinate node with `.uniforms` attached.
 */
export function parallaxOcclusionUVNode( heightTex, uvNode = null, options = undefined ) {

	const { baseTex } = _resolveTextureInput( heightTex, 'parallaxOcclusionUVNode' );

	let resolvedUV = uvNode;
	let opts = options;

	if ( uvNode && ! uvNode.isNode && typeof uvNode === 'object' && options === undefined ) {

		opts = uvNode;
		resolvedUV = null;

	}

	opts = opts || {};

	const scaleNode = _toFloatUniform( opts.scale, 0.025 );
	const rawSteps = opts.steps !== undefined ? Number( opts.steps ) : 10;
	const steps = Math.max( 2, Math.min( 32, Math.floor( Number.isFinite( rawSteps ) ? rawSteps : 10 ) ) );
	const channel = opts.heightChannel || 'r';
	const invertHeight = Boolean( opts.invertHeight );

	const baseUV = ( resolvedUV && resolvedUV.isNode ) ? vec2( resolvedUV ) : uv();

	const displacedUV = Fn( () => {

		const startUV = vec2( baseUV ).toConst();
		const ddxUV = dFdx( startUV ).toConst();
		const ddyUV = dFdy( startUV ).toConst();

		const viewTS = _computeViewTangentDir( startUV ).toConst();
		const absViewZ = abs( viewTS.z ).toConst();
		const safeViewZ = max( absViewZ, float( 0.2 ) );
		const grazingFade = smoothstep( float( 0.05 ), float( 0.30 ), absViewZ );
		const safeScale = max( scaleNode, float( 0.0 ) );

		const parallaxOffset = viewTS.xy.div( safeViewZ ).mul( safeScale ).mul( grazingFade ).toConst();
		const layerStep = float( 1.0 / steps );
		const deltaUV = parallaxOffset.mul( layerStep ).toConst();

		const sampleSurfaceDepth = ( sampleCoord ) => {

			const rawH = _selectChannel( baseTex.sample( sampleCoord ).grad( ddxUV, ddyUV ), channel );
			const h = clamp( rawH, float( 0.0 ), float( 1.0 ) );
			return invertHeight ? h : float( 1.0 ).sub( h );

		};

		const currUV = vec2( startUV ).toVar();
		const prevUV = vec2( startUV ).toVar();
		const currLayerDepth = float( 0.0 ).toVar();
		const prevLayerDepth = float( 0.0 ).toVar();
		const currSurfaceDepth = sampleSurfaceDepth( startUV ).toVar();
		const prevSurfaceDepth = float( currSurfaceDepth ).toVar();
		const hit = bool( currLayerDepth.greaterThanEqual( currSurfaceDepth ) ).toVar();

		Loop( steps, () => {

			If( hit.not(), () => {

				prevUV.assign( currUV );
				prevLayerDepth.assign( currLayerDepth );
				prevSurfaceDepth.assign( currSurfaceDepth );

				currUV.subAssign( deltaUV );
				currLayerDepth.addAssign( layerStep );
				currSurfaceDepth.assign( sampleSurfaceDepth( currUV ) );

				If( currLayerDepth.greaterThanEqual( currSurfaceDepth ), () => {

					hit.assign( true );

				} );

			} );

		} );

		// Linear-intersection height refinement between pre-hit and post-hit steps
		const beforeErr = prevSurfaceDepth.sub( prevLayerDepth );
		const afterErr = currSurfaceDepth.sub( currLayerDepth );
		const denom = beforeErr.sub( afterErr );
		const validDenom = abs( denom ).greaterThan( float( 1e-5 ) );
		const safeDenom = select( validDenom, denom, float( 1.0 ) );
		const weight = select( validDenom, clamp( beforeErr.div( safeDenom ), float( 0.0 ), float( 1.0 ) ), float( 1.0 ) );

		return mix( prevUV, currUV, weight );

	} )();

	displacedUV.uniforms = {
		scale: scaleNode
	};

	return displacedUV;

}

/**
 * One-call stochastic hex-tiling + Parallax Occlusion Mapping upgrade for any
 * `MeshStandardNodeMaterial` or `MeshPhysicalNodeMaterial`.
 *
 * Wires:
 * - Hex-tiled `map` (albedo) with subtle world-space 3D fBm macro tonal breakup so
 *   expansive walls and terrains never look artificially uniform.
 * - Hex-tiled `normalMap` with physically accurate per-cell tangent-space counter-rotation.
 * - Hex-tiled `roughnessMap` with multi-scale world-space roughness imperfection breakup
 *   clamped to `[0.06, 0.92]`.
 * - Hex-tiled `aoMap` respecting `material.aoMapIntensity`.
 * - Optional `heightMap` Parallax Occlusion Mapping UV displacement shared across all maps.
 *
 * Exposes live uniforms on `material.userData.hexTilingUniforms`:
 * `{ scale, rotStrength, contrastBoost, macroBreakup, pomScale, blendSharpness, macroScale }`.
 *
 * @param {NodeMaterial} material - Target `MeshStandardNodeMaterial` or `MeshPhysicalNodeMaterial`.
 * @param {Object} [maps={}] - Optional PBR texture overrides (falls back to existing properties on `material`).
 * @param {Texture} [maps.map] - Albedo/baseColor texture.
 * @param {Texture} [maps.normalMap] - Tangent-space normal map texture.
 * @param {Texture} [maps.roughnessMap] - Roughness map texture (green channel).
 * @param {Texture} [maps.aoMap] - Ambient occlusion map texture (red channel).
 * @param {Texture} [maps.heightMap] - Optional grayscale height map for Parallax Occlusion Mapping.
 * @param {(Object|string)} [options={}] - Configuration object or preset key from {@link HEX_TILING_PRESETS}.
 * @param {Object} [presetOverrides] - Optional overrides when `options` is a preset name string.
 * @return {NodeMaterial} The upgraded material (same instance).
 */
export function applyHexTilingToNodeMaterial( material, maps = {}, options = {}, presetOverrides = undefined ) {

	if ( ! material || typeof material !== 'object' || material.isNodeMaterial !== true ) {

		throw new Error( 'HexTilingNode.applyHexTilingToNodeMaterial: Expected a valid Three.js NodeMaterial (e.g. MeshStandardNodeMaterial or MeshPhysicalNodeMaterial).' );

	}

	let opts;

	if ( typeof options === 'string' ) {

		opts = Object.assign( {}, presetOverrides || {}, { preset: options } );

	} else {

		opts = options || {};

	}

	const presetKey = _resolvePresetKey( opts.preset !== undefined ? opts.preset : 'ARCHITECTURAL_STONE' );
	const preset = HEX_TILING_PRESETS[ presetKey ];

	const srcMaps = maps || {};
	const colorTex = srcMaps.map !== undefined ? srcMaps.map : material.map;
	const normalTex = srcMaps.normalMap !== undefined ? srcMaps.normalMap : material.normalMap;
	const roughnessTex = srcMaps.roughnessMap !== undefined ? srcMaps.roughnessMap : material.roughnessMap;
	const aoTex = srcMaps.aoMap !== undefined ? srcMaps.aoMap : material.aoMap;
	const heightTex = srcMaps.heightMap !== undefined ? srcMaps.heightMap : ( srcMaps.displacementMap !== undefined ? srcMaps.displacementMap : material.displacementMap );

	const autoRepeat = opts.autoRepeat !== undefined ? Boolean( opts.autoRepeat ) : true;

	if ( autoRepeat ) {

		_ensureRepeatWrapping( colorTex );
		_ensureRepeatWrapping( normalTex );
		_ensureRepeatWrapping( roughnessTex );
		_ensureRepeatWrapping( aoTex );
		_ensureRepeatWrapping( heightTex );

	}

	const scaleUniform = _toFloatUniform( opts.scale, preset.scale );
	const rotStrengthUniform = _toFloatUniform( opts.rotStrength, preset.rotStrength );
	const contrastBoostUniform = _toFloatUniform( opts.contrastBoost, preset.contrastBoost );
	const blendSharpnessUniform = _toFloatUniform( opts.blendSharpness, preset.blendSharpness );
	const macroBreakupValue = opts.macroBreakup !== undefined ? opts.macroBreakup : opts.macroBreakupStrength;
	const macroBreakupUniform = _toFloatUniform( macroBreakupValue, preset.macroBreakupStrength );
	const macroScaleUniform = _toFloatUniform( opts.macroScale, preset.macroScale );
	const pomScaleUniform = _toFloatUniform( opts.pomScale, preset.pomScale );

	const rawPomSteps = opts.pomSteps !== undefined ? Number( opts.pomSteps ) : preset.pomSteps;
	const pomSteps = Math.max( 2, Math.min( 32, Math.floor( Number.isFinite( rawPomSteps ) ? rawPomSteps : preset.pomSteps ) ) );

	const baseUV = ( opts.uvNode && opts.uvNode.isNode ) ? vec2( opts.uvNode ) : uv();
	const scaledUV = baseUV.mul( max( scaleUniform, float( 1e-4 ) ) ).toConst();
	const ddxScaled = dFdx( scaledUV ).toConst();
	const ddyScaled = dFdy( scaledUV ).toConst();

	let activeUV = scaledUV;

	if ( heightTex && ( heightTex.isTexture === true || heightTex.isTextureNode === true ) ) {

		activeUV = parallaxOcclusionUVNode( heightTex, scaledUV, {
			scale: pomScaleUniform,
			steps: pomSteps,
			heightChannel: opts.heightChannel,
			invertHeight: opts.invertHeight
		} ).toConst();

	}

	// Shared world-space multi-scale macro tonal & roughness breakup (zero pow(), zero UV seams)
	const safeMacroScale = max( macroScaleUniform, float( 1e-4 ) );
	const breakupAmount = clamp( macroBreakupUniform, float( 0.0 ), float( 1.0 ) ).toConst();
	const macroNoise = _macroFbm3D( positionWorld.mul( safeMacroScale ) ).toConst();

	const sharedHexOpts = {
		scale: float( 1.0 ),
		rotStrength: rotStrengthUniform,
		contrastBoost: contrastBoostUniform,
		blendSharpness: blendSharpnessUniform,
		ddxNode: ddxScaled,
		ddyNode: ddyScaled
	};

	// 1. Hex-tiled Albedo Map + subtle world-space macro tonal breakup
	if ( colorTex && ( colorTex.isTexture === true || colorTex.isTextureNode === true ) ) {

		const hexAlbedo = hexTileTextureNode( colorTex, activeUV, Object.assign( {}, sharedHexOpts, {
			mean: opts.meanColor !== undefined ? opts.meanColor : opts.mean,
			clampOutput: opts.clampOutput !== undefined ? opts.clampOutput : true
		} ) );

		const macroMod = float( 1.0 ).add( macroNoise.sub( 0.5 ).mul( 2.0 ).mul( breakupAmount ) );
		let rgb = hexAlbedo.rgb.mul( macroMod );

		if ( opts.multiplyMaterialColor !== false && material.color && material.color.isColor ) {

			const c = material.color;

			if ( c.r !== 1.0 || c.g !== 1.0 || c.b !== 1.0 ) {

				rgb = rgb.mul( uniform( c.clone() ) );

			}

		}

		material.colorNode = vec4( max( rgb, vec3( 0.0 ) ), hexAlbedo.a );

	}

	// 2. Hex-tiled Normal Map with per-cell tangent-space counter-rotation
	if ( normalTex && ( normalTex.isTexture === true || normalTex.isTextureNode === true ) ) {

		const hexNormalTS = hexTileNormalNode( normalTex, activeUV, sharedHexOpts );
		const encodedNormal = hexNormalTS.mul( 0.5 ).add( 0.5 );

		let normalScaleNode = null;

		if ( opts.normalScale !== undefined ) {

			normalScaleNode = _toVec2Uniform( opts.normalScale, 1.0, 1.0 );

		} else if ( material.normalScale && material.normalScale.isVector2 ) {

			normalScaleNode = uniform( material.normalScale.clone() );

		}

		material.normalNode = normalScaleNode !== null
			? normalMap( encodedNormal, normalScaleNode )
			: normalMap( encodedNormal );

	}

	// 3. Hex-tiled Roughness Map + multi-scale roughness imperfection breakup clamped to [0.06, 0.92]
	if ( roughnessTex && ( roughnessTex.isTexture === true || roughnessTex.isTextureNode === true ) ) {

		const hexRough = hexTileTextureNode( roughnessTex, activeUV, Object.assign( {}, sharedHexOpts, {
			mean: opts.roughnessMean
		} ) );

		const microRoughNoise = _valueNoise3D(
			positionWorld.mul( safeMacroScale.mul( 4.3 ) ).add( vec3( 23.1, 7.9, 41.3 ) )
		);
		const roughBreakup = macroNoise.sub( 0.5 ).mul( 0.65 )
			.add( microRoughNoise.sub( 0.5 ).mul( 0.35 ) )
			.mul( breakupAmount )
			.mul( 0.55 );

		const roughnessScalar = Number.isFinite( material.roughness ) ? material.roughness : 1.0;
		const baseRough = hexRough.g.mul( float( roughnessScalar ) );

		material.roughnessNode = clamp( baseRough.add( roughBreakup ), float( 0.06 ), float( 0.92 ) );

	}

	// 4. Hex-tiled Ambient Occlusion Map
	if ( aoTex && ( aoTex.isTexture === true || aoTex.isTextureNode === true ) ) {

		const hexAO = hexTileTextureNode( aoTex, activeUV, Object.assign( {}, sharedHexOpts, {
			mean: opts.aoMean
		} ) );

		const aoIntensity = Number.isFinite( material.aoMapIntensity ) ? material.aoMapIntensity : 1.0;
		material.aoNode = clamp(
			mix( float( 1.0 ), hexAO.r, float( aoIntensity ) ),
			float( 0.0 ),
			float( 1.0 )
		);

	}

	material.userData.hexTilingPreset = presetKey;
	material.userData.hexTilingUniforms = {
		scale: scaleUniform,
		rotStrength: rotStrengthUniform,
		contrastBoost: contrastBoostUniform,
		macroBreakup: macroBreakupUniform,
		pomScale: pomScaleUniform,
		blendSharpness: blendSharpnessUniform,
		macroScale: macroScaleUniform
	};

	return material;

}
