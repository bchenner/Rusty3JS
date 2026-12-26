/**
 * Procedural Botanical Tree Builder for Rusty3JS Cinema Pipelines.
 *
 * Generates hero-quality 3D botanical trees using deterministic Weber-Penn–inspired
 * recursive branching (Mulberry32 PRNG) with rotation-minimizing parallel transport
 * frames, flared buttress roots strictly grounded at `y = 0`, seamless cylindrical UVs,
 * fork & ground-contact vertex ambient occlusion, procedural tactile bark `DataTexture`
 * maps, and a lush single-draw-call `InstancedMesh` foliage canopy (160–420 clusters).
 *
 * 100% WebGL + WebGPU safe (imports strictly from `'three'`), zero DOM/Canvas
 * dependencies, and pure-time deterministic zero-allocation `evaluate( timeSeconds, options )`
 * organic branch-tip wind sway.
 *
 * @module BotanicalTreeBuilder
 */

import {
	BufferGeometry,
	Color,
	DataTexture,
	Float32BufferAttribute,
	Group,
	InstancedMesh,
	LinearFilter,
	LinearMipmapLinearFilter,
	MathUtils,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	NoColorSpace,
	Quaternion,
	RepeatWrapping,
	RGBAFormat,
	SRGBColorSpace,
	Uint16BufferAttribute,
	Uint32BufferAttribute,
	UnsignedByteType,
	Vector3
} from 'three';

const TWO_PI = Math.PI * 2;
const GOLDEN_ANGLE = 2.399963229728653;

// Module-scoped scratch objects for zero-allocation evaluation and geometry construction
const _vWind = /*@__PURE__*/ new Vector3();
const _vWindPerp = /*@__PURE__*/ new Vector3();
const _vPos = /*@__PURE__*/ new Vector3();
const _vScale = /*@__PURE__*/ new Vector3();
const _vAxis = /*@__PURE__*/ new Vector3();
const _vUp = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _vForward = /*@__PURE__*/ new Vector3( 0, 0, 1 );
const _vRight = /*@__PURE__*/ new Vector3( 1, 0, 0 );
const _vDir = /*@__PURE__*/ new Vector3();
const _vNormal = /*@__PURE__*/ new Vector3();
const _vBinormal = /*@__PURE__*/ new Vector3();
const _vCurrTan = /*@__PURE__*/ new Vector3();
const _vCross = /*@__PURE__*/ new Vector3();
const _vTangU = /*@__PURE__*/ new Vector3();
const _vTangV = /*@__PURE__*/ new Vector3();
const _qBase = /*@__PURE__*/ new Quaternion();
const _qSway = /*@__PURE__*/ new Quaternion();
const _qFlutter = /*@__PURE__*/ new Quaternion();
const _qFinal = /*@__PURE__*/ new Quaternion();
const _qStep = /*@__PURE__*/ new Quaternion();
const _qOrient = /*@__PURE__*/ new Quaternion();
const _mInst = /*@__PURE__*/ new Matrix4();
const _cTmp = /*@__PURE__*/ new Color();
const _cAux = /*@__PURE__*/ new Color();

/**
 * Recursively freezes a plain configuration object or array.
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
 * Frozen catalog of 5 hero botanical tree presets inspired by Weber-Penn (1995)
 * parametric architecture and cinema look-dev standards.
 *
 * @constant
 * @type {Readonly<{OAK_HERO: Object, CHERRY_BLOSSOM: Object, PINE_ALPINE: Object, WEEPING_WILLOW: Object, PALM_COASTAL: Object}>}
 */
export const BOTANICAL_TREE_PRESETS = /*@__PURE__*/ _deepFreeze( {

	OAK_HERO: {
		name: 'OAK_HERO',
		label: 'Hero Broadleaf Oak',
		crownShape: 'HEMISPHERICAL',
		leafType: 'BROADLEAF',
		barkStyle: 'FURROWED',
		height: 6.2,
		trunkRadius: 0.42,
		trunkTipRatio: 0.24,
		trunkCurve: 0.16,
		trunkSegments: 14,
		trunkRadialSegments: 12,
		rootFlare: 1.82,
		rootFlareHeight: 0.24,
		rootButtressCount: 5,
		rootButtressStrength: 0.28,
		levels: 3,
		branchCounts: [ 6, 4, 3 ],
		branchLengthRatios: [ 0.56, 0.58, 0.52 ],
		branchRadiusRatios: [ 0.50, 0.54, 0.48 ],
		branchDownAngles: [ 0.86, 0.72, 0.64 ],
		branchCurves: [ 0.24, 0.18, 0.12 ],
		branchStartFrac: 0.36,
		branchEndFrac: 0.96,
		gravity: 0.14,
		gnarl: 0.22,
		barkColor: 0x5c4636,
		barkDarkColor: 0x2e2017,
		barkRoughness: 0.90,
		bumpScale: 0.045,
		leafCount: 280,
		leafSize: 0.86,
		leafSizeVar: 0.26,
		leafColors: [ 0x2f5e2c, 0x3e7835, 0x528d3a, 0x69a142, 0x244a24 ],
		leafRoughness: 0.72,
		swayAmplitude: 0.11,
		swayFrequency: 1.55
	},

	CHERRY_BLOSSOM: {
		name: 'CHERRY_BLOSSOM',
		label: 'Japanese Sakura Cherry Blossom',
		crownShape: 'SPREADING_UMBRELLA',
		leafType: 'BLOSSOM',
		barkStyle: 'LENTICEL',
		height: 5.4,
		trunkRadius: 0.31,
		trunkTipRatio: 0.28,
		trunkCurve: 0.34,
		trunkSegments: 14,
		trunkRadialSegments: 10,
		rootFlare: 1.58,
		rootFlareHeight: 0.20,
		rootButtressCount: 4,
		rootButtressStrength: 0.20,
		levels: 3,
		branchCounts: [ 6, 4, 3 ],
		branchLengthRatios: [ 0.64, 0.58, 0.50 ],
		branchRadiusRatios: [ 0.52, 0.52, 0.46 ],
		branchDownAngles: [ 1.02, 0.76, 0.62 ],
		branchCurves: [ 0.28, 0.22, 0.14 ],
		branchStartFrac: 0.34,
		branchEndFrac: 0.96,
		gravity: 0.10,
		gnarl: 0.28,
		barkColor: 0x4c3437,
		barkDarkColor: 0x291a1d,
		barkRoughness: 0.80,
		bumpScale: 0.028,
		leafCount: 340,
		leafSize: 0.72,
		leafSizeVar: 0.28,
		leafColors: [ 0xffb8d0, 0xffd2e2, 0xf796b8, 0xffe8f0, 0xee7ca6 ],
		leafRoughness: 0.68,
		swayAmplitude: 0.13,
		swayFrequency: 1.80
	},

	PINE_ALPINE: {
		name: 'PINE_ALPINE',
		label: 'Alpine Conifer Pine',
		crownShape: 'CONICAL',
		leafType: 'NEEDLE_SPRAY',
		barkStyle: 'SCALY',
		height: 8.6,
		trunkRadius: 0.29,
		trunkTipRatio: 0.07,
		trunkCurve: 0.05,
		trunkSegments: 18,
		trunkRadialSegments: 10,
		rootFlare: 1.50,
		rootFlareHeight: 0.16,
		rootButtressCount: 5,
		rootButtressStrength: 0.18,
		levels: 2,
		branchCounts: [ 30, 3, 0 ],
		branchLengthRatios: [ 0.34, 0.48, 0.40 ],
		branchRadiusRatios: [ 0.32, 0.46, 0.42 ],
		branchDownAngles: [ 1.32, 0.62, 0.52 ],
		branchCurves: [ - 0.16, - 0.08, 0.0 ],
		branchStartFrac: 0.20,
		branchEndFrac: 0.96,
		gravity: 0.08,
		gnarl: 0.08,
		barkColor: 0x5c3e2b,
		barkDarkColor: 0x2f1e14,
		barkRoughness: 0.92,
		bumpScale: 0.042,
		leafCount: 320,
		leafSize: 0.78,
		leafSizeVar: 0.22,
		leafColors: [ 0x1e472d, 0x275938, 0x2f6942, 0x3d784c, 0x163622 ],
		leafRoughness: 0.78,
		swayAmplitude: 0.08,
		swayFrequency: 1.35
	},

	WEEPING_WILLOW: {
		name: 'WEEPING_WILLOW',
		label: 'Riverside Weeping Willow',
		crownShape: 'WEEPING',
		leafType: 'WILLOW_CURTAIN',
		barkStyle: 'FURROWED',
		height: 6.4,
		trunkRadius: 0.40,
		trunkTipRatio: 0.26,
		trunkCurve: 0.22,
		trunkSegments: 14,
		trunkRadialSegments: 12,
		rootFlare: 1.86,
		rootFlareHeight: 0.22,
		rootButtressCount: 6,
		rootButtressStrength: 0.30,
		levels: 3,
		branchCounts: [ 6, 4, 4 ],
		branchLengthRatios: [ 0.60, 0.56, 0.68 ],
		branchRadiusRatios: [ 0.48, 0.46, 0.38 ],
		branchDownAngles: [ 0.72, 0.88, 1.38 ],
		branchCurves: [ 0.32, - 0.36, - 0.45 ],
		branchStartFrac: 0.36,
		branchEndFrac: 0.94,
		gravity: - 0.76,
		gnarl: 0.20,
		barkColor: 0x5a5143,
		barkDarkColor: 0x2f2921,
		barkRoughness: 0.92,
		bumpScale: 0.048,
		leafCount: 380,
		leafSize: 1.05,
		leafSizeVar: 0.24,
		leafColors: [ 0x5b8c3e, 0x72a34b, 0x89b559, 0x497332, 0x9ec466 ],
		leafRoughness: 0.74,
		swayAmplitude: 0.18,
		swayFrequency: 1.25
	},

	PALM_COASTAL: {
		name: 'PALM_COASTAL',
		label: 'Coastal Coconut Palm',
		crownShape: 'PALM_CROWN',
		leafType: 'PALM_FROND',
		barkStyle: 'RINGED',
		height: 7.4,
		trunkRadius: 0.23,
		trunkTipRatio: 0.56,
		trunkCurve: 0.62,
		trunkSegments: 22,
		trunkRadialSegments: 12,
		rootFlare: 1.62,
		rootFlareHeight: 0.16,
		rootButtressCount: 5,
		rootButtressStrength: 0.14,
		levels: 0,
		branchCounts: [ 15, 0, 0 ],
		branchLengthRatios: [ 0.46, 0, 0 ],
		branchRadiusRatios: [ 0.20, 0, 0 ],
		branchDownAngles: [ 0.85, 0, 0 ],
		branchCurves: [ 0.55, 0, 0 ],
		branchStartFrac: 0.96,
		branchEndFrac: 1.0,
		gravity: - 0.55,
		gnarl: 0.06,
		barkColor: 0x7c6852,
		barkDarkColor: 0x45382b,
		barkRoughness: 0.88,
		bumpScale: 0.038,
		leafCount: 210,
		leafSize: 0.82,
		leafSizeVar: 0.14,
		leafColors: [ 0x3b7832, 0x4d8e39, 0x5ea142, 0x2f6329, 0x72b048 ],
		leafRoughness: 0.64,
		swayAmplitude: 0.20,
		swayFrequency: 1.30
	}

} );

