/**
 * Seeded deterministic procedural terrain generator with exact barycentric height and
 * normal queries for grounding props, characters (`WalkCycleGenerator`), and scattered
 * foliage (`ProceduralScatter`).
 *
 * @module TerrainGenerator
 */

import {
	BufferGeometry,
	Color,
	Float32BufferAttribute,
	Mesh,
	MeshStandardMaterial,
	Uint16BufferAttribute,
	Uint32BufferAttribute,
	Vector3
} from 'three';

import {
	createNoise2D,
	fbm2D,
	valueNoise2D
} from './ProceduralScatter.js';
import { wasmGenerateTerrainHeightfield } from '../wasm/RustyWasmCore.js';

// Module-scoped scratch objects for zero-allocation queries & vertex coloring
const _edge1 = /*@__PURE__*/ new Vector3();
const _edge2 = /*@__PURE__*/ new Vector3();
const _cDeep = /*@__PURE__*/ new Color();
const _cSand = /*@__PURE__*/ new Color();
const _cMeadow = /*@__PURE__*/ new Color();
const _cHighland = /*@__PURE__*/ new Color();
const _cRock = /*@__PURE__*/ new Color();
const _cSnow = /*@__PURE__*/ new Color();
const _cOut = /*@__PURE__*/ new Color();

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
 * Deterministic 32-bit hash combining a numeric or string seed with a numeric salt.
 *
 * @private
 * @param {number|string} seed - Base seed.
 * @param {number} [salt=0] - Integer salt.
 * @return {number} Unsigned 32-bit derived seed.
 */
function _deriveSeed( seed, salt = 0 ) {

	let h;

	if ( typeof seed === 'number' && Number.isFinite( seed ) ) {

		h = seed >>> 0;

	} else {

		const str = String( seed !== undefined ? seed : 0 );
		h = 2166136261;

		for ( let i = 0; i < str.length; i ++ ) {

			h ^= str.charCodeAt( i );
			h = Math.imul( h, 16777619 );

		}

	}

	h = ( h ^ Math.imul( salt | 0, 1597334677 ) ) | 0;
	h = Math.imul( h ^ ( h >>> 15 ), 2246822519 );
	return ( h ^ ( h >>> 13 ) ) >>> 0;

}

/**
 * C2-continuous quintic smoothstep on `[ edge0, edge1 ]`.
 *
 * @private
 * @param {number} edge0 - Lower transition edge.
 * @param {number} edge1 - Upper transition edge.
 * @param {number} x - Input scalar.
 * @return {number} Smoothly interpolated value in `[ 0, 1 ]`.
 */
function _smoothstep( edge0, edge1, x ) {

	const span = edge1 - edge0;
	if ( Math.abs( span ) < 1e-8 ) return x >= edge1 ? 1.0 : 0.0;
	const t = Math.max( 0.0, Math.min( 1.0, ( x - edge0 ) / span ) );
	return t * t * t * ( t * ( t * 6.0 - 15.0 ) + 10.0 );

}

/**
 * Evaluates multi-octave ridged multifractal 2D noise normalized to `[ 0, 1 ]`.
 *
 * @private
 * @param {number} x - World X coordinate.
 * @param {number} z - World Z coordinate.
 * @param {number} octaves - Number of octaves.
 * @param {number} frequency - Base frequency.
 * @param {number} lacunarity - Frequency multiplier per octave.
 * @param {number} gain - Amplitude multiplier per octave.
 * @param {number} seed - Unsigned integer base seed.
 * @return {number} Ridged noise value in `[ 0, 1 ]`.
 */
function _ridgedFbm2D( x, z, octaves, frequency, lacunarity, gain, seed ) {

	let freq = frequency;
	let amp = 1.0;
	let weight = 1.0;
	let sum = 0.0;
	let norm = 0.0;

	for ( let o = 0; o < octaves; o ++ ) {

		const n = valueNoise2D( x * freq, z * freq, ( seed + Math.imul( o, 1013904223 ) ) >>> 0 );
		let signal = 1.0 - Math.abs( n * 2.0 - 1.0 );
		signal *= signal;
		signal *= weight;
		weight = Math.max( 0.2, Math.min( 1.0, signal * 1.8 ) );

		sum += signal * amp;
		norm += amp;
		freq *= lacunarity;
		amp *= gain;

	}

	return norm > 0.0 ? Math.max( 0.0, Math.min( 1.0, sum / norm ) ) : 0.0;

}

