/**
 * Chord-Inspired Photo-to-PBR Material Decomposer & Studio Material Factory.
 *
 * Converts any raw RGB photograph or AI-generated texture (e.g. camera photo, Flux,
 * Nano Banana) into a seamlessly tileable 5-map studio PBR bundle:
 * - `map` (`albedoRGBA`)          — Multi-scale Retinex/box delighted & physically calibrated sRGB albedo
 * - `normalMap` (`normalRGBA`)    — Toroidally wrapped multi-scale 3×3 Scharr + 5×5 meso-slope tangent normal
 * - `roughnessMap` (`roughnessRGBA`) — Frequency-energy micro-contrast + cavity dampness roughness `[0.06..0.92]`
 * - `aoMap` (`aoRGBA`)            — 8-direction, 4-step toroidal horizon-based cavity ambient occlusion
 * - `heightMap` (`heightRGBA`)    — Multi-band high-pass + mid-band normalized relief map `[0..255]`
 *
 * Pure-JS fallback is algorithmically identical to `rust/rusty3js-wasm/smp/materials.smp`
 * (Kernel #37 `decompose_image_to_pbr`). Pure core `'three'` imports only — 100% WebGL2,
 * WebGPU, and headless Node.js compatible.
 *
 * @module ImageToPBR
 */

import {
	DataTexture,
	LinearFilter,
	LinearMipmapLinearFilter,
	MeshPhysicalMaterial,
	NoColorSpace,
	RGBAFormat,
	RepeatWrapping,
	SRGBColorSpace,
	UnsignedByteType,
	Vector2
} from 'three';

import * as RustyWasm from '../wasm/RustyWasmCore.js';

const _SQRT_2 = Math.SQRT2;

const _COMPASS_DIRS = Object.freeze( [
	Object.freeze( [ 1, 0, 1.0 ] ),
	Object.freeze( [ 1, 1, _SQRT_2 ] ),
	Object.freeze( [ 0, 1, 1.0 ] ),
	Object.freeze( [ - 1, 1, _SQRT_2 ] ),
	Object.freeze( [ - 1, 0, 1.0 ] ),
	Object.freeze( [ - 1, - 1, _SQRT_2 ] ),
	Object.freeze( [ 0, - 1, 1.0 ] ),
	Object.freeze( [ 1, - 1, _SQRT_2 ] )
] );

/**
 * Deeply frozen catalog of 6 physically calibrated material classes for Photo-to-PBR
 * decomposition. Numeric `id` values (`0..5`) match Rust Kernel #37 (`decompose_image_to_pbr`).
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const IMAGE_PBR_CLASSES = Object.freeze( {
	STONE: Object.freeze( {
		id: 0,
		name: 'STONE',
		roughnessBase: 0.68,
		roughnessVariance: 0.20,
		normalStrength: 2.2,
		normalScale: 1.0,
		metalness: 0.0,
		delightStrength: 0.85,
		clearcoat: 0.0,
		clearcoatRoughness: 0.5,
		aoMapIntensity: 0.85,
		ior: 1.54
	} ),
	WOOD: Object.freeze( {
		id: 1,
		name: 'WOOD',
		roughnessBase: 0.52,
		roughnessVariance: 0.22,
		normalStrength: 1.8,
		normalScale: 0.95,
		metalness: 0.0,
		delightStrength: 0.85,
		clearcoat: 0.12,
		clearcoatRoughness: 0.32,
		aoMapIntensity: 0.80,
		ior: 1.52
	} ),
	METAL: Object.freeze( {
		id: 2,
		name: 'METAL',
		roughnessBase: 0.28,
		roughnessVariance: 0.16,
		normalStrength: 1.4,
		normalScale: 0.85,
		metalness: 0.92,
		delightStrength: 0.70,
		clearcoat: 0.05,
		clearcoatRoughness: 0.25,
		aoMapIntensity: 0.70,
		ior: 1.50
	} ),
	FABRIC: Object.freeze( {
		id: 3,
		name: 'FABRIC',
		roughnessBase: 0.82,
		roughnessVariance: 0.12,
		normalStrength: 1.6,
		normalScale: 0.90,
		metalness: 0.0,
		delightStrength: 0.88,
		clearcoat: 0.0,
		clearcoatRoughness: 0.6,
		aoMapIntensity: 0.90,
		ior: 1.46,
		sheen: 0.45,
		sheenRoughness: 0.65
	} ),
	PLASTIC: Object.freeze( {
		id: 4,
		name: 'PLASTIC',
		roughnessBase: 0.34,
		roughnessVariance: 0.14,
		normalStrength: 1.1,
		normalScale: 0.75,
		metalness: 0.0,
		delightStrength: 0.80,
		clearcoat: 0.25,
		clearcoatRoughness: 0.18,
		aoMapIntensity: 0.70,
		ior: 1.49
	} ),
	ORGANIC: Object.freeze( {
		id: 5,
		name: 'ORGANIC',
		roughnessBase: 0.62,
		roughnessVariance: 0.22,
		normalStrength: 2.0,
		normalScale: 1.0,
		metalness: 0.0,
		delightStrength: 0.82,
		clearcoat: 0.08,
		clearcoatRoughness: 0.38,
		aoMapIntensity: 0.85,
		ior: 1.44
	} )
} );

const _CLASSES_BY_ID = Object.freeze( [
	IMAGE_PBR_CLASSES.STONE,
	IMAGE_PBR_CLASSES.WOOD,
	IMAGE_PBR_CLASSES.METAL,
	IMAGE_PBR_CLASSES.FABRIC,
	IMAGE_PBR_CLASSES.PLASTIC,
	IMAGE_PBR_CLASSES.ORGANIC
] );

/**
 * Active Rust/WASM bridge for Kernel #37 (`decompose_image_to_pbr`).
 * Automatically binds `RustyWasm.wasmDecomposeImageToPBR` when exported by `RustyWasmCore.js`.
 *
 * @private
 * @type {?(Function|Object)}
 */
let _imageToPbrWasmBridge = typeof RustyWasm.wasmDecomposeImageToPBR === 'function'
	? RustyWasm.wasmDecomposeImageToPBR
	: null;

/**
 * Registers or clears the Rust/WebAssembly acceleration bridge for Photo-to-PBR decomposition.
 * Pass `null` to force the algorithmically identical pure-JS fallback.
 *
 * @param {?(Function|Object)} fn - Bridge function, wrapper object, raw WASM exports, or `null`.
 */
