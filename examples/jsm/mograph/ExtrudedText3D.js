/**
 * Solid beveled 3D extruded cinema typography extending `Group` for Rusty3JS v0.8.0.
 *
 * Builds genuine watertight 3D beveled `ExtrudeGeometry` letter meshes from a zero-asset
 * geometric cinema vector glyph outline table covering `A–Z`, `0–9`, and `! ? . - : + /`,
 * complete with true `Path` inner holes (`A, B, D, O, P, Q, R, 0, 4, 6, 8, 9`), 6 studio PBR
 * material presets, and 5 pure-time deterministic animations (`STATIC`, `SPRING_POP`, `WAVE`,
 * `BEAT_BOUNCE`, `SHATTER_EXPLODE`).
 *
 * 100% WebGL + WebGPU safe — imports strictly from `'three'`.
 *
 * @module ExtrudedText3D
 */

import {
	ExtrudeGeometry,
	Group,
	Mesh,
	MeshPhysicalMaterial,
	MeshStandardMaterial,
	Path,
	Shape
} from 'three';

/**
 * Frozen catalog of 6 cinema-grade PBR material presets for {@link ExtrudedText3D}.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const TEXT_3D_MATERIALS = Object.freeze( {
	CHROME_GOLD: Object.freeze( {
		id: 'CHROME_GOLD',
		label: 'Chrome Gold',
		physical: true,
		color: 0xf4c44e,
		metalness: 0.96,
		roughness: 0.16,
		emissive: 0x332004,
		emissiveIntensity: 0.12,
		clearcoat: 0.65,
		clearcoatRoughness: 0.12
	} ),
	BRUSHED_STEEL: Object.freeze( {
		id: 'BRUSHED_STEEL',
		label: 'Brushed Steel',
		physical: true,
		color: 0xc8d2dc,
		metalness: 0.92,
		roughness: 0.28,
		emissive: 0x0b1018,
		emissiveIntensity: 0.08,
		clearcoat: 0.25,
		clearcoatRoughness: 0.32
	} ),
	NEON_EMISSIVE: Object.freeze( {
		id: 'NEON_EMISSIVE',
		label: 'Neon Emissive',
		physical: false,
		color: 0x38f2ff,
		metalness: 0.15,
		roughness: 0.22,
		emissive: 0x00e5ff,
		emissiveIntensity: 2.2
	} ),
	STONE_MONOLITH: Object.freeze( {
		id: 'STONE_MONOLITH',
		label: 'Stone Monolith',
		physical: false,
		color: 0x5c6066,
		metalness: 0.05,
		roughness: 0.88,
		emissive: 0x000000,
		emissiveIntensity: 0.0
	} ),
	FROSTED_CRYSTAL: Object.freeze( {
		id: 'FROSTED_CRYSTAL',
		label: 'Frosted Crystal',
		physical: true,
		color: 0xdff6ff,
		metalness: 0.05,
		roughness: 0.22,
		emissive: 0x1a4f78,
		emissiveIntensity: 0.18,
		transmission: 0.72,
		ior: 1.48,
		thickness: 0.45,
		clearcoat: 0.8,
		clearcoatRoughness: 0.15,
		transparent: true,
		opacity: 0.88
	} ),
	ANIME_CRIMSON: Object.freeze( {
		id: 'ANIME_CRIMSON',
		label: 'Anime Crimson',
		physical: true,
		color: 0xd91c36,
		metalness: 0.32,
		roughness: 0.24,
		emissive: 0x5c0814,
		emissiveIntensity: 0.42,
		clearcoat: 0.9,
		clearcoatRoughness: 0.1
	} )
} );

/**
 * Frozen catalog of pure-time deterministic animations for {@link ExtrudedText3D}.
 *
 * @constant
 * @type {Readonly<{ STATIC: string, SPRING_POP: string, WAVE: string, BEAT_BOUNCE: string, SHATTER_EXPLODE: string }>}
 */
export const TEXT_3D_ANIMATIONS = Object.freeze( {
	STATIC: 'STATIC',
	SPRING_POP: 'SPRING_POP',
	WAVE: 'WAVE',
	BEAT_BOUNCE: 'BEAT_BOUNCE',
	SHATTER_EXPLODE: 'SHATTER_EXPLODE'
} );

const EPS_SCALE = 1e-4;
const SPACE_ADVANCE = 0.42;

/**
 * Geometric blocky/cinema vector glyph outline table in normalized `[0, 1]` height space.
 * Outer contours are strictly counter-clockwise (CCW) and inner holes are strictly clockwise (CW).
 *
 * @private
 */