/**
 * Applies smooth geological mesa terracing to a normalized `[ 0, 1 ]` elevation value.
 *
 * @private
 * @param {number} h - Input normalized elevation in `[ 0, 1 ]`.
 * @param {number} steps - Number of strata bands.
 * @param {number} sharpness - Terrace blend strength in `[ 0, 1 ]`.
 * @return {number} Terraced elevation in `[ 0, 1 ]`.
 */
function _applyTerracing( h, steps, sharpness ) {

	if ( steps <= 0 || sharpness <= 0 ) return h;

	const scaled = Math.max( 0.0, Math.min( 1.0, h ) ) * steps;
	const band = Math.floor( scaled );
	const frac = scaled - band;
	const riser = _smoothstep( 0.52, 0.94, frac );
	const terraced = Math.min( 1.0, ( band + riser ) / steps );
	return h + ( terraced - h ) * sharpness;

}

/**
 * Resolves a color specification into a target Three.js `Color` without allocating.
 *
 * @private
 * @param {any} value - Hex integer, CSS string, or `Color`.
 * @param {number} fallbackHex - Default sRGB hex color.
 * @param {Color} target - Output `Color` instance.
 * @return {Color} Populated `target`.
 */
function _setColorSafe( value, fallbackHex, target ) {

	if ( value === undefined || value === null ) {

		target.setHex( fallbackHex );

	} else if ( value.isColor ) {

		target.copy( value );

	} else {

		target.set( value );

	}

	return target;

}

/**
 * Deeply frozen catalog of 5 stylized cinematic terrain presets.
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const TERRAIN_PRESETS = /*@__PURE__*/ _deepFreeze( {

	ROLLING_HILLS: {
		name: 'ROLLING_HILLS',
		label: 'Rolling Pastoral Hills',
		width: 60,
		depth: 60,
		segmentsX: 96,
		segmentsZ: 96,
		heightScale: 6.0,
		frequency: 0.045,
		octaves: 5,
		lacunarity: 2.05,
		gain: 0.5,
		ridgeWeight: 0.25,
		islandFalloff: 0.0,
		seaLevel: 0.0,
		terraceSteps: 0,
		terraceSharpness: 0.0,
		plinthFlatness: 0.0,
		plinthRadius: 0.0,
		roughness: 0.88,
		rockSlopeStart: 0.28,
		rockSlopeEnd: 0.56,
		snowAltStart: 0.84,
		snowAltEnd: 0.98,
		palette: {
			deepWater: 0x365b6b,
			sand: 0xcab688,
			meadow: 0x54853d,
			highland: 0x3e6931,
			rock: 0x6b6d68,
			snow: 0xedf2f5
		}
	},

	COASTAL_ISLAND: {
		name: 'COASTAL_ISLAND',
		label: 'Coastal Island Peak',
		width: 60,
		depth: 60,
		segmentsX: 96,
		segmentsZ: 96,
		heightScale: 8.5,
		frequency: 0.042,
		octaves: 5,
		lacunarity: 2.0,
		gain: 0.5,
		ridgeWeight: 0.30,
		islandFalloff: 1.0,
		seaLevel: 0.0,
		terraceSteps: 0,
		terraceSharpness: 0.0,
		plinthFlatness: 0.0,
		plinthRadius: 0.0,
		roughness: 0.86,
		rockSlopeStart: 0.30,
		rockSlopeEnd: 0.58,
		snowAltStart: 0.88,
		snowAltEnd: 0.99,
		palette: {
			deepWater: 0x1e5672,
			sand: 0xe3cf9d,
			meadow: 0x4b8d3f,
			highland: 0x346a31,
			rock: 0x6b6761,
			snow: 0xf1f5f8
		}
	},

	ALPINE_RIDGE: {
		name: 'ALPINE_RIDGE',
		label: 'Sharp Alpine Ridge',
		width: 60,
		depth: 60,
		segmentsX: 96,
		segmentsZ: 96,
		heightScale: 13.5,
		frequency: 0.055,
		octaves: 6,
		lacunarity: 2.1,
		gain: 0.52,
		ridgeWeight: 0.78,
		islandFalloff: 0.0,
		seaLevel: 0.0,
		terraceSteps: 0,
		terraceSharpness: 0.0,
		plinthFlatness: 0.0,
		plinthRadius: 0.0,
		roughness: 0.84,
		rockSlopeStart: 0.24,
		rockSlopeEnd: 0.50,
		snowAltStart: 0.62,
		snowAltEnd: 0.84,
		palette: {
			deepWater: 0x2a485a,
			sand: 0x8f8875,
			meadow: 0x466d3b,
			highland: 0x375234,
			rock: 0x5c626d,
			snow: 0xf4f7fb
		}
	},

	CANYON_MESA: {
		name: 'CANYON_MESA',
		label: 'Terraced Red-Rock Canyon Mesa',
		width: 60,
		depth: 60,
		segmentsX: 96,
		segmentsZ: 96,
		heightScale: 10.0,
		frequency: 0.040,
		octaves: 5,
		lacunarity: 2.0,
		gain: 0.48,
		ridgeWeight: 0.15,
		islandFalloff: 0.0,
		seaLevel: 0.0,
		terraceSteps: 5,
		terraceSharpness: 0.76,
		plinthFlatness: 0.0,
		plinthRadius: 0.0,
		roughness: 0.90,
		rockSlopeStart: 0.22,
		rockSlopeEnd: 0.48,
		snowAltStart: 0.92,
		snowAltEnd: 1.0,
		palette: {
			deepWater: 0x6b4530,
			sand: 0xd9a873,
			meadow: 0xc27143,
			highland: 0xa64e2e,
			rock: 0x7a3824,
			snow: 0xe6c8a2
		}
	},

	STUDIO_PLINTH: {
		name: 'STUDIO_PLINTH',
		label: 'Leveled Studio Hero Plinth',
		width: 60,
		depth: 60,
		segmentsX: 96,
		segmentsZ: 96,
		heightScale: 2.2,
		frequency: 0.036,
		octaves: 4,
		lacunarity: 2.0,
		gain: 0.45,
		ridgeWeight: 0.08,
		islandFalloff: 0.0,
		seaLevel: 0.0,
		terraceSteps: 0,
		terraceSharpness: 0.0,
		plinthFlatness: 0.88,
		plinthRadius: 0.42,
		roughness: 0.82,
		rockSlopeStart: 0.34,
		rockSlopeEnd: 0.65,
		snowAltStart: 0.94,
		snowAltEnd: 1.0,
		palette: {
			deepWater: 0x646a72,
			sand: 0x999fa6,
			meadow: 0x7d877f,
			highland: 0x66706a,
			rock: 0x575d64,
			snow: 0xcdd2d8
		}
	}

} );

