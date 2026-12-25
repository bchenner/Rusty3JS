/**
 * Deterministic seeded procedural set dressing and surface scattering toolkit.
 *
 * Provides:
 * - `Mulberry32( seed )` deterministic 32-bit PRNG
 * - `valueNoise2D`, `fbm2D`, `createNoise2D` smooth deterministic 2D value noise
 * - `poissonDiskSample` Bridson 2D Poisson-disk sampler with strict minimum distance
 * - `ProceduralScatter.scatter` raycast ground snapping, normal alignment, slope/height/density
 *   masks, sphere/Box3 exclusion zones, frustum culling, and `InstancedMesh` generation
 *
 * @module ProceduralScatter
 */

import {
	Box3,
	Frustum,
	InstancedMesh,
	Matrix3,
	Matrix4,
	Quaternion,
	Vector2,
	Vector3
} from 'three';
import { TreeRaycaster } from '../utils/TreeRaycaster.js';
import { wasmPoissonDiskSample2D } from '../wasm/RustyWasmCore.js';

const _up = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _rayDir = /*@__PURE__*/ new Vector3( 0, - 1, 0 );
const _rayOrigin = /*@__PURE__*/ new Vector3();
const _hitPos = /*@__PURE__*/ new Vector3();
const _hitNormal = /*@__PURE__*/ new Vector3();
const _zoneCenter = /*@__PURE__*/ new Vector3();
const _scaleVec = /*@__PURE__*/ new Vector3();
const _qAlign = /*@__PURE__*/ new Quaternion();
const _qTarget = /*@__PURE__*/ new Quaternion();
const _qYaw = /*@__PURE__*/ new Quaternion();
const _qFinal = /*@__PURE__*/ new Quaternion();
const _mat4 = /*@__PURE__*/ new Matrix4();
const _projScreenMatrix = /*@__PURE__*/ new Matrix4();
const _normalMatrix = /*@__PURE__*/ new Matrix3();
const _box3 = /*@__PURE__*/ new Box3();
const _zoneBox = /*@__PURE__*/ new Box3();
const _frustum = /*@__PURE__*/ new Frustum();
let _sin = 0, _cos = 0;

// The cells around a cell whose points can be too near, the nearest first
const _NEAR_CELLS = [
	[ 0, 0 ], [ 0, - 1 ], [ - 1, 0 ], [ 1, 0 ], [ 0, 1 ], [ - 1, - 1 ], [ 1, - 1 ], [ - 1, 1 ], [ 1, 1 ],
	[ - 1, - 2 ], [ 0, - 2 ], [ 1, - 2 ], [ - 2, - 1 ], [ 2, - 1 ], [ - 2, 0 ], [ 2, 0 ], [ - 2, 1 ], [ 2, 1 ], [ - 1, 2 ], [ 0, 2 ], [ 1, 2 ]
];

function _hashSeed( seed ) {

	if ( typeof seed === 'number' && Number.isFinite( seed ) ) {

		return seed >>> 0;

	}

	const str = String( seed !== undefined ? seed : 0 );
	let h = 2166136261;

	for ( let i = 0; i < str.length; i ++ ) {

		h ^= str.charCodeAt( i );
		h = Math.imul( h, 16777619 );

	}

	return h >>> 0;

}

/**
 * Creates a deterministic Mulberry32 pseudo-random number generator producing floats in `[0, 1)`.
 * The returned function is directly callable (`rng()`) and also exposes `.next()`, `.range(min, max)`,
 * and `.int(min, max)` convenience helpers. Works both with and without `new`.
 *
 * @param {number|string} [seed=0] - Numeric or string seed.
 * @return {Function} Deterministic PRNG function returning numbers in `[0, 1)`.
 */
function Mulberry32( seed = 0 ) {

	let state = _hashSeed( seed );

	function next() {

		state = ( state + 0x6D2B79F5 ) | 0;
		let t = Math.imul( state ^ ( state >>> 15 ), 1 | state );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	}

	next.next = next;
	next.range = ( min, max ) => min + next() * ( max - min );
	next.int = ( min, max ) => Math.floor( min + next() * ( max - min + 1 ) );

	return next;

}

function _hashLattice2D( ix, iy, seed ) {

	let h = ( Math.imul( ix | 0, 374761393 ) + Math.imul( iy | 0, 668265263 ) + Math.imul( seed | 0, 1442695041 ) ) | 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 );
	return ( ( h ^ ( h >>> 16 ) ) >>> 0 ) / 4294967295;

}

function _quintic( t ) {

	return t * t * t * ( t * ( t * 6 - 15 ) + 10 );

}

