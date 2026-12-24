/**
 * Rust/WASM SIMD128 Micro-Detail PBR Texture Synthesizer & Studio Material Factory.
 *
 * Eliminates the flat "smooth plastic primitive" look by generating 100% seamlessly tileable
 * 4-map PBR suites (`Albedo`, `Tangent-Space Sobel Normal`, `Micro-Roughness`, `Cavity AO`)
 * calibrated strictly to Blender Cycles physical albedo discipline (`[0.04..0.82]`) and
 * realistic organic roughness breakup across 6 architectural & industrial presets:
 * - `TRAVERTINE_ASHLAR` (`id: 0`, `ptProcedural: 1`)
 * - `BOARD_FORMED_CONCRETE` (`id: 1`, `ptProcedural: 2`)
 * - `BRUSHED_TITANIUM` (`id: 2`, `ptProcedural: 3`)
 * - `CARBON_FIBER_TWILL` (`id: 3`, `ptProcedural: 6`)
 * - `DARK_WALNUT_WOOD` (`id: 4`, `ptProcedural: 4`)
 * - `HAMMERED_ANTIQUE_BRONZE` (`id: 5`, `ptProcedural: 5`)
 *
 * Pure-JS fallback is algorithmically identical to `rust/rusty3js-wasm/smp/materials.smp`
 * (Kernel #36 `synthesize_micro_pbr`), using the same periodic quintic noise, periodic Voronoi,
 * wrapped 3×3 Sobel normal pass, and multi-radius Laplacian cavity AO pass.
 *
 * 100% WebGL, WebGPU, and `WebGPUPathTracer` compatible.
 *
 * @module MicroDetailPBR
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

const _TAU = Math.PI * 2;
const _INV_U32_MAX_P1 = 1 / 4294967296;

/**
 * Deeply frozen catalog of 6 studio micro-detail PBR material presets.
 * `id` maps to Rust kernel #36 (`0..5`); `ptProcedural` maps to `WebGPUPathTracer` (`1..6`).
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const MICRO_PBR_PRESETS = Object.freeze( {
	TRAVERTINE_ASHLAR: Object.freeze( {
		id: 0,
		name: 'TRAVERTINE_ASHLAR',
		ptProcedural: 1,
		detailScale: 1.0,
		normalStrength: 2.8,
		normalScale: 1.0,
		metalness: 0.0,
		roughness: 1.0,
		clearcoat: 0.05,
		clearcoatRoughness: 0.45,
		specularAnisotropy: 0.0,
		aoMapIntensity: 0.85,
		ior: 1.54,
		cavityGain: 2.2,
		ptAlbedo: Object.freeze( [ 0.47, 0.41, 0.33 ] ),
		ptRoughness: 0.54,
		baseColorHex: '#c9bba4'
	} ),
	BOARD_FORMED_CONCRETE: Object.freeze( {
		id: 1,
		name: 'BOARD_FORMED_CONCRETE',
		ptProcedural: 2,
		detailScale: 1.0,
		normalStrength: 2.6,
		normalScale: 1.0,
		metalness: 0.0,
		roughness: 1.0,
		clearcoat: 0.0,
		clearcoatRoughness: 0.5,
		specularAnisotropy: 0.0,
		aoMapIntensity: 0.9,
		ior: 1.50,
		cavityGain: 2.3,
		ptAlbedo: Object.freeze( [ 0.26, 0.255, 0.248 ] ),
		ptRoughness: 0.68,
		baseColorHex: '#8d8c89'
	} ),
	BRUSHED_TITANIUM: Object.freeze( {
		id: 2,
		name: 'BRUSHED_TITANIUM',
		ptProcedural: 3,
		detailScale: 1.0,
		normalStrength: 1.4,
		normalScale: 0.85,
		metalness: 0.94,
		roughness: 1.0,
		clearcoat: 0.08,
		clearcoatRoughness: 0.28,
		specularAnisotropy: 0.55,
		aoMapIntensity: 0.65,
		ior: 1.50,
		cavityGain: 1.1,
		ptAlbedo: Object.freeze( [ 0.545, 0.515, 0.475 ] ),
		ptRoughness: 0.26,
		baseColorHex: '#c5bfb7'
	} ),
	CARBON_FIBER_TWILL: Object.freeze( {
		id: 3,
		name: 'CARBON_FIBER_TWILL',
		ptProcedural: 6,
		detailScale: 1.0,
		normalStrength: 3.0,
		normalScale: 1.1,
		metalness: 0.25,
		roughness: 1.0,
		clearcoat: 0.88,
		clearcoatRoughness: 0.08,
		specularAnisotropy: 0.35,
		aoMapIntensity: 0.85,
		ior: 1.54,
		cavityGain: 2.1,
		ptAlbedo: Object.freeze( [ 0.11, 0.115, 0.122 ] ),
		ptRoughness: 0.30,
		baseColorHex: '#595c62'
	} ),
	DARK_WALNUT_WOOD: Object.freeze( {
		id: 4,
		name: 'DARK_WALNUT_WOOD',
		ptProcedural: 4,
		detailScale: 1.0,
		normalStrength: 2.4,
		normalScale: 0.95,
		metalness: 0.0,
		roughness: 1.0,
		clearcoat: 0.28,
		clearcoatRoughness: 0.24,
		specularAnisotropy: 0.0,
		aoMapIntensity: 0.8,
		ior: 1.52,
		cavityGain: 1.9,
		ptAlbedo: Object.freeze( [ 0.145, 0.085, 0.052 ] ),
		ptRoughness: 0.38,
		baseColorHex: '#6c4d38'
	} ),
	HAMMERED_ANTIQUE_BRONZE: Object.freeze( {
		id: 5,
		name: 'HAMMERED_ANTIQUE_BRONZE',
		ptProcedural: 5,
		detailScale: 1.0,
		normalStrength: 3.2,
		normalScale: 1.05,
		metalness: 0.88,
		roughness: 1.0,
		clearcoat: 0.06,
		clearcoatRoughness: 0.35,
		specularAnisotropy: 0.0,
		aoMapIntensity: 0.85,
		ior: 1.50,
		cavityGain: 2.2,
		ptAlbedo: Object.freeze( [ 0.44, 0.31, 0.165 ] ),
		ptRoughness: 0.32,
		baseColorHex: '#a88357'
	} )
} );

const _PRESETS_BY_ID = Object.freeze( [
	MICRO_PBR_PRESETS.TRAVERTINE_ASHLAR,
	MICRO_PBR_PRESETS.BOARD_FORMED_CONCRETE,
	MICRO_PBR_PRESETS.BRUSHED_TITANIUM,
	MICRO_PBR_PRESETS.CARBON_FIBER_TWILL,
	MICRO_PBR_PRESETS.DARK_WALNUT_WOOD,
	MICRO_PBR_PRESETS.HAMMERED_ANTIQUE_BRONZE
] );

/**
 * Active Rust/WASM bridge for Kernel #36 (`synthesize_micro_pbr`).
 * Automatically binds `RustyWasm.wasmSynthesizeMicroPBR` when exported by `RustyWasmCore.js`.
 *
 * @private
 * @type {?(Function|Object)}
 */
let _microPbrWasmBridge = typeof RustyWasm.wasmSynthesizeMicroPBR === 'function'
	? RustyWasm.wasmSynthesizeMicroPBR
	: null;