const GLYPH_TABLE = {
	A: {
		width: 0.80,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.20, 0.00 ], [ 0.26, 0.22 ], [ 0.54, 0.22 ], [ 0.60, 0.00 ], [ 0.80, 0.00 ], [ 0.50, 1.00 ], [ 0.30, 1.00 ]],
				holes: [
					[[ 0.30, 0.40 ], [ 0.40, 0.74 ], [ 0.50, 0.40 ]]
				]
			}
		]
	},
	B: {
		width: 0.74,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.60, 0.00 ], [ 0.74, 0.12 ], [ 0.74, 0.38 ], [ 0.62, 0.50 ], [ 0.70, 0.60 ], [ 0.70, 0.88 ], [ 0.58, 1.00 ], [ 0.00, 1.00 ]],
				holes: [
					[[ 0.20, 0.17 ], [ 0.20, 0.41 ], [ 0.49, 0.41 ], [ 0.54, 0.35 ], [ 0.54, 0.23 ], [ 0.49, 0.17 ]],
					[[ 0.20, 0.59 ], [ 0.20, 0.83 ], [ 0.46, 0.83 ], [ 0.50, 0.78 ], [ 0.50, 0.64 ], [ 0.46, 0.59 ]]
				]
			}
		]
	},
	C: {
		width: 0.72,
		shapes: [
			{
				outer: [[ 0.14, 0.00 ], [ 0.60, 0.00 ], [ 0.72, 0.12 ], [ 0.72, 0.30 ], [ 0.52, 0.30 ], [ 0.52, 0.20 ], [ 0.24, 0.20 ], [ 0.20, 0.24 ], [ 0.20, 0.76 ], [ 0.24, 0.80 ], [ 0.52, 0.80 ], [ 0.52, 0.70 ], [ 0.72, 0.70 ], [ 0.72, 0.88 ], [ 0.60, 1.00 ], [ 0.14, 1.00 ], [ 0.00, 0.86 ], [ 0.00, 0.14 ]]
			}
		]
	},
	D: {
		width: 0.74,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.56, 0.00 ], [ 0.74, 0.18 ], [ 0.74, 0.82 ], [ 0.56, 1.00 ], [ 0.00, 1.00 ]],
				holes: [
					[[ 0.20, 0.20 ], [ 0.20, 0.80 ], [ 0.46, 0.80 ], [ 0.54, 0.72 ], [ 0.54, 0.28 ], [ 0.46, 0.20 ]]
				]
			}
		]
	},
	E: {
		width: 0.66,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.66, 0.00 ], [ 0.66, 0.20 ], [ 0.20, 0.20 ], [ 0.20, 0.41 ], [ 0.58, 0.41 ], [ 0.58, 0.59 ], [ 0.20, 0.59 ], [ 0.20, 0.80 ], [ 0.66, 0.80 ], [ 0.66, 1.00 ], [ 0.00, 1.00 ]]
			}
		]
	},
	F: {
		width: 0.64,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.20, 0.00 ], [ 0.20, 0.41 ], [ 0.56, 0.41 ], [ 0.56, 0.59 ], [ 0.20, 0.59 ], [ 0.20, 0.80 ], [ 0.64, 0.80 ], [ 0.64, 1.00 ], [ 0.00, 1.00 ]]
			}
		]
	},
	G: {
		width: 0.76,
		shapes: [
			{
				outer: [[ 0.14, 0.00 ], [ 0.62, 0.00 ], [ 0.76, 0.14 ], [ 0.76, 0.54 ], [ 0.38, 0.54 ], [ 0.38, 0.36 ], [ 0.56, 0.36 ], [ 0.56, 0.20 ], [ 0.24, 0.20 ], [ 0.20, 0.24 ], [ 0.20, 0.76 ], [ 0.24, 0.80 ], [ 0.54, 0.80 ], [ 0.54, 0.70 ], [ 0.74, 0.70 ], [ 0.74, 0.88 ], [ 0.62, 1.00 ], [ 0.14, 1.00 ], [ 0.00, 0.86 ], [ 0.00, 0.14 ]]
			}
		]
	},
	H: {
		width: 0.72,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.20, 0.00 ], [ 0.20, 0.41 ], [ 0.52, 0.41 ], [ 0.52, 0.00 ], [ 0.72, 0.00 ], [ 0.72, 1.00 ], [ 0.52, 1.00 ], [ 0.52, 0.59 ], [ 0.20, 0.59 ], [ 0.20, 1.00 ], [ 0.00, 1.00 ]]
			}
		]
	},
	I: {
		width: 0.46,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.46, 0.00 ], [ 0.46, 0.18 ], [ 0.33, 0.18 ], [ 0.33, 0.82 ], [ 0.46, 0.82 ], [ 0.46, 1.00 ], [ 0.00, 1.00 ], [ 0.00, 0.82 ], [ 0.13, 0.82 ], [ 0.13, 0.18 ], [ 0.00, 0.18 ]]
			}
		]
	},
	J: {
		width: 0.68,
		shapes: [
			{
				outer: [[ 0.14, 0.00 ], [ 0.54, 0.00 ], [ 0.68, 0.14 ], [ 0.68, 1.00 ], [ 0.48, 1.00 ], [ 0.48, 0.24 ], [ 0.44, 0.20 ], [ 0.24, 0.20 ], [ 0.20, 0.24 ], [ 0.20, 0.36 ], [ 0.00, 0.36 ], [ 0.00, 0.14 ]]
			}
		]
	},
	K: {
		width: 0.74,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.20, 0.00 ], [ 0.20, 0.40 ], [ 0.30, 0.50 ], [ 0.52, 0.00 ], [ 0.74, 0.00 ], [ 0.46, 0.56 ], [ 0.74, 1.00 ], [ 0.50, 1.00 ], [ 0.20, 0.58 ], [ 0.20, 1.00 ], [ 0.00, 1.00 ]]
			}
		]
	},
	L: {
		width: 0.64,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.64, 0.00 ], [ 0.64, 0.20 ], [ 0.20, 0.20 ], [ 0.20, 1.00 ], [ 0.00, 1.00 ]]
			}
		]
	},
	M: {
		width: 0.88,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.20, 0.00 ], [ 0.20, 0.62 ], [ 0.36, 0.28 ], [ 0.52, 0.28 ], [ 0.68, 0.62 ], [ 0.68, 0.00 ], [ 0.88, 0.00 ], [ 0.88, 1.00 ], [ 0.66, 1.00 ], [ 0.44, 0.54 ], [ 0.22, 1.00 ], [ 0.00, 1.00 ]]
			}
		]
	},
	N: {
		width: 0.76,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.20, 0.00 ], [ 0.20, 0.64 ], [ 0.54, 0.00 ], [ 0.76, 0.00 ], [ 0.76, 1.00 ], [ 0.56, 1.00 ], [ 0.56, 0.36 ], [ 0.22, 1.00 ], [ 0.00, 1.00 ]]
			}
		]
	},
	O: {
		width: 0.76,
		shapes: [
			{
				outer: [[ 0.16, 0.00 ], [ 0.60, 0.00 ], [ 0.76, 0.16 ], [ 0.76, 0.84 ], [ 0.60, 1.00 ], [ 0.16, 1.00 ], [ 0.00, 0.84 ], [ 0.00, 0.16 ]],
				holes: [
					[[ 0.24, 0.20 ], [ 0.20, 0.24 ], [ 0.20, 0.76 ], [ 0.24, 0.80 ], [ 0.52, 0.80 ], [ 0.56, 0.76 ], [ 0.56, 0.24 ], [ 0.52, 0.20 ]]
				]
			}
		]
	},
	P: {
		width: 0.72,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.20, 0.00 ], [ 0.20, 0.40 ], [ 0.58, 0.40 ], [ 0.72, 0.54 ], [ 0.72, 0.86 ], [ 0.58, 1.00 ], [ 0.00, 1.00 ]],
				holes: [
					[[ 0.20, 0.58 ], [ 0.20, 0.82 ], [ 0.48, 0.82 ], [ 0.52, 0.78 ], [ 0.52, 0.62 ], [ 0.48, 0.58 ]]
				]
			}
		]
	},
	Q: {
		width: 0.80,
		shapes: [
			{
				outer: [[ 0.16, 0.04 ], [ 0.52, 0.04 ], [ 0.62, 0.00 ], [ 0.80, 0.00 ], [ 0.68, 0.14 ], [ 0.76, 0.22 ], [ 0.76, 0.84 ], [ 0.60, 1.00 ], [ 0.16, 1.00 ], [ 0.00, 0.84 ], [ 0.00, 0.20 ]],
				holes: [
					[[ 0.24, 0.24 ], [ 0.20, 0.28 ], [ 0.20, 0.76 ], [ 0.24, 0.80 ], [ 0.52, 0.80 ], [ 0.56, 0.76 ], [ 0.56, 0.28 ], [ 0.52, 0.24 ]]
				]
			}
		]
	},
	R: {
		width: 0.74,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.20, 0.00 ], [ 0.20, 0.40 ], [ 0.36, 0.40 ], [ 0.54, 0.00 ], [ 0.74, 0.00 ], [ 0.55, 0.42 ], [ 0.72, 0.54 ], [ 0.72, 0.86 ], [ 0.58, 1.00 ], [ 0.00, 1.00 ]],
				holes: [
					[[ 0.20, 0.58 ], [ 0.20, 0.82 ], [ 0.48, 0.82 ], [ 0.52, 0.78 ], [ 0.52, 0.62 ], [ 0.48, 0.58 ]]
				]
			}
		]
	},
	S: {
		width: 0.72,
		shapes: [
			{
				outer: [[ 0.14, 0.00 ], [ 0.58, 0.00 ], [ 0.72, 0.14 ], [ 0.72, 0.45 ], [ 0.58, 0.59 ], [ 0.22, 0.59 ], [ 0.20, 0.61 ], [ 0.20, 0.78 ], [ 0.22, 0.80 ], [ 0.50, 0.80 ], [ 0.52, 0.78 ], [ 0.52, 0.71 ], [ 0.72, 0.71 ], [ 0.72, 0.86 ], [ 0.58, 1.00 ], [ 0.14, 1.00 ], [ 0.00, 0.86 ], [ 0.00, 0.55 ], [ 0.14, 0.41 ], [ 0.50, 0.41 ], [ 0.52, 0.39 ], [ 0.52, 0.22 ], [ 0.50, 0.20 ], [ 0.22, 0.20 ], [ 0.20, 0.22 ], [ 0.20, 0.29 ], [ 0.00, 0.29 ], [ 0.00, 0.14 ]]
			}
		]
	},
	T: {
		width: 0.74,
		shapes: [
			{
				outer: [[ 0.27, 0.00 ], [ 0.47, 0.00 ], [ 0.47, 0.80 ], [ 0.74, 0.80 ], [ 0.74, 1.00 ], [ 0.00, 1.00 ], [ 0.00, 0.80 ], [ 0.27, 0.80 ]]
			}
		]
	},
	U: {
		width: 0.74,
		shapes: [
			{
				outer: [[ 0.14, 0.00 ], [ 0.60, 0.00 ], [ 0.74, 0.14 ], [ 0.74, 1.00 ], [ 0.54, 1.00 ], [ 0.54, 0.24 ], [ 0.50, 0.20 ], [ 0.24, 0.20 ], [ 0.20, 0.24 ], [ 0.20, 1.00 ], [ 0.00, 1.00 ], [ 0.00, 0.14 ]]
			}
		]
	},
	V: {
		width: 0.78,
		shapes: [
			{
				outer: [[ 0.29, 0.00 ], [ 0.49, 0.00 ], [ 0.78, 1.00 ], [ 0.57, 1.00 ], [ 0.39, 0.30 ], [ 0.21, 1.00 ], [ 0.00, 1.00 ]]
			}
		]
	},
	W: {
		width: 0.94,
		shapes: [
			{
				outer: [[ 0.16, 0.00 ], [ 0.36, 0.00 ], [ 0.47, 0.44 ], [ 0.58, 0.00 ], [ 0.78, 0.00 ], [ 0.94, 1.00 ], [ 0.74, 1.00 ], [ 0.65, 0.34 ], [ 0.54, 0.74 ], [ 0.40, 0.74 ], [ 0.29, 0.34 ], [ 0.20, 1.00 ], [ 0.00, 1.00 ]]
			}
		]
	},
	X: {
		width: 0.76,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.22, 0.00 ], [ 0.38, 0.34 ], [ 0.54, 0.00 ], [ 0.76, 0.00 ], [ 0.50, 0.50 ], [ 0.76, 1.00 ], [ 0.54, 1.00 ], [ 0.38, 0.66 ], [ 0.22, 1.00 ], [ 0.00, 1.00 ], [ 0.26, 0.50 ]]
			}
		]
	},
	Y: {
		width: 0.76,
		shapes: [
			{
				outer: [[ 0.28, 0.00 ], [ 0.48, 0.00 ], [ 0.48, 0.44 ], [ 0.76, 1.00 ], [ 0.54, 1.00 ], [ 0.38, 0.64 ], [ 0.22, 1.00 ], [ 0.00, 1.00 ], [ 0.28, 0.44 ]]
			}
		]
	},
	Z: {
		width: 0.72,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.72, 0.00 ], [ 0.72, 0.20 ], [ 0.28, 0.20 ], [ 0.72, 0.80 ], [ 0.72, 1.00 ], [ 0.00, 1.00 ], [ 0.00, 0.80 ], [ 0.44, 0.80 ], [ 0.00, 0.20 ]]
			}
		]
	},
	'0': {
		width: 0.72,
		shapes: [
			{
				outer: [[ 0.14, 0.00 ], [ 0.58, 0.00 ], [ 0.72, 0.14 ], [ 0.72, 0.86 ], [ 0.58, 1.00 ], [ 0.14, 1.00 ], [ 0.00, 0.86 ], [ 0.00, 0.14 ]],
				holes: [
					[[ 0.24, 0.19 ], [ 0.20, 0.23 ], [ 0.20, 0.77 ], [ 0.24, 0.81 ], [ 0.48, 0.81 ], [ 0.52, 0.77 ], [ 0.52, 0.23 ], [ 0.48, 0.19 ]]
				]
			}
		]
	},
	'1': {
		width: 0.56,
		shapes: [
			{
				outer: [[ 0.04, 0.00 ], [ 0.54, 0.00 ], [ 0.54, 0.18 ], [ 0.39, 0.18 ], [ 0.39, 1.00 ], [ 0.20, 1.00 ], [ 0.02, 0.82 ], [ 0.14, 0.69 ], [ 0.19, 0.74 ], [ 0.19, 0.18 ], [ 0.04, 0.18 ]]
			}
		]
	},
	'2': {
		width: 0.72,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.72, 0.00 ], [ 0.72, 0.20 ], [ 0.28, 0.20 ], [ 0.72, 0.56 ], [ 0.72, 0.86 ], [ 0.58, 1.00 ], [ 0.14, 1.00 ], [ 0.00, 0.86 ], [ 0.00, 0.68 ], [ 0.20, 0.68 ], [ 0.20, 0.78 ], [ 0.22, 0.80 ], [ 0.50, 0.80 ], [ 0.52, 0.78 ], [ 0.52, 0.64 ], [ 0.00, 0.22 ]]
			}
		]
	},
	'3': {
		width: 0.72,
		shapes: [
			{
				outer: [[ 0.14, 0.00 ], [ 0.58, 0.00 ], [ 0.72, 0.14 ], [ 0.72, 0.40 ], [ 0.60, 0.50 ], [ 0.72, 0.60 ], [ 0.72, 0.86 ], [ 0.58, 1.00 ], [ 0.14, 1.00 ], [ 0.00, 0.86 ], [ 0.00, 0.70 ], [ 0.20, 0.70 ], [ 0.20, 0.78 ], [ 0.22, 0.80 ], [ 0.50, 0.80 ], [ 0.52, 0.78 ], [ 0.52, 0.60 ], [ 0.48, 0.59 ], [ 0.28, 0.59 ], [ 0.28, 0.41 ], [ 0.48, 0.41 ], [ 0.52, 0.40 ], [ 0.52, 0.22 ], [ 0.50, 0.20 ], [ 0.22, 0.20 ], [ 0.20, 0.22 ], [ 0.20, 0.30 ], [ 0.00, 0.30 ], [ 0.00, 0.14 ]]
			}
		]
	},
	'4': {
		width: 0.76,
		shapes: [
			{
				outer: [[ 0.44, 0.00 ], [ 0.64, 0.00 ], [ 0.64, 0.20 ], [ 0.76, 0.20 ], [ 0.76, 0.38 ], [ 0.64, 0.38 ], [ 0.64, 1.00 ], [ 0.42, 1.00 ], [ 0.00, 0.36 ], [ 0.00, 0.20 ], [ 0.44, 0.20 ]],
				holes: [
					[[ 0.23, 0.39 ], [ 0.44, 0.71 ], [ 0.44, 0.39 ]]
				]
			}
		]
	},
	'5': {
		width: 0.72,
		shapes: [
			{
				outer: [[ 0.14, 0.00 ], [ 0.58, 0.00 ], [ 0.72, 0.14 ], [ 0.72, 0.50 ], [ 0.58, 0.64 ], [ 0.20, 0.64 ], [ 0.20, 0.80 ], [ 0.68, 0.80 ], [ 0.68, 1.00 ], [ 0.00, 1.00 ], [ 0.00, 0.46 ], [ 0.50, 0.46 ], [ 0.52, 0.44 ], [ 0.52, 0.22 ], [ 0.50, 0.20 ], [ 0.22, 0.20 ], [ 0.20, 0.22 ], [ 0.20, 0.30 ], [ 0.00, 0.30 ], [ 0.00, 0.14 ]]
			}
		]
	},
	'6': {
		width: 0.72,
		shapes: [
			{
				outer: [[ 0.14, 0.00 ], [ 0.58, 0.00 ], [ 0.72, 0.14 ], [ 0.72, 0.48 ], [ 0.58, 0.62 ], [ 0.20, 0.62 ], [ 0.20, 0.78 ], [ 0.22, 0.80 ], [ 0.50, 0.80 ], [ 0.52, 0.78 ], [ 0.52, 0.72 ], [ 0.72, 0.72 ], [ 0.72, 0.86 ], [ 0.58, 1.00 ], [ 0.14, 1.00 ], [ 0.00, 0.86 ], [ 0.00, 0.14 ]],
				holes: [
					[[ 0.23, 0.18 ], [ 0.20, 0.21 ], [ 0.20, 0.41 ], [ 0.23, 0.44 ], [ 0.49, 0.44 ], [ 0.52, 0.41 ], [ 0.52, 0.21 ], [ 0.49, 0.18 ]]
				]
			}
		]
	},
	'7': {
		width: 0.70,
		shapes: [
			{
				outer: [[ 0.16, 0.00 ], [ 0.38, 0.00 ], [ 0.70, 0.82 ], [ 0.70, 1.00 ], [ 0.00, 1.00 ], [ 0.00, 0.80 ], [ 0.48, 0.80 ]]
			}
		]
	},
	'8': {
		width: 0.74,
		shapes: [
			{
				outer: [[ 0.14, 0.00 ], [ 0.60, 0.00 ], [ 0.74, 0.14 ], [ 0.74, 0.39 ], [ 0.66, 0.50 ], [ 0.74, 0.61 ], [ 0.74, 0.86 ], [ 0.60, 1.00 ], [ 0.14, 1.00 ], [ 0.00, 0.86 ], [ 0.00, 0.61 ], [ 0.08, 0.50 ], [ 0.00, 0.39 ], [ 0.00, 0.14 ]],
				holes: [
					[[ 0.23, 0.17 ], [ 0.20, 0.20 ], [ 0.20, 0.38 ], [ 0.23, 0.41 ], [ 0.51, 0.41 ], [ 0.54, 0.38 ], [ 0.54, 0.20 ], [ 0.51, 0.17 ]],
					[[ 0.23, 0.59 ], [ 0.20, 0.62 ], [ 0.20, 0.80 ], [ 0.23, 0.83 ], [ 0.51, 0.83 ], [ 0.54, 0.80 ], [ 0.54, 0.62 ], [ 0.51, 0.59 ]]
				]
			}
		]
	},
	'9': {
		width: 0.72,
		shapes: [
			{
				outer: [[ 0.14, 0.00 ], [ 0.58, 0.00 ], [ 0.72, 0.14 ], [ 0.72, 0.86 ], [ 0.58, 1.00 ], [ 0.14, 1.00 ], [ 0.00, 0.86 ], [ 0.00, 0.52 ], [ 0.14, 0.38 ], [ 0.52, 0.38 ], [ 0.52, 0.22 ], [ 0.50, 0.20 ], [ 0.22, 0.20 ], [ 0.20, 0.22 ], [ 0.20, 0.28 ], [ 0.00, 0.28 ], [ 0.00, 0.14 ]],
				holes: [
					[[ 0.23, 0.56 ], [ 0.20, 0.59 ], [ 0.20, 0.79 ], [ 0.23, 0.82 ], [ 0.49, 0.82 ], [ 0.52, 0.79 ], [ 0.52, 0.59 ], [ 0.49, 0.56 ]]
				]
			}
		]
	},
	'!': {
		width: 0.26,
		shapes: [
			{
				outer: [[ 0.03, 0.00 ], [ 0.23, 0.00 ], [ 0.23, 0.20 ], [ 0.03, 0.20 ]]
			},
			{
				outer: [[ 0.04, 0.32 ], [ 0.22, 0.32 ], [ 0.25, 1.00 ], [ 0.01, 1.00 ]]
			}
		]
	},
	'?': {
		width: 0.68,
		shapes: [
			{
				outer: [[ 0.24, 0.00 ], [ 0.44, 0.00 ], [ 0.44, 0.20 ], [ 0.24, 0.20 ]]
			},
			{
				outer: [[ 0.24, 0.32 ], [ 0.44, 0.32 ], [ 0.44, 0.44 ], [ 0.68, 0.60 ], [ 0.68, 0.86 ], [ 0.54, 1.00 ], [ 0.14, 1.00 ], [ 0.00, 0.86 ], [ 0.00, 0.70 ], [ 0.20, 0.70 ], [ 0.20, 0.78 ], [ 0.22, 0.80 ], [ 0.46, 0.80 ], [ 0.48, 0.78 ], [ 0.48, 0.66 ], [ 0.24, 0.50 ]]
			}
		]
	},
	'.': {
		width: 0.24,
		shapes: [
			{
				outer: [[ 0.02, 0.00 ], [ 0.22, 0.00 ], [ 0.22, 0.20 ], [ 0.02, 0.20 ]]
			}
		]
	},
	'-': {
		width: 0.52,
		shapes: [
			{
				outer: [[ 0.02, 0.41 ], [ 0.50, 0.41 ], [ 0.50, 0.59 ], [ 0.02, 0.59 ]]
			}
		]
	},
	':': {
		width: 0.24,
		shapes: [
			{
				outer: [[ 0.02, 0.14 ], [ 0.22, 0.14 ], [ 0.22, 0.34 ], [ 0.02, 0.34 ]]
			},
			{
				outer: [[ 0.02, 0.60 ], [ 0.22, 0.60 ], [ 0.22, 0.80 ], [ 0.02, 0.80 ]]
			}
		]
	},
	'+': {
		width: 0.64,
		shapes: [
			{
				outer: [[ 0.23, 0.18 ], [ 0.41, 0.18 ], [ 0.41, 0.41 ], [ 0.64, 0.41 ], [ 0.64, 0.59 ], [ 0.41, 0.59 ], [ 0.41, 0.82 ], [ 0.23, 0.82 ], [ 0.23, 0.59 ], [ 0.00, 0.59 ], [ 0.00, 0.41 ], [ 0.23, 0.41 ]]
			}
		]
	},
	'/': {
		width: 0.56,
		shapes: [
			{
				outer: [[ 0.00, 0.00 ], [ 0.20, 0.00 ], [ 0.56, 1.00 ], [ 0.36, 1.00 ]]
			}
		]
	}
};

