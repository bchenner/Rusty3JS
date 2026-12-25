/**
 * UE5 PCG-Style Spline, Zone, Sightline & Hierarchical Set-Dressing Volume for Rusty3JS.
 *
 * Built atop Rusty3JS's Rust/WASM-accelerated Bridson Poisson-disk sampler (`ProceduralScatter.js`),
 * adding deterministic cinema-ready set-dressing rules:
 * - Spline road/river exclusions (`excludeSpline`)
 * - Tangent-aligned roadside/border prop placement (`includeAlongSpline`)
 * - Cinema camera-to-subject sightline corridor protection (`excludeCameraCorridor`)
 * - Circular & Box3 clearing exclusions (`excludeZone`)
 * - Terrain height/slope/altitude grounding with `sinkOffset`
 * - Multi-species hierarchical `avoidSpecies` and `preferNearSpecies` ecological rules
 * - Zero-allocation `InstancedMesh` batch assembly (`buildInstancedMeshes`)
 *
 * Compatible with both WebGL and WebGPU (`import from 'three'`).
 *
 * @module PCGScatterVolume
 */

import {
	Group,
	InstancedMesh,
	Matrix3,
	Matrix4,
	Quaternion,
	Vector3
} from 'three';
import { TreeRaycaster } from '../utils/TreeRaycaster.js';

import {
	Mulberry32,
	createNoise2D,
	poissonDiskSample
} from './ProceduralScatter.js';

const _up = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _rayDir = /*@__PURE__*/ new Vector3( 0, - 1, 0 );
const _rayOrigin = /*@__PURE__*/ new Vector3();
const _hitNormal = /*@__PURE__*/ new Vector3();
const _qAlign = /*@__PURE__*/ new Quaternion();
const _qTarget = /*@__PURE__*/ new Quaternion();
const _qYaw = /*@__PURE__*/ new Quaternion();
const _normalMatrix = /*@__PURE__*/ new Matrix3();
const _raycaster = /*@__PURE__*/ new TreeRaycaster();
const _RAD_TO_DEG = 180 / Math.PI;

function _toVec3( p, fallbackY = 0 ) {

	if ( p && p.isVector3 ) return p.clone();

	if ( Array.isArray( p ) ) {

		return new Vector3(
			Number( p[ 0 ] ) || 0,
			p.length >= 3 ? ( Number( p[ 1 ] ) || 0 ) : fallbackY,
			p.length >= 3 ? ( Number( p[ 2 ] ) || 0 ) : ( Number( p[ 1 ] ) || 0 )
		);

	}

	if ( p && typeof p === 'object' ) {

		return new Vector3(
			Number( p.x ) || 0,
			p.y !== undefined ? ( Number( p.y ) || 0 ) : fallbackY,
			p.z !== undefined ? ( Number( p.z ) || 0 ) : 0
		);

	}

	return new Vector3( 0, fallbackY, 0 );

}

function _normalizeBounds( bounds ) {

	if ( ! bounds ) {

		return { minX: - 25, maxX: 25, minZ: - 25, maxZ: 25 };

	}

	if ( bounds.isBox3 ) {

		return { minX: bounds.min.x, maxX: bounds.max.x, minZ: bounds.min.z, maxZ: bounds.max.z };

	}

	if ( Array.isArray( bounds ) && bounds.length >= 4 ) {

		return {
			minX: Math.min( bounds[ 0 ], bounds[ 2 ] ),
			maxX: Math.max( bounds[ 0 ], bounds[ 2 ] ),
			minZ: Math.min( bounds[ 1 ], bounds[ 3 ] ),
			maxZ: Math.max( bounds[ 1 ], bounds[ 3 ] )
		};

	}

	const minX = bounds.minX !== undefined ? bounds.minX : - 25;
	const maxX = bounds.maxX !== undefined ? bounds.maxX : 25;
	const minZ = bounds.minZ !== undefined ? bounds.minZ : - 25;
	const maxZ = bounds.maxZ !== undefined ? bounds.maxZ : 25;

	return {
		minX: Math.min( minX, maxX ),
		maxX: Math.max( minX, maxX ),
		minZ: Math.min( minZ, maxZ ),
		maxZ: Math.max( minZ, maxZ )
	};

}

function _sampleCurveToPolyline( curveOrPoints, segments = 96 ) {

	if ( curveOrPoints && typeof curveOrPoints.getSpacedPoints === 'function' ) {

		const pts = curveOrPoints.getSpacedPoints( Math.max( 2, segments | 0 ) );
		return pts.map( ( p ) => _toVec3( p ) );

	}

	if ( curveOrPoints && typeof curveOrPoints.getPoints === 'function' ) {

		const pts = curveOrPoints.getPoints( Math.max( 2, segments | 0 ) );
		return pts.map( ( p ) => _toVec3( p ) );

	}

	if ( Array.isArray( curveOrPoints ) && curveOrPoints.length >= 2 ) {

		return curveOrPoints.map( ( p ) => _toVec3( p ) );

	}

	throw new Error( 'PCGScatterVolume: Expected a Three.js Curve or an array of at least 2 points.' );

}