/**
 * Evaluates deterministic C2-continuous 2D smooth value noise in `[0, 1]`.
 *
 * @param {number} x - X coordinate.
 * @param {number} y - Y (or Z) coordinate.
 * @param {number|string} [seed=0] - Noise seed.
 * @return {number} Smooth noise value in `[0, 1]`.
 */
function valueNoise2D( x, y, seed = 0 ) {

	const s = _hashSeed( seed );
	const ix = Math.floor( x );
	const iy = Math.floor( y );
	const fx = x - ix;
	const fy = y - iy;

	const u = _quintic( fx );
	const v = _quintic( fy );

	const n00 = _hashLattice2D( ix, iy, s );
	const n10 = _hashLattice2D( ix + 1, iy, s );
	const n01 = _hashLattice2D( ix, iy + 1, s );
	const n11 = _hashLattice2D( ix + 1, iy + 1, s );

	const nx0 = n00 + ( n10 - n00 ) * u;
	const nx1 = n01 + ( n11 - n01 ) * u;

	return nx0 + ( nx1 - nx0 ) * v;

}

/**
 * Evaluates multi-octave fractal Brownian motion (fBm) 2D smooth value noise normalized to `[0, 1]`.
 *
 * @param {number} x - X coordinate.
 * @param {number} y - Y (or Z) coordinate.
 * @param {Object} [options={}] - fBm parameters.
 * @param {number} [options.octaves=4] - Number of octaves.
 * @param {number} [options.frequency=1] - Base spatial frequency.
 * @param {number} [options.lacunarity=2] - Frequency multiplier per octave.
 * @param {number} [options.gain=0.5] - Amplitude multiplier per octave.
 * @param {number|string} [options.seed=0] - Deterministic seed.
 * @return {number} Normalized fBm value in `[0, 1]`.
 */
function fbm2D( x, y, options = {} ) {

	const octaves = Math.max( 1, options.octaves !== undefined ? options.octaves : 4 );
	const lacunarity = options.lacunarity !== undefined ? options.lacunarity : 2.0;
	const gain = options.gain !== undefined ? options.gain : 0.5;
	const baseSeed = _hashSeed( options.seed !== undefined ? options.seed : 0 );

	let freq = options.frequency !== undefined ? options.frequency : 1.0;
	let amp = 1.0;
	let sum = 0.0;
	let norm = 0.0;

	for ( let o = 0; o < octaves; o ++ ) {

		sum += valueNoise2D( x * freq, y * freq, ( baseSeed + Math.imul( o, 1013904223 ) ) >>> 0 ) * amp;
		norm += amp;
		freq *= lacunarity;
		amp *= gain;

	}

	return norm > 0 ? sum / norm : 0;

}

/**
 * Creates a reusable 2D smooth noise function `( x, z ) => number` suitable for `densityMask`.
 *
 * @param {number|string} [seed=0] - Noise seed.
 * @param {Object} [options={}] - Optional fBm & remap settings (`scale`, `octaves`, `lacunarity`, `gain`, `threshold`, `contrast`).
 * @return {Function} Function `( x, z ) => number` returning values in `[0, 1]`.
 */
function createNoise2D( seed = 0, options = {} ) {

	const scale = options.scale !== undefined ? options.scale : 1.0;
	const octaves = options.octaves !== undefined ? options.octaves : 3;
	const lacunarity = options.lacunarity !== undefined ? options.lacunarity : 2.0;
	const gain = options.gain !== undefined ? options.gain : 0.5;
	const threshold = options.threshold !== undefined ? options.threshold : 0.0;
	const contrast = options.contrast !== undefined ? options.contrast : 1.0;

	return ( x, z ) => {

		let v = fbm2D( x * scale, z * scale, { octaves, lacunarity, gain, seed } );

		if ( threshold > 0 ) {

			v = ( v - threshold ) / Math.max( 1e-6, 1 - threshold );

		}

		if ( contrast !== 1 ) {

			v = Math.pow( Math.max( 0, Math.min( 1, v ) ), contrast );

		}

		return Math.max( 0, Math.min( 1, v ) );

	};

}

/**
 * Computes sine and cosine of an angle from 0 to 2 pi, to `_sin` and `_cos`, with the formula of the kernel in
 * `smp/scatter.smp`, so that both find the same points.
 *
 * @private
 * @param {number} angle - The angle.
 */