const FALLBACK_GLYPH = {
	width: 0.64,
	shapes: [
		{
			outer: [[ 0.00, 0.00 ], [ 0.64, 0.00 ], [ 0.64, 1.00 ], [ 0.00, 1.00 ]],
			holes: [
				[[ 0.18, 0.18 ], [ 0.18, 0.82 ], [ 0.46, 0.82 ], [ 0.46, 0.18 ]]
			]
		}
	]
};

/**
 * Deterministic 32-bit hash helper for shatter trajectory & tumble spin vectors.
 *
 * @private
 * @param {number} n - Integer seed.
 * @return {number} Deterministic float in `[0, 1)`.
 */
function _hash01( n ) {

	let x = ( n | 0 ) ^ 0x9e3779b9;
	x = Math.imul( x ^ ( x >>> 16 ), 0x85ebca6b );
	x = Math.imul( x ^ ( x >>> 13 ), 0xc2b2ae35 );
	return ( ( x ^ ( x >>> 16 ) ) >>> 0 ) / 4294967296;

}

/**
 * Resolves a character to its uppercase glyph definition from {@link GLYPH_TABLE}.
 *
 * @private
 * @param {string} char - Input character.
 * @return {{ key: string, def: Object }} Resolved glyph key and definition.
 */
function _lookupGlyph( char ) {

	const key = typeof char === 'string' && char.length > 0 ? char.charAt( 0 ).toUpperCase() : '?';

	if ( Object.prototype.hasOwnProperty.call( GLYPH_TABLE, key ) ) {

		return { key, def: GLYPH_TABLE[ key ] };

	}

	return { key, def: FALLBACK_GLYPH };

}