/**
 * Computes minimum squared XZ distance from point `( px, pz )` to segment `( ax, az )-( bx, bz )`.
 *
 * @private
 * @param {number} px - Query X.
 * @param {number} pz - Query Z.
 * @param {number} ax - Segment start X.
 * @param {number} az - Segment start Z.
 * @param {number} bx - Segment end X.
 * @param {number} bz - Segment end Z.
 * @return {number} Squared XZ distance.
 */
function _pointToSegmentDistSqXZ( px, pz, ax, az, bx, bz ) {

	const abx = bx - ax;
	const abz = bz - az;
	const abLenSq = abx * abx + abz * abz;

	if ( abLenSq <= 1e-12 ) {

		const dx = px - ax;
		const dz = pz - az;
		return dx * dx + dz * dz;

	}

	let t = ( ( px - ax ) * abx + ( pz - az ) * abz ) / abLenSq;
	if ( t < 0 ) t = 0;
	else if ( t > 1 ) t = 1;

	const cx = ax + t * abx;
	const cz = az + t * abz;
	const dx = px - cx;
	const dz = pz - cz;
	return dx * dx + dz * dz;

}

function _distanceToPolylineXZ( px, pz, polyline ) {

	let bestSq = Infinity;

	for ( let i = 0; i < polyline.length - 1; i ++ ) {

		const a = polyline[ i ];
		const b = polyline[ i + 1 ];
		const dSq = _pointToSegmentDistSqXZ( px, pz, a.x, a.z, b.x, b.z );
		if ( dSq < bestSq ) bestSq = dSq;

	}

	return Math.sqrt( bestSq );

}

function _buildArcLengthSamples( polyline, spacing ) {

	const out = [];
	if ( polyline.length < 2 || spacing <= 0 ) return out;

	let accum = 0;
	let nextSampleDist = 0;

	for ( let i = 0; i < polyline.length - 1; i ++ ) {

		const a = polyline[ i ];
		const b = polyline[ i + 1 ];
		const dx = b.x - a.x;
		const dy = b.y - a.y;
		const dz = b.z - a.z;
		const segLen = Math.sqrt( dx * dx + dz * dz );

		if ( segLen <= 1e-8 ) continue;

		const tx = dx / segLen;
		const tz = dz / segLen;
		// Right-hand perpendicular in XZ plane (assuming Y-up)
		const rx = - tz;
		const rz = tx;

		while ( nextSampleDist <= accum + segLen + 1e-9 ) {

			const u = Math.min( 1, Math.max( 0, ( nextSampleDist - accum ) / segLen ) );
			out.push( {
				x: a.x + dx * u,
				y: a.y + dy * u,
				z: a.z + dz * u,
				tx,
				tz,
				rx,
				rz,
				distance: nextSampleDist
			} );
			nextSampleDist += spacing;

		}

		accum += segLen;

	}

	return out;

}

function _matchesSpeciesFilter( ruleSpecies, speciesName ) {

	if ( ! ruleSpecies || ruleSpecies.length === 0 ) return true;
	return ruleSpecies.indexOf( speciesName ) !== - 1;

}

/**
 * UE5 PCG-inspired procedural set-dressing controller combining spline exclusions,
 * tangent-aligned spline prop rows, camera sightline corridor protection, terrain
 * slope/altitude grounding, and hierarchical multi-species placement.
 */
class PCGScatterVolume {

	/**
	 * Constructs a new deterministic PCG scatter volume.
	 *
	 * @param {Object} [options={}] - Volume configuration.
	 * @param {Box3|Object|Array<number>} [options.bounds] - 2D XZ region `{ minX, maxX, minZ, maxZ }`, `Box3`, or `[ minX, minZ, maxX, maxZ ]`.
	 * @param {number|string} [options.seed=42] - Base deterministic PRNG seed.
	 * @param {?Object} [options.terrain=null] - Optional terrain mesh (`Object3D`) or `TerrainGenerator` result (`{ mesh, getHeightAt, getNormalAt }`).
	 * @param {?function(number, number): number} [options.heightFn=null] - Optional analytical terrain height function `( x, z ) => y`.
	 * @param {?function(number, number, Vector3): Vector3} [options.normalFn=null] - Optional analytical terrain normal function `( x, z, target ) => Vector3`.
	 * @param {number} [options.raycastHeight=500] - Starting Y height when raycasting a terrain mesh.
	 */
	constructor( options = {} ) {

		this.isPCGScatterVolume = true;
		this.bounds = _normalizeBounds( options.bounds );
		this.seed = options.seed !== undefined ? options.seed : 42;
		this.terrain = options.terrain || null;
		this.heightFn = typeof options.heightFn === 'function' ? options.heightFn : null;
		this.normalFn = typeof options.normalFn === 'function' ? options.normalFn : null;
		this.raycastHeight = options.raycastHeight !== undefined ? options.raycastHeight : 500;

		this._species = new Map();
		this._splineExclusions = [];
		this._splineInclusions = [];
		this._cameraCorridors = [];
		this._zoneExclusions = [];
		this._lastResult = null;

	}

