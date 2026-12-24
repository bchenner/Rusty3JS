/**
 * Seeded deterministic procedural terrain generator with exact barycentric height and
 * normal queries for grounding props, characters (`WalkCycleGenerator`), and scattered
 * foliage (`ProceduralScatter`).
 *
 * @module TerrainGenerator
 */

import {
	Box3,
	BufferAttribute,
	BufferGeometry,
	Color,
	Mesh,
	MeshStandardMaterial,
	Sphere,
	Vector3
} from 'three';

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
 * Computes a random number from 0 to 1 for a point of a lattice, like `valueNoise2D()` in `ProceduralScatter.js`.
 *
 * @private
 * @param {number} x - Integer x.
 * @param {number} z - Integer z.
 * @param {number} seed - The seed.
 * @return {number} The number.
 */
function _knot( x, z, seed ) {

	let h = ( Math.imul( x, 374761393 ) + Math.imul( z, 668265263 ) + Math.imul( seed, 1442695041 ) ) | 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 );
	return ( ( h ^ ( h >>> 16 ) ) >>> 0 ) / 4294967295;

}

/**
 * Prepares the octaves of `fbm2D()` for rows of points with the same x coordinates. Each octave keeps two rows of its
 * lattice, already stretched over the points, so that most rows only need to mix those two.
 *
 * @private
 * @param {Float64Array} places - The x coordinates.
 * @param {number} frequency - Frequency of the first octave.
 * @param {number} octaves - Number of octaves.
 * @param {number} lacunarity - Frequency multiplier per octave.
 * @param {number} gain - Amplitude multiplier per octave.
 * @param {number} seed - The seed.
 * @return {Array<Object>} The octaves.
 */
function _createOctaves( places, frequency, octaves, lacunarity, gain, seed ) {

	const list = [];
	let step = frequency, part = 1;

	for ( let o = 0; o < octaves; o ++ ) {

		const cells = new Int32Array( places.length ), shares = new Float64Array( places.length );

		for ( let x = 0; x < places.length; x ++ ) {

			const at = places[ x ] * step;
			cells[ x ] = Math.floor( at );
			shares[ x ] = _smoothstep( 0, 1, at - Math.floor( at ) );

		}

		list.push( { step, part, seed: seed + Math.imul( o, 1013904223 ), cells, shares, upper: new Float64Array( places.length ), lower: new Float64Array( places.length ), held: null } );
		step *= lacunarity;
		part *= gain;

	}

	return list;

}

/**
 * Finds the two rows of the lattice of an octave around a row of points.
 *
 * @private
 * @param {Object} octave - An octave of `_createOctaves()`.
 * @param {number} z - The z coordinate of the points.
 * @return {number} How far the points are from the upper row to the lower one, eased.
 */
function _moveOctave( octave, z ) {

	const at = z * octave.step, cell = Math.floor( at );

	if ( octave.held !== cell ) {

		[ octave.upper, octave.lower ] = [ octave.lower, octave.upper ];
		if ( octave.held === null || octave.held + 1 !== cell ) _stretchRow( octave, cell, octave.upper );
		_stretchRow( octave, cell + 1, octave.lower );
		octave.held = cell;

	}

	return _smoothstep( 0, 1, at - cell );

}

/**
 * Computes the noise of an octave on one row of its lattice.
 *
 * @private
 * @param {Object} octave - An octave of `_createOctaves()`.
 * @param {number} row - The row of the lattice.
 * @param {Float64Array} line - Receives the noise at each point.
 */
function _stretchRow( { cells, shares, seed }, row, line ) {

	let cell = cells[ 0 ], a = _knot( cell, row, seed ), b = _knot( cell + 1, row, seed );

	for ( let x = 0; x < line.length; x ++ ) {

		if ( cells[ x ] !== cell ) {

			cell = cells[ x ];
			a = _knot( cell, row, seed );
			b = _knot( cell + 1, row, seed );

		}

		line[ x ] = a + ( b - a ) * shares[ x ];

	}

}