/**
 * Converts a 2D polygon point list into a Three.js `Shape` or `Path` scaled by `size`.
 *
 * @private
 * @param {Array<Array<number>>} points - 2D vertex list.
 * @param {number} size - Uniform scale factor.
 * @param {boolean} isHole - Whether to build a `Path` hole (`true`) or outer `Shape` (`false`).
 * @return {Shape|Path} Closed polygon contour.
 */
function _pointsToContour( points, size, isHole ) {

	const contour = isHole ? new Path() : new Shape();
	contour.moveTo( points[ 0 ][ 0 ] * size, points[ 0 ][ 1 ] * size );

	for ( let i = 1; i < points.length; i ++ ) {

		contour.lineTo( points[ i ][ 0 ] * size, points[ i ][ 1 ] * size );

	}

	contour.closePath();
	return contour;

}

/**
 * Resolves a preset name or preset descriptor object against {@link TEXT_3D_MATERIALS}.
 *
 * @private
 * @param {string|Object|undefined} preset - Preset key or preset object.
 * @return {Object} Frozen preset specification.
 */
function _resolveMaterialPreset( preset ) {

	if ( typeof preset === 'string' && Object.prototype.hasOwnProperty.call( TEXT_3D_MATERIALS, preset ) ) {

		return TEXT_3D_MATERIALS[ preset ];

	}

	if ( preset && typeof preset === 'object' && typeof preset.id === 'string' && Object.prototype.hasOwnProperty.call( TEXT_3D_MATERIALS, preset.id ) ) {

		return TEXT_3D_MATERIALS[ preset.id ];

	}

	return TEXT_3D_MATERIALS.CHROME_GOLD;

}

