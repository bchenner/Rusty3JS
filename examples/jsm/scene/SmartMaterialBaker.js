/**
 * Substance Painter–style Smart Material Layered PBR Texture Baker for Rusty3JS v0.8.0.
 *
 * Combines optional raytraced Ambient Occlusion (`aoRGBA`) and geometric Curvature (`curvatureRGBA`)
 * with tileable multi-octave fBm grunge, crevice dirt/grime, height-biased rust/moss weathering,
 * and chipped convex edge wear into 4 synchronized PBR maps:
 * - `albedoRGBA` / `albedoTexture` (`SRGBColorSpace`)
 * - `roughRGBA` / `roughTexture` (`NoColorSpace`, linear)
 * - `metalRGBA` / `metalTexture` (`NoColorSpace`, linear)
 * - `ormRGBA` / `ormTexture` (glTF / UE5 channel-packed `R = AO`, `G = Roughness`, `B = Metalness`, linear)
 *
 * Automatically dispatches to Rust/WASM (`RustyWasm.wasmBakeSmartMaterialMaps`, `vfx.rs` Kernel #33)
 * when available, with a numerically equivalent pure-JS fallback (within `<= 2` per byte).
 *
 * 100% WebGL + WebGPU safe (imports strictly from `'three'`, `'../wasm/RustyWasmCore.js'`,
 * and `'./MeshTextureBaker.js'`).
 *
 * @module SmartMaterialBaker
 */

import {
	BufferAttribute,
	Color,
	DataTexture,
	LinearFilter,
	LinearMipmapLinearFilter,
	MeshStandardMaterial,
	NoColorSpace,
	RGBAFormat,
	RepeatWrapping,
	SRGBColorSpace,
	UnsignedByteType
} from 'three';

import * as RustyWasm from '../wasm/RustyWasmCore.js';
import { bakeMeshMaps } from './MeshTextureBaker.js';

const _scratchColor = new Color();

let _bridgeOverride = undefined;

/**
 * Deeply frozen catalog of 6 Substance Painter–style Smart Material presets.
 *
 * @constant
 * @type {Readonly<Object<string, Readonly<Object>>>}
 */
export const SMART_MATERIAL_PRESETS = Object.freeze( {
	PAINTED_CHIPPED_METAL: Object.freeze( {
		name: 'PAINTED_CHIPPED_METAL',
		baseRGB: Object.freeze( [ 0.16, 0.34, 0.44 ] ),
		baseRough: 0.42,
		baseMetal: 0.08,
		edgeRGB: Object.freeze( [ 0.78, 0.81, 0.84 ] ),
		edgeRough: 0.24,
		edgeMetal: 0.94,
		edgeStrength: 0.85,
		dirtRGB: Object.freeze( [ 0.11, 0.10, 0.09 ] ),
		dirtRough: 0.88,
		dirtStrength: 0.72,
		rustRGB: Object.freeze( [ 0.45, 0.18, 0.08 ] ),
		rustStrength: 0.42,
		noiseScale: 6
	} ),
	WEATHERED_BRICK_MOSS: Object.freeze( {
		name: 'WEATHERED_BRICK_MOSS',
		baseRGB: Object.freeze( [ 0.56, 0.24, 0.16 ] ),
		baseRough: 0.82,
		baseMetal: 0.0,
		edgeRGB: Object.freeze( [ 0.70, 0.52, 0.40 ] ),
		edgeRough: 0.74,
		edgeMetal: 0.0,
		edgeStrength: 0.55,
		dirtRGB: Object.freeze( [ 0.16, 0.14, 0.12 ] ),
		dirtRough: 0.94,
		dirtStrength: 0.78,
		rustRGB: Object.freeze( [ 0.20, 0.36, 0.14 ] ),
		rustStrength: 0.78,
		noiseScale: 8
	} ),
	RUSTED_INDUSTRIAL_STEEL: Object.freeze( {
		name: 'RUSTED_INDUSTRIAL_STEEL',
		baseRGB: Object.freeze( [ 0.36, 0.39, 0.42 ] ),
		baseRough: 0.46,
		baseMetal: 0.88,
		edgeRGB: Object.freeze( [ 0.80, 0.83, 0.86 ] ),
		edgeRough: 0.22,
		edgeMetal: 0.96,
		edgeStrength: 0.75,
		dirtRGB: Object.freeze( [ 0.12, 0.10, 0.09 ] ),
		dirtRough: 0.86,
		dirtStrength: 0.65,
		rustRGB: Object.freeze( [ 0.48, 0.19, 0.07 ] ),
		rustStrength: 0.88,
		noiseScale: 7
	} ),
	DUSTY_ANCIENT_STONE: Object.freeze( {
		name: 'DUSTY_ANCIENT_STONE',
		baseRGB: Object.freeze( [ 0.52, 0.49, 0.44 ] ),
		baseRough: 0.84,
		baseMetal: 0.0,
		edgeRGB: Object.freeze( [ 0.74, 0.71, 0.65 ] ),
		edgeRough: 0.68,
		edgeMetal: 0.0,
		edgeStrength: 0.68,
		dirtRGB: Object.freeze( [ 0.24, 0.21, 0.17 ] ),
		dirtRough: 0.95,
		dirtStrength: 0.82,
		rustRGB: Object.freeze( [ 0.38, 0.37, 0.26 ] ),
		rustStrength: 0.46,
		noiseScale: 5
	} ),
	SCUFFED_PLASTIC_PROP: Object.freeze( {
		name: 'SCUFFED_PLASTIC_PROP',
		baseRGB: Object.freeze( [ 0.76, 0.32, 0.12 ] ),
		baseRough: 0.36,
		baseMetal: 0.0,
		edgeRGB: Object.freeze( [ 0.90, 0.64, 0.46 ] ),
		edgeRough: 0.58,
		edgeMetal: 0.0,
		edgeStrength: 0.70,
		dirtRGB: Object.freeze( [ 0.18, 0.16, 0.15 ] ),
		dirtRough: 0.80,
		dirtStrength: 0.52,
		rustRGB: Object.freeze( [ 0.32, 0.26, 0.22 ] ),
		rustStrength: 0.22,
		noiseScale: 10
	} ),
	MOSSY_WOOD_PLANK: Object.freeze( {
		name: 'MOSSY_WOOD_PLANK',
		baseRGB: Object.freeze( [ 0.40, 0.27, 0.16 ] ),
		baseRough: 0.78,
		baseMetal: 0.0,
		edgeRGB: Object.freeze( [ 0.62, 0.48, 0.32 ] ),
		edgeRough: 0.66,
		edgeMetal: 0.0,
		edgeStrength: 0.60,
		dirtRGB: Object.freeze( [ 0.14, 0.10, 0.07 ] ),
		dirtRough: 0.92,
		dirtStrength: 0.74,
		rustRGB: Object.freeze( [ 0.18, 0.34, 0.13 ] ),
		rustStrength: 0.72,
		noiseScale: 9
	} )
} );