/**
 * Self-contained deterministic Mulberry32 PRNG returning floats in `[ 0, 1 )`.
 *
 * @private
 * @param {number} seed - Numeric seed.
 * @return {Function} Uniform PRNG function.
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
 * Reads a vector-like input (`Vector3`, `[ x, y, z ]`, `{ x, y, z }`) into `out`.
 *
 * @private
 * @param {any} input - Source vector.
 * @param {number} fx - Fallback X.
 * @param {number} fy - Fallback Y.
 * @param {number} fz - Fallback Z.
 * @param {Vector3} out - Output vector.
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
 * Smoothstep interpolation in `[ 0, 1 ]`.
 *
 * @private
 * @param {number} edge0 - Lower edge.
 * @param {number} edge1 - Upper edge.
 * @param {number} x - Input value.
 * @return {number} Smoothly interpolated factor.
 */
function _smoothstep( edge0, edge1, x ) {

	const span = edge1 - edge0;
	if ( Math.abs( span ) < 1e-8 ) return x >= edge1 ? 1 : 0;
	const t = MathUtils.clamp( ( x - edge0 ) / span, 0, 1 );
	return t * t * ( 3 - 2 * t );

}

/**
 * Deterministic periodic 2D hash in `[ 0, 1 ]` for seamless tileable procedural textures.
 *
 * @private
 * @param {number} ix - Integer X cell.
 * @param {number} iy - Integer Y cell.
 * @param {number} px - Wrap period X.
 * @param {number} py - Wrap period Y.
 * @param {number} seed - Integer seed.
 * @return {number} Hash value in `[ 0, 1 ]`.
 */
function _tileHash2D( ix, iy, px, py, seed ) {

	const wx = ( ( ix % px ) + px ) % px;
	const wy = ( ( iy % py ) + py ) % py;
	let h = ( Math.imul( wx, 374761393 ) + Math.imul( wy, 668265263 ) + Math.imul( seed | 0, 1442695041 ) ) | 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 );
	return ( ( h ^ ( h >>> 16 ) ) >>> 0 ) / 4294967295;

}

/**
 * Seamless tileable 2D value noise in `[ 0, 1 ]`.
 *
 * @private
 * @param {number} u - Normalized U coordinate in `[ 0, 1 )`.
 * @param {number} v - Normalized V coordinate in `[ 0, 1 )`.
 * @param {number} periodX - Integer frequency along U.
 * @param {number} periodY - Integer frequency along V.
 * @param {number} seed - Seed.
 * @return {number} Smoothly interpolated periodic value noise.
 */
function _tileNoise2D( u, v, periodX, periodY, seed ) {

	const px = Math.max( 1, Math.round( periodX ) );
	const py = Math.max( 1, Math.round( periodY ) );
	const fx = u * px;
	const fy = v * py;
	const ix = Math.floor( fx );
	const iy = Math.floor( fy );
	const tx = fx - ix;
	const ty = fy - iy;
	const sx = tx * tx * ( 3 - 2 * tx );
	const sy = ty * ty * ( 3 - 2 * ty );

	const n00 = _tileHash2D( ix, iy, px, py, seed );
	const n10 = _tileHash2D( ix + 1, iy, px, py, seed );
	const n01 = _tileHash2D( ix, iy + 1, px, py, seed );
	const n11 = _tileHash2D( ix + 1, iy + 1, px, py, seed );

	const nx0 = n00 + ( n10 - n00 ) * sx;
	const nx1 = n01 + ( n11 - n01 ) * sx;
	return nx0 + ( nx1 - nx0 ) * sy;

}

/**
 * Multi-octave tileable 2D fBm noise in `[ 0, 1 ]`.
 *
 * @private
 * @param {number} u - Normalized U.
 * @param {number} v - Normalized V.
 * @param {number} freqX - Base U frequency.
 * @param {number} freqY - Base V frequency.
 * @param {number} octaves - Number of octaves.
 * @param {number} seed - Integer seed.
 * @return {number} Periodic fBm value.
 */
function _tileFbm2D( u, v, freqX, freqY, octaves, seed ) {

	let sum = 0;
	let amp = 0.5;
	let norm = 0;
	let fx = freqX;
	let fy = freqY;

	for ( let o = 0; o < octaves; o ++ ) {

		sum += _tileNoise2D( u, v, fx, fy, seed + o * 1013 ) * amp;
		norm += amp;
		fx *= 2;
		fy *= 2;
		amp *= 0.5;

	}

	return norm > 0 ? sum / norm : 0.5;

}

/**
 * Generates a tileable procedural tactile bark albedo `DataTexture` and matching
 * grayscale height `bumpMap` `DataTexture` with zero DOM/Canvas dependencies.
 *
 * @private
 * @param {string} barkStyle - `'FURROWED'`, `'LENTICEL'`, `'SCALY'`, or `'RINGED'`.
 * @param {number} baseHex - Primary bark hex color.
 * @param {number} darkHex - Crevice bark hex color.
 * @param {number} seed - Deterministic seed.
 * @return {{map: DataTexture, bumpMap: DataTexture}} Owned texture pair.
 */
function _createBarkTextures( barkStyle, baseHex, darkHex, seed ) {

	const size = 128;
	const albedoData = new Uint8Array( size * size * 4 );
	const bumpData = new Uint8Array( size * size * 4 );

	// The bytes of `map` are sRGB
	const baseColor = new Color( baseHex ).convertLinearToSRGB();
	const darkColor = new Color( darkHex ).convertLinearToSRGB();
	const accentColor = baseColor.clone().offsetHSL( 0.02, - 0.06, 0.11 );

	const br = baseColor.r * 255;
	const bg = baseColor.g * 255;
	const bb = baseColor.b * 255;
	const dr = darkColor.r * 255;
	const dg = darkColor.g * 255;
	const db = darkColor.b * 255;
	const ar = accentColor.r * 255;
	const ag = accentColor.g * 255;
	const ab = accentColor.b * 255;

	for ( let y = 0; y < size; y ++ ) {

		const v = y / size;

		for ( let x = 0; x < size; x ++ ) {

			const u = x / size;
			let ridge = 0.5;
			let accent = 0.0;

			if ( barkStyle === 'LENTICEL' ) {

				// Smooth satin cherry bark with crisp horizontal pale lenticel bands
				const grain = _tileFbm2D( u, v, 4, 18, 3, seed + 17 );
				const lenticelBand = _tileNoise2D( u, v, 6, 36, seed + 53 );
				const lenticelMask = _smoothstep( 0.72, 0.90, lenticelBand );
				const micro = _tileNoise2D( u, v, 16, 16, seed + 91 );
				ridge = MathUtils.clamp( 0.38 + grain * 0.34 + micro * 0.14 + lenticelMask * 0.28, 0, 1 );
				accent = lenticelMask * 0.85;

			} else if ( barkStyle === 'SCALY' ) {

				// Interlocking reddish-brown pine bark plates
				const warp = ( _tileNoise2D( u, v, 6, 6, seed + 11 ) - 0.5 ) * 0.08;
				const plates = _tileFbm2D( u + warp, v, 10, 6, 4, seed + 37 );
				const crack = Math.abs( _tileNoise2D( u + warp, v, 12, 8, seed + 71 ) - 0.5 ) * 2;
				const crackMask = _smoothstep( 0.10, 0.38, crack );
				ridge = MathUtils.clamp( plates * 0.65 + crackMask * 0.35, 0, 1 );
				accent = _smoothstep( 0.68, 0.92, plates ) * 0.45;

			} else if ( barkStyle === 'RINGED' ) {

				// Tropical palm horizontal leaf-scar rings and fine vertical fibers
				const ringPhase = ( v * 12 ) % 1;
				const ringLip = _smoothstep( 0.0, 0.18, ringPhase ) * ( 1 - _smoothstep( 0.18, 0.38, ringPhase ) );
				const ringWave = 0.45 + 0.55 * Math.sin( v * 12 * TWO_PI + _tileNoise2D( u, v, 4, 12, seed + 29 ) * 1.4 );
				const fibers = _tileFbm2D( u, v, 24, 4, 3, seed + 61 );
				ridge = MathUtils.clamp( ringWave * 0.42 + fibers * 0.38 + ringLip * 0.34, 0, 1 );
				accent = ringLip * 0.55;

			} else {

				// Deep anastomosing furrowed oak / willow bark
				const warpU = ( _tileNoise2D( u, v, 4, 4, seed + 19 ) - 0.5 ) * 0.11;
				const furrow = _tileFbm2D( u + warpU, v, 14, 3, 4, seed + 43 );
				const fine = _tileFbm2D( u, v, 24, 8, 3, seed + 83 );
				const deepCrevice = _smoothstep( 0.22, 0.72, furrow );
				ridge = MathUtils.clamp( deepCrevice * 0.72 + fine * 0.28, 0, 1 );
				accent = _smoothstep( 0.70, 0.95, furrow ) * 0.40;

			}

			const tColor = MathUtils.clamp( ridge, 0, 1 );
			let r = dr + ( br - dr ) * tColor;
			let g = dg + ( bg - dg ) * tColor;
			let b = db + ( bb - db ) * tColor;

			if ( accent > 0 ) {

				r = r + ( ar - r ) * accent;
				g = g + ( ag - g ) * accent;
				b = b + ( ab - b ) * accent;

			}

			const idx = ( y * size + x ) * 4;
			albedoData[ idx ] = MathUtils.clamp( Math.round( r ), 0, 255 );
			albedoData[ idx + 1 ] = MathUtils.clamp( Math.round( g ), 0, 255 );
			albedoData[ idx + 2 ] = MathUtils.clamp( Math.round( b ), 0, 255 );
			albedoData[ idx + 3 ] = 255;

			const hByte = MathUtils.clamp( Math.round( ridge * 255 ), 0, 255 );
			bumpData[ idx ] = hByte;
			bumpData[ idx + 1 ] = hByte;
			bumpData[ idx + 2 ] = hByte;
			bumpData[ idx + 3 ] = 255;

		}

	}

	const map = new DataTexture( albedoData, size, size, RGBAFormat, UnsignedByteType );
	map.colorSpace = SRGBColorSpace;
	map.wrapS = RepeatWrapping;
	map.wrapT = RepeatWrapping;
	map.magFilter = LinearFilter;
	map.minFilter = LinearMipmapLinearFilter;
	map.generateMipmaps = true;
	map.needsUpdate = true;

	const bumpMap = new DataTexture( bumpData, size, size, RGBAFormat, UnsignedByteType );
	bumpMap.colorSpace = NoColorSpace;
	bumpMap.wrapS = RepeatWrapping;
	bumpMap.wrapT = RepeatWrapping;
	bumpMap.magFilter = LinearFilter;
	bumpMap.minFilter = LinearMipmapLinearFilter;
	bumpMap.generateMipmaps = true;
	bumpMap.needsUpdate = true;

	return { map, bumpMap };

}

/**
 * Generates a crisp alpha-cutout botanical leaf/blossom/needle/frond `DataTexture`
 * with internal vein & botanical shading in bright RGB so per-instance `instanceColor`
 * multiplies cleanly into rich multi-toned foliage.
 *
 * @private
 * @param {string} leafType - `'BROADLEAF'`, `'BLOSSOM'`, `'NEEDLE_SPRAY'`, `'WILLOW_CURTAIN'`, or `'PALM_FROND'`.
 * @param {number} seed - Deterministic seed.
 * @return {DataTexture} Procedural botanical foliage texture.
 */