/**
 * Instantiates a WebGL + WebGPU safe PBR Three.js material from a {@link TEXT_3D_MATERIALS} spec.
 *
 * @private
 * @param {Object} spec - Material preset descriptor.
 * @return {MeshStandardMaterial|MeshPhysicalMaterial} Configured material.
 */
function _createPresetMaterial( spec ) {

	if ( spec.physical ) {

		const params = {
			color: spec.color,
			metalness: spec.metalness,
			roughness: spec.roughness,
			emissive: spec.emissive,
			emissiveIntensity: spec.emissiveIntensity
		};

		if ( spec.clearcoat !== undefined ) params.clearcoat = spec.clearcoat;
		if ( spec.clearcoatRoughness !== undefined ) params.clearcoatRoughness = spec.clearcoatRoughness;
		if ( spec.transmission !== undefined ) params.transmission = spec.transmission;
		if ( spec.ior !== undefined ) params.ior = spec.ior;
		if ( spec.thickness !== undefined ) params.thickness = spec.thickness;
		if ( spec.transparent !== undefined ) params.transparent = spec.transparent;
		if ( spec.opacity !== undefined ) params.opacity = spec.opacity;

		const mat = new MeshPhysicalMaterial( params );
		mat.name = `ExtrudedText3D_${ spec.id }`;
		return mat;

	}

	const mat = new MeshStandardMaterial( {
		color: spec.color,
		metalness: spec.metalness,
		roughness: spec.roughness,
		emissive: spec.emissive,
		emissiveIntensity: spec.emissiveIntensity
	} );
	mat.name = `ExtrudedText3D_${ spec.id }`;
	return mat;

}

/**
 * Resolves a requested animation name against {@link TEXT_3D_ANIMATIONS}.
 *
 * @private
 * @param {string|undefined} animation - Animation identifier.
 * @return {string} Valid animation constant.
 */
function _resolveAnimation( animation ) {

	if ( typeof animation === 'string' && Object.prototype.hasOwnProperty.call( TEXT_3D_ANIMATIONS, animation ) ) {

		return TEXT_3D_ANIMATIONS[ animation ];

	}

	return TEXT_3D_ANIMATIONS.SPRING_POP;

}

/**
 * Analytical underdamped spring response settling cleanly from `0` to `1` for `t >= 0`.
 *
 * @private
 * @param {number} t - Elapsed seconds since activation.
 * @param {number} omega - Natural angular frequency (rad/s).
 * @param {number} zeta - Damping ratio (`0 < zeta < 1`).
 * @return {number} Spring progress scalar.
 */