/**
 * Sets or clears a custom Rust/WASM bridge for Smart Material baking (`null` forces pure JS fallback).
 *
 * @param {?Function} fn - WASM bridge `( width, height, aoRGBA, curvatureRGBA, params21, seed ) => Object|null`, or `null`.
 */
export function setSmartMaterialWasmBridge( fn ) {

	_bridgeOverride = typeof fn === 'function' ? fn : null;

}

/**
 * Returns the active Smart Material WASM bridge function, or `null` when running in pure JS mode.
 *
 * @return {?Function} Active WASM bridge function or `null`.
 */
export function getSmartMaterialWasmBridge() {

	if ( _bridgeOverride !== undefined ) return _bridgeOverride;
	return typeof RustyWasm.wasmBakeSmartMaterialMaps === 'function' ? RustyWasm.wasmBakeSmartMaterialMaps : null;

}

/**
 * Clamps a scalar value to `[ lo, hi ]`.
 *
 * @private
 * @param {number} v - Input value.
 * @param {number} lo - Lower bound.
 * @param {number} hi - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

/**
 * Smoothstep interpolation matching `smoothstep_f32` in `vfx.rs`.
 *
 * @private
 * @param {number} e0 - Lower edge.
 * @param {number} e1 - Upper edge.
 * @param {number} x - Sample coordinate.
 * @return {number} Smoothly interpolated value in `[ 0, 1 ]`.
 */
function _smoothstep( e0, e1, x ) {

	const t = _clamp( ( x - e0 ) / Math.max( 1e-6, e1 - e0 ), 0.0, 1.0 );
	return t * t * ( 3.0 - 2.0 * t );

}

/**
 * Deterministic 2D integer hash matching `hash2_u32` in `vfx.rs`.
 *
 * @private
 * @param {number} ix - Integer X cell coordinate.
 * @param {number} iy - Integer Y cell coordinate.
 * @param {number} seed - Unsigned 32-bit seed.
 * @return {number} Uniform pseudo-random scalar in `[ 0, 1 ]`.
 */
function _hash2U32( ix, iy, seed ) {

	let h = (
		Math.imul( ix | 0, 374761393 ) +
		Math.imul( iy | 0, 668265263 ) +
		Math.imul( seed >>> 0, 1442695041 )
	) >>> 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 ) >>> 0;
	h = ( h ^ ( h >>> 16 ) ) >>> 0;
	return ( h & 0x00FFFFFF ) * ( 1.0 / 16777215.0 );

}

/**
 * Seamless periodic value noise matching `tileable_value_noise` in `vfx.rs`.
 *
 * @private
 * @param {number} u - Horizontal UV in `[ 0, 1 ]`.
 * @param {number} v - Vertical UV in `[ 0, 1 ]`.
 * @param {number} period - Integer tiling period (`>= 1`).
 * @param {number} seed - Unsigned 32-bit seed.
 * @return {number} Noise value in `[ 0, 1 ]`.
 */
function _tileableValueNoise( u, v, period, seed ) {

	const p = Math.max( 1, period | 0 );
	const x = u * p;
	const y = v * p;
	const ix = Math.floor( x ) | 0;
	const iy = Math.floor( y ) | 0;
	const fx = x - ix;
	const fy = y - iy;
	const sx = fx * fx * ( 3.0 - 2.0 * fx );
	const sy = fy * fy * ( 3.0 - 2.0 * fy );

	const x0 = ( ( ix % p ) + p ) % p;
	const y0 = ( ( iy % p ) + p ) % p;
	const x1 = ( x0 + 1 ) % p;
	const y1 = ( y0 + 1 ) % p;

	const n00 = _hash2U32( x0, y0, seed );
	const n10 = _hash2U32( x1, y0, seed );
	const n01 = _hash2U32( x0, y1, seed );
	const n11 = _hash2U32( x1, y1, seed );
	const nx0 = n00 + ( n10 - n00 ) * sx;
	const nx1 = n01 + ( n11 - n01 ) * sx;
	return nx0 + ( nx1 - nx0 ) * sy;

}

/**
 * 4-octave seamless fBm matching `tileable_fbm` in `vfx.rs`.
 *
 * @private
 * @param {number} u - Horizontal UV in `[ 0, 1 ]`.
 * @param {number} v - Vertical UV in `[ 0, 1 ]`.
 * @param {number} basePeriod - Base integer tiling period.
 * @param {number} seed - Unsigned 32-bit seed.
 * @return {number} Normalized fBm value in `[ 0, 1 ]`.
 */
function _tileableFbm( u, v, basePeriod, seed ) {

	let sum = 0.0;
	let amp = 0.5;
	let norm = 0.0;
	let p = Math.max( 2, basePeriod | 0 );

	for ( let oct = 0; oct < 4; oct ++ ) {

		sum += amp * _tileableValueNoise( u, v, p, ( seed + Math.imul( oct, 97 ) ) >>> 0 );
		norm += amp;
		amp *= 0.5;
		p = Math.min( 256, p * 2 );

	}

	return sum / Math.max( 1e-6, norm );

}

/**
 * Pure-JS Smart Material layered PBR baker matching `bake_smart_material_maps` in `vfx.rs`.
 *
 * @private
 * @param {number} width - Output width in pixels.
 * @param {number} height - Output height in pixels.
 * @param {?Uint8Array} aoBuf - Optional baked AO RGBA buffer.
 * @param {?Uint8Array} curvBuf - Optional baked curvature RGBA buffer.
 * @param {Float32Array} params - 21-float Smart Material parameter array.
 * @param {number} seed - Deterministic unsigned 32-bit seed.
 * @return {{ albedoRGBA: Uint8Array, roughRGBA: Uint8Array, metalRGBA: Uint8Array, ormRGBA: Uint8Array }} Baked 4-map RGBA buffers.
 */