function _createLeafTexture( leafType, seed ) {

	const size = 128;
	const data = new Uint8Array( size * size * 4 );

	for ( let y = 0; y < size; y ++ ) {

		const v = y / ( size - 1 ); // 0 = base/stem, 1 = tip

		for ( let x = 0; x < size; x ++ ) {

			const u = x / ( size - 1 );
			const cx = ( u - 0.5 ) * 2; // [-1, 1]
			const cy = ( v - 0.5 ) * 2; // [-1, 1]
			const ax = Math.abs( cx );

			let alpha = 0;
			let shade = 0.88;

			if ( leafType === 'BLOSSOM' ) {

				// 5-petal sakura blossom with delicate outer notch & bright stamen center
				const r = Math.hypot( cx, cy );
				const ang = Math.atan2( cy, cx );
				const petalWave = Math.cos( ang * 5 );
				const notch = Math.pow( Math.abs( Math.sin( ang * 2.5 ) ), 6 ) * 0.14;
				const outerR = 0.72 + 0.22 * petalWave - notch;
				const d = outerR - r;
				alpha = _smoothstep( - 0.04, 0.06, d );
				const centerGlow = 1 - _smoothstep( 0.08, 0.34, r );
				const petalCrease = 0.08 * Math.abs( Math.sin( ang * 5 ) );
				shade = MathUtils.clamp( 0.86 + 0.14 * r - petalCrease + centerGlow * 0.10, 0.72, 1.0 );

			} else if ( leafType === 'NEEDLE_SPRAY' ) {

				// Feathered evergreen spruce/pine needle spray radiating from central twig
				const envWidth = Math.sin( Math.pow( v, 0.82 ) * Math.PI ) * 0.94;
				const needleCoord = v * 15 - ax * 5.2;
				const needleTooth = 0.5 + 0.5 * Math.cos( needleCoord * TWO_PI );
				const edge = envWidth * ( 0.62 + 0.38 * needleTooth ) - ax;
				const twig = 0.075 * ( 1 - v * 0.65 ) - ax;
				alpha = Math.max( _smoothstep( - 0.05, 0.05, edge ), _smoothstep( - 0.02, 0.03, twig ) );
				shade = MathUtils.clamp( 0.74 + 0.20 * v + 0.08 * needleTooth, 0.68, 1.0 );

			} else if ( leafType === 'WILLOW_CURTAIN' ) {

				// Twin cascading narrow lancet willow leaves along a drooping tendril
				const env = Math.sin( v * Math.PI ) * 0.76;
				const leafCycle = ( v * 6.5 ) % 1;
				const bladeProfile = Math.sin( leafCycle * Math.PI );
				const leftLeaf = Math.abs( cx + 0.24 * bladeProfile ) - ( 0.22 * bladeProfile + 0.06 );
				const rightLeaf = Math.abs( cx - 0.24 * bladeProfile ) - ( 0.22 * bladeProfile + 0.06 );
				const stem = ax - 0.045;
				const maskDist = Math.min( leftLeaf, rightLeaf, stem );
				alpha = _smoothstep( 0.05, - 0.04, maskDist ) * _smoothstep( 0.0, 0.06, env );
				shade = MathUtils.clamp( 0.78 + 0.18 * ( 1 - v ) + 0.06 * bladeProfile, 0.70, 1.0 );

			} else if ( leafType === 'PALM_FROND' ) {

				// Paired serrated tropical pinnate leaflet blades fanning out from rachis
				const env = Math.sin( Math.pow( v, 0.72 ) * Math.PI ) * 0.98;
				const pinna = 0.5 + 0.5 * Math.sin( ( v * 11 - ax * 3.8 ) * TWO_PI );
				const leafletEdge = env * ( 0.56 + 0.44 * pinna ) - ax;
				const rachis = 0.08 * ( 1 - v * 0.5 ) - ax;
				alpha = Math.max( _smoothstep( - 0.04, 0.05, leafletEdge ), _smoothstep( - 0.02, 0.03, rachis ) );
				const veinHighlight = Math.exp( - ax * 9 ) * 0.12;
				shade = MathUtils.clamp( 0.78 + 0.16 * v + 0.06 * pinna + veinHighlight, 0.72, 1.0 );

			} else {

				// Broadleaf lobed oak leaf cluster with central midrib and branching veins
				const body = Math.sin( Math.pow( v, 0.78 ) * Math.PI );
				const lobes = 0.78 + 0.22 * Math.sin( v * 4.5 * TWO_PI - 0.9 );
				const width = body * lobes * 0.92;
				const stemMask = v < 0.16 ? ( 0.065 - ax ) : - 1;
				const leafEdge = width - ax;
				alpha = Math.max( _smoothstep( - 0.04, 0.05, leafEdge ), _smoothstep( - 0.02, 0.02, stemMask ) );
				const midrib = Math.exp( - ax * 18 ) * 0.12;
				const lateralVein = Math.pow( Math.abs( Math.sin( ( v * 5.2 - ax * 2.4 ) * Math.PI ) ), 10 ) * 0.07;
				const micro = ( _tileNoise2D( u, v, 12, 12, seed + 131 ) - 0.5 ) * 0.07;
				shade = MathUtils.clamp( 0.76 + 0.18 * v + midrib + lateralVein + micro, 0.68, 1.0 );

			}

			const rgb = MathUtils.clamp( Math.round( shade * 255 ), 0, 255 );
			const idx = ( y * size + x ) * 4;
			data[ idx ] = rgb;
			data[ idx + 1 ] = rgb;
			data[ idx + 2 ] = rgb;
			data[ idx + 3 ] = MathUtils.clamp( Math.round( alpha * 255 ), 0, 255 );

		}

	}

	const tex = new DataTexture( data, size, size, RGBAFormat, UnsignedByteType );
	tex.colorSpace = SRGBColorSpace;
	tex.magFilter = LinearFilter;
	tex.minFilter = LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.needsUpdate = true;
	return tex;

}

/**
 * Builds a single multi-blade 3D sculpted leaf/blossom/frond cluster `BufferGeometry`
 * for high-silhouette single-draw-call `InstancedMesh` rendering.
 *
 * @private
 * @param {string} leafType - Botanical foliage cluster type.
 * @param {boolean} bothSides - Whether each card has a front on both sides, for a material that shows front sides only. A
 * material that shows both sides turns the normals around on the back, which lights the leaf from inside the crown.
 * @return {BufferGeometry} Indexed 3D leaf cluster geometry.
 */
function _createLeafClusterGeometry( leafType, bothSides ) {

	const positions = [];
	const normals = [];
	const uvs = [];
	const indices = [];

	/**
	 * Appends one slightly cupped botanical card (`2 x 2` quad grid) oriented by Euler angles.
	 *
	 * @param {number} width - Card width.
	 * @param {number} length - Card length along `+Y` (or `-Y` when `hangDown` is true).
	 * @param {number} cup - Transverse cup curvature.
	 * @param {number} arch - Longitudinal arch curvature.
	 * @param {number} ox - Local pivot offset X.
	 * @param {number} oy - Local pivot offset Y.
	 * @param {number} oz - Local pivot offset Z.
	 * @param {number} yaw - Rotation around Y.
	 * @param {number} pitch - Rotation around X.
	 * @param {number} roll - Rotation around Z.
	 * @param {boolean} [hangDown=false] - Whether card extends downward (`-Y`).
	 */
	function addCard( width, length, cup, arch, ox, oy, oz, yaw, pitch, roll, hangDown = false ) {

		const baseVert = positions.length / 3;
		const cy = Math.cos( yaw );
		const sy = Math.sin( yaw );
		const cp = Math.cos( pitch );
		const sp = Math.sin( pitch );
		const cr = Math.cos( roll );
		const sr = Math.sin( roll );

		// 3 columns x 3 rows for smooth cupped & arched silhouette
		for ( let row = 0; row <= 2; row ++ ) {

			const v = row * 0.5;
			const localY = hangDown ? ( - v * length ) : ( v * length );
			const archZ = Math.sin( v * Math.PI ) * arch - v * v * arch * 0.45;
			const rowWidth = width * ( 0.72 + 0.28 * Math.sin( v * Math.PI ) );

			for ( let col = 0; col <= 2; col ++ ) {

				const u = col * 0.5;
				const s = ( u - 0.5 ) * 2; // -1, 0, +1
				const localX = s * rowWidth * 0.5;
				const localZ = archZ + ( s * s - 0.5 ) * cup;

				// Apply Roll (Z), Pitch (X), Yaw (Y)
				const rx = localX * cr - localY * sr;
				const ry = localX * sr + localY * cr;
				const rz = localZ;

				const px = rx;
				const py = ry * cp - rz * sp;
				const pz = ry * sp + rz * cp;

				const fx = px * cy + pz * sy + ox;
				const fy = py + oy;
				const fz = - px * sy + pz * cy + oz;

				positions.push( fx, fy, fz );

				// Dome-biased outward normal for soft Pixar/SpeedTree foliage lighting
				const nl = Math.hypot( fx, fy + ( hangDown ? 0.35 : 0.25 ), fz ) || 1;
				normals.push(
					fx / nl,
					( fy + ( hangDown ? 0.35 : 0.25 ) ) / nl,
					fz / nl
				);
				uvs.push( u, v );

			}

		}

		for ( let row = 0; row < 2; row ++ ) {

			for ( let col = 0; col < 2; col ++ ) {

				const a = baseVert + row * 3 + col;
				const b = a + 1;
				const c = a + 3;
				const d = c + 1;
				indices.push( a, b, d, a, d, c );
				if ( bothSides ) indices.push( a, d, b, a, c, d );

			}

		}

	}

	if ( leafType === 'BLOSSOM' ) {

		// Lush 7-spray cloud rosette of sakura blossom cards
		const count = 7;

		for ( let i = 0; i < count; i ++ ) {

			const yaw = ( i / count ) * TWO_PI + ( i % 2 ) * 0.32;
			const pitch = 0.42 + ( i % 3 ) * 0.28;
			const rad = 0.08 + ( i % 2 ) * 0.10;
			addCard(
				0.54, 0.54, 0.08, 0.06,
				Math.cos( yaw ) * rad, ( i % 3 - 1 ) * 0.08, Math.sin( yaw ) * rad,
				yaw, pitch, ( i % 2 === 0 ? 0.18 : - 0.18 ), false
			);

		}

		// Top crown blossom cap
		addCard( 0.56, 0.56, 0.06, 0.05, 0, 0.12, 0, 0.5, 1.38, 0.1, false );

	} else if ( leafType === 'NEEDLE_SPRAY' ) {

		// Layered conifer needle bough sprays fanning forward (+Z) and outward
		for ( let i = 0; i < 6; i ++ ) {

			const side = ( i % 2 === 0 ) ? 1 : - 1;
			const tier = Math.floor( i / 2 );
			const yaw = side * ( 0.34 + tier * 0.22 );
			const pitch = 1.24 - tier * 0.16;
			addCard(
				0.48, 0.84, 0.09, 0.08,
				side * 0.04, tier * 0.06 - 0.06, tier * 0.05,
				yaw, pitch, side * 0.24, false
			);

		}

	} else if ( leafType === 'WILLOW_CURTAIN' ) {

		// 4 gracefully hanging weeping leaf curtain strands
		for ( let i = 0; i < 4; i ++ ) {

			const yaw = ( i / 4 ) * TWO_PI + 0.35;
			const spread = 0.11;
			addCard(
				0.34, 1.48, 0.05, 0.09,
				Math.cos( yaw ) * spread, 0.04, Math.sin( yaw ) * spread,
				yaw, 0.08 + ( i % 2 ) * 0.06, 0, true
			);

		}

	} else if ( leafType === 'PALM_FROND' ) {

		// V-folded pinnate palm frond leaflet cluster extending outward along +Z
		for ( let i = 0; i < 4; i ++ ) {

			const side = ( i % 2 === 0 ) ? 1 : - 1;
			const offset = Math.floor( i / 2 ) * 0.18;
			addCard(
				0.72, 1.08, 0.14, 0.16,
				side * 0.04, 0.02, offset,
				side * 0.26, 1.42, side * 0.42, false
			);

		}

	} else {

		// Broadleaf oak: 7-blade 3D volumetric rosette with zero flat-card dead angles
		const count = 6;

		for ( let i = 0; i < count; i ++ ) {

			const yaw = ( i / count ) * TWO_PI + ( i % 2 ) * 0.24;
			const pitch = 0.56 + ( i % 2 ) * 0.38;
			const rad = 0.06 + ( i % 2 ) * 0.06;
			addCard(
				0.54, 0.72, 0.09, 0.11,
				Math.cos( yaw ) * rad, ( i % 2 ) * 0.07 - 0.03, Math.sin( yaw ) * rad,
				yaw, pitch, ( i % 2 === 0 ? 0.22 : - 0.22 ), false
			);

		}

		// Upper crest leaf card for rich top-down silhouette
		addCard( 0.56, 0.70, 0.08, 0.09, 0, 0.10, 0, 0.8, 1.28, 0.12, false );

	}

	const geometry = new BufferGeometry();
	geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
	geometry.setAttribute( 'normal', new Float32BufferAttribute( normals, 3 ) );
	geometry.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
	geometry.setIndex( new Uint16BufferAttribute( indices, 1 ) );
	geometry.computeBoundingBox();
	geometry.computeBoundingSphere();
	return geometry;

}