function _springResponse( t, omega, zeta ) {

	if ( t <= 0 ) return 0;

	const omegaD = omega * Math.sqrt( Math.max( 1e-6, 1 - zeta * zeta ) );
	const decay = Math.exp( - zeta * omega * t );
	return 1 - decay * ( Math.cos( omegaD * t ) + ( ( zeta * omega ) / omegaD ) * Math.sin( omegaD * t ) );

}

/**
 * Builds a watertight, beveled 3D `ExtrudeGeometry` for a single glyph character
 * (`A–Z`, `0–9`, `! ? . - : + /`), complete with true `Path` inner holes and
 * computed vertex normals.
 *
 * @param {string} char - Character to extrude (lowercased letters are mapped to uppercase).
 * @param {Object} [options={}] - Extrusion and bevel options.
 * @param {number} [options.size=1.0] - Uniform glyph height scale.
 * @param {number} [options.depth=0.28] - Extrusion depth along Z.
 * @param {boolean} [options.bevelEnabled=true] - Whether to apply beveled edges.
 * @param {number} [options.bevelThickness=0.04] - Bevel depth along Z.
 * @param {number} [options.bevelSize=0.035] - Bevel inset/outset in XY.
 * @param {number} [options.bevelSegments=3] - Number of bevel subdivision segments.
 * @param {number} [options.curveSegments=4] - Curve tessellation segments.
 * @param {boolean} [options.center=true] - Whether to center the glyph around its local centroid.
 * @return {ExtrudeGeometry} Beveled 3D glyph geometry with `userData` layout metrics.
 */
export function buildGlyphGeometry( char, options = {} ) {

	const opts = options || {};
	const size = opts.size !== undefined ? Math.max( 1e-3, Number( opts.size ) ) : 1.0;
	const depth = opts.depth !== undefined ? Math.max( 1e-3, Number( opts.depth ) ) : 0.28;
	const bevelEnabled = opts.bevelEnabled !== undefined ? Boolean( opts.bevelEnabled ) : true;
	const rawBevelSize = opts.bevelSize !== undefined ? Math.max( 0, Number( opts.bevelSize ) ) : 0.035;
	const bevelSize = Math.min( rawBevelSize, size * 0.055 );
	const bevelThickness = opts.bevelThickness !== undefined ? Math.max( 0, Number( opts.bevelThickness ) ) : 0.04;
	const bevelSegments = opts.bevelSegments !== undefined ? Math.max( 1, Math.round( Number( opts.bevelSegments ) ) ) : 3;
	const curveSegments = opts.curveSegments !== undefined ? Math.max( 1, Math.round( Number( opts.curveSegments ) ) ) : 4;
	const center = opts.center !== undefined ? Boolean( opts.center ) : true;

	const { key, def } = _lookupGlyph( char );
	const shapes = [];

	let minX = Infinity;
	let maxX = - Infinity;
	let minY = Infinity;
	let maxY = - Infinity;

	for ( let s = 0; s < def.shapes.length; s ++ ) {

		const entry = def.shapes[ s ];
		const outer = entry.outer;

		for ( let i = 0; i < outer.length; i ++ ) {

			const px = outer[ i ][ 0 ] * size;
			const py = outer[ i ][ 1 ] * size;
			if ( px < minX ) minX = px;
			if ( px > maxX ) maxX = px;
			if ( py < minY ) minY = py;
			if ( py > maxY ) maxY = py;

		}

		const shape = _pointsToContour( outer, size, false );

		if ( Array.isArray( entry.holes ) ) {

			for ( let h = 0; h < entry.holes.length; h ++ ) {

				shape.holes.push( _pointsToContour( entry.holes[ h ], size, true ) );

			}

		}

		shapes.push( shape );

	}

	const geometry = new ExtrudeGeometry( shapes, {
		depth,
		bevelEnabled,
		bevelThickness,
		bevelSize,
		bevelSegments,
		curveSegments,
		steps: 1
	} );

	const centerX = ( minX + maxX ) * 0.5;
	const centerY = ( minY + maxY ) * 0.5;
	const centerZ = depth * 0.5;

	if ( center ) {

		geometry.translate( - centerX, - centerY, - centerZ );

	}

	geometry.computeVertexNormals();
	geometry.computeBoundingBox();
	geometry.computeBoundingSphere();

	geometry.userData = {
		char: key,
		advanceWidth: def.width * size,
		glyphWidth: maxX - minX,
		glyphHeight: maxY - minY,
		centerX,
		centerY,
		size,
		depth
	};

	return geometry;

}

/**
 * Solid beveled 3D extruded cinema title group with per-letter meshes and pure-time
 * deterministic animation evaluation.
 *
 * @augments Group
 */
export class ExtrudedText3D extends Group {

	/**
	 * Creates a new solid 3D extruded text assembly.
	 *
	 * @param {string} [text='RUSTY3JS'] - Initial text string to extrude.
	 * @param {Object} [options={}] - Typography, material, and animation options.
	 * @param {string} [options.materialPreset='CHROME_GOLD'] - Material preset key from {@link TEXT_3D_MATERIALS}.
	 * @param {Object} [options.material] - Optional custom Three.js material (overrides `materialPreset`).
	 * @param {number} [options.depth=0.28] - Extrusion depth along Z.
	 * @param {number} [options.bevelSize=0.035] - Bevel width in XY.
	 * @param {number} [options.bevelThickness=0.04] - Bevel depth in Z.
	 * @param {number} [options.bevelSegments=3] - Bevel subdivision segments.
	 * @param {number} [options.letterSpacing=0.14] - Horizontal tracking between glyphs (scaled by `size`).
	 * @param {number} [options.size=1.0] - Uniform letter height scale.
	 * @param {string} [options.align='center'] - Horizontal alignment (`'left'`, `'center'`, `'right'`).
	 * @param {string} [options.animation='SPRING_POP'] - Animation mode from {@link TEXT_3D_ANIMATIONS}.
	 * @param {number} [options.startTime=0] - Animation activation timestamp in seconds.
	 * @param {number} [options.stagger=0.06] - Per-letter stagger delay in seconds.
	 * @param {boolean} [options.castShadow=true] - Whether letter meshes cast shadows.
	 * @param {boolean} [options.receiveShadow=true] - Whether letter meshes receive shadows.
	 */
	constructor( text = 'RUSTY3JS', options = {} ) {

		super();

		const opts = options || {};

		this.isExtrudedText3D = true;
		this.type = 'ExtrudedText3D';
		this.name = 'ExtrudedText3D';

		this.depth = opts.depth !== undefined ? Math.max( 1e-3, Number( opts.depth ) ) : 0.28;
		this.bevelSize = opts.bevelSize !== undefined ? Math.max( 0, Number( opts.bevelSize ) ) : 0.035;
		this.bevelThickness = opts.bevelThickness !== undefined ? Math.max( 0, Number( opts.bevelThickness ) ) : 0.04;
		this.bevelSegments = opts.bevelSegments !== undefined ? Math.max( 1, Math.round( Number( opts.bevelSegments ) ) ) : 3;
		this.letterSpacing = opts.letterSpacing !== undefined ? Number( opts.letterSpacing ) : 0.14;
		this.size = opts.size !== undefined ? Math.max( 1e-3, Number( opts.size ) ) : 1.0;
		this.align = opts.align === 'left' || opts.align === 'right' ? opts.align : 'center';
		this.animation = _resolveAnimation( opts.animation );
		this.startTime = opts.startTime !== undefined ? Number( opts.startTime ) : 0;
		this.stagger = opts.stagger !== undefined ? Math.max( 0, Number( opts.stagger ) ) : 0.06;
		this.castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
		this.receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;

		this.letterMeshes = [];
		this.text = '';
		this.totalWidth = 0;

		const presetSpec = _resolveMaterialPreset( opts.materialPreset );
		this.materialPreset = presetSpec.id;

		if ( opts.material ) {

			this._material = opts.material;
			this._ownsMaterial = false;

		} else {

			this._material = _createPresetMaterial( presetSpec );
			this._ownsMaterial = true;

		}

		this._baseEmissiveIntensity = typeof this._material.emissiveIntensity === 'number'
			? this._material.emissiveIntensity
			: 0;
		this._ownedGeometries = [];
		this._lastEvalTime = null;

		this.setText( text );

	}