/**
 * Resolves a case-insensitive preset key from {@link TERRAIN_PRESETS}.
 *
 * @private
 * @param {string} presetName - Requested preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolvePresetKey( presetName ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( 'TerrainGenerator: Preset name must be a non-empty string.' );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! TERRAIN_PRESETS[ key ] ) {

		const available = Object.keys( TERRAIN_PRESETS ).join( ', ' );
		throw new Error( `TerrainGenerator: Unknown terrain preset "${ presetName }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Extracts the normalized `heightField` descriptor from either a `buildTerrain()` result
 * or a raw `heightField` object.
 *
 * @private
 * @param {Object} terrainOrField - `buildTerrain()` return value or its `heightField`.
 * @return {Object} Heightfield descriptor.
 */
function _unwrapHeightField( terrainOrField ) {

	if ( ! terrainOrField || typeof terrainOrField !== 'object' ) {

		throw new TypeError( 'TerrainGenerator: Expected a terrain or heightField object.' );

	}

	const field = terrainOrField.heightField ? terrainOrField.heightField : terrainOrField;

	if ( ! field.heights || typeof field.width !== 'number' || typeof field.depth !== 'number' ) {

		throw new TypeError( 'TerrainGenerator: Invalid heightField descriptor.' );

	}

	return field;

}

/**
 * Samples the exact barycentric terrain surface height at terrain-local coordinates `( x, z )`,
 * matching the triangulated `BufferGeometry` vertices and faces to floating-point precision
 * (`< 1e-5`) with zero allocations.
 *
 * @param {Object} terrainOrField - Terrain object returned by {@link buildTerrain} or its `heightField`.
 * @param {number} x - Local X coordinate.
 * @param {number} z - Local Z coordinate.
 * @return {number} Interpolated surface elevation Y.
 */