export function setImageToPBRWasmBridge( fn ) {

	_imageToPbrWasmBridge = fn || null;

}

/**
 * Returns the active Rust/WebAssembly Photo-to-PBR bridge, or `null` when using pure JS.
 *
 * @return {?(Function|Object)} Active WASM bridge or `null`.
 */
export function getImageToPBRWasmBridge() {

	return _imageToPbrWasmBridge;

}

function _nowMs() {

	return typeof performance !== 'undefined' && typeof performance.now === 'function'
		? performance.now()
		: Date.now();

}

function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

function _clamp01( v ) {

	return v < 0 ? 0 : ( v > 1 ? 1 : v );

}

function _floatToU8( v ) {

	const c = _clamp01( v );
	return Math.floor( c * 255 + 0.5 );

}

function _smoothstep( edge0, edge1, x ) {

	const denom = edge1 - edge0;
	if ( Math.abs( denom ) < 1e-8 ) return x >= edge1 ? 1 : 0;
	const t = _clamp01( ( x - edge0 ) / denom );
	return t * t * ( 3 - 2 * t );

}

function _wrapCoord( v, len ) {

	const r = v % len;
	return r < 0 ? r + len : r;

}

const _SRGB_TO_LINEAR_LUT = ( () => {

	const lut = new Float32Array( 256 );

	for ( let i = 0; i < 256; i ++ ) {

		const s = i / 255;
		lut[ i ] = s <= 0.04045 ? s / 12.92 : Math.pow( ( s + 0.055 ) / 1.055, 2.4 );

	}

	return lut;

} )();

const _LINEAR_TO_SRGB_LUT = ( () => {

	const lut = new Uint8Array( 4096 );

	for ( let i = 0; i < 4096; i ++ ) {

		const x = i / 4095;
		const srgb = x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow( x, 1 / 2.4 ) - 0.055;
		lut[ i ] = Math.floor( _clamp01( srgb ) * 255 + 0.5 );

	}

	return lut;

} )();

function _linearToSrgbU8( c ) {

	return _LINEAR_TO_SRGB_LUT[ Math.floor( _clamp01( c ) * 4095 + 0.5 ) ];

}

function _calibrateDielectricSrgb( v ) {

	let c;

	if ( v < 38 ) {

		c = 30 + ( v / 38 ) * 8;

	} else if ( v > 232 ) {

		c = 232 + ( ( v - 232 ) / 23 ) * 8;

	} else {

		c = v;

	}

	return Math.floor( _clamp( c, 30, 240 ) + 0.5 );

}

function _sampleIndex1D( k, len, wrap ) {

	if ( wrap ) {

		const r = k % len;
		return r < 0 ? r + len : r;

	}

	return k < 0 ? 0 : ( k >= len ? len - 1 : k );

}

function _boxBlur1Pass( src, tmp, dst, colSum, w, h, radius, wrap ) {

	const r = Math.max( 1, radius | 0 );
	const invWin = 1 / ( 2 * r + 1 );

	// Horizontal pass: src -> tmp
	for ( let y = 0; y < h; y ++ ) {

		const row = y * w;
		let sum = 0;

		for ( let k = - r; k <= r; k ++ ) {

			sum += src[ row + _sampleIndex1D( k, w, wrap ) ];

		}

		tmp[ row ] = sum * invWin;

		for ( let x = 1; x < w; x ++ ) {

			const left = _sampleIndex1D( x - r - 1, w, wrap );
			const right = _sampleIndex1D( x + r, w, wrap );
			sum += src[ row + right ] - src[ row + left ];
			tmp[ row + x ] = sum * invWin;

		}

	}

	// Vertical pass: tmp -> dst (row-major sequential access via colSum)
	colSum.fill( 0 );

	for ( let k = - r; k <= r; k ++ ) {

		const srow = _sampleIndex1D( k, h, wrap ) * w;

		for ( let x = 0; x < w; x ++ ) {

			colSum[ x ] += tmp[ srow + x ];

		}

	}

	for ( let x = 0; x < w; x ++ ) {

		dst[ x ] = colSum[ x ] * invWin;

	}

	for ( let y = 1; y < h; y ++ ) {

		const trow = _sampleIndex1D( y - r - 1, h, wrap ) * w;
		const brow = _sampleIndex1D( y + r, h, wrap ) * w;
		const drow = y * w;

		for ( let x = 0; x < w; x ++ ) {

			colSum[ x ] += tmp[ brow + x ] - tmp[ trow + x ];
			dst[ drow + x ] = colSum[ x ] * invWin;

		}

	}

}

function _boxBlur2Pass( src, pass1, tmp, dst, colSum, w, h, radius, wrap ) {

	_boxBlur1Pass( src, tmp, pass1, colSum, w, h, radius, wrap );
	_boxBlur1Pass( pass1, tmp, dst, colSum, w, h, radius, wrap );

}

function _roughnessClassWeights( classId ) {

	switch ( classId ) {

		case 0: return [ 0.55, 0.45 ]; // STONE
		case 1: return [ 0.50, 0.50 ]; // WOOD
		case 2: return [ 0.60, 0.40 ]; // METAL
		case 3: return [ 0.65, 0.35 ]; // FABRIC
		case 4: return [ 0.70, 0.30 ]; // PLASTIC
		default: return [ 0.55, 0.45 ]; // ORGANIC

	}

}

function _resolveMaterialClass( materialClass ) {

	if ( typeof materialClass === 'number' && Number.isInteger( materialClass ) ) {

		const byId = _CLASSES_BY_ID[ materialClass ];
		if ( byId ) return byId;

	}

	if ( materialClass && typeof materialClass === 'object' && materialClass.name ) {

		const byName = IMAGE_PBR_CLASSES[ String( materialClass.name ).trim().toUpperCase() ];
		if ( byName ) return byName;

	}

	const key = String( materialClass !== undefined ? materialClass : 'STONE' ).trim().toUpperCase();
	const cls = IMAGE_PBR_CLASSES[ key ];

	if ( ! cls ) {

		throw new Error( `ImageToPBR: Unknown materialClass "${ materialClass }". Available: ${ Object.keys( IMAGE_PBR_CLASSES ).join( ', ' ) }.` );

	}

	return cls;

}

