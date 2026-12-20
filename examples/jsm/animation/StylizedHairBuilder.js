/**
 * Stylized 3D Hero Hair 3-Layer VRoid / Blender Clump Groom & Articulated Hair Rig Builder.
 *
 * Crafts studio-grade anime, Pixar, Disney, and cinema 3D hair volumes structured as a
 * true 3-layer groom:
 * - **Layer 1 (Sculpted Fitted Base Hair Volume Shell):** Outer-cranial sculpted volume
 *   (`R ≈ 1.07`) with natural anatomical hairline contouring (arch over temples, full
 *   crown & occiput, curving cleanly behind the ears down to the nape, zero face/eye
 *   intersection), watertight hairline tuck, monotonic root-to-tip UVs, and analytic
 *   vertex tangents so zero bald scalp spots show from any camera angle.
 * - **Layer 2 (Zonal Layered Clumps — 10 Studio Styles):** Overlapping tapered diamond /
 *   ribbon / sinusoidal S-wave / helical coil & 3-strand braided clumps swept along smooth
 *   `CatmullRomCurve3` spines using rotation-minimizing parallel transport frames.
 * - **Layer 3 (Delicate Flyaway Wisps):** Airy fine accent wisps along bangs, temples,
 *   crown silhouette, and tips for authentic studio grooming breakup.
 *
 * 100% WebGL + WebGPU safe (imports strictly from `'three'`), zero-allocation
 * pure-time deterministic `evaluate( timeSeconds, options )` secondary sway,
 * and root-anchored pivots that never detach from the scalp.
 *
 * @module StylizedHairBuilder
 */

import {
	BufferGeometry,
	CatmullRomCurve3,
	Color,
	Float32BufferAttribute,
	Group,
	MathUtils,
	Mesh,
	MeshStandardMaterial,
	Quaternion,
	TorusGeometry,
	Uint16BufferAttribute,
	Uint32BufferAttribute,
	Vector3
} from 'three';

const TWO_PI = Math.PI * 2;

// Module-scoped scratch objects for zero-allocation pure-time evaluation and geometry sweeps
const _vPrevTan = /*@__PURE__*/ new Vector3();
const _vCurrTan = /*@__PURE__*/ new Vector3();
const _vFrameN = /*@__PURE__*/ new Vector3();
const _vFrameB = /*@__PURE__*/ new Vector3();
const _vCross = /*@__PURE__*/ new Vector3();
const _vPoint = /*@__PURE__*/ new Vector3();
const _vOffset = /*@__PURE__*/ new Vector3();
const _vNormal = /*@__PURE__*/ new Vector3();
const _vBitangent = /*@__PURE__*/ new Vector3();
const _vTangent = /*@__PURE__*/ new Vector3();
const _vHint = /*@__PURE__*/ new Vector3();
const _vWind = /*@__PURE__*/ new Vector3();
const _vVel = /*@__PURE__*/ new Vector3();
const _qStep = /*@__PURE__*/ new Quaternion();
const _qTwist = /*@__PURE__*/ new Quaternion();

/**
 * Frozen enumeration of 10 built-in studio hero stylized hair presets.
 *
 * @constant
 * @type {Readonly<{ANIME_SPIKY: string, PIXAR_SWEPT_BOB: string, HERO_PONYTAIL: string, LONG_FLOWING: string, SIDE_PART_SHORT: string, TWIN_TAILS: string, BRAIDED_CROWN: string, CURLY_AFRO_PUFF: string, WAVY_SHOULDER: string, HIGH_BUN_UPDO: string}>}
 */
export const HAIR_STYLES = Object.freeze( {
	ANIME_SPIKY: 'ANIME_SPIKY',
	PIXAR_SWEPT_BOB: 'PIXAR_SWEPT_BOB',
	HERO_PONYTAIL: 'HERO_PONYTAIL',
	LONG_FLOWING: 'LONG_FLOWING',
	SIDE_PART_SHORT: 'SIDE_PART_SHORT',
	TWIN_TAILS: 'TWIN_TAILS',
	BRAIDED_CROWN: 'BRAIDED_CROWN',
	CURLY_AFRO_PUFF: 'CURLY_AFRO_PUFF',
	WAVY_SHOULDER: 'WAVY_SHOULDER',
	HIGH_BUN_UPDO: 'HIGH_BUN_UPDO'
} );

/**
 * Default base/secondary color palettes per hair style.
 *
 * @private
 */
const _STYLE_DEFAULT_COLORS = Object.freeze( {
	ANIME_SPIKY: Object.freeze( { color: 0x1c1d2b, secondaryColor: 0x2e324a } ),
	PIXAR_SWEPT_BOB: Object.freeze( { color: 0x523020, secondaryColor: 0x6f432e } ),
	HERO_PONYTAIL: Object.freeze( { color: 0x8f222e, secondaryColor: 0x2a2433 } ),
	LONG_FLOWING: Object.freeze( { color: 0xd49c3d, secondaryColor: 0xedd178 } ),
	SIDE_PART_SHORT: Object.freeze( { color: 0x3b2a22, secondaryColor: 0x543c30 } ),
	TWIN_TAILS: Object.freeze( { color: 0x2d478a, secondaryColor: 0xd94662 } ),
	BRAIDED_CROWN: Object.freeze( { color: 0x8a5228, secondaryColor: 0xb8763e } ),
	CURLY_AFRO_PUFF: Object.freeze( { color: 0x221714, secondaryColor: 0x382620 } ),
	WAVY_SHOULDER: Object.freeze( { color: 0x9e3c24, secondaryColor: 0xc85838 } ),
	HIGH_BUN_UPDO: Object.freeze( { color: 0x1b1c26, secondaryColor: 0xb83044 } )
} );

/**
 * Self-contained deterministic Mulberry32 PRNG in `[ 0, 1 )`.
 *
 * @private
 * @param {number} seed - Numeric seed.
 * @return {Function} Next uniform float in `[ 0, 1 )`.
 */