	/**
	 * Disposes existing letter geometries and rebuilds all 3D letter meshes for `newText`.
	 *
	 * @param {string} newText - Replacement text string.
	 * @return {this} Returns `this` for chaining.
	 */
	setText( newText ) {

		this._clearLetters();

		const str = newText !== undefined && newText !== null ? String( newText ) : '';
		this.text = str;

		const tracking = this.letterSpacing * this.size;
		const spaceAdvance = SPACE_ADVANCE * this.size;
		const records = [];
		let cursorX = 0;

		for ( let i = 0; i < str.length; i ++ ) {

			const rawChar = str.charAt( i );

			if ( rawChar === ' ' || rawChar === '\t' ) {

				cursorX += spaceAdvance;
				continue;

			}

			const geometry = buildGlyphGeometry( rawChar, {
				size: this.size,
				depth: this.depth,
				bevelEnabled: true,
				bevelSize: this.bevelSize,
				bevelThickness: this.bevelThickness,
				bevelSegments: this.bevelSegments,
				center: true
			} );

			const metrics = geometry.userData;
			records.push( {
				char: metrics.char,
				geometry,
				cursorX,
				centerX: metrics.centerX,
				centerY: metrics.centerY,
				advanceWidth: metrics.advanceWidth
			} );

			cursorX += metrics.advanceWidth + tracking;

		}

		const totalWidth = records.length > 0 ? Math.max( 0, cursorX - tracking ) : 0;
		this.totalWidth = totalWidth;

		let alignOffset = 0;

		if ( this.align === 'center' ) {

			alignOffset = - totalWidth * 0.5;

		} else if ( this.align === 'right' ) {

			alignOffset = - totalWidth;

		}

		const halfHeight = this.size * 0.5;

		for ( let i = 0; i < records.length; i ++ ) {

			const rec = records[ i ];
			const baseX = rec.cursorX + rec.centerX + alignOffset;
			const baseY = rec.centerY - halfHeight;
			const baseZ = 0;

			const mesh = new Mesh( rec.geometry, this._material );
			mesh.name = `ExtrudedGlyph_${ i }_${ rec.char }`;
			mesh.castShadow = this.castShadow;
			mesh.receiveShadow = this.receiveShadow;
			mesh.position.set( baseX, baseY, baseZ );

			// Deterministic radial + seeded ballistic explosion parameters
			const h0 = _hash01( ( i + 1 ) * 73 + rec.char.charCodeAt( 0 ) * 19 );
			const h1 = _hash01( ( i + 1 ) * 151 + rec.char.charCodeAt( 0 ) * 37 );
			const h2 = _hash01( ( i + 1 ) * 257 + rec.char.charCodeAt( 0 ) * 53 );
			const radialNorm = totalWidth > 1e-4 ? ( baseX / ( totalWidth * 0.5 ) ) : ( h0 * 2 - 1 );

			mesh.userData = {
				char: rec.char,
				index: i,
				basePosition: { x: baseX, y: baseY, z: baseZ },
				explodeVel: {
					x: ( radialNorm * 3.4 + ( h0 - 0.5 ) * 1.8 ) * this.size,
					y: ( 2.8 + h1 * 3.2 ) * this.size,
					z: ( 1.4 + h2 * 3.0 ) * this.size * ( i % 2 === 0 ? 1 : - 0.65 )
				},
				explodeSpin: {
					x: ( h0 - 0.5 ) * 11.0 + ( h0 >= 0.5 ? 2.5 : - 2.5 ),
					y: ( h1 - 0.5 ) * 10.0 + ( h1 >= 0.5 ? 2.2 : - 2.2 ),
					z: ( h2 - 0.5 ) * 9.0 + ( h2 >= 0.5 ? 1.8 : - 1.8 )
				}
			};

			this._ownedGeometries.push( rec.geometry );
			this.letterMeshes.push( mesh );
			this.add( mesh );

		}

		if ( this._lastEvalTime !== null ) {

			this.evaluate( this._lastEvalTime );

		}

		return this;

	}

	/**
	 * Switches all 3D letter meshes to a named preset from {@link TEXT_3D_MATERIALS}.
	 *
	 * @param {string|Object} name - Preset name (`'CHROME_GOLD'`, `'BRUSHED_STEEL'`, etc.) or preset object.
	 * @return {this} Returns `this` for chaining.
	 */
	setMaterialPreset( name ) {

		const spec = _resolveMaterialPreset( name );
		const nextMaterial = _createPresetMaterial( spec );

		if ( this._ownsMaterial && this._material && typeof this._material.dispose === 'function' ) {

			this._material.dispose();

		}

		this._material = nextMaterial;
		this._ownsMaterial = true;
		this.materialPreset = spec.id;
		this._baseEmissiveIntensity = typeof nextMaterial.emissiveIntensity === 'number'
			? nextMaterial.emissiveIntensity
			: 0;

		for ( let i = 0; i < this.letterMeshes.length; i ++ ) {

			this.letterMeshes[ i ].material = nextMaterial;

		}

		return this;

	}