function _parseRepeat( repeat ) {

	if ( Array.isArray( repeat ) && repeat.length >= 2 ) {

		return [ Number( repeat[ 0 ] ) || 1, Number( repeat[ 1 ] ) || 1 ];

	}

	if ( repeat && typeof repeat === 'object' && repeat.x !== undefined ) {

		return [ Number( repeat.x ) || 1, Number( repeat.y !== undefined ? repeat.y : repeat.x ) || 1 ];

	}

	if ( typeof repeat === 'number' && Number.isFinite( repeat ) ) {

		return [ repeat, repeat ];

	}

	return [ 1, 1 ];

}

function _makePBRTexture( data, width, height, isColor, anisotropy, repeatX, repeatY ) {

	const tex = new DataTexture( data, width, height, RGBAFormat, UnsignedByteType );
	tex.colorSpace = isColor ? SRGBColorSpace : NoColorSpace;
	tex.wrapS = RepeatWrapping;
	tex.wrapT = RepeatWrapping;
	tex.repeat.set( repeatX, repeatY );
	tex.minFilter = LinearMipmapLinearFilter;
	tex.magFilter = LinearFilter;
	tex.generateMipmaps = true;
	tex.anisotropy = anisotropy;
	tex.flipY = false;
	tex.needsUpdate = true;
	return tex;

}

function _extractSourcePixels( rgbaOrImage, widthArg, heightArg, optionsArg ) {

	let width = widthArg;
	let height = heightArg;
	let opts = optionsArg;

	if ( typeof widthArg === 'object' && widthArg !== null && optionsArg === undefined ) {

		opts = widthArg;
		width = undefined;
		height = undefined;

	}

	opts = opts || {};

	if ( ! rgbaOrImage ) {

		throw new Error( 'ImageToPBR: Expected an RGBA Uint8Array/Uint8ClampedArray or image/canvas source.' );

	}

	// Case 1: Raw Uint8Array / Uint8ClampedArray RGBA buffer
	if ( rgbaOrImage instanceof Uint8Array || rgbaOrImage instanceof Uint8ClampedArray ) {

		const w = Math.floor( Number( width !== undefined ? width : opts.width ) );
		const h = Math.floor( Number( height !== undefined ? height : opts.height ) );

		if ( ! Number.isFinite( w ) || ! Number.isFinite( h ) || w < 2 || h < 2 || w > 4096 || h > 4096 ) {

			throw new Error( `ImageToPBR: Invalid dimensions (${ w }x${ h }). Expected integers in [2..4096].` );

		}

		const required = w * h * 4;
		if ( rgbaOrImage.length < required ) {

			throw new Error( `ImageToPBR: RGBA buffer too small (${ rgbaOrImage.length } bytes, expected >= ${ required }).` );

		}

		const pixels = rgbaOrImage instanceof Uint8Array
			? rgbaOrImage
			: new Uint8Array( rgbaOrImage.buffer, rgbaOrImage.byteOffset, rgbaOrImage.byteLength );

		return { pixels, width: w, height: h, opts };

	}

	// Case 2: ImageData-like object ({ data: Uint8Array|Uint8ClampedArray, width, height })
	if (
		rgbaOrImage.data
		&& ( rgbaOrImage.data instanceof Uint8Array || rgbaOrImage.data instanceof Uint8ClampedArray )
		&& rgbaOrImage.width > 0
		&& rgbaOrImage.height > 0
	) {

		const w = Math.floor( Number( width !== undefined ? width : rgbaOrImage.width ) );
		const h = Math.floor( Number( height !== undefined ? height : rgbaOrImage.height ) );
		const data = rgbaOrImage.data;
		const pixels = data instanceof Uint8Array
			? data
			: new Uint8Array( data.buffer, data.byteOffset, data.byteLength );

		if ( w < 2 || h < 2 || w > 4096 || h > 4096 || pixels.length < w * h * 4 ) {

			throw new Error( `ImageToPBR: Invalid ImageData dimensions (${ w }x${ h }).` );

		}

		return { pixels, width: w, height: h, opts };

	}

	// Case 3: Browser HTMLImageElement / HTMLCanvasElement / OffscreenCanvas / ImageBitmap
	const naturalW = rgbaOrImage.naturalWidth || rgbaOrImage.videoWidth || rgbaOrImage.width || 0;
	const naturalH = rgbaOrImage.naturalHeight || rgbaOrImage.videoHeight || rgbaOrImage.height || 0;
	const w = _clamp( Math.floor( Number( width !== undefined ? width : ( opts.width !== undefined ? opts.width : naturalW ) ) ), 0, 4096 );
	const h = _clamp( Math.floor( Number( height !== undefined ? height : ( opts.height !== undefined ? opts.height : naturalH ) ) ), 0, 4096 );

	if ( w < 2 || h < 2 ) {

		throw new Error( `ImageToPBR: Unable to determine valid image dimensions (${ w }x${ h }). Ensure image is loaded.` );

	}

	let canvas = null;

	if ( typeof OffscreenCanvas !== 'undefined' ) {

		canvas = new OffscreenCanvas( w, h );

	} else if ( typeof document !== 'undefined' && typeof document.createElement === 'function' ) {

		canvas = document.createElement( 'canvas' );
		canvas.width = w;
		canvas.height = h;

	}

	if ( ! canvas ) {

		throw new Error( 'ImageToPBR: Canvas 2D API is unavailable in this environment; pass a raw Uint8Array RGBA buffer with width and height.' );

	}

	const ctx = canvas.getContext( '2d', { willReadFrequently: true } );
	if ( ! ctx ) {

		throw new Error( 'ImageToPBR: Failed to acquire 2D canvas context for image pixel extraction.' );

	}

	ctx.drawImage( rgbaOrImage, 0, 0, w, h );
	const imgData = ctx.getImageData( 0, 0, w, h );
	const pixels = new Uint8Array( imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength );

	return { pixels, width: w, height: h, opts };

}