/**
 * Registers or clears the Rust/WebAssembly acceleration bridge for Micro-Detail PBR synthesis.
 * Pass `null` to force the algorithmically identical pure-JS fallback.
 *
 * @param {?(Function|Object)} bridge - Bridge function, wrapper object, raw WASM exports, or `null`.
 */
export function setMicroPBRWasmBridge( bridge ) {

	_microPbrWasmBridge = bridge || null;

}

/**
 * Returns the active Rust/WebAssembly Micro-Detail PBR bridge, or `null` when using pure JS.
 *
 * @return {?(Function|Object)} Active WASM bridge or `null`.
 */
export function getMicroPBRWasmBridge() {

	return _microPbrWasmBridge;

}

function _nowMs() {

	return typeof performance !== 'undefined' && typeof performance.now === 'function'
		? performance.now()
		: Date.now();

}

function _resolvePreset( presetName ) {

	if ( typeof presetName === 'number' && Number.isInteger( presetName ) ) {

		const byId = _PRESETS_BY_ID[ presetName ];
		if ( byId ) return byId;

	}

	const key = String( presetName !== undefined ? presetName : 'TRAVERTINE_ASHLAR' ).trim().toUpperCase();
	const preset = MICRO_PBR_PRESETS[ key ];

	if ( ! preset ) {

		throw new Error( `MicroDetailPBR: Unknown preset "${ presetName }". Available: ${ Object.keys( MICRO_PBR_PRESETS ).join( ', ' ) }.` );

	}

	return preset;

}

function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

function _clamp01( v ) {

	return v < 0 ? 0 : ( v > 1 ? 1 : v );

}

function _lerp( a, b, t ) {

	return a + ( b - a ) * t;

}

function _smoothstep( edge0, edge1, x ) {

	const denom = edge1 - edge0;
	if ( Math.abs( denom ) < 1e-8 ) return x >= edge1 ? 1 : 0;
	const t = _clamp01( ( x - edge0 ) / denom );
	return t * t * ( 3 - 2 * t );

}

function _floatToU8( v ) {

	const c = _clamp01( v );
	return Math.floor( c * 255 + 0.5 );

}

const _SRGB_LUT = ( () => {

	const lut = new Uint8Array( 4096 );

	for ( let i = 0; i < 4096; i ++ ) {

		const x = i / 4095;
		const srgb = x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow( x, 1 / 2.4 ) - 0.055;
		lut[ i ] = Math.floor( _clamp01( srgb ) * 255 + 0.5 );

	}

	return lut;

} )();

function _linearToSrgbU8( c ) {

	return _SRGB_LUT[ Math.floor( _clamp01( c ) * 4095 + 0.5 ) ];

}

function _wrapPeriod( i, period ) {

	if ( ( period & ( period - 1 ) ) === 0 ) return ( i & ( period - 1 ) );
	if ( i >= 0 && i < period ) return i;
	const r = i % period;
	return r < 0 ? r + period : r;

}

function _hashU32( x ) {

	let h = x >>> 0;
	h = ( h ^ ( h >>> 16 ) ) >>> 0;
	h = Math.imul( h, 0x7feb352d ) >>> 0;
	h = ( h ^ ( h >>> 15 ) ) >>> 0;
	h = Math.imul( h, 0x846ca68b ) >>> 0;
	h = ( h ^ ( h >>> 16 ) ) >>> 0;
	return h;

}

function _hashGrid( px, py, seed ) {

	const k = ( Math.imul( px >>> 0, 374761393 ) ^ Math.imul( py >>> 0, 668265263 ) ^ Math.imul( seed >>> 0, 1442695041 ) ) >>> 0;
	return _hashU32( k ) * _INV_U32_MAX_P1;

}

function _periodicHash2( ix, iy, px, py, seed ) {

	return _hashGrid( _wrapPeriod( ix, px ), _wrapPeriod( iy, py ), seed );

}

function _periodicNoise2( u, v, px, py, seed ) {

	const x = u * px;
	const y = v * py;
	const ix = Math.floor( x );
	const iy = Math.floor( y );
	const fx = x - ix;
	const fy = y - iy;
	const sx = fx * fx * fx * ( fx * ( fx * 6 - 15 ) + 10 );
	const sy = fy * fy * fy * ( fy * ( fy * 6 - 15 ) + 10 );

	const x0 = _wrapPeriod( ix, px );
	const x1 = x0 + 1 >= px ? 0 : x0 + 1;
	const y0 = _wrapPeriod( iy, py );
	const y1 = y0 + 1 >= py ? 0 : y0 + 1;

	const n00 = _hashGrid( x0, y0, seed );
	const n10 = _hashGrid( x1, y0, seed );
	const n01 = _hashGrid( x0, y1, seed );
	const n11 = _hashGrid( x1, y1, seed );
	const nx0 = n00 + ( n10 - n00 ) * sx;
	const nx1 = n01 + ( n11 - n01 ) * sx;
	return nx0 + ( nx1 - nx0 ) * sy;

}

function _periodicFbm( u, v, basePx, basePy, octaves, persistence, seed ) {

	let sum = 0;
	let norm = 0;
	let amp = 1;
	let px = Math.max( 1, basePx );
	let py = Math.max( 1, basePy );

	for ( let o = 0; o < octaves; o ++ ) {

		const s = ( seed + Math.imul( o, 1013904223 ) ) >>> 0;
		sum += _periodicNoise2( u, v, px, py, s ) * amp;
		norm += amp;
		amp *= persistence;
		px *= 2;
		py *= 2;

	}

	return norm > 0 ? sum / norm : 0.5;

}

// Module-scoped scratch output to eliminate per-texel object allocations in hot loops
const _voronoiOut = { f1: 0, edgeDist: 0, cellId: 0 };
const _sampleOut = { height: 0, r: 0, g: 0, b: 0, roughness: 0, baseAo: 1 };

function _periodicVoronoi( u, v, cx, cy, jitter, seed ) {

	const x = u * cx;
	const y = v * cy;
	const ix = Math.floor( x );
	const iy = Math.floor( y );
	const fx = x - ix;
	const fy = y - iy;

	let f1 = 10;
	let f2 = 10;
	let bestId = 0;
	const seedX = ( seed + 17 ) >>> 0;
	const seedY = ( seed + 89 ) >>> 0;
	const seedId = ( seed + 233 ) >>> 0;

	for ( let oy = - 1; oy <= 1; oy ++ ) {

		const gy = _wrapPeriod( iy + oy, cy );

		for ( let ox = - 1; ox <= 1; ox ++ ) {

			const gx = _wrapPeriod( ix + ox, cx );
			const jx = 0.5 + ( _hashGrid( gx, gy, seedX ) - 0.5 ) * jitter;
			const jy = 0.5 + ( _hashGrid( gx, gy, seedY ) - 0.5 ) * jitter;
			const dx = ox + jx - fx;
			const dy = oy + jy - fy;
			const d = Math.sqrt( dx * dx + dy * dy );

			if ( d < f1 ) {

				f2 = f1;
				f1 = d;
				bestId = _hashGrid( gx, gy, seedId );

			} else if ( d < f2 ) {

				f2 = d;

			}

		}

	}

	_voronoiOut.f1 = f1;
	_voronoiOut.edgeDist = Math.max( 0, f2 - f1 );
	_voronoiOut.cellId = bestId;
	return _voronoiOut;

}