function _jsBakeSmartMaterialMaps( width, height, aoBuf, curvBuf, params, seed ) {

	const n = width * height;
	const bytes = n * 4;
	const albedoRGBA = new Uint8Array( bytes );
	const roughRGBA = new Uint8Array( bytes );
	const metalRGBA = new Uint8Array( bytes );
	const ormRGBA = new Uint8Array( bytes );

	const hasAo = Boolean( aoBuf && aoBuf.length >= bytes );
	const hasCurv = Boolean( curvBuf && curvBuf.length >= bytes );

	const baseR = params[ 0 ];
	const baseG = params[ 1 ];
	const baseB = params[ 2 ];
	const baseRough = _clamp( params[ 3 ], 0.02, 1.0 );
	const baseMetal = _clamp( params[ 4 ], 0.0, 1.0 );

	const edgeR = params[ 5 ];
	const edgeG = params[ 6 ];
	const edgeB = params[ 7 ];
	const edgeRough = _clamp( params[ 8 ], 0.02, 1.0 );
	const edgeMetal = _clamp( params[ 9 ], 0.0, 1.0 );
	const edgeStr = _clamp( params[ 10 ], 0.0, 1.0 );

	const dirtR = params[ 11 ];
	const dirtG = params[ 12 ];
	const dirtB = params[ 13 ];
	const dirtRough = _clamp( params[ 14 ], 0.05, 1.0 );
	const dirtStr = _clamp( params[ 15 ], 0.0, 1.0 );

	const rustR = params[ 16 ];
	const rustG = params[ 17 ];
	const rustB = params[ 18 ];
	const rustStr = _clamp( params[ 19 ], 0.0, 1.0 );
	const basePeriod = _clamp( Math.round( params[ 20 ] ), 2, 32 ) | 0;
	const finePeriod = Math.min( 64, basePeriod * 2 );
	const fineSeed = ( seed + 733 ) >>> 0;

	const invW = 1.0 / width;
	const invH = 1.0 / height;
	const inv255 = 1.0 / 255.0;

	for ( let y = 0; y < height; y ++ ) {

		const v = ( y + 0.5 ) * invH;
		const row = y * width;

		for ( let x = 0; x < width; x ++ ) {

			const u = ( x + 0.5 ) * invW;
			const o = ( row + x ) * 4;

			const ao = hasAo ? aoBuf[ o ] * inv255 : 1.0;
			const curv = hasCurv ? curvBuf[ o ] * inv255 : 0.5;

			const grunge = _tileableFbm( u, v, basePeriod, seed );
			const fine = _tileableFbm( u, v, finePeriod, fineSeed );

			// 1. Subtle micro surface tone variation on base coat
			const variation = 0.90 + 0.20 * fine;
			let r = _clamp( baseR * variation, 0.0, 1.0 );
			let g = _clamp( baseG * variation, 0.0, 1.0 );
			let b = _clamp( baseB * variation, 0.0, 1.0 );
			let rough = _clamp( baseRough + ( grunge - 0.5 ) * 0.16, 0.04, 1.0 );
			let metal = baseMetal;

			// 2. Crevice Dirt / Grime driven by inverted baked AO + grunge breakup
			const crevice = Math.max( 0.0, 1.0 - ao );
			const dirtMask = _smoothstep( 0.14, 0.78, crevice * ( 0.65 + 0.75 * grunge ) + grunge * 0.18 ) * dirtStr;

			if ( dirtMask > 0.001 ) {

				r = r + ( dirtR - r ) * dirtMask;
				g = g + ( dirtG - g ) * dirtMask;
				b = b + ( dirtB - b ) * dirtMask;
				rough = rough + ( dirtRough - rough ) * dirtMask;
				metal *= 1.0 - dirtMask * 0.85;

			}

			// 3. Height-biased Rust / Moss streaks driven by vertical drip + grunge + crevices
			const rustSig = grunge * 0.72 + fine * 0.28 + crevice * 0.35 - v * 0.28;
			const rustMask = _smoothstep( 0.46, 0.76, rustSig ) * rustStr;

			if ( rustMask > 0.001 ) {

				r = r + ( rustR - r ) * rustMask;
				g = g + ( rustG - g ) * rustMask;
				b = b + ( rustB - b ) * rustMask;
				rough = rough + ( 0.88 - rough ) * rustMask;
				metal *= 1.0 - rustMask * 0.92;

			}

			// 4. Chipped Convex Edge Wear driven by baked curvature + grunge chipping
			const edgeSig = curv + ( fine - 0.5 ) * 0.28;
			const edgeMask = _smoothstep( 0.54, 0.82, edgeSig ) * edgeStr;

			if ( edgeMask > 0.001 ) {

				r = r + ( edgeR - r ) * edgeMask;
				g = g + ( edgeG - g ) * edgeMask;
				b = b + ( edgeB - b ) * edgeMask;
				rough = rough + ( edgeRough - rough ) * edgeMask;
				metal = metal + ( edgeMetal - metal ) * edgeMask;

			}

			const rb = ( _clamp( r, 0.0, 1.0 ) * 255.0 + 0.5 ) | 0;
			const gb = ( _clamp( g, 0.0, 1.0 ) * 255.0 + 0.5 ) | 0;
			const bb = ( _clamp( b, 0.0, 1.0 ) * 255.0 + 0.5 ) | 0;
			const roughB = ( _clamp( rough, 0.0, 1.0 ) * 255.0 + 0.5 ) | 0;
			const metalB = ( _clamp( metal, 0.0, 1.0 ) * 255.0 + 0.5 ) | 0;
			const aoB = ( _clamp( ao, 0.0, 1.0 ) * 255.0 + 0.5 ) | 0;

			albedoRGBA[ o ] = rb;
			albedoRGBA[ o + 1 ] = gb;
			albedoRGBA[ o + 2 ] = bb;
			albedoRGBA[ o + 3 ] = 255;

			roughRGBA[ o ] = roughB;
			roughRGBA[ o + 1 ] = roughB;
			roughRGBA[ o + 2 ] = roughB;
			roughRGBA[ o + 3 ] = 255;

			metalRGBA[ o ] = metalB;
			metalRGBA[ o + 1 ] = metalB;
			metalRGBA[ o + 2 ] = metalB;
			metalRGBA[ o + 3 ] = 255;

			ormRGBA[ o ] = aoB;
			ormRGBA[ o + 1 ] = roughB;
			ormRGBA[ o + 2 ] = metalB;
			ormRGBA[ o + 3 ] = 255;

		}

	}

	return { albedoRGBA, roughRGBA, metalRGBA, ormRGBA };

}

/**
 * Resolves an RGB triple from an array, `Color`, hex number, or CSS color string.
 *
 * @private
 * @param {(Array<number>|Float32Array|Color|number|string|undefined)} value - Candidate color value.
 * @param {ReadonlyArray<number>} fallback - Fallback `[ r, g, b ]` triple in `[ 0, 1 ]`.
 * @return {Array<number>} Normalized `[ r, g, b ]` triple.
 */