function _jsDecomposeImageToPBR(
	src,
	width,
	height,
	materialClassId,
	makeSeamless,
	delightStrength,
	normalStrength,
	roughnessBase,
	roughnessVariance
) {

	const w = width | 0;
	const h = height | 0;
	const total = w * h;
	const byteLen = total * 4;

	const albedoRGBA = new Uint8Array( byteLen );
	const normalRGBA = new Uint8Array( byteLen );
	const roughnessRGBA = new Uint8Array( byteLen );
	const aoRGBA = new Uint8Array( byteLen );
	const heightRGBA = new Uint8Array( byteLen );

	const delight = _clamp( delightStrength, 0, 1 );
	const nStrength = _clamp( normalStrength, 0, 16 );
	const rBase = _clamp( roughnessBase, 0.05, 0.95 );
	const rVar = _clamp( roughnessVariance, 0, 0.45 );
	const seamless = Boolean( makeSeamless );
	const isMetal = materialClassId === 2;

	// 1. Decode input RGBA8 into linear RGB + Rec.709 linear luminance
	const linR = new Float32Array( total );
	const linG = new Float32Array( total );
	const linB = new Float32Array( total );
	const lum = new Float32Array( total );

	for ( let i = 0; i < total; i ++ ) {

		const o = i * 4;
		const r = _SRGB_TO_LINEAR_LUT[ src[ o ] ];
		const g = _SRGB_TO_LINEAR_LUT[ src[ o + 1 ] ];
		const b = _SRGB_TO_LINEAR_LUT[ src[ o + 2 ] ];
		linR[ i ] = r;
		linG[ i ] = g;
		linB[ i ] = b;
		lum[ i ] = 0.2126 * r + 0.7152 * g + 0.0722 * b;

	}

	const scratchA = new Float32Array( total );
	const scratchB = new Float32Array( total );
	const scratchC = new Float32Array( total );
	const colSum = new Float64Array( w );

	// 2. Multi-Scale Retinex / Box Delighting in linear luminance space
	const minDim = Math.min( w, h );

	if ( delight > 1e-4 ) {

		const rCoarse = Math.max( 4, Math.floor( minDim / 12 ) );
		const rWide = Math.max( 6, Math.floor( minDim / 6 ) );

		_boxBlur2Pass( lum, scratchA, scratchB, scratchC, colSum, w, h, rCoarse, false );

		const illumWide = new Float32Array( total );
		_boxBlur2Pass( lum, scratchA, scratchB, illumWide, colSum, w, h, rWide, false );

		let logSum = 0;

		for ( let i = 0; i < total; i ++ ) {

			const ill = scratchC[ i ] * 0.75 + illumWide[ i ] * 0.25;
			illumWide[ i ] = ill;
			logSum += Math.log( Math.max( ill, 0.005 ) );

		}

		const refLum = Math.exp( logSum / total );

		for ( let i = 0; i < total; i ++ ) {

			const denom = Math.max( illumWide[ i ], 0.005 );
			const ratio = _clamp( refLum / denom, 0.06, 16.0 );
			const gain = Math.pow( ratio, delight );
			linR[ i ] = _clamp01( linR[ i ] * gain );
			linG[ i ] = _clamp01( linG[ i ] * gain );
			linB[ i ] = _clamp01( linB[ i ] * gain );

		}

	}

	// 3. Optional Seamless Toroidal Synthesis: separable half-shift cross-fade
	if ( seamless ) {

		const hw = Math.floor( w / 2 );
		const hh = Math.floor( h / 2 );
		const invW = 1 / w;
		const invH = 1 / h;

		const wx = new Float32Array( w );

		for ( let x = 0; x < w; x ++ ) {

			const u = ( x + 0.5 ) * invW;
			const d = Math.min( u, 1 - u );
			wx[ x ] = _smoothstep( 0.10, 0.40, d );

		}

		const wy = new Float32Array( h );

		for ( let y = 0; y < h; y ++ ) {

			const v = ( y + 0.5 ) * invH;
			const d = Math.min( v, 1 - v );
			wy[ y ] = _smoothstep( 0.10, 0.40, d );

		}

		for ( let y = 0; y < h; y ++ ) {

			const row = y * w;

			for ( let x = 0; x < w; x ++ ) {

				const sx = ( x + hw ) % w;
				const a = wx[ x ];
				const b = 1 - a;
				const i = row + x;
				const si = row + sx;
				scratchA[ i ] = linR[ i ] * a + linR[ si ] * b;
				scratchB[ i ] = linG[ i ] * a + linG[ si ] * b;
				scratchC[ i ] = linB[ i ] * a + linB[ si ] * b;

			}

		}

		for ( let y = 0; y < h; y ++ ) {

			const sy = ( y + hh ) % h;
			const a = wy[ y ];
			const b = 1 - a;
			const row = y * w;
			const srow = sy * w;

			for ( let x = 0; x < w; x ++ ) {

				const i = row + x;
				const si = srow + x;
				linR[ i ] = scratchA[ i ] * a + scratchA[ si ] * b;
				linG[ i ] = scratchB[ i ] * a + scratchB[ si ] * b;
				linB[ i ] = scratchC[ i ] * a + scratchC[ si ] * b;

			}

		}

	}

	// 4. Write physically calibrated Albedo RGBA8 and extract perceptual luminance `pl`
	const pl = new Float32Array( total );
	let plSum = 0;

	for ( let i = 0; i < total; i ++ ) {

		const o = i * 4;
		const sr = _linearToSrgbU8( linR[ i ] );
		const sg = _linearToSrgbU8( linG[ i ] );
		const sb = _linearToSrgbU8( linB[ i ] );

		const p = ( 0.2126 * sr + 0.7152 * sg + 0.0722 * sb ) / 255;
		pl[ i ] = p;
		plSum += p;

		if ( isMetal ) {

			albedoRGBA[ o ] = sr;
			albedoRGBA[ o + 1 ] = sg;
			albedoRGBA[ o + 2 ] = sb;

		} else {

			albedoRGBA[ o ] = _calibrateDielectricSrgb( sr );
			albedoRGBA[ o + 1 ] = _calibrateDielectricSrgb( sg );
			albedoRGBA[ o + 2 ] = _calibrateDielectricSrgb( sb );

		}

		albedoRGBA[ o + 3 ] = 255;

	}

	const meanPl = plSum / total;

	// 5. Height Relief Extraction: multi-band high-pass + mid-band structure
	const rFine = _clamp( Math.floor( minDim / 32 ), 2, 12 );
	const rMid = _clamp( Math.floor( minDim / 10 ), 4, 32 );

	const lowFine = new Float32Array( total );
	_boxBlur2Pass( pl, scratchA, scratchB, lowFine, colSum, w, h, rFine, seamless );

	const lowMid = new Float32Array( total );
	_boxBlur2Pass( pl, scratchA, scratchB, lowMid, colSum, w, h, rMid, seamless );

	const heights = new Float32Array( total );
	let minH = Infinity;
	let maxH = - Infinity;

	for ( let i = 0; i < total; i ++ ) {

		const hp = pl[ i ] - lowFine[ i ];
		const mid = lowFine[ i ] - lowMid[ i ];
		const baseRelief = pl[ i ] - meanPl;
		const hv = baseRelief * 0.50 + hp * 0.30 + mid * 0.20;
		heights[ i ] = hv;
		if ( hv < minH ) minH = hv;
		if ( hv > maxH ) maxH = hv;

	}

	const rangeH = maxH - minH;

	if ( rangeH < 1e-5 ) {

		for ( let i = 0; i < total; i ++ ) {

			heights[ i ] = 0.5;
			const o = i * 4;
			heightRGBA[ o ] = 128;
			heightRGBA[ o + 1 ] = 128;
			heightRGBA[ o + 2 ] = 128;
			heightRGBA[ o + 3 ] = 255;

		}

	} else {

		const span = Math.max( rangeH, 0.12 );
		const midH = 0.5 * ( minH + maxH );
		const invSpan = 1 / span;

		for ( let i = 0; i < total; i ++ ) {

			const hn = _clamp01( 0.5 + ( heights[ i ] - midH ) * invSpan );
			heights[ i ] = hn;
			const hb = _floatToU8( hn );
			const o = i * 4;
			heightRGBA[ o ] = hb;
			heightRGBA[ o + 1 ] = hb;
			heightRGBA[ o + 2 ] = hb;
			heightRGBA[ o + 3 ] = 255;

		}

	}

	// 6. Multi-Scale Tangent Normal Map: toroidally wrapped 3×3 Scharr + 5×5 meso-slope gradient
	const resScale = _clamp( Math.sqrt( minDim / 256 ), 0.5, 2.0 );
	const nScale = nStrength * 4.0 * resScale;
	const gradMag = new Float32Array( total );

	for ( let y = 0; y < h; y ++ ) {

		const ym1 = y === 0 ? h - 1 : y - 1;
		const yp1 = y + 1 === h ? 0 : y + 1;
		const ym2 = _wrapCoord( y - 2, h );
		const yp2 = _wrapCoord( y + 2, h );

		const rM2 = ym2 * w;
		const rM1 = ym1 * w;
		const rC = y * w;
		const rP1 = yp1 * w;
		const rP2 = yp2 * w;

		for ( let x = 0; x < w; x ++ ) {

			const xm1 = x === 0 ? w - 1 : x - 1;
			const xp1 = x + 1 === w ? 0 : x + 1;
			const xm2 = _wrapCoord( x - 2, w );
			const xp2 = _wrapCoord( x + 2, w );

			const tl = heights[ rM1 + xm1 ];
			const tc = heights[ rM1 + x ];
			const tr = heights[ rM1 + xp1 ];
			const ml = heights[ rC + xm1 ];
			const mr = heights[ rC + xp1 ];
			const bl = heights[ rP1 + xm1 ];
			const bc = heights[ rP1 + x ];
			const br = heights[ rP1 + xp1 ];

			const gx3 = ( 3 * ( tr - tl ) + 10 * ( mr - ml ) + 3 * ( br - bl ) ) / 32;
			const gy3 = ( 3 * ( bl - tl ) + 10 * ( bc - tc ) + 3 * ( br - tr ) ) / 32;

			const tl2 = heights[ rM2 + xm2 ];
			const tc2 = heights[ rM2 + x ];
			const tr2 = heights[ rM2 + xp2 ];
			const ml2 = heights[ rC + xm2 ];
			const mr2 = heights[ rC + xp2 ];
			const bl2 = heights[ rP2 + xm2 ];
			const bc2 = heights[ rP2 + x ];
			const br2 = heights[ rP2 + xp2 ];

			const gx5 = ( 3 * ( tr2 - tl2 ) + 10 * ( mr2 - ml2 ) + 3 * ( br2 - bl2 ) ) / 64;
			const gy5 = ( 3 * ( bl2 - tl2 ) + 10 * ( bc2 - tc2 ) + 3 * ( br2 - tr2 ) ) / 64;

			const gx = gx3 * 0.65 + gx5 * 0.35;
			const gy = gy3 * 0.65 + gy5 * 0.35;

			const idx = rC + x;
			gradMag[ idx ] = Math.sqrt( gx * gx + gy * gy );

			const nxRaw = - gx * nScale;
			const nyRaw = - gy * nScale;
			const invLen = 1 / Math.sqrt( nxRaw * nxRaw + nyRaw * nyRaw + 1 );
			const nx = nxRaw * invLen;
			const ny = nyRaw * invLen;
			const nz = invLen;

			const o = idx * 4;
			normalRGBA[ o ] = _floatToU8( nx * 0.5 + 0.5 );
			normalRGBA[ o + 1 ] = _floatToU8( ny * 0.5 + 0.5 );
			normalRGBA[ o + 2 ] = _floatToU8( nz * 0.5 + 0.5 );
			normalRGBA[ o + 3 ] = 255;

		}

	}

	// 7. 8-Direction Horizon-Based Cavity AO (4 toroidal march steps per compass ray)
	const s3 = _clamp( Math.floor( minDim / 20 ), 4, 10 );
	const s4 = _clamp( Math.floor( minDim / 10 ), 6, 20 );
	const aoSteps = [ 1, 2, s3, s4 ];
	const hAoScale = 7.0 + nStrength * 2.5;
	const aoField = new Float32Array( total );

	for ( let y = 0; y < h; y ++ ) {

		const row = y * w;

		for ( let x = 0; x < w; x ++ ) {

			const idx = row + x;
			const hc = heights[ idx ];
			let occSum = 0;

			for ( let di = 0; di < 8; di ++ ) {

				const dir = _COMPASS_DIRS[ di ];
				const dx = dir[ 0 ];
				const dy = dir[ 1 ];
				const baseDist = dir[ 2 ];
				let maxSin = 0;

				for ( let si = 0; si < 4; si ++ ) {

					const st = aoSteps[ si ];
					const sx = _wrapCoord( x + dx * st, w );
					const sy = _wrapCoord( y + dy * st, h );
					const dh = heights[ sy * w + sx ] - hc;

					if ( dh > 0 ) {

						const d = baseDist * st;
						const dhS = dh * hAoScale;
						const sinH = ( dhS / Math.sqrt( dhS * dhS + d * d ) ) / ( 1 + d * 0.04 );
						if ( sinH > maxSin ) maxSin = sinH;

					}

				}

				occSum += maxSin;

			}

			const aoVal = _clamp( 1 - ( occSum * 0.125 ) * 0.90, 0.15, 1.0 );
			aoField[ idx ] = aoVal;
			const ab = _floatToU8( aoVal );
			const o = idx * 4;
			aoRGBA[ o ] = ab;
			aoRGBA[ o + 1 ] = ab;
			aoRGBA[ o + 2 ] = ab;
			aoRGBA[ o + 3 ] = 255;

		}

	}

	// 8. Frequency-Energy Calibrated Roughness Map strictly clamped inside [0.06..0.92]
	const energyRaw = new Float32Array( total );

	for ( let i = 0; i < total; i ++ ) {

		energyRaw[ i ] = Math.abs( pl[ i ] - lowFine[ i ] ) * 2.5 + gradMag[ i ] * 3.0;

	}

	const [ wEnergy, wCavity ] = _roughnessClassWeights( materialClassId );
	const rawRough = new Float32Array( total );
	let sumR = 0;

	for ( let y = 0; y < h; y ++ ) {

		const ym = y === 0 ? h - 1 : y - 1;
		const yp = y + 1 === h ? 0 : y + 1;
		const rM = ym * w;
		const rC = y * w;
		const rP = yp * w;

		for ( let x = 0; x < w; x ++ ) {

			const xm = x === 0 ? w - 1 : x - 1;
			const xp = x + 1 === w ? 0 : x + 1;

			const localE = (
				energyRaw[ rM + xm ]
				+ energyRaw[ rM + x ]
				+ energyRaw[ rM + xp ]
				+ energyRaw[ rC + xm ]
				+ energyRaw[ rC + x ]
				+ energyRaw[ rC + xp ]
				+ energyRaw[ rP + xm ]
				+ energyRaw[ rP + x ]
				+ energyRaw[ rP + xp ]
			) / 9;

			const idx = rC + x;
			const cavity = 1 - aoField[ idx ];
			const score = wEnergy * localE + wCavity * cavity;
			rawRough[ idx ] = score;
			sumR += score;

		}

	}

	const meanR = sumR / total;
	let varSum = 0;

	for ( let i = 0; i < total; i ++ ) {

		const d = rawRough[ i ] - meanR;
		varSum += d * d;

	}

	const stdR = Math.sqrt( varSum / total );

	if ( stdR < 1e-5 ) {

		const rb = _floatToU8( _clamp( rBase, 0.063, 0.917 ) );

		for ( let i = 0; i < total; i ++ ) {

			const o = i * 4;
			roughnessRGBA[ o ] = rb;
			roughnessRGBA[ o + 1 ] = rb;
			roughnessRGBA[ o + 2 ] = rb;
			roughnessRGBA[ o + 3 ] = 255;

		}

	} else {

		const invDenom = 1 / ( stdR * 2 );

		for ( let i = 0; i < total; i ++ ) {

			const z = _clamp( ( rawRough[ i ] - meanR ) * invDenom, - 1, 1 );
			const rv = _clamp( rBase + z * rVar, 0.063, 0.917 );
			const rb = _floatToU8( rv );
			const o = i * 4;
			roughnessRGBA[ o ] = rb;
			roughnessRGBA[ o + 1 ] = rb;
			roughnessRGBA[ o + 2 ] = rb;
			roughnessRGBA[ o + 3 ] = 255;

		}

	}

	return { albedoRGBA, normalRGBA, roughnessRGBA, aoRGBA, heightRGBA };

}