/**
 * Advances a rotation-minimizing parallel transport frame `( N, B )` from `prevTan`
 * to `currTan` without Frenet inflection flips.
 *
 * @private
 * @param {Vector3} prevTan - Previous unit tangent.
 * @param {Vector3} currTan - New unit tangent.
 * @param {Vector3} frameN - Frame normal updated in place.
 * @param {Vector3} frameB - Frame binormal updated in place.
 */
function _transportFrame( prevTan, currTan, frameN, frameB ) {

	const dot = MathUtils.clamp( prevTan.dot( currTan ), - 1, 1 );

	if ( dot < 0.999999 ) {

		_vCross.crossVectors( prevTan, currTan );
		const sinLen = _vCross.length();

		if ( sinLen > 1e-6 ) {

			_vCross.multiplyScalar( 1 / sinLen );
			const angle = Math.acos( dot );
			_qStep.setFromAxisAngle( _vCross, angle );
			frameN.applyQuaternion( _qStep );

		}

	}

	// Gram-Schmidt re-orthonormalization
	frameN.addScaledVector( currTan, - frameN.dot( currTan ) );

	if ( frameN.lengthSq() < 1e-8 ) {

		if ( Math.abs( currTan.y ) < 0.9 ) {

			frameN.set( 0, 1, 0 ).cross( currTan ).normalize();

		} else {

			frameN.set( 1, 0, 0 ).cross( currTan ).normalize();

		}

	} else {

		frameN.normalize();

	}

	frameB.crossVectors( currTan, frameN ).normalize();

}

/**
 * Initializes an orthonormal frame `( N, B )` perpendicular to unit tangent `tan`.
 *
 * @private
 * @param {Vector3} tan - Initial unit tangent.
 * @param {Vector3} frameN - Output normal.
 * @param {Vector3} frameB - Output binormal.
 */
function _initFrame( tan, frameN, frameB ) {

	if ( Math.abs( tan.y ) < 0.92 ) {

		frameN.set( 0, 1, 0 ).cross( tan ).normalize();

	} else {

		frameN.set( 1, 0, 0 ).cross( tan ).normalize();

	}

	frameB.crossVectors( tan, frameN ).normalize();

}

/**
 * Resolves caller `presetOrOptions` and `overrides` into a canonical mutable build config.
 *
 * @private
 * @param {(string|Object)} [presetOrOptions] - Preset key, preset object, or custom options object.
 * @param {Object} [overrides={}] - Additional overrides applied on top of resolved preset.
 * @return {Object} Complete resolved tree parameters.
 */
function _resolveConfig( presetOrOptions, overrides = {} ) {

	let basePreset = BOTANICAL_TREE_PRESETS.OAK_HERO;
	let firstObj = null;

	if ( typeof presetOrOptions === 'string' && presetOrOptions.trim().length > 0 ) {

		const key = presetOrOptions.trim().toUpperCase();
		if ( BOTANICAL_TREE_PRESETS[ key ] ) basePreset = BOTANICAL_TREE_PRESETS[ key ];

	} else if ( presetOrOptions && typeof presetOrOptions === 'object' ) {

		firstObj = presetOrOptions;
		const nameKey = ( typeof firstObj.preset === 'string' && firstObj.preset )
			|| ( typeof firstObj.name === 'string' && firstObj.name )
			|| '';

		if ( nameKey ) {

			const upper = nameKey.trim().toUpperCase();
			if ( BOTANICAL_TREE_PRESETS[ upper ] ) basePreset = BOTANICAL_TREE_PRESETS[ upper ];

		}

	}

	const ov = overrides && typeof overrides === 'object' ? overrides : {};
	const merged = {
		...basePreset,
		...( firstObj || {} ),
		...ov
	};

	// Ensure array fields are safely present
	merged.branchCounts = Array.isArray( merged.branchCounts ) ? merged.branchCounts : basePreset.branchCounts;
	merged.branchLengthRatios = Array.isArray( merged.branchLengthRatios ) ? merged.branchLengthRatios : basePreset.branchLengthRatios;
	merged.branchRadiusRatios = Array.isArray( merged.branchRadiusRatios ) ? merged.branchRadiusRatios : basePreset.branchRadiusRatios;
	merged.branchDownAngles = Array.isArray( merged.branchDownAngles ) ? merged.branchDownAngles : basePreset.branchDownAngles;
	merged.branchCurves = Array.isArray( merged.branchCurves ) ? merged.branchCurves : basePreset.branchCurves;
	merged.leafColors = Array.isArray( merged.leafColors ) && merged.leafColors.length > 0 ? merged.leafColors : basePreset.leafColors;

	merged.name = basePreset.name;
	merged.seed = Number.isFinite( merged.seed ) ? ( merged.seed | 0 ) : 1337;
	merged.scale = Number.isFinite( merged.scale ) ? Math.max( 0.05, merged.scale ) : 1.0;
	merged.castShadow = merged.castShadow !== undefined ? Boolean( merged.castShadow ) : true;
	merged.receiveShadow = merged.receiveShadow !== undefined ? Boolean( merged.receiveShadow ) : true;
	merged.leafCount = MathUtils.clamp( Math.round( Number.isFinite( merged.leafCount ) ? merged.leafCount : basePreset.leafCount ), 16, 1200 );

	return merged;

}

/**
 * Computes Weber-Penn crown envelope ratio in `[ 0.2, 1.0 ]` at trunk parameter `u`.
 *
 * @private
 * @param {string} crownShape - Preset crown shape identifier.
 * @param {number} u - Normalized height fraction along parent `[ 0, 1 ]`.
 * @return {number} Branch length envelope multiplier.
 */
function _crownEnvelope( crownShape, u ) {

	const t = MathUtils.clamp( u, 0, 1 );

	if ( crownShape === 'CONICAL' ) {

		return 0.16 + 0.84 * ( 1 - t );

	}

	if ( crownShape === 'SPREADING_UMBRELLA' ) {

		return 0.55 + 0.45 * Math.sin( t * Math.PI * 0.82 + 0.25 );

	}

	if ( crownShape === 'WEEPING' ) {

		return 0.65 + 0.35 * Math.sin( t * Math.PI * 0.90 + 0.18 );

	}

	// Hemispherical / broad oak dome
	return 0.48 + 0.52 * Math.sin( t * Math.PI * 0.88 + 0.20 );

}

/**
 * Generates a hero botanical tree `Group` with:
 * - A single merged curved, tapered multi-level trunk + boughs + twigs `BufferGeometry`
 *   with flared buttress roots strictly grounded at `y = 0`, seamless cylindrical UVs,
 *   fork & ground-contact vertex AO, and procedural tactile bark `DataTexture` maps.
 * - A lush single-draw-call `InstancedMesh` foliage canopy (160–420 clusters by default)
 *   with multi-toned per-instance color variation and botanical alpha-cutout shading.
 * - Pure-time deterministic zero-allocation `tree.evaluate( timeSeconds, options )`
 *   for organic branch-tip wind sway.
 * - Idempotent `tree.dispose()` freeing all owned geometries, materials, and textures.
 *
 * @param {(string|Object)} [presetOrOptions='OAK_HERO'] - Preset key, preset object from {@link BOTANICAL_TREE_PRESETS}, or custom options.
 * @param {Object} [overrides={}] - Optional parameter overrides (`seed`, `scale`, `height`, `leafCount`, `barkMaterial`, `foliageMaterial`, `castShadow`, `receiveShadow`).
 * @return {Group} Configured botanical tree `Group` with `trunkMesh`, `foliageMesh`, `evaluate()`, and `dispose()`.
 */