function _resolveRGB( value, fallback ) {

	if ( value === undefined || value === null ) return [ fallback[ 0 ], fallback[ 1 ], fallback[ 2 ] ];

	if ( Array.isArray( value ) || ArrayBuffer.isView( value ) ) {

		return [
			_clamp( Number( value[ 0 ] ) || 0, 0.0, 1.0 ),
			_clamp( Number( value[ 1 ] ) || 0, 0.0, 1.0 ),
			_clamp( Number( value[ 2 ] ) || 0, 0.0, 1.0 )
		];

	}

	if ( value && value.isColor ) {

		const out = { r: 0, g: 0, b: 0 };
		value.getRGB( out, SRGBColorSpace );
		return [ out.r, out.g, out.b ];

	}

	if ( typeof value === 'string' || typeof value === 'number' ) {

		_scratchColor.set( value );
		const out = { r: 0, g: 0, b: 0 };
		_scratchColor.getRGB( out, SRGBColorSpace );
		return [ out.r, out.g, out.b ];

	}

	return [ fallback[ 0 ], fallback[ 1 ], fallback[ 2 ] ];

}

/**
 * Extracts a `Uint8Array` view from an RGBA typed array or `DataTexture`.
 *
 * @private
 * @param {?(Uint8Array|Uint8ClampedArray|DataTexture)} input - Candidate RGBA source.
 * @param {number} requiredBytes - Minimum byte length (`width * height * 4`).
 * @return {?Uint8Array} Valid `Uint8Array` view or `null`.
 */
function _extractRGBA( input, requiredBytes ) {

	if ( ! input ) return null;

	const raw = ( input.isTexture && input.image && input.image.data ) ? input.image.data : input;

	if ( raw instanceof Uint8Array ) {

		return raw.length >= requiredBytes ? raw : null;

	}

	if ( raw instanceof Uint8ClampedArray ) {

		return raw.length >= requiredBytes
			? new Uint8Array( raw.buffer, raw.byteOffset, raw.byteLength )
			: null;

	}

	return null;

}

/**
 * Resolves a Smart Material preset key or custom descriptor into a normalized config + preset label.
 *
 * @private
 * @param {(string|Object|undefined)} preset - Preset name or custom config object.
 * @return {{ key: string, config: Object }} Normalized preset key and base config.
 */
function _resolvePreset( preset ) {

	if ( preset === undefined || preset === null ) {

		return { key: 'PAINTED_CHIPPED_METAL', config: SMART_MATERIAL_PRESETS.PAINTED_CHIPPED_METAL };

	}

	if ( typeof preset === 'string' ) {

		const key = preset.trim().toUpperCase();
		const found = SMART_MATERIAL_PRESETS[ key ];

		if ( ! found ) {

			throw new Error( `bakeSmartMaterialMaps: Unknown preset "${ key }". Available: ${ Object.keys( SMART_MATERIAL_PRESETS ).join( ', ' ) }.` );

		}

		return { key, config: found };

	}

	if ( typeof preset === 'object' ) {

		const key = typeof preset.name === 'string' ? preset.name : 'CUSTOM';
		return { key, config: Object.assign( {}, SMART_MATERIAL_PRESETS.PAINTED_CHIPPED_METAL, preset ) };

	}

	return { key: 'PAINTED_CHIPPED_METAL', config: SMART_MATERIAL_PRESETS.PAINTED_CHIPPED_METAL };

}

/**
 * Packs a Smart Material preset + overrides into the exact 21-float `Float32Array` expected by `vfx.rs`.
 *
 * @private
 * @param {Object} basePreset - Resolved base preset.
 * @param {Object} overrides - Parameter overrides.
 * @return {Float32Array} 21-float parameter vector.
 */
function _packParams21( basePreset, overrides ) {

	const ov = overrides || {};
	const baseRGB = _resolveRGB( ov.baseRGB, basePreset.baseRGB );
	const edgeRGB = _resolveRGB( ov.edgeRGB, basePreset.edgeRGB );
	const dirtRGB = _resolveRGB( ov.dirtRGB, basePreset.dirtRGB );
	const rustRGB = _resolveRGB( ov.rustRGB, basePreset.rustRGB );

	const baseRough = ov.baseRough !== undefined ? Number( ov.baseRough ) : basePreset.baseRough;
	const baseMetal = ov.baseMetal !== undefined ? Number( ov.baseMetal ) : basePreset.baseMetal;
	const edgeRough = ov.edgeRough !== undefined ? Number( ov.edgeRough ) : basePreset.edgeRough;
	const edgeMetal = ov.edgeMetal !== undefined ? Number( ov.edgeMetal ) : basePreset.edgeMetal;
	const edgeStrength = ov.edgeStrength !== undefined ? Number( ov.edgeStrength ) : basePreset.edgeStrength;
	const dirtRough = ov.dirtRough !== undefined ? Number( ov.dirtRough ) : basePreset.dirtRough;
	const dirtStrength = ov.dirtStrength !== undefined ? Number( ov.dirtStrength ) : basePreset.dirtStrength;
	const rustStrength = ov.rustStrength !== undefined ? Number( ov.rustStrength ) : basePreset.rustStrength;
	const noiseScale = ov.noiseScale !== undefined ? Number( ov.noiseScale ) : basePreset.noiseScale;

	return new Float32Array( [
		baseRGB[ 0 ], baseRGB[ 1 ], baseRGB[ 2 ], baseRough, baseMetal,
		edgeRGB[ 0 ], edgeRGB[ 1 ], edgeRGB[ 2 ], edgeRough, edgeMetal, edgeStrength,
		dirtRGB[ 0 ], dirtRGB[ 1 ], dirtRGB[ 2 ], dirtRough, dirtStrength,
		rustRGB[ 0 ], rustRGB[ 1 ], rustRGB[ 2 ], rustStrength, noiseScale
	] );

}

/**
 * Wraps an RGBA byte buffer into a WebGL + WebGPU safe Three.js `DataTexture`.
 *
 * @private
 * @param {Uint8Array} rgba - RGBA byte buffer.
 * @param {number} width - Width in pixels.
 * @param {number} height - Height in pixels.
 * @param {boolean} isColor - `true` for sRGB albedo, `false` for linear PBR data.
 * @return {DataTexture} Configured Three.js `DataTexture`.
 */
function _createMapTexture( rgba, width, height, isColor ) {

	const tex = new DataTexture( rgba, width, height, RGBAFormat, UnsignedByteType );
	tex.colorSpace = isColor ? SRGBColorSpace : NoColorSpace;
	tex.magFilter = LinearFilter;
	tex.minFilter = LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.wrapS = RepeatWrapping;
	tex.wrapT = RepeatWrapping;
	tex.needsUpdate = true;
	return tex;

}

/**
 * Generates simple box-projected UVs onto a `BufferGeometry` when its `uv` attribute is missing.
 *
 * @private
 * @param {BufferGeometry} geometry - Target geometry.
 */