function _invokeWasmBridge(
	bridge,
	srcRGBA,
	width,
	height,
	materialClassId,
	makeSeamless,
	delightStrength,
	normalStrength,
	roughnessBase,
	roughnessVariance
) {

	if ( ! bridge ) return null;

	const seamlessFlag = makeSeamless ? 1 : 0;
	let raw = null;

	if ( typeof bridge === 'function' ) {

		raw = bridge(
			srcRGBA,
			width,
			height,
			materialClassId,
			seamlessFlag,
			delightStrength,
			normalStrength,
			roughnessBase,
			roughnessVariance
		);

	} else if ( typeof bridge.decomposeImageToPBR === 'function' ) {

		raw = bridge.decomposeImageToPBR(
			srcRGBA,
			width,
			height,
			materialClassId,
			seamlessFlag,
			delightStrength,
			normalStrength,
			roughnessBase,
			roughnessVariance
		);

	} else if (
		typeof bridge.decompose_image_to_pbr === 'function'
		&& bridge.memory
		&& typeof bridge.wasm_alloc === 'function'
		&& typeof bridge.wasm_dealloc === 'function'
	) {

		const bytes = width * height * 4;
		const pSrc = bridge.wasm_alloc( bytes );
		const pAlb = bridge.wasm_alloc( bytes );
		const pNorm = bridge.wasm_alloc( bytes );
		const pRough = bridge.wasm_alloc( bytes );
		const pAo = bridge.wasm_alloc( bytes );
		const pHeight = bridge.wasm_alloc( bytes );

		try {

			new Uint8Array( bridge.memory.buffer, pSrc, bytes ).set(
				srcRGBA.length === bytes ? srcRGBA : srcRGBA.subarray( 0, bytes )
			);

			const ok = bridge.decompose_image_to_pbr(
				pSrc, bytes,
				width >>> 0,
				height >>> 0,
				materialClassId >>> 0,
				seamlessFlag >>> 0,
				delightStrength,
				normalStrength,
				roughnessBase,
				roughnessVariance,
				pAlb, bytes,
				pNorm, bytes,
				pRough, bytes,
				pAo, bytes,
				pHeight, bytes
			);

			if ( ok === 1 ) {

				const mem = bridge.memory.buffer;
				const albedoRGBA = new Uint8Array( bytes );
				const normalRGBA = new Uint8Array( bytes );
				const roughnessRGBA = new Uint8Array( bytes );
				const aoRGBA = new Uint8Array( bytes );
				const heightRGBA = new Uint8Array( bytes );

				albedoRGBA.set( new Uint8Array( mem, pAlb, bytes ) );
				normalRGBA.set( new Uint8Array( mem, pNorm, bytes ) );
				roughnessRGBA.set( new Uint8Array( mem, pRough, bytes ) );
				aoRGBA.set( new Uint8Array( mem, pAo, bytes ) );
				heightRGBA.set( new Uint8Array( mem, pHeight, bytes ) );

				raw = { albedoRGBA, normalRGBA, roughnessRGBA, aoRGBA, heightRGBA };

			}

		} finally {

			if ( pHeight ) bridge.wasm_dealloc( pHeight, bytes );
			if ( pAo ) bridge.wasm_dealloc( pAo, bytes );
			if ( pRough ) bridge.wasm_dealloc( pRough, bytes );
			if ( pNorm ) bridge.wasm_dealloc( pNorm, bytes );
			if ( pAlb ) bridge.wasm_dealloc( pAlb, bytes );
			if ( pSrc ) bridge.wasm_dealloc( pSrc, bytes );

		}

	}

	if ( ! raw ) return null;

	const roughnessRGBA = raw.roughnessRGBA || raw.roughRGBA;
	if ( ! raw.albedoRGBA || ! raw.normalRGBA || ! roughnessRGBA || ! raw.aoRGBA || ! raw.heightRGBA ) {

		return null;

	}

	return {
		albedoRGBA: raw.albedoRGBA,
		normalRGBA: raw.normalRGBA,
		roughnessRGBA,
		aoRGBA: raw.aoRGBA,
		heightRGBA: raw.heightRGBA
	};

}