	/**
	 * Registers a scatterable prop species with terrain, noise, and inter-species rules.
	 *
	 * @param {string} name - Unique species identifier (e.g. `'pine_tree'`, `'boulder'`, `'lantern'`).
	 * @param {Object} [config={}] - Species configuration.
	 * @param {number} [config.minDistance=2.0] - Minimum Poisson-disk spacing between instances of this species.
	 * @param {number} [config.maxCount=200] - Maximum number of instances to generate.
	 * @param {number} [config.priority=0] - Evaluation order (higher priority species evaluate first).
	 * @param {number} [config.minSlopeDeg=0] - Minimum allowed surface slope in degrees.
	 * @param {number} [config.maxSlopeDeg=45] - Maximum allowed surface slope in degrees.
	 * @param {number} [config.minAltitude=-Infinity] - Minimum allowed terrain elevation.
	 * @param {number} [config.maxAltitude=Infinity] - Maximum allowed terrain elevation.
	 * @param {Array<number>} [config.scaleRange=[0.85, 1.15]] - Uniform random scale range `[ min, max ]`.
	 * @param {number} [config.alignToNormal=0.25] - Blend factor in `[ 0, 1 ]` aligning Y-up to terrain surface normal.
	 * @param {boolean} [config.randomYaw=true] - Whether to randomize Y rotation.
	 * @param {number} [config.sinkOffset=0] - Vertical grounding embed offset (positive values sink base slightly into sloped terrain).
	 * @param {?function(number, number): number} [config.densityMask=null] - Custom density function `( x, z ) => [ 0, 1 ]`.
	 * @param {?Object} [config.noiseDensity=null] - Built-in fBm noise density `{ scale, threshold, octaves, contrast }`.
	 * @param {Array<{ name: string, radius: number }>} [config.avoidSpecies=[]] - Keep at least `radius` meters away from listed already-placed species.
	 * @param {Array<{ name: string, minRadius?: number, maxRadius: number }>} [config.preferNearSpecies=[]] - Require placement within `[ minRadius, maxRadius ]` of at least one instance of listed species.
	 * @param {boolean} [config.scatterInArea=true] - Set `false` for species placed exclusively via `includeAlongSpline()`.
	 * @param {?Object} [config.geometry=null] - Optional `BufferGeometry` for `buildInstancedMeshes()`.
	 * @param {?Object} [config.material=null] - Optional `Material` for `buildInstancedMeshes()`.
	 * @param {?Object} [config.mesh=null] - Optional template `Mesh` supplying geometry & material.
	 * @param {boolean} [config.castShadow=true] - Shadow casting flag for `InstancedMesh`.
	 * @param {boolean} [config.receiveShadow=true] - Shadow receiving flag for `InstancedMesh`.
	 * @return {PCGScatterVolume} This volume for fluent chaining.
	 */
	addSpecies( name, config = {} ) {

		if ( typeof name !== 'string' || name.trim().length === 0 ) {

			throw new Error( 'PCGScatterVolume.addSpecies: non-empty species name is required.' );

		}

		const key = name.trim();
		const cfg = config || {};
		const scaleRange = Array.isArray( cfg.scaleRange ) && cfg.scaleRange.length >= 2
			? [ Number( cfg.scaleRange[ 0 ] ) || 1, Number( cfg.scaleRange[ 1 ] ) || 1 ]
			: [ 0.85, 1.15 ];

		this._species.set( key, {
			name: key,
			minDistance: cfg.minDistance !== undefined ? Math.max( 0.05, cfg.minDistance ) : 2.0,
			maxCount: cfg.maxCount !== undefined ? Math.max( 0, Math.floor( cfg.maxCount ) ) : 200,
			priority: cfg.priority !== undefined ? Number( cfg.priority ) : 0,
			minSlopeDeg: cfg.minSlopeDeg !== undefined ? cfg.minSlopeDeg : 0,
			maxSlopeDeg: cfg.maxSlopeDeg !== undefined ? cfg.maxSlopeDeg : 45,
			minAltitude: cfg.minAltitude !== undefined ? cfg.minAltitude : - Infinity,
			maxAltitude: cfg.maxAltitude !== undefined ? cfg.maxAltitude : Infinity,
			scaleRange,
			alignToNormal: cfg.alignToNormal !== undefined ? Math.min( 1, Math.max( 0, cfg.alignToNormal ) ) : 0.25,
			randomYaw: cfg.randomYaw !== undefined ? Boolean( cfg.randomYaw ) : true,
			sinkOffset: cfg.sinkOffset !== undefined ? Number( cfg.sinkOffset ) : 0,
			densityMask: typeof cfg.densityMask === 'function' ? cfg.densityMask : null,
			noiseDensity: cfg.noiseDensity || null,
			avoidSpecies: Array.isArray( cfg.avoidSpecies ) ? cfg.avoidSpecies.map( ( r ) => ( {
				name: String( r.name ),
				radius: Math.max( 0, Number( r.radius ) || 0 )
			} ) ) : [],
			preferNearSpecies: Array.isArray( cfg.preferNearSpecies ) ? cfg.preferNearSpecies.map( ( r ) => ( {
				name: String( r.name ),
				minRadius: Math.max( 0, Number( r.minRadius ) || 0 ),
				maxRadius: Math.max( 0, Number( r.maxRadius ) || 0 )
			} ) ) : [],
			scatterInArea: cfg.scatterInArea !== undefined ? Boolean( cfg.scatterInArea ) : true,
			seedOffset: cfg.seedOffset !== undefined ? cfg.seedOffset : this._species.size * 7919,
			geometry: cfg.geometry || ( cfg.mesh ? cfg.mesh.geometry : null ),
			material: cfg.material || ( cfg.mesh ? cfg.mesh.material : null ),
			castShadow: cfg.castShadow !== undefined ? Boolean( cfg.castShadow ) : true,
			receiveShadow: cfg.receiveShadow !== undefined ? Boolean( cfg.receiveShadow ) : true
		} );

		return this;

	}