function _ensureGeometryUVs( geometry ) {

	if ( geometry.getAttribute( 'uv' ) ) return;

	if ( ! geometry.getAttribute( 'normal' ) ) {

		geometry.computeVertexNormals();

	}

	const pos = geometry.getAttribute( 'position' );
	const norm = geometry.getAttribute( 'normal' );
	const count = pos.count;

	let minX = Infinity;
	let minY = Infinity;
	let minZ = Infinity;
	let maxX = - Infinity;
	let maxY = - Infinity;
	let maxZ = - Infinity;

	for ( let i = 0; i < count; i ++ ) {

		const x = pos.getX( i );
		const y = pos.getY( i );
		const z = pos.getZ( i );
		if ( x < minX ) minX = x;
		if ( y < minY ) minY = y;
		if ( z < minZ ) minZ = z;
		if ( x > maxX ) maxX = x;
		if ( y > maxY ) maxY = y;
		if ( z > maxZ ) maxZ = z;

	}

	const sx = Math.max( 1e-5, maxX - minX );
	const sy = Math.max( 1e-5, maxY - minY );
	const sz = Math.max( 1e-5, maxZ - minZ );
	const uvs = new Float32Array( count * 2 );

	for ( let i = 0; i < count; i ++ ) {

		const nx = Math.abs( norm.getX( i ) );
		const ny = Math.abs( norm.getY( i ) );
		const nz = Math.abs( norm.getZ( i ) );
		const x = ( pos.getX( i ) - minX ) / sx;
		const y = ( pos.getY( i ) - minY ) / sy;
		const z = ( pos.getZ( i ) - minZ ) / sz;

		if ( nx >= ny && nx >= nz ) {

			uvs[ i * 2 ] = z;
			uvs[ i * 2 + 1 ] = y;

		} else if ( ny >= nx && ny >= nz ) {

			uvs[ i * 2 ] = x;
			uvs[ i * 2 + 1 ] = z;

		} else {

			uvs[ i * 2 ] = x;
			uvs[ i * 2 + 1 ] = y;

		}

	}

	geometry.setAttribute( 'uv', new BufferAttribute( uvs, 2 ) );

}

/**
 * Dilates uncovered UV gutter texels outward from rasterized UV islands to prevent seam bleeding.
 *
 * @private
 * @param {Uint8Array} buf - RGBA buffer.
 * @param {Uint8Array} mask - 1-byte coverage mask (`1` = covered).
 * @param {number} width - Texture width.
 * @param {number} height - Texture height.
 * @param {number} passes - Number of 1px dilation passes.
 */
function _dilateMaskRGBA( buf, mask, width, height, passes ) {

	if ( passes <= 0 || width === 0 || height === 0 ) return;

	const curMask = new Uint8Array( mask );
	const nextMask = new Uint8Array( mask );
	const scratch = new Uint8Array( buf.length );

	for ( let pass = 0; pass < passes; pass ++ ) {

		let changed = false;
		scratch.set( buf );
		nextMask.set( curMask );

		for ( let y = 0; y < height; y ++ ) {

			const y0 = y > 0 ? y - 1 : 0;
			const y1 = y + 1 < height ? y + 1 : height - 1;

			for ( let x = 0; x < width; x ++ ) {

				const p = y * width + x;
				if ( curMask[ p ] !== 0 ) continue;

				const x0 = x > 0 ? x - 1 : 0;
				const x1 = x + 1 < width ? x + 1 : width - 1;
				let sum = 0;
				let cnt = 0;

				for ( let ny = y0; ny <= y1; ny ++ ) {

					const row = ny * width;

					for ( let nx = x0; nx <= x1; nx ++ ) {

						const np = row + nx;

						if ( curMask[ np ] !== 0 ) {

							sum += buf[ np * 4 ];
							cnt ++;

						}

					}

				}

				if ( cnt > 0 ) {

					const v = ( sum / cnt ) | 0;
					const o = p * 4;
					scratch[ o ] = v;
					scratch[ o + 1 ] = v;
					scratch[ o + 2 ] = v;
					scratch[ o + 3 ] = 255;
					nextMask[ p ] = 1;
					changed = true;

				}

			}

		}

		buf.set( scratch );
		curMask.set( nextMask );
		if ( ! changed ) break;

	}

}

/**
 * Bakes a UV-space geometric curvature/edge-convexity RGBA map (`128` = flat, `> 128` = convex ridge/edge,
 * `< 128` = concave crease) by spatially welding vertices and rasterizing mean curvature into UV space.
 *
 * @private
 * @param {BufferGeometry} geometry - Input mesh geometry.
 * @param {number} width - Texture width.
 * @param {number} height - Texture height.
 * @param {number} [dilationPx=4] - UV seam gutter dilation passes.
 * @return {Uint8Array} Grayscale RGBA curvature map buffer.
 */