function _turn( angle ) {

	const left = angle > Math.PI / 2 && angle <= Math.PI * 1.5;
	const y = left ? Math.PI - angle : angle <= Math.PI / 2 ? angle : angle - 2 * Math.PI;
	const up = Math.abs( y ), steep = up > Math.PI / 4, r = steep ? Math.PI / 2 - up : up, q = r * r;
	const s = r * ( 1 + q * ( - 0.16666666666666666 + q * ( 0.008333333333333333 + q * ( - 0.0001984126984126984 + q * ( 0.0000027557319223985893 - q * 0.00000002505210838544172 ) ) ) ) );
	const c = 1 + q * ( - 0.5 + q * ( 0.041666666666666664 + q * ( - 0.001388888888888889 + q * ( 0.0000248015873015873 + q * ( - 0.0000002755731922398589 + q * 0.00000000208767569878681 ) ) ) ) );
	_sin = y < 0 ? - ( steep ? c : s ) : ( steep ? c : s );
	_cos = left ? - ( steep ? s : c ) : ( steep ? s : c );

}

function _normalizeBounds2D( bounds ) {

	if ( ! bounds ) return null;

	if ( bounds.isBox3 ) {

		return { minX: bounds.min.x, maxX: bounds.max.x, minZ: bounds.min.z, maxZ: bounds.max.z };

	}

	if ( bounds.isBox2 ) {

		return { minX: bounds.min.x, maxX: bounds.max.x, minZ: bounds.min.y, maxZ: bounds.max.y };

	}

	if ( Array.isArray( bounds ) && bounds.length >= 4 ) {

		return { minX: bounds[ 0 ], minZ: bounds[ 1 ], maxX: bounds[ 2 ], maxZ: bounds[ 3 ] };

	}

	if ( typeof bounds === 'object' ) {

		const minX = bounds.minX !== undefined ? bounds.minX : ( bounds.min ? bounds.min.x : 0 );
		const maxX = bounds.maxX !== undefined ? bounds.maxX : ( bounds.max ? bounds.max.x : 0 );
		let minZ = 0;
		let maxZ = 0;

		if ( bounds.minZ !== undefined || bounds.maxZ !== undefined ) {

			minZ = bounds.minZ !== undefined ? bounds.minZ : 0;
			maxZ = bounds.maxZ !== undefined ? bounds.maxZ : 0;

		} else if ( bounds.minY !== undefined || bounds.maxY !== undefined ) {

			minZ = bounds.minY !== undefined ? bounds.minY : 0;
			maxZ = bounds.maxY !== undefined ? bounds.maxY : 0;

		} else if ( bounds.min && bounds.max ) {

			minZ = bounds.min.z !== undefined ? bounds.min.z : bounds.min.y;
			maxZ = bounds.max.z !== undefined ? bounds.max.z : bounds.max.y;

		}

		return { minX, maxX, minZ, maxZ };

	}

	return null;

}

/**
 * Generates deterministic 2D blue-noise points via Bridson's Poisson-disk sampling algorithm,
 * strictly enforcing `distance( a, b ) >= minDistance` for every pair of output points.
 *
 * @param {Object} options - Sampling options.
 * @param {Box3|Box2|Object|Array<number>} options.bounds - 2D sampling region (`Box3` uses XZ, `Box2` uses XY, or `{ minX, maxX, minZ, maxZ }` / `{ minX, maxX, minY, maxY }`).
 * @param {number} [options.minDistance=1] - Strict minimum Euclidean distance between any two points.
 * @param {number} [options.maxPoints=Infinity] - Maximum number of points to generate.
 * @param {number} [options.k=30] - Number of annulus candidates per active sample.
 * @param {number|string} [options.seed=1] - Deterministic PRNG seed.
 * @param {Function} [options.densityMask] - Optional mask `( x, y ) => number` in `[0, 1]` controlling local acceptance probability.
 * @return {Array<Vector2>} Generated 2D sample coordinates.
 */