	/**
	 * Excludes scattered props along a 3D/XZ spline corridor (e.g. roads, walkways, rivers).
	 *
	 * @param {Object|Array} curveOrPoints - Three.js `Curve` or array of 3D points.
	 * @param {number} [width=3.0] - Full corridor width in world units (half-width clearance on each side).
	 * @param {Object} [options={}] - Optional `{ segments, falloff, species }`.
	 * @return {PCGScatterVolume} This volume for fluent chaining.
	 */
	excludeSpline( curveOrPoints, width = 3.0, options = {} ) {

		const segments = options.segments !== undefined ? options.segments : 96;
		const polyline = _sampleCurveToPolyline( curveOrPoints, segments );

		this._splineExclusions.push( {
			polyline,
			halfWidth: Math.max( 0, Number( width ) * 0.5 ),
			falloff: Math.max( 0, Number( options.falloff ) || 0 ),
			species: Array.isArray( options.species ) ? options.species.slice() : null
		} );

		return this;

	}

	/**
	 * Places props deterministically along a spline border (e.g. lamps, bollards, fence posts).
	 *
	 * @param {string} speciesName - Species identifier (auto-registers if not yet registered).
	 * @param {Object|Array} curveOrPoints - Three.js `Curve` or array of 3D points.
	 * @param {Object} [options={}] - Placement options.
	 * @param {number} [options.spacing=4.0] - Arc-length interval between consecutive props.
	 * @param {number|string} [options.sideOffset=0] - Lateral offset from spline center (`0`, positive/negative distance, or `'both'` with `options.offset`).
	 * @param {number} [options.offset=2.0] - Lateral distance used when `sideOffset === 'both'`.
	 * @param {number} [options.jitter=0] - Random XZ position jitter in world units.
	 * @param {boolean} [options.alignToTangent=true] - Orient prop forward along the spline tangent.
	 * @param {number} [options.yawOffset=0] - Additional Y rotation offset in radians.
	 * @param {number} [options.startOffset=0] - Skip initial arc length before first prop.
	 * @param {number} [options.endTrim=0] - Skip final arc length before spline end.
	 * @param {boolean} [options.ignoreExclusions=false] - Bypass camera corridor & zone exclusions.
	 * @param {number} [options.segments=128] - Curve tessellation resolution.
	 * @return {PCGScatterVolume} This volume for fluent chaining.
	 */
	includeAlongSpline( speciesName, curveOrPoints, options = {} ) {

		if ( typeof speciesName !== 'string' || speciesName.trim().length === 0 ) {

			throw new Error( 'PCGScatterVolume.includeAlongSpline: speciesName is required.' );

		}

		const key = speciesName.trim();

		if ( ! this._species.has( key ) ) {

			this.addSpecies( key, { scatterInArea: false } );

		}

		const segments = options.segments !== undefined ? options.segments : 128;
		const polyline = _sampleCurveToPolyline( curveOrPoints, segments );

		this._splineInclusions.push( {
			speciesName: key,
			polyline,
			spacing: Math.max( 0.05, options.spacing !== undefined ? Number( options.spacing ) : 4.0 ),
			sideOffset: options.sideOffset !== undefined ? options.sideOffset : 0,
			offset: options.offset !== undefined ? Math.abs( Number( options.offset ) ) : 2.0,
			jitter: Math.max( 0, Number( options.jitter ) || 0 ),
			alignToTangent: options.alignToTangent !== undefined ? Boolean( options.alignToTangent ) : true,
			yawOffset: Number( options.yawOffset ) || 0,
			startOffset: Math.max( 0, Number( options.startOffset ) || 0 ),
			endTrim: Math.max( 0, Number( options.endTrim ) || 0 ),
			ignoreExclusions: Boolean( options.ignoreExclusions )
		} );

		return this;

	}