export function buildBotanicalTree( presetOrOptions = 'OAK_HERO', overrides = {} ) {

	const cfg = _resolveConfig( presetOrOptions, overrides );
	const rng = _createRng( cfg.seed );

	// Dynamic wood geometry buffers merged into one single BufferGeometry
	const woodPos = [];
	const woodNorm = [];
	const woodUv = [];
	const woodCol = [];
	const woodIdx = [];

	// Canopy anchor points collected from upper boughs, twigs, and palm frond arcs
	const anchors = [];
	let branchCount = 0;

	const treeHeight = Math.max( 1.2, cfg.height );
	const trunkBaseRadius = Math.max( 0.04, cfg.trunkRadius );
	const buttressPhase = rng() * TWO_PI;

	/**
	 * Appends one sampled curved, tapered branch tube into the merged wood buffers
	 * with seamless cylindrical UVs, analytic surface normals, and fork/root vertex AO.
	 *
	 * @param {Array<Vector3>} pts - Spine points `0 .. segs`.
	 * @param {Array<number>} radii - Radius per spine point.
	 * @param {number} radialSegs - Radial subdivisions around circumference.
	 * @param {number} level - Branch recursion depth (`0` = trunk).
	 * @param {Array<{u: number, dir: Vector3}>} childForks - Recorded child branch forks for AO darkening.
	 * @param {boolean} isPalmTrunk - Whether to sculpt palm trunk ring-scar ridges.
	 */
	function appendBranchTube( pts, radii, radialSegs, level, childForks, isPalmTrunk ) {

		const segCount = pts.length - 1;
		if ( segCount < 1 ) return;

		const ringStride = radialSegs + 1;
		const baseVertex = woodPos.length / 3;

		// Precompute per-ring frames & cumulative arc lengths
		const tangents = new Array( segCount + 1 );
		const normalsF = new Array( segCount + 1 );
		const binormalsF = new Array( segCount + 1 );
		const arcLens = new Float32Array( segCount + 1 );

		for ( let s = 0; s <= segCount; s ++ ) {

			if ( s === 0 ) {

				_vCurrTan.subVectors( pts[ 1 ], pts[ 0 ] );

			} else if ( s === segCount ) {

				_vCurrTan.subVectors( pts[ segCount ], pts[ segCount - 1 ] );

			} else {

				_vCurrTan.subVectors( pts[ s + 1 ], pts[ s - 1 ] );

			}

			if ( _vCurrTan.lengthSq() < 1e-10 ) {

				_vCurrTan.set( 0, 1, 0 );

			} else {

				_vCurrTan.normalize();

			}

			tangents[ s ] = _vCurrTan.clone();

			if ( s === 0 ) {

				_initFrame( tangents[ 0 ], _vNormal, _vBinormal );
				normalsF[ 0 ] = _vNormal.clone();
				binormalsF[ 0 ] = _vBinormal.clone();
				arcLens[ 0 ] = 0;

			} else {

				_vNormal.copy( normalsF[ s - 1 ] );
				_vBinormal.copy( binormalsF[ s - 1 ] );
				_transportFrame( tangents[ s - 1 ], tangents[ s ], _vNormal, _vBinormal );
				normalsF[ s ] = _vNormal.clone();
				binormalsF[ s ] = _vBinormal.clone();
				arcLens[ s ] = arcLens[ s - 1 ] + pts[ s ].distanceTo( pts[ s - 1 ] );

			}

		}

		const avgCircumference = TWO_PI * Math.max( 0.06, ( radii[ 0 ] + radii[ segCount ] ) * 0.5 );

		// Emit ring vertices with seamless cylindrical UVs and vertex AO
		for ( let s = 0; s <= segCount; s ++ ) {

			const uFrac = s / segCount;
			const center = pts[ s ];
			const fN = normalsF[ s ];
			const fB = binormalsF[ s ];
			const fT = tangents[ s ];
			const baseR = radii[ s ];

			// Trunk root flare & buttress lobe modulation at y = 0
			let flareMul = 1.0;
			let buttressAmp = 0.0;

			if ( level === 0 ) {

				const flareH = Math.max( 0.05, cfg.rootFlareHeight || 0.22 );

				if ( uFrac < flareH ) {

					const f = 1 - _smoothstep( 0, flareH, uFrac );
					const f2 = f * f;
					flareMul = 1 + ( ( cfg.rootFlare || 1.65 ) - 1 ) * f2;
					buttressAmp = ( cfg.rootButtressStrength || 0.24 ) * f2;

				}

				if ( isPalmTrunk ) {

					// Subtle organic ringed palm leaf-scar ridges + crownshaft bulb at apex
					const ringRidge = 1 + 0.045 * Math.sin( uFrac * 34 * TWO_PI );
					const crownBulb = uFrac > 0.88 ? 1 + 0.22 * Math.sin( ( ( uFrac - 0.88 ) / 0.12 ) * Math.PI ) : 1;
					flareMul *= ringRidge * crownBulb;

				}

			}

			// Compute ring radii around circumference first for clean finite-difference tangents
			const ringPointsX = new Float32Array( ringStride );
			const ringPointsY = new Float32Array( ringStride );
			const ringPointsZ = new Float32Array( ringStride );
			const ringRadX = new Float32Array( ringStride );
			const ringRadY = new Float32Array( ringStride );
			const ringRadZ = new Float32Array( ringStride );

			const uvV = ( arcLens[ s ] / avgCircumference ) * ( level === 0 ? 1.4 : 1.0 );

			for ( let r = 0; r <= radialSegs; r ++ ) {

				const fracTheta = r / radialSegs;
				const theta = fracTheta * TWO_PI;
				const cosT = Math.cos( theta );
				const sinT = Math.sin( theta );

				const lobe = buttressAmp > 0
					? 1 + buttressAmp * ( 0.5 + 0.5 * Math.cos( ( cfg.rootButtressCount || 5 ) * theta + buttressPhase ) )
					: 1;
				const rad = baseR * flareMul * lobe;

				const dirX = fN.x * cosT + fB.x * sinT;
				const dirY = fN.y * cosT + fB.y * sinT;
				const dirZ = fN.z * cosT + fB.z * sinT;

				ringRadX[ r ] = dirX;
				ringRadY[ r ] = dirY;
				ringRadZ[ r ] = dirZ;

				// Keep trunk base ring strictly grounded at y = 0
				const px = center.x + dirX * rad;
				let py = center.y + dirY * rad;
				const pz = center.z + dirZ * rad;

				if ( level === 0 && s === 0 ) {

					py = 0;

				} else if ( py < 0 ) {

					py = 0;

				}

				ringPointsX[ r ] = px;
				ringPointsY[ r ] = py;
				ringPointsZ[ r ] = pz;

			}

			// Compute slope tilt along axis for accurate analytic normals on tapered tubes
			const rPrev = radii[ Math.max( 0, s - 1 ) ];
			const rNext = radii[ Math.min( segCount, s + 1 ) ];
			const dArc = Math.max( 1e-4, arcLens[ Math.min( segCount, s + 1 ) ] - arcLens[ Math.max( 0, s - 1 ) ] );
			const drDs = ( rNext - rPrev ) / dArc;

			for ( let r = 0; r <= radialSegs; r ++ ) {

				const px = ringPointsX[ r ];
				const py = ringPointsY[ r ];
				const pz = ringPointsZ[ r ];
				const dirX = ringRadX[ r ];
				const dirY = ringRadY[ r ];
				const dirZ = ringRadZ[ r ];

				// Circumferential tangent via periodic central difference (zero seam crease)
				const rPrevIdx = ( r === 0 ) ? radialSegs - 1 : r - 1;
				const rNextIdx = ( r === radialSegs ) ? 1 : r + 1;
				_vTangU.set(
					ringPointsX[ rNextIdx ] - ringPointsX[ rPrevIdx ],
					ringPointsY[ rNextIdx ] - ringPointsY[ rPrevIdx ],
					ringPointsZ[ rNextIdx ] - ringPointsZ[ rPrevIdx ]
				);

				// Axial surface tangent incorporating taper slope
				_vTangV.set(
					fT.x + dirX * drDs,
					fT.y + dirY * drDs,
					fT.z + dirZ * drDs
				);

				_vCross.crossVectors( _vTangV, _vTangU );

				if ( _vCross.lengthSq() < 1e-10 ) {

					_vCross.set( dirX, dirY, dirZ );

				} else {

					_vCross.normalize();
					// Ensure strictly outward orientation
					if ( _vCross.x * dirX + _vCross.y * dirY + _vCross.z * dirZ < 0 ) {

						_vCross.negate();

					}

				}

				// Vertex Ambient Occlusion (root contact + child fork + parent fork crevices)
				let ao = 1.0;

				if ( level === 0 ) {

					// Ground contact occlusion near roots y = 0..0.75
					const groundAo = _smoothstep( 0, 0.75, py );
					ao *= 0.56 + 0.44 * groundAo;

					// Buttress valley AO
					if ( buttressAmp > 0 ) {

						const theta = ( r / radialSegs ) * TWO_PI;
						const valley = 0.5 + 0.5 * Math.cos( ( cfg.rootButtressCount || 5 ) * theta + buttressPhase );
						ao *= 0.84 + 0.16 * valley;

					}

				} else {

					// Child branch base fork crease darkening
					const forkFade = _smoothstep( 0.0, 0.30, uFrac );
					ao *= 0.50 + 0.50 * forkFade;

					// Slight interior crown shading on higher levels
					ao *= MathUtils.clamp( 0.82 + 0.18 * ( py / treeHeight ), 0.68, 1.0 );

				}

				// Parent branch fork crease darkening near child branch attachment points
				for ( let f = 0; f < childForks.length; f ++ ) {

					const fk = childForks[ f ];
					const du = Math.abs( uFrac - fk.u );

					if ( du < 0.11 ) {

						const prox = 1 - du / 0.11;
						const facing = Math.max( 0, dirX * fk.dir.x + dirY * fk.dir.y + dirZ * fk.dir.z );
						ao *= 1 - 0.38 * prox * ( 0.45 + 0.55 * facing );

					}

				}

				ao = MathUtils.clamp( ao, 0.38, 1.0 );

				woodPos.push( px, py, pz );
				woodNorm.push( _vCross.x, _vCross.y, _vCross.z );
				woodUv.push( r / radialSegs, uvV );
				// Subtle warm wood AO tint (darker creases slightly warmer/deeper)
				woodCol.push( ao, ao * ( 0.96 + 0.04 * ao ), ao * ( 0.92 + 0.08 * ao ) );

			}

		}

		// Connect adjacent rings with outward-facing CCW triangles
		for ( let s = 0; s < segCount; s ++ ) {

			const row0 = baseVertex + s * ringStride;
			const row1 = row0 + ringStride;

			for ( let r = 0; r < radialSegs; r ++ ) {

				const a = row0 + r;
				const b = row0 + r + 1;
				const c = row1 + r;
				const d = row1 + r + 1;

				woodIdx.push( a, b, c, b, d, c );

			}

		}

		// Tip apex cap so branches terminate cleanly
		const tipIdx = woodPos.length / 3;
		const tipPt = pts[ segCount ];
		const tipTan = tangents[ segCount ];
		const tipLen = Math.max( 0.01, radii[ segCount ] * 1.4 );
		woodPos.push(
			tipPt.x + tipTan.x * tipLen,
			Math.max( 0, tipPt.y + tipTan.y * tipLen ),
			tipPt.z + tipTan.z * tipLen
		);
		woodNorm.push( tipTan.x, tipTan.y, tipTan.z );
		woodUv.push( 0.5, ( arcLens[ segCount ] + tipLen ) / avgCircumference );
		woodCol.push( 0.92, 0.92, 0.90 );

		const lastRow = baseVertex + segCount * ringStride;

		for ( let r = 0; r < radialSegs; r ++ ) {

			woodIdx.push( lastRow + r, lastRow + r + 1, tipIdx );

		}

	}

	/**
	 * Recursively generates a Weber-Penn–inspired 3D branch and spawns child limbs
	 * or terminal foliage anchor sites.
	 *
	 * @param {Vector3} origin - Starting 3D position.
	 * @param {Vector3} initDir - Initial unit growth direction.
	 * @param {number} length - Branch arc length.
	 * @param {number} baseRadius - Base radius.
	 * @param {number} tipRadius - Tip radius.
	 * @param {number} level - Recursion depth (`0` = trunk).
	 * @param {number} boughPhase - Shared phase for coherent wind sway along this bough.
	 */
	function growBranch( origin, initDir, length, baseRadius, tipRadius, level, boughPhase ) {

		branchCount ++;

		const segs = level === 0
			? Math.max( 8, cfg.trunkSegments | 0 )
			: Math.max( 4, Math.round( ( cfg.trunkSegments || 12 ) * Math.pow( 0.62, level ) ) );
		const radialSegs = level === 0
			? Math.max( 8, cfg.trunkRadialSegments | 0 )
			: Math.max( 5, ( cfg.trunkRadialSegments || 10 ) - level * 2 );

		const pts = new Array( segs + 1 );
		const radii = new Array( segs + 1 );
		const stepLen = length / segs;

		const curPos = origin.clone();
		const curDir = initDir.clone().normalize();

		// Organic curvature axis perpendicular to initial direction
		const bendAzimuth = rng() * TWO_PI;
		const bendAxis = new Vector3( Math.cos( bendAzimuth ), 0, Math.sin( bendAzimuth ) );
		if ( Math.abs( bendAxis.dot( curDir ) ) > 0.92 ) bendAxis.set( 1, 0, 0 );
		bendAxis.cross( curDir ).normalize();

		const curveAmt = level === 0
			? ( cfg.trunkCurve || 0.14 )
			: ( cfg.branchCurves[ Math.min( level - 1, cfg.branchCurves.length - 1 ) ] || 0.15 );
		const gnarlAmt = ( cfg.gnarl || 0.18 ) * ( level === 0 ? 0.55 : 1.0 );
		const gnarlSeedA = rng() * TWO_PI;
		const gnarlSeedB = rng() * TWO_PI;

		pts[ 0 ] = curPos.clone();
		radii[ 0 ] = baseRadius;

		for ( let s = 1; s <= segs; s ++ ) {

			const u = s / segs;

			// Curvature pitch along spline
			const stepCurve = ( curveAmt / segs ) * ( level === 0 ? ( 0.6 + 0.8 * u ) : 1.0 );
			_qStep.setFromAxisAngle( bendAxis, stepCurve );
			curDir.applyQuaternion( _qStep );

			// Phototropism / gravity pull (strong downward droop for weeping willow)
			let gravPull = 0;

			if ( level > 0 ) {

				if ( cfg.crownShape === 'WEEPING' ) {

					// Level 1 arches up then outward; Level 2-3 cascade downward
					gravPull = level === 1 ? ( 0.24 - 0.52 * u ) : ( cfg.gravity * ( 0.45 + 0.85 * u ) );

				} else if ( cfg.crownShape === 'CONICAL' ) {

					// Conifer boughs droop slightly mid-span then lift subtly at tips
					gravPull = - 0.18 * ( 1 - u ) + 0.24 * u;

				} else {

					gravPull = ( cfg.gravity || 0.12 ) * ( 0.4 + 0.6 * u );

				}

				curDir.y += gravPull / segs;

			}

			// Deterministic 3D organic gnarl wander
			if ( gnarlAmt > 0 ) {

				const wx = Math.sin( u * 5.2 + gnarlSeedA ) * gnarlAmt / segs;
				const wz = Math.cos( u * 4.7 + gnarlSeedB ) * gnarlAmt / segs;
				curDir.x += wx;
				curDir.z += wz;

			}

			curDir.normalize();
			curPos.addScaledVector( curDir, stepLen );

			// Keep hanging willow tips above ground
			if ( curPos.y < 0.35 && level > 0 ) {

				curPos.y = 0.35;
				if ( curDir.y < 0 ) curDir.y *= 0.2;
				curDir.normalize();

			}

			pts[ s ] = curPos.clone();
			const taperPow = level === 0 ? 0.78 : 0.88;
			radii[ s ] = MathUtils.lerp( baseRadius, tipRadius, Math.pow( u, taperPow ) );

		}

		const childForks = [];
		const maxLevels = cfg.levels | 0;

		if ( level < maxLevels ) {

			const countIdx = Math.min( level, cfg.branchCounts.length - 1 );
			const rawCount = cfg.branchCounts[ countIdx ] || 0;
			const childCount = Math.max( 0, Math.round( rawCount ) );

			const startF = level === 0 ? ( cfg.branchStartFrac ?? 0.34 ) : 0.28;
			const endF = level === 0 ? ( cfg.branchEndFrac ?? 0.96 ) : 0.96;
			const lenRatio = cfg.branchLengthRatios[ Math.min( level, cfg.branchLengthRatios.length - 1 ) ] || 0.55;
			const radRatio = cfg.branchRadiusRatios[ Math.min( level, cfg.branchRadiusRatios.length - 1 ) ] || 0.50;
			const downAngleBase = cfg.branchDownAngles[ Math.min( level, cfg.branchDownAngles.length - 1 ) ] || 0.78;

			const azimuthOffset = rng() * TWO_PI;

			for ( let c = 0; c < childCount; c ++ ) {

				const fracIdx = childCount > 1 ? c / ( childCount - 1 ) : 0.75;
				const jitterU = ( rng() - 0.5 ) * ( level === 0 && cfg.crownShape === 'CONICAL' ? 0.02 : 0.06 );
				const uSpawn = MathUtils.clamp( MathUtils.lerp( startF, endF, fracIdx ) + jitterU, 0.14, 0.98 );

				// Sample parent position, tangent, and radius at uSpawn
				const fIdx = uSpawn * segs;
				const i0 = Math.min( segs - 1, Math.floor( fIdx ) );
				const localT = fIdx - i0;
				const spawnPos = new Vector3().lerpVectors( pts[ i0 ], pts[ i0 + 1 ], localT );
				const parentTan = new Vector3().subVectors( pts[ i0 + 1 ], pts[ i0 ] ).normalize();
				const parentRad = MathUtils.lerp( radii[ i0 ], radii[ i0 + 1 ], localT );

				// Construct orthonormal frame around parent tangent
				const fN = new Vector3();
				const fB = new Vector3();
				_initFrame( parentTan, fN, fB );

				const azimuth = azimuthOffset + c * GOLDEN_ANGLE + ( rng() - 0.5 ) * 0.42;
				const radialOut = new Vector3()
					.addScaledVector( fN, Math.cos( azimuth ) )
					.addScaledVector( fB, Math.sin( azimuth ) )
					.normalize();

				// Down-angle relative to parent direction
				const angleJitter = ( rng() - 0.5 ) * 0.24;
				let downAngle = downAngleBase + angleJitter;

				if ( cfg.crownShape === 'CONICAL' && level === 0 ) {

					// Conifer upper whorls angle slightly higher than drooping lower boughs
					downAngle = MathUtils.lerp( 1.48, 0.88, fracIdx ) + angleJitter * 0.5;

				}

				const childDir = new Vector3()
					.addScaledVector( parentTan, Math.cos( downAngle ) )
					.addScaledVector( radialOut, Math.sin( downAngle ) )
					.normalize();

				// Slightly bias broad trees upward on lower primary boughs
				if ( level === 0 && cfg.crownShape !== 'CONICAL' ) {

					childDir.y = Math.max( childDir.y, 0.22 );
					childDir.normalize();

				}

				const envelope = level === 0 ? _crownEnvelope( cfg.crownShape, fracIdx ) : ( 0.48 + 0.52 * ( 1 - fracIdx * 0.55 ) );
				const childLen = length * lenRatio * envelope * ( 0.86 + rng() * 0.28 );
				const childBaseR = Math.max( 0.012, parentRad * radRatio * ( 0.85 + 0.25 * ( 1 - fracIdx * 0.4 ) ) );
				const childTipR = Math.max( 0.005, childBaseR * ( level + 1 >= maxLevels ? 0.22 : 0.34 ) );

				const childPhase = level === 0 ? ( rng() * TWO_PI ) : boughPhase;

				childForks.push( { u: uSpawn, dir: childDir.clone() } );

				growBranch( spawnPos, childDir, childLen, childBaseR, childTipR, level + 1, childPhase );

			}

			// Add a continuing upper crown split for deciduous trees so top silhouette feels natural
			if ( level === 0 && cfg.crownShape !== 'CONICAL' && cfg.crownShape !== 'PALM_CROWN' ) {

				const apexPos = pts[ segs ].clone();
				const apexTan = new Vector3().subVectors( pts[ segs ], pts[ segs - 1 ] ).normalize();
				const apexRad = radii[ segs ];

				for ( let k = 0; k < 2; k ++ ) {

					const az = azimuthOffset + k * Math.PI + rng() * 0.8;
					const splitDir = apexTan.clone()
						.add( new Vector3( Math.cos( az ) * 0.42, 0.35, Math.sin( az ) * 0.42 ) )
						.normalize();
					childForks.push( { u: 0.99, dir: splitDir.clone() } );
					growBranch(
						apexPos, splitDir,
						length * lenRatio * 0.62,
						Math.max( 0.02, apexRad * 0.72 ),
						Math.max( 0.008, apexRad * 0.18 ),
						1, rng() * TWO_PI
					);

				}

			}

		}

		// Record canopy foliage anchor sites on upper branches & terminal twigs
		const isTerminal = level >= maxLevels;
		const isUpperSecondary = level >= Math.max( 1, maxLevels - 1 );

		if ( ( isTerminal || isUpperSecondary ) && cfg.crownShape !== 'PALM_CROWN' ) {

			const sampleStart = isTerminal ? 0.28 : 0.62;
			const sampleCount = isTerminal ? ( cfg.crownShape === 'WEEPING' ? 5 : 4 ) : 2;

			for ( let k = 0; k < sampleCount; k ++ ) {

				const frac = sampleCount > 1 ? MathUtils.lerp( sampleStart, 1.0, k / ( sampleCount - 1 ) ) : 1.0;
				const fIdx = frac * segs;
				const i0 = Math.min( segs - 1, Math.floor( fIdx ) );
				const localT = fIdx - i0;
				const p = new Vector3().lerpVectors( pts[ i0 ], pts[ i0 + 1 ], localT );
				const tan = new Vector3().subVectors( pts[ i0 + 1 ], pts[ i0 ] ).normalize();

				anchors.push( {
					pos: p,
					dir: tan,
					boughPhase,
					level,
					frondFrac: frac
				} );

			}

		}

		// Conifer spire crown tip anchor
		if ( level === 0 && cfg.crownShape === 'CONICAL' ) {

			for ( let k = 0; k < 4; k ++ ) {

				const uTop = 0.88 + ( k / 3 ) * 0.12;
				const fIdx = uTop * segs;
				const i0 = Math.min( segs - 1, Math.floor( fIdx ) );
				const localT = fIdx - i0;
				const p = new Vector3().lerpVectors( pts[ i0 ], pts[ i0 + 1 ], localT );
				anchors.push( {
					pos: p,
					dir: new Vector3( 0, 1, 0 ),
					boughPhase: k * 0.8,
					level: 2,
					frondFrac: 1.0
				} );

			}

		}

		// Palm coastal crown frond anchor curves radiating from curved trunk apex
		if ( level === 0 && cfg.crownShape === 'PALM_CROWN' ) {

			const apex = pts[ segs ].clone();
			const frondCount = Math.max( 10, cfg.branchCounts[ 0 ] || 15 );
			const frondLen = treeHeight * ( cfg.branchLengthRatios[ 0 ] || 0.46 );
			const segmentsPerFrond = Math.max( 6, Math.round( cfg.leafCount / frondCount ) );

			// Add short woody petiole crownshaft stubs for visual attachment at trunk apex
			for ( let f = 0; f < frondCount; f ++ ) {

				const tier = f % 3; // 0 = upper steep, 1 = mid sweeping, 2 = lower drooping
				const az = f * GOLDEN_ANGLE + ( rng() - 0.5 ) * 0.22;
				const elevStart = tier === 0 ? 1.08 : ( tier === 1 ? 0.66 : 0.28 );
				const droopRate = tier === 0 ? 1.15 : ( tier === 1 ? 1.42 : 1.58 );
				const thisLen = frondLen * ( tier === 0 ? 0.84 : ( tier === 1 ? 1.05 : 0.96 ) ) * ( 0.90 + rng() * 0.20 );
				const fPhase = rng() * TWO_PI;

				const cosAz = Math.cos( az );
				const sinAz = Math.sin( az );

				// Emit short curved woody petiole base attached into crownshaft
				const petPts = [];
				const petRads = [];
				const petLen = thisLen * 0.24;

				for ( let ps = 0; ps <= 3; ps ++ ) {

					const pu = ps / 3;
					const dist = pu * petLen;
					const elev = elevStart - pu * 0.22;
					petPts.push( new Vector3(
						apex.x + cosAz * Math.cos( elev ) * dist,
						apex.y + Math.sin( elev ) * dist - 0.06,
						apex.z + sinAz * Math.cos( elev ) * dist
					) );
					petRads.push( MathUtils.lerp( radii[ segs ] * 0.22, radii[ segs ] * 0.07, pu ) );

				}

				appendBranchTube( petPts, petRads, 5, 1, [], false );

				// Place arching pinnate palm leaflet cluster anchors along the full frond curve
				const curP = apex.clone().add( new Vector3( 0, - 0.06, 0 ) );
				const stepDist = thisLen / segmentsPerFrond;

				for ( let s = 0; s < segmentsPerFrond; s ++ ) {

					const frac = ( s + 0.45 ) / segmentsPerFrond;
					const pitch = elevStart - droopRate * Math.pow( frac, 1.18 );
					const tan = new Vector3(
						cosAz * Math.cos( pitch ),
						Math.sin( pitch ),
						sinAz * Math.cos( pitch )
					).normalize();

					curP.addScaledVector( tan, stepDist );

					anchors.push( {
						pos: curP.clone(),
						dir: tan,
						boughPhase: fPhase,
						level: 1,
						frondFrac: frac,
						palmFrondIndex: f
					} );

				}

			}

		}

		appendBranchTube( pts, radii, radialSegs, level, childForks, cfg.crownShape === 'PALM_CROWN' && level === 0 );

	}

	// Grow the main trunk strictly starting at (0, 0, 0)
	const trunkLeanAz = rng() * TWO_PI;
	const trunkLean = cfg.crownShape === 'PALM_CROWN' ? 0.16 : ( cfg.trunkCurve || 0.14 ) * 0.26;
	const initTrunkDir = new Vector3(
		Math.cos( trunkLeanAz ) * trunkLean,
		1.0,
		Math.sin( trunkLeanAz ) * trunkLean
	).normalize();

	growBranch(
		new Vector3( 0, 0, 0 ),
		initTrunkDir,
		treeHeight,
		trunkBaseRadius,
		Math.max( 0.02, trunkBaseRadius * ( cfg.trunkTipRatio || 0.24 ) ),
		0,
		rng() * TWO_PI
	);

	// Assemble single merged trunk + boughs + twigs BufferGeometry
	const trunkGeometry = new BufferGeometry();
	trunkGeometry.setAttribute( 'position', new Float32BufferAttribute( woodPos, 3 ) );
	trunkGeometry.setAttribute( 'normal', new Float32BufferAttribute( woodNorm, 3 ) );
	trunkGeometry.setAttribute( 'uv', new Float32BufferAttribute( woodUv, 2 ) );
	trunkGeometry.setAttribute( 'color', new Float32BufferAttribute( woodCol, 3 ) );

	const woodVertCount = woodPos.length / 3;
	trunkGeometry.setIndex(
		woodVertCount > 65535
			? new Uint32BufferAttribute( woodIdx, 1 )
			: new Uint16BufferAttribute( woodIdx, 1 )
	);
	trunkGeometry.computeBoundingBox();
	trunkGeometry.computeBoundingSphere();

	// Track owned resources for leak-free idempotent dispose()
	const ownedGeometries = [ trunkGeometry ];
	const ownedMaterials = [];
	const ownedTextures = [];

	// Bark material with procedural tactile DataTexture albedo + bumpMap
	let barkMaterial = cfg.barkMaterial || null;

	if ( ! barkMaterial ) {

		const barkTex = _createBarkTextures( cfg.barkStyle, cfg.barkColor, cfg.barkDarkColor, cfg.seed );
		ownedTextures.push( barkTex.map, barkTex.bumpMap );

		barkMaterial = new MeshStandardMaterial( {
			color: 0xffffff,
			map: barkTex.map,
			bumpMap: barkTex.bumpMap,
			bumpScale: cfg.bumpScale !== undefined ? cfg.bumpScale : 0.04,
			roughness: cfg.barkRoughness !== undefined ? cfg.barkRoughness : 0.90,
			metalness: 0.0,
			vertexColors: true
		} );
		barkMaterial.name = `BotanicalBark_${ cfg.name }`;
		ownedMaterials.push( barkMaterial );

	}

	const trunkMesh = new Mesh( trunkGeometry, barkMaterial );
	trunkMesh.name = `BotanicalTree_Trunk_${ cfg.name }`;
	trunkMesh.userData.role = 'wood';
	trunkMesh.castShadow = cfg.castShadow;
	trunkMesh.receiveShadow = cfg.receiveShadow;

	// Build single-draw-call InstancedMesh foliage canopy
	const leafClusterGeo = _createLeafClusterGeometry( cfg.leafType, ! cfg.foliageMaterial );
	ownedGeometries.push( leafClusterGeo );

	let foliageMaterial = cfg.foliageMaterial || null;

	if ( ! foliageMaterial ) {

		const leafTex = _createLeafTexture( cfg.leafType, cfg.seed + 7919 );
		ownedTextures.push( leafTex );

		foliageMaterial = new MeshStandardMaterial( {
			color: 0xffffff,
			map: leafTex,
			alphaTest: 0.42,
			roughness: cfg.leafRoughness !== undefined ? cfg.leafRoughness : 0.72,
			metalness: 0.0
		} );
		foliageMaterial.name = `BotanicalFoliage_${ cfg.name }`;
		ownedMaterials.push( foliageMaterial );

	}

	// Ensure fallback anchor if custom levels=0 non-palm config produced none
	if ( anchors.length === 0 ) {

		anchors.push( {
			pos: new Vector3( 0, treeHeight, 0 ),
			dir: new Vector3( 0, 1, 0 ),
			boughPhase: 0,
			level: 1,
			frondFrac: 1.0
		} );

	}

	// Measure canopy centroid & vertical span for sunlit / shaded color grading & sway weights
	let minAnchorY = Infinity;
	let maxAnchorY = - Infinity;
	let maxAnchorRad = 0.001;
	let sumX = 0;
	let sumY = 0;
	let sumZ = 0;

	for ( let i = 0; i < anchors.length; i ++ ) {

		const p = anchors[ i ].pos;
		sumX += p.x;
		sumY += p.y;
		sumZ += p.z;
		if ( p.y < minAnchorY ) minAnchorY = p.y;
		if ( p.y > maxAnchorY ) maxAnchorY = p.y;
		const r = Math.hypot( p.x, p.z );
		if ( r > maxAnchorRad ) maxAnchorRad = r;

	}

	const canopyCenterX = sumX / anchors.length;
	const canopyCenterY = sumY / anchors.length;
	const canopyCenterZ = sumZ / anchors.length;
	const canopyHeightSpan = Math.max( 0.5, maxAnchorY - minAnchorY );

	const instanceCount = cfg.crownShape === 'PALM_CROWN'
		? anchors.length
		: cfg.leafCount;

	const foliageMesh = new InstancedMesh( leafClusterGeo, foliageMaterial, instanceCount );
	foliageMesh.name = `BotanicalTree_Foliage_${ cfg.name }`;
	foliageMesh.userData.role = 'foliage';
	foliageMesh.castShadow = cfg.castShadow;
	foliageMesh.receiveShadow = cfg.receiveShadow;

	// Preallocated SoA rest transform buffers for zero-allocation pure-time wind evaluation
	const basePos = new Float32Array( instanceCount * 3 );
	const baseQuat = new Float32Array( instanceCount * 4 );
	const baseScale = new Float32Array( instanceCount * 3 );
	// swayMeta stride 4: [ swayWeight, localPhase, freqScale, boughPhase ]
	const swayMeta = new Float32Array( instanceCount * 4 );

	const palette = cfg.leafColors.map( ( hex ) => new Color( hex ) );
	const baseLeafSize = Math.max( 0.12, cfg.leafSize || 0.78 );
	const leafSizeVar = MathUtils.clamp( cfg.leafSizeVar !== undefined ? cfg.leafSizeVar : 0.24, 0, 0.75 );

	for ( let i = 0; i < instanceCount; i ++ ) {

		const anchor = cfg.crownShape === 'PALM_CROWN'
			? anchors[ i ]
			: anchors[ Math.floor( ( i / instanceCount ) * anchors.length ) % anchors.length ];

		let px = anchor.pos.x;
		let py = anchor.pos.y;
		let pz = anchor.pos.z;

		// Organic scatter around upper branch tips (strictly aligned along rachis for palms)
		if ( cfg.crownShape !== 'PALM_CROWN' ) {

			const spreadR = baseLeafSize * ( cfg.crownShape === 'WEEPING' ? 0.52 : 0.68 ) * Math.pow( rng(), 0.55 );
			const theta = rng() * TWO_PI;
			const phi = Math.acos( 2 * rng() - 1 );
			px += spreadR * Math.sin( phi ) * Math.cos( theta );
			py += spreadR * Math.cos( phi ) * ( cfg.crownShape === 'WEEPING' ? 0.45 : 0.72 );
			pz += spreadR * Math.sin( phi ) * Math.sin( theta );

			if ( py < 0.65 ) py = 0.65 + rng() * 0.25;

		}

		// Compute orientation quaternion tailored to botanical species
		if ( cfg.crownShape === 'PALM_CROWN' ) {

			// Align leaflet cluster cleanly along arching palm frond direction
			_vDir.copy( anchor.dir ).normalize();
			_qOrient.setFromUnitVectors( _vForward, _vDir );
			const rollJitter = ( rng() - 0.5 ) * 0.12;
			_qStep.setFromAxisAngle( _vDir, rollJitter );
			_qOrient.premultiply( _qStep );

		} else if ( cfg.crownShape === 'WEEPING' ) {

			// Hang vertically downward with randomized azimuth
			_qOrient.setFromAxisAngle( _vUp, rng() * TWO_PI );
			_qStep.setFromAxisAngle( _vRight, ( rng() - 0.5 ) * 0.16 );
			_qOrient.multiply( _qStep );

		} else if ( cfg.crownShape === 'CONICAL' ) {

			// Orient conifer needle sprays outward along radiating whorl boughs
			_vDir.set( px, 0.18, pz );
			if ( _vDir.lengthSq() < 1e-6 ) _vDir.set( 1, 0.2, 0 );
			_vDir.normalize();
			_qOrient.setFromUnitVectors( _vForward, _vDir );
			_qStep.setFromAxisAngle( _vUp, ( rng() - 0.5 ) * 0.55 );
			_qOrient.premultiply( _qStep );

		} else {

			// Broadleaf / Cherry Blossom: face gently outward from canopy center + organic twist
			_vDir.set( px - canopyCenterX, ( py - canopyCenterY ) * 0.6 + 0.45, pz - canopyCenterZ );
			if ( _vDir.lengthSq() < 1e-6 ) _vDir.set( 0, 1, 0 );
			_vDir.normalize();
			_qOrient.setFromUnitVectors( _vUp, _vDir );
			_qStep.setFromAxisAngle( _vDir, rng() * TWO_PI );
			_qOrient.premultiply( _qStep );

		}

		// Scale variation tailored per species
		let sx = baseLeafSize * ( 1 + ( rng() * 2 - 1 ) * leafSizeVar );
		let sy = sx * ( 0.90 + rng() * 0.22 );
		let sz = sx * ( 0.90 + rng() * 0.22 );

		if ( cfg.crownShape === 'PALM_CROWN' ) {

			// Taper palm leaflets smoothly near base and narrow whip tip
			const frondProfile = Math.sin( Math.pow( MathUtils.clamp( anchor.frondFrac, 0.05, 0.98 ), 0.65 ) * Math.PI );
			const sFrond = baseLeafSize * ( 0.48 + 0.72 * frondProfile );
			sx = sFrond;
			sy = sFrond * 0.85;
			sz = sFrond * 0.95;

		} else if ( cfg.crownShape === 'CONICAL' ) {

			// Smaller tighter sprays near spire apex
			const heightFrac = MathUtils.clamp( ( py - minAnchorY ) / canopyHeightSpan, 0, 1 );
			const coneScale = 1.12 - 0.48 * heightFrac;
			sx *= coneScale;
			sy *= coneScale;
			sz *= coneScale;

		}

		const p3 = i * 3;
		const q4 = i * 4;
		basePos[ p3 ] = px;
		basePos[ p3 + 1 ] = py;
		basePos[ p3 + 2 ] = pz;

		baseQuat[ q4 ] = _qOrient.x;
		baseQuat[ q4 + 1 ] = _qOrient.y;
		baseQuat[ q4 + 2 ] = _qOrient.z;
		baseQuat[ q4 + 3 ] = _qOrient.w;

		baseScale[ p3 ] = sx;
		baseScale[ p3 + 1 ] = sy;
		baseScale[ p3 + 2 ] = sz;

		// Compute wind sway weight (0 near trunk/crownshaft -> 1 at outer upper branch tips)
		const radNorm = MathUtils.clamp( Math.hypot( px, pz ) / maxAnchorRad, 0, 1 );
		const heightNorm = MathUtils.clamp( py / treeHeight, 0, 1 );
		const swayWeight = cfg.crownShape === 'PALM_CROWN'
			? MathUtils.clamp( Math.pow( anchor.frondFrac, 1.35 ), 0.06, 1.0 )
			: MathUtils.clamp( 0.22 + 0.48 * radNorm + 0.30 * heightNorm, 0.15, 1.0 );

		swayMeta[ q4 ] = swayWeight;
		swayMeta[ q4 + 1 ] = rng() * TWO_PI; // individual flutter phase
		swayMeta[ q4 + 2 ] = 0.82 + rng() * 0.42; // individual frequency multiplier
		swayMeta[ q4 + 3 ] = anchor.boughPhase; // cohesive bough phase

		// Write rest matrix
		_vPos.set( px, py, pz );
		_vScale.set( sx, sy, sz );
		_mInst.compose( _vPos, _qOrient, _vScale );
		foliageMesh.setMatrixAt( i, _mInst );

		// Rich multi-toned per-instance color variation (sunlit top/outer vs shaded interior)
		const palA = palette[ Math.floor( rng() * palette.length ) ];
		const palB = palette[ Math.floor( rng() * palette.length ) ];
		_cTmp.copy( palA ).lerp( palB, rng() * 0.55 );

		const exposure = MathUtils.clamp( 0.55 * ( ( py - minAnchorY ) / canopyHeightSpan ) + 0.45 * radNorm, 0, 1 );
		const lightShift = ( exposure - 0.48 ) * 0.14 + ( rng() - 0.5 ) * 0.08;
		const hueShift = ( rng() - 0.5 ) * 0.024 + ( exposure - 0.5 ) * 0.014;
		const satShift = ( rng() - 0.5 ) * 0.08;
		_cTmp.offsetHSL( hueShift, satShift, lightShift );

		// Warm sunlit tip highlight for blossoms and foliage
		if ( exposure > 0.72 ) {

			_cAux.setRGB( 1.0, 0.98, 0.92 );
			_cTmp.lerp( _cAux, ( exposure - 0.72 ) * 0.22 );

		}

		foliageMesh.setColorAt( i, _cTmp );

	}

	foliageMesh.instanceMatrix.needsUpdate = true;
	if ( foliageMesh.instanceColor ) foliageMesh.instanceColor.needsUpdate = true;
	foliageMesh.computeBoundingBox();
	foliageMesh.computeBoundingSphere();

	// Assemble final hero tree Group
	const tree = new Group();
	tree.name = `BotanicalTree_${ cfg.name }`;
	tree.isBotanicalTree = true;
	tree.preset = cfg.name;
	tree.trunkMesh = trunkMesh;
	tree.foliageMesh = foliageMesh;

	tree.add( trunkMesh );
	tree.add( foliageMesh );

	if ( cfg.scale !== 1.0 ) {

		tree.scale.setScalar( cfg.scale );

	}

	const baseAmp = Number.isFinite( cfg.swayAmplitude ) ? cfg.swayAmplitude : 0.12;
	const baseFreq = Number.isFinite( cfg.swayFrequency ) ? cfg.swayFrequency : 1.5;
	const isWeeping = cfg.crownShape === 'WEEPING';

	/**
	 * Pure-time deterministic wind animation driving smooth cohesive branch-tip sway
	 * and micro leaf-cluster flutter across the single-draw-call `InstancedMesh` canopy.
	 * Zero per-frame heap allocations; safe for arbitrary timeline scrubbing and motion blur.
	 *
	 * @param {number} [timeSeconds=0] - Evaluation time in seconds.
	 * @param {Object} [options={}] - Wind parameters.
	 * @param {number} [options.windStrength=0.35] - Wind force (`0` restores exact rest transforms).
	 * @param {(Vector3|Array<number>|Object)} [options.windDir=[1,0,0.3]] - Horizontal wind direction in tree-local space.
	 * @return {Group} This botanical tree `Group` for chaining.
	 */
	tree.evaluate = function evaluate( timeSeconds = 0, options = {} ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const opts = options || {};
		const windStrength = Number.isFinite( opts.windStrength ) ? Math.max( 0, opts.windStrength ) : 0.35;

		_readVec3( opts.windDir, 1, 0, 0.3, _vWind );
		_vWind.y = 0;

		if ( _vWind.lengthSq() > 1e-8 ) {

			_vWind.normalize();

		} else {

			_vWind.set( 1, 0, 0 );

		}

		// Perpendicular horizontal axis for natural wind-lean pitching
		_vWindPerp.set( - _vWind.z, 0, _vWind.x );

		// Smooth multi-harmonic macro gust envelope
		const gustEnv = 0.68 + 0.24 * Math.sin( t * 0.71 ) + 0.14 * Math.sin( t * 1.49 + 1.15 );
		const effectiveAmp = baseAmp * windStrength * gustEnv;

		for ( let i = 0; i < instanceCount; i ++ ) {

			const p3 = i * 3;
			const q4 = i * 4;

			const bx = basePos[ p3 ];
			const by = basePos[ p3 + 1 ];
			const bz = basePos[ p3 + 2 ];

			_qBase.set( baseQuat[ q4 ], baseQuat[ q4 + 1 ], baseQuat[ q4 + 2 ], baseQuat[ q4 + 3 ] );
			_vScale.set( baseScale[ p3 ], baseScale[ p3 + 1 ], baseScale[ p3 + 2 ] );

			if ( windStrength <= 1e-6 ) {

				_vPos.set( bx, by, bz );
				_mInst.compose( _vPos, _qBase, _vScale );
				foliageMesh.setMatrixAt( i, _mInst );
				continue;

			}

			const swayW = swayMeta[ q4 ];
			const localPhase = swayMeta[ q4 + 1 ];
			const freqMul = swayMeta[ q4 + 2 ];
			const boughPhase = swayMeta[ q4 + 3 ];

			// Cohesive bough-level primary sway wave + spatial wind traveling phase
			const spatialPhase = ( bx * _vWind.x + bz * _vWind.z ) * 0.42;
			const boughWave = Math.sin( t * baseFreq * 0.92 + boughPhase - spatialPhase ) * 0.72
				+ Math.sin( t * baseFreq * 0.48 + boughPhase * 1.37 + 0.6 ) * 0.28;

			// Individual cluster high-frequency flutter
			const flutterWave = Math.sin( t * baseFreq * 2.35 * freqMul + localPhase );
			const crossWave = Math.cos( t * baseFreq * 1.65 * freqMul + localPhase * 1.29 );

			// Steady leeward lean + oscillating sway displacement
			const pushAlong = ( 0.38 + 0.62 * boughWave ) * effectiveAmp * swayW * ( isWeeping ? 1.55 : 1.0 );
			const pushCross = crossWave * effectiveAmp * 0.34 * swayW;
			// Arc-length preserving vertical dip so leaves never stretch away from twigs
			const dipY = - Math.min( 0.25, ( pushAlong * pushAlong + pushCross * pushCross ) * 0.35 )
				+ flutterWave * effectiveAmp * 0.14 * swayW;

			_vPos.set(
				bx + _vWind.x * pushAlong + _vWindPerp.x * pushCross,
				by + dipY,
				bz + _vWind.z * pushAlong + _vWindPerp.z * pushCross
			);

			// Pitch along wind + twist flutter around local vertical axis
			const leanAngle = MathUtils.clamp( pushAlong * ( isWeeping ? 1.45 : 0.95 ), - 0.58, 0.58 );
			const flutterAngle = flutterWave * Math.min( 0.36, 0.04 + windStrength * 0.18 ) * swayW;

			_qSway.setFromAxisAngle( _vWindPerp, leanAngle );
			_vAxis.set( _vWind.x * 0.35, 1, _vWind.z * 0.35 ).normalize();
			_qFlutter.setFromAxisAngle( _vAxis, flutterAngle );

			_qFinal.copy( _qSway ).multiply( _qFlutter ).multiply( _qBase );

			_mInst.compose( _vPos, _qFinal, _vScale );
			foliageMesh.setMatrixAt( i, _mInst );

		}

		foliageMesh.instanceMatrix.needsUpdate = true;
		return tree;

	};

	// Record concise diagnostic metadata
	const trunkTriCount = woodIdx.length / 3;
	const leafTriCount = ( leafClusterGeo.index ? leafClusterGeo.index.count : 0 ) / 3;

	tree.stats = {
		preset: cfg.name,
		seed: cfg.seed,
		branchCount,
		trunkVertexCount: woodVertCount,
		trunkTriangleCount: trunkTriCount,
		leafInstanceCount: instanceCount,
		totalInstancedTriangles: trunkTriCount + leafTriCount * instanceCount,
		height: treeHeight * cfg.scale,
		canopyRadius: maxAnchorRad * cfg.scale
	};

	tree.userData = {
		role: 'tree',
		preset: cfg.name,
		seed: cfg.seed,
		bounds: {
			width: maxAnchorRad * 2 * cfg.scale,
			height: ( Math.max( treeHeight, maxAnchorY + baseLeafSize ) ) * cfg.scale,
			depth: maxAnchorRad * 2 * cfg.scale
		}
	};

	let disposed = false;

	/**
	 * Disposes all geometries, materials, and procedural `DataTexture` maps owned by this tree.
	 * External caller-supplied `barkMaterial` / `foliageMaterial` overrides are left intact.
	 */
	tree.dispose = function dispose() {

		if ( disposed ) return;
		disposed = true;

		for ( let i = 0; i < ownedGeometries.length; i ++ ) {

			ownedGeometries[ i ].dispose();

		}

		ownedGeometries.length = 0;

		for ( let i = 0; i < ownedMaterials.length; i ++ ) {

			ownedMaterials[ i ].dispose();

		}

		ownedMaterials.length = 0;

		for ( let i = 0; i < ownedTextures.length; i ++ ) {

			ownedTextures[ i ].dispose();

		}

		ownedTextures.length = 0;
		tree.userData.disposed = true;

	};

	return tree;

}