function poissonDiskSample( options = {} ) {

	const b = _normalizeBounds2D( options.bounds );
	const minDistance = options.minDistance !== undefined ? options.minDistance : 1.0;
	const maxPoints = options.maxPoints !== undefined ? options.maxPoints : Infinity;
	const k = Math.max( 1, options.k !== undefined ? options.k : 30 );
	const seed = options.seed !== undefined ? options.seed : 1;
	const densityMask = typeof options.densityMask === 'function' ? options.densityMask : null;

	if ( ! b || minDistance <= 0 || maxPoints <= 0 ) return [];

	const width = b.maxX - b.minX;
	const height = b.maxZ - b.minZ;

	if ( width <= 0 || height <= 0 ) return [];

	if ( densityMask === null ) {

		const coords = wasmPoissonDiskSample2D( b.minX, b.maxX, b.minZ, b.maxZ, minDistance, maxPoints, Math.ceil( k ), _hashSeed( seed ) );
		if ( coords !== null ) return Array.from( { length: coords.length / 2 }, ( _, i ) => new Vector2( coords[ i * 2 ], coords[ i * 2 + 1 ] ) );

	}

	const rng = Mulberry32( seed );
	const cellsPerUnit = 1 / ( minDistance / Math.SQRT2 );
	const cols = Math.max( 1, Math.ceil( width / ( minDistance / Math.SQRT2 ) ) );
	const rows = Math.max( 1, Math.ceil( height / ( minDistance / Math.SQRT2 ) ) );

	// At most one point fits in a cell; two empty cells are around the grid
	const line = cols + 4;
	const grid = new Int32Array( line * ( rows + 4 ) ).fill( - 1 );
	const nearCells = _NEAR_CELLS.map( ( [ x, z ] ) => z * line + x );

	const points = [];
	const active = [];
	const minDistSq = minDistance * minDistance;

	const cellOf = ( px, pz ) => ( Math.min( rows - 1, Math.floor( ( pz - b.minZ ) * cellsPerUnit ) ) + 2 ) * line + Math.min( cols - 1, Math.floor( ( px - b.minX ) * cellsPerUnit ) ) + 2;

	const canPlace = ( px, pz ) => {

		if ( px < b.minX || px > b.maxX || pz < b.minZ || pz > b.maxZ ) return false;

		const cell = cellOf( px, pz );

		for ( let i = 0; i < nearCells.length; i ++ ) {

			const index = grid[ cell + nearCells[ i ] ];

			if ( index !== - 1 ) {

				const dx = points[ index ].x - px;
				const dz = points[ index ].y - pz;

				if ( dx * dx + dz * dz < minDistSq ) return false;

			}

		}

		return true;

	};

	const acceptsDensity = ( px, pz ) => {

		if ( ! densityMask ) return true;

		const d = densityMask( px, pz );
		if ( ! ( d > 0 ) ) return false;
		if ( d >= 1 ) return true;
		return rng() < d;

	};

	const insertPoint = ( px, pz ) => {

		const p = new Vector2( px, pz );
		const idx = points.length;
		points.push( p );
		active.push( idx );
		grid[ cellOf( px, pz ) ] = idx;

	};

	const runBridson = () => {

		while ( active.length > 0 && points.length < maxPoints ) {

			const aIdx = Math.floor( rng() * active.length );
			const origin = points[ active[ aIdx ] ];
			let placed = false;

			for ( let attempt = 0; attempt < k; attempt ++ ) {

				const angle = rng() * Math.PI * 2;
				const radius = minDistance * Math.sqrt( 1 + 3 * rng() );
				_turn( angle );
				const cx = origin.x + _cos * radius;
				const cz = origin.y + _sin * radius;

				if ( canPlace( cx, cz ) && acceptsDensity( cx, cz ) ) {

					insertPoint( cx, cz );
					placed = true;
					break;

				}

			}

			if ( ! placed ) {

				// Swap-remove from active list in O(1)
				active[ aIdx ] = active[ active.length - 1 ];
				active.pop();

			}

		}

	};

	// Seed initial point (with retries when a density mask zeroes out parts of the domain)
	const initialAttempts = densityMask ? Math.max( k * 4, 64 ) : 1;

	for ( let attempt = 0; attempt < initialAttempts; attempt ++ ) {

		const sx = b.minX + rng() * width;
		const sz = b.minZ + rng() * height;

		if ( canPlace( sx, sz ) && acceptsDensity( sx, sz ) ) {

			insertPoint( sx, sz );
			break;

		}

	}

	runBridson();

	// If a densityMask created disconnected islands, probe additional seeds to cover them
	if ( densityMask && points.length < maxPoints ) {

		const extraProbes = Math.min( 64, Math.max( 8, Math.ceil( ( width * height ) / ( minDistSq * 4 ) ) ) );

		for ( let probe = 0; probe < extraProbes && points.length < maxPoints; probe ++ ) {

			const sx = b.minX + rng() * width;
			const sz = b.minZ + rng() * height;

			if ( canPlace( sx, sz ) && acceptsDensity( sx, sz ) ) {

				insertPoint( sx, sz );
				runBridson();

			}

		}

	}

	return points;

}