	/**
	 * Pure-time deterministic animation evaluator updating every individual 3D letter mesh
	 * for the given `timeSeconds` and optional `beatState` without per-frame allocations.
	 *
	 * @param {number} timeSeconds - Absolute timeline timestamp in seconds.
	 * @param {?Object} [beatState=null] - Optional beat/audio state (`{ beatKick, dropKick, energy, onset, beatPhase }`).
	 * @return {this} Returns `this` for chaining.
	 */
	evaluate( timeSeconds, beatState = null ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		this._lastEvalTime = t;

		const anim = _resolveAnimation( this.animation );
		const meshes = this.letterMeshes;
		const count = meshes.length;
		const size = this.size;

		if ( this._material && typeof this._material.emissiveIntensity === 'number' ) {

			this._material.emissiveIntensity = this._baseEmissiveIntensity;

		}

		if ( count === 0 ) return this;

		if ( anim === TEXT_3D_ANIMATIONS.STATIC ) {

			for ( let i = 0; i < count; i ++ ) {

				const mesh = meshes[ i ];
				const base = mesh.userData.basePosition;
				mesh.visible = true;
				mesh.position.set( base.x, base.y, base.z );
				mesh.rotation.set( 0, 0, 0 );
				mesh.scale.set( 1, 1, 1 );

			}

			return this;

		}

		if ( anim === TEXT_3D_ANIMATIONS.SPRING_POP ) {

			for ( let i = 0; i < count; i ++ ) {

				const mesh = meshes[ i ];
				const base = mesh.userData.basePosition;
				const localT = t - ( this.startTime + i * this.stagger );

				if ( localT <= 0 ) {

					mesh.visible = false;
					mesh.position.set( base.x, base.y - 0.35 * size, base.z );
					mesh.rotation.set( - 0.65, 0, 0 );
					mesh.scale.set( EPS_SCALE, EPS_SCALE, EPS_SCALE );
					continue;

				}

				const s = _springResponse( localT, 16.0, 0.42 );
				const safeScale = Math.max( EPS_SCALE, s );
				const settle = 1 - Math.min( 1.25, s );

				mesh.visible = true;
				mesh.position.set(
					base.x,
					base.y - settle * 0.35 * size,
					base.z + Math.max( 0, s - 1 ) * 0.4 * size
				);
				mesh.rotation.set( - settle * 0.65, 0, 0 );
				mesh.scale.set( safeScale, safeScale, safeScale );

			}

			return this;

		}

		if ( anim === TEXT_3D_ANIMATIONS.WAVE ) {

			const elapsed = t - this.startTime;

			for ( let i = 0; i < count; i ++ ) {

				const mesh = meshes[ i ];
				const base = mesh.userData.basePosition;
				const phase = elapsed * 4.2 - i * 0.55;
				const s = Math.sin( phase );
				const c = Math.cos( phase );
				const pulse = 1 + 0.045 * s;

				mesh.visible = true;
				mesh.position.set(
					base.x,
					base.y + s * 0.16 * size,
					base.z + c * 0.08 * size
				);
				mesh.rotation.set( 0, c * 0.18, s * 0.07 );
				mesh.scale.set( pulse, pulse, pulse );

			}

			return this;

		}

		if ( anim === TEXT_3D_ANIMATIONS.BEAT_BOUNCE ) {

			const elapsed = Math.max( 0, t - this.startTime );
			let kick;
			let drop;
			let energy;

			if ( beatState && typeof beatState === 'object' ) {

				kick = Number( beatState.beatKick !== undefined ? beatState.beatKick : ( beatState.kick || 0 ) ) || 0;
				drop = Number( beatState.dropKick || 0 ) || 0;
				energy = Number( beatState.energy !== undefined ? beatState.energy : 0.4 ) || 0;

			} else {

				// Pure-time synthetic 120 BPM beat envelope when no external BeatGrid is passed
				const beatFract = ( elapsed * 2.0 ) % 1.0;
				kick = Math.exp( - 6.0 * beatFract );
				drop = Math.floor( elapsed * 2.0 ) % 4 === 0 ? kick * 0.5 : 0;
				energy = 0.45 + 0.35 * kick;

			}

			const combinedPulse = Math.max( 0, kick + drop * 0.65 );

			if ( this._material && typeof this._material.emissiveIntensity === 'number' && this._baseEmissiveIntensity > 0 ) {

				this._material.emissiveIntensity = this._baseEmissiveIntensity * ( 1 + combinedPulse * 0.55 );

			}

			for ( let i = 0; i < count; i ++ ) {

				const mesh = meshes[ i ];
				const base = mesh.userData.basePosition;
				const ripple = 0.72 + 0.28 * Math.cos( i * 0.65 - elapsed * 6.0 );
				const bounce = combinedPulse * ripple;
				const sy = 1 + bounce * 0.24;
				const sx = 1 / Math.sqrt( sy );
				const sz = 1 + bounce * 0.18;

				mesh.visible = true;
				mesh.position.set(
					base.x,
					base.y + bounce * 0.26 * size,
					base.z + bounce * 0.12 * size
				);
				mesh.rotation.set( - bounce * 0.12, Math.sin( elapsed * 3.0 + i * 0.4 ) * 0.06 * energy, 0 );
				mesh.scale.set( sx, sy, sz );

			}

			return this;

		}

		// SHATTER_EXPLODE — pure-time ballistic parabolic arcs with 3D tumbling
		const gravity = - 9.8 * size;

		for ( let i = 0; i < count; i ++ ) {

			const mesh = meshes[ i ];
			const base = mesh.userData.basePosition;
			const vel = mesh.userData.explodeVel;
			const spin = mesh.userData.explodeSpin;
			const localT = t - ( this.startTime + i * this.stagger * 0.35 );

			mesh.visible = true;

			if ( localT <= 0 ) {

				mesh.position.set( base.x, base.y, base.z );
				mesh.rotation.set( 0, 0, 0 );
				mesh.scale.set( 1, 1, 1 );
				continue;

			}

			const halfGT2 = 0.5 * gravity * localT * localT;
			const shrink = Math.max( 0.08, 1 - Math.max( 0, localT - 1.25 ) * 0.32 );

			mesh.position.set(
				base.x + vel.x * localT,
				base.y + vel.y * localT + halfGT2,
				base.z + vel.z * localT
			);
			mesh.rotation.set(
				spin.x * localT,
				spin.y * localT,
				spin.z * localT
			);
			mesh.scale.set( shrink, shrink, shrink );

		}

		return this;

	}

	/**
	 * Disposes all owned glyph geometries and clears letter meshes from the group.
	 *
	 * @private
	 */
	_clearLetters() {

		for ( let i = 0; i < this.letterMeshes.length; i ++ ) {

			this.remove( this.letterMeshes[ i ] );

		}

		for ( let i = 0; i < this._ownedGeometries.length; i ++ ) {

			this._ownedGeometries[ i ].dispose();

		}

		this.letterMeshes.length = 0;
		this._ownedGeometries.length = 0;

	}

	/**
	 * Disposes all internally created glyph geometries and materials.
	 */
	dispose() {

		this._clearLetters();

		if ( this._ownsMaterial && this._material && typeof this._material.dispose === 'function' ) {

			this._material.dispose();

		}

		this._material = null;
		this._ownsMaterial = false;

	}

}