function _bakeGeometryCurvatureRGBA( geometry, width, height, dilationPx = 4 ) {

	const totalPx = width * height;
	const curvRGBA = new Uint8Array( totalPx * 4 );

	for ( let i = 0; i < totalPx; i ++ ) {

		const o = i * 4;
		curvRGBA[ o ] = 128;
		curvRGBA[ o + 1 ] = 128;
		curvRGBA[ o + 2 ] = 128;
		curvRGBA[ o + 3 ] = 255;

	}

	const posAttr = geometry.getAttribute( 'position' );
	const uvAttr = geometry.getAttribute( 'uv' );
	if ( ! posAttr || ! uvAttr || posAttr.count === 0 ) return curvRGBA;

	if ( ! geometry.getAttribute( 'normal' ) ) {

		geometry.computeVertexNormals();

	}

	const normAttr = geometry.getAttribute( 'normal' );
	const vertCount = posAttr.count;
	const idxAttr = geometry.index;
	const triCount = idxAttr ? ( ( idxAttr.count / 3 ) | 0 ) : ( ( vertCount / 3 ) | 0 );

	// 1. Spatially weld coincident vertices so hard-edged meshes (BoxGeometry, bevels) detect sharp ridges
	const weldMap = new Map();
	const vertToWeld = new Int32Array( vertCount );
	const weldPosX = [];
	const weldPosY = [];
	const weldPosZ = [];
	const weldNormX = [];
	const weldNormY = [];
	const weldNormZ = [];
	const nbrSumX = [];
	const nbrSumY = [];
	const nbrSumZ = [];
	const nbrCount = [];

	for ( let i = 0; i < vertCount; i ++ ) {

		const x = posAttr.getX( i );
		const y = posAttr.getY( i );
		const z = posAttr.getZ( i );
		const key = `${ Math.round( x * 1000 ) },${ Math.round( y * 1000 ) },${ Math.round( z * 1000 ) }`;

		let wid = weldMap.get( key );

		if ( wid === undefined ) {

			wid = weldPosX.length;
			weldMap.set( key, wid );
			weldPosX.push( x );
			weldPosY.push( y );
			weldPosZ.push( z );
			weldNormX.push( 0 );
			weldNormY.push( 0 );
			weldNormZ.push( 0 );
			nbrSumX.push( 0 );
			nbrSumY.push( 0 );
			nbrSumZ.push( 0 );
			nbrCount.push( 0 );

		}

		vertToWeld[ i ] = wid;
		weldNormX[ wid ] += normAttr.getX( i );
		weldNormY[ wid ] += normAttr.getY( i );
		weldNormZ[ wid ] += normAttr.getZ( i );

	}

	const weldCount = weldPosX.length;

	for ( let w = 0; w < weldCount; w ++ ) {

		const nx = weldNormX[ w ];
		const ny = weldNormY[ w ];
		const nz = weldNormZ[ w ];
		const len = Math.sqrt( nx * nx + ny * ny + nz * nz );

		if ( len > 1e-6 ) {

			weldNormX[ w ] = nx / len;
			weldNormY[ w ] = ny / len;
			weldNormZ[ w ] = nz / len;

		} else {

			weldNormX[ w ] = 0;
			weldNormY[ w ] = 1;
			weldNormZ[ w ] = 0;

		}

	}

	// Accumulate 1-ring neighbor positions + edge-length scale
	let edgeLenSum = 0;
	let edgeLenCnt = 0;

	for ( let t = 0; t < triCount; t ++ ) {

		const i0 = idxAttr ? idxAttr.getX( t * 3 ) : t * 3;
		const i1 = idxAttr ? idxAttr.getX( t * 3 + 1 ) : t * 3 + 1;
		const i2 = idxAttr ? idxAttr.getX( t * 3 + 2 ) : t * 3 + 2;

		const w0 = vertToWeld[ i0 ];
		const w1 = vertToWeld[ i1 ];
		const w2 = vertToWeld[ i2 ];

		const pairs = [[ w0, w1 ], [ w1, w2 ], [ w2, w0 ]];

		for ( let e = 0; e < 3; e ++ ) {

			const a = pairs[ e ][ 0 ];
			const b = pairs[ e ][ 1 ];
			if ( a === b ) continue;

			const dx = weldPosX[ b ] - weldPosX[ a ];
			const dy = weldPosY[ b ] - weldPosY[ a ];
			const dz = weldPosZ[ b ] - weldPosZ[ a ];
			edgeLenSum += Math.sqrt( dx * dx + dy * dy + dz * dz );
			edgeLenCnt ++;

			nbrSumX[ a ] += weldPosX[ b ];
			nbrSumY[ a ] += weldPosY[ b ];
			nbrSumZ[ a ] += weldPosZ[ b ];
			nbrCount[ a ] ++;

			nbrSumX[ b ] += weldPosX[ a ];
			nbrSumY[ b ] += weldPosY[ a ];
			nbrSumZ[ b ] += weldPosZ[ a ];
			nbrCount[ b ] ++;

		}

	}

	const avgEdge = edgeLenCnt > 0 ? Math.max( 1e-4, edgeLenSum / edgeLenCnt ) : 1.0;
	const invScale = 1.0 / avgEdge;
	const vertCurv = new Float32Array( vertCount );
	const vertSign = new Float32Array( vertCount );

	for ( let i = 0; i < vertCount; i ++ ) {

		const wid = vertToWeld[ i ];
		const cnt = nbrCount[ wid ];
		let signedCurv = 0.0;

		if ( cnt > 0 ) {

			const mx = nbrSumX[ wid ] / cnt;
			const my = nbrSumY[ wid ] / cnt;
			const mz = nbrSumZ[ wid ] / cnt;
			const lx = weldPosX[ wid ] - mx;
			const ly = weldPosY[ wid ] - my;
			const lz = weldPosZ[ wid ] - mz;
			// Positive when vertex protrudes outward along average normal (convex ridge/corner)
			signedCurv = ( lx * weldNormX[ wid ] + ly * weldNormY[ wid ] + lz * weldNormZ[ wid ] ) * invScale;

		}

		vertSign[ i ] = signedCurv >= 0.0 ? 1.0 : - 1.0;

		// Only apply smooth Laplacian curvature when face normal aligns with welded smooth normal;
		// hard-edged creases are evaluated per-texel via interpolated welded normal vs face normal
		const fnDot = normAttr.getX( i ) * weldNormX[ wid ] + normAttr.getY( i ) * weldNormY[ wid ] + normAttr.getZ( i ) * weldNormZ[ wid ];
		const smoothWeight = _smoothstep( 0.72, 0.96, fnDot );
		vertCurv[ i ] = _clamp( 0.5 + signedCurv * 0.9 * smoothWeight, 0.0, 1.0 );

	}

	// 2. Rasterize per-vertex curvature + per-texel hard-edge bevel divergence onto the 2D UV map
	const mask = new Uint8Array( totalPx );
	let covered = 0;

	for ( let t = 0; t < triCount; t ++ ) {

		const i0 = idxAttr ? idxAttr.getX( t * 3 ) : t * 3;
		const i1 = idxAttr ? idxAttr.getX( t * 3 + 1 ) : t * 3 + 1;
		const i2 = idxAttr ? idxAttr.getX( t * 3 + 2 ) : t * 3 + 2;

		const u0 = uvAttr.getX( i0 ) * width;
		const v0 = uvAttr.getY( i0 ) * height;
		const u1 = uvAttr.getX( i1 ) * width;
		const v1 = uvAttr.getY( i1 ) * height;
		const u2 = uvAttr.getX( i2 ) * width;
		const v2 = uvAttr.getY( i2 ) * height;

		const area = ( u1 - u0 ) * ( v2 - v0 ) - ( u2 - u0 ) * ( v1 - v0 );
		if ( Math.abs( area ) < 1e-6 ) continue;
		const invArea = 1.0 / area;

		const minX = Math.max( 0, Math.floor( Math.min( u0, u1, u2 ) ) );
		const maxX = Math.min( width - 1, Math.ceil( Math.max( u0, u1, u2 ) ) );
		const minY = Math.max( 0, Math.floor( Math.min( v0, v1, v2 ) ) );
		const maxY = Math.min( height - 1, Math.ceil( Math.max( v0, v1, v2 ) ) );

		const c0 = vertCurv[ i0 ];
		const c1 = vertCurv[ i1 ];
		const c2 = vertCurv[ i2 ];
		const s0 = vertSign[ i0 ];
		const s1 = vertSign[ i1 ];
		const s2 = vertSign[ i2 ];

		const wid0 = vertToWeld[ i0 ];
		const wid1 = vertToWeld[ i1 ];
		const wid2 = vertToWeld[ i2 ];

		const fnx0 = normAttr.getX( i0 );
		const fny0 = normAttr.getY( i0 );
		const fnz0 = normAttr.getZ( i0 );
		const fnx1 = normAttr.getX( i1 );
		const fny1 = normAttr.getY( i1 );
		const fnz1 = normAttr.getZ( i1 );
		const fnx2 = normAttr.getX( i2 );
		const fny2 = normAttr.getY( i2 );
		const fnz2 = normAttr.getZ( i2 );

		for ( let py = minY; py <= maxY; py ++ ) {

			const cy = py + 0.5;

			for ( let px = minX; px <= maxX; px ++ ) {

				const pIdx = py * width + px;
				if ( mask[ pIdx ] !== 0 ) continue;

				const cx = px + 0.5;
				const w0 = ( ( u1 - cx ) * ( v2 - cy ) - ( u2 - cx ) * ( v1 - cy ) ) * invArea;
				const w1 = ( ( u2 - cx ) * ( v0 - cy ) - ( u0 - cx ) * ( v2 - cy ) ) * invArea;
				const w2 = 1.0 - w0 - w1;
				if ( w0 < - 1e-4 || w1 < - 1e-4 || w2 < - 1e-4 ) continue;

				mask[ pIdx ] = 1;
				covered ++;

				// Per-texel hard-edge convexity: fades smoothly to 0 at flat face centers, peaks at sharp edges/corners
				const wnx = w0 * weldNormX[ wid0 ] + w1 * weldNormX[ wid1 ] + w2 * weldNormX[ wid2 ];
				const wny = w0 * weldNormY[ wid0 ] + w1 * weldNormY[ wid1 ] + w2 * weldNormY[ wid2 ];
				const wnz = w0 * weldNormZ[ wid0 ] + w1 * weldNormZ[ wid1 ] + w2 * weldNormZ[ wid2 ];
				const wnLen = Math.sqrt( wnx * wnx + wny * wny + wnz * wnz );

				const fnx = w0 * fnx0 + w1 * fnx1 + w2 * fnx2;
				const fny = w0 * fny0 + w1 * fny1 + w2 * fny2;
				const fnz = w0 * fnz0 + w1 * fnz1 + w2 * fnz2;
				const fnLen = Math.sqrt( fnx * fnx + fny * fny + fnz * fnz );

				let hardCrease = 0.0;

				if ( wnLen > 1e-5 && fnLen > 1e-5 ) {

					const dot = ( wnx * fnx + wny * fny + wnz * fnz ) / ( wnLen * fnLen );
					const sign = ( w0 * s0 + w1 * s1 + w2 * s2 ) >= 0.0 ? 1.0 : - 1.0;
					hardCrease = _smoothstep( 0.06, 0.32, Math.max( 0.0, 1.0 - dot ) ) * 0.48 * sign;

				}

				const curvVal = _clamp( w0 * c0 + w1 * c1 + w2 * c2 + hardCrease, 0.0, 1.0 );
				const val = ( curvVal * 255.0 + 0.5 ) | 0;
				const o = pIdx * 4;
				curvRGBA[ o ] = val;
				curvRGBA[ o + 1 ] = val;
				curvRGBA[ o + 2 ] = val;
				curvRGBA[ o + 3 ] = 255;

			}

		}

	}

	const dilate = Math.min( 32, Math.max( 0, dilationPx | 0 ) );

	if ( dilate > 0 && covered > 0 ) {

		_dilateMaskRGBA( curvRGBA, mask, width, height, dilate );

	}

	return curvRGBA;

}