	/**
	 * Protects a cinema camera-to-subject sightline corridor so scattered props never
	 * obstruct the shot or clip the camera lens.
	 *
	 * Accepts either:
	 * - A single shot `( cameraPos, targetPos, corridorRadius, options )`
	 * - A camera sweep array `( [ { position, target }, ... ], corridorRadius, options )`
	 *
	 * @param {Vector3|Array} cameraPosOrKeyframes - Camera position or array of `{ position, target }` shot keyframes.
	 * @param {Vector3|Array|number} [targetPosOrRadius] - Look-at target position (or `corridorRadius` when first arg is a keyframe array).
	 * @param {number} [corridorRadius=2.0] - Minimum XZ sightline clearance radius around the camera ray.
	 * @param {Object} [options={}] - Optional `{ cameraClearance, targetClearance, species }`.
	 * @return {PCGScatterVolume} This volume for fluent chaining.
	 */
	excludeCameraCorridor( cameraPosOrKeyframes, targetPosOrRadius, corridorRadius = 2.0, options = {} ) {

		// Overload: array of { position, target } keyframes
		if ( Array.isArray( cameraPosOrKeyframes ) && cameraPosOrKeyframes.length > 0 && cameraPosOrKeyframes[ 0 ] && typeof cameraPosOrKeyframes[ 0 ] === 'object' && 'position' in cameraPosOrKeyframes[ 0 ] ) {

			const radius = typeof targetPosOrRadius === 'number' ? Math.max( 0, targetPosOrRadius ) : 2.0;
			const opts = ( typeof corridorRadius === 'object' && corridorRadius !== null ) ? corridorRadius : options;
			const camClear = opts.cameraClearance !== undefined ? Math.max( radius, opts.cameraClearance ) : radius;
			const tgtClear = opts.targetClearance !== undefined ? Math.max( radius, opts.targetClearance ) : radius;
			const species = Array.isArray( opts.species ) ? opts.species.slice() : null;

			for ( let i = 0; i < cameraPosOrKeyframes.length; i ++ ) {

				const kf = cameraPosOrKeyframes[ i ];
				this._cameraCorridors.push( {
					from: _toVec3( kf.position ),
					to: _toVec3( kf.target ),
					radius,
					cameraClearance: camClear,
					targetClearance: tgtClear,
					species
				} );

			}

			return this;

		}

		const from = _toVec3( cameraPosOrKeyframes );
		const to = _toVec3( targetPosOrRadius );
		const radius = Math.max( 0, Number( corridorRadius ) || 0 );
		const opts = options || {};

		this._cameraCorridors.push( {
			from,
			to,
			radius,
			cameraClearance: opts.cameraClearance !== undefined ? Math.max( radius, opts.cameraClearance ) : radius,
			targetClearance: opts.targetClearance !== undefined ? Math.max( radius, opts.targetClearance ) : radius,
			species: Array.isArray( opts.species ) ? opts.species.slice() : null
		} );

		return this;

	}

	/**
	 * Excludes a circular XZ area or axis-aligned bounding box (e.g. hero pedestal or courtyard).
	 *
	 * @param {Vector3|Array|Box3|Object} centerOrBox - Center point `(x, y, z)`, `Box3`, or `{ minX, maxX, minZ, maxZ }`.
	 * @param {number} [radius=1.0] - Exclusion radius when a center point is provided.
	 * @param {Object} [options={}] - Optional `{ species }` filter.
	 * @return {PCGScatterVolume} This volume for fluent chaining.
	 */
	excludeZone( centerOrBox, radius = 1.0, options = {} ) {

		const opts = ( typeof radius === 'object' && radius !== null ) ? radius : ( options || {} );
		const species = Array.isArray( opts.species ) ? opts.species.slice() : null;

		if ( centerOrBox && centerOrBox.isBox3 ) {

			this._zoneExclusions.push( {
				kind: 'box',
				minX: centerOrBox.min.x,
				maxX: centerOrBox.max.x,
				minZ: centerOrBox.min.z,
				maxZ: centerOrBox.max.z,
				species
			} );

		} else if ( centerOrBox && typeof centerOrBox === 'object' && ! centerOrBox.isVector3 && ! Array.isArray( centerOrBox ) && ( 'minX' in centerOrBox || 'maxX' in centerOrBox ) ) {

			const b = _normalizeBounds( centerOrBox );
			this._zoneExclusions.push( {
				kind: 'box',
				minX: b.minX,
				maxX: b.maxX,
				minZ: b.minZ,
				maxZ: b.maxZ,
				species
			} );

		} else {

			const c = _toVec3( centerOrBox );
			const r = Math.max( 0, typeof radius === 'number' ? radius : 1.0 );
			this._zoneExclusions.push( {
				kind: 'circle',
				x: c.x,
				z: c.z,
				radiusSq: r * r,
				species
			} );

		}

		return this;

	}