function _evalTravertineAshlar( u, v, s, seed, out ) {

	const rows = 4 * s;
	const cols = 2 * s;

	const edgeWarpX = ( _periodicFbm( u, v, 8 * s, 8 * s, 3, 0.5, ( seed + 11 ) >>> 0 ) - 0.5 ) * 0.016;
	const edgeWarpY = ( _periodicFbm( u, v, 8 * s, 8 * s, 3, 0.5, ( seed + 29 ) >>> 0 ) - 0.5 ) * 0.022;

	const ry = ( v + edgeWarpY * 0.35 ) * rows;
	const rowI = Math.floor( ry );
	const rowF = ry - rowI;

	const rowOffset = ( rowI & 1 ) !== 0 ? 0.5 : 0;
	const rx = ( u + edgeWarpX * 0.35 ) * cols + rowOffset;
	const colI = Math.floor( rx );
	const colF = rx - colI;

	const dxEdge = Math.min( colF, 1 - colF );
	const dyEdge = Math.min( rowF, 1 - rowF );
	const edgeDist = Math.min( dxEdge * 2, dyEdge );

	const chipNoise = _periodicFbm( u, v, 16 * s, 16 * s, 3, 0.55, ( seed + 47 ) >>> 0 );
	const mortarHalf = 0.0085 + ( chipNoise - 0.5 ) * 0.003;
	const bevelWidth = 0.019;

	const stoneMask = _smoothstep( mortarHalf, mortarHalf + bevelWidth, edgeDist );
	const edgeWear = _smoothstep( mortarHalf + 0.002, mortarHalf + bevelWidth * 0.65, edgeDist )
		* ( 1 - _smoothstep( mortarHalf + bevelWidth * 0.65, mortarHalf + bevelWidth * 1.65, edgeDist ) );

	const blockVar = _periodicHash2( colI, rowI, cols, rows, ( seed + 73 ) >>> 0 );
	const blockWarm = _periodicHash2( colI, rowI, cols, rows, ( seed + 131 ) >>> 0 );

	const warpU = ( _periodicFbm( u, v, 4 * s, 4 * s, 3, 0.5, ( seed + 173 ) >>> 0 ) - 0.5 ) * 0.032;
	const strataWarp = ( _periodicFbm( u + warpU, v, 3 * s, 6 * s, 3, 0.5, ( seed + 199 ) >>> 0 ) - 0.5 ) * 0.042;
	const uWarped = u + warpU;
	const vStrata = v + strataWarp;
	const veins = _periodicFbm( uWarped, vStrata, 2 * s, 18 * s, 4, 0.52, ( seed + 257 ) >>> 0 );
	const macroCloud = _periodicFbm( u, v, 2 * s, 2 * s, 3, 0.5, ( seed + 281 ) >>> 0 );
	const poreA = _periodicFbm( uWarped, vStrata, 10 * s, 44 * s, 3, 0.54, ( seed + 313 ) >>> 0 );
	const poreB = _periodicFbm( uWarped + 0.004, vStrata + 0.001, 10 * s, 44 * s, 3, 0.54, ( seed + 313 ) >>> 0 );
	const poreField = Math.min( poreA, poreB * 0.55 + poreA * 0.45 );
	const microGrain = _periodicNoise2( u, v, 64 * s, 64 * s, ( seed + 401 ) >>> 0 );
	const fineSpeck = _periodicNoise2( u, v, 112 * s, 112 * s, ( seed + 463 ) >>> 0 );

	const poreCut = _smoothstep( 0.27, 0.18, poreField ) * stoneMask;
	const blockHeightStep = ( blockVar - 0.5 ) * 0.035;

	const mortarH = 0.44 + microGrain * 0.05 + chipNoise * 0.04;
	const stoneH = 0.74 + blockHeightStep + ( veins - 0.5 ) * 0.065 + ( microGrain - 0.5 ) * 0.028 - poreCut * 0.16;
	out.height = _clamp01( _lerp( mortarH, stoneH, stoneMask ) );

	const baseR = 0.43 + blockVar * 0.065 + ( blockWarm - 0.5 ) * 0.030 + ( veins - 0.5 ) * 0.075 + ( macroCloud - 0.5 ) * 0.035 + ( fineSpeck - 0.5 ) * 0.018;
	const baseG = 0.385 + blockVar * 0.058 + ( blockWarm - 0.5 ) * 0.018 + ( veins - 0.5 ) * 0.068 + ( macroCloud - 0.5 ) * 0.030 + ( fineSpeck - 0.5 ) * 0.016;
	const baseB = 0.32 + blockVar * 0.048 - ( blockWarm - 0.5 ) * 0.012 + ( veins - 0.5 ) * 0.055 + ( macroCloud - 0.5 ) * 0.025 + ( fineSpeck - 0.5 ) * 0.014;

	const wearBoost = edgeWear * ( 0.028 + chipNoise * 0.022 );
	const stoneR = _lerp( baseR + wearBoost, 0.28, poreCut * 0.42 );
	const stoneG = _lerp( baseG + wearBoost * 0.94, 0.245, poreCut * 0.42 );
	const stoneB = _lerp( baseB + wearBoost * 0.88, 0.205, poreCut * 0.42 );

	const mortarR = 0.245 + microGrain * 0.028;
	const mortarG = 0.228 + microGrain * 0.025;
	const mortarB = 0.204 + microGrain * 0.022;

	out.r = _clamp( _lerp( mortarR, stoneR, stoneMask ), 0.06, 0.64 );
	out.g = _clamp( _lerp( mortarG, stoneG, stoneMask ), 0.06, 0.64 );
	out.b = _clamp( _lerp( mortarB, stoneB, stoneMask ), 0.06, 0.64 );

	const smudge = _periodicFbm( u, v, 5 * s, 5 * s, 3, 0.5, ( seed + 521 ) >>> 0 );
	const stoneRough = 0.44 + ( 1 - veins ) * 0.11 + ( smudge - 0.5 ) * 0.12 + ( microGrain - 0.5 ) * 0.06 + edgeWear * 0.06;
	const stoneRoughPored = _lerp( stoneRough, 0.78, poreCut * 0.65 );
	out.roughness = _clamp( _lerp( 0.84 + ( microGrain - 0.5 ) * 0.05, stoneRoughPored, stoneMask ), 0.28, 0.90 );
	out.baseAo = _clamp( _lerp( 0.68, 0.98, stoneMask ) - poreCut * 0.18, 0.45, 1.0 );

}