/**
 * Adds up the octaves for a row of points, like `fbm2D()`.
 *
 * @private
 * @param {Array<Object>} octaves - The octaves of `_createOctaves()`.
 * @param {number} z - The z coordinate of the points.
 * @param {Float64Array} sums - Receives a value from 0 to 1 for each point.
 * @param {Float64Array} [weights] - Room for as many numbers. If given, the noise is folded into sharp ridges, and
 * where an octave is low the finer ones count less.
 */
function _addOctaves( octaves, z, sums, weights ) {

	let whole = 0;
	sums.fill( 0 );
	if ( weights ) weights.fill( 1 );

	for ( const octave of octaves ) {

		const down = _moveOctave( octave, z ), { upper, lower, part } = octave;
		whole += part;

		for ( let x = 0; x < sums.length; x ++ ) {

			let v = upper[ x ] + ( lower[ x ] - upper[ x ] ) * down;

			if ( weights ) {

				v = 1 - Math.abs( v * 2 - 1 );
				v *= v * weights[ x ];
				weights[ x ] = Math.max( 0.2, Math.min( 1, v * 1.8 ) );

			}

			sums[ x ] += v * part;

		}

	}

	for ( let x = 0; x < sums.length; x ++ ) sums[ x ] /= whole;

}

/**
 * Makes the points, normals and colors of a terrain, with the formulas of the kernel in `smp/terrain.smp`.
 *
 * @private
 * @param {Object} params - The parameters of `wasmGenerateTerrainHeightfield()`.
 * @return {Object} What `wasmGenerateTerrainHeightfield()` returns.
 */