export function sampleTerrainHeight( terrainOrField, x, z ) {

	const field = _unwrapHeightField( terrainOrField );
	const { heights, width, depth, segmentsX, segmentsZ } = field;
	const cols = segmentsX + 1;

	const gx = Math.max( 0.0, Math.min( segmentsX, ( x / width + 0.5 ) * segmentsX ) );
	const gz = Math.max( 0.0, Math.min( segmentsZ, ( z / depth + 0.5 ) * segmentsZ ) );

	const ix = Math.min( segmentsX - 1, Math.floor( gx ) );
	const iz = Math.min( segmentsZ - 1, Math.floor( gz ) );
	const fx = gx - ix;
	const fz = gz - iz;

	const row0 = iz * cols;
	const row1 = ( iz + 1 ) * cols;

	const yA = heights[ row0 + ix ];
	const yB = heights[ row0 + ix + 1 ];
	const yC = heights[ row1 + ix ];
	const yD = heights[ row1 + ix + 1 ];

	// Exact barycentric interpolation matching quad triangulation (a, c, b) and (c, d, b)
	if ( fx + fz <= 1.0 ) {

		return yA + fx * ( yB - yA ) + fz * ( yC - yA );

	}

	return yD + ( 1.0 - fx ) * ( yC - yD ) + ( 1.0 - fz ) * ( yB - yD );

}

/**
 * Samples the unit-length upward-pointing terrain surface normal at terrain-local
 * coordinates `( x, z )` using exact triangle barycentric interpolation of the heightfield
 * normals (or analytical triangle cross product when vertex normals are absent), reusing
 * module-scoped scratch vectors with zero per-call allocations when `target` is provided.
 *
 * @param {Object} terrainOrField - Terrain object returned by {@link buildTerrain} or its `heightField`.
 * @param {number} x - Local X coordinate.
 * @param {number} z - Local Z coordinate.
 * @param {Vector3} [target] - Optional output `Vector3` to populate in-place (zero allocations).
 * @return {Vector3} Unit-length surface normal pointing upward (`y > 0`).
 */
export function sampleTerrainNormal( terrainOrField, x, z, target ) {

	const field = _unwrapHeightField( terrainOrField );
	const out = target || new Vector3();
	const { heights, normals, width, depth, segmentsX, segmentsZ } = field;
	const cols = segmentsX + 1;

	const gx = Math.max( 0.0, Math.min( segmentsX, ( x / width + 0.5 ) * segmentsX ) );
	const gz = Math.max( 0.0, Math.min( segmentsZ, ( z / depth + 0.5 ) * segmentsZ ) );

	const ix = Math.min( segmentsX - 1, Math.floor( gx ) );
	const iz = Math.min( segmentsZ - 1, Math.floor( gz ) );
	const fx = gx - ix;
	const fz = gz - iz;

	const row0 = iz * cols;
	const row1 = ( iz + 1 ) * cols;

	if ( normals ) {

		if ( fx + fz <= 1.0 ) {

			const wA = 1.0 - fx - fz;
			const wB = fx;
			const wC = fz;

			const iA = ( row0 + ix ) * 3;
			const iB = ( row0 + ix + 1 ) * 3;
			const iC = ( row1 + ix ) * 3;

			out.set(
				normals[ iA ] * wA + normals[ iB ] * wB + normals[ iC ] * wC,
				normals[ iA + 1 ] * wA + normals[ iB + 1 ] * wB + normals[ iC + 1 ] * wC,
				normals[ iA + 2 ] * wA + normals[ iB + 2 ] * wB + normals[ iC + 2 ] * wC
			);

		} else {

			const wD = fx + fz - 1.0;
			const wB = 1.0 - fz;
			const wC = 1.0 - fx;

			const iB = ( row0 + ix + 1 ) * 3;
			const iC = ( row1 + ix ) * 3;
			const iD = ( row1 + ix + 1 ) * 3;

			out.set(
				normals[ iD ] * wD + normals[ iB ] * wB + normals[ iC ] * wC,
				normals[ iD + 1 ] * wD + normals[ iB + 1 ] * wB + normals[ iC + 1 ] * wC,
				normals[ iD + 2 ] * wD + normals[ iB + 2 ] * wB + normals[ iC + 2 ] * wC
			);

		}

	} else {

		const dx = width / segmentsX;
		const dz = depth / segmentsZ;
		const yA = heights[ row0 + ix ];
		const yB = heights[ row0 + ix + 1 ];
		const yC = heights[ row1 + ix ];
		const yD = heights[ row1 + ix + 1 ];

		if ( fx + fz <= 1.0 ) {

			_edge1.set( 0.0, yC - yA, dz );
			_edge2.set( dx, yB - yA, 0.0 );

		} else {

			_edge1.set( dx, yD - yC, 0.0 );
			_edge2.set( dx, yB - yC, - dz );

		}

		out.crossVectors( _edge1, _edge2 );

	}

	const lenSq = out.lengthSq();

	if ( lenSq > 1e-12 ) {

		out.multiplyScalar( 1.0 / Math.sqrt( lenSq ) );
		if ( out.y < 0.0 ) out.negate();

	} else {

		out.set( 0.0, 1.0, 0.0 );

	}

	return out;

}