function _isExcluded( point, excludeZones ) {

	if ( ! excludeZones || excludeZones.length === 0 ) return false;

	for ( let i = 0; i < excludeZones.length; i ++ ) {

		const zone = excludeZones[ i ];
		if ( ! zone ) continue;

		if ( zone.isBox3 ) {

			if ( zone.containsPoint( point ) ) return true;

		} else if ( zone.min && zone.max ) {

			_zoneBox.min.set(
				Array.isArray( zone.min ) ? zone.min[ 0 ] : zone.min.x,
				Array.isArray( zone.min ) ? zone.min[ 1 ] : zone.min.y,
				Array.isArray( zone.min ) ? zone.min[ 2 ] : zone.min.z
			);
			_zoneBox.max.set(
				Array.isArray( zone.max ) ? zone.max[ 0 ] : zone.max.x,
				Array.isArray( zone.max ) ? zone.max[ 1 ] : zone.max.y,
				Array.isArray( zone.max ) ? zone.max[ 2 ] : zone.max.z
			);

			if ( _zoneBox.containsPoint( point ) ) return true;

		} else if ( zone.center !== undefined && zone.radius !== undefined ) {

			const rSq = zone.radius * zone.radius;
			const c = zone.center;

			if ( zone.cylinder || c.isVector2 || ( Array.isArray( c ) && c.length === 2 ) ) {

				const cx = Array.isArray( c ) ? c[ 0 ] : c.x;
				const cz = Array.isArray( c ) ? c[ 1 ] : ( c.z !== undefined ? c.z : c.y );
				const dx = point.x - cx;
				const dz = point.z - cz;
				if ( dx * dx + dz * dz <= rSq ) return true;

			} else {

				if ( c.isVector3 ) {

					_zoneCenter.copy( c );

				} else if ( Array.isArray( c ) ) {

					_zoneCenter.set( c[ 0 ] || 0, c[ 1 ] || 0, c[ 2 ] || 0 );

				} else {

					_zoneCenter.set( c.x || 0, c.y || 0, c.z || 0 );

				}

				if ( point.distanceToSquared( _zoneCenter ) <= rSq ) return true;

			}

		}

	}

	return false;

}

function _isInFrustum( point, frustum, margin ) {

	const planes = frustum.planes;

	for ( let i = 0; i < 6; i ++ ) {

		if ( planes[ i ].distanceToPoint( point ) < - margin ) return false;

	}

	return true;

}

function _normalizePrototypes( options ) {

	if ( Array.isArray( options.prototypes ) && options.prototypes.length > 0 ) {

		return options.prototypes.map( ( p, idx ) => {

			if ( p.isMesh ) {

				return {
					geometry: p.geometry,
					material: p.material,
					weight: 1,
					castShadow: p.castShadow,
					receiveShadow: p.receiveShadow,
					name: p.name || `Scatter_${ idx }`
				};

			}

			return {
				geometry: p.geometry,
				material: p.material,
				weight: p.weight !== undefined ? Math.max( 0, p.weight ) : 1,
				castShadow: p.castShadow !== undefined ? Boolean( p.castShadow ) : true,
				receiveShadow: p.receiveShadow !== undefined ? Boolean( p.receiveShadow ) : true,
				name: p.name || `Scatter_${ idx }`
			};

		} );

	}

	if ( options.geometry && options.material ) {

		return [ {
			geometry: options.geometry,
			material: options.material,
			weight: 1,
			castShadow: options.castShadow !== undefined ? Boolean( options.castShadow ) : true,
			receiveShadow: options.receiveShadow !== undefined ? Boolean( options.receiveShadow ) : true,
			name: options.name || 'Scatter_0'
		} ];

	}

	return null;

}

function _pickPrototypeIndex( rng, cumulativeWeights ) {

	const count = cumulativeWeights.length;
	if ( count <= 1 ) return 0;

	const total = cumulativeWeights[ count - 1 ];
	if ( total <= 0 ) return Math.floor( rng() * count );

	const r = rng() * total;

	for ( let i = 0; i < count; i ++ ) {

		if ( r <= cumulativeWeights[ i ] ) return i;

	}

	return count - 1;

}

/**
 * Deterministic procedural set-dressing scatter engine.
 */
class ProceduralScatter {

	/**
	 * Constructs a `ProceduralScatter` instance with optional default scatter settings.
	 *
	 * @param {Object} [defaults={}] - Default options merged into `.scatter( options )`.
	 */
	constructor( defaults = {} ) {

		/**
		 * Default options applied to `.scatter()`.
		 *
		 * @type {Object}
		 */
		this.defaults = Object.assign( {}, defaults );

	}

	/**
	 * Instance wrapper around `ProceduralScatter.scatter` merging `this.defaults`.
	 *
	 * @param {Object} [options={}] - Scatter configuration overriding defaults.
	 * @return {Array<InstancedMesh>|Array<Object>} Scattered `InstancedMesh` array or transform list.
	 */
	scatter( options = {} ) {

		return ProceduralScatter.scatter( Object.assign( {}, this.defaults, options ) );

	}