function _buildSurface( params ) {

	const { width, depth, segmentsX, segmentsZ, heightScale, frequency, octaves, lacunarity, gain, ridgeWeight, terraceSteps, terraceSharpness, plinthFlatness, plinthRadius, islandFalloff, seaLevel, palette } = params;
	const cols = segmentsX + 1, rows = segmentsZ + 1, count = cols * rows;
	const heights = new Float32Array( count ), positions = new Float32Array( count * 3 ), normals = new Float32Array( count * 3 ), uvs = new Float32Array( count * 2 );
	const altitudes = new Float32Array( count ), slopes = new Float32Array( count ), colors = params.vertexColors && palette ? new Float32Array( count * 3 ) : null;

	const places = Float64Array.from( { length: cols }, ( _, x ) => ( x / segmentsX - 0.5 ) * width );
	const detailScale = Math.max( 1e-4, frequency * 2.4 );
	const base = _createOctaves( places, frequency, octaves, lacunarity, gain, params.baseSeed );
	const sharp = _createOctaves( places, frequency, octaves, lacunarity, gain, params.ridgeSeed );
	const detail = _createOctaves( places.map( ( x ) => x * detailScale ), 1, 3, 2, 0.5, params.detailSeed );
	const noise = new Float64Array( cols ), ridges = new Float64Array( cols ), weights = new Float64Array( cols ), micro = new Float64Array( cols );
	const falloff = Math.min( 1, islandFalloff );
	let minHeight = Infinity, maxHeight = - Infinity;

	for ( let iz = 0; iz < rows; iz ++ ) {

		const v = iz / segmentsZ, z = ( v - 0.5 ) * depth, rz = z / ( depth * 0.5 );
		_addOctaves( base, z, noise );
		if ( ridgeWeight > 0 ) _addOctaves( sharp, z, ridges, weights );
		if ( islandFalloff > 0 ) _addOctaves( detail, z * detailScale, micro );

		for ( let ix = 0; ix < cols; ix ++ ) {

			const rx = places[ ix ] / ( width * 0.5 ), r = Math.sqrt( rx * rx + rz * rz ), i = iz * cols + ix;
			let h = noise[ ix ];

			if ( ridgeWeight > 0 ) h = h * ( 1 - ridgeWeight ) + Math.max( 0, Math.min( 1, ridges[ ix ] ) ) * ridgeWeight;

			if ( terraceSteps > 0 && terraceSharpness > 0 ) {

				const scaled = Math.max( 0, Math.min( 1, h ) ) * terraceSteps, band = Math.floor( scaled );
				h += ( Math.min( 1, ( band + _smoothstep( 0.52, 0.94, scaled - band ) ) / terraceSteps ) - h ) * terraceSharpness;

			}

			if ( plinthFlatness > 0 ) h *= 1 - plinthFlatness + plinthFlatness * _smoothstep( plinthRadius * 0.6, Math.min( 1, plinthRadius + 0.38 ), r );

			if ( islandFalloff > 0 ) {

				const outside = _smoothstep( 0.14, 0.98, r );
				const lift = ( 0.3 * falloff + ( 1 - 0.3 * falloff ) * h ) * ( 1 - falloff * outside );
				h = lift - ( 0.24 + ( micro[ ix ] - 0.5 ) * 0.04 ) * falloff * outside;

			}

			heights[ i ] = seaLevel + h * heightScale;
			minHeight = Math.min( minHeight, heights[ i ] );
			maxHeight = Math.max( maxHeight, heights[ i ] );
			positions[ i * 3 ] = places[ ix ];
			positions[ i * 3 + 1 ] = heights[ i ];
			positions[ i * 3 + 2 ] = z;
			uvs[ i * 2 ] = ix / segmentsX;
			uvs[ i * 2 + 1 ] = 1 - v;

		}

	}

	const dx = width / segmentsX, dz = depth / segmentsZ;
	const span = maxHeight - minHeight, perSpan = span > 1e-6 ? 1 / span : 0;
	const middleX = ( positions[ 0 ] + positions[ segmentsX * 3 ] ) * 0.5, middleY = ( minHeight + maxHeight ) * 0.5, middleZ = ( positions[ 2 ] + positions[ count * 3 - 1 ] ) * 0.5;
	const shore = Math.max( 0.25, heightScale * 0.22 ), beach = seaLevel + 0.08 * Math.max( 1, heightScale );
	let farthest = 0;

	for ( let iz = 0; iz < rows; iz ++ ) {

		if ( colors ) _addOctaves( detail, ( iz / segmentsZ - 0.5 ) * depth * detailScale, micro );

		for ( let ix = 0; ix < cols; ix ++ ) {

			// The normal is the sum of those of the triangles around the point; there are none outside of the grid
			const i = iz * cols + ix, y = heights[ i ];
			const north = iz > 0, south = iz < segmentsZ, west = ix > 0, east = ix < segmentsX;
			const e = east ? heights[ i + 1 ] - y : 0, w = west ? y - heights[ i - 1 ] : 0, n = north ? y - heights[ i - cols ] : 0, s = south ? heights[ i + cols ] - y : 0;
			let nx = 0, ny = 0, nz = 0;

			if ( south && east ) {

				nx += e; nz += s; ny += 1;

			}

			if ( south && west ) {

				nx += w + ( heights[ i + cols ] - heights[ i + cols - 1 ] ); nz += heights[ i + cols - 1 ] - ( y - w ) + s; ny += 2;

			}

			if ( north && east ) {

				nx += heights[ i - cols + 1 ] - heights[ i - cols ] + e; nz += n + ( y + e - heights[ i - cols + 1 ] ); ny += 2;

			}

			if ( north && west ) {

				nx += w; nz += n; ny += 1;

			}

			nx *= - dz; ny *= dx * dz; nz *= - dx;
			const length = Math.sqrt( nx * nx + ny * ny + nz * nz );
			ny /= length;
			normals[ i * 3 ] = nx / length;
			normals[ i * 3 + 1 ] = ny;
			normals[ i * 3 + 2 ] = nz / length;

			const slope = _steepness( ny );
			slopes[ i ] = slope;
			altitudes[ i ] = ( y - minHeight ) * perSpan;

			const px = positions[ ix * 3 ] - middleX, pz = positions[ i * 3 + 2 ] - middleZ;
			farthest = Math.max( farthest, px * px + ( y - middleY ) * ( y - middleY ) + pz * pz );

			if ( ! colors ) continue;

			const altitude = Math.max( 0, Math.min( 1, ( y - minHeight ) * perSpan + ( micro[ ix ] - 0.5 ) * 0.06 ) );
			const wet = islandFalloff > 0 && y < beach;
			const shallow = wet ? _smoothstep( seaLevel - shore, seaLevel + shore * 0.35, y ) : 0;
			const grass = wet ? 0 : _smoothstep( 0.06, 0.22, altitude ), highland = wet ? 0 : _smoothstep( 0.32, 0.66, altitude );

			// Steep cliffs and upper mountain faces are bare rock; snow lies on high ground that is not too steep
			const rock = Math.max( _smoothstep( params.rockSlopeStart, params.rockSlopeEnd, slope ), _smoothstep( 0.64, 0.84, altitude ) * 0.62 );
			const snow = _smoothstep( params.snowAltStart, params.snowAltEnd, altitude ) * ( 1 - _smoothstep( 0.52, 0.8, slope ) );
			const shade = 0.94 + micro[ ix ] * 0.12;

			for ( let k = 0; k < 3; k ++ ) {

				let c = palette[ 3 + k ];
				if ( wet ) c = palette[ k ] + ( c - palette[ k ] ) * shallow;
				else c += ( palette[ 6 + k ] - c ) * grass;
				if ( ! wet ) c += ( palette[ 9 + k ] - c ) * highland;
				c += ( palette[ 12 + k ] - c ) * rock;
				c += ( palette[ 15 + k ] - c ) * snow;
				colors[ i * 3 + k ] = Math.max( 0, Math.min( 1, c * shade ) );

			}

		}

	}

	return { heights, positions, normals, uvs, altitudes, slopes, colors, minHeight, maxHeight, radius: Math.sqrt( farthest ) };

}