function _createRng( seed ) {

	let state = ( Math.floor( Number( seed ) || 0 ) ^ 0x9e3779b9 ) >>> 0;

	return function next() {

		state = ( state + 0x6d2b79f5 ) >>> 0;
		let t = Math.imul( state ^ ( state >>> 15 ), 1 | state );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

/**
 * Resolves a hair style key case-insensitively against {@link HAIR_STYLES}.
 *
 * @private
 * @param {(string|Object)} [style='ANIME_SPIKY'] - Requested style name or object.
 * @return {string} Canonical style key.
 */
function _resolveStyleKey( style ) {

	if ( style && typeof style === 'object' && typeof style.name === 'string' ) {

		style = style.name;

	}

	if ( typeof style === 'string' && style.trim().length > 0 ) {

		const upper = style.trim().toUpperCase();
		if ( HAIR_STYLES[ upper ] ) return upper;

	}

	return HAIR_STYLES.ANIME_SPIKY;

}

/**
 * Reads a vector-like input (`Vector3`, `[ x, y, z ]`, `{ x, y, z }`) into `out`.
 *
 * @private
 * @param {any} input - Source vector.
 * @param {number} fx - Fallback X.
 * @param {number} fy - Fallback Y.
 * @param {number} fz - Fallback Z.
 * @param {Vector3} out - Target vector.
 * @return {Vector3} Populated `out`.
 */
function _readVec3( input, fx, fy, fz, out ) {

	if ( input && input.isVector3 ) {

		return out.copy( input );

	}

	if ( Array.isArray( input ) && input.length >= 3 ) {

		return out.set(
			Number.isFinite( input[ 0 ] ) ? input[ 0 ] : fx,
			Number.isFinite( input[ 1 ] ) ? input[ 1 ] : fy,
			Number.isFinite( input[ 2 ] ) ? input[ 2 ] : fz
		);

	}

	if ( input && typeof input === 'object' && 'x' in input ) {

		return out.set(
			Number.isFinite( input.x ) ? input.x : fx,
			Number.isFinite( input.y ) ? input.y : fy,
			Number.isFinite( input.z ) ? input.z : fz
		);

	}

	return out.set( fx, fy, fz );

}

/**
 * Converts an array of `Vector3`, `[ x, y, z ]`, or `{ x, y, z }` points into `Vector3[]`.
 *
 * @private
 * @param {Array<any>} curvePoints - Raw control points.
 * @return {Array<Vector3>} Normalized control points (minimum 3 for smooth Catmull-Rom spline).
 */
function _normalizeCurvePoints( curvePoints ) {

	if ( ! Array.isArray( curvePoints ) || curvePoints.length < 2 ) {

		throw new Error( 'StylizedHairBuilder: buildHairStrandGeometry requires at least 2 curvePoints.' );

	}

	const pts = [];

	for ( let i = 0; i < curvePoints.length; i ++ ) {

		const p = curvePoints[ i ];
		const v = new Vector3();
		_readVec3( p, 0, 0, 0, v );
		pts.push( v );

	}

	if ( pts.length === 2 ) {

		const mid = new Vector3().addVectors( pts[ 0 ], pts[ 1 ] ).multiplyScalar( 0.5 );
		pts.splice( 1, 0, mid );

	}

	return pts;

}

/**
 * Evaluates a smooth sculpted stylized width profile along strand length `t in [ 0, 1 ]`.
 * Slightly fuller near the upper third before tapering gracefully to a pointed tip.
 *
 * @private
 * @param {number} t - Normalized longitudinal parameter `[ 0, 1 ]`.
 * @param {number} rootVal - Root dimension.
 * @param {number} midVal - Peak fullness dimension near `t = 0.22`.
 * @param {number} tipVal - Pointed tip dimension.
 * @return {number} Tapered dimension.
 */
function _evaluateTaperProfile( t, rootVal, midVal, tipVal ) {

	const peakT = 0.22;

	if ( t <= peakT ) {

		const u = t / peakT;
		const smooth = u * u * ( 3 - 2 * u );
		return MathUtils.lerp( rootVal, midVal, smooth );

	}

	const u = ( t - peakT ) / ( 1 - peakT );
	const remain = 1 - u;
	const curve = remain * remain * ( 1.45 - 0.45 * remain );
	return MathUtils.lerp( tipVal, midVal, MathUtils.clamp( curve, 0, 1 ) );

}

/**
 * Evaluates the anatomical hairline polar angle `phiMax` measured from crown `+Y`
 * as a function of azimuth `az` (`0` = front forehead `+Z`, `±PI/2` = ears `±X`,
 * `±PI` = rear nape `-Z`).
 *
 * @private
 * @param {number} az - Azimuth angle in radians `[ 0, 2*PI ]`.
 * @param {number} foreheadPhi - Forehead hairline polar angle (`~0.91..0.96`).
 * @param {number} napePhi - Rear nape polar angle (`~2.26..2.38`).
 * @return {number} Hairline polar angle in radians.
 */
function _evaluateHairlinePhi( az, foreheadPhi, napePhi ) {

	let a = Math.abs( az );
	if ( a > Math.PI ) a = TWO_PI - a;

	const u = a / Math.PI;
	const s = u * u * ( 3 - 2 * u );
	let phi = MathUtils.lerp( foreheadPhi, napePhi, s );

	// Subtle temple arch slightly higher over outer brow corners (~47 deg)
	const templeD = ( a - 0.82 ) / 0.42;
	phi -= 0.115 * Math.exp( - templeD * templeD );

	// Soft sideburn contour in front of upper ear (~73 deg)
	const sideburnD = ( a - 1.28 ) / 0.24;
	phi += 0.075 * Math.exp( - sideburnD * sideburnD );

	// Clean upward arch curving over and behind the ear (~93 deg)
	const earD = ( a - 1.62 ) / 0.24;
	phi -= 0.14 * Math.exp( - earD * earD );

	// Full descent behind the ear into lower occiput & nape (~129 deg)
	const postEarD = ( a - 2.25 ) / 0.48;
	phi += 0.15 * Math.exp( - postEarD * postEarD );

	return MathUtils.clamp( phi, 0.74, 2.50 );

}

/**
 * Builds Layer 1: a sculpted, slightly puffed outer-cranial hair volume shell (`R ≈ 1.07`)
 * contoured to a natural anatomical hairline (higher over temples, fuller over crown and
 * occiput, curving cleanly behind the ears down to the nape, never intersecting face/eyes)
 * with smooth crown-to-hairline UVs (`v: 0 -> 1`) and analytic vertex tangents (`tangent`
 * `vec4`) so Kajiya-Kay anisotropic highlights flow seamlessly from the scalp shell into
 * every sculpted Layer 2 clump with zero bald scalp spots from any camera angle.
 *
 * @private
 * @param {number} headRadius - Character head radius in meters.
 * @param {Object} [shellCfg={}] - Style-specific cranial volume shell profile.
 * @return {BufferGeometry} Indexed volume shell geometry with `position`, `normal`, `uv`, and `tangent`.
 */
function _buildBaseVolumeShellGeometry( headRadius, shellCfg = {} ) {

	const R = headRadius;
	const crownLift = shellCfg.crownLift !== undefined ? shellCfg.crownLift : 1.08;
	const occiputFullness = shellCfg.occiputFullness !== undefined ? shellCfg.occiputFullness : 1.08;
	const sideWidthScale = shellCfg.sideWidthScale !== undefined ? shellCfg.sideWidthScale : 1.06;
	const foreheadPhi = shellCfg.foreheadPhi !== undefined ? shellCfg.foreheadPhi : 0.94;
	const napePhi = shellCfg.napePhi !== undefined ? shellCfg.napePhi : 2.36;

	const radialSegments = 40;
	const heightSegments = 20;
	const ringStride = radialSegments + 1;
	// Rings 0..heightSegments form the visible outer shell; ring heightSegments+1 forms the tucked hairline bevel
	const totalRings = heightSegments + 2;
	const apexIndex = totalRings * ringStride;
	const totalVerts = apexIndex + 1;

	const positions = new Float32Array( totalVerts * 3 );
	const normals = new Float32Array( totalVerts * 3 );
	const uvs = new Float32Array( totalVerts * 2 );
	const tangents = new Float32Array( totalVerts * 4 );

	const phiMin = 0.025;

	for ( let j = 0; j < totalRings; j ++ ) {

		const isTuckRing = j === heightSegments + 1;
		const v = isTuckRing ? 1.0 : ( j / heightSegments );
		const crownEnv = Math.cos( v * Math.PI * 0.5 );
		const midBell = Math.sin( v * Math.PI );
		const edgeTuck = v > 0.82 ? MathUtils.smoothstep( v, 0.82, 1.0 ) : 0;

		for ( let k = 0; k <= radialSegments; k ++ ) {

			const u = k / radialSegments;
			const az = u * TWO_PI;
			const sinAz = Math.sin( az );
			const cosAz = Math.cos( az );

			const phiMax = _evaluateHairlinePhi( az, foreheadPhi, napePhi );
			const phi = isTuckRing ? Math.min( phiMax + 0.04, 2.54 ) : MathUtils.lerp( phiMin, phiMax, v );

			const backWeight = 0.5 - 0.5 * cosAz;
			const sideWeight = Math.abs( sinAz );

			let rUnit;

			if ( isTuckRing ) {

				// Tucked hairline underside bevel prevents thin floating paper edges from low angles
				rUnit = 0.965;

			} else {

				const rCrown = MathUtils.lerp( 1.045, crownLift, crownEnv * 0.85 + 0.15 );
				const rOcciput = ( occiputFullness - 1.0 ) * 0.65 * backWeight * ( 0.35 + 0.65 * midBell );
				const rSide = ( sideWidthScale - 1.0 ) * 0.55 * sideWeight * midBell;
				rUnit = ( rCrown + rOcciput + rSide ) * ( 1.0 - edgeTuck * 0.036 );
				// Guarantee safe outward clearance over unit cranium everywhere on visible shell
				rUnit = Math.max( 1.024, rUnit );

			}

			const r = rUnit * R;
			const sinPhi = Math.sin( phi );
			const cosPhi = Math.cos( phi );

			const vi = j * ringStride + k;
			positions[ vi * 3 ] = r * sinPhi * sinAz;
			positions[ vi * 3 + 1 ] = r * cosPhi;
			positions[ vi * 3 + 2 ] = r * sinPhi * cosAz;

			// Initial spherical outward normal (refined below via computeVertexNormals)
			normals[ vi * 3 ] = sinPhi * sinAz;
			normals[ vi * 3 + 1 ] = cosPhi;
			normals[ vi * 3 + 2 ] = sinPhi * cosAz;

			uvs[ vi * 2 ] = u;
			uvs[ vi * 2 + 1 ] = v;

		}

	}

	// Crown apex cap vertex closing the top ring smoothly
	const apexR = Math.max( 1.03, crownLift ) * R;
	positions[ apexIndex * 3 ] = 0;
	positions[ apexIndex * 3 + 1 ] = apexR;
	positions[ apexIndex * 3 + 2 ] = 0;
	normals[ apexIndex * 3 ] = 0;
	normals[ apexIndex * 3 + 1 ] = 1;
	normals[ apexIndex * 3 + 2 ] = 0;
	uvs[ apexIndex * 2 ] = 0.5;
	uvs[ apexIndex * 2 + 1 ] = 0.0;

	const indexList = [];

	// Top crown fan (CCW outward +Y)
	for ( let k = 0; k < radialSegments; k ++ ) {

		indexList.push( apexIndex, k, k + 1 );

	}

	// Sculpted outer cranial strips + hairline tuck strip (CCW outward)
	for ( let j = 0; j < totalRings - 1; j ++ ) {

		const rowA = j * ringStride;
		const rowB = ( j + 1 ) * ringStride;

		for ( let k = 0; k < radialSegments; k ++ ) {

			const a = rowA + k;
			const b = rowB + k;
			const c = rowB + k + 1;
			const d = rowA + k + 1;

			indexList.push( a, b, d );
			indexList.push( b, c, d );

		}

	}

	const geometry = new BufferGeometry();
	geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
	geometry.setAttribute( 'normal', new Float32BufferAttribute( normals, 3 ) );
	geometry.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
	geometry.setIndex(
		totalVerts > 65535
			? new Uint32BufferAttribute( indexList, 1 )
			: new Uint16BufferAttribute( indexList, 1 )
	);

	geometry.computeVertexNormals();

	// Weld u = 0 / u = 1 seam normals and enforce clean apex upward normal
	const normAttr = geometry.getAttribute( 'normal' );
	normAttr.setXYZ( apexIndex, 0, 1, 0 );

	for ( let j = 0; j < totalRings; j ++ ) {

		const first = j * ringStride;
		const last = first + radialSegments;
		const nx = normAttr.getX( first ) + normAttr.getX( last );
		const ny = normAttr.getY( first ) + normAttr.getY( last );
		const nz = normAttr.getZ( first ) + normAttr.getZ( last );
		const len = Math.hypot( nx, ny, nz ) || 1;
		normAttr.setXYZ( first, nx / len, ny / len, nz / len );
		normAttr.setXYZ( last, nx / len, ny / len, nz / len );

	}

	// Compute analytic vertex tangents (vec4) so bitangent = cross( N, T.xyz ) * T.w
	// aligns strictly along crown-to-hairline +V growth flow for seamless Kajiya-Kay bands.
	for ( let j = 0; j < totalRings; j ++ ) {

		const jPrev = Math.max( 0, j - 1 );
		const jNext = Math.min( heightSegments, j + 1 );

		for ( let k = 0; k <= radialSegments; k ++ ) {

			const vi = j * ringStride + k;
			const vPrev = jPrev * ringStride + k;
			const vNext = jNext * ringStride + k;

			_vCurrTan.set(
				positions[ vNext * 3 ] - positions[ vPrev * 3 ],
				positions[ vNext * 3 + 1 ] - positions[ vPrev * 3 + 1 ],
				positions[ vNext * 3 + 2 ] - positions[ vPrev * 3 + 2 ]
			);

			if ( _vCurrTan.lengthSq() < 1e-10 ) {

				_vCurrTan.set( 0, - 1, 0 );

			} else {

				_vCurrTan.normalize();

			}

			_vNormal.set( normAttr.getX( vi ), normAttr.getY( vi ), normAttr.getZ( vi ) );
			_vBitangent.copy( _vCurrTan ).addScaledVector( _vNormal, - _vCurrTan.dot( _vNormal ) );

			if ( _vBitangent.lengthSq() < 1e-8 ) {

				_vBitangent.set( 0, - 1, 0 ).addScaledVector( _vNormal, _vNormal.y );

			}

			if ( _vBitangent.lengthSq() < 1e-8 ) {

				_vBitangent.set( 0, 0, 1 );

			} else {

				_vBitangent.normalize();

			}

			// T_u = cross( B_flow, N ) satisfies cross( N, T_u ) * (+1) === +B_flow
			_vTangent.crossVectors( _vBitangent, _vNormal );

			if ( _vTangent.lengthSq() < 1e-8 ) {

				_vTangent.set( 1, 0, 0 );

			} else {

				_vTangent.normalize();

			}

			tangents[ vi * 4 ] = _vTangent.x;
			tangents[ vi * 4 + 1 ] = _vTangent.y;
			tangents[ vi * 4 + 2 ] = _vTangent.z;
			tangents[ vi * 4 + 3 ] = 1.0;

		}

		// Weld seam tangent identically across u = 0 / u = 1
		const first = j * ringStride;
		const last = first + radialSegments;
		tangents[ last * 4 ] = tangents[ first * 4 ];
		tangents[ last * 4 + 1 ] = tangents[ first * 4 + 1 ];
		tangents[ last * 4 + 2 ] = tangents[ first * 4 + 2 ];
		tangents[ last * 4 + 3 ] = 1.0;

	}

	tangents[ apexIndex * 4 ] = 1.0;
	tangents[ apexIndex * 4 + 1 ] = 0.0;
	tangents[ apexIndex * 4 + 2 ] = 0.0;
	tangents[ apexIndex * 4 + 3 ] = 1.0;

	geometry.setAttribute( 'tangent', new Float32BufferAttribute( tangents, 4 ) );
	geometry.computeBoundingSphere();
	geometry.computeBoundingBox();

	return geometry;

}

/**
 * Builds a slightly oblate sculpted inner bun core with azimuthal spiral UVs and
 * analytic tangents for `HIGH_BUN_UPDO`, preventing gaps between outer coiled ribbons.
 *
 * @private
 * @param {number} radiusX - Horizontal bun core radius.
 * @param {number} radiusY - Vertical bun core radius.
 * @return {BufferGeometry} Indexed bun core geometry with `position`, `normal`, `uv`, and `tangent`.
 */
function _buildSculptedBunCoreGeometry( radiusX, radiusY ) {

	const segU = 24;
	const segV = 14;
	const stride = segU + 1;
	const totalVerts = ( segV + 1 ) * stride;

	const positions = new Float32Array( totalVerts * 3 );
	const normals = new Float32Array( totalVerts * 3 );
	const uvs = new Float32Array( totalVerts * 2 );
	const tangents = new Float32Array( totalVerts * 4 );

	for ( let j = 0; j <= segV; j ++ ) {

		const v = j / segV;
		const phi = MathUtils.lerp( 0.04, Math.PI - 0.04, v );
		const sinPhi = Math.sin( phi );
		const cosPhi = Math.cos( phi );

		for ( let i = 0; i <= segU; i ++ ) {

			const u = i / segU;
			const az = u * TWO_PI;
			const sinAz = Math.sin( az );
			const cosAz = Math.cos( az );

			const vi = j * stride + i;
			positions[ vi * 3 ] = radiusX * sinPhi * sinAz;
			positions[ vi * 3 + 1 ] = radiusY * cosPhi;
			positions[ vi * 3 + 2 ] = radiusX * sinPhi * cosAz;

			_vNormal.set( sinPhi * sinAz / radiusX, cosPhi / radiusY, sinPhi * cosAz / radiusX ).normalize();
			normals[ vi * 3 ] = _vNormal.x;
			normals[ vi * 3 + 1 ] = _vNormal.y;
			normals[ vi * 3 + 2 ] = _vNormal.z;

			// Wrapped coiling flow along azimuth for bun highlights
			_vBitangent.set( cosAz, 0, - sinAz );
			_vBitangent.addScaledVector( _vNormal, - _vBitangent.dot( _vNormal ) );
			if ( _vBitangent.lengthSq() < 1e-8 ) _vBitangent.set( 1, 0, 0 );
			_vBitangent.normalize();

			_vTangent.crossVectors( _vBitangent, _vNormal );
			if ( _vTangent.lengthSq() < 1e-8 ) _vTangent.set( 0, 1, 0 );
			_vTangent.normalize();

			tangents[ vi * 4 ] = _vTangent.x;
			tangents[ vi * 4 + 1 ] = _vTangent.y;
			tangents[ vi * 4 + 2 ] = _vTangent.z;
			tangents[ vi * 4 + 3 ] = 1.0;

			uvs[ vi * 2 ] = v;
			uvs[ vi * 2 + 1 ] = MathUtils.clamp( 0.25 + u * 0.65, 0, 1 );

		}

	}

	const indices = [];

	for ( let j = 0; j < segV; j ++ ) {

		const rowA = j * stride;
		const rowB = ( j + 1 ) * stride;

		for ( let i = 0; i < segU; i ++ ) {

			const a = rowA + i;
			const b = rowB + i;
			const c = rowB + i + 1;
			const d = rowA + i + 1;

			indices.push( a, b, d );
			indices.push( b, c, d );

		}

	}

	const geometry = new BufferGeometry();
	geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
	geometry.setAttribute( 'normal', new Float32BufferAttribute( normals, 3 ) );
	geometry.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
	geometry.setAttribute( 'tangent', new Float32BufferAttribute( tangents, 4 ) );
	geometry.setIndex( new Uint16BufferAttribute( indices, 1 ) );
	geometry.computeBoundingSphere();
	geometry.computeBoundingBox();
	return geometry;

}

/**
 * Builds a smooth, UV-mapped, tapered diamond/ribbon 3D hair clump `BufferGeometry`
 * swept along a `CatmullRomCurve3` using rotation-minimizing parallel-transport frames.
 *
 * Supports optional sinusoidal S-waves (`waveAmp`, `waveFreq`, `wavePhase`), 3D helical
 * spring curls / braids (`curlAmp`), and smooth helical cross-section twist (`twist`)
 * with strict root anchoring (`offset === 0` at `t = 0`).
 *
 * - `uv.x` wraps smoothly around the cross-section (`[ 0, 1 ]`).
 * - `uv.y` runs monotonically from `0.0` at the root to `1.0` at the tip.
 * - `tangent` (`vec4`) is constructed analytically so `cross( normal, tangent.xyz ) * tangent.w`
 *   aligns strictly root-to-tip along `+V`, letting Kajiya-Kay / Marschner anisotropic
 *   highlights glide cleanly along every sculpted lock, wave, curl, and braid.
 *
 * @param {Array<(Vector3|Array<number>|Object)>} curvePoints - Ordered spline points from root to tip.
 * @param {Object} [options={}] - Clump sculpting parameters.
 * @param {number} [options.segments=14] - Longitudinal segments along the spline.
 * @param {number} [options.radialSegments=6] - Cross-section vertices around the diamond/ribbon profile (minimum 4).
 * @param {number} [options.rootWidth=0.032] - Strand width at root.
 * @param {number} [options.midWidth] - Peak strand width near upper-root fullness (defaults to `rootWidth * 1.18`).
 * @param {number} [options.tipWidth=0.0014] - Strand width at pointed tip.
 * @param {number} [options.rootThickness] - Cross-section thickness at root (defaults to `rootWidth * 0.56`).
 * @param {number} [options.midThickness] - Peak thickness near upper-root fullness (defaults to `rootThickness * 1.06`).
 * @param {number} [options.tipThickness=0.001] - Cross-section thickness at tip.
 * @param {number} [options.diamondSharpness=0.36] - Sculpted ridge sharpness in `[ 0, 1 ]` (`0` = rounded almond, `1` = crisp anime diamond).
 * @param {number} [options.twist=0] - Total smooth lock helical twist in radians from root to tip.
 * @param {number} [options.waveAmp=0] - Sinusoidal S-wave lateral amplitude along strand length.
 * @param {number} [options.waveFreq=0] - Number of full wave/curl cycles along strand length (defaults to `2.0` when `waveAmp` or `curlAmp` is non-zero).
 * @param {number} [options.wavePhase=0] - Wave/curl phase offset in radians.
 * @param {number} [options.curlAmp=0] - Orthogonal cosine amplitude paired with `waveAmp` for 3D helical coils and intertwined braids.
 * @param {(Vector3|Array<number>|Object)} [options.upHint] - Outward scalp normal hint orienting the sculpted ridge face.
 * @return {BufferGeometry} Indexed hair clump geometry with `position`, `normal`, `uv`, and `tangent` (`vec4`).
 */
export function buildHairStrandGeometry( curvePoints, options = {} ) {

	const opts = options || {};
	const pts = _normalizeCurvePoints( curvePoints );
	const curve = new CatmullRomCurve3( pts, false, 'centripetal', 0.5 );

	const segments = Math.max( 4, Math.floor( opts.segments !== undefined ? opts.segments : 14 ) );
	const radialSegments = Math.max( 4, Math.floor( opts.radialSegments !== undefined ? opts.radialSegments : 6 ) );
	const rootWidth = Math.max( 0.002, opts.rootWidth !== undefined ? opts.rootWidth : 0.032 );
	const midWidth = Math.max( 0.002, opts.midWidth !== undefined ? opts.midWidth : rootWidth * 1.18 );
	const tipWidth = Math.max( 0.0005, opts.tipWidth !== undefined ? opts.tipWidth : 0.0014 );
	const rootThickness = Math.max( 0.001, opts.rootThickness !== undefined ? opts.rootThickness : rootWidth * 0.56 );
	const midThickness = Math.max( 0.001, opts.midThickness !== undefined ? opts.midThickness : rootThickness * 1.06 );
	const tipThickness = Math.max( 0.0004, opts.tipThickness !== undefined ? opts.tipThickness : 0.001 );
	const diamondSharpness = MathUtils.clamp( opts.diamondSharpness !== undefined ? opts.diamondSharpness : 0.36, 0, 1 );
	const twist = Number.isFinite( opts.twist ) ? opts.twist : 0;
	const waveAmp = Number.isFinite( opts.waveAmp ) ? opts.waveAmp : 0;
	const curlAmp = Number.isFinite( opts.curlAmp ) ? opts.curlAmp : 0;
	const hasWave = ( Math.abs( waveAmp ) > 1e-7 || Math.abs( curlAmp ) > 1e-7 );
	const waveFreq = Number.isFinite( opts.waveFreq ) && opts.waveFreq !== 0
		? opts.waveFreq
		: ( hasWave ? 2.0 : 0 );
	const wavePhase = Number.isFinite( opts.wavePhase ) ? opts.wavePhase : 0;

	// Sample initial tangent and construct an outward-oriented initial frame
	curve.getTangent( 0, _vPrevTan );
	if ( _vPrevTan.lengthSq() < 1e-10 ) _vPrevTan.set( 0, - 1, 0 );
	_vPrevTan.normalize();

	if ( opts.upHint ) {

		_readVec3( opts.upHint, 0, 1, 0, _vHint );

	} else {

		_vHint.set( 0, 1, 0 );

	}

	// Project hint orthogonal to initial tangent to define the outward ridge normal N
	_vFrameN.copy( _vHint ).addScaledVector( _vPrevTan, - _vHint.dot( _vPrevTan ) );

	if ( _vFrameN.lengthSq() < 1e-6 ) {

		const fallback = Math.abs( _vPrevTan.y ) < 0.9 ? _vHint.set( 0, 1, 0 ) : _vHint.set( 0, 0, 1 );
		_vFrameN.copy( fallback ).addScaledVector( _vPrevTan, - fallback.dot( _vPrevTan ) );

	}

	_vFrameN.normalize();
	_vFrameB.crossVectors( _vPrevTan, _vFrameN ).normalize();

	// Precompute cross-section profile template in local (width along B, thickness along N)
	const profileB = new Float32Array( radialSegments + 1 );
	const profileN = new Float32Array( radialSegments + 1 );
	const profileNormB = new Float32Array( radialSegments + 1 );
	const profileNormN = new Float32Array( radialSegments + 1 );

	for ( let r = 0; r <= radialSegments; r ++ ) {

		const frac = r / radialSegments;
		const angle = frac * TWO_PI;
		const c = Math.cos( angle );
		const s = Math.sin( angle );

		// Blend circular/elliptical ribbon with pinched anime diamond cross-section
		const absC = Math.abs( c );
		const absS = Math.abs( s );
		const l1 = Math.max( 1e-4, absC + absS );
		const diamondC = c / l1;
		const diamondS = s / l1;

		const px = MathUtils.lerp( c, diamondC * 1.15, diamondSharpness );
		let py = MathUtils.lerp( s, diamondS * 1.15, diamondSharpness );

		// Slightly flatten the inner scalp-facing back (-N) and accentuate the outer ridge (+N)
		if ( py < 0 ) {

			py *= 0.72;

		} else {

			py *= 1.08;

		}

		profileB[ r ] = px;
		profileN[ r ] = py;

		const nLen = Math.hypot( px, py ) || 1;
		profileNormB[ r ] = px / nLen;
		profileNormN[ r ] = py / nLen;

	}

	const ringStride = radialSegments + 1;
	const ringCount = segments + 1;
	const tipApexIndex = ringCount * ringStride;
	const rootCenterIndex = tipApexIndex + 1;
	const totalVerts = rootCenterIndex + 1;

	const positions = new Float32Array( totalVerts * 3 );
	const normals = new Float32Array( totalVerts * 3 );
	const uvs = new Float32Array( totalVerts * 2 );
	const tangents = new Float32Array( totalVerts * 4 );

	const ringCenters = new Float32Array( ringCount * 3 );
	const ringTangents = new Float32Array( ringCount * 3 );

	// Pass 1: Sample spline centers and apply root-locked sinusoidal S-wave / 3D helical curl
	const initNx = _vFrameN.x;
	const initNy = _vFrameN.y;
	const initNz = _vFrameN.z;

	for ( let i = 0; i <= segments; i ++ ) {

		const t = i / segments;
		curve.getPoint( t, _vPoint );
		curve.getTangent( t, _vCurrTan );

		if ( _vCurrTan.lengthSq() < 1e-10 ) {

			_vCurrTan.copy( _vPrevTan );

		} else {

			_vCurrTan.normalize();

		}

		if ( i > 0 ) {

			const dotT = MathUtils.clamp( _vPrevTan.dot( _vCurrTan ), - 1, 1 );

			if ( dotT < 0.999999 ) {

				_vCross.crossVectors( _vPrevTan, _vCurrTan );

				if ( _vCross.lengthSq() > 1e-10 ) {

					_vCross.normalize();
					_qStep.setFromAxisAngle( _vCross, Math.acos( dotT ) );
					_vFrameN.applyQuaternion( _qStep );

				}

			}

			_vFrameN.addScaledVector( _vCurrTan, - _vFrameN.dot( _vCurrTan ) );

			if ( _vFrameN.lengthSq() < 1e-8 ) {

				_vFrameN.set( 0, 1, 0 ).addScaledVector( _vCurrTan, - _vCurrTan.y );

			}

			_vFrameN.normalize();
			_vFrameB.crossVectors( _vCurrTan, _vFrameN ).normalize();
			_vPrevTan.copy( _vCurrTan );

		}

		if ( hasWave ) {

			// Cubic Hermite root ramp guarantees strictly zero displacement at root (t = 0)
			const rampU = t < 0.18 ? ( t / 0.18 ) : 1.0;
			const rootRamp = rampU * rampU * ( 3 - 2 * rampU );
			const waveEnv = rootRamp * ( 1.0 - 0.14 * t * t );
			const angle = t * waveFreq * TWO_PI + wavePhase;
			const offB = waveAmp * Math.sin( angle ) * waveEnv;
			const offN = curlAmp * Math.cos( angle ) * waveEnv;

			_vPoint.addScaledVector( _vFrameB, offB );
			_vPoint.addScaledVector( _vFrameN, offN );

		}

		ringCenters[ i * 3 ] = _vPoint.x;
		ringCenters[ i * 3 + 1 ] = _vPoint.y;
		ringCenters[ i * 3 + 2 ] = _vPoint.z;

		ringTangents[ i * 3 ] = _vCurrTan.x;
		ringTangents[ i * 3 + 1 ] = _vCurrTan.y;
		ringTangents[ i * 3 + 2 ] = _vCurrTan.z;

	}

	// Recompute exact displaced spine tangents when wave/curl displacement is active
	if ( hasWave ) {

		for ( let i = 0; i <= segments; i ++ ) {

			const iPrev = Math.max( 0, i - 1 );
			const iNext = Math.min( segments, i + 1 );

			_vCurrTan.set(
				ringCenters[ iNext * 3 ] - ringCenters[ iPrev * 3 ],
				ringCenters[ iNext * 3 + 1 ] - ringCenters[ iPrev * 3 + 1 ],
				ringCenters[ iNext * 3 + 2 ] - ringCenters[ iPrev * 3 + 2 ]
			);

			if ( _vCurrTan.lengthSq() > 1e-12 ) {

				_vCurrTan.normalize();
				ringTangents[ i * 3 ] = _vCurrTan.x;
				ringTangents[ i * 3 + 1 ] = _vCurrTan.y;
				ringTangents[ i * 3 + 2 ] = _vCurrTan.z;

			}

		}

	}

	// Pass 2: Sweep tapered cross-sections along rotation-minimizing parallel-transport frames
	_vPrevTan.set( ringTangents[ 0 ], ringTangents[ 1 ], ringTangents[ 2 ] ).normalize();
	_vFrameN.set( initNx, initNy, initNz );
	_vFrameN.addScaledVector( _vPrevTan, - _vFrameN.dot( _vPrevTan ) );

	if ( _vFrameN.lengthSq() < 1e-8 ) {

		const fb = Math.abs( _vPrevTan.y ) < 0.9 ? _vHint.set( 0, 1, 0 ) : _vHint.set( 0, 0, 1 );
		_vFrameN.copy( fb ).addScaledVector( _vPrevTan, - fb.dot( _vPrevTan ) );

	}

	_vFrameN.normalize();
	_vFrameB.crossVectors( _vPrevTan, _vFrameN ).normalize();

	for ( let i = 0; i <= segments; i ++ ) {

		const t = i / segments;
		_vPoint.set( ringCenters[ i * 3 ], ringCenters[ i * 3 + 1 ], ringCenters[ i * 3 + 2 ] );
		_vCurrTan.set( ringTangents[ i * 3 ], ringTangents[ i * 3 + 1 ], ringTangents[ i * 3 + 2 ] );

		if ( i > 0 ) {

			const dotT = MathUtils.clamp( _vPrevTan.dot( _vCurrTan ), - 1, 1 );

			if ( dotT < 0.999999 ) {

				_vCross.crossVectors( _vPrevTan, _vCurrTan );

				if ( _vCross.lengthSq() > 1e-10 ) {

					_vCross.normalize();
					_qStep.setFromAxisAngle( _vCross, Math.acos( dotT ) );
					_vFrameN.applyQuaternion( _qStep );

				}

			}

			_vFrameN.addScaledVector( _vCurrTan, - _vFrameN.dot( _vCurrTan ) );

			if ( _vFrameN.lengthSq() < 1e-8 ) {

				_vFrameN.set( 0, 1, 0 ).addScaledVector( _vCurrTan, - _vCurrTan.y );

			}

			_vFrameN.normalize();
			_vFrameB.crossVectors( _vCurrTan, _vFrameN ).normalize();
			_vPrevTan.copy( _vCurrTan );

		}

		const halfW = _evaluateTaperProfile( t, rootWidth, midWidth, tipWidth ) * 0.5;
		const halfT = _evaluateTaperProfile( t, rootThickness, midThickness, tipThickness ) * 0.5;

		let useNx = _vFrameN.x;
		let useNy = _vFrameN.y;
		let useNz = _vFrameN.z;
		let useBx = _vFrameB.x;
		let useBy = _vFrameB.y;
		let useBz = _vFrameB.z;

		if ( twist !== 0 ) {

			_qTwist.setFromAxisAngle( _vCurrTan, twist * t );
			_vOffset.copy( _vFrameN ).applyQuaternion( _qTwist );
			useNx = _vOffset.x;
			useNy = _vOffset.y;
			useNz = _vOffset.z;
			_vOffset.copy( _vFrameB ).applyQuaternion( _qTwist );
			useBx = _vOffset.x;
			useBy = _vOffset.y;
			useBz = _vOffset.z;

		}

		for ( let r = 0; r <= radialSegments; r ++ ) {

			const vi = i * ringStride + r;
			const pB = profileB[ r ] * halfW;
			const pN = profileN[ r ] * halfT;

			positions[ vi * 3 ] = _vPoint.x + useBx * pB + useNx * pN;
			positions[ vi * 3 + 1 ] = _vPoint.y + useBy * pB + useNy * pN;
			positions[ vi * 3 + 2 ] = _vPoint.z + useBz * pB + useNz * pN;

			const nB = profileNormB[ r ] / Math.max( 1e-4, halfW );
			const nN = profileNormN[ r ] / Math.max( 1e-4, halfT );
			_vNormal.set(
				useBx * nB + useNx * nN,
				useBy * nB + useNy * nN,
				useBz * nB + useNz * nN
			).normalize();

			normals[ vi * 3 ] = _vNormal.x;
			normals[ vi * 3 + 1 ] = _vNormal.y;
			normals[ vi * 3 + 2 ] = _vNormal.z;

			// Monotonic root-to-tip UV layout (u around lock, v strictly 0 -> 1 root-to-tip)
			uvs[ vi * 2 ] = r / radialSegments;
			uvs[ vi * 2 + 1 ] = t;

		}

	}

	// Pointed tip apex cap vertex slightly past final ring along displaced final tangent
	_vPoint.set(
		ringCenters[ segments * 3 ],
		ringCenters[ segments * 3 + 1 ],
		ringCenters[ segments * 3 + 2 ]
	);
	_vCurrTan.set(
		ringTangents[ segments * 3 ],
		ringTangents[ segments * 3 + 1 ],
		ringTangents[ segments * 3 + 2 ]
	);
	const tipExtend = Math.max( tipWidth * 1.4, rootWidth * 0.08 );
	positions[ tipApexIndex * 3 ] = _vPoint.x + _vCurrTan.x * tipExtend;
	positions[ tipApexIndex * 3 + 1 ] = _vPoint.y + _vCurrTan.y * tipExtend;
	positions[ tipApexIndex * 3 + 2 ] = _vPoint.z + _vCurrTan.z * tipExtend;
	normals[ tipApexIndex * 3 ] = _vCurrTan.x;
	normals[ tipApexIndex * 3 + 1 ] = _vCurrTan.y;
	normals[ tipApexIndex * 3 + 2 ] = _vCurrTan.z;
	uvs[ tipApexIndex * 2 ] = 0.5;
	uvs[ tipApexIndex * 2 + 1 ] = 1.0;

	// Root cap center vertex
	positions[ rootCenterIndex * 3 ] = ringCenters[ 0 ];
	positions[ rootCenterIndex * 3 + 1 ] = ringCenters[ 1 ];
	positions[ rootCenterIndex * 3 + 2 ] = ringCenters[ 2 ];
	normals[ rootCenterIndex * 3 ] = - ringTangents[ 0 ];
	normals[ rootCenterIndex * 3 + 1 ] = - ringTangents[ 1 ];
	normals[ rootCenterIndex * 3 + 2 ] = - ringTangents[ 2 ];
	uvs[ rootCenterIndex * 2 ] = 0.5;
	uvs[ rootCenterIndex * 2 + 1 ] = 0.0;

	// Build triangle indices for side wall + root cap + pointed tip cap
	const indexList = [];

	for ( let i = 0; i < segments; i ++ ) {

		const rowA = i * ringStride;
		const rowB = ( i + 1 ) * ringStride;

		for ( let r = 0; r < radialSegments; r ++ ) {

			const a = rowA + r;
			const b = rowB + r;
			const c = rowB + r + 1;
			const d = rowA + r + 1;

			// Outward-facing CCW winding
			indexList.push( a, d, b );
			indexList.push( d, c, b );

		}

	}

	const lastRow = segments * ringStride;

	for ( let r = 0; r < radialSegments; r ++ ) {

		indexList.push( lastRow + r, lastRow + r + 1, tipApexIndex );

	}

	for ( let r = 0; r < radialSegments; r ++ ) {

		indexList.push( rootCenterIndex, r + 1, r );

	}

	const geometry = new BufferGeometry();
	geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
	geometry.setAttribute( 'normal', new Float32BufferAttribute( normals, 3 ) );
	geometry.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
	geometry.setIndex(
		totalVerts > 65535
			? new Uint32BufferAttribute( indexList, 1 )
			: new Uint16BufferAttribute( indexList, 1 )
	);

	// Recompute smooth vertex normals incorporating actual taper slope & wave contour
	geometry.computeVertexNormals();

	// Weld normal across the u=0 / u=1 cross-section seam for crease-free specular bands
	const normAttr = geometry.getAttribute( 'normal' );

	for ( let i = 0; i <= segments; i ++ ) {

		const first = i * ringStride;
		const last = first + radialSegments;
		const nx = normAttr.getX( first ) + normAttr.getX( last );
		const ny = normAttr.getY( first ) + normAttr.getY( last );
		const nz = normAttr.getZ( first ) + normAttr.getZ( last );
		const len = Math.hypot( nx, ny, nz ) || 1;
		normAttr.setXYZ( first, nx / len, ny / len, nz / len );
		normAttr.setXYZ( last, nx / len, ny / len, nz / len );

	}

	// Compute analytic vertex tangents (vec4) so bitangent = cross( N, T.xyz ) * T.w
	// aligns strictly root-to-tip along +V for Kajiya-Kay / Marschner hair shaders.
	for ( let i = 0; i <= segments; i ++ ) {

		_vCurrTan.set(
			ringTangents[ i * 3 ],
			ringTangents[ i * 3 + 1 ],
			ringTangents[ i * 3 + 2 ]
		);

		for ( let r = 0; r <= radialSegments; r ++ ) {

			const vi = i * ringStride + r;
			_vNormal.set( normAttr.getX( vi ), normAttr.getY( vi ), normAttr.getZ( vi ) );

			_vBitangent.copy( _vCurrTan ).addScaledVector( _vNormal, - _vCurrTan.dot( _vNormal ) );

			if ( _vBitangent.lengthSq() < 1e-8 ) {

				_vBitangent.copy( _vCurrTan );

			} else {

				_vBitangent.normalize();

			}

			// T_u = cross( B_flow, N ) satisfies cross( N, T_u ) * (+1) === +B_flow
			_vTangent.crossVectors( _vBitangent, _vNormal );

			if ( _vTangent.lengthSq() < 1e-8 ) {

				_vTangent.set( 1, 0, 0 );

			} else {

				_vTangent.normalize();

			}

			tangents[ vi * 4 ] = _vTangent.x;
			tangents[ vi * 4 + 1 ] = _vTangent.y;
			tangents[ vi * 4 + 2 ] = _vTangent.z;
			tangents[ vi * 4 + 3 ] = 1.0;

		}

	}

	const tipN = _vNormal.set( normAttr.getX( tipApexIndex ), normAttr.getY( tipApexIndex ), normAttr.getZ( tipApexIndex ) );
	_vTangent.set( 1, 0, 0 ).addScaledVector( tipN, - tipN.x );
	if ( _vTangent.lengthSq() < 1e-6 ) _vTangent.set( 0, 0, 1 ).addScaledVector( tipN, - tipN.z );
	_vTangent.normalize();
	tangents[ tipApexIndex * 4 ] = _vTangent.x;
	tangents[ tipApexIndex * 4 + 1 ] = _vTangent.y;
	tangents[ tipApexIndex * 4 + 2 ] = _vTangent.z;
	tangents[ tipApexIndex * 4 + 3 ] = 1.0;

	tangents[ rootCenterIndex * 4 ] = tangents[ 0 ];
	tangents[ rootCenterIndex * 4 + 1 ] = tangents[ 1 ];
	tangents[ rootCenterIndex * 4 + 2 ] = tangents[ 2 ];
	tangents[ rootCenterIndex * 4 + 3 ] = 1.0;

	geometry.setAttribute( 'tangent', new Float32BufferAttribute( tangents, 4 ) );
	geometry.computeBoundingSphere();
	geometry.computeBoundingBox();

	return geometry;

}

/**
 * Generates style-specific 3-layer VRoid / Blender groom recipes (Layer 1 shell profile,
 * Layer 2 zonal hero clumps, Layer 3 delicate flyaway wisps, and optional articulated
 * ponytail / twin-tail / top-bun accessories) expressed in unit head-radius (`R = 1`)
 * coordinates (character faces `+Z`, up `+Y`).
 *
 * @private
 * @param {string} styleKey - Canonical style key from {@link HAIR_STYLES}.
 * @param {Function} rng - Deterministic PRNG function.
 * @return {Object} Complete groom recipe for {@link StylizedHairRig}.
 */
function _buildStyleRecipes( styleKey, rng ) {

	const strands = [];
	const jitter = ( amp ) => ( rng() - 0.5 ) * 2 * amp;

	function addStrand( group, points, cfg = {} ) {

		strands.push( {
			group,
			layer: cfg.layer !== undefined ? cfg.layer : 2,
			flyawayZone: cfg.flyawayZone || group,
			points,
			rootWidth: cfg.rootWidth !== undefined ? cfg.rootWidth : 0.28,
			midWidth: cfg.midWidth,
			tipWidth: cfg.tipWidth !== undefined ? cfg.tipWidth : 0.014,
			rootThickness: cfg.rootThickness,
			midThickness: cfg.midThickness,
			diamondSharpness: cfg.diamondSharpness !== undefined ? cfg.diamondSharpness : 0.36,
			twist: cfg.twist !== undefined ? cfg.twist : 0,
			waveAmp: cfg.waveAmp !== undefined ? cfg.waveAmp : 0,
			waveFreq: cfg.waveFreq !== undefined ? cfg.waveFreq : 0,
			wavePhase: cfg.wavePhase !== undefined ? cfg.wavePhase : 0,
			curlAmp: cfg.curlAmp !== undefined ? cfg.curlAmp : 0,
			segments: cfg.segments !== undefined ? cfg.segments : 14,
			radialSegments: cfg.radialSegments !== undefined ? cfg.radialSegments : 6,
			swayScale: cfg.swayScale !== undefined ? cfg.swayScale : 0.55,
			stiffness: cfg.stiffness !== undefined ? cfg.stiffness : 0.5,
			useSecondary: Boolean( cfg.useSecondary ),
			inPonytail: Boolean( cfg.inPonytail ),
			twinTailIndex: cfg.twinTailIndex !== undefined ? cfg.twinTailIndex : - 1,
			inBun: Boolean( cfg.inBun ),
			upHint: cfg.upHint || null
		} );

	}

	function addFlyaway( zone, points, cfg = {} ) {

		addStrand( 'flyaway', points, {
			layer: 3,
			flyawayZone: zone,
			rootWidth: cfg.rootWidth !== undefined ? cfg.rootWidth : 0.072,
			midWidth: cfg.midWidth !== undefined ? cfg.midWidth : 0.082,
			tipWidth: cfg.tipWidth !== undefined ? cfg.tipWidth : 0.007,
			rootThickness: cfg.rootThickness !== undefined ? cfg.rootThickness : 0.036,
			diamondSharpness: cfg.diamondSharpness !== undefined ? cfg.diamondSharpness : 0.45,
			twist: cfg.twist !== undefined ? cfg.twist : jitter( 0.45 ),
			waveAmp: cfg.waveAmp !== undefined ? cfg.waveAmp : 0.018,
			waveFreq: cfg.waveFreq !== undefined ? cfg.waveFreq : 1.4,
			wavePhase: cfg.wavePhase !== undefined ? cfg.wavePhase : rng() * TWO_PI,
			curlAmp: cfg.curlAmp !== undefined ? cfg.curlAmp : 0,
			segments: cfg.segments !== undefined ? cfg.segments : 12,
			radialSegments: 5,
			swayScale: cfg.swayScale !== undefined ? cfg.swayScale : 0.92,
			useSecondary: Boolean( cfg.useSecondary ),
			inPonytail: Boolean( cfg.inPonytail ),
			twinTailIndex: cfg.twinTailIndex !== undefined ? cfg.twinTailIndex : - 1,
			inBun: Boolean( cfg.inBun ),
			upHint: cfg.upHint || null
		} );

	}

	/**
	 * Emits a true 3-strand intertwined helical plait braid along a spline centerline.
	 *
	 * @private
	 * @param {Array<Array<number>>} centerPts - Spline control points.
	 * @param {Object} cfg - Braid sculpting options.
	 */
	function addHelicalBraid( centerPts, cfg = {} ) {

		const ampB = cfg.braidAmp !== undefined ? cfg.braidAmp : 0.068;
		const ampN = cfg.braidCurl !== undefined ? cfg.braidCurl : 0.056;
		const freq = cfg.waveFreq !== undefined ? cfg.waveFreq : 4.5;
		const segs = cfg.segments !== undefined ? cfg.segments : 28;
		const w = cfg.strandWidth !== undefined ? cfg.strandWidth : 0.175;
		const tipW = cfg.tipWidth !== undefined ? cfg.tipWidth : 0.075;

		for ( let s = 0; s < 3; s ++ ) {

			const phase = ( s / 3 ) * TWO_PI + ( cfg.phaseOffset || 0 );
			addStrand( 'braid', centerPts, {
				rootWidth: w,
				midWidth: w * 1.08,
				tipWidth: tipW,
				rootThickness: w * 0.72,
				diamondSharpness: 0.14,
				waveAmp: ampB,
				curlAmp: ampN,
				waveFreq: freq,
				wavePhase: phase,
				twist: freq * TWO_PI * 0.5,
				segments: segs,
				radialSegments: 6,
				swayScale: cfg.swayScale !== undefined ? cfg.swayScale : 0.08,
				useSecondary: s === 1,
				upHint: cfg.upHint || [ 0, 1, 0 ]
			} );

		}

	}

	// =========================================================================
	// 1. ANIME_SPIKY — Handsome Full Anime Protagonist Cut (Zero Pineapple Spikes!)
	// =========================================================================
	if ( styleKey === HAIR_STYLES.ANIME_SPIKY ) {

		const shell = {
			crownLift: 1.09,
			occiputFullness: 1.09,
			sideWidthScale: 1.07,
			foreheadPhi: 0.94,
			napePhi: 2.38
		};

		// Zone A: 9 lush overlapping swept bangs curving gracefully across forehead (5 primary + 4 layered bridge)
		const primaryBangX = [ - 0.58, - 0.30, - 0.02, 0.26, 0.56 ];

		for ( let i = 0; i < primaryBangX.length; i ++ ) {

			const bx = primaryBangX[ i ];
			const absX = Math.abs( bx );
			const sweep = bx >= - 0.24 ? ( 0.17 - absX * 0.05 ) : ( - 0.14 );
			const isOuter = absX > 0.45;
			const tipY = isOuter ? ( 0.12 + jitter( 0.03 ) ) : ( 0.24 + ( 0.32 - absX ) * 0.06 + jitter( 0.03 ) );
			addStrand( 'bang', [
				[ bx * 0.74, 0.91 - absX * 0.12, 0.48 - absX * 0.18 ],
				[ bx * 0.94 + sweep * 0.32, 0.70 - absX * 0.09, 0.98 - absX * 0.18 ],
				[ bx * 0.98 + sweep * 0.74, 0.44 - absX * 0.10, 1.13 - absX * 0.20 ],
				[ bx * 0.94 + sweep, tipY, 1.09 - absX * 0.22 ]
			], {
				rootWidth: 0.30 - absX * 0.04,
				midWidth: 0.35 - absX * 0.04,
				rootThickness: 0.14,
				diamondSharpness: 0.54,
				twist: sweep * 0.45,
				swayScale: 0.50,
				useSecondary: i === 1 || i === 3,
				upHint: [ bx * 0.5, 0.42, 0.88 ]
			} );

		}

		const bridgeBangX = [ - 0.44, - 0.16, 0.12, 0.42 ];

		for ( let i = 0; i < bridgeBangX.length; i ++ ) {

			const bx = bridgeBangX[ i ];
			const absX = Math.abs( bx );
			const sweep = bx >= - 0.20 ? 0.14 : - 0.12;
			const tipY = 0.28 - absX * 0.08 + jitter( 0.03 );
			addStrand( 'bang', [
				[ bx * 0.72, 0.88 - absX * 0.10, 0.52 - absX * 0.16 ],
				[ bx * 0.92 + sweep * 0.28, 0.66 - absX * 0.08, 0.96 - absX * 0.17 ],
				[ bx * 0.96 + sweep * 0.68, 0.42 - absX * 0.08, 1.09 - absX * 0.19 ],
				[ bx * 0.93 + sweep * 0.94, tipY, 1.06 - absX * 0.21 ]
			], {
				rootWidth: 0.26,
				midWidth: 0.29,
				rootThickness: 0.12,
				diamondSharpness: 0.48,
				swayScale: 0.44,
				useSecondary: i % 2 === 0,
				upHint: [ bx * 0.45, 0.38, 0.90 ]
			} );

		}

		// Zone B: Layered head-hugging crown tufts sweeping back-and-out naturally (max height <= 1.28R!)
		const frontCrownX = [ - 0.58, - 0.30, - 0.02, 0.26, 0.54 ];

		for ( let i = 0; i < frontCrownX.length; i ++ ) {

			const cx = frontCrownX[ i ];
			const absX = Math.abs( cx );
			const outFlare = ( cx >= 0 ? 1 : - 1 ) * ( 0.14 + absX * 0.16 );
			const peakY = 1.18 - absX * 0.12 + jitter( 0.015 );
			addStrand( 'crown', [
				[ cx * 0.65, 0.96 - absX * 0.10, 0.32 - absX * 0.14 ],
				[ cx * 0.90 + outFlare * 0.30, peakY, - 0.08 - absX * 0.08 ],
				[ cx * 1.06 + outFlare * 0.72, peakY - 0.12, - 0.58 - absX * 0.08 ],
				[ cx * 1.12 + outFlare, 0.68 - absX * 0.14, - 1.04 + absX * 0.16 ]
			], {
				rootWidth: 0.33,
				midWidth: 0.38,
				rootThickness: 0.14,
				diamondSharpness: 0.52,
				swayScale: 0.24,
				useSecondary: i % 2 === 1,
				upHint: [ cx * 0.45, 0.92, - 0.18 ]
			} );

		}

		const rearCrownX = [ - 0.48, - 0.16, 0.18, 0.50 ];

		for ( let i = 0; i < rearCrownX.length; i ++ ) {

			const cx = rearCrownX[ i ];
			const absX = Math.abs( cx );
			const sweepOut = ( cx >= 0 ? 1 : - 1 ) * 0.14;
			addStrand( 'crown', [
				[ cx * 0.70, 0.92 - absX * 0.10, - 0.14 ],
				[ cx * 0.96 + sweepOut * 0.35, 1.06 - absX * 0.10, - 0.62 ],
				[ cx * 1.08 + sweepOut * 0.75, 0.76 - absX * 0.12, - 1.08 ],
				[ cx * 1.12 + sweepOut, 0.32 - absX * 0.10 + jitter( 0.03 ), - 1.24 + absX * 0.14 ]
			], {
				rootWidth: 0.34,
				midWidth: 0.39,
				rootThickness: 0.14,
				diamondSharpness: 0.56,
				swayScale: 0.30,
				useSecondary: i === 1 || i === 2,
				upHint: [ cx * 0.5, 0.65, - 0.75 ]
			} );

		}

		// Subtle directional swept crown accent lock (graceful curve peaking <= 1.24R, never vertical!)
		addStrand( 'crown', [
			[ - 0.06, 0.99, 0.18 ],
			[ 0.08, 1.20, - 0.04 ],
			[ 0.24, 1.16, - 0.38 ],
			[ 0.36, 0.96, - 0.72 ]
		], {
			rootWidth: 0.20,
			midWidth: 0.22,
			rootThickness: 0.09,
			diamondSharpness: 0.58,
			swayScale: 0.46,
			upHint: [ 0.25, 0.95, - 0.15 ]
		} );

		// Zone C: Thick cheek-framing temple locks & layered ear tufts (4 per side = 8)
		for ( let side = - 1; side <= 1; side += 2 ) {

			for ( let k = 0; k < 4; k ++ ) {

				const zRoot = 0.44 - k * 0.26;
				const flare = 0.10 + ( k === 1 ? 0.06 : k * 0.03 );
				const jawDrop = - 0.52 - ( k === 0 ? 0.12 : k * 0.04 ) + jitter( 0.04 );
				const inwardTip = k === 0 ? 0.94 : ( 1.06 + k * 0.03 );
				addStrand( 'side', [
					[ side * ( 0.78 - k * 0.03 ), 0.68 - k * 0.08, zRoot ],
					[ side * ( 1.08 + flare * 0.45 ), 0.30 - k * 0.09, zRoot + ( k === 0 ? 0.10 : 0.02 ) ],
					[ side * ( 1.14 + flare * 0.80 ), - 0.14 - k * 0.08, zRoot + ( k === 0 ? 0.14 : - 0.04 ) ],
					[ side * inwardTip, jawDrop, zRoot + ( k === 0 ? 0.22 : - 0.12 ) ]
				], {
					rootWidth: 0.31 - k * 0.02,
					midWidth: 0.36 - k * 0.02,
					rootThickness: 0.14,
					diamondSharpness: 0.56,
					twist: side * ( k === 0 ? - 0.22 : 0.18 ),
					swayScale: 0.62,
					useSecondary: k === 1 || k === 3,
					upHint: [ side, 0.18, 0.22 ]
				} );

			}

		}

		// Zone D: Full layered back neck locks (10 overlapping clumps across 2 tiers)
		for ( let tier = 0; tier < 2; tier ++ ) {

			const count = 5;
			const startY = tier === 0 ? 0.62 : 0.20;
			const endY = tier === 0 ? - 0.52 : - 0.90;
			const outZ = tier === 0 ? 1.24 : 1.14;

			for ( let i = 0; i < count; i ++ ) {

				const frac = ( i / ( count - 1 ) ) * 2 - 1;
				const bx = frac * ( tier === 0 ? 0.76 : 0.66 );
				const bz = - Math.sqrt( Math.max( 0.22, 0.98 - bx * bx ) );
				const tipFlick = tier === 1 ? 0.12 : 0.06;
				addStrand( 'back', [
					[ bx * 0.86, startY, bz * 0.88 ],
					[ bx * 1.10, MathUtils.lerp( startY, endY, 0.34 ), bz * outZ ],
					[ bx * 1.18, MathUtils.lerp( startY, endY, 0.70 ), bz * ( outZ + 0.04 ) ],
					[ bx * ( 1.14 + tipFlick ) + jitter( 0.04 ), endY + jitter( 0.04 ), bz * ( outZ + tipFlick ) ]
				], {
					rootWidth: 0.36,
					midWidth: 0.41,
					rootThickness: 0.15,
					diamondSharpness: 0.56,
					swayScale: 0.68,
					useSecondary: ( i + tier ) % 2 === 1,
					upHint: [ bx * 0.45, 0.25, - 0.88 ]
				} );

			}

		}

		// Layer 3: Delicate flyaway wisps (10 wisps across bangs, temples, crown & nape)
		addFlyaway( 'bang', [
			[ - 0.22, 0.88, 0.54 ], [ - 0.12, 0.66, 1.04 ], [ 0.02, 0.44, 1.18 ], [ 0.14, 0.26, 1.14 ]
		], { upHint: [ 0, 0.35, 0.94 ] } );
		addFlyaway( 'bang', [
			[ 0.18, 0.87, 0.52 ], [ 0.30, 0.64, 1.00 ], [ 0.44, 0.40, 1.12 ], [ 0.54, 0.18, 1.06 ]
		], { upHint: [ 0.4, 0.35, 0.85 ] } );
		addFlyaway( 'bang', [
			[ - 0.46, 0.80, 0.44 ], [ - 0.60, 0.56, 0.88 ], [ - 0.74, 0.30, 0.98 ], [ - 0.82, 0.04, 0.92 ]
		], { upHint: [ - 0.6, 0.3, 0.75 ] } );

		for ( let side = - 1; side <= 1; side += 2 ) {

			addFlyaway( 'side', [
				[ side * 0.82, 0.56, 0.42 ],
				[ side * 1.12, 0.20, 0.54 ],
				[ side * 1.16, - 0.22, 0.58 ],
				[ side * 1.00, - 0.64, 0.62 ]
			], { upHint: [ side, 0.1, 0.45 ] } );

			addFlyaway( 'side', [
				[ side * 0.84, 0.42, - 0.06 ],
				[ side * 1.18, 0.04, - 0.14 ],
				[ side * 1.24, - 0.32, - 0.22 ],
				[ side * 1.18, - 0.62, - 0.32 ]
			], { upHint: [ side, 0.1, - 0.25 ] } );

		}

		addFlyaway( 'crown', [
			[ - 0.26, 0.94, 0.10 ], [ - 0.34, 1.18, - 0.24 ], [ - 0.42, 1.10, - 0.68 ], [ - 0.48, 0.84, - 1.06 ]
		], { swayScale: 0.70, upHint: [ - 0.3, 0.9, - 0.3 ] } );
		addFlyaway( 'crown', [
			[ 0.24, 0.94, 0.08 ], [ 0.36, 1.17, - 0.28 ], [ 0.48, 1.06, - 0.72 ], [ 0.56, 0.78, - 1.10 ]
		], { swayScale: 0.70, upHint: [ 0.3, 0.9, - 0.3 ] } );
		addFlyaway( 'back', [
			[ 0.06, 0.34, - 0.94 ], [ 0.10, - 0.06, - 1.22 ], [ 0.16, - 0.52, - 1.30 ], [ 0.22, - 0.92, - 1.24 ]
		], { upHint: [ 0.1, 0.2, - 0.98 ] } );

		return { strands, shell, ponytailAnchor: null, twinTailAnchors: null, bunAnchor: null };

	}

	// =========================================================================
	// 2. PIXAR_SWEPT_BOB — Lush Side-Parted Pixar Bob with Curtain Bangs & Chin Curl
	// =========================================================================
	if ( styleKey === HAIR_STYLES.PIXAR_SWEPT_BOB ) {

		const shell = {
			crownLift: 1.09,
			occiputFullness: 1.10,
			sideWidthScale: 1.09,
			foreheadPhi: 0.94,
			napePhi: 2.38
		};

		// Zone A: 8 dense overlapping curved Pixar curtain bangs (side part at x = -0.32)
		for ( let i = 0; i < 8; i ++ ) {

			const u = i / 7;
			const rootX = MathUtils.lerp( - 0.54, 0.52, u );
			const isMajor = rootX >= - 0.30;
			const sweep = isMajor ? ( 0.38 - ( u - 0.25 ) * 0.14 ) : - 0.24;
			const absX = Math.abs( rootX );
			const tipX = rootX * 0.96 + sweep * 1.06;
			const absTipX = Math.abs( tipX );
			const tipY = absTipX < 0.62
				? ( 0.28 + ( 0.62 - absTipX ) * 0.08 )
				: ( isMajor ? 0.06 : 0.08 );

			addStrand( 'bang', [
				[ rootX * 0.72, 0.92 - absX * 0.10, 0.44 - absX * 0.16 ],
				[ rootX * 0.92 + sweep * 0.34, 0.72 - absX * 0.08, 0.98 - absX * 0.16 ],
				[ rootX * 0.98 + sweep * 0.78, 0.48 - absX * 0.08, 1.13 - absX * 0.17 ],
				[ tipX, tipY + jitter( 0.025 ), 1.08 - absX * 0.18 ]
			], {
				rootWidth: 0.31,
				midWidth: 0.37,
				rootThickness: 0.15,
				diamondSharpness: 0.20,
				swayScale: 0.44,
				useSecondary: i % 3 === 1,
				upHint: [ rootX * 0.4, 0.46, 0.85 ]
			} );

		}

		// Zone B: Smooth rounded crown drape ribbons (6 overlapping locks)
		for ( let i = 0; i < 6; i ++ ) {

			const cx = MathUtils.lerp( - 0.62, 0.62, i / 5 );
			const absX = Math.abs( cx );
			addStrand( 'crown', [
				[ cx * 0.58, 0.98 - absX * 0.08, 0.26 - absX * 0.10 ],
				[ cx * 0.90, 1.11 - absX * 0.10, - 0.18 ],
				[ cx * 1.06, 0.88 - absX * 0.12, - 0.74 ],
				[ cx * 1.02, 0.30 - absX * 0.08, - 1.12 ]
			], {
				rootWidth: 0.36,
				midWidth: 0.42,
				rootThickness: 0.16,
				diamondSharpness: 0.16,
				swayScale: 0.22,
				useSecondary: i === 1 || i === 4,
				upHint: [ cx * 0.35, 0.92, - 0.25 ]
			} );

		}

		// Zone C: Cheek-hugging voluminous rounded bob locks curling inward at jaw (5 per side = 10)
		for ( let side = - 1; side <= 1; side += 2 ) {

			for ( let k = 0; k < 5; k ++ ) {

				const zRoot = 0.46 - k * 0.23;
				const bellyOut = 1.24 + ( k >= 1 && k <= 3 ? 0.07 : 0.0 );
				const chinDrop = - 0.78 - k * 0.04 + jitter( 0.03 );
				addStrand( 'side', [
					[ side * ( 0.74 - k * 0.03 ), 0.80 - k * 0.06, zRoot ],
					[ side * 1.15, 0.38 - k * 0.05, zRoot * 1.04 ],
					[ side * bellyOut, - 0.18 - k * 0.04, zRoot * 0.96 ],
					[ side * 0.93, chinDrop, zRoot * 0.90 + 0.12 ]
				], {
					rootWidth: 0.34,
					midWidth: 0.41,
					rootThickness: 0.17,
					diamondSharpness: 0.18,
					swayScale: 0.58,
					useSecondary: k % 2 === 1,
					upHint: [ side, 0.22, 0.08 ]
				} );

			}

		}

		// Zone D: Full layered back bob curling cleanly under at nape (10 locks across 2 tiers)
		for ( let tier = 0; tier < 2; tier ++ ) {

			const count = tier === 0 ? 6 : 4;
			const startY = tier === 0 ? 0.66 : 0.28;
			const bellyZ = tier === 0 ? 1.24 : 1.12;
			const dropY = tier === 0 ? - 0.80 : - 0.88;

			for ( let i = 0; i < count; i ++ ) {

				const frac = ( i / ( count - 1 ) ) * 2 - 1;
				const bx = frac * ( tier === 0 ? 0.78 : 0.62 );
				const bz = - Math.sqrt( Math.max( 0.20, 0.96 - bx * bx ) );
				addStrand( 'back', [
					[ bx * 0.84, startY, bz * 0.86 ],
					[ bx * 1.12, MathUtils.lerp( startY, dropY, 0.35 ), bz * bellyZ ],
					[ bx * 1.16, MathUtils.lerp( startY, dropY, 0.70 ), bz * ( bellyZ + 0.03 ) ],
					[ bx * 0.90, dropY + jitter( 0.03 ), bz * 0.94 ]
				], {
					rootWidth: 0.37,
					midWidth: 0.44,
					rootThickness: 0.18,
					diamondSharpness: 0.20,
					swayScale: 0.62,
					useSecondary: ( i + tier ) % 2 === 1,
					upHint: [ bx * 0.4, 0.2, - 0.9 ]
				} );

			}

		}

		// Layer 3: Delicate flyaway wisps (9 wisps)
		addFlyaway( 'bang', [
			[ - 0.28, 0.91, 0.46 ], [ - 0.08, 0.72, 1.00 ], [ 0.22, 0.46, 1.15 ], [ 0.50, 0.22, 1.06 ]
		], { diamondSharpness: 0.28, upHint: [ 0.15, 0.45, 0.88 ] } );
		addFlyaway( 'bang', [
			[ - 0.36, 0.88, 0.48 ], [ - 0.56, 0.64, 0.92 ], [ - 0.76, 0.34, 1.00 ], [ - 0.86, 0.02, 0.88 ]
		], { diamondSharpness: 0.28, upHint: [ - 0.55, 0.4, 0.75 ] } );

		for ( let side = - 1; side <= 1; side += 2 ) {

			addFlyaway( 'side', [
				[ side * 0.78, 0.66, 0.42 ],
				[ side * 1.18, 0.24, 0.46 ],
				[ side * 1.28, - 0.26, 0.44 ],
				[ side * 0.98, - 0.84, 0.52 ]
			], { diamondSharpness: 0.25, upHint: [ side, 0.15, 0.3 ] } );

			addFlyaway( 'side', [
				[ side * 0.82, 0.50, - 0.12 ],
				[ side * 1.22, 0.08, - 0.16 ],
				[ side * 1.30, - 0.36, - 0.18 ],
				[ side * 1.04, - 0.82, - 0.10 ]
			], { diamondSharpness: 0.25, upHint: [ side, 0.15, - 0.15 ] } );

		}

		addFlyaway( 'crown', [
			[ - 0.22, 1.00, 0.12 ], [ 0.06, 1.14, - 0.22 ], [ 0.28, 0.96, - 0.72 ], [ 0.34, 0.50, - 1.12 ]
		], { swayScale: 0.55, upHint: [ 0.1, 0.95, - 0.2 ] } );
		addFlyaway( 'back', [
			[ - 0.24, 0.52, - 0.88 ], [ - 0.30, 0.04, - 1.24 ], [ - 0.32, - 0.44, - 1.28 ], [ - 0.24, - 0.86, - 1.04 ]
		], { upHint: [ - 0.25, 0.15, - 0.95 ] } );
		addFlyaway( 'back', [
			[ 0.28, 0.50, - 0.86 ], [ 0.36, 0.02, - 1.22 ], [ 0.38, - 0.46, - 1.26 ], [ 0.28, - 0.86, - 1.02 ]
		], { upHint: [ 0.25, 0.15, - 0.95 ] } );

		return { strands, shell, ponytailAnchor: null, twinTailAnchors: null, bunAnchor: null };

	}

	// =========================================================================
	// 3. HERO_PONYTAIL — Swept-Back Volume + Bangs + Tie Ring + Cascading Ponytail
	// =========================================================================
	if ( styleKey === HAIR_STYLES.HERO_PONYTAIL ) {

		const shell = {
			crownLift: 1.06,
			occiputFullness: 1.07,
			sideWidthScale: 1.05,
			foreheadPhi: 0.92,
			napePhi: 2.30
		};
		const tieAnchor = [ 0.0, 0.48, - 1.04 ];

		// Zone A: 6 sculpted overlapping forehead bangs
		const bangX = [ - 0.48, - 0.28, - 0.08, 0.14, 0.34, 0.52 ];

		for ( let i = 0; i < bangX.length; i ++ ) {

			const bx = bangX[ i ];
			const absX = Math.abs( bx );
			const sideCurve = bx >= - 0.08 ? 0.16 : - 0.14;
			const tipY = absX > 0.42 ? 0.10 : ( 0.24 + jitter( 0.03 ) );
			addStrand( 'bang', [
				[ bx * 0.76, 0.88 - absX * 0.10, 0.50 - absX * 0.16 ],
				[ bx * 0.94 + sideCurve * 0.30, 0.66 - absX * 0.08, 0.96 - absX * 0.16 ],
				[ bx * 0.98 + sideCurve * 0.72, 0.40 - absX * 0.08, 1.10 - absX * 0.19 ],
				[ bx * 0.92 + sideCurve, tipY, 1.04 - absX * 0.22 ]
			], {
				rootWidth: 0.24,
				midWidth: 0.28,
				rootThickness: 0.12,
				diamondSharpness: 0.42,
				swayScale: 0.56,
				useSecondary: i === 2 || i === 4,
				upHint: [ bx * 0.4, 0.38, 0.90 ]
			} );

		}

		// Zone B: Side face-framing tendrils (3 per side = 6)
		for ( let side = - 1; side <= 1; side += 2 ) {

			for ( let k = 0; k < 3; k ++ ) {

				addStrand( 'side', [
					[ side * 0.76, 0.58 - k * 0.12, 0.46 - k * 0.14 ],
					[ side * ( 1.02 + k * 0.04 ), 0.18 - k * 0.10, 0.54 - k * 0.12 ],
					[ side * ( 1.00 + k * 0.03 ), - 0.30 - k * 0.09, 0.50 - k * 0.10 ],
					[ side * 0.86, - 0.72 - k * 0.12 + jitter( 0.04 ), 0.46 - k * 0.08 ]
				], {
					rootWidth: 0.18 - k * 0.02,
					midWidth: 0.21 - k * 0.02,
					rootThickness: 0.09,
					diamondSharpness: 0.38,
					waveAmp: 0.028,
					waveFreq: 1.2,
					wavePhase: k * 1.4,
					swayScale: 0.82,
					twist: side * 0.35,
					upHint: [ side, 0.12, 0.42 ]
				} );

			}

		}

		// Zone C: Sleek pulled-back crown, temple & nape ribbons converging into hair tie (10 locks)
		for ( let i = 0; i < 6; i ++ ) {

			const frac = ( i / 5 ) * 2 - 1;
			const rx = frac * 0.80;
			const ry = 0.90 - Math.abs( frac ) * 0.34;
			const rz = 0.32 - Math.abs( frac ) * 0.24;
			addStrand( 'crown', [
				[ rx, ry, rz ],
				[ rx * 0.84, ry + 0.14 - Math.abs( frac ) * 0.10, - 0.28 ],
				[ rx * 0.42, 0.78 - Math.abs( frac ) * 0.12, - 0.80 ],
				[ tieAnchor[ 0 ] + rx * 0.07, tieAnchor[ 1 ] + 0.03, tieAnchor[ 2 ] + 0.05 ]
			], {
				rootWidth: 0.30,
				midWidth: 0.28,
				tipWidth: 0.14,
				rootThickness: 0.13,
				diamondSharpness: 0.22,
				swayScale: 0.10,
				upHint: [ rx * 0.5, 0.85, - 0.3 ]
			} );

		}

		for ( let i = 0; i < 4; i ++ ) {

			const frac = ( i / 3 ) * 2 - 1;
			const nx = frac * 0.62;
			const nz = - Math.sqrt( Math.max( 0.25, 0.96 - nx * nx ) );
			addStrand( 'back', [
				[ nx * 0.84, - 0.54, nz * 0.86 ],
				[ nx * 0.82, - 0.14, nz * 1.07 ],
				[ nx * 0.44, 0.24, - 1.08 ],
				[ tieAnchor[ 0 ] + nx * 0.08, tieAnchor[ 1 ] - 0.04, tieAnchor[ 2 ] + 0.04 ]
			], {
				rootWidth: 0.30,
				midWidth: 0.26,
				tipWidth: 0.14,
				rootThickness: 0.12,
				diamondSharpness: 0.22,
				swayScale: 0.06,
				upHint: [ nx * 0.4, - 0.1, - 0.95 ]
			} );

		}

		// Zone D: Lush cascading multi-strand ponytail (14 articulated S-curved strands in local tie space)
		for ( let i = 0; i < 14; i ++ ) {

			const isCore = i < 5;
			const isCrest = i >= 11;
			const ringIdx = isCore ? i : ( isCrest ? ( i - 11 ) : ( i - 5 ) );
			const ringTotal = isCore ? 5 : ( isCrest ? 3 : 6 );
			const angle = isCrest
				? MathUtils.lerp( 0.45, Math.PI - 0.45, ringIdx / 2 )
				: ( ringIdx / ringTotal ) * TWO_PI + ( isCore ? 0.18 : 0.55 );
			const ringR = isCore ? 0.07 : ( isCrest ? 0.11 : 0.14 );
			const ox = Math.cos( angle ) * ringR;
			const oy = Math.sin( angle ) * ringR * 0.78;
			const spread = isCore ? 1.55 : ( isCrest ? 2.15 : 2.45 );
			const dropLen = ( isCore ? 2.38 : ( isCrest ? 1.92 : 2.16 ) ) + jitter( 0.16 );
			const archBack = ( isCrest ? 0.64 : 0.48 ) + ( Math.sin( angle ) * 0.5 + 0.5 ) * 0.22;
			const crestLift = isCrest ? 0.30 : 0.18;

			addStrand( 'ponytail', [
				[ ox * 0.42, oy * 0.42, 0.0 ],
				[ ox * spread * 0.85, oy * 0.85 + crestLift, - archBack * 0.65 ],
				[ ox * spread * 1.28, - dropLen * 0.32, - archBack * 1.22 ],
				[ ox * spread * 1.12 + jitter( 0.05 ), - dropLen * 0.70, - archBack * 1.06 ],
				[ ox * spread * 0.76 + jitter( 0.07 ), - dropLen, - archBack * 0.78 ]
			], {
				rootWidth: isCore ? 0.26 : 0.23,
				midWidth: isCore ? 0.35 : 0.32,
				tipWidth: 0.013,
				rootThickness: 0.14,
				diamondSharpness: 0.34,
				waveAmp: 0.048,
				waveFreq: 1.45,
				wavePhase: angle,
				segments: 18,
				swayScale: 1.04 + ( i % 3 ) * 0.12,
				twist: Math.cos( angle ) * 0.42,
				inPonytail: true,
				upHint: [ Math.cos( angle ), 0.35, - 0.9 ]
			} );

		}

		// Layer 3: Delicate flyaway wisps (10 wisps — forehead, temples & 4 ponytail trailing wisps)
		addFlyaway( 'bang', [
			[ - 0.16, 0.86, 0.54 ], [ - 0.04, 0.64, 1.02 ], [ 0.08, 0.40, 1.14 ], [ 0.18, 0.22, 1.08 ]
		], { upHint: [ 0.1, 0.35, 0.92 ] } );
		addFlyaway( 'bang', [
			[ 0.26, 0.84, 0.50 ], [ 0.38, 0.60, 0.96 ], [ 0.50, 0.34, 1.06 ], [ 0.58, 0.12, 0.98 ]
		], { upHint: [ 0.45, 0.35, 0.84 ] } );

		for ( let side = - 1; side <= 1; side += 2 ) {

			addFlyaway( 'side', [
				[ side * 0.78, 0.52, 0.44 ],
				[ side * 1.06, 0.12, 0.56 ],
				[ side * 1.02, - 0.36, 0.56 ],
				[ side * 0.88, - 0.82, 0.50 ]
			], { waveAmp: 0.032, waveFreq: 1.6, upHint: [ side, 0.1, 0.45 ] } );

			addFlyaway( 'crown', [
				[ side * 0.42, 0.92, 0.14 ],
				[ side * 0.36, 1.08, - 0.34 ],
				[ side * 0.18, 0.84, - 0.82 ],
				[ side * 0.04, 0.54, - 1.04 ]
			], { swayScale: 0.35, upHint: [ side * 0.35, 0.9, - 0.25 ] } );

		}

		for ( let i = 0; i < 4; i ++ ) {

			const a = ( i / 4 ) * TWO_PI + 0.65;
			const cx = Math.cos( a );
			const cy = Math.sin( a );
			addFlyaway( 'ponytail', [
				[ cx * 0.08, cy * 0.08, 0.0 ],
				[ cx * 0.36, cy * 0.22 + 0.24, - 0.44 ],
				[ cx * 0.48, - 0.76, - 0.82 ],
				[ cx * 0.42, - 1.65, - 0.72 ],
				[ cx * 0.34, - 2.30, - 0.52 ]
			], {
				waveAmp: 0.06,
				waveFreq: 1.8,
				wavePhase: a,
				segments: 16,
				swayScale: 1.28,
				inPonytail: true,
				upHint: [ cx, 0.35, - 0.9 ]
			} );

		}

		return { strands, shell, ponytailAnchor: tieAnchor, twinTailAnchors: null, bunAnchor: null };

	}

	// =========================================================================
	// 4. LONG_FLOWING — Rich Parted Long Flowing Locks Cascading Past Shoulders
	// =========================================================================
	if ( styleKey === HAIR_STYLES.LONG_FLOWING ) {

		const shell = {
			crownLift: 1.08,
			occiputFullness: 1.09,
			sideWidthScale: 1.08,
			foreheadPhi: 0.93,
			napePhi: 2.38
		};

		// Zone A: 7 layered curtain bangs & face-framing strands
		const bangSpecs = [
			{ x: - 0.06, side: - 1, drop: 0.28, out: 0.38 },
			{ x: - 0.24, side: - 1, drop: 0.08, out: 0.50 },
			{ x: - 0.46, side: - 1, drop: - 0.42, out: 0.46 },
			{ x: 0.08, side: 1, drop: 0.28, out: 0.38 },
			{ x: 0.28, side: 1, drop: 0.06, out: 0.50 },
			{ x: 0.48, side: 1, drop: - 0.46, out: 0.46 },
			{ x: 0.00, side: 1, drop: 0.32, out: 0.22 }
		];

		for ( let i = 0; i < bangSpecs.length; i ++ ) {

			const b = bangSpecs[ i ];
			const absX = Math.abs( b.x );
			addStrand( 'bang', [
				[ b.x * 0.74, 0.93 - absX * 0.08, 0.48 - absX * 0.14 ],
				[ b.x * 0.92 + b.side * b.out * 0.36, 0.72 - absX * 0.08, 1.00 - absX * 0.15 ],
				[ b.x * 0.96 + b.side * b.out * 0.78, MathUtils.lerp( 0.60, b.drop, 0.50 ), 1.11 - absX * 0.18 ],
				[ b.x * 0.92 + b.side * b.out, b.drop + jitter( 0.03 ), 1.04 - absX * 0.20 ]
			], {
				rootWidth: 0.27,
				midWidth: 0.32,
				rootThickness: 0.13,
				diamondSharpness: 0.26,
				swayScale: 0.60,
				twist: b.side * 0.26,
				useSecondary: i % 3 === 1,
				upHint: [ b.side * 0.55, 0.34, 0.78 ]
			} );

		}

		// Zone B: Smooth parted crown over-drape (6 locks)
		for ( let side = - 1; side <= 1; side += 2 ) {

			for ( let k = 0; k < 3; k ++ ) {

				const zOff = 0.20 - k * 0.32;
				addStrand( 'crown', [
					[ side * 0.06, 1.02 - k * 0.03, zOff ],
					[ side * 0.54, 1.04 - k * 0.05, zOff - 0.08 ],
					[ side * 0.96, 0.74 - k * 0.08, zOff - 0.16 ],
					[ side * 1.12, 0.18 - k * 0.12, zOff - 0.24 ]
				], {
					rootWidth: 0.34,
					midWidth: 0.39,
					rootThickness: 0.14,
					diamondSharpness: 0.20,
					swayScale: 0.26,
					useSecondary: k === 1,
					upHint: [ side * 0.5, 0.85, - 0.15 ]
				} );

			}

		}

		// Zone C: Long flowing shoulder-draping side locks (5 per side = 10)
		for ( let side = - 1; side <= 1; side += 2 ) {

			for ( let k = 0; k < 5; k ++ ) {

				const zRoot = 0.34 - k * 0.22;
				const drop = 2.20 + k * 0.12 + jitter( 0.08 );
				addStrand( 'side', [
					[ side * ( 0.76 - k * 0.03 ), 0.84 - k * 0.05, zRoot ],
					[ side * 1.14, 0.22 - k * 0.06, zRoot - 0.08 ],
					[ side * 1.20, - drop * 0.32, zRoot - 0.16 ],
					[ side * 1.12, - drop * 0.68, zRoot - 0.14 ],
					[ side * ( 1.14 + jitter( 0.05 ) ), - drop, zRoot - 0.18 ]
				], {
					rootWidth: 0.32,
					midWidth: 0.39,
					rootThickness: 0.15,
					diamondSharpness: 0.24,
					waveAmp: 0.048,
					waveFreq: 1.35,
					wavePhase: k * 1.1 + side,
					segments: 20,
					swayScale: 0.92 + k * 0.05,
					twist: side * 0.32,
					useSecondary: k % 2 === 1,
					upHint: [ side, 0.15, - 0.18 ]
				} );

			}

		}

		// Zone D: Lush multi-layered long back cascade draping past shoulders (16 locks across 2 tiers)
		for ( let tier = 0; tier < 2; tier ++ ) {

			const count = tier === 0 ? 9 : 7;
			const depthMul = tier === 0 ? 1.20 : 1.05;
			const startY = tier === 0 ? 0.86 : 0.44;
			const baseDrop = tier === 0 ? 2.62 : 2.34;

			for ( let i = 0; i < count; i ++ ) {

				const frac = ( i / ( count - 1 ) ) * 2 - 1;
				const bx = frac * ( tier === 0 ? 0.84 : 0.70 );
				const bz = - Math.sqrt( Math.max( 0.22, 0.98 - bx * bx ) );
				const drop = baseDrop - Math.abs( frac ) * 0.24 + jitter( 0.10 );

				addStrand( 'back', [
					[ bx * 0.78, startY, bz * 0.80 ],
					[ bx * 1.08, startY - 0.60, bz * depthMul * 1.04 ],
					[ bx * 1.16, - drop * 0.30, bz * depthMul * 1.14 ],
					[ bx * 1.12, - drop * 0.66, bz * depthMul * 1.08 ],
					[ bx * 1.06 + jitter( 0.05 ), - drop, bz * depthMul * 0.98 ]
				], {
					rootWidth: tier === 0 ? 0.35 : 0.33,
					midWidth: 0.42,
					rootThickness: 0.15,
					diamondSharpness: 0.22,
					waveAmp: 0.045,
					waveFreq: 1.4,
					wavePhase: i * 0.95 + tier * 1.7,
					segments: 20,
					swayScale: 1.04 + ( tier === 0 ? 0.12 : 0.0 ),
					twist: frac * 0.32,
					useSecondary: tier === 1 || i % 3 === 1,
					upHint: [ bx * 0.4, 0.2, - 0.9 ]
				} );

			}

		}

		// Layer 3: Delicate flyaway wisps (10 wisps)
		for ( let side = - 1; side <= 1; side += 2 ) {

			addFlyaway( 'bang', [
				[ side * 0.10, 0.92, 0.50 ],
				[ side * 0.36, 0.68, 1.02 ],
				[ side * 0.66, 0.26, 1.08 ],
				[ side * 0.88, - 0.24, 0.86 ]
			], { waveAmp: 0.025, waveFreq: 1.4, upHint: [ side * 0.55, 0.35, 0.78 ] } );

			addFlyaway( 'side', [
				[ side * 0.80, 0.70, 0.26 ],
				[ side * 1.22, 0.12, 0.24 ],
				[ side * 1.26, - 0.86, 0.16 ],
				[ side * 1.20, - 1.92, 0.10 ]
			], { waveAmp: 0.055, waveFreq: 1.7, segments: 16, swayScale: 1.12, upHint: [ side, 0.1, 0.1 ] } );

			addFlyaway( 'back', [
				[ side * 0.42, 0.78, - 0.74 ],
				[ side * 0.56, 0.10, - 1.26 ],
				[ side * 0.62, - 1.08, - 1.32 ],
				[ side * 0.58, - 2.35, - 1.18 ]
			], { waveAmp: 0.055, waveFreq: 1.8, segments: 16, swayScale: 1.18, upHint: [ side * 0.4, 0.15, - 0.9 ] } );

		}

		addFlyaway( 'crown', [
			[ - 0.08, 1.02, 0.16 ], [ - 0.36, 1.10, - 0.04 ], [ - 0.72, 0.94, - 0.26 ], [ - 1.04, 0.56, - 0.42 ]
		], { swayScale: 0.62, upHint: [ - 0.4, 0.9, - 0.1 ] } );
		addFlyaway( 'crown', [
			[ 0.10, 1.02, 0.14 ], [ 0.40, 1.10, - 0.06 ], [ 0.76, 0.92, - 0.28 ], [ 1.06, 0.54, - 0.44 ]
		], { swayScale: 0.62, upHint: [ 0.4, 0.9, - 0.1 ] } );
		addFlyaway( 'back', [
			[ 0.02, 0.74, - 0.86 ], [ 0.06, 0.04, - 1.30 ], [ 0.04, - 1.18, - 1.34 ], [ 0.08, - 2.52, - 1.22 ]
		], { waveAmp: 0.05, waveFreq: 1.9, segments: 16, swayScale: 1.22, upHint: [ 0, 0.2, - 0.98 ] } );
		addFlyaway( 'bang', [
			[ - 0.02, 0.92, 0.52 ], [ 0.12, 0.70, 1.04 ], [ 0.26, 0.46, 1.14 ], [ 0.38, 0.26, 1.06 ]
		], { upHint: [ 0.2, 0.4, 0.9 ] } );

		return { strands, shell, ponytailAnchor: null, twinTailAnchors: null, bunAnchor: null };

	}

	// =========================================================================
	// 5. SIDE_PART_SHORT — Classic Pixar/Cinema Short Side-Parted Swept Quiff
	// =========================================================================
	if ( styleKey === HAIR_STYLES.SIDE_PART_SHORT ) {

		const shell = {
			crownLift: 1.07,
			occiputFullness: 1.06,
			sideWidthScale: 1.04,
			foreheadPhi: 0.92,
			napePhi: 2.26
		};

		// Zone A: 7 sculpted swept quiff & side-part front locks (part at x = -0.34)
		for ( let i = 0; i < 7; i ++ ) {

			const u = i / 6;
			const rx = MathUtils.lerp( - 0.54, 0.44, u );
			const isMajor = rx >= - 0.30;
			const sweepX = isMajor ? 0.40 : - 0.20;
			const quiffArc = isMajor ? ( 0.14 + ( 1 - Math.abs( u - 0.58 ) * 1.7 ) * 0.14 ) : 0.02;
			const absX = Math.abs( rx );

			addStrand( 'bang', [
				[ rx * 0.80, 0.88 - absX * 0.08, 0.44 - absX * 0.14 ],
				[ rx * 0.92 + sweepX * 0.36, 0.88 + quiffArc, 0.84 - absX * 0.14 ],
				[ rx * 0.98 + sweepX * 0.84, 0.66 + quiffArc * 0.42, 1.04 - absX * 0.18 ],
				[ rx * 1.00 + sweepX * 1.08, 0.38 - absX * 0.08 + jitter( 0.025 ), 0.94 - absX * 0.22 ]
			], {
				rootWidth: 0.27,
				midWidth: 0.32,
				rootThickness: 0.14,
				diamondSharpness: 0.34,
				swayScale: 0.30,
				useSecondary: i === 2 || i === 4,
				upHint: [ rx * 0.3, 0.76, 0.62 ]
			} );

		}

		// Zone B: Directional swept crown tufts (7 locks hugging skull <= 1.20R)
		for ( let i = 0; i < 7; i ++ ) {

			const cx = MathUtils.lerp( - 0.56, 0.56, i / 6 );
			const absX = Math.abs( cx );
			addStrand( 'crown', [
				[ cx * 0.64, 0.96 - absX * 0.08, 0.24 - absX * 0.10 ],
				[ cx * 0.84 + 0.14, 1.11 - absX * 0.09, - 0.18 ],
				[ cx * 0.96 + 0.18, 0.92 - absX * 0.10, - 0.68 ],
				[ cx * 0.94 + 0.12, 0.46 - absX * 0.08, - 1.04 ]
			], {
				rootWidth: 0.31,
				midWidth: 0.35,
				rootThickness: 0.14,
				diamondSharpness: 0.30,
				swayScale: 0.18,
				useSecondary: i % 2 === 1,
				upHint: [ cx * 0.3, 0.95, - 0.2 ]
			} );

		}

		// Zone C: Clean tapered temple sides above/around ears (4 per side = 8)
		for ( let side = - 1; side <= 1; side += 2 ) {

			for ( let k = 0; k < 4; k ++ ) {

				const zRoot = 0.40 - k * 0.25;
				addStrand( 'side', [
					[ side * ( 0.80 - k * 0.03 ), 0.68 - k * 0.08, zRoot ],
					[ side * 1.06, 0.38 - k * 0.10, zRoot - 0.04 ],
					[ side * 1.08, 0.04 - k * 0.10, zRoot - 0.10 ],
					[ side * 0.99, - 0.26 - k * 0.08 + jitter( 0.025 ), zRoot - 0.14 ]
				], {
					rootWidth: 0.25,
					midWidth: 0.28,
					rootThickness: 0.11,
					diamondSharpness: 0.32,
					swayScale: 0.22,
					useSecondary: k === 1 || k === 3,
					upHint: [ side, 0.2, 0.08 ]
				} );

			}

		}

		// Zone D: Clean tapered occipital & nape back locks (8 locks across 2 tiers)
		for ( let tier = 0; tier < 2; tier ++ ) {

			const count = 4;
			const startY = tier === 0 ? 0.56 : 0.14;
			const endY = tier === 0 ? - 0.26 : - 0.66;

			for ( let i = 0; i < count; i ++ ) {

				const frac = ( i / ( count - 1 ) ) * 2 - 1;
				const bx = frac * ( tier === 0 ? 0.72 : 0.58 );
				const bz = - Math.sqrt( Math.max( 0.25, 0.96 - bx * bx ) );
				addStrand( 'back', [
					[ bx * 0.86, startY, bz * 0.88 ],
					[ bx * 1.06, MathUtils.lerp( startY, endY, 0.35 ), bz * 1.10 ],
					[ bx * 1.07, MathUtils.lerp( startY, endY, 0.70 ), bz * 1.10 ],
					[ bx * 0.98, endY + jitter( 0.025 ), bz * 1.00 ]
				], {
					rootWidth: 0.32,
					midWidth: 0.35,
					rootThickness: 0.13,
					diamondSharpness: 0.32,
					swayScale: 0.26,
					useSecondary: ( i + tier ) % 2 === 1,
					upHint: [ bx * 0.4, 0.2, - 0.9 ]
				} );

			}

		}

		// Layer 3: Delicate flyaway wisps (8 crisp styling wisps)
		addFlyaway( 'bang', [
			[ - 0.26, 0.90, 0.46 ], [ - 0.02, 1.06, 0.86 ], [ 0.26, 0.84, 1.08 ], [ 0.46, 0.56, 1.02 ]
		], { swayScale: 0.52, upHint: [ 0.1, 0.75, 0.66 ] } );
		addFlyaway( 'bang', [
			[ - 0.06, 0.88, 0.48 ], [ 0.16, 0.98, 0.88 ], [ 0.42, 0.74, 1.06 ], [ 0.60, 0.48, 0.96 ]
		], { swayScale: 0.52, upHint: [ 0.3, 0.72, 0.62 ] } );
		addFlyaway( 'bang', [
			[ - 0.40, 0.84, 0.42 ], [ - 0.58, 0.70, 0.78 ], [ - 0.74, 0.48, 0.86 ], [ - 0.84, 0.24, 0.78 ]
		], { swayScale: 0.48, upHint: [ - 0.5, 0.55, 0.66 ] } );

		for ( let side = - 1; side <= 1; side += 2 ) {

			addFlyaway( 'side', [
				[ side * 0.82, 0.56, 0.32 ],
				[ side * 1.09, 0.26, 0.30 ],
				[ side * 1.11, - 0.04, 0.24 ],
				[ side * 1.02, - 0.30, 0.20 ]
			], { swayScale: 0.46, upHint: [ side, 0.2, 0.1 ] } );

		}

		addFlyaway( 'crown', [
			[ - 0.28, 0.96, 0.12 ], [ - 0.04, 1.16, - 0.22 ], [ 0.18, 1.02, - 0.66 ], [ 0.26, 0.62, - 1.04 ]
		], { swayScale: 0.42, upHint: [ 0.1, 0.95, - 0.25 ] } );
		addFlyaway( 'back', [
			[ - 0.18, 0.28, - 0.96 ], [ - 0.22, - 0.08, - 1.14 ], [ - 0.20, - 0.44, - 1.12 ], [ - 0.16, - 0.70, - 1.02 ]
		], { swayScale: 0.48, upHint: [ - 0.2, 0.15, - 0.96 ] } );
		addFlyaway( 'back', [
			[ 0.22, 0.28, - 0.96 ], [ 0.26, - 0.08, - 1.14 ], [ 0.24, - 0.44, - 1.12 ], [ 0.20, - 0.70, - 1.02 ]
		], { swayScale: 0.48, upHint: [ 0.2, 0.15, - 0.96 ] } );

		return { strands, shell, ponytailAnchor: null, twinTailAnchors: null, bunAnchor: null };

	}

	// =========================================================================
	// 6. TWIN_TAILS — Anime Twin-Tails with Dual Hair Ties & Bouncing Arched Tails
	// =========================================================================
	if ( styleKey === HAIR_STYLES.TWIN_TAILS ) {

		const shell = {
			crownLift: 1.07,
			occiputFullness: 1.07,
			sideWidthScale: 1.06,
			foreheadPhi: 0.94,
			napePhi: 2.34
		};
		const twinTailAnchors = [
			[ 0.88, 0.56, - 0.58 ],
			[ - 0.88, 0.56, - 0.58 ]
		];

		// Zone A: 7 layered anime straight/feathered bangs
		const bangX = [ - 0.56, - 0.36, - 0.18, 0.0, 0.18, 0.36, 0.56 ];

		for ( let i = 0; i < bangX.length; i ++ ) {

			const bx = bangX[ i ];
			const absX = Math.abs( bx );
			const tipY = absX > 0.45 ? 0.14 : ( 0.24 + ( 0.4 - absX ) * 0.05 + jitter( 0.025 ) );
			addStrand( 'bang', [
				[ bx * 0.74, 0.90 - absX * 0.10, 0.50 - absX * 0.16 ],
				[ bx * 0.94, 0.68 - absX * 0.08, 0.98 - absX * 0.17 ],
				[ bx * 0.98, 0.44 - absX * 0.08, 1.12 - absX * 0.19 ],
				[ bx * 0.95 + Math.sign( bx ) * 0.04, tipY, 1.08 - absX * 0.21 ]
			], {
				rootWidth: 0.25,
				midWidth: 0.29,
				rootThickness: 0.12,
				diamondSharpness: 0.46,
				swayScale: 0.52,
				useSecondary: i === 1 || i === 5,
				upHint: [ bx * 0.45, 0.38, 0.90 ]
			} );

		}

		// Zone B: Cheek-framing hime/anime side locks (3 per side = 6)
		for ( let side = - 1; side <= 1; side += 2 ) {

			for ( let k = 0; k < 3; k ++ ) {

				addStrand( 'side', [
					[ side * 0.76, 0.62 - k * 0.10, 0.46 - k * 0.12 ],
					[ side * ( 1.05 + k * 0.03 ), 0.18 - k * 0.08, 0.54 - k * 0.10 ],
					[ side * ( 1.04 + k * 0.02 ), - 0.36 - k * 0.08, 0.50 - k * 0.08 ],
					[ side * 0.90, - 0.88 - k * 0.12 + jitter( 0.04 ), 0.46 - k * 0.06 ]
				], {
					rootWidth: 0.22 - k * 0.02,
					midWidth: 0.26 - k * 0.02,
					rootThickness: 0.11,
					diamondSharpness: 0.44,
					swayScale: 0.82,
					twist: side * 0.24,
					upHint: [ side, 0.12, 0.40 ]
				} );

			}

		}

		// Zone C: Center-parted scalp ribbons sweeping into left & right ties (4 per side = 8)
		for ( let tIdx = 0; tIdx < 2; tIdx ++ ) {

			const side = tIdx === 0 ? 1 : - 1;
			const anchor = twinTailAnchors[ tIdx ];

			for ( let k = 0; k < 4; k ++ ) {

				const zStart = 0.28 - k * 0.34;
				const yStart = 0.94 - k * 0.18;
				addStrand( 'crown', [
					[ side * ( 0.06 + k * 0.06 ), yStart, zStart ],
					[ side * 0.48, yStart + 0.06 - k * 0.04, MathUtils.lerp( zStart, anchor[ 2 ], 0.38 ) ],
					[ side * 0.76, MathUtils.lerp( yStart, anchor[ 1 ], 0.68 ) + 0.10, MathUtils.lerp( zStart, anchor[ 2 ], 0.74 ) ],
					[ anchor[ 0 ] - side * 0.05, anchor[ 1 ], anchor[ 2 ] + 0.04 ]
				], {
					rootWidth: 0.30,
					midWidth: 0.28,
					tipWidth: 0.12,
					rootThickness: 0.13,
					diamondSharpness: 0.24,
					swayScale: 0.08,
					upHint: [ side * 0.6, 0.78, - 0.2 ]
				} );

			}

		}

		// Zone D: Twin bouncing arched tails (9 cascading strands per tail = 18 clumps!)
		for ( let tIdx = 0; tIdx < 2; tIdx ++ ) {

			const side = tIdx === 0 ? 1 : - 1;

			for ( let i = 0; i < 9; i ++ ) {

				const isCore = i < 4;
				const a = ( i / 9 ) * TWO_PI + tIdx * 0.7;
				const ringR = isCore ? 0.07 : 0.13;
				const lx = Math.cos( a ) * ringR * 0.75;
				const ly = Math.sin( a ) * ringR;
				const archOut = ( isCore ? 0.44 : 0.56 ) + jitter( 0.06 );
				const archUp = ( isCore ? 0.28 : 0.36 ) + Math.sin( a ) * 0.08;
				const dropLen = ( isCore ? 2.48 : 2.26 ) + jitter( 0.14 );
				const flareTip = side * ( archOut * 1.42 + Math.cos( a ) * 0.24 );

				addStrand( 'twinTail', [
					[ 0.0, ly * 0.45, lx * 0.45 ],
					[ side * archOut * 0.72, archUp, - 0.16 + lx * 1.4 ],
					[ side * archOut * 1.32, - dropLen * 0.26, - 0.34 + lx * 2.2 ],
					[ side * archOut * 1.46 + jitter( 0.05 ), - dropLen * 0.66, - 0.28 + lx * 2.0 ],
					[ flareTip + jitter( 0.06 ), - dropLen, - 0.18 + lx * 1.5 ]
				], {
					rootWidth: isCore ? 0.25 : 0.22,
					midWidth: isCore ? 0.34 : 0.30,
					tipWidth: 0.013,
					rootThickness: 0.13,
					diamondSharpness: 0.38,
					waveAmp: 0.055,
					waveFreq: 1.6,
					wavePhase: a,
					segments: 18,
					swayScale: 1.05 + ( i % 3 ) * 0.12,
					twist: side * 0.48,
					twinTailIndex: tIdx,
					upHint: [ side * 0.85, 0.45, - 0.35 ]
				} );

			}

		}

		// Layer 3: Delicate flyaway wisps (10 wisps — bangs, temples, crown & twin-tail trailing wisps)
		addFlyaway( 'bang', [
			[ - 0.12, 0.88, 0.52 ], [ - 0.04, 0.66, 1.04 ], [ 0.04, 0.42, 1.16 ], [ 0.10, 0.24, 1.10 ]
		], { upHint: [ 0, 0.35, 0.94 ] } );
		addFlyaway( 'bang', [
			[ 0.24, 0.86, 0.50 ], [ 0.32, 0.64, 0.98 ], [ 0.40, 0.40, 1.10 ], [ 0.46, 0.20, 1.04 ]
		], { upHint: [ 0.35, 0.35, 0.88 ] } );

		for ( let side = - 1; side <= 1; side += 2 ) {

			addFlyaway( 'side', [
				[ side * 0.78, 0.58, 0.46 ],
				[ side * 1.08, 0.14, 0.58 ],
				[ side * 1.06, - 0.42, 0.56 ],
				[ side * 0.94, - 0.96, 0.50 ]
			], { waveAmp: 0.03, waveFreq: 1.5, upHint: [ side, 0.1, 0.45 ] } );

		}

		addFlyaway( 'crown', [
			[ 0.0, 1.02, 0.08 ], [ 0.08, 1.22, - 0.08 ], [ 0.18, 1.18, - 0.32 ], [ 0.24, 1.02, - 0.52 ]
		], { swayScale: 0.78, upHint: [ 0.2, 0.96, - 0.15 ] } );
		addFlyaway( 'back', [
			[ 0.0, 0.18, - 1.00 ], [ 0.04, - 0.18, - 1.14 ], [ 0.02, - 0.52, - 1.10 ], [ 0.06, - 0.78, - 1.00 ]
		], { swayScale: 0.65, upHint: [ 0, 0.15, - 0.98 ] } );

		for ( let tIdx = 0; tIdx < 2; tIdx ++ ) {

			const side = tIdx === 0 ? 1 : - 1;

			for ( let w = 0; w < 2; w ++ ) {

				const zShift = w === 0 ? 0.12 : - 0.14;
				addFlyaway( 'twinTail', [
					[ 0.0, 0.04, zShift * 0.3 ],
					[ side * 0.46, 0.40, - 0.16 + zShift ],
					[ side * 0.78, - 0.58, - 0.32 + zShift * 1.4 ],
					[ side * 0.84, - 1.62, - 0.26 + zShift ],
					[ side * 0.76, - 2.38, - 0.16 + zShift ]
				], {
					waveAmp: 0.065,
					waveFreq: 1.9,
					segments: 16,
					swayScale: 1.25,
					twinTailIndex: tIdx,
					upHint: [ side * 0.85, 0.45, - 0.35 ]
				} );

			}

		}

		return { strands, shell, ponytailAnchor: null, twinTailAnchors, bunAnchor: null };

	}

	// =========================================================================
	// 7. BRAIDED_CROWN — Sculpted Helical Braided Crown + Side Braid + Soft Bangs
	// =========================================================================
	if ( styleKey === HAIR_STYLES.BRAIDED_CROWN ) {

		const shell = {
			crownLift: 1.08,
			occiputFullness: 1.09,
			sideWidthScale: 1.06,
			foreheadPhi: 0.93,
			napePhi: 2.34
		};

		// Zone A: 6 soft romantic forehead curtain bangs
		const bangSpecs = [
			{ x: - 0.10, side: - 1, out: 0.38, tipY: 0.26 },
			{ x: - 0.32, side: - 1, out: 0.42, tipY: 0.08 },
			{ x: - 0.52, side: - 1, out: 0.30, tipY: - 0.26 },
			{ x: 0.10, side: 1, out: 0.38, tipY: 0.26 },
			{ x: 0.32, side: 1, out: 0.42, tipY: 0.08 },
			{ x: 0.52, side: 1, out: 0.30, tipY: - 0.26 }
		];

		for ( let i = 0; i < bangSpecs.length; i ++ ) {

			const b = bangSpecs[ i ];
			const absX = Math.abs( b.x );
			addStrand( 'bang', [
				[ b.x * 0.74, 0.88 - absX * 0.08, 0.50 - absX * 0.16 ],
				[ b.x * 0.94 + b.side * b.out * 0.35, 0.68 - absX * 0.08, 1.00 - absX * 0.15 ],
				[ b.x * 0.98 + b.side * b.out * 0.76, MathUtils.lerp( 0.54, b.tipY, 0.52 ), 1.11 - absX * 0.18 ],
				[ b.x * 0.94 + b.side * b.out, b.tipY + jitter( 0.025 ), 1.04 - absX * 0.19 ]
			], {
				rootWidth: 0.26,
				midWidth: 0.30,
				rootThickness: 0.13,
				diamondSharpness: 0.22,
				swayScale: 0.54,
				twist: b.side * 0.25,
				useSecondary: i === 1 || i === 4,
				upHint: [ b.side * 0.55, 0.36, 0.78 ]
			} );

		}

		// Zone B: Twin 3-strand helical crown halo braids wrapping proudly left & right over upper cranium (6 braided clumps)
		for ( let side = - 1; side <= 1; side += 2 ) {

			addHelicalBraid( [
				[ side * 0.08, 1.04, 0.56 ],
				[ side * 0.66, 0.98, 0.44 ],
				[ side * 1.07, 0.80, 0.00 ],
				[ side * 0.96, 0.62, - 0.66 ],
				[ side * 0.42, 0.38, - 1.08 ],
				[ 0.0, 0.24, - 1.15 ]
			], {
				braidAmp: 0.062,
				braidCurl: 0.052,
				waveFreq: 4.5,
				segments: 30,
				strandWidth: 0.17,
				tipWidth: 0.09,
				swayScale: 0.06,
				phaseOffset: side > 0 ? 0 : 1.0,
				upHint: [ side * 0.55, 0.78, - 0.15 ]
			} );

		}

		// Zone C: Lush 3-strand helical side cascade braid draping gracefully over right shoulder (+X)
		addHelicalBraid( [
			[ 0.58, 0.24, - 0.88 ],
			[ 0.92, - 0.16, - 0.46 ],
			[ 0.96, - 0.74, 0.06 ],
			[ 0.82, - 1.38, 0.36 ],
			[ 0.74, - 1.98, 0.44 ],
			[ 0.70, - 2.36, 0.46 ]
		], {
			braidAmp: 0.072,
			braidCurl: 0.062,
			waveFreq: 5.0,
			segments: 34,
			strandWidth: 0.185,
			tipWidth: 0.065,
			swayScale: 0.54,
			upHint: [ 0.85, 0.2, 0.45 ]
		} );

		// Soft tapered tassel wisps fanning below the side braid tip
		for ( let k = 0; k < 3; k ++ ) {

			const off = ( k - 1 ) * 0.07;
			addStrand( 'back', [
				[ 0.70 + off * 0.3, - 2.28, 0.46 ],
				[ 0.72 + off * 0.8, - 2.48, 0.48 + Math.abs( off ) * 0.3 ],
				[ 0.70 + off * 1.1, - 2.72, 0.44 ]
			], {
				rootWidth: 0.14,
				midWidth: 0.16,
				tipWidth: 0.012,
				diamondSharpness: 0.32,
				swayScale: 0.88,
				useSecondary: k === 1,
				upHint: [ 0.7, 0.1, 0.7 ]
			} );

		}

		// Zone D: Smooth gathered crown & back locks feeding cleanly into the braided crown & side braid (10 locks)
		for ( let i = 0; i < 6; i ++ ) {

			const frac = ( i / 5 ) * 2 - 1;
			const rx = frac * 0.72;
			const bz = - Math.sqrt( Math.max( 0.22, 0.96 - rx * rx ) );
			addStrand( 'back', [
				[ rx * 0.78, 0.72, bz * 0.80 ],
				[ rx * 0.98 + 0.18, 0.34, bz * 1.08 ],
				[ MathUtils.lerp( rx * 0.90, 0.58, 0.55 ), 0.04, bz * 1.08 ],
				[ 0.56, - 0.10, - 0.86 ]
			], {
				rootWidth: 0.34,
				midWidth: 0.36,
				tipWidth: 0.14,
				rootThickness: 0.14,
				diamondSharpness: 0.20,
				swayScale: 0.14,
				useSecondary: i % 2 === 1,
				upHint: [ rx * 0.4, 0.25, - 0.9 ]
			} );

		}

		for ( let side = - 1; side <= 1; side += 2 ) {

			for ( let k = 0; k < 2; k ++ ) {

				addStrand( 'side', [
					[ side * 0.76, 0.54 - k * 0.14, 0.38 - k * 0.18 ],
					[ side * 1.04, 0.16 - k * 0.12, 0.40 - k * 0.14 ],
					[ side * 0.98, - 0.30 - k * 0.10, 0.34 - k * 0.12 ],
					[ side * 0.86, - 0.68 - k * 0.10, 0.28 - k * 0.08 ]
				], {
					rootWidth: 0.20,
					midWidth: 0.23,
					rootThickness: 0.10,
					diamondSharpness: 0.28,
					waveAmp: 0.036,
					waveFreq: 1.5,
					swayScale: 0.76,
					upHint: [ side, 0.15, 0.35 ]
				} );

			}

		}

		// Layer 3: Delicate romantic flyaway wisps (9 wisps)
		for ( let side = - 1; side <= 1; side += 2 ) {

			addFlyaway( 'bang', [
				[ side * 0.16, 0.88, 0.52 ],
				[ side * 0.40, 0.64, 1.02 ],
				[ side * 0.64, 0.32, 1.08 ],
				[ side * 0.78, - 0.06, 0.94 ]
			], { waveAmp: 0.028, waveFreq: 1.5, upHint: [ side * 0.5, 0.35, 0.8 ] } );

			addFlyaway( 'side', [
				[ side * 0.80, 0.50, 0.36 ],
				[ side * 1.08, 0.12, 0.44 ],
				[ side * 1.04, - 0.36, 0.42 ],
				[ side * 0.90, - 0.80, 0.36 ]
			], { waveAmp: 0.04, waveFreq: 1.8, upHint: [ side, 0.1, 0.4 ] } );

			addFlyaway( 'crown', [
				[ side * 0.46, 0.96, 0.30 ],
				[ side * 0.88, 0.92, - 0.06 ],
				[ side * 0.96, 0.72, - 0.56 ],
				[ side * 0.66, 0.44, - 0.96 ]
			], { swayScale: 0.38, upHint: [ side * 0.6, 0.75, - 0.2 ] } );

		}

		addFlyaway( 'back', [
			[ 0.62, 0.14, - 0.84 ],
			[ 1.00, - 0.26, - 0.36 ],
			[ 1.06, - 0.88, 0.16 ],
			[ 0.90, - 1.66, 0.46 ],
			[ 0.84, - 2.34, 0.50 ]
		], { waveAmp: 0.05, waveFreq: 2.2, segments: 16, swayScale: 0.96, upHint: [ 0.85, 0.2, 0.45 ] } );
		addFlyaway( 'back', [
			[ - 0.30, 0.32, - 0.96 ], [ - 0.26, - 0.08, - 1.16 ], [ - 0.16, - 0.46, - 1.12 ], [ - 0.06, - 0.72, - 1.02 ]
		], { swayScale: 0.55, upHint: [ - 0.25, 0.15, - 0.95 ] } );
		addFlyaway( 'bang', [
			[ 0.0, 0.90, 0.52 ], [ 0.12, 0.68, 1.04 ], [ 0.24, 0.44, 1.12 ], [ 0.34, 0.22, 1.04 ]
		], { upHint: [ 0.2, 0.38, 0.9 ] } );

		return {
			strands,
			shell,
			ponytailAnchor: null,
			twinTailAnchors: null,
			bunAnchor: null,
			braidTieAnchor: [ 0.70, - 2.28, 0.46 ]
		};

	}

	// =========================================================================
	// 8. CURLY_AFRO_PUFF — Rich Volumetric Layered Curly Coils & Stylized Puff Silhouette
	// =========================================================================
	if ( styleKey === HAIR_STYLES.CURLY_AFRO_PUFF ) {

		const shell = {
			crownLift: 1.18,
			occiputFullness: 1.16,
			sideWidthScale: 1.15,
			foreheadPhi: 0.91,
			napePhi: 2.38
		};

		// Zone A: Forehead curly fringe coils arching softly above brows (8 curls)
		for ( let i = 0; i < 8; i ++ ) {

			const frac = ( i / 7 ) * 2 - 1;
			const bx = frac * 0.68;
			const absX = Math.abs( bx );
			const curlDir = Math.sign( frac ) || 1;
			addStrand( 'curl', [
				[ bx * 0.78, 0.94 - absX * 0.12, 0.52 - absX * 0.16 ],
				[ bx * 0.98 + curlDir * 0.06, 0.80 - absX * 0.10, 0.96 - absX * 0.16 ],
				[ bx * 1.04 + curlDir * 0.10, 0.56 - absX * 0.12, 1.12 - absX * 0.18 ],
				[ bx * 1.02 + curlDir * 0.06, 0.36 - absX * 0.10 + jitter( 0.04 ), 1.06 - absX * 0.20 ]
			], {
				rootWidth: 0.26,
				midWidth: 0.30,
				tipWidth: 0.045,
				rootThickness: 0.20,
				diamondSharpness: 0.10,
				waveAmp: 0.068,
				curlAmp: 0.062,
				waveFreq: 2.4 + ( i % 2 ) * 0.4,
				wavePhase: i * 1.1,
				twist: 4.5,
				segments: 18,
				swayScale: 0.36,
				useSecondary: i % 2 === 1,
				upHint: [ bx * 0.4, 0.55, 0.82 ]
			} );

		}

		// Zone B: Crown & upper puff volumetric helical coil dome (14 plump layered coils)
		const goldenAngle = Math.PI * ( 3 - Math.sqrt( 5 ) );

		for ( let i = 0; i < 14; i ++ ) {

			const u = ( i + 0.5 ) / 14;
			const phi = MathUtils.lerp( 0.16, 1.12, Math.sqrt( u ) );
			const az = i * goldenAngle;
			const dx = Math.sin( phi ) * Math.sin( az );
			const dy = Math.cos( phi );
			const dz = Math.sin( phi ) * Math.cos( az );
			// Slight puff halo lift favoring top & upper sides
			const puffR = 1.34 + ( 1 - Math.abs( dz ) * 0.15 ) * 0.06 + jitter( 0.04 );
			const tangentX = Math.cos( az ) * 0.16;
			const tangentZ = - Math.sin( az ) * 0.16;

			addStrand( 'curl', [
				[ dx * 0.96, dy * 0.96, dz * 0.96 ],
				[ dx * 1.16 + tangentX * 0.4, dy * 1.18, dz * 1.16 + tangentZ * 0.4 ],
				[ dx * ( puffR - 0.04 ) + tangentX, dy * ( puffR - 0.02 ), dz * ( puffR - 0.04 ) + tangentZ ],
				[ dx * puffR + tangentX * 0.6, dy * ( puffR - 0.10 ), dz * puffR + tangentZ * 0.6 ]
			], {
				rootWidth: 0.34,
				midWidth: 0.40,
				tipWidth: 0.085,
				rootThickness: 0.28,
				diamondSharpness: 0.08,
				waveAmp: 0.088,
				curlAmp: 0.084,
				waveFreq: 2.5 + ( i % 3 ) * 0.35,
				wavePhase: i * 1.45,
				twist: 5.2,
				segments: 18,
				swayScale: 0.28,
				useSecondary: i % 3 === 1,
				upHint: [ dx, dy, dz ]
			} );

		}

		// Zone C: Temple & side volumetric curly puff coils (5 per side = 10)
		for ( let side = - 1; side <= 1; side += 2 ) {

			for ( let k = 0; k < 5; k ++ ) {

				const zRoot = 0.46 - k * 0.24;
				const yRoot = 0.56 - k * 0.10;
				const puffX = 1.30 + ( k <= 2 ? 0.08 : 0.0 ) + jitter( 0.04 );
				addStrand( 'curl', [
					[ side * 0.88, yRoot, zRoot ],
					[ side * 1.16, yRoot - 0.14, zRoot * 1.04 ],
					[ side * puffX, yRoot - 0.42, zRoot * 1.02 ],
					[ side * ( puffX - 0.14 ), yRoot - 0.72 + jitter( 0.04 ), zRoot * 0.96 ]
				], {
					rootWidth: 0.30,
					midWidth: 0.35,
					tipWidth: 0.065,
					rootThickness: 0.24,
					diamondSharpness: 0.10,
					waveAmp: 0.082,
					curlAmp: 0.076,
					waveFreq: 2.6 + ( k % 2 ) * 0.4,
					wavePhase: k * 1.3 + side,
					twist: side * 5.0,
					segments: 18,
					swayScale: 0.42,
					useSecondary: k % 2 === 1,
					upHint: [ side, 0.2, 0.05 ]
				} );

			}

		}

		// Zone D: Back & nape curly puff coils (8 curls rounding out occiput to nape)
		for ( let i = 0; i < 8; i ++ ) {

			const row = i < 4 ? 0 : 1;
			const frac = ( ( i % 4 ) / 3 ) * 2 - 1;
			const bx = frac * ( row === 0 ? 0.78 : 0.64 );
			const bz = - Math.sqrt( Math.max( 0.22, 0.98 - bx * bx ) );
			const startY = row === 0 ? 0.46 : - 0.04;
			const endY = row === 0 ? - 0.28 : - 0.74;

			addStrand( 'curl', [
				[ bx * 0.92, startY, bz * 0.92 ],
				[ bx * 1.18, MathUtils.lerp( startY, endY, 0.35 ), bz * 1.24 ],
				[ bx * 1.24, MathUtils.lerp( startY, endY, 0.70 ), bz * 1.32 ],
				[ bx * 1.10, endY + jitter( 0.04 ), bz * 1.18 ]
			], {
				rootWidth: 0.32,
				midWidth: 0.38,
				tipWidth: 0.07,
				rootThickness: 0.25,
				diamondSharpness: 0.10,
				waveAmp: 0.084,
				curlAmp: 0.078,
				waveFreq: 2.6,
				wavePhase: i * 1.25,
				twist: 4.8,
				segments: 18,
				swayScale: 0.40,
				useSecondary: i % 2 === 1,
				upHint: [ bx * 0.45, 0.2, - 0.9 ]
			} );

		}

		// Layer 3: Springy curly flyaway wisps catching rim light around silhouette (10 wisps)
		for ( let i = 0; i < 6; i ++ ) {

			const az = MathUtils.lerp( - 2.4, 2.4, i / 5 );
			const phi = 0.62 + ( i % 2 ) * 0.34;
			const dx = Math.sin( phi ) * Math.sin( az );
			const dy = Math.cos( phi );
			const dz = Math.sin( phi ) * Math.cos( az );
			addFlyaway( 'crown', [
				[ dx * 1.04, dy * 1.04, dz * 1.04 ],
				[ dx * 1.24, dy * 1.24, dz * 1.24 ],
				[ dx * 1.38, dy * 1.34, dz * 1.38 ],
				[ dx * 1.44, dy * 1.22, dz * 1.44 ]
			], {
				rootWidth: 0.068,
				midWidth: 0.074,
				waveAmp: 0.052,
				curlAmp: 0.050,
				waveFreq: 3.2,
				twist: 5.5,
				segments: 14,
				swayScale: 0.78,
				upHint: [ dx, dy, dz ]
			} );

		}

		for ( let side = - 1; side <= 1; side += 2 ) {

			addFlyaway( 'bang', [
				[ side * 0.34, 0.88, 0.56 ],
				[ side * 0.48, 0.70, 1.00 ],
				[ side * 0.58, 0.48, 1.14 ],
				[ side * 0.62, 0.30, 1.08 ]
			], { waveAmp: 0.042, curlAmp: 0.040, waveFreq: 2.8, swayScale: 0.72, upHint: [ side * 0.5, 0.4, 0.8 ] } );

			addFlyaway( 'side', [
				[ side * 0.86, 0.44, 0.34 ],
				[ side * 1.20, 0.14, 0.42 ],
				[ side * 1.32, - 0.24, 0.40 ],
				[ side * 1.20, - 0.60, 0.36 ]
			], { waveAmp: 0.048, curlAmp: 0.046, waveFreq: 3.0, swayScale: 0.86, upHint: [ side, 0.15, 0.3 ] } );

		}

		return { strands, shell, ponytailAnchor: null, twinTailAnchors: null, bunAnchor: null };

	}

	// =========================================================================
	// 9. WAVY_SHOULDER — Disney/Pixar S-Wave Shoulder-Length Layered Locks
	// =========================================================================
	if ( styleKey === HAIR_STYLES.WAVY_SHOULDER ) {

		const shell = {
			crownLift: 1.09,
			occiputFullness: 1.10,
			sideWidthScale: 1.08,
			foreheadPhi: 0.94,
			napePhi: 2.38
		};

		// Zone A: 7 sweeping wavy curtain bangs (off-center part at x = -0.20)
		for ( let i = 0; i < 7; i ++ ) {

			const u = i / 6;
			const rx = MathUtils.lerp( - 0.54, 0.52, u );
			const isMajor = rx >= - 0.20;
			const sweep = isMajor ? 0.32 : - 0.26;
			const absX = Math.abs( rx );
			const tipY = absX > 0.42 ? - 0.12 : ( 0.22 - absX * 0.12 );

			addStrand( 'bang', [
				[ rx * 0.74, 0.92 - absX * 0.08, 0.46 - absX * 0.15 ],
				[ rx * 0.94 + sweep * 0.34, 0.70 - absX * 0.08, 0.98 - absX * 0.16 ],
				[ rx * 0.98 + sweep * 0.74, MathUtils.lerp( 0.52, tipY, 0.55 ), 1.10 - absX * 0.19 ],
				[ rx * 0.94 + sweep, tipY + jitter( 0.03 ), 0.96 - absX * 0.20 ]
			], {
				rootWidth: 0.28,
				midWidth: 0.34,
				rootThickness: 0.14,
				diamondSharpness: 0.22,
				waveAmp: 0.048,
				waveFreq: 1.35,
				wavePhase: i * 0.8,
				segments: 16,
				swayScale: 0.56,
				useSecondary: i % 3 === 1,
				upHint: [ rx * 0.4, 0.42, 0.86 ]
			} );

		}

		// Zone B: Smooth parted crown layers flowing into upper waves (6 locks)
		for ( let side = - 1; side <= 1; side += 2 ) {

			for ( let k = 0; k < 3; k ++ ) {

				const zOff = 0.22 - k * 0.32;
				addStrand( 'crown', [
					[ side * 0.08, 1.02 - k * 0.03, zOff ],
					[ side * 0.56, 1.05 - k * 0.05, zOff - 0.08 ],
					[ side * 0.98, 0.74 - k * 0.08, zOff - 0.18 ],
					[ side * 1.16, 0.14 - k * 0.10, zOff - 0.24 ]
				], {
					rootWidth: 0.35,
					midWidth: 0.40,
					rootThickness: 0.15,
					diamondSharpness: 0.18,
					waveAmp: 0.038,
					waveFreq: 1.2,
					wavePhase: k * 1.2,
					segments: 16,
					swayScale: 0.28,
					useSecondary: k === 1,
					upHint: [ side * 0.5, 0.85, - 0.15 ]
				} );

			}

		}

		// Zone C: Shoulder-length Disney S-wave side locks (5 per side = 10)
		for ( let side = - 1; side <= 1; side += 2 ) {

			for ( let k = 0; k < 5; k ++ ) {

				const zRoot = 0.38 - k * 0.22;
				const drop = 1.42 + k * 0.08 + jitter( 0.06 );
				addStrand( 'side', [
					[ side * ( 0.75 - k * 0.03 ), 0.80 - k * 0.05, zRoot ],
					[ side * 1.16, 0.24 - k * 0.05, zRoot - 0.04 ],
					[ side * 1.24, - drop * 0.34, zRoot - 0.10 ],
					[ side * 1.16, - drop * 0.70, zRoot - 0.06 ],
					[ side * 1.06, - drop, zRoot + 0.02 ]
				], {
					rootWidth: 0.33,
					midWidth: 0.40,
					rootThickness: 0.16,
					diamondSharpness: 0.20,
					waveAmp: 0.095,
					curlAmp: 0.028,
					waveFreq: 2.0 + ( k % 2 ) * 0.25,
					wavePhase: k * 1.15 + ( side > 0 ? 0 : Math.PI * 0.5 ),
					twist: side * 0.45,
					segments: 20,
					swayScale: 0.78 + k * 0.04,
					useSecondary: k % 2 === 1,
					upHint: [ side, 0.18, - 0.10 ]
				} );

			}

		}

		// Zone D: Layered shoulder-length S-wave back cascade (12 locks across 2 tiers)
		for ( let tier = 0; tier < 2; tier ++ ) {

			const count = tier === 0 ? 7 : 5;
			const startY = tier === 0 ? 0.78 : 0.34;
			const baseDrop = tier === 0 ? 1.56 : 1.38;
			const depthMul = tier === 0 ? 1.22 : 1.08;

			for ( let i = 0; i < count; i ++ ) {

				const frac = ( i / ( count - 1 ) ) * 2 - 1;
				const bx = frac * ( tier === 0 ? 0.80 : 0.66 );
				const bz = - Math.sqrt( Math.max( 0.22, 0.98 - bx * bx ) );
				const drop = baseDrop - Math.abs( frac ) * 0.14 + jitter( 0.06 );

				addStrand( 'back', [
					[ bx * 0.82, startY, bz * 0.84 ],
					[ bx * 1.10, startY - 0.48, bz * depthMul * 1.06 ],
					[ bx * 1.18, - drop * 0.34, bz * depthMul * 1.14 ],
					[ bx * 1.12, - drop * 0.70, bz * depthMul * 1.08 ],
					[ bx * 1.00, - drop, bz * depthMul * 0.96 ]
				], {
					rootWidth: 0.35,
					midWidth: 0.43,
					rootThickness: 0.16,
					diamondSharpness: 0.20,
					waveAmp: 0.102,
					curlAmp: 0.032,
					waveFreq: 2.15 + ( i % 2 ) * 0.2,
					wavePhase: i * 0.95 + tier * 1.6,
					twist: frac * 0.38,
					segments: 20,
					swayScale: 0.84 + ( tier === 0 ? 0.10 : 0.0 ),
					useSecondary: ( i + tier ) % 2 === 1,
					upHint: [ bx * 0.4, 0.2, - 0.9 ]
				} );

			}

		}

		// Layer 3: Delicate S-wave flyaway wisps (10 wisps)
		addFlyaway( 'bang', [
			[ - 0.18, 0.90, 0.48 ], [ 0.04, 0.68, 1.02 ], [ 0.30, 0.40, 1.14 ], [ 0.54, 0.12, 1.02 ]
		], { waveAmp: 0.042, waveFreq: 1.7, upHint: [ 0.2, 0.4, 0.88 ] } );
		addFlyaway( 'bang', [
			[ - 0.28, 0.88, 0.48 ], [ - 0.48, 0.64, 0.94 ], [ - 0.68, 0.30, 1.02 ], [ - 0.82, - 0.08, 0.90 ]
		], { waveAmp: 0.042, waveFreq: 1.7, upHint: [ - 0.5, 0.38, 0.78 ] } );

		for ( let side = - 1; side <= 1; side += 2 ) {

			addFlyaway( 'side', [
				[ side * 0.78, 0.68, 0.34 ],
				[ side * 1.22, 0.14, 0.32 ],
				[ side * 1.30, - 0.62, 0.26 ],
				[ side * 1.16, - 1.46, 0.32 ]
			], { waveAmp: 0.075, waveFreq: 2.2, segments: 16, swayScale: 1.04, upHint: [ side, 0.15, 0.2 ] } );

			addFlyaway( 'side', [
				[ side * 0.82, 0.52, - 0.14 ],
				[ side * 1.24, 0.02, - 0.20 ],
				[ side * 1.32, - 0.74, - 0.22 ],
				[ side * 1.18, - 1.52, - 0.18 ]
			], { waveAmp: 0.078, waveFreq: 2.3, segments: 16, swayScale: 1.08, upHint: [ side, 0.15, - 0.15 ] } );

		}

		for ( let i = 0; i < 4; i ++ ) {

			const frac = ( i / 3 ) * 2 - 1;
			const bx = frac * 0.58;
			const bz = - Math.sqrt( Math.max( 0.28, 0.96 - bx * bx ) );
			addFlyaway( 'back', [
				[ bx * 0.84, 0.66, bz * 0.86 ],
				[ bx * 1.14, 0.04, bz * 1.26 ],
				[ bx * 1.20, - 0.76, bz * 1.32 ],
				[ bx * 1.08, - 1.58, bz * 1.18 ]
			], { waveAmp: 0.078, waveFreq: 2.3, segments: 16, swayScale: 1.12, upHint: [ bx * 0.4, 0.15, - 0.9 ] } );

		}

		return { strands, shell, ponytailAnchor: null, twinTailAnchors: null, bunAnchor: null };

	}

	// =========================================================================
	// 10. HIGH_BUN_UPDO — Swept-Up Sleek Volume + Sculpted Top Bun + Ribbon + Temple Wisps
	// =========================================================================
	const shell = {
		crownLift: 1.06,
		occiputFullness: 1.06,
		sideWidthScale: 1.04,
		foreheadPhi: 0.91,
		napePhi: 2.28
	};
	const bunAnchor = [ 0.0, 1.15, - 0.22 ];

	// Zone A: 5 delicate swept forehead bangs framing the upper brow
	const updoBangX = [ - 0.44, - 0.20, 0.04, 0.26, 0.46 ];

	for ( let i = 0; i < updoBangX.length; i ++ ) {

		const bx = updoBangX[ i ];
		const absX = Math.abs( bx );
		const sweep = bx >= - 0.16 ? 0.18 : - 0.18;
		addStrand( 'bang', [
			[ bx * 0.76, 0.88 - absX * 0.10, 0.48 - absX * 0.16 ],
			[ bx * 0.94 + sweep * 0.34, 0.70 - absX * 0.08, 0.98 - absX * 0.16 ],
			[ bx * 0.98 + sweep * 0.76, 0.48 - absX * 0.08, 1.12 - absX * 0.18 ],
			[ bx * 0.94 + sweep, 0.28 - absX * 0.10 + jitter( 0.025 ), 1.08 - absX * 0.18 ]
		], {
			rootWidth: 0.21,
			midWidth: 0.24,
			rootThickness: 0.10,
			diamondSharpness: 0.34,
			swayScale: 0.48,
			upHint: [ bx * 0.4, 0.40, 0.88 ]
		} );

	}

	// Zone B: Delicate ear-front temple framing wisps (3 per side = 6)
	for ( let side = - 1; side <= 1; side += 2 ) {

		for ( let k = 0; k < 3; k ++ ) {

			addStrand( 'side', [
				[ side * 0.76, 0.54 - k * 0.12, 0.42 - k * 0.12 ],
				[ side * ( 1.02 + k * 0.03 ), 0.16 - k * 0.10, 0.48 - k * 0.10 ],
				[ side * 0.98, - 0.28 - k * 0.10, 0.44 - k * 0.08 ],
				[ side * 0.86, - 0.64 - k * 0.10 + jitter( 0.03 ), 0.40 - k * 0.06 ]
			], {
				rootWidth: 0.15 - k * 0.02,
				midWidth: 0.18 - k * 0.02,
				rootThickness: 0.08,
				diamondSharpness: 0.32,
				waveAmp: 0.042,
				waveFreq: 1.45,
				wavePhase: k * 1.3 + side,
				swayScale: 0.84,
				twist: side * 0.42,
				upHint: [ side, 0.12, 0.42 ]
			} );

		}

	}

	// Zone C: Sleek swept-up scalp ribbons converging cleanly from temples & nape into top bun (12 locks)
	for ( let i = 0; i < 12; i ++ ) {

		const az = ( i / 12 ) * TWO_PI + 0.14;
		const sinAz = Math.sin( az );
		const cosAz = Math.cos( az );
		const phiStart = _evaluateHairlinePhi( az, 0.96, 2.26 ) - 0.08;
		const sx = Math.sin( phiStart ) * sinAz * 1.04;
		const sy = Math.cos( phiStart ) * 1.04;
		const sz = Math.sin( phiStart ) * cosAz * 1.04;
		const midPhi = phiStart * 0.46;
		const mx = Math.sin( midPhi ) * sinAz * 1.09;
		const my = Math.cos( midPhi ) * 1.09;
		const mz = Math.sin( midPhi ) * cosAz * 1.09;

		addStrand( 'crown', [
			[ sx, sy, sz ],
			[ mx, my, mz ],
			[ MathUtils.lerp( mx, bunAnchor[ 0 ], 0.62 ), MathUtils.lerp( my, bunAnchor[ 1 ], 0.68 ) + 0.05, MathUtils.lerp( mz, bunAnchor[ 2 ], 0.62 ) ],
			[ bunAnchor[ 0 ] + sinAz * 0.12, bunAnchor[ 1 ] + 0.02, bunAnchor[ 2 ] + cosAz * 0.12 ]
		], {
			rootWidth: 0.28,
			midWidth: 0.26,
			tipWidth: 0.12,
			rootThickness: 0.11,
			diamondSharpness: 0.18,
			swayScale: 0.05,
			upHint: [ sinAz, 0.6, cosAz ]
		} );

	}

	// Zone D: Sculpted Top Bun (8 spiraling coiled hair ribbons in local bun space)
	for ( let i = 0; i < 8; i ++ ) {

		const baseA = ( i / 8 ) * TWO_PI;
		const isUpper = i % 2 === 1;
		const rBot = isUpper ? 0.28 : 0.36;
		const rMid = isUpper ? 0.34 : 0.42;
		const rTop = isUpper ? 0.14 : 0.24;
		const yBot = isUpper ? 0.12 : 0.02;
		const yMid = isUpper ? 0.24 : 0.16;
		const yTop = isUpper ? 0.33 : 0.28;
		const pts = [];

		for ( let k = 0; k < 6; k ++ ) {

			const f = k / 5;
			const a = baseA + f * Math.PI * 1.45;
			const r = f < 0.5
				? MathUtils.lerp( rBot, rMid, f * 2 )
				: MathUtils.lerp( rMid, rTop, ( f - 0.5 ) * 2 );
			const y = f < 0.5
				? MathUtils.lerp( yBot, yMid, f * 2 )
				: MathUtils.lerp( yMid, yTop, ( f - 0.5 ) * 2 );
			pts.push( [ Math.sin( a ) * r, y, Math.cos( a ) * r ] );

		}

		addStrand( 'bun', pts, {
			rootWidth: 0.22,
			midWidth: 0.26,
			tipWidth: 0.04,
			rootThickness: 0.14,
			diamondSharpness: 0.16,
			twist: 1.6,
			segments: 18,
			swayScale: 0.04,
			inBun: true,
			upHint: [ Math.sin( baseA ), 0.65, Math.cos( baseA ) ]
		} );

	}

	// Layer 3: Delicate updo flyaway wisps (9 wisps — hairline, temples, nape baby-hairs & bun halo)
	addFlyaway( 'bang', [
		[ - 0.18, 0.88, 0.52 ], [ - 0.04, 0.66, 1.02 ], [ 0.10, 0.44, 1.12 ], [ 0.20, 0.26, 1.04 ]
	], { upHint: [ 0.1, 0.4, 0.9 ] } );

	for ( let side = - 1; side <= 1; side += 2 ) {

		addFlyaway( 'side', [
			[ side * 0.78, 0.48, 0.42 ],
			[ side * 1.08, 0.08, 0.50 ],
			[ side * 1.02, - 0.36, 0.48 ],
			[ side * 0.90, - 0.76, 0.44 ]
		], { waveAmp: 0.046, waveFreq: 1.8, swayScale: 0.96, upHint: [ side, 0.1, 0.45 ] } );

		addFlyaway( 'back', [
			[ side * 0.36, - 0.58, - 0.80 ],
			[ side * 0.42, - 0.72, - 0.90 ],
			[ side * 0.38, - 0.86, - 0.84 ],
			[ side * 0.30, - 0.94, - 0.76 ]
		], { rootWidth: 0.055, midWidth: 0.06, waveAmp: 0.024, waveFreq: 1.6, swayScale: 0.75, upHint: [ side * 0.4, - 0.3, - 0.85 ] } );

		addFlyaway( 'bun', [
			[ side * 0.34, 0.08, - 0.10 ],
			[ side * 0.45, 0.24, 0.12 ],
			[ side * 0.24, 0.38, 0.32 ],
			[ - side * 0.08, 0.36, 0.24 ]
		], { swayScale: 0.24, inBun: true, upHint: [ side * 0.5, 0.8, 0.2 ] } );

	}

	addFlyaway( 'crown', [
		[ - 0.22, 0.96, 0.28 ], [ - 0.18, 1.12, - 0.02 ], [ - 0.08, 1.22, - 0.22 ], [ 0.06, 1.26, - 0.30 ]
	], { swayScale: 0.32, upHint: [ - 0.15, 0.98, 0.05 ] } );
	addFlyaway( 'back', [
		[ 0.0, - 0.62, - 0.84 ], [ 0.02, - 0.78, - 0.92 ], [ 0.06, - 0.92, - 0.86 ], [ 0.04, - 1.00, - 0.78 ]
	], { rootWidth: 0.055, midWidth: 0.06, waveAmp: 0.022, waveFreq: 1.5, swayScale: 0.75, upHint: [ 0, - 0.3, - 0.95 ] } );

	return { strands, shell, ponytailAnchor: null, twinTailAnchors: null, bunAnchor };

}

/**
 * Articulated stylized 3D hero hair rig implementing a true 3-layer VRoid / Blender
 * clump groom: Layer 1 sculpted outer-cranial hair volume shell, Layer 2 zonal sculpted
 * clumps across 10 studio styles, Layer 3 delicate flyaway wisps, optional articulated
 * ponytail / twin-tail / top-bun assemblies, and pure-time deterministic wind &
 * head-velocity sway (`evaluate( timeSeconds, options )`).
 *
 * @augments Group
 */
export class StylizedHairRig extends Group {

	/**
	 * Constructs a stylized hero hair rig. Prefer using {@link buildStylizedHair}
	 * as the canonical factory helper.
	 *
	 * @param {Object} [options={}] - Hair rig options.
	 * @param {string} [options.style='ANIME_SPIKY'] - Style key from {@link HAIR_STYLES}.
	 * @param {(number|string|Color)} [options.color] - Primary hair albedo color (ignored if `material` is supplied).
	 * @param {(number|string|Color)} [options.secondaryColor] - Accent/under-layer color or hair-tie ribbon color.
	 * @param {number} [options.headRadius=0.11] - Target character head radius in meters.
	 * @param {Material} [options.material] - Optional custom primary hair material (caller-owned, not disposed).
	 * @param {Material} [options.secondaryMaterial] - Optional custom secondary/accent material (caller-owned).
	 * @param {number} [options.seed=42] - Deterministic build & phase seed.
	 * @param {boolean} [options.castShadow=true] - Whether hair meshes cast shadows.
	 * @param {boolean} [options.receiveShadow=true] - Whether hair meshes receive shadows.
	 */
	constructor( options = {} ) {

		super();

		const opts = options || {};

		/**
		 * Type-guard flag identifying a `StylizedHairRig`.
		 *
		 * @type {boolean}
		 * @readonly
		 */
		this.isStylizedHairRig = true;

		/**
		 * Resolved style key from {@link HAIR_STYLES}.
		 *
		 * @type {string}
		 */
		this.style = _resolveStyleKey( opts.style );
		this.name = opts.name || `StylizedHair_${ this.style }`;

		/**
		 * Target head radius in meters.
		 *
		 * @type {number}
		 */
		this.headRadius = ( typeof opts.headRadius === 'number' && Number.isFinite( opts.headRadius ) && opts.headRadius > 0 )
			? opts.headRadius
			: 0.11;

		/**
		 * Deterministic seed used for sculpting variations and sway phases.
		 *
		 * @type {number}
		 */
		this.seed = opts.seed !== undefined ? opts.seed : 42;

		const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
		const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;

		this._ownedGeometries = [];
		this._ownedMaterials = [];
		this._strandControllers = [];

		/**
		 * Generated sculpted Layer 2 clump and Layer 3 flyaway strand meshes.
		 *
		 * @type {Array<Mesh>}
		 */
		this.strands = [];

		/**
		 * Subset of {@link StylizedHairRig#strands} belonging to Layer 3 delicate flyaway wisps.
		 *
		 * @type {Array<Mesh>}
		 */
		this.flyaways = [];

		/**
		 * Articulated ponytail `Group` pivoted at the occipital hair tie (non-null for `HERO_PONYTAIL`).
		 *
		 * @type {?Group}
		 */
		this.ponytailGroup = null;

		/**
		 * Articulated twin-tail `Group`s pivoted at the left and right hair ties (2 entries for `TWIN_TAILS`).
		 *
		 * @type {Array<Group>}
		 */
		this.twinTailGroups = [];

		/**
		 * Sculpted top-bun `Group` (non-null for `HIGH_BUN_UPDO`).
		 *
		 * @type {?Group}
		 */
		this.bunGroup = null;

		/**
		 * Layer 1 sculpted outer-cranial fitted hair volume shell `Mesh`.
		 *
		 * @type {Mesh}
		 */
		this.scalpCap = null;

		/**
		 * Alias to {@link StylizedHairRig#scalpCap} referencing the Layer 1 sculpted base volume shell.
		 *
		 * @type {Mesh}
		 */
		this.baseVolumeShell = null;

		const palette = _STYLE_DEFAULT_COLORS[ this.style ] || _STYLE_DEFAULT_COLORS.ANIME_SPIKY;
		const baseColor = opts.color !== undefined ? opts.color : palette.color;
		const secondaryColor = opts.secondaryColor !== undefined ? opts.secondaryColor : palette.secondaryColor;

		let primaryMaterial;

		if ( opts.material ) {

			primaryMaterial = opts.material;

		} else {

			primaryMaterial = new MeshStandardMaterial( {
				color: new Color( baseColor ),
				roughness: 0.42,
				metalness: 0.04
			} );
			primaryMaterial.name = `StylizedHairPrimary_${ this.style }`;
			this._ownedMaterials.push( primaryMaterial );

		}

		let secondaryMaterial;

		if ( opts.secondaryMaterial ) {

			secondaryMaterial = opts.secondaryMaterial;

		} else if ( opts.material && opts.secondaryColor === undefined ) {

			secondaryMaterial = opts.material;

		} else {

			secondaryMaterial = new MeshStandardMaterial( {
				color: new Color( secondaryColor ),
				roughness: 0.46,
				metalness: 0.04
			} );
			secondaryMaterial.name = `StylizedHairSecondary_${ this.style }`;
			this._ownedMaterials.push( secondaryMaterial );

		}

		// Dedicated satin ribbon/tie accent material so decorative hair ties pop even with single hair material
		let accessoryMaterial = secondaryMaterial;

		if ( accessoryMaterial === primaryMaterial && ! opts.secondaryMaterial ) {

			accessoryMaterial = new MeshStandardMaterial( {
				color: new Color( secondaryColor ),
				roughness: 0.36,
				metalness: 0.08
			} );
			accessoryMaterial.name = `StylizedHairAccessory_${ this.style }`;
			this._ownedMaterials.push( accessoryMaterial );

		}

		/**
		 * Primary hair material applied to Layer 1 volume shell and hero clumps.
		 *
		 * @type {Material}
		 */
		this.material = primaryMaterial;

		/**
		 * Secondary/accent material applied to layered depth clumps.
		 *
		 * @type {Material}
		 */
		this.secondaryMaterial = secondaryMaterial;

		const rng = _createRng( this.seed );
		const recipe = _buildStyleRecipes( this.style, rng );
		const R = this.headRadius;

		// Layer 1: Sculpted Fitted Base Hair Volume Shell (R ≈ 1.07, natural hairline contour, UVs + analytic tangents)
		const shellGeo = _buildBaseVolumeShellGeometry( R, recipe.shell );
		this._ownedGeometries.push( shellGeo );

		const capMesh = new Mesh( shellGeo, primaryMaterial );
		capMesh.name = 'HairScalpCap';
		capMesh.castShadow = castShadow;
		capMesh.receiveShadow = receiveShadow;
		capMesh.userData.role = 'hair';
		capMesh.userData.hairLayer = 1;
		this.add( capMesh );
		this.scalpCap = capMesh;
		this.baseVolumeShell = capMesh;

		// Optional articulated ponytail assembly & sculpted hair tie ring
		if ( recipe.ponytailAnchor ) {

			const anchor = recipe.ponytailAnchor;
			const ponyGroup = new Group();
			ponyGroup.name = 'PonytailGroup';
			ponyGroup.position.set( anchor[ 0 ] * R, anchor[ 1 ] * R, anchor[ 2 ] * R );
			this.add( ponyGroup );
			this.ponytailGroup = ponyGroup;

			const tieGeo = new TorusGeometry( R * 0.17, R * 0.06, 12, 24 );
			this._ownedGeometries.push( tieGeo );
			const tieMesh = new Mesh( tieGeo, accessoryMaterial );
			tieMesh.name = 'PonytailHairTie';
			tieMesh.rotation.x = 0.25;
			tieMesh.castShadow = castShadow;
			tieMesh.receiveShadow = receiveShadow;
			tieMesh.userData.role = 'accent';
			ponyGroup.add( tieMesh );

		}

		// Optional articulated twin-tail assemblies & dual angled hair tie bands
		if ( recipe.twinTailAnchors && recipe.twinTailAnchors.length === 2 ) {

			for ( let tIdx = 0; tIdx < 2; tIdx ++ ) {

				const side = tIdx === 0 ? 1 : - 1;
				const anchor = recipe.twinTailAnchors[ tIdx ];
				const tailGroup = new Group();
				tailGroup.name = tIdx === 0 ? 'TwinTailGroupLeft' : 'TwinTailGroupRight';
				tailGroup.position.set( anchor[ 0 ] * R, anchor[ 1 ] * R, anchor[ 2 ] * R );
				this.add( tailGroup );
				this.twinTailGroups.push( tailGroup );

				const bandGeo = new TorusGeometry( R * 0.155, R * 0.055, 12, 24 );
				this._ownedGeometries.push( bandGeo );
				const bandMesh = new Mesh( bandGeo, accessoryMaterial );
				bandMesh.name = tIdx === 0 ? 'TwinTailBandLeft' : 'TwinTailBandRight';
				bandMesh.rotation.set( 0.18, side * 1.15, 0 );
				bandMesh.castShadow = castShadow;
				bandMesh.receiveShadow = receiveShadow;
				bandMesh.userData.role = 'accent';
				tailGroup.add( bandMesh );

			}

		}

		// Optional side-braid tip tie ring (BRAIDED_CROWN)
		if ( recipe.braidTieAnchor ) {

			const bt = recipe.braidTieAnchor;
			const braidTieGeo = new TorusGeometry( R * 0.115, R * 0.042, 10, 20 );
			this._ownedGeometries.push( braidTieGeo );
			const braidTieMesh = new Mesh( braidTieGeo, accessoryMaterial );
			braidTieMesh.name = 'BraidTipTie';
			braidTieMesh.position.set( bt[ 0 ] * R, bt[ 1 ] * R, bt[ 2 ] * R );
			braidTieMesh.rotation.x = Math.PI * 0.5;
			braidTieMesh.castShadow = castShadow;
			braidTieMesh.receiveShadow = receiveShadow;
			braidTieMesh.userData.role = 'accent';
			this.add( braidTieMesh );

		}

		// Optional sculpted high bun core & decorative ribbon ring (HIGH_BUN_UPDO)
		if ( recipe.bunAnchor ) {

			const ba = recipe.bunAnchor;
			const bunGroup = new Group();
			bunGroup.name = 'HighBunGroup';
			bunGroup.position.set( ba[ 0 ] * R, ba[ 1 ] * R, ba[ 2 ] * R );
			this.add( bunGroup );
			this.bunGroup = bunGroup;

			const bunCoreGeo = _buildSculptedBunCoreGeometry( R * 0.34, R * 0.25 );
			this._ownedGeometries.push( bunCoreGeo );
			const bunCoreMesh = new Mesh( bunCoreGeo, primaryMaterial );
			bunCoreMesh.name = 'HighBunCore';
			bunCoreMesh.position.set( 0, R * 0.16, 0 );
			bunCoreMesh.castShadow = castShadow;
			bunCoreMesh.receiveShadow = receiveShadow;
			bunCoreMesh.userData.role = 'hair';
			bunCoreMesh.userData.hairLayer = 2;
			bunGroup.add( bunCoreMesh );

			const ribbonGeo = new TorusGeometry( R * 0.33, R * 0.062, 12, 28 );
			this._ownedGeometries.push( ribbonGeo );
			const ribbonMesh = new Mesh( ribbonGeo, accessoryMaterial );
			ribbonMesh.name = 'HighBunRibbonRing';
			ribbonMesh.position.set( 0, R * 0.04, 0 );
			ribbonMesh.rotation.x = Math.PI * 0.5;
			ribbonMesh.castShadow = castShadow;
			ribbonMesh.receiveShadow = receiveShadow;
			ribbonMesh.userData.role = 'accent';
			bunGroup.add( ribbonMesh );

		}

		// Layers 2 & 3: Build every sculpted hair clump and flyaway wisp anchored at its exact root pivot
		for ( let i = 0; i < recipe.strands.length; i ++ ) {

			const s = recipe.strands[ i ];
			const rootP = s.points[ 0 ];
			const rootX = rootP[ 0 ] * R;
			const rootY = rootP[ 1 ] * R;
			const rootZ = rootP[ 2 ] * R;

			// Express spline points relative to the strand's root pivot (0, 0, 0)
			// so rotating the pivot NEVER detaches the root from the scalp!
			const localPts = [];

			for ( let p = 0; p < s.points.length; p ++ ) {

				const pt = s.points[ p ];
				localPts.push( new Vector3(
					( pt[ 0 ] - rootP[ 0 ] ) * R,
					( pt[ 1 ] - rootP[ 1 ] ) * R,
					( pt[ 2 ] - rootP[ 2 ] ) * R
				) );

			}

			const strandGeo = buildHairStrandGeometry( localPts, {
				segments: s.segments,
				radialSegments: s.radialSegments,
				rootWidth: s.rootWidth * R,
				midWidth: s.midWidth !== undefined ? s.midWidth * R : undefined,
				tipWidth: s.tipWidth * R,
				rootThickness: s.rootThickness !== undefined ? s.rootThickness * R : undefined,
				midThickness: s.midThickness !== undefined ? s.midThickness * R : undefined,
				tipThickness: s.tipWidth * R * 0.72,
				diamondSharpness: s.diamondSharpness,
				twist: s.twist,
				waveAmp: s.waveAmp * R,
				waveFreq: s.waveFreq,
				wavePhase: s.wavePhase,
				curlAmp: s.curlAmp * R,
				upHint: s.upHint
			} );
			this._ownedGeometries.push( strandGeo );

			const strandMat = s.useSecondary ? secondaryMaterial : primaryMaterial;
			const pivot = new Group();
			pivot.name = `HairStrandPivot_${ s.group }_${ i }`;
			pivot.position.set( rootX, rootY, rootZ );

			const mesh = new Mesh( strandGeo, strandMat );
			mesh.name = `HairStrand_${ s.group }_${ i }`;
			mesh.castShadow = castShadow;
			mesh.receiveShadow = receiveShadow;
			mesh.userData.role = 'hair';
			mesh.userData.strandGroup = s.group;
			mesh.userData.hairLayer = s.layer;
			pivot.add( mesh );

			if ( s.inPonytail && this.ponytailGroup ) {

				this.ponytailGroup.add( pivot );

			} else if ( s.twinTailIndex >= 0 && this.twinTailGroups[ s.twinTailIndex ] ) {

				this.twinTailGroups[ s.twinTailIndex ].add( pivot );

			} else if ( s.inBun && this.bunGroup ) {

				this.bunGroup.add( pivot );

			} else {

				this.add( pivot );

			}

			this.strands.push( mesh );

			if ( s.layer === 3 ) {

				this.flyaways.push( mesh );

			}

			const lastLocal = localPts[ localPts.length - 1 ];
			const dirLen = lastLocal.length() || 1;
			this._strandControllers.push( {
				pivot,
				group: s.group,
				zone: s.flyawayZone || s.group,
				layer: s.layer,
				inPonytail: s.inPonytail,
				inTwinTail: s.twinTailIndex >= 0,
				inBun: s.inBun,
				swayScale: s.swayScale,
				phase: rng() * TWO_PI,
				freq: ( s.layer === 3 ? 2.35 : 1.85 ) + rng() * 1.15,
				dirX: lastLocal.x / dirLen,
				dirY: lastLocal.y / dirLen,
				dirZ: lastLocal.z / dirLen,
				rootSide: Math.sign( rootP[ 0 ] ) || 1
			} );

		}

		// Initialize deterministic rest pose at t = 0
		this.evaluate( 0, { windStrength: 0 } );

	}

	/**
	 * Pure-time deterministic secondary hair animation driven by wind field and optional
	 * head velocity. Safe for arbitrary random-access timeline seeks and motion-blur sub-frames.
	 * Every strand rotates strictly around its scalp-anchored root pivot so locks never detach.
	 *
	 * @param {number} [timeSeconds=0] - Evaluation time in seconds.
	 * @param {Object} [options={}] - Dynamic wind and inertial follow-through controls.
	 * @param {number} [options.windStrength=0.35] - Wind force amplitude (`0` = still/ambient, `1` = brisk breeze).
	 * @param {(Vector3|Array<number>|Object)} [options.windDir=[1,0,0.25]] - Wind direction in hair-local space.
	 * @param {(Vector3|Array<number>|Object)} [options.headVelocity=[0,0,0]] - Instantaneous head velocity for inertial lag.
	 * @return {StylizedHairRig} This hair rig for chaining.
	 */
	evaluate( timeSeconds = 0, options = {} ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const opts = options || {};
		const windStrength = Number.isFinite( opts.windStrength ) ? Math.max( 0, opts.windStrength ) : 0.35;

		_readVec3( opts.windDir, 1, 0, 0.25, _vWind );

		if ( _vWind.lengthSq() > 1e-8 ) {

			_vWind.normalize();

		} else {

			_vWind.set( 1, 0, 0 );

		}

		_readVec3( opts.headVelocity, 0, 0, 0, _vVel );

		// Softly saturate inertial impulse via tanh so rapid head turns never invert hair into cranium
		const lagX = - Math.tanh( _vVel.x * 0.45 ) * 0.42;
		const lagY = - Math.tanh( _vVel.y * 0.45 ) * 0.28;
		const lagZ = - Math.tanh( _vVel.z * 0.45 ) * 0.42;

		// Animate articulated ponytail root group as a cohesive pendulum
		if ( this.ponytailGroup ) {

			const ponyWaveA = Math.sin( t * 2.15 + 0.4 ) * 0.65 + Math.sin( t * 1.18 + 1.9 ) * 0.35;
			const ponyWaveB = Math.cos( t * 1.72 + 0.8 ) * 0.70 + Math.sin( t * 2.85 + 2.4 ) * 0.30;
			const gustEnv = 0.65 + 0.35 * Math.sin( t * 0.74 );
			const amp = ( 0.04 + windStrength * 0.24 * gustEnv );

			const pitchTarget = - ( _vWind.z * - 0.22 * windStrength + ponyWaveA * amp * 0.55 - lagZ * 0.55 - lagY * 0.35 );
			const rollTarget = ( _vWind.x * 0.28 * windStrength + ponyWaveB * amp * 0.75 + lagX * 0.58 );
			const yawTarget = ( _vWind.x * 0.14 * windStrength + ponyWaveA * amp * 0.35 + lagX * 0.24 );

			this.ponytailGroup.rotation.set(
				MathUtils.clamp( pitchTarget, - 0.45, 0.55 ),
				MathUtils.clamp( yawTarget, - 0.48, 0.48 ),
				MathUtils.clamp( rollTarget, - 0.55, 0.55 )
			);

		}

		// Animate articulated twin-tail pendulum groups with lively bouncy desynchronization
		if ( this.twinTailGroups.length > 0 ) {

			for ( let g = 0; g < this.twinTailGroups.length; g ++ ) {

				const side = g === 0 ? 1 : - 1;
				const phaseOff = g * 0.85;
				const waveA = Math.sin( t * 2.35 + phaseOff ) * 0.65 + Math.sin( t * 1.28 + phaseOff * 1.7 ) * 0.35;
				const waveB = Math.cos( t * 1.88 + phaseOff + 0.6 ) * 0.70 + Math.sin( t * 3.10 + phaseOff ) * 0.30;
				const amp = 0.035 + windStrength * 0.22;

				const pitch = MathUtils.clamp( _vWind.z * 0.18 * windStrength + waveA * amp * 0.55 + lagZ * 0.45, - 0.36, 0.46 );
				const yaw = MathUtils.clamp( _vWind.x * 0.12 * windStrength + waveA * amp * 0.28 + lagX * 0.22, - 0.38, 0.38 );
				// Subtle outward bias keeps twin tails flaring clear of cheeks & shoulders
				const outwardBias = side * ( 0.03 + windStrength * 0.06 );
				const roll = MathUtils.clamp( _vWind.x * 0.22 * windStrength + waveB * amp * 0.62 + lagX * 0.44 + outwardBias, - 0.48, 0.48 );

				this.twinTailGroups[ g ].rotation.set( pitch, yaw, roll );

			}

		}

		// Animate individual scalp-anchored Layer 2 clumps & Layer 3 flyaways
		const controllers = this._strandControllers;

		for ( let i = 0; i < controllers.length; i ++ ) {

			const c = controllers[ i ];
			const wavePrimary = Math.sin( t * c.freq + c.phase ) * 0.65
				+ Math.sin( t * c.freq * 0.57 + c.phase * 1.63 + 0.85 ) * 0.35;
			const waveFlutter = Math.cos( t * c.freq * 1.92 + c.phase * 2.17 ) * 0.24;

			const parentDamp = ( c.inPonytail || c.inTwinTail ) ? 0.42 : ( c.inBun ? 0.25 : 1.0 );
			const scale = c.swayScale * parentDamp;
			const dynamicAmp = ( 0.018 + windStrength * 0.165 ) * scale;

			const pushX = _vWind.x * windStrength * 0.18 * scale + ( wavePrimary * 0.75 + waveFlutter ) * dynamicAmp + lagX * 0.34 * scale;
			const pushZ = _vWind.z * windStrength * 0.16 * scale + ( wavePrimary * 0.55 - waveFlutter * 0.8 ) * dynamicAmp + lagZ * 0.34 * scale;

			let rotX = pushZ - lagY * 0.14 * scale;
			let rotY = pushX * 0.45;
			let rotZ = pushX;

			const zone = c.zone;

			if ( zone === 'bang' ) {

				// Bangs sit in front of forehead (+Z): allow outward lift (-rotX) and gentle lateral sweep
				rotX = MathUtils.clamp( - Math.abs( pushZ ) * 0.55 - Math.max( 0, wavePrimary ) * dynamicAmp * 0.45, - 0.32, 0.06 );
				rotY = MathUtils.clamp( rotY, - 0.26, 0.26 );
				rotZ = MathUtils.clamp( rotZ, - 0.28, 0.28 );

			} else if ( zone === 'side' ) {

				const outwardFlare = c.rootSide * ( 0.02 + windStrength * 0.06 ) * scale;
				rotX = MathUtils.clamp( rotX, - 0.30, 0.30 );
				rotY = MathUtils.clamp( rotY, - 0.28, 0.28 );
				rotZ = MathUtils.clamp( rotZ + outwardFlare, - 0.38, 0.38 );

			} else if ( zone === 'crown' || zone === 'bun' ) {

				rotX = MathUtils.clamp( rotX * 0.60, - 0.20, 0.20 );
				rotY = MathUtils.clamp( rotY * 0.50, - 0.18, 0.18 );
				rotZ = MathUtils.clamp( rotZ * 0.60, - 0.22, 0.22 );

			} else if ( zone === 'curl' ) {

				rotX = MathUtils.clamp( rotX * 0.72, - 0.24, 0.24 );
				rotY = MathUtils.clamp( rotY * 0.60, - 0.22, 0.22 );
				rotZ = MathUtils.clamp( rotZ * 0.72, - 0.26, 0.26 );

			} else if ( zone === 'braid' ) {

				rotX = MathUtils.clamp( rotX * 0.70, - 0.24, 0.30 );
				rotY = MathUtils.clamp( rotY * 0.55, - 0.22, 0.22 );
				rotZ = MathUtils.clamp( rotZ * 0.75, - 0.28, 0.28 );

			} else {

				// Back cascade, ponytail & twin-tail strands: free flowing outward/backward sway
				rotX = MathUtils.clamp( Math.max( - 0.10, rotX + windStrength * 0.06 * scale ), - 0.18, 0.52 );
				rotY = MathUtils.clamp( rotY, - 0.36, 0.36 );
				rotZ = MathUtils.clamp( rotZ, - 0.44, 0.44 );

			}

			c.pivot.rotation.set( rotX, rotY, rotZ );

		}

		return this;

	}

	/**
	 * Disposes all geometries and internally constructed materials owned by this hair rig.
	 * External caller-supplied `options.material` / `options.secondaryMaterial` are left intact.
	 */
	dispose() {

		for ( let i = 0; i < this._ownedGeometries.length; i ++ ) {

			this._ownedGeometries[ i ].dispose();

		}

		for ( let i = 0; i < this._ownedMaterials.length; i ++ ) {

			this._ownedMaterials[ i ].dispose();

		}

		this._ownedGeometries.length = 0;
		this._ownedMaterials.length = 0;

	}

}

/**
 * Helper factory constructing a stylized hero {@link StylizedHairRig} ready to attach
 * to any character head bone or cranium anchor.
 *
 * @param {Object} [options={}] - Hair build options (`style`, `color`, `secondaryColor`, `headRadius`, `material`, `seed`).
 * @return {StylizedHairRig} Configured articulated stylized hair rig.
 */
export function buildStylizedHair( options = {} ) {

	return new StylizedHairRig( options );

}