function _evalBoardFormedConcrete( u, v, s, seed, out ) {

	const planks = 6 * s;
	const pyCoord = v * planks;
	const plankI = Math.floor( pyCoord );
	const plankF = pyCoord - plankI;

	const plankVar = _periodicHash2( 0, plankI, 1, planks, ( seed + 19 ) >>> 0 );
	const plankShift = _periodicHash2( 1, plankI, 2, planks, ( seed + 53 ) >>> 0 );

	const seamEdge = Math.min( plankF, 1 - plankF );
	const seamMask = _smoothstep( 0.005, 0.022, seamEdge );
	const finRidge = _smoothstep( 0.006, 0.024, seamEdge ) * ( 1 - _smoothstep( 0.024, 0.055, seamEdge ) );

	const cols = 2 * s;
	const buttOffset = ( plankI & 1 ) !== 0 ? 0.5 : 0;
	const uxCoord = u * cols + buttOffset;
	const colI = Math.floor( uxCoord );
	const colF = uxCoord - colI;
	const vSeamMask = _smoothstep( 0.004, 0.015, Math.min( colF, 1 - colF ) );
	const panelVar = _periodicHash2( colI, plankI, cols, planks, ( seed + 97 ) >>> 0 );

	const warpU = ( _periodicFbm( u, v, 3 * s, 3 * s, 3, 0.5, ( seed + 127 ) >>> 0 ) - 0.5 ) * 0.025;
	const grainWarp = ( _periodicFbm( u + warpU, v, 3 * s, 6 * s, 3, 0.5, ( seed + 149 ) >>> 0 ) - 0.5 ) * 0.032;
	const woodImprint = _periodicFbm(
		u + warpU + plankShift * 0.5,
		v + grainWarp,
		2 * s,
		36 * s,
		4,
		0.54,
		( seed + 211 ) >>> 0
	);

	const tieCols = 2 * s;
	const tieRows = 2 * s;
	const tu = u * tieCols;
	const tv = v * tieRows;
	const tx = ( tu - Math.floor( tu ) ) - 0.5;
	const ty = ( tv - Math.floor( tv ) ) - 0.5;
	const tieDist = Math.sqrt( tx * tx + ty * ty );
	const tieRInner = 0.013;
	const tieROuter = 0.023;
	const tieCone = _smoothstep( tieROuter, tieRInner, tieDist );
	const tieLip = _smoothstep( tieROuter + 0.010, tieROuter, tieDist ) * ( 1 - tieCone );

	const macroCloud = _periodicFbm( u + warpU, v, 3 * s, 3 * s, 4, 0.52, ( seed + 283 ) >>> 0 );
	const mesoPaste = _periodicFbm( u, v, 14 * s, 14 * s, 3, 0.52, ( seed + 311 ) >>> 0 );
	const fineGrit = _periodicNoise2( u, v, 72 * s, 72 * s, ( seed + 347 ) >>> 0 );
	const bugholeA = _periodicNoise2( u, v, 78 * s, 78 * s, ( seed + 419 ) >>> 0 );
	const bugholeB = _periodicNoise2( u + 0.002, v + 0.003, 78 * s, 78 * s, ( seed + 419 ) >>> 0 );
	const bughole = _smoothstep( 0.085, 0.035, Math.min( bugholeA, bugholeB ) );

	const plankStep = ( plankVar - 0.5 ) * 0.042 + ( panelVar - 0.5 ) * 0.018;
	const seamTotal = seamMask * ( 0.55 + 0.45 * vSeamMask );
	const baseH = 0.68
		+ plankStep
		+ ( woodImprint - 0.5 ) * 0.075
		+ finRidge * 0.026
		+ ( macroCloud - 0.5 ) * 0.045
		+ ( mesoPaste - 0.5 ) * 0.035
		+ ( fineGrit - 0.5 ) * 0.025
		- bughole * 0.11;
	const hWithSeams = _lerp( 0.52, baseH, seamTotal );
	out.height = _clamp01( hWithSeams + tieLip * 0.018 - tieCone * 0.18 );

	const tonal = 0.275
		+ ( plankVar - 0.5 ) * 0.032
		+ ( panelVar - 0.5 ) * 0.018
		+ ( macroCloud - 0.5 ) * 0.068
		+ ( mesoPaste - 0.5 ) * 0.032
		+ ( woodImprint - 0.5 ) * 0.026
		+ ( fineGrit - 0.5 ) * 0.018;
	const toneSeamed = _lerp( 0.205, tonal, seamTotal );
	const tonePitted = _lerp( toneSeamed, 0.175, bughole * 0.45 );
	const toneFinal = _lerp( tonePitted, 0.185, tieCone * 0.62 );

	out.r = _clamp( toneFinal * 1.012, 0.06, 0.55 );
	out.g = _clamp( toneFinal * 1.000, 0.06, 0.55 );
	out.b = _clamp( toneFinal * 0.980, 0.06, 0.55 );

	const faceRough = 0.62
		+ ( 1 - macroCloud ) * 0.14
		+ ( mesoPaste - 0.5 ) * 0.09
		+ ( 1 - woodImprint ) * 0.06
		+ ( fineGrit - 0.5 ) * 0.05;
	const roughSeamed = _lerp( 0.82, faceRough, seamTotal );
	const roughPitted = _lerp( roughSeamed, 0.85, bughole * 0.55 );
	out.roughness = _clamp( _lerp( roughPitted, 0.84, tieCone * 0.65 ), 0.42, 0.90 );
	out.baseAo = _clamp( _lerp( 0.76, 0.98, seamTotal ) - bughole * 0.12 - tieCone * 0.24, 0.48, 1.0 );

}

function _evalBrushedTitanium( u, v, s, seed, out ) {

	const brushCoarse = _periodicFbm( u, v, 2 * s, 44 * s, 3, 0.55, ( seed + 13 ) >>> 0 );
	const brushFine = _periodicFbm( u, v, 4 * s, 112 * s, 3, 0.55, ( seed + 67 ) >>> 0 );
	const brushUltra = _periodicNoise2( u, v, 8 * s, 192 * s, ( seed + 137 ) >>> 0 );
	const sheetWave = _periodicFbm( u, v, 2 * s, 2 * s, 3, 0.5, ( seed + 191 ) >>> 0 );

	const diag1U = u * 2 + v;
	const diag1V = u - v * 2;
	const scratch1Raw = _periodicNoise2( diag1U, diag1V, 4 * s, 48 * s, ( seed + 271 ) >>> 0 );
	const scratch1Mask = _periodicNoise2( u, v, 5 * s, 5 * s, ( seed + 281 ) >>> 0 );
	const scratch1 = _smoothstep( 0.86, 0.96, scratch1Raw ) * _smoothstep( 0.52, 0.78, scratch1Mask );

	const diag2U = u - v * 3;
	const diag2V = u * 3 + v;
	const scratch2Raw = _periodicNoise2( diag2U, diag2V, 6 * s, 56 * s, ( seed + 353 ) >>> 0 );
	const scratch2Mask = _periodicNoise2( u, v, 6 * s, 6 * s, ( seed + 367 ) >>> 0 );
	const scratch2 = _smoothstep( 0.88, 0.97, scratch2Raw ) * _smoothstep( 0.55, 0.80, scratch2Mask );

	const scratches = _clamp01( scratch1 + scratch2 * 0.75 );
	const brush = brushCoarse * 0.42 + brushFine * 0.38 + brushUltra * 0.20;

	out.height = _clamp01( 0.52 + ( brush - 0.5 ) * 0.32 + ( sheetWave - 0.5 ) * 0.10 - scratches * 0.24 );

	const metalMod = 0.90 + brush * 0.18 + ( sheetWave - 0.5 ) * 0.06 + scratches * 0.08;
	out.r = _clamp( 0.545 * metalMod, 0.32, 0.64 );
	out.g = _clamp( 0.515 * metalMod, 0.30, 0.62 );
	out.b = _clamp( 0.475 * metalMod, 0.28, 0.59 );

	out.roughness = _clamp( 0.19 + ( 1 - brush ) * 0.14 + ( sheetWave - 0.5 ) * 0.04 + scratches * 0.07, 0.14, 0.42 );
	out.baseAo = _clamp( 0.86 + brush * 0.14 - scratches * 0.16, 0.65, 1.0 );

}