/**
 * Bakes a 4-map Substance Painter–style Smart Material PBR texture set (`albedo`, `rough`, `metal`,
 * and channel-packed `orm`) driven by optional baked AO + Curvature maps and procedural weathering.
 *
 * Dispatches automatically to Rust/WASM (`RustyWasm.wasmBakeSmartMaterialMaps`) when available,
 * with a bit/numerically equivalent pure-JS fallback (`<= 2` max byte delta).
 *
 * @param {(Object|string)} [options={}] - Smart Material bake options or preset key string.
 * @param {(string|Object)} [options.preset='PAINTED_CHIPPED_METAL'] - Key in {@link SMART_MATERIAL_PRESETS} or custom preset object.
 * @param {Object} [options.overrides] - Layer parameter overrides (`baseRGB`, `baseRough`, `baseMetal`, `edgeRGB`, `edgeRough`, `edgeMetal`, `edgeStrength`, `dirtRGB`, `dirtRough`, `dirtStrength`, `rustRGB`, `rustStrength`, `noiseScale`).
 * @param {number} [options.width=256] - Output texture width in pixels.
 * @param {number} [options.height=256] - Output texture height in pixels.
 * @param {number} [options.size] - Shorthand square dimension when `width`/`height` are omitted.
 * @param {?(Uint8Array|Uint8ClampedArray|DataTexture)} [options.aoRGBA=null] - Optional baked AO RGBA buffer or `DataTexture`.
 * @param {?(Uint8Array|Uint8ClampedArray|DataTexture)} [options.curvatureRGBA=null] - Optional baked curvature RGBA buffer or `DataTexture`.
 * @param {number} [options.seed=42] - Deterministic noise seed.
 * @param {boolean} [options.useWasm=true] - Allow Rust/WASM acceleration when available.
 * @return {{
 *   albedoRGBA: Uint8Array,
 *   roughRGBA: Uint8Array,
 *   metalRGBA: Uint8Array,
 *   ormRGBA: Uint8Array,
 *   albedoTexture: DataTexture,
 *   roughTexture: DataTexture,
 *   metalTexture: DataTexture,
 *   ormTexture: DataTexture,
 *   width: number,
 *   height: number,
 *   preset: string,
 *   backend: ('wasm'|'js'),
 *   dispose: Function
 * }} Baked 4-map Smart Material bundle.
 */
