import {
	Color,
	MathUtils,
	Matrix4,
	Quaternion,
	Vector3
} from 'three';

const _vPos = /*@__PURE__*/ new Vector3();
const _vTmpA = /*@__PURE__*/ new Vector3();
const _vTmpB = /*@__PURE__*/ new Vector3();
const _vTan = /*@__PURE__*/ new Vector3();
const _vScale = /*@__PURE__*/ new Vector3();
const _vXAxis = /*@__PURE__*/ new Vector3( 1, 0, 0 );
const _vYAxis = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _vZAxis = /*@__PURE__*/ new Vector3( 0, 0, 1 );

const _qYaw = /*@__PURE__*/ new Quaternion();
const _qPitch = /*@__PURE__*/ new Quaternion();
const _qRoll = /*@__PURE__*/ new Quaternion();
const _qAgent = /*@__PURE__*/ new Quaternion();

const _mAgent = /*@__PURE__*/ new Matrix4();
const _mPart = /*@__PURE__*/ new Matrix4();

const _color = /*@__PURE__*/ new Color();
const _hsl = { h: 0, s: 0, l: 0 };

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

function _createMulberry32( seed ) {

	let state = _hashSeed( seed );

	return function next() {

		state = ( state + 0x6D2B79F5 ) | 0;
		let t = Math.imul( state ^ ( state >>> 15 ), 1 | state );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

function _normalizeParts( raw ) {

	if ( ! raw ) return [];

	const list = Array.isArray( raw ) ? raw : [ raw ];
	const parts = [];

	for ( let i = 0; i < list.length; i ++ ) {

		const item = list[ i ];

		if ( ! item ) continue;

		if ( item.isInstancedMesh ) {

			parts.push( {
				mesh: item,
				offset: new Vector3(),
				rotation: new Quaternion(),
				scale: new Vector3( 1, 1, 1 ),
				localMatrix: new Matrix4(),
				hasLocalTransform: false,
				palette: null
			} );

		} else if ( item.mesh && item.mesh.isInstancedMesh ) {

			const offset = item.offset ? item.offset.clone() : new Vector3();
			const rotation = new Quaternion();

			if ( item.quaternion && item.quaternion.isQuaternion ) {

				rotation.copy( item.quaternion );

			} else if ( item.rotation && item.rotation.isEuler ) {

				rotation.setFromEuler( item.rotation );

			}

			const scale = item.scale
				? ( typeof item.scale === 'number'
					? new Vector3( item.scale, item.scale, item.scale )
					: item.scale.clone() )
				: new Vector3( 1, 1, 1 );

			const localMatrix = new Matrix4().compose( offset, rotation, scale );
			const hasLocalTransform = (
				offset.lengthSq() > 0 ||
				Math.abs( rotation.w - 1 ) > 1e-7 ||
				rotation.x !== 0 || rotation.y !== 0 || rotation.z !== 0 ||
				scale.x !== 1 || scale.y !== 1 || scale.z !== 1
			);

			parts.push( {
				mesh: item.mesh,
				offset,
				rotation,
				scale,
				localMatrix,
				hasLocalTransform,
				palette: item.palette ?? null
			} );

		}

	}

	return parts;

}

function _normalizeExcludeZones( rawZones ) {

	if ( ! Array.isArray( rawZones ) || rawZones.length === 0 ) return [];

	const zones = [];

	for ( let i = 0; i < rawZones.length; i ++ ) {

		const z = rawZones[ i ];

		if ( ! z ) continue;

		if ( z.isSphere || z.type === 'sphere' || z.type === 'circle' || z.radius !== undefined ) {

			const cx = z.center ? ( z.center.x ?? 0 ) : ( z.x ?? 0 );
			const cz = z.center ? ( z.center.z ?? 0 ) : ( z.z ?? 0 );
			const radius = Math.max( 0, z.radius ?? 0 );

			if ( radius > 0 ) {

				zones.push( {
					kind: 'circle',
					cx,
					cz,
					radius,
					pad: Math.min( radius * 0.35, 0.5 )
				} );

			}

		} else if ( z.isBox3 || z.type === 'box' || z.type === 'rect' || ( z.min && z.max ) || z.minX !== undefined ) {

			const minX = z.min ? z.min.x : ( z.minX ?? 0 );
			const maxX = z.max ? z.max.x : ( z.maxX ?? 0 );
			const minZ = z.min ? z.min.z : ( z.minZ ?? 0 );
			const maxZ = z.max ? z.max.z : ( z.maxZ ?? 0 );

			zones.push( {
				kind: 'box',
				minX: Math.min( minX, maxX ),
				maxX: Math.max( minX, maxX ),
				minZ: Math.min( minZ, maxZ ),
				maxZ: Math.max( minZ, maxZ )
			} );

		}

	}

	return zones;

}

function _normalizePalette( rawPalette ) {

	if ( ! Array.isArray( rawPalette ) || rawPalette.length === 0 ) return null;

	const colors = [];

	for ( let i = 0; i < rawPalette.length; i ++ ) {

		const c = rawPalette[ i ];

		if ( c && c.isColor ) {

			colors.push( c.clone() );

		} else if ( c !== undefined && c !== null ) {

			colors.push( new Color( c ) );

		}

	}

	return colors.length > 0 ? colors : null;

}

/**
 * Deterministic GPU-instanced animated crowd / agent swarm controller.
 *
 * Manages a single {@link InstancedMesh} or a multi-part array of {@link InstancedMesh}
 * instances (e.g. body + head) for `count` seeded agents (`Mulberry32`), supporting
 * spline path walking, bounded Lissajous wandering with exclusion zones, terrain height
 * snapping, per-instance color palettes, and zero-allocation random-access evaluation.
 *
 * @three_import import { CrowdInstancer } from 'three/addons/animation/CrowdInstancer.js';
 */
class CrowdInstancer {

	/**
	 * Constructs a new deterministic crowd instancer.
	 *
	 * Accepts either `( meshOrParts, options )` or a single configuration object
	 * `{ mesh, meshes, parts, count, seed, scaleRange, bobAmplitude, bobFrequency, swayAmplitude, strideLean, palette, colorVariance }`.
	 *
	 * @param {(InstancedMesh|Array<(InstancedMesh|Object)>|Object)} meshesOrConfig - Single `InstancedMesh`, array of `InstancedMesh`/part descriptors, or config object.
	 * @param {Object} [options={}] - Optional configuration when passing meshes positionally.
	 */
	constructor( meshesOrConfig, options = {} ) {

		let cfg;

		if ( meshesOrConfig && ( meshesOrConfig.isInstancedMesh || Array.isArray( meshesOrConfig ) ) ) {

			cfg = { meshes: meshesOrConfig, ...options };

		} else {

			cfg = meshesOrConfig || {};

		}

		const rawMeshes = cfg.parts ?? cfg.meshes ?? cfg.mesh ?? [];

		/**
		 * Normalized managed mesh part descriptors.
		 *
		 * @type {Array<Object>}
		 */
		this.parts = _normalizeParts( rawMeshes );

		/**
		 * Managed `InstancedMesh` references in part order.
		 *
		 * @type {Array<InstancedMesh>}
		 */
		this.meshes = this.parts.map( ( p ) => p.mesh );

		let minCapacity = Infinity;

		for ( let i = 0; i < this.parts.length; i ++ ) {

			if ( this.parts[ i ].mesh.count < minCapacity ) {

				minCapacity = this.parts[ i ].mesh.count;

			}

		}

		if ( ! Number.isFinite( minCapacity ) ) minCapacity = 0;

		const requestedCount = cfg.count !== undefined ? Math.max( 0, Math.floor( cfg.count ) ) : minCapacity;

		/**
		 * Number of simulated agents.
		 *
		 * @type {number}
		 */
		this.count = Math.min( requestedCount, minCapacity );

		/**
		 * Deterministic PRNG seed (`Mulberry32`).
		 *
		 * @type {number|string}
		 * @default 1
		 */
		this.seed = cfg.seed ?? 1;

		/**
		 * Per-agent uniform scale `[min, max]` range.
		 *
		 * @type {Array<number>}
		 * @default [0.92, 1.08]
		 */
		this.scaleRange = Array.isArray( cfg.scaleRange ) ? cfg.scaleRange.slice( 0, 2 ) : [ 0.92, 1.08 ];

		/**
		 * Vertical walk-cycle bounce amplitude in meters.
		 *
		 * @type {number}
		 * @default 0.06
		 */
		this.bobAmplitude = cfg.bobAmplitude ?? 0.06;

		/**
		 * Base walk-cycle step frequency in cycles per second.
		 *
		 * @type {number}
		 * @default 1.8
		 */
		this.bobFrequency = cfg.bobFrequency ?? 1.8;

		/**
		 * Lateral walk-cycle body roll sway amplitude in radians.
		 *
		 * @type {number}
		 * @default 0.045
		 */
		this.swayAmplitude = cfg.swayAmplitude ?? 0.045;

		/**
		 * Forward stride lean pitch angle in radians while walking.
		 *
		 * @type {number}
		 * @default 0.08
		 */
		this.strideLean = cfg.strideLean ?? 0.08;

		/**
		 * Active locomotion mode: `'idle'`, `'path'`, or `'wander'`.
		 *
		 * @type {string}
		 */
		this.mode = 'idle';

		/**
		 * Optional color palette assigned deterministically across instances.
		 *
		 * @type {?Array<Color>}
		 */
		this.palette = null;

		/**
		 * Subtle per-instance lightness jitter applied on top of palette colors.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.colorVariance = cfg.colorVariance ?? 0;

		// Path mode state
		this._pathCurve = null;
		this._pathLength = 1;
		this._pathSpeed = 1.4;
		this._pathSpeedVariance = 0.2;
		this._pathLaneWidth = 1.5;
		this._pathLoop = true;
		this._pathBidirectional = false;
		this._pathUseArcLength = true;

		// Wander mode state
		this._wanderMinX = - 5;
		this._wanderMaxX = 5;
		this._wanderMinZ = - 5;
		this._wanderMaxZ = 5;
		this._wanderBaseY = 0;
		this._wanderSpeed = 1.2;
		this._wanderSpeedVariance = 0.25;
		this._wanderMargin = 0.5;
		this._excludeZones = [];

		// Terrain callback
		this._groundHeightFn = null;

		// Seeded per-agent typed arrays
		const n = this.count;
		this._agentPhase = new Float64Array( n );
		this._agentSpeedRand = new Float64Array( n );
		this._agentLaneRand = new Float64Array( n );
		this._agentScale = new Float64Array( n );
		this._agentWalkPhase = new Float64Array( n );
		this._agentDirection = new Int8Array( n );
		this._agentColorRand = new Float64Array( n );
		this._agentColorJitter = new Float64Array( n );

		this._idlePosX = new Float64Array( n );
		this._idlePosZ = new Float64Array( n );
		this._idleYaw = new Float64Array( n );

		this._wanderCenterX = new Float64Array( n );
		this._wanderCenterZ = new Float64Array( n );
		this._wanderAmpX = new Float64Array( n );
		this._wanderAmpZ = new Float64Array( n );
		this._wanderFreqX = new Float64Array( n );
		this._wanderFreqZ = new Float64Array( n );
		this._wanderPhaseX = new Float64Array( n );
		this._wanderPhaseZ = new Float64Array( n );
		this._wanderHarmX = new Float64Array( n );
		this._wanderHarmZ = new Float64Array( n );

		this._initAgentSeeds();

		if ( cfg.palette || this.parts.some( ( p ) => p.palette ) ) {

			this.setPalette( cfg.palette ?? null, { colorVariance: this.colorVariance } );

		}

	}

	_initAgentSeeds() {

		const rng = _createMulberry32( this.seed );
		const n = this.count;
		const sMin = this.scaleRange[ 0 ] ?? 1;
		const sMax = this.scaleRange[ 1 ] ?? sMin;
		const gridCols = Math.max( 1, Math.ceil( Math.sqrt( Math.max( 1, n ) ) ) );

		for ( let i = 0; i < n; i ++ ) {

			this._agentPhase[ i ] = rng();
			this._agentSpeedRand[ i ] = rng() * 2 - 1;
			this._agentLaneRand[ i ] = rng() * 2 - 1;
			this._agentScale[ i ] = sMin + rng() * ( sMax - sMin );
			this._agentWalkPhase[ i ] = rng() * Math.PI * 2;
			this._agentDirection[ i ] = rng() < 0.5 ? 1 : - 1;
			this._agentColorRand[ i ] = rng();
			this._agentColorJitter[ i ] = rng() * 2 - 1;

			const col = i % gridCols;
			const row = Math.floor( i / gridCols );
			this._idlePosX[ i ] = ( col - ( gridCols - 1 ) * 0.5 ) * 1.5;
			this._idlePosZ[ i ] = ( row - ( gridCols - 1 ) * 0.5 ) * 1.5;
			this._idleYaw[ i ] = ( rng() * 2 - 1 ) * Math.PI;

		}

	}

	/**
	 * Assigns deterministic per-instance colors from `palette` across managed `InstancedMesh`es.
	 *
	 * @param {?Array<(Color|number|string)>} palette - Array of colors, hex values, or CSS strings.
	 * @param {Object} [options={}] - Palette options.
	 * @param {number} [options.colorVariance=this.colorVariance] - Optional HSL lightness jitter amplitude.
	 * @return {CrowdInstancer} A reference to this instance.
	 */
	setPalette( palette, options = {} ) {

		this.palette = _normalizePalette( palette );

		if ( options.colorVariance !== undefined ) {

			this.colorVariance = options.colorVariance;

		}

		const n = this.count;
		const variance = Math.max( 0, this.colorVariance );

		for ( let p = 0; p < this.parts.length; p ++ ) {

			const part = this.parts[ p ];
			const partPalette = part.palette ? _normalizePalette( part.palette ) : this.palette;

			if ( ! partPalette || partPalette.length === 0 ) continue;

			const mesh = part.mesh;
			const palLen = partPalette.length;

			for ( let i = 0; i < n; i ++ ) {

				const idx = Math.min( palLen - 1, Math.floor( this._agentColorRand[ i ] * palLen ) );
				_color.copy( partPalette[ idx ] );

				if ( variance > 0 ) {

					_color.getHSL( _hsl );
					_hsl.l = MathUtils.clamp( _hsl.l + this._agentColorJitter[ i ] * variance, 0, 1 );
					_color.setHSL( _hsl.h, _hsl.s, _hsl.l );

				}

				mesh.setColorAt( i, _color );

			}

			if ( mesh.instanceColor ) {

				mesh.instanceColor.needsUpdate = true;

			}

		}

		return this;

	}

	/**
	 * Configures agents to walk along a 3D {@link Curve} (e.g. {@link CatmullRomCurve3})
	 * with seeded speed variance, lateral lane offsets, and initial phase distribution.
	 *
	 * @param {Curve} curve - Path curve (must implement `getPoint` / `getPointAt` and `getLength`).
	 * @param {Object} [options={}] - Path-following options.
	 * @param {number} [options.speed=1.4] - Base walking speed in meters per second.
	 * @param {number} [options.speedVariance=0.2] - Fractional per-agent speed variance (`[1 - v, 1 + v]`).
	 * @param {number} [options.laneWidth=1.5] - Total lateral path width across which agents spread.
	 * @param {boolean} [options.loop=true] - Whether agents wrap continuously around `[0, 1)`.
	 * @param {boolean} [options.bidirectional=false] - Whether roughly half of agents walk in reverse.
	 * @param {boolean} [options.useArcLength=true] - Whether to use uniform arc-length parameterization (`getPointAt`).
	 * @return {CrowdInstancer} A reference to this instance.
	 */
	setPath( curve, options = {} ) {

		this._pathCurve = curve;
		this._pathLength = curve ? Math.max( 1e-6, curve.getLength() ) : 1;
		this._pathSpeed = options.speed ?? 1.4;
		this._pathSpeedVariance = options.speedVariance ?? 0.2;
		this._pathLaneWidth = options.laneWidth ?? 1.5;
		this._pathLoop = options.loop ?? true;
		this._pathBidirectional = options.bidirectional ?? false;
		this._pathUseArcLength = options.useArcLength ?? true;
		this.mode = 'path';

		return this;

	}

	/**
	 * Configures deterministic Lissajous / multi-harmonic spline wandering inside a 2D/3D
	 * bounding area with optional circular or rectangular `excludeZones`.
	 *
	 * @param {(Box3|Object)} bounds - Area bounds as `Box3`, `{ min, max }`, `{ minX, maxX, minZ, maxZ }`, or `{ x, z, width, depth }`.
	 * @param {Object} [options={}] - Wandering options.
	 * @param {number} [options.speed=1.2] - Target base walking speed in meters per second.
	 * @param {number} [options.speedVariance=0.25] - Fractional per-agent speed variance.
	 * @param {number} [options.margin=0.5] - Inward wall clearance margin in meters.
	 * @param {Array<Object>} [options.excludeZones=[]] - Circular/spherical or box/rectangular exclusion zones.
	 * @return {CrowdInstancer} A reference to this instance.
	 */
	setWanderBounds( bounds, options = {} ) {

		let minX = - 5;
		let maxX = 5;
		let minZ = - 5;
		let maxZ = 5;
		let baseY = 0;

		if ( bounds ) {

			if ( bounds.isBox3 || ( bounds.min && bounds.max ) ) {

				minX = bounds.min.x;
				maxX = bounds.max.x;
				minZ = bounds.min.z;
				maxZ = bounds.max.z;
				baseY = bounds.min.y ?? 0;

			} else if ( bounds.minX !== undefined && bounds.maxX !== undefined ) {

				minX = bounds.minX;
				maxX = bounds.maxX;
				minZ = bounds.minZ ?? - 5;
				maxZ = bounds.maxZ ?? 5;
				baseY = bounds.y ?? 0;

			} else if ( bounds.width !== undefined ) {

				const cx = bounds.x ?? 0;
				const cz = bounds.z ?? 0;
				const hw = bounds.width * 0.5;
				const hd = ( bounds.depth ?? bounds.height ?? bounds.width ) * 0.5;
				minX = cx - hw;
				maxX = cx + hw;
				minZ = cz - hd;
				maxZ = cz + hd;
				baseY = bounds.y ?? 0;

			}

		}

		this._wanderMinX = Math.min( minX, maxX );
		this._wanderMaxX = Math.max( minX, maxX );
		this._wanderMinZ = Math.min( minZ, maxZ );
		this._wanderMaxZ = Math.max( minZ, maxZ );
		this._wanderBaseY = options.y ?? baseY;
		this._wanderSpeed = options.speed ?? 1.2;
		this._wanderSpeedVariance = options.speedVariance ?? 0.25;
		this._wanderMargin = Math.max( 0, options.margin ?? 0.5 );
		this._excludeZones = _normalizeExcludeZones( options.excludeZones );
		this.mode = 'wander';

		this._initWanderParams();

		return this;

	}

	_initWanderParams() {

		const rng = _createMulberry32( _hashSeed( this.seed ) ^ 0x9E3779B9 );
		const n = this.count;

		const midX = ( this._wanderMinX + this._wanderMaxX ) * 0.5;
		const midZ = ( this._wanderMinZ + this._wanderMaxZ ) * 0.5;
		const innerMinX = Math.min( midX, this._wanderMinX + this._wanderMargin );
		const innerMaxX = Math.max( midX, this._wanderMaxX - this._wanderMargin );
		const innerMinZ = Math.min( midZ, this._wanderMinZ + this._wanderMargin );
		const innerMaxZ = Math.max( midZ, this._wanderMaxZ - this._wanderMargin );

		const halfX = Math.max( 0, ( innerMaxX - innerMinX ) * 0.5 );
		const halfZ = Math.max( 0, ( innerMaxZ - innerMinZ ) * 0.5 );

		for ( let i = 0; i < n; i ++ ) {

			const ampFracX = 0.35 + rng() * 0.6;
			const ampFracZ = 0.35 + rng() * 0.6;
			const ax = halfX * ampFracX;
			const az = halfZ * ampFracZ;

			const slackX = Math.max( 0, halfX - ax );
			const slackZ = Math.max( 0, halfZ - az );
			const cx = midX + ( rng() * 2 - 1 ) * slackX;
			const cz = midZ + ( rng() * 2 - 1 ) * slackZ;

			const agentSpeed = Math.max( 0, this._wanderSpeed * ( 1 + this._agentSpeedRand[ i ] * this._wanderSpeedVariance ) );

			// Incommensurate X/Z frequency ratio so paths weave organically without collapsing to lines
			const ratio = rng() < 0.5 ? ( 0.61 + rng() * 0.27 ) : ( 1.13 + rng() * 0.42 );
			const denom = Math.max( 0.4, Math.hypot( ax, az * ratio ) );
			const wx = agentSpeed / denom;
			const wz = wx * ratio;

			this._wanderCenterX[ i ] = cx;
			this._wanderCenterZ[ i ] = cz;
			this._wanderAmpX[ i ] = ax;
			this._wanderAmpZ[ i ] = az;
			this._wanderFreqX[ i ] = wx;
			this._wanderFreqZ[ i ] = wz;
			this._wanderPhaseX[ i ] = rng() * Math.PI * 2;
			this._wanderPhaseZ[ i ] = rng() * Math.PI * 2;
			this._wanderHarmX[ i ] = 1.618 + rng() * 0.75;
			this._wanderHarmZ[ i ] = 1.732 + rng() * 0.75;

		}

	}

	/**
	 * Registers a terrain height callback `( x, z ) => y` that snaps every agent's base
	 * vertical position cleanly onto ground surfaces.
	 *
	 * @param {?Function} heightFn - Terrain height function `( x, z ) => number`, or `null` to clear.
	 * @return {CrowdInstancer} A reference to this instance.
	 */
	setGroundHeight( heightFn ) {

		this._groundHeightFn = typeof heightFn === 'function' ? heightFn : null;
		return this;

	}

	_sampleCurvePoint( u, out ) {

		if ( this._pathUseArcLength ) {

			this._pathCurve.getPointAt( u, out );

		} else {

			this._pathCurve.getPoint( u, out );

		}

	}

	_sampleWanderPoint( i, t, out ) {

		const wx = this._wanderFreqX[ i ];
		const wz = this._wanderFreqZ[ i ];
		const px = this._wanderPhaseX[ i ];
		const pz = this._wanderPhaseZ[ i ];
		const hx = this._wanderHarmX[ i ];
		const hz = this._wanderHarmZ[ i ];

		const sx = 0.72 * Math.sin( wx * t + px ) + 0.28 * Math.sin( hx * wx * t + px * 1.7 );
		const sz = 0.72 * Math.sin( wz * t + pz ) + 0.28 * Math.sin( hz * wz * t + pz * 1.3 );

		out.x = this._wanderCenterX[ i ] + this._wanderAmpX[ i ] * sx;
		out.y = this._wanderBaseY;
		out.z = this._wanderCenterZ[ i ] + this._wanderAmpZ[ i ] * sz;

		const zones = this._excludeZones;
		const zCount = zones.length;

		if ( zCount > 0 ) {

			const passes = zCount > 1 ? 2 : 1;

			for ( let pass = 0; pass < passes; pass ++ ) {

				for ( let z = 0; z < zCount; z ++ ) {

					const zone = zones[ z ];

					if ( zone.kind === 'circle' ) {

						const dx = out.x - zone.cx;
						const dz = out.z - zone.cz;
						const outerR = zone.radius + zone.pad;
						const dSq = dx * dx + dz * dz;

						if ( dSq < outerR * outerR ) {

							const d = Math.sqrt( dSq );
							const s = outerR > 0 ? ( d / outerR ) : 0;
							const dOut = zone.radius + 1e-4 + zone.pad * ( 0.5 * s + 0.5 * s * s );

							if ( d > 1e-6 ) {

								const inv = dOut / d;
								out.x = zone.cx + dx * inv;
								out.z = zone.cz + dz * inv;

							} else {

								const ang = this._agentWalkPhase[ i ];
								out.x = zone.cx + Math.cos( ang ) * dOut;
								out.z = zone.cz + Math.sin( ang ) * dOut;

							}

						}

					} else if ( zone.kind === 'box' ) {

						if (
							out.x >= zone.minX && out.x <= zone.maxX &&
							out.z >= zone.minZ && out.z <= zone.maxZ
						) {

							const dLeft = out.x - zone.minX;
							const dRight = zone.maxX - out.x;
							const dBack = out.z - zone.minZ;
							const dFront = zone.maxZ - out.z;

							if ( dLeft <= dRight && dLeft <= dBack && dLeft <= dFront ) {

								out.x = zone.minX - 1e-4;

							} else if ( dRight <= dBack && dRight <= dFront ) {

								out.x = zone.maxX + 1e-4;

							} else if ( dBack <= dFront ) {

								out.z = zone.minZ - 1e-4;

							} else {

								out.z = zone.maxZ + 1e-4;

							}

						}

					}

				}

			}

		}

		// Keep clamped within outer wander bounds when not conflicting with exclusion zones
		if ( out.x < this._wanderMinX ) out.x = this._wanderMinX;
		else if ( out.x > this._wanderMaxX ) out.x = this._wanderMaxX;

		if ( out.z < this._wanderMinZ ) out.z = this._wanderMinZ;
		else if ( out.z > this._wanderMaxZ ) out.z = this._wanderMaxZ;

	}

	/**
	 * Purely evaluates every agent's transform at `timeSeconds` with zero per-frame allocations,
	 * writing all instance matrices across managed {@link InstancedMesh} parts and flagging
	 * `instanceMatrix.needsUpdate = true`.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @return {CrowdInstancer} A reference to this instance.
	 */
	evaluate( timeSeconds ) {

		const n = this.count;
		const parts = this.parts;
		const partCount = parts.length;

		if ( n === 0 || partCount === 0 ) return this;

		const mode = this.mode;
		const groundFn = this._groundHeightFn;
		const bobAmp = this.bobAmplitude;
		const bobFreq = this.bobFrequency;
		const swayAmp = this.swayAmplitude;
		const strideLean = this.strideLean;

		const pathCurve = this._pathCurve;
		const pathLen = this._pathLength;
		const pathSpeed = this._pathSpeed;
		const pathSpeedVar = this._pathSpeedVariance;
		const pathHalfLane = this._pathLaneWidth * 0.5;
		const pathLoop = this._pathLoop;
		const pathClosed = pathLoop && Boolean( pathCurve && pathCurve.closed );
		const pathBidir = this._pathBidirectional;

		const wanderSpeed = this._wanderSpeed;
		const wanderSpeedVar = this._wanderSpeedVariance;

		const dtSample = 0.02;
		const duSample = 0.001;

		for ( let i = 0; i < n; i ++ ) {

			let fwdX = 0;
			let fwdZ = 1;
			let instSpeed = 0;
			let baseSpeedRatio = 1;
			let refSpeed = 1;

			if ( mode === 'path' && pathCurve ) {

				refSpeed = pathSpeed;
				const dirSign = pathBidir ? this._agentDirection[ i ] : 1;
				const speedFactor = Math.max( 0, 1 + this._agentSpeedRand[ i ] * pathSpeedVar );
				const agentSpeed = pathSpeed * speedFactor;
				baseSpeedRatio = speedFactor;

				const uRaw = this._agentPhase[ i ] + dirSign * ( agentSpeed / pathLen ) * timeSeconds;
				let u;
				let moving = agentSpeed > 1e-6;

				if ( pathLoop ) {

					u = ( ( uRaw % 1 ) + 1 ) % 1;

				} else {

					if ( uRaw <= 0 || uRaw >= 1 ) moving = false;
					u = MathUtils.clamp( uRaw, 0, 1 );

				}

				this._sampleCurvePoint( u, _vPos );

				let u1;
				let u2;

				if ( pathClosed ) {

					u1 = ( ( u - duSample ) % 1 + 1 ) % 1;
					u2 = ( ( u + duSample ) % 1 + 1 ) % 1;

				} else {

					u1 = Math.max( 0, u - duSample );
					u2 = Math.min( 1, u + duSample );

				}

				this._sampleCurvePoint( u1, _vTmpA );
				this._sampleCurvePoint( u2, _vTmpB );
				_vTan.subVectors( _vTmpB, _vTmpA );

				if ( dirSign < 0 ) _vTan.negate();

				const horizLen = Math.hypot( _vTan.x, _vTan.z );

				if ( horizLen > 1e-7 ) {

					fwdX = _vTan.x / horizLen;
					fwdZ = _vTan.z / horizLen;

				}

				// Lateral lane offset perpendicular to path heading in XZ plane
				const laneOffset = this._agentLaneRand[ i ] * pathHalfLane;
				_vPos.x += fwdZ * laneOffset;
				_vPos.z -= fwdX * laneOffset;

				instSpeed = moving ? agentSpeed : 0;

			} else if ( mode === 'wander' ) {

				refSpeed = wanderSpeed;
				baseSpeedRatio = Math.max( 0, 1 + this._agentSpeedRand[ i ] * wanderSpeedVar );

				this._sampleWanderPoint( i, timeSeconds, _vPos );
				this._sampleWanderPoint( i, timeSeconds - dtSample, _vTmpA );
				this._sampleWanderPoint( i, timeSeconds + dtSample, _vTmpB );

				const dx = _vTmpB.x - _vTmpA.x;
				const dz = _vTmpB.z - _vTmpA.z;
				const dist = Math.hypot( dx, dz );

				if ( dist > 1e-7 ) {

					fwdX = dx / dist;
					fwdZ = dz / dist;
					instSpeed = dist / ( 2 * dtSample );

				} else {

					const yaw = this._idleYaw[ i ];
					fwdX = Math.sin( yaw );
					fwdZ = Math.cos( yaw );
					instSpeed = 0;

				}

			} else {

				_vPos.set( this._idlePosX[ i ], 0, this._idlePosZ[ i ] );
				const yaw = this._idleYaw[ i ];
				fwdX = Math.sin( yaw );
				fwdZ = Math.cos( yaw );
				instSpeed = 0;

			}

			// Terrain height snapping
			if ( groundFn ) {

				_vPos.y = groundFn( _vPos.x, _vPos.z );

			}

			// Deterministic walk bob, lateral sway, and stride lean
			const motionGain = refSpeed > 1e-6 ? MathUtils.clamp( instSpeed / refSpeed, 0, 1.5 ) : 0;
			const walkPhase = this._agentWalkPhase[ i ] + timeSeconds * bobFreq * Math.PI * Math.max( 0.25, baseSpeedRatio );

			const bob = Math.abs( Math.sin( walkPhase ) ) * bobAmp * motionGain;
			const sway = Math.sin( walkPhase ) * swayAmp * motionGain;
			const lean = ( strideLean + Math.cos( 2 * walkPhase ) * strideLean * 0.15 ) * motionGain;

			_vPos.y += bob;

			const yaw = Math.atan2( fwdX, fwdZ );
			_qYaw.setFromAxisAngle( _vYAxis, yaw );
			_qPitch.setFromAxisAngle( _vXAxis, lean );
			_qRoll.setFromAxisAngle( _vZAxis, sway );

			// Intrinsic Y-X-Z composition: face heading, pitch forward into stride, roll laterally
			_qAgent.copy( _qYaw ).multiply( _qPitch ).multiply( _qRoll );

			const s = this._agentScale[ i ];
			_vScale.set( s, s, s );
			_mAgent.compose( _vPos, _qAgent, _vScale );

			for ( let p = 0; p < partCount; p ++ ) {

				const part = parts[ p ];

				if ( part.hasLocalTransform ) {

					_mPart.multiplyMatrices( _mAgent, part.localMatrix );
					part.mesh.setMatrixAt( i, _mPart );

				} else {

					part.mesh.setMatrixAt( i, _mAgent );

				}

			}

		}

		for ( let p = 0; p < partCount; p ++ ) {

			parts[ p ].mesh.instanceMatrix.needsUpdate = true;

		}

		return this;

	}

}

export { CrowdInstancer };