function _evalCarbonFiberTwill( u, v, s, seed, out ) {

	const cells = 16 * s;
	const gx = u * cells;
	const gy = v * cells;
	const ix = Math.floor( gx );
	const iy = Math.floor( gy );
	const fx = gx - ix;
	const fy = gy - iy;

	const phase = ( ( ( ix + iy ) % 4 ) + 4 ) % 4;
	const isWarp = phase < 2;

	let across;
	let along;
	let subPhase;

	if ( isWarp ) {

		across = fx;
		along = phase === 0 ? fy * 0.5 : 0.5 + fy * 0.5;
		subPhase = 0;

	} else {

		across = fy;
		along = phase === 2 ? fx * 0.5 : 0.5 + fx * 0.5;
		subPhase = 1;

	}

	const acrossCentered = Math.abs( across - 0.5 ) * 2;
	const towBase = Math.max( 0, 1 - acrossCentered * acrossCentered );
	const towCross = Math.sqrt( towBase ) * ( 0.76 + 0.24 * towBase );
	const gapMask = _smoothstep( 0.96, 0.78, acrossCentered );

	const arch = Math.sqrt( Math.max( 0, Math.sin( along * Math.PI ) ) );
	const towDome = towCross * ( 0.34 + 0.66 * arch ) * gapMask;

	const filament = 0.5 + 0.5 * Math.sin( across * 6 * _TAU );
	const microVar = _periodicNoise2( u, v, 32 * s, 32 * s, ( seed + 61 ) >>> 0 );
	const cellJitter = _periodicHash2( ix, iy, cells, cells, ( seed + 113 ) >>> 0 );

	out.height = _clamp01( 0.14 + towDome * 0.78 + filament * 0.055 * gapMask + ( microVar - 0.5 ) * 0.02 );

	const warpAlbedo = 0.125 + towDome * 0.065 + filament * 0.018 + ( cellJitter - 0.5 ) * 0.012;
	const weftAlbedo = 0.062 + towDome * 0.036 + filament * 0.012 + ( cellJitter - 0.5 ) * 0.008;
	const towVal = _lerp( warpAlbedo, weftAlbedo, subPhase );
	const resinVal = 0.042 + microVar * 0.008;

	const lum = _lerp( resinVal, towVal, gapMask );
	out.r = _clamp( lum * 0.96, 0.04, 0.35 );
	out.g = _clamp( lum * 0.99, 0.04, 0.36 );
	out.b = _clamp( lum * 1.05, 0.04, 0.38 );

	const towRough = _lerp( 0.24, 0.38, subPhase ) + ( 1 - towCross ) * 0.10 + ( 1 - filament ) * 0.05;
	out.roughness = _clamp( _lerp( 0.16, towRough, gapMask ), 0.14, 0.54 );
	out.baseAo = _clamp( 0.38 + towDome * 0.62, 0.30, 1.0 );

}

function _evalDarkWalnutWood( u, v, s, seed, out ) {

	const warpX = ( _periodicFbm( u, v, 2 * s, 2 * s, 4, 0.50, ( seed + 23 ) >>> 0 ) - 0.5 ) * 0.16;
	const warpY = ( _periodicFbm( u, v, 2 * s, 2 * s, 3, 0.48, ( seed + 79 ) >>> 0 ) - 0.5 ) * 0.08;

	const cathedral = 0.22 * Math.sin( ( v + warpY ) * s * _TAU );
	const ringPhase = ( u + warpX ) * ( 3 * s ) + cathedral;
	const rawWave = 0.5 + 0.5 * Math.sin( ringPhase * _TAU );
	const growthRing = rawWave * 0.55 + Math.sqrt( rawWave ) * 0.45;

	const fibersCoarse = _periodicFbm( u + warpX * 0.35, v, 36 * s, 3 * s, 3, 0.54, ( seed + 163 ) >>> 0 );
	const fibersFine = _periodicFbm( u + warpX * 0.20, v, 96 * s, 6 * s, 3, 0.52, ( seed + 197 ) >>> 0 );
	const fibers = fibersCoarse * 0.58 + fibersFine * 0.42;
	const heartVar = _periodicFbm( u, v, 3 * s, 2 * s, 3, 0.5, ( seed + 227 ) >>> 0 );

	const poreNoise = _periodicNoise2( u + warpX * 0.2, v, 72 * s, 10 * s, ( seed + 307 ) >>> 0 );
	const poreCluster = _periodicNoise2( u, v, 14 * s, 6 * s, ( seed + 379 ) >>> 0 );
	const openPore = _smoothstep( 0.14, 0.055, poreNoise ) * _smoothstep( 0.38, 0.72, poreCluster );

	out.height = _clamp01( 0.64 + ( growthRing - 0.5 ) * 0.08 + ( fibers - 0.5 ) * 0.10 - openPore * 0.20 );

	const lateR = 0.088;
	const lateG = 0.054;
	const lateB = 0.036;
	const earlyR = 0.172 + ( heartVar - 0.5 ) * 0.038;
	const earlyG = 0.106 + ( heartVar - 0.5 ) * 0.024;
	const earlyB = 0.064 + ( heartVar - 0.5 ) * 0.015;

	const band = _clamp01( growthRing * 0.48 + fibers * 0.52 );
	const woodR = _lerp( lateR, earlyR, band );
	const woodG = _lerp( lateG, earlyG, band );
	const woodB = _lerp( lateB, earlyB, band );

	out.r = _clamp( _lerp( woodR, 0.055, openPore * 0.42 ), 0.045, 0.45 );
	out.g = _clamp( _lerp( woodG, 0.042, openPore * 0.42 ), 0.040, 0.35 );
	out.b = _clamp( _lerp( woodB, 0.034, openPore * 0.42 ), 0.032, 0.28 );

	const oilSmudge = _periodicFbm( u, v, 4 * s, 4 * s, 3, 0.5, ( seed + 443 ) >>> 0 );
	const satin = 0.30 + band * 0.10 + ( 1 - fibers ) * 0.08 + ( oilSmudge - 0.5 ) * 0.09;
	out.roughness = _clamp( _lerp( satin, 0.66, openPore * 0.65 ), 0.22, 0.80 );
	out.baseAo = _clamp( 0.88 + growthRing * 0.08 - openPore * 0.20, 0.45, 1.0 );

}