export function bakeSmartMaterialMaps( options = {} ) {

	const opts = typeof options === 'string' ? { preset: options } : ( options || {} );
	const { key: presetKey, config: presetConfig } = _resolvePreset( opts.preset );

	const width = Math.max( 1, Math.floor( opts.width !== undefined ? opts.width : ( opts.size !== undefined ? opts.size : 256 ) ) );
	const height = Math.max( 1, Math.floor( opts.height !== undefined ? opts.height : ( opts.size !== undefined ? opts.size : 256 ) ) );
	const seed = ( opts.seed !== undefined ? opts.seed : 42 ) >>> 0;
	const allowWasm = opts.useWasm !== false;

	const requiredBytes = width * height * 4;
	const aoBuf = _extractRGBA( opts.aoRGBA, requiredBytes );
	const curvBuf = _extractRGBA( opts.curvatureRGBA, requiredBytes );

	// Support overrides nested in `opts.overrides` as well as flat convenience overrides on `opts`
	const mergedOverrides = Object.assign( {}, opts, opts.overrides || {} );
	const params21 = _packParams21( presetConfig, mergedOverrides );

	let res = null;
	let backend = 'js';

	const bridge = allowWasm ? getSmartMaterialWasmBridge() : null;

	if ( bridge ) {

		res = bridge( width, height, aoBuf, curvBuf, params21, seed );

		if ( res && res.albedoRGBA && res.roughRGBA && res.metalRGBA && res.ormRGBA ) {

			backend = 'wasm';

		} else {

			res = null;

		}

	}

	if ( ! res ) {

		res = _jsBakeSmartMaterialMaps( width, height, aoBuf, curvBuf, params21, seed );
		backend = 'js';

	}

	const albedoTexture = _createMapTexture( res.albedoRGBA, width, height, true );
	const roughTexture = _createMapTexture( res.roughRGBA, width, height, false );
	const metalTexture = _createMapTexture( res.metalRGBA, width, height, false );
	const ormTexture = _createMapTexture( res.ormRGBA, width, height, false );

	return {
		albedoRGBA: res.albedoRGBA,
		roughRGBA: res.roughRGBA,
		metalRGBA: res.metalRGBA,
		ormRGBA: res.ormRGBA,
		albedoTexture,
		roughTexture,
		metalTexture,
		ormTexture,
		width,
		height,
		preset: presetKey,
		backend,
		dispose() {

			albedoTexture.dispose();
			roughTexture.dispose();
			metalTexture.dispose();
			ormTexture.dispose();

		}
	};

}

/**
 * Auto-bakes raytraced AO + geometric Curvature for `mesh.geometry` (unless already provided),
 * bakes a 4-map Smart Material PBR texture set, and binds a clean `MeshStandardMaterial`
 * (`map`, `roughnessMap`, `metalnessMap`, `aoMap`) directly onto `mesh`.
 *
 * @param {Mesh} mesh - Target Three.js `Mesh` with a `BufferGeometry`.
 * @param {(string|Object)} [presetName='PAINTED_CHIPPED_METAL'] - Preset key in {@link SMART_MATERIAL_PRESETS} or custom config.
 * @param {Object} [options={}] - Smart Material & optional mesh-bake configuration.
 * @param {number} [options.width=256] - Texture width in pixels.
 * @param {number} [options.height=256] - Texture height in pixels.
 * @param {number} [options.size] - Shorthand square texture dimension.
 * @param {boolean} [options.bakeMesh=true] - Auto-bake raytraced AO & geometric Curvature when buffers are omitted.
 * @param {number} [options.samples=16] - Raytraced hemisphere AO samples per UV texel.
 * @param {number} [options.maxDistance=1.0] - Raytraced AO max occlusion distance.
 * @param {number} [options.bias=0.002] - Ray origin offset bias.
 * @param {number} [options.dilation=4] - UV seam gutter dilation passes.
 * @param {number} [options.aoMapIntensity=1.0] - Material `aoMapIntensity`.
 * @param {Object} [options.overrides] - Smart Material parameter overrides.
 * @param {?(Uint8Array|Uint8ClampedArray|DataTexture)} [options.aoRGBA=null] - Pre-baked AO buffer to skip AO baking.
 * @param {?(Uint8Array|Uint8ClampedArray|DataTexture)} [options.curvatureRGBA=null] - Pre-baked curvature buffer to skip curvature baking.
 * @param {number} [options.seed=42] - Deterministic noise seed.
 * @param {boolean} [options.useWasm=true] - Allow Rust/WASM acceleration.
 * @return {{ material: MeshStandardMaterial, baked: Object, dispose: Function }} Bound PBR material, baked maps, and cleanup handle.
 */
export function applySmartMaterialToMesh( mesh, presetName = 'PAINTED_CHIPPED_METAL', options = {} ) {

	if ( ! mesh || ! mesh.geometry || ! mesh.geometry.isBufferGeometry ) {

		throw new Error( 'applySmartMaterialToMesh: A Three.js Mesh with a BufferGeometry is required.' );

	}

	let resolvedPreset = presetName;
	let opts = options || {};

	if ( typeof presetName === 'object' && presetName !== null && presetName.baseRGB === undefined && options === undefined ) {

		opts = presetName;
		resolvedPreset = opts.preset || 'PAINTED_CHIPPED_METAL';

	}

	const width = Math.max( 8, Math.floor( opts.width !== undefined ? opts.width : ( opts.size !== undefined ? opts.size : 256 ) ) );
	const height = Math.max( 8, Math.floor( opts.height !== undefined ? opts.height : ( opts.size !== undefined ? opts.size : 256 ) ) );
	const shouldBakeMesh = opts.bakeMesh !== false;
	const dilation = opts.dilation !== undefined ? opts.dilation : 4;

	_ensureGeometryUVs( mesh.geometry );

	let aoRGBA = opts.aoRGBA || null;
	let curvatureRGBA = opts.curvatureRGBA || null;

	if ( shouldBakeMesh && ! aoRGBA ) {

		const meshMaps = bakeMeshMaps( mesh.geometry, {
			width,
			height,
			samples: opts.samples !== undefined ? opts.samples : 16,
			maxDistance: opts.maxDistance !== undefined ? opts.maxDistance : 1.0,
			bias: opts.bias !== undefined ? opts.bias : 0.002,
			dilation,
			bakeThickness: false,
			useWasm: opts.useWasm !== false
		} );
		aoRGBA = meshMaps.buffers.aoRGBA;
		meshMaps.dispose();

	}

	if ( shouldBakeMesh && ! curvatureRGBA ) {

		curvatureRGBA = _bakeGeometryCurvatureRGBA( mesh.geometry, width, height, dilation );

	}

	const baked = bakeSmartMaterialMaps( Object.assign( {}, opts, {
		preset: resolvedPreset,
		width,
		height,
		aoRGBA,
		curvatureRGBA
	} ) );

	const matParams = {
		map: baked.albedoTexture,
		roughnessMap: baked.roughTexture,
		metalnessMap: baked.metalTexture,
		aoMap: baked.ormTexture,
		aoMapIntensity: opts.aoMapIntensity !== undefined ? opts.aoMapIntensity : 1.0,
		roughness: 1.0,
		metalness: 1.0
	};

	if ( opts.side !== undefined ) matParams.side = opts.side;
	if ( opts.envMapIntensity !== undefined ) matParams.envMapIntensity = opts.envMapIntensity;
	if ( opts.flatShading !== undefined ) matParams.flatShading = Boolean( opts.flatShading );

	const material = new MeshStandardMaterial( matParams );
	mesh.material = material;

	return {
		material,
		baked,
		dispose() {

			material.dispose();
			baked.dispose();

		}
	};

}