/**
 * Decomposes any raw RGBA photograph or browser image element into a calibrated 5-map
 * PBR texture bundle (`map`, `normalMap`, `roughnessMap`, `aoMap`, `heightMap`) using
 * Rust/WASM Kernel #37 (`decompose_image_to_pbr`) or its numerically equivalent pure-JS fallback.
 *
 * @param {(Uint8Array|Uint8ClampedArray|ImageData|HTMLImageElement|HTMLCanvasElement|OffscreenCanvas|ImageBitmap)} rgbaOrImage - Source RGBA pixel buffer or image element.
 * @param {(number|Object)} [width] - Image width in pixels (or `options` when passing an image/canvas directly).
 * @param {number} [height] - Image height in pixels.
 * @param {Object} [options={}] - Decomposition options.
 * @param {(string|number)} [options.materialClass='STONE'] - Key in {@link IMAGE_PBR_CLASSES} or numeric ID (`0..5`).
 * @param {boolean} [options.makeSeamless=true] - Enable toroidal cross-fade seamless synthesis.
 * @param {number} [options.delightStrength] - Multi-scale Retinex/box shadow-highlight removal strength (`[0..1]`).
 * @param {number} [options.normalStrength] - Multi-scale Scharr tangent-space normal relief strength.
 * @param {number} [options.roughnessBase] - Target mean roughness (`[0.05..0.95]`).
 * @param {number} [options.roughnessVariance] - Roughness spread (`[0..0.45]`).
 * @param {(number|Array<number>|Object)} [options.repeat=1] - UV tile repeat factor.
 * @param {number} [options.anisotropy=8] - Texture anisotropic filtering level.
 * @param {boolean} [options.useWasm=true] - Allow Rust/WASM acceleration when available.
 * @return {{
 *   width: number,
 *   height: number,
 *   materialClass: string,
 *   materialClassId: number,
 *   makeSeamless: boolean,
 *   delightStrength: number,
 *   normalStrength: number,
 *   roughnessBase: number,
 *   roughnessVariance: number,
 *   backend: ('wasm'|'js'),
 *   elapsedMs: number,
 *   map: DataTexture,
 *   normalMap: DataTexture,
 *   roughnessMap: DataTexture,
 *   aoMap: DataTexture,
 *   heightMap: DataTexture,
 *   buffers: {
 *     albedoRGBA: Uint8Array,
 *     normalRGBA: Uint8Array,
 *     roughnessRGBA: Uint8Array,
 *     aoRGBA: Uint8Array,
 *     heightRGBA: Uint8Array
 *   },
 *   dispose: Function
 * }} Decomposed 5-map PBR texture bundle with idempotent `.dispose()`.
 */