function _evalHammeredAntiqueBronze( u, v, s, seed, out ) {

	const cells = 18 * s;
	const warpU = ( _periodicFbm( u, v, 4 * s, 4 * s, 3, 0.5, ( seed + 17 ) >>> 0 ) - 0.5 ) * 0.022;
	const warpV = ( _periodicFbm( u, v, 4 * s, 4 * s, 3, 0.5, ( seed + 59 ) >>> 0 ) - 0.5 ) * 0.022;
	const vMain = _periodicVoronoi( u + warpU, v + warpV, cells, cells, 0.80, ( seed + 31 ) >>> 0 );
	const f1 = vMain.f1;
	const edgeDist = vMain.edgeDist;
	const cellId = vMain.cellId;

	const vSub = _periodicVoronoi( u + warpU, v + warpV, cells * 2, cells * 2, 0.76, ( seed + 157 ) >>> 0 );
	const f1Sub = vSub.f1;

	const cupT = _clamp01( f1 / 0.72 );
	const cup = cupT * cupT;
	const ridge = _smoothstep( 0.14, 0.0, edgeDist );
	const subT = _clamp01( f1Sub / 0.74 );
	const subPeen = subT * subT;

	const brush = _periodicFbm( u + warpU, v, 4 * s, 48 * s, 3, 0.54, ( seed + 211 ) >>> 0 );
	const patinaCloud = _periodicFbm( u, v, 4 * s, 4 * s, 4, 0.54, ( seed + 241 ) >>> 0 );
	const metalGrit = _periodicNoise2( u, v, 64 * s, 64 * s, ( seed + 331 ) >>> 0 );

	const invCup = Math.max( 0, 1 - cup );
	const creviceWeight = invCup * invCup * ( 1 - ridge * 0.85 );
	const patinaMask = _smoothstep( 0.56, 0.82, patinaCloud + creviceWeight * 0.22 - ridge * 0.20 )
		* _smoothstep( 0.16, 0.62, creviceWeight );

	out.height = _clamp01(
		0.48 + cup * 0.16 + ridge * 0.045 + ( subPeen - 0.5 ) * 0.04 + ( brush - 0.5 ) * 0.05 + ( metalGrit - 0.5 ) * 0.025
			- patinaMask * 0.03
	);

	const burnish = _clamp01( 0.45 + cup * 0.25 + ridge * 0.22 + ( brush - 0.5 ) * 0.14 + ( cellId - 0.5 ) * 0.08 );
	const bronzeR = _lerp( 0.32, 0.54, burnish );
	const bronzeG = _lerp( 0.22, 0.385, burnish );
	const bronzeB = _lerp( 0.13, 0.225, burnish );

	const patinaR = 0.19 + patinaCloud * 0.04;
	const patinaG = 0.235 + patinaCloud * 0.05;
	const patinaB = 0.185 + patinaCloud * 0.04;

	out.r = _clamp( _lerp( bronzeR, patinaR, patinaMask * 0.34 ), 0.08, 0.64 );
	out.g = _clamp( _lerp( bronzeG, patinaG, patinaMask * 0.34 ), 0.08, 0.60 );
	out.b = _clamp( _lerp( bronzeB, patinaB, patinaMask * 0.34 ), 0.06, 0.50 );

	const metalRough = _lerp( 0.42, 0.23, burnish ) + ( 1 - brush ) * 0.06 + ( patinaCloud - 0.5 ) * 0.08 + ( metalGrit - 0.5 ) * 0.04;
	out.roughness = _clamp( _lerp( metalRough, 0.64, patinaMask * 0.55 ), 0.20, 0.78 );
	out.baseAo = _clamp( 0.80 + cup * 0.14 + ridge * 0.06 - patinaMask * 0.10, 0.55, 1.0 );

}

function _jsSynthesizeMicroPBR( presetId, width, height, seed, detailScale, normalStrength ) {

	const total = width * height;
	const byteLen = total * 4;

	const albedoRGBA = new Uint8Array( byteLen );
	const normalRGBA = new Uint8Array( byteLen );
	const roughnessRGBA = new Uint8Array( byteLen );
	const aoRGBA = new Uint8Array( byteLen );

	const heights = new Float32Array( total );
	const baseAos = new Float32Array( total );

	const scaleInt = _clamp( Math.round( Math.max( 0.5, detailScale ) ), 1, 16 );
	const strength = Math.max( 0, normalStrength );
	const invW = 1 / width;
	const invH = 1 / height;

	let evalFn;

	switch ( presetId ) {

		case 0: evalFn = _evalTravertineAshlar; break;
		case 1: evalFn = _evalBoardFormedConcrete; break;
		case 2: evalFn = _evalBrushedTitanium; break;
		case 3: evalFn = _evalCarbonFiberTwill; break;
		case 4: evalFn = _evalDarkWalnutWood; break;
		default: evalFn = _evalHammeredAntiqueBronze; break;

	}

	// Pass 1: Strictly periodic heightfield, linear->sRGB albedo, micro-roughness, base AO
	for ( let y = 0; y < height; y ++ ) {

		const v = y * invH;
		const rowOff = y * width;

		for ( let x = 0; x < width; x ++ ) {

			const u = x * invW;
			const idx = rowOff + x;
			const o = idx * 4;

			evalFn( u, v, scaleInt, seed, _sampleOut );
			heights[ idx ] = _sampleOut.height;
			baseAos[ idx ] = _sampleOut.baseAo;

			albedoRGBA[ o ] = _linearToSrgbU8( _sampleOut.r );
			albedoRGBA[ o + 1 ] = _linearToSrgbU8( _sampleOut.g );
			albedoRGBA[ o + 2 ] = _linearToSrgbU8( _sampleOut.b );
			albedoRGBA[ o + 3 ] = 255;

			const rb = _floatToU8( _sampleOut.roughness );
			roughnessRGBA[ o ] = rb;
			roughnessRGBA[ o + 1 ] = rb;
			roughnessRGBA[ o + 2 ] = rb;
			roughnessRGBA[ o + 3 ] = 255;

		}

	}

	// Pass 2: Wrapped 3x3 Sobel Tangent-Space Normal + Multi-Radius Laplacian Cavity AO
	const scaleX = strength * 0.5 * _clamp( Math.sqrt( width / 256 ), 0.5, 2.0 );
	const scaleY = strength * 0.5 * _clamp( Math.sqrt( height / 256 ), 0.5, 2.0 );
	const r2 = _clamp( Math.floor( Math.min( width, height ) / 128 ), 2, 6 );
	const presetMeta = _PRESETS_BY_ID[ presetId ] || MICRO_PBR_PRESETS.HAMMERED_ANTIQUE_BRONZE;
	const cavityGain = presetMeta.cavityGain;

	for ( let y = 0; y < height; y ++ ) {

		const ym = y === 0 ? height - 1 : y - 1;
		const yp = y + 1 === height ? 0 : y + 1;
		const ym2 = ( y + height - r2 ) % height;
		const yp2 = ( y + r2 ) % height;

		const rowM = ym * width;
		const rowC = y * width;
		const rowP = yp * width;
		const rowM2 = ym2 * width;
		const rowP2 = yp2 * width;

		for ( let x = 0; x < width; x ++ ) {

			const xm = x === 0 ? width - 1 : x - 1;
			const xp = x + 1 === width ? 0 : x + 1;
			const xm2 = ( x + width - r2 ) % width;
			const xp2 = ( x + r2 ) % width;

			const tl = heights[ rowM + xm ];
			const tc = heights[ rowM + x ];
			const tr = heights[ rowM + xp ];
			const ml = heights[ rowC + xm ];
			const hc = heights[ rowC + x ];
			const mr = heights[ rowC + xp ];
			const bl = heights[ rowP + xm ];
			const bc = heights[ rowP + x ];
			const br = heights[ rowP + xp ];

			const gx = ( tr + 2 * mr + br ) - ( tl + 2 * ml + bl );
			const gy = ( bl + 2 * bc + br ) - ( tl + 2 * tc + tr );

			const nxRaw = - gx * scaleX;
			const nyRaw = - gy * scaleY;
			const invLen = 1 / Math.sqrt( nxRaw * nxRaw + nyRaw * nyRaw + 1 );
			const nx = nxRaw * invLen;
			const ny = nyRaw * invLen;
			const nz = invLen;

			const idx = rowC + x;
			const o = idx * 4;
			normalRGBA[ o ] = _floatToU8( nx * 0.5 + 0.5 );
			normalRGBA[ o + 1 ] = _floatToU8( ny * 0.5 + 0.5 );
			normalRGBA[ o + 2 ] = _floatToU8( nz * 0.5 + 0.5 );
			normalRGBA[ o + 3 ] = 255;

			const avgR1 = ( tl + tc + tr + ml + mr + bl + bc + br ) * 0.125;
			const avgR2 = (
				heights[ rowM2 + x ]
				+ heights[ rowP2 + x ]
				+ heights[ rowC + xm2 ]
				+ heights[ rowC + xp2 ]
				+ heights[ rowM2 + xm2 ]
				+ heights[ rowM2 + xp2 ]
				+ heights[ rowP2 + xm2 ]
				+ heights[ rowP2 + xp2 ]
			) * 0.125;

			const avgLocal = avgR1 * 0.6 + avgR2 * 0.4;
			const depression = Math.max( 0, avgLocal - hc );
			const cavity = _clamp( 1 - depression * cavityGain, 0.28, 1.0 );
			const aoU8 = _floatToU8( _clamp( baseAos[ idx ] * cavity, 0.18, 1.0 ) );

			aoRGBA[ o ] = aoU8;
			aoRGBA[ o + 1 ] = aoU8;
			aoRGBA[ o + 2 ] = aoU8;
			aoRGBA[ o + 3 ] = 255;

		}

	}

	return { albedoRGBA, normalRGBA, roughnessRGBA, aoRGBA };

}