/**
 * Generates a deterministic seeded procedural terrain mesh with indexed `BufferGeometry`,
 * `altitude` (`0..1`), `slope` (`0..1`), biome-blended vertex `color` attributes, and
 * exact zero-allocation `sampleHeight( x, z )` / `sampleNormal( x, z, target )` queries.
 *
 * @param {Object} [options={}] - Terrain builder configuration.
 * @param {string} [options.preset='ROLLING_HILLS'] - Preset key from {@link TERRAIN_PRESETS}.
 * @param {number} [options.width=60] - Terrain extent along X in meters.
 * @param {number} [options.depth=60] - Terrain extent along Z in meters.
 * @param {number} [options.segmentsX=96] - Grid subdivisions along X.
 * @param {number} [options.segmentsZ=96] - Grid subdivisions along Z.
 * @param {number} [options.heightScale] - Peak elevation amplitude (defaults to preset value, `6.0` for `ROLLING_HILLS`).
 * @param {number} [options.frequency] - Base horizontal noise frequency (defaults to preset value, `0.045` for `ROLLING_HILLS`).
 * @param {number} [options.octaves] - fBm / ridged noise octave count (defaults to preset value, `5` for `ROLLING_HILLS`).
 * @param {number} [options.ridgeWeight] - Blend weight in `[ 0, 1 ]` between smooth fBm and sharp ridged multifractal noise.
 * @param {number} [options.islandFalloff] - Radial coastal falloff strength (`0` = none, `1` = full island sinking below `seaLevel` at edges).
 * @param {number} [options.seaLevel=0.0] - Base elevation / waterline offset.
 * @param {number|string} [options.seed=42] - Deterministic PRNG / noise seed.
 * @param {boolean} [options.vertexColors=true] - Generate biome-blended vertex `color` attribute and enable `vertexColors` on default material.
 * @param {Object} [options.palette] - Optional biome color overrides `{ deepWater, sand, meadow, highland, rock, snow }`.
 * @param {Material|null} [options.material=null] - Optional custom Three.js material (not disposed by `dispose()`).
 * @param {string} [options.name] - Optional mesh name.
 * @param {boolean} [options.castShadow=true] - Shadow caster flag.
 * @param {boolean} [options.receiveShadow=true] - Shadow receiver flag.
 * @return {Object} Terrain bundle `{ mesh, geometry, heightField, sampleHeight, sampleNormal, width, depth, segmentsX, segmentsZ, minHeight, maxHeight, dispose }`.
 */