	/**
	 * Builds `InstancedMesh` instances from a raw transform list and prototype definitions.
	 *
	 * @param {Array<Object>} transforms - Transform entries produced by `scatter( { output: 'transforms' } )`.
	 * @param {Array<Object|Mesh>} prototypes - Prototype meshes or `{ geometry, material, castShadow, receiveShadow, name }` specs.
	 * @param {number|string} [seed] - Optional seed stored in `userData.seed`.
	 * @return {Array<InstancedMesh>} Generated `InstancedMesh` array (one per non-empty prototype).
	 */
	static buildInstancedMeshes( transforms, prototypes, seed ) {

		const normProtos = _normalizePrototypes( { prototypes } );
		if ( ! normProtos || normProtos.length === 0 ) return [];

		const buckets = normProtos.map( () => [] );

		for ( let i = 0; i < transforms.length; i ++ ) {

			const t = transforms[ i ];
			const pIdx = Math.min( normProtos.length - 1, Math.max( 0, t.prototypeIndex || 0 ) );
			buckets[ pIdx ].push( t );

		}

		const meshes = [];

		for ( let pIdx = 0; pIdx < normProtos.length; pIdx ++ ) {

			const list = buckets[ pIdx ];
			if ( list.length === 0 ) continue;

			const proto = normProtos[ pIdx ];
			const instanced = new InstancedMesh( proto.geometry, proto.material, list.length );
			instanced.name = proto.name;
			instanced.castShadow = proto.castShadow;
			instanced.receiveShadow = proto.receiveShadow;
			instanced.userData.prototypeIndex = pIdx;
			if ( seed !== undefined ) instanced.userData.seed = seed;

			for ( let i = 0; i < list.length; i ++ ) {

				instanced.setMatrixAt( i, list[ i ].matrix );

			}

			instanced.instanceMatrix.needsUpdate = true;
			instanced.computeBoundingBox();
			instanced.computeBoundingSphere();

			meshes.push( instanced );

		}

		return meshes;

	}