function _invokeWasmBridge( bridge, presetId, width, height, seed, detailScale, normalStrength ) {

	if ( ! bridge ) return null;

	let raw = null;

	if ( typeof bridge === 'function' ) {

		raw = bridge( presetId, width, height, seed, detailScale, normalStrength );

	} else if ( typeof bridge.synthesizeMicroPBR === 'function' ) {

		raw = bridge.synthesizeMicroPBR( presetId, width, height, seed, detailScale, normalStrength );

	} else if (
		typeof bridge.synthesize_micro_pbr === 'function'
		&& bridge.memory
		&& typeof bridge.wasm_alloc === 'function'
		&& typeof bridge.wasm_dealloc === 'function'
	) {

		const bytes = width * height * 4;
		const pAlb = bridge.wasm_alloc( bytes );
		const pNorm = bridge.wasm_alloc( bytes );
		const pRough = bridge.wasm_alloc( bytes );
		const pAo = bridge.wasm_alloc( bytes );

		try {

			const ok = bridge.synthesize_micro_pbr(
				presetId >>> 0,
				width >>> 0,
				height >>> 0,
				seed >>> 0,
				detailScale,
				normalStrength,
				pAlb, bytes,
				pNorm, bytes,
				pRough, bytes,
				pAo, bytes
			);

			if ( ok === 1 ) {

				const mem = bridge.memory.buffer;
				const albedoRGBA = new Uint8Array( bytes );
				const normalRGBA = new Uint8Array( bytes );
				const roughnessRGBA = new Uint8Array( bytes );
				const aoRGBA = new Uint8Array( bytes );

				albedoRGBA.set( new Uint8Array( mem, pAlb, bytes ) );
				normalRGBA.set( new Uint8Array( mem, pNorm, bytes ) );
				roughnessRGBA.set( new Uint8Array( mem, pRough, bytes ) );
				aoRGBA.set( new Uint8Array( mem, pAo, bytes ) );

				raw = { albedoRGBA, normalRGBA, roughnessRGBA, aoRGBA };

			}

		} finally {

			if ( pAo ) bridge.wasm_dealloc( pAo, bytes );
			if ( pRough ) bridge.wasm_dealloc( pRough, bytes );
			if ( pNorm ) bridge.wasm_dealloc( pNorm, bytes );
			if ( pAlb ) bridge.wasm_dealloc( pAlb, bytes );

		}

	}

	if ( ! raw ) return null;

	const roughnessRGBA = raw.roughnessRGBA || raw.roughRGBA;
	if ( ! raw.albedoRGBA || ! raw.normalRGBA || ! roughnessRGBA || ! raw.aoRGBA ) return null;

	return {
		albedoRGBA: raw.albedoRGBA,
		normalRGBA: raw.normalRGBA,
		roughnessRGBA,
		aoRGBA: raw.aoRGBA
	};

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

/**
 * Synthesizes a seamlessly tileable 4-map Micro-Detail PBR texture suite
 * (`map`, `normalMap`, `roughnessMap`, `aoMap`) using WASM SIMD128 (`smp/materials.smp`)
 * or its algorithmically identical pure-JS fallback.
 *
 * @param {(string|number)} [presetName='TRAVERTINE_ASHLAR'] - Key in {@link MICRO_PBR_PRESETS} or numeric ID (`0..5`).
 * @param {Object} [options={}] - Synthesis options.
 * @param {number} [options.size=512] - Square texture dimension (overridden by `width`/`height`).
 * @param {number} [options.width] - Output width in pixels (`2..4096`).
 * @param {number} [options.height] - Output height in pixels (`2..4096`).
 * @param {number} [options.seed=42] - Deterministic PRNG seed.
 * @param {number} [options.detailScale] - Periodic detail scale multiplier (rounded to integer `1..16`).
 * @param {number} [options.normalStrength] - Sobel tangent-space normal relief strength.
 * @param {(number|Array<number>|Object)} [options.repeat=1] - UV tile repeat factor.
 * @param {number} [options.anisotropy=8] - Texture anisotropic filtering level.
 * @param {boolean} [options.useWasm=true] - Allow Rust/WASM acceleration when available.
 * @return {{
 *   preset: string,
 *   presetId: number,
 *   ptProcedural: number,
 *   width: number,
 *   height: number,
 *   seed: number,
 *   detailScale: number,
 *   normalStrength: number,
 *   backend: ('wasm'|'js'),
 *   elapsedMs: number,
 *   map: DataTexture,
 *   normalMap: DataTexture,
 *   roughnessMap: DataTexture,
 *   aoMap: DataTexture,
 *   buffers: {
 *     albedoRGBA: Uint8Array,
 *     normalRGBA: Uint8Array,
 *     roughnessRGBA: Uint8Array,
 *     aoRGBA: Uint8Array
 *   },
 *   dispose: Function
 * }} Synthesized seamless PBR texture bundle with `.dispose()`.
 */
export function synthesizeMicroPBRMaps( presetName = 'TRAVERTINE_ASHLAR', options = {} ) {

	const t0 = _nowMs();
	const preset = _resolvePreset( presetName );
	const opts = options || {};

	const defaultSize = opts.size !== undefined ? opts.size : 512;
	const width = _clamp( Math.floor( opts.width !== undefined ? opts.width : defaultSize ), 2, 4096 );
	const height = _clamp( Math.floor( opts.height !== undefined ? opts.height : defaultSize ), 2, 4096 );
	const seed = ( opts.seed !== undefined ? opts.seed : 42 ) >>> 0;
	const detailScale = opts.detailScale !== undefined ? Math.max( 0.5, Number( opts.detailScale ) ) : preset.detailScale;
	const normalStrength = opts.normalStrength !== undefined ? Math.max( 0, Number( opts.normalStrength ) ) : preset.normalStrength;
	const anisotropy = opts.anisotropy !== undefined ? Math.max( 1, Number( opts.anisotropy ) ) : 8;
	const [ repeatX, repeatY ] = _parseRepeat( opts.repeat );
	const allowWasm = opts.useWasm !== false;

	let buffers = null;
	let backend = 'js';

	if ( allowWasm && _microPbrWasmBridge ) {

		buffers = _invokeWasmBridge( _microPbrWasmBridge, preset.id, width, height, seed, detailScale, normalStrength );
		if ( buffers ) backend = 'wasm';

	}

	if ( ! buffers ) {

		buffers = _jsSynthesizeMicroPBR( preset.id, width, height, seed, detailScale, normalStrength );
		backend = 'js';

	}

	const map = _makePBRTexture( buffers.albedoRGBA, width, height, true, anisotropy, repeatX, repeatY );
	const normalMap = _makePBRTexture( buffers.normalRGBA, width, height, false, anisotropy, repeatX, repeatY );
	const roughnessMap = _makePBRTexture( buffers.roughnessRGBA, width, height, false, anisotropy, repeatX, repeatY );
	const aoMap = _makePBRTexture( buffers.aoRGBA, width, height, false, anisotropy, repeatX, repeatY );

	let disposed = false;

	return {
		preset: preset.name,
		presetId: preset.id,
		ptProcedural: preset.ptProcedural,
		width,
		height,
		seed,
		detailScale,
		normalStrength,
		backend,
		elapsedMs: _nowMs() - t0,
		map,
		normalMap,
		roughnessMap,
		aoMap,
		buffers,
		dispose() {

			if ( disposed ) return;
			disposed = true;
			map.dispose();
			normalMap.dispose();
			roughnessMap.dispose();
			aoMap.dispose();

		}
	};

}

/**
 * Creates a studio-calibrated Three.js `MeshPhysicalMaterial` driven by seamlessly tileable
 * Micro-Detail PBR maps (`map`, `normalMap`, `roughnessMap`, `aoMap`) AND tagged with
 * `material.userData.ptProcedural` (`1..6`) for identical visual fidelity across WebGL,
 * WebGPU raster, and `WebGPUPathTracer`.
 *
 * Calling `material.dispose()` automatically frees all 4 owned `DataTexture` maps cleanly.
 *
 * @param {(string|number)} [presetName='TRAVERTINE_ASHLAR'] - Key in {@link MICRO_PBR_PRESETS} or numeric ID (`0..5`).
 * @param {Object} [options={}] - Synthesis & `MeshPhysicalMaterial` overrides.
 * @param {number} [options.size=512] - Texture resolution (`512`, `1024`, etc.).
 * @param {number} [options.seed=42] - Deterministic texture seed.
 * @param {(number|Array<number>|Object)} [options.repeat=1] - UV tiling repeat.
 * @param {number} [options.anisotropy=8] - Texture anisotropic filtering level.
 * @param {number} [options.normalStrength] - Sobel normal generation relief strength.
 * @param {(number|Vector2)} [options.normalScale] - `material.normalScale` override.
 * @param {(number|string|Color)} [options.color=0xffffff] - Optional subtle tint multiplier.
 * @param {number} [options.roughness] - Roughness scalar multiplier (defaults to `1.0` so `roughnessMap` drives physical roughness).
 * @param {number} [options.metalness] - Physical metalness override.
 * @param {number} [options.clearcoat] - Physical clearcoat override.
 * @param {number} [options.clearcoatRoughness] - Physical clearcoat roughness override.
 * @param {number} [options.aoMapIntensity] - Cavity AO map intensity override.
 * @param {number} [options.materialAnisotropy] - Physical specular anisotropy strength on `MeshPhysicalMaterial`.
 * @param {Object} [options.maps] - Optional pre-synthesized bundle from {@link synthesizeMicroPBRMaps} to share across materials.
 * @return {MeshPhysicalMaterial} Configured physical material with `userData.ptProcedural` and texture-safe `.dispose()`.
 */
export function createMicroPBRMaterial( presetName = 'TRAVERTINE_ASHLAR', options = {} ) {

	const preset = _resolvePreset( presetName );
	const opts = options || {};

	const ownsMaps = ! opts.maps;
	const maps = opts.maps || synthesizeMicroPBRMaps( preset.name, opts );

	let normalScale;

	if ( opts.normalScale instanceof Vector2 ) {

		normalScale = opts.normalScale.clone();

	} else if ( typeof opts.normalScale === 'number' ) {

		normalScale = new Vector2( opts.normalScale, opts.normalScale );

	} else {

		normalScale = new Vector2( preset.normalScale, preset.normalScale );

	}

	const matParams = {
		name: opts.name || `MicroPBR_${ preset.name }`,
		color: opts.color !== undefined ? opts.color : 0xffffff,
		map: maps.map,
		normalMap: maps.normalMap,
		normalScale,
		roughness: opts.roughness !== undefined ? opts.roughness : preset.roughness,
		roughnessMap: maps.roughnessMap,
		aoMap: maps.aoMap,
		aoMapIntensity: opts.aoMapIntensity !== undefined ? opts.aoMapIntensity : preset.aoMapIntensity,
		metalness: opts.metalness !== undefined ? opts.metalness : preset.metalness,
		clearcoat: opts.clearcoat !== undefined ? opts.clearcoat : preset.clearcoat,
		clearcoatRoughness: opts.clearcoatRoughness !== undefined ? opts.clearcoatRoughness : preset.clearcoatRoughness,
		ior: opts.ior !== undefined ? opts.ior : preset.ior
	};

	const specAniso = opts.materialAnisotropy !== undefined ? opts.materialAnisotropy : preset.specularAnisotropy;
	if ( specAniso > 0 ) {

		matParams.anisotropy = specAniso;

	}

	if ( opts.side !== undefined ) {

		matParams.side = opts.side;

	}

	const material = new MeshPhysicalMaterial( matParams );
	material.userData.ptProcedural = preset.ptProcedural;
	material.userData.ptProceduralScale = maps.detailScale;
	material.userData.ptAlbedo = [
		preset.ptAlbedo[ 0 ] * material.color.r,
		preset.ptAlbedo[ 1 ] * material.color.g,
		preset.ptAlbedo[ 2 ] * material.color.b
	];
	material.userData.ptRoughness = _clamp( preset.ptRoughness * material.roughness, 0.02, 0.98 );
	material.userData.microPBR = {
		preset: preset.name,
		presetId: preset.id,
		ptProcedural: preset.ptProcedural,
		width: maps.width,
		height: maps.height,
		seed: maps.seed,
		backend: maps.backend,
		maps
	};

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