export function decomposeImageToPBR( rgbaOrImage, width, height, options = undefined ) {

	const t0 = _nowMs();
	const { pixels, width: w, height: h, opts } = _extractSourcePixels( rgbaOrImage, width, height, options );
	const cls = _resolveMaterialClass( opts.materialClass );

	const makeSeamless = opts.makeSeamless !== undefined ? Boolean( opts.makeSeamless ) : true;
	const delightStrength = opts.delightStrength !== undefined ? _clamp( Number( opts.delightStrength ), 0, 1 ) : cls.delightStrength;
	const normalStrength = opts.normalStrength !== undefined ? Math.max( 0, Number( opts.normalStrength ) ) : cls.normalStrength;
	const roughnessBase = opts.roughnessBase !== undefined ? _clamp( Number( opts.roughnessBase ), 0.05, 0.95 ) : cls.roughnessBase;
	const roughnessVariance = opts.roughnessVariance !== undefined ? _clamp( Number( opts.roughnessVariance ), 0, 0.45 ) : cls.roughnessVariance;
	const anisotropy = opts.anisotropy !== undefined ? Math.max( 1, Number( opts.anisotropy ) ) : 8;
	const [ repeatX, repeatY ] = _parseRepeat( opts.repeat );
	const allowWasm = opts.useWasm !== false;

	let buffers = null;
	let backend = 'js';

	if ( allowWasm && _imageToPbrWasmBridge ) {

		buffers = _invokeWasmBridge(
			_imageToPbrWasmBridge,
			pixels,
			w,
			h,
			cls.id,
			makeSeamless,
			delightStrength,
			normalStrength,
			roughnessBase,
			roughnessVariance
		);

		if ( buffers ) backend = 'wasm';

	}

	if ( ! buffers ) {

		buffers = _jsDecomposeImageToPBR(
			pixels,
			w,
			h,
			cls.id,
			makeSeamless,
			delightStrength,
			normalStrength,
			roughnessBase,
			roughnessVariance
		);
		backend = 'js';

	}

	const map = _makePBRTexture( buffers.albedoRGBA, w, h, true, anisotropy, repeatX, repeatY );
	const normalMap = _makePBRTexture( buffers.normalRGBA, w, h, false, anisotropy, repeatX, repeatY );
	const roughnessMap = _makePBRTexture( buffers.roughnessRGBA, w, h, false, anisotropy, repeatX, repeatY );
	const aoMap = _makePBRTexture( buffers.aoRGBA, w, h, false, anisotropy, repeatX, repeatY );
	const heightMap = _makePBRTexture( buffers.heightRGBA, w, h, false, anisotropy, repeatX, repeatY );

	let disposed = false;

	return {
		width: w,
		height: h,
		materialClass: cls.name,
		materialClassId: cls.id,
		makeSeamless,
		delightStrength,
		normalStrength,
		roughnessBase,
		roughnessVariance,
		backend,
		elapsedMs: _nowMs() - t0,
		map,
		normalMap,
		roughnessMap,
		aoMap,
		heightMap,
		buffers,
		dispose() {

			if ( disposed ) return;
			disposed = true;
			map.dispose();
			normalMap.dispose();
			roughnessMap.dispose();
			aoMap.dispose();
			heightMap.dispose();

		}
	};

}