export function buildTerrain( options = {} ) {

	const opts = options || {};
	const presetKey = _resolvePresetKey( opts.preset !== undefined ? opts.preset : 'ROLLING_HILLS' );
	const preset = TERRAIN_PRESETS[ presetKey ];

	const width = Math.max( 1e-3, opts.width !== undefined ? opts.width : preset.width );
	const depth = Math.max( 1e-3, opts.depth !== undefined ? opts.depth : preset.depth );
	const segmentsX = Math.max( 1, Math.round( opts.segmentsX !== undefined ? opts.segmentsX : preset.segmentsX ) );
	const segmentsZ = Math.max( 1, Math.round( opts.segmentsZ !== undefined ? opts.segmentsZ : preset.segmentsZ ) );
	const heightScale = opts.heightScale !== undefined ? opts.heightScale : preset.heightScale;
	const frequency = opts.frequency !== undefined ? opts.frequency : preset.frequency;
	const octaves = Math.max( 1, Math.round( opts.octaves !== undefined ? opts.octaves : preset.octaves ) );
	const lacunarity = opts.lacunarity !== undefined ? opts.lacunarity : preset.lacunarity;
	const gain = opts.gain !== undefined ? opts.gain : preset.gain;
	const ridgeWeight = Math.max( 0.0, Math.min( 1.0, opts.ridgeWeight !== undefined ? opts.ridgeWeight : preset.ridgeWeight ) );
	const islandFalloff = Math.max( 0.0, opts.islandFalloff !== undefined ? opts.islandFalloff : preset.islandFalloff );
	const seaLevel = opts.seaLevel !== undefined ? opts.seaLevel : preset.seaLevel;
	const seed = opts.seed !== undefined ? opts.seed : 42;
	const vertexColors = opts.vertexColors !== undefined ? Boolean( opts.vertexColors ) : true;
	const terraceSteps = opts.terraceSteps !== undefined ? opts.terraceSteps : preset.terraceSteps;
	const terraceSharpness = opts.terraceSharpness !== undefined ? opts.terraceSharpness : preset.terraceSharpness;
	const plinthFlatness = opts.plinthFlatness !== undefined ? opts.plinthFlatness : preset.plinthFlatness;
	const plinthRadius = opts.plinthRadius !== undefined ? opts.plinthRadius : preset.plinthRadius;

	const cols = segmentsX + 1;
	const rows = segmentsZ + 1;
	const vertexCount = cols * rows;
	const halfW = width * 0.5;
	const halfD = depth * 0.5;

	const baseSeed = _deriveSeed( seed, 1 );
	const ridgeSeed = _deriveSeed( seed, 2 );
	const detailSeed = _deriveSeed( seed, 3 );

	const detailNoise = createNoise2D( detailSeed, {
		scale: Math.max( 1e-4, frequency * 2.4 ),
		octaves: 3,
		lacunarity: 2.0,
		gain: 0.5
	} );

	const fbmOptions = {
		octaves,
		frequency,
		lacunarity,
		gain,
		seed: baseSeed
	};

	const userPal = opts.palette || {};
	const basePal = preset.palette;
	let paletteFloats = null;

	if ( vertexColors ) {

		_setColorSafe( userPal.deepWater, basePal.deepWater, _cDeep );
		_setColorSafe( userPal.sand, basePal.sand, _cSand );
		_setColorSafe( userPal.meadow, basePal.meadow, _cMeadow );
		_setColorSafe( userPal.highland, basePal.highland, _cHighland );
		_setColorSafe( userPal.rock, basePal.rock, _cRock );
		_setColorSafe( userPal.snow, basePal.snow, _cSnow );

		paletteFloats = new Float32Array( [
			_cDeep.r, _cDeep.g, _cDeep.b,
			_cSand.r, _cSand.g, _cSand.b,
			_cMeadow.r, _cMeadow.g, _cMeadow.b,
			_cHighland.r, _cHighland.g, _cHighland.b,
			_cRock.r, _cRock.g, _cRock.b,
			_cSnow.r, _cSnow.g, _cSnow.b
		] );

	}

	let positions;
	let uvs;
	let heights;
	let normals;
	let altitudes;
	let slopes;
	let colors;
	let minHeight = Infinity;
	let maxHeight = - Infinity;

	const wasmTerrain = wasmGenerateTerrainHeightfield( {
		width,
		depth,
		segmentsX,
		segmentsZ,
		heightScale,
		frequency,
		octaves,
		lacunarity,
		gain,
		ridgeWeight,
		terraceSteps,
		terraceSharpness,
		plinthFlatness,
		plinthRadius,
		islandFalloff,
		seaLevel,
		rockSlopeStart: preset.rockSlopeStart,
		rockSlopeEnd: preset.rockSlopeEnd,
		snowAltStart: preset.snowAltStart,
		snowAltEnd: preset.snowAltEnd,
		baseSeed,
		ridgeSeed,
		detailSeed,
		vertexColors,
		palette: paletteFloats
	} );

	if ( wasmTerrain !== null ) {

		heights = wasmTerrain.heights;
		positions = wasmTerrain.positions;
		normals = wasmTerrain.normals;
		uvs = wasmTerrain.uvs;
		altitudes = wasmTerrain.altitudes;
		slopes = wasmTerrain.slopes;
		colors = wasmTerrain.colors;
		minHeight = wasmTerrain.minHeight;
		maxHeight = wasmTerrain.maxHeight;

	} else {

		positions = new Float32Array( vertexCount * 3 );
		uvs = new Float32Array( vertexCount * 2 );
		heights = new Float32Array( vertexCount );

		const falloffClamped = Math.min( 1.0, islandFalloff );

		for ( let iz = 0; iz < rows; iz ++ ) {

			const v = iz / segmentsZ;
			const z = ( v - 0.5 ) * depth;
			const rz = halfD > 0 ? z / halfD : 0.0;
			const rowOffset = iz * cols;

			for ( let ix = 0; ix < cols; ix ++ ) {

				const u = ix / segmentsX;
				const x = ( u - 0.5 ) * width;
				const rx = halfW > 0 ? x / halfW : 0.0;
				const idx = rowOffset + ix;

				const baseFbm = fbm2D( x, z, fbmOptions );
				let h = baseFbm;

				if ( ridgeWeight > 0.0 ) {

					const ridged = _ridgedFbm2D( x, z, octaves, frequency, lacunarity, gain, ridgeSeed );
					h = baseFbm * ( 1.0 - ridgeWeight ) + ridged * ridgeWeight;

				}

				if ( terraceSteps > 0 && terraceSharpness > 0.0 ) {

					h = _applyTerracing( h, terraceSteps, terraceSharpness );

				}

				if ( plinthFlatness > 0.0 ) {

					const rPlinth = Math.hypot( rx, rz );
					const rimStart = plinthRadius * 0.6;
					const rimEnd = Math.min( 1.0, plinthRadius + 0.38 );
					const stageBlend = _smoothstep( rimStart, rimEnd, rPlinth );
					h = h * ( ( 1.0 - plinthFlatness ) + plinthFlatness * stageBlend );

				}

				let y;

				if ( islandFalloff > 0.0 ) {

					const r = Math.hypot( rx, rz );
					const radialMask = 1.0 - _smoothstep( 0.14, 0.98, r );
					const effMask = 1.0 - falloffClamped * ( 1.0 - radialMask );
					const peakLift = ( 0.30 * falloffClamped + ( 1.0 - 0.30 * falloffClamped ) * h ) * effMask;
					const seabedRipple = ( detailNoise( x, z ) - 0.5 ) * 0.04;
					const submerge = ( 0.24 + seabedRipple ) * falloffClamped * ( 1.0 - radialMask );
					y = seaLevel + ( peakLift - submerge ) * heightScale;

				} else {

					y = seaLevel + h * heightScale;

				}

				heights[ idx ] = y;

				const pIdx = idx * 3;
				positions[ pIdx ] = x;
				positions[ pIdx + 1 ] = y;
				positions[ pIdx + 2 ] = z;

				const uvIdx = idx * 2;
				uvs[ uvIdx ] = u;
				uvs[ uvIdx + 1 ] = 1.0 - v;

				const actualY = heights[ idx ];
				if ( actualY < minHeight ) minHeight = actualY;
				if ( actualY > maxHeight ) maxHeight = actualY;

			}

		}

	}

	// Build triangle index buffer with upward (+Y) right-handed winding: (a, c, b) and (c, d, b)
	const quadCount = segmentsX * segmentsZ;
	const indexCount = quadCount * 6;
	const IndexArray = vertexCount > 65535 ? Uint32Array : Uint16Array;
	const indices = new IndexArray( indexCount );
	let ptr = 0;

	for ( let iz = 0; iz < segmentsZ; iz ++ ) {

		const row0 = iz * cols;
		const row1 = ( iz + 1 ) * cols;

		for ( let ix = 0; ix < segmentsX; ix ++ ) {

			const a = row0 + ix;
			const b = a + 1;
			const c = row1 + ix;
			const d = c + 1;

			indices[ ptr ++ ] = a;
			indices[ ptr ++ ] = c;
			indices[ ptr ++ ] = b;

			indices[ ptr ++ ] = c;
			indices[ ptr ++ ] = d;
			indices[ ptr ++ ] = b;

		}

	}

	const geometry = new BufferGeometry();
	geometry.setIndex( vertexCount > 65535 ? new Uint32BufferAttribute( indices, 1 ) : new Uint16BufferAttribute( indices, 1 ) );
	geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
	geometry.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );

	if ( wasmTerrain !== null ) {

		geometry.setAttribute( 'normal', new Float32BufferAttribute( normals, 3 ) );

	} else {

		geometry.computeVertexNormals();

		const normalAttr = geometry.getAttribute( 'normal' );
		normals = normalAttr.array;

		// Compute normalized altitude [0..1], slope [0..1], and optional biome vertex colors
		altitudes = new Float32Array( vertexCount );
		slopes = new Float32Array( vertexCount );
		colors = vertexColors ? new Float32Array( vertexCount * 3 ) : null;

		const heightSpan = maxHeight - minHeight;
		const invHeightSpan = heightSpan > 1e-6 ? 1.0 / heightSpan : 0.0;
		const invHalfPi = 2.0 / Math.PI;

		for ( let i = 0; i < vertexCount; i ++ ) {

			const y = heights[ i ];
			const alt = invHeightSpan > 0.0 ? Math.max( 0.0, Math.min( 1.0, ( y - minHeight ) * invHeightSpan ) ) : 0.0;
			altitudes[ i ] = alt;

			const ny = Math.max( 0.0, Math.min( 1.0, normals[ i * 3 + 1 ] ) );
			const slope = Math.max( 0.0, Math.min( 1.0, Math.acos( ny ) * invHalfPi ) );
			slopes[ i ] = slope;

			if ( colors ) {

				const px = positions[ i * 3 ];
				const pz = positions[ i * 3 + 2 ];
				const micro = detailNoise( px, pz );
				const altNoisy = Math.max( 0.0, Math.min( 1.0, alt + ( micro - 0.5 ) * 0.06 ) );

				if ( islandFalloff > 0.0 && y < seaLevel + 0.08 * Math.max( 1.0, heightScale ) ) {

					const shoreBand = Math.max( 0.25, heightScale * 0.22 );
					const shoreT = _smoothstep( seaLevel - shoreBand, seaLevel + shoreBand * 0.35, y );
					_cOut.copy( _cDeep ).lerp( _cSand, shoreT );

				} else {

					const grassT = _smoothstep( 0.06, 0.22, altNoisy );
					_cOut.copy( _cSand ).lerp( _cMeadow, grassT );

					const highlandT = _smoothstep( 0.32, 0.66, altNoisy );
					_cOut.lerp( _cHighland, highlandT );

				}

				// Steep cliffs and upper mountain faces expose bedrock
				const slopeRockT = _smoothstep( preset.rockSlopeStart, preset.rockSlopeEnd, slope );
				const altRockT = _smoothstep( 0.64, 0.84, altNoisy ) * 0.62;
				const rockBlend = Math.max( slopeRockT, altRockT );
				_cOut.lerp( _cRock, rockBlend );

				// Snow / pale cap settles on high elevations where slope is not sheer vertical
				const snowAltT = _smoothstep( preset.snowAltStart, preset.snowAltEnd, altNoisy );
				const snowSlopeHold = 1.0 - _smoothstep( 0.52, 0.80, slope );
				_cOut.lerp( _cSnow, snowAltT * snowSlopeHold );

				// Subtle organic luminance micro-variation
				const shade = 0.94 + micro * 0.12;
				const cIdx = i * 3;
				colors[ cIdx ] = Math.max( 0.0, Math.min( 1.0, _cOut.r * shade ) );
				colors[ cIdx + 1 ] = Math.max( 0.0, Math.min( 1.0, _cOut.g * shade ) );
				colors[ cIdx + 2 ] = Math.max( 0.0, Math.min( 1.0, _cOut.b * shade ) );

			}

		}

	}

	geometry.setAttribute( 'altitude', new Float32BufferAttribute( altitudes, 1 ) );
	geometry.setAttribute( 'slope', new Float32BufferAttribute( slopes, 1 ) );

	if ( colors ) {

		geometry.setAttribute( 'color', new Float32BufferAttribute( colors, 3 ) );

	}

	geometry.computeBoundingBox();
	geometry.computeBoundingSphere();

	const ownsMaterial = ! opts.material;
	const material = opts.material || new MeshStandardMaterial( {
		color: 0xffffff,
		vertexColors,
		roughness: preset.roughness,
		metalness: 0.0
	} );

	if ( ownsMaterial ) {

		material.name = `Terrain_${ presetKey }`;

	}

	const mesh = new Mesh( geometry, material );
	mesh.name = opts.name || `Terrain_${ presetKey }`;
	mesh.castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
	mesh.receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;
	mesh.userData.role = 'terrain';
	mesh.userData.terrainPreset = presetKey;
	mesh.userData.seed = seed;

	const heightField = {
		heights,
		normals,
		width,
		depth,
		segmentsX,
		segmentsZ,
		cellSizeX: width / segmentsX,
		cellSizeZ: depth / segmentsZ,
		minHeight,
		maxHeight,
		seaLevel
	};

	let disposed = false;

	return {
		mesh,
		geometry,
		heightField,
		sampleHeight( x, z ) {

			return sampleTerrainHeight( heightField, x, z );

		},
		sampleNormal( x, z, target ) {

			return sampleTerrainNormal( heightField, x, z, target );

		},
		width,
		depth,
		segmentsX,
		segmentsZ,
		minHeight,
		maxHeight,
		dispose() {

			if ( disposed ) return;
			disposed = true;
			geometry.dispose();
			if ( ownsMaterial ) material.dispose();

		}
	};

}