	/**
	 * Samples terrain elevation and outward unit surface normal at world `( x, z )`.
	 *
	 * @param {number} x - World X coordinate.
	 * @param {number} z - World Z coordinate.
	 * @return {{ y: number, normal: Vector3, slopeDeg: number }} Sampled ground contact info.
	 */
	sampleSurface( x, z ) {

		const normal = new Vector3( 0, 1, 0 );
		let y = 0;

		if ( this.heightFn !== null ) {

			y = this.heightFn( x, z );

			if ( this.normalFn !== null ) {

				this.normalFn( x, z, normal );
				normal.normalize();

			} else {

				const eps = 0.15;
				const hx0 = this.heightFn( x - eps, z );
				const hx1 = this.heightFn( x + eps, z );
				const hz0 = this.heightFn( x, z - eps );
				const hz1 = this.heightFn( x, z + eps );
				normal.set( ( hx0 - hx1 ) / ( 2 * eps ), 1, ( hz0 - hz1 ) / ( 2 * eps ) ).normalize();

			}

		} else if ( this.terrain && typeof this.terrain.getHeightAt === 'function' ) {

			y = this.terrain.getHeightAt( x, z );

			if ( typeof this.terrain.getNormalAt === 'function' ) {

				const n = this.terrain.getNormalAt( x, z );
				if ( n && n.isVector3 ) normal.copy( n ).normalize();

			} else {

				const eps = 0.15;
				const hx0 = this.terrain.getHeightAt( x - eps, z );
				const hx1 = this.terrain.getHeightAt( x + eps, z );
				const hz0 = this.terrain.getHeightAt( x, z - eps );
				const hz1 = this.terrain.getHeightAt( x, z + eps );
				normal.set( ( hx0 - hx1 ) / ( 2 * eps ), 1, ( hz0 - hz1 ) / ( 2 * eps ) ).normalize();

			}

		} else if ( this.terrain ) {

			const mesh = this.terrain.mesh || this.terrain;

			if ( mesh && mesh.isObject3D ) {

				_rayOrigin.set( x, this.raycastHeight, z );
				_raycaster.set( _rayOrigin, _rayDir );
				const hits = _raycaster.intersectObject( mesh, true );

				if ( hits.length > 0 ) {

					const hit = hits[ 0 ];
					y = hit.point.y;

					if ( hit.face ) {

						_normalMatrix.getNormalMatrix( hit.object.matrixWorld );
						_hitNormal.copy( hit.face.normal ).applyMatrix3( _normalMatrix ).normalize();
						if ( _hitNormal.y < 0 ) _hitNormal.negate();
						normal.copy( _hitNormal );

					}

				}

			}

		}

		const slopeDeg = Math.acos( Math.min( 1, Math.max( - 1, normal.y ) ) ) * _RAD_TO_DEG;
		return { y, normal, slopeDeg };

	}

	_isExcludedByCorridor( x, z, speciesName ) {

		for ( let i = 0; i < this._cameraCorridors.length; i ++ ) {

			const c = this._cameraCorridors[ i ];
			if ( ! _matchesSpeciesFilter( c.species, speciesName ) ) continue;

			const dSq = _pointToSegmentDistSqXZ( x, z, c.from.x, c.from.z, c.to.x, c.to.z );
			if ( dSq <= c.radius * c.radius ) return true;

			const camDx = x - c.from.x;
			const camDz = z - c.from.z;
			if ( camDx * camDx + camDz * camDz <= c.cameraClearance * c.cameraClearance ) return true;

			const tgtDx = x - c.to.x;
			const tgtDz = z - c.to.z;
			if ( tgtDx * tgtDx + tgtDz * tgtDz <= c.targetClearance * c.targetClearance ) return true;

		}

		return false;

	}

	_isExcludedByZone( x, z, speciesName ) {

		for ( let i = 0; i < this._zoneExclusions.length; i ++ ) {

			const zRule = this._zoneExclusions[ i ];
			if ( ! _matchesSpeciesFilter( zRule.species, speciesName ) ) continue;

			if ( zRule.kind === 'box' ) {

				if ( x >= zRule.minX && x <= zRule.maxX && z >= zRule.minZ && z <= zRule.maxZ ) return true;

			} else {

				const dx = x - zRule.x;
				const dz = z - zRule.z;
				if ( dx * dx + dz * dz <= zRule.radiusSq ) return true;

			}

		}

		return false;

	}

	_isExcludedBySpline( x, z, speciesName, rng ) {

		for ( let i = 0; i < this._splineExclusions.length; i ++ ) {

			const rule = this._splineExclusions[ i ];
			if ( ! _matchesSpeciesFilter( rule.species, speciesName ) ) continue;

			const dist = _distanceToPolylineXZ( x, z, rule.polyline );

			if ( dist <= rule.halfWidth ) return true;

			if ( rule.falloff > 0 && dist < rule.halfWidth + rule.falloff ) {

				const t = ( dist - rule.halfWidth ) / rule.falloff;
				if ( rng() > t ) return true;

			}

		}

		return false;

	}

	_composeTransform( x, y, z, normal, yaw, scale, alignToNormal, sinkOffset ) {

		const position = new Vector3( x, y - sinkOffset, z );

		_qTarget.setFromUnitVectors( _up, normal );
		_qAlign.identity().slerp( _qTarget, alignToNormal );
		_qYaw.setFromAxisAngle( _up, yaw );
		const quaternion = new Quaternion().multiplyQuaternions( _qAlign, _qYaw );
		const scaleVec = new Vector3( scale, scale, scale );
		const matrix = new Matrix4().compose( position, quaternion, scaleVec );

		return { position, quaternion, scale: scaleVec, matrix };

	}