/**
 * One-call factory that decomposes an RGB photograph or AI-generated texture into a
 * studio-calibrated Three.js `MeshPhysicalMaterial` with `map` (sRGB), `normalMap`,
 * `roughnessMap`, `aoMap`, optional `displacementMap` / `bumpMap`, `anisotropy: 8`,
 * `RepeatWrapping`, and leak-free idempotent `.dispose()`.
 *
 * @param {(Uint8Array|Uint8ClampedArray|ImageData|HTMLImageElement|HTMLCanvasElement|OffscreenCanvas|ImageBitmap)} rgbaOrImage - Source RGBA pixel buffer or image element.
 * @param {(number|Object)} [width] - Image width in pixels (or `options` when passing an image/canvas directly).
 * @param {number} [height] - Image height in pixels.
 * @param {Object} [options={}] - Decomposition and `MeshPhysicalMaterial` configuration overrides.
 * @param {(string|number)} [options.materialClass='STONE'] - Key in {@link IMAGE_PBR_CLASSES} or numeric ID (`0..5`).
 * @param {boolean} [options.makeSeamless=true] - Enable toroidal cross-fade seamless synthesis.
 * @param {(number|Array<number>|Object)} [options.repeat=1] - UV tile repeat factor.
 * @param {number} [options.anisotropy=8] - Texture anisotropic filtering level.
 * @param {(number|Vector2)} [options.normalScale] - `material.normalScale` override.
 * @param {(number|string|Color)} [options.color=0xffffff] - Optional color multiplier tint.
 * @param {number} [options.roughness=1.0] - Roughness scalar multiplier (defaults to `1.0` so `roughnessMap` drives physical roughness).
 * @param {number} [options.metalness] - Physical metalness override.
 * @param {number} [options.clearcoat] - Physical clearcoat override.
 * @param {number} [options.clearcoatRoughness] - Physical clearcoat roughness override.
 * @param {number} [options.aoMapIntensity] - Cavity AO map intensity override.
 * @param {boolean} [options.useDisplacement=false] - Attach `heightMap` as `displacementMap`.
 * @param {number} [options.displacementScale] - Displacement scale (also enables `displacementMap`).
 * @param {number} [options.displacementBias] - Displacement bias offset.
 * @param {boolean} [options.useBump=false] - Attach `heightMap` as `bumpMap`.
 * @param {number} [options.bumpScale] - Bump map scale (also enables `bumpMap`).
 * @param {Object} [options.maps] - Optional pre-decomposed bundle from {@link decomposeImageToPBR} to share across materials.
 * @return {MeshPhysicalMaterial} Configured physical material with owned-texture `.dispose()`.
 */
export function createMaterialFromImage( rgbaOrImage, width, height, options = undefined ) {

	let w = width;
	let h = height;
	let opts = options;

	if ( typeof width === 'object' && width !== null && options === undefined ) {

		opts = width;
		w = undefined;
		h = undefined;

	}

	opts = opts || {};
	const cls = _resolveMaterialClass( opts.materialClass );
	const ownsMaps = ! opts.maps;
	const maps = opts.maps || decomposeImageToPBR( rgbaOrImage, w, h, opts );

	let normalScale;

	if ( opts.normalScale instanceof Vector2 ) {

		normalScale = opts.normalScale.clone();

	} else if ( typeof opts.normalScale === 'number' ) {

		normalScale = new Vector2( opts.normalScale, opts.normalScale );

	} else {

		normalScale = new Vector2( cls.normalScale, cls.normalScale );

	}

	const matParams = {
		name: opts.name || `ImagePBR_${ cls.name }`,
		color: opts.color !== undefined ? opts.color : 0xffffff,
		map: maps.map,
		normalMap: maps.normalMap,
		normalScale,
		roughness: opts.roughness !== undefined ? opts.roughness : 1.0,
		roughnessMap: maps.roughnessMap,
		aoMap: maps.aoMap,
		aoMapIntensity: opts.aoMapIntensity !== undefined ? opts.aoMapIntensity : cls.aoMapIntensity,
		metalness: opts.metalness !== undefined ? opts.metalness : cls.metalness,
		clearcoat: opts.clearcoat !== undefined ? opts.clearcoat : cls.clearcoat,
		clearcoatRoughness: opts.clearcoatRoughness !== undefined ? opts.clearcoatRoughness : cls.clearcoatRoughness,
		ior: opts.ior !== undefined ? opts.ior : cls.ior
	};

	const sheen = opts.sheen !== undefined ? opts.sheen : cls.sheen;
	if ( sheen !== undefined && sheen > 0 ) {

		matParams.sheen = sheen;
		matParams.sheenRoughness = opts.sheenRoughness !== undefined ? opts.sheenRoughness : ( cls.sheenRoughness !== undefined ? cls.sheenRoughness : 0.65 );

	}

	if ( opts.useDisplacement || opts.displacementScale !== undefined ) {

		matParams.displacementMap = maps.heightMap;
		matParams.displacementScale = opts.displacementScale !== undefined ? Number( opts.displacementScale ) : 0.04;
		matParams.displacementBias = opts.displacementBias !== undefined ? Number( opts.displacementBias ) : - 0.02;

	}

	if ( opts.useBump || opts.bumpScale !== undefined ) {

		matParams.bumpMap = maps.heightMap;
		matParams.bumpScale = opts.bumpScale !== undefined ? Number( opts.bumpScale ) : 0.02;

	}

	if ( opts.side !== undefined ) {

		matParams.side = opts.side;

	}

	const material = new MeshPhysicalMaterial( matParams );
	material.userData.imageToPBR = {
		materialClass: maps.materialClass,
		materialClassId: maps.materialClassId,
		width: maps.width,
		height: maps.height,
		makeSeamless: maps.makeSeamless,
		backend: maps.backend
	}; // metadata only: Material.copy() JSON-clones userData, so pixel buffers must not live here

	const baseDispose = material.dispose.bind( material );
	let disposed = false;

	material.dispose = function () {

		if ( disposed ) return;
		disposed = true;
		if ( ownsMaps ) maps.dispose();
		baseDispose();

	};

	return material;

}