/**
 * Tells how steep a surface is, from 0 to 1: `2 / PI * acos( up )`, with the formula of the kernel.
 *
 * @private
 * @param {number} up - How much its normal points up.
 * @return {number} The steepness.
 */
function _steepness( up ) {

	const flat = up >= 0.5, z = flat ? 0.5 - up * 0.5 : up * up;
	const p = z * ( z * ( z * ( z * ( z * ( z * 0.00003479331075960212 + 0.0007915349942898145 ) - 0.04005553450067941 ) + 0.20121253213486293 ) - 0.3255658186224009 ) + 0.16666666666666666 );
	const q = z * ( z * ( z * ( z * 0.07703815055590194 - 0.6882839716054533 ) + 2.0209457602335057 ) - 2.403394911734414 ) + 1;
	const s = flat ? Math.sqrt( z ) : up, turn = s + s * ( p / q );
	return ( flat ? turn + turn : 1.5707963267948966 - turn ) * 0.6366197723675814;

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

	const baseSeed = _deriveSeed( seed, 1 );
	const ridgeSeed = _deriveSeed( seed, 2 );
	const detailSeed = _deriveSeed( seed, 3 );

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

	const params = {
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
	};

	const surface = wasmGenerateTerrainHeightfield( params ) ?? _buildSurface( params );
	const { heights, positions, normals, minHeight, maxHeight } = surface;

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
	geometry.setIndex( new BufferAttribute( indices, 1 ) );
	geometry.setAttribute( 'position', new BufferAttribute( positions, 3 ) );
	geometry.setAttribute( 'uv', new BufferAttribute( surface.uvs, 2 ) );
	geometry.setAttribute( 'normal', new BufferAttribute( normals, 3 ) );
	geometry.setAttribute( 'altitude', new BufferAttribute( surface.altitudes, 1 ) );
	geometry.setAttribute( 'slope', new BufferAttribute( surface.slopes, 1 ) );
	if ( surface.colors ) geometry.setAttribute( 'color', new BufferAttribute( surface.colors, 3 ) );

	geometry.boundingBox = new Box3( new Vector3( positions[ 0 ], minHeight, positions[ 2 ] ), new Vector3( positions[ segmentsX * 3 ], maxHeight, positions[ vertexCount * 3 - 1 ] ) );
	geometry.boundingSphere = new Sphere( geometry.boundingBox.getCenter( new Vector3() ), surface.radius );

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