	/**
	 * Evaluates all registered species and spline placement rules deterministically,
	 * enforcing priority order, Poisson-disk spacing, exclusions, terrain slope/altitude,
	 * and hierarchical ecological rules.
	 *
	 * @return {{
	 *   species: Object<string, Array<Object>>,
	 *   totalCount: number,
	 *   rejected: { spline: number, corridor: number, zone: number, slope: number, altitude: number, avoid: number, preferNear: number, density: number },
	 *   bounds: { minX: number, maxX: number, minZ: number, maxZ: number }
	 * }} Deterministic placement results.
	 */
	evaluate() {

		if ( this.terrain ) {

			const mesh = this.terrain.mesh || this.terrain;
			if ( mesh && mesh.isObject3D ) mesh.updateMatrixWorld( true );

		}

		const speciesResults = {};
		const rejected = {
			spline: 0,
			corridor: 0,
			zone: 0,
			slope: 0,
			altitude: 0,
			avoid: 0,
			preferNear: 0,
			density: 0
		};

		for ( const key of this._species.keys() ) {

			speciesResults[ key ] = [];

		}

		// 1. Place explicit spline-aligned props first (e.g. street lamps, bollards along a road)
		for ( let s = 0; s < this._splineInclusions.length; s ++ ) {

			const inc = this._splineInclusions[ s ];
			const sp = this._species.get( inc.speciesName );
			const rng = Mulberry32( `${ this.seed }_spline_${ s }_${ inc.speciesName }` );
			const samples = _buildArcLengthSamples( inc.polyline, inc.spacing );
			const totalLen = samples.length > 0 ? samples[ samples.length - 1 ].distance : 0;
			const sides = inc.sideOffset === 'both' ? [ - inc.offset, inc.offset ] : [ Number( inc.sideOffset ) || 0 ];

			for ( let i = 0; i < samples.length; i ++ ) {

				const sample = samples[ i ];
				if ( sample.distance < inc.startOffset ) continue;
				if ( inc.endTrim > 0 && sample.distance > totalLen - inc.endTrim ) continue;

				for ( let sideIdx = 0; sideIdx < sides.length; sideIdx ++ ) {

					const lat = sides[ sideIdx ];
					const jx = inc.jitter > 0 ? ( rng() * 2 - 1 ) * inc.jitter : 0;
					const jz = inc.jitter > 0 ? ( rng() * 2 - 1 ) * inc.jitter : 0;
					const px = sample.x + sample.rx * lat + jx;
					const pz = sample.z + sample.rz * lat + jz;

					if ( ! inc.ignoreExclusions ) {

						if ( this._isExcludedByCorridor( px, pz, inc.speciesName ) ) {

							rejected.corridor ++;
							continue;

						}

						if ( this._isExcludedByZone( px, pz, inc.speciesName ) ) {

							rejected.zone ++;
							continue;

						}

					}

					const surface = this.sampleSurface( px, pz );
					const baseYaw = inc.alignToTangent ? Math.atan2( sample.tx, sample.tz ) : ( sp.randomYaw ? rng() * Math.PI * 2 : 0 );
					const sideFlip = ( inc.sideOffset === 'both' && lat < 0 ) ? Math.PI : 0;
					const yaw = baseYaw + inc.yawOffset + sideFlip;
					const scale = sp.scaleRange[ 0 ] + rng() * ( sp.scaleRange[ 1 ] - sp.scaleRange[ 0 ] );
					const xform = this._composeTransform( px, surface.y, pz, surface.normal, yaw, scale, sp.alignToNormal, sp.sinkOffset );

					speciesResults[ inc.speciesName ].push( {
						position: xform.position,
						quaternion: xform.quaternion,
						scale: xform.scale,
						normal: surface.normal,
						matrix: xform.matrix,
						species: inc.speciesName,
						source: 'spline'
					} );

				}

			}

		}

		// 2. Sort area species by descending priority (trees/rocks before grass/flowers)
		const orderedSpecies = Array.from( this._species.values() ).sort( ( a, b ) => b.priority - a.priority );

		for ( let s = 0; s < orderedSpecies.length; s ++ ) {

			const sp = orderedSpecies[ s ];
			if ( ! sp.scatterInArea || sp.maxCount <= 0 ) continue;

			const speciesSeed = `${ this.seed }_species_${ sp.name }_${ sp.seedOffset }`;
			const rng = Mulberry32( speciesSeed );
			const builtInNoise = sp.noiseDensity
				? createNoise2D( `${ speciesSeed }_noise`, sp.noiseDensity )
				: null;

			// Request extra Poisson candidates to absorb exclusion & terrain pruning cleanly
			const oversampleBudget = Math.max( sp.maxCount * 4, 256 );
			const candidates = poissonDiskSample( {
				bounds: this.bounds,
				minDistance: sp.minDistance,
				maxPoints: oversampleBudget,
				seed: speciesSeed
			} );

			const placed = speciesResults[ sp.name ];

			for ( let i = 0; i < candidates.length && placed.length < sp.maxCount; i ++ ) {

				const pt = candidates[ i ];
				const px = pt.x;
				const pz = pt.y;

				// 2a. Camera sightline corridor exclusion
				if ( this._isExcludedByCorridor( px, pz, sp.name ) ) {

					rejected.corridor ++;
					continue;

				}

				// 2b. Zone exclusion
				if ( this._isExcludedByZone( px, pz, sp.name ) ) {

					rejected.zone ++;
					continue;

				}

				// 2c. Spline road/river exclusion
				if ( this._isExcludedBySpline( px, pz, sp.name, rng ) ) {

					rejected.spline ++;
					continue;

				}

				// 2d. Density mask (custom or built-in fBm noise)
				if ( sp.densityMask !== null ) {

					const prob = sp.densityMask( px, pz );

					if ( prob <= 0 || ( prob < 1 && rng() > prob ) ) {

						rejected.density ++;
						continue;

					}

				} else if ( builtInNoise !== null ) {

					const prob = builtInNoise( px, pz );

					if ( prob <= 0 || ( prob < 1 && rng() > prob ) ) {

						rejected.density ++;
						continue;

					}

				}

				// 2e. Hierarchical avoidSpecies pruning
				let avoided = false;

				for ( let a = 0; a < sp.avoidSpecies.length; a ++ ) {

					const rule = sp.avoidSpecies[ a ];
					const others = speciesResults[ rule.name ];
					if ( ! others || others.length === 0 ) continue;
					const rSq = rule.radius * rule.radius;

					for ( let j = 0; j < others.length; j ++ ) {

						const o = others[ j ].position;
						const dx = px - o.x;
						const dz = pz - o.z;

						if ( dx * dx + dz * dz < rSq ) {

							avoided = true;
							break;

						}

					}

					if ( avoided ) break;

				}

				if ( avoided ) {

					rejected.avoid ++;
					continue;

				}

				// 2f. Hierarchical preferNearSpecies clustering
				if ( sp.preferNearSpecies.length > 0 ) {

					let nearAny = false;

					for ( let p = 0; p < sp.preferNearSpecies.length; p ++ ) {

						const rule = sp.preferNearSpecies[ p ];
						const others = speciesResults[ rule.name ];
						if ( ! others || others.length === 0 ) continue;
						const minSq = rule.minRadius * rule.minRadius;
						const maxSq = rule.maxRadius * rule.maxRadius;

						for ( let j = 0; j < others.length; j ++ ) {

							const o = others[ j ].position;
							const dx = px - o.x;
							const dz = pz - o.z;
							const dSq = dx * dx + dz * dz;

							if ( dSq >= minSq && dSq <= maxSq ) {

								nearAny = true;
								break;

							}

						}

						if ( nearAny ) break;

					}

					if ( ! nearAny ) {

						rejected.preferNear ++;
						continue;

					}

				}

				// 2g. Terrain surface height, altitude & slope validation
				const surface = this.sampleSurface( px, pz );

				if ( surface.y < sp.minAltitude || surface.y > sp.maxAltitude ) {

					rejected.altitude ++;
					continue;

				}

				if ( surface.slopeDeg < sp.minSlopeDeg || surface.slopeDeg > sp.maxSlopeDeg ) {

					rejected.slope ++;
					continue;

				}

				const yaw = sp.randomYaw ? rng() * Math.PI * 2 : 0;
				const scale = sp.scaleRange[ 0 ] + rng() * ( sp.scaleRange[ 1 ] - sp.scaleRange[ 0 ] );
				const xform = this._composeTransform( px, surface.y, pz, surface.normal, yaw, scale, sp.alignToNormal, sp.sinkOffset );

				placed.push( {
					position: xform.position,
					quaternion: xform.quaternion,
					scale: xform.scale,
					normal: surface.normal,
					matrix: xform.matrix,
					species: sp.name,
					source: 'scatter'
				} );

			}

		}

		let totalCount = 0;

		for ( const key of Object.keys( speciesResults ) ) {

			totalCount += speciesResults[ key ].length;

		}

		this._lastResult = {
			species: speciesResults,
			totalCount,
			rejected,
			bounds: Object.assign( {}, this.bounds )
		};

		return this._lastResult;

	}