	/**
	 * Scatters instances deterministically over target surfaces (or a flat plane) with
	 * Poisson-disk spacing, raycast ground snap, surface normal alignment, seeded yaw/scale,
	 * vertical sink offset, slope/height/density masks, exclusion zones, and optional
	 * camera frustum culling.
	 *
	 * @param {Object} [options={}] - Scatter parameters.
	 * @param {Object3D|Array<Object3D>} [options.targets] - Meshes or groups to raycast onto.
	 * @param {number} [options.groundY=0] - Fallback flat plane height when `targets` is omitted.
	 * @param {Box3|Box2|Object|Array<number>} [options.bounds] - 2D scatter region (auto-derived from `targets` if omitted).
	 * @param {number} [options.minDistance=1] - Minimum spacing between scattered samples.
	 * @param {number} [options.maxPoints=Infinity] - Maximum number of samples.
	 * @param {number} [options.k=30] - Bridson candidate count per active sample.
	 * @param {number|string} [options.seed=1] - Deterministic PRNG seed.
	 * @param {Function} [options.densityMask] - Density function `( x, z ) => number` in `[0, 1]`.
	 * @param {number} [options.minHeight=-Infinity] - Minimum accepted hit Y height.
	 * @param {number} [options.maxHeight=Infinity] - Maximum accepted hit Y height.
	 * @param {Array<number>} [options.heightRange] - Shorthand `[ minHeight, maxHeight ]`.
	 * @param {Function} [options.heightMask] - Optional `( y ) => boolean|number` filter.
	 * @param {number} [options.minSlope=0] - Minimum accepted surface slope in radians.
	 * @param {number} [options.maxSlope=Math.PI/2] - Maximum accepted surface slope in radians.
	 * @param {Array<number>} [options.slopeRange] - Shorthand `[ minSlope, maxSlope ]` in radians.
	 * @param {Function} [options.slopeMask] - Optional `( slopeRad, normal ) => boolean|number` filter.
	 * @param {Array<Object|Box3>} [options.excludeZones] - Exclusion spheres `{ center, radius }` or `Box3` volumes.
	 * @param {boolean|number} [options.alignToNormal=false] - Align `+Y` to surface normal (`true` / `0..1` blend factor).
	 * @param {boolean} [options.randomYaw=true] - Apply deterministic random yaw around local up.
	 * @param {Array<number>} [options.yawRange] - Custom yaw range `[ minRad, maxRad ]`.
	 * @param {number} [options.scaleMin=1] - Minimum uniform scale.
	 * @param {number} [options.scaleMax=1] - Maximum uniform scale.
	 * @param {Array<number>} [options.scaleRange] - Shorthand `[ scaleMin, scaleMax ]`.
	 * @param {number} [options.sinkOffset=0] - Distance to sink each instance into the surface along `-normal` / `-Y`.
	 * @param {Camera} [options.frustumCamera] - Optional camera for frustum culling.
	 * @param {number} [options.frustumMargin=0] - World-space margin expanding the culling frustum.
	 * @param {number} [options.rayOriginY] - Optional explicit raycast start height.
	 * @param {number} [options.rayMaxDistance=Infinity] - Optional raycaster far distance.
	 * @param {Array<Object|Mesh>} [options.prototypes] - Prototype definitions for `InstancedMesh` output.
	 * @param {BufferGeometry} [options.geometry] - Single prototype geometry shorthand.
	 * @param {Material} [options.material] - Single prototype material shorthand.
	 * @param {'instanced'|'transforms'} [options.output] - Output mode (defaults to `'instanced'` when prototypes/geometry supplied, else `'transforms'`).
	 * @return {Array<InstancedMesh>|Array<Object>} `InstancedMesh` array or raw transform list.
	 */
	static scatter( options = {} ) {

		const targets = options.targets
			? ( Array.isArray( options.targets ) ? options.targets : [ options.targets ] )
			: [];

		// Update world matrices on targets and compute combined bounds when needed
		_box3.makeEmpty();

		for ( let i = 0; i < targets.length; i ++ ) {

			targets[ i ].updateMatrixWorld( true );
			_box3.expandByObject( targets[ i ] );

		}

		const bounds = options.bounds || ( ! _box3.isEmpty() ? _box3.clone() : null );
		if ( ! bounds ) return [];

		const seed = options.seed !== undefined ? options.seed : 1;
		const minDistance = options.minDistance !== undefined ? options.minDistance : 1.0;
		const maxPoints = options.maxPoints !== undefined ? options.maxPoints : Infinity;
		const k = options.k !== undefined ? options.k : 30;
		const densityMask = typeof options.densityMask === 'function' ? options.densityMask : null;

		const samples = poissonDiskSample( {
			bounds,
			minDistance,
			maxPoints,
			k,
			seed,
			densityMask
		} );

		if ( samples.length === 0 ) return [];

		const rng = Mulberry32( ( _hashSeed( seed ) ^ 0x9E3779B9 ) >>> 0 );

		const minHeight = options.heightRange ? options.heightRange[ 0 ] : ( options.minHeight !== undefined ? options.minHeight : - Infinity );
		const maxHeight = options.heightRange ? options.heightRange[ 1 ] : ( options.maxHeight !== undefined ? options.maxHeight : Infinity );
		const heightMask = typeof options.heightMask === 'function' ? options.heightMask : null;

		const minSlope = options.slopeRange ? options.slopeRange[ 0 ] : ( options.minSlope !== undefined ? options.minSlope : 0 );
		const maxSlope = options.slopeRange ? options.slopeRange[ 1 ] : ( options.maxSlope !== undefined ? options.maxSlope : Math.PI * 0.5 );
		const slopeMask = typeof options.slopeMask === 'function' ? options.slopeMask : null;

		const excludeZones = options.excludeZones || null;
		const alignWeight = typeof options.alignToNormal === 'number'
			? Math.max( 0, Math.min( 1, options.alignToNormal ) )
			: ( options.alignToNormal ? 1 : 0 );

		const randomYaw = options.randomYaw !== undefined ? Boolean( options.randomYaw ) : true;
		const yawMin = options.yawRange ? options.yawRange[ 0 ] : 0;
		const yawMax = options.yawRange ? options.yawRange[ 1 ] : ( randomYaw ? Math.PI * 2 : 0 );

		const scaleMin = options.scaleRange ? options.scaleRange[ 0 ] : ( options.scaleMin !== undefined ? options.scaleMin : 1 );
		const scaleMax = options.scaleRange ? options.scaleRange[ 1 ] : ( options.scaleMax !== undefined ? options.scaleMax : 1 );
		const sinkOffset = options.sinkOffset !== undefined ? options.sinkOffset : 0;
		const groundY = options.groundY !== undefined ? options.groundY : 0;

		const rayOriginY = options.rayOriginY !== undefined
			? options.rayOriginY
			: ( ! _box3.isEmpty() ? _box3.max.y + 10 : groundY + 10 );

		const raycaster = new TreeRaycaster();
		raycaster.far = options.rayMaxDistance !== undefined ? options.rayMaxDistance : Infinity;

		// Prepare frustum culling if camera provided
		const frustumCamera = options.frustumCamera || null;
		const frustumMargin = options.frustumMargin !== undefined ? options.frustumMargin : 0;

		if ( frustumCamera ) {

			frustumCamera.updateMatrixWorld( true );

			if ( typeof frustumCamera.updateProjectionMatrix === 'function' ) {

				frustumCamera.updateProjectionMatrix();

			}

			_projScreenMatrix.multiplyMatrices( frustumCamera.projectionMatrix, frustumCamera.matrixWorldInverse );
			_frustum.setFromProjectionMatrix( _projScreenMatrix );

		}

		// Prepare prototype selection weights
		const prototypes = _normalizePrototypes( options );
		const cumulativeWeights = [];

		if ( prototypes ) {

			let acc = 0;

			for ( let i = 0; i < prototypes.length; i ++ ) {

				acc += prototypes[ i ].weight;
				cumulativeWeights.push( acc );

			}

		}

		const outputMode = options.output || ( prototypes ? 'instanced' : 'transforms' );
		const transforms = [];

		for ( let i = 0; i < samples.length; i ++ ) {

			const sample = samples[ i ];
			const sx = sample.x;
			const sz = sample.y;

			if ( targets.length > 0 ) {

				_rayOrigin.set( sx, rayOriginY, sz );
				raycaster.set( _rayOrigin, _rayDir );

				const hits = raycaster.intersectObjects( targets, true );
				if ( hits.length === 0 ) continue;

				const hit = hits[ 0 ];
				_hitPos.copy( hit.point );

				if ( hit.face && hit.face.normal ) {

					_normalMatrix.getNormalMatrix( hit.object.matrixWorld );
					_hitNormal.copy( hit.face.normal ).applyMatrix3( _normalMatrix ).normalize();

					// Ensure normal faces the downward ray (handles inverted/double-sided faces)
					if ( _hitNormal.dot( _rayDir ) > 0 ) _hitNormal.negate();

				} else {

					_hitNormal.copy( _up );

				}

			} else {

				_hitPos.set( sx, groundY, sz );
				_hitNormal.copy( _up );

			}

			// Height filtering
			if ( _hitPos.y < minHeight || _hitPos.y > maxHeight ) continue;

			if ( heightMask ) {

				const hm = heightMask( _hitPos.y );
				if ( hm === false || hm <= 0 ) continue;
				if ( typeof hm === 'number' && hm < 1 && rng() >= hm ) continue;

			}

			// Slope filtering (angle between surface normal and world +Y)
			const cosSlope = Math.max( - 1, Math.min( 1, _hitNormal.dot( _up ) ) );
			const slopeRad = Math.acos( cosSlope );

			if ( slopeRad < minSlope || slopeRad > maxSlope ) continue;

			if ( slopeMask ) {

				const sm = slopeMask( slopeRad, _hitNormal );
				if ( sm === false || sm <= 0 ) continue;
				if ( typeof sm === 'number' && sm < 1 && rng() >= sm ) continue;

			}

			// Exclusion zones
			if ( excludeZones && _isExcluded( _hitPos, excludeZones ) ) continue;

			// Camera frustum culling
			if ( frustumCamera && ! _isInFrustum( _hitPos, _frustum, frustumMargin ) ) continue;

			// Compute orientation: normal alignment + yaw
			if ( alignWeight > 0 ) {

				_qTarget.setFromUnitVectors( _up, _hitNormal );

				if ( alignWeight >= 1 ) {

					_qAlign.copy( _qTarget );

				} else {

					_qAlign.identity().slerp( _qTarget, alignWeight );

				}

			} else {

				_qAlign.identity();

			}

			const yaw = yawMax !== yawMin ? yawMin + rng() * ( yawMax - yawMin ) : yawMin;
			_qYaw.setFromAxisAngle( _up, yaw );
			_qFinal.copy( _qAlign ).multiply( _qYaw );

			// Compute uniform scale
			const s = scaleMax !== scaleMin ? scaleMin + rng() * ( scaleMax - scaleMin ) : scaleMin;
			_scaleVec.set( s, s, s );

			// Apply vertical sink offset along surface normal (or world up when unaligned)
			if ( sinkOffset !== 0 ) {

				_hitPos.addScaledVector( alignWeight > 0 ? _hitNormal : _up, - sinkOffset );

			}

			_mat4.compose( _hitPos, _qFinal, _scaleVec );

			const prototypeIndex = prototypes ? _pickPrototypeIndex( rng, cumulativeWeights ) : 0;

			transforms.push( {
				position: _hitPos.clone(),
				quaternion: _qFinal.clone(),
				scale: _scaleVec.clone(),
				matrix: _mat4.clone(),
				normal: _hitNormal.clone(),
				prototypeIndex
			} );

		}

		if ( outputMode === 'transforms' || ! prototypes ) {

			return transforms;

		}

		return ProceduralScatter.buildInstancedMeshes( transforms, prototypes, seed );

	}

}

export {
	Mulberry32,
	valueNoise2D,
	fbm2D,
	createNoise2D,
	poissonDiskSample,
	ProceduralScatter
};