	/**
	 * Builds a Three.js `Group` containing one `InstancedMesh` per species that has
	 * a configured `geometry` and `material` (or template `mesh`).
	 *
	 * @param {?Object} [evaluatedResult=null] - Optional pre-computed result from `.evaluate()`.
	 * @return {{ group: Group, meshes: Object<string, InstancedMesh>, result: Object }} Instanced scene group and lookup map.
	 */
	buildInstancedMeshes( evaluatedResult = null ) {

		const result = evaluatedResult || this._lastResult || this.evaluate();
		const group = new Group();
		group.name = 'Rusty3JS_PCGScatterVolume';

		const meshes = {};

		for ( const [ name, sp ] of this._species.entries() ) {

			const instances = result.species[ name ] || [];
			if ( instances.length === 0 || ! sp.geometry || ! sp.material ) continue;

			const instMesh = new InstancedMesh( sp.geometry, sp.material, instances.length );
			instMesh.name = `PCG_${ name }`;
			instMesh.castShadow = sp.castShadow;
			instMesh.receiveShadow = sp.receiveShadow;
			instMesh.userData.pcgSpecies = name;

			for ( let i = 0; i < instances.length; i ++ ) {

				instMesh.setMatrixAt( i, instances[ i ].matrix );

			}

			instMesh.instanceMatrix.needsUpdate = true;
			instMesh.computeBoundingSphere();

			group.add( instMesh );
			meshes[ name ] = instMesh;

		}

		return { group, meshes, result };

	}

}

export { PCGScatterVolume };
export default PCGScatterVolume;
